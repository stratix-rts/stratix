/**
 * 文件职责：**agent 编排的启动 / 停止 / 状态**（本进程内的一份编排真相）。
 *
 * ============ 工作目录口径（@since v3.3，task_206 / M2-09）============
 *   agent 的工作目录 = **活跃副本的项目根**（不可变绝对路径）⇒ 取值走**实例注册表**
 *   （`instanceId` ⇒ `ProjectInstanceView.path`），与 cli-transport 的 `SpawnOptions.cwd`
 *   同源（design §1.3.1.1 三条裁决第 2 条：M2 统一到 instance 维度）。
 *   退役的旧链路：编排层 `projectPath`（调用方自带路径）—— 已被 `instanceId` 取代，
 *   **新代码不得再写 `projectPath` 这个名字**（同一条命名纪律，见 design §1.3.1.1 裁决 3）。
 *
 * ============ dsh 双面向 ============
 *   - **用**：dsh 的 session 归属按 `header.cwd` 判定 ⇒ 「一个副本一个 path」与之同构；
 *   - **暴露**：宿主可见控制面 —— 派单 cwd 语义统一后，宿主换副本 = 换 instanceId。
 *
 * ============ LRA 耦合已拆除（@since mission_90 / task_1797723473637_3）============
 *   编排服务此前持有**旧 LRA 桥的 HTTP 客户端**（axios 走 '/api/lra' 死链）并把它注入 agent ——
 *   后端进程里该调用恒抛「Invalid URL」（相对 URL 无 baseURL）⇒ 任务源是死的。
 *   现役任务源 = `TaskQueueService`（Zone 编组任务，见 agents/LLMAgent）。
 *   拆除只解耦，**编排职责（单例 / 解析口注入 / 状态 / 路由执行口）逐字保留**。
 */

import { promises as fs } from 'fs';
import path from 'path';

import type {
  TaskWorkspaceLease,
  TaskWorkspaceLifecycle,
  TaskWorkspacePrepareInput,
} from '../../app/services/task-workspace-lifecycle';
import type { ProjectInstanceId } from '../../core/types';
import { StratixAgentConfig } from '../../stratix-core';
import { AgentRouter, agentRouter } from '../../stratix-core/agent/AgentRouter';
import type { AgentTask } from '../../stratix-core/agent/types';
import { loadApiKey } from '../api/apiKeyStore';
import {
  parseTaskCredentialPresets,
  parseTaskEnvironmentExcludes,
  type TaskCredentialPreset,
  type TaskCredentialSource,
} from '../mcp/types';

import { LLMAgent } from './agents/LLMAgent';
import { OpenClawAgent } from './agents/OpenClawAgent';
import type { AgentInterface, AgentState } from './agents/types';


export type { AgentState };

/**
 * 实例路径解析口（**注册表为准**）—— @since v3.3（task_206 / M2-09）。
 *
 * 口径：副本 id ⇒ 该副本的**绝对项目根**（= `ProjectInstanceView.path`）。
 * why 是端口而不是直接依赖注册表：编排服务在 gateway 进程里，注册表由**组合根**持有
 *   （`src/stratix-gateway/index.ts` 建一份，boot / 归档 / 容量守门共用）——
 *   编排层只认「给我 id 我还你路径」这一件事，不该自己去摸注册表。
 * why 查不到就是查不到（返回 undefined）：副本被删 / 归档 / 路径丢了 ⇒ 派单无处可跑，
 *   如实报错，不猜路径（写错地方比不写更糟 —— 与 instance-loader-node 的纪律同源）。
 */
export type InstancePathResolver = (instanceId: ProjectInstanceId) => string | undefined;

export interface UsageStats {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  turnCount: number;
}

export class AgentOrchestrationService {
  private static instance: AgentOrchestrationService;
  private agents: Map<string, AgentInterface> = new Map();
  private agentStates: Map<string, AgentState> = new Map();
  private usageStats: Map<string, UsageStats> = new Map();
  private agentConfigs: Map<string, StratixAgentConfig> = new Map();
  private router: AgentRouter;
  /** 实例路径解析口（@since v3.3，task_206 / M2-09）—— 组合根注入，见 `setInstancePathResolver`。 */
  private resolveInstancePath: InstancePathResolver | undefined;

  private constructor() {
    this.router = agentRouter;

    // Wire router executor to this service's agent start logic
    this.router.initializeWithOrchestration(
      (task: AgentTask, _agentId: string | undefined, _signal: AbortSignal) => {
        const actualAgentId = task.agentId ?? task.taskId;
        const agent = this.agents.get(actualAgentId);
        if (!agent) {
          return Promise.reject(new Error(`Agent ${actualAgentId} not found`));
        }
        return agent.start().catch((error: unknown) => {
          this.agents.delete(actualAgentId);
          this.agentStates.delete(actualAgentId);
          throw error;
        });
      }
    );
  }

  static getInstance(): AgentOrchestrationService {
    if (!AgentOrchestrationService.instance) {
      AgentOrchestrationService.instance = new AgentOrchestrationService();
    }
    return AgentOrchestrationService.instance;
  }

  registerAgentConfig(agentId: string, config: StratixAgentConfig): void {
    this.agentConfigs.set(agentId, config);
  }

  /**
   * 注入**实例路径解析口**（@since v3.3，task_206 / M2-09）—— 组合根接线用。
   *
   * why 是 setter 而不是构造参数：编排服务是**单例**（路由模块 import 即建），
   *   而注册表由组合根在**路由挂载之前**才建好（`src/stratix-gateway/index.ts`）——
   *   构造注入拿不到，注册表注入是唯一说得通的时序。
   * why 可以后覆盖：解析口是**接线件**不是 agent 状态，覆盖即换一份注册表（副本清单变了）。
   * why 允许传 undefined：**未接线**是一种真实状态（嵌入式用法 / 单测）——
   *   此时 startAgent 报「解析不出路径」而不是回落成进程 cwd（回落 = 又多一个路径真相源）。
   */
  setInstancePathResolver(resolver: InstancePathResolver | undefined): void {
    this.resolveInstancePath = resolver;
  }

  /**
   * 启动一个 agent（工作目录 = **副本的项目根**，由实例注册表解析）。
   *
   * @param agentId agent id。
   * @param instanceId **物理副本 id**（= 实例注册表的稳定 id；路径移动后不变）。
   * @param zoneId 编排层的 zone 分组（Zone 玩法已退役，字段保留不删）。
   */
  async startAgent(
    agentId: string,
    instanceId: ProjectInstanceId,
    zoneId: string
  ): Promise<void> {
    if (this.agents.has(agentId)) {
      throw new Error(`Agent ${agentId} is already working`);
    }

    const agentConfig = this.agentConfigs.get(agentId);
    if (!agentConfig) {
      console.warn(`[AgentOrchestrationService] Agent ${agentId} config not found, skipping start`);
      return;
    }

    const configWithApiKey = { ...agentConfig };

    if (configWithApiKey.stratixConfig && !configWithApiKey.stratixConfig.apiKey) {
      const apiKeyResult = await loadApiKey(configWithApiKey.stratixConfig.provider);
      if (apiKeyResult.success && apiKeyResult.data) {
        configWithApiKey.stratixConfig.apiKey = apiKeyResult.data;
      }
    }

    const hasOpenClaw = configWithApiKey.openClawConfig && configWithApiKey.openClawConfig.endpoint;
    const hasStratix = configWithApiKey.stratixConfig && (configWithApiKey.stratixConfig.apiKey || configWithApiKey.stratixConfig.endpoint);

    if (!hasOpenClaw && !hasStratix) {
      console.warn(`[AgentOrchestrationService] Agent ${agentId} has no LLM/OpenClaw configuration, skipping start (agent will not respond to messages)`);
      return;
    }

    // 副本 id ⇒ 项目根（注册表为准）。查不到 = 派单无处可跑 ⇒ 如实抛错，不猜路径。
    const instancePath = this.resolveInstancePath?.(instanceId);
    if (!instancePath) {
      throw new Error(
        `[AgentOrchestrationService] 无法解析副本 ${instanceId} 的项目根（实例注册表查不到 path）`
      );
    }

    console.log(`[AgentOrchestrationService] Starting agent ${agentId} for instance ${instanceId}`);

    let agent: AgentInterface;

    if (hasOpenClaw) {
      agent = new OpenClawAgent(
        configWithApiKey,
        instancePath,
        zoneId
      );
    } else {
      agent = new LLMAgent(
        configWithApiKey,
        instancePath,
        zoneId
      );
    }

    this.agents.set(agentId, agent);
    this.agentStates.set(agentId, agent.getState());

    const task: AgentTask = {
      taskId: agentId,
      type: "teammate",
      agentId,
      isolation: "worktree",
      runInBackground: true,
      prompt: `session-start:${agentId}`,
    };

    this.router.dispatch(task);
  }

  async stopAgent(agentId: string): Promise<void> {
    const agent = this.agents.get(agentId);
    if (!agent) {
      console.log(`[AgentOrchestrationService] Agent ${agentId} not found`);
      return;
    }

    console.log(`[AgentOrchestrationService] Stopping agent ${agentId}`);

    const state = this.agentStates.get(agentId);
    if (state) {
      this.agentStates.set(agentId, {
        ...state,
        status: 'stopping'
      });
    }

    await agent.stop();

    this.agents.delete(agentId);
    this.agentStates.delete(agentId);
    this.usageStats.delete(agentId);

    console.log(`[AgentOrchestrationService] Agent ${agentId} stopped`);
  }

  async pauseAgent(agentId: string): Promise<void> {
    const agent = this.agents.get(agentId);
    if (!agent) {
      throw new Error(`Agent ${agentId} not found`);
    }

    await agent.pause();

    const state = this.agentStates.get(agentId);
    if (state) {
      this.agentStates.set(agentId, {
        ...state,
        status: 'paused'
      });
    }
  }

  async resumeAgent(agentId: string): Promise<void> {
    const agent = this.agents.get(agentId);
    if (!agent) {
      throw new Error(`Agent ${agentId} not found`);
    }

    await agent.resume();

    const state = this.agentStates.get(agentId);
    if (state) {
      this.agentStates.set(agentId, {
        ...state,
        status: 'working'
      });
    }
  }

  getActiveAgents(): AgentState[] {
    return Array.from(this.agentStates.values());
  }

  getProjectAgents(zoneId: string): AgentState[] {
    return this.getActiveAgents().filter(
      state => state.zoneId === zoneId
    );
  }

  getAgentState(agentId: string): AgentState | undefined {
    return this.agentStates.get(agentId);
  }

  isAgentWorking(agentId: string): boolean {
    return this.agents.has(agentId);
  }

  /**
   * Update usage statistics for an agent
   */
  updateUsage(agentId: string, usage: Partial<UsageStats>): void {
    const current = this.usageStats.get(agentId) || {
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
      turnCount: 0,
    };
    this.usageStats.set(agentId, {
      promptTokens: current.promptTokens + (usage.promptTokens ?? 0),
      completionTokens: current.completionTokens + (usage.completionTokens ?? 0),
      totalTokens: current.totalTokens + (usage.totalTokens ?? 0),
      turnCount: current.turnCount + (usage.turnCount ?? 0),
    });
  }

  /**
   * Get usage statistics for an agent
   */
  getUsage(agentId: string): UsageStats {
    return this.usageStats.get(agentId) || {
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
      turnCount: 0,
    };
  }

  /**
   * Get usage from SessionRuntime (EnhancedStratixAgent).
   * Returns undefined if the agent is not an EnhancedStratixAgent or has no active session.
   */
  getAgentUsage(agentId: string): { promptTokens: number; completionTokens: number; totalTokens: number; turnCount: number } | null {
    const agent = this.agents.get(agentId);
    if (agent && agent.getUsage) {
      return agent.getUsage() ?? null;
    }
    return null;
  }

  /**
   * Get transcript from SessionRuntime (EnhancedStratixAgent).
   * Returns undefined if the agent is not an EnhancedStratixAgent or has no active session.
   */
  getAgentTranscript(agentId: string, limit: number = 50): Array<{ id: string; role: string; content: string; timestamp: number }> | null {
    const agent = this.agents.get(agentId);
    if (agent && agent.getTranscript) {
      return agent.getTranscript(limit) ?? null;
    }
    return null;
  }

  async stopAll(): Promise<void> {
    console.log('[AgentOrchestrationService] Stopping all agents');

    const results = await Promise.allSettled(
      Array.from(this.agents.keys()).map(agentId => this.stopAgent(agentId))
    );

    const failures = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
    if (failures.length > 0) {
      console.error(`[AgentOrchestrationService] ${failures.length} agents failed to stop:`, failures.map(f => f.reason));
    }
  }

  async stopProjectAgents(zoneId: string): Promise<void> {
    console.log(`[AgentOrchestrationService] Stopping all agents in project ${zoneId}`);

    const projectAgents = this.getProjectAgents(zoneId);
    const results = await Promise.allSettled(
      projectAgents.map(state => this.stopAgent(state.agentId))
    );

    const failures = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
    if (failures.length > 0) {
      console.error(`[AgentOrchestrationService] ${failures.length} agents failed to stop in project ${zoneId}:`, failures.map(f => f.reason));
    }
  }

  destroy(): void {
    this.agents.clear();
    this.agentStates.clear();
    this.usageStats.clear();
    this.agentConfigs.clear();
  }
}

export default AgentOrchestrationService;

// ============================================================================
// 凭据预置 —— worktree 准备相位（@since task_1798201285815_37 · mission_1798090688666_26）
// ============================================================================
//
// 为什么在网关侧预置（而不是让 worker 自己拷）：
//   实证（2026-12-24 task_1798089642906_4，可灵 I2I 单）：SPEC 里写
//   「cp -a ~/.kling/. .kling-home/」之后，worker 的执行守则禁止用 shell 读/复制敏感凭据
//   ⇒ 开工 3 分钟即 blocking question —— 凭据必须由**派单面**备好，worker 只管用。
//
// 三条硬纪律：
//   1. **值不进合同**：合同里只有 {source, dest} 两个引用（校验见 mcp/types.ts 的
//      parseTaskCredentialPresets —— 出现 value/secret 这类键直接拒收）；
//   2. **复制失败 fail-fast**：源不存在 / dest 越权 / git 排除写不进去 ⇒ 抛错，
//      任务**不派出**（宁可不开工，也不让 worker 撞「凭据没备好」）；
//   3. **零凭据进 git**：预置目录写进 git 的 exclude 文件 ⇒ worker 的 WIP 快照与
//      交付 commit 里一个凭据文件都没有（.gitignore 不行 —— 它是被跟踪的文件，
//      改它会进交付面；.git/info/exclude 才是 git 自己的本地排除面）。

/** 一条凭据预置的应用结果（只留引用与落点，**绝不留值**）。 */
export interface CredentialPresetApplied {
  /** 凭据源路径（引用）。 */
  readonly source: string;
  /** 任务 worktree 内的目标相对路径。 */
  readonly dest: string;
  /** 源是文件还是目录。 */
  readonly kind: 'file' | 'directory';
  /** 写进 git exclude 的模式（锚在 worktree 根）。 */
  readonly excludePattern: string;
}

/** 一次凭据预置的总结（值永不进这里）。 */
export interface CredentialPresetApplication {
  readonly applied: readonly CredentialPresetApplied[];
  /** git exclude 文件的落点（没写 = null）。 */
  readonly excludeFile: string | null;
}

export interface ApplyCredentialPresetsInput {
  /** 任务 worktree 目录（绝对路径）。 */
  readonly worktreeDirectory: string;
  /** 合同里的凭据预置清单（空 ⇒ 一个字节都不动）。 */
  readonly presets: readonly TaskCredentialPreset[];
  readonly logger?: (line: string) => void;
}

/** 单个凭据文件的大小上限（凭据是令牌/配置，不是数据仓；超了说明源指错了）。 */
const MAX_CREDENTIAL_FILE_BYTES = 8 * 1024 * 1024;

/** 排除模式：目录带尾斜杠（整棵树排除），文件不带。锚在 worktree 根（leading slash）。 */
function excludePatternFor(dest: string, kind: 'file' | 'directory'): string {
  return kind === 'directory' ? `/${dest}/` : `/${dest}`;
}

/** 凭据源 → 主机路径（字符串形状 或 file 型 SecretRef 形状；其余形状合同面已拒收）。 */
function credentialSourcePath(source: TaskCredentialSource): string {
  return typeof source === 'string' ? source : source.path;
}

/**
 * 读合同里的凭据预置清单（`workspace.credentials`）。
 *
 * why 鸭子类型地读：`credentials` 这个键在合同形状上属于 `TaskWorkspaceSpec`
 *   （packages/task-engine），而本单的写范围落在网关层，**不碰那个类型** ——
 *   但合同 JSON 落库/读库是**整段透传**的（`task-record-dao.ts` 的 `parseTaskMeta`
 *   只粗筛顶层键，`workspace` 里的新键原样留着），所以运行期读得到 `credentials`。
 *   形状非法 ⇒ 抛错（fail-fast，任务不派出）。
 */
export function readContractCredentialPresets(workspace: unknown): readonly TaskCredentialPreset[] {
  const raw = (workspace as { credentials?: unknown } | null | undefined)?.credentials;
  const parsed = parseTaskCredentialPresets(raw);
  if (!parsed.ok) throw new Error(`凭据预置合同非法：${parsed.error}`);
  return parsed.presets;
}

/**
 * 复制一份凭据源（文件或整棵目录树）到目标；文件落 0600、目录落 0700。
 *
 * why 拒绝符号链接：符号链接会把「复制一个凭据文件」变成「在 worker 工作区里挂一个
 *   指向仓外的入口」—— 不解析、不跟随，直接拒（凭据目录里出现链接本身就是异常）。
 */
async function copyCredentialSource(source: string, target: string): Promise<'file' | 'directory'> {
  const stat = await fs.lstat(source);
  if (stat.isSymbolicLink()) {
    throw new Error(`凭据源不允许是符号链接（不解析、不跟随）：${source}`);
  }
  if (stat.isDirectory()) {
    await fs.mkdir(target, { recursive: true, mode: 0o700 });
    const entries = await fs.readdir(source, { withFileTypes: true });
    for (const entry of entries) {
      await copyCredentialSource(path.join(source, entry.name), path.join(target, entry.name));
    }
    await fs.chmod(target, 0o700);
    return 'directory';
  }
  if (!stat.isFile()) {
    throw new Error(`凭据源只支持普通文件或目录：${source}`);
  }
  if (stat.size > MAX_CREDENTIAL_FILE_BYTES) {
    throw new Error(`凭据文件超过 ${MAX_CREDENTIAL_FILE_BYTES} 字节上限（源指错了？）：${source}`);
  }
  await fs.mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
  // 直接以 0600 建文件（不先建再 chmod —— 那中间有一瞬的宽松权限窗口）。
  await fs.writeFile(target, await fs.readFile(source), { mode: 0o600 });
  await fs.chmod(target, 0o600);
  return 'file';
}

/**
 * 解析这个 worktree 真正认的 git exclude 文件落点。
 *
 * why 要解 `gitdir` / `commondir`：worktree 里 `.git` 是**文件**（内容 `gitdir: …`），
 *   真正的 git 目录在 `<主检出>/.git/worktrees/<名字>/`；而 git 只认**共用目录**里的
 *   `info/exclude`（实测：写进 per-worktree 的 `info/exclude` 不生效，
 *   `git check-ignore` 仍然不排除 —— 2026-12-25 本机实测）。
 */
async function resolveGitExcludeFile(worktreeDirectory: string): Promise<string> {
  const dotGit = path.join(worktreeDirectory, '.git');
  const stat = await fs.stat(dotGit).catch(() => null);
  if (!stat) {
    throw new Error(`凭据预置失败：任务工作区不是 git 工作区（缺 .git）：${worktreeDirectory}`);
  }
  let gitDir: string;
  if (stat.isDirectory()) {
    gitDir = dotGit;
  } else {
    const text = await fs.readFile(dotGit, 'utf8');
    const match = /^\s*gitdir:\s*(.+?)\s*$/m.exec(text);
    if (!match) throw new Error(`凭据预置失败：读不出 .git 里的 gitdir：${dotGit}`);
    gitDir = path.resolve(worktreeDirectory, match[1]);
  }
  let commonDir = gitDir;
  const commonText = await fs.readFile(path.join(gitDir, 'commondir'), 'utf8').catch(() => null);
  if (commonText !== null && commonText.trim().length > 0) {
    commonDir = path.resolve(gitDir, commonText.trim());
  }
  const commonStat = await fs.stat(commonDir).catch(() => null);
  if (!commonStat?.isDirectory()) {
    throw new Error(`凭据预置失败：解析不出 git 共用目录（${commonDir}）`);
  }
  return path.join(commonDir, 'info', 'exclude');
}

/** 把排除模式追加进 exclude 文件（幂等：已在里面就不重复写）。 */
async function appendExcludePatterns(excludeFile: string, patterns: readonly string[]): Promise<void> {
  await fs.mkdir(path.dirname(excludeFile), { recursive: true });
  const existing = await fs.readFile(excludeFile, 'utf8').catch(() => '');
  const present = new Set(existing.split(/\r?\n/).map((line) => line.trim()));
  const missing = [...new Set(patterns.filter((pattern) => !present.has(pattern)))];
  if (missing.length === 0) return;
  const lines: string[] = [];
  if (existing.length === 0) {
    lines.push('# 由 Stratix 网关写入：凭据预置目录与环境产物（不进入 git 追踪）');
  }
  lines.push(...missing);
  const separator = existing.length > 0 && !existing.endsWith('\n') ? '\n' : '';
  await fs.appendFile(excludeFile, `${separator}${lines.join('\n')}\n`, 'utf8');
}

/**
 * 把合同点名的凭据预置进任务 worktree（复制 + 0600 + git 排除）。
 *
 * 口径：
 *   - **空清单 ⇒ 零行为差异**（不碰文件系统、不碰 git）；
 *   - dest 逃出 worktree ⇒ 拒（越权 dest 拒绝）；
 *   - 源不存在 / 复制失败 ⇒ 抛错（fail-fast ⇒ 任务不派出）；
 *   - 排除写不进去 ⇒ 抛错（宁可不开工，也不让凭据有机会被 commit）。
 */
export async function applyCredentialPresets(
  input: ApplyCredentialPresetsInput,
): Promise<CredentialPresetApplication> {
  const { presets } = input;
  if (presets.length === 0) return { applied: [], excludeFile: null };
  const root = path.resolve(input.worktreeDirectory);
  const applied: CredentialPresetApplied[] = [];
  for (const preset of presets) {
    const target = path.resolve(root, preset.dest);
    const relative = path.relative(root, target);
    if (relative.length === 0 || relative.startsWith('..') || path.isAbsolute(relative)) {
      throw new Error(`凭据预置被拒：dest 逃出任务工作区（${preset.dest}）`);
    }
    const sourcePath = credentialSourcePath(preset.source);
    const sourceStat = await fs.stat(sourcePath).catch(() => null);
    if (!sourceStat) {
      throw new Error(`凭据预置失败（fail-fast）：源不存在或不可读：${sourcePath}`);
    }
    const kind = await copyCredentialSource(sourcePath, target);
    applied.push({
      source: sourcePath,
      dest: preset.dest,
      kind,
      excludePattern: excludePatternFor(preset.dest, kind),
    });
  }
  const excludeFile = await resolveGitExcludeFile(root);
  await appendExcludePatterns(excludeFile, applied.map((item) => item.excludePattern));
  input.logger?.(
    `[credential-preset] 已预置 ${applied.length} 处凭据（只记引用与落点，不记值）；git exclude=${excludeFile}`,
  );
  return { applied, excludeFile };
}

/**
 * 给工作区托管器套一层**凭据预置**：worktree 建好之后、worker 开跑之前，
 * 把合同点名的凭据预置进去（复制失败 ⇒ prepare 失败 ⇒ 任务不派出）。
 *
 * why 套在 prepare 之后而不是之前：worktree 目录在那之前还不存在。
 * why 不进 app 层托管器内部：本单的写范围落在网关层（合同见派单 allowedPaths），
 *   这里用**包裹**的方式接同一道闸，语义与「在 prepare 相位里做」逐字一致：
 *   worker 看得见凭据之前，预置已经完成。
 */
export function withCredentialPresetLifecycle(
  base: TaskWorkspaceLifecycle,
  options: { readonly logger?: (line: string) => void } = {},
): TaskWorkspaceLifecycle {
  return {
    prepare: async (input: TaskWorkspacePrepareInput): Promise<TaskWorkspaceLease> => {
      const presets = readContractCredentialPresets(input.workspace);
      // 环境产物排除**无条件**应用（缺省清单代码内置，不依赖合同有没有追加键）：
      // task_1798569526236_40 的连坐交付里 worker 没有任何合同键，缺省清单正是那单缺的闸。
      // 解析失败（合同键形状非法）⇒ 抛错 ⇒ prepare 失败 ⇒ 任务不派出（fail-fast）。
      const excludes = readContractEnvironmentExcludes(input.workspace);
      const lease = await base.prepare(input);
      await applyEnvironmentExcludes({
        worktreeDirectory: lease.cwd,
        excludes,
        logger: options.logger,
      });
      if (presets.length === 0) return lease;
      await applyCredentialPresets({
        worktreeDirectory: lease.cwd,
        presets,
        logger: options.logger,
      });
      return lease;
    },
    ...(base.restore ? { restore: base.restore } : {}),
  };
}

// ============================================================================
// 环境产物排除 —— prepWorkspace 相位把已知环境产物写进 git exclude
// （@since task_1798573079346_1 · mission_1798572022726_45）
// ============================================================================
//
// why 要有这道闸（双实证背景）：
//   task_1798569526236_40：worker 按 SPEC 跑 `npm run -s typecheck` 之后，
//   sync-dev-fallback 物化了 `scripts/repo-split/dev-fallback-manifest.json`、
//   node_modules 软链、以及 gitdir 迁移产物 `.git-local/` —— 这些**环境产物**被
//   增量提交纪律的 `git add -A` 卷进 WIP 提交 ⇒ 越界门拒收整条交付，
//   54+25 例全绿的业务交付被环境噪声连坐。
//
// 三条硬纪律：
//   1. **复用凭据预置的写口**：exclude 落点解析（共用目录 info/exclude）与幂等追加
//      就是 applyCredentialPresets 在用的那两个函数 —— 不另起炉灶；
//   2. **默认清单代码内置**：合同只承载**追加**条目（默认清单不写死在合同里），
//      不给追加键 ⇒ 只写缺省清单；
//   3. **不放宽越界门**：git 自己认 exclude ⇒ `git add -A` 之后产物根本不进索引，
//      G2 审计看到的触点集合变小是因为产物**确实没被写进 git**，审计尺一字未动。

/** prepWorkspace 缺省排除的已知环境产物（代码内置；合同只承载追加）。 */
const DEFAULT_ENVIRONMENT_EXCLUDE_PATTERNS: readonly string[] = [
  // why node_modules 不带尾斜杠：它以**软链**形态物化（共享检出软链家族），git 对
  // 「软链之后」的路径不展开（不枚举、不 add）—— 尾斜杠模式撞不上软链本体；
  // 无尾斜杠模式既盖住软链本体也盖住真实目录形态，交付门禁
  // node_modules_real_directory 的软链豁免口径不受影响。
  'node_modules',
  'scripts/repo-split/dev-fallback-manifest.json',
  '.git-local/',
  '.stratix-scratch/',
];

/** 把仓内相对条目归一成 git exclude 模式：目录带尾斜杠（整棵树排除），文件不带，锚在 worktree 根。 */
function environmentExcludePattern(entry: string): string {
  return entry.endsWith('/') ? `/${entry}` : `/${entry}`;
}

/** 合同面读法：`workspace.environment_excludes`（鸭子类型地读，形状非法 ⇒ 抛错 fail-fast）。 */
export function readContractEnvironmentExcludes(workspace: unknown): readonly string[] {
  const raw = (workspace as { environment_excludes?: unknown } | null | undefined)?.environment_excludes;
  const parsed = parseTaskEnvironmentExcludes(raw);
  if (!parsed.ok) throw new Error(`环境产物排除合同非法：${parsed.error}`);
  return parsed.excludes;
}

/** 一次环境产物排除的总结（只记落点与生效清单，不记别的）。 */
export interface EnvironmentExcludesApplication {
  /** 生效的完整排除模式清单（缺省清单 ⊕ 合同追加，已去重）。 */
  readonly patterns: readonly string[];
  /** git exclude 文件的落点。 */
  readonly excludeFile: string;
}

/**
 * 把已知环境产物模式写进这个 worktree 真正认的 git exclude 文件（prepWorkspace 相位）。
 *
 * 口径：
 *   - 复用凭据预置的落点解析与幂等追加写口（resolveGitExcludeFile / appendExcludePatterns）；
 *   - 已存在的 exclude 内容追加不覆盖；幂等（重复 prep 不重复写行）；
 *   - 排除写不进去 ⇒ 抛错（fail-fast ⇒ 任务不派出，与凭据预置同一铁律）；
 *   - 空清单（缺省 ⊕ 追加都空）⇒ 不碰文件系统（零行为差异，与凭据预置的空清单口径一致）。
 */
export async function applyEnvironmentExcludes(
  input: {
    readonly worktreeDirectory: string;
    readonly excludes?: readonly string[];
    readonly logger?: (line: string) => void;
  },
): Promise<EnvironmentExcludesApplication> {
  const root = path.resolve(input.worktreeDirectory);
  const patterns = [
    ...new Set([
      ...DEFAULT_ENVIRONMENT_EXCLUDE_PATTERNS.map(environmentExcludePattern),
      ...(input.excludes ?? []).map(environmentExcludePattern),
    ]),
  ];
  if (patterns.length === 0) {
    throw new Error('环境产物排除失败：生效清单为空（缺省清单缺失？）');
  }
  const excludeFile = await resolveGitExcludeFile(root);
  await appendExcludePatterns(excludeFile, patterns);
  input.logger?.(
    `[environment-excludes] 已预排除 ${patterns.length} 条环境产物模式（缺省 ${DEFAULT_ENVIRONMENT_EXCLUDE_PATTERNS.length}`
    + ` + 合同追加 ${(input.excludes ?? []).length}）；git exclude=${excludeFile}`,
  );
  return { patterns, excludeFile };
}

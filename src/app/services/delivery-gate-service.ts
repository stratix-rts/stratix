/**
 * 文件职责：**交付门禁执行服务的 Node 实现**（SAC C07，DESIGN §8.2 G1 / §8.5）—— pull 任务显式交付且相位落到
 *   completed 之后，由代码（不是 worker）按门禁表跑验证命令、落证据、做裁决：
 *   required 全过 ⇒ 放行（pipeline.stage = gates_passed）；没过且轮次未用尽 ⇒ 返修（spec 追加附注、
 *   任务重置回 queued、旧租约作废、上一轮工作区归档保留不销毁）；轮次用尽 ⇒ 转副驾（needs_copilot + 「需要你」条目）。
 *   改动清单碰保护路径 ⇒ 风险升档（task.risk 与 pipeline.risk 双写 + riskEscalated）。
 * 输入：完成的任务快照、core store 写面、按快照落库口、dataDir（缺省按运行时路径解析）、
 *   可注入的命令执行口 / git 口 / 时钟 / 日志 / kind 词表。
 * 输出：结构化裁决（skipped / workspace_missing / gates_passed / rework / needs_copilot）；
 *   证据落 `<dataDir>/task-artifacts/<taskId>/gates/r<attempt>-<n>.log` + `gates.json`。
 * 禁止事项：
 *   1. 在这里判「交付好不好」以外的内容 —— 门禁只跑配置与 delivery 合同里的命令；
 *   2. 把 worker 可控的文本拼进命令行 —— 命令字符串只来自 pipeline-config.json 与
 *      `task.workspace.delivery.verificationCommands`；worker 改动的文件清单经
 *      `SAC_CHANGED_FILES_FILE` 环境变量指向的清单文件交给命令（`xargs -0` 进 argv，
 *      不经 shell 展开；SAC_BASE_COMMIT / SAC_TASK_ID 同法注入）—— 防注入边界，docs/SAC-GATES.md；
 *   3. 新增任务相位 —— 返修回 queued / 转副驾挂 running 都是对既有相位的合法改写
 *      （状态机没有 completed → queued 入口且 task-machine 不在本切片写范围，故经 store 直写，
 *      与 patchPullTaskPipeline 同一先例；claim.epoch 同步 +1 作废旧 worker 的后续调用）；
 *   4. 挡交付 —— 工作区缺席 / 登记无条目 / 无门禁表等一切前置不满足都按「放行」收场，
 *      只记 skipped 与原因，绝不把任务卡死在 completed 里不动。
 *
 * ============ 门禁命令的沙箱（SAC B06b · REVIEW3 R3-04）============
 *   门禁跑的是 **worker 写的代码**：以前它在沙箱外跑，还带着网关进程的**完整环境变量**
 *   （凭据、令牌、内部地址全在里头）。Linux 上每条命令都经 **同一 bwrap 构造器**
 *   （cli-transport/pid-namespace-command.ts）进沙箱：只读根 + 最小可写集
 *   （工作区 + `<dataDir>/tmp` + `/tmp` + 工作区的 git 目录），env 收敛到白名单
 *   （PATH / HOME / LANG / TMPDIR + 命令自带的 SAC_* 注入）。
 *   非 Linux 没有 bwrap/PID namespace，记录可见降级说明后直接执行；证据中的 wrapper 如实记 unavailable。
 *   开关：`STRATIX_SANDBOX_RO=1` 缺省开；`=0` 回退旧形态（沙箱外 + 全量 env）。
 *
 * ============ 门禁 env 的 world 路径自持（STRATIX_WORLD_PATH）============
 *   门禁跑的是 worker 写的代码，而 worker 的工作区（task-workspaces/<id>/worktree）与
 *   **检出根**（sourceRoot）是兄弟目录 ⇒ sync-dev-fallback 的回退链（env → <仓>/stratix-world
 *   → <仓父目录>/stratix-world）在任务工区里常常三层全空 ⇒ 门禁的 typecheck 前置必红、
 *   任务被冤死（实测 task_1797781201079_33）。合同只能逐条内联 `STRATIX_WORLD_PATH=`，
 *   内联最容易漏 ⇒ 改成**门禁执行口自持**：buildGateEnv 解析 world 路径并注入 requestEnv
 *   （键名与现行内联口径一致）。显式配置（<dataDir>/gate-world.json）优先、可覆盖也可关闭；
 *   否则按 env → <仓>/stratix-world → <仓父目录>/stratix-world 探测，命中才注入。
 *   **不命中就不注入** —— 门禁 env 与今天逐字一致，不掩盖真红。
 *
 * @since SAC C07（门禁执行器、保护路径、返修轮）；沙箱形态：@since SAC B06b。
 */

import { execFile, spawn } from 'child_process';
import { existsSync, promises as fs, statSync } from 'fs';
import path from 'path';

import { normalizeRepoRelativePath } from '@stratix/task-engine';
import type { CharacterTask } from '@stratix/task-engine';

import {
  gateFailureSummary,
  runGates,
  type GateCommandRunner,
  type GateRunRecord,
} from '../../core/pipeline/gate-executor';
import {
  defaultGateTableConfig,
  findProtectedPathHits,
  gatesForKind,
  gatesFromDeliveryContract,
  raiseRiskToHigh,
  validateGateTableConfig,
  type GateTableConfig,
} from '../../core/pipeline/gate-table';
import { isPullTask } from '../../core/task';
import {
  gateReworkVerdict,
  pipelineAfterGateRework,
  pipelineAfterGatesExhausted,
  pipelineAfterGatesPassed,
} from '../../core/task/worker-result';

import { killTree } from './cli-transport/node-process';
import {
  buildPidNamespaceInvocation,
  defaultSandboxWritableDirs,
  parseSandboxRoSwitch,
  readHostPidNamespace,
  SANDBOX_RO_ENV_VAR,
} from './cli-transport/pid-namespace-command';
import {
  detectSandboxAvailability,
  sandboxDegradationMessage,
} from './cli-transport/sandbox-availability';
import type {
  DeliveryGateOutcome,
  DeliveryGatePipelineInput,
  GateGitRunner,
} from './delivery-gate';
import { enqueueReviewTask } from './review-service';
import { resolveRuntimePaths } from './runtime-paths';
import { readTaskWorkspaceRegistry, type TaskWorkspaceRegistryEntry } from './task-workspace-lifecycle-node';
import { ledgerWorkspaceArchived } from './workspace-lifecycle-ledger-node';

/** 门禁命令原始输出的字节上限（证据 .log 落全量封顶，gates.json 只进 ≤4000 码点的尾部）。 */
const GATE_OUTPUT_MAX_BYTES = 1024 * 1024;
/** git 口的单次超时（与工作区登记处同量级）。 */
const GATE_GIT_TIMEOUT_MS = 10_000;
/** 等 settle 落登记的缺省窗口与轮询拍子（settle 是 completePullTask 事件回路里异步 kicked 的）。 */
const DEFAULT_WORKSPACE_WAIT_MS = 15_000;
const DEFAULT_WORKSPACE_POLL_MS = 250;
/** 失败摘要进 spec 附注 / 提问正文的码点预算（附注短、提问长 —— 提问是给副驾看的正文）。 */
const FAILURE_NOTE_MAX_CODE_POINTS = 600;
const FAILURE_QUESTION_MAX_CODE_POINTS = 2000;
/** taskId 的路径安全形状（登记处 safeTaskId 同一把尺；门禁目录名只用它拼）。 */
const SAFE_TASK_ID = /^[A-Za-z0-9_-]+$/;

export type { DeliveryGateOutcome, DeliveryGatePipelineInput, GateGitRunner } from './delivery-gate';

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** 临时文件 + rename 的原子写（JSON；与登记处 writeRegistry 同一手法）。 */
async function writeJsonAtomic(filePath: string, value: unknown): Promise<void> {
  const temporary = `${filePath}.tmp`;
  await fs.writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  await fs.rename(temporary, filePath);
}

/** 按码点截尾（复用执行器的预算切法，不切坏代理对）。 */
function clampCodePoints(text: string, budget: number): string {
  const points = Array.from(text);
  return points.length <= budget ? text : points.slice(0, budget).join('');
}

/** 读 `<dataDir>/pipeline-config.json`；缺席按缺省；坏文件 / 校验不过降级缺省 + 一次性告警。 */
async function loadGateTableConfig(
  dataDir: string,
  knownKinds: readonly string[] | undefined,
  logger: (line: string) => void,
): Promise<GateTableConfig> {
  const configPath = path.join(dataDir, 'pipeline-config.json');
  let raw: string;
  try {
    raw = await fs.readFile(configPath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return defaultGateTableConfig();
    logger(`[delivery-gate] pipeline-config.json 读取失败，降级为缺省门禁表：${describe(error)}`);
    return defaultGateTableConfig();
  }
  try {
    const verdict = validateGateTableConfig(JSON.parse(raw), knownKinds ? { knownKinds } : undefined);
    if (verdict.ok) return verdict.config;
    logger(`[delivery-gate] pipeline-config.json 不合法，降级为缺省门禁表：${verdict.problems.join('；')}`);
  } catch (error) {
    logger(`[delivery-gate] pipeline-config.json 不是合法 JSON，降级为缺省门禁表：${describe(error)}`);
  }
  return defaultGateTableConfig();
}

/**
 * 读 `<dataDir>/gate-world.json`（运行时显式配置面）：`{"worldPath": "<绝对路径>"}` = 覆盖、
 *   `{"worldPath": false}` = 关闭（即便回退链命中也不注入）；缺席 / 坏文件 = 未配置（走回退链）。
 * why 独立一个文件、不塞进 pipeline-config.json：那份是**门禁表**配置，
 *   缺 `gates` 键会按空表处理（所有 kind 落到 delivery 合同）⇒ 只想改 world 路径却顺手
 *   把门禁表清空是事故。world 路径与门禁表两件事、两处配置。
 */
async function loadWorldConfig(
  dataDir: string,
  logger: (line: string) => void,
): Promise<string | null | undefined> {
  const configPath = path.join(dataDir, WORLD_CONFIG_FILE);
  let raw: string;
  try {
    raw = await fs.readFile(configPath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return undefined;
    logger(`[delivery-gate] ${WORLD_CONFIG_FILE} 读取失败，按未配置处理：${describe(error)}`);
    return undefined;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    logger(`[delivery-gate] ${WORLD_CONFIG_FILE} 不是合法 JSON，按未配置处理：${describe(error)}`);
    return undefined;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    logger(`[delivery-gate] ${WORLD_CONFIG_FILE} 不是对象，按未配置处理`);
    return undefined;
  }
  const value = (parsed as { worldPath?: unknown }).worldPath;
  if (value === undefined) return undefined;
  if (value === false || value === null) return null; // 关闭
  if (typeof value === 'string') return value === '' ? null : value; // 空串 = 关闭
  logger(`[delivery-gate] ${WORLD_CONFIG_FILE} 的 worldPath 不是字符串/布尔，按未配置处理`);
  return undefined;
}

/**
 * 门禁命令的 env 白名单（SAC B06b · REVIEW3 R3-04）：门禁跑的是 **worker 写的代码**，
 *   以前带着网关进程的**完整环境变量**在沙箱外跑（凭据、令牌、内部地址全在里头）。
 *   沙箱形态下只给这四个：PATH（找 npm/npx）、HOME（npm 缓存与配置）、LANG（字符集）、
 *   TMPDIR（临时文件；缺省钉 `<dataDir>/tmp`，那也在可写白名单里）。
 *   另加命令自带的 `SAC_*` 注入（基点提交号 / 任务 id / 改动清单文件路径）。
 */
export const GATE_ENV_WHITELIST: readonly string[] = Object.freeze(['PATH', 'HOME', 'LANG', 'TMPDIR']);

/**
 * world 仓路径的环境变量键名（**键名与现行内联口径一致**）：合同里手写的
 *   `STRATIX_WORLD_PATH=<对端仓>`、scripts/sync-dev-fallback.mjs 读的是同一个键，
 *   门禁注入的就是它 ⇒ 门禁命令与合同内联拿到的是同一份口径。
 */
export const WORLD_PATH_ENV_VAR = 'STRATIX_WORLD_PATH';

/**
 * world 仓的**判定标记**（目录里得有这一层才算数）。
 * why 不用「目录存在」当判据：本仓里 `stratix-world` 是一个**未初始化的 gitlink**
 *   （mode 160000、仓内没有 .gitmodules 映射）⇒ 检出后它在工作树里是个**空目录**。
 *   只判「目录存在」会把那个空壳当命中 ⇒ 注入进去的路径没有 World 面 ⇒
 *   sync-dev-fallback 照样报「找不到 stratix-world 仓」⇒ 门禁照红（等于没修）。
 *   同一把尺：scripts/sync-dev-fallback.mjs 的 resolveWorldRoot 也是判 `src/hud` 在不在。
 */
const WORLD_MARKER_DIR = path.join('src', 'hud');

/**
 * 运行时显式配置文件名（落在 `<dataDir>`，不进 git）：
 *   `{"worldPath": "<绝对路径>"}` = 覆盖（不探测）；`{"worldPath": false}` = 关闭（不注入）。
 * 缺席 = 未配置 ⇒ 走回退链探测。
 */
const WORLD_CONFIG_FILE = 'gate-world.json';

/** world 路径的解析输入（显式配置 + env 取值来源 + 回退链的仓根候选）。 */
export interface GateWorldPathOptions {
  /** env 取值来源（缺省 `process.env`）。 */
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** 显式配置：非空字符串 = 覆盖（不探测）；null / 空串 = 关闭（不注入）；缺省 = 走回退链探测。 */
  readonly worldPath?: string | null;
  /** 回退链的「仓根」候选（按序）：每个仓根探 `<root>/stratix-world` → `<root>/../stratix-world`。 */
  readonly repoRoots?: readonly string[];
}

/** 这个候选是不是一个 world 仓（目录存在 + 标记层在；见 WORLD_MARKER_DIR 的 why）。 */
function isWorldRepo(candidate: string): boolean {
  try {
    if (!existsSync(path.join(candidate, WORLD_MARKER_DIR))) return false;
    return statSync(candidate).isDirectory();
  } catch {
    return false;
  }
}

/**
 * 解析门禁要注入的 world 仓路径（**门禁 env 自持**：门禁命令自己带 STRATIX_WORLD_PATH，
 *   不再靠合同逐条内联 —— 内联最容易漏，漏一次就冤死一单）。
 *   ① 显式配置优先：给了路径就覆盖（**不探测、也不校验存在** —— 路径写错时门禁照实红，
 *      不拿别的仓顶替）；给了 null / 空串就**关闭**（即便回退链命中也不注入）；
 *   ② 否则按 env → `<仓>/stratix-world` → `<仓父目录>/stratix-world` 顺序探测，
 *      命中（是 world 仓，见 isWorldRepo）即注入。
 * 探测不中 ⇒ 返回 null ⇒ 门禁 env 与今天逐字一致（不掩盖真红）。
 */
export function resolveGateWorldPath(options: GateWorldPathOptions): string | null {
  const explicit = options.worldPath;
  if (explicit !== undefined) {
    const trimmed = explicit === null ? '' : explicit.trim();
    if (trimmed === '') return null;
    return path.resolve(trimmed);
  }
  const source = options.env ?? process.env;
  const candidates: string[] = [];
  const fromEnv = source[WORLD_PATH_ENV_VAR];
  if (typeof fromEnv === 'string' && fromEnv.trim() !== '') candidates.push(fromEnv.trim());
  for (const root of options.repoRoots ?? []) {
    if (typeof root !== 'string' || root.trim() === '') continue;
    candidates.push(path.join(root, 'stratix-world'));
    candidates.push(path.join(path.dirname(root), 'stratix-world'));
  }
  for (const candidate of candidates) {
    if (isWorldRepo(candidate)) return path.resolve(candidate);
  }
  return null;
}

/** world 路径的注入项（命中才有；显式关闭时是空对象）。 */
function worldPathEnv(options: GateWorldPathOptions): Record<string, string> {
  const resolved = resolveGateWorldPath(options);
  return resolved === null ? {} : { [WORLD_PATH_ENV_VAR]: resolved };
}

/** 命令执行口的装配选项。 */
export interface GateCommandRunnerOptions {
  /** 数据目录（`<dataDir>/tmp` 是 TMPDIR 的缺省落点，也是白名单的一处）。 */
  readonly dataDir: string;
  /** 沙箱收紧（只读根 + 最小可写集）；缺省按 `STRATIX_SANDBOX_RO` 解析（缺省开）。 */
  readonly sandbox?: boolean;
  /** env 取值来源（缺省 `process.env`）。 */
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** 日志口（只记开关裁决，不回显环境变量的值）。 */
  readonly logger?: (line: string) => void;
  /** 平台覆盖（测试用；缺省取当前进程平台）。 */
  readonly platform?: NodeJS.Platform;
  /** world 仓路径的显式配置（覆盖 / 关闭）；缺省按回退链探测（见 resolveGateWorldPath）。 */
  readonly worldPath?: string | null;
  /** 回退链探测用的仓根候选（任务工作区目录 / 检出根）；缺省没有仓根 ⇒ 只探 env。 */
  readonly repoRoots?: readonly string[];
}

/** 门禁命令的环境变量（白名单 + 命令自带注入；沙箱形态下**不再**继承网关的全量 env）。 */
function buildGateEnv(
  options: GateCommandRunnerOptions,
  requestEnv: Readonly<Record<string, string>> | undefined
): Record<string, string> {
  const source = options.env ?? process.env;
  const env: Record<string, string> = {};
  for (const key of GATE_ENV_WHITELIST) {
    if (key === 'TMPDIR') continue; // TMPDIR 单独钉（见下），不跟宿主的一起走。
    const value = source[key];
    if (value !== undefined && value !== '') env[key] = value;
  }
  // TMPDIR 钉 `<dataDir>/tmp`：它必定在可写白名单里（白名单缺省就含它），
  //   跟宿主那个不一定在白名单里的 TMPDIR 走 ⇒ 命令写临时文件会撞只读根。
  env.TMPDIR = path.join(options.dataDir, 'tmp');
  // world 路径自持：命中才注入（不命中 ⇒ env 与今天逐字一致，不掩盖真红）；
  //   命令自带的 requestEnv 后写 ⇒ 逐命令显式给的 STRATIX_WORLD_PATH 更优先。
  Object.assign(env, worldPathEnv(options));
  for (const [key, value] of Object.entries(requestEnv ?? {})) env[key] = value;
  return env;
}

/**
 * 缺省命令执行口：`bash -lc` spawn，输出双向合并封顶 1MB，到点 SIGKILL（timedOut = true）。
 * 沙箱形态（SAC B06b）：整条命令经 **同一 bwrap 构造器** 进沙箱（只读根 + 最小可写集），
 *   env 收敛到白名单 —— 门禁跑的是 worker 写的代码，不该带着网关的全量环境变量在沙箱外跑。
 * @since SAC B06b 增加了沙箱形态与 env 白名单。
 */
export function createGateCommandRunner(options: GateCommandRunnerOptions): GateCommandRunner {
  const logger = options.logger ?? ((): void => undefined);
  const source = options.env ?? process.env;
  const parsed = parseSandboxRoSwitch(source[SANDBOX_RO_ENV_VAR]);
  if (options.sandbox === undefined && parsed.error !== undefined) {
    logger(`[delivery-gate] ${parsed.error}`);
  }
  const sandboxOn = options.sandbox ?? parsed.enabled;
  const sandboxAvailability = sandboxOn
    ? detectSandboxAvailability({ platform: options.platform })
    : null;
  if (sandboxAvailability?.available === false && sandboxAvailability.platform !== 'linux') {
    logger(`[delivery-gate] ${sandboxDegradationMessage(sandboxAvailability)}`);
  }
  return async (request) => {
    let spawnCommand = 'bash';
    let spawnArgs: readonly string[] = ['-lc', request.command];
    if (sandboxOn && sandboxAvailability?.available === false && sandboxAvailability.platform === 'linux') {
      return {
        exit: null,
        timedOut: false,
        output: `沙箱建立失败（fail closed，不回退宿主直跑）：${sandboxAvailability.reason ?? 'bwrap 不可用'}`,
      };
    }
    if (sandboxAvailability?.available) {
      // TMPDIR 的落点必须在白名单里，而白名单只给**已存在**的目录 ⇒ 先把它建出来。
      await fs.mkdir(path.join(options.dataDir, 'tmp'), { recursive: true });
      // 白名单：任务工作区（门禁的 cwd）+ `<dataDir>/tmp` + `/tmp` + 工作区的 git 目录。
      // Linux 上读不到宿主 ns 仍 fail closed；非 Linux 已在上方选择可见降级。
      try {
        const invocation = buildPidNamespaceInvocation(spawnCommand, spawnArgs, readHostPidNamespace(), {
          roRoot: true,
          writableDirs: defaultSandboxWritableDirs({
            worktreePath: request.cwd,
            dataDir: options.dataDir,
          }),
        });
        spawnCommand = invocation.command;
        spawnArgs = invocation.args;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return {
          exit: null,
          timedOut: false,
          output: `沙箱建立失败（fail closed，不回退宿主直跑）：${message}`,
        };
      }
    }
    const env = sandboxOn
      ? buildGateEnv(options, request.env)
      : { ...source, ...worldPathEnv(options), ...(request.env ?? {}) };
    return await new Promise((resolve) => {
      const child = spawn(spawnCommand, [...spawnArgs], {
        cwd: request.cwd,
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
        detached: process.platform !== 'win32',
      });
      let output = '';
      let truncated = false;
      let timedOut = false;
      const append = (chunk: Buffer): void => {
        if (output.length >= GATE_OUTPUT_MAX_BYTES) {
          truncated = true;
          return;
        }
        output += chunk.toString('utf8');
        if (output.length > GATE_OUTPUT_MAX_BYTES) {
          output = output.slice(0, GATE_OUTPUT_MAX_BYTES);
          truncated = true;
        }
      };
      child.stdout?.on('data', append);
      child.stderr?.on('data', append);
      const timer = setTimeout(() => {
        timedOut = true;
        // 杀整棵进程组（bwrap + bash + 孙进程），不是只杀直接子进程（R3-06）。
        killTree(child, 'SIGKILL');
      }, request.timeoutMs);
      child.on('error', (error) => {
        clearTimeout(timer);
        resolve({ exit: null, timedOut: false, output: `进程启动失败：${describe(error)}` });
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        if (truncated) output += `\n[stratix] 输出截断：超过 ${GATE_OUTPUT_MAX_BYTES} 字节`;
        resolve({ exit: code, timedOut, output });
      });
    });
  };
}

/** 缺省 git 口：execFile + 超时 + 16MB stdout（导出给 review-service 的裁决返修回收用同一把尺）。 */
export const execGateGit: GateGitRunner = (cwd, args) => {
  return new Promise<string>((resolve, reject) => {
    execFile(
      'git',
      args,
      { cwd, timeout: GATE_GIT_TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024, windowsHide: true },
      (error, stdout) => {
        if (error) reject(error);
        else resolve(stdout);
      }
    );
  });
};

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * 等 settle 把登记条目挪出 active（settle 在 completePullTask 的事件回路里异步 kicked；
 * 门禁要在它的 WIP commit 之后跑，否则 diff 漏最后一个提交）。
 * 条目**不存在 ⇒ 立即返回**（登记条目在认领时由 prepare 创建、settle 只改状态 —— 交付时该存在
 * 的条目不存在就是不存在，不会晚到）；条目还在 active 才轮询等 settle，等满窗口按现状继续。
 */
async function waitForSettledWorkspace(
  dataDir: string,
  taskId: string,
  waitMs: number,
  pollMs: number,
  now: () => number,
): Promise<{ entry: TaskWorkspaceRegistryEntry | null; waitTimedOut: boolean }> {
  const readEntry = async (): Promise<TaskWorkspaceRegistryEntry | null> => {
    const tasks = await readTaskWorkspaceRegistry(dataDir).catch((): readonly TaskWorkspaceRegistryEntry[] => []);
    return tasks.find((item) => item.taskId === taskId) ?? null;
  };
  let entry = await readEntry();
  if (!entry || entry.state !== 'active') return { entry, waitTimedOut: false };
  const deadline = now() + waitMs;
  while (now() < deadline) {
    await sleep(pollMs);
    entry = await readEntry();
    if (entry && entry.state !== 'active') return { entry, waitTimedOut: false };
  }
  return { entry, waitTimedOut: true };
}

/**
 * 返修前把上一轮的交付现场**挪开归档**，不销毁任何东西（R3-07）：
 *   `git worktree move` 把上一轮的 worktree 目录挪到 `-r<attempt>`（git 登记跟着走，内容
 *   一个字节不动），分支**原样保留**（上一轮的提交全在分支上）；worktree 清理只发生在任务
 *   终态，返修路径上没有 remove / prune / branch -D。
 * why 必须挪：认领侧 prepare 每次都硬跑 `worktree add -b <branch> <同一目录>`，分支已存在、
 *   目录已存在都会 fatal（实测）—— 路径必须腾出来，下一轮工作区才能在**同一路径**重建。
 * 下一轮怎么「接着干」：返修裁决把任务的 workspace 合同改写为 `branch = <branch>-r<round>`、
 *   `baseRef = 上一轮 HEAD`，prepare 在原路径新建 worktree 时基点就是上一轮的提交 ⇒ 新
 *   worker 打开工作区看到的是上一轮做完的样子（提交都在祖先链上），接着改，不是从零重做。
 * 挪不动（git 太老 / 目录被占）只记问题、按未归档处理：返修照常裁决，下一轮认领失败是
 * 可诊断的普通失败，不绑架返修。
 */
export async function archiveReworkWorkspace(
  dataDir: string,
  entry: TaskWorkspaceRegistryEntry,
  attempt: number,
  runGit: GateGitRunner,
  now: () => number,
  logger: (line: string) => void,
): Promise<{ readonly directory: string; readonly branch: string } | null> {
  if (entry.state !== 'retained') return null;
  const archivedDirectory = `${entry.directory}-r${attempt}`;
  const nextBranch = `${entry.branch}-r${attempt + 1}`;
  try {
    await runGit(entry.sourceRoot, ['worktree', 'move', entry.directory, archivedDirectory]);
  } catch (error) {
    logger(`[delivery-gate] 返修归档失败，上一轮工作区留在原位（${entry.taskId}）：${describe(error)}`);
    return null;
  }
  // 登记条目跟着挪（本地读-改-写，写整份文件；分支字段不动 —— 归档工作区仍在它上面）。
  try {
    const tasks = await readTaskWorkspaceRegistry(dataDir);
    const next = tasks.map((item) =>
      item.taskId === entry.taskId && item.state === 'retained'
        ? { ...item, directory: archivedDirectory, endedAt: new Date(now()).toISOString() }
        : item
    );
    await writeJsonAtomic(path.join(dataDir, 'task-workspaces', 'registry.json'), { version: 1, tasks: next });
  } catch (error) {
    logger(`[delivery-gate] 返修归档后登记处更新失败（${entry.taskId}）：${describe(error)}`);
  }
  // SAC W2 交付二：归档成功 ⇒ 落账 archived（门禁与评审两个调用点共用本函数，钩子挂一处盖两边）。
  // 记账是旁路：no-throw 纪律 + 本地再兜一层 —— 迁移落账的任何异常都不得改写归档的返回语义。
  try {
    await ledgerWorkspaceArchived(
      dataDir,
      {
        taskId: entry.taskId,
        path: archivedDirectory,
        branch: entry.branch,
        baseCommit: entry.baseCommit,
      },
      logger,
    );
  } catch (error) {
    logger(`[delivery-gate] 返修归档落账异常（${entry.taskId}）：${describe(error)}`);
  }
  return { directory: archivedDirectory, branch: nextBranch };
}

/** 计算这一轮证据的流水号：扫 `r<attempt>-<n>.log`，同 attempt 取最大 n + 1。 */
async function nextGateRunIndex(gatesDirectory: string, attempt: number): Promise<number> {
  try {
    const names = await fs.readdir(gatesDirectory);
    let max = 0;
    for (const name of names) {
      const match = /^r(\d+)-(\d+)\.log$/.exec(name);
      if (match && Number(match[1]) === attempt) max = Math.max(max, Number(match[2]));
    }
    return max + 1;
  } catch {
    return 1;
  }
}

/**
 * 交付门禁管线（completePullTask 成功收尾处 fire-and-forget 调用）。
 * 前置不满足一律 skipped（零写）；工作区缺席写一份「诚实降级」的 gates.json；
 * 其余按 跑门禁 → 落证据 → 升档 → 裁决 三步走。
 */
export async function runDeliveryGatePipeline(
  input: DeliveryGatePipelineInput
): Promise<DeliveryGateOutcome> {
  const { task } = input;
  const logger = input.logger ?? ((): void => undefined);
  const now = input.now ?? ((): number => Date.now());

  // ---- 守卫（全部零写）：非 pull / 无工作区配置的任务不在本切片门禁范围，交付照旧放行。 ----
  if (!isPullTask(task)) return { action: 'skipped', reason: 'not_pull' };
  if (task.workspace === undefined) return { action: 'skipped', reason: 'no_workspace' };
  if (!SAFE_TASK_ID.test(task.id)) return { action: 'skipped', reason: 'bad_task_id' };

  const dataDir = input.dataDir ?? resolveRuntimePaths().dataDir;
  const runGit = input.runGit ?? execGateGit;

  // ---- 等 settle 落登记（超时按现状继续，证据里如实记）。 ----
  const { entry, waitTimedOut } = await waitForSettledWorkspace(
    dataDir,
    task.id,
    input.workspaceWaitMs ?? DEFAULT_WORKSPACE_WAIT_MS,
    input.workspacePollMs ?? DEFAULT_WORKSPACE_POLL_MS,
    now
  );
  if (!entry) return { action: 'skipped', reason: 'no_workspace_entry' };

  // ---- 门禁清单：kind 表 → delivery 合同 → 都没有就放行。 ----
  const config = await loadGateTableConfig(dataDir, input.knownKinds, logger);
  const kind = task.labels?.kind ?? null;
  const contract = task.workspace.delivery;
  const fromTable = gatesForKind(config, kind);
  const gates = fromTable ?? (contract ? gatesFromDeliveryContract(contract) : null);
  if (gates === null) return { action: 'skipped', reason: 'no_gates' };

  const attempt = task.pipeline?.attempts ?? 1;
  const gatesDirectory = path.join(dataDir, 'task-artifacts', task.id, 'gates');
  await fs.mkdir(gatesDirectory, { recursive: true });
  const runIndex = await nextGateRunIndex(gatesDirectory, attempt);
  const gatesJsonPath = path.join(gatesDirectory, 'gates.json');

  // ---- 工作区缺席（回收过 / 外部删了）：写一份诚实降级的证据，放行不挡交付。 ----
  if (!(await pathExists(entry.directory))) {
    await writeJsonAtomic(gatesJsonPath, {
      version: 1,
      taskId: task.id,
      attempt,
      run: runIndex,
      kind,
      gateSource: fromTable ? 'table' : 'delivery',
      workspace: null,
      skipped: 'workspace_missing',
      gates: [],
      passed: true,
      score: 1,
    });
    logger(`[delivery-gate] ${task.id} 的工作区目录已不在（${entry.directory}），门禁跳过、交付放行`);
    return { action: 'workspace_missing', evidencePath: gatesJsonPath };
  }

  // ---- 改动清单（相对基点；quotePath=off 保 UTF-8 文件名原样）→ 保护路径命中。 ----
  let changedFiles: string[] = [];
  try {
    const raw = await runGit(entry.directory, [
      '-c', 'core.quotePath=off', 'diff', '--name-only', `${entry.baseCommit}..HEAD`,
    ]);
    changedFiles = raw
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.length > 0)
      .flatMap((line) => {
        try {
          const normalized = normalizeChangedPath(line);
          return normalized ? [normalized] : [];
        } catch (error) {
          logger(`[delivery-gate] 改动路径不合法，跳过：${line}（${describe(error)}）`);
          return [];
        }
      });
  } catch (error) {
    logger(`[delivery-gate] ${task.id} 的改动清单取不到（git diff 失败），按空清单继续：${describe(error)}`);
  }
  changedFiles = [...new Set(changedFiles)].sort();
  const protectedHits = findProtectedPathHits(changedFiles, config.protectedPaths);
  const escalated = protectedHits.length > 0;
  const risk = escalated ? raiseRiskToHigh(task.risk) : undefined;
  // 升档的落库形状：task.risk 与 pipeline.risk 双写 + riskEscalated（risk 必有 —— escalated 蕴含 risk 非空）。
  const taskEscalation = escalated && risk ? { risk } : {};
  const pipelineEscalation = escalated && risk ? { risk, riskEscalated: true as const } : {};

  // ---- 跑门禁（命令来自配置 / delivery 合同；worker 只经清单文件参与）----
  // 沙箱里 TMPDIR 钉到 <dataDir>/tmp，先保证目录在（jest / tsc 等会往临时目录写）。
  const gateTmpDir = path.join(dataDir, 'tmp');
  await fs.mkdir(gateTmpDir, { recursive: true });
  const changedFilesPath = path.join(gatesDirectory, `changed-files-r${attempt}-${runIndex}.txt`);
  await fs.writeFile(changedFilesPath, `${changedFiles.join('\n')}\n`, 'utf8');
  // ---- world 路径自持（门禁 env 自己带 STRATIX_WORLD_PATH，不靠合同逐条内联）----
  //   显式配置（<dataDir>/gate-world.json）优先；否则按 env → <仓>/stratix-world →
  //   <仓父目录>/stratix-world 探测。仓根候选 = 任务工作区目录 + 检出根（sourceRoot）：
  //   任务工作区是检出根的**兄弟**（task-workspaces/<id>/worktree），world 仓通常挨着
  //   **检出根**（<检出根父目录>/stratix-world）⇒ 两组仓根都要探，否则在任务工区里永远探不到。
  const worldConfig = await loadWorldConfig(dataDir, logger);
  const worldOptions: GateWorldPathOptions = {
    ...(input.env !== undefined ? { env: input.env } : {}),
    ...(worldConfig !== undefined ? { worldPath: worldConfig } : {}),
    repoRoots: [entry.directory, entry.sourceRoot],
  };
  const resolvedWorldPath = resolveGateWorldPath(worldOptions);

  const summary = await runGates({
    gates,
    cwd: entry.directory,
    run:
      input.runGateCommand ??
      createGateCommandRunner({
        dataDir,
        ...(input.env !== undefined ? { env: input.env } : {}),
        ...(input.logger ? { logger: input.logger } : {}),
        ...(worldConfig !== undefined ? { worldPath: worldConfig } : {}),
        repoRoots: worldOptions.repoRoots,
      }),
    env: {
      SAC_BASE_COMMIT: entry.baseCommit,
      SAC_TASK_ID: task.id,
      SAC_CHANGED_FILES_FILE: changedFilesPath,
    },
    now,
  });

  // ---- 证据：每条门禁一个 r<attempt>-<n>.log（全量封顶输出），汇总进 gates.json。 ----
  const startedAt = new Date(now()).toISOString();
  const logFiles: readonly { name: string; file: string }[] = await Promise.all(
    summary.gates.map(async (gate, index) => {
      const file = path.join(gatesDirectory, `r${attempt}-${runIndex + index}.log`);
      await fs.writeFile(file, gateLogFileBody(gate), 'utf8');
      return { name: gate.name, file };
    })
  );
  const sandboxEvidence = detectSandboxAvailability();
  const evidence = {
    version: 1,
    taskId: task.id,
    attempt,
    run: runIndex,
    kind,
    gateSource: fromTable ? ('table' as const) : ('delivery' as const),
    workspace: { directory: entry.directory, branch: entry.branch, baseCommit: entry.baseCommit },
    ...(waitTimedOut ? { workspaceWaitTimedOut: true } : {}),
    baseCommit: entry.baseCommit,
    changedFilesPath,
    changedFiles,
    protectedPathHits: protectedHits,
    env: {
      SAC_BASE_COMMIT: entry.baseCommit,
      SAC_TASK_ID: task.id,
      SAC_CHANGED_FILES_FILE: changedFilesPath,
    },
    // world 路径注入结果（null = 没命中，门禁 env 与今天逐字一致）。
    worldPath: resolvedWorldPath,
    sandbox: {
      wrapper: sandboxEvidence.available ? 'bwrap-pid-namespace' : 'unavailable',
      ...(sandboxEvidence.available
        ? {}
        : { degradation: sandboxDegradationMessage(sandboxEvidence) }),
      tmpDir: gateTmpDir,
      envWhitelist: [...GATE_ENV_WHITELIST],
    },
    startedAt,
    finishedAt: new Date(now()).toISOString(),
    passed: summary.passed,
    score: summary.score,
    gates: summary.gates,
    logFiles,
  };
  await writeJsonAtomic(gatesJsonPath, evidence);

  // ---- 裁决（core 纯函数）→ 写任务 → 落库。 ----
  const failureSummary = clampCodePoints(gateFailureSummary(summary.gates), FAILURE_QUESTION_MAX_CODE_POINTS);
  const writeTask = (mutate: (current: CharacterTask) => CharacterTask): CharacterTask | null => {
    const next = input.manager.store.setState((state) => ({
      ...state,
      tasks: state.tasks ? state.tasks.map((item) => (item.id === task.id ? mutate(item) : item)) : state.tasks,
    }));
    const updated = next.tasks?.find((item) => item.id === task.id) ?? null;
    if (updated) {
      try {
        input.persistTask(updated);
      } catch (error) {
        logger(`[delivery-gate] ${task.id} 落库回调抛错：${describe(error)}`);
      }
    }
    return updated;
  };

  if (summary.passed) {
    const gated = writeTask((current) => ({
      ...current,
      ...taskEscalation,
      pipeline: pipelineAfterGatesPassed(current.pipeline, { lastGateRun: gatesJsonPath, ...pipelineEscalation }),
    }));
    // SAC C08：过门禁的交付接一次跨模型评审 —— 评审任务入队 fire-and-forget（失败只记日志，不挡交付回执）。
    void enqueueReviewTask({
      reviewedTask: gated ?? task,
      manager: input.manager,
      persistTask: input.persistTask,
      gatesEvidencePath: gatesJsonPath,
      dataDir,
      logger,
    }).catch((error: unknown) => logger(`[delivery-gate] ${task.id} 评审任务入队失败：${describe(error)}`));
    return {
      action: 'gates_passed',
      lastGateRun: gatesJsonPath,
      score: summary.score,
      riskEscalated: escalated,
    };
  }

  if (gateReworkVerdict(task.pipeline).action === 'rework') {
    // 上一轮现场挪开归档（不销毁：worktree move + 分支原样保留），下一轮从上一轮 HEAD 接着干。
    const archived = await archiveReworkWorkspace(dataDir, entry, attempt, runGit, now, logger);
    const roundOneHead = entry.headCommit ?? entry.baseCommit;
    // 附注进 spec（无 spec 的任务按 prompt 造 v1），version 随之一并递增；
    // 附注末尾带上上一轮交付的去向与证据位置（R3-07：新 worker 要找得到上一轮做了什么）。
    const note = clampCodePoints(
      [
        gateFailureSummary(summary.gates),
        archived
          ? `上一轮交付已保留：分支 ${entry.branch}（HEAD ${roundOneHead.slice(0, 12)}、目录 ${archived.directory}），下一轮在同一工作区路径从该提交接着改；证据 ${gatesJsonPath}`
          : `上一轮工作区未归档成功（见服务日志），下一轮认领可能失败`,
      ].join('；'),
      FAILURE_NOTE_MAX_CODE_POINTS
    );
    const spec = task.spec
      ? { ...task.spec, version: task.spec.version + 1, notes: [...(task.spec.notes ?? []), note] }
      : { text: task.prompt, version: 1, notes: [note] };
    const pipeline = pipelineAfterGateRework(task.pipeline, failureSummary);
    const claim = task.claim;
    writeTask((current) => ({
      ...current,
      spec,
      // 相位回 queued：状态机没有 completed → queued 入口（task-machine 不在本切片写范围），
      // 直写与 patchPullTaskPipeline 同一先例；claim.epoch +1 + expiredAt 作废旧 worker 的后续调用
      //（下一次认领机器再 +1，互不依赖）。startedAt/endedAt 清零 = 一轮新的开始。
      status: 'queued',
      startedAt: null,
      endedAt: null,
      ...(claim ? { claim: { ...claim, epoch: claim.epoch + 1, expiredAt: now() } } : {}),
      // workspace 合同改写（R3-07）：下一轮 prepare 用新分支名 + 上一轮 HEAD 当基点，
      // 在原路径重建 worktree ⇒ 新 worker 从上一轮的落点接着干。
      ...(archived && current.workspace
        ? { workspace: { ...current.workspace, baseRef: roundOneHead, branch: archived.branch } }
        : {}),
      ...taskEscalation,
      pipeline: { ...pipeline, ...pipelineEscalation },
    }));
    return { action: 'rework', round: attempt + 1, evidencePath: gatesJsonPath };
  }

  // 轮次用尽：转副驾。相位拉回 running + needs_copilot + 挂起提问（B04 task_question 通道落点：
  // 租约巡检豁免 needs_copilot、F-03 四小时提问超时兜底）。
  const pipeline = pipelineAfterGatesExhausted(task.pipeline, failureSummary, {
    text: failureSummary,
    askedAt: now(),
  });
  writeTask((current) => ({
    ...current,
    status: 'running',
    endedAt: null,
    ...taskEscalation,
    pipeline: { ...pipeline, ...pipelineEscalation },
  }));
  logger(`[delivery-gate] ${task.id} 门禁两轮未过，转副驾（needs_copilot）`);
  return { action: 'needs_copilot', lastGateRun: gatesJsonPath, riskEscalated: escalated };
}

/** 改动路径归一化（仓库相对 POSIX；对绝对路径 / .. / .git 拒收）。 */
function normalizeChangedPath(line: string): string {
  return normalizeRepoRelativePath(line);
}

/** 单条门禁的 .log 证据正文（头部元信息 + 全量封顶输出）。 */
function gateLogFileBody(gate: GateRunRecord): string {
  const header = [
    `gate: ${gate.name}`,
    `command: ${gate.command}`,
    `required: ${gate.required}`,
    `exit: ${gate.exit === null ? 'signal/null' : String(gate.exit)}`,
    `timed_out: ${gate.timedOut}`,
    `duration_ms: ${gate.durationMs}`,
    '',
  ].join('\n');
  return `${header}${gate.logTail}\n`;
}

async function pathExists(target: string): Promise<boolean> {
  try {
    await fs.stat(target);
    return true;
  } catch {
    return false;
  }
}

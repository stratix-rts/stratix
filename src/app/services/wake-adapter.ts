/**
 * 文件职责：**真唤醒 adapter**（SAC B05b · F-01 / F-07 闭环）—— 把泵签的唤醒票真递给一个
 *   无头 worker 进程：取 plan 首选任务，拼一份 ≤4000 字的开工 prompt（票 id + 票密钥、任务 id 与
 *   标题、任务 worktree 路径、交付协议一句话），按能力登记表记录的通道起 worker 进程。
 *   通道 = 能力键 `<通道>+<模型>` 的通道段（parseCapabilityKey，第一个 + 处切）；B05b 只接
 *   **openclaw**，且恒用 B06a 的**嵌入式 exec 形态**（`openclaw agent exec`，argv 由
 *   `buildOpenclawExecArgs` 拼 —— exec 是 wake 自己的参数，不读 STRATIX_OPENCLAW_EXEC 的
 *   service 级开关：那口开关管的是既有执行环的形态，两者语义不同）。
 * 输入：WakePlan + IssuedWakeTicket + 数据目录（worktree / tmp 的确定性落点）+ 任务读口 +
 *   进程工厂（缺省 = bwrap PID namespace 包裹的组合根真工厂；单测注入假 shim）。
 * 输出：wake 函数 —— 成功回 `{ channel }`（泵据此记 `task.wake_spawned`）；通道不支持 / 任务缺失 /
 *   同一计划已在跑 / 重试一次仍失败 ⇒ 抛错（泵撤票、记 `task.wake_failed`、下一拍重排）。
 * 禁止事项：
 *   1. 等 worker 跑完 —— 泵是逐条 await 唤醒的：真等等于把整个节拍押在一份长任务上。
 *      这里只做「启动确认」（短窗口内退出非 0 ⇒ 失败可报）；窗口过后立即返回，
 *      进程自己跑完自己经 MCP 认领 / 交付（票的 secret 在 prompt 里，凭据投递即唤醒）。
 *      但「不等」不等于「不管」：跑过确认窗口的进程退出会经 `onProcessExit` 上报
 *      （SAC FIX4b · R3-02），组合根拿它代没留结局的 worker 收尾；
 *   2. 重复唤醒 —— 同一 `taskId|workerId` 不起第二个进程（在跑登记，进程退出移除；表有界）；
 *   3. 把票的 secret 写进日志 / 事件 / 错误文案 —— secret 只进 prompt（票是凭据：只进不出）；
 *   4. 绕开 ProcessFactory 起进程 —— bwrap 包裹 + `--cwd` 钉任务 worktree + `TMPDIR` 钉数据目录
 *      是本切片的执行边界；注入的假 shim 除外（那是测试替身，不是生产路径）。
 *   5. 自己发明沙箱 —— 只读根 + 最小可写集的形状由 cli-transport/pid-namespace-command.ts
 *      的构造器说了算（SAC B06b），这里只负责把「这次唤醒的白名单」交给它；
 *   6. 开关 off 时改变任何行为 —— 会话复用（SAC E14）的决策 / 登记 / 决策日志只在
 *      `STRATIX_SESSION_REUSE=1` 时跑，off 时 spawn 形态与现状逐字节一致（有快照断言）；
 *      reuse 决策在 exec 通道上按冷启动形态落地（通道无续接旗标，见 5c 注释与
 *      docs/SAC-SESSION-REUSE.md）—— 这条降级是明说的，不许悄悄往 exec argv 里塞会话旗标。
 */

import { mkdir } from 'fs/promises';
import path from 'path';

import { parseCapabilityKey } from '../../core/capability';
import { decideSessionReuse } from '../../core/dispatch';
import type { WakePlan } from '../../core/dispatch';
import type { IssuedWakeTicket } from '../../core/task';
import type { CharacterTask } from '../../core/types';

import { buildOpenclawExecArgs } from './cli-transport/adapters/openclaw';
import {
  buildPidNamespaceInvocation,
  defaultSandboxWritableDirs,
  parseSandboxRoSwitch,
  readHostPidNamespace,
  SANDBOX_RO_ENV_VAR,
} from './cli-transport/pid-namespace-command';
import type { ProcessFactory } from './cli-transport/transport';

/** 开工 prompt 的码点上限（SPEC：≤ 4000 字）。 */
export const WAKE_PROMPT_MAX_CHARS = 4000;

/** 通道没有真唤醒实现时的错误文案前缀（泵的 warn 行与测试都按它认）。 */
export const WAKE_CHANNEL_NOT_SUPPORTED = 'channel_not_supported';

/** 启动确认窗口的缺省时长（毫秒）：窗口内退出非 0 ⇒ 唤醒失败；仍在跑 ⇒ 唤醒成功、立即返回。 */
export const DEFAULT_WAKE_STARTUP_CONFIRM_MS = 1000;

/** 错误文案封顶（字符；超出保留末尾）—— 它会进 `task.wake_failed` 的 detail，必须有界。 */
const DETAIL_MAX_CHARS = 200;

// ============================================================================
// 会话复用开关（SAC E14 · cache-aware dispatch；决策器在 core/dispatch/session-reuse.ts）
// ============================================================================

/** 会话复用开关的环境变量名：`STRATIX_SESSION_REUSE=1` 开；`=0` / 没设 ⇒ 关（**缺省 off**，E14 合同）。 */
export const SESSION_REUSE_ENV_VAR = 'STRATIX_SESSION_REUSE';

/** 开关解析结果（形状与 SandboxRoSwitch 同款：enabled + 可选告警文案）。 */
export interface SessionReuseSwitch {
  readonly enabled: boolean;
  /** 非空 = 取值不合法（调用方告警；已按关处理）。 */
  readonly error?: string;
}

/** 解析 `STRATIX_SESSION_REUSE`：`1` 开 / `0` 关 / 没设 ⇒ 关（缺省 off）/ 其它 ⇒ 告警 + 关。 */
export function parseSessionReuseSwitch(value: string | undefined): SessionReuseSwitch {
  if (value === undefined || value.trim() === '') return { enabled: false };
  const raw = value.trim();
  if (raw === '1') return { enabled: true };
  if (raw === '0') return { enabled: false };
  return {
    enabled: false,
    error: `${SESSION_REUSE_ENV_VAR} 取值不合法（只认 1 / 0），已按关处理`,
  };
}

/**
 * 每池的 worker 会话登记条目（E14）：形状与决策器的 `PrevSessionInfo` 对齐。
 * 登记只在开关 on 时维护；worker 异常退出 / 取不到会话凭证即抹掉（下一单必然 cold）。
 */
interface WorkerSessionRecord {
  readonly sessionId: string;
  readonly tasksDone: number;
  readonly approxChars: number;
}

/**
 * 冷启动头部字符数的估算（决策输入 `coldStartChars`）：上游会话头部（系统提示 + 角色合同 +
 * 工作区上下文）的字符量级。**启发式估算，非实测** —— 决策只看 `incomingBriefChars / coldStartChars`
 * 的比值，量级对即可；wake prompt 封顶 {@link WAKE_PROMPT_MAX_CHARS}（4000），此估算下「尾部增长」
 * fork 不会对常规开工单触发。transport 带上 usage 后这里换真实头部计量（见 docs/SAC-SESSION-REUSE.md）。
 */
export const WAKE_SESSION_HEAD_CHARS_ESTIMATE = 20_000;

/**
 * exec 信封（pretty JSON，缩进 2 ⇒ 每个键独占一行）里的会话 id 行。取**流里的最后一次**匹配：
 * 信封顶层键序是 `payloads → … → sessionId`（上游 `writeRuntimeJson` 的拼装次序），最后一次
 * 匹配即顶层键，payload 文本里偶然出现的字面量不会盖过它。
 */
const SESSION_ID_LINE_RE = /"sessionId"\s*:\s*"([^"]+)"/;

/**
 * 任务的 worktree 路径（**确定性**，与 task-workspace-lifecycle-node.ts 同一处推导）：
 * `<dataDir>/task-workspaces/<taskId>/worktree`。认领时托管器 `git worktree add` 进这个目录
 * （git 允许把 worktree 建进一个已存在的空目录）⇒ wake 先把它 mkdir -p 出来，`--cwd` 钉在这里。
 */
export function taskWorktreePath(dataDir: string, taskId: string): string {
  return path.join(dataDir, 'task-workspaces', taskId, 'worktree');
}

/**
 * 从任务单里取标题：spec.text 是 `# <标题>\n\n正文` 的落库格式 ⇒ 首行剥 `# `；
 * 没有 spec 时退回 prompt 首行剥 `# `；都没有 ⇒ 任务 id（不编造标题）。
 */
export function titleFromTask(task: Pick<CharacterTask, 'id' | 'prompt' | 'spec'>): string {
  const source = task.spec?.text ?? task.prompt;
  const firstLine = (source ?? '').split('\n', 1)[0] ?? '';
  const stripped = firstLine.startsWith('# ') ? firstLine.slice('# '.length).trim() : firstLine.trim();
  return stripped.length > 0 ? stripped : task.id;
}

/**
 * 拼开工 prompt（**纯函数**）。一份合同四件事（SPEC B05b；R3-03 补令牌收尾一句）：
 *   ① 唤醒票 id + 票密钥 —— worker 调 `stratix_task_claim { wake_ticket }` 的凭据；
 *   ② 任务 id 与标题；
 *   ③ 任务 worktree 路径 —— `--cwd` 已钉在这里，prompt 里再说一遍是防 `--cwd` 被外层吞掉；
 *   ④ 交付协议 —— 先认领（收到 scope_token 后在同任务上干活，令牌以 `scope_token` 入参
 *      随每次调用携带），**报结局只带 scope_token 就能收尾**（不必再带 wake_ticket / worker_id ——
 *      结局三件的守门认令牌载体），结束调 `stratix_task_complete` / `_fail`，卡住调 `_question`。
 * 超过 4000 码点截断（标题再长也不至于把凭据挤出去 —— 凭据段在最前面）。
 * 票密钥只出现在这里：调用方不得把它写进日志 / 事件。
 */
export function buildWakePrompt(input: {
  readonly ticket: Pick<IssuedWakeTicket, 'id' | 'secret'>;
  readonly taskId: string;
  readonly title: string;
  readonly worktreePath: string;
}): string {
  const prompt = [
    '你是 Stratix 拉取式任务的 worker。开工合同：',
    `唤醒票：${input.ticket.id}（密钥 ${input.ticket.secret}）`,
    `任务：${input.taskId}「${input.title}」`,
    `工作区：${input.worktreePath}`,
    '协议：先调 stratix_task_claim（wake_ticket 用上面的密钥、claim:true）；',
    '收到回执里的 scope_token 后在同一任务上干活，令牌以 scope_token 入参随每次调用携带；',
    '报结局只带 scope_token 就能收尾，不必再带 wake_ticket / worker_id：做完调 stratix_task_complete，',
    '干不成调 stratix_task_fail，卡住调 stratix_task_question。',
  ].join('\n');
  return prompt.length > WAKE_PROMPT_MAX_CHARS ? prompt.slice(0, WAKE_PROMPT_MAX_CHARS) : prompt;
}

/** 文案尾巴封顶（超出保留末尾；与 cli-transport 的 detail 同一做法）。 */
function clipDetail(text: string): string {
  const trimmed = text.trim();
  if (trimmed.length <= DETAIL_MAX_CHARS) return trimmed;
  return `…${trimmed.slice(trimmed.length - DETAIL_MAX_CHARS)}`;
}

/** stderr 逐行收敛成一段有界的文案（尾部若干行；行数有界、行长有界）。 */
async function stderrTail(handle: { readonly stderr: AsyncIterable<string> }): Promise<string> {
  const lines: string[] = [];
  for await (const line of handle.stderr) {
    lines.push(line.length > 200 ? line.slice(0, 200) : line);
    if (lines.length > 8) lines.splice(0, lines.length - 8);
  }
  return clipDetail(lines.join('；'));
}

/**
 * stdout 逐行收敛进一个有界的缓冲（尾部 ≤8 行、每行 ≤200 字）。
 * why 不等流闭合：进程退出时流不一定马上闭（假 shim / 半路被杀都可能出现），退出上报要**立刻**拿得到尾巴。
 * `session` 给了（E14 开关 on）就顺带摘会话凭证与输出量粗估：每行累计字符数；`"sessionId": "…"` 行
 * 覆盖记录（最后一次匹配 = 信封顶层键）。不给（off）⇒ 行为与现状逐字节一致，一个字符都不多收。
 */
async function collectStdoutTail(
  handle: { readonly stdout: AsyncIterable<string> },
  lines: string[],
  session?: { sessionId: string | null; outputChars: number }
): Promise<void> {
  for await (const line of handle.stdout) {
    lines.push(line.length > 200 ? line.slice(0, 200) : line);
    if (lines.length > 8) lines.splice(0, lines.length - 8);
    if (session === undefined) continue;
    session.outputChars += line.length;
    const matched = SESSION_ID_LINE_RE.exec(line);
    if (matched !== null) session.sessionId = matched[1] ?? null;
  }
}

/** 进程退出的上报载荷（SAC FIX4b · R3-02：worker 进程退出有人管）。 */
export interface WakeProcessExitInfo {
  readonly taskId: string;
  readonly workerId: string;
  readonly wakeTicketId: string;
  /**
   * 票 secret（SAC FIX5 · R4-03）：只作票据召回的凭据（泵侧 `recallConsumedWakeTicket` 的键，
   * 据此拿回这一轮起跑时的认领 epoch）—— 本文件的既不变量：secret 只进 prompt，**不进日志与事件**。
   */
  readonly wakeTicketSecret: string;
  readonly channel: string;
  /** 进程退出码（exit 流被拒 = 没能干净拿到退出码，按 1 上报）。 */
  readonly exitCode: number;
  /** stdout 尾巴（有界；没输出为空串）。 */
  readonly outputTail: string;
}

/** 通道 / 模型（能力键拆出来的两半）。 */
interface ChannelAndModel {
  readonly channel: string;
  readonly model?: string;
}

/** 从能力键解析通道与模型；解析不出来 ⇒ channel_not_supported（宁拒，不猜通道）。 */
function channelOf(capabilityKey: string): ChannelAndModel {
  const parts = parseCapabilityKey(capabilityKey);
  if (parts === null) {
    throw new Error(
      `${WAKE_CHANNEL_NOT_SUPPORTED}：能力键「${capabilityKey}」解析不出通道与模型，无法选唤醒通道`
    );
  }
  return { channel: parts.runtime, ...(parts.model.length > 0 ? { model: parts.model } : {}) };
}

/** wake adapter 的依赖。 */
export interface WakeAdapterOptions {
  /** Stratix 数据目录：worktree / TMPDIR 的确定性落点根。 */
  readonly dataDir: string;
  /** 子进程工厂（缺省由调用方给 —— 组合根传 `createNodeProcessFactory({ pidNamespace: true })`）。 */
  readonly factory: ProcessFactory;
  /** 任务读口（取首选任务的标题；找不到 ⇒ 唤醒失败，不拼一个空 prompt 假装能开工）。 */
  readonly getTask: (taskId: string) => CharacterTask | undefined;
  /** CLI 命令名（缺省 `openclaw`；测试注入假 shim 的名字）。 */
  readonly command?: string;
  /** 启动确认窗口（毫秒；缺省 {@link DEFAULT_WAKE_STARTUP_CONFIRM_MS}）。 */
  readonly startupConfirmMs?: number;
  /** 时钟（缺省 Date.now）。 */
  readonly now?: () => number;
  /** 日志口（只记元数据，不含票密钥）。 */
  readonly logger?: (line: string) => void;
  /**
   * 环境变量来源（缺省 `process.env`）—— 只读 `STRATIX_SANDBOX_RO` 与 `STRATIX_SESSION_REUSE`。
   * why 单独给一个口子：泵的 env 注入口没往这里传（dispatch-pump-service 不在本切片写范围），
   *   单测要能钉住开关，不能只能靠改全局 process.env。
   */
  readonly env?: Readonly<Record<string, string | undefined>>;
  /**
   * 进程退出上报口（SAC FIX4b · R3-02）：跑过启动确认窗口的 worker 进程退出（正常 / 被杀 / 崩掉 /
   * 干净退出）时 fire-and-forget 调一次 —— worker 没留显式结局就死了，得有人代它收尾
   * （组合根递 taskService.endPullTaskRound ⇒ failed + worker_exited_without_result）。
   * 上报载荷带票 secret（R4-03）：泵按它召回认领 epoch，收尾必带 fencing。
   * 启动确认窗口内退出非 0 **不**上报：那条路归泵管（重试一次 ⇒ wake_failed ⇒ 下一拍重排，
   * 任务不该被收成 failed）。回调抛错只进日志，不影响 adapter。
   */
  readonly onProcessExit?: (info: WakeProcessExitInfo) => void | Promise<void>;
}

/** 唤醒成功的回执（泵据此记 `task.wake_spawned`）。 */
export interface WakeSpawnReceipt {
  readonly channel: string;
}

/**
 * 造真唤醒 adapter。抛错口径（泵撤票并记 `task.wake_failed`）：
 *   - 通道不是 openclaw / 能力键解析不出 ⇒ `channel_not_supported…`（重试也注定失败，仍按合同重试一次 ——
 *     泵侧不区分错误种类，重试的代价是一行日志，一致性优先）；
 *   - 首选任务读不到 ⇒ 「任务不存在…」；
 *   - 目录建不出来 / 进程拉不起来 / 启动确认窗口内退出非 0 ⇒ 带有界 detail 的失败；
 *   - 同一 `taskId|workerId` 已有进程在跑 ⇒ 「已在跑」（泵撤票，下一拍重排）。
 * 成功 = 进程还活着跑过了启动确认窗口（或在窗口内以 0 退出）：不等整份任务跑完（见文件头禁止事项①）。
 */
export function createWakeAdapter(
  options: WakeAdapterOptions
): (plan: WakePlan, ticket: IssuedWakeTicket) => Promise<WakeSpawnReceipt> {
  const command = options.command ?? 'openclaw';
  const startupConfirmMs =
    options.startupConfirmMs !== undefined &&
    Number.isFinite(options.startupConfirmMs) &&
    options.startupConfirmMs > 0
      ? options.startupConfirmMs
      : DEFAULT_WAKE_STARTUP_CONFIRM_MS;
  const logger = options.logger ?? ((): void => {});
  // ---- 沙箱收紧开关（SAC B06b）：只读根 + 最小可写集，缺省开；`STRATIX_SANDBOX_RO=0` 回退。 ----
  const env = options.env ?? process.env;
  const sandboxSwitch = parseSandboxRoSwitch(env[SANDBOX_RO_ENV_VAR]);
  if (sandboxSwitch.error !== undefined) {
    logger(`[wake-adapter] ${sandboxSwitch.error}`);
  }
  const sandboxEnabled = sandboxSwitch.enabled;
  // ---- 会话复用开关（SAC E14）：缺省 off；off 时连登记与决策都不跑，spawn 形态与现状逐字节一致。 ----
  const sessionReuseSwitch = parseSessionReuseSwitch(env[SESSION_REUSE_ENV_VAR]);
  if (sessionReuseSwitch.error !== undefined) {
    logger(`[wake-adapter] ${sessionReuseSwitch.error}`);
  }
  const sessionReuseEnabled = sessionReuseSwitch.enabled;
  /** 每池的 worker 会话登记（E14）：池键 → 上一会话（sessionId + 已完结任务数 + 累计产出粗估）。 */
  const sessionsByPool = new Map<string, WorkerSessionRecord>();
  /** 在跑的 worker 进程：`taskId|workerId` → 结算函数（进程退出时移除；表有界 —— 并发位数本来就有限）。 */
  const active = new Map<string, () => void>();

  const wakeOnce = async (plan: WakePlan, ticket: IssuedWakeTicket): Promise<WakeSpawnReceipt> => {
    // 1. 通道：能力键 → <通道>+<模型>；只有 openclaw 有真唤醒实现（B05b 范围）。
    const { channel, model } = channelOf(plan.worker.capabilityKey);
    if (channel !== 'openclaw') {
      throw new Error(
        `${WAKE_CHANNEL_NOT_SUPPORTED}：通道 ${channel} 暂无真唤醒实现（当前只接 openclaw 的嵌入式 exec 形态）`
      );
    }
    // 2. 任务：首选任务的标题（找不到 ⇒ 如实失败）。
    const task = options.getTask(plan.taskId);
    if (task === undefined) {
      throw new Error(`首选任务不存在（taskId=${plan.taskId}），无法拼开工提示词`);
    }
    // 3. 目录：worktree 与 tmp 都先建出来（mkdir -p 幂等；git 允许把 worktree add 进已存在的空目录）。
    const worktreePath = taskWorktreePath(options.dataDir, plan.taskId);
    const tmpDir = path.join(options.dataDir, 'tmp');
    await mkdir(worktreePath, { recursive: true });
    await mkdir(tmpDir, { recursive: true });
    // 4. 重复唤醒守门：同一计划已有进程在跑 ⇒ 拒（泵撤票重排；不叠加第二个进程）。
    const key = `${plan.taskId}|${plan.worker.id}`;
    if (active.has(key)) {
      throw new Error(`同一唤醒计划已在跑（任务=${plan.taskId} worker=${plan.worker.id}），不重复唤醒`);
    }
    // 5. 起进程：B06a 的 exec 形态（argv 唯一拼法），--cwd 钉 worktree，TMPDIR 钉数据目录下的 tmp。
    const prompt = buildWakePrompt({
      ticket,
      taskId: plan.taskId,
      title: titleFromTask(task),
      worktreePath,
    });
    // 5c. 会话复用决策（E14）：开关 on 才算（off ⇒ 一切照旧，连日志都不加）。登记按池记（SPEC 交付二：
    //     `Map<池键, …>`）；决策只读登记、产出 cold / reuse / fork。
    //     reuse 的**落地形态**：当前 exec 通道没有会话续接旗标 —— 上游 `agent exec` 拒绝
    //     `--session-id` / `--resume`（实测 2026-12-10：`OpenClaw does not recognize option`），而网关
    //     形态虽支持 `--session-id` 却丢 `--cwd` worktree 钉定与 `--config-override` 工具收窄，不可接。
    //     ⇒ reuse 决策**按冷启动形态起**、登记保留（退出上报按新信封登记新会话）。这是一条明说的降级，
    //     不是静默：日志写明，通道有续接机制后把这一支换成真复用形态（docs/SAC-SESSION-REUSE.md）。
    const poolKey = plan.worker.pool;
    if (sessionReuseEnabled) {
      const prev = sessionsByPool.get(poolKey);
      const decision = decideSessionReuse({
        ...(prev !== undefined ? { prev } : {}),
        incomingBriefChars: prompt.length,
        coldStartChars: WAKE_SESSION_HEAD_CHARS_ESTIMATE,
        now: Date.now(),
      });
      if (decision.action === 'reuse') {
        logger(
          `[wake-adapter] 会话复用决策（池=${poolKey}）= reuse session=${decision.sessionId}` +
            ` —— exec 通道无续接旗标，本单按冷启动形态起、登记保留`
        );
      } else if (decision.action === 'fork') {
        logger(`[wake-adapter] 会话复用决策（池=${poolKey}）= fork（${decision.reason}），本单冷启动并重置登记`);
        // fork = 弃旧开新：旧登记当场作废（本单跑完的退出上报会登记新会话）。
        sessionsByPool.delete(poolKey);
      } else {
        logger(`[wake-adapter] 会话复用决策（池=${poolKey}）= cold，冷启动`);
      }
    }
    // 5b. 沙箱形状（SAC B06b）：开关开 ⇒ 整个 exec 形态进 bwrap（只读根 + 最小可写集）。
    //     可写集 = 任务 worktree + `<dataDir>/tmp` + `/tmp` + worktree 的 git 目录（缺省白名单）。
    //     拼好的 bwrap argv 交给进程工厂；工厂若还会再裹一层，构造器按幂等判定原样透传。
    const execArgs = buildOpenclawExecArgs(prompt, { cwd: worktreePath, model });
    let spawnCommand = command;
    let spawnArgv: readonly string[] = execArgs;
    if (sandboxEnabled) {
      const invocation = buildPidNamespaceInvocation(command, execArgs, readHostPidNamespace(), {
        roRoot: true,
        writableDirs: defaultSandboxWritableDirs({ worktreePath, dataDir: options.dataDir }),
      });
      spawnCommand = invocation.command;
      spawnArgv = invocation.args;
    }
    const handle = options.factory(spawnCommand, spawnArgv, {
      cwd: worktreePath,
      env: { TMPDIR: tmpDir },
    });
    const release = (): void => {
      active.delete(key);
    };
    active.set(key, release);
    logger(`[wake-adapter] 已起 worker 通道=${channel} 任务=${plan.taskId} worker=${plan.worker.id} 票=${ticket.id}`);

    // 退出上报（FIX4b · R3-02）：stdout 尾巴进一个有界缓冲（流闭不闭合都取得到），
    // 回调 fire-and-forget、抛错只进日志 —— 上报口坏掉不能把唤醒本身拖死。
    const stdoutLines: string[] = [];
    // E14：开关 on 时顺带摘会话凭证（信封 sessionId 行）与输出量粗估；off ⇒ 不收集（现状逐字节）。
    const sessionSeen = sessionReuseEnabled ? { sessionId: null as string | null, outputChars: 0 } : undefined;
    void collectStdoutTail(handle, stdoutLines, sessionSeen).catch(() => {});
    /**
     * E14：退出时的登记结算 —— exit 0 且信封里摘到会话 id ⇒ 登记 / 续登（tasksDone+1、
     * approxChars 累加本次 output 粗估）；异常退出（FIX4b 路径：exit 非 0 / exit 流失败）或
     * 取不到凭证 ⇒ 抹掉（SPEC：下一单必然 cold；「取不到就不登记」不报错）。
     * 窗口内非 0 退出（泵的重试路）不走这里 —— 会话没被碰过，登记原样留给重试再判。
     */
    const settleSessionRegistration = (exitCode: number): void => {
      if (!sessionReuseEnabled) return;
      const sessionId = sessionSeen?.sessionId ?? null;
      if (exitCode === 0 && sessionId !== null) {
        const prev = sessionsByPool.get(poolKey);
        sessionsByPool.set(poolKey, {
          sessionId,
          tasksDone: (prev?.tasksDone ?? 0) + 1,
          approxChars: (prev?.approxChars ?? 0) + (sessionSeen?.outputChars ?? 0),
        });
      } else {
        sessionsByPool.delete(poolKey);
      }
    };
    const reportExitOnce = (exitCode: number): void => {
      const callback = options.onProcessExit;
      if (callback === undefined) return;
      void (async () => {
        try {
          await callback({
            taskId: plan.taskId,
            workerId: plan.worker.id,
            wakeTicketId: ticket.id,
            // R4-03：secret 随上报走（泵召回认领 epoch 用），只进回调，不进日志与事件。
            wakeTicketSecret: ticket.secret,
            channel,
            exitCode,
            outputTail: clipDetail(stdoutLines.join('；')),
          });
        } catch (error) {
          logger(
            `[wake-adapter] 进程退出上报失败（任务=${plan.taskId} worker=${plan.worker.id}）：${
              error instanceof Error ? error.message : String(error)
            }`
          );
        }
      })();
    };

    // 6. 启动确认：窗口内退出非 0 ⇒ 失败（带上 stderr 尾巴；**不**报退出 —— 这条路归泵的
    //    重试 / wake_failed / 重排合同管）；仍在跑或窗口内干净退出 ⇒ 成功（不等跑完）。
    const exitWithinWindow = new Promise<number | null>((resolve) => {
      const timer = setTimeout(() => resolve(null), startupConfirmMs);
      timer.unref?.();
      void handle.exit.then(
        (code) => {
          clearTimeout(timer);
          resolve(code);
        },
        () => {
          clearTimeout(timer);
          resolve(1);
        }
      );
    });
    const exitCode = await exitWithinWindow;
    if (exitCode !== null && exitCode !== 0) {
      release();
      const tail = await stderrTail(handle);
      throw new Error(`worker 进程启动即退出（exit=${exitCode}）${tail === '' ? '' : `：${tail}`}`);
    }
    if (exitCode !== null) {
      // 窗口内干净退出（0）：唤醒算成功，但 worker 已经死了 —— 立刻报退出（有人代它收尾）。
      release();
      reportExitOnce(exitCode);
      settleSessionRegistration(exitCode);
      return { channel };
    }
    // 跑过启动确认窗口 ⇒ 之后的退出（正常 / 被杀 / 崩掉）都报给退出上报口。
    void handle.exit.then(
      (code) => {
        release();
        reportExitOnce(code);
        settleSessionRegistration(code);
      },
      () => {
        release();
        reportExitOnce(1);
        settleSessionRegistration(1);
      }
    );
    return { channel };
  };

  return async (plan: WakePlan, ticket: IssuedWakeTicket): Promise<WakeSpawnReceipt> => {
    // SPEC：唤醒失败重试一次（attempt 上限 2）；第二次仍败才把错误交给泵（撤票 + wake_failed）。
    try {
      return await wakeOnce(plan, ticket);
    } catch (first) {
      logger(
        `[wake-adapter] 唤醒失败，重试一次（任务=${plan.taskId} worker=${plan.worker.id}）：${
          first instanceof Error ? first.message : String(first)
        }`
      );
      return await wakeOnce(plan, ticket);
    }
  };
}

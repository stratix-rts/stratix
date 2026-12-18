/**
 * 文件职责：**真唤醒 adapter**（SAC B05b · F-01 / F-07 闭环）—— 把泵签的唤醒票真递给一个
 *   无头 worker 进程：取 plan 首选任务，拼一份 ≤4000 字的开工 prompt（票 id + 票密钥、任务 id 与
 *   标题、任务 worktree 路径、交付协议一句话），按能力登记表记录的通道起 worker 进程。
 *   通道 = 能力键 `<通道>+<模型>` 的通道段（parseCapabilityKey，第一个 + 处切）；B05b 只接
 *   **openclaw**，且恒用 B06a 的**嵌入式 exec 形态**（`openclaw agent exec`，argv 由
 *   `buildOpenclawExecArgs` 拼 —— exec 是 wake 自己的参数，不读 STRATIX_OPENCLAW_EXEC 的
 *   service 级开关：那口开关管的是既有执行环的形态，两者语义不同）。
 * 输入：WakePlan + IssuedWakeTicket + 数据目录（worktree / tmp 的确定性落点）+ 任务读口 +
 *   进程工厂（缺省 = Linux bwrap PID namespace 包裹的组合根真工厂；非 Linux 留可见降级说明后直跑；
 *   单测注入假 shim）。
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
 *   4. 绕开 ProcessFactory 起进程 —— Linux bwrap 包裹（非 Linux 可见降级直跑）+ `--cwd` 钉任务
 *      worktree + `TMPDIR` 钉数据目录是本切片的执行边界；注入的假 shim 除外（测试替身）。
 *   5. 自己发明沙箱 —— 只读根 + 最小可写集的形状由 cli-transport/pid-namespace-command.ts
 *      的构造器说了算（SAC B06b），这里只负责把「这次唤醒的白名单」交给它；
 *   6. 开关 off 时改变任何行为 —— 会话复用（SAC E14/E16）的决策 / 登记 / 决策日志只在
 *      `STRATIX_SESSION_REUSE=1`（或没设 —— E16 起缺省 on：交付保留、返修复用、无果才杀）时跑；
 *      显式 `=0` 时全链路（池级 + 链级）冷启动，spawn 形态与 E16 之前的版本逐字节一致（有快照断言）；
 *      reuse / continue 决策在 exec 通道上按冷启动形态落地（通道无续接旗标，见 5c 注释与
 *      docs/SAC-SESSION-REUSE.md、docs/SAC-SESSION-LINKS.md）—— 这条降级是明说的，不许悄悄往
 *      exec argv 里塞会话旗标。
 *   7. 链记账写进判定 —— 判定位（每次 wake 一次）只产出决策与**关链**一笔写（reapproach 必须在
 *      起新单前可见，重派才不会二次关链）；轮数 / 分数 / 会话凭证的推进全部在**结算位**
 *      （worker 干净退出）落账 —— 结算一进程至多一次，天然幂等：重试不重记账、崩溃轮不推进、
 *      重派幂等重判。分数按轨迹行时刻指纹（`at`）防重：一行只进分数史一次。
 */

import { mkdir } from 'fs/promises';
import path from 'path';

import { parseCapabilityKey } from '../../core/capability';
import { decideSessionReuse } from '../../core/dispatch';
import type { WakePlan } from '../../core/dispatch';
import {
  approachFingerprintOf,
  DEFAULT_KILL_ROUNDS,
  resolveLink,
  type LinkDecision,
} from '../../core/link';
import type { IssuedWakeTicket } from '../../core/task';
import type { CharacterTask, TaskLinkRecord } from '../../core/types';
import { createEnvelopeUsageCapture } from '../../core/usage/usage-envelope-scan';
import { extractUsageFromResult, type UsageEvent } from '../../core/usage/usage-extract';

import { buildOpenclawExecArgs } from './cli-transport/adapters/openclaw';
import { CGROUP_JOIN_FAILED_MARKER } from './cli-transport/cgroup-limit';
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
import type { ProcessFactory } from './cli-transport/transport';
import {
  openWorkerCgroupScope,
  type WorkerCgroupScope,
  type WorkerCgroupScopeFactory,
  type WorkerCgroupScopeIsolation,
} from './cli-transport/worker-cgroup-scope';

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

/** 会话复用开关的环境变量名：`STRATIX_SESSION_REUSE=1` / 没设 ⇒ 开（E16 起缺省 on）；显式 `=0` ⇒ 关。 */
export const SESSION_REUSE_ENV_VAR = 'STRATIX_SESSION_REUSE';

/** 开关解析结果（形状与 SandboxRoSwitch 同款：enabled + 可选告警文案）。 */
export interface SessionReuseSwitch {
  readonly enabled: boolean;
  /** 非空 = 取值不合法（调用方告警；已按关处理）。 */
  readonly error?: string;
}

/**
 * 解析 `STRATIX_SESSION_REUSE`：`1` 开 / `0` 关 / 没设 ⇒ **开**（SAC E16 起缺省 on —— owner
 * 16:44 定案：交付保留、返修复用、无果才杀）/ 其它 ⇒ 告警 + 关。
 * E14 时代缺省是 off；E16 把语义升级为「池级 + 链级」完整口径并翻转缺省 —— 显式 `=0` 仍是
 * 全链路冷启动、行为同旧版（合同红线，有快照断言钉住）。
 */
export function parseSessionReuseSwitch(value: string | undefined): SessionReuseSwitch {
  if (value === undefined || value.trim() === '') return { enabled: true };
  const raw = value.trim();
  if (raw === '1') return { enabled: true };
  if (raw === '0') return { enabled: false };
  return {
    enabled: false,
    error: `${SESSION_REUSE_ENV_VAR} 取值不合法（只认 1 / 0），已按关处理`,
  };
}

// ============================================================================
// 工作链参数（SAC E16 · 会话衔接；判定器在 core/link/resolve-link.ts）
// ============================================================================

/** RETAINED 池 TTL 的环境变量名（毫秒；SPEC 交付二：TTL 过期销毁登记 —— 进程随班次生灭，无常驻）。 */
export const RETAIN_TTL_MS_ENV_VAR = 'RETAIN_TTL_MS';

/** REWORK_KILL_ROUNDS 的环境变量名（链终止判据的轮数；缺省 {@link DEFAULT_KILL_ROUNDS} = 2）。 */
export const REWORK_KILL_ROUNDS_ENV_VAR = 'REWORK_KILL_ROUNDS';

/** RETAINED 池 TTL 缺省值（SPEC：30 分钟 —— 交付后保留的会话登记，超时销毁）。 */
export const DEFAULT_RETAIN_TTL_MS = 30 * 60_000;

/** RETAINED 池的全局条目上限（结构性上限 = 每池一条 ≤ 池并发位；这是跨池的兜底，防池数失控）。 */
export const MAX_RETAINED_SESSIONS = 128;

/** 有界整数环境变量的解析结果（value 恒有值：非法时回缺省 + error 文案）。 */
interface BoundedIntSwitch {
  readonly value: number;
  readonly error?: string;
}

/**
 * 有界整数环境变量解析（REWORK_KILL_ROUNDS / RETAIN_TTL_MS 共用）：没设 / 空串 ⇒ 缺省；
 * 非 ≥min 的整数 ⇒ 缺省 + 告警文案（fail-safe 回缺省，不放大成「永不关链」或「永不过期」）。
 */
function parseBoundedIntSwitch(
  name: string,
  raw: string | undefined,
  fallback: number,
  min: number,
): BoundedIntSwitch {
  if (raw === undefined || raw.trim() === '') return { value: fallback };
  const parsed = Number(raw.trim());
  if (!Number.isInteger(parsed) || parsed < min) {
    return {
      value: fallback,
      error: `${name} 取值不合法（需要 ≥ ${min} 的整数），已按缺省 ${fallback} 处理`,
    };
  }
  return { value: parsed };
}

/**
 * 每池的 worker 会话登记条目（E14）：形状与决策器的 `PrevSessionInfo` 对齐。
 * 登记只在开关 on 时维护；worker 异常退出 / 取不到会话凭证即抹掉（下一单必然 cold）。
 * `lastDeliveredAt`（E16）：最近一次干净交付的时刻 —— RETAINED 池的 TTL 判据读它
 * （RETAIN_TTL_MS 缺省 30 分钟，超时销毁登记；进程随班次生灭，无常驻）。
 */
interface WorkerSessionRecord {
  readonly sessionId: string;
  readonly tasksDone: number;
  readonly approxChars: number;
  readonly lastDeliveredAt: number;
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
 *   ① 唤醒票 id + 票密钥 —— worker 调 `stratix_task_claim { wakeTicket }` 的凭据；
 *   ② 任务 id 与标题；
 *   ③ 任务 worktree 路径 —— `--cwd` 已钉在这里，prompt 里再说一遍是防 `--cwd` 被外层吞掉；
 *   ④ 交付协议 —— 先认领（收到 scopeToken 后在同任务上干活，令牌以 `scopeToken` 入参
 *      随每次调用携带），**报结局只带 scopeToken 就能收尾**（不必再带 wakeTicket / workerId ——
 *      结局三件的守门认令牌载体），结束调 `stratix_task_complete` / `_fail`，卡住调 `_question`。
 * 超过 4000 码点截断（标题再长也不至于把凭据挤出去 —— 凭据段在最前面）。
 * 票密钥只出现在这里：调用方不得把它写进日志 / 事件。
 *
 * why 入参名逐字是驼峰：MCP 对外参数方言已统一为 camelCase（mcp-interface-layering-r1）——
 *   prompt 里写下划线拼写 = worker 照抄一个 schema 门不认的键名。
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
    '协议：先调 stratix_task_claim（wakeTicket 用上面的密钥、claim:true）；',
    '收到回执里的 scopeToken 后在同一任务上干活，令牌以 scopeToken 入参随每次调用携带；',
    '报结局只带 scopeToken 就能收尾，不必再带 wakeTicket / workerId：做完调 stratix_task_complete，',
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
 * `usage` 给了（SAC L2，恒给 —— usage 计量不随会话复用开关）就顺带喂逐行捕获器
 * （信封顶层 usage 块 + model；状态机只持几个数字，不整段缓冲）。
 */
async function collectStdoutTail(
  handle: { readonly stdout: AsyncIterable<string> },
  lines: string[],
  session?: { sessionId: string | null; outputChars: number },
  usage?: { feed(line: string): void }
): Promise<void> {
  for await (const line of handle.stdout) {
    lines.push(line.length > 200 ? line.slice(0, 200) : line);
    if (lines.length > 8) lines.splice(0, lines.length - 8);
    if (session !== undefined) {
      session.outputChars += line.length;
      const matched = SESSION_ID_LINE_RE.exec(line);
      if (matched !== null) session.sessionId = matched[1] ?? null;
    }
    usage?.feed(line);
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
  /** 平台覆盖（测试用；缺省取当前进程平台）。 */
  readonly platform?: NodeJS.Platform;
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
  /**
   * 链读口（SAC E16）：任务的在档链记录（没有链 ⇒ undefined）。
   * 链层只在「开关 on + 本口与 {@link setTaskLink} 都接了」时启用 —— 没接端口 = 惰性，
   * 行为退回 E14 的纯池级决策（渲染侧 / 不接链的单测不受扰）。
   */
  readonly getTaskLink?: (taskId: string) => TaskLinkRecord | undefined;
  /**
   * 链写口（SAC E16）：结算位的链推进（轮数 / 分数 / 凭证）与关链。组合根负责把记录写进
   * store 世界态并同步落库 + 投影（写失败只记日志，不绑架唤醒 / 结算）。
   */
  readonly setTaskLink?: (taskId: string, link: TaskLinkRecord) => void;
  /**
   * 分数信号读口（SAC E16）：goal 轨迹的最新一行（分数 + 行时刻指纹 `at`）。
   * 没接 / 没有轨迹 ⇒ null = 无分数信号，链终止判据 1 永不触发（主观失效走 angle-change）。
   */
  readonly readTaskScore?: (taskId: string) => { readonly score: number; readonly at: number } | null;
  /** REWORK_KILL_ROUNDS 覆盖（测试注入）；缺省读环境变量，再缺省 {@link DEFAULT_KILL_ROUNDS}。 */
  readonly killRounds?: number;
  /** RETAIN_TTL_MS 覆盖（测试注入，毫秒）；缺省读环境变量，再缺省 {@link DEFAULT_RETAIN_TTL_MS}。 */
  readonly retainTtlMs?: number;
  /**
   * 班次 usage 上报口（SAC L2）：班次收尾（worker 进程退出、stdout 排干）时，从 exec 信封
   * 捕到的 usage（`usage-envelope-scan` 逐行捕，不整段缓冲）抽一份 {@link UsageEvent}
   * fire-and-forget 上报一次 —— 抽不出来（信封没带 usage）⇒ 不上报；上报口抛错只进日志，
   * 不绑架收尾（与 onProcessExit 同款纪律）。组合根把它接到 usage 账（`usage-ledger-node`）。
   */
  readonly onShiftUsage?: (event: UsageEvent) => void;
  /**
   * worker cgroup 隔离作用域的工厂（@since task_1797563324201_20 · #211 覆盖面缺口）。
   *
   * why 需要这一口：真唤醒这一路**不经过 transport** ⇒ #211 的 `wrapTransportWithWorkerCgroupLimit`
   *   够不着它 ⇒ openclaw 通道的 worker（`openclaw agent exec`，agent 循环 + 它起的 shell 都在
   *   这一棵树里）至今没有进过隔离组。缺省 = 真作用域（真探测 + 真建组）；
   *   单测注入假作用域（不必碰真宿主）。
   */
  readonly workerCgroupScopeFactory?: WorkerCgroupScopeFactory;
}

/** 唤醒成功的回执（泵据此记 `task.wake_spawned`）。 */
export interface WakeSpawnReceipt {
  readonly channel: string;
  /**
   * 这一轮 worker 的 **cgroup 隔离结论**（@since task_1797563324201_20）。
   * why 带回执：限额没建起来时（宿主不支持 / 没有可写父组 / 建组失败）**必须让人看得见**
   *   —— 回执字段是「不许静默降级」的载体之一（另一条是日志痕迹）。
   */
  readonly isolation?: WorkerCgroupScopeIsolation;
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
  // ---- worker cgroup 隔离作用域（@since task_1797563324201_20 · #211 覆盖面缺口）----
  //   真唤醒这一路不经 transport ⇒ #211 的包装够不着 ⇒ openclaw 通道的 worker（exec 形态的
  //   整棵进程树）此前**没有**进过隔离组。缺省 = 真作用域；单测可注入假作用域（不碰真宿主）。
  const scopeFactory: WorkerCgroupScopeFactory =
    options.workerCgroupScopeFactory ?? ((input): WorkerCgroupScope => openWorkerCgroupScope(input));
  /**
   * 守卫进组是否仍可用（false = 降级为父进程侧进组）。
   * why 需要降级这一档：守卫进组是 **fail closed** 的（写不进 cgroup.procs ⇒ 退出码 44 ⇒ 这一轮不跑）。
   *   宿主形态上写不进去时，整条通道瘫掉比「这一轮限额只覆盖主进程」更糟 ⇒ 降级跑，**但必须留痕**
   *   （不许静默降级）。降级只在**真撞到过**进组失败时发生（不是预防性地关掉守卫）。
   */
  let guardJoinAllowed = true;
  // ---- 沙箱收紧开关（SAC B06b）：只读根 + 最小可写集，缺省开；`STRATIX_SANDBOX_RO=0` 回退。 ----
  const env = options.env ?? process.env;
  const sandboxSwitch = parseSandboxRoSwitch(env[SANDBOX_RO_ENV_VAR]);
  if (sandboxSwitch.error !== undefined) {
    logger(`[wake-adapter] ${sandboxSwitch.error}`);
  }
  const sandboxEnabled = sandboxSwitch.enabled;
  const sandboxAvailability = sandboxEnabled
    ? detectSandboxAvailability({ platform: options.platform })
    : null;
  if (sandboxAvailability?.available === false && sandboxAvailability.platform !== 'linux') {
    logger(`[wake-adapter] ${sandboxDegradationMessage(sandboxAvailability)}`);
  }
  // ---- 会话复用开关（SAC E14/E16）：缺省 on；显式 `=0` 时连登记与决策都不跑，spawn 形态与旧版逐字节一致。 ----
  const sessionReuseSwitch = parseSessionReuseSwitch(env[SESSION_REUSE_ENV_VAR]);
  if (sessionReuseSwitch.error !== undefined) {
    logger(`[wake-adapter] ${sessionReuseSwitch.error}`);
  }
  const sessionReuseEnabled = sessionReuseSwitch.enabled;
  // ---- 链参数（SAC E16）：REWORK_KILL_ROUNDS（终止判据轮数）/ RETAIN_TTL_MS（保留池 TTL）----
  const killRoundsSwitch = parseBoundedIntSwitch(
    REWORK_KILL_ROUNDS_ENV_VAR,
    env[REWORK_KILL_ROUNDS_ENV_VAR],
    DEFAULT_KILL_ROUNDS,
    1,
  );
  if (killRoundsSwitch.error !== undefined) {
    logger(`[wake-adapter] ${killRoundsSwitch.error}`);
  }
  const killRounds = options.killRounds ?? killRoundsSwitch.value;
  const retainTtlSwitch = parseBoundedIntSwitch(
    RETAIN_TTL_MS_ENV_VAR,
    env[RETAIN_TTL_MS_ENV_VAR],
    DEFAULT_RETAIN_TTL_MS,
    1,
  );
  if (retainTtlSwitch.error !== undefined) {
    logger(`[wake-adapter] ${retainTtlSwitch.error}`);
  }
  const retainTtlMs = options.retainTtlMs ?? retainTtlSwitch.value;
  const nowOf = options.now ?? ((): number => Date.now());
  /** 每池的 worker 会话登记（E14）：池键 → 上一会话（sessionId + 已完结任务数 + 累计产出粗估 + 最近交付时刻）。 */
  const sessionsByPool = new Map<string, WorkerSessionRecord>();
  /**
   * 已消费的分数轨迹行时刻指纹（E16）：taskId → 最近一次**结算位**追进分数史的轨迹行 `at`。
   * 判定读口据此区分「这行分数已经进链了」（不再重复传给判定器）与「新信号」。进程内存，
   * 重启即失 —— 失守的代价至多一次分数重记（聚合面 skew，不放大成误杀，见文件头禁止事项 7）。
   */
  const consumedScoreAt = new Map<string, number>();
  /** 在跑的 worker 进程：`taskId|workerId` → 结算函数（进程退出时移除；表有界 —— 并发位数本来就有限）。 */
  const active = new Map<string, () => void>();

  /**
   * RETAINED 池的 TTL 清扫（E16）：判定读口先销毁过期登记（距上次干净交付超过
   * {@link retainTtlMs} 的条目）。进程随班次生灭 —— 交付后保留半小时给返修复用，过时即弃，
   * 下一单必然 cold。每次 wake 判定前跑一趟（表有界，代价可忽略）。
   */
  const sweepRetainedExpired = (): void => {
    const now = nowOf();
    for (const [poolKey, entry] of sessionsByPool) {
      if (now - entry.lastDeliveredAt > retainTtlMs) {
        sessionsByPool.delete(poolKey);
        logger(
          `[wake-adapter] RETAINED 会话登记过期销毁（池=${poolKey}，距上次交付 ${now - entry.lastDeliveredAt}ms > RETAIN_TTL_MS=${retainTtlMs}）`
        );
      }
    }
  };

  /**
   * 链判定（E16，每次 wake **一次** —— adapter 内部重试不重判）：派单前 resolveLink 三分支。
   * 判定只产出决策 + 至多一笔**关链**写（reapproach 必须在起新单前可见：重派时旧链已关，
   * 判定落到 fresh → 冷启动，与 reapproach 的落地形态一致，天然幂等）；轮数 / 分数 / 凭证的
   * 推进在结算位（settleLinkAdvance）落账。开关 off / 链端口没接 / 任务读不到 ⇒ null（链层让位，
   * E14 池级决策照旧或整体冷启动）。
   */
  const judgeLink = (plan: WakePlan): { decision: LinkDecision; fingerprint: string } | null => {
    if (!sessionReuseEnabled) return null;
    sweepRetainedExpired();
    const { getTaskLink, setTaskLink } = options;
    if (getTaskLink === undefined || setTaskLink === undefined) return null;
    const task = options.getTask(plan.taskId);
    if (task === undefined) return null; // 任务读不到：wakeOnce 会如实失败，链层不抢戏
    const fingerprint = approachFingerprintOf(task.spec?.text ?? task.prompt);
    // 分数信号：轨迹最新一行；结算位已把它追进分数史（时刻指纹相同）⇒ 判定不再重复传（防双计）。
    const scoreLine = options.readTaskScore?.(plan.taskId) ?? null;
    const scoreConsumed = scoreLine !== null && consumedScoreAt.get(plan.taskId) === scoreLine.at;
    const record = getTaskLink(plan.taskId);
    const decision = resolveLink(
      record === undefined ? [] : [record],
      {
        taskId: plan.taskId,
        approachFingerprint: fingerprint,
        ...(scoreLine !== null && !scoreConsumed ? { score: scoreLine.score } : {}),
      },
      { killRounds },
    );
    if (decision.action === 'continue') {
      logger(
        `[wake-adapter] 链判定（任务=${plan.taskId}）= continue 链=${decision.linkId} 会话=${decision.sessionId}` +
          ` —— exec 通道无续接旗标，本单按冷启动形态起`
      );
    } else if (decision.action === 'reapproach' && record !== undefined) {
      logger(
        `[wake-adapter] 链判定（任务=${plan.taskId}）= reapproach(${decision.reason}) 关链=${decision.closedLinkId}` +
          `，本单冷启动、产出物引用继承`
      );
      // 关链（唯一一笔判定位写）：stalled 爬山无果 / closed 换思路；closedAt 立即可见，
      // 新链在**本单的结算位**开（settleLinkAdvance 的开链分支）—— 开链那一单算第 1 轮。
      setTaskLink(plan.taskId, {
        ...record,
        state: decision.reason === 'stalled' ? 'stalled' : 'closed',
        closedAt: nowOf(),
      });
    } else if (decision.action === 'fresh') {
      logger(
        `[wake-adapter] 链判定（任务=${plan.taskId}）= fresh${decision.note !== undefined ? `（${decision.note}）` : ''} —— 交给池级决策器`
      );
    }
    return { decision, fingerprint };
  };

  const wakeOnce = async (
    plan: WakePlan,
    ticket: IssuedWakeTicket,
    linkJudgement: { decision: LinkDecision; fingerprint: string } | null,
  ): Promise<WakeSpawnReceipt> => {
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
    //     E16 起**链级接管**：continue / reapproach 的会话归属由链判定管（决策日志在 judgeLink），
    //     池级决策只在 fresh（无链 / 链层没接端口）时跑。
    //     reuse 的**落地形态**：当前 exec 通道没有会话续接旗标 —— 上游 `agent exec` 拒绝
    //     `--session-id` / `--resume`（实测 2026-12-10：`OpenClaw does not recognize option`），而网关
    //     形态虽支持 `--session-id` 却丢 `--cwd` worktree 钉定与 `--config-override` 工具收窄，不可接。
    //     ⇒ reuse / continue 决策**按冷启动形态起**、登记保留（退出上报按新信封登记新会话）。这是一条明说的降级，
    //     不是静默：日志写明，通道有续接机制后把这一支换成真复用形态（docs/SAC-SESSION-REUSE.md、docs/SAC-SESSION-LINKS.md）。
    const poolKey = plan.worker.pool;
    const chainTakesOver =
      linkJudgement !== null && linkJudgement.decision.action !== 'fresh';
    if (sessionReuseEnabled && !chainTakesOver) {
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
    // 5b'. worker cgroup 隔离作用域（@since task_1797563324201_20 · #211 覆盖面缺口）：
    //     这一路的 openclaw worker（agent 循环 + 它起的 shell）**不经 transport** ⇒ 此前没有进过
    //     隔离组（跑在宿主 cgroup 里、memory.max=max）。这里开一个与 CLI 通道**同限额**的作用域：
    //     组目录经环境变量交给守卫脚本进组（fail closed），另在父进程侧兜底进组。
    //     限额没建起来 ⇒ 不设限但**留痕**（不可静默），这一轮照跑。
    const scope = scopeFactory({
      taskId: plan.taskId,
      nameSeed: `wake-${plan.worker.id}-${process.pid}`,
      dataDir: options.dataDir,
      env,
      logger,
      // 守卫进组只在**守卫真的在跑**时才有意义（bwrap 形态才有守卫脚本）；
      //   没有守卫时把组目录塞进 env 只会让 CLI 白白看见这个内部旋钮（守卫本该读走即 unset）
      //   ⇒ 那时只走父进程侧兜底进组。
      useGuardEnv: guardJoinAllowed && sandboxEnabled && sandboxAvailability?.available === true,
    });
    const finishScope = (): void => {
      scope.finish();
    };
    let spawnCommand = command;
    let spawnArgv: readonly string[] = execArgs;
    if (sandboxEnabled) {
      if (!sandboxAvailability?.available) {
        if (sandboxAvailability?.platform === 'linux') {
          finishScope();
          throw new Error(`${sandboxAvailability.reason ?? '沙箱不可用'}，已拒绝启动 worker`);
        }
      } else {
        const invocation = buildPidNamespaceInvocation(command, execArgs, readHostPidNamespace(), {
          roRoot: true,
          // 受限组目录要**可写**：只读根下守卫脚本要写 cgroup.procs，不开洞就写不进去 ⇒ 守卫 fail closed。
          writableDirs: [
            ...defaultSandboxWritableDirs({ worktreePath, dataDir: options.dataDir }),
            ...scope.writableDirs,
          ],
        });
        spawnCommand = invocation.command;
        spawnArgv = invocation.args;
      }
    }
    let handle;
    try {
      handle = options.factory(spawnCommand, spawnArgv, {
        cwd: worktreePath,
        // 组目录经环境变量交给守卫脚本（读走即 unset ⇒ CLI 侧看不到这个内部旋钮）。
        env: { TMPDIR: tmpDir, ...scope.env },
      });
    } catch (error) {
      // 进程没起来 ⇒ 这一轮的组不留着（撤组 + 留痕），错误照原样抛出去。
      finishScope();
      throw error;
    }
    // 父进程侧兜底进组：把这一轮的**主进程**写进 cgroup.procs。
    // why 还要这一手：① 没有守卫脚本的形态（沙箱关闭）下没有别的进组口子；
    //   ② 有守卫时它是双保险（守卫进的是 ns 内的精确进程，这里进的是 bwrap 本身）。
    if (scope.applied) {
      const pid = handle.pid;
      if (typeof pid === 'number' && pid > 0) {
        scope.join(pid);
      } else {
        logger('[wake-adapter] cgroup 父进程侧进组跳过：拿不到子进程 pid（限额仍由守卫脚本生效）');
      }
    }
    const release = (): void => {
      active.delete(key);
    };
    active.set(key, release);
    logger(`[wake-adapter] 已起 worker 通道=${channel} 任务=${plan.taskId} worker=${plan.worker.id} 票=${ticket.id}`);

    // 退出上报（FIX4b · R3-02）：stdout 尾巴进一个有界缓冲（流闭不闭合都取得到），
    // 回调 fire-and-forget、抛错只进日志 —— 上报口坏掉不能把唤醒本身拖死。
    const stdoutLines: string[] = [];
    /**
     * E16：链记账的结算位 —— worker 干净退出（exit 0 + 信封摘到会话凭证）时推进链：
     *   - 有 open 链（continue 轮）：轮数 +1（rounds = 已结算轮数）、首次绑定会话凭证、
     *     分数按轨迹行时刻指纹防重追加；
     *   - 无 open 链（fresh 轮，或链刚被本单的 reapproach 判定关掉）：**开链** —— 开链这一单
     *     算第 1 轮，凭证当场绑定（链上没有「无凭证的 open 链」常态）。
     * 异常退出 / 取不到凭证 ⇒ 一律不写（崩溃轮不推进，重派幂等重判 —— 文件头禁止事项 7）。
     * 写口抛错只进日志：结算已经在跑，不能把进程退出上报拖死。
     */
    const settleLinkAdvance = (exitCode: number, sessionId: string | null): void => {
      const judgement = linkJudgement;
      const { getTaskLink, setTaskLink } = options;
      if (judgement === null || getTaskLink === undefined || setTaskLink === undefined) return;
      if (exitCode !== 0 || sessionId === null) return;
      try {
        const record = getTaskLink(plan.taskId);
        if (record !== undefined && record.state === 'open') {
          const scoreLine = options.readTaskScore?.(plan.taskId) ?? null;
          const appendScore = scoreLine !== null && consumedScoreAt.get(plan.taskId) !== scoreLine.at;
          if (appendScore) consumedScoreAt.set(plan.taskId, scoreLine.at);
          setTaskLink(plan.taskId, {
            ...record,
            rounds: record.rounds + 1,
            ...(record.sessionId === undefined ? { sessionId } : {}),
            scoreHistory: appendScore ? [...record.scoreHistory, scoreLine.score] : record.scoreHistory,
          });
          return;
        }
        const now = nowOf();
        setTaskLink(plan.taskId, {
          linkId: `lnk_${now.toString(36)}${Math.random().toString(36).slice(2, 6)}`,
          taskId: plan.taskId,
          approachFingerprint: judgement.fingerprint,
          sessionId,
          rounds: 1,
          scoreHistory: [],
          state: 'open',
          createdAt: now,
        });
      } catch (error) {
        logger(
          `[wake-adapter] 链结算落账失败（任务=${plan.taskId}）：${
            error instanceof Error ? error.message : String(error)
          }`
        );
      }
    };
    /**
     * E14：退出时的登记结算 —— exit 0 且信封里摘到会话 id ⇒ 登记 / 续登（tasksDone+1、
     * approxChars 累加本次 output 粗估、lastDeliveredAt 盖当前时刻 —— RETAINED 池的 TTL 起点）；
     * 异常退出（FIX4b 路径：exit 非 0 / exit 流失败）或取不到凭证 ⇒ 抹掉（SPEC：下一单必然 cold；
     * 「取不到就不登记」不报错）。登记前先做全局条目上限的最老让位（E16：MAX_RETAINED_SESSIONS
     * 兜底，结构性上限「每池一条 ≤ 池并发位」之外防池数失控）。
     * 窗口内非 0 退出（泵的重试路）不走这里 —— 会话没被碰过，登记原样留给重试再判。
     */
    const settleSessionRegistration = (exitCode: number): void => {
      if (!sessionReuseEnabled) return;
      const sessionId = sessionSeen?.sessionId ?? null;
      if (exitCode === 0 && sessionId !== null) {
        while (sessionsByPool.size >= MAX_RETAINED_SESSIONS && !sessionsByPool.has(poolKey)) {
          let oldestKey: string | null = null;
          let oldestAt = Number.POSITIVE_INFINITY;
          for (const [key, entry] of sessionsByPool) {
            if (entry.lastDeliveredAt < oldestAt) {
              oldestAt = entry.lastDeliveredAt;
              oldestKey = key;
            }
          }
          if (oldestKey === null) break;
          sessionsByPool.delete(oldestKey);
          logger(`[wake-adapter] RETAINED 池满，最老登记让位（池=${oldestKey}）`);
        }
        const prev = sessionsByPool.get(poolKey);
        sessionsByPool.set(poolKey, {
          sessionId,
          tasksDone: (prev?.tasksDone ?? 0) + 1,
          approxChars: (prev?.approxChars ?? 0) + (sessionSeen?.outputChars ?? 0),
          lastDeliveredAt: nowOf(),
        });
        settleLinkAdvance(exitCode, sessionId);
      } else {
        sessionsByPool.delete(poolKey);
      }
    };
    /**
     * L2：班次 usage 结算 —— 从逐行捕获的信封 usage（`usage-envelope-scan`：顶层 usage 块 +
     * 顶层 model）抽一份 {@link UsageEvent} 交给上报口（组合根接 usage 账，写失败只 warn）。
     * 触发时机在 stdout 排干之后（信封尾部的 usage 块可能比退出信号晚到毫秒级）；抽不出来
     * （信封没带 usage / 进程没吐信封）⇒ 不上报（取不到不编造）。round 取任务的认领次数
     * （pipeline.attempts —— 起跑过的轮次；读不到任务 ⇒ 0）；model 兜底用能力键里的配置侧
     * 模型（信封顶层 model 优先）。上报口抛错只进日志：记账坏掉不能把收尾拖死。
     */
    // L2：usage 捕获恒开（计量不随 STRATIX_SESSION_REUSE —— 上下文经济域独立于会话决策）。
    const usageCapture = createEnvelopeUsageCapture();
    const settleShiftUsage = (): void => {
      const report = options.onShiftUsage;
      if (report === undefined) return;
      try {
        const captured = usageCapture.snapshot();
        if (captured === null) return;
        const event = extractUsageFromResult(captured, {
          taskId: plan.taskId,
          round: options.getTask(plan.taskId)?.pipeline?.attempts ?? 0,
          at: nowOf(),
          ...(plan.worker.pool !== '' ? { pool: plan.worker.pool } : {}),
          ...(model !== undefined ? { model } : {}),
        });
        if (event === null) return;
        report(event);
      } catch (error) {
        logger(
          `[wake-adapter] usage 落账上报失败（任务=${plan.taskId}）：${
            error instanceof Error ? error.message : String(error)
          }`
        );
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

    // stdout 逐行收集：尾巴缓冲（退出上报用）+ 会话凭证（E14，开关 on 才收）+ usage 捕获
    // （L2，恒开）。排干之后再结算 usage：信封尾部的 usage 块可能比退出信号晚到毫秒级；
    // 流排干失败也结算（捕到多少算多少，取不到不编造）。
    const sessionSeen = sessionReuseEnabled ? { sessionId: null as string | null, outputChars: 0 } : undefined;
    void collectStdoutTail(handle, stdoutLines, sessionSeen, usageCapture)
      .catch(() => {})
      .then(() => settleShiftUsage());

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
      finishScope();
      const tail = await stderrTail(handle);
      throw new Error(`worker 进程启动即退出（exit=${exitCode}）${tail === '' ? '' : `：${tail}`}`);
    }
    if (exitCode !== null) {
      // 窗口内干净退出（0）：唤醒算成功，但 worker 已经死了 —— 立刻报退出（有人代它收尾）。
      release();
      finishScope();
      reportExitOnce(exitCode);
      settleSessionRegistration(exitCode);
      return { channel, isolation: isolationOf(scope) };
    }
    // 跑过启动确认窗口 ⇒ 之后的退出（正常 / 被杀 / 崩掉）都报给退出上报口。
    void handle.exit.then(
      (code) => {
        release();
        finishScope();
        reportExitOnce(code);
        settleSessionRegistration(code);
      },
      () => {
        release();
        finishScope();
        reportExitOnce(1);
        settleSessionRegistration(1);
      }
    );
    return { channel, isolation: isolationOf(scope) };
  };

  return async (plan: WakePlan, ticket: IssuedWakeTicket): Promise<WakeSpawnReceipt> => {
    // E16 链判定：每次 wake 一次（重试不重判）—— RETAINED TTL 清扫也在这一趟。
    const linkJudgement = judgeLink(plan);
    // SPEC：唤醒失败重试一次（attempt 上限 2）；第二次仍败才把错误交给泵（撤票 + wake_failed）。
    try {
      return await wakeOnce(plan, ticket, linkJudgement);
    } catch (first) {
      const message = first instanceof Error ? first.message : String(first);
      logger(
        `[wake-adapter] 唤醒失败，重试一次（任务=${plan.taskId} worker=${plan.worker.id}）：${message}`
      );
      // 守卫进组失败（fail closed，退出码 44 + 标记）⇒ 本次重试**降级**为父进程侧进组：
      //   限额仍生效（覆盖主进程与其后 spawn 的子进程），但不再让守卫 fail closed 把这一轮打死。
      //   降级是**明说的**（这里留痕）—— 不许静默降级。
      if (message.includes(CGROUP_JOIN_FAILED_MARKER)) {
        guardJoinAllowed = false;
        logger(
          '[wake-adapter] cgroup 进组失败（守卫 fail closed）—— 本次重试降级为父进程侧进组：' +
            '限额只覆盖 bwrap 主进程，ns 内的 worker 进程树**不在**受限组内（本轮基本等于没限上，留痕不静默）'
        );
      }
      return await wakeOnce(plan, ticket, linkJudgement);
    }
  };
}

/** 作用域结论 → 回执字段（回执是「不许静默降级」的载体之一）。 */
function isolationOf(scope: WorkerCgroupScope): WorkerCgroupScopeIsolation {
  return {
    applied: scope.applied,
    cgroupPath: scope.cgroupPath,
    memoryMaxBytes: scope.memoryMaxBytes,
    reason: scope.reason,
  };
}

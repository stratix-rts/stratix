/**
 * 文件职责：**会话事件流探针**（②级探活 · @since task_1797480027087_12 · mission_1797470197963_122）。
 *
 * ============ 这一级探的是什么 ============
 *   「这个 CLI 会话最近还有没有事件」—— 事件流 = CLI 自己写的会话转写 / 会话状态文件。
 *   why 需要它：stdout 静默 ≠ 会话死掉。有些 CLI 在长工具调用期间 stdout 一行不出，
 *   但会话事件流仍在写（tool_use 已落盘、结果还没回来）⇒ 那是**在干活**，不是挂死。
 *
 * ============ 时间口径（诚实说明）============
 *   - claude-code：会话转写 <configDir>/projects/<项目目录名>/<sessionId>.jsonl 里
 *     **最后一条「会话循环里的一步」的时刻**（@since task_1797502189774_1）——
 *     Claude Code 往转写里写的不止会话内容，还有大量**内部记账条目**
 *     （api-request-route / api-request-blob / last-prompt / atis-latch / tools-used …），
 *     它们照样带 timestamp 或紧跟业务行 ⇒ **文件 mtime 会随记账跳动** ⇒
 *     拿 mtime 当「最近事件时间」＝ 心跳把空闲判定喂活（事故 task_1797473793083_47：
 *     756 行里 309 行是记账条目）。只认「一步」的条目类型见
 *     {@link CLAUDE_STEP_EVENT_TYPES}；
 *   - kimi：会话状态 state.json 里的 **updatedAt**（显式事件时间，比 mtime 更准）；
 *   - openclaw：会话事件流在 openclaw 自己的状态库里（sqlite）——
 *     **最近一条活动事件**的时刻（@since task_1797507367720_33，见
 *     ./openclaw-session-events.ts 的真机事实与口径）；
 *   - 其它通道：**没有读口 ⇒ 交 null ⇒ 降级为 unknown**（这一级对它们不提供证据）。
 *
 * ============ 「一步落在静默窗内」的判定口径（@since task_1797504099445_16）============
 *   本模块是这条口径的**单一事实源**：{@link classifyStepInSilenceWindow} 判「最近一步
 *   落在静默窗内没有」，两条边都带 {@link SESSION_EVENT_STEP_TOLERANCE_MS} 的容差
 *   （5s，口径同 claude-transcript.ts 的 SINCE_TOLERANCE_MS / kimi-session-log.ts）——
 *   「一步」是 CLI 自己写的，可能落在拉起时刻**之前**几毫秒；落在窗口起点前后几毫秒，
 *   语义上就是「这一步落在窗口里」⇒ 没有容差会**冤杀真在干活的会话**。
 *   ②级探活（liveness-probe.ts 的 classifySessionEventLiveness）走的就是这个口径。
 *
 * 禁止事项：
 *   1. **只读** —— 只 stat / 只读那一个状态文件；不写会话文件、不删、不改索引；
 *   2. **不抛错** —— 任何 IO 意外都交 null（探活是旁证，坏了就降级）；
 *   3. **无界读** —— 状态文件读上限 16 KiB；会话目录扫描条数上限有界（perf 硬约束）。
 *
 * @since task_1797480027087_12
 */

import { closeSync, existsSync, fstatSync, openSync, readdirSync, readFileSync, readSync, statSync } from 'fs';
import { homedir } from 'os';
import { join, resolve } from 'path';

import { claudeTranscriptPath, resolveClaudeConfigDir } from './claude-transcript';
import {
  openclawSessionEventsReadable,
  openclawStateDbPath,
  readOpenclawLastEventAt,
  type OpenclawSessionEventReader,
} from './openclaw-session-events';
import type {
  SessionEventLiveness,
  SessionEventLivenessProbe,
  SessionEventLivenessQuery,
} from './transport';

/**
 * 定位到的**会话事件流**（只读引用）。
 *
 * timeSource 决定「最近事件时间」怎么取：
 *   - mtime：文件最后写入时刻（转写这类追加式事件流）；
 *   - json-updated-at：文件里 updatedAt 字段（显式事件时间）；
 *   - jsonl-last-step：**追加式 JSONL 里最后一条「会话循环里的一步」的时刻**
 *     （@since task_1797502189774_1 —— claude-code 通道的转写口径，见
 *     {@link CLAUDE_STEP_EVENT_TYPES}）；
 *   - sqlite-audit-event：**sqlite 状态库里的会话活动流**里最近一条活动事件的时刻
 *     （@since task_1797507367720_33 —— openclaw 通道的读口，见
 *     ./openclaw-session-events.ts）。
 */
export interface SessionEventStreamRef {
  /** 流文件路径（绝对路径）；sqlite-audit-event 形态下 = 状态库路径。 */
  readonly path: string;
  /** 来源标签（留证用）。 */
  readonly source: string;
  /** 事件时间的取法。 */
  readonly timeSource: 'mtime' | 'json-updated-at' | 'jsonl-last-step' | 'sqlite-audit-event';
  /** sqlite-audit-event 形态用：本次任务独占的会话 id（openclaw 显式会话 uuid）。 */
  readonly sessionId?: string | null;
}

/** 会话事件流的**定位口**（单测注入伪实现；生产按通道分派）。 */
export type SessionEventStreamResolver = (
  query: SessionEventLivenessQuery
) => SessionEventStreamRef | null;

/** Kimi 会话状态的读取上限（16 KiB）—— 状态文件本就很小；超大即视为不可信。 */
const MAX_STATE_BYTES = 16 * 1024;

/** 会话目录扫描条数上限（perf：数据不许无限增长）。 */
const MAX_SESSION_DIRS = 2000;

/** 会话状态里我们关心的字段。 */
interface KimiSessionState {
  readonly id: string;
  readonly cwd: string;
  readonly updatedAt: number;
}

/**
 * Kimi 会话根目录（缺省）：~/.kimi-code/sessions。
 * why 不叫 defaultKimiSessionsDir：kimi-session-log.ts 里已有一个同义出口（限流诊断那份）——
 *   同名两个出口会让「哪个是哪个」变成猜的，故这里换个名字。
 */
export function defaultKimiSessionRootDir(): string {
  return join(homedir(), '.kimi-code', 'sessions');
}

/**
 * 生产定位口（按通道分派）。
 *
 * 口径：
 *   - claude-code：会话转写文件（需要 cwd + 会话 id —— 两者缺一就定位不了 ⇒ null）；
 *     **事件时间取法 = 最后一条「会话循环里的一步」**（{@link CLAUDE_STEP_EVENT_TYPES}），
 *     不是文件 mtime —— @since task_1797502189774_1，理由见该常量；
 *   - kimi：按 cwd（+ 可选会话 id）定位会话状态文件；
 *   - openclaw：**openclaw 状态库里的会话活动流**（@since task_1797507367720_33）——
 *     只认 `launchSessionId`（**本次任务独占**的显式会话 uuid）：CLI 回报的会话 id
 *     可能是 agent 的**主会话**（`--agent` 形态），拿它去查会串到别人的活动上
 *     ⇒ 宁可查不到（unknown，fail closed）也不误判活。没有独占会话 id ⇒ null
 *     （openclaw 的 exec 形态一轮一会话、临时状态目录跑完即删 ⇒ 本来就没有可查的流）；
 *   - 其它通道：**null**（没有会话事件流读口 ⇒ 降级，不猜）。
 */
export function resolveSessionEventStream(
  query: SessionEventLivenessQuery
): SessionEventStreamRef | null {
  if (query.kind === 'claude-code') {
    if (query.cwd === undefined || query.sessionId === null) return null;
    const path = claudeTranscriptPath(resolveClaudeConfigDir(), query.cwd, query.sessionId);
    if (path === null) return null;
    return { path, source: 'claude-transcript:' + path, timeSource: 'jsonl-last-step' };
  }
  if (query.kind === 'kimi') {
    if (query.cwd === undefined) return null;
    const path = findKimiSessionStateFile(query.cwd, query.sessionId);
    if (path === null) return null;
    return { path, source: 'kimi-session-state:' + path, timeSource: 'json-updated-at' };
  }
  if (query.kind === 'openclaw') {
    const sessionId = query.launchSessionId ?? null;
    if (sessionId === null || sessionId.trim().length === 0) return null;
    const path = openclawStateDbPath();
    // 定位不到流（状态库压根不在 / 本进程读不了 sqlite）⇒ null —— 与 claude-code / kimi
    //   的定位口同款口径：「流不在」是「探不到」（②级 unknown），
    //   不是「流在但没事件」（dead）。后者要等真读到库、真的没有活动事件才成立。
    if (!existsSync(path)) return null;
    if (!openclawSessionEventsReadable()) return null;
    return {
      path,
      source: 'openclaw-audit:' + path + '#' + sessionId,
      timeSource: 'sqlite-audit-event',
      sessionId,
    };
  }
  return null;
}

/**
 * 按 cwd（+ 可选会话 id）找 Kimi 的会话状态文件。
 *
 * 口径（与 kimi-session-log.ts 同款 —— 独立实现，不动那份限流诊断模块）：
 *   1. 只看 sessions/ 下 wd_* 目录里的 session_* 目录；
 *   2. 每个会话目录读 state.json（≤ 16 KiB），形状不对就跳过（不抛）；
 *   3. 命中条件：state.cwd 解析后等于目标 cwd；给了会话 id 就还要 state.id 相等；
 *   4. 多个命中 ⇒ 取 updatedAt 最大的那个；
 *   5. 扫描条数封顶 MAX_SESSION_DIRS；任何 IO 抛错 ⇒ null。
 */
export function findKimiSessionStateFile(
  cwd: string,
  sessionId: string | null,
  sessionsDir: string = defaultKimiSessionRootDir()
): string | null {
  const targetCwd = resolve(cwd);
  let best: { readonly path: string; readonly updatedAt: number } | null = null;
  let scanned = 0;
  for (const workspace of listDirectories(sessionsDir)) {
    if (!workspace.startsWith('wd_')) continue;
    for (const session of listDirectories(join(sessionsDir, workspace))) {
      if (!session.startsWith('session_')) continue;
      if (scanned >= MAX_SESSION_DIRS) return best?.path ?? null;
      scanned += 1;
      const sessionPath = join(sessionsDir, workspace, session);
      const statePath = join(sessionPath, 'state.json');
      const state = readKimiSessionState(statePath);
      if (state === null) continue;
      if (resolve(state.cwd) !== targetCwd) continue;
      if (sessionId !== null && state.id !== sessionId) continue;
      if (best === null || state.updatedAt > best.updatedAt) {
        best = { path: statePath, updatedAt: state.updatedAt };
      }
    }
  }
  return best?.path ?? null;
}

/** 读并解析一个 Kimi 会话状态文件；读不到 / 形状不对 ⇒ null（不抛）。 */
function readKimiSessionState(file: string): KimiSessionState | null {
  let text: string;
  try {
    const stats = statSync(file);
    if (!stats.isFile() || stats.size > MAX_STATE_BYTES) return null;
    text = readFileSync(file, 'utf8');
  } catch {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;
  const record = parsed as Record<string, unknown>;
  const id = typeof record.id === 'string' ? record.id : null;
  const cwd = typeof record.cwd === 'string' ? record.cwd : null;
  if (id === null || cwd === null) return null;
  const updatedAt = typeof record.updatedAt === 'number' ? record.updatedAt : 0;
  return { id, cwd, updatedAt };
}

/** 列目录下的**子目录**名；目录不存在 / 读不动 ⇒ 空数组（不抛）。 */
function listDirectories(dir: string): string[] {
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name);
  } catch {
    return [];
  }
}

/** 读一个流文件的「最近事件时间」（按取法分派）；读不到 ⇒ null。 */
function readLastEventAt(
  ref: SessionEventStreamRef,
  context: { readonly sinceMs: number; readonly nowMs: number },
  openclawReader: OpenclawSessionEventReader
): number | null {
  if (ref.timeSource === 'mtime') {
    try {
      const stats = statSync(ref.path);
      return Number.isFinite(stats.mtimeMs) ? stats.mtimeMs : null;
    } catch {
      return null;
    }
  }
  if (ref.timeSource === 'jsonl-last-step') {
    return readLastClaudeStepEventAt(ref.path);
  }
  if (ref.timeSource === 'sqlite-audit-event') {
    const sessionId = ref.sessionId ?? null;
    if (sessionId === null || sessionId.trim().length === 0) return null;
    return openclawReader({
      dbPath: ref.path,
      sessionId,
      sinceMs: context.sinceMs,
      nowMs: context.nowMs,
    });
  }
  const state = readKimiSessionState(ref.path);
  if (state === null) return null;
  return state.updatedAt > 0 ? state.updatedAt : null;
}

// ============================================================================
// claude-code 转写：最后一条「会话循环里的一步」
// ============================================================================

/**
 * 转写里**算一步**的条目类型（@since task_1797502189774_1）。
 *
 * ============ why 不是「文件 mtime」（事故实证）============
 *   Claude Code 往转写里写的不只是会话内容，还有**一堆内部记账条目**：
 *     - `api-request-route` / `api-request-shape`：路由与请求形状元数据；
 *     - `api-request-blob`：请求体缓存（与请求同刻写入，本身无 timestamp）；
 *     - `last-prompt` / `atis-latch` / `tools-used`：提示词与 ATIS 记账（无 timestamp）；
 *     - `attachment`：提示词附件；`queue-operation`：入队记账；
 *     - `system`：api_error / compactMetadata 一类系统条目。
 *   真机实证（task_1797473793083_47 的会话转写，756 行）：**309 行是上面这些记账条目**，
 *   它们照样带 timestamp 或紧跟业务行 ⇒ **文件 mtime 会随记账跳动**。
 *   ⇒ 拿 mtime 当「最近事件时间」＝ **心跳把空闲判定喂活**：CLI 只是在内部记账、
 *     会话一步都没往前走，②级探活照样判「活」⇒ 空闲看门狗永远不判死。
 *
 * ============ 口径（只认「会话循环里的一步」）============
 *   - `assistant`：模型的一轮产出（文本 / tool_use）；
 *   - `user`：工具回执（tool_result）回到会话；
 *   - `api-request`：请求已发出（CLI 正在等模型 —— 等模型也是「在干活」）；
 *   - `call-started`：工具调用已启动。
 *   其余（记账 / 元数据 / 失败条目）**一律不算活性证据** ⇒ 只收紧不放宽：
 *   同样的现场，判死只会更早、不会更晚。
 */
export const CLAUDE_STEP_EVENT_TYPES: ReadonlySet<string> = new Set([
  'assistant',
  'user',
  'api-request',
  'call-started',
]);

/**
 * 扫描转写尾部时读多少字节（@since task_1797502189774_1）。
 * why 有界：转写能到 MB 级（事故那份 5.8 MB），不许整读；只看尾部这一段够找到
 *   「最近一步」—— 一步的间隔远小于这个窗口（真机：一步 ≈ 10 s 量级）。
 * 尾部里找不到一步 ⇒ 交 null（**没有证据** ⇒ 探活失败 ⇒ 照杀，fail closed）。
 */
export const CLAUDE_STEP_SCAN_BYTES = 512 * 1024;

/**
 * 读转写里**最后一条「会话循环里的一步」**的时刻（ms）；没有 ⇒ null。
 *
 * 口径：
 *   1. 只读尾部（≤ {@link CLAUDE_STEP_SCAN_BYTES} 字节），不整读、不无界；
 *   2. 从后往前找第一条 `type` ∈ {@link CLAUDE_STEP_EVENT_TYPES} 且 `timestamp` 解析得出的行
 *      —— 追加式文件 ⇒ 命中的那条就是**最后一步**；
 *   3. 读不动 / 解析不了 / 一条都没有 ⇒ null（**不编造**）。
 */
export function readLastClaudeStepEventAt(path: string): number | null {
  const tail = readFileTail(path, CLAUDE_STEP_SCAN_BYTES);
  if (tail === null) return null;
  const lines = tail.text.split('\n');
  if (tail.truncated) lines.shift(); // 第一段是从行中间截出来的 ⇒ 丢掉
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = (lines[index] ?? '').trim();
    if (line.length === 0) continue;
    if (!mayBeStepLine(line)) continue; // 快路径：不是那几种类型 ⇒ 不必解析
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      continue;
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) continue;
    const record = parsed as Record<string, unknown>;
    const type = typeof record.type === 'string' ? record.type : null;
    if (type === null || !CLAUDE_STEP_EVENT_TYPES.has(type)) continue;
    const timestamp = typeof record.timestamp === 'string' ? record.timestamp : null;
    if (timestamp === null) continue;
    const atMs = Date.parse(timestamp);
    if (Number.isNaN(atMs)) continue;
    return atMs;
  }
  return null;
}

/** 快路径：这一行有可能是一条「一步」吗？（真机转写是紧凑 JSON：`"type":"assistant"`） */
function mayBeStepLine(line: string): boolean {
  for (const type of CLAUDE_STEP_EVENT_TYPES) {
    if (line.includes(`"type":"${type}"`)) return true;
    if (line.includes(`"type": "${type}"`)) return true;
  }
  return false;
}

// ============================================================================
// 「一步」相对本轮静默窗的位置（②级探活的判定口径 · @since task_1797504099445_16）
// ============================================================================

/**
 * 「一步落在静默窗内」的**时效容差**（ms）—— 窗的两条边都留这几毫秒的宽容。
 *
 * ============ why 需要它（R2 返修实证）============
 *   ②级探活要答的是「**这一步落在静默窗内没有**」。但窗的两条边都不是整数边界：
 *     - **本轮起点边**：`sinceMs` = 拉起时刻（runtime 的 `startedAt`），而转写里的「一步」
 *       是 **CLI 自己写的** —— 进程拉起 + 会话初始化有零头（真机：几毫秒到几十毫秒），
 *       两侧时钟/取整还有零头 ⇒ **一步完全可能落在拉起时刻之前几毫秒**；
 *     - **静默窗边缘边**：`nowMs` 是到点那一刻，一步落在窗口起点前后几毫秒，
 *       语义上就是「这一步落在窗口里」。
 *   没有容差 ⇒ 这些一步被判成「在本轮开始之前」/「已过时效窗」⇒ **真在干活被误杀**
 *   （本单实证：守卫用例里那一步落在拉起前 2ms ⇒ ②级判死 ⇒ 看门狗照杀 ⇒ 冤杀）。
 *
 * ============ 口径同源（不是本单新造）============
 *   5s = `claude-transcript.ts` 的 `SINCE_TOLERANCE_MS`（找 api_error 时
 *   「早于 `sinceMs - 5000` 的行不算本轮」）与 `kimi-session-log.ts` 同款 ——
 *   「本轮起点前后 5 秒内的事件算本轮的」是本仓**已有**的既定口径。
 *
 * ============ 只放宽边界，不放宽别的 ============
 *   - 记账条目**仍然不算一步**（口径见 {@link CLAUDE_STEP_EVENT_TYPES}）——
 *     容差救不了「转写只有记账条目」那一条（压根没有一步 ⇒ 照杀）；
 *   - 静默窗本身的长度（idleTimeoutMs）一个字没动 ⇒ 真静默照样按时杀；
 *   - 容差只作用在**边界那几毫秒**，不作用在「有没有一步」这件事上。
 */
export const SESSION_EVENT_STEP_TOLERANCE_MS = 5000;

/**
 * 「一步」相对本轮静默窗的位置（@since task_1797504099445_16）。
 *
 * - `inside`：落在静默窗内 ⇒ 这一级判活（豁免顺延，不判死）；
 * - `before-round`：落在本轮起点之前太远 ⇒ 不冒领上一轮的旧事件；
 * - `stale`：离现在太久（已出静默窗）⇒ 这一段静默期里它一步都没往前走。
 */
export type StepWindowPosition = 'inside' | 'before-round' | 'stale';

/**
 * 判「一步」落在静默窗内没有 —— **单一事实源**（@since task_1797504099445_16）。
 *
 * 口径（两条边都带 {@link SESSION_EVENT_STEP_TOLERANCE_MS} 的容差）：
 *   1. `before-round`：`stepAtMs < sinceMs - tolerance` ⇒ 落在本轮起点之前太远
 *      （上一轮的旧事件不许冒领；容差内的那几毫秒算本轮的）；
 *   2. `stale`：`nowMs - stepAtMs > windowMs + tolerance` ⇒ 离现在太久
 *      （这一步已经出了静默窗 —— 这一段静默期里它一步都没往前走）；
 *   3. 其余 ⇒ `inside`。
 *
 * 判定顺序固定：先「本轮内」再「窗内」⇒ 报出来的口径稳定（先报哪一条是确定的）。
 */
export function classifyStepInSilenceWindow(
  stepAtMs: number,
  window: {
    /** 到点那一刻（epoch ms）。 */
    readonly nowMs: number;
    /** 本轮拉起时刻（epoch ms）。 */
    readonly sinceMs: number;
    /** 静默窗长度（ms）。 */
    readonly windowMs: number;
    /** 边界容差（ms）；缺省 = {@link SESSION_EVENT_STEP_TOLERANCE_MS}。 */
    readonly toleranceMs?: number;
  }
): StepWindowPosition {
  const toleranceMs = window.toleranceMs ?? SESSION_EVENT_STEP_TOLERANCE_MS;
  if (stepAtMs < window.sinceMs - toleranceMs) return 'before-round';
  if (window.nowMs - stepAtMs > window.windowMs + toleranceMs) return 'stale';
  return 'inside';
}

/** 读文件尾部最多 {@link CLAUDE_STEP_SCAN_BYTES} 字节；读不到 ⇒ null（不抛）。 */
interface StepFileTail {
  readonly text: string;
  /** true = 文件比读的长度长，开头是从行中间截出来的。 */
  readonly truncated: boolean;
}

function readFileTail(path: string, maxBytes: number): StepFileTail | null {
  let fd: number | undefined;
  try {
    fd = openSync(path, 'r');
    const size = fstatSync(fd).size;
    const start = Math.max(0, size - maxBytes);
    const length = size - start;
    const buffer = Buffer.alloc(length);
    let read = 0;
    while (read < length) {
      const chunk = readSync(fd, buffer, read, length - read, start + read);
      if (chunk <= 0) break;
      read += chunk;
    }
    return { text: buffer.toString('utf8', 0, read), truncated: start > 0 };
  } catch {
    return null;
  } finally {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {
        /* 关不掉就算了（取证是锦上添花） */
      }
    }
  }
}

/** 造会话事件流探针的参数。 */
export interface SessionEventLivenessProbeOptions {
  /** 定位口（单测注入伪实现；缺省 = resolveSessionEventStream）。 */
  readonly resolver?: SessionEventStreamResolver;
  /** openclaw 会话事件读口（单测注入伪实现；缺省 = 真读 openclaw 状态库）。 */
  readonly openclawReader?: OpenclawSessionEventReader;
}

/**
 * 造一个会话事件流探针（生产实现）。
 *
 * why 缓存定位结果：一轮运行里会话目录不会变 —— 每拍都重扫目录是白花 IO
 *   （Kimi 的会话根目录可能很大）。缓存**一条**（本轮自己的那一条），key 变了就重定位。
 *
 * why key 里带 `launchSessionId`：openclaw 的读口按**本任务独占的会话 id**定位
 *   （见 {@link resolveSessionEventStream}）—— 换一轮（续接）换了会话 id 就必须重新定位，
 *   否则会拿上一轮的会话去查（查到的是上一轮的活动 ⇒ 误判活）。
 */
export function createSessionEventLivenessProbe(
  options: SessionEventLivenessProbeOptions = {}
): SessionEventLivenessProbe {
  const baseResolver = options.resolver ?? resolveSessionEventStream;
  const openclawReader = options.openclawReader ?? readOpenclawLastEventAt;
  let cachedKey: string | null = null;
  let cachedRef: SessionEventStreamRef | null = null;
  return (query: SessionEventLivenessQuery): SessionEventLiveness | null => {
    const key =
      query.kind +
      '|' +
      (query.cwd ?? '') +
      '|' +
      (query.sessionId ?? '') +
      '|' +
      (query.launchSessionId ?? '');
    let ref: SessionEventStreamRef | null;
    if (cachedRef !== null && cachedKey === key) {
      ref = cachedRef;
    } else {
      ref = baseResolver(query);
      if (ref !== null) {
        cachedKey = key;
        cachedRef = ref;
      } else {
        cachedKey = null;
        cachedRef = null;
      }
    }
    if (ref === null) return null;
    const lastEventAtMs = readLastEventAt(
      ref,
      { sinceMs: query.sinceMs, nowMs: query.nowMs },
      openclawReader
    );
    if (lastEventAtMs === null) {
      // 流定位到了但读不出时间 ⇒ 如实交「没有时间戳」，不猜。
      return { lastEventAtMs: null, source: ref.source };
    }
    return { lastEventAtMs, source: ref.source };
  };
}

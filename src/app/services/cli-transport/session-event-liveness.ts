/**
 * 文件职责：**会话事件流探针**（②级探活 · @since task_1797480027087_12 · mission_1797470197963_122）。
 *
 * ============ 这一级探的是什么 ============
 *   「这个 CLI 会话最近还有没有事件」—— 事件流 = CLI 自己写的会话转写 / 会话状态文件。
 *   why 需要它：stdout 静默 ≠ 会话死掉。有些 CLI 在长工具调用期间 stdout 一行不出，
 *   但会话事件流仍在写（tool_use 已落盘、结果还没回来）⇒ 那是**在干活**，不是挂死。
 *
 * ============ 时间口径（诚实说明）============
 *   - claude-code：会话转写 <configDir>/projects/<项目目录名>/<sessionId>.jsonl 的
 *     **最后写入时刻**（mtime）—— Claude Code 每次追加事件都写文件末尾 ⇒ mtime ≈ 最近事件时间；
 *   - kimi：会话状态 state.json 里的 **updatedAt**（显式事件时间，比 mtime 更准）；
 *   - 其它通道：**没有读口 ⇒ 交 null ⇒ 降级为 unknown**（这一级对它们不提供证据）。
 *
 * 禁止事项：
 *   1. **只读** —— 只 stat / 只读那一个状态文件；不写会话文件、不删、不改索引；
 *   2. **不抛错** —— 任何 IO 意外都交 null（探活是旁证，坏了就降级）；
 *   3. **无界读** —— 状态文件读上限 16 KiB；会话目录扫描条数上限有界（perf 硬约束）。
 *
 * @since task_1797480027087_12
 */

import { readdirSync, readFileSync, statSync } from 'fs';
import { homedir } from 'os';
import { join, resolve } from 'path';

import { claudeTranscriptPath, resolveClaudeConfigDir } from './claude-transcript';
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
 *   - json-updated-at：文件里 updatedAt 字段（显式事件时间）。
 */
export interface SessionEventStreamRef {
  /** 流文件路径（绝对路径）。 */
  readonly path: string;
  /** 来源标签（留证用）。 */
  readonly source: string;
  /** 事件时间的取法。 */
  readonly timeSource: 'mtime' | 'json-updated-at';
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
 *   - kimi：按 cwd（+ 可选会话 id）定位会话状态文件；
 *   - 其它通道：**null**（没有会话事件流读口 ⇒ 降级，不猜）。
 */
export function resolveSessionEventStream(
  query: SessionEventLivenessQuery
): SessionEventStreamRef | null {
  if (query.kind === 'claude-code') {
    if (query.cwd === undefined || query.sessionId === null) return null;
    const path = claudeTranscriptPath(resolveClaudeConfigDir(), query.cwd, query.sessionId);
    if (path === null) return null;
    return { path, source: 'claude-transcript:' + path, timeSource: 'mtime' };
  }
  if (query.kind === 'kimi') {
    if (query.cwd === undefined) return null;
    const path = findKimiSessionStateFile(query.cwd, query.sessionId);
    if (path === null) return null;
    return { path, source: 'kimi-session-state:' + path, timeSource: 'json-updated-at' };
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
function readLastEventAt(ref: SessionEventStreamRef): number | null {
  if (ref.timeSource === 'mtime') {
    try {
      const stats = statSync(ref.path);
      return Number.isFinite(stats.mtimeMs) ? stats.mtimeMs : null;
    } catch {
      return null;
    }
  }
  const state = readKimiSessionState(ref.path);
  if (state === null) return null;
  return state.updatedAt > 0 ? state.updatedAt : null;
}

/** 造会话事件流探针的参数。 */
export interface SessionEventLivenessProbeOptions {
  /** 定位口（单测注入伪实现；缺省 = resolveSessionEventStream）。 */
  readonly resolver?: SessionEventStreamResolver;
}

/**
 * 造一个会话事件流探针（生产实现）。
 *
 * why 缓存定位结果：一轮运行里会话目录不会变 —— 每拍都重扫目录是白花 IO
 *   （Kimi 的会话根目录可能很大）。缓存**一条**（本轮自己的那一条），key 变了就重定位。
 */
export function createSessionEventLivenessProbe(
  options: SessionEventLivenessProbeOptions = {}
): SessionEventLivenessProbe {
  const baseResolver = options.resolver ?? resolveSessionEventStream;
  let cachedKey: string | null = null;
  let cachedRef: SessionEventStreamRef | null = null;
  return (query: SessionEventLivenessQuery): SessionEventLiveness | null => {
    const key = query.kind + '|' + (query.cwd ?? '') + '|' + (query.sessionId ?? '');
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
    const lastEventAtMs = readLastEventAt(ref);
    if (lastEventAtMs === null) {
      // 流定位到了但读不出时间 ⇒ 如实交「没有时间戳」，不猜。
      return { lastEventAtMs: null, source: ref.source };
    }
    return { lastEventAtMs, source: ref.source };
  };
}

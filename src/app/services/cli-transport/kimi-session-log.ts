/**
 * 文件职责：**Kimi 会话日志的读口** —— 本单（task_253）唯一做文件 IO 的地方。
 *
 * ============ 为什么需要它（真机事实，2026-12-06 21:02 事故 task_1796562178525_4）============
 *   经 Stratix MCP 派给 Kimi 角色的任务 2.6 秒失败，结果信封 `failureCode=nonzero_exit`，
 *   output 只有两行：
 *     `CLI 异常退出：error: failed to run prompt: Prompt turn ended with reason: failed`
 *     `See log: /home/hotjp/.kimi-code/logs/kimi-code.log`
 *   真实原因（`errorName=quota_exhausted`、`statusCode=429`、「You've reached your weekly (7-day)
 *   usage limit」）**只在 Kimi 自己的会话日志里**。
 *   探针复核（2026-12-07 01:37，kimi 2.8.1，配额耗尽状态下实跑）：CLI 的 stdout / stderr
 *   **一字不差**就是上面那两行 —— **没有任何 429 / 配额字样**。
 *   ⇒ 只靠 `parseLine` / `parseStderrLine` 这两个纯解析钩子永远看不到证据
 *     ⇒ 本读口负责把「会话自己的日志」找出来，交给 adapter 的诊断钩子翻译。
 *
 * ============ 为什么不读 stderr 里指的那个全局日志 ============
 *   `~/.kimi-code/logs/kimi-code.log` **不持久**（次日事故那几行已经没了），
 *   且被并发的多个 Kimi 进程共用 —— **分不清是谁的**。
 *   ⇒ 只读**每个会话自己目录**下的 `logs/kimi-code.log`（那份是这次会话的私账）。
 *
 * ============ 会话文件的真实布局（`~/.kimi-code/sessions/`）============
 *   `wd_<目录名>_<hash>/session_<uuid>/state.json`：
 *     `{"id":"session_<uuid>","version":2,"cwd":"/tmp/kimi-429-sample",
 *       "createdAt":1796578629197,"updatedAt":1796578629789,"lastTurnReason":"failed",…}`
 *   - `cwd` 记的就是这次 CLI 进程的工作目录（**选会话的主依据**）；
 *   - `createdAt` 是会话创建时刻（ms）；
 *   - `updatedAt` 是最后更新时刻（ms）—— 多个命中时取**最大**的那个。
 *   同目录 `logs/kimi-code.log`：该会话自己的日志。
 *
 * 禁止事项：
 *   1. 在这里 spawn 进程 / 判定限流 —— 本文件只负责**找到并读出**日志；
 *      判定归 adapters/kimi.ts 的纯翻译函数；
 *   2. 抛异常 —— 本文件的每个失败路径都返回 `null`（诊断是**锦上添花**，
 *      读不到日志不该让整轮任务失败）；
 *   3. 读全局日志 `~/.kimi-code/logs/kimi-code.log`（不持久 + 分不清是谁的，见上）。
 *
 * @since task_253
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

/**
 * 定位一次失败对应的 Kimi 会话（@since task_253）。
 *
 * 口径：
 *   - `cwd`：**子进程实际**的工作目录（已解析的绝对路径）—— 会话 `state.json` 里的 `cwd`
 *     记的就是它 ⇒ 这是「这次跑的是哪个会话」的主依据；
 *   - `sinceMs`：拉起子进程前一刻的时间戳 —— 没有会话 id 时用「会话创建时间不早于它」来收窄；
 *   - `sessionId`：续接会话时给出（`--session <id>`）⇒ 直接按 id 认。
 */
export interface KimiSessionLogLocator {
  /** 子进程实际工作目录（解析过的绝对路径）。 */
  readonly cwd: string;
  /** = CliFailureContext.startedAt（拉起子进程前一刻，ms）。 */
  readonly sinceMs: number;
  /** 续接会话时 = --session <id>。 */
  readonly sessionId?: string;
}

/** 找到的会话日志（@since task_253）。 */
export interface KimiSessionLogHit {
  /** 会话 id（`state.json` 的 `id`，原样透传）。 */
  readonly sessionId: string;
  /** 日志尾部（最多 64 KiB）。 */
  readonly logText: string;
}

/** 扫描的会话目录总数上限（perf：数据不许无限增长）。 */
const MAX_SESSION_DIRS = 2000;

/** `state.json` 的读取上限（16 KiB）—— 状态文件本就很小；超大即视为不可信。 */
const MAX_STATE_BYTES = 16 * 1024;

/** 会话日志的读取上限（64 KiB）—— 只读尾部。 */
const MAX_LOG_BYTES = 64 * 1024;

/** 会话目录名前缀（`wd_<目录名>_<hash>`）。 */
const WORKSPACE_DIR_PREFIX = 'wd_';

/** 会话目录名前缀（`session_<uuid>`）。 */
const SESSION_DIR_PREFIX = 'session_';

/** 会话目录里状态文件的相对路径。 */
const STATE_FILE = 'state.json';

/** 会话目录里日志的相对路径。 */
const LOG_FILE = path.join('logs', 'kimi-code.log');

/** Kimi 会话根目录（缺省）：`~/.kimi-code/sessions`。 */
export function defaultKimiSessionsDir(): string {
  return path.join(os.homedir(), '.kimi-code', 'sessions');
}

/**
 * 找到这次失败对应的 Kimi 会话日志。
 *
 * ============ 选会话的口径 ============
 *   1. 只看 `sessionsDir` 下名字以 `wd_` 开头的目录，再只看其中以 `session_` 开头的会话目录；
 *      会话目录总数封顶 {@link MAX_SESSION_DIRS} 个（perf）。
 *   2. 读每个会话目录的 `state.json`（最多 {@link MAX_STATE_BYTES} 字节）；
 *      读不到 / 不是 JSON / 形状不对 ⇒ **跳过这个会话**（不抛）。
 *   3. 命中条件：`path.resolve(state.cwd) === path.resolve(locator.cwd)`，
 *      **且**（给了 `locator.sessionId` ⇒ `state.id === locator.sessionId`；
 *      没给 ⇒ `state.createdAt >= locator.sinceMs - 5000`）。
 *   4. 多个命中 ⇒ 取 `updatedAt` 最大的那个；读它 `logs/kimi-code.log` 的**尾部 64 KiB**
 *      （文件小就整读）。
 *   5. 根目录不存在 / 没有任何命中 / 任何 IO 抛错 ⇒ 返回 `null`（**本函数自己不抛**）。
 */
export function findKimiSessionLog(
  sessionsDir: string,
  locator: KimiSessionLogLocator
): KimiSessionLogHit | null {
  try {
    return findKimiSessionLogUnsafe(sessionsDir, locator);
  } catch {
    return null; // 诊断是锦上添花：读不到日志不该让整轮任务失败。
  }
}

/** 真的会做 IO 的那一份（异常由 {@link findKimiSessionLog} 兜住）。 */
function findKimiSessionLogUnsafe(
  sessionsDir: string,
  locator: KimiSessionLogLocator
): KimiSessionLogHit | null {
  const targetCwd = path.resolve(locator.cwd);
  const sinceMs = locator.sinceMs - 5000;
  let best: { readonly sessionId: string; readonly dir: string; readonly updatedAt: number } | null = null;
  let scanned = 0;

  for (const workspace of listDirectories(sessionsDir)) {
    if (!workspace.startsWith(WORKSPACE_DIR_PREFIX)) continue;
    const workspacePath = path.join(sessionsDir, workspace);
    for (const session of listDirectories(workspacePath)) {
      if (!session.startsWith(SESSION_DIR_PREFIX)) continue;
      if (scanned >= MAX_SESSION_DIRS) return best === null ? null : readLogTail(best);
      scanned += 1;

      const sessionPath = path.join(workspacePath, session);
      const state = readSessionState(path.join(sessionPath, STATE_FILE));
      if (!state) continue; // 读不到 / 形状不对 ⇒ 跳过这个会话（不抛）
      if (path.resolve(state.cwd) !== targetCwd) continue;
      if (locator.sessionId !== undefined) {
        if (state.id !== locator.sessionId) continue;
      } else if (state.createdAt < sinceMs) {
        continue;
      }
      if (best === null || state.updatedAt > best.updatedAt) {
        best = { sessionId: state.id, dir: sessionPath, updatedAt: state.updatedAt };
      }
    }
  }

  return best === null ? null : readLogTail(best);
}

/** 读命中会话的日志尾部；读不到 ⇒ null。 */
function readLogTail(hit: {
  readonly sessionId: string;
  readonly dir: string;
}): KimiSessionLogHit | null {
  const logText = readFileTail(path.join(hit.dir, LOG_FILE), MAX_LOG_BYTES);
  if (logText === null) return null;
  return { sessionId: hit.sessionId, logText };
}

/** 会话状态（`state.json` 里我们关心的几个字段）。 */
interface KimiSessionState {
  /** 会话 id（原样透传）。 */
  readonly id: string;
  /** 会话的工作目录（原样；比较时才 resolve）。 */
  readonly cwd: string;
  /** 创建时刻（ms；缺省 0）。 */
  readonly createdAt: number;
  /** 最后更新时刻（ms；缺省 0）。 */
  readonly updatedAt: number;
}

/** 读并解析 `state.json`；读不到 / 不是 JSON / 形状不对 ⇒ null（**不抛**）。 */
function readSessionState(file: string): KimiSessionState | null {
  const text = readFileHead(file, MAX_STATE_BYTES);
  if (text === null) return null;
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
  const createdAt = typeof record.createdAt === 'number' ? record.createdAt : 0;
  const updatedAt = typeof record.updatedAt === 'number' ? record.updatedAt : createdAt;
  return { id, cwd, createdAt, updatedAt };
}

/** 列目录下的**子目录**名；目录不存在 / 读不动 ⇒ 空数组（**不抛**）。 */
function listDirectories(dir: string): string[] {
  try {
    return fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name);
  } catch {
    return [];
  }
}

/** 读文件**头部**最多 `maxBytes` 字节；读不到 ⇒ null（**不抛**）。 */
function readFileHead(file: string, maxBytes: number): string | null {
  let fd: number | undefined;
  try {
    fd = fs.openSync(file, 'r');
    const buffer = Buffer.alloc(maxBytes);
    const read = fs.readSync(fd, buffer, 0, maxBytes, 0);
    return buffer.subarray(0, read).toString('utf8');
  } catch {
    return null;
  } finally {
    closeQuietly(fd);
  }
}

/** 读文件**尾部**最多 `maxBytes` 字节（文件小就整读）；读不到 ⇒ null（**不抛**）。 */
function readFileTail(file: string, maxBytes: number): string | null {
  let fd: number | undefined;
  try {
    fd = fs.openSync(file, 'r');
    const size = fs.fstatSync(fd).size;
    const length = Math.min(size, maxBytes);
    const buffer = Buffer.alloc(length);
    fs.readSync(fd, buffer, 0, length, size - length);
    return buffer.toString('utf8');
  } catch {
    return null;
  } finally {
    closeQuietly(fd);
  }
}

/** 关文件句柄；关不掉也不该让诊断失败。 */
function closeQuietly(fd: number | undefined): void {
  if (fd === undefined) return;
  try {
    fs.closeSync(fd);
  } catch {
    /* 关不掉就算了（诊断是锦上添花） */
  }
}

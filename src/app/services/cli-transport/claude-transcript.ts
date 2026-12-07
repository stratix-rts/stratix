/**
 * 文件职责：**Claude Code 会话转写的读口** —— 本单（mission_1796622577507_9 B 半）唯一做文件 IO 的地方。
 *
 * ============ 为什么需要它（真实事故，2026-12-07 13:39–13:42，Claude Code 2.1.337，模型端点 = MiniMax Token Plan）============
 *   派给 CC 角色的任务 task_1796621977875_10 开工 2.5 分钟后失败，结果信封 `status=failed / failureCode=cli_error`，
 *   失败原因 = `上游限流（429）`、`kind=transient`。被当作终局证据的那一行 stdout 是 CLI 的**重试通知**：
 *     `{"type":"system","subtype":"api_retry","attempt":10,"max_retries":10,"retry_delay_ms":38057,
 *      "error_status":429,"error":"rate_limit","session_id":"…"}`
 *   它只有 `error_status:429` + `error:"rate_limit"`，**没有配额文案** ⇒ 既有的唯一分类器拿不到 2056 /
 *   「Token Plan 用量上限」⇒ 判成 transient ⇒ 熔断只冷却 60 秒 ⇒ 额度没了还会「换个任务再撞一轮」。
 *   配额原文（`已达到 Token Plan 用量上限 … (2056)`）**只写进了 Claude Code 自己的会话转写**：
 *   每次上游 429 都会往转写追加一行 `system/api_error`（事故会话连续 9 行，retryAttempt 1→9），
 *   stdout 则吐 `api_retry` 通知。⚠️ 两者的先后**不保证**：事故的第 10 次只有 stdout 通知、转写里没有第 10 行
 *   （转写的写入可能略晚于通知）⇒ 本读口取「本会话、本轮内最近一条」，不要求与当前通知的 attempt 对齐；
 *   首条通知取不到就等下一条（每条通知各诊断一次）。
 *   ⇒ 只靠 `parseLine` 这个纯解析钩子永远看不到证据 ⇒ 本读口负责把「本会话、本轮内最近一条 api_error」
 *     找出来，交给 adapters/claude.ts 的纯翻译函数（唯一入口 detectRateLimit → classifyRateLimitKind）。
 *
 * ============ 转写文件的真实布局（2026-12-07 实证）============
 *   `<配置根>/projects/<项目目录名>/<session_id>.jsonl`
 *   - 配置根：子进程环境 `CLAUDE_CONFIG_DIR` > 主进程环境 `CLAUDE_CONFIG_DIR` > `~/.claude`
 *     （见 {@link resolveClaudeConfigDir}；与 Claude Code 自己的取法同序）；
 *   - 项目目录名：Claude Code 对 cwd 做 `replace(/[^a-zA-Z0-9]/g, "-")` —— **凡不是 ASCII 字母 / 数字的字符
 *     一律换成 `-`**（`/`、`_`、`.` 都换；超过 200 字符则截到 200，再接 `-` 与 cwd 哈希的 36 进制，
 *     见 {@link claudeProjectDirName}）。
 *     实证（只看目录名与文件名、不读内容）：事故任务自己的目录是
 *     `-home-hotjp-Work-stratix-autopilot-data-task-workspaces-task-1796621977875-10-worktree`
 *     —— cwd 里 `task_1796621977875_10` 的下划线**全部变成了 `-`**；本机 183 个项目目录名里没有一个带 `_` 或 `.`。
 *   - 文件名 = 会话 id + `.jsonl`；一行一个 JSON；
 *   - `system/api_error` 行约 2KB、总在文件末尾附近（每次上游失败追加一行），形如：
 *     `{"cwd":"…","sessionId":"<uuid>","retryAttempt":1,"maxRetries":10,"retryInMs":511,"level":"error",
 *       "error":{"message":"429 {… (2056)}","status":429,"formatted":"429 已达到 Token Plan 用量上限 … (2056)",…},
 *       "type":"system","subtype":"api_error","timestamp":"2026-12-07T05:39:40.019Z","uuid":"…"}`
 *     注意会话 id 在转写里是驼峰 **`sessionId`**（stdout 上是 `session_id`）；
 *   - 转写的单行可到 600KB（tool_result 原文）⇒ **只读尾部**（{@link CLAUDE_TRANSCRIPT_TAIL_BYTES}）。
 *
 * 禁止事项：
 *   1. 在这里判定限流 —— 本文件只负责**找到并读出**最近一条 api_error；判定归 adapters/claude.ts 的纯翻译函数；
 *   2. 抛异常 —— 本文件的每个失败路径都返回 `null`（取证是**锦上添花**：读不到转写 ⇒ 照旧让 CLI 自己重试，
 *      不许把整轮任务带崩）；
 *   3. 整读 / 无界读 —— 只读尾部 {@link CLAUDE_TRANSCRIPT_TAIL_BYTES} 字节；
 *   4. 把上一轮的旧失败当本轮证据 —— 时间戳早于 `sinceMs - 5000` 的行一律不算（口径同 kimi-session-log.ts）。
 *
 * @since mission_1796622577507_9（B 半：Claude Code 通道）
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { asRecord, asString } from './transport';

/** 读尾部最多这么多字节（转写单行可到 600KB；api_error 行本身约 2KB 且总在文件末尾附近）。 */
export const CLAUDE_TRANSCRIPT_TAIL_BYTES = 256 * 1024;

/** Claude Code 配置根目录的环境变量名（子进程环境里设了就以它为准）。 */
const CONFIG_DIR_ENV = 'CLAUDE_CONFIG_DIR';

/** Claude Code 配置根目录的缺省目录名（主目录下）。 */
const DEFAULT_CONFIG_DIR_NAME = '.claude';

/** 转写所在的项目目录的父目录名（真机布局：`<配置根>/projects/<项目目录名>/`）。 */
const PROJECTS_DIR_NAME = 'projects';

/** 会话 id 形状守卫（见 {@link claudeTranscriptPath}）。 */
const SESSION_ID_PATTERN = /^[A-Za-z0-9-]{1,64}$/;

/** 项目目录名上限（Claude Code 的口径：超出即截断并追加 cwd 哈希）。 */
const PROJECT_DIR_MAX_CHARS = 200;

/** 时效容差（ms）：本轮起点再往前让 5 秒（口径同 kimi-session-log.ts）。 */
const SINCE_TOLERANCE_MS = 5000;

/** 取非空字符串（null / undefined / 空串 / 纯空白都算「没给」）；给了就**原样**返回。 */
function nonBlank(value: string | null | undefined): string | null {
  if (value === undefined || value === null) return null;
  return value.trim().length > 0 ? value : null;
}

/** 取有限数（缺失 / 非数字 / NaN / Infinity ⇒ undefined）。 */
function asFiniteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/**
 * Claude Code 配置根目录（@since mission_1796622577507_9）。
 *
 * 口径（与 Claude Code 自己的取法同序）：
 *   显式入参 > `env.CLAUDE_CONFIG_DIR`（子进程实际拿到的环境）> `process.env.CLAUDE_CONFIG_DIR`（主进程环境）
 *   > `~/.claude`。
 *   空串 / 纯空白按「没给」处理（落到下一级）；值**原样**使用 —— 不展开 `~`、不解析相对路径：
 *   Claude Code 拿这个值去拼它的 `projects/`，这里找的就必须是同一个地方。
 *
 * @param overrides.explicit 显式指定（单测注入临时目录用）。
 * @param overrides.env     子进程的 spawn 环境（不给就不看）。
 */
export function resolveClaudeConfigDir(
  overrides: { readonly explicit?: string; readonly env?: Record<string, string | undefined> } = {}
): string {
  return (
    nonBlank(overrides.explicit) ??
    nonBlank(overrides.env?.[CONFIG_DIR_ENV]) ??
    nonBlank(process.env[CONFIG_DIR_ENV]) ??
    path.join(os.homedir(), DEFAULT_CONFIG_DIR_NAME)
  );
}

/**
 * 项目目录名（@since mission_1796622577507_9）—— 与 Claude Code 2.1.337 同一式：
 *   cwd 里**凡不是 ASCII 字母 / 数字的字符**逐个换成 `-`（`/`、`_`、`.` 都换，其余字符不保留）。
 *   例：`/home/worker/work/x/worktree` ⇒ `-home-worker-work-x-worktree`；
 *       `/home/hotjp/.openclaw/workspace` ⇒ `-home-hotjp--openclaw-workspace`（真机目录名）。
 *   超过 200 字符 ⇒ 前 200 字符 + `-` + `|Java 式字符串哈希(cwd)|` 的 36 进制
 *   （程序文件里的原式：`t = (t << 5) - t + c | 0`，再 `Math.abs(…).toString(36)`）。
 *
 * why 不只换 `/`：真机目录名里下划线与点**都**被换掉了（见文件头实证）——
 *   按「只换 `/`」去拼，Stratix 的任务 worktree（路径里必有 `task_<id>_<n>`）一个都找不到，取证会静默失效。
 */
export function claudeProjectDirName(cwd: string): string {
  const sanitized = cwd.replace(/[^a-zA-Z0-9]/g, '-');
  if (sanitized.length <= PROJECT_DIR_MAX_CHARS) return sanitized;
  return `${sanitized.slice(0, PROJECT_DIR_MAX_CHARS)}-${Math.abs(javaStringHash(cwd)).toString(36)}`;
}

/** Java 式字符串哈希（`hash * 31 + codeUnit`，按 32 位有符号整数回绕）—— Claude Code 程序文件里的原式。 */
function javaStringHash(text: string): number {
  let hash = 0;
  for (let index = 0; index < text.length; index += 1) {
    hash = ((hash << 5) - hash + text.charCodeAt(index)) | 0;
  }
  return hash;
}

/**
 * 会话转写的路径（@since mission_1796622577507_9）：
 *   `<configDir>/projects/<项目目录名>/<sessionId>.jsonl`。
 *
 * 会话 id 的形状守卫：只接受 `/^[A-Za-z0-9-]{1,64}$/` —— 挡路径穿越与奇怪字符（`../etc`、`a/b`、空串、超长）；
 * 不合规 ⇒ `null`。`cwd` 为空也算定位不了（Claude Code 的 cwd 是绝对路径，项目目录名永远非空）。
 */
export function claudeTranscriptPath(configDir: string, cwd: string, sessionId: string): string | null {
  if (!SESSION_ID_PATTERN.test(sessionId)) return null;
  if (nonBlank(cwd) === null) return null;
  return path.join(configDir, PROJECTS_DIR_NAME, claudeProjectDirName(cwd), `${sessionId}.jsonl`);
}

/** 定位一次重试通知对应的转写（@since mission_1796622577507_9）。 */
export interface ClaudeApiErrorLocator {
  /** Claude Code 配置根目录（见 {@link resolveClaudeConfigDir}）。 */
  readonly configDir: string;
  /** 子进程实际工作目录；undefined ⇒ 直接 null（没法定位项目目录）。 */
  readonly cwd: string | undefined;
  /** 会话 id（stdout 重试通知上的 `session_id`）。 */
  readonly sessionId: string;
  /**
   * = 本轮拉起前一刻（ms）；时间戳早于 `sinceMs - 5000` 的 api_error 一律不算
   * （续接会话里上一轮的旧失败不许冒领，口径同 kimi）。
   */
  readonly sinceMs: number;
}

/** 读到的最近一条 `system/api_error`（@since mission_1796622577507_9）。 */
export interface ClaudeApiErrorRecord {
  /** 转写里那一行解析后的完整对象（交给 adapters/claude.ts 的 detectRateLimit 去分类）。 */
  readonly record: Record<string, unknown>;
  /** 该行的 `retryAttempt`（缺失 / 非有限数 ⇒ undefined）。 */
  readonly retryAttempt: number | undefined;
}

/**
 * 读最近一条**属于本会话、本轮内**的 `system/api_error`（@since mission_1796622577507_9）。
 *
 * ============ 口径 ============
 *   1. 路径 = {@link claudeTranscriptPath}；`cwd` 为 undefined ⇒ 直接 null。
 *   2. **只读尾部**：`openSync` → `fstatSync` 取大小 → 从 `max(0, size - 尾部长度)` 读到文件末尾；
 *      截断时丢掉第一段不完整的行。
 *   3. 从最后一行往前找：`JSON.parse` 成功、`type === 'system'`、`subtype === 'api_error'`、
 *      `sessionId === locator.sessionId`、且 `timestamp`（ISO 字符串）≥ `sinceMs - 5000` ⇒ 命中并返回；
 *      没有时间戳 / 时间戳解析不了的行不算。
 *   4. 找不到 / 读不动（ENOENT / 权限 / 是个目录）/ 解析不了 ⇒ `null`。
 *
 * ============ 禁止事项 ============
 *   - 本函数**不抛**（任何异常 ⇒ null）；**不做任何限流判定**（判定归 adapters/claude.ts）。
 *
 * why 从后往前：api_error 行总在文件末尾附近（每次上游失败追加一行），
 *   最近那条就是「这次重试通知」对应的上游原文。
 */
export function readLatestClaudeApiError(locator: ClaudeApiErrorLocator): ClaudeApiErrorRecord | null {
  try {
    return readLatestClaudeApiErrorUnsafe(locator);
  } catch {
    return null; // 取证是锦上添花：读不到转写 ⇒ 照旧让 CLI 自己重试。
  }
}

/** 真的会做 IO 的那一份（异常由 {@link readLatestClaudeApiError} 兜住）。 */
function readLatestClaudeApiErrorUnsafe(locator: ClaudeApiErrorLocator): ClaudeApiErrorRecord | null {
  // 本轮起点不是有限数 ⇒ 时效判据失效（任何比较都是 false）⇒ 不冒领，直接算取不到。
  if (!Number.isFinite(locator.sinceMs)) return null;
  const file =
    locator.cwd === undefined ? null : claudeTranscriptPath(locator.configDir, locator.cwd, locator.sessionId);
  if (file === null) return null;

  const tail = readFileTail(file, CLAUDE_TRANSCRIPT_TAIL_BYTES);
  if (tail === null) return null;

  const sinceMs = locator.sinceMs - SINCE_TOLERANCE_MS;
  const lines = tail.text.split('\n');
  if (tail.truncated) lines.shift(); // 第一段是从行中间截出来的不完整行 ⇒ 丢掉
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const found = matchApiError(lines[index], locator.sessionId, sinceMs);
    if (found !== null) return found;
  }
  return null;
}

/** 这一行是不是「本会话、本轮内」的 `system/api_error`；不是 / 解析不了 ⇒ null（不抛）。 */
function matchApiError(line: string, sessionId: string, sinceMs: number): ClaudeApiErrorRecord | null {
  // 快路径：api_error 行必含这个子串；其余行（正文 / tool_result）不必进 JSON 解析。
  if (!line.includes('"api_error"')) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return null; // 半行 / 脏行 ⇒ 跳过
  }
  const record = asRecord(parsed);
  if (record === null) return null;
  if (record.type !== 'system' || record.subtype !== 'api_error') return null;
  if (record.sessionId !== sessionId) return null;
  const timestamp = asString(record.timestamp);
  if (timestamp === null) return null; // 没有时间戳 ⇒ 无法判定是不是本轮 ⇒ 不算
  const atMs = Date.parse(timestamp);
  if (Number.isNaN(atMs) || atMs < sinceMs) return null; // 太旧（上一轮的旧失败）不算
  return { record, retryAttempt: asFiniteNumber(record.retryAttempt) };
}

/** 文件尾部（`truncated` = 文件比要读的长度长，开头是被截断的）。 */
interface FileTail {
  readonly text: string;
  readonly truncated: boolean;
}

/**
 * 读文件**尾部**最多 `maxBytes` 字节（文件更小就整读）；读不到 ⇒ null（**不抛**）。
 * 循环读到够为止：`readSync` 对普通文件偶有短读，只读一次会少半截。
 */
function readFileTail(file: string, maxBytes: number): FileTail | null {
  let fd: number | undefined;
  try {
    fd = fs.openSync(file, 'r');
    const size = fs.fstatSync(fd).size;
    const start = Math.max(0, size - maxBytes);
    const length = size - start;
    const buffer = Buffer.alloc(length);
    let read = 0;
    while (read < length) {
      const chunk = fs.readSync(fd, buffer, read, length - read, start + read);
      if (chunk <= 0) break; // 文件在 fstat 之后被截短了 ⇒ 手上这些就是全部
      read += chunk;
    }
    return { text: buffer.toString('utf8', 0, read), truncated: start > 0 };
  } catch {
    return null;
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        /* 关不掉就算了（取证是锦上添花） */
      }
    }
  }
}

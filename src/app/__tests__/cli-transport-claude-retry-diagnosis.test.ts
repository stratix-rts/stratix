/**
 * 单测：Claude Code 重试通知的**补充取证**（mission_1796622577507_9 B 半）。
 *
 * 事故链（2026-12-07 13:39–13:42，Claude Code 2.1.337，模型端点 = MiniMax Token Plan）：
 *   派给 CC 角色的任务 task_1796621977875_10 开工 2.5 分钟后失败，结果信封 `status=failed / failureCode=cli_error`，
 *   失败原因 = `上游限流（429）`、`kind=transient`。被当作终局证据的那一行 stdout 是 CLI 的**重试通知**
 *   `{"type":"system","subtype":"api_retry","attempt":10,"max_retries":10,"error_status":429,"error":"rate_limit",…}`
 *   —— 它只有 `error_status:429` + `error:"rate_limit"`，没有配额文案 ⇒ 分类只能是 transient ⇒ 熔断只冷却 60 秒
 *   ⇒ 额度没了还会「换个任务再撞一轮」。
 *   配额原文只写进了 Claude Code 自己的会话转写（每次上游 429 **先**追加一行 `system/api_error`，**再**吐 stdout 通知）
 *   ⇒ 在重试通知出现时去转写里取证：配额耗尽 ⇒ 第一个重试通知即终局；瞬态 ⇒ 照旧让 CLI 自己重试。
 *
 * 覆盖七块（对应任务合同 E.1–E.7）：
 *   1. **读口（纯函数）** —— 配置根四级优先级 / 项目目录名 / 会话 id 形状守卫；
 *   2. **读口取行** —— 本会话、本轮内最近一条 api_error（临时目录 + 脱敏夹具；只读尾部）；
 *   3. **纯翻译** —— 只有 `quota_exhausted` 才成事件（瞬态不拦重试）；`isClaudeRetryNotice` 的形状；
 *   4. **runtime 采纳** —— 只带两个钩子的最小 adapter：采纳 / transient 放过 / 永不 resolve 有界 / 识别抛错当 false；
 *   5. **真实 adapter 接线** —— `createClaudeAdapter({ claudeConfigDir })` 经 runtime 读临时目录里的转写；
 *   6. **熔断** —— 经 task-service 的既有 harness ⇒ 通道 open、`quotaFailures=1`、长窗口（不是 60 秒）；
 *   7. **既有口径不变** —— `parseLine` 对没耗尽的重试通知仍是 `[]`，对耗尽的通知仍是 `rate_limited + transient`。
 *
 * ⚠️ 证据边界：本轮**没有**真实运行 Claude Code，测试里**没有**读真实的 `~/.claude` ——
 *   转写夹具是本单给的脱敏誊本（会话 id / uuid / request_id / cwd 全是合成值，error 正文是厂商公开报错文案原样）；
 *   复现走**假进程夹具**（helpers/fake-process）+ 临时目录（`os.tmpdir()`，测试结束自行清理）。
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { resetBus } from '../../core/bus';
import { createSessionManager } from '../../core/session';
import { createStore } from '../../core/store';
import { createTaskManager } from '../../core/task';
import type { CharacterTask, CharacterView, DetectedAgent } from '../../core/types';
import {
  claudeRetryNoticeToRateLimitEvent,
  createClaudeAdapter,
  diagnoseClaudeRetry,
  isClaudeRetryNotice,
} from '../services/cli-transport/adapters/claude';
import {
  claudeProjectDirName,
  claudeTranscriptPath,
  CLAUDE_TRANSCRIPT_TAIL_BYTES,
  readLatestClaudeApiError,
  resolveClaudeConfigDir,
  type ClaudeApiErrorLocator,
  type ClaudeApiErrorRecord,
} from '../services/cli-transport/claude-transcript';
import { RATE_LIMIT_QUOTA_DEFAULT_COOLDOWN_MS } from '../services/cli-transport/rate-limit-breaker';
import { createCliTransport } from '../services/cli-transport/runtime';
import type {
  CliAdapter,
  CliOutputMode,
  CliRetryContext,
  SpawnOptions,
  TransportEvent,
} from '../services/cli-transport/transport';
import { createTaskService } from '../services/task-service';

import { collect, createFakeProcessFactory } from './helpers/fake-process';

// ============================================================================
// 夹具
// ============================================================================

/** 脱敏夹具：事故会话转写里的 4 行（api-request → api_error#1 → api-request → api_error#2）。 */
const FIXTURE_PATH = path.join(
  __dirname,
  '../services/cli-transport/adapters/__fixtures__/mission-1796622577507-9/claude-code-2.1.337-token-plan-exhausted.jsonl'
);
/** 夹具的行（空行不算）。 */
const FIXTURE_LINES = fs.readFileSync(FIXTURE_PATH, 'utf8').split('\n').filter((line) => line.trim().length > 0);
/** 夹具里的两条 `system/api_error`（第 2、4 行；retryAttempt 1 与 2）。 */
const API_ERROR_1 = FIXTURE_LINES[1] as string;
const API_ERROR_2 = FIXTURE_LINES[3] as string;

/** 夹具的会话 id（转写里叫 `sessionId`，stdout 上叫 `session_id`）。 */
const SESSION_ID = '00000000-0000-4000-8000-0000000000a1';

/** 夹具里记的工作目录（合成值）。 */
const SESSION_CWD = '/home/worker/work/stratix-data/task-workspaces/task_0000000000000_0/worktree';

/**
 * `SESSION_CWD` 在 Claude Code 里的项目目录名 —— **手写**的字面量（不经被测函数派生）：
 * Claude Code 2.1.337 把 cwd 里凡不是 ASCII 字母 / 数字的字符都换成 `-`（下划线也换）。
 */
const PROJECT_DIR = '-home-worker-work-stratix-data-task-workspaces-task-0000000000000-0-worktree';

/** 事故当时的「本轮起点」：第一条 api_error（05:39:40.019Z）前一刻。 */
const SINCE_MS = Date.parse('2026-12-07T05:39:39.500Z');

/**
 * stdout 上的重试通知（2026-12-07 07:50–07:55 真机原文的形状，字段名与顺序逐字照抄）；
 * 只把 `session_id` 换成夹具的会话 id。
 */
const API_RETRY_NOTICE =
  '{"type":"system","subtype":"api_retry","attempt":1,"max_retries":10,"retry_delay_ms":620,"error_status":429,"error":"rate_limit","session_id":"00000000-0000-4000-8000-0000000000a1"}';

/** 重试成功前的会话建立行（真机顺序：init 在最前，重试通知在它之后）。 */
const INIT_LINE = JSON.stringify({ type: 'system', subtype: 'init', session_id: SESSION_ID });

/** 重试成功后的正常收尾①：一条正文。 */
const ASSISTANT_LINE = JSON.stringify({
  type: 'assistant',
  message: { content: [{ type: 'text', text: '重试后成功' }] },
});

/** 重试成功后的正常收尾②：成功 result。 */
const RESULT_LINE = JSON.stringify({
  type: 'result',
  subtype: 'success',
  is_error: false,
  result: '重试后成功',
  session_id: SESSION_ID,
});

/** 瞬态 429 的 error 信封（对照：没有配额文案 ⇒ 不拦重试）。 */
const TRANSIENT_ERROR = { status: 429, message: 'Too Many Requests' };

// ============================================================================
// 小工具
// ============================================================================

/** 夹具某一行解析后的对象。 */
function parseLine(line: string): Record<string, unknown> {
  return JSON.parse(line) as Record<string, unknown>;
}

/** 从夹具行派生变体：只改 `patch` 里的字段（键序不变 ⇒ 只有被改的字段与原文不同）。 */
function derive(line: string, patch: Record<string, unknown>): string {
  return JSON.stringify({ ...parseLine(line), ...patch });
}

/** 从重试通知派生变体：字段名一律跟真机一致，只改 `patch`、删 `removed`。 */
function apiRetry(patch: Record<string, unknown> = {}, ...removed: string[]): string {
  const kept = Object.entries(parseLine(API_RETRY_NOTICE)).filter(([key]) => !removed.includes(key));
  return JSON.stringify({ ...Object.fromEntries(kept), ...patch });
}

/** 「本轮」的转写：夹具原文只把 `timestamp` 换成 `nowIso`（真机上转写的时间戳就是本轮的时刻）。 */
function currentRound(lines: readonly string[], nowIso: string = new Date().toISOString()): string[] {
  return lines.map((line) =>
    typeof parseLine(line).timestamp === 'string' ? derive(line, { timestamp: nowIso }) : line
  );
}

/** 把转写里的 api_error 行的 error 信封整体换掉（api-request 行原样保留）。 */
function withErrorEnvelope(lines: readonly string[], error: Record<string, unknown>): string[] {
  return lines.map((line) => (parseLine(line).subtype === 'api_error' ? derive(line, { error }) : line));
}

/** 临时配置根（测试结束自行清理）。 */
function makeConfigDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-claude-config-'));
}

/** 转写文件路径 —— **手拼**真机布局 `<root>/projects/<项目目录>/<sessionId>.jsonl`，不经被测函数。 */
function transcriptFile(configDir: string): string {
  return path.join(configDir, 'projects', PROJECT_DIR, `${SESSION_ID}.jsonl`);
}

/**
 * 「本进程 cwd」在 Claude Code 里对应的项目目录名 —— **独立算**（同一规则另写一遍，不经被测函数）。
 * 用来摆诱饵：诊断方若拿 process.cwd() 去顶替缺失的 cwd，就会在这里找到一份「像样的」转写。
 */
const PROCESS_CWD_PROJECT_DIR = process.cwd().replace(/[^a-zA-Z0-9]/g, '-');

/** 按真机布局落一份转写（每行以 `\n` 结尾）；`projectDir` 缺省 = 夹具工作目录对应的那一个。 */
function writeTranscript(configDir: string, lines: readonly string[], projectDir: string = PROJECT_DIR): string {
  const file = path.join(configDir, 'projects', projectDir, `${SESSION_ID}.jsonl`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${lines.join('\n')}\n`, 'utf8');
  return file;
}

/** 读口入参（缺省 = 本会话、事故当时那一轮）。 */
function locate(configDir: string, overrides: Partial<ClaudeApiErrorLocator> = {}): ClaudeApiErrorLocator {
  return { configDir, cwd: SESSION_CWD, sessionId: SESSION_ID, sinceMs: SINCE_MS, ...overrides };
}

/** 事件流里的 error 事件。 */
function errorsOf(events: readonly TransportEvent[]): readonly TransportEvent[] {
  return events.filter((event) => event.type === 'error');
}

/** 限流事件的 evidence（不是限流 error ⇒ undefined）。 */
function evidenceOf(event: TransportEvent | undefined): string | undefined {
  return event !== undefined && event.type === 'error' ? event.evidence : undefined;
}

/** 临时改 `process.env.CLAUDE_CONFIG_DIR` 跑一段（跑完原样恢复；undefined = 删掉）。 */
function withProcessEnv(value: string | undefined, body: () => void): void {
  const saved = process.env.CLAUDE_CONFIG_DIR;
  if (value === undefined) delete process.env.CLAUDE_CONFIG_DIR;
  else process.env.CLAUDE_CONFIG_DIR = value;
  try {
    body();
  } finally {
    if (saved === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = saved;
  }
}

/** Java 式字符串哈希的**独立**实现（BigInt 取模；交叉核对被测函数的超长分支，不复用它的位运算写法）。 */
function javaHashCode(text: string): number {
  let hash = 0n;
  for (let index = 0; index < text.length; index += 1) {
    hash = (31n * hash + BigInt(text.charCodeAt(index))) % 2n ** 32n;
  }
  return Number(hash >= 2n ** 31n ? hash - 2n ** 32n : hash);
}

/** 轮询直到条件成立（超时抛错）。 */
async function waitFor(predicate: () => boolean, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise<void>((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('等待条件超时');
}

// ============================================================================
// 0. 夹具自检
// ============================================================================

describe('夹具自检（mission_1796622577507_9 重试诊断）', () => {
  test('夹具是 4 行：api-request → api_error#1 → api-request → api_error#2；会话 id / cwd / 版本与本文件的常量一致', () => {
    expect(FIXTURE_LINES).toHaveLength(4);
    expect(FIXTURE_LINES.map((line) => [parseLine(line).type, parseLine(line).subtype ?? null])).toEqual([
      ['api-request', null],
      ['system', 'api_error'],
      ['api-request', null],
      ['system', 'api_error'],
    ]);
    for (const line of [API_ERROR_1, API_ERROR_2]) {
      expect(parseLine(line).sessionId).toBe(SESSION_ID);
      expect(parseLine(line).cwd).toBe(SESSION_CWD);
      expect(parseLine(line).version).toBe('2.1.337');
    }
    expect(parseLine(API_ERROR_1).retryAttempt).toBe(1);
    expect(parseLine(API_ERROR_2).retryAttempt).toBe(2);
  });

  test('夹具行可无损往返（JSON.parse → JSON.stringify 与原文逐字相同）⇒ 派生变体只改被改的字段', () => {
    for (const line of FIXTURE_LINES) {
      expect(JSON.stringify(parseLine(line))).toBe(line);
    }
  });
});

// ============================================================================
// 1. 读口：纯函数
// ============================================================================

describe('读口：配置根 / 项目目录名 / 路径守卫（mission_1796622577507_9）', () => {
  describe('resolveClaudeConfigDir 四级优先级', () => {
    test('① 显式入参压过一切（子进程环境与主进程环境都设了也不看）', () => {
      withProcessEnv('/tmp/from-process-env', () => {
        expect(
          resolveClaudeConfigDir({ explicit: '/tmp/explicit', env: { CLAUDE_CONFIG_DIR: '/tmp/child-env' } })
        ).toBe('/tmp/explicit');
      });
    });

    test('② 没给显式入参 ⇒ 取子进程环境里的 CLAUDE_CONFIG_DIR（主进程环境也设了也不看）', () => {
      withProcessEnv('/tmp/from-process-env', () => {
        expect(resolveClaudeConfigDir({ env: { CLAUDE_CONFIG_DIR: '/tmp/child-env' } })).toBe('/tmp/child-env');
      });
    });

    test('③ 子进程环境没有 ⇒ 取主进程环境里的 CLAUDE_CONFIG_DIR', () => {
      withProcessEnv('/tmp/from-process-env', () => {
        expect(resolveClaudeConfigDir({ env: {} })).toBe('/tmp/from-process-env');
        expect(resolveClaudeConfigDir({ env: { CLAUDE_CONFIG_DIR: undefined } })).toBe('/tmp/from-process-env');
        expect(resolveClaudeConfigDir()).toBe('/tmp/from-process-env');
      });
    });

    test('④ 都没设 ⇒ ~/.claude（只算路径字符串，不碰 ~/.claude 下的任何文件）', () => {
      // os.homedir 是不可重定义的属性（spy 不上）⇒ 直接拿它当期望值。
      withProcessEnv(undefined, () => {
        expect(resolveClaudeConfigDir({ env: {} })).toBe(path.join(os.homedir(), '.claude'));
        expect(resolveClaudeConfigDir()).toBe(path.join(os.homedir(), '.claude'));
        expect(path.basename(resolveClaudeConfigDir())).toBe('.claude');
      });
    });

    test('空串 / 纯空白按「没给」处理（落到下一级）；给了就原样用（不展开 ~、不解析相对路径）', () => {
      withProcessEnv('/tmp/from-process-env', () => {
        expect(resolveClaudeConfigDir({ explicit: '   ', env: { CLAUDE_CONFIG_DIR: '' } })).toBe(
          '/tmp/from-process-env'
        );
        expect(resolveClaudeConfigDir({ explicit: '~/claude-alt' })).toBe('~/claude-alt');
      });
    });
  });

  describe('claudeProjectDirName：与 Claude Code 2.1.337 同一式', () => {
    test('cwd 里的分隔符逐个换成 `-`：/home/worker/work/x/worktree ⇒ -home-worker-work-x-worktree', () => {
      expect(claudeProjectDirName('/home/worker/work/x/worktree')).toBe('-home-worker-work-x-worktree');
    });

    test('夹具的工作目录 ⇒ 项目目录名字面量（下划线也换成 `-`）', () => {
      expect(claudeProjectDirName(SESSION_CWD)).toBe(PROJECT_DIR);
    });

    test('真机口径（只看目录名实证）：`_` 与 `.` 都换成 `-`，不是「其余字符原样」', () => {
      // 事故任务自己的项目目录名（本机 `~/.claude/projects/` 下实证，2026-12-07）。
      expect(
        claudeProjectDirName(
          '/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796621977875_10/worktree'
        )
      ).toBe('-home-hotjp-Work-stratix-autopilot-data-task-workspaces-task-1796621977875-10-worktree');
      // `/home/hotjp/.openclaw/workspace` 的真机目录名：点也换成了 `-`。
      expect(claudeProjectDirName('/home/hotjp/.openclaw/workspace')).toBe('-home-hotjp--openclaw-workspace');
    });

    test('空格与非 ASCII 字符同样换成 `-`（按 UTF-16 码元逐个换）', () => {
      expect(claudeProjectDirName('/home/a b/项目')).toBe('-home-a-b---');
      expect(claudeProjectDirName('/x/😀')).toBe('-x---'); // 表情是 2 个 UTF-16 码元 ⇒ 2 个 `-`
    });

    test('恰好 200 字符：不截断、不接哈希', () => {
      expect(claudeProjectDirName('/'.repeat(200))).toBe('-'.repeat(200));
    });

    test('超过 200 字符 ⇒ 前 200 字符 + `-` + cwd 哈希的 36 进制（哈希用独立的 BigInt 实现交叉核对）', () => {
      // 先用公认向量校准独立实现：Java 的 "hello".hashCode() === 99162322。
      expect(javaHashCode('hello')).toBe(99162322);
      const cwd = `/${'a'.repeat(230)}`;
      const sanitized = `-${'a'.repeat(230)}`;
      const hash = Math.abs(javaHashCode(cwd)).toString(36);
      expect(claudeProjectDirName(cwd)).toBe(`${sanitized.slice(0, 200)}-${hash}`);
      expect(claudeProjectDirName(cwd)).toHaveLength(200 + 1 + hash.length);
    });
  });

  describe('claudeTranscriptPath：会话 id 形状守卫', () => {
    test('合法 id ⇒ <configDir>/projects/<项目目录>/<id>.jsonl', () => {
      expect(claudeTranscriptPath('/tmp/cfg', '/home/worker/work/x/worktree', 'abc-123')).toBe(
        '/tmp/cfg/projects/-home-worker-work-x-worktree/abc-123.jsonl'
      );
      // 64 位（含）以内都算合法。
      expect(claudeTranscriptPath('/tmp/cfg', '/w', 'a'.repeat(64))).toBe(
        `/tmp/cfg/projects/-w/${'a'.repeat(64)}.jsonl`
      );
    });

    test('路径穿越 / 带分隔符 / 空串 / 超过 64 位 ⇒ null', () => {
      for (const badId of ['../etc', 'a/b', '', 'a'.repeat(65)]) {
        expect(claudeTranscriptPath('/tmp/cfg', '/home/worker/work/x/worktree', badId)).toBeNull();
      }
    });

    test('cwd 为空也算定位不了 ⇒ null', () => {
      expect(claudeTranscriptPath('/tmp/cfg', '', 'abc')).toBeNull();
      expect(claudeTranscriptPath('/tmp/cfg', '   ', 'abc')).toBeNull();
    });
  });
});

// ============================================================================
// 2. 读口取行
// ============================================================================

describe('读口取行：本会话、本轮内最近一条 api_error（mission_1796622577507_9 重试诊断）', () => {
  test('命中最后一条 api_error（retryAttempt === 2）；record 是那一行解析后的完整对象', () => {
    const configDir = makeConfigDir();
    try {
      writeTranscript(configDir, FIXTURE_LINES);
      const hit = readLatestClaudeApiError(locate(configDir));
      expect(hit).not.toBeNull();
      expect(hit?.retryAttempt).toBe(2);
      expect(hit?.record).toEqual(parseLine(API_ERROR_2));
    } finally {
      fs.rmSync(configDir, { recursive: true, force: true });
    }
  });

  test('末尾再追加一条别的 sessionId 的 api_error ⇒ 仍取本会话那条', () => {
    const configDir = makeConfigDir();
    try {
      const foreign = derive(API_ERROR_2, {
        sessionId: '00000000-0000-4000-8000-0000000000ff',
        retryAttempt: 7,
        timestamp: '2026-12-07T05:39:41.500Z',
      });
      writeTranscript(configDir, [...FIXTURE_LINES, foreign]);
      expect(readLatestClaudeApiError(locate(configDir))?.retryAttempt).toBe(2);
    } finally {
      fs.rmSync(configDir, { recursive: true, force: true });
    }
  });

  test('把两条 api_error 的时间戳都改成早于 sinceMs - 5000 ⇒ null（上一轮的旧失败不许冒领）', () => {
    const configDir = makeConfigDir();
    try {
      const stale = '2026-12-07T05:39:20.000Z';
      writeTranscript(configDir, [
        FIXTURE_LINES[0] as string,
        derive(API_ERROR_1, { timestamp: stale }),
        FIXTURE_LINES[2] as string,
        derive(API_ERROR_2, { timestamp: stale }),
      ]);
      expect(readLatestClaudeApiError(locate(configDir))).toBeNull();
    } finally {
      fs.rmSync(configDir, { recursive: true, force: true });
    }
  });

  test('容差 5 秒：时间戳比 sinceMs 早 4 秒仍算本轮；早 6 秒就不算', () => {
    const configDir = makeConfigDir();
    try {
      const within = new Date(SINCE_MS - 4_000).toISOString();
      const beyond = new Date(SINCE_MS - 6_000).toISOString();
      writeTranscript(configDir, [derive(API_ERROR_1, { timestamp: within })]);
      expect(readLatestClaudeApiError(locate(configDir))?.retryAttempt).toBe(1);
      writeTranscript(configDir, [derive(API_ERROR_1, { timestamp: beyond })]);
      expect(readLatestClaudeApiError(locate(configDir))).toBeNull();
    } finally {
      fs.rmSync(configDir, { recursive: true, force: true });
    }
  });

  test('文件不存在 ⇒ null', () => {
    const configDir = makeConfigDir();
    try {
      expect(readLatestClaudeApiError(locate(configDir))).toBeNull();
    } finally {
      fs.rmSync(configDir, { recursive: true, force: true });
    }
  });

  test('cwd: undefined ⇒ null（转写明明在也不找；process.cwd() 对应的目录下摆一份像样的诱饵也不去认）', () => {
    const configDir = makeConfigDir();
    try {
      writeTranscript(configDir, FIXTURE_LINES);
      // 诱饵：若实现拿 process.cwd() 顶替缺失的 cwd，就会在「本进程 cwd」对应的项目目录下找到它。
      expect(PROCESS_CWD_PROJECT_DIR).not.toBe(PROJECT_DIR);
      writeTranscript(configDir, FIXTURE_LINES, PROCESS_CWD_PROJECT_DIR);
      expect(readLatestClaudeApiError(locate(configDir, { cwd: undefined }))).toBeNull();
    } finally {
      fs.rmSync(configDir, { recursive: true, force: true });
    }
  });

  test('末尾半行 JSON ⇒ 跳过不抛：取到的是它前面那条完整的', () => {
    const configDir = makeConfigDir();
    try {
      const file = transcriptFile(configDir);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const halfLine = `{"type":"system","subtype":"api_error","sessionId":"${SESSION_ID}","retryAttempt":3,"time`;
      fs.writeFileSync(file, `${FIXTURE_LINES.join('\n')}\n${halfLine}`, 'utf8');
      expect(readLatestClaudeApiError(locate(configDir))?.retryAttempt).toBe(2);

      // 只有半行 ⇒ null（半截 JSON 不编造成证据）。
      fs.writeFileSync(file, halfLine, 'utf8');
      expect(readLatestClaudeApiError(locate(configDir))).toBeNull();
    } finally {
      fs.rmSync(configDir, { recursive: true, force: true });
    }
  });

  test('文件头部塞 300KB 垃圾行后再放夹具 ⇒ 仍能取到（只读尾部也够）', () => {
    const configDir = makeConfigDir();
    try {
      const garbage = `{"type":"user","message":{"content":[{"type":"text","text":"${'x'.repeat(300 * 1024)}"}]}}`;
      const file = writeTranscript(configDir, [garbage, ...FIXTURE_LINES]);
      expect(fs.statSync(file).size).toBeGreaterThan(CLAUDE_TRANSCRIPT_TAIL_BYTES);
      expect(readLatestClaudeApiError(locate(configDir))?.retryAttempt).toBe(2);
    } finally {
      fs.rmSync(configDir, { recursive: true, force: true });
    }
  });

  test('没有时间戳 / 时间戳解析不了的 api_error 行不算；retryAttempt 不是有限数 ⇒ undefined', () => {
    const configDir = makeConfigDir();
    try {
      const withoutTimestamp = Object.fromEntries(
        Object.entries(parseLine(API_ERROR_2)).filter(([key]) => key !== 'timestamp')
      );
      writeTranscript(configDir, [FIXTURE_LINES[0] as string, JSON.stringify(withoutTimestamp)]);
      expect(readLatestClaudeApiError(locate(configDir))).toBeNull();

      writeTranscript(configDir, [derive(API_ERROR_2, { timestamp: 'yesterday' })]);
      expect(readLatestClaudeApiError(locate(configDir))).toBeNull();

      writeTranscript(configDir, [derive(API_ERROR_2, { retryAttempt: '2' })]);
      const hit = readLatestClaudeApiError(locate(configDir));
      expect(hit?.record.retryAttempt).toBe('2');
      expect(hit?.retryAttempt).toBeUndefined();
    } finally {
      fs.rmSync(configDir, { recursive: true, force: true });
    }
  });

  test('别的行里只是提到了 "api_error" 字样 ⇒ 不冒充 api_error 事件（取到的仍是真那条）', () => {
    const configDir = makeConfigDir();
    try {
      const impostor = JSON.stringify({
        type: 'user',
        message: { content: [{ type: 'text', text: '日志里出现过 "api_error" 与 "system" 字样' }] },
        timestamp: new Date(SINCE_MS).toISOString(),
      });
      writeTranscript(configDir, [...FIXTURE_LINES, impostor]);
      expect(readLatestClaudeApiError(locate(configDir))?.retryAttempt).toBe(2);
    } finally {
      fs.rmSync(configDir, { recursive: true, force: true });
    }
  });

  test('type=system 但 subtype 不是 api_error（或反过来）⇒ 不算，哪怕同会话、本轮内、还带着 "api_error" 记号', () => {
    const configDir = makeConfigDir();
    try {
      // 诱饵的 `"kind":"api_error"` 是一个**未被转义**的记号（文本里引用的 "api_error" 会被序列化成 \"…\"，过不了快路径）。
      const systemNotApiError = derive(API_ERROR_2, {
        subtype: 'stop_hook_summary',
        retryAttempt: 99,
        kind: 'api_error',
      });
      const notSystem = derive(API_ERROR_2, { type: 'assistant', retryAttempt: 98 });
      for (const decoy of [systemNotApiError, notSystem]) {
        expect(decoy.includes('"api_error"')).toBe(true); // 两条都能过快路径 —— 靠的是后面的精确判据
      }
      writeTranscript(configDir, [...FIXTURE_LINES, systemNotApiError, notSystem]);
      expect(readLatestClaudeApiError(locate(configDir))?.retryAttempt).toBe(2);

      // 只留诱饵（拿掉真的那两条）⇒ null：诱饵自己成不了证据。
      writeTranscript(configDir, [FIXTURE_LINES[0] as string, systemNotApiError, notSystem]);
      expect(readLatestClaudeApiError(locate(configDir))).toBeNull();
    } finally {
      fs.rmSync(configDir, { recursive: true, force: true });
    }
  });

  test('转写路径上是个目录 ⇒ null（不抛）', () => {
    const configDir = makeConfigDir();
    try {
      fs.mkdirSync(transcriptFile(configDir), { recursive: true });
      expect(readLatestClaudeApiError(locate(configDir))).toBeNull();
    } finally {
      fs.rmSync(configDir, { recursive: true, force: true });
    }
  });

  // root 不受权限位约束 ⇒ 那种环境下这条无法构造，跳过而不是假过。
  (process.getuid?.() === 0 ? test.skip : test)('没有读权限 ⇒ null（不抛）', () => {
    const configDir = makeConfigDir();
    try {
      const file = writeTranscript(configDir, FIXTURE_LINES);
      fs.chmodSync(file, 0o000);
      expect(readLatestClaudeApiError(locate(configDir))).toBeNull();
    } finally {
      fs.rmSync(configDir, { recursive: true, force: true });
    }
  });

  test('sinceMs 不是有限数 ⇒ null（时效判据失效时不冒领）', () => {
    const configDir = makeConfigDir();
    try {
      writeTranscript(configDir, FIXTURE_LINES);
      expect(readLatestClaudeApiError(locate(configDir, { sinceMs: Number.NaN }))).toBeNull();
    } finally {
      fs.rmSync(configDir, { recursive: true, force: true });
    }
  });
});

// ============================================================================
// 3. 纯翻译
// ============================================================================

describe('纯翻译：重试通知 + api_error ⇒ 只有配额耗尽才成事件（mission_1796622577507_9 重试诊断）', () => {
  const apiErrorOf = (line: string, retryAttempt = 1): ClaudeApiErrorRecord => ({
    record: parseLine(line),
    retryAttempt,
  });
  const notice = parseLine(API_RETRY_NOTICE);

  test('夹具的 api_error 行 ⇒ code:rate_limited、rateLimitKind:quota_exhausted、message 以「429 已达到 Token Plan 用量上限」开头、evidence 含 2056', () => {
    const event = claudeRetryNoticeToRateLimitEvent(notice, apiErrorOf(API_ERROR_2, 2));
    expect(event).not.toBeNull();
    expect(event).toMatchObject({ type: 'error', code: 'rate_limited', rateLimitKind: 'quota_exhausted' });
    expect(event?.type === 'error' ? event.message : '').toMatch(/^429 已达到 Token Plan 用量上限/);
    expect(evidenceOf(event ?? undefined)).toContain('2056');
    expect(evidenceOf(event ?? undefined)).toContain('rate_limit_error');
  });

  test('不编造恢复时刻：事件上没有 resetAt / retryAfterMs（上游没给）', () => {
    const event = claudeRetryNoticeToRateLimitEvent(notice, apiErrorOf(API_ERROR_1));
    expect(event).not.toBeNull();
    expect(Object.prototype.hasOwnProperty.call(event, 'resetAt')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(event, 'retryAfterMs')).toBe(false);
  });

  test('error 换成 {"status":429,"message":"Too Many Requests"} ⇒ null（瞬态不拦重试）', () => {
    const transient = derive(API_ERROR_2, { error: TRANSIENT_ERROR });
    expect(claudeRetryNoticeToRateLimitEvent(notice, apiErrorOf(transient))).toBeNull();
  });

  test('error 信封不是限流家族（500 / 网络断开）⇒ null', () => {
    const serverError = derive(API_ERROR_2, { error: { status: 500, message: 'Internal Server Error' } });
    const network = derive(API_ERROR_2, { error: { message: 'Connection error', isNetworkDown: true } });
    expect(claudeRetryNoticeToRateLimitEvent(notice, apiErrorOf(serverError))).toBeNull();
    expect(claudeRetryNoticeToRateLimitEvent(notice, apiErrorOf(network))).toBeNull();
  });

  test('通知与 api_error 不是同一个会话 ⇒ null', () => {
    const foreignNotice = parseLine(apiRetry({ session_id: '00000000-0000-4000-8000-0000000000ff' }));
    expect(claudeRetryNoticeToRateLimitEvent(foreignNotice, apiErrorOf(API_ERROR_2))).toBeNull();
    const noSessionNotice = parseLine(apiRetry({}, 'session_id'));
    expect(claudeRetryNoticeToRateLimitEvent(noSessionNotice, apiErrorOf(API_ERROR_2))).toBeNull();
  });

  test('isClaudeRetryNotice：重试通知 ⇒ true；assistant / result / api_error 行、非 JSON、空串 ⇒ false', () => {
    expect(isClaudeRetryNotice(API_RETRY_NOTICE)).toBe(true);
    // 前后带空白也算（runtime 给的行不带换行，但解析不依赖这一点）。
    expect(isClaudeRetryNotice(`  ${API_RETRY_NOTICE}  `)).toBe(true);
    const notNotices = [
      ASSISTANT_LINE,
      RESULT_LINE,
      INIT_LINE,
      API_ERROR_2, // 转写里的 api_error 行不是 stdout 通知
      'plain text',
      '{not json',
      '',
      '[]',
      // 子串撞车：字段值恰好是 api_retry（未被转义的记号）⇒ 过得了快路径，靠 type / subtype 判据挡住。
      '{"type":"system","subtype":"init","session_id":"api_retry"}',
      '{"type":"result","subtype":"api_retry","session_id":"00000000-0000-4000-8000-0000000000a1"}',
      '{"type":"system","subtype":"api_error","error":"api_retry"}',
    ];
    for (const notNotice of notNotices) {
      expect(isClaudeRetryNotice(notNotice)).toBe(false);
    }
    // 对照：最后三条确实过得了快路径（否则它们什么也没证明）—— 挡住它们的是 type / subtype 判据。
    for (const adversarial of notNotices.slice(-3)) {
      expect(adversarial.includes('"api_retry"')).toBe(true);
    }
  });

  test('isClaudeRetryNotice：重试耗尽（attempt 10）的通知同样是通知（取证不看重试是否耗尽）', () => {
    expect(isClaudeRetryNotice(apiRetry({ attempt: 10, retry_delay_ms: 38057 }))).toBe(true);
  });

  describe('diagnoseClaudeRetry（钩子背后的那一段）', () => {
    const context = (overrides: Partial<CliRetryContext> = {}): CliRetryContext => ({
      cwd: SESSION_CWD,
      spawnOptions: {},
      startedAt: SINCE_MS,
      ...overrides,
    });

    test('通知缺 session_id / 不是 JSON ⇒ null（不读任何文件）', async () => {
      const configDir = makeConfigDir();
      try {
        writeTranscript(configDir, FIXTURE_LINES);
        expect(await diagnoseClaudeRetry(apiRetry({}, 'session_id'), context(), configDir)).toBeNull();
        expect(await diagnoseClaudeRetry('not json', context(), configDir)).toBeNull();
      } finally {
        fs.rmSync(configDir, { recursive: true, force: true });
      }
    });

    test('cwd 为 undefined ⇒ null（转写在也不找；process.cwd() 对应目录下的诱饵也不认）', async () => {
      const configDir = makeConfigDir();
      try {
        writeTranscript(configDir, FIXTURE_LINES);
        writeTranscript(configDir, FIXTURE_LINES, PROCESS_CWD_PROJECT_DIR);
        expect(await diagnoseClaudeRetry(API_RETRY_NOTICE, context({ cwd: undefined }), configDir)).toBeNull();
      } finally {
        fs.rmSync(configDir, { recursive: true, force: true });
      }
    });

    test('配置根取子进程环境里的 CLAUDE_CONFIG_DIR（没给显式入参时）', async () => {
      const configDir = makeConfigDir();
      try {
        writeTranscript(configDir, FIXTURE_LINES);
        const event = await diagnoseClaudeRetry(
          API_RETRY_NOTICE,
          context({ spawnOptions: { env: { CLAUDE_CONFIG_DIR: configDir } } })
        );
        expect(event).toMatchObject({ type: 'error', code: 'rate_limited', rateLimitKind: 'quota_exhausted' });
      } finally {
        fs.rmSync(configDir, { recursive: true, force: true });
      }
    });

    test('转写里是瞬态文案 ⇒ null（CLI 照旧自己重试）', async () => {
      const configDir = makeConfigDir();
      try {
        writeTranscript(configDir, withErrorEnvelope(FIXTURE_LINES, TRANSIENT_ERROR));
        expect(await diagnoseClaudeRetry(API_RETRY_NOTICE, context(), configDir)).toBeNull();
      } finally {
        fs.rmSync(configDir, { recursive: true, force: true });
      }
    });
  });
});

// ============================================================================
// 4. runtime 采纳
// ============================================================================

describe('runtime：重试诊断的采纳口径（mission_1796622577507_9 重试诊断）', () => {
  const QUOTA_EVENT: TransportEvent = {
    type: 'error',
    message: '429 已达到 Token Plan 用量上限',
    code: 'rate_limited',
    rateLimitKind: 'quota_exhausted',
  };
  const TRANSIENT_EVENT: TransportEvent = {
    type: 'error',
    message: 'Too Many Requests',
    code: 'rate_limited',
    rateLimitKind: 'transient',
  };

  interface HookSet {
    readonly isRetryNotice?: CliAdapter['isRetryNotice'];
    readonly diagnoseRetry?: CliAdapter['diagnoseRetry'];
    readonly outputMode?: CliOutputMode;
  }

  interface Minimal {
    readonly adapter: CliAdapter;
    readonly parseLine: jest.Mock;
  }

  /**
   * 只带两个钩子的最小 adapter：parseLine 只把 init 行翻成 session、正文行翻成 message（其余 []），
   * 用来 spy「这一行有没有走 parseLine」。
   */
  function minimalAdapter(hooks: HookSet): Minimal {
    const parseLine = jest.fn((line: string): readonly TransportEvent[] => {
      if (line === INIT_LINE) return [{ type: 'session', sessionId: SESSION_ID }];
      return line === ASSISTANT_LINE ? [{ type: 'message', text: '重试后成功' }] : [];
    });
    const adapter: CliAdapter = {
      kind: 'claude-code',
      binary: 'claude',
      outputMode: hooks.outputMode ?? 'jsonl',
      buildArgs: () => [],
      parseLine,
      ...(hooks.isRetryNotice ? { isRetryNotice: hooks.isRetryNotice } : {}),
      ...(hooks.diagnoseRetry ? { diagnoseRetry: hooks.diagnoseRetry } : {}),
    };
    return { adapter, parseLine };
  }

  /** 最小 adapter 的「是重试通知」谓词：凡是 api_retry 行都算（与真实 adapter 的判据无关，只看子串）。 */
  const isNotice = (line: string): boolean => line.includes('"api_retry"');
  const completed = [
    { type: 'session', sessionId: SESSION_ID },
    { type: 'message', text: '重试后成功' },
    { type: 'done', exitCode: 0, text: '重试后成功', sessionId: SESSION_ID },
  ] as const;

  test('钩子返回 error{rate_limited, quota_exhausted} ⇒ 事件流以它结束、killTree 被调用、没有 done、parseLine 没被调用于该行', async () => {
    const diagnoseRetry = jest.fn(
      async (_line: string, _context: CliRetryContext): Promise<TransportEvent | null> => QUOTA_EVENT
    );
    const { adapter, parseLine } = minimalAdapter({ isRetryNotice: isNotice, diagnoseRetry });
    const fake = createFakeProcessFactory({ autoClose: false });
    const transport = createCliTransport(adapter, { factory: fake.factory });

    const pumping = collect(transport.spawn('你好', { cwd: SESSION_CWD }));
    await waitFor(() => fake.calls.length === 1);
    fake.pushStdout(INIT_LINE);
    fake.pushStdout(API_RETRY_NOTICE);
    // 诊断在途时 CLI 又吐了一行正文：采纳后这一行不许再上送。
    fake.pushStdout(ASSISTANT_LINE);

    const events = await pumping;

    // R7 起 runtime 对采纳的限流终局补挂 quota_death 链（mock 钩子只给事件正文，链由 runtime 组装）。
    expect(events).toEqual([
      { type: 'session', sessionId: SESSION_ID },
      { ...QUOTA_EVENT, deathChain: expect.any(String) },
    ]);
    expect(fake.kills).toEqual(['SIGTERM']);
    expect(parseLine).not.toHaveBeenCalledWith(API_RETRY_NOTICE);
    expect(parseLine).not.toHaveBeenCalledWith(ASSISTANT_LINE);
    // 上下文：子进程实际 cwd、prepare 之后生效的入参、拉起前一刻的时间戳。
    expect(diagnoseRetry).toHaveBeenCalledTimes(1);
    const [line, context] = diagnoseRetry.mock.calls[0] as [string, CliRetryContext];
    expect(line).toBe(API_RETRY_NOTICE);
    expect(context).toEqual({
      cwd: SESSION_CWD,
      spawnOptions: { cwd: SESSION_CWD },
      startedAt: expect.any(Number),
    });
  });

  test('钩子返回 transient ⇒ 该行照旧走 parseLine（[]），随后正文 + result ⇒ done（每条通知各诊断一次）', async () => {
    const diagnoseRetry = jest.fn(async (): Promise<TransportEvent | null> => TRANSIENT_EVENT);
    const { adapter, parseLine } = minimalAdapter({ isRetryNotice: isNotice, diagnoseRetry });
    const fake = createFakeProcessFactory({ autoClose: false });
    const transport = createCliTransport(adapter, { factory: fake.factory });

    const pumping = collect(transport.spawn('你好'));
    await waitFor(() => fake.calls.length === 1);
    fake.pushStdout(INIT_LINE);
    fake.pushStdout(API_RETRY_NOTICE);
    fake.pushStdout(apiRetry({ attempt: 2 }));
    fake.pushStdout(ASSISTANT_LINE);
    fake.pushStdout(RESULT_LINE);
    fake.close(0);

    const events = await pumping;

    expect(events).toEqual([...completed]);
    expect(fake.kills).toEqual([]);
    expect(parseLine).toHaveBeenCalledWith(API_RETRY_NOTICE);
    expect(parseLine).toHaveBeenCalledWith(apiRetry({ attempt: 2 }));
    expect(diagnoseRetry).toHaveBeenCalledTimes(2);
  });

  test('钩子返回别的形状（message / session / done / 没带 rateLimitKind 的 rate_limited）⇒ 一律不采纳', async () => {
    const notAdopted: readonly TransportEvent[] = [
      { type: 'message', text: '冒充正文' },
      { type: 'session', sessionId: '冒充会话' },
      { type: 'done', exitCode: 0, text: null, sessionId: null },
      { type: 'error', message: '没有分类的限流', code: 'rate_limited' },
      { type: 'error', message: '不是限流', code: 'cli_error' },
    ];
    for (const event of notAdopted) {
      const { adapter, parseLine } = minimalAdapter({
        isRetryNotice: isNotice,
        diagnoseRetry: async (): Promise<TransportEvent | null> => event,
      });
      const fake = createFakeProcessFactory({ autoClose: false });
      const transport = createCliTransport(adapter, { factory: fake.factory });

      const pumping = collect(transport.spawn('你好'));
      await waitFor(() => fake.calls.length === 1);
      fake.pushStdout(INIT_LINE);
      fake.pushStdout(API_RETRY_NOTICE);
      fake.pushStdout(ASSISTANT_LINE);
      fake.pushStdout(RESULT_LINE);
      fake.close(0);

      expect(await pumping).toEqual([...completed]);
      expect(fake.kills).toEqual([]);
      expect(parseLine).toHaveBeenCalledWith(API_RETRY_NOTICE);
    }
  });

  test('钩子永不 resolve ⇒ 受 failureDiagnosisTimeoutMs（注入小值）约束：恰好一行「重试诊断超时」，随后照旧走到 done', async () => {
    const lines: string[] = [];
    const { adapter } = minimalAdapter({
      isRetryNotice: isNotice,
      diagnoseRetry: () => new Promise<TransportEvent | null>(() => { /* 永不落地 */ }),
    });
    const fake = createFakeProcessFactory({ autoClose: false });
    const transport = createCliTransport(adapter, {
      factory: fake.factory,
      logger: (line) => lines.push(line),
      failureDiagnosisTimeoutMs: 20,
    });

    const pumping = collect(transport.spawn('你好'));
    await waitFor(() => fake.calls.length === 1);
    fake.pushStdout(API_RETRY_NOTICE);
    fake.pushStdout(ASSISTANT_LINE);
    fake.close(0);

    const events = await pumping;

    expect(events).toEqual([
      { type: 'message', text: '重试后成功' },
      { type: 'done', exitCode: 0, text: '重试后成功', sessionId: null },
    ]);
    expect(fake.kills).toEqual([]);
    expect(lines.filter((line) => line.includes('重试诊断超时'))).toHaveLength(1);
    // 措辞与「失败诊断」区分得开：这一轮根本没有失败诊断。
    expect(lines.filter((line) => line.includes('失败诊断'))).toEqual([]);
  });

  test('钩子正常返回 null（没找到证据）⇒ 不打「超时」日志：常态路径不许把「没证据」说成「超时」', async () => {
    const lines: string[] = [];
    const { adapter } = minimalAdapter({
      isRetryNotice: isNotice,
      diagnoseRetry: async (): Promise<TransportEvent | null> => null,
    });
    const fake = createFakeProcessFactory({ autoClose: false });
    const transport = createCliTransport(adapter, { factory: fake.factory, logger: (line) => lines.push(line) });

    const pumping = collect(transport.spawn('你好'));
    await waitFor(() => fake.calls.length === 1);
    fake.pushStdout(API_RETRY_NOTICE);
    fake.pushStdout(ASSISTANT_LINE);
    fake.close(0);

    const events = await pumping;
    expect(events[events.length - 1]).toMatchObject({ type: 'done', exitCode: 0 });
    expect(lines).toEqual([]);
  });

  test('钩子抛错 ⇒ 一行「重试诊断失败」、没有任何「超时」，该行照旧走 parseLine', async () => {
    const lines: string[] = [];
    const { adapter, parseLine } = minimalAdapter({
      isRetryNotice: isNotice,
      diagnoseRetry: async (): Promise<TransportEvent | null> => {
        throw new Error('诊断炸了');
      },
    });
    const fake = createFakeProcessFactory({ autoClose: false });
    const transport = createCliTransport(adapter, { factory: fake.factory, logger: (line) => lines.push(line) });

    const pumping = collect(transport.spawn('你好'));
    await waitFor(() => fake.calls.length === 1);
    fake.pushStdout(API_RETRY_NOTICE);
    fake.pushStdout(ASSISTANT_LINE);
    fake.close(0);

    const events = await pumping;
    expect(events[events.length - 1]).toMatchObject({ type: 'done', exitCode: 0 });
    expect(parseLine).toHaveBeenCalledWith(API_RETRY_NOTICE);
    expect(lines.filter((line) => line.includes('重试诊断失败'))).toHaveLength(1);
    expect(lines.filter((line) => line.includes('超时'))).toEqual([]);
  });

  test('isRetryNotice 抛错 ⇒ 当 false（记一行「重试通知识别失败」），钩子没被调用', async () => {
    const lines: string[] = [];
    const diagnoseRetry = jest.fn(async (): Promise<TransportEvent | null> => QUOTA_EVENT);
    const { adapter, parseLine } = minimalAdapter({
      isRetryNotice: (line): boolean => {
        if (line === API_RETRY_NOTICE) throw new Error('识别炸了');
        return false;
      },
      diagnoseRetry,
    });
    const fake = createFakeProcessFactory({ autoClose: false });
    const transport = createCliTransport(adapter, { factory: fake.factory, logger: (line) => lines.push(line) });

    const pumping = collect(transport.spawn('你好'));
    await waitFor(() => fake.calls.length === 1);
    fake.pushStdout(INIT_LINE);
    fake.pushStdout(API_RETRY_NOTICE);
    fake.pushStdout(ASSISTANT_LINE);
    fake.pushStdout(RESULT_LINE);
    fake.close(0);

    const events = await pumping;

    expect(events).toEqual([...completed]);
    expect(fake.kills).toEqual([]);
    expect(diagnoseRetry).not.toHaveBeenCalled();
    for (const line of [INIT_LINE, API_RETRY_NOTICE, ASSISTANT_LINE, RESULT_LINE]) {
      expect(parseLine).toHaveBeenCalledWith(line); // 识别抛错 ⇒ 当 false ⇒ 每一行都照旧走 parseLine
    }
    expect(lines.filter((line) => line.includes('重试通知识别失败'))).toHaveLength(1);
    expect(lines).toHaveLength(1);
  });

  test('只有 isRetryNotice、没有 diagnoseRetry ⇒ 不识别、不诊断（没有诊断钩子就不必识别）', async () => {
    const isRetryNotice = jest.fn(isNotice);
    const { adapter, parseLine } = minimalAdapter({ isRetryNotice });
    const fake = createFakeProcessFactory({ autoClose: false });
    const transport = createCliTransport(adapter, { factory: fake.factory });

    const pumping = collect(transport.spawn('你好'));
    await waitFor(() => fake.calls.length === 1);
    fake.pushStdout(API_RETRY_NOTICE);
    fake.pushStdout(ASSISTANT_LINE);
    fake.close(0);

    const events = await pumping;
    expect(events[events.length - 1]).toMatchObject({ type: 'done', exitCode: 0 });
    expect(isRetryNotice).not.toHaveBeenCalled();
    expect(parseLine).toHaveBeenCalledWith(API_RETRY_NOTICE);
  });

  test('钩子拿到的是 prepare **之后**生效的入参（prepare 补的环境变量要能被诊断方看到）', async () => {
    const preparedConfigDir = '/tmp/prepared-by-adapter';
    const diagnoseRetry = jest.fn(async (_line: string, context: CliRetryContext): Promise<TransportEvent | null> =>
      context.spawnOptions.env?.CLAUDE_CONFIG_DIR === preparedConfigDir ? QUOTA_EVENT : null
    );
    const base = minimalAdapter({ isRetryNotice: isNotice, diagnoseRetry });
    const adapter: CliAdapter = {
      ...base.adapter,
      // 与真实 claude adapter 的 prepare 同形：把 adapter 自己的环境变量并进 spawn 入参。
      async prepare(spawnOptions) {
        return { ...spawnOptions, env: { CLAUDE_CONFIG_DIR: preparedConfigDir } };
      },
    };
    const fake = createFakeProcessFactory({ autoClose: false });
    const transport = createCliTransport(adapter, { factory: fake.factory });

    const pumping = collect(transport.spawn('你好'));
    await waitFor(() => fake.calls.length === 1);
    fake.pushStdout(INIT_LINE);
    fake.pushStdout(API_RETRY_NOTICE);

    const events = await pumping;
    expect(events).toEqual([
      { type: 'session', sessionId: SESSION_ID },
      { ...QUOTA_EVENT, deathChain: expect.any(String) },
    ]);
    expect(diagnoseRetry).toHaveBeenCalledTimes(1);
  });

  test('非 jsonl 模式（text）不调用两个钩子 —— 整段收，没有逐行通知', async () => {
    const isRetryNotice = jest.fn(isNotice);
    const diagnoseRetry = jest.fn(async (): Promise<TransportEvent | null> => QUOTA_EVENT);
    const { adapter } = minimalAdapter({ outputMode: 'text', isRetryNotice, diagnoseRetry });
    const fake = createFakeProcessFactory({ autoClose: false });
    const transport = createCliTransport(adapter, { factory: fake.factory });

    const pumping = collect(transport.spawn('你好'));
    await waitFor(() => fake.calls.length === 1);
    fake.pushStdout(API_RETRY_NOTICE);
    fake.pushStdout('普通文本');
    fake.close(0);

    const events = await pumping;
    expect(events).toEqual([
      { type: 'message', text: `${API_RETRY_NOTICE}\n普通文本` },
      { type: 'done', exitCode: 0, text: `${API_RETRY_NOTICE}\n普通文本`, sessionId: null },
    ]);
    expect(isRetryNotice).not.toHaveBeenCalled();
    expect(diagnoseRetry).not.toHaveBeenCalled();
  });
});

// ============================================================================
// 5. 真实 adapter 接线
// ============================================================================

describe('真实 adapter 接线：重试通知去 Claude Code 转写取证（mission_1796622577507_9 重试诊断）', () => {
  test('配额耗尽：事件流 = init 那条 session + 一条 error{rate_limited, quota_exhausted}，killTree 被调用，没有 done', async () => {
    const configDir = makeConfigDir();
    try {
      writeTranscript(configDir, currentRound(FIXTURE_LINES));
      const fake = createFakeProcessFactory({ autoClose: false });
      const transport = createCliTransport(createClaudeAdapter({ claudeConfigDir: configDir }), { factory: fake.factory });

      const pumping = collect(transport.spawn('你好', { cwd: SESSION_CWD }));
      await waitFor(() => fake.calls.length === 1);
      fake.pushStdout(INIT_LINE);
      fake.pushStdout(API_RETRY_NOTICE);

      const events = await pumping;

      expect(events).toHaveLength(2);
      expect(events[0]).toEqual({ type: 'session', sessionId: SESSION_ID });
      expect(events[1]).toMatchObject({ type: 'error', code: 'rate_limited', rateLimitKind: 'quota_exhausted' });
      const error = errorsOf(events)[0];
      expect(error?.type === 'error' ? error.message : '').toMatch(/^429 已达到 Token Plan 用量上限/);
      expect(evidenceOf(error)).toContain('2056');
      expect(fake.kills).toEqual(['SIGTERM']);
    } finally {
      fs.rmSync(configDir, { recursive: true, force: true });
    }
  });

  test('配置根走子进程环境里的 CLAUDE_CONFIG_DIR（不传显式入参）同样取到', async () => {
    const configDir = makeConfigDir();
    try {
      writeTranscript(configDir, currentRound(FIXTURE_LINES));
      const fake = createFakeProcessFactory({ autoClose: false });
      const transport = createCliTransport(createClaudeAdapter(), { factory: fake.factory });

      const pumping = collect(transport.spawn('你好', { cwd: SESSION_CWD, env: { CLAUDE_CONFIG_DIR: configDir } }));
      await waitFor(() => fake.calls.length === 1);
      fake.pushStdout(INIT_LINE);
      fake.pushStdout(API_RETRY_NOTICE);

      const events = await pumping;
      expect(events).toHaveLength(2);
      expect(errorsOf(events)[0]).toMatchObject({ code: 'rate_limited', rateLimitKind: 'quota_exhausted' });
      expect(fake.kills).toEqual(['SIGTERM']);
    } finally {
      fs.rmSync(configDir, { recursive: true, force: true });
    }
  });

  test('瞬态文案：通知被放过，随后正文 + result ⇒ done（本可自愈的任务不许被误杀）', async () => {
    const configDir = makeConfigDir();
    try {
      writeTranscript(configDir, currentRound(withErrorEnvelope(FIXTURE_LINES, TRANSIENT_ERROR)));
      const fake = createFakeProcessFactory({ autoClose: false });
      const transport = createCliTransport(createClaudeAdapter({ claudeConfigDir: configDir }), { factory: fake.factory });

      const pumping = collect(transport.spawn('你好', { cwd: SESSION_CWD }));
      await waitFor(() => fake.calls.length === 1);
      fake.pushStdout(INIT_LINE);
      fake.pushStdout(API_RETRY_NOTICE);
      await new Promise<void>((resolve) => setTimeout(resolve, 20));
      expect(fake.kills).toEqual([]); // 通知落地这一拍没有被杀
      fake.pushStdout(ASSISTANT_LINE);
      fake.pushStdout(RESULT_LINE);
      fake.close(0);

      const events = await pumping;
      expect(events).toEqual([
        { type: 'session', sessionId: SESSION_ID },
        { type: 'message', text: '重试后成功' },
        { type: 'done', exitCode: 0, text: '重试后成功', sessionId: SESSION_ID },
      ]);
      expect(fake.kills).toEqual([]);
    } finally {
      fs.rmSync(configDir, { recursive: true, force: true });
    }
  });

  test('转写不存在 ⇒ 通知被放过 ⇒ done（取不到就什么都不做）', async () => {
    const configDir = makeConfigDir(); // 空目录：没有 projects/
    try {
      const fake = createFakeProcessFactory({ autoClose: false });
      const transport = createCliTransport(createClaudeAdapter({ claudeConfigDir: configDir }), { factory: fake.factory });

      const pumping = collect(transport.spawn('你好', { cwd: SESSION_CWD }));
      await waitFor(() => fake.calls.length === 1);
      fake.pushStdout(INIT_LINE);
      fake.pushStdout(API_RETRY_NOTICE);
      fake.pushStdout(ASSISTANT_LINE);
      fake.pushStdout(RESULT_LINE);
      fake.close(0);

      const events = await pumping;
      expect(errorsOf(events)).toEqual([]);
      expect(events[events.length - 1]).toMatchObject({ type: 'done', exitCode: 0 });
      expect(fake.kills).toEqual([]);
    } finally {
      fs.rmSync(configDir, { recursive: true, force: true });
    }
  });

  test('耗尽的重试通知（attempt 10）+ 配额转写 ⇒ 采纳 quota_exhausted（比通知自带的 transient 更准），且只有一条 error', async () => {
    const configDir = makeConfigDir();
    try {
      writeTranscript(configDir, currentRound(FIXTURE_LINES));
      const fake = createFakeProcessFactory({ autoClose: false });
      const transport = createCliTransport(createClaudeAdapter({ claudeConfigDir: configDir }), { factory: fake.factory });

      const pumping = collect(transport.spawn('你好', { cwd: SESSION_CWD }));
      await waitFor(() => fake.calls.length === 1);
      fake.pushStdout(INIT_LINE);
      fake.pushStdout(apiRetry({ attempt: 10, retry_delay_ms: 38057 }));

      const events = await pumping;
      expect(events).toHaveLength(2);
      expect(events[0]).toEqual({ type: 'session', sessionId: SESSION_ID });
      expect(errorsOf(events)).toEqual([
        expect.objectContaining({ type: 'error', code: 'rate_limited', rateLimitKind: 'quota_exhausted' }),
      ]);
      expect(fake.kills).toEqual(['SIGTERM']);
    } finally {
      fs.rmSync(configDir, { recursive: true, force: true });
    }
  });

  test('转写里只有上一轮的旧配额失败（时间戳是一分钟前）⇒ 通知被放过 ⇒ done（旧失败不许冒领）', async () => {
    const configDir = makeConfigDir();
    try {
      writeTranscript(configDir, currentRound(FIXTURE_LINES, new Date(Date.now() - 60_000).toISOString()));
      const fake = createFakeProcessFactory({ autoClose: false });
      const transport = createCliTransport(createClaudeAdapter({ claudeConfigDir: configDir }), { factory: fake.factory });

      const pumping = collect(transport.spawn('你好', { cwd: SESSION_CWD }));
      await waitFor(() => fake.calls.length === 1);
      fake.pushStdout(INIT_LINE);
      fake.pushStdout(API_RETRY_NOTICE);
      fake.pushStdout(ASSISTANT_LINE);
      fake.pushStdout(RESULT_LINE);
      fake.close(0);

      const events = await pumping;
      expect(errorsOf(events)).toEqual([]);
      expect(events[events.length - 1]).toMatchObject({ type: 'done', exitCode: 0 });
      expect(fake.kills).toEqual([]);
    } finally {
      fs.rmSync(configDir, { recursive: true, force: true });
    }
  });

  test('取不到 cwd ⇒ 不读转写：通知被放过 ⇒ done（process.cwd() 对应目录下的诱饵也不认）', async () => {
    const configDir = makeConfigDir();
    try {
      writeTranscript(configDir, currentRound(FIXTURE_LINES));
      writeTranscript(configDir, currentRound(FIXTURE_LINES), PROCESS_CWD_PROJECT_DIR);
      const fake = createFakeProcessFactory({ autoClose: false });
      const transport = createCliTransport(createClaudeAdapter({ claudeConfigDir: configDir }), { factory: fake.factory });

      const pumping = collect(transport.spawn('你好')); // 没有 cwd
      await waitFor(() => fake.calls.length === 1);
      fake.pushStdout(API_RETRY_NOTICE);
      fake.pushStdout(ASSISTANT_LINE);
      fake.pushStdout(RESULT_LINE);
      fake.close(0);

      const events = await pumping;
      expect(errorsOf(events)).toEqual([]);
      expect(events[events.length - 1]).toMatchObject({ type: 'done', exitCode: 0 });
      expect(fake.kills).toEqual([]);
    } finally {
      fs.rmSync(configDir, { recursive: true, force: true });
    }
  });
});

// ============================================================================
// 6. 熔断：task-service 接线
// ============================================================================

/** 一个 claude-code 角色。 */
const character: CharacterView = {
  id: 'ch-cc',
  name: '砌墨',
  persona: '信息优先、克制、少装饰。',
  level: 2,
  experience: 0,
  agentKind: 'claude-code',
  skinId: null,
  externalSessionId: null,
};

/** claude 的探测记录（出队守门要认它是「已安装的 agent」）。 */
const detectedClaude: DetectedAgent = {
  kind: 'claude-code',
  tier: 'T1',
  installed: true,
  status: 'installed',
  version: '2.1.337',
  path: '/usr/local/bin/claude',
};

interface RawLineHarness {
  readonly logs: string[];
  readonly events: TransportEvent[];
  readonly service: ReturnType<typeof createTaskService>;
  /** 熔断器的「现在」（固定时钟）。 */
  readonly now: number;
  assign(prompt: string): CharacterTask;
  statusOf(taskId: string): { status: string; output: string } | null;
}

/**
 * 最小 harness（照 cli-transport-rate-limit.test.ts 里 B6 的 makeRawLineHarness）：
 * **真实 transport**（runtime + 真实 claude adapter）吃假进程的 stdout 原始行，外面套 task-service 的熔断闸 ——
 * 验的是「原始行 → adapter → runtime（重试诊断）→ 熔断器」整条链。
 * cwd 由传输层的 `cwdProvider` 端口供给（= 任务 worktree），转写在 `claudeConfigDir` 下按真机布局摆好。
 */
function makeRawLineHarness(stdout: readonly string[], claudeConfigDir: string): RawLineHarness {
  resetBus();
  const store = createStore();
  store.setState((state) => ({
    ...state,
    characters: [character],
    detectedAgents: [detectedClaude],
    units: [],
  }));
  let idSeq = 0;
  const manager = createTaskManager({
    store,
    now: () => 1234,
    createId: (prefix) => `${prefix}_${++idSeq}`,
  });
  const fake = createFakeProcessFactory({ stdout, exitCode: 0 });
  const events: TransportEvent[] = [];
  const logs: string[] = [];
  const now = 5_000_000;
  const service = createTaskService({
    getState: () => store.getState(),
    createTransport: () => {
      const real = createCliTransport(createClaudeAdapter({ claudeConfigDir }), {
        factory: fake.factory,
        cwdProvider: () => SESSION_CWD,
      });
      return {
        spawn: (prompt: string, options?: SpawnOptions) => captureEvents(real.spawn(prompt, options), events),
      };
    },
    taskManager: manager,
    persistTask: () => { /* 落库不观测 */ },
    sessions: createSessionManager({
      store,
      persist: { persistSession: () => undefined, persistEvent: () => undefined },
    }),
    logger: (line) => logs.push(line),
    rateLimitBreaker: { now: () => now, baseCooldownMs: 1_000, maxCooldownMs: 8_000 },
  });
  service.start();

  return {
    logs,
    events,
    service,
    now,
    assign: (prompt) => {
      const task = manager.assignTask({ characterId: character.id, prompt });
      expect(task).not.toBeNull();
      return task as CharacterTask;
    },
    statusOf: (taskId) => {
      const found = store.getState().tasks?.find((task) => task.id === taskId);
      return found ? { status: found.status, output: found.output } : null;
    },
  };
}

/** 采集 transport 实际产出的事件（要断言「快速失败那条 error 带配额语义」必须看事件本身）。 */
async function* captureEvents(
  iterable: AsyncIterable<TransportEvent>,
  sink: TransportEvent[]
): AsyncGenerator<TransportEvent> {
  for await (const event of iterable) {
    sink.push(event);
    yield event;
  }
}

describe('task-service：配额耗尽经重试诊断收尾 ⇒ 通道 open、长窗口（mission_1796622577507_9 重试诊断）', () => {
  test('重试通知 + 配额转写 ⇒ 任务 failed、恰好一条 quota_exhausted、限流结算生效、quotaFailures=1、长窗口', async () => {
    const configDir = makeConfigDir();
    try {
      writeTranscript(configDir, currentRound(FIXTURE_LINES));
      const harness = makeRawLineHarness(
        [INIT_LINE, API_RETRY_NOTICE, ASSISTANT_LINE, RESULT_LINE],
        configDir
      );
      const task = harness.assign('跑一个');
      await waitFor(() => harness.statusOf(task.id)?.status === 'failed');

      // ① 事件层：受理 + 会话 + 恰好一条 error{rate_limited, quota_exhausted}；通知之后 CLI「本该」吐的正文与 result 都没上送。
      //   why 流首多一条 accepted（@since task_1797896411455_20 · S4）：任务面派单现在会注入 runId ⇒
      //   传输层启用 run 上下文 ⇒ 流首必出**受理**事实（受理 ≠ 完成）。受理事实不参与本用例的
      //   限流裁决（它只认那条 error{rate_limited, quota_exhausted}），断言语义逐字未动。
      //   why 其余元素用 objectContaining：事件上多出**可选**键 `runId` / `seq` / `phase`
      //   （传输层 run 上下文；键与值口径见 transport.ts 的 TransportRunContext）⇒
      //   逐字比对会把「多了可选键」误判成语义变化。事件**词表**（type / sessionId / code /
      //   rateLimitKind）逐字未动。
      expect(harness.events).toEqual([
        expect.objectContaining({ type: 'accepted', receipt: expect.objectContaining({ status: 'accepted' }) }),
        expect.objectContaining({ type: 'session', sessionId: SESSION_ID }),
        expect.objectContaining({ type: 'error', code: 'rate_limited', rateLimitKind: 'quota_exhausted' }),
      ]);
      expect(harness.events.some((event) => event.type === 'done')).toBe(false);

      // ② 观测日志：有「限流结算」，分类是 quota_exhausted。
      const settled = harness.logs.filter((line) => line.includes('限流结算'));
      expect(settled).toHaveLength(1);
      expect(settled[0]).toContain('分类=quota_exhausted');

      // ③ 熔断器：通道 open、配额计数 1、普通限流计数 0、分类 quota_exhausted。
      const snapshot = harness.service.rateLimitSnapshot();
      expect(snapshot.channels).toHaveLength(1);
      expect(snapshot.channels[0]?.key).toBe('claude-code');
      const view = snapshot.channels[0]?.view;
      expect(view).toMatchObject({ status: 'open', quotaFailures: 1, failures: 0, lastKind: 'quota_exhausted' });

      // ④ 长窗口：默认 45 分钟（配额窗口不受普通限流 1 秒基准 / 8 秒上限截断，更不是 60 秒）。
      expect(view?.cooldownUntil).toBe(harness.now + RATE_LIMIT_QUOTA_DEFAULT_COOLDOWN_MS);
      expect(RATE_LIMIT_QUOTA_DEFAULT_COOLDOWN_MS).toBeGreaterThan(60_000);
      expect(RATE_LIMIT_QUOTA_DEFAULT_COOLDOWN_MS).toBe(45 * 60 * 1000);
    } finally {
      fs.rmSync(configDir, { recursive: true, force: true });
    }
  });

  test('对照：同一份 stdout、转写里是瞬态文案 ⇒ 通知被放过、任务 completed、通道 closed、零「限流结算」', async () => {
    const configDir = makeConfigDir();
    try {
      writeTranscript(configDir, currentRound(withErrorEnvelope(FIXTURE_LINES, TRANSIENT_ERROR)));
      const harness = makeRawLineHarness(
        [INIT_LINE, API_RETRY_NOTICE, ASSISTANT_LINE, RESULT_LINE],
        configDir
      );
      const task = harness.assign('跑一个');
      await waitFor(() => harness.statusOf(task.id)?.status === 'completed');

      expect(errorsOf(harness.events)).toEqual([]);
      expect(harness.logs.filter((line) => line.includes('限流结算'))).toEqual([]);
      expect(harness.service.rateLimitSnapshot().channels[0]?.view).toMatchObject({
        status: 'closed',
        failures: 0,
        quotaFailures: 0,
      });
    } finally {
      fs.rmSync(configDir, { recursive: true, force: true });
    }
  });
});

// ============================================================================
// 7. 既有口径不变
// ============================================================================

describe('既有口径不变：parseLine 对重试通知的行为逐字不变（mission_1796622577507_9 重试诊断）', () => {
  test('createClaudeAdapter().parseLine(没耗尽的重试通知) 仍是 []；耗尽的通知（attempt 10）仍产 rate_limited + transient', () => {
    const adapter = createClaudeAdapter();
    expect(adapter.parseLine(API_RETRY_NOTICE)).toEqual([]);
    // 重试诊断是 runtime 调的钩子，parseLine 自己一行都不变：
    expect(adapter.parseLine(apiRetry({ attempt: 9 }))).toEqual([]);
    expect(adapter.parseLine(apiRetry({ attempt: 10 }))).toEqual([
      { type: 'session', sessionId: SESSION_ID },
      expect.objectContaining({ type: 'error', code: 'rate_limited', rateLimitKind: 'transient' }),
    ]);
  });

  test('adapter 挂上了两个钩子：isRetryNotice 就是导出的纯函数；diagnoseRetry 取不到转写时返回 null、不抛', async () => {
    const configDir = makeConfigDir();
    try {
      const adapter = createClaudeAdapter({ claudeConfigDir: configDir });
      expect(adapter.isRetryNotice).toBe(isClaudeRetryNotice);
      expect(adapter.diagnoseRetry).toBeDefined();
      await expect(
        adapter.diagnoseRetry?.(API_RETRY_NOTICE, { cwd: SESSION_CWD, spawnOptions: {}, startedAt: SINCE_MS })
      ).resolves.toBeNull();
    } finally {
      fs.rmSync(configDir, { recursive: true, force: true });
    }
  });
});

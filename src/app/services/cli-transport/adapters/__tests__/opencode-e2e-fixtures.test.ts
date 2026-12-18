/**
 * 守卫测试：**opencode 通道真机样例第一刀**（@since task_1797632946535_6 ·
 *   AGENT-COMPAT §9「opencode 无底账样本」）。
 *
 * 覆盖五块：
 *   1. **样例即真机**：本目录 `__fixtures__/task-1797632946535_6/` 下的每一份文件都是
 *      本机 opencode **v2.6.4** 的原始输出（采集命令与绕法见该目录 README）——
 *      版本面 / help 面 / 凭据面逐字钉死；
 *   2. **家族 A（2.6.4 真机事件面）**：把真机 `run --format json` 的输出逐行喂给
 *      `parseOpencodeLine`，钉事件形状（会话 / 错误）与**错误信封逐字段**；
 *   3. **家族 B（旧 SDK 总线 `properties.part`）仍认**：向后兼容不许回退；
 *   4. **家族判别的真机依据**：2.6.4 的 v2 事件总线信封是 `{id,created,type,location,data,durable}`
 *      —— 载荷在 `data`，**不是** `properties.part`（后者是旧 SDK 形状）——
 *      故家族 B 分支只对旧形状生效；
 *   5. **能力表对齐**：声明的 cliVersion / schema / resume 与真机 help 样例逐项相符，
 *      证据路径逐条存在。
 *
 * 诚实边界：**本轮没有一次成功的模型回合**（三条路径全被上游拒绝：401×2 + 429×1，
 *   原因见 fixture 目录 README）⇒ 2.6.4 的 `text` / `tool_use` 载荷**没有真机样例**，
 *   本文件只钉**信封层**，不假装有真机正文。
 */

import * as fs from 'fs';
import * as path from 'path';

import { OPENCODE_ADAPTER_CAPABILITY, createOpencodeAdapter, parseOpencodeLine } from '../opencode';
import { opencodeE2eFixture } from '../capability';
import type { TransportEvent } from '../../transport';

const REPO_ROOT = path.resolve(__dirname, '../../../../../..');
/** 本单的 opencode 真机样例目录（2.6.4）。 */
const E2E_DIR = path.join(__dirname, '..', '__fixtures__', 'task-1797632946535_6');
/** 既有 2.5.1 合成样例目录（家族 B 的见证；**合成**，非真机）。 */
const LEGACY_DIR = path.join(__dirname, '..', '__fixtures__', 'task-1797444860067_17');

const readFixture = (name: string, dir: string = E2E_DIR): string =>
  fs.readFileSync(path.join(dir, name), 'utf8');

/** 读样例并按行拆（去空行）。 */
const readLines = (name: string, dir: string = E2E_DIR): string[] =>
  readFixture(name, dir)
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

/** 逐行重放：把每行喂给 parse，收集全部产出。 */
const replay = (lines: readonly string[]): TransportEvent[] =>
  lines.flatMap((line) => [...parseOpencodeLine(line)]);

// ============================================================================
// 1. 样例即真机（面不改）
// ============================================================================

describe('opencode 2.6.4 真机样例（面不改）', () => {
  test('版本样例逐字是 `opencode v2.6.4`，且与能力声明的 cliVersion 一致', () => {
    expect(readFixture('opencode-2.6.4-version.txt').trim()).toBe('opencode v2.6.4');
    expect(OPENCODE_ADAPTER_CAPABILITY.cliVersion).toBe('2.6.4');
  });

  test('run --help 样例：--format json / --session / --model / --server 都在，仍无 --attach', () => {
    const help = readFixture('opencode-2.6.4-run-help.txt');
    expect(help).toContain('--format choice');
    expect(help).toContain('json');
    expect(help).toContain('--session, -s string');
    expect(help).toContain('--model, -m string');
    expect(help).toContain('--server string');
    // 历史漂移守卫（task_1797422322017_17）在 2.6.4 上依然成立：没有 --attach。
    expect(help).not.toMatch(/--attach/);
  });

  test('run --help 样例：仍无任何 JSON Schema 旗标 ⇒ schema=unsupported 站得住', () => {
    const help = readFixture('opencode-2.6.4-run-help.txt');
    expect(help).not.toContain('--output-schema');
    expect(help).not.toContain('--json-schema');
  });

  test('凭据样例：两条环境变量凭据，且**不含任何密钥值**', () => {
    const auth = readFixture('opencode-2.6.4-auth-list.txt');
    expect(auth).toContain('ANTHROPIC_API_KEY');
    expect(auth).toContain('DEEPSEEK_API_KEY');
    // 凭据**来源**可以落盘，**值**不行。
    expect(auth).not.toMatch(/sk-|Bearer\s/);
  });

  test('能力声明的每一条证据路径都在仓内真实存在（不挂死链）', () => {
    for (const item of OPENCODE_ADAPTER_CAPABILITY.evidence) {
      expect(fs.existsSync(path.join(REPO_ROOT, item))).toBe(true);
    }
  });

  test('新样例目录常量指向的路径与仓内实际目录一致', () => {
    expect(opencodeE2eFixture('opencode-2.6.4-version.txt')).toBe(
      'src/app/services/cli-transport/adapters/__fixtures__/task-1797632946535_6/opencode-2.6.4-version.txt'
    );
    expect(fs.existsSync(path.join(REPO_ROOT, opencodeE2eFixture('opencode-2.6.4-version.txt')))).toBe(
      true
    );
  });
});

// ============================================================================
// 2. 家族 A：2.6.4 真机事件面
// ============================================================================

describe('家族 A（2.6.4 真机 `run --format json` 输出）', () => {
  const DEFAULT_TURN = 'opencode-2.6.4-run-exec-turn.jsonl';
  const FREE_TURN = 'opencode-2.6.4-run-free-model-exec-turn.jsonl';

  test('默认 argv 跑出的一轮：step_start → session；error → session + error{cli_error}', () => {
    const events = replay(readLines(DEFAULT_TURN));
    expect(events).toEqual([
      { type: 'session', sessionId: 'ses_d74b5201affe9ka3erMacZqvsC' },
      { type: 'session', sessionId: 'ses_d74b5201affe9ka3erMacZqvsC' },
      {
        type: 'error',
        message:
          'Authentication Fails, Your api key: ****tX2i is invalid (request_id: b3c57af2-8f09-4975-b7b5-e8e3a51ab913)',
        code: 'cli_error',
      },
    ]);
  });

  test('step_start 行不产正文事件（载荷 type=step-start 无正文可上送）', () => {
    const [stepStart] = readLines(DEFAULT_TURN);
    const raw = JSON.parse(stepStart) as Record<string, unknown>;
    expect(raw.type).toBe('step_start');
    expect((raw.part as Record<string, unknown>).type).toBe('step-start');
    expect(replay([stepStart]).every((event) => event.type === 'session')).toBe(true);
  });

  test('429 限流帧归一为 error{rate_limited}：分类与上游等待时长都取到（不只剩一句人话）', () => {
    const events = replay(readLines(FREE_TURN));
    const error = events.find((event) => event.type === 'error');
    expect(error).toMatchObject({
      type: 'error',
      code: 'rate_limited',
      // 「Free usage limit reached」命中既有配额文本判据 ⇒ 配额耗尽（长窗口）。
      rateLimitKind: 'quota_exhausted',
      // 上游明确给的等待时长（毫秒）—— 真机帧里就是 3668000。
      retryAfterMs: 3668000,
      message:
        'Free usage limit reached. Connect a provider or subscribe to OpenCode Go to keep going, or switch models.',
    });
    // 上游原始信封进 evidence（可审计：事后分得出「限流」还是「鉴权失败」）。
    expect((error as { evidence?: string }).evidence).toContain('provider.free-limit');
    expect((error as { evidence?: string }).evidence).toContain('429');
  });

  test('错误信封逐字段（401 帧）：type/message/status/response.body 的真机形状', () => {
    const raw = JSON.parse(readLines(DEFAULT_TURN)[1]) as Record<string, unknown>;
    expect(raw.type).toBe('error');
    // 2.6.4 的 timestamp 是 **epoch 毫秒数字**（2.5.x 时代的样例是 ISO 字符串）。
    expect(typeof raw.timestamp).toBe('number');
    expect(String(raw.sessionID)).toMatch(/^ses_/);

    const error = raw.error as Record<string, unknown>;
    expect(error.type).toBe('provider.auth');
    expect(error.status).toBe(401);
    expect(typeof error.message).toBe('string');
    expect((error.response as Record<string, unknown>).body).toContain('authentication_error');
    // 401 帧没有 retryAfterMs（不是限流）。
    expect(error.retryAfterMs).toBeUndefined();
  });

  test('错误信封逐字段（429 帧）：status=429 + retryAfterMs + response.body', () => {
    const raw = JSON.parse(readLines(FREE_TURN)[1]) as Record<string, unknown>;
    const error = raw.error as Record<string, unknown>;
    expect(error.type).toBe('provider.free-limit');
    expect(error.status).toBe(429);
    expect(error.retryAfterMs).toBe(3668000);
    expect((error.response as Record<string, unknown>).body).toContain('FreeUsageLimitError');
  });

  test('401 帧仍落 cli_error（鉴权失败不是限流，不许误开熔断）', () => {
    const events = replay(readLines(DEFAULT_TURN));
    const error = events.find((event) => event.type === 'error');
    expect(error).toMatchObject({ type: 'error', code: 'cli_error' });
    expect((error as { retryAfterMs?: number }).retryAfterMs).toBeUndefined();
  });
});

// ============================================================================
// 3. 家族 B（旧 SDK 总线 properties.part）仍认
// ============================================================================

describe('家族 B（旧 SDK 总线 `properties.part`）向后兼容', () => {
  test('2.5.1 合成样例（properties.part 形状）仍产出 message + error{cli_error}', () => {
    const events = replay(readLines('opencode-2.5.1-run-events.jsonl', LEGACY_DIR));
    expect(events).toEqual([
      { type: 'session', sessionId: 'ses_1797444860067_opencode' },
      { type: 'message', text: 'PONG-1797444860067' },
      { type: 'session', sessionId: 'ses_1797444860067_opencode' },
      { type: 'error', message: 'upstream unavailable (sample)', code: 'cli_error' },
    ]);
  });

  test('家族 B 的载荷在 properties.part、家族 A 在顶层 part —— 两者都要能取到 part', () => {
    const legacy = JSON.parse(readLines('opencode-2.5.1-run-events.jsonl', LEGACY_DIR)[1]) as Record<
      string,
      unknown
    >;
    expect((legacy.properties as Record<string, unknown>).part).toBeDefined();
    expect(legacy.part).toBeUndefined();

    const current = JSON.parse(readLines('opencode-2.6.4-run-exec-turn.jsonl')[0]) as Record<
      string,
      unknown
    >;
    expect(current.part).toBeDefined();
    expect(current.properties).toBeUndefined();
  });
});

// ============================================================================
// 4. 家族判别的真机依据（2.6.4 v2 总线信封）
// ============================================================================

describe('2.6.4 v2 事件总线信封（家族判别的真机依据）', () => {
  test('真机 SSE 流：事件信封是 {id,created,type,location,data,durable}，载荷在 data', () => {
    const raw = readFixture('opencode-2.6.4-server-bus-events.sse.txt');
    const payloads = raw
      .split('\n')
      .filter((line) => line.startsWith('data: '))
      .map((line) => JSON.parse(line.slice('data: '.length)) as Record<string, unknown>);

    expect(payloads.length).toBeGreaterThan(0);
    const sessionCreated = payloads.find((event) => event.type === 'session.created');
    expect(sessionCreated).toBeDefined();
    expect((sessionCreated?.data as Record<string, unknown>).sessionID).toMatch(/^ses_/);
    // 关键事实：2.6.4 的总线载荷在 **data**，不是旧 SDK 的 properties.part。
    expect(raw).not.toContain('properties');
  });

  test('总线事件不是 adapter 的输入面 —— 但家族判别不靠猜：真机 `run --format json` 用顶层 part', () => {
    // 家族 A 的判别依据是「顶层 part」这一条实测事实（见上一组），
    // 与总线信封解耦：adapter 只吃 `run --format json` 的 stdout。
    const turnLines = readLines('opencode-2.6.4-run-exec-turn.jsonl');
    expect(turnLines.every((line) => JSON.parse(line).type !== 'message.part.updated')).toBe(true);
  });
});

// ============================================================================
// 5. buildArgs 与真机 CLI 面一致
// ============================================================================

describe('buildArgs 与 2.6.4 真机 CLI 面一致', () => {
  const adapter = createOpencodeAdapter({ probeServe: async () => ({ ok: false, url: null }) });

  test('缺省 argv 逐字等于采集真机样例时用的命令形态', () => {
    expect(adapter.buildArgs('你好')).toEqual(['run', '--format', 'json', '你好']);
  });

  test('模型 / 会话旗标与真机 help 面同名（--model / --session）', () => {
    const args = adapter.buildArgs('你好', { model: 'opencode/deepseek-v4.1-flash-free' });
    expect(args[args.indexOf('--model') + 1]).toBe('opencode/deepseek-v4.1-flash-free');
    const resumed = adapter.buildArgs('你好', { sessionId: 'ses_x' });
    expect(resumed[resumed.indexOf('--session') + 1]).toBe('ses_x');
  });

  test('attach 走 --server <url>，永不回漂到 --attach', () => {
    const args = adapter.buildArgs('你好', { attachUrl: 'http://127.0.0.1:49374' });
    expect(args[args.indexOf('--server') + 1]).toBe('http://127.0.0.1:49374');
    expect(args).not.toContain('--attach');
  });
});

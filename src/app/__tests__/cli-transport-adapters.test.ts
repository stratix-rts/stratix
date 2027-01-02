/**
 * 单测：五家 CLI adapter（app/services/cli-transport/adapters/*，@since v3.8 / task_023）。
 *
 * 覆盖：
 *   1. 拼参数 —— 各家 headless 命令形态；**会话 id 原样透传**（不进 AgentProfile 前不改写）；
 *   2. 解析 —— 喂样例 JSONL / JSON / 纯文本，断言事件序列（各家私有格式 → 公共事件词汇表）；
 *   3. opencode 的 serve 探测 —— 探测到就 --attach，探测失败就降级（不带 --attach，且**不算错误**）。
 */

import * as fs from 'fs';
import * as path from 'path';

import {
  createAiderAdapter,
  createTransportFor,
  isAiderAuthFailure,
  parseAiderOutput,
  AIDER_HEADLESS_FLAGS,
  type AiderAdapterOptions,
} from '../services/cli-transport';

import { collect, createFakeProcessFactory } from './helpers/fake-process';
import type { ProcessFactory } from '../services/cli-transport/transport';

import {
  createClaudeAdapter,
  createCodexAdapter,
  createKimiAdapter,
  createMinimaxAdapter,
  createOpenclawAdapter,
  createOpencodeAdapter,
  minimaxVersionArgv,
  parseClaudeLine,
  parseCodexLine,
  parseKimiOutput,
  parseKimiStderrLine,
  parseKimiStreamJsonLine,
  parseMinimaxLine,
  parseMinimaxStderrLine,
  parseOpenclawOutput,
  parseOpencodeLine,
  MINIMAX_BIN_NAME,
  MINIMAX_NODE_VERSION,
  MINIMAX_PACKAGE_SPEC,
  type MinimaxPermissionPolicy,
} from '../services/cli-transport';

// ============================================================================
// 固定真实样例（task_1797536908460_23 归档；aider 0.86.2 本机实测，脱敏后原样）
// ============================================================================

/** aider 缺 key 单发采样的 stdout（litellm 认证错误）。 */
const AIDER_NOKEY_STDOUT = (() => {
  const file = path.join(
    __dirname,
    '..',
    'services',
    'cli-transport',
    'adapters',
    '__fixtures__',
    'task-1797536908460_23',
    'aider-0.86.2-message-nokey-stdout.txt'
  );
  return fs.readFileSync(file, 'utf-8').trim();
})();

// ============================================================================
// 固定真实样例（task_217_01 归档；脱敏后的原样输出）
// ============================================================================

const FIXTURES_DIR = path.join(
  __dirname,
  '..',
  'services',
  'cli-transport',
  'adapters',
  '__fixtures__',
  'task-217-01'
);

const readFixture = (name: string): string => fs.readFileSync(path.join(FIXTURES_DIR, name), 'utf-8');
const fixtureLines = (name: string): readonly string[] =>
  readFixture(name)
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

/** Kimi 2.9.0 stream-json 固定样例（task_217_01 K2 真实输出）。 */
const KIMI_STREAM_LINES = fixtureLines('kimi-stream-json-2.9.0.jsonl');
/** Kimi 2.9.0 text 模式 stderr 收尾行（task_217_01 K1 真实输出）。 */
const KIMI_TEXT_STDERR = fixtureLines('kimi-text-stderr-2.9.0.txt');
/** Claude 2.1.337 headless result 信封（task_217_01 G1 真实输出，单行 JSON）。 */
const CLAUDE_RESULT_LINE = readFixture('claude-result-json-2.1.337-glm-5.3-flash.json').trim();
/** mcode 缺登录态的 stderr（task_217_01 MCODE5 真实输出）。 */
const MCODE_NOCREDENTIALS = fixtureLines('mcode-exec-nocredentials-0.8.3.txt');

// ============================================================================
// 1. 拼参数
// ============================================================================

describe('adapter.buildArgs：headless 命令形态', () => {
  test('claude：-p + stream-json + 权限模式', () => {
    const args = createClaudeAdapter().buildArgs('回复 pong');
    expect(args).toEqual([
      '-p',
      '回复 pong',
      '--output-format',
      'stream-json',
      '--verbose',
      '--permission-mode',
      'bypassPermissions',
    ]);
  });

  test('claude：会话 id 原样透传给 --resume', () => {
    const args = createClaudeAdapter().buildArgs('继续', { sessionId: 'sess-abc' });
    expect(args).toContain('--resume');
    expect(args[args.indexOf('--resume') + 1]).toBe('sess-abc');
  });

  test('codex：exec --json；带会话时走 exec resume <id>', () => {
    expect(createCodexAdapter().buildArgs('回复 pong')).toEqual(['exec', '--json', '回复 pong']);
    const resumed = createCodexAdapter().buildArgs('继续', { sessionId: 'th-1' });
    expect(resumed).toEqual(['exec', '--json', 'resume', 'th-1', '继续']);
  });

  test('opencode：run --format json；带会话时 --session', () => {
    const args = createOpencodeAdapter({ probeServe: async () => ({ ok: false, url: null }) }).buildArgs(
      '回复 pong'
    );
    expect(args).toEqual(['run', '--format', 'json', '回复 pong']);
    const resumed = createOpencodeAdapter({
      probeServe: async () => ({ ok: false, url: null }),
    }).buildArgs('继续', { sessionId: 'ses-1' });
    expect(resumed).toEqual(['run', '--format', 'json', '--session', 'ses-1', '继续']);
  });

  test('kimi：新会话走真实 2.9.0 stream-json，忽略旧 yolo/workDir 配置', () => {
    const args = createKimiAdapter({ yolo: true, workDir: '/ignored' }).buildArgs('回复 pong');
    // task_217_02_02：普通 worker 缺省即 `--output-format stream-json`（不再是整段纯文本）。
    expect(args).toEqual(['--output-format', 'stream-json', '--prompt', '回复 pong']);
    // --yolo 与 --prompt 互斥（2.x 实测）：adapter 任何档位都不传 --yolo。
    expect(args).not.toContain('--yolo');
  });

  test('kimi：恢复会话时 --session 原样透传（stream-json 档位）', () => {
    const resumed = createKimiAdapter().buildArgs('继续', { sessionId: 'session_k-1' });
    expect(resumed).toEqual([
      '--session',
      'session_k-1',
      '--output-format',
      'stream-json',
      '--prompt',
      '继续',
    ]);
  });

  test('kimi：显式 text 兼容面仍可用（streamJson=false → 不带 --output-format）', () => {
    const args = createKimiAdapter({ streamJson: false }).buildArgs('回复 pong');
    expect(args).toEqual(['--prompt', '回复 pong']);
    expect(createKimiAdapter({ streamJson: false }).outputMode).toBe('text');
    // 缺省档位是 jsonl（普通 worker 已升级）。
    expect(createKimiAdapter().outputMode).toBe('jsonl');
  });

  test('openclaw：agent --message --json；带会话时 --session-id', () => {
    expect(createOpenclawAdapter().buildArgs('回复 pong')).toEqual([
      'agent',
      '--message',
      '回复 pong',
      '--json',
    ]);
    const resumed = createOpenclawAdapter().buildArgs('继续', { sessionId: 'oc-1' });
    expect(resumed).toEqual(['agent', '--session-id', 'oc-1', '--message', '继续', '--json']);
  });

  test('openclaw：没有会话 id 时用 --agent 选会话（CLI 要求三选一）', () => {
    const args = createOpenclawAdapter({ agentId: 'ops' }).buildArgs('回复 pong');
    expect(args).toContain('--agent');
    expect(args[args.indexOf('--agent') + 1]).toBe('ops');
  });

  test('openclaw：prepare 无 sessionId 且无 agentId → 生成 uuid 种子（首发即自选 id，task_055）', async () => {
    const adapter = createOpenclawAdapter();
    const prepared = await adapter.prepare?.({});
    expect(prepared?.sessionId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/ // uuid v4 形状
    );
    // 生成的 id 落进命令行（runtime 用 prepare 后的 options 调 buildArgs）：
    const args = adapter.buildArgs('你好', prepared ?? {});
    expect(args).toContain('--session-id');
    expect(args[args.indexOf('--session-id') + 1]).toBe(prepared?.sessionId);
    // 每次生成都是新 id（不共享、不缓存）：
    const again = await adapter.prepare?.({});
    expect(again?.sessionId).not.toBe(prepared?.sessionId);
  });

  test('openclaw：prepare 尊重调用方 —— 有 sessionId 不覆盖；有 agentId 不种 uuid（显式路由）', async () => {
    const adapter = createOpenclawAdapter();
    const prepared = await adapter.prepare?.({ sessionId: 'oc-existing' });
    expect(prepared?.sessionId).toBe('oc-existing');

    const routed = createOpenclawAdapter({ agentId: 'ops' });
    const preparedRouted = await routed.prepare?.({});
    expect(preparedRouted?.sessionId ?? null).toBeNull(); // 不种 uuid
    const args = routed.buildArgs('你好', preparedRouted ?? {});
    expect(args).toContain('--agent');
    expect(args).not.toContain('--session-id');
  });

  test('resume 复核点回归（task_055）：三家旗标拼写与参数顺序不动', () => {
    // claude：--resume <id>（2026-10-25 真机两轮验证：同 session id 命中 + 暗号记忆保留）
    const claude = createClaudeAdapter().buildArgs('继续', { sessionId: 's-uuid' });
    expect(claude.slice(0, 2)).toEqual(['-p', '继续']);
    expect(claude[claude.indexOf('--resume') + 1]).toBe('s-uuid');
    // codex：exec --json resume <id> <prompt>（本机未装 codex，拼写与 --help 文档一致，不臆改）
    expect(createCodexAdapter().buildArgs('继续', { sessionId: 'th-1' })).toEqual([
      'exec', '--json', 'resume', 'th-1', '继续',
    ]);
    // opencode：run --format json --session <id> <prompt>（-s, --session 与 --help 一致）
    expect(
      createOpencodeAdapter({ probeServe: async () => ({ ok: false, url: null }) }).buildArgs('继续', {
        sessionId: 'ses-1',
      })
    ).toEqual(['run', '--format', 'json', '--session', 'ses-1', '继续']);
  });
});

// ============================================================================
// 2. 解析：样例输出 → 公共事件
// ============================================================================

describe('adapter.parse：各家格式 → 公共事件词汇表', () => {
  test('claude：assistant 的 text / tool_use 分别落成 message / tool_use', () => {
    const events = parseClaudeLine(
      JSON.stringify({
        type: 'assistant',
        message: {
          content: [
            { type: 'text', text: '好的' },
            { type: 'tool_use', id: 't1', name: 'Read', input: { file: 'a.ts' } },
          ],
        },
      })
    );
    expect(events.map((event) => event.type)).toEqual(['message', 'tool_use']);
    expect(events[0]).toEqual({ type: 'message', text: '好的' });
    expect(events[1]).toMatchObject({ tool: 'Read', id: 't1' });
  });

  test('claude：非 JSON 行（banner）跳过，不当错误', () => {
    expect(parseClaudeLine('Welcome to Claude Code!')).toEqual([]);
    expect(parseClaudeLine('')).toEqual([]);
  });

  test('claude：result 的 is_error 转成 error 事件', () => {
    const events = parseClaudeLine(
      JSON.stringify({ type: 'result', subtype: 'error_during_execution', is_error: true, result: '炸了' })
    );
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: 'error', code: 'cli_error', message: '炸了' });
  });

  test('codex：新旧两代格式都认（agent_message / 工具调用）', () => {
    const modern = parseCodexLine(
      JSON.stringify({ type: 'item.completed', item: { id: 'i1', type: 'agent_message', text: '完成' } })
    );
    expect(modern).toEqual([{ type: 'message', text: '完成' }]);

    const legacy = parseCodexLine(JSON.stringify({ id: '3', msg: { type: 'agent_message', message: '完成' } }));
    expect(legacy).toEqual([{ type: 'message', text: '完成' }]);
  });

  test('codex：thread.started 的 thread_id 原样透传成会话 id', () => {
    expect(parseCodexLine(JSON.stringify({ type: 'thread.started', thread_id: 'th-9' }))).toEqual([
      { type: 'session', sessionId: 'th-9' },
    ]);
  });

  test('opencode：SDK 事件总线形状（properties.part）也认', () => {
    const events = parseOpencodeLine(
      JSON.stringify({
        type: 'message.part.updated',
        properties: { part: { id: 'p1', type: 'text', text: '你好' } },
      })
    );
    expect(events).toEqual([{ type: 'message', text: '你好' }]);
  });

  test('opencode：工具事件落成 tool_use + tool_result', () => {
    const events = parseOpencodeLine(
      JSON.stringify({
        type: 'tool',
        part: {
          id: 'p1',
          type: 'tool',
          tool: 'bash',
          state: { status: 'completed', input: { command: 'ls' }, output: 'ok' },
        },
      })
    );
    expect(events.map((event) => event.type)).toEqual(['tool_use', 'tool_result']);
    expect(events[0]).toMatchObject({ tool: 'bash' });
    expect(events[1]).toMatchObject({ tool: 'bash', text: 'ok' });
  });

  test('kimi：纯文本解析不出东西时交回 runtime 的整段兜底', () => {
    expect(parseKimiOutput('pong')).toEqual([]);
    expect(parseKimiOutput(JSON.stringify({ text: 'pong' }))).toEqual([{ type: 'message', text: 'pong' }]);
  });

  test('kimi：JSON 容错 —— malformed / 半行 / 错误信封都不炸、不臆造事件（task_055）', () => {
    expect(parseKimiOutput('{"session_id":')).toEqual([]); // 半行 JSON：静默交给文本兜底
    expect(parseKimiOutput('{"result":"pong"}')).toEqual([{ type: 'message', text: 'pong' }]);
    // 错误文本（真机 401 实测形状是纯文本，不是 JSON）：整段交回文本兜底，不炸。
    expect(parseKimiOutput('Error code: 401 - {\'error\': ...}')).toEqual([]);
    expect(parseKimiOutput('')).toEqual([]);
  });

  test('kimi：stderr 兼容 session_ 前缀与裸 uuid；噪声/残行静默跳过', () => {
    expect(parseKimiStderrLine('To resume this session: kimi -r session_1303b488-0da8-4870-817e-40ed13a45143')).toEqual([
      { type: 'session', sessionId: 'session_1303b488-0da8-4870-817e-40ed13a45143' },
    ]);
    // 1.52 时代真机实测行（2026-10-25，kimi 1.48.0）：
    expect(parseKimiStderrLine('To resume this session: kimi -r 1303b488-0da8-4870-817e-40ed13a45143')).toEqual([
      { type: 'session', sessionId: '1303b488-0da8-4870-817e-40ed13a45143' },
    ]);
    // 空行（提示行自带 \n 前缀）与日志噪声：
    expect(parseKimiStderrLine('')).toEqual([]);
    expect(parseKimiStderrLine('WARNING: something verbose')).toEqual([]);
    // 残缺 id（非 uuid）：不产出事件，宁缺毋滥。
    expect(parseKimiStderrLine('To resume this session: kimi -r not-a-uuid')).toEqual([]);
  });

  test('openclaw：信封里的 payloads[].text 落成一条 message', () => {
    const events = parseOpenclawOutput(
      JSON.stringify({ payloads: [{ text: 'pong' }], meta: { sessionId: 'oc-2' } })
    );
    expect(events).toEqual([
      { type: 'session', sessionId: 'oc-2' },
      { type: 'message', text: 'pong' },
    ]);
  });

  test('openclaw：gateway 实测信封（result 包裹）也能解出文本与会话 id（task_055 实证修复）', () => {
    // 2026-10-25 真机形状（openclaw 2026.4.2，openclaw agent --session-id … --json）：
    const envelope = {
      runId: 'd35a43c0-7b1b-4f0f-ad48-d2c13accfd00',
      status: 'ok',
      summary: 'completed',
      result: {
        payloads: [{ text: '蓝鲸号', mediaUrl: null }],
        meta: {
          durationMs: 18924,
          agentMeta: { sessionId: 'stratix-task055-1792943657', provider: 'zai', model: 'glm-5.3' },
          aborted: false,
        },
      },
    };
    expect(parseOpenclawOutput(JSON.stringify(envelope))).toEqual([
      { type: 'session', sessionId: 'stratix-task055-1792943657' },
      { type: 'message', text: '蓝鲸号', model: 'glm-5.3' },
    ]);
  });

  test('openclaw：result.meta.aborted 同样落成 error（两代信封）', () => {
    const events = parseOpenclawOutput(
      JSON.stringify({ status: 'ok', result: { payloads: [], meta: { aborted: true } } })
    );
    expect(events).toEqual([{ type: 'error', message: 'openclaw 运行被中止', code: 'cli_error' }]);
  });

  test('openclaw：meta.aborted 落成 error 事件', () => {
    const events = parseOpenclawOutput(JSON.stringify({ payloads: [], meta: { aborted: true } }));
    expect(events).toEqual([{ type: 'error', message: 'openclaw 运行被中止', code: 'cli_error' }]);
  });

  // —— 上游限流归一（task_1796765158931_4）：三条真机原文 + 两条对照（分类判据的用例在
  //    cli-transport-openclaw-rate-limit.test.ts）——
  /** 终局错误信封外壳（真机形状）。 */
  const errorEnvelope = (message: string): string =>
    JSON.stringify({ ok: false, error: { type: 'cli_error', message } });

  /** 真机原文 1（归档 task_1796601285010_7；归档 reason 截到 200 字符，后半句按派单信封抄录的原文补全）。 */
  const ALL_MODELS_FAILED =
    'All models failed (4): newapi/glm-5.4: 429: {"error":{"message":"[Malformed diagnostic JSON redacted]","type":"1310"},"type":"error"} (rate_limit) | kimi/k3.1-pro: 429: {"error":{"message":"You\'ve reached your weekly (7-day) usage limit. Your quota will reset when the current 7-day window ends."}}';

  test('openclaw：真机原文 1（All models failed，kimi 周额度）⇒ rate_limited + quota_exhausted，evidence 含原文摘录', () => {
    const events = parseOpenclawOutput(errorEnvelope(ALL_MODELS_FAILED));
    expect(events).toHaveLength(1);
    const event = events[0];
    if (event?.type !== 'error') throw new Error('应当是 error 事件');
    expect(event.code).toBe('rate_limited');
    expect(event.message).toBe(ALL_MODELS_FAILED);
    expect(event.rateLimitKind).toBe('quota_exhausted'); // 类型码 1310 不认，靠文案判
    expect(event.evidence).toContain('All models failed');
    expect(event.evidence).toContain("You've reached your weekly (7-day) usage limit");
  });

  test('openclaw：真机原文 2（API Error · 已达到 Token Plan 用量上限 · 2056）⇒ rate_limited + quota_exhausted', () => {
    const message =
      'API Error: Request rejected (429) · 已达到 Token Plan 用量上限：请升级 Token Plan 套餐或购买积分补充用量。 (2056)';
    const events = parseOpenclawOutput(errorEnvelope(message));
    expect(events).toHaveLength(1);
    const event = events[0];
    if (event?.type !== 'error') throw new Error('应当是 error 事件');
    expect(event.code).toBe('rate_limited');
    expect(event.rateLimitKind).toBe('quota_exhausted');
    expect(event.evidence).toContain('Token Plan 用量上限');
    expect(event.evidence).toContain('2056');
  });

  test('openclaw：真机原文 3（new-api 5 小时额度「已达到 5 小时的使用上限」，type 1308 / 1310）⇒ rate_limited + quota_exhausted', () => {
    // 文案与类型取自归档 task_1796724887966_1，外壳按 All models failed 的真机形状拼。
    for (const type of ['1308', '1310']) {
      const message = `All models failed (1): newapi/glm-5.3-flash: 429: {"error":{"message":"[1308][已达到 5 小时的使用上限。您的限额将在 2026-12-08 19:29:16 重置。]","type":"${type}"},"type":"error"} (rate_limit)`;
      const events = parseOpenclawOutput(errorEnvelope(message));
      expect(events).toHaveLength(1);
      const event = events[0];
      if (event?.type !== 'error') throw new Error('应当是 error 事件');
      expect(event.code).toBe('rate_limited');
      expect(event.rateLimitKind).toBe('quota_exhausted');
      expect(event.evidence).toContain('已达到 5 小时的使用上限');
    }
  });

  test('openclaw：限流信封在 result.error / error.data.message 两处同样归一', () => {
    const viaResult = parseOpenclawOutput(
      JSON.stringify({ status: 'failed', result: { error: { message: 'API Error: Request rejected (429)' } } })
    );
    expect(viaResult).toEqual([
      {
        type: 'error',
        message: 'API Error: Request rejected (429)',
        code: 'rate_limited',
        rateLimitKind: 'transient',
        evidence: 'API Error: Request rejected (429)',
      },
    ]);
    const viaData = parseOpenclawOutput(
      JSON.stringify({ error: { type: 'cli_error', message: 'x', data: { message: '429: rate_limit' } } })
    );
    expect(viaData[0]).toMatchObject({
      type: 'error',
      message: '429: rate_limit',
      code: 'rate_limited',
      rateLimitKind: 'transient',
    });
  });

  test('openclaw 对照：不带 429 的错误信封 ⇒ 仍是 cli_error 且文案逐字相同', () => {
    for (const message of [
      'unknown character: ops',
      'All models failed (2): newapi/glm-5.4: 500: upstream error',
      '已达到 Token Plan 用量上限', // 没有任何 429 载体就不算限流语境（配额文案只在限流语境里才看）
    ]) {
      expect(parseOpenclawOutput(errorEnvelope(message))).toEqual([
        { type: 'error', message, code: 'cli_error' },
      ]);
    }
  });

  test('openclaw 对照：裸 429（没有任何配额文案）⇒ rate_limited 但 transient', () => {
    for (const message of ['429 Too Many Requests', '429: {"message":"slow down"}', 'rate_limit exceeded']) {
      const events = parseOpenclawOutput(errorEnvelope(message));
      expect(events).toHaveLength(1);
      const event = events[0];
      if (event?.type !== 'error') throw new Error('应当是 error 事件');
      expect(event.code).toBe('rate_limited');
      expect(event.rateLimitKind).toBe('transient');
    }
  });
});

// ============================================================================
// 3. opencode 的 serve 探测与降级
// ============================================================================

describe('opencode：serve 探测 → --attach / 降级', () => {
  test('探测到 serve：命令带实测旗标 --server <url>（复用 server 的会话库；--attach 漂移修复后口径 task_1797422322017_17，实测 2.5.1 run help 有 --server 无 --attach）', async () => {
    const adapter = createOpencodeAdapter({
      probeServe: async () => ({ ok: true, url: 'http://127.0.0.1:4096' }),
    });
    const prepared = await adapter.prepare?.({});
    expect(prepared?.attachUrl).toBe('http://127.0.0.1:4096');
    expect(adapter.buildArgs('你好', prepared ?? {})).toContain('--server');
    expect(adapter.buildArgs('你好', prepared ?? {})).not.toContain('--attach');
  });

  test('探测失败：降级为不带 --attach 的 run（探测失败不是错误）', async () => {
    const adapter = createOpencodeAdapter({
      probeServe: async () => ({ ok: false, url: null }),
    });
    const prepared = await adapter.prepare?.({});
    expect(prepared?.attachUrl).toBeNull();
    expect(adapter.buildArgs('你好', prepared ?? {})).not.toContain('--attach');
  });

  test('调用方显式给了 attachUrl：不再探测（尊重调用方）', async () => {
    let probed = false;
    const adapter = createOpencodeAdapter({
      probeServe: async () => {
        probed = true;
        return { ok: false, url: null };
      },
    });
    const prepared = await adapter.prepare?.({ attachUrl: 'http://explicit:1234' });
    expect(probed).toBe(false);
    expect(prepared?.attachUrl).toBe('http://explicit:1234');
  });
});

// ============================================================================
// 4. Kimi 2.9.0 stream-json 契约（task_217_02_02：普通 worker 默认执行面）
// ============================================================================

describe('kimi 2.9.0 stream-json：按真实 fixture 的形状归一', () => {
  test('固定样例三行 → message + session；system.version 与 resume_hint 不当对话文本', () => {
    const events = KIMI_STREAM_LINES.flatMap((line) => parseKimiStreamJsonLine(line));

    // system.version（meta）不产 message / session。
    expect(parseKimiStreamJsonLine(KIMI_STREAM_LINES[0] as string)).toEqual([]);
    // assistant 文本 → 一条 message（不重复上送）。
    expect(parseKimiStreamJsonLine(KIMI_STREAM_LINES[1] as string)).toEqual([
      { type: 'message', text: 'PING-217-STREAM' },
    ]);
    // resume_hint → 一条 session（id 原样透传），**且它的 content 不是对话文本**。
    expect(parseKimiStreamJsonLine(KIMI_STREAM_LINES[2] as string)).toEqual([
      { type: 'session', sessionId: 'session_93084590-e576-48ba-80aa-c19b67402ce1' },
    ]);

    expect(events.map((event) => event.type)).toEqual(['message', 'session']);
    expect(events.filter((event) => event.type === 'message')).toHaveLength(1);
  });

  test('非 JSON 行 / 未知形状静默跳过（协议演进留口）', () => {
    expect(parseKimiStreamJsonLine('Welcome to Kimi Code!')).toEqual([]);
    expect(parseKimiStreamJsonLine('')).toEqual([]);
    expect(parseKimiStreamJsonLine('{"role":"meta","type":"future.event"}')).toEqual([]);
    expect(parseKimiStreamJsonLine('{"role":"unknown","content":"不该被当对话文本"}')).toEqual([]);
  });

  test('stderr 收尾提示行的会话 id 解析保留（text 兼容面与旧版本仍靠它）', () => {
    const hint = KIMI_TEXT_STDERR[KIMI_TEXT_STDERR.length - 1] as string;
    expect(parseKimiStderrLine(hint)).toEqual([
      { type: 'session', sessionId: 'session_5b246a04-d459-4a66-b2d6-c412a060fe08' },
    ]);
  });
});

// ============================================================================
// 5. Claude 回归钉子（task_217_02_02：B 段 —— 不重写 Claude adapter，只钉住不回归）
// ============================================================================

describe('claude 2.1.337 回归：verbose 条件 + result 的 is_error 语义', () => {
  test('stream-json 必须搭配 --verbose（2.1.337 实测：无 --verbose 直接 exit 1）', () => {
    const args = createClaudeAdapter().buildArgs('回复 pong');
    expect(args).toContain('--verbose');
    expect(args[args.indexOf('--output-format') + 1]).toBe('stream-json');
    expect(args[args.indexOf('--permission-mode') + 1]).toBe('bypassPermissions');
    // 其余既有语义不动：-p / --resume / --output-format stream-json。
    expect(args.slice(0, 2)).toEqual(['-p', '回复 pong']);
    expect(createClaudeAdapter().buildArgs('继续', { sessionId: 's-1' })).toContain('--resume');
  });

  test('result 信封 fixture：is_error=false → 不产 error（也不重复上送成 message）', () => {
    const envelope = JSON.parse(CLAUDE_RESULT_LINE) as Record<string, unknown>;
    expect(envelope['is_error']).toBe(false);
    expect(envelope['subtype']).toBe('success');
    expect(parseClaudeLine(CLAUDE_RESULT_LINE)).toEqual([]);
  });

  test('result 信封同形状但 is_error=true → 明确 cli_error（消息取 result 文本）', () => {
    const failed = JSON.parse(CLAUDE_RESULT_LINE) as Record<string, unknown>;
    failed['is_error'] = true;
    failed['result'] = '炸了';
    expect(parseClaudeLine(JSON.stringify(failed))).toEqual([
      { type: 'error', message: '炸了', code: 'cli_error' },
    ]);
  });
});

// ============================================================================
// 6. MiniMax 官方 mcode：受控执行（task_217_02_02：C 段）
// ============================================================================

describe('minimax（mcode）：双 bin + node 门槛 + 受控旗标', () => {
  test('启动链：mise exec node@<ver> -- npx -y -p <pkg> mcode（双 bin 必须点名）', () => {
    const args = createMinimaxAdapter().buildArgs('回复 pong');
    expect(args.slice(0, 4)).toEqual(['exec', `node@${MINIMAX_NODE_VERSION}`, '--', 'npx']);
    expect(args.slice(4, 8)).toEqual(['-y', '-p', MINIMAX_PACKAGE_SPEC, MINIMAX_BIN_NAME]);
    // 双 bin 的反面：裸 `npx @minimax-ai/code` 会 "could not determine executable"（MCODE0 实测）。
    expect(args).not.toContain('@minimax-ai/code');
    expect(args[args.indexOf('-p') + 1]).toBe(MINIMAX_PACKAGE_SPEC);
    // binary = 启动器（mise）；node 版本可配置。
    expect(createMinimaxAdapter().binary).toBe('mise');
    expect(createMinimaxAdapter({ nodeVersion: '24.0.0' }).buildArgs('x')[1]).toBe('node@24.0.0');
    // 不用 mise 时退回裸 npx（调用方自担 engines 风险）。
    expect(createMinimaxAdapter({ nodeVersion: '' }).binary).toBe('npx');
  });

  test('执行子命令：`mcode exec <prompt> --output-format stream-json`；权限缺省 smart', () => {
    const args = createMinimaxAdapter().buildArgs('回复 pong');
    const mcodeAt = args.indexOf(MINIMAX_BIN_NAME);
    expect(args[mcodeAt + 1]).toBe('exec');
    expect(args[mcodeAt + 2]).toBe('回复 pong');
    expect(args[mcodeAt + 3]).toBe('--output-format');
    expect(args[mcodeAt + 4]).toBe('stream-json');
    // 权限只认 smart|full|off，缺省 smart（不得默认 full/off）。
    expect(args[args.indexOf('--permission') + 1]).toBe('smart');
    expect(args).not.toContain('--full');
    expect(createMinimaxAdapter({ permission: 'full' }).buildArgs('x')).toContain('full');
    expect(createMinimaxAdapter({ permission: 'off' }).buildArgs('x')).toContain('off');
    expect(() => createMinimaxAdapter({ permission: 'yolo' as MinimaxPermissionPolicy })).toThrow(
      /smart \/ full \/ off/
    );
  });

  test('会话 id 原样透传（--session <id>）；可选 model / schema / timeout / max-steps', () => {
    const resumed = createMinimaxAdapter().buildArgs('继续', { sessionId: 'sess-mc-1' });
    expect(resumed[resumed.indexOf('--session') + 1]).toBe('sess-mc-1');

    const full = createMinimaxAdapter({
      model: 'minimax/MiniMax-M4',
      outputSchema: '{"type":"object"}',
      timeoutMs: 30_000,
      maxSteps: 7,
    }).buildArgs('x');
    expect(full[full.indexOf('--model') + 1]).toBe('minimax/MiniMax-M4');
    expect(full[full.indexOf('--output-schema') + 1]).toBe('{"type":"object"}');
    expect(full[full.indexOf('--timeout') + 1]).toBe('30s');
    expect(full[full.indexOf('--max-steps') + 1]).toBe('7');
  });

  test('referenceFiles 按数组顺序逐个透传为可重复 --file；缺省不加旗标', () => {
    const files = ['/data/task-artifacts/t1/a.png', '/data/textures/b.webp'] as const;
    const args = createMinimaxAdapter().buildArgs('看图评审', { referenceFiles: files });
    const occurrences = args.flatMap((arg, index) => arg === '--file' ? [args[index + 1]] : []);
    expect(occurrences).toEqual(files);
    expect(args.filter((arg) => arg === '--file')).toHaveLength(2);
    expect(createMinimaxAdapter().buildArgs('纯文本')).not.toContain('--file');
  });

  test('timeout / max-steps 只在明确给出且有限正数时加（非有限 / 非正数不加）', () => {
    const none = createMinimaxAdapter().buildArgs('x');
    expect(none).not.toContain('--timeout');
    expect(none).not.toContain('--max-steps');
    for (const bad of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      const args = createMinimaxAdapter({ timeoutMs: bad, maxSteps: bad }).buildArgs('x');
      expect(args).not.toContain('--timeout');
      expect(args).not.toContain('--max-steps');
    }
  });

  test('stdout 解析：保守归一（session / message / 工具事件 / result 错误）', () => {
    expect(parseMinimaxLine(JSON.stringify({ type: 'system', session_id: 's-1' }))).toEqual([
      { type: 'session', sessionId: 's-1' },
    ]);
    expect(parseMinimaxLine(JSON.stringify({ type: 'assistant', content: 'pong' }))).toEqual([
      { type: 'message', text: 'pong' },
    ]);
    expect(
      parseMinimaxLine(
        JSON.stringify({ type: 'tool_use', name: 'Read', input: { file: 'a.ts' }, id: 'c1' })
      )
    ).toEqual([{ type: 'tool_use', tool: 'Read', input: { file: 'a.ts' }, id: 'c1' }]);
    expect(
      parseMinimaxLine(JSON.stringify({ type: 'tool_result', tool_name: 'Read', text: 'ok', id: 'c1' }))
    ).toEqual([{ type: 'tool_result', tool: 'Read', text: 'ok', id: 'c1' }]);
    expect(
      parseMinimaxLine(JSON.stringify({ type: 'result', is_error: true, result: '炸了' }))
    ).toEqual([{ type: 'error', message: '炸了', code: 'cli_error' }]);
    // 未知形状跳过（非 JSON 行 / 认不出的 type 一律不臆造事件）。
    expect(parseMinimaxLine('mcode: booting')).toEqual([]);
    expect(parseMinimaxLine(JSON.stringify({ type: 'mystery.event', content: 'x' }))).toEqual([]);
  });

  test('缺凭据负向样例：parseStderrLine 认成明确 cli_error（带 `mcode login` 恢复路径）', () => {
    const line = MCODE_NOCREDENTIALS[0] as string;
    const events = parseMinimaxStderrLine(line);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: 'error', code: 'cli_error' });
    const message = (events[0] as { readonly message: string }).message;
    expect(message).toContain('mcode login');
    // 不产 message / session（stderr 不是对话内容）。
    expect(events.some((event) => event.type === 'message')).toBe(false);
    expect(events.some((event) => event.type === 'session')).toBe(false);
    // 噪声行不产事件。
    expect(parseMinimaxStderrLine('npm warn deprecated')).toEqual([]);
    expect(parseMinimaxStderrLine('')).toEqual([]);
  });

  test('版本探测复用同一份启动常量（detector 与 adapter 不许漂移）', () => {
    expect(minimaxVersionArgv()).toEqual([
      'exec',
      `node@${MINIMAX_NODE_VERSION}`,
      '--',
      'npx',
      '-y',
      '-p',
      MINIMAX_PACKAGE_SPEC,
      MINIMAX_BIN_NAME,
      '--version',
    ]);
  });
});

// ============================================================================
// 7. 角色级模型绑定（task_254_02）：spawn 入参的 model → 各家 CLI 的模型旗标
// ============================================================================

// ============================================================================
// 7.5. Aider generic text/edit adapter（task_1797536908460_23 · AGENT-COMPAT §8 P1-3）
// ============================================================================

describe('aider（generic text/edit）：argv 渲染与整段解析', () => {
  test('headless argv：--message + 显式安全面旗标（0.86.2 --help 实读拼写）', () => {
    const args = createAiderAdapter().buildArgs('回复 pong');
    expect(args).toEqual([
      AIDER_HEADLESS_FLAGS.message,
      '回复 pong',
      AIDER_HEADLESS_FLAGS.exit,
      AIDER_HEADLESS_FLAGS.noAutoCommits,
      AIDER_HEADLESS_FLAGS.noDirtyCommits,
      AIDER_HEADLESS_FLAGS.yesAlways,
      AIDER_HEADLESS_FLAGS.noStream,
      AIDER_HEADLESS_FLAGS.noPretty,
      AIDER_HEADLESS_FLAGS.noFancyInput,
    ]);
    // generic text 口径：不消费 session / model / schema（不抬升能力等级）。
    expect(createAiderAdapter().buildArgs('继续', { sessionId: 's-1' })).not.toContain('s-1');
    expect(createAiderAdapter().buildArgs('x', { model: 'glm-5.4' })).not.toContain('--model');
    expect(createAiderAdapter().outputMode).toBe('text');
  });

  test('prompt 是单个 argv 元素（不经 shell；注入构造上不存在）', () => {
    const hostile = 'a; b && c | d `e` $(f)';
    expect(createAiderAdapter().buildArgs(hostile)[1]).toBe(hostile);
  });

  test('缺 key 真机样例：exit 0 + stdout 认证错误 ⇒ 明确 cli_error（--message 吞退出码，adapter 自己认）', () => {
    const events = parseAiderOutput(AIDER_NOKEY_STDOUT);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: 'error', code: 'cli_error' });
    const message = (events[0] as { readonly message: string }).message;
    expect(message).toContain('litellm.AuthenticationError');
  });

  test('普通文本回答 ⇒ []（runtime text 兜底整段当一条 message；不重复上送）', () => {
    expect(parseAiderOutput('pong')).toEqual([]);
    expect(parseAiderOutput('好的，完成了。\n第二行。')).toEqual([]);
  });

  test('受控折返（JSON 能力文本）：恰一 JSON 且 text 可用 ⇒ 解出一条 message；其余形状降级 plain', () => {
    expect(parseAiderOutput('{"text":"PONG"}')).toEqual([{ type: 'message', text: 'PONG' }]);
    expect(parseAiderOutput('好的：{"text":"hi"}')).toEqual([]); // 带前后缀 ⇒ 降级
    expect(parseAiderOutput('{"text":"   "}')).toEqual([]); // 空白 text ⇒ 降级
  });

  test('接线面：工厂从 cli-transport 出口可达；env 选项并入 CliAdapterOptions 并集', () => {
    const options: AiderAdapterOptions = { env: { OPENAI_API_KEY: 'placeholder' } };
    expect(createAiderAdapter(options).binary).toBe('aider');
    expect(createAiderAdapter(options).buildArgs('x')).toEqual(createAiderAdapter().buildArgs('x'));
  });
});

// ============================================================================
// 7.6. Aider 生产装配 + binary 缺失语义（task_1797540687438_30 · R4）
// ============================================================================

describe('aider 生产装配：经公共 createTransportFor(\'aider\', …) 的真实接线（R4）', () => {
  test('公共装配真实跑一轮：argv 是 Aider headless 形状；普通文本经 runtime text 兜底成一条 message', async () => {
    // 既有 fixtures + 假 ProcessFactory（不真跑 aider，不联网，不碰凭据）。
    const fake = createFakeProcessFactory({ stdout: ['PONG', '第二轮行'], exitCode: 0 });
    const transport = createTransportFor('aider', {}, { factory: fake.factory });

    const events = await collect(transport.spawn('回复 pong'));

    // 真实返回的 transport 走的就是 Aider adapter 的 headless argv（形状逐字）。
    expect(fake.calls).toHaveLength(1);
    expect(fake.calls[0].command).toBe('aider');
    expect(fake.calls[0].args).toEqual([
      AIDER_HEADLESS_FLAGS.message,
      '回复 pong',
      AIDER_HEADLESS_FLAGS.exit,
      AIDER_HEADLESS_FLAGS.noAutoCommits,
      AIDER_HEADLESS_FLAGS.noDirtyCommits,
      AIDER_HEADLESS_FLAGS.yesAlways,
      AIDER_HEADLESS_FLAGS.noStream,
      AIDER_HEADLESS_FLAGS.noPretty,
      AIDER_HEADLESS_FLAGS.noFancyInput,
    ]);
    // parse 走 Aider 的文本逻辑：parseAiderOutput('PONG\n第二轮行') = [] ⇒ runtime text
    //   兜底把整段当一条 message（多行原文原样，不拆条）。
    expect(parseAiderOutput('PONG\n第二轮行')).toEqual([]);
    expect(events.map((event) => event.type)).toEqual(['message', 'done']);
    expect(events[0]).toMatchObject({ type: 'message', text: 'PONG\n第二轮行' });
    expect(events[1]).toMatchObject({ type: 'done', exitCode: 0 });
  });

  test('公共装配：缺 key fixtures 形状 ⇒ parse 走 Aider 认证错误逻辑，error{cli_error} 不假成功', async () => {
    // 喂的是 R3 归档的真实缺 key stdout（0.86.2 实测；--message 吞退出码 ⇒ exit 0）。
    const fake = createFakeProcessFactory({ stdout: [AIDER_NOKEY_STDOUT], exitCode: 0 });
    const transport = createTransportFor('aider', {}, { factory: fake.factory });

    const events = await collect(transport.spawn('回复 pong'));

    // adapter 认证错误判据先把这段文本判成错误（口径与直连单测同源），经公共装配后：
    expect(isAiderAuthFailure(AIDER_NOKEY_STDOUT)).toBe(true);
    // 自报 error 即终局（runtime 对 failed 轮不再补 done）—— exit 0 也绝不假成功。
    expect(events.map((event) => event.type)).toEqual(['error']);
    expect(events[0]).toMatchObject({ type: 'error', code: 'cli_error' });
    expect((events[0] as { readonly message: string }).message).toContain('litellm.AuthenticationError');
    expect(events.some((event) => event.type === 'done')).toBe(false);
  });

  test('回归哨兵：其它 kind 仍走静态表（codex 的 prepare 钩子与 argv 形状不变）；旧分支语义不动', async () => {
    const fake = createFakeProcessFactory({ stdout: [], exitCode: 0 });
    const transport = createTransportFor('codex', {}, { factory: fake.factory });

    await collect(transport.spawn('回复 pong'));

    expect(fake.calls).toHaveLength(1);
    expect(fake.calls[0].command).toBe('codex');
    expect(fake.calls[0].args).toEqual(['exec', '--json', '回复 pong']);
  });

  test('回归哨兵：不在静态表的探测词表种类照旧抛（装配不可用照旧说出来，不静默降级）', () => {
    expect(() => createTransportFor('copilot')).toThrow('没有 copilot 的 adapter');
  });
});

describe('aider binary 缺失语义：工厂注入模拟 ENOENT（R4 补齐）', () => {
  test('binary 拉不起来 ⇒ error{spawn_failed}，绝不新造安装状态、绝不假成功', async () => {
    // 经公共装配（createTransportFor）注入抛 ENOENT 的假工厂 —— 与既有 dsh「拉不起来」
    // 同一族口径：runtime 拉起失败那一档，消息里带 binary 名。
    const throwing: ProcessFactory = () => {
      throw new Error('spawn aider ENOENT');
    };
    const transport = createTransportFor('aider', {}, { factory: throwing });

    const events = await collect(transport.spawn('回复 pong'));

    expect(events).toHaveLength(1);
    expect(events[0].type).toBe('error');
    expect(events[0]).toMatchObject({ code: 'spawn_failed' });
    expect((events[0] as { readonly message: string }).message).toContain('拉起 aider 失败');
    expect(events.some((event) => event.type === 'done')).toBe(false);
  });
});

describe('adapter.buildArgs：角色级模型绑定 → CLI 模型旗标（task_254_02）', () => {
  test('claude：绑了模型 ⇒ --model <model>，旗标在 prompt / session 参数之前', () => {
    const args = createClaudeAdapter().buildArgs('回复 pong', { model: 'glm-5.4' });
    expect(args).toContain('--model');
    expect(args[args.indexOf('--model') + 1]).toBe('glm-5.4');
    // 旗标先于位置参数（prompt），也先于 session 参数（--resume）。
    expect(args.indexOf('--model')).toBeLessThan(args.indexOf('-p'));
    const resumed = createClaudeAdapter().buildArgs('继续', { model: 'glm-5.4', sessionId: 's-1' });
    expect(resumed[resumed.indexOf('--model') + 1]).toBe('glm-5.4');
    expect(resumed.indexOf('--model')).toBeLessThan(resumed.indexOf('--resume'));
  });

  test('kimi：绑了模型 ⇒ --model <model>，旗标在 prompt / session 参数之前', () => {
    const args = createKimiAdapter().buildArgs('回复 pong', { model: 'glm-5.4' });
    expect(args[args.indexOf('--model') + 1]).toBe('glm-5.4');
    expect(args.indexOf('--model')).toBeLessThan(args.indexOf('--prompt'));
    const resumed = createKimiAdapter().buildArgs('继续', { model: 'glm-5.4', sessionId: 'session_k-1' });
    expect(resumed[resumed.indexOf('--model') + 1]).toBe('glm-5.4');
    expect(resumed.indexOf('--model')).toBeLessThan(resumed.indexOf('--session'));
  });

  test('codex：绑了模型 ⇒ --model <model>，旗标在 prompt / session 参数之前', () => {
    const args = createCodexAdapter().buildArgs('回复 pong', { model: 'glm-5.4' });
    expect(args[args.indexOf('--model') + 1]).toBe('glm-5.4');
    expect(args.indexOf('--model')).toBeLessThan(args.indexOf('回复 pong'));
    const resumed = createCodexAdapter().buildArgs('继续', { model: 'glm-5.4', sessionId: 'th-1' });
    expect(resumed[resumed.indexOf('--model') + 1]).toBe('glm-5.4');
    expect(resumed.indexOf('--model')).toBeLessThan(resumed.indexOf('resume'));
  });

  test('没绑模型 ⇒ argv 与绑定功能落地前**逐字相同**（零变化钉子）', () => {
    // null 与 undefined 两种「没绑」都钉住：adapter 一个旗标都不加。
    expect(createClaudeAdapter().buildArgs('回复 pong')).toEqual([
      '-p',
      '回复 pong',
      '--output-format',
      'stream-json',
      '--verbose',
      '--permission-mode',
      'bypassPermissions',
    ]);
    expect(createClaudeAdapter().buildArgs('回复 pong', { model: null })).toEqual(
      createClaudeAdapter().buildArgs('回复 pong')
    );
    expect(createKimiAdapter().buildArgs('回复 pong')).toEqual([
      '--output-format',
      'stream-json',
      '--prompt',
      '回复 pong',
    ]);
    expect(createKimiAdapter().buildArgs('回复 pong', { model: null })).toEqual(
      createKimiAdapter().buildArgs('回复 pong')
    );
    expect(createCodexAdapter().buildArgs('回复 pong')).toEqual(['exec', '--json', '回复 pong']);
    expect(createCodexAdapter().buildArgs('回复 pong', { model: null })).toEqual(
      createCodexAdapter().buildArgs('回复 pong')
    );
  });

  test('minimax：spawn 入参的 model **优先于**工厂配置；只给工厂配置时与从前逐字相同', () => {
    const withFactory = createMinimaxAdapter({ model: 'minimax/MiniMax-M4' });
    // 入参优先：角色级绑定压过工厂配置那份。
    const args = withFactory.buildArgs('x', { model: 'glm-5.4' });
    expect(args.filter((item) => item === '--model')).toHaveLength(1); // 不重复加旗标
    expect(args[args.indexOf('--model') + 1]).toBe('glm-5.4');
    // 只给工厂配置 ⇒ 与绑定功能落地前逐字相同（既有行为不变）。
    const fallback = withFactory.buildArgs('x');
    expect(fallback[fallback.indexOf('--model') + 1]).toBe('minimax/MiniMax-M4');
    expect(fallback.filter((item) => item === '--model')).toHaveLength(1);
    // 两份都没有 ⇒ 不带模型旗标。
    const none = createMinimaxAdapter().buildArgs('x');
    expect(none).not.toContain('--model');
    expect(none.filter((item) => item === '--model')).toHaveLength(0);
  });

  test('opencode：spawn 入参的 model **优先于**工厂配置；只给工厂配置时与从前逐字相同', () => {
    const withFactory = createOpencodeAdapter({
      probeServe: async () => ({ ok: false, url: null }),
      model: 'anthropic/claude',
    });
    const args = withFactory.buildArgs('x', { model: 'glm-5.4' });
    expect(args.filter((item) => item === '--model')).toHaveLength(1);
    expect(args[args.indexOf('--model') + 1]).toBe('glm-5.4');
    // 只给工厂配置 ⇒ 与绑定功能落地前逐字相同。
    expect(withFactory.buildArgs('x')).toEqual([
      'run',
      '--format',
      'json',
      '--model',
      'anthropic/claude',
      'x',
    ]);
    const none = createOpencodeAdapter({ probeServe: async () => ({ ok: false, url: null }) });
    expect(none.buildArgs('x')).toEqual(['run', '--format', 'json', 'x']);
  });

  // 原「openclaw / dsh / custom：不映射 model（argv 里一个模型旗标都不带）」用例已废止：openclaw 已改为映射 --model，
  // 见下方 openclaw 映射用例；dsh / custom 的「不映射」覆盖在 cli-transport-dsh.test.ts 与 cli-transport-custom.test.ts，不受影响。

  test('openclaw：带 model 时在 --message 前追加 --model；不带 model 不加旗标', () => {
    // 模型 id 原样透传（provider/model 形态照抄，不解释、不校验）。
    const bound = createOpenclawAdapter().buildArgs('回复 pong', { model: 'newapi/qwen4-35b-a3b' });
    expect(bound.filter((item) => item === '--model')).toHaveLength(1); // 不重复加旗标
    expect(bound[bound.indexOf('--model') + 1]).toBe('newapi/qwen4-35b-a3b');
    expect(bound.indexOf('--model')).toBeLessThan(bound.indexOf('--message'));
    // 带会话 id 时：旗标同样在 --message 之前，会话 id 旗标照旧原样透传。
    const resumed = createOpenclawAdapter().buildArgs('继续', {
      model: 'newapi/qwen4-35b-a3b',
      sessionId: 'oc-m',
    });
    expect(resumed.filter((item) => item === '--model')).toHaveLength(1);
    expect(resumed[resumed.indexOf('--model') + 1]).toBe('newapi/qwen4-35b-a3b');
    expect(resumed.indexOf('--model')).toBeLessThan(resumed.indexOf('--message'));
    expect(resumed[resumed.indexOf('--session-id') + 1]).toBe('oc-m');
    // 不带 model（缺省 / null）⇒ 一个旗标都不加，argv 与绑定落地前逐字相同。
    expect(createOpenclawAdapter().buildArgs('回复 pong')).toEqual([
      'agent',
      '--message',
      '回复 pong',
      '--json',
    ]);
    expect(createOpenclawAdapter().buildArgs('回复 pong', { model: null })).toEqual(
      createOpenclawAdapter().buildArgs('回复 pong')
    );
  });
});

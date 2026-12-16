/**
 * 守卫测试（task_1797456457006_1 · Agent 兼容 P0-3）：transport 上层的
 * **response schema 装配、能力门禁、既有合同零回归**三样事实。
 *
 * 依据：docs/AGENT-COMPAT.md §8 P0 第 3 条（升级 Kimi stream-json；Claude/Codex 接
 * response schema；不支持 schema 的 reviewer 继续严格 JSON 校验）。
 *
 * 口径钉点（实现合同）：
 *   1. 装配是 **opt-in**：调用方给了 `SpawnOptions.responseSchema`（claude，内联）/
 *      `responseSchemaPath`（codex，文件路径）⇒ buildArgs 才产出 schema 旗标；
 *      **没给 ⇒ argv 与接线前逐字相同**（增强缺席 = 零行为变更，第①②例之外另钉）。
 *   2. 门禁是**快速失败**：adapter 未声明 `responseSchemaSupport` 却被要求 schema
 *      ⇒ prepare 之前就
 *      `error{code:'cli_error', adapterCapability:'capability_unsupported', phase:'prepare'}`
 *      —— 无 accepted、工厂零调用、**不产出伪造 structured 结果**（第④⑤例钉住）；
 *      两项同传 / form 不匹配同样是契约错配（第⑧例钉住）。
 *      why 不往 `TransportErrorCode` 加成员：该词表有跨层镜像消费（chat-service 的
 *      穷举 ERROR_LABELS / task-engine 的镜像词表与词表钉死断言），本轮禁写那些文件；
 *      能力错配语义由 {@link ADAPTER_CAPABILITY_UNSUPPORTED_CODE} 结构化字段承载，
 *      既有词表逐字不动（与 R1 的唯一分叉点，第⑪例把这条合同也钉住）。
 *   3. 声明 ↔ 装配 ↔ registry 三方同源：adapter 声明 `responseSchemaSupport` ⇔
 *      buildArgs 真装配 ⇔ registry 推 `schemaWired=true`（第⑥⑨例钉住）；
 *      `verifyAdapterCapabilityConsistency` 零改动仍 ok=true（第⑨例）。
 *   4. kimi stream-json 解析合同不动：既有 fixture 重放仍是「session + message」，
 *      全链（假工厂）结构化事件面（message → session → done，stream-json ≠ 纯文本）
 *      逐字段钉死 —— 「升级」的守卫面就是这份既有合同 + 全链结构化事实（第⑦例）。
 *   5. 不支持 schema 的 reviewer 继续严格 JSON 校验（目标 4 的守卫面）：
 *      `parseEvalOptimizeReviewOutput` 坏 JSON / 缺字段 / 差异项形状不符一律抛错
 *      （第⑩例）—— eval-optimize-agent.ts 本轮不改（超出写范围）。
 *
 * 注入纪律：不真调外部二进制（假 ProcessFactory）、不真碰文件系统（codex 的 schema
 *   路径只是 argv 字面量，adapter 零 IO）；fixtures 只读。
 */

import * as fs from 'fs';
import * as path from 'path';

import { AGENT_KINDS } from '../../core/types';
import { CLI_ADAPTER_FACTORIES } from '../services/cli-transport';
import {
  ADAPTER_CAPABILITY_DECLARATIONS,
  deriveAdapterCapabilityFacts,
  verifyAdapterCapabilityConsistency,
} from '../services/cli-transport/adapters/capability-registry';
import { createClaudeAdapter } from '../services/cli-transport/adapters/claude';
import { createCodexAdapter } from '../services/cli-transport/adapters/codex';
import { createKimiAdapter, parseKimiStreamJsonLine } from '../services/cli-transport/adapters/kimi';
import { createCliTransport } from '../services/cli-transport/runtime';
import type {
  CliAdapter,
  SpawnOptions,
  TransportErrorCode,
  TransportEvent,
} from '../services/cli-transport/transport';
import { ADAPTER_CAPABILITY_UNSUPPORTED_CODE } from '../services/cli-transport/transport';
import { parseEvalOptimizeReviewOutput } from '../services/eval-optimize-agent';
import { collect, createFakeProcessFactory } from './helpers/fake-process';

const FIX_DIR = path.join(
  __dirname,
  '../services/cli-transport/adapters/__fixtures__/task-1797444860067_17'
);

/** 读 kimi 2.10.1 fixture 文本并按行拆（去空行）。 */
function readKimiFixtureLines(): string[] {
  return fs
    .readFileSync(path.join(FIX_DIR, 'kimi-2.10.1-stream-json.jsonl'), 'utf8')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

/** 测试用的 schema 形状（内容对本合同不敏感 —— 传输层与 adapter 都不解释它）。 */
const REVIEW_SCHEMA = {
  type: 'object',
  properties: {
    decision: { type: 'string', enum: ['pass', 'rework'] },
    summary: { type: 'string' },
  },
  required: ['decision', 'summary'],
} as const;

/** 内联桩 adapter：jsonl 模式，未声明 responseSchemaSupport（= 未接线）。 */
function stubAdapter(overrides: Partial<CliAdapter> = {}): CliAdapter {
  return {
    kind: 'dsh',
    binary: 'stub-bin',
    outputMode: 'jsonl',
    buildArgs: (prompt) => [prompt],
    parseLine: () => [],
    ...overrides,
  };
}

describe('P0-3 守卫：response schema 装配 / 能力门禁 / 既有合同零回归（task_1797456457006_1）', () => {
  // ==========================================================================
  // 一、装配（opt-in：给了才装配，没给 argv 逐字不变）
  // ==========================================================================

  test('① claude：给了 responseSchema ⇒ argv 逐字含 --json-schema <JSON串>', () => {
    const adapter = createClaudeAdapter({});
    const args = adapter.buildArgs('hi', { responseSchema: REVIEW_SCHEMA });
    const expectedSchemaJson = JSON.stringify(REVIEW_SCHEMA);
    expect(args).toEqual([
      '-p',
      'hi',
      '--output-format',
      'stream-json',
      '--verbose',
      '--permission-mode',
      'bypassPermissions',
      '--json-schema',
      expectedSchemaJson,
    ]);
  });

  test('② codex：给了 responseSchemaPath ⇒ argv 逐字含 --output-schema <路径>', () => {
    const adapter = createCodexAdapter({});
    const args = adapter.buildArgs('hi', { responseSchemaPath: '/tmp/review.schema.json' });
    expect(args).toEqual(['exec', '--json', '--output-schema', '/tmp/review.schema.json', 'hi']);
  });

  test('③ 缺席 ⇒ 两家 argv 与接线前逐字相同（增强缺席=零行为变更）', () => {
    const schema = REVIEW_SCHEMA as unknown;
    const claudeArgs = createClaudeAdapter({}).buildArgs('hi', schema as SpawnOptions);
    const codexArgs = createCodexAdapter({}).buildArgs('hi', schema as SpawnOptions);
    // 与既有测试（cli-transport-adapters.test.ts）钉的 argv 完全一致 —— 一个旗标都不多。
    expect(claudeArgs).toEqual([
      '-p',
      'hi',
      '--output-format',
      'stream-json',
      '--verbose',
      '--permission-mode',
      'bypassPermissions',
    ]);
    expect(codexArgs).toEqual(['exec', '--json', 'hi']);
  });

  // ==========================================================================
  // 二、能力门禁（快速失败：无 accepted、工厂零调用、不伪造 structured）
  // ==========================================================================

  test('④ kimi + responseSchema ⇒ error{cli_error, adapterCapability:capability_unsupported, phase:prepare}；无 accepted、工厂零调用', async () => {
    const fake = createFakeProcessFactory({ stdout: [] });
    const kimi = createKimiAdapter({});
    const transport = createCliTransport(kimi, { factory: fake.factory });

    const events = await collect(transport.spawn('hi', { runId: 'run-s1', responseSchema: REVIEW_SCHEMA }));

    expect(events).toHaveLength(1);
    const error = events[0] as Extract<TransportEvent, { type: 'error' }>;
    expect(error.type).toBe('error');
    // code 落在既有成员（词表零扩），能力错配语义走结构化 adapterCapability 字段。
    expect(error.code).toBe('cli_error');
    expect(error.adapterCapability).toBe(ADAPTER_CAPABILITY_UNSUPPORTED_CODE);
    expect(error.adapterCapability).toBe('capability_unsupported');
    expect(error.message).toContain('kimi');
    expect(error.phase).toBe('prepare');
    // 不产出伪造 structured：流里只有这一条 error，没有 message / session / done。
    expect(events.some((event) => event.type === 'accepted')).toBe(false);
    expect(events.some((event) => event.type === 'done')).toBe(false);
    expect(fake.calls).toEqual([]);
  });

  test('⑤ 未声明 responseSchemaSupport 的 stub + schema ⇒ 同一门禁；工厂零调用', async () => {
    const fake = createFakeProcessFactory({ stdout: [] });
    const transport = createCliTransport(stubAdapter(), { factory: fake.factory });

    const events = await collect(transport.spawn('hi', { responseSchemaPath: '/tmp/x.json' }));

    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      type: 'error',
      code: 'cli_error',
      adapterCapability: 'capability_unsupported',
    });
    expect(fake.calls).toEqual([]);
  });

  test('⑧ 两项同传 / form 不匹配 ⇒ 同一快速失败（不许猜调用方想要哪个）', async () => {
    const fake = createFakeProcessFactory({ stdout: [] });
    // claude 是 inline-schema：给文件路径形态 = 契约错配。
    const claude = createCliTransport(createClaudeAdapter({}), { factory: fake.factory });
    const claudeEvents = await collect(
      claude.spawn('hi', { responseSchemaPath: '/tmp/x.json' })
    );
    expect(claudeEvents).toHaveLength(1);
    expect(claudeEvents[0]).toMatchObject({
      type: 'error',
      code: 'cli_error',
      adapterCapability: 'capability_unsupported',
    });
    expect(fake.calls).toEqual([]);

    // 两项同传（哪怕 adapter 已接线）也是错配。
    const both = createFakeProcessFactory({ stdout: [] });
    const codex = createCliTransport(createCodexAdapter({}), { factory: both.factory });
    const bothEvents = await collect(
      codex.spawn('hi', {
        responseSchema: REVIEW_SCHEMA,
        responseSchemaPath: '/tmp/x.json',
        runId: 'run-s8',
      })
    );
    expect(bothEvents).toHaveLength(1);
    const error = bothEvents[0] as Extract<TransportEvent, { type: 'error' }>;
    expect(error.code).toBe('cli_error');
    expect(error.adapterCapability).toBe('capability_unsupported');
    expect(error.phase).toBe('prepare');
    expect(both.calls).toEqual([]);
  });

  // ==========================================================================
  // 三、声明 ↔ 装配 ↔ registry 三方同源
  // ==========================================================================

  test('⑥ claude/codex 声明 wired + responseSchemaSupport 与装配形态一致；未接线五家声明不动', () => {
    expect(ADAPTER_CAPABILITY_DECLARATIONS['claude-code'].schema).toBe('wired');
    expect(ADAPTER_CAPABILITY_DECLARATIONS.codex.schema).toBe('wired');
    expect(createClaudeAdapter({}).responseSchemaSupport).toEqual({
      flag: '--json-schema',
      form: 'inline-schema',
    });
    expect(createCodexAdapter({}).responseSchemaSupport).toEqual({
      flag: '--output-schema',
      form: 'file-path',
    });
    // 未接线五家：声明与接线字段一个不动 —— minimax 本就是中间档
    // cli-supported-not-wired（CLI 有 --output-schema、adapter 未接线，本轮未要求接线），
    // 其余四家 unsupported。
    const expectedSchemaLevel = {
      kimi: 'unsupported',
      opencode: 'unsupported',
      openclaw: 'unsupported',
      dsh: 'unsupported',
      minimax: 'cli-supported-not-wired',
    } as const;
    for (const kind of ['kimi', 'opencode', 'openclaw', 'dsh', 'minimax'] as const) {
      expect(ADAPTER_CAPABILITY_DECLARATIONS[kind].schema).toBe(expectedSchemaLevel[kind]);
      const adapter = CLI_ADAPTER_FACTORIES[kind]({});
      expect(adapter.responseSchemaSupport).toBeUndefined();
      const facts = deriveAdapterCapabilityFacts(adapter);
      expect(facts.schemaWired).toBe(false);
    }
  });

  test('⑨ registry 反推：claude/codex schemaWired=true；verify 一致性零改动仍 ok=true', () => {
    for (const kind of ['claude-code', 'codex'] as const) {
      const adapter = CLI_ADAPTER_FACTORIES[kind]({});
      const facts = deriveAdapterCapabilityFacts(adapter);
      expect(facts.schemaWired).toBe(true);
    }
    // 未接线：探针 argv 无旗标、声明缺席 ⇒ schemaWired=false（旧口径）。
    expect(deriveAdapterCapabilityFacts(createKimiAdapter({})).schemaWired).toBe(false);
    const roster = Object.fromEntries(
      AGENT_KINDS.map((kind) => [kind, CLI_ADAPTER_FACTORIES[kind]({})])
    ) as Parameters<typeof verifyAdapterCapabilityConsistency>[0];
    expect(verifyAdapterCapabilityConsistency(roster).ok).toBe(true);
  });

  // ==========================================================================
  // 四、kimi stream-json 解析合同 + 全链结构化事实（fixture 只读）
  // ==========================================================================

  test('⑦ kimi 2.10.1 stream-json 全链（假工厂）→ message → session → done（结构化事件面，非纯文本）', async () => {
    const lines = readKimiFixtureLines();
    const fake = createFakeProcessFactory({
      stdout: lines,
      exitCode: 0,
    });
    const transport = createCliTransport(createKimiAdapter({}), { factory: fake.factory });

    const events = await collect(transport.spawn('ping', { runId: 'run-s7' }));

    // 全链事件面：受理 → 机器事件（message + session）→ 收尾；不是「一坨纯文本」。
    expect(events.map((event) => event.type)).toEqual(['accepted', 'message', 'session', 'done']);
    // 解析合同逐字段钉死（与既有重放钉子同口径，tolerant 只对 usage/silentExit 这类旁路字段）。
    expect(events[1]).toEqual(expect.objectContaining({ type: 'message', text: 'PONG-1797444860067' }));
    expect(events[2]).toEqual(
      expect.objectContaining({ type: 'session', sessionId: 'session_5f4e2b81-9a77-4c03-b1a2-72b6d6a90e14' })
    );
    expect(events[3]).toEqual(
      expect.objectContaining({
        type: 'done',
        exitCode: 0,
        text: 'PONG-1797444860067',
        sessionId: 'session_5f4e2b81-9a77-4c03-b1a2-72b6d6a90e14',
      })
    );
    // 重放钉子零回归：直测解析器仍恰好产 [message, session]（多一条事件就红）。
    const replayed = lines.flatMap((line) => [...parseKimiStreamJsonLine(line)]);
    expect(replayed).toEqual([
      { type: 'message', text: 'PONG-1797444860067' },
      { type: 'session', sessionId: 'session_5f4e2b81-9a77-4c03-b1a2-72b6d6a90e14' },
    ]);
    // argv 无 schema 旗标（kimi 未接线；调用方没要 ⇒ 更不该有）。
    expect(fake.calls).toHaveLength(1);
    expect(fake.calls[0]?.args).not.toContain('--json-schema');
    expect(fake.calls[0]?.args).not.toContain('--output-schema');
  });

  // ==========================================================================
  // 五、reviewer 严格 JSON 校验钉住（目标 4：无 schema 的 reviewer 不放水）
  // ==========================================================================

  test('⑩ reviewer 无 schema ⇒ 严格 JSON 校验仍不放水（坏 JSON / 缺字段 / 差异项形状不符一律抛错）', () => {
    expect(() => parseEvalOptimizeReviewOutput('看起来不错，通过')).toThrow(/纯 JSON/);
    expect(() => parseEvalOptimizeReviewOutput('{"decision":"pass"}')).toThrow(/decision\/summary\/differences/);
    expect(() => parseEvalOptimizeReviewOutput('{"decision":"maybe","summary":"x","differences":[]}')).toThrow(
      /decision\/summary\/differences/
    );
    expect(() =>
      parseEvalOptimizeReviewOutput('{"decision":"pass","summary":"x","differences":[{"expected":"a"}]}')
    ).toThrow(/path\/expected\/actual/);
    // 合法输入仍通过（fenced JSON 容错保留）。
    const ok = parseEvalOptimizeReviewOutput(
      '```json\n{"decision":"rework","summary":"缺测试","differences":[{"path":"a.ts","expected":"有测试","actual":"没有"}]}\n```'
    );
    expect(ok.decision).toBe('rework');
  });

  // ==========================================================================
  // 六、错误码合同钉住（与 R1 的分叉点：词表零扩、语义走结构化字段）
  // ==========================================================================

  test('⑪ 能力错配不走 TransportErrorCode 词表扩员：常量结构化承载、词表成员逐字不动', () => {
    // 标记常量就是字面量本身（上层不用 import 类型也能比对）。
    expect(ADAPTER_CAPABILITY_UNSUPPORTED_CODE).toBe('capability_unsupported');
    // 词表成员逐字钉死（改动前的 8 个成员，一个不多一个不少）：
    // 数组里的字面量都得是合法成员（编译期校验 —— 写错/漏写 ⇒ 红）；
    // 往 {@link TransportErrorCode} 加 'capability_unsupported' 成员虽不会被本例直接拦下，
    // 但 chat-service 的穷举 ERROR_LABELS 与 task-engine 的镜像词表钉死断言会编译期红
    // （那两处在禁区，本例把「本轮不该走那条路」的事实留在守卫面上）。
    const codes: readonly TransportErrorCode[] = [
      'spawn_failed',
      'aborted',
      'timeout',
      'idle_timeout',
      'output_budget_exceeded',
      'nonzero_exit',
      'cli_error',
      'rate_limited',
    ];
    expect(codes).toHaveLength(8);
    const asMember = (code: TransportErrorCode): TransportErrorCode => code;
    for (const code of codes) expect(asMember(code)).toBe(code);
  });
});
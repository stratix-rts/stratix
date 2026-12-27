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
 *
 * ── task_1797914438765_3（S3）追加 ──────────────────────────────────────
 *   6. **生产调用方真传 schema**：reviewer（src/app/services/eval-optimize-agent.ts）在
 *      「schema 面」上真传 `SpawnOptions.responseSchema`（此前**零**生产调用方传过）。
 *   7. **reviewer 口径写死**：判据只有一个（绑定的 adapter 声明 inline-schema 能力）
 *      ——claude-code ⇒ schema 面；其余六家 + 动态段（custom / aider）⇒ 严格 JSON 校验面；
 *      逐 kind 钉死（第⑫例）。
 *   8. **真实样例驱动**：claude 2.1.354 真机回合（带 `--json-schema`）的 fixture 经假工厂
 *      跑完 runtime ⇒ 终局 `structured_output` 上送成最后一条 message（第⑮⑯例）。
 *
 * ── task_1797916649390_17（S3 续作）追加 ──────────────────────────────────
 *   9. **口径不许两可**：reviewer 的口径判定是 adapter 接线声明的**函数**（不是手写白名单）——
 *      逐 kind 穷举注册表 + 动态段，resolver 输出必须与 `responseSchemaSupport.form`
 *      逐字一致，且返回值只能是 `schema` / `strict-json` 两个字面量（第⑱例）。
 *  10. **codex 侧旗标形态真机复核**：codex 0.179.0 的 `--output-schema <FILE>` 吃**文件路径**
 *      （help 实读 + schema 文件缺席时 codex 自报「读文件失败」的反证）⇒ codex 的 reviewer 口径
 *      **写死为严格 JSON 校验面**（不是「忘了做」）；真机回合的终局 JSON 在 `agent_message`
 *      正文里，严格 JSON 校验面直接可用（第⑲⑳例）。
 *      （口径演进：mission_1798353012567_32 起，装配层补上 schema 文件生命周期面
 *      ⇒ codex 也走 schema 面 —— 见下方第 11 条与 S4 段，第⑫⑱⑳例已随新合同改钉。）
 * ── mission_1798353012567_32（S4：schema 文件生命周期面）追加 ──────────────
 *  11. **codex 同走 schema 面**：`--output-schema <FILE>` 只吃文件路径 ⇒ 调用方层
 *      （eval-optimize-agent 的 runAgent）spawn 前把生产合同落成临时文件传
 *      responseSchemaPath —— 唯一临时目录 / 目录 0700 + 文件 0600 / settle 后删除 /
 *      异常与拒收路径也清（helper = cli-transport/schema-file.ts；
 *      adapter 与 transport 仍零 IO，既有接线语义零改动）（第㉒–㉔例）。
 *  12. **判定扩展仍由声明驱动**：resolver = 「adapter 声明了接线（任一形态）」的函数
 *      ——codex ⇒ schema 面；无 schema 旗标的执行体（kimi / opencode / openclaw /
 *      dsh / minimax + custom / aider）判定不变、capability 门禁不变
 *      （第㉑㉖例；helper 单测第㉕例）。
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { AGENT_KINDS, type CharacterView } from '../../core/types';
import { CLI_ADAPTER_FACTORIES, type CliAdapterOptions } from '../services/cli-transport';
import {
  ADAPTER_CAPABILITY_DECLARATIONS,
  deriveAdapterCapabilityFacts,
  verifyAdapterCapabilityConsistency,
} from '../services/cli-transport/adapters/capability-registry';
import { createClaudeAdapter } from '../services/cli-transport/adapters/claude';
import { createCodexAdapter } from '../services/cli-transport/adapters/codex';
import { createKimiAdapter, parseKimiStreamJsonLine } from '../services/cli-transport/adapters/kimi';
import { createCliTransport } from '../services/cli-transport/runtime';
import { writeEvalReviewSchemaFile } from '../services/cli-transport/schema-file';
import type {
  CliAdapter,
  SpawnOptions,
  TransportErrorCode,
  TransportEvent,
} from '../services/cli-transport/transport';
import {
  ADAPTER_CAPABILITY_UNSUPPORTED_CODE,
  adapterResponseSchemaSupport,
} from '../services/cli-transport/transport';
import {
  createTaskEvalOptimizeAgent,
  EVAL_OPTIMIZE_REVIEW_SCHEMA,
  parseEvalOptimizeReviewOutput,
  resolveEvalOptimizeReviewSchemaMode,
} from '../services/eval-optimize-agent';
import type { EvalOptimizeReviewInput } from '../services/eval-optimize-loop';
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

// ============================================================================
// 七、S3（task_1797914438765_3）：生产调用方真传 schema + reviewer 口径写死 + 真实样例驱动
// ============================================================================

/** S3 真机样例目录（claude 2.1.354 · --json-schema）。 */
const S3_FIX_DIR = path.join(
  __dirname,
  '../services/cli-transport/adapters/__fixtures__/task-1797914438765_3'
);

/** S3 续作真机样例目录（codex 0.179.0 · --output-schema）。 */
const CODEX_FIX_DIR = path.join(
  __dirname,
  '../services/cli-transport/adapters/__fixtures__/task-1797916649390_17'
);

/** 读某个 fixture 目录里的文本并按行拆（去空行）。 */
function readFixtureLines(dir: string, name: string): string[] {
  return fs
    .readFileSync(path.join(dir, name), 'utf8')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

/** 读 S3 目录（claude 侧）里的 fixture 文本并按行拆（去空行）。 */
function readS3FixtureLines(name: string): string[] {
  return readFixtureLines(S3_FIX_DIR, name);
}

/** 造一个 reviewer 角色（agentKind 决定 reviewer 走哪条口径面）。 */
function reviewerCharacter(agentKind: string): CharacterView {
  return { id: 'reviewer', name: 'reviewer', persona: '', level: 1, experience: 0, agentKind } as CharacterView;
}

/** 复核输入（最小可用形状）。 */
function reviewInput(overrides: Partial<EvalOptimizeReviewInput> = {}): EvalOptimizeReviewInput {
  return {
    signal: new AbortController().signal,
    remainingMs: 60_000,
    remainingOutputEvents: 10,
    remainingCostUnits: null,
    loopId: 'loop-s3',
    taskId: 'task-s3',
    attempt: 1,
    implementerId: 'worker',
    reviewerId: 'reviewer',
    originalPrompt: '把测试修到通过',
    implementation: {
      summary: '已修复',
      usage: { outputEvents: 1, costUnits: 0 },
      claimedCompleted: true,
      sessionId: null,
    },
    verification: [],
    verificationPassed: true,
    diff: {
      baseCommit: 'base',
      headCommit: 'head',
      patch: '',
      truncated: false,
      changes: { files: [], untracked: [] },
    },
    workspace: { cwd: '/tmp/s3', branch: 'master', baseCommit: 'base' },
    previousAttempts: [],
    ...overrides,
  };
}

describe('S3 守卫（task_1797914438765_3）：生产调用方真传 schema / 口径写死 / 真实样例驱动', () => {
  // ==========================================================================
  // 一、reviewer 口径写死（判据只有一个：adapter 的接线声明）
  // ==========================================================================

  test('⑫ reviewer 口径表逐 kind 钉死：claude-code / codex ⇒ schema 面；其余五家 + 动态段 ⇒ 严格 JSON 校验面', () => {
    // schema 面判据（@since mission_1798353012567_32）：adapter 声明了接线（任一形态）——
    //   claude-code = inline-schema（内联真传）；codex = file-path（调用方层落盘传路径）。
    expect(createClaudeAdapter({}).responseSchemaSupport).toEqual({
      flag: '--json-schema',
      form: 'inline-schema',
    });
    expect(createCodexAdapter({}).responseSchemaSupport).toEqual({
      flag: '--output-schema',
      form: 'file-path',
    });
    expect(resolveEvalOptimizeReviewSchemaMode('claude-code')).toBe('schema');
    expect(resolveEvalOptimizeReviewSchemaMode('codex')).toBe('schema');
    // 其余五家未接线 ⇒ 一律严格 JSON 校验面（不许两可）。
    for (const kind of ['kimi', 'opencode', 'openclaw', 'dsh', 'minimax'] as const) {
      expect(resolveEvalOptimizeReviewSchemaMode(kind)).toBe('strict-json');
    }
    // 动态段（custom:<id> / aider）：不在内置注册表 ⇒ 按「未接线」处理。
    expect(resolveEvalOptimizeReviewSchemaMode('custom:agent-1')).toBe('strict-json');
    expect(resolveEvalOptimizeReviewSchemaMode('aider')).toBe('strict-json');
  });

  // ==========================================================================
  // 二、生产路径真传 SpawnOptions.responseSchema（此前零生产调用方传过）
  // ==========================================================================

  test('⑬ claude-code reviewer ⇒ 生产路径真传 responseSchema；argv 逐字含 --json-schema <该 JSON>', async () => {
    const spawns: Array<{ prompt: string; options?: SpawnOptions }> = [];
    const agent = createTaskEvalOptimizeAgent({
      resolveCharacter: (id) => (id === 'reviewer' ? reviewerCharacter('claude-code') : undefined),
      createTransport: () => ({
        spawn(prompt: string, options?: SpawnOptions): AsyncIterable<TransportEvent> {
          spawns.push({ prompt, options });
          return (async function *(): AsyncGenerator<TransportEvent> {
            // schema 面：正文可能带散文，终局结构化结果是**最后一条** message。
            yield { type: 'message', text: '先说两句过程分析。' };
            yield {
              type: 'message',
              text: JSON.stringify({ decision: 'pass', summary: '守卫齐了', differences: [] }),
            };
            yield { type: 'done', exitCode: 0, text: null, sessionId: null };
          })();
        },
      }),
    });

    const result = await agent.review(reviewInput());

    expect(result.decision).toBe('pass');
    // 真传：spawnOptions.responseSchema 就是那份合同（逐字相等，不是「差不多」）。
    expect(spawns).toHaveLength(1);
    expect(spawns[0]?.options?.responseSchema).toEqual(EVAL_OPTIMIZE_REVIEW_SCHEMA);
    // 只传内联形态（file-path 形态与「两项同传」都是契约错配 ⇒ runtime 会拒）。
    expect(spawns[0]?.options?.responseSchemaPath).toBeUndefined();
    // 旗标形态：claude adapter 真把它装进 argv。
    const args = createClaudeAdapter({}).buildArgs('hi', {
      responseSchema: spawns[0]?.options?.responseSchema,
    });
    expect(args[args.indexOf('--json-schema') + 1]).toBe(JSON.stringify(EVAL_OPTIMIZE_REVIEW_SCHEMA));
  });

  test('⑭ strict-json 面（kimi reviewer）⇒ 不传任何 schema；合同仍严格（散文 + JSON 拼接 ⇒ 抛错）', async () => {
    const spawns: Array<{ prompt: string; options?: SpawnOptions }> = [];
    const agent = createTaskEvalOptimizeAgent({
      resolveCharacter: (id) => (id === 'reviewer' ? reviewerCharacter('kimi') : undefined),
      createTransport: () => ({
        spawn(prompt: string, options?: SpawnOptions): AsyncIterable<TransportEvent> {
          spawns.push({ prompt, options });
          return (async function *(): AsyncGenerator<TransportEvent> {
            yield { type: 'message', text: '先说两句过程分析。' };
            yield {
              type: 'message',
              text: JSON.stringify({ decision: 'pass', summary: '守卫齐了', differences: [] }),
            };
            yield { type: 'done', exitCode: 0, text: null, sessionId: null };
          })();
        },
      }),
    });

    // strict-json 面：spawnOptions 里没有 schema 键 ⇒ argv 与接线前逐字相同。
    expect(spawns).toHaveLength(0);
    await expect(agent.review(reviewInput())).rejects.toThrow(/纯 JSON|decision\/summary\/differences/);
    expect(spawns).toHaveLength(1);
    expect(spawns[0]?.options?.responseSchema).toBeUndefined();
    expect(spawns[0]?.options?.responseSchemaPath).toBeUndefined();
  });

  // ==========================================================================
  // 三、真实样例驱动（claude 2.1.354 真机 · --json-schema）
  // ==========================================================================

  test('⑮ 真机回合 fixture ⇒ 终局 structured_output 上送成最后一条 message，且过 review 合同', async () => {
    const lines = readS3FixtureLines('claude-code-2.1.354-json-schema-reviewer-turn.jsonl');
    const fake = createFakeProcessFactory({ stdout: lines, exitCode: 0 });
    const transport = createCliTransport(createClaudeAdapter({}), { factory: fake.factory });

    const events = await collect(
      transport.spawn('你是独立复核者', { runId: 'run-s3', responseSchema: EVAL_OPTIMIZE_REVIEW_SCHEMA })
    );

    // argv 真装了 schema 旗标，且参数逐字等于生产那份合同。
    const args = fake.calls[0]?.args ?? [];
    expect(args[args.indexOf('--json-schema') + 1]).toBe(JSON.stringify(EVAL_OPTIMIZE_REVIEW_SCHEMA));
    // 事件面：受理 → 会话 → 正文 → 工具 → **终局结构化结果**（structured_output 上送的 message）→ 收尾。
    expect(events.map((event) => event.type)).toEqual([
      'accepted',
      'session',
      'message',
      'tool_use',
      'tool_result',
      'message',
      'done',
    ]);
    // 最后一条 message = result 信封里的 structured_output（对象序列化）。
    const messages = events.filter((event) => event.type === 'message');
    const last = messages[messages.length - 1] as Extract<TransportEvent, { type: 'message' }>;
    expect(JSON.parse(last.text)).toEqual({
      decision: 'pass',
      summary: '改动只加了守卫测试，既有合同零回归。',
      differences: [],
    });
    // 且过本地严格合同（reviewer 的交付物口径不变）。
    const parsed = parseEvalOptimizeReviewOutput(last.text);
    expect(parsed.decision).toBe('pass');
    expect(parsed.differences).toEqual([]);
  });

  test('⑯ 续会话 fixture（assistant 无正文）⇒ 终局结果仍取得到（structured_output 面）', async () => {
    const lines = readS3FixtureLines('claude-code-2.1.354-json-schema-resume-turn.jsonl');
    const fake = createFakeProcessFactory({ stdout: lines, exitCode: 0 });
    const transport = createCliTransport(createClaudeAdapter({}), { factory: fake.factory });

    const events = await collect(
      transport.spawn('只做格式修复', {
        runId: 'run-s3-resume',
        sessionId: 'f7480e8d-87f0-47bc-a9b5-3fd4712c32c4',
        responseSchema: EVAL_OPTIMIZE_REVIEW_SCHEMA,
      })
    );

    // 修复轮的真实形态：assistant **没有正文**（只调 StructuredOutput 工具）⇒
    // 终局结果只能从 result 信封的 structured_output 取（这正是 adapter 上送它的理由）。
    const messages = events.filter((event) => event.type === 'message');
    expect(messages).toHaveLength(1);
    const only = messages[0] as Extract<TransportEvent, { type: 'message' }>;
    expect(JSON.parse(only.text)).toEqual({
      decision: 'rework',
      summary: '续会话探针',
      differences: [],
    });
    expect(parseEvalOptimizeReviewOutput(only.text).decision).toBe('rework');
    // --resume 与 --json-schema 同时在 argv 里（旗标不互斥 ⇒ 修复轮安全）。
    const args = fake.calls[0]?.args ?? [];
    expect(args).toContain('--resume');
    expect(args).toContain('--json-schema');
  });

  test('⑰ 生产 schema 与真机跑批用的 schema 逐字节相同（单一事实源）', () => {
    const onDisk = fs.readFileSync(path.join(S3_FIX_DIR, 'review-response.schema.json'), 'utf8').trim();
    expect(onDisk).toBe(JSON.stringify(EVAL_OPTIMIZE_REVIEW_SCHEMA));
    // 真机跑批的 argv 里那份也是同一串字节。
    const argv = fs.readFileSync(path.join(S3_FIX_DIR, 'claude-code-2.1.354-json-schema-argv.txt'), 'utf8');
    expect(argv.split('\n').filter((line) => line.trim().length > 0)).toContain(onDisk);
  });

  // ==========================================================================
  // 四、口径守卫的「不许两可」面（@since task_1797916649390_17 · S3 续作）
  // ==========================================================================

  test('⑱ 口径判定是 adapter 声明的**函数**（手写白名单会漂移 ⇒ 红）；返回值只能是两个字面量之一', () => {
    // 判据只有一条（@since mission_1798353012567_32）：绑定的 adapter 声明了接线（任一形态
    //   inline-schema / file-path）⇒ schema 面；未接线 ⇒ strict-json 面。
    //   逐 kind 穷举「注册表里有的」+「注册表里没有的（动态段 / 排除名单）」——
    //   resolver 的输出必须与 adapter 声明**逐字一致**（不许第二处真相源）。
    const registryKinds = Object.keys(CLI_ADAPTER_FACTORIES);
    const probed: string[] = [...registryKinds, 'aider', 'custom:agent-1', 'aider-not-registered'];
    for (const kind of probed) {
      const factory = (CLI_ADAPTER_FACTORIES as Record<string, ((options?: CliAdapterOptions) => CliAdapter) | undefined>)[
        kind
      ];
      const support = factory ? adapterResponseSchemaSupport(factory({})) : null;
      const expected = support !== null ? 'schema' : 'strict-json';
      expect({ kind, mode: resolveEvalOptimizeReviewSchemaMode(kind) }).toEqual({ kind, mode: expected });
      // 返回值只可能是这两个字面量（不许第三态、不许 undefined）。
      expect(['schema', 'strict-json']).toContain(resolveEvalOptimizeReviewSchemaMode(kind));
    }
    // 现状的两条分支各有主：claude-code（inline-schema）与 codex（file-path，装配层落盘）
    //   走 schema 面；其余内置 kind 未接线 ⇒ strict-json 面。
    const schemaKinds = registryKinds.filter((kind) => resolveEvalOptimizeReviewSchemaMode(kind) === 'schema');
    expect(schemaKinds).toEqual(['claude-code', 'codex']);
  });

  test('⑲ codex 侧真机回合（0.179.0 · --output-schema）⇒ 终局 JSON 上送成 message，严格 JSON 校验面直接可用', async () => {
    const lines = readFixtureLines(CODEX_FIX_DIR, 'codex-0.179.0-output-schema-turn.jsonl');
    const fake = createFakeProcessFactory({ stdout: lines, exitCode: 0 });
    const transport = createCliTransport(createCodexAdapter({}), { factory: fake.factory });

    const events = await collect(
      transport.spawn('你是独立复核者', { runId: 'run-s3-codex', responseSchemaPath: '/tmp/review.schema.json' })
    );

    // argv：--output-schema 吃**文件路径**（与 claude 的内联 --json-schema 不同形）。
    const args = fake.calls[0]?.args ?? [];
    expect(args[args.indexOf('--output-schema') + 1]).toBe('/tmp/review.schema.json');
    // 事件面：受理 → 会话（thread.started）→ 正文（agent_message）→ 收尾。
    expect(events.map((event) => event.type)).toEqual(['accepted', 'session', 'message', 'done']);
    // 真机终局：codex 把符合 schema 的 JSON 放在 agent_message 正文里。
    const messages = events.filter((event) => event.type === 'message');
    const only = messages[0] as Extract<TransportEvent, { type: 'message' }>;
    expect(JSON.parse(only.text)).toEqual({
      decision: 'pass',
      summary: 'codex 真机探针',
      differences: [],
    });
    // 严格 JSON 校验面拿到的是同一份终局结果（reviewer 的交付物口径不因走哪条面而放松）。
    const parsed = parseEvalOptimizeReviewOutput(only.text);
    expect(parsed.decision).toBe('pass');
    expect(parsed.differences).toEqual([]);
  });

  test('⑳ codex 口径（mission_1798353012567_32 起）：旗标形态 = file-path ⇒ reviewer 也走 schema 面，生产路径传落盘后的 responseSchemaPath', async () => {
    // 机器级依据（真机）：help 原文吃 <FILE>；schema 文件缺席时 codex 自己报「读文件失败」。
    const help = fs.readFileSync(path.join(CODEX_FIX_DIR, 'codex-0.179.0-exec-help.txt'), 'utf8');
    expect(help).toMatch(/--output-schema <FILE>/);
    expect(help).toMatch(/Path to a JSON Schema file/);
    const missingFile = fs.readFileSync(
      path.join(CODEX_FIX_DIR, 'codex-0.179.0-output-schema-missing-file-stderr.txt'),
      'utf8'
    );
    expect(missingFile).toMatch(/Failed to read output schema file/);
    // 声明与真机一致（file-path，不是 inline-schema）。
    expect(createCodexAdapter({}).responseSchemaSupport).toEqual({
      flag: '--output-schema',
      form: 'file-path',
    });
    // ⇒ 口径判定落在 schema 面（装配层的落盘生命周期面已补齐 —— helper 见 schema-file.ts）。
    expect(resolveEvalOptimizeReviewSchemaMode('codex')).toBe('schema');
    // ⇒ 生产路径传**落盘后的文件路径**（内联键不出现；两项同传是契约错配 ⇒ runtime 会拒）。
    const spawns: Array<{ prompt: string; options?: SpawnOptions }> = [];
    const agent = createTaskEvalOptimizeAgent({
      resolveCharacter: (id) => (id === 'reviewer' ? reviewerCharacter('codex') : undefined),
      createTransport: () => ({
        spawn(prompt: string, options?: SpawnOptions): AsyncIterable<TransportEvent> {
          spawns.push({ prompt, options });
          return (async function *(): AsyncGenerator<TransportEvent> {
            yield {
              type: 'message',
              text: JSON.stringify({ decision: 'pass', summary: '守卫齐了', differences: [] }),
            };
            yield { type: 'done', exitCode: 0, text: null, sessionId: null };
          })();
        },
      }),
    });

    const result = await agent.review(reviewInput());

    expect(result.decision).toBe('pass');
    expect(spawns).toHaveLength(1);
    expect(spawns[0]?.options?.responseSchema).toBeUndefined();
    expect(typeof spawns[0]?.options?.responseSchemaPath).toBe('string');
    expect(fs.existsSync(spawns[0]?.options?.responseSchemaPath ?? '')).toBe(false);
    // adapter 装配面：落盘路径原样进 argv（adapter 零 IO，只拼字面量）。
    const args = createCodexAdapter({}).buildArgs('hi', {
      responseSchemaPath: spawns[0]?.options?.responseSchemaPath,
    });
    expect(args[args.indexOf('--output-schema') + 1]).toBe(spawns[0]?.options?.responseSchemaPath);
  });
});

// ============================================================================
// 五、S4（mission_1798353012567_32）：schema 文件生命周期面（codex ⇒ responseSchemaPath）
// ============================================================================

describe('S4 守卫（mission_1798353012567_32）：responseSchema 临时文件生命周期 / codex schema 面', () => {
  // ==========================================================================
  // 一、helper 单测（唯一临时目录 / 0600 / 幂等清理）
  // ==========================================================================

  test('㉕ writeEvalReviewSchemaFile：spawn 前写入、唯一临时目录、目录 0700 + 文件 0600、内容逐字、dispose 幂等', () => {
    const file = writeEvalReviewSchemaFile(EVAL_OPTIMIZE_REVIEW_SCHEMA);
    try {
      // spawn 前：文件已在（同步写完才返回）。
      expect(fs.existsSync(file.path)).toBe(true);
      // 唯一临时目录：路径落在 os.tmpdir() 下、前缀隔离的独立目录里。
      const directory = path.dirname(file.path);
      expect(path.dirname(directory)).toBe(os.tmpdir());
      expect(path.basename(directory)).toMatch(/^stratix-eval-review-schema-/);
      // 权限：目录 0700、文件 0600（不给同机其它用户读）。
      expect(fs.statSync(directory).mode & 0o777).toBe(0o700);
      expect(fs.statSync(file.path).mode & 0o777).toBe(0o600);
      // 内容 = 生产合同逐字（pretty JSON + 尾换行）。
      expect(fs.readFileSync(file.path, 'utf8')).toBe(`${JSON.stringify(EVAL_OPTIMIZE_REVIEW_SCHEMA, null, 2)}\n`);
      // dispose 幂等：删一次没了，再删一次也不抛。
      file.dispose();
      expect(fs.existsSync(file.path)).toBe(false);
      expect(fs.existsSync(directory)).toBe(false);
      expect(() => file.dispose()).not.toThrow();
    } finally {
      file.dispose();
    }
  });

  // ==========================================================================
  // 二、codex reviewer 生产路径：argv 带 --output-schema <FILE> + settle 后文件已清
  // ==========================================================================

  test('㉒ codex reviewer：spawn 前落盘 ⇒ argv 逐字带 --output-schema <路径>；settle 后临时文件已清；内容 = 生产合同', async () => {
    const spawned: Array<{ options?: SpawnOptions; schemaOnDiskAtSpawn: string | null }> = [];
    const agent = createTaskEvalOptimizeAgent({
      resolveCharacter: (id) => (id === 'reviewer' ? reviewerCharacter('codex') : undefined),
      createTransport: () => ({
        spawn(prompt: string, options?: SpawnOptions): AsyncIterable<TransportEvent> {
          // spawn 前已写入：spawn 当下拿到的路径可直接读出生产合同（真读盘，不 mock fs）。
          const schemaPath = options?.responseSchemaPath;
          const schemaOnDiskAtSpawn =
            typeof schemaPath === 'string' && fs.existsSync(schemaPath)
              ? fs.readFileSync(schemaPath, 'utf8')
              : null;
          spawned.push({ options, schemaOnDiskAtSpawn });
          return (async function *(): AsyncGenerator<TransportEvent> {
            yield {
              type: 'message',
              text: JSON.stringify({ decision: 'pass', summary: 'codex schema 面', differences: [] }),
            };
            yield { type: 'done', exitCode: 0, text: null, sessionId: null };
          })();
        },
      }),
    });

    const result = await agent.review(reviewInput());

    expect(result.decision).toBe('pass');
    expect(spawned).toHaveLength(1);
    const options = spawned[0]?.options;
    const schemaPath = options?.responseSchemaPath as string;
    // 两个 schema 键只传其一（inline 键不存在；path 键在）。
    expect(options?.responseSchema).toBeUndefined();
    expect(typeof schemaPath).toBe('string');
    // spawn 前已写入且内容 = 生产合同（spawn 桩里读到的盘上内容）。
    expect(spawned[0]?.schemaOnDiskAtSpawn).toBe(`${JSON.stringify(EVAL_OPTIMIZE_REVIEW_SCHEMA, null, 2)}\n`);
    // adapter 真把它装进 argv（--output-schema <FILE>）。
    const codexAdapter = createCodexAdapter({});
    const args = codexAdapter.buildArgs('hi', { responseSchemaPath: schemaPath });
    expect(args[args.indexOf('--output-schema') + 1]).toBe(schemaPath);
    // settle（review 返回）后文件与目录都已清。
    expect(fs.existsSync(schemaPath)).toBe(false);
    expect(fs.existsSync(path.dirname(schemaPath))).toBe(false);
  });

  // ==========================================================================
  // 三、异常 / 拒收路径也要清（错误面分流：transport 直接抛 vs 事件流 error）
  // ==========================================================================

  test('㉓ codex reviewer 异常路径：transport.spawn 直接抛错（门禁拒收形态）⇒ 临时文件也要清', async () => {
    const agent = createTaskEvalOptimizeAgent({
      resolveCharacter: (id) => (id === 'reviewer' ? reviewerCharacter('codex') : undefined),
      createTransport: () => ({
        spawn(): AsyncIterable<TransportEvent> {
          // 门禁拒收在 runtime 里是**单条 error 事件**；「transport 直接抛错面」用抛错桩复刻
          //   （runAgent 的 catch/finally 对两者都要兜住清理）。
          throw new Error('capability_unsupported（stub）');
        },
      }),
    });

    await expect(agent.review(reviewInput())).rejects.toThrow(/capability_unsupported/);
    // 异常路径：全局临时区不留任何本轮目录。
    expect(
      fs
        .readdirSync(os.tmpdir())
        .filter((name) => name.startsWith('stratix-eval-review-schema-'))
    ).toEqual([]);
  });

  test('㉔ codex reviewer 拒收路径：事件流 error（CLI 非零退出）⇒ 同样清干净', async () => {
    const agent = createTaskEvalOptimizeAgent({
      resolveCharacter: (id) => (id === 'reviewer' ? reviewerCharacter('codex') : undefined),
      createTransport: () => ({
        spawn(): AsyncIterable<TransportEvent> {
          return (async function *(): AsyncGenerator<TransportEvent> {
            yield { type: 'done', exitCode: 2, text: null, sessionId: null };
          })();
        },
      }),
    });

    await expect(agent.review(reviewInput())).rejects.toThrow('CLI 非零退出：2');
    expect(
      fs
        .readdirSync(os.tmpdir())
        .filter((name) => name.startsWith('stratix-eval-review-schema-'))
    ).toEqual([]);
  });

  // ==========================================================================
  // 四、无 schema 旗标的执行体：判定不变、capability 门禁不变
  // ==========================================================================

  test('㉖ dsh reviewer：未接线 ⇒ 判定 strict-json、生产路径零 schema 键、capability 门禁照旧拒收', async () => {
    // 判定不变（S3 既有口径）。
    expect(resolveEvalOptimizeReviewSchemaMode('dsh')).toBe('strict-json');
    const spawns: Array<{ prompt: string; options?: SpawnOptions }> = [];
    const agent = createTaskEvalOptimizeAgent({
      resolveCharacter: (id) => (id === 'reviewer' ? reviewerCharacter('dsh') : undefined),
      createTransport: () => ({
        spawn(prompt: string, options?: SpawnOptions): AsyncIterable<TransportEvent> {
          spawns.push({ prompt, options });
          return (async function *(): AsyncGenerator<TransportEvent> {
            yield {
              type: 'message',
              text: JSON.stringify({ decision: 'pass', summary: '守卫齐了', differences: [] }),
            };
            yield { type: 'done', exitCode: 0, text: null, sessionId: null };
          })();
        },
      }),
    });

    const result = await agent.review(reviewInput());

    expect(result.decision).toBe('pass');
    expect(spawns).toHaveLength(1);
    expect(spawns[0]?.options?.responseSchema).toBeUndefined();
    expect(spawns[0]?.options?.responseSchemaPath).toBeUndefined();
    // capability 门禁照旧（未接线 + 调用方硬要 schema ⇒ 单条 error，工厂零调用）。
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
});

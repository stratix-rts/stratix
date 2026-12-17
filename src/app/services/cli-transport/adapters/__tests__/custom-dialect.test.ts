/**
 * 文件职责：**P1-4 自定义 agent 方言扩展**守卫测试（task_1797536868062_19）——
 *   stdinPayload / responseSchema / watchdogTimeoutMs 三个可选能力声明的行为证据，
 *   以及**未声明路径逐字不变**的回归钉子（旧基线一个字节都不许漂）。
 * 口径：
 *   1. 未声明：argv / capability 描述与旧版逐字同形（新字段一律缺席，不加键）；
 *   2. stdin 声明：prompt 从 argv 移除、载荷进 RenderedCustomRun.stdinPayload
 *      （真 stdin 注入在泵侧，本任务不接线 —— 这里钉的是渲染层语义）；
 *   3. schema 声明：adapter **不**暴露 responseSchemaSupport（R4 纠偏：R3 那个假旗标已删）、
 *      argv 不加旗标、parseLine 校验整段 —— 违例返回 error 事件（code=cli_error，绝不抛：safeParse 吞抛错）；
 *   4. watchdog：clamp 口径（默认 5000、下限 1、上限 60000）。
 * 真数据：全部直接调被测纯函数 / 工厂（零 mock —— 被 IO 的面在 runtime 层另有测试）。
 */

import {
  describeCustomAdapterCapability,
  createCustomAdapter,
  renderCustomRunArgv,
  resolveCustomWatchdogTimeoutMs,
  type CustomAgentAdapterSpec,
} from '../custom';
import type { CliAdapter, SpawnOptions, TransportEvent } from '../../transport';
import { CUSTOM_AGENT_WATCHDOG_DEFAULT_MS, CUSTOM_AGENT_WATCHDOG_MAX_MS } from '../../../../../core/custom-agent';

/** 未声明路径的基线 spec（与 capability 契约测试同一形状：id / 模板 / 解析器三件套）。 */
function plainSpec(overrides: Partial<CustomAgentAdapterSpec> = {}): CustomAgentAdapterSpec {
  return {
    id: 'probe-check',
    runCmdTemplate: 'echo {prompt}',
    outputParser: 'json',
    ...overrides,
  };
}

/** 未声明路径 capability 的旧逐字基线（四条 notes 一字不改）。 */
function legacyCapability(adapter: CliAdapter): Record<string, unknown> {
  return {
    kind: adapter.kind,
    binary: adapter.binary,
    streaming: 'plain-text',
    schema: 'unsupported',
    resume: 'none',
    cancel: 'local-kill',
    steer: 'none',
    notes: [
      `自定义注册「probe-check」：输出解析器 json，整段收下（无逐行事件）。`,
      'resume=none：buildArgs 忽略 sessionId（自定义段无会话语义）。',
      'schema=unsupported：模板由注册方自定义，仓内不认任何 schema 旗标。',
      'cancel=本地 killTree；steer=无。',
    ],
  };
}

describe('task_1797536868062_19 custom dialect：未声明路径逐字不变', () => {
  it('renderCustomRunArgv 双参旧形态：产物逐字同形（无 stdinPayload 键）', () => {
    const rendered = renderCustomRunArgv('myagent ask {prompt} --json', '你好 世界');
    expect(rendered).toEqual({ binary: 'myagent', args: ['ask', '你好 世界', '--json'] });
    expect('stdinPayload' in rendered).toBe(false);
  });

  it('buildArgs：prompt 单元素；sessionId 被忽略（无会话语义不变）', () => {
    const adapter = createCustomAdapter(plainSpec());
    // 模板 `echo {prompt}`：binary='echo'（首段首 token），prompt 占占位符位（首参）。
    expect(adapter.buildArgs('你好 世界')).toEqual(['你好 世界']);
    expect(adapter.buildArgs('你好 世界', { sessionId: 'sess-1' } as SpawnOptions)).toEqual([
      '你好 世界',
    ]);
  });

  it('describeCustomAdapterCapability：旧返回逐字（五等级 + 四条 notes，新字段缺席）', () => {
    const adapter = createCustomAdapter(plainSpec());
    expect(describeCustomAdapterCapability(adapter, plainSpec())).toEqual(legacyCapability(adapter));
    const cap = describeCustomAdapterCapability(adapter, plainSpec());
    expect('stdinPayload' in cap).toBe(false);
    expect('responseSchemaDeclared' in cap).toBe(false);
    expect('watchdogTimeoutMs' in cap).toBe(false);
  });

  it('未声明 schema ⇒ adapter 不暴露 responseSchemaSupport；parseLine 走旧 json 路径', () => {
    const adapter = createCustomAdapter(plainSpec());
    expect('responseSchemaSupport' in adapter).toBe(false);
    const events = adapter.parseLine(JSON.stringify({ answer: 'ok' })) as readonly TransportEvent[];
    expect(events).toEqual([]);
  });
});

describe('task_1797536868062_19 custom dialect：stdinPayload 声明', () => {
  it('渲染：prompt 从 argv 移除，载荷进 stdinPayload 字段', () => {
    const rendered = renderCustomRunArgv('myagent ask {prompt} --json', '你好 世界', {
      stdinPayload: true,
    });
    expect(rendered).toEqual({
      binary: 'myagent',
      args: ['ask', '--json'],
      stdinPayload: '你好 世界',
    });
  });

  it('buildArgs：argv 不含 prompt 字面量（载荷不进 argv 是硬口径）', () => {
    const adapter = createCustomAdapter(plainSpec({ stdinPayload: true }));
    // 模板 `echo {prompt}` 占位符在首段尾 ⇒ prompt 移除后 argv 为空数组。
    const args = adapter.buildArgs('secret-prompt-载荷');
    expect(args).toEqual([]);
    expect(args.join(' ')).not.toContain('secret-prompt-载荷');
  });

  it('capability：stdinPayload=on 记进新字段与 notes；五等级与旧基线一致', () => {
    const spec = plainSpec({ stdinPayload: true });
    const adapter = createCustomAdapter(spec);
    const cap = describeCustomAdapterCapability(adapter, spec);
    expect(cap.streaming).toBe('plain-text');
    expect(cap.resume).toBe('none');
    expect(cap.cancel).toBe('local-kill');
    expect(cap.steer).toBe('none');
    expect(cap.schema).toBe('unsupported'); // stdin 声明不动 schema 等级
    expect(cap.stdinPayload).toBe(true);
    expect(cap.notes.some((note) => note.includes('stdinPayload=on'))).toBe(true);
  });
});

describe('task_1797536868062_19 custom dialect：responseSchema 声明', () => {
  const schema = {
    type: 'object',
    properties: { answer: { type: 'string' } },
    required: ['answer'],
  };

  it('buildArgs：argv 不加 --output-schema 旗标（校验在 adapter 侧，声明不改 argv）', () => {
    const adapter = createCustomAdapter(plainSpec({ responseSchema: schema }));
    // 模板 `echo {prompt}`：prompt 占首参（占位符在首段尾）。
    const args = adapter.buildArgs('hi');
    expect(args).toEqual(['hi']);
    expect(args).not.toContain('--output-schema');
  });

  it('adapter 声明 stdinPayloadSource=prompt（runtime 据此把 prompt 交给进程工厂）', () => {
    const adapter = createCustomAdapter(plainSpec({ stdinPayload: true }));
    expect(adapter.stdinPayloadSource).toBe('prompt');
    // 未声明 ⇒ 字段缺席（prompt 照旧进 argv，既有行为逐字不变）。
    const plain = createCustomAdapter(plainSpec());
    expect('stdinPayloadSource' in plain).toBe(false);
    expect(plain.stdinPayloadSource).toBeUndefined();
  });

  it('adapter 声明 watchdogTimeoutMs（clamp 后值）；未声明 ⇒ 字段缺席', () => {
    expect(createCustomAdapter(plainSpec({ watchdogTimeoutMs: 1200 })).watchdogTimeoutMs).toBe(1200);
    expect(createCustomAdapter(plainSpec({ watchdogTimeoutMs: 999999 })).watchdogTimeoutMs).toBe(
      CUSTOM_AGENT_WATCHDOG_MAX_MS
    );
    const plain = createCustomAdapter(plainSpec());
    expect('watchdogTimeoutMs' in plain).toBe(false);
    expect(plain.watchdogTimeoutMs).toBeUndefined();
  });

  it('adapter **不**暴露 responseSchemaSupport（本地校验 ≠ CLI 旗标能力；R4 纠偏）', () => {
    const adapter = createCustomAdapter(plainSpec({ responseSchema: schema }));
    // R3 曾在这里挂过一个假的 { flag: '--output-schema' }，但 argv 里并没有那个旗标
    //   ⇒ 声明即代码事实的铁律被破了 ⇒ R4 删除（不假装接线）。
    expect('responseSchemaSupport' in adapter).toBe(false);
    expect(adapter.responseSchemaSupport).toBeUndefined();
  });

  it('parseLine（json）：合法输出照旧走 parseCustomJsonOutput（返 []，语义不变）', () => {
    const adapter = createCustomAdapter(plainSpec({ responseSchema: schema }));
    expect(adapter.parseLine(JSON.stringify({ answer: 'ok' }))).toEqual([]);
  });

  it('parseLine（json）：违例返回 error 事件（cli_error，绝不抛）', () => {
    const adapter = createCustomAdapter(plainSpec({ responseSchema: schema }));
    const events = adapter.parseLine(JSON.stringify({ answer: 42 }));
    expect(events).toHaveLength(1);
    const [event] = events;
    expect(event).toMatchObject({ type: 'error', code: 'cli_error' });
    expect(String((event as { message?: unknown }).message)).toContain('$.answer');
  });

  it('parseLine：整段非 JSON 也返回 error 事件（不上送垃圾文本）', () => {
    const adapter = createCustomAdapter(plainSpec({ responseSchema: schema }));
    const events = adapter.parseLine('这不是 JSON');
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: 'error', code: 'cli_error' });
  });

  it('parseLine（plain + schema）：合法整段作为 message 上送；违例返回 error', () => {
    const adapter = createCustomAdapter(plainSpec({ outputParser: 'plain', responseSchema: schema }));
    const good = adapter.parseLine(JSON.stringify({ answer: 'ok' }));
    expect(good).toEqual([{ type: 'message', text: JSON.stringify({ answer: 'ok' }) }]);
    const bad = adapter.parseLine('{"other":1}');
    expect(bad).toHaveLength(1);
    expect(bad[0]).toMatchObject({ type: 'error', code: 'cli_error' });
  });

  it('capability：schema=wired + responseSchemaDeclared；其余等级不变', () => {
    const spec = plainSpec({ responseSchema: schema });
    const adapter = createCustomAdapter(spec);
    const cap = describeCustomAdapterCapability(adapter, spec);
    expect(cap.schema).toBe('wired');
    expect(cap.responseSchemaDeclared).toBe(true);
    expect(cap.notes.some((note) => note.includes('schema=wired'))).toBe(true);
    expect('stdinPayload' in cap).toBe(false);
    expect('watchdogTimeoutMs' in cap).toBe(false);
  });

  it('capability 口径：schema=wired 指的是**注册行本地校验**，不是 CLI 旗标能力（两条能力不许混用）', () => {
    const spec = plainSpec({ responseSchema: schema });
    const cap = describeCustomAdapterCapability(createCustomAdapter(spec), spec);
    const schemaNote = cap.notes.find((note) => note.includes('schema=wired'));
    expect(schemaNote).toBeDefined();
    expect(schemaNote).toContain('本地校验');
    expect(schemaNote).toContain('不是');
    expect(schemaNote).toContain('SpawnOptions.responseSchema');
  });
});

describe('task_1797536868062_19 custom dialect：watchdogTimeoutMs 声明', () => {
  it('resolveCustomWatchdogTimeoutMs：未声明 → 默认；clamp 口径（下限 1 / 上限 60000）', () => {
    expect(resolveCustomWatchdogTimeoutMs(plainSpec())).toBe(CUSTOM_AGENT_WATCHDOG_DEFAULT_MS);
    expect(CUSTOM_AGENT_WATCHDOG_DEFAULT_MS).toBe(5000);
    expect(resolveCustomWatchdogTimeoutMs(plainSpec({ watchdogTimeoutMs: 12000 }))).toBe(12000);
    expect(resolveCustomWatchdogTimeoutMs(plainSpec({ watchdogTimeoutMs: 0.5 }))).toBe(1);
    expect(resolveCustomWatchdogTimeoutMs(plainSpec({ watchdogTimeoutMs: 60001 }))).toBe(
      CUSTOM_AGENT_WATCHDOG_MAX_MS
    );
    expect(resolveCustomWatchdogTimeoutMs(plainSpec({ watchdogTimeoutMs: 999999 }))).toBe(
      CUSTOM_AGENT_WATCHDOG_MAX_MS
    );
    expect(CUSTOM_AGENT_WATCHDOG_MAX_MS).toBe(60000);
  });

  it('capability：watchdogTimeoutMs 记 clamp 后值 + notes 口径行', () => {
    const spec = plainSpec({ watchdogTimeoutMs: 600000 });
    const adapter = createCustomAdapter(spec);
    const cap = describeCustomAdapterCapability(adapter, spec);
    expect(cap.watchdogTimeoutMs).toBe(60000);
    expect(cap.notes.some((note) => note.includes('watchdog=60000ms'))).toBe(true);
  });
});

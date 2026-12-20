/**
 * 文件职责：**P1 第 4 条「四面开放」的声明式 dialect 契约测试**
 *   （@since task_1797729270906_42）—— custom.ts 四面能力（会话续接 / stdin / response schema /
 *   权限面）「**声明 → 放行；未声明 → 拒**」的机器可断言契约。
 *
 * ============ 契约来源 ============
 * docs/AGENT-COMPAT.md P1 第 4 条：「扩展 custom.ts 的声明式 dialect，但仍不经 shell；
 *   会话、stdin、schema、权限均按 capability 开放。」
 * 面的口径（四面各一组「放行 / 拒」用例，零真 spawn —— 纯函数 + adapter 实例直调）：
 *   面① session：声明 `{ kind: 'resume-flag', flag }` ⇒ buildArgs 把 `<flag> <sessionId>`
 *     成对追加进 argv（本轮带非空 id 时）；未声明 ⇒ 探针 sessionId 不进 argv（基线逐字），
 *     且实例暴露结构化能力拒（capability_unsupported）；
 *   面② stdin：声明 `stdinPayload: true` ⇒ stdinPayloadSource='prompt' + renderCustomRunArgv
 *     把 prompt 移出 argv（P1-4 已接线并有真管道证据）；未声明 ⇒ 键缺席 + prompt 照旧进 argv；
 *   面③ schema：声明 responseSchema ⇒ parseLine 本地校验（违例 → error 事件）+ 等级 wired +
 *     responseSchemaDeclared；未声明 ⇒ 旧解析路径 + 等级 unsupported + 结构化拒。
 *     **R4 铁律再次钉死：本地校验 ≠ CLI 旗标能力** —— 即使声明了 responseSchema，
 *     adapter 也**不许**出现 responseSchemaSupport（探针 argv 与声明都不含旗标）；
 *   面④ permission：声明词表内 mode ⇒ capability 记口径 + 词表守卫放行；未声明 ⇒ 无
 *     notes 行 + 结构化拒（本仓不注入权限旗标 —— 权限执行归 CLI 本体，面④是「如实记账」面）。
 *
 * 证据纪律：夹具（__fixtures__/task-1797729270906_42/）只作 **artifact 实读**
 *   （manifest 投影的 evidence 引用真实性 + 期望字面量出处），测试本体**零真 spawn**
 *   （真 spawn 的面②管道证据在 custom-p1-4-wiring.test.ts，P1-4 已收）。
 * 基线纪律：未声明路径的 capability 五等级 + 四条 notes 与 custom-dialect.test.ts 的
 *   旧逐字基线互证（那份用 toEqual 钉死整形状；本份再核 resume/schema 等级与 notes 串）。
 */

import * as fs from 'fs';
import * as path from 'path';

import { ADAPTER_CAPABILITY_UNSUPPORTED_CODE } from '../../transport';
import { createCustomAdapter, describeCustomAdapterCapability } from '../custom';
import {
  CUSTOM_ADAPTER_CAPABILITY_UNSUPPORTED_CODE,
  assertCustomPermissionDeclared,
  assertCustomSchemaDeclared,
  assertCustomSessionDeclared,
  assertCustomStdinDeclared,
  customCapabilityFacesDeclared,
  customSessionResumeNote,
  renderCustomRunArgv,
  renderCustomSessionArgv,
  resolveCustomSessionFlag,
} from '../custom';
import { deriveCustomCapabilityFacts, verifyCustomCapabilityConsistency } from '../capability-registry';
import { projectCustomManifestCapabilities } from '../../manifest';
import { CUSTOM_PERMISSION_MODES } from '../custom';
import type { CliAdapter, SpawnOptions, TransportEvent } from '../../transport';
import type { CustomAdapterCapability } from '../capability';

/** 本任务夹具目录（artifact 实读 —— evidence 引用真实性）。 */
const FIXTURES_DIR = path.resolve(__dirname, '../__fixtures__/task-1797729270906_42');

/** 读一个夹具文件（存在性 + 内容实读；不执行）。 */
const readFixture = (name: string): string => fs.readFileSync(path.join(FIXTURES_DIR, name), 'utf-8');

/** 面③ schema 样例（与 fixture 期望文档同源）。 */
const SCHEMA = {
  type: 'object',
  properties: {
    text: { type: 'string' },
    confidence: { type: 'number' },
  },
  required: ['text'],
} as const;

/** 基础 spec（未声明四面 —— 基线形状）。 */
function plainSpec(overrides: Record<string, unknown> = {}): Parameters<typeof createCustomAdapter>[0] {
  return {
    id: 'probe-check',
    runCmdTemplate: 'probe ask {prompt}',
    outputParser: 'json',
    ...overrides,
  } as Parameters<typeof createCustomAdapter>[0];
}

/** 错误事件的断言形状（结构化能力拒）。 */
function expectCapabilityError(event: unknown, face: string): void {
  expect(event).toMatchObject({
    type: 'error',
    code: 'cli_error',
    adapterCapability: ADAPTER_CAPABILITY_UNSUPPORTED_CODE,
  });
  const message = (event as TransportEvent & { message?: string }).message ?? '';
  expect(message).toContain('capability_unsupported');
  expect(message).toContain(face);
}

describe('四面门禁纯函数：每面一个，声明 → 放行；未声明 → 结构化拒', () => {
  it('拒码字面量双源互证：custom.ts 与 transport.ts 是同一个 capability_unsupported', () => {
    expect(CUSTOM_ADAPTER_CAPABILITY_UNSUPPORTED_CODE).toBe(ADAPTER_CAPABILITY_UNSUPPORTED_CODE);
    expect(ADAPTER_CAPABILITY_UNSUPPORTED_CODE).toBe('capability_unsupported');
  });

  it('面① session：未声明 → 拒（capability_unsupported）；声明 → 放行（探针无 id 也放行）', () => {
    const undeclared = plainSpec();
    const gate = assertCustomSessionDeclared(undeclared);
    expect(gate.ok).toBe(false);
    if (!gate.ok) expectCapabilityError(gate.error, 'session');

    const declared = plainSpec({ session: { kind: 'resume-flag', flag: '--resume' } });
    expect(assertCustomSessionDeclared(declared, 'sess-1')).toEqual({ ok: true });
    // 门禁只认声明 —— 不因「本轮没带 id」而拒（id 缺席是首轮常态，不是能力缺失）。
    expect(assertCustomSessionDeclared(declared)).toEqual({ ok: true });
  });

  it('面② stdin：未声明 → 拒；声明（stdinPayload: true）→ 放行', () => {
    const gate = assertCustomStdinDeclared(plainSpec());
    expect(gate.ok).toBe(false);
    if (!gate.ok) expectCapabilityError(gate.error, 'stdin');
    expect(assertCustomStdinDeclared(plainSpec({ stdinPayload: true }))).toEqual({ ok: true });
  });

  it('面③ schema：未声明 → 拒；声明（responseSchema）→ 放行', () => {
    const gate = assertCustomSchemaDeclared(plainSpec());
    expect(gate.ok).toBe(false);
    if (!gate.ok) expectCapabilityError(gate.error, 'schema');
    expect(assertCustomSchemaDeclared(plainSpec({ responseSchema: SCHEMA }))).toEqual({ ok: true });
  });

  it('面④ permission：未声明 → 拒；声明词表内 mode → 放行；词表外 → 拒（不认形近词）', () => {
    const gate = assertCustomPermissionDeclared(plainSpec());
    expect(gate.ok).toBe(false);
    if (!gate.ok) expectCapabilityError(gate.error, 'permission');

    for (const mode of CUSTOM_PERMISSION_MODES) {
      expect(assertCustomPermissionDeclared(plainSpec({ permission: { mode } }))).toEqual({ ok: true });
    }
    // 词表外（形近词 / 脏值）不认 —— fail closed。
    expect(
      assertCustomPermissionDeclared(plainSpec({ permission: { mode: 'Scoped-Allow' } })).ok
    ).toBe(false);
    expect(assertCustomPermissionDeclared(plainSpec({ permission: { mode: 'yolo' } })).ok).toBe(false);
  });

  it('齐备性投影与四个门禁同源（customCapabilityFacesDeclared 不重述判定）', () => {
    const undeclared = customCapabilityFacesDeclared(plainSpec());
    expect(undeclared).toEqual({ session: false, stdin: false, schema: false, permission: false });

    const all = customCapabilityFacesDeclared(
      plainSpec({
        session: { kind: 'resume-flag', flag: '--resume' },
        stdinPayload: true,
        responseSchema: SCHEMA,
        permission: { mode: 'scoped-allow' },
      })
    );
    expect(all).toEqual({ session: true, stdin: true, schema: true, permission: true });
  });
});

describe('面① session：声明 → 透传；未声明 → 基线逐字（探针 sessionId 不进 argv）', () => {
  const SESSION = { kind: 'resume-flag', flag: '--resume' } as const;

  it('声明：buildArgs 把 <flag> <sessionId> 成对追加；首轮无 id 不加旗标', () => {
    const adapter = createCustomAdapter(plainSpec({ session: SESSION }));
    expect(adapter.buildArgs('任务文本', { sessionId: 'sess-42' } as SpawnOptions)).toEqual([
      'ask',
      '任务文本',
      '--resume',
      'sess-42',
    ]);
    // 首轮（无 id）：不加旗标、不加空串 —— argv 与基线形状一致。
    expect(adapter.buildArgs('任务文本')).toEqual(['ask', '任务文本']);
    expect(adapter.buildArgs('任务文本', { sessionId: '' } as SpawnOptions)).toEqual([
      'ask',
      '任务文本',
    ]);
  });

  it('声明：空串 id / 非 id 的探针 —— 成对语义保持（旗标后必然跟值）', () => {
    const spec = plainSpec({ session: SESSION });
    const args = renderCustomSessionArgv(spec, ['base'], 'sess-x');
    expect(args).toEqual(['base', '--resume', 'sess-x']);
    expect(renderCustomSessionArgv(spec, ['base'], '')).toEqual(['base']);
    expect(renderCustomSessionArgv(spec, ['base'], undefined)).toEqual(['base']);
    // 纯渲染函数与 adapter.buildArgs 同一份口径（单一真相）。
    expect(createCustomAdapter(spec).buildArgs('base', { sessionId: 'sess-x' } as SpawnOptions)).toEqual([
      'ask',
      'base',
      '--resume',
      'sess-x',
    ]);
  });

  it('未声明：探针 sessionId 不进 argv（基线逐字）；实例暴露 sessionGate 结构化拒', () => {
    const spec = plainSpec();
    const adapter = createCustomAdapter(spec);
    expect(adapter.buildArgs('任务文本', { sessionId: 'sess-42' } as SpawnOptions)).toEqual([
      'ask',
      '任务文本',
    ]);
    expect(adapter.buildArgs('任务文本')).toEqual(['ask', '任务文本']);
    // 实例自守卫键：只挂在未声明实例上（声明 ⇒ 无此键）。
    const gate = (adapter as CliAdapter & { sessionGate?: { ok: boolean; error?: unknown } }).sessionGate;
    expect(gate?.ok).toBe(false);
    expectCapabilityError(gate?.error, 'session');
    const declaredAdapter = createCustomAdapter(plainSpec({ session: SESSION }));
    expect('sessionGate' in declaredAdapter).toBe(false);
  });

  it('capability：声明 → resume=session-id-flag + sessionFlag 键 + 透传 notes；未声明 → 旧逐字', () => {
    const declared = describeCustomAdapterCapability(
      createCustomAdapter(plainSpec({ session: SESSION })),
      plainSpec({ session: SESSION })
    );
    expect(declared.resume).toBe('session-id-flag');
    // sessionFlag 是 @since task_1797729270906_42 新增的可选键（capability 形状禁改 ⇒ 投影直读）。
    expect((declared as CustomAdapterCapability & { sessionFlag?: string }).sessionFlag).toBe('--resume');
    expect(declared.notes.some((note) => note.includes('session=resume-flag'))).toBe(true);
    // notes 行单一真相：声明路径的 resume 行与 customSessionResumeNote 输出一致。
    expect(declared.notes).toContain(customSessionResumeNote(plainSpec({ session: SESSION })));

    const undeclared = describeCustomAdapterCapability(createCustomAdapter(plainSpec()), plainSpec());
    expect(undeclared.resume).toBe('none');
    expect('sessionFlag' in undeclared).toBe(false);
    // 旧逐字基线 resume 行（custom-dialect.test.ts 同串）。
    expect(undeclared.notes).toContain('resume=none：buildArgs 忽略 sessionId（自定义段无会话语义）。');
    expect(resolveCustomSessionFlag(plainSpec())).toBeNull();
    expect(resolveCustomSessionFlag(plainSpec({ session: SESSION }))).toBe('--resume');
  });
});

describe('面② stdin：声明 → 管道接线；未声明 → prompt 照旧进 argv（键缺席）', () => {
  it('声明：stdinPayloadSource=prompt + renderCustomRunArgv 把 prompt 移出 argv', () => {
    const spec = plainSpec({ stdinPayload: true, runCmdTemplate: 'probe ask {prompt} --json' });
    const adapter = createCustomAdapter(spec);
    expect(adapter.stdinPayloadSource).toBe('prompt');
    const rendered = renderCustomRunArgv(spec.runCmdTemplate, '载荷文本', { stdinPayload: true });
    expect(rendered.stdinPayload).toBe('载荷文本');
    expect(rendered.args.join(' ')).not.toContain('载荷文本');
    expect(adapter.buildArgs('载荷文本')).toEqual(['ask', '--json']);
  });

  it('未声明：stdinPayloadSource 键缺席 + prompt 照旧进 argv + 门禁拒', () => {
    const adapter = createCustomAdapter(plainSpec());
    expect('stdinPayloadSource' in adapter).toBe(false);
    expect(adapter.buildArgs('载荷文本')).toEqual(['ask', '载荷文本']);
    expect(assertCustomStdinDeclared(plainSpec()).ok).toBe(false);
  });
});

describe('面③ schema：声明 → parseLine 本地校验；未声明 → 旧路径；旗标能力恒不声明（R4）', () => {
  it('声明：违例 → error 事件（含违例描述）；合规 → 提取 .text；等级 wired + responseSchemaDeclared', () => {
    const spec = plainSpec({ responseSchema: SCHEMA });
    const adapter = createCustomAdapter(spec);

    // 违例（fixture schema-target.js bad 样例的期望文档）。
    const bad = adapter.parseLine('{"text":123,"confidence":"high"}') as readonly TransportEvent[];
    expect(bad).toHaveLength(1);
    expect(bad[0]).toMatchObject({ type: 'error', code: 'cli_error' });
    expect((bad[0] as TransportEvent & { message?: string }).message).toContain('response schema');

    // 合规（fixture schema-target.js good 样例的期望文档）。
    const good = adapter.parseLine('{"text":"ok","confidence":0.9}') as readonly TransportEvent[];
    expect(good).toEqual([{ type: 'message', text: 'ok' }]);

    const cap = describeCustomAdapterCapability(adapter, spec);
    expect(cap.schema).toBe('wired');
    expect(cap.responseSchemaDeclared).toBe(true);
    // R4 铁律：本地校验 ≠ CLI 旗标能力 —— adapter 不许出现 responseSchemaSupport。
    expect('responseSchemaSupport' in adapter).toBe(false);
    expect(adapter.buildArgs('x')).not.toContain('--output-schema');
  });

  it('未声明：旧 json 解析路径 + 等级 unsupported + 门禁拒', () => {
    const spec = plainSpec();
    const adapter = createCustomAdapter(spec);
    // parseCustomJsonOutput：.text 提取（fixture 文档形状）。
    expect(adapter.parseLine('{"text":"fresh","argv":[]}')).toEqual([{ type: 'message', text: 'fresh' }]);
    const cap = describeCustomAdapterCapability(adapter, spec);
    expect(cap.schema).toBe('unsupported');
    expect('responseSchemaDeclared' in cap).toBe(false);
    expect(assertCustomSchemaDeclared(spec).ok).toBe(false);
  });
});

describe('面④ permission：声明 → capability 记账 + 词表守卫；未声明 → 无权限面', () => {
  it('声明：notes 记 permission=<mode> 口径 + note 透传 + capability 键；argv 不被注入任何权限旗标', () => {
    const spec = plainSpec({
      runCmdTemplate: 'probe ask {prompt}',
      permission: { mode: 'scoped-allow', note: '子代理只读' },
    });
    const adapter = createCustomAdapter(spec);
    const cap = describeCustomAdapterCapability(adapter, spec);
    const note = cap.notes.find((line) => line.includes('permission='));
    expect(note).toBeDefined();
    expect(note).toContain('scoped-allow');
    expect(note).toContain('子代理只读');
    expect(note).toContain('不代注入');
    expect((cap as CustomAdapterCapability & { permission?: string }).permission).toBe('scoped-allow');
    // 面④是记账面：本仓不代注入权限旗标 —— argv 与未声明路径逐字同形（权限执行归 CLI 本体）。
    expect(adapter.buildArgs('任务文本')).toEqual(['ask', '任务文本']);
  });

  it('未声明：无 permission notes 行 + 无 capability 键 + 门禁拒', () => {
    const spec = plainSpec();
    const cap = describeCustomAdapterCapability(createCustomAdapter(spec), spec);
    expect(cap.notes.some((line) => line.includes('permission='))).toBe(false);
    expect('permission' in cap).toBe(false);
    expect(assertCustomPermissionDeclared(spec).ok).toBe(false);
  });

  it('词表：三档齐全且语义互斥（对齐 docs §7.3 的 permissionMode）', () => {
    expect(CUSTOM_PERMISSION_MODES).toEqual(['deny', 'ask', 'scoped-allow']);
    expect(new Set(CUSTOM_PERMISSION_MODES).size).toBe(CUSTOM_PERMISSION_MODES.length);
  });
});

describe('声明 ↔ 代码一致性（capability-registry 反推）+ manifest 五值投影', () => {
  const SESSION = { kind: 'resume-flag', flag: '--resume' } as const;

  it('deriveCustomCapabilityFacts：声明 ⇒ 探针 sessionId 真进 argv 且旗标一致；未声明 ⇒ 不进', () => {
    const declaredSpec = plainSpec({ session: SESSION });
    const declaredFacts = deriveCustomCapabilityFacts(createCustomAdapter(declaredSpec), declaredSpec);
    expect(declaredFacts.resume).toBe('session-id-flag');
    expect(declaredFacts.resumeFlag).toBe('--resume');
    expect(declaredFacts.facesDeclared).toEqual({
      session: true,
      stdin: false,
      schema: false,
      permission: false,
    });

    const undeclaredSpec = plainSpec();
    const undeclaredFacts = deriveCustomCapabilityFacts(
      createCustomAdapter(undeclaredSpec),
      undeclaredSpec
    );
    expect(undeclaredFacts.resume).toBe('none');
    expect(undeclaredFacts.resumeFlag).toBeNull();
  });

  it('verifyCustomCapabilityConsistency：声明/未声明两侧都 ok；人为破坏 ⇒ problems 非空', () => {
    const declaredSpec = plainSpec({
      session: SESSION,
      stdinPayload: true,
      responseSchema: SCHEMA,
      permission: { mode: 'ask' },
    });
    expect(verifyCustomCapabilityConsistency(createCustomAdapter(declaredSpec), declaredSpec)).toEqual({
      ok: true,
      problems: [],
    });
    const undeclaredSpec = plainSpec();
    expect(verifyCustomCapabilityConsistency(createCustomAdapter(undeclaredSpec), undeclaredSpec)).toEqual({
      ok: true,
      problems: [],
    });
    // 破坏检测：声明与代码事实背离（spec 声明了 flag，adapter 是未声明实例）⇒ 红。
    const broken = verifyCustomCapabilityConsistency(createCustomAdapter(plainSpec()), {
      ...plainSpec(),
      session: SESSION,
    });
    expect(broken.ok).toBe(false);
    expect(broken.problems.length).toBeGreaterThan(0);
  });

  it('projectCustomManifestCapabilities：五值证据状态 —— 声明面 verified/documented，未声明面 unsupported', () => {
    const declared = projectCustomManifestCapabilities(
      plainSpec({
        session: SESSION,
        stdinPayload: true,
        responseSchema: SCHEMA,
        permission: { mode: 'scoped-allow', note: '只读' },
      })
    );
    expect(declared.session.status).toBe('verified');
    expect(declared.session.evidence).toContain(
      'src/app/services/cli-transport/adapters/__tests__/custom-p1-four-faces.test.ts'
    );
    expect(declared.stdin.status).toBe('verified');
    expect(declared.stdin.evidence).toContain(
      'src/app/services/cli-transport/__tests__/custom-p1-4-wiring.test.ts'
    );
    expect(declared.schema.status).toBe('documented');
    expect(declared.schema.note).toContain('本地');
    expect(declared.permission.status).toBe('documented');
    expect(declared.permission.note).toContain('scoped-allow');

    const undeclared = projectCustomManifestCapabilities(plainSpec());
    expect(undeclared.session.status).toBe('unsupported');
    expect(undeclared.stdin.status).toBe('unsupported');
    expect(undeclared.schema.status).toBe('unsupported');
    expect(undeclared.permission.status).toBe('unsupported');
    expect(undeclared.session.note).toContain('忽略 sessionId');
  });

  it('evidence 引用真实性：投影里的每个文件引用都在仓内 fs 存在', () => {
    const claims = projectCustomManifestCapabilities(
      plainSpec({
        session: SESSION,
        stdinPayload: true,
        responseSchema: SCHEMA,
        permission: { mode: 'deny' },
      })
    );
    // __dirname = src/app/services/cli-transport/adapters/__tests__ ⇒ 上 6 级 = 仓根。
    const repoRoot = path.resolve(__dirname, '../../../../../../');
    const refs = new Set<string>();
    for (const claim of [claims.session, claims.stdin, claims.schema, claims.permission]) {
      for (const ref of claim.evidence ?? []) refs.add(ref);
    }
    expect(refs.size).toBeGreaterThan(0);
    for (const ref of refs) {
      expect(fs.existsSync(path.join(repoRoot, ref))).toBe(true);
    }
  });

  it('夹具 artifact 实读（不执行）：四个证据脚本 + 注册清单在仓内且含锚点字面量', () => {
    expect(readFixture('argv-echo.js')).toContain('process.argv.slice(2)');
    expect(readFixture('stdin-json-echo.js')).toContain('process.stdin.on("end"');
    expect(readFixture('schema-target.js')).toContain('"text": 123, "confidence": "high"');
    expect(readFixture('permission-probe.js')).toContain('args.indexOf("--permission")');
    expect(JSON.parse(readFixture('manifest.json'))).toEqual({ id: 'probe-check' });
  });

  it('schema 夹具期望字面量与面③断言同源（bad 文档确会违例 / good 文档确会通过）', () => {
    const badFixture = readFixture('schema-target.js');
    expect(badFixture).toContain('"text": 123, "confidence": "high"');
    const adapter = createCustomAdapter(plainSpec({ responseSchema: SCHEMA }));
    expect(
      (adapter.parseLine('{"text":123,"confidence":"high"}') as readonly TransportEvent[])[0]
    ).toMatchObject({ type: 'error' });
    expect(adapter.parseLine('{"text":"ok","confidence":0.9}')).toEqual([
      { type: 'message', text: 'ok' },
    ]);
  });
});

/**
 * 单测：**Adapter Manifest 能力合同**（app/services/cli-transport/manifest.ts，task_217_02_01）。
 *
 * 覆盖五块：
 *   1. 七家内置 Adapter 同形投影 —— roster 完整（AGENT_KINDS 一家不少）、形状键集一致、
 *      binary/outputMode 与真实 adapter 实例零漂移；custom 段不在合同内；
 *   2. 五值证据状态（verified / documented / unknown / unsupported / blocked）可表达且语义
 *      不混淆 —— 缺证据不会自动变 verified；verified/documented 必须带真实证据引用；
 *   3. Kimi 2.9.0 与 Claude 2.1.337 固定真实 fixture 的**合同级重放**（走真实 runtime +
 *      真实 adapter）：stream 机器事件、session、最终结构化输出口径、模型证据；
 *   4. 其余各家 honest 证据分级（无本任务真实证据 ⇒ documented/unknown，不冒充 verified）；
 *   5. 探测读回合并（withProbeFacts）：实际 path / installSource / version / 诊断落位，
 *      auth 恒 unknown（探测器不探认证）。
 *
 * 证据引用真实性：所有 evidence 引用（文件 + probe.json 片段）在本测试里逐条 fs 验证存在，
 * 防止证据表引用造假。
 */

import * as fs from 'fs';
import * as path from 'path';

import { AGENT_KINDS, type BuiltinAgentKind } from '../../core/types';
import { classifyInstallSource, type AgentProbeReadback } from '../services/agent-detector';
import {
  ADAPTER_MANIFEST_EVIDENCE,
  CAPABILITY_EVIDENCE_STATUSES,
  createClaudeAdapter,
  createCliTransport,
  createKimiAdapter,
  createMinimaxAdapter,
  isCapabilityEvidenceStatus,
  manifestForKind,
  parseClaudeLine,
  parseKimiStderrLine,
  parseMinimaxStderrLine,
  projectAdapterManifest,
  withProbeFacts,
  type AdapterManifest,
  type CapabilityClaim,
  type CapabilityEvidenceStatus,
} from '../services/cli-transport';
import { collect, createFakeProcessFactory } from './helpers/fake-process';

// ============================================================================
// 夹具与出处
// ============================================================================

const REPO_ROOT = path.join(__dirname, '..', '..', '..');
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
const KIMI_STREAM_SESSION = 'session_93084590-e576-48ba-80aa-c19b67402ce1';
/** Kimi 2.9.0 text 模式 stderr 收尾行的会话 id（task_217_01 K1 真实输出）。 */
const KIMI_TEXT_SESSION = 'session_5b246a04-d459-4a66-b2d6-c412a060fe08';
/** Claude 2.1.337 stream-json（--verbose）固定样例（task_217_01 G2b 真实输出）。 */
const CLAUDE_STREAM_LINES = fixtureLines('claude-stream-json-2.1.337-glm-5.3-flash.jsonl');
const CLAUDE_STREAM_SESSION = 'b5673f1e-23de-42da-9de4-c704e467ac96';
/** Claude headless result 信封（task_217_01 G1 真实输出，单行 JSON）。 */
const CLAUDE_RESULT_LINE = readFixture('claude-result-json-2.1.337-glm-5.3-flash.json').trim();
/** mcode 缺登录态的 stderr（task_217_01 MCODE5 真实输出）。 */
const MCODE_NOCREDENTIALS = fixtureLines('mcode-exec-nocredentials-0.8.3.txt');
/** S3 codex 侧真机成功回合样例（task-1797916649390_17 · codex 0.179.0 · `codex exec --json` 的 stdout · real-machine）。 */
const CODEX_S3_TURN_FIXTURE =
  'src/app/services/cli-transport/adapters/__fixtures__/task-1797916649390_17/codex-0.179.0-output-schema-turn.jsonl';
/** S3 codex 侧真机 help 样例（同目录 · `codex exec --help` 逐字 · real-machine）。 */
const CODEX_S3_HELP_FIXTURE =
  'src/app/services/cli-transport/adapters/__fixtures__/task-1797916649390_17/codex-0.179.0-exec-help.txt';

/** 造一个读回（测试合成；真实读回由 detectAgentReadback 产出，在 agent-detector.test.ts 覆盖）。 */
function readbackOf(
  detection: AgentProbeReadback['detection'],
  extras: { diagnostics?: readonly string[] } = {}
): AgentProbeReadback {
  return {
    detection,
    installSource: classifyInstallSource(detection.path),
    diagnostics: extras.diagnostics ?? [],
  };
}

// ============================================================================
// 1. 六家同形投影 + roster 完整
// ============================================================================

describe('Adapter Manifest：七家内置同形投影', () => {
  const manifests = (): readonly AdapterManifest[] => AGENT_KINDS.map((kind) => manifestForKind(kind));

  test('roster 完整：AGENT_KINDS 七家一家不少，且 kind/binary/outputMode 与真实 adapter 一致', () => {
    expect(AGENT_KINDS).toHaveLength(7);
    const expected: readonly [BuiltinAgentKind, string, string][] = [
      ['claude-code', 'claude', 'jsonl'],
      ['codex', 'codex', 'jsonl'],
      ['opencode', 'opencode', 'jsonl'],
      ['kimi', 'kimi', 'jsonl'], // task_217_02_02：普通 worker 缺省即 2.9.0 stream-json
      ['openclaw', 'openclaw', 'json'],
      ['dsh', 'npx', 'jsonl'],
      ['minimax', 'mise', 'jsonl'], // minimax：binary = 启动器（mise 选 node 版本）
    ];
    const projected = manifests();
    expect(projected.map((manifest) => manifest.kind)).toEqual(AGENT_KINDS);
    for (const [index, [kind, binary, outputMode]] of expected.entries()) {
      expect(projected[index]).toMatchObject({ kind, binary, outputMode });
    }
  });

  test('逐通道 requiredEnv 清单：只声明本部署必需变量名，登录态/网关通道为空', () => {
    expect(Object.fromEntries(manifests().map((manifest) => [manifest.kind, manifest.requiredEnv]))).toEqual({
      'claude-code': [],
      codex: ['NEWAPI_API_KEY'],
      opencode: [],
      kimi: [],
      openclaw: [],
      dsh: ['DEEPSEEK_API_KEY'],
      minimax: [],
    });
  });

  test('七家形状键集完全一致（同形合同，不许某家多字段少字段）', () => {
    const projected = manifests();
    const keys = (value: unknown): string[] =>
      Object.keys(value as Record<string, unknown>).sort();
    const shapeKeys = keys(projected[0]);
    const capabilityKeys = keys(projected[0].capabilities);
    for (const manifest of projected.slice(1)) {
      expect(keys(manifest)).toEqual(shapeKeys);
      expect(keys(manifest.capabilities)).toEqual(capabilityKeys);
    }
    // 合同字段齐：launch path / 安装来源 / 版本 / auth / 诊断 + 十二项能力
    //   （R1 task_1798344639199_1 起加入探针四字段：canSteer / canReadSession / canProbe / sessionTail；
    //     双向一致由 p0 契约测试「探针三维度守卫」逐家钉住 —— 这里只钉形状键集不漂移。）
    expect(shapeKeys).toEqual(
      [
        'auth',
        'binary',
        'capabilities',
        'installSource',
        'kind',
        'launchPath',
        'outputMode',
        'probeDiagnostics',
        'requiredEnv',
        'version',
      ].sort()
    );
    expect(capabilityKeys).toEqual(
      [
        'drivability', 'machineEvents', 'finalStructuredOutput', 'session', 'vision', 'model',
        'canCommit', 'deliveryMode',
        'canSteer', 'canReadSession', 'canProbe', 'sessionTail',
      ].sort()
    );
  });

  test('本机事实字段在探测前为 unknown/null（不编值）；诊断为空数组', () => {
    for (const manifest of manifests()) {
      expect(manifest.launchPath).toMatchObject({ status: 'unknown', value: null });
      expect(manifest.version).toMatchObject({ status: 'unknown', value: null });
      expect(manifest.probeDiagnostics).toEqual([]);
    }
    // 唯一例外：dsh 的安装来源是**设计口径**（探测对象即 npx 运行器）——documented 且有出处。
    expect(manifestForKind('dsh').installSource).toMatchObject({
      status: 'documented',
      value: 'npx-runner',
    });
    // minimax 同理：探测对象即启动器（mise 选 node 版本 + npx 拉包）——documented 且有出处。
    expect(manifestForKind('minimax').installSource).toMatchObject({
      status: 'documented',
      value: 'mise',
    });
  });

  test('custom 段不在合同内（七家内置计数不含 custom）', () => {
    expect(
      () => projectAdapterManifest({ kind: 'custom:abc' as never, binary: 'x', outputMode: 'text' })
    ).toThrow(/内置七家/);
    expect(Object.keys(ADAPTER_MANIFEST_EVIDENCE).sort()).toEqual([...AGENT_KINDS].sort());
  });
});

// ============================================================================
// 2. 五值证据状态：可表达且语义不混淆
// ============================================================================

describe('证据状态词表：五值互斥，缺证据不自动 verified', () => {
  test('词表五值齐全且互斥', () => {
    expect(CAPABILITY_EVIDENCE_STATUSES).toHaveLength(5);
    expect(new Set(CAPABILITY_EVIDENCE_STATUSES).size).toBe(5);
    for (const status of CAPABILITY_EVIDENCE_STATUSES) {
      expect(isCapabilityEvidenceStatus(status)).toBe(true);
    }
    // 形近词 / 自造词一律不认（语义不许漂移）：
    expect(isCapabilityEvidenceStatus('verified-ish')).toBe(false);
    expect(isCapabilityEvidenceStatus('Verified')).toBe(false);
    expect(isCapabilityEvidenceStatus('untested')).toBe(false);
    expect(isCapabilityEvidenceStatus(null)).toBe(false);
  });

  test('五种状态都可表达为一条声明且互不相等', () => {
    const claims: readonly CapabilityClaim[] = [
      { status: 'verified', evidence: ['docs/AGENT-MATRIX.md'] },
      { status: 'documented', evidence: ['docs/AGENT-MATRIX.md'] },
      { status: 'unknown' },
      { status: 'unsupported' },
      { status: 'blocked', evidence: ['reports/agent-compat/task-217-01/probe.json#vendors.minimax.status'] },
    ];
    expect(new Set(claims.map((claim) => claim.status)).size).toBe(5);
    for (const claim of claims) {
      expect(isCapabilityEvidenceStatus(claim.status)).toBe(true);
    }
  });

  test('七家 Manifest 的每个状态都在词表内；verified/documentd 必须带证据引用', () => {
    const claimsOf = (manifest: AdapterManifest): readonly CapabilityClaim[] => [
      manifest.auth,
      manifest.installSource,
      manifest.launchPath,
      manifest.version,
      ...Object.values(manifest.capabilities),
    ];
    for (const kind of AGENT_KINDS) {
      const manifest = manifestForKind(kind);
      for (const claim of claimsOf(manifest)) {
        expect(isCapabilityEvidenceStatus(claim.status)).toBe(true);
        if (claim.status === 'verified' || claim.status === 'documented') {
          expect(claim.evidence?.length ?? 0).toBeGreaterThan(0);
        }
      }
    }
  });

  test('缺证据不会自动变 verified：adapter 存在 ≠ 能力已证实（codex 无模型证据）', () => {
    const codex = manifestForKind('codex');
    expect(codex.capabilities.model.status).toBe('unknown');
    // 无证据合同：unknown 声明不携带 evidence 引用（不冒充实测、也不给 CapabilityClaim 编 value 字段）。
    expect(codex.capabilities.model.evidence).toBeUndefined();
  });

  test('known blockers 可表达：MiniMax 认证阻塞是 blocked（不是 unsupported / unknown）', () => {
    const blocked: CapabilityClaim = {
      status: 'blocked',
      note: '官方 CLI 无登录态 + openclaw headless exec ProviderAuthError（task_217_01 R2 归档）',
      evidence: ['reports/agent-compat/task-217-01/probe.json#vendors.minimax.status'],
    };
    expect(blocked.status).toBe('blocked');
    expect(blocked.status).not.toBe('unsupported');
    expect(blocked.status).not.toBe('unknown');
  });
});

// ============================================================================
// 3. Kimi 2.9.0 固定 fixture：真实样例合同（走真实 runtime + 真实 adapter）
// ============================================================================

describe('Kimi 2.9.0 合同：stream-json / text / 错误样例', () => {
  test('stream-json（**普通 worker 缺省**，task_217_02_02）：3 事件 → message + session + done（无 result 信封）', async () => {
    const fake = createFakeProcessFactory({ stdout: KIMI_STREAM_LINES, exitCode: 0 });
    // 缺省即真实 2.9.0 stream-json（不再需要显式 streamJson:true）。
    const transport = createCliTransport(createKimiAdapter(), { factory: fake.factory });

    const events = await collect(transport.spawn('原样回复令牌 PING-217-STREAM'));

    expect(events.map((event) => event.type)).toEqual(['message', 'session', 'done']);
    expect(events[0]).toEqual({ type: 'message', text: 'PING-217-STREAM' });
    expect(events[1]).toEqual({ type: 'session', sessionId: KIMI_STREAM_SESSION });
    expect(events[2]).toEqual({
      type: 'done',
      exitCode: 0,
      text: 'PING-217-STREAM',
      sessionId: KIMI_STREAM_SESSION,
    });
    // 最终 assistant 文本不是 result envelope：fixture 里没有 result 信封行，也没有 error 事件。
    expect(KIMI_STREAM_LINES.some((line) => line.includes('"type":"result"'))).toBe(false);
    expect(events.some((event) => event.type === 'error')).toBe(false);
  });

  test('stream-json 事件不含 model 字段（事件级模型自证不存在 —— 适配器需知悉的口径）', () => {
    for (const line of KIMI_STREAM_LINES) {
      const doc = JSON.parse(line) as Record<string, unknown>;
      expect('model' in doc).toBe(false);
    }
    // 版本事件自报 CLI 版本（fixture 第一行 system.version=2.9.0）：
    const first = JSON.parse(KIMI_STREAM_LINES[0] as string) as Record<string, unknown>;
    expect(first['role']).toBe('meta');
    expect(first['version']).toBe('2.9.0');
  });

  test('text 兼容面（显式 streamJson=false）：stdout 整段为最终文本，session 从 stderr 收尾行收割', async () => {
    const stdout = fixtureLines('kimi-text-stdout-2.9.0.txt');
    const stderr = fixtureLines('kimi-text-stderr-2.9.0.txt');
    const fake = createFakeProcessFactory({ stdout, stderr, exitCode: 0 });
    // 兼容面保留，但**不是默认执行面**（缺省走 stream-json）。
    const transport = createCliTransport(createKimiAdapter({ streamJson: false }), { factory: fake.factory });

    const events = await collect(transport.spawn('原样回复令牌 PONG-217-K3'));

    expect(events.map((event) => event.type)).toEqual(['message', 'session', 'done']);
    expect(events[0]).toEqual({ type: 'message', text: '• PONG-217-K3' });
    expect(events[1]).toEqual({ type: 'session', sessionId: KIMI_TEXT_SESSION });
    expect(events[2]).toEqual({
      type: 'done',
      exitCode: 0,
      text: '• PONG-217-K3',
      sessionId: KIMI_TEXT_SESSION,
    });
    // stderr 收尾提示行单独解析（parseStderrLine 钩子）也是同一条会话 id：
    const hintLine = stderr[stderr.length - 1] ?? '';
    expect(parseKimiStderrLine(hintLine)).toEqual([{ type: 'session', sessionId: KIMI_TEXT_SESSION }]);
  });

  test('非法模型别名（K4 负向对照 fixture）：非 0 退出 → error{nonzero_exit}，不补 done', async () => {
    const stderr = fixtureLines('kimi-error-invalid-model-2.9.0.txt');
    const fake = createFakeProcessFactory({ stdout: [], stderr, exitCode: 1 });
    const transport = createCliTransport(createKimiAdapter(), { factory: fake.factory });

    const events = await collect(transport.spawn('hi', { sessionId: 'session_x' }));

    expect(events).toHaveLength(1);
    expect(events[0].type).toBe('error');
    expect(events[0]).toMatchObject({ code: 'nonzero_exit' });
    const message = (events[0] as { readonly message: string }).message;
    expect(message).toContain('is not configured in config.toml');
    expect(events.some((event) => event.type === 'done')).toBe(false);
  });

  test('Manifest 行与 fixture 口径互相印证（kimi：verified ×4 + unknown 视觉 + auth unknown）', () => {
    const manifest = manifestForKind('kimi');
    expect(manifest.capabilities.drivability.status).toBe('verified');
    expect(manifest.capabilities.machineEvents.status).toBe('verified');
    expect(manifest.capabilities.finalStructuredOutput).toMatchObject({ status: 'verified' });
    expect(manifest.capabilities.finalStructuredOutput.note ?? '').toContain('无 result 信封');
    expect(manifest.capabilities.session.status).toBe('verified');
    expect(manifest.capabilities.vision.status).toBe('unknown');
    expect(manifest.capabilities.model.status).toBe('verified');
    expect(manifest.capabilities.model.note ?? '').toContain('不含 model 字段');
    expect(manifest.auth).toMatchObject({ status: 'unknown', value: null });
  });
});

// ============================================================================
// 3.5 MiniMax mcode 固定 fixture：受控执行合同（blocked ≠ unsupported）
// ============================================================================

describe('MiniMax mcode 合同：受控执行 + 诚实阻塞', () => {
  test('负向样例（缺登录态）：stderr 认成明确 cli_error（带 `mcode login` 恢复路径）', () => {
    const line = MCODE_NOCREDENTIALS[0] as string;
    const events = parseMinimaxStderrLine(line);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: 'error', code: 'cli_error' });
    expect((events[0] as { readonly message: string }).message).toContain('mcode login');
    // stderr 不是对话内容：不产 message / session。
    expect(events.some((event) => event.type === 'message')).toBe(false);
    expect(events.some((event) => event.type === 'session')).toBe(false);
  });

  test('缺凭据 + 非 0 退出：整轮只有 error（不产成功 done）', async () => {
    const fake = createFakeProcessFactory({ stdout: [], stderr: MCODE_NOCREDENTIALS, exitCode: 3 });
    const transport = createCliTransport(createMinimaxAdapter(), { factory: fake.factory });

    const events = await collect(transport.spawn('回复 pong'));

    expect(events.some((event) => event.type === 'done')).toBe(false);
    expect(events.some((event) => event.type === 'message')).toBe(false);
    expect(events.some((event) => event.type === 'session')).toBe(false);
    expect(events[0]).toMatchObject({ type: 'error' });
    expect((events[0] as { readonly message: string }).message).toContain('mcode login');
  });

  test('Manifest：auth/drivability 按实测为 blocked；无真实样例处 documented / unknown', () => {
    const manifest = manifestForKind('minimax');
    // 认证按实测阻塞（官方 CLI 无登录态）——blocked 不是 unsupported。
    expect(manifest.auth.status).toBe('blocked');
    expect(manifest.auth.value).toBeNull();
    // 真实模型执行同样被凭据挡住。
    expect(manifest.capabilities.drivability.status).toBe('blocked');
    // 没有成功样例的能力：documented / unknown（不冒充 verified）。
    expect(manifest.capabilities.machineEvents.status).toBe('documented');
    expect(manifest.capabilities.finalStructuredOutput.status).toBe('documented');
    expect(manifest.capabilities.session.status).toBe('documented');
    expect(manifest.capabilities.vision.status).toBe('documented');
    expect(manifest.capabilities.model.status).toBe('unknown');
    expect(manifest.capabilities.machineEvents.status).not.toBe('verified');
    expect(manifest.capabilities.finalStructuredOutput.note ?? '').toContain('documented');
  });

  test('binary / outputMode 与真实 adapter 实例一致（启动器 = mise）', () => {
    const manifest = manifestForKind('minimax');
    expect(manifest.binary).toBe(createMinimaxAdapter().binary);
    expect(manifest.outputMode).toBe('jsonl');
  });
});

// ============================================================================
// 4. Claude 2.1.337 固定 fixture：真实样例合同（模型 glm-5.3-flash 不得写错）
// ============================================================================

describe('Claude 2.1.337 合同：stream-json 机器事件 / result 信封 / 模型证据', () => {
  test('stream-json（--verbose）：init/session → assistant 文本 → result 不重复上送 → done', async () => {
    const fake = createFakeProcessFactory({ stdout: CLAUDE_STREAM_LINES, exitCode: 0 });
    const transport = createCliTransport(createClaudeAdapter(), { factory: fake.factory });

    const events = await collect(transport.spawn('原样回复令牌 PING-217-GLMSTREAM'));

    expect(events.map((event) => event.type)).toEqual(['session', 'message', 'done']);
    expect(events[0]).toEqual({ type: 'session', sessionId: CLAUDE_STREAM_SESSION });
    expect(events[1]).toEqual({ type: 'message', text: 'PING-217-GLMSTREAM' });
    expect(events[2]).toEqual({
      type: 'done',
      exitCode: 0,
      text: 'PING-217-GLMSTREAM',
      sessionId: CLAUDE_STREAM_SESSION,
    });
    // thinking_tokens 心跳与 init 里的重复 session id 都不产生第二条事件：
    const heartbeatCount = CLAUDE_STREAM_LINES.filter(
      (line) => (JSON.parse(line) as Record<string, unknown>)['subtype'] === 'thinking_tokens'
    ).length;
    expect(heartbeatCount).toBeGreaterThan(0);
    expect(events.filter((event) => event.type === 'session')).toHaveLength(1);
    expect(events.some((event) => event.type === 'error')).toBe(false);
  });

  test('result 信封（G1 fixture）：result=PONG-217-GLM + session_id + is_error=false；模型 glm-5.3-flash 自证', () => {
    const envelope = JSON.parse(CLAUDE_RESULT_LINE) as Record<string, unknown>;
    expect(envelope['type']).toBe('result');
    expect(envelope['subtype']).toBe('success');
    expect(envelope['is_error']).toBe(false);
    expect(envelope['result']).toBe('PONG-217-GLM');
    expect(envelope['session_id']).toBe('647ce462-f7f4-4bf1-be85-7e8e26b88973');
    const modelUsage = envelope['modelUsage'] as Record<string, Record<string, unknown>>;
    expect(modelUsage['glm-5.3-flash']?.['canonicalModel']).toBe('glm-5.3-flash');
    // 既有口径：is_error=false 的 result 不重复上送成 message（assistant 事件已带同段文本）：
    expect(parseClaudeLine(CLAUDE_RESULT_LINE)).toEqual([]);
  });

  test('模型证据（stream fixture）：init.model 与 assistant.message.model 都是 glm-5.3-flash', () => {
    const init = JSON.parse(CLAUDE_STREAM_LINES[0] as string) as Record<string, unknown>;
    expect(init['model']).toBe('glm-5.3-flash');
    expect(init['claude_code_version']).toBe('2.1.337');
    const assistantLines = CLAUDE_STREAM_LINES.filter(
      (line) => (JSON.parse(line) as Record<string, unknown>)['type'] === 'assistant'
    );
    expect(assistantLines.length).toBeGreaterThan(0);
    for (const line of assistantLines) {
      const event = JSON.parse(line) as { message?: { model?: unknown } };
      expect(event.message?.model).toBe('glm-5.3-flash');
    }
  });

  test('Manifest 行与 fixture 口径互相印证（claude：verified ×5 + unknown 视觉 + auth unknown）', () => {
    const manifest = manifestForKind('claude-code');
    expect(manifest.capabilities.drivability.status).toBe('verified');
    expect(manifest.capabilities.machineEvents.status).toBe('verified');
    expect(manifest.capabilities.finalStructuredOutput.status).toBe('verified');
    expect(manifest.capabilities.finalStructuredOutput.note ?? '').toContain('result 信封');
    expect(manifest.capabilities.session.status).toBe('verified');
    expect(manifest.capabilities.vision.status).toBe('unknown');
    expect(manifest.capabilities.model).toMatchObject({ status: 'verified' });
    expect(manifest.capabilities.model.note ?? '').toContain('glm-5.3-flash');
    expect(manifest.auth).toMatchObject({ status: 'unknown', value: null });
    // 口径更正（@since task_1797894913622_12）：旧文案「现有探测器不执行认证探测 ⇒ auth 恒 unknown」
    //   与代码事实矛盾 —— 探测器**确实**做认证观测（只查存在性），当时缺的是投影层丢字段。
    //   现在的口径：认证面只做存在性观测；**未观测到时** auth 保持 unknown。
    expect(manifest.auth.note ?? '').toContain('存在性观测');
    expect(manifest.auth.note ?? '').toContain('观测未到位时 auth 保持 unknown');
  });
});

// ============================================================================
// 5. 其余四家：honest 证据分级（不照抄 Kimi/Claude 的 verified）
// ============================================================================

describe('其余四家 Manifest：documented / unknown 不冒充 verified', () => {
  test('codex：drivability/session 仍 documented、model/vision unknown；machineEvents 与 finalStructuredOutput 因 S3 真机样例升 verified', () => {
    const manifest = manifestForKind('codex');
    // —— drivability：**不升**（task_1798356266188_11 裁决）——
    //   headless 语义有据（AGENT-MATRIX + 真机 help 首行），但 exit 0 只有 README 口径、仓内无机器可读的
    //   退出码产物 ⇒ 维持 documented；旧文案「本机无真实调用样例」与仓内事实打架（样例在）⇒ 归位。
    expect(manifest.capabilities.drivability.status).toBe('documented');
    expect(manifest.capabilities.drivability.evidence ?? []).toContain(CODEX_S3_HELP_FIXTURE);
    const drivabilityNote = manifest.capabilities.drivability.note ?? '';
    expect(drivabilityNote).toContain('Run Codex non-interactively');
    expect(drivabilityNote).toContain('退出码');
    expect(drivabilityNote).not.toContain('本机无真实调用样例');
    // —— machineEvents：升 verified（@since task_1798356266188_11）——
    //   升档判据 = 真机样例证得住完整事件链（thread.started → item.completed(agent_message) → turn.completed）。
    expect(manifest.capabilities.machineEvents.status).toBe('verified');
    expect(manifest.capabilities.machineEvents.evidence ?? []).toContain(CODEX_S3_TURN_FIXTURE);
    expect(manifest.capabilities.machineEvents.evidence ?? []).toContain(
      'src/app/__tests__/cli-transport-compat-contract-p0.test.ts'
    );
    const machineEventsNote = manifest.capabilities.machineEvents.note ?? '';
    expect(machineEventsNote).toContain('thread.started');
    expect(machineEventsNote).toContain('turn.completed');
    // 射程点名不许丢：旧代 msg.* 与工具事件不在 verified 射程内（note 必须如实带着）。
    expect(machineEventsNote).toContain('msg.*');
    expect(machineEventsNote).toContain('工具事件');
    expect(machineEventsNote).not.toContain('仓内无真实 fixture');
    // 升档判据自检：证据样例本身必须真有那条链（首行 thread.started、末行 turn.completed、
    //   中间有 agent_message 的 item.completed）—— 样例被换掉 ⇒ 这里红，verified 不许悬空。
    const turnEvents = fs
      .readFileSync(path.join(REPO_ROOT, CODEX_S3_TURN_FIXTURE), 'utf-8')
      .split('\n')
      .filter((line) => line.trim().length > 0)
      .map((line) => JSON.parse(line) as { type: string; item?: { type?: string } });
    expect(turnEvents[0]?.type).toBe('thread.started');
    expect(turnEvents[turnEvents.length - 1]?.type).toBe('turn.completed');
    const agentMessageAt = turnEvents.findIndex(
      (event) => event.type === 'item.completed' && event.item?.type === 'agent_message'
    );
    expect(agentMessageAt).toBeGreaterThan(0);
    expect(agentMessageAt).toBeLessThan(turnEvents.length - 1);
    expect(manifest.capabilities.session.status).toBe('documented');
    // @since task_1798355196938_8：codex 0.179.0 `--output-schema` 真机成功回合样例入仓
    //   （__fixtures__/task-1797916649390_17/）⇒ finalStructuredOutput 由 documented 升 verified
    //   （**唯一一处**因本单而改的既有断言）。证据必须钉到那份真机样例 + 重放它的守卫测试；
    //   结构化结果位置 = agent_message 正文 JSON（无 result 信封）。
    expect(manifest.capabilities.finalStructuredOutput.status).toBe('verified');
    expect(manifest.capabilities.finalStructuredOutput.evidence).toContain(
      'src/app/services/cli-transport/adapters/__fixtures__/task-1797916649390_17/codex-0.179.0-output-schema-turn.jsonl'
    );
    expect(manifest.capabilities.finalStructuredOutput.evidence).toContain(
      'src/app/__tests__/cli-transport-response-schema-p0.test.ts'
    );
    expect(manifest.capabilities.finalStructuredOutput.note ?? '').toContain('agent_message');
    expect(manifest.capabilities.model.status).toBe('unknown');
    expect(manifest.capabilities.vision.status).toBe('unknown');
    expect(manifest.auth.status).toBe('unknown');
  });

  test('opencode：策略有出处 ⇒ documented；无真实 fixture ⇒ 不升 verified', () => {
    const manifest = manifestForKind('opencode');
    expect(manifest.capabilities.drivability.status).toBe('documented');
    expect(manifest.capabilities.machineEvents.status).toBe('documented');
    expect(manifest.capabilities.session.status).toBe('documented');
    expect(manifest.capabilities.vision.status).toBe('unknown');
    expect(manifest.capabilities.model.status).toBe('documented');
  });

  test('openclaw / dsh：既有真实样例可重放 ⇒ verified；视觉仍 unknown', () => {
    const openclaw = manifestForKind('openclaw');
    expect(openclaw.capabilities.drivability.status).toBe('verified');
    expect(openclaw.capabilities.machineEvents.status).toBe('verified');
    expect(openclaw.capabilities.finalStructuredOutput.status).toBe('verified');
    expect(openclaw.capabilities.session.status).toBe('verified');
    expect(openclaw.capabilities.vision.status).toBe('unknown');
    expect(openclaw.capabilities.model.status).toBe('verified');

    const dsh = manifestForKind('dsh');
    expect(dsh.capabilities.drivability.status).toBe('verified');
    expect(dsh.capabilities.machineEvents.status).toBe('verified');
    expect(dsh.capabilities.finalStructuredOutput.status).toBe('verified');
    expect(dsh.capabilities.session.status).toBe('verified');
    expect(dsh.capabilities.vision.status).toBe('unknown');
    // @since task_219：dsh 的模型归属证据补齐了（自声明路由 + 桩上游实测 ⇒ 请求体 model 与配置一致）
    //   ⇒ 由 unknown 升 verified（**唯一一处**因本单而改的既有断言；证据 = task-219 夹具）。
    expect(dsh.capabilities.model.status).toBe('verified');
    expect(dsh.capabilities.canCommit).toMatchObject({ status: 'blocked', value: false });
    expect(dsh.capabilities.deliveryMode).toMatchObject({ status: 'verified', value: 'snapshot-only' });
    expect(dsh.capabilities.deliveryMode.note).toContain('不执行 git commit');
    expect(manifestForKind('kimi').capabilities.deliveryMode.value).toBe('worker-commit-and-snapshot');
    expect(dsh.auth.status).toBe('unknown');
  });

  test('证据引用真实性：七家全部 evidence 引用（文件 + probe.json 片段）逐条存在', () => {
    const claimsOf = (manifest: AdapterManifest): readonly CapabilityClaim[] => [
      manifest.auth,
      manifest.installSource,
      ...Object.values(manifest.capabilities),
    ];
    const refs: string[] = [];
    for (const kind of AGENT_KINDS) {
      for (const claim of claimsOf(manifestForKind(kind))) {
        for (const ref of claim.evidence ?? []) refs.push(ref);
      }
    }
    expect(refs.length).toBeGreaterThan(0);
    for (const ref of refs) {
      const [filePart, fragment] = ref.split('#');
      const absolute = path.join(REPO_ROOT, filePart ?? '');
      expect({ ref, exists: fs.existsSync(absolute) }).toEqual({ ref, exists: true });
      if (fragment !== undefined) {
        // probe.json 锚点：最后一个段（调用 id / 字段名）必须真的出现在归档里 —— 引用不许造假。
        const anchor = (fragment.split('.').pop() ?? '').trim();
        expect(anchor.length).toBeGreaterThan(0);
        expect(fs.readFileSync(absolute, 'utf-8')).toContain(anchor);
      }
    }
  });
});

// ============================================================================
// 6. 探测读回合并（withProbeFacts）：本机事实落位，auth 恒 unknown
// ============================================================================

describe('withProbeFacts：探测读回 → Manifest 本机事实', () => {
  const KIMI_PATH = '~/.local/share/mise/installs/npm-moonshot-ai-kimi-code/latest/node_modules/.bin/kimi';

  test('已装（mise 路径 + 版本）：launchPath/installSource/version 落 verified，auth 与能力声明原样保留', () => {
    const manifest = manifestForKind('kimi');
    const merged = withProbeFacts(
      manifest,
      readbackOf(
        {
          kind: 'kimi',
          tier: 'T1',
          installed: true,
          status: 'installed',
          version: '2.9.0',
          path: KIMI_PATH,
        },
        { diagnostics: ['which kimi exit 0'] }
      )
    );
    expect(merged.launchPath).toEqual({ status: 'verified', value: KIMI_PATH, note: expect.any(String) });
    expect(merged.installSource).toMatchObject({ status: 'verified', value: 'mise' });
    expect(merged.version).toEqual({ status: 'verified', value: '2.9.0', note: expect.any(String) });
    expect(merged.probeDiagnostics).toEqual(['which kimi exit 0']);
    // 探测读回不改能力证据，也不碰 auth（探测器不执行认证探测 ⇒ 恒 unknown）：
    expect(merged.capabilities).toBe(manifest.capabilities);
    expect(merged.auth).toBe(manifest.auth);
    expect(merged.auth.status).toBe('unknown');
  });

  test('未装（which 明确无二进制）⇒ launchPath/installSource 是 unsupported（不是 unknown）', () => {
    const merged = withProbeFacts(
      manifestForKind('codex'),
      readbackOf({ kind: 'codex', tier: 'T1', installed: false, status: 'not-installed', version: null, path: null })
    );
    expect(merged.launchPath).toMatchObject({ status: 'unsupported', value: null });
    expect(merged.installSource).toMatchObject({ status: 'unsupported', value: null });
    expect(merged.version.status).toBe('unknown');
  });

  test('超时/失败/版本读不出 ⇒ unknown（未确认 ≠ 没装，绝不自动升 verified）', () => {
    const timedOut = withProbeFacts(
      manifestForKind('kimi'),
      readbackOf({ kind: 'kimi', tier: 'T1', installed: false, status: 'timeout', version: null, path: null })
    );
    expect(timedOut.launchPath.status).toBe('unknown');
    expect(timedOut.installSource.status).toBe('unknown');

    const versionFailed = withProbeFacts(
      manifestForKind('kimi'),
      readbackOf({ kind: 'kimi', tier: 'T1', installed: true, status: 'installed', version: null, path: KIMI_PATH })
    );
    expect(versionFailed.launchPath.status).toBe('verified');
    expect(versionFailed.version.status).toBe('unknown');
  });

  test('未知来源模式（other）⇒ installSource unknown（路径真实但来源未定）', () => {
    const path = '/opt/tools/bin/kimi';
    const merged = withProbeFacts(
      manifestForKind('kimi'),
      readbackOf({ kind: 'kimi', tier: 'T1', installed: true, status: 'installed', version: '2.9.0', path })
    );
    expect(merged.launchPath.status).toBe('verified');
    expect(merged.installSource).toMatchObject({ status: 'unknown', value: null });
  });

  test('dsh 读回：which npx 的路径分类为 npx-runner（运行器口径）', () => {
    const merged = withProbeFacts(
      manifestForKind('dsh'),
      readbackOf({
        kind: 'dsh',
        tier: 'T1',
        installed: true,
        status: 'installed',
        version: '10.9.0',
        path: '/usr/local/bin/npx',
      })
    );
    expect(merged.installSource).toMatchObject({ status: 'verified', value: 'npx-runner' });
    expect(merged.launchPath.status).toBe('verified');
  });

  test('种类不一致的读回拒绝合并（防错挂）', () => {
    expect(() =>
      withProbeFacts(
        manifestForKind('kimi'),
        readbackOf({ kind: 'codex', tier: 'T1', installed: true, status: 'installed', version: null, path: null })
      )
    ).toThrow(/种类不一致/);
  });
});

// ============================================================================
// 7. 词表类型哨兵
// ============================================================================

describe('isCapabilityEvidenceStatus：词表外一律不认', () => {
  test.each([123, {}, [], 'verify', 'DOCUMENTED', ''])('非词表值 %p 返回 false', (value) => {
    expect(isCapabilityEvidenceStatus(value)).toBe(false);
  });

  test('全部词表值返回 true 且 narrowing 后可当 CapabilityEvidenceStatus 用', () => {
    const status: CapabilityEvidenceStatus = 'blocked';
    expect(isCapabilityEvidenceStatus(status)).toBe(true);
  });
});

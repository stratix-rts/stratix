/**
 * 单测：**Agent 兼容基线第一刀**（@since task_1797444860067_17）。
 *
 * 覆盖三块：
 *   1. fixture 驱动的契约测试（内置七家每家 ≥1）—— 解析合同用固定版本样例逐行重放：
 *      claude / kimi / dsh 用既有**真机归档** fixture；codex / opencode / openclaw / minimax
 *      用本任务 fixture（真机样例 lift + 双代合成样例，出处见 fixture 目录 README）；
 *   2. registry ↔ manifest 一致性守卫 —— capability-registry 声明的流式等级必须能从
 *      `manifestForKind(kind).outputMode` 推出同一等级（两张表各写一份就会漂移，红测试钉住）；
 *      并抽查 transport 全链（假工厂，不真拉进程）；
 *   3. 探测记录守卫 —— `detectAgentRecord` 的四样新事实（launchPath / installSource /
 *      version / auth）逐项落位；环境变量与凭据文件里的密钥**值**绝不进
 *      record / serialize / persist 任何输出。
 *
 * 注入纪律：不真调外部二进制（假 execFn / 假 ProcessFactory）、不真碰用户家目录
 *   （临时目录 + 注入 existsFn）、不写真实数据目录（dataDir 指向临时目录）。
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import {
  classifyInstallSource,
  detectAgentRecord,
  type AgentDetectionTarget,
  type AgentProbeReadback,
  type AuthObservation,
  type AuthObservationStatus,
  type ExecFn,
  type ExecOutcome,
} from '../services/agent-detector';
import { persistProbeRecord, serializeProbeRecord } from '../services/agent-detector-record';
import {
  ADAPTER_CAPABILITY_DECLARATIONS,
  streamingLevelOf,
} from '../services/cli-transport/adapters/capability-registry';
import { createClaudeAdapter, parseClaudeLine } from '../services/cli-transport/adapters/claude';
import { parseCodexLine } from '../services/cli-transport/adapters/codex';
import { parseDshLine } from '../services/cli-transport/adapters/dsh';
import { parseKimiStreamJsonLine } from '../services/cli-transport/adapters/kimi';
import { createMinimaxAdapter, parseMinimaxLine, parseMinimaxStderrLine } from '../services/cli-transport/adapters/minimax';
import { createOpenclawAdapter, parseOpenclawOutput } from '../services/cli-transport/adapters/openclaw';
import { parseOpencodeLine } from '../services/cli-transport/adapters/opencode';
import {
  ADAPTER_MANIFEST_EVIDENCE,
  manifestForKind,
  withAuthObservation,
  withProbeFacts,
} from '../services/cli-transport/manifest';
import { createCliTransport } from '../services/cli-transport/runtime';
import type { TransportEvent } from '../services/cli-transport/transport';
import { collect, createFakeProcessFactory } from './helpers/fake-process';

// ============================================================================
// 夹具读取
// ============================================================================

/** 本任务 fixture 目录（合成样例 + 真机样例 lift；出处逐个见目录 README 表格）。 */
const FIX_DIR = path.join(
  __dirname,
  '../services/cli-transport/adapters/__fixtures__/task-1797444860067_17'
);
/** task_217_01 既有真机归档 fixture 目录（claude / kimi）。 */
const LEGACY_DIR = path.join(__dirname, '../services/cli-transport/adapters/__fixtures__/task-217-01');
/** task_219 的 dsh 端点夹具目录（桩上游真机样例）。 */
const DSH_DIR = path.join(__dirname, '../services/cli-transport/adapters/__fixtures__/task-219');

/** 读 fixture 文本并按行拆（去空行）。 */
function readLines(relPath: string, baseDir: string = FIX_DIR): string[] {
  return fs
    .readFileSync(path.join(baseDir, relPath), 'utf8')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

/** 读整个 fixture 文本（openclaw 整篇 JSON 文档 / stderr 单行文案用）。 */
function readWhole(relPath: string, baseDir: string = FIX_DIR): string {
  return fs.readFileSync(path.join(baseDir, relPath), 'utf8').trim();
}

/** 逐行重放：parse 函数对 fixture 每行各喂一次，收集全部产出。 */
function replay(
  parse: (line: string) => readonly TransportEvent[],
  lines: readonly string[]
): TransportEvent[] {
  return lines.flatMap((line) => [...parse(line)]);
}

// ============================================================================
// 1. fixture 驱动的契约测试（内置七家每家 ≥1）
// ============================================================================

describe('fixture 驱动的契约测试（七家逐家重放）', () => {
  test('claude：2.1.348 样例（按 2.1.337 真机合同合成）→ session + message，result 不重复上送', () => {
    const events = replay(parseClaudeLine, readLines('claude-code-2.1.348-exec-turn.jsonl'));
    expect(events).toEqual([
      { type: 'session', sessionId: '3f2c1a44-6f0a-4b6e-9a21-6bc46a1e01d7' },
      { type: 'message', text: 'PONG-1797444860067' },
    ]);
  });

  test('claude：既有真机归档（2.1.337）重放同合同仍成立（会话 id 一致、正文一次、result 不重复上送）', () => {
    const events = replay(
      parseClaudeLine,
      readLines('claude-stream-json-2.1.337-glm-5.3-flash.jsonl', LEGACY_DIR)
    );
    // 归档样例的每个事件都自带 session_id ⇒ 直测重放逐条产 session（id 全一致；runtime 闸门负责去重）。
    const sessionIds = new Set(
      events.filter((event) => event.type === 'session').map((event) => event.sessionId)
    );
    expect([...sessionIds]).toEqual(['b5673f1e-23de-42da-9de4-c704e467ac96']);
    expect(events.filter((event) => event.type === 'message' && event.text === 'PING-217-GLMSTREAM')).toHaveLength(1);
  });

  test('codex：0.178.0 新式 rollout v2 → session + 工具事件 + message（turn.completed 无事件）', () => {
    const events = replay(parseCodexLine, readLines('codex-0.178.0-exec-turn.jsonl'));
    expect(events).toEqual([
      { type: 'session', sessionId: 'th_1797444860067_a1' },
      { type: 'tool_use', tool: 'command_execution', input: 'echo PING-1797444860067', id: 'i0' },
      { type: 'tool_result', tool: 'command_execution', text: 'PING-1797444860067\n', id: 'i0' },
      { type: 'message', text: 'PONG-1797444860067' },
    ]);
  });

  test('codex：旧 msg.* 信封（legacy 代）→ session_configured→session + agent_message→message', () => {
    const events = replay(parseCodexLine, readLines('codex-0.178.0-legacy-msg.jsonl'));
    expect(events).toEqual([
      { type: 'session', sessionId: 'legacy-session-1797444860067' },
      { type: 'message', text: 'PONG-LEGACY-1797444860067' },
      { type: 'tool_result', tool: 'exec_command', text: 'PING-LEGACY-1797444860067\n', id: 'c1' },
    ]);
  });

  test('opencode：2.5.1 两家族（扁平 sessionID + SDK properties.part）→ session + message + error{cli_error}', () => {
    const events = replay(parseOpencodeLine, readLines('opencode-2.5.1-run-events.jsonl'));
    // 直测重放原样产出（error 行自带 sessionID ⇒ session 重复；runtime 会话闸门会去重，合同在 runtime 侧）。
    expect(events).toEqual([
      { type: 'session', sessionId: 'ses_1797444860067_opencode' },
      { type: 'message', text: 'PONG-1797444860067' },
      { type: 'session', sessionId: 'ses_1797444860067_opencode' },
      { type: 'error', message: 'upstream unavailable (sample)', code: 'cli_error' },
    ]);
  });

  test('kimi：2.10.1 stream-json → system.version 跳过、assistant 正文、resume_hint 落会话', () => {
    const events = replay(parseKimiStreamJsonLine, readLines('kimi-2.10.1-stream-json.jsonl'));
    expect(events).toEqual([
      { type: 'message', text: 'PONG-1797444860067' },
      { type: 'session', sessionId: 'session_5f4e2b81-9a77-4c03-b1a2-72b6d6a90e14' },
    ]);
  });

  test('kimi：既有真机归档（2.9.0）重放同合同仍成立', () => {
    const events = replay(parseKimiStreamJsonLine, readLines('kimi-stream-json-2.9.0.jsonl', LEGACY_DIR));
    expect(events).toEqual([
      { type: 'message', text: 'PING-217-STREAM' },
      { type: 'session', sessionId: 'session_93084590-e576-48ba-80aa-c19b67402ce1' },
    ]);
  });

  test('openclaw：gateway 整篇 JSON（task_055 真机信封 lift）→ session 先、message 后', () => {
    const events = parseOpenclawOutput(readWhole('openclaw-2026.12.1-agent-result.json'));
    expect(events).toEqual([
      { type: 'session', sessionId: 'stratix-task055-1792943657' },
      { type: 'message', text: '蓝鲸号' },
    ]);
  });

  test('minimax：0.8.3 exec 事件流 → session + message（turn.completed 的重复正文不上送）', () => {
    const events = replay(parseMinimaxLine, readLines('minimax-mcode-0.8.3-exec-turn.jsonl'));
    expect(events).toEqual([
      { type: 'session', sessionId: 'session_1f8b2d43-0a6c-4f5e-8b90-3c7a51d2e601' },
      { type: 'message', text: 'PONG-1797444860067' },
    ]);
  });

  test('minimax：stderr 配额文案（task_260 真机事故形状）→ error{rate_limited, quota_exhausted}，原文进 evidence', () => {
    const events = parseMinimaxStderrLine(readWhole('minimax-mcode-0.8.3-exec-quota-stderr.txt'));
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      type: 'error',
      code: 'rate_limited',
      rateLimitKind: 'quota_exhausted',
      evidence: expect.stringContaining('(2056)'),
    });
  });

  test('dsh：task_219 桩上游真机夹具 → session 起、text 正文（status/final 防重复口径与 runtime 收尾合同分离）', () => {
    const events = replay(parseDshLine, readLines('dsh-0.2.2-rc.5-openai-gateway.jsonl', DSH_DIR));
    const types = events.map((event) => event.type);
    expect(types[0]).toBe('session');
    expect(events).toContainEqual({ type: 'message', text: 'STUB_TEXT_OK' });
    // turn_end 只认 reason.kind=error/blocked：这份成功样例 ⇒ 无 error；final 不重复上送 message。
    expect(events.some((event) => event.type === 'error')).toBe(false);
    expect(events.filter((event) => event.type === 'message')).toHaveLength(1);
  });
});

// ============================================================================
// 2. registry ↔ manifest 一致性守卫 + transport 全链抽查
// ============================================================================

describe('registry ↔ manifest 一致性守卫', () => {
  test('声明表的 streaming 等级与 manifest 的 outputMode 推出的等级逐家相等（两张表不许漂移）', () => {
    const problems: string[] = [];
    const kinds = Object.keys(ADAPTER_CAPABILITY_DECLARATIONS) as Array<
      keyof typeof ADAPTER_CAPABILITY_DECLARATIONS
    >;
    for (const kind of kinds) {
      const declared = ADAPTER_CAPABILITY_DECLARATIONS[kind].streaming;
      const derived = streamingLevelOf(manifestForKind(kind).outputMode);
      if (declared !== derived) {
        problems.push(`${kind}: 声明 ${declared}，manifest 推出 ${derived}`);
      }
    }
    expect(problems).toEqual([]);
  });

  test('声明表与静态证据表同 key 集、可穷举内置七家（少一家即红）', () => {
    const registryKeys = Object.keys(ADAPTER_CAPABILITY_DECLARATIONS).sort();
    expect(registryKeys).toEqual(Object.keys(ADAPTER_MANIFEST_EVIDENCE).sort());
    expect(registryKeys).toEqual(['claude-code', 'codex', 'dsh', 'kimi', 'minimax', 'openclaw', 'opencode']);
  });
});

describe('transport 全链抽查（fixture 经假工厂跑完 runtime，不真拉进程）', () => {
  test('claude：jsonl 逐行喂入 → session + message + done，无会话入参时不带 --resume 旗标', async () => {
    const fake = createFakeProcessFactory({
      stdout: readLines('claude-code-2.1.348-exec-turn.jsonl'),
    });
    const transport = createCliTransport(createClaudeAdapter(), { factory: fake.factory });
    const events = await collect(transport.spawn('你好'));

    expect(events.map((event) => event.type)).toEqual(['session', 'message', 'done']);
    expect(events[events.length - 1]).toMatchObject({
      type: 'done',
      exitCode: 0,
      text: 'PONG-1797444860067',
    });
    expect(JSON.stringify(fake.calls[0]?.args ?? [])).not.toContain('--resume');
  });

  test('openclaw：整篇 JSON 逐行喂入 → session + message + done；未传 sessionId 则 argv 不含会话 id', async () => {
    const fake = createFakeProcessFactory({
      // json 模式：runtime 整段收下再解析 —— 逐行推等价于真机 pretty-print 文档。
      stdout: readWhole('openclaw-2026.12.1-agent-result.json').split('\n'),
    });
    const transport = createCliTransport(createOpenclawAdapter(), { factory: fake.factory });
    const events = await collect(transport.spawn('你好'));

    expect(events.map((event) => event.type)).toEqual(['session', 'message', 'done']);
    expect(events[events.length - 1]).toMatchObject({ type: 'done', exitCode: 0, text: '蓝鲸号' });
    expect(JSON.stringify(fake.calls[0]?.args ?? [])).not.toContain('stratix-task055');
  });

  test('minimax：stderr 配额文案 → 事件流带 error{rate_limited}', async () => {
    const fake = createFakeProcessFactory({
      stderr: [readWhole('minimax-mcode-0.8.3-exec-quota-stderr.txt')],
      exitCode: 1,
    });
    const transport = createCliTransport(createMinimaxAdapter(), { factory: fake.factory });
    const events = await collect(transport.spawn('你好'));

    // stderr 的限流在结算时采纳（exit 1 + stderr 命中配额 ⇒ 首条限流事件即终局，带死亡来源链）。
    expect(events[events.length - 1]).toMatchObject({
      type: 'error',
      code: 'rate_limited',
      rateLimitKind: 'quota_exhausted',
      deathChain: expect.any(String),
    });
  });
});

// ============================================================================
// 3. 探测记录守卫（detectAgentRecord 四样事实 + 密钥不泄密）
// ============================================================================

/** 假 execFn：按整条命令给固定回应。 */
function fakeExec(responses: Record<string, ExecOutcome>): ExecFn {
  return (command, args) => {
    const key = `${command} ${args.join(' ')}`;
    return Promise.resolve(responses[key] ?? { code: 1, stdout: '', stderr: 'not found' });
  };
}

/** 假时钟：每次调用 +1ms。 */
function fakeClock(start = 1_000): () => number {
  let value = start;
  return () => {
    value += 1;
    return value;
  };
}

const CLAUDE_TARGET: AgentDetectionTarget = {
  kind: 'claude-code',
  tier: 'T1',
  binary: 'claude',
  versionArgs: ['--version'],
};

/** 唯一贯穿用例的秘密值（只在测试进程内存与临时目录里出现）。 */
const SECRET_VALUE = 'sk-supersecret-1797444860067-VALUE';

describe('探测记录守卫（launchPath / installSource / version / auth）', () => {
  test('已装：launchPath / installSource / version / auth 逐项落位，阶段顺序固定', async () => {
    const record = await detectAgentRecord(CLAUDE_TARGET, {
      execFn: fakeExec({
        'which claude': { code: 0, stdout: '/home/u/.local/share/mise/installs/claude/bin/claude\n', stderr: '' },
        '/home/u/.local/share/mise/installs/claude/bin/claude --version': {
          code: 0,
          stdout: '2.1.348 (Claude Code)\n',
          stderr: '',
        },
      }),
      now: fakeClock(),
      existsFn: () => false,
      env: { ANTHROPIC_API_KEY: SECRET_VALUE },
      homeDir: '/home/u',
    });

    expect(record.launchPath).toBe('/home/u/.local/share/mise/installs/claude/bin/claude');
    expect(record.installSource.kind).toBe('mise');
    expect(record.detection.version).toBe('2.1.348');
    // 认证观测只记「名」：环境变量名在位即 indicator-present，值绝不出现。
    expect(record.auth.status).toBe('indicator-present');
    expect(record.auth.presentEnvVars).toEqual(['ANTHROPIC_API_KEY']);
    expect(record.auth.presentFiles).toEqual([]);
    expect(record.stages.map((stage) => stage.stage)).toEqual(['locate', 'version', 'auth']);
    expect(JSON.stringify(record)).not.toContain(SECRET_VALUE);
  });

  test('安装来源按路径事实分类：omarchy / mise / 系统包 / PATH 兜底 / npx 运行器', () => {
    expect(classifyInstallSource('/usr/share/omarchy/bin/claude').kind).toBe('omarchy');
    expect(classifyInstallSource('/home/u/.local/share/mise/installs/kimi/latest/bin/kimi').kind).toBe('mise');
    expect(classifyInstallSource('/usr/bin/claude').kind).toBe('system-path');
    expect(classifyInstallSource('/opt/tools/bin/kimi').kind).toBe('other');
    expect(classifyInstallSource('/usr/local/bin/npx').kind).toBe('npx-runner');
    expect(classifyInstallSource(null).kind).toBeNull();
  });

  test('密钥不泄密：凭据文件与 env 都注入密钥值后，record / serialize / persist 输出都搜不到值', async () => {
    const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-compat-p0-'));
    const credFile = path.join(homeDir, '.claude', '.credentials.json');
    fs.mkdirSync(path.dirname(credFile), { recursive: true });
    fs.writeFileSync(credFile, JSON.stringify({ accessToken: SECRET_VALUE }), 'utf8');
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-compat-p0-data-'));

    const record = await detectAgentRecord(CLAUDE_TARGET, {
      execFn: fakeExec({
        'which claude': { code: 0, stdout: '/usr/share/omarchy/bin/claude\n', stderr: '' },
        '/usr/share/omarchy/bin/claude --version': { code: 2, stdout: '', stderr: 'boom' },
      }),
      now: fakeClock(2_000),
      existsFn: (candidate) => candidate === credFile,
      env: { ANTHROPIC_API_KEY: SECRET_VALUE },
      homeDir,
    });

    // 认证观测只记「路径 + 变量名」；版本命令失败不影响「已装」结论（降级路径）。
    expect(record.auth.status).toBe('indicator-present');
    expect(record.auth.presentFiles).toEqual(['~/.claude/.credentials.json']);
    expect(record.auth.presentEnvVars).toEqual(['ANTHROPIC_API_KEY']);
    expect(record.launchPath).toBe('/usr/share/omarchy/bin/claude');
    expect(record.installSource.kind).toBe('omarchy');
    expect(record.detection.version).toBeNull();
    expect(record.detection.installed).toBe(true);

    const persistedPath = persistProbeRecord(record, { dataDir });
    const persisted = fs.readFileSync(persistedPath, 'utf8');
    for (const sink of [JSON.stringify(record), serializeProbeRecord(record), persisted]) {
      expect(sink).not.toContain(SECRET_VALUE);
    }
  });

  test('未装：launchPath 为 null，认证观测是 not-installed（env 有名也不猜）', async () => {
    const record = await detectAgentRecord(CLAUDE_TARGET, {
      execFn: fakeExec({}),
      now: fakeClock(),
      existsFn: () => true,
      env: { ANTHROPIC_API_KEY: SECRET_VALUE },
      homeDir: '/home/u',
    });

    expect(record.launchPath).toBeNull();
    expect(record.detection.status).toBe('not-installed');
    expect(record.auth.status).toBe('not-installed');
    expect(record.stages.map((stage) => stage.stage)).toEqual(['locate', 'version', 'auth']);
    expect(record.stages.slice(1).map((stage) => stage.outcome)).toEqual(['skipped', 'skipped']);
    expect(JSON.stringify(record)).not.toContain(SECRET_VALUE);
  });
});

// ============================================================================
// 4. 探测记录的**生产消费面**守卫（@since task_1797894913622_12）
//    auth 观测 → Manifest 的 auth 字段；落盘档案只留「名 + 状态」；
//    既有三字段读回面（withProbeFacts）逐字节不变。
// ============================================================================

/** 一次认证观测（夹具）：status + 文件名 / 变量**名** + 一句话口径（绝不含凭据值）。 */
function authObservation(status: AuthObservationStatus): AuthObservation {
  return {
    status,
    presentFiles: status === 'indicator-present' ? ['~/.kimi-code/credentials'] : [],
    presentEnvVars: status === 'indicator-present' ? ['ANTHROPIC_API_KEY'] : [],
    note: '夹具观测（只含名与状态）',
  };
}

describe('探测记录生产消费面（auth 观测化 + 落盘脱敏 + 零回退）', () => {
  test('auth 面观测化：指示面在位 ⇒ verified；负向观测 ⇒ unknown；未装 ⇒ unsupported', () => {
    const present = withAuthObservation(manifestForKind('kimi'), authObservation('indicator-present'));
    expect(present.auth.status).toBe('verified');
    expect(present.auth.value).toBe('indicator-present');
    // verified 必须带证据引用（仓库纪律：无引用的状态不许可）。
    expect(present.auth.evidence?.length ?? 0).toBeGreaterThan(0);

    // 负向观测只覆盖**已登记的候选面** ⇒ 证据不足以断言「该 CLI 不支持认证」⇒ 仍 unknown。
    const absent = withAuthObservation(manifestForKind('kimi'), authObservation('indicator-absent'));
    expect(absent.auth).toMatchObject({ status: 'unknown', value: null });
    expect(absent.auth.note ?? '').toContain('不据此断言');

    // 未登记可观察面（T2/T3 只探测注册）⇒ 不猜、不编。
    const noIndicator = withAuthObservation(manifestForKind('kimi'), authObservation('no-indicator'));
    expect(noIndicator.auth).toMatchObject({ status: 'unknown', value: null });

    // 本机未装 ⇒ 认证面不适用（与 launchPath 的 not-installed 同口径）。
    const notInstalled = withAuthObservation(manifestForKind('kimi'), authObservation('not-installed'));
    expect(notInstalled.auth).toMatchObject({ status: 'unsupported', value: null });
  });

  test('观测不得覆盖更强的静态事实：minimax 的 blocked 维持 blocked（指示面在位 ≠ 已登录）', () => {
    const blocked = withAuthObservation(manifestForKind('minimax'), authObservation('indicator-present'));
    expect(blocked.auth.status).toBe('blocked');
    expect(blocked.auth.value).toBeNull();
    expect(blocked.auth.note ?? '').toContain('维持 blocked');
  });

  test('未观测到 ⇒ 保持 unknown（不许被「猜」成 verified）：manifestForKind 的静态 auth 原样', () => {
    // 探测之前 / 观测缺席 ⇒ 静态 unknown，一字不动。
    expect(manifestForKind('kimi').auth).toMatchObject({ status: 'unknown', value: null });
    expect(manifestForKind('claude-code').auth).toMatchObject({ status: 'unknown', value: null });
  });

  test('零回退：既有三字段读回面（withProbeFacts）逐字节不变 —— auth 仍是同一个对象', () => {
    const manifest = manifestForKind('kimi');
    const readback: AgentProbeReadback = {
      detection: {
        kind: 'kimi',
        tier: 'T1',
        installed: true,
        status: 'installed',
        version: '2.9.0',
        path: '/usr/local/bin/kimi',
      },
      installSource: { kind: 'mise', note: 'mise 管理的安装' },
      diagnostics: ['which kimi exit 0'],
    };
    const merged = withProbeFacts(manifest, readback);

    // auth 与能力声明**原样保留**（同一引用 ⇒ 一个字都没动）。
    expect(merged.auth).toBe(manifest.auth);
    expect(merged.auth.status).toBe('unknown');
    expect(merged.capabilities).toBe(manifest.capabilities);
    // 本机事实照旧落位（既有语义不变）。
    expect(merged.launchPath).toMatchObject({ status: 'verified', value: '/usr/local/bin/kimi' });
    expect(merged.installSource).toMatchObject({ status: 'verified', value: 'mise' });
    expect(merged.version).toMatchObject({ status: 'verified', value: '2.9.0' });
    expect(merged.probeDiagnostics).toEqual(['which kimi exit 0']);
  });

  test('落盘档案：auth 段只有名与状态，密钥值一律涂掉（redactSecretShapedText）', async () => {
    const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-compat-p0-auth-'));
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-compat-p0-auth-data-'));
    const credFile = path.join(homeDir, '.claude', '.credentials.json');
    fs.mkdirSync(path.dirname(credFile), { recursive: true });
    fs.writeFileSync(credFile, JSON.stringify({ accessToken: SECRET_VALUE }), 'utf8');

    const record = await detectAgentRecord(CLAUDE_TARGET, {
      execFn: fakeExec({
        'which claude': { code: 0, stdout: '/usr/local/bin/claude\n', stderr: '' },
        // 版本命令失败 ⇒ 诊断里带**秘密形状**的一行（落盘前必须被涂掉）。
        '/usr/local/bin/claude --version': {
          code: 2,
          stdout: '',
          stderr: `error: ANTHROPIC_API_KEY=${SECRET_VALUE}\n`,
        },
      }),
      now: fakeClock(),
      existsFn: (candidate) => candidate === credFile,
      env: { ANTHROPIC_API_KEY: SECRET_VALUE },
      homeDir,
    });

    // 认证观测只记「名」：文件路径 + 变量名，**没有任何值**。
    expect(record.auth.status).toBe('indicator-present');
    expect(record.auth.presentFiles).toEqual(['~/.claude/.credentials.json']);
    expect(record.auth.presentEnvVars).toEqual(['ANTHROPIC_API_KEY']);

    const persistedPath = persistProbeRecord(record, { dataDir });
    const persistedRaw = fs.readFileSync(persistedPath, 'utf8');
    const persisted = JSON.parse(persistedRaw) as {
      auth: { status: string; presentFiles: string[]; presentEnvVars: string[]; note: string };
      stages: { stage: string; durationMs: number; outcome: string; reason: string | null; fallback: string | null }[];
    };

    // ① 密钥值在整个档案里搜不到（record / 序列化 / 落盘三层都不许有）。
    expect(persistedRaw).not.toContain(SECRET_VALUE);
    expect(persistedRaw).toContain('[redacted]');
    // ② auth 段只有「状态 + 名」：没有值、没有 key=value 形状。
    expect(Object.keys(persisted.auth).sort()).toEqual(['note', 'presentEnvVars', 'presentFiles', 'status']);
    expect(persisted.auth.presentEnvVars).toEqual(['ANTHROPIC_API_KEY']);
    expect(persisted.auth.presentFiles).toEqual(['~/.claude/.credentials.json']);
    expect(JSON.stringify(persisted.auth)).not.toMatch(/=\s*\S+/);
    expect(JSON.stringify(persisted.auth)).not.toMatch(/sk-[A-Za-z0-9_-]{8,}/);
    // ③ 逐阶段耗时与降级路径也落盘（生产可见的新事实面）。
    expect(persisted.stages.map((stage) => stage.stage)).toEqual(['locate', 'version', 'auth']);
    expect(persisted.stages.every((stage) => typeof stage.durationMs === 'number')).toBe(true);
  });
});

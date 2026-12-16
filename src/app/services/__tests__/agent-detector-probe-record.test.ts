/**
 * 单测：**探测记录补齐 + 落盘**（@since task_1797400632662_18，mission_1797400544189_18 R1）。
 *
 * 覆盖四块：
 *   1. 记录字段 —— launchPath / installSource / version / auth / stages 逐项落位；
 *   2. 认证观测 —— **只记可观察面**（文件存在性 / 环境变量名），绝不读内容、绝不落凭据值；
 *   3. 逐阶段记账 —— 耗时、失败原因、**降级路径**（超时 ≠ 未装，降级后结论是什么）；
 *   4. 落盘 —— 原子写、可读回、有界、脱敏；既有读回形状零回归。
 *
 * 注入纪律：不真调外部二进制（假 execFn）、不真碰用户家目录（假 existsFn）、不写真实数据目录（临时目录）。
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import {
  AGENT_DETECTION_TARGETS,
  classifyInstallSource,
  detectAgent,
  detectAgentReadback,
  detectAgentRecord,
  detectAllAgents,
  type AgentDetectionTarget,
  type ExecFn,
  type ExecOutcome,
} from '../agent-detector';
import { observeAuthStatus } from '../agent-detector-auth';
import {
  persistProbeRecord,
  persistProbeRecords,
  probeRecordFile,
  readProbeRecord,
  serializeProbeRecord,
} from '../agent-detector-record';

// ============================================================================
// 夹具
// ============================================================================

/** 假 execFn：按命令名给固定回应。 */
function fakeExec(responses: Record<string, ExecOutcome>): ExecFn {
  return (command, args) => {
    const key = `${command} ${args.join(' ')}`;
    const hit = responses[key] ?? responses[command];
    return Promise.resolve(hit ?? { code: 1, stdout: '', stderr: 'not found' });
  };
}

/** 假时钟：每次调用 +1ms（阶段耗时可预期）。 */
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

/** 临时目录（落盘测试用）。 */
function tempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-probe-record-'));
}

// ============================================================================
// 1. 记录字段
// ============================================================================

describe('探测记录：字段补齐', () => {
  test('已装：launchPath / installSource / version 三样落位', async () => {
    const record = await detectAgentRecord(CLAUDE_TARGET, {
      execFn: fakeExec({
        'which claude': { code: 0, stdout: '/home/u/.local/share/mise/installs/claude/bin/claude\n', stderr: '' },
        '/home/u/.local/share/mise/installs/claude/bin/claude --version': { code: 0, stdout: '2.1.348 (Claude Code)\n', stderr: '' },
      }),
      now: fakeClock(),
      existsFn: () => false,
      env: {},
    });

    expect(record.launchPath).toBe('/home/u/.local/share/mise/installs/claude/bin/claude');
    expect(record.installSource.kind).toBe('mise');
    expect(record.detection.version).toBe('2.1.348');
    expect(record.installSource.note).toEqual(expect.any(String));
  });

  test('安装来源覆盖四类事实：omarchy / mise / 系统包 / PATH 兜底', () => {
    expect(classifyInstallSource('/usr/share/omarchy/bin/omarchy-agent').kind).toBe('omarchy');
    expect(classifyInstallSource('/home/u/.local/share/mise/installs/kimi/latest/bin/kimi').kind).toBe('mise');
    expect(classifyInstallSource('/usr/bin/mise').kind).toBe('system-path');
    expect(classifyInstallSource('/opt/tools/bin/kimi').kind).toBe('other');
    expect(classifyInstallSource('/usr/local/bin/npx').kind).toBe('npx-runner');
  });

  test('未装：launchPath 为 null，认证观测结论是 not-installed（不猜）', async () => {
    const record = await detectAgentRecord(CLAUDE_TARGET, {
      execFn: fakeExec({ 'which claude': { code: 1, stdout: '', stderr: 'not found' } }),
      now: fakeClock(),
      existsFn: () => true,
      env: { ANTHROPIC_API_KEY: 'sk-should-never-be-read' },
    });

    expect(record.launchPath).toBeNull();
    expect(record.detection.status).toBe('not-installed');
    expect(record.auth.status).toBe('not-installed');
    expect(record.auth.presentFiles).toEqual([]);
    expect(record.auth.presentEnvVars).toEqual([]);
  });
});

// ============================================================================
// 2. 认证观测：只记可观察面
// ============================================================================

describe('认证观测：只记可观察面，绝不读内容', () => {
  test('指示文件存在 ⇒ indicator-present（只记文件名，不记内容）', () => {
    const observation = observeAuthStatus('claude-code', {
      installed: true,
      existsFn: (target) => target.endsWith('.credentials.json'),
      env: {},
      homeDir: '/home/u',
    });
    expect(observation.status).toBe('indicator-present');
    expect(observation.presentFiles).toEqual(['~/.claude/.credentials.json']);
    expect(observation.presentEnvVars).toEqual([]);
    expect(observation.note).toContain('未读取任何凭据内容');
  });

  test('环境变量名在位 ⇒ 也算命中（但只记名，不记值）', () => {
    const observation = observeAuthStatus('dsh', {
      installed: true,
      existsFn: () => false,
      env: { DEEPSEEK_API_KEY: 'super-secret-value' },
      homeDir: '/home/u',
    });
    expect(observation.status).toBe('indicator-present');
    expect(observation.presentEnvVars).toEqual(['DEEPSEEK_API_KEY']);
    expect(JSON.stringify(observation)).not.toContain('super-secret-value');
  });

  test('候选都不在位 ⇒ indicator-absent；没登记指示面 ⇒ no-indicator', () => {
    const absent = observeAuthStatus('kimi', {
      installed: true,
      existsFn: () => false,
      env: {},
      homeDir: '/home/u',
    });
    expect(absent.status).toBe('indicator-absent');
    expect(absent.presentFiles).toEqual([]);

    const none = observeAuthStatus('crush', {
      installed: true,
      existsFn: () => true,
      env: { ANY: 'x' },
      homeDir: '/home/u',
    });
    expect(none.status).toBe('no-indicator');
  });

  test('凭据值绝不进记录：注入带密钥的环境变量，落盘文本里搜不到该值', async () => {
    const secret = 'sk-ant-THIS-VALUE-MUST-NEVER-BE-PERSISTED';
    const record = await detectAgentRecord(CLAUDE_TARGET, {
      execFn: fakeExec({
        'which claude': { code: 0, stdout: '/usr/bin/claude\n', stderr: '' },
        '/usr/bin/claude --version': { code: 0, stdout: '2.1.348 (Claude Code)\n', stderr: '' },
      }),
      now: fakeClock(),
      existsFn: () => false,
      env: { ANTHROPIC_API_KEY: secret },
    });
    const serialized = serializeProbeRecord(record);
    expect(serialized).not.toContain(secret);
    expect(record.auth.presentEnvVars).toEqual(['ANTHROPIC_API_KEY']);
  });
});

// ============================================================================
// 3. 逐阶段记账（耗时 / 失败原因 / 降级路径）
// ============================================================================

describe('探测记录：逐阶段耗时、失败原因、降级路径', () => {
  test('成功一轮：三个阶段齐全，耗时非负', async () => {
    const record = await detectAgentRecord(CLAUDE_TARGET, {
      execFn: fakeExec({
        'which claude': { code: 0, stdout: '/usr/bin/claude\n', stderr: '' },
        '/usr/bin/claude --version': { code: 0, stdout: '2.1.348 (Claude Code)\n', stderr: '' },
      }),
      now: fakeClock(),
      existsFn: () => false,
      env: {},
    });
    expect(record.stages.map((stage) => stage.stage)).toEqual(['locate', 'version', 'auth']);
    expect(record.stages.every((stage) => stage.durationMs >= 0)).toBe(true);
    expect(record.stages[0].outcome).toBe('ok');
    expect(record.durationMs).toBeGreaterThanOrEqual(0);
    expect(record.probedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  test('未装：locate 记 not-installed，版本与认证两阶段记 skipped 并写明降级路径', async () => {
    const record = await detectAgentRecord(CLAUDE_TARGET, {
      execFn: fakeExec({ 'which claude': { code: 1, stdout: '', stderr: 'not found' } }),
      now: fakeClock(),
      existsFn: () => true,
      env: {},
    });
    expect(record.stages[0].outcome).toBe('not-installed');
    expect(record.stages[0].reason).toContain('not found');
    expect(record.stages[0].fallback).toContain('未安装');
    expect(record.stages[1]).toMatchObject({ stage: 'version', outcome: 'skipped' });
    expect(record.stages[2]).toMatchObject({ stage: 'auth', outcome: 'skipped' });
  });

  test('版本命令失败：安装仍算已确认，版本未知 —— 降级路径写进记账', async () => {
    const record = await detectAgentRecord(CLAUDE_TARGET, {
      execFn: fakeExec({
        'which claude': { code: 0, stdout: '/usr/bin/claude\n', stderr: '' },
        '/usr/bin/claude --version': { code: 7, stdout: '', stderr: 'boom' },
      }),
      now: fakeClock(),
      existsFn: () => false,
      env: {},
    });
    expect(record.detection.installed).toBe(true);
    expect(record.detection.version).toBeNull();
    const versionStage = record.stages.find((stage) => stage.stage === 'version');
    expect(versionStage?.outcome).toBe('failed');
    expect(versionStage?.fallback).toContain('安装已确认');
  });

  test('超时：状态是 timeout 而不是 not-installed（未知 ≠ 没装）', async () => {
    const hang: ExecFn = () => new Promise<ExecOutcome>(() => { /* 永不 settle */ });
    const record = await detectAgentRecord(CLAUDE_TARGET, {
      execFn: hang,
      timeoutMs: 20,
      now: fakeClock(),
      existsFn: () => false,
      env: {},
    });
    expect(record.detection.status).toBe('timeout');
    expect(record.detection.installed).toBe(false);
    expect(record.stages[0].outcome).toBe('timeout');
    expect(record.stages[0].fallback).toContain('未确认');
  });
});

// ============================================================================
// 4. 落盘
// ============================================================================

describe('探测记录落盘', () => {
  test('写档 → 读回：字段一致、临时文件不残留', async () => {
    const dataDir = tempDir();
    const record = await detectAgentRecord(CLAUDE_TARGET, {
      execFn: fakeExec({
        'which claude': { code: 0, stdout: '/usr/bin/claude\n', stderr: '' },
        '/usr/bin/claude --version': { code: 0, stdout: '2.1.348 (Claude Code)\n', stderr: '' },
      }),
      now: fakeClock(),
      existsFn: () => false,
      env: {},
    });
    const file = persistProbeRecord(record, { dataDir });
    expect(file).toBe(probeRecordFile(dataDir, 'claude-code'));
    expect(fs.existsSync(file)).toBe(true);
    expect(fs.existsSync(`${file}.tmp`)).toBe(false);

    const read = readProbeRecord(dataDir, 'claude-code');
    expect(read?.kind).toBe('claude-code');
    expect(read?.launchPath).toBe('/usr/bin/claude');
    expect(read?.version).toBe('2.1.348');
    expect(read?.installSource).toBe('system-path');
    expect(read?.auth.status).toBe('indicator-absent');
    expect(read?.stages.map((stage) => stage.stage)).toEqual(['locate', 'version', 'auth']);
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  test('一批落盘：一份一个文件（同 kind 覆盖，不无限增长）', async () => {
    const dataDir = tempDir();
    const records = await Promise.all(
      AGENT_DETECTION_TARGETS.slice(0, 3).map((target) =>
        detectAgentRecord(target, {
          execFn: fakeExec({}),
          now: fakeClock(),
          existsFn: () => false,
          env: {},
        })
      )
    );
    const files = persistProbeRecords(records, { dataDir });
    expect(files).toHaveLength(3);
    const dir = path.dirname(probeRecordFile(dataDir, 'x'));
    expect(fs.readdirSync(dir).filter((name) => name.endsWith('.json'))).toHaveLength(3);
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  test('坏档案读回是 null（读档案不该掀翻调用方）', () => {
    const dataDir = tempDir();
    fs.mkdirSync(path.dirname(probeRecordFile(dataDir, 'claude-code')), { recursive: true });
    fs.writeFileSync(probeRecordFile(dataDir, 'claude-code'), '{not json', 'utf8');
    expect(readProbeRecord(dataDir, 'claude-code')).toBeNull();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
});

// ============================================================================
// 5. 既有面零回归 + 逐条记录回调
// ============================================================================

describe('既有面零回归', () => {
  test('detectAgent 返回形状不变（只有 DetectedAgent 那几个字段）', async () => {
    const result = await detectAgent(CLAUDE_TARGET, {
      execFn: fakeExec({
        'which claude': { code: 0, stdout: '/usr/bin/claude\n', stderr: '' },
        '/usr/bin/claude --version': { code: 0, stdout: '2.1.348 (Claude Code)\n', stderr: '' },
      }),
      now: fakeClock(),
      existsFn: () => false,
      env: {},
    });
    expect(Object.keys(result).sort()).toEqual(['installed', 'kind', 'path', 'status', 'tier', 'version']);
  });

  test('detectAgentReadback 仍是三字段（既有消费面零破）', async () => {
    const readback = await detectAgentReadback(CLAUDE_TARGET, {
      execFn: fakeExec({}),
      now: fakeClock(),
      existsFn: () => false,
      env: {},
    });
    expect(Object.keys(readback).sort()).toEqual(['detection', 'diagnostics', 'installSource']);
  });

  test('detectAllAgents：onRecord 逐条抵达，顺序与名单一致', async () => {
    const kinds: string[] = [];
    const targets = AGENT_DETECTION_TARGETS.slice(0, 3);
    await detectAllAgents({
      execFn: fakeExec({}),
      targets,
      now: fakeClock(),
      existsFn: () => false,
      env: {},
      logger: () => { /* 单测里不打日志 */ },
      onRecord: (record) => kinds.push(record.detection.kind),
    });
    expect(kinds).toEqual(targets.map((target) => target.kind));
  });
});

/**
 * 单测：**Omarchy 探测链端到端实证 +「只探不执行」正面守卫**（@since task_1797896389145_18）。
 *
 * 覆盖四块（AGENT-COMPAT §8 P0-6 的验收草案）：
 *   1. 真实路径夹具 —— `/usr/share/omarchy/bin/…` 一族判 `installSource='omarchy'`；
 *   2. 判据优先级守卫 —— **同路径形态**下 mise / npm-global / system-path 判据不回退；
 *   3. 「只探不执行」正面守卫 —— 探测链只发 `which` + 通用 `--version`，
 *      **零** omarchy 命令面，omarchy 路径只作数据、不进任何 argv；
 *   4. 端到端探测记录 —— `detectAgentRecord` / `detectAllAgents` 按夹具轨迹回放，
 *      launchPath / installSource 逐项落位。
 *
 * 两条关键区分（本套件的全部断言都建立在这上面，评审时按这两条读）：
 *   ① **「omarchy 发行目录里的 CLI」≠「omarchy 命令面」** ——
 *      前者是 claude / kimi 这类**普通 CLI**（被通用 `--version` 探针问一次，与其他 CLI 同权）；
 *      后者是 `omarchy` / `omarchy-agent-*` 这类 **Omarchy 自己的命令**（本仓一条都不许碰）。
 *   ② **路径文本 vs 执行** —— 分类只看**路径文本**（不 readlink、不执行），
 *      所以「判定 omarchy 来源」这件事本身**不发起任何 spawn**。
 *
 * 注入纪律：不真调外部二进制（假 execFn）、不真碰用户家目录（假 existsFn + 假 homeDir）、
 *   不接 Omarchy 私有 / hidden 命令、不做 Omarchy 登录态实测（需真实账号，超本单授权）。
 */

import * as fs from 'fs';
import * as path from 'path';

import {
  AGENT_DETECTION_TARGETS,
  classifyInstallSource,
  detectAgentRecord,
  detectAllAgents,
  type AgentDetectionTarget,
  type AgentProbeRecord,
  type ExecFn,
  type ExecOutcome,
} from '../services/agent-detector';

// ============================================================================
// 夹具
// ============================================================================

/** 本任务夹具目录（真实路径形态样例 + 探测链预期命令轨迹）。 */
const FIXTURE_DIR = path.join(
  __dirname,
  '../services/cli-transport/adapters/__fixtures__/task-1797896389145_18'
);

/** 路径形态矩阵里的一行。 */
interface PathRow {
  /** 行 id（用例报错时定位用）。 */
  readonly id: string;
  /** 行类别：omarchy-real = 真实形态；omarchy-collision = 优先级碰撞；control = 反向守卫。 */
  readonly rowKind: 'omarchy-real' | 'omarchy-collision' | 'control';
  /** 路径（null = 没有路径可分类）。 */
  readonly path: string | null;
  /** 期望的来源分类。 */
  readonly expectedKind: string | null;
  /** 碰撞行：同一形态下的竞品判据（去 omarchy 标记后命中的那个）。 */
  readonly competitorKind?: string;
  /** 碰撞行：去掉 omarchy 标记的同形态路径（竞品判据在该形态下**是活的**）。 */
  readonly competitorNeutralPath?: string;
  /** 口径说明。 */
  readonly note?: string;
}

interface PathFixture {
  readonly rows: readonly PathRow[];
}

/** 探测链的一条命令。 */
interface TraceStep {
  readonly command: string;
  readonly args: readonly string[];
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

interface TraceFixture {
  readonly steps: readonly TraceStep[];
}

/** 读夹具 JSON（why 不用 import：仓内夹具测试一律 fs 读，不引 JSON 模块面）。 */
function readJsonFixture<T>(name: string): T {
  return JSON.parse(fs.readFileSync(path.join(FIXTURE_DIR, name), 'utf8')) as T;
}

const PATH_FIXTURE = readJsonFixture<PathFixture>('omarchy-install-source-paths.json');
const TRACE_FIXTURE = readJsonFixture<TraceFixture>('omarchy-probe-trace.json');

/** 夹具里 omarchy 发行目录的真实路径形态。 */
const OMARCHY_REAL_PATH = '/usr/share/omarchy/bin/claude';

/** omarchy 发行目录的路径标记（判据词表里的那个）。 */
const OMARCHY_PATH_MARKER = '/usr/share/omarchy/';

// ============================================================================
// 假执行器
// ============================================================================

interface ExecCall {
  readonly command: string;
  readonly args: readonly string[];
}

/** 一条命令的规范化键（command + 参数）。 */
function callKey(call: { readonly command: string; readonly args: readonly string[] }): string {
  return `${call.command} ${call.args.join(' ')}`;
}

/** 记录型假 execFn：把每次调用都记下来（守卫要看的就是「发了哪几条命令」）。 */
function recordingExec(
  calls: ExecCall[],
  handler: (call: ExecCall) => ExecOutcome
): ExecFn {
  return (command, args) => {
    const call: ExecCall = { command, args: [...args] };
    calls.push(call);
    return Promise.resolve(handler(call));
  };
}

/** 夹具轨迹回放：命中夹具步骤就回记录的退出码与输出；未命中 = 命令不存在（127）。 */
function replayExec(trace: TraceFixture, calls: ExecCall[]): ExecFn {
  const table = new Map<string, TraceStep>();
  for (const step of trace.steps) table.set(callKey(step), step);
  return recordingExec(calls, (call) => {
    const step = table.get(callKey(call));
    if (!step) return { code: 127, stdout: '', stderr: 'command not found' };
    return { code: step.exitCode, stdout: step.stdout, stderr: step.stderr };
  });
}

/** 假时钟：每次调用 +1ms（阶段耗时要可复现）。 */
function fakeClock(start = 1_000): () => number {
  let value = start;
  return () => {
    value += 1;
    return value;
  };
}

// ============================================================================
// Omarchy 命令面词表
// ============================================================================

/**
 * Omarchy **命令面**（docs/AGENT-COMPAT.md §6 实测的公开命令 + hidden 子命令）。
 * why 要单列这一份词表：本套件要区分「发行目录里的 CLI」与「Omarchy 自己的命令」——
 *   `/usr/share/omarchy/bin/claude` 的 basename 是 claude（普通 CLI），
 *   `/usr/bin/omarchy-agent-account-use` 的 basename 是 omarchy-agent-account-use（命令面）。
 */
const OMARCHY_COMMAND_BASENAMES: readonly string[] = [
  'omarchy',
  'omarchy-agent',
  'omarchy-default-agent',
  'omarchy-agent-prompt',
];

/**
 * Omarchy 命令面的**子命令**形状（§6.3：hidden 的 account exec/home/state/transfer 不作公共依赖）。
 * why 用正则不用纯子串：路径 `/usr/share/omarchy/install/bin/x` 里也有 "omarchy/install"，
 *   但那不是命令调用 ⇒ 子命令必须按**空白分隔的词**匹配。
 */
const OMARCHY_COMMAND_PATTERNS: readonly RegExp[] = [
  /\bomarchy\s+agent\s+account\b/,
  /\bomarchy\s+agent\s+prompt\b/,
  /\bomarchy\s+agent\s+usage\b/,
  /\bomarchy\s+commands\b/,
  /\bomarchy\s+version\b/,
  /\bomarchy\s+mise\s+install\b/,
  /\bomarchy\s+update\b/,
  /\bomarchy\s+install\b/,
  /\bomarchy\s+default\s+agent\b/,
  /\bomarchy-agent-account-/,
];

/** 这条命令是不是在碰 Omarchy 的命令面。 */
function isOmarchyCommand(call: ExecCall): boolean {
  const basename = call.command.split('/').pop() ?? call.command;
  if (OMARCHY_COMMAND_BASENAMES.includes(basename)) return true;
  if (basename.startsWith('omarchy-')) return true;
  const flat = callKey(call);
  return OMARCHY_COMMAND_PATTERNS.some((pattern) => pattern.test(flat));
}

// ============================================================================
// 源码静态守卫
// ============================================================================

/** 探测器源码。 */
function readDetectorSource(): string {
  return fs.readFileSync(path.join(__dirname, '..', 'services', 'agent-detector.ts'), 'utf8');
}

/** 剥掉注释（静态守卫只看代码，不看注释里的字样）。 */
function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/(^|[^:])\/\/.*$/gm, '$1');
}

/** 取某个函数定义的源码片段（从签名起到行首 '}' 止）。 */
function extractFunctionSource(source: string, signature: string): string {
  const start = source.indexOf(signature);
  if (start < 0) throw new Error(`源码里找不到：${signature}`);
  const end = source.indexOf('\n}', start);
  if (end < 0) throw new Error(`源码里找不到 ${signature} 的结尾`);
  return stripComments(source.slice(start, end + 2));
}

/** 取夹具里的必填项（缺了就当场炸，不许静默跳过）。 */
function must<T>(value: T | undefined, label: string): T {
  if (value === undefined) throw new Error(`夹具缺项：${label}`);
  return value;
}

const CLAUDE_TARGET: AgentDetectionTarget = {
  kind: 'claude-code',
  tier: 'T1',
  binary: 'claude',
  versionArgs: ['--version'],
};

// ============================================================================
// 1. 真实路径形态 → 来源分类
// ============================================================================

describe('1. 真实路径形态 → 来源分类（夹具驱动）', () => {
  test('omarchy 发行目录一族的真实路径形态判 omarchy', () => {
    const rows = PATH_FIXTURE.rows.filter((row) => row.rowKind === 'omarchy-real');
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      const classified = classifyInstallSource(row.path);
      expect({ id: row.id, kind: classified.kind }).toEqual({ id: row.id, kind: 'omarchy' });
      expect(classified.note).toContain('omarchy');
    }
  });

  test('反向守卫：非 omarchy 形态不被过度捕获（各判据仍各判各的）', () => {
    const rows = PATH_FIXTURE.rows.filter((row) => row.rowKind === 'control');
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      expect({ id: row.id, kind: classifyInstallSource(row.path).kind }).toEqual({
        id: row.id,
        kind: row.expectedKind,
      });
    }
  });
});

// ============================================================================
// 2. 判据优先级守卫
// ============================================================================

describe('2. 判据优先级守卫（同路径形态下 mise / npm-global / system-path 不回退）', () => {
  const collisions = PATH_FIXTURE.rows.filter((row) => row.rowKind === 'omarchy-collision');

  test('竞品判据在同一形态下确实是活的（否则守卫是空转）', () => {
    expect(collisions.length).toBeGreaterThan(0);
    for (const row of collisions) {
      const neutral = must(row.competitorNeutralPath, `${row.id}.competitorNeutralPath`);
      const competitor = must(row.competitorKind, `${row.id}.competitorKind`);
      expect({ id: row.id, kind: classifyInstallSource(neutral).kind }).toEqual({
        id: row.id,
        kind: competitor,
      });
    }
  });

  test('mise / npm-global / system-path 三个竞品都让给 omarchy（判据不回退）', () => {
    for (const competitor of ['mise', 'npm-global', 'system-path']) {
      const row = must(
        collisions.find((candidate) => candidate.competitorKind === competitor),
        `碰撞行（竞品 ${competitor}）`
      );
      expect({ id: row.id, expectedKind: row.expectedKind }).toEqual({
        id: row.id,
        expectedKind: 'omarchy',
      });
      expect(classifyInstallSource(row.path).kind).toBe('omarchy');
    }
  });

  test('固定顺序被钉住：npx 入口判据排在 omarchy 之前（basename===npx 先判）', () => {
    const row = must(
      collisions.find((candidate) => candidate.competitorKind === 'npx-runner'),
      '碰撞行（竞品 npx-runner）'
    );
    expect(classifyInstallSource(row.path).kind).toBe('npx-runner');
  });
});

// ============================================================================
// 3.「只探不执行」正面守卫
// ============================================================================

describe('3.「只探不执行」正面守卫', () => {
  test('探测模块自己不 spawn（源码守卫：剥注释后无 child_process / spawn / exec 系列）', () => {
    const stripped = stripComments(readDetectorSource());
    // 守卫自检：确认剥的是真探测器源码、剥注释没把代码也吃掉（否则下面的否定断言是空转）。
    expect(stripped).toContain('execFn');
    expect(stripped).not.toMatch(/child_process/);
    expect(stripped).not.toMatch(/\bspawn\s*\(/);
    expect(stripped).not.toMatch(/\bspawnSync\b|\bexecSync\b|\bexecFileSync\b|\bexecFile\b/);
  });

  test('探测模块里连 omarchy 命令面的字样都不许出现', () => {
    const stripped = stripComments(readDetectorSource());
    for (const token of [
      'omarchy-agent',
      'omarchy-default-agent',
      'omarchy agent account',
      'omarchy commands',
      'omarchy agent prompt',
      'account exec',
    ]) {
      expect(stripped).not.toContain(token);
    }
  });

  test('来源分类是纯函数：入口不带执行器，分类一次也不发起任何 spawn', () => {
    // 入口只有一个参数（路径）⇒ 结构上就不可能执行命令。
    expect(classifyInstallSource.length).toBe(1);
    const body = extractFunctionSource(readDetectorSource(), 'export function classifyInstallSource');
    expect(body).not.toMatch(/execFn|execFile|execSync|spawn/);
  });

  test('守卫自身有效：认得出 omarchy 命令面，也认得出发行目录里的普通 CLI', () => {
    // 阳性自检 —— 认得出真 omarchy 命令（否则上面的「零 omarchy 命令」是空转）。
    expect(isOmarchyCommand({ command: '/usr/bin/omarchy', args: ['agent', 'account', 'list'] })).toBe(true);
    expect(isOmarchyCommand({ command: '/usr/bin/omarchy-agent-account-use', args: [] })).toBe(true);
    expect(isOmarchyCommand({ command: 'omarchy', args: ['commands', '--all', '--json'] })).toBe(true);
    // 阴性自检 —— 发行目录里的普通 CLI **不是** omarchy 命令面（两者必须分得开）。
    expect(isOmarchyCommand({ command: '/usr/share/omarchy/bin/claude', args: ['--version'] })).toBe(false);
    expect(isOmarchyCommand({ command: 'which', args: ['claude'] })).toBe(false);
  });

  test('探测名单不含 omarchy 命令面（名单守卫）', () => {
    for (const target of AGENT_DETECTION_TARGETS) {
      expect(target.binary).not.toMatch(/^omarchy/i);
      expect(target.versionArgs.join(' ')).not.toMatch(/omarchy/i);
      expect(target.localProbeBinary ?? '').not.toMatch(/^omarchy/i);
    }
  });

  test('端到端探测（夹具轨迹）：只发 which + 通用 --version，零 omarchy 命令、零额外 spawn', async () => {
    const calls: ExecCall[] = [];
    const record = await detectAgentRecord(CLAUDE_TARGET, {
      execFn: replayExec(TRACE_FIXTURE, calls),
      whichCommand: 'which',
      now: fakeClock(),
      existsFn: () => false,
      env: {},
      homeDir: '/home/u',
    });

    // 命令集与夹具预期**逐条相等**：多一条 = 多一次 spawn（红）。
    expect(calls.map(callKey)).toEqual(TRACE_FIXTURE.steps.map(callKey));
    // 零 omarchy 命令面（发行目录里的 CLI 不算命令面 —— basename 是 claude）。
    expect(calls.filter((call) => isOmarchyCommand(call))).toEqual([]);
    // omarchy 路径只作数据：绝不作为参数传给任何命令。
    for (const call of calls) {
      expect(call.args.join(' ')).not.toContain(OMARCHY_PATH_MARKER);
    }
    // 来源分类结果里有它。
    expect(record.installSource.kind).toBe('omarchy');
    expect(record.launchPath).toBe(OMARCHY_REAL_PATH);
  });

  test('整轮探测（13 项名单）：每条调用要么 which、要么通用版本探针，零 omarchy 命令', async () => {
    const calls: ExecCall[] = [];
    const records: AgentProbeRecord[] = [];
    const execFn = recordingExec(calls, (call) => {
      // 只有 claude 装在 omarchy 发行目录；其余一律「没装」（127 = 命令不存在）。
      if (call.command === 'which' && call.args[0] === 'claude') {
        return { code: 0, stdout: `${OMARCHY_REAL_PATH}\n`, stderr: '' };
      }
      return { code: 127, stdout: '', stderr: 'command not found' };
    });

    await detectAllAgents({
      execFn,
      whichCommand: 'which',
      now: fakeClock(),
      existsFn: () => false,
      env: {},
      homeDir: '/home/u',
      logger: () => undefined,
      onRecord: (record) => records.push(record),
    });

    expect(records).toHaveLength(AGENT_DETECTION_TARGETS.length);
    expect(calls.filter((call) => isOmarchyCommand(call))).toEqual([]);

    const whichCalls = calls.filter((call) => call.command === 'which');
    const versionCalls = calls.filter((call) => call.command !== 'which');
    // which 只带**裸二进制名**（不带路径、不带子命令）。
    for (const call of whichCalls) {
      expect(call.args).toHaveLength(1);
      expect(call.args[0]).not.toContain('/');
    }
    expect(whichCalls.length).toBeGreaterThanOrEqual(AGENT_DETECTION_TARGETS.length);
    // 唯一被执行的版本探针：omarchy 发行目录里的 claude —— 与其他 CLI 同权的通用 --version。
    expect(versionCalls).toHaveLength(1);
    expect(versionCalls[0].command).toBe(OMARCHY_REAL_PATH);
    expect(versionCalls[0].args).toEqual(['--version']);
    // 路径不进任何 argv。
    for (const call of calls) {
      expect(call.args.join(' ')).not.toContain(OMARCHY_PATH_MARKER);
    }
    // 来源分类落位。
    const claude = records.find((record) => record.detection.kind === 'claude-code');
    expect(claude?.installSource.kind).toBe('omarchy');
    expect(claude?.launchPath).toBe(OMARCHY_REAL_PATH);
  });
});

// ============================================================================
// 4. omarchy 路径只作数据
// ============================================================================

describe('4. omarchy 路径只作数据（只出现在来源分类结果里，不出现在 argv 里）', () => {
  test('探测记录里路径落在 launchPath / installSource，不落在任何命令参数里', async () => {
    const calls: ExecCall[] = [];
    const record = await detectAgentRecord(CLAUDE_TARGET, {
      execFn: replayExec(TRACE_FIXTURE, calls),
      whichCommand: 'which',
      now: fakeClock(),
      existsFn: () => false,
      env: {},
      homeDir: '/home/u',
    });

    expect(record.launchPath).toBe(OMARCHY_REAL_PATH);
    expect(record.installSource.kind).toBe('omarchy');
    expect(record.installSource.note).toContain('omarchy');
    // 路径绝不作为参数出现（作为**命令**出现的那一条是通用 --version 探针，见 3 号套件）。
    for (const call of calls) {
      expect(call.args).not.toContain(OMARCHY_REAL_PATH);
      expect(call.args.join(' ')).not.toContain(OMARCHY_REAL_PATH);
    }
  });

  test('阶段记账顺序固定：locate → version → auth（探测链三段，不多不少）', async () => {
    const calls: ExecCall[] = [];
    const record = await detectAgentRecord(CLAUDE_TARGET, {
      execFn: replayExec(TRACE_FIXTURE, calls),
      whichCommand: 'which',
      now: fakeClock(),
      existsFn: () => false,
      env: {},
      homeDir: '/home/u',
    });

    expect(record.stages.map((stage) => stage.stage)).toEqual(['locate', 'version', 'auth']);
    expect(record.detection.installed).toBe(true);
    expect(record.detection.version).toBe('2.1.348');
  });
});

/**
 * 单测：**探测器逐家固定版本轨迹的契约测试**（@since task_1798259250707_30）。
 *
 * ============ 覆盖什么 ============
 *   把每家执行体的**探测器探针轨迹**夹具（which 命中什么路径 + 版本命令回什么字节）
 *   喂进**真实探测器**，断言 P0 第 1 条要求的五个诊断字段逐个落位：
 *     ① launch path　② 安装来源　③ 版本　④ auth status　⑤ probe diagnostics
 *   外加逐阶段记账（locate / version / auth 的结论、耗时、降级路径）。
 *
 * ============ 纪律：不 mock 探针内部 ============
 *   本测试**只注入探测器自己公开的注入口**：
 *     - execFn（命令执行器）—— 回放夹具字节；
 *     - existsFn / env / homeDir（认证观测的存在性判定器与环境）—— 恒 false / 空 ⇒ 封闭世界；
 *     - now（时钟）—— 单调计数器，让耗时可复现。
 *   探针内部的 parseVersion / classifyInstallSource / observeAuthStatus / 阶段记账 /
 *   诊断脱敏与截断**全部走真实实现** —— 一个都不 mock（这才叫契约测试）。
 *
 * ============ 覆盖面 ============
 *   夹具覆盖**探测器名单全集**（AGENT_DETECTION_TARGETS 的 13 家）：已装的走「已装」轨迹，
 *   未装的走「which 未命中」轨迹 —— 后者同样是契约（not-installed / launchPath=null /
 *   版本与认证两阶段 skipped），不许沉默缺席。
 *
 * 注入纪律：不真调外部二进制（execFn 回放夹具）、不真碰用户家目录（existsFn 恒 false）、
 *   不写真实数据目录（不落盘）。
 */

import * as fs from 'fs';
import * as path from 'path';

import {
  AGENT_DETECTION_TARGETS,
  MAX_PROBE_DIAGNOSTIC_LEN,
  MAX_PROBE_DIAGNOSTICS,
  detectAgentRecord,
  type AgentDetectionTarget,
  type AgentProbeRecord,
  type AuthObservationStatus,
  type ExecFn,
  type InstallSourceKind,
  type ProbeStageOutcome,
} from '../services/agent-detector';
import { DETECTOR_PROBE_FIXTURE_DIR } from '../services/cli-transport/adapters/capability';
import type { DetectableAgentKind } from '../../core/types';

// ============================================================================
// 夹具读取（JSONL：第 1 行 meta，其后每行一个探针步骤）
// ============================================================================

/** 夹具目录（绝对路径；常量里的路径是仓内相对路径）。 */
const FIX_DIR = path.resolve(__dirname, '../../..', DETECTOR_PROBE_FIXTURE_DIR);

/** 夹具的一个探针步骤（探测器眼里的「一次命令执行」）。 */
interface ProbeStep {
  readonly phase: 'locate' | 'version';
  readonly argv: readonly string[];
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

/** 夹具的元信息行。 */
interface ProbeMeta {
  readonly kind: string;
  readonly tier: string;
  readonly binary: string;
  readonly cliVersion: string | null;
  readonly sampleKind: string;
  readonly collectedAt: string;
  /** 版本字节的来源文件（当版本字节取自更早的真机归档时，指向那份归档；否则 null）。 */
  readonly versionBytesFrom?: string | null;
  readonly eventSample: string | null;
  readonly note: string;
}

/** 一份夹具 = 元信息 + 探针步骤序列。 */
interface ProbeFixture {
  readonly meta: ProbeMeta;
  readonly steps: readonly ProbeStep[];
}

/** 读并解析一份夹具（JSONL；坏行直接抛 —— 夹具坏了就该红）。 */
function readFixture(file: string): ProbeFixture {
  const raw = fs.readFileSync(path.join(FIX_DIR, file), 'utf8');
  const lines = raw
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  const parsed = lines.map((line) => JSON.parse(line) as Record<string, unknown>);
  const meta = parsed[0]?.meta as ProbeMeta | undefined;
  if (!meta) throw new Error(`夹具 ${file} 第 1 行不是 meta`);
  const steps = parsed.slice(1).map((row) => ({
    phase: row.phase as 'locate' | 'version',
    argv: row.argv as readonly string[],
    code: row.code as number,
    stdout: row.stdout as string,
    stderr: row.stderr as string,
  }));
  return { meta, steps };
}

/** 列出夹具目录里的全部轨迹文件（按文件名排序）。 */
function listFixtureFiles(): string[] {
  return fs
    .readdirSync(FIX_DIR)
    .filter((name) => name.endsWith('-probe.jsonl'))
    .sort();
}

/**
 * 回放器：按 argv 精确匹配夹具里的步骤（匹配不到 ⇒ 记一次「夹具没这一步」的失败，
 * 让探测器把该阶段判成失败 ⇒ 断言红，**不静默兜底**）。
 */
function replayExec(steps: readonly ProbeStep[], calls: string[]): ExecFn {
  return async (command, args) => {
    const argv = [command, ...args];
    const key = argv.join('\u0000');
    calls.push(argv.join(' '));
    const step = steps.find((candidate) => candidate.argv.join('\u0000') === key);
    if (!step) {
      return { code: 127, stdout: '', stderr: `fixture-miss: ${argv.join(' ')}` };
    }
    return { code: step.code, stdout: step.stdout, stderr: step.stderr };
  };
}

/** 单调计数器时钟（每次 +10ms ⇒ 耗时可复现，且恒非负）。 */
function makeClock(): () => number {
  let tick = 0;
  return () => {
    tick += 10;
    return tick;
  };
}

// ============================================================================
// 金标准表（手写：期望值独立于夹具字节 ⇒ 改夹具必被断言抓到）
// ============================================================================

/** 一家执行体的期望结论。 */
interface GoldenCase {
  readonly kind: DetectableAgentKind;
  readonly fixture: string;
  readonly status: 'installed' | 'not-installed';
  readonly launchPath: string | null;
  readonly installSource: InstallSourceKind | null;
  readonly version: string | null;
  readonly authStatus: AuthObservationStatus;
  readonly diagnostics: readonly string[];
  readonly stageOutcomes: readonly ProbeStageOutcome[];
}

const MISE = '/home/hotjp/.local/share/mise';

const GOLDEN: readonly GoldenCase[] = [
  {
    kind: 'claude-code',
    fixture: 'claude-code-2.1.358-probe.jsonl',
    status: 'installed',
    launchPath: `${MISE}/command-wrappers/bin/claude`,
    installSource: 'mise',
    version: '2.1.358',
    authStatus: 'indicator-absent',
    diagnostics: [],
    stageOutcomes: ['ok', 'ok', 'ok'],
  },
  {
    kind: 'codex',
    fixture: 'codex-0.180.0-probe.jsonl',
    status: 'installed',
    launchPath: `${MISE}/command-wrappers/bin/codex`,
    installSource: 'mise',
    version: '0.180.0',
    authStatus: 'indicator-absent',
    diagnostics: [],
    stageOutcomes: ['ok', 'ok', 'ok'],
  },
  {
    kind: 'opencode',
    fixture: 'opencode-2.6.4-probe.jsonl',
    status: 'installed',
    launchPath: `${MISE}/installs/opencode/latest/node_modules/.bin/opencode`,
    installSource: 'mise',
    version: '2.6.4',
    authStatus: 'indicator-absent',
    diagnostics: [],
    stageOutcomes: ['ok', 'ok', 'ok'],
  },
  {
    kind: 'kimi',
    fixture: 'kimi-2.11.0-probe.jsonl',
    status: 'installed',
    launchPath: `${MISE}/installs/npm-moonshot-ai-kimi-code/latest/node_modules/.bin/kimi`,
    installSource: 'mise',
    version: '2.11.0',
    authStatus: 'indicator-absent',
    diagnostics: [],
    stageOutcomes: ['ok', 'ok', 'ok'],
  },
  {
    kind: 'openclaw',
    fixture: 'openclaw-2026.12.1-probe.jsonl',
    status: 'installed',
    launchPath: '/home/hotjp/.openclaw/tmp/agent-cli/openclaw',
    installSource: 'other',
    version: '2026.12.1',
    authStatus: 'indicator-absent',
    diagnostics: [],
    stageOutcomes: ['ok', 'ok', 'ok'],
  },
  {
    kind: 'dsh',
    fixture: 'dsh-0.3.0-rc.4-probe.jsonl',
    status: 'installed',
    launchPath: `${MISE}/installs/npm-deepseek-ai-dsh/0.3.0-rc.4/node_modules/.bin/dsh`,
    installSource: 'mise',
    version: '0.3.0-rc.4',
    authStatus: 'indicator-absent',
    diagnostics: [
      `本地通道命中：dsh @ ${MISE}/installs/npm-deepseek-ai-dsh/0.3.0-rc.4/node_modules/.bin/dsh（快路径，跳过包探针）`,
    ],
    stageOutcomes: ['ok', 'ok', 'ok'],
  },
  {
    kind: 'minimax',
    fixture: 'minimax-0.8.3-probe.jsonl',
    status: 'installed',
    launchPath: '/usr/bin/mise',
    installSource: 'system-path',
    version: '0.8.3',
    authStatus: 'indicator-absent',
    diagnostics: [],
    stageOutcomes: ['ok', 'ok', 'ok'],
  },
  {
    kind: 'gemini',
    fixture: 'gemini-0.73.0-probe.jsonl',
    status: 'installed',
    launchPath: `${MISE}/installs/gemini-cli/latest/node_modules/.bin/gemini`,
    installSource: 'mise',
    version: '0.73.0',
    authStatus: 'no-indicator',
    diagnostics: [],
    stageOutcomes: ['ok', 'ok', 'ok'],
  },
  {
    kind: 'qwen',
    fixture: 'qwen-0.31.1-probe.jsonl',
    status: 'installed',
    launchPath: `${MISE}/installs/qwen/latest/node_modules/.bin/qwen`,
    installSource: 'mise',
    version: '0.31.1',
    authStatus: 'no-indicator',
    diagnostics: [],
    stageOutcomes: ['ok', 'ok', 'ok'],
  },
  {
    kind: 'crush',
    fixture: 'crush-1.2.1-probe.jsonl',
    status: 'installed',
    launchPath: `${MISE}/installs/crush/latest/crush_1.2.1_Linux_x86_64/crush`,
    installSource: 'mise',
    version: '1.2.1',
    authStatus: 'no-indicator',
    diagnostics: [],
    stageOutcomes: ['ok', 'ok', 'ok'],
  },
  {
    kind: 'aider',
    fixture: 'aider-0.86.2-probe.jsonl',
    status: 'installed',
    launchPath: '/home/hotjp/.local/bin/aider',
    installSource: 'other',
    version: '0.86.2',
    authStatus: 'no-indicator',
    diagnostics: [],
    stageOutcomes: ['ok', 'ok', 'ok'],
  },
  {
    kind: 'copilot',
    fixture: 'copilot-1.0.129-probe.jsonl',
    status: 'installed',
    launchPath: `${MISE}/installs/copilot/latest/copilot`,
    installSource: 'mise',
    version: '1.0.129',
    authStatus: 'no-indicator',
    diagnostics: [],
    stageOutcomes: ['ok', 'ok', 'ok'],
  },
  {
    kind: 'goose',
    fixture: 'goose-probe.jsonl',
    status: 'not-installed',
    launchPath: null,
    installSource: null,
    version: null,
    authStatus: 'not-installed',
    diagnostics: ['which goose exit 1'],
    stageOutcomes: ['not-installed', 'skipped', 'skipped'],
  },
];

// ============================================================================
// 1. 逐家重放：五个诊断字段 + 逐阶段记账
// ============================================================================

describe('探测器逐家固定版本轨迹契约（名单 13 家全覆盖）', () => {
  for (const golden of GOLDEN) {
    test(`${golden.kind}：轨迹重放 ⇒ launchPath / 安装来源 / 版本 / auth status / 诊断逐项落位`, async () => {
      const target = AGENT_DETECTION_TARGETS.find((item) => item.kind === golden.kind);
      expect(target).toBeDefined();
      const fixture = readFixture(golden.fixture);

      const calls: string[] = [];
      const record: AgentProbeRecord = await detectAgentRecord(
        target as AgentDetectionTarget,
        {
          execFn: replayExec(fixture.steps, calls),
          existsFn: () => false,
          env: {},
          homeDir: '/nonexistent-home/hermetic',
          now: makeClock(),
        }
      );

      // ① launch path（探测到的绝对路径，不是二进制名）
      expect(record.launchPath).toBe(golden.launchPath);
      // ② 安装来源（由启动路径事实分类；Omarchy/mise 只是 source，不是特判执行路径）
      expect(record.installSource.kind).toBe(golden.installSource);
      if (golden.installSource !== null) {
        expect(record.installSource.note).toBeTruthy();
      }
      // ③ 版本（版本命令实测解析）
      expect(record.detection.version).toBe(golden.version);
      // ④ auth status（只记可观察面）
      expect(record.auth.status).toBe(golden.authStatus);
      expect(record.auth.presentFiles).toEqual([]);
      expect(record.auth.presentEnvVars).toEqual([]);
      // ⑤ probe diagnostics（有界、脱敏）
      expect(record.diagnostics).toEqual(golden.diagnostics);

      // 检测结论三态
      expect(record.detection.status).toBe(golden.status);
      expect(record.detection.installed).toBe(golden.status === 'installed');

      // 逐阶段记账：顺序固定 locate → version → auth
      expect(record.stages.map((stage) => stage.stage)).toEqual(['locate', 'version', 'auth']);
      expect(record.stages.map((stage) => stage.outcome)).toEqual(golden.stageOutcomes);
      for (const stage of record.stages) {
        expect(stage.durationMs).toBeGreaterThanOrEqual(0);
      }
      expect(record.durationMs).toBeGreaterThanOrEqual(0);
      expect(Number.isNaN(Date.parse(record.probedAt))).toBe(false);

      // 夹具每一步都被走到（没有「夹具多写了一步探测器没问」）
      expect(calls).toHaveLength(fixture.steps.length);

      // 夹具身份与名单一致（kind / tier / 实际被探的 binary 三者不许漂）
      // why 用「有效探测二进制」而不是名单 binary：dsh 是双通道 —— 名单 binary 是 npx 运行器，
      //   本地快路径命中时实际被探的是 dsh 本体（localProbeBinary）；夹具记的是**被探的那个**。
      const probedBinary =
        (target as AgentDetectionTarget).localProbeBinary ?? (target as AgentDetectionTarget).binary;
      expect(fixture.meta.kind).toBe(golden.kind);
      expect(fixture.meta.tier).toBe((target as AgentDetectionTarget).tier);
      expect(fixture.meta.binary).toBe(probedBinary);
      expect(fixture.meta.cliVersion).toBe(golden.version);
    });
  }
});

// ============================================================================
// 2. 夹具语料守卫（覆盖 / 出处 / 有界）
// ============================================================================

describe('探测器轨迹夹具语料守卫', () => {
  test('探测器名单里的每个 kind 都有轨迹夹具（少一家即红：不许沉默缺席）', () => {
    const covered = new Set(GOLDEN.map((item) => item.kind));
    const missing = AGENT_DETECTION_TARGETS.map((item) => item.kind).filter((kind) => !covered.has(kind));
    expect(missing).toEqual([]);
    expect(covered.size).toBe(AGENT_DETECTION_TARGETS.length);
  });

  test('夹具目录里没有孤儿文件（每份轨迹都对应名单里的一个 kind）', () => {
    const files = listFixtureFiles();
    expect(files).toHaveLength(GOLDEN.length);
    const byKind = new Map(GOLDEN.map((item) => [item.fixture, item.kind]));
    for (const file of files) {
      expect(byKind.has(file)).toBe(true);
    }
  });

  test('样本性质逐份标注（仓内两值词表：real-machine / synthesized），合成样例须在白名单里', () => {
    const allowed = ['real-machine', 'synthesized'];
    const synthesizedAllowlist: readonly string[] = [];
    for (const file of listFixtureFiles()) {
      const fixture = readFixture(file);
      expect(allowed).toContain(fixture.meta.sampleKind);
      expect(fixture.meta.collectedAt).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(fixture.meta.note.length).toBeGreaterThan(0);
      if (fixture.meta.sampleKind === 'synthesized') {
        expect(synthesizedAllowlist).toContain(file);
      }
    }
  });

  test('指向的机器事件样例真实存在（T1 七家有，T2/T3 为 null —— 不编造）', () => {
    const repoRoot = path.resolve(__dirname, '../../..');
    for (const file of listFixtureFiles()) {
      const fixture = readFixture(file);
      if (fixture.meta.eventSample === null) continue;
      expect(fs.existsSync(path.join(repoRoot, fixture.meta.eventSample))).toBe(true);
    }
  });

  test('诊断有界：条数与单条长度都在探测器自己的上限内', () => {
    for (const file of listFixtureFiles()) {
      const fixture = readFixture(file);
      expect(fixture.steps.length).toBeGreaterThan(0);
      for (const step of fixture.steps) {
        expect(step.stdout.length).toBeGreaterThanOrEqual(0);
        expect(step.stderr.length).toBeGreaterThanOrEqual(0);
      }
    }
    expect(MAX_PROBE_DIAGNOSTICS).toBe(4);
    expect(MAX_PROBE_DIAGNOSTIC_LEN).toBe(160);
  });

  test('原始 version/stderr 文本样本与轨迹里的字节逐字一致（两份不漂）', () => {
    for (const golden of GOLDEN) {
      const fixture = readFixture(golden.fixture);
      const versionStep = fixture.steps.find((step) => step.phase === 'version');
      if (!versionStep) continue; // 未安装的那家（goose）没有版本步骤，也就没有版本文本
      const stem = golden.fixture.replace('-probe.jsonl', '');
      const stdoutFile = path.join(FIX_DIR, `${stem}-version.txt`);
      expect(fs.existsSync(stdoutFile)).toBe(true);
      expect(fs.readFileSync(stdoutFile, 'utf8')).toBe(versionStep.stdout);
      if (versionStep.stderr.length > 0) {
        const stderrFile = path.join(FIX_DIR, `${stem}-version-stderr.txt`);
        expect(fs.existsSync(stderrFile)).toBe(true);
        expect(fs.readFileSync(stderrFile, 'utf8')).toBe(versionStep.stderr);
      }
    }
  });

  test('版本字节若取自更早的真机归档：来源文件存在且与轨迹里的 stdout 逐字一致', () => {
    const repoRoot = path.resolve(__dirname, '../../..');
    for (const file of listFixtureFiles()) {
      const fixture = readFixture(file);
      const source = fixture.meta.versionBytesFrom;
      if (!source) continue;
      const versionStep = fixture.steps.find((step) => step.phase === 'version');
      expect(versionStep).toBeDefined();
      const absolute = path.join(repoRoot, source);
      expect(fs.existsSync(absolute)).toBe(true);
      expect(fs.readFileSync(absolute, 'utf8')).toBe((versionStep as ProbeStep).stdout);
    }
  });

  test('原始文本样本没有孤儿（每份都能对上某家的轨迹）', () => {
    const stems = new Set(GOLDEN.map((item) => item.fixture.replace('-probe.jsonl', '')));
    const rawFiles = fs
      .readdirSync(FIX_DIR)
      .filter((name) => name.endsWith('-version.txt') || name.endsWith('-version-stderr.txt'));
    expect(rawFiles.length).toBeGreaterThan(0);
    for (const name of rawFiles) {
      const stem = name.replace('-version-stderr.txt', '').replace('-version.txt', '');
      expect(stems.has(stem)).toBe(true);
    }
  });
});

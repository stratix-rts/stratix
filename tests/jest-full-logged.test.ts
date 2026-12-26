/**
 * jest 全量跑日志捕获工具（scripts/jest-full-logged.mjs + scripts/lib/jest-log-parse.ts）用例。
 *
 * 背景：flaky 排查第一版只截 tail 4 行 ⇒ 红的时候套件名没捕到。本用例把「FAIL 行捕获」
 *       钉成可回归的能力：
 *         ① 夹具直测解析（FAIL 行 / 套件名 / 用例名 / 汇总行）—— 用真 jest 输出形状的夹具；
 *         ② 端到端测 CLI（退出码透传 / 日志不截断落盘 / 摘要打 stdout）—— 用假 jest 入口，
 *            不烧全量 CPU。
 *
 * jest 是 CJS 且 testMatch 只认 *.test.ts ⇒ 用例放 tests/ 下（仓内标准命令收得到）。
 */

import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  parseJestLog,
  formatJestSummary,
  splitTestName,
  parseCounts,
  stripAnsi,
} from '../scripts/lib/jest-log-parse';

const REPO_ROOT = path.resolve(__dirname, '..');
const CLI = path.join(REPO_ROOT, 'scripts', 'jest-full-logged.mjs');

/**
 * 夹具：真 jest 29 输出形状（含 ANSI 色码、含 verbose 列表、含两个失败套件）。
 * 取材自真跑一次失败用例的原始输出，形状照抄（色码/缩进/分隔符都保留）。
 */
const FIXTURE_LOG = [
  'PASS src/app/__tests__/ok.test.ts',
  'FAIL src/stratix-core/__tests__/flaky.test.ts',
  '  probe group',
  '    ✕ probe group flaky (17 ms)',
  '    ✓ probe group stable',
  '',
  '  ● probe group › probe group flaky',
  '',
  '    expect(received).toBe(expected) // Object.is equality',
  '',
  '    Expected: 2',
  '    Received: 1',
  '',
  '  ● Console',
  '    console.log',
  '      调试输出',
  '',
  'FAIL src/stratix-gateway/mcp/__tests__/broken.test.ts',
  '  ● Test suite failed to run',
  '',
  '    [96msrc/stratix-gateway/mcp/__tests__/broken.test.ts[0m:[93m1[0m:[93m1[0m - [91merror[0m[90m TS2307',
  '',
  'PASS src/stratix-gateway/service/__tests__/boot.test.ts',
  '  service 开机自循环启动对账',
  '    ✓ 自循环状态落库',
  '',
  '  ●  Cannot log after tests are done. Did you forget to wait for something async in your test?',
  '    Attempted to log "[branch-sweep] execute：考察 0"',
  '',
  'Test Suites: 1 failed, 551 passed, 552 total',
  'Tests:       1 failed, 14722 passed, 19 skipped, 14742 total',
  'Snapshots:   0 total',
  'Time:        64.203 s',
  'Ran all test suites.',
].join('\n');

describe('jest 日志解析（scripts/lib/jest-log-parse.ts）', () => {
  it('抽出全部 FAIL 套件名（去重保序）', () => {
    const s = parseJestLog(FIXTURE_LOG);
    expect(s.failedSuites.map((x) => x.file)).toEqual([
      'src/stratix-core/__tests__/flaky.test.ts',
      'src/stratix-gateway/mcp/__tests__/broken.test.ts',
    ]);
  });

  it('抽出失败用例名（describe 路径 › 用例名）与叶子名', () => {
    const s = parseJestLog(FIXTURE_LOG);
    expect(s.failedTests.map((t) => t.name)).toContain('probe group › probe group flaky');
    const flaky = s.failedTests.find((t) => t.name.includes('flaky'));
    expect(flaky?.leaf).toBe('probe group flaky');
    expect(flaky?.suite).toBe('src/stratix-core/__tests__/flaky.test.ts');
  });

  it('把「套件整体跑挂」与真用例失败分开记账', () => {
    const s = parseJestLog(FIXTURE_LOG);
    const broken = s.failedSuites.find((x) => x.file.includes('broken.test.ts'));
    expect(broken?.failedToRun).toBe(true);
    // 套件跑挂不计入 testsFailed 对账 ⇒ 真实失败用例数 = 1，与 Tests: 行一致。
    expect(s.failedTestCount).toBe(1);
    expect(s.countsConsistent).toBe(true);
  });

  it('把「用例跑完了还有异步在打日志」判成套件级错误，不混进用例失败数', () => {
    const s = parseJestLog(FIXTURE_LOG);
    // 这条 `●` 跟在 PASS 块头后（boot.test.ts 绿了）⇒ 套件级收尾噪音。
    const noise = s.suiteErrors.find((e) => e.message.includes('Cannot log after tests are done'));
    expect(noise).toBeDefined();
    expect(noise?.suite).toBe('src/stratix-gateway/service/__tests__/boot.test.ts');
    // 它既不是用例失败，也不会把 boot.test.ts 拉进失败套件列表。
    expect(s.failedTests.some((t) => t.name === noise?.message)).toBe(false);
    expect(s.failedSuites.some((x) => x.file.includes('boot.test.ts'))).toBe(false);
    expect(s.failedTestCount).toBe(1);
    expect(s.countsConsistent).toBe(true);
  });

  it('「套件整体跑挂」也进 suiteErrors（不占用例失败数）', () => {
    const s = parseJestLog(FIXTURE_LOG);
    const runFail = s.suiteErrors.find((e) => e.failedToRun);
    expect(runFail?.message).toBe('Test suite failed to run');
    expect(runFail?.suite).toBe('src/stratix-gateway/mcp/__tests__/broken.test.ts');
  });

  it('不把 `● Console` 小节标题当成失败用例', () => {
    const s = parseJestLog(FIXTURE_LOG);
    expect(s.failedTests.some((t) => t.name === 'Console')).toBe(false);
  });

  it('剥掉 ANSI 色码后再匹配（jest 输出到管道也带色）', () => {
    const s = parseJestLog(FIXTURE_LOG);
    expect(stripAnsi(FIXTURE_LOG)).not.toContain('\u001b[');
    expect(s.failedSuites.every((x) => !x.file.includes('\u001b'))).toBe(true);
    expect(s.failedSuites.some((x) => x.file.includes('broken.test.ts'))).toBe(true);
  });

  it('抽出 Test Suites / Tests 汇总行与计数', () => {
    const s = parseJestLog(FIXTURE_LOG);
    expect(s.suitesSummary).toBe('1 failed, 551 passed, 552 total');
    expect(s.testsSummary).toBe('1 failed, 14722 passed, 19 skipped, 14742 total');
    expect(s.counts.suitesFailed).toBe(1);
    expect(s.counts.suitesPassed).toBe(551);
    expect(s.counts.suitesTotal).toBe(552);
    expect(s.counts.testsFailed).toBe(1);
    expect(s.counts.testsPassed).toBe(14722);
    expect(s.counts.testsSkipped).toBe(19);
    expect(s.counts.testsTotal).toBe(14742);
    expect(s.hasSummary).toBe(true);
  });

  it('全绿日志：没有 FAIL 套件、没有失败用例', () => {
    const green = [
      'PASS src/a.test.ts',
      'PASS src/b.test.ts',
      'Test Suites: 2 passed, 2 total',
      'Tests:       5 passed, 19 skipped, 24 total',
      'Time:        3.1 s',
    ].join('\n');
    const s = parseJestLog(green);
    expect(s.failedSuites).toHaveLength(0);
    expect(s.failedTests).toHaveLength(0);
    expect(s.hasFailure).toBe(false);
    expect(s.passedSuites).toEqual(['src/a.test.ts', 'src/b.test.ts']);
    expect(s.countsConsistent).toBe(true);
  });

  it('日志被截断（没有汇总行）时如实标出来', () => {
    const s = parseJestLog('FAIL src/x.test.ts\n  ● a › b\n');
    expect(s.hasSummary).toBe(false);
    expect(s.failedSuites).toHaveLength(1);
    expect(s.failedTests[0].name).toBe('a › b');
  });

  it('汇总行说 failed=2 但只抓到 1 条用例时报不一致（防日志被截断而无感）', () => {
    const truncated = [
      'FAIL src/x.test.ts',
      '  ● a › b',
      'Tests:       2 failed, 10 passed, 12 total',
    ].join('\n');
    const s = parseJestLog(truncated);
    expect(s.countsConsistent).toBe(false);
    expect(s.counts.testsFailed).toBe(2);
  });

  it('拆用例名 / 抽计数 是纯函数', () => {
    expect(splitTestName('a › b › c')).toEqual({ leaf: 'c', describePath: ['a', 'b'] });
    expect(splitTestName('lonely')).toEqual({ leaf: 'lonely', describePath: [] });
    expect(parseCounts('1 failed, 2 passed, 3 total')).toEqual({
      failed: 1,
      passed: 2,
      skipped: null,
      total: 3,
    });
  });

  it('摘要文本里带 FAIL 套件名与用例名（stdout 给人看的那一份）', () => {
    const s = parseJestLog(FIXTURE_LOG);
    const text = formatJestSummary(s, { logPath: '/tmp/x.log', exitCode: 1 });
    expect(text).toContain('/tmp/x.log');
    expect(text).toContain('退出码：1');
    expect(text).toContain('src/stratix-core/__tests__/flaky.test.ts');
    expect(text).toContain('probe group › probe group flaky');
    expect(text).toContain('Test Suites: 1 failed, 551 passed, 552 total');
  });
});

describe('jest 全量跑包装 CLI（scripts/jest-full-logged.mjs）', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jest-full-logged-test-'));

  /**
   * 干净环境：**清掉 NODE_OPTIONS**。
   *
   * why 必须清：本仓全量门禁跑法（scripts/jest-full-logged.mjs）会给子进程加
   * `--max-old-space-size=4096`，那份 NODE_OPTIONS 会一路继承到本用例 spawn 出来的
   * 子进程 ⇒ 断言「没有 max-old-space-size」会被环境反噬（2026-12-19 全量第 2 轮实测踩到：
   * 用例红，报 Received "NODE_OPTIONS=--max-old-space-size=4096"）。
   */
  const cleanEnv = (): NodeJS.ProcessEnv => {
    const env = { ...process.env };
    delete env.NODE_OPTIONS;
    return env;
  };

  afterAll(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  /** 假 jest 入口：吐一份真形状的失败日志并按约定退出（不跑真 jest，省 CPU）。 */
  const writeFakeJest = (name: string, exitCode: number, body: string): string => {
    const file = path.join(tmpDir, name);
    fs.writeFileSync(
      file,
      [
        '#!/usr/bin/env node',
        `process.stdout.write(${JSON.stringify(body)});`,
        `process.stderr.write('fake jest stderr line\\n');`,
        `process.exit(${exitCode});`,
      ].join('\n'),
    );
    return file;
  };

  /** 假 jest 入口：把自己的 NODE_OPTIONS 吐出来（用来验 worker 堆上限）。 */
  const writeEnvEchoJest = (name: string): string => {
    const file = path.join(tmpDir, name);
    fs.writeFileSync(
      file,
      [
        '#!/usr/bin/env node',
        'process.stdout.write("NODE_OPTIONS=" + (process.env.NODE_OPTIONS || "") + "\\n");',
        'process.exit(0);',
      ].join('\n'),
    );
    return file;
  };

  it('退出码原样透传 jest（红=1）', () => {
    const fake = writeFakeJest('fake-red.mjs', 1, FIXTURE_LOG);
    const logFile = path.join(tmpDir, 'red.log');
    const res = spawnSync(
      process.execPath,
      [CLI, '--jest-bin', fake, '--log-file', logFile],
      { cwd: REPO_ROOT, encoding: 'utf8' },
    );
    expect(res.status).toBe(1);
  }, 60_000);

  it('退出码原样透传 jest（绿=0）', () => {
    const green = [
      'PASS src/a.test.ts',
      'Test Suites: 1 passed, 1 total',
      'Tests:       1 passed, 1 total',
    ].join('\n');
    const fake = writeFakeJest('fake-green.mjs', 0, green);
    const logFile = path.join(tmpDir, 'green.log');
    const res = spawnSync(
      process.execPath,
      [CLI, '--jest-bin', fake, '--log-file', logFile],
      { cwd: REPO_ROOT, encoding: 'utf8' },
    );
    expect(res.status).toBe(0);
  }, 60_000);

  it('完整 stdout/stderr 不截断落盘（stdout + stderr 都在日志里）', () => {
    const fake = writeFakeJest('fake-log.mjs', 1, FIXTURE_LOG);
    const logFile = path.join(tmpDir, 'full.log');
    spawnSync(
      process.execPath,
      [CLI, '--jest-bin', fake, '--log-file', logFile],
      { cwd: REPO_ROOT, encoding: 'utf8' },
    );
    const text = fs.readFileSync(logFile, 'utf8');
    expect(text).toContain('PASS src/app/__tests__/ok.test.ts');
    expect(text).toContain('fake jest stderr line');
    expect(text).toContain('probe group › probe group flaky');
    // 摘要行也在（完整输出，不是 tail 几行）。
    expect(text).toContain('Ran all test suites.');
  }, 60_000);

  it('摘要打 stdout：含 FAIL 套件名 + 用例名 + 汇总行', () => {
    const fake = writeFakeJest('fake-summary.mjs', 1, FIXTURE_LOG);
    const logFile = path.join(tmpDir, 'summary.log');
    const res = spawnSync(
      process.execPath,
      [CLI, '--jest-bin', fake, '--log-file', logFile],
      { cwd: REPO_ROOT, encoding: 'utf8' },
    );
    expect(res.stdout).toContain('=== jest 全量跑摘要 ===');
    expect(res.stdout).toContain('src/stratix-core/__tests__/flaky.test.ts');
    expect(res.stdout).toContain('probe group › probe group flaky');
    expect(res.stdout).toContain('Test Suites: 1 failed, 551 passed, 552 total');
    expect(res.stdout).toContain('Tests:       1 failed, 14722 passed, 19 skipped, 14742 total');
  }, 60_000);

  it('--json 落解析结果（供报告/聚合用）', () => {
    const fake = writeFakeJest('fake-json.mjs', 1, FIXTURE_LOG);
    const logFile = path.join(tmpDir, 'json.log');
    const jsonPath = path.join(tmpDir, 'summary.json');
    spawnSync(
      process.execPath,
      [CLI, '--jest-bin', fake, '--log-file', logFile, '--json', jsonPath],
      { cwd: REPO_ROOT, encoding: 'utf8' },
    );
    const parsed = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
    expect(parsed.exitCode).toBe(1);
    expect(parsed.summary.failedSuites).toHaveLength(2);
    expect(parsed.summary.failedTests[0].name).toContain('probe group');
  }, 60_000);

  it('默认追加 3 条结构性 ignorePatterns；--no-default-ignores 时一条都不追加', () => {
    const fake = writeFakeJest('fake-args.mjs', 0, 'Tests: 1 passed, 1 total\n');
    const logFile = path.join(tmpDir, 'args.log');
    const withDefaults = spawnSync(
      process.execPath,
      [CLI, '--jest-bin', fake, '--log-file', logFile],
      { cwd: REPO_ROOT, encoding: 'utf8' },
    );
    // 保留的三条 = 结构性排除（非测试产物 / 非 jest 用例），逐条钉住。
    expect(withDefaults.stderr).toContain('/node_modules/');
    expect(withDefaults.stderr).toContain('/dist/');
    expect(withDefaults.stderr).toContain('/tests/texture-management/');
    // 已清理的两条（曾因红而排除、2026-12-26 实测已全绿）必须**不在**清单里 ——
    // 反向钉：防止它们被当成「结构性排除」又加回来（加回来就又遮住真回归）。
    expect(withDefaults.stderr).not.toContain('sandbox-whitelist');
    expect(withDefaults.stderr).not.toContain('character-edit');
    const without = spawnSync(
      process.execPath,
      [CLI, '--jest-bin', fake, '--log-file', logFile, '--no-default-ignores'],
      { cwd: REPO_ROOT, encoding: 'utf8' },
    );
    expect(without.stderr).not.toContain('/node_modules/');
    expect(without.stderr).not.toContain('/dist/');
    expect(without.stderr).not.toContain('/tests/texture-management/');
    expect(without.stderr).not.toContain('sandbox-whitelist');
    expect(without.stderr).not.toContain('character-edit');
  }, 60_000);

  it('--help 打用法且退出 0', () => {
    const out = execFileSync(process.execPath, [CLI, '--help'], { encoding: 'utf8' });
    expect(out).toContain('jest-full-logged.mjs');
    expect(out).toContain('--no-default-ignores');
  }, 60_000);

  it('默认给 worker 抬堆上限（heap OOM 伪装成「套件被 SIGTERM 杀掉」的解药）', () => {
    const fake = writeEnvEchoJest('fake-env.mjs');
    const logFile = path.join(tmpDir, 'env.log');
    spawnSync(
      process.execPath,
      [CLI, '--jest-bin', fake, '--log-file', logFile],
      { cwd: REPO_ROOT, encoding: 'utf8', env: cleanEnv() },
    );
    const text = fs.readFileSync(logFile, 'utf8');
    expect(text).toContain('--max-old-space-size=4096');
  }, 60_000);

  it('--heap-mb 0 = 不加堆上限', () => {
    const fake = writeEnvEchoJest('fake-env0.mjs');
    const logFile = path.join(tmpDir, 'env0.log');
    spawnSync(
      process.execPath,
      [CLI, '--jest-bin', fake, '--log-file', logFile, '--heap-mb', '0'],
      { cwd: REPO_ROOT, encoding: 'utf8', env: cleanEnv() },
    );
    const text = fs.readFileSync(logFile, 'utf8');
    expect(text).not.toContain('--max-old-space-size');
  }, 60_000);

  it('环境里已有 max-old-space-size 时不重复加（也不覆盖）', () => {
    const fake = writeEnvEchoJest('fake-env1.mjs');
    const logFile = path.join(tmpDir, 'env1.log');
    spawnSync(
      process.execPath,
      [CLI, '--jest-bin', fake, '--log-file', logFile],
      {
        cwd: REPO_ROOT,
        encoding: 'utf8',
        env: { ...cleanEnv(), NODE_OPTIONS: '--max-old-space-size=2048' },
      },
    );
    const text = fs.readFileSync(logFile, 'utf8');
    expect(text).toContain('--max-old-space-size=2048');
    expect(text).not.toContain('4096');
  }, 60_000);
});

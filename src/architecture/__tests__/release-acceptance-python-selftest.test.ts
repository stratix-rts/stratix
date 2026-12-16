/**
 * 文件职责：**发版验收链含 python 自测的守卫套件**（@since task_1797440603134_10 · mission_1797439465255_11）。
 *
 *   事故背景（实证 master 282ac09a）：`python3 -m unittest tests.test_stratix_dispatch`
 *   在 master 上是 4 failures + 6 errors（红），而发版验收链只有 typecheck + jest ——
 *   python 自测从不进验收链，红着也能发版。
 *
 *   本套件钉住三件事：
 *     ① 结构守卫：`scripts/start-gateway-verified.mjs`（发布必走的入口）里有 python 自测步骤，
 *        且该步骤排在 gateway 启动之前 —— 少一步 / 排错位 ⇒ 门禁失效 ⇒ 失败。
 *     ② 入口守卫：`package.json` 有 `verify:python-selftests` 脚本，指向真实存在的脚本。
 *     ③ 行为守卫（用 stub 解释器，不真跑 python）：红 ⇒ 退出码非零 + 报告判红；
 *        绿 ⇒ 退出码 0 + 报告判绿；直跑形态与 `python3 -m unittest` 模块形态都被跑到；
 *        `scripts/__tests__/` 下的套件也被收编。
 *
 *   禁止事项：这里只读、只跑、只报告 —— 不改产品代码，不改既有守卫断言。
 */

import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');
const RUNNER = path.join(REPO_ROOT, 'scripts', 'check-python-selftests.mjs');
const VERIFIED = path.join(REPO_ROOT, 'scripts', 'start-gateway-verified.mjs');

/** 造一个被测树：两个目录各放一个套件文件（内容决定是否算 unittest.TestCase 型）。 */
function makeFixtureTree(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'py-selftest-tree-'));
  fs.mkdirSync(path.join(root, 'scripts', 'tests'), { recursive: true });
  fs.mkdirSync(path.join(root, 'scripts', '__tests__'), { recursive: true });
  fs.writeFileSync(
    path.join(root, 'scripts', 'tests', 'test_unittest_style.py'),
    'import unittest\n\nclass T(unittest.TestCase):\n    def test_ok(self):\n        self.assertTrue(True)\n',
    'utf8'
  );
  fs.writeFileSync(
    path.join(root, 'scripts', 'tests', 'test_custom_runner.py'),
    'def test_one():\n    print("PASS test_one")\n',
    'utf8'
  );
  fs.writeFileSync(
    path.join(root, 'scripts', '__tests__', 'test_scope_precheck.py'),
    'import unittest\n\nclass T(unittest.TestCase):\n    def test_ok(self):\n        self.assertTrue(True)\n',
    'utf8'
  );
  return root;
}

/** 造一个 stub 解释器：把每次调用的参数记进日志，退出码由 stubExit 决定。 */
function makeStubPython(logPath: string, stubExit: number): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'py-selftest-stub-'));
  const stub = path.join(dir, 'fake-python3');
  fs.writeFileSync(
    stub,
    ['#!/bin/sh', `echo "$@" >> "${logPath}"`, `exit ${stubExit}`, ''].join('\n'),
    'utf8'
  );
  fs.chmodSync(stub, 0o755);
  return stub;
}

interface RunResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

function runRunner(args: string[]): RunResult {
  const result = spawnSync(process.execPath, [RUNNER, ...args], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' },
  });
  return {
    status: result.status,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
  };
}

describe('发版验收链 · python 自测', () => {
  const trees: string[] = [];
  const stubDirs: string[] = [];

  afterAll(() => {
    for (const dir of trees) fs.rmSync(dir, { recursive: true, force: true });
    for (const dir of stubDirs) fs.rmSync(dir, { recursive: true, force: true });
  });

  it('① 发布入口 start-gateway-verified.mjs 有 python 自测步骤，且排在 gateway 启动之前', () => {
    const source = fs.readFileSync(VERIFIED, 'utf8');
    // 顺序钉死看**代码位置**（runStep 调用 vs spawn 调用），不靠注释里的先后。
    const gateIndex = source.indexOf("'③ python 自测'");
    const spawnIndex = source.indexOf('const child = spawn(');
    expect(gateIndex).toBeGreaterThan(-1);
    expect(spawnIndex).toBeGreaterThan(-1);
    expect(gateIndex).toBeLessThan(spawnIndex);
    // 步骤真的调的是门禁脚本本身。
    expect(source).toContain('check-python-selftests.mjs');
    // 失败文案必须说明「红 ⇒ 不发版」，别只写「起服务失败」。
    expect(source).toContain('python 自测红，不得起服务，不得发版');
  });

  it('② package.json 有 verify:python-selftests 入口，指向真实存在的脚本', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8')) as {
      scripts: Record<string, string>;
    };
    expect(pkg.scripts['verify:python-selftests']).toBeTruthy();
    expect(pkg.scripts['verify:python-selftests']).toContain('scripts/check-python-selftests.mjs');
    expect(fs.existsSync(RUNNER)).toBe(true);
  });

  it('③ 红自测 ⇒ 退出码非零 + 报告判红（stub 解释器）', () => {
    const tree = makeFixtureTree();
    trees.push(tree);
    const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'py-selftest-report-'));
    stubDirs.push(outDir);
    const log = path.join(outDir, 'calls.log');
    const stub = makeStubPython(log, 1);
    const result = runRunner([
      '--repo', tree,
      '--python', stub,
      '--out', path.join(outDir, 'report.md'),
      '--json', path.join(outDir, 'report.json'),
    ]);
    expect(result.status).not.toBe(0);
    const report = fs.readFileSync(path.join(outDir, 'report.md'), 'utf8');
    expect(report).toContain('判定：**红**');
    expect(result.stderr).toContain('不得发版');
  });

  it('④ 绿自测 ⇒ 退出码 0 + 报告判绿（stub 解释器）', () => {
    const tree = makeFixtureTree();
    trees.push(tree);
    const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'py-selftest-report-'));
    stubDirs.push(outDir);
    const log = path.join(outDir, 'calls.log');
    const stub = makeStubPython(log, 0);
    const result = runRunner([
      '--repo', tree,
      '--python', stub,
      '--out', path.join(outDir, 'report.md'),
      '--json', path.join(outDir, 'report.json'),
    ]);
    expect(result.status).toBe(0);
    const report = fs.readFileSync(path.join(outDir, 'report.md'), 'utf8');
    expect(report).toContain('判定：**绿**');
  });

  it('⑤ 两种形态都跑：直跑 + `python3 -m unittest` 模块形态，且收编 scripts/__tests__/', () => {
    const tree = makeFixtureTree();
    trees.push(tree);
    const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'py-selftest-report-'));
    stubDirs.push(outDir);
    const log = path.join(outDir, 'calls.log');
    const stub = makeStubPython(log, 0);
    const result = runRunner([
      '--repo', tree,
      '--python', stub,
      '--out', path.join(outDir, 'report.md'),
      '--json', path.join(outDir, 'report.json'),
    ]);
    expect(result.status).toBe(0);
    const calls = fs.readFileSync(log, 'utf8');
    // 直跑形态
    expect(calls).toContain('scripts/tests/test_unittest_style.py');
    expect(calls).toContain('scripts/__tests__/test_scope_precheck.py');
    // 模块形态
    expect(calls).toContain('-m unittest scripts.tests.test_unittest_style');
    expect(calls).toContain('-m unittest scripts.__tests__.test_scope_precheck');
    // 自写 runner 的套件（非 unittest.TestCase）不跑模块形态，但要在报告里可见
    const report = fs.readFileSync(path.join(outDir, 'report.md'), 'utf8');
    expect(report).toContain('不适用');
    expect(calls).not.toContain('-m unittest scripts.tests.test_custom_runner');
  });
});

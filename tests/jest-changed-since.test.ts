/**
 * 合并前快门（scripts/jest-changed-since.mjs + scripts/lib/jest-changed-since-args.ts）用例。
 *
 * 背景（SPEC mission_1797665376201_11「测试/类型检查增量基建」第 2 项）：
 *       快门是「提前拦截层」，全量 jest 仍是合并终门 ⇒ 快门自身的契约必须钉死：
 *         ① 参数形状 —— --base 走 --changedSince、--files 走 --findRelatedTests、
 *            默认带 3 条 ignorePatterns 与 --passWithNoTests；
 *         ② 退出码原样透传 jest（红=1 ⇒ 打回，绿=0 ⇒ 放行）；
 *         ③ 日志不截断落盘 + 摘要能指出「红了哪个套件、哪条用例」。
 *
 * 口径与 tests/jest-full-logged.test.ts 一致：
 *       纯函数直测（不烧 CPU）+ 端到端测 CLI（用假 jest 入口，不跑真 jest）。
 */

import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  DEFAULT_BASE,
  DEFAULT_IGNORE_PATTERNS,
  FALLBACK_JEST_HEAP_MB,
  buildJestArgs,
  parseArgs,
  usage,
} from '../scripts/lib/jest-changed-since-args';
import {
  DEFAULT_JEST_HEAP_MB,
  buildChildEnv,
} from '../scripts/lib/jest-child-env';

const REPO_ROOT = path.resolve(__dirname, '..');
const CLI = path.join(REPO_ROOT, 'scripts', 'jest-changed-since.mjs');

/**
 * 取 stderr 里的「jest 参数」那一行（@since task_1797692444591_47）。
 *
 * why 断言只钉这一行（而不是整段 stderr）：
 *   本条的语义 = 「默认 ignorePatterns 是那 3 条**结构性排除**；
 *   `--no-default-ignores` 时一条都不带」⇒ 被验对象是**传给 jest 的参数**。
 *   整段 stderr 里还有别的行（基线 / **改动文件清单** / roots / 堆上限 / 日志路径）——
 *   只要有任务改了**路径里含 `sandbox-whitelist` 的文件**（例如
 *   `src/app/__tests__/sandbox-whitelist.test.ts` 本身），
 *   「改动文件清单」那一行就会出现这个子串 ⇒ 整串断言**假红**
 *   （红在与 ignorePatterns 无关的地方）。⇒ 只认参数行。
 */
function jestArgsLine(stderr: string): string {
  return (
    stderr
      .split('\n')
      .find((line) => line.includes('[jest-changed-since] jest 参数：')) ?? ''
  );
}

/**
 * 夹具：真 jest 29 输出形状（含 ANSI 色码、含一个失败套件 + 一条失败用例）。
 * 形状照抄真跑输出（色码 / 缩进 / 分隔符都保留）⇒ 解析层拿到的是同一类文本。
 */
const FIXTURE_LOG = [
  'PASS src/app/__tests__/ok.test.ts',
  'FAIL tests/quick-gate-demo.test.ts',
  '  quick gate demo',
  '    ✕ quick gate demo red (3 ms)',
  '',
  '  ● quick gate demo › quick gate demo red',
  '',
  '    expect(received).toBe(expected) // Object.is equality',
  '',
  '    Expected: 1',
  '    Received: 2',
  '',
  'Test Suites: 1 failed, 3 passed, 4 total',
  'Tests:       1 failed, 12 passed, 13 total',
  'Time:        4.203 s',
].join('\n');

const GREEN_LOG = [
  'PASS tests/jest-changed-since.test.ts',
  'Test Suites: 1 passed, 1 total',
  'Tests:       8 passed, 8 total',
  'Time:        1.203 s',
].join('\n');

describe('快门参数契约（scripts/lib/jest-changed-since-args.ts）', () => {
  it('默认走 --changedSince <基线>，并带上 --passWithNoTests 与 3 条 ignorePatterns', () => {
    const args = buildJestArgs();
    expect(args[0]).toBe('--changedSince');
    expect(args[1]).toBe(DEFAULT_BASE);
    expect(DEFAULT_BASE).toBe('origin/master');
    expect(args).toContain('--passWithNoTests');
    expect(args).toContain('--testPathIgnorePatterns');
    for (const pattern of DEFAULT_IGNORE_PATTERNS) {
      expect(args).toContain(pattern);
    }
    // 清单的**内容**本身也要钉死（语义更新后的新事实）：
    //   保留的三条 = 结构性排除（非测试产物 / 非 jest 用例）；
    //   已清理的两条（曾因红而排除、2026-12-26 实测已全绿）**不得**回到清单里
    //   —— 回来就等于又遮住真回归（假阴性）。
    expect(DEFAULT_IGNORE_PATTERNS).toEqual([
      '/node_modules/',
      '/dist/',
      '/tests/texture-management/',
    ]);
    expect(DEFAULT_IGNORE_PATTERNS).not.toContain('sandbox-whitelist');
    expect(DEFAULT_IGNORE_PATTERNS).not.toContain('character-edit');
    // 基线之后紧跟的那条必须是 --passWithNoTests（顺序也是契约的一部分）。
    expect(args.indexOf('--passWithNoTests')).toBeGreaterThan(args.indexOf('--changedSince'));
  });

  it('--base 换基线时参数跟着换', () => {
    const args = buildJestArgs({ base: 'main' });
    expect(args).toContain('--changedSince');
    expect(args[args.indexOf('--changedSince') + 1]).toBe('main');
  });

  it('给了 --files 就走 --findRelatedTests（位置参数形式），不再给 --changedSince', () => {
    const args = buildJestArgs({ files: ['src/a.ts', 'src/b.ts'] });
    expect(args[0]).toBe('--findRelatedTests');
    expect(args.slice(1, 3)).toEqual(['src/a.ts', 'src/b.ts']);
    expect(args).not.toContain('--changedSince');
  });

  it('--no-default-ignores 时不追加 ignorePatterns；--passWithNoTests=false 时不加那条', () => {
    const args = buildJestArgs({ defaultIgnores: false, passWithNoTests: false });
    expect(args).not.toContain('--testPathIgnorePatterns');
    expect(args).not.toContain('--passWithNoTests');
    expect(args).toEqual(['--changedSince', DEFAULT_BASE]);
  });

  it('其余参数原样转交 jest（-- 之后的透传）', () => {
    const args = buildJestArgs({ jestArgs: ['--runInBand', '-t', '名字'] });
    expect(args.slice(-3)).toEqual(['--runInBand', '-t', '名字']);
  });

  it('parseArgs：认选项、认 --files 多值、认 -- 之后的透传', () => {
    const opts = parseArgs([
      '--base',
      'main',
      '--files',
      'a.ts',
      'b.ts',
      '--stream',
      '--dry-run',
      '--json',
      '/tmp/x.json',
      '--',
      '--runInBand',
    ]);
    expect(opts.base).toBe('main');
    expect(opts.files).toEqual(['a.ts', 'b.ts']);
    expect(opts.stream).toBe(true);
    expect(opts.dryRun).toBe(true);
    expect(opts.jsonPath).toBe('/tmp/x.json');
    expect(opts.jestArgs).toEqual(['--runInBand']);
    expect(opts.defaultIgnores).toBe(true);
  });

  it('--files 后面紧跟别的选项时，路径列表在选项处停下', () => {
    const opts = parseArgs(['--files', 'a.ts', '--base', 'main']);
    expect(opts.files).toEqual(['a.ts']);
    expect(opts.base).toBe('main');
  });

  it('用法文本里点名 --base 与 --files', () => {
    expect(usage()).toContain('--base');
    expect(usage()).toContain('--files');
    expect(usage()).toContain('jest-changed-since.mjs');
  });
});

describe('jest 子进程堆上限策略（scripts/lib/jest-child-env.ts）', () => {
  it('默认堆上限 4096MB，且快门的兜底常量与它一致（两条链不许漂移）', () => {
    expect(DEFAULT_JEST_HEAP_MB).toBe(4096);
    expect(FALLBACK_JEST_HEAP_MB).toBe(DEFAULT_JEST_HEAP_MB);
  });

  it('不给上限时环境原样返回', () => {
    const env = buildChildEnv({ PATH: '/usr/bin' }, 0);
    expect(env.NODE_OPTIONS).toBeUndefined();
    expect(env.PATH).toBe('/usr/bin');
  });

  it('给了上限就把 --max-old-space-size 挂到 NODE_OPTIONS 上', () => {
    const env = buildChildEnv({ PATH: '/usr/bin' }, 4096);
    expect(env.NODE_OPTIONS).toContain('--max-old-space-size=4096');
  });

  it('已带 max-old-space-size 时不重复加（尊重调用方）', () => {
    const env = buildChildEnv(
      { NODE_OPTIONS: '--max-old-space-size=2048' },
      4096,
    );
    expect(env.NODE_OPTIONS).toBe('--max-old-space-size=2048');
    expect(env.NODE_OPTIONS?.match(/max-old-space-size/g) ?? []).toHaveLength(1);
  });

  it('不改动入参（原环境对象保持不变）', () => {
    const base: NodeJS.ProcessEnv = { PATH: '/usr/bin' };
    buildChildEnv(base, 4096);
    expect(base.NODE_OPTIONS).toBeUndefined();
  });

  it('parseArgs：--heap-mb 覆盖默认；不给时用调用方注入的默认', () => {
    expect(parseArgs([], { heapMb: DEFAULT_JEST_HEAP_MB }).heapMb).toBe(
      DEFAULT_JEST_HEAP_MB,
    );
    expect(parseArgs(['--heap-mb', '0']).heapMb).toBe(0);
    expect(parseArgs(['--heap-mb', '8192']).heapMb).toBe(8192);
    // 调用方没注入 ⇒ 走兜底常量（而不是 undefined ⇒ 「不给上限」）
    expect(parseArgs([]).heapMb).toBe(FALLBACK_JEST_HEAP_MB);
  });
});

describe('快门 CLI（scripts/jest-changed-since.mjs）', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jest-changed-since-test-'));

  afterAll(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  /** 假 jest 入口：吐一份真形状的日志并按约定退出（不跑真 jest，省 CPU）。 */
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

  it('退出码原样透传 jest（红=1 ⇒ 打回）', () => {
    const fake = writeFakeJest('fake-red.mjs', 1, FIXTURE_LOG);
    const res = spawnSync(
      process.execPath,
      [CLI, '--jest-bin', fake, '--log-file', path.join(tmpDir, 'red.log')],
      { cwd: REPO_ROOT, encoding: 'utf8' },
    );
    expect(res.status).toBe(1);
  }, 60_000);

  it('退出码原样透传 jest（绿=0 ⇒ 放行）', () => {
    const fake = writeFakeJest('fake-green.mjs', 0, GREEN_LOG);
    const res = spawnSync(
      process.execPath,
      [CLI, '--jest-bin', fake, '--log-file', path.join(tmpDir, 'green.log')],
      { cwd: REPO_ROOT, encoding: 'utf8' },
    );
    expect(res.status).toBe(0);
  }, 60_000);

  it('完整 stdout/stderr 不截断落盘', () => {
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
    expect(text).toContain('quick gate demo red');
    expect(text).toContain('Test Suites: 1 failed, 3 passed, 4 total');
  }, 60_000);

  it('摘要打 stdout：指出红了哪个套件、哪条用例、汇总行多少', () => {
    const fake = writeFakeJest('fake-summary.mjs', 1, FIXTURE_LOG);
    const res = spawnSync(
      process.execPath,
      [CLI, '--jest-bin', fake, '--log-file', path.join(tmpDir, 'summary.log')],
      { cwd: REPO_ROOT, encoding: 'utf8' },
    );
    expect(res.stdout).toContain('=== jest 增量快门摘要 ===');
    expect(res.stdout).toContain('tests/quick-gate-demo.test.ts');
    expect(res.stdout).toContain('quick gate demo › quick gate demo red');
    expect(res.stdout).toContain('Test Suites: 1 failed, 3 passed, 4 total');
    expect(res.stdout).toContain('Tests:       1 failed, 12 passed, 13 total');
  }, 60_000);

  it('--json 落解析结果（供报告/聚合用）', () => {
    const fake = writeFakeJest('fake-json.mjs', 1, FIXTURE_LOG);
    const jsonPath = path.join(tmpDir, 'summary.json');
    spawnSync(
      process.execPath,
      [
        CLI,
        '--jest-bin',
        fake,
        '--log-file',
        path.join(tmpDir, 'json.log'),
        '--json',
        jsonPath,
      ],
      { cwd: REPO_ROOT, encoding: 'utf8' },
    );
    const parsed = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
    expect(parsed.exitCode).toBe(1);
    expect(parsed.base).toBe(DEFAULT_BASE);
    expect(parsed.summary.failedSuites).toHaveLength(1);
    expect(parsed.summary.failedTests[0].name).toContain('quick gate demo');
  }, 60_000);

  it('默认带 3 条结构性 ignorePatterns 与 --changedSince；--no-default-ignores 时一条都不带', () => {
    const fake = writeFakeJest('fake-args.mjs', 0, GREEN_LOG);
    const withDefaults = spawnSync(
      process.execPath,
      [CLI, '--jest-bin', fake, '--log-file', path.join(tmpDir, 'args.log')],
      { cwd: REPO_ROOT, encoding: 'utf8' },
    );
    expect(withDefaults.stderr).toContain('--changedSince');
    expect(withDefaults.stderr).toContain('--passWithNoTests');
    // 保留的三条（结构性排除）逐条钉住。
    expect(jestArgsLine(withDefaults.stderr)).toContain('/node_modules/');
    expect(jestArgsLine(withDefaults.stderr)).toContain('/dist/');
    expect(jestArgsLine(withDefaults.stderr)).toContain('/tests/texture-management/');
    // 已清理的两条必须在**参数行**里缺席（反向钉）。
    expect(jestArgsLine(withDefaults.stderr)).not.toContain('sandbox-whitelist');
    expect(jestArgsLine(withDefaults.stderr)).not.toContain('character-edit');

    const without = spawnSync(
      process.execPath,
      [
        CLI,
        '--jest-bin',
        fake,
        '--log-file',
        path.join(tmpDir, 'args2.log'),
        '--no-default-ignores',
      ],
      { cwd: REPO_ROOT, encoding: 'utf8' },
    );
    expect(jestArgsLine(without.stderr)).not.toContain('/node_modules/');
    expect(jestArgsLine(without.stderr)).not.toContain('/dist/');
    expect(jestArgsLine(without.stderr)).not.toContain('/tests/texture-management/');
    expect(jestArgsLine(without.stderr)).not.toContain('sandbox-whitelist');
    expect(jestArgsLine(without.stderr)).not.toContain('character-edit');
  }, 60_000);

  it('--files 模式改走 --findRelatedTests', () => {
    const fake = writeFakeJest('fake-files.mjs', 0, GREEN_LOG);
    const res = spawnSync(
      process.execPath,
      [
        CLI,
        '--jest-bin',
        fake,
        '--files',
        'src/a.ts',
        'src/b.ts',
        '--log-file',
        path.join(tmpDir, 'files.log'),
      ],
      { cwd: REPO_ROOT, encoding: 'utf8' },
    );
    expect(res.stderr).toContain('--findRelatedTests src/a.ts src/b.ts');
    expect(res.stderr).not.toContain('--changedSince');
  }, 60_000);

  it('--help 打用法且退出 0', () => {
    const out = execFileSync(process.execPath, [CLI, '--help'], { encoding: 'utf8' });
    expect(out).toContain('jest-changed-since.mjs');
    expect(out).toContain('--base');
    expect(out).toContain('--files');
  }, 60_000);

  it('基线 ref 不存在时脚本自己报错退出 2（不放 jest 出去跑）', () => {
    const fake = writeFakeJest('fake-noref.mjs', 0, GREEN_LOG);
    const res = spawnSync(
      process.execPath,
      [
        CLI,
        '--jest-bin',
        fake,
        '--base',
        'refs/heads/definitely-not-a-real-ref-xyz',
        '--log-file',
        path.join(tmpDir, 'noref.log'),
      ],
      { cwd: REPO_ROOT, encoding: 'utf8' },
    );
    expect(res.status).toBe(2);
    expect(res.stderr).toContain('基线 ref 不存在');
  }, 60_000);

  it('--dry-run 只打印参数不跑 jest', () => {
    const fake = writeFakeJest('fake-dry.mjs', 1, FIXTURE_LOG);
    const res = spawnSync(
      process.execPath,
      [CLI, '--jest-bin', fake, '--dry-run', '--log-file', path.join(tmpDir, 'dry.log')],
      { cwd: REPO_ROOT, encoding: 'utf8' },
    );
    expect(res.status).toBe(0);
    expect(res.stderr).toContain('jest 参数：');
    expect(fs.existsSync(path.join(tmpDir, 'dry.log'))).toBe(false);
  }, 60_000);
});

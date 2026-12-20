/**
 * 文件职责：build-face 剪枝**收敛性**回归测试（R2 · mission_1797726637901_8）。
 *
 * 钉的是三件事：
 *   1. **收敛**：最小场景「A 面 require B 面、B 无外部引用」⇒ 单次 pruneToFixpoint() 后
 *      两个模块（.js + .d.ts）**都被剪掉**；
 *   2. **为什么必须迭代**：同一夹具单跑一趟（planPrunePass）时 B **仍在**
 *      ⇒ 钉住「单趟剪枝会漏（面→面边保活）」这个 R1 缺陷，防止有人把迭代改回单趟；
 *   3. **上限保护**：趟数上限用尽仍有删除 ⇒ converged=false + 明确报错文案
 *      （不许静默吞）；同一夹具给足趟数则收敛。
 *
 * why 走子进程而不 import：`scripts/repo-split/*.mjs` 是 ESM，而 jest 的
 * moduleFileExtensions 不含 mjs、ts-jest 的 transform 也不吃 .mjs
 * （与 tests/contract/cli-face.test.ts、tests/sac-doctor.test.ts 同口径）
 * ⇒ 经 `node --input-type=module -e` 注入调真实模块（face-prune.mjs import 时零副作用）。
 *
 * why 用夹具而不是真 dist：真 dist 的形状随仓内源码漂移 ⇒ 夹具把「剪枝语义」钉死，
 * 漂移面由 `backend-face.mjs --check/--verify` 那条线兜住。
 */

import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import * as path from 'node:path';

const ROOT = path.resolve(__dirname, '..', '..');
const MODULE_PATH = path.join(ROOT, 'scripts', 'repo-split', 'face-prune.mjs');
const SCRIPT_PATH = path.join(ROOT, 'scripts', 'repo-split', 'backend-face.mjs');
const NODE = process.execPath;

/** 子进程注入脚本：造夹具 → 跑真实模块 → 吐 JSON（一次调用跑完一个场景）。 */
const RUNNER = `
import { mkdtempSync, mkdirSync, writeFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const payload = JSON.parse(process.argv[1]);
const mod = await import(pathToFileURL(payload.modulePath).href);

const root = mkdtempSync(path.join(tmpdir(), 'face-prune-fixture-'));
try {
  for (const [rel, content] of Object.entries(payload.files)) {
    const abs = path.join(root, rel);
    mkdirSync(path.dirname(abs), { recursive: true });
    writeFileSync(abs, content);
  }
  const walk = (dir) => {
    const acc = [];
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) acc.push(...walk(abs));
      else acc.push(path.relative(root, abs).split(path.sep).join('/'));
    }
    return acc.sort();
  };
  const isCandidate = (rel) => payload.facePrefixes.some((p) => rel.startsWith(p));

  // 单趟计划（对照组）：跑迭代**之前**算，钉住「单趟会漏」。
  const initialFiles = walk(root);
  const single = mod.planPrunePass({
    files: initialFiles,
    required: mod.computeRequiredSet(root, initialFiles),
    isCandidate,
  });

  const result = mod.pruneToFixpoint({
    rootDir: root,
    listFiles: () => walk(root),
    isCandidate,
    maxPasses: payload.maxPasses,
  });

  process.stdout.write(JSON.stringify({
    converged: result.converged,
    passes: result.passes,
    totalRemoved: result.totalRemoved,
    kept: result.kept,
    remaining: walk(root),
    singlePassRemove: single.remove,
    singlePassKeep: single.keep,
    nonConvergence: result.converged ? null : mod.describeNonConvergence(result),
  }));
} finally {
  rmSync(root, { recursive: true, force: true });
}
`;

interface FixtureFile {
  [relPath: string]: string;
}

interface RunResult {
  converged: boolean;
  passes: Array<{ pass: number; removed: string[] }>;
  totalRemoved: number;
  kept: string[];
  remaining: string[];
  singlePassRemove: string[];
  singlePassKeep: string[];
  nonConvergence: string | null;
}

function runFixture(files: FixtureFile, facePrefixes: string[], maxPasses = 64): RunResult {
  const payload = JSON.stringify({ modulePath: MODULE_PATH, files, facePrefixes, maxPasses });
  const result = spawnSync(NODE, ['--input-type=module', '-e', RUNNER, payload], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 60_000,
  });
  if (result.status !== 0) {
    throw new Error(`夹具子进程失败 rc=${result.status}：${result.stderr}`);
  }
  return JSON.parse(result.stdout) as RunResult;
}

/** 最小场景夹具：A 面 require B 面；B 无外部引用；服务端入口不碰面产物。 */
const MINIMAL_FIXTURE: FixtureFile = {
  'face/a.js': "require('./b');\nexports.a = 1;\n",
  'face/a.d.ts': 'export declare const a: number;\n',
  'face/b.js': 'exports.b = 2;\n',
  'face/b.d.ts': 'export declare const b: number;\n',
  'server/entry.js': "exports.entry = 1;\n",
};

/** 链式夹具：m1 → m2 → m3（m3 无依赖）⇒ 需要 3 趟才收敛。 */
function chainFixture(length: number): FixtureFile {
  const files: FixtureFile = { 'server/entry.js': 'exports.entry = 1;\n' };
  for (let i = 1; i <= length; i += 1) {
    const body = i < length ? "require('./m" + (i + 1) + "');\n" : '';
    files['face/m' + i + '.js'] = body + 'exports.m' + i + ' = ' + i + ';\n';
    files['face/m' + i + '.d.ts'] = 'export declare const m' + i + ': number;\n';
  }
  return files;
}

describe('build-face 剪枝收敛性（R2）', () => {
  it('最小场景：单次 pruneToFixpoint() 后 A、B 两个模块都被剪掉', () => {
    const result = runFixture(MINIMAL_FIXTURE, ['face/']);

    expect(result.converged).toBe(true);
    expect(result.remaining).toEqual(['server/entry.js']);
    expect(result.totalRemoved).toBe(4);
    expect(result.passes.map((p) => p.removed.length)).toEqual([2, 2, 0]);
    expect(result.passes[0].removed.sort()).toEqual(['face/a.d.ts', 'face/a.js']);
    expect(result.passes[1].removed.sort()).toEqual(['face/b.d.ts', 'face/b.js']);
    // 收敛后不应再有面产物残留（kept 为空）
    expect(result.kept).toEqual([]);
  });

  it('对照组：同一夹具单跑一趟时 B 仍在 ⇒ 迭代不可省（R1 缺陷被钉住）', () => {
    const result = runFixture(MINIMAL_FIXTURE, ['face/']);

    expect(result.singlePassRemove.sort()).toEqual(['face/a.d.ts', 'face/a.js']);
    // 单趟留下了 B（A 面 require B 面 ⇒ 面→面边把 B 保活）⇒ 必须再跑一趟
    expect(result.singlePassKeep.sort()).toEqual(['face/b.d.ts', 'face/b.js']);
  });

  it('上限保护：趟数用尽仍有删除 ⇒ converged=false + 明确报错文案', () => {
    // 链长 3 ⇒ 需要 3 趟收敛；上限给 2 ⇒ 到上限仍有删除 ⇒ 必须报「未收敛」
    const capped = runFixture(chainFixture(3), ['face/'], 2);

    expect(capped.converged).toBe(false);
    expect(capped.passes).toHaveLength(2);
    expect(capped.passes[1].removed.length).toBeGreaterThan(0);
    expect(capped.nonConvergence).toContain('未在 2 趟内收敛');
    expect(capped.nonConvergence).toContain('报错退出');

    // 同一夹具给足趟数 ⇒ 收敛（证明上限是唯一的失败原因）
    const enough = runFixture(chainFixture(3), ['face/'], 8);
    expect(enough.converged).toBe(true);
    expect(enough.remaining).toEqual(['server/entry.js']);
  });

  it('运行期必需的面产物不被剪：服务端入口 require 的面模块及其依赖全留', () => {
    const files: FixtureFile = {
      'server/entry.js': "require('../face/a');\n",
      'face/a.js': "require('./b');\n",
      'face/a.d.ts': 'export declare const a: number;\n',
      'face/b.js': 'exports.b = 2;\n',
      'face/b.d.ts': 'export declare const b: number;\n',
    };
    const result = runFixture(files, ['face/']);

    expect(result.converged).toBe(true);
    expect(result.remaining.sort()).toEqual([
      'face/a.d.ts',
      'face/a.js',
      'face/b.d.ts',
      'face/b.js',
      'server/entry.js',
    ]);
    expect(result.totalRemoved).toBe(0);
  });

  it('脚本接线：backend-face.mjs 用迭代剪枝 + 上限 + 未收敛即报错退出', () => {
    const source = readFileSync(SCRIPT_PATH, 'utf8');

    expect(source).toContain('pruneToFixpoint');
    expect(source).toContain('DEFAULT_MAX_PRUNE_PASSES');
    // 未收敛 ⇒ 报错退出（不许静默吞）
    expect(source).toMatch(/if \(!result\.converged\)[\s\S]{0,200}process\.exit\(1\)/);
    expect(source).toContain('describeNonConvergence');
  });
});

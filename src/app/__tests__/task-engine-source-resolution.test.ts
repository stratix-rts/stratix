/**
 * task_1797792191637_7：工作区类型面钉死（修法 B）+ 引擎 dist 滞后只读告警（A 腿）。
 *
 * 背景：事故单 task_1797766150949_56 的 TS2322/TS2305 假红，根因是部署检出发版滞后 ——
 * 工作区 node_modules 软链穿透到共享/部署检出的**旧 dist**，类型门禁吃到了旧类型面。
 * 根治（修法 B）：根 tsconfig.json paths 把 `@stratix-rts/task-engine` 钉死到本工区
 * packages/task-engine/src/index.ts —— 类型面永远吃本工区源码。
 * 只读告警（A 腿）：prepare 时对比工区 src 实算指纹与 dist/build-manifest.json 指纹，
 * 滞后/无法核实 ⇒ 登记处/租约带告知；不改链、不阻断 prepare。
 */

import { execFileSync, spawn } from 'child_process';
import { existsSync, readFileSync } from 'fs';
import { mkdir, mkdtemp, readFile, rm, utimes, writeFile } from 'fs/promises';
import os from 'os';
import path from 'path';

import { createNodeTaskArtifactRescue } from '../services/task-artifact-rescue-node';
import {
  compareTaskEngineDistStaleness,
  compareTaskEngineDistToWorkspaceSource,
  computeTaskEngineSourceFingerprint,
  settleTaskEngineDistStaleness,
  TASK_ENGINE_MANIFEST_ALGORITHM,
  TASK_ENGINE_MANIFEST_FILENAME,
  type TaskEngineStaleness,
} from '../services/task-engine-source-fingerprint-node';
import {
  createNodeTaskWorkspaceLifecycle,
  readTaskWorkspaceRegistry,
  WORKTREE_NODE_MODULES_SYMLINK_NOTICE,
  WORKTREE_TASK_ENGINE_STALENESS_NOTICE,
  WORKTREE_TASK_ENGINE_STALENESS_UNVERIFIED_NOTICE,
} from '../services/task-workspace-lifecycle-node';
import { resolveLoadBudget } from './helpers/load-budget';

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');
const WRITER = path.join(REPO_ROOT, 'packages', 'task-engine', 'scripts', 'write-dist-manifest.mjs');
/** 本工区真实构建过的引擎 dist 指纹（构建期由 write-dist-manifest.mjs 写入）。 */
/**
 * 本仓真实 dist 的锚点：**动态实算**而非硬编码——dist 清单是构建产物，
 * 任何 packages/task-engine 源码变更都会让硬编码过期（task_1797792082052_2 合并即实证）。
 * 交叉核实的本意不变：构建期写入器（真实 npm run build 产物）写的指纹
 * 必须等于应用侧 computeTaskEngineSourceFingerprint 对同一份 src 的复算值。
 */
const REAL_DIST_FINGERPRINT = computeTaskEngineSourceFingerprint(
  path.join(REPO_ROOT, 'packages', 'task-engine', 'src'),
);

/**
 * 本工区真实 dist 的**等落定**预算（@since task_1797854254594_12）。
 *
 * why 需要这一层（2026-12-21 负载伪红实测复现）：
 *   服务层 settleTaskEngineDistStaleness 对「清单不可读」只给 1s 宽限
 *   （staleGraceMs 默认值，src/app/services/task-engine-source-fingerprint-node.ts:403）
 *   ⇒ 另一个进程正在重建 dist（构建清单被整份重写）且写入者被抢占时，
 *   撕裂窗口一超宽限期就交还「不可读」结论 ⇒ 门禁假红。
 *   实测复现（探针：清单截断 3s / 写回 200ms，模拟写入进程被抢占）：
 *     ✕ 跨实现一致性：本工区真实构建的 dist 清单指纹可被本实现复算核实
 *       Expected: "fresh" / Received: "dist-manifest-unreadable"
 *   ⇒ 本层把「不可读 / 重建中」当**未落定的中间态**继续等（预算随负载伸缩），
 *     而「滞后」(stale) 仍**立即交还**（棘轮不放宽 ⇒ 真滞后照样判红）。
 */
const REAL_DIST_SETTLE_BASE_MS = 60_000;
const REAL_DIST_SETTLE_MAX_FACTOR = 3;
/** 两次落定探测之间的间隔（毫秒）。 */
const REAL_DIST_SETTLE_POLL_MS = 250;
/** 用例自身的 jest 超时：必须大于最坏预算（60s × 3）+ 余量。 */
const REAL_DIST_SETTLE_TEST_TIMEOUT_MS = 240_000;
/** 读构建清单的基准预算（毫秒）—— 撕裂窗口的默认容忍度（@since task_1797854254594_12）。 */
const MANIFEST_READ_BUDGET_BASE_MS = 1_000;

const temps: string[] = [];
async function tempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  temps.push(dir);
  return dir;
}

afterAll(async () => {
  await Promise.all(temps.map((dir) => rm(dir, { recursive: true, force: true })));
});

// ---------------------------------------------------------------------------
// ① 修法 B 回归：根 tsconfig.json（严格 JSON，禁注释）把引擎钉死到本工区源码
// ---------------------------------------------------------------------------

describe('根 tsconfig paths 钉死 @stratix-rts/task-engine 到本工区源码（修法 B）', () => {
  it('tsconfig.json 仍是纯 JSON（production-build-sourcemap-guard 用严格 JSON.parse 读它）', () => {
    expect(() => JSON.parse(readFileSync(path.join(REPO_ROOT, 'tsconfig.json'), 'utf8'))).not.toThrow();
  });

  it('paths[@stratix-rts/task-engine] 精确指向 packages/task-engine/src/index.ts', () => {
    const tsconfig = JSON.parse(readFileSync(path.join(REPO_ROOT, 'tsconfig.json'), 'utf8')) as {
      compilerOptions?: { paths?: Record<string, readonly string[]> };
    };
    expect(tsconfig.compilerOptions?.paths?.['@stratix-rts/task-engine']).toEqual([
      'packages/task-engine/src/index.ts',
    ]);
  });

  it('映射目标真实存在（防 paths 写错路径导致解析兜回 node_modules 旧 dist）', () => {
    expect(existsSync(path.join(REPO_ROOT, 'packages', 'task-engine', 'src', 'index.ts'))).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// ② 滞后检测助手：三态 + 跨实现一致性（与 mjs 构建期写入器同口径）
// ---------------------------------------------------------------------------

describe('compareTaskEngineDistStaleness（A 腿指纹对比）', () => {
  it('fresh：dist 清单指纹 == 实算源码指纹（清单由真实构建期写入器生成）', async () => {
    const fixture = await tempDir('stratix-staleness-fresh-');
    await mkdir(path.join(fixture, 'src', 'nested'), { recursive: true });
    await mkdir(path.join(fixture, 'dist'), { recursive: true });
    await writeFile(path.join(fixture, 'src', 'b.ts'), 'export const b = 2;\n', 'utf8');
    await writeFile(path.join(fixture, 'src', 'nested', 'a.ts'), 'export const a = 1;\n', 'utf8');
    run(process.execPath, [WRITER, '--package-dir', fixture]);

    const verdict = compareTaskEngineDistStaleness(fixture);
    expect(verdict.status).toBe('fresh');
    expect(verdict.fresh).toBe(true);
    expect(verdict.distFingerprint).toBe(verdict.sourceFingerprint);
  });

  it('stale：改源码不重建 ⇒ dist 清单指纹落后', async () => {
    const fixture = await tempDir('stratix-staleness-stale-');
    await mkdir(path.join(fixture, 'src'), { recursive: true });
    await mkdir(path.join(fixture, 'dist'), { recursive: true });
    await writeFile(path.join(fixture, 'src', 'only.ts'), 'export const v = 1;\n', 'utf8');
    run(process.execPath, [WRITER, '--package-dir', fixture]);
    await writeFile(path.join(fixture, 'src', 'only.ts'), 'export const v = 2;\n', 'utf8');

    const verdict = compareTaskEngineDistStaleness(fixture);
    expect(verdict.status).toBe('stale');
    expect(verdict.fresh).toBe(false);
    expect(verdict.detail).toContain('≠');
  });

  it('dist-manifest-missing：有源码没清单 ⇒ fresh=null 不冒充 fresh', async () => {
    const fixture = await tempDir('stratix-staleness-nomanifest-');
    await mkdir(path.join(fixture, 'src'), { recursive: true });
    await writeFile(path.join(fixture, 'src', 'only.ts'), 'export const v = 1;\n', 'utf8');

    const verdict = compareTaskEngineDistStaleness(fixture);
    expect(verdict.status).toBe('dist-manifest-missing');
    expect(verdict.fresh).toBeNull();
    expect(verdict.sourceFingerprint).not.toBeNull();
  });

  it('dist-manifest-unreadable：清单损坏 / algorithm 不符 ⇒ fresh=null', async () => {
    for (const content of ['{broken', `{"algorithm":"other","fingerprint":"${'a'.repeat(64)}"}`]) {
      const fixture = await tempDir('stratix-staleness-badmanifest-');
      await mkdir(path.join(fixture, 'src'), { recursive: true });
      await mkdir(path.join(fixture, 'dist'), { recursive: true });
      await writeFile(path.join(fixture, 'src', 'only.ts'), 'export const v = 1;\n', 'utf8');
      await writeFile(path.join(fixture, 'dist', TASK_ENGINE_MANIFEST_FILENAME), content, 'utf8');

      const verdict = compareTaskEngineDistStaleness(fixture);
      expect(verdict.status).toBe('dist-manifest-unreadable');
      expect(verdict.fresh).toBeNull();
    }
  });

  it('source-missing：没有 src 目录（老夹具/无引擎仓库形态）⇒ fresh=null', async () => {
    const fixture = await tempDir('stratix-staleness-nosrc-');
    const verdict = compareTaskEngineDistStaleness(fixture);
    expect(verdict.status).toBe('source-missing');
    expect(verdict.fresh).toBeNull();
  });

  it('跨实现一致性：实算指纹 == 构建期写入器写下的指纹（真实子进程 + 临时文件）', async () => {
    const fixture = await tempDir('stratix-staleness-parity-');
    await mkdir(path.join(fixture, 'src', 'sub'), { recursive: true });
    await writeFile(path.join(fixture, 'src', 'z.ts'), 'export const z = 26;\n', 'utf8');
    await writeFile(path.join(fixture, 'src', 'sub', 'a.txt'), 'nested\n', 'utf8');
    run(process.execPath, [WRITER, '--package-dir', fixture]);
    const manifest = JSON.parse(
      readFileSync(path.join(fixture, 'dist', TASK_ENGINE_MANIFEST_FILENAME), 'utf8'),
    ) as { algorithm: string; fingerprint: string };

    expect(manifest.algorithm).toBe(TASK_ENGINE_MANIFEST_ALGORITHM);
    expect(computeTaskEngineSourceFingerprint(path.join(fixture, 'src'))).toBe(manifest.fingerprint);
    expect(compareTaskEngineDistStaleness(fixture).fresh).toBe(true);
  });

  it('跨实现一致性：本工区真实构建的 dist 清单指纹可被本实现复算核实', async () => {
    const packageDir = path.join(REPO_ROOT, 'packages', 'task-engine');
    // why 先等落定（@since task_1797822442958_5）：本工区的 dist 可能正被**别的进程**
    //   重建（全量 jest 里 browser-node-build-gate 套件并发跑 `npm run build:task-engine`）
    //   ⇒ 读到半成品时不能直接下结论 ⇒ 等构建落定再核实（判 stale 是假警）。
    // why 再加一层负载感知（@since task_1797854254594_12）：服务层的宽限只有 1s，
    //   机器被并发任务挤满时「清单被撕裂」的窗口会超过它 ⇒ 假红（实测复现见上方注释）。
    const verdict = await settleRealDistFresh(packageDir);
    expect(verdict.status).toBe('fresh');
    const manifest = await readManifestTolerantly(
      path.join(packageDir, 'dist', TASK_ENGINE_MANIFEST_FILENAME),
      resolveLoadBudget({ baseMs: REAL_DIST_SETTLE_BASE_MS, maxFactor: REAL_DIST_SETTLE_MAX_FACTOR }).budgetMs,
    );
    expect(manifest.algorithm).toBe(TASK_ENGINE_MANIFEST_ALGORITHM);
    expect(manifest.fingerprint).toBe(REAL_DIST_FINGERPRINT);
    expect(computeTaskEngineSourceFingerprint(path.join(packageDir, 'src')))
      .toBe(REAL_DIST_FINGERPRINT);
  }, REAL_DIST_SETTLE_TEST_TIMEOUT_MS);
});

// ---------------------------------------------------------------------------
// ② 并发重建窗口：构建期半成品不得被判成「滞后」（@since task_1797822442958_5）
// ---------------------------------------------------------------------------

/**
 * 读构建清单：容忍并发写入造成的半成品（读到写完为止）。
 * why 需要：构建期写入器是「截断 → 写入」两步 ⇒ 并发读者可能读到空/半截文件。
 *
 * @since task_1797854254594_12：预算从「固定 40 次尝试」改成**预算毫秒**（可随负载伸缩）——
 *   固定次数在机器被挤满时不够（写入者被抢占 ⇒ 撕裂窗口被拉长）⇒ 假红。
 */
async function readManifestTolerantly(
  manifestPath: string,
  budgetMs = MANIFEST_READ_BUDGET_BASE_MS,
): Promise<{ algorithm: string; fingerprint: string }> {
  const deadline = Date.now() + budgetMs;
  let lastError: unknown = null;
  while (Date.now() < deadline) {
    try {
      return JSON.parse(readFileSync(manifestPath, 'utf8')) as { algorithm: string; fingerprint: string };
    } catch (error) {
      lastError = error;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }
  throw lastError;
}

/**
 * 等本工区真实 dist 的判定**落定**（负载感知版）。
 *
 * 三档处置（棘轮不放宽）：
 *   · `fresh` ⇒ 落定且一致 ⇒ 交还（绿）；
 *   · `stale` ⇒ 真滞后 ⇒ **立即交还**（红；不等、不吞）；
 *   · `dist-rebuild-in-progress` / `dist-manifest-unreadable` ⇒ **未落定的中间态**
 *     （别的进程正在重建 / 读到撕裂的半成品）⇒ 继续等，直到负载感知预算耗尽。
 */
async function settleRealDistFresh(packageDir: string): Promise<TaskEngineStaleness> {
  const budget = resolveLoadBudget({
    baseMs: REAL_DIST_SETTLE_BASE_MS,
    maxFactor: REAL_DIST_SETTLE_MAX_FACTOR,
  });
  const deadline = Date.now() + budget.budgetMs;
  const probe = () => compareTaskEngineDistStaleness(packageDir);
  let verdict = await settleTaskEngineDistStaleness(probe, {
    timeoutMs: Math.min(budget.budgetMs, 30_000),
  });
  while (
    Date.now() < deadline
    && (verdict.status === 'dist-rebuild-in-progress' || verdict.status === 'dist-manifest-unreadable')
  ) {
    await new Promise((resolve) => setTimeout(resolve, REAL_DIST_SETTLE_POLL_MS));
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    verdict = await settleTaskEngineDistStaleness(probe, {
      timeoutMs: Math.min(remaining, 30_000),
    });
  }
  return verdict;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe('并发重建窗口内的指纹判定（不假红）', () => {
  it('构建进行中（dist 里有比清单更新的产物）⇒ 判「重建中」，不是 stale', async () => {
    const fixture = await tempDir('stratix-staleness-rebuilding-');
    await mkdir(path.join(fixture, 'src'), { recursive: true });
    await mkdir(path.join(fixture, 'dist', 'cjs'), { recursive: true });
    await writeFile(path.join(fixture, 'src', 'only.ts'), 'export const v = 1;\n', 'utf8');
    // 清单是「上次构建」的产物（指纹对不上当前源码）。
    await writeFile(
      path.join(fixture, 'dist', TASK_ENGINE_MANIFEST_FILENAME),
      `${JSON.stringify({
        packageName: '@stratix-rts/task-engine',
        algorithm: TASK_ENGINE_MANIFEST_ALGORITHM,
        fingerprint: '0'.repeat(64),
        fileCount: 1,
        files: [],
      })}\n`,
      'utf8',
    );
    // 构建进行中：清单写完之后 tsc 又落了产物 ⇒ 产物比清单新。
    const artifact = path.join(fixture, 'dist', 'cjs', 'only.js');
    await writeFile(artifact, '// 重建中\n', 'utf8');
    const newer = new Date(Date.now() + 1_000);
    await utimes(artifact, newer, newer);

    const verdict = compareTaskEngineDistStaleness(fixture);
    expect(verdict.status).toBe('dist-rebuild-in-progress');
    expect(verdict.fresh).toBeNull();
  });

  it('构建落定（清单是最新产物且指纹对得上）⇒ 判 fresh；真滞后（无重建迹象）仍判 stale', async () => {
    const fixture = await tempDir('stratix-staleness-settled-');
    await mkdir(path.join(fixture, 'src'), { recursive: true });
    await mkdir(path.join(fixture, 'dist'), { recursive: true });
    await writeFile(path.join(fixture, 'src', 'only.ts'), 'export const v = 1;\n', 'utf8');
    // 落定态：清单 = 当前源码指纹（真实写入器产物）。
    run(process.execPath, [WRITER, '--package-dir', fixture]);
    expect(compareTaskEngineDistStaleness(fixture).status).toBe('fresh');

    // 真滞后：改源码不重建，且 dist 里没有比清单更新的产物 ⇒ 仍判 stale（棘轮不放宽）。
    await writeFile(path.join(fixture, 'src', 'only.ts'), 'export const v = 2;\n', 'utf8');
    expect(compareTaskEngineDistStaleness(fixture).status).toBe('stale');
  });

  it('构建期并发改写清单（撕裂读）⇒ 不报假 stale；落定后判 fresh', async () => {
    const fixture = await tempDir('stratix-staleness-tearing-');
    await mkdir(path.join(fixture, 'src'), { recursive: true });
    await mkdir(path.join(fixture, 'dist'), { recursive: true });
    await writeFile(path.join(fixture, 'src', 'only.ts'), 'export const v = 1;\n', 'utf8');
    run(process.execPath, [WRITER, '--package-dir', fixture]);
    const manifestPath = path.join(fixture, 'dist', TASK_ENGINE_MANIFEST_FILENAME);

    // 子进程模拟「慢盘上的写入」：截断清单 → 空窗 60ms → 写回（撕裂窗口比读还宽）。
    const hammer = spawn(
      process.execPath,
      [
        '-e',
        [
          "const fs=require('fs');",
          'const p=process.argv[1];',
          'const rounds=Number(process.argv[2]);',
          'const buf=fs.readFileSync(p);',
          'let i=0;',
          'const tick=()=>{',
          'const fd=fs.openSync(p,"w");',
          'setTimeout(()=>{fs.writeSync(fd,buf);fs.closeSync(fd);',
          'i+=1;if(i<rounds)setTimeout(tick,120);else process.exit(0);},60);',
          '};',
          'tick();',
        ].join(''),
        manifestPath,
        '12',
      ],
      { stdio: 'ignore' },
    );
    const exited = new Promise<void>((resolve) => hammer.on('exit', () => resolve()));
    try {
      // 撕裂窗口内：判定不得报「滞后」（只能 fresh 或「不可读」——两者都不是假滞后）。
      for (let round = 0; round < 8; round += 1) {
        const verdict = compareTaskEngineDistStaleness(fixture);
        expect(verdict.status).not.toBe('stale');
        await delay(20);
      }
      // 等构建落定 ⇒ 结论回到 fresh（不惊扰）。
      const settled = await settleTaskEngineDistStaleness(
        () => compareTaskEngineDistStaleness(fixture),
        { timeoutMs: 10_000 },
      );
      expect(settled.status).toBe('fresh');
    } finally {
      hammer.kill();
    }
    await exited;
    expect(compareTaskEngineDistStaleness(fixture).status).toBe('fresh');
  }, 30_000);
});

// ---------------------------------------------------------------------------
// ②′ 稳定损坏的清单是「判不了」的确定性中间态（@since task_1797856409561_20）
// ---------------------------------------------------------------------------

describe('清单稳定损坏（不可读 ≠ 滞后，确定性落定）', () => {
  /** 最小引擎夹具：src 一个文件 + dist 一份「必然滞后」的合法清单。 */
  async function makeFixture(prefix: string): Promise<string> {
    const fixture = await tempDir(prefix);
    await mkdir(path.join(fixture, 'src'), { recursive: true });
    await mkdir(path.join(fixture, 'dist'), { recursive: true });
    await writeFile(path.join(fixture, 'src', 'only.ts'), 'export const v = 1;\n', 'utf8');
    await writeFile(
      path.join(fixture, 'dist', TASK_ENGINE_MANIFEST_FILENAME),
      JSON.stringify({
        packageName: '@stratix-rts/task-engine',
        algorithm: TASK_ENGINE_MANIFEST_ALGORITHM,
        fingerprint: '4'.repeat(64),
        fileCount: 0,
      }),
      'utf8',
    );
    return fixture;
  }

  it('映射层：稳定损坏的清单判「不可读」，即便 dist 里还有更新的产物', async () => {
    const fixture = await makeFixture('stratix-staleness-corrupt-');
    // dist 里放一个比清单更新的产物：证明 unreadable 短路于 rebuild 判定（mtime 不参与），
    // 不会因为「像在重建」而被吞成重建中——稳定损坏是独立形态，必须如实可见。
    const artifact = path.join(fixture, 'dist', 'cjs', 'only.js');
    await mkdir(path.dirname(artifact), { recursive: true });
    await writeFile(artifact, '// tsc 产物\n', 'utf8');
    const newer = new Date(Date.now() + 1_000);
    await utimes(artifact, newer, newer);

    await writeFile(path.join(fixture, 'dist', TASK_ENGINE_MANIFEST_FILENAME), '{broken', 'utf8');
    // 连续多次结论一致 ⇒ 是稳定损坏，不是并发写入的撕裂读（撕裂会在几轮内自愈）。
    for (let round = 0; round < 4; round += 1) {
      const verdict = compareTaskEngineDistStaleness(fixture);
      expect(verdict.status).toBe('dist-manifest-unreadable');
      expect(verdict.fresh).toBeNull();
      await delay(20);
    }
  });

  it('时间行为：稳定损坏不让 settle 等满重建预算，短宽限即如实交还「不可读」', async () => {
    const fixture = await makeFixture('stratix-staleness-corruptsettle-');
    await writeFile(path.join(fixture, 'dist', TASK_ENGINE_MANIFEST_FILENAME), '{broken', 'utf8');
    // 给 30s 预算 + 100ms 宽限：损坏若被当成「等落定的中间态」就会吃满预算 ⇒ 用例超时红；
    // 确定性路径约 100ms 内交还「不可读」。交还它不是假红：内容真的损坏，判不了就是判不了。
    const startedAt = Date.now();
    const verdict = await settleTaskEngineDistStaleness(
      () => compareTaskEngineDistStaleness(fixture),
      { timeoutMs: 30_000, staleGraceMs: 100 },
    );
    expect(verdict.status).toBe('dist-manifest-unreadable');
    expect(Date.now() - startedAt).toBeLessThan(5_000);
  });
});

// ---------------------------------------------------------------------------
// ③ prepare 集成：软链形态才核对；登记处/租约带（滞后/存疑）或不带（同源/无源码）告警
// ---------------------------------------------------------------------------

function run(command: string, args: readonly string[]): string {
  return execFileSync(command, [...args], { encoding: 'utf8', stdio: 'pipe' });
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' });
}

async function makeRepo(): Promise<string> {
  const repo = await tempDir('stratix-staleness-repo-');
  git(repo, 'init');
  git(repo, 'config', 'user.email', 'staleness-test@example.invalid');
  git(repo, 'config', 'user.name', 'Staleness Test');
  await writeFile(path.join(repo, '.gitignore'), 'node_modules/\n', 'utf8');
  await writeFile(path.join(repo, 'tracked.txt'), 'base\n', 'utf8');
  await mkdir(path.join(repo, 'node_modules'), { recursive: true });
  await writeFile(path.join(repo, 'node_modules', 'marker.txt'), 'shared\n', 'utf8');
  await mkdir(path.join(repo, 'packages', 'task-engine'), { recursive: true });
  await writeFile(
    path.join(repo, 'packages', 'task-engine', 'package.json'),
    '{"name":"@stratix-rts/task-engine"}\n',
    'utf8',
  );
  git(repo, 'add', '.gitignore', 'tracked.txt', 'packages/task-engine/package.json');
  git(repo, 'commit', '-m', 'base');
  return repo;
}

async function makeLifecycle(dataDir: string) {
  return createNodeTaskWorkspaceLifecycle({
    dataDir,
    rescueTaskArtifacts: createNodeTaskArtifactRescue({ dataDir }),
    logger: () => undefined,
  });
}

function prepareInput(repo: string) {
  return {
    taskId: 'task_staleness_probe',
    sourceCwd: repo,
    workspace: {
      branch: 'agent/staleness-probe',
      retain: true,
      delivery: {
        allowedPaths: ['tracked.txt'],
        forbiddenPaths: [],
        verificationCommands: ['node -e "process.exit(0)"'],
      },
    },
  };
}

describe('prepare 的引擎 dist 滞后核对（只读告警腿）', () => {
  it('滞后场景：主检出 dist 清单落后于工区 src ⇒ 租约/登记处带滞后告知', async () => {
    const repo = await makeRepo();
    // 主检出与工区同源：真实引擎 src + 必然滞后的假清单一起提交 ⇒ prepare 对比即判 stale。
    const engineSrc = path.join(REPO_ROOT, 'packages', 'task-engine', 'src');
    await mkdir(path.join(repo, 'packages', 'task-engine', 'dist'), { recursive: true });
    await writeFile(
      path.join(repo, 'packages', 'task-engine', 'dist', TASK_ENGINE_MANIFEST_FILENAME),
      `${JSON.stringify({
        packageName: '@stratix-rts/task-engine',
        algorithm: TASK_ENGINE_MANIFEST_ALGORITHM,
        fingerprint: '0'.repeat(64),
        fileCount: 0,
      })}\n`,
      'utf8',
    );
    run('cp', ['-a', engineSrc, path.join(repo, 'packages', 'task-engine', 'src')]);
    git(repo, 'add', 'packages/task-engine/src', 'packages/task-engine/dist');
    git(repo, 'commit', '-m', 'vendor engine src with stale dist manifest');

    const dataDir = await tempDir('stratix-staleness-data-');
    const lifecycle = await makeLifecycle(dataDir);
    const lease = await lifecycle.prepare(prepareInput(repo));

    expect(lease.nodeModulesDependencyNotice).toBe(WORKTREE_NODE_MODULES_SYMLINK_NOTICE);
    expect(lease.nodeModulesStalenessNotice).toBe(WORKTREE_TASK_ENGINE_STALENESS_NOTICE);
    const [entry] = await readTaskWorkspaceRegistry(dataDir);
    expect(entry.nodeModulesDependency).toBe('symlink');
    expect(entry.nodeModulesStalenessNotice).toBe(WORKTREE_TASK_ENGINE_STALENESS_NOTICE);
    // 同一对目录用纯函数直核 ⇒ 与 prepare 的判定同态（主检出 dist vs 工区 src）。
    expect(compareTaskEngineDistStaleness(path.join(lease.cwd, 'packages', 'task-engine')).status).toBe('stale');
    expect(
      compareTaskEngineDistToWorkspaceSource(
        path.join(repo, 'packages', 'task-engine'),
        path.join(lease.cwd, 'packages', 'task-engine'),
      ).status,
    ).toBe('stale');
  });

  it('存疑场景：工区 src + 损坏 dist 清单 ⇒ 带无法核实告知（不冒充 fresh 也不沉默）', async () => {
    const repo = await makeRepo();
    await mkdir(path.join(repo, 'packages', 'task-engine', 'src'), { recursive: true });
    await writeFile(path.join(repo, 'packages', 'task-engine', 'src', 'index.ts'), 'export const v = 1;\n', 'utf8');
    await mkdir(path.join(repo, 'packages', 'task-engine', 'dist'), { recursive: true });
    await writeFile(path.join(repo, 'packages', 'task-engine', 'dist', TASK_ENGINE_MANIFEST_FILENAME), '{broken', 'utf8');
    git(repo, 'add', 'packages/task-engine/src', 'packages/task-engine/dist');
    git(repo, 'commit', '-m', 'engine src with broken manifest');

    const dataDir = await tempDir('stratix-staleness-unverifieddata-');
    const lifecycle = await makeLifecycle(dataDir);
    const lease = await lifecycle.prepare(prepareInput(repo));
    expect(lease.nodeModulesStalenessNotice).toBe(WORKTREE_TASK_ENGINE_STALENESS_UNVERIFIED_NOTICE);
  });

  it('并发重建落定：dist 重建窗口内 prepare 等落定 ⇒ 不发滞后告警（并发不报假红）', async () => {
    const repo = await makeRepo();
    const engineDir = path.join(repo, 'packages', 'task-engine');
    await mkdir(path.join(engineDir, 'src'), { recursive: true });
    await writeFile(path.join(engineDir, 'src', 'index.ts'), 'export const v = 1;\n', 'utf8');
    await mkdir(path.join(engineDir, 'dist'), { recursive: true });
    // 重建起点：旧清单（指纹对不上当前 src）＝「重建刚开始」的中间态。
    await writeFile(
      path.join(engineDir, 'dist', TASK_ENGINE_MANIFEST_FILENAME),
      `${JSON.stringify({
        packageName: '@stratix-rts/task-engine',
        algorithm: TASK_ENGINE_MANIFEST_ALGORITHM,
        fingerprint: '1'.repeat(64),
        fileCount: 0,
      })}\n`,
      'utf8',
    );
    git(repo, 'add', 'packages/task-engine/src', 'packages/task-engine/dist');
    git(repo, 'commit', '-m', 'engine src with outdated manifest');
    // dist 里还有一个比清单更新的产物（清单写完还有 tsc 产物）⇒ 重建中窗口；
    // 1.5s 后构建收尾：真实写入器重写清单（新清单比产物新）⇒ 落定 ⇒ fresh。
    const artifact = path.join(engineDir, 'dist', 'cjs', 'index.js');
    await mkdir(path.dirname(artifact), { recursive: true });
    await writeFile(artifact, '// tsc 产物\n', 'utf8');
    const newer = new Date(Date.now() + 1_000);
    await utimes(artifact, newer, newer);
    const finisher = spawn(
      process.execPath,
      [
        '-e',
        'const cp=require("child_process");setTimeout(()=>{cp.execFileSync(process.execPath,[process.argv[1],"--package-dir",process.argv[2]]);},1500);',
        WRITER,
        engineDir,
      ],
      { stdio: 'ignore' },
    );
    // why 立即挂 exit 监听：用例若先于 finisher 退出（超时被杀），延迟挂监听会永远等不到
  //   exit ⇒ 收尾 await 挂死。先挂监听再干活，kill 后必归。
    const exited = new Promise<void>((resolve) => finisher.on('exit', () => resolve()));
    try {
      const dataDir = await tempDir('stratix-staleness-rebuilddata-');
      const lifecycle = await makeLifecycle(dataDir);
      const lease = await lifecycle.prepare(prepareInput(repo));
      // 重建窗口内不判 stale ⇒ 无滞后告警（全量并发下的假红归零）。
      expect(lease.nodeModulesStalenessNotice).toBeUndefined();
      // 落定后同源 fresh（等落定口径，不吃中间态结论）。
      const settled = await settleTaskEngineDistStaleness(() =>
        compareTaskEngineDistToWorkspaceSource(engineDir, path.join(lease.cwd, 'packages', 'task-engine')));
      expect(settled.status).toBe('fresh');
    } finally {
      finisher.kill();
      await exited;
    }
  }, 45_000);

  it('重建落定后仍滞后：窗口过去、清单指纹还是对不上 ⇒ 仍发滞后告知（棘轮不放宽）', async () => {
    const repo = await makeRepo();
    const engineDir = path.join(repo, 'packages', 'task-engine');
    await mkdir(path.join(engineDir, 'src'), { recursive: true });
    await writeFile(path.join(engineDir, 'src', 'index.ts'), 'export const v = 1;\n', 'utf8');
    await mkdir(path.join(engineDir, 'dist'), { recursive: true });
    await writeFile(
      path.join(engineDir, 'dist', TASK_ENGINE_MANIFEST_FILENAME),
      `${JSON.stringify({
        packageName: '@stratix-rts/task-engine',
        algorithm: TASK_ENGINE_MANIFEST_ALGORITHM,
        fingerprint: '2'.repeat(64),
        fileCount: 0,
      })}\n`,
      'utf8',
    );
    git(repo, 'add', 'packages/task-engine/src', 'packages/task-engine/dist');
    git(repo, 'commit', '-m', 'engine src with outdated manifest');
    // 短重建窗口：产物比清单新 1s；无收尾写入 ⇒ 窗口过去后清单仍落后 = 真滞后。
    const artifact = path.join(engineDir, 'dist', 'cjs', 'index.js');
    await mkdir(path.dirname(artifact), { recursive: true });
    await writeFile(artifact, '// tsc 产物\n', 'utf8');
    const newer = new Date(Date.now() + 1_000);
    await utimes(artifact, newer, newer);

    const dataDir = await tempDir('stratix-staleness-reallystaledata-');
    const lifecycle = await makeLifecycle(dataDir);
    // why 收尾写「错指纹」清单：窗口必须**真正落定**（清单重新成为 dist 里最新产物），
    //   否则「产物永远比清单新」在机制上是永不结束的重建迹象 ⇒ 判不了（存疑告知），
    //   那是机制在正确防假红，不是真滞后。窗口落定且指纹对不上 ⇒ 才是真滞后。
    const finisher = spawn(
      process.execPath,
      [
        '-e',
        'const fs=require("fs");setTimeout(()=>{fs.writeFileSync(process.argv[1],JSON.stringify({packageName:"@stratix-rts/task-engine",algorithm:process.argv[2],fingerprint:process.argv[3],fileCount:0})+"\\n");},1500);',
        path.join(engineDir, 'dist', TASK_ENGINE_MANIFEST_FILENAME),
        TASK_ENGINE_MANIFEST_ALGORITHM,
        '2'.repeat(64),
      ],
      { stdio: 'ignore' },
    );
    const exited = new Promise<void>((resolve) => finisher.on('exit', () => resolve()));
    try {
      const lease = await lifecycle.prepare(prepareInput(repo));
      // 「等落定」只吞掉半成品窗口；窗口落定后指纹仍对不上 ⇒ 真滞后照样判 stale ⇒ 滞后告知不缺席。
      expect(lease.nodeModulesStalenessNotice).toBe(WORKTREE_TASK_ENGINE_STALENESS_NOTICE);
    } finally {
      finisher.kill();
      await exited;
    }
  }, 45_000);

  it('清单稳定损坏（判不了的中间态）：存疑窗口内如实存疑告知，不冒充 fresh 也不报滞后', async () => {
    const repo = await makeRepo();
    const engineDir = path.join(repo, 'packages', 'task-engine');
    await mkdir(path.join(engineDir, 'src'), { recursive: true });
    await writeFile(path.join(engineDir, 'src', 'index.ts'), 'export const v = 1;\n', 'utf8');
    await mkdir(path.join(engineDir, 'dist'), { recursive: true });
    await writeFile(
      path.join(engineDir, 'dist', TASK_ENGINE_MANIFEST_FILENAME),
      `${JSON.stringify({
        packageName: '@stratix-rts/task-engine',
        algorithm: TASK_ENGINE_MANIFEST_ALGORITHM,
        fingerprint: '3'.repeat(64),
        fileCount: 0,
      })}\n`,
      'utf8',
    );
    git(repo, 'add', 'packages/task-engine/src', 'packages/task-engine/dist');
    git(repo, 'commit', '-m', 'engine src with outdated manifest');
    const dataDir = await tempDir('stratix-staleness-neverdata-');
    const lifecycle = await makeLifecycle(dataDir);
    // why 把清单覆写成稳定损坏的 JSON（提交后、prepare 前）：旧版用「产物 mtime 钉在
    //   远未来」把重建中窗口钉满整个预算 ⇒ 服务层 settle 对「重建中」等满预算
    //   （负载封顶 3 倍预算下最长 180s，远超用例自身超时）⇒ 用例超时假红。
    //   稳定损坏的清单落在 `dist-manifest-unreadable`：映射层短路于 rebuild 判定
    //   （mtime 无关），settle 只给它 staleGraceMs（默认 1s）宽限 ⇒ 约 1s 确定性落定，
    //   prepare 把它与「重建中」映射到同一条存疑告知 ⇒ 断言语义不变（判不了 ⇒ 存疑），
    //   但时间行为确定。why 是覆写而不是删文件：「缺清单」是独立形态（missing 不发
    //   存疑告知，见下方用例），删文件会换成另一条断言路径。why 不动产物 mtime：
    //   unreadable 短路于 rebuild 判定，产物新旧根本不参与这次判定。
    await writeFile(path.join(engineDir, 'dist', TASK_ENGINE_MANIFEST_FILENAME), '{broken', 'utf8');
    const lease = await lifecycle.prepare(prepareInput(repo));
    // 判不了 ≠ 滞后 ≠ fresh：存疑告知（不冒充、不假警、不沉默）。
    expect(lease.nodeModulesStalenessNotice).toBe(WORKTREE_TASK_ENGINE_STALENESS_UNVERIFIED_NOTICE);
    // why 负载感知超时：prepare 链路含真 git 检出，基准 45s × 负载系数（封顶 3 倍），
    //   与上方「重建落定」用例的预算口径一致；断言一条没松，等不到照样判红。
  }, resolveLoadBudget({ baseMs: 45_000, maxFactor: 3 }).budgetMs);

  it('缺清单场景：主检出没有 dist 构建清单 ⇒ 无正向证据，不告警', async () => {
    const repo = await makeRepo();
    await mkdir(path.join(repo, 'packages', 'task-engine', 'src'), { recursive: true });
    await writeFile(path.join(repo, 'packages', 'task-engine', 'src', 'index.ts'), 'export const v = 1;\n', 'utf8');
    git(repo, 'add', 'packages/task-engine/src');
    git(repo, 'commit', '-m', 'engine src only');

    const dataDir = await tempDir('stratix-staleness-freshdata-');
    const lifecycle = await makeLifecycle(dataDir);
    const lease = await lifecycle.prepare(prepareInput(repo));
    expect(lease.nodeModulesDependencyNotice).toBe(WORKTREE_NODE_MODULES_SYMLINK_NOTICE);
    expect(lease.nodeModulesStalenessNotice).toBeUndefined();
  });

  it('同源 fresh 场景：工区 src 与 dist 清单一致 ⇒ 不发告警', async () => {
    const repo = await makeRepo();
    await mkdir(path.join(repo, 'packages', 'task-engine', 'src'), { recursive: true });
    await writeFile(path.join(repo, 'packages', 'task-engine', 'src', 'index.ts'), 'export const v = 1;\n', 'utf8');
    run(process.execPath, [WRITER, '--package-dir', path.join(repo, 'packages', 'task-engine')]);
    git(repo, 'add', 'packages/task-engine/src', 'packages/task-engine/dist');
    git(repo, 'commit', '-m', 'engine src with matching manifest');

    const dataDir = await tempDir('stratix-staleness-samedata-');
    const lifecycle = await makeLifecycle(dataDir);
    const lease = await lifecycle.prepare(prepareInput(repo));
    expect(lease.nodeModulesStalenessNotice).toBeUndefined();
    expect(compareTaskEngineDistStaleness(path.join(lease.cwd, 'packages', 'task-engine')).status).toBe('fresh');
    expect(
      compareTaskEngineDistToWorkspaceSource(
        path.join(repo, 'packages', 'task-engine'),
        path.join(lease.cwd, 'packages', 'task-engine'),
      ).status,
    ).toBe('fresh');
  });

  it('无引擎仓库：packages/task-engine 只有 package.json（缺 src）⇒ 不告警', async () => {
    const repo = await makeRepo();
    const dataDir = await tempDir('stratix-staleness-noenginedata-');
    const lifecycle = await makeLifecycle(dataDir);
    const lease = await lifecycle.prepare(prepareInput(repo));
    expect(lease.nodeModulesStalenessNotice).toBeUndefined();
  });

  it('exempt_real/absent 形态（锁文件不一致 ⇒ 无软链）不做核对、不发告警', async () => {
    const repo = await makeRepo();
    await mkdir(path.join(repo, 'packages', 'task-engine', 'src'), { recursive: true });
    await writeFile(path.join(repo, 'packages', 'task-engine', 'src', 'index.ts'), 'export const v = 1;\n', 'utf8');
    await mkdir(path.join(repo, 'packages', 'task-engine', 'dist'), { recursive: true });
    await writeFile(
      path.join(repo, 'packages', 'task-engine', 'dist', TASK_ENGINE_MANIFEST_FILENAME),
      `{"algorithm":"${TASK_ENGINE_MANIFEST_ALGORITHM}","fingerprint":"${'0'.repeat(64)}"}`,
      'utf8',
    );
    git(repo, 'add', 'packages/task-engine/src', 'packages/task-engine/dist');
    git(repo, 'commit', '-m', 'engine with stale manifest');
    // lockfile 先提交（工区检出才会带上），再改主检出工作树副本 ⇒ 两边不一致 ⇒ absent 分支。
    await writeFile(path.join(repo, 'package-lock.json'), '{"lockfileVersion":3}\n', 'utf8');
    git(repo, 'add', 'package-lock.json');
    git(repo, 'commit', '-m', 'add lockfile');
    await writeFile(path.join(repo, 'package-lock.json'), '{"lockfileVersion":9}\n', 'utf8');

    const dataDir = await tempDir('stratix-staleness-exemptdata-');
    const lifecycle = await makeLifecycle(dataDir);
    const lease = await lifecycle.prepare(prepareInput(repo));
    expect(lease.nodeModulesDependencyNotice).not.toBe(WORKTREE_NODE_MODULES_SYMLINK_NOTICE);
    expect(lease.nodeModulesStalenessNotice).toBeUndefined();
    const [entry] = await readTaskWorkspaceRegistry(dataDir);
    expect(entry.nodeModulesDependency).toBe('exempt_real');
  });
});

// 备查：基线清单读取路径消费（保证 readFile 导入不被裁剪误删）。
void readFile;

/**
 * task_1797792191637_7：工作区类型面钉死（修法 B）+ 引擎 dist 滞后只读告警（A 腿）。
 *
 * 背景：事故单 task_1797766150949_56 的 TS2322/TS2305 假红，根因是部署检出发版滞后 ——
 * 工作区 node_modules 软链穿透到共享/部署检出的**旧 dist**，类型门禁吃到了旧类型面。
 * 根治（修法 B）：根 tsconfig.json paths 把 `@stratix/task-engine` 钉死到本工区
 * packages/task-engine/src/index.ts —— 类型面永远吃本工区源码。
 * 只读告警（A 腿）：prepare 时对比工区 src 实算指纹与 dist/build-manifest.json 指纹，
 * 滞后/无法核实 ⇒ 登记处/租约带告知；不改链、不阻断 prepare。
 */

import { execFileSync } from 'child_process';
import { existsSync, readFileSync } from 'fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'fs/promises';
import os from 'os';
import path from 'path';

import { createNodeTaskArtifactRescue } from '../services/task-artifact-rescue-node';
import {
  compareTaskEngineDistStaleness,
  compareTaskEngineDistToWorkspaceSource,
  computeTaskEngineSourceFingerprint,
  TASK_ENGINE_MANIFEST_ALGORITHM,
  TASK_ENGINE_MANIFEST_FILENAME,
} from '../services/task-engine-source-fingerprint-node';
import {
  createNodeTaskWorkspaceLifecycle,
  readTaskWorkspaceRegistry,
  WORKTREE_NODE_MODULES_SYMLINK_NOTICE,
  WORKTREE_TASK_ENGINE_STALENESS_NOTICE,
  WORKTREE_TASK_ENGINE_STALENESS_UNVERIFIED_NOTICE,
} from '../services/task-workspace-lifecycle-node';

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

describe('根 tsconfig paths 钉死 @stratix/task-engine 到本工区源码（修法 B）', () => {
  it('tsconfig.json 仍是纯 JSON（production-build-sourcemap-guard 用严格 JSON.parse 读它）', () => {
    expect(() => JSON.parse(readFileSync(path.join(REPO_ROOT, 'tsconfig.json'), 'utf8'))).not.toThrow();
  });

  it('paths[@stratix/task-engine] 精确指向 packages/task-engine/src/index.ts', () => {
    const tsconfig = JSON.parse(readFileSync(path.join(REPO_ROOT, 'tsconfig.json'), 'utf8')) as {
      compilerOptions?: { paths?: Record<string, readonly string[]> };
    };
    expect(tsconfig.compilerOptions?.paths?.['@stratix/task-engine']).toEqual([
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

  it('跨实现一致性：本工区真实构建的 dist 清单指纹可被本实现复算核实', () => {
    const manifest = JSON.parse(
      readFileSync(path.join(REPO_ROOT, 'packages', 'task-engine', 'dist', TASK_ENGINE_MANIFEST_FILENAME), 'utf8'),
    ) as { algorithm: string; fingerprint: string };
    expect(manifest.algorithm).toBe(TASK_ENGINE_MANIFEST_ALGORITHM);
    expect(manifest.fingerprint).toBe(REAL_DIST_FINGERPRINT);
    expect(computeTaskEngineSourceFingerprint(path.join(REPO_ROOT, 'packages', 'task-engine', 'src')))
      .toBe(REAL_DIST_FINGERPRINT);
    expect(compareTaskEngineDistStaleness(path.join(REPO_ROOT, 'packages', 'task-engine')).status).toBe('fresh');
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
    '{"name":"@stratix/task-engine"}\n',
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
        packageName: '@stratix/task-engine',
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

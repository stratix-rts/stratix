/**
 * 物化拥有面归一化（@since task_1797788719833_63）的三态验收。
 *
 * 事故背景（2026-12-21 一天五单同因冤死）：task_1797783090699_42 / task_1797783953825_48 /
 *   task_1797784933863_51 / task_1797785343122_56 / task_1797784949043_53 —— 五单都判
 *   write_scope_violation，violations 里**只有一条**：
 *   `scripts/repo-split/dev-fallback-manifest.json`。根因：工区装配物化
 *   （scripts/sync-dev-fallback.mjs，pretypecheck 钩子会跑）把那份**已跟踪**的清单改写成
 *   本机形态 ⇒ 收尾快照（WIP 快照）与交付复核的改动清单都把它收进去 ⇒ 与合同无关的文件
 *   判越界 ⇒ 活干完被基础设施判死。
 *
 * 本文件钉住三态：
 *   ① 物化改写被排除（改动清单 / 收尾快照干净）；
 *   ② worker 真有意的清单改动**不被过滤**（照旧走写范围审计，授权后可交付）；
 *   ③ 物化脚本**不覆盖**worker 的有意改动（合同命令会重跑物化 ⇒ 不保护就前功尽弃）。
 *
 * 真材实料：物化脚本本体从仓里复制到临时仓再真跑（脚本按自身位置推仓根 ⇒ 复制到哪就是哪），
 *   不用手搓清单冒充物化输出。
 */

import { execFileSync } from 'child_process';
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';

import type { TaskArtifactRescue } from '../services/task-artifact-rescue';
import { auditTaskWriteScope } from '../services/task-delivery';
import {
  MATERIALIZED_OWNED_MANIFEST_PATH,
  computeMaterializationDigest,
  normalizeMaterializedOwnedFiles,
} from '../services/task-workspace-lifecycle-node';
import { createNodeTaskWorkspaceLifecycle } from '../services/task-workspace-lifecycle-node';

const MATERIALIZER_SOURCE = path.resolve(__dirname, '../../../scripts/sync-dev-fallback.mjs');

let temporaries: string[] = [];

async function tempDir(prefix: string): Promise<string> {
  const target = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  temporaries.push(target);
  return target;
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' });
}

function changedFiles(cwd: string, base: string): string[] {
  return git(cwd, 'diff', '--name-only', '--no-renames', '-z', base, '--')
    .split('\0')
    .filter((item) => item.length > 0);
}

/**
 * 造一个「像主仓」的临时仓：清单是**已跟踪**文件，World 面目录被 gitignore。
 * why 要 .gitignore 里带 /src/{electron,hud,world}/：主仓里这三个目录已物理出树、
 *   被 ignore 忽略 ⇒ 物化副本不进改动清单（否则会把「副本」也混进本用例的判定）。
 */
async function makeRepo(): Promise<string> {
  const repo = await tempDir('materialized-owned-repo-');
  git(repo, 'init');
  git(repo, 'config', 'user.email', 'materialized-owned@example.invalid');
  git(repo, 'config', 'user.name', 'Materialized Owned Test');
  await fs.mkdir(path.join(repo, 'scripts', 'repo-split'), { recursive: true });
  await fs.writeFile(
    path.join(repo, '.gitignore'),
    'node_modules/\n/src/electron/\n/src/hud/\n/src/world/\n',
    'utf8',
  );
  await fs.writeFile(
    path.join(repo, MATERIALIZED_OWNED_MANIFEST_PATH),
    `${JSON.stringify({ schemaVersion: 1, worldRoot: '../stratix-world', files: [], worldCommit: 'base', fileCount: 0 }, null, 2)}\n`,
    'utf8',
  );
  await fs.writeFile(path.join(repo, 'tracked.txt'), 'base\n', 'utf8');
  await fs.copyFile(MATERIALIZER_SOURCE, path.join(repo, 'scripts', 'sync-dev-fallback.mjs'));
  git(repo, 'add', '.gitignore', 'tracked.txt', 'scripts/repo-split/dev-fallback-manifest.json', 'scripts/sync-dev-fallback.mjs');
  git(repo, 'commit', '-m', 'base');
  return repo;
}

/** 造一个假的 stratix-world 仓（脚本只要 src/hud 存在 + 是 git 仓即可）。 */
async function makeWorldRepo(): Promise<string> {
  const world = await tempDir('materialized-owned-world-');
  git(world, 'init');
  git(world, 'config', 'user.email', 'materialized-owned@example.invalid');
  git(world, 'config', 'user.name', 'Materialized Owned Test');
  await fs.mkdir(path.join(world, 'src', 'hud'), { recursive: true });
  await fs.writeFile(path.join(world, 'src', 'hud', 'hello.ts'), 'export const hello = 1;\n', 'utf8');
  git(world, 'add', '.');
  git(world, 'commit', '-m', 'world');
  return world;
}

/** 真跑一次物化脚本（脚本按自身位置推仓根 ⇒ 副本落在临时仓里）。 */
function runMaterializer(repo: string, world: string): string {
  return execFileSync('node', [path.join(repo, 'scripts', 'sync-dev-fallback.mjs'), '--world', world], {
    cwd: repo,
    encoding: 'utf8',
    stdio: 'pipe',
  });
}

async function readManifest(repo: string): Promise<Record<string, unknown>> {
  const raw = await fs.readFile(path.join(repo, MATERIALIZED_OWNED_MANIFEST_PATH), 'utf8');
  return JSON.parse(raw) as Record<string, unknown>;
}

afterEach(async () => {
  for (const target of temporaries.splice(0, temporaries.length)) {
    await fs.rm(target, { recursive: true, force: true });
  }
});

describe('物化拥有面归一化（@since task_1797788719833_63）', () => {
  it('① 纯物化改写被排除：源头隐形 + 交付面兜底（索引标记失效时也干净）', async () => {
    const repo = await makeRepo();
    const world = await makeWorldRepo();

    runMaterializer(repo, world);
    const base = git(repo, 'rev-parse', 'HEAD').trim();

    // 源头：物化脚本把那份**已跟踪**的清单标成 skip-worktree ⇒ git 天然看不见它。
    expect(
      git(repo, 'ls-files', '-v', '--', MATERIALIZED_OWNED_MANIFEST_PATH).trim().startsWith('S'),
    ).toBe(true);
    expect(changedFiles(repo, base)).toEqual([]);

    // 清单自带「物化拥有面」声明 + 自校验摘要（权威来源就是这份清单）。
    const manifest = await readManifest(repo);
    expect(manifest.ownedTrackedFiles).toEqual([MATERIALIZED_OWNED_MANIFEST_PATH]);
    expect(manifest.materializationDigest).toBe(computeMaterializationDigest(manifest));

    // 兜底：索引标记被清掉（= 索引标记没生效的场景）⇒ 清单回到改动清单里，
    //   交付面归一化必须再次把它排除（收尾快照 / 交付复核都干净）。
    git(repo, 'update-index', '--no-skip-worktree', '--', MATERIALIZED_OWNED_MANIFEST_PATH);
    expect(changedFiles(repo, base)).toContain(MATERIALIZED_OWNED_MANIFEST_PATH);

    const normalized = await normalizeMaterializedOwnedFiles({ directory: repo });
    expect(normalized.excluded).toEqual([MATERIALIZED_OWNED_MANIFEST_PATH]);
    expect(normalized.retained).toEqual([]);
    expect(changedFiles(repo, base)).toEqual([]);
    expect(git(repo, 'status', '--short').trim()).toBe('');
  });

  it('② worker 真有意的清单改动不被过滤：未授权判越界、显式授权后可交付', async () => {
    const repo = await makeRepo();
    const world = await makeWorldRepo();
    runMaterializer(repo, world);
    const base = git(repo, 'rev-parse', 'HEAD').trim();

    // worker 有意改了清单（语义级改动 ⇒ 摘要失配）。
    const manifestPath = path.join(repo, MATERIALIZED_OWNED_MANIFEST_PATH);
    const manifest = await readManifest(repo);
    manifest.fileCount = 999;
    await fs.writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

    // 归一化：摘要失配 ⇒ **不排除**（恢复可见），照旧走写范围审计。
    const normalized = await normalizeMaterializedOwnedFiles({ directory: repo });
    expect(normalized.excluded).toEqual([]);
    expect(normalized.retained).toEqual([MATERIALIZED_OWNED_MANIFEST_PATH]);

    const changes = changedFiles(repo, base);
    expect(changes).toContain(MATERIALIZED_OWNED_MANIFEST_PATH);

    // 未授权 ⇒ 判越界（合同修订回路补授权之前的老口径）。
    expect(
      auditTaskWriteScope(changes, { allowedPaths: ['src/app'], forbiddenPaths: [] }),
    ).toMatchObject({ status: 'failed', violations: [MATERIALIZED_OWNED_MANIFEST_PATH] });

    // 显式授权（补进 allowedPaths）⇒ 放行。
    expect(
      auditTaskWriteScope(changes, {
        allowedPaths: [MATERIALIZED_OWNED_MANIFEST_PATH],
        forbiddenPaths: [],
      }),
    ).toMatchObject({ status: 'passed', violations: [] });
  });

  it('③ 物化脚本不覆盖 worker 的有意改动（合同命令会重跑物化 ⇒ 不保护就前功尽弃）', async () => {
    const repo = await makeRepo();
    const world = await makeWorldRepo();
    runMaterializer(repo, world);

    const manifestPath = path.join(repo, MATERIALIZED_OWNED_MANIFEST_PATH);
    const manifest = await readManifest(repo);
    manifest.fileCount = 999;
    await fs.writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

    // 再跑一次物化（= 合同命令 npm run typecheck 的 pretypecheck 钩子会发生的事）。
    runMaterializer(repo, world);

    const after = await readManifest(repo);
    expect(after.fileCount).toBe(999);
  });

  it('④ 修复前已物化过的工作区（旧 schema 清单）⇒ 升级到新口径并隐形 ⇒ 不判越界', async () => {
    const repo = await makeRepo();
    const world = await makeWorldRepo();
    const manifestPath = path.join(repo, MATERIALIZED_OWNED_MANIFEST_PATH);

    // 模拟「修复前的物化产物」：旧 schema 清单（无 ownedTrackedFiles / 无自校验摘要）。
    const legacy = {
      schemaVersion: 1,
      worldRoot: '../stratix-world',
      files: [{ path: 'src/hud/hello.ts', source: 'src/hud/hello.ts', sourceBlob: null }],
      worldCommit: 'legacy-commit',
      fileCount: 1,
    };
    await fs.writeFile(manifestPath, `${JSON.stringify(legacy, null, 2)}\n`, 'utf8');
    const base = git(repo, 'rev-parse', 'HEAD').trim();
    expect(changedFiles(repo, base)).toContain(MATERIALIZED_OWNED_MANIFEST_PATH);

    // 物化跑一次 ⇒ 旧 schema 清单按物化改写处理（升级到新 schema）并对 git 隐形。
    runMaterializer(repo, world);
    const upgraded = await readManifest(repo);
    expect(upgraded.ownedTrackedFiles).toEqual([MATERIALIZED_OWNED_MANIFEST_PATH]);
    expect(upgraded.materializationDigest).toBe(computeMaterializationDigest(upgraded));
    expect(changedFiles(repo, base)).toEqual([]);
    expect(
      git(repo, 'ls-files', '-v', '--', MATERIALIZED_OWNED_MANIFEST_PATH).trim().startsWith('S'),
    ).toBe(true);
  });

  it('⑤ 收尾快照（WIP 快照）：物化改写既不进 WIP 提交、也不进范围外清单', async () => {
    const repo = await makeRepo();
    const world = await makeWorldRepo();
    const dataDir = await tempDir('materialized-owned-data-');
    const rescue: TaskArtifactRescue = async (input) => ({
      directory: path.join(dataDir, 'task-artifacts', input.taskId),
      changes: 0,
    });
    const lifecycle = createNodeTaskWorkspaceLifecycle({ dataDir, rescueTaskArtifacts: rescue });
    const lease = await lifecycle.prepare({
      taskId: 'materialized_owned_wip',
      sourceCwd: repo,
      workspace: { retain: true },
    });

    // 工区里跑一次物化（脚本随仓复制进 worktree ⇒ 落在 worktree 里）。
    runMaterializer(lease.cwd, world);
    await fs.writeFile(path.join(lease.cwd, 'tracked.txt'), 'worker change\n', 'utf8');

    // 收尾快照：合同只放行 tracked.txt ⇒ 物化清单若被收进来就是范围外。
    const settlement = await lease.settle({
      outcome: 'completed',
      sessionLog: 'unused',
      allowedPaths: ['tracked.txt'],
    });

    expect(settlement.outOfScopeFiles ?? []).toEqual([]);
    const committed = git(lease.cwd, 'diff-tree', '--no-commit-id', '--name-only', '-r', 'HEAD')
      .split('\n')
      .map((item) => item.trim())
      .filter((item) => item.length > 0);
    expect(committed).toContain('tracked.txt');
    expect(committed).not.toContain(MATERIALIZED_OWNED_MANIFEST_PATH);
  });
});

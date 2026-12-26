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
 *
 * @since task_1798265281839_67（物化改「缓存镜像 + 双锚点软链」）新增三钉：
 *   ⑥ sync 后 `git status --porcelain` 零行（物化副本进 .dev-fallback/ 缓存 + 主仓四面是
 *      目录软链 ⇒ 不再有任何物化路径现身）；主仓四面 lstat 必须是软链（防实体目录回潮）；
 *      缓存内反向锚点（src/app / src/core → 主仓活树）在目标不在位时不得建悬空链。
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
 * why gitignore 形态必须与主仓一致（@since task_1798265281839_67）：条目**无尾斜杠**
 *   （`/src/hud` 不是 `/src/hud/`）—— gitignore 的尾斜杠目录形态匹配不了目录软链，
 *   探针实测带尾斜杠时软链布局下 `git status` 会报 `?? src/`；`.dev-fallback/` 缓存整目录忽略。
 * why 主仓种 src/{core,electron,hud,world,spike} 空目录+软链种子：软链锚点只能建在「父目录在位」
 *   的路径上；core 顺带当缓存内反向锚点（.dev-fallback/src/core → 主仓 src/core）的靶子。
 */
async function makeRepo(): Promise<string> {
  const repo = await tempDir('materialized-owned-repo-');
  git(repo, 'init');
  git(repo, 'config', 'user.email', 'materialized-owned@example.invalid');
  git(repo, 'config', 'user.name', 'Materialized Owned Test');
  await fs.mkdir(path.join(repo, 'scripts', 'repo-split'), { recursive: true });
  await fs.writeFile(
    path.join(repo, '.gitignore'),
    'node_modules/\n/.dev-fallback/\n/src/electron\n/src/hud\n/src/world\n/src/spike\n',
    'utf8',
  );
  await fs.writeFile(
    path.join(repo, MATERIALIZED_OWNED_MANIFEST_PATH),
    `${JSON.stringify({ schemaVersion: 1, worldRoot: '../stratix-world', files: [], worldCommit: 'base', fileCount: 0 }, null, 2)}\n`,
    'utf8',
  );
  await fs.writeFile(path.join(repo, 'tracked.txt'), 'base\n', 'utf8');
  for (const dir of ['src/core', 'src/electron', 'src/hud', 'src/world', 'src/spike'] as const) {
    await fs.mkdir(path.join(repo, dir), { recursive: true });
  }
  await fs.copyFile(MATERIALIZER_SOURCE, path.join(repo, 'scripts', 'sync-dev-fallback.mjs'));
  git(repo, 'add', '.gitignore', 'tracked.txt', 'scripts/repo-split/dev-fallback-manifest.json', 'scripts/sync-dev-fallback.mjs');
  git(repo, 'commit', '-m', 'base');
  return repo;
}

/** 造一个假的 stratix-world 仓（四面各一份 tracked 源文件；脚本按面判目标在位）。 */
async function makeWorldRepo(): Promise<string> {
  const world = await tempDir('materialized-owned-world-');
  git(world, 'init');
  git(world, 'config', 'user.email', 'materialized-owned@example.invalid');
  git(world, 'config', 'user.name', 'Materialized Owned Test');
  for (const [face, body] of [
    ['electron', 'export const electronFace = 1;\n'],
    ['hud', 'export const hello = 1;\n'],
    ['world', 'export const worldFace = 1;\n'],
    ['spike', 'export const spikeFace = 1;\n'],
  ] as const) {
    await fs.mkdir(path.join(world, 'src', face), { recursive: true });
    await fs.writeFile(path.join(world, 'src', face, 'hello.ts'), body, 'utf8');
  }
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

    // worker 有意改了清单（语义级改动 ⇒ 摘要失配）。why 改 worldCommit 不改 fileCount：
    //   fileCount 会与 files[].length 失真，下一轮物化把它**修正回来**（③ 里二次物化
    //   后断言 fileCount 就会翻车）；worldCommit 不归物化修（只反映对端 HEAD）⇒ 稳定失配。
    const manifestPath = path.join(repo, MATERIALIZED_OWNED_MANIFEST_PATH);
    const manifest = await readManifest(repo);
    manifest.worldCommit = 'worker-intent';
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
    manifest.worldCommit = 'worker-intent';
    await fs.writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

    // 再跑一次物化（= 合同命令 npm run typecheck 的 pretypecheck 钩子会发生的事）。
    runMaterializer(repo, world);

    const after = await readManifest(repo);
    expect(after.worldCommit).toBe('worker-intent');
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

  it('⑥ 缓存镜像 + 双锚点软链：sync 后 porcelain 零行、主仓四面是软链、缓存无悬空锚点', async () => {
    const repo = await makeRepo();
    const world = await makeWorldRepo();

    runMaterializer(repo, world);

    // 钉 1：物化路径不再现身 git status —— 旧机制会在主仓 src/ 长出未跟踪实体副本
    //   （task_1797776877430_20 实证 WIP 快照误收 286 份），新机制下副本进 .dev-fallback/
    //   缓存（整目录忽略）、主仓四面是目录软链（无尾斜杠条目命中）⇒ porcelain 恒零。
    expect(git(repo, 'status', '--porcelain')).toBe('');

    // 钉 2：主仓四面必须是**目录软链**（lstat 判，stat 会穿透）⇒ 防实体目录回潮。
    for (const face of ['electron', 'hud', 'world', 'spike'] as const) {
      const st = await fs.lstat(path.join(repo, 'src', face));
      expect(st.isSymbolicLink()).toBe(true);
      expect(await fs.realpath(path.join(repo, 'src', face))).toBe(
        await fs.realpath(path.join(repo, '.dev-fallback', 'src', face)),
      );
    }

    // 钉 3：缓存内反向锚点只在主仓活目录在位时建（本夹具主仓有 src/core ⇒ 应建；
    //   无 src/app ⇒ 不得留悬空链）。软链指向「按需让位」是本机制的让位契约。
    expect((await fs.lstat(path.join(repo, '.dev-fallback', 'src', 'core'))).isSymbolicLink()).toBe(true);
    expect(await fs.realpath(path.join(repo, '.dev-fallback', 'src', 'core'))).toBe(
      await fs.realpath(path.join(repo, 'src', 'core')),
    );
    await expect(fs.lstat(path.join(repo, '.dev-fallback', 'src', 'app'))).rejects.toThrow();

    // 钉 4：物化副本全部落缓存、主仓 src/ 下除锚点外无实体文件（grep/lstat 双证据）。
    const manifest = await readManifest(repo);
    expect(manifest.cacheRoot).toBe('.dev-fallback');
    expect((manifest.files as Array<{ path: string }>).length).toBeGreaterThan(0);
    for (const entry of manifest.files as Array<{ path: string }>) {
      await expect(fs.access(path.join(repo, '.dev-fallback', entry.path))).resolves.toBeUndefined();
    }
    // why 不再逐条断言「原路径 access 失败」：主仓四面是目录软链 ⇒ access/lstat 都会
    //   穿透软链命中缓存副本（语法上成功）。「原路径无实体」由钉 2 的 lstat(isSymbolicLink)
    //   承担 —— 顶层段是软链就不存在实体目录。
  });
});

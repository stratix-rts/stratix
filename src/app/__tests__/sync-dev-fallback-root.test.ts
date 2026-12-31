/**
 * dev-fallback **根级并列位**回归（@since task_1798702136223_1，P0 修 dev-fallback 根依赖）。
 *
 * 事故背景（P0 · server 58ff2e66 + World 41685b1）：自动驾驶干净检出跑 `npm run typecheck`
 *   ⇒ 13 条错（11 条 TS2307 + 2 条伴生隐式 any），缺项全是 **World 根级** Babylon 面：
 *   `adapters/babylon/{index,gem-palette,scene-runtime}` 与
 *   `spike/babylon-poc/{knobs.json,src/quality-presets.json}`。
 *
 * 根因（两层，缺一不可）：
 *   ① **物化集合**没覆盖 World 根级那批文件（`WORLD_ROOT_ITEM_FILES` 白名单）；
 *   ② **根级缓存布局**把 `.dev-fallback/{adapters,spike}` 做成整目录软链 ⇒ World 同名子目录
 *      无处可放（连带撞穿透守卫）；且 TS（tsgo / tsc）按**文本路径**解析 World 副本里的相对
 *      import（traceResolution 实测候选位置逐字是 `<仓根>/adapters/babylon/...`，
 *      **不含 `.dev-fallback/`**）⇒ 光在缓存里放一份不够，主仓根还得有「并列位」。
 *
 * 本组钉的六件事（临时双仓夹具，真跑 scripts/sync-dev-fallback.mjs 本体）：
 *   ① 两边子项**同时可解析**：server 自有子项逐链回主仓活树、World 物化子项落并列路径；
 *   ② 主仓自有文件**字节不变**（World 同名子项不得覆盖主仓那份）；
 *   ③ **重复运行不漂移**（幂等：清单摘要 / 缓存树 / 并列位软链逐项一致）；
 *   ④ World 那份被删 ⇒ 缓存可清理、并列位软链被回收，且**不碰主仓**；
 *   ⑤ 缓存清理**不顺软链删主仓文件**（子项级锚点下面就是主仓活树）；
 *   ⑥ 主仓根级已有**自有同名子项** ⇒ World 那份不物化、并列位软链不建（主仓优先）。
 *   ⑦ **精确 ignore 声明**：物化后两条并列位被 git 忽略、git status --porcelain 不再残留，
 *      而 server 自有子项（adapters/phaser、spike/bench）不被这些规则吞掉；
 *   ⑧ **真实仓根 .gitignore** 逐字钉住那两条规则（不得放宽成 /adapters/* 或 /spike/*）。
 *
 * 真材实料：物化脚本本体从仓里复制到临时仓再真跑（脚本按自身位置推仓根 ⇒ 复制到哪就是哪），
 *   不用手搓缓存冒充物化输出；忽略规则面同样**逐字取真实仓根 .gitignore**（不手抄规则）。
 */

import { execFileSync, spawnSync } from 'child_process';
import { createHash } from 'crypto';
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';

const MATERIALIZER_SOURCE = path.resolve(__dirname, '../../../scripts/sync-dev-fallback.mjs');
const MANIFEST_RELATIVE_PATH = 'scripts/repo-split/dev-fallback-manifest.json';
/** 真实仓根（用于直接核真实 .gitignore 的规则面，见断言 ⑧）。 */
const REPO_ROOT = path.resolve(__dirname, '../../..');
const REPO_GITIGNORE = path.join(REPO_ROOT, '.gitignore');

let temporaries: string[] = [];

async function tempDir(prefix: string): Promise<string> {
  const target = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  temporaries.push(target);
  return target;
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' });
}

afterEach(async () => {
  for (const target of temporaries.splice(0, temporaries.length)) {
    await fs.rm(target, { recursive: true, force: true });
  }
});

/**
 * 造 server 仓（主仓形态）：自有 `adapters/phaser` + `spike/bench` + `spike/vendor/ply2d`。
 * why 忽略规则**逐字取真实仓根 .gitignore**（@since task_1798703868195_4）：夹具必须复刻
 *   真实规则面 —— 手抄一份最小规则的话，「精确声明 /adapters/babylon 与 /spike/babylon-poc」
 *   的断言只是在自证手抄件，真实 .gitignore 被删改时测试照样绿。真实规则里 `/.dev-fallback/`
 *   整目录忽略 ⇒ 物化产物对 git 隐形；`/src/{electron,hud,world,spike}` **无尾斜杠**
 *   （带尾斜杠的目录条目匹配不了目录软链）。
 */
async function makeServerRepo(options?: { readonly ownBabylon?: boolean }): Promise<string> {
  const repo = await tempDir('sync-dev-fallback-root-server-');
  git(repo, 'init');
  git(repo, 'config', 'user.email', 'sync-dev-fallback-root@example.invalid');
  git(repo, 'config', 'user.name', 'Sync Dev Fallback Root Test');
  const write = async (relative: string, body: string): Promise<void> => {
    const target = path.join(repo, relative);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, body, 'utf8');
  };
  await write('.gitignore', await fs.readFile(REPO_GITIGNORE, 'utf8'));
  await write(MANIFEST_RELATIVE_PATH, `${JSON.stringify({ schemaVersion: 1, files: [] }, null, 2)}\n`);
  // 主仓自有的根级子项（World 也有同名面 ⇒ 冲突面，见断言 ②）。
  await write('adapters/phaser/SpriteStack.js', 'server-owned-phaser\n');
  await write('adapters/phaser/SpriteStack.d.ts', 'export declare const serverOwned: true;\n');
  await write('spike/bench/run-bench.mjs', 'server-owned-bench\n');
  if (options?.ownBabylon) {
    // 主仓根级**自有**同名子项（断言 ⑥）：World 那份必须让位。
    await write('adapters/babylon/own.ts', 'export const serverOwnBabylon = true;\n');
  }
  for (const dir of ['src/core', 'src/electron', 'src/hud', 'src/world', 'src/spike'] as const) {
    await fs.mkdir(path.join(repo, dir), { recursive: true });
  }
  await fs.copyFile(MATERIALIZER_SOURCE, path.join(repo, 'scripts', 'sync-dev-fallback.mjs'));
  git(repo, 'add', '-A');
  git(repo, 'commit', '-m', 'base');
  // 主仓活树里一个**未跟踪**文件（写在提交**之后** ⇒ 必为未跟踪，不受忽略规则影响）：
  // 缓存清理不得顺子项级锚点把它删掉（断言 ⑤）。
  await write('spike/vendor/ply2d/package/dist/untracked-in-server.js', 'server-live-file\n');
  return repo;
}

/** 造 world 仓：四面各一份 + **根级** babylon / babylon-poc（World 根级面）。 */
async function makeWorldRepo(): Promise<string> {
  const world = await tempDir('sync-dev-fallback-root-world-');
  git(world, 'init');
  git(world, 'config', 'user.email', 'sync-dev-fallback-root@example.invalid');
  git(world, 'config', 'user.name', 'Sync Dev Fallback Root Test');
  const write = async (relative: string, body: string): Promise<void> => {
    const target = path.join(world, relative);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, body, 'utf8');
  };
  for (const [face, body] of [
    ['electron', 'export const electronFace = 1;\n'],
    ['hud', 'export const hello = 1;\n'],
    ['world', 'export const worldFace = 1;\n'],
    ['spike', 'export const spikeFace = 1;\n'],
  ] as const) {
    await write(`src/${face}/hello.ts`, body);
  }
  // World 根级 Babylon 面（本次物化集合的最小闭包）。
  await write('adapters/babylon/index.ts', "export * from './gem-palette';\n");
  await write('adapters/babylon/gem-palette.ts', 'export const GEM_TINTS = [];\n');
  await write('adapters/babylon/scene-runtime.ts', 'export class CharacterWalker {}\n');
  await write('spike/babylon-poc/knobs.json', '{ "quality": "auto" }\n');
  await write('spike/babylon-poc/src/quality-presets.json', '{ "tiers": [] }\n');
  // World 也有同名的主仓子项 ⇒ 不得覆盖主仓那份。
  await write('adapters/phaser/SpriteStack.js', 'world-owned-phaser\n');
  await write('spike/bench/world-only.mjs', 'world-only-bench\n');
  git(world, 'add', '-A');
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
  const raw = await fs.readFile(path.join(repo, MANIFEST_RELATIVE_PATH), 'utf8');
  return JSON.parse(raw) as Record<string, unknown>;
}

async function isSymlink(target: string): Promise<boolean> {
  try {
    return (await fs.lstat(target)).isSymbolicLink();
  } catch {
    return false;
  }
}

/**
 * `git check-ignore -q --no-index <相对仓根路径>` 的退出码：0 = 被忽略、1 = 不被忽略。
 * why 带 `--no-index`：已入库的文件默认不会被报成「被忽略」，而这里要验的是**规则面**本身
 *   （server 自有子项即便已 tracked，也必须不被这些规则吞掉）。
 * why 用真实 git 而不是读 .gitignore 文本：忽略与否由 git 的模式匹配决定（含否定规则、
 *   父目录被排除时无法重新包含），只有 `check-ignore` 的退出码是事实。
 */
function ignoreExitCode(cwd: string, relativePath: string): number {
  const result = spawnSync('git', ['check-ignore', '-q', '--no-index', relativePath], {
    cwd,
    encoding: 'utf8',
  });
  if (result.error) throw result.error;
  expect([0, 1]).toContain(result.status);
  return result.status ?? -1;
}

/** 缓存树的**可比快照**（路径 + 形态 + 软链目标 / 实体字节摘要）⇒ 幂等比对用。 */
async function snapshotTree(root: string, prefix = ''): Promise<string[]> {
  const base = path.join(root, prefix);
  const out: string[] = [];
  const walk = async (dir: string, rel: string): Promise<void> => {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const childRel = rel ? `${rel}/${entry.name}` : entry.name;
      const childAbs = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) {
        const target = await fs.readlink(childAbs);
        out.push(`link ${childRel} -> ${target}`);
        continue;
      }
      if (entry.isDirectory()) {
        out.push(`dir  ${childRel}`);
        await walk(childAbs, childRel);
        continue;
      }
      const bytes = await fs.readFile(childAbs);
      out.push(`file ${childRel} ${createHash('sha256').update(bytes).digest('hex')}`);
    }
  };
  await walk(base, '');
  return out;
}

/** 读整棵仓内文本（软链穿透读到的目标内容也算）⇒ 用来断言「World 那份没被搬进来」。 */
async function readAllTexts(root: string, prefix = ''): Promise<string> {
  const base = path.join(root, prefix);
  const out: string[] = [];
  const walk = async (dir: string): Promise<void> => {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      const childAbs = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(childAbs);
        continue;
      }
      if (!entry.isFile()) continue;
      out.push(await fs.readFile(childAbs, 'utf8'));
    }
  };
  await walk(base);
  return out.join('\n');
}

describe('根级并列位：server 自有子项与 World 物化子项同时可解析', () => {
  it('① 两边子项同时可解析：server 自有子项逐链回主仓活树、World 物化子项落并列路径', async () => {
    const repo = await makeServerRepo();
    const world = await makeWorldRepo();

    runMaterializer(repo, world);

    // server 自有子项：逐链回主仓活树（不是副本、不是整目录软链）。
    for (const [item, serverPath] of [
      ['phaser', 'adapters/phaser'],
      ['bench', 'spike/bench'],
    ] as const) {
      const cacheItem = path.join(repo, '.dev-fallback', path.dirname(serverPath), item);
      expect(await isSymlink(cacheItem)).toBe(true);
      expect(await fs.realpath(cacheItem)).toBe(await fs.realpath(path.join(repo, serverPath)));
    }

    // World 物化子项：落**并列路径**（真实目录，不是软链 ⇒ 不会被穿透守卫挡掉）。
    for (const relative of [
      'adapters/babylon/index.ts',
      'adapters/babylon/gem-palette.ts',
      'adapters/babylon/scene-runtime.ts',
      'spike/babylon-poc/knobs.json',
      'spike/babylon-poc/src/quality-presets.json',
    ] as const) {
      const cacheCopy = path.join(repo, '.dev-fallback', relative);
      await expect(fs.access(cacheCopy)).resolves.toBeUndefined();
      expect(await fs.readFile(cacheCopy, 'utf8')).toBe(await fs.readFile(path.join(world, relative), 'utf8'));
    }

    // 主仓根的**并列位软链**：server 类型程序按文本路径解析，落点就在主仓根这一层。
    for (const [root, item] of [
      ['adapters', 'babylon'],
      ['spike', 'babylon-poc'],
    ] as const) {
      const parallel = path.join(repo, root, item);
      expect(await isSymlink(parallel)).toBe(true);
      expect(await fs.realpath(parallel)).toBe(
        await fs.realpath(path.join(repo, '.dev-fallback', root, item)),
      );
    }

    // 清单：记录**真实 World 来源 blob**（可逐条核对），并留痕并列位软链。
    const manifest = await readManifest(repo);
    const entries = manifest.files as Array<{ path: string; source: string; sourceBlob: string | null }>;
    for (const relative of [
      'adapters/babylon/index.ts',
      'spike/babylon-poc/knobs.json',
      'spike/babylon-poc/src/quality-presets.json',
    ] as const) {
      const entry = entries.find((item) => item.path === relative);
      expect(entry).toBeDefined();
      expect(entry?.source).toBe(relative);
      expect(entry?.sourceBlob).toMatch(/^[0-9a-f]{40}$/);
    }
    expect(manifest.rootItemLinks).toEqual(['adapters/babylon', 'spike/babylon-poc']);
  });

  it('② 主仓自有文件字节不变：World 同名子项不得覆盖主仓那份', async () => {
    const repo = await makeServerRepo();
    const world = await makeWorldRepo();
    const serverPhaser = path.join(repo, 'adapters/phaser/SpriteStack.js');
    const serverBench = path.join(repo, 'spike/bench/run-bench.mjs');
    const before = {
      phaser: await fs.readFile(serverPhaser, 'utf8'),
      bench: await fs.readFile(serverBench, 'utf8'),
    };

    runMaterializer(repo, world);

    expect(await fs.readFile(serverPhaser, 'utf8')).toBe(before.phaser);
    expect(await fs.readFile(serverBench, 'utf8')).toBe(before.bench);
    // 缓存里那份「同名」内容解析到的是**主仓自己**那份（子项级锚点），不是 World 那份。
    expect(await fs.readFile(path.join(repo, '.dev-fallback/adapters/phaser/SpriteStack.js'), 'utf8')).toBe(
      before.phaser,
    );
    // World 那份既没进缓存、也没进主仓活树（不被物化集合覆盖）。
    await expect(fs.access(path.join(repo, 'spike/bench/world-only.mjs'))).rejects.toThrow();
    const allText = await readAllTexts(repo);
    expect(allText).not.toContain('world-owned-phaser');
    expect(allText).not.toContain('world-only-bench');
  });

  it('③ 重复运行不漂移：清单摘要、缓存树、并列位软链逐项一致', async () => {
    const repo = await makeServerRepo();
    const world = await makeWorldRepo();

    runMaterializer(repo, world);
    const firstManifest = await readManifest(repo);
    const firstTree = await snapshotTree(path.join(repo, '.dev-fallback'));
    const firstStatus = git(repo, 'status', '--porcelain');

    runMaterializer(repo, world);
    const secondManifest = await readManifest(repo);
    const secondTree = await snapshotTree(path.join(repo, '.dev-fallback'));
    const secondStatus = git(repo, 'status', '--porcelain');

    expect(secondManifest.materializationDigest).toBe(firstManifest.materializationDigest);
    expect(secondManifest.fileCount).toBe(firstManifest.fileCount);
    expect(secondManifest.rootItemLinks).toEqual(firstManifest.rootItemLinks);
    expect(secondTree).toEqual(firstTree);
    expect(secondStatus).toBe(firstStatus);
  });

  it('④ World 那份被删 ⇒ 缓存可清理、并列位软链被回收，且不碰主仓', async () => {
    const repo = await makeServerRepo();
    const world = await makeWorldRepo();
    runMaterializer(repo, world);
    await expect(fs.access(path.join(repo, '.dev-fallback/adapters/babylon/index.ts'))).resolves.toBeUndefined();

    // World 侧撤掉 babylon（真实删文件 + 提交）⇒ 物化集合里不再有它。
    await fs.rm(path.join(world, 'adapters/babylon'), { recursive: true, force: true });
    git(world, 'add', '-A');
    git(world, 'commit', '-m', 'drop babylon');

    runMaterializer(repo, world);

    await expect(fs.access(path.join(repo, '.dev-fallback/adapters/babylon'))).rejects.toThrow();
    expect(await isSymlink(path.join(repo, 'adapters/babylon'))).toBe(false);
    // 主仓自有子项一个字节都没动。
    expect(await fs.readFile(path.join(repo, 'adapters/phaser/SpriteStack.js'), 'utf8')).toBe(
      'server-owned-phaser\n',
    );
    expect(await fs.readFile(path.join(repo, 'spike/bench/run-bench.mjs'), 'utf8')).toBe(
      'server-owned-bench\n',
    );
    // World 还在的那一半照旧在位。
    await expect(fs.access(path.join(repo, '.dev-fallback/spike/babylon-poc/knobs.json'))).resolves.toBeUndefined();
  });

  it('⑤ 缓存清理不顺软链删主仓文件：子项级锚点下面就是主仓活树', async () => {
    const repo = await makeServerRepo();
    const world = await makeWorldRepo();
    const liveFile = path.join(repo, 'spike/vendor/ply2d/package/dist/untracked-in-server.js');

    runMaterializer(repo, world);
    runMaterializer(repo, world);

    // 主仓活树里的未跟踪文件必须还在（清理只清缓存里的非 wanted 残留）。
    expect(await fs.readFile(liveFile, 'utf8')).toBe('server-live-file\n');
  });

  it('⑥ 主仓根级已有自有同名子项 ⇒ World 那份不物化、并列位软链不建（主仓优先）', async () => {
    const repo = await makeServerRepo({ ownBabylon: true });
    const world = await makeWorldRepo();

    runMaterializer(repo, world);

    // 主仓那份原样保留（字节不变）。
    expect(await fs.readFile(path.join(repo, 'adapters/babylon/own.ts'), 'utf8')).toBe(
      'export const serverOwnBabylon = true;\n',
    );
    // World 那份**没有**进缓存（主仓那份就是权威）。
    await expect(fs.access(path.join(repo, '.dev-fallback/adapters/babylon/index.ts'))).rejects.toThrow();
    // 也没建并列位软链（主仓根级那个位置是主仓自己的实体目录）。
    expect(await isSymlink(path.join(repo, 'adapters/babylon'))).toBe(false);
    // 清单里不含 World 那几份。
    const manifest = await readManifest(repo);
    const paths = (manifest.files as Array<{ path: string }>).map((item) => item.path);
    expect(paths.filter((item) => item.startsWith('adapters/babylon/'))).toEqual([]);
    expect(manifest.rootItemLinks).toEqual(['spike/babylon-poc']);
  });

  it('⑦ 精确 ignore 声明：并列位软链被 git 忽略、git status 不再残留，server 自有子项不被吞掉', async () => {
    const repo = await makeServerRepo();
    const world = await makeWorldRepo();

    runMaterializer(repo, world);

    // 两条并列位软链在位（物化产物形态：目录软链指回缓存）。
    for (const [root, item] of [
      ['adapters', 'babylon'],
      ['spike', 'babylon-poc'],
    ] as const) {
      const parallel = path.join(repo, root, item);
      expect(await isSymlink(parallel)).toBe(true);
      expect(await fs.realpath(parallel)).toBe(
        await fs.realpath(path.join(repo, '.dev-fallback', root, item)),
      );
      // 精确规则命中（check-ignore 退出码 0 = 被忽略）。
      expect(ignoreExitCode(repo, `${root}/${item}`)).toBe(0);
    }

    // git status --porcelain 不再出现这两条并列位（上一轮 R2 的残留面）。
    const status = git(repo, 'status', '--porcelain');
    expect(status).not.toMatch(/adapters\/babylon/);
    expect(status).not.toMatch(/spike\/babylon-poc/);

    // server 自有子项**不被**这些规则吞掉（文件与目录形态都不被忽略 ⇒ 仍可追踪）。
    for (const serverOwned of [
      'adapters/phaser',
      'adapters/phaser/SpriteStack.js',
      'spike/bench',
      'spike/bench/run-bench.mjs',
    ]) {
      expect(ignoreExitCode(repo, serverOwned)).toBe(1);
    }
    expect(status).not.toMatch(/adapters\/phaser/);
    expect(status).not.toMatch(/spike\/bench/);
  });

  it('⑧ 真实仓根 .gitignore 精确声明两条并列位（不得放宽成整目录忽略）', async () => {
    // 精确规则命中（真实仓根）。
    expect(ignoreExitCode(REPO_ROOT, 'adapters/babylon')).toBe(0);
    expect(ignoreExitCode(REPO_ROOT, 'spike/babylon-poc')).toBe(0);

    // server 自有子项不被吞掉。
    for (const serverOwned of [
      'adapters/phaser',
      'adapters/phaser/SpriteStack.js',
      'spike/bench',
      'spike/bench/run-bench.mjs',
      // vendor 内入库的 dist 面仍被上面那条否定规则开口（不得被本次改动误伤）。
      'spike/vendor/ply2d/package/dist/index.js',
    ]) {
      expect(ignoreExitCode(REPO_ROOT, serverOwned)).toBe(1);
    }

    // 规则文本逐字钉住：两条精确条目在位，且**不得**放宽成通配或整目录。
    const patterns = (await fs.readFile(REPO_GITIGNORE, 'utf8'))
      .split('\n')
      .map((line) => line.trim());
    expect(patterns).toContain('/adapters/babylon');
    expect(patterns).toContain('/spike/babylon-poc');
    for (const forbidden of ['/adapters/*', '/spike/*', '/adapters/', '/spike/']) {
      expect(patterns).not.toContain(forbidden);
    }
  });
});

/**
 * world 路径解析（@since task_1798158934073_6；订阅形态 @since task_1798448643902_1）：单一事实源 + 解析口径。
 *
 * ============ 钉住的几条（mission_1798081671276_34）============
 *   ① worker 侧与门禁侧是**同一个函数引用**（world-path.ts 单一事实源，
 *      delivery-gate-service 只是再导出 ⇒ 两边永不分叉）；
 *   ② 显式覆盖 / 显式关闭 / manifest 查槽（同一解析源的三条路径）；
 *   ③ 判据 = `src/hud` 在不在（空壳目录不算命中 —— gitlink 空目录防冤案）；
 *   ④ **无 manifest 则跳过**：不读宿主 env、不探邻居目录（契约 docs/design/world-subscription-contract.md §5）。
 *
 * env 卫生：本组不碰 `process.env` —— 解析器已无 env 分支，断言天然不随宿主配置漂移。
 *   门禁注入行为本身不在这里重复钉：delivery-gate-world-path.test.ts 既有套件仍对着
 *   delivery-gate-service 的再导出跑，全绿即证「门禁既有行为零回退」。
 */

import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';

import {
  WORLD_PATH_ENV_VAR as GATE_WORLD_PATH_ENV_VAR,
  resolveGateWorldPath,
} from '../delivery-gate-service';
import {
  WORLD_PATH_ENV_VAR,
  WORLD_MARKER_DIR,
  resolveWorldPath,
} from '../world-path';
import { WORLD_MANIFEST_RELATIVE } from '../world-manifest';

let root = '';
let dataDir = '';

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'world-path-single-source-'));
  dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'world-path-single-source-data-'));
});

afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
  await fs.rm(dataDir, { recursive: true, force: true });
});

/** 造一个「是 world 仓」的候选（判定标记 = src/hud 这一层在）。 */
async function makeWorldRepo(candidate: string): Promise<string> {
  await fs.mkdir(path.join(candidate, WORLD_MARKER_DIR), { recursive: true });
  return candidate;
}

/** 往某个基目录的约定槽发布一份合法 manifest（契约 §2/§3）。 */
async function publishManifest(worldRoot: string, baseDir: string): Promise<void> {
  await fs.mkdir(path.join(baseDir, '.stratix'), { recursive: true });
  await fs.writeFile(
    path.join(baseDir, WORLD_MANIFEST_RELATIVE),
    JSON.stringify({
      schema: 'stratix.world-manifest/v1',
      publishedAt: '2026-12-28T09:00:00.000Z',
      build: { commit: 'c0ffee', fingerprint: 'a'.repeat(64), builtAt: '2026-12-28T08:59:30.000Z' },
      health: 'ok',
      world: { root: worldRoot },
      artifacts: [{ kind: 'source-tree', path: worldRoot, status: 'ok' }],
    }),
    'utf8',
  );
}

describe('world-path：单一事实源（门禁 = worker 同一把尺）', () => {
  it('① 门禁消费名与模块实现是同一个函数引用（防两份实现漂移）', () => {
    expect(resolveGateWorldPath).toBe(resolveWorldPath);
  });

  it('② 键名两侧同源（门禁再导出 = 模块常量）；它是服务 → 脚本的契约传递键', () => {
    expect(GATE_WORLD_PATH_ENV_VAR).toBe(WORLD_PATH_ENV_VAR);
    expect(WORLD_PATH_ENV_VAR).toBe('STRATIX_WORLD_PATH');
  });
});

describe('resolveWorldPath：解析口径（订阅形态）', () => {
  it('③ 显式配置覆盖：非空字符串 = 照实返回（不探测、不校验存在、不读 manifest）', async () => {
    const missing = path.join(root, '不存在的仓');
    const sourceRoot = path.join(root, 'checkout');
    await makeWorldRepo(path.join(root, 'stratix-world'));
    await publishManifest(path.join(root, 'stratix-world'), sourceRoot);
    expect(resolveWorldPath({ worldPath: missing })).toBe(path.resolve(missing));
    expect(resolveWorldPath({ worldPath: `  ${missing}  ` })).toBe(path.resolve(missing));
  });

  it('④ 显式关闭：null / 空串 = 不注入（即便 manifest 在也不消费）', async () => {
    const sourceRoot = path.join(root, 'checkout');
    const world = await makeWorldRepo(path.join(root, 'stratix-world'));
    await publishManifest(world, sourceRoot);
    expect(resolveWorldPath({ worldPath: null, dataDir, repoRoots: [sourceRoot] })).toBeNull();
    expect(resolveWorldPath({ worldPath: '', dataDir, repoRoots: [sourceRoot] })).toBeNull();
    expect(resolveWorldPath({ worldPath: '   ', dataDir, repoRoots: [sourceRoot] })).toBeNull();
  });

  it('⑤ 无 manifest 则跳过：两个槽都空 ⇒ null；**邻居目录里真有 world 仓也不探**（reach-in 已拆）', async () => {
    const sourceRoot = path.join(root, 'checkout');
    // 过去的回退链会命中这两处（<仓父目录>/stratix-world、<仓>/stratix-world）—— 现在必须不命中。
    await makeWorldRepo(path.join(root, 'stratix-world'));
    await fs.mkdir(sourceRoot, { recursive: true });
    await makeWorldRepo(path.join(sourceRoot, 'stratix-world'));
    expect(resolveWorldPath({ dataDir, repoRoots: [sourceRoot] })).toBeNull();
    expect(resolveWorldPath({ dataDir, repoRoots: [sourceRoot, sourceRoot] })).toBeNull();
    expect(resolveWorldPath({})).toBeNull();
  });

  it('⑥ 运行时槽（<dataDir>/.stratix/）与开发期槽（<repoRoot>/.stratix/）都消费；运行时槽先', async () => {
    const sourceRoot = path.join(root, 'checkout');
    await fs.mkdir(sourceRoot, { recursive: true });
    const dev = await makeWorldRepo(path.join(root, 'dev-world'));
    await publishManifest(dev, sourceRoot);
    expect(resolveWorldPath({ dataDir, repoRoots: [sourceRoot] })).toBe(path.resolve(dev));
    const runtime = await makeWorldRepo(path.join(root, 'runtime-world'));
    await publishManifest(runtime, dataDir);
    expect(resolveWorldPath({ dataDir, repoRoots: [sourceRoot] })).toBe(path.resolve(runtime));
    // 只给开发期槽基目录（没 dataDir）⇒ 也能从开发期槽消费。
    expect(resolveWorldPath({ repoRoots: [sourceRoot] })).toBe(path.resolve(dev));
  });

  it('⑦ 判据 = src/hud 在不在：manifest 指向空壳目录不算命中 ⇒ 返回 null（零注入）', async () => {
    const sourceRoot = path.join(root, 'checkout');
    await fs.mkdir(sourceRoot, { recursive: true });
    const emptyShell = path.join(sourceRoot, 'stratix-world');
    await fs.mkdir(emptyShell, { recursive: true });
    await publishManifest(emptyShell, sourceRoot);
    expect(resolveWorldPath({ dataDir, repoRoots: [sourceRoot] })).toBeNull();
  });

  it('⑧ 显式 manifestPath：只读这一份（不探别的槽）', async () => {
    const world = await makeWorldRepo(path.join(root, 'explicit-world'));
    // 显式路径指到文件本身（契约 §2 ③），不是基目录 —— 跟查槽不一样，不再补 `.stratix/` 段。
    const file = path.join(root, 'elsewhere', WORLD_MANIFEST_RELATIVE);
    await publishManifest(world, path.join(root, 'elsewhere'));
    // 别的槽（运行时槽）有一份合法的也不看：显式路径优先且只读这一份。
    await publishManifest(path.join(root, 'not-a-world'), dataDir);
    expect(resolveWorldPath({ manifestPath: file })).toBe(path.resolve(world));
    expect(resolveWorldPath({ manifestPath: path.join(root, 'nope.json') })).toBeNull();
    expect(resolveWorldPath({ manifestPath: path.join(root, 'elsewhere') })).toBeNull(); // 目录不是文件 ⇒ 读不出 ⇒ 跳过
  });
});

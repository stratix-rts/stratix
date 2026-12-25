/**
 * world 路径解析（@since task_1798158934073_6）：单一事实源 + 解析口径。
 *
 * ============ 钉住的几条（mission_1798081671276_34）============
 *   ① worker 侧与门禁侧是**同一个函数引用**（world-path.ts 单一事实源，
 *      delivery-gate-service 只是再导出 ⇒ 两边永不分叉）；
 *   ② 显式覆盖 / 显式关闭 / env 优先 / 目录回退链（同一解析源的三条路径）；
 *   ③ 判据 = `src/hud` 在不在（空壳目录不算命中 —— gitlink 空目录防冤案）。
 *
 * env 卫生：**显式传 env**（先例：delivery-gate-world-path.test.ts），
 *   不裸读 process.env —— 解析器在 env 缺省时会回落到它，
 *   而这台机器 `process.env` 可能真有 STRATIX_WORLD_PATH（真 world 仓），
 *   裸读会让断言随宿主配置漂移。门禁注入行为本身不在这里重复钉：
 *   delivery-gate-world-path.test.ts 既有套件仍对着 delivery-gate-service 的再导出跑，
 *   全绿即证「门禁既有行为零回退」。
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

let root = '';

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'world-path-single-source-'));
});

afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

/** 造一个「是 world 仓」的候选（判定标记 = src/hud 这一层在）。 */
async function makeWorldRepo(candidate: string): Promise<string> {
  await fs.mkdir(path.join(candidate, WORLD_MARKER_DIR), { recursive: true });
  return candidate;
}

describe('world-path：单一事实源（门禁 = worker 同一把尺）', () => {
  it('① 门禁消费名与模块实现是同一个函数引用（防两份实现漂移）', () => {
    expect(resolveGateWorldPath).toBe(resolveWorldPath);
  });

  it('② 键名两侧同源（门禁再导出 = 模块常量）', () => {
    expect(GATE_WORLD_PATH_ENV_VAR).toBe(WORLD_PATH_ENV_VAR);
    expect(WORLD_PATH_ENV_VAR).toBe('STRATIX_WORLD_PATH');
  });
});

describe('resolveWorldPath：解析口径（与门禁现行为逐字一致）', () => {
  it('③ 显式配置覆盖：非空字符串 = 照实返回（不探测、不校验存在）', () => {
    const missing = path.join(root, '不存在的仓');
    expect(resolveWorldPath({ worldPath: missing })).toBe(path.resolve(missing));
    expect(resolveWorldPath({ worldPath: `  ${missing}  ` })).toBe(path.resolve(missing));
  });

  it('④ 显式关闭：null / 空串 = 不注入（即便回退链命中也不注入）', async () => {
    const sourceRoot = path.join(root, 'checkout');
    await makeWorldRepo(path.join(root, 'stratix-world'));
    expect(resolveWorldPath({ worldPath: null, repoRoots: [sourceRoot] })).toBeNull();
    expect(resolveWorldPath({ worldPath: '', repoRoots: [sourceRoot] })).toBeNull();
    expect(resolveWorldPath({ worldPath: '   ', repoRoots: [sourceRoot] })).toBeNull();
  });

  it('⑤ env 命中优先于目录探测（先 env 后回退链）', async () => {
    const fromEnv = await makeWorldRepo(path.join(root, 'env-world'));
    await fs.mkdir(path.join(root, 'checkout'), { recursive: true });
    await makeWorldRepo(path.join(root, 'checkout', 'stratix-world'));
    expect(resolveWorldPath({
      env: { [WORLD_PATH_ENV_VAR]: fromEnv },
      repoRoots: [path.join(root, 'checkout')],
    })).toBe(path.resolve(fromEnv));
    // env 为空串 = 视同未配置 ⇒ 落回退链
    expect(resolveWorldPath({
      env: { [WORLD_PATH_ENV_VAR]: '' },
      repoRoots: [path.join(root, 'checkout')],
    })).toBe(path.resolve(path.join(root, 'checkout', 'stratix-world')));
  });

  it('⑥ 目录回退链：仓根 → 仓父目录（对每个仓根候选依次探两处）', async () => {
    // <检出根父目录>/stratix-world = 生产布局（world 仓挨着检出根）
    const parentHit = await makeWorldRepo(path.join(root, 'stratix-world'));
    const sourceRoot = path.join(root, 'checkout');
    await fs.mkdir(sourceRoot, { recursive: true });
    expect(resolveWorldPath({ env: {}, repoRoots: [sourceRoot] })).toBe(path.resolve(parentHit));

    // <仓>/stratix-world = worktree 内嵌布局
    const innerHit = await makeWorldRepo(path.join(root, 'other', 'stratix-world'));
    expect(resolveWorldPath({ env: {}, repoRoots: [path.join(root, 'other')] }))
      .toBe(path.resolve(innerHit));
  });

  it('⑦ 判据 = src/hud 在不在：空壳目录不算命中 ⇒ 返回 null（零注入）', () => {
    const sourceRoot = path.join(root, 'checkout');
    expect(resolveWorldPath({ env: {}, repoRoots: [sourceRoot] })).toBeNull();
    expect(resolveWorldPath({ env: {}, repoRoots: [sourceRoot, sourceRoot] })).toBeNull();
  });
});

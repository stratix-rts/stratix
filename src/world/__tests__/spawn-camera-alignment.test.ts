/**
 * 单测：首批单位落位起点 × 开局机位的**契约对齐**（task_1797244944220_6，v3 Phase 2 收口）。
 *
 * 事故口径（SPEC 原文）：hello-loop dev 页（src/app/dev/hello-loop-entry.ts）曾需要一份
 *   dev-only 摆位（原 frameDemoView，对准「战场左上角 1000×760」）才能让点亮的单位入镜 ——
 *   它框的是 unit-registry 最初的落位口径（773bdd3f：`x = bounds.x + SPAWN_MARGIN + col*GAP`，
 *   4 个种子单位落在 x=96/192/288/384、y=96 一带），而单位在 v3.9（task_026）起改从战场
 *   中心左右交替铺开（a012679 时期注释原文即有「落位起点相对战场边缘的内缩量」口径已被
 *   中心铺开取代）。开局机位则始终是战场正中：CameraController 默认初态与 overviewPose /
 *   sceneInitialPose 的中心都是战场中心。落位与机位**各自内联同一公式但契约无出处**，
 *   dev 页的摆位框住的是早已废弃的旧落位区 —— 权宜摆位因此失去存在理由。
 *
 * 收口（本单）：中心上收为 camera 侧唯一事实 `boundsCenter`（camera-math.ts）：
 *   - 开局机位：CameraController 默认初态与 overviewPose（⇒ sceneInitialPose / ESC 归位）都取它；
 *   - 落位起点：unit-registry 的 nextSpawnPosition 网格原点取它；
 *   - dev 页删除摆位与调用（含 TODO 标记），首批单位不摆位即在初始全景画面内。
 *
 * 为什么这样钉：落位与机位分属两个模块（objects × camera），Phase 1 起两处各自内联
 *   `bounds.x + bounds.width / 2`，数值碰巧一致但无契约 —— 钉「同一函数出同一中心」，
 *   未来任一侧改口径（换边界、改机位策略）时这条测试会先红，不会漂到肉眼才发现问题。
 *
 * @jest-environment node
 */

import { WORLD_BOUNDS } from '../../core/types';
import {
  boundsCenter,
  CameraController,
  DEFAULT_WORLD_BOUNDS,
  DEFAULT_ZOOM_LIMITS,
  overviewPose,
  sceneInitialPose,
  type Viewport,
} from '../camera';
import { UnitRegistry } from '../objects/unit-registry';

/** 常用桌面视口（与 battlefield-initial-camera.test.ts 同一份尺寸口径）。 */
const VIEWPORT: Viewport = { width: 1200, height: 750 };

/** Phaser 相机的最小替身（结构类型，node 下可写）。 */
function fakeCamera(viewport: Viewport): {
  scrollX: number;
  scrollY: number;
  width: number;
  height: number;
  zoom: number;
} {
  return { scrollX: 0, scrollY: 0, width: viewport.width, height: viewport.height, zoom: 1 };
}

/** Phaser worldView 公式（同 battlefield-initial-camera.test.ts 的换算口径）。 */
function worldViewOf(camera: { scrollX: number; scrollY: number; width: number; height: number; zoom: number }): {
  x: number;
  y: number;
  width: number;
  height: number;
} {
  const midX = camera.scrollX + camera.width * 0.5;
  const midY = camera.scrollY + camera.height * 0.5;
  const displayWidth = camera.width / camera.zoom;
  const displayHeight = camera.height / camera.zoom;
  return {
    x: midX - displayWidth / 2,
    y: midY - displayHeight / 2,
    width: displayWidth,
    height: displayHeight,
  };
}

function contains(
  view: { x: number; y: number; width: number; height: number },
  point: { x: number; y: number }
): boolean {
  return (
    point.x >= view.x &&
    point.x <= view.x + view.width &&
    point.y >= view.y &&
    point.y <= view.y + view.height
  );
}

describe('唯一事实：boundsCenter（camera-math）', () => {
  test('默认边界下 = (1600, 1200)，即战场正中', () => {
    expect(boundsCenter()).toEqual({ x: 1600, y: 1200 });
    expect(boundsCenter(DEFAULT_WORLD_BOUNDS)).toEqual({ x: 1600, y: 1200 });
  });

  test('任意边界取左上角加半宽半高；默认参数可省（单参调用即可）', () => {
    expect(boundsCenter({ x: 100, y: 60, width: 200, height: 80 })).toEqual({ x: 200, y: 100 });
  });
});

describe('开局机位中心 = boundsCenter（camera 侧消费点）', () => {
  test('overviewPose / sceneInitialPose 的中心就是 boundsCenter（全景钳制不位移它）', () => {
    const pose = overviewPose(VIEWPORT, DEFAULT_WORLD_BOUNDS);
    expect(pose.center).toEqual(boundsCenter(DEFAULT_WORLD_BOUNDS));

    const initial = sceneInitialPose(VIEWPORT, DEFAULT_WORLD_BOUNDS);
    expect(initial).not.toBeNull();
    expect(initial?.center).toEqual(boundsCenter(DEFAULT_WORLD_BOUNDS));
  });

  test('CameraController 默认初态（不传 initial）的中心也是 boundsCenter', () => {
    const camera = fakeCamera(VIEWPORT);
    const controller = new CameraController(camera, {
      viewport: () => VIEWPORT,
      worldBounds: DEFAULT_WORLD_BOUNDS,
    });
    expect(controller.current.center).toEqual(boundsCenter(DEFAULT_WORLD_BOUNDS));
    // 1200×750 视口 < 战场 3200×2400 ⇒ 钳制区间非退化，中心不被钳制位移
    expect(camera.zoom).toBe(1);
  });
});

describe('落位起点网格原点 = boundsCenter（world 侧消费点）', () => {
  test('默认边界：0 号单位正好落在 boundsCenter', () => {
    const registry = new UnitRegistry({ worldBounds: DEFAULT_WORLD_BOUNDS });
    registry.sync([{ id: 'u1', name: 'u1', status: 'idle', missionId: null, power: 1 }]);
    expect(registry.get('u1')?.position).toEqual(boundsCenter(DEFAULT_WORLD_BOUNDS));
  });

  test('自定义边界同样对齐（对齐是契约，不是默认数值的巧合）', () => {
    const bounds = { x: 40, y: 80, width: 1200, height: 900 };
    const registry = new UnitRegistry({ worldBounds: bounds });
    registry.sync([{ id: 'u1', name: 'u1', status: 'idle', missionId: null, power: 1 }]);
    expect(registry.get('u1')?.position).toEqual(boundsCenter(bounds));
  });

  test('首批 4 个种子单位（hello-loop SEED_UNITS 口径）全部落在以 boundsCenter 为轴的 ±96px 网格上', () => {
    const registry = new UnitRegistry({ worldBounds: DEFAULT_WORLD_BOUNDS });
    registry.sync([
      { id: 'u-neo', name: 'Neo', status: 'idle', missionId: null, power: 3 },
      { id: 'u-trinity', name: 'Trinity', status: 'busy', missionId: null, power: 5 },
      { id: 'u-morpheus', name: 'Morpheus', status: 'idle', missionId: null, power: 4 },
      { id: 'u-cipher', name: 'Cipher', status: 'error', missionId: null, power: 1 },
    ]);
    const center = boundsCenter(DEFAULT_WORLD_BOUNDS);
    // 0 号在中心；左右交替且每两个单位换一行（registry 的 distance/direction/layer 公式）
    const expected = [
      { x: center.x, y: center.y },
      { x: center.x - 96, y: center.y },
      { x: center.x + 96, y: center.y + 96 },
      { x: center.x - 192, y: center.y + 96 },
    ];
    const ids = ['u-neo', 'u-trinity', 'u-morpheus', 'u-cipher'];
    expected.forEach((point, index) => {
      expect(registry.get(ids[index])?.position).toEqual(point);
    });
  });
});

describe('验收主诉：首批单位不摆位即在开局机位画面内（前后对照）', () => {
  test('初始全景（sceneInitialPose）的世界视口装下全部首批单位；对照修复前口径（zoom=1 世界正中）同样装下', () => {
    const registry = new UnitRegistry({ worldBounds: DEFAULT_WORLD_BOUNDS });
    registry.sync([
      { id: 'u-neo', name: 'Neo', status: 'idle', missionId: null, power: 3 },
      { id: 'u-trinity', name: 'Trinity', status: 'busy', missionId: null, power: 5 },
      { id: 'u-morpheus', name: 'Morpheus', status: 'idle', missionId: null, power: 4 },
      { id: 'u-cipher', name: 'Cipher', status: 'error', missionId: null, power: 1 },
    ]);
    const positions = registry.list().map((object) => ({ ...object.position }));

    // 开局机位 = 初始全景（场景 create() 装配的真实口径）
    const camera = fakeCamera(VIEWPORT);
    new CameraController(camera, {
      viewport: () => VIEWPORT,
      worldBounds: DEFAULT_WORLD_BOUNDS,
      initial: sceneInitialPose(VIEWPORT, DEFAULT_WORLD_BOUNDS) ?? undefined,
    });
    const view = worldViewOf(camera);
    for (const point of positions) expect(contains(view, point)).toBe(true);

    // 对照组：修复前的开局机位口径（zoom=1、中心=战场正中）—— 单位此时也已在画面内，
    // 说明 dev 页摆位真正遮蔽的不是「机位 vs 落位」差，而是早已废弃的左上角旧落位记忆。
    const legacyCamera = fakeCamera(VIEWPORT);
    new CameraController(legacyCamera, {
      viewport: () => VIEWPORT,
      worldBounds: DEFAULT_WORLD_BOUNDS,
    });
    const legacyView = worldViewOf(legacyCamera);
    for (const point of positions) expect(contains(legacyView, point)).toBe(true);
  });

  test('对照锚点：旧落位口径的首批单位（x=96..384, y=96）在 zoom=1 开局机位下不在画面内（SPEC 的「画面外」实证）', () => {
    // 复刻 773bdd3f 的旧公式（旧公式里 margin/gap/中心行列为字面量推导，无共享事实）。
    const margin = 96;
    const gap = 96;
    const legacy = Array.from({ length: 4 }, (_, index) => ({
      x: DEFAULT_WORLD_BOUNDS.x + margin + index * gap,
      y: DEFAULT_WORLD_BOUNDS.y + margin,
    }));
    expect(legacy[0]).toEqual({ x: 96, y: 96 });
    expect(legacy[3]).toEqual({ x: 384, y: 96 });

    const camera = fakeCamera(VIEWPORT);
    new CameraController(camera, {
      viewport: () => VIEWPORT,
      worldBounds: DEFAULT_WORLD_BOUNDS,
    });
    const view = worldViewOf(camera);
    for (const point of legacy) expect(contains(view, point)).toBe(false);
  });
});

describe('源码钉桩：摆位已从 dev 页删净（含 TODO 标记）', () => {
  const fs = require('node:fs') as typeof import('node:fs');
  const path = require('node:path') as typeof import('node:path');
  const source = fs.readFileSync(path.join(__dirname, '..', '..', 'app', 'dev', 'hello-loop-entry.ts'), 'utf-8');

  test('frameDemoView / DEMO_VIEW_AREA 的定义与调用全仓（dev 页）无残留', () => {
    expect(source).not.toMatch(/frameDemoView|DEMO_VIEW_AREA/);
  });

  test('TODO(v3.Phase2) 缺口标记一并清除', () => {
    expect(source).not.toMatch(/TODO\(/);
  });

  test('dev 页不再触碰相机（摆位职责已还给 world）', () => {
    expect(source).not.toMatch(/cameras\.main|centerOn|setZoom|getScene\(/);
    expect(source).not.toMatch(/Phaser\.Scale\.Events\.RESIZE/);
  });

  test('world 侧收口痕迹在位：registry 走 boundsCenter，camera 事实源已导出', () => {
    const registrySource = fs.readFileSync(
      path.join(__dirname, '..', 'objects', 'unit-registry.ts'),
      'utf-8'
    );
    expect(registrySource).toMatch(/import \{ boundsCenter, DEFAULT_WORLD_BOUNDS \} from '\.\.\/camera\/camera-math';/);
    expect(registrySource).toMatch(/const center = boundsCenter\(this\.worldBounds\)/);
  });
});

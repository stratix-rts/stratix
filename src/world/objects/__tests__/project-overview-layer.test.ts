/**
 * @jest-environment node
 */

jest.mock('phaser', () => ({ __esModule: true, default: {} }));

import * as fs from 'fs';
import * as path from 'path';

import type Phaser from 'phaser';

import type { AtlasUnitStatus, AtlasUnitSummary } from '../../../core/project/atlas-projection';
import type { ProjectOverviewItem } from '../../bridge/bus-adapter';
import { truncateProjectName } from '../../camera/project-overview-layout';
import { PROJECT_MARKER_SIZE } from '../../camera/project-overview-marker';
import { VISUAL_PALETTE, WORLD_PALETTE } from '../../theme';
import { NAMETAG_STYLE } from '../unit-presence';
import { canEnterProject, ProjectOverviewLayer, projectOverviewStatusLines } from '../project-overview-layer';

/** 假文字的样式：生产代码传给 `scene.add.text` 的那一份，原样存下来给断言用。 */
interface FakeTextStyle {
  readonly fontFamily?: string;
  readonly fontSize?: string;
  readonly color?: string;
  readonly resolution?: number;
}

/**
 * 假文字的排版宽度（@since task_223 / S4b）：按等宽字式估算 —— ASCII（含空格 / 「·」/「…」）0.6em，
 * 其余（CJK 等）1em。生产代码的截断量的是真实 `text.width`；假对象得给得出一个确定的数，
 * 「超宽就截」的用例才钉得住。
 */
function fakeTextWidth(text: string, fontSize: number): number {
  return Array.from(text).reduce(
    (sum, character) => sum + (character.charCodeAt(0) < 0x3000 ? 0.6 : 1) * fontSize,
    0,
  );
}

class FakeGraphics {
  readonly borders: Array<{ width: number; color: number }> = [];
  /** fillStyle 的记录（底板的不透明填充在这里查）。 */
  readonly fills: Array<{ color: number; alpha: number }> = [];
  /** fillRoundedRect / strokeRoundedRect 的记录；stroke 的颜色取最近一次 lineStyle。 */
  readonly roundedRects: Array<{
    readonly x: number; readonly y: number; readonly width: number; readonly height: number;
    readonly radius: number; readonly color: number; readonly kind: 'fill' | 'stroke';
  }> = [];
  readonly rects: Array<{
    readonly x: number; readonly y: number; readonly width: number; readonly height: number; readonly color: number;
  }> = [];
  readonly circles: Array<{ readonly x: number; readonly y: number; readonly radius: number; readonly color: number }> = [];
  destroyed = false;
  private fillColor = 0;
  private strokeColor = 0;

  fillStyle(color: number, alpha = 1): this {
    this.fillColor = color;
    this.fills.push({ color, alpha });
    return this;
  }
  fillRoundedRect(x: number, y: number, width: number, height: number, radius: number): this {
    this.roundedRects.push({ x, y, width, height, radius, color: this.fillColor, kind: 'fill' });
    return this;
  }
  fillRect(x: number, y: number, width: number, height: number): this {
    this.rects.push({ x, y, width, height, color: this.fillColor });
    return this;
  }
  fillCircle(x: number, y: number, radius: number): this {
    this.circles.push({ x, y, radius, color: this.fillColor });
    return this;
  }
  lineStyle(width: number, color: number): this {
    this.borders.push({ width, color });
    this.strokeColor = color;
    return this;
  }
  strokeRoundedRect(x: number, y: number, width: number, height: number, radius: number): this {
    this.roundedRects.push({ x, y, width, height, radius, color: this.strokeColor, kind: 'stroke' });
    return this;
  }
  destroy(): void { this.destroyed = true; }
}

class FakeText {
  text: string;
  x: number;
  y: number;
  originX = 0;
  originY = 0;
  visible = true;
  destroyed = false;

  constructor(x: number, y: number, text: string, readonly style: FakeTextStyle = {}) {
    this.x = x;
    this.y = y;
    this.text = text;
  }

  get fontSize(): number {
    return Number.parseFloat(this.style.fontSize ?? '0');
  }

  get width(): number {
    return fakeTextWidth(this.text, this.fontSize);
  }

  setText(text: string): this { this.text = text; return this; }
  setPosition(x: number, y: number): this { this.x = x; this.y = y; return this; }
  setOrigin(x = 0.5, y = x): this { this.originX = x; this.originY = y; return this; }
  setDepth(): this { return this; }
  setVisible(visible: boolean): this { this.visible = visible; return this; }
  destroy(): void { this.destroyed = true; }
}

class FakeContainer {
  visible = true;
  destroyed = false;
  scaleX = 1;
  scaleY = 1;

  constructor(readonly x: number, readonly y: number, readonly children: unknown[]) {}

  setScale(x: number, y = x): this { this.scaleX = x; this.scaleY = y; return this; }
  setDepth(): this { return this; }
  setVisible(visible: boolean): this { this.visible = visible; return this; }
  destroy(): void {
    this.destroyed = true;
    for (const child of this.children) (child as FakeGraphics | FakeText).destroy();
  }
}

/** 假相机（@since task_223 / S4c）：`worldView` = 相机实际看到的世界矩形（世界坐标）；平移用例直接改它。 */
interface FakeCamera {
  width: number;
  height: number;
  worldView: { x: number; y: number; width: number; height: number };
}

function fakeScene(camera?: FakeCamera) {
  const containers: FakeContainer[] = [];
  const texts: FakeText[] = [];
  const graphics: FakeGraphics[] = [];
  const scene = {
    add: {
      graphics: () => {
        const object = new FakeGraphics();
        graphics.push(object);
        return object;
      },
      text: (x: number, y: number, text: string, style: FakeTextStyle) => {
        const object = new FakeText(x, y, text, style);
        texts.push(object);
        return object;
      },
      container: (x: number, y: number, children: unknown[]) => {
        const object = new FakeContainer(x, y, children);
        containers.push(object);
        return object;
      },
    },
    // 给了相机就挂上（S4c：层读 `cameras.main.worldView` 当排版边界）；
    // 不给 ⇒ 假场景没有 cameras，走「拿不到相机 ⇒ 世界边界 × zoom」的退路（既有用例全部走这条）
    ...(camera === undefined ? {} : { cameras: { main: camera } }),
  };
  return { scene: scene as unknown as Phaser.Scene, containers, texts, graphics };
}

function item(patch: Partial<ProjectOverviewItem> = {}): ProjectOverviewItem {
  return {
    instanceId: 'wsp_alpha',
    projectName: 'Alpha',
    current: false,
    archived: false,
    active: true,
    activeTaskCount: 2,
    // 非当前副本（current: false）走的是缓存摘要那条路：缓存里没有这两项 ⇒ 未知（null），不填 0
    queuedTaskCount: null,
    unitStatusCounts: null,
    // 同理（task_223 / S4a）：缓存摘要没有单位明细、没有异常分项 ⇒ 未知（null）
    units: null,
    anomalyLabels: null,
    hasAnomaly: false,
    directoryMissing: false,
    ...patch,
  };
}

const BOUNDS = { x: 0, y: 0, width: 3200, height: 2400 };

test('当前项目使用既有主色粗描边，摘要展示真实值', () => {
  // task_223 / S4b：旧两行摘要由项目标记 2.0 的槽位替代（合同 B），期望文案按父会话裁决更新。
  const { scene, containers, texts } = fakeScene();
  const layer = new ProjectOverviewLayer(scene, BOUNDS);
  layer.sync([item({ current: true })]);

  const graphics = containers[0].children[0] as FakeGraphics;
  expect(graphics.borders).toEqual([{ width: 6, color: WORLD_PALETTE.unit }]);
  expect(texts.map((text) => text.text)).toEqual([
    'Alpha',
    '在办 2',
    '待办 —',
    '目录 正常 · 点击进入 · 待办 未记录',
  ]);
  layer.destroy();
});

test('空清单显示暂无项目；未收到清单不冒充空态', () => {
  const { scene, texts } = fakeScene();
  const layer = new ProjectOverviewLayer(scene, BOUNDS);
  layer.sync(null);
  expect(layer.empty).toBe(false);
  expect(texts).toHaveLength(0);

  layer.sync([]);
  expect(layer.empty).toBe(true);
  expect(layer.markerCount).toBe(0);
  expect(texts.map((text) => text.text)).toEqual(['暂无项目']);
  layer.destroy();
});

test('归档与目录丢失明示且不可进入；缺失摘要显示未知', () => {
  const archived = item({ archived: true, active: null, activeTaskCount: null, hasAnomaly: null });
  const missing = item({ directoryMissing: true, hasAnomaly: true });
  expect(canEnterProject(archived)).toBe(false);
  expect(canEnterProject(missing)).toBe(false);
  expect(projectOverviewStatusLines(archived)).toEqual([
    '活跃 未知 · 在办 未知 · 异常 未知',
    '目录 正常 · 已归档 · 不可进入',
  ]);
  expect(projectOverviewStatusLines(missing)[1]).toBe('目录 丢失 · 不可进入');
  expect(canEnterProject(item())).toBe(true);
});

test('隐藏后命中失效；隐藏期间同步不会抢回可见性', () => {
  const { scene, containers } = fakeScene();
  const layer = new ProjectOverviewLayer(scene, BOUNDS);
  layer.sync([item()]);
  expect(layer.hitTest(1600, 1200)?.instanceId).toBe('wsp_alpha');

  layer.setVisible(false);
  expect(layer.visible).toBe(false);
  expect(containers[0].visible).toBe(false);
  expect(layer.hitTest(1600, 1200)).toBeNull();

  layer.sync([item({ projectName: ' renamed ' })]);
  expect(containers[1].visible).toBe(false);
  layer.setVisible(true);
  expect(containers[1].visible).toBe(true);
  layer.destroy();
  expect(containers[1].destroyed).toBe(true);
});

// ═══════════════════ 以下为 task_223 / S4b（项目标记 2.0 落到画布）追加 ═══════════════════

const STATUS_COLORS: Readonly<Record<AtlasUnitStatus, AtlasUnitSummary['statusColor']>> = {
  idle: 'gray',
  executing: 'green',
  failed: 'red',
  completed: 'blue',
  offline: 'dark',
};

/** NAMETAG_STYLE.lvColor（#9aa3b2）的数字色 —— 写死数值，不借被测代码的换算。 */
const LV_COLOR = 0x9aa3b2;

function unit(id: string, status: AtlasUnitStatus): AtlasUnitSummary {
  return { id, name: id, status, statusColor: STATUS_COLORS[status], queuedTaskCount: 0 };
}

function graphicsOf(container: FakeContainer): FakeGraphics[] {
  return container.children.filter((child): child is FakeGraphics => child instanceof FakeGraphics);
}

function textsOf(container: FakeContainer): FakeText[] {
  return container.children.filter((child): child is FakeText => child instanceof FakeText);
}

/** 卡片的屏幕尺寸：底板（容器第 0 个子对象）那一笔圆角矩形。 */
function cardSizeOf(container: FakeContainer): { width: number; height: number } {
  const plate = container.children[0] as FakeGraphics;
  const { width, height } = plate.roundedRects[0];
  return { width, height };
}

/** 文字的断言视图（按容器里的叠放顺序）。 */
function viewOf(text: FakeText): unknown {
  return {
    text: text.text,
    x: text.x,
    y: text.y,
    fontSize: text.fontSize,
    color: text.style.color,
    origin: [text.originX, text.originY],
  };
}

/** 「按字符截断补 …」的规格：确实截短了、是原文前缀 + 「…」、放得进上限。 */
function expectTruncatedTo(text: FakeText, fullText: string, maxWidth: number): void {
  expect(text.text).not.toBe(fullText);
  const body = Array.from(text.text);
  expect(body[body.length - 1]).toBe('…');
  const kept = body.slice(0, -1).join('');
  expect(fullText.startsWith(kept)).toBe(true);
  expect(kept.endsWith(' ')).toBe(false);
  expect(text.width).toBeLessThanOrEqual(maxWidth);
}

/** 逐个数比浮点（槽位乘 k = 0.9 之后难免有末位误差，不用 toEqual 硬比）。 */
function expectCloseTo(actual: readonly number[], expected: readonly number[], digits = 6): void {
  expect(actual).toHaveLength(expected.length);
  actual.forEach((value, index) => expect(value).toBeCloseTo(expected[index], digits));
}

test('S4b：zoom = 1 —— 卡片按屏幕像素落在世界正中，容器不缩放，hitTest 吃世界坐标', () => {
  const { scene, containers } = fakeScene();
  const layer = new ProjectOverviewLayer(scene, BOUNDS);
  layer.sync([item()]);

  expect(containers).toHaveLength(1);
  // 3200×2400 的世界正中放一张 320×120 ⇒ 左上角 (1440, 1140)
  expect(cardSizeOf(containers[0])).toEqual({ width: 320, height: 120 });
  expect([containers[0].x, containers[0].y]).toEqual([1440, 1140]);
  expect([containers[0].scaleX, containers[0].scaleY]).toEqual([1, 1]);

  expect(layer.hitTest(1440, 1140)?.instanceId).toBe('wsp_alpha');
  expect(layer.hitTest(1760, 1260)?.instanceId).toBe('wsp_alpha');
  expect(layer.hitTest(1600, 1200)?.instanceId).toBe('wsp_alpha');
  expect(layer.hitTest(1439, 1200)).toBeNull();
  expect(layer.hitTest(1600, 1261)).toBeNull();
  layer.destroy();
});

test('S4b：setCameraZoom(0.25) —— 屏幕尺寸不变：世界宽度 = 屏幕宽 / 0.25、容器放大 4 倍、命中跟着换算', () => {
  const { scene, containers } = fakeScene();
  const layer = new ProjectOverviewLayer(scene, BOUNDS);
  layer.sync([item()]);
  const before = cardSizeOf(containers[0]);

  layer.setCameraZoom(0.25);

  expect(containers).toHaveLength(2);
  const card = containers[1];
  // 镜头缩了，卡片在屏幕上多大还是多大
  expect(cardSizeOf(card)).toEqual(before);
  // 世界宽度 = 屏幕宽 / zoom = 320 / 0.25 = 1280
  expect(cardSizeOf(card).width / 0.25).toBe(1280);
  expect([card.scaleX, card.scaleY]).toEqual([4, 4]);
  // 屏幕边界 800×600 的正中 ⇒ 屏幕 (240, 240) ⇒ 世界 (960, 960)
  expect([card.x, card.y]).toEqual([960, 960]);
  // 命中区（世界坐标）= 宽 1280 × 高 480：四条边都以内、出界一线就不算
  expect(layer.hitTest(960, 960)?.instanceId).toBe('wsp_alpha');
  expect(layer.hitTest(960 + 640, 960 + 240)?.instanceId).toBe('wsp_alpha');
  expect(layer.hitTest(960 + 1280, 960 + 480)?.instanceId).toBe('wsp_alpha');
  expect(layer.hitTest(960 + 1280 + 0.001, 960 + 240)).toBeNull();
  expect(layer.hitTest(960 - 0.001, 960 + 240)).toBeNull();
  expect(layer.hitTest(960 + 640, 960 + 480 + 0.001)).toBeNull();
  expect(layer.hitTest(960 + 640, 960 - 0.001)).toBeNull();
  // 卡内的字仍是屏幕像素（没有跟着 zoom 变小）
  expect(textsOf(card).map((text) => text.fontSize)).toEqual([18, 13, 13, 12]);
  layer.destroy();
});

test('S4b：setCameraZoom 忽略 0 / 负数 / NaN / Infinity；与当前值相差 ≤ 0.002 不重画', () => {
  const { scene, containers } = fakeScene();
  const layer = new ProjectOverviewLayer(scene, BOUNDS);
  layer.sync([item()]);
  expect(containers).toHaveLength(1);

  for (const invalid of [0, -1, -0.5, NaN, Infinity, -Infinity]) layer.setCameraZoom(invalid);
  // 没变、以及只差一点点：都不重画（add.container 的调用次数不增加）
  layer.setCameraZoom(1);
  layer.setCameraZoom(1.0015);
  layer.setCameraZoom(0.9985);
  expect(containers).toHaveLength(1);

  // 被忽略的那些没有偷偷改掉「当前值」：下一次真变化仍按与 1 的差来判
  layer.setCameraZoom(1.0025);
  expect(containers).toHaveLength(2);
  expect(containers[1].scaleX).toBeCloseTo(1 / 1.0025, 10);
  // 「当前值」现在是 1.0025：与它相差 ≤ 0.002 的照旧不重画，超过了才重画
  layer.setCameraZoom(1.004);
  expect(containers).toHaveLength(2);
  layer.setCameraZoom(1.005);
  expect(containers).toHaveLength(3);
  expect(containers[2].scaleX).toBeCloseTo(1 / 1.005, 10);
  layer.destroy();
});

test('S4b：层不可见时 setCameraZoom 只记下不重画，setVisible(true) 之后才重画一次', () => {
  const { scene, containers } = fakeScene();
  const layer = new ProjectOverviewLayer(scene, BOUNDS);
  layer.sync([item()]);
  layer.setVisible(false);
  expect(containers).toHaveLength(1);

  layer.setCameraZoom(0.25);
  layer.setCameraZoom(0.5);
  expect(containers).toHaveLength(1);

  layer.setVisible(true);
  expect(containers).toHaveLength(2);
  // 按最新一次的 zoom（0.5）重画，不是中间那次；重画出来的卡片是可见的
  expect([containers[1].scaleX, containers[1].visible]).toEqual([2, true]);
  // 屏幕边界 1600×1200 的正中 ⇒ 屏幕 (640, 540) ⇒ 世界 (1280, 1080)，宽 640 × 高 240
  expect(layer.hitTest(1280, 1080)?.instanceId).toBe('wsp_alpha');
  expect(layer.hitTest(1920, 1320)?.instanceId).toBe('wsp_alpha');
  expect(layer.hitTest(1920 + 0.001, 1200)).toBeNull();

  // zoom 没再变 ⇒ 再隐藏再显示不重复重画
  layer.setVisible(false);
  layer.setVisible(true);
  expect(containers).toHaveLength(2);

  // 隐藏期间镜头变过、但隐藏期间又 sync 过 ⇒ 那次 sync 已按新 zoom 画好，显示时不重复重画
  layer.setVisible(false);
  layer.setCameraZoom(0.25);
  layer.sync([item({ projectName: 'Beta' })]);
  layer.setVisible(true);
  expect(containers).toHaveLength(3);
  expect(containers[2].scaleX).toBe(4);
  expect(containers[2].visible).toBe(true);
  layer.destroy();
});

test('S4b：sync(null) 之后 markerCount === 0 且 hitTest 返回 null；此后喂 zoom 也不冒充出卡片', () => {
  const { scene, containers, texts } = fakeScene();
  const layer = new ProjectOverviewLayer(scene, BOUNDS);
  layer.sync([item()]);

  layer.sync(null);
  expect(layer.markerCount).toBe(0);
  expect(layer.empty).toBe(false);
  expect(layer.hitTest(1600, 1200)).toBeNull();
  expect(containers[0].destroyed).toBe(true);
  expect(texts.every((text) => text.destroyed)).toBe(true);

  const created = texts.length;
  layer.setCameraZoom(0.25);
  expect(containers).toHaveLength(1);
  expect(texts).toHaveLength(created);
  expect(layer.markerCount).toBe(0);
  layer.destroy();
});

test('S4b：场景把镜头缩放喂给标记层 —— onChange 里补一声，构造后补初始位姿', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', '..', 'scenes', 'BattlefieldScene.ts'), 'utf8');
  const onChangeStart = source.indexOf('onChange: (pose) => {');
  expect(onChangeStart).toBeGreaterThan(-1);
  const onChangeBody = source.slice(onChangeStart, source.indexOf('},', onChangeStart));
  expect(onChangeBody).toContain('this.projectOverviewLayer?.setCameraZoom(pose.zoom)');
  // 初始位姿不回调 onChange：不补这一声，首帧就会按 zoom = 1 排版
  expect(source).toContain(
    'this.projectOverviewLayer = new ProjectOverviewLayer(this, DEFAULT_WORLD_BOUNDS);\n'
    + '    this.projectOverviewLayer.setCameraZoom(this.view.current.zoom);',
  );
});

test('S4b：当前副本的完整形态 —— 槽位表逐项（底板 / 竖条 / 标题 / 异常胶囊 / 两颗胶囊 / 点阵 / +N / 底部行）', () => {
  const { scene, containers, texts } = fakeScene();
  const layer = new ProjectOverviewLayer(scene, BOUNDS);
  layer.sync([item({
    current: true,
    activeTaskCount: 4,
    queuedTaskCount: 0,
    units: [
      unit('u_1', 'idle'), unit('u_2', 'completed'), unit('u_3', 'executing'), unit('u_4', 'offline'),
      unit('u_5', 'executing'), unit('u_6', 'idle'), unit('u_7', 'failed'), unit('u_8', 'idle'),
      unit('u_9', 'completed'), unit('u_10', 'offline'),
    ],
    anomalyLabels: ['待审批'],
    hasAnomaly: true,
  })]);

  const [plate, strip, anomalyCapsule, activeCapsule, queuedCapsule, dots] = graphicsOf(containers[0]);
  // 底板：圆角 12、底色完全不透明、当前副本 6px 主色描边
  expect(plate.roundedRects).toEqual([
    { x: 0, y: 0, width: 320, height: 120, radius: 12, color: WORLD_PALETTE.background, kind: 'fill' },
    { x: 0, y: 0, width: 320, height: 120, radius: 12, color: WORLD_PALETTE.unit, kind: 'stroke' },
  ]);
  expect(plate.borders).toEqual([{ width: 6, color: WORLD_PALETTE.unit }]);
  expect(plate.fills).toEqual([{ color: WORLD_PALETTE.background, alpha: 1 }]);
  // 活跃竖条：x=12 y=12 宽 6 高 = 卡高 − 24
  expect(strip.rects).toEqual([{ x: 12, y: 12, width: 6, height: 96, color: WORLD_PALETTE.unit }]);
  // 异常胶囊「待审批」：文字宽 36 + 16 = 52、右缘离卡右边 12；高 22、y=11、圆角 11；红描边
  expect(anomalyCapsule.roundedRects).toEqual([
    { x: 320 - 12 - 52, y: 11, width: 52, height: 22, radius: 11, color: WORLD_PALETTE.danger, kind: 'stroke' },
  ]);
  expect(anomalyCapsule.borders[0].color).toBe(WORLD_PALETTE.danger);
  expect(anomalyCapsule.borders[0].width).toBe(1.5);
  expect(textsOf(containers[0])[1].style.color).toBe(VISUAL_PALETTE.danger);
  // 在办 / 待办胶囊：64×28、圆角 14；描边宽 1.5，在办紫、待办暗
  expect(activeCapsule.roundedRects).toEqual([
    { x: 24, y: 52, width: 64, height: 28, radius: 14, color: WORLD_PALETTE.accent, kind: 'stroke' },
  ]);
  expect(activeCapsule.borders).toEqual([{ width: 1.5, color: WORLD_PALETTE.accent }]);
  expect(queuedCapsule.roundedRects).toEqual([
    { x: 96, y: 52, width: 64, height: 28, radius: 14, color: WORLD_PALETTE.grid, kind: 'stroke' },
  ]);
  expect(queuedCapsule.borders).toEqual([{ width: 1.5, color: WORLD_PALETTE.grid }]);
  // 胶囊只描边、不填充
  expect([anomalyCapsule.fills, activeCapsule.fills, queuedCapsule.fills]).toEqual([[], [], []]);
  // 点阵：起点 176、圆心行 66、直径 10、圆心距 14；最多 8 个，优先级 executing → failed → idle → completed
  expect(dots.circles).toEqual([
    { x: 181, y: 66, radius: 5, color: WORLD_PALETTE.success },
    { x: 195, y: 66, radius: 5, color: WORLD_PALETTE.success },
    { x: 209, y: 66, radius: 5, color: WORLD_PALETTE.danger },
    { x: 223, y: 66, radius: 5, color: LV_COLOR },
    { x: 237, y: 66, radius: 5, color: LV_COLOR },
    { x: 251, y: 66, radius: 5, color: LV_COLOR },
    { x: 265, y: 66, radius: 5, color: WORLD_PALETTE.unit },
    { x: 279, y: 66, radius: 5, color: WORLD_PALETTE.unit },
  ]);
  expect(dots.fills.map((fill) => fill.alpha)).toEqual(Array.from({ length: 8 }, () => 1));

  expect(textsOf(containers[0]).map(viewOf)).toEqual([
    { text: 'Alpha', x: 24, y: 12, fontSize: 18, color: VISUAL_PALETTE.unit, origin: [0, 0] },
    { text: '待审批', x: 320 - 12 - 26, y: 22, fontSize: 12, color: VISUAL_PALETTE.danger, origin: [0.5, 0.5] },
    { text: '在办 4', x: 56, y: 66, fontSize: 13, color: NAMETAG_STYLE.nameColor, origin: [0.5, 0.5] },
    // 待办 = 0：胶囊照画，数字用暗色（0 不隐藏，也不冒充未知）
    { text: '待办 0', x: 128, y: 66, fontSize: 13, color: NAMETAG_STYLE.lvColor, origin: [0.5, 0.5] },
    // 「+2」紧跟最后一个点右侧 4px、圆心行对齐
    { text: '+2', x: 288, y: 66, fontSize: 12, color: NAMETAG_STYLE.lvColor, origin: [0, 0.5] },
    { text: '目录 正常 · 点击进入', x: 24, y: 90, fontSize: 12, color: VISUAL_PALETTE.accent, origin: [0, 0] },
  ]);
  // 六类槽位一样不少，且没有多画
  expect(texts).toHaveLength(6);
  layer.destroy();
});

test('S4b：未知态照实画 —— 非当前副本不把 null 洗成 0 / 否 / 无异常', () => {
  const { scene, containers } = fakeScene();
  const layer = new ProjectOverviewLayer(scene, BOUNDS);
  // 有缓存摘要：活跃 / 在办已知，待办 / 单位 / 异常分项未知
  layer.sync([item()]);
  const cached = containers[0];
  // 底板 / 竖条 / 在办胶囊 / 待办胶囊 —— 没有异常胶囊、没有点阵
  expect(graphicsOf(cached)).toHaveLength(4);
  expect(graphicsOf(cached)[0].borders).toEqual([{ width: 2, color: WORLD_PALETTE.accent }]);
  expect(graphicsOf(cached)[1].rects).toEqual([{ x: 12, y: 12, width: 6, height: 96, color: WORLD_PALETTE.unit }]);
  expect(textsOf(cached).map(viewOf)).toEqual([
    { text: 'Alpha', x: 24, y: 12, fontSize: 18, color: NAMETAG_STYLE.nameColor, origin: [0, 0] },
    { text: '在办 2', x: 56, y: 66, fontSize: 13, color: NAMETAG_STYLE.nameColor, origin: [0.5, 0.5] },
    { text: '待办 —', x: 128, y: 66, fontSize: 13, color: NAMETAG_STYLE.lvColor, origin: [0.5, 0.5] },
    { text: '目录 正常 · 点击进入 · 待办 未记录', x: 24, y: 90, fontSize: 12, color: VISUAL_PALETTE.accent, origin: [0, 0] },
  ]);
  layer.destroy();

  // 连缓存都没有：全未知 —— 汇总位未知 ⇒「异常 未知」；活跃未知 ⇒ 不画竖条；底部行三连未记录
  const second = fakeScene();
  const unknown = new ProjectOverviewLayer(second.scene, BOUNDS);
  unknown.sync([item({ active: null, activeTaskCount: null, hasAnomaly: null })]);
  const uncached = second.containers[0];
  expect(graphicsOf(uncached)).toHaveLength(4);
  expect(graphicsOf(uncached).flatMap((graphics) => graphics.rects)).toEqual([]);
  const texts = textsOf(uncached);
  expect(texts.map((text) => text.text)).toEqual([
    'Alpha', '异常 未知', '在办 —', '待办 —', '目录 正常 · 点击进入 · 活跃 · 在办 · 待办…',
  ]);
  expect(texts.slice(0, 4).map((text) => text.style.color)).toEqual([
    NAMETAG_STYLE.nameColor, VISUAL_PALETTE.danger, NAMETAG_STYLE.lvColor, NAMETAG_STYLE.lvColor,
  ]);
  // 异常胶囊「异常 未知」：文字宽 55.2 + 16 = 71.2
  expect(textsOf(uncached).at(0)?.text).toBe('Alpha');
  expect(textsOf(uncached).at(1)?.text).toBe('异常 未知');
  // 异常胶囊「异常 未知」：文字宽 55.2 + 16 = 71.2，右缘离卡右边 12
  // （活跃未知 ⇒ 不画竖条，所以这里第 2 个图形就是异常胶囊）
  const [uncachedPlate, anomalyCapsule] = graphicsOf(uncached);
  expect(uncachedPlate.borders[0].width).toBe(2);
  expectCloseTo(
    [anomalyCapsule.roundedRects[0].x, anomalyCapsule.roundedRects[0].width, anomalyCapsule.roundedRects[0].height],
    [320 - 12 - 71.2, 71.2, 22],
  );
  // 底部行超宽（304.8 > 卡宽 − 48 = 272）⇒ 按字符截断补「…」
  const bottom = textsOf(uncached)[4];
  expect(bottom.text).toBe('目录 正常 · 点击进入 · 活跃 · 在办 · 待办…');
  expectTruncatedTo(bottom, '目录 正常 · 点击进入 · 活跃 · 在办 · 待办 未记录', 272);
  unknown.destroy();
});

test('S4b：活跃项目超过 4 个 ⇒ 轻量形态（320×64）—— 保留在办 / 待办与异常信号', () => {
  const { scene, containers, texts } = fakeScene();
  const layer = new ProjectOverviewLayer(scene, BOUNDS);
  const light = ['a', 'b', 'c', 'd', 'e'].map((suffix) => item({
    instanceId: `wsp_${suffix}`,
    projectName: `项目${suffix}`,
    activeTaskCount: 0,
    queuedTaskCount: suffix === 'b' ? 3 : null,
    ...(suffix === 'a' ? { directoryMissing: true } : {}),
    ...(suffix === 'b' ? { hasAnomaly: true } : {}),
  }));
  layer.sync(light);

  expect(containers).toHaveLength(5);
  for (const container of containers) {
    expect(cardSizeOf(container)).toEqual(PROJECT_MARKER_SIZE.light.desktop);
    const graphics = graphicsOf(container);
    // 底板圆角 10；竖条 x=10 y=8 宽 6 高 = 卡高 − 16；在办 / 待办胶囊 64×22、圆角 11
    expect(graphics[0].roundedRects[0].radius).toBe(10);
    expect(graphics[0].borders).toHaveLength(1);
    expect(graphics[1].rects).toEqual([{ x: 10, y: 8, width: 6, height: 48, color: WORLD_PALETTE.unit }]);
    expect(graphics[2].roundedRects).toEqual([
      { x: 22, y: 34, width: 64, height: 22, radius: 11, color: WORLD_PALETTE.accent, kind: 'stroke' },
    ]);
    expect(graphics[2].borders).toEqual([{ width: 1.5, color: WORLD_PALETTE.accent }]);
    expect(graphics[3].roundedRects).toEqual([
      { x: 94, y: 34, width: 64, height: 22, radius: 11, color: WORLD_PALETTE.grid, kind: 'stroke' },
    ]);
    expect(graphics[3].borders).toEqual([{ width: 1.5, color: WORLD_PALETTE.grid }]);
    // 不画点阵 / 底部行；只有带异常的那个多一枚红点
    expect(graphics).toHaveLength(container === containers[1] ? 5 : 4);
  }
  // 目录丢失：标题后拼「 · 目录丢失」、红色；在办 0 用暗色，待办未知保留占位
  expect(textsOf(containers[0]).map(viewOf)).toEqual([
    { text: '项目a · 目录丢失', x: 22, y: 10, fontSize: 16, color: VISUAL_PALETTE.danger, origin: [0, 0] },
    { text: '在办 0', x: 54, y: 45, fontSize: 12, color: NAMETAG_STYLE.lvColor, origin: [0.5, 0.5] },
    { text: '待办 —', x: 126, y: 45, fontSize: 12, color: NAMETAG_STYLE.lvColor, origin: [0.5, 0.5] },
  ]);
  expect(graphicsOf(containers[0])[0].borders[0].color).toBe(WORLD_PALETTE.danger);
  // 异常：整卡红描边，红点直径 8，左上角 (320 − 12 − 8, 12)；待办数字不丢
  expect(graphicsOf(containers[1])[0].borders[0].color).toBe(WORLD_PALETTE.danger);
  expect(graphicsOf(containers[1])[4].circles).toEqual([{ x: 304, y: 16, radius: 4, color: WORLD_PALETTE.danger }]);
  expect(textsOf(containers[1]).map((text) => text.text)).toEqual(['项目b', '在办 0', '待办 3']);
  expect(textsOf(containers[4]).map(viewOf)).toEqual([
    { text: '项目e', x: 22, y: 10, fontSize: 16, color: NAMETAG_STYLE.nameColor, origin: [0, 0] },
    { text: '在办 0', x: 54, y: 45, fontSize: 12, color: NAMETAG_STYLE.lvColor, origin: [0.5, 0.5] },
    { text: '待办 —', x: 126, y: 45, fontSize: 12, color: NAMETAG_STYLE.lvColor, origin: [0.5, 0.5] },
  ]);
  expect(texts.map((text) => text.text).filter((text) => /点击进入|不可进入|暂无/.test(text))).toEqual([]);

  // 活跃数回落到 ≤ 4 ⇒ 自动恢复完整形态
  layer.sync(light.slice(0, 4));
  expect(containers).toHaveLength(9);
  expect(cardSizeOf(containers[5])).toEqual(PROJECT_MARKER_SIZE.full.desktop);
  expect(textsOf(containers[5]).map((text) => text.text)).toEqual([
    '项目a', '在办 0', '待办 —', '目录 丢失 · 不可进入 · 待办 未记录',
  ]);
  layer.destroy();
});

test('S4b：名字再长，状态不被截掉 —— 轻量形态的「 · 目录丢失」留在末尾，只截名字那一段', () => {
  const { scene, containers } = fakeScene();
  const layer = new ProjectOverviewLayer(scene, BOUNDS);
  const longName = '这是一个名字特别特别长的项目';
  layer.sync(['a', 'b', 'c', 'd', 'e'].map((suffix) => item({
    instanceId: `wsp_${suffix}`,
    projectName: suffix === 'a' ? longName : `项目${suffix}`,
    directoryMissing: suffix === 'a',
    hasAnomaly: suffix === 'a' ? true : false,
  })));
  const title = textsOf(containers[0])[0];
  // 标题可用宽度 = 卡宽 − 12 − 红点 8 − 缝 8 − 22 = 270
  expect(title.text).toBe(`${Array.from(longName).slice(0, 10).join('')}… · 目录丢失`);
  expect(title.text.endsWith(' · 目录丢失')).toBe(true);
  // 标题起点 x = 22 ⇒ 右缘最远到 292
  expect(title.width).toBeLessThanOrEqual(270);
  expect(title.x).toBe(22);
  expect(title.x + title.width).toBeLessThanOrEqual(292);
  expect(fakeTextWidth(`${Array.from(longName).slice(0, 11).join('')}… · 目录丢失`, 16)).toBeGreaterThan(270);
  layer.destroy();
});

test('S4b：视口宽（世界宽 × zoom）≤ 720 ⇒ 窄屏尺寸 288×104，槽位按 k = 0.9 收、字号保底 11', () => {
  const { scene, containers } = fakeScene();
  const layer = new ProjectOverviewLayer(scene, BOUNDS);
  layer.sync([item()]);
  // 3200 × 0.225 = 720：边界上算窄屏
  layer.setCameraZoom(0.225);
  const narrow = containers[1];
  expect(cardSizeOf(narrow)).toEqual(PROJECT_MARKER_SIZE.full.narrow);
  expect(narrow.scaleX).toBeCloseTo(1 / 0.225, 10);
  // 屏幕 720×540 的正中 ⇒ 屏幕 (216, 218) ⇒ 世界 (960, 968.89)
  expect(narrow.x).toBeCloseTo(216 / 0.225, 6);
  expect(narrow.y).toBeCloseTo(218 / 0.225, 6);
  const [plate, strip, activeCapsule, queuedCapsule] = graphicsOf(narrow);
  expect(plate.roundedRects[0].radius).toBeCloseTo(12 * 0.9, 10);
  expect(plate.borders[0].width).toBeCloseTo(2 * 0.9, 10);
  const stripRect = strip.rects[0];
  expect([stripRect.x, stripRect.y, stripRect.width, stripRect.height].map((value) => Math.round(value * 1e6) / 1e6))
    .toEqual([10.8, 10.8, 5.4, 82.4]);
  const capsuleRect = activeCapsule.roundedRects[0];
  expect([capsuleRect.x, capsuleRect.y, capsuleRect.width, capsuleRect.height, capsuleRect.radius]
    .map((value) => Math.round(value * 1e6) / 1e6)).toEqual([21.6, 46.8, 57.6, 25.2, 12.6]);
  expect(queuedCapsule.roundedRects[0].x).toBeCloseTo(96 * 0.9, 10);
  const [title, active, queued, bottom] = textsOf(narrow);
  expect([title.x, title.y]).toEqual([24 * 0.9, 12 * 0.9]);
  expect(title.fontSize).toBeCloseTo(18 * 0.9, 10);
  expect(active.fontSize).toBeCloseTo(13 * 0.9, 10);
  expect([active.x, active.y].map((value) => Math.round(value * 1e6) / 1e6)).toEqual([50.4, 59.4]);
  // 字号乘完 k 不足 11 的按 11 算
  expect(bottom.fontSize).toBe(11);
  expect([bottom.x, bottom.y]).toEqual([24 * 0.9, 90 * 0.9]);

  // 世界宽 × zoom 过了 720 就是桌面尺寸（3200 × 0.23 = 736）
  layer.setCameraZoom(0.23);
  expect(cardSizeOf(containers[2])).toEqual(PROJECT_MARKER_SIZE.full.desktop);
  layer.destroy();
});

test('S4b：当前副本一个单位都没有 ⇒「暂无 Agent」；单位未知 ⇒ 既不画点也不写「暂无」', () => {
  const { scene, containers } = fakeScene();
  const layer = new ProjectOverviewLayer(scene, BOUNDS);
  layer.sync([item({ current: true, units: [] })]);
  expect(graphicsOf(containers[0])).toHaveLength(4);
  const emptyLabel = textsOf(containers[0])[3];
  expect(viewOf(emptyLabel)).toEqual({
    text: '暂无 Agent', x: 176, y: 58, fontSize: 12, color: NAMETAG_STYLE.lvColor, origin: [0, 0],
  });

  layer.sync([item({ current: true, units: null })]);
  expect(textsOf(containers[1]).map((text) => text.text)).not.toContain('暂无 Agent');
  expect(graphicsOf(containers[1])).toHaveLength(4);
  layer.destroy();
});

test('S4b：标题行有异常胶囊 —— 标题缩到 8 字、胶囊右对齐红描边；两边谁也不压谁', () => {
  const { scene, containers } = fakeScene();
  const layer = new ProjectOverviewLayer(scene, BOUNDS);
  const longAnomaly = ['目录丢失', '服务异常', '待审批'];
  const longTitle = '这是一个名字很长很长的项目';
  const mount = (patch: Partial<ProjectOverviewItem>) => {
    layer.sync([item({ current: true, anomalyLabels: longAnomaly, hasAnomaly: true, ...patch })]);
    const card = containers[containers.length - 1];
    const graphics = graphicsOf(card);
    const capsuleRect = graphics[2].roundedRects[0];
    const texts = textsOf(card);
    return { title: texts[0], label: texts[1], capsuleRect };
  };

  // ① 短标题 + 长异常：标题原样；胶囊宽 = 文字宽 175.2 + 16，右缘离卡右边 12，文字在胶囊正中
  const short = mount({ projectName: 'Alpha' });
  expect(short.title.text).toBe('Alpha');
  expectCloseTo(
    [short.capsuleRect.x, short.capsuleRect.y, short.capsuleRect.width, short.capsuleRect.height, short.capsuleRect.radius],
    [320 - 12 - 191.2, 11, 191.2, 22, 11],
  );
  expect(short.label.text).toBe('目录丢失 · 服务异常 · 待审批');
  expect(short.label.x).toBeCloseTo(short.capsuleRect.x + short.capsuleRect.width / 2, 6);
  expect(short.label.y).toBeCloseTo(11 + 11, 6);
  expect(short.title.x + short.title.width).toBeLessThanOrEqual(short.capsuleRect.x - 8);

  // ② 长标题 + 短异常：标题先缩到 8 字（7 字 + …）让位
  const eight = mount({ projectName: longTitle, anomalyLabels: ['服务异常'] });
  expect(eight.title.text).toBe('这是一个名字很…');
  expect(eight.title.text).toBe(truncateProjectName(longTitle, 8));

  // ③ 长标题 + 长异常：8 字还是放不下 ⇒ 标题按剩余宽度再截（可用 84.8：「这是一个…」82.8 放得下，
  //    再多一个字 100.8 放不下）；胶囊不动
  const both = mount({ projectName: longTitle });
  expect(both.label.text).toBe('目录丢失 · 服务异常 · 待审批');
  expect(both.capsuleRect.x).toBeCloseTo(320 - 12 - 191.2, 6);
  expect(both.title.text).toBe('这是一个…');
  expect(both.title.width).toBeLessThanOrEqual(both.capsuleRect.x - 8 - 24);
  expect(fakeTextWidth(`${both.title.text.slice(0, -1)}名…`, 18)).toBeGreaterThan(both.capsuleRect.x - 8 - 24);

  // ④ 异常文案长到会吃掉整个标题行 ⇒ 胶囊让到「标题保底 3 个字宽」为止，超出部分补「…」
  const huge = mount({
    projectName: longTitle,
    anomalyLabels: ['目录丢失', '服务异常', '待审批', '磁盘将满', '网关离线'],
  });
  expect(huge.label.text).toBe('目录丢失 · 服务异常 · 待审批 ·…');
  expectTruncatedTo(huge.label, '目录丢失 · 服务异常 · 待审批 · 磁盘将满 · 网关离线', 206);
  expect(huge.capsuleRect.x).toBeGreaterThanOrEqual(320 - 12 - 222 - 1e-9);
  expect(huge.title.x + huge.title.width).toBeLessThanOrEqual(huge.capsuleRect.x - 8);
  layer.destroy();
});

test('S4b：底部行 —— 可进入紫色 / 不可进入红色；超宽按字符截断补「…」', () => {
  const { scene, containers } = fakeScene();
  const layer = new ProjectOverviewLayer(scene, BOUNDS);
  const mount = (patch: Partial<ProjectOverviewItem>) => {
    const before = containers.length;
    layer.sync([item(patch)]);
    return textsOf(containers[before]);
  };

  // 可进入：紫色
  expect(mount({}).at(-1)?.style.color).toBe(VISUAL_PALETTE.accent);
  // 目录丢失 / 已归档：都是红色，且不再出现「点击进入」
  expect(mount({ directoryMissing: true }).at(-1)?.style.color).toBe(VISUAL_PALETTE.danger);
  const archived = mount({ archived: true, active: null, activeTaskCount: null });
  expect(archived.at(-1)?.style.color).toBe(VISUAL_PALETTE.danger);
  expect(archived.at(-1)?.text).toBe('已归档 · 不可进入 · 活跃 · 在办 · 待办 未…');
  // 目录丢失但没归档、其余全知：只有进入语义
  expect(mount({ directoryMissing: true }).at(-1)?.text).toBe('目录 丢失 · 不可进入 · 待办 未记录');
  layer.destroy();
});

test('S4b：文字纹理按 1 / zoom 渲染（下限 1）—— 镜头缩到总览态字不糊', () => {
  const { scene, texts } = fakeScene();
  const layer = new ProjectOverviewLayer(scene, BOUNDS);
  layer.sync([item()]);
  expect(texts.map((text) => text.style.resolution)).toEqual([1, 1, 1, 1]);

  const afterQuarter = texts.length;
  layer.setCameraZoom(0.25);
  expect(texts.slice(afterQuarter).map((text) => text.style.resolution)).toEqual([4, 4, 4, 4]);

  const afterZoomIn = texts.length;
  layer.setCameraZoom(2);
  expect(texts.slice(afterZoomIn).every((text) => text.style.resolution === 1)).toBe(true);
  expect(texts.every((text) => text.style.fontFamily === NAMETAG_STYLE.fontFamily)).toBe(true);
  layer.destroy();
});

test('S4b：空清单仍画「暂无项目」（字号不变），纹理分辨率跟着 zoom 走', () => {
  const { scene, containers, texts } = fakeScene();
  const layer = new ProjectOverviewLayer(scene, BOUNDS);
  layer.sync([]);
  expect([layer.empty, layer.markerCount]).toEqual([true, 0]);

  layer.setCameraZoom(0.25);
  expect([layer.empty, layer.markerCount]).toEqual([true, 0]);
  expect(containers).toHaveLength(0);
  expect(texts).toHaveLength(2);
  const [first, second] = texts;
  expect([first.destroyed, second.destroyed]).toEqual([true, false]);
  expect([second.text, second.style.fontSize, second.style.resolution, second.x, second.y])
    .toEqual(['暂无项目', '48px', 4, 1600, 1200]);
  layer.destroy();
});

test('S4b：同屏项目多到卡片被挤小时 —— 槽位整体等比缩、字号保底 11、内容不出卡', () => {
  const { scene, containers } = fakeScene();
  const layer = new ProjectOverviewLayer(scene, BOUNDS);
  // 4 个活跃 + 20 个不活跃 ⇒ 仍是完整形态；总览态 zoom ≈ 0.31 ⇒ 屏幕边界 992×744，24 张 320×120 放不下
  const many = Array.from({ length: 24 }, (_, index) => item({
    instanceId: `wsp_${String(index).padStart(2, '0')}`,
    active: index < 4,
    projectName: '这是一个名字很长很长的项目',
    directoryMissing: index % 6 === 0,
  }));
  layer.sync(many);
  layer.setCameraZoom(0.31);

  expect(containers).toHaveLength(48);
  for (const card of containers.slice(24)) {
    const { width, height } = cardSizeOf(card);
    expect(width).toBeLessThan(320);
    expect(height).toBeLessThan(120);
    for (const text of textsOf(card)) {
      expect(text.fontSize).toBeGreaterThanOrEqual(11);
      expect(text.x).toBeGreaterThanOrEqual(0);
      expect(text.y).toBeGreaterThanOrEqual(0);
      expect(text.y + text.fontSize).toBeLessThanOrEqual(height);
      expect(text.x + text.width).toBeLessThanOrEqual(width + 1e-9);
    }
    for (const graphics of graphicsOf(card)) {
      // 描边不细于 1px：卡片被挤得再小，轮廓也不能细到消失
      for (const border of graphics.borders) expect(border.width).toBeGreaterThanOrEqual(1);
      for (const rect of [...graphics.roundedRects, ...graphics.rects]) {
        expect(rect.x).toBeGreaterThanOrEqual(0);
        expect(rect.x + rect.width).toBeLessThanOrEqual(width + 1e-9);
        expect(rect.y).toBeGreaterThanOrEqual(0);
        expect(rect.y + rect.height).toBeLessThanOrEqual(height + 1e-9);
      }
    }
  }
  layer.destroy();
});

test('S4b：「暂无项目」只在清单为空时出现 —— 清单非空但排不出卡片时不谎报空态', () => {
  const { scene, containers, texts } = fakeScene();
  const layer = new ProjectOverviewLayer(scene, BOUNDS);
  layer.sync([item()]);
  // 极端缩放：屏幕边界溢出成 Infinity ⇒ 排版不出卡片。清单里明明有项目，不能画成「暂无项目」。
  layer.setCameraZoom(Number.MAX_VALUE);
  expect([layer.markerCount, layer.empty]).toEqual([0, false]);
  expect(texts.map((text) => text.text)).not.toContain('暂无项目');
  expect(containers[0].destroyed).toBe(true);
  layer.destroy();
});

test('S4b：颜色规则逐态 —— 底板描边 / 标题 / 活跃竖条，四种项目身份 + 竖条三态', () => {
  const { scene, containers } = fakeScene();
  const layer = new ProjectOverviewLayer(scene, BOUNDS);
  const mount = (patch: Partial<ProjectOverviewItem>) => {
    layer.sync([item(patch)]);
    const card = containers[containers.length - 1];
    const [plate, strip] = graphicsOf(card);
    return {
      border: plate.borders[0],
      titleColor: textsOf(card)[0].style.color,
      strip: strip.rects[0]?.color,
    };
  };

  expect(mount({ current: true })).toEqual({
    border: { width: 6, color: WORLD_PALETTE.unit },
    titleColor: VISUAL_PALETTE.unit,
    strip: WORLD_PALETTE.unit,
  });
  // 已归档：描边与标题都压暗；色条使用既有紫色，与深色底板可辨
  expect(mount({ archived: true })).toEqual({
    border: { width: 2, color: WORLD_PALETTE.grid },
    titleColor: NAMETAG_STYLE.lvColor,
    strip: WORLD_PALETTE.accent,
  });
  // 目录丢失：描边与标题都红（归档优先级让给目录丢失）
  expect(mount({ archived: true, directoryMissing: true })).toEqual({
    border: { width: 2, color: WORLD_PALETTE.danger },
    titleColor: VISUAL_PALETTE.danger,
    strip: WORLD_PALETTE.accent,
  });
  expect(mount({ current: true, directoryMissing: true })).toEqual({
    border: { width: 6, color: WORLD_PALETTE.danger },
    titleColor: VISUAL_PALETTE.danger,
    strip: WORLD_PALETTE.unit,
  });
  // 普通项目：紫色描边、亮色标题
  expect(mount({})).toEqual({
    border: { width: 2, color: WORLD_PALETTE.accent },
    titleColor: NAMETAG_STYLE.nameColor,
    strip: WORLD_PALETTE.unit,
  });
  // 竖条三态：false 灰（已知不活跃）、null 不画（未知）
  expect(mount({ active: false }).strip).toBe(WORLD_PALETTE.grid);
  expect(mount({ active: null }).strip).toBeUndefined();
  layer.destroy();
});

test('S4b：点阵五色齐 —— offline 暗色、idle 灰；单位再多也只画 8 个', () => {
  const { scene, containers } = fakeScene();
  const layer = new ProjectOverviewLayer(scene, BOUNDS);
  layer.sync([item({ current: true, units: [unit('u_1', 'offline'), unit('u_2', 'idle')] })]);
  expect(graphicsOf(containers[0])[4].circles.map((circle) => circle.color))
    .toEqual([LV_COLOR, WORLD_PALETTE.grid]);
  // 9 个都在干活 ⇒ 8 个绿点 + 「+1」
  layer.sync([item({
    current: true,
    units: Array.from({ length: 9 }, (_, index) => unit(`u_${index}`, 'executing')),
  })]);
  const dots = graphicsOf(containers[1])[4].circles;
  expect(dots).toHaveLength(8);
  expect(dots.every((circle) => circle.color === WORLD_PALETTE.success)).toBe(true);
  expect(textsOf(containers[1]).map((text) => text.text)).toContain('+1');
  layer.destroy();
});

// ═══════════════════ 项目标记 2.0 R2：四条看图扣分项的场景回归 ═══════════════════

test('R2-①：归档项目已知零 Agent 时显示占位；单位未知时仍不冒充零', () => {
  const { scene, containers } = fakeScene();
  const layer = new ProjectOverviewLayer(scene, BOUNDS);
  const archived = item({ instanceId: 'wsp_archived', archived: true, active: false, units: [] });
  layer.sync([archived]);
  expect(textsOf(containers[0]).map((text) => text.text)).toContain('暂无 Agent');

  layer.sync([{ ...archived, units: null }]);
  expect(textsOf(containers[1]).map((text) => text.text)).not.toContain('暂无 Agent');
  layer.destroy();
});

test('R2-②：归档卡左侧色条使用既有视觉紫 token，与不透明底色可辨', () => {
  const { scene, containers } = fakeScene();
  const layer = new ProjectOverviewLayer(scene, BOUNDS);
  layer.sync([item({ archived: true, active: false })]);

  const [plate, strip] = graphicsOf(containers[0]);
  expect(plate.fills).toEqual([{ color: WORLD_PALETTE.background, alpha: 1 }]);
  expect(strip.rects).toEqual([{ x: 12, y: 12, width: 6, height: 96, color: WORLD_PALETTE.accent }]);
  expect(strip.rects[0].color).not.toBe(WORLD_PALETTE.background);
  expect(strip.rects[0].color).not.toBe(WORLD_PALETTE.grid);
  layer.destroy();
});

test('R2-③：异常矮卡整卡红描边且保留待办数字；正常矮卡仍用紫描边', () => {
  const { scene, containers } = fakeScene();
  const layer = new ProjectOverviewLayer(scene, BOUNDS);
  layer.sync(['a', 'b', 'c', 'd', 'e'].map((suffix) => item({
    instanceId: `wsp_${suffix}`,
    projectName: `项目${suffix}`,
    hasAnomaly: suffix === 'd',
    queuedTaskCount: suffix === 'd' ? 3 : 0,
  })));

  expect(graphicsOf(containers[0])[0].borders).toEqual([{ width: 2, color: WORLD_PALETTE.accent }]);
  const anomaly = containers[3];
  expect(graphicsOf(anomaly)[0].borders).toEqual([{ width: 2, color: WORLD_PALETTE.danger }]);
  expect(graphicsOf(anomaly)[3].roundedRects).toEqual([
    { x: 94, y: 34, width: 64, height: 22, radius: 11, color: WORLD_PALETTE.grid, kind: 'stroke' },
  ]);
  expect(textsOf(anomaly).map((text) => text.text)).toEqual(['项目d', '在办 2', '待办 3']);
  layer.destroy();
});

test('R2-④：完整与轻量卡片底板均完全不透明，地图单位不能透过卡片形成剪影', () => {
  const { scene, containers } = fakeScene();
  const layer = new ProjectOverviewLayer(scene, BOUNDS);
  layer.sync([item()]);
  layer.sync(['a', 'b', 'c', 'd', 'e'].map((suffix) => item({ instanceId: `wsp_${suffix}` })));

  for (const card of [containers[0], containers[5]]) {
    const plate = graphicsOf(card)[0];
    const size = cardSizeOf(card);
    expect(plate.fills).toEqual([{ color: WORLD_PALETTE.background, alpha: 1 }]);
    expect(plate.roundedRects[0]).toMatchObject({
      x: 0, y: 0, width: size.width, height: size.height, color: WORLD_PALETTE.background, kind: 'fill',
    });
  }
  layer.destroy();
});

// ═══════════════════ 以下为 task_223 / S4c（排版边界 = 世界边界 ∩ 相机视野）追加 ═══════════════════

describe('排版边界 = 世界边界 ∩ 相机视野（task_223 / S4c）', () => {
  const ZOOM = 0.25;
  const WORLD = { x: 0, y: 0, width: 3200, height: 2400 };

  /**
   * 640×1200 窗口的总览态（父会话在真实浏览器里量到的位姿）：世界 3200 宽，视口只装得下中间 2560；
   * 视野上下都伸出世界（Phaser 只钳 scroll，worldView 本身不裁到世界边界）。
   */
  const measuredCamera = (): FakeCamera => ({
    width: 640,
    height: 1200,
    worldView: { x: 320, y: -1200, width: 2560, height: 4800 },
  });

  /** 7 个活跃项目 ⇒ 轻量形态（活跃数 > 4）。 */
  const sevenActive = (): ProjectOverviewItem[] => Array.from({ length: 7 }, (_, index) => item({
    instanceId: `wsp_${index}`,
    projectName: `项目${index}`,
  }));

  /** 卡片落在画布（视口）上的像素矩形：世界坐标的落点 − 视野左上角，再 × zoom；宽高本来就是屏幕像素。 */
  const canvasRectOf = (card: FakeContainer, camera: FakeCamera) => {
    const { width, height } = cardSizeOf(card);
    return {
      left: (card.x - camera.worldView.x) * ZOOM,
      top: (card.y - camera.worldView.y) * ZOOM,
      width,
      height,
    };
  };
  type CanvasRect = ReturnType<typeof canvasRectOf>;

  /** 两张卡在画布上完全分开（互不重叠）。 */
  const separated = (a: CanvasRect, b: CanvasRect): boolean =>
    a.left + a.width <= b.left || b.left + b.width <= a.left
    || a.top + a.height <= b.top || b.top + b.height <= a.top;

  /** 一批卡片全在画布里（640×1200）且互不重叠。 */
  const expectInsideViewport = (rects: CanvasRect[]): void => {
    for (const rect of rects) {
      expect(rect.left).toBeGreaterThanOrEqual(0);
      expect(rect.left + rect.width).toBeLessThanOrEqual(640);
      expect(rect.top).toBeGreaterThanOrEqual(0);
      expect(rect.top + rect.height).toBeLessThanOrEqual(1200);
    }
    expect(rects.every((a, index) => rects.slice(index + 1).every((b) => separated(a, b)))).toBe(true);
  };

  /** 一次排版的全部可观测值：每个容器的落点 / 缩放 / 卡片尺寸 / 子对象（文字视图 + 图形记录）。 */
  const snapshotOf = (fake: { containers: FakeContainer[] }) => fake.containers.map((card) => ({
    position: [card.x, card.y],
    scale: [card.scaleX, card.scaleY],
    card: cardSizeOf(card),
    texts: textsOf(card).map(viewOf),
    graphics: graphicsOf(card).map((graphics) => ({
      roundedRects: graphics.roundedRects,
      rects: graphics.rects,
      borders: graphics.borders,
      fills: graphics.fills,
      circles: graphics.circles,
    })),
  }));

  test('S4c：窄屏多项目 —— 7 张卡排进相机实际看到的 640px 里，左右不伸出视口、互不重叠（按世界边界排会各伸出 14.75px）', () => {
    const camera = measuredCamera();
    const { scene, containers } = fakeScene(camera);
    const layer = new ProjectOverviewLayer(scene, WORLD);
    layer.setCameraZoom(ZOOM);
    layer.sync(sevenActive());

    // 交集 {320, 0, 2560, 2400} × 0.25 ⇒ 画布上 640×600 的排版边界：边距 64、列间 29.5 ⇒ 两列四行，每张 241.25×64
    //   （两列放不下两张 288：可用 512 ⇒ (512 − 29.5) / 2；四行高度够，卡高不缩）
    expect(containers).toHaveLength(7);
    for (const card of containers) {
      expect(cardSizeOf(card).width).toBeCloseTo(241.25, 10);
      expect(cardSizeOf(card).height).toBeCloseTo(64, 10);
      // 轻量形态：底板 / 竖条 / 在办 / 待办四笔图形、标题 / 在办 / 待办三行字；字号保底 11
      expect(graphicsOf(card)).toHaveLength(4);
      expect(textsOf(card).map((text) => text.text).slice(1)).toEqual(['在办 2', '待办 —']);
      expect(textsOf(card).every((text) => text.fontSize >= 11)).toBe(true);
    }
    expect(textsOf(containers[6])[0].text).toBe('项目6');
    const rects = containers.map((card) => canvasRectOf(card, camera));
    expectInsideViewport(rects);
    // 网格落在画布正中：左右各留 64、列间 29.5；4 行共 344.5 高 ⇒ 顶 427.75（= (1200 − 344.5) / 2）
    expectCloseTo(rects.map((rect) => rect.left), [64, 334.75, 64, 334.75, 64, 334.75, 64]);
    expectCloseTo(rects.map((rect) => rect.top), [427.75, 427.75, 521.25, 521.25, 614.75, 614.75, 708.25]);
    // 命中区跟着卡片走（世界坐标）：卡内命中；视野左侧旧排版第一张卡伸出去的那 14.75px 里命中不到任何卡
    expect(layer.hitTest(576, 511)?.instanceId).toBe('wsp_0');
    expect(layer.hitTest(576 + 965, 1633 + 256)?.instanceId).toBe('wsp_6');
    expect(layer.hitTest(261, 511)).toBeNull();
    layer.destroy();

    // 对照：同一份输入不给相机（= S4b 的世界边界排版：屏幕边界 800×600 > 720 ⇒ 桌面尺寸 320×64、网格 669.5 宽）
    //   ⇒ 画布左右各伸出 (669.5 − 640) / 2 = 14.75px —— 这就是本单要修的溢出
    const legacy = fakeScene();
    const legacyLayer = new ProjectOverviewLayer(legacy.scene, WORLD);
    legacyLayer.setCameraZoom(ZOOM);
    legacyLayer.sync(sevenActive());
    const legacyRects = legacy.containers.map((card) => canvasRectOf(card, camera));
    expect(cardSizeOf(legacy.containers[0])).toEqual(PROJECT_MARKER_SIZE.light.desktop);
    expect(legacyRects[0].left).toBeCloseTo(-14.75, 10);
    expect(legacyRects[1].left + legacyRects[1].width).toBeCloseTo(654.75, 10);
    legacyLayer.destroy();
  });

  test('S4c：合同 B.1 的字面输入（世界只有 1600 高）—— 旧排版左右各伸出 9.375px，新排版全在视口里；卡宽被排版规则挤到 260.6（不是 288）', () => {
    const camera: FakeCamera = { width: 640, height: 1200, worldView: { x: 320, y: 0, width: 2560, height: 1600 } };
    const bounds = { x: 0, y: 0, width: 3200, height: 1600 };
    const { scene, containers } = fakeScene(camera);
    const layer = new ProjectOverviewLayer(scene, bounds);
    layer.setCameraZoom(ZOOM);
    layer.sync(sevenActive());

    // 交集 = 整个视野 {320, 0, 2560, 1600} × 0.25 ⇒ 画布上 640×400：边距 = 400 / 8 = 50 ⇒ 可用 540×300
    //   ⇒ 两列四行：列间 300 / 16 = 18.75，卡宽 (540 − 18.75) / 2 = 260.625（两列放不下两张 288）、
    //   卡高 (300 − 3 × 18.75) / 4 = 60.9375。排版的边距 / 列数规则在 project-overview-layout，本单不改它。
    expect(containers).toHaveLength(7);
    for (const card of containers) {
      expect(cardSizeOf(card).width).toBeCloseTo(260.625, 10);
      expect(cardSizeOf(card).height).toBeCloseTo(60.9375, 10);
    }
    const rects = containers.map((card) => canvasRectOf(card, camera));
    expectInsideViewport(rects);
    expectCloseTo(rects.map((rect) => rect.left), [50, 329.375, 50, 329.375, 50, 329.375, 50]);
    expectCloseTo(rects.map((rect) => rect.top), [50, 50, 129.6875, 129.6875, 209.375, 209.375, 289.0625]);
    layer.destroy();

    // 对照：同一份输入不给相机（= S4b 的世界边界排版 800×400 > 720 ⇒ 桌面尺寸 320 宽、列间 18.75、网格 658.75 宽）
    //   ⇒ 画布左右各伸出 (658.75 − 640) / 2 = 9.375px
    const legacy = fakeScene();
    const legacyLayer = new ProjectOverviewLayer(legacy.scene, bounds);
    legacyLayer.setCameraZoom(ZOOM);
    legacyLayer.sync(sevenActive());
    const legacyRects = legacy.containers.map((card) => canvasRectOf(card, camera));
    expectCloseTo(
      [cardSizeOf(legacy.containers[0]).width, cardSizeOf(legacy.containers[0]).height],
      [320, 60.9375],
    );
    expect(legacyRects[0].left).toBeCloseTo(-9.375, 10);
    expect(legacyRects[1].left + legacyRects[1].width).toBeCloseTo(649.375, 10);
    legacyLayer.destroy();
  });

  test('S4c：宽屏（相机看到的盖住整个世界边界）⇒ 仍是桌面尺寸 320×120，与不给相机的同一份输入排版结果逐值相等', () => {
    const items = [
      item({ instanceId: 'wsp_a', projectName: 'Alpha' }),
      item({ instanceId: 'wsp_b', projectName: 'Beta', active: false, directoryMissing: true }),
    ];
    const reference = fakeScene();
    const referenceLayer = new ProjectOverviewLayer(reference.scene, WORLD);
    referenceLayer.setCameraZoom(ZOOM);
    referenceLayer.sync(items);
    expect(cardSizeOf(reference.containers[0])).toEqual(PROJECT_MARKER_SIZE.full.desktop);

    for (const worldView of [
      WORLD,                                               // 恰好 = 世界边界
      { x: -320, y: -600, width: 3840, height: 3600 },      // 四面都伸出世界（1440 宽的窗口）
    ]) {
      const { scene, containers } = fakeScene({ width: 1440, height: 900, worldView });
      const layer = new ProjectOverviewLayer(scene, WORLD);
      layer.setCameraZoom(ZOOM);
      layer.sync(items);

      expect(cardSizeOf(containers[0])).toEqual(PROJECT_MARKER_SIZE.full.desktop);
      expect(snapshotOf({ containers })).toEqual(snapshotOf(reference));
      // 命中区同样逐值相等：两张 320×120 上下叠放，第一张屏幕 (240, 150.5) ⇒ 世界 (960, 602) 起、宽 1280 高 480
      expect(layer.hitTest(960, 602)?.instanceId).toBe('wsp_a');
      expect(layer.hitTest(2240, 1082)?.instanceId).toBe('wsp_a');
      expect(layer.hitTest(959.999, 960)).toBeNull();
      expect(layer.hitTest(960, 601.999)).toBeNull();
      layer.destroy();
    }
    referenceLayer.destroy();
  });

  test('S4c：相机与世界边界不相交（worldView 整个在边界外）⇒ markerCount === 0、hitTest 返回 null、不抛、不谎报「暂无项目」', () => {
    for (const worldView of [
      { x: 4000, y: -1200, width: 2560, height: 4800 },   // 整个在世界右侧
      { x: -3000, y: -1200, width: 2560, height: 4800 },  // 整个在世界左侧
      { x: 320, y: 3000, width: 2560, height: 4800 },     // 整个在世界下方
    ]) {
      const { scene, containers, texts } = fakeScene({ width: 640, height: 1200, worldView });
      const layer = new ProjectOverviewLayer(scene, WORLD);
      layer.setCameraZoom(ZOOM);
      expect(() => layer.sync([item()])).not.toThrow();
      expect([layer.markerCount, layer.empty, containers.length, texts.length]).toEqual([0, false, 0, 0]);
      // 平时这里正好是那张卡的正中
      expect(layer.hitTest(1600, 1200)).toBeNull();
      layer.destroy();
    }
  });

  test('S4c：相机看到的整块都在世界之内 ⇒ 交集就是视野本身（上下左右都夹在视野上），卡片在视口里居中', () => {
    // 视野 {320, 400, 2560, 1600} 整个落在世界 3200×2400 里 ⇒ 画布 640×400 全是排版边界
    //   （少夹任何一条边，排版边界都会变大，卡片就不再落在画布的 (176, 148)）
    const camera: FakeCamera = { width: 640, height: 400, worldView: { x: 320, y: 400, width: 2560, height: 1600 } };
    const { scene, containers } = fakeScene(camera);
    const layer = new ProjectOverviewLayer(scene, WORLD);
    layer.setCameraZoom(ZOOM);
    layer.sync([item()]);

    const card = containers[0];
    expect(cardSizeOf(card)).toEqual(PROJECT_MARKER_SIZE.full.narrow);
    const rect = canvasRectOf(card, camera);
    expectCloseTo([rect.left, rect.top], [(640 - 288) / 2, (400 - 104) / 2]);
    expectCloseTo([card.x, card.y], [1024, 992]);
    layer.destroy();
  });

  test('S4c：平移也重画 —— 可见且有清单：zoom 不变、worldView.x 挪 40 ⇒ 全量重画一次（add.container 多出卡片数）；没挪再喂不增加', () => {
    const camera = measuredCamera();
    const { scene, containers } = fakeScene(camera);
    const layer = new ProjectOverviewLayer(scene, WORLD);
    layer.setCameraZoom(ZOOM);
    layer.sync(sevenActive());
    expect(containers).toHaveLength(7);
    const first = [...containers];
    const firstRect = canvasRectOf(first[3], camera);

    camera.worldView.x += 40;
    layer.setCameraZoom(ZOOM);
    expect(containers).toHaveLength(14);
    expect(first.every((card) => card.destroyed)).toBe(true);
    // 重画是按挪过的视野排的：卡片在画布上的位置不变，世界落点整体 +40（屏幕坐标是「相对世界原点的投影」）
    expectCloseTo(containers.slice(7).map((card) => card.x), first.map((card) => card.x + 40));
    expectCloseTo(containers.slice(7).map((card) => card.y), first.map((card) => card.y));
    expect(canvasRectOf(containers[10], camera)).toEqual(firstRect);

    // 视野没再动 ⇒ 再喂一次同样的 zoom 不重画
    layer.setCameraZoom(ZOOM);
    expect(containers).toHaveLength(14);

    // y / 宽 / 高 任一挪 40 同样算视图变了
    let created = 14;
    for (const key of ['y', 'width', 'height'] as const) {
      camera.worldView[key] += 40;
      layer.setCameraZoom(ZOOM);
      created += 7;
      expect(containers).toHaveLength(created);
    }

    // 阈值：挪 0.5（不超过 0.5 世界像素）不算变，再挪 0.01 才算
    camera.worldView.x = 360.5;
    layer.setCameraZoom(ZOOM);
    expect(containers).toHaveLength(created);
    camera.worldView.x = 360.51;
    layer.setCameraZoom(ZOOM);
    expect(containers).toHaveLength(created + 7);
    layer.destroy();
  });

  test('S4c：不可见时平移 ⇒ 不重画；setVisible(true) 之后恰好重画一次', () => {
    const camera = measuredCamera();
    const { scene, containers } = fakeScene(camera);
    const layer = new ProjectOverviewLayer(scene, WORLD);
    layer.setCameraZoom(ZOOM);
    layer.sync([item()]);
    layer.setVisible(false);
    expect(containers).toHaveLength(1);

    camera.worldView.x += 40;
    layer.setCameraZoom(ZOOM);
    camera.worldView.x += 40;
    layer.setCameraZoom(ZOOM);
    expect(containers).toHaveLength(1);

    layer.setVisible(true);
    expect(containers).toHaveLength(2);
    // 按最新一次的视野（x = 400）重画：世界落点 +80，不是中间那次 (+40)；重画出来的卡片是可见的
    expect(containers[1].x).toBeCloseTo(containers[0].x + 80, 10);
    expect(containers[0].destroyed).toBe(true);
    expect(containers[1].visible).toBe(true);

    // 视图没再变 ⇒ 再隐藏再显示不重复重画
    layer.setVisible(false);
    layer.setVisible(true);
    expect(containers).toHaveLength(2);

    // 隐藏期间平移过、但隐藏期间又 sync 过 ⇒ 那次 sync 已按新视野画好，显示时不重复重画
    layer.setVisible(false);
    camera.worldView.x += 40;
    layer.setCameraZoom(ZOOM);
    layer.sync([item({ projectName: 'Beta' })]);
    layer.setVisible(true);
    expect(containers).toHaveLength(3);
    expect(containers[2].x).toBeCloseTo(containers[0].x + 120, 10);
    layer.destroy();
  });

  test('S4c：窄屏形态可触发 —— 视野宽 × zoom = 640 ≤ 720 ⇒ 完整形态 288×104、槽位乘 k = 0.9；按世界边界（800 > 720）判会是 320×120', () => {
    const camera = measuredCamera();
    const narrow = fakeScene(camera);
    const layer = new ProjectOverviewLayer(narrow.scene, WORLD);
    layer.setCameraZoom(ZOOM);
    layer.sync([item()]);

    const card = narrow.containers[0];
    expect(cardSizeOf(card)).toEqual(PROJECT_MARKER_SIZE.full.narrow);
    // 画布正中：屏幕 (176, 548) = ((640 − 288) / 2, (1200 − 104) / 2) ⇒ 世界 (1024, 992)
    expectCloseTo([card.x, card.y], [1024, 992]);
    const [plate, strip] = graphicsOf(card);
    expectCloseTo([plate.roundedRects[0].radius, plate.borders[0].width], [10.8, 1.8]);
    expectCloseTo(
      [strip.rects[0].x, strip.rects[0].y, strip.rects[0].width, strip.rects[0].height],
      [10.8, 10.8, 5.4, 82.4],
    );
    const title = textsOf(card)[0];
    expectCloseTo([title.x, title.y, title.fontSize], [21.6, 10.8, 16.2]);
    // 命中区（世界坐标）= 288 / 0.25 宽 × 104 / 0.25 高
    expect(layer.hitTest(1024, 992)?.instanceId).toBe('wsp_alpha');
    expect(layer.hitTest(1024 + 1152, 992 + 416)?.instanceId).toBe('wsp_alpha');
    expect(layer.hitTest(1024 + 1152 + 0.001, 1200)).toBeNull();

    // 有相机时 zoom 变了照样重画：0.5 ⇒ 交集 2560 × 0.5 = 1280px 宽 > 720 ⇒ 桌面尺寸
    layer.setCameraZoom(0.5);
    expect(narrow.containers).toHaveLength(2);
    expect(cardSizeOf(narrow.containers[1])).toEqual(PROJECT_MARKER_SIZE.full.desktop);
    layer.destroy();

    // 对照：同一份输入不给相机 ⇒ 排版边界 800px 宽 > 720 ⇒ 桌面尺寸（S4b 的老行为：窄屏形态永远不触发）
    const desktop = fakeScene();
    const desktopLayer = new ProjectOverviewLayer(desktop.scene, WORLD);
    desktopLayer.setCameraZoom(ZOOM);
    desktopLayer.sync([item()]);
    expect(cardSizeOf(desktop.containers[0])).toEqual(PROJECT_MARKER_SIZE.full.desktop);
    desktopLayer.destroy();
  });

  test('S4c：worldView 还不是有效视野（Phaser 首帧 preRender 之前的 0×0 占位 / 非有限数）⇒ 当作拿不到相机，退回世界边界 × zoom；视野一有效就对得上账并重排', () => {
    const reference = fakeScene();
    const referenceLayer = new ProjectOverviewLayer(reference.scene, WORLD);
    referenceLayer.setCameraZoom(ZOOM);
    referenceLayer.sync([item()]);

    for (const worldView of [
      { x: 0, y: 0, width: 0, height: 0 },                                    // BaseCamera 构造时的占位矩形
      { x: Number.NaN, y: 0, width: 2560, height: 4800 },
      { x: 320, y: -1200, width: Number.POSITIVE_INFINITY, height: 4800 },
    ]) {
      const { scene, containers } = fakeScene({ width: 640, height: 1200, worldView });
      const layer = new ProjectOverviewLayer(scene, WORLD);
      layer.setCameraZoom(ZOOM);
      layer.sync([item()]);
      // 与不给相机逐值相等（世界边界 800×600 的正中 ⇒ 世界 (960, 960)、桌面 320×120）—— 首帧照样有卡可点
      expect(snapshotOf({ containers })).toEqual(snapshotOf(reference));
      expect(layer.hitTest(1600, 1200)?.instanceId).toBe('wsp_alpha');
      layer.destroy();
    }

    // 首帧渲染过之后 worldView 才是真实视野：zoom 没变也对得上账（「没相机 → 有相机」算变）⇒ 重排一次
    const camera: FakeCamera = { width: 640, height: 1200, worldView: { x: 0, y: 0, width: 0, height: 0 } };
    const { scene, containers } = fakeScene(camera);
    const layer = new ProjectOverviewLayer(scene, WORLD);
    layer.setCameraZoom(ZOOM);
    layer.sync([item()]);
    expect([containers[0].x, containers[0].y]).toEqual([960, 960]);
    camera.worldView = measuredCamera().worldView;
    layer.setCameraZoom(ZOOM);
    expect(containers).toHaveLength(2);
    expectCloseTo([containers[1].x, containers[1].y], [1024, 992]);
    expect(cardSizeOf(containers[1])).toEqual(PROJECT_MARKER_SIZE.full.narrow);
    layer.destroy();
    referenceLayer.destroy();
  });
});

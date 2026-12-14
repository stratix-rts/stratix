/**
 * 单测：**任务建筑显示层**（world/objects/building-layer.ts，task_210_01 + 既有三态）。
 *
 * 覆盖（task_210_01 验收）：
 *   ① 首次 failed 与 queued→failed（state 不变）都重画红叉并出烟；failed→queued 同 state
 *      重画且红叉/烟雾移除（task_210_01 修的真实缺陷：只比 state 会漏 failed 标志跳变）；
 *   ② 多栋失败工地共享至多一个烟雾 timer：重复 sync 不叠加；最后一个失败消失（改态或删节点）
 *      timer remove 且句柄置空；
 *   ③ failed→building / failed→done：红叉/烟雾正确退场；施工吊臂、完工逐窗亮灯原有行为不回退；
 *   ④ destroy 幂等：共享烟雾 timer、吊臂 tween、逐窗延时链全清理，销毁后 sync/tick 早退；
 *   ⑤ 烟雾 tick 只重画失败节点的烟雾（不全图重建），相位按建筑 id 确定性错开（无 Math.random）。
 *
 * why 打 Phaser 桩：node 环境跑不起 Phaser（无 window/document）——
 *   被测的 sync/destroy/tick 只碰 add.graphics / add.container / add.rectangle / add.text /
 *   tweens.add / time.delayedCall / time.addEvent，桩记录绘制原语与定时器句柄，
 *   断言「观察到的 mock 行为」，不读源码字符串。
 *
 * @jest-environment node
 *
 * @since v3.3（task_210_01）
 */

jest.mock('phaser', () => ({
  __esModule: true,
  default: { Textures: { FilterMode: { NEAREST: 'nearest' } } },
}));

import { BuildingLayer, BUILDING_STYLE, SMOKE_PUFF_COUNT, WINDOW_COUNT, smokePhaseForId } from '../building-layer';
import { WORLD_PALETTE, WORLD_WINDOW_LIGHT_COLORS } from '../../theme';
import type { WindowLightState } from '../../../core/theme/visual-spec';
import type { BuildingState, MapBuilding, MapSyncResult } from '../task-building';
import type { TaskPhaseKey } from '../../appearance/phase-animation';
import type { BuildingLayerKey } from '../../appearance/building-part-registry';

/** Graphics 桩记录的一条绘制原语（带绘制时的活跃颜色/透明度）。 */
interface DrawOp {
  readonly op: 'lineBetween' | 'fillRect' | 'fillCircle' | 'strokeRect';
  readonly color: number;
  readonly alpha: number;
  readonly args: number[];
}

/** Graphics 桩：记录自上次 clear() 以来的绘制原语 + clear 次数（重画行为的观察口）。 */
class FakeGraphics {
  destroyed = false;
  depth = 0;
  x = 0;
  y = 0;
  angle = 0;
  visible = true;
  clearCount = 0;
  readonly primitives: DrawOp[] = [];
  private currentColor = 0;
  private currentAlpha = 1;

  setDepth(depth: number): this {
    this.depth = depth;
    return this;
  }

  setPosition(x: number, y: number): this {
    this.x = x;
    this.y = y;
    return this;
  }

  setVisible(visible: boolean): this {
    this.visible = visible;
    return this;
  }

  clear(): this {
    this.clearCount += 1;
    this.primitives.length = 0;
    return this;
  }

  lineStyle(_width: number, color: number, alpha: number): this {
    this.currentColor = color;
    this.currentAlpha = alpha;
    return this;
  }

  fillStyle(color: number, alpha: number): this {
    this.currentColor = color;
    this.currentAlpha = alpha;
    return this;
  }

  lineBetween(...args: number[]): this {
    return this.push('lineBetween', args);
  }

  fillRect(...args: number[]): this {
    return this.push('fillRect', args);
  }

  fillCircle(...args: number[]): this {
    return this.push('fillCircle', args);
  }

  strokeRect(...args: number[]): this {
    return this.push('strokeRect', args);
  }

  destroy(): void {
    this.destroyed = true;
  }

  private push(op: DrawOp['op'], args: number[]): this {
    this.primitives.push({ op, color: this.currentColor, alpha: this.currentAlpha, args });
    return this;
  }
}

/** Container 桩：记录位置/深度/子对象；destroy 时一并标记子对象销毁（Phaser 语义）。 */
class FakeContainer {
  destroyed = false;
  depth = 0;
  x: number;
  y: number;
  alpha = 1;
  readonly children: unknown[];

  constructor(x: number, y: number, children?: unknown[]) {
    this.x = x;
    this.y = y;
    this.children = children ? [...children] : [];
  }

  add(...objects: unknown[]): this {
    this.children.push(...objects);
    return this;
  }

  setPosition(x: number, y: number): this {
    this.x = x;
    this.y = y;
    return this;
  }

  setDepth(depth: number): this {
    this.depth = depth;
    return this;
  }

  setAlpha(alpha: number): this {
    this.alpha = alpha;
    return this;
  }

  destroy(): void {
    this.destroyed = true;
    for (const child of this.children) {
      (child as { destroyed: boolean }).destroyed = true;
    }
    this.children.length = 0;
  }
}

/** Rectangle 桩（区域底色）。 */
class FakeRectangle {
  destroyed = false;
  depth = 0;
  x: number;
  y: number;
  readonly width: number;
  readonly height: number;
  fillAlpha: number;

  constructor(x: number, y: number, width: number, height: number, fillAlpha = 1) {
    this.x = x;
    this.y = y;
    this.width = width;
    this.height = height;
    this.fillAlpha = fillAlpha;
  }

  setRounded(): this {
    return this;
  }

  setDepth(depth: number): this {
    this.depth = depth;
    return this;
  }

  setPosition(x: number, y: number): this {
    this.x = x;
    this.y = y;
    return this;
  }

  setSize(width: number, height: number): this {
    void width;
    void height;
    return this;
  }

  destroy(): void {
    this.destroyed = true;
  }
}

/** Text 桩（区域名浮字 + 相位记号用）。 */
class FakeText {
  destroyed = false;
  text: string;
  visible = true;
  color = '';
  constructor(_x: number, _y: number, text: string) {
    this.text = text;
  }
  setOrigin(): this {
    return this;
  }
  setDepth(): this {
    return this;
  }
  setVisible(visible: boolean): this {
    this.visible = visible;
    return this;
  }
  setText(text: string): this {
    this.text = text;
    return this;
  }
  setColor(color: string): this {
    this.color = color;
    return this;
  }
  destroy(): void {
    this.destroyed = true;
  }
}

/** 定时器桩（delayedCall 与 addEvent 共用；remove 记录调用）。 */
interface FakeTimer {
  readonly delay: number;
  readonly callback: () => void;
  removed: boolean;
  readonly remove: () => void;
}

function makeTimer(delay: number, callback: () => void): FakeTimer {
  const timer: FakeTimer = {
    delay,
    callback,
    removed: false,
    remove: jest.fn(() => {
      timer.removed = true;
    }),
  };
  return timer;
}

/** 场景桩（只提供被测代码碰到的能力，并暴露全部记录）。 */
interface SceneStub {
  readonly scene: Phaser.Scene;
  readonly graphics: FakeGraphics[];
  readonly containers: FakeContainer[];
  readonly rectangles: FakeRectangle[];
  readonly texts: FakeText[];
  readonly delayedTimers: FakeTimer[];
  readonly eventTimers: FakeTimer[];
  readonly tweens: { config: Record<string, unknown>; remove: jest.Mock }[];
}

function makeScene(): SceneStub {
  const graphics: FakeGraphics[] = [];
  const containers: FakeContainer[] = [];
  const rectangles: FakeRectangle[] = [];
  const texts: FakeText[] = [];
  const delayedTimers: FakeTimer[] = [];
  const eventTimers: FakeTimer[] = [];
  const tweens: { config: Record<string, unknown>; remove: jest.Mock }[] = [];
  const scene = {
    add: {
      graphics: jest.fn(() => {
        const graphic = new FakeGraphics();
        graphics.push(graphic);
        return graphic;
      }),
      container: jest.fn((x: number, y: number, children?: unknown[]) => {
        const container = new FakeContainer(x, y, children);
        containers.push(container);
        return container;
      }),
      rectangle: jest.fn(
        (x: number, y: number, width: number, height: number, _color: number, fillAlpha?: number) => {
          const rect = new FakeRectangle(x, y, width, height, fillAlpha);
          rectangles.push(rect);
          return rect;
        }
      ),
      text: jest.fn((x: number, y: number, value: string) => {
        const textObject = new FakeText(x, y, value);
        texts.push(textObject);
        return textObject;
      }),
    },
    tweens: {
      add: jest.fn((config: Record<string, unknown>) => {
        const tween = { config, remove: jest.fn() };
        tweens.push(tween);
        return tween;
      }),
    },
    time: {
      delayedCall: jest.fn((delay: number, callback: () => void) => {
        const timer = makeTimer(delay, callback);
        delayedTimers.push(timer);
        return timer;
      }),
      addEvent: jest.fn((config: { delay: number; callback: () => void }) => {
        const timer = makeTimer(config.delay, config.callback);
        eventTimers.push(timer);
        return timer;
      }),
    },
  };
  return {
    scene: scene as unknown as Phaser.Scene,
    graphics,
    containers,
    rectangles,
    texts,
    delayedTimers,
    eventTimers,
    tweens,
  };
}

/** 测试窥探：BuildingLayer 的私有句柄（烟雾 timer / 失败集合 / 节点表）。 */
interface NodePeek {
  readonly container: FakeContainer;
  readonly layers: Readonly<Record<BuildingLayerKey, FakeGraphics>>;
  readonly crane: FakeGraphics;
  readonly smoke: FakeGraphics;
  readonly phaseMark: FakeText;
  craneTween: { remove: jest.Mock } | null;
  building: MapBuilding;
  litWindows: number;
  slotCount: number;
  timers: FakeTimer[];
}

interface LayerPeek {
  readonly buildings: Map<string, NodePeek>;
  readonly failedIds: Set<string>;
  smokeTimer: FakeTimer | null;
  smokeTicks: number;
  readonly destroyed: boolean;
}

function peek(layer: BuildingLayer): LayerPeek {
  return layer as unknown as LayerPeek;
}

/**
 * 窗光四态（与 task-building 的映射同口径：完工=成功、地基停工=失败、其余=推进）。
 * why 在夹具里带这一维：建筑模型现在带窗光（渲染层据此点窗），夹具不补就是半个模型。
 */
function windowLightFor(state: BuildingState, failed: boolean): WindowLightState {
  if (state === 'done') return 'success';
  if (failed) return 'danger';
  return 'progress';
}

function makeBuilding(
  id: string,
  state: BuildingState,
  failed = false,
  x = 100,
  y = 100,
  cancelledOrPhase: boolean | TaskPhaseKey = false
): MapBuilding {
  // 第六参兼容两种口径（task-214 契约增补③ 与 mission_1796651148231_6 各自的夹具习惯）：
  //   传布尔 = 只给 cancelled 位；传相位串 = 直接钉相位（cancelled 顺带推出 cancelled 位）。
  const cancelled =
    typeof cancelledOrPhase === 'boolean' ? cancelledOrPhase : cancelledOrPhase === 'cancelled';
  const phase: TaskPhaseKey =
    typeof cancelledOrPhase === 'string'
      ? cancelledOrPhase
      : cancelled
        ? 'cancelled'
        : failed
          ? 'failed'
          : state === 'done'
            ? 'completed'
            : state === 'building'
              ? 'running'
              : 'queued';
  return {
    id,
    regionId: 'm1',
    x,
    y,
    state,
    visualState:
      phase === 'failed'
        ? 'damaged'
        : phase === 'cancelled'
          ? 'abandoned'
          : state === 'done'
            ? 'complete'
            : state === 'building'
              ? 'construction'
              : 'foundation',
    // 相位（@since mission_1796651148231_6）：建筑模型带六相位（记号 / 冒烟都按它裁决）。
    phase,
    failed,
    cancelled,
    windowLight: phase === 'cancelled' ? 'cancelled' : windowLightFor(state, failed),
  };
}

function makeSyncResult(
  buildings: readonly MapBuilding[],
  over: Partial<MapSyncResult> = {}
): MapSyncResult {
  return {
    regions: [
      {
        id: 'm1',
        name: '区域 m1',
        x: 0,
        y: 0,
        width: 400,
        height: 300,
        cleared: false,
        buildingCount: buildings.length,
      },
    ],
    buildings,
    completedBuildingIds: [],
    claimedBuildingIds: [],
    clearedRegionIds: [],
    ...over,
  };
}

/** 红叉笔画数：地基主体上 danger 色的线段（两笔构成叉）。 */
function dangerCrossLines(graphic: FakeGraphics): number {
  return graphic.primitives.filter(
    (primitive) => primitive.op === 'lineBetween' && primitive.color === WORLD_PALETTE.danger
  ).length;
}

/** 烟团数：烟雾画布上的 fillCircle。 */
function smokeCircles(graphic: FakeGraphics): number {
  return graphic.primitives.filter((primitive) => primitive.op === 'fillCircle').length;
}

describe('失败工地的红叉与烟雾（task_210_01）', () => {
  test('首次就是 failed：画红叉、出第一帧烟、共享 timer 开跑', () => {
    const { scene } = makeScene();
    const layer = new BuildingLayer(scene);

    layer.sync(makeSyncResult([makeBuilding('t1', 'foundation', true)]));

    const node = peek(layer).buildings.get('t1');
    expect(node).toBeDefined();
    expect(node && dangerCrossLines(node.layers.status)).toBe(2);
    expect(node && smokeCircles(node.smoke)).toBe(SMOKE_PUFF_COUNT);
    expect(peek(layer).failedIds.has('t1')).toBe(true);
    expect(peek(layer).smokeTimer).not.toBeNull();
    expect(peek(layer).smokeTimer?.delay).toBe(BUILDING_STYLE.smokeTickMs);
  });

  test('queued → failed：state 不变也重画（红叉出现 + 出烟 + timer 开跑）——本单修的缺陷', () => {
    const { scene } = makeScene();
    const layer = new BuildingLayer(scene);
    layer.sync(makeSyncResult([makeBuilding('t1', 'foundation')]));
    const node = peek(layer).buildings.get('t1');
    expect(node && dangerCrossLines(node.layers.status)).toBe(0);
    expect(node && smokeCircles(node.smoke)).toBe(0);
    const clearCountBefore = node ? node.layers.status.clearCount : 0;

    layer.sync(makeSyncResult([makeBuilding('t1', 'foundation', true)]));

    expect(node && node.layers.status.clearCount).toBe(clearCountBefore + 1);
    expect(node && dangerCrossLines(node.layers.status)).toBe(2);
    expect(node && smokeCircles(node.smoke)).toBe(SMOKE_PUFF_COUNT);
    expect(peek(layer).smokeTimer).not.toBeNull();
  });

  test('failed → queued：同 state 重画、红叉移除、烟清掉、timer remove 且句柄置空', () => {
    const { scene } = makeScene();
    const layer = new BuildingLayer(scene);
    layer.sync(makeSyncResult([makeBuilding('t1', 'foundation', true)]));
    const node = peek(layer).buildings.get('t1');
    const timer = peek(layer).smokeTimer;
    expect(timer).not.toBeNull();
    const clearCountBefore = node ? node.layers.status.clearCount : 0;

    layer.sync(makeSyncResult([makeBuilding('t1', 'foundation')]));

    expect(node && node.layers.status.clearCount).toBe(clearCountBefore + 1);
    expect(node && dangerCrossLines(node.layers.status)).toBe(0);
    expect(node && node.smoke.primitives).toHaveLength(0);
    expect(peek(layer).failedIds.size).toBe(0);
    expect(timer && timer.removed).toBe(true);
    expect(peek(layer).smokeTimer).toBeNull();
  });

  test('failed → building：红叉/烟雾退场，吊臂回归（原有行为）', () => {
    const { scene } = makeScene();
    const layer = new BuildingLayer(scene);
    layer.sync(makeSyncResult([makeBuilding('t1', 'foundation', true)]));
    const node = peek(layer).buildings.get('t1');

    layer.sync(
      makeSyncResult([makeBuilding('t1', 'building')], { claimedBuildingIds: ['t1'] })
    );

    expect(node && dangerCrossLines(node.layers.status)).toBe(0);
    expect(node && node.smoke.primitives).toHaveLength(0);
    expect(node && node.crane.primitives.length).toBeGreaterThan(0);
    expect(node && node.craneTween).not.toBeNull();
    expect(peek(layer).smokeTimer).toBeNull();
    expect(peek(layer).failedIds.size).toBe(0);
  });

  test('failed → done：烟雾退场，逐窗亮灯链启动并走完全程', () => {
    const { scene, delayedTimers } = makeScene();
    const layer = new BuildingLayer(scene);
    layer.sync(makeSyncResult([makeBuilding('t1', 'foundation', true)]));
    const node = peek(layer).buildings.get('t1');

    layer.sync(
      makeSyncResult([makeBuilding('t1', 'done')], { completedBuildingIds: ['t1'] })
    );

    expect(peek(layer).smokeTimer).toBeNull();
    expect(node && node.smoke.primitives).toHaveLength(0);
    expect(delayedTimers).toHaveLength(1);
    for (const timer of delayedTimers) timer.callback();
    expect(node && node.litWindows).toBe(1);
    // 屋顶灯：窗户全亮后才亮起（窗光色圆点；高度由确定性变体决定）。
    const lamp = node
      ? node.layers.roof.primitives.find(
          (primitive) => primitive.op === 'fillCircle' && primitive.color === WORLD_PALETTE.success
        )
      : undefined;
    expect(lamp).toBeDefined();
  });

  test('删掉失败建筑节点（任务从广播里消失）也停 timer 并清句柄', () => {
    const { scene } = makeScene();
    const layer = new BuildingLayer(scene);
    layer.sync(makeSyncResult([makeBuilding('t1', 'foundation', true)]));
    const node = peek(layer).buildings.get('t1');
    const timer = peek(layer).smokeTimer;
    expect(timer).not.toBeNull();

    layer.sync(makeSyncResult([]));

    expect(node && node.container.destroyed).toBe(true);
    expect(peek(layer).buildings.size).toBe(0);
    expect(peek(layer).failedIds.size).toBe(0);
    expect(timer && timer.removed).toBe(true);
    expect(peek(layer).smokeTimer).toBeNull();
  });
});

describe('共享烟雾 timer：全层至多一个、不叠加、失败清零即停', () => {
  test('多栋失败工地共享一个 timer；重复 sync / 新增失败工地都不叠加', () => {
    const { scene, eventTimers } = makeScene();
    const layer = new BuildingLayer(scene);

    layer.sync(
      makeSyncResult([makeBuilding('t1', 'foundation', true), makeBuilding('t2', 'foundation', true)])
    );
    expect(eventTimers).toHaveLength(1);
    expect(peek(layer).failedIds.size).toBe(2);

    layer.sync(
      makeSyncResult([makeBuilding('t1', 'foundation', true), makeBuilding('t2', 'foundation', true)])
    );
    expect(eventTimers).toHaveLength(1);

    layer.sync(
      makeSyncResult([
        makeBuilding('t1', 'foundation', true),
        makeBuilding('t2', 'foundation', true),
        makeBuilding('t3', 'foundation', true),
      ])
    );
    expect(eventTimers).toHaveLength(1);
    expect(peek(layer).failedIds.size).toBe(3);
    expect(peek(layer).smokeTimer?.delay).toBe(BUILDING_STYLE.smokeTickMs);
  });

  test('最后一个失败工地改回 queued：timer remove 且句柄清空', () => {
    const { scene, eventTimers } = makeScene();
    const layer = new BuildingLayer(scene);
    layer.sync(
      makeSyncResult([makeBuilding('t1', 'foundation', true), makeBuilding('t2', 'foundation', true)])
    );
    const timer = eventTimers[0];
    expect(timer.removed).toBe(false);

    layer.sync(
      makeSyncResult([makeBuilding('t1', 'foundation'), makeBuilding('t2', 'foundation')])
    );

    expect(timer.removed).toBe(true);
    expect(peek(layer).smokeTimer).toBeNull();
  });

  test('timer 重开时 tick 归零：烟雾相位从头走（确定性）', () => {
    const { scene } = makeScene();
    const layer = new BuildingLayer(scene);
    layer.sync(makeSyncResult([makeBuilding('t1', 'foundation', true)]));
    const timer = peek(layer).smokeTimer;
    timer && timer.callback();
    timer && timer.callback();
    expect(peek(layer).smokeTicks).toBe(2);

    // 失败清零 → timer 停；再次失败 → timer 重开，tick 计数归零（相位从头走）。
    layer.sync(makeSyncResult([makeBuilding('t1', 'foundation')]));
    expect(peek(layer).smokeTimer).toBeNull();
    layer.sync(makeSyncResult([makeBuilding('t1', 'foundation', true)]));
    expect(peek(layer).smokeTicks).toBe(0);
    timer && timer.callback();
    expect(peek(layer).smokeTicks).toBe(1);
  });
});

describe('既有三态行为不回退（施工吊臂 / 完工逐窗亮灯）', () => {
  test('地基 → 施工：吊臂绘制 + 摆动 tween；完工后吊臂停摆清理', () => {
    const { scene, tweens } = makeScene();
    const layer = new BuildingLayer(scene);
    layer.sync(makeSyncResult([makeBuilding('t1', 'foundation')]));
    const node = peek(layer).buildings.get('t1');

    layer.sync(
      makeSyncResult([makeBuilding('t1', 'building')], { claimedBuildingIds: ['t1'] })
    );
    expect(node && node.crane.primitives.length).toBeGreaterThan(0);
    expect(node && node.craneTween).not.toBeNull();
    expect(tweens).toHaveLength(1);

    layer.sync(makeSyncResult([makeBuilding('t1', 'done')], { completedBuildingIds: ['t1'] }));
    const tween = node ? node.craneTween : null;
    expect(tween).toBeNull();
    expect(tweens[0].remove).toHaveBeenCalled();
    expect(node && node.crane.primitives).toHaveLength(0);
  });

  test('完工逐窗亮灯：每个实际窗位一个一次性延时，全亮后屋顶灯亮起', () => {
    const { scene, delayedTimers } = makeScene();
    const layer = new BuildingLayer(scene);
    layer.sync(makeSyncResult([makeBuilding('t1', 'foundation')]));
    layer.sync(makeSyncResult([makeBuilding('t1', 'done')], { completedBuildingIds: ['t1'] }));

    expect(delayedTimers).toHaveLength(1);
    expect(
      delayedTimers.every(
        (timer, index) => timer.delay === index * BUILDING_STYLE.windowIntervalMs
      )
    ).toBe(true);

    const node = peek(layer).buildings.get('t1');
    expect(node && node.litWindows).toBe(0);
    delayedTimers[0].callback();
    expect(node && node.litWindows).toBe(1);
    for (const timer of delayedTimers) timer.callback();
    expect(node && node.litWindows).toBe(1);

    // 全亮：实际窗（fillRect）+ 屋顶灯（fillCircle）都是 success 色。
    const litRects = node
      ? node.layers.openings.primitives.filter(
          (primitive) => primitive.op === 'fillRect' && primitive.color === WORLD_PALETTE.success
        )
      : [];
    expect(litRects).toHaveLength(1);
    const lamp = node
      ? node.layers.roof.primitives.find(
          (primitive) =>
            primitive.op === 'fillCircle' && primitive.color === WORLD_PALETTE.success
        )
      : undefined;
    expect(lamp).toBeDefined();
  });
});

describe('destroy：共享烟雾 timer 与既有清理全到位，销毁后 sync/tick 早退', () => {
  test('destroy 幂等；timer / tween / 延时链 / 显示对象全清理；销毁后 sync、tick 都不动', () => {
    const { scene, eventTimers, delayedTimers, graphics, rectangles } = makeScene();
    const layer = new BuildingLayer(scene);
    layer.sync(
      makeSyncResult(
        [
          makeBuilding('tf', 'foundation', true),
          makeBuilding('tb', 'building'),
          makeBuilding('td', 'done'),
        ],
        { completedBuildingIds: ['td'] }
      )
    );
    const failedNode = peek(layer).buildings.get('tf');
    const buildingNode = peek(layer).buildings.get('tb');
    const smokeTimer = peek(layer).smokeTimer;
    const craneTween = buildingNode ? buildingNode.craneTween : null;
    expect(smokeTimer).not.toBeNull();
    expect(smokeTimer && smokeTimer.removed).toBe(false);
    expect(craneTween).not.toBeNull();
    expect(delayedTimers).toHaveLength(3);
    const graphicsCount = graphics.length;
    const rectanglesCount = rectangles.length;
    const smokeClearCount = failedNode ? failedNode.smoke.clearCount : 0;

    layer.destroy();

    expect(smokeTimer && smokeTimer.removed).toBe(true);
    expect(peek(layer).smokeTimer).toBeNull();
    expect(peek(layer).failedIds.size).toBe(0);
    expect(craneTween && craneTween.remove).toHaveBeenCalled();
    expect(delayedTimers.every((timer) => timer.removed)).toBe(true);
    expect(failedNode && failedNode.container.destroyed).toBe(true);
    expect(graphics.every((graphic) => graphic.destroyed)).toBe(true);

    // 幂等：再 destroy 一次无事发生（已销毁的记录不再变化）。
    layer.destroy();
    expect(peek(layer).destroyed).toBe(true);

    // 销毁后 sync 早退：不新建任何显示对象、不重开 timer。
    layer.sync(makeSyncResult([makeBuilding('tx', 'foundation', true)]));
    expect(graphics).toHaveLength(graphicsCount);
    expect(rectangles).toHaveLength(rectanglesCount);
    expect(eventTimers).toHaveLength(1);
    expect(peek(layer).buildings.size).toBe(0);

    // 销毁后残留 timer 的 tick 早退：烟雾画布不再被碰（clear 次数不变、tick 计数不涨）。
    const ticksBefore = peek(layer).smokeTicks;
    smokeTimer && smokeTimer.callback();
    expect(failedNode && failedNode.smoke.clearCount).toBe(smokeClearCount);
    expect(peek(layer).smokeTicks).toBe(ticksBefore);
  });
});

describe('烟雾 tick：只重画失败节点的烟雾（不全图重建）', () => {
  test('tick 一轮：失败节点烟雾重画；非失败地基与完工建筑的主体零触碰', () => {
    const { scene, eventTimers } = makeScene();
    const layer = new BuildingLayer(scene);
    layer.sync(
      makeSyncResult([
        makeBuilding('tf', 'foundation', true),
        makeBuilding('tk', 'foundation'),
        makeBuilding('td', 'done'),
      ])
    );
    const failedNode = peek(layer).buildings.get('tf');
    const queuedNode = peek(layer).buildings.get('tk');
    const doneNode = peek(layer).buildings.get('td');
    const queuedClearCount = queuedNode ? queuedNode.layers.base.clearCount : 0;
    const doneClearCount = doneNode ? doneNode.layers.base.clearCount : 0;
    const queuedBodyOps = queuedNode ? queuedNode.layers.base.primitives.length : 0;
    const doneBodyOps = doneNode ? doneNode.layers.base.primitives.length : 0;
    const smokeClearCount = failedNode ? failedNode.smoke.clearCount : 0;
    const timer = eventTimers[0];

    timer.callback();

    expect(peek(layer).smokeTicks).toBe(1);
    expect(failedNode && failedNode.smoke.clearCount).toBe(smokeClearCount + 1);
    expect(failedNode && smokeCircles(failedNode.smoke)).toBe(SMOKE_PUFF_COUNT);
    expect(queuedNode && queuedNode.layers.base.clearCount).toBe(queuedClearCount);
    expect(doneNode && doneNode.layers.base.clearCount).toBe(doneClearCount);
    expect(queuedNode && queuedNode.layers.base.primitives).toHaveLength(queuedBodyOps);
    expect(doneNode && doneNode.layers.base.primitives).toHaveLength(doneBodyOps);

    // 多失败节点：一轮 tick 每个失败工地各重画一次（互不遗漏）。
    layer.sync(
      makeSyncResult([
        makeBuilding('tf', 'foundation', true),
        makeBuilding('tk', 'foundation'),
        makeBuilding('t2f', 'foundation', true),
      ])
    );
    const secondFailed = peek(layer).buildings.get('t2f');
    const failedClearBefore = failedNode ? failedNode.smoke.clearCount : 0;
    const secondClearBefore = secondFailed ? secondFailed.smoke.clearCount : 0;
    timer.callback();
    expect(failedNode && failedNode.smoke.clearCount).toBe(failedClearBefore + 1);
    expect(secondFailed && secondFailed.smoke.clearCount).toBe(secondClearBefore + 1);
    expect(queuedNode && queuedNode.layers.base.clearCount).toBe(queuedClearCount);
  });
});

describe('烟雾相位：按建筑 id 确定性错开（禁 Math.random）', () => {
  test('同一 id 恒定；相位落在 [0, period)；不同 id 至少两档', () => {
    const period = BUILDING_STYLE.smokePeriodMs;
    expect(smokePhaseForId('t1', period)).toBe(smokePhaseForId('t1', period));
    const ids = ['t1', 't2', 't3', 'task-a', 'task-b', 'stratix:region:unassigned'];
    const phases = ids.map((id) => smokePhaseForId(id, period));
    for (const phase of phases) {
      expect(phase).toBeGreaterThanOrEqual(0);
      expect(phase).toBeLessThan(period);
    }
    expect(new Set(phases).size).toBeGreaterThan(1);
  });
});

describe('六相位在建筑上的可辨表现（@since mission_1796651148231_6）', () => {
  test('失败 = 红叉 + 冒烟；取消 = 灰斜杠 + 不冒烟（两种结局分得开）', () => {
    const { scene } = makeScene();
    const layer = new BuildingLayer(scene);

    layer.sync(
      makeSyncResult([
        makeBuilding('tf', 'foundation', true, 100, 100, 'failed'),
        makeBuilding('tc', 'foundation', true, 200, 100, 'cancelled'),
      ])
    );

    const failedNode = peek(layer).buildings.get('tf');
    const cancelledNode = peek(layer).buildings.get('tc');

    // 失败：两笔 danger 色的叉 + 三团烟。
    expect(failedNode && dangerCrossLines(failedNode.layers.status)).toBe(2);
    expect(failedNode && smokeCircles(failedNode.smoke)).toBe(SMOKE_PUFF_COUNT);
    // 取消：只有一笔斜杠（不是叉），且**不冒烟**。
    expect(cancelledNode && dangerCrossLines(cancelledNode.layers.status)).toBe(0);
    expect(cancelledNode && cancelledNode.layers.status.primitives.filter((p) => p.op === 'lineBetween').length).toBe(1);
    expect(cancelledNode && smokeCircles(cancelledNode.smoke)).toBe(0);
    // 只有失败进失败集合（共享烟雾 timer 的依据）。
    expect(peek(layer).failedIds.has('tf')).toBe(true);
    expect(peek(layer).failedIds.has('tc')).toBe(false);
  });

  test('推进中 = 吊臂摆动；等裁决 = 吊臂停摆 + 头顶问号（工程暂停）', () => {
    const { scene } = makeScene();
    const layer = new BuildingLayer(scene);

    layer.sync(makeSyncResult([makeBuilding('tr', 'building', false, 100, 100, 'running')]));
    const runningNode = peek(layer).buildings.get('tr');
    expect(runningNode && runningNode.craneTween).not.toBeNull();
    expect(runningNode && runningNode.phaseMark.visible).toBe(false);

    layer.sync(
      makeSyncResult([makeBuilding('tr', 'building', false, 100, 100, 'awaiting_approval')])
    );
    // 吊臂停（tween 移除、句柄置空）⇒ 画面上是「暂停的工地」。
    expect(runningNode && runningNode.craneTween).toBeNull();
    // 头顶问号挂上。
    expect(runningNode && runningNode.phaseMark.visible).toBe(true);
    expect(runningNode && runningNode.phaseMark.text).toBe('?');
  });

  test('排队 / 完工 不挂问号（记号只给待裁决）', () => {
    const { scene } = makeScene();
    const layer = new BuildingLayer(scene);
    layer.sync(
      makeSyncResult([
        makeBuilding('tq', 'foundation', false, 100, 100, 'queued'),
        makeBuilding('td', 'done', false, 200, 100, 'completed'),
      ])
    );
    const queuedNode = peek(layer).buildings.get('tq');
    const doneNode = peek(layer).buildings.get('td');
    expect(queuedNode && queuedNode.phaseMark.visible).toBe(false);
    expect(doneNode && doneNode.phaseMark.visible).toBe(false);
  });

  test('同为施工态的相位变化只改记号与吊臂，不重画六层', () => {
    const { scene } = makeScene();
    const layer = new BuildingLayer(scene);
    layer.sync(makeSyncResult([makeBuilding('t1', 'building', false, 100, 100, 'running')]));
    const node = peek(layer).buildings.get('t1');
    const clearBefore = node ? Object.values(node.layers).map((graphic) => graphic.clearCount) : [];

    layer.sync(
      makeSyncResult([makeBuilding('t1', 'building', false, 100, 100, 'awaiting_approval')])
    );
    expect(node && Object.values(node.layers).map((graphic) => graphic.clearCount)).toEqual(
      clearBefore
    );
    expect(node?.phaseMark.visible).toBe(true);
  });
});


describe('建筑合成器：六层增量接线与 mission 窗位表', () => {
  test('地基 → 施工 → 隐藏只切层可见性，六层绘制原语都不重画', () => {
    const { scene } = makeScene();
    const layer = new BuildingLayer(scene);
    layer.sync(makeSyncResult([makeBuilding('t1', 'foundation')]));
    const node = peek(layer).buildings.get('t1');
    const clearCounts = () => Object.values(node!.layers).map((graphic) => graphic.clearCount);
    const before = clearCounts();

    layer.sync(makeSyncResult([makeBuilding('t1', 'building')]));
    expect(node?.layers.accessory.visible).toBe(true);
    expect(clearCounts()).toEqual(before);

    layer.sync(
      makeSyncResult([{ ...makeBuilding('t1', 'foundation'), visualState: 'hidden' }])
    );
    expect(node && Object.values(node.layers).every((graphic) => !graphic.visible)).toBe(true);
    expect(clearCounts()).toEqual(before);
  });

  test('窗数随同 mission 任务数从 2 增至 4，完工延时链也按 4 扇窗', () => {
    const { scene, delayedTimers } = makeScene();
    const layer = new BuildingLayer(scene);
    layer.sync(
      makeSyncResult([makeBuilding('t1', 'foundation'), makeBuilding('t2', 'building')])
    );
    expect(peek(layer).buildings.get('t1')?.slotCount).toBe(2);
    expect(peek(layer).buildings.get('t1')?.layers.openings.primitives).toHaveLength(2);

    layer.sync(
      makeSyncResult([
        makeBuilding('t1', 'done'),
        makeBuilding('t2', 'building'),
        makeBuilding('t3', 'foundation', true),
        makeBuilding('t4', 'foundation', false, 100, 100, 'cancelled'),
        ],
        { completedBuildingIds: ['t1'] }
      )
    );

    const node = peek(layer).buildings.get('t1');
    expect(node?.slotCount).toBe(4);
    expect(node?.layers.openings.primitives).toHaveLength(4);
    expect(delayedTimers).toHaveLength(4);
    for (const timer of delayedTimers) timer.callback();
    expect(node?.layers.openings.primitives.map((primitive) => primitive.color)).toEqual([
      WORLD_PALETTE.success,
      WORLD_PALETTE.progress,
      WORLD_PALETTE.danger,
      WORLD_WINDOW_LIGHT_COLORS.cancelled,
    ]);

    layer.sync(
      makeSyncResult([
        makeBuilding('t1', 'done'),
        makeBuilding('t2', 'building'),
        makeBuilding('t3', 'foundation', true),
        makeBuilding('t4', 'foundation', false, 100, 100, 'cancelled'),
        makeBuilding('t5', 'foundation'),
      ])
    );
    expect(node?.slotCount).toBe(5);
    expect(node?.litWindows).toBe(5);
    expect(node?.layers.openings.primitives[4].color).toBe(WORLD_PALETTE.progress);
  });

  test('任务超过工序槽时窗数封顶 6', () => {
    const { scene } = makeScene();
    const layer = new BuildingLayer(scene);
    const buildings = Array.from({ length: WINDOW_COUNT + 1 }, (_, index) =>
      makeBuilding(`t${index}`, 'foundation')
    );
    layer.sync(makeSyncResult(buildings));

    for (const building of buildings) {
      const node = peek(layer).buildings.get(building.id);
      expect(node?.slotCount).toBe(WINDOW_COUNT);
      expect(node?.layers.openings.primitives).toHaveLength(WINDOW_COUNT);
    }
  });

  test('当前状态视图只保留当前任务节点，不渲染历史进度元素', () => {
    const { scene, texts, containers, delayedTimers } = makeScene();
    const layer = new BuildingLayer(scene);
    layer.sync(makeSyncResult([makeBuilding('current', 'building')]));
    layer.sync(makeSyncResult([makeBuilding('current', 'done')]));

    expect(peek(layer).buildings.size).toBe(1);
    expect(peek(layer).buildings.get('current')?.building.phase).toBe('completed');
    expect(containers).toHaveLength(1);
    expect(texts.map((item) => item.text)).toEqual(['?']);
    expect(delayedTimers).toHaveLength(0);
  });

  test('下游工位从阻塞到可点亮时，实际窗光同步重画', () => {
    const { scene } = makeScene();
    const layer = new BuildingLayer(scene);
    layer.sync(makeSyncResult([{ ...makeBuilding('dependent', 'building'), stationLit: false }]));
    const node = peek(layer).buildings.get('dependent')!;
    expect(node.litWindows).toBe(0);
    expect(node.layers.openings.primitives.some((primitive) =>
      primitive.color === WORLD_PALETTE.progress && primitive.alpha > 0
    )).toBe(false);

    layer.sync(makeSyncResult([{ ...makeBuilding('dependent', 'building'), stationLit: true }]));

    expect(node.layers.openings.primitives.some((primitive) =>
      primitive.color === WORLD_PALETTE.progress && primitive.alpha > 0
    )).toBe(true);
  });
});

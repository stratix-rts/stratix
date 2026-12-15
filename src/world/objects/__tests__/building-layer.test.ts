/**
 * 静态设施显示层：D1 后任务相位不再进入建筑渲染。
 * 原三态、红叉、烟雾、吊臂与完工窗灯用例逐条改写为跨相位不变与零任务特效守卫。
 * @jest-environment node
 */

jest.mock('phaser', () => ({
  __esModule: true,
  default: { Textures: { FilterMode: { NEAREST: 'nearest' } } },
}));

import { BuildingLayer } from '../building-layer';
import {
  compositionBytes,
  facilitySeed,
  type BuildingComposition,
} from '../../appearance/building-composer';
import {
  BUILDING_MAX_SLOTS,
  type BuildingLayerKey,
} from '../../appearance/building-part-registry';
import { BUILDING_SAMPLE_RECIPES } from '../../appearance/__tests__/helpers/building-sample-recipes';
import { WORLD_PALETTE, WORLD_TIME_TOKENS } from '../../theme';
import type { CharacterTask, MissionView } from '../../../core/types';
import { MapBoard, type MapFacility, type MapSyncResult } from '../task-building';

interface DrawOp {
  readonly op: string;
  readonly color: number;
  readonly alpha: number;
  readonly args: number[];
}

class FakeGraphics {
  destroyed = false;
  visible = true;
  clearCount = 0;
  readonly primitives: DrawOp[] = [];
  private color = 0;
  private alpha = 1;
  setDepth(): this { return this; }
  setPosition(): this { return this; }
  setVisible(visible: boolean): this { this.visible = visible; return this; }
  clear(): this { this.clearCount += 1; this.primitives.length = 0; return this; }
  lineStyle(_width: number, color: number, alpha: number): this {
    this.color = color; this.alpha = alpha; return this;
  }
  fillStyle(color: number, alpha: number): this { this.color = color; this.alpha = alpha; return this; }
  lineBetween(...args: number[]): this { return this.push('lineBetween', args); }
  fillRect(...args: number[]): this { return this.push('fillRect', args); }
  fillCircle(...args: number[]): this { return this.push('fillCircle', args); }
  strokeRect(...args: number[]): this { return this.push('strokeRect', args); }
  destroy(): void { this.destroyed = true; }
  private push(op: string, args: number[]): this {
    this.primitives.push({ op, color: this.color, alpha: this.alpha, args });
    return this;
  }
}

class FakeContainer {
  destroyed = false;
  readonly children: unknown[] = [];
  constructor(public x: number, public y: number, children: unknown[] = []) {
    this.children.push(...children);
  }
  add(...objects: unknown[]): this { this.children.push(...objects); return this; }
  setPosition(x: number, y: number): this { this.x = x; this.y = y; return this; }
  setDepth(): this { return this; }
  setAlpha(): this { return this; }
  destroy(): void {
    this.destroyed = true;
    for (const child of this.children) (child as { destroy?: () => void }).destroy?.();
    this.children.length = 0;
  }
}

class FakeRectangle {
  destroyed = false;
  constructor(public x: number, public y: number, public width: number, public height: number) {}
  setRounded(): this { return this; }
  setDepth(): this { return this; }
  setPosition(x: number, y: number): this { this.x = x; this.y = y; return this; }
  setSize(width: number, height: number): this { this.width = width; this.height = height; return this; }
  destroy(): void { this.destroyed = true; }
}

class FakeText {
  destroyed = false;
  constructor(public text: string) {}
  setOrigin(): this { return this; }
  setDepth(): this { return this; }
  destroy(): void { this.destroyed = true; }
}

function makeScene() {
  const graphics: FakeGraphics[] = [];
  const containers: FakeContainer[] = [];
  const rectangles: FakeRectangle[] = [];
  const texts: FakeText[] = [];
  const delayedTimers: unknown[] = [];
  const eventTimers: unknown[] = [];
  const tweens: { remove: jest.Mock }[] = [];
  const scene = {
    add: {
      graphics: jest.fn(() => {
        const value = new FakeGraphics(); graphics.push(value); return value;
      }),
      container: jest.fn((x: number, y: number, children?: unknown[]) => {
        const value = new FakeContainer(x, y, children); containers.push(value); return value;
      }),
      rectangle: jest.fn((x: number, y: number, width: number, height: number) => {
        const value = new FakeRectangle(x, y, width, height); rectangles.push(value); return value;
      }),
      text: jest.fn((_x: number, _y: number, text: string) => {
        const value = new FakeText(text); texts.push(value); return value;
      }),
    },
    tweens: {
      add: jest.fn(() => {
        const value = { remove: jest.fn() }; tweens.push(value); return value;
      }),
    },
    time: {
      delayedCall: jest.fn(() => {
        const value = {}; delayedTimers.push(value); return value;
      }),
      addEvent: jest.fn(() => {
        const value = {}; eventTimers.push(value); return value;
      }),
    },
  };
  return {
    scene: scene as unknown as Phaser.Scene,
    graphics, containers, rectangles, texts, delayedTimers, eventTimers, tweens,
  };
}

interface NodePeek {
  readonly container: FakeContainer;
  readonly layers: Readonly<Record<BuildingLayerKey, FakeGraphics>>;
  facility: MapFacility;
  composition: BuildingComposition;
}

function peek(layer: BuildingLayer) {
  return layer as unknown as {
    readonly buildings: Map<string, NodePeek>;
    readonly facilityIdByTaskId: Map<string, string>;
    readonly destroyed: boolean;
  };
}

function task(id: string, status: CharacterTask['status'], kind = 'research'): CharacterTask {
  return {
    id, characterId: 'ch-1', prompt: id, status, createdAt: 1,
    startedAt: null, endedAt: null, output: '', missionId: 'm1', kind,
  };
}

function mission(): MissionView {
  return { id: 'm1', title: '区域 m1', phase: 'running', unitIds: [], createdAt: 1 };
}

function syncTasks(tasks: readonly CharacterTask[]): MapSyncResult {
  const result = new MapBoard().sync([mission()], tasks);
  return { ...result, clearedRegionIds: [] };
}

function syncWith(statuses: readonly CharacterTask['status'][]): MapSyncResult {
  return syncTasks(statuses.map((status, index) => task(`t${index}`, status)));
}

function onlyNode(layer: BuildingLayer): NodePeek {
  const nodes = [...peek(layer).buildings.values()];
  expect(nodes).toHaveLength(1);
  return nodes[0];
}

function clearCounts(node: NodePeek): number[] {
  return Object.values(node.layers).map((graphic) => graphic.clearCount);
}

describe('失败与取消不再产生建筑特效', () => {
  test('首次就是 failed：只有静态设施，无红叉、烟雾或共享 timer', () => {
    const { scene, delayedTimers, eventTimers, texts, tweens } = makeScene();
    const layer = new BuildingLayer(scene);
    layer.sync(syncWith(['failed']));
    const node = onlyNode(layer);
    expect(node.layers.status.primitives).toEqual([]);
    expect(node.layers.status.visible).toBe(false);
    expect(Object.values(node.layers).flatMap((graphic) => graphic.primitives)
      .every((primitive) => primitive.color !== WORLD_PALETTE.danger)).toBe(true);
    expect(delayedTimers).toHaveLength(0);
    expect(eventTimers).toHaveLength(0);
    expect(texts).toHaveLength(0);
    expect(tweens).toHaveLength(0);
  });

  test('queued → failed：设施字节与六层绘制次数不变', () => {
    const { scene, eventTimers } = makeScene();
    const layer = new BuildingLayer(scene);
    layer.sync(syncWith(['queued']));
    const node = onlyNode(layer);
    const bytes = compositionBytes(node.composition);
    const clears = clearCounts(node);
    layer.sync(syncWith(['failed']));
    expect(compositionBytes(node.composition)).toEqual(bytes);
    expect(clearCounts(node)).toEqual(clears);
    expect(node.layers.status.primitives).toEqual([]);
    expect(eventTimers).toHaveLength(0);
  });

  test('failed → queued：无状态件清理、烟 timer 或假完成演出', () => {
    const { scene, delayedTimers, eventTimers } = makeScene();
    const layer = new BuildingLayer(scene);
    layer.sync(syncWith(['failed']));
    const node = onlyNode(layer);
    const bytes = compositionBytes(node.composition);
    const clears = clearCounts(node);
    layer.sync(syncWith(['queued']));
    expect(compositionBytes(node.composition)).toEqual(bytes);
    expect(clearCounts(node)).toEqual(clears);
    expect(delayedTimers).toHaveLength(0);
    expect(eventTimers).toHaveLength(0);
  });

  test('failed → running：没有吊臂、摆动 tween 或烟雾退场过程', () => {
    const { scene, tweens, eventTimers } = makeScene();
    const layer = new BuildingLayer(scene);
    layer.sync(syncWith(['failed']));
    const node = onlyNode(layer);
    const bytes = compositionBytes(node.composition);
    layer.sync(syncWith(['running']));
    expect(compositionBytes(node.composition)).toEqual(bytes);
    expect(node).not.toHaveProperty('crane');
    expect(node).not.toHaveProperty('craneTween');
    expect(tweens).toHaveLength(0);
    expect(eventTimers).toHaveLength(0);
  });

  test('failed → completed：区域可点亮，但无逐窗亮灯链且设施字节不变', () => {
    const { scene, delayedTimers, eventTimers, texts } = makeScene();
    const layer = new BuildingLayer(scene);
    const board = new MapBoard();
    layer.sync({ ...board.sync([mission()], [task('t1', 'failed')]), clearedRegionIds: [] });
    const node = onlyNode(layer);
    const bytes = compositionBytes(node.composition);
    const clears = clearCounts(node);
    layer.sync(board.sync([mission()], [task('t1', 'completed')]));
    expect(texts.map((item) => item.text)).toEqual(['区域 m1', '区域点亮']);
    expect(delayedTimers).toHaveLength(0);
    expect(eventTimers).toHaveLength(0);
    expect(compositionBytes(node.composition)).toEqual(bytes);
    expect(clearCounts(node)).toEqual(clears);
  });

  test('删掉失败任务对应的设施节点时直接销毁，不停留烟 timer', () => {
    const { scene, eventTimers } = makeScene();
    const layer = new BuildingLayer(scene);
    layer.sync(syncWith(['failed']));
    const node = onlyNode(layer);
    layer.sync(new MapBoard().sync([], []));
    expect(node.container.destroyed).toBe(true);
    expect(peek(layer).buildings.size).toBe(0);
    expect(eventTimers).toHaveLength(0);
  });
});

describe('多设施与确定性：没有共享任务特效时钟', () => {
  test('多任务按设施类型去重；重复 sync 与新增类型都不创建事件 timer', () => {
    const { scene, eventTimers } = makeScene();
    const layer = new BuildingLayer(scene);
    const tasks = [
      task('t1', 'failed', 'research'), task('t2', 'failed', 'writing'),
      task('t3', 'cancelled', 'art'), task('t4', 'running', 'code'),
    ];
    layer.sync(syncTasks(tasks));
    expect(peek(layer).facilityIdByTaskId.size).toBe(4);
    expect(peek(layer).buildings.size).toBe(3);
    const containers = [...peek(layer).buildings.values()].map((node) => node.container);
    layer.sync(syncTasks(tasks));
    expect([...peek(layer).buildings.values()].map((node) => node.container)).toEqual(containers);
    expect(eventTimers).toHaveLength(0);
  });

  test('多个失败任务全部回 queued：设施保留且无任何 timer 清理语义', () => {
    const { scene, eventTimers } = makeScene();
    const layer = new BuildingLayer(scene);
    layer.sync(syncWith(['failed', 'failed']));
    const node = onlyNode(layer);
    const bytes = compositionBytes(node.composition);
    layer.sync(syncWith(['queued', 'queued']));
    expect(peek(layer).buildings.size).toBe(1);
    expect(compositionBytes(node.composition)).toEqual(bytes);
    expect(eventTimers).toHaveLength(0);
  });

  test('设施删除后重建仍按稳定 id 得到同字节，不存在 tick 相位重置', () => {
    const { scene, eventTimers } = makeScene();
    const layer = new BuildingLayer(scene);
    layer.sync(syncWith(['failed']));
    const first = onlyNode(layer);
    const bytes = compositionBytes(first.composition);
    layer.sync(new MapBoard().sync([], []));
    layer.sync(syncWith(['failed']));
    const restored = onlyNode(layer);
    expect(restored).not.toBe(first);
    expect(compositionBytes(restored.composition)).toEqual(bytes);
    expect(eventTimers).toHaveLength(0);
  });

  test('queued → running → completed 全程没有吊臂或其清理 tween', () => {
    const { scene, tweens } = makeScene();
    const layer = new BuildingLayer(scene);
    layer.sync(syncWith(['queued']));
    const node = onlyNode(layer);
    const bytes = compositionBytes(node.composition);
    layer.sync(syncWith(['running']));
    layer.sync(syncWith(['completed']));
    expect(compositionBytes(node.composition)).toEqual(bytes);
    expect(node).not.toHaveProperty('craneTween');
    expect(tweens).toHaveLength(0);
  });

  test('完工不建逐窗延时：六扇窗始终使用同一环境色', () => {
    const { scene, delayedTimers } = makeScene();
    const layer = new BuildingLayer(scene);
    layer.sync(syncWith(['queued']));
    const node = onlyNode(layer);
    const before = node.layers.openings.primitives.map((primitive) => primitive.color);
    layer.sync(syncWith(['completed']));
    expect(delayedTimers).toHaveLength(0);
    expect(node.layers.openings.primitives).toHaveLength(BUILDING_MAX_SLOTS);
    expect(node.layers.openings.primitives.map((primitive) => primitive.color)).toEqual(before);
    expect(new Set(before)).toEqual(new Set([WORLD_TIME_TOKENS.night.windowLight]));
  });
});

describe('destroy、重复对账与稳定种子', () => {
  test('destroy 幂等；高亮 tween 与显示对象全清理，销毁后 sync 不重建', () => {
    const { scene, graphics, containers, rectangles, tweens, eventTimers, delayedTimers } = makeScene();
    const layer = new BuildingLayer(scene);
    layer.sync(syncWith(['failed', 'running', 'completed']));
    layer.highlight('t0');
    expect(tweens).toHaveLength(1);
    const graphicsCount = graphics.length;
    layer.destroy();
    expect(tweens[0].remove).toHaveBeenCalledTimes(1);
    expect(graphics.every((graphic) => graphic.destroyed)).toBe(true);
    expect(containers.every((container) => container.destroyed)).toBe(true);
    expect(rectangles.every((rectangle) => rectangle.destroyed)).toBe(true);
    expect(peek(layer).buildings.size).toBe(0);
    layer.destroy();
    layer.sync(syncWith(['failed']));
    expect(peek(layer).destroyed).toBe(true);
    expect(graphics).toHaveLength(graphicsCount);
    expect(eventTimers).toHaveLength(0);
    expect(delayedTimers).toHaveLength(0);
  });

  test('重复对账一轮：所有设施主体零触碰，无失败节点烟雾重画', () => {
    const { scene, eventTimers } = makeScene();
    const layer = new BuildingLayer(scene);
    layer.sync(syncTasks([
      task('tf', 'failed', 'research'), task('tk', 'queued', 'art'), task('td', 'completed', 'code'),
    ]));
    const nodes = [...peek(layer).buildings.values()];
    const before = nodes.map(clearCounts);
    const bytes = nodes.map((node) => compositionBytes(node.composition));
    layer.sync(syncTasks([
      task('tf', 'failed', 'research'), task('tk', 'queued', 'art'), task('td', 'completed', 'code'),
    ]));
    expect(nodes.map(clearCounts)).toEqual(before);
    expect(nodes.map((node) => compositionBytes(node.composition))).toEqual(bytes);
    expect(eventTimers).toHaveLength(0);
  });

  test('同一设施 id 种子恒定，不同 id 至少两档，合成不消费 Math.random', () => {
    const random = jest.spyOn(Math, 'random');
    try {
      const ids = ['t1', 't2', 't3', 'task-a', 'task-b', 'stratix:region:unassigned'];
      const seeds = ids.map((id) => facilitySeed(id));
      expect(facilitySeed('t1')).toBe(facilitySeed('t1'));
      expect(seeds.every((seed) => Number.isInteger(seed) && seed >= 0)).toBe(true);
      expect(new Set(seeds).size).toBeGreaterThan(1);
      const { scene } = makeScene();
      const layer = new BuildingLayer(scene);
      layer.sync(syncWith(['running']));
      expect(random).not.toHaveBeenCalled();
    } finally {
      random.mockRestore();
    }
  });
});

describe('六相位不进入建筑可见性与状态记号', () => {
  test('失败与取消输出完全相同，无红叉、灰斜杠或烟雾差别', () => {
    const { scene, eventTimers } = makeScene();
    const layer = new BuildingLayer(scene);
    layer.sync(syncWith(['failed']));
    const node = onlyNode(layer);
    const failedBytes = compositionBytes(node.composition);
    const clears = clearCounts(node);
    layer.sync(syncWith(['cancelled']));
    expect(compositionBytes(node.composition)).toEqual(failedBytes);
    expect(clearCounts(node)).toEqual(clears);
    expect(node.layers.status.primitives).toEqual([]);
    expect(node.layers.status.visible).toBe(false);
    expect(eventTimers).toHaveLength(0);
  });

  test('running 与 awaiting_approval 都无吊臂、停摆 tween 或头顶问号', () => {
    const { scene, texts, tweens } = makeScene();
    const layer = new BuildingLayer(scene);
    layer.sync(syncWith(['running']));
    const node = onlyNode(layer);
    const bytes = compositionBytes(node.composition);
    layer.sync(syncWith(['awaiting_approval']));
    expect(compositionBytes(node.composition)).toEqual(bytes);
    expect(node).not.toHaveProperty('phaseMark');
    expect(texts).toHaveLength(0);
    expect(tweens).toHaveLength(0);
  });

  test('queued 与 completed 都不挂问号或完成记号', () => {
    const { scene, texts, delayedTimers } = makeScene();
    const layer = new BuildingLayer(scene);
    layer.sync(syncWith(['queued']));
    const node = onlyNode(layer);
    const bytes = compositionBytes(node.composition);
    layer.sync(syncWith(['completed']));
    expect(node).not.toHaveProperty('phaseMark');
    expect(node.layers.status.primitives).toEqual([]);
    expect(compositionBytes(node.composition)).toEqual(bytes);
    expect(texts).toHaveLength(0);
    expect(delayedTimers).toHaveLength(0);
  });

  test('running → awaiting_approval 六层原语与可见性都不变', () => {
    const { scene } = makeScene();
    const layer = new BuildingLayer(scene);
    layer.sync(syncWith(['running']));
    const node = onlyNode(layer);
    const clears = clearCounts(node);
    const visible = Object.values(node.layers).map((graphic) => graphic.visible);
    layer.sync(syncWith(['awaiting_approval']));
    expect(clearCounts(node)).toEqual(clears);
    expect(Object.values(node.layers).map((graphic) => graphic.visible)).toEqual(visible);
  });
});

describe('建筑合成器：配方可见层与固定窗位', () => {
  test('可见层只由配方决定；包配方提供变体与版本签名，任何相位都无隐藏态', () => {
    const { scene } = makeScene();
    const layer = new BuildingLayer(scene, { recipes: BUILDING_SAMPLE_RECIPES });
    layer.sync(syncWith(['queued']));
    const node = onlyNode(layer);
    expect(node.composition.spec.variant).toBe('tower');
    expect(node.composition.spec.recipeSignature).toContain('sample-library-tower');
    expect(node.composition.visibleLayers).toEqual(['base', 'wall', 'openings', 'roof']);
    const clears = clearCounts(node);
    for (const status of ['running', 'completed', 'failed', 'cancelled'] as const) {
      layer.sync(syncWith([status]));
      expect(node.composition.visibleLayers).toEqual(['base', 'wall', 'openings', 'roof']);
      expect(clearCounts(node)).toEqual(clears);
    }
    expect(node.layers.accessory.visible).toBe(false);
    expect(node.layers.status.visible).toBe(false);
  });

  test('同区域任务从 2 增至 4，设施窗数固定 6 且无完工延时链', () => {
    const { scene, delayedTimers } = makeScene();
    const layer = new BuildingLayer(scene);
    layer.sync(syncWith(['queued', 'running']));
    const node = onlyNode(layer);
    const bytes = compositionBytes(node.composition);
    expect(node.layers.openings.primitives).toHaveLength(BUILDING_MAX_SLOTS);
    layer.sync(syncWith(['completed', 'running', 'failed', 'cancelled']));
    expect(peek(layer).buildings.size).toBe(1);
    expect(node.layers.openings.primitives).toHaveLength(BUILDING_MAX_SLOTS);
    expect(compositionBytes(node.composition)).toEqual(bytes);
    expect(delayedTimers).toHaveLength(0);
  });

  test('任务超过工序槽时仍只有去重设施与固定 6 扇窗', () => {
    const { scene } = makeScene();
    const layer = new BuildingLayer(scene);
    const statuses = Array.from({ length: BUILDING_MAX_SLOTS + 1 }, () => 'queued' as const);
    layer.sync(syncWith(statuses));
    const node = onlyNode(layer);
    expect(peek(layer).facilityIdByTaskId.size).toBe(BUILDING_MAX_SLOTS + 1);
    expect(node.layers.openings.primitives).toHaveLength(BUILDING_MAX_SLOTS);
  });

  test('当前任务与历史任务混排只保留静态设施，不渲染历史进度元素', () => {
    const { scene, texts, containers, delayedTimers } = makeScene();
    const layer = new BuildingLayer(scene);
    layer.sync(syncTasks([task('current', 'running'), task('history', 'completed')]));
    const node = onlyNode(layer);
    const bytes = compositionBytes(node.composition);
    layer.sync(syncTasks([task('current', 'running')]));
    expect(peek(layer).buildings.size).toBe(1);
    expect(peek(layer).facilityIdByTaskId.size).toBe(1);
    expect(compositionBytes(node.composition)).toEqual(bytes);
    expect(containers).toHaveLength(1);
    expect(texts).toHaveLength(0);
    expect(delayedTimers).toHaveLength(0);
  });

  test('下游工位从阻塞到可点亮时，锚点标志更新但设施窗光不重画', () => {
    const { scene } = makeScene();
    const layer = new BuildingLayer(scene);
    const dependent = { ...task('dependent', 'running'), dependsOn: ['upstream'] };
    layer.sync(syncTasks([task('upstream', 'queued'), dependent]));
    const node = onlyNode(layer);
    const bytes = compositionBytes(node.composition);
    const clears = clearCounts(node);
    layer.sync(syncTasks([task('upstream', 'completed'), dependent]));
    expect(compositionBytes(node.composition)).toEqual(bytes);
    expect(clearCounts(node)).toEqual(clears);
    expect(node.composition.spec).not.toHaveProperty('stationLit');
    expect(node.composition.spec).not.toHaveProperty('windowLights');
  });
});

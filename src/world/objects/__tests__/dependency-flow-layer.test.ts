/**
 * 单测：**依赖接力光路显示层**（world/objects/dependency-flow-layer.ts，task_210_02 / M1②）。
 *
 * 覆盖（任务卡验收②）：
 *   ① 空任务不画：sync([]) 不建节点、不开时钟；
 *   ② 流光：flowing 边画底线 + 脉冲，全层共享**至多一个**时钟（repeat sync 不叠加），
 *      tick 只重画 flowing 边、脉冲沿真实线段推进（确定性相位，无 Math.random）；
 *   ③ 时钟开停对账：最后一个 flowing 消失（改态或删节点）时钟 remove 且句柄置空；
 *      流光回归时时钟重开且 tick 计数归零；
 *   ④ 断红 / 灰化 / 缺失三态的绘制口径：断口 + ✕、灰色虚线、缺失端 null 时只在
 *      **已知一端**画审计环（绝不朝猜出来的方向补线；两端都缺失就什么都不画）；
 *   ⑤ 重复同步幂等（画面没变不重画）、节点随边删除销毁、destroy 完整清理（幂等、
 *      销毁后 sync 早退、残留时钟的 tick 早退）；
 *   ⑥（R2 父复核返修）**方向箭头**：flowing / blocked / broken 三态在 segment.to 各有
 *      两臂箭头，几何上（向量点积 / 端点关系）证明指向 segment.to，颜色透明度跟随状态；
 *      missing 无箭头（连传入伪造 segment 也不画）；零长线段不画箭头不抛错；
 *   ⑦（R2 父复核返修）**深度随现态双向切换**：missing ↔ 非 missing 反复翻转，深度
 *      跟着 marker ↔ line 走，不再残留首建时的深度（R1 缺陷回归）。
 *
 * why 打 Phaser 桩：node 环境跑不起 Phaser（无 window/document）——
 *   被测的 sync/destroy/tick 只碰 add.graphics / time.addEvent，桩记录绘制原语与
 *   定时器句柄，断言「观察到的 mock 行为」，不读源码字符串。
 *
 * @jest-environment node
 *
 * @since v3.3（task_210_02）
 */

jest.mock('phaser', () => ({
  __esModule: true,
  default: { Textures: { FilterMode: { NEAREST: 'nearest' } } },
}));

import { DependencyFlowLayer, DEPENDENCY_FLOW_DEPTH, MISSING_RING_RADIUS } from '../dependency-flow-layer';
import type { DependencyFlowEdge, FlowSegment } from '../dependency-flow';
import { DEFAULT_UNIT_COLOR, WORLD_PALETTE } from '../../theme';

/** Graphics 桩记录的一条绘制原语（带绘制时的活跃颜色/透明度）。 */
interface DrawOp {
  readonly op: 'lineBetween' | 'fillCircle';
  readonly color: number;
  readonly alpha: number;
  readonly args: number[];
}

/** Graphics 桩：记录自上次 clear() 以来的绘制原语 + clear 次数（重画行为的观察口）。 */
class FakeGraphics {
  destroyed = false;
  depth = 0;
  clearCount = 0;
  readonly primitives: DrawOp[] = [];
  private currentColor = 0;
  private currentAlpha = 1;

  setDepth(depth: number): this {
    this.depth = depth;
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
    this.primitives.push({ op: 'lineBetween', color: this.currentColor, alpha: this.currentAlpha, args });
    return this;
  }

  fillCircle(...args: number[]): this {
    this.primitives.push({ op: 'fillCircle', color: this.currentColor, alpha: this.currentAlpha, args });
    return this;
  }

  destroy(): void {
    this.destroyed = true;
  }
}

/** 共享时钟桩：句柄可 remove（记录 removed），callback 可手动调用（模拟 tick）。 */
class FakeTimer {
  removed = false;
  constructor(
    readonly delay: number,
    readonly repeat: number,
    readonly callback: () => void
  ) {}

  remove(_dispatch?: boolean): void {
    this.removed = true;
  }

  tick(): void {
    this.callback();
  }
}

/** 场景桩：只提供被测层用到的 add.graphics 与 time.addEvent。 */
class FakeScene {
  readonly graphics: FakeGraphics[] = [];
  readonly timers: FakeTimer[] = [];
  readonly add = {
    graphics: (): FakeGraphics => {
      const graphic = new FakeGraphics();
      this.graphics.push(graphic);
      return graphic;
    },
  };
  readonly time = {
    addEvent: (config: { delay: number; repeat: number; callback: () => void }): FakeTimer => {
      const timer = new FakeTimer(config.delay, config.repeat, config.callback);
      this.timers.push(timer);
      return timer;
    },
  };
}

/** 测试窥探：节表 / 流光集合 / 共享时钟句柄都是私有表现态。 */
interface LayerInternals {
  nodes: Map<string, { graphic: FakeGraphics; edge: DependencyFlowEdge }>;
  flowingIds: Set<string>;
  flowTimer: FakeTimer | null;
  flowTicks: number;
  destroyed: boolean;
}

function internalsOf(layer: DependencyFlowLayer): LayerInternals {
  return layer as unknown as LayerInternals;
}

/** 构造一条测试边（线段给真实几何，端点与投影口径一致）。 */
function makeEdge(overrides: Partial<DependencyFlowEdge> & Pick<DependencyFlowEdge, 'id' | 'state'>): DependencyFlowEdge {
  const segment: FlowSegment = overrides.segment ?? { from: { x: 40, y: 0 }, to: { x: 260, y: 0 } };
  return {
    kind: 'dependency',
    fromId: overrides.fromId ?? 'A',
    toId: overrides.toId ?? 'B',
    from: overrides.from ?? { x: 0, y: 0 },
    to: overrides.to ?? { x: 300, y: 0 },
    segment,
    missingEnd: overrides.missingEnd ?? null,
    ...overrides,
  } as DependencyFlowEdge;
}

/** 流光边（上游 done 的成功接通）。 */
function flowingEdge(id = 'dependency:A->B'): DependencyFlowEdge {
  return makeEdge({ id, state: 'flowing' });
}

// ==========================================================================
// R2 方向箭头断言辅助：用向量 / 端点关系证明「箭头确实指向 segment.to」，
// 而不是只数 lineBetween 调用次数。
// ==========================================================================

/** 点到线段支撑线的垂直距离（识别箭头臂：离线张开；线身 / 虚线段：贴线）。 */
function perpDistanceFromSegmentLine(
  x: number,
  y: number,
  segment: FlowSegment
): number {
  const dx = segment.to.x - segment.from.x;
  const dy = segment.to.y - segment.from.y;
  const length = Math.hypot(dx, dy);
  if (length === 0) return Math.hypot(x - segment.from.x, y - segment.from.y);
  const cross = (x - segment.from.x) * dy - (y - segment.from.y) * dx;
  return Math.abs(cross) / length;
}

/**
 * 挑出箭头臂原语。特征：lineBetween 且**恰好一端**落在 segment.to（尖端）、
 * 另一端离开支撑线（张开）。底线 / 虚线段两端都贴线，✕ 两端都不在 segment.to
 * —— 都不会误入。这个判据同时是「零长线段不画箭头」的断言口径。
 */
function arrowArmsOf(ops: DrawOp[], segment: FlowSegment): DrawOp[] {
  return ops.filter((op) => {
    if (op.op !== 'lineBetween') return false;
    const [x1, y1, x2, y2] = op.args;
    const tipIsFirst = x1 === segment.to.x && y1 === segment.to.y;
    const tipIsSecond = x2 === segment.to.x && y2 === segment.to.y;
    if (tipIsFirst === tipIsSecond) return false; // 恰好一端是尖端
    const farX = tipIsFirst ? x2 : x1;
    const farY = tipIsFirst ? y2 : y1;
    return perpDistanceFromSegmentLine(farX, farY, segment) > 1e-6;
  });
}

/**
 * 箭头方向断言：恰好两臂；每臂尖端恰在 segment.to；臂向量（远端 → 尖端）与
 * from→to 方向点积为正（几何上朝 segment.to）；两臂对称张开在支撑线两侧。
 */
function assertArmsPointToSegmentEnd(arms: DrawOp[], segment: FlowSegment): void {
  expect(arms).toHaveLength(2);
  const dx = segment.to.x - segment.from.x;
  const dy = segment.to.y - segment.from.y;
  const length = Math.hypot(dx, dy);
  const ux = dx / length;
  const uy = dy / length;
  let sideSignSum = 0;
  for (const arm of arms) {
    const [x1, y1, x2, y2] = arm.args;
    const tipIsFirst = x1 === segment.to.x && y1 === segment.to.y;
    const tipX = tipIsFirst ? x1 : x2;
    const tipY = tipIsFirst ? y1 : y2;
    const farX = tipIsFirst ? x2 : x1;
    const farY = tipIsFirst ? y2 : y1;
    // 尖端恰在 segment.to —— 箭头画在既有线段终点处
    expect(tipX).toBeCloseTo(segment.to.x, 6);
    expect(tipY).toBeCloseTo(segment.to.y, 6);
    // 臂向量与 from→to 方向同向（点积 > 0）⇒ 臂从远端指向 segment.to
    const armVectorX = tipX - farX;
    const armVectorY = tipY - farY;
    expect(armVectorX * ux + armVectorY * uy).toBeGreaterThan(0);
    // 臂离开支撑线（张开成「>」），且分居两侧
    expect(perpDistanceFromSegmentLine(farX, farY, segment)).toBeGreaterThan(0);
    const cross = (farX - segment.from.x) * dy - (farY - segment.from.y) * dx;
    sideSignSum += Math.sign(cross);
  }
  expect(sideSignSum).toBe(0); // 一臂一侧，对称张开
}

describe('DependencyFlowLayer.sync：空任务不画', () => {
  test('sync([]) 不建节点、不开时钟', () => {
    const scene = new FakeScene();
    const layer = new DependencyFlowLayer(scene as unknown as Phaser.Scene);

    layer.sync([]);

    expect(scene.graphics).toHaveLength(0);
    expect(scene.timers).toHaveLength(0);
  });
});

describe('DependencyFlowLayer.sync：流光与共享时钟', () => {
  test('flowing 边：画底线 + 指向 segment.to 的静态箭头 + 3 个脉冲，开**一个**共享时钟（66ms repeat -1）', () => {
    const scene = new FakeScene();
    const layer = new DependencyFlowLayer(scene as unknown as Phaser.Scene);
    const edge = flowingEdge();

    layer.sync([edge]);

    expect(scene.graphics).toHaveLength(1);
    expect(scene.graphics[0].depth).toBe(DEPENDENCY_FLOW_DEPTH.line);
    // 时钟：全层恰好一个，参数来自样式
    expect(scene.timers).toHaveLength(1);
    expect(scene.timers[0].delay).toBe(66);
    expect(scene.timers[0].repeat).toBe(-1);
    expect(internalsOf(layer).flowingIds.size).toBe(1);
    // 绘制：1 条底线（success 暗色）+ 2 条箭头臂（success 亮色）+ 3 个脉冲（success 亮色圆）
    const ops = scene.graphics[0].primitives;
    const lines = ops.filter((op) => op.op === 'lineBetween');
    const pulses = ops.filter((op) => op.op === 'fillCircle');
    expect(lines).toHaveLength(3); // 底线 + 方向箭头两臂（R2）
    const base = lines.filter((op) => op.alpha < 0.5);
    expect(base).toHaveLength(1);
    expect(base[0].color).toBe(WORLD_PALETTE.success);
    expect(base[0].alpha).toBeCloseTo(0.3, 5);
    expect(base[0].args).toEqual([edge.segment!.from.x, edge.segment!.from.y, edge.segment!.to.x, edge.segment!.to.y]);
    // 箭头：几何上指向 segment.to（向量 / 端点关系证明，非数调用），亮色随 flowing 状态
    const arms = arrowArmsOf(ops, edge.segment!);
    assertArmsPointToSegmentEnd(arms, edge.segment!);
    for (const arm of arms) {
      expect(arm.color).toBe(WORLD_PALETTE.success);
      expect(arm.alpha).toBeCloseTo(0.9, 5);
    }
    expect(pulses).toHaveLength(3);
    for (const pulse of pulses) {
      expect(pulse.color).toBe(WORLD_PALETTE.success);
      expect(pulse.alpha).toBeCloseTo(0.9, 5);
      expect(pulse.args[2]).toBe(3); // 半径
      // 脉冲落在真实线段上（x ∈ [40,260]，y=0）—— 不画到线段外
      expect(pulse.args[0]).toBeGreaterThanOrEqual(40);
      expect(pulse.args[0]).toBeLessThanOrEqual(260);
      expect(pulse.args[1]).toBe(0);
    }
  });

  test('flowing 箭头（斜向边）：臂向量仍恒指向 segment.to，不依赖水平布局假设', () => {
    const scene = new FakeScene();
    const layer = new DependencyFlowLayer(scene as unknown as Phaser.Scene);
    const segment: FlowSegment = { from: { x: 10, y: 5 }, to: { x: 90, y: 185 } };
    const edge = makeEdge({
      id: 'dependency:A->B',
      state: 'flowing',
      segment,
      from: segment.from,
      to: segment.to,
    });

    layer.sync([edge]);

    const arms = arrowArmsOf(scene.graphics[0].primitives, segment);
    assertArmsPointToSegmentEnd(arms, segment);
    for (const arm of arms) {
      expect(arm.color).toBe(WORLD_PALETTE.success);
      expect(arm.alpha).toBeCloseTo(0.9, 5);
    }
  });

  test('tick 推进脉冲（位置改变、仍在真实线段上），底线每轮都在', () => {
    const scene = new FakeScene();
    const layer = new DependencyFlowLayer(scene as unknown as Phaser.Scene);
    layer.sync([flowingEdge()]);
    const graphic = scene.graphics[0];
    const pulseXs = (): number[] =>
      graphic.primitives.filter((op) => op.op === 'fillCircle').map((op) => op.args[0]);
    const before = pulseXs();

    scene.timers[0].tick();

    const after = pulseXs();
    expect(after).not.toEqual(before);
    for (const x of after) {
      expect(x).toBeGreaterThanOrEqual(40);
      expect(x).toBeLessThanOrEqual(260);
    }
    // 底线 + 静态方向箭头在每轮重画里都常驻（脉冲动、箭头不动）
    expect(graphic.primitives.filter((op) => op.op === 'lineBetween')).toHaveLength(3);
  });

  test('重复 sync 同一批边：不叠节点、不叠时钟、画面没变不重画', () => {
    const scene = new FakeScene();
    const layer = new DependencyFlowLayer(scene as unknown as Phaser.Scene);
    layer.sync([flowingEdge()]);
    const graphic = scene.graphics[0];
    const clearsBefore = graphic.clearCount;

    layer.sync([flowingEdge()]);

    expect(scene.graphics).toHaveLength(1); // 不新建
    expect(scene.timers).toHaveLength(1); // 不叠加
    expect(graphic.clearCount).toBe(clearsBefore); // 同状态同端点 → 不重画
    expect(graphic.destroyed).toBe(false);
  });

  test('混合 flowing / broken / blocked：共享时钟仍然只有一个', () => {
    const scene = new FakeScene();
    const layer = new DependencyFlowLayer(scene as unknown as Phaser.Scene);
    layer.sync([
      flowingEdge('dependency:A->B'),
      makeEdge({ id: 'dependency:C->D', state: 'broken' }),
      makeEdge({ id: 'dependency:E->F', state: 'blocked' }),
    ]);
    expect(scene.timers).toHaveLength(1);
    expect(internalsOf(layer).flowingIds).toEqual(new Set(['dependency:A->B']));
  });

  test('多个 flowing 边：一个时钟，一轮 tick 各重画一次', () => {
    const scene = new FakeScene();
    const layer = new DependencyFlowLayer(scene as unknown as Phaser.Scene);
    layer.sync([flowingEdge('dependency:A->B'), flowingEdge('dependency:C->D')]);
    expect(scene.timers).toHaveLength(1);
    const clears = scene.graphics.map((graphic) => graphic.clearCount);

    scene.timers[0].tick();

    expect(scene.graphics.map((graphic) => graphic.clearCount)).toEqual([
      clears[0] + 1,
      clears[1] + 1,
    ]);
  });

  test('最后一个 flowing 消失（改态路径）：时钟 remove 且句柄置空', () => {
    const scene = new FakeScene();
    const layer = new DependencyFlowLayer(scene as unknown as Phaser.Scene);
    layer.sync([flowingEdge()]);

    layer.sync([makeEdge({ id: 'dependency:A->B', state: 'blocked' })]);

    expect(scene.timers[0].removed).toBe(true);
    expect(internalsOf(layer).flowTimer).toBeNull();
    expect(internalsOf(layer).flowingIds.size).toBe(0);
    expect(scene.timers).toHaveLength(1); // 没有新时钟
    // 灰虚线接管画面（blocked 色）
    const ops = scene.graphics[0].primitives;
    expect(ops.length).toBeGreaterThan(0);
    for (const op of ops) {
      expect(op.color).toBe(DEFAULT_UNIT_COLOR);
      expect(op.alpha).toBeCloseTo(0.4, 5);
    }
  });

  test('最后一个 flowing 消失（删节点路径）：时钟同样收掉', () => {
    const scene = new FakeScene();
    const layer = new DependencyFlowLayer(scene as unknown as Phaser.Scene);
    layer.sync([flowingEdge(), makeEdge({ id: 'dependency:C->D', state: 'blocked' })]);

    layer.sync([makeEdge({ id: 'dependency:C->D', state: 'blocked' })]);

    expect(scene.timers[0].removed).toBe(true);
    expect(internalsOf(layer).flowTimer).toBeNull();
    expect(scene.graphics[0].destroyed).toBe(true); // 流光节点随边销毁
    expect(scene.graphics[1].destroyed).toBe(false);
  });

  test('流光回归（blocked → flowing）：时钟重开且 tick 计数归零', () => {
    const scene = new FakeScene();
    const layer = new DependencyFlowLayer(scene as unknown as Phaser.Scene);
    layer.sync([flowingEdge()]);
    scene.timers[0].tick();
    scene.timers[0].tick();
    expect(internalsOf(layer).flowTicks).toBe(2);
    layer.sync([makeEdge({ id: 'dependency:A->B', state: 'blocked' })]);
    layer.sync([flowingEdge()]);

    // 新时钟 + 相位从头走：重开后 tick 一次，与「全新层 tick 一次」的画面一致
    // （同 id 同 tick 数 ⇒ 同相位 ⇒ 同脉冲位置，确定性可复现）。
    expect(scene.timers).toHaveLength(2);
    expect(internalsOf(layer).flowTicks).toBe(0);
    const reference = new FakeScene();
    const referenceLayer = new DependencyFlowLayer(reference as unknown as Phaser.Scene);
    referenceLayer.sync([flowingEdge()]);
    reference.timers[0].tick();
    scene.timers[1].tick();
    const xs = scene.graphics[0].primitives
      .filter((op) => op.op === 'fillCircle')
      .map((op) => op.args[0]);
    const referenceXs = reference.graphics[0].primitives
      .filter((op) => op.op === 'fillCircle')
      .map((op) => op.args[0]);
    expect(xs).toEqual(referenceXs);
  });
});

describe('DependencyFlowLayer.sync：断红 / 灰化 / 缺失的绘制口径', () => {
  test('断红：绯红实线两段 + 断口 ✕ 两笔 + 指向 segment.to 的红箭头，无时钟（没有活动光路就不跑）', () => {
    const scene = new FakeScene();
    const layer = new DependencyFlowLayer(scene as unknown as Phaser.Scene);
    const edge = makeEdge({ id: 'dependency:A->B', state: 'broken' });

    layer.sync([edge]);

    expect(scene.timers).toHaveLength(0);
    const ops = scene.graphics[0].primitives;
    expect(ops.length).toBeGreaterThan(0);
    for (const op of ops) {
      expect(op.color).toBe(WORLD_PALETTE.danger);
    }
    const lines = ops.filter((op) => op.op === 'lineBetween');
    const faint = lines.filter((op) => op.alpha === 0.6);
    const sharp = lines.filter((op) => op.alpha === 1);
    expect(faint).toHaveLength(2); // 断口两侧的实线
    expect(sharp).toHaveLength(4); // ✕ 两笔 + 方向箭头两臂（R2）
    // ✕ 落在真实线段中点 (150, 0)：中点恰在段中点的两笔
    const cross = sharp.filter((op) => {
      const midX = (op.args[0] + op.args[2]) / 2;
      const midY = (op.args[1] + op.args[3]) / 2;
      return (
        Math.abs(midX - 150) < 1e-6 && Math.abs(midY) < 1e-6
      );
    });
    expect(cross).toHaveLength(2);
    expect(cross[0].args[0]).toBeCloseTo(150 - 6, 5);
    expect(cross[0].args[1]).toBeCloseTo(-6, 5);
    expect(cross[0].args[2]).toBeCloseTo(150 + 6, 5);
    expect(cross[0].args[3]).toBeCloseTo(6, 5);
    // 红箭头：几何上指向 segment.to（断的也是「这条」上游 → 下游），标记级全透明度
    const arms = arrowArmsOf(ops, edge.segment!);
    assertArmsPointToSegmentEnd(arms, edge.segment!);
    for (const arm of arms) {
      expect(arm.color).toBe(WORLD_PALETTE.danger);
      expect(arm.alpha).toBe(1);
    }
  });

  test('灰化：blocked 色虚线（多段短线，都在真实线段上）+ 灰箭头指向 segment.to，无时钟', () => {
    const scene = new FakeScene();
    const layer = new DependencyFlowLayer(scene as unknown as Phaser.Scene);
    const edge = makeEdge({ id: 'dependency:A->B', state: 'blocked' });

    layer.sync([edge]);

    expect(scene.timers).toHaveLength(0);
    const ops = scene.graphics[0].primitives;
    const lines = ops.filter((op) => op.op === 'lineBetween');
    // 灰箭头（R2）：几何上指向 segment.to，色/透明度跟随 blocked 状态
    const arms = arrowArmsOf(ops, edge.segment!);
    assertArmsPointToSegmentEnd(arms, edge.segment!);
    for (const arm of arms) {
      expect(arm.color).toBe(DEFAULT_UNIT_COLOR);
      expect(arm.alpha).toBeCloseTo(0.4, 5);
    }
    // 虚线本体：多段短线，每段都在真实线段 [40,260] × {0} 上
    const dashes = lines.filter((op) => !arms.includes(op));
    expect(dashes.length).toBeGreaterThan(1);
    for (const op of dashes) {
      expect(op.color).toBe(DEFAULT_UNIT_COLOR);
      expect(op.alpha).toBeCloseTo(0.4, 5);
      expect(op.args[0]).toBeGreaterThanOrEqual(40);
      expect(op.args[2]).toBeLessThanOrEqual(260);
      expect(op.args[1]).toBe(0);
      expect(op.args[3]).toBe(0);
    }
  });

  test('缺失（from 端缺失）：只在**已知端**画审计环 + 感叹号，绝不朝缺失方向补线', () => {
    const scene = new FakeScene();
    const layer = new DependencyFlowLayer(scene as unknown as Phaser.Scene);
    const edge = makeEdge({
      id: 'dependency:ghost->B',
      state: 'missing',
      missingEnd: 'from',
      from: null,
      to: { x: 300, y: 0 },
      segment: null,
    });

    layer.sync([edge]);

    const graphic = scene.graphics[0];
    expect(graphic.depth).toBe(DEPENDENCY_FLOW_DEPTH.marker); // 审计环要看得见（在建筑之上）
    expect(scene.timers).toHaveLength(0);
    const ring = MISSING_RING_RADIUS;
    for (const op of graphic.primitives) {
      const coordinates =
        op.op === 'lineBetween'
          ? [op.args[0], op.args[1], op.args[2], op.args[3]]
          : [op.args[0], op.args[1]];
      for (let index = 0; index < coordinates.length; index += 2) {
        const x = coordinates[index];
        const y = coordinates[index + 1];
        // 一切笔迹都落在已知端 (300,0) 的环附近 —— 缺失方向（x→0）没有伪造的线
        expect(x).toBeGreaterThan(300 - ring - 20);
        expect(x).toBeLessThan(300 + ring + 20);
        expect(y).toBeGreaterThan(-ring - 20);
        expect(y).toBeLessThan(ring + 20);
      }
      expect(op.color).toBe(WORLD_PALETTE.accent);
    }
    // 环（12 段虚线）+ 感叹号（一竖一点）
    const ringDashes = graphic.primitives.filter(
      (op) => op.op === 'lineBetween' && Math.abs(op.args[1]) < ring + 1
    );
    expect(ringDashes.length).toBe(12);
    expect(graphic.primitives.some((op) => op.op === 'fillCircle')).toBe(true);
    // R2：missing 无方向箭头 —— 全部笔迹恰好是环 12 + 感叹号竖线 1（多一笔都不行）
    expect(graphic.primitives.filter((op) => op.op === 'lineBetween')).toHaveLength(13);
  });

  test('missing 无箭头（防御）：即使传入伪造的 segment（违反投影契约），层也不画方向箭头', () => {
    const scene = new FakeScene();
    const layer = new DependencyFlowLayer(scene as unknown as Phaser.Scene);
    const segment: FlowSegment = { from: { x: 40, y: 0 }, to: { x: 260, y: 0 } };
    const edge = makeEdge({
      id: 'dependency:ghost->B',
      state: 'missing',
      missingEnd: 'from',
      from: null,
      to: { x: 300, y: 0 },
      segment,
    });

    layer.sync([edge]);

    // 投影契约是 missing ⇒ segment null；层按状态走 drawMissing，segment 根本不参与 ——
    // 箭头只属于 flowing/blocked/broken 三态，missing 永远不猜方向。
    const ops = scene.graphics[0].primitives;
    expect(arrowArmsOf(ops, segment)).toHaveLength(0);
    expect(ops.filter((op) => op.op === 'lineBetween')).toHaveLength(13); // 环 12 + 感叹号竖线 1
  });

  test('缺失（to 端缺失）：已知端是 from，环画在上游一侧', () => {
    const scene = new FakeScene();
    const layer = new DependencyFlowLayer(scene as unknown as Phaser.Scene);
    layer.sync([
      makeEdge({
        id: 'aggregation:c1->ghost',
        kind: 'aggregation',
        state: 'missing',
        missingEnd: 'to',
        from: { x: 0, y: 0 },
        to: null,
        segment: null,
      }),
    ]);
    for (const op of scene.graphics[0].primitives) {
      const xs =
        op.op === 'lineBetween' ? [op.args[0], op.args[2]] : [op.args[0]];
      for (const x of xs) {
        expect(x).toBeGreaterThan(-MISSING_RING_RADIUS - 20);
        expect(x).toBeLessThan(MISSING_RING_RADIUS + 20);
      }
    }
  });

  test('两端都缺失：无处可标，什么都不画（缺失事实留在投影里可审计）', () => {
    const scene = new FakeScene();
    const layer = new DependencyFlowLayer(scene as unknown as Phaser.Scene);
    layer.sync([
      makeEdge({
        id: 'dependency:ghost->phantom',
        state: 'missing',
        missingEnd: 'both',
        from: null,
        to: null,
        segment: null,
      }),
    ]);
    expect(scene.graphics).toHaveLength(1); // 节点在（对账需要），但零笔迹
    expect(scene.graphics[0].primitives).toHaveLength(0);
  });
});

describe('DependencyFlowLayer：零长线段防御（R2）', () => {
  const degenerate: FlowSegment = { from: { x: 120, y: 40 }, to: { x: 120, y: 40 } };

  test.each(['flowing', 'blocked', 'broken'] as const)(
    '零长线段（%s）：不抛错、不画方向箭头（方向未定义就不猜）',
    (state) => {
      const scene = new FakeScene();
      const layer = new DependencyFlowLayer(scene as unknown as Phaser.Scene);
      const edge = makeEdge({
        id: 'dependency:A->B',
        state,
        segment: degenerate,
        from: degenerate.from,
        to: degenerate.to,
      });

      expect(() => layer.sync([edge])).not.toThrow();

      // 箭头臂的特征是「恰好一端落在 segment.to、另一端离线张开」—— 零长下一条都不允许。
      // （底线 / 断线子段的线原语两端都恰在该点；✕ 两端都不在该点 —— 都不会误伤此判据。）
      const arms = scene.graphics[0].primitives.filter((op) => {
        if (op.op !== 'lineBetween') return false;
        const atFirst = op.args[0] === degenerate.to.x && op.args[1] === degenerate.to.y;
        const atSecond = op.args[2] === degenerate.to.x && op.args[3] === degenerate.to.y;
        return atFirst !== atSecond;
      });
      expect(arms).toHaveLength(0);
    }
  );
});

describe('DependencyFlowLayer：深度随当前状态双向切换（R2 回归）', () => {
  /** 同一条边在 missing / 非 missing 之间反复翻转（R1 只在 createNode 定一次深 → 残留）。 */
  function missingEdge(id: string): DependencyFlowEdge {
    return makeEdge({
      id,
      state: 'missing',
      missingEnd: 'from',
      from: null,
      to: { x: 300, y: 0 },
      segment: null,
    });
  }

  test('missing → blocked → missing：marker ↔ line 双向跟随，节点不重建', () => {
    const scene = new FakeScene();
    const layer = new DependencyFlowLayer(scene as unknown as Phaser.Scene);
    const id = 'dependency:ghost->B';

    layer.sync([missingEdge(id)]);
    expect(scene.graphics[0].depth).toBe(DEPENDENCY_FLOW_DEPTH.marker);

    layer.sync([makeEdge({ id, state: 'blocked' })]);
    expect(scene.graphics).toHaveLength(1); // 同一节点复用，不是重建
    expect(scene.graphics[0].depth).toBe(DEPENDENCY_FLOW_DEPTH.line); // 不再残留 marker

    layer.sync([missingEdge(id)]);
    expect(scene.graphics).toHaveLength(1);
    expect(scene.graphics[0].depth).toBe(DEPENDENCY_FLOW_DEPTH.marker); // 反向也不残留 line
  });

  test('flowing → missing → flowing：同样双向无残留', () => {
    const scene = new FakeScene();
    const layer = new DependencyFlowLayer(scene as unknown as Phaser.Scene);
    const id = 'dependency:A->B';

    layer.sync([flowingEdge(id)]);
    expect(scene.graphics[0].depth).toBe(DEPENDENCY_FLOW_DEPTH.line);

    layer.sync([missingEdge(id)]);
    expect(scene.graphics[0].depth).toBe(DEPENDENCY_FLOW_DEPTH.marker);

    layer.sync([flowingEdge(id)]);
    expect(scene.graphics[0].depth).toBe(DEPENDENCY_FLOW_DEPTH.line);
  });
});

describe('DependencyFlowLayer：清理纪律', () => {
  test('destroy：节点与时钟全清、幂等、销毁后 sync 早退、残留时钟 tick 早退', () => {
    const scene = new FakeScene();
    const layer = new DependencyFlowLayer(scene as unknown as Phaser.Scene);
    layer.sync([flowingEdge()]);
    const graphic = scene.graphics[0];
    const timer = scene.timers[0];

    layer.destroy();

    expect(graphic.destroyed).toBe(true);
    expect(timer.removed).toBe(true);
    expect(internalsOf(layer).flowTimer).toBeNull();
    expect(internalsOf(layer).nodes.size).toBe(0);
    expect(internalsOf(layer).flowingIds.size).toBe(0);

    // 幂等
    expect(() => layer.destroy()).not.toThrow();

    // 销毁后 sync 早退：不建节点、不开时钟
    layer.sync([flowingEdge()]);
    expect(scene.graphics).toHaveLength(1); // 还是原来那一个
    expect(scene.timers).toHaveLength(1);

    // 残留时钟的 tick 早退：不重画（clearCount 不再变）
    const clearsBefore = graphic.clearCount;
    timer.tick();
    expect(graphic.clearCount).toBe(clearsBefore);
  });

  test('场景复用路径：sync → destroy → new 层重建，一切从零开始', () => {
    const scene = new FakeScene();
    const first = new DependencyFlowLayer(scene as unknown as Phaser.Scene);
    first.sync([flowingEdge()]);
    first.destroy();

    const second = new DependencyFlowLayer(scene as unknown as Phaser.Scene);
    second.sync([flowingEdge()]);
    expect(internalsOf(second).nodes.size).toBe(1);
    expect(internalsOf(second).flowTicks).toBe(0);
    expect(scene.timers.filter((timer) => !timer.removed)).toHaveLength(1);
  });
});

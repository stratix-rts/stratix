/**
 * 单测：单位身旁待办徽标的显示层（world/objects/task-fx-layer.ts · syncQueuedBadges，task_223 / S5）。
 * 覆盖：
 *   - 对账四件事：建节点 / 换文案 / 跟位 / 回收（A 有 B 无 · 2 → 12 → 0 · 总览态 · 离线 · 条数未知）；
 *   - 单形状族（task_1797104160370_10 / S5 R3 复审）：一切文案都是同一个圆（圆心 +14/+18、半径 7）——
 *     「9+」不再变胶囊，靠字号缩到 6px + 拆两行进圆；同文案重复 sync 不重画、不重写、不挪位；
 *     跨文案也不需要 clear（底衬从不改形状），只有字号变化时 setFontSize 一次；
 *   - 与头顶相位浮标分账：两套生命周期，互不顶替、互不混账；
 *   - sync() 让徽标跟位、单位离场即收；destroy() 之后不抛不建；
 *   - 接缝：S3 的 AtlasUnitSummary.queuedTaskCount 原样画到徽标上。
 *
 * Phaser 在 node 下起不来：scene / registry 用假件（口径同 project-overview-layer.test.ts），
 * 被测的是真实的 TaskFxLayer —— 对账逻辑是真的，只是「画」落在了记录调用的假件上。
 *
 * @jest-environment node
 */

jest.mock('phaser', () => ({ __esModule: true, default: {} }));

import type Phaser from 'phaser';
import type { AtlasUnitStatus } from '../../core/project/atlas-projection';
import { summarizeAtlasUnits } from '../../core/project/atlas-projection';
import type { CharacterTask, UnitView } from '../../core/types';
import { QUEUED_BADGE_STYLE, QUEUED_BADGE_TWO_CHAR_FONT_SIZE, TaskFxBoard } from '../objects/task-fx';
import { TaskFxLayer, type QueuedBadgeEntry } from '../objects/task-fx-layer';
import type { UnitRegistry } from '../objects/unit-registry';

// ---------------------------------------------------------------------------
// 假件：只实现被测路径用得到的那几个面，其余一概不实现（多调一个方法当场抛）
// ---------------------------------------------------------------------------

class FakeGraphics {
  /** fillStyle 的记录。语义 = 「此刻画在这个 graphic 上的东西」：clear() 会连它一起清（同 Phaser 的命令缓冲）。 */
  readonly fills: Array<{ color: number; alpha: number }> = [];
  readonly circles: Array<{ x: number; y: number; radius: number }> = [];
  /** fillRoundedRect 的记录（task_223 / S5 R3 曾给「9+」配胶囊底衬；R3 复审收敛单圆后恒为空，保留记录面以防回归）。 */
  readonly roundedRects: Array<{ x: number; y: number; width: number; height: number; radius: number }> = [];
  /** clear() 的调用次数（单形状族后底衬从不重画，正常路径应为 0）。 */
  clearCalls = 0;
  destroyed = false;

  fillStyle(color: number, alpha: number): this {
    this.fills.push({ color, alpha });
    return this;
  }
  fillCircle(x: number, y: number, radius: number): this {
    this.circles.push({ x, y, radius });
    return this;
  }
  fillRoundedRect(x: number, y: number, width: number, height: number, radius: number): this {
    this.roundedRects.push({ x, y, width, height, radius });
    return this;
  }
  // 头顶 ✓/! 浮标的绘制会用到（分账用例里给单位落一枚 failed 浮标）
  lineStyle(): this { return this; }
  beginPath(): this { return this; }
  moveTo(): this { return this; }
  lineTo(): this { return this; }
  strokePath(): this { return this; }
  /** 与 Phaser Graphics.clear() 同义：命令缓冲清空 —— 此前画的图形与设过的填充样式全都不算数了。 */
  clear(): this {
    this.fills.length = 0;
    this.circles.length = 0;
    this.roundedRects.length = 0;
    this.clearCalls += 1;
    return this;
  }
  destroy(): void { this.destroyed = true; }
}

class FakeText {
  readonly origins: Array<readonly [number, number]> = [];
  /** setText 的调用流水（文案没变就不许重写：文字重渲是纹理级开销）。 */
  readonly setTextCalls: string[] = [];
  /** setFontSize 的调用流水（跨文案换字号时才有调用；node 假件照 Phaser Text 的最小面实现）。 */
  readonly setFontSizeCalls: number[] = [];
  destroyed = false;

  constructor(
    public text: string,
    readonly x: number,
    readonly y: number,
    readonly style: Record<string, unknown>,
  ) {}

  setOrigin(x: number, y: number): this {
    this.origins.push([x, y]);
    return this;
  }
  setFontSize(px: number): this {
    this.setFontSizeCalls.push(px);
    this.style.fontSize = `${px}px`;
    return this;
  }
  setText(text: string): this {
    this.setTextCalls.push(text);
    this.text = text;
    return this;
  }
  destroy(): void { this.destroyed = true; }
}

class FakeContainer {
  name = '';
  depth = 0;
  destroyed = false;

  constructor(
    public x: number,
    public y: number,
    readonly children: Array<FakeGraphics | FakeText>,
  ) {}

  setName(name: string): this {
    this.name = name;
    return this;
  }
  setDepth(depth: number): this {
    this.depth = depth;
    return this;
  }
  setAlpha(): this { return this; }
  setPosition(x: number, y: number): this {
    this.x = x;
    this.y = y;
    return this;
  }
  destroy(): void {
    this.destroyed = true;
    for (const child of this.children) child.destroy();
  }
}

/** 注册表里的单位：id + 头顶裁决要读的 busy 位 + 锚点（位置可改）。 */
interface FakeUnit {
  readonly id: string;
  readonly status: 'idle' | 'busy';
  position: { x: number; y: number };
}

const UNIT_A: FakeUnit = { id: 'A', status: 'idle', position: { x: 100, y: 200 } };
const UNIT_B: FakeUnit = { id: 'B', status: 'idle', position: { x: 300, y: 400 } };

function makeLayer(units: FakeUnit[]) {
  const containers: FakeContainer[] = [];
  const graphics: FakeGraphics[] = [];
  const texts: FakeText[] = [];
  const timers: Array<{ delay: number; loop: boolean }> = [];
  const registry = {
    list: () => units,
    get: (id: string) => units.find((unit) => unit.id === id),
  };
  const scene = {
    add: {
      graphics: (): FakeGraphics => {
        const object = new FakeGraphics();
        graphics.push(object);
        return object;
      },
      text: (x: number, y: number, text: string, style: Record<string, unknown>): FakeText => {
        const object = new FakeText(text, x, y, style);
        texts.push(object);
        return object;
      },
      container: (x: number, y: number, children: Array<FakeGraphics | FakeText>): FakeContainer => {
        const object = new FakeContainer(x, y, children);
        containers.push(object);
        return object;
      },
    },
    time: {
      addEvent: (config: { delay: number; loop: boolean }) => {
        timers.push(config);
        return { remove: jest.fn() };
      },
    },
  };
  const board = new TaskFxBoard({ now: () => 0 });
  const layer = new TaskFxLayer(
    scene as unknown as Phaser.Scene,
    registry as unknown as UnitRegistry,
    board,
  );
  return { layer, board, containers, graphics, texts, timers };
}

/** 容器名 = 层里 setName 的值：徽标与头顶浮标靠它分家。 */
const BADGE_NAME = 'task-queued-badge';
const MARKER_NAME = 'task-fx';

function badgesOf(containers: readonly FakeContainer[]): FakeContainer[] {
  return containers.filter((container) => container.name === BADGE_NAME);
}
function liveBadgesOf(containers: readonly FakeContainer[]): FakeContainer[] {
  return badgesOf(containers).filter((container) => !container.destroyed);
}
function markersOf(containers: readonly FakeContainer[]): FakeContainer[] {
  return containers.filter((container) => container.name === MARKER_NAME);
}

function entry(unitId: string, queuedCount: number | null, status: AtlasUnitStatus = 'idle'): QueuedBadgeEntry {
  return { unitId, status, queuedCount };
}

const BATTLEFIELD = { overview: false };
const OVERVIEW = { overview: true };

describe('syncQueuedBadges：建 / 换文案 / 跟位 / 回收（task_223 / S5）', () => {
  test('A 有 2 条、B 有 0 条 ⇒ 只给 A 建节点：文案「2」，位置 = A 的锚点 + (14, 18)', () => {
    const h = makeLayer([UNIT_A, UNIT_B]);

    h.layer.syncQueuedBadges([entry('A', 2), entry('B', 0)], BATTLEFIELD);

    // 全场只建了一个容器：A 的徽标；B（0 条）连节点都没有
    expect(h.containers).toHaveLength(1);
    const badge = badgesOf(h.containers)[0];
    expect(badge.x).toBe(UNIT_A.position.x + QUEUED_BADGE_STYLE.offsetX);
    expect(badge.y).toBe(UNIT_A.position.y + QUEUED_BADGE_STYLE.offsetY);
    expect([badge.x, badge.y]).toEqual([114, 218]);
    expect(h.texts).toHaveLength(1);
    expect(h.texts[0].text).toBe('2');
  });

  test('徽标的画法照样式表：底衬圆 + 居中数字，深度与头顶任务浮标同一档', () => {
    const h = makeLayer([UNIT_A]);

    h.layer.syncQueuedBadges([entry('A', 2)], BATTLEFIELD);

    const badge = badgesOf(h.containers)[0];
    const graphic = badge.children[0] as FakeGraphics;
    const text = badge.children[1] as FakeText;
    // 底衬圆：背景色 × 样式表的 α（R3 起 0.85），半径 7，圆心在容器原点
    expect(graphic.fills).toEqual([
      { color: QUEUED_BADGE_STYLE.backdropColor, alpha: QUEUED_BADGE_STYLE.backdropAlpha },
    ]);
    expect(graphic.circles).toEqual([{ x: 0, y: 0, radius: QUEUED_BADGE_STYLE.radius }]);
    // 数字：10px、名签字体与主色，origin (0.5, 0.5) 落在圆心
    expect([text.x, text.y]).toEqual([0, 0]);
    expect(text.origins).toEqual([[0.5, 0.5]]);
    expect(text.style).toEqual({
      fontFamily: QUEUED_BADGE_STYLE.fontFamily,
      fontSize: `${QUEUED_BADGE_STYLE.fontSize}px`,
      color: QUEUED_BADGE_STYLE.textColor,
    });
    // 深度照 createNode（头顶浮标 depth 5）：压在单位（depth 0）之上
    expect(badge.depth).toBe(5);
    expect(badge.name).toBe(BADGE_NAME);
    expect(markersOf(h.containers)).toHaveLength(0);
  });

  test('A 涨到 12 条 ⇒ 不新建节点，文案换成两行「9\\n+」（R3 复审：底衬仍是同一个圆，字号缩到 6px）', () => {
    const h = makeLayer([UNIT_A, UNIT_B]);
    h.layer.syncQueuedBadges([entry('A', 2)], BATTLEFIELD);
    const badge = badgesOf(h.containers)[0];
    const text = h.texts[0];

    h.layer.syncQueuedBadges([entry('A', 12)], BATTLEFIELD);

    expect(h.containers).toHaveLength(1);
    expect(h.texts).toHaveLength(1);
    expect(badgesOf(h.containers)[0]).toBe(badge);
    expect(badge.destroyed).toBe(false);
    expect(text.text).toBe('9\n+');
    expect(text.setTextCalls).toEqual(['9\n+']);
    // R3 复审：形状族唯一 ⇒ 底衬零动作、圆心不动（114 = 100 + 14）；「9+」只改文字与字号。
    // （字号 / 文案的分账细节见下一组「单形状族」用例。）
    expect([badge.x, badge.y]).toEqual([114, 218]);
    expect(text.setFontSizeCalls).toEqual([QUEUED_BADGE_TWO_CHAR_FONT_SIZE]);
  });

  test('A 降到 0 ⇒ 回收（容器连同底衬圆与数字一起销毁）', () => {
    const h = makeLayer([UNIT_A]);
    h.layer.syncQueuedBadges([entry('A', 2)], BATTLEFIELD);
    const badge = badgesOf(h.containers)[0];
    expect(badge.children.every((child) => !child.destroyed)).toBe(true);

    h.layer.syncQueuedBadges([entry('A', 0)], BATTLEFIELD);

    expect(badge.destroyed).toBe(true);
    expect(badge.children.every((child) => child.destroyed)).toBe(true);
    expect(liveBadgesOf(h.containers)).toHaveLength(0);
    // 回收是真回收：条数回来时建的是新节点，不是把销毁过的节点捡回来
    h.layer.syncQueuedBadges([entry('A', 3)], BATTLEFIELD);
    expect(h.containers).toHaveLength(2);
    expect(badgesOf(h.containers)[1]).not.toBe(badge);
    expect(badgesOf(h.containers)[1].destroyed).toBe(false);
  });

  test('总览态 ⇒ 全部回收；回战场且有条数 ⇒ 重新出现', () => {
    const h = makeLayer([UNIT_A, UNIT_B]);
    h.layer.syncQueuedBadges([entry('A', 2), entry('B', 3)], BATTLEFIELD);
    expect(liveBadgesOf(h.containers)).toHaveLength(2);

    h.layer.syncQueuedBadges([entry('A', 2), entry('B', 3)], OVERVIEW);
    expect(badgesOf(h.containers).every((container) => container.destroyed)).toBe(true);
    // 总览态里即使来了新条数也不建（单位已缩得很小，徽标是噪点）
    h.layer.syncQueuedBadges([entry('A', 5), entry('B', 7)], OVERVIEW);
    expect(h.containers).toHaveLength(2);
    expect(h.texts).toHaveLength(2);

    // 回战场：按当前条数重新对账
    h.layer.syncQueuedBadges([entry('A', 2), entry('B', 3)], BATTLEFIELD);
    const revived = liveBadgesOf(h.containers);
    expect(revived).toHaveLength(2);
    expect(revived.map((container) => [container.x, container.y])).toEqual([
      [114, 218],
      [314, 418],
    ]);
    expect(h.texts.slice(2).map((text) => text.text)).toEqual(['2', '3']);
  });

  test('离线单位即使有 3 条排队也不建；在线变离线 ⇒ 已建的回收', () => {
    const h = makeLayer([UNIT_A, UNIT_B]);
    h.layer.syncQueuedBadges([entry('A', 2), entry('B', 3, 'offline')], BATTLEFIELD);
    expect(liveBadgesOf(h.containers)).toHaveLength(1);
    expect(h.texts.map((text) => text.text)).toEqual(['2']);

    // A 掉线：它的队列成了假信息 ⇒ 徽标收掉
    h.layer.syncQueuedBadges([entry('A', 2, 'offline')], BATTLEFIELD);
    expect(liveBadgesOf(h.containers)).toHaveLength(0);
  });

  test('条数未知（null）⇒ 不建；已知变未知 ⇒ 已建的回收（不编造）', () => {
    const h = makeLayer([UNIT_A, UNIT_B]);
    h.layer.syncQueuedBadges([entry('A', null), entry('B', 3)], BATTLEFIELD);
    expect(liveBadgesOf(h.containers)).toHaveLength(1);
    expect(h.texts.map((text) => text.text)).toEqual(['3']);

    h.layer.syncQueuedBadges([entry('A', null), entry('B', null)], BATTLEFIELD);
    expect(liveBadgesOf(h.containers)).toHaveLength(0);
  });

  test('destroy() 之后徽标节点全部销毁；再对账不抛、不建', () => {
    const h = makeLayer([UNIT_A, UNIT_B]);
    h.layer.syncQueuedBadges([entry('A', 2), entry('B', 3)], BATTLEFIELD);
    const created = badgesOf(h.containers);

    h.layer.destroy();

    expect(created).toHaveLength(2);
    expect(created.every((container) => container.destroyed)).toBe(true);
    expect(created.every((container) => container.children.every((child) => child.destroyed))).toBe(true);
    expect(() => h.layer.syncQueuedBadges([entry('A', 4), entry('B', 1)], BATTLEFIELD)).not.toThrow();
    expect(h.containers).toHaveLength(2);
    expect(h.texts).toHaveLength(2);
    // 顺手确认 destroy 确实走完了（全场那一个定时器被摘掉）
    expect(h.timers).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// task_1797104160370_10 / S5 R3 复审：单形状族 —— 一切文案都是同一个圆（「9+」缩字号 + 拆两行）
// ---------------------------------------------------------------------------

/** 一枚圆底衬在 graphic 上应有的记录：圆心 = 容器原点 (0, 0)、半径 = 样式表的 radius。 */
const CIRCLE_SHAPE = { x: 0, y: 0, radius: QUEUED_BADGE_STYLE.radius };
/** 底衬的取色：背景色 × 样式表的 α。 */
const BACKDROP_FILL = {
  color: QUEUED_BADGE_STYLE.backdropColor,
  alpha: QUEUED_BADGE_STYLE.backdropAlpha,
};

describe('syncQueuedBadges：单形状族（task_1797104160370_10 / S5 R3 复审）', () => {
  test('① 首次就是「9+」⇒ 仍是同一个圆（无胶囊），文字 6px 两行，位置 = 锚点 + (14, 18)', () => {
    const moved: FakeUnit = { id: 'A', status: 'idle', position: { x: 100, y: 200 } };
    const h = makeLayer([moved, UNIT_B]);

    h.layer.syncQueuedBadges([entry('A', 12), entry('B', 3)], BATTLEFIELD);

    expect(h.containers).toHaveLength(2);
    const badge = badgesOf(h.containers)[0];
    const graphic = badge.children[0] as FakeGraphics;
    const text = badge.children[1] as FakeText;
    const circle = badgesOf(h.containers)[1];
    // 底衬：只有圆，不存在胶囊（roundedRects 恒空）；取色同一套（背景色 × 样式表的 α）
    expect(graphic.circles).toEqual([CIRCLE_SHAPE]);
    expect(graphic.roundedRects).toEqual([]);
    expect(graphic.fills).toEqual([BACKDROP_FILL]);
    expect(graphic.clearCalls).toBe(0);
    // 数字：「9+」拆两行、字号缩到 6px；字体与主色不变，origin (0.5, 0.5) 落在圆心
    expect(text.text).toBe('9\n+');
    expect([text.x, text.y]).toEqual([0, 0]);
    expect(text.origins).toEqual([[0.5, 0.5]]);
    expect(text.style).toEqual({
      fontFamily: QUEUED_BADGE_STYLE.fontFamily,
      fontSize: `${QUEUED_BADGE_TWO_CHAR_FONT_SIZE}px`,
      color: QUEUED_BADGE_STYLE.textColor,
    });
    // 位置：两种文案共用同一个圆心 (+14, +18)
    expect([badge.x, badge.y]).toEqual([114, 218]);
    expect([circle.x, circle.y]).toEqual([314, 418]);
    // 深度与容器名：同圆徽标同一档
    expect(badge.depth).toBe(5);
    expect(badge.name).toBe(BADGE_NAME);

    // 跟位：单位挪了，徽标按同一个圆心跟走，跟位不重画、不改字号
    moved.position = { x: 500, y: 600 };
    h.layer.sync();
    expect([badge.x, badge.y]).toEqual([514, 618]);
    expect([circle.x, circle.y]).toEqual([314, 418]); // 没动的单位不动
    expect([graphic.clearCalls, graphic.circles.length]).toEqual([0, 1]);
    expect(text.setFontSizeCalls).toEqual([]);
  });

  test('② 「2」→「9+」⇒ 不新建节点、不 clear、不重画底衬：只 setFontSize + 换文字，位置不动', () => {
    const h = makeLayer([UNIT_A]);
    h.layer.syncQueuedBadges([entry('A', 2)], BATTLEFIELD);
    const badge = badgesOf(h.containers)[0];
    const graphic = badge.children[0] as FakeGraphics;
    const text = badge.children[1] as FakeText;
    expect(graphic.circles).toEqual([CIRCLE_SHAPE]);
    expect([graphic.roundedRects, graphic.clearCalls]).toEqual([[], 0]);
    // add.container / add.graphics / add.text 到此为止各建了几个
    const created = [h.containers.length, h.graphics.length, h.texts.length];

    h.layer.syncQueuedBadges([entry('A', 12)], BATTLEFIELD);

    // 不新建：三类显示对象的创建次数与换文案之前相同，容器里还是原来那两个对象
    expect([h.containers.length, h.graphics.length, h.texts.length]).toEqual(created);
    expect(badgesOf(h.containers)).toEqual([badge]);
    expect(badge.destroyed).toBe(false);
    expect(badge.children[0]).toBe(graphic);
    expect(badge.children[1]).toBe(text);
    // 形状族唯一 ⇒ 底衬不用动：没 clear、没重画（圆原样）、填充样式不重发
    expect(graphic.clearCalls).toBe(0);
    expect(graphic.circles).toBe(graphic.circles); // 同一个数组引用：圆没被清掉重画
    expect(graphic.circles).toEqual([CIRCLE_SHAPE]);
    expect(graphic.roundedRects).toEqual([]);
    expect(graphic.fills).toEqual([BACKDROP_FILL]);
    // 文字：同一个 text 对象，setFontSize 到 6px + 写一次「9\n+」
    expect(h.texts[0]).toBe(text);
    expect(text.text).toBe('9\n+');
    expect(text.setFontSizeCalls).toEqual([QUEUED_BADGE_TWO_CHAR_FONT_SIZE]);
    expect(text.setTextCalls).toEqual(['9\n+']);
    // 位置：单形状族没有中心位移 —— x 不动（114），竖直方向也不动
    expect([badge.x, badge.y]).toEqual([114, 218]);
  });

  test('③ 「9+」→「8」⇒ 同理：底衬零动作，setFontSize 回 10px + 换文字，位置不动', () => {
    const h = makeLayer([UNIT_A]);
    h.layer.syncQueuedBadges([entry('A', 10)], BATTLEFIELD);
    const badge = badgesOf(h.containers)[0];
    const graphic = badge.children[0] as FakeGraphics;
    const text = badge.children[1] as FakeText;
    expect([badge.x, badge.y]).toEqual([114, 218]);
    expect([graphic.clearCalls, graphic.circles.length, graphic.roundedRects.length]).toEqual([0, 1, 0]);
    expect(text.setFontSizeCalls).toEqual([]);
    const created = [h.containers.length, h.graphics.length, h.texts.length];

    h.layer.syncQueuedBadges([entry('A', 8)], BATTLEFIELD);

    expect([h.containers.length, h.graphics.length, h.texts.length]).toEqual(created);
    expect(badgesOf(h.containers)).toEqual([badge]);
    expect(badge.children[0]).toBe(graphic);
    expect(badge.children[1]).toBe(text);
    // 底衬仍是一个圆、clear 数不变；字号回到原值，文案换回单字符
    expect(graphic.clearCalls).toBe(0);
    expect(graphic.roundedRects).toEqual([]);
    expect(graphic.circles).toEqual([CIRCLE_SHAPE]);
    expect(graphic.fills).toEqual([BACKDROP_FILL]);
    expect(text.text).toBe('8');
    expect(text.setTextCalls).toEqual(['8']);
    // 创建「9+」时 6px 是 style 初值（不走 setFontSize）；此刻 9+ → 8 才第一次调：回到 10px
    expect(text.setFontSizeCalls).toEqual([QUEUED_BADGE_STYLE.fontSize]);
    expect(text.style.fontSize).toBe(`${QUEUED_BADGE_STYLE.fontSize}px`);
    expect([badge.x, badge.y]).toEqual([114, 218]);
  });

  test('④ 「5」→「6」（同为单字符）⇒ 只换文字；「10」→「15」（同为「9+」）连文字都不写', () => {
    const h = makeLayer([UNIT_A]);
    h.layer.syncQueuedBadges([entry('A', 5)], BATTLEFIELD);
    const badge = badgesOf(h.containers)[0];
    const graphic = badge.children[0] as FakeGraphics;
    const text = badge.children[1] as FakeText;
    const circlesDrawn = graphic.circles;

    h.layer.syncQueuedBadges([entry('A', 6)], BATTLEFIELD);

    // 底衬原样：没 clear（还是同一个数组，没被清空），fillStyle 没有重发，也没多画一个圆
    expect(graphic.clearCalls).toBe(0);
    expect(graphic.circles).toBe(circlesDrawn);
    expect(graphic.circles).toEqual([CIRCLE_SHAPE]);
    expect(graphic.fills).toEqual([BACKDROP_FILL]);
    expect(graphic.roundedRects).toEqual([]);
    // 只换文字；字号与位置都不动
    expect(text.setTextCalls).toEqual(['6']);
    expect(text.text).toBe('6');
    expect(text.setFontSizeCalls).toEqual([]);
    expect([badge.x, badge.y]).toEqual([114, 218]);

    // 「9+」之间走：5 → 10 条，文案都是「9+」（字号已在第一次跨文案时设过）
    h.layer.syncQueuedBadges([entry('A', 10)], BATTLEFIELD);
    expect([text.text, badge.x, badge.y]).toEqual(['9\n+', 114, 218]);
    const fontSizeCallsAtPill = text.setFontSizeCalls.length;

    h.layer.syncQueuedBadges([entry('A', 15)], BATTLEFIELD);

    // 形状没变、文案也没变 ⇒ 不 clear、不重画、不写文字、不改字号、不挪位
    expect([graphic.clearCalls, graphic.circles.length]).toEqual([0, 1]);
    expect(graphic.circles).toBe(circlesDrawn);
    expect(graphic.circles).toEqual([CIRCLE_SHAPE]);
    expect(graphic.fills).toEqual([BACKDROP_FILL]);
    expect(text.setTextCalls).toEqual(['6', '9\n+']);
    expect(text.setFontSizeCalls).toHaveLength(fontSizeCallsAtPill);
    expect([badge.x, badge.y]).toEqual([114, 218]);
    expect([h.containers.length, h.graphics.length, h.texts.length]).toEqual([1, 1, 1]);
  });

  test('⑤ 来回跨文案多次：底衬永远零动作、位置恒为 (+14, +18)；setFontSize 只在跨字号时出现', () => {
    const h = makeLayer([UNIT_A]);
    const trail: Array<[string, number, number, number]> = []; // [文案, x, y, 累计 setFontSize 次数]
    h.layer.syncQueuedBadges([entry('A', 9)], BATTLEFIELD);
    const badge = badgesOf(h.containers)[0];
    const graphic = badge.children[0] as FakeGraphics;
    const text = badge.children[1] as FakeText;
    trail.push([text.text, badge.x, badge.y, text.setFontSizeCalls.length]);
    // 9 → 10 → 12 → 99 → 8 → 5 → 9 → 10：字号变化的只有 9→9+（缩）、9+→8（回）、9→9+（再缩）
    for (const count of [10, 12, 99, 8, 5, 9, 10]) {
      h.layer.syncQueuedBadges([entry('A', count)], BATTLEFIELD);
      trail.push([text.text, badge.x, badge.y, text.setFontSizeCalls.length]);
    }

    expect(trail).toEqual([
      ['9', 114, 218, 0],
      ['9\n+', 114, 218, 1],
      ['9\n+', 114, 218, 1],
      ['9\n+', 114, 218, 1],
      ['8', 114, 218, 2],
      ['5', 114, 218, 2],
      ['9', 114, 218, 2],
      ['9\n+', 114, 218, 3],
    ]);
    // 终态：底衬仍是最初那一个圆、取色不变、始终是同一批 3 个显示对象；全程 0 次 clear
    expect(graphic.clearCalls).toBe(0);
    expect([graphic.circles, graphic.roundedRects, graphic.fills]).toEqual([[CIRCLE_SHAPE], [], [BACKDROP_FILL]]);
    expect([h.containers.length, h.graphics.length, h.texts.length]).toEqual([1, 1, 1]);
    expect(text.setTextCalls).toEqual(['9\n+', '8', '5', '9', '9\n+']);
    // setFontSize 的三步值：10 → 6 → 10 → 6（初值 10 不走 setFontSize）
    expect(text.setFontSizeCalls).toEqual([
      QUEUED_BADGE_TWO_CHAR_FONT_SIZE,
      QUEUED_BADGE_STYLE.fontSize,
      QUEUED_BADGE_TWO_CHAR_FONT_SIZE,
    ]);
  });
});

describe('syncQueuedBadges：对账的边界（task_223 / S5）', () => {
  test('文案没变就不重写文字；变了才写，涨落两个方向都跟', () => {
    const h = makeLayer([UNIT_A]);
    const labels = [2, 2, 5, 9, 10, 12, 1];
    for (const count of labels) h.layer.syncQueuedBadges([entry('A', count)], BATTLEFIELD);

    expect(h.containers).toHaveLength(1);
    expect(h.texts).toHaveLength(1);
    // 初值「2」是建节点时给的，不走 setText；此后每次变化各写一次
    expect(h.texts[0].setTextCalls).toEqual(['5', '9', '9\n+', '1']);
    expect(h.texts[0].text).toBe('1');
  });

  test('idle / executing / failed / completed 四型都画，而且画得一模一样（徽标不随相位改色）', () => {
    for (const status of ['idle', 'executing', 'failed', 'completed'] as const) {
      const h = makeLayer([UNIT_A]);
      h.layer.syncQueuedBadges([entry('A', 2, status)], BATTLEFIELD);
      const badge = badgesOf(h.containers)[0];
      const graphic = badge.children[0] as FakeGraphics;
      const text = badge.children[1] as FakeText;
      expect([badge.x, badge.y]).toEqual([114, 218]);
      expect(graphic.fills).toEqual([
        { color: QUEUED_BADGE_STYLE.backdropColor, alpha: QUEUED_BADGE_STYLE.backdropAlpha },
      ]);
      expect(text.text).toBe('2');
      expect(text.style.color).toBe(QUEUED_BADGE_STYLE.textColor);
      // 失败的红只属于头顶的 !：徽标的底衬与数字都不沾 danger
      expect(graphic.fills.some((fill) => fill.color !== QUEUED_BADGE_STYLE.backdropColor)).toBe(false);
    }
  });

  test('单位不在场上 ⇒ 不建节点；已建的当场回收（表现不许悬在已经不存在的单位身旁）', () => {
    const units: FakeUnit[] = [UNIT_A, UNIT_B];
    const h = makeLayer(units);
    h.layer.syncQueuedBadges([entry('ghost', 5)], BATTLEFIELD);
    expect(h.containers).toHaveLength(0);

    h.layer.syncQueuedBadges([entry('A', 2)], BATTLEFIELD);
    const badge = badgesOf(h.containers)[0];
    units.splice(0, units.length); // A 离场（注册表里已经没有它）
    h.layer.syncQueuedBadges([entry('A', 2)], BATTLEFIELD);
    expect(badge.destroyed).toBe(true);
    expect(h.containers).toHaveLength(1);
  });

  test('没出现在 entries 里的单位 ⇒ 回收（entries 是全量快照，缺席即「不再有徽标」）', () => {
    const h = makeLayer([UNIT_A, UNIT_B]);
    h.layer.syncQueuedBadges([entry('A', 2), entry('B', 3)], BATTLEFIELD);
    const [badgeA, badgeB] = badgesOf(h.containers);

    h.layer.syncQueuedBadges([entry('B', 3)], BATTLEFIELD);

    expect(badgeA.destroyed).toBe(true);
    expect(badgeB.destroyed).toBe(false);
    expect(liveBadgesOf(h.containers)).toHaveLength(1);

    // 空清单 = 全收
    h.layer.syncQueuedBadges([], BATTLEFIELD);
    expect(liveBadgesOf(h.containers)).toHaveLength(0);
  });

  test('空 entries 配总览态：既不建也不抛', () => {
    const h = makeLayer([UNIT_A]);
    expect(() => h.layer.syncQueuedBadges([], OVERVIEW)).not.toThrow();
    expect(h.containers).toHaveLength(0);
  });
});

describe('与头顶相位浮标分账（task_223 / S5）', () => {
  test('同一个单位：头顶 failed 的 ! 在头顶，徽标在右下方，两个容器各在各的位置', () => {
    const h = makeLayer([UNIT_A, UNIT_B]);
    h.board.setFailed('A');
    h.layer.syncQueuedBadges([entry('A', 2), entry('B', 3)], BATTLEFIELD);
    h.layer.sync();

    const marker = markersOf(h.containers);
    const badge = badgesOf(h.containers);
    // 头顶浮标：只有 A（B 闲着、板上没有它的表现）
    expect(marker).toHaveLength(1);
    expect(marker[0].depth).toBe(5);
    expect([marker[0].x, marker[0].y]).toEqual([100, 200 - 44]);
    // 徽标：A、B 各一枚，位置 = 锚点 + (14, 18)
    expect(badge.map((container) => [container.x, container.y])).toEqual([
      [114, 218],
      [314, 418],
    ]);
    expect(h.containers).toHaveLength(3);
  });

  test('两套生命周期互不顶替：徽标收起不碰头顶浮标，浮标收起不碰徽标', () => {
    const h = makeLayer([UNIT_A]);
    h.board.setFailed('A');
    h.layer.syncQueuedBadges([entry('A', 2)], BATTLEFIELD);
    h.layer.sync();
    const marker = markersOf(h.containers)[0];
    const badge = badgesOf(h.containers)[0];
    expect([marker.destroyed, badge.destroyed]).toEqual([false, false]);

    // 徽标归零：只收徽标，! 还在头顶
    h.layer.syncQueuedBadges([entry('A', 0)], BATTLEFIELD);
    expect(badge.destroyed).toBe(true);
    expect(marker.destroyed).toBe(false);

    // 浮标撤板（下一次状态变化）：sync() 只收浮标，不碰徽标的生死
    h.layer.syncQueuedBadges([entry('A', 1)], BATTLEFIELD);
    const freshBadge = badgesOf(h.containers)[1];
    expect(freshBadge.destroyed).toBe(false);
    h.board.clear('A');
    h.layer.sync();
    expect(marker.destroyed).toBe(true);
    expect(freshBadge.destroyed).toBe(false);
    expect(liveBadgesOf(h.containers)).toEqual([freshBadge]);
    // 闲置单位头顶没有浮标，sync() 也不会给它在浮标账上建任何东西
    expect(markersOf(h.containers)).toHaveLength(1);
    expect(markersOf(h.containers)[0].destroyed).toBe(true);
  });

  test('sync() 让徽标跟位（右击移动的终值到了，头顶浮标跟人走，徽标一起走）', () => {
    const moved: FakeUnit = { id: 'A', status: 'idle', position: { x: 100, y: 200 } };
    const units: FakeUnit[] = [moved, UNIT_B];
    const h = makeLayer(units);
    h.board.setFailed('A');
    h.layer.syncQueuedBadges([entry('A', 2), entry('B', 3)], BATTLEFIELD);
    h.layer.sync();
    const badgeA = badgesOf(h.containers)[0];
    const badgeB = badgesOf(h.containers)[1];
    const markerA = markersOf(h.containers)[0];

    // 位置真相更新：场景调 taskFxLayer.sync()（syncUnitPosition 的既有口径）
    moved.position = { x: 500, y: 600 };
    h.layer.sync();

    expect([markerA.x, markerA.y]).toEqual([500, 600 - 44]);
    expect([badgeA.x, badgeA.y]).toEqual([514, 618]);
    expect([badgeB.x, badgeB.y]).toEqual([314, 418]); // 没动的单位不动
    // 跟位不重建节点、不重写文字、不收节点
    expect([badgeA.destroyed, badgeB.destroyed, markerA.destroyed]).toEqual([false, false, false]);
    expect(h.containers).toHaveLength(3);
    expect(h.texts.map((text) => text.text)).toEqual(['2', '3']);
    expect(h.texts.every((text) => text.setTextCalls.length === 0)).toBe(true);

    // 单位离场：sync() 把徽标收掉（表现不许悬空），同头顶浮标的口径
    units.splice(0, units.length);
    h.layer.sync();
    expect(badgeA.destroyed).toBe(true);
    expect(badgeB.destroyed).toBe(true);
    expect(markerA.destroyed).toBe(true);
  });

  test('sync() 只让徽标跟位，不碰它的生死：闲置单位（头顶无浮标）的徽标不会被当成浮标回收，也不会被重建', () => {
    const h = makeLayer([UNIT_A, UNIT_B]);
    h.layer.syncQueuedBadges([entry('A', 2), entry('B', 3)], BATTLEFIELD);
    const [badgeA, badgeB] = badgesOf(h.containers);

    // 两个单位都闲着：头顶没有浮标 ⇒ 浮标账全空；sync() 走完浮标的「离场即收」也不会误伤徽标
    h.layer.sync();
    h.layer.sync();

    expect(markersOf(h.containers)).toHaveLength(0);
    expect(liveBadgesOf(h.containers)).toEqual([badgeA, badgeB]);
    expect(h.containers).toHaveLength(2); // 同一批节点，没有被销毁重建
    expect(h.texts).toHaveLength(2);
  });

  test('没有徽标时 sync() 不多碰显示对象（既有的浮标对账零影响）', () => {
    const h = makeLayer([UNIT_A, UNIT_B]);
    h.board.setFailed('A');
    h.layer.sync();
    expect(markersOf(h.containers)).toHaveLength(1);
    expect(badgesOf(h.containers)).toHaveLength(0);

    h.layer.sync();
    expect(h.containers).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// 接缝：S3 的数据原样画到徽标上
// ---------------------------------------------------------------------------

function task(id: string, characterId: string, status: CharacterTask['status']): CharacterTask {
  return {
    id,
    characterId,
    prompt: '干活',
    status,
    createdAt: 1,
    startedAt: null,
    endedAt: null,
    output: '',
  };
}

function unitView(id: string, name: string, status: UnitView['status'], characterId: string): UnitView {
  return { id, name, status, missionId: null, power: 1, characterId };
}

test('接缝：AtlasUnitSummary.queuedTaskCount（S3）⇒ 徽标文案就是各自排队的条数，别人的一条不算', () => {
  const tasks: CharacterTask[] = [
    // 甲：2 条排队 + 1 条在跑 ⇒ 徽标 2（在跑的不算待办）
    task('t1', 'ch-a', 'queued'),
    task('t2', 'ch-a', 'queued'),
    task('t3', 'ch-a', 'running'),
    // 乙：10 条排队 ⇒ 「9+」
    ...Array.from({ length: 10 }, (_, index) => task(`b${index}`, 'ch-b', 'queued')),
    // 丙（离线）：3 条排队 ⇒ 不画
    task('c1', 'ch-c', 'queued'),
    task('c2', 'ch-c', 'queued'),
    task('c3', 'ch-c', 'queued'),
    // 丁：只排了一条已完成的 ⇒ 0 ⇒ 不画
    task('d1', 'ch-d', 'completed'),
  ];
  const unitViews = [
    unitView('A', '甲', 'busy', 'ch-a'),
    unitView('B', '乙', 'idle', 'ch-b'),
    unitView('C', '丙', 'offline', 'ch-c'),
    unitView('D', '丁', 'idle', 'ch-d'),
  ];
  const registryUnits: FakeUnit[] = [
    { id: 'A', status: 'busy', position: { x: 100, y: 200 } },
    { id: 'B', status: 'idle', position: { x: 300, y: 400 } },
    { id: 'C', status: 'idle', position: { x: 500, y: 600 } },
    { id: 'D', status: 'idle', position: { x: 700, y: 800 } },
  ];
  const h = makeLayer(registryUnits);

  // 场景 syncQueuedBadges() 做的那一步字段翻译（id / status / queuedTaskCount）
  const entries: QueuedBadgeEntry[] = summarizeAtlasUnits(unitViews, tasks).map((unit) => ({
    unitId: unit.id,
    status: unit.status,
    queuedCount: unit.queuedTaskCount,
  }));
  expect(entries.map((item) => [item.unitId, item.status, item.queuedCount])).toEqual([
    ['A', 'executing', 2],
    ['B', 'idle', 10],
    ['C', 'offline', 3],
    ['D', 'completed', 0],
  ]);

  h.layer.syncQueuedBadges(entries, BATTLEFIELD);

  expect(
    liveBadgesOf(h.containers).map((container) => [container.x, container.y]),
  ).toEqual([
    [114, 218],
    [314, 418], // R3 复审：乙的「9+」也是同一个圆 ⇒ 圆心与单数字一致（300 + 14）
  ]);
  expect(h.texts.map((text) => text.text)).toEqual(['2', '9\n+']);
});

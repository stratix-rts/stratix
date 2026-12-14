/**
 * 单测：任务生命周期 → 战场单位表现的纯映射层（world/objects/task-fx.ts，task_038）。
 * 覆盖：
 *   - TaskFxBoard：三类落点（started→working / completed→done / failed→failed）、
 *     done 的 1.5s 淡出窗口（注入时钟确定性推进）、failed 驻留、换相顶替、clear/clearAll；
 *   - visibleMarker 表现裁决：busy 派生永远画环（读档恢复成立）、无 busy 支撑的 working 不画；
 *   - applyTaskFxEvent：characterId → 单位集合的落地映射（0/1/N 命中）；
 *   - 桩场景全链路：真总线 + 真桥接层 + 真 registry + 真 board —— 模拟场景的接线方式
 *     （BattlefieldScene import phaser 无法进 node 测试，但它的接线逻辑恰好就是
 *     syncUnits / syncTaskEvent 两个纯转发，桩在此按同一口径复刻）。
 *
 * @jest-environment node
 */

import { emitState, emitWorldEvent, resetBus } from '../../core/bus';
import type { CharacterTask, UnitView, WorldState } from '../../core/types';
import { createInitialState } from '../../core/store';
import { createWorldBridge, type WorldScenePort } from '../bridge/bus-adapter';
import { UnitRegistry } from '../objects/unit-registry';
import {
  QUEUED_BADGE_GAP,
  QUEUED_BADGE_STYLE,
  QUEUED_BADGE_TWO_CHAR_FONT_SIZE,
  TASK_FX_STYLE,
  TaskFxBoard,
  applyTaskFxEvent,
  queuedBadgeBackdrop,
  queuedBadgeFontSize,
  queuedBadgeLabel,
  queuedBadgeOffset,
  queuedBadgeTwoCharText,
  shouldShowQueuedBadge,
  type TaskFxUnitRef,
} from '../objects/task-fx';
// task_223 / S5 追加的导入（上方既有 import 行一字未动）。
import type { AtlasUnitStatus } from '../../core/project/atlas-projection';
import { NAMETAG_STYLE } from '../objects/unit-presence';
import { WORLD_PALETTE } from '../theme';

function makeTask(characterId: string, status: CharacterTask['status'] = 'running'): CharacterTask {
  return {
    id: `task-${characterId}`,
    characterId,
    prompt: '干活',
    status,
    createdAt: 1,
    startedAt: null,
    endedAt: null,
    output: '',
  };
}

describe('TaskFxBoard：三类落点与生命周期', () => {
  test('started → working；completed → done；failed → failed', () => {
    const board = new TaskFxBoard({ now: () => 0 });
    board.setWorking('u1');
    expect(board.markerFor('u1')?.kind).toBe('working');
    board.setDone('u1');
    expect(board.markerFor('u1')?.kind).toBe('done');
    board.setFailed('u1');
    expect(board.markerFor('u1')?.kind).toBe('failed');
  });

  test('done 在 ttl 内可见，过期即惰性剔除（注入时钟确定性推进）', () => {
    let clockNow = 1_000;
    const board = new TaskFxBoard({ now: () => clockNow });
    board.setDone('u1');
    expect(board.markerFor('u1')?.kind).toBe('done');

    clockNow += TASK_FX_STYLE.done.ttlMs - 1;
    expect(board.markerFor('u1')).not.toBeNull(); // 差 1ms 还在

    clockNow += 1;
    expect(board.markerFor('u1')).toBeNull(); // 到点剔除
  });

  test('failed 不自动过期（驻留到下一次状态变化）', () => {
    let clockNow = 0;
    const board = new TaskFxBoard({ now: () => clockNow });
    board.setFailed('u1');
    clockNow += 60_000;
    expect(board.markerFor('u1')?.kind).toBe('failed'); // 一分钟后还在
  });

  test('换相返回 changed=true；同相位重复事件刷新时刻但不报变化', () => {
    let clockNow = 0;
    const board = new TaskFxBoard({ now: () => clockNow });
    expect(board.setWorking('u1')).toBe(true);
    expect(board.setWorking('u1')).toBe(false);
    expect(board.setFailed('u1')).toBe(true);

    clockNow = 100;
    board.setDone('u1');
    expect(board.markerFor('u1')?.sinceMs).toBe(100);
    clockNow = 500;
    board.setDone('u1'); // 重复完成事件：重计淡出窗
    expect(board.markerFor('u1')?.sinceMs).toBe(500);
  });

  test('clear / clearAll（单位离场，浮标不许悬空）', () => {
    const board = new TaskFxBoard({ now: () => 0 });
    board.setFailed('u1');
    board.setFailed('u2');
    expect(board.clear('u1')).toBe(true);
    expect(board.clear('u1')).toBe(false); // 幂等
    expect(board.markerFor('u1')).toBeNull();
    expect(board.markerFor('u2')?.kind).toBe('failed');
    board.clearAll();
    expect(board.markerFor('u2')).toBeNull();
  });
});

describe('visibleMarker：busy 派生与事件板的合并裁决', () => {
  const board = new TaskFxBoard({ now: () => 0 });

  test('busy 永远画环 —— 不依赖事件（读档恢复：有 running 任务、没经历过 started 事件）', () => {
    expect(board.visibleMarker('u-restore', 'busy')).toBe('working');
  });

  test('busy 压过事件板上的 done/failed（开工了就只画环）', () => {
    board.setDone('u1');
    expect(board.visibleMarker('u1', 'busy')).toBe('working');
    board.setFailed('u1');
    expect(board.visibleMarker('u1', 'busy')).toBe('working');
  });

  test('非 busy：done/failed 照画；板上的 working 无 busy 支撑不画（防事件乱序）', () => {
    board.setDone('u2');
    expect(board.visibleMarker('u2', 'idle')).toBe('done');
    board.setFailed('u3');
    expect(board.visibleMarker('u3', 'offline')).toBe('failed');
    board.setWorking('u4');
    expect(board.visibleMarker('u4', 'idle')).toBeNull();
    expect(board.visibleMarker('u5', 'idle')).toBeNull(); // 没有板也没环
  });
});

describe('applyTaskFxEvent：characterId → 单位落地', () => {
  const board = new TaskFxBoard({ now: () => 0 });
  const units: TaskFxUnitRef[] = [
    { id: 'u-a', characterId: 'ch-a' },
    { id: 'u-a2', characterId: 'ch-a' },
    { id: 'u-b', characterId: 'ch-b' },
    { id: 'u-plain', characterId: null },
  ];

  test('命中全部同角色单位，返回命中 id；任务未上战场的角色静默跳过', () => {
    expect(applyTaskFxEvent(board, units, makeTask('ch-a'), 'started')).toEqual(['u-a', 'u-a2']);
    expect(board.markerFor('u-a')?.kind).toBe('working');
    expect(board.markerFor('u-a2')?.kind).toBe('working');
    expect(board.markerFor('u-b')).toBeNull();

    expect(applyTaskFxEvent(board, units, makeTask('ch-ghost'), 'failed')).toEqual([]);
  });

  test('completed / failed 相位落对应浮标', () => {
    applyTaskFxEvent(board, units, makeTask('ch-b'), 'completed');
    expect(board.markerFor('u-b')?.kind).toBe('done');
    applyTaskFxEvent(board, units, makeTask('ch-b'), 'failed');
    expect(board.markerFor('u-b')?.kind).toBe('failed');
  });
});

describe('桩场景全链路：总线 → 桥 → (registry + board) → 表现', () => {
  /**
   * 桩场景：按 BattlefieldScene 的真实接线方式复刻（syncUnits 对账 + removed 清浮标 +
   * syncTaskEvent 落地 + visibleMarker 裁决）。Phaser 绘制层不在链上 —— 它只是把
   * visibleMarker 的结果画出来，映射对错在本层就能断言（规格⑤的"桩场景"口径）。
   */
  function createStubScene() {
    const registry = new UnitRegistry();
    const board = new TaskFxBoard({ now: () => 0 });
    const port: WorldScenePort = {
      syncUnits: (units) => {
        const result = registry.sync(units);
        for (const id of result.removed) board.clear(id);
      },
      syncSelection: () => {},
      syncTaskEvent: (task, phase) => {
        applyTaskFxEvent(board, registry.list(), task, phase);
      },
    };
    return { registry, board, port };
  }

  const unitViews = (status: UnitView['status']): UnitView[] => [
    { id: 'u-a', name: '甲', status, missionId: null, power: 1, characterId: 'ch-a' },
    { id: 'u-b', name: '乙', status: 'idle' as const, missionId: null, power: 1, characterId: 'ch-b' },
  ];

  function stateWith(units: UnitView[]): WorldState {
    return {
      ...createInitialState(),
      units,
      selection: { unitIds: [], previewUnitIds: [], revision: 1 },
    };
  }

  beforeEach(() => resetBus());
  afterEach(() => resetBus());

  test('task.started → busy 状态 + working 环（事件先到/状态先到都成立）', () => {
    const { registry, board, port } = createStubScene();
    const bridge = createWorldBridge(port);

    // core/task 的真实时序：先 setState（busy 派生广播），后发 task.started
    emitState(stateWith(unitViews('busy')));
    emitWorldEvent({ type: 'task.started', task: makeTask('ch-a') });

    expect(registry.get('u-a')?.status).toBe('busy'); // busy 派生链路正确
    expect(board.visibleMarker('u-a', registry.get('u-a')!.status)).toBe('working');
    bridge.destroy();
  });

  test('读档恢复：只有 busy 状态广播、没有事件 → 环照样画（busy 派生正确性）', () => {
    const { registry, board, port } = createStubScene();
    const bridge = createWorldBridge(port);

    emitState(stateWith(unitViews('busy')));
    expect(board.visibleMarker('u-a', registry.get('u-a')!.status)).toBe('working');
    bridge.destroy();
  });

  test('task.completed → 先收 busy（状态广播）再落 ✓；环让位给 ✓', () => {
    const { registry, board, port } = createStubScene();
    const bridge = createWorldBridge(port);

    emitState(stateWith(unitViews('busy')));
    emitWorldEvent({ type: 'task.started', task: makeTask('ch-a') });
    emitState(stateWith(unitViews('idle'))); // 完成收尾：状态先回 idle
    emitWorldEvent({ type: 'task.completed', task: { ...makeTask('ch-a'), status: 'completed' } });

    expect(registry.get('u-a')?.status).toBe('idle');
    expect(board.visibleMarker('u-a', 'idle')).toBe('done');
    bridge.destroy();
  });

  test('task.failed → 红 ! 驻留（之后单位离场才收）', () => {
    const { registry, board, port } = createStubScene();
    const bridge = createWorldBridge(port);

    emitState(stateWith(unitViews('busy')));
    emitWorldEvent({ type: 'task.started', task: makeTask('ch-a') });
    emitState(stateWith(unitViews('idle')));
    emitWorldEvent({ type: 'task.failed', task: { ...makeTask('ch-a'), status: 'failed' } });
    expect(board.visibleMarker('u-a', 'idle')).toBe('failed');

    // 单位离开战场：状态广播里没有它 → 浮标随之清掉，不悬空
    emitState(stateWith([unitViews('idle')[1]]));
    expect(registry.get('u-a')).toBeUndefined();
    expect(board.markerFor('u-a')).toBeNull();
    bridge.destroy();
  });

  test('task.queued 不产生战场表现（还没轮到它动）', () => {
    const { board, port } = createStubScene();
    const bridge = createWorldBridge(port);

    emitState(stateWith(unitViews('idle')));
    emitWorldEvent({ type: 'task.queued', task: makeTask('ch-a', 'queued') });

    expect(board.markerFor('u-a')).toBeNull();
    bridge.destroy();
  });
});


// ============================================================================
// 审批门浮标（task_049）：awaiting_approval → 黄色 ?（驻留到裁决）
// ============================================================================

describe('审批门浮标：setAwaiting 与相位落地（task_049）', () => {
  test('awaiting_approval → ? 浮标，不自动过期（驻留到裁决，与 failed 的 ! 同语义）', () => {
    let clockNow = 0;
    const board = new TaskFxBoard({ now: () => clockNow });
    expect(board.setAwaiting('u1')).toBe(true);
    expect(board.markerFor('u1')?.kind).toBe('awaiting');
    clockNow += 3_600_000; // 挂起不限时：一小时后问号还在
    expect(board.markerFor('u1')?.kind).toBe('awaiting');
    expect(board.setAwaiting('u1')).toBe(false); // 同相位重复事件不报变化
  });

  test('visibleMarker：awaiting 浮标在单位不 busy 时可见（挂起不算忙 —— 头顶 ? 就是它的表现）', () => {
    const board = new TaskFxBoard({ now: () => 0 });
    board.setAwaiting('u1');
    expect(board.visibleMarker('u1', 'idle')).toBe('awaiting');
    // 单位恰好 busy（同角色另一条任务在跑）→ 环优先（干活的表象优先于等待的表象）
    expect(board.visibleMarker('u1', 'busy')).toBe('working');
  });

  test('applyTaskFxEvent 落 awaiting 相位；批准（started 相位）盖回工作环', () => {
    const board = new TaskFxBoard({ now: () => 0 });
    const units: TaskFxUnitRef[] = [{ id: 'u-a', characterId: 'ch-a' }];
    expect(applyTaskFxEvent(board, units, makeTask('ch-a'), 'awaiting_approval')).toEqual(['u-a']);
    expect(board.markerFor('u-a')?.kind).toBe('awaiting');
    // 批准 → 桥接层折算 started 相位 → 工作环盖掉问号
    applyTaskFxEvent(board, units, makeTask('ch-a'), 'started');
    expect(board.markerFor('u-a')?.kind).toBe('working');
    // 外部失败 → failed 相位 → ! 盖掉问号
    applyTaskFxEvent(board, units, makeTask('ch-a'), 'awaiting_approval');
    applyTaskFxEvent(board, units, makeTask('ch-a'), 'failed');
    expect(board.markerFor('u-a')?.kind).toBe('failed');
  });
});


// ============================================================================
// 单位身旁的待办徽标（task_223 / S5）：文案 / 画不画 / 样式 —— 纯裁决，零 Phaser
// （绘制与对账在 __tests__/task-queued-badge.test.ts）
// ============================================================================

describe('待办徽标：queuedBadgeLabel（task_223 / S5）', () => {
  test('未知（null）/ 0 条 ⇒ 不画（null）—— 不编造', () => {
    expect(queuedBadgeLabel(null)).toBeNull();
    expect(queuedBadgeLabel(0)).toBeNull();
  });

  test('1–9 ⇒ 原样数字', () => {
    expect(queuedBadgeLabel(1)).toBe('1');
    expect(queuedBadgeLabel(9)).toBe('9');
    for (let count = 1; count <= 9; count += 1) {
      expect(queuedBadgeLabel(count)).toBe(String(count));
    }
  });

  test('超过 9 ⇒ 「9+」（10 是第一个溢出位）', () => {
    expect(queuedBadgeLabel(10)).toBe('9+');
    expect(queuedBadgeLabel(99)).toBe('9+');
  });

  test('负数 / NaN / ±Infinity 不是「排着几条」⇒ 不画（不拿「9+」冒充数不出来的队列）', () => {
    expect(queuedBadgeLabel(-1)).toBeNull();
    expect(queuedBadgeLabel(Number.NaN)).toBeNull();
    expect(queuedBadgeLabel(Number.POSITIVE_INFINITY)).toBeNull();
    expect(queuedBadgeLabel(Number.NEGATIVE_INFINITY)).toBeNull();
  });
});

describe('待办徽标：shouldShowQueuedBadge（task_223 / S5）', () => {
  /** 五型全集（AtlasUnitStatus）；离线单列，其余四型共用一条规则。 */
  const ALL_STATUSES: readonly AtlasUnitStatus[] = ['idle', 'executing', 'failed', 'completed', 'offline'];
  const FOUR_ONLINE_STATUSES: readonly AtlasUnitStatus[] = ['idle', 'executing', 'failed', 'completed'];

  test('总览态恒不画（五型 × 有条数，一个都不画）', () => {
    for (const status of ALL_STATUSES) {
      expect(shouldShowQueuedBadge({ status, queuedCount: 3 }, { overview: true })).toBe(false);
    }
  });

  test('idle / executing / failed / completed 且有排队 ⇒ 画（徽标不因相位让位）', () => {
    for (const status of FOUR_ONLINE_STATUSES) {
      expect(shouldShowQueuedBadge({ status, queuedCount: 1 }, { overview: false })).toBe(true);
    }
    // 闲置是主要场景：单位闲着、头顶什么都不画，但排着活 —— 徽标替它说话。
    expect(shouldShowQueuedBadge({ status: 'idle', queuedCount: 5 }, { overview: false })).toBe(true);
  });

  test('离线单位即使有 3 条排队也不画（离线的队列是假信息）', () => {
    expect(shouldShowQueuedBadge({ status: 'offline', queuedCount: 3 }, { overview: false })).toBe(false);
    expect(shouldShowQueuedBadge({ status: 'offline', queuedCount: 12 }, { overview: false })).toBe(false);
  });

  test('条数未知（null）⇒ 不画，四型皆然', () => {
    for (const status of FOUR_ONLINE_STATUSES) {
      expect(shouldShowQueuedBadge({ status, queuedCount: null }, { overview: false })).toBe(false);
    }
  });

  test('条数为 0 ⇒ 不画，四型皆然', () => {
    for (const status of FOUR_ONLINE_STATUSES) {
      expect(shouldShowQueuedBadge({ status, queuedCount: 0 }, { overview: false })).toBe(false);
    }
  });

  test('裁决不改入参、不持有状态（同一输入反复问，答案一致）', () => {
    const unit = Object.freeze({ status: 'idle' as const, queuedCount: 2 });
    const options = Object.freeze({ overview: false });
    expect(shouldShowQueuedBadge(unit, options)).toBe(true);
    expect(shouldShowQueuedBadge(unit, options)).toBe(true);
    expect(unit).toEqual({ status: 'idle', queuedCount: 2 });
  });
});

describe('待办徽标：QUEUED_BADGE_STYLE（task_223 / S5）', () => {
  test('样式冻结，且落在单位右下方（offsetX > 0 && offsetY > 0）', () => {
    expect(Object.isFrozen(QUEUED_BADGE_STYLE)).toBe(true);
    expect(QUEUED_BADGE_STYLE.offsetX).toBeGreaterThan(0);
    expect(QUEUED_BADGE_STYLE.offsetY).toBeGreaterThan(0);
    // 设计稿 §2.3 的数字：右下方 +14 / +18、半径 7、10px。
    // R3（task_223）：底衬 α0.85（原 α0.6 —— 网格线透出）。
    // R3 复审（task_1797104160370_10）：形状族收敛为单圆，「9+」靠 fontScaleTwoChar 缩字号 + 拆两行进圆，
    //   胶囊三件套（pillWidth / pillHeight / pillRadius）退出样式表。
    expect(QUEUED_BADGE_STYLE).toEqual({
      offsetX: 14,
      offsetY: 18,
      radius: 7,
      fontSize: 10,
      fontFamily: 'monospace',
      textColor: '#e6e9ef',
      backdropColor: WORLD_PALETTE.background,
      backdropAlpha: 0.85,
      fontScaleTwoChar: 0.6,
    });
  });

  test('字体与数字色和名签同源（NAMETAG_STYLE），底衬色 = 调色板背景（同 ✓/! 浮标的底衬）', () => {
    expect(QUEUED_BADGE_STYLE.fontFamily).toBe(NAMETAG_STYLE.fontFamily);
    expect(QUEUED_BADGE_STYLE.textColor).toBe(NAMETAG_STYLE.nameColor);
    expect(QUEUED_BADGE_STYLE.backdropColor).toBe(WORLD_PALETTE.background);
    expect(QUEUED_BADGE_STYLE.backdropColor).toBe(TASK_FX_STYLE.marker.backdropColor);
    // R3（task_223）：徽标底衬比 ✓/! 浮标的底衬更实 —— 强视觉模型（MiniMax-M4）看图指出
    // α0.6 时地形网格线会从徽标里透出来（徽标正好压在网格线上时略有伪装效果）。
    expect(QUEUED_BADGE_STYLE.backdropAlpha).toBeGreaterThan(TASK_FX_STYLE.marker.backdropAlpha);
  });

  test('三块分区在竖直方向互不重叠：名签在最上、头顶浮标居中、徽标在单位下方', () => {
    // 名签锚点在头顶（origin (0.5,1)，文字向上长）⇒ 名签整体在锚点之上。
    const nametagBottom = NAMETAG_STYLE.yAboveUnit; // -66
    // 头顶浮标：圆心在 -yAboveUnit，半径 marker.radius。
    const markerTop = -TASK_FX_STYLE.marker.yAboveUnit - TASK_FX_STYLE.marker.radius; // -55
    const markerBottom = -TASK_FX_STYLE.marker.yAboveUnit + TASK_FX_STYLE.marker.radius; // -33
    // 徽标：圆心在单位锚点下方 offsetY，半径 radius。
    const badgeTop = QUEUED_BADGE_STYLE.offsetY - QUEUED_BADGE_STYLE.radius; // 11
    const badgeBottom = QUEUED_BADGE_STYLE.offsetY + QUEUED_BADGE_STYLE.radius; // 25

    expect(nametagBottom).toBeLessThan(markerTop);
    expect(markerBottom).toBeLessThan(0); // 浮标整体在锚点之上
    expect(badgeTop).toBeGreaterThan(0); // 徽标整体在锚点之下
    expect(badgeTop).toBeGreaterThan(markerBottom);
    // 徽标整体在锚点右侧（offsetX - radius > 0），不压单位正中。
    expect(QUEUED_BADGE_STYLE.offsetX - QUEUED_BADGE_STYLE.radius).toBeGreaterThan(0);
    expect(badgeBottom).toBeGreaterThan(badgeTop);
  });
});

describe('待办徽标：单形状族与贴身距离（task_1797104160370_10 / S5 R3 复审）', () => {
  /** 条数 → 底衬。queuedBadgeLabel 给 null 的条数（0 / 未知）根本不该走到问形状这一步，走到就当场抛。 */
  function backdropFor(count: number) {
    const label = queuedBadgeLabel(count);
    if (label === null) throw new Error(`queuedBadgeLabel(${count}) 是 null，不该问形状`);
    return queuedBadgeBackdrop(label);
  }

  test('任何条数 ⇒ 唯一形状是圆（半径 = QUEUED_BADGE_STYLE.radius），形状族不再随文案分裂', () => {
    expect(queuedBadgeBackdrop('1')).toEqual({ kind: 'circle', radius: 7 });
    expect(queuedBadgeBackdrop('2')).toEqual({ kind: 'circle', radius: QUEUED_BADGE_STYLE.radius });
    expect(queuedBadgeBackdrop('9')).toEqual({ kind: 'circle', radius: QUEUED_BADGE_STYLE.radius });
    expect(queuedBadgeBackdrop('9+')).toEqual({ kind: 'circle', radius: QUEUED_BADGE_STYLE.radius });
    // 1–9 全是圆，10 以上（文案恒「9+」）也是同一个圆
    for (let count = 1; count <= 9; count += 1) {
      expect(backdropFor(count)).toEqual({ kind: 'circle', radius: 7 });
    }
    expect(backdropFor(10)).toEqual({ kind: 'circle', radius: 7 });
    expect(backdropFor(999)).toEqual({ kind: 'circle', radius: 7 });
  });

  test('落点：所有文案共用同一个圆心 (+14, +18)', () => {
    for (const label of ['1', '2', '9', '9+']) {
      expect(queuedBadgeOffset(queuedBadgeBackdrop(label))).toEqual({
        x: QUEUED_BADGE_STYLE.offsetX,
        y: QUEUED_BADGE_STYLE.offsetY,
      });
    }
  });

  test('三种条数的贴身距离是同一个常量 QUEUED_BADGE_GAP（≈ −0.20，轻微压边 = 设计原意）', () => {
    // 一处定义：gap = ‖(offsetX, offsetY)‖ − 单位身体半径 16 − 徽标半径 7。
    expect(QUEUED_BADGE_GAP).toBeCloseTo(Math.hypot(14, 18) - 16 - 7, 10);
    expect(QUEUED_BADGE_GAP).toBeLessThan(0); // 贴身（轻微压边），不悬空
    expect(QUEUED_BADGE_GAP).toBeGreaterThan(-1); // 只压一点，不咬进身体
    // 「1 / 2 / 9+」三种文案的底衬形状与圆心完全一致 ⇒ gap 恒等（形状族不统一的问题在源头消失）
    for (const label of ['1', '2', '9+']) {
      const backdrop = queuedBadgeBackdrop(label);
      const offset = queuedBadgeOffset(backdrop);
      const gap = Math.hypot(offset.x, offset.y) - backdrop.radius - 16;
      expect(gap).toBe(QUEUED_BADGE_GAP);
    }
  });

  test('「9+」进圆的手段：缩放字号 6px + 拆两行「9\\n+」，单字符不缩也不拆', () => {
    expect(QUEUED_BADGE_TWO_CHAR_FONT_SIZE).toBe(6);
    expect(queuedBadgeFontSize('2')).toBe(QUEUED_BADGE_STYLE.fontSize);
    expect(queuedBadgeFontSize('9')).toBe(QUEUED_BADGE_STYLE.fontSize);
    expect(queuedBadgeFontSize('9+')).toBe(QUEUED_BADGE_TWO_CHAR_FONT_SIZE);
    expect(queuedBadgeTwoCharText('9+')).toBe('9\n+');
    expect(queuedBadgeTwoCharText('2')).toBe('2'); // 单字符原样（不拆行）
  });

  test('两个纯函数不改入参、不持有状态（同一输入反复问，答案一致）', () => {
    const label = '9+';
    expect(queuedBadgeOffset(queuedBadgeBackdrop(label))).toEqual(queuedBadgeOffset(queuedBadgeBackdrop(label)));
    expect(queuedBadgeBackdrop(label)).toEqual(queuedBadgeBackdrop(label));
  });
});

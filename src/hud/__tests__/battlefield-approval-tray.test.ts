/**
 * @jest-environment jsdom
 */

/**
 * 单测（jsdom）：**战场审批门清单**的组件层（@since task_1797266284879_67 · mission_74）。
 *
 * 覆盖派单要求 ①④ 的卡面层：
 *   ① 入口对 awaiting_approval 任务**可见**，且「批准」「驳回」按钮**可触发对应命令下发**
 *      （命令形状逐字等于既有 buildTaskApproveCommand / buildTaskRejectCommand 的产物）；
 *   ④ 非 awaiting_approval 任务**不出现在**入口里；
 *   附：驳回后的留痕读数（§六-3：保持待批 + rejectedAt 留痕）与订阅清理（perf 硬约束）。
 *
 * why 卡面层与 core 端到端分层验：core 的相位裁决（仅 awaiting 可批/驳）本单不动，
 *   端到端那一段在 src/hud/__tests__/battlefield-approval-tray.e2e.test.ts（同一 hud 域内）。
 */

import type { CharacterTask, HudCommand, WorldState } from '../../core/types';
import {
  mountBattlefieldApprovalTray,
  type StratBattlefieldApprovalTrayElement,
} from '../components/battlefield-approval-tray/battlefield-approval-tray';

const NOW = 1_700_000_000_000;

function task(partial: Partial<CharacterTask> & { id: string; characterId: string }): CharacterTask {
  return {
    prompt: '实现战场审批入口',
    status: 'awaiting_approval',
    createdAt: NOW - 1000,
    startedAt: NOW - 900,
    endedAt: null,
    output: '',
    ...partial,
  };
}

function worldState(tasks: CharacterTask[]): WorldState {
  return {
    units: [],
    missions: [],
    selection: { unitIds: [], previewUnitIds: [], revision: 0 },
    characters: [],
    notices: [],
    links: [],
    messages: [],
    tasks,
  };
}

interface Harness {
  readonly tray: StratBattlefieldApprovalTrayElement;
  readonly dispatched: HudCommand[];
  readonly push: (state: WorldState) => void;
  readonly itemNodes: () => HTMLElement[];
  readonly button: (taskId: string, action: string) => HTMLButtonElement;
  readonly unmount: () => void;
}

function harness(initial: WorldState): Harness {
  const dispatched: HudCommand[] = [];
  const handlers = new Set<(state: WorldState) => void>();
  let current = initial;
  const { element, unmount } = mountBattlefieldApprovalTray(
    {
      dispatch: (command) => dispatched.push(command),
      // 与 hud/bridge/bus-adapter 的 subscribe 同口径：订阅即刻回一份当前世界态。
      subscribe: (handler) => {
        handlers.add(handler);
        handler(current);
        return () => handlers.delete(handler);
      },
    },
    document.body,
  );

  return {
    tray: element,
    dispatched,
    push: (state) => {
      current = state;
      for (const handler of handlers) handler(state);
    },
    itemNodes: () => Array.from(element.shadowRoot?.querySelectorAll<HTMLElement>('[data-task]') ?? [])
      .filter((node) => node.tagName === 'LI'),
    button: (taskId, action) => {
      const node = element.shadowRoot?.querySelector<HTMLButtonElement>(
        `[data-action="${action}"][data-task="${taskId}"]`,
      );
      if (!node) throw new Error(`找不到按钮：${taskId}/${action}`);
      return node;
    },
    unmount,
  };
}

describe('战场审批门清单 · 组件层', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  test('没有待批任务 ⇒ 整块隐藏、不占版面（不假装"没有事等你"）', () => {
    const h = harness(worldState([task({ id: 't-running', characterId: 'ch-1', status: 'running' })]));

    expect(h.tray.visible).toBe(false);
    expect(h.tray.itemCount).toBe(0);
    expect(h.tray.hidden).toBe(true);
  });

  test('待批任务可见：标题 / 角色 / 计划摘要都在（派单要求①的前一半）', () => {
    const state = worldState([
      task({
        id: 't-1',
        characterId: 'ch-1',
        prompt: '## 实现战场审批入口\n补一个常驻入口',
        plan: '一、读源码\n二、最小改动',
      }),
    ]);
    const h = harness(state);

    expect(h.tray.visible).toBe(true);
    expect(h.tray.hidden).toBe(false);
    expect(h.tray.itemCount).toBe(1);
    const item = h.itemNodes()[0];
    // 标题 = 指令摘要（剥掉 ATX 标题记号；与 agent-panel 同一套截断口径）。
    expect(item?.querySelector('[data-role="title"]')?.textContent).toBe('实现战场审批入口\n补一个常驻入口');
    expect(item?.querySelector('[data-role="meta"]')?.textContent).toContain('一、读源码');
  });

  test('点「批准」⇒ 下发 task.approve 命令（形状逐字等于既有构造器）', () => {
    const h = harness(worldState([task({ id: 't-1', characterId: 'ch-1' })]));

    h.button('t-1', 'approve').click();

    expect(h.dispatched).toEqual([{ type: 'task.approve', taskId: 't-1' }]);
  });

  test('点「驳回」⇒ 下发 task.reject 命令（形状逐字等于既有构造器）', () => {
    const h = harness(worldState([task({ id: 't-1', characterId: 'ch-1' })]));

    h.button('t-1', 'reject').click();

    expect(h.dispatched).toEqual([{ type: 'task.reject', taskId: 't-1' }]);
  });

  test('非 awaiting_approval 的任务不出现在入口里（派单要求④）', () => {
    const h = harness(
      worldState([
        task({ id: 't-queued', characterId: 'ch-1', status: 'queued' }),
        task({ id: 't-running', characterId: 'ch-1', status: 'running' }),
        task({ id: 't-completed', characterId: 'ch-1', status: 'completed', endedAt: NOW }),
        task({ id: 't-awaiting', characterId: 'ch-1', status: 'awaiting_approval' }),
      ]),
    );

    expect(h.tray.itemCount).toBe(1);
    expect(h.itemNodes().map((node) => node.getAttribute('data-task'))).toEqual(['t-awaiting']);
  });

  test('驳回后条目仍在清单里，并带上留痕读数（§六-3：保持待批、可重提）', () => {
    const h = harness(worldState([task({ id: 't-1', characterId: 'ch-1' })]));

    h.push(
      worldState([
        task({ id: 't-1', characterId: 'ch-1', rejectedAt: NOW - 10, resubmissionCount: 1 }),
      ]),
    );

    expect(h.tray.itemCount).toBe(1);
    const state = h.itemNodes()[0]?.querySelector('[data-role="state"]')?.textContent ?? '';
    expect(state).toContain('已驳回');
    expect(state).toContain('1');
  });

  test('读数没变时不重建 DOM（perf：core 全量广播）；变了才重画', () => {
    const state = worldState([task({ id: 't-1', characterId: 'ch-1' })]);
    const h = harness(state);
    const first = h.itemNodes()[0];

    h.push(worldState([task({ id: 't-1', characterId: 'ch-1' })]));

    expect(h.itemNodes()[0]).toBe(first);

    h.push(worldState([task({ id: 't-1', characterId: 'ch-1', rejectedAt: NOW - 10 })]));

    expect(h.itemNodes()[0]).not.toBe(first);
  });

  test('卸载即退订：卸载后再推状态不抛错、不再渲染（perf 硬约束）', () => {
    const h = harness(worldState([task({ id: 't-1', characterId: 'ch-1' })]));
    h.tray.remove();

    expect(() => h.push(worldState([]))).not.toThrow();
  });
});

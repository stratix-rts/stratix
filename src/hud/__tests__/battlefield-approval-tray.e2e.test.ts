/**
 * @jest-environment jsdom
 */

/**
 * 端到端：**战场审批门清单** ⇒ 真 core ⇒ 真命令（@since task_1797266284879_85 · mission_150R2）。
 *
 * 覆盖派单要求 ①②③ 的**全链**那一段（组件层已在
 * src/hud/__tests__/battlefield-approval-tray.test.ts 验过）：
 *   ① 入口对 awaiting_approval 任务可见，按钮可触发对应命令下发（真 dispatch 通道）；
 *   ② 批准命令下发后 ⇒ 任务**真回 running**（core 状态机裁决，不是 mock）；
 *   ③ 驳回 ⇒ core 发 **task.rejected** 事件（真事件面，不是 mock）⇒ 任务保持待批、不产生 failed。
 *
 * ============ R2 差异说明（前轮越界文件如何处置）============
 *   前轮（task_1797266284879_67 · mission_74）这支用例落在 **src/app/__tests__/**，
 *   越出了本单的写范围（allowed 只有 src/hud 与 reports/weak-model）⇒ 整单被 G1 拒收。
 *   本轮把同一支用例**搬进 src/hud/__tests__/**（文件名保留 battlefield-approval-tray.e2e.test.ts），
 *   并**改写掉对 app 层的唯一依赖**：
 *     · 前轮第 ③ 条断言的是「task.rejected 事件进 task_timeline」，
 *       用的是 **app 层 task-service 的 persistTimeline 口**（src/app/services/task-service.ts）——
 *       那是 app 层的落盘基建，**hud 域搬不动也不该搬**（搬进来就等于把 app 层复制一份，改动越界）。
 *     · 故此改钉在**同一条事实的上游**：core 发出的 `task.rejected` **WorldEvent**
 *       （src/core/task/manager.ts 的 transition() ⇒ emitWorldEvent）。
 *       app 层 task-service 正是**听这条事件**才写 timeline 条目（事件 ⇒ 条目 是同一条链的上游与下游）。
 *       ⇒ 事件面在 hud 域可自洽验证（真 core 状态机 ⇒ 真事件），落盘那一段仍由 app 层自己的用例覆盖。
 *   其余（真 core runtime、真 dispatch 通道、真状态机推进）逐字沿用前轮口径，未削弱任何断言。
 *
 * 为什么驳回后任务还挂在那儿（§六-3）：驳回**保持** awaiting_approval 并写 rejectedAt ——
 *   门还开着，人还得裁决；**不走** task.failed（不是失败，不进终态）。
 *
 * why 这里不装 task-service 的「批准接手」段（approve 后由 service 续跑）：那一段本单不动，
 *   续跑需要真实的 transport 与续段凭据（缺了会走「恢复后没有可用 session」那族失败）——
 *   本单只验**命令下发 ⇒ 相位裁决 ⇒ 事件发出**这三段，各自有既有覆盖兜底。
 */

import { emitCommand, onState, onWorldEvent, resetBus } from '../../core/bus';
import { createCharacterManager } from '../../core/character';
import { createCoreRuntime } from '../../core/runtime';
import { createStore, type CoreStore } from '../../core/store';
import { createTaskManager, type TaskManager } from '../../core/task';
import type { CharacterTask, CharacterView, WorldEvent, WorldState } from '../../core/types';
import {
  mountBattlefieldApprovalTray,
  type StratBattlefieldApprovalTrayElement,
} from '../components/battlefield-approval-tray/battlefield-approval-tray';

let cleanups: Array<() => void> = [];

beforeEach(() => {
  resetBus();
  cleanups = [];
});

afterEach(() => {
  for (const cleanup of cleanups.reverse()) cleanup();
  document.body.innerHTML = '';
  resetBus();
});

interface Harness {
  readonly store: CoreStore;
  readonly tasks: TaskManager;
  readonly character: CharacterView;
  readonly tray: StratBattlefieldApprovalTrayElement;
  /** 真 core 世界事件（task.approved / task.rejected / task.failed …）。 */
  readonly events: WorldEvent[];
}

function harness(): Harness {
  const store = createStore();
  const characters = createCharacterManager({ store });
  const tasks = createTaskManager({ store });
  const created = characters.createCharacter({ name: '砚青', agentKind: 'claude-code', skinId: 'skin-default' });
  if (!created.ok) throw new Error('建档失败');
  const runtime = createCoreRuntime({ store, task: tasks });
  cleanups.push(runtime.start());

  const events: WorldEvent[] = [];
  cleanups.push(onWorldEvent((event) => events.push(event)));

  const { element: tray, unmount } = mountBattlefieldApprovalTray(
    {
      dispatch: emitCommand,
      // 与 hud/bridge/bus-adapter 的 subscribe 同口径：订阅即刻回一份当前世界态。
      subscribe: (handler) => {
        const off = onState(handler);
        handler(store.getState() as WorldState);
        return off;
      },
    },
    document.body,
  );
  cleanups.push(unmount);
  return { store, tasks, character: created.character, tray, events };
}

/** 一条卡在审批门上的任务（真状态机推进：派单 → 开工 → 挂起）。 */
function awaitingTask(h: Harness): CharacterTask {
  const task = h.tasks.assignTask({ characterId: h.character.id, prompt: '实现战场审批入口' });
  if (!task || !h.tasks.startTask(task.id)) throw new Error('任务未能开工');
  const awaiting = h.tasks.requestApproval(task.id, '一、读源码\n二、最小改动\n三、真实验证');
  if (!awaiting) throw new Error('任务未能进入待审批');
  return awaiting;
}

function click(tray: StratBattlefieldApprovalTrayElement, taskId: string, action: string): void {
  const button = tray.shadowRoot?.querySelector<HTMLButtonElement>(
    `[data-action="${action}"][data-task="${taskId}"]`,
  );
  if (!button) throw new Error(`找不到按钮：${taskId}/${action}`);
  button.click();
}

describe('战场审批门清单 · 端到端（真 core）', () => {
  test('① 入口可见 + 按钮可触发命令下发（真 dispatch 通道）', () => {
    const h = harness();
    const task = awaitingTask(h);

    expect(h.tray.visible).toBe(true);
    expect(h.tray.itemCount).toBe(1);
    expect(
      h.tray.shadowRoot?.querySelector('[data-role="title"]')?.textContent,
    ).toContain('实现战场审批入口');
    expect(
      h.tray.shadowRoot?.querySelector(`[data-action="approve"][data-task="${task.id}"]`),
    ).not.toBeNull();
    expect(
      h.tray.shadowRoot?.querySelector(`[data-action="reject"][data-task="${task.id}"]`),
    ).not.toBeNull();
  });

  test('② 点「批准」⇒ 任务真回 running（core 状态机裁决）', () => {
    const h = harness();
    const task = awaitingTask(h);

    click(h.tray, task.id, 'approve');

    expect(h.store.getState().tasks?.find((item) => item.id === task.id)?.status).toBe('running');
    // 批准事件真发出来了（真事件面，不是 mock）。
    expect(
      h.events.some((event) => event.type === 'task.approved' && event.task.id === task.id),
    ).toBe(true);
    // 批准后门开了 ⇒ 条目从清单里消失（core 广播了新世界态）。
    expect(h.tray.itemCount).toBe(0);
    expect(h.tray.visible).toBe(false);
  });

  test('③ 点「驳回」⇒ core 发 task.rejected 事件，任务保持待批、不产生 failed', () => {
    const h = harness();
    const task = awaitingTask(h);

    click(h.tray, task.id, 'reject');

    // 驳回保持待批（§六-3）+ 写 rejectedAt（不是失败、不进终态）。
    expect(h.store.getState().tasks?.find((item) => item.id === task.id)).toMatchObject({
      status: 'awaiting_approval',
      rejectedAt: expect.any(Number),
    });
    // 真事件面：core 发出了 task.rejected（app 层 task-service 听的就是这条事件来写 timeline）。
    expect(
      h.events.some((event) => event.type === 'task.rejected' && event.task.id === task.id),
    ).toBe(true);
    // 驳回不是失败：不该有 failed 那条。
    expect(h.events.map((event) => event.type)).not.toContain('task.failed');
    // 门还开着 ⇒ 条目仍在清单里。
    expect(h.tray.itemCount).toBe(1);
  });
});

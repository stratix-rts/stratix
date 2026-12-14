/**
 * @jest-environment jsdom
 */

/**
 * 单测（jsdom）：集火确认卡上的**角色自身冷却**闸门（§九-⑤）。
 *
 * 覆盖派单要求的 ①②③（卡面层）：
 *   ① 冷却期外放行 —— 按钮可点，提交后真的下发 task.steer + additionalAttempts:1；
 *   ② 同角色冷却期内拒绝 —— 按钮禁用 + 理由上卡可见，**不发命令**（连强制派发事件也发不出去）；
 *   ③ 不同角色互不影响 —— A 冷却中，B 的卡照常可提交。
 *
 * why 单测只到「卡面」这一层：core 端相位裁决（仅 failed 可追加）与端口语义本单不动，
 *   已在 src/app/__tests__/battlefield-play-layer.e2e.test.ts 有端到端覆盖。
 */

import type { CharacterTask, HudCommand, WorldState } from '../../core/types';
import {
  mountBattlefieldTaskDialog,
  type StratBattlefieldTaskDialogElement,
} from '../components/battlefield-task-dialog/battlefield-task-dialog';
import { FOCUS_FIRE_COOLDOWN_MS, FocusFireCooldownRegistry } from '../panels/focus-fire-cooldown';

const NOW = 1_700_000_000_000;

function task(partial: Partial<CharacterTask> & { id: string; characterId: string }): CharacterTask {
  return {
    prompt: '修复失败任务',
    status: 'failed',
    createdAt: NOW - 1000,
    startedAt: NOW - 900,
    endedAt: NOW - 100,
    output: '真实验证失败',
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
  readonly dialog: StratBattlefieldTaskDialogElement;
  readonly dispatched: HudCommand[];
  readonly registry: FocusFireCooldownRegistry;
  readonly push: (state: WorldState) => void;
  readonly retryButton: () => HTMLButtonElement;
  readonly errorText: () => string;
  readonly unmount: () => void;
}

function harness(clock: { now: number }): Harness {
  const registry = new FocusFireCooldownRegistry(() => clock.now);
  const dispatched: HudCommand[] = [];
  let handler: ((state: WorldState) => void) | null = null;
  const { element, unmount } = mountBattlefieldTaskDialog(
    {
      dispatch: (command) => { dispatched.push(command); },
      subscribe: (h) => {
        handler = h;
        return () => { handler = null; };
      },
      cooldown: registry,
    },
    document.body,
  );
  return {
    dialog: element,
    dispatched,
    registry,
    push: (state) => { handler?.(state); },
    retryButton: () => {
      const button = element.shadowRoot?.querySelector<HTMLButtonElement>('[data-action="retry"]');
      if (!button) throw new Error('找不到重试按钮');
      return button;
    },
    errorText: () => element.shadowRoot?.querySelector('[data-role="error"]')?.textContent ?? '',
    unmount,
  };
}

describe('集火确认卡 · 角色自身冷却', () => {
  let clock: { now: number };
  let h: Harness;

  beforeEach(() => {
    clock = { now: NOW };
    h = harness(clock);
  });

  afterEach(() => {
    h.unmount();
    document.body.innerHTML = '';
  });

  test('① 冷却期外：按钮可点 → 提交真的下发 task.steer + additionalAttempts:1', () => {
    const t = task({ id: 't-1', characterId: 'c-1' });
    h.push(worldState([t]));
    h.dialog.openRetry(t);

    expect(h.retryButton().disabled).toBe(false);
    h.retryButton().click();

    expect(h.dispatched).toHaveLength(1);
    expect(h.dispatched[0]).toEqual({
      type: 'task.steer',
      taskId: 't-1',
      instruction: '战场集火：追加一轮尝试',
      by: 'battlefield-user',
      additionalAttempts: 1,
    });
  });

  test('① 提交即消耗该角色冷却（§九-⑤：加一轮 = 消耗角色自身冷却）', () => {
    const t = task({ id: 't-1', characterId: 'c-1' });
    h.push(worldState([t]));
    h.dialog.openRetry(t);
    h.retryButton().click();

    expect(h.registry.status('c-1').cooling).toBe(true);
    expect(h.registry.status('c-1').remainingMs).toBe(FOCUS_FIRE_COOLDOWN_MS);
  });

  test('② 同角色冷却期内：卡拒（按钮禁用 + 理由可见），不发出任何命令', () => {
    const t = task({ id: 't-1', characterId: 'c-1' });
    h.push(worldState([t]));
    h.registry.start('c-1'); // 上一轮集火刚提交过
    h.dialog.openRetry(t);

    expect(h.retryButton().disabled).toBe(true);
    expect(h.retryButton().textContent).toContain('冷却中');
    expect(h.errorText()).toContain('冷却');
    h.retryButton().click();
    expect(h.dispatched).toHaveLength(0);
  });

  test('② 连强制派发 click 事件也发不出去（闸门在命令构造之前，不靠按钮禁用兜底）', () => {
    const t = task({ id: 't-1', characterId: 'c-1' });
    h.push(worldState([t]));
    h.registry.start('c-1');
    h.dialog.openRetry(t);

    h.retryButton().dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true }));
    expect(h.dispatched).toHaveLength(0);
    expect(h.errorText()).toContain('冷却');
  });

  test('③ 不同角色互不影响：A 冷却中，B 的卡照常可提交', () => {
    const t1 = task({ id: 't-1', characterId: 'c-1' });
    const t2 = task({ id: 't-2', characterId: 'c-2' });
    h.push(worldState([t1, t2]));

    h.registry.start('c-1');
    h.dialog.openRetry(t1);
    expect(h.retryButton().disabled).toBe(true);

    h.dialog.openRetry(t2);
    expect(h.retryButton().disabled).toBe(false);
    h.retryButton().click();
    expect(h.dispatched).toHaveLength(1);
    expect(h.dispatched[0]).toMatchObject({ type: 'task.steer', taskId: 't-2' });
    expect(h.registry.status('c-2').cooling).toBe(true);
  });

  test('冷却到期后重新放行（过期即失效）', () => {
    const t = task({ id: 't-1', characterId: 'c-1' });
    h.push(worldState([t]));
    h.registry.start('c-1');
    clock.now = NOW + FOCUS_FIRE_COOLDOWN_MS;

    h.dialog.openRetry(t);
    expect(h.retryButton().disabled).toBe(false);
    h.retryButton().click();
    expect(h.dispatched).toHaveLength(1);
  });
});

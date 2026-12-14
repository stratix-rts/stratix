/**
 * 单测：集火「加一轮」的**角色自身冷却**闸门（hud/panels/focus-fire-cooldown.ts，纯逻辑，node 环境）。
 *
 * 覆盖（按派单要求）：
 *   ① 冷却期外放行（命令可下发，形状与既有 buildTaskRetryCommand 一致）；
 *   ② 同角色冷却期内拒绝，且**理由可观测**（不静默吞）；
 *   ③ 不同角色互不影响（一人一表，无全局资源、无次数上限）；
 *   ④ 冷却到期后放行（过期即失效，不需要后台清理任务）。
 *
 * 口径依据：owner 2026-12-14 §九-⑤「集火加一轮 = 消耗角色自身冷却（无全局数值）」。
 */

/**
 * @jest-environment node
 */

import type { CharacterTask, WorldState } from '../../core/types';
import {
  createFocusFireCooldownState,
  evaluateFocusFireCommand,
  FOCUS_FIRE_COOLDOWN_MS,
  FocusFireCooldownRegistry,
  readFocusFireCooldown,
  resolveTaskCharacterId,
  startFocusFireCooldown,
} from '../panels/focus-fire-cooldown';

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

function state(tasks: CharacterTask[]): WorldState {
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

describe('集火角色自身冷却（§九-⑤）', () => {
  test('① 冷却期外放行：命令形状与既有 buildTaskRetryCommand 一致（task.steer + additionalAttempts:1）', () => {
    const outcome = evaluateFocusFireCommand({
      taskId: 't-1',
      worldState: state([task({ id: 't-1', characterId: 'c-1' })]),
      now: NOW,
      cooldownState: createFocusFireCooldownState(),
    });
    expect(outcome.allowed).toBe(true);
    if (!outcome.allowed) throw new Error('不该被拒');
    expect(outcome.command).toEqual({
      type: 'task.steer',
      taskId: 't-1',
      instruction: '战场集火：追加一轮尝试',
      by: 'battlefield-user',
      additionalAttempts: 1,
    });
    expect(outcome.characterId).toBe('c-1');
  });

  test('② 同角色冷却期内拒绝：理由可观测（带剩余秒数），命令不产出', () => {
    const cooldownState = startFocusFireCooldown(createFocusFireCooldownState(), 'c-1', NOW);
    const outcome = evaluateFocusFireCommand({
      taskId: 't-1',
      worldState: state([task({ id: 't-1', characterId: 'c-1' })]),
      now: NOW + 1000,
      cooldownState,
    });
    expect(outcome.allowed).toBe(false);
    if (outcome.allowed) throw new Error('冷却期内不该放行');
    expect(outcome.code).toBe('cooldown_active');
    expect(outcome.reason).toContain('冷却');
    expect(outcome.reason).toContain('59'); // 剩余秒数（60_000ms − 1_000ms ⇒ 59s）
    expect(outcome.remainingMs).toBe(FOCUS_FIRE_COOLDOWN_MS - 1000);
    expect(outcome.characterId).toBe('c-1');
  });

  test('③ 不同角色互不影响：A 冷却中，B 照常放行（一人一表，无全局资源）', () => {
    const cooldownState = startFocusFireCooldown(createFocusFireCooldownState(), 'c-1', NOW);
    const outcome = evaluateFocusFireCommand({
      taskId: 't-2',
      worldState: state([
        task({ id: 't-1', characterId: 'c-1' }),
        task({ id: 't-2', characterId: 'c-2' }),
      ]),
      now: NOW + 1000,
      cooldownState,
    });
    expect(outcome.allowed).toBe(true);
    if (!outcome.allowed) throw new Error('别的角色不该被牵连');
    expect(outcome.characterId).toBe('c-2');
    // 冷却表里只有 c-1 一条 —— 没有全局计数器、没有配额池。
    expect(Object.keys(cooldownState.untilByCharacterId)).toEqual(['c-1']);
  });

  test('④ 冷却到期后放行（过期即失效，不需要后台清理任务）', () => {
    const cooldownState = startFocusFireCooldown(createFocusFireCooldownState(), 'c-1', NOW);
    const outcome = evaluateFocusFireCommand({
      taskId: 't-1',
      worldState: state([task({ id: 't-1', characterId: 'c-1' })]),
      now: NOW + FOCUS_FIRE_COOLDOWN_MS,
      cooldownState,
    });
    expect(outcome.allowed).toBe(true);
  });

  test('任务→角色只从 WorldState 读（task.characterId），UI 不猜', () => {
    const worldState = state([task({ id: 't-1', characterId: 'c-9' })]);
    expect(resolveTaskCharacterId(worldState, 't-1')).toBe('c-9');
    // 真相不在手上 ⇒ 如实 null（不按单位名/选中集猜）。
    expect(resolveTaskCharacterId(worldState, 't-unknown')).toBeNull();
    expect(resolveTaskCharacterId(null, 't-1')).toBeNull();
  });

  test('兜底只认 core 事件自带的任务：WorldState 缺任务时用事件里的 characterId', () => {
    const outcome = evaluateFocusFireCommand({
      taskId: 't-1',
      worldState: state([]),
      fallbackTask: task({ id: 't-1', characterId: 'c-7' }),
      now: NOW,
      cooldownState: createFocusFireCooldownState(),
    });
    expect(outcome.allowed).toBe(true);
    if (!outcome.allowed) throw new Error('不该被拒');
    expect(outcome.characterId).toBe('c-7');
  });

  test('角色归属解析不出来时放行（fail-open：读不到真相 ≠ 冷却生效），但归属为 null 可观测', () => {
    const outcome = evaluateFocusFireCommand({
      taskId: 't-1',
      worldState: state([]),
      now: NOW,
      cooldownState: createFocusFireCooldownState(),
    });
    expect(outcome.allowed).toBe(true);
    if (!outcome.allowed) throw new Error('不该被拒');
    expect(outcome.characterId).toBeNull();
  });

  test('空 taskId 拒绝且有理由（不静默吞）', () => {
    const outcome = evaluateFocusFireCommand({
      taskId: null,
      worldState: state([]),
      now: NOW,
      cooldownState: createFocusFireCooldownState(),
    });
    expect(outcome.allowed).toBe(false);
    if (outcome.allowed) throw new Error('不该放行');
    expect(outcome.code).toBe('no_task');
    expect(outcome.reason.length).toBeGreaterThan(0);
  });

  test('登记表：按角色各自计（c-1 冷却中不影响 c-2），冷却时长走单条常量', () => {
    let clock = NOW;
    const registry = new FocusFireCooldownRegistry(() => clock);
    registry.start('c-1');
    expect(registry.status('c-1').cooling).toBe(true);
    expect(registry.status('c-1').remainingMs).toBe(FOCUS_FIRE_COOLDOWN_MS);
    expect(registry.status('c-2').cooling).toBe(false);
    // 冷却到期 ⇒ 自动失效（读时判过期，不需要清理任务）。
    clock = NOW + FOCUS_FIRE_COOLDOWN_MS;
    expect(registry.status('c-1').cooling).toBe(false);
  });

  test('读状态：过期条目读时不报冷却，且状态表可裁剪', () => {
    const state0 = startFocusFireCooldown(createFocusFireCooldownState(), 'c-1', NOW);
    expect(readFocusFireCooldown(state0, 'c-1', NOW + 1).cooling).toBe(true);
    expect(readFocusFireCooldown(state0, 'c-1', NOW + FOCUS_FIRE_COOLDOWN_MS).cooling).toBe(false);
    expect(readFocusFireCooldown(state0, null, NOW).cooling).toBe(false);
  });

  test('冷却时长是单条常量（正整数毫秒），改一处即改全局', () => {
    expect(Number.isInteger(FOCUS_FIRE_COOLDOWN_MS)).toBe(true);
    expect(FOCUS_FIRE_COOLDOWN_MS).toBeGreaterThan(0);
  });
});

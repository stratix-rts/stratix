/**
 * 集成测试：一句话建队②（M2 · task_1797429771733_1）—— **真总线闭环**：
 *   HUD 建队派出的 `character.create` 命令 ⇒ 真 core runtime ⇒ 角色落名册 + 战场出现单位 ⇒ 能接单。
 *
 * why 要这一段：HUD 侧的断言只到「派出了什么命令」；队伍**真的在基地可见、真的能接单**
 *   是 core 的行为，但**接线**（HUD 的命令 ↔ core 的 character.create）必须有人证。
 *   本文件把两端接起来验：命令经 core/bus 真跑一遍，看 WorldState。
 *
 * 隔离：resetBus + 每例新建 store（与 core 侧用例同一口径，不打桩总线）。
 */

import { emitCommand, onState, resetBus } from '../../core/bus';
import { CHARACTER_UNIT_ID_PREFIX } from '../../core/character';
import { createCoreRuntime } from '../../core/runtime';
import { createStore } from '../../core/store';
import type { WorldState } from '../../core/types';

import { parseTeamRequest } from '../services/team-request-parser';
import { buildTeamPlan } from '../../hud/lib/team-builder';

function emptyState(): WorldState {
  return {
    units: [],
    missions: [],
    selection: { unitIds: [], previewUnitIds: [], revision: 0 },
    characters: [],
    notices: [],
    links: [],
    messages: [],
  };
}

function teamCommands(sentence: string, state: WorldState | null) {
  const parsed = parseTeamRequest(sentence);
  if (!parsed.ok) throw new Error(`解析应当成功：${sentence}（${parsed.code}）`);
  const plan = buildTeamPlan(parsed.request, state);
  return plan;
}

describe('一句话建队 · 真总线闭环', () => {
  afterEach(() => {
    resetBus();
  });

  test('建队 ⇒ 角色进名册 + 战场出现对应单位（基地可见）', () => {
    resetBus();
    const store = createStore(emptyState());
    const runtime = createCoreRuntime({ store });
    const seen: WorldState[] = [];
    const off = onState((state) => { seen.push(state); });
    const stop = runtime.start();

    const plan = teamCommands('帮我建一个三人开发队，负责前端', null);
    for (const command of plan.commands) emitCommand(command);
    stop();
    off();

    const state = store.getState();
    expect(state.characters).toHaveLength(3);
    // 战场单位：每个角色一个投影单位（core/character/unit-projection.ts）。
    const unitIds = state.units.map((unit) => unit.id);
    for (const character of state.characters) {
      expect(unitIds).toContain(`${CHARACTER_UNIT_ID_PREFIX}${character.id}`);
    }
    // 广播次数 = 命令条数（每条 character.create 各写一次 store）。
    //   why 不是 1：core 的「一次用户操作只打一次 state」说的是**一条命令**写一次；
    //   建队是多条命令 ⇒ 多次全量广播。次数**有界**（人数上限 8 ⇒ ≤8 次），
    //   且 WorldState 本身有界 ⇒ 不构成 perf 风险（详见报告的诚实清单）。
    expect(seen.length).toBe(3);
    // 每次广播里都已含新角色（最后一次广播即全量真相）。
    expect(seen[seen.length - 1]?.characters).toHaveLength(3);
  });

  test('建出来的角色能接单（task.assign 落到它自己的队列）', () => {
    resetBus();
    const store = createStore(emptyState());
    const runtime = createCoreRuntime({ store });
    const stop = runtime.start();

    const plan = teamCommands('帮我建一个两人队，负责前端和后端', null);
    for (const command of plan.commands) emitCommand(command);

    const character = store.getState().characters[0];
    expect(character).toBeTruthy();
    emitCommand({
      type: 'task.assign',
      characterId: character?.id ?? '',
      prompt: '把首页改版做完',
    });
    stop();

    const tasks = store.getState().tasks ?? [];
    expect(tasks.some((task) => task.characterId === character?.id)).toBe(true);
  });

  test('再建一次同名队 ⇒ HUD 侧按名册现状换名 ⇒ 名册里 6 个角色且不重名', () => {
    resetBus();
    const store = createStore(emptyState());
    const runtime = createCoreRuntime({ store });
    const stop = runtime.start();

    const first = teamCommands('帮我建一个三人开发队，负责前端', store.getState());
    for (const command of first.commands) emitCommand(command);
    // 第二次建队：HUD 读**当前名册**（真实状态）⇒ 名字换掉 ⇒ 不撞 core 的重名守门。
    const second = teamCommands('帮我建一个三人开发队，负责前端', store.getState());
    for (const command of second.commands) emitCommand(command);
    stop();

    const names = store.getState().characters.map((character) => character.name);
    expect(new Set(names).size).toBe(names.length);
    expect(names).toHaveLength(6);
  });
});

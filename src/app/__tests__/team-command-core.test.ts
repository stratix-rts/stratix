/**
 * 集成测试：一句话建队的**真总线闭环**（M2 · G4 三入口收敛 · task_1797523673479_7）。
 *
 *   预览链（队形 / 护栏 / 派发命令的**事实源**）⇒ 显式确认 ⇒ 真 core runtime
 *   ⇒ 角色落名册 + 战场出现单位 ⇒ 能接单。
 *
 * why 换掉了旧版：旧版验的是「HUD 自己解析人数/职责 → 自己造 character.create」那条
 *   **手写**路径 —— G4 收敛后那条路径已删（命令面板不再造命令，队形只有后端那一份）。
 *   现在验的是同一件事（队伍在基地可见、真的能接单），但队形与拟名由**那一份**事实源算。
 *
 * 隔离：resetBus + 每例新建 store（与 core 侧用例同一口径，不打桩总线）。
 */

import { emitCommand, onState, resetBus } from '../../core/bus';
import { CHARACTER_UNIT_ID_PREFIX } from '../../core/character';
import { createCoreRuntime } from '../../core/runtime';
import { createStore } from '../../core/store';
import type { WorldState } from '../../core/types';

import {
  createTeamPreviewService,
  type TeamPreviewContext,
  type TeamPreviewServiceOptions,
} from '../services/team-preview-service';

const INSTANCE = 'wsp_sandbox';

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

interface Harness {
  readonly store: ReturnType<typeof createStore>;
  readonly stop: () => void;
  readonly off: () => void;
  readonly service: ReturnType<typeof createTeamPreviewService>;
}

/**
 * 起一台真 core runtime，并把预览服务的写面接到**真总线**上
 * （character.create / mission.create 都是既有 core 命令，不是新造的命令）。
 */
function bootHarness(): Harness {
  resetBus();
  const store = createStore(emptyState());
  const runtime = createCoreRuntime({ store });
  const off = onState(() => undefined);
  const stop = runtime.start();

  const options: TeamPreviewServiceOptions = {
    characters: {
      createCharacter: (input) => {
        emitCommand({
          type: 'character.create',
          name: input.name,
          agentKind: input.agentKind,
          skinId: input.skinId,
          persona: input.persona,
        });
        const created = store.getState().characters.find((character) => character.name === input.name);
        return created
          ? { ok: true as const, character: { id: created.id, name: created.name } }
          : { ok: false as const, code: 'create-rejected' };
      },
    },
    missions: {
      createMission: (input) => {
        emitCommand({
          type: 'mission.create',
          title: input.title,
          unitIds: [...input.unitIds],
          brief: input.brief,
          priority: input.priority,
        });
        const created = store.getState().missions.find((mission) => mission.title === input.title);
        return created ? { id: created.id } : null;
      },
      // G3 确认链补开工步（task_1797530690518_1）：接单开工走**真总线**既有 mission.confirm 命令
      //   （core runtime 转译 decideMission —— 正常 pending → confirmed → running；超预算停 confirmed）。
      decideMission: (missionId, decision) => {
        emitCommand({ type: 'mission.confirm', missionId, decision });
        const decided = store.getState().missions.find((mission) => mission.id === missionId);
        return decided ? { id: decided.id, phase: decided.phase } : null;
      },
    },
    getContext: (): TeamPreviewContext => ({
      characters: store.getState().characters,
      activeDriver: '老周',
    }),
  };

  // 名册里先有一个既有角色（老周）—— 预览侧要名册才给建队（并从名册查重拟名）。
  emitCommand({ type: 'character.create', name: '老周', agentKind: 'dsh', skinId: 'fx-01' });

  return { store, stop, off, service: createTeamPreviewService(options) };
}

describe('一句话建队 · 真总线闭环（预览 → 确认）', () => {
  afterEach(() => {
    resetBus();
  });

  test('预览零写；确认后角色进名册 + 战场出现对应单位（基地可见）', async () => {
    const h = bootHarness();
    const before = h.store.getState().characters.length;

    const preview = h.service.preview('按步骤来：先调研再实现', INSTANCE);
    // 预览零写。
    expect(h.store.getState().characters).toHaveLength(before);
    // 队形随模板变（顺序链 = 编排者 + 工人）。
    expect(preview.members.map((member) => member.role)).toEqual(['orchestrator', 'worker']);

    const result = await h.service.confirm(preview.previewId, {
      confirmed: true,
      instanceId: INSTANCE,
      driverId: preview.guardrails.confirmedBy,
      idempotencyKey: 'idem-1',
    });
    expect(result.status).toBe('succeeded');
    expect(result.characterIds).toHaveLength(2);

    const state = h.store.getState();
    expect(state.characters).toHaveLength(before + 2);
    // 战场单位：每个角色一个投影单位（core/character/unit-projection.ts）。
    const unitIds = state.units.map((unit) => unit.id);
    for (const character of state.characters) {
      expect(unitIds).toContain(`${CHARACTER_UNIT_ID_PREFIX}${character.id}`);
    }
    // 编组任务真立起来了（mission.create 走真总线）。
    expect(result.missionId).not.toBeNull();
    expect(state.missions.some((mission) => mission.id === result.missionId)).toBe(true);
    // G3：确认 = 接单并开工 —— 编组相位已到 running（回执如实带最终相位）。
    expect(result.missionPhase).toBe('running');
    expect(state.missions.find((mission) => mission.id === result.missionId)?.phase).toBe('running');

    h.stop();
    h.off();
  });

  test('建出来的角色能接单（task.assign 落到它自己的队列）', async () => {
    const h = bootHarness();
    const preview = h.service.preview('几件事一起干：三个页面同时开工', INSTANCE);
    const result = await h.service.confirm(preview.previewId, {
      confirmed: true,
      instanceId: INSTANCE,
      driverId: preview.guardrails.confirmedBy,
      idempotencyKey: 'idem-2',
    });
    expect(result.status).toBe('succeeded');

    const characterId = result.characterIds[0] as string;
    emitCommand({ type: 'task.assign', characterId, prompt: '把首页改版做完' });
    h.stop();
    h.off();

    const tasks = h.store.getState().tasks ?? [];
    expect(tasks.some((task) => task.characterId === characterId)).toBe(true);
  });

  test('再建一次同名队 ⇒ 预览侧按名册现状换名 ⇒ 名册里不重名', async () => {
    const h = bootHarness();
    const first = h.service.preview('几件事一起干：三个页面同时开工', INSTANCE);
    await h.service.confirm(first.previewId, {
      confirmed: true, instanceId: INSTANCE, driverId: first.guardrails.confirmedBy, idempotencyKey: 'idem-3',
    });
    const before = h.store.getState().characters.length;

    // 第二次建队：预览服务读**当前名册** ⇒ 拟名换掉 ⇒ 不撞 core 的重名守门。
    const second = h.service.preview('几件事一起干：三个页面同时开工', INSTANCE);
    const secondResult = await h.service.confirm(second.previewId, {
      confirmed: true, instanceId: INSTANCE, driverId: second.guardrails.confirmedBy, idempotencyKey: 'idem-4',
    });
    expect(secondResult.status).toBe('succeeded');
    h.stop();
    h.off();

    const names = h.store.getState().characters.map((character) => character.name);
    expect(new Set(names).size).toBe(names.length);
    expect(names).toHaveLength(before + second.members.length);
  });
});

/**
 * 文件职责：`stratix_mission_halt` 的单测 —— 通用叫停（mission_1796679285548_11）。
 * 输入：真实 core 运行时（createCoreRuntime + createStore）+ 真实总线（emitCommand）。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 不打桩 core —— 叫停是相位迁移，必须真的过一遍 core 状态机；
 *   2. 不动 `stratix_mission_cancel` 的语义 —— 本单只**新增**一件叫停工具，
 *      撤掉（从未开工的任务从名册消失）与窄口放弃的语义一个字不变（有用例钉住）。
 */

import { emitCommand } from '../../../core/bus';
import { createCoreRuntime } from '../../../core/runtime';
import { createStore, type CoreStore } from '../../../core/store';
import type { CharacterTask, MissionPhase, MissionView, WorldState } from '../../../core/types';
import { createCoreMcpHost } from '../context';
import { missionCancelTool, missionHaltTool } from '../tools/mission';
import type { McpHost, ToolSpec } from '../types';

function makeMission(patch: Partial<MissionView> = {}): MissionView {
  return {
    id: 'mission_1',
    title: '摸清北门部署',
    phase: 'running',
    unitIds: ['unit_kimi'],
    createdAt: 1000,
    ...patch,
  };
}

function makeStore(missions: MissionView[], tasks: CharacterTask[] = []): CoreStore {
  return createStore({
    characters: [
      { id: 'ch_kimi', name: 'Kimi', persona: '你是 Kimi', level: 7, experience: 120, agentKind: 'kimi' },
    ],
    detectedAgents: [],
    units: [
      {
        id: 'unit_kimi',
        name: 'Kimi',
        status: 'busy',
        missionId: 'mission_1',
        power: 0,
        characterId: 'ch_kimi',
        online: true,
      },
    ],
    missions,
    tasks,
  });
}

interface HaltData {
  mission_id: string;
  title: string;
  previous_phase: string;
  phase: string;
  halted: boolean;
  mounted_tasks: { total: number; active: Array<{ id: string; status: string }> };
  note: string;
  poll: { tool: string; args: Record<string, unknown> };
}

async function call(
  tool: ToolSpec,
  host: McpHost,
  args: Record<string, unknown>
): Promise<HaltData> {
  const result = (await tool.handler(args, host)) as {
    structuredContent: { ok: boolean; data: HaltData };
  };
  expect(result.structuredContent.ok).toBe(true);
  return result.structuredContent.data;
}

describe('stratix_mission_halt（mission_1796679285548_11）：通用叫停', () => {
  let store: CoreStore;
  let stopRuntime: () => void;

  beforeEach(() => {
    store = makeStore([makeMission()]);
    const runtime = createCoreRuntime({ store });
    stopRuntime = runtime.start();
  });

  afterEach(() => {
    stopRuntime();
  });

  const makeHost = (): McpHost => createCoreMcpHost({ store, dispatch: emitCommand });

  it('running → cancelled 留墓碑（任意非终态都叫得停；与界面「停止任务」同一个动作）', async () => {
    const host = makeHost();
    const data = await call(missionHaltTool, host, { mission_id: 'mission_1' });

    expect(data.halted).toBe(true);
    expect(data.previous_phase).toBe('running');
    expect(data.phase).toBe('cancelled');
    expect(data.poll).toEqual({ tool: 'stratix_mission_status', args: { mission_id: 'mission_1' } });

    // 墓碑还在名册里（叫停 ≠ 撤掉）。
    const mission = (store.getState().missions ?? []).find((item) => item.id === 'mission_1');
    expect(mission?.phase).toBe('cancelled');
  });

  it('draft / pending / confirmed / running / awaiting_review 都叫得停（非终态一律 → cancelled 留墓碑）', async () => {
    for (const phase of ['draft', 'pending', 'confirmed', 'running', 'awaiting_review'] as MissionPhase[]) {
      stopRuntime();
      store = makeStore([makeMission({ phase })]);
      const runtime = createCoreRuntime({ store });
      stopRuntime = runtime.start();
      const host = makeHost();

      const data = await call(missionHaltTool, host, { mission_id: 'mission_1' });
      expect(data.previous_phase).toBe(phase);
      expect(data.phase).toBe('cancelled');
    }
  });

  it('终态不改写历史：已 cancelled 的任务再叫停 → mission_terminal', async () => {
    stopRuntime();
    store = makeStore([makeMission({ phase: 'cancelled' })]);
    const runtime = createCoreRuntime({ store });
    stopRuntime = runtime.start();
    const host = makeHost();

    await expect(missionHaltTool.handler({ mission_id: 'mission_1' }, host)).rejects.toMatchObject({
      code: 'mission_terminal',
    });
  });

  it('重复叫停被状态机拒绝（第二次 → mission_terminal）', async () => {
    const host = makeHost();
    await call(missionHaltTool, host, { mission_id: 'mission_1' });

    await expect(missionHaltTool.handler({ mission_id: 'mission_1' }, host)).rejects.toMatchObject({
      code: 'mission_terminal',
    });
  });

  it('任务不存在 → mission_not_found', async () => {
    const host = makeHost();
    await expect(missionHaltTool.handler({ mission_id: 'mission_ghost' }, host)).rejects.toMatchObject({
      code: 'mission_not_found',
    });
  });

  it('叫停不停挂载任务：还在跑的挂载任务如实报出来（撤任务不等于撤活儿）', async () => {
    stopRuntime();
    store = makeStore(
      [makeMission()],
      [
        {
          id: 'task_1',
          characterId: 'ch_kimi',
          prompt: '摸底',
          status: 'running',
          createdAt: 1000,
          startedAt: 1000,
          endedAt: null,
          output: '',
          missionId: 'mission_1',
        },
      ]
    );
    const runtime = createCoreRuntime({ store });
    stopRuntime = runtime.start();
    const host = makeHost();

    const data = await call(missionHaltTool, host, { mission_id: 'mission_1' });
    expect(data.mounted_tasks.total).toBe(1);
    expect(data.mounted_tasks.active).toEqual([{ id: 'task_1', status: 'running' }]);
    expect(data.note).toContain('叫停不停挂载任务');

    // 挂载任务照跑（core 的 mission.cancel 只改编组任务相位）。
    expect((store.getState().tasks ?? []).find((item) => item.id === 'task_1')?.status).toBe('running');
  });

  it('旧工具语义一个字没动：stratix_mission_cancel 撤掉没开工的任务仍是从名册里消失', async () => {
    stopRuntime();
    store = makeStore([makeMission({ phase: 'draft' })]);
    const runtime = createCoreRuntime({ store });
    stopRuntime = runtime.start();
    const host = makeHost();

    const result = (await missionCancelTool.handler({ mission_id: 'mission_1' }, host)) as {
      structuredContent: { ok: boolean; data: { removed?: boolean; abandoned?: boolean } };
    };
    expect(result.structuredContent.data.removed).toBe(true);
    expect((store.getState().missions ?? []).some((item) => item.id === 'mission_1')).toBe(false);
  });

  it('本进程没有 core 运行时接管命令 → illegal_transition（不假装叫停成功）', async () => {
    stopRuntime();
    const host = createCoreMcpHost({ store, dispatch: emitCommand });

    await expect(missionHaltTool.handler({ mission_id: 'mission_1' }, host)).rejects.toMatchObject({
      code: 'illegal_transition',
    });
    expect((store.getState().missions ?? []).find((item) => item.id === 'mission_1')?.phase).toBe('running');
  });
});

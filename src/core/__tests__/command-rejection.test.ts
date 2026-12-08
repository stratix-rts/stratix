/**
 * 单测：core 命令拒绝上报端口（mission_1796653799589_22 K3）—— mission / task 两个管理器在每条拒绝路径上
 * 发出结构化事实（命令 / 码 / 目标 id / 活跃实例），成功路径不发，没注端口照常工作。零 IO：端口只是回调。
 */

import { createMissionManager } from '../mission';
import { createStore } from '../store';
import { createTaskManager } from '../task';
import type { CoreCommandRejection } from '../command-rejection';

function spy(): { readonly port: (rejection: CoreCommandRejection) => void; readonly calls: CoreCommandRejection[] } {
  const calls: CoreCommandRejection[] = [];
  return { calls, port: (rejection) => { calls.push(rejection); } };
}

const activeOf = (store: ReturnType<typeof createStore>): string | null => store.getState().activeInstanceId ?? null;

describe('core 命令拒绝上报端口（mission_1796653799589_22 K3）', () => {
  it('mission.*：每条拒绝路径都上报命令、码与目标 id；成功路径不上报', () => {
    const store = createStore({ units: [{ id: 'u1', name: 'Neo', status: 'idle', missionId: null, power: 3 }] });
    const { calls, port } = spy();
    const mission = createMissionManager({ store, onRejection: port });
    const instanceId = activeOf(store);

    mission.createMission({ title: '   ', unitIds: [] });
    mission.createMission({ title: '前置', unitIds: ['u1'] });
    mission.createMission({ title: '后继', unitIds: ['u1'], dependsOn: [store.getState().missions[0].id] });
    const pending = store.getState().missions[1];
    mission.decideMission(pending.id, 'accept');
    mission.decideMission('mission_nope', 'accept');
    mission.removeMission('mission_nope');
    mission.checkpointMission(pending.id, '  ');
    mission.checkpointMission('mission_nope', '一条检查点');
    mission.cancelMission('mission_nope');

    expect(calls).toEqual([
      { command: 'mission.create', code: 'empty-title', targetId: null, instanceId },
      { command: 'mission.confirm', code: 'dependencies-unmet', targetId: pending.id, instanceId },
      { command: 'mission.confirm', code: 'not-found', targetId: 'mission_nope', instanceId },
      { command: 'mission.remove', code: 'not-found', targetId: 'mission_nope', instanceId },
      { command: 'mission.checkpoint', code: 'empty-note', targetId: pending.id, instanceId },
      { command: 'mission.checkpoint', code: 'not-found', targetId: 'mission_nope', instanceId },
      { command: 'mission.cancel', code: 'not-found', targetId: 'mission_nope', instanceId },
    ]);

    calls.length = 0;
    const created = mission.createMission({ title: '修城墙', unitIds: [] });
    mission.checkpointMission(created!.id, '一条检查点');
    mission.checkpointMission(created!.id, '一条检查点');
    expect(calls).toEqual([]);
  });

  it('mission.remove / mission.complete：已开工或没开工的任务被拒时上报 illegal-transition', () => {
    const store = createStore({ units: [{ id: 'u1', name: 'Neo', status: 'idle', missionId: null, power: 3 }] });
    const { calls, port } = spy();
    const mission = createMissionManager({ store, onRejection: port });

    const running = mission.createMission({ title: '在办', unitIds: ['u1'] })!;
    mission.decideMission(running.id, 'accept');
    const pending = mission.createMission({ title: '待指派', unitIds: [] })!;
    calls.length = 0;

    expect(mission.removeMission(running.id)).toBeNull();
    expect(mission.completeMission(pending.id)).toBeNull();
    expect(calls.map((item) => [item.command, item.code, item.targetId])).toEqual([
      ['mission.remove', 'illegal-transition', running.id],
      ['mission.complete', 'illegal-transition', pending.id],
    ]);
    // 状态纹丝不动：拒绝只是上报，不改写。
    expect(store.getState().missions.find((item) => item.id === running.id)?.phase).toBe('running');
    expect(store.getState().missions.find((item) => item.id === pending.id)?.phase).toBe('draft');
  });

  it('task.*：派单守门、取消、审批 / 驳回被拒都上报；成功路径不上报', () => {
    const store = createStore();
    store.setState((state) => ({
      ...state,
      characters: [{ id: 'ch-1', name: '阿尔法', persona: '', level: 1, experience: 0, agentKind: 'claude-code' }],
    }));
    const { calls, port } = spy();
    const task = createTaskManager({ store, onRejection: port });

    task.assignTask({ characterId: 'ghost', prompt: '上任第一件事' });
    task.assignTask({ characterId: 'ch-1', prompt: '   ' });
    const queued = task.assignTask({ characterId: 'ch-1', prompt: '上任第一件事' })!;
    task.cancelTask('task_nope');
    task.approveTask('task_nope');
    task.approveTask(queued.id);
    task.rejectTask(queued.id);

    expect(calls.map((item) => [item.command, item.code, item.targetId])).toEqual([
      ['task.assign', 'not-found', 'ghost'],
      ['task.assign', 'empty-prompt', 'ch-1'],
      ['task.cancel', 'not-found', 'task_nope'],
      ['task.approve', 'not-found', 'task_nope'],
      ['task.approve', 'illegal-transition', queued.id],
      ['task.reject', 'illegal-transition', queued.id],
    ]);
    expect(calls.every((item) => item.instanceId === activeOf(store))).toBe(true);

    calls.length = 0;
    expect(task.cancelTask(queued.id).ok).toBe(true);
    expect(calls).toEqual([]);
  });

  it('task.assign：指令过长与队列已满也上报；上限拒绝不改状态', () => {
    const store = createStore();
    store.setState((state) => ({
      ...state,
      characters: [{ id: 'ch-1', name: '阿尔法', persona: '', level: 1, experience: 0, agentKind: 'claude-code' }],
    }));
    const { calls, port } = spy();
    const task = createTaskManager({ store, onRejection: port, maxTasks: 1 });

    expect(task.assignTask({ characterId: 'ch-1', prompt: '字'.repeat(20001) })).toBeNull();
    const only = task.assignTask({ characterId: 'ch-1', prompt: '唯一的在办' });
    expect(only).not.toBeNull();
    expect(task.assignTask({ characterId: 'ch-1', prompt: '第二条' })).toBeNull();

    expect(calls.map((item) => item.code)).toEqual(['prompt-too-long', 'limit-exceeded']);
    expect(store.getState().tasks).toHaveLength(1);
  });

  it('上报带上拒绝发生时的活跃实例；没注端口时照常工作', () => {
    const store = createStore();
    store.setState((state) => ({ ...state, activeInstanceId: 'proj-a' }));
    const { calls, port } = spy();
    createMissionManager({ store, onRejection: port }).cancelMission('mission_nope');
    expect(calls[0].instanceId).toBe('proj-a');

    const bare = createMissionManager({ store: createStore() });
    expect(bare.createMission({ title: ' ', unitIds: [] })).toBeNull();
    expect(bare.removeMission('mission_nope')).toBeNull();
  });
});

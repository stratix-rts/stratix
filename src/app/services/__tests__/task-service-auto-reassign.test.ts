/**
 * 单测：通道病自动改道「真换道」（@since task_1797474456779_50）。
 *
 * 背景：通道病（idle_timeout = 执行体判死零产出）结算后，编组任务落 `awaiting_review` 并记一次
 *   自动改道（automaticReassignCount +1，达限 3 转人工）—— 那是 task_1797464840163_27 的**记账**侧。
 *   本单补的是**系统侧真换道**：派单 / 取活入口扫到「待复核且等改道」的编组时，把活**改派**给
 *   编组名单里的下一个可用角色（跳过刚失败的那个通道），再经**既有 reopen 路径**把编组拉回 running。
 *
 * 覆盖：
 *   ① 取活触发：awaiting_review + 计数 1 + 无转人工章 ⇒ 派下一优先 unit 的新任务 + 编组回 running
 *      + 一条审计检查点（「通道病自动改道：自动重派第 n/3 次，unit X」）；
 *   ② 达限不派（计数到上限）；
 *   ③ 转人工章在位不派；
 *   ④ 下一 unit 离线 ⇒ 不派（保持待复核，不硬派）。
 *
 * 判据单源在引擎侧（@stratix-rts/task-engine 的 nextAutoReassignUnit）—— 本文件只验**接线**：
 *   入口确实触发、派单确实落到下一个角色、编组确实回 running、检查点措辞确实落盘。
 */

import { resetBus } from '../../../core/bus';
import { createStore } from '../../../core/store';
import { createTaskManager } from '../../../core/task';
import { createTaskService, type MissionReassignPort } from '../task-service';
import type { MissionPhase, MissionView } from '@stratix-rts/task-engine';

const MISSION_ID = 'mission_auto_reassign_1';

/** 编组名下那条因通道病落 failed 的任务（事实源：改道的内容与合同都以它为准）。 */
const CHANNEL_FAILURE_TASK = {
  id: 'task_channel_dead_1',
  characterId: 'ch-dead',
  prompt: '把这一单做完',
  status: 'failed' as const,
  createdAt: 10,
  startedAt: 11,
  endedAt: 20,
  output: '空闲超时：连续 180000ms 无输出',
  missionId: MISSION_ID,
};

/** 夹具：在册两个角色（刚失败的 ch-dead + 下一优先 ch-next），单位在线位可控。 */
function buildHarness(options: {
  readonly phase?: MissionPhase;
  readonly automaticReassignCount?: number;
  readonly manualReviewReason?: 'automatic-reassign-limit';
  readonly nextUnitOnline?: boolean;
}) {
  resetBus();
  const store = createStore();
  const mission: MissionView = {
    id: MISSION_ID,
    title: '通道病改道编组',
    phase: options.phase ?? 'awaiting_review',
    unitIds: ['unit_ch-dead', 'unit_ch-next'],
    createdAt: 1,
    automaticReassignCount: options.automaticReassignCount ?? 1,
    automaticReassignLimit: 3,
    ...(options.manualReviewReason !== undefined
      ? { manualReviewReason: options.manualReviewReason }
      : {}),
  };
  store.setState((state) => ({
    ...state,
    missions: [mission],
    tasks: [CHANNEL_FAILURE_TASK],
    characters: [
      {
        id: 'ch-dead',
        name: '病通道',
        persona: '刚判死的通道。',
        level: 1,
        experience: 0,
        agentKind: 'claude-code',
        skinId: null,
        externalSessionId: null,
      },
      {
        id: 'ch-next',
        name: '接班角色',
        persona: '接下一棒。',
        level: 1,
        experience: 0,
        agentKind: 'claude-code',
        skinId: null,
        externalSessionId: null,
      },
    ],
    detectedAgents: [
      { kind: 'claude-code', tier: 'T1', installed: true, status: 'installed', version: null, path: null },
    ],
    units: [
      {
        id: 'unit_ch-dead',
        name: '病通道',
        status: 'idle',
        missionId: null,
        power: 0,
        characterId: 'ch-dead',
        skinId: null,
        appearance: null,
        online: true,
      },
      {
        id: 'unit_ch-next',
        name: '接班角色',
        status: 'idle',
        missionId: null,
        power: 0,
        characterId: 'ch-next',
        skinId: null,
        appearance: null,
        online: options.nextUnitOnline ?? true,
      },
    ],
  }));
  const manager = createTaskManager({ store });
  const checkpoints: string[] = [];
  const reopenCalls: string[] = [];
  /** 编组域窄口（打桩）：回 running（不动改道计数 —— 与 core 的既有 reopen 同口径）+ 记检查点。 */
  const missionReassign: MissionReassignPort = {
    reopenMission: (missionId: string) => {
      reopenCalls.push(missionId);
      store.setState((state) => ({
        ...state,
        missions: (state.missions ?? []).map((item) => item.id === missionId
          ? { ...item, phase: 'running' as MissionPhase }
          : item),
      }));
      return store.getState().missions?.find((item) => item.id === missionId) ?? null;
    },
    checkpointMission: (missionId: string, note: string) => {
      checkpoints.push(note);
      const current = store.getState().missions?.find((item) => item.id === missionId) ?? null;
      return current;
    },
  };
  const service = createTaskService({
    getState: () => store.getState(),
    taskManager: manager,
    createTransport: () => { throw new Error('本单不跑执行环'); },
    logger: () => { /* 静默 */ },
    missionReassign,
  });
  return { store, manager, service, checkpoints, reopenCalls };
}

describe('task-service：通道病自动改道「真换道」（task_1797474456779_50）', () => {
  afterEach(() => {
    resetBus();
  });

  test('① 取活触发：派下一优先 unit 的新任务 + 编组回 running + 审计检查点', async () => {
    const { store, service, checkpoints, reopenCalls } = buildHarness({});
    // 取活（拉取式认领入口）：这一拍顺手把待复核的编组真换道。
    await service.claimPullTask({ workerId: 'worker-a' });

    const tasks = store.getState().tasks ?? [];
    // 新任务：派给**下一个可用角色**（不是刚失败的那个通道），挂在同一编组下，合同继承。
    const rerouted = tasks.find((task) => task.id !== CHANNEL_FAILURE_TASK.id);
    expect(rerouted).toBeDefined();
    expect(rerouted?.characterId).toBe('ch-next');
    expect(rerouted?.missionId).toBe(MISSION_ID);
    expect(rerouted?.prompt).toBe(CHANNEL_FAILURE_TASK.prompt);
    expect(rerouted?.status).toBe('queued');
    // 刚失败的那个角色**没有**被再派一次（同一通道再死一次没有意义）。
    expect(tasks.filter((task) => task.characterId === 'ch-dead')).toHaveLength(1);

    // 编组经既有 reopen 路径回 running（窄口被调一次）。
    expect(reopenCalls).toEqual([MISSION_ID]);
    expect(store.getState().missions?.[0]?.phase).toBe('running');

    // 审计检查点：措辞按单约（「通道病自动改道：自动重派第 n/3 次，unit X」），
    // 且避开 lineage.ts 的 BLOCKING_CHECKPOINT_RULES 红线。
    expect(checkpoints).toHaveLength(1);
    expect(checkpoints[0]).toContain('通道病自动改道：自动重派第 1/3 次，unit unit_ch-next');
    expect(checkpoints[0]).not.toContain('转人工评审');
    expect(checkpoints[0]).not.toContain('自动重派已达上限');
  });

  test('② 达限（计数到上限）不派：编组保持待复核，等人工', async () => {
    const { store, service, checkpoints, reopenCalls } = buildHarness({
      automaticReassignCount: 3,
    });
    await service.claimPullTask({ workerId: 'worker-a' });
    expect(store.getState().tasks ?? []).toHaveLength(1);
    expect(reopenCalls).toEqual([]);
    expect(checkpoints).toEqual([]);
    expect(store.getState().missions?.[0]?.phase).toBe('awaiting_review');
  });

  test('③ 转人工章在位不派：只等人，不许再自动派', async () => {
    const { store, service, checkpoints, reopenCalls } = buildHarness({
      automaticReassignCount: 1,
      manualReviewReason: 'automatic-reassign-limit',
    });
    await service.claimPullTask({ workerId: 'worker-a' });
    expect(store.getState().tasks ?? []).toHaveLength(1);
    expect(reopenCalls).toEqual([]);
    expect(checkpoints).toEqual([]);
  });

  test('④ 下一 unit 离线不派：保持待复核，不硬派', async () => {
    const { store, service, checkpoints, reopenCalls } = buildHarness({
      nextUnitOnline: false,
    });
    await service.claimPullTask({ workerId: 'worker-a' });
    expect(store.getState().tasks ?? []).toHaveLength(1);
    expect(reopenCalls).toEqual([]);
    expect(checkpoints).toEqual([]);
    expect(store.getState().missions?.[0]?.phase).toBe('awaiting_review');
  });
});

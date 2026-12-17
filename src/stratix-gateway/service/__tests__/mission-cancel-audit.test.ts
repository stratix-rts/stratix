/**
 * 文件职责：`settleMissionFromTaskReport` **failed 连坐**路径的取消审计链单测
 *   （task_1797480260230_14）—— 连坐取消前先在编组任务上留检查点。
 * 输入：真实 core store + core mission 写入面（不打桩 —— 连坐必须真过一遍 core 状态机）。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 不 mock mission 写入面；
 *   2. 不放宽既有口径 —— failed 连坐仍必须落 cancelled（审计链是**追加**留痕，不是改语义）。
 */

import { createMissionManager } from '../../../core/mission';
import { createStore, type CoreStore } from '../../../core/store';
import type { MissionView } from '../../../core/types';
import { settleMissionFromTaskReport } from '../mission-report';

const MISSION: MissionView = {
  id: 'mission_audit_1',
  title: '审计链钉子编组',
  phase: 'confirmed',
  unitIds: [],
  createdAt: 1,
};

function makeStore(missions: readonly MissionView[] = []): CoreStore {
  return createStore({ missions: [...missions] });
}

const checkpointNotes = (store: CoreStore): readonly string[] =>
  (store.getState().missions[0]?.checkpoints ?? []).map((item) => item.note);

describe('settleMissionFromTaskReport · failed 连坐的取消审计链（task_1797480260230_14）', () => {
  it('连坐取消前先留审计检查点（先记后取消：终态拒追加，次序不可颠倒）', () => {
    const store = makeStore([MISSION]);
    const mission = createMissionManager({ store });

    const outcome = settleMissionFromTaskReport({ store, mission }, {
      taskId: 'task_fail_1',
      status: 'failed',
      missionId: MISSION.id,
      output: '执行超时：worker 超过 30 分钟没有产出',
    });

    // 连坐语义逐字不变：failed ⇒ cancelled。
    expect(outcome).toMatchObject({ kind: 'settled', missionId: MISSION.id, phase: 'cancelled' });

    // 审计链四要素：来源 / 原因 / 任务 / 操作者。
    const notes = checkpointNotes(store);
    expect(notes).toHaveLength(1);
    const note = notes[0] ?? '';
    expect(note).toContain('取消（cancelled）');
    expect(note).toContain('来源=task-failed');
    expect(note).toContain(`任务=task_fail_1`);
    expect(note).toContain('操作者=driver');
    // 原因点名触发任务与分类码（连坐是系统裁决，按「补默认来源标注」口径写明）。
    expect(note).toContain(`挂载任务 task_fail_1 failed 连坐中止`);
    expect(note).toContain('分类码=timeout');
  });

  it('例外档不进连坐也不写取消审计：workspace_unavailable 留原相位、检查点仍是补救文案', () => {
    // hold 只认 running 相位（holdMissionForInfrastructureFailure 的迁移边），夹具给 running。
    const store = makeStore([{ ...MISSION, phase: 'running' }]);
    const mission = createMissionManager({ store });

    const outcome = settleMissionFromTaskReport({ store, mission }, {
      taskId: 'task_ws_1',
      status: 'failed',
      missionId: MISSION.id,
      output: '隔离工作区创建失败：fatal: a branch named x already exists',
    });

    expect(outcome).toMatchObject({ kind: 'infrastructure_failure' });
    expect(store.getState().missions[0]?.phase).toBe('running');
    // 取消审计链不出现在例外档路径上（它的检查点写的是补救，不是取消）。
    const notes = checkpointNotes(store);
    expect(notes.some((note) => note.includes('取消（cancelled）'))).toBe(false);
  });

  it('通道病改道（idle_timeout）不写取消审计：走改道检查点，编组落 awaiting_review', () => {
    // 改道只认 running 相位（settleMissionForChannelFailure 的迁移边），夹具给 running。
    const store = makeStore([{ ...MISSION, phase: 'running' }]);
    const mission = createMissionManager({ store });

    const outcome = settleMissionFromTaskReport({ store, mission }, {
      taskId: 'task_idle_1',
      status: 'failed',
      missionId: MISSION.id,
      output: '空闲超时：执行体判死零产出',
    });

    expect(outcome).toMatchObject({ kind: 'settled', phase: 'awaiting_review' });
    expect(checkpointNotes(store).some((note) => note.includes('取消（cancelled）'))).toBe(false);
  });

  it('连坐检查点带时间戳（{at, note} 本体盖章）—— 守卫口径的时间戳落在本体上', () => {
    const store = makeStore([MISSION]);
    const mission = createMissionManager({ store });

    settleMissionFromTaskReport({ store, mission }, {
      taskId: 'task_fail_2',
      status: 'failed',
      missionId: MISSION.id,
      output: 'CLI 报错：something went wrong',
    });

    const checkpoint = (store.getState().missions[0]?.checkpoints ?? [])[0];
    expect(checkpoint?.at).toBeGreaterThan(0);
    expect(checkpoint?.note).toContain('来源=task-failed');
  });
});

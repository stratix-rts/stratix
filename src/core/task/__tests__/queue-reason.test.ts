/**
 * 排队原因判据（core/task/queue-reason.ts）的单测 —— task_1797177269497_6。
 *
 * 守的是四个原因各自的闸：
 *   ① 角色执行位被占（每角色并发 1）—— 说得出**占着谁**；
 *   ② 副本未进入 —— 说得出**缺哪本副本**；
 *   ③ 依赖未满足（拉取式的认领闸）—— 说得出**缺哪条依赖**；
 *   ④ 归因不出来且从未出队、滞留超阈值 —— unknown（没人会来出队它）。
 * 外加「刚排上、暂无可归因」= null 与已等待毫秒随时钟增长这两条口径。
 */

import type { MissionView } from '../../types';

import {
  QUEUE_REASON_UNKNOWN_THRESHOLD_MS,
  taskQueueReasonOf,
  type TaskQueueSubject,
} from '../queue-reason';

const NOW = 1_700_000_000_000;

function subject(patch: Partial<TaskQueueSubject> = {}): TaskQueueSubject {
  return {
    id: 'task_queued',
    characterId: 'ch_1',
    status: 'queued',
    createdAt: NOW - 1_000,
    startedAt: null,
    missionId: null,
    instanceId: 'wsp_sandbox',
    source: 'push',
    ...patch,
  };
}

function mission(patch: Partial<MissionView> & Pick<MissionView, 'id'>): MissionView {
  return {
    title: `编组任务 ${patch.id}`,
    phase: 'pending',
    unitIds: [],
    createdAt: NOW,
    ...patch,
  };
}

describe('排队原因判据（core/task/queue-reason.ts）', () => {
  it('① 角色执行位被占 ⇒ character_busy，且说得出占着谁', () => {
    const result = taskQueueReasonOf({
      subject: subject(),
      tasks: [
        subject(),
        subject({ id: 'task_occupying', characterId: 'ch_1', status: 'running', startedAt: NOW - 500 }),
      ],
      missions: [],
      activeInstanceId: 'wsp_sandbox',
      now: NOW,
    });

    expect(result.reason).toBe('character_busy');
    expect(result.blockingTaskId).toBe('task_occupying');
    expect(result.missingDependencyIds).toEqual([]);
    expect(result.missingInstanceId).toBeNull();
  });

  it('①-b 审批挂起（awaiting_approval）同样占着执行位', () => {
    const result = taskQueueReasonOf({
      subject: subject(),
      tasks: [
        subject(),
        subject({ id: 'task_awaiting', characterId: 'ch_1', status: 'awaiting_approval' }),
      ],
      missions: [],
      activeInstanceId: 'wsp_sandbox',
      now: NOW,
    });

    expect(result.reason).toBe('character_busy');
    expect(result.blockingTaskId).toBe('task_awaiting');
  });

  it('①-c 别的角色的在办任务不算占位（并发 1 是**每角色**的）', () => {
    const result = taskQueueReasonOf({
      subject: subject(),
      tasks: [
        subject(),
        subject({ id: 'task_other', characterId: 'ch_other', status: 'running' }),
      ],
      missions: [],
      activeInstanceId: 'wsp_sandbox',
      now: NOW,
    });

    expect(result.reason).toBeNull();
    expect(result.blockingTaskId).toBeNull();
  });

  it('①-d 出队守门给的执行位事实优先于世界态推导（进程内纪律表是权威）', () => {
    const result = taskQueueReasonOf({
      subject: subject(),
      tasks: [subject()],
      missions: [],
      activeInstanceId: 'wsp_sandbox',
      now: NOW,
      busyCharacters: new Set(['ch_1']),
    });

    expect(result.reason).toBe('character_busy');
    // 世界态里没有在办任务 ⇒ 说不出占着谁（不编一个 id）。
    expect(result.blockingTaskId).toBeNull();
  });

  it('② 副本未进入 ⇒ instance_not_ready，且说得出缺哪本副本', () => {
    const result = taskQueueReasonOf({
      subject: subject({ instanceId: 'wsp_other' }),
      tasks: [subject({ instanceId: 'wsp_other' })],
      missions: [],
      activeInstanceId: 'wsp_sandbox',
      now: NOW,
    });

    expect(result.reason).toBe('instance_not_ready');
    expect(result.missingInstanceId).toBe('wsp_other');
  });

  it('②-b 大厅态（活跃副本缺省）按 COALESCE 归一，不把默认沙盒误判成别的副本', () => {
    const result = taskQueueReasonOf({
      subject: subject({ instanceId: null }),
      tasks: [],
      missions: [],
      activeInstanceId: null,
      now: NOW,
    });

    expect(result.reason).toBeNull();
    expect(result.missingInstanceId).toBeNull();
  });

  it('③ 拉取式任务依赖没满足 ⇒ dependency_not_ready，且说得出缺哪条依赖', () => {
    const result = taskQueueReasonOf({
      subject: subject({ source: 'pull', missionId: 'mission_1' }),
      tasks: [subject({ source: 'pull', missionId: 'mission_1' })],
      missions: [
        mission({ id: 'mission_1', dependsOn: ['mission_0'] }),
        mission({ id: 'mission_0', phase: 'pending' }),
      ],
      activeInstanceId: 'wsp_sandbox',
      now: NOW,
    });

    expect(result.reason).toBe('dependency_not_ready');
    expect(result.missingDependencyIds).toEqual(['mission_0']);
  });

  it('③-b 依赖满足 ⇒ 不再报依赖（归因给别的档或 null）', () => {
    const result = taskQueueReasonOf({
      subject: subject({ source: 'pull', missionId: 'mission_1' }),
      tasks: [subject({ source: 'pull', missionId: 'mission_1' })],
      missions: [
        mission({ id: 'mission_1', dependsOn: ['mission_0'] }),
        mission({ id: 'mission_0', phase: 'done' }),
      ],
      activeInstanceId: 'wsp_sandbox',
      now: NOW,
    });

    expect(result.reason).toBeNull();
    expect(result.missingDependencyIds).toEqual([]);
  });

  it('③-c 编组任务不在名册里 = 没有依赖信息，不拦（与认领闸同一把尺子）', () => {
    const result = taskQueueReasonOf({
      subject: subject({ source: 'pull', missionId: 'mission_missing' }),
      tasks: [subject({ source: 'pull', missionId: 'mission_missing' })],
      missions: [],
      activeInstanceId: 'wsp_sandbox',
      now: NOW,
    });

    expect(result.reason).toBeNull();
  });

  it('③-d 派单式任务不吃依赖那一档（派单不判依赖 —— 判了是假话：它照样会跑）', () => {
    const result = taskQueueReasonOf({
      subject: subject({ source: 'push', missionId: 'mission_1' }),
      tasks: [subject({ source: 'push', missionId: 'mission_1' })],
      missions: [
        mission({ id: 'mission_1', dependsOn: ['mission_0'] }),
        mission({ id: 'mission_0', phase: 'pending' }),
      ],
      activeInstanceId: 'wsp_sandbox',
      now: NOW,
    });

    expect(result.reason).toBeNull();
    expect(result.missingDependencyIds).toEqual([]);
  });

  it('④ 归因不出来 + 从未出队 + 滞留超阈值 ⇒ unknown（没人会来出队它）', () => {
    const result = taskQueueReasonOf({
      subject: subject({ createdAt: NOW - QUEUE_REASON_UNKNOWN_THRESHOLD_MS - 1 }),
      tasks: [subject({ createdAt: NOW - QUEUE_REASON_UNKNOWN_THRESHOLD_MS - 1 })],
      missions: [],
      activeInstanceId: 'wsp_sandbox',
      now: NOW,
    });

    expect(result.reason).toBe('unknown');
    expect(result.queueWaitMs).toBeGreaterThan(QUEUE_REASON_UNKNOWN_THRESHOLD_MS);
  });

  it('④-b 刚排上（未到阈值）⇒ null（不是 unknown：unknown 是「滞留」）', () => {
    const result = taskQueueReasonOf({
      subject: subject(),
      tasks: [subject()],
      missions: [],
      activeInstanceId: 'wsp_sandbox',
      now: NOW,
    });

    expect(result.reason).toBeNull();
  });

  it('④-c 开过工又退回排队的（startedAt 有值）不到「从未出队」那档 ⇒ null', () => {
    const result = taskQueueReasonOf({
      subject: subject({
        createdAt: NOW - QUEUE_REASON_UNKNOWN_THRESHOLD_MS - 1,
        startedAt: NOW - QUEUE_REASON_UNKNOWN_THRESHOLD_MS,
      }),
      tasks: [],
      missions: [],
      activeInstanceId: 'wsp_sandbox',
      now: NOW,
    });

    expect(result.reason).toBeNull();
  });

  it('queueWaitMs 自入队时刻起算，随时钟增长', () => {
    const early = taskQueueReasonOf({
      subject: subject({ createdAt: NOW - 1_000 }),
      tasks: [],
      missions: [],
      activeInstanceId: 'wsp_sandbox',
      now: NOW,
    });
    const later = taskQueueReasonOf({
      subject: subject({ createdAt: NOW - 1_000 }),
      tasks: [],
      missions: [],
      activeInstanceId: 'wsp_sandbox',
      now: NOW + 5_000,
    });

    expect(early.queueWaitMs).toBe(1_000);
    expect(later.queueWaitMs).toBe(6_000);
  });

  it('入队时刻不可信（脏时间戳）⇒ queueWaitMs = 0，不编一个数出来', () => {
    const result = taskQueueReasonOf({
      subject: subject({ createdAt: -1 }),
      tasks: [],
      missions: [],
      activeInstanceId: 'wsp_sandbox',
      now: NOW,
    });

    expect(result.queueWaitMs).toBe(0);
  });
});

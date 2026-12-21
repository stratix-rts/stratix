/**
 * 文件职责：任务终态 → 编组任务回报落点里**通道病自动改道**那条分支的单测
 * （@since task_1797464840163_27：失败分类码 `idle_timeout` = 执行体判死零产出）。
 * 输入：真实 core store + core mission 写入面（不打桩 —— 记账必须真过一遍 core 状态机）。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 不 mock mission 写入面；
 *   2. 不断言「编组任务必须被取消」—— 通道病改道下**恰恰不能**整单取消（达限也是转人工，不是 cancelled）；
 *   3. 不动内容类失败码（timeout / 普通报错）的既有中止语义。
 *      ⚠️ 后续修订（@since task_1797879747092_6）：`rate_limited` **不再是「内容类」** ——
 *      它是**第四类运营死因**（上游限流）⇒ 归 `pending` 可重派，不连坐 `cancelled`；
 *      钉子在 `mission-report-delivery-failure.test.ts`（本文件仍只钉通道病那一档）。
 */

import { createMissionManager } from '../../../core/mission';
import { createStore, type CoreStore } from '../../../core/store';
import type { MissionView } from '../../../core/types';
import { settleMissionFromTaskReport } from '../mission-report';

const MISSION: MissionView = {
  id: 'mission_channel_1',
  title: '通道病改道',
  phase: 'running',
  unitIds: [],
  createdAt: 1,
};

function makeStore(missions: readonly MissionView[] = []): CoreStore {
  return createStore({ missions: [...missions] });
}

/** result.ts:202 的判据前缀（taskFailureCode startsWith，带全角冒号、串首）。 */
const IDLE_TIMEOUT_OUTPUT = '空闲超时：连续 30000ms 无输出';

describe('settleMissionFromTaskReport：通道病（idle_timeout）自动改道', () => {
  it('空闲超时失败 ⇒ 不 cancelled，编组落 awaiting_review 记一次自动改道', () => {
    const store = makeStore([MISSION]);
    const mission = createMissionManager({ store });

    const outcome = settleMissionFromTaskReport({ store, mission }, {
      taskId: 'task_channel_1',
      status: 'failed',
      missionId: 'mission_channel_1',
      output: IDLE_TIMEOUT_OUTPUT,
    });

    // 回报结果仍是五态里的 settled（不新增 outcome 种类，消费方 stratix-service 零改动）。
    expect(outcome).toMatchObject({ kind: 'settled', missionId: 'mission_channel_1', phase: 'awaiting_review' });
    const missionView = store.getState().missions[0];
    expect(missionView?.phase).toBe('awaiting_review');
    expect(missionView?.automaticReassignCount).toBe(1);
    expect(missionView?.automaticReassignLimit).toBe(3);
    expect(missionView?.manualReviewReason).toBeUndefined();
    // 留痕：检查点（core 写）+ Notice（core 发，mission-report 层不重复发）。
    expect(missionView?.checkpoints?.some((cp) => cp.note.includes('通道病自动改道（idle_timeout）'))).toBe(true);
    expect(store.getState().notices.some((notice) => notice.text.includes('通道病自动改道'))).toBe(true);
  });

  it('连死 3 次 ⇒ 达上限转人工（manualReviewReason），编组不是 cancelled', () => {
    const store = makeStore([MISSION]);
    const mission = createMissionManager({ store });

    for (let i = 1; i <= 3; i += 1) {
      const outcome = settleMissionFromTaskReport({ store, mission }, {
        taskId: `task_channel_died_${i}`,
        status: 'failed',
        missionId: 'mission_channel_1',
        output: IDLE_TIMEOUT_OUTPUT,
      });
      expect(outcome).toMatchObject({ kind: 'settled', phase: 'awaiting_review' });
    }

    const missionView = store.getState().missions[0];
    expect(missionView?.automaticReassignCount).toBe(3);
    expect(missionView?.manualReviewReason).toBe('automatic-reassign-limit');
    // 合同红线：达限是**转人工**，不是 cancelled。
    expect(missionView?.phase).not.toBe('cancelled');
  });

  it('已达限待人工再回报 idle_timeout ⇒ rejected（不可改道），编组不动', () => {
    const store = makeStore([{ ...MISSION, manualReviewReason: 'automatic-reassign-limit' }]);
    const mission = createMissionManager({ store });

    const outcome = settleMissionFromTaskReport({ store, mission }, {
      taskId: 'task_channel_late',
      status: 'failed',
      missionId: 'mission_channel_1',
      output: IDLE_TIMEOUT_OUTPUT,
    });

    expect(outcome).toMatchObject({ kind: 'rejected', missionId: 'mission_channel_1', status: 'failed' });
    // 编组相位原样不动（夹具是 running：已达限待人工的编组不会被改道账拉动），零检查点零 Notice。
    const missionView = store.getState().missions[0];
    expect(missionView?.phase).toBe('running');
    expect(missionView?.checkpoints ?? []).toHaveLength(0);
    expect(store.getState().notices ?? []).toEqual([]);
  });

  it('普通报错（无空闲超时前缀）⇒ 照旧中止（cancelled），既有口径不变', () => {
    const store = makeStore([MISSION]);
    const mission = createMissionManager({ store });

    const outcome = settleMissionFromTaskReport({ store, mission }, {
      taskId: 'task_channel_normal',
      status: 'failed',
      missionId: 'mission_channel_1',
      output: 'CLI 异常退出：API Error: 400',
    });

    expect(outcome).toMatchObject({ kind: 'settled', phase: 'cancelled' });
    expect(store.getState().missions[0]?.phase).toBe('cancelled');
  });

  it('基础设施相位失败（隔离工作区创建失败）⇒ 照旧 hold，既有口径不变', () => {
    const store = makeStore([MISSION]);
    const mission = createMissionManager({ store });

    const outcome = settleMissionFromTaskReport({ store, mission }, {
      taskId: 'task_channel_ws',
      status: 'failed',
      missionId: 'mission_channel_1',
      output: '隔离工作区创建失败：git worktree add -b 分支被占用',
    });

    expect(outcome).toMatchObject({ kind: 'infrastructure_failure', code: 'workspace_unavailable' });
    expect(store.getState().missions[0]?.phase).toBe('running');
  });
});

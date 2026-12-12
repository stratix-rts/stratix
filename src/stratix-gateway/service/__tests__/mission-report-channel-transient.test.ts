/**
 * 文件职责：任务终态 → 编组任务回报落点里**通道级瞬态**那条分支的单测。
 * 输入：真实 core store + core mission 写入面（不打桩 —— 收尾裁决必须真过一遍 core 状态机）。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 不 mock mission 写入面；
 *   2. 不断言「编组任务必须被取消」—— 通道级瞬态下**恰恰不能**取消。
 */

import { createMissionManager } from '../../../core/mission';
import { createStore, type CoreStore } from '../../../core/store';
import type { MissionView } from '../../../core/types';
import { settleMissionFromTaskReport } from '../mission-report';

const NOTICE_LINE =
  '[claude-code:unrecognized_model] {"model":"MiniMax-M3.1-Flash","query_source":"sdk"}';

const MISSION: MissionView = {
  id: 'mission_cc_1',
  title: 'CC 通道瞬态',
  phase: 'running',
  unitIds: [],
  createdAt: 1,
};

function makeStore(missions: readonly MissionView[] = []): CoreStore {
  return createStore({ missions: [...missions] });
}

describe('settleMissionFromTaskReport：通道级瞬态不中止编组任务', () => {
  it('失败原因里只剩框架提示 ⇒ 不 cancelled（留在原相位）+ 留痕（Notice）', () => {
    const store = makeStore([MISSION]);
    const mission = createMissionManager({ store });

    const outcome = settleMissionFromTaskReport({ store, mission }, {
      taskId: 'task_cc_1',
      status: 'failed',
      missionId: 'mission_cc_1',
      output: `CLI 异常退出：${NOTICE_LINE}`,
    });

    expect(outcome).toMatchObject({ kind: 'channel_transient', missionId: 'mission_cc_1', code: 'unrecognized_model' });
    // 编组任务**没有**被中止（还在 running，可重派）。
    expect(store.getState().missions[0]?.phase).toBe('running');
    // 留痕：Notice 进世界态（绝不静默）。
    const notices = store.getState().notices;
    expect(notices.some((notice) => notice.missionId === 'mission_cc_1')).toBe(true);
  });

  it('带别的证据的失败 ⇒ 照旧中止（cancelled），既有口径不变', () => {
    const store = makeStore([MISSION]);
    const mission = createMissionManager({ store });

    const outcome = settleMissionFromTaskReport({ store, mission }, {
      taskId: 'task_cc_2',
      status: 'failed',
      missionId: 'mission_cc_1',
      output: `CLI 异常退出：API Error: 400\n${NOTICE_LINE}`,
    });

    expect(outcome).toMatchObject({ kind: 'settled', phase: 'cancelled' });
    expect(store.getState().missions[0]?.phase).toBe('cancelled');
  });

  it('completed 回报不受影响（仍落 awaiting_review）', () => {
    const store = makeStore([MISSION]);
    const mission = createMissionManager({ store });

    const outcome = settleMissionFromTaskReport({ store, mission }, {
      taskId: 'task_cc_3',
      status: 'completed',
      missionId: 'mission_cc_1',
    });

    expect(outcome).toMatchObject({ kind: 'settled', phase: 'awaiting_review' });
  });
});

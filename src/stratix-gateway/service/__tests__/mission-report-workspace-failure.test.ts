/**
 * 文件职责：任务终态 → 编组任务回报落点里**基础设施相位失败**那条分支的单测
 *   （task_1797096446632_29）。
 * 输入：真实 core store + core mission 写入面（不打桩 —— 收尾裁决必须真过一遍 core 状态机）。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 不 mock mission 写入面；
 *   2. 不断言「编组任务必须被取消」—— 基础设施相位失败下**恰恰不能**取消；
 *   3. 不放宽既有口径 —— 普通 worker 失败仍必须照旧中止（防回归钉子）。
 */

import { createMissionManager } from '../../../core/mission';
import { createStore, type CoreStore } from '../../../core/store';
import type { MissionView } from '../../../core/types';
import {
  holdMissionForInfrastructureFailure,
  settleMissionFromTaskReport,
} from '../mission-report';

/** app 侧写进失败 output 的人话前缀（前缀即判据）。 */
const WORKSPACE_FAILURE_OUTPUT =
  "隔离工作区创建失败：fatal: a branch named 'stratix/task_1797084819244_12' already exists";

/** CLI 压根没起来（车道起不来）的人话前缀（前缀即判据）。 */
const SPAWN_FAILURE_OUTPUT =
  'CLI 拉起失败：native-preflight 拦下：better-sqlite3 ABI 失配';

const MISSION: MissionView = {
  id: 'mission_ws_1',
  title: '工作区被占的编组',
  phase: 'running',
  unitIds: [],
  createdAt: 1,
};

function makeStore(missions: readonly MissionView[] = []): CoreStore {
  return createStore({ missions: [...missions] });
}

describe('settleMissionFromTaskReport：可重派失败不中止编组任务', () => {
  it('零改动交付 ⇒ failed/zero_change + 编组保持 running + 补救检查点', () => {
    const store = makeStore([MISSION]);
    const mission = createMissionManager({ store });

    const outcome = settleMissionFromTaskReport({ store, mission }, {
      taskId: 'task_zero_change',
      status: 'failed',
      missionId: MISSION.id,
      output: '零改动交付：相对基线没有非空合并 diff；请重派补交交付物',
    });

    expect(outcome).toMatchObject({ kind: 'infrastructure_failure', code: 'zero_change' });
    expect(store.getState().missions[0]?.phase).toBe('running');
    const checkpoints = store.getState().missions[0]?.checkpoints ?? [];
    const note = checkpoints[checkpoints.length - 1]?.note ?? '';
    expect(note).toContain('零改动交付');
    expect(note).toContain('至少一个非空提交');
    expect(store.getState().notices.some((notice) => notice.text.includes('零改动交付'))).toBe(true);
  });

  it('工作区创建失败 ⇒ 不 cancelled（留在原相位）+ 检查点 + Notice 留痕', () => {
    const store = makeStore([MISSION]);
    const mission = createMissionManager({ store });

    const outcome = settleMissionFromTaskReport({ store, mission }, {
      taskId: 'task_ws_1',
      status: 'failed',
      missionId: 'mission_ws_1',
      output: WORKSPACE_FAILURE_OUTPUT,
    });

    expect(outcome).toMatchObject({
      kind: 'infrastructure_failure',
      missionId: 'mission_ws_1',
      code: 'workspace_unavailable',
    });
    // 编组任务**没有**被中止（还在 running，可重派）。
    expect(store.getState().missions[0]?.phase).toBe('running');
    // 检查点可见：履历里写明「基础设施相位失败，不连带 cancel」。
    const checkpoints = store.getState().missions[0]?.checkpoints ?? [];
    expect(checkpoints.some((entry) => entry.note.includes('基础设施相位失败'))).toBe(true);
    expect(checkpoints.some((entry) => entry.note.includes('不连带中止'))).toBe(true);
    // 留痕：Notice 进世界态（绝不静默）。
    const notices = store.getState().notices;
    expect(notices.some((notice) => notice.missionId === 'mission_ws_1')).toBe(true);
  });

  it('车道拉起失败（spawn_failed）⇒ 不 cancelled + 不调 cancelMission + 检查点 + Notice', () => {
    // task_1797691693486_44：CLI 压根没起来 ⇒ 归因是车道不是这单做砸了 ⇒ 编组不连带中止。
    //
    // @since task_1797858479300_30（本轮 R2 收尾）：本条回报**没有交付事实**
    //   （老信封 / 直调回报面的调用方拿不到「这次失败留下了什么」）⇒ 交付状态维不生效，
    //   落回分类码维的既有四值（`missionDispositionForTaskFailure`）：`spawn_failed` ∈ hold 名单
    //   ⇒ 留原相位 + 基础设施相位失败留痕（**连坐语义逐字不变**，docs/MISSION-GOVERNANCE.md
    //   相位判据总表「事实拿不到」那一行）。带交付事实的那条路（app 侧生产决策点）才走改道。
    const store = makeStore([MISSION]);
    const mission = createMissionManager({ store });
    // spy（不是 mock）：断言连坐那条路**根本没走**，实现本身仍在（防回归钉子仍是真的）。
    const cancelSpy = jest.spyOn(mission, 'cancelMission');

    const outcome = settleMissionFromTaskReport({ store, mission }, {
      taskId: 'task_spawn_1',
      status: 'failed',
      missionId: 'mission_ws_1',
      output: SPAWN_FAILURE_OUTPUT,
    });

    // 回报落点是「基础设施相位失败」，不是「已结算成 cancelled」。
    expect(outcome).toMatchObject({
      kind: 'infrastructure_failure',
      missionId: 'mission_ws_1',
      code: 'spawn_failed',
    });
    // 连坐那条路没走：cancelMission 一次都没调。
    expect(cancelSpy).not.toHaveBeenCalled();
    // 编组任务**没有**被中止（还在 running，可对同一编组任务重派）。
    expect(store.getState().missions[0]?.phase).toBe('running');
    // 检查点落账：写明「车道拉起失败」与「可对同一编组任务重派」。
    const checkpoints = store.getState().missions[0]?.checkpoints ?? [];
    const note = checkpoints[checkpoints.length - 1]?.note ?? '';
    expect(note).toContain('车道拉起失败');
    expect(note).toContain('可对同一编组任务重派');
    expect(note).toContain('基础设施相位失败');
    // 留痕：Notice 进世界态（绝不静默）。
    expect(store.getState().notices.some((notice) => notice.text.includes('车道拉起失败'))).toBe(true);
  });

  it('普通 worker 失败 ⇒ 照旧中止（cancelled），既有口径不变（防回归钉子）', () => {
    const store = makeStore([MISSION]);
    const mission = createMissionManager({ store });

    const outcome = settleMissionFromTaskReport({ store, mission }, {
      taskId: 'task_ws_2',
      status: 'failed',
      missionId: 'mission_ws_1',
      output: 'CLI 异常退出：exit 1',
    });

    expect(outcome).toMatchObject({ kind: 'settled', phase: 'cancelled' });
    expect(store.getState().missions[0]?.phase).toBe('cancelled');
  });

  it('completed 回报不受影响（仍落 awaiting_review）', () => {
    const store = makeStore([MISSION]);
    const mission = createMissionManager({ store });

    const outcome = settleMissionFromTaskReport({ store, mission }, {
      taskId: 'task_ws_3',
      status: 'completed',
      missionId: 'mission_ws_1',
    });

    expect(outcome).toMatchObject({ kind: 'settled', phase: 'awaiting_review' });
  });

  it('直接走 hold 口（app 层 task-service 的基础设施失败端口）也是同一口径', () => {
    const store = makeStore([MISSION]);
    const mission = createMissionManager({ store });

    const outcome = holdMissionForInfrastructureFailure({ store, mission }, {
      taskId: 'task_ws_4',
      status: 'failed',
      missionId: 'mission_ws_1',
      output: WORKSPACE_FAILURE_OUTPUT,
    });

    expect(outcome).toMatchObject({ kind: 'infrastructure_failure', code: 'workspace_unavailable' });
    expect(store.getState().missions[0]?.phase).toBe('running');
    expect(store.getState().missions[0]?.checkpoints?.length ?? 0).toBeGreaterThan(0);
  });

  it('编组任务已不存在 ⇒ 如实报落空（unknown_mission），不留假检查点', () => {
    const store = makeStore([]);
    const mission = createMissionManager({ store });

    const outcome = settleMissionFromTaskReport({ store, mission }, {
      taskId: 'task_ws_5',
      status: 'failed',
      missionId: 'mission_gone',
      output: WORKSPACE_FAILURE_OUTPUT,
    });

    expect(outcome).toMatchObject({ kind: 'unknown_mission', missionId: 'mission_gone' });
    expect(store.getState().notices.some((notice) => notice.missionId === 'mission_gone')).toBe(true);
  });
});

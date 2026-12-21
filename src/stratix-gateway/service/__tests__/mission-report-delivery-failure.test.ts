/**
 * 文件职责：任务终态 → 编组任务回报落点里**交付状态维**那两档的契约测试
 *   （@since task_1797854573942_16）。
 *
 * what：钉住三态里的前两态（回报面这一侧）：
 *   - 零交付 failed ⇒ 编组**回 pending**（可再次确认重派），不连坐 cancelled；
 *   - 快照已成形 failed ⇒ 编组**落 awaiting_review**（待复核，不连坐 cancelled）；
 *   - 没有交付事实 ⇒ 既有口径逐字不变（普通失败照旧连坐 cancelled）；
 *   - **第四类运营死因**（上游限流 `rate_limited`，@since task_1797879747092_6）⇒ 回 pending：
 *     有交付事实 / 没有交付事实**都不连坐**（真机 6 条编组就是被它连坐烧成墓碑的）。
 *
 * 输入：真实 core store + core mission 写入面（不打桩 —— 相位裁决必须真过一遍 core 状态机）。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 不 mock mission 写入面；
 *   2. 不断言「编组任务必须被取消」—— 交付状态维下**恰恰不能**取消；
 *   3. 不放宽既有口径 —— 没有交付事实的普通失败仍必须照旧中止（防回归钉子）。
 */

import { createMissionManager } from '../../../core/mission';
import { createStore, type CoreStore } from '../../../core/store';
import type { MissionView } from '../../../core/types';
import { settleMissionFromTaskReport } from '../mission-report';

/** CLI 崩溃（车道凭据缺失那类）：非零退出，零改动零快照。 */
const NONZERO_EXIT_OUTPUT = 'CLI 异常退出：exit 1';

const MISSION: MissionView = {
  id: 'mission_delivery_1',
  title: '交付状态维的编组',
  phase: 'running',
  unitIds: [],
  createdAt: 1,
};

function makeStore(missions: readonly MissionView[] = []): CoreStore {
  return createStore({ missions: [...missions] });
}

describe('settleMissionFromTaskReport：交付状态维（零交付 / 快照已成形）', () => {
  it('零交付 failed ⇒ 相位回 pending（可再次确认重派），不连坐 cancelled', () => {
    const store = makeStore([MISSION]);
    const mission = createMissionManager({ store });

    const outcome = settleMissionFromTaskReport({ store, mission }, {
      taskId: 'task_r1',
      status: 'failed',
      missionId: MISSION.id,
      output: NONZERO_EXIT_OUTPUT,
      failedDelivery: { state: 'none', headCommit: null },
    });

    expect(outcome).toMatchObject({ kind: 'deferred', missionId: MISSION.id, phase: 'pending' });
    expect(store.getState().missions[0]?.phase).toBe('pending');
    // 留痕不许丢：检查点写明「零交付」（死因与留痕对得上）。
    const checkpoints = store.getState().missions[0]?.checkpoints ?? [];
    expect(checkpoints.some((entry) => entry.note.includes('零交付'))).toBe(true);
  });

  it('快照已成形 failed ⇒ 相位落 awaiting_review（待复核，不连坐 cancelled），留痕指名交付提交', () => {
    const store = makeStore([MISSION]);
    const mission = createMissionManager({ store });

    const outcome = settleMissionFromTaskReport({ store, mission }, {
      taskId: 'task_m35',
      status: 'failed',
      missionId: MISSION.id,
      output: NONZERO_EXIT_OUTPUT,
      failedDelivery: { state: 'formed', headCommit: 'd3d0f3a9' },
    });

    expect(outcome).toMatchObject({ kind: 'settled', missionId: MISSION.id, phase: 'awaiting_review' });
    expect(store.getState().missions[0]?.phase).toBe('awaiting_review');
    // 留痕指名**哪一笔**交付（审计链不许只说「有交付」）。
    const checkpoints = store.getState().missions[0]?.checkpoints ?? [];
    const note = checkpoints[checkpoints.length - 1]?.note ?? '';
    expect(note).toContain('d3d0f3a9');
    expect(note).toContain('awaiting_review');
  });

  it('没有交付事实 ⇒ 既有口径逐字不变：普通失败照旧连坐 cancelled（防回归钉子）', () => {
    const store = makeStore([MISSION]);
    const mission = createMissionManager({ store });

    const outcome = settleMissionFromTaskReport({ store, mission }, {
      taskId: 'task_legacy',
      status: 'failed',
      missionId: MISSION.id,
      output: NONZERO_EXIT_OUTPUT,
    });

    expect(outcome).toMatchObject({ kind: 'settled', phase: 'cancelled' });
    expect(store.getState().missions[0]?.phase).toBe('cancelled');
  });

  it('上游限流（rate_limited，第四类运营死因）⇒ 相位回 pending（不连坐 cancelled）', () => {
    // 真机形态（2026-12-21 夜 CC 计划级 429）：CLI 报「CLI 触发上游限流：429 已达到 Token Plan
    //   用量上限（2056）」⇒ 归因在**上游容量** ⇒ 编组不连坐 cancelled，回 pending 等父会话改派。
    const store = makeStore([MISSION]);
    const mission = createMissionManager({ store });

    const outcome = settleMissionFromTaskReport({ store, mission }, {
      taskId: 'task_rate_limited',
      status: 'failed',
      missionId: MISSION.id,
      output: 'CLI 触发上游限流：429 已达到 Token Plan 用量上限（2056）',
      failedDelivery: { state: 'none', headCommit: null },
    });

    expect(outcome).toMatchObject({ kind: 'deferred', missionId: MISSION.id, phase: 'pending' });
    expect(store.getState().missions[0]?.phase).toBe('pending');
    // 留痕指名死因（文案与死因必须对上）：事件名 + 上游限流 + 分类码。
    const checkpoints = store.getState().missions[0]?.checkpoints ?? [];
    expect(checkpoints.some((cp) => cp.note.includes('mission_deferred'))).toBe(true);
    expect(checkpoints.some((cp) => cp.note.includes('上游限流'))).toBe(true);
    expect(checkpoints.some((cp) => cp.note.includes('rate_limited'))).toBe(true);
  });

  it('上游限流（rate_limited）**没有交付事实** ⇒ 仍回 pending（真机墓碑就是在这条路上诞生的）', () => {
    // 没有托管工作区 ⇒ 拿不到「这次失败留下了什么」⇒ 交付状态判不了。
    //   旧口径落 abort ⇒ 取消审计链「来源=task-failed；…分类码=rate_limited」⇒ 编组成墓碑
    //   （2026-12-21 夜 6 条编组全部如此）。第四类归运营死因 ⇒ 判不了也**不连坐**。
    //   ⚠️ 既有三类在这条路上仍照旧连坐（既有测试钉着，逐字不变）。
    const store = makeStore([MISSION]);
    const mission = createMissionManager({ store });

    const outcome = settleMissionFromTaskReport({ store, mission }, {
      taskId: 'task_rate_limited_legacy',
      status: 'failed',
      missionId: MISSION.id,
      output: 'CLI 触发上游限流：429 已达到 Token Plan 用量上限（2056）',
    });

    expect(outcome).toMatchObject({ kind: 'deferred', phase: 'pending' });
    expect(store.getState().missions[0]?.phase).toBe('pending');
  });

  it('零改动交付且有交付事实 ⇒ 相位回 pending（补交非空交付物后可重派）', () => {
    const store = makeStore([MISSION]);
    const mission = createMissionManager({ store });

    const outcome = settleMissionFromTaskReport({ store, mission }, {
      taskId: 'task_zero_change',
      status: 'failed',
      missionId: MISSION.id,
      output: '零改动交付：相对基线没有非空合并 diff；请重派补交交付物',
      failedDelivery: { state: 'none', headCommit: null },
    });

    expect(outcome).toMatchObject({ kind: 'deferred', phase: 'pending' });
    expect(store.getState().missions[0]?.phase).toBe('pending');
  });

  it('内容级判空（有快照但改动清单是空的）⇒ 相位回 pending：空提交不算交付物', () => {
    const store = makeStore([MISSION]);
    const mission = createMissionManager({ store });

    const outcome = settleMissionFromTaskReport({ store, mission }, {
      taskId: 'task_empty_commit',
      status: 'failed',
      missionId: MISSION.id,
      output: NONZERO_EXIT_OUTPUT,
      // 提交级看成形（head ≠ base），但复核说改动清单是空的 ⇒ 内容级判空。
      failedDelivery: { state: 'formed', headCommit: 'abc1234', hasContent: false },
    });

    expect(outcome).toMatchObject({ kind: 'deferred', phase: 'pending' });
    expect(store.getState().missions[0]?.phase).toBe('pending');
  });

  it('交付级门禁红（复核把这份交付判死）⇒ 相位照旧连坐 cancelled：被否定的交付不落待复核', () => {
    const store = makeStore([MISSION]);
    const mission = createMissionManager({ store });

    const outcome = settleMissionFromTaskReport({ store, mission }, {
      taskId: 'task_gate_red',
      status: 'failed',
      missionId: MISSION.id,
      output: NONZERO_EXIT_OUTPUT,
      failedDelivery: { state: 'formed', headCommit: 'def5678', gateFailureCode: 'verification_failed' },
    });

    expect(outcome).toMatchObject({ kind: 'settled', phase: 'cancelled' });
    expect(store.getState().missions[0]?.phase).toBe('cancelled');
  });
});

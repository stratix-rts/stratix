/**
 * 文件职责：任务终态 → 编组任务（mission）回报落点的单测 —— 重点是**兜底**：
 *   编组任务已被撤掉 / 删除时，回报不得静默蒸发（必须有 warn 日志 + Notice 留痕）。
 * 输入：真实 core store + core mission 写入面（不打桩 —— 收尾裁决必须真过一遍 core 状态机）。
 * 输出：jest 断言。
 *      R2（mission_1796617749310_16）追加需求门：挂了门的编组任务，completed 时门没过 ⇒ gate_held（不关单）。
 * 禁止事项：
 *   1. 不 mock mission 写入面 —— 被测的正是"回报落空"这条真实路径；
 *   2. 不断言"必须重建编组任务" —— 断链不重建（重建会把断链伪装成新任务）。
 */

import { createRequirementGateLedger, type RequirementGateKind } from '../../../app/services/requirement-gate';
import { createMissionManager } from '../../../core/mission';
import { createStore, type CoreStore } from '../../../core/store';
import type { MissionView } from '../../../core/types';
import { settleMissionFromTaskReport } from '../mission-report';

function makeStore(missions: readonly MissionView[] = []): CoreStore {
  return createStore({ missions: [...missions] });
}

const MISSION: MissionView = {
  id: 'mission_ok_1',
  title: '真编组',
  phase: 'running',
  unitIds: [],
  createdAt: 1,
};

describe('settleMissionFromTaskReport（终态回报落点 + 兜底）', () => {
  it('编组任务存在 → completed 收尾成 done、failed 收尾成 cancelled', () => {
    const store = makeStore([MISSION]);
    const mission = createMissionManager({ store });

    const done = settleMissionFromTaskReport({ store, mission }, {
      taskId: 'task_1',
      status: 'completed',
      missionId: 'mission_ok_1',
    });
    expect(done).toMatchObject({ kind: 'settled', missionId: 'mission_ok_1', phase: 'done' });
    expect(store.getState().missions[0]?.phase).toBe('done');

    const cancelled = settleMissionFromTaskReport({ store, mission }, {
      taskId: 'task_2',
      status: 'failed',
      missionId: 'mission_ok_1',
    });
    // 已收尾的编组任务不接受第二次回报 → 被相位机拒（留痕，不静默）。
    expect(cancelled.kind).toBe('rejected');
  });

  it('编组任务已被删除 → unknown_mission：warn 日志 + Notice 留痕，且不重建编组', () => {
    const store = makeStore(); // 名册里没有这条编组任务（模拟"建完被删"）
    const mission = createMissionManager({ store });
    const lines: string[] = [];

    const outcome = settleMissionFromTaskReport(
      { store, mission, logger: (line) => lines.push(line) },
      { taskId: 'task_9', status: 'completed', missionId: 'mission_R1_ID' }
    );

    expect(outcome).toMatchObject({
      kind: 'unknown_mission',
      missionId: 'mission_R1_ID',
      taskId: 'task_9',
      status: 'completed',
    });

    // ① 日志留痕（网关日志里能 grep 到，且明说是"回报未送达"）。
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('mission_R1_ID');
    expect(lines[0]).toContain('unknown_mission');
    expect(lines[0]).toContain('task_9');

    // ② Notice 留痕（世界态里可见：HUD / world-sync 都吃）。
    const notices = store.getState().notices;
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({
      level: 'warn',
      source: 'service/mission-report',
      missionId: 'mission_R1_ID',
    });
    expect(notices[0]?.text).toContain('unknown_mission');

    // ③ 不重建编组任务（断链不伪装成新任务）：名册仍是空的。
    expect(store.getState().missions).toHaveLength(0);
  });

  it('本单不带编组任务 → no_mission（不报错、不留痕）', () => {
    const store = makeStore();
    const mission = createMissionManager({ store });
    const lines: string[] = [];

    const outcome = settleMissionFromTaskReport(
      { store, mission, logger: (line) => lines.push(line) },
      { taskId: 'task_3', status: 'completed', missionId: null }
    );

    expect(outcome).toEqual({ kind: 'no_mission' });
    expect(lines).toHaveLength(0);
    expect(store.getState().notices).toHaveLength(0);
  });
});

/** 问初的澄清单（围栏代码块）：questions 非空 = 门停在待答；为空 = 通过。 */
function clarifyDelivery(questions: ReadonlyArray<{ id: string; ask: string }>): string {
  return [
    '## 交付说明',
    '需求已转述如下。',
    '```requirement-clarify',
    JSON.stringify({
      version: 1,
      gate: 'requirement-clarify',
      restatement: '把缺口账本接进 MCP 拒绝口',
      checklist: [{ id: 'c1', question: 'MCP 失败信封是否入账', evidence: 'src/stratix-gateway/mcp/server.ts' }],
      questions,
    }),
    '```',
  ].join('\n');
}

/** 问初的对照单（围栏代码块）：一条 fail 项 + conclusion=reject ⇒ 打回。 */
function rejectedMatchDelivery(): string {
  return [
    '```requirement-match',
    JSON.stringify({
      version: 1,
      gate: 'requirement-match',
      items: [{
        id: 'i1',
        verdict: 'fail',
        expected: '未知工具名原样记录',
        actual: '记成了 <unknown>',
        evidence: '验收命令红了',
      }],
      conclusion: 'reject',
      gaps: ['未知工具名这条没做'],
    }),
    '```',
  ].join('\n');
}

function makeGates() {
  return createRequirementGateLedger({ now: () => 1, append: () => undefined });
}

const lastNoteOf = (store: CoreStore): string | undefined => {
  const checkpoints = store.getState().missions[0]?.checkpoints ?? [];
  return checkpoints[checkpoints.length - 1]?.note;
};

describe('settleMissionFromTaskReport · 需求门（mission_1796617749310_16 R2：任务完成 ≠ 门通过）', () => {
  it('登记了需求澄清门、交付里还有待答问题 ⇒ gate_held：不关单、写检查点、账本停在 awaiting_answers', () => {
    const store = makeStore([MISSION]);
    const mission = createMissionManager({ store });
    const gates = makeGates();
    gates.register({ missionId: MISSION.id, kind: 'requirement-clarify', parentMissionId: null, instanceId: null });
    const lines: string[] = [];

    const outcome = settleMissionFromTaskReport(
      { store, mission, logger: (line) => lines.push(line), requirementGates: gates },
      {
        taskId: 'task_1',
        status: 'completed',
        missionId: MISSION.id,
        output: clarifyDelivery([{ id: 'a1', ask: 'stdio 宿主没有账本时怎么办？' }]),
      }
    );

    expect(outcome).toEqual({
      kind: 'gate_held',
      missionId: MISSION.id,
      taskId: 'task_1',
      gate: 'requirement-clarify',
      status: 'awaiting_answers',
      questions: ['「a1：stdio 宿主没有账本时怎么办？（问 owner）」'],
      gaps: [],
    });
    // 没关单：编组任务仍在 running（等回答后重新交裁定）。
    expect(store.getState().missions[0]?.phase).toBe('running');
    // 检查点写上了（问初的待答清单，与 stratix_mission_checkpoint 同一口径）。
    expect(lastNoteOf(store)).toMatch(/^\[需求门·G0 待答\] 「a1：stdio 宿主没有账本时怎么办？（问 owner）」$/);
    // 账本记下了这次裁定。
    expect(gates.get(MISSION.id)).toMatchObject({
      kind: 'requirement-clarify',
      status: 'awaiting_answers',
      verdictCount: 1,
      lastTaskId: 'task_1',
    });
    expect(gates.listOpen()).toHaveLength(1);
    // 日志留痕：说清是哪道门、什么状态、没关单。
    expect(lines).toEqual([
      `[Stratix][service] 需求门未过（requirement-clarify / awaiting_answers）：编组任务「${MISSION.id}」，任务 task_1 未关单`,
    ]);
  });

  it('澄清单没有待答问题 ⇒ 门通过：照旧收尾成 done，不写检查点', () => {
    const store = makeStore([MISSION]);
    const mission = createMissionManager({ store });
    const gates = makeGates();
    gates.register({ missionId: MISSION.id, kind: 'requirement-clarify' });

    const outcome = settleMissionFromTaskReport(
      { store, mission, requirementGates: gates },
      { taskId: 'task_1', status: 'completed', missionId: MISSION.id, output: clarifyDelivery([]) }
    );

    expect(outcome).toEqual({ kind: 'settled', missionId: MISSION.id, phase: 'done' });
    expect(store.getState().missions[0]?.checkpoints ?? []).toHaveLength(0);
    expect(gates.get(MISSION.id)?.status).toBe('passed');
    expect(gates.listOpen()).toHaveLength(0);
  });

  it('回答后重新交澄清单：上一轮停在待答的门，这一轮通过并关单（裁定以最近一次为准）', () => {
    const store = makeStore([MISSION]);
    const mission = createMissionManager({ store });
    const gates = makeGates();
    gates.register({ missionId: MISSION.id, kind: 'requirement-clarify' });
    const deps = { store, mission, requirementGates: gates };

    const held = settleMissionFromTaskReport(deps, {
      taskId: 'task_1', status: 'completed', missionId: MISSION.id,
      output: clarifyDelivery([{ id: 'a1', ask: '要不要落库？' }]),
    });
    expect(held.kind).toBe('gate_held');

    const settled = settleMissionFromTaskReport(deps, {
      taskId: 'task_2', status: 'completed', missionId: MISSION.id, output: clarifyDelivery([]),
    });

    expect(settled).toEqual({ kind: 'settled', missionId: MISSION.id, phase: 'done' });
    expect(store.getState().missions[0]?.phase).toBe('done');
    expect(gates.get(MISSION.id)).toMatchObject({ status: 'passed', verdictCount: 2, lastTaskId: 'task_2' });
  });

  it('需求对照门被打回 ⇒ gate_held：gaps 非空、检查点写明差距、编组任务仍是 running', () => {
    const store = makeStore([MISSION]);
    const mission = createMissionManager({ store });
    const gates = makeGates();
    gates.register({ missionId: MISSION.id, kind: 'requirement-match' });

    const outcome = settleMissionFromTaskReport(
      { store, mission, requirementGates: gates },
      { taskId: 'task_1', status: 'completed', missionId: MISSION.id, output: rejectedMatchDelivery() }
    );

    expect(outcome).toMatchObject({
      kind: 'gate_held',
      gate: 'requirement-match',
      status: 'rejected',
      questions: [],
    });
    const gaps = outcome.kind === 'gate_held' ? outcome.gaps : [];
    expect(gaps).toEqual([
      '[i1] 期望「未知工具名原样记录」实际「记成了 <unknown>」（证据：验收命令红了）',
      '未知工具名这条没做',
    ]);
    expect(store.getState().missions[0]?.phase).toBe('running');
    expect(lastNoteOf(store)).toMatch(/^\[需求门·G6 打回\] \[i1\] 期望「未知工具名原样记录」/);
    expect(gates.get(MISSION.id)?.status).toBe('rejected');
  });

  it('交付里没有可解析的裁定块 ⇒ gate_held 且 status=malformed（解析不了不算通过）', () => {
    const store = makeStore([MISSION]);
    const mission = createMissionManager({ store });
    const gates = makeGates();
    gates.register({ missionId: MISSION.id, kind: 'requirement-clarify' });

    const outcome = settleMissionFromTaskReport(
      { store, mission, requirementGates: gates },
      { taskId: 'task_1', status: 'completed', missionId: MISSION.id, output: '## 交付说明\n做完了，没有裁定块。' }
    );

    expect(outcome).toMatchObject({
      kind: 'gate_held',
      gate: 'requirement-clarify',
      status: 'malformed',
      questions: [],
      gaps: [],
    });
    expect(store.getState().missions[0]?.phase).toBe('running');
    expect(lastNoteOf(store)).toMatch(/^\[需求门·G0 需求澄清\]/);
    expect(gates.get(MISSION.id)?.status).toBe('malformed');
  });

  it('没给输出全文的门任务同样按 malformed 拦（缺省不等于通过）', () => {
    const store = makeStore([MISSION]);
    const mission = createMissionManager({ store });
    const gates = makeGates();
    gates.register({ missionId: MISSION.id, kind: 'requirement-match' });

    const outcome = settleMissionFromTaskReport(
      { store, mission, requirementGates: gates },
      { taskId: 'task_1', status: 'completed', missionId: MISSION.id }
    );

    expect(outcome).toMatchObject({ kind: 'gate_held', status: 'malformed' });
    expect(store.getState().missions[0]?.phase).toBe('running');
  });

  it('没登记门的编组任务：给了账本与输出全文也行为不变（completed ⇒ done、failed ⇒ cancelled）', () => {
    const gates = makeGates();

    const doneStore = makeStore([MISSION]);
    const done = settleMissionFromTaskReport(
      { store: doneStore, mission: createMissionManager({ store: doneStore }), requirementGates: gates },
      { taskId: 'task_1', status: 'completed', missionId: MISSION.id, output: rejectedMatchDelivery() }
    );
    expect(done).toEqual({ kind: 'settled', missionId: MISSION.id, phase: 'done' });
    expect(doneStore.getState().missions[0]?.checkpoints ?? []).toHaveLength(0);

    const cancelledStore = makeStore([MISSION]);
    const cancelled = settleMissionFromTaskReport(
      { store: cancelledStore, mission: createMissionManager({ store: cancelledStore }), requirementGates: gates },
      { taskId: 'task_2', status: 'failed', missionId: MISSION.id, output: '跑挂了' }
    );
    expect(cancelled).toEqual({ kind: 'settled', missionId: MISSION.id, phase: 'cancelled' });

    // 账本一条事件都没多（没登记的门不记裁定）。
    expect(gates.listOpen()).toHaveLength(0);
  });

  it('没给账本（deps.requirementGates 缺省）：completed 照旧直接关单，不解析裁定', () => {
    const store = makeStore([MISSION]);
    const mission = createMissionManager({ store });

    const outcome = settleMissionFromTaskReport(
      { store, mission },
      { taskId: 'task_1', status: 'completed', missionId: MISSION.id, output: '没有裁定块' }
    );

    expect(outcome).toEqual({ kind: 'settled', missionId: MISSION.id, phase: 'done' });
  });

  it('failed 终态的门任务不解析裁定：照旧 cancelled，账本里仍是 open（一条裁定都没记）', () => {
    for (const kind of ['requirement-clarify', 'requirement-match'] as const satisfies readonly RequirementGateKind[]) {
      const store = makeStore([MISSION]);
      const mission = createMissionManager({ store });
      const gates = makeGates();
      gates.register({ missionId: MISSION.id, kind });

      const outcome = settleMissionFromTaskReport(
        { store, mission, requirementGates: gates },
        // 输出里带一份「会被打回」的对照单：failed 回报不该去解析它。
        { taskId: 'task_1', status: 'failed', missionId: MISSION.id, output: rejectedMatchDelivery() }
      );

      expect(outcome).toEqual({ kind: 'settled', missionId: MISSION.id, phase: 'cancelled' });
      expect(gates.get(MISSION.id)).toMatchObject({ status: 'open', verdictCount: 0, lastTaskId: null });
      expect(store.getState().missions[0]?.checkpoints ?? []).toHaveLength(0);
    }
  });
});

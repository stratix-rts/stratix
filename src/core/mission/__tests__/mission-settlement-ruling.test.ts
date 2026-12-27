/**
 * 单测：裁决版聚合门的**台账四象限** + 名册内口径不变（@since task_1797631872009_1）。
 *
 * 裁决版（evaluateParentMissionCompletionWithSettlementRuling）的证据分层：
 *   - 名册里有且终态 ⇒ 已结算（此前口径，不动）；
 *   - 名册里没有（被挤出）⇒ 问台账读口：有记录（done / cancelled）⇒ 已结算；
 *   - 台账缺席 / 台账上没有 / 读口抛错 ⇒ 保持 unsettled（fail closed，missing 不当 done）。
 *
 * @since task_1797652285353_5 收敛语义下沉回包函数：cancelled（无回挂）视为已结算、
 * `supersededBy` 回挂链按替代单收敛 —— 这些规则只活在 @stratix-rts/task-engine 里，
 * 本文件只钉 core 这层的**台账兜底**分层仍然成立（missing 不当 done 不变）。
 *
 * 夹具用**手搓 MissionView**（绕开 manager）：本文件只钉裁决纯函数的判据分层，
 * manager 侧的真实链路（记账 + 挤出 + 关单）在 mission-settlement-ledger.test.ts 钉。
 */

import { evaluateParentMissionCompletionWithSettlementRuling } from '../machine';
import { setMissionSettlementLedger, type MissionSettlementLedgerPort } from '../settlement';
import type { MissionView } from '../../types';

/** 手搓一条 mission（只填判据要吃的字段）。 */
function mission(
  id: string,
  phase: MissionView['phase'],
  patch: Partial<MissionView> = {}
): MissionView {
  return {
    id,
    title: `任务 ${id}`,
    phase,
    unitIds: [],
    createdAt: 1,
    ...patch,
  };
}

/** 台账读口打桩：只认指定 id → phase 的映射；可注入抛错。 */
function stubLedger(
  entries: Record<string, 'done' | 'cancelled'>,
  options: { readonly throwOn?: string } = {}
): MissionSettlementLedgerPort {
  return {
    read: (missionId) => {
      if (options.throwOn === missionId) throw new Error('台账读口炸了');
      const phase = entries[missionId];
      return phase ? { missionId, phase, settledAt: 1000 } : null;
    },
    record: () => {
      throw new Error('纯读测试不该记账');
    },
  };
}

const PARENT = 'parent-1';
const SQUEEZED = 'child-squeezed';
const PRESENT_DONE = 'child-present-done';

/** 标准现场：父任务带分解记录，声明两个子任务 —— 一个被挤出、一个还在名册且 done。 */
function parentWithDecomposition(): MissionView {
  return mission(PARENT, 'running', {
    decomposition: {
      at: 1,
      children: [
        { key: 'a', missionId: SQUEEZED },
        { key: 'b', missionId: PRESENT_DONE },
      ],
    },
  });
}

beforeEach(() => {
  setMissionSettlementLedger(null);
});

afterEach(() => {
  setMissionSettlementLedger(null);
});

describe('裁决版聚合门 · 台账四象限（@since task_1797631872009_1）', () => {
  test('象限 A：显式注入台账 + 台账有记录 ⇒ 挤出子任务计入已结算，放行', () => {
    const parent = parentWithDecomposition();
    const missions = [parent, mission(PRESENT_DONE, 'done')];
    const decision = evaluateParentMissionCompletionWithSettlementRuling(
      parent,
      missions,
      stubLedger({ [SQUEEZED]: 'done' })
    );
    expect(decision).toEqual({
      allowed: true,
      reason: 'ok',
      incompleteChildIds: [],
      cancelledChildIds: [],
    });
  });

  test('象限 B：显式注入台账 + 台账没有 ⇒ 仍挡门并点名挤出子任务', () => {
    const parent = parentWithDecomposition();
    const missions = [parent, mission(PRESENT_DONE, 'done')];
    const decision = evaluateParentMissionCompletionWithSettlementRuling(
      parent,
      missions,
      stubLedger({})
    );
    expect(decision.allowed).toBe(false);
    expect(decision.incompleteChildIds).toEqual([SQUEEZED]);
  });

  test('象限 C：显式注入台账 + 记录是 cancelled ⇒ 同样放行（终态词表 done + cancelled）', () => {
    const parent = parentWithDecomposition();
    const missions = [parent, mission(PRESENT_DONE, 'done')];
    const decision = evaluateParentMissionCompletionWithSettlementRuling(
      parent,
      missions,
      stubLedger({ [SQUEEZED]: 'cancelled' })
    );
    expect(decision.allowed).toBe(true);
  });

  test('象限 D：台账缺席（显式 null 且登记处空）⇒ 挡门（fail closed）', () => {
    const parent = parentWithDecomposition();
    const missions = [parent, mission(PRESENT_DONE, 'done')];
    const decision = evaluateParentMissionCompletionWithSettlementRuling(parent, missions, null);
    expect(decision.allowed).toBe(false);
    expect(decision.incompleteChildIds).toEqual([SQUEEZED]);
  });

  test('登记处兜底：显式参数没给时问登记处；登记处也空 ⇒ 挡门', () => {
    const parent = parentWithDecomposition();
    const missions = [parent, mission(PRESENT_DONE, 'done')];
    // 登记处没登记 ⇒ 挡门。
    expect(
      evaluateParentMissionCompletionWithSettlementRuling(parent, missions).allowed
    ).toBe(false);
    // 登记处有 ⇒ 放行（构造参数优先级测试在 manager 链路测试里钉）。
    setMissionSettlementLedger(stubLedger({ [SQUEEZED]: 'done' }));
    expect(
      evaluateParentMissionCompletionWithSettlementRuling(parent, missions).allowed
    ).toBe(true);
  });

  test('读口抛错 ⇒ fail closed（照常挡门，绝不把读失败当已结算）', () => {
    const parent = parentWithDecomposition();
    const missions = [parent, mission(PRESENT_DONE, 'done')];
    const decision = evaluateParentMissionCompletionWithSettlementRuling(
      parent,
      missions,
      stubLedger({ [SQUEEZED]: 'done' }, { throwOn: SQUEEZED })
    );
    expect(decision.allowed).toBe(false);
    expect(decision.incompleteChildIds).toEqual([SQUEEZED]);
  });

  test('名册里在办（running）的子任务照旧挡门：台账记录不越过名册', () => {
    const parent = parentWithDecomposition();
    // 挤出的那个其实还在名册 —— 但停在 running ⇒ 必须照旧挡门（台账只服务「名册外」）。
    const missions = [parent, mission(PRESENT_DONE, 'done'), mission(SQUEEZED, 'running')];
    const decision = evaluateParentMissionCompletionWithSettlementRuling(
      parent,
      missions,
      stubLedger({ [SQUEEZED]: 'done' })
    );
    expect(decision.allowed).toBe(false);
    expect(decision.incompleteChildIds).toEqual([SQUEEZED]);
  });

  test('终态在场（cancelled 在名册里）口径不变：不问台账，照旧放行', () => {
    const parent = mission(PARENT, 'running', {
      decomposition: {
        at: 1,
        children: [
          { key: 'a', missionId: SQUEEZED },
          { key: 'b', missionId: PRESENT_DONE },
        ],
      },
    });
    // 两个子任务都在名册：a=cancelled（终态）、b=done ⇒ 与此前逐字一致地放行。
    const missions = [parent, mission(SQUEEZED, 'cancelled'), mission(PRESENT_DONE, 'done')];
    const decision = evaluateParentMissionCompletionWithSettlementRuling(
      parent,
      missions,
      stubLedger({})
    );
    expect(decision.allowed).toBe(true);
    // @since task_1797652285353_5：cancelled 已结算但显式分账 —— 读回审计仍看得见它。
    expect(decision.cancelledChildIds).toEqual([SQUEEZED]);
    expect(decision.incompleteChildIds).toEqual([]);
  });

  test('回挂链：cancelled 子单标注 supersededBy，替代单 done ⇒ 放行且不进 cancelled 分账', () => {
    const parent = mission(PARENT, 'running', {
      decomposition: {
        at: 1,
        children: [{ key: 'a', missionId: SQUEEZED }],
      },
    });
    const r1 = mission(SQUEEZED, 'cancelled', { supersededBy: 'child-replacement' });
    const r2 = mission('child-replacement', 'done');
    const decision = evaluateParentMissionCompletionWithSettlementRuling(parent, [r1, r2], null);
    expect(decision).toEqual({
      allowed: true,
      reason: 'ok',
      incompleteChildIds: [],
      cancelledChildIds: [],
    });
  });

  test('回挂链：替代单还在名册里跑 ⇒ 挡门并点名替代单 id（回挂不是橡皮图章）', () => {
    const parent = mission(PARENT, 'running', {
      decomposition: {
        at: 1,
        children: [{ key: 'a', missionId: SQUEEZED }],
      },
    });
    const r1 = mission(SQUEEZED, 'cancelled', { supersededBy: 'child-replacement' });
    const r2 = mission('child-replacement', 'running');
    const decision = evaluateParentMissionCompletionWithSettlementRuling(
      parent,
      [r1, r2],
      stubLedger({})
    );
    expect(decision.allowed).toBe(false);
    expect(decision.incompleteChildIds).toEqual(['child-replacement']);
    expect(decision.cancelledChildIds).toEqual([]);
  });
});

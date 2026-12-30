/**
 * 文件职责：交付**登记头 ↔ 分支 tip 一致性纯判定件**的单测
 *   （@since task_1798616313701_50）—— 「并回的那份东西」是不是「复核 / 登记过的那份」。
 *
 * 钉住四件事：
 *   1. **三态**：登记头 == tip ⇒ consistent（放行）；两者都在但不相等 ⇒ diverged；
 *      任一拿不到 ⇒ unknown（**不阻断** —— 判不了 ≠ 判没了，既有形态不得改变）；
 *   2. **分叉默认阻断**：登记头停在 WIP、tip 独含正式交付 ⇒ 阻断（并回会把没复核过的提交
 *      带进主线 —— 实证 task_1798598851410_1：登记 head=0a334e6a、分支 tip=63e5abc2）；
 *   3. **「已并回」形态不得改变**：tip 已在基线血统上 / tip 树与并回点同树 ⇒ 并回是空动作 ⇒
 *      **不阻断**（既有的 already_merged 形态不被拦成拒绝）；
 *   4. **差异形状**：拒绝文案里逐字带两个**完整 sha**、tip 相对登记头的**独有提交数**、
 *      **改动文件清单**与重新登记的修复指引。
 *
 * 禁止事项：本件是**纯件**（零 IO / 零 git）—— 测试不打桩 git，也不碰任何仓库。
 */

import {
  DELIVERY_HEAD_TIP_DIVERGED_ERROR_CODE,
  DELIVERY_HEAD_TIP_REGUIDE,
  judgeDeliveryHeadTip,
  type DeliveryHeadTipFacts,
} from '@stratix-rts/task-engine';

const BRANCH = 'stratix/task_1798598851410_1';
const REGISTERED = '0a334e6a5c9d5a2f9b1e3c7d8a4f6b2c1d0e9a8b7';
const TIP = '63e5abc27d4e8f1a2b3c4d5e6f708192a3b4c5d6';

function facts(patch: Partial<DeliveryHeadTipFacts> = {}): DeliveryHeadTipFacts {
  return {
    branch: BRANCH,
    registeredHead: REGISTERED,
    branchTip: TIP,
    uniqueCommitCount: 2,
    changedFiles: ['reports/weak-model/task_1798598851410_1.md', 'evidence/L0.json'],
    alreadyOnBaseline: false,
    sameTreeAsMergePoint: false,
    ...patch,
  };
}

describe('登记头 ↔ 分支 tip 一致性判定（@since task_1798616313701_50）', () => {
  it('① 相等 ⇒ consistent（放行，不阻断）', () => {
    const verdict = judgeDeliveryHeadTip(facts({ branchTip: REGISTERED }));
    expect(verdict.kind).toBe('consistent');
    expect(verdict.blocking).toBe(false);
    expect(verdict.registeredHead).toBe(REGISTERED);
    expect(verdict.branchTip).toBe(REGISTERED);
  });

  it('② 分叉（登记头停在 WIP、tip 独含正式交付）⇒ diverged + 阻断', () => {
    const verdict = judgeDeliveryHeadTip(facts());
    expect(verdict.kind).toBe('diverged');
    expect(verdict.blocking).toBe(true);
    // 拒绝文案逐字带两个完整 sha、独有提交数、改动文件清单与修复指引。
    expect(verdict.why).toContain(REGISTERED);
    expect(verdict.why).toContain(TIP);
    expect(verdict.why).toContain('2 个提交');
    expect(verdict.why).toContain('reports/weak-model/task_1798598851410_1.md');
    expect(verdict.why).toContain('evidence/L0.json');
    expect(verdict.why).toContain(DELIVERY_HEAD_TIP_REGUIDE);
  });

  it('③ 「已并回」形态不得改变：tip 已在基线血统上 ⇒ 不阻断（并回是空动作）', () => {
    const verdict = judgeDeliveryHeadTip(facts({ alreadyOnBaseline: true }));
    expect(verdict.kind).toBe('diverged');
    expect(verdict.blocking).toBe(false);
    expect(verdict.why).toContain('已在基线血统上');
  });

  it('③b 同树 ⇒ 不阻断（并回是空动作）', () => {
    const verdict = judgeDeliveryHeadTip(facts({ sameTreeAsMergePoint: true }));
    expect(verdict.kind).toBe('diverged');
    expect(verdict.blocking).toBe(false);
    expect(verdict.why).toContain('同树');
  });

  it('④ 判不了不阻断：缺登记头 ⇒ unknown；分支 tip 拿不到 ⇒ unknown', () => {
    const noHead = judgeDeliveryHeadTip(facts({ registeredHead: null }));
    expect(noHead.kind).toBe('unknown');
    expect(noHead.blocking).toBe(false);
    expect(noHead.why).toContain('没有交付登记头');

    const noTip = judgeDeliveryHeadTip(facts({ branchTip: null }));
    expect(noTip.kind).toBe('unknown');
    expect(noTip.blocking).toBe(false);
    expect(noTip.why).toContain('拿不到');
  });

  it('⑤ 死因码是机读常量（调用方据此处置，不新造 MCP 工具码）', () => {
    expect(DELIVERY_HEAD_TIP_DIVERGED_ERROR_CODE).toBe('delivery_head_tip_diverged');
  });

  it('⑥ 差异形状原样透出（独有提交数 / 改动文件清单）', () => {
    const verdict = judgeDeliveryHeadTip(facts());
    expect(verdict.uniqueCommitCount).toBe(2);
    expect(verdict.changedFiles).toEqual([
      'reports/weak-model/task_1798598851410_1.md',
      'evidence/L0.json',
    ]);
  });
});

/**
 * 单测：聚合关单门对**被名册挤出**的子任务读持久收尾台账（@since task_1797631872009_1）。
 *
 * 事故背景（实证 mission_1796617743715_1）：名册每副本只留上限条数，超限丢最早收尾的终态条
 * （dropSettledMissions）—— 被挤出的子任务在 missions 数组里彻底消失，聚合关单门把它
 * 永远当「缺失 ⇒ 未收尾」⇒ 父任务永远关不了单。
 *
 * 口径（本单钉死的四条）：
 *   ① 挤出 + 台账有收尾记录（done / cancelled）⇒ 计入已结算，父任务**放行**；
 *   ② 挤出 + 台账没有（没接台账 / 读口空）⇒ **仍拒绝并点名**（missing 不当 done）；
 *   ③ 名册里**在办**的子任务照旧挡门（台账不是「跳过在办」的旁门，乱记账也放不了行）；
 *   ④ 构造参数缺省时问模块级登记处；登记处撤下 ⇒ 回到挡门路径。
 *
 * 夹具照 mission-aggregation-settled.test.ts：真 store + 真 manager + 真 decomposeMission
 * （记录权威判定吃 decomposition.children，与实证事故同一形态）。挤出走**真裁剪路径**
 * （maxMissions 压小 + 新拆一场把名册顶满 —— 与生产同一份 dropSettledMissions 代码，
 * 不手工删数组）。now 用真实时钟（假时钟会让通知一落地就被剔掉）。
 */

import {
  createMissionManager,
  setMissionSettlementLedger,
  type MissionManager,
  type MissionSettlementLedgerPort,
  type MissionSettlementRecord,
} from '../index';
import { createStore, type CoreStore } from '../../store';
import type { MissionDecompositionSpec, MissionView, UnitView, CharacterView } from '../../types';

const UNITS: UnitView[] = [
  { id: 'u1', name: 'Neo', status: 'idle', missionId: null, power: 3, characterId: 'ch-1' },
  { id: 'u2', name: 'Trinity', status: 'idle', missionId: null, power: 5, characterId: 'ch-2' },
  { id: 'u3', name: 'Morpheus', status: 'idle', missionId: null, power: 4 },
];

const CHARACTERS: CharacterView[] = [
  { id: 'ch-1', name: 'Kimi', persona: '轨道一', level: 1, experience: 0, agentKind: 'kimi' },
  { id: 'ch-2', name: 'Codex', persona: '轨道二', level: 1, experience: 0, agentKind: 'codex' },
];

/** 合法四段 brief（拆解要求全段非空；与 mission-aggregation-settled.test.ts 同一口径）。 */
const BRIEF = {
  requirements: '同一份方案需求',
  acceptance: '对比两份交付可验收',
  deliverables: '拆解交付物清单',
  constraints: '独立解题',
};

/** 造一条合法子任务 spec（键名即身份，其余可覆盖）。 */
function spec(key: string, patch: Partial<MissionDecompositionSpec> = {}): MissionDecompositionSpec {
  return { key, title: `子任务 ${key}`, unitIds: [], brief: BRIEF, ...patch };
}

/** 内存台账：读口 + 记账口 + readAll（断言记账事实用）。 */
function memoryLedger(): {
  readonly port: MissionSettlementLedgerPort;
  readonly readAll: () => readonly MissionSettlementRecord[];
} {
  const records = new Map<string, MissionSettlementRecord>();
  return {
    port: {
      read: (missionId) => records.get(missionId) ?? null,
      record: (record) => {
        records.set(record.missionId, record);
      },
    },
    readAll: () => [...records.values()],
  };
}

/**
 * 造一台 manager：挤出阈值压到 4（生产是 100，量纲不影响语义），挤出走真路径。
 *
 * 挤出场口诀（max=4）：父任务(running) + 两子(终态) = 3 条 ⇒ 立挤场父（第 4 条）⇒
 * 拆挤场两子时 dropSettledMissions 裁到 2 ⇒ 最早收尾的两条终态子任务被挤出，父任务留下。
 */
function setup(options: { readonly settlementLedger?: MissionSettlementLedgerPort } = {}) {
  const store = createStore({ units: UNITS, characters: CHARACTERS });
  const seq = { mission: 0, notice: 0 };
  const manager: MissionManager = createMissionManager({
    store,
    maxMissions: 4,
    createId: (prefix) => `${prefix}-${++seq[prefix as 'mission' | 'notice']}`,
    ...(options.settlementLedger ? { settlementLedger: options.settlementLedger } : {}),
  });
  return { store, manager };
}

/** 立父任务并接单 ⇒ running（聚合门只挡关单，不挡开工）。 */
function runningParent(manager: MissionManager, title: string): MissionView {
  const parent = manager.createMission({ title, unitIds: [] })!;
  manager.assignMission(parent.id, ['u3']);
  expect(manager.decideMission(parent.id, 'accept')?.phase).toBe('running');
  return parent;
}

/** 拆出两条子任务（a 带单位 u1 ⇒ pending；b 无单位 ⇒ draft），返回名册顺序。 */
function decomposeChildren(
  store: CoreStore,
  manager: MissionManager,
  parentId: string
): MissionView[] {
  const outcome = manager.decomposeMission(parentId, [spec('a', { unitIds: ['u1'] }), spec('b')]);
  if (!outcome || outcome.children.length !== 2) throw new Error('拆解失败：夹具问题');
  return store.getState().missions.filter((mission) => mission.parentId === parentId);
}

/** 跑完一条子任务：draft 先指派，running → settle → awaiting_review → complete ⇒ done。 */
function finishChild(store: CoreStore, manager: MissionManager, missionId: string): void {
  const mission = store.getState().missions.find((item) => item.id === missionId)!;
  if (mission.phase === 'draft') manager.assignMission(missionId, ['u2']);
  expect(manager.decideMission(missionId, 'accept')?.phase).toBe('running');
  expect(manager.settleMission(missionId)?.phase).toBe('awaiting_review');
  expect(manager.completeMission(missionId)?.phase).toBe('done');
}

/** 父任务收尾：先落待复核（相位守门只认 awaiting_review），再显式关单。 */
function closeParent(manager: MissionManager, missionId: string): MissionView | null {
  expect(manager.settleMission(missionId)?.phase).toBe('awaiting_review');
  return manager.completeMission(missionId);
}

/** 最近一条「聚合验收未过」通知原文（pushNotice 最新在前，取第一条）。 */
function lastIncompleteNotice(store: CoreStore): string {
  const notice = store.getState().notices.filter((item) => item.text.includes('聚合验收未过'))[0];
  expect(notice).toBeDefined();
  return notice!.text;
}

beforeEach(() => {
  // 模块级登记处撤下：构造参数缺省时要测得到「没接台账」的挡门路径（不撤 = 测不到）。
  setMissionSettlementLedger(null);
});

afterEach(() => {
  setMissionSettlementLedger(null);
});

describe('挤出子任务读持久收尾台账（@since task_1797631872009_1）', () => {
  test('① 挤出 + 台账有收尾记录 ⇒ 父任务放行（复现 mission_1796617743715_1 的修复面）', () => {
    const ledger = memoryLedger();
    const { store, manager } = setup({ settlementLedger: ledger.port });

    const parent = runningParent(manager, '挤出放行父任务');
    const children = decomposeChildren(store, manager, parent.id);
    expect(children.length).toBe(2);
    for (const child of children) finishChild(store, manager, child.id);
    // 记账事实：子任务进终态这一拍各记一条（此刻父任务还没终态，不该有它的记录）。
    expect(ledger.readAll().map((record) => record.missionId).sort()).toEqual(
      children.map((child) => child.id).sort()
    );

    // 复现挤出：立挤场父 + 拆两子 ⇒ 名册顶满，最早收尾的终态子任务被真裁剪路径丢掉。
    const squeeze = runningParent(manager, '挤场任务');
    manager.decomposeMission(squeeze.id, [spec('a', { unitIds: ['u1'] }), spec('b')]);
    const afterSqueeze = store.getState().missions;
    const squeezedOut = children.filter((child) => !afterSqueeze.some((m) => m.id === child.id));
    expect(squeezedOut.length).toBe(2);
    expect(afterSqueeze.some((mission) => mission.id === parent.id)).toBe(true);

    // 关单放行：子任务已不在名册，父门凭台账收尾记录放行，且不发「聚合验收未过」通知。
    expect(closeParent(manager, parent.id)?.phase).toBe('done');
    expect(
      store.getState().notices.some((item) => item.text.includes('聚合验收未过'))
    ).toBe(false);
  });

  test('② 挤出 + 台账没有 ⇒ 仍拒绝并点名 missing（missing 不当 done）', () => {
    // 不接台账（构造参数与登记处都没有）⇒ 挤出即「缺失」⇒ 挡门路径与此前逐字一致。
    const { store, manager } = setup({});
    const parent = runningParent(manager, '台账缺席父任务');
    const children = decomposeChildren(store, manager, parent.id);
    for (const child of children) finishChild(store, manager, child.id);

    const squeeze = runningParent(manager, '挤场任务');
    manager.decomposeMission(squeeze.id, [spec('a', { unitIds: ['u1'] }), spec('b')]);
    const afterSqueeze = store.getState().missions;
    const missingChild = children.find((child) => !afterSqueeze.some((m) => m.id === child.id));
    expect(missingChild).toBeDefined();

    expect(closeParent(manager, parent.id)).toBeNull();
    expect(lastIncompleteNotice(store)).toContain(missingChild!.id);
    expect(store.getState().missions.find((mission) => mission.id === parent.id)?.phase).toBe(
      'awaiting_review'
    );
  });

  test('⑦ cancelled 收尾记录同样放行（终态词表是 done + cancelled）', () => {
    const ledger = memoryLedger();
    const { store, manager } = setup({ settlementLedger: ledger.port });
    const parent = runningParent(manager, '叫停挤出父任务');
    const children = decomposeChildren(store, manager, parent.id);
    // 两条子任务都叫停（pending / draft 都能直接 cancel ⇒ cancelled，进终态并记账）。
    for (const child of children) {
      expect(manager.cancelMission(child.id)?.phase).toBe('cancelled');
    }
    expect(ledger.readAll().every((record) => record.phase === 'cancelled')).toBe(true);

    const squeeze = runningParent(manager, '挤场任务');
    manager.decomposeMission(squeeze.id, [spec('a', { unitIds: ['u1'] }), spec('b')]);
    const afterSqueeze = store.getState().missions;
    expect(
      children.filter((child) => !afterSqueeze.some((m) => m.id === child.id)).length
    ).toBe(2);

    expect(closeParent(manager, parent.id)?.phase).toBe('done');
  });

  test('③ 名册里在办的子任务照旧挡门（台账不是跳过在办的旁门）', () => {
    const ledger = memoryLedger();
    const { store, manager } = setup({ settlementLedger: ledger.port });
    const parent = runningParent(manager, '在办挡门父任务');
    const children = decomposeChildren(store, manager, parent.id);
    // 只有 a 跑完；b 停在 draft（在办，未收尾）⇒ 就算有人乱记账，父门也必须挡。
    finishChild(store, manager, children[0]!.id);
    ledger.port.record({ missionId: children[1]!.id, phase: 'done', settledAt: 1 });

    expect(closeParent(manager, parent.id)).toBeNull();
    expect(lastIncompleteNotice(store)).toContain(children[1]!.id);
    // 假记录确实在台账里，但门只信名册：在办 ⇒ 未结算。
    expect(ledger.readAll().some((record) => record.missionId === children[1]!.id)).toBe(true);
  });
});

describe('登记处口径（@since task_1797631872009_1）', () => {
  test('④ 构造参数缺省时问登记处：登记后挤出子任务凭台账放行', () => {
    const ledger = memoryLedger();
    setMissionSettlementLedger(ledger.port);
    const { store, manager } = setup({});
    const parent = runningParent(manager, '登记处放行父任务');
    const children = decomposeChildren(store, manager, parent.id);
    for (const child of children) finishChild(store, manager, child.id);

    const squeeze = runningParent(manager, '挤场任务');
    manager.decomposeMission(squeeze.id, [spec('a', { unitIds: ['u1'] }), spec('b')]);
    const afterSqueeze = store.getState().missions;
    expect(
      children.filter((child) => !afterSqueeze.some((m) => m.id === child.id)).length
    ).toBe(2);

    expect(closeParent(manager, parent.id)?.phase).toBe('done');
  });

  test('⑤ 登记处撤下（null）回到挡门路径：模块级隔离不被上一例污染', () => {
    const { store, manager } = setup({});
    const parent = runningParent(manager, '撤下挡门父任务');
    const children = decomposeChildren(store, manager, parent.id);
    for (const child of children) finishChild(store, manager, child.id);
    const squeeze = runningParent(manager, '挤场任务');
    manager.decomposeMission(squeeze.id, [spec('a', { unitIds: ['u1'] }), spec('b')]);
    expect(closeParent(manager, parent.id)).toBeNull();
  });
});

describe('判据真伪校验（@since task_1797631872009_1）', () => {
  test('⑥ 挤出语义钉死：丢的是最早收尾的终态子任务，父任务留下', () => {
    const { store, manager } = setup({});
    const parent = runningParent(manager, '判据父任务');
    const children = decomposeChildren(store, manager, parent.id);
    for (const child of children) finishChild(store, manager, child.id);
    const squeeze = runningParent(manager, '挤场任务');
    manager.decomposeMission(squeeze.id, [spec('a', { unitIds: ['u1'] }), spec('b')]);

    const finalMissions = store.getState().missions;
    expect(children.filter((child) => finalMissions.some((m) => m.id === child.id)).length).toBe(0);
    expect(finalMissions.some((mission) => mission.id === parent.id)).toBe(true);
    expect(finalMissions.length).toBeLessThanOrEqual(4);
  });
});

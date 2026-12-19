/**
 * 单测：收尾台账惰性补种 wrapper（@since task_1797639092291_1）。
 *
 * 钉住的行为（纯内存，不碰 fs —— wrapper 本身就是纯逻辑包装）：
 *   ① 构造期无终态 ⇒ 读口零补种；state 载入（终态条进 store）后首次 read / readAll 触发一次补种；
 *   ② 补种只此一次（旗子消费后不再查 store）；record 直通底层、不触发补种；
 *   ③ 在办相位（running / draft）不构成收尾事实 ⇒ 不触发补种；
 *   ④ 构造期已有终态（组合根已传 seed）⇒ wrapper 永不补种；
 *   ⑤ 底层没有 reseed 口也不炸（只翻旗 + 通知）；
 *   ⑥ onReseed 报这次扫到的终态条数。
 */

import { createStore, type CoreStore } from '../../core/store';
import type { MissionSettlementLedgerPort, MissionSettlementRecord } from '../../core/mission/settlement';
import type { MissionView } from '../../core/types';
import type { MissionSettlementInput, MissionSettlementLedgerView } from '../services/mission-settlement-ledger';
import {
  terminalSettlementInputs,
  wrapMissionSettlementLedgerWithLazyReseed,
  type ReseedableMissionSettlementLedger,
} from '../services/mission-settlement-ledger-reseed';

function missionOf(id: string, phase: MissionView['phase']): MissionView {
  return { id, title: `编组 ${id}`, phase, unitIds: [], createdAt: 1 };
}

function loadMissions(store: CoreStore, missions: MissionView[]): void {
  store.setState((state) => ({ ...state, missions }));
}

interface FakePortHarness {
  readonly port: ReseedableMissionSettlementLedger;
  readonly reseedCalls: MissionSettlementInput[][];
  readonly records: MissionSettlementRecord[];
}

function makeFakePort(withReseed = true): FakePortHarness {
  const records: MissionSettlementRecord[] = [];
  const reseedCalls: MissionSettlementInput[][] = [];
  const upsert = (input: MissionSettlementInput): void => {
    const settledAt = input.settledAt ?? 0;
    const index = records.findIndex(
      (record) => record.missionId === input.missionId && record.phase === input.phase
    );
    if (index >= 0) records[index] = { ...records[index], settledAt };
    else records.push({ missionId: input.missionId, phase: input.phase, settledAt });
  };
  const port: ReseedableMissionSettlementLedger = {
    read(missionId: string): MissionSettlementRecord | null {
      let earliest: MissionSettlementRecord | null = null;
      for (const record of records) {
        if (record.missionId !== missionId) continue;
        if (!earliest || record.settledAt < earliest.settledAt) earliest = record;
      }
      return earliest;
    },
    readAll: () => records.slice(),
    record: (input) => upsert(input),
    ...(withReseed
      ? {
          reseed(inputs: readonly MissionSettlementInput[]): void {
            reseedCalls.push(inputs.slice());
            inputs.forEach(upsert); // 与真节点同口径：reseed 并入内存视图（只补缺键）。
          },
        }
      : {}),
  };
  return { port, reseedCalls, records };
}

describe('收尾台账 · 惰性补种 wrapper（@since task_1797639092291_1）', () => {
  it('① 构造期无终态：读口先零补种；state 载入后首次 read 触发一次', () => {
    const store = createStore();
    const harness = makeFakePort();
    let reseedCount = -1;
    const wrapped = wrapMissionSettlementLedgerWithLazyReseed({
      port: harness.port,
      store,
      onReseed: (count) => {
        reseedCount = count;
      },
    });

    expect(wrapped.read('m1')).toBeNull(); // 还没载入 ⇒ 只查不补。
    expect(harness.reseedCalls.length).toBe(0);

    loadMissions(store, [missionOf('m1', 'done')]);
    expect(wrapped.read('m1')?.phase).toBe('done'); // 问证据这一拍补种。
    expect(harness.reseedCalls.length).toBe(1);
    expect(harness.reseedCalls[0]).toEqual([{ missionId: 'm1', phase: 'done' }]);
    expect(reseedCount).toBe(1);
  });

  it('② 补种只一次；record 直通底层、不触发补种', () => {
    const store = createStore();
    const harness = makeFakePort();
    const wrapped = wrapMissionSettlementLedgerWithLazyReseed({ port: harness.port, store });

    loadMissions(store, [missionOf('m1', 'cancelled'), missionOf('m2', 'draft')]);
    // readAll 先补种再作答 ⇒ 视图里能看到刚补进去的终态（问证据这一拍放行证据）。
    expect(wrapped.readAll().map((record) => record.missionId)).toEqual(['m1']);
    expect(harness.reseedCalls.length).toBe(1);
    // 只有终态入补种清单；draft 留在 store 里不入账。
    expect(harness.reseedCalls[0]).toEqual([{ missionId: 'm1', phase: 'cancelled' }]);

    wrapped.record({ missionId: 'm-live', phase: 'done', settledAt: 9 });
    expect(harness.records.some((record) => record.missionId === 'm-live')).toBe(true);
    expect(harness.reseedCalls.length).toBe(1); // 写口不触发补种。
    expect(wrapped.read('m-nothing')).toBeNull(); // 旗子已消费 ⇒ 不再查 store。
    expect(harness.reseedCalls.length).toBe(1);
  });

  it('③ 在办相位不构成收尾事实：只有 running/draft 时不补种', () => {
    const store = createStore();
    const harness = makeFakePort();
    const wrapped = wrapMissionSettlementLedgerWithLazyReseed({ port: harness.port, store });
    loadMissions(store, [missionOf('m-r', 'running'), missionOf('m-d', 'draft')]);
    expect(wrapped.read('m-r')).toBeNull();
    expect(harness.reseedCalls.length).toBe(0);
  });

  it('④ 构造期已有终态（组合根已传 seed）⇒ wrapper 永不补种', () => {
    const store = createStore();
    loadMissions(store, [missionOf('m-old', 'done')]);
    const harness = makeFakePort();
    const wrapped = wrapMissionSettlementLedgerWithLazyReseed({ port: harness.port, store });
    loadMissions(store, [missionOf('m-old', 'done'), missionOf('m-new', 'cancelled')]);
    expect(wrapped.read('m-x')).toBeNull();
    expect(harness.reseedCalls.length).toBe(0);
  });

  it('⑤ 底层没有 reseed 口也不炸；⑥ terminalSettlementInputs 词表口径', () => {
    const store = createStore();
    const harness = makeFakePort(false);
    const wrapped = wrapMissionSettlementLedgerWithLazyReseed({ port: harness.port, store });
    loadMissions(store, [missionOf('m1', 'done'), missionOf('m2', 'cancelled'), missionOf('m3', 'running')]);
    expect(() => wrapped.read('m1')).not.toThrow();
    expect(harness.reseedCalls.length).toBe(0);

    const inputs = terminalSettlementInputs(store.getState().missions ?? []);
    expect(inputs).toEqual([
      { missionId: 'm1', phase: 'done' },
      { missionId: 'm2', phase: 'cancelled' },
    ]);
  });
});

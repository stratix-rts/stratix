/**
 * 文件职责：收尾台账的**惰性补种 wrapper**（R3 @since task_1797639092291_1）——
 *   组合根（gateway task-execution 缺省分支 / main-entry 本地直连分支）在构造期 state
 *   还没载入（missions 里没有终态条）时，把节点实现包一层：state 载入后的**首次读口**
 *   （read / readAll）发现快照里已有终态 missions 就补种一次，之后不再查。
 *
 * 背景（真机 journal 实证）：生产 boot 时序里 store 起手 missions = []，而执行环在 world
 *   恢复**之前**构造 ⇒ 构造期 seed 恒空 ⇒ 台账文件不建，旧日志却宣称「旧档终态已按当前
 *   快照回填」。修法：构造期有终态就走原 seed 路径（行为不变）；没有就由组合根如实打
 *   「等载入后补种」，并把补种推迟到真正需要台账证据的那一刻（读口）。
 *
 * 触发时机取舍（选 A —— 首次读口前置检查，不是 store.subscribe 回调）：
 *   ① 零订阅、零定时器 ⇒ 无清理义务（perf 铁律：监听器必须可清理）；
 *   ② 台账读口只被聚合关单门调用，「问证据」的那一刻正是需要放行证据的时刻；
 *      实时记账走 record 口直通底层，不受任何影响；
 *   ③ 补种本身幂等（节点 reseed 只补缺的 (missionId, phase) 键）⇒ 即便多触发也零重复行。
 *
 * 禁止事项：不 import fs / 节点实现 —— 本模块会被 main-entry 静态 import（在
 *   client-import-graph 可达图里），落盘只经 port 背后的实现；core 契约不动（read /
 *   record 签名逐字不变，wrapper 产物仍是端口 + 只读全量面）。
 *
 * @since task_1797639092291_1
 */

import { isTerminalPhase } from '../../core/mission/machine';
import type { MissionSettlementLedgerPort } from '../../core/mission/settlement';
import type { CoreStore } from '../../core/store';
import type { MissionView } from '../../core/types';

import type {
  MissionSettlementInput,
  MissionSettlementLedgerView,
} from './mission-settlement-ledger';

/** wrapper 产物形状：core 端口 + 只读全量面 —— 不加不减，core 契约逐字不动。 */
export type MissionSettlementLedgerWithLazyReseed = MissionSettlementLedgerPort &
  MissionSettlementLedgerView;

/** 可被补种的底层台账：节点实现提供 reseed；缺了就只翻旗不补（wrapper 不假设实现一定有）。
 *  用交叉类型而非 interface extends —— 端口与 View 的 read 声明风格不同（别名 vs 方法），
 *  双继承会报 TS2320；交叉语义（两签名都收 string）正是这里要的。 */
export type ReseedableMissionSettlementLedger = MissionSettlementLedgerPort &
  MissionSettlementLedgerView & {
    reseed?(inputs: readonly MissionSettlementInput[]): void;
  };

export interface WrapMissionSettlementLedgerOptions {
  /** 被包的底层台账（生产 = 节点落盘实现；单测 = 内存替身）。 */
  readonly port: ReseedableMissionSettlementLedger;
  /** 组合根同一份 store —— 补种以「此刻快照」为准，不另存 missions 引用。 */
  readonly store: CoreStore;
  /** 补种真的发生时通知一次（组合根打日志用；N = 这次扫到的终态条数）。 */
  readonly onReseed?: (count: number) => void;
}

/**
 * 快照 missions → 终态收尾事实（done / cancelled）。在办相位（running / draft 等）不是
 * 收尾证据，绝不混入 —— 补了就是假放行。
 */
export function terminalSettlementInputs(
  missions: readonly MissionView[]
): MissionSettlementInput[] {
  return missions
    .filter((mission) => isTerminalPhase(mission.phase))
    .map((mission) => ({
      missionId: mission.id,
      phase: mission.phase === 'cancelled' ? ('cancelled' as const) : ('done' as const),
    }));
}

/**
 * 把底层台账包成「state 载入后首次读口补种一次」的惰性版。构造期快照里已有终态 ⇒
 * 组合根已经把 seed 传给了底层（原路径，行为不变）⇒ wrapper 永不触发补种。
 */
export function wrapMissionSettlementLedgerWithLazyReseed(
  options: WrapMissionSettlementLedgerOptions
): MissionSettlementLedgerWithLazyReseed {
  const { port, store } = options;
  let reseeded = terminalSettlementInputs(store.getState().missions ?? []).length > 0;
  const reseedOnce = (): void => {
    if (reseeded) return;
    const inputs = terminalSettlementInputs(store.getState().missions ?? []);
    // 还没载入（终态 0 条）不消费旗子 —— 真载入发生在任意一次读口之后也补得上。
    if (inputs.length === 0) return;
    reseeded = true;
    port.reseed?.(inputs);
    options.onReseed?.(inputs.length);
  };
  return {
    read(missionId: string) {
      reseedOnce();
      return port.read(missionId);
    },
    readAll() {
      reseedOnce();
      return port.readAll();
    },
    record(input) {
      return port.record(input);
    },
  };
}

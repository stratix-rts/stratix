/**
 * 接线守卫（@since task_1797635914111_1，R2 生产接线收尾）：
 *   gateway 组合根（createServiceTaskExecution）缺省**必须**把收尾台账接上 ——
 *   上一轮（task_1797631872009_1）只交付了机制与 app 端口，组合根没人传
 *   `deps.missionSettlementLedger` ⇒ 生产台账文件不存在、存量挤出子任务仍挡门
 *   （mission_1796617743715_1 实证）。这组测试钉住三条：
 *
 *   ① 缺省即节点实现（不是 undefined）：不注入端口，聚合关单门经登记处读到的台账**在位**，
 *      `<dataDir>/mission-settlements.jsonl` 落盘产物真实存在；
 *   ② seed 回填幂等：同快照两次创建执行环，账本**零重复行**（重启口径）；
 *      且快照里早已终态的 missions 在服务创建这一拍就入了账（旧档终态回填）；
 *   ③ 显式注入优先：给了端口就用给的那份（单测 / 嵌入方换内存实现），缺省节点实现一次都不造。
 *
 * why 直接验登记处引用 + 落盘产物：组合根里少一行装配，功能就整体不存在
 *   （源码在、单测在，生产不落盘）—— 正是 task_249 首轮返修踩过的坑。
 */

import { existsSync, mkdtempSync, readFileSync, rmSync } from 'fs';
import os from 'os';
import path from 'path';

import { resetBus } from '../../../core/bus';
import { getMissionSettlementLedger, setMissionSettlementLedger } from '../../../core/mission';
import { createStore, type CoreStore } from '../../../core/store';
import { createTaskManager } from '../../../core/task';
import type { MissionView } from '../../../core/types';
import { MISSION_SETTLEMENT_FILE_NAME } from '../../../app/services/mission-settlement-ledger';
import { createNodeMissionSettlementLedger } from '../../../app/services/persistence/mission-settlement-ledger-node';
import type { TransportEvent } from '../../../app/services/cli-transport/transport';
import type { TaskTransportFactory } from '../../../app/services/task-service';
import { createServiceTaskExecution } from '../task-execution';

/** 不派真任务的 transport：执行环照常构造，收尾接线在构造拍就已发生。 */
const quietTransport: TaskTransportFactory = () => ({
  spawn: () => ({
    async *[Symbol.asyncIterator](): AsyncIterator<TransportEvent> {
      yield { type: 'done', exitCode: 0, text: '', sessionId: null };
    },
  }),
});

function ledgerLines(dataDir: string): string[] {
  const filePath = path.join(dataDir, MISSION_SETTLEMENT_FILE_NAME);
  if (!existsSync(filePath)) return [];
  return readFileSync(filePath, 'utf8').trimEnd().split('\n').filter((line) => line.length > 0);
}

function missionOf(id: string, phase: MissionView['phase']): MissionView {
  return {
    id,
    title: `编组 ${id}`,
    phase,
    unitIds: [],
    createdAt: 1,
  };
}

function makeStoreWithSettledMissions(): CoreStore {
  const store = createStore();
  store.setState((state) => ({
    ...state,
    missions: [
      missionOf('m-done-old', 'done'),
      missionOf('m-cancelled-old', 'cancelled'),
      missionOf('m-running', 'running'),
      missionOf('m-draft', 'draft'),
    ],
  }));
  return store;
}

describe('gateway 组合根 · 收尾台账生产接线（task_1797635914111_1）', () => {
  let dataDir: string;
  let stops: Array<() => void> = [];

  beforeEach(() => {
    resetBus();
    setMissionSettlementLedger(null);
    dataDir = mkdtempSync(path.join(os.tmpdir(), 'task-exec-settlement-'));
    stops = [];
  });

  afterEach(() => {
    stops.splice(0).forEach((stop) => stop());
    setMissionSettlementLedger(null);
    resetBus();
    rmSync(dataDir, { recursive: true, force: true });
  });

  it('① 缺省即节点实现：登记处在位、读口可查、<dataDir>/mission-settlements.jsonl 已创建', () => {
    const store = makeStoreWithSettledMissions();
    const manager = createTaskManager({ store });
    const service = createServiceTaskExecution({ store, taskManager: manager, dataDir, createTransport: quietTransport });
    stops.push(service.start());

    const registered = getMissionSettlementLedger();
    expect(registered).not.toBeNull();
    // 落盘产物真实存在（不是「只定义未接线」—— 正是上一轮生产欠的那一行）。
    expect(existsSync(path.join(dataDir, MISSION_SETTLEMENT_FILE_NAME))).toBe(true);
    // 经登记处的写口立即落行（端口就是落盘实现）。
    registered!.record({ missionId: 'm-live', phase: 'done', settledAt: 1234 });
    const lines = ledgerLines(dataDir);
    expect(lines.some((line) => JSON.parse(line).missionId === 'm-live')).toBe(true);
    expect(registered!.read('m-live')?.phase).toBe('done');
  });

  it('② seed 回填：快照里早已终态的 missions 创建这一拍就入账；在办的不入', () => {
    const store = makeStoreWithSettledMissions();
    const manager = createTaskManager({ store });
    const service = createServiceTaskExecution({ store, taskManager: manager, dataDir, createTransport: quietTransport });
    stops.push(service.start());

    const registered = getMissionSettlementLedger()!;
    expect(registered.read('m-done-old')?.phase).toBe('done');
    expect(registered.read('m-cancelled-old')?.phase).toBe('cancelled');
    // 在办（running / draft）不是收尾事实 —— 绝不回填（回填了就是假放行证据）。
    expect(registered.read('m-running')).toBeNull();
    expect(registered.read('m-draft')).toBeNull();
    // 台账恰好两行：done + cancelled 各一条，没有多余的。
    expect(ledgerLines(dataDir).length).toBe(2);
  });

  it('②b seed 幂等：同快照两次创建执行环（模拟重启），账本零重复行', () => {
    const store = makeStoreWithSettledMissions();
    const manager = createTaskManager({ store });

    const first = createServiceTaskExecution({ store, taskManager: manager, dataDir, createTransport: quietTransport });
    stops.push(first.start());
    expect(ledgerLines(dataDir).length).toBe(2);
    stops.splice(0).forEach((stop) => stop());

    // 第二次创建（同一 dataDir + 同一快照）⇒ 已有的键不重复追加。
    const second = createServiceTaskExecution({ store, taskManager: manager, dataDir, createTransport: quietTransport });
    stops.push(second.start());
    expect(getMissionSettlementLedger()).not.toBeNull();
    expect(ledgerLines(dataDir).length).toBe(2);
    const ids = ledgerLines(dataDir).map((line) => JSON.parse(line).missionId).sort();
    expect(ids).toEqual(['m-cancelled-old', 'm-done-old']);
  });

  it('③ 显式注入优先：给了端口就用给的那份，缺省节点实现不落盘', () => {
    const store = makeStoreWithSettledMissions();
    const manager = createTaskManager({ store });
    const memory = createNodeMissionSettlementLedger({ dataDir: path.join(dataDir, 'unused'), now: () => 42 });
    const service = createServiceTaskExecution({
      store,
      taskManager: manager,
      dataDir,
      createTransport: quietTransport,
      missionSettlementLedger: memory,
    });
    stops.push(service.start());

    expect(getMissionSettlementLedger()).toBe(memory);
    // 显式注入的账本写它的目录；缺省落盘路径没有被写（不偷偷换、也不双写）。
    expect(existsSync(path.join(dataDir, MISSION_SETTLEMENT_FILE_NAME))).toBe(false);
    memory.record({ missionId: 'm-injected', phase: 'cancelled', settledAt: 7 });
    expect(memory.read('m-injected')?.settledAt).toBe(7);
    expect(getMissionSettlementLedger()!.read('m-injected')?.phase).toBe('cancelled');
  });

  // —— R3（@since task_1797639092291_1）：空 boot 诚实化 + state 载入后惰性补种 ——

  it('④ 空 boot 诚实化：state 未载入 ⇒ 不落文件、日志不说「已回填」而说「等载入后补种」', () => {
    const store = createStore(); // 生产 boot 口径：missions 起手就是空。
    const manager = createTaskManager({ store });
    const logs: string[] = [];
    const service = createServiceTaskExecution({
      store,
      taskManager: manager,
      dataDir,
      createTransport: quietTransport,
      logger: (line) => logs.push(line),
    });
    stops.push(service.start());

    // 不落文件（构造期没有收尾事实可写 —— 写了就是编造）。
    expect(existsSync(path.join(dataDir, MISSION_SETTLEMENT_FILE_NAME))).toBe(false);
    // 日志如实：接线说了，回填没说；补种去向说清了。
    const wiringLog = logs.find((line) => line.includes('收尾台账已接线'));
    expect(wiringLog).toBeDefined();
    expect(wiringLog).toContain('构造期快照未载入');
    expect(wiringLog).toContain('等载入后补种');
    expect(logs.some((line) => line.includes('旧档终态已按当前快照回填'))).toBe(false);
  });

  it('⑤ state 载入后首次读口触发补种：台账文件出现且含在场终态 mission；在办的不入', () => {
    const store = createStore();
    const manager = createTaskManager({ store });
    const service = createServiceTaskExecution({ store, taskManager: manager, dataDir, createTransport: quietTransport });
    stops.push(service.start());
    expect(existsSync(path.join(dataDir, MISSION_SETTLEMENT_FILE_NAME))).toBe(false);

    // 模拟 world 恢复（boot.ts 的 restoreWorldFromSnapshot 之后）：终态 + 在办一起进 store。
    store.setState((state) => ({
      ...state,
      missions: [missionOf('m-boot-done', 'done'), missionOf('m-boot-running', 'running')],
    }));

    const registered = getMissionSettlementLedger()!;
    // 聚合关单门正是这样问证据的 —— 问的这一拍补种发生。
    expect(registered.read('m-boot-done')?.phase).toBe('done');
    expect(existsSync(path.join(dataDir, MISSION_SETTLEMENT_FILE_NAME))).toBe(true);
    const ids = ledgerLines(dataDir).map((line) => JSON.parse(line).missionId);
    expect(ids).toEqual(['m-boot-done']);
    // 在办（running）不是收尾事实 —— 补种绝不混入。
    expect(registered.read('m-boot-running')).toBeNull();
  });

  it('⑥ 补种幂等：重复读口 / 重启再创建都零重复行', () => {
    const store = createStore();
    const manager = createTaskManager({ store });
    const first = createServiceTaskExecution({ store, taskManager: manager, dataDir, createTransport: quietTransport });
    stops.push(first.start());
    store.setState((state) => ({
      ...state,
      missions: [missionOf('m-boot-done', 'done'), missionOf('m-boot-cancelled', 'cancelled')],
    }));
    const registered = getMissionSettlementLedger()!;
    expect(registered.read('m-boot-done')).not.toBeNull();
    // 首次补种把**此刻在场**的终态一并补齐（done + cancelled），不是只补被问的那一条。
    expect(ledgerLines(dataDir).length).toBe(2);

    // 重复读口：旗子已消费 ⇒ 不再补种，行数不变（仍 2 条；read 不添行）。
    expect(registered.read('m-boot-done')).not.toBeNull();
    expect(registered.read('m-boot-cancelled')).not.toBeNull();
    expect(ledgerLines(dataDir).length).toBe(2);

    // 重启口径：state 已载入时再创建执行环 ⇒ 构造期 seed 路径只补缺键，零重复行。
    stops.splice(0).forEach((stop) => stop());
    setMissionSettlementLedger(null);
    const second = createServiceTaskExecution({ store, taskManager: manager, dataDir, createTransport: quietTransport });
    stops.push(second.start());
    expect(ledgerLines(dataDir).length).toBe(2);
    const ids = ledgerLines(dataDir).map((line) => JSON.parse(line).missionId).sort();
    expect(ids).toEqual(['m-boot-cancelled', 'm-boot-done']);
  });
});

/**
 * 接线单测：createTaskService 把组合根注入的收尾台账端口登记进 core（@since task_1797631872009_1）。
 *
 * 钉住的三条：
 *   ① 注入 missionSettlementLedger ⇒ core 侧 getMissionSettlementLedger() 拿到的**就是这个端口**
 *      （同一引用）：经登记处记账立即落盘（端口 = Node 落盘实现），读口同一份内存视图；
 *   ② seed 回填是**工厂职责**：组合根创建账本时给 seed ⇒ 旧终态入账、已有键不重复（重启幂等）；
 *   ③ 不注入（渲染侧 / 大多数单测宿主）⇒ 不登记 ⇒ 行为与此前逐字一致。
 *
 * why 端口注入而不是 dataDir：task-service 进渲染 bundle，node 落盘实现的 fs/path 静态 import
 *   会连坐渲染产物（client-import-graph 守卫钉死）—— 创建归组合根（Node 侧），服务只登记。
 */

import fs from 'fs';
import os from 'os';
import path from 'path';

import { getMissionSettlementLedger, setMissionSettlementLedger } from '../../core/mission';
import { createStore } from '../../core/store';
import { createTaskManager } from '../../core/task';
import { createTaskService } from '../services/task-service';
import { MISSION_SETTLEMENT_FILE_NAME } from '../services/mission-settlement-ledger';
import { createNodeMissionSettlementLedger } from '../services/persistence/mission-settlement-ledger-node';

function makeDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

/** 最小 deps：不派真任务，只走到 createTaskService 的登记路径（service 不 start，无定时器要收）。 */
function minimalDeps() {
  const store = createStore();
  return {
    getState: () => store.getState(),
    taskManager: createTaskManager({ store }),
    createTransport: (() => {
      throw new Error('接线测试不派真任务');
    }) as never,
  };
}

describe('createTaskService · 收尾台账接线（@since task_1797631872009_1）', () => {
  let dataDir: string;

  beforeEach(() => {
    setMissionSettlementLedger(null);
    dataDir = makeDir('mission-settlement-wiring-');
  });

  afterEach(() => {
    setMissionSettlementLedger(null);
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it('① 注入端口 ⇒ 登记处拿到同一引用；经登记处记账立即落盘', () => {
    const ledger = createNodeMissionSettlementLedger({ dataDir });
    createTaskService({ ...minimalDeps(), missionSettlementLedger: ledger });

    const registered = getMissionSettlementLedger();
    expect(registered).toBe(ledger); // 同一引用 —— 不是包了一层的第二份
    // 写口：经登记处记账 ⇒ 立刻落一行（端口就是落盘实现）。
    registered!.record({ missionId: 'm1', phase: 'done', settledAt: 1234 });
    const lines = fs
      .readFileSync(path.join(dataDir, MISSION_SETTLEMENT_FILE_NAME), 'utf8')
      .trimEnd()
      .split('\n');
    expect(lines.length).toBe(1);
    expect(JSON.parse(lines[0]!)).toEqual({ v: 1, missionId: 'm1', phase: 'done', settledAt: 1234 });
    // 读口：同一份实现，内存视图立即可查。
    expect(registered!.read('m1')?.phase).toBe('done');
  });

  it('② seed 回填是工厂职责：组合根创建时给 seed ⇒ 旧终态入账；重启（同档同 seed）不重复追加', () => {
    const seed = [
      { missionId: 'old-1', phase: 'done' as const },
      { missionId: 'old-2', phase: 'cancelled' as const },
    ];
    const first = createNodeMissionSettlementLedger({ dataDir, seed });
    createTaskService({ ...minimalDeps(), missionSettlementLedger: first });
    expect(getMissionSettlementLedger()!.read('old-1')?.phase).toBe('done');
    expect(getMissionSettlementLedger()!.read('old-2')?.phase).toBe('cancelled');
    expect(fs.readFileSync(path.join(dataDir, MISSION_SETTLEMENT_FILE_NAME), 'utf8').trimEnd().split('\n').length).toBe(2);

    // 重启：新账本（同一 dataDir + 同一 seed —— 快照每次启动都一样）⇒ 已有的键不重复追加。
    const second = createNodeMissionSettlementLedger({ dataDir, seed });
    createTaskService({ ...minimalDeps(), missionSettlementLedger: second });
    expect(getMissionSettlementLedger()).toBe(second);
    expect(fs.readFileSync(path.join(dataDir, MISSION_SETTLEMENT_FILE_NAME), 'utf8').trimEnd().split('\n').length).toBe(2);
  });

  it('③ 不注入端口 ⇒ 不登记：登记处保持空，行为与此前逐字一致', () => {
    createTaskService(minimalDeps());
    expect(getMissionSettlementLedger()).toBeNull();
    expect(fs.existsSync(path.join(dataDir, MISSION_SETTLEMENT_FILE_NAME))).toBe(false);
  });
});

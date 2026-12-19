/**
 * 文件职责：**孤儿 shell 台账 + 回收/标注例程**的自动化断言（@since task_1797645446676_17）。
 *
 * 覆盖三条验收口径（SPEC A2）：
 *   ① **回收路径**：注入 2 个**永不退出**的孤儿 shell（真进程 `sleep 600`，detached）——
 *      结算后两条都被回收，且**进程确实不再存活**（机器校验，不看模型自述）。
 *   ② **标注路径**：收不掉的孤儿（信号发不出去 / 发了也不死）—— **显式标注「非任务活动」**，
 *      绝不写成「已回收」。
 *   ③ **终态保真**：结算出残留活动之后，任务的**状态行仍显示终态**（不回退成等待/进行中）——
 *      「端到端」一段把**真实拉起的孤儿进程**经台账结算、附注直喂状态行投影串成一条链
 *      （不手写附注 —— 那是断链的自证）。
 *
 * 纪律：
 *   - 只杀**本测试自己拉起**的 pid（按 pid 点名，不按进程名 / 端口泛杀）；
 *   - 收尾（afterEach）把自己的 pid 扫干净 —— 不留残留。
 */

import { spawn, spawnSync } from 'child_process';

import {
  createOrphanShellRoutine,
  createTaskShellLedger,
  defaultShellProcessOps,
  listDescendantPids,
  SHELL_REASON_NOT_SIGNALABLE,
  SHELL_REASON_SURVIVED,
  SHELL_REASON_TERMINATED,
  type ShellProcessOps,
} from '../services/task-shell-ledger';
import { resolveTaskStatusLine } from '../../hud/panels/task-status-line';

const hasSleep = (): boolean => {
  try {
    return spawnSync('sleep', ['0'], { stdio: 'ignore' }).status === 0;
  } catch {
    return false;
  }
};

/** 本测试拉起的所有 pid（收尾时点名清理）。 */
const spawnedPids: number[] = [];

/** 拉起一个**永不退出**的孤儿进程（detached + 脱离 stdio ⇒ 它的存活不依赖本进程）。 */
function spawnNeverExitingOrphan(): number {
  const child = spawn('sleep', ['600'], { detached: true, stdio: 'ignore' });
  child.unref();
  const pid = child.pid as number;
  spawnedPids.push(pid);
  return pid;
}

/** 该 pid 此刻是否还活着（真 /proc 口径 —— 与生产同一条路）。 */
function alive(pid: number): boolean {
  return defaultShellProcessOps.isAlive(pid);
}

function killIfAlive(pid: number): void {
  if (!alive(pid)) return;
  try {
    process.kill(pid, 'SIGKILL');
  } catch {
    // 已经不在了 —— 无所谓。
  }
}

afterEach(() => {
  while (spawnedPids.length > 0) {
    const pid = spawnedPids.pop() as number;
    killIfAlive(pid);
  }
});

describe('task-shell-ledger · 回收路径', () => {
  const describeIfSleep = hasSleep() ? describe : describe.skip;

  describeIfSleep('注入 2 个永不退出的孤儿 shell', () => {
    it('两条都被回收，且进程确实不再存活', async () => {
      const first = spawnNeverExitingOrphan();
      const second = spawnNeverExitingOrphan();
      // 前置：两条都真的活着（否则本用例测的不是「永不退出」）。
      expect(alive(first)).toBe(true);
      expect(alive(second)).toBe(true);

      const ledger = createTaskShellLedger({ termGraceMs: 500, killGraceMs: 500 });
      expect(ledger.track('task_orphan', [{ pid: first }, { pid: second }])).toBe(2);
      expect(ledger.trackedCount('task_orphan')).toBe(2);

      const settlement = await ledger.settle('task_orphan');

      expect(settlement.reclaimed.map((item) => item.pid)).toEqual([first, second]);
      expect(settlement.reclaimed.every((item) => item.reason === SHELL_REASON_TERMINATED)).toBe(true);
      expect(settlement.nonTaskActivity).toEqual([]);
      // 机器校验：进程真的没了（不看返回值就信 —— 那只是自述）。
      expect(alive(first)).toBe(false);
      expect(alive(second)).toBe(false);
      // 结算后附注可读（供状态行拼装）。
      expect(ledger.annotationFor('task_orphan')).toEqual({ reclaimed: 2, nonTaskActivity: 0 });
    });

    it('结算即出账：同一批残留只结算一次', async () => {
      const pid = spawnNeverExitingOrphan();
      const ledger = createTaskShellLedger({ termGraceMs: 500 });
      ledger.track('task_once', [{ pid }]);
      const first = await ledger.settle('task_once');
      const second = await ledger.settle('task_once');
      expect(first.reclaimed).toHaveLength(1);
      expect(second.reclaimed).toHaveLength(0);
      expect(second.nonTaskActivity).toHaveLength(0);
      expect(ledger.trackedCount('task_once')).toBe(0);
    });
  });
});

describe('task-shell-ledger · 端到端（真实孤儿 ⇒ 状态行不回退）', () => {
  const describeIfSleep = hasSleep() ? describe : describe.skip;

  describeIfSleep('注入 2 个永不退出的孤儿 shell，任务落终态后状态行仍显示终态', () => {
    it('收不掉 ⇒ 显式标注「非任务活动」，状态行仍不回退成等待/进行中', async () => {
      const first = spawnNeverExitingOrphan();
      const second = spawnNeverExitingOrphan();
      expect(alive(first)).toBe(true);
      expect(alive(second)).toBe(true);

      // 探活走真 /proc，信号发不出去（模拟无权限）⇒ 走「标注」路径。
      const ops: ShellProcessOps = {
        isAlive: (pid) => defaultShellProcessOps.isAlive(pid),
        signal: () => false,
      };
      const ledger = createTaskShellLedger({ ops });
      ledger.track('task_chain', [{ pid: first }, { pid: second }]);

      const settlement = await ledger.settle('task_chain');
      expect(settlement.reclaimed).toEqual([]);
      expect(settlement.nonTaskActivity).toHaveLength(2);

      // 附注直接喂给状态行投影（不手写附注 —— 走真实链路）。
      const line = resolveTaskStatusLine({
        status: 'completed',
        label: '已完成',
        shells: ledger.annotationFor('task_chain'),
      });
      expect(line.terminal).toBe(true);
      expect(line.baseLabel).toBe('已完成');
      expect(line.label.startsWith('已完成')).toBe(true);
      expect(line.label).not.toContain('进行中');
      expect(line.label).not.toContain('待完成');
      expect(line.note).toBe('非任务活动 ×2');
      // 孤儿确实还活着（收不掉的事实），状态行也没因此回退。
      expect(alive(first)).toBe(true);
      expect(alive(second)).toBe(true);
    });

    it('收得掉 ⇒ 附注写「已回收残留进程 ×2」，状态行同样不回退', async () => {
      const first = spawnNeverExitingOrphan();
      const second = spawnNeverExitingOrphan();
      const ledger = createTaskShellLedger({ termGraceMs: 500, killGraceMs: 500 });
      ledger.track('task_chain_ok', [{ pid: first }, { pid: second }]);

      const settlement = await ledger.settle('task_chain_ok');
      expect(settlement.reclaimed).toHaveLength(2);

      const line = resolveTaskStatusLine({
        status: 'failed',
        label: '已失败',
        shells: ledger.annotationFor('task_chain_ok'),
      });
      expect(line.terminal).toBe(true);
      expect(line.label.startsWith('已失败')).toBe(true);
      expect(line.note).toBe('已回收残留进程 ×2');
      expect(alive(first)).toBe(false);
      expect(alive(second)).toBe(false);
    });
  });
});

describe('task-shell-ledger · 标注路径（非任务活动）', () => {
  it('信号发不出去 ⇒ 显式标注「非任务活动」，不写「已回收」', async () => {
    const ops: ShellProcessOps = {
      isAlive: () => true,
      signal: () => false,
    };
    const ledger = createTaskShellLedger({ ops });
    ledger.track('task_noperm', [{ pid: 4242 }, { pid: 4243 }]);

    const settlement = await ledger.settle('task_noperm');

    expect(settlement.reclaimed).toEqual([]);
    expect(settlement.nonTaskActivity.map((item) => item.pid)).toEqual([4242, 4243]);
    expect(settlement.nonTaskActivity.every((item) => item.reason === SHELL_REASON_NOT_SIGNALABLE)).toBe(true);
    expect(ledger.annotationFor('task_noperm')).toEqual({ reclaimed: 0, nonTaskActivity: 2 });
  });

  it('TERM/KILL 都发了仍不死 ⇒ 显式标注「非任务活动」', async () => {
    const ops: ShellProcessOps = {
      isAlive: () => true,
      signal: () => true,
    };
    const ledger = createTaskShellLedger({ ops, termGraceMs: 0, killGraceMs: 0 });
    ledger.track('task_stubborn', [{ pid: 5150 }]);

    const settlement = await ledger.settle('task_stubborn');

    expect(settlement.reclaimed).toEqual([]);
    expect(settlement.nonTaskActivity).toHaveLength(1);
    expect(settlement.nonTaskActivity[0].reason).toBe(SHELL_REASON_SURVIVED);
    expect(ledger.annotationFor('task_stubborn')).toEqual({ reclaimed: 0, nonTaskActivity: 1 });
  });

  it('显式标注口：调用方已知的非本任务进程只标注、不动刀', () => {
    const ledger = createTaskShellLedger();
    expect(ledger.annotateNonTaskActivity('task_other', [{ pid: 7001 }, { pid: 7002 }], 'not_ours')).toBe(2);
    expect(ledger.annotationFor('task_other')).toEqual({ reclaimed: 0, nonTaskActivity: 2 });
    // 标注 ≠ 回收：被标注的进程**不进**回收名册（结算时不会去杀「不是我们的」进程）。
    expect(ledger.trackedCount('task_other')).toBe(0);
  });

  it('附注按 TTL 过期：过期后不再进状态行', async () => {
    let clock = 1_000;
    const ledger = createTaskShellLedger({ now: () => clock, annotationTtlMs: 100 });
    ledger.annotateNonTaskActivity('task_ttl', [{ pid: 8001 }], 'not_ours');
    expect(ledger.annotationFor('task_ttl')).not.toBeNull();
    clock += 200;
    expect(ledger.annotationFor('task_ttl')).toBeNull();
  });
});

describe('task-shell-ledger · 有界', () => {
  it('单任务登记条数封顶：超出部分丢弃并记账', async () => {
    const ops: ShellProcessOps = { isAlive: () => true, signal: () => false };
    const ledger = createTaskShellLedger({ ops, maxShellsPerTask: 2 });
    const tracked = ledger.track('task_bounded', [{ pid: 1 }, { pid: 2 }, { pid: 3 }, { pid: 4 }]);
    expect(tracked).toBe(2);
    expect(ledger.trackedCount('task_bounded')).toBe(2);

    const settlement = await ledger.settle('task_bounded');
    expect(settlement.dropped).toBe(2);
    expect(settlement.nonTaskActivity).toHaveLength(2);
  });

  it('台账任务条数封顶：超出后淘汰最老的一条', () => {
    const ledger = createTaskShellLedger({ maxTasks: 2 });
    ledger.track('task_a', [{ pid: 1 }]);
    ledger.track('task_b', [{ pid: 2 }]);
    ledger.track('task_c', [{ pid: 3 }]);
    expect(ledger.pendingTaskIds()).toEqual(['task_b', 'task_c']);
  });
});

describe('task-shell-ledger · 回收例程', () => {
  it('在办任务登记后代进程、终态任务结算残留', async () => {
    const ops: ShellProcessOps = { isAlive: () => true, signal: () => false };
    const ledger = createTaskShellLedger({ ops });
    // 上一轮巡检时这条任务还在办 ⇒ 后代已登记进台账；现在它落终态 ⇒ 本轮结算。
    ledger.track('task_done', [{ pid: 201 }, { pid: 202 }]);
    const routine = createOrphanShellRoutine({
      ledger,
      listInFlightWorkers: () => [{ taskId: 'task_running', rootPid: 100 }],
      listSettledTasks: () => ['task_done'],
      listDescendants: (rootPid) => (rootPid === 100 ? [101, 102] : []),
    });

    const report = await routine.sweepOnce();

    expect(report.tracked).toBe(2);
    expect(report.settled).toBe(1);
    expect(report.reclaimed).toBe(0);
    expect(report.nonTaskActivity).toBe(2);
    expect(ledger.annotationFor('task_done')).toEqual({ reclaimed: 0, nonTaskActivity: 2 });
  });

  it('后代清单取自 /proc 的 ppid 树（读不到 ⇒ 空表，不编造）', () => {
    expect(listDescendantPids(0)).toEqual([]);
    expect(listDescendantPids(-1)).toEqual([]);
    // 自己的 pid 不是别人的祖先 ⇒ 空名单（防环 + 防误收）。
    expect(listDescendantPids(process.pid)).not.toContain(process.pid);
  });
});

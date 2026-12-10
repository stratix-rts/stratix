/**
 * 文件职责：调度泵的组合根接线（StratixService · SAC B05）单测 —— 验四层接线：
 *   ① 没接 `dispatchPump` ⇒ `dispatchPump` 为 null（缺省即缺省）；
 *   ② 接了 `dispatchPump` 但没接任务执行环 ⇒ 泵不起、如实告警（泵签的票要在执行环的票台里才认）；
 *   ③ 接了执行环 + 泵 ⇒ 泵在本进程跑、租约落在执行环的数据目录、stop 停泵并释放租约；
 *   ④ 端到端：泵按数据目录里的登记表（A0）与策略（A2）给排队中的拉取式任务签票，
 *      worker 拿这张票来认领 —— A1 的真认领入口（同一个 taskService 实例的票台）认。
 * 输入：真临时目录 + 真 boot（createStratixService）+ 只记录的假唤醒端口（不调真 CLI、不起真 worker）。
 * 输出：jest 断言。
 */

import fs from 'fs';
import path from 'path';

import { parseCapabilityRecord } from '../../../core/capability';
import { LEADER_LEASE_FILE } from '../../../core/dispatch';
import { defaultPolicy, type DispatchPolicy } from '../../../core/dispatch-policy';
import { resetBus } from '../../../core/bus';
import { createStore } from '../../../core/store';
import { PULL_TASK_UNASSIGNED_CHARACTER_ID } from '../../../core/types';

import type { TaskTransportFactory } from '../../../app/services/task-service';
import { createDispatchPolicyService } from '../../../app/services/dispatch-policy-service';
import { createNodeCapabilityStore } from '../../../app/services/persistence/capability-store';
import type { IssuedWakeTicket } from '../../../core/task';
import type { WakePlan } from '../../../core/dispatch';

import { createStratixService } from '../stratix-service';

/** 临时根落在真正的系统 `/tmp`，不用 `os.tmpdir()`（同 boot-requeue-on-boot.test.ts：TMPDIR 可能被指进别的 git 工作区）。 */
const SYSTEM_TMP_ROOT = '/tmp';
/** 一个很大的节拍：测试里只手动触发（service.dispatchPump.tick()），不等定时器。 */
const NEVER_MS = 1_000_000_000;

/** 假 transport 工厂：拉取式任务不走旧的出队环，这里永远不会被调到；给个空的即可。 */
const idleTransport: TaskTransportFactory = () => {
  throw new Error('夹具前置不成立：泵测试里不该有人 spawn CLI');
};

function tempDir(): string {
  return fs.mkdtempSync(path.join(SYSTEM_TMP_ROOT, 'stratix-dispatch-pump-wiring-'));
}

describe('调度泵接线（StratixService · SAC B05）', () => {
  let root: string;
  beforeEach(() => {
    root = tempDir();
  });
  afterEach(() => {
    resetBus();
    fs.rmSync(root, { recursive: true, force: true });
  });

  test('没接 dispatchPump ⇒ dispatchPump 为 null（缺省即缺省）', () => {
    const service = createStratixService({ store: createStore() });
    expect(service.dispatchPump).toBeNull();
    expect(service.taskService).toBeNull();
    service.stop();
  });

  test('接了 dispatchPump 但没接任务执行环 ⇒ 泵不起，如实告警', () => {
    const warns: string[] = [];
    const service = createStratixService({
      store: createStore(),
      dispatchPump: { dataDir: root },
      logger: (line) => warns.push(line),
    });
    expect(service.dispatchPump).toBeNull();
    expect(warns).toContain('[Stratix][service] 接了调度泵但没接任务执行环：泵没有启动（它签的票要在执行环的票台里才认）');
    service.stop();
  });

  test('接了执行环 + 泵 ⇒ 泵在本进程跑（数据目录缺省取执行环的）；stop 停泵并释放租约', async () => {
    const service = createStratixService({
      store: createStore(),
      taskExecution: { createTransport: idleTransport, dataDir: root },
      dispatchPump: { intervalMs: NEVER_MS },
    });
    try {
      const pump = service.dispatchPump;
      if (pump === null) throw new Error('夹具前置不成立：泵没起来');
      expect(pump.snapshot()).toMatchObject({ running: true, intervalMs: NEVER_MS, leader: false, ticks: 0 });
      const report = await pump.tick();
      expect(report).toMatchObject({ leader: true, lease: 'create' });
      expect(fs.existsSync(path.join(root, LEADER_LEASE_FILE))).toBe(true);
    } finally {
      service.stop();
    }
    const pump = service.dispatchPump;
    if (pump === null) throw new Error('夹具前置不成立：泵没起来');
    expect(pump.snapshot().running).toBe(false);
    expect(fs.existsSync(path.join(root, LEADER_LEASE_FILE))).toBe(false);
  });

  test('端到端：泵按数据目录里的登记表与策略给排队中的拉取式任务签票；worker 拿票来认领，A1 的真认领入口认', async () => {
    createNodeCapabilityStore({ dataDir: root }).save({
      records: [
        parseCapabilityRecord({
          key: 'openclaw+mini',
          runtime: 'openclaw',
          model: 'mini',
          competence: { code: 'medium', docs: 'medium', ui: 'medium', analysis: 'medium' },
          pool: 'mini',
        }) ?? unreachable(),
      ],
    });
    const policy: DispatchPolicy = {
      ...defaultPolicy(),
      pools: { mini: { modelFamilies: ['mini'], concurrency: 1 } },
      priority: { default: ['mini'], byKind: {} },
    };
    createDispatchPolicyService({ dataDir: root }).set(policy, { actor: 'test', reason: '接一个池' });
    const wakes: { plan: WakePlan; ticket: IssuedWakeTicket }[] = [];
    const service = createStratixService({
      store: createStore(),
      taskExecution: { createTransport: idleTransport, dataDir: root },
      dispatchPump: { wake: (plan, ticket) => void wakes.push({ plan, ticket }) },
    });
    try {
      const pump = service.dispatchPump;
      const taskService = service.taskService;
      if (pump === null || taskService === null) throw new Error('夹具前置不成立：泵或执行环没起来');

      // 入队一条拉取式任务（A1 的入队口：source = pull ⇒ 进待领池，不走旧的出队环）。
      const queued = service.task.assignTask({
        characterId: PULL_TASK_UNASSIGNED_CHARACTER_ID,
        prompt: '# 拉取式任务\n\n正文',
        source: 'pull',
        labels: { kind: 'code' },
      });
      if (queued === null) throw new Error('夹具前置不成立：入队被拒');

      // 泵一拍：按登记表给这条任务签一张票（mini 只有一个并发位）。
      const report = await pump.tick();
      expect(report?.plans.map((entry) => [entry.plan.taskId, entry.plan.worker.id])).toEqual([[queued.id, 'openclaw+mini#0']]);
      expect(wakes).toHaveLength(1);

      // worker 拿这张票来认领：身份来自票，走的是同一个 taskService 实例的票台。
      const outcome = await taskService.claimPullTask({ wakeTicket: wakes[0].ticket.secret });
      expect(outcome).toMatchObject({ ok: true, receipt: { task_id: queued.id, worker_id: 'openclaw+mini#0' } });
      const claimed = service.store.getState().tasks?.find((item) => item.id === queued.id);
      expect(claimed).toMatchObject({ status: 'running', claim: { workerId: 'openclaw+mini#0', wakeTicketId: wakes[0].ticket.id } });

      // 在办占着 mini 唯一的并发位 ⇒ 后面排队的任务这一拍不派（池满）。
      const second = service.task.assignTask({
        characterId: PULL_TASK_UNASSIGNED_CHARACTER_ID,
        prompt: '# 第二条\n\n正文',
        source: 'pull',
        labels: { kind: 'code' },
      });
      if (second === null) throw new Error('夹具前置不成立：入队被拒');
      const next = await pump.tick();
      expect(next?.decision).toMatchObject({ queued: 1, plans: 0, candidates: 0 });
      expect(wakes).toHaveLength(1);
    } finally {
      service.stop();
    }
  });
});

function unreachable(): never {
  throw new Error('夹具记录不合法');
}

/**
 * 单测：补授权受理联动墙钟续期的续期量口径（@since task_1798167182871_1 · mission_1798081877280_37 R1）。
 *
 * 事故（task_1798078110915_12）：11:05:15 父会话 steer 补授权受理 ⇒ 补授权只改合同**不刷新墙钟**
 *   ⇒ 11:08:31 墙钟到点杀进程（扩域后只剩 3.5 分钟）⇒ 「批了也做不完」。
 *
 * 权威实现 = task-service 的 `renewTaskTimeoutAfterPathAuthorization`
 *   （续期量口径的唯一事实源；内部走既有 `extendTaskTimeout` ⇒ 同一拍绝对到期时刻 + 在飞轮次重排）。
 *
 * 口径钉死（验收单①）：
 *   ① **下限口径**：续期量 = max(既有 timeout-ms, 已开工墙钟消耗) ⇒ 受理那一刻起至少还有
 *      一个完整合同预算（新到期时刻 ≥ 受理时刻 + 既有 timeout-ms）；
 *   ② **上限夹紧**：既有 timeout-ms 超过单次延长上限时按上限续，并标 `clamped`（不假装给满）；
 *   ③ **只认 running**：非 running / 无硬超时 / 幽灵 id 三档拒收，失败面装进 code 不抛；
 *   ④ **端口登记处**：执行环按 store 实例自登记续期口（补授权受理面没有执行环实例，只能按 store 认人）。
 */

import { resetBus } from '../../../core/bus';
import { createStore, type CoreStore } from '../../../core/store';
import { createTaskManager, type TaskManager } from '../../../core/task';
import type { CharacterTask } from '../../../core/types';
import {
  createTaskService,
  MAX_TASK_TIMEOUT_EXTENSION_MS,
  type TaskTimeoutExtendAuditEntry,
} from '../task-service';
import {
  resolveTaskTimeoutRenewalPort,
  type TaskTimeoutRenewalOutcome,
} from '../task-timeout-renewal-port';
import { createClaudeAdapter } from '../cli-transport/adapters/claude';
import { createCliTransport } from '../cli-transport/runtime';
import { createFakeProcessFactory } from '../../__tests__/helpers/fake-process';

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(predicate: () => boolean, timeoutMs = 4000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('waitFor 超时');
    await delay(10);
  }
}

interface Harness {
  readonly fake: ReturnType<typeof createFakeProcessFactory>;
  readonly store: CoreStore;
  readonly manager: TaskManager;
  readonly service: ReturnType<typeof createTaskService>;
  readonly audits: TaskTimeoutExtendAuditEntry[];
  readonly taskById: (taskId: string) => CharacterTask | undefined;
  readonly patchTask: (taskId: string, patch: Partial<CharacterTask>) => void;
  readonly stop: () => void;
}

/** 服务级夹具：假 transport + 单角色 store + manager + service（与 task-timeout-extension 同源）。 */
function buildHarness(characterId: string): Harness {
  resetBus();
  const fake = createFakeProcessFactory({ autoClose: false, pid: 424272 });
  const transport = createCliTransport(createClaudeAdapter(), { factory: fake.factory });
  const store = createStore();
  store.setState((state) => ({
    ...state,
    characters: [{
      id: characterId,
      name: '补授权续期核算员',
      persona: '验证补授权受理联动墙钟续期的续期量口径。',
      level: 1,
      experience: 0,
      agentKind: 'claude-code',
      skinId: null,
      externalSessionId: null,
    }],
    detectedAgents: [
      { kind: 'claude-code', tier: 'T1', installed: true, status: 'installed', version: null, path: null },
    ],
    units: [],
  }));
  const manager = createTaskManager({ store });
  const audits: TaskTimeoutExtendAuditEntry[] = [];
  const service = createTaskService({
    getState: () => store.getState(),
    taskManager: manager,
    createTransport: () => transport,
    logger: () => { /* 静默 */ },
    onTaskTimeoutExtend: (entry) => { audits.push(entry); },
  });
  const stop = service.start();
  const taskById = (taskId: string) => store.getState().tasks?.find((item) => item.id === taskId);
  const patchTask = (taskId: string, patch: Partial<CharacterTask>) => {
    store.setState((state) => ({
      ...state,
      tasks: state.tasks?.map((item) => (item.id === taskId ? { ...item, ...patch } : item)),
    }));
  };
  return {
    fake,
    store,
    manager,
    service,
    audits,
    taskById,
    patchTask,
    stop: () => {
      stop();
      resetBus();
    },
  };
}

describe('task-service：补授权受理联动墙钟续期的续期量口径（task_1798167182871_1）', () => {
  test('① 下限口径：续期量 = max(既有 timeout-ms, 已开工墙钟消耗)；新墙钟 = 旧墙钟 + 续期量；合同累加', async () => {
    const h = buildHarness('ch-renew-floor');
    try {
      // 派单：既有硬超时 600ms（预算），墙钟消耗远小于它 ⇒ 续期量应取 600ms。
      const dispatched = h.manager.assignTask({
        characterId: 'ch-renew-floor',
        prompt: '跑着，验证补授权续期',
        timeoutMs: 600,
      });
      if (!dispatched) throw new Error('派发失败');
      await waitFor(() => h.taskById(dispatched.id)?.status === 'running');
      expect(h.taskById(dispatched.id)?.timeoutMs).toBe(600);

      const outcome = await h.service.renewTaskTimeoutAfterPathAuthorization(
        dispatched.id,
        '补授权受理联动墙钟续期：SPEC 漏授权共享测试夹具',
        'external:mcp',
      );
      expect(outcome.ok).toBe(true);
      if (!outcome.ok) throw new Error('应当受理');

      // —— 续期量 = 既有 timeout-ms（elapsed 远小于它）⇒ 下限口径。
      expect(outcome.requestedMs).toBe(600);
      expect(outcome.addedMs).toBe(600);
      expect(outcome.clamped).toBe(false);
      // —— 新到期时刻 = 旧到期时刻 + 续期量（同一拍绝对到期时刻，B-2 口径）。
      expect(outcome.newDeadlineAt - outcome.oldDeadlineAt).toBe(600);
      // —— 合同累加：600 → 1200。
      expect(h.taskById(dispatched.id)?.timeoutMs).toBe(1200);
      // —— 审计真落一条（组合根落 path-authorizations.jsonl 的那一条同源形状）。
      expect(h.audits).toHaveLength(1);
      expect(h.audits[0]).toMatchObject({
        taskId: dispatched.id,
        who: 'external:mcp',
        oldDeadlineAt: outcome.oldDeadlineAt,
        newDeadlineAt: outcome.newDeadlineAt,
      });
    } finally {
      // 收尾：先让假进程退出（在飞轮次结束 ⇒ 墙钟计时器随轮次清掉），再停执行环。
      h.fake.close(0);
      h.stop();
    }
  });

  test('② 已开工墙钟消耗大于既有 timeout-ms 时取消耗值：新墙钟 ≥ 受理时刻 + 一个完整合同预算', async () => {
    const h = buildHarness('ch-renew-elapsed');
    try {
      const dispatched = h.manager.assignTask({
        characterId: 'ch-renew-elapsed',
        prompt: '开工很久，验证续期把已消耗的墙钟补上',
        timeoutMs: 1000,
      });
      if (!dispatched) throw new Error('派发失败');
      await waitFor(() => h.taskById(dispatched.id)?.status === 'running');

      // —— 把开工时刻往回拨 30 秒（模拟「开工很久才批扩域」）：消耗 30000ms ≫ 预算 1000ms。
      h.patchTask(dispatched.id, { startedAt: Date.now() - 30_000, timeoutMs: 1000 });

      // —— 受理起点锚（@since task_1798769257312_3）：调生产函数**之前**取的时刻，
      //   它才是调用方能观测的受理起点。生产内部算 requestedMs 用的是它自己 await 之前的
      //   Date.now()（t0 ≥ renewRequestedAt）；而 outcome.at 来自 extendTaskTimeout 内部的
      //   第二次 Date.now()（t1 ≥ t0）—— t0 与 t1 不是同一拍。若拿 t1 当锚，t0/t1 跨毫秒
      //   边界（t1 = t0 + 1）时 newDeadlineAt = t0 + 1000 必差 1ms 假红
      //   （task_1798754279188_10 全量第 3 轮偶发；WIP 自报复跑 1/15，
      //   task_1798771431722_13 复跑 0/15 未重现，故以 t0/t1 时间线为准）。
      const renewRequestedAt = Date.now();
      const outcome = await h.service.renewTaskTimeoutAfterPathAuthorization(
        dispatched.id,
        '补授权受理联动墙钟续期：扩域',
        'external:mcp',
      );
      expect(outcome.ok).toBe(true);
      if (!outcome.ok) throw new Error('应当受理');
      expect(outcome.requestedMs).toBeGreaterThanOrEqual(30_000);
      expect(outcome.addedMs).toBe(outcome.requestedMs);
      // —— 续期量一次落到绝对到期时刻：新墙钟 = 旧墙钟 + 续期量（B-2 口径，与①同源钉）。
      expect(outcome.newDeadlineAt - outcome.oldDeadlineAt).toBe(outcome.addedMs);
      // —— 验收口径：新墙钟 ≥ 受理起点 + 既有 timeout-ms（受理起点 = renewRequestedAt，
      //   不再拿 extend 返回后的 outcome.at 当计算 requestedMs 时的锚）。
      expect(outcome.newDeadlineAt).toBeGreaterThanOrEqual(renewRequestedAt + 1000);
    } finally {
      // 收尾：先让假进程退出（在飞轮次结束 ⇒ 墙钟计时器随轮次清掉），再停执行环。
      h.fake.close(0);
      h.stop();
    }
  });

  test('③ 非 running / 无硬超时 / 幽灵 id 三档拒收：失败面装进 code，合同原样', async () => {
    const h = buildHarness('ch-renew-reject');
    try {
      const dispatched = h.manager.assignTask({
        characterId: 'ch-renew-reject',
        prompt: '跑完收尾，验证终态拒收',
        timeoutMs: 4000,
      });
      if (!dispatched) throw new Error('派发失败');
      await waitFor(() => h.taskById(dispatched.id)?.status === 'running');

      // —— 幽灵 id：not-found。
      const ghost = await h.service.renewTaskTimeoutAfterPathAuthorization('task_ghost', '续期', 'external:mcp');
      expect(ghost).toEqual({
        ok: false,
        taskId: 'task_ghost',
        code: 'not-found',
        taskStatus: null,
        message: '任务「task_ghost」不存在',
      });

      // —— 收尾成 completed：not-running。
      h.patchTask(dispatched.id, { status: 'completed' });
      const completed = await h.service.renewTaskTimeoutAfterPathAuthorization(dispatched.id, '续期', 'external:mcp');
      expect(completed).toEqual({
        ok: false,
        taskId: dispatched.id,
        code: 'not-running',
        taskStatus: 'completed',
        message: `任务「${dispatched.id}」当前是 completed 相位，只有运行中的任务能续期墙钟`,
      });

      // —— 无硬超时（timeoutMs: 0）：没有可续的期限，不凭空造一个。
      h.patchTask(dispatched.id, { status: 'running', timeoutMs: 0 });
      const noDeadline = await h.service.renewTaskTimeoutAfterPathAuthorization(dispatched.id, '续期', 'external:mcp');
      expect(noDeadline).toEqual({
        ok: false,
        taskId: dispatched.id,
        code: 'no-deadline',
        taskStatus: 'running',
        message: `任务「${dispatched.id}」没有可续的墙钟期限（未开工或没有配置硬超时）`,
      });

      // —— 拒收各档都不许改合同、不落审计。
      expect(h.taskById(dispatched.id)?.timeoutMs).toBe(0);
      expect(h.audits).toEqual([]);
    } finally {
      // 收尾：先让假进程退出（在飞轮次结束 ⇒ 墙钟计时器随轮次清掉），再停执行环。
      h.fake.close(0);
      h.stop();
    }
  });

  test('④ 上限夹紧：既有 timeout-ms 超过单次延长上限时按上限续，并标 clamped', async () => {
    const h = buildHarness('ch-renew-clamp');
    try {
      const dispatched = h.manager.assignTask({
        characterId: 'ch-renew-clamp',
        prompt: '超长预算，验证夹紧',
        timeoutMs: 4000,
      });
      if (!dispatched) throw new Error('派发失败');
      await waitFor(() => h.taskById(dispatched.id)?.status === 'running');
      h.patchTask(dispatched.id, { timeoutMs: MAX_TASK_TIMEOUT_EXTENSION_MS * 3 });

      const outcome = await h.service.renewTaskTimeoutAfterPathAuthorization(dispatched.id, '续期', 'external:mcp');
      expect(outcome.ok).toBe(true);
      if (!outcome.ok) throw new Error('应当受理');
      expect(outcome.requestedMs).toBe(MAX_TASK_TIMEOUT_EXTENSION_MS * 3);
      expect(outcome.addedMs).toBe(MAX_TASK_TIMEOUT_EXTENSION_MS);
      expect(outcome.clamped).toBe(true);
    } finally {
      // 收尾：先让假进程退出（在飞轮次结束 ⇒ 墙钟计时器随轮次清掉），再停执行环。
      h.fake.close(0);
      h.stop();
    }
  });

  test('⑤ 端口登记处：执行环按 store 实例自登记续期口；别的 store 拿不到（null）', async () => {
    const h = buildHarness('ch-renew-port');
    try {
      const port = resolveTaskTimeoutRenewalPort(h.store);
      expect(port).not.toBeNull();
      // 别的 store（另一个执行环 / 另一个进程）⇒ 没有口（如实 null，不假装有）。
      expect(resolveTaskTimeoutRenewalPort(createStore())).toBeNull();

      const dispatched = h.manager.assignTask({
        characterId: 'ch-renew-port',
        prompt: '跑着，验证登记处的口能真续',
        timeoutMs: 600,
      });
      if (!dispatched) throw new Error('派发失败');
      await waitFor(() => h.taskById(dispatched.id)?.status === 'running');

      const outcome = (await port?.({
        taskId: dispatched.id,
        reason: '补授权受理联动墙钟续期：扩域',
        by: 'external:mcp',
      })) as TaskTimeoutRenewalOutcome;
      expect(outcome.ok).toBe(true);
      if (!outcome.ok) throw new Error('应当受理');
      expect(h.taskById(dispatched.id)?.timeoutMs).toBe(1200);
    } finally {
      // 收尾：先让假进程退出（在飞轮次结束 ⇒ 墙钟计时器随轮次清掉），再停执行环。
      h.fake.close(0);
      h.stop();
    }
  });
});

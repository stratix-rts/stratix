/**
 * 单测：运行中延长合同墙钟的四态契约（steer 延时模式，@since task_1797841281754_3 · R2）。
 *
 * 权威实现 = task-service 的 `extendTaskTimeout`（唯一一份语义：校验 → 只认 running →
 * 期限可算才受理 → 合同写 + persist → 审计 → 在飞轮次续期，失败面装进 code 不抛）。
 *
 * 四态（R2 验收单）：
 *   ① 「running 延时真生效」：合同只延不缩（timeoutMs 累加），且**在飞轮次的 runtime
 *     墙钟真按新期限重排** —— 旧期限到点后任务仍在跑、零 kill（没续期的话 runtime
 *     这时早就 `terminate('timeout')` 了），随后正常收尾 completed，全程无「墙钟超时」。
 *   ② 「非 running 拒收」：queued / completed / 幽灵 id / 无硬超时四档，拒收文案逐字钉住
 *     （不扩面、不给非 running 开口子）；「缩期限」在受理口径下不可表达（收的是增量），
 *     非法增量 / 超上限一律 invalid-input 逐字拒。
 *   ③ 「审计行字段齐」：每受理一次落一条，who / when(at) / old / new / reason 五件齐全，
 *     new = old + addedMs，多次受理多条不串。
 *   ④ 「无 reason 拒收」：空白 / 超长理由一律 invalid-input，任务原样不动。
 */

import { resetBus } from '../../../core/bus';
import { createStore } from '../../../core/store';
import { createTaskManager } from '../../../core/task';
import {
  createTaskService,
  MAX_TASK_TIMEOUT_EXTENSION_MS,
  MAX_TASK_TIMEOUT_REASON_LEN,
  type TaskTimeoutExtendAuditEntry,
} from '../task-service';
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

/** 服务级夹具：假 transport + 多角色 store + manager + service（与 task-timeout-settlement 同源）。 */
function buildHarness(characterIds: readonly string[], audits?: TaskTimeoutExtendAuditEntry[]) {
  resetBus();
  const fake = createFakeProcessFactory({ autoClose: false, pid: 424271 });
  const transport = createCliTransport(createClaudeAdapter(), { factory: fake.factory });
  const store = createStore();
  store.setState((state) => ({
    ...state,
    characters: characterIds.map((id) => ({
      id,
      name: '墙钟延期核算员',
      persona: '验证运行中延长墙钟的四态契约。',
      level: 1,
      experience: 0,
      agentKind: 'claude-code',
      skinId: null,
      externalSessionId: null,
    })),
    detectedAgents: [
      { kind: 'claude-code', tier: 'T1', installed: true, status: 'installed', version: null, path: null },
    ],
    units: [],
  }));
  const manager = createTaskManager({ store });
  const service = createTaskService({
    getState: () => store.getState(),
    taskManager: manager,
    createTransport: () => transport,
    logger: () => { /* 静默 */ },
    // 审计口（③）：给了才收集 —— 断言受理一条落一条（组合根落盘前的同源形状）。
    ...(audits ? { onTaskTimeoutExtend: (entry: TaskTimeoutExtendAuditEntry) => { audits.push(entry); } } : {}),
  });
  const stop = service.start();
  const taskById = (taskId: string) => store.getState().tasks?.find((item) => item.id === taskId);
  return {
    fake,
    store,
    manager,
    service,
    stop: () => {
      stop();
      resetBus();
    },
    taskById,
  };
}

describe('task-service：运行中延长合同墙钟的四态契约（steer 延时模式 · task_1797841281754_3）', () => {
  test('① running 延时真生效：合同累加、旧期限到点后仍在跑（续期真重排）、正常收尾', async () => {
    const h = buildHarness(['ch-extend-live']);
    try {
      const task = h.manager.assignTask({
        characterId: 'ch-extend-live',
        prompt: '跑满原墙钟，验证延长真生效',
        timeoutMs: 600,
      });
      if (!task) throw new Error('派发失败');
      const current = () => h.taskById(task.id);
      await waitFor(() => current()?.status === 'running');

      // 等 spawn 现场把续期句柄登记进 activeRuns（登记在 runtime 武装完成后递出 ——
      //   先等进程真被拉起、再留一拍余量，避免受理早于登记：那一条路「合同照改、
      //   在飞计时器不重排」，①要钉的恰恰是重排真生效）。
      await waitFor(() => h.fake.calls.length >= 1);
      await delay(200);

      const outcome = await h.service.extendTaskTimeout(task.id, 1000, 'worker 还在干活，墙钟不够', 'external:test');
      if (!outcome.ok) throw new Error(`应当受理：${outcome.code} ${outcome.message}`);

      // —— 合同只延不缩：timeoutMs 在原值上累加（600 → 1600）。
      expect(current()?.timeoutMs).toBe(1600);
      // —— 受理回执：new = old + 增量；old 是算得出来的未来时刻（期限可算才受理）。
      expect(outcome.addedMs).toBe(1000);
      expect(outcome.taskStatus).toBe('running');
      expect(outcome.newDeadlineAt - outcome.oldDeadlineAt).toBe(1000);
      expect(outcome.oldDeadlineAt).toBeGreaterThan(Date.now() - 100);
      expect(outcome.at).toBeLessThanOrEqual(Date.now());

      // —— 续期真重排：旧期限（受理时算出的 old）过后任务仍在跑、零 kill。
      //   没有续期的话，runtime 的墙钟 timer 在这里早就 terminate('timeout') 了。
      const waitToPastDeadline = Math.max(0, outcome.oldDeadlineAt - Date.now()) + 250;
      await delay(waitToPastDeadline);
      expect(current()?.status).toBe('running');
      expect(h.fake.kills).toEqual([]);

      // —— 然后放它正常收尾：completed、无「墙钟超时」文案。
      h.fake.pushStdout(JSON.stringify({ type: 'result', is_error: false }));
      h.fake.close(0);
      await waitFor(() => current()?.status === 'completed');
      expect(current()?.output.startsWith('墙钟超时：')).toBe(false);
      expect(h.fake.kills).toEqual([]);
    } finally {
      h.stop();
    }
  });

  test('② 非 running / 无期限 / 幽灵 id 拒收：文案逐字不变，合同原样', async () => {
    const h = buildHarness(['ch-extend-reject', 'ch-extend-reject-2']);
    try {
      const task = h.manager.assignTask({
        characterId: 'ch-extend-reject',
        prompt: '跑完收尾，验证终态拒收',
        timeoutMs: 4000,
      });
      if (!task) throw new Error('派发失败');
      await waitFor(() => h.taskById(task.id)?.status === 'running');
      // 排一条入队中的同角色任务：角色正忙着第一条 ⇒ 这条保持 queued（不会自动接环）。
      const queued = h.manager.assignTask({
        characterId: 'ch-extend-reject',
        prompt: '排着的活',
        timeoutMs: 4000,
      });
      if (!queued) throw new Error('第二条派发失败');
      expect(h.taskById(queued.id)?.status).toBe('queued');

      // —— queued：拒 not-running，文案逐字（相位不同、模板同一份）。
      const queuedOutcome = await h.service.extendTaskTimeout(queued.id, 1000, '续命', 'external:test');
      expect(queuedOutcome).toEqual({
        ok: false,
        code: 'not-running',
        status: 'queued',
        message: `任务「${queued.id}」当前是 queued 相位，只有运行中的任务能延长墙钟`,
      });

      // —— 已终态（completed）：拒 not-running，文案逐字（第二条起跑前先收掉第一条 ——
      //   收完第二条会接环，但 completed 断言只看第一条，不受影响）。
      h.fake.pushStdout(JSON.stringify({ type: 'result', is_error: false }));
      h.fake.close(0);
      await waitFor(() => h.taskById(task.id)?.status === 'completed');
      const completedOutcome = await h.service.extendTaskTimeout(task.id, 1000, '续命', 'external:test');
      expect(completedOutcome).toEqual({
        ok: false,
        code: 'not-running',
        status: 'completed',
        message: `任务「${task.id}」当前是 completed 相位，只有运行中的任务能延长墙钟`,
      });

      // —— 无硬超时（timeoutMs: 0 = 不设墙钟）：没有可延的期限，不凭空造一个。
      //   放第二个角色（此刻它闲着 ⇒ 直接起跑 running，且没有墙钟）。
      const noDeadline = h.manager.assignTask({
        characterId: 'ch-extend-reject-2',
        prompt: '没墙钟的活',
        timeoutMs: 0,
      });
      if (!noDeadline) throw new Error('第三条派发失败');
      await waitFor(() => h.taskById(noDeadline.id)?.status === 'running');
      const noDeadlineOutcome = await h.service.extendTaskTimeout(noDeadline.id, 1000, '续命', 'external:test');
      expect(noDeadlineOutcome).toEqual({
        ok: false,
        code: 'no-deadline',
        status: 'running',
        message: `任务「${noDeadline.id}」没有可延的墙钟期限（未开工或没有配置硬超时）`,
      });

      // —— 幽灵 id：not-found 文案逐字。
      const ghostOutcome = await h.service.extendTaskTimeout('task_ghost', 1000, '续命', 'external:test');
      expect(ghostOutcome).toEqual({
        ok: false,
        code: 'not-found',
        status: null,
        message: '任务「task_ghost」不存在',
      });

      // —— 「缩」不可表达：负数 / 零 / 超上限的增量一律 invalid-input（文案逐字，含常量插值）。
      const invalidMessage =
        `延长时长必须是 1..${MAX_TASK_TIMEOUT_EXTENSION_MS} 的整数毫秒，` +
        `理由 trim 后须为 1..${MAX_TASK_TIMEOUT_REASON_LEN} 个码点`;
      for (const timeoutMs of [0, -1000, MAX_TASK_TIMEOUT_EXTENSION_MS + 1]) {
        const outcome = await h.service.extendTaskTimeout(task.id, timeoutMs, '想缩', 'external:test');
        expect(outcome).toEqual({ ok: false, code: 'invalid-input', status: null, message: invalidMessage });
      }
      // 拒收各档都不许改合同。
      expect(h.taskById(task.id)?.timeoutMs).toBe(4000);
      expect(h.taskById(queued.id)?.timeoutMs).toBe(4000);
    } finally {
      h.stop();
    }
  });

  test('③ 审计行字段齐：who / when / old / new / reason，多次受理多条不串', async () => {
    const audits: TaskTimeoutExtendAuditEntry[] = [];
    const h = buildHarness(['ch-extend-audit'], audits);
    try {
      const task = h.manager.assignTask({
        characterId: 'ch-extend-audit',
        prompt: '跑满原墙钟，验证审计行',
        timeoutMs: 5000,
      });
      if (!task) throw new Error('派发失败');
      await waitFor(() => h.taskById(task.id)?.status === 'running');
      await waitFor(() => h.fake.calls.length >= 1);
      await delay(200);

      const before = Date.now();
      const first = await h.service.extendTaskTimeout(task.id, 1000, '第一次续命', 'external:driver-a');
      const second = await h.service.extendTaskTimeout(task.id, 2000, '第二次续命', 'external:driver-b');
      expect(first.ok && second.ok).toBe(true);
      if (!first.ok || !second.ok) throw new Error('应当都受理');

      // 每受理一次落一条：两发两条、顺序稳定。
      expect(audits).toHaveLength(2);
      const [firstEntry, secondEntry] = audits;
      expect(firstEntry).toEqual({
        taskId: task.id,
        characterId: 'ch-extend-audit',
        who: 'external:driver-a',
        at: first.at,
        oldDeadlineAt: first.oldDeadlineAt,
        newDeadlineAt: first.newDeadlineAt,
        reason: '第一次续命',
      });
      expect(secondEntry).toEqual({
        taskId: task.id,
        characterId: 'ch-extend-audit',
        who: 'external:driver-b',
        at: second.at,
        oldDeadlineAt: second.oldDeadlineAt,
        newDeadlineAt: second.newDeadlineAt,
        reason: '第二次续命',
      });
      // 五件齐全的口径复核：who 非空、at 在受理窗口内、new = old + 增量、第二条在第一条之后。
      for (const [entry, outcome, addedMs] of [
        [firstEntry, first, 1000],
        [secondEntry, second, 2000],
      ] as const) {
        expect(entry.who.length).toBeGreaterThan(0);
        expect(entry.reason.length).toBeGreaterThan(0);
        expect(entry.at).toBeGreaterThanOrEqual(before);
        expect(entry.at).toBeLessThanOrEqual(Date.now());
        expect(entry.newDeadlineAt - entry.oldDeadlineAt).toBe(addedMs);
        expect(entry.oldDeadlineAt).toBe(outcome.oldDeadlineAt);
      }
      expect(audits[1].at).toBeGreaterThanOrEqual(audits[0].at);
      // 合同两段累计（5000 → 8000）。
      expect(h.taskById(task.id)?.timeoutMs).toBe(8000);
    } finally {
      h.stop();
    }
  });

  test('④ 无 reason 拒收：空白 / 超长一律 invalid-input，任务原样不动', async () => {
    const audits: TaskTimeoutExtendAuditEntry[] = [];
    const h = buildHarness(['ch-extend-noreason'], audits);
    try {
      const task = h.manager.assignTask({
        characterId: 'ch-extend-noreason',
        prompt: '跑满原墙钟，验证理由门',
        timeoutMs: 5000,
      });
      if (!task) throw new Error('派发失败');
      await waitFor(() => h.taskById(task.id)?.status === 'running');

      const invalidMessage =
        `延长时长必须是 1..${MAX_TASK_TIMEOUT_EXTENSION_MS} 的整数毫秒，` +
        `理由 trim 后须为 1..${MAX_TASK_TIMEOUT_REASON_LEN} 个码点`;
      // 空串 / 纯空白 / 超 2000 码点（emoji 按码点数到超）—— 三档都拒。
      const overlong = Array.from({ length: MAX_TASK_TIMEOUT_REASON_LEN + 1 }, (_, i) =>
        String.fromCodePoint(0x1f600 + (i % 8)),
      ).join('');
      for (const reason of ['', '   ', overlong]) {
        const outcome = await h.service.extendTaskTimeout(task.id, 1000, reason, 'external:test');
        expect(outcome).toEqual({ ok: false, code: 'invalid-input', status: null, message: invalidMessage });
      }
      // 拒收不落审计、不改合同、不碰在飞轮次。
      expect(audits).toEqual([]);
      expect(h.taskById(task.id)?.timeoutMs).toBe(5000);
      expect(h.fake.kills).toEqual([]);
    } finally {
      h.stop();
    }
  });
});

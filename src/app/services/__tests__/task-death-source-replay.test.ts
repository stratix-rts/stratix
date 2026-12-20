/**
 * 单测：死亡来源链的四类死因收口与死因回放读口（task_1797343931564_13 · R7）。
 *
 * R7 在 R5/R6 的链骨架上收口两件事：
 *   ① runtime 的链带 `cat`（四类死因：sigterm_kill / idle_timeout / quota_death / crash_exit）、
 *      `at`（死亡时刻）、`lo`（死前最后一条输出），整行 JSON 压在 200 码点预算内
 *      （链 step 的 detail 上限 = core 的收口，超了就被拦腰截断）；
 *   ② task-service 增 `deathSourceReplay(taskId)`：按 taskId 读 task_run 会话里的
 *      「死亡来源链」step（读口缺席 / 会话缺席 / 读口抛错 ⇒ 如实回空，不编造）。
 *
 * 四类死因各有钉子（全部走假进程夹具，不 mock 被测逻辑）：
 *   - sigterm_kill：外部信号杀（exitSignal 路径）；
 *   - idle_timeout：idle 看门狗杀树（真定时器钉子，照 idle-child-activity 的范式）；
 *   - quota_death：结构化限流（api_error/429 + quota_exhausted）同步终局；
 *   - crash_exit：普通非零退出（无信号、无限流）。
 *
 * ⚠️ 证据边界：signal 死亡会触发死亡取证与逐路查证 —— 注入恒空探针防真 journalctl / auditctl；
 *   idle / quota 路径按实现语义不触碰探针（非信号死亡不取证；driver 路已命中不再外查）。
 */

import { resetBus } from '../../../core/bus';
import { createSessionManager } from '../../../core/session';
import { createStore } from '../../../core/store';
import { createTaskManager } from '../../../core/task';
import type { CharacterTask, CharacterView, DetectedAgent } from '../../../core/types';
import { createClaudeAdapter } from '../cli-transport/adapters/claude';
import type {
  DeathBaseline,
  DeathEvidenceProbe,
  DeathFacts,
} from '../cli-transport/death-evidence';
import {
  createCliTransport,
  type DeathPathResult,
  type DeathSourceProbe,
} from '../cli-transport/runtime';
import {
  DEATH_SOURCE_CHAIN_LABEL,
  type SpawnOptions,
  type TransportEvent,
} from '../cli-transport/transport';
import { createSessionEventLog } from '../session-event-log';
import { createTaskService } from '../task-service';

import { collect, createFakeProcessFactory } from '../../__tests__/helpers/fake-process';

// ============================================================================
// 夹具
// ============================================================================

/** 结构化限流行（最小构造）：status 429 + quota_exhausted ⇒ runtime 只认这一种为额度死亡。 */
const QUOTA_LINE =
  '{"type":"system","subtype":"api_error","error":{"status":429,"type":"quota_exhausted","message":"额度用完"},"session_id":"00000000-0000-4000-8000-0000000000a1"}';

/** 一个 claude-code 角色。 */
const character: CharacterView = {
  id: 'ch-death-replay',
  name: '试锋',
  persona: '按任务原文做事，做完只回一个词。',
  level: 2,
  experience: 0,
  agentKind: 'claude-code',
  skinId: null,
  externalSessionId: null,
};

/** claude 的探测记录（出队守门要认它是「已安装的 agent」）。 */
const detectedClaude: DetectedAgent = {
  kind: 'claude-code',
  tier: 'T1',
  installed: true,
  status: 'installed',
  version: '2.1.337',
  path: '/usr/local/bin/claude',
};

/** 恒空查证探针（防真 journalctl / auditctl）：单测里逐路结果一律 na。 */
const naSourceProbe = (): DeathSourceProbe => ({
  probeJournal: async (): Promise<DeathPathResult> => ({
    path: 'journal',
    hit: false,
    code: 'na',
    detail: '未查（单测注入）',
  }),
  probeDmesg: async (): Promise<DeathPathResult> => ({
    path: 'dmesg',
    hit: false,
    code: 'na',
    detail: '未查（单测注入）',
  }),
});

/** 恒空取证探针：信号死亡的取证面（OOM 计数 / mount ns / kill 事件）一律查不到。 */
const nullEvidenceProbe: DeathEvidenceProbe = {
  captureBaseline: (pid: number): DeathBaseline => ({
    pid,
    cgroupPath: null,
    oomKillCount: null,
    mountNs: null,
    ownMountNs: null,
    sandboxed: false,
  }),
  collectDeathFacts: (): DeathFacts => ({
    oomKillCount: null,
    oomKillDelta: null,
    mountNsAlive: null,
    killEvent: null,
    notes: [],
  }),
};

/** 真 transport（runtime + 真 claude adapter）吃假进程，注入恒空探针。 */
const buildTransport = (fake: ReturnType<typeof createFakeProcessFactory>) =>
  createCliTransport(createClaudeAdapter(), {
    factory: fake.factory,
    deathEvidenceProbe: nullEvidenceProbe,
    deathSourceProbe: naSourceProbe(),
  });

/** 终局 error 事件必须带独立 deathChain 字段；返回链 JSON 原文。 */
const deathChainOf = (events: readonly TransportEvent[]): string => {
  const error = events.find((event) => event.type === 'error');
  expect(error).toBeDefined();
  const chain = (error as { readonly deathChain?: unknown }).deathChain;
  expect(typeof chain).toBe('string');
  return chain as string;
};

/** 轮询直到条件成立（超时抛错）。 */
async function waitFor(predicate: () => boolean, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise<void>((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('等待条件超时');
}

// ============================================================================
// 1. 四类死因的链钉子（transport 层）
// ============================================================================

describe('死亡来源链：四类死因收口（task_1797343931564_13 · R7）', () => {
  test('sigterm_kill：外部信号杀 ⇒ cat=sigterm_kill、sig=15、exit=143、信封含死亡证据', async () => {
    const fake = createFakeProcessFactory({ stdout: ['工作日志：干到一半'], exitSignal: 'SIGTERM' });
    const events = await collect(buildTransport(fake).spawn('跑一个任务'));

    const chain = deathChainOf(events);
    expect([...chain].length).toBeLessThanOrEqual(200);
    const parsed = JSON.parse(chain) as Record<string, unknown>;
    expect(parsed.cat).toBe('sigterm_kill');
    expect(parsed.sig).toBe(15);
    expect(parsed.exit).toBe(143);
    expect(typeof parsed.at).toBe('number');
    const error = events.find((event) => event.type === 'error') as { message?: string };
    expect(error.message).toContain('死亡证据');
  });

  test('sigterm_kill：死前输出短到塞得进预算 ⇒ lo（最后一条输出）随链保留', async () => {
    const fake = createFakeProcessFactory({ stdout: ['干'], exitSignal: 'SIGTERM' });
    const events = await collect(buildTransport(fake).spawn('跑一个任务'));

    const parsed = JSON.parse(deathChainOf(events)) as Record<string, unknown>;
    expect(parsed.cat).toBe('sigterm_kill');
    expect(parsed.lo).toBe('stdout: 干');
  });

  test('idle_timeout：idle 看门狗杀树 ⇒ cat=idle_timeout、exit=143、timers 记已触发与原因', async () => {
    const fake = createFakeProcessFactory({ autoClose: false, pid: 424244 });
    const events = await collect(buildTransport(fake).spawn('真挂死', { timeoutMs: 5000, idleTimeoutMs: 25 }));

    expect(fake.kills).toEqual(['SIGTERM']);
    const error = events.find((event) => event.type === 'error') as {
      code?: string;
      message?: string;
    };
    expect(error.code).toBe('idle_timeout');
    expect(error.message).toBe('连续 25ms 无输出，已终止进程');

    const chain = (error as { readonly deathChain?: unknown }).deathChain;
    expect(typeof chain).toBe('string');
    expect([...(chain as string)].length).toBeLessThanOrEqual(200);
    const parsed = JSON.parse(chain as string) as Record<string, unknown>;
    expect(parsed.cat).toBe('idle_timeout');
    expect(parsed.exit).toBe(143);
    expect(parsed.timers).toBe('idle=f;wall=a;call=a;reason=idle_timeout');
  });

  test('quota_death：结构化限流 ⇒ 同步终局、cat=quota_death、driver 路命中、正文带 quota_exhausted', async () => {
    const fake = createFakeProcessFactory({ stdout: [QUOTA_LINE], exitCode: 1 });
    const events = await collect(buildTransport(fake).spawn('跑一个任务'));

    const error = events.find((event) => event.type === 'error') as {
      code?: string;
      rateLimitKind?: string;
      message?: string;
      deathChain?: string;
    };
    expect(error.code).toBe('rate_limited');
    expect(error.rateLimitKind).toBe('quota_exhausted');
    expect(error.message).toBe('额度用完');
    // 同步终局：杀树即收，不再等进程退出 ⇒ 后面没有 done。
    expect(events.some((event) => event.type === 'done')).toBe(false);

    expect(typeof error.deathChain).toBe('string');
    const chain = error.deathChain as string;
    expect([...chain].length).toBeLessThanOrEqual(200);
    const parsed = JSON.parse(chain) as Record<string, unknown>;
    expect(parsed.cat).toBe('quota_death');
    // 进程还没死：退出码未知（null ⇒ 键不上链），发送方 = 本 driver 进程。
    expect(parsed.exit ?? null).toBeNull();
    expect(parsed.via).toBe('driver');
    const paths = parsed.paths as Record<string, string>;
    expect(paths.driver).toBe('hit');
    expect(paths.cgroup).toBe('na');
    expect(String(parsed.timers)).toContain('reason=rate_limited');
  });

  test('crash_exit：无信号无非零限流的普通失败 ⇒ cat=crash_exit、exit=1、原因正文逐字', async () => {
    const fake = createFakeProcessFactory({ stdout: [], stderr: [], exitCode: 1 });
    const events = await collect(buildTransport(fake).spawn('跑一个任务'));

    const error = events.find((event) => event.type === 'error') as {
      code?: string;
      message?: string;
      deathChain?: string;
    };
    expect(error.code).toBe('nonzero_exit');
    expect(error.message).toBe('claude 退出码 1');

    expect(typeof error.deathChain).toBe('string');
    const chain = error.deathChain as string;
    expect([...chain].length).toBeLessThanOrEqual(200);
    const parsed = JSON.parse(chain) as Record<string, unknown>;
    expect(parsed.cat).toBe('crash_exit');
    expect(parsed.exit).toBe(1);
    expect(parsed.sig ?? null).toBeNull();
  });
});

// ============================================================================
// 2. 死因回放读口（task-service 层）
// ============================================================================

describe('deathSourceReplay：死因回放读口（task_1797343931564_13 · R7）', () => {
  test('配额死亡落会话 step ⇒ 按 taskId 回放链；读口缺席 / 会话缺席 / 读口抛错 ⇒ 如实回空', async () => {
    resetBus();
    const store = createStore();
    store.setState((state) => ({
      ...state,
      characters: [character],
      detectedAgents: [detectedClaude],
      units: [],
    }));
    let idSeq = 0;
    const manager = createTaskManager({
      store,
      now: () => 1234,
      createId: (prefix) => `${prefix}_${++idSeq}`,
    });
    const fake = createFakeProcessFactory({ stdout: [QUOTA_LINE], exitCode: 1 });
    const eventLog = createSessionEventLog();

    /** 死因回放事件口的读面（与任务会话同一个事件账本）。 */
    const wire = (reader?: typeof eventLog.read.readSessionEvents) => {
      const events: TransportEvent[] = [];
      const logs: string[] = [];
      const real = buildTransport(fake);
      const service = createTaskService({
        getState: () => store.getState(),
        createTransport: () => ({
          spawn: (prompt: string, options?: SpawnOptions) => {
            async function* pipe(): AsyncGenerator<TransportEvent> {
              for await (const event of real.spawn(prompt, options)) {
                events.push(event);
                yield event;
              }
            }
            return pipe();
          },
        }),
        taskManager: manager,
        persistTask: () => undefined,
        sessions: createSessionManager({ store, persist: eventLog.persist, read: eventLog.read }),
        ...(reader ? { sessionEventReader: reader } : {}),
        logger: (line) => logs.push(line),
        rateLimitBreaker: { now: () => 5_000_000, baseCooldownMs: 1_000, maxCooldownMs: 8_000 },
      });
      service.start();
      return { service, events, logs };
    };

    const main = wire(eventLog.read.readSessionEvents);
    const task = manager.assignTask({ characterId: character.id, prompt: '跑一个任务' });
    expect(task).not.toBeNull();
    const taskId = (task as CharacterTask).id;
    await waitFor(
      () => store.getState().tasks?.find((item) => item.id === taskId)?.status === 'failed'
    );

    // ① 回放：恰好一条「死亡来源链」step，chain = 末条 detail，cat 是结构化限流的额度死亡。
    const replay = main.service.deathSourceReplay(taskId);
    expect(replay.events).toHaveLength(1);
    expect(replay.events[0]?.type).toBe('step');
    const payload = replay.events[0]?.payload as { label?: string; detail?: string };
    expect(payload.label).toBe(DEATH_SOURCE_CHAIN_LABEL);
    expect(replay.chain).toBe(payload.detail);
    expect([...(replay.chain as string)].length).toBeLessThanOrEqual(200);
    const parsed = JSON.parse(replay.chain as string) as Record<string, unknown>;
    expect(parsed.cat).toBe('quota_death');

    // ② 查一个不存在的 taskId ⇒ 没有 task_run 会话 = 没跑过留证埋点 ⇒ 如实回空（不编造）。
    expect(main.service.deathSourceReplay('task_不存在的单')).toEqual({ events: [], chain: null });

    // ③ 读口缺席（组合根没接事件账本）⇒ 如实回空，而不是拿会话流硬凑。
    const noReader = wire();
    expect(noReader.service.deathSourceReplay(taskId)).toEqual({ events: [], chain: null });

    // ④ 读口抛错 ⇒ 不绑架回放面：按「没有留证」如实回，旁路日志留痕。
    const broken = wire(() => {
      throw new Error('读口炸了');
    });
    expect(broken.service.deathSourceReplay(taskId)).toEqual({ events: [], chain: null });
    expect(broken.logs.some((line) => line.includes('死因回放'))).toBe(true);
  });
});

// ============================================================================
// 3. 200 码点预算钉子（R8 · task_1797347812071_24）—— 超长 detail 必须被拦腰截断
// ============================================================================

describe('200 码点预算：超长 detail 的拦腰截断（task_1797347812071_24 · R8）', () => {
  /**
   * 钉子 A（transport 层）：sigterm 死前输出一条 **300 码点超长行** ⇒
   *   - 环形缓冲先把单行压到 ≤72 码点（death-evidence 的 MAX_DEATH_OUTPUT_LINE_CHARS）；
   *   - `lo` 进链后整行 JSON **仍 ≤ 200 码点**（lo 装不下就被瘦身阶梯整体剥掉，不硬塞）；
   *   - 死前原文的**全量尾部**仍在 error 事件的死亡证据信封里（`lastOutput`，链丢不等于全丢）。
   */
  test('sigterm_kill：死前输出 300 码点超长行 ⇒ lo 被剥除、链 ≤200、全量尾部在死亡证据信封', async () => {
    // 300 码点全 ASCII（length === 码点数，断言口径简单）。
    const longLine = '血'.repeat(0) + 'x'.repeat(300);
    expect([...longLine].length).toBe(300);
    const fake = createFakeProcessFactory({ stdout: [longLine], exitSignal: 'SIGTERM' });
    const events = await collect(buildTransport(fake).spawn('跑一个任务'));

    const chain = deathChainOf(events);
    expect([...chain].length).toBeLessThanOrEqual(200);
    const parsed = JSON.parse(chain) as Record<string, unknown>;
    expect(parsed.cat).toBe('sigterm_kill');
    // 链里没有 lo：300 码点的死前行即使截到 72 也装不进 200 预算 ⇒ 瘦身阶梯把它剥掉。
    expect(parsed.lo).toBeUndefined();
    // 但死前原文没有丢：全量尾部折进死亡证据信封的「死前输出」段（超长行截断 + 标明）。
    const error = events.find((event) => event.type === 'error') as { message?: string };
    expect(error.message).toContain('死亡证据');
    expect(error.message).toContain('死前输出');
    expect(error.message).toContain('…（本行超长，已截）');
    // 截断后的那条带 stream 标签的单行 ≤ 72（MAX_DEATH_OUTPUT_LINE_CHARS）+ 标签 + 省略标记。
    const tailLine = (error.message ?? '')
      .split('\n')
      .find((line) => line.includes('stdout: ') && line.includes('…（本行超长，已截）'));
    expect(tailLine).toBeDefined();
    // 行 = 序号前缀（≤5）+ 'stdout: '（8）+ 截到 72 的原文 + 省略标记（10）。
    expect([...(tailLine as string)].length).toBeLessThanOrEqual(5 + 8 + 72 + 10);
  });

  /**
   * 钉子 B（core 层兜底）：链 JSON 之外的**任意**超长 detail 落「死亡来源链」step ⇒
   *   core 的 machine 按 200 码点 capText 拦腰截断（保留前 199 码点 + '…'）——
   *   回放读口读到的永远 ≤ 200，超预算的尾巴不会穿透到会话账本。
   */
  test('core 兜底：超长 detail 落链 step ⇒ 按 200 码点拦腰截断，回放读到的 ≤200', () => {
    resetBus();
    const store = createStore();
    store.setState((state) => ({ ...state, characters: [], detectedAgents: [], units: [] }));
    const eventLog = createSessionEventLog();
    const sessions = createSessionManager({ store, persist: eventLog.persist, read: eventLog.read });
    const created = sessions.createSession({
      kind: 'task_run',
      participants: [],
      refId: 'task_超长钉子',
      title: '预算钉子',
    });
    expect(created).not.toBeNull();
    const sessionId = (created as NonNullable<typeof created>).id;
    const overlong = 'y'.repeat(500);
    const appended = sessions.appendEvent(sessionId, {
      type: 'step',
      payload: { label: DEATH_SOURCE_CHAIN_LABEL, detail: overlong },
    });
    expect(appended).not.toBeNull();
    const payload = (appended as NonNullable<typeof appended>).payload as {
      label?: string;
      detail?: string;
    };
    expect([...payload.detail as string].length).toBe(200);
    expect(payload.detail?.endsWith('…')).toBe(true);
    // 回放读口读同一份账本：读到的 detail 就是截断后的那份（尾巴没穿透）。
    const events = eventLog.read.readSessionEvents(sessionId, { limit: Number.MAX_SAFE_INTEGER });
    const chainEvents = events.filter((event) => {
      if (event.type !== 'step') return false;
      const p = event.payload as { readonly label?: unknown };
      return typeof p === 'object' && p !== null && p.label === DEATH_SOURCE_CHAIN_LABEL;
    });
    expect(chainEvents).toHaveLength(1);
    expect((chainEvents[0]?.payload as { detail?: string }).detail).toBe(payload.detail);
    expect([...(chainEvents[0]?.payload as { detail?: string }).detail as string].length).toBeLessThanOrEqual(200);
  });
});

// ============================================================================
// 4. 死因分类如实分派 + 墙钟锚点对齐（@since task_1797517762540_100 · B-1/B-2）
// ============================================================================

/**
 * 端到端钉子：**任务撞硬超时** ⇒ 死亡来源链记 cat=timeout（此前记 idle_timeout / 取消）。
 *
 * why 这条是 B-2 的正面证据（探针 §4.3）：墙钟自 spawn 起算、兜底巡检自 task.startedAt 起算
 *   ⇒ 两个到期时刻差一个开工间隙 ⇒ 巡检早到 ⇒ 收尸的 abort 抢在墙钟之前落地 ⇒ reason=aborted
 *   ⇒ 「墙钟杀被记成取消」。现在两边共用**同一个绝对到期时刻** ⇒ 谁先动都判 timeout。
 */
describe('硬超时到点：死因分类与墙钟锚点对齐（task_1797517762540_100 · B-2）', () => {
  test('任务撞硬超时 ⇒ 链上 cat=timeout（不再是 idle_timeout / 取消），账本记 wall 已触发', async () => {
    resetBus();
    const store = createStore();
    store.setState((state) => ({
      ...state,
      characters: [character],
      detectedAgents: [detectedClaude],
      units: [],
    }));
    let idSeq = 0;
    // 真时钟（不用固定 now）—— 墙钟锚点就是「task.startedAt 与 spawn 的差」这回事。
    const manager = createTaskManager({
      store,
      createId: (prefix) => `${prefix}_${++idSeq}`,
    });
    // 假进程一直不结束 ⇒ 只有硬超时能收掉它。
    const fake = createFakeProcessFactory({ autoClose: false });
    const eventLog = createSessionEventLog();
    const real = buildTransport(fake);
    const events: TransportEvent[] = [];
    const service = createTaskService({
      getState: () => store.getState(),
      createTransport: () => ({
        spawn: (prompt: string, options?: SpawnOptions) => {
          async function* pipe(): AsyncGenerator<TransportEvent> {
            for await (const event of real.spawn(prompt, options)) {
              events.push(event);
              yield event;
            }
          }
          return pipe();
        },
      }),
      taskManager: manager,
      persistTask: () => undefined,
      sessions: createSessionManager({ store, persist: eventLog.persist, read: eventLog.read }),
      sessionEventReader: eventLog.read.readSessionEvents,
      logger: () => undefined,
      // 兜底巡检周期按真机口径等比缩小（5s → 50ms）：断言口径随服务语义走。
      timeoutReaperSweepIntervalMs: 50,
    });
    const stop = service.start();
    try {
      const task = manager.assignTask({
        characterId: character.id,
        prompt: '跑一个撞硬超时的任务',
        timeoutMs: 300,
      });
      expect(task).not.toBeNull();
      const taskId = (task as CharacterTask).id;
      await waitFor(
        () => store.getState().tasks?.find((item) => item.id === taskId)?.status === 'failed',
        5_000
      );

      // ① 链：cat 如实是 timeout；计时器账本记「墙钟已触发」。
      const replay = service.deathSourceReplay(taskId);
      expect(replay.chain).not.toBeNull();
      const parsed = JSON.parse(replay.chain as string) as Record<string, unknown>;
      expect(parsed.cat).toBe('timeout');
      expect(String(parsed.timers)).toContain('reason=timeout');
      expect(String(parsed.timers)).toContain('wall=f');

      // ② 错误码也是 timeout（墙钟杀不再伪装成人为取消）。
      const error = events.find((event) => event.type === 'error') as { code?: string };
      expect(error.code).toBe('timeout');

      // ③ 任务面：失败分类码是 timeout（执行超时），不再是 aborted（已中断）。
      //   why 这条也算「失败码语义」的一部分：它是既有翻转守卫（@since task_1797371362163_5）
      //   的原意 —— 「墙钟到点」落 timeout，「人为取消」落 aborted，两条口径本来就该分开。
      const failed = store.getState().tasks?.find((item) => item.id === taskId);
      expect(failed?.status).toBe('failed');
      //   三态细分（@since task_1797796927240_3）：墙钟到点从「执行超时（timeout）」细分为
      //   「墙钟超时（wall_clock_timeout）」—— 仍在失败档、不落 aborted，翻转守卫原意不变。
      expect(failed?.output.startsWith('墙钟超时：')).toBe(true);
    } finally {
      stop();
    }
  });
});

/**
 * 单测：openclaw 通道的**上游 429 进熔断**（mission_openclaw_stop_after_terminate，task_1796765158931_4）。
 *
 * 背景（2026-12-09 真机取证）：openclaw 的终局错误信封以前只翻成 `error{code:'cli_error'}` ⇒ 任务落
 *   「CLI 报错」、**不进熔断** ⇒ 额度没了还「换个任务再撞一轮」。
 *
 * 覆盖三块（信封 → 事件的纯函数断言在 cli-transport-adapters.test.ts 的 openclaw 段）：
 *   1. **分类器** —— 新补的两条配额判据（「…使用上限」/「reached … usage limit」）命中配额耗尽；
 *      裸 429 / 普通 rate_limit / 只有「使用上限」字样没有耗尽动作的句子仍是 transient；
 *   2. **runtime** —— openclaw adapter + 假 CLI 打印真机原文 1 的信封并以非 0 退出 ⇒ 流以
 *      `error{rate_limited}` 收尾（不再落 nonzero_exit / cli_error）；
 *   3. **熔断** —— 经 createTaskService：openclaw 角色的任务以 rate_limited 失败 ⇒ 开闸 ⇒
 *      冷却期内再派给 openclaw 角色的任务**零 spawn**被拒（本通道也吃这套按 kind 共享的闸）。
 */

import { resetBus } from '../../core/bus';
import { createStore, type CoreStore } from '../../core/store';
import { createTaskManager } from '../../core/task';
import type {
  AgentKind,
  CharacterTask,
  CharacterView,
  DetectedAgent,
} from '../../core/types';
import { createCliTransport, createOpenclawAdapter } from '../services/cli-transport';
import { classifyRateLimitKind } from '../services/cli-transport/rate-limit-breaker';
import type { RateLimitKind, TransportEvent } from '../services/cli-transport/transport';
import {
  createTaskService,
  type TaskTransportFactory,
} from '../services/task-service';

import { collect, createFakeProcessFactory } from './helpers/fake-process';

// ============================================================================
// 真机原文（任务归档 task-artifacts/*/session.log 的 failed 事件 reason；归档里的 reason 本身截到 200 字符）
// ============================================================================

/**
 * 原文 1（task_1796601285010_7 / task_1796653507048_12）：终局汇总行，一行里嵌着多个 JSON 对象 ——
 * 整段解析不了，类型码只能按字面刨。归档里的 reason 截到 200 字符（到 `…"message":"Yo…` 为止），
 * 后半句按派单信封里抄录的真机原文补全（分类靠的就是这句）。
 */
const ALL_MODELS_FAILED_FULL =
  'All models failed (4): newapi/glm-5.4: 429: {"error":{"message":"[Malformed diagnostic JSON redacted]","type":"1310"},"type":"error"} (rate_limit) | kimi/k3.1-pro: 429: {"error":{"message":"You\'ve reached your weekly (7-day) usage limit. Your quota will reset when the current 7-day window ends."}}';

/** 原文 2（task_1796503752044_1）：终局错误 + MiniMax Token Plan 厂商码 2056。 */
const TOKEN_PLAN_REJECTED =
  'API Error: Request rejected (429) · 已达到 Token Plan 用量上限：请升级 Token Plan 套餐或购买积分补充用量。 (2056)';

/**
 * 原文 3 的 openclaw 信封形状：new-api 的 5 小时额度。文案与类型取自归档
 * （task_1796724887966_1：`[1308][已达到 5 小时的使用上限。…]`、type `1308` / `1310`），
 * 外壳按 `All models failed (N): …: 429: {…} (rate_limit)` 的真机形状拼。
 */
const FIVE_HOUR_MESSAGE = '[1308][已达到 5 小时的使用上限。您的限额将在 2026-12-08 19:29:16 重置。]';
const fiveHourEnvelope = (type: string): string =>
  `All models failed (1): newapi/glm-5.3-flash: 429: {"error":{"message":"${FIVE_HOUR_MESSAGE}","type":"${type}"},"type":"error"} (rate_limit)`;

/** 终局错误信封外壳（真机形状）。 */
const errorEnvelope = (message: string): string =>
  JSON.stringify({ ok: false, error: { type: 'cli_error', message } });

// ============================================================================
// 1. 分类器：新补的两条配额判据
// ============================================================================

describe('分类器：openclaw 真机的两条配额文案进 quota_exhausted（task_1796765158931_4）', () => {
  const kindOf = (text: string): RateLimitKind =>
    classifyRateLimitKind({ numericCodes: [], typeCodes: [], texts: [text] });

  test('英文：reached / hit / exceeded … usage limit ⇒ quota_exhausted（kimi 的周额度）', () => {
    expect(kindOf("You've reached your weekly (7-day) usage limit. Your quota will reset when the current 7-day window ends.")).toBe('quota_exhausted');
    expect(kindOf("You've hit the org's usage-limit for this model")).toBe('quota_exhausted');
    expect(kindOf('exceeded your weekly usage limit')).toBe('quota_exhausted');
  });

  test('中文：已达 / 已达到 / 超过 / 超出 … 使用上限 ⇒ quota_exhausted（new-api 的 5 小时额度）', () => {
    expect(kindOf('已达到 5 小时的使用上限')).toBe('quota_exhausted');
    expect(kindOf(FIVE_HOUR_MESSAGE)).toBe('quota_exhausted');
    expect(kindOf('本次请求已超过该分组的使用上限')).toBe('quota_exhausted');
  });

  test('三条真机原文在 adapter 的证据口径下都是 quota_exhausted（改之前：原文 1 / 3 是 transient）', () => {
    // 原文 1：括号里没有 3–5 位的数字码，类型码只有 1310 —— 全靠文案判。
    expect(
      classifyRateLimitKind({ numericCodes: [], typeCodes: ['1310'], texts: [ALL_MODELS_FAILED_FULL] })
    ).toBe('quota_exhausted');
    // 原文 2：厂商码 2056（改动前已是 quota_exhausted，回归守护）。
    expect(
      classifyRateLimitKind({ numericCodes: [429, 2056], typeCodes: [], texts: [TOKEN_PLAN_REJECTED] })
    ).toBe('quota_exhausted');
    // 原文 3：类型码 1308 / 1310 不认（语义没有文档可查），靠「已达到 … 使用上限」。
    for (const type of ['1308', '1310']) {
      expect(
        classifyRateLimitKind({ numericCodes: [], typeCodes: [type], texts: [fiveHourEnvelope(type)] })
      ).toBe('quota_exhausted');
    }
  });

  test('对照：裸 429 / 普通 rate_limit ⇒ 仍是 transient', () => {
    expect(kindOf('429')).toBe('transient');
    expect(kindOf('429 Too Many Requests')).toBe('transient');
    expect(kindOf('429: {"message":"slow down","type":"rate_limit_error"}')).toBe('transient');
    expect(classifyRateLimitKind({ numericCodes: [429], typeCodes: ['rate_limit'], texts: [] })).toBe(
      'transient'
    );
  });

  test('对照：只有「使用上限」字样、没有耗尽动作的句子 ⇒ 仍是 transient（宁窄勿宽）', () => {
    expect(kindOf('本套餐的使用上限为每小时 1000 次')).toBe('transient');
    expect(kindOf('使用上限将在下一个计费周期重置')).toBe('transient');
    expect(kindOf('usage limit: 1000 req/h')).toBe('transient');
    expect(kindOf('usage_limit')).toBe('transient');
  });

  test('对照：厂商数字类型 1308 / 1310 没有配额文案 ⇒ 不算配额耗尽（不把这两个码加进配额码表）', () => {
    expect(
      classifyRateLimitKind({ numericCodes: [], typeCodes: ['1308', '1310'], texts: ['429'] })
    ).toBe('transient');
  });
});

// ============================================================================
// 2. runtime：openclaw 的 429 终局信封 ⇒ 流以 error{rate_limited} 收尾
// ============================================================================

describe('runtime：openclaw 的上游 429 终局信封 ⇒ error{rate_limited}（不再落 cli_error）', () => {
  const lastErrorOf = (events: readonly TransportEvent[]): Extract<TransportEvent, { readonly type: 'error' }> => {
    const last = events[events.length - 1];
    if (last === undefined || last.type !== 'error') throw new Error('流应以一条 error 收尾');
    return last;
  };

  test('假 CLI 打印真机原文 1 的信封并以非 0 退出 ⇒ 流以 error{rate_limited, quota_exhausted} 收尾', async () => {
    const fake = createFakeProcessFactory({ stdout: [errorEnvelope(ALL_MODELS_FAILED_FULL)], exitCode: 1 });
    const transport = createCliTransport(createOpenclawAdapter(), { factory: fake.factory });

    const events = await collect(transport.spawn('跑一个'));

    expect(events).toHaveLength(1);
    const error = lastErrorOf(events);
    expect(error.code).toBe('rate_limited');
    expect(error.rateLimitKind).toBe('quota_exhausted');
    expect(error.evidence).toContain('All models failed');
    expect(error.evidence).toContain("You've reached your weekly (7-day) usage limit");
    // 只拉起过主命令这一个进程（结构化限流路径不执行远端中止）。
    expect(fake.calls).toHaveLength(1);
  });

  test('真机原文 2 / 3 的信封同样以 rate_limited 收尾；不带 429 的信封仍是 cli_error', async () => {
    const run = async (
      message: string
    ): Promise<readonly Extract<TransportEvent, { readonly type: 'error' }>[]> => {
      const fake = createFakeProcessFactory({ stdout: [errorEnvelope(message)], exitCode: 1 });
      const events = await collect(
        createCliTransport(createOpenclawAdapter(), { factory: fake.factory }).spawn('跑一个')
      );
      return events.filter((event): event is Extract<TransportEvent, { readonly type: 'error' }> =>
        event.type === 'error'
      );
    };

    const tokenPlan = await run(TOKEN_PLAN_REJECTED);
    expect(tokenPlan).toHaveLength(1);
    expect(tokenPlan[0]?.code).toBe('rate_limited');
    expect(tokenPlan[0]?.rateLimitKind).toBe('quota_exhausted');
    expect(tokenPlan[0]?.evidence).toContain('2056');

    const fiveHour = await run(fiveHourEnvelope('1308'));
    expect(fiveHour).toHaveLength(1);
    expect(fiveHour[0]?.code).toBe('rate_limited');
    expect(fiveHour[0]?.rateLimitKind).toBe('quota_exhausted');
    expect(fiveHour[0]?.evidence).toContain('已达到 5 小时的使用上限');

    // 对照：不带 429 的信封 ⇒ 仍是 cli_error（文案逐字相同）；既有行为里它后面还会照旧补一条
    // nonzero_exit（进程非 0 退出）—— 这一条不受本单影响。
    const plain = await run('unknown character: ops');
    expect(plain[0]?.code).toBe('cli_error');
    expect(plain[0]?.message).toBe('unknown character: ops');
    expect(plain.at(-1)?.code).toBe('nonzero_exit');
  });
});

// ============================================================================
// 3. 熔断：openclaw 角色的任务吃按 kind 共享的闸
// ============================================================================

describe('熔断：openclaw 通道也吃这套（task_1796765158931_4）', () => {
  const openclawCharacter: CharacterView = {
    id: 'ch-oc',
    name: '砌墨',
    persona: '先把状态画清楚。',
    level: 1,
    experience: 0,
    agentKind: 'openclaw',
    skinId: null,
    externalSessionId: null,
  };

  /** 出队守门要认它是「已安装的 agent」。 */
  const detectedOpenclaw: DetectedAgent = {
    kind: 'openclaw',
    tier: 'T1',
    installed: true,
    status: 'installed',
    version: '2026.12.1',
    path: '/usr/local/bin/openclaw',
  };

  /** 让事件循环跑几拍（执行环只靠微任务 / 宏任务推进）。 */
  async function tick(times = 6): Promise<void> {
    for (let index = 0; index < times; index += 1) {
      await Promise.resolve();
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  }

  test('openclaw 角色的任务以 rate_limited 失败 ⇒ 开闸 ⇒ 冷却期内再派给 openclaw 角色的任务零 spawn 被拒', async () => {
    const at = 5_000_000;
    const now = (): number => at; // 时钟不动 ⇒ 冷却期永远不会过去
    resetBus();
    const store: CoreStore = createStore();
    store.setState((state) => ({
      ...state,
      characters: [openclawCharacter],
      detectedAgents: [detectedOpenclaw],
      units: [],
    }));
    let idSeq = 0;
    const manager = createTaskManager({
      store,
      now: () => 1234,
      createId: (prefix) => `${prefix}_${++idSeq}`,
    });
    // 真实的 openclaw adapter + 真实的传输运行时；只有进程是假的（打印真机原文 1 的信封、非 0 退出）。
    const fake = createFakeProcessFactory({ stdout: [errorEnvelope(ALL_MODELS_FAILED_FULL)], exitCode: 1 });
    let transports = 0;
    const factory: TaskTransportFactory = (kind: AgentKind) => {
      transports += 1;
      expect(kind).toBe('openclaw');
      return createCliTransport(createOpenclawAdapter(), { factory: fake.factory });
    };
    const service = createTaskService({
      getState: () => store.getState(),
      createTransport: factory,
      taskManager: manager,
      persistTask: () => { /* 落库不观测 */ },
      rateLimitBreaker: { now, baseCooldownMs: 1_000, maxCooldownMs: 8_000 },
    });
    service.start();

    const statusOf = (taskId: string): { status: string; output: string } | null => {
      const found = store.getState().tasks?.find((task) => task.id === taskId);
      return found ? { status: found.status, output: found.output } : null;
    };

    // ① 第一条任务：真实 adapter 把 429 信封翻成 rate_limited ⇒ 任务 failed（不是「CLI 报错」）。
    const first = manager.assignTask({ characterId: openclawCharacter.id, prompt: '跑一个' });
    expect(first).not.toBeNull();
    await tick();
    expect(fake.calls).toHaveLength(1);
    expect(transports).toBe(1);
    const firstStatus = statusOf((first as CharacterTask).id);
    expect(firstStatus?.status).toBe('failed');
    expect(firstStatus?.output).toContain('限流');
    expect(firstStatus?.output).not.toContain('CLI 报错');

    // ② 冷却期内：再派给同一个 openclaw 角色 —— 快速失败，**不新增真实 spawn**。
    const second = manager.assignTask({ characterId: openclawCharacter.id, prompt: '再跑一个' });
    expect(second).not.toBeNull();
    await tick();
    expect(fake.calls).toHaveLength(2); // ← 只有第一单 + 心跳探针（第二条任务没拉起业务进程）
    expect(transports).toBe(1); // transport 实例按 kind 复用：探针走同一条 transport，不再建新实例
    const secondStatus = statusOf((second as CharacterTask).id);
    expect(secondStatus?.status).toBe('failed');
    expect(secondStatus?.output).toContain('等待心跳确认');

    // 派单时传给传输的入参没有会话 id：adapter 的 prepare 自己种 uuid（--session-id 落在命令行里）。
    expect(fake.calls[0]?.args.slice(0, 2)).toEqual(['agent', '--session-id']);
  });
});

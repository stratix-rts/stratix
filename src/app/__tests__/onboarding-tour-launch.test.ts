/**
 * 单测：轻引导（三步）的启动判定与编排（task_212_02）—— src/app/main/onboarding-tour-launch.ts。
 *
 * 守的口径：
 *   ① shouldAutoStartTour 五条判定逐条（五个布尔位全量比对，不许「顺手多翻一位」）；
 *   ② 全组合不变量（36 种事实组合：autoStart / dismiss 恰一为真、迁移位与 dismiss 同进退…）；
 *   ③ resolveTourLaunchFacts：端口正常返回 / 抛错 / 同步抛错 / 回执形状不合法 / 超时（假定时器）/
 *      迟到结果不生效 / 旧标记如实带出；
 *   ④ settleTourRequest：上限等待的单点实现（迁移那次 PUT 也走它）；
 *   ⑤ launchOnboardingTour：八条分支逐条（记账假组件 —— 看它被怎么驱动）；
 *   ⑥ 编排 + **真组件**接在一起：每条分支落到 DOM / localStorage 上到底是什么样；
 *   ⑦ 与真实客户端（createBackendPreferencesClient，只换 fetchImpl）接在一起：真端口的失败形态
 *      确实落成「读不到」。
 *
 * 纯函数部分不碰 DOM；⑥ 要真组件，所以整份文件用 jsdom。
 *
 * @jest-environment jsdom
 */

import {
  launchOnboardingTour,
  resolveTourLaunchFacts,
  settleTourRequest,
  shouldAutoStartTour,
  type TourLaunchDecision,
  type TourLaunchFacts,
  type TourLaunchPorts,
} from '../main/onboarding-tour-launch';
// 真实客户端（task_212_01 的端口实现）：只替换 fetchImpl —— 验「真端口的失败形态」确实落成「读不到」。
import { createBackendPreferencesClient } from '../services/backend-preferences-client';
// 真组件：⑥ 段把编排直接驱动到 DOM 上（组合根之外唯一这么接的地方）。
import {
  mountOnboardingTour,
  ONBOARDING_TOUR_DONE_EVENT,
  ONBOARDING_TOUR_DONE_KEY,
  ONBOARDING_TOUR_TAG,
  type OnboardingTourBackend,
  type OnboardingTourStep,
  type StratOnboardingTourElement,
} from '../../hud/components/onboarding-tour/onboarding-tour';

const NONE: TourLaunchDecision = {
  autoStart: false, dismiss: false, saveDone: false, clearLegacy: false, migrateLegacy: false,
};

/** 五位底座 + 只翻给定的位。 */
function only(partial: Partial<TourLaunchDecision>): TourLaunchDecision {
  return { ...NONE, ...partial };
}

function facts(partial: Partial<TourLaunchFacts> = {}): TourLaunchFacts {
  return {
    backendKnown: true,
    tourDone: false,
    historyTasks: 0,
    legacyDone: false,
    ...partial,
  };
}

describe('shouldAutoStartTour：五条判定逐条（task_212_02）', () => {
  test('① 后端读不到 ⇒ autoStart，其余四位全 false（不管后端位 / 旧标记写成什么）', () => {
    expect(shouldAutoStartTour(facts({ backendKnown: false, tourDone: null, historyTasks: null, legacyDone: true })))
      .toEqual(only({ autoStart: true }));
    expect(shouldAutoStartTour(facts({ backendKnown: false, tourDone: null, historyTasks: null, legacyDone: false })))
      .toEqual(only({ autoStart: true }));
    // 回退口径不看后端位：就算事实里混进了「走过 / 有历史」，读不到就是读不到。
    expect(shouldAutoStartTour(facts({ backendKnown: false, tourDone: true, historyTasks: 9, legacyDone: false })))
      .toEqual(only({ autoStart: true }));
  });

  test('② 后端说走过 ⇒ 只 dismiss（不自动弹、不写后端、不动旧键）', () => {
    expect(shouldAutoStartTour(facts({ tourDone: true }))).toEqual(only({ dismiss: true }));
    // 历史任务数 / 旧标记都不改变结论：走过就是走过。
    expect(shouldAutoStartTour(facts({ tourDone: true, historyTasks: 7 }))).toEqual(only({ dismiss: true }));
    expect(shouldAutoStartTour(facts({ tourDone: true, historyTasks: null }))).toEqual(only({ dismiss: true }));
    expect(shouldAutoStartTour(facts({ tourDone: true, legacyDone: true }))).toEqual(only({ dismiss: true }));
  });

  test('③ 没走过、有历史任务（老用户）⇒ dismiss + saveDone（直接落 true，不走迁移）', () => {
    expect(shouldAutoStartTour(facts({ historyTasks: 1 }))).toEqual(only({ dismiss: true, saveDone: true }));
    expect(shouldAutoStartTour(facts({ historyTasks: 42 }))).toEqual(only({ dismiss: true, saveDone: true }));
    // 老用户机器上残留旧标记：仍然按老用户落 true，不翻迁移位。
    expect(shouldAutoStartTour(facts({ historyTasks: 3, legacyDone: true })))
      .toEqual(only({ dismiss: true, saveDone: true }));
  });

  test('④ 没走过、没历史（0 或读不到）、有旧标记 ⇒ migrateLegacy + dismiss + clearLegacy', () => {
    expect(shouldAutoStartTour(facts({ historyTasks: 0, legacyDone: true })))
      .toEqual(only({ dismiss: true, migrateLegacy: true, clearLegacy: true }));
    // 历史任务数读不到（null）不编 0，但结论相同：有旧标记就搬。
    expect(shouldAutoStartTour(facts({ historyTasks: null, legacyDone: true })))
      .toEqual(only({ dismiss: true, migrateLegacy: true, clearLegacy: true }));
  });

  test('⑤ 没走过、没旧标记（真·新用户）⇒ 只 autoStart', () => {
    expect(shouldAutoStartTour(facts({ historyTasks: 0, legacyDone: false }))).toEqual(only({ autoStart: true }));
    expect(shouldAutoStartTour(facts({ historyTasks: null, legacyDone: false }))).toEqual(only({ autoStart: true }));
  });

  test('全组合不变量：36 种事实组合下，五位之间该成立的关系都成立', () => {
    const knowns = [true, false] as const;
    const dones = [true, false, null] as const;
    const histories = [0, 5, null] as const;
    const legacies = [true, false] as const;
    let checked = 0;
    for (const backendKnown of knowns) {
      for (const tourDone of dones) {
        for (const historyTasks of histories) {
          for (const legacyDone of legacies) {
            const input = facts({ backendKnown, tourDone, historyTasks, legacyDone });
            const decision = shouldAutoStartTour(input);
            checked += 1;
            // 弹与不弹恰好二选一。
            expect(decision.autoStart !== decision.dismiss).toBe(true);
            // 不弹才谈得上写后端 / 迁移。
            if (decision.saveDone || decision.migrateLegacy) expect(decision.dismiss).toBe(true);
            // 迁移位与「成功后清旧键」同进退，且迁移不与「老用户直接落 true」同时成立。
            expect(decision.clearLegacy).toBe(decision.migrateLegacy);
            if (decision.migrateLegacy) expect(decision.saveDone).toBe(false);
            // 后端读不到：只有 autoStart 一位为真。
            if (!backendKnown) expect(decision).toEqual(only({ autoStart: true }));
            // 位数不多不少（防将来加位漏了补底座）。
            expect(Object.keys(decision).sort()).toEqual(
              ['autoStart', 'clearLegacy', 'dismiss', 'migrateLegacy', 'saveDone']
            );
          }
        }
      }
    }
    expect(checked).toBe(36);
  });

  test('纯函数：不改输入、同输入同输出、输出不可改', () => {
    const input = Object.freeze(facts({ legacyDone: true }));
    const first = shouldAutoStartTour(input);
    expect(shouldAutoStartTour(input)).toEqual(first);
    expect(input).toEqual(facts({ legacyDone: true }));
    expect(Object.isFrozen(first)).toBe(true);
  });
});

describe('resolveTourLaunchFacts：把判定要的事实凑齐', () => {
  const noLegacy = (): boolean => false;

  test('端口正常返回 ⇒ backendKnown，tourDone / historyTasks 原样带出（含 null），旧标记取调用方的值', async () => {
    await expect(resolveTourLaunchFacts({
      load: async () => ({ tourDone: true, historyTasks: 12 }),
      timeoutMs: 3000,
      legacyDone: () => true,
    })).resolves.toEqual({ backendKnown: true, tourDone: true, historyTasks: 12, legacyDone: true });

    await expect(resolveTourLaunchFacts({
      load: async () => ({ tourDone: false, historyTasks: null }),
      timeoutMs: 3000,
      legacyDone: noLegacy,
    })).resolves.toEqual({ backendKnown: true, tourDone: false, historyTasks: null, legacyDone: false });
  });

  test('load() reject ⇒ 按读不到：backendKnown false，tourDone / historyTasks 都是 null（不编 0 / false）', async () => {
    await expect(resolveTourLaunchFacts({
      load: async () => { throw new Error('ECONNREFUSED'); },
      timeoutMs: 3000,
      legacyDone: noLegacy,
    })).resolves.toEqual({ backendKnown: false, tourDone: null, historyTasks: null, legacyDone: false });
  });

  test('load() 同步抛错 ⇒ 同样按读不到（不把异常抛给调用方）', async () => {
    const load = (): Promise<{ tourDone: boolean; historyTasks: number | null }> => {
      throw new TypeError('port is not a function');
    };
    await expect(resolveTourLaunchFacts({ load, timeoutMs: 3000, legacyDone: noLegacy }))
      .resolves.toEqual({ backendKnown: false, tourDone: null, historyTasks: null, legacyDone: false });
  });

  test('回执形状不合法（缺字段 / 类型不对）⇒ 按读不到，不拿 undefined 当 0 用', async () => {
    const bad = [
      { tourDone: 'yes', historyTasks: 1 },
      { tourDone: false },
      { tourDone: false, historyTasks: undefined },
      { tourDone: false, historyTasks: Number.NaN },
      null,
    ];
    for (const snapshot of bad) {
      await expect(resolveTourLaunchFacts({
        load: async () => snapshot as never,
        timeoutMs: 3000,
        legacyDone: noLegacy,
      })).resolves.toEqual({ backendKnown: false, tourDone: null, historyTasks: null, legacyDone: false });
    }
  });

  test('读不到时旧标记照样如实带出（回退口径靠它认旧用户）', async () => {
    await expect(resolveTourLaunchFacts({
      load: async () => { throw new Error('offline'); },
      timeoutMs: 3000,
      legacyDone: () => true,
    })).resolves.toEqual({ backendKnown: false, tourDone: null, historyTasks: null, legacyDone: true });
  });

  test('旧标记读口抛错 ⇒ 按 false', async () => {
    await expect(resolveTourLaunchFacts({
      load: async () => ({ tourDone: false, historyTasks: 0 }),
      timeoutMs: 3000,
      legacyDone: (): boolean => { throw new Error('SecurityError'); },
    })).resolves.toEqual({ backendKnown: true, tourDone: false, historyTasks: 0, legacyDone: false });
  });
});

describe('resolveTourLaunchFacts：超时与迟到结果（假定时器）', () => {
  beforeEach(() => { jest.useFakeTimers(); });
  afterEach(() => { jest.useRealTimers(); });

  test('load() 超过 timeoutMs 没回来 ⇒ 按读不到（绝不让引导无限期不出现）', async () => {
    const pending = resolveTourLaunchFacts({
      load: () => new Promise(() => undefined),   // 永远不回来
      timeoutMs: 3000,
      legacyDone: () => false,
    });
    await Promise.resolve();
    await Promise.resolve();
    // 还没到点：仍悬着（不提前放弃）。
    let settled = false;
    void pending.then(() => { settled = true; });
    await Promise.resolve();
    expect(settled).toBe(false);

    jest.advanceTimersByTime(2999);
    await Promise.resolve();
    expect(settled).toBe(false);

    jest.advanceTimersByTime(1);
    await expect(pending).resolves.toEqual({
      backendKnown: false, tourDone: null, historyTasks: null, legacyDone: false,
    });
  });

  test('超时后迟到的结果不再生效', async () => {
    let resolveLoad: ((snapshot: { tourDone: boolean; historyTasks: number | null }) => void) | null = null;
    const pending = resolveTourLaunchFacts({
      load: () => new Promise((resolve) => { resolveLoad = resolve; }),
      timeoutMs: 3000,
      legacyDone: () => false,
    });
    // load() 已被调用（挂着没回）—— 用假定时器推到点。
    expect(resolveLoad).not.toBeNull();
    jest.advanceTimersByTime(3000);
    const facts = await pending;
    expect(facts).toEqual({ backendKnown: false, tourDone: null, historyTasks: null, legacyDone: false });

    // 迟到：后端这时才回话（说「走过、有历史」）。
    resolveLoad!({ tourDone: true, historyTasks: 99 });
    await Promise.resolve();
    await Promise.resolve();
    jest.advanceTimersByTime(10_000);

    // 已结算的事实一个字节都没变。
    expect(facts).toEqual({ backendKnown: false, tourDone: null, historyTasks: null, legacyDone: false });
  });

  test('迟到的是 reject 也不会炸（拒绝处理器一开始就挂着）', async () => {
    let rejectLoad: ((error: Error) => void) | null = null;
    const pending = resolveTourLaunchFacts({
      load: () => new Promise((_resolve, reject) => { rejectLoad = reject; }),
      timeoutMs: 3000,
      legacyDone: () => false,
    });
    expect(rejectLoad).not.toBeNull();
    jest.advanceTimersByTime(3000);
    const facts = await pending;
    expect(facts.backendKnown).toBe(false);

    rejectLoad!(new Error('late failure'));
    await Promise.resolve();
    await Promise.resolve();
    jest.advanceTimersByTime(1000);
    expect(facts.backendKnown).toBe(false);
  });

  test('到点前回来 ⇒ 用真结果；计时器随结算清掉（不留悬垂定时器）', async () => {
    const started = jest.getTimerCount();
    const pending = resolveTourLaunchFacts({
      load: async () => ({ tourDone: true, historyTasks: 3 }),
      timeoutMs: 3000,
      legacyDone: () => false,
    });
    expect(jest.getTimerCount()).toBe(started + 1);
    await expect(pending).resolves.toEqual({ backendKnown: true, tourDone: true, historyTasks: 3, legacyDone: false });
    expect(jest.getTimerCount()).toBe(started);
  });

  test('超时结算后计时器同样清掉', async () => {
    const started = jest.getTimerCount();
    const pending = resolveTourLaunchFacts({
      load: () => new Promise(() => undefined),
      timeoutMs: 3000,
      legacyDone: () => false,
    });
    jest.advanceTimersByTime(3000);
    await pending;
    expect(jest.getTimerCount()).toBe(started);
  });
});

describe('settleTourRequest：一次后端调用的上限等待', () => {
  describe('真实定时器下', () => {
    test('按时回来 ⇒ 原样返回', async () => {
      await expect(settleTourRequest(async () => ({ tourDone: true, historyTasks: 1 }), 3000))
        .resolves.toEqual({ tourDone: true, historyTasks: 1 });
    });

    test('reject ⇒ null；同步抛错 ⇒ null；回的不是 Promise ⇒ 包成已结算（不炸）', async () => {
      await expect(settleTourRequest(async () => { throw new Error('boom'); }, 3000)).resolves.toBeNull();
      await expect(settleTourRequest((): Promise<number> => { throw new TypeError('sync'); }, 3000)).resolves.toBeNull();
      // 不规范的实现（回了个普通值）：包一层再结算，不炸。
      await expect(settleTourRequest(() => 42 as unknown as Promise<number>, 3000)).resolves.toBe(42);
    });
  });

  describe('假定时器下', () => {
    beforeEach(() => { jest.useFakeTimers(); });
    afterEach(() => { jest.useRealTimers(); });

    test('超时 ⇒ null；之后再回来也不改结果', async () => {
      let resolveLate: ((value: string) => void) | null = null;
      const pending = settleTourRequest(() => new Promise<string>((resolve) => { resolveLate = resolve; }), 3000);
      jest.advanceTimersByTime(3000);
      await expect(pending).resolves.toBeNull();
      resolveLate!('late');
      await Promise.resolve();
      await Promise.resolve();
      await expect(pending).resolves.toBeNull();
    });
  });
});

// ============================================================================
// launchOnboardingTour：八条分支逐条（记账假组件 —— 只看它被怎么驱动）
// ============================================================================

interface FakeTour {
  readonly target: {
    start(options?: { readonly force?: boolean }): void;
    setDone(done: true): void;
    backend: unknown;
  };
  readonly starts: Array<[{ readonly force?: boolean } | undefined]>;
  readonly setDones: true[];
}

function fakeTour(): FakeTour {
  const starts: FakeTour['starts'] = [];
  const setDones: true[] = [];
  return {
    starts,
    setDones,
    target: {
      backend: { tag: 'backend-narrow-port' },
      start: (options) => { starts.push([options]); },
      setDone: (done) => { setDones.push(done); },
    },
  };
}

interface PortsOptions {
  readonly load?: () => Promise<{ tourDone: boolean; historyTasks: number | null }>;
  readonly save?: (done: boolean) => Promise<{ tourDone: boolean; historyTasks: number | null }>;
  readonly legacyDone?: boolean;
  /** clearLegacy 抛错（模拟隐私模式清不掉旧键）。 */
  readonly clearLegacyThrows?: boolean;
  /** 一上来就已卸载。 */
  readonly disposed?: boolean;
}

interface PortsHarness {
  readonly ports: TourLaunchPorts;
  /** clearLegacy 被调的记录。 */
  readonly cleared: number[];
  /** 把 isDisposed 的答案翻成 true（模拟等后端期间组合根卸载）。 */
  readonly dispose: () => void;
}

/** 按选项拼一份 ports（旧键读写是记账替身 —— 这一段只看假组件被怎么驱动）。 */
function portsOf(tour: FakeTour, options: PortsOptions = {}): PortsHarness {
  const cleared: number[] = [];
  let disposed = options.disposed ?? false;
  return {
    cleared,
    dispose: () => { disposed = true; },
    ports: {
      ...(options.load ? { load: options.load } : {}),
      ...(options.save ? { save: options.save } : {}),
      legacyDone: () => options.legacyDone ?? false,
      clearLegacy: () => {
        if (options.clearLegacyThrows) throw new Error('SecurityError');
        cleared.push(1);
      },
      tour: tour.target,
      isDisposed: () => disposed,
    },
  };
}

/** 把微任务排干：编排链路有两层 await（事实 → 判定 → 分支），多冲几拍才走到「迁移的 PUT 已发出」。 */
async function drainMicrotasks(ticks = 30): Promise<void> {
  for (let i = 0; i < ticks; i += 1) await Promise.resolve();
}

type Snapshot = { tourDone: boolean; historyTasks: number | null };
type Load = () => Promise<Snapshot>;
type Save = (done: boolean) => Promise<Snapshot>;

const loadSaying = (tourDone: boolean, historyTasks: number | null = 0): Load =>
  async () => ({ tourDone, historyTasks });
/** 记账的写口：回「已走过」的快照。 */
const saveRecording = (calls: boolean[] = []): Save =>
  (done) => { calls.push(done); return Promise.resolve({ tourDone: true, historyTasks: null }); };

describe('launchOnboardingTour：八条分支逐条', () => {
  test('端口缺席（非 service 拓扑）⇒ 摘掉后端窄口 + 直接 start()（不带 force）', async () => {
    const tour = fakeTour();
    const h = portsOf(tour);
    await expect(launchOnboardingTour(h.ports, 3000)).resolves.toBe('port-absent');
    expect(tour.starts).toEqual([[undefined]]);
    expect(tour.setDones).toEqual([]);
    expect(tour.target.backend).toBeNull();
  });

  test('后端读得到 · 新用户 ⇒ start()；后端窄口留着（收场写后端）；不写后端', async () => {
    const tour = fakeTour();
    const saves: boolean[] = [];
    const h = portsOf(tour, { load: loadSaying(false, 0), save: saveRecording(saves) });
    await expect(launchOnboardingTour(h.ports, 3000)).resolves.toBe('auto-started');
    expect(tour.starts).toEqual([[undefined]]);
    expect(tour.target.backend).not.toBeNull();
    expect(tour.setDones).toEqual([]);
    expect(saves).toEqual([]);
  });

  test('后端说走过 ⇒ setDone(true)；不 start、不写后端、不清旧键', async () => {
    const tour = fakeTour();
    const saves: boolean[] = [];
    const h = portsOf(tour, { load: loadSaying(true), save: saveRecording(saves), legacyDone: true });
    await expect(launchOnboardingTour(h.ports, 3000)).resolves.toBe('dismissed');
    expect(tour.setDones).toEqual([true]);
    expect(tour.starts).toEqual([]);
    expect(saves).toEqual([]);
    expect(h.cleared).toEqual([]);
  });

  test('后端读得到 · 老用户（有历史任务）⇒ 落 true（不等）+ setDone(true)；残留的旧标记也不走迁移', async () => {
    const tour = fakeTour();
    const saves: boolean[] = [];
    let settleSave: (() => void) | null = null;
    let saveSettled = false;
    const h = portsOf(tour, {
      load: loadSaying(false, 2),
      save: (done) => {
        saves.push(done);
        // 一个一直不回的写入（由本用例手动结算）：证明启动没在等它。
        return new Promise((resolve) => {
          settleSave = () => { saveSettled = true; resolve({ tourDone: true, historyTasks: 2 }); };
        });
      },
      legacyDone: true,
    });
    await expect(launchOnboardingTour(h.ports, 3000)).resolves.toBe('saved');
    expect(saveSettled).toBe(false); // 没等那次 PUT
    expect(tour.setDones).toEqual([true]);
    expect(tour.starts).toEqual([]);
    expect(saves).toEqual([true]);
    expect(h.cleared).toEqual([]); // 老用户不迁移、不清旧键
    settleSave!(); // 结算挂着的写入（不留悬垂 promise）
  });

  test('后端读得到 · 没历史（0 / 读不到）· 有旧标记 ⇒ 等迁移那次 PUT；成功 ⇒ 清旧键 + setDone(true)', async () => {
    for (const historyTasks of [0, null] as const) {
      const tour = fakeTour();
      const saves: boolean[] = [];
      const h = portsOf(tour, { load: loadSaying(false, historyTasks), save: saveRecording(saves), legacyDone: true });
      await expect(launchOnboardingTour(h.ports, 3000)).resolves.toBe('migrated');
      expect(saves).toEqual([true]);
      expect(h.cleared).toEqual([1]);
      expect(tour.setDones).toEqual([true]);
      expect(tour.starts).toEqual([]);
    }
  });

  test('迁移的 PUT reject ⇒ 回退 start()；旧键不清、不 setDone', async () => {
    const tour = fakeTour();
    const h = portsOf(tour, {
      load: loadSaying(false, 0),
      save: async () => { throw new Error('HTTP 503'); },
      legacyDone: true,
    });
    await expect(launchOnboardingTour(h.ports, 3000)).resolves.toBe('migrate-failed');
    expect(tour.starts).toEqual([[undefined]]);
    expect(tour.setDones).toEqual([]);
    expect(h.cleared).toEqual([]);
  });

  test('迁移的 PUT 挂住不回 ⇒ 同一个上限到点按失败处理（假定时器）', async () => {
    jest.useFakeTimers();
    try {
      const tour = fakeTour();
      const h = portsOf(tour, {
        load: loadSaying(false, 0),
        save: () => new Promise(() => undefined),
        legacyDone: true,
      });
      const pending = launchOnboardingTour(h.ports, 3000);
      await drainMicrotasks();
      // 此刻：事实已读到、迁移的 PUT 已发出、它的 3 秒计时器已立（读的那只随结算清掉了）。
      expect(jest.getTimerCount()).toBe(1);
      jest.advanceTimersByTime(2999);
      await drainMicrotasks();
      // 没到点：还没结算。
      expect(tour.starts).toEqual([]);
      expect(jest.getTimerCount()).toBe(1);
      jest.advanceTimersByTime(1);
      await expect(pending).resolves.toBe('migrate-failed');
      expect(tour.starts).toEqual([[undefined]]);
      expect(h.cleared).toEqual([]);
    } finally {
      jest.useRealTimers();
    }
  });

  test('清旧键时抛错（隐私模式）⇒ 不影响结论：仍是 migrated + setDone(true)', async () => {
    const tour = fakeTour();
    const h = portsOf(tour, {
      load: loadSaying(false, 0),
      save: saveRecording(),
      legacyDone: true,
      clearLegacyThrows: true,
    });
    await expect(launchOnboardingTour(h.ports, 3000)).resolves.toBe('migrated');
    expect(tour.setDones).toEqual([true]);
    expect(tour.starts).toEqual([]);
  });

  test('后端读不到（GET reject）⇒ 整条链退回旧口径：摘掉后端窄口 + start()', async () => {
    const tour = fakeTour();
    const saves: boolean[] = [];
    const h = portsOf(tour, {
      load: async () => { throw new Error('ECONNREFUSED'); },
      save: saveRecording(saves),
    });
    await expect(launchOnboardingTour(h.ports, 3000)).resolves.toBe('auto-started');
    expect(tour.starts).toEqual([[undefined]]);
    expect(tour.target.backend).toBeNull(); // 收场因此写 localStorage（见真组件用例）
    expect(saves).toEqual([]);
    expect(tour.setDones).toEqual([]);
  });

  test('后端读不到 + 机器上有旧标记（离线老用户）⇒ 仍 start()：组件照旧看旧标记 ⇒ 不出现', async () => {
    const tour = fakeTour();
    const h = portsOf(tour, {
      load: async () => { throw new Error('offline'); },
      save: saveRecording(),
      legacyDone: true,
    });
    await expect(launchOnboardingTour(h.ports, 3000)).resolves.toBe('auto-started');
    expect(tour.starts).toEqual([[undefined]]);
    expect(tour.target.backend).toBeNull();
    expect(h.cleared).toEqual([]);
  });

  test('后端 GET 超时 ⇒ 同样退回旧口径（假定时器）', async () => {
    jest.useFakeTimers();
    try {
      const tour = fakeTour();
      const h = portsOf(tour, { load: () => new Promise(() => undefined), save: saveRecording() });
      const pending = launchOnboardingTour(h.ports, 3000);
      jest.advanceTimersByTime(3000);
      await expect(pending).resolves.toBe('auto-started');
      expect(tour.target.backend).toBeNull();
      expect(tour.starts).toEqual([[undefined]]);
    } finally {
      jest.useRealTimers();
    }
  });

  test('老用户分支的写入口同步抛错 ⇒ 不打扰启动（仍 setDone(true)）', async () => {
    const tour = fakeTour();
    const h = portsOf(tour, {
      load: loadSaying(false, 5),
      save: (): Promise<Snapshot> => { throw new TypeError('port is not a function'); },
    });
    await expect(launchOnboardingTour(h.ports, 3000)).resolves.toBe('saved');
    expect(tour.setDones).toEqual([true]);
  });

  test('调用时已卸载 ⇒ 什么都不碰', async () => {
    const tour = fakeTour();
    const h = portsOf(tour, { load: loadSaying(false, 0), save: saveRecording(), disposed: true });
    await expect(launchOnboardingTour(h.ports, 3000)).resolves.toBe('disposed');
    expect(tour.starts).toEqual([]);
    expect(tour.setDones).toEqual([]);
    expect(tour.target.backend).not.toBeNull();
  });

  test('等后端期间卸载 ⇒ 迟到的判定不碰组件', async () => {
    const tour = fakeTour();
    let answer: ((snapshot: Snapshot) => void) | null = null;
    const h = portsOf(tour, { load: () => new Promise((resolve) => { answer = resolve; }), save: saveRecording() });
    const pending = launchOnboardingTour(h.ports, 3000);
    // 在后端回话之前卸载。
    h.dispose();
    answer!({ tourDone: false, historyTasks: 0 });
    await expect(pending).resolves.toBe('disposed');
    expect(tour.starts).toEqual([]);
    expect(tour.setDones).toEqual([]);
    expect(tour.target.backend).not.toBeNull();
  });

  test('迁移等待期间卸载 ⇒ 迟到的成功也不清旧键、不碰组件', async () => {
    const tour = fakeTour();
    let answer: ((snapshot: Snapshot) => void) | null = null;
    const h = portsOf(tour, {
      load: loadSaying(false, 0),
      save: () => new Promise((resolve) => { answer = resolve; }),
      legacyDone: true,
    });
    const pending = launchOnboardingTour(h.ports, 3000);
    await drainMicrotasks();
    expect(answer).not.toBeNull(); // 迁移的 PUT 已发出（挂着没回）
    h.dispose();
    answer!({ tourDone: true, historyTasks: null });
    await expect(pending).resolves.toBe('disposed');
    expect(h.cleared).toEqual([]);
    expect(tour.setDones).toEqual([]);
    expect(tour.starts).toEqual([]);
  });

  test('组件在 setDone 上出了岔子 ⇒ 回退：摘掉后端窄口 + start()（引导不因此永远不出现）', async () => {
    const broken = fakeTour();
    broken.target.setDone = (): void => { throw new Error('boom'); };
    const h = portsOf(broken, { load: loadSaying(true), save: saveRecording() });
    await expect(launchOnboardingTour(h.ports, 3000)).resolves.toBe('fallback');
    expect(broken.starts).toEqual([[undefined]]);
    expect(broken.target.backend).toBeNull();
  });
});

// ============================================================================
// 编排 + 真组件：每条分支落到 DOM / localStorage 上到底是什么样
// ============================================================================

/** 三步假词表：目标是一个可造可见盒子的假元素（与 hud/__tests__/onboarding-tour.test.ts 同口径）。 */
function tourSteps(): OnboardingTourStep[] {
  const target = document.createElement('div');
  target.getBoundingClientRect = () =>
    ({ left: 10, top: 20, width: 100, height: 40, right: 110, bottom: 60, x: 10, y: 20 }) as DOMRect;
  return ['一', '二', '三'].map((title, index) => ({
    id: `s${index}`,
    title,
    text: `第 ${index + 1} 步`,
    target: () => target,
  }));
}

/** 挂真组件（可选后端窄口）+ 给编排用的 ports（旧键读写走**真** localStorage）。 */
function mountRealTour(
  load?: () => Promise<{ tourDone: boolean; historyTasks: number | null }>,
  save?: (done: boolean) => Promise<{ tourDone: boolean; historyTasks: number | null }>
): {
  readonly element: StratOnboardingTourElement;
  readonly host: HTMLElement;
  readonly ports: TourLaunchPorts;
  readonly dispose: () => void;
} {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const read = load;
  const write = save;
  const backend: OnboardingTourBackend | undefined =
    read && write
      ? {
          load: async () => read(),
          save: async (done: boolean) => write(done),
        }
      : undefined;
  const element = mountOnboardingTour(host, { steps: tourSteps(), ...(backend ? { backend } : {}) });
  let disposed = false;
  const ports: TourLaunchPorts = {
    ...(read && write ? { load: read, save: write } : {}),
    legacyDone: () => localStorage.getItem(ONBOARDING_TOUR_DONE_KEY) === '1',
    clearLegacy: () => { localStorage.removeItem(ONBOARDING_TOUR_DONE_KEY); },
    tour: element,
    isDisposed: () => disposed,
  };
  return { element, host, ports, dispose: () => { disposed = true; element.unmount(); host.remove(); } };
}

/** 点气泡里的「跳过」。 */
function skipTour(element: StratOnboardingTourElement): void {
  element.shadowRoot?.querySelector<HTMLElement>('[data-role="skip"]')?.click();
}

/** 让微任务跑完（save 的 rejection 处理器 / 不等待的写入都走微任务）。 */
async function flush(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

describe('编排 + 真组件（launchOnboardingTour 驱动 <strat-onboarding-tour>）', () => {
  beforeEach(() => { localStorage.clear(); document.body.innerHTML = ''; });
  afterEach(() => { localStorage.clear(); document.body.innerHTML = ''; });

  const mounted = (host: HTMLElement, element: StratOnboardingTourElement): boolean =>
    host.querySelector(ONBOARDING_TOUR_TAG) === element;

  test('后端读得到 · 新用户 ⇒ 引导出现；跳过 ⇒ 写后端一次、不写 localStorage', async () => {
    const saves: boolean[] = [];
    const h = mountRealTour(
      async () => ({ tourDone: false, historyTasks: 0 }),
      (done) => { saves.push(done); return Promise.resolve({ tourDone: done, historyTasks: 0 }); }
    );
    await expect(launchOnboardingTour(h.ports, 3000)).resolves.toBe('auto-started');

    expect(mounted(h.host, h.element)).toBe(true);
    expect(h.element.hidden).toBe(false);

    skipTour(h.element);
    await flush();
    expect(saves).toEqual([true]);
    expect(localStorage.getItem(ONBOARDING_TOUR_DONE_KEY)).toBeNull();
    expect(h.host.querySelector(ONBOARDING_TOUR_TAG)).toBeNull();
  });

  test('后端说走过 ⇒ 本体拆掉（不自动弹）；不写后端', async () => {
    const saves: boolean[] = [];
    const h = mountRealTour(
      async () => ({ tourDone: true, historyTasks: 0 }),
      (done) => { saves.push(done); return Promise.resolve({ tourDone: done, historyTasks: 0 }); }
    );
    await expect(launchOnboardingTour(h.ports, 3000)).resolves.toBe('dismissed');
    expect(h.host.querySelector(ONBOARDING_TOUR_TAG)).toBeNull();
    expect(saves).toEqual([]);
  });

  test('后端读得到 · 老用户（有历史任务）⇒ 不自动弹、本体拆掉；落 true 发出一次', async () => {
    const saves: boolean[] = [];
    const h = mountRealTour(
      async () => ({ tourDone: false, historyTasks: 6 }),
      (done) => { saves.push(done); return Promise.resolve({ tourDone: done, historyTasks: 6 }); }
    );
    await expect(launchOnboardingTour(h.ports, 3000)).resolves.toBe('saved');
    await flush();
    expect(h.host.querySelector(ONBOARDING_TOUR_TAG)).toBeNull();
    expect(saves).toEqual([true]);
  });

  test('旧标记一次性迁移：搬成功 ⇒ 旧键清掉、本体拆掉；下一次启动按后端说的「已走过」走', async () => {
    localStorage.setItem(ONBOARDING_TOUR_DONE_KEY, '1');
    let backendDone = false;
    const h = mountRealTour(
      async () => ({ tourDone: backendDone, historyTasks: 0 }),
      (done) => { backendDone = done; return Promise.resolve({ tourDone: done, historyTasks: 0 }); }
    );
    await expect(launchOnboardingTour(h.ports, 3000)).resolves.toBe('migrated');
    expect(localStorage.getItem(ONBOARDING_TOUR_DONE_KEY)).toBeNull();
    expect(h.host.querySelector(ONBOARDING_TOUR_TAG)).toBeNull();

    // 再启动一次（模拟下次打开）：旧键已清、后端说走过 ⇒ dismissed。
    const next = mountRealTour(
      async () => ({ tourDone: backendDone, historyTasks: 0 }),
      () => Promise.resolve({ tourDone: true, historyTasks: 0 })
    );
    await expect(launchOnboardingTour(next.ports, 3000)).resolves.toBe('dismissed');
    expect(next.host.querySelector(ONBOARDING_TOUR_TAG)).toBeNull();
  });

  test('迁移失败（PUT reject）⇒ 旧键留着、本体拆掉（组件照旧看旧标记 ⇒ 不出现，与从前一致）', async () => {
    localStorage.setItem(ONBOARDING_TOUR_DONE_KEY, '1');
    const h = mountRealTour(
      async () => ({ tourDone: false, historyTasks: 0 }),
      async () => { throw new Error('HTTP 503'); }
    );
    await expect(launchOnboardingTour(h.ports, 3000)).resolves.toBe('migrate-failed');
    expect(localStorage.getItem(ONBOARDING_TOUR_DONE_KEY)).toBe('1');
    expect(h.host.querySelector(ONBOARDING_TOUR_TAG)).toBeNull();
  });

  test('后端读不到（离线 / 超时）⇒ 整条链退回旧口径：引导照常出现；跳过 ⇒ 写 localStorage、不碰后端', async () => {
    const saves: boolean[] = [];
    const h = mountRealTour(
      async () => { throw new Error('ECONNREFUSED'); },
      (done) => { saves.push(done); return Promise.resolve({ tourDone: done, historyTasks: 0 }); }
    );
    await expect(launchOnboardingTour(h.ports, 3000)).resolves.toBe('auto-started');
    expect(h.element.hidden).toBe(false);
    expect(mounted(h.host, h.element)).toBe(true);

    skipTour(h.element);
    await flush();
    // ★ 关键：后端不通时「走完」仍要落盘 —— 否则每次启动都重弹。
    expect(localStorage.getItem(ONBOARDING_TOUR_DONE_KEY)).toBe('1');
    expect(saves).toEqual([]);
  });

  test('后端读不到 + 机器上有旧标记 ⇒ 不出现（旧标记照旧管用）', async () => {
    localStorage.setItem(ONBOARDING_TOUR_DONE_KEY, '1');
    const h = mountRealTour(
      async () => { throw new Error('offline'); },
      () => new Promise(() => undefined)
    );
    await expect(launchOnboardingTour(h.ports, 3000)).resolves.toBe('auto-started');
    expect(h.host.querySelector(ONBOARDING_TOUR_TAG)).toBeNull();
    expect(localStorage.getItem(ONBOARDING_TOUR_DONE_KEY)).toBe('1');
  });

  test('端口缺席（非 service 拓扑）⇒ 旧口径：出现；跳过 ⇒ 写 localStorage', async () => {
    const h = mountRealTour();
    await expect(launchOnboardingTour(h.ports, 3000)).resolves.toBe('port-absent');
    expect(h.element.hidden).toBe(false);
    skipTour(h.element);
    expect(localStorage.getItem(ONBOARDING_TOUR_DONE_KEY)).toBe('1');
  });

  test('离线时走完写了 localStorage；下次后端通了 ⇒ 由迁移分支搬上去并清旧键（闭环）', async () => {
    // 第一次启动：离线。
    const offline = mountRealTour(
      async () => { throw new Error('ECONNREFUSED'); },
      () => new Promise(() => undefined)
    );
    await launchOnboardingTour(offline.ports, 3000);
    skipTour(offline.element);
    expect(localStorage.getItem(ONBOARDING_TOUR_DONE_KEY)).toBe('1');

    // 第二次启动：后端通了。
    let backendDone = false;
    const online = mountRealTour(
      async () => ({ tourDone: backendDone, historyTasks: 0 }),
      (done) => { backendDone = done; return Promise.resolve({ tourDone: done, historyTasks: 0 }); }
    );
    await expect(launchOnboardingTour(online.ports, 3000)).resolves.toBe('migrated');
    expect(backendDone).toBe(true);
    expect(localStorage.getItem(ONBOARDING_TOUR_DONE_KEY)).toBeNull();
  });

  test('老用户不自动弹之后仍可「重看」：start({ force: true }) 出现，走完再经 finish() 写回后端', async () => {
    const saves: boolean[] = [];
    const h = mountRealTour(
      async () => ({ tourDone: false, historyTasks: 6 }),
      (done) => { saves.push(done); return Promise.resolve({ tourDone: done, historyTasks: 6 }); }
    );
    await expect(launchOnboardingTour(h.ports, 3000)).resolves.toBe('saved');
    expect(h.host.querySelector(ONBOARDING_TOUR_TAG)).toBeNull();

    h.element.start({ force: true });

    expect(mounted(h.host, h.element)).toBe(true);
    expect(h.element.hidden).toBe(false);
    const done = jest.fn();
    document.addEventListener(ONBOARDING_TOUR_DONE_EVENT, done);
    skipTour(h.element);
    await flush();
    document.removeEventListener(ONBOARDING_TOUR_DONE_EVENT, done);
    expect(done).toHaveBeenCalledTimes(1);
    expect(saves).toEqual([true, true]); // 一次是启动时落 true，一次是重看走完写回
    expect(localStorage.getItem(ONBOARDING_TOUR_DONE_KEY)).toBeNull();
  });

  test('等后端期间卸载 ⇒ 迟到的判定不碰组件（本体不会被挂回去 / 不会被点亮）', async () => {
    let answer: ((snapshot: { tourDone: boolean; historyTasks: number | null }) => void) | null = null;
    const h = mountRealTour(
      () => new Promise((resolve) => { answer = resolve; }),
      (done) => Promise.resolve({ tourDone: done, historyTasks: 0 })
    );
    const pending = launchOnboardingTour(h.ports, 3000);
    h.dispose();
    answer!({ tourDone: false, historyTasks: 0 });
    await expect(pending).resolves.toBe('disposed');
    expect(h.host.querySelector(ONBOARDING_TOUR_TAG)).toBeNull();
    expect(h.element.isConnected).toBe(false);
  });
});

// ============================================================================
// 与真实客户端接在一起（createBackendPreferencesClient + 注入 fetchImpl）
// ============================================================================

/** 最小的 Response 替身：客户端只用 ok / status / json() 三样（不依赖全局 Response）。 */
function fakeResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as unknown as Response;
}

describe('与真实客户端接在一起（createBackendPreferencesClient + 注入 fetchImpl）', () => {
  const noLegacy = (): boolean => false;

  test('后端正常 ⇒ 事实与判定都来自真回执（有历史任务的老用户：dismiss + saveDone）', async () => {
    const client = createBackendPreferencesClient({
      baseUrl: 'http://stratix.test/',
      fetchImpl: async () => fakeResponse({ success: true, data: { tourDone: false, historyTasks: 4 } }),
    });
    const facts = await resolveTourLaunchFacts({
      load: () => client.getOnboarding(),
      timeoutMs: 3000,
      legacyDone: noLegacy,
    });
    expect(facts).toEqual({ backendKnown: true, tourDone: false, historyTasks: 4, legacyDone: false });
    expect(shouldAutoStartTour(facts)).toEqual(only({ dismiss: true, saveDone: true }));
  });

  test('后端 5xx / 网络层直接拒绝 / 回执形状不合法 ⇒ 都是「读不到」，判定退回 autoStart', async () => {
    const failures: Array<() => Promise<Response>> = [
      async () => fakeResponse({ success: false, error: 'boom' }, 503),
      async (): Promise<Response> => { throw new TypeError('Failed to fetch'); },
      // 客户端的形状校验会抛（historyTasks 缺字段不许当 0 用）。
      async () => fakeResponse({ success: true, data: { tourDone: false } }),
    ];
    for (const fetchImpl of failures) {
      const client = createBackendPreferencesClient({ baseUrl: 'http://stratix.test', fetchImpl });
      const facts = await resolveTourLaunchFacts({
        load: () => client.getOnboarding(),
        timeoutMs: 3000,
        legacyDone: noLegacy,
      });
      expect(facts).toEqual({ backendKnown: false, tourDone: null, historyTasks: null, legacyDone: false });
      expect(shouldAutoStartTour(facts)).toEqual(only({ autoStart: true }));
    }
  });

  test('后端挂住不回 ⇒ 3 秒上限到点按读不到（假定时器；客户端自己的 10 秒超时等不到）', async () => {
    jest.useFakeTimers();
    try {
      const client = createBackendPreferencesClient({
        baseUrl: 'http://stratix.test',
        fetchImpl: () => new Promise<Response>(() => undefined),
      });
      const pending = resolveTourLaunchFacts({
        load: () => client.getOnboarding(),
        timeoutMs: 3000,
        legacyDone: noLegacy,
      });
      jest.advanceTimersByTime(3000);
      await expect(pending).resolves.toEqual({
        backendKnown: false, tourDone: null, historyTasks: null, legacyDone: false,
      });
    } finally {
      jest.useRealTimers();
    }
  });

  test('真客户端 + 编排 + 真组件全链：后端正常的老用户 ⇒ 不自动弹，PUT 真的发出（method / body）', async () => {
    localStorage.clear();
    document.body.innerHTML = '';
    const calls: Array<{ path: string; init: RequestInit | undefined }> = [];
    let backendDone = false;
    const client = createBackendPreferencesClient({
      baseUrl: 'http://stratix.test',
      fetchImpl: async (input, init) => {
        calls.push({ path: input, init });
        if ((init?.method ?? 'GET') === 'PUT') backendDone = true;
        return fakeResponse({ success: true, data: { tourDone: backendDone, historyTasks: 3 } });
      },
    });
    const host = document.createElement('div');
    document.body.appendChild(host);
    const element = mountOnboardingTour(host, {
      steps: tourSteps(),
      backend: { load: async () => client.getOnboarding(), save: async (done) => client.setOnboardingDone(done) },
    });
    const ports: TourLaunchPorts = {
      load: async () => client.getOnboarding(),
      save: async (done) => client.setOnboardingDone(done),
      legacyDone: () => localStorage.getItem(ONBOARDING_TOUR_DONE_KEY) === '1',
      clearLegacy: () => { localStorage.removeItem(ONBOARDING_TOUR_DONE_KEY); },
      tour: element,
      isDisposed: () => false,
    };

    await expect(launchOnboardingTour(ports, 3000)).resolves.toBe('saved');
    await flush();
    expect(host.querySelector(ONBOARDING_TOUR_TAG)).toBeNull();
    expect(calls.map((call) => `${call.init?.method ?? 'GET'} ${call.path}`)).toEqual([
      'GET http://stratix.test/api/preferences/onboarding',
      'PUT http://stratix.test/api/preferences/onboarding',
    ]);
    expect(JSON.parse(String(calls[1]?.init?.body))).toEqual({ tourDone: true });
    expect(backendDone).toBe(true);
    host.remove();
  });
});

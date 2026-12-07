/**
 * 文件职责：**轻引导（三步）的启动判定**（@since task_212_02）——「这次启动要不要自动弹、
 *   还是认账拆掉、还是把旧标记搬上后端」的纯裁决（不碰 DOM / 不发请求 / 不读 localStorage）。
 *
 * 背景：轻引导的「走过 / 跳过」标记从前只写在浏览器 localStorage（换端口 / 换浏览器 / 清缓存就再弹一次）。
 *   task_212_01 把标记挪到后端偏好（service 的 dataDir），本文件是渲染进程侧的判定：
 *   **后端为真相源；后端读不到时退回旧的 localStorage 口径**（与从前逐字一致）。
 *
 * 输入：四个事实（后端读没读到、后端说走没走过、历史任务数、localStorage 旧标记）。
 * 输出：一个判定（五个布尔位；哪一位在什么条件下为真，见 shouldAutoStartTour 的逐条口径）
 *   + 一次启动编排（launchOnboardingTour：事实 → 判定 → 驱动轻引导 start / setDone，含一次性迁移）。
 * 禁止事项：
 *   1. 碰 DOM / localStorage / 端口 —— 读写都经调用方给的函数口，装配在组合根（main-entry.ts）；
 *   2. 编造「读不到」的值 —— 读不到就是 `backendKnown: false` + 两个 null，不拿 0 / false 冒充；
 *   3. 让引导无限期不出现 —— 等后端有上限（timeoutMs），超时按读不到处理，迟到的结果不生效。
 */

import type { OnboardingPreferenceSnapshot } from '../../core/preferences';

/** 判定要用的全部事实（缺一不可判 —— 字段本身就是「知不知道」的口径）。 */
export interface TourLaunchFacts {
  /** 后端是否读到了（读不到 = 离线 / 非 service 拓扑 / 请求失败 / 超时 / 端口缺席）。 */
  readonly backendKnown: boolean;
  /** 后端说的「走没走过」；后端读不到 ⇒ null（不猜）。 */
  readonly tourDone: boolean | null;
  /** service 任务库里已到终态的任务数；后端读不到 / 计数口缺席 ⇒ null（不编 0）。 */
  readonly historyTasks: number | null;
  /** localStorage 里是否有旧标记 '1'（读不到按 false）。 */
  readonly legacyDone: boolean;
}

/** 判定结果：五个布尔位，由组合根逐位执行（顺序见 main-entry 的「轻引导三步」段）。 */
export interface TourLaunchDecision {
  /** 是否自动 start()。 */
  readonly autoStart: boolean;
  /** 是否 setDone(true) 并拆本体。 */
  readonly dismiss: boolean;
  /** 是否需要 PUT { tourDone: true }。 */
  readonly saveDone: boolean;
  /** 迁移成功后是否清掉 localStorage 旧键。 */
  readonly clearLegacy: boolean;
  /** 是否要把旧标记搬上后端（PUT true）。 */
  readonly migrateLegacy: boolean;
}

/** 五位全关的底座；每个分支只翻自己那几位（没提到的位一律 false，防「顺手多翻一位」）。 */
function decision(partial: Partial<TourLaunchDecision>): TourLaunchDecision {
  return Object.freeze({
    autoStart: false,
    dismiss: false,
    saveDone: false,
    clearLegacy: false,
    migrateLegacy: false,
    ...partial,
  });
}

/**
 * 这次启动怎么处置轻引导 —— 五条口径，自上而下第一条命中即返回：
 *   ① 后端读不到              ⇒ autoStart（回退口径：组件自己的 isDone() 照旧看 localStorage）；
 *   ② 后端说走过              ⇒ dismiss（不自动弹；设置屏仍可「重看」）；
 *   ③ 没走过、但有历史任务    ⇒ dismiss + saveDone（老用户不需要迁移步骤，直接落 true）；
 *   ④ 没走过、没历史、有旧标记 ⇒ dismiss + migrateLegacy + clearLegacy（旧标记一次性搬上后端）；
 *   ⑤ 没走过、没旧标记        ⇒ autoStart（真·新用户）。
 * ③ 排在 ④ 之前是有意的：老用户机器上可能残留旧标记，但「有历史任务」是更硬的事实。
 */
export function shouldAutoStartTour(facts: TourLaunchFacts): TourLaunchDecision {
  if (!facts.backendKnown) return decision({ autoStart: true });
  if (facts.tourDone === true) return decision({ dismiss: true });
  if (facts.historyTasks !== null && facts.historyTasks > 0) {
    return decision({ dismiss: true, saveDone: true });
  }
  if (facts.legacyDone) return decision({ dismiss: true, migrateLegacy: true, clearLegacy: true });
  return decision({ autoStart: true });
}

/**
 * 一次后端调用的上限等待：`timeoutMs` 内回来 ⇒ 原样返回；超时 / 抛错 ⇒ null。
 *   · 只结算一次 —— 超时 / 报错之后迟到的结果**不再生效**；
 *   · 拒绝处理器一开始就挂上 —— 迟到的拒绝不会变成未处理拒绝；
 *   · `request()` 同步抛错同样按「没回来」处理；回的不是 Promise 则包一层再结算（不炸）。
 */
export async function settleTourRequest<T>(request: () => Promise<T>, timeoutMs: number): Promise<T | null> {
  return new Promise<T | null>((resolve) => {
    let settled = false;
    const settle = (value: T | null): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };
    // 定时器先立（settle 里要清它），再发请求。
    const timer = setTimeout(() => settle(null), Math.max(0, timeoutMs));
    try {
      Promise.resolve(request()).then(
        (value) => settle(value),
        () => settle(null)
      );
    } catch {
      settle(null);
    }
  });
}

/** 后端回执的形状（与客户端的形状校验同口径）：tourDone 必须 boolean；historyTasks 是 number 或 null。 */
function isOnboardingSnapshot(value: unknown): value is OnboardingPreferenceSnapshot {
  if (!value || typeof value !== 'object') return false;
  const data = value as { tourDone?: unknown; historyTasks?: unknown };
  return typeof data.tourDone === 'boolean'
    && (data.historyTasks === null
      || (typeof data.historyTasks === 'number' && Number.isFinite(data.historyTasks)));
}

/**
 * 把判定要的事实凑齐：旧标记问调用方，后端的读口最多等 `timeoutMs`。
 *   读不到（超时 / 抛错 / 回执形状不合法）⇒ `backendKnown: false`，tourDone / historyTasks 都是 null；
 *   旧标记照样如实带出 —— 回退口径（组件看 localStorage）靠它。
 */
export async function resolveTourLaunchFacts(input: {
  load: () => Promise<OnboardingPreferenceSnapshot>;
  timeoutMs: number;                // 调用方给 3000
  legacyDone: () => boolean;
}): Promise<TourLaunchFacts> {
  let legacyDone = false;
  try { legacyDone = input.legacyDone() === true; } catch { legacyDone = false; }
  const snapshot = await settleTourRequest(input.load, input.timeoutMs);
  if (!isOnboardingSnapshot(snapshot)) {
    return { backendKnown: false, tourDone: null, historyTasks: null, legacyDone };
  }
  return {
    backendKnown: true,
    tourDone: snapshot.tourDone,
    historyTasks: snapshot.historyTasks,
    legacyDone,
  };
}

/** 启动编排要驱动的轻引导本体 —— 组件 start / setDone / backend 三个面的最小形状（结构兼容，不必 import 组件类）。 */
export interface TourLaunchTarget {
  start(options?: { readonly force?: boolean }): void;
  setDone(done: true): void;
  /** 后端窄口（非空 = 收场写后端）；编排会按「后端读没读到」决定留不留它。 */
  backend: unknown;
}

/** 组合根交给启动编排的几样东西（全是函数口 / 最小接口 —— 本模块不认识 DOM、端口类、组件类）。 */
export interface TourLaunchPorts {
  /** 后端读口；端口缺席（非 service 拓扑）不传 ⇒ 直接按「后端读不到」走。 */
  readonly load?: () => Promise<OnboardingPreferenceSnapshot>;
  /** 后端写口（与 load 同在同缺）。 */
  readonly save?: (done: boolean) => Promise<OnboardingPreferenceSnapshot>;
  /** 旧 localStorage 标记是否为 '1'（读不到按 false）。 */
  readonly legacyDone: () => boolean;
  /** 迁移成功后清掉旧键（抛错不影响后端真相）。 */
  readonly clearLegacy: () => void;
  /** 轻引导本体。 */
  readonly tour: TourLaunchTarget;
  /** 组合根已卸载 ⇒ 迟到的判定不再碰组件。 */
  readonly isDisposed: () => boolean;
}

/**
 * 启动编排实际走过的分支（给测试与排障看；组合根不消费）。
 *   · port-absent     端口缺席（非 service 拓扑）⇒ 摘掉后端窄口 + 直接 start()（= 旧口径）
 *   · auto-started    新用户 ⇒ start()
 *   · dismissed       后端说走过 ⇒ setDone(true)
 *   · saved           老用户 ⇒ 落 true（不等）+ setDone(true)
 *   · migrated        旧标记搬上后端成功 ⇒ 清旧键 + setDone(true)
 *   · migrate-failed  搬失败 / 超时 ⇒ 回退 start()（组件照旧看旧标记 ⇒ 不出现并拆本体）
 *   · fallback        判定链路自己出了岔子 ⇒ 摘掉后端窄口 + start()（引导不因此永远不出现）
 *   · disposed        等待期间组合根已卸载 ⇒ 什么都不做
 */
export type TourLaunchOutcome =
  | 'port-absent'
  | 'auto-started'
  | 'dismissed'
  | 'saved'
  | 'migrated'
  | 'migrate-failed'
  | 'fallback'
  | 'disposed';

/**
 * 启动编排：事实 → 判定 → 驱动轻引导，并处理一次性迁移。
 *   @since task_212_02。与组合根的分工：组合根只负责把端口 / 旧键读写 / 组件本体接成 ports，
 *   分支怎么走全在这里（于是每条分支都能脱离 DOM 跑测试）。
 *
 *   ★ 后端读不到（离线 / 非 service 拓扑 / 请求失败 / 超时）⇒ **整条链**退回旧的 localStorage 口径：
 *     除了照旧 start()，还要把组件的后端窄口摘掉 —— 不摘的话「走完」只往后端写、后端又不通，
 *     哪儿都不落盘 ⇒ 每次启动都重弹。读不到时的行为因此与 task_139 逐字一致。
 */
export async function launchOnboardingTour(
  ports: TourLaunchPorts,
  timeoutMs: number
): Promise<TourLaunchOutcome> {
  const { tour } = ports;
  if (ports.isDisposed()) return 'disposed';
  const load = ports.load;
  const save = ports.save;
  if (!load || !save) {
    // 1. 端口缺席（非 service 拓扑）⇒ 直接按「后端读不到」走（读不到的会话组件不留后端窄口）。
    tour.backend = null;
    tour.start();
    return 'port-absent';
  }
  try {
    // 2. 事实 → 判定。
    const facts = await resolveTourLaunchFacts({ load, timeoutMs, legacyDone: ports.legacyDone });
    if (ports.isDisposed()) return 'disposed';
    const decision = shouldAutoStartTour(facts);
    if (!facts.backendKnown) tour.backend = null;
    // 3. 按判定执行。
    if (decision.migrateLegacy) {
      // 旧标记搬上后端：等它回来，但同一个上限；超时 / 失败按失败处理。
      const migrated = (await settleTourRequest(() => save(true), timeoutMs)) !== null;
      if (ports.isDisposed()) return 'disposed';
      if (migrated) {
        if (decision.clearLegacy) {
          // 搬成功了才清旧键；清不掉不影响后端真相（下次仍按后端说的办）。
          try { ports.clearLegacy(); } catch { /* 见上。 */ }
        }
        tour.setDone(true);
        return 'migrated';
      }
      // 搬失败 ⇒ 回退 start()：组件照旧看 localStorage 旧标记 ⇒ 不出现并拆本体，与今天一致。
      tour.start();
      return 'migrate-failed';
    }
    if (decision.saveDone) {
      // 老用户不需要迁移步骤：直接落 true（不等它回来 —— 不打扰启动；失败下次启动再落）。
      try { void save(true).catch(() => undefined); } catch { /* 端口同步抛错：不打扰启动。 */ }
      tour.setDone(true);
      return 'saved';
    }
    if (decision.dismiss) {
      tour.setDone(true);
      return 'dismissed';
    }
    tour.start();
    return 'auto-started';
  } catch {
    if (ports.isDisposed()) return 'disposed';
    // 判定链路自己出了岔子 ⇒ 不让引导因此永远不出现：摘掉窄口，按旧口径照常 start()。
    tour.backend = null;
    tour.start();
    return 'fallback';
  }
}

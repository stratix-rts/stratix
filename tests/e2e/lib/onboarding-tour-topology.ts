/**
 * 轻引导（三步）e2e 的拓扑夹具（@since task_1797271373430_111 / mission_181）。
 *
 * ★ 为什么需要这个夹具：task_212_02 把「走过 / 跳过」的一次性标记挪到**后端偏好**之后，
 *   同一个收场动作在两种拓扑下落在**不同的地方**：
 *     · **service 拓扑**（后端偏好读得到）⇒ 收场写**后端**，localStorage 旧键**不再被写**；
 *     · **非 service 拓扑**（后端偏好读不到）⇒ 整条链退回旧口径，收场写 **localStorage**。
 *   所以「收场到底算没算走过」这件事，**取决于跑的时候有没有 service** ——
 *   断言必须跟着拓扑走，否则对着带 service 的实例跑必红（历史遗留：两份 spec 只写死了
 *   localStorage 口径，也没有复位后端标记 ⇒ 上一条用例走完引导后，后一条再也看不到引导）。
 *
 * 拓扑怎么判：探**渲染侧用的同一个读口**（`GET /api/preferences/onboarding`）。
 *   读得到（200 + 合法回执）⇒ service 拓扑；读不到（离线 / 没起 service / 形状不合法）⇒ 非 service 拓扑。
 *   why 与渲染侧同口径：渲染侧的客户端也是先读这个口，读不到就整条链退回 localStorage
 *   （判定在 `src/app/main/onboarding-tour-launch.ts` 的 `shouldAutoStartTour` 第一条口径）。
 *
 * ★ historyTasks 残留怎么办：**复位手段没有** —— 它是 service 任务库里**已到终态的任务数**
 *   （只读，HTTP 面没有写口）。所以本夹具的解法是**独立实例 + 隔离数据目录**：
 *   用一个 `STRATIX_DATA_DIR` 指向空目录的 service（任务库为空 ⇒ historyTasks = 0），
 *   轻引导才按「新用户」口径自动出现。本夹具负责**如实断言**这个前提
 *   （historyTasks 必须是 0），前提不成立时给出可照做的提示，而不是让用例超时到看不出原因。
 *
 * 术语（见 docs/UBIQUITOUS-LANGUAGE.md）：**轻引导（三步）**、**后端偏好**、**一次性迁移**。
 */

import { expect, type APIRequestContext, type Page } from '@playwright/test';

/** 当前跑的拓扑：service（后端偏好可读）/ non-service（后端偏好读不到 ⇒ 退回旧 localStorage 口径）。 */
export type TourTopology = 'service' | 'non-service';

/** 后端偏好里的轻引导快照（与 `src/core/preferences.ts` 的 OnboardingPreferenceSnapshot 同形）。 */
export interface BackendTourState {
  /** 后端说的「走没走过」。 */
  readonly tourDone: boolean;
  /** service 任务库里已到终态的任务数；读不到（计数口缺席）为 null。 */
  readonly historyTasks: number | null;
}

/**
 * 一次性标记的**旧键**（localStorage）—— 只在非 service 拓扑下才是真相源。
 * 写字面量而不 import 应用代码：e2e 不引应用模块（应用代码的常量会跟着 src 变，e2e 跟着变就没锚了）。
 */
export const TOUR_DONE_KEY = 'stratix.onboarding.tour.done';

/** 后端偏好的轻引导读口（渲染侧客户端走的也是这个路径）。 */
export const ONBOARDING_PREFERENCES_PATH = '/api/preferences/onboarding';

/**
 * 读后端轻引导快照；读不到（离线 / 没起 service / 超时 / 回执形状不合法）⇒ null。
 * why 把「形状不合法」也算读不到：渲染侧的客户端同样会因形状不合法而抛错，
 *   那条链随后退回 localStorage 口径 —— 夹具必须和渲染侧看到同一件事。
 */
export async function readBackendTourState(request: APIRequestContext): Promise<BackendTourState | null> {
  const response = await request
    .get(ONBOARDING_PREFERENCES_PATH, { timeout: 10_000 })
    .catch(() => null);
  if (!response || !response.ok()) return null;
  const body = await response
    .json()
    .catch(() => null) as { data?: { tourDone?: unknown; historyTasks?: unknown } } | null;
  const data = body?.data;
  if (!data || typeof data.tourDone !== 'boolean') return null;
  const historyTasks = typeof data.historyTasks === 'number' ? data.historyTasks : null;
  return { tourDone: data.tourDone, historyTasks };
}

/** 当前跑的拓扑：读得到后端偏好 ⇒ service；读不到 ⇒ non-service。 */
export async function detectTourTopology(request: APIRequestContext): Promise<TourTopology> {
  return (await readBackendTourState(request)) === null ? 'non-service' : 'service';
}

/**
 * 把后端的一次性标记复位成「没走过」—— service 拓扑下「首开出现」口径成立的前提之一。
 * why 必须复位：后端标记**跨次运行残留**（上一条用例走完引导 ⇒ tourDone=true），
 *   复位之前引导压根不会出现（`shouldAutoStartTour` 第二条口径）。
 */
export async function resetBackendTourDone(request: APIRequestContext): Promise<BackendTourState> {
  const response = await request.put(ONBOARDING_PREFERENCES_PATH, { data: { tourDone: false } });
  expect(
    response.ok(),
    '复位后端轻引导标记失败：PUT /api/preferences/onboarding {tourDone:false}',
  ).toBe(true);
  const state = await readBackendTourState(request);
  expect(state, '复位后读不到后端轻引导偏好：GET /api/preferences/onboarding').not.toBeNull();
  return state as BackendTourState;
}

/**
 * 开跑前的前置：判拓扑 +（service 拓扑下）复位后端标记 + 校验「首开出现」的前提。
 * 返回当前拓扑，供收场断言选真相源。
 */
export async function prepareTourRun(page: Page): Promise<TourTopology> {
  const request = page.request;
  const topology = await detectTourTopology(request);
  if (topology === 'service') {
    const state = await resetBackendTourDone(request);
    expect(
      state.historyTasks ?? 0,
      'service 的任务库里有终态任务 ⇒ 轻引导按「老用户」口径**不自动出现**'
      + '（shouldAutoStartTour 第三条口径）。HTTP 面没有写口能复位它 —— '
      + '请用**隔离数据目录**的 service 跑这批用例（如 STRATIX_DATA_DIR 指向空目录），让 historyTasks 为 0。',
    ).toBe(0);
  }
  return topology;
}

/**
 * 收场断言：按拓扑选真相源。
 *   · **service 拓扑**：后端 `GET /api/preferences/onboarding` 的 `tourDone` 必须变成 true，
 *     且 localStorage 旧键**不该**被写成 '1'（后端才是真相源）。
 *   · **非 service 拓扑**：localStorage 旧键必须是 '1'（后端读不到 ⇒ 退回旧口径）。
 *
 * why 后端那条要轮询：收场写后端是「不等」的（fire-and-forget，失败不打扰收场），
 *   断言得等它落地，不能只看一眼。
 */
export async function expectTourDoneRecorded(
  page: Page,
  request: APIRequestContext,
  topology: TourTopology,
): Promise<void> {
  if (topology === 'service') {
    await expect
      .poll(
        async () => (await readBackendTourState(request))?.tourDone ?? null,
        { timeout: 15_000, message: '后端轻引导标记没落成 tourDone=true（GET /api/preferences/onboarding）' },
      )
      .toBe(true);
    const legacy = await page.evaluate((key) => window.localStorage.getItem(key), TOUR_DONE_KEY);
    expect(legacy, 'service 拓扑下收场写后端，localStorage 旧键不该被写成 1').toBeNull();
    return;
  }
  const legacy = await page.evaluate((key) => window.localStorage.getItem(key), TOUR_DONE_KEY);
  expect(legacy, '非 service 拓扑下收场退回旧口径：localStorage 旧键应为 1').toBe('1');
}

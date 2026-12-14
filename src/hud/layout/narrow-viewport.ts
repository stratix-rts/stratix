/**
 * 文件职责：**窄屏断点判定**（mission_1796617749565_88）。
 *
 * 为什么单独成模块：窄屏下面板要折叠成一行（把战场中央带让出来），
 *   这个判定必须**只有一处** —— 样式表（@container (max-width: 700px)）与
 *   组件（挂载时的默认折叠态）用同一个断点值，否则会出现
 *   「样式以为是窄屏、组件以为是宽屏」的错位（面板折叠了但战场仍被流内内容占满）。
 *
 * 断点值 700px 与主屏样式表的容器查询断点同源（见 main-screen-style.ts 的
 * `@container (max-width: 700px)` 块）—— 改这里必须同步改那里。
 *
 * 禁止事项：
 *   1. 在组件里另写一份 700 —— 刻度只有这一份；
 *   2. 依赖 window 不存在（单测 / SSR 兜底）—— 一律走 matchMedia 存在性守卫；
 *   3. 监听器不返回退订闭包 —— 调用方必须在断开时清理（组件的 disconnectedCallback）。
 */

/** 窄屏断点（px）—— 容器宽 ≤ 该值即窄屏（与主屏样式表的容器查询同源）。 */
export const HUD_NARROW_MAX_WIDTH_PX = 700;

/**
 * 窄屏媒体查询（null = 环境不支持 matchMedia ⇒ 一律按宽屏处理）。
 * why 兜底成宽屏：jsdom / 老环境里 matchMedia 可能不存在，
 *   按宽屏处理 ⇒ 行为与既有宽屏一致（不擅自折叠面板）。
 */
export function narrowMediaQuery(): MediaQueryList | null {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return null;
  try {
    return window.matchMedia(`(max-width: ${HUD_NARROW_MAX_WIDTH_PX}px)`);
  } catch {
    return null;
  }
}

/** 当前是否窄屏。 */
export function isNarrowViewport(): boolean {
  return narrowMediaQuery()?.matches ?? false;
}

/**
 * 订阅窄屏断点跨越（跨过断点时回调；返回退订闭包）。
 * why 不在组件里各写一份监听：断点只有一个，判定也只有一处。
 */
export function onNarrowViewportChange(handler: (narrow: boolean) => void): () => void {
  const query = narrowMediaQuery();
  if (!query) return () => {};
  const listener = (event: MediaQueryListEvent): void => {
    handler(event.matches);
  };
  if (typeof query.addEventListener === 'function') {
    query.addEventListener('change', listener);
    return () => query.removeEventListener('change', listener);
  }
  // 老式 API 兜底（MediaQueryList.addListener）。
  const legacy = query as MediaQueryList & {
    addListener?: (cb: (ev: MediaQueryListEvent) => void) => void;
    removeListener?: (cb: (ev: MediaQueryListEvent) => void) => void;
  };
  legacy.addListener?.(listener);
  return () => legacy.removeListener?.(listener);
}

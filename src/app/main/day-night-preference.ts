/**
 * 文件职责：**昼夜模式的用户偏好**读取与装配（app 层 —— 唯一能碰 DOM 与存储的一层）。
 *   任务：mission_1796651148230_5「昼夜随系统 token 切换」。
 * 输入：URL 参数（测试口）/ localStorage（用户偏好）/ 系统本地时间（缺省驱动）。
 * 输出：偏好（'day' / 'night' / 'auto'）+ 当前生效模式 + 打给 HUD 的模式标记。
 * 禁止事项：
 *   1. 在 app 层另抄一份色值 —— 色值在 core/theme/visual-spec.ts，本模块只读偏好；
 *   2. 自己写一套判定 —— 判定口径在 world/time-mode.ts（app 层只递偏好）；
 *   3. 在模块顶层碰 DOM / localStorage —— 全部延迟到调用时（node 环境导入本模块不炸）。
 *
 * ★ 为什么偏好不进 backend-preferences（后端那份运行偏好）：
 *   core/preferences.ts 自己写着「皮肤、音效、面板开合等**纯展示偏好**仍归各前端，
 *   不进入这份状态」—— 昼夜模式正是纯展示偏好（换的是场景灯光，不改任何业务真相）。
 *   故走前端既有的 localStorage 展示偏好通道（键名与 DEMO_MODE.storageKey 同族，
 *   都在 core/theme/visual-spec.ts 里冻结），**不新建存储**、不动后端偏好契约
 *   （那要改版本号与迁移，不该由这一单顺手做）。
 *   传进战场的通道是 Phaser registry（DAY_NIGHT_MODE_KEY）—— 与 REDUCED_MOTION_KEY 同型，
 *   world 零 DOM，只读一个值或探针。
 */
import { DAY_NIGHT_METRICS, type TimeMode } from '../../core/theme/visual-spec';
import { applyTimeModeToHud } from '../../hud/theme/visual-tokens';
import { resolveTimeMode, type TimeModePreference } from '../../world/time-mode';

/**
 * URL 覆盖参数（**测试口**）：?stratix-day-night=day|night|auto。
 * why 要它：昼夜是按本地时间驱动的，验收要在任意时刻拍到白天/夜里两张图 ——
 *   等到白天再拍不现实。既有先例是 ?stratix-remote=0（同族：进程内覆盖，不落盘）。
 */
export const DAY_NIGHT_URL_PARAM = 'stratix-day-night';

/** localStorage 的最小面（便于单测注入内存实现）。 */
export interface DayNightStorage {
  getItem(key: string): string | null;
}

/** 读偏好的可选依赖（默认走浏览器全局；node 环境取不到就降级为 auto）。 */
export interface DayNightPreferenceOptions {
  /** localStorage（缺省 = 浏览器全局；取不到 = 不记忆）。 */
  readonly storage?: DayNightStorage | null;
  /** URL 查询串（缺省 = 浏览器当前地址）。 */
  readonly search?: string;
  /** 时钟（缺省 = 系统本地时间）。 */
  readonly now?: () => Date;
}

/** 读浏览器全局的 localStorage（取不到就 null —— 隐私模式 / file:// 正式包常见）。 */
function defaultStorage(): DayNightStorage | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    return localStorage;
  } catch {
    return null;
  }
}

/** 读浏览器当前的查询串（取不到就空串）。 */
function defaultSearch(): string {
  try {
    if (typeof window === 'undefined') return '';
    return window.location?.search ?? '';
  } catch {
    return '';
  }
}

/** 把任意串收成合法的偏好值（不认识的 → null）。 */
function normalizePreference(raw: string | null | undefined): TimeModePreference | null {
  if (typeof raw !== 'string') return null;
  const value = raw.trim().toLowerCase();
  if (value === 'day' || value === 'night' || value === 'auto') return value;
  return null;
}

/**
 * 读用户偏好：**URL 覆盖 > localStorage > auto（跟随本地时间）**。
 *
 * why URL 优先于存储：URL 是显式的、当次的意图（测试口 / 临时看一眼）；
 *   存储是长期偏好。显式意图压过长期偏好。
 */
export function resolveDayNightPreference(
  options: DayNightPreferenceOptions = {}
): TimeModePreference {
  const search = options.search ?? defaultSearch();
  if (typeof search === 'string' && search !== '') {
    try {
      const fromUrl = normalizePreference(new URLSearchParams(search).get(DAY_NIGHT_URL_PARAM));
      if (fromUrl) return fromUrl;
    } catch {
      // 查询串不合法 ⇒ 忽略这一路，继续往下读（不静默吞掉：后面还有两级）。
    }
  }
  const storage = options.storage === undefined ? defaultStorage() : options.storage;
  if (storage) {
    try {
      const fromStorage = normalizePreference(storage.getItem(DAY_NIGHT_METRICS.preferenceStorageKey));
      if (fromStorage) return fromStorage;
    } catch {
      // 存储读不到（隐私模式 / 被禁）⇒ 当作没设过偏好。
    }
  }
  return 'auto';
}

/**
 * 当前生效模式（偏好 + 本地整点 → 模式）。
 *
 * why 判定口径在世界层（resolveTimeMode）：app 层只负责「拿到偏好」，
 *   判定规则只有一份（core 的时段边界 + world 的优先级）。
 */
export function currentTimeMode(options: DayNightPreferenceOptions = {}): TimeMode {
  const preference = resolveDayNightPreference(options);
  const now = options.now ? options.now() : new Date();
  return resolveTimeMode(preference, now.getHours());
}

/** 装配选项（同步器）。 */
export interface TimeModeSyncOptions extends DayNightPreferenceOptions {
  /** 目标文档（缺省 = 浏览器当前文档）。 */
  readonly doc?: Document | null;
  /** 巡检间隔（ms；缺省 = core 的度量）。 */
  readonly pollIntervalMs?: number;
}

/**
 * 启动昼夜同步：把模式打到 <html>（HUD 侧按标记取生效的那套 token）。
 * 返回停止函数（页面销毁时必须调 —— 定时器不许留在后台跑）。
 *
 * why HUD 侧要自己巡检：world 层零 DOM，打不了标记；app 层是唯一能碰 DOM 的一层，
 *   于是由它按同一节奏（core 的 pollIntervalMs）刷标记 —— 两侧读同一份判定，
 *   不会各说各话（标记晚一分钟也只影响 chrome，不影响战场画面）。
 */
export function startTimeModeSync(options: TimeModeSyncOptions = {}): () => void {
  const doc =
    options.doc === undefined ? (typeof document === 'undefined' ? null : document) : options.doc;
  const interval = options.pollIntervalMs ?? DAY_NIGHT_METRICS.pollIntervalMs;
  const apply = (): void => {
    if (!doc) return;
    applyTimeModeToHud(currentTimeMode(options), doc);
  };
  apply();
  const timer: ReturnType<typeof setInterval> = setInterval(apply, interval);
  return () => clearInterval(timer);
}

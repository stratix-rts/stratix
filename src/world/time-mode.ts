/**
 * 文件职责：**昼夜模式**的 world 侧读口与纯判定 —— 同一套建模换灯光的开关。
 *   任务：mission_1796651148230_5「昼夜随系统 token 切换」。
 * 输入：Phaser game registry 里的昼夜模式值（组合根塞进来）+ 本地整点。
 * 输出：当前模式（day / night）/ 切换计划（直切还是过渡）/ 两套 token 的插值。
 * 禁止事项：
 *   1. 直接调 window.matchMedia / localStorage —— world 层零 DOM：偏好由 app 层读，
 *      经 registry 递进来（与 REDUCED_MOTION_KEY / INPUT_FOCUS_KEY 同一模式）；
 *   2. 在这里写色值 —— 色值走 core/theme/visual-spec.ts 的 DAY_NIGHT_TOKENS（唯一事实源）；
 *   3. 自己缓存一份全局状态 —— 读口每次现取（偏好随时可改，缓存必然过期）。
 *
 * ★ why 模式判定放 world 而不是 app：判据（几点算白天 / 偏好怎么盖）是**战场表现**的契约，
 *   app 层只负责把「用户偏好」递进来（它只认识 DOM 与存储）。
 */
import {
  DAY_NIGHT_METRICS,
  blendOver,
  type TimeMode,
  type TimeTokenKey,
  type TimeTokenSet,
} from '../core/theme/visual-spec';

export type { TimeMode };

/**
 * 昼夜模式在 Phaser game registry 里的键。
 * why 走 registry：BattlefieldScene 由 Phaser 实例化（构造器拿不到注入），
 *   组合根在 preBoot 里塞、场景 create 时取 —— 与 REDUCED_MOTION_KEY 同一模式。
 */
export const DAY_NIGHT_MODE_KEY = 'stratix:day-night-mode';

/**
 * 用户偏好：'day' / 'night' 强制，'auto' = 跟随系统本地时间（缺省）。
 * why 有 'auto' 这一档：用户不选时不该被钉死在某一档 —— 缺省按本地时间走。
 */
export type TimeModePreference = TimeMode | 'auto';

/** 只读的键值存储（Phaser 的 DataManager 满足这个形状）。 */
export interface TimeModeStore {
  get(key: string): unknown;
}

/**
 * registry 里昼夜模式的取值形态：模式本身，或返回模式的**探针**。
 * why 认探针：偏好随时可改（用户改设置 / 本地时间跨过边界），
 *   塞一个快照值就得等下次启动才生效；探针每次现取（与 INPUT_FOCUS_KEY 同型）。
 */
export type TimeModeSource = TimeMode | (() => TimeMode) | undefined;

/**
 * 本地整点是否落在白天（6:00 ≤ h < 19:00）。
 * why 边界来自 DAY_NIGHT_METRICS（唯一事实源）：19 点这条线同时是
 *   「老彩蛋的暖色格网窗口起点」（AMBIENCE_METRICS.warmHours.start）——
 *   收编成同一条入夜边界，夜里模式里仍然微微发暖，老彩蛋原样保留。
 */
export function isDayHour(hour: number): boolean {
  if (!Number.isFinite(hour)) return false;
  const { dayStartHour, dayEndHour } = DAY_NIGHT_METRICS;
  // 结束整点必须大于起始整点，否则这段白天空着（度量被改坏时不至于判成「永远是夜」）。
  const end = dayEndHour > dayStartHour ? dayEndHour : dayStartHour + 1;
  return hour >= dayStartHour && hour < end;
}

/**
 * 模式判定：**用户偏好优先**，没有偏好（auto）才按本地整点。
 * @param preference 'day' / 'night' / 'auto'
 * @param hour 本地整点（0-23）
 */
export function resolveTimeMode(preference: TimeModePreference, hour: number): TimeMode {
  if (preference === 'day' || preference === 'night') return preference;
  return isDayHour(hour) ? 'day' : 'night';
}

/**
 * 从 registry 读当前模式。
 * 没有值（dev 页 / 单测没有组合根）⇒ 退回「按本地时间」——
 *   缺省行为必须自洽，不能因为没有组合根就黑屏或停在某一档。
 */
export function readTimeMode(store: TimeModeStore | null | undefined, hour: number): TimeMode {
  const raw = store?.get(DAY_NIGHT_MODE_KEY) as TimeModeSource;
  const mode = typeof raw === 'function' ? raw() : raw;
  if (mode === 'day' || mode === 'night') return mode;
  return resolveTimeMode('auto', hour);
}

/** 一次切换的计划。 */
export interface TimeModeSwitch {
  /** 目标模式。 */
  readonly mode: TimeMode;
  /** 过渡时长（ms）；0 = 直切。 */
  readonly durationMs: number;
  /** 是否真的变了（没变就不演动画）。 */
  readonly changed: boolean;
}

/**
 * 切换计划：**reduced-motion ⇒ 直切**（durationMs = 0），否则走过渡动画。
 *
 * why 直切而不是「缩短动画」：昼夜切换是整屏换色 —— 对动效敏感的用户，
 *   一段 900ms 的全屏渐变本身就是「屏幕在动」；直接落位最干净
 *   （用户要的信息是「现在是白天/夜里」，不是「它怎么变的」）。
 */
export function planTimeModeSwitch(
  next: TimeMode,
  current: TimeMode,
  reducedMotion: boolean
): TimeModeSwitch {
  if (next === current) return { mode: current, durationMs: 0, changed: false };
  return {
    mode: next,
    durationMs: reducedMotion ? 0 : DAY_NIGHT_METRICS.transitionMs,
    changed: true,
  };
}

/**
 * 两套 token 的插值（t = 0 → from，t = 1 → to）。
 *
 * why 走 core 的 blendOver：混色公式只此一份（对比度读数与它同口径），
 *   过渡帧的中间色与最终色的算路一致，不会在过渡中途「偏色」。
 */
export function interpolateTimeTokens(
  from: TimeTokenSet,
  to: TimeTokenSet,
  t: number
): TimeTokenSet {
  const ratio = Number.isFinite(t) ? Math.min(1, Math.max(0, t)) : 0;
  const mixed = {} as Record<TimeTokenKey, string>;
  for (const key of Object.keys(from) as TimeTokenKey[]) {
    mixed[key] = blendOver(to[key], from[key], ratio);
  }
  return Object.freeze(mixed);
}

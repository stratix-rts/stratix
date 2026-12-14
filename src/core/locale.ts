/**
 * 文件职责：**语言域的纯逻辑**（@since v3.47，task_1797248631889_28 i18n core）——
 *   语言词表 / 合法性判定 / 归一化 / 显示名 四件事的**唯一事实源**
 *   （零 IO、零 DOM、零 import 副作用，与 core/info-layer.ts 同一模块纪律）。
 * 输入：LocaleId（core/types.ts 的契约类型）或任意未知值（判合法性用）。
 * 输出：LOCALES（有序词表）/ DEFAULT_LOCALE / STRATIX_LOCALE_STORAGE_KEY /
 *      isLocale / normalizeLocale / localeLabel。
 * 禁止事项：
 *   1. import world / hud / DOM / localStorage —— 纯逻辑模块，两侧都能引（core 是依赖图底层）；
 *      localStorage 的真实读写是 app 层组合根的活（core 零 IO 铁律）；
 *   2. 在本文件里做持久化副作用 —— core 只经 CoreRuntimeOptions.localePersist 端口回调，
 *      键名冻结在这里只是为了让「存什么」与「认什么」只有一个出处；
 *   3. 在本文件里写死界面文案 —— 本文件只给「语言的显示名」，各屏自己的文案随语言域接线落屏。
 *
 * why 单独成文件而不塞进 types.ts：词表是**运行时值**（HUD 要按序渲染按钮、单测要按序断言），
 *   types.ts 只放类型；语义表进类型文件会让契约文件长出逻辑（info-layer 拆出去的同一原因）。
 */

import type { LocaleId } from './types';

/**
 * 语言词表（有序：zh-CN → en）。
 * why 显式列出而不是靠类型推导：设置屏语言行要按这个次序渲染按钮，
 *   单测也要按这个次序断言 —— 顺序是契约的一部分（与 INFO_LAYERS 同一口径）。
 * 体积天然有界：固定两值（不是数组），不存在增长问题（perf：广播数据必须有界）。
 */
export const LOCALES: readonly LocaleId[] = Object.freeze(['zh-CN', 'en']);

/**
 * 缺省语言（读取方拿不到 WorldState.locale 时的回落）：简体中文。
 * why zh-CN 打底：既有 HUD 文案全是简体中文手写稿 —— 缺省回落必须与存量呈现一致，
 *   否则「没选过语言」的老用户会在一次刷新后看到全英文界面（状态缺省 ≠ 界面换血）。
 */
export const DEFAULT_LOCALE: LocaleId = 'zh-CN';

/**
 * 语言偏好的本机持久化键（冻结在 core，供 app 层组合根接线用）。
 * why 键名放这里而不是 app 层：写侧（app 的 localStorage）与读侧（日后启动回灌
 *   localePersist 的实现）各引一份常量，键名漂移 = 偏好静默丢失 —— 常量唯一出处锁死。
 *   core 本身不做任何 localStorage 读写（零 IO 铁律），这里只是键名的登记处。
 */
export const STRATIX_LOCALE_STORAGE_KEY = 'stratix.core.locale';

/** 语言合法性判定（运行时用：命令载荷可能来自 JS 调用方，类型系统拦不住）。 */
export function isLocale(value: unknown): value is LocaleId {
  return value === 'zh-CN' || value === 'en';
}

/**
 * 归一化：非法值一律回落 DEFAULT_LOCALE。
 * why 不抛错：语言是**显示偏好**，不是业务不变量 —— 收到一个看不懂的值时，
 *   退回缺省语言比让整条命令失败更稳（命令失败会打断 UI 交互链，
 *   与 normalizeInfoLayer 同一态度）。
 */
export function normalizeLocale(value: unknown): LocaleId {
  return isLocale(value) ? value : DEFAULT_LOCALE;
}

/**
 * 语言的**显示名**（设置屏语言行按钮上的人话）。
 * why 显式映射而不是 Intl.DisplayNames：两个词的词表犯不上拉运行时 Intl
 *   （Node/浏览器实现输出还可能带 BCP47 修饰差异）—— 显示名是契约的一部分，
 *   写死即锁定（zh-CN 一律「简体中文」、en 一律「English」，不随宿主 locale 漂）。
 */
export function localeLabel(id: LocaleId): string {
  return id === 'zh-CN' ? '简体中文' : 'English';
}

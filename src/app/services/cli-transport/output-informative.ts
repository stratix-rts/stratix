/**
 * 文件职责：**输出块的「信息量」判据**（单源纯函数）—— 只认有进展的输出，不认进度点。
 *
 * ============ 为什么需要它（@since task_1798406627999_3）============
 * 真机事故（task_1798396193931_7 · dsh 车道）：**98 分钟累计输出 348 字符**
 * （约每 3 分钟一个进度点 `.` / `…`），工作区**零文件写入、零提交** ——
 * 而这些**字节**把两条判死链都喂活了：
 *   ① 传输层空闲看门狗：每个进度点都刷新一次 idle 窗 ⇒ 静默账永不清零 ⇒ 永不判 idle；
 *   ② 服务层活跃续期：`run.lastOutputAt` 一路推进 ⇒ 墙钟到点前自动续期两次（+60min ×2）。
 * ⇒ 一条零交付的活占了车道近 2 小时。病根一句话：**「有输出字节」被当成了「有进展」**。
 *
 * ============ 口径（判什么算进展 / 什么不算）============
 *   剥掉下列「非内容」成分后**为空** ⇒ 这个输出块**没有信息量**（进度点 / 空转）：
 *     - 空白（含单独的换行 / 回车 / 制表 / 全角空格）；
 *     - 纯标点与进度符（`. … - \ | / * = •` 这份枚举见 {@link OUTPUT_PROGRESS_PUNCTUATION}，
 *       另按 Unicode 类别兜住其余标点与符号 —— 见 {@link OUTPUT_NON_CONTENT_PATTERN}）；
 *     - ANSI 控制序列（着色 / 光标移动 / 清屏）；
 *     - 其它控制字符（C0 / C1）。
 *   剥不掉（还剩**字母 / 数字 / CJK** 等内容字符）⇒ **有信息量** ⇒ 照旧推进活动时间戳。
 *
 * ============ 为什么是「单源纯函数」============
 *   传输层（idle 窗）、服务层（活跃续期）、网关台账（输出活动读口）三条链问的是**同一个**问题
 *   ——「这段输出算不算进展？」⇒ 判据只有这一份，三处都从这里取 ⇒ 口径不会分叉、不会各判各的。
 *   函数是纯的（零 IO、零时钟、零全局可变状态）⇒ 可直接单测钉住。
 */

/**
 * **进度符 / 纯标点**字符集 —— SPEC 逐字枚举的那一份。
 *
 * why 显式列出来（而不是只靠 Unicode 类别）：这几枚是 CLI 进度点的**实际写法**
 * （`.` 单点、`…` 省略号、`-` 进度条、`|` / `\` 表格线、`/` 分隔线、`*` 列表符、
 * `=` 分隔线、`•` 项目符号）⇒ 逐字钉住，日后不许悄悄改口径。
 */
export const OUTPUT_PROGRESS_PUNCTUATION: ReadonlySet<string> = new Set([
  '.',
  '…',
  '-',
  '\\',
  '|',
  '/',
  '*',
  '=',
  '•',
]);

/**
 * ANSI 控制序列（CSI / OSC / 两字符 ESC 序列）—— 着色与光标控制**不是内容**。
 * why 要剥：CLI 进度条常带 `\u001b[2K`（清行）之类的控制序列，剥掉后剩下的才是真输出。
 */
// eslint-disable-next-line no-control-regex -- ANSI 控制序列**就是**控制字符（ESC / BEL）：这条正则不匹配它就剥不掉。
const ANSI_ESCAPE_PATTERN = /\u001B(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007\u001B]*(?:\u0007|\u001B\\)|[@-Z\\-_])/g;

/**
 * **非内容字符**的判定式：空白（`\s`）+ 标点（Unicode `P*`）+ 符号（Unicode `S*`）
 *   + 控制字符（Unicode `C*`）。
 *
 * why 用 Unicode 类别兜底（而不是只认 {@link OUTPUT_PROGRESS_PUNCTUATION} 那几枚）：
 *   「纯标点」是**类别**概念 —— 只剥枚举里的几枚，`!!!` / `???` / `，，，` 这类同样是纯标点的块
 *   会被误判成「有信息量」⇒ 判据就漏了。类别口径把这一类一次收干净。
 *   字母（L*）/ 数字（N*）/ CJK / 组合记号（M*）一律**保留** ⇒ 含它们的输出照旧推进活动时间戳。
 */
export const OUTPUT_NON_CONTENT_PATTERN = /[\p{P}\p{S}\p{C}\s]/u;

/** 内容字符的判定式（{@link OUTPUT_NON_CONTENT_PATTERN} 的补集）。 */
const OUTPUT_CONTENT_PATTERN = /[^\p{P}\p{S}\p{C}\s]/gu;

/**
 * **输出块的信息量**（内容字符数）—— 判据的**唯一**量化口径。
 *
 * @param text 输出块的原文（可空；空 ⇒ 0）。
 * @returns 内容字符数（0 = 这个输出块只有空白 / 标点 / 进度符 / 控制序列 ⇒ 没有信息量）。
 *
 * 口径说明：
 *   - 按**码点**计数（不是 UTF-16 码元）⇒ CJK / emoji 记 1 个，不记 2 个；
 *   - ANSI 控制序列先剥掉再计数；
 *   - 判据只问「有没有内容」，不判断内容的好坏（好坏是别处的判据）。
 */
export function informativeOutputChars(text: string | null | undefined): number {
  if (typeof text !== 'string' || text.length === 0) return 0;
  const stripped = text.replace(ANSI_ESCAPE_PATTERN, '');
  if (stripped.length === 0) return 0;
  const matches = stripped.match(OUTPUT_CONTENT_PATTERN);
  return matches === null ? 0 : matches.length;
}

/**
 * 这个输出块**有没有信息量**（`informativeOutputChars(...) > 0` 的语义化别名）。
 *
 * why 单独一个布尔口：三条链要问的问题就是这个 yes/no（要不要推进活动时间戳）⇒
 * 布尔口是**判据的单一事实源**，数字口只服务于留痕（审计行里的「N 字」）。
 */
export function hasInformativeOutput(text: string | null | undefined): boolean {
  return informativeOutputChars(text) > 0;
}

/**
 * 文件职责：**人设 → 口头禅 / 个性动作**的纯逻辑层（@since task_210_03_01，DEMO-MODE §2「角色个性」）。
 *   角色的人设（persona）里可以声明两样东西：
 *     ① 一句**口头禅**（行首写「口头禅：xxx」）；
 *     ② 一个**个性动作**（行首写「个性动作：敬礼 / 转圈 / 挠头」）。
 *   本模块把人设文本解析成一份**人设画像**（catchphrase + gesture），
 *   战场侧再把它算成单位动画的叠加姿态（world/appearance/unit-animation.ts）。
 * 输入：persona 文本（string | null | undefined）。
 * 输出：PersonalityProfile（口头禅 + 动作种类）+ 解析用的标记常量与词表。
 * 禁止事项：
 *   1. import world / hud / phaser / 任何 DOM —— 本模块是叶子纯函数（node 单测直接引）；
 *   2. 联网 / 调 LLM / 读时钟 / 抛异常 —— 解析口径是纯文本规则，失败一律安静回落安全缺省；
 *   3. 在这里做「什么时候说什么、做什么」——那是 world 层事件流与渲染层的职责，
 *      本模块只回答「这个人设声明了什么」；
 *   4. 抄第二份人设语义 —— 「先出计划」标记在 core/character/persona.ts（那是审批门语义），
 *      本文件只管口头禅与个性动作两件事。
 *
 * ★ 为什么落在 core/theme/（与 bubble-copy / visual-spec 同一模式）：
 *   「人设声明了什么」的消费者**不止战场**：战场侧（world，单位动画）与 HUD 侧（未来的角色卡 /
 *   复盘）都要读同一份画像。按 §1 通信铁律「hud ↔ world 直接调用 = 架构违规」，两侧不能互相
 *   import；而 world 只允许认识 core。故「唯一事实源」必须落在两侧共用的 core/theme ——
 *   与话术池（core/theme/bubble-copy.ts）、调色板（core/theme/visual-spec.ts）同一处境、同一解法。
 *
 * ★ 为什么用「标记短语」而不是结构化字段（沿用 core/character/persona.ts 的先例）：
 *   persona 是**自由文本人设**，没有可靠的结构可依赖；字符串前缀是唯一对「手写」与「预设」
 *   两条路径都成立的稳定判定。本模块把判定口径收在一处（三个标签词表 + 两个标记常量），
 *   免得战场侧与 HUD 侧各写一份 `startsWith` 慢慢漂移。
 *
 * 解析口径（逐条都有单测守着，改动请连单测一起改）：
 *   1. 按 /\r?\n/ 拆行，逐行 trim；**只看行首**是否以标记开头（全角「：」与半角「:」两种写法都认）。
 *   2. 口头禅取**第一条**命中行的标记之后部分：去控制字符 → 压连续空白 → 空则 null。
 *   3. 口头禅按**码点**截断（emoji 算 1 个），超长时保留前 11 个码点 + 省略号（总长 12）。
 *   4. 个性动作取**第一条**命中行的标记之后部分，去掉全部空白后与三个标签**完全相等**才认；
 *      认不出（未知标签 / 英文单词）一律回落 null，不抛错。
 *   5. 两者互不影响：同一人设里既有口头禅行又有动作行，两个字段各取各的。
 */

/** 人设里声明口头禅的标记（全角冒号写法）。 */
export const PERSONA_CATCHPHRASE_MARKER = '口头禅：';

/** 人设里声明口头禅的标记（半角冒号写法，与全角等价）。 */
export const PERSONA_CATCHPHRASE_MARKER_ASCII = '口头禅:';

/** 人设里声明个性动作的标记（全角冒号写法）。 */
export const PERSONA_GESTURE_MARKER = '个性动作：';

/** 人设里声明个性动作的标记（半角冒号写法，与全角等价）。 */
export const PERSONA_GESTURE_MARKER_ASCII = '个性动作:';

/**
 * 口头禅的最大长度（按**码点**计，不按 UTF-16 code unit）。
 * why 按码点：12 个码点在中文下是 12 个字，但 emoji / 汉字混排时 UTF-16 长度会翻倍，
 *   按 code unit 截会把一个 emoji 劈成半个（乱码）。故用 Array.from 按码点切。
 */
export const CATCHPHRASE_MAX_CODEPOINTS = 12;

/** 截断标记（追加在保留的前缀之后；单码点，总长守恒）。 */
export const CATCHPHRASE_ELLIPSIS = '…';

/** 个性动作的种类（三选一，只认这三个）。 */
export type PersonalityGestureKind = 'salute' | 'twirl' | 'scratch';

/** 任务生命周期事件（动作在哪个事件上演）。 */
export type PersonalityGestureEvent = 'started' | 'completed' | 'failed';

/**
 * 人设里写的中文标签 → 动作种类。
 * why 只认这三个：动作是**演出资产**（渲染层有对应的三套动画），多一个标签就得配一套动画，
 *   认不出的标签一律回落 null（安静、不抛错）比渲染层兜一个空动作安全。
 */
export const PERSONALITY_GESTURE_LABELS: Readonly<Record<PersonalityGestureKind, string>> = Object.freeze({
  salute: '敬礼',
  twirl: '转圈',
  scratch: '挠头',
});

/**
 * 每个动作在哪个任务生命周期事件上演。
 * why 各挂各的：敬礼是「接单开工」，转圈是「完工收工」，挠头是「搞砸了」——
 *   同一套动作表接到不同事件上才有角色感（一个角色不会完工和失败时做同一个动作）。
 */
export const PERSONALITY_GESTURE_EVENTS: Readonly<Record<PersonalityGestureKind, PersonalityGestureEvent>> =
  Object.freeze({
    salute: 'started',
    twirl: 'completed',
    scratch: 'failed',
  });

/** 人设画像：解析结果（两个字段都可缺省）。 */
export interface PersonalityProfile {
  /** 口头禅（已清洗 + 截断）；null = 未声明或声明为空。 */
  readonly catchphrase: string | null;
  /** 个性动作种类；null = 未声明或标签无法识别。 */
  readonly gesture: PersonalityGestureKind | null;
}

/**
 * 「什么都没声明」的缺省画像（冻结；同一引用反复返回）。
 * why 同一引用：调用方常用 `===` 判定「这个角色没有个性」以跳过后续演出接线，
 *   每次新建对象会让这个判定永远为假。
 */
export const EMPTY_PERSONALITY: PersonalityProfile = Object.freeze({
  catchphrase: null,
  gesture: null,
});

/**
 * 按**码点**截断口头禅。
 * why 不在这里做清洗：清洗（去控制字符 / 压空白）是解析口径，截断是长度口径，
 *   两步分开才好各自单测；本函数只负责「超长 → 前 11 码点 + 省略号」。
 *
 * @param raw 待截断文本（调用方应已清洗过）
 * @returns 长度 ≤ 12 码点的文本（超长时总长恰好 12）
 */
export function truncateCatchphrase(raw: string): string {
  if (typeof raw !== 'string' || raw.length === 0) return '';
  const points = Array.from(raw);
  if (points.length <= CATCHPHRASE_MAX_CODEPOINTS) return raw;
  return points.slice(0, CATCHPHRASE_MAX_CODEPOINTS - 1).join('') + CATCHPHRASE_ELLIPSIS;
}

/**
 * 标签 → 动作种类（认不出返回 null）。
 *
 * 口径：先去掉**全部空白**再与三个标签**完全相等**才认。
 * why 去空白：人设是手写自由文本，「敬 礼」「敬 + 全角空格 + 礼」都该被认出来；
 *   why 要完全相等不做模糊匹配：认错动作 = 演错的演出，比不演更糟。
 *
 * @param label 人设里写的中文标签（可含空白）
 * @returns 动作种类；未知标签 / 非字符串 → null
 */
export function gestureKindForLabel(label: string): PersonalityGestureKind | null {
  if (typeof label !== 'string') return null;
  const compact = label.replace(/\s+/g, '');
  if (compact.length === 0) return null;
  for (const kind of Object.keys(PERSONALITY_GESTURE_LABELS) as PersonalityGestureKind[]) {
    if (PERSONALITY_GESTURE_LABELS[kind] === compact) return kind;
  }
  return null;
}

/**
 * 解析人设 → 人设画像。
 *
 * 口径（见文件头）：
 *   - 口头禅：第一条**行首**命中「口头禅：/口头禅:」的行，取标记之后部分，
 *     去控制字符（U+0000–U+001F 与 U+007F）→ 连续空白压成单个空格 → 空则 null，
 *     再按码点截断到 12；
 *   - 个性动作：第一条**行首**命中「个性动作：/个性动作:」的行，取标记之后部分，
 *     去全部空白后与三个标签完全相等才认，否则 null；
 *   - 两者互不影响；什么都没命中 → 返回 EMPTY_PERSONALITY 的**同一引用**。
 *
 * @param persona 人设文本（可空）
 * @returns 人设画像（永不抛错）
 */
export function resolvePersonality(persona: string | null | undefined): PersonalityProfile {
  if (typeof persona !== 'string') return EMPTY_PERSONALITY;
  if (persona.trim().length === 0) return EMPTY_PERSONALITY;

  let catchphrase: string | null = null;
  let gesture: PersonalityGestureKind | null = null;
  // 「首条命中优先」的独立旗标：命中过但**内容为空/不可识别**也算命中过，
  // 不能再让后面某一行把它盖掉（否则「第一行是空声明」会被第二行悄悄接管）。
  let catchphraseSeen = false;
  let gestureSeen = false;

  for (const rawLine of persona.split(/\r?\n/)) {
    const line = rawLine.trim();

    if (!catchphraseSeen) {
      const raw = stripMarker(line, PERSONA_CATCHPHRASE_MARKER, PERSONA_CATCHPHRASE_MARKER_ASCII);
      if (raw !== null) {
        catchphraseSeen = true;
        const cleaned = cleanCatchphrase(raw);
        catchphrase = cleaned.length === 0 ? null : truncateCatchphrase(cleaned);
      }
    }

    if (!gestureSeen) {
      const raw = stripMarker(line, PERSONA_GESTURE_MARKER, PERSONA_GESTURE_MARKER_ASCII);
      if (raw !== null) {
        gestureSeen = true;
        gesture = gestureKindForLabel(raw);
      }
    }

    if (catchphraseSeen && gestureSeen) break;
  }

  // 两项都缺省（没声明 / 声明为空 / 标签认不出）→ 回落同一份空缺省画像。
  if (catchphrase === null && gesture === null) return EMPTY_PERSONALITY;
  return { catchphrase, gesture };
}

/* ------------------------------------------------------------------ *
 * 内部工具
 * ------------------------------------------------------------------ */

/**
 * 行首标记剥离：命中 full / ascii 任一标记则返回标记之后的部分；未命中返回 null。
 *
 * why 只认行首：句中的「我的口头禅：加油」是叙述，不是声明 ——
 *   否则一句闲聊就能把角色的口头禅抢走。
 */
function stripMarker(line: string, full: string, ascii: string): string | null {
  if (line.startsWith(full)) return line.slice(full.length);
  if (line.startsWith(ascii)) return line.slice(ascii.length);
  return null;
}

/**
 * 口头禅文本清洗：去首尾空白 → 去控制字符 → 压连续空白 → 再去首尾空白。
 *
 * why 去控制字符：人设可能从外部粘贴进来，控制字符（不可见）会污染气泡文案与存档；
 *   why 压空白：多行折叠后会出现一串空格，看起来像缺字；
 *   why 末尾再 trim 一次：删掉控制字符可能**露出**原本被控制字符挡住的边界空白
 *   （如「加油 \u0000」→ 删控制字符后变成「加油 」），不补这一刀就留着尾随空格。
 */
function cleanCatchphrase(raw: string): string {
  const noControl = stripControlChars(raw.trim());
  return noControl.replace(/\s+/g, ' ').trim();
}

/**
 * 删掉控制字符（U+0000–U+001F 与 U+007F）。
 *
 * why 不用正则字面量：控制字符写进正则会被 ESLint 的 no-control-regex 拦下
 *   （那条规则是对的 —— 正则里裸写控制字符看不见也容易写错）；
 *   这里改成按码点逐个判，语义更直白，也不用为了绕 lint 加豁免注释。
 */
function stripControlChars(raw: string): string {
  let out = '';
  for (const ch of raw) {
    const code = ch.codePointAt(0) ?? 0;
    if (code <= 0x1f || code === 0x7f) continue;
    out += ch;
  }
  return out;
}

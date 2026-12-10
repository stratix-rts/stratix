/**
 * 文件职责：**exec 信封的 usage 行扫描器**（SAC L2）—— wake 路径（wake-adapter）拿到的班次
 *   结果是 `openclaw agent exec --json` 的 stdout：一份 pretty JSON 信封（缩进 2 ⇒ 每个键独占一行，
 *   上游 `writeRuntimeJson` 的拼装；2026-12-11 对着已装 openclaw 2026.12.1 的 dist 核过键序：
 *   `ok → status → final → payloads → usage → costUsd → … → model → provider → sessionId → error`）。
 *   adapter 对 stdout 只做**逐行有界扫描**（既有纪律：不整段缓冲），会话凭证已用同一手法摘
 *   （SESSION_ID_LINE_RE 取最后一次匹配）；usage 数字用正则会撞嵌套的 `usage.cost` 子对象
 *   （cost 里的 `input / output` 是美元浮点，键名与 token 计数同名）—— 这里用**带引号感知的
 *   逐行状态机**只摘顶层 `usage` 对象直属的数值键与顶层 `model` 字符串。
 * 输入：stdout 逐行（feed）。
 * 输出：snapshot() —— 捕到的 `{ usage: {…数字键}, model? }`（形如信封的子集，正好是
 *   `extractUsageFromResult` 认的「班次结果」形状；什么都没捕到 ⇒ null）。
 * 禁止事项：
 *   1. 缓冲整段输出 —— 状态机只持几个数字，行进行出（perf：班次输出可能上百万行）；
 *   2. 抛错 —— 扫描是旁路采集，坏一行 / 坏一段都静默降级（最坏 = 捕不到 = 无 usage 行）；
 *   3. 在这里碰 IO / 时钟（core 纯模块，LAW-2；CLI 可经类型剥离直载）。
 *
 * 已知边界（明说不装懂）：状态机按「每键一行」的 pretty JSON 布局读；万一上游改成单行压缩
 *   JSON，扫描会静默捕不到（usage 行缺失，不误报数字）。与 SESSION_ID_LINE_RE 的「逐行正则」
 *   是同一个现场假设，布局变了两者一起修。
 *
 * @since SAC L2（usage 事件；合同 designs-2026-12-09/sac/specs/L2-usage-events.md）。
 */

/** 顶层 `usage` 对象里值得摘的数值键白名单（都在 openclaw usage 形状里；cost 子对象的键进不来 —— 深度卡着）。 */
const USAGE_NUMBER_KEYS = new Set(['input', 'output', 'cacheRead', 'cacheWrite', 'totalTokens']);

/** 捕获结果：形如信封子集（usage 直挂数字 + 顶层 model），正好喂 extractUsageFromResult。 */
export interface CapturedEnvelopeUsage {
  readonly usage: Readonly<Record<string, number>>;
  readonly model?: string;
}

export interface EnvelopeUsageCapture {
  /** 喂一行 stdout（任意行，含非 JSON 的 banner —— 静默忽略）。 */
  feed(line: string): void;
  /** 捕到的东西（usage 一个数都没捕到且没有 model ⇒ null）。 */
  snapshot(): CapturedEnvelopeUsage | null;
}

/** 字符串值行（键 + 冒号 + 引号开头）：值里的花括号 / 引号是内容，不参与深度计数。 */
const STRING_VALUE_LINE = /^\s*"(?:[^"\\]|\\.)*"\s*:\s*"/;
/** 字符串值行连键带值（摘 model 用）。 */
const STRING_VALUE_FULL = /^\s*"((?:[^"\\]|\\.)*)"\s*:\s*"((?:[^"\\]|\\.)*)"/;
/** 数值叶行：`"key": 123,`（usage 直挂数字的形态）。 */
const NUMBER_VALUE_LINE = /^\s*"([^"]+)"\s*:\s*(-?(?:\d+(?:\.\d+)?|\.\d+))(?:[eE][+-]?\d+)?\s*,?\s*$/;
/** 开容器行：`"key": {` / `"key": [`（缩进 2 的 pretty JSON 每键一行的形态）。 */
const CONTAINER_OPEN_LINE = /^\s*"([^"]+)"\s*:\s*([{[])\s*,?\s*$/;
/** 匿名开容器行：`{` / `[`。 */
const ANON_OPEN_LINE = /^\s*[{[]\s*,?\s*$/;
/** 闭容器行：`}` / `}` + 逗号 / `]` 同形。 */
const CONTAINER_CLOSE_LINE = /^\s*[}\]]\s*,?\s*$/;
/** null / true / false 叶行（`"usage": null` —— 没有用量，不进捕获）。 */
const BARE_VALUE_LINE = /^\s*"[^"]+"\s*:\s*(?:null|true|false)\s*,?\s*$/;

/** 摘 JSON 字符串值里的转义（模型名不会有怪转义；只翻最常见的两种，翻不动的原样留）。 */
function unescapeJsonString(raw: string): string {
  return raw.replace(/\\"/g, '"').replace(/\\\\/g, '\\');
}

/**
 * 造一个信封 usage 捕获器（**纯函数工厂**；实例只持几个数字，feed 是 O(行) 的正则判断）。
 * 深度语义：文档根 `{` 后 depth = 1（顶层键所在层）；顶层 `usage` 对象内部 depth = 2；
 * 只在 depth = 2 且已进入 usage 时摘数值键 —— `usage.cost` 的子键在 depth = 3，天然进不来。
 */
export function createEnvelopeUsageCapture(): EnvelopeUsageCapture {
  let depth = 0;
  let inUsage = false;
  const usage: Record<string, number> = {};
  let model: string | undefined;
  return {
    feed(line: string): void {
      // ① 字符串值行：内容不参与深度计数（信封里 payload 文本可能带裸花括号）。
      if (STRING_VALUE_LINE.test(line)) {
        if (depth === 1 && model === undefined) {
          const matched = STRING_VALUE_FULL.exec(line);
          const key = matched?.[1];
          if (key === 'model') model = unescapeJsonString(matched?.[2] ?? '');
        }
        return;
      }
      // ② 数值叶行：只在「已进 usage 且恰在 usage 直挂层」时收。
      const numberMatched = NUMBER_VALUE_LINE.exec(line);
      if (numberMatched !== null) {
        const key = numberMatched[1] ?? '';
        const value = Number(numberMatched[2]);
        if (inUsage && depth === 2 && USAGE_NUMBER_KEYS.has(key) && Number.isFinite(value)) {
          usage[key] = value;
        }
        return;
      }
      // ③ null / 布尔叶行：`"usage": null` = 没有用量；占一行但不动深度。
      if (BARE_VALUE_LINE.test(line)) return;
      // ④ 开容器行（带键）：认出顶层 `usage` 开对象。
      const openMatched = CONTAINER_OPEN_LINE.exec(line);
      if (openMatched !== null) {
        const key = openMatched[1] ?? '';
        if (depth === 1 && key === 'usage') inUsage = true;
        depth += 1;
        return;
      }
      // ⑤ 匿名开 / 闭容器行：只动深度。
      if (ANON_OPEN_LINE.test(line)) {
        depth += 1;
        return;
      }
      if (CONTAINER_CLOSE_LINE.test(line)) {
        depth -= 1;
        if (inUsage && depth === 1) inUsage = false;
        return;
      }
      // ⑥ 其它行（banner / 压缩 JSON 段 / 空行）：忽略 —— 最坏是捕不到，不误收数字。
    },
    snapshot(): CapturedEnvelopeUsage | null {
      const keys = Object.keys(usage);
      if (keys.length === 0 && model === undefined) return null;
      return {
        usage: { ...usage },
        ...(model !== undefined ? { model } : {}),
      };
    },
  };
}

/**
 * 文件职责：**LOD 大地图 spike 的确定性伪随机源**（不进生产路径）。
 *
 * 做的是哪一段：给「程序化生镇」提供一条**可复算**的随机数流 —— 同一个 (seed, N)
 *   必须永远生成同一座镇，否则截图与性能数字就不可复核（上一单 SPIKE-PHASER 的纪律：
 *   无估读、无编造 ⇒ 数字背后必须有一条别人能重跑出来的命令）。
 *
 * 为什么不用 `Math.random()`：那会让本单所有截图/耗时数据变成「一次性快照」，
 *   父会话复核时无法复现。
 *
 * 禁止事项：
 *   1. 直接用 `Math.random()`（破坏可复算性）；
 *   2. 把随机源扩散到模块级单例（本文件只导出纯函数，状态由调用方持有）。
 */

/** mulberry32：32 位状态、周期 2^32、分布够用的轻量 PRNG（公开算法，无许可负担）。 */
export function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 闭区间整数（两端都含）。 */
export function rangeInt(rng: () => number, minInclusive: number, maxInclusive: number): number {
  const span = maxInclusive - minInclusive + 1;
  if (span <= 0) return minInclusive;
  return minInclusive + Math.floor(rng() * span) % span;
}

/** 从数组里取一个元素（数组非空由调用方保证）。 */
export function pick<T>(rng: () => number, items: readonly T[]): T {
  if (items.length === 0) throw new Error('[lod-rng] pick from empty list');
  return items[Math.floor(rng() * items.length) % items.length];
}

/** 以概率 p 命中。 */
export function chance(rng: () => number, p: number): boolean {
  return rng() < p;
}

/** Fisher–Yates 洗牌（原地、可复算）。 */
export function shuffle<T>(rng: () => number, items: T[]): T[] {
  for (let i = items.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = items[i];
    items[i] = items[j];
    items[j] = tmp;
  }
  return items;
}

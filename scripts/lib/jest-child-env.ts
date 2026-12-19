/**
 * jest 子进程环境的**单一事实源**：全量门禁与增量快门共用同一套堆上限策略。
 * ---------------------------------------------------------------------------
 * 为什么要抽出来（@since task_1797670138093_1，SPEC mission_1797670120517_4）：
 *   两条门禁链都会 spawn 一个 jest 子进程：
 *     · scripts/jest-full-logged.mjs   —— 全量门禁（合并终门）
 *     · scripts/jest-changed-since.mjs —— 增量快门（提前拦截层）
 *   堆上限策略必须**两边一致**，否则会出现「快门先假红、全量却绿」的割裂：
 *   本仓实测最重的单个套件在**全新 worker** 里跑完 heapUsed 就有 698 MB
 *   （见 reports/ops/test-infra-20261219.md），而 node 23.11.1 的默认堆上限约 1048 MB
 *   ⇒ 只剩 350 MB 余量 ⇒ 稍重一点的「相关套件」就能把 worker 堆打满
 *   ⇒ worker abort ⇒ jest 报成「Test suite failed to run」的**假红**（与真回归无关）。
 *   ⇒ 两条链都给子进程加 --max-old-space-size=4096（与 lint 4096 / typecheck 6144 同族先例）。
 *
 * why 这个文件是零相对 import 的纯 .ts：
 *   它被两条链路消费 ——
 *     ① scripts/*.mjs 用 node 23 的类型剥离直接 import（.ts 后缀相对 import）；
 *     ② tests/*.test.ts 用 ts-jest 编译后 import（无后缀）。
 *   类型剥离只吃「可擦除语法」⇒ 本模块必须自洽（无运行时代码依赖）。
 */

/** 默认堆上限（MB）。why 是 4096：与仓内 lint 的 --max-old-space-size=4096 同档；typecheck 家族用 6144。 */
export const DEFAULT_JEST_HEAP_MB = 4096;

/**
 * 给 jest 子进程算 NODE_OPTIONS：把堆上限抬到 heapMb。
 *
 * why 只动**这次子进程**的环境变量、不改全局配置：全局 NODE_OPTIONS 会把开发机上
 *   每一处 node 进程都拖上这个上限（本仓 node_modules 是多检出共享的，影响面更大）。
 *
 * why 已带 max-old-space-size 时不重复加：调用方可能自己已经指定过（尊重调用方的选择），
 *   重复加会让 NODE_OPTIONS 里出现两个同义 flag，行为取决于 flag 解析顺序 ⇒ 不确定。
 *
 * @param baseEnv - 父进程环境
 * @param heapMb - 堆上限（MB）；<= 0 表示不加（沿用环境默认）
 * @returns 新的环境对象（不改动入参）
 */
export function buildChildEnv(
  baseEnv: NodeJS.ProcessEnv,
  heapMb: number,
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...baseEnv };
  if (!heapMb || heapMb <= 0) return env;
  const existing = env.NODE_OPTIONS ?? '';
  if (/--max-old-space-size/.test(existing)) return env;
  env.NODE_OPTIONS = `${existing} --max-old-space-size=${heapMb}`.trim();
  return env;
}

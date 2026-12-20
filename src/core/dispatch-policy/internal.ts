/**
 * 文件职责：调度策略模块的**内部小件** —— 各层对象的字段清单（既当校验的词表，又当序列化与
 *   差异清单的字段顺序）和几个零依赖的取值工具。
 * 输入：待判别的值 / 待排序的键。
 * 输出：判别结果、排好序的键、冻结后的值。
 * 禁止事项：
 *   1. 从出口（index.ts）再导出 —— 这些是模块内部的手脚，对外只认 validate / diff / defaults；
 *   2. 改字段清单的**顺序** —— 它决定落盘文件的键序与 diff 的阅读顺序（先定义池、再写引用它的字段），
 *      顺序一变，同一份策略落盘的字节就变，审计里的 diff 顺序也跟着变；
 *   3. 在这里做业务判断 —— 这里只认「是不是对象 / 有没有这个键 / 键怎么排」。
 */

/** 策略顶层字段（顺序 = 类型声明顺序 = 落盘键序）。 */
export const DISPATCH_POLICY_TOP_LEVEL_FIELDS: readonly string[] = [
  'version',
  'pools',
  'priority',
  'reserve',
  'claimGraceMs',
  'balance',
  'weights',
  'budgets',
  'unmatchedTimeoutMs',
  'respectPoolHint',
  'tierFloor',
  // 扇出闸（SAC W1）：可选段，键序仍按声明顺序排在末尾（不改既有键序 —— 落盘字节要稳定）。
  'fanout',
  // 在制上限段（task_1797184030939_47）：可选段，只许末尾追加（同样为了落盘字节稳定）。
  'missionWip',
  // 拉取保留槽（R4「派单式 C−N」口径）：可选段，只许末尾追加（同样为了落盘字节稳定）。
  'pullReserveSlots',
];

/** pools 里一个池的字段（SAC FIX3 · A2-5 起追加池级唤醒间隔；只许末尾追加，不改顺序）。 */
export const DISPATCH_POLICY_POOL_FIELDS: readonly string[] = [
  'modelFamilies',
  'concurrency',
  'wakeIntervalMs',
];

/** priority 的字段。 */
export const DISPATCH_POLICY_PRIORITY_FIELDS: readonly string[] = ['default', 'byKind'];

/** reserve 里一条保留规则的字段。 */
export const DISPATCH_POLICY_RESERVE_FIELDS: readonly string[] = ['onlyFor'];

/** budgets 里一条预算的字段。 */
export const DISPATCH_POLICY_BUDGET_FIELDS: readonly string[] = ['perHour', 'reserveFor'];

/** tierFloor 的字段 = 三个难度（顺序即阅读顺序）。 */
export const DISPATCH_POLICY_TIER_FLOOR_FIELDS: readonly string[] = ['simple', 'medium', 'hard'];

/** fanout 的字段（SAC W1；顺序即阅读顺序：两个基线上限在前，逐池覆盖表在后）。 */
export const DISPATCH_POLICY_FANOUT_FIELDS: readonly string[] = [
  'maxDepth',
  'maxFanoutPerLevel',
  'byPool',
];

/** fanout.byPool 里一条池级覆盖的字段 = 一组上限（FanoutLimits，两个都要写全）。 */
export const DISPATCH_POLICY_FANOUT_LIMIT_FIELDS: readonly string[] = [
  'maxDepth',
  'maxFanoutPerLevel',
];

/** missionWip 的字段（task_1797184030939_47；顺序即阅读顺序：全局上限在前，逐实例覆盖表在后）。 */
export const DISPATCH_POLICY_MISSION_WIP_FIELDS: readonly string[] = [
  'limit',
  'byInstance',
];

/** 纯对象判据：对象且非 null 且非数组（JSON 的 object）。 */
export function isPolicyRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 自有键判据（不走原型链 —— 名字像 constructor / toString 的键不会被原型上的成员顶替）。 */
export function policyHasOwn(record: Readonly<Record<string, unknown>>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(record, key);
}

/**
 * 记录的键，按给定顺序排；不在顺序表里的键排在后面，彼此按码位序。
 * why 排序而不是照插入序：同一份策略不管调用方按键什么顺序写，落盘字节与 diff 顺序都一样。
 */
export function orderedPolicyKeys(
  record: Readonly<Record<string, unknown>>,
  order: readonly string[] = []
): string[] {
  const rank = new Map<string, number>();
  order.forEach((name, index) => rank.set(name, index));
  return Object.keys(record).sort((a, b) => {
    const rankA = rank.get(a);
    const rankB = rank.get(b);
    if (rankA !== undefined && rankB !== undefined) return rankA - rankB;
    if (rankA !== undefined) return -1;
    if (rankB !== undefined) return 1;
    return a < b ? -1 : a > b ? 1 : 0;
  });
}

/** 深冻结：对象与数组逐层冻结，其余原样返回。冻结的是策略快照 —— 谁都不许原地改。 */
export function freezePolicyValue<T>(value: T): T {
  if (Array.isArray(value)) {
    value.forEach((item) => freezePolicyValue(item));
    Object.freeze(value);
    return value;
  }
  if (isPolicyRecord(value)) {
    Object.keys(value).forEach((key) => freezePolicyValue(value[key]));
    Object.freeze(value);
  }
  return value;
}

/**
 * 文件职责：调度策略的校验 —— validatePolicy() 把一份来路不明的值（MCP 入参 / 磁盘上的 JSON）
 *   判成「合法策略（规范化后的冻结快照）」或「逐字段的问题清单」。纯函数、零 IO。
 * 输入：任意值（通常是 JSON.parse 的产物，或 MCP 调用里的 arguments.policy）。
 * 输出：DispatchPolicyValidation —— ok:true 带 policy（只含已知字段、键序固定、深冻结）；
 *   ok:false 带 errors（中文、指明字段，可直接展示）。
 * 禁止事项：
 *   1. 碰 IO / 时钟 / 随机 —— 同样的输入必得同样的结论（core 是零 IO 纯逻辑层，LAW-2）；
 *   2. 静默兜底 —— 缺字段不补缺省、未知字段不丢弃、非法数字不取整：一律报出来，由调用方改
 *      （悄悄替调用方圆场，等于让一份它没写过的策略生效）；
 *   3. 走原型链取值 —— 池名一类的外部字符串当键用，查表只认自有键（policyHasOwn）；
 *   4. 无界输出 —— 问题清单有条数上限，免得一份烂输入刷出几千行。
 */

import { MAX_MISSION_WIP_LIMIT } from '../types';

import {
  DISPATCH_POLICY_BUDGET_FIELDS,
  DISPATCH_POLICY_FANOUT_FIELDS,
  DISPATCH_POLICY_FANOUT_LIMIT_FIELDS,
  DISPATCH_POLICY_MISSION_WIP_FIELDS,
  DISPATCH_POLICY_POOL_FIELDS,
  DISPATCH_POLICY_PRIORITY_FIELDS,
  DISPATCH_POLICY_RESERVE_FIELDS,
  DISPATCH_POLICY_TIER_FLOOR_FIELDS,
  DISPATCH_POLICY_TOP_LEVEL_FIELDS,
  freezePolicyValue,
  isPolicyRecord,
  orderedPolicyKeys,
  policyHasOwn,
} from './internal';
import {
  DISPATCH_POLICY_BALANCE_MODES,
  DISPATCH_POLICY_TIERS,
  DISPATCH_POLICY_USAGE_CLASSES,
  DISPATCH_POLICY_VERSION,
  type DispatchPolicy,
  type DispatchPolicyBalance,
  type DispatchPolicyBudget,
  type DispatchPolicyDifficulty,
  type DispatchPolicyMissionWip,
  type DispatchPolicyPool,
  type DispatchPolicyPriority,
  type DispatchPolicyReserve,
  type DispatchPolicyTier,
  type DispatchPolicyTierFloor,
  type DispatchPolicyUsageClass,
  type FanoutLimits,
  type FanoutPolicyFanout,
} from './types';

/**
 * 名字（任务类别名 / 保留类别名）的形状：字母或数字开头，其后字母 / 数字 / `_` / `-`，1–64 位。
 * 池名**不**用它 —— 池名另有更严的一套（DISPATCH_POLICY_POOL_NAME_PATTERN，见下）。
 * why 要限形状：这些名字会当 JSON 的键、当差异清单里路径的一段（pools.plan-b），将来可能进日志与
 *   状态文件名 —— 含空白、点、斜杠的名字到那时才发现没法用，就已经写在审计里了。
 */
export const DISPATCH_POLICY_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

/**
 * 池名的形状：小写字母开头，其后小写字母 / 数字 / `-`，1–40 位（wave-a 评审收修 A2-3）。
 * why 比别的名字严：池名是 worker 画像上的 `pool` 标注要逐字对上的那个键（调度代码化 A0 × A2），
 *   两边各写一套形状就总有一边写得进、另一边认不出 —— 这里定成两边共用的最简公共写法
 *   （不分大小写歧义、不带 `_` / `.`、不超过 40 位）；`__proto__` 一类也落不进这个形状。
 * 画像那边的口径见 src/core/capability/patch.ts 与 MCP 工具 stratix_worker_profile_set。
 */
export const DISPATCH_POLICY_POOL_NAME_PATTERN = /^[a-z][a-z0-9-]{0,39}$/;
/** 池名的长度上限（DISPATCH_POLICY_POOL_NAME_PATTERN 允许的最多位数）。 */
export const DISPATCH_POLICY_POOL_NAME_MAX_LENGTH = 40;

/** 池的个数上限。 */
export const DISPATCH_POLICY_MAX_POOLS = 64;
/** priority.byKind 里类别名的个数上限。 */
export const DISPATCH_POLICY_MAX_KINDS = 64;
/**
 * missionWip.byInstance 里逐实例覆盖条数的上限（task_1797184030939_47）。
 * why 要有界：这一段是策略里唯一按实例分列的地方，条数随部署的项目实例数走 ——
 *   不封顶的话，一份策略能塞进成千上万个实例键，落盘与 diff 都要照单全收。
 */
export const DISPATCH_POLICY_MAX_INSTANCES = 64;
/** 单个模型族的码点上限。 */
export const DISPATCH_POLICY_MAX_FAMILY_CODE_POINTS = 64;
/** 各类名单（池顺序 / 保留类别 / 档位下限）的条数上限。 */
export const DISPATCH_POLICY_MAX_LIST_ITEMS = 64;
/** 数值上限（毫秒 / token 数 / 权重共用）：再大就不是「正且有限」能兜住的数了。 */
export const DISPATCH_POLICY_MAX_NUMBER: number = Number.MAX_SAFE_INTEGER;
/** 一次校验最多列出的问题条数（含末尾的「另有 N 处」）。 */
export const DISPATCH_POLICY_MAX_ISSUES = 50;

const NAME_RULE = '只允许字母 / 数字 / _ / -，1–64 位，以字母或数字开头';
const POOL_NAME_RULE = '只允许小写字母 / 数字 / -，1–40 位，以小写字母开头';

/** 一处问题：出错的字段路径 + 面向人的一句话。 */
export interface DispatchPolicyIssue {
  /**
   * 字段路径，相对策略根（不带 policy. 前缀），如 pools.local.concurrency、
   * priority.default[1]、weights.glm；数组元素带下标。
   */
  readonly path: string;
  /** 面向人的一句话：什么错了（中文，可直接转述）。 */
  readonly message: string;
}

/** 校验结果：合法 ⇒ 规范化后的策略；不合法 ⇒ 问题清单（至少一条）。 */
export type DispatchPolicyValidation =
  | { readonly ok: true; readonly policy: DispatchPolicy }
  | { readonly ok: false; readonly errors: readonly DispatchPolicyIssue[] };

interface Collector {
  readonly issues: DispatchPolicyIssue[];
  /** 超出条数上限而没列出的问题数。 */
  dropped: number;
}

type ItemValidator<T extends string> = (
  collector: Collector,
  itemPath: string,
  item: unknown
) => T | null;

/** 一张「名字 → 条目」表的校验规则。 */
interface MapSpec<V> {
  readonly maxEntries: number;
  /** 条数上限报错里的量词，如「个池」「个类别」。 */
  readonly entryUnit: string;
  /**
   * 「收到 N 个」里的量词（缺省「个」）。
   * why 与 entryUnit 分开：上界那条说「最多 64 个池」，计数那条说「收到 65 个」——
   *   「65 个池」读起来像「65 个池子里的某个」，中文里数词与量词不能这么叠。
   */
  readonly countUnit?: string;
  /**
   * 这一层该长什么样的白话说明（可选）—— 出现在「必须是对象」的错误文案里。
   * why 要这句：模型看到「pools 必须是对象」时不知道该给什么形状；说清「池名 → { modelFamilies, concurrency, wakeIntervalMs? }」
   * 它就能一次改对，不用来回试。池条目可另带 wakeIntervalMs / usageClass。
   */
  readonly shapeHint?: string;
  readonly validateKey: (
    collector: Collector,
    keyPath: string,
    key: string,
    poolNames: ReadonlySet<string> | null
  ) => boolean;
  readonly validateEntry: (
    collector: Collector,
    keyPath: string,
    entryValue: unknown
  ) => V | null;
}

function report(collector: Collector, path: string, message: string): void {
  // 留最后一行给「另有 N 处」的汇总。
  if (collector.issues.length < DISPATCH_POLICY_MAX_ISSUES - 1) {
    collector.issues.push({ path, message });
    return;
  }
  collector.dropped += 1;
}

function finishIssues(collector: Collector): readonly DispatchPolicyIssue[] {
  if (collector.dropped === 0) return collector.issues;
  return [
    ...collector.issues,
    { path: '…', message: `另有 ${collector.dropped} 处问题没有列出（先改上面这些，再重新校验）` },
  ];
}

function codePointLength(text: string): number {
  return [...text].length;
}

function joinPath(parentPath: string, key: string): string {
  return parentPath === '' ? key : `${parentPath}.${key}`;
}

/** 收到的值是什么（中文类型名 —— 报错里说「收到 数组」比说「类型不对」有用）。 */
function describeValue(value: unknown): string {
  if (value === undefined) return '未给';
  if (value === null) return 'null';
  if (Array.isArray(value)) return '数组';
  if (typeof value === 'object') return '对象';
  switch (typeof value) {
    case 'string': return '字符串';
    case 'number': return '数字';
    case 'boolean': return '布尔值';
    default: return typeof value;
  }
}

/** 含空白或控制字符（C0 / C1）—— 标识类字符串不该有这些。 */
function hasWhitespaceOrControl(text: string): boolean {
  for (const char of text) {
    if (/\s/u.test(char)) return true;
    const code = char.codePointAt(0) ?? 0;
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) return true;
  }
  return false;
}

/** 报错里回显收到的值：短字符串 / 数字原样给出（拼写错误一眼能看出），太长或结构化的只给类型名。 */
function preview(value: unknown): string {
  if (typeof value === 'number') return String(value);
  if (typeof value === 'string' && codePointLength(value) <= 40 && !hasWhitespaceOrControl(value)) {
    return value;
  }
  return describeValue(value);
}

function isValidName(name: string): boolean {
  return DISPATCH_POLICY_NAME_PATTERN.test(name);
}

function isValidPoolName(name: string): boolean {
  return DISPATCH_POLICY_POOL_NAME_PATTERN.test(name);
}

/** 报「这一层不认识的字段」。 */
function reportUnknownKeys(
  collector: Collector,
  path: string,
  record: Readonly<Record<string, unknown>>,
  fields: readonly string[]
): void {
  for (const key of orderedPolicyKeys(record, fields)) {
    if (fields.includes(key)) continue;
    const keyPath = joinPath(path, key);
    report(collector, keyPath, `${keyPath} 不是已知字段（这一层只认：${fields.join(' / ')}）`);
  }
}

/**
 * 「这个必填字段没给」的哨兵。
 *
 * why 要一个哨兵而不是返回 undefined：缺字段时只能报**一条**「X 缺失」——
 * 若继续拿 undefined 去跑类型校验，同一处会再报一条「X 必须是数组（收到 未给）」，
 * 模型看到两条说同一件事的错误，反而不知道该先修哪个。哨兵让调用方当场收手。
 */
const MISSING = Symbol('dispatch-policy-missing');

/** 取一个必填字段；缺失（没这个键，或值是 undefined）就报出来并返回 MISSING 哨兵。 */
function requiredField(
  collector: Collector,
  parentPath: string,
  record: Readonly<Record<string, unknown>>,
  field: string
): unknown {
  if (!policyHasOwn(record, field) || record[field] === undefined) {
    const fieldPath = joinPath(parentPath, field);
    report(collector, fieldPath, `${fieldPath} 缺失`);
    return MISSING;
  }
  return record[field];
}

/** 这个必填字段没给（拿到的是哨兵）？ */
function isMissing(value: unknown): boolean {
  return value === MISSING;
}

/** 封闭对象：必须是对象，且不含字段清单之外的键；是对象就把它交回去继续往下验。 */
function closedRecord(
  collector: Collector,
  path: string,
  value: unknown,
  fields: readonly string[]
): Readonly<Record<string, unknown>> | null {
  if (!isPolicyRecord(value)) {
    report(collector, path, `${path} 必须是对象（收到 ${describeValue(value)}）`);
    return null;
  }
  reportUnknownKeys(collector, path, value, fields);
  return value;
}

/** 正数（有限、不超过上限）；integer 时还必须是整数。 */
function positiveNumber(
  collector: Collector,
  path: string,
  value: unknown,
  options: { readonly integer?: boolean; readonly max?: number } = {}
): number | null {
  if (typeof value !== 'number') {
    report(collector, path, `${path} 必须是数字（收到 ${describeValue(value)}）`);
    return null;
  }
  if (!Number.isFinite(value)) {
    report(collector, path, `${path} 必须是有限数字（收到 ${String(value)}）`);
    return null;
  }
  if (value <= 0) {
    report(collector, path, `${path} 必须是正数（收到 ${String(value)}）`);
    return null;
  }
  if (options.integer && !Number.isInteger(value)) {
    report(collector, path, `${path} 必须是正整数（收到 ${String(value)}）`);
    return null;
  }
  // 段自己的天花板（比通用的 MAX_SAFE_INTEGER 小得多）：报的是这一段的尺子，
  //   让改的人一眼看出「这个值太大」，而不是去猜上限是多少。
  if (options.max !== undefined && value > options.max) {
    report(collector, path, `${path} 不能超过 ${options.max}（收到 ${String(value)}）`);
    return null;
  }
  if (value > DISPATCH_POLICY_MAX_NUMBER) {
    report(collector, path, `${path} 不能超过 ${DISPATCH_POLICY_MAX_NUMBER}（收到 ${String(value)}）`);
    return null;
  }
  return value;
}

/**
 * 非负整数（有限、≥ 0、整数）：R4「派单式 C−N」口径的拉取保留槽数用它。
 * why 0 合法而负数不合法：0 = 关闭保留（派单式与拉取式同用 C，逐字回到旧口径）；
 *   负数没有含义（保留槽是「让位」，不是「扩容」）⇒ 报错，不静悄悄地夹成 0。
 */
function nonNegativeInteger(collector: Collector, path: string, value: unknown): number | null {
  if (typeof value !== 'number') {
    report(collector, path, `${path} 必须是数字（收到 ${describeValue(value)}）`);
    return null;
  }
  if (!Number.isFinite(value)) {
    report(collector, path, `${path} 必须是有限数字（收到 ${String(value)}）`);
    return null;
  }
  if (!Number.isInteger(value)) {
    report(collector, path, `${path} 必须是整数（收到 ${String(value)}）`);
    return null;
  }
  if (value < 0) {
    report(collector, path, `${path} 不能是负数（收到 ${String(value)}）`);
    return null;
  }
  if (value > DISPATCH_POLICY_MAX_NUMBER) {
    report(collector, path, `${path} 不能超过 ${DISPATCH_POLICY_MAX_NUMBER}（收到 ${String(value)}）`);
    return null;
  }
  return value;
}

/**
 * 一列名字：数组、每项过校验、不重复。
 * emptyMessage：空数组的报错文案；给 null 表示空数组合法（如没有池时的 priority.default）。
 */
function stringList<T extends string>(
  collector: Collector,
  path: string,
  value: unknown,
  validateItem: ItemValidator<T>,
  emptyMessage: string | null
): T[] | null {
  if (!Array.isArray(value)) {
    report(collector, path, `${path} 必须是数组（收到 ${describeValue(value)}）`);
    return null;
  }
  if (value.length === 0) {
    if (emptyMessage !== null) report(collector, path, emptyMessage);
    return emptyMessage === null ? [] : null;
  }
  const tooMany = value.length > DISPATCH_POLICY_MAX_LIST_ITEMS;
  if (tooMany) {
    report(
      collector,
      path,
      `${path} 超过 ${DISPATCH_POLICY_MAX_LIST_ITEMS} 条上限（收到 ${value.length} 条）`
    );
  }
  const seen = new Set<string>();
  const items: T[] = [];
  let valid = !tooMany;
  value.forEach((item, index) => {
    const itemPath = `${path}[${index}]`;
    const normalized = validateItem(collector, itemPath, item);
    if (normalized === null) {
      valid = false;
      return;
    }
    if (seen.has(normalized)) {
      report(collector, itemPath, `${path} 里「${normalized}」出现了两次`);
      valid = false;
      return;
    }
    seen.add(normalized);
    items.push(normalized);
  });
  return valid ? items : null;
}

/** 模型族：不带空白的非空字符串，不超过 64 码点。 */
function familyItem(collector: Collector, itemPath: string, item: unknown): string | null {
  if (
    typeof item !== 'string'
    || item.length === 0
    || codePointLength(item) > DISPATCH_POLICY_MAX_FAMILY_CODE_POINTS
    || hasWhitespaceOrControl(item)
  ) {
    report(
      collector,
      itemPath,
      `${itemPath} 必须是不带空白的非空字符串（不超过 ${DISPATCH_POLICY_MAX_FAMILY_CODE_POINTS} 码点；收到 ${preview(item)}）`
    );
    return null;
  }
  return item;
}

/** 一个名字（类别名 / 保留类别名）。 */
function tokenItem(collector: Collector, itemPath: string, item: unknown): string | null {
  if (typeof item !== 'string') {
    report(collector, itemPath, `${itemPath} 必须是字符串（收到 ${describeValue(item)}）`);
    return null;
  }
  if (!isValidName(item)) {
    report(collector, itemPath, `${itemPath}「${item}」不是合法的名字（${NAME_RULE}）`);
    return null;
  }
  return item;
}

/** 档位：只能是四个档之一。 */
function tierItem(
  collector: Collector,
  itemPath: string,
  item: unknown
): DispatchPolicyTier | null {
  if (typeof item !== 'string' || !(DISPATCH_POLICY_TIERS as readonly string[]).includes(item)) {
    report(
      collector,
      itemPath,
      `${itemPath}「${preview(item)}」不是合法的档位（只能是：${DISPATCH_POLICY_TIERS.join(' / ')}）`
    );
    return null;
  }
  return item as DispatchPolicyTier;
}

function describePools(poolNames: ReadonlySet<string>): string {
  if (poolNames.size === 0) return '（现在没有任何池：先在 pools 里定义）';
  return `（现有池：${[...poolNames].sort().join(' / ')}）`;
}

/** 引用一个池的名单项：名字合法，且这个池存在。pools 自己不合法时（poolNames 为 null）只验名字。 */
function poolRefItem(poolNames: ReadonlySet<string> | null): ItemValidator<string> {
  return (collector, itemPath, item) => {
    const name = tokenItem(collector, itemPath, item);
    if (name === null || poolNames === null) return name;
    if (!poolNames.has(name)) {
      report(collector, itemPath, `${itemPath} 引用了不存在的池「${name}」${describePools(poolNames)}`);
      return null;
    }
    return name;
  };
}

/** 键是名字（类别名 / 保留类别名；引用池的键先过它、再查池在不在）。 */
function nameKey(collector: Collector, keyPath: string, key: string): boolean {
  if (isValidName(key)) return true;
  report(collector, keyPath, `${keyPath}「${key}」不是合法的名字（${NAME_RULE}）`);
  return false;
}

/** pools 这一层的键是池名：按更严的池名形状判（定义池的地方是池名的唯一出处）。 */
function poolNameKey(collector: Collector, keyPath: string, key: string): boolean {
  if (isValidPoolName(key)) return true;
  report(collector, keyPath, `${keyPath}「${key}」不是合法的名字（池名${POOL_NAME_RULE}）`);
  return false;
}

/** 键必须是一个已存在的池。pools 自己不合法时（poolNames 为 null）只验名字。 */
function poolKey(
  collector: Collector,
  keyPath: string,
  key: string,
  poolNames: ReadonlySet<string> | null
): boolean {
  if (!nameKey(collector, keyPath, key)) return false;
  if (poolNames !== null && !poolNames.has(key)) {
    report(collector, keyPath, `${keyPath} 引用了不存在的池「${key}」${describePools(poolNames)}`);
    return false;
  }
  return true;
}

/** 「名字 → 条目」的表。返回 null = 这一层有任何问题。 */
function validateMap<V>(
  collector: Collector,
  path: string,
  value: unknown,
  spec: MapSpec<V>,
  poolNames: ReadonlySet<string> | null
): Record<string, V> | null {
  if (!isPolicyRecord(value)) {
    const shape = spec.shapeHint === undefined ? '' : `${spec.shapeHint}；`;
    report(collector, path, `${path} 必须是对象（${shape}收到 ${describeValue(value)}）`);
    return null;
  }
  const keys = orderedPolicyKeys(value);
  const tooMany = keys.length > spec.maxEntries;
  if (tooMany) {
    report(
      collector,
      path,
      `${path} 最多 ${spec.maxEntries} ${spec.entryUnit}（收到 ${keys.length} ${spec.countUnit ?? '个'}）`
    );
  }
  const entries: Record<string, V> = {};
  let valid = !tooMany;
  for (const key of keys) {
    const keyPath = `${path}.${key}`;
    if (!spec.validateKey(collector, keyPath, key, poolNames)) {
      valid = false;
      continue;
    }
    const entry = spec.validateEntry(collector, keyPath, value[key]);
    if (entry === null) {
      valid = false;
      continue;
    }
    entries[key] = entry;
  }
  return valid ? entries : null;
}

function validatePoolEntry(
  collector: Collector,
  poolPath: string,
  entryValue: unknown
): DispatchPolicyPool | null {
  const entry = closedRecord(collector, poolPath, entryValue, DISPATCH_POLICY_POOL_FIELDS);
  if (entry === null) return null;
  const rawFamilies = requiredField(collector, poolPath, entry, 'modelFamilies');
  const rawConcurrency = requiredField(collector, poolPath, entry, 'concurrency');
  // 缺字段时只报那一条（requiredField 已经报过），不再顺手报一条类型错。
  const modelFamilies = isMissing(rawFamilies)
    ? null
    : stringList(
      collector,
      `${poolPath}.modelFamilies`,
      rawFamilies,
      familyItem,
      `${poolPath}.modelFamilies 至少要有一个模型族（没有模型族的池永远匹配不到 worker）`
    );
  const concurrency = isMissing(rawConcurrency)
    ? null
    : positiveNumber(
      collector,
      `${poolPath}.concurrency`,
      rawConcurrency,
      { integer: true }
    );
  if (modelFamilies === null || concurrency === null) return null;
  const pool: {
    modelFamilies: string[];
    concurrency: number;
    wakeIntervalMs?: number;
    usageClass?: DispatchPolicyUsageClass;
  } = {
    modelFamilies,
    concurrency,
  };
  // 池级唤醒间隔（SAC FIX3 · A2-5）：可选，写了才验；不写 = 泵回落全局可调项（tuning.poolWakeIntervalMs）。
  if (policyHasOwn(entry, 'wakeIntervalMs') && entry.wakeIntervalMs !== undefined) {
    const wakeIntervalMs = positiveNumber(collector, `${poolPath}.wakeIntervalMs`, entry.wakeIntervalMs);
    if (wakeIntervalMs === null) return null;
    pool.wakeIntervalMs = wakeIntervalMs;
  }
  if (policyHasOwn(entry, 'usageClass') && entry.usageClass !== undefined) {
    const usageClass = entry.usageClass;
    if (typeof usageClass !== 'string' || !(DISPATCH_POLICY_USAGE_CLASSES as readonly string[]).includes(usageClass)) {
      report(
        collector,
        `${poolPath}.usageClass`,
        `${poolPath}.usageClass 只能是：${DISPATCH_POLICY_USAGE_CLASSES.join(' / ')}（收到 ${preview(usageClass)}）`
      );
      return null;
    }
    pool.usageClass = usageClass as DispatchPolicyUsageClass;
  }
  return pool;
}

function validatePriority(
  collector: Collector,
  value: unknown,
  poolNames: ReadonlySet<string> | null
): DispatchPolicyPriority | null {
  const priority = closedRecord(collector, 'priority', value, DISPATCH_POLICY_PRIORITY_FIELDS);
  if (priority === null) return null;

  // 有池时 default 不能空：空了就没人先领，池都白定义；没有池时它只能也必须为空。
  const hasPools = poolNames !== null && poolNames.size > 0;
  const rawDefault = requiredField(collector, 'priority', priority, 'default');
  const rawByKind = requiredField(collector, 'priority', priority, 'byKind');
  const defaultList = isMissing(rawDefault)
    ? null
    : stringList(
      collector,
      'priority.default',
      rawDefault,
      poolRefItem(poolNames),
      hasPools
        ? `priority.default 至少要有一个池（现在定义了 ${poolNames?.size ?? 0} 个池；按谁先领的顺序写）`
        : null
    );
  const byKind = isMissing(rawByKind)
    ? null
    : validateMap(
      collector,
      'priority.byKind',
      rawByKind,
      {
        maxEntries: DISPATCH_POLICY_MAX_KINDS,
        entryUnit: '个类别',
        validateKey: (keyCollector, keyPath, key) => nameKey(keyCollector, keyPath, key),
        validateEntry: (entryCollector, keyPath, entryValue) =>
          stringList(
            entryCollector,
            keyPath,
            entryValue,
            poolRefItem(poolNames),
            `${keyPath} 至少要有一个池（不想给这个类别单独排序，就删掉 ${keyPath}）`
          ),
      },
      null
    );
  if (defaultList === null || byKind === null) return null;
  return { default: defaultList, byKind };
}

function validateReserveEntry(
  collector: Collector,
  keyPath: string,
  entryValue: unknown
): DispatchPolicyReserve | null {
  const entry = closedRecord(collector, keyPath, entryValue, DISPATCH_POLICY_RESERVE_FIELDS);
  if (entry === null) return null;
  const rawOnlyFor = requiredField(collector, keyPath, entry, 'onlyFor');
  if (isMissing(rawOnlyFor)) return null;
  const onlyFor = stringList(
    collector,
    `${keyPath}.onlyFor`,
    rawOnlyFor,
    tokenItem,
    `${keyPath}.onlyFor 至少要写一类活（不想保留这个池，就删掉 ${keyPath}）`
  );
  return onlyFor === null ? null : { onlyFor };
}

function validateBudgetEntry(
  collector: Collector,
  keyPath: string,
  entryValue: unknown
): DispatchPolicyBudget | null {
  const entry = closedRecord(collector, keyPath, entryValue, DISPATCH_POLICY_BUDGET_FIELDS);
  if (entry === null) return null;
  const budget: { perHour?: number; reserveFor?: string[] } = {};
  let valid = true;
  if (policyHasOwn(entry, 'perHour') && entry.perHour !== undefined) {
    const perHour = positiveNumber(collector, `${keyPath}.perHour`, entry.perHour);
    if (perHour === null) valid = false;
    else budget.perHour = perHour;
  }
  if (policyHasOwn(entry, 'reserveFor') && entry.reserveFor !== undefined) {
    const reserveFor = stringList(
      collector,
      `${keyPath}.reserveFor`,
      entry.reserveFor,
      tokenItem,
      `${keyPath}.reserveFor 至少要写一类活（不想保留，就不写这个字段）`
    );
    if (reserveFor === null) valid = false;
    else budget.reserveFor = reserveFor;
  }
  return valid ? budget : null;
}

function validateTierFloor(
  collector: Collector,
  value: unknown
): DispatchPolicyTierFloor | null {
  const floor = closedRecord(collector, 'tierFloor', value, DISPATCH_POLICY_TIER_FLOOR_FIELDS);
  if (floor === null) return null;
  const listFor = (difficulty: DispatchPolicyDifficulty): DispatchPolicyTier[] | null => {
    const raw = requiredField(collector, 'tierFloor', floor, difficulty);
    if (isMissing(raw)) return null;
    return stringList(
      collector,
      `tierFloor.${difficulty}`,
      raw,
      tierItem,
      `tierFloor.${difficulty} 至少要有一个档位（空着，这个难度的任务就没人能领）`
    );
  };
  const simple = listFor('simple');
  const medium = listFor('medium');
  const hard = listFor('hard');
  if (simple === null || medium === null || hard === null) return null;
  return { simple, medium, hard };
}

/** fanout.byPool 里的一条池级覆盖 = 一组上限（FanoutLimits）：两个值都要写全，不做半截覆盖。 */
function validateFanoutLimitsEntry(
  collector: Collector,
  entryPath: string,
  entryValue: unknown
): FanoutLimits | null {
  const entry = closedRecord(collector, entryPath, entryValue, DISPATCH_POLICY_FANOUT_LIMIT_FIELDS);
  if (entry === null) return null;
  const rawMaxDepth = requiredField(collector, entryPath, entry, 'maxDepth');
  const maxDepth = isMissing(rawMaxDepth)
    ? null
    : positiveNumber(collector, `${entryPath}.maxDepth`, rawMaxDepth, { integer: true });
  const rawMaxFanout = requiredField(collector, entryPath, entry, 'maxFanoutPerLevel');
  const maxFanoutPerLevel = isMissing(rawMaxFanout)
    ? null
    : positiveNumber(collector, `${entryPath}.maxFanoutPerLevel`, rawMaxFanout, { integer: true });
  if (maxDepth === null || maxFanoutPerLevel === null) return null;
  return { maxDepth, maxFanoutPerLevel };
}

/**
 * 扇出闸段（SAC W1，可选段 —— 没写 = 用 core/dispatch 的缺省上限，不在这里补缺省）：
 * 写了就必须写全 maxDepth / maxFanoutPerLevel（正整数）；byPool 可选，键必须引用 pools 里
 * 已定义的池（与 reserve / weights / budgets 同一把尺），每条整组覆盖。
 */
function validateFanout(
  collector: Collector,
  value: unknown,
  poolNames: ReadonlySet<string> | null
): FanoutPolicyFanout | null {
  const section = closedRecord(collector, 'fanout', value, DISPATCH_POLICY_FANOUT_FIELDS);
  if (section === null) return null;
  const rawMaxDepth = requiredField(collector, 'fanout', section, 'maxDepth');
  const maxDepth = isMissing(rawMaxDepth)
    ? null
    : positiveNumber(collector, 'fanout.maxDepth', rawMaxDepth, { integer: true });
  const rawMaxFanout = requiredField(collector, 'fanout', section, 'maxFanoutPerLevel');
  const maxFanoutPerLevel = isMissing(rawMaxFanout)
    ? null
    : positiveNumber(collector, 'fanout.maxFanoutPerLevel', rawMaxFanout, { integer: true });
  // byPool 可选：没写不出键（可选字段缺省 = 无键，不冒充空表）；写了就按「名字 → 条目」的表验。
  const rawByPool = policyHasOwn(section, 'byPool') && section.byPool !== undefined
    ? section.byPool
    : undefined;
  const byPool = rawByPool === undefined
    ? undefined
    : validateMap(
      collector,
      'fanout.byPool',
      rawByPool,
      {
        maxEntries: DISPATCH_POLICY_MAX_POOLS,
        entryUnit: '条池级覆盖',
        validateKey: (keyCollector, keyPath, key, names) => poolKey(keyCollector, keyPath, key, names),
        validateEntry: (entryCollector, keyPath, entryValue) =>
          validateFanoutLimitsEntry(entryCollector, keyPath, entryValue),
      },
      poolNames
    );
  if (maxDepth === null || maxFanoutPerLevel === null) return null;
  // 验过即收窄：null 只会来自 validateMap 的失败（问题已进 collector）——早退，别把 null 带进冻结快照。
  if (byPool === null) return null;
  return {
    maxDepth,
    maxFanoutPerLevel,
    ...(byPool === undefined ? {} : { byPool }),
  };
}

/**
 * 在制上限段（task_1797184030939_47，可选段 —— 没写 = 用缺省上限 2，不在这里补缺省）：
 * 写了就必须写全 limit（正整数 1..MAX_MISSION_WIP_LIMIT）；byInstance 可选，键是项目实例 id，
 * 每条整组覆盖（也是正整数 1..MAX_MISSION_WIP_LIMIT）。
 * why 0 不合法：上限 0 等于「永远不派活」—— 派活派不出去这件事不该由一份配置静悄悄地定下来。
 */
function validateMissionWip(
  collector: Collector,
  value: unknown
): DispatchPolicyMissionWip | null {
  const section = closedRecord(collector, 'missionWip', value, DISPATCH_POLICY_MISSION_WIP_FIELDS);
  if (section === null) return null;
  const rawLimit = requiredField(collector, 'missionWip', section, 'limit');
  const limit = isMissing(rawLimit)
    ? null
    : positiveNumber(collector, 'missionWip.limit', rawLimit, {
      integer: true,
      max: MAX_MISSION_WIP_LIMIT,
    });
  // byInstance 可选：没写不出键（可选字段缺省 = 无键，不冒充空表）；写了就按「实例 id → 上限」的表验。
  const rawByInstance = policyHasOwn(section, 'byInstance') && section.byInstance !== undefined
    ? section.byInstance
    : undefined;
  const byInstance = rawByInstance === undefined
    ? undefined
    : validateMap(
      collector,
      'missionWip.byInstance',
      rawByInstance,
      {
        maxEntries: DISPATCH_POLICY_MAX_INSTANCES,
        entryUnit: '个项目实例',
        shapeHint: '项目实例 id → 在制上限（1..100）',
        validateKey: (keyCollector, keyPath, key) => nameKey(keyCollector, keyPath, key),
        validateEntry: (entryCollector, keyPath, entryValue) =>
          positiveNumber(entryCollector, keyPath, entryValue, {
            integer: true,
            max: MAX_MISSION_WIP_LIMIT,
          }),
      },
      null
    );
  if (limit === null) return null;
  // 验过即收窄：null 只会来自 validateMap 的失败（问题已进 collector）——早退，别把 null 带进冻结快照。
  if (byInstance === null) return null;
  return {
    limit,
    ...(byInstance === undefined ? {} : { byInstance }),
  };
}

function validateBalance(collector: Collector, value: unknown): DispatchPolicyBalance | null {
  if (typeof value !== 'string' || !(DISPATCH_POLICY_BALANCE_MODES as readonly string[]).includes(value)) {
    report(
      collector,
      'balance',
      `balance 只能是：${DISPATCH_POLICY_BALANCE_MODES.join(' / ')}（收到 ${preview(value)}）`
    );
    return null;
  }
  return value as DispatchPolicyBalance;
}

function validateBoolean(collector: Collector, path: string, value: unknown): boolean | null {
  if (typeof value !== 'boolean') {
    report(collector, path, `${path} 必须是布尔值（true / false；收到 ${describeValue(value)}）`);
    return null;
  }
  return value;
}

function validateRoot(input: unknown, collector: Collector): DispatchPolicy | null {
  if (!isPolicyRecord(input)) {
    report(collector, 'policy', `调度策略必须是对象（收到 ${describeValue(input)}）`);
    return null;
  }
  reportUnknownKeys(collector, '', input, DISPATCH_POLICY_TOP_LEVEL_FIELDS);

  const rawVersion = requiredField(collector, '', input, 'version');
  const versionOk = !isMissing(rawVersion) && rawVersion === DISPATCH_POLICY_VERSION;
  if (!isMissing(rawVersion) && !versionOk) {
    report(
      collector,
      'version',
      `version 必须是 ${DISPATCH_POLICY_VERSION}（收到 ${preview(rawVersion)}）—— 本版本只认 ${DISPATCH_POLICY_VERSION}`
    );
  }

  const rawPools = requiredField(collector, '', input, 'pools');
  const pools = isMissing(rawPools)
    ? null
    : validateMap(
      collector,
      'pools',
      rawPools,
      {
        maxEntries: DISPATCH_POLICY_MAX_POOLS,
        entryUnit: '个池',
        shapeHint: '池名 → { modelFamilies, concurrency, wakeIntervalMs?, usageClass? }',
        validateKey: (keyCollector, keyPath, key) => poolNameKey(keyCollector, keyPath, key),
        validateEntry: (entryCollector, keyPath, entryValue) =>
          validatePoolEntry(entryCollector, keyPath, entryValue),
      },
      null
    );
  // pools 自己不合法时（null）引用检查略过：那时每个引用都会跟着报「池不存在」，把真正的问题淹掉。
  const poolNames = pools === null ? null : new Set(Object.keys(pools));

  const rawPriority = requiredField(collector, '', input, 'priority');
  const priority = isMissing(rawPriority)
    ? null
    : validatePriority(collector, rawPriority, poolNames);

  const rawReserve = requiredField(collector, '', input, 'reserve');
  const reserve = isMissing(rawReserve)
    ? null
    : validateMap(
      collector,
      'reserve',
      rawReserve,
      {
        maxEntries: DISPATCH_POLICY_MAX_POOLS,
        entryUnit: '条保留规则',
        validateKey: (keyCollector, keyPath, key, names) => poolKey(keyCollector, keyPath, key, names),
        validateEntry: (entryCollector, keyPath, entryValue) =>
          validateReserveEntry(entryCollector, keyPath, entryValue),
      },
      poolNames
    );

  const rawClaimGraceMs = requiredField(collector, '', input, 'claimGraceMs');
  const claimGraceMs = isMissing(rawClaimGraceMs)
    ? null
    : positiveNumber(collector, 'claimGraceMs', rawClaimGraceMs);

  const rawBalance = requiredField(collector, '', input, 'balance');
  const balance = isMissing(rawBalance)
    ? null
    : validateBalance(collector, rawBalance);

  const rawWeights = requiredField(collector, '', input, 'weights');
  const weights = isMissing(rawWeights)
    ? null
    : validateMap(
      collector,
      'weights',
      rawWeights,
      {
        maxEntries: DISPATCH_POLICY_MAX_POOLS,
        entryUnit: '条权重',
        validateKey: (keyCollector, keyPath, key, names) => poolKey(keyCollector, keyPath, key, names),
        validateEntry: (entryCollector, keyPath, entryValue) => positiveNumber(entryCollector, keyPath, entryValue),
      },
      poolNames
    );

  const rawBudgets = requiredField(collector, '', input, 'budgets');
  const budgets = isMissing(rawBudgets)
    ? null
    : validateMap(
      collector,
      'budgets',
      rawBudgets,
      {
        maxEntries: DISPATCH_POLICY_MAX_POOLS,
        entryUnit: '条预算',
        validateKey: (keyCollector, keyPath, key, names) => poolKey(keyCollector, keyPath, key, names),
        validateEntry: (entryCollector, keyPath, entryValue) =>
          validateBudgetEntry(entryCollector, keyPath, entryValue),
      },
      poolNames
    );

  const rawUnmatchedTimeoutMs = requiredField(collector, '', input, 'unmatchedTimeoutMs');
  const unmatchedTimeoutMs = isMissing(rawUnmatchedTimeoutMs)
    ? null
    : positiveNumber(collector, 'unmatchedTimeoutMs', rawUnmatchedTimeoutMs);

  const rawRespectPoolHint = requiredField(collector, '', input, 'respectPoolHint');
  const respectPoolHint = isMissing(rawRespectPoolHint)
    ? null
    : validateBoolean(collector, 'respectPoolHint', rawRespectPoolHint);

  const rawTierFloor = requiredField(collector, '', input, 'tierFloor');
  const tierFloor = isMissing(rawTierFloor)
    ? null
    : validateTierFloor(collector, rawTierFloor);

  // fanout 是可选段（SAC W1）：没写不出键（旧档照旧合法），写了就整段验。
  const rawFanout = policyHasOwn(input, 'fanout') && input.fanout !== undefined
    ? input.fanout
    : undefined;
  const fanout = rawFanout === undefined ? undefined : validateFanout(collector, rawFanout, poolNames);
  // 验过即收窄：null 只会来自 validateFanout 的失败（问题已进 collector）——早退，别把 null 带进冻结快照。
  if (fanout === null) return null;

  // missionWip 是可选段（task_1797184030939_47）：没写不出键（旧档照旧合法），写了就整段验。
  const rawMissionWip = policyHasOwn(input, 'missionWip') && input.missionWip !== undefined
    ? input.missionWip
    : undefined;
  const missionWip = rawMissionWip === undefined
    ? undefined
    : validateMissionWip(collector, rawMissionWip);
  if (missionWip === null) return null;

  // pullReserveSlots 是可选段（R4「派单式 C−N」口径）：没写不出键（旧档照旧合法），
  //   写了就整段验（非负整数；0 = 关闭保留）。没写不出键 —— 缺省值在读口（pull-reserve.ts），
  //   不在这里补（缺字段不补缺省的纪律）。
  const rawPullReserveSlots = policyHasOwn(input, 'pullReserveSlots') && input.pullReserveSlots !== undefined
    ? input.pullReserveSlots
    : undefined;
  const pullReserveSlots = rawPullReserveSlots === undefined
    ? undefined
    : nonNegativeInteger(collector, 'pullReserveSlots', rawPullReserveSlots);
  if (pullReserveSlots === null) return null;

  if (
    !versionOk
    || pools === null
    || priority === null
    || reserve === null
    || claimGraceMs === null
    || balance === null
    || weights === null
    || budgets === null
    || unmatchedTimeoutMs === null
    || respectPoolHint === null
    || tierFloor === null
  ) {
    return null;
  }
  return freezePolicyValue({
    version: DISPATCH_POLICY_VERSION,
    pools,
    priority,
    reserve,
    claimGraceMs,
    balance,
    weights,
    budgets,
    unmatchedTimeoutMs,
    respectPoolHint,
    tierFloor,
    ...(fanout === undefined ? {} : { fanout }),
    ...(missionWip === undefined ? {} : { missionWip }),
    ...(pullReserveSlots === undefined ? {} : { pullReserveSlots }),
  });
}

/**
 * 校验一份调度策略。
 * 合法 ⇒ `{ ok: true, policy }`，policy 是规范化后的冻结快照：只含已知字段、固定结构的键按声明顺序、
 *   表（pools / byKind / reserve / weights / budgets）的键按码点序 —— 同一份策略不管调用方怎么写，
 *   落盘字节都一样。
 * 不合法 ⇒ `{ ok: false, errors }`：逐字段列出问题（至多 DISPATCH_POLICY_MAX_ISSUES 条），不抛错。
 */
export function validatePolicy(input: unknown): DispatchPolicyValidation {
  const collector: Collector = { issues: [], dropped: 0 };
  const policy = validateRoot(input, collector);
  if (policy === null || collector.issues.length > 0 || collector.dropped > 0) {
    return { ok: false, errors: finishIssues(collector) };
  }
  return { ok: true, policy };
}

/** 把问题清单拼成一句话（用「；」隔开）；每条本来就把字段路径写在最前面。 */
export function formatPolicyIssues(errors: readonly DispatchPolicyIssue[]): string {
  return errors.map((error) => error.message).join('；');
}

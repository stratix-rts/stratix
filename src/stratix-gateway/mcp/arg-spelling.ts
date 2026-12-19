/**
 * 文件职责：MCP 入参的**拼写归一层** —— camel / snake 双拼写都收，snake 归一成 camel 后再进实现。
 * 输入：广播用的驼峰 schema（`ToolSpec.inputSchema`，dialect 层产出）+ 调用方裸参数对象。
 * 输出：归一后的参数对象 + 归一留痕（别名改写清单）+ 双拼写冲突清单（取驼峰）。
 * 禁止事项：
 *   1. 改广播 schema —— 对外仍然只广播驼峰（契约类型口径不变）；本层只在**解析**时收下划线拼写；
 *   2. 改工具语义 —— 本层只搬键名：取值、必填性、类型、错误码一律不动；
 *   3. 猜键 —— 只认「某个已声明驼峰键的下划线写法」这一个别名口径；表外的键原样透传，
 *      由 schema 门照旧拒成未知字段（不猜、不兜底、不静默丢）；
 *   4. 无界递归 —— 深度固定上界（MAX_SPELLING_DEPTH），与 validation.ts 的深度上界同一量级；
 *   5. 原地改写调用方的对象 —— 归一产出**新对象**，调用方手里的原参数原样不动。
 *
 * why 需要这一层（事故：2026-12-18 部署 859ae7b2 之后派单链阻断）：
 *   对外广播的 schema 由契约包的 TS 类型驱动、键名是驼峰（`missionId` / `timeoutMs`），
 *   而 `scripts/stratix-dispatch.py` 实发的是下划线拼写（`mission_id` / `timeout_ms`）——
 *   `additionalProperties:false` 的运行期 schema 门照旧拒收下划线拼写 ⇒ 派单请求被
 *   `invalid_arguments` 拒在受理之前（"参数 mission_id 不是已知字段"）。
 *   两种口径都不是错：驼峰是对外契约（tools/list 广播的那份），下划线是脚本层的既成事实。
 *   **边界上收两种拼写**是唯一不改动任一侧既有代码的收法：广播仍是驼峰（契约类型口径不变），
 *   脚本层一个字不动（不把 snake 改回 camel），两边在协议边界相遇处归一。
 *
 * why 归一放在**协议边界**而不是逐个工具打补丁：
 *   - 一处覆盖所有契约驱动工具（73+ 件），不必 73 份各写一遍「snake → camel」；
 *   - 逐工具打补丁会漏（漏的那一件照样被 schema 门拒），而漏一次的代价是一次派单失败；
 *   - 归一后进实现时键已经回到工具实现读的那一套（dialect 层的 toInternal），业务代码一个字不动。
 *
 * why 「两拼写同时出现取驼峰」并回执提示：
 *   两种拼写都合法时，同时给两个就是**调用方自己的歧义** —— 必须有一份确定口径（取驼峰，
 *   与广播 schema 一致），且必须让调用方看得见（回执带 argument_spelling 键）——
 *   静默取一个 = 调用方以为自己改的那份生效了。
 *
 * @since task_1797576437869_4（2026-12-18 · MCP 工具参数键拼写归一）。
 */

import type { JsonSchemaObject, JsonSchemaProperty, ToolCallResult } from './types';

/**
 * 归一递归的深度上界（硬约束）。
 * why 是 8：与 validation.ts 的 MAX_VALIDATION_DEPTH 同量级 —— 归一层比校验层浅一层就够
 *   （校验层才需要走满三层嵌套），这里留同一个数只是为了让两层的行为边界一致、好排查。
 */
export const MAX_SPELLING_DEPTH = 8;

/** 一处被归一的键（下划线拼写 → 驼峰拼写）。 */
export interface SpellingAlias {
  /** 改写前的键（下划线拼写，如 `mission_id`）。 */
  readonly from: string;
  /** 改写后的键（驼峰拼写，如 `missionId`）。 */
  readonly to: string;
  /** 参数路径（顶层 `mission_id`；嵌套 `workspace.base_ref`）。 */
  readonly path: string;
}

/** 一处两拼写同时出现（取驼峰那一份）。 */
export interface SpellingConflict {
  /** 驼峰拼写的键（被采用的那一份）。 */
  readonly camel: string;
  /** 下划线拼写的键（同一语义的另一份写法，本次未采用）。 */
  readonly snake: string;
  /** 参数路径（顶层 `missionId`；嵌套 `workspace.baseRef`）。 */
  readonly path: string;
  /** 采用哪一份（恒为驼峰 —— 与广播 schema 同一口径）。 */
  readonly chosen: 'camel';
}

/** 一次归一的产物。 */
export interface NormalizedArguments {
  /** 归一后的参数对象（键全是驼峰拼写；与入参同引用当无改写发生 —— 见 normalizeArgumentSpelling）。 */
  readonly args: Readonly<Record<string, unknown>>;
  /** 被改写的别名（snake → camel）。 */
  readonly aliases: readonly SpellingAlias[];
  /** 两拼写同时出现的地方（取驼峰）。 */
  readonly conflicts: readonly SpellingConflict[];
}

/** 纯对象判据（对象且非 null 且非数组）。 */
function isPlainObject(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * 驼峰键 → 下划线键（`missionId` → `mission_id`；无大写字母的键原样返回）。
 *
 * why 只在「驼峰 → 下划线」这一个方向上转：别名是从**已声明的驼峰键**推出来的
 *   （`snake(declaredKey)`），而不是从调用方传来的任意键猜出来的 ——
 *   猜意味着 `mission_ids` / `missionid` 这类拼写也会被认，那是"猜键"，本层禁止。
 * why 正则只在下划线前放「小写字母或数字」：连续大写（`instanceID`）按 `instance_id` 归一
 *   （别名表是从 schema 推的，推错方向也不会误认 —— 调用方写 `instance_id` 才会命中）。
 */
export function toSnakeCaseKey(key: string): string {
  return key.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase();
}

/**
 * 一层对象上的别名表：下划线拼写 → 驼峰拼写。
 *
 * why 别名只在「下划线写法**不是**本层已声明的键」时才成立：
 *   若 schema 同时声明了 `missionId` 与 `mission_id`（历史双别名留下的撞名），
 *   `mission_id` 是**它自己**（声明过的合法键），不是 `missionId` 的别名 ——
 *   把它当别名会改写调用方明确给出的另一个键。
 * why 现在一个撞名都没有：方言层撞名兜底会把两支合成一支（dialect.ts 的 camelizeNode），
 *   守卫用例（arg-spelling.test.ts）逐工具钉住这条不变量。
 */
function aliasTable(properties: Readonly<Record<string, JsonSchemaProperty>>): Map<string, string> {
  const table = new Map<string, string>();
  const declared = new Set(Object.keys(properties));
  for (const key of declared) {
    const snake = toSnakeCaseKey(key);
    if (snake === key) continue;
    if (declared.has(snake)) continue;
    table.set(snake, key);
  }
  return table;
}

/** 路径拼接（顶层不带前缀，嵌套带点号）。 */
function joinPath(path: string, key: string): string {
  return path.length === 0 ? key : `${path}.${key}`;
}

/**
 * 归一一个节点的值（对象 / 数组 / 标量）。
 *
 * @param schema 该节点的 schema（广播用的驼峰那份）。
 * @param value 该节点的值。
 * @param path 该节点的参数路径（顶层传 ''）。
 * @param depth 当前深度（超过上界即停止归一）。
 * @param aliases 归一留痕（累加）。
 * @param conflicts 双拼写冲突（累加）。
 */
function normalizeValue(
  schema: JsonSchemaProperty | undefined,
  value: unknown,
  path: string,
  depth: number,
  aliases: SpellingAlias[],
  conflicts: SpellingConflict[],
): unknown {
  if (depth > MAX_SPELLING_DEPTH) return value;

  // 数组：逐项归一（元素是对象时按 items 的 schema 归一）。
  if (Array.isArray(value)) {
    const items = schema?.items;
    if (items === undefined) return value;
    let changed = false;
    const next = value.map((item, index) => {
      const normalized = normalizeValue(items, item, `${path}[${index}]`, depth + 1, aliases, conflicts);
      if (normalized !== item) changed = true;
      return normalized;
    });
    return changed ? next : value;
  }

  if (!isPlainObject(value)) return value;

  const properties = schema?.properties;
  // schema 这一层没声明 properties ⇒ 没有键名口径可依（additionalProperties 也没关）
  //   ⇒ 原样透传，让下层按自己的规则处理。
  if (properties === undefined) return value;

  const table = aliasTable(properties);
  const out: Record<string, unknown> = {};
  const emitted = new Set<string>();
  let changed = false;

  for (const [key, item] of Object.entries(value)) {
    if (emitted.has(key)) continue;
    const camel = table.get(key);
    if (camel === undefined) {
      // 不是别名：原样保留（未知键由 schema 门拒成未知字段）。
      const normalized = normalizeValue(properties[key], item, joinPath(path, key), depth + 1, aliases, conflicts);
      if (normalized !== item) changed = true;
      out[key] = normalized;
      continue;
    }
    // 键是某个已声明驼峰键的下划线写法。
    const camelValue = value[camel];
    if (camelValue !== undefined) {
      // 两拼写同时出现：取驼峰（与广播 schema 同一口径），下划线那一份不采用。
      conflicts.push({ camel, snake: key, path: joinPath(path, camel), chosen: 'camel' });
      emitted.add(key);
      changed = true;
      continue;
    }
    aliases.push({ from: key, to: camel, path: joinPath(path, key) });
    emitted.add(key);
    emitted.add(camel);
    const normalized = normalizeValue(properties[camel], item, joinPath(path, camel), depth + 1, aliases, conflicts);
    out[camel] = normalized;
    changed = true;
  }

  return changed ? out : value;
}

/**
 * 归一一次调用的入参（camel / snake 双拼写都收，snake → camel 后再进实现）。
 *
 * why 返回原引用当没有任何改写发生：绝大多数调用用的就是驼峰（广播 schema 的口径），
 *   这条路径不该产生任何新对象（每次调用都拷贝一遍参数是白交的学费）。
 *
 * @param schema 广播用的驼峰 schema（`ToolSpec.inputSchema`）。
 * @param args 调用方裸参数对象。
 */
export function normalizeArgumentSpelling(
  schema: JsonSchemaObject | JsonSchemaProperty,
  args: unknown,
): NormalizedArguments {
  const aliases: SpellingAlias[] = [];
  const conflicts: SpellingConflict[] = [];
  // 非对象入参原样透传（不改成 {}）：schema 门要照旧按原值报「必须是对象」——
  //   归一层不替校验层改写事实（"参数 arguments 必须是对象"比"参数 arguments 缺失"准）。
  if (!isPlainObject(args)) {
    return { args: args as Readonly<Record<string, unknown>>, aliases, conflicts };
  }
  const normalized = normalizeValue(schema, args, '', 0, aliases, conflicts);
  return {
    args: (isPlainObject(normalized) ? normalized : args) as Readonly<Record<string, unknown>>,
    aliases,
    conflicts,
  };
}

/**
 * 回执里的拼写提示（`argument_spelling` 键的值）。
 *
 * why 只在**双拼写同时出现**时才进回执：单写的下划线拼写现在是合法口径（归一是正常业务，
 *   不是异常）—— 每次都往回执里塞一条提示等于给正常调用制造噪音；
 *   而两拼写同时出现是调用方自己的歧义，必须留痕（静默取一个 = 调用方以为自己改的那份生效了）。
 */
export interface SpellingNotice {
  /** 提示状态（恒为 resolved —— 已按驼峰口径裁决）。 */
  readonly status: 'resolved';
  /** 逐条点名的冲突（驼峰键 / 下划线键 / 参数路径）。 */
  readonly conflicts: readonly SpellingConflict[];
}

/**
 * 把拼写提示挂进回执（两拼写同时出现时）。
 *
 * why 挂进 `data` 而不是信封顶层：回执的载荷是各工具自己的形状（工具们已经往里加过
 *   `gitignore_conflict` / `contract_mismatch_exemption` 这类留痕键），挂载荷里与既有口径一致；
 *   信封的 `ok` / `error` 四元组一个字不动（compact 投影也不丢这个键 —— 它不在丢键名单里）。
 * why 文本块与结构化信封一起改：两者是**同一份事实**的两种呈现（envelope.ts 的 toToolResult），
 *   只改一半 = 读文本块的 client 与读 structuredContent 的 client 看到不同的事实。
 */
export function attachSpellingNotice(
  result: ToolCallResult,
  conflicts: readonly SpellingConflict[],
): ToolCallResult {
  if (conflicts.length === 0) return result;
  const notice: SpellingNotice = { status: 'resolved', conflicts };
  const structured = result.structuredContent;
  if (!isPlainObject(structured) || structured.ok !== true || !isPlainObject(structured.data)) {
    return result;
  }
  const nextData = { ...structured.data, argument_spelling: notice };
  const nextStructured = { ...structured, data: nextData };
  const nextContent = result.content.map((block) => {
    if (block.type !== 'text') return block;
    try {
      const parsed: unknown = JSON.parse(block.text);
      if (!isPlainObject(parsed) || parsed.ok !== true || !isPlainObject(parsed.data)) return block;
      return { ...block, text: JSON.stringify({ ...parsed, data: { ...parsed.data, argument_spelling: notice } }) };
    } catch {
      return block;
    }
  });
  return { ...result, content: nextContent, structuredContent: nextStructured };
}

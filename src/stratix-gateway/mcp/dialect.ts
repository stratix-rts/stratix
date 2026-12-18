/**
 * 文件职责：MCP **参数方言层** —— 对外统一 camelCase，对内保持工具实现既有读法。
 * 输入：ToolSpec（带 inputSchema 的工具契约）。
 * 输出：驼峰化后的 schema（tools/list 广播的那一份）+ 一张 camelCase → 内部键的转译表。
 * 禁止事项：
 *   1. 在**广播面**做拼写变体 —— 广播出去的 schema 只有驼峰一种拼写（下划线拼写一个都不许剩）；
 *      但**解析面**要收下划线拼写：那是拼写归一层（mcp/arg-spelling.ts）的事，
 *      它在 schema 门之前把下划线键归一成驼峰（门执行的是广播出去的那份驼峰 schema）；
 *      本文件只负责「广播驼峰 + 门后把驼峰转回实现内部的键」，不碰归一；
 *   2. 改工具的业务语义 —— 本层只搬键名，不改必填性、不改取值、不改错误码；
 *   3. 在这里读世界态 / 碰 IO —— 纯函数：同样的 schema + 同样的入参必得同样的转译结果；
 *   4. 原地改写 ToolSpec —— 注册项是契约：转译产出**新对象**，调用方手里的原 spec 原样不动
 *      （与 registry.ts 的禁止事项 4 同一口径）。
 *
 * why 方言落在**协议边界**而不是逐个工具改实现：
 *   - 对外契约只有一处（tools/list 广播的 schema + 运行期 schema 门）——「键名」这件事
 *     只在一个地方可审计；逐个工具改 21k 行工具代码会把同一件事散成 73 份；
 *   - 工具实现内部读什么键是**实现细节**：core 侧的数据面本来就是 camelCase
 *     （CharacterTask.missionId / idempotencyKey），MCP 层的下划线拼写只是对外曾经的口径；
 *   - 硬切换靠 schema 门兑现：驼峰 schema + additionalProperties:false ⇒ 表外的键进不来。
 *
 * @since mcp-interface-layering-r1（2026-12-15）。
 * @since task_1797576437869_4（2026-12-18）：**解析面**开始收下划线拼写 ——
 *   拼写归一层（mcp/arg-spelling.ts）在 schema 门之前把下划线键归一成驼峰，
 *   本文件的「广播驼峰 + 门后转回内部键」分工不变（广播面仍只有驼峰一种拼写）。
 */

import { McpToolError } from './envelope';
import type { JsonSchemaObject, JsonSchemaProperty, ToolCallResult, ToolSpec } from './types';

/** 全量投影开关的入参键（对内 camelCase，对外也 camelCase —— 它本来就不是下划线键）。 */
export const DEBUG_ARG_KEY = 'debug';

/** 驼峰化一段下划线键名（mission_id → missionId；已是驼峰的键原样返回）。 */
export function toCamelCaseKey(key: string): string {
  return key.replace(/_([a-z0-9])/g, (_match, char: string) => char.toUpperCase());
}

/** 这个键是不是「下划线口径」的键（^[a-z][a-z0-9]*(_[a-z0-9]+)+$）。 */
export function isSnakeCaseKey(key: string): boolean {
  return /^[a-z][a-z0-9]*(?:_[a-z0-9]+)+$/.test(key);
}

/** 描述文本里的下划线词元（整词匹配：前面不接字母数字下划线，后面同理）。 */
const SNAKE_TOKEN = /(?<![A-Za-z0-9_])[a-z][a-z0-9]*(?:_[a-z0-9]+)+(?![A-Za-z0-9_])/g;

/**
 * 把描述文本里的下划线参数名改成驼峰（mission_id → missionId）。
 *
 * why 只改**词表里有的**键：工具名（stratix_task_status）、输出字段名（from_store / unit_count）
 *   与外部系统键不在入参词表里 —— 一律原样保留（把工具名改成驼峰会把 tools/list 里的名字改坏，
 *   那是协议级事故）。词表是「全部工具入参键的并集」，由注册表在装配时算出来传进来。
 */
export function rewriteDescriptionTokens(
  text: string,
  snakeKeys: ReadonlySet<string>,
): string {
  if (snakeKeys.size === 0) return text;
  return text.replace(SNAKE_TOKEN, (token) =>
    snakeKeys.has(token) ? toCamelCaseKey(token) : token,
  );
}

/** 一件工具的方言方案：广播用的 schema + 入参转译表。 */
export interface DialectPlan {
  /** 驼峰化后的 schema（tools/list 广播它、运行期 schema 门执行它 —— 同一个对象）。 */
  readonly schema: JsonSchemaObject;
  /** camelCase 入参键 → 工具实现内部键。 */
  readonly keyMap: ReadonlyMap<string, string>;
  /** camelCase 入参 → 工具实现内部键（内部键就是原来那套下划线口径）。 */
  readonly toInternal: (args: Readonly<Record<string, unknown>>) => Readonly<Record<string, unknown>>;
}

/** 递归驼峰化一个 schema 节点；同时收集 camel → 内部键的映射。 */
function camelizeNode(
  node: JsonSchemaProperty,
  map: Map<string, string>,
  snakeKeys: ReadonlySet<string>,
): JsonSchemaProperty {
  const properties = node.properties;
  const next: Record<string, JsonSchemaProperty> = {};
  for (const [key, value] of Object.entries(properties ?? {})) {
    const camel = isSnakeCaseKey(key) ? toCamelCaseKey(key) : key;
    // 撞名兜底：两个不同的原键驼峰化成同一个（历史双别名留下的）——保留原键不驼峰化，
    //   并把驼峰那一支登记进映射（这样驼峰拼写仍能进到实现内部）。
    if (Object.prototype.hasOwnProperty.call(next, camel)) {
      next[key] = camelizeNode(value, map, snakeKeys);
      continue;
    }
    if (camel !== key) map.set(camel, key);
    next[camel] = camelizeNode(value, map, snakeKeys);
  }
  // required 的键名跟着 properties 走：撞名保留的那一支，required 里也留原键。
  const required = node.required?.map((key) => {
    const camel = isSnakeCaseKey(key) ? toCamelCaseKey(key) : key;
    return Object.prototype.hasOwnProperty.call(next, camel) ? camel : key;
  });
  const description =
    node.description === undefined
      ? undefined
      : rewriteDescriptionTokens(node.description, snakeKeys);
  const camelized: JsonSchemaProperty = {
    ...node,
    ...(properties === undefined ? {} : { properties: next }),
    ...(required === undefined ? {} : { required }),
    ...(description === undefined ? {} : { description }),
    // 数组元素的**对象字段**也要驼峰化（children[].instance_id / tracks[].character_id …）——
    //   漏了这一层 = 广播出去的 schema 里还留着下划线拼写，agent 照着 schema 拼键就会撞 schema 门。
    ...(node.items === undefined ? {} : { items: camelizeNode(node.items, map, snakeKeys) }),
  };
  return camelized;
}

/** debug 开关的 schema 片段（全量投影；默认 compact）。 */
function debugProperty(): JsonSchemaProperty {
  return {
    type: 'boolean',
    description:
      '投影开关（可选）：true 时返回**全量**投影（含 null 字段、poll 回显与冗余派生字段）；'
      + '缺省 = compact 投影（默认去掉 null 字段、poll 回显与冗余派生字段）。',
  };
}

/**
 * 入参转译：把驼峰键换回实现内部的键（逐层递归；数组逐项）。
 *
 * why 只认转译表里的键：表外的键原样透传（实现自己读的那些键一个字不动）。
 */
function translate(
  args: Readonly<Record<string, unknown>>,
  map: ReadonlyMap<string, string>,
): Readonly<Record<string, unknown>> {
  if (map.size === 0) return args;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(args)) {
    const internalKey = map.get(key) ?? key;
    out[internalKey] = translateValue(value, map);
  }
  return out;
}

function translateValue(value: unknown, map: ReadonlyMap<string, string>): unknown {
  if (Array.isArray(value)) return value.map((item) => translateValue(item, map));
  if (typeof value === 'object' && value !== null) {
    return translate(value as Readonly<Record<string, unknown>>, map);
  }
  return value;
}

/**
 * 给一件工具算方言方案。
 *
 * @param spec 原始工具契约（schema 是内部口径 —— 下划线键）。
 * @param snakeKeys 全工具入参键并集（描述文本改写用；缺省 = 只用本工具自己的键）。
 */
export function planDialect(
  spec: ToolSpec,
  snakeKeys?: ReadonlySet<string>,
): DialectPlan {
  const map = new Map<string, string>();
  const ownKeys = new Set<string>();
  const globalKeys = snakeKeys && snakeKeys.size > 0 ? snakeKeys : ownKeys;
  const camelized = camelizeNode(spec.inputSchema as JsonSchemaProperty, map, globalKeys);
  for (const key of map.values()) ownKeys.add(key);
  const properties = { ...(camelized.properties ?? {}) };
  // debug 开关对**每件工具**都可用（取全量投影）：写进广播 schema，调用方看得见。
  properties[DEBUG_ARG_KEY] = debugProperty();
  const schema: JsonSchemaObject = {
    ...(camelized as unknown as JsonSchemaObject),
    ...(camelized.properties === undefined ? {} : { properties }),
  };
  return {
    schema,
    keyMap: map,
    toInternal: (args) => translate(args, map),
  };
}

/**
 * 给 ToolSpec 包上方言层（schema 驼峰化 + handler 内部转译 + 错误文案改写 + 下一跳参数改写）。
 *
 * why handler 的转译在**门之后**：schema 门执行的是**广播出去的那份驼峰 schema** ——
 *   调用方必须按驼峰拼写来；转译只发生在门放行之后，进业务实现时键已经回到内部口径。
 *
 * why 错误文案也要改写：工具实现读的是内部键，报错时说的也是内部键（"参数 task_id 缺失"）——
 *   调用方传的是驼峰键，听到的却是下划线键，它会以为传错了名字。改写只动**词元**，
 *   句式与错误码一字不动（机器读的那部分不许变）。
 *
 * why 回执里的「下一跳参数」也要改写：`poll` / `next` 段里的 `args` 是**下一次调用的入参**
 *   （照抄它就得能调通）—— 里面留内部键 = agent 照抄下划线拼写 = 被 schema 门拒。
 */
export function withDialect(spec: ToolSpec, snakeKeys?: ReadonlySet<string>): ToolSpec {
  const plan = planDialect(spec, snakeKeys);
  const inner = spec.handler;
  // 全局反查表（内部键 → 对外驼峰）：错误文案与「下一跳参数」里出现的键可能属于**别的**工具
  //   （poll 段的 args 是下一次调用的入参，那次调用的是另一个工具）—— 所以这里用全局词表，
  //   而不是本工具自己的键表。
  const inverse = new Map<string, string>();
  for (const key of snakeKeys ?? new Set<string>()) {
    const camel = toCamelCaseKey(key);
    if (camel !== key) inverse.set(key, camel);
  }
  const rewriteError = (error: unknown): unknown => {
    if (!(error instanceof McpToolError)) return error;
    return new McpToolError(error.code, rewriteInternalTokens(error.message, inverse), {
      retryable: error.retryable,
      hint: rewriteInternalTokens(error.hint, inverse),
      ...(error.details === undefined ? {} : { details: error.details }),
    });
  };
  return {
    ...spec,
    description: rewriteDescriptionTokens(spec.description, snakeKeys ?? new Set()),
    inputSchema: plan.schema,
    handler: async (args, host) => {
      let result: ToolCallResult;
      try {
        result = await inner(plan.toInternal(args), host);
      } catch (error) {
        throw rewriteError(error);
      }
      return rewriteCallArgs(result, inverse);
    },
  };
}

/**
 * 把回执里「下一跳调用」的参数改成对外方言（camelCase）。
 *
 * 认的是形状：`{ tool: 字符串, args: 对象 }` —— poll / next 两段都是这个形状。
 * args 里没在映射表里的键原样保留（那些键不是本工具的入参 —— 下一跳是**别的**工具的入参，
 * 那个工具的键名以它自己的广播 schema 为准）。
 */
export function rewriteCallArgs(
  result: ToolCallResult,
  inverse: ReadonlyMap<string, string>,
): ToolCallResult {
  if (inverse.size === 0) return result;
  const rewriteValue = (value: unknown, depth = 0): unknown => {
    if (depth > 12) return value;
    if (Array.isArray(value)) return value.map((item) => rewriteValue(item, depth + 1));
    if (typeof value !== 'object' || value === null) return value;
    const record = value as Readonly<Record<string, unknown>>;
    const isCallShape =
      typeof record.tool === 'string' && typeof record.args === 'object' && record.args !== null;
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(record)) {
      if (isCallShape && key === 'args') {
        out[key] = rewriteArgsObject(item as Readonly<Record<string, unknown>>, inverse);
        continue;
      }
      out[key] = rewriteValue(item, depth + 1);
    }
    return out;
  };
  const structured = result.structuredContent;
  const nextStructured =
    typeof structured === 'object' && structured !== null
      ? (rewriteValue(structured) as ToolCallResult['structuredContent'])
      : structured;
  return {
    ...result,
    content: result.content.map((block) => {
      if (block.type !== 'text') return block;
      try {
        const parsed: unknown = JSON.parse(block.text);
        if (typeof parsed !== 'object' || parsed === null) return block;
        return { ...block, text: JSON.stringify(rewriteValue(parsed)) };
      } catch {
        return block;
      }
    }),
    ...(nextStructured === undefined ? {} : { structuredContent: nextStructured }),
  };
}

/** 一份调用参数对象的键改名（内部键 → 对外驼峰）。 */
function rewriteArgsObject(
  args: Readonly<Record<string, unknown>>,
  inverse: ReadonlyMap<string, string>,
): Readonly<Record<string, unknown>> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(args)) {
    out[inverse.get(key) ?? key] = value;
  }
  return out;
}

/** 把错误文案里的内部键名换成驼峰（只换整词；工具名与输出字段名不在表内，不动）。 */
function rewriteInternalTokens(text: string, inverse: ReadonlyMap<string, string>): string {
  if (inverse.size === 0) return text;
  return text.replace(SNAKE_TOKEN, (token) => inverse.get(token) ?? token);
}

/**
 * 工具面里全部入参键（下划线口径）的并集 —— 描述文本改写与全局方言审计用。
 *
 * why 单独提供：装配期（注册表）一次算出来给每件工具用，描述里提到**别的**工具的参数名
 *   （例如「用 stratix_registry 查…」旁边的参数名）也能统一成驼峰。
 */
export function collectSnakeArgKeys(specs: readonly ToolSpec[]): ReadonlySet<string> {
  const keys = new Set<string>();
  const visit = (node: JsonSchemaProperty | undefined): void => {
    if (!node) return;
    for (const key of Object.keys(node.properties ?? {})) {
      if (isSnakeCaseKey(key)) keys.add(key);
    }
    for (const child of Object.values(node.properties ?? {})) visit(child);
    visit(node.items);
  };
  for (const spec of specs) visit(spec.inputSchema as JsonSchemaProperty);
  return keys;
}

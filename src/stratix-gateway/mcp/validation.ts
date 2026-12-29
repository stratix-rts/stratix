/**
 * 文件职责：MCP 工具入参的**运行期 schema 校验门** —— 按 ToolSpec.inputSchema 做有界 JSON Schema
 *   子集校验（task_201_06）。此前 schema 只在 tools/list 广播给客户端，运行期 server 把 arguments
 *   直接交给 handler：`additionalProperties: false` 是否被遵守取决于客户端自觉，未知字段被各
 *   optional* 读取器静默跳过（task_201_05 事故：missionId 手滑被静默忽略，任务照派、mission 关联
 *   键从未落库）。本文件把"schema 是合同"落到运行期：注册表在**注册时**用 withSchemaValidationGate
 *   包装 handler，HTTP / stdio / Atlas Copilot 与一切经注册表的调用共享同一道门。
 * 输入：ToolSpec（读 inputSchema）+ 调用方裸参数对象。
 * 输出：首个违约（SchemaViolation）或 null；withSchemaValidationGate 把违约转成 McpToolError('invalid_arguments')。
 * 禁止事项：
 *   1. 引入 npm 依赖 / 读环境变量 / 任何 IO —— 校验是纯函数：同样的 schema + 同样的参数必得同样的结论；
 *   2. 修改 arguments / 注入 default —— default 只是元数据；校验器"帮调用方补参"等于替它撒谎；
 *   3. 无界递归 —— 深度固定上界（MAX_VALIDATION_DEPTH），只报告**首个**错误（罗列全部错误的收益
 *      撑不起实现与测试成本，且报错指到第一个错就够调用方改一轮）；
 *   4. 在这里做业务判断 —— 本文件只执行 schema（形状 / 词表 / 边界）；角色在不在档、任务能不能取消
 *      等业务合法性归各 handler（与 args.ts 的分工同一口径）；
 *   5. 放宽 schema —— schema 声明 additionalProperties: false 就必须拒未知字段，绝不静默透传。
 *
 * 拼写归一层（task_1797576437869_4）：本文件这道门执行的是**广播出去的驼峰 schema**，
 *   但调用方可能用下划线拼写发同样的键（scripts/stratix-dispatch.py 实发的那一套：
 *   `mission_id` / `timeout_ms` / `workspace.base_ref`）。归一层（mcp/arg-spelling.ts）
 *   在**门之前**把下划线拼写归一成驼峰（两拼写同时出现取驼峰并回执点名）——
 *   门看到的永远是驼峰键，未知字段照旧拒收（归一不是放宽 schema：表外的键原样透传）。
 */

import { attachSpellingNotice, normalizeArgumentSpelling } from './arg-spelling';
import { countCodePoints } from './args';
import { McpToolError } from './envelope';
import type { JsonSchemaProperty, ToolSpec } from './types';

/**
 * 递归深度上界（有界校验的硬约束）。
 * why 是 8：现役工具面最深三级（task_assign 的 workspace、mission_decompose 的 children[i].brief、
 * world_snapshot 的 filters）—— 8 留了 2 倍余量；真正的守门意义是"schema 写疯时校验器自己不递归到爆栈"。
 */
export const MAX_VALIDATION_DEPTH = 8;

/** 一个违约：出错的参数路径 + 面向人的话 + 面向模型的下一步（hint 缺省时走错误码总表的默认文案）。 */
export interface SchemaViolation {
  /** 参数路径（顶层就是字段名；嵌套带路径，如 children[0].brief.requirements）。 */
  readonly path: string;
  /** 面向人的一句话：什么错了。 */
  readonly message: string;
  /** 面向模型的下一步（可选 —— 类型/边界类违约不需要，未知字段/缺失类要说清该传什么）。 */
  readonly hint?: string;
}

/** 本校验器支持的 JSON Schema 类型词表（types.ts 的 JsonSchemaProperty.type 的实际取值）。 */
type SchemaType = 'string' | 'integer' | 'number' | 'boolean' | 'array' | 'object' | 'null';

/** 类型词表的白话说法（错误文案与 args.ts 的既有口径逐字同款）。 */
const TYPE_LABELS: Readonly<Record<SchemaType, string>> = {
  string: '字符串',
  integer: '整数',
  number: '数字',
  boolean: '布尔值',
  array: '数组',
  object: '对象',
  null: 'null',
};

/** 纯对象判据：对象且非 null 且非数组（JSON 的 object）。 */
function isPlainObject(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 单一类型的判定。integer 按 JSON Schema 口径 = 整数值的 number。 */
function matchesType(value: unknown, type: SchemaType): boolean {
  switch (type) {
    case 'string':
      return typeof value === 'string';
    case 'integer':
      return typeof value === 'number' && Number.isInteger(value);
    case 'number':
      return typeof value === 'number' && Number.isFinite(value);
    case 'boolean':
      return typeof value === 'boolean';
    case 'null':
      return value === null;
    case 'array':
      return Array.isArray(value);
    case 'object':
      return isPlainObject(value);
  }
}

/**
 * 字段缺失判据：键不存在，**或值是 undefined**。
 * why 把 undefined 当缺失：JSON 里表达不了 undefined（JSON.parse 产物不可能有 undefined 值），
 *   args.ts 的读取器也把 undefined 与缺失同判 —— 校验器用同一口径，`{...args, prompt: undefined}`
 *   这类测试直构的"显式没给"不会误报成类型错。
 */
function isAbsent(value: unknown): boolean {
  return value === undefined;
}

/** 类型词表的错误文案：单类型 = "字符串"，联合 = "字符串或null"。 */
function describeTypes(types: readonly SchemaType[]): string {
  return types.map((type) => TYPE_LABELS[type]).join('或');
}

/** 把 schema.type 的 string | readonly string[] 归一成数组（空 = schema 没声明类型）。 */
function schemaTypes(schema: JsonSchemaProperty): readonly SchemaType[] {
  const raw = schema.type;
  if (raw === undefined) return [];
  return Array.isArray(raw) ? (raw as readonly SchemaType[]) : [raw as SchemaType];
}

/**
 * 按一个 schema 节点校验一个值，返回**首个**违约或 null。
 * why 只报首个：校验是门不是 lint 报告 —— 指到第一个错，调用方改一轮再进来，错误信息始终新鲜。
 * why 同层顺序是 未知字段 → required → 类型/边界：未知字段优先于一切业务检查（SPEC 铁律）——
 *   一份同时缺 required 又带未知字段的调用，要说的是"这个键不认识"，而不是"你缺了什么"。
 */
export function validateAgainstSchema(
  value: unknown,
  schema: JsonSchemaProperty,
  path: string,
  depth: number
): SchemaViolation | null {
  if (depth > MAX_VALIDATION_DEPTH) {
    return {
      path,
      message: `参数 ${path} 嵌套超过有界校验深度（${MAX_VALIDATION_DEPTH} 层）`,
      hint: '本工具的入参结构没这么深：对照 tools/list 广播的 inputSchema 检查是否传错了层级',
    };
  }

  // ── 类型判定（声明了 type 才判；联合类型任一满足即可）──
  const types = schemaTypes(schema);
  if (types.length > 0 && !isAbsent(value) && !types.some((type) => matchesType(value, type))) {
    return { path, message: `参数 ${path} 必须是${describeTypes(types)}` };
  }

  // ── enum 词表（值在表外即拒；enum 的白话文案与 args.ts 同款）──
  // why null 也按 enum 判：广播出去的 schema 是按 JSON Schema 语义读的 —— enum 无条件约束取值，客户端侧的
  //   校验器（ajv / zod / 各家 MCP client）不会对 null 网开一面。服务端要是比客户端宽，就成了「服务端收、
  //   客户端拒」两套口径（wave-a 评审收修 A0-5）。允许 null 的可枚举字段把 null 写进 enum；没写就是不收。
  if (schema.enum !== undefined && !isAbsent(value)) {
    if (!schema.enum.includes(value as string | null)) {
      return {
        path,
        message: `参数 ${path} 只能是：${schema.enum.map((item) => (item === null ? 'null' : item)).join(' / ')}`,
      };
    }
  }

  // ── 对象节点：未知字段 → required → 逐属性递归 ──
  if (matchesType(value, 'object')) {
    const record = value as Readonly<Record<string, unknown>>;
    const properties = schema.properties;

    // additionalProperties: false = 封闭对象：schema 没声明的键一律拒（**先于** required/类型检查）。
    // why 只在显式 false 时拒：缺省（未声明）按 JSON Schema 语义是"允许"—— 校验器不替 schema 加戏。
    if (schema.additionalProperties === false && properties !== undefined) {
      const unknownKey = Object.keys(record).find((key) => !(key in properties));
      if (unknownKey !== undefined) {
        const fieldPath = path === 'arguments' ? unknownKey : `${path}.${unknownKey}`;
        return {
          path: fieldPath,
          message: `参数 ${fieldPath} 不是已知字段`,
          hint: `本工具这一层只接受这些参数：${Object.keys(properties).join(' / ')}；键名按 tools/list 广播的 schema 写（驼峰口径；对应的下划线拼写会被归一接受，不在这一层的就是未知字段）`,
        };
      }
    }

    // required：键是否存在（undefined 视为缺失 —— 与 JSON 语义和 args.ts 同口径）。
    for (const name of schema.required ?? []) {
      if (isAbsent(record[name])) {
        const fieldPath = path === 'arguments' ? name : `${path}.${name}`;
        return {
          path: fieldPath,
          message: `参数 ${fieldPath} 缺失`,
          hint: `补齐必填参数 ${fieldPath} 后重试`,
        };
      }
    }

    // 声明过的属性逐个递归（没传的跳过 —— required 已在上面判过）。
    for (const [name, propertySchema] of Object.entries(properties ?? {})) {
      const propertyValue = record[name];
      if (isAbsent(propertyValue)) continue;
      const violation = validateAgainstSchema(
        propertyValue,
        propertySchema,
        path === 'arguments' ? name : `${path}.${name}`,
        depth + 1
      );
      if (violation) return violation;
    }
    return null;
  }

  // ── 数组节点：条数上下限 → 逐项递归 ──
  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) {
      return {
        path,
        message: `参数 ${path} 至少要 ${schema.minItems} 条（收到 ${value.length} 条）`,
        hint: `按 tools/list 广播的 schema 补齐 ${path} 的条数`,
      };
    }
    if (schema.maxItems !== undefined && value.length > schema.maxItems) {
      return {
        path,
        message: `参数 ${path} 超过 ${schema.maxItems} 条上限`,
        hint: `拆开重发，或收窄 ${path} 到 ${schema.maxItems} 条以内`,
      };
    }
    if (schema.items !== undefined) {
      for (let index = 0; index < value.length; index += 1) {
        const violation = validateAgainstSchema(
          value[index],
          schema.items,
          `${path}[${index}]`,
          depth + 1
        );
        if (violation) return violation;
      }
    }
    return null;
  }

  // ── 字符串节点：码点长度上下限 → pattern 形状 ──
  // why 码点而不是 UTF-16 code unit：schema 的 maxLength 描述写的都是"码点上限"（如 prompt
  //   "上限 20000 码点"），handler 侧（args.ts 的 countCodePoints）按码点判 —— 校验器必须与
  //   handler 同一把尺子，否则两套长度语义本身就是一处漂移。
  if (typeof value === 'string') {
    if (schema.minLength !== undefined || schema.maxLength !== undefined) {
      const length = countCodePoints(value);
      if (schema.minLength !== undefined && length < schema.minLength) {
        return {
          path,
          message:
            schema.minLength === 1
              ? `参数 ${path} 不能为空`
              : `参数 ${path} 长度不能少于 ${schema.minLength} 码点`,
        };
      }
      if (schema.maxLength !== undefined && length > schema.maxLength) {
        return { path, message: `参数 ${path} 超过 ${schema.maxLength} 码点上限` };
      }
    }
    // pattern 形状门（task_1798504449100_56 · S8）：schema 声明了 pattern 就执行 —— 广播出去的
    //   约束与运行期门是同一份（tools/list 的 inputSchema 与这道门用同一对象）。正则坏形
    //   （构造时抛错）按「不拦」处理：门不因声明错误扩大拒收面（与「缺省不加戏」同一口径）。
    if (schema.pattern !== undefined) {
      let shape: RegExp;
      try {
        shape = new RegExp(schema.pattern, 'u');
      } catch {
        return null;
      }
      if (!shape.test(value)) {
        return { path, message: `参数 ${path} 的取值不符合 schema 声明的形状（pattern）` };
      }
    }
    return null;
  }

  // ── 数值节点：闭区间上下界（与 args.ts 的 optionalInteger 同款文案）──
  if (typeof value === 'number') {
    if (schema.minimum !== undefined && value < schema.minimum) {
      return { path, message: `参数 ${path} 不能小于 ${schema.minimum}` };
    }
    if (schema.maximum !== undefined && value > schema.maximum) {
      return { path, message: `参数 ${path} 不能大于 ${schema.maximum}` };
    }
  }

  return null;
}

/**
 * 校验一件工具的入参；违约抛 McpToolError('invalid_arguments')（业务失败 → isError 信封，
 * 不进 JSON-RPC error 层 —— 与 handler 自己抛的 invalid_arguments 同一条出口）。
 */
export function assertToolInputMatchesSchema(spec: ToolSpec, args: unknown): void {
  const violation = validateAgainstSchema(args, spec.inputSchema, 'arguments', 0);
  if (violation) {
    // argumentContract（mission_1797294524849_7）：spec 带了全量参数契约就一次性列给调用方 ——
    //   缺 by 的下一发不用再补一次才知道 instruction 与 allowed_paths 互斥。
    //   首因 hint（缺什么/哪个键不认识）在前，契约在后：两层信息各自完整，不互相顶替。
    const contract = spec.argumentContract ? `；${spec.argumentContract}` : '';
    // argumentHints（mission_1797351184284_76）：违约落在哪个参数上，就只补那个参数的补充说明 ——
    //   units 传了对象数组 ⇒ 补"须为 unit_character_ 前缀的战场单位 id，可用 stratix_registry 查"；
    //   别的参数的错不捎上这句（各说各的，别把一个参数的规矩糊到另一个参数头上）。
    const paramHint = argumentHintFor(spec, violation.path);
    throw new McpToolError('invalid_arguments', violation.message, {
      hint: [
        violation.hint ?? `对照工具 inputSchema 修正 ${violation.path} 后重试`,
        paramHint,
        contract,
      ]
        .filter(Boolean)
        .join(''),
    });
  }
}

/**
 * 取出违约路径所属的**顶层参数名**（'units[0]' / 'arguments.units[0]' ⇒ 'units'；'arguments' ⇒ ''）。
 * why 要剥到顶层：spec 上的 argumentHints 以顶层参数名为键 —— 嵌套参数（brief.requirements）
 *   也归它那一层的顶层键管（brief 的规矩挂在 brief 上，不挂在 requirements 上）。
 * why 两种前缀都认：顶层属性的路径在 validateAgainstSchema 里被归一成了**不带 'arguments.' 的**
 *   形状（'units' / 'units[0]'），而嵌套层才带前缀。
 */
function topLevelArgumentName(path: string): string {
  if (path === 'arguments') return '';
  const rest = path.startsWith('arguments.') ? path.slice('arguments.'.length) : path;
  if (rest.length === 0) return '';
  const stop = rest.search(/[.[]/);
  return stop === -1 ? rest : rest.slice(0, stop);
}

/**
 * 逐参数提示（ToolSpec.argumentHints）：违约路径落在该参数上时返回它的补充说明，否则空串。
 * why 空串而不是 undefined：拼 hint 的地方用 filter(Boolean) 过滤，空串直接不进信封。
 */
function argumentHintFor(spec: ToolSpec, path: string): string {
  const hints = spec.argumentHints;
  if (!hints) return '';
  const name = topLevelArgumentName(path);
  if (name.length === 0) return '';
  const text = hints[name];
  return text ? `；${text}` : '';
}

/**
 * 给 ToolSpec 包上运行期 schema 门（注册表在注册时调用 —— 统一入口，见 registry.ts）。
 * why 是浅拷贝而不是原地改：注册项是契约，调用方手里的原 spec 必须原样不动（registry.ts
 *   禁止事项 4"私自改写 ToolSpec"的边界 —— 包装是**统一执行** schema，不是改 schema）；
 *   inputSchema 按同一引用透传，tools/list 广播的与运行期执行的是**同一个对象**。
 */
export function withSchemaValidationGate(spec: ToolSpec): ToolSpec {
  const inner = spec.handler;
  return {
    ...spec,
    inputSchema: spec.inputSchema,
    handler: async (args, host) => {
      // ⓪ 拼写归一层（task_1797576437869_4）：camel / snake 双拼写都收，下划线拼写归一成驼峰
      //    后再进这道门 —— 归一在门**之前**：门执行的是广播出去的驼峰 schema，
      //    不归一的话下划线拼写（scripts/stratix-dispatch.py 实发的那一套）会被当成未知字段拒收。
      //    两拼写同时出现时取驼峰（与广播 schema 同一口径），并在回执里点名（不静默取舍）。
      const normalized = normalizeArgumentSpelling(spec.inputSchema, args);
      // ① schema 门：先于业务 handler 的一切读取与副作用 —— 拒收点在 handler 之前，
      //    对写工具天然零副作用（不读世界态、不发命令、不起 CLI）。
      assertToolInputMatchesSchema(spec, normalized.args);
      const result = await inner(normalized.args, host);
      return attachSpellingNotice(result, normalized.conflicts);
    },
  };
}

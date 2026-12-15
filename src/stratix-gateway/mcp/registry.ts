/**
 * 文件职责：工具注册表 —— ToolSpec 集合、按名查找、确定性排序（docs/MCP-SPEC.md §4.1）。
 * 输入：registerTool 的 ToolSpec（name / description / inputSchema / handler / errors / readOnly / order）。
 * 输出：listTools 的有序工具清单（tools/list 的唯一来源）、getTool 的按名查找（handler 已包运行期 schema 门）。
 * 禁止事项：
 *   1. 让返回顺序依赖注册顺序 / 文件顺序 / 对象键序 —— 顺序抖动会让客户端提示词缓存失效；
 *      本实现按**显式排序位**（ToolSpec.order = 工具在清单里的位次）排序，同位按 name 的
 *      **码位序**兜底（不用 localeCompare：locale 相关排序跨环境不稳定）；
 *      没写 order 的工具排在有 order 的之后，仍按 name 码位序 —— 「只装几件工具」
 *      的场景（单测、第三方装配）也因此拿到稳定顺序；
 *   2. 允许重名 —— 重名会让 tools/call 的路由变成「先注册者赢」，是查不出来的歧义；
 *   3. 在注册表里放业务逻辑 —— 注册表只管「有哪些工具、怎么找到它们」；
 *   4. 私自改写 ToolSpec —— 注册项是契约，改写等于悄悄改契约。
 *      （唯一例外是 registerTool 的**统一 schema 门包装**，task_201_06：注册时用
 *      withSchemaValidationGate 包一层 handler，让 inputSchema 在运行期真实执行 ——
 *      这是把 schema 当合同来执行，不是改合同：schema 对象按同一引用透传，tools/list
 *      广播的与运行期校验的是同一个对象。落点选在注册而非 dispatch，是因为 HTTP（/mcp）、
 *      stdio（stratix-mcp）、Atlas Copilot（/mcp/copilot）与全部单测装配都经 buildToolRegistry
 *      / registerTool 进来 —— 在这里包一次，所有入口共享同一道门，没有第二处分发。）
 */

import { collectSnakeArgKeys, withDialect } from './dialect';
import type { ToolSpec } from './types';
import { withSchemaValidationGate } from './validation';

export interface ToolRegistry {
  /** 注册一条工具；重名抛错（契约歧义必须当场暴露）。 */
  registerTool(spec: ToolSpec): ToolSpec;
  /** 全部工具，按 (order, name) 确定性排序。 */
  listTools(): ToolSpec[];
  /** 按名查找；未注册返回 undefined。 */
  getTool(name: string): ToolSpec | undefined;
  /** 已注册工具数（诊断用）。 */
  readonly size: number;
}

/** name 比较：码位序（稳定、跨环境一致、与 locale 无关）。 */
function compareByName(a: ToolSpec, b: ToolSpec): number {
  if (a.name === b.name) return 0;
  return a.name < b.name ? -1 : 1;
}

/**
 * 排序键：显式排序位优先，同位再按 name 码位序。
 * why 有序的在前、无序的靠后：排序位是「规范里的位置」，没写排序位的工具是后来加的
 * （或第三方装配的）—— 让它们落在尾部既不挤占规范位置，顺序也仍然确定。
 */
function compareBySpec(a: ToolSpec, b: ToolSpec): number {
  const orderA = a.order;
  const orderB = b.order;
  if (orderA !== undefined && orderB !== undefined) {
    if (orderA !== orderB) return orderA - orderB;
  } else if (orderA !== undefined) {
    return -1;
  } else if (orderB !== undefined) {
    return 1;
  }
  return compareByName(a, b);
}

/**
 * 构造一张空注册表。
 * why 是工厂而不是全局单例：单测要能各持一张干净表（工具注册是**全局副作用**，
 * 共享单例会让「上一个用例注册的工具」漏进下一个用例的清单）。
 *
 * registerTool 在入库前先用 withDialect 包一层（参数方言层：schema 驼峰化 + 入参转译，
 * mcp-interface-layering-r1），再用 withSchemaValidationGate 包装 handler（task_201_06 统一 schema 门）：
 * 入参不合 inputSchema 时 invalid_arguments 拒收、业务 handler 零执行。包装对象是浅拷贝 ——
 * 调用方手里的原 ToolSpec 原样不动，name / description / order 等字段按同值透传
 * （inputSchema 是**新对象**：广播出去的是驼峰化后的那一份，与运行期执行的是同一个对象）。
 *
 * @param snakeKeys 全工具入参键并集（描述文本改写用；缺省 = 各工具只改写自己提到的键）。
 */
export function createToolRegistry(snakeKeys?: ReadonlySet<string>): ToolRegistry {
  const tools = new Map<string, ToolSpec>();

  const registerTool = (spec: ToolSpec): ToolSpec => {
    if (tools.has(spec.name)) {
      throw new Error(`MCP 工具重名：${spec.name}（工具名必须全局唯一）`);
    }
    const guarded = withSchemaValidationGate(withDialect(spec, snakeKeys));
    tools.set(spec.name, guarded);
    return guarded;
  };

  return {
    registerTool,
    listTools: () => [...tools.values()].sort(compareBySpec),
    getTool: (name: string) => tools.get(name),
    get size() {
      return tools.size;
    },
  };
}

/**
 * 组装一张注册表（按给定顺序注册；返回顺序恒为 (order, name)）。
 * why 注册顺序与返回顺序解耦：注册顺序是**作者视角**（按域文件写），返回顺序是**客户端视角**
 * （提示词缓存要稳定）。契约只承诺「返回顺序稳定且由工具自己的 order 字段决定」。
 */
export function buildToolRegistry(specs: readonly ToolSpec[]): ToolRegistry {
  // 全工具入参键并集先算出来（描述文本改写用：提到别的工具的参数名也统一成驼峰）。
  const registry = createToolRegistry(collectSnakeArgKeys(specs));
  for (const spec of specs) registry.registerTool(spec);
  return registry;
}

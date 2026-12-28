/**
 * 文件职责：工具面**契约自洽性**的单测 —— 两条与实现无关、只与"契约本身"有关的铁律：
 *   ① 工具描述里提到的每个 `stratix_*` 工具名都必须真实存在（悬空引用会让 agent 按图索骥扑空：
 *      描述叫它去用一个没有的工具，agent 会浪费轮次去找、猜、或者自己编一个）；
 *   ② inputSchema 里带 `default` 的属性，其 `default` 必须落在自己的 `enum` 内
 *      （default 不在 enum 里 = 契约自相矛盾，严格模式的 schema 校验器会直接拒收这张 schema）；
 *   ③ enum 与 nullable 互不矛盾：type 含 null 的枚举属性，enum 必须也含 null（否则客户端侧校验器会拒掉
 *      服务端其实收的 null —— wave-a 评审收修 A0-5）；反过来 enum 含 null 的属性 type 必须含 null。
 * 输入：默认工具清单（DEFAULT_MCP_TOOLS —— 与 tools/list 同一份来源，不是另抄一份）；描述里指路的工具名
 *   按 `/mcp` 主面的完整注册清单核对（DEFAULT + 组合根自装的管线三件 + 执行体上架两件）。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 不在这里替实现兜底 —— 本文件只断言"契约自洽"，发现不自洽就应当改 schema / 描述本身；
 *   2. 不用正则去匹配整份文档 —— 只断言 tools/list 里暴露给客户端的那一层（描述 + inputSchema）；
 *   3. 不抄一份工具名清单当白名单 —— 白名单必须来自注册表本身，否则新工具一上线就要改两处。
 */

import { buildToolRegistry } from '../registry';
import type { JsonSchemaProperty } from '../types';
import { DEFAULT_MCP_TOOLS } from '../server';
import { EXECUTOR_ONBOARD_MCP_TOOLS } from '../tools/executor-verify';
import { PIPELINE_MCP_TOOLS } from '../tools/pipeline';

/**
 * 已知工具名 = `/mcp` 主面的完整注册清单（DEFAULT + 组合根自装的管线三件 + 执行体上架两件，
 * 与 src/stratix-gateway/index.ts 的注册同口径）。
 * why 不只是 DEFAULT_MCP_TOOLS（task_1798435694482_36 · S2b）：stratix_executor 域工具逐字带进旧面正文，
 *   正文里指路的 stratix_executor_probe / stratix_executor_verify 是真实注册在组合根的工具 ——
 *   守卫要抓的是「按图索骥扑空」的悬空名，不是「没进 DEFAULT」的真工具。
 * why 被检的描述仍只走 DEFAULT：管线三件的旧面正文有一处历史悬空名（stratix_pipeline_create 提到
 *   不存在的 stratix_task_create，S2a 已在域面用手写正文顶上），那是旧面自己的债，不在这里扩大检查面。
 */
const registry = buildToolRegistry(DEFAULT_MCP_TOOLS);
const TOOL_NAMES = new Set(
  [...registry.listTools(), ...PIPELINE_MCP_TOOLS, ...EXECUTOR_ONBOARD_MCP_TOOLS].map((tool) => tool.name),
);

/** 从一段文本里抠出 `stratix_*` 形态的工具名（描述里的交叉指路）。 */
function referencedToolNames(text: string): string[] {
  return [...new Set(text.match(/stratix_[a-z_]+/g) ?? [])];
}

describe('工具面契约自洽', () => {
  it('每件工具的描述里提到的工具名都真实存在（无悬空引用）', () => {
    const dangling: string[] = [];
    for (const tool of registry.listTools()) {
      for (const referenced of referencedToolNames(tool.description)) {
        if (!TOOL_NAMES.has(referenced)) {
          dangling.push(`${tool.name} → ${referenced}`);
        }
      }
    }
    expect(dangling).toEqual([]);
  });

  it('chat_send 的描述不再指向不存在的读历史工具', () => {
    const chatSend = registry.getTool('stratix_chat_send');
    expect(chatSend).toBeDefined();
    expect(chatSend?.description).not.toContain('stratix_chat_history');
  });

  it('chat_send 的描述如实说明本部署不可用，并指向可用的替代路径（task_125）', () => {
    const chatSend = registry.getTool('stratix_chat_send');
    const description = chatSend?.description ?? '';
    expect(description).toContain('本部署暂不可用');
    expect(description).toContain('not_available');
    expect(description).toContain('stratix_task_assign');
    expect(description).toContain('stratix_session_list');
  });

  it('所有带 default 的枚举参数：default 必须在自己的 enum 内', () => {
    const offenders: string[] = [];
    for (const tool of registry.listTools()) {
      for (const [property, schema] of Object.entries(tool.inputSchema.properties ?? {})) {
        if (!schema.enum || schema.default === undefined) continue;
        if (!schema.enum.includes(schema.default as string)) {
          offenders.push(`${tool.name}.${property}: default=${String(schema.default)} ∉ enum`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  it('enum 与 nullable 自洽：type 含 null ⇔ enum 含 null（逐层递归 properties / items）', () => {
    const offenders: string[] = [];
    const visit = (schema: JsonSchemaProperty | undefined, at: string): void => {
      if (!schema) return;
      const types = schema.type === undefined ? [] : Array.isArray(schema.type) ? schema.type : [schema.type];
      if (schema.enum !== undefined) {
        if (types.includes('null') && !schema.enum.includes(null)) {
          offenders.push(`${at}: type 允许 null 但 enum 不含 null`);
        }
        if (!types.includes('null') && schema.enum.includes(null)) {
          offenders.push(`${at}: enum 含 null 但 type 不允许 null`);
        }
      }
      for (const [key, child] of Object.entries(schema.properties ?? {})) visit(child, `${at}.${key}`);
      visit(schema.items, `${at}[]`);
    };
    for (const tool of registry.listTools()) visit(tool.inputSchema as JsonSchemaProperty, tool.name);
    expect(offenders).toEqual([]);
    // 工具面里确有「可空 + 可枚举」的字段（四个任务族的能力档），上面那条不是空转。
    const competence = registry.getTool('stratix_worker_profile_set')?.inputSchema.properties?.patch
      ?.properties?.competence;
    expect(competence?.properties?.code.enum).toEqual(['simple', 'medium', 'hard', 'unknown', null]);
  });

  it('task_assign 的 origin：enum 含 mcp（与 default 同值），且不含 ui', () => {
    const taskAssign = registry.getTool('stratix_task_assign');
    const origin = taskAssign?.inputSchema.properties?.origin;
    expect(origin?.default).toBe('mcp');
    expect(origin?.enum).toEqual(['mcp', 'agent', 'script']);
  });

  it('mission_decompose 的 schema：顶层 / 子任务条目 / brief 三层都是 additionalProperties:false（未知字段不能悄悄透传）', () => {
    const decompose = registry.getTool('stratix_mission_decompose');
    expect(decompose).toBeDefined();
    const schema = decompose?.inputSchema;
    expect(schema?.additionalProperties).toBe(false);

    const children = schema?.properties?.children;
    const childItems = (children?.items as { additionalProperties?: boolean } | undefined) ?? {};
    expect(childItems.additionalProperties).toBe(false);

    const brief = (
      (childItems as { properties?: Record<string, { items?: unknown; properties?: Record<string, unknown> }> })
        .properties?.brief ?? {}
    ) as { additionalProperties?: boolean };
    expect(brief.additionalProperties).toBe(false);
  });

  it('copilot_status 的描述写明 needs_you；needs_you 的 action 词表里的四个工具名都真实存在（mission_1796770596007_7 S2）', () => {
    const copilotStatus = registry.getTool('stratix_copilot_status');
    expect(copilotStatus?.description).toContain('needs_you');
    // 词表是收件箱 action.tool 会指向的 stratix_* 名字（core/needs-you 的 action 映射）；逐个对注册表核。
    const missing = [
      'stratix_mission_confirm',
      'stratix_mission_status',
      'stratix_driver_claim',
      'stratix_copilot_status',
      'stratix_eval_confirm',
    ].filter((name) => !TOOL_NAMES.has(name));
    expect(missing).toEqual([]);
  });

  it('mission_decompose：默认 27 件工具面的一员，readOnly=false（写面）', () => {
    const decompose = registry.getTool('stratix_mission_decompose');
    expect(decompose?.domain).toBe('mission');
    expect(decompose?.verb).toBe('decompose');
    expect(decompose?.readOnly).toBe(false);
    expect(decompose?.order).toBe(5.5);
  });
});

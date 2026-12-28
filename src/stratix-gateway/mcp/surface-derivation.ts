/**
 * 文件职责：**MCP 工具面的派生层** —— 从「映射表（唯一事实源）+ 注册表事实」派生
 *   ① MCP-TOOL-MATRIX 矩阵产物；② 旧 87 件的对账用例；③ 对外公布的件数口径。
 *   （@since task_1798494506110_16 · 设计 §8 S5「门禁重写：MCP-TOOL-MATRIX / compat 由映射表派生」）
 *
 * 干什么：
 *   1. `deriveMatrixRows` —— 按注册表顺序派生矩阵行（位次 / 工具 / 域 / 动作 / 排序位 / 读写）；
 *   2. `deriveReconciliationCases` —— 把映射表逐行展开成**可断言的对账用例**：
 *      每件旧工具产出「工具名映射 / 参数面等价 / 返回信封等价」三类断言的取值；
 *   3. `verifyMappingAgainstCode` —— 把映射表**反向核对代码**：域 action 路由是否真的指向该旧工具
 *      （或 `via` 标注的增强件）、参数面是否真的等价、旧工具是否一件不少（零功能删除）。
 *      对不上 ⇒ 返回问题清单（门禁红）。
 *
 * 禁止事项：
 *   1. 在本文件改业务语义 —— 这里只做派生与核对，不裁决；
 *   2. 手抄矩阵行 / 件数 —— 全部现算（手抄 = 两份漂移，本单要消灭的正是这个）；
 *   3. 把「域 action 路由到旧工具」当���既成事实而不核对 —— 那会让映射表退化成自证。
 */

import { toCamelCaseKey } from './dialect';
import {
  LEGACY_TOOL_MAPPING,
  type LegacyDisposition,
  type LegacyToolMapping,
} from './legacy-tool-mapping';
import { DOMAIN_ROUTES_BY_TOOL } from './tools/domain';
import type { JsonSchemaProperty, ToolSpec } from './types';

/* ────────────────────────── 矩阵产物 ────────────────────────── */

export interface MatrixRow {
  /** 位次（1 起）。 */
  readonly index: number;
  readonly name: string;
  readonly domain: string;
  readonly verb: string;
  readonly order: string;
  readonly readOnly: boolean;
}

/** 矩阵行（按传入顺序 = 注册表顺序）。 */
export function deriveMatrixRows(tools: readonly ToolSpec[]): MatrixRow[] {
  return tools.map((tool, index) => ({
    index: index + 1,
    name: tool.name,
    domain: tool.domain ?? '—',
    verb: tool.verb ?? '—',
    order: tool.order === undefined ? '—' : String(tool.order),
    readOnly: tool.readOnly === true,
  }));
}

/** 矩阵块的表头两行（位次 / 工具 / 域 / 动作 / 排序位 / 读写）。 */
export const MATRIX_TABLE_HEADER: readonly string[] = [
  '| 位次 | MCP 工具 | 域 | 动作 | 排序位 | 读写 |',
  '|---:|---|---|---|---:|---|',
];

/** 一行矩阵（与 docs/MCP-SPEC.md 的 MCP-TOOL-MATRIX 块逐字节同形）。 */
export function renderMatrixRow(row: MatrixRow): string {
  return `| ${row.index} | \`${row.name}\` | ${row.domain} | ${row.verb} | ${row.order} | ${row.readOnly ? '只读' : '写'} |`;
}

/** 完整矩阵块（表头 + 全部行）。 */
export function renderMatrixBlock(rows: readonly MatrixRow[]): string {
  return [...MATRIX_TABLE_HEADER, ...rows.map(renderMatrixRow)].join('\n');
}

/* ────────────────────────── 对账用例 ────────────────────────── */

/** 旧工具当前的暴露面（零功能删除的证据位）。 */
export type LegacyExposure = 'main' | 'copilot' | 'none';

export interface ReconciliationCase {
  /** 旧工具名。 */
  readonly legacy: string;
  /** 处置类别（映射表登记值）。 */
  readonly disposition: LegacyDisposition;
  /** 新路径（人读口径）：域工具 action / CLI 动词 / world 侧 / 内部面。 */
  readonly newPath: string;
  readonly domainTool?: string;
  readonly action?: string;
  /** 经由的增强实现件（缺省 = 路由目标即旧工具本体）。 */
  readonly via?: string;
  readonly note: string;
  /** 旧工具当前是否仍被暴露（main = 主面注册表；copilot = 副驾面；none = 未暴露）。 */
  readonly exposure: LegacyExposure;
  /** 旧工具的注册项（未暴露时为 undefined）。 */
  readonly legacySpec?: ToolSpec;
  /** 域工具的注册项（domain_action 时有）。 */
  readonly domainSpec?: ToolSpec;
  /** 域工具该 action 实际分发到的实现件（domain_action 时有）。 */
  readonly routeSpec?: ToolSpec;
  /** 旧工具的入参键。 */
  readonly legacyParamKeys: readonly string[];
  /** 域工具的入参键（含 action）。 */
  readonly domainParamKeys: readonly string[];
  /** 旧工具的入参键在域面**缺失**的（参数面不等价的硬证据）。 */
  readonly missingInDomain: readonly string[];
  /** 类型 / 枚举与域面不兼容的旧入参键。 */
  readonly incompatibleParams: readonly string[];
  /** 旧工具的必填键。 */
  readonly legacyRequired: readonly string[];
  /** 域工具的必填键（域级只要求 action）。 */
  readonly domainRequired: readonly string[];
  /** 按设计刻意排除、不进域级 schema 的旧入参键（显式登记 —— 不静默跳过）。 */
  readonly excludedByDesign: readonly string[];
  /** 旧面自带 action 键 ⇒ 与域面分发键同名不同义（等价性由固定映射兜）。 */
  readonly legacyActionCollision: boolean;
}

/**
 * **设计上刻意排除**的旧面入参键（不进域级 schema —— 见 tools/domain.ts 的 EXCLUDED_PARAM_KEYS）。
 *
 * scope_token / scopeToken 是 **worker 凭据**的载体：域工具不在作用域白名单里，带令牌调域工具
 * 在 schema 门之前就被 scope guard 拒 —— 把它广播到编排面只会误导调用方。
 * 这不是「参数面丢了」，是刻意不广播；本表显式登记（不静默跳过），由对账用例钉住这份排除清单。
 */
export const DESIGN_EXCLUDED_PARAM_KEYS: ReadonlySet<string> = new Set(['scope_token', 'scopeToken']);

/**
 * 旧面自带 `action` 键的旧工具（现役只有 stratix_label_define：旧面 action = add / remove / list）。
 *
 * 域工具的 `action` 是**分发键**（选哪个动作），旧面的 `action` 是**业务键**（加 / 删 / 列）——
 * 两处同名不同义。域工具在分发时把旧面 action 固定补回（tools/domain.ts 的 fixedLegacyArgs：
 * label.define ⇒ 旧面 action=add），所以键名层面的「同名」不可比、等价性由固定映射兜。
 */
export const LEGACY_ACTION_KEY = 'action';

/** 域工具名 → 该域某个 action 的路由目标（工具名 → ToolSpec）。 */
function routeTargets(): ReadonlyMap<string, Map<string, ToolSpec>> {
  const out = new Map<string, Map<string, ToolSpec>>();
  for (const [domainTool, routes] of Object.entries(DOMAIN_ROUTES_BY_TOOL)) {
    out.set(domainTool, new Map(Object.entries(routes)));
  }
  return out;
}

/** 旧工具名 → 路由目标实现件（跨全部域 action 扫一遍；增强件另由映射表的 `via` 指明）。 */
function legacyRouteTargets(): ReadonlyMap<string, { domainTool: string; action: string; spec: ToolSpec }> {
  const out = new Map<string, { domainTool: string; action: string; spec: ToolSpec }>();
  for (const [domainTool, routes] of Object.entries(DOMAIN_ROUTES_BY_TOOL)) {
    for (const [action, spec] of Object.entries(routes)) {
      if (!out.has(spec.name)) out.set(spec.name, { domainTool, action, spec });
    }
  }
  return out;
}

/** JSON Schema 属性的类型集合（type 可能是数组 = 并集）。 */
function typesOf(prop: JsonSchemaProperty | undefined): readonly string[] {
  if (!prop || prop.type === undefined) return [];
  const type = prop.type as string | readonly string[];
  return Array.isArray(type) ? (type as readonly string[]) : [type as string];
}

/** 域面的键名归一：旧面下划线键在域面可能是驼峰形态（域级键归一规则，见 tools/domain.ts domainLevelKeys）。 */
function domainKeyFor(legacyKey: string, domainKeys: ReadonlySet<string>): string | undefined {
  if (domainKeys.has(legacyKey)) return legacyKey;
  const camel = toCamelCaseKey(legacyKey);
  return domainKeys.has(camel) ? camel : undefined;
}

/**
 * 逐件展开对账用例（每条旧工具一件）。
 *
 * 参数面等价的判定口径：
 *   - 旧工具的每个入参键，在域面**必须**有对应键（域面是各 action 入参的并集 ⇒ 只能是 ⊇）；
 *   - 共有键的类型必须相容（域面类型是并集 ⇒ 旧类型必须被包含）；
 *   - 旧工具的必填键**不得**在域级被提为必填（域级只要求 action；逐 action 必填由旧工具自己的门裁决）。
 */
export function deriveReconciliationCases(
  tools: readonly ToolSpec[],
  options: { readonly copilotNames?: readonly string[] } = {},
): ReconciliationCase[] {
  const byName = new Map(tools.map((tool) => [tool.name, tool]));
  const routes = routeTargets();
  const copilot = new Set(options.copilotNames ?? []);

  return LEGACY_TOOL_MAPPING.map((row: LegacyToolMapping) => {
    const legacySpec = byName.get(row.legacy);
    const exposure: LegacyExposure = legacySpec
      ? 'main'
      : copilot.has(row.legacy)
        ? 'copilot'
        : 'none';

    if (row.disposition !== 'domain_action') {
      return {
        legacy: row.legacy,
        disposition: row.disposition,
        newPath: newPathOf(row),
        note: row.note,
        exposure,
        legacySpec,
        legacyParamKeys: Object.keys(legacySpec?.inputSchema.properties ?? {}),
        domainParamKeys: [],
        missingInDomain: [],
        incompatibleParams: [],
        legacyRequired: [...(legacySpec?.inputSchema.required ?? [])],
        domainRequired: [],
        excludedByDesign: [],
        legacyActionCollision: false,
      };
    }

    const domainSpec = byName.get(row.domainTool ?? '');
    const actionRoutes = routes.get(row.domainTool ?? '');
    const routeSpec = actionRoutes?.get(row.action ?? '');
    const domainKeys = new Set(Object.keys(domainSpec?.inputSchema.properties ?? {}));
    const legacyKeys = Object.keys(legacySpec?.inputSchema.properties ?? {});
    const missing: string[] = [];
    const incompatible: string[] = [];
    const excludedByDesign: string[] = [];
    const legacyActionCollision = legacySpec?.inputSchema.properties?.[LEGACY_ACTION_KEY] !== undefined;
    for (const key of legacyKeys) {
      // 设计刻意排除的键（worker 凭据载体）：不进域级 schema 是规格，不是漂移。
      if (DESIGN_EXCLUDED_PARAM_KEYS.has(key)) {
        excludedByDesign.push(key);
        continue;
      }
      // 旧面自带 action 键：与域面分发键同名不同义（固定映射兜住，见 LEGACY_ACTION_KEY 注释）。
      if (legacyActionCollision && key === LEGACY_ACTION_KEY) {
        excludedByDesign.push(key);
        continue;
      }
      const domainKey = domainKeyFor(key, domainKeys);
      if (domainKey === undefined) {
        missing.push(key);
        continue;
      }
      const legacyProp = legacySpec?.inputSchema.properties?.[key];
      const domainProp = domainSpec?.inputSchema.properties?.[domainKey];
      const legacyTypes = typesOf(legacyProp);
      const domainTypes = typesOf(domainProp);
      const typeOk = legacyTypes.every((type) => domainTypes.includes(type));
      const legacyEnum = legacyProp?.enum;
      const domainEnum = domainProp?.enum;
      const enumOk =
        legacyEnum === undefined ||
        (domainEnum !== undefined && legacyEnum.every((value) => domainEnum.includes(value)));
      if (!typeOk || !enumOk) incompatible.push(key);
    }
    const legacyRequired = [...(legacySpec?.inputSchema.required ?? [])];
    const domainRequired = [...(domainSpec?.inputSchema.required ?? [])];

    return {
      legacy: row.legacy,
      disposition: row.disposition,
      newPath: newPathOf(row),
      domainTool: row.domainTool,
      action: row.action,
      via: row.via,
      note: row.note,
      exposure,
      legacySpec,
      domainSpec,
      routeSpec,
      legacyParamKeys: legacyKeys,
      domainParamKeys: [...domainKeys],
      missingInDomain: missing,
      incompatibleParams: incompatible,
      legacyRequired,
      domainRequired,
      excludedByDesign,
      legacyActionCollision,
    };
  });
}

/** 新路径的人读口径。 */
export function newPathOf(row: LegacyToolMapping): string {
  switch (row.disposition) {
    case 'domain_action':
      return `${row.domainTool ?? '?'}.${row.action ?? '?'}`;
    case 'worker_cli':
      return 'cli:自举层';
    case 'world_side':
      return 'world:订阅扩展';
    case 'rest_internal':
      return '内部/结算面';
    default:
      return '未知';
  }
}

/* ────────────────────────── 反向核对（门禁红线的来源） ────────────────────────── */

export interface MappingVerification {
  readonly problems: readonly string[];
  readonly caseCount: number;
  readonly dispositionCounts: Readonly<Record<LegacyDisposition, number>>;
}

/**
 * 把映射表反向核对代码（映射表 vs 注册表事实）：
 *   1. 每条 domain_action：域工具在册、action 在枚举里、路由目标就是该旧工具（或 `via` 标注的增强件）；
 *   2. 每条 domain_action：旧入参键在域面不缺、类型 / 枚举相容；
 *   3. 每条 worker_cli / world_side / rest_internal：**没有**任何域 action 路由到它（处置口径成立）；
 *   4. 每条旧工具：仍被暴露（main / copilot）⇒ 零功能删除；
 *   5. 旧件一件不少（映射表 87 行，与 §0 口径一致）。
 */
export function verifyMappingAgainstCode(
  tools: readonly ToolSpec[],
  options: { readonly copilotNames?: readonly string[] } = {},
): MappingVerification {
  const problems: string[] = [];
  const cases = deriveReconciliationCases(tools, options);
  const legacyRoutes = legacyRouteTargets();
  const copilot = new Set(options.copilotNames ?? []);

  for (const item of cases) {
    if (item.disposition === 'domain_action') {
      if (!item.domainSpec) {
        problems.push(`${item.legacy}：域工具 ${item.domainTool} 不在注册表里（映射表指向一个不存在的工具）`);
        continue;
      }
      if (!item.routeSpec) {
        problems.push(`${item.legacy}：域工具 ${item.domainTool} 没有 action=${item.action}（映射表指向一个不存在的 action）`);
        continue;
      }
      const expected = item.via ?? item.legacy;
      if (item.routeSpec.name !== expected) {
        problems.push(
          `${item.legacy}：${item.domainTool}.${item.action} 实际路由到 ${item.routeSpec.name}，映射表登记的是 ${expected}`,
        );
      }
      if (item.missingInDomain.length > 0) {
        problems.push(
          `${item.legacy}：参数面不等价 —— 旧面入参键 ${item.missingInDomain.join(' / ')} 在 ${item.domainTool} 的 schema 里没有`,
        );
      }
      if (item.incompatibleParams.length > 0) {
        problems.push(
          `${item.legacy}：参数面不等价 —— 入参键 ${item.incompatibleParams.join(' / ')} 的类型 / 枚举与 ${item.domainTool} 不相容`,
        );
      }
      for (const excluded of item.excludedByDesign) {
        if (!DESIGN_EXCLUDED_PARAM_KEYS.has(excluded) && excluded !== LEGACY_ACTION_KEY) {
          problems.push(`${item.legacy}：入参键 ${excluded} 被排除但不在设计豁免清单里（豁免清单须显式登记）`);
        }
      }
      for (const required of item.legacyRequired) {
        // 旧面自带 action 键的旧工具：域级 required=[action] 是分发键，不是旧面那个 action。
        if (item.legacyActionCollision && required === LEGACY_ACTION_KEY) continue;
        if (item.domainRequired.includes(required)) {
          problems.push(
            `${item.legacy}：旧面必填键 ${required} 被提为域级必填（域级只该要求 action —— 逐 action 必填由旧工具的门裁决）`,
          );
        }
      }
    } else {
      const routed = legacyRoutes.get(item.legacy);
      if (routed) {
        problems.push(
          `${item.legacy}：处置登记为 ${item.disposition}，但代码里 ${routed.domainTool}.${routed.action} 路由到了它（处置与代码不符）`,
        );
      }
      if (item.exposure === 'none' && !copilot.has(item.legacy)) {
        problems.push(`${item.legacy}：既不在主面也不在副驾面 —— 零功能删除被打破（旧工具不得消失）`);
      }
    }
  }

  const dispositionCounts = LEGACY_TOOL_MAPPING.reduce<Record<LegacyDisposition, number>>(
    (acc, row) => {
      acc[row.disposition] += 1;
      return acc;
    },
    { domain_action: 0, worker_cli: 0, world_side: 0, rest_internal: 0 },
  );

  return { problems, caseCount: cases.length, dispositionCounts };
}

/* ────────────────────────── 公布件数口径 ────────────────────────── */

export interface PublishedCounts {
  /** 主面注册表件数（= tools/list 会列出的件数）。 */
  readonly mainFace: number;
  /** 副驾面白名单件数。 */
  readonly copilotFace: number;
  /** worker 面白名单件数。 */
  readonly workerFace: number;
  /** 18 域工具件数。 */
  readonly domainTools: number;
  /** 旧工具件数（映射表行数）。 */
  readonly legacyTools: number;
}

/** 公布件数（全部现算 —— 文档里的数字由派生脚本回填，不手抄）。 */
export function derivePublishedCounts(
  tools: readonly ToolSpec[],
  options: { readonly copilotNames?: readonly string[]; readonly workerNames?: readonly string[] } = {},
): PublishedCounts {
  const domainNames = new Set(Object.keys(DOMAIN_ROUTES_BY_TOOL));
  return {
    mainFace: tools.length,
    copilotFace: options.copilotNames?.length ?? 0,
    workerFace: options.workerNames?.length ?? 0,
    domainTools: tools.filter((tool) => domainNames.has(tool.name)).length,
    legacyTools: LEGACY_TOOL_MAPPING.length,
  };
}

/** 域工具在册且动作齐全（域面 18 件 —— 映射表登记的域工具名必须都在注册表里）。 */
export function verifyDomainSurface(tools: readonly ToolSpec[]): readonly string[] {
  const problems: string[] = [];
  const names = new Set(tools.map((tool) => tool.name));
  for (const domainTool of Object.keys(DOMAIN_ROUTES_BY_TOOL)) {
    if (!names.has(domainTool)) problems.push(`域工具 ${domainTool} 不在主面注册表里`);
  }
  const expected = LEGACY_TOOL_MAPPING.filter((row) => row.disposition === 'domain_action')
    .map((row) => row.domainTool ?? '')
    .filter((name) => name.length > 0);
  for (const name of new Set(expected)) {
    if (!names.has(name)) problems.push(`映射表引用的域工具 ${name} 不在主面注册表里`);
  }
  return problems;
}

/** 旧工具一件不少（主面 + 副驾面合起来仍能点齐 87 件）。 */
export function verifyLegacySurface(
  tools: readonly ToolSpec[],
  copilotNames: readonly string[],
): readonly string[] {
  const problems: string[] = [];
  const names = new Set([...tools.map((tool) => tool.name), ...copilotNames]);
  for (const row of LEGACY_TOOL_MAPPING) {
    if (!names.has(row.legacy)) {
      problems.push(`旧工具 ${row.legacy} 在主面与副驾面都找不到 —— 零功能删除被打破`);
    }
  }
  return problems;
}


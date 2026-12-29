/**
 * 文件职责：**旧 87 工具 → 新路径 的逐条对账用例**（@since task_1798494506110_16 ·
 *   docs/design/mcp-surface-final-spec.md §8 S5 / §7.3「映射对账：87 旧工具逐一验证新路径等价
 *   （映射表派生用例）」）。
 *
 * 用例从哪来：**映射表派生**（src/stratix-gateway/mcp/legacy-tool-mapping.ts = 唯一事实源），
 * 不是手抄清单 —— 每条旧工具一行映射表 ⇒ 一条用例；改映射表就要改派生产物与对账口径。
 *
 * 每条用例覆盖三类断言（任务书要求的「工具名映射 / 参数面等价 / 返回信封等价」）：
 *   ① 工具名映射：域工具在册、action 在枚举里、路由目标**就是**该旧工具（或映射表登记的增强件）；
 *   ② 参数面等价：旧面每个入参键在域面都有对应键、类型 / 枚举相容、旧面必填键没被提为域级必填；
 *   ③ 返回信封等价：直接路由 ⇒ 路由目标与旧工具**同一个 ToolSpec 对象**（同一 handler ⇒ 回执逐字节同形）；
 *      增强件 ⇒ 错误码 / 读写面 / 入参面只增不减（回执只增键不改旧形状）。
 *
 * 非域 action 的四类处置各有自己的等价口径：
 *   worker_cli   ⇒ 没有任何域 action 路由到它，且 CLI 自举层确有对应动词（§4.1 五动词）；
 *   world_side   ⇒ 没有域 action 路由到它（相机遗留面归 world 侧），且旧件仍在册（零功能删除）；
 *   rest_internal⇒ 没有域 action 路由到它，且旧件仍被暴露（主面或副驾面）⇒ 零功能删除。
 *
 * 禁止事项：
 *   1. 在本文件里写死旧工具名清单 —— 用例由映射表派生（手抄清单 = 两份漂移）；
 *   2. 把「参数面不等价」降级为 warning —— 不等价就是红（§0 铁律：功能零损失）；
 *   3. 绕过 schema 门直接断言 handler 输出 —— 本套件只做静态等价核对（不 spawn 子进程、不碰数据面）。
 */

import * as fs from 'fs';
import * as path from 'path';

import { ATLAS_COPILOT_MCP_TOOL_NAMES } from '../copilot';
import { LEGACY_TOOL_COUNT, LEGACY_TOOL_MAPPING } from '../legacy-tool-mapping';
import { DEFAULT_MCP_TOOLS } from '../server';
import {
  DESIGN_EXCLUDED_PARAM_KEYS,
  LEGACY_ACTION_KEY,
  deriveMatrixRows,
  deriveReconciliationCases,
  renderMatrixBlock,
  verifyDomainSurface,
  verifyLegacySurface,
  verifyMappingAgainstCode,
  type ReconciliationCase,
} from '../surface-derivation';
import { DOMAIN_ROUTES_BY_TOOL } from '../tools/domain';
import { WORKER_MCP_TOOL_NAMES } from '../worker';

const CASES: ReconciliationCase[] = deriveReconciliationCases(DEFAULT_MCP_TOOLS, {
  copilotNames: ATLAS_COPILOT_MCP_TOOL_NAMES,
});

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..', '..');

/** worker 自举层的动词表（bin/stratix-worker.js 的 VERBS 常量）。 */
function workerCliVerbs(): readonly string[] {
  const source = fs.readFileSync(path.join(REPO_ROOT, 'bin', 'stratix-worker.js'), 'utf8');
  const match = source.match(/const\s+VERBS\s*=\s*Object\.freeze\(\[([^\]]*)\]/);
  if (!match) throw new Error('bin/stratix-worker.js 里解析不到 VERBS 动词表');
  return [...match[1].matchAll(/'([^']+)'/g)].map((entry) => entry[1]);
}

describe('旧 87 工具 → 新路径 逐条对账（映射表派生 · 每件一条用例）', () => {
  it('映射表恰好 87 行（旧 83 + 副驾备忘 4）—— 件数对不上就不是「旧 87 工具」', () => {
    expect(LEGACY_TOOL_COUNT).toBe(87);
    expect(CASES).toHaveLength(87);
    expect(new Set(LEGACY_TOOL_MAPPING.map((row) => row.legacy)).size).toBe(87);
  });

  for (const item of CASES) {
    it(item.legacy + ' → ' + item.newPath, () => {
      if (item.disposition === 'domain_action') {
        // ① 工具名映射
        expect(item.domainSpec).toBeDefined();
        expect(item.routeSpec).toBeDefined();
        expect(item.domainSpec?.name).toBe(item.domainTool);
        expect(Object.keys(DOMAIN_ROUTES_BY_TOOL[item.domainTool ?? ''])).toContain(item.action);
        expect(item.legacySpec).toBeDefined();

        if (item.via === undefined) {
          // 直接路由：路由目标必须**就是**旧工具本体
          //   （同一个 ToolSpec 对象 ⇒ 同一个 handler ⇒ 新旧两路回执逐字节同形）。
          expect(item.routeSpec).toBe(item.legacySpec);
        } else {
          // 增强件（映射表登记的 via）：路由目标是增强件本身，它委托旧面 handler、回执只增键。
          expect(item.routeSpec?.name).toBe(item.via);
          expect(item.routeSpec?.errors).toEqual(expect.arrayContaining(item.legacySpec?.errors ?? []));
          expect(item.routeSpec?.readOnly).toBe(item.legacySpec?.readOnly);
        }

        // ② 参数面等价（旧面每个入参键在域面都有对应键 —— 域面是各 action 入参的并集）
        expect(item.missingInDomain).toEqual([]);
        expect(item.incompatibleParams).toEqual([]);
        // 旧面必填键不得被提为域级必填（域级只该要求 action；逐 action 必填由旧工具的门裁决）
        for (const required of item.legacyRequired) {
          if (item.legacyActionCollision && required === LEGACY_ACTION_KEY) continue;
          expect(item.domainRequired).not.toContain(required);
        }
        // 增强件的入参面必须只增不减（旧面键一个都不能少）
        if (item.via !== undefined) {
          for (const key of item.legacyParamKeys) {
            if (DESIGN_EXCLUDED_PARAM_KEYS.has(key)) continue;
            if (item.legacyActionCollision && key === LEGACY_ACTION_KEY) continue;
            expect(Object.keys(item.routeSpec?.inputSchema.properties ?? {})).toContain(key);
          }
        }

        // ③ 返回信封等价
        expect(item.routeSpec?.errors).toEqual(expect.arrayContaining(item.legacySpec?.errors ?? []));
        expect(item.routeSpec?.readOnly).toBe(item.legacySpec?.readOnly);
        return;
      }

      // 非域 action 的处置口径：没有任何域 action 路由到它（处置与代码自洽）。
      const routed = Object.entries(DOMAIN_ROUTES_BY_TOOL).some(([, routes]) =>
        Object.values(routes).some((spec) => spec.name === item.legacy),
      );
      expect(routed).toBe(false);

      if (item.disposition === 'worker_cli') {
        // 归 CLI 自举层：CLI 侧确有对应动词（§4.1 五动词）。
        const verbs = workerCliVerbs();
        const verb = LEGACY_TOOL_MAPPING.find((row) => row.legacy === item.legacy)?.cliVerb;
        expect(verb).toBeDefined();
        expect(verbs).toContain(verb);
        // 旧件仍在 worker 面白名单里（零功能删除）。
        expect(WORKER_MCP_TOOL_NAMES).toContain(item.legacy);
      }

      if (item.disposition === 'world_side') {
        // 相机遗留面：旧件仍在册（移出主仓 MCP 面是后续单的事，本单不改行为）。
        expect(item.exposure).not.toBe('none');
      }

      if (item.disposition === 'rest_internal') {
        // 零功能删除：旧件仍被暴露（主面或副驾面）。
        expect(item.exposure).not.toBe('none');
      }
    });
  }
});

describe('映射表 ↔ 代码 整体核对', () => {
  it('逐条核对零问题（映射表说去哪，代码就得去哪）', () => {
    const verification = verifyMappingAgainstCode(DEFAULT_MCP_TOOLS, {
      copilotNames: ATLAS_COPILOT_MCP_TOOL_NAMES,
    });
    expect(verification.problems).toEqual([]);
    expect(verification.caseCount).toBe(87);
  });

  it('四类处置件数 = 派生值（§5 四类归属；计划数与实况数的差异记在战报里）', () => {
    const counts = LEGACY_TOOL_MAPPING.reduce<Record<string, number>>((acc, row) => {
      acc[row.disposition] = (acc[row.disposition] ?? 0) + 1;
      return acc;
    }, {});
    expect(counts).toEqual({
      domain_action: 69,
      worker_cli: 3,
      world_side: 4,
      rest_internal: 11,
    });
    expect(Object.values(counts).reduce((sum, value) => sum + value, 0)).toBe(87);
  });

  it('旧 87 件一件不少（主面 + 副驾面合起来点得齐）—— 零功能删除', () => {
    expect(verifyLegacySurface(DEFAULT_MCP_TOOLS, ATLAS_COPILOT_MCP_TOOL_NAMES)).toEqual([]);
  });

  it('18 域工具齐全（域面工具一件不缺、映射表引用的域工具都在册）', () => {
    expect(verifyDomainSurface(DEFAULT_MCP_TOOLS)).toEqual([]);
    expect(Object.keys(DOMAIN_ROUTES_BY_TOOL)).toHaveLength(18);
  });

  it('排除清单是显式的（被排除的旧入参键必须登记在设计豁免清单里，不许静默跳过）', () => {
    for (const item of CASES) {
      for (const excluded of item.excludedByDesign) {
        const allowed =
          DESIGN_EXCLUDED_PARAM_KEYS.has(excluded) ||
          (item.legacyActionCollision && excluded === LEGACY_ACTION_KEY);
        expect(allowed).toBe(true);
      }
    }
    // worker 凭据载体（scope_token / scopeToken）只在旧面真有该键时才被排除。
    for (const item of CASES) {
      for (const key of item.excludedByDesign) {
        if (!DESIGN_EXCLUDED_PARAM_KEYS.has(key)) continue;
        expect(item.legacyParamKeys).toContain(key);
      }
    }
  });
});

describe('MCP-TOOL-MATRIX 矩阵块 = 派生产物（不再手抄）', () => {
  it('docs/MCP-SPEC.md 的矩阵块与注册表派生结果逐行一致', () => {
    const doc = fs.readFileSync(path.join(REPO_ROOT, 'docs', 'MCP-SPEC.md'), 'utf8');
    const match = doc.match(
      /<!-- MCP-TOOL-MATRIX:START -->\n([\s\S]*?)\n<!-- MCP-TOOL-MATRIX:END -->/,
    );
    expect(match).not.toBeNull();
    const derived = renderMatrixBlock(deriveMatrixRows(DEFAULT_MCP_TOOLS)).split('\n');
    const published = (match?.[1] ?? '').split('\n').filter((line) => line.trim() !== '');
    expect(published).toEqual(derived);
  });

  it('矩阵行数 = 注册表件数（位次连续，1..N）', () => {
    const rows = deriveMatrixRows(DEFAULT_MCP_TOOLS);
    expect(rows).toHaveLength(DEFAULT_MCP_TOOLS.length);
    expect(rows.map((row) => row.index)).toEqual(rows.map((_row, index) => index + 1));
  });
});

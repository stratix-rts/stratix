import { DEFAULT_WIRING_SCOPE_PATHS } from '@stratix-rts/task-engine';

import type { TaskDeliveryContract } from '../types';

export type TaskDeliveryPathField = 'allowedPaths' | 'forbiddenPaths';

export interface TaskDeliveryPathViolation {
  readonly field: TaskDeliveryPathField;
  readonly index: number;
  readonly entry: string;
  readonly reason: 'whitespace';
}

export function findTaskDeliveryPathViolation(
  delivery: Pick<TaskDeliveryContract, 'allowedPaths' | 'forbiddenPaths'>,
): TaskDeliveryPathViolation | null {
  for (const field of ['allowedPaths', 'forbiddenPaths'] as const) {
    const entries = delivery[field];
    for (let index = 0; index < entries.length; index += 1) {
      const entry = entries[index];
      if (/\s/u.test(entry)) return { field, index, entry, reason: 'whitespace' };
    }
  }
  return null;
}

// ── 组合根接线缺省写域（写范围缺省白名单 · @since task_1797513034002_65）─────────────
//
// 背景（2026-12-17，四案写范围冤杀）：worker 按架构自然发现「组合根接线文件」
// （渲染/Electron 组合根、网关组合根、服务启动与任务执行接线、MCP 工具注册与端口类型），
// 但 SPEC 的写域没列这些文件 ⇒ 交付在 G2 被判 write_scope_violation ⇒ 首轮交付判死、
// 编组任务连带 cancelled（备忘录单 4 文件、通道病改道单 2 文件、装配接线单 1 文件）。
//
// 口径：**派单时装配进生效 allowed_paths**（缺省白名单），**不是给门禁开后门** ——
//   G2 的裁决（forbidden 优先、越界判死）逐字不动，缺的只是「合同面少列了常客接线文件」。
//
// 三条边界：
//   ① 幂等：显式清单已盖住某缺省条目 ⇒ 不重复追加；
//   ② forbidden 压制优先：forbidden 盖住缺省条目、或落在缺省条目之内 ⇒ 不追加
//      （补进去会让合同自相矛盾 ⇒ 派单面的自洽预检会直接拒收）；
//   ③ 缺省条目是**普通路径前缀**，享受不到任何特权 —— G2 对它的判定与
//      「显式列了这一条」逐字相同（同一把尺）。
//
// why 落在这里（core/dispatch）：派单面（MCP assign/pull）与交付面（G2 审计）都要用同一份
//   缺省清单 —— 两处各写一份必然漂移，而漂移的后果是「派单面放行、G2 面判死」。

/**
 * 组合根接线「常客」清单（缺省写域白名单条目）。
 *
 * 收窄口径：**精确文件**，不是目录 —— 目录级缺省会把整片源码面变成默认可写，
 * 那不是「补上接线常客」，是撤掉写范围门禁的一半。
 *
 * @since task-engine-extract-s2：**值**下沉到任务域包 @stratix-rts/task-engine
 *   （packages/task-engine/src/wiring-scope.ts）—— 派单面（MCP assign/pull）与交付面
 *   （G2 审计）必须用同一份清单；本文件改为原样再导出，取值逐字不变。
 */
export { DEFAULT_WIRING_SCOPE_PATHS } from '@stratix-rts/task-engine';

/**
 * 一条写范围条目归一后的路径前缀（与合同归一同一把尺：`dir/**` 折成 `dir`）。
 * 非法条目（绝对路径 / 反斜杠 / `.` `..` 段 / 空）⇒ null —— 它的裁决权在路径合法性门，
 * 这里跳过即可（不能抢先把它报成别的理由）。
 */
function normalizeScopePrefix(raw: string): string | null {
  let value = raw.trim();
  if (value.endsWith('/**')) value = value.slice(0, -3);
  value = value.replace(/\/+$/u, '');
  if (value.length === 0) return null;
  if (value.startsWith('/') || value.includes('\\')) return null;
  const segments = value.split('/');
  if (segments.some((segment) => segment.length === 0 || segment === '.' || segment === '..')) return null;
  return value;
}

/** 前缀盖住：条目等于目标，或目标是条目的路径段后继（`src/a` 盖住 `src/a/b`，不盖住 `src/ab`）。 */
function scopePrefixCovers(prefix: string, target: string): boolean {
  return prefix === target || target.startsWith(`${prefix}/`);
}

/* ── 合同外路径的显式判定（mission_1798204962797_43 · R1）───────────────────────────
 *
 * 背景（两案例同族行为两种结果 · 实证）：
 *   - task_1798201285815_37（凭据预置单）：worker 改了
 *     `src/stratix-gateway/service/task-execution.ts`（派单合同 allowedPaths **未列**），
 *     交付审计**静默通过**、任务 completed；
 *   - 对照 task_1798201245503_33（_17 R1）：worker 写 `scripts/tests/…`（同样不在合同）
 *     被审计判越界**拒收**。
 *
 * 分支差异的真实成因（读源码 + 两份交付工件实测，不是猜）：
 *   派单面（`src/stratix-gateway/mcp/tools/task.ts` 与 `pull.ts` 调
 *   `deriveDefaultWiringScopePaths`）把**组合根接线缺省白名单**（DEFAULT_WIRING_SCOPE_PATHS，
 *   8 条精确文件）**自动并进生效 allowedPaths**。`task-execution.ts` 恰在白名单里
 *   ⇒ 生效合同含它 ⇒ `auditTaskWriteScope` 不判越界；`scripts/tests/…` 不在白名单
 *   ⇒ 判越界。同一条规则、两种结果，**不是**随机。
 *
 * 缺口：审计面看得见生效 allowedPaths（含自动并进来的缺省条目），却**分不出哪几条是
 *   派单合同本体、哪几条是派单面自动并进来的** ⇒ 缺省白名单覆盖的路径在回执里无声混过
 *   （静默）。本文件把这一层变成**显式判定**：灰区路径（既不在 allowedPaths、
 *   也不在 forbiddenPaths）一律产出一条带理由的判定结果。
 *
 * 判定口径（三条，逐条可审计）：
 *   ① **合同内零变化**：被合同本体 allowedPaths 直接覆盖的路径**不产判定**（不多事、
 *     不改判定、不改审计形状）；
 *   ② **禁写面另有归属**：命中 forbiddenPaths 的路径**不产判定**（明令禁写 ⇒ 既有
 *     violations 判死面已给出明确结论，不重复记）；
 *   ③ **灰区一律有结论**：其余路径按覆盖来源给出显式判定 ——
 *      缺省接线白名单覆盖 ⇒ 显式放行（allowed / default_wiring_scope）；
 *      import 贯通面派生覆盖 ⇒ 显式放行（allowed / derived_scope，带派生依据）；
 *      无人覆盖 ⇒ 按既有口径判越界（rejected），或按既有单列口径留痕不判死（recorded）。
 *
 * why 落在 core/dispatch：本文件是**合同路径装配面**的唯一出处（缺省白名单也在这），
 *   判定要用的正是「白名单是哪几条 + 合同本体是哪几条」这同一份事实。
 */

export type TaskDeliveryScopeDecisionVerdict = 'allowed' | 'rejected' | 'recorded';

export type TaskDeliveryScopeDecisionBasis =
  /** 生效写域覆盖：组合根接线缺省白名单条目（派单面自动并入）。 */
  | 'default_wiring_scope'
  /** 生效写域覆盖：import 贯通面派生放行（附派生依据）。 */
  | 'derived_scope'
  /** 无任何放行口覆盖：合同外路径（既有口径判越界 / 单列留痕）。 */
  | 'out_of_contract';

/** 一条「合同外路径」的显式判定结果（审计回执的留痕单元）。 */
export interface TaskDeliveryScopeDecision {
  /** 被判定的路径（仓内相对路径）。 */
  readonly path: string;
  /** 判定结论：放行 / 判越界拒收 / 按既有口径单列留痕（不判死）。 */
  readonly verdict: TaskDeliveryScopeDecisionVerdict;
  /** 判定依据（结论的来源口径）。 */
  readonly basis: TaskDeliveryScopeDecisionBasis;
  /** 判定理由（人话，可直接读）。 */
  readonly reason: string;
}

/** import 贯通面派生放行的最小依据（结构形状与 app 层派生条目同形，core 不反向依赖 app）。 */
export interface TaskDeliveryDerivedScopeEvidence {
  readonly path: string;
  readonly importedBy: string;
  readonly specifier: string;
}

/** 缺省接线白名单条目集合（精确文件；归一后逐字比对）。 */
const WIRING_SCOPE_PREFIXES: ReadonlySet<string> = new Set(
  DEFAULT_WIRING_SCOPE_PATHS.map((entry) => normalizeScopePrefix(entry) ?? entry),
);

/**
 * 合同外路径的显式判定（纯函数、零 IO）。
 *
 * @param paths 送审路径集（审计面已剔除脚手架 / 预置目录等豁免项后的差量）
 * @param allowedPaths 合同 allowedPaths（**含派单面自动并入的缺省接线白名单条目**）
 * @param forbiddenPaths 合同 forbiddenPaths
 * @param derivedEntries import 贯通面派生放行条目（可空）
 * @param toleratedPaths 按既有口径单列留痕、不判死的路径（未跟踪腿 / 受保护路径升档）
 */
export function decideTaskDeliveryScope(input: {
  readonly paths: readonly string[];
  readonly allowedPaths: readonly string[];
  readonly forbiddenPaths: readonly string[];
  readonly derivedEntries?: readonly TaskDeliveryDerivedScopeEvidence[];
  readonly toleratedPaths?: readonly string[];
}): TaskDeliveryScopeDecision[] {
  const plainPrefixes: string[] = [];
  const wiringPrefixes: string[] = [];
  for (const raw of input.allowedPaths ?? []) {
    const prefix = normalizeScopePrefix(raw);
    if (prefix === null) continue; // 非法条目的裁决权在路径合法性门，不在这里抢先报
    if (WIRING_SCOPE_PREFIXES.has(prefix)) wiringPrefixes.push(prefix);
    else plainPrefixes.push(prefix);
  }
  const forbiddenPrefixes = (input.forbiddenPaths ?? [])
    .map(normalizeScopePrefix)
    .filter((prefix): prefix is string => prefix !== null);
  const derivedEntries = input.derivedEntries ?? [];
  const tolerated = new Set(input.toleratedPaths ?? []);

  const decisions: TaskDeliveryScopeDecision[] = [];
  for (const path of [...new Set(input.paths ?? [])].sort()) {
    // ② 禁写面另有归属：明令禁写的路径既有 violations 判死面已给结论，不重复记。
    if (forbiddenPrefixes.some((prefix) => scopePrefixCovers(prefix, path))) continue;
    // ① 合同内零变化：合同本体直接覆盖 ⇒ 不产判定（不judge、不改形状）。
    if (plainPrefixes.some((prefix) => scopePrefixCovers(prefix, path))) continue;

    const wiringCovered = wiringPrefixes.some((prefix) => scopePrefixCovers(prefix, path));
    const derived = derivedEntries.find((entry) => scopePrefixCovers(entry.path, path));
    if (wiringCovered) {
      decisions.push({
        path,
        verdict: 'allowed',
        basis: 'default_wiring_scope',
        reason: '生效写域覆盖：组合根接线缺省白名单条目（派单面自动并入；合同本体未明列时亦生效）',
      });
      continue;
    }
    if (derived) {
      decisions.push({
        path,
        verdict: 'allowed',
        basis: 'derived_scope',
        reason: `生效写域覆盖：import 贯通面派生放行（${derived.importedBy} 引出，import 说明符：${derived.specifier}）`,
      });
      continue;
    }
    const toleratedPath = tolerated.has(path);
    decisions.push({
      path,
      verdict: toleratedPath ? 'recorded' : 'rejected',
      basis: 'out_of_contract',
      reason: toleratedPath
        ? '合同外路径（既不在 allowedPaths 也不在 forbiddenPaths）：按既有口径单列留痕，不判死'
        : '合同外路径（既不在 allowedPaths 也不在 forbiddenPaths）：按既有口径判越界',
    });
  }
  return decisions;
}

/**
 * 派生「组合根接线」缺省写域条目（纯函数、幂等、forbidden 压制优先）。
 *
 * 返回**待追加**的缺省条目（不含显式条目本身）：调用方把它并进生效 allowed_paths。
 *
 * @param explicit 显式写范围清单（已归一或未归一都能判 —— 内部再归一一次）
 * @param forbidden 禁止写入清单
 */
export function deriveDefaultWiringScopePaths(
  explicit: readonly string[],
  forbidden: readonly string[],
): readonly string[] {
  const explicitPrefixes = explicit
    .map(normalizeScopePrefix)
    .filter((prefix): prefix is string => prefix !== null);
  const forbiddenPrefixes = forbidden
    .map(normalizeScopePrefix)
    .filter((prefix): prefix is string => prefix !== null);
  return DEFAULT_WIRING_SCOPE_PATHS.filter((candidate) => {
    // ① 幂等：显式清单已盖住这条 ⇒ 不重复追加（显式清单保序在先，缺的补在后面）。
    if (explicitPrefixes.some((prefix) => scopePrefixCovers(prefix, candidate))) return false;
    // ② forbidden 压制优先：forbidden 盖住这条（禁写目录含它）⇒ 不追加。
    if (forbiddenPrefixes.some((prefix) => scopePrefixCovers(prefix, candidate))) return false;
    // ②' forbidden 落在这条之内（禁写的正是这条文件）⇒ 不追加。
    if (forbiddenPrefixes.some((prefix) => scopePrefixCovers(candidate, prefix))) return false;
    return true;
  });
}

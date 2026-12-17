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
 */
export const DEFAULT_WIRING_SCOPE_PATHS: readonly string[] = [
  'src/app/main/main-entry.ts',            // 渲染进程组合根
  'src/electron/main.ts',                 // Electron 组合根
  'src/stratix-gateway/index.ts',         // 网关组合根
  'src/stratix-gateway/service/boot.ts',  // 服务启动接线
  'src/stratix-gateway/service/task-execution.ts', // 任务执行接线
  'src/stratix-gateway/mcp/registry.ts',  // MCP 工具注册
  'src/stratix-gateway/mcp/copilot.ts',   // 副驾工具白名单
  'src/stratix-gateway/mcp/types.ts',     // MCP 端口类型
  'src/stratix-gateway/mcp/tools/atlas.ts', // 副驾工具实现
];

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

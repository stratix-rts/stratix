/**
 * world 仓路径解析的**单一事实源**（@since task_1798158934073_6）。
 *
 * ============ why 抽这个模块 ============
 *   门禁侧（delivery-gate-service 的「门禁 env 自持」）早已在按
 *   `env → <仓>/stratix-world → <仓父目录>/stratix-world`（判据 = `src/hud` 在不在）解析
 *   STRATIX_WORLD_PATH 并注入门禁命令 env；本单要给 **worker 会话进程**注入同一个变量。
 *   两处必须用**同一把尺、同一解析源**——再抄一份字面量，明天两边口径必然漂移。
 *
 *   why 不直接从 delivery-gate-service import：那个文件 import 了 task-workspace-lifecycle-node，
 *   而 lifecycle-node 恰恰是 worker 侧的注入实现方 ⇒ 反向 import 成环。抽成叶子模块
 *   （只依赖 fs / path，零仓内依赖）⇒ 门禁与 worker 各自从这里拿同一份实现，无环。
 *
 * ============ 解析口径（与门禁现行为逐字一致，从 delivery-gate-service 搬迁而来）============
 *   ① 显式配置优先：`worldPath` 非空字符串 = 覆盖（**不探测、也不校验存在** —— 路径写错时
 *      照实红，不拿别的仓顶替）；null / 空串 = 关闭（即便回退链命中也不注入）；
 *   ② 否则按 env → `<仓>/stratix-world` → `<仓父目录>/stratix-world` 顺序探测
 *      （对每个仓根候选依次探两处），命中（是 world 仓，见 {@link isWorldRepo}）即返回；
 *   ③ 探测不中 ⇒ 返回 null ⇒ 调用方不注入 ⇒ env 与今天逐字一致（零回退、不掩盖真红）。
 *
 * 同一把尺旁证：`scripts/sync-dev-fallback.mjs` 的 `resolveWorldRoot` 判的也是
 *   `src/hud` 在不在 + 同一条回退链。
 */

import { existsSync, statSync } from 'fs';
import * as path from 'path';

/** world 仓路径的环境变量键名（**键名与现行内联口径一致**）：合同里手写的
 *   `STRATIX_WORLD_PATH=<对端仓>`、scripts/sync-dev-fallback.mjs 读的是同一个键，
 *   门禁注入的就是它 ⇒ 门禁命令与合同内联拿到的是同一份口径。 */
export const WORLD_PATH_ENV_VAR = 'STRATIX_WORLD_PATH';

/** world 仓的**判定标记**（目录里得有这一层才算数）。
 * why 不用「目录存在」当判据：本仓里 `stratix-world` 是一个**未初始化的 gitlink**
 *   （mode 160000、仓内没有 .gitmodules 映射）⇒ 检出后它在工作树里是个**空目录**。
 *   只判「目录存在」会把那个空壳当命中 ⇒ 注入进去的路径没有 World 面 ⇒
 *   sync-dev-fallback 照样报「找不到 stratix-world 仓」⇒ 门禁照红（等于没修）。
 *   同一把尺：scripts/sync-dev-fallback.mjs 的 resolveWorldRoot 也是判 `src/hud` 在不在。 */
export const WORLD_MARKER_DIR = path.join('src', 'hud');

/** world 路径的解析输入（显式配置 + env 取值来源 + 回退链的仓根候选）。 */
export interface GateWorldPathOptions {
  /** env 取值来源（缺省 `process.env`）。 */
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** 显式配置：非空字符串 = 覆盖（不探测）；null / 空串 = 关闭（不注入）；缺省 = 走回退链探测。 */
  readonly worldPath?: string | null;
  /** 回退链的「仓根」候选（按序）：每个仓根探 `<root>/stratix-world` → `<root>/../stratix-world`。 */
  readonly repoRoots?: readonly string[];
}

/** 这个候选是不是一个 world 仓（目录存在 + 标记层在；见 {@link WORLD_MARKER_DIR} 的 why）。 */
export function isWorldRepo(candidate: string): boolean {
  try {
    if (!existsSync(path.join(candidate, WORLD_MARKER_DIR))) return false;
    return statSync(candidate).isDirectory();
  } catch {
    return false;
  }
}

/**
 * 解析 world 仓路径（门禁与 worker 会话**共用**的同一把尺）。
 *
 * 门禁侧的消费名是历史名 {@link resolveGateWorldPath}（delivery-gate-service 再导出时保留
 * 该别名，消费方 import 路径与语义不变）；worker 侧按 mission 措辞用 {@link resolveWorldPath}。
 */
export function resolveWorldPath(options: GateWorldPathOptions): string | null {
  const explicit = options.worldPath;
  if (explicit !== undefined) {
    const trimmed = explicit === null ? '' : explicit.trim();
    if (trimmed === '') return null;
    return path.resolve(trimmed);
  }
  const source = options.env ?? process.env;
  const candidates: string[] = [];
  const fromEnv = source[WORLD_PATH_ENV_VAR];
  if (typeof fromEnv === 'string' && fromEnv.trim() !== '') candidates.push(fromEnv.trim());
  for (const root of options.repoRoots ?? []) {
    if (typeof root !== 'string' || root.trim() === '') continue;
    candidates.push(path.join(root, 'stratix-world'));
    candidates.push(path.join(path.dirname(root), 'stratix-world'));
  }
  for (const candidate of candidates) {
    if (isWorldRepo(candidate)) return path.resolve(candidate);
  }
  return null;
}

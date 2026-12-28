/**
 * world 仓路径解析的**单一事实源**（@since task_1798158934073_6；订阅形态 @since task_1798448643902_1）。
 *
 * ============ 口径（契约 docs/design/world-subscription-contract.md §5）============
 *   服务不依赖 world、world 依赖服务（owner 2026-12-28）：主仓**不探 world 仓、不读宿主 env**，
 *   只读 world 发布到约定位置的 manifest（./world-manifest.ts）——
 *   ① 显式配置优先：`worldPath` 非空字符串 = 覆盖（**不探测、也不校验存在** —— 路径写错时
 *      照实红，不拿别的仓顶替）；null / 空串 = 关闭（即便 manifest 在也不消费）；
 *   ② 否则按序查槽读 manifest（`<dataDir>/.stratix/world-manifest.json` → `<repoRoot>/.stratix/…`），
 *      第一份合法的 manifest 胜出，取其 `world.root`，并按 `src/hud` 标记层再核一遍；
 *   ③ 没有可消费的 manifest / 标记层不在 ⇒ 返回 null ⇒ 调用方「跳过」（= 「world 不可达」档）。
 *
 * ============ 旧形态（env reach-in）已拆除 ============
 *   过去这里是 `env STRATIX_WORLD_PATH → <仓>/stratix-world → <仓父目录>/stratix-world`：
 *   服务自己去邻居目录找 world 仓、靠宿主 env 指路 —— shell 没设 env 守卫就红（2026-12-28 实证）。
 *   `{@link WORLD_PATH_ENV_VAR}` 现在**只是服务 → 脚本的契约传递键**（契约 §6）：服务只写不读。
 *
 * ============ 为什么叶子模块、零仓内依赖（门禁与 worker 共用）============
 *   门禁侧（delivery-gate-service 的「门禁 env 自持」）与 worker 侧（task-workspace-lifecycle-node
 *   经任务执行环境注入）必须用**同一把尺、同一解析源**；而 delivery-gate-service import 了
 *   lifecycle-node ⇒ 不能反向 import。这里只依赖 fs / path + ./world-manifest（同为叶子）⇒ 无环。
 */

import { existsSync, statSync } from 'fs';
import * as path from 'path';

import { readWorldManifest, WORLD_MANIFEST_RELATIVE } from './world-manifest';

/**
 * 契约传递键（**键名沿用，语义已变**，契约 §6）：服务把从 manifest 解出的 world 根**写**进
 * 门禁命令 / 验收命令 / worker 会话的 env，交给 `scripts/sync-dev-fallback.mjs` 这类收不了 argv 的
 * npm pre-hook 脚本。**服务侧不读这个键**（resolveWorldPath 已无 env 分支）；合同逐条内联它已作废。
 */
export const WORLD_PATH_ENV_VAR = 'STRATIX_WORLD_PATH';

/** world 仓的**判定标记**（目录里得有这一层才算数）。
 * why 不用「目录存在」当判据：本仓里 `stratix-world` 是一个**未初始化的 gitlink**
 *   （mode 160000、仓内没有 .gitmodules 映射）⇒ 检出后它在工作树里是个**空目录**。
 *   只判「目录存在」会把那个空壳当命中 ⇒ 注入进去的路径没有 World 面 ⇒ 门禁照红（等于没修）。 */
export const WORLD_MARKER_DIR = path.join('src', 'hud');

/** world 路径的解析输入（显式配置 + manifest 查槽的基目录）。 */
export interface GateWorldPathOptions {
  /** 运行时订阅槽的基目录（服务数据目录；契约 §2 ①）：探 `<dataDir>/${WORLD_MANIFEST_RELATIVE}。 */
  readonly dataDir?: string;
  /** 开发期订阅槽的基目录候选（按序；契约 §2 ②）：任务工作区目录 / 检出根。**不再探邻居目录里的 world 仓。 */
  readonly repoRoots?: readonly string[];
  /** 显式 manifest 路径（契约 §2 ③）：给了只读这一份，不探 ①②。 */
  readonly manifestPath?: string;
  /** 显式配置：非空字符串 = 覆盖（不探测）；null / 空串 = 关闭（不消费 manifest）；缺省 = 查槽。 */
  readonly worldPath?: string | null;
  /** 日志口（只记「跳过 / 无效」事实，不回显 env 值）。 */
  readonly logger?: (line: string) => void;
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
  const log = options.logger ?? (() => undefined);
  const read = readWorldManifest({
    ...(options.manifestPath !== undefined ? { manifestPath: options.manifestPath } : {}),
    manifestDirs: [
      ...(options.dataDir !== undefined && options.dataDir.trim() !== '' ? [options.dataDir] : []),
      ...(options.repoRoots ?? []).filter((root) => typeof root === 'string' && root.trim() !== ''),
    ],
    logger: log,
  });
  if (read.status !== 'consumed') return null; // 无 manifest / 无效 / health=failed ⇒ 跳过
  const root = path.resolve(read.manifest.worldRoot);
  if (!isWorldRepo(root)) {
    log(`[world-path] manifest 指向的 world 根未过标记层校验（${WORLD_MARKER_DIR} 不在），按「world 不可达」跳过：${read.manifest.manifestPath}`);
    return null;
  }
  return root;
}

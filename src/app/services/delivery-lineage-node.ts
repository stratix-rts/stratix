/**
 * 文件职责：**交付血统探针的 Node 实现**（@since task_1797175679268_3）——
 *   把 core/needs-you/delivery-lineage.ts 的可注入探针（DeliveryLineageProbe）落到真 git 上：
 *   `git merge-base --is-ancestor <head> <base>`，退出码 0 = 已并回 / 1 = 未并回 / 其它 = 判不了。
 *
 * 口径照抄 app/services/task-service.ts 的 `createGitDeliveryLineageProbe`（禁改参照，
 * mission_1797133068050_9）—— 同一套 spawnSync + 超时 + 正结论缓存：
 *   - **只读**：merge-base 不写仓、不建引用、不碰工作区（纯问询）；
 *   - **超时**：git 卡死（网络半挂的远端 / 文件锁）不能拖住读口 —— 超时 = 判不了；
 *   - **正结论缓存**：master 只会往前走 ⇒ 「是祖先」单调有效，缓存省掉重复 git 调用；
 *     「不是祖先」会随后变真（父会话合并之后），**不缓存**，每次重判；
 *   - **判不了不猜**：git 不在 / 不在仓里 / 基线或提交不存在（退出码 128 等）⇒ null，
 *     由 core 的纯函数落成 unknown。
 *
 * 为什么不用 task-service 那一份：它把基线钉死在 `origin/master`（关单守门自己的口径），
 * 而交付读口要按**每条任务自己的基线**判（信封 workspace.baseCommit）—— 同一套退出码口径，
 * 基线参数化，互不引用、互不改动。
 *
 * 禁止事项：只读判定 —— 不 checkout、不 merge、不 push、不改引用；本文件是 **Node 侧模块**
 * （与 task-delivery-node / integration-pipeline-node 同族，静态 import child_process），
 * 不进渲染 bundle；渲染等没有 child_process 的宿主不引它 —— 探针缺省恒判不了，不抛。
 */

import { spawnSync } from 'child_process';

import type { DeliveryLineageProbe } from '../../core/needs-you';

/** 单次 git 调用的超时（毫秒）—— 与 task-service 的 DELIVERY_LINEAGE_GIT_TIMEOUT_MS 同值。 */
export const DELIVERY_LINEAGE_GIT_TIMEOUT_MS = 5_000;

/** git 探针的一次运行结果（只要状态码与 stderr；状态 null = 没跑成）。 */
export interface GitLineageRunResult {
  readonly status: number | null;
  readonly stderr: string;
}

/**
 * 可注入的 git 运行口（与 task-service 的 runGitForLineage 同形状）：真跑一次 git。
 * 生产实现用 child_process.spawnSync（本文件底部）；测试注入替身，不碰真仓。
 */
export type GitLineageRunner = (args: readonly string[], cwd: string) => GitLineageRunResult;

/** 创建选项。 */
export interface DeliveryLineageNodeOptions {
  /** git 在哪个仓里跑；缺省 = 本进程 cwd（渲染层拿不到 ⇒ 判不了）。 */
  readonly cwd?: () => string | undefined;
  /** git 运行口；缺省 = spawnSync 真跑。 */
  readonly runGit?: GitLineageRunner;
  /** 探针判不了时的一句日志（缺省静默）。 */
  readonly logger?: (message: string) => void;
}

/** 进程 cwd（渲染层没有 ⇒ undefined）。 */
function processCwd(): string | undefined {
  return typeof process !== 'undefined' && typeof process.cwd === 'function' ? process.cwd() : undefined;
}

/** 默认 git 运行口：真跑一次 git（spawnSync 抛错 ⇒ 判不了）。 */
function defaultGitRunner(args: readonly string[], cwd: string): GitLineageRunResult {
  try {
    const result = spawnSync('git', [...args], {
      cwd,
      timeout: DELIVERY_LINEAGE_GIT_TIMEOUT_MS,
      encoding: 'utf8',
      windowsHide: true,
    });
    return { status: result.status ?? null, stderr: result.stderr ?? '' };
  } catch (error) {
    return { status: null, stderr: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * 创建交付血统探针（Node 实现）：`(head, base) => true | false | null`。
 *
 * @example
 * ```ts
 * const probe = createGitDeliveryLineageProbeNode({ cwd: () => repoDir });
 * probe('abc1234', 'def5678'); // true / false / null
 * ```
 */
export function createGitDeliveryLineageProbeNode(options: DeliveryLineageNodeOptions = {}): DeliveryLineageProbe {
  const logger = options.logger ?? ((): void => { /* 缺省静默 */ });
  const runGit = options.runGit ?? defaultGitRunner;
  // 正结论（已并回）单调有效 —— master 只往前走；键 = `${head}→${base}`（不同基线各判各的）。
  const ancestors = new Set<string>();
  return (head: string, base: string): boolean | null => {
    const headKey = head.trim();
    const baseKey = base.trim();
    if (headKey.length === 0 || baseKey.length === 0) return null;
    if (ancestors.has(`${headKey}→${baseKey}`)) return true;
    const cwd = options.cwd?.() ?? processCwd();
    if (!cwd) {
      logger('[delivery-lineage] 血统探针判不了：拿不到仓库目录');
      return null;
    }
    const result = runGit(['merge-base', '--is-ancestor', headKey, baseKey], cwd);
    if (result.status === 0) {
      ancestors.add(`${headKey}→${baseKey}`);
      return true;
    }
    if (result.status === 1) return false;
    logger(
      `[delivery-lineage] 血统探针判不了（head ${headKey} / base ${baseKey}）：git merge-base 判不了` +
        `（${result.stderr.trim() || '未知原因'}）—— 基线或提交不可达 / git 不可用 / 超时，不猜`
    );
    return null;
  };
}

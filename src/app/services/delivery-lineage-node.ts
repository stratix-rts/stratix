/**
 * 文件职责：**交付血统探针的 Node 实现**（@since task_1797175679268_3；
 *   口径修正 @since task_1797202141806_16，R3 复刻 @since task_1797205767669_33）——
 *   把 core/needs-you/delivery-lineage.ts 的可注入探针（DeliveryLineageProbe）落到真 git 上：
 *   `git merge-base --is-ancestor <head> <当前基线 origin/master>`，
 *   退出码 0 = 已并回 / 1 = 未并回 / 其它 = 判不了。
 *
 * **口径修正（判据方向反了，task_1797202141806_16；R3 复刻 task_1797205767669_33）**：旧实现拿**每条交付自己的分叉点**
 *   （信封 `workspace.baseCommit`）当基线跑 `--is-ancestor <head> <baseCommit>`。交付分支是从那个
 *   分叉点长出来的 ⇒ head 按构造恒是它的**后代** ⇒ 该命令对任何有提交的交付**恒为假**
 *   ⇒ 已并回 master 的交付全被误报成「未并回」（2026-12-14 实测：最近 60 条真机交付里 33 条被误报）。
 *   正确的判法与同库先例 app/services/task-service.ts 的 `createGitDeliveryLineageProbe`
 *   （禁改参照，mission_1797133068050_9）**同款**：判「已并回」= 交付 head 是不是**当前基线**
 *   （origin/master）的祖先 —— 并回 master 的 head 就在 master 的血统里。
 *
 * why 端口仍是双参：core 的 `DeliveryLineageProbe` 契约是 `(head, base)`
 *   （core/needs-you/delivery-lineage.ts，禁改）⇒ 本实现照契约收下第二个入参，但**判定目标不再取它**
 *   —— 它是交付时的分叉点，拿它当基线就是上面那个恒假 bug。
 *
 * 其余纪律照旧（与 task-service 那份同一套 spawnSync + 超时 + 正结论缓存）：
 *   - **只读**：merge-base 不写仓、不建引用、不碰工作区（纯问询）；
 *   - **超时**：git 卡死（网络半挂的远端 / 文件锁）不能拖住读口 —— 超时 = 判不了；
 *   - **正结论缓存**：当前基线只会往前走 ⇒ 「是祖先」单调有效，缓存省掉重复 git 调用；
 *     「不是祖先」会随后变真（父会话合并之后），**不缓存**，每次重判；
 *   - **判不了不猜**：git 不在 / 不在仓里 / 基线或提交不可达（退出码 128 等）⇒ null，
 *     由 core 的纯函数落成 unknown。
 *
 * 禁止事项：只读判定 —— 不 checkout、不 merge、不 push、不改引用；本文件是 **Node 侧模块**
 * （与 task-delivery-node / integration-pipeline-node 同族，静态 import child_process），
 * 不进渲染 bundle；渲染等没有 child_process 的宿主不引它 —— 探针缺省恒判不了，不抛。
 */

import { spawnSync } from 'child_process';

import type { DeliveryLineageProbe } from '../../core/needs-you';

/** 单次 git 调用的超时（毫秒）—— 与 task-service 的 DELIVERY_LINEAGE_GIT_TIMEOUT_MS 同值。 */
export const DELIVERY_LINEAGE_GIT_TIMEOUT_MS = 5_000;

/**
 * 判「已并回」对照的**当前基线**引用（服务侧口径）—— 与 task-service 的 createGitDeliveryLineageProbe
 * 同款（那边也钉 `origin/master`）。为什么不用信封 `workspace.baseCommit`（每条交付自己的分叉点）：
 * 交付分支从分叉点长出，head 恒是它的后代，拿分叉点当基线 ⇒ 判据恒假（见文件头口径修正段）。
 */
export const DELIVERY_LINEAGE_BASELINE_REF = 'origin/master';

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
  /**
   * 判「已并回」对照的当前基线引用（缺省 `origin/master`）。
   * 生产走缺省（与 task-service 同款）；测试替身可指向临时仓的 `master`。
   */
  readonly baselineRef?: string;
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
 * 判据：**head 是否当前基线（`origin/master`）的祖先** —— true = 已并回 / false = 未并回 /
 * null = 判不了（不猜）。第二个入参 `base` 是 core 的 `DeliveryLineageProbe` 契约带来的
 * （信封里的交付时分叉点），**不参与判定**：拿它当基线会让判据恒假（见文件头口径修正段）。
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
  const baselineRef = (options.baselineRef ?? DELIVERY_LINEAGE_BASELINE_REF).trim();
  // 正结论（已并回）单调有效 —— 当前基线只往前走；键 = `${head}→${baselineRef}`。
  const ancestors = new Set<string>();
  return (head: string, _deliveryBase: string): boolean | null => {
    const headKey = head.trim();
    if (headKey.length === 0 || baselineRef.length === 0) return null;
    const key = `${headKey}→${baselineRef}`;
    if (ancestors.has(key)) return true;
    const cwd = options.cwd?.() ?? processCwd();
    if (!cwd) {
      logger('[delivery-lineage] 血统探针判不了：拿不到仓库目录');
      return null;
    }
    const result = runGit(['merge-base', '--is-ancestor', headKey, baselineRef], cwd);
    if (result.status === 0) {
      ancestors.add(key);
      return true;
    }
    if (result.status === 1) return false;
    logger(
      `[delivery-lineage] 血统探针判不了（head ${headKey}）：git merge-base 判不了` +
        `（${result.stderr.trim() || '未知原因'}）—— 当前基线 ${baselineRef} 或提交不可达 / git 不可用 / 超时，不猜`
    );
    return null;
  };
}

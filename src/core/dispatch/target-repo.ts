/**
 * 文件职责：**派单 target_repo 词表 + 各承接线的 git 事实**（判据单源 · @since task_1798415991026_31）。
 *
 * 背景：`target_repo` 此前只有 `server | world` 两值（两份仓，各自一份检出）。docs 线是**第三种形态**
 *   —— **同仓分支线**：`docs/product-atlas` 分支（文档线长期分支，不并回 master；检出
 *   `/home/hotjp/Work/stratix-docs` 是主仓的 linked worktree，共用同一个 `.git`）。文档单的 worktree
 *   从该分支 tip 拉起、交付并回该分支、血统按该分支判 —— 派单面 / 归属判定 / 血统探针 / 合并落盘侧
 *   要的是**同一组名字**（分支名、基点、远端基线、检出 env），抄两遍就会漂。
 *
 * why 住 core：消费方跨三层 —— 受理面（stratix-gateway/mcp/tools/task.ts）、归属判定
 *   （stratix-gateway/service/repo-ownership.ts）、血统探针（app/services/task-service.ts /
 *   delivery-lineage-node.ts）、合并落盘侧（stratix-gateway/service/delivery-merge-node.ts）。
 *   app 层不能反向依赖 gateway 层 ⇒ 单源只能落在两层都 import 得到的 core（零 IO：纯常量 + 纯函数）。
 *   上层按 core/dispatch 纪律只认 `core/dispatch` 出口（index.ts 再导出）。
 *
 * 与 world 线的差异（照抄结构时的最小改动模板，别把两线的差异抹平）：
 *   - world = **另一份仓**：派单根靠 projectRegistry 直登的检出路径，归属靠拆仓清单的 ownership 词；
 *   - docs  = **同仓分支**：派单根就是主仓（linked worktree 共用 `.git`，`docs/product-atlas` 引用直接可达），
 *     基点必须钉到该分支（缺省 HEAD 是 master 系的 ⇒ 不钉就把文档单切在代码基线上），
 *     归属靠「拆仓清单列到的都是代码面 ⇒ 文档线一条不受理」的否定判据（清单本身没有 docs 词）。
 *
 * 禁止事项：
 *   1. 不在本文件做 IO（env / fs / git 全在消费方）—— core 零 IO 铁律；
 *   2. 不新增 target_repo 取值而不同步 repo-ownership.ts 的 `TARGET_REPO_OWNERSHIP` / `TARGET_REPO_LABELS`
 *      —— `Record<TargetRepo, …>` 会把漏键钉成编译错，这是故意的；
 *   3. 不把 `origin/docs/product-atlas` 改成本地分支当血统基线 —— 与 `origin/master` 同宽：
 *      推上远端之后结论才翻（本地领先远端时不算并回）。
 */

/** 派单合同的 target_repo 词表（线上键 workspace.target_repo；顺序 = schema enum 顺序）。 */
export const TARGET_REPO_VALUES = ['server', 'world', 'docs'] as const;
export type TargetRepo = (typeof TARGET_REPO_VALUES)[number];

/** docs 线（文档长期分支）的分支名 —— 派单基点 / 合并落点 / 血统基线共用这一个名字。 */
export const DOCS_LINE_BRANCH = 'docs/product-atlas';

/**
 * docs 线派单的 **MCP 侧缺省基点**：本地分支 tip（照 SPEC「从 docs/product-atlas tip 拉分支」）。
 * 调用方显式给了 `workspace.base_ref` ⇒ 调用方赢（派单脚本按自己的口径传 `origin/...`，见
 * scripts/stratix-dispatch.py）；只有**没给**才落这里 —— 缺省 server 单的基点语义（HEAD）一字不动。
 */
export const DOCS_LINE_BASE_REF = DOCS_LINE_BRANCH;

/** 主仓交付血统对照的**当前基线**（服务侧探针口径：推上远端才算并回）。 */
export const DELIVERY_LINEAGE_MASTER_REF = 'origin/master';

/** docs 线交付血统对照的**远端基线**（与 origin/master 同宽）。 */
export const DOCS_LINE_LINEAGE_REF = `origin/${DOCS_LINE_BRANCH}`;

/**
 * 交付血统基线表（**判据单源**）：一条交付 head 是**任一**基线的祖先 ⇒ 已并回它那条线。
 * 顺序即探针问询顺序（主仓在前：绝大多数交付在 master 血统上，首个命中即返回，少跑一次 git）。
 * docs 线排在后面的另一个理由：`origin/docs/product-atlas` 不存在的部署（没配 docs 线的机器）
 * 对第二条探针只会拿到「判不了」，不影响到第一条的结论。
 */
export const DELIVERY_LINEAGE_BASELINE_REFS: readonly string[] = Object.freeze([
  DELIVERY_LINEAGE_MASTER_REF,
  DOCS_LINE_LINEAGE_REF,
]);

/** docs 线检出路径的 env 覆盖键（部署侧指路，trim 后非空才生效）。键名风格沿自 world 线旧键
 *  STRATIX_WORLD_PATH —— 注意 world 线已改订阅 manifest、服务侧不再读 env（docs/design/world-subscription-contract.md §6）；
 *  docs 线仍走 env 是本线现行口径，不在那次改造范围内。 */
export const DOCS_LINE_CHECKOUT_ENV = 'STRATIX_DOCS_PATH';

/** 值是不是 target_repo 词表里的一个（schema 门之外的消费方做形状判用）。 */
export function isTargetRepoValue(value: unknown): value is TargetRepo {
  return typeof value === 'string' && (TARGET_REPO_VALUES as readonly string[]).includes(value);
}

/**
 * 按 target_repo 给出 **MCP 侧缺省基点**：docs ⇒ `docs/product-atlas`；其余 ⇒ undefined
 * （= 既有口径不动：server / world 单的基点仍由 `workspace.base_ref ?? 'HEAD'` 决定）。
 *
 * @param targetRepo 派单面声明的目标仓；undefined = 缺省（server 语义）。
 * @param explicitBaseRef 调用方显式给的 `workspace.base_ref`（给了就赢，不再落缺省）。
 */
export function defaultBaseRefForTargetRepo(
  targetRepo: TargetRepo | undefined,
  explicitBaseRef: string | undefined
): string | undefined {
  if (explicitBaseRef !== undefined) return explicitBaseRef;
  if (targetRepo === 'docs') return DOCS_LINE_BASE_REF;
  return undefined;
}

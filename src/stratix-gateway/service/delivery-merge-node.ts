/**
 * 文件职责：`stratix_delivery_merge` 的落盘侧 Node 实现 —— 对交付分支跑 `git merge --no-ff`
 *   与已并回基线的只读判定（`git merge-base --is-ancestor`），被 MCP 工具层经
 *   `host.mergeDelivery` 端口调用（@since task_1797327504494_37 · v1.64）。
 * 输入：交付分支与基线提交（来自任务信封的 workspace 段）、调用方自称（driver 身份）、
 *   （可选）review_override 的复核证据（只留痕、不改任何判定）。
 * 输出：合并回执（结局 / 合并提交 / 分支 / 现场）；失败 = 结构化回执（outcome: 'failed'），
 *   **不清洗现场** —— MCP 工具层据此转 illegal_transition（failed_is_truth），现场留给人工接手。
 * 禁止事项：
 *   1. **只认 tracked 改动挡合并**（口径修正 task_1797487274042_3）—— `git status --porcelain`
 *      输出里**只有非 `??` 行**（tracked 的修改 / 删除 / 暂存）算 dirty，停手返回 dirty_tree；
 *      纯 `??` 未跟踪文件不停手 —— 它们不是任何任务的 tracked 交付（2026-12-17 实证：
 *      task_1797485592603_16 的 verify:python-selftests 往仓库树写未跟踪运行产物
 *      reports/release-acceptance/python-selftests-*.json|md，旧口径把全量输出当 dirty ⇒
 *      交付登记被 dirty_tree 拒收，交付与编组被迫脱钩）。放行 `??` 是安全的：git merge 真要
 *      覆盖某个未跟踪文件时会自然报错走 failed（failed_is_truth，现场保留），无需在此预掩码。
 *      有 tracked 未提交改动就停手，绝不 stash / checkout / reset（那是把别人的现场当成自己的现场改）；
 *   2. 只写 `git merge`、只读 `git status` / `git merge-base` / `git rev-parse` ——
 *      不 push、不改引用、不重写历史、不动工作区登记处；
 *   3. 沿用 wip-touched-files.ts 的探针纪律：spawnSync + 超时 + windowsHide + utf8，
 *      超时 / 不在 / 抛错统一落 `{ status: null, ... }`（判不了 ≠ 判没了，不猜）；
 *   4. 合并失败的现场（冲突 / 未合并路径）**原样保留** —— 调用方把失败转成回执，人再来接手；
 *      自动回滚合并是静默改历史，不做（failed_is_truth）；
 *   5. 本文件**不写审计**（探针零职责混杂）—— 审计账本（delivery-merges-audit.jsonl）
 *      由 MCP 工具层照 governance.ts 的 discard 审计同一套纪律记（账本先写、审计 append-only）；
 *   6. **HEAD 不在分支上（detached）⇒ 拒绝合并**（@since task_1797523891956_9）——
 *      `git merge --no-ff` 落在游离头上会产出一个**没有任何引用指向**的提交（发版部署把项目根
 *      置于 detached HEAD 是有意行为，实证 2026-12-18 00:07：回执 outcome=merged、审计记 merged，
 *      但 master/origin 一动不动 —— 照回执当「已并回」就静默丢交付）。所以先判分支态：
 *      `git symbolic-ref -q HEAD` 退出码 1 = 游离头 ⇒ 直接 failed（死因写明 detached at <sha>），
 *      不产提交、不清洗现场；
 *   7. **同树幂等**（@since task_1797523891956_9）—— 交付头提交（信封 workspace.headCommit，
 *      缺省退回分支自身）的树与当前 HEAD 树**完全一致** ⇒ 已经并回去了（内容早在基线里，
 *      只是提交历史不同 —— 实证里那份交付早已由另一个 commit 上了 master），返回 already_merged，
 *      不再产一个同树的空合并提交。
 *   8. **开发检出的回落根**（@since task_1797783090699_42 · mission_1797782119156_51 缺口）——
 *      主根 detached 时，**配了回落根**（`fallbackCwd`）且回落检出可用（git 仓 + HEAD 在分支上）
 *      ⇒ 在回落检出里执行**同一套**守卫与 no-ff 合并流（守卫语义一条不松：dirty 只认 tracked、
 *      同树幂等、失败不清洗现场、本文件不写审计）；回执 `scene` 写实际合并根（回落检出），
 *      `detail` 写「主根 detached at <sha> → 回落 <开发检出>」。**没配回落根 ⇒ 行为照旧拒绝**
 *      （上面第 6 条逐字不变，不静默放宽）；配了但回落检出不可用（不在分支上 / 判不了）
 *      ⇒ 同样 failed，死因写明回落检出的毛病 —— 回落是配置说了算的正门，不是猜出来的旁门。
 *   9. **幂等门先走 + 拒收信封带修复线索**（@since task_1798154863587_1）—— 主根 detached
 *      且**没配回落根**时，先问幂等再拒（幂等判定零副作用，先问幂等不放松任何守卫）：
 *      completed 已并回的交付（merge-base 祖先 / 同树）照样拿 `already_merged` 幂等回执，
 *      不再被门零拦死在幂等门前面（实证 2026-12-25 06:4x：completed 交付在门零被拒、
 *      幂等门走不到 ⇒ 收割死锁，父会话被迫做三步引用手术）。真未并回才拒 —— 此时门零
 *      拒收信封写明「回落根未配置（STRATIX_DELIVERY_MERGE_DEV_CHECKOUT）」与一行修复
 *      指引（设变量后重启走回落正门，或人工并回），不再只甩一句 detached at <sha>。
 *  10. **docs 线交付路由**（@since task_1798415991026_31）—— 文档线的交付分支从 `docs/product-atlas`
 *      长出，并回目标是**那条线**而不是 master。识别靠 **git 事实**（不看声明、不猜）：
 *      信封 `baseCommit`（交付分叉点）是 `origin/docs/product-atlas` 的祖先 **且不是** `origin/master`
 *      的祖先 ⇒ 这条交付只能来自 docs 线 worktree（两条线自分叉点 c2ae86bd 后互不包含）。识别成立 ⇒
 *      **绝不在主根里 merge**（把文档线的整条分叉并进 master 就是落错仓的事故本身）：
 *      ① 配了 docs 检出（`docsCwd`，组合根经 docs-line-path 解析）且其 HEAD 在 `docs/product-atlas` 上
 *         ⇒ 在该检出里跑**同一套**守卫 + no-ff 合并流（mergeIn，不存在第二把尺子），回执 scene 写实际合并根；
 *      ② 没配 docs 检出 / 检出不在那条分支上 ⇒ 先问幂等（交付头已在 docs/product-atlas 血统上 ⇒
 *         `already_merged`），真未并回才 failed，死因写明 STRATIX_DOCS_PATH 与人工并回指引。
 *      识别的任一探针判不了（基线引用缺失 / git 不可用）⇒ 按「不是 docs 线」落回既有路径（与引入前逐字同行为）。
 *  11. **交付线声明优先 + merge-base 识别修正**（@since task_1798427409286_5）——
 *      ① probeDeliveryLine 的 docs 识别改用 **merge-base 语义**：派单侧记录的 baseCommit 是**检出
 *         HEAD**（派单基点），不是理想的「分叉点」形态 —— 基点钉在 docs 线上另一条任务分支头
 *         （**领先于** origin/docs/product-atlas）时，旧的单向 is-ancestor 判「基点不是 docs 基线
 *         的祖先」⇒ 误判 main ⇒ 主根合并尝试（实证 2026-12-28 上午 docs 冒烟 task_1798423056591_25：
 *         被 detached 护栏拦住未污染，但路由已错）。新问法「基点与 docs 基线的 merge-base 落在哪条
 *         线上」对领先 / 落后 / 分叉三种形态都答对。
 *      ② 派单面显式声明（`workspace.target_repo`，经 `MergeDeliveryInput.targetRepo` 或
 *         `options.declaredTargetRepo` 钩子进来）**优先于 git 事实探测**：声明 docs ⇒ 照文档线
 *         处置；声明 server / world ⇒ 照主线路径；探测与声明冲突 ⇒ console.warn 留痕一行 + 回执
 *         detail 点明（不静默）。没声明 ⇒ 识别照 git 事实（第 10 条既有语义逐字不变）。
 *      生产接线缺口（如实记录，不假装已通）：`workspace.target_repo` 目前只在派单回执回显、
 *         未落任务记录；MCP 工具层（stratix_delivery_merge → mergePort）也尚未透传 targetRepo ——
 *         mcp/** 与组合根是另一在途任务的写域，本单只落**落盘侧**（判定 + 声明通道 + 测试），
 *         接线由后续单补（组合根传 declaredTargetRepo 钩子即可，落盘侧零改动）。
 *
 *  12. **登记头 ↔ 分支 tip 一致性闸**（@since task_1798616313701_50）—— 并回的那份东西必须
 *      **恰好**是复核 / 登记过的那份（信封 workspace.headCommit vs 并回落点里交付分支
 *      `refs/heads/<branch>` 的 tip）：实证 task_1798598851410_1（登记 head=0a334e6a、分支
 *      tip=63e5abc2，tip 独含正式报告与 L0/L3 原始产物）—— 只看登记头的闸会**漏掉正式交付**
 *      （`git merge --no-ff <branch>` 并的是 **tip** = 没过复核 / 门禁 / 写范围审计的提交），
 *      而台账与复核证据记的却是登记头。分叉 ⇒ 拒绝并回（**零 git 副作用**：不产提交、不改引用、
 *      不动工作树、不动台账）；**不自动采纳未过门的 tip**（处置权在人 / 父会话）。
 *      闸位：门三之后、窄门与 merge 之前 ⇒ dirty_tree / already_merged 两路既有形态逐字不变。
 *      判定只有一份（@stratix-rts/task-engine 的 `judgeDeliveryHeadTip` —— 纯件，零 IO）；
 *      git 探测留在本层（gateway 组合根），运行时**不调用 LRA**（差异统计只读）。
 *
 *  13. **「已并回」的比较对象 = 并回落点当前 HEAD**（@since task_1798618741865_69 · R2）——
 *      第 12 条那道闸的「已并回」豁免（R1 口径）拿的是**信封里的原始分叉点**
 *      （workspace.baseCommit）当基线去比 tip —— 那是**分叉那一刻**的提交，不是合并真正落点。
 *      父会话 R2 真仓复现的红：交付分支 W→T 分叉，master **no-ff 并回 T** 之后主线**又前进一个
 *      独立提交** ⇒ tip 是并回落点 HEAD 的祖先，却**永远不是**原始分叉点的祖先 ⇒ R1 口径把
 *      「已并回」误判成「分叉未并回」，闸照样阻断（违反「已并回不阻断」与「dry_run / 真合并同尺」）。
 *      修法：**「tip 是否已在基线」的比较对象改成并回落点当前 HEAD**（先只读解析当前基线提交）
 *      —— 门二（已并回幂等）与门三半（一致性闸）**同一把尺**（`probeAlreadyOnBaseline`：
 *      两个基线口径的**并集**：并回落点当前 HEAD + 信封原始分叉点；判不了 ≠ 判没了）。
 *      信封的原始 baseCommit **继续**用于交付线路由与回执（不改写、不伪造）；未并回分叉**仍**阻断
 *      （`alreadyOnBaseline` 豁免没被删、没被同树豁免掩盖）；同树豁免与其它既有形态逐字不变。
 *
 *  14. **rebase 重写链的窄豁免**（@since task_1798621012056_77 · R3）—— rebase 会**重写**同一交付链的
 *      sha ⇒ 登记 sha（rebase 前）永远 ≠ tip（rebase 后）⇒ 第 12 条那道闸把「同一条交付的重写链」
 *      当成「未复核的额外提交」而阻断（实证：父会话收割流程是「worker 分支先 rebase 到最新 master，
 *      再 `stratix_delivery_merge` 并回」⇒ 并回 master 的是**重写后的链**，而台账记的仍是 rebase 前
 *      的 sha ⇒ 交割血统探针永远判「不在 master 血统上」）。
 *      豁免**极窄**，必须用**真实 git 证据**证明：登记交付链与 tip 侧重写链**逐提交 patch 等价**
 *      （`git patch-id --stable` 链对照 —— rebase 改 sha 不改改动内容），**且** tip 侧
 *      **不含任何额外未复核提交**（两侧「非基线」提交的枚数相等）。
 *      明确**不按** changed-files 相同 / 树相同 / 「tip 是登记头后代」放行 —— 那三条都会把
 *      「多一个没复核过的提交」放过去。判不了（基线拿不到 / 探针崩了 / 空改动提交没有 patch-id）
 *      ⇒ **不豁免**（不猜）；闸位、既有形态、死因码、拒绝文案逐字不变。
 *
 * @since task_1797327504494_37
 * @since task_1797523891956_9 · detached HEAD 守卫 + 同树 already_merged 幂等
 * @since task_1798154863587_1 · 幂等门先走 + 拒收信封带回落根变量名与修复线索
 * @since task_1798415991026_31 · docs 线交付路由（git 事实识别 + docs 检出同套合并流 / 幂等识别 / 明确拒收）
 * @since task_1798427409286_5 · docs 识别 merge-base 语义修正（钉 docs 分支头派单不再误判）
 *   + 交付线声明优先（target_repo 声明赢过 git 事实探测，冲突留痕）
 * @since task_1798569526236_40 · reviewOverride 留痕上下文（review_override 强开资格门的复核证据随入参带下；
 *   落盘侧守卫不因它放宽、合并动作一字不变，只在真跑 git merge 的那一刻留一行进程日志）
 * @since task_1798618741865_69 · R2 · 「已并回」比较对象 = 并回落点当前 HEAD（门二 / 门三半同尺）
 * @since task_1798577558521_1 · 分支引用缺席窄门（合并根里没有 refs/heads/<branch> 且交付 worktree
 *   是自含 git 仓 ⇒ 先拒绝并带搬 ref 指引，不再让 git merge 撞 "not something we can merge" 甩通用死因；
 *   回执 errorCode='branch_ref_not_in_merge_root' 供工具层透传 error_code）
 */

import { spawnSync } from 'child_process';
import fs from 'fs';
import path from 'path';

import {
  DELIVERY_LINEAGE_MASTER_REF,
  DOCS_LINE_BRANCH,
  DOCS_LINE_CHECKOUT_ENV,
  DOCS_LINE_LINEAGE_REF,
  isTargetRepoValue,
  type TargetRepo,
} from '../../core/dispatch/target-repo';
import { probeWorktreeGitDirForm } from '../../app/services/task-workspace-lifecycle-node';
// world 线的主分支名（并回落点必须在那条分支上；与 docs 线的 DOCS_LINE_BRANCH 同款口径）。
import { WORLD_LINE_BRANCH } from './target-repo-resolver';
// 登记头 / 分支 tip 的**一致性纯判定件**（@since task_1798616313701_50）—— 判据只有一份：
//   本包（gateway 组合根）只负责**只读 git 探测**，判定与差异形状在 task-engine（零 IO 纯件）。
import {
  DELIVERY_HEAD_TIP_DIVERGED_ERROR_CODE,
  DELIVERY_HEAD_TIP_REGUIDE,
  judgeDeliveryHeadTip,
  type DeliveryChainCommitFact,
  type DeliveryHeadTipVerdict,
  type DeliveryRebasedChainFacts,
} from '@stratix-rts/task-engine';

/** 一致性闸的结论、死因码与修复指引从 task-engine 原样透出（调用方据此处置，不复制判定）。 */
export { DELIVERY_HEAD_TIP_DIVERGED_ERROR_CODE, DELIVERY_HEAD_TIP_REGUIDE };
export type { DeliveryHeadTipVerdict };

/** 一次 git 探测 / 动作的落法：没跑成 = status null（不猜）。 */
export interface GitProbeResult {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

/** 合并动作的五态结局（工具层按它映射回执 / 错误信封）。 */
export type DeliveryMergeOutcome = 'merged' | 'already_merged' | 'dirty_tree' | 'failed' | 'superseded';

/** 结构化死因码（@since task_1798577558521_1；只给机器认得出的窄门死因，git 通用失败不给码）。 */
export const DELIVERY_MERGE_ERROR_BRANCH_REF_NOT_IN_MERGE_ROOT = 'branch_ref_not_in_merge_root';

/** 合并回执：成功与失败同一形状（失败带死因摘要与现场目录）。 */
export interface DeliveryMergeReceipt {
  readonly outcome: DeliveryMergeOutcome;
  /** 合并提交（rev-parse HEAD）；没并成 / 读不到 = null。 */
  readonly mergeCommit: string | null;
  /** 交付分支（信封 workspace 段）。 */
  readonly branch: string;
  /** 本次合并迁就的基线提交。 */
  readonly baseCommit: string;
  /** 失败 / 探测不了时的一句死因（stderr / 错误消息尾部，已截断）；成功 = null。 */
  readonly detail: string | null;
  /** 现场目录（dirty_tree / failed 且 git 还活着时给；供人工接手）。 */
  readonly scene: string | null;
  /**
   * 结构化死因码（可选，@since task_1798577558521_1）—— 只有「窄门判出来的、调用方可机读处置」
   * 的失败才给码（当前唯一取值 = {@link DELIVERY_MERGE_ERROR_BRANCH_REF_NOT_IN_MERGE_ROOT}）；
   * git 自身报出来的通用失败不带码（形状与引入前逐字一致）。工具层只透传（error_code 进
   * illegal_transition 的 details），不据码改任何裁决 —— 裁决（搬 ref / 人工并回）永远在人。
   */
  readonly errorCode?: string;
}

/** 合并入参：分支 + 基线 +（可选）交付头提交 +（可选）派单面目标仓声明。 */
export interface MergeDeliveryInput {
  /** 交付分支（信封 workspace 段）。 */
  readonly branch: string;
  /** 本次合并迁就的基线提交（信封 workspace.baseCommit）。 */
  readonly baseCommit: string;
  /**
   * 交付头提交（信封 workspace.headCommit）—— 同树幂等判定的比对对象。
   * 缺省（null / 空串）时退回分支自身（`git rev-parse <branch>^{tree}`）。
   */
  readonly headCommit?: string | null;
  /**
   * 派单面声明的目标仓（信封 `workspace.target_repo`；可选，@since task_1798427409286_5）。
   * 声明优先：显式 docs ⇒ 交付按文档线处置（git 事实探测只作对照与冲突留痕）；
   * 显式 server / world ⇒ 照主线路径（探测判 docs 的冲突只告警留痕，不照探测路由）。
   * 缺省（undefined / null / 空白 / 词表外）⇒ 没有声明，识别照 git 事实（既有行为逐字不变）。
   */
  readonly targetRepo?: TargetRepo | null;
  /**
   * **承接副本 id**（@since task_1798740693928_4）—— 这条交付登记在哪个项目副本里
   *   （信封 instanceId = 落库那份 `character_tasks.instance_id`）。
   *
   *   why 落盘侧要它：并回根按「**任务登记的目标仓事实**」选 —— 任务行上持久化的
   *   目标仓事实就是承接 instance（显式 `target_repo` 声明没落任务记录）。
   *   组合根用它经项目注册表反推目标仓与那份登记检出（world ⇒ 并回 world 检出）。
   *   缺省（undefined / null）⇒ 没有登记事实 ⇒ 照既有口径走（既有行为逐字不变）。
   */
  readonly instanceId?: string | null;
  /**
   * **supersede 快速放行道**（可选；@since task_1798560169407_3）—— 调用方显式裁决
   * 「这份交付不做真合并，直接记已收编/superseded 终态」（典型：adoption 判定
   * partially_adopted、内容已随其它交付落库，重放陈年 diff 只会撞冲突）。
   * 语义：`supersede=true` ⇒ **零 git 动作**（不跑任何写探针，连 docs 线路由探测都
   * 不碰），直接回 `outcome:'superseded'` 的结构化回执（mergeCommit=null）——
   * 合并/废弃的决定权在调用方（父会话），落盘侧只负责「不动作、如实回执」；
   * supersede 后的排除事实（未并回清单不再列它）由工具层落废弃账本，不在这里。
   * 缺省（undefined / null / false）⇒ 既有合并行为逐字不变。
   */
  readonly supersede?: boolean | null;
  /**
   * 显式复核裁决的留痕上下文（可选；@since task_1798569526236_40 · R2）——
   * `stratix_delivery_merge review_override=true` 强开资格门（verification_failed 形态）时，
   * 工具层把复核证据随入参带下来。**落盘侧守卫一条不因它放宽**（dirty / detached / docs 路由 /
   * 幂等门照旧）、合并动作与提交说明一字不变；本层只在真跑 `git merge` 的那一刻留一行进程日志
   * （审计账本 / 回执 / checkpoint 三处留痕仍归工具层 —— 文件头禁止事项 5 不变）。
   * 缺省（undefined / null）⇒ 既有调用形状逐字不变、零日志。
   */
  readonly reviewOverride?: DeliveryReviewOverrideEvidence | null;
}

/**
 * review_override 的复核证据（@since task_1798569526236_40 · R2）：父会话复核 diff 确认交付完好时，
 * 带着它强行并回被 verification_failed 拒收的交付。三个字段 trim 后都非空（工具层把关）。
 */
export interface DeliveryReviewOverrideEvidence {
  /** 复核人。 */
  readonly reviewer: string;
  /** 抽查范围（看过哪些文件 / 哪段 diff）。 */
  readonly sampledScope: string;
  /** 理由（为什么判这条红是验收命令自身的缺陷、不是交付缺陷）。 */
  readonly reason: string;
}

export interface MergeDeliveryNodeOptions {
  /** git 命令的工作目录（活跃实例的项目根；组合根传 `() => booted.resolveDispatchRoot()`）。 */
  readonly cwd: string | (() => string);
  /**
   * **开发检出的回落根**（可选；@since task_1797783090699_42）—— 主根 HEAD 不在分支上
   * （detached，发版部署把项目根置于游离头是有意行为）时，合并改在**这个检出**里执行
   * （同一套守卫 + 同一套 no-ff 合并流）；没配（undefined / null / 空白）⇒ 主根 detached
   * 先问幂等（已并回 ⇒ already_merged），真未并回才拒绝，信封带变量名与修复线索。
   * 回落检出自身也要过分支态守卫：不在分支上 / 判不了
   * ⇒ 不回落，照 failed 落（不猜）。getter 形态（组合根接线）允许返回 null = 此刻没配。
   */
  readonly fallbackCwd?: string | null | (() => string | null);
  /**
   * **docs 线检出根**（可选；@since task_1798415991026_31）—— 文档线交付（分叉点在 docs/product-atlas
   * 血统上）的并回目标检出（通常是主仓的 linked worktree `stratix-docs`，HEAD 在 docs/product-atlas 上）。
   * 没配（undefined / null / 空白）⇒ docs 线交付**不并回 master**：先问幂等（已在 docs/product-atlas 血统上
   * ⇒ already_merged），真未并回才 failed 并写明 STRATIX_DOCS_PATH。getter 形态允许返回 null = 此刻没配。
   * 组合根用 app/services/docs-line-path 的 resolveDocsLinePath 解析（env → 兄弟目录回退链）。
   */
  readonly docsCwd?: string | null | (() => string | null);
  /**
   * **world 线检出根解析钩子**（@since task_1798740693928_4）—— **按入参**解析，
   *   不是全局一份：world 检出由「这条交付自己登记的承接 instance」决定
   *   （组合根经项目注册表反推：instance → 项目 → checkoutPath）。
   *
   *   why 不用全局 getter：并回是**逐条交付**的动作 —— 同一次服务进程里，server 交付与
   *   world 交付都可能被并回，各并各的仓。全局一份根 = world 交付被并进 server 集成根
   *   （真机症状：scene=/home/hotjp/Work/stratix-autopilot + 「分支不是可合并物」）。
   *
   *   返回 null = **判不出 world 检出**（实例未登记 / 检出不可用）⇒ world 线交付
   *   **结构化拒收**，绝不回退 server 根（回退 = 把 world 的提交并进 server 主线）。
   */
  readonly worldCwdFor?: ((input: MergeDeliveryInput) => string | null) | null;
  /**
   * 声明解析钩子（可选；@since task_1798427409286_5）—— 入参没带 `targetRepo` 时，从这里取
   * 派单面声明（组合根接线信封 / 任务登记处用）。返回 null / undefined = 此刻没有声明。
   * 优先级：`input.targetRepo` > `declaredTargetRepo(input)` > 无声明（照 git 事实探测）。
   */
  readonly declaredTargetRepo?: ((input: MergeDeliveryInput) => TargetRepo | null | undefined) | null;
  /**
   * **交付分支工作区解析钩子**（可选，@since task_1798577558521_1）—— 合并根里没有该分支引用时
   * （窄门），从这里取**这条任务自己的 worktree 目录**（优先级：显式入参 > 钩子 > 探测缺省）。
   * 组合根接线登记处读口按 branch 找 active 条目；查不到 / 判不了 ⇒ null（窄门降级为既有
   * "not something we can merge" 通用死因，不猜）。
   */
  readonly resolveBranchWorktree?: ((input: {
    readonly branch: string;
    readonly baseCommit: string;
  }) => string | null | Promise<string | null>) | null;
  /** 子进程超时毫秒；缺省 15000。 */
  readonly timeoutMs?: number;
  /** 测试注入口；缺省 child_process.spawnSync。 */
  readonly runner?: typeof spawnSync;
}

const DEFAULT_TIMEOUT_MS = 15_000;
/** 回执里死因摘要的最大字节数（面向人的一句话，不是整段日志）。 */
const DETAIL_MAX_BYTES = 512;

function run(
  runner: typeof spawnSync,
  cwd: string,
  args: readonly string[],
  timeoutMs: number,
): GitProbeResult {
  const result = runner('git', args, {
    cwd,
    timeout: timeoutMs,
    encoding: 'utf8',
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return {
    status: result.status ?? null,
    stdout: result.stdout ?? '',
    // spawn 错误（git 不在 / 权限）时 stderr 可能为空 —— 把 error.message 拼进来当死因。
    stderr: result.error ? [result.error.message, result.stderr ?? ''].filter(Boolean).join('\n') : (result.stderr ?? ''),
  };
}

/** 只读判定：head 是否已并回 base（merge-base --is-ancestor 的退出码口径）。 */
function mergeBaseIsAncestor(
  runner: typeof spawnSync,
  cwd: string,
  head: string,
  base: string,
  timeoutMs: number,
): boolean {
  return run(runner, cwd, ['merge-base', '--is-ancestor', head, base], timeoutMs).status === 0;
}

/**
 * merge-base --is-ancestor 的**三态**读数（@since task_1798415991026_31）：0 = 是祖先 / 1 = 不是 /
 * 其它（含探针崩了）= 判不了。识别 docs 线交付要区分「不是」与「判不了」（判不了不猜，落回既有路径）。
 */
function ancestryVerdict(
  runner: typeof spawnSync,
  cwd: string,
  head: string,
  base: string,
  timeoutMs: number,
): 'ancestor' | 'not-ancestor' | 'unknown' {
  const status = run(runner, cwd, ['merge-base', '--is-ancestor', head, base], timeoutMs).status;
  if (status === 0) return 'ancestor';
  if (status === 1) return 'not-ancestor';
  return 'unknown';
}

/**
 * 并回落点的**当前基线提交**（只读解析；@since task_1798618741865_69 · R2）。
 *
 * what：`git rev-parse --verify --quiet HEAD` —— 合并**真正落点**当前停在哪枚提交上。
 * why 需要它（父会话 R2 真仓复现的红）：「已并回」这件事只能相对**合并真正落点**判。
 *   交付分支 tip 被 no-ff 并回 master 之后，主线又前进（别的提交落了主线）⇒ 信封里那个
 *   **原始分叉点**（workspace.baseCommit）依然停在分叉那一刻，拿它当「基线」永远判不出
 *   「已并回」（tip 是分叉点的**后代**，不是祖先）⇒ 已并回的交付被误判成「分叉未并回」，
 *   闸照样阻断（违反「已并回不阻断」与「dry_run / 真合并同尺」）。
 *
 * 口径（三态）：sha（解出来了）/ unknown（判不了：探针崩了 / 仓里没有 HEAD）。
 *   判不了 ≠ 判没了 —— 调用方按既有口径回落，绝不据此判「已并回」。
 */
function probeCurrentBaseline(
  runner: typeof spawnSync,
  cwd: string,
  timeoutMs: number,
):
  | { readonly kind: 'sha'; readonly sha: string }
  | { readonly kind: 'unknown'; readonly detail: string | null } {
  const result = run(runner, cwd, ['rev-parse', '--verify', '--quiet', 'HEAD'], timeoutMs);
  if (result.status === null) {
    return {
      kind: 'unknown',
      detail: tail(result.stderr) ?? 'git rev-parse HEAD 探测失败（git 不在或仓不可读）',
    };
  }
  if (result.status !== 0) {
    return {
      kind: 'unknown',
      detail: `git rev-parse HEAD 退出码 ${result.status}（判不了并回落点的当前基线）`,
    };
  }
  const sha = result.stdout.trim();
  return sha.length > 0
    ? { kind: 'sha', sha }
    : { kind: 'unknown', detail: 'git rev-parse HEAD 退出码 0 但没有输出提交号（判不了）' };
}

/**
 * 「交付分支 tip 是否已在基线血统上」的**三态**判定（@since task_1798618741865_69 · R2）。
 *
 * 两个基线口径的**并集**（任一成立即「已并回」）：
 *   ① **并回落点当前 HEAD**（R2 修法的主口径 —— 合并真正落点；tip 一旦被并回过，哪怕主线
 *      之后又前进，「再并一次」也是空动作）；
 *   ② **信封里的原始分叉点**（R1 既有口径，**保留不删** —— 交付已被并回分叉点之后的基线时同样成立）。
 *
 * 口径：任一基线判「是祖先」⇒ true；**都**判「不是祖先」⇒ false；有一项判不了 ⇒ null（不猜）。
 *   why 判不了不放过：阻断与否由纯判定件按「alreadyOnBaseline===true 才豁免」处理，
 *   判不了 ⇒ 不豁免（既有形态不变；**不得**借判不了放宽闸）。
 */
function probeAlreadyOnBaseline(
  runner: typeof spawnSync,
  cwd: string,
  tip: string,
  recordedBase: string,
  timeoutMs: number,
): boolean | null {
  const verdicts: ('ancestor' | 'not-ancestor' | 'unknown')[] = [
    ancestryVerdict(runner, cwd, tip, recordedBase, timeoutMs),
  ];
  const current = probeCurrentBaseline(runner, cwd, timeoutMs);
  if (current.kind === 'sha') {
    verdicts.push(ancestryVerdict(runner, cwd, tip, current.sha, timeoutMs));
  }
  if (verdicts.some((item) => item === 'ancestor')) return true;
  if (verdicts.every((item) => item === 'not-ancestor')) return false;
  return null;
}

/**
 * `git patch-id --stable` 的**批量**读数（@since task_1798621012056_77 · R3）。
 *
 * 输入：`git log --format='commit %H' -p` 的输出（每个提交一段「commit <sha>」+ diff）；
 * 输出：提交号 → patch-id 的映射（sha1 / sha256 两种摘要长度都认）。
 * 判不了（探针崩了 / 退出码非 0）⇒ null（不猜）。
 *
 * why 用 git 自己的 patch-id：rebase 只改提交 sha、**不改改动内容** ⇒ patch-id 是
 *   「同一份改动」跨重写的稳定指纹。**明确不按** changed-files 相同 / 树相同放行 ——
 *   那两条都会把「多一个没复核过的提交」放过去（实证 task_1798598851410_1 的形状）。
 * 一次 git log + 一次 git patch-id ⇒ **链长不影响进程数**（性能：不做逐提交 spawn）。
 */
function parsePatchIds(
  runner: typeof spawnSync,
  cwd: string,
  diffText: string,
  timeoutMs: number,
): Map<string, string> | null {
  const result = runner('git', ['patch-id', '--stable'], {
    cwd,
    timeout: timeoutMs,
    encoding: 'utf8',
    windowsHide: true,
    // patch-id 从 **stdin** 读 diff ⇒ 这里必须给 pipe（既有 run() 助手是 ignore stdin）。
    input: diffText,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  if (result.status === null || result.status !== 0) return null;
  const patchIds = new Map<string, string>();
  for (const line of (result.stdout ?? '').split('\n')) {
    // patch-id 的输出行：<patch-id> <commit-id>。
    const matched = line.trim().match(/^([0-9a-f]{40}|[0-9a-f]{64})\s+([0-9a-f]{40}|[0-9a-f]{64})$/);
    if (matched) patchIds.set(matched[2], matched[1]);
  }
  return patchIds;
}

/**
 * 一侧交付链的**逐提交事实**（提交号 + patch-id；@since task_1798621012056_77 · R3）。
 *
 * 范围语义：`git rev-list --reverse --first-parent <range...>` —— 链是**线性**的（旧 → 新）。
 * patch-id 按**提交号**对照（不按下标）⇒ git log 的列举顺序变化不影响结果。
 * 判不了（探针崩了 / 范围不合法）⇒ null ⇒ 上层**不豁免**。
 */
function probeChainFacts(
  runner: typeof spawnSync,
  cwd: string,
  rangeArgs: readonly string[],
  timeoutMs: number,
): readonly DeliveryChainCommitFact[] | null {
  const listed = run(runner, cwd, ['rev-list', '--reverse', '--first-parent', ...rangeArgs], timeoutMs);
  if (listed.status !== 0) return null;
  const commits = listed.stdout
    .split('\n')
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
  if (commits.length === 0) return [];
  const logged = run(
    runner,
    cwd,
    ['log', '--format=commit %H', '-p', '--reverse', '--first-parent', ...rangeArgs],
    timeoutMs,
  );
  if (logged.status !== 0) return null;
  const patchIds = parsePatchIds(runner, cwd, logged.stdout, timeoutMs);
  if (patchIds === null) return null;
  return commits.map((commit) => ({ commit, patchId: patchIds.get(commit) ?? null }));
}

/**
 * **rebase 重写链**的只读证据采集（@since task_1798621012056_77 · R3）。
 *
 * what：采集两侧「**不在并回落点基线血统上**」的提交链的逐提交 patch-id：
 *   - 登记侧：`原始分叉点..登记头` 里不在基线血统上的提交 —— **登记过的那份交付**；
 *   - tip 侧：tip 链上不在基线血统上的提交 —— **并回真正会带进主线的内容**。
 * 两侧**都在基线血统上**的提交不计入（那是基线自己的历史，并回不引入新内容）。
 *
 * 两侧枚数相等且逐提交 patch-id 全等 ⇒ 「同一份交付经 rebase 重写」（sha 变了、内容没变）；
 * 枚数不等 ⇒ tip 侧**多出**没复核过的提交（实证 task_1798598851410_1 的形状）⇒ 上层不豁免。
 *
 * 口径：判不了（并回落点基线拿不到 / 探针崩了 / 空改动提交没有 patch-id）⇒ null
 *   （**不豁免**，不猜）。只读：不改引用、不并回、不动工作树、不落台账。
 */
function probeRebasedChainFacts(
  runner: typeof spawnSync,
  cwd: string,
  baseCommit: string,
  registeredHead: string,
  tip: string,
  timeoutMs: number,
): DeliveryRebasedChainFacts | null {
  const baseline = probeCurrentBaseline(runner, cwd, timeoutMs);
  if (baseline.kind !== 'sha') return null;
  const registered = probeChainFacts(
    runner,
    cwd,
    [`${baseCommit}..${registeredHead}`, '--not', baseline.sha],
    timeoutMs,
  );
  if (registered === null) return null;
  const tipChain = probeChainFacts(runner, cwd, [tip, '--not', baseline.sha], timeoutMs);
  if (tipChain === null) return null;
  return { registered, tip: tipChain };
}

/**
 * merge-base 的**三态**读数（@since task_1798427409286_5）：0 = 有公共祖先（stdout 是 sha）/
 * 1 = 无公共祖先（不相关历史）/ 其它（含基线引用缺失、对象不在本仓、探针崩了）= 判不了。
 * docs 线识别的 merge-base 语义修正要用它 —— 「基点与 docs 基线的公共祖先落在哪条线上」
 * 比「基点是不是 docs 基线的祖先」多覆盖一类现场：基点**领先于** docs 基线。
 */
function mergeBaseVerdict(
  runner: typeof spawnSync,
  cwd: string,
  left: string,
  right: string,
  timeoutMs: number,
):
  | { readonly kind: 'sha'; readonly sha: string }
  | { readonly kind: 'none' }
  | { readonly kind: 'unknown'; readonly detail: string | null } {
  const result = run(runner, cwd, ['merge-base', left, right], timeoutMs);
  if (result.status === 0) {
    const sha = result.stdout.trim();
    return sha.length > 0
      ? { kind: 'sha', sha }
      : { kind: 'unknown', detail: 'git merge-base 退出码 0 但没有输出公共祖先' };
  }
  if (result.status === 1) return { kind: 'none' };
  return {
    kind: 'unknown',
    detail: tail(result.stderr) ?? `git merge-base ${left} ${right} 探测失败（判不了）`,
  };
}

/**
 * docs 线交付识别（git 事实，不猜 · @since task_1798415991026_31；merge-base 语义修正
 *   @since task_1798427409286_5）：
 *
 * 探针一（master 血统，先行）：基点是 `origin/master` 的祖先 ⇒ 'main'（含两线分叉前的公共祖先
 *   —— 主线交付在这里就答完，判得了就不碰 docs 探针；没配 docs 线的部署少一次对缺失引用的探测。
 *   旧序 docs 先行时这一档会先撞 docs 探针，'unknown' 与 'main' 在调用方本就同路（都落既有
 *   路径），行为等价、探测更省）。
 * 探针二（merge-base 语义）：基点不在 master 血统上时，拿它与 `origin/docs/product-atlas` 的
 *   **merge-base** 判归属 —— 公共祖先落在 docs 线自己的血统上（不在 master 血统上）⇒ 'docs'；
 *   公共祖先 = 两线分叉点（在 master 血统上）⇒ 'main'；无公共祖先 ⇒ 'main'（与 docs 线无关的
 *   历史，落回既有路径）；基线引用缺失 / git 不可用 ⇒ 'unknown'（调用方按「不是 docs 线」落回
 *   既有路径 —— 与引入前逐字同行为，绝不因为探针判不了就把一条普通交付误路由到 docs 检出）。
 *
 * why 看 merge-base 不只看 is-ancestor（本单实证 task_1798423056591_25）：派单侧记录的 baseCommit
 *   是**检出 HEAD**（派单基点），不是「信封分叉点」的理想形态 —— 基点钉在 docs 线上另一条任务
 *   分支头（领先于 origin/docs/product-atlas）时，「基点是不是 docs 基线的祖先」判**不是**
 *   ⇒ 误判 main ⇒ 主根合并尝试（真机被 detached 护栏拦住，未污染，但路由已错）。merge-base
 *   语义问的是「基点与 docs 基线的公共祖先在哪条线上」，领先 / 落后 / 分叉三种形态都答对。
 */
function probeDeliveryLine(
  runner: typeof spawnSync,
  cwd: string,
  baseCommit: string,
  timeoutMs: number,
): 'docs' | 'main' | 'unknown' {
  const onMaster = ancestryVerdict(runner, cwd, baseCommit, DELIVERY_LINEAGE_MASTER_REF, timeoutMs);
  if (onMaster === 'ancestor') return 'main';
  if (onMaster === 'unknown') return 'unknown';
  const mbDocs = mergeBaseVerdict(runner, cwd, baseCommit, DOCS_LINE_LINEAGE_REF, timeoutMs);
  if (mbDocs.kind === 'none') return 'main';
  if (mbDocs.kind === 'unknown') return 'unknown';
  const mbOnMaster = ancestryVerdict(runner, cwd, mbDocs.sha, DELIVERY_LINEAGE_MASTER_REF, timeoutMs);
  if (mbOnMaster === 'unknown') return 'unknown';
  return mbOnMaster === 'not-ancestor' ? 'docs' : 'main';
}

/* ══════════════ 分支态守卫 + 同树幂等（@since task_1797523891956_9） ══════════════ */

/** HEAD 分支态探针结果：onBranch = null = 判不了（探针失败，不猜）。 */
interface HeadStateProbe {
  /** true = HEAD 在某个分支上；false = 游离头（detached）；null = 判不了。 */
  readonly onBranch: boolean | null;
  /** 分支 ref（refs/heads/xxx）；游离头 / 判不了时为 null。 */
  readonly ref: string | null;
  /** 游离头时的 HEAD 提交（写进死因，给人看）。 */
  readonly sha: string | null;
  /** 判不了时的死因摘要。 */
  readonly detail: string | null;
}

/**
 * 分支态探针：`git symbolic-ref -q HEAD` 的退出码口径。
 *   - 0 ⇒ HEAD 是符号引用（在分支上），stdout 是 refs/heads/xxx；
 *   - 1 ⇒ HEAD 不是符号引用 = **游离头**（-q 抑制了那行错误信息）；
 *   - ≥2 ⇒ git 自己报错（不是 git 仓 / 读不了）= 判不了。
 *   - status null（spawn 崩了）= 判不了。
 */
function probeHeadState(
  runner: typeof spawnSync,
  cwd: string,
  timeoutMs: number,
): HeadStateProbe {
  const symbolic = run(runner, cwd, ['symbolic-ref', '-q', 'HEAD'], timeoutMs);
  if (symbolic.status === null) {
    return {
      onBranch: null,
      ref: null,
      sha: null,
      detail: tail(symbolic.stderr) ?? 'git symbolic-ref 探测失败（git 不在或仓不可读）',
    };
  }
  if (symbolic.status === 0) {
    return { onBranch: true, ref: symbolic.stdout.trim() || null, sha: null, detail: null };
  }
  if (symbolic.status !== 1) {
    return {
      onBranch: null,
      ref: null,
      sha: null,
      detail: tail(symbolic.stderr || symbolic.stdout) ?? `git symbolic-ref 退出码 ${symbolic.status}（判不了分支态）`,
    };
  }
  // 游离头：把 HEAD 的提交号取出来写进死因（人要知道现场停在哪个 commit 上）。
  const sha = run(runner, cwd, ['rev-parse', 'HEAD'], timeoutMs);
  return {
    onBranch: false,
    ref: null,
    sha: sha.status === 0 ? sha.stdout.trim() : null,
    detail: null,
  };
}

/**
 * 树探针：`git rev-parse --verify --quiet <rev>^{tree}`。
 *   - status 0 ⇒ stdout 是树哈希；
 *   - status 1 ⇒ 这个 rev 解不出来（**没有**，不是判不了 —— 对象不在本仓）；
 *   - status null ⇒ 探针崩了（判不了）。
 */
function probeTree(
  runner: typeof spawnSync,
  cwd: string,
  rev: string,
  timeoutMs: number,
): { readonly tree: string | null; readonly probeFailed: boolean; readonly detail: string | null } {
  const result = run(runner, cwd, ['rev-parse', '--verify', '--quiet', `${rev}^{tree}`], timeoutMs);
  if (result.status === null) {
    return { tree: null, probeFailed: true, detail: tail(result.stderr) ?? `git rev-parse ${rev}^{tree} 探测失败` };
  }
  if (result.status !== 0) {
    return { tree: null, probeFailed: false, detail: null };
  }
  const tree = result.stdout.trim();
  return { tree: tree.length > 0 ? tree : null, probeFailed: false, detail: null };
}

/** 同树判定的四种结论。 */
type SameTreeVerdict =
  | { readonly kind: 'same' }
  | { readonly kind: 'different' }
  /** 比不了（对象解不出来）—— 不猜，落回既有路径。 */
  | { readonly kind: 'unknown' }
  /** 探针崩了 —— 按纪律落 failed（判不了 ≠ 判没了）。 */
  | { readonly kind: 'probe_failed'; readonly detail: string | null };

/**
 * 同树判定：交付头提交的树 vs 当前 HEAD 的树。
 * 比对对象优先取信封 workspace.headCommit（权威交付头），缺省退回分支自身
 * （两者在同一仓里指向同一个提交，兜底只为「信封没带 headCommit」时也不丢幂等）。
 */
function probeSameTree(
  runner: typeof spawnSync,
  cwd: string,
  input: MergeDeliveryInput,
  timeoutMs: number,
): SameTreeVerdict {
  const current = probeTree(runner, cwd, 'HEAD', timeoutMs);
  if (current.probeFailed) {
    return { kind: 'probe_failed', detail: current.detail ?? 'HEAD 树探测失败（判不了）' };
  }
  if (current.tree === null) return { kind: 'unknown' };
  const candidates = [input.headCommit, input.branch]
    .filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
    .map((value) => value.trim());
  for (const candidate of candidates) {
    const tree = probeTree(runner, cwd, candidate, timeoutMs);
    if (tree.probeFailed) {
      return { kind: 'probe_failed', detail: tree.detail ?? `${candidate}^{tree} 探测失败` };
    }
    if (tree.tree === null) continue; // 这个 rev 解不出来 ⇒ 试下一个候选
    return { kind: tree.tree === current.tree ? 'same' : 'different' };
  }
  return { kind: 'unknown' };
}

/** 尾部截断的死因摘要（超长保尾 —— 死因总在最后一屏）。 */
function tail(text: string): string | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  const buffer = Buffer.from(trimmed, 'utf8');
  if (buffer.length <= DETAIL_MAX_BYTES) return trimmed;
  return buffer.subarray(buffer.length - DETAIL_MAX_BYTES).toString('utf8').trim();
}

/**
 * dirty 判据（新口径 · task_1797487274042_3）：porcelain 输出里**只有非 `??` 行**
 * （tracked 的修改 / 删除 / 暂存）算 dirty；纯 `??` 未跟踪文件（运行产物 / 日志等）
 * 不算 —— 见文件头禁止事项 1 的实证与依据。
 */
function hasTrackedChanges(porcelainStdout: string): boolean {
  return porcelainStdout
    .split('\n')
    .map((line) => line.trim())
    .some((line) => line.length > 0 && !line.startsWith('??'));
}

/**
 * 门零前的幂等探针（@since task_1798154863587_1）：主根 detached 且没配回落根时，
 * 在拒收之前先问一次「这份交付是不是早已并回」—— 零副作用、零引用变化，先问幂等
 * 不放松任何守卫。判定与 mergeIn 的门二/门三**同一把尺**：
 *   - merge-base 祖先（交付头 / 分支 tip 已在基线里）⇒ already_merged（detail=null）；
 *   - 同树（交付头树 == 当前 HEAD 树）⇒ already_merged（detail=同树一句，与 mergeIn 同款）；
 *   - 同树探针崩了 ⇒ failed（判不了 ≠ 判没了，不猜）；
 *   - 其余（真未并回 / 对象解不出来）⇒ null（调用方继续走门零拒收）。
 */
function probeGateZeroIdempotent(
  runner: typeof spawnSync,
  cwd: string,
  input: MergeDeliveryInput,
  timeoutMs: number,
): DeliveryMergeReceipt | null {
  const base: Pick<DeliveryMergeReceipt, 'branch' | 'baseCommit'> = {
    branch: input.branch,
    baseCommit: input.baseCommit,
  };
  if (mergeBaseIsAncestor(runner, cwd, input.headCommit ?? input.branch, input.baseCommit, timeoutMs)) {
    return { ...base, outcome: 'already_merged', mergeCommit: null, detail: null, scene: null };
  }
  const sameTree = probeSameTree(runner, cwd, input, timeoutMs);
  if (sameTree.kind === 'probe_failed') {
    return {
      ...base,
      outcome: 'failed',
      mergeCommit: null,
      detail: sameTree.detail ?? '同树比对探针失败（判不了，不猜）',
      scene: null,
    };
  }
  if (sameTree.kind === 'same') {
    return {
      ...base,
      outcome: 'already_merged',
      mergeCommit: null,
      detail: '交付头树与当前 HEAD 树一致（同树，已并回）',
      scene: null,
    };
  }
  return null;
}

/**
 * 分支引用在合并根里的**三态**读数（@since task_1798577558521_1）：
 *   0 = 引用在（正路，继续走 merge）/ 1 = 引用不在（`--verify --quiet` 的退出码口径）/
 *   其它（含探针崩了）= 判不了。**只认 status===1 为「不在」** —— status null（git 不在 /
 *   仓不可读）与其它退出码一律「判不了」，不猜（与 mergeBaseVerdict 同款纪律）。
 * 为什么不直接信 git merge 的报错：引用缺席时 git merge 甩的是
 *   "not something we can merge" 通用死因（细节里也不说引用在哪），调用方没法机读处置 ——
 *   窄门的意义就是把这一类死因**在动手前**判成结构化回执。
 */
function branchRefVerdict(
  runner: typeof spawnSync,
  cwd: string,
  branch: string,
  timeoutMs: number,
): 'present' | 'absent' | 'unknown' {
  const status = run(runner, cwd, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], timeoutMs).status;
  if (status === 0) return 'present';
  if (status === 1) return 'absent';
  return 'unknown';
}

/**
 * 分支 tip 探针（@since task_1798616313701_50）：交付分支 `refs/heads/<branch>` 在**合并根**里的 tip。
 *   三态读数（只认 status===1 为「引用不在」—— status null / 其它退出码一律「判不了」，不猜）：
 *     - sha     ：引用在，stdout 是完整 sha；
 *     - absent  ：引用不在合并根（交付 worktree 是自含 git 仓 / 分支已删）；
 *     - unknown ：探针崩了或 git 自己报错（判不了 ≠ 判没了）。
 */
function probeBranchTip(
  runner: typeof spawnSync,
  cwd: string,
  branch: string,
  timeoutMs: number,
): { readonly kind: 'sha'; readonly sha: string } | { readonly kind: 'absent' } | { readonly kind: 'unknown'; readonly detail: string | null } {
  const result = run(runner, cwd, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], timeoutMs);
  if (result.status === null) {
    return { kind: 'unknown', detail: tail(result.stderr) ?? `git rev-parse refs/heads/${branch} 探测失败（git 不在或仓不可读）` };
  }
  if (result.status === 1) return { kind: 'absent' };
  if (result.status !== 0) {
    return {
      kind: 'unknown',
      detail: tail(result.stderr || result.stdout) ?? `git rev-parse refs/heads/${branch} 退出码 ${result.status}（判不了）`,
    };
  }
  const sha = result.stdout.trim();
  return sha.length > 0
    ? { kind: 'sha', sha }
    : { kind: 'unknown', detail: 'git rev-parse 退出码 0 但没有输出 tip（判不了）' };
}

/**
 * 分支 tip 相对登记头的**独有提交数**（@since task_1798616313701_50）：`git rev-list --count <登记头>..<tip>`
 *   —— tip 侧独有、登记头侧没有的提交个数（实证形状：登记头停在 WIP、tip 独含正式交付 ⇒ ≥1）。
 *   只读；判不了（退出码非 0 / 输出不是数字）⇒ null（不猜）。
 */
function probeUniqueCommitCount(
  runner: typeof spawnSync,
  cwd: string,
  registeredHead: string,
  branchTip: string,
  timeoutMs: number,
): number | null {
  const result = run(runner, cwd, ['rev-list', '--count', `${registeredHead}..${branchTip}`], timeoutMs);
  if (result.status !== 0) return null;
  const count = Number(result.stdout.trim());
  return Number.isFinite(count) ? count : null;
}

/**
 * 分支 tip 相对登记头的**改动文件清单**（@since task_1798616313701_50）：`git diff --name-only <登记头>..<tip>`
 *   —— 并回会把这些文件带进主线。**只读**（差异统计只读，不碰工作树）；判不了 ⇒ null（不猜）。
 */
function probeChangedFiles(
  runner: typeof spawnSync,
  cwd: string,
  registeredHead: string,
  branchTip: string,
  timeoutMs: number,
): string[] | null {
  const result = run(runner, cwd, ['diff', '--name-only', `${registeredHead}..${branchTip}`], timeoutMs);
  if (result.status !== 0) return null;
  return result.stdout
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

/**
 * 窄门的 worktree 候选解析（@since task_1798577558521_1，纯函数、no-throw）：
 *   钩子给了才查（组合根接登记处读口）；返回值 trim 后非空、且该目录的 git 目录形态是
 *   **自含**（`.git` 是目录，{@link probeWorktreeGitDirForm}）⇒ 命中；钩子没配 / 返回空 /
 *   抛错 / 形态不是自含（linked / absent = 判不了或不是）⇒ null（窄门降级为既有通用死因，
 *   绝不猜）。形态是资格条件：linked worktree 的分支引用就在主检出里，根本走不到窄门。
 */
async function resolveBranchWorktreePath(
  options: MergeDeliveryNodeOptions,
  input: { readonly branch: string; readonly baseCommit: string },
): Promise<string | null> {
  const hook = options.resolveBranchWorktree;
  if (!hook) return null;
  let candidate: string | null | undefined;
  try {
    candidate = await hook(input);
  } catch {
    return null;
  }
  if (typeof candidate !== 'string') return null;
  const trimmed = candidate.trim();
  if (trimmed.length === 0) return null;
  return probeWorktreeGitDirForm(trimmed) === 'self_contained' ? trimmed : null;
}

/**
 * 生产实现工厂：返回 `host.mergeDelivery` 端口的落盘侧。
 * **串行化在 MCP 工具层**（进程内 promise 链）—— 这里只管单次 git 动作，无锁无共享态。
 */
export function createDeliveryMergeNode(options: MergeDeliveryNodeOptions) {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const runner = options.runner ?? spawnSync;
  const cwdOf = (): string => (typeof options.cwd === 'function' ? options.cwd() : options.cwd);
  /** 回落根（@since task_1797783090699_42）：显式配置才回落；undefined / null / 空白 = 没配（null）。 */
  const fallbackCwdOf = (): string | null => {
    if (options.fallbackCwd === undefined || options.fallbackCwd === null) return null;
    const value = typeof options.fallbackCwd === 'function' ? options.fallbackCwd() : options.fallbackCwd;
    if (value === null) return null;
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  };
  /** docs 线检出根（@since task_1798415991026_31）：显式配置才有；undefined / null / 空白 = 没配（null）。 */
  const docsCwdOf = (): string | null => {
    if (options.docsCwd === undefined || options.docsCwd === null) return null;
    const value = typeof options.docsCwd === 'function' ? options.docsCwd() : options.docsCwd;
    if (value === null) return null;
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  };
  /**
   * **world 线检出根**（@since task_1798740693928_4）—— 按入参解析（逐条交付逐条仓）。
   * 判不出（钩子缺席 / 返回 null / 空白）⇒ null = **world 线交付不回退主根**。
   */
  const worldCwdOf = (input: MergeDeliveryInput): string | null => {
    if (options.worldCwdFor === undefined || options.worldCwdFor === null) return null;
    const value = options.worldCwdFor(input);
    if (value === null) return null;
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  };
  /**
   * 交付线声明解析（@since task_1798427409286_5）：入参优先，其次组合根钩子；都没有 ⇒ null（无声明）。
   * 词表外的值**不算声明**（不猜它指哪条线）：留痕一行后照无声明走 git 事实探测 —— 与 fallbackCwd /
   * docsCwd 的「空白 = 没配」同一形态，声明通道不引入第二个口径。
   */
  const declaredTargetRepoOf = (input: MergeDeliveryInput): TargetRepo | null => {
    const candidates: readonly unknown[] = [
      input.targetRepo,
      options.declaredTargetRepo === undefined || options.declaredTargetRepo === null
        ? null
        : options.declaredTargetRepo(input),
    ];
    for (const candidate of candidates) {
      if (typeof candidate !== 'string') continue;
      const trimmed = candidate.trim();
      if (trimmed.length === 0) continue;
      if (!isTargetRepoValue(trimmed)) {
        console.warn(
          `[Stratix][gateway] 交付线声明词表外（${trimmed.slice(0, 32)}），按无声明走 git 事实探测（branch=${input.branch}）`,
        );
        continue;
      }
      return trimmed;
    }
    return null;
  };

  /**
   * 闸的**并回落点**（@since task_1798616313701_50）—— 与 merge() 的交付线路由**同一把尺子**
   *   （声明优先 / git 事实探测，见文件头第 10 / 11 条）：docs 线交付 ⇒ docs 检出；其余 ⇒ 主根。
   *   why 要分根：闸问的是「并回落点眼里，这份交付登记的是哪一份」—— tip 与并回点 HEAD 树
   *   都是**根相关**的事实；拿别的根的 HEAD 比 ⇒ 同树豁免会误判（把没过的闸放过去）。
   */
  const gateRootOf = (input: MergeDeliveryInput): {
    readonly root: string;
    readonly docsLine: boolean;
    readonly worldLine: boolean;
    /** world 线但**判不出 world 检出**（承接实例未登记 / 检出不可用）⇒ 闸判不了（不拿主根比）。 */
    readonly worldRootMissing: boolean;
  } => {
    const cwd = cwdOf();
    const declared = declaredTargetRepoOf(input);
    if (declared === 'docs') return { root: docsCwdOf() ?? cwd, docsLine: true, worldLine: false, worldRootMissing: false };
    if (declared === 'world') {
      // world 线：并回落点 = **world 检出**（逐条交付逐条仓）。
      //   判不出 world 检出 ⇒ 闸判不了（worldRootMissing）—— 绝不拿主根的 HEAD 去比
      //   world 的 tip（那是拿错仓的事实当并回落点的事实 ⇒ 同树豁免会误判）。
      const worldRoot = worldCwdOf(input);
      return {
        root: worldRoot ?? cwd,
        docsLine: false,
        worldLine: true,
        worldRootMissing: worldRoot === null,
      };
    }
    if (declared === 'server') return { root: cwd, docsLine: false, worldLine: false, worldRootMissing: false };
    const deliveryLine = probeDeliveryLine(runner, cwd, input.baseCommit, timeoutMs);
    return deliveryLine === 'docs'
      ? { root: docsCwdOf() ?? cwd, docsLine: true, worldLine: false, worldRootMissing: false }
      : { root: cwd, docsLine: false, worldLine: false, worldRootMissing: false };
  };

  /**
   * 登记头 ↔ 分支 tip 一致性闸的**事实采集 + 判定**（@since task_1798616313701_50，只读、零副作用）。
   *
   * what：在给定并回落点解析交付分支 `refs/heads/<branch>` 的 tip，与登记头（信封
   *   workspace.headCommit）比较；不同 ⇒ 分叉。
   * 判定只有一份（@stratix-rts/task-engine 的 `judgeDeliveryHeadTip`）—— 本函数只**采集只读 git 事实**：
   *   rev-parse（tip）/ rev-list --count（独有提交数）/ diff --name-only（改动文件清单）/
   *   merge-base --is-ancestor（tip 是否已在基线血统上）/ 树比对（并回是不是空动作）。
   *   零副作用：不改引用、不并回、不动工作树、不落台账。
   * why 要两个「空动作」事实：并回路径的幂等门（门二 merge-base 祖先 / 门三 同树）命中时本来
   *   就回 already_merged —— 那两种形态**不得改变**（闸不该把它们拦成拒绝）。
   */
  const evaluateHeadTipIn = (root: string, input: MergeDeliveryInput): DeliveryHeadTipVerdict => {
    const branch = input.branch;
    const registeredHead = typeof input.headCommit === 'string' && input.headCommit.trim().length > 0
      ? input.headCommit.trim()
      : null;
    if (registeredHead === null) {
      return judgeDeliveryHeadTip({
        branch,
        registeredHead: null,
        branchTip: null,
        uniqueCommitCount: null,
        changedFiles: null,
        alreadyOnBaseline: null,
        sameTreeAsMergePoint: null,
        probeNote: '信封没有交付登记头（workspace.headCommit）',
      });
    }
    const tip = probeBranchTip(runner, root, branch, timeoutMs);
    if (tip.kind !== 'sha') {
      return judgeDeliveryHeadTip({
        branch,
        registeredHead,
        branchTip: null,
        uniqueCommitCount: null,
        changedFiles: null,
        alreadyOnBaseline: null,
        sameTreeAsMergePoint: null,
        probeNote: tip.kind === 'absent'
          ? `交付分支引用不在并回落点 ${root} 里（refs/heads/${branch} 缺席）`
          : (tip.detail ?? '分支 tip 探测判不了'),
      });
    }
    if (tip.sha === registeredHead) {
      // 快路径：登记头 == tip ⇒ 一致（并回的就是登记过的那份）。不跑差异统计（省探针）。
      return judgeDeliveryHeadTip({
        branch,
        registeredHead,
        branchTip: tip.sha,
        uniqueCommitCount: 0,
        changedFiles: [],
        alreadyOnBaseline: null,
        sameTreeAsMergePoint: null,
      });
    }
    // 分叉：采集差异形状（只读）+「并回是不是空动作」两个事实（既有「已并回」形态不得改变）。
    const uniqueCommitCount = probeUniqueCommitCount(runner, root, registeredHead, tip.sha, timeoutMs);
    const changedFiles = probeChangedFiles(runner, root, registeredHead, tip.sha, timeoutMs);
    // 「已并回」的比较对象 = **并回落点当前 HEAD**（合并真正落点）+ 信封里的原始分叉点
    //   （@since task_1798618741865_69 · R2）—— 旧口径只拿原始分叉点比：tip 被 no-ff 并回主线、
    //   主线随后又前进一个独立提交时，永远判不出「已并回」（tip 是分叉点的后代）⇒
    //   已并回的交付被误判成「分叉未并回」而阻断（违反「已并回不阻断」与「dry_run / 真合并同尺」）。
    //   信封的原始 baseCommit 继续参与判定（两个口径的并集），但**不改写、不伪造**它
    //   （交付线路由与回执仍用它）。
    const alreadyOnBaseline = probeAlreadyOnBaseline(runner, root, tip.sha, input.baseCommit, timeoutMs);
    // 同树事实与门三同款：比对**登记头**的树 vs 并回落点 HEAD 的树（门三判 already_merged 的那一把尺）。
    const sameTree = probeSameTree(runner, root, input, timeoutMs);
    // **rebase 重写链**的窄豁免证据（@since task_1798621012056_77 · R3）—— 只有「分叉且并回
    //   不是空动作」这条**异常路径**才问（正常路径零额外探针：并回是低频动作，闸位是热路径）。
    //   证据 = 两侧「不在并回落点基线血统上」的提交链的**逐提交 patch-id**；判不了 ⇒ null
    //   （不豁免、不猜）。豁免判定本身在 @stratix-rts/task-engine（判据只有一份）。
    const rebasedChain = (alreadyOnBaseline === true || sameTree.kind === 'same')
      ? null
      : probeRebasedChainFacts(runner, root, input.baseCommit, registeredHead, tip.sha, timeoutMs);
    return judgeDeliveryHeadTip({
      branch,
      registeredHead,
      branchTip: tip.sha,
      uniqueCommitCount,
      changedFiles,
      alreadyOnBaseline,
      sameTreeAsMergePoint: sameTree.kind === 'same' ? true : sameTree.kind === 'different' ? false : null,
      rebasedChain,
    });
  };

  /**
   * **同一套**守卫 + 合并流（门一 dirty / 门二 merge-base 幂等 / 门三 同树幂等 /
   *   门三半 登记头↔分支 tip 一致性闸 / no-ff 合并），在给定根里执行 —— 主根正路与回落正路走的是
   *   这一份，不存在第二把尺子。
   * 前置：该根的 HEAD 分支态已由调用方判过（门零留在 merge() 里，含回落裁定）。
   */
  const mergeIn = async (root: string, input: MergeDeliveryInput): Promise<DeliveryMergeReceipt> => {
    const base: Pick<DeliveryMergeReceipt, 'branch' | 'baseCommit'> = {
      branch: input.branch,
      baseCommit: input.baseCommit,
    };

    // 门一：working tree 只认 tracked 改动 —— 有 tracked 未提交改动就停手，绝不碰别人的现场；
    // 纯 `??` 未跟踪文件不算（新口径，见 hasTrackedChanges）。
    const dirty = run(runner, root, ['status', '--porcelain'], timeoutMs);
    if (dirty.status === null) {
      return {
        ...base,
        outcome: 'failed',
        mergeCommit: null,
        detail: tail(dirty.stderr) ?? 'git status 探测失败（git 不在或仓不可读）',
        scene: null,
      };
    }
    if (dirty.stdout.trim().length > 0 && hasTrackedChanges(dirty.stdout)) {
      return {
        ...base,
        outcome: 'dirty_tree',
        mergeCommit: null,
        detail: 'working tree 有 tracked 未提交改动，合并停手（绝不 stash / checkout / reset）',
        scene: root,
      };
    }
    // 门二：已并回就幂等返回（merge-base --is-ancestor 与 deliveryLineage 探针同口径）。
    //   R2 修法（@since task_1798618741865_69）：「基线」有**两个**口径 —— 信封里的**原始分叉点**
    //   与**并回落点当前 HEAD**（合并真正落点）。交付 tip 被 no-ff 并回 master 之后主线又前进时，
    //   拿原始分叉点比永远判不出「已并回」⇒ 已并回的交付被当成未并回（闸误阻断；真跑 git merge
    //   只会得到一句 "Already up to date"）。现在两个口径的**并集**判：任一基线已含 tip ⇒
    //   already_merged（并回是空动作 ⇒ 不产提交、HEAD / 引用 / 工作树一律不动）。
    if (probeAlreadyOnBaseline(runner, root, input.branch, input.baseCommit, timeoutMs) === true) {
      return { ...base, outcome: 'already_merged', mergeCommit: null, detail: null, scene: null };
    }

    // 门三：**同树幂等**（@since task_1797523891956_9）—— 交付头提交的树与当前 HEAD 树完全一致
    //   ⇒ 内容早已在基线里（实证：那份交付早已由另一个 commit 上了 master，交付分支本身不是
    //   基线祖先，merge-base 判不出来），再并一次只会产一个同树的空合并提交。
    //   ⇒ 判 already_merged，不产新提交、HEAD 不动。
    //   比不了（探针崩了）⇒ 按纪律落 failed（判不了 ≠ 判没了）；对象解不出来（不是探针崩）
    //   ⇒ 落回既有路径（merge 真要并一个不存在的分支，git 自己会报错走 failed）。
    const sameTree = probeSameTree(runner, root, input, timeoutMs);
    if (sameTree.kind === 'probe_failed') {
      return {
        ...base,
        outcome: 'failed',
        mergeCommit: null,
        detail: sameTree.detail ?? '同树比对探针失败（判不了，不猜）',
        scene: root,
      };
    }
    if (sameTree.kind === 'same') {
      return {
        ...base,
        outcome: 'already_merged',
        mergeCommit: null,
        detail: '交付头树与当前 HEAD 树一致（同树，已并回）',
        scene: null,
      };
    }

    // 门三半：**登记头 ↔ 分支 tip 一致性闸**（@since task_1798616313701_50）——
    //   并回的那份东西必须**恰好**是复核 / 登记过的那份（信封 workspace.headCommit vs 分支 tip）。
    //   实证 task_1798598851410_1：登记 head=0a334e6a、分支 tip=63e5abc2，tip 独含正式报告与
    //   L0/L3 原始产物 —— 只看登记头的闸会**漏掉正式交付**（`git merge --no-ff <branch>` 并的是
    //   tip = 没过复核 / 门禁 / 写范围审计的提交），而台账与复核证据记的却是登记头。
    //   位置：门三之后、窄门与 merge 之前 ⇒ dirty_tree / already_merged 两路既有形态逐字不变
    //   （幂等门先走，闸不截胡；「已并回」形态不被拦成拒绝）。
    //   拒绝时**零 git 副作用**：不产提交、不改引用、不动工作树、不落台账（纯读探针）。
    const headTip = evaluateHeadTipIn(root, input);
    if (headTip.blocking) {
      return {
        ...base,
        outcome: 'failed',
        mergeCommit: null,
        detail: headTip.why,
        scene: root,
        errorCode: DELIVERY_HEAD_TIP_DIVERGED_ERROR_CODE,
      };
    }

    // 窄门（@since task_1798577558521_1）：合并根里**没有这条分支引用**时，普通 `git merge`
    //   只会甩 "not something we can merge" 通用死因 —— 调用方无从机读处置。这里在动手前判：
    //   ① 引用在合并根里（present / unknown）⇒ 照旧 merge，正路一字不动；
    //   ② 引用确实不在（absent，git 活着）且**交付 worktree 本体找得到** ⇒ 结构化拒绝：
    //      outcome=failed + errorCode='branch_ref_not_in_merge_root' + detail 带**搬 ref** 指引
    //      （`git fetch <worktree目录> <branch>` 先把分支 ref 落进合并根再重发 stratix_delivery_merge；
    //      worktree 被检出保护拒收时改走 pack-objects / bundle —— 只指引，本层绝不自动改引用）。
    //   为什么不自动搬：改引用（update-ref / fetch 落 ref）是写动作，落盘侧的边界是「不改引用」
    //   （文件头禁止事项 2）—— 事实判给窄门，处置决定权留给父会话 / 人。
    //   放在门三之后、merge 之前：dirty / 幂等门先走（幂等判定只认树与 merge-base，引用缺席
    //   也判得出 already_merged，不该被窄门截胡），与既有守卫序零冲突。
    const refVerdict = branchRefVerdict(runner, root, input.branch, timeoutMs);
    if (refVerdict === 'absent') {
      const worktreePath = await resolveBranchWorktreePath(options, input);
      if (worktreePath !== null) {
        const branchRef = `refs/heads/${input.branch}`;
        const guide =
          `交付分支引用不在合并根 ${root} 里（${branchRef} 缺席）。` +
          `先在合并根执行 git fetch '${worktreePath}' ${input.branch} 把引用搬进来，再重发 stratix_delivery_merge；` +
          '交付 worktree 被检出保护拒收时，改用 git -C <worktree> pack-objects / git bundle 出包后入根（不改交付仓引用）';
        console.warn(`[Stratix][delivery-merge] ${guide}`);
        return {
          ...base,
          outcome: 'failed',
          mergeCommit: null,
          detail: guide,
          scene: root,
          errorCode: DELIVERY_MERGE_ERROR_BRANCH_REF_NOT_IN_MERGE_ROOT,
        };
      }
      // worktree 本体找不到 / 判不了 ⇒ 不猜（可能是分支真的被删了）——降级为既有通用死因，
      //   照旧让 git merge 自己报 "not something we can merge" 走 failed（行为与引入前逐字一致）。
    }

    // 显式复核裁决并回（@since task_1798569526236_40 · R2）：资格门由工具层强开，落盘侧守卫一条不放宽 ——
    //   守卫全过、真要动手的这一刻留一行进程日志（账本 / 回执 / checkpoint 在工具层，本文件不写审计）。
    const overrideEvidence = input.reviewOverride ?? null;
    if (overrideEvidence !== null) {
      console.warn(
        `[Stratix][delivery-merge] review_override 并回：branch=${input.branch} 复核人=${overrideEvidence.reviewer} `
        + `抽查范围=${overrideEvidence.sampledScope} 理由=${overrideEvidence.reason}`
        + '（资格门由 review_override 显式裁决强开；落盘侧守卫不因它放宽）',
      );
    }
    const merged = run(runner, root, ['merge', '--no-ff', '--no-edit', input.branch], timeoutMs);
    const mergedOk = merged.status === 0;
    let mergeCommit: string | null = null;
    if (mergedOk) {
      const commit = run(runner, root, ['rev-parse', 'HEAD'], timeoutMs);
      mergeCommit = commit.status === 0 ? commit.stdout.trim() : null;
    }
    if (mergedOk) {
      return { ...base, outcome: 'merged', mergeCommit, detail: null, scene: null };
    }
    return {
      ...base,
      outcome: 'failed',
      mergeCommit: null,
      detail: tail(merged.stderr || merged.stdout) ?? 'git merge 失败（无 stderr）',
      // git 探测本身没跑成（status null）= 没有「现场」可言；跑成了但失败 = 现场就是该根。
      scene: merged.status === null ? null : root,
    };
  };

  /**
   * docs 线交付的路由（@since task_1798415991026_31 · 文件头禁止事项 10）：
   *   配了 docs 检出且其 HEAD 在 docs/product-atlas 上 ⇒ 该检出里跑同一套合并流（mergeIn）；
   *   否则 ⇒ 幂等识别（交付头已在 docs/product-atlas 血统上 ⇒ already_merged）→ 真未并回才 failed。
   *   任何一条路都**不**在主根里 merge（文档线分叉并进 master = 落错仓）。
   */
  const routeDocsLineDelivery = async (input: MergeDeliveryInput, whyDocs: string): Promise<DeliveryMergeReceipt> => {
    const base: Pick<DeliveryMergeReceipt, 'branch' | 'baseCommit'> = {
      branch: input.branch,
      baseCommit: input.baseCommit,
    };
    const docsRoot = docsCwdOf();
    if (docsRoot !== null) {
      // docs 检出也要过**同一道**分支态守卫：游离头 / 判不了 ⇒ 不并（与回落检出同口径）。
      const docsHead = probeHeadState(runner, docsRoot, timeoutMs);
      if (docsHead.onBranch === null) {
        return {
          ...base,
          outcome: 'failed',
          mergeCommit: null,
          detail: `${whyDocs}；docs 检出判不了分支态（${docsRoot}）：${docsHead.detail ?? '不猜'}`,
          scene: null,
        };
      }
      if (docsHead.onBranch === false) {
        return {
          ...base,
          outcome: 'failed',
          mergeCommit: null,
          detail: `${whyDocs}；docs 检出不在分支上（detached at ${docsHead.sha ?? 'unknown'}，${docsRoot}），不并`,
          scene: docsRoot,
        };
      }
      // 分支名逐字核对：并回目标只有 docs/product-atlas 这一条线（检出门在别的分支上 ⇒ 不猜意图）。
      if (docsHead.ref !== `refs/heads/${DOCS_LINE_BRANCH}`) {
        return {
          ...base,
          outcome: 'failed',
          mergeCommit: null,
          detail: `${whyDocs}；docs 检出（${docsRoot}）当前在 ${docsHead.ref ?? '未知分支'} 上，不在 ${DOCS_LINE_BRANCH} 上，不并`,
          scene: docsRoot,
        };
      }
      const receipt = await mergeIn(docsRoot, input);
      const via = `${whyDocs} → 并回 docs 检出 ${docsRoot}`;
      return {
        ...receipt,
        // 成功 / 幂等也写实际合并根（docs 检出）；失败路 receipt.scene 已是 docs 根或 null，原样保留。
        scene: receipt.scene ?? docsRoot,
        detail: receipt.detail === null ? via : `${via}：${receipt.detail}`,
      };
    }
    // 没配 docs 检出：幂等门先走（零副作用）—— 交付头 / 分支已在 docs/product-atlas 血统上 ⇒ already_merged。
    const subject = input.headCommit?.trim() || input.branch;
    if (
      mergeBaseIsAncestor(runner, cwdOf(), subject, DOCS_LINE_LINEAGE_REF, timeoutMs)
      || mergeBaseIsAncestor(runner, cwdOf(), subject, DOCS_LINE_BRANCH, timeoutMs)
    ) {
      return {
        ...base,
        outcome: 'already_merged',
        mergeCommit: null,
        detail: `${whyDocs}；交付已在 ${DOCS_LINE_BRANCH} 血统上（docs 检出未配置，未重跑 git merge）`,
        scene: null,
      };
    }
    return {
      ...base,
      outcome: 'failed',
      mergeCommit: null,
      detail:
        `${whyDocs}，不并回 master；docs 检出未配置（${DOCS_LINE_CHECKOUT_ENV}）—— `
        + `把它设为 ${DOCS_LINE_BRANCH} 的检出路径并重启服务（在 docs 检出里并回），`
        + `或在 docs 检出里人工 git merge --no-ff ${input.branch}`,
      scene: null,
    };
  };

  /**
   * **world 线交付的路由**（@since task_1798740693928_4 · 与 docs 路由同款纪律）：
   *   world 交付并回 **world 检出**，绝不在 server 集成根里 merge
   *   （把 world 的整条分叉并进 server master = 落错仓的事故本身；
   *   真机症状：scene=/home/hotjp/Work/stratix-autopilot + 「分支不是可合并物」——
   *   因为 world 的分支引用在 server 仓里根本不存在）。
   *
   *   ① world 检出判不出（承接实例未登记 / 检出不可用）⇒ **结构化拒收**（不回退主根）；
   *   ② world 检出不在 master 上 / 判不了分支态 ⇒ 拒收（不猜意图，与 docs 路由同尺）；
   *   ③ 成立 ⇒ 在该检出里跑**同一套**守卫 + no-ff 合并流（mergeIn，不存在第二把尺子），
   *      回执 scene 写实际合并根。
   */
  const routeWorldLineDelivery = async (
    input: MergeDeliveryInput,
    whyWorld: string,
  ): Promise<DeliveryMergeReceipt> => {
    const base: Pick<DeliveryMergeReceipt, 'branch' | 'baseCommit'> = {
      branch: input.branch,
      baseCommit: input.baseCommit,
    };
    const worldRoot = worldCwdOf(input);
    if (worldRoot === null) {
      // 判不出 world 检出 ⇒ **不回退 server 集成根**（回退 = 把 world 的提交并进 server 主线）。
      return {
        ...base,
        outcome: 'failed',
        mergeCommit: null,
        detail:
          `${whyWorld}；world 检出判不出（承接实例未在项目注册表登记 / 登记检出不可用）—— `
          + '不并回 server 集成根（world 的提交并进 server 主线 = 落错仓）',
        scene: null,
      };
    }
    const worldHead = probeHeadState(runner, worldRoot, timeoutMs);
    if (worldHead.onBranch === null) {
      return {
        ...base,
        outcome: 'failed',
        mergeCommit: null,
        detail: `${whyWorld}；world 检出判不了分支态（${worldRoot}）：${worldHead.detail ?? '不猜'}`,
        scene: null,
      };
    }
    if (worldHead.onBranch === false) {
      return {
        ...base,
        outcome: 'failed',
        mergeCommit: null,
        detail: `${whyWorld}；world 检出不在分支上（detached at ${worldHead.sha ?? 'unknown'}，${worldRoot}），不并`,
        scene: worldRoot,
      };
    }
    // 分支名逐字核对：world 的并回目标只有 master 这一条线（检出门在别的分支上 ⇒ 不猜意图）。
    if (worldHead.ref !== `refs/heads/${WORLD_LINE_BRANCH}`) {
      return {
        ...base,
        outcome: 'failed',
        mergeCommit: null,
        detail: `${whyWorld}；world 检出（${worldRoot}）当前在 ${worldHead.ref ?? '未知分支'} 上，不在 ${WORLD_LINE_BRANCH} 上，不并`,
        scene: worldRoot,
      };
    }
    const receipt = await mergeIn(worldRoot, input);
    const via = `${whyWorld} → 并回 world 检出 ${worldRoot}`;
    return {
      ...receipt,
      scene: receipt.scene ?? worldRoot,
      detail: receipt.detail === null ? via : `${via}：${receipt.detail}`,
    };
  };

  return {
    /**
     * 交付**登记头 ↔ 分支 tip 一致性检查**（@since task_1798616313701_50）—— **只读、零副作用**。
     *
     * what：在**并回落点**解析交付分支 `refs/heads/<branch>` 的 tip，与登记头（信封
     *   workspace.headCommit）比较；不同 ⇒ 分叉（并回会把没复核过的提交带进主线 ⇒ 拒）。
     *   判定只有一份（@stratix-rts/task-engine 的 `judgeDeliveryHeadTip`）：本方法只采集只读 git 事实。
     *   两个入口（dry_run 预检 / 真合并）拿到的 verdict 一致 —— **同尺**。
     * 零副作用：不改引用、不并回、不动工作树、不落台账（纯读探针：rev-parse / rev-list / diff /
     *   merge-base / 树比对）。
     */
    checkHeadTip(input: {
      readonly branch: string;
      readonly baseCommit: string;
      readonly headCommit: string | null;
      readonly instanceId?: string | null;
    }): DeliveryHeadTipVerdict {
      const mergeInput: MergeDeliveryInput = {
        branch: input.branch,
        baseCommit: input.baseCommit,
        headCommit: input.headCommit,
        ...(typeof input.instanceId === 'string' && input.instanceId.trim().length > 0
          ? { instanceId: input.instanceId.trim() }
          : {}),
      };
      const gate = gateRootOf(mergeInput);
      // world 线但**判不出 world 检出** ⇒ 闸判不了（不拿主根比 world 的 tip）：
      //   「拿别的根的 HEAD 比」= 拿错仓的事实当并回落点的事实 ⇒ 同树豁免会误判。
      if (gate.worldRootMissing) {
        return {
          kind: 'unknown',
          blocking: false,
          branch: input.branch,
          registeredHead: input.headCommit,
          branchTip: null,
          uniqueCommitCount: null,
          changedFiles: null,
          rebasedChain: null,
          why: 'world 检出判不出（承接实例未登记 / 登记检出不可用）—— 判不了并回资格，不拿主根比',
        };
      }
      return evaluateHeadTipIn(gate.root, mergeInput);
    },

    /**
     * 合并一条已交付的分支回它的基线（git merge --no-ff）。
     * 失败返回结构化回执（**不抛错**）—— 现场保留，工具层负责映射 MCP 错误信封。
     */
    async merge(input: MergeDeliveryInput): Promise<DeliveryMergeReceipt> {
      const cwd = cwdOf();
      const base: Pick<DeliveryMergeReceipt, 'branch' | 'baseCommit'> = {
        branch: input.branch,
        baseCommit: input.baseCommit,
      };

      // 门零之前：**supersede 快速放行道**（@since task_1798560169407_3）—— 调用方
      //   显式裁决「不重放 diff、记 superseded 终态」时，这里就停：零 git 动作
      //   （读探针也不跑 —— 放行道只认调用方的裁决，不做自己的门禁），直接回
      //   结构化回执；mergeCommit=null（没并成任何东西），scene=null（没有现场
      //   —— 没动过工作区，无需人工接手）。
      if (input.supersede === true) {
        return {
          ...base,
          outcome: 'superseded',
          mergeCommit: null,
          detail: 'supersede 快速放行：调用方显式裁决，本交付不做真合并，直接记 superseded 终态（零 git 动作）',
          scene: null,
        };
      }

      // 门零之前：**docs 线交付识别 + 路由**（@since task_1798415991026_31；声明优先
      //   @since task_1798427409286_5）—— 派单面显式声明 target_repo 时**声明赢过 git 事实**
      //   （声明 docs ⇒ 照文档线处置；声明 server / world ⇒ 照主线路径；探测结论只作对照，
      //   冲突 ⇒ console.warn 留痕一行 + 回执 detail 点明，绝不静默）；没有声明 ⇒ 识别照
      //   git 事实（既有行为逐字不变）。'main' / 'unknown' 都落回下面的既有路径
      //   （unknown = 探针判不了 ⇒ 不猜、不误路由）。
      const declared = declaredTargetRepoOf(input);
      const deliveryLine = probeDeliveryLine(runner, cwd, input.baseCommit, timeoutMs);
      if (declared === 'docs') {
        if (deliveryLine === 'main') {
          console.warn(
            `[Stratix][gateway] 交付线声明与 git 事实冲突（以声明为准）：branch=${input.branch} `
            + `declared=docs probe=main（baseCommit=${input.baseCommit.slice(0, 12)}）`
            + '—— 若声明有误请改派单合同，勿在本仓 master 里手工并回',
          );
        }
        const probeNote = deliveryLine === 'docs'
          ? 'git 事实探测同判 docs'
          : deliveryLine === 'main'
            ? 'git 事实探测判 main，冲突以声明为准'
            : 'git 事实探测判不了，以声明为准';
        return await routeDocsLineDelivery(input, `docs 线交付（派单声明 target_repo=docs；${probeNote}）`);
      }
      if (declared === 'world') {
        // world 线（@since task_1798740693928_4）：并回 **world 检出**，绝不并回 server 集成根。
        //   git 事实探测在**主根**里问（world 的 baseCommit 在 server 仓里根本不存在 ⇒
        //   探测多半判不了）—— 声明赢过探测（与 docs 线同一款纪律），冲突留痕不静默。
        if (deliveryLine === 'docs') {
          console.warn(
            `[Stratix][gateway] 交付线声明与 git 事实冲突（以声明为准）：branch=${input.branch} `
            + `declared=world probe=docs（baseCommit=${input.baseCommit.slice(0, 12)}）`
            + '—— 照 world 线路由并回，请人工核对这条单是否派错了仓',
          );
        }
        const probeNote = deliveryLine === 'docs'
          ? 'git 事实探测同判 docs（以声明为准）'
          : deliveryLine === 'main'
            ? 'git 事实探测判 main（在主根里问，跨仓多半判不出来），以声明为准'
            : 'git 事实探测判不了，以声明为准';
        return await routeWorldLineDelivery(input, `world 线交付（登记事实 / 派单声明 target_repo=world；${probeNote}）`);
      }
      if (declared === 'server') {
        if (deliveryLine === 'docs') {
          console.warn(
            `[Stratix][gateway] 交付线声明与 git 事实冲突（以声明为准）：branch=${input.branch} `
            + `declared=server probe=docs（baseCommit=${input.baseCommit.slice(0, 12)}）`
            + '—— 照主线路径并回，请人工核对这条单是否派错了仓',
          );
        }
        // 声明 server ⇒ 不走 docs 路由，落回下面的既有主线路径（门零 / mergeIn）。
      } else if (deliveryLine === 'docs') {
        return await routeDocsLineDelivery(
          input,
          `docs 线交付（分叉点 ${input.baseCommit.slice(0, 12)} 在 ${DOCS_LINE_BRANCH} 血统上）`,
        );
      }

      // 门零：**分支态守卫**（@since task_1797523891956_9）—— HEAD 不在任何分支上（游离头）时
      //   合并会产出一个没有引用指向的提交（发版部署把项目根置于 detached HEAD 是有意行为；
      //   实证里那次回执 outcome=merged、审计记 merged，但 master/origin 一动不动 —— 照回执
      //   当「已并回」就静默丢交付）。所以游离头直接停手：failed + 死因写明 detached at <sha>，
      //   不产提交、不清洗现场（failed_is_truth，人来接手）。
      const headState = probeHeadState(runner, cwd, timeoutMs);
      if (headState.onBranch === null) {
        return {
          ...base,
          outcome: 'failed',
          mergeCommit: null,
          detail: headState.detail ?? 'HEAD 分支态判不了（不猜）',
          scene: null,
        };
      }
      if (headState.onBranch === false) {
        const whyDetached = `主根 detached at ${headState.sha ?? 'unknown'}`;
        // 开发检出的回落（@since task_1797783090699_42 · mission_1797782119156_51 缺口）：
        //   **只认显式配置** —— 没配回落根就走下面这条既有拒绝路（第 6 条守卫语义逐字不变，
        //   不静默放宽：没有引用指向的孤儿合并提交照旧不产）。
        const fallbackRoot = fallbackCwdOf();
        if (fallbackRoot !== null) {
          // 回落检出自身也要过**同一道**分支态守卫：不在分支上 / 判不了 ⇒ 不回落，照 failed 落。
          const devHead = probeHeadState(runner, fallbackRoot, timeoutMs);
          if (devHead.onBranch === null) {
            // 判不了（git 不在 / 仓不可读）⇒ 没有「现场」可言，scene=null（不猜）。
            return {
              ...base,
              outcome: 'failed',
              mergeCommit: null,
              detail: `${whyDetached} → 回落检出判不了分支态（${fallbackRoot}）：${devHead.detail ?? '不猜'}`,
              scene: null,
            };
          }
          if (devHead.onBranch === false) {
            return {
              ...base,
              outcome: 'failed',
              mergeCommit: null,
              detail: `${whyDetached} → 回落检出也不在分支上（detached at ${devHead.sha ?? 'unknown'}，${fallbackRoot}），不回落`,
              scene: cwd,
            };
          }
          // 回落成立：在开发检出里跑**同一套**守卫 + no-ff 合并流（mergeIn，不存在第二把尺子）。
          const receipt = await mergeIn(fallbackRoot, input);
          const via = `${whyDetached} → 回落 ${fallbackRoot}`;
          return {
            ...receipt,
            // 成功 / 幂等也写实际合并根（回落检出）；失败路 receipt.scene 已是回落根或 null，原样保留。
            scene: receipt.scene ?? fallbackRoot,
            detail: receipt.detail === null ? via : `${via}：${receipt.detail}`,
          };
        }
        // 没配回落根：**幂等门先走**（@since task_1798154863587_1）—— 幂等判定零副作用，
        //   先问幂等再拒（completed 已并回的交付不该死在门零：2026-12-25 06:4x 实证，
        //   门零把幂等门挡在身后 ⇒ completed 交付收割死锁）。真未并回才走门零拒收 ——
        //   信封带变量名与一行修复线索（不再只甩 detached at <sha>）。
        const idempotent = probeGateZeroIdempotent(runner, cwd, input, timeoutMs);
        if (idempotent !== null) return idempotent;
        return {
          ...base,
          outcome: 'failed',
          mergeCommit: null,
          detail:
            `HEAD 不在分支上（${whyDetached}），现场不清洗；` +
            '回落根未配置（STRATIX_DELIVERY_MERGE_DEV_CHECKOUT）—— ' +
            '把它设为开发检出路径并重启服务（回落正门），或将交付人工并回基线',
          scene: cwd,
        };
      }

      // 门一/二/三 + no-ff 合并：**同一套**合并流（mergeIn）在主根里走一遍 ——
      //   分支态守卫（门零）留在上面（含回落裁定），主根正路与回落正路共用一份合并流。
      return await mergeIn(cwd, input);
    },

    /** 已并回判定（毫秒级只读；探测不了按「没有」落地 —— merge-base 的退出码口径）。 */
    isMerged(input: { readonly headCommit: string; readonly baseCommit: string }): boolean {
      return mergeBaseIsAncestor(runner, cwdOf(), input.headCommit, input.baseCommit, timeoutMs);
    },
  };
}

export type DeliveryMergeNode = ReturnType<typeof createDeliveryMergeNode>;

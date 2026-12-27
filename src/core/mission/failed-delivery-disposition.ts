/**
 * 文件职责：**failed 任务的编组相位判据 · 交付状态维度**（@since task_1797854573942_16）——
 *   「这次失败留下了什么」这一维的判据、处置词表与留痕文案（纯函数，零 IO）。
 *
 * 背景（三例同族死 + 判据矛盾，判据真相以源码为准）：
 *   - R1（task_1797853659237_7）：dsh 车道凭据缺失 ⇒ CLI `nonzero_exit`、**零改动零快照** ——
 *     分类码既不在 hold 名单（`mission-machine.ts` 的 `HOLD_ON_TASK_FAILURE_CODES`）也不在
 *     运营死因名单（`mission-deferral.ts` 的 `OPERATIONAL_FAILURE_CODES`）⇒ 既有 `abort` 档
 *     ⇒ 编组任务被连坐烧成 `cancelled` 墓碑（真机证据：mission-settlements.jsonl 的
 *     `{"missionId":"mission_1797853604548_2","phase":"cancelled"}`）；
 *   - m35（task_1797849834803_21）：门禁全绿后死在「写交付报告」步（墙钟 38min 判死）——
 *     **交付快照已成形**（登记处 head 提交 d3d0f3a9 在册），父会话只能手工
 *     `git merge --no-ff` + `stratix_delivery_merge rescue=true` 梯二补台账绕行；
 *   - m5-R1（task_1797822442958_5）：墙钟判死（验证排程太贵）⇒ 运营死因改道 ⇒ 编组回 `pending`。
 *
 * why 要补这一维：既有判据**只看失败分类码**（答「谁的责任」），看不见**交付状态**
 *   （答「留下了什么」）—— 两维合起来才是完整的相位判据：
 *   - **分类码维**（既有，逐字不变）：`@stratix-rts/task-engine` 的 `missionDispositionForTaskFailure`
 *     （崩溃改判 / idle 通道病改道 / hold 名单 / abort 兜底）与 `mission-deferral.ts` 的
 *     运营死因名单（回 `pending` 可重派）。本文件**只读**它们的结论，不另抄一份；
 *   - **交付状态维**（本文件）：零交付 ⇒ 没有可复核的东西 ⇒ 编组**不收尾**（回 `pending` 可重派）；
 *     快照已成形 ⇒ 有东西可复核 / 可并回 ⇒ 编组**不连坐 `cancelled`**（落 `awaiting_review` 待父会话裁决）。
 *
 * 判据单源：本文件是交付状态维的**唯一**判据（消费面：app 侧 `task-service` 的编组分流、
 *   gateway 侧 `mission-report` 的回报面）。既有分类码维的判据仍在包内
 *   （`missionDispositionForTaskFailure` 的处置词表四值一个字没动）。
 *
 * 为什么不把新维度塞进包里的 `missionDispositionForTaskFailure`：交付状态维是**新增**的一维，
 *   当时的落点纪律是「新维度只能落在 `src/` 侧，但它必须**只有一份**（两处各写一份必然漂）」
 *   （`packages/task-engine/**` 那时是禁改区）。分类码维的**运营死因名单**已于
 *   task_1797882798390_22 收编进包内（单一出处），但**交付状态维**仍留在本文件 ——
 *   它判的是「留下了什么」，与分类码维是**两把尺**，不许互相覆盖。
 *
 * @since task_1798398900664_22 **失联探测 timeout 判死纳入可重派失败名单（hold 档）**：
 *   失联探测处置链（`src/stratix-gateway/service/probe-dispatch-disposition.ts`）判定
 *   「失联探测 timeout」后自动把仍写着 running 的任务落 failed，失败理由首句带人话前缀
 *   `空闲超时：`（`PROBE_TIMEOUT_FAILURE_PREFIX`）⇒ 引擎 `taskFailureCode` 反推出失败分类码
 *   **`idle_timeout`**（本文件转发包内那份常量 `IDLE_TIMEOUT_FAILURE_CODE`，不另抄一份字面量）。
 *   真机事故（task_1798397072645_9 · openclaw 断流误杀，WIP 628 行完整）：任务 failed 后
 *   编组 `mission_1798370385200_16` 被连坐打成 `cancelled`（终态不可 reopen）⇒ 父会话只能
 *   新建 R2 编组任务 + 手工补 WIP 提交兜底 —— **代价不该由调用方承担**。
 *   本单补的档：**该分类码 且 登记处该任务有非空 WIP 快照** ⇒ `hold`（可重派失败）——
 *   任务如实落 failed，编组**不连坐 `cancelled`**（留在原相位，可对同一编组任务重派）。
 *   零 WIP / 其它分类码 ⇒ 行为**逐字不变**（既有 `reassign` 通道病改道 / 既有兜底）。
 *
 * 术语（照 docs/UBIQUITOUS-LANGUAGE.md）：「交付」= 角色任务在托管工作区里留下的成果；
 *   「收尾快照（WIP 快照）」= 任务终态时自动落的 WIP commit（`task-workspace-lifecycle-node.ts`）；
 *   「编组任务」= mission；「待复核」= `awaiting_review` 相位。
 */

import {
  MISSION_DEFERRED_AUDIT_EVENT,
  missionDeferNote,
  missionDeferralDecision,
  missionKeptRunningNote,
  MISSION_REPORT_MISSING_FAILURE_CODE,
  IDLE_TIMEOUT_FAILURE_CODE,
  OPERATIONAL_FAILURE_CODES,
  RATE_LIMITED_FAILURE_CODE as PACKAGED_RATE_LIMITED_FAILURE_CODE,
  VERIFICATION_ENVIRONMENT_UNAVAILABLE_FAILURE_CODE,
  ZERO_CHANGE_FAILURE_CODE,
  isOperationalFailureCode,
} from '@stratix-rts/task-engine';

/** 失败任务留下的交付状态（交付状态维的取值）。 */
export type FailedDeliveryState =
  /** 零交付：工作区没有长出任何提交（head == 基点），或压根没有工作区。 */
  | 'none'
  /** 快照已成形：工作区分支长出了提交（head ≠ 基点）—— 有东西可复核 / 可并回。 */
  | 'formed'
  /** 判不了：提交指称不可用（缺基点 / 缺 head / 字面量 "null"）—— 判不了 ≠ 判没了。 */
  | 'unknown';

/** 提交指称可判定：非空白、非 null、非字面量 `"null"`（信封 JSON 往返会把空值落成字面量）。 */
function isUsableCommit(value: string | null | undefined): value is string {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  return trimmed.length > 0 && trimmed.toLowerCase() !== 'null';
}

/**
 * 交付状态判定（纯函数）。
 *
 * 判据：`head` 与 `base` 都可判定 **且** `head ≠ base` ⇒ 快照已成形（分支长出过提交）；
 *   `head` 与 `base` 相等（分叉点起没长过任何提交）⇒ 零交付；两者任一不可判定 ⇒ 判不了。
 *
 * why 不看「改动清单」：失败任务上改动清单（`workspace.diff`）可能缺（现场已回收），
 *   而 head/base 是**登记处**（`task-workspaces/registry.json`）与信封 `workspace` 段里
 *   **终态也写**的事实（`task-workspace-lifecycle-node.ts` 的 settle 对 completed / failed
 *   一视同仁地落 head 提交）—— 判据要落在**终态也拿得到**的事实上。
 */
export function failedDeliveryState(input: {
  readonly headCommit?: string | null;
  readonly baseCommit?: string | null;
}): FailedDeliveryState {
  const head = input.headCommit ?? null;
  const base = input.baseCommit ?? null;
  if (!isUsableCommit(head) || !isUsableCommit(base)) return 'unknown';
  return head.trim() === base.trim() ? 'none' : 'formed';
}

/**
 * **门禁红 / 人为否决类**失败码 —— 这几条的编组处置**逐字不变**（连坐 `cancelled`）。
 *
 * 逐条列明依据：
 * - `verification_failed` / `write_scope_violation` / `delivery_evidence_incomplete` /
 *   `node_modules_real_directory` —— 门禁自己红的结论（`mission-machine.ts` 的
 *   `GATE_SEMANTIC_FAILURE_CODES`）：交付**被明确否决**，新维度不许覆盖它（覆盖即绕过门禁）；
 * - `size_limit_exceeded` —— 交付体积超限，同属门禁红（`delivery-gates.ts` 的体积守卫）；
 * - `proxy_rejected` —— 父会话**人工拒收**（`worker-result.ts`）：这是人的决定，不是环境问题，
 *   编组该随这次拒收一起中止（docs/MISSION-GOVERNANCE.md「代位拒收」小节已钉）；
 * - `aborted` —— 人为中断（`result.ts` 前缀表「已中断」）：人叫停的活儿，编组照旧中止。
 */
export const FAILED_ABORT_EXEMPT_FAILURE_CODES: ReadonlySet<string> = new Set([
  'verification_failed',
  'write_scope_violation',
  'delivery_evidence_incomplete',
  'node_modules_real_directory',
  'size_limit_exceeded',
  'proxy_rejected',
  'aborted',
]);

/**
 * **上游限流**的失败分类码（人话前缀「CLI 触发上游限流：」）—— **转发包内那份**
 * （@since task_1797882798390_22：单一出处回到包内 `mission-deferral.ts` 的
 * `RATE_LIMITED_FAILURE_CODE`，本文件不再就地写死字面量）。
 *
 * why 保留这个名字：消费面（app 侧 `task-service` / gateway 侧 `mission-report`）的 import 面
 *   **一个字不改**（导出名不变，只是实现从「就地写死」换成「转发包内」）。
 *
 * 判据（前缀 ⇒ 码）仍只有 `taskFailureCode` 一份，本常量不重复判前缀。
 */
export const RATE_LIMITED_FAILURE_CODE = PACKAGED_RATE_LIMITED_FAILURE_CODE;

/**
 * **运营死因名单（src 侧别名）** = **包内那份名单本身**（@since task_1797882798390_22：
 * 第四类「上游限流」已收编进包内 ⇒ 单一出处回到 `@stratix-rts/task-engine`；
 * 本文件的导出名保留，消费面 import 面一个字不改）。
 *
 * what：失败分类码 ∈ 这份名单 ⇒ 归因在**车道 / 预算 / 时序 / 上游容量**，不在「这单做砸了」
 *   ⇒ 这条失败**不连坐**编组任务（连坐 ⇒ 编组被烧成 `cancelled` 墓碑，夜间不可恢复、
 *   交付悬空、父会话只能手工 cancel 再重建）。
 *
 * 第四类 `rate_limited`（上游限流）的依据（真机取证，2026-12-21 夜 CC 计划级 429）：
 * - **失败面**：全量统计 **74 条** `rate_limited` 失败任务（文案统一是「CLI 触发上游限流：
 *   429 已达到 Token Plan 用量上限…(2056)」，`artifacts` **全空** ⇒ 没有交付物可复核），
 *   涉 **50** 条编组任务；
 * - **连坐面**：world-snapshot 仍留存的 7 条涉限流编组**全部**是 `cancelled` 墓碑
 *   （连坐原因清一色「挂载任务 … failed 连坐中止（…分类码=rate_limited…）」）：
 *   `mission_1797792137036_6` / `mission_1797792312046_11` / `mission_1797793475539_21` /
 *   `mission_1797813004766_3` / `mission_1797818111358_25` / `mission_1797854362789_18` /
 *   `mission_1797854548508_21`；
 * - **同编组对照**（`mission_1797854548508_21` 两条检查点）：
 *   先一条 `wall_clock_timeout`（运营死因）⇒「延后（pending）：事件=mission_deferred；
 *   死因=wall_clock_timeout（运营死因）」—— **同一个编组上运营死因已经能回 pending**；
 *   紧接着一条 `rate_limited` ⇒「取消（cancelled）：来源=task-failed；原因=…分类码=rate_limited」
 *   —— 连坐烧掉。**同一条编组上两类死因待遇相反**，就是本单要治的口子；
 * - **父会话的代价**（m50 实证，`mission_1797860457732_50`）：夜间 CC 不可用时父会话只能手工
 *   `mission_cancel` 释放名额（检查点原文「CC(new-api 计划级 429 2056)夜间无充值不可用；
 *   brief 已存档待 CC 恢复重建，先释放 WIP 名额给可执行车道」），再重建
 *   （`mission_1797877196002_136`）—— 这正是「回 pending 可重派」要省掉的手工绕行。
 *
 * why 本文件这份现在是**别名**而不是第二份名单（@since task_1797882798390_22）：
 *   第四类 `rate_limited` 已收编进**包内** `OPERATIONAL_FAILURE_CODES`
 *   （`packages/task-engine/src/mission-deferral.ts`）⇒ 「什么算运营死因」回到**单一出处**。
 *   本文件保留导出名（消费面 import 面一个字不改），但它指向的是**同一个 Set 对象**
 *   ⇒ 结构上不可能再漂；包内判据即完整判据（`missionDeferralDecision` 原生认第四类）。
 *
 * why 第四类当初落在 `src/` 而不是包内（历史留档）：`packages/task-engine/**` 当时是 m62 的
 *   **红线**（禁改）—— 包内那份 `OPERATIONAL_FAILURE_CODES` 与钉着它的包内测试一个字没动；
 *   新维度只能落 `src/` 侧，但它必须**只有一份**（两处各写一份必然漂）⇒ 就是本文件这一份。
 *   本单（task_1797882798390_22）撤掉那条红线 ⇒ 第四类收编回包内，本文件那份降级为别名。
 */
export const OPERATIONAL_FAILURE_CODES_EXTENDED: ReadonlySet<string> = OPERATIONAL_FAILURE_CODES;

/** 失败分类码 ∈ 运营死因名单？（转发包内那份 —— 名单只有一处） */
export function isOperationalFailureCodeExtended(code: string | null): boolean {
  return isOperationalFailureCode(code);
}

/**
 * **运营死因改道的裁决**（转发包内那份，@since task_1797882798390_22）。
 *
 * what：失败分类码 ∈ 运营死因名单**且**该编组下**无其他在办挂载任务**
 *   ⇒ 相位回 `pending`（可再次 confirm 重派）；还有在办兄弟任务 ⇒ 相位不动（只留痕）。
 *
 * why 现在直接转发包内 `missionDeferralDecision`（**行为逐字不变**）：
 *   第四类 `rate_limited` 已收编进**包内名单** ⇒ **包内判据即完整判据**，
 *   不再需要「先请包内判、`not-operational` 时再补判」那套两层判据。
 *   「什么算在办」仍用包内那份 `DEFERRAL_BLOCKING_TASK_STATUSES`（不另抄一把尺）。
 */
export function operationalFailureDeferralDecision(input: {
  readonly failureCode: string | null;
  readonly otherMountedTaskStatuses: readonly string[];
}): 'deferred' | 'kept-running' | 'not-operational' {
  return missionDeferralDecision(input);
}

/**
 * 一次失败留下的**交付事实**（交付状态 + 指名哪笔交付 + 两项复核事实）。
 *
 * why 带上 head 提交：留痕要指名**哪一笔**交付快照（审计链不许只说「有交付」），
 *   父会话据此能直接去并回那一笔。
 *
 * why 还带上两项复核事实（门禁判红码 / 内容级判空）：交付状态维要判三件事 ——
 *   ① **有没有交付物**（提交级：分支长没长过提交）；
 *   ② **有没有内容**（内容级：复核说改动清单是不是空的）—— worker 落一个**空提交**
 *      也会让 `head ≠ base`，但那份交付没有内容，按内容判才准；
 *   ③ **这份交付是不是被门禁判死了**（复核判红）—— 门禁红的交付**被明确否决**，
 *      不许从「连坐中止」里捞出来，也不许并回基线。
 *   后两项只在**复核真跑过**时才有值（验尸 / 交付复核）；没跑过 ⇒ null（判不了）。
 */
export interface FailedDeliveryFacts {
  /** 交付状态（`failedDeliveryState(...)` 的结果）。 */
  readonly state: FailedDeliveryState;
  /** 结算落下的 head 提交（快照已成形时非空；零交付 / 判不了时为 null）。 */
  readonly headCommit: string | null;
  /** 复核（验尸 / 交付复核）判红的分类码；null / 缺省 = 没判红 / 没跑过复核。 */
  readonly gateFailureCode?: string | null;
  /** 内容级判空：复核说有没有非空改动；null / 缺省 = 判不了（没跑过复核）。 */
  readonly hasContent?: boolean | null;
  /**
   * **工作区非空痕迹**（@since task_1798409510735_1）：工作区里有没有还没提交的东西。
   *
   * what：`true` = 判死那一刻工作区有非空未提交改动（脏文件 / 未跟踪文件）；
   *   `false` = 工作区干净；null / 缺省 = 判不了（没取过 / 没这条事实）。
   * why 需要这一维（真机实证 task_1798406627999_3 · mission_1798403314022_24）：
   *   失联探测在 **05:46:34** 判死时，worker 的完整单提交 `3d0fa2c8` **还没落**
   *   （提交时刻 05:49:08）—— 那一刻工作区里的成果形态是**未提交改动**，
   *   提交级判据（`head ≠ base` ⇒ `formed`）恒为假 ⇒ 只看提交级的 WIP 档在这条路径上恒不可达。
   *   这一维把「工作区里已经攒下的东西」如实喂给判据（提交级 + 内容级两把尺并用）。
   * why 归在这一维而不是新造一个判据：交付状态维仍是**一把尺**（`failedWipSnapshotNonEmpty`），
   *   这一维只是**多一条事实**，不新造第二份判据。
   */
  readonly workspaceHasChanges?: boolean | null;
}

/**
 * 交付状态的**综合裁定**（三件事合起来）：这次失败到底留下了什么。
 *
 * - `no_delivery` —— 没有可复核的东西（零提交 / 提交里没内容）⇒ 重派不亏；
 * - `reviewable` —— 有一笔值得父会话复核的交付（提交成形且复核没判它空）⇒ 待复核；
 * - `unknown` —— 判不了（提交指称不可用 / 复核没跑过）⇒ **判不了 ≠ 判没了**。
 */
export type FailedDeliveryVerdict = 'no_delivery' | 'reviewable' | 'unknown';

/**
 * 交付状态的综合裁定（纯函数）。
 *
 * 判定次序：内容级判空（`hasContent === false`）⇒ 零交付；提交级（`state`）⇒ 零交付 / 可复核；
 *   其余 ⇒ 判不了。
 *
 * why 内容级排在提交级之前：空提交让 `head ≠ base`，但**没有内容**的交付不值得复核，
 *   更不该被当成「交付物已成形」（真机夹具「全部提交都是空提交」那一态）。
 */
export function failedDeliveryVerdict(input: {
  readonly state: FailedDeliveryState;
  readonly hasContent?: boolean | null;
}): FailedDeliveryVerdict {
  if (input.hasContent === false) return 'no_delivery';
  if (input.state === 'none') return 'no_delivery';
  if (input.state === 'formed') return 'reviewable';
  return 'unknown';
}

/**
 * 登记处该任务有**非空 WIP 快照**？（@since task_1798398900664_22）
 *
 * what：**收尾快照（WIP 快照）成形 且 快照里不是空提交** —— 判据两把尺，都只用登记处
 *   终态也拿得到的事实：
 *   - `deliveryState === 'formed'`（提交级）：结算落下的 head 提交 ≠ 登记基点
 *     ⇒ 工作区分支长出过提交 ⇒ **有 WIP 快照**（`failedDeliveryState` 的判据）；
 *   - `deliveryHasContent !== false`（内容级）：复核没说改动清单是空的 ⇒ 快照**非空**。
 *
 * why 内容级用「≠ false」而不是「=== true」：`deliveryHasContent === null` 的意思是
 *   「复核没跑过 / 判不了」—— **判不了 ≠ 判没了**（本文件的既有纪律）。判空是**有证据**的
 *   结论（复核说清单是空的）；没有证据时不许把一份成形的快照当成空的。
 *
 * why 这条对失联探测判死特别要紧：真机那一单（task_1798397072645_9）的 worker 明明干了
 *   628 行活儿（openclaw 断流被误判成失联 ⇒ 探测侧判死），成果就在登记处的工作区里 ——
 *   若这档不接住，编组会被连坐烧成 `cancelled` 墓碑（终态不可 reopen），
 *   父会话只能新建 R2 编组任务 + 手工补 WIP 提交兜底（代价转嫁给调用方）。
 *
 * @since task_1798409510735_1 **加第三把尺：工作区非空痕迹**（`workspaceHasChanges`）
 *   —— 失联判死那一刻成果可能**还没提交**（真机 task_1798406627999_3：判死 05:46:34，
 *   worker 的完整单提交 05:49:08 才落 ⇒ 提交级判据恒假 ⇒ 只看提交的 WIP 档在这条路径上
 *   恒不可达，编组被连坐烧成 `cancelled`）。工作区里有非空未提交改动 ⇒ 那也是**成果**，
 *   同样不该连坐烧掉编组。
 *   why 判据仍是**一把尺**：本函数同时读三把尺（提交级 / 内容级 / 工作区痕迹），
 *   调用方只给事实，不自己判「算不算有交付」。
 *   why 不放宽提交级那档：`deliveryState === 'formed'` 的口径逐字不变（head ≠ base）。
 */
export function failedWipSnapshotNonEmpty(input: {
  readonly deliveryState: FailedDeliveryState;
  readonly deliveryHasContent?: boolean | null;
  /** 工作区有没有非空未提交改动（true = 有；false = 干净；null / 缺省 = 判不了）。 */
  readonly workspaceHasChanges?: boolean | null;
}): boolean {
  // 内容级否决优先：复核说「改动清单是空的」⇒ 不许把任何一档当成有交付。
  if (input.deliveryHasContent === false) return false;
  // 提交级：快照已成形 ⇒ 有 WIP（既有口径，逐字不变）。
  if (input.deliveryState === 'formed') return true;
  // 提交级没成形（零提交 / 判不了）⇒ 唯一还能救的是**工作区里已经攒下的未提交成果**。
  return input.workspaceHasChanges === true;
}

/**
 * failed 任务的**编组处置**（交付状态维参与后的最终结论）。
 *
 * - `abort` —— 连坐 `cancelled`（既有口径：这次失败就是「这单做砸了」）；
 * - `hold` —— 留原相位（可重派，不收尾）：既有 hold 名单（工作区建不出来 / 执行体没了）
 *   **+ 失联探测 timeout 判死且登记处有非空 WIP 快照**（@since task_1798398900664_22）；
 * - `defer_pending` —— 相位回 `pending`（可再次 confirm 重派）：运营死因改道（既有）
 *   与**零交付**（本模块新增）；
 * - `awaiting_review` —— 落待复核等父会话裁决：崩溃改判（既有）与**交付可复核**（本模块新增）；
 * - `reassign` —— 通道病自动改道（既有：`idle_timeout`）。
 */
export type FailedTaskMissionDisposition =
  | 'abort'
  | 'hold'
  | 'defer_pending'
  | 'awaiting_review'
  | 'reassign';

/** 交付状态维的判据入参。 */
export interface FailedTaskDispositionInput {
  /** 失败分类码（`taskFailureCode(...)` 的结果）；null / 未知码 ⇒ 走既有兜底。 */
  readonly failureCode: string | null;
  /** 执行环核过验尸审计后给出的受信标注（`cli_crash_but_gates_green`）。 */
  readonly failureReviewReason?: string | null;
  /** 交付状态（`failedDeliveryState(...)` 的结果）。 */
  readonly deliveryState: FailedDeliveryState;
  /** 复核判红的分类码（验尸 / 交付复核判门禁红时非空）—— 门禁红的交付逐字不变仍连坐中止。 */
  readonly deliveryGateFailureCode?: string | null;
  /** 内容级判空（复核说改动清单是不是空的）；null = 判不了。 */
  readonly deliveryHasContent?: boolean | null;
  /**
   * 工作区有没有非空未提交改动（@since task_1798409510735_1）—— 失联判死路径的**内容级**事实。
   *
   * why 单独一维：真机 task_1798406627999_3 被失联探测判死时，worker 的成果**还没提交**
   *   （判死 05:46:34 / 提交 05:49:08）⇒ 提交级判据（head ≠ base）恒假 ⇒ 只看提交的
   *   ②-b 档在那条路径上恒不可达。工作区里的未提交改动同样是成果。
   * 缺省 = 没有这条事实 = 判不了（既有调用方的口径逐字不变）。
   */
  readonly workspaceHasChanges?: boolean | null;
}

/**
 * failed 任务 → 编组任务的处置（**分类码维 + 交付状态维**合一的唯一判据）。
 *
 * 判定次序（每一档都注明既有出处；新维度只**追加**档位，既有档位在**没有新事实**时逐字不变）：
 *
 * ⓿ **门禁红 / 人为否决**（既有，逐字不变）：`FAILED_ABORT_EXEMPT_FAILURE_CODES` 里的码
 *    ⇒ `abort`（连坐 `cancelled`）—— 交付被门禁或人明确否决，新维度不许覆盖它。
 *    **两个来源都算数**：任务级分类码（失败原因本身就是门禁红）与**交付级判红**
 *    （验尸 / 交付复核把这份交付判死了：`deliveryGateFailureCode`）。
 *    why 排在最前：门禁红是「这份交付**不可接受**」的结论；交付状态维说的是「有没有交付物」——
 *    两者不是一回事，新维度不许把门禁红的交付从「连坐中止」里捞出来。
 * ① **崩溃改判**（既有，逐字不变）：受信标注 `cli_crash_but_gates_green` 在位 **且**
 *    分类码属 CLI/transport 崩溃类 ⇒ `awaiting_review`
 *    （`packages/task-engine/src/mission-machine.ts` 的 `missionDispositionForTaskFailure`）。
 * ② **通道病改道**（既有）：`idle_timeout` ⇒ `reassign`（同出处）。
 * ②-b **失联探测 timeout 判死 + 登记处有非空 WIP 快照**（@since task_1798398900664_22）：
 *    `idle_timeout`（失联探测处置链判死；人话前缀 `空闲超时：` ⇒ 包内 `taskFailureCode` 反推）
 *    **且** `failedWipSnapshotNonEmpty(...)` ⇒ `hold`（可重派失败）——
 *    任务如实落 failed，编组**不连坐 `cancelled`**（留在原相位，可对同一编组任务重派）。
 *    why 是**更细一档**而不是新分类码：分类码仍只有 `idle_timeout` 一个字面量
 *    （前缀表判据单源），本档只在它之上**追加一条交付事实** ——
 *    零 WIP / 判不了 ⇒ 逐字沿用既有 `reassign`（行为不变）。
   * ③ **hold 名单其余**（既有两条逐字不变 + 单 A 补的一条 + 本单补的一条）：
   *    `workspace_unavailable` / `execution_body_lost` ⇒ `hold`（留原相位；
   *    这两条是「干活之前 / 执行体没了」的既有口径）；
   *    `verification_environment_unavailable`（@since task_1798239073346_14 · 单 A）⇒ 验收现场
   *    没备齐（归因在环境）⇒ 同样 `hold`（与包内 HOLD 名单同口径）；
   *    `mission_report_missing`（@since task_1798366969699_57）⇒ 编组合同声明的战报没进交付改动
   *    （活儿可能干完了，只是收尾那步没写出战报）⇒ 补交战报后可重派 ⇒ 同样 `hold`
   *    （与包内 HOLD 名单同口径，不连坐）。
 * ④ **零改动交付**（事实拿得到时）：复核说「相对基线没有非空合并 diff」⇒ 交付**没有内容**
 *    ⇒ 没有可复核的东西 ⇒ `defer_pending`（回 `pending` 可重派）。
 *    why 排在交付状态维之前：交付状态维看的是「分支长没长过提交」（提交级），
 *    零改动交付看的是「有没有内容」（内容级）—— worker 落一个**空提交**也会让 head ≠ base，
 *    但那份交付没有内容，按内容判才准。
 * ⑤ **交付状态维**（本模块新增）：其余分类码（`nonzero_exit` / `cli_error` / `rate_limited` /
 *    `restart_interrupted` / 车道未装 / 角色离线 …）按**这次失败留下了什么**分流
 *    （裁定见 `failedDeliveryVerdict`）：
 *    - 零交付（没有提交 / 提交里没内容）⇒ `defer_pending`（回 `pending` 可重派）——
 *      没有交付物就没有可复核的东西，连坐中止是误伤（R1 的定性：判据新分支，不是 worker 的错）；
 *    - 交付可复核（提交成形且复核没判它空）⇒ `awaiting_review`（**不连坐 `cancelled`**）——
 *      交付已成形、值得父会话复核并经 `stratix_delivery_merge` 原生并回（m35 的定性）；
 *    - 判不了（提交指称不可用 / 复核没跑过）⇒ 落回既有兜底 —— **判不了 ≠ 判没了**，逐字沿用既有结论。
 * ⑥ **运营死因**（既有三类 + **第四类上游限流**）：分类码 ∈ **运营死因名单**
 *    （**包内那份** `OPERATIONAL_FAILURE_CODES` —— 第四类 `rate_limited` 已收编进包内，
 *    单一出处；@since task_1797879747092_6 + task_1797882798390_22）⇒ `defer_pending`（回 `pending` 可重派）。
 *    注意 `spawn_failed` 同在这份名单里。
 *    **第四类 `rate_limited`**（上游限流，2026-12-21 夜 CC 计划级 429 实证）：归因在**上游容量**，
 *    不在「这单做砸了」⇒ 编组**不连坐 `cancelled`**（真机 6 条编组被连坐烧成墓碑，
 *    父会话只能手工 cancel 释放名额再重建 —— m50 实证）⇒ 回 `pending` 可重派，
 *    改派决策留父会话（**不自动换车道**）。
 *
 * why 运营死因排在**交付状态维之后**（本单的一处次序修订，@since task_1797854573942_16）：
 *   运营死因改道的前提是「这次失败**没留下可复核的东西**」—— 零交付时重派不亏（同一份需求
 *   重来一遍），这正是既有口径（m5-R1：墙钟判死、零交付 ⇒ 回 `pending` 可重派）。
 *   但**交付已成形**时重派就是重复劳动（活儿已经干出成果了）⇒ 落待复核让父会话先裁决
 *   （并回 / 废弃 / 复核），而不是把成果扔掉重跑（m35：门禁全绿后死在「写交付报告」步，
 *   交付快照 `d3d0f3a9` 在册 ⇒ 落待复核 + 原生并回，不回 `pending` 重派）。
 *   ⇒ **零交付的运营死因回 `pending`（既有口径逐字不变）；有交付的运营死因落待复核（本单修订）**。
 *
 * why hold 名单排在交付状态维之前：`workspace_unavailable`（工作区没腾出来）与
 *   `execution_body_lost`（执行体没了）各有既有的专属语义（留原相位可重派），本单不碰。
 *
 * why 交付状态维**只在事实拿得到时生效**（`deliveryState !== 'unknown'`）：事实来自登记处的
 *   结算落点（app 侧 `task-service.ts` 收尾时取 `settlement.headCommit` vs `workspace.baseCommit`）。
 *   拿不到事实的调用方（老信封 / 直接调回报面的调用方）一律落回既有结论 —— 新维度是**追加**，
 *   不是替换（既有档位在没有新事实时逐字不变）。
 */
export function missionDispositionForFailedTask(
  input: FailedTaskDispositionInput,
): FailedTaskMissionDisposition {
  const code = input.failureCode;
  // ⓿ 门禁红 / 人为否决：先于一切新维度（既有口径逐字不变）。
  //    两个来源都算数：任务级分类码（失败原因本身就是门禁红）与交付级判红
  //    （验尸 / 交付复核把这份交付判死了）。
  if (code !== null && FAILED_ABORT_EXEMPT_FAILURE_CODES.has(code)) return 'abort';
  if (
    input.deliveryGateFailureCode !== null
    && input.deliveryGateFailureCode !== undefined
    && FAILED_ABORT_EXEMPT_FAILURE_CODES.has(input.deliveryGateFailureCode)
  ) {
    return 'abort';
  }
  // ① 崩溃改判（既有）：标注在位 + 分类码属崩溃类。
  if (
    input.failureReviewReason === 'cli_crash_but_gates_green'
    && code !== null
    && (code === 'nonzero_exit' || code === 'cli_error')
  ) {
    return 'awaiting_review';
  }
  // ②-b **失联探测 timeout 判死 且 登记处该任务有非空 WIP 快照**
  //    （@since task_1798398900664_22）⇒ `hold`（可重派失败）：任务如实落 failed，
  //    编组**不连坐 `cancelled`**（留在原相位，可对同一编组任务重派）。
  //    why 排在 ② 通道病改道**之前**：这一档是**同一分类码**下的**更细一档**判据
  //    （分类码 + 一条交付事实），不是新分类码 —— 零 WIP 时逐字沿用既有 `reassign`。
  if (
    code === IDLE_TIMEOUT_FAILURE_CODE
    && failedWipSnapshotNonEmpty(input)
  ) return 'hold';
  // ② 通道病改道（既有）。
  if (code === IDLE_TIMEOUT_FAILURE_CODE) return 'reassign';
  // ③ hold 名单其余（既有两条逐字不变；单 A @since task_1798239073346_14 补第三条）。
  //    `verification_environment_unavailable` = G2 验收现场没备齐（world 路径探不到 +
  //    dev 回退物化补不上）⇒ 归因在**环境**不在「这单做砸了」⇒ 编组**不连坐**
  //    （与包内 HOLD 名单同口径；交付事实判不出时也不落 abort 兜底）。
  if (
    code === 'workspace_unavailable'
    || code === 'execution_body_lost'
    || code === VERIFICATION_ENVIRONMENT_UNAVAILABLE_FAILURE_CODE
    || code === MISSION_REPORT_MISSING_FAILURE_CODE
  ) return 'hold';
  // 交付状态的综合裁定（提交级 + 内容级 + 复核判红）。
  const verdict = failedDeliveryVerdict({
    state: input.deliveryState,
    hasContent: input.deliveryHasContent ?? null,
  });
  // ④ 零改动交付（事实拿得到时）：**内容**判空比提交数更权威 —— 复核说「相对基线没有非空
  //    合并 diff」⇒ 交付为空 ⇒ 没有可复核的东西 ⇒ 回 pending 可重派（契约三态之一）。
  //    why 排在交付状态维之前：交付状态维看的是「分支长没长过提交」（提交级），
  //    零改动交付看的是「有没有内容」（内容级）—— worker 落一个空提交也会让 head ≠ base，
  //    但那份交付**没有内容**，按内容判才准（真机夹具「全部提交都是空提交」那一态）。
  if (code === ZERO_CHANGE_FAILURE_CODE && verdict !== 'unknown') return 'defer_pending';
  // ⑤ 交付状态维（本单新增）：只在事实拿得到时生效。
  //    why 排在运营死因之前：运营死因改道的前提是「没留下可复核的东西」（零交付时重派不亏）；
  //    交付已成形时重派就是重复劳动 ⇒ 落待复核让父会话先裁决（m35 的定性）。
  if (verdict === 'no_delivery') return 'defer_pending';
  if (verdict === 'reviewable') return 'awaiting_review';
  // ⑥ 运营死因（既有三类 + **第四类上游限流** @since task_1797879747092_6）：
  //    回 pending 可重派（零交付的运营死因既有口径逐字不变）。
  //    名单取**包内**那份（@since task_1797882798390_22 单一出处）—— src 侧那份已退役为别名。
  if (isOperationalFailureCodeExtended(code)) return 'defer_pending';
  // 判不了 / 未知码 ⇒ 既有兜底（零改动交付留在 hold 名单：事实不明时逐字沿用既有结论）。
  if (code === ZERO_CHANGE_FAILURE_CODE) return 'hold';
  return 'abort';
}

/**
 * 零交付改道的**留痕文案**（回 `pending`）。
 *
 * why 另写一份而不复用包内的 `missionDeferNote`：那份文案写的是「运营死因」，
 *   本单这一档的死因是「零交付」（分类码可能是 `nonzero_exit` 这类崩溃码）——
 *   文案与死因必须对上，否则板上的留痕会自相矛盾（审计链不许说假话）。
 */
export function failedEmptyDeliveryDeferNote(input: {
  readonly code: string;
  readonly taskId: string;
  readonly missionId: string;
}): string {
  return `延后（pending）：事件=mission_deferred；死因=${input.code}（零交付：这次失败没留下任何交付物）；`
    + `任务=${input.taskId}；编组=${input.missionId}；操作者=driver`;
}

/**
 * 零交付改道**未改道**时的留痕文案（同编组下还有在办挂载任务 ⇒ 相位不动）。
 *
 * why 不复用包内的 `missionKeptRunningNote`：那份文案的死因写死「（运营死因）」，
 *   本单这一档的死因是「零交付」—— 文案与死因必须对上。
 */
export function failedEmptyDeliveryKeptRunningNote(input: {
  readonly code: string;
  readonly taskId: string;
  readonly missionId: string;
  readonly blockingTaskIds: readonly string[];
}): string {
  const blocking = input.blockingTaskIds.length > 0 ? input.blockingTaskIds.join('、') : '未指明';
  return `未改道（留原相位）：死因=${input.code}（零交付：这次失败没留下任何交付物）；任务=${input.taskId}；`
    + `编组=${input.missionId}；原因=编组下还有在办挂载任务（${blocking}）；操作者=driver`;
}

/**
 * 快照已成形时的**留痕文案**（落待复核，不连坐中止）。
 *
 * why 措辞避开 `lineage.ts` 的 `BLOCKING_CHECKPOINT_RULES` 红线（「已并回 / 复核通过」等字样
 *   会让血统重评守卫误判「唯一未过的检查点」从而自动关单）—— 本单只说事实：
 *   交付快照在、任务 failed、编组待复核。
 */
export function failedSnapshotReviewNote(input: {
  readonly code: string;
  readonly taskId: string;
  readonly missionId: string;
  readonly headCommit: string | null;
}): string {
  const commit = input.headCommit && input.headCommit.trim().length > 0
    ? input.headCommit.trim()
    : '未知提交';
  return `任务 ${input.taskId}：${input.code}；交付快照已成形（${commit}）—— 任务保持 failed，`
    + `编组「${input.missionId}」落待复核（awaiting_review），交付可经 stratix_delivery_merge 并回`;
}

/**
 * 运营死因的**归因标签**（留痕 / 通知里指名死因类别）。
 *
 * why 要分开：第四类的死因是「上游限流」（CC 计划级 429 之类）—— 与包内其余四类
 *   （车道拉起失败 / 输出预算耗尽 / 上游调用超时 / 墙钟截断）不是一回事；泛称「运营死因」虽不算假话，
 *   却让板上看不出「这是上游容量问题、等额度恢复就能重派」。文案与死因必须对上
 *   （审计链不许说假话）。
 */
export function operationalFailureCauseLabel(code: string | null): string {
  return code === RATE_LIMITED_FAILURE_CODE ? '运营死因：上游限流' : '运营死因';
}

/**
 * **运营死因改道的留痕文案**（回 `pending`）。
 *
 * why 第四类另写一份而不复用包内的 `missionDeferNote`：那份文案写死「（运营死因）」，
 *   第四类的死因是**上游限流** —— 文案要指名，否则板上看不出「这条该等额度恢复后重派」
 *   而不是「这单做砸了」。**包内其余四类仍走包内那份文案（逐字不变）**。
 */
export function operationalFailureDeferNote(input: {
  readonly code: string;
  readonly taskId: string;
  readonly missionId: string;
}): string {
  if (input.code !== RATE_LIMITED_FAILURE_CODE) return missionDeferNote(input);
  return `延后（pending）：事件=${MISSION_DEFERRED_AUDIT_EVENT}；死因=${input.code}（运营死因：上游限流）；`
    + `任务=${input.taskId}；编组=${input.missionId}；操作者=driver`;
}

/**
 * **未改道**的留痕文案（编组下还有在办挂载任务 ⇒ 相位不动，只留痕不连坐）。
 *
 * why 另写一份：与 `operationalFailureDeferNote` 同一纪律 —— 第四类的死因要指名。
 */
export function operationalFailureKeptRunningNote(input: {
  readonly code: string;
  readonly taskId: string;
  readonly missionId: string;
  readonly blockingTaskIds: readonly string[];
}): string {
  if (input.code !== RATE_LIMITED_FAILURE_CODE) return missionKeptRunningNote(input);
  const blocking = input.blockingTaskIds.length > 0 ? input.blockingTaskIds.join('、') : '未指名';
  return `未改道（留原相位）：死因=${input.code}（运营死因：上游限流）；任务=${input.taskId}；`
    + `编组=${input.missionId}；原因=编组下还有在办挂载任务（${blocking}）；操作者=driver`;
}

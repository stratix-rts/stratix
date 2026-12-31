/**
 * 文件职责：`stratix_task_assign`（派单）/ `stratix_task_status`（查单）/ `stratix_task_cancel`（取消）
 *   —— 角色任务域的写面。
 * 输入：assign = character / prompt / title / referenceFiles / mission_id / timeout_ms /
 *      idle_timeout_ms / max_output_events / baselinePreflight / baseline_command_timeout_ms / origin；status = task_id / include_output；
 *      cancel = task_id / reason / driver；
 *      approve / reject = task_id / driver（计划批准与驳回 —— mission_1796679285548_11）。
 * 输出：受理回执（标识 + 状态 + 查法 poll）或任务状态与结果摘要 / 全文。
 * 禁止事项：
 *   1. 绕过 core 总线直接写状态 —— 派单只发 HudCommand.task.assign，由 core 状态机裁决落库；
 *   2. 自己判"能不能派" —— 前置守门走 common.ts 的 guardCharacter（与 app 层 guardTaskCharacter
 *      同一份判定口径），**不改变 app 层出队时的裁决权**；熔断前置拒绝（breaker-gate.ts）
 *      同样只**读**熔断器的快照，不另写熔断判据、不放宽它；
 *   3. 回显角色人设全文 —— 人设不进回执（那是角色自己的设定，不是这次派单的结果）；
 *   4. 把 origin 当鉴权凭据 —— origin 是审计留痕（调用方自称），不构成任何信任；
 *   5. 在工具侧另写一套相位判定 —— 排队取消能不能成由 core 状态机裁决，工具只读回结果；
 *      受控停止（@since task_252）的相位裁决同样不在工具侧另写：能不能停由 app 层的
 *      `TaskService.stopTask` 裁决（它握着执行现场），工具只做**归属闸**（副本 / driver /
 *      评估自循环边界）与结果映射。
 *
 * @since task_252 **`stratix_task_cancel` 同时是「停止在跑的任务」的入口**：
 *   事故（`task_1796529617753_9` 在 running 相位挂了 20 多分钟）：外部 driver 手里只有
 *   `stratix_task_cancel`（只认 queued）与 `stratix_session_interrupt`（只认 peer_chat），
 *   两个入口都停不住在跑的 worker ⇒ 只能等硬超时。
 *   现在排队取消仍是**原样**（core 的 task.cancel 命令，排队口径逐字保留），
 *   而 running / awaiting_approval 走**父会话撤单**：app 层 task-service 的 `stopTask`
 *   （唯一权威实现 —— 它握着 AbortController 与 transport 现场）abort 那一轮 ⇒
 *   CLI 进程树被杀 ⇒ 任务落 **cancelled**（既有终态，不新增状态；撤单原因进任务 output）。
 *   why 改口径（@since task_1798237110467_6 · mission_1798089710171_23）：撤单与失败是两件事 ——
 *   撤单是「这单不要了」（父会话的判断），失败是「这单做砸了」（worker 的问题）⇒ 前者不该让
 *   编组陪葬（旧口径按失败收尾 ⇒ 编组被连坐成 cancelled 墓碑 ⇒ 父会话带 missionId 重派被
 *   mission_terminal 拒）。撤单判据单源 = @stratix-rts/task-engine 的 task-cancel.ts。
 *   意图透传面：本工具给停止原因加**判据前缀**（`父会话撤单：`）⇒ app 层据此判「这次收尾
 *   是父会话撤单，不是跑砸了」（端口签名是既有契约，不改签名 ⇒ 前缀即判据）。
 *   停止路径另加三道闸：副本归属（只停当前副本的任务）、driver 归属（该项目的活跃 driver）、
 *   评估自循环边界（挂着进行中的自循环时拒 —— 自循环的停止仍走既有 evaluation halt，
 *   普通取消**不冒名**）。
 * @since task_252 R2 **自循环边界 fail-closed**：读口（taskResults）读不到 / 读抛错时，
 *   首轮口径是"读不到就不拒"⇒ 读口一坏，普通停止照放行 ⇒ 自循环还在跑、父任务被打死 ⇒ 半截现场。
 *   现在改成：读口只有**明确**回报"没有进行中的自循环"才放行；读不到 = 不确认 = 不停
 *   （可读 internal_error，任务状态不改）。宿主连 stopTask 都没有 ⇒ 走既有的「无执行环」错误。
 *
 * @since v3.8（task_143）**mission_id 存在性先验**：派单前查名册 —— 编组任务不存在时拒收
 *   （mission_not_found / 不可重试 / hint 指 mission_create 或 snapshot），零副作用（不建单不派活）。
 *   why：此前 mission_id 是裸通道（假 id 照收、任务照跑、终态回报静默蒸发，评估报告 r4 P1）。
 * @since task_201_05 **顶层未知字段运行期拒收**：schema 的 additionalProperties: false 此前只写在
 *   文档上 —— 运行期没有 schema 校验器（server.ts 只广播 schema，不做入参校验），调用方把
 *   mission_id 手滑成 camelCase 的 missionId 会被静默忽略：任务照派、照跑、照 completed，
 *   但 mission 关联键从未落库，父聚合永远等不到终态回报。
 * @since task_201_06 **局部词表退役**：本工具的 ASSIGN_TOP_FIELDS 手写白名单被统一运行期
 *   schema 门（mcp/validation.ts + registry.ts 注册时包装）替代 —— 全部工具按各自
 *   inputSchema 在 handler 之前拒收未知字段（invalid_arguments、零副作用）。本文件不再
 *   保留第二份字段词表；camelCase 拒收的合同语义不变，执行点从 handler 内移到统一门。
 * @since task_1797090875678_1 **熔断前置拒绝**：目标角色绑定的 CLI 通道正在熔断（冷却未过）时，
 *   派单在**受理前**直接拒收（character_offline / 可重试 / details 带 retryAfterMs）——
 *   不建单、不起 CLI、不动编组任务相位。
 *   why 在受理前拦：熔断的真正裁决在 app 层出队时（transport spawn 前那一次 admit），
 *   那时任务已经建了、编组任务已经挂上了 —— 任务秒失败 ⇒ 父编组任务被连带取消
 *   （2026-12-12 事故：两条任务 1ms 内相继 failed，两个父编组任务随后自动取消）。
 *   判据只**读**熔断器的快照（app 层 rateLimitSnapshot()），不另写熔断判据、
 *   **不放宽**熔断本身（出队时那一次 admit 仍照旧裁决）。
 * @since mission_1797119057482_6 **写范围自洽预检**：allowedPaths 与 forbiddenPaths
 *   自相矛盾时在**派单前**拒收（invalid_arguments / 零副作用：不建单、不建工作区、
 *   不占角色、不起 CLI），message 与 details 点名「哪一条 allowed 被哪一条 forbidden 压住」。
 *   事故（2026-12-09，task_1796762516479_22）：合同把
 *   `src/stratix-gateway/service/__tests__/character-survives-entity-replace.test.ts`
 *   列进 allowedPaths，同时把前缀 `src/stratix-gateway/service` 列进 forbiddenPaths ——
 *   门禁口径 forbidden 优先 ⇒ worker 怎么写都越界，任务注定失败。
 *   口径：allowed 条目**等于**某条 forbidden，或**落在**某条 forbidden 的**路径段前缀**之下
 *   （`src/a/b` 压住 `src/a/b/c`，但**不**压住 `src/a/bc`）⇒ 判矛盾。
 *   why 在派单前拦：门禁的 forbidden 优先语义**不改**（G2 仍然照旧裁决），
 *   本单只把「注定越界」的合同拦在它建单之前。
 *   派生 __tests__ 白名单（脚本层 assign 自动派生）同样参与本检查 —— 派生条目由
 *   scripts/stratix-dispatch.py 在本地判（MCP 侧不派生，见 requiredDelivery 注释）。
 * @since task_1797257833770_50 **续 WIP 派单预检**：本角色续用范围的同一 baseCommit 上已压着
 *   未提交改动（登记处里目录还在的保留 worktree）或已提交未合并改动（同名分支视角）时，
 *   逐文件比对本次交付合同，把「touched ∩ 合同」里越界的触点在**受理前**拒掉
 *   （invalid_arguments / 零副作用：不建单、不建工作区、不占角色、不起 CLI），message 与
 *   details **逐文件**点名。交集化（@since task_1797377409906_4）：拒单叙事只看「本单合同
 *   与既有 WIP 的交集」—— 纯合同外的触点（别的单压着的 docs 笔记等）与本单交付零交集，
 *   不构成「这单接手会越界」的证据，不再拒单也不进回执；零交集 ⇒ 本预检整段静默
 *   （回执不带 wipPreflight 键）。事故（2026-12-13/14，task_1797254457001_38 等）：task_1797251350173_34 的保留
 *   worktree 压着 36 个未提交文件（base 同 737c8d2b），派单 prompt 引导 worker 把 WIP
 *   patch 导入自己的新 worktree ⇒ 42 个改动里 4 个落在 allowedPaths 之外（reports/sac/…、
 *   stratix-database、gateway 测试件等），交付在 G2 被判越界 ⇒ 任务注定 failed。
 *   新托管 worktree 永远从 baseCommit **干净建出**，assign 时刻自身零改动 ⇒ 唯一结构化
 *   抓手就是探针枚举出的「同 base 既有 WIP」（service/wip-touched-files.ts，只读：diff /
 *   ls-files / rev-parse，零写入零引用变更；探不出来 fail-open 放行，后果仍由 G2 兜住）。
 *   显式 `allowForeign`（**只这一种拼写**）**只豁免本预检**：
 *   放行单照派，console.warn 警示留痕、回执 `wipPreflight` 记 `allowed_foreign` + 越界清单
 *   —— **G2 的事后审计语义一字不动**，交付时仍按同一份合同逐文件判越界。
 *   探针缺席 / 判不了 / touched 为空 / 全部触点都在合同内时，本预检不说话，回执不带
 *   `wipPreflight` 键 —— 纯新工单与无 WIP 场景的回执形状逐字不变。
 * @since mission_1797121748846_11 **通道凭据预检**：内置通道 manifest 的 requiredEnv
 *   缺失或为空 ⇒ invalid_arguments / 零副作用；LoadCredential 在 service 启动时已导入
 *   process.env，故这里只检查变量名对应的存在性，不读取凭据文件或值。
 * @since task_1797135399228_1 **验收命令环境预检**：首词可执行文件缺失或 Python -m
 *   模块确认不可导入 ⇒ invalid_arguments / 零副作用；探测限时且失败仅留痕放行。
 * @since task_1797136462659_4 **复合命令逐段探测**：&&、;、|| 在引号与转义之外切段，
 *   每段独立执行同一套预检；拒收文案与 details 点名段序号。
 * @since mission_1796755167290_8 **pending 编组任务的挂载闸**：`stratix_task_assign`
 *   带 mission_id 指向**未确认（phase=pending）**的编组任务时，在受理前直接拒收
 *   （illegal_transition / 零副作用：不建单、不建工作区、不占角色、不起 CLI、不动编组相位）。
 *   事故（2026-12-09 02:38，专用实例 master 1363a9c3）：`mission_1796739446230_10` 未 confirm
 *   就被挂了带 mission_id 的收尾任务 `task_1796754678899_10`；该任务 completed 后
 *   `stratix_mission_status` 仍 phase=pending（task_totals completed=1）—— 编组相位机没有
 *   pending ← completed 的迁移边，回报无处可落，板上停在 pending 要人工 confirm 再人工 complete 才关单。
 *   治理口径按 docs/MISSION-GOVERNANCE.md §「两条路径」判 B（校验前移、零副作用拒收）：
 *   口径 A 需要给相位机新增 pending → done / pending → awaiting_review 的迁移边，
 *   而相位机唯一出处 `applyMissionAction`（packages/task-engine/src/mission-machine.ts）的迁移规则
 *   本单不得新增不删除 ⇒ B 是唯一不越契约的选项。确认即开工的合同不变：先 stratix_mission_confirm
 *   （pending → confirmed → running），再挂 mission_id 派单。
 */

// 目标标题的码点上限 —— **单一来源**（@since task_271）：@stratix-rts/task-engine 的
// GOAL_TITLE_MAX（数值 = 80）。
// why 直接用包里那一份：任务看板正面短标题、结果信封的 goalTitle、这里的派单标题
//   是**同一个上限**的三处显示 —— 上限散成多份本地常量，改一处另两处就悄悄漂了
//   （task_267_02 观察项 6）。包里那份是目标标题推导所在的唯一事实源。
// why 仍然在入参侧卡住：派单方给的标题是**直接**当短标题用的，超出上限的标题在看板正面会被
//   截成省略号 —— 那时派单方以为自己写清了、看板却只显示半句。
//
// dropSettledTasks（@since task_277）：任务域「什么算终态」只有包里那一份定义 —— 这里
//   **不另写**一份终态口径（抄一份必然漂移：core 丢终态、工具不丢，两边对不齐）。
import { exec, execFile, spawnSync } from 'child_process';
import { accessSync, constants, existsSync, promises as fs, readFileSync, statSync } from 'fs';
import os from 'os';
import path from 'path';

// M1-a：契约类型改从 @stratix/contracts 读。
import type { TaskResultEnvelope, TaskResultListPage, TaskWaitResult } from '@stratix/contracts';
import {
  dropSettledTasks,
  GOAL_TITLE_MAX,
  auditTaskWriteScope,
  isProxyRejectionExempted,
  missionBlocksTaskMount,
  missionTerminalMountRejection,
  normalizeTaskLinkUrl,
  PARENT_CANCEL_REASON_PREFIX,
  pendingBlockingQuestionOfTask,
  proxyRejectionOutput,
  supplementTaskAllowedPaths,
  summarizeTaskOutput,
  taskFailureCode,
  type TaskAssetLanding,
  type TaskDeliveryWriteScopeAudit,
  type TaskNodeModulesDependency,
  taskQueueReasonOf,
  type TaskQueueReasonInput,
  type TaskQueueReasonResult,
  type TaskQueueSubject,
} from '@stratix-rts/task-engine';

import {
  DSH_MODEL_ENDPOINT_ENV_VAR,
  parseDshModelEndpoint,
} from '../../../app/services/cli-transport/dsh-endpoint';
import { manifestForKind } from '../../../app/services/cli-transport/manifest';
// 附加可写仓路径的**校验尺**（@since task_1797877158370_79）—— 派单面与沙箱面共用同一把
// （sandbox-whitelist.ts 是它的实现处；抄一份必然漂 ⇒ 派单收得下、沙箱却不开洞）。
import { checkExtraWritablePath } from '../../../app/services/cli-transport/sandbox-whitelist';
import { REFERENCE_FILE_FLAG_KINDS } from '../../../app/services/cli-transport/transport';
import { RECOMMENDED_IDLE_TIMEOUT_MS } from '../../../app/services/idle-timeout-default';
import type { SqliteDatabaseLike } from '../../../app/services/persistence/game-save-dao';
import {
  loadRunReceiptByIdempotencyKey,
  loadRunReceiptByTaskId,
  loadTaskById,
  type PersistedTaskRecord,
  type PersistedTaskRunReceipt,
  type TaskRunState,
} from '../../../app/services/persistence/task-record-dao';
import { aggregateByProject } from '../../../app/services/project-aggregate';
import { canonicalInstanceId, canonicalProjectId } from '../../../app/services/project-data-paths';
import { normalizeTaskDeliveryContract } from '../../../app/services/task-delivery';
import {
  describeRepoOwnershipManifest,
  loadRepoOwnershipManifest,
  TARGET_REPO_VALUES,
  validateOwnershipAgainstTarget,
  type TargetRepo,
} from '../../service/repo-ownership';
// **目标仓解析的共享单源**（@since task_1798740693928_4）—— (声明, 承接 instance) → 一份登记检出。
//   受理面（基点 / 物化根 / 续 WIP 可达性）、合并面（集成根）、交付读面（血统基线）共用这一份；
//   **world 解析不出 ⇒ 结构化拒绝，绝不回退主仓**（那正是本单要修的静默回退事故）。
import {
  resolveTargetRepoCheckout,
  resolveTargetRepoOfInstance,
  sameCheckoutPath,
  WORLD_LINE_BASE_REF,
  type TargetRepoResolution,
} from '../../service/target-repo-resolver';
import {
  MAX_TASK_STEER_INSTRUCTION_LEN,
  MAX_TASK_TIMEOUT_EXTENSION_MS,
  type SteerDeliveryOutcome,
  type TaskRateLimitSnapshot,
  type TaskSteerOutcome,
  type TaskTimeoutExtendOutcome,
} from '../../../app/services/task-service';
import { prepareWorktreeIgnoredFiles } from '../../../app/services/task-workspace-lifecycle-node';
import {
  BASELINE_PREFLIGHT_MIN_FREE_INODES,
  describeTmpfsInodeShort,
  judgeTmpfsInodeHeadroom,
  TMPFS_INODE_SHORT_CODE,
  tmpfsInodeCleanupHint,
} from '../../../app/services/baseline-preflight-inode-headroom';
import { deriveDefaultWiringScopePaths, defaultBaseRefForTargetRepo } from '../../../core/dispatch';
import {
  normalizeExtraRepoScopeDeclarations,
  type ExtraRepoScopeDeclaration,
} from '../../../core/dispatch/extra-repo-audit';
import { filterInstanceScope, scopeOf } from '../../../core/project/entity-scope';
import {
  DEFAULT_EXTERNAL_TASK_DRIVER,
  isActiveTaskStatus,
  MAX_TASK_DRIVER_LENGTH,
  normalizeTaskDriver,
} from '../../../core/task';
import {
  AGENT_KINDS,
  DEFAULT_INSTANCE_ID,
  DEFAULT_TASK_MAX_OUTPUT_EVENTS,
  DEFAULT_TASK_TIMEOUT_MS,
  MAX_TASKS,
  MAX_TASK_PROMPT_LEN,
  MAX_TASK_SUMMARY_LEN,
  type AgentKind,
  type BuiltinAgentKind,
  type CharacterTask,
  type ProjectInstanceId,
  type TaskWorkspaceSpec,
  type WorldState,
} from '../../../core/types';
import { getDatabase } from '../../../stratix-database';
import {
  countCodePoints,
  optionalBoolean,
  optionalEnum,
  optionalInteger,
  optionalObject,
  optionalString,
  optionalStringArray,
  optionalStringOrNull,
  requireNumber,
  requireString,
} from '../args';
import { McpToolError, toToolResult } from '../envelope';
import type { McpHost, McpWipBase, ToolSpec } from '../types';

import { breakerGateBlock } from './breaker-gate';

import {
  CHARACTER_NOT_IN_ACTIVE_INSTANCE,
  guardCharacter,
  readCharacterWorldState,
  readWorldState,
  resolveCharacterInstanceOrNull,
} from './common';
// 交付路径预检的**读 / 写意图区分**（@since task_1797386391433_32 · mission_1797384301306_34）：
//   预检（拒不拒）、工具回执（分档明细）与守卫用例读**同一份**判定 —— 抄两份必然漂移。
//   判定口径见 deliverable-intent.ts 的文件头：读语义路径（先读 / 参考 / 术语按 / 遵循 …）不判写授权，
//   写语义路径照旧判（既有拒单场景一个都不放宽）。
// 交付废弃账本读口（@since task_1797304699299_13）：续 WIP 预检要问「哪些交付已被宣告废弃」——
//   已废弃的交付留下的工作区不再计入越界触点（账本本体与标记口在 governance.ts）。
// 派单在途挂载占位（task_1797043642850_4）：受理即占位，堵「assign 在途 × mission_cancel 误判结清」的竞态窗口。
// 编组任务元数据账本（brief 覆盖 + priority / labels）：预检判的 brief 必须与
//   stratix_mission_status 读回的那份**同一份**（世界态 ⊕ 账本覆盖）—— 两处口径不一致
//   就会出现「status 说改好了、预检还按旧正文拒」的漂移。
// 孤儿任务（执行体已死、仍写着 running）的受控收尾接线（@since task_1797792082052_2 ·
//   mission_103 SPEC P1）：`stratix_task_cancel` 与 `stratix_mission_cancel` 共用同一份
//   事实收集与收尾动作（判据在 @stratix-rts/task-engine 的 orphan-execution.ts，本模块只喂事实）。
// 按池均衡派单（@since task_1797497594922_5 · mission_1797470205184_134）：点名单位的在办深度
//   到了上限就挪到别的空闲单位 —— 判据只有一份，在 tools/unit-balance.ts。
// 验收命令**自身文件副作用**的派单预检（@since task_1797515427097_81 · mission_1797506992990_50）：
//   事故 task_1797504576321_19 —— worker 按合同跑 scripts/check-python-selftests.mjs，
//   该脚本往仓内 reports/release-acceptance/ 落 10 份取证文件；合同 allowedPaths 未含该根
//   ⇒ write_scope_violation ⇒ 任务 failed、编组 cancelled。预检只管 brief 的交付路径，
//   不管验收命令自己往哪儿写 —— 合同看着自洽，跑完却注定越界。
//   判定口径与分型见 verification-output-scope.ts 文件头；脚本层同名判定逐字同源。
// 派单**合同一致性**预检（@since task_1797528857056_6 · mission_1797528823832_9）：
//   事故 task_1797527722434_1 —— 验收命令钉成
//   `npx jest src/app/__tests__/… src/stratix-gateway/api/routes/__tests__/team-previews.test.ts --silent`，
//   而同一份合同的 allowedPaths 不含 src/stratix-gateway/** ⇒ worker 无权改那份测试文件
//   ⇒ 任务注定 failed、白烧 10 分钟，还连坐取消编组 mission_1797527718292_1。
//   本预检判的是**验收命令引用的文件**（输入面）；verification-output-scope 判的是
//   **验收命令自己的输出落点**（输出面）—— 两者互补，共用同一把覆盖尺。
//   判定口径见 contract-consistency.ts 文件头；脚本层同名判定逐字同源。
// 合同↔**验收一致性**预检（@since task_1797734010972_71 · mission_1797725381009_5）：
//   事故三连 —— ① task_1797684978433_28 真机证据目录 reports/live/** 不在合同；
//   ② mission_1797713884137_13 R1 合同漏列 adapters/dsh.ts（还把它列进了
//   forbiddenPaths）；③ mission_1797693619888_90 的零残留验收强制改 4 个合同外文件。
//   本预检从**验收命令 + 交付要求**反推强制触点，与 allowedPaths 求差 ⇒ 差集非空时
//   **警告 + 补合同建议**（非阻断）；自动并入合同是缺省关的开关（autoExtendAllowedPaths）；
//   forbiddenPaths 里的强制触点只报「合同自相矛盾」，**永不放宽红线**。
//   判定口径见 contract-consistency.ts 文件头「合同↔验收一致性预检」一节。
import {
  findContractAcceptanceGaps,
  findContractMismatchFindings,
  formatContractAcceptanceAutoExtend,
  formatContractAcceptanceWarning,
  formatContractMismatchExemption,
  formatContractMismatchViolation,
  type ContractAcceptanceGap,
  type ContractAcceptanceRepoView,
  type ContractMismatchFinding,
} from './contract-consistency';
// 合同一致性豁免的**审计台账**（append-only jsonl）—— 显式豁免是「明知矛盾仍然派单」
//   的决定，事后要能核对「谁、何时、豁免了哪几条越界路径」。
import { appendContractMismatchExemptionAudit } from './contract-mismatch-audit';
import {
  attachTaskLink,
  appendTaskLinkAudit,
  LINKS_PER_TASK_LIMIT,
  readTaskLinks,
  requireDataDirForTaskLinks,
  TASK_LINK_LABEL_MAX_CODE_POINTS,
} from './task-links';
import {
  deliverableScopeEntryLabel,
  extractDeliverablePaths,
  findUncoveredDeliverables,
  findUncoveredWritePaths,
  formatDeliverableScopeViolation,
  isPathPrefix,
  splitDeliverablePaths,
} from './deliverable-intent';
import { readDeliveryDiscards } from './governance';
// 交付归属台账（@since task_1797970009553_8）：派单时记下「任务 → 编组任务」的归属，
//   未并回清单判同 mission 链收敛时它是唯一的归属事实源。
import { appendMissionBinding } from './delivery-convergence';
import { beginInFlightPlacement, endInFlightPlacement } from './mission';
import { mergeMissionBrief, readMissionMetadataLedger } from './mission-metadata-store';
import { isOrphanSettledTask, settleOrphanTaskIfEligible } from './orphan-settle';
import {
  formatOutputEventBudgetLift,
  resolveOutputEventBudget,
} from './output-budget';
import {
  appendFanoutEstimate,
  buildEstimateEvent,
  fanoutReceiptSection,
  parseFanoutArgs,
  resolveFanoutConfig,
  runFanoutCostPreflight,
  type FanoutReceiptSection,
} from './fanout-cost-preflight';
import { SCOPE_TOKEN_ARG_PROPERTY } from './pull';
import {
  chooseSpreadUnit,
  type MissionSpreadMetadata,
  missionRosterCharacterIds,
  policyPoolOrderOf,
  pinnedOnlyEligibleForSpread,
  spreadTargetSaturated,
  type SpreadExclusion,
  unitBalanceFacts,
  unitQueueLimit,
} from './unit-balance';
// 派单失败回退（@since task_1798037696563_18 · mission_1797999789279_35）：带 mission_id 的
//   派单没派出去 ⇒ 那条编组任务别白占在制名额（回 pending + 留一条审计检查点）。
import { markRequestShapeFailure, rollbackMissionOnAssignFailure } from './assign-mission-rollback';
import { resolveCharacterPools } from '../../../core/capability';
import {
  findVerificationOutputScopeFindings,
  formatVerificationOutputScopeViolation,
  formatVerificationOutputScopeWarning,
  type VerificationOutputScopeFinding,
} from './verification-output-scope';

/**
 * 已废弃交付的任务号清单（@since task_1797304699299_13）—— 供续 WIP 预检跳过它们的工作区。
 *
 * why fail-open：账本读不出来（没落盘目录 / 文件坏了）⇒ 按「没废弃过」处理 ——
 *   既有预检语义逐字不变（宁可多拒一次，也不悄悄放过越界触点）。
 */
async function readDiscardedTaskIds(host: McpHost): Promise<readonly string[]> {
  if (!host.dataDir) return [];
  try {
    const view = await readDeliveryDiscards(host.dataDir);
    return [...view.records.keys()];
  } catch {
    return [];
  }
}

/**
 * 改道策略词表（@since task_1798037696563_18 · mission_1797999789279_35）——
 *   点名角色忙（在办深度到上限）时，本单该怎么办。
 *
 *   - allow_reroute（**缺省**）：现状兼容 —— 落到别的空闲角色（按池均衡选路）。
 *   - queue：忙则**排队不落别的角色** —— 宁可在点名角色后面排，也不换人。
 *   - reject：忙则**显式报错拒绝** —— 零副作用拒派（不建单、不起 CLI、不动编组相位）。
 *
 * why 是可选参数而不是三套工具：改道是**同一个动作的三档力度**，拆成三个工具会让调用方
 *   在「不知道该换人还是该等」时先猜对工具名；缺省那一档逐字兼容现状，既有调用方零改动。
 */
export const REROUTE_POLICIES = ['allow_reroute', 'queue', 'reject'] as const;
export type ReroutePolicy = (typeof REROUTE_POLICIES)[number];

/**
 * 读改道策略（@since task_1798037696563_18）—— 缺省 allow_reroute（现状逐字兼容）。
 *
 * why 词表外取值直接拒收：悄悄当缺省处理 = 调用方以为自己选了 reject、实际却是改道 ——
 *   「静默兜底」是 args.ts 明令禁止的事（模型看不到自己的参数被忽略了）。
 */
function readReroutePolicy(args: Readonly<Record<string, unknown>>): ReroutePolicy | undefined {
  const raw = optionalStringOrNull(args, 'reroute_policy');
  if (raw === undefined || raw === null) return undefined;
  const value = raw.trim();
  if ((REROUTE_POLICIES as readonly string[]).includes(value)) return value as ReroutePolicy;
  throw new McpToolError(
    'invalid_arguments',
    `参数 reroute_policy 只能是：${REROUTE_POLICIES.join(' / ')}`,
    { hint: 'allow_reroute（显式授权改道）/ queue（忙则排队不落别的角色）/ reject（忙则报错拒绝，**缺省**）' }
  );
}

/**
 * 读显式改道授权（@since task_1798051473178_18）—— `allow_reroute: true` 才许改道。
 *
 * 返回 undefined = 调用方**没给**这个键（与显式 false 分开判 —— 冲突检查要分得清）。
 * why 形状不对直接拒收：把 'true' 之类的字符串当缺省 = 调用方以为授权了、实际没授权（静默兜底）。
 */
function readAllowReroute(args: Readonly<Record<string, unknown>>): boolean | undefined {
  const raw = args.allow_reroute;
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== 'boolean') {
    throw new McpToolError(
      'invalid_arguments',
      '参数 allow_reroute 必须是布尔值（true = 显式授权按池均衡改道；false / 不给 = 不许改道）',
      { hint: 'allow_reroute=true（显式授权改道）；不给 ⇒ 缺省拒收（点名角色在办达上限时不派单）' }
    );
  }
  return raw;
}

/**
 * 改道授权的**裁决**（@since task_1798051473178_18）—— 缺省拒收；改道必须显式授权。
 *
 * 两个入口语义同一件事：`allow_reroute: true`（新参数）与 `reroute_policy: 'allow_reroute'`
 *   （既有三档里的改道档）；两个都不给 ⇒ **缺省 reject**（零副作用拒派 + 占用明细）。
 *
 * why 缺省从「静默改道」翻成「拒收」（真机事故 2026-12-24 02:0x）：派单方点名
 *   character=试墨、编组 units 也钉死试墨，任务却被按池均衡静默改道到 dsh 车道（试锋）
 *   ⇒ 起跑 22 秒 zero_change 终局（dsh 会话秒死第三案）。点名与 units 是**合同**，
 *   静默换人 = 单方面改合同；缺省必须是不改合同（拒收），改道只能是显式授权后的动作。
 *
 * 两个入口同时给且互相矛盾 ⇒ 拒收（不替调用方猜它想要哪一档）。
 */
function resolveReroutePolicy(args: Readonly<Record<string, unknown>>): {
  readonly policy: ReroutePolicy;
  readonly allowReroute: boolean;
  /** 调用方**显式给了** reroute_policy 时的取值（没给 = undefined）—— 回执键只在它存在时出现。 */
  readonly explicit: ReroutePolicy | undefined;
} {
  const explicit = readReroutePolicy(args);
  const allow = readAllowReroute(args);
  if (explicit === undefined && allow === undefined) {
    return { policy: 'reject', allowReroute: false, explicit: undefined };
  }
  if (explicit === undefined) {
    return { policy: allow === true ? 'allow_reroute' : 'reject', allowReroute: allow === true, explicit: undefined };
  }
  if (allow === undefined) {
    return { policy: explicit, allowReroute: explicit === 'allow_reroute', explicit };
  }
  if ((explicit === 'allow_reroute') !== allow) {
    throw new McpToolError(
      'invalid_arguments',
      `参数 allow_reroute=${allow} 与 reroute_policy=${explicit} 互相矛盾 —— 本次不派单`,
      {
        retryable: false,
        hint:
          '两个参数只给一个：要么 allow_reroute=true（授权改道），要么 reroute_policy=queue / reject；' +
          '不改道就都不给（缺省拒收）',
        details: {
          reason: 'reroute_authorization_conflict',
          allow_reroute: allow,
          reroute_policy: explicit,
        },
      }
    );
  }
  return { policy: explicit, allowReroute: allow, explicit };
}

/**
 * 容量守门的**判据**（单一实现，@since task_1798051473178_18）——
 *   本副本在办任务数 ≥ 上限（MAX_TASKS）= 队列真满了。
 *
 * why 单独成函数（而不是两处各写一遍）：受理面用它拒「真满了」（task_capacity_exceeded），
 *   改道拒收面用它判「两道门都成立时谁先说话」（容量门更靠前）。抄一份必然漂 ——
 *   漂了就会出现「容量说没满、改道说满了」这种没法自证的场面。
 */
function capacityReached(state: WorldState, scope: ProjectInstanceId): boolean {
  const scopedTasks = filterInstanceScope(state.tasks ?? [], scope);
  const keptTasks = dropSettledTasks(scopedTasks, MAX_TASKS - 1);
  return keptTasks.length >= MAX_TASKS;
}

/**
 * 信封的「停在哪」读数（@since task_1798470703170_16 · S3 T3 组 10「list pausedOn」）：
 *   'approval' = 等人批准（awaiting_approval）；'question' = 挂着阻塞提问（running +
 *   pipeline.stage=needs_copilot + 非空问题）；两者都不是 = null（没停，或在跑）。
 *
 * why 判据单源：approval 就是信封自己的 status；question 是「挂着阻塞提问」的**信封读数**
 *   —— 投影层（task-result-node.ts）恒写 pendingQuestions 键（空数组兜底），取它里面
 *   blocking === true 的条目（同一份口径的另一半：stratix_task_status 的 pending_questions
 *   也是这个读数）。类型面按 contracts（不重声明投影键）⇒ 经只读窄口取，不拿 as any。
 */
export function pausedOnOfEnvelope(envelope: TaskResultEnvelope): 'approval' | 'question' | null {
  if (envelope.status === 'awaiting_approval') return 'approval';
  const pending = (envelope as { readonly pendingQuestions?: unknown })['pendingQuestions'];
  if (Array.isArray(pending) && pending.some((item) => (item as { blocking?: unknown })?.blocking === true)) {
    return 'question';
  }
  return null;
}

/**
 * 点名角色名下的**占用明细**（@since task_1798051473178_18）—— 拒收时点名「谁占着」。
 *
 * 口径 = 该角色名下**未终态**的活（queued / running / awaiting_approval）。
 *   why 用 core 的 isActiveTaskStatus（终态集合只有这一份，在 @stratix-rts/task-engine）：
 *   「什么算终态」不在派单面另写一份 —— 抄一份必然漂。
 *   与按池均衡的「在办深度」同一组状态（tools/unit-balance.ts 的在办口径）。
 */
function rerouteOccupants(
  state: WorldState,
  characterId: string
): ReadonlyArray<{ readonly id: string; readonly status: string; readonly reason: string }> {
  return (state.tasks ?? [])
    .filter((task) => task.characterId === characterId && isActiveTaskStatus(task.status))
    .map((task) => ({
      id: task.id,
      status: task.status,
      reason:
        task.status === 'running'
          ? 'running_now'
          : task.status === 'queued'
            ? 'queued_not_started'
            : task.status === 'awaiting_approval'
              ? 'awaiting_approval'
              : 'active_task',
    }));
}

/**
 * 车道**显式事故标记**（@since task_1798051473178_18）—— 改道落点的防呆判据。
 *
 * 判据只有一份：熔断器的只读快照（host.rateLimitSnapshot()）里的通道观察态。
 *   - observation = 'unavailable'（**疑似永久不可用** = 显式事故标记；连续心跳失败达阈值
 *     ⇒ app 层 admit 一律不受理，blockedBy=channel_unavailable）；
 *   - observation = 'degraded' 且心跳未到期（nextHeartbeatAt > now）⇒ admit 以
 *     heartbeat_pending 拒（通道状态未知，下一次心跳才给证据）。
 * 两种都是「挪过去必被受理门拒」= 白派一次 ⇒ 不作候选。
 *
 * why 不另找事故台账：熔断/心跳状态只有这一份真相源；快照里没有的通道 = 从没出过事（如实不拦）。
 * why 与熔断闸（breakerGateBlock）并列而不是并进去：那一份判的是「冷却中的限流熔断」，
 *   这一份判的是「观察态事故标记」—— 两份判据的机器可读口径不同（rate_limit_breaker_open vs 本函数文案）。
 */
function incidentLaneReason(
  snapshot: TaskRateLimitSnapshot | undefined,
  kind: string | null
): string | null {
  if (!snapshot || !kind) return null;
  const channel = snapshot.channels.find((item) => item.kinds.some((member) => member === kind));
  if (!channel) return null; // 快照里没有这条通道 = 从没出过事（如实不拦）。
  const view = channel.view;
  if (view.observation === 'unavailable' || view.unavailable === true) {
    return `lane_unhealthy：通道（${kind}）已被标注「疑似永久不可用」（连续心跳失败 ${view.heartbeatFailures} 次）—— 挪过去必被受理门拒，不作候选`;
  }
  if (view.observation === 'degraded' && view.nextHeartbeatAt > snapshot.now) {
    return `lane_unhealthy：通道（${kind}）心跳未到期（observation=degraded）—— 挪过去必被受理门以 heartbeat_pending 拒，不作候选`;
  }
  return null;
}

/** 单任务超时的合法上限（60 分钟）；下限保持 1000ms。 */
const MAX_TASK_TIMEOUT_MS = 3_600_000;
const MAX_TASK_IDLE_TIMEOUT_MS = 3_600_000;
const MAX_TASK_OUTPUT_EVENTS = 1_000_000;

/**
 * 参考图（referenceFiles）的三条上限 —— **单一来源**（@since mission_1796617749404_46 S1）。
 *
 * why 数值放这里（实现处）而不散成多份本地常量：条数上限在本文件判，体积上限由宿主端口的
 *   node 实现判（src/app/services/task-reference-files-node.ts）—— 两处若各写一份，改一处
 *   另一处就悄悄漂了（与 GOAL_TITLE_MAX 的收口教训同款）。
 * why 这些数比 mcode 的硬上限（20 个 / 合计 100 MB）小一截：CLI 侧的报错是以不可预期的形式
 *   冒出来的（自己抛、报文还不带可读文案），我们的守门要在**派单前**用可读的文案拒掉。
 */
export const MAX_REFERENCE_FILES = 8;
export const MAX_REFERENCE_FILE_BYTES = 10 * 1024 * 1024;
export const MAX_REFERENCE_FILES_TOTAL_BYTES = 50 * 1024 * 1024;

/**
 * 审计来源的合法取值全集（spec §2.0：ui | mcp | script | agent）。
 * why mcp 也在里面：schema 的 `default` 必须在自己的 `enum` 内 —— default 不在 enum 里 = 自相矛盾，
 * 严格模式的 schema 校验器会直接拒收这张 schema（P4 缺口，2026-11-03 MCP 评估）。
 * why 显式传 mcp 也合法：它与缺省同义（这条单本来就是经 MCP 进来的），记 mcp 不算撒谎。
 * ui 仍然拒绝：界面派的单不经 MCP 进来，认它等于替调用方伪造来源。
 */
const ORIGIN_VALUES = ['mcp', 'agent', 'script'] as const;
/** 缺省来源：经 MCP 进来的派单一律记 mcp。 */
const DEFAULT_ORIGIN = 'mcp';

/**
 * 缺省超时的回执警告文案（task_1797313713300_6 误杀防御，方案 b）：
 * assign 请求**未显式传 timeout_ms** 时，受理回执带 `timeout_default_warning`、
 * stratix_task_status 的任务详情带同名同文案字段 —— 显式传值（含 600000 本身）时零警告
 * （连键都不带，回执形状与旧版逐字不变）。
 * why 是警告不是改值：DEFAULT_TASK_TIMEOUT_MS 的数值被持久化读取归一钉住
 *   （task-record-dao.ts 读口 —— 历史 NULL 老行的生效值会跟着变），且有既有测试钉死
 *   600000（task-timeout.test / task.test / pull.test）；上限 MAX_TASK_TIMEOUT_MS（3600000）
 *   的调整超出本单文件域（SPEC §5 停手条款）→ 只把风险说出口，不擅动数值。
 */
const TIMEOUT_DEFAULT_WARNING =
  '本任务未显式传 timeout_ms，将用 600000 缺省；沙箱真实任务建议显式传 1800000 或更高。';

/**
 * 这条任务的缺省超时警告（task_1797313713300_6·b）：判据单源 —— 任务**自身**没带
 * timeoutMs（undefined = 派单时未显式传）才警告。受理回执、幂等重放、status 任务详情
 * 三处共用同一函数，不在回显层各写一份判据（防漂移）。
 */
function timeoutWarningFor(task: CharacterTask | PersistedTaskRecord): string | null {
  return task.timeoutMs === undefined ? TIMEOUT_DEFAULT_WARNING : null;
}

type Origin = (typeof ORIGIN_VALUES)[number];

export function assignmentReceipt(
  task: CharacterTask | PersistedTaskRecord,
  state: WorldState,
  origin: Origin,
  replay: boolean,
  title: string | null,
  timeoutWarning: string | null = null,
  /**
   * 本次派单**显式指定**的项目副本（写路径参数化，@since task_1797322410195_8）。
   *
   * why 只在显式指定时带这个键：没传 instance 的调用方拿到的回执必须与旧版**逐字相同**
   *   （「只增不破」：回执形状是既有契约的一部分）。
   */
  requestedInstance: string | null = null,
  /**
   * 扇出前成本预估段（受理面算的那份；@since task_1797908333930_10）。
   *
   * why 是**参数**而不是塞进回执主体：回执主体是「这张单是什么」，本段是
   *   「这张单大概要烧多少、累计烧到哪了」—— 两者分开，调用方一眼能分清事实与预估。
   * 幂等重放的回执**不带**本段（重放返回的是首次那条单，预估在 usage 账本里可回查）。
   */
  fanoutSection: FanoutReceiptSection | null = null,
  /**
   * **run 回执段**（@since task_1797970004686_6 · Agent 兼容 S4 读面接线）——
   *   这一轮 run 的受理事实（runId / 首次 runId / 受理-完成两态 / seq 跨度）。
   *
   * why 是**参数**而不是回执主体里的固定键：回执主体是「这张单是什么」，回执段是
   *   「这一轮跑过没有、跑到哪」—— 没跑过 run 的单**没有这段**（键整个缺席，零回退）。
   * 幂等重放那一条才有它（那条单**已经跑过** ⇒ 原 run 查得到）。
   */
  runReceipt: RunReceiptProjection | null = null,
  /**
   * 目标仓回执段（@since task_1798354347777_3 · world-源任务交付形态）——
   *   本次派单**显式声明**的 `workspace.target_repo`。
   *
   * why 是**参数**而不是 workspace 段里的固定键：回执红线 —— 缺省 server 单的回执
   *   必须与引入前**逐字相同**（键整个缺席）；声明了才回显（幂等重放也回显
   *   **本次调用**声明的值，与 title 同一口径 —— 重放只说本次调用说了什么）。
   */
  targetReceipt: { target_repo: TargetRepo } | null = null,
) {
  const character = state.characters.find((item) => item.id === task.characterId);
  const workspace = 'workspace' in task ? task.workspace : undefined;
  // —— 排队原因五键（@since task_1798514396126_81 · 需求③）——
  //   只对 queued 任务给出（其余相位连键都不出现 —— 与 task-result-node 的投影同一口径）。
  //   判据单源 = @stratix-rts/task-engine 的 taskQueueReasonOf（与出队守门 / 结果读口共用
  //   这一份，绝不在回执层另写一份判据）。工具层拿不到服务侧进程内的 busy 集
  //   （app/services/task-service.ts 的并发纪律表）⇒ 不传 busyCharacters，判据按 tasks
  //   在办状态缺省推导（running / awaiting_approval 即忙）—— 与读口投影同口径；
  //   局限如实记下：受理瞬间「刚入队还没起跑」的自家单可能被按 character_busy 归因。
  const queueInfo: TaskQueueReasonResult | null =
    task.status === 'queued'
      ? taskQueueReasonOf({
          subject: task as TaskQueueSubject,
          tasks: state.tasks ?? [],
          missions: state.missions ?? [],
          activeInstanceId: state.activeInstanceId,
          now: Date.now(),
        } satisfies TaskQueueReasonInput)
      : null;
  return {
    task_id: task.id,
    character: { id: task.characterId, name: character?.name ?? null, agent_kind: character?.agentKind ?? null },
    status: task.status,
    // 排队原因（@since task_1798514396126_81）：**只对 queued 任务给出**，五键成组出现
    //   （原因 / 占着谁 / 已等多久 / 缺哪条依赖 / 缺哪本副本），消费方不必按 reason 再猜
    //   该看哪个键。非 queued 的回执形状与引入前逐字不变（零回退）。
    ...(queueInfo !== null
      ? {
          queue_reason: queueInfo.reason,
          blocking_task_id: queueInfo.blockingTaskId,
          queue_wait_ms: queueInfo.queueWaitMs,
          missing_dependency_ids: [...queueInfo.missingDependencyIds],
          missing_instance_id: queueInfo.missingInstanceId,
        }
      : {}),
    ...(requestedInstance !== null ? { instance_id: requestedInstance } : {}),
    /** 派单方给的目标标题（trim 后）；没给为 null（标题由需求全文首句推导）。 */
    title,
    mission_id: task.missionId ?? null,
    driver: task.driver ?? null,
    origin,
    idempotency_key: task.idempotencyKey ?? null,
    idempotent_replay: replay,
    timeout_ms: task.timeoutMs ?? DEFAULT_TASK_TIMEOUT_MS,
    // 缺省超时警告（task_1797313713300_6·b）：只在**未显式传** timeout_ms 时说话；
    //   显式传值时本键不存在 —— 回执形状与旧版逐字不变（零变化钉子）。
    ...(timeoutWarning ? { timeout_default_warning: timeoutWarning } : {}),
    idle_timeout_ms: task.idleTimeoutMs ?? null,
    // 受理段窗口回显（@since task_1798591680085_7）：与 idle_timeout_ms 同款**恒带**
    //   （没点名 ⇒ null = 用运行时缺省 120000ms）。键枚举测试已同步入列。
    //   why in 守卫：入参是 CharacterTask | PersistedTaskRecord 联合 —— 持久化记录
    //   （重启后的幂等重放路径）没有这个字段（本单持久化链不在写范围），如实回 null。
    provision_timeout_ms: 'provisionTimeoutMs' in task ? (task.provisionTimeoutMs ?? null) : null,
    max_output_events: task.maxOutputEvents ?? null,
    workspace: workspace ? {
      base_ref: workspace.baseRef ?? 'HEAD',
      branch: workspace.branch ?? `stratix/${task.id}`,
      retain: workspace.retain ?? true,
      allowed_paths: workspace.delivery?.allowedPaths ?? null,
      forbidden_paths: workspace.delivery?.forbiddenPaths ?? null,
      verification_commands: workspace.delivery?.verificationCommands ?? null,
      // 已知副产物豁免登记（@since task_1798322048567_1）：**只在显式声明时**带这个键 ——
      //   未声明的任务回执逐字不变（零回归）；声明了才看得到「收尾会恢复哪些副产物路径」。
      ...(workspace.delivery?.sideEffectExemptPaths !== undefined
        ? { side_effect_exempt_paths: [...workspace.delivery.sideEffectExemptPaths] }
        : {}),
      // 附加可写仓路径（@since task_1797877158370_79）：**只在显式声明时**带这个键 ——
      //   没声明的任务回执逐字不变（零回归）；声明了才看得到「沙箱会为哪些仓开可写洞」。
      ...(workspace.extraRwPaths !== undefined ? { extra_rw_paths: [...workspace.extraRwPaths] } : {}),
    } : null,
    ...(fanoutSection !== null ? fanoutSection : {}),
    // run 回执段（@since task_1797970004686_6）：**有回执才出键**（有才出、无则整个缺席）。
    ...(runReceipt !== null ? { run_receipt: runReceipt } : {}),
    // 目标仓回执段（@since task_1798354347777_3）：**显式声明才出键**（缺省单逐字不变）。
    ...(targetReceipt !== null ? targetReceipt : {}),
    queued_at: task.createdAt,
    poll: { tool: 'stratix_task_status', args: { task_id: task.id } },
    wait: { tool: 'stratix_task_wait', args: { task_id: task.id } },
  };
}

/**
 * 读取可选的目标标题（task_267_02）。
 *
 * why 自己写而不用 optionalString：optionalString 把 trim 后为空的串当缺省处理
 *   （返回 undefined）—— 那是「没给标题」与「给了个空白标题」两回事，后者必须报错。
 *   这里只做**读取**（形状判：给了必须是字符串），空值 / 换行 / 长度的**业务校验**
 *   留给调用方按合同逐条抛 invalid_arguments。
 *
 * why 返回**未 trim** 的原值：换行必须按原值判（尾随换行 trim 后看不见），
 *   空值与长度则按 trim 后的值判（合同口径）。
 */
function optionalTitle(args: Readonly<Record<string, unknown>>): string | undefined {
  const value = args.title;
  if (value === undefined) return undefined;
  // null / 非字符串：与 schema 门（type: string）同一口径 —— 显式 null 也要拒，不当缺省。
  if (typeof value !== 'string') {
    throw new McpToolError('invalid_arguments', '参数 title 必须是字符串');
  }
  return value;
}

/**
 * 读取可选的参考图路径数组（mission_1796617749404_46 S1）。
 *
 * why 自己写而不用 optionalStringArray：那一个把显式 `null` 当缺省（返回 undefined）——
 *   「没给参考图」与「给了个 null」是两回事，后者必须报错（同 optionalTitle 的口径）。
 *   这里只做**读取 + 形状判**（给了必须是数组、每项必须是非空字符串）；
 *   条数上限与路径合法性留给调用方按合同逐条抛 invalid_arguments。
 *
 * why 逐项 trim：仓内数组入参的既有口径（optionalStringArray）逐项 trim；且最终带进
 *   core 命令的是**归一后**的 realpath 绝对路径，调用方给的原样串不会原样落库。
 */
function optionalReferenceFiles(args: Readonly<Record<string, unknown>>): readonly string[] | undefined {
  const value = args.referenceFiles;
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) {
    throw new McpToolError('invalid_arguments', '参数 referenceFiles 必须是数组');
  }
  return value.map((item, index) => {
    if (typeof item !== 'string' || item.trim().length === 0) {
      throw new McpToolError('invalid_arguments', `参数 referenceFiles[${index}] 必须是非空字符串`);
    }
    return item.trim();
  });
}

/**
 * 读取可选的工作区参数。
 *
 * why retain 键**缺席时不物化**（task_1797610162708_9 · mission_1797604994863_1 的修法①）：
 *   派单边界过去把「缺省保留」一律补成 `retain: true` 传下去 ⇒ 登记处记成
 *   `retainExplicit = true`（人明确说了别删）⇒ 回收判据
 *   （`src/stratix-gateway/service/retained-workspace-reclaim.ts` 的 `retain_explicit` 一道）
 *   把整批工作区误伤成「永不动」。判据那把尺读的是**显式**保留，不是缺省保留。
 *   改法：键缺席 ⇒ 请求里不出现 retain ⇒ 登记处 `retainExplicit` 为 false
 *   （`task-workspace-lifecycle-node.ts`：`workspace.retain === true` 才算显式）
 *   ⇒ 回收判据可正常考察这条工作区；显式给出（true / false）⇒ 原样保留，
 *   显式 `retain: true` 仍永不被回收判据触碰。
 *   收尾行为一点不变：`workspace.retain ?? true`（`retainRequested`）仍是 true ⇒ 目录照旧保留。
 */
/** 派单面读出来的工作区参数：合同 spec + 附加仓的**写域声明** + 目标仓（不进 task-engine 的 spec）。 */
interface OptionalWorkspaceResult {
  /** 落进任务合同的工作区 spec（`TaskWorkspaceSpec`）。 */
  readonly workspace: TaskWorkspaceSpec;
  /**
   * 附加仓的写域声明（仓内允许改动的子路径；@since task_1798354347777_3 之前是
   * extra-rw sidecar 的两字段之一；@since task_1798354347777_3 起 targetRepo 与它并列）。
   *
   * why 不落进 `TaskWorkspaceSpec`：那个类型在 packages/task-engine（派单红线禁改），
   *   而「附加仓内允许改动的子路径」是**本单新增的合同语义** —— 走 sidecar 承载
   *   （`task-extra-rw/<taskId>.json`，与基线同落点），审计留痕里逐字记着。
   */
  readonly extraRwScope: readonly ExtraRepoScopeDeclaration[];
  /**
   * 目标仓声明（`workspace.target_repo`；@since task_1798354347777_3）。
   *
   * why 不落进 `TaskWorkspaceSpec`：同上（task-engine 禁改）；它不进合同的 spec 是因为
   *   受理面已把它消费完（归属校验 + worktree 物化在 registry 直登的那份仓），
   *   合同与回执只回显 `target_repo` 键（显式声明才带键，缺省逐字不变）。
   * 缺省 = undefined（= server 语义，行为与引入前逐字相同）。
   */
  readonly targetRepo?: TargetRepo;
}

function optionalWorkspace(args: Readonly<Record<string, unknown>>): OptionalWorkspaceResult | undefined {
  const value = optionalObject(args, 'workspace');
  if (!value) return undefined;
  const baseRef = optionalString(value, 'base_ref');
  const branch = optionalString(value, 'branch');
  // 缺席 / null ⇒ 不物化；显式给了 ⇒ 原样保留（类型不对仍由 optionalBoolean 抛 invalid_arguments）。
  const retain =
    value.retain === undefined || value.retain === null
      ? undefined
      : optionalBoolean(value, 'retain', false);
  // —— 附加可写仓（@since task_1797877158370_79）—— 缺省**不物化**（键不出现）。
  const extraRwPaths = readExtraRwPaths(value);
  // —— 附加仓的写域声明（@since task_1797886639168_12 · m4）—— 缺省**不物化**（空数组）。
  const extraRwScope = readExtraRwScope(value, extraRwPaths ?? []);
  // —— 目标仓声明（@since task_1798354347777_3）—— 缺省**不物化**（undefined）。
  //   词表外取值由 optionalEnum 抛 invalid_arguments（与 origin 同款）。
  const targetRepo = optionalEnum(value, 'target_repo', TARGET_REPO_VALUES) as TargetRepo | undefined;
  return {
    workspace: {
      ...(baseRef !== undefined ? { baseRef } : {}),
      ...(branch !== undefined ? { branch } : {}),
      ...(retain !== undefined ? { retain } : {}),
      ...(extraRwPaths !== undefined ? { extraRwPaths } : {}),
    },
    extraRwScope,
    ...(targetRepo !== undefined ? { targetRepo } : {}),
  };
}

/**
 * 读取并校验**附加仓的写域声明**（`workspace.extra_rw_scope`；@since task_1797886639168_12 · m4）。
 *
 * 语义：声明「某个附加仓里允许改动的子路径」—— 交付时的附加仓审计据此判越界
 *   （落在声明之外 ⇒ 越界；没声明的仓 ⇒ 整仓合法，只留痕不判死）。
 *
 * why 校验落在派单面：声明与仓对不上（声明了不在 `extra_rw_paths` 里的仓）⇒
 *   **零副作用拒收**（不建单、不建工作区、不占角色、不起 CLI）——
 *   等到交付时才发现「这个仓根本没开可写洞」，代价是整轮白跑。
 *
 * 口径：
 *   - 缺省 / 空数组 ⇒ 不物化（回执与合同形状与本单引入前逐字相同，零回归）；
 *   - 每条声明的 `repo` 必须是**已点名**的附加仓（否则 invalid_arguments）；
 *   - `scope_paths` 是**仓内相对**路径前缀（`dir/**` 折成 `dir`；禁绝对路径 / `..` / 通配）。
 */
function readExtraRwScope(
  workspace: Readonly<Record<string, unknown>>,
  declaredRepos: readonly string[],
): readonly ExtraRepoScopeDeclaration[] {
  const raw = workspace.extra_rw_scope;
  if (raw === undefined || raw === null) return [];
  const normalized = normalizeExtraRepoScopeDeclarations(raw);
  if (!normalized.ok) {
    throw new McpToolError(
      'invalid_arguments',
      `参数 workspace.extra_rw_scope 非法：${normalized.detail}`,
      {
        hint:
          '附加仓写域声明的形状是 [{ repo: \'/abs/path\', scope_paths: [\'assets\', \'src/foo/**\'] }]；'
          + 'repo 必须是绝对路径且**已列进** workspace.extra_rw_paths；scope_paths 是仓内相对路径前缀。',
      },
    );
  }
  for (const declaration of normalized.declarations) {
    if (!declaredRepos.includes(declaration.repo)) {
      throw new McpToolError(
        'invalid_arguments',
        `参数 workspace.extra_rw_scope 声明的仓未在 workspace.extra_rw_paths 里点名：${declaration.repo}`,
        {
          hint:
            '写域声明只能针对已点名的附加可写仓（沙箱只给 extra_rw_paths 点名的仓开可写洞）；'
            + '要么把该仓补进 extra_rw_paths，要么删掉这条声明。',
          details: { repo: declaration.repo, extra_rw_paths: [...declaredRepos] },
        },
      );
    }
  }
  return normalized.declarations;
}

/**
 * 读取并校验**附加可写仓路径**（`workspace.extra_rw_paths`；@since task_1797877158370_79）。
 *
 * why 校验落在派单面：路径不合法 ⇒ **零副作用拒收**（不建单、不建工作区、不占角色、不起 CLI）——
 *   等到 worker 在沙箱里撞 EROFS 才暴露，代价是整轮白跑（事故 task_1797865668123_59：
 *   worker 连提两问阻塞，父会话只能手工把 world 仓克隆进 execution/data/world-clone 才解堵）。
 * why 复用 app 层那把尺（cli-transport/sandbox-whitelist.ts 的 `checkExtraWritablePath`）：
 *   派单面与沙箱面**同一把尺** —— 抄一份必然漂（漂了就出现「派单收得下、沙箱却不开洞」）。
 *
 * 口径：缺省 / 空数组 ⇒ **不物化**（键不出现 ⇒ 落库 spec 与沙箱清单逐字不变）；
 *   给了 ⇒ 逐条校验并把归一后的路径带进合同（`TaskWorkspaceSpec.extraRwPaths`）。
 *
 * @returns 声明了且非空 ⇒ 归一后的绝对路径数组；没声明 / 空数组 ⇒ undefined（不物化）。
 */
function readExtraRwPaths(
  workspace: Readonly<Record<string, unknown>>
): readonly string[] | undefined {
  const raw = optionalStringArray(workspace, 'extra_rw_paths');
  if (raw === undefined || raw.length === 0) return undefined;
  const checked: string[] = [];
  for (const [index, candidate] of raw.entries()) {
    const result = checkExtraWritablePath(candidate);
    if (!result.ok) {
      throw new McpToolError(
        'invalid_arguments',
        `参数 workspace.extra_rw_paths[${index}] 非法：${result.reason}`,
        {
          hint:
            '附加可写仓路径必须是最简的绝对路径：以 / 开头、禁 ".." 段、禁 ".git" 段、禁 "/"、禁落在 /proc 与 /dev 之下；例：/home/user/Work/stratix-world',
        }
      );
    }
    checked.push(result.path);
  }
  return checked;
}

/**
 * 读取可选的**续 WIP 源任务号**（`continueFromTaskId`，@since task_1797841741629_8）。
 *
 * why 自己写而不用 optionalString：空串是「我明明指定了源任务」的一次失手 ——
 *   当缺省处理会让这条单悄悄按普通派发派出去（基点变成 HEAD，落点与调用方以为的不一样）。
 *   空串按参数错误拒收（零副作用），与 `instance` 的空串口径同款。
 */
function readContinueFromTaskId(args: Readonly<Record<string, unknown>>): string | undefined {
  const value = args.continueFromTaskId;
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') {
    throw new McpToolError('invalid_arguments', '参数 continueFromTaskId 必须是字符串');
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    throw new McpToolError('invalid_arguments', '参数 continueFromTaskId 不能是空串', {
      hint: '不给这个键 = 普通派单（基点照 workspace.base_ref 走）；给了就必须是真实的任务号',
    });
  }
  return trimmed;
}

/**
 * 解析**续 WIP 的新任务基点**（@since task_1797841741629_8）的结果。
 *
 * ok=true ⇒ 拿到基点（那个 WIP 快照提交）；
 * ok=false ⇒ 拿不到 —— 带一个**已经构造好的**拒收错误（调用方决定何时抛）。
 */
type ContinueBaseOutcome =
  | { readonly ok: true; readonly baseRef: string }
  | { readonly ok: false; readonly error: McpToolError };

/**
 * 解析**续 WIP 的新任务基点**（@since task_1797841741629_8）。
 *
 * 语义：新任务的基点 = 被续任务**登记处**的 WIP 快照提交（不是手工 git diff → git apply）。
 * why 解析不出来就拒收（不给「任意 commit 都能当 base」开口子）：没有登记处的 WIP
 *   就没有「据以续接」的事实 —— 放行等于允许伪造基点（红线）。
 * why 拒收而不是放行：基点猜错了的后果不是「跑偏一点」，而是 worker 在错的基线上干完活、
 *   交付时 G2 按错基点判越界 —— 白烧一轮。
 * why 返回结果而不是直接抛：幂等重放要能拿回**首次**那条单（哪怕源任务的登记条目后来被回收），
 *   抛错的时机交给调用方（重放检查之后）。
 */
async function resolveContinueBase(
  host: McpHost,
  sourceTaskId: string,
  expectedRepoRoot?: string | null,
): Promise<ContinueBaseOutcome> {
  const probe = host.wipBase;
  if (!probe) {
    return {
      ok: false,
      error: new McpToolError('invalid_arguments', '当前宿主不支持 continueFromTaskId（没有续 WIP 基点解析口）', {
        retryable: false,
        hint: '改用 workspace.base_ref 自指定基点；或换用挂了续 WIP 基点解析口的宿主（service 进程）',
        details: { reason: 'continue_from_unsupported', sourceTaskId },
      }),
    };
  }
  let resolved: McpWipBase;
  try {
    resolved = await probe.resolve({ taskId: sourceTaskId });
  } catch (error) {
    return {
      ok: false,
      error: new McpToolError(
        'invalid_arguments',
        `续 WIP 基点解析失败：${error instanceof Error ? error.message : String(error)} —— 本次不派单`,
        {
          retryable: false,
          hint: '登记处读不出来或 git 不可用时判不了续接基点：改用 workspace.base_ref 自指定基点',
          details: { reason: 'continue_from_unresolvable', sourceTaskId },
        },
      ),
    };
  }
  // ── 跨仓 WIP 闸（@since task_1798740693928_4）──
  //   被续任务那条工作区物化在**哪个仓**（登记条目的 sourceRoot），本单要物化在**哪个仓**
  //   （本单的目标检出）—— 两者必须是同一份检出。跨仓续接 = 基点落在另一份仓的提交上，
  //   新工作区建不出来（基点在目标检出里不可达）⇒ 零副作用拒收并点名两份路径。
  //   判不了（登记条目没带仓根 / 本单没声明目标检出）⇒ 放行（既有语义逐字不变）。
  if (
    typeof expectedRepoRoot === 'string'
    && expectedRepoRoot.trim().length > 0
    && typeof resolved.sourceRoot === 'string'
    && resolved.sourceRoot.trim().length > 0
    && !sameCheckoutPath(resolved.sourceRoot, expectedRepoRoot)
  ) {
    return {
      ok: false,
      error: new McpToolError(
        'invalid_arguments',
        `跨仓续 WIP：被续任务「${sourceTaskId}」的工作区在「${resolved.sourceRoot}」，`
        + `本单要物化在「${expectedRepoRoot}」—— 两份不是同一份检出，本次不派单`,
        {
          retryable: false,
          hint:
            '续接的基点只认**同一份检出**里的提交：把承接实例改成被续任务那一本，'
            + '或改用 workspace.base_ref 自指定基点',
          details: {
            reason: 'continue_from_cross_repo',
            sourceTaskId,
            source_repo_root: resolved.sourceRoot,
            target_repo_root: expectedRepoRoot,
          },
        },
      ),
    };
  }
  if (!resolved.wipCommit) {
    return {
      ok: false,
      error: new McpToolError(
        'invalid_arguments',
        `任务「${sourceTaskId}」没有可续的 WIP 快照提交：${resolved.reason ?? '判不出'} —— 本次不派单`,
        {
          retryable: false,
          hint:
            '续接的基点只认**登记处**的 WIP 快照提交（零改动 / 还没落终态 / 收尾提交是 worker 自己的提交 / '
            + '该提交在当前派单根不可达 ⇒ 都没有可续的基点）：改用 workspace.base_ref 自指定基点，'
            + '或先让上一轮任务落成 WIP 快照再续',
          details: {
            reason: resolved.reasonCode,
            sourceTaskId,
            available: resolved.available,
          },
        },
      ),
    };
  }
  return { ok: true, baseRef: resolved.wipCommit };
}

/**
 * 写范围自洽冲突（mission_1797119057482_6）：一条 allowed 被一条 forbidden 压住。
 *
 * `allowedPath` —— 被压住的那条 allowed 条目（原文，归一后）；
 * `forbiddenPath` —— 压住它的 forbidden 条目（原文，归一后）。
 */
interface ScopeConsistencyConflict {
  readonly allowedPath: string;
  readonly forbiddenPath: string;
}

/**
 * 续 WIP 预检的**交集判定**（@since task_1797377409906_4）：touched 里「落在本单合同
 * 前缀之内（allowed 或 forbidden）」的文件。前缀来自 auditTaskWriteScope 返回的
 * **归一化后**合同（与 G2 完全同一把尺，见下方预检内联注释）。
 *
 * why 只要交集：本单 worker 能写的只有合同内的路径 —— 既有 WIP 里只有与合同**相交**
 * 的触点才可能被这单接手续写或碰撞；纯合同外的触点（如别的单压着的 docs/ 笔记）
 * 与本单交付零交集，不构成「这单接手会越界」的证据，不再拿来拒单。
 */
function wipContractIntersection(
  touched: readonly string[],
  audit: Pick<TaskDeliveryWriteScopeAudit, 'allowedPaths' | 'forbiddenPaths'>,
): string[] {
  return touched.filter((candidate) =>
    audit.allowedPaths.some((prefix) => isPathPrefix(prefix, candidate)) ||
    audit.forbiddenPaths.some((prefix) => isPathPrefix(prefix, candidate))
  );
}

/**
 * 既有守卫用例从 '../task' 取这两个入口（路径不变，省得改一堆 import）。
 * 判定本体在 deliverable-intent.ts —— 读语义路径不判写授权，写语义路径照旧判。
 */
export { extractDeliverablePaths, findUncoveredDeliverables };

// 拒收文案搬进 deliverable-intent.ts（formatDeliverableScopeViolation）——
//   占位形态路径要追加「占位形态按前缀目录归口校验」与缺失目录，文案与脚本层逐字同源。

/**
 * 找第一对「allowed 被 forbidden 压住」的条目；没有矛盾返回 null。
 *
 * why 只判这一个方向：forbidden 落在 allowed **之内**（allowed=`src/a`、
 * forbidden=`src/a/secret.ts`）是**收窄**写范围，不是矛盾 —— 那种合同照旧受理。
 * 反过来（allowed 落在 forbidden 之内）才是矛盾：门禁 forbidden 优先 ⇒
 * 允许写的那条路径根本写不了 ⇒ worker 无论怎么写都越界。
 */
function findScopeConsistencyConflict(
  allowedPaths: readonly string[],
  forbiddenPaths: readonly string[],
): ScopeConsistencyConflict | null {
  for (const allowedPath of allowedPaths) {
    for (const forbiddenPath of forbiddenPaths) {
      if (isPathPrefix(forbiddenPath, allowedPath)) {
        return { allowedPath, forbiddenPath };
      }
    }
  }
  return null;
}

/**
 * 自洽预检的拒收文案 —— **与 scripts/stratix-dispatch.py 同源**（两边必须同步）。
 *
 * why 两处都要有：脚本层在本地先拦一层（不发 MCP 请求、零副作用），
 * MCP 层是权威兜底（任何直连 MCP 的调用方都拦得住）—— 两处给**同一份点名**，
 * 免得同一份合同在两层看到两种说法。
 */
function scopeConsistencyConflictMessage(conflict: ScopeConsistencyConflict): string {
  return `写范围合同自相矛盾：allowedPaths「${conflict.allowedPath}」被 forbiddenPaths「${conflict.forbiddenPath}」压住 —— 本次不派单`;
}

function requiredEnvForAssignment(
  agentKind: AgentKind | null,
  env: Readonly<Record<string, string | undefined>> = process.env,
): readonly string[] {
  if (agentKind === null || !(AGENT_KINDS as readonly AgentKind[]).includes(agentKind)) return [];
  if (agentKind === 'dsh') {
    const rawEndpoint = env[DSH_MODEL_ENDPOINT_ENV_VAR];
    if (rawEndpoint !== undefined && rawEndpoint.trim().length > 0) {
      const parsed = parseDshModelEndpoint(rawEndpoint);
      if (parsed.ok) return [parsed.endpoint.apiKeyEnv];
    }
  }
  return manifestForKind(agentKind as BuiltinAgentKind).requiredEnv;
}

/**
 * 依赖形态登记的**词表**（@since task_1797567794501_49 · 豁免链第三段接线）。
 *
 * why 工具层也要有一份：JSON Schema 的 `enum` 是**数据**不是类型 —— 运行期拿不到
 *   `TaskNodeModulesDependency` 这个联合类型的成员表，而 schema 门（mcp/validation.ts）
 *   正是按 enum 拒收词表外的取值。
 * why 与 task-engine 的联合类型**绑死**：`satisfies Record<TaskNodeModulesDependency, true>`
 *   让两边互为穷尽检查 —— 词表漏一个取值 ⇒ 这里编译不过；多写一个 ⇒ 同样编译不过。
 *   （task-engine 侧另有 normalizeTaskDeliveryContract 的词表校验，本层不重复造判定。）
 * why 这里只是**词表**，不是豁免语义：豁免的判定只有一份 ——
 *   合同面 normalizeTaskDeliveryContract（落库前）+ 交付面 G2 审计（task-delivery-node.ts）。
 */
const NODE_MODULES_DEPENDENCY_WORD_TABLE = {
  symlink: true,
  exempt_real: true,
} as const satisfies Record<TaskNodeModulesDependency, true>;

/** 词表的运行时形态（顺序 = 声明顺序，报错文案与 schema 广播顺序一致）。 */
const NODE_MODULES_DEPENDENCY_VALUES = Object.keys(
  NODE_MODULES_DEPENDENCY_WORD_TABLE,
) as TaskNodeModulesDependency[];


/**
 * 读取**素材落点登记**（`assetLanding`；@since mission_1798260743354_41）。
 *
 * why 派单面要能登记它：素材类交付按资源落点纪律**不进主仓**（判例 7f1804e5：sprites 树
 *   不得进主仓），实物落在素材仓 ⇒ 交付 commit 天然不在主仓 master 血统上 ⇒ 血统闸恒判越线
 *   ⇒ 编组任务关不了单（真机 mission_1798259005997_33：父会话被迫 'git merge -s ours'
 *   空吸收血统才关单 —— 绕过式 workaround）。派单方在合同上登记落点 ⇒ 血统闸按
 *   「战报入主仓 + 素材入登记仓」双落点判定放行。
 *
 * why 只判**形状**（这层是 args 读取器的职责）：锚点齐不齐 / 提交号合不合法由合同归一
 *   （@stratix-rts/task-engine 的 normalizeTaskDeliveryContract）判 —— 判据只有一份，
 *   派单面不另抄一份（抄一份必然漂移）。
 *
 * 口径：缺省不传 = 未登记 = 血统闸逐字不变（纯代码交付一点不放宽）。
 */
function readAssetLanding(
  args: Readonly<Record<string, unknown>>
): TaskAssetLanding | undefined {
  const raw = optionalObject(args, 'assetLanding');
  if (!raw) return undefined;
  const repo = optionalString(raw, 'repo');
  if (!repo) {
    throw new McpToolError('invalid_arguments', '参数 assetLanding.repo 必须是非空的素材仓标识', {
      hint: '素材落点登记的形状是 { repo: \'stratix-sprites\', commit: \'363065a\', paths: [\'sprites\'] }；'
        + 'repo 必填（素材的归属仓），commit / branch 至少给一个（外部仓里可复算的锚点）。',
    });
  }
  const commit = optionalString(raw, 'commit');
  const branch = optionalString(raw, 'branch');
  const paths = optionalStringArray(raw, 'paths');
  return {
    repo,
    ...(commit ? { commit } : {}),
    ...(branch ? { branch } : {}),
    ...(paths ? { paths } : {}),
  };
}
function requiredDelivery(args: Readonly<Record<string, unknown>>) {
  const allowedPaths = optionalStringArray(args, 'allowedPaths');
  const forbiddenPaths = optionalStringArray(args, 'forbiddenPaths') ?? [];
  const verificationCommands = optionalStringArray(args, 'verificationCommands');
  const allowEmptyDelivery = optionalBoolean(args, 'allowEmptyDelivery', false);
  // 依赖形态登记（豁免链第三段）：派单方一句话就能登记 node_modules 的形态/豁免。
  // 词表外取值当场 invalid_arguments 拒收（零副作用）—— 不能悄悄当成「未登记」
  // （那会让派单方以为豁免生效了，实际交付时照样被 G2 拒收）。
  const nodeModulesDependency = optionalEnum(
    args,
    'nodeModulesDependency',
    NODE_MODULES_DEPENDENCY_VALUES,
  );
  // G2 内置空白检查豁免登记（@since task_1797919170023_24 · 误杀案 task_1797916649390_17）：
  // 真机捕获样例的合法尾随空白会撞 G2 内置检查 ⇒ 派单方在合同上显式登记豁免路径。
  // 条目含 `:` 当场 invalid_arguments 拒收（零副作用）—— 判罚行定位是 `文件:行` 形状，
  // 含冒号的条目在交付面无法判定，与其放进去静默失效不如当场拒收。
  const whitespaceExemptPaths = optionalStringArray(args, 'whitespaceExemptPaths');
  if (whitespaceExemptPaths?.some((entry) => entry.includes(':'))) {
    throw new McpToolError('invalid_arguments', 'whitespaceExemptPaths 条目不能包含 ":"', {
      hint: '条目是确定性路径前缀（文件路径逐字相等，或 `目录/` 前缀匹配），例如 whitespaceExemptPaths:["tests/fixtures/capture-20261217.txt"]',
    });
  }
  // 预置目录登记（@since task_1798177939438_15）：父会话预复制进任务 worktree 的运行时
  // 依赖（如 `.kling-home` 凭据目录）。任务期间必然写动 ⇒ 自动并入 allowedPaths（不算越界）；
  // 但「排除」语义永远赢——交付枚举与集成合并两层闸门都会把命中条目剔除（永不进交付物）。
  // 缺省不传 = 未登记 = 两层闸门零动作，全链路行为逐字不变。
  const presetPaths = optionalStringArray(args, 'presetPaths');
  // 已知副产物豁免登记（@since task_1798322048567_1）：验收链里已知会改写仓内 tracked
  // 文件的命令（pretypecheck→sync:dev-fallback 改写 dev-fallback-manifest.json 一类）
  // 产生的副产物，派单方在合同上显式登记豁免路径 ⇒ 收尾快照/交付 diff 之前恢复基点形态，
  // worker 不再为「不在写范围的副产物」发 blocking 提问停机等裁决。
  // why 不并入 allowedPaths（与 presetPaths 的差异）：presetPaths 是「运行时依赖、写动属
  // 预期但要排除出交付」；本豁免是「改写是噪声、收尾直接恢复基点」—— 交付物里根本不该
  // 有它，写范围清单保持原样（少列一条就少一条静默放行）。
  // 缺省不传 = 未登记 = 收尾零恢复动作，全链路行为逐字不变。
  const sideEffectExemptPaths = optionalStringArray(args, 'sideEffectExemptPaths');
  // 素材落点登记（@since mission_1798260743354_41）：素材类交付按资源落点纪律不进主仓
  //   ⇒ 交付 commit 不在主仓 master 血统上 ⇒ 血统闸按「战报入主仓 + 素材入登记仓」
  //   双落点判定放行。缺省不传 = 未登记 = 既有血统闸逐字不变（纯代码交付一点不放宽）。
  //   锚点齐不齐 / 提交号合不合法由合同归一判（判据只有一份，派单面不另抄）。
  const assetLanding = readAssetLanding(args);
  if (!allowedPaths || allowedPaths.length === 0) {
    throw new McpToolError('invalid_arguments', 'allowedPaths 必须是非空 repo-relative 路径数组', {
      hint: '声明允许写入的精确文件或目录前缀，例如 allowedPaths:["src/app", "scripts/tool.py"]',
    });
  }
  if (!verificationCommands || verificationCommands.length === 0) {
    throw new McpToolError('invalid_arguments', 'verificationCommands 必须是非空命令数组', {
      hint: '给出会在任务 worktree 内真实执行的验收命令，例如 verificationCommands:["npm test -- --runInBand"]',
    });
  }
  let delivery: ReturnType<typeof normalizeTaskDeliveryContract>;
  try {
    delivery = normalizeTaskDeliveryContract({
      // 预置目录自动并入 allowedPaths（@since task_1798177939438_15）：任务期间预置目录
      // 必然写动，不并入 ⇒ 必撞越界。走包内现成的 supplementTaskAllowedPaths（归一 +
      // 去重 + 跳过已有条目，与 autoExtendAllowedPaths 同一把尺）；forbidden 冲突由
      // 既有 findScopeConsistencyConflict 拦。presetPaths 已入归一白名单 ⇒ 两道归一
      // （含下方 wiringDefaults 二次归一）天然保键，无需 whitespaceExemptPaths 那样的贴回补丁。
      allowedPaths: presetPaths !== undefined && presetPaths.length > 0
        ? supplementTaskAllowedPaths(
          { allowedPaths, forbiddenPaths, verificationCommands },
          presetPaths,
        ).contract.allowedPaths
        : allowedPaths,
      forbiddenPaths,
      verificationCommands,
      ...(args.allowEmptyDelivery !== undefined ? { allowEmptyDelivery } : {}),
      ...(nodeModulesDependency !== undefined ? { nodeModulesDependency } : {}),
      ...(presetPaths !== undefined ? { presetPaths } : {}),
      // 副产物豁免登记已入归一白名单（@since task_1798322048567_1）⇒ 两道归一（含下方
      // wiringDefaults 二次归一）天然保键，无需 whitespaceExemptPaths 那样的贴回补丁。
      ...(sideEffectExemptPaths !== undefined ? { sideEffectExemptPaths } : {}),
      ...(assetLanding !== undefined ? { assetLanding } : {}),
    });
    // 豁免登记缺省不出键（未登记 = 无豁免，既有全形状断言不因新键而红）。
    // 贴回必须落在**归一产物**上：normalizeTaskDeliveryContract 是白名单归一，
    // 写进入参的未列键会在产物里被剥掉（实测首跑交付合同 undefined 的根因）。
    if (whitespaceExemptPaths !== undefined) {
      delivery = { ...delivery, whitespaceExemptPaths };
    }
  } catch (error) {
    throw new McpToolError('invalid_arguments', error instanceof Error ? error.message : String(error), {
      hint: '路径只接受非空 repo-relative POSIX 文件/目录前缀；仅 dir/** 会展开为 dir，其它 * 或 ? 形态拒收；禁止绝对路径、..、反斜杠和 .git',
    });
  }
  // 组合根接线缺省写域（@since task_1797513034002_65）：派单时装配进生效 allowed_paths。
  // why 在**合同装配**这一步做（不是门禁面开后门）：缺的是「合同面少列了接线常客」，
  //   补在合同面 ⇒ G2 判的还是同一份清单、同一把尺；门禁的 forbidden 优先与越界判死逐字不动。
  // 幂等 + forbidden 压制优先由 deriveDefaultWiringScopePaths 保证（显式已盖住的不重复补、
  //   forbidden 盖住或落在其内的不补 —— 补进去会让合同自相矛盾，自洽预检会直接拒收）。
  const wiringDefaults = deriveDefaultWiringScopePaths(delivery.allowedPaths, delivery.forbiddenPaths);
  if (wiringDefaults.length > 0) {
    delivery = normalizeTaskDeliveryContract({
      ...delivery,
      allowedPaths: [...delivery.allowedPaths, ...wiringDefaults],
    });
    // 二次归一会再把豁免登记键洗掉 ⇒ 同样贴回产物（与初次归一同一纪律）。
    if (whitespaceExemptPaths !== undefined) {
      delivery = { ...delivery, whitespaceExemptPaths };
    }
  }
  // 自洽预检（mission_1797119057482_6）：放在归一**之后**判 —— 归一后的路径
  // 才是真正落库、门禁真正比对的形态（尾斜杠、空白都在归一里去掉）。
  // why 派生 __tests__ 白名单也管得到：脚本层派单时会把派生条目并进 allowedPaths
  // 一起送过来，MCP 层看到的就是合并后的完整清单。
  const conflict = findScopeConsistencyConflict(delivery.allowedPaths, delivery.forbiddenPaths);
  if (conflict) {
    throw new McpToolError('invalid_arguments', scopeConsistencyConflictMessage(conflict), {
      retryable: false,
      hint: '调整 allowedPaths 或 forbiddenPaths：没有任何 allowed 条目可以等于 forbidden 条目或落在其路径段前缀之下（src/a/b 压住 src/a/b/c，但不压住 src/a/bc）',
      details: {
        reason: 'scope_consistency_conflict',
        allowedPath: conflict.allowedPath,
        forbiddenPath: conflict.forbiddenPath,
      },
    });
  }
  return delivery;
}

interface VerificationIgnoreRule {
  readonly source: string;
  readonly kind: 'ignorePatterns' | 'ignores' | '.eslintignore';
  readonly pattern: string;
}

interface StaticVerificationViolation {
  readonly referencedPath: string;
  readonly rule: VerificationIgnoreRule;
}

interface VerificationCommandRule {
  readonly commandType: 'eslint';
  readonly extractArguments: (command: string) => readonly string[] | null;
  readonly judge: (
    args: readonly string[],
    baselineRoot: string,
  ) => Promise<readonly StaticVerificationViolation[]>;
}

interface BaselineVerificationResult {
  readonly commandIndex: number;
  readonly command: string;
  readonly exitCode: number;
  readonly timedOut: boolean;
}

interface BaselineProcessError extends Error {
  readonly code?: number | string | null;
  readonly killed?: boolean;
  readonly signal?: string | null;
}

const MIN_BASELINE_COMMAND_TIMEOUT_MS = 1_000;
const MAX_BASELINE_COMMAND_TIMEOUT_MS = 600_000;
// 全树 npx tsc -p tsconfig.build-backend.json --noEmit 实测约 60–90 秒，缺省 300 秒留出环境波动余量。
const DEFAULT_BASELINE_COMMAND_TIMEOUT_MS = 300_000;
const BASELINE_COMMAND_MAX_BUFFER = 16 * 1024 * 1024;
/**
 * baselinePreflight 三档取值（mission_1797349682683_64 · baseline-preflight-default-fast）：
 * fast 只预跑快速档命令、all 全部预跑（旧 true 语义）、off 完全不跑（旧 false 语义）；
 * 缺省 fast —— typecheck / eslint 这类秒级命令不该等人工显式开启才受基线保护。
 */
const BASELINE_PREFLIGHT_MODES = ['fast', 'all', 'off'] as const;
type BaselinePreflightMode = (typeof BASELINE_PREFLIGHT_MODES)[number];
const DEFAULT_BASELINE_PREFLIGHT_MODE: BaselinePreflightMode = 'fast';
/**
 * 快速档前缀表：trim 后按「首段精确匹配」判定（确定性，不搞启发式）。表里的每一项都是
 * 命令的**整词前缀**——`npm run typecheck` 必须整词命中，`npm run typecheck:clean` 这类
 * 只共享了前缀字符的命令不算快速档（脚本名词表是开放的，:clean 是不是秒级没法静态担保）。
 * 待跑段（typecheck 类是剩余参数，eslint 类是文件清单）以空白与命令首段隔开；
 * `tsc` / `eslint` 裸命令（不带参数）也按快速档算。
 */
const FAST_BASELINE_COMMAND_PREFIXES: readonly { readonly kind: 'typecheck' | 'eslint'; readonly prefix: string }[] = [
  { kind: 'typecheck', prefix: 'npm run typecheck' },
  { kind: 'typecheck', prefix: 'tsc' },
  { kind: 'typecheck', prefix: 'npx tsc' },
  { kind: 'eslint', prefix: 'npx eslint' },
  { kind: 'eslint', prefix: 'eslint' },
];

/**
 * 快速档判定：trim 后逐项与 FAST_BASELINE_COMMAND_PREFIXES 精确匹配。
 * 命中判据 = 命令整段等于表项，或表项后紧跟空白（整词前缀，不吞 `typecheck:clean`）；
 * 复合命令（`x && y`）整段参与匹配，首段之外的部分不单独判 —— 判不了就不算快速档。
 */
export function isFastBaselineCommand(command: string): boolean {
  const trimmed = command.trim();
  return FAST_BASELINE_COMMAND_PREFIXES.some(({ prefix }) =>
    trimmed === prefix || trimmed.startsWith(`${prefix} `) || trimmed.startsWith(`${prefix}\t`)
  );
}

/**
 * shell 词法单元的形态（@since task_1797569090089_52 · 验收命令预检 tokenize 修正）。
 *
 * - `word`：普通词（命令名、参数、路径…）；
 * - `operator`：shell 操作符 —— `;` `&&` `||` `|` `&` `!` 与重定向 `>` `>>` `<` `<<` `2>` …；
 * - `redirect_target`：重定向的**目标**（`2>/dev/null` 里的 `/dev/null`）。
 *
 * why 分三形态（两处实测误判，同一根因）：
 *   ① 首词 `!`（shell 逻辑非）被当可执行文件名去 PATH 查找 ⇒ 必然「缺失」⇒ 派单被拒
 *      （2026-12-18 R2/R3 派单实测：可执行文件「!」不可用 —— 本次不派单）；
 *   ② 重定向目标 `2>/dev/null` 被当**仓内相对路径** ⇒ 合同一致性预检要求把它补进
 *      allowedPaths ⇒ 又一次冤杀（同日实测；绕法是改写 python 断言，白烧派单轮次）。
 *   根因是同一个：**词法单元没区分「命令词」与「操作符 / 重定向目标」**。
 *   口径（SPEC §1.1）：操作符与重定向目标**不进**「可执行文件 / 仓内路径」校验。
 */
type ShellTokenKind = 'word' | 'operator' | 'redirect_target';

interface ShellToken {
  readonly text: string;
  readonly kind: ShellTokenKind;
}

/** 重定向操作符（`>` `>>` `<` `<<`，可带 fd 前缀 `2>` `&>` …）。 */
const SHELL_REDIRECT_OPERATOR_PATTERN = /^(?:\d+|&)?(?:>>?|<<?)$/;

/**
 * 这个操作符是不是「重定向」。
 *
 * why 单列：重定向**不切段**（`npm test > out.txt` 仍是一条命令、一个可执行文件），
 *   但它的**目标**既不是命令词、也不是仓内路径 —— 两头都要排除。
 */
function isShellRedirectOperator(text: string): boolean {
  return SHELL_REDIRECT_OPERATOR_PATTERN.test(text);
}

/**
 * 这个操作符是不是「不影响命令词」的（`!` 逻辑非前缀 / 重定向）。
 *
 * why 只有这两类可忽略：`|` `&&` `;` `&` 仍把命令切碎 ⇒ 该段判「未支持 shell 形态」
 *   跳过（既有语义一字不动）；`!` 与重定向只是**修饰**，命令词照旧是后面的第一个词。
 */
function isIgnorableShellOperator(text: string): boolean {
  return text === '!' || isShellRedirectOperator(text);
}

/** 操作符的**词面**（旧口径：词面等于操作符的普通词也算操作符）。 */
const SHELL_OPERATOR_TEXTS = new Set([';', '&', '&&', '|', '||']);

/**
 * 这个 token 是不是「未支持形态」里的操作符。
 *
 * why 带上「词面等于操作符的普通词」：转义出来的字面 `&&`（`node -e "…" \&\&`）在旧
 *   词法里与操作符同形 ⇒ 旧口径把它判「未支持形态」跳过（保守放行）。新词法分得清
 *   「真操作符」与「字面词」，但**这条既有口径要原样留着**（守卫：
 *   task-verification-environment-preflight 的「转义后的 && 不切段」用例）。
 */
function isUnsupportedShellOperator(token: ShellToken): boolean {
  if (token.kind === 'operator') return !isIgnorableShellOperator(token.text);
  return token.kind === 'word' && SHELL_OPERATOR_TEXTS.has(token.text);
}

/**
 * 剥掉段首的「非命令词」：前导操作符（`!`、重定向）与它们的目标。
 *
 * why：`! npm test` 的首词是 `!`（shell 保留字），不是可执行文件名 ——
 *   事故 task_1797569090089_52：把它当文件名去 PATH 查找 ⇒ 必然「缺失」⇒ 派单被拒。
 */
function effectiveShellTokens(tokens: readonly ShellToken[]): ShellToken[] {
  let index = 0;
  while (index < tokens.length) {
    const token = tokens[index];
    if (token.kind === 'word') break;
    if (token.kind === 'operator' && !isIgnorableShellOperator(token.text)) break;
    index += 1;
  }
  return tokens.slice(index);
}

const ESLINT_VALUE_OPTIONS = new Set([
  '-c', '--config', '-f', '--format', '-o', '--output-file', '--parser', '--parser-options',
  '--plugin', '--rule', '--rulesdir', '--ext', '--ignore-path', '--ignore-pattern',
  '--resolve-plugins-relative-to', '--stdin-filename', '--max-warnings', '--cache-location',
  '--cache-strategy', '--flag',
]);

function tokenizeShellCommand(command: string): ShellToken[] {
  const tokens: ShellToken[] = [];
  let current = '';
  let quote: 'single' | 'double' | null = null;
  let hasValue = false;
  /** 重定向操作符之后：下一个词是**重定向目标**（不是命令词、不是仓内路径）。 */
  let pendingRedirectTarget = false;
  const pushWord = (kind: ShellTokenKind) => {
    if (!hasValue) return;
    tokens.push({ text: current, kind });
    current = '';
    hasValue = false;
  };
  /**
   * 冲掉当前词（带形态判定）。
   *
   * why 形态判定在这里做（而不是在调用点）：重定向目标**紧跟**操作符、中间可以隔空格 ——
   *   `> out.txt` 的目标词是在操作符**之后**的空白处才成词；若在空白处就把 pending
   *   清掉，目标词会被当成普通词（⇒ 又被当仓内路径引用 —— 那正是本次要修的误判）。
   */
  const flushWord = () => {
    if (!hasValue) return;
    pushWord(pendingRedirectTarget ? 'redirect_target' : 'word');
    pendingRedirectTarget = false;
  };
  for (let index = 0; index < command.length; index += 1) {
    const char = command[index];
    const next = command[index + 1];
    if (char === '\\' && next === '\n') {
      index += 1;
      continue;
    }
    if (quote === 'single') {
      if (char === "'") quote = null;
      else current += char;
      hasValue = true;
      continue;
    }
    if (char === '\\' && next !== undefined) {
      current += next;
      hasValue = true;
      index += 1;
      continue;
    }
    if (quote === 'double') {
      if (char === '"') quote = null;
      else current += char;
      hasValue = true;
      continue;
    }
    if (char === "'") {
      quote = 'single';
      hasValue = true;
    } else if (char === '"') {
      quote = 'double';
      hasValue = true;
    } else if (/\s/.test(char)) {
      flushWord();
      if (char === '\n') tokens.push({ text: ';', kind: 'operator' });
    } else if (char === '>' || char === '<') {
      // 重定向操作符（`>` `>>` `<` `<<`，可带 fd 前缀 `2>` `1>`）。
      let fd = '';
      if (hasValue) {
        if (/^\d+$/.test(current)) {
          fd = current;
          current = '';
          hasValue = false;
        } else {
          pushWord('word');
        }
      }
      let operator = `${fd}${char}`;
      if (next === char) {
        operator += char;
        index += 1;
      }
      tokens.push({ text: operator, kind: 'operator' });
      pendingRedirectTarget = true;
    } else if (char === '&' && pendingRedirectTarget) {
      // `2>&1` —— 目标是 fd 复制（&1），不是路径。
      current += char;
      hasValue = true;
      while (index + 1 < command.length && /\d/.test(command[index + 1])) {
        current += command[index + 1];
        index += 1;
      }
    } else if (char === ';' || char === '&' || char === '|') {
      flushWord();
      pendingRedirectTarget = false;
      if (char === '&' && next === '>') {
        // `&>` / `&>>` —— 重定向（stdout+stderr），不是后台操作符。
        const doubled = command[index + 2] === '>';
        tokens.push({ text: doubled ? '&>>' : '&>', kind: 'operator' });
        index += doubled ? 2 : 1;
        pendingRedirectTarget = true;
      } else if ((char === '&' || char === '|') && next === char) {
        tokens.push({ text: `${char}${char}`, kind: 'operator' });
        index += 1;
      } else {
        tokens.push({ text: char, kind: 'operator' });
      }
    } else if (char === '!' && !hasValue && (next === undefined || /\s/.test(next))) {
      // 独立的 `!`（shell 逻辑非）：**前缀操作符**，不是可执行文件名。
      tokens.push({ text: '!', kind: 'operator' });
    } else {
      current += char;
      hasValue = true;
    }
  }
  pushWord(pendingRedirectTarget ? 'redirect_target' : 'word');
  return tokens;
}

interface SplitVerificationCommandSegment {
  readonly command: string;
  readonly parseable: boolean;
}

function splitVerificationCommand(command: string): SplitVerificationCommandSegment[] {
  const segments: SplitVerificationCommandSegment[] = [];
  let start = 0;
  let parseable = true;
  let quote: 'single' | 'double' | null = null;
  for (let index = 0; index < command.length; index += 1) {
    const char = command[index];
    const next = command[index + 1];
    if (quote === 'single') {
      if (char === "'") quote = null;
      continue;
    }
    if (char === '\\') {
      if (next === undefined) parseable = false;
      else index += 1;
      continue;
    }
    if (quote === 'double') {
      if (char === '"') quote = null;
      continue;
    }
    if (char === "'") {
      quote = 'single';
      continue;
    }
    if (char === '"') {
      quote = 'double';
      continue;
    }
    const isDoubleOperator = (char === '&' || char === '|') && next === char;
    if (char !== ';' && !isDoubleOperator) continue;
    const operatorLength = char === ';' ? 1 : 2;
    segments.push({ command: command.slice(start, index), parseable });
    parseable = true;
    index += operatorLength - 1;
    start = index + 1;
  }
  segments.push({ command: command.slice(start), parseable: parseable && quote === null });
  return segments;
}

const VERIFICATION_ENV_COMMAND_TIMEOUT_MS = 10_000;
const VERIFICATION_ENV_TOTAL_TIMEOUT_MS = 30_000;
const VERIFICATION_ENV_PROBE_MAX_BUFFER = 64 * 1024;
const PYTHON_MODULE_MISSING_EXIT_CODE = 3;
const PYTHON_MODULE_PROBE = [
  'import importlib.util, sys',
  'try:',
  '    spec = importlib.util.find_spec(sys.argv[1])',
  'except ImportError:',
  '    sys.exit(3)',
  'except Exception:',
  '    sys.exit(4)',
  'sys.exit(0 if spec is not None else 3)',
].join('\n');

type ExecutableLookup =
  | { readonly status: 'found'; readonly executablePath: string }
  | { readonly status: 'missing' }
  | { readonly status: 'skipped'; readonly reason: string };

type PythonModuleProbe =
  | { readonly status: 'available' }
  | { readonly status: 'missing' }
  | { readonly status: 'skipped'; readonly reason: string };

function isExecutableFile(candidate: string): boolean {
  try {
    if (!statSync(candidate).isFile()) return false;
    accessSync(candidate, constants.X_OK);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR' || code === 'EACCES') return false;
    throw error;
  }
}

function findVerificationExecutable(executable: string): ExecutableLookup {
  const hasPathSeparator = executable.includes('/') || executable.includes('\\');
  const pathValue = process.env.PATH ?? '';
  const directories = hasPathSeparator ? [''] : pathValue.split(path.delimiter);
  const extensions = process.platform === 'win32' && !path.extname(executable)
    ? (process.env.PATHEXT ?? '.EXE;.CMD;.BAT;.COM').split(';')
    : [''];
  try {
    for (const directory of directories) {
      for (const extension of extensions) {
        const candidate = hasPathSeparator
          ? path.resolve(process.cwd(), `${executable}${extension}`)
          : path.join(directory || process.cwd(), `${executable}${extension}`);
        if (isExecutableFile(candidate)) return { status: 'found', executablePath: candidate };
      }
    }
    return { status: 'missing' };
  } catch (error) {
    return { status: 'skipped', reason: error instanceof Error ? error.message : String(error) };
  }
}

function pythonModuleArgument(tokens: readonly ShellToken[]): string | null {
  const executable = path.basename(tokens[0]?.text ?? '').toLowerCase().replace(/\.exe$/, '');
  if (!/^python(?:\d+(?:\.\d+)*)?$/.test(executable)) return null;
  const moduleIndex = tokens.findIndex((token, index) => index > 0 && token.text === '-m');
  return moduleIndex > 0 && moduleIndex + 1 < tokens.length ? tokens[moduleIndex + 1].text : null;
}

function runPythonModuleProbe(
  executablePath: string,
  moduleName: string,
  timeoutMs: number,
): Promise<PythonModuleProbe> {
  return new Promise((resolve) => {
    try {
      execFile(executablePath, ['-c', PYTHON_MODULE_PROBE, moduleName], {
        timeout: timeoutMs,
        maxBuffer: VERIFICATION_ENV_PROBE_MAX_BUFFER,
        windowsHide: true,
        encoding: 'utf8',
      }, (error: BaselineProcessError | null) => {
        if (!error) {
          resolve({ status: 'available' });
        } else if (error.killed || error.signal) {
          resolve({ status: 'skipped', reason: 'module_probe_timeout' });
        } else if (error.code === PYTHON_MODULE_MISSING_EXIT_CODE) {
          resolve({ status: 'missing' });
        } else {
          resolve({ status: 'skipped', reason: `module_probe_exit_${String(error.code ?? 'unknown')}` });
        }
      });
    } catch (error) {
      resolve({ status: 'skipped', reason: error instanceof Error ? error.message : String(error) });
    }
  });
}

interface VerificationEnvironmentLocation {
  readonly commandIndex: number;
  readonly segmentIndex: number;
  readonly compound: boolean;
}

function traceVerificationEnvironmentSkip(location: VerificationEnvironmentLocation, reason: string): void {
  const segment = location.compound ? `第 ${location.segmentIndex} 段` : '';
  console.warn(`[stratix_task_assign] 第 ${location.commandIndex} 条验收命令${segment}环境预检 skipped：${reason}`);
}

function verificationEnvironmentRejection(
  location: VerificationEnvironmentLocation,
  missing: string,
  kind: 'executable' | 'module',
): never {
  const subject = kind === 'executable' ? '可执行文件' : '-m 模块';
  const segment = location.compound ? `第 ${location.segmentIndex} 段` : '';
  throw new McpToolError(
    'invalid_arguments',
    `第 ${location.commandIndex} 条验收命令${segment}环境不可行：${subject}「${missing}」不可用 —— 本次不派单`,
    {
      retryable: false,
      hint: kind === 'executable'
        ? '确认验收命令首词对应的可执行文件已安装且位于 service 进程 PATH 中，再重新派单'
        : '确认该解释器能够导入此 -m 模块（例如在 service 环境安装 pytest），再重新派单',
      details: {
        reason: 'verification_environment_unavailable',
        commandIndex: location.commandIndex,
        segmentIndex: location.segmentIndex,
        missing,
      },
    },
  );
}

interface PendingPythonModuleProbe extends VerificationEnvironmentLocation {
  readonly executablePath: string;
  readonly moduleName: string;
}

async function runPendingPythonModuleProbe(
  request: PendingPythonModuleProbe,
  startedAt: number,
): Promise<void> {
  const remaining = VERIFICATION_ENV_TOTAL_TIMEOUT_MS - (Date.now() - startedAt);
  if (remaining <= 0) {
    traceVerificationEnvironmentSkip(request, 'total_budget_exhausted');
    return;
  }
  const probeStartedAt = Date.now();
  const probe = await runPythonModuleProbe(
    request.executablePath,
    request.moduleName,
    Math.min(VERIFICATION_ENV_COMMAND_TIMEOUT_MS, remaining),
  );
  const now = Date.now();
  if (now - startedAt >= VERIFICATION_ENV_TOTAL_TIMEOUT_MS) {
    traceVerificationEnvironmentSkip(request, 'total_budget_exhausted');
    return;
  }
  if (now - probeStartedAt >= VERIFICATION_ENV_COMMAND_TIMEOUT_MS) {
    traceVerificationEnvironmentSkip(request, 'command_budget_exhausted');
    return;
  }
  if (probe.status === 'skipped') {
    traceVerificationEnvironmentSkip(request, probe.reason);
    return;
  }
  if (probe.status === 'missing') {
    verificationEnvironmentRejection(request, request.moduleName, 'module');
  }
}

interface VerificationCommandSegment extends VerificationEnvironmentLocation {
  readonly command: string;
  readonly parseable: boolean;
}

function preflightVerificationEnvironment(commands: readonly string[]): Promise<void> | void {
  const startedAt = Date.now();
  const segments = commands.flatMap((command, index): VerificationCommandSegment[] => {
    const commandSegments = splitVerificationCommand(command);
    return commandSegments.map((segment, segmentIndex) => ({
      ...segment,
      commandIndex: index + 1,
      segmentIndex: segmentIndex + 1,
      compound: commandSegments.length > 1,
    }));
  });
  const prepare = (index: number): PendingPythonModuleProbe | null => {
    const segment = segments[index];
    const tokens = tokenizeShellCommand(segment.command);
    // 段首的「非命令词」先剥掉：`!`（shell 逻辑非）与重定向操作符/目标都不是命令词
    //   （事故 task_1797569090089_52：首词 `!` 被当可执行文件名 ⇒ 必然「缺失」⇒ 拒单）。
    const effective = effectiveShellTokens(tokens);
    const unsupportedShellForm = !segment.parseable
      || effective.length === 0
      || effective.some((token) => isUnsupportedShellOperator(token))
      || /^[A-Za-z_][A-Za-z0-9_]*=/.test(effective[0].text);
    if (unsupportedShellForm) {
      traceVerificationEnvironmentSkip(segment, 'unsupported_shell_form');
      return null;
    }
    if (Date.now() - startedAt >= VERIFICATION_ENV_TOTAL_TIMEOUT_MS) {
      traceVerificationEnvironmentSkip(segment, 'total_budget_exhausted');
      return null;
    }
    const executable = effective[0].text;
    const lookup = findVerificationExecutable(executable);
    if (Date.now() - startedAt >= VERIFICATION_ENV_TOTAL_TIMEOUT_MS) {
      traceVerificationEnvironmentSkip(segment, 'total_budget_exhausted');
      return null;
    }
    if (lookup.status === 'skipped') {
      traceVerificationEnvironmentSkip(segment, lookup.reason);
      return null;
    }
    if (lookup.status === 'missing') verificationEnvironmentRejection(segment, executable, 'executable');

    const moduleName = pythonModuleArgument(effective);
    return moduleName ? { ...segment, executablePath: lookup.executablePath, moduleName } : null;
  };
  const continueAsync = async (startIndex: number): Promise<void> => {
    for (let index = startIndex; index < segments.length; index += 1) {
      const pending = prepare(index);
      if (pending) await runPendingPythonModuleProbe(pending, startedAt);
    }
  };
  for (let index = 0; index < segments.length; index += 1) {
    const pending = prepare(index);
    if (pending) {
      return (async () => {
        await runPendingPythonModuleProbe(pending, startedAt);
        await continueAsync(index + 1);
      })();
    }
  }
}

function extractEslintArguments(command: string): readonly string[] | null {
  const tokens = tokenizeShellCommand(command);
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    const npxEslint = token.text === 'npx' && tokens[index + 1]?.text === 'eslint';
    const eslintExecutable = path.posix.basename(token.text.replace(/\\/g, '/')) === 'eslint';
    if (!npxEslint && !eslintExecutable) continue;
    const start = npxEslint ? index + 2 : index + 1;
    const args: string[] = [];
    for (let cursor = start; cursor < tokens.length; cursor += 1) {
      const arg = tokens[cursor];
      // 重定向目标不是 eslint 的参数（`npx eslint src/a 2>/dev/null` 里的 /dev/null）；
      //   其余操作符照旧截断参数段（既有语义一字不动）。
      if (arg.kind === 'redirect_target') continue;
      if (arg.kind !== 'word') break;
      args.push(arg.text);
    }
    return args;
  }
  return null;
}

function globPatternSource(pattern: string): string {
  let source = '';
  for (let index = 0; index < pattern.length; index += 1) {
    const char = pattern[index];
    if (char === '*') {
      let end = index;
      while (pattern[end + 1] === '*') end += 1;
      if (end > index) {
        if (pattern[end + 1] === '/') {
          source += '(?:.*/)?';
          end += 1;
        } else {
          source += '.*';
        }
        index = end;
      } else {
        source += '[^/]*';
      }
    } else if (char === '?') {
      source += '[^/]';
    } else {
      source += /[\\^$.|+()[\]{}]/.test(char) ? `\\${char}` : char;
    }
  }
  return source;
}

function ignorePatternMatches(patternValue: string, candidate: string): boolean {
  let pattern = patternValue.trim();
  if (!pattern) return false;
  if (pattern.startsWith('\\#') || pattern.startsWith('\\!')) pattern = pattern.slice(1);
  if (pattern.startsWith('!')) pattern = pattern.slice(1);
  const rooted = pattern.startsWith('/');
  pattern = pattern.replace(/^\.\//, '').replace(/^\/+/, '').replace(/\/+$/, '');
  if (!pattern) return false;
  const hasSlash = rooted || pattern.includes('/');
  const body = globPatternSource(pattern);
  const expression = new RegExp(`${hasSlash ? '^' : '(?:^|/)'}${body}(?:/|$)`);
  return expression.test(candidate) || expression.test(`${candidate}/__stratix_preflight_child__`);
}

function ignoredByRule(pathValue: string, rules: readonly VerificationIgnoreRule[]): VerificationIgnoreRule | null {
  let ignoredBy: VerificationIgnoreRule | null = null;
  for (const rule of rules) {
    const negated = rule.pattern.startsWith('!') && !rule.pattern.startsWith('\\!');
    if (ignorePatternMatches(rule.pattern, pathValue)) ignoredBy = negated ? null : rule;
  }
  return ignoredBy;
}

function ignoreRuleLines(text: string, source: string, kind: VerificationIgnoreRule['kind']): VerificationIgnoreRule[] {
  return text.split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('#'))
    .map((pattern) => ({ source, kind, pattern }));
}

async function readEslintIgnoreRules(baselineRoot: string): Promise<readonly VerificationIgnoreRule[]> {
  const configNames = [
    'eslint.config.cjs', 'eslint.config.js', '.eslintrc.cjs', '.eslintrc.js', '.eslintrc.json',
  ];
  const configName = configNames.find((name) => existsSync(path.join(baselineRoot, name)));
  const flatConfig = configName?.startsWith('eslint.config.') ?? false;
  const rules: VerificationIgnoreRule[] = [];
  try {
    if (configName) {
      const configPath = path.join(baselineRoot, configName);
      const loaded = configName.endsWith('.json')
        ? JSON.parse(await fs.readFile(configPath, 'utf8')) as unknown
        : (() => {
            delete require.cache[require.resolve(configPath)];
            return require(configPath) as unknown;
          })();
      const configs = Array.isArray(loaded) ? loaded : [loaded];
      const kind = flatConfig ? 'ignores' as const : 'ignorePatterns' as const;
      for (const config of configs) {
        if (!config || typeof config !== 'object') continue;
        const record = config as Record<string, unknown>;
        const patterns = flatConfig
          ? record.ignores
          : Array.isArray(record.ignorePatterns) ? record.ignorePatterns : record.ignores;
        if (!Array.isArray(patterns)) continue;
        for (const pattern of patterns) {
          if (typeof pattern === 'string') rules.push({ source: configName, kind, pattern });
        }
      }
    }
    if (!flatConfig && existsSync(path.join(baselineRoot, '.eslintignore'))) {
      const text = await fs.readFile(path.join(baselineRoot, '.eslintignore'), 'utf8');
      rules.push(...ignoreRuleLines(text, '.eslintignore', '.eslintignore'));
    }
  } catch {
    return [];
  }
  return rules;
}

async function judgeEslintIgnoredPaths(
  args: readonly string[],
  baselineRoot: string,
): Promise<readonly StaticVerificationViolation[]> {
  if (args.includes('--no-ignore')) return [];
  const targets: string[] = [];
  let positionalOnly = false;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (!positionalOnly && arg === '--') {
      positionalOnly = true;
      continue;
    }
    if (!positionalOnly && arg.startsWith('-')) {
      const option = arg.split('=', 1)[0];
      if (!arg.includes('=') && ESLINT_VALUE_OPTIONS.has(option)) index += 1;
      continue;
    }
    targets.push(arg);
  }
  if (targets.length === 0) return [];
  const rules = await readEslintIgnoreRules(baselineRoot);
  for (const target of targets) {
    const absolute = path.resolve(baselineRoot, target);
    const relative = path.relative(baselineRoot, absolute);
    if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) continue;
    const normalized = relative.split(path.sep).join('/').replace(/^\.\//, '').replace(/\/+$/, '');
    const sample = normalized
      .replace(/\*\*/g, '__stratix_preflight_dir__')
      .replace(/\*/g, '__stratix_preflight_file__')
      .replace(/\?/g, 'x');
    const rule = ignoredByRule(sample, rules);
    if (rule) return [{ referencedPath: target, rule }];
  }
  return [];
}

const STATIC_VERIFICATION_COMMAND_RULES: readonly VerificationCommandRule[] = [{
  commandType: 'eslint',
  extractArguments: extractEslintArguments,
  judge: judgeEslintIgnoredPaths,
}];

function runBaselineGit(cwd: string, args: readonly string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile('git', [...args], {
      cwd,
      timeout: 10_000,
      maxBuffer: BASELINE_COMMAND_MAX_BUFFER,
      windowsHide: true,
      encoding: 'utf8',
    }, (error, stdout) => error ? reject(error) : resolve(stdout));
  });
}

function runBaselineVerificationCommand(
  command: string,
  cwd: string,
  temporaryDirectory: string,
  timeoutMs: number,
): Promise<Omit<BaselineVerificationResult, 'commandIndex'>> {
  return new Promise((resolve) => {
    exec(command, {
      cwd,
      env: { ...process.env, TMPDIR: temporaryDirectory },
      timeout: timeoutMs,
      maxBuffer: BASELINE_COMMAND_MAX_BUFFER,
      windowsHide: true,
      encoding: 'utf8',
    }, (error: BaselineProcessError | null) => {
      const timedOut = error?.killed === true || error?.signal === 'SIGTERM';
      const exitCode = error
        ? typeof error.code === 'number' ? error.code : error.killed || error.signal ? -1 : 127
        : 0;
      resolve({ command, exitCode, timedOut });
    });
  });
}

/** 磁盘满（字节或 inode 耗尽）的报错命中词表：跨 git / coreutils / Node 的最小公共集，大小写不敏感。 */
const BASELINE_ENOSPC_PATTERNS: readonly RegExp[] = [/\bENOSPC\b/i, /no space left on device/i];

/**
 * 基线预检实跑（@since mission_1798580513017_12 · task_1798585993122_3 补 tmpfs inode 余量探测）。
 * 顺序：① 建临时目录**之前**探落点 inode 余量，不足 ⇒ 结构化拒收（reason=tmpfs_inode_short，
 * 带读数与清理指引），零副作用；② 建临时 worktree 实跑验收命令；③ 无论成败都注销并删掉自己这棵
 * 临时 worktree —— 注销失败不遮蔽主错误（目录照删，inode 照收）。
 * 导出仅为测试直测探测与清理路径；派单入口仍只经 preflightVerificationCommands。
 */
export async function runBaselinePreflight(
  commands: readonly string[],
  baseRef: string,
  timeoutMs: number,
  baselineRootOverride?: string | null,
): Promise<void> {
  const baselineRoot =
    typeof baselineRootOverride === 'string' && baselineRootOverride.trim().length > 0
      ? baselineRootOverride.trim()
      : process.cwd();
  const headroom = await judgeTmpfsInodeHeadroom({ root: os.tmpdir() });
  if (headroom.verdict === 'short') {
    throw new McpToolError(
      'invalid_arguments',
      `baselinePreflight 无法完成基线实跑：${describeTmpfsInodeShort(headroom.reading, BASELINE_PREFLIGHT_MIN_FREE_INODES)} —— 本次不派单`,
      {
        retryable: false,
        hint: tmpfsInodeCleanupHint(headroom.reading),
        details: {
          reason: TMPFS_INODE_SHORT_CODE,
          root: headroom.reading.root,
          freeInodes: headroom.reading.freeInodes,
          totalInodes: headroom.reading.totalInodes,
          minFreeInodes: BASELINE_PREFLIGHT_MIN_FREE_INODES,
        },
      },
    );
  }
  const temporaryDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'stratix-baseline-preflight-'));
  const worktreeDirectory = path.join(temporaryDirectory, 'worktree');
  const commandTmp = path.join(temporaryDirectory, 'tmp');
  let worktreeAdded = false;
  try {
    await runBaselineGit(baselineRoot, ['worktree', 'add', '--detach', '--', worktreeDirectory, baseRef]);
    worktreeAdded = true;
    await prepareWorktreeIgnoredFiles(baselineRoot, worktreeDirectory);
    await fs.mkdir(commandTmp, { recursive: true });
    const results: BaselineVerificationResult[] = [];
    for (let index = 0; index < commands.length; index += 1) {
      const result = await runBaselineVerificationCommand(commands[index], worktreeDirectory, commandTmp, timeoutMs);
      results.push({ commandIndex: index + 1, ...result });
    }
    const failures = results.filter((result) => result.exitCode !== 0 || result.timedOut);
    if (failures.length > 0) {
      const summary = results.map((result) =>
        `第 ${result.commandIndex} 条=${result.timedOut ? '命令超时' : `退出码 ${result.exitCode}`}`
      ).join('，');
      throw new McpToolError(
        'invalid_arguments',
        `baselinePreflight 基线实跑未通过（${summary}）—— 本次不派单`,
        {
          retryable: false,
          hint: `先在基线工作区修复验收命令或其依赖，再重新派单；每条命令独立限时 ${timeoutMs} 毫秒并串行执行，超时可调大 baseline_command_timeout_ms`,
          details: { reason: 'baseline_verification_failed', results },
        },
      );
    }
  } catch (error) {
    if (error instanceof McpToolError) throw error;
    const message = error instanceof Error ? error.message : String(error);
    // 探测之后、检出半途才耗尽（并发预检 / 字节满）：把 ENOSPC 归类成人话 + 清理指引，
    //   不再伪装成「基线不是可用 git 仓库」。
    const enospc = BASELINE_ENOSPC_PATTERNS.some((pattern) => pattern.test(message));
    const reading = enospc ? await judgeTmpfsInodeHeadroom({ root: os.tmpdir() }) : null;
    throw new McpToolError(
      'invalid_arguments',
      `baselinePreflight 无法完成基线实跑：${message} —— 本次不派单`,
      {
        retryable: false,
        hint: enospc
          ? `落点 ${os.tmpdir()} 写满（ENOSPC：字节或 inode 耗尽）。` +
            (reading?.verdict === 'short'
              ? `${describeTmpfsInodeShort(reading.reading, BASELINE_PREFLIGHT_MIN_FREE_INODES)}。${tmpfsInodeCleanupHint(reading.reading)}`
              : `先 \`df -h ${os.tmpdir()}\` 与 \`df -i ${os.tmpdir()}\` 复核是字节满还是 inode 满，再清理确认归属的残留后重试`)
          : '确认基线是可用 git 仓库、base_ref 可解析且验收命令可执行后重试',
        details: enospc
          ? {
            reason: 'baseline_preflight_enospc',
            root: os.tmpdir(),
            freeInodes: reading && reading.verdict !== 'unknown' ? reading.reading.freeInodes : null,
            minFreeInodes: BASELINE_PREFLIGHT_MIN_FREE_INODES,
          }
          : { reason: 'baseline_preflight_unavailable' },
      },
    );
  } finally {
    try {
      // worktreeAdded=false 时 git 仍可能已登记半棵（checkout 半途死）⇒ 目录在就尝试注销自己这一棵；
      //   注销失败（未登记 / 超时）不抛：不能遮蔽主错误，目录紧接着由 fs.rm 清掉。
      if (worktreeAdded || existsSync(worktreeDirectory)) {
        try {
          await runBaselineGit(baselineRoot, ['worktree', 'remove', '--force', worktreeDirectory]);
        } catch {
          // 见上：注销失败不遮蔽主错误。
        }
      }
    } finally {
      await fs.rm(temporaryDirectory, { recursive: true, force: true });
    }
  }
}

/**
 * baselinePreflight 的执行口径（mission_1797349682683_64 · baseline-preflight-default-fast）：
 * fast 档只把「快速档前缀表」判中的命令送进基线 worktree 实跑，其余命令跳过（不实跑、
 * 不算失败、不进回执 details.results）；all / off 与旧 boolean 语义逐字一致。
 * 被跳过的命令在派单完成后照旧由 G2 交付门禁在任务 worktree 内真实执行 —— 预检跳过
 * ≠ 验收放水。限时由 baseline_command_timeout_ms 控制；拒派回执保持 invalid_arguments +
 * details.reason=baseline_verification_failed，每条 results 以 timedOut 区分超时与真失败。
 */
async function preflightVerificationCommands(
  commands: readonly string[],
  baselinePreflight: BaselinePreflightMode,
  baseRef: string,
  timeoutMs: number,
  baselineRootOverride?: string | null,
): Promise<void> {
  const baselineRoot =
    typeof baselineRootOverride === 'string' && baselineRootOverride.trim().length > 0
      ? baselineRootOverride.trim()
      : process.cwd();
  for (let commandIndex = 0; commandIndex < commands.length; commandIndex += 1) {
    const command = commands[commandIndex];
    for (const rule of STATIC_VERIFICATION_COMMAND_RULES) {
      const args = rule.extractArguments(command);
      if (!args) continue;
      const violations = await rule.judge(args, baselineRoot);
      const violation = violations[0];
      if (!violation) continue;
      throw new McpToolError(
        'invalid_arguments',
        `第 ${commandIndex + 1} 条验收命令引用了路径「${violation.referencedPath}」，被 ` +
          `${violation.rule.source} 的 ${violation.rule.kind} 规则「${violation.rule.pattern}」ignore —— ` +
          '该命令在基线上必红，本次不派单',
        {
          retryable: false,
          hint: '从 ESLint 验收命令中移除被 ignore 的路径，或改用仓库实际支持的验收命令后重试',
          details: {
            reason: 'verification_command_statically_ignored',
            commandType: rule.commandType,
            commandIndex: commandIndex + 1,
            command,
            referencedPath: violation.referencedPath,
            ignoreRule: violation.rule,
          },
        },
      );
    }
  }
  // 普通命令不做额外 await：保留幂等回查前既有的单一让点与在途挂载竞态边界。
  const environmentProbe = preflightVerificationEnvironment(commands);
  if (environmentProbe) await environmentProbe;
  if (baselinePreflight === 'off') return;
  const preflightCommands =
    baselinePreflight === 'all' ? commands : commands.filter(isFastBaselineCommand);
  if (preflightCommands.length > 0) {
    await runBaselinePreflight(preflightCommands, baseRef, timeoutMs, baselineRoot);
  }
}

/**
 * 一条「写范围 × .gitignore」冲突（@since task_1797569090089_52）。
 *
 * 事故 task_1797561107765_5：交付落点落在**整目录忽略**内（.gitignore 的兜底条目），
 *   worker 写完无法提交 ⇒ 任务 idle 判死、连坐编组取消。.gitignore 已于 a46b48d3
 *   收窄成「只忽略运行产物 + *.md 白名单」形态，但**预检本身**不查这一类冲突 ——
 *   同样的坑还能再踩一次（派单方看不见风险）。
 */
export interface GitignoreConflictFinding {
  /** 命中的 allowedPaths 条目（归一后）。 */
  readonly path: string;
  /** 冲突形态：条目本身被忽略 / 条目目录内的文件被忽略（目录级忽略压制内部文件那一类）。 */
  readonly kind: 'entry_ignored' | 'inside_ignored';
  /** 命中的规则出处（`.gitignore:121`）—— 仓库真实规则，不复制语义。 */
  readonly rule_source: string;
  /** 命中的规则原文（`reports/release-acceptance/*`）。 */
  readonly rule_pattern: string;
  /** 探针路径（inside_ignored 时 = 条目下的探针文件名；entry_ignored 时为 null）。 */
  readonly probe: string | null;
}

const GITIGNORE_CHECK_TIMEOUT_MS = 10_000;
/** 探针文件名 —— 只用来问 git「这个位置下的**新**文件会不会被忽略」。 */
const GITIGNORE_PROBE_NAME = '__stratix_ignore_probe__';

/** 跑一次 git（spawnSync；超时/异常 ⇒ 判不了 ⇒ 静默放行）。 */
function runGitForIgnoreCheck(
  args: readonly string[],
  cwd: string,
): { code: number; stdout: string } | null {
  try {
    const result = spawnSync('git', [...args], {
      cwd,
      timeout: GITIGNORE_CHECK_TIMEOUT_MS,
      maxBuffer: 4 * 1024 * 1024,
      windowsHide: true,
      encoding: 'utf8',
    });
    if (result.error) return null;
    return { code: result.status ?? 1, stdout: result.stdout ?? '' };
  } catch {
    return null;
  }
}

/** 一条 git ignore 规则命中（来源 + 原文 + 是不是取反规则）。 */
interface IgnoreRuleMatch {
  readonly source: string;
  readonly pattern: string;
  readonly negated: boolean;
}

/**
 * 解析 `git check-ignore -v` 的输出：`来源:行号:规则\t路径`。
 *
 * why 要看**规则原文**：本预检只报告「仓库真实规则命中了哪一条」（不复制 gitignore
 *   语义）；取反规则（`!…`）= 明确**不**忽略 ⇒ 不算冲突（a46b48d3 的 *.md 白名单
 *   就是这种形态 —— 它救回了那些手写文档，不该被报成风险）。
 */
function parseIgnoreRuleMatches(stdout: string): Map<string, IgnoreRuleMatch> {
  const matches = new Map<string, IgnoreRuleMatch>();
  for (const line of stdout.split('\n')) {
    const trimmed = line.trim();
    if (trimmed.length === 0) continue;
    const tabIndex = trimmed.indexOf('\t');
    if (tabIndex < 0) continue;
    const location = trimmed.slice(0, tabIndex);
    const matchedPath = trimmed.slice(tabIndex + 1).trim();
    const ruleMatch = /^(.+?):(\d+):(.*)$/.exec(location);
    if (!ruleMatch) continue;
    const pattern = ruleMatch[3];
    matches.set(matchedPath.replace(/^\.\//, '').replace(/\/+$/, ''), {
      source: `${ruleMatch[1]}:${ruleMatch[2]}`,
      pattern,
      negated: pattern.startsWith('!'),
    });
  }
  return matches;
}

/**
 * 写范围与 .gitignore 的冲突判定（**非阻断**：只报告，不拒单）。
 *
 * 口径（SPEC §1.2）：
 *   - 判据只读**仓库真实规则**（`git check-ignore -v`）—— 不自己实现 gitignore 语义；
 *   - 两条探针：条目本身（`entry_ignored`）+ 条目目录下的一个新文件
 *     （`inside_ignored` —— 目录级忽略压制内部文件那一类）；
 *   - 取反规则命中 ⇒ 不算冲突；
 *   - 判不了（不在 git 仓 / git 不可用 / 超时）⇒ 空清单 ⇒ 静默放行。
 *
 * why 非阻断：派单方可能就是要写**白名单文件**（.gitignore 里 `!…` 取反过的那种）——
 *   拒单会把合法合同打死；只警告 ⇒ 风险看得见，单照派。
 *
 * why **同步**（不是 async）：本函数只跑 spawnSync 的 git —— 做成 async 会给受理路径
 *   **多一个 await 让点**，把「受理门前全同步」的口径破掉（mission-release-port-race
 *   的竞态窗口用例依赖那个口径：让点一变，在途占位就来不及登记 ⇒ 释放口误放行）。
 *   同步跑 git 的形态与 app 层（workspace-git-activity / delivery-lineage-node）同款。
 */
function findGitignoreConflicts(
  allowedPaths: readonly string[],
  cwd: string,
): GitignoreConflictFinding[] {
  const entries = allowedPaths
    .map((entry) => entry.trim().replace(/\/+$/, ''))
    .filter((entry) => entry.length > 0);
  if (entries.length === 0) return [];
  const topLevel = runGitForIgnoreCheck(['rev-parse', '--show-toplevel'], cwd);
  if (!topLevel || topLevel.code !== 0) return [];
  const repoRoot = topLevel.stdout.trim();
  if (repoRoot.length === 0) return [];
  const probes = entries.map((entry) => `${entry}/${GITIGNORE_PROBE_NAME}`);
  const check = runGitForIgnoreCheck(
    ['check-ignore', '-v', '--', ...entries, ...probes],
    repoRoot,
  );
  if (!check) return [];
  const matches = parseIgnoreRuleMatches(check.stdout);
  const findings: GitignoreConflictFinding[] = [];
  for (const [index, entry] of entries.entries()) {
    const entryMatch = matches.get(entry);
    if (entryMatch && !entryMatch.negated) {
      findings.push({
        path: entry,
        kind: 'entry_ignored',
        rule_source: entryMatch.source,
        rule_pattern: entryMatch.pattern,
        probe: null,
      });
      continue;
    }
    const probe = probes[index];
    const probeMatch = matches.get(probe);
    if (!probeMatch || probeMatch.negated) continue;
    findings.push({
      path: entry,
      kind: 'inside_ignored',
      rule_source: probeMatch.source,
      rule_pattern: probeMatch.pattern,
      probe,
    });
  }
  return findings;
}

/** 冲突警告文案（非阻断：警告放行，不拦派单）。 */
function formatGitignoreConflictWarning(
  findings: readonly GitignoreConflictFinding[],
): string {
  const lines = [
    '派单写范围与 .gitignore 冲突（警告放行，不拦派单）：以下 allowedPaths 条目命中仓库的 git 忽略规则 —— '
      + 'worker 在这些位置写出的文件可能无法入 git（实证 task_1797561107765_5：交付落点落在整目录忽略内，'
      + 'worker 写完无法提交 ⇒ 任务 idle 判死、连坐编组取消）。',
  ];
  for (const finding of findings) {
    const where = finding.kind === 'entry_ignored'
      ? `条目本身被忽略（规则 ${finding.rule_source} ${finding.rule_pattern}）`
      : `目录内文件被忽略（规则 ${finding.rule_source} ${finding.rule_pattern}）`;
    lines.push(`  · allowedPaths「${finding.path}」→ ${where}`);
  }
  lines.push(
    '请把交付落点改到不被忽略的位置，或确认目标文件落在忽略规则的白名单里（! 取反规则）；'
    + '确需如此请知悉风险后继续（本次仍照派）。',
  );
  return lines.join('\n');
}

/**
 * 交付物 × .gitignore 的冲突判定（**非阻断**：只警告，不拒派；@since task_1797613062251_3）。
 *
 * 口径：
 *   - 判据只读**仓库真实规则**（复用 {@link runGitForIgnoreCheck} + `git check-ignore -v`，
 *     cwd = `process.cwd()`）—— 不自己实现 gitignore 语义；
 *   - 判的是**写语义**交付物条目（`splitDeliverablePaths(...).writePaths`，调用方切好传进来）——
 *     读语义路径不是写落点，不判；
 *   - 非取反规则命中 ⇒ 一条 finding（path / rule_source / rule_pattern，复用既有 finding 形状）；
 *   - **判不了**（不在 git 仓 / git 不可用 / 超时）⇒ 空清单 ⇒ 静默放行；
 *   - **去重两道**（实证 task_1797591970648_7：dist 48 文件 = 同一条 `dist/` 规则）：
 *     ① 同 (path, rule) 只报一条；② path 等于或位于某条 `alreadyReported` 条目之下
 *     （路径段前缀口径，与写范围门禁同一把尺）⇒ 不再重复报（既有 gitignore_conflict
 *     已把风险说出去了，同一处不叠两层警告）。
 *
 * why 复用 allowedPaths 的 finding 形状：同一份 `gitignore_conflict` 键下两种来源共用一个
 *   findings 形状，消费方（父会话 / 看板）不用分叉解析。
 */
function findDeliverableIgnoreConflicts(
  writePaths: readonly string[],
  cwd: string,
  alreadyReported: readonly string[] = [],
): GitignoreConflictFinding[] {
  const entries = writePaths
    .map((entry) => entry.trim().replace(/\/+$/, ''))
    .filter((entry) => entry.length > 0);
  if (entries.length === 0) return [];
  const topLevel = runGitForIgnoreCheck(['rev-parse', '--show-toplevel'], cwd);
  if (!topLevel || topLevel.code !== 0) return [];
  const repoRoot = topLevel.stdout.trim();
  if (repoRoot.length === 0) return [];
  const check = runGitForIgnoreCheck(['check-ignore', '-v', '--', ...entries], repoRoot);
  if (!check) return [];
  const matches = parseIgnoreRuleMatches(check.stdout);
  const findings: GitignoreConflictFinding[] = [];
  const seen = new Set<string>();
  for (const entry of entries) {
    // ② 既有报告（allowedPaths 的 gitignore_conflicts）已盖住 ⇒ 不重复报。
    if (alreadyReported.some((prefix) => isPathPrefix(prefix, entry))) continue;
    const match = matches.get(entry);
    if (!match || match.negated) continue;
    // ① 同 (path, rule) 去重 —— check-ignore 不会重复回同一路径，但这道闸让
    //    「同一规则、同一路径」在不同入口（分档 / 归一）下也只报一次。
    const dedupeKey = `${entry}\n${match.source}\n${match.pattern}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    findings.push({
      path: entry,
      kind: 'entry_ignored',
      rule_source: match.source,
      rule_pattern: match.pattern,
      probe: null,
    });
  }
  return findings;
}

/**
 * 合同↔验收一致性预检的**仓视图**（git 背书）。
 *
 * why 走 git 而不自己扫盘：① `git grep` 复用索引、快且**尊重 .gitignore**；
 *   ② `git ls-files` 给出「仓内真实文件」清单（仓外文件不算落点）。
 *   判不了（不在 git 仓 / git 不可用 / 超时）⇒ **空视图** ⇒ 预检只判文本面
 *   （交付要求点名的落点），零误伤。
 *
 * why 同步（spawnSync）：受理路径的「门前全同步」口径不能破（见 findGitignoreConflicts
 *   的 why 段）—— 预检不引入 await 让点。
 */
function createContractAcceptanceRepoView(cwd: string): ContractAcceptanceRepoView {
  const topLevel = runGitForIgnoreCheck(['rev-parse', '--show-toplevel'], cwd);
  const repoRoot = topLevel && topLevel.code === 0 ? topLevel.stdout.trim() : '';
  const files = repoRoot.length === 0 ? [] : listTrackedFiles(repoRoot);
  const cache = new Map<string, readonly string[]>();
  return {
    files,
    grep(literals: readonly string[]): readonly string[] {
      if (repoRoot.length === 0 || literals.length === 0) return [];
      const key = [...literals].sort().join('\u0000');
      const cached = cache.get(key);
      if (cached) return cached;
      const args = ['grep', '-l', '-F'];
      for (const literal of literals) args.push('-e', literal);
      const result = runGitForIgnoreCheck(args, repoRoot);
      // git grep 退出码：0 = 有命中；1 = 无命中；≥2 = 判不了（⇒ 当空清单）。
      const hits = result && result.code <= 1
        ? result.stdout
          .split('\n')
          .map((line) => line.trim())
          .filter((line) => line.length > 0)
        : [];
      cache.set(key, hits);
      return hits;
    },
    read(relativePath: string): string | null {
      if (repoRoot.length === 0) return null;
      try {
        return readFileSync(path.join(repoRoot, relativePath), 'utf8');
      } catch {
        return null;
      }
    },
  };
}

/** 仓内被 git 跟踪的文件清单（repo-relative，posix）。 */
function listTrackedFiles(repoRoot: string): string[] {
  const result = runGitForIgnoreCheck(['ls-files', '-z'], repoRoot);
  if (!result || result.code !== 0) return [];
  return result.stdout.split('\u0000').filter((line) => line.length > 0);
}

/**
 * 把「补合同建议」并进合同的 allowedPaths（`autoExtendAllowedPaths=true` 时）。
 *
 * why 判不了就**不并**（返回 null）：并进去的路径若与 forbiddenPaths 冲突
 *   （含「并进去的目录盖住 forbidden 条目」这一形态），合同会自相矛盾 —— 与其产一份
 *   自相矛盾的合同，不如不并（照旧报「合同自相矛盾」让派单方裁决）。
 *
 * why 不放宽 forbidden：forbiddenPaths 里的强制触点**根本不会进建议清单**
 *   （见 contract-consistency.ts 的 findContractAcceptanceGaps）—— 红线只由派单方改。
 */
function mergeAcceptanceSuggestions(
  delivery: ReturnType<typeof normalizeTaskDeliveryContract>,
  suggestions: readonly string[],
): ReturnType<typeof normalizeTaskDeliveryContract> | null {
  const additions = suggestions.filter(
    (entry) => entry.length > 0 && !delivery.allowedPaths.includes(entry),
  );
  if (additions.length === 0) return null;
  try {
    // 豁免登记键透传（@since task_1797919170023_24）：入参 delivery 里若已贴回该键，
    // 重归一会把它洗掉 ⇒ 重归一**产物**上再贴回（白名单归一的剥键发生在产物侧）。
    const whitespaceExemptPaths = 'whitespaceExemptPaths' in delivery
      ? delivery.whitespaceExemptPaths
      : undefined;
    const merged = normalizeTaskDeliveryContract({
      ...delivery,
      allowedPaths: [...delivery.allowedPaths, ...additions],
    });
    if (findScopeConsistencyConflict(merged.allowedPaths, merged.forbiddenPaths)) return null;
    return whitespaceExemptPaths !== undefined ? { ...merged, whitespaceExemptPaths } : merged;
  } catch {
    return null;
  }
}

/** 交付物忽略冲突的警告文案（非阻断：警告放行，不拦派单；带上策略行的原文与出路）。 */
function formatDeliverableIgnoreConflictWarning(
  findings: readonly GitignoreConflictFinding[],
): string {
  const lines = [
    '交付物与 .gitignore 冲突（警告放行，不拦派单）：brief.deliverables 的以下写落点命中仓库的 git 忽略规则 —— '
      + 'worker 写出的文件可能无法入 git（实证 task_1797591970648_7：ply2d 的 dist 产物 48 个文件被根 '
      + '.gitignore 的全局 dist/ 规则整目录拦截，交付门禁照收但产物永远进不了版本库）。',
  ];
  for (const finding of findings) {
    lines.push(`  · deliverable「${finding.path}」→ 被忽略（规则 ${finding.rule_source} ${finding.rule_pattern}）`);
  }
  lines.push(
    '出路（按序取一）：把交付落点改到不被忽略的位置；vendored 产物确需入库时先加作用域例外'
    + '（在 .gitignore 对应规则之后加 `!<目录>/` 与 `!<目录>/**` 取反行）；临时文件改放 .stratix-scratch/ 或 /tmp；'
    + '确需照旧请知悉风险后继续（本次仍照派）。',
  );
  return lines.join('\n');
}

/**
 * 只读验收声明的留痕文案（@since task_1798222774585_54 · mission_1798221630061_45 案卷①）。
 *
 * 与 scripts/stratix-dispatch.py 的 --verification-readonly 分支**逐字同源**（同一行
 *   stderr 留痕）—— 脚本侧那行见 stratix-dispatch.py 的「派单合同一致性预检」段。
 *   口径同源的意义：两层放行的**留痕长得一样**，事后对账不用认两套话术。
 */
export function formatVerificationReadonlyExemption(): string {
  return '派单合同一致性预检：声明只读验收 —— 合同一致性预检跳过（审计留痕）。';
}

/**
 * 交付物写域闸豁免的留痕文案（@since task_1798222774585_54 · mission_1798221630061_45 案卷②）。
 *
 * 与 scripts/stratix-dispatch.py 的 deliverable_scope_exemption_message 同段同款
 *   （脚本侧那一行点名旗标名 --allow-contract-mismatch；MCP 侧点名入参名
 *   allowContractMismatch —— 同一个逃生门，MCP 侧只认入参名，两层各说各的调用姿势）。
 */
export function formatDeliverableScopeExemption(uncovered: readonly string[]): string {
  const entries = uncovered.map((entry) => deliverableScopeEntryLabel(entry)).join('、');
  return '派单合同一致性预检：allowContractMismatch 显式豁免 —— '
    + `brief.deliverables 交付路径未被 allowedPaths 覆盖：${entries}；`
    + '警告放行（审计留痕）。G2 交付门禁仍按同一份合同判越界。';
}

/**
 * **入参形状类**读取的包装（@since task_1798429805204_10 · mission_1798412611652_23）——
 *   把「调用方这次请求本身不成立」的拒收打上标记（标记只落在错误对象上，
 *   `details` / 错误码 / 文案 / hint / 可重试性一个字不动）。
 *
 * why 要打标记：这批拒收**与这条编组任务无关** ⇒ 不该把编组任务从 running 打回 pending
 *   （打回去既归因错误，又堵死「改对参数重试」这条正路 —— 见
 *   `tools/assign-mission-rollback.ts` 的归因分档）。
 *
 * why 只包读取器：真正的形状判定在 handler 里（title 空 / 超长、referenceFiles 空数组……），
 *   那些拒收点是显式 `throw markRequestShapeFailure(...)` —— 两处合起来是全部入参形状拒收点。
 */
function readRequestShape<T>(read: () => T): T {
  try {
    return read();
  } catch (error) {
    throw markRequestShapeFailure(error);
  }
}

const taskAssignToolBase: ToolSpec = {
  name: 'stratix_task_assign',
  domain: 'task',
  verb: 'assign',
  order: 2,
  description: [
    '派一条角色任务：把一段自由文本指令交给指定角色，由该角色绑定的 CLI agent 执行，产出文本结果。',
    `title 是可选的目标标题（trim 后 1..${GOAL_TITLE_MAX} 码点、单行）：给了就作为需求全文的首行一级标题（"# <标题>" + 空行 + prompt 原文）随任务落库 —— 任务看板与结果信封的 goalTitle 用它；`,
    '不给时 prompt 逐字节不变，标题由 prompt 首句推导（首句是"你是 Stratix worker…"这类套话时，看板上的标题就会长得都一样）。',
    '何时用：需要某个角色干一件具体的事（写代码、查资料、审阅）。',
    '何时不用：只问一句话或要一次讨论 —— 用 stratix_chat_send（⚠ 本部署暂不可用，见其描述：对话只在应用内的聊天抽屉里发生）；要编组多人协同 —— 用 stratix_mission_create。',
    '边界：每个角色串行执行（并发 1），入队即返回、不等执行完。timeout_ms 是这条任务每轮 CLI 执行的超时，',
    '首轮与计划批准后的续段都按该值计时，超时判失败；缺省 600000（⚠ 沙箱真实任务请显式传 ≥1800000，否则大概率超时误杀），上限 3600000；',
    '回执回显这条任务的实际生效值，未显式传 timeout_ms 时受理回执与 stratix_task_status 任务详情另带 timeout_default_warning 说明（显式传值时零警告）。',
    `idle_timeout_ms 是连续无输出判死阈值：缺省不启用（保持旧行为）；传 0 启用推荐默认 ${RECOMMENDED_IDLE_TIMEOUT_MS}ms，正整数表示自定义阈值。`,
    '改道授权（@since task_1798037696563_18；缺省档 @since task_1798051473178_18 翻成**拒收**）：点名角色忙（在办深度到上限）时**缺省不派单**（invalid_arguments / details.reason=reroute_rejected / 零副作用，错误消息与 details.occupants 点名「谁占着」）；要改道必须显式授权 allow_reroute=true（或 reroute_policy=allow_reroute）—— 授权后仍走按池均衡，回执**第一行** reroute_notice 明示「点名 X 已改道到 Y」，并带 requested_character（请求的角色）/ landed_character（实际落到的角色）/ reroute_reason（为什么改道）三个字段；没改道时不带这三把键。reroute_policy=queue 让本单留在点名角色排队；编组 units 钉死点名角色时改道一律不许（details.reason=reroute_blocked_by_mission_units，不做 opt-in 例外）。',
    'max_output_events 是输出事件数预算：缺省不限；传 0 使用默认 10000，正整数表示自定义上限；claude-code 池显式传入低于 2000 的值会被抬升为 2000（合法长任务实证下限，task_1797584415990_20：400 条 ≈ 26 分钟即截杀）；超额以 output_budget_exceeded 失败。回执回显生效值。',
    'fanout 是扇出前成本预估与两道闸的合同段（@since task_1797908333930_10）：受理时按「缓存命中 / 未命中」两档单价估出这一扇出大约要花多少（回执 fanout_cost_estimate 回显，预估数字同时落进 usage 账本，可经 stratix_usage_list 查「当时预估 vs 后续实耗」）。两档单价缺省 7000 / 98000 token（需求监测第 6 期 §5 实测量级：缓存命中只读回 7k、未命中新写 98k），可逐单覆盖。',
    '两道闸（都在受理面、都在建单之前，撞了就零副作用拒派）：① 80% 预算阈值 —— 本副本近 N 天（缺省 7 天）滚动窗口内累计 token 消耗达预算（缺省 250000000，实例口径，读既有 usage 账本）的 80% ⇒ 阻断并经既有询问通道请示 owner（预算传 0 = 关闸）；② 超扇出 —— 单 prompt 扇出的子 agent 数超过上限（缺省 5，参照民间方案「超 5 子 agent 询问」）⇒ 同一通道询问 owner（上限传 0 = 关闸）。逃生门 fanout.allow_overrun=true 显式放行，但放行留痕（warn + 回执 fanout_gate 键）。',
    'workspace 必填并声明隔离工作区：base_ref 缺省 HEAD，branch 缺省 stratix/<task_id>；Stratix 创建 git worktree 并以其为 agent cwd。',
    'continueFromTaskId 是**续 WIP 派单**的入口（可选）：给出上一轮任务的任务号，新任务从该任务**登记处**的 WIP 快照提交起（基点 = 那笔提交，分支名照常 stratix/<新任务号>）—— 免去「手工找上轮 WIP commit → git diff 出 patch → git apply」的返修链开销（2026-12-21 实测：m5-R2 / m39-R4 / m36-R5 三条链都靠手工 apply，每轮烧 5–10 分钟）。基点**只认登记处的 WIP 快照提交**（防伪造基点）：登记处没有可续的 WIP（零改动 / 还没落终态 / 收尾提交是 worker 自己的提交 / 该提交在当前派单根不可达）⇒ 零副作用拒收并指路改用 base_ref；与 workspace.base_ref 不能同时给。续接单的写范围由本单合同自声明，续 WIP 预检（同基压着越界改动那道闸）对续接单整段跳过 —— 那批改动已经**在基点里**了，不是压在上面；G2 的事后审计口径一字不动。',
    'allowedPaths（非空）与 verificationCommands（非空）必填，forbiddenPaths 可缺省 []：它们是持久化交付合同，不是提示词建议。写范围路径使用纯前缀；唯一的 glob 例外是 dir/**，归一化时展开为等价前缀 dir，其它含 * 或 ? 的形态均 invalid_arguments 拒收并点名原条目。',
    'nodeModulesDependency 是依赖形态登记（缺省不传）：symlink = 声明 node_modules 以符号链接形态提供（不构成豁免）；exempt_real = 本任务已登记豁免，允许 node_modules 是本地实目录（真实 npm 实装）—— G2 交付审计据此放行并在审计里留痕（audit.nodeModules.exemption）。词表外取值 invalid_arguments 零副作用拒收（不能悄悄当成「未登记」，否则派单方以为豁免生效了、交付时照样被拒）。',
    '组合根接线缺省写域：合同面缺省放行一组「接线常客」文件（渲染/Electron 组合根、网关组合根、服务启动与任务执行接线、MCP 工具注册与端口类型）—— 显式清单已盖住的不重复追加，forbidden 盖住（或落在其内）的不放行（forbidden 压制优先），其余按普通路径前缀授权：门禁的 forbidden 优先与越界判死语义一字不动。',
    '派单前写范围自洽预检：任一 allowedPaths 条目等于某条 forbiddenPaths、或落在其路径段前缀之下（src/a/b 压住 src/a/b/c，但不压住 src/a/bc），直接 invalid_arguments 零副作用拒收（不建单、不建工作区、不占角色），message 与 details 点名「哪一条 allowed 被哪一条 forbidden 压住」。forbidden 落在 allowed 之内（收窄写范围）不算矛盾，照旧受理。',
    '带 mission_id 时另做交付路径预检：只从该编组 brief.deliverables（**有效值** —— 世界态建单值 ⊕ stratix_mission_update 改过的那几段）提取保守可识别的 repo-relative 文件与目录 token，**按读 / 写意图分档**：读语义上下文（先读 / 只读 / 仅读 / 阅读 / 查阅 / 参考 / 参照 / 术语按 / 遵循 / 依照 / 比照，或显式 readPaths 段）里的路径**不判写授权**；只逐条检查**写语义**那部分是否被 allowedPaths 路径段前缀覆盖 —— 未覆盖即 invalid_arguments 零副作用拒派并点名漏列条目（details.readDeliverables 如实列出被分开记账的读语义路径），不扫描 requirements / acceptance。allowContractMismatch 显式 true 时本闸**降级为警告放行**（console.warn 留痕 + 回执 deliverable_scope_exemption 键记漏列条目）—— 与脚本侧 --allow-contract-mismatch 联动同源；只降级这一道闸，G2 交付审计的事后裁决语义一字不动。',
    '读语义路径**不是**写授权：它们只被分开记账，不会被并进 allowedPaths —— G2 交付审计的裁决口径逐字不变（真写那些路径照样判 write_scope_violation）。',
    '派单前通道凭据预检：目标角色绑定的内置通道在 Adapter Manifest 声明的 requiredEnv 有任何缺失或空值，直接 invalid_arguments 零副作用拒收；message 点名通道与缺失变量，details 带 reason/agentKind/requiredEnv。dsh 配了合法自定义模型端点时按其 apiKeyEnv 检查；无凭据要求的通道与 custom 通道照旧受理。',
    '派单前静态预检默认开启：ESLint 验收命令若引用仓库 ignore 规则覆盖的路径，直接 invalid_arguments 零副作用拒收，并指出命令序号、路径与 ignore 规则。',
    '派单前验收命令输出副作用预检：验收命令**自己**往仓里写文件也会撞写范围（实证 task_1797504576321_19：worker 跑 scripts/check-python-selftests.mjs，脚本往仓内 reports/release-acceptance/ 落 10 份取证文件，合同 allowedPaths 未含该根 ⇒ write_scope_violation ⇒ 任务 failed、编组 cancelled）。判据按分型：① **显式输出路径**（命令用 --out / --json 把仓内路径写死成输出、且该路径不在 allowedPaths 内）⇒ invalid_arguments 零副作用拒派，message 与 details.findings 逐条点名；② **已知检查脚本的缺省报告根**（命令触发的脚本其仓内报告输出根不在 allowedPaths 内）⇒ 警告放行（落点随环境与参数变，判不准它会不会真写仓内），console.warn 留痕且回执带 verification_output_scope 键（status=warned / findings / warning 原文）—— 零命中时连键都不带，回执形状与旧版逐字不变。G2 交付审计的事后裁决语义一字不动。',
    '派单前合同一致性预检：验收命令里 jest（含 npx jest）的**位置参数**（不以 - 开头的参数）= 被验证命令显式引用的仓内路径；**重定向目标与 shell 操作符除外**（`2>/dev/null` 里的目标、`!` 等不是被验证的文件 —— task_1797569090089_52，同日实测的冤杀）；`typecheck` / `npm run` 这类不带路径的命令不算引用。引用路径做 posix 归一（去 ./ 前缀、折叠重复斜杠、去尾斜杠），允许是文件或目录；每条引用路径必须落在至少一个 allowedPaths 条目之内（路径段前缀包含或精确相等 —— 与写范围门禁同一把尺）。越界 ⇒ invalid_arguments 零副作用拒派（不建单、不建工作区、不占角色、不起 CLI），message 与 details 逐条点名越界路径与命不中的 allowedPaths（实证 task_1797527722434_1：验收命令要跑 src/stratix-gateway/api/routes/__tests__/team-previews.test.ts，合同 allowedPaths 不含 src/stratix-gateway/** ⇒ worker 无权改那份测试文件 ⇒ 任务注定 failed、白烧 10 分钟，还连坐取消编组 mission_1797527718292_1）。allowContractMismatch 缺省 false；显式 true 时放行但**必须留痕**（console.warn + 审计台账追加一行 + 回执 contract_mismatch_exemption 键），并联动豁免 brief.deliverables 覆盖预检（该闸降级为警告放行 + 回执 deliverable_scope_exemption 键）—— 只豁免这两道派单入口预检，G2 交付审计的事后裁决语义一字不动。verificationReadonly 缺省 false；显式 true 时声明「验收命令本质只读」⇒ 本预检**整段跳过**（读形状与写形状的引用一律不再要求落在 allowedPaths 内；console.warn 留痕 + 回执 verification_readonly 键），与脚本侧 --verification-readonly 镜像同源；纪律：只对本质只读的验收命令用（跑测试 / 跑检查）—— 命令真往仓里写文件时禁用。',
    '派单前验收命令环境预检：逐条检查首词可执行文件是否在 PATH；复合命令按 &&、;、|| 在单双引号与转义之外切段，逐段执行同一检查。Python -m 形态另有单段最长 10 秒、总计最长 30 秒的模块可导入性探测。确认缺失即 invalid_arguments 零副作用拒收，复合命令点名段序号且 details 带 segmentIndex；超时或探测失败仅记 skipped 日志，不误拒。**首词的 `!`（shell 逻辑非）与重定向目标不是可执行文件名** —— 剥掉后再查 PATH（task_1797569090089_52：`! npm test` 曾被当成「可执行文件「!」不可用」而拒单）。',
    '派单前写范围 × .gitignore 冲突检查：allowedPaths 命中仓库 git 忽略规则（目录级忽略压制内部文件那一类）时**不拒单** —— 派单方可能就是要写白名单文件，但风险必须看得见：console.warn 留痕 + 回执带 gitignore_conflict 键（status=warned / findings / warning 原文）；零命中时连键都不带（回执形状与旧版逐字不变）。事故 task_1797561107765_5：交付落点落在整目录忽略内，worker 写完无法提交 ⇒ 任务 idle 判死、连坐编组取消。判据只读**仓库真实规则**（git check-ignore），不复制 gitignore 语义；判不了（不在 git 仓 / git 不可用）⇒ 静默放行。',
    'baselinePreflight 是基线预检档位（fast / all / off，缺省 fast）：fast 只在 base_ref 对应的临时基线 worktree 串行实跑快速档命令（npm run typecheck / tsc / npx tsc / npx eslint / eslint 整词前缀，确定性前缀表判定），jest / npm test / build 这类长套件跳过不实跑；all 全部实跑（旧 true 语义，长套件场景显式选它）；off 完全不跑（旧 false 语义）。baseline_command_timeout_ms 控制实跑的每条命令独立上限，合法区间 [1000, 600000]，缺省 300000 毫秒（全树 npx tsc -p tsconfig.build-backend.json --noEmit 实测约 60–90 秒）；任一条非 0 或超时即零副作用拒收，回执带各条退出码与 timedOut 归因，message 区分命令超时与退出码失败；临时工作区与产物用后即清。建临时 worktree 之前先探落点（os.tmpdir()）的 tmpfs inode 余量：可用 inode < 20,000 ⇒ 零副作用拒收，reason=tmpfs_inode_short，details 带读数、hint 带清理指引；检出半途 ENOSPC 也归类为 reason=baseline_preflight_enospc 而非基线不可用。true / false 旧拼写不收（invalid_arguments，键名逐字纪律同样适用于取值）。',
    'worker 返回 done 后，G2 会在 worktree 内真实逐条执行验证并审计 baseCommit 到当前工作区的已跟踪/untracked 文件；forbidden 优先，越界或验证失败均走 failed。',
    '派单前续 WIP 预检：受理时若探到同一 baseCommit 上已压着未提交改动（登记处里目录还在的保留 worktree）或已提交未合并改动（同名分支视角），逐文件比对本次交付合同，只看「触点 ∩ 合同」的交集 —— 交集里落在合同之外的触点（forbidden 命中，或没有任何 allowed 前缀覆盖）即 invalid_arguments 零副作用拒收（不建单、不建工作区、不占角色、不起 CLI），details 逐文件点名 —— 这些文件在本单合同内却越着界，这单 worker 接手或碰撞得到，派了就是注定越界的废单。与本单合同零交集的既有触点（别的单压着的 docs 笔记等）不构成这单的越界证据：不拒单、不警示、回执也不带 wipPreflight 键。探针缺席 / 判不了（基点不可达、git 不在）/ 无 WIP ⇒ 行为与回执形状逐字不变。',
    'allowForeign（缺省 false）只豁免本预检：显式 true 时「触点 ∩ 合同」的交集里存在越界触点也放行派单，但 console.warn 警示留痕、回执 wipPreflight 记 allowed_foreign 与交集内的越界清单；与本单合同零交集的既有触点照旧静默放行（不进清单、不警示）。交付门禁 G2 的事后审计语义一字不动 —— 允许写入 ≠ 允许交付，越界文件在交付时仍判 write_scope_violation。缺省 false 时本参数不改变任何既有行为。',
    'workspace.retain 缺省 true（保留目录）；false 会在自动 WIP commit、保存 commit/diff/log/交付审计后回收目录，分支与登记记录保留。**缺省 ≠ 显式保留**：不给这个键 ⇒ 请求里不出现 retain ⇒ 登记处不记「显式保留」⇒ 回收判据可正常考察这条工作区；显式给 true ⇒ 人明确说了「别删」⇒ 永不被回收判据触碰。',
    'mission_id 给了就把该任务挂在这条编组任务上，任务终态自动回报给它（完成 → 编组任务落到待复核（awaiting_review），父会话复核后用 stratix_mission_complete 显式关单；失败 → 按中止收尾（cancelled））。',
    'mission_id 指向的编组任务必须已确认开工：phase=pending（建单给了名单但还没 stratix_mission_confirm）时挂载被拒（illegal_transition / 零副作用，details.reason=mission_pending_not_confirmed）—— 待确认的编组任务接不了任务终态回报，先 confirm（确认即开工）再派单。',
    'mission_id 指向的编组任务已终态（phase=done / phase=cancelled）时同样拒收（mission_terminal / 零副作用，details.reason=mission_terminal_done / mission_terminal_cancelled）：终态编组任务接不了任务终态回报（历史不改写），挂了就是把交付挂到孤儿上 —— 要继续就新建一条编组任务（stratix_mission_create + stratix_mission_confirm）后挂 mission_id 派单。',
    'mission_id 必须来自 stratix_mission_create 的回执（或 stratix_world_snapshot 的 missions 列表）—— 编组任务不存在时一律拒收（mission_not_found），零副作用：不建单、不派活、不起 CLI。',
    'origin 是审计来源（合法取值 mcp / agent / script）：缺省记 mcp；由 agent 经 MCP 派单时必须显式传 origin="agent"（区分"人派的单"与"agent 派的单"）。',
    '回执排队原因（@since task_1798514396126_81）：任务受理为 queued 时，回执带五键成组的排队归因 —— queue_reason（character_busy / instance_not_ready / dependency_not_ready / unknown / null=刚排上还没到滞留阈值）、blocking_task_id（占着该角色执行位的那条任务）、queue_wait_ms、missing_dependency_ids、missing_instance_id；判据与出队守门 / stratix_task_status 读口共用同一份（@stratix-rts/task-engine 的 taskQueueReasonOf）。非 queued 受理（直接开跑 / 直达 failed）不带这组键，回执形状与引入前逐字不变。',
    'idempotencyKey 是幂等派单键：重复提交返回同一 task_id，不再次入队或执行；回执可用 stratix_task_wait 等待终态。',
    `referenceFiles 是可选的参考图数组（最多 ${MAX_REFERENCE_FILES} 个本地图片的**绝对路径**）：派单前逐条校验 —— 只接受数据目录下的 task-artifacts/ 与 textures/ 两处允许目录里的现存图片（png / jpg / jpeg / webp），单文件 ≤ 10 MB、合计 ≤ 50 MB；不合法一律 invalid_arguments **零副作用拒收**（不建单、不派活、不起 CLI）。当前仅 minimax（mcode）支持图像透传，其它 CLI 通道带图一律 unsupported_kind 零副作用拒收；不要改用文本路径冒充看图。不给时行为与旧版逐字不变。`,
    'driver 是派单来源与项目活跃驱动者标识；外部 agent 先用 stratix_driver_claim 显式接管，再携同一 driver 派单。非活跃 driver 返回 driver_not_active。',
    'instance 是本次派单要落在哪本项目副本（写路径参数化，@since task_1797322410195_8）：显式给出时按那一本副本取名册、判容量、判驱动权，并要求承接角色确实归属那一本 —— 不是 ⇒ invalid_arguments 零副作用拒收（details.reason=character_instance_mismatch：派下去会落在别的副本）。不给 = 沿用既有口径（按角色归属副本解析），行为与回执逐字不变。',
    '角色在档但不在当前活跃副本的世界态里（有客户端切走了副本）→ character_not_in_active_instance（不可重试）：错误信封带 details（character_id / character_instance / active_instance）；',
    '让界面切回该角色所在的副本，不要换 id 重试。',
    '目标角色绑定的 CLI 通道正在熔断（上游限流 / 配额耗尽，冷却未过）→ **直接拒收**：错误信封带 details.retryAfterMs（冷却剩余毫秒）与 details.channel（可重试）—— 本次不建单、不起 CLI、不动编组任务相位；等冷却结束后再派单。',
    '错误：unknown_character / character_not_in_active_instance / character_unbound / agent_not_installed / character_offline（可重试 —— 含通道熔断，details 带 retryAfterMs）/ illegal_transition（mission_id 指向 pending 未确认的编组任务，details.reason=mission_pending_not_confirmed）/ mission_terminal（mission_id 指向终态（done / cancelled）编组任务，details.reason=mission_terminal_done / mission_terminal_cancelled）/',
    'task_capacity_exceeded（可重试）/ mission_not_found（mission_id 不存在，不可重试）/ unsupported_kind（目标 CLI 不支持 referenceFiles，不可重试）/',
    `invalid_arguments（prompt 为空或超长、title 为空 / 含换行 / 超 ${GOAL_TITLE_MAX} 码点、referenceFiles 非数组 / 空 / 超 ${MAX_REFERENCE_FILES} 个 / 路径不合法 / 不在允许目录 / 不是图片 / 超体积、timeout_ms / idle_timeout_ms / provision_timeout_ms / max_output_events / baseline_command_timeout_ms 越界、origin 非法、顶层未知字段 —— 下划线拼写（mission_id / timeout_ms）会被拼写归一层归一成驼峰后照收，schema 之外的真未知字段一律拒收）。`,
  ].join('\n'),
  inputSchema: {
    type: 'object',
    properties: {
      character: {
        type: 'string',
        description: '角色 id（见 stratix_registry）。',
      },
      prompt: {
        type: 'string',
        minLength: 1,
        maxLength: MAX_TASK_PROMPT_LEN,
        description: '任务指令原文。上限 20000 码点（MAX_TASK_PROMPT_LEN）。',
      },
      title: {
        type: 'string',
        description:
          '目标标题（可选）：trim 后 1..80 码点、不含换行。给了就作为需求全文的首行一级标题（"# <标题>" + 空行 + prompt 原文）随任务落库，任务看板与结果信封的 goalTitle 用它；不给时 prompt 逐字节不变，标题由 prompt 首句推导。长度按 trim 后的码点裁决（在本工具的 handler 里做一次；schema 不再按原值判长度）。',
      },
      referenceFiles: {
        type: 'array',
        items: { type: 'string', minLength: 1 },
        description:
          `参考图（可选）：本地图片的**绝对路径**数组，最多 ${MAX_REFERENCE_FILES} 个。派单前逐条校验 —— 只接受数据目录下的 task-artifacts/ 与 textures/ 两处允许目录里的现存图片（png / jpg / jpeg / webp），单文件 ≤ 10 MB、合计 ≤ 50 MB；不合法一律 invalid_arguments **零副作用拒收**（不建单、不派活）。当前仅 minimax（mcode）支持图像透传，其它 CLI 通道带图一律 unsupported_kind 零副作用拒收。不给时行为与旧版逐字不变。`,
      },
      mission_id: {
        type: ['string', 'null'],
        description:
          '关联的编组任务 id（必须来自 stratix_mission_create 的回执或 stratix_world_snapshot 的 missions 列表）；缺省 = 普通派发。id 不存在 → mission_not_found（拒收，不建单）；id 存在但还在 pending（未确认）→ illegal_transition（拒收，零副作用）—— 先 stratix_mission_confirm 再挂单；id 存在但已终态（done / cancelled）→ mission_terminal（拒收，零副作用）—— 终态历史不改写，要继续就新建一条编组任务。键名写 missionId 或等价的下划线拼写 mission_id 都收（拼写归一层归一后进实现）；两个拼写同时给取 missionId 并在回执里点名。',
      },
      timeout_ms: {
        type: 'integer',
        minimum: 1000,
        maximum: MAX_TASK_TIMEOUT_MS,
        default: DEFAULT_TASK_TIMEOUT_MS,
        description:
          '这条任务每轮 CLI 执行的超时（毫秒），首轮与续段都生效；缺省 600000（⚠ 沙箱真实任务请显式传 ≥1800000，否则大概率超时误杀），上限 3600000。',
      },
      idle_timeout_ms: {
        type: 'integer',
        minimum: 0,
        maximum: MAX_TASK_IDLE_TIMEOUT_MS,
        description:
          `连续无输出判死阈值（毫秒）。缺省不启用；传 0 使用推荐默认 ${RECOMMENDED_IDLE_TIMEOUT_MS}；正整数为自定义阈值，上限 3600000。`,
      },
      provision_timeout_ms: {
        type: 'integer',
        minimum: 1,
        maximum: MAX_TASK_IDLE_TIMEOUT_MS,
        description:
          'openclaw 型执行体的受理段（provision）快速失败窗口（毫秒，可选，@since task_1798591680085_7）。' +
          '受理段＝首个非 accepted 事件之前的窗口：到点且三信号（输出事件 / 工作区变更 / 会话事件推进）皆零才判死。' +
          '缺省不发送 → 用运行时缺省 120000ms（冷启动慢的执行体可显式放宽，如 300000）；正整数原样透传，上限 3600000。' +
          '与 idle_timeout_ms 是两个窗口：idle 管「工作段连续无输出」，本窗只管受理段。',
      },
      max_output_events: {
        type: 'integer',
        minimum: 0,
        maximum: MAX_TASK_OUTPUT_EVENTS,
        description:
          '非终态输出事件数预算。缺省不限；传 0 使用默认 10000；正整数为自定义上限，上限 1000000。claude-code 池显式传入低于 2000 的值按池下限抬升为 2000（受理回执为生效值）；其余池原样生效。',
      },
      fanout: {
        type: 'object',
        description:
          '扇出前成本预估与两道闸的合同段（可选）：派单前按「缓存命中 / 未命中」两档单价估出这一扇出大约要花多少，回执回显；累计消耗达预算 80% 阈值、或单 prompt 扇出子 agent 数超上限 ⇒ 阻断并经既有询问通道请示 owner。缺省 = 全部用缺省值。',
        properties: {
          subagent_count: {
            type: 'integer',
            minimum: 0,
            maximum: 100000,
            description:
              '本次派单预计拉起的子 agent 条数（显式声明 —— 受理面拿不到 worker 内部真正会拆几个，这条声明就是权威口径）。不给 = 从提示词里扫显式扇出声明（扫不到按 1 记）。',
          },
          unit_price_cached_hit_tokens: {
            type: 'integer',
            minimum: 0,
            description:
              '缓存命中档单价（token / 子 agent 一次启动）。缺省 7000（需求监测第 6 期 §5 实测量级：命中只读回 7k）。',
          },
          unit_price_cache_miss_tokens: {
            type: 'integer',
            minimum: 0,
            description:
              '缓存未命中档单价（token / 子 agent 一次启动）。缺省 98000（需求监测第 6 期 §5 实测量级：未命中新写 98k）。',
          },
          budget_tokens: {
            type: 'integer',
            minimum: 0,
            description:
              '本副本的消耗预算（token，近 N 天滚动窗口内累计）。缺省 250000000；传 0 = 关掉 80% 预算阈值闸。',
          },
          budget_threshold_percent: {
            type: 'integer',
            minimum: 1,
            maximum: 100,
            description:
              '预算阈值百分比（缺省 80）：本副本滚动窗口内累计消耗达预算的这个比例 ⇒ 阻断并请示 owner。',
          },
          budget_window_days: {
            type: 'integer',
            minimum: 1,
            maximum: 365,
            description:
              '累计消耗的滚动窗口天数（缺省 7 = 一个周额度周期；账本按天分文件，窗口只是按同一天键过滤）。',
          },
          max_subagents: {
            type: 'integer',
            minimum: 0,
            maximum: 100000,
            description:
              '单 prompt 扇出子 agent 数上限（缺省 5，参照民间方案「超 5 子 agent 询问」）。超过 ⇒ 询问 owner；传 0 = 关掉这道闸。',
          },
          allow_overrun: {
            type: 'boolean',
            default: false,
            description:
              '逃生门：显式 true 时两道闸都放行（默认 false）。放行必须留痕：console.warn + 回执 fanout_gate 键（放行时不再重复投递提问 —— 带着它重派这件事本身就是「派单方已拿到 owner 裁决」）。',
          },
        },
        additionalProperties: false,
      },
      workspace: {
        type: 'object',
        properties: {
          base_ref: { type: 'string', description: '基点 ref，缺省 HEAD；派发时固定为 commit。target_repo=docs 且未给本键 ⇒ 受理面钉 docs/product-atlas（文档线分支 tip）；给了以调用方为准。' },
          branch: { type: 'string', description: '新分支名，缺省 stratix/<task_id>。' },
          retain: {
            type: 'boolean',
            default: true,
            description:
              '终态后是否保留目录；缺省（不给这个键）= 保留目录，但**不算「显式保留」**（回收判据仍会正常考察这条工作区）；显式 true = 人明确说了「别删」⇒ 回收判据永不动；false = 保存现场后回收（分支与登记不删）。',
          },
          extra_rw_paths: {
            type: 'array',
            items: { type: 'string', minLength: 1 },
            description:
              '附加可写仓路径（绝对路径数组，可选）：这条任务要在**任务工作区之外**的另一个仓里干活（world 仓 / LPC 素材仓）时点名它 —— 沙箱给这些仓各开一个**可写**洞（worker 在里面 git switch / commit 写 .git/refs 不再撞只读根）。校验：必须绝对路径、禁 ".." 段、禁 ".git" 段、禁 "/"、禁落在 /proc 与 /dev 之下；非法即 invalid_arguments 零副作用拒收（不建单、不建工作区、不起 CLI）。缺省（不给这个键）= 不带 ⇒ 沙箱可写清单与本字段引入前逐字相同。',
          },
          extra_rw_scope: {
            type: 'array',
            description:
              '附加仓的**写域声明**（可选，@since task_1797886639168_12）：声明某个附加可写仓里**允许改动的子路径** —— 交付时对附加仓的改动扫描按这份声明判越界（落在声明之外 ⇒ 越界并留痕；没声明的仓 ⇒ 整仓合法，只留痕不判死）。形状：[{ repo: "/abs/path", scope_paths: ["assets", "src/foo/**"] }]；repo 必须**已列进** extra_rw_paths（没点名过的仓沙箱不开洞），scope_paths 是**仓内相对**路径前缀（尾缀 /** 折成目录前缀；禁绝对路径 / ".." 段 / 其它通配）。缺省（不给这个键）= 不声明 ⇒ 各附加仓整仓合法。',
            items: {
              type: 'object',
              properties: {
                repo: { type: 'string', minLength: 1, description: '附加仓绝对路径（必须已列进 extra_rw_paths）。' },
                // why 键名是 scope_paths 而不是 allowed_paths：方言层的键映射是**全工具一张表**
                //   （camel → 内部键），嵌套的 allowed_paths 驼峰化成 allowedPaths 后会**盖掉**
                //   顶层同一个 allowedPaths（派单合同那把尺）—— 顶层键会被误转译成下划线拼写，
                //   派单合同当场读不到 allowedPaths（实证：allowedPaths 必须是非空…）。
                //   换名即绕开撞名（同款撞名坑见 mcp/dialect.ts 的键映射表）。
                scope_paths: {
                  type: 'array',
                  items: { type: 'string', minLength: 1 },
                  description: '该仓内允许改动的路径前缀（仓内相对；尾缀 /** 折成目录前缀）。',
                },
              },
              required: ['repo', 'scope_paths'],
              additionalProperties: false,
            },
          },
          target_repo: {
            type: 'string',
            enum: [...TARGET_REPO_VALUES],
            description:
              '目标仓（可选，@since task_1798354347777_3）：这条单的 worktree 物化在哪**一份**仓。缺省（不给这个键）= server（Stratix 主仓），受理与派发行为逐字不变；world = Stratix World 仓（拆仓规划的 UI / HUD / Electron / 画布份），projectRegistry 里按 projectId 直登的 world 项目给出检出路径；docs = 文档线（@since task_1798415991026_31）：stratix **同仓**的长期分支 docs/product-atlas（文档单的 worktree 从该分支 tip 拉起 stratix/task_<id>，物化位置与 world 同机制、在仓 .git/worktrees/ 注册；没给 base_ref 时基点自动钉该分支，给了 base_ref 以调用方为准）。显式声明 target_repo 时受理面按拆仓归属清单（scripts/repo-split/manifest.json）交叉校验写范围：清单判定了写范围属于另一份仓 ⇒ invalid_arguments 零副作用拒收（报错含仓归属与改派建议）；docs 单的判据是否定式 —— 清单列到的路径全是代码面，一条不受理（文档分支上的代码改动永不并回主仓），清单外的文档面放行；清单判不了（缺文件 / 坏 JSON / 词表外归属）⇒ 放行留痕（派单链照走）。续 WIP（continue_from_task_id）不能与 target_repo 同给 —— 基点只有 repo 相对；世界侧基线采集不在此单的受理面内。',
          },
        },
        additionalProperties: false,
      },
      continueFromTaskId: {
        type: 'string',
        minLength: 1,
        description:
          '续 WIP 派单（可选）：给出**上一轮任务的任务号**，新任务从该任务**登记处**的 WIP 快照提交起 —— 基点 = 那笔提交，分支名照常 stratix/<新任务号>，交付门禁 G2 的有效基点也随之变成那笔提交（免去「手工找上轮 WIP commit → git diff 出 patch → git apply」）。登记处里没有可续的 WIP（零改动 / 还没落终态 / 收尾提交是 worker 自己的提交 / 该提交在当前派单根不可达）⇒ 零副作用拒收并指路（改用 workspace.base_ref 自指定基点）。与 workspace.base_ref 不能同时给（基点只有一个说法）。键名写 continue_from_task_id 也收（拼写归一层归一后进实现）。',
      },
      allowedPaths: {
        type: 'array',
        minItems: 1,
        items: { type: 'string', minLength: 1 },
        description: '允许写入的 repo-relative 精确文件或目录前缀；dir/** 会展开为 dir，其它含 * 或 ? 的形态拒收；禁止绝对路径、..、反斜杠和 .git。',
      },
      forbiddenPaths: {
        type: 'array',
        items: { type: 'string', minLength: 1 },
        default: [],
        description: '禁止写入的 repo-relative 精确文件或目录前缀；dir/** 会展开为 dir，其它含 * 或 ? 的形态拒收；优先级高于 allowedPaths，缺省 []。',
      },
      verificationCommands: {
        type: 'array',
        items: { type: 'string', minLength: 1 },
        description: 'worker done 后在任务 worktree 内逐条真实执行的交付验证命令；全部 exit 0 才可 completed。派单前静态拒绝引用仓库 ignore 路径的 ESLint 命令，并探测首词可执行文件与 Python -m 模块环境；确认缺失才拒，探测超时或失败放行并留痕。',
      },
      allowEmptyDelivery: {
        type: 'boolean',
        default: false,
        description: '是否允许零改动交付。缺省 false：相对基线没有非空合并 diff 时任务 failed(zero_change)；只读调研/验收任务应显式传 true，零改动才可 completed。',
      },
      nodeModulesDependency: {
        type: 'string',
        enum: [...NODE_MODULES_DEPENDENCY_VALUES],
        description: '依赖目录形态的登记：symlink = 声明 node_modules 以符号链接形态提供（不构成豁免）；exempt_real = 本任务已登记豁免，允许 node_modules 是本地实目录（真实 npm 实装），G2 交付审计据此放行并在审计留痕。缺省 = 未登记（实目录依赖照旧被拒收）。词表外取值 invalid_arguments 零副作用拒收。',
      },
      whitespaceExemptPaths: {
        type: 'array',
        items: { type: 'string', minLength: 1 },
        description: 'G2 内置空白检查（git diff --check）的豁免登记（缺省不传 = 无豁免，行为逐字不变）：真机捕获样例（如 Windows 环境落库的行尾差异）会在已提交内容里产生合法尾随空白，G2 逐行判罚会把整单误判 verification_failed。条目为确定性路径前缀 —— 文件路径逐字相等，或 `目录/` 前缀匹配该目录内全部判罚行；条目不能包含 ":"（判罚行定位是 `文件:行` 形状，含冒号的条目 invalid_arguments 零副作用拒收）。命中豁免的判罚行从判罚集合摘出并在 G2 审计留痕（audit.whitespaceCheck.exempted），其余路径照旧判罚，红线零放宽。',
      },
      presetPaths: {
        type: 'array',
        items: { type: 'string', minLength: 1 },
        description: '预置目录登记（缺省不传 = 未登记，两层闸门零动作，行为逐字不变）：父会话在派出任务前预复制进任务 worktree 的运行时依赖（如 .kling-home 凭据目录）。任务期间必然写动 ⇒ 登记后自动并入 allowedPaths（写动不算越界）；但「排除」语义永远赢 —— 交付枚举点把命中条目从交付 changes 剔除（G2 审计留痕 presetPathExclusions），集成合并面把 merge 带入的命中条目在落合并提交前从集成分支剔除（合并记录留痕）：预置目录永不进交付物、永不进 master。条目为 repo-relative 目录前缀；禁止绝对路径、..、反斜杠和 .git（非法条目随合同归一 invalid_arguments 零副作用拒收）。',
      },
      sideEffectExemptPaths: {
        type: 'array',
        items: { type: 'string', minLength: 1 },
        description: '已知副产物豁免登记（缺省不传 = 未登记，收尾零恢复动作，行为逐字不变）：验收链里已知会改写仓内 tracked 文件的命令（如 pretypecheck→sync:dev-fallback 自动改写 scripts/repo-split/dev-fallback-manifest.json）产生的副产物不在合同写范围内 ⇒ worker 只能发 blocking 提问停机等裁决。登记后收尾在生成 WIP 快照/交付 diff 之前把命中条目恢复登记基点形态（git checkout -- 优先，索引锁/只读盘场景内容级兜底），使其不进交付 diff 与快照，并在收尾登记留痕 sideEffectRestored；G2 枚举点同把尺兜底剔除（审计留痕 sideEffectExclusions）。条目为确定性路径前缀（文件逐字相等或目录段前缀）；不并入 allowedPaths —— 交付物里本不该有它。回执 workspace.side_effect_exempt_paths 只在显式声明时出现。',
      },
      assetLanding: {
        type: 'object',
        properties: {
          repo: { type: 'string', minLength: 1, description: '素材的归属仓标识（例：stratix-sprites）。素材按资源落点纪律不进主仓（判例：sprites 树不得进主仓），实物落在这个仓。' },
          commit: { type: 'string', minLength: 1, description: '素材仓上的归属提交（7..40 位十六进制）—— 外部仓里可复算的锚点。与 branch 至少给一个。' },
          branch: { type: 'string', minLength: 1, description: '素材仓上的归属分支（commit 缺省时的另一把锚点）。与 commit 至少给一个。' },
          paths: { type: 'array', items: { type: 'string', minLength: 1 }, description: '素材路径前缀（仓内相对；段前缀匹配）。声明后只有命中它的改动算素材侧；落在声明之外的改动仍算主仓侧代码改动（血统门照旧要求它并回 master）。缺省 = 整条交付都是素材。' },
        },
        required: ['repo'],
        additionalProperties: false,
        description: '素材落点登记（缺省不传 = 未登记，血统闸逐字不变，纯代码交付一点不放宽）：素材类交付（sprite / 贴图 / 音频等二进制资源）按资源落点纪律**不进主仓**，实物落在素材仓 ⇒ 交付 commit 天然不在主仓 master 血统上 ⇒ 血统闸恒判越线 ⇒ 编组任务关不了单（真机事故：父会话被迫 git merge -s ours 空吸收血统才关单，绕过式 workaround）。登记这份落点后，血统闸按「战报入主仓 + 素材入登记仓」双落点判定：素材侧按登记放行，主仓侧（战报 / 代码）仍按既有血统口径判。repo 必填；commit / branch 至少给一个（只有仓名没有锚点 = 「听说收割过」，不可审计 ⇒ invalid_arguments 零副作用拒收）；paths 可选（素材路径前缀，仓内相对，禁绝对路径 / .. / 反斜杠）。',
      },
      baselinePreflight: {
        type: 'string',
        enum: [...BASELINE_PREFLIGHT_MODES],
        default: DEFAULT_BASELINE_PREFLIGHT_MODE,
        description: '基线预检档位：fast（缺省）只在临时基线 worktree 实跑快速档命令（npm run typecheck / tsc / npx tsc / npx eslint / eslint 整词前缀），jest / npm test 等长套件跳过不实跑；all 全部实跑（长套件场景显式选它）；off 完全不跑。任一实跑命令非 0 或超时即 invalid_arguments 零副作用拒收，details.results 带各条退出码与 timedOut 归因。true / false 旧拼写拒收。',
      },
      baseline_command_timeout_ms: {
        type: 'integer',
        minimum: MIN_BASELINE_COMMAND_TIMEOUT_MS,
        maximum: MAX_BASELINE_COMMAND_TIMEOUT_MS,
        default: DEFAULT_BASELINE_COMMAND_TIMEOUT_MS,
        description: '基线预检每条实跑命令的独立上限（毫秒），合法区间 [1000, 600000]，缺省 300000。全树 npx tsc -p tsconfig.build-backend.json --noEmit 实测约 60–90 秒，缺省 300 秒可留出环境波动余量。非整数或越界即 invalid_arguments 零副作用拒收。',
      },
      allowForeign: {
        type: 'boolean',
        default: false,
        description: '显式 true 时豁免「续 WIP 派单预检」：「触点 ∩ 合同」的交集里存在落在 allowedPaths 之外的未提交/未合并改动也照派（console.warn 留痕、回执 wipPreflight 记 allowed_foreign）。与本单合同零交集的既有触点不进本预检，allowForeign 与否都静默放行。只豁免本预检 —— 交付门禁 G2 仍按同一份合同判越界（越界文件照样 write_scope_violation）。缺省 false。',
      },
      allowContractMismatch: {
        type: 'boolean',
        default: false,
        description: '显式 true 时豁免「派单合同一致性预检」：验收命令里 jest（含 npx jest）的位置参数 = 被验证命令显式引用的仓内路径；引用路径不在 allowedPaths 内也照派（console.warn 留痕、审计台账追加一行、回执 contract_mismatch_exemption 记 allowed_contract_mismatch 与越界清单）。并联动豁免 brief.deliverables 覆盖预检 —— 写语义交付路径漏列从拒派降级为警告放行（console.warn 留痕、回执 deliverable_scope_exemption 键记漏列条目）。只豁免这两道派单入口预检 —— 交付门禁 G2 仍按同一份合同判越界（越界文件照样 write_scope_violation）。缺省 false。',
      },
      verificationReadonly: {
        type: 'boolean',
        default: false,
        description: '显式 true 时声明「验收命令本质只读」：派单合同一致性预检整段跳过（验收命令显式引用的仓内路径 —— 读形状与写形状一律不再要求落在 allowedPaths 内），console.warn 留痕（回执 verification_readonly 键记声明与被放行的引用）。只豁免本预检 —— 交付门禁 G2 仍按同一份合同判越界（越界文件照样 write_scope_violation）。纪律：只对本质只读的验收命令用（跑测试 / 跑检查）—— 命令真往仓里写文件时禁用。缺省 false。',
      },
      autoExtendAllowedPaths: {
        type: 'boolean',
        default: false,
        description: '「合同↔验收一致性预检」的自动并入开关：显式 true 时，把验收命令 / 交付要求蕴含的强制触点（零残留 grep 命中面、点名的落点、路由挂载连带面、编译依赖闭包、测试影响面）自动并进 allowedPaths（回执 contract_acceptance_consistency 记 auto_extended 与并入清单）。缺省 false = 只警告 + 给补合同建议，不改合同。forbiddenPaths 里的强制触点**永不放宽**（只报「合同自相矛盾」，请派单方裁决）。差集为空 ⇒ 零告警、回执连键都不带。',
      },
      origin: {
        type: 'string',
        enum: [...ORIGIN_VALUES],
        default: DEFAULT_ORIGIN,
        description:
          '审计来源（取值 mcp / agent / script；ui 不接受）。缺省按调用通道记为 mcp；agent 经 MCP 派单必须显式传 agent。',
      },
      idempotencyKey: { type: 'string', minLength: 1, maxLength: 200, description: '幂等派单键；同键重复提交返回首次任务。' },
      instance: {
        type: 'string',
        minLength: 1,
        description:
          '可选：本次派单要落在哪本项目副本（项目实例 id，如 wsp_sandbox）。显式给出时按那一本副本取名册、判容量、判驱动权，并要求承接角色确实归属那一本（不是 ⇒ invalid_arguments 零副作用拒收：派下去会落在别的副本）。不给 = 沿用既有口径（按角色归属副本解析），行为逐字不变。',
      },
      driver: { type: 'string', minLength: 1, maxLength: 100, description: '项目活跃驱动者标识；缺省使用当前 MCP 端点身份。' },
      reroute_policy: {
        type: 'string',
        enum: [...REROUTE_POLICIES],
        default: 'reject',
        description:
          '点名角色忙（在办深度到上限）时的改道力度：reject（**缺省**，忙则显式报错拒绝，零副作用，' +
          '错误里带占用明细）/ allow_reroute（**必须显式授权**，落到别的空闲角色）/ ' +
          'queue（忙则排队不落别的角色）。缺省拒收是 @since task_1798051473178_18 的口径：' +
          '点名与编组 units 是合同，静默换人等于单方面改合同（2026-12-24 dsh 秒死第三案）。',
      },
      allow_reroute: {
        type: 'boolean',
        default: false,
        description:
          '显式授权按池均衡改道：true = 点名角色在办达上限时允许改道落到别的空闲角色' +
          '（回执**第一行** reroute_notice 明示「点名 X 已改道到 Y」）；' +
          'false / 不给 = 缺省拒收（零副作用拒派，错误与 details.occupants 点名「谁占着」）。' +
          '**编组 units 钉死点名角色时改道一律不许**（units 是合同的一部分，不做 opt-in 例外）。',
      },
    },
    required: ['character', 'prompt', 'workspace', 'allowedPaths', 'verificationCommands'],
    additionalProperties: false,
  },
  errors: [
    'invalid_arguments',
    'unknown_character',
    CHARACTER_NOT_IN_ACTIVE_INSTANCE,
    'character_unbound',
    'agent_not_installed',
    'character_offline',
    'task_capacity_exceeded',
    'driver_not_active',
    'mission_not_found',
    'illegal_transition',
    'mission_terminal',
    'internal_error',
  ],
  readOnly: false,
  handler: async (args, host) => {
    // 顶层未知字段拒绝（task_201_05 引入、task_201_06 收敛）：由注册表的统一 schema 门
    //    （mcp/validation.ts，registry.ts 注册时包装）在 handler 之前执行 —— 拒收点先于
    //    本函数的一切读取与副作用，天然零副作用（不建单、不派 CLI、不动 mission）。
    //    本函数只处理 schema 允许的字段；不再保留第二份字段词表（防漂移）。
    // 「挪」（按池均衡，@since task_1797497594922_5）只改**落到哪个单位**这一个变量：
    //   挪不挪的判据在 tools/unit-balance.ts；挪完下文所有引用（守门、派单命令、差分核对、
    //   回执）都读挪后的那个 —— 回执里落地的角色就是实际承接的角色（字段形状不变）。
    let characterId = readRequestShape(() => requireString(args, 'character'));
    // 请求方点名的角色（@since task_1798037696563_18）：均衡改道会把 characterId 换成实际落点，
    //   但「**请求的是谁**」必须留住 —— 改道回执的三字段之一。
    const requestedCharacterId = characterId;
    // 改道授权（@since task_1798037696563_18；缺省档 @since task_1798051473178_18 翻成**拒收**）：
    //   缺省 = 拒收（点名角色在办达上限 ⇒ 零副作用拒派 + 占用明细）；
    //   改道必须显式授权（allow_reroute=true 或 reroute_policy=allow_reroute）。
    const rerouteAuthorization = resolveReroutePolicy(args);
    const reroutePolicy = rerouteAuthorization.policy;
    const reroutePolicyExplicit = rerouteAuthorization.explicit;
    // 改道拒收（@since task_1798051473178_18）：**在容量守门之后**抛 ——
    //   容量满是更靠前的门（既有钉子：真满了 ⇒ task_capacity_exceeded），
    //   改道拒收是「这个角色忙 ⇒ 缺省不改道」的合同面裁决；两道门都成立时先说容量。
    let pendingRerouteReject: McpToolError | null = null;
    // 改道回执（@since task_1798037696563_18）：改道发生（或按 queue 政策明确不挪）时才带这三个字段 ——
    //   没改道时**连键都不带**（回执形状与旧版逐字不变）。
    let rerouteReceipt: {
      readonly requested_character: string;
      readonly landed_character: string;
      readonly reroute_reason: string;
    } | null = null;
    // 回执**首行**（@since task_1798051473178_18）：改道发生 ⇒ 回执第一行就点名
    //   「点名 X 已改道到 Y」—— 改道是**改合同**的动作，不能只埋在长回执中部
    //   （事故形态：2026-12-24 dsh 秒死第三案，派单方直到任务终局才知道落点换了人）。
    let rerouteNotice: string | null = null;
    const promptRaw = readRequestShape(() => requireString(args, 'prompt'));
    const missionId = optionalStringOrNull(args, 'mission_id') ?? null;
    // 交付物 × .gitignore 预检（@since task_1797613062251_3）：收集与判定都在下面的
    //   missionId 块内做（effectiveBrief 在那儿才就绪；拒派路径 throw ⇒ 走不到判定 ⇒ 零告警），
    //   回执在下面消费 —— 不带 mission_id 时恒空 ⇒ 行为与旧版逐字一致。
    let deliverableIgnoreConflicts: GitignoreConflictFinding[] = [];
    let deliverableIgnoreWarning: string | null = null;
    // 交付物写域闸的显式豁免（@since task_1798222774585_54 · mission_1798221630061_45 案卷②）：
    //   allowContractMismatch=true 时 brief.deliverables 覆盖预检从拒派**降级为警告放行** ——
    //   收集在 mission 块内（那里才知道 brief 的有效值），回执在受理后补齐（带 task_id）。
    let deliverableScopeExemption: {
      readonly missionId: string;
      readonly uncovered: readonly string[];
      readonly readDeliverables: readonly string[];
    } | null = null;
    const requestedTimeout = optionalInteger(args, 'timeout_ms', { min: 1000, max: MAX_TASK_TIMEOUT_MS });
    const baselineCommandTimeoutMs = optionalInteger(args, 'baseline_command_timeout_ms', {
      min: MIN_BASELINE_COMMAND_TIMEOUT_MS,
      max: MAX_BASELINE_COMMAND_TIMEOUT_MS,
    }) ?? DEFAULT_BASELINE_COMMAND_TIMEOUT_MS;
    const requestedIdleTimeout = optionalInteger(args, 'idle_timeout_ms', {
      min: 0,
      max: MAX_TASK_IDLE_TIMEOUT_MS,
    });
    // 受理段窗口（@since task_1798591680085_7）：可选正整数，缺省 undefined ⇒ 命令不带键
    //   （缺省语义零变化）。无 0 展开语义（idle 的 0→推荐默认不适用：受理段窗口传 0 无意义，
    //   schema minimum 1 与此处的 min:1 都会拒收）。上限复用 idle 的 3600000。
    const provisionTimeoutMs = optionalInteger(args, 'provision_timeout_ms', {
      min: 1,
      max: MAX_TASK_IDLE_TIMEOUT_MS,
    });
    const requestedMaxOutputEvents = optionalInteger(args, 'max_output_events', {
      min: 0,
      max: MAX_TASK_OUTPUT_EVENTS,
    });
    const idleTimeoutMs =
      requestedIdleTimeout === undefined
        ? undefined
        : requestedIdleTimeout === 0
          ? RECOMMENDED_IDLE_TIMEOUT_MS
          : requestedIdleTimeout;
    const maxOutputEvents =
      requestedMaxOutputEvents === undefined
        ? undefined
        : requestedMaxOutputEvents === 0
          ? DEFAULT_TASK_MAX_OUTPUT_EVENTS
          : requestedMaxOutputEvents;
    // 按池下限可能抬升（均衡块之后）⇒ 可变；初始值仍是上面那条既有归一链的产出。
    let maxOutputEventsEffective = maxOutputEvents;
    // 扇出前成本预估与两道闸的**生效配置**（@since task_1797908333930_10）：
    //   三层口径 = 派单合同（fanout 段）> 环境变量 > 缺省值。
    //   why 在这里解析（零 IO）：形状不对要**当场**拒收（配了没生效比没配更糟），
    //   而闸的判定（要读账本、要投递提问）放在派单前的那一段 —— 撞了就零副作用拒派。
    const fanoutConfig = resolveFanoutConfig(parseFanoutArgs(args));
    const workspaceParsed = optionalWorkspace(args);
    if (!workspaceParsed) {
      throw new McpToolError('invalid_arguments', '外部派单必须声明托管 workspace', {
        hint: '传入 workspace:{}（可选 base_ref/branch/retain），由 Stratix 创建并托管独立 worktree；不要传本地绝对路径',
      });
    }
    let workspace = { ...workspaceParsed.workspace, delivery: requiredDelivery(args) };
    // 附加仓的写域声明（@since task_1797886639168_12 · m4）：不进任务合同的 spec，
    //   走 sidecar 承载（与基线同落点）—— 交付时的附加仓审计据此判越界。
    const extraRwScope = workspaceParsed.extraRwScope;
    // ── 目标仓 × 承接 instance 的**登记检出**解析（@since task_1798740693928_4）──
    //   归属清单只判「写范围属于哪份仓」；**物化到哪一份检出**是另一件事，且此前**无人判**：
    //   声明 target_repo=world + 承接实例没登记在 world 项目上时，派单根解析按旧别名映射落到
    //   `stratix`（主仓）⇒ **静默回退 server**（真机 task_1798616054113_37/_39）。
    //   本段用**共享单源**（service/target-repo-resolver.ts）把 (声明, 承接 instance)
    //   解析成一份登记检出；world 解析不出 ⇒ **结构化拒收**（零副作用：不建单、不建工作区、
    //   不占角色、不起 CLI），**绝不回退主仓**。
    //
    //   承接 instance 取**承接角色的归属副本**（core 盖章落库的那一份 = `character_tasks.instance_id`），
    //   角色查不到时才退回显式给的 instance —— 与下面的副本落点校验（character_instance_mismatch）
    //   同一把尺：显式 instance 与角色归属不一致时，那道闸照旧拒收（错误码逐字不变）。
    //
    //   why 排在**基点 / 基线预检 / 续 WIP 之前**：这三样都得在**目标检出**里解析
    //   （另一个仓的同名 ref 不是同一个基点；预检要跑目标仓的命令；WIP 提交要在目标仓可达）。
    //   解析失败**不当场抛**（与续 WIP 同款纪律）：归属清单的越界裁决更靠前那道闸先说，
    //   两道闸的次序与既有错误码逐字不变；本段的失败只让预检**跳过**（不拿主仓冒充目标仓）。
    const targetRepo = workspaceParsed.targetRepo;
    const targetRepoCharacterHome = resolveCharacterInstanceOrNull(host, characterId);
    const targetRepoExplicitInstance =
      typeof args.instance === 'string' && args.instance.trim().length > 0 ? args.instance.trim() : null;
    const targetRepoInstance = targetRepoCharacterHome ?? targetRepoExplicitInstance;
    let targetRepoResolution: TargetRepoResolution | null = null;
    if (targetRepo !== undefined) {
      targetRepoResolution = resolveTargetRepoCheckout({
        targetRepo,
        instanceId: targetRepoInstance,
        registry: host.projectRegistry ?? null,
      });
    }
    // 目标仓解析出来的**登记检出**（world 恒非空；server / docs 恒为主仓或 null）。
    //   null 且声明了 world ⇒ 解析失败（后面那道闸会拒）；此时**绝不**拿主仓当目标仓用。
    const targetRepoCheckout = targetRepoResolution?.ok === true ? targetRepoResolution.checkoutPath : null;
    // world 线解析失败 ⇒ 基线预检**整段跳过**（预检跑主仓的命令 = 拿错仓验错东西；
    //   预检是"注定失败的合同不必真跑命令"那一档，与续 WIP 解析失败同款处理）。
    const targetRepoUnresolved = targetRepo !== undefined && targetRepoCheckout === null;
    // ── 本单**将要物化在哪个仓根**（跨仓 WIP 闸的比对对象 · @since task_1798751677513_7）──
    //   跨仓续 WIP 的判据是「被续任务的工作区在哪个仓」vs「本单要物化在哪个仓」——
    //   两边都得是**同一份检出**，否则基点落在另一份仓的提交上（那儿的工作区建不出来）。
    //   · 显式声明 target_repo ⇒ 上面已解析出的目标检出（world 恒非空；server / docs = 主仓或 null）；
    //   · 未声明 ⇒ 按**承接副本**经项目注册表反推那份登记检出（**物化面同款解析**：
    //     物化根 = resolveDispatchRoot(characterId, instanceId) = 该副本登记项目的 checkoutPath）；
    //     判不出（宿主没注册表 / 该副本没登记为 active 项目）⇒ null ⇒ **闸不比对**
    //     （判不了 ≠ 判没了 ⇒ 既有 server 单的续 WIP 语义逐字不变）。
    const expectedMaterializationRoot =
      targetRepoCheckout
      ?? resolveTargetRepoOfInstance(
        host.projectRegistry ?? null,
        targetRepoExplicitInstance ?? targetRepoCharacterHome ?? DEFAULT_INSTANCE_ID,
      ).checkoutPath
      ?? null;
    // ── 续 WIP 派单（continueFromTaskId · @since task_1797841741629_8）──
    //   语义：新任务的基点 = **被续任务登记处的 WIP 快照提交**；分支名照常
    //   stratix/<新任务号>（缺省），交付门禁 G2 的有效基点也随之变成那个 WIP 提交。
    //   why 落到 baseRef 而不是新增 core 字段：core 的 task.assign 命令形状不在本单写域内 ——
    //   而「基点」本来就是 workspace.baseRef 这一件事（派发时固定成 commit），
    //   续接只是把「谁来定这个基点」从派单方换成登记处。
    //   why 在基线预检**之前**解析：基线预检要真跑命令，基点得先定下来 ——
    //   否则预检跑的是 HEAD 而不是续接基点（白跑一遍，还验错了东西）。
    const continueFromTaskId = readContinueFromTaskId(args);
    // 续 WIP 派单的解析失败**不当场抛**（@since task_1797841741629_8）：
    //   幂等重放要能拿回**首次**那条单 —— 哪怕源任务的登记条目后来被回收了（解析不出 WIP）。
    //   失败先记下来：基线预检跳过（注定失败的合同不必真跑命令），
    //   抛错推迟到幂等重放检查之后（重放命中 ⇒ 直接返回首次那条单，不抛）。
    let continueFailure: McpToolError | null = null;
    if (continueFromTaskId !== undefined) {
      if (workspace.baseRef !== undefined) {
        throw new McpToolError(
          'invalid_arguments',
          'continueFromTaskId（续 WIP 派单）与 workspace.base_ref 不能同时给 —— 基点只有一个说法',
          {
            retryable: false,
            hint:
              '二选一：要续接上一轮的 WIP 就只给 continueFromTaskId（基点由登记处定）；'
              + '要自己指定基点就只给 workspace.base_ref',
            details: {
              reason: 'continue_from_conflicts_with_base_ref',
              sourceTaskId: continueFromTaskId,
              baseRef: workspace.baseRef,
            },
          },
        );
      }
      const outcome = await resolveContinueBase(host, continueFromTaskId, expectedMaterializationRoot);
      if (outcome.ok) {
        workspace = { ...workspace, baseRef: outcome.baseRef };
      } else {
        continueFailure = outcome.error;
      }
    }
    // ── docs 线缺省基点（@since task_1798415991026_31）──
    //   target_repo=docs 且调用方没给 base_ref（也没续 WIP）⇒ 基点钉 docs/product-atlas tip：
    //   缺省 HEAD 是 master 系的，不钉就把文档单切在代码基线上（交付永远并不回文档线）。
    //   显式 base_ref / 续 WIP 基点都优先（基点只有一个说法）；缺省 server / world 单不进这段
    //   （解析结果 undefined ⇒ 一字不动）。必须落在基线预检**之前**：预检要按这个基点建临时 worktree。
    const resolvedLineBaseRef = defaultBaseRefForTargetRepo(workspaceParsed.targetRepo, workspace.baseRef);
    if (resolvedLineBaseRef !== undefined) {
      workspace = { ...workspace, baseRef: resolvedLineBaseRef };
    }
    // ── world 线缺省基点（@since task_1798740693928_4）──
    //   缺省 HEAD 是「检出当前停在哪」，不是「这条线的主线在哪」—— world 单没给 base_ref
    //   （也没续 WIP）⇒ 钉**目标仓**的 master（与 docs 线钉分支 tip 同一款口径：
    //   基点必须落在目标仓里解析；另一个仓的同名 ref 不是同一个基点）。
    //   显式 base_ref / 续 WIP 基点都优先（基点只有一个说法）。
    if (workspaceParsed.targetRepo === 'world' && workspace.baseRef === undefined) {
      workspace = { ...workspace, baseRef: WORLD_LINE_BASE_REF };
    }
    // ── 派单合同一致性预检（@since task_1797528857056_6 · mission_1797528823832_9）──
    //   合同面读两样东西：验收命令原文 + 生效的 allowedPaths（已归一，含组合根缺省写域）。
    //   判据（详见 contract-consistency.ts 文件头）：验收命令里 jest（含 npx jest）的
    //   **位置参数** = 被验证命令显式引用的仓内路径；每条引用路径必须落在至少一个
    //   allowedPath 之内（路径段前缀包含或精确相等 —— 与写范围门禁同一把尺）。
    //   事故 task_1797527722434_1：验收命令要跑 src/stratix-gateway/api/routes/__tests__/
    //   team-previews.test.ts，而合同 allowedPaths 不含 src/stratix-gateway/** ⇒
    //   worker 无权改那份测试文件 ⇒ 任务注定 failed、白烧 10 分钟，还连坐取消编组。
    //   越界 ⇒ invalid_arguments 零副作用拒派（不建单、不建工作区、不占角色、不起 CLI）。
    //   why 排在基线预检**之前**：这条预检是纯判定（零副作用、零 IO），
    //   而基线预检要建临时 worktree 真跑命令（每条按 baseline_command_timeout_ms 限时）—— 注定失败的合同
    //   先在这里拒掉，不浪费基线实跑。
    const contractMismatchFindings: ContractMismatchFinding[] = findContractMismatchFindings(
      workspace.delivery?.verificationCommands ?? [],
      workspace.delivery?.allowedPaths ?? [],
    );
    // 逃生门（缺省 false）：显式 true 时放行，但**必须留痕** —— 要么拒，要么留痕放行，
    //   不做「警告但放行」的半吊子。它只豁免**本预检**：交付门禁 G2 仍按同一份合同
    //   判越界（越界文件照样 write_scope_violation），口径同 allowForeign / allow_off_master。
    //   联动：它同时把 brief.deliverables 覆盖预检从拒派降级为警告放行（见下面的交付物闸）。
    const allowContractMismatch = optionalBoolean(args, 'allowContractMismatch', false);
    // 只读验收声明（@since task_1798222774585_54 · mission_1798221630061_45 案卷①）：
    //   「验收命令本质只读」的显式声明 ⇒ 本预检**整段跳过**（读形状与写形状的引用
    //   一律不再要求落在 allowedPaths 内）。
    //   口径与 scripts/stratix-dispatch.py 的 --verification-readonly 镜像同源：
    //   同一段跳过 + 同一行留痕文案（脚本侧那一行逐字一致，见 formatVerificationReadonlyExemption）。
    //   why 整段跳过而不是「判了再放行」：声明的是「这份验收单只读」这一事实 ——
    //   事实成立就不该有写落点判据；判据留着只会让声明与判定互相打脸。
    //   纪律：只对本质只读的验收命令用（跑测试 / 跑检查）—— 命令真往仓里写文件时禁用；
    //   G2 交付门禁仍按同一份合同判越界（写越界照样 write_scope_violation）。
    const verificationReadonly = optionalBoolean(args, 'verificationReadonly', false);
    let contractMismatchExemption: ContractMismatchFinding[] | null = null;
    // 只读声明下被放行的引用（**只作留痕**，不参与拦截）—— 事后可核对「放行了哪些路径」。
    let readonlyReleasedFindings: ContractMismatchFinding[] | null = null;
    if (verificationReadonly) {
      readonlyReleasedFindings = contractMismatchFindings;
    } else if (contractMismatchFindings.length > 0) {
      if (!allowContractMismatch) {
        throw new McpToolError(
          'invalid_arguments',
          formatContractMismatchViolation(contractMismatchFindings),
          {
            retryable: false,
            hint:
              '把该引用路径（或其目录前缀）补进 allowedPaths 后重派；或改用落在合同写范围内的验收命令；'
              + '确需明知的矛盾放行，显式传 allowContractMismatch=true（放行留痕，交付门禁 G2 仍按同一份合同判越界）；'
              + '验收命令本质只读（跑测试 / 跑检查）时显式传 verificationReadonly=true（预检整段跳过，留痕）',
            details: {
              reason: 'verification_command_path_outside_allowed',
              paths: contractMismatchFindings.map((finding) => finding.path),
              allowedPaths: contractMismatchFindings[0]?.allowedPaths ?? [],
              findings: contractMismatchFindings,
            },
          },
        );
      }
      contractMismatchExemption = contractMismatchFindings;
    }
    // ── 合同↔验收一致性预检（@since task_1797734010972_71 · mission_1797725381009_5）──
    //   从**验收命令 + 交付要求**反推「必须动」的文件（强制触点），与生效 allowedPaths
    //   求差。判定口径见 contract-consistency.ts 文件头「合同↔验收一致性预检」一节：
    //     ① 零残留 `git grep` 的命中面（验收命令蕴含的必改文件）；
    //     ② 交付要求点名的落点（任务指令 / brief 三段）；
    //     ③ 路由挂载连带面（被拆路由的挂载点、需求点名的新路由文件）；
    //     ④ 编译依赖闭包（强制触点的引用方）；⑤ 验收 0 失败波及的测试。
    //   差集非空 ⇒ **警告 + 补合同建议**（非阻断：派单方可能有正当理由让某文件落在
    //   合同外，硬拒会把合法合同打死 —— 与 gitignore 冲突预检同一口径）；差集为空 ⇒
    //   零干扰零告警（回执**连键都不带**，形状与旧版逐字不变）。
    //   事故三连：① task_1797684978433_28 真机证据目录 reports/live/** 不在合同；
    //   ② mission_1797713884137_13 R1 合同漏列 adapters/dsh.ts（还列进了 forbiddenPaths）；
    //   ③ mission_1797693619888_90 零残留验收强制改 4 个合同外文件。
    //   autoExtendAllowedPaths（缺省 false）= 把建议**自动并进**合同的开关；
    //   forbiddenPaths 里的强制触点**永不放宽**（只报「合同自相矛盾」，派单方裁决）。
    //   why 判定要读仓（git grep 命中面）⇒ 排在合同一致性预检之后、基线预检之后：
    //   它是**建议**不是判决，不该为它多花一次基线实跑。
    const autoExtendAllowedPaths = optionalBoolean(args, 'autoExtendAllowedPaths', false);
    let acceptanceGap: ContractAcceptanceGap | null = null;
    let acceptanceExtendedPaths: readonly string[] = [];
    const runContractAcceptancePrecheck = (requirementTexts: readonly string[]): void => {
      if (acceptanceGap !== null) return;
      const gap = findContractAcceptanceGaps({
        verificationCommands: workspace.delivery?.verificationCommands ?? [],
        requirementTexts,
        repo: createContractAcceptanceRepoView(process.cwd()),
        allowedPaths: workspace.delivery?.allowedPaths ?? [],
        forbiddenPaths: workspace.delivery?.forbiddenPaths ?? [],
      });
      acceptanceGap = gap;
      if (gap.uncovered.length === 0) return;
      if (autoExtendAllowedPaths) {
        const merged = mergeAcceptanceSuggestions(workspace.delivery, gap.suggestedAllowedPaths);
        if (merged) {
          workspace.delivery = merged;
          acceptanceExtendedPaths = gap.suggestedAllowedPaths;
          console.warn(
            `[Stratix][gateway] ${formatContractAcceptanceAutoExtend(gap, acceptanceExtendedPaths)}`,
          );
          return;
        }
      }
      console.warn(`[Stratix][gateway] ${formatContractAcceptanceWarning(gap)}`);
    };
    // ── 验收命令输出副作用预检（@since task_1797515427097_81 · mission_1797506992990_50）──
    //   合同面读两样东西：验收命令原文 + 生效的 allowedPaths（已归一，含组合根缺省写域）。
    //   分型（详见 verification-output-scope.ts 文件头）：
    //     B 显式输出路径（命令把仓内路径写死成输出、且不在 allowedPaths 内）⇒ **零副作用拒派**；
    //     A 已知脚本的缺省报告根（不在 allowedPaths 内）⇒ **警告放行 + 回执点名**。
    //   why 排在基线预检**之前**：这条预检是纯判定（零副作用、零 IO），
    //   而基线预检要建临时 worktree 真跑命令（每条按 baseline_command_timeout_ms 限时）—— 注定越界的合同
    //   先在这里拒掉，不浪费基线实跑。
    const verificationOutputFindings: VerificationOutputScopeFinding[] =
      findVerificationOutputScopeFindings(
        workspace.delivery?.verificationCommands ?? [],
        workspace.delivery?.allowedPaths ?? [],
      );
    const verificationOutputBlocking = verificationOutputFindings.filter(
      (finding) => finding.kind === 'explicit_output',
    );
    const verificationOutputWarnings = verificationOutputFindings.filter(
      (finding) => finding.kind === 'default_root',
    );
    if (verificationOutputBlocking.length > 0) {
      throw new McpToolError(
        'invalid_arguments',
        formatVerificationOutputScopeViolation(verificationOutputBlocking),
        {
          retryable: false,
          hint:
            '把该输出路径（或其目录前缀）补进 allowedPaths 后重派；或在验收命令里改用仓外的输出落点',
          details: {
            reason: 'verification_output_scope_violation',
            findings: verificationOutputBlocking,
          },
        },
      );
    }
    if (verificationOutputWarnings.length > 0) {
      // 警告留痕（不放行成静默）：交付门禁 G2 的事后审计语义一字不动 ——
      //   允许写入 ≠ 允许交付，worker 真写仓外照样判 write_scope_violation。
      console.warn(
        `[Stratix][gateway] ${formatVerificationOutputScopeWarning(verificationOutputWarnings)}`,
      );
    }
    // ── 写范围 × .gitignore 冲突检查（@since task_1797569090089_52）──
    //   **非阻断**：allowedPaths 命中仓库忽略规则时只警告（派单方可能就是要写白名单文件），
    //   但必须看得见风险 —— 事故 task_1797561107765_5：交付落点落在整目录忽略内，
    //   worker 写完无法提交 ⇒ idle 判死、连坐编组取消。
    //   判据只读**仓库真实规则**（git check-ignore -v），不复制 gitignore 语义；
    //   判不了（不在 git 仓 / git 不可用 / 超时）⇒ 静默放行，回执也不带键。
    const gitignoreConflicts = findGitignoreConflicts(
      workspace.delivery?.allowedPaths ?? [],
      process.cwd(),
    );
    const gitignoreConflictWarning = gitignoreConflicts.length > 0
      ? formatGitignoreConflictWarning(gitignoreConflicts)
      : null;
    if (gitignoreConflictWarning) {
      console.warn(`[Stratix][gateway] ${gitignoreConflictWarning}`);
    }
    const baselinePreflight =
      optionalEnum(args, 'baselinePreflight', BASELINE_PREFLIGHT_MODES) ?? DEFAULT_BASELINE_PREFLIGHT_MODE;
    // 续接单的基点解析已经失败 ⇒ 这单注定被拒（抛错推迟到幂等重放之后）⇒
    //   基线预检不必真跑命令（基点都不存在，跑它验的是错的东西）。
    // 目标仓解析不出（world 未登记 / 检出不可用）⇒ 同样整段跳过：预检要跑**目标仓**的
    //   命令与基点；拿主仓冒充目标仓 = 验了错的东西（而且会顺手把主仓当成"可用基线"）。
    if (continueFailure === null && !targetRepoUnresolved) {
      await preflightVerificationCommands(
        workspace.delivery?.verificationCommands ?? [],
        baselinePreflight,
        workspace.baseRef ?? 'HEAD',
        baselineCommandTimeoutMs,
        targetRepoCheckout,
      );
    }
    const idempotencyKey = optionalString(args, 'idempotencyKey');
    if (idempotencyKey && idempotencyKey.length > 200) {
      throw markRequestShapeFailure(new McpToolError('invalid_arguments', 'idempotencyKey 不能超过 200 字符'));
    }
    const driver = normalizeTaskDriver(optionalString(args, 'driver')
      ?? host.defaultDriver
      ?? DEFAULT_EXTERNAL_TASK_DRIVER);
    if (!driver) {
      throw markRequestShapeFailure(new McpToolError('invalid_arguments', 'driver 不能含空白或控制字符，且最长 100 字'));
    }

    // ── instance（写路径参数化，@since task_1797322410195_8 · mission_1797235013353_49）──
    //   显式给出 = 本次派单要落在哪本项目副本；不给 = 沿用既有口径（按角色归属副本解析）。
    // why 空串不算缺省：空串是「我明明指定了副本」的一次失手 —— 当缺省处理会让这条单
    //   悄悄按角色归属派出去（落点与调用方以为的不一样）。空串按参数错误拒收（零副作用）。
    const requestedInstanceRaw = args.instance;
    let requestedInstance: string | undefined;
    if (requestedInstanceRaw !== undefined && requestedInstanceRaw !== null) {
      if (typeof requestedInstanceRaw !== 'string') {
        throw markRequestShapeFailure(new McpToolError('invalid_arguments', '参数 instance 必须是字符串'));
      }
      const trimmedInstance = requestedInstanceRaw.trim();
      if (trimmedInstance.length === 0) {
        throw markRequestShapeFailure(new McpToolError('invalid_arguments', '参数 instance 不能是空串', {
          hint: '不给这个键 = 按角色归属副本派单；给了就必须是真实的项目实例 id',
        }));
      }
      requestedInstance = trimmedInstance;
    }
    // 副本归一走 core 的 COALESCE 口径（scopeOf）：缺省 / null ⇒ 默认沙盒。
    const explicitInstance = requestedInstance === undefined ? null : scopeOf(requestedInstance);

    // ── 目标仓受理校验（@since task_1798354347777_3 · world-源任务交付形态）──
    //   显式声明 workspace.target_repo 的单才进这段（缺省 server 单零行为变化：
    //   不读清单、不做归属判定 —— 回执形状也与引入前逐字相同）。
    if (targetRepo !== undefined) {
      // 归属清单在**组合根所在仓**（service 进程的检出）里 —— resolveRepoRootForMcpBin
      //   同款三层回退（service/task-execution.ts）再深一层：本文件在 mcp/tools/ 下，
      //   比 service/ 深一级 —— 四层上行到组合根所在仓的根。
      const repoRoot = path.resolve(__dirname, '..', '..', '..', '..');
      const manifest = loadRepoOwnershipManifest(repoRoot);
      // 只校验**派单方声明**的写范围 —— 不走 requiredDelivery（它在合同装配时已把组合根
      //   接线缺省白名单并进 allowedPaths；那九个 server 仓文件是系统自动补的接线常客，
      //   不是本单的声明意图：world 单的 worktree 从 world 仓派生，本就不含这些路径，
      //   拿它们判死会让每条 world 单都撞「写范围落错仓」）。缺省单不进这段（见上）。
      const declaredAllowedPaths =
        optionalStringArray(args, 'allowedPaths')?.map((entry) => entry.replace(/\/\*\*$/u, '').replace(/\/+$/u, '')) ?? [];
      const verdict = validateOwnershipAgainstTarget({ targetRepo, allowedPaths: declaredAllowedPaths, manifest });
      if (!verdict.ok) {
        throw new McpToolError('invalid_arguments', verdict.reason, {
          retryable: false,
          hint: '按拆仓归属清单改派 target_repo（server / world / docs），或把冲突路径移出 allowedPaths 再派。',
          details: {
            reason: 'write_scope_outside_target_repo',
            path: verdict.path,
            ownership: verdict.ownership,
            target_repo: targetRepo,
          },
        });
      }
      if (verdict.checked === false) {
        console.warn(
          `[stratix_task_assign] ${describeRepoOwnershipManifest(manifest)}；`
            + `target_repo=${targetRepo} 的归属交叉校验跳过（清单判不了，派单链照走）`,
        );
      }
      // ── 目标仓 × 承接 instance 的**登记检出**解析（@since task_1798740693928_4）──
      //   归属清单只判「写范围属于哪份仓」；**物化到哪一份检出**是另一件事，且此前**无人判**：
      //   声明 target_repo=world + 承接实例没登记在 world 项目上时，派单根解析按旧别名映射落到
      //   `stratix`（主仓）⇒ **静默回退 server**（真机 task_1798616054113_37/_39）。
      //   本段用**共享单源**（service/target-repo-resolver.ts）把 (声明, 承接 instance)
      //   解析成一份登记检出；world 解析不出 ⇒ **结构化拒收**（零副作用：不建单、不建工作区、
      //   不占角色、不起 CLI），**绝不回退主仓**。
      //
      //   解析**在上面**（基点 / 基线预检 / 续 WIP 之前）已经算过 —— 那里才知道该在哪个仓里
      //   解析基点、跑预检、问 WIP 可达性。这里只把结论**说出来**（抛错），顺序在归属
      //   交叉校验之后（两道闸的先后与既有错误码逐字不变：写范围落错仓先说）。
      if (targetRepoResolution !== null && !targetRepoResolution.ok) {
        const resolution = targetRepoResolution;
        throw new McpToolError('invalid_arguments', resolution.reason, {
          retryable: false,
          hint:
            resolution.code === 'target_repo_instance_required'
              ? 'world 单必须同时给 instance（projectRegistry 里登记了 world 项目的那本副本 id）'
              : resolution.code === 'target_repo_instance_unregistered'
                ? '先用 stratix_project_register 把该 world 项目登记进项目注册表（登记它的检出路径），再派这条单'
                : '把承接 instance 改成登记了目标检出的那本副本；声明与承接副本对不上时不按声明硬派',
          details: {
            reason: resolution.code,
            target_repo: targetRepo,
            instance_id: resolution.instanceId,
            project_id: resolution.projectId,
            checkout_path: resolution.checkoutPath,
          },
        });
      }
    }
    // 目标仓回执段（显式声明才非 null；缺省单不带键，回执形状逐字不变）。
    const targetReceipt = targetRepo === undefined ? null : { target_repo: targetRepo };

    // origin：显式值必须在合法取值集内（mcp / agent / script）；缺省 = mcp。
    const originRaw = optionalString(args, 'origin');
    let origin: Origin = DEFAULT_ORIGIN;
    if (originRaw !== undefined) {
      if (!ORIGIN_VALUES.includes(originRaw as (typeof ORIGIN_VALUES)[number])) {
        throw markRequestShapeFailure(new McpToolError('invalid_arguments', `origin「${originRaw}」不合法`, {
          hint: 'origin 只能是 mcp / agent / script；经 MCP 派单缺省即记 mcp',
        }));
      }
      origin = originRaw as Origin;
    }

    // ── title（目标标题）：读取 + 校验（**零副作用**：不建单、不派活）──
    // why 是单独一段：标题错了必须**在**派单前拒掉 —— 派出去再发现标题不合法，
    //   任务已经在跑了，标题却没能进需求全文首行（worker 看到的是套话首句）。
    const titleRaw = readRequestShape(() => optionalTitle(args));
    let title: string | null = null;
    if (titleRaw !== undefined) {
      const trimmed = titleRaw.trim();
      if (trimmed.length === 0) {
        throw markRequestShapeFailure(new McpToolError('invalid_arguments', 'title 不能为空', {
          hint: `title 要么不给，要么给一句不超过 ${GOAL_TITLE_MAX} 码点的短标题`,
        }));
      }
      // 换行检查按**原值**判：尾随换行 trim 后看不见，但它仍说明调用方没把标题当一行写。
      if (/[\r\n]/.test(titleRaw)) {
        throw markRequestShapeFailure(new McpToolError('invalid_arguments', 'title 不能含换行', {
          hint: 'title 是**一行**短标题；展开的内容请写进 prompt 正文',
        }));
      }
      // 长度按 **trim 后**的码点判（@since task_271）：schema 门此前按**原值**判，
      //   于是「'  ' + 78 个汉字 + '  '」这种（trim 后合规、原值 82 码点）经真实路径被门拒、
      //   直调 handler 却放行 —— 同一批输入两条路径结论不一致。现在长度只在 handler 裁决一次。
      if (countCodePoints(trimmed) > GOAL_TITLE_MAX) {
        throw markRequestShapeFailure(new McpToolError('invalid_arguments', `title 超过 ${GOAL_TITLE_MAX} 码点上限`, {
          hint: `把标题压到 ${GOAL_TITLE_MAX} 码点以内；细节写进 prompt`,
        }));
      }
      title = trimmed;
    }

    // ── referenceFiles（参考图）：读取 + 形状校验 + 宿主端口校验（**零副作用**：不建单、不派活）──
    // why 单独一段且必须在 dispatchCommand 之前：参考图不合法要在**派单前**拒掉 ——
    //   派出去再发现路径有问题，任务已经在跑了，而执行侧拿到的却是「没有参考图」的那次派单。
    // why 端口缺失也拒（fail-closed）：校验不了就不能安全派单 ——「不校验就放行」等于把任意
    //   路径原样递给执行侧（stdio 等没有 dataDir 的宿主因此如实报「当前宿主不支持 referenceFiles」）。
    const referenceFilesRaw = readRequestShape(() => optionalReferenceFiles(args));
    let referenceFiles: readonly string[] | undefined;
    if (referenceFilesRaw !== undefined) {
      if (referenceFilesRaw.length === 0) {
        throw markRequestShapeFailure(new McpToolError('invalid_arguments', 'referenceFiles 不能是空数组', {
          hint: '要么不给参考图，要么给一张以上；给了空数组等于「以为带了图」',
        }));
      }
      if (referenceFilesRaw.length > MAX_REFERENCE_FILES) {
        throw markRequestShapeFailure(new McpToolError('invalid_arguments', `referenceFiles 超过 ${MAX_REFERENCE_FILES} 个上限`, {
          hint: `参考图最多 ${MAX_REFERENCE_FILES} 个；挑要紧的先给`,
        }));
      }
      const probe = host.taskReferenceFiles;
      if (!probe) {
        // **不打**「入参形状类」标记（@since task_1798429805204_10）：这一条说的是**宿主没有这项
        //   能力**（环境侧），不是「你这次请求写错了」⇒ 照旧触发派单失败回退
        //   （这条编组在当前宿主上确实派不出带图的活儿 ⇒ 真·白占在制名额）。
        throw new McpToolError('invalid_arguments', '当前宿主不支持 referenceFiles', {
          hint: '本进程没有参考图校验能力（没有数据目录）；换用支持参考图的宿主，或不给 referenceFiles',
        });
      }
      const probed = probe.probe(referenceFilesRaw);
      if (!probed.ok) {
        throw markRequestShapeFailure(new McpToolError('invalid_arguments', probed.reason, {
          hint: '只接受数据目录下的 task-artifacts/ 与 textures/ 里现存的图片（png / jpg / jpeg / webp，绝对路径）',
        }));
      }
      // 带进 core 命令的是**归一后**的绝对路径（realpath 之后）—— 不是调用方给的原样串。
      referenceFiles = probed.resolved;
    }

    // 需求全文 = 标题首行（可选）+ prompt 原文。
    // why 走 Markdown 一级标题而不是新字段：标题随 prompt 落库 ⇒ 不动数据库、
    //   不动 core 命令；任务看板与结果信封的 goalTitle 由 deriveGoalTitle（task_267_01）从首行剥出。
    const body = promptRaw.trim();
    // 空值判**正文**（拼接前的 body），绝不判拼接后的 prompt：带了标题时 `# 标题\n\n` 本身非空，
    //   判拼接后的串会把「只有标题、没有正文」放过去 ⇒ 派出去一条没有正文的任务。
    //   今天到不了这一行（上面的 requireString 已先拒空白 prompt，文案是「参数 prompt 不能为空」）——
    //   它是按正文写的兜底：正确性不依赖 requireString 的执行顺序。长度上限见下，判的是拼接后的 prompt。
    if (body.length === 0) {
      throw markRequestShapeFailure(new McpToolError('invalid_arguments', 'prompt 不能为空', {
        hint: '给出一句明确的任务指令',
      }));
    }
    const prompt = title ? `# ${title}\n\n${body}` : body;
    // 长度上限按**码点**判，与 core 的 assignTask（@since task_272 已同尺）、schema 的
    //   maxLength 是同一把尺子 ⇒ 本工具放行的 prompt，core 不会再按另一种口径拒收。
    // 纵深说明：core 判的是**拼接后**的 prompt 的码点数，判据与此处完全相同
    //   （core 侧 trim 后再数，工具侧 body 已 trim ⇒ 两者数值相等）。
    //   ⇒ 不需要再补一道「按 UTF-16 单元也不会让 core 拒收」的额外校验 ——
    //   那道校验在旧口径下才有意义（旧时 core 按 code unit 判，19999 个 emoji
    //   在工具侧放行、在 core 被拒，工具随后误报 internal_error）。task_272 之后已同尺。
    if (countCodePoints(prompt) > MAX_TASK_PROMPT_LEN) {
      // 长度判**拼接后**的 prompt：标题也占额度（标题 + 空行 + 正文一起进落库的那份需求全文）。
      throw markRequestShapeFailure(
        new McpToolError(
          'invalid_arguments',
          title
            ? `prompt 拼接标题后超过 ${MAX_TASK_PROMPT_LEN} 码点上限`
            : `prompt 超过 ${MAX_TASK_PROMPT_LEN} 码点上限`,
          { hint: title ? '缩短 title 或 prompt 后重试' : '把指令拆短后重试' }
        )
      );
    }
    const state = host.getWorldState();

    // 重复键先于角色/容量守门：原角色可能已删除，原任务也可能已终态；重放仍只取原回执。
    if (idempotencyKey) {
      const inMemory = (state.tasks ?? []).find((task) => task.idempotencyKey === idempotencyKey);
      let persisted: PersistedTaskRecord | null = null;
      if (!inMemory && host.findTaskByIdempotencyKey) {
        // 受理即占位（task_1797043642850_4）：这条回查走 SQLite，是本 handler 唯一真实的 await ——
        // 并发的 stratix_mission_cancel 可以在这个间隙里读 WorldState（此时本派单还没物化、
        // active=0）而误判「挂载结清」放行叫停。先把 (missionId, idempotencyKey) 记成在途挂载，
        // 受控释放口的 mountedTaskState 就会把它计入 active（必非终态 ⇒ 必拒）。
        // 解除放 finally：从 await 恢复到 core 物化这条派单（dispatchCommand → task.assignTask）
        // 之间全同步、无让点，占位删除与物化对事件循环是同一帧 —— 不留无保护的瞬间；
        // 任何拒收 / 异常路径也一并兜底（占位泄漏 = 该编组的释放口被永久堵死）。
        beginInFlightPlacement(missionId, idempotencyKey);
        try {
          persisted = await host.findTaskByIdempotencyKey(idempotencyKey);
        } catch (error) {
          throw new McpToolError('internal_error', '幂等派单键读取失败；为避免重复执行，本次未派单', {
            hint: error instanceof Error ? error.message : String(error),
          });
        } finally {
          endInFlightPlacement(missionId, idempotencyKey);
        }
      }
      const existing = inMemory ?? persisted;
      if (existing) {
        // 幂等命中的 run 回执（@since task_1797970004686_6 · Agent 兼容 S4 读面接线）——
        //   这条单**跑过 run** 时如实带回那一轮的受理事实（runId / 首次 runId /
        //   受理-完成两态 / seq 跨度）：「受理结果未知时查原 run，不能新建一单碰运气」
        //   （AGENT-COMPAT §7.6）的读面。两腿：进程内台账（宿主挂的读口）→
        //   跨重启的 task_run_receipts 表（按幂等键查 —— 命中的是**首次**那一轮）。
        //   没跑过 run ⇒ 这段整个缺席（零回退：回执形状与此前逐字不变）。
        const runReceipt =
          readRunReceiptByIdempotencyKey(host, idempotencyKey) ?? readRunReceipt(host, existing.id);
        return toToolResult({
          ok: true,
          // 幂等重放：title 回显**本次调用**给的值（重放时调用方一般带同样的 title；
          // 没带就如实回 null —— 回执只说本次调用说了什么，不替既有任务编标题）。
          data: assignmentReceipt(existing, readCharacterWorldState(host, existing.characterId), origin, true, title,
            timeoutWarningFor(existing), explicitInstance, null,
            runReceipt === null ? null : runReceiptProjection(runReceipt), targetReceipt),
        });
      }
    }

    // 幂等重放没命中 ⇒ 续接单的解析失败在此拒收（零副作用：不建单、不建工作区、不占角色）。
    // why 抛在这里（重放之后）：重放命中时直接返回**首次**那条单 —— 哪怕源任务的登记条目
    //   后来被回收了（WIP 解析不出来），重放也不该把调用方挡在门外。
    if (continueFailure !== null) throw continueFailure;

    // ── mission_id 存在性校验（@since v3.8 / task_143）：**先验后派**，零副作用 ──
    // why 必须先验：mission_id 是**引用型入参**，此前是裸通道 —— 手滑一位（mission_R1_ID）
    //   照收照跑，任务真执行、产出可取，但终态回报无处可落（编组永远等不到回报），
    //   且全程零信号（评估报告 r4 P1：假 id 照收 / 回执回显 / 回报静默蒸发）。
    // why 判据是**查**出来的不是算出来的：不在名册里就是不存在（与 mission_cancel 的 unknown 拒绝同口径）。
    // why 放在派单命令**之前**：拒收时一条单都不建、一次 CLI 都不起（零副作用铁律）。
    if (missionId !== null) {
      const missions = state.missions ?? [];
      const mission = missions.find((item) => item.id === missionId);
      if (!mission) {
        throw new McpToolError('mission_not_found', `编组任务「${missionId}」不存在`, {
          retryable: false,
          hint:
            'mission_id 必须来自 stratix_mission_create 的回执（或 stratix_world_snapshot 的 missions 列表）：先用 mission_create 建一条，或用 snapshot 查真实 id 后重试',
        });
      }
      // ── pending 编组任务的挂载闸（mission_1796755167290_8，治理口径 B）──
      //   phase=pending（建单时给了名单、还没 stratix_mission_confirm）的编组任务**不可**
      //   被 `stratix_task_assign` 挂 mission_id：任务真跑完 completed 时，相位机没有
      //   pending ← 任务回报 的迁移边，回报无处可落 ⇒ 板上永远停在 pending（2026-12-09 事故）。
      //   why 拒收码是 illegal_transition 不是 mission_not_found：编组任务**存在**，是
      //   「这一步本来就不该做」（先 confirm 接单开工，再挂 mission_id 派单）——
      //   与 mission_terminal / illegal_transition 的分档说法同一口径。
      //   why 仍受理不带 mission_id 的普通派发：那是普通任务，与编组回报链路无关（行为逐字不变）。
      //   判据只有一份：mission-blocks-task-mount（@stratix-rts/task-engine），工具侧不另写相位判定。
      // ── 终态编组任务的挂载闸（task_1797877176498_81，方案①：拒收）──
      //   事故（task_1797861844521_48，2026-12-21）：phase=cancelled 的**终态**编组任务
      //   （mission_1797861351400_68，22:37 因 t44 aborted 被连坐取消）在 22:45 仍被受理挂载
      //   —— 任务真跑完 completed 时，相位机没有终态 ← 任务回报 的迁移边（settle 只认 running），
      //   且 appendMissionCheckpoint 对终态拒写 ⇒ 回报连检查点都留不下：交付或成孤儿，
      //   收割要手工补账。方案②（要求显式 stratix_mission_reopen）不取：相位机没有
      //   终态 → 非终态的既有迁移边（applyMissionAction 对终态一律 reject，「终态历史不改写」
      //   是 core 铁律），reopen 工具对终态的既有口径也是 mission_terminal + 「要继续就新建」。
      //   why 拒收码是 mission_terminal 不是 illegal_transition：与 stratix_mission_reopen /
      //   halt / cancel / complete 对终态的既有拒绝码同一口径（终态不改写历史）；
      //   done / cancelled 各给一档细分 reason（details.reason），人话文案带终态相位。
      //   why 仍受理不带 mission_id 的普通派发：那是普通任务，与编组回报链路无关（行为逐字不变）。
      //   判据只有一份：missionTerminalMountRejection（@stratix-rts/task-engine），工具侧不另写相位判定。
      const terminalMountRejection = missionTerminalMountRejection(mission.phase);
      if (terminalMountRejection !== null) {
        // 终态时间：MissionView 没有终态时间戳字段（相位机不记终态时间）——
        //   如实给「最近一条检查点」的时间与原文当线索：检查点对终态拒写（appendMissionCheckpoint
        //   终态 reject），最后一条必落在终态**之前** —— 它不是终态时刻本身，
        //   是「这个编组任务最后一次留下痕迹是什么时候」的可查事实，绝不冒充终态时间。
        const checkpoints = mission.checkpoints ?? [];
        const lastCheckpoint = checkpoints[checkpoints.length - 1] ?? null;
        throw new McpToolError(
          'mission_terminal',
          `编组任务「${missionId}」已终态（${terminalMountRejection.label}），不能挂载带 mission_id 的角色任务` +
            ` —— 任务终态回报无处可落（终态没有回报的迁移边，检查点也对终态拒写）` +
            (lastCheckpoint
              ? `；最近留痕：${lastCheckpoint.note}（${new Date(lastCheckpoint.at).toISOString()}，终态前的最后一条检查点，非终态时刻）`
              : ''),
          {
            retryable: false,
            hint: terminalMountRejection.hint,
            details: {
              reason: terminalMountRejection.code,
              missionId,
              missionPhase: mission.phase,
              ...(lastCheckpoint
                ? {
                    missionPhaseLastCheckpoint: {
                      at: lastCheckpoint.at,
                      note: lastCheckpoint.note,
                    },
                  }
                : {}),
            },
          },
        );
      }
      if (missionBlocksTaskMount(mission.phase)) {
        throw new McpToolError(
          'illegal_transition',
          `编组任务「${missionId}」还在待确认（pending）相位：先 stratix_mission_confirm 接单开工，` +
            '才能往它上面挂带 mission_id 的角色任务',
          {
            retryable: false,
            hint: '对这条 mission_id 调 stratix_mission_confirm（accept）后重派；确认即开工（pending → confirmed → running）',
            details: {
              reason: 'mission_pending_not_confirmed',
              missionId,
              missionPhase: mission.phase,
            },
          },
        );
      }
      // 预检判的 brief = 世界态 ⊕ 元数据账本里的 brief 覆盖（@since task_1797386391433_32）：
      //   stratix_mission_update 改过的那几段在账本里 —— 预检必须判**改过之后**的 brief，
      //   否则「改完再派」这条路走不通（判的还是建单时的旧正文）。
      const effectiveBrief = mergeMissionBrief(
        mission.brief,
        readMissionMetadataLedger(host).missions[mission.id]?.brief,
      );
      // 合同↔验收一致性预检（brief 三段是「交付要求」的一部分）：**排在交付物写范围
      //   预检之前** —— autoExtendAllowedPaths 并进来的路径要能顺带满足交付物落点。
      //   why brief 三段都进（requirements / acceptance / deliverables）：需求段点名
      //   的改动面、验收段点名的零残留口径、交付段点名的落点，三者都是「必须动」的线索
      //   （实证 mission_1797708716575_2：需求段点名 runtime dsh.ts ⇒ 合同却把该文件
      //   列进 forbiddenPaths ⇒ 合同自相矛盾）。
      //   why **不取** constraints 段：constraints 是禁止项（红线），不是落点。
      runContractAcceptancePrecheck([
        promptRaw,
        effectiveBrief?.requirements ?? '',
        effectiveBrief?.acceptance ?? '',
        effectiveBrief?.deliverables ?? '',
      ]);
      // 读 / 写意图分档（@since task_1797386391433_32）：读语义路径（先读 / 参考 / 术语按 / 遵循 …）
      //   不判写授权；写语义路径照旧判 —— 既有拒单场景一个都不放宽。
      const scope = splitDeliverablePaths(effectiveBrief?.deliverables);
      const uncovered = findUncoveredWritePaths(scope, workspace.delivery?.allowedPaths ?? []);
      if (uncovered.length > 0) {
        // 显式豁免联动（@since task_1798222774585_54 · mission_1798221630061_45 案卷②）：
        //   allowContractMismatch=true ⇒ 本闸从拒派**降级为警告放行**（留痕，不静默）。
        //   why 联动：历史交付路径（上一轮交付清单里的 docs/ 等）常不在本单合同写域内 ——
        //   实证 task_1798192047722_6 第二拒：关单验收单的 brief.deliverables 点名历史
        //   交付路径 docs/MISSION-GOVERNANCE.md ⇒ 只读验收单被硬拒在本闸。
        //   口径与 scripts/stratix-dispatch.py 的 --allow-contract-mismatch 联动同源
        //   （同一段降级 + 同一句留痕；脚本侧那一行见 deliverable_scope_exemption_message）。
        //   只豁免**这一闸**：G2 交付门禁仍按同一份合同判越界（越界文件照样
        //   write_scope_violation）—— 允许派单 ≠ 允许交付。
        if (!allowContractMismatch) {
          throw new McpToolError('invalid_arguments', formatDeliverableScopeViolation(uncovered), {
            retryable: false,
            hint:
              '把漏列的交付文件或其目录前缀补进 allowedPaths，或修正 brief.deliverables 后重试'
              + '（只读参考不算写授权：写成「先读 xxx」这类读语义，或写进 brief 的 readPaths 段）；'
              + '确需明知的漏列放行，显式传 allowContractMismatch=true（本闸降级为警告放行并留痕）',
            details: {
              reason: 'deliverable_scope_violation',
              missionId,
              uncoveredDeliverables: uncovered,
              // 读语义路径**分开记账**：不判写授权，但如实报出来（不是静默丢掉）。
              readDeliverables: [...scope.readPaths],
            },
          });
        }
        deliverableScopeExemption = {
          missionId,
          uncovered,
          readDeliverables: [...scope.readPaths],
        };
      }
      // 交付物 × .gitignore 预检（@since task_1797613062251_3）：**收集即判定** ——
      //   写语义条目在这里就绪，写范围 × .gitignore 的冲突清单（上面已算好）当去重基准
      //   （同处不叠两层警告）；非阻断：命中只告警，不拒派。
      deliverableIgnoreConflicts = findDeliverableIgnoreConflicts(
        [...scope.writePaths],
        process.cwd(),
        gitignoreConflicts.map((finding) => finding.path),
      );
      deliverableIgnoreWarning = deliverableIgnoreConflicts.length > 0
        ? formatDeliverableIgnoreConflictWarning(deliverableIgnoreConflicts)
        : null;
      if (deliverableIgnoreWarning) {
        console.warn(`[Stratix][gateway] ${deliverableIgnoreWarning}`);
      }
    }
    // 不带 mission_id 的普通派发：交付要求只有任务指令本身（brief 三段没有）⇒ 照样跑
    //   一遍合同↔验收一致性预检（已跑过的 mission 路径由 acceptanceGap 判重短路）。
    //   判不出差集 ⇒ 零告警、回执形状不变（与旧版逐字一致）。
    runContractAcceptancePrecheck([promptRaw]);

    // ── 前置守门（与 app 层 guardTaskCharacter 同一份判定口径；app 层出队时仍会再守一次）──
    //   findCharacterRecord（mission_1796650494948_11 R2）：store 里没有时回查在档角色 ——
    //   「在档但被换出活跃副本」与「不存在」分开报；两档都是拒绝，不放宽守门。
    // ★ 路线 B（task_1797315546311_14）：守门读**角色归属副本**那份（按副本取数，缺省沙盒）——
    //   界面切副本 / 退大厅不再把名册读空（2026-12-07 事故正面：派单不再回 unknown_character）。
    //   归属解析口径见 common.resolveCharacterInstance（先认活 store，再认驾驶面那份）。
    //   其余前置判据（幂等键、mission 在档、容量）仍读活 store：它们必须与 core 写路径同一把尺。
    //
    // ★ 写路径参数化（@since task_1797322410195_8 · mission_1797235013353_49）：显式 instance 时
    //   目标副本由**调用方**说了算（缺省那一份仍按角色归属副本解析 —— 既有口径逐字不变）。
    //
    // why 落点校验放在守门**之前**：守门读的是「请求的那本副本」的世界态 ——
    //   角色不在那儿时守门先报 unknown_character（说的是「没这个角色」），
    //   而真相是「这个角色在**别的**副本，你要派错地方了」—— 两件事、两条修法。
    //   先比归属、再守门 ⇒ 报出来的原因与事实一致。
    //
    // why 归属解析用 resolveCharacterInstanceOrNull（查不到就是查不到）：查不到角色时
    //   拿「缺省沙盒」当归属去比，会把 unknown_character 误报成副本不匹配。
    const characterHome = resolveCharacterInstanceOrNull(host, characterId);
    // 落点校验：core 给任务盖的归属是
    //   `target.instanceId !== undefined ? target.instanceId : scopeOf(state.activeInstanceId)`
    //   （src/core/task/manager.ts:458 —— core 契约已够用，本单**不改 core**）。
    //   显式要的副本与角色归属不一致 ⇒ 零副作用拒收：
    //   派下去落在别的副本 = 写路径失真（比拒单糟：单子已经在别的副本跑起来了）。
    if (explicitInstance !== null && characterHome !== null && characterHome !== explicitInstance) {
      throw new McpToolError(
        'invalid_arguments',
        `承接角色「${characterId}」归属副本「${characterHome}」，这次要派到「${explicitInstance}」—— 本次不派单`,
        {
          retryable: false,
          hint:
            '把 instance 改成承接角色真正归属的那本副本，或换一个属于该副本的角色；' +
            '派到别的副本去等于这条单不在你以为的地方跑',
          details: {
            reason: 'character_instance_mismatch',
            requested_instance: explicitInstance,
            character_instance: characterHome,
            character_id: characterId,
          },
        }
      );
    }
    const characterInstance = explicitInstance ?? (characterHome ?? DEFAULT_INSTANCE_ID);
    const drivingState = readWorldState(host, characterInstance);
    guardCharacter(drivingState, characterId, 'assign', host.findCharacterRecord);
    let character = drivingState.characters.find((item) => item.id === characterId);
    let agentKind = character?.agentKind ?? null;
    // ── 承接副本**钉死**（@since task_1798740693928_4 · mission_1798697507419_60）──
    //   这一条就是「这条单落在哪本副本 / 哪份仓」的**唯一事实**：
    //   `character_tasks.instance_id` ⇒ 项目注册表 ⇒ 登记检出（物化根、合并根、血统探针同一份）。
    //   why 必须在**改道之前**钉：按池均衡会把 `character` 换成**另一个**角色（见下），
    //   而后续的 driver 授权 / 物化根 / 合并根都读 `character?.instanceId` ——
    //   改道顺手换副本 = 顺手换仓（world 单改道到沙盒角色 ⇒ 落回主仓 = 落错仓）。
    //   改道只准换**执行体**（谁跑），不准换**副本 / 仓**（在哪跑、落哪个仓）。
    const pinnedInstanceId = explicitInstance ?? (character?.instanceId ?? characterInstance);

    // ── 按池均衡（@since task_1797497594922_5 · mission_1797470205184_134）──
    //   点名单位的**在办深度**（名下未终态的活）到了上限 ⇒ 挪到别的空闲单位：
    //   同编组名单 → 别的通道池（跨池并行铺开）→ 同池内的空闲单位。
    // why 落在这里：派单面是唯一同时看得见「谁压着几条」与「谁闲着」的地方；
    //   执行环只判「这个角色忙不忙」（每角色并发 1），它看不见别的角色 ⇒ 车道闲置它管不了。
    // why 挪了不算副作用：受理的是同一条单，只是落到别的单位；回执里落地的角色即挪后的角色
    //   （回执字段形状不变），另有一行日志留痕（为什么挪、挪给了谁）。
    // why 找不到空闲单位就照旧派：均衡是「别让车道空着」，不是「不许干活」—— 宁可排队也不卡死。
    const balanceLimit = unitQueueLimit();
    // 容量口径提前算一次（受理面与改道拒收面共用同一份判据，@since task_1798051473178_18）：
    //   容量门是比「改道拒收」更靠前的门 —— 两道门都成立时先说容量那条（既有钉子：
    //   真满了 ⇒ task_capacity_exceeded，零改动）。
    const capacityScope = explicitInstance ?? scopeOf(state.activeInstanceId);
    const capacityAlreadyFull = capacityReached(state, capacityScope);

    // pinned-only 闸的依据收集（@since task_1797874799075_76）：均衡面能拿到的任务侧信号只有
    //   mission 关联 —— assign 入参没有 kind / labels / poolHint（inputSchema additionalProperties:false）。
    //   策略没挂（宿主缺省不挂 dispatchPolicy）⇒ 闸不设、挪单行为逐字不变（fail-open）。
    const spreadPolicy = host.dispatchPolicy?.get().policy;
    let spreadMission: MissionSpreadMetadata | undefined;
    const missionRecord = missionId
      ? (drivingState.missions ?? []).find((item) => item.id === missionId)
      : undefined;
    if (missionRecord) {
      spreadMission = {
        labels: missionRecord.labels,
        rosterKinds: missionRosterCharacterIds(drivingState, missionId)
          .map((id) => drivingState.characters.find((item) => item.id === id)?.agentKind ?? null)
          .filter((kind): kind is NonNullable<typeof kind> => kind !== null),
      };
    }
    // 均衡选路的池映射与池序（@since task_1797954818655_45 —— 实证事故 2026-12-22 23:10：
    //   dsh 满载改道按单位 id 码位序选中织素，其 kind（codex）不在任何策略池里且缺凭据，
    //   两轮派单全废）：
    //   ① 池序 = policyPoolOrderOf（labels 按 byKind 命中 → default → 池名码位序垫底，
    //      点名池垫最前）—— 跨池铺开不再按 id 码位序撞大运；
    //   ② 每个角色的池出自**能力画像**（capabilityStore.load().records 的 pool 标注），
    //      经 **core/capability 的共享解析器**（resolveCharacterPools）按**角色**解出来：
    //      角色绑了模型 ⇒ 取「<通道>+<模型>」那条记录的池（**按记录绑池**）；没绑模型 ⇒
    //      回退「同通道取池序最靠前那条记录」的既有折叠。池名与 kind 同名是巧合不是契约
    //      （生产里砌墨 kind=openclaw 落 qwen 池，全靠画像标注）。
    //      why 改成按角色（@since task_1798447289537_53）：按通道折叠会把同通道的所有角色
    //      塞进同一个池（openclaw 被 glm 池占住 ⇒ 千问池表达不出来）。
    //      登记表读不到 / 宿主没挂 capabilityStore ⇒ 没有标注（fail-open：均衡按 kind
    //      当池键的兼容口径跑，行为逐字不变）。
    //   why 这里一次性读：候选裁剪与 chooseSpreadUnit 吃**同一份**映射与**同一份**池序，
    //     两次读之间落盘变化会让同一次派单看到两张表。
    const spreadPoolOrder = spreadPolicy
      ? policyPoolOrderOf({ policy: spreadPolicy, mission: spreadMission })
      : [];
    const capabilityRecords = (() => {
      try {
        return host.capabilityStore?.load().records;
      } catch {
        return undefined; // 登记表读不出 ⇒ 视作没有标注（fail-open，不卡派单）。
      }
    })();
    const characterPools =
      capabilityRecords !== undefined
        ? resolveCharacterPools({
            records: capabilityRecords,
            // 键 = **角色 id**（不是通道种类）：同通道的两个角色可以落在不同的池里。
            characters: (drivingState.characters ?? []).map((item) => ({
              id: item.id,
              agentKind: item.agentKind ?? null,
              model: item.model ?? null,
            })),
            poolOrder: spreadPoolOrder,
          })
        : undefined;
    // 熔断快照**只读一次**（@since mission_1797712759344_10）：按池均衡与后面的熔断前置拒绝
    //   必须看**同一份**窗口 —— 两次读之间时刻会走，剩余冷却对不上号，
    //   派单方看到的「窗口」就不是同一个数（这是「窗口每次都在变」的一半来源）。
    const breakerSnapshot = host.rateLimitSnapshot?.();
    if (balanceLimit !== null) {
      // 均衡面按**副本**读在办深度（@since task_1798051473178_18）——
      //   与容量守门同一把尺（每副本各算各的）：别的副本的任务不占本副本角色的队列。
      const balanceScope = scopeOf(pinnedInstanceId);
      const balanceState: WorldState = {
        ...drivingState,
        tasks: filterInstanceScope(drivingState.tasks ?? [], balanceScope),
      };
      const balanceFacts = unitBalanceFacts(balanceState, characterPools);
      const balanceExcluded: string[] = [];
      const balanceGateExcluded: SpreadExclusion[] = [];
      // ── 改道候选的**副本闸**（@since task_1798740693928_4 · mission_1798697507419_60）──
      //   改道只准换**执行体**（谁跑），不准换**副本 / 仓**（在哪跑、落哪个仓）。
      //   候选角色若不属承接副本 ⇒ 不作候选（挪过去 = 把这条单换到别的仓里跑 = 落错仓）。
      //   判据 = 候选角色**自己声明的归属副本**（core 盖章落库那份口径：角色声明
      //   instance_id ⇒ 任务就跟着那份归属；角色没声明 ⇒ 落库按默认沙盒算）——
      //   所以这里直接按候选角色的声明比，**不**拿承接副本兜底（兜底会把
      //   「没声明归属」的角色误判成同副本 ⇒ 改道过去 ⇒ 落库落到默认沙盒 = 落错仓）。
      //   排除后无候选 ⇒ 走既有 fail-open（留在点名单位 / 按 queue 档排队）—— 不新造错误码。
      const undertakingScope = scopeOf(pinnedInstanceId);
      for (const fact of balanceFacts) {
        if (!fact.runnable || fact.kind === null) continue;
        const candidateCharacter = drivingState.characters.find((item) => item.id === fact.id);
        const candidateScope = scopeOf(candidateCharacter?.instanceId);
        if (candidateScope !== undertakingScope) {
          balanceExcluded.push(fact.id);
          balanceGateExcluded.push({
            id: fact.id,
            reason:
              `cross_instance_candidate：候选角色归属副本「${candidateScope}」≠ 承接副本「${undertakingScope}」`
              + ' —— 改道只换执行体，不换副本 / 不换仓',
          });
          continue;
        }
        // 通道在熔断冷却 ⇒ 挪过去必被守门拒（白派一次）：不作候选。
        if (breakerGateBlock(breakerSnapshot, fact.kind) !== null) {
          balanceExcluded.push(fact.id);
          balanceGateExcluded.push({
            id: fact.id,
            reason: `lane_unhealthy：通道（${fact.kind}）正在熔断冷却 —— 挪过去必被熔断门拒，不作候选`,
          });
          continue;
        }
        // 通道被**显式事故标记**（疑似永久不可用 / 心跳未到期）⇒ 挪过去同样必被受理门拒
        //   （白派一次）：不作候选（@since task_1798051473178_18 —— 2026-12-24 dsh 秒死第三案：
        //   改道落点没有熔断 / 事故检查，撞进明知有秒死事故的车道再烧一案）。
        const incidentReason = incidentLaneReason(breakerSnapshot, fact.kind);
        if (incidentReason !== null) {
          balanceExcluded.push(fact.id);
          balanceGateExcluded.push({ id: fact.id, reason: incidentReason });
          continue;
        }
        // 本次带参考图 ⇒ 只有支持的通道能接（挪过去会被 unsupported_kind 拒）：不作候选。
        if (referenceFiles !== undefined && !REFERENCE_FILE_FLAG_KINDS.includes(fact.kind)) {
          balanceExcluded.push(fact.id);
          continue;
        }
        // 缺凭据的通道挪过去必被凭据门拒（白派一次）：不作候选（@since task_1797954818655_45
        //   —— 实证 2026-12-22 23:10：织素缺 NEWAPI_API_KEY 被均衡选中，受理后直接拒单，
        //   浪费两轮派单。均衡挪单此刻就按**与 3284 行凭据门同一份判据**预筛）。
        const missingEnv = requiredEnvForAssignment(fact.kind).filter((name) => {
          const value = process.env[name];
          return value === undefined || value.length === 0;
        });
        if (missingEnv.length > 0) {
          balanceExcluded.push(fact.id);
          balanceGateExcluded.push({
            id: fact.id,
            reason: `missing_required_env：通道（${fact.kind}）缺凭据环境变量 ${missingEnv.join('、')}，挪过去必被凭据门拒`,
          });
        }
      }
      const pinnedOnlyExcluded = balanceFacts.filter(
        (fact) =>
          fact.id !== characterId &&
          fact.backlog === 0 &&
          fact.runnable &&
          !balanceExcluded.includes(fact.id) &&
          !pinnedOnlyEligibleForSpread({
            kind: fact.kind,
            policy: spreadPolicy,
            mission: spreadMission,
          })
      );
      if (pinnedOnlyExcluded.length > 0) {
        balanceGateExcluded.push(
          ...pinnedOnlyExcluded.map((fact) => ({
            id: fact.id,
            reason: `pinned-only 池（${fact.kind}）未显式点名：owner 配额令（2026-12-13 22:39）只放行钉死该池的任务与按 byKind 命中其评审类的任务`,
          }))
        );
      }
      // 编组名单上的角色 id（units 钉死判定与均衡选路共用**同一份**名单读数 ——
      //   两次读之间落盘变化会让同一次派单看到两张表：@since task_1798051473178_18）。
      const missionRosterIds = missionRosterCharacterIds(drivingState, missionId);
      const spread = chooseSpreadUnit({
        facts: balanceFacts,
        targetId: characterId,
        limit: balanceLimit,
        rosterIds: missionRosterIds,
        excludedIds: balanceExcluded,
        policy: spreadPolicy,
        mission: spreadMission,
        onExcluded: (exclusion) => {
          if (!balanceGateExcluded.some((item) => item.id === exclusion.id)) {
            balanceGateExcluded.push(exclusion);
          }
        },
      });
      // 留痕（@since task_1797874799075_76）：挪与不挪都要写明「闸排除了谁、为什么」——
      //   挪了（选入依据 = spread.reason + 排除依据），没挪成（宁排队的依据）。
      //   标签动态化（@since task_1797954818655_45）：留痕不再只有 pinned-only 闸 ——
      //   熔断 / 参考图 / 缺凭据 / 非策略池的排除走同一份清单，标签按实际来源写
      //   （全部排除都是 pinned-only 闸 ⇒ 旧标签逐字不变，既有日志断言不受扰动）。
      const gateLabel =
        balanceGateExcluded.length > 0 &&
        balanceGateExcluded.every((item) => item.reason.includes('pinned-only'))
          ? 'pinned-only 闸排除'
          : '均衡排除';
      const gateTrace =
        balanceGateExcluded.length > 0
          ? `（${gateLabel}：${balanceGateExcluded
              .map((item) => `${item.id}（${item.reason}）`)
              .join('；')}）`
          : '';
      // 改道授权三档（@since task_1798037696563_18 · mission_1797999789279_35；
      //   缺省档 @since task_1798051473178_18 翻成**拒收**）：
      //   allow_reroute（**必须显式授权**）/ queue（忙则排队不落别的角色）/ reject（忙则显式报错拒绝，**缺省**）。
      const targetFact = balanceFacts.find((fact) => fact.id === characterId);
      // 「忙」的判据只看点名单位自己的在办深度（spreadTargetSaturated —— 单一出处）。
      //   why 不看「有没有候选」：reject 档要的是「忙就报错」—— 哪怕一个候选都没有也该报，
      //   否则「忙但没地方挪」会悄悄退化成 fail-open 照旧派出去（调用方以为自己选了 reject）。
      const targetBusy = spreadTargetSaturated(balanceFacts, characterId, balanceLimit);
      // 编组 units 钉死点名角色？（@since task_1798051473178_18）——
      //   units 是**合同的一部分**（这单必须落在这个单位上）⇒ 改道一律不许，不做 opt-in 例外。
      const unitsPinned = missionRosterIds.includes(characterId);
      // 占用明细（谁占着）：拒收时点名 —— 与在制闸（task_1797942340730_12）同一把尺
      //   （消息带前 10 条、details 带全量）。
      const occupants = targetBusy ? rerouteOccupants(balanceState, characterId) : [];
      const listedOccupants = occupants
        .slice(0, 10)
        .map((item) => `${item.id}（${item.status} / ${item.reason}）`)
        .join('、');
      const rejectByUnits = targetBusy && unitsPinned && reroutePolicy !== 'queue';
      const rejectByDefault = targetBusy && reroutePolicy === 'reject' && !rejectByUnits;
      if (rejectByUnits) {
        pendingRerouteReject = new McpToolError(
          'invalid_arguments',
          `点名角色「${character?.name ?? characterId}」在办已到上限（${balanceLimit}），` +
            '而本条编组任务的 units 钉死了这个角色 —— units 是合同的一部分，改道一律不许' +
            `（本次不派单，零副作用）。占用明细：${listedOccupants}${occupants.length > 10 ? ' 等' : ''}`,
          {
            retryable: true,
            hint:
              '等这条角色手上的活儿收尾再派；或改派到编组名单里另一个未达上限的角色（重新点名 character）。' +
              'units 钉死的角色**不接受任何改道授权**（allow_reroute 也不行）',
            details: {
              reason: 'reroute_blocked_by_mission_units',
              reroute_policy: reroutePolicy,
              requested_character: requestedCharacterId,
              landed_character: null,
              backlog: targetFact?.backlog ?? 0,
              limit: balanceLimit,
              mission_id: missionId,
              occupants,
            },
          }
        );
      } else if (rejectByDefault) {
        pendingRerouteReject = new McpToolError(
          'invalid_arguments',
          `点名角色「${character?.name ?? characterId}」在办已到上限（${balanceLimit}），` +
            '缺省不改道（本次不派单，零副作用）—— 占用明细：' +
            `${listedOccupants}${occupants.length > 10 ? ' 等' : ''}`,
          {
            retryable: true,
            hint:
              '等这条角色手上的活儿收尾再派；或显式传 allow_reroute=true 授权改道' +
              '（落到别的空闲角色；编组 units 钉死该角色时改道仍不许）',
            details: {
              reason: 'reroute_rejected',
              reroute_policy: reroutePolicy,
              requested_character: requestedCharacterId,
              landed_character: null,
              backlog: targetFact?.backlog ?? 0,
              limit: balanceLimit,
              occupants,
            },
          }
        );
      }
      if (pendingRerouteReject !== null) {
        // 缺省拒收已定 ⇒ 不改道也不排队（拒收本身在容量守门之后抛，零副作用）。
      } else if (spread !== null && reroutePolicy === 'queue') {
        // queue 档：忙则排队不落别的角色 —— 宁可在点名角色后面排，也不换人（换人要重新对账上下文）。
        console.warn(
          `[stratix_task_assign] 按池均衡：点名单位「${character?.name ?? characterId}」在办已到上限（${balanceLimit}），` +
            `reroute_policy=queue ⇒ 本单留在点名单位排队（不落别的角色）${gateTrace}`
        );
        rerouteReceipt = {
          requested_character: requestedCharacterId,
          landed_character: requestedCharacterId,
          reroute_reason: 'queue_by_policy',
        };
      } else if (spread !== null) {
        const fromName = character?.name ?? characterId;
        const toFact = balanceFacts.find((fact) => fact.id === spread.to);
        const toName = toFact?.name ?? spread.to;
        console.warn(
          `[stratix_task_assign] 按池均衡：点名单位「${fromName}」在办已到上限（${balanceLimit}），` +
            `本单改落到「${toName}」（${spread.reason}）${gateTrace}`
        );
        characterId = spread.to;
        character = drivingState.characters.find((item) => item.id === characterId);
        agentKind = character?.agentKind ?? null;
        // 回执**第一行**明示落点（@since task_1798051473178_18）：改道是**改合同**的动作 ——
        //   派单方必须第一眼看到「点名 X 已改道到 Y」，而不是在长回执中部翻找
        //   （事故形态：2026-12-24 dsh 秒死第三案）。
        rerouteNotice =
          `点名「${fromName}」已改道到「${toName}」` +
          `（点名单位在办已到上限 ${balanceLimit}；本次经派单方显式授权 allow_reroute）`;
        // 改道回执（@since task_1798037696563_18）：改道发生了就必须**显式回报**三字段 ——
        //   请求的角色 / 实际落到的角色 / 为什么改道。回执里落地的角色本来就是改道后的那个，
        //   但「请求的是谁、为什么换人」此前一个字都没有 —— 调用方只看得到结果，看不到决策。
        rerouteReceipt = {
          requested_character: requestedCharacterId,
          landed_character: spread.to,
          reroute_reason: spread.reason,
        };
      } else if (balanceGateExcluded.length > 0) {
        // 宁排队不越闸：候选被闸清空（或闸减员后无家可归）⇒ 留痕排除依据。
        console.warn(
          `[stratix_task_assign] 按池均衡：点名单位「${character?.name ?? characterId}」在办已到上限（${balanceLimit}），` +
            `${gateTrace} —— 本单宁排队（留在点名单位）：候选全被均衡排除，不硬挪`
        );
      }
    }

    // ── 改道拒收当场抛（@since task_1798051473178_18）──
    //   位置：按池均衡块**之后**、driver / 熔断 / 凭据各闸**之前** ——
    //   拒收是零副作用的（不建单、不起 CLI、不占 driver、不动编组相位）。
    //   why 容量已满时不在这儿抛：容量门更靠前（既有钉子：真满了 ⇒ task_capacity_exceeded）——
    //   两道门都成立时先说容量那条，容量门在后面自己会拒。
    if (pendingRerouteReject !== null && !capacityAlreadyFull) {
      throw pendingRerouteReject;
    }

    // ── 输出预算按池下限（@since task_1797595459003_1 · R3 返修）──
    //   位置：按池均衡**之后**（agentKind 已是落点单位的定稿值 —— 挪了池按新池的下限算）、
    //   dispatchCommand **之前**（生效值落库 ⇒ 受理回执 max_output_events 显示的就是生效值）。
    //   why 只抬显式小预算：全库分布实证（971 条缺省不限 / 128 条默认 10000）误杀面
    //   集中在显式小预算那一撮；「缺省不限」与「0 → 10000」两条既有默认逐字不动。
    const resolvedOutputBudget = resolveOutputEventBudget(maxOutputEvents, agentKind);
    if (
      resolvedOutputBudget.liftedFrom !== null &&
      resolvedOutputBudget.effective !== undefined &&
      agentKind !== null
    ) {
      maxOutputEventsEffective = resolvedOutputBudget.effective;
      console.warn(
        formatOutputEventBudgetLift(characterId, agentKind, resolvedOutputBudget.liftedFrom, resolvedOutputBudget.effective),
      );
    }
    // referenceFiles 能力预检：与 S1 路径校验同属受理前守门，必须先于 dispatchCommand。
    // 不支持的通道明确拒收；绝不让 buildArgs 静默忽略图片，也不把路径改写成文本提示。
    if (referenceFiles !== undefined &&
        (agentKind === null || !REFERENCE_FILE_FLAG_KINDS.includes(agentKind))) {
      throw new McpToolError(
        'unsupported_kind',
        `角色「${character?.name ?? characterId}」绑定的 CLI 通道「${agentKind ?? '未绑定'}」不支持 referenceFiles 图像输入 —— 本次不派单`,
        {
          retryable: false,
          hint: '改用绑定 minimax（mcode）的角色派单，或去掉 referenceFiles；不要把图片路径贴进 prompt 冒充图像输入',
          details: {
            reason: 'reference_files_unsupported',
            agentKind,
            supportedKinds: REFERENCE_FILE_FLAG_KINDS,
            referenceFileCount: referenceFiles.length,
          },
        }
      );
    }
    // driver 作用域 = **角色归属副本**（缺省沙盒）—— 不再跟着界面当前装的那本副本走：
    //   界面切副本 / 退大厅不该把「这个副本的 driver 是不是活跃」的判定改掉（路线 B 的读数分层）。
    //   显式 instance 时 = 那一本副本（写路径参数化：驱动权跟着「这条单要落在哪本」走）。
    // ★ 读**改道前钉住**的那一份（@since task_1798740693928_4）：改道换了执行体，
    //   但承接副本 / 仓**不换** —— 落点副本是合同的一部分，不是改道可以顺手带走的东西。
    const instanceId = pinnedInstanceId;
    const driverRejection = host.drivers?.authorize(instanceId, driver);
    if (driverRejection) {
      throw new McpToolError('driver_not_active', driverRejection, {
        retryable: false,
        hint: `先用 stratix_driver_claim 为项目 ${instanceId} 显式接管 driver=${driver}，或改用当前活跃 driver`,
      });
    }
    // ── 熔断前置拒绝（@since task_1797090875678_1）：通道冷却中 ⇒ 拒收，零副作用 ──
    //   why 必须在**受理前**拦：熔断的真正裁决在 app 层出队时（transport spawn 前那一次
    //   admit）—— 那时任务**已经建了**、编组任务**已经挂上**了：任务秒失败（上游限流）
    //   ⇒ 零改动即终态 ⇒ 父编组任务被连带取消（2026-12-12 事故：两条任务 1ms 内相继
    //   failed，两个父编组任务随后自动取消）。受理前说清楚 = 不建单、不起 CLI、
    //   不动编组任务相位。
    //   判据与 retryAfterMs 都来自熔断器的只读快照（app 层 rateLimitSnapshot()）——
    //   本文件零状态、不另算冷却、不新增熔断判据（口径见 tools/breaker-gate.ts）。
    //   错误码复用 `character_offline`（附录 A 既有码，retryable=true）：语义 = 「这个角色
    //   现在跑不了，等会儿再来」；真实原因（熔断 / 冷却剩余）写进 message 与 details。
    const breakerBlock = breakerGateBlock(breakerSnapshot, character?.agentKind ?? null);
    if (breakerBlock) {
      const seconds = Math.ceil(breakerBlock.retryAfterMs / 1000);
      const limitReason = breakerBlock.rateLimitKind === 'quota_exhausted' ? '上游配额耗尽' : '上游限流';
      // 恢复点给**绝对时刻**（@since mission_1797712759344_10）：拒绝**不改变窗口**，
      //   所以窗口结束前这个时刻一直是同一个数 —— 派单方按它安排重试即可，
      //   不用去追一个每次都在变的「还剩多少秒」。
      const retryAtIso = new Date(breakerBlock.cooldownUntil).toISOString();
      throw new McpToolError(
        'character_offline',
        `角色「${character?.name ?? characterId}」绑定的 CLI 通道「${breakerBlock.channel}」正在熔断（${limitReason}），冷却到 ${retryAtIso}（还剩约 ${seconds} 秒）—— 本次不派单`,
        {
          retryable: true,
          hint: `等冷却结束（details.retryAt 那个时刻；details.retryAfterMs 是它还剩的毫秒）再派单 —— 这次被拒不改变窗口，同一窗口内反复试都是同一个时刻；别换角色绕开 —— 同一配额分组内的通道共用一份配额`,
          details: {
            reason: 'rate_limit_breaker_open',
            channel: breakerBlock.channel,
            kinds: breakerBlock.kinds,
            agentKind: character?.agentKind ?? null,
            retryAfterMs: breakerBlock.retryAfterMs,
            cooldownUntil: breakerBlock.cooldownUntil,
            /** 下次可试时刻（绝对 ms）—— 与 cooldownUntil 同一个数，单独起名是为了让派单方直接照它排重试。 */
            retryAt: breakerBlock.cooldownUntil,
            rateLimitKind: breakerBlock.rateLimitKind,
          },
        }
      );
    }
    // 凭据预检排在既有 referenceFiles / driver / 熔断守门之后，保持那些拒收的错误码与优先级不变。
    const requiredEnv = requiredEnvForAssignment(agentKind);
    const missingEnv = requiredEnv.filter((name) => {
      const value = process.env[name];
      return value === undefined || value.length === 0;
    });
    if (missingEnv.length > 0) {
      throw new McpToolError(
        'invalid_arguments',
        `角色「${character?.name ?? characterId}」绑定的 CLI 通道「${agentKind}」缺少凭据环境变量：${missingEnv.join('、')} —— 本次不派单`,
        {
          retryable: false,
          hint: '在 service 进程环境中配置缺失变量，或通过 systemd LoadCredential 导入后重启服务，再重新派单',
          details: {
            reason: 'missing_required_env',
            agentKind,
            requiredEnv: missingEnv,
          },
        },
      );
    }
    // ── 容量守门（@since task_277）：与 core 的 assignTask **同一把尺子** ──
    // why 口径必须与 core 一致（事故：2026-12-07，重启后 MCP 派单入口全死）：
    //   容量是「**在办任务**」的上限，不是「历史条数」的上限。终态历史由 core 在建单时
    //   腾位子（dropSettledTasks 只丢终态，在办任务一条不丢）；前置守门若把终态历史也算进去，
    //   命令根本发不到 core —— 而开机恢复每次都把世界态装满到上限 ⇒ 每次重启之后
    //   MCP 派单入口都是死的，重启也解不开。
    //   判定积木与 core 逐条同源（scopeOf(state.activeInstanceId) → filterInstanceScope →
    //   dropSettledTasks(scoped, MAX_TASKS - 1) → kept.length >= MAX_TASKS 才算真满了），
    //   「什么算终态」不在这里另写一份（那份定义在 @stratix-rts/task-engine）。
    //   副本口径：上限是**每副本**的 —— 别的副本的任务不占本副本的位子（design §1.4 B4a）。
    //   显式 instance 时按那一本副本计（写路径参数化：容量跟「这条单要落在哪本」走）。
    if (capacityReached(state, capacityScope)) {
      // lane_busy holder（@since task_1798470703170_16 · S3 T3 组 9）：拒收带 occupants —— 谁占着
      //   本副本的执行位（id + 相位，至多 20 条防回执爆炸），人不用再发一遍 list 就知道等谁收尾。
      const scoped = filterInstanceScope(state.tasks ?? [], capacityScope);
      const kept = dropSettledTasks(scoped, MAX_TASKS - 1);
      throw new McpToolError('task_capacity_exceeded', `任务队列已满（上限 ${MAX_TASKS}）`, {
        hint: '等在办任务收尾后重试',
        details: {
          occupants: kept.slice(0, 20).map((task) => ({ id: task.id, status: task.status })),
          occupants_total: kept.length,
        },
      });
    }

    // ── 续 WIP 派单预检（@since task_1797257833770_50）：受理前零副作用拦截「注定越界」的合同 ──
    //   作用域仅限本角色会续用的工作区；他单独立 worktree 不进本单 diff，不由本预检阻断。
    //   why 在分支前置校验**之前**：分支占用的单子本来就要拒，两个都触发时先报 WIP 越界
    //   （排除 WIP 因素后 branch 误占还可能换分支重派 —— 顺序只影响 message，不影响裁决）。
    //   why 是 here 而不是 app 层：合同（allowedPaths / baseRef / branch）是本工具的入参，
    //   app 层拿不到；门禁 G2 的事后判定语义**一字不动**（@stratix-rts/task-engine 同一份
    //   auditTaskWriteScope，这里只读它的结论来拒单，不改它的裁决）。
    //   why 探针缺席 / 抛错 / 判不了时放行：没有 WIP 真相可问的宿主（stdio 等）照旧受理；
    //   探不出来的**后果**由 G2 兜住（越界照样 failed）—— 与分支探针同一纪律：fail-open，
    //   不把派单链打死。交集口径（@since task_1797377409906_4）：只有「触点 ∩ 本单合同」
    //   非空才裁决 —— 交集为空（含纯越界的 docs 触点）⇒ 本段整段静默（回执不带
    //   wipPreflight 键），既有 WIP 与这单要干的活无关时，不该把派单链打死。
    //   废弃跳过（@since task_1797304699299_13）：已宣告废弃的交付留下的工作区不再计入触点 ——
    //   死掉的交付不该永远把下一单挡在预检门外；未标记的照旧计入（既有语义逐字不变）。
    const allowForeign = optionalBoolean(args, 'allowForeign', false);
    let wipPreflight:
      | {
          readonly status: 'covered' | 'allowed_foreign';
          readonly touchedCount: number;
          readonly foreign: readonly string[];
          readonly untrackedCount: number;
          readonly truncated: boolean;
          readonly baseCommit: string | null;
          readonly branch: string | null;
          /** 因「已废弃交付」而被跳过的登记处工作区条数（@since task_1797304699299_13）。 */
          readonly discardedSkipped: number;
        }
      | null = null;
    // 续接单**天然绕开**本预检（@since task_1797841741629_8）：
    //   本预检的判据是「同一 baseCommit 上**压着**未提交/未合并改动」；续接单的基点
    //   **就是**被续任务的那笔 WIP 快照提交 —— 那批改动已经**在基点里**了，不是压在上面。
    //   why 必须显式跳过而不是「碰巧不触发」：同一笔 WIP 被**两单**续接（兄弟单）时，
    //   后一单的探针会把前一单工作区里那批未落盘的改动当成「同基越界触点」拒单
    //   （实证 m36-R5：同基未并分支并集触发 wip_touched_outside_allowed，靠 allowForeign 放行）。
    //   续接单的写范围由**本单合同**自声明（合同外的触点照旧由 G2 事后审计判越界），
    //   本预检在这里没有判据可施 ⇒ 整段跳过（不放宽 G2，也不改本预检的既有语义）。
    if (host.wipTouchedFiles && continueFromTaskId === undefined) {
      let probe: Awaited<ReturnType<NonNullable<McpHost['wipTouchedFiles']>['probe']>> | null = null;
      try {
        // 废弃跳过（@since task_1797304699299_13）：已宣告废弃的交付留下的工作区不再枚举
        //   —— 它们压着的改动是死掉的交付的遗留物，不该继续把下一单挡在预检门外。
        //   账本读不出来 ⇒ 按「没废弃过」处理（fail-open，既有语义逐字不变）。
        const discardedTaskIds = await readDiscardedTaskIds(host);
        probe = await host.wipTouchedFiles.probe({
          baseRef: workspace.baseRef ?? 'HEAD',
          ...(workspace.branch !== undefined ? { branch: workspace.branch } : {}),
          characterId,
          ...(discardedTaskIds.length > 0 ? { discardedTaskIds } : {}),
        });
      } catch {
        probe = null;
      }
      if (probe?.available) {
        // 与 G2 交付审计**同一把尺子**（@stratix-rts/task-engine 的 auditTaskWriteScope）：
        //   violations 仍是「touched 落在合同外（forbidden 命中，或没有任何 allowed 前缀
        //   覆盖）」的全量结论；返回值里的 allowedPaths / forbiddenPaths 是归一化后的
        //   合同前缀 —— 交集判定直接用它们，与 G2 完全同尺，不在本地再归一化一遍。
        const audit = auditTaskWriteScope(probe.touched, {
          allowedPaths: workspace.delivery.allowedPaths ?? [],
          forbiddenPaths: workspace.delivery.forbiddenPaths ?? [],
        });
        // 交集化（@since task_1797377409906_4）：拒单叙事只看「本单合同与既有 WIP 的
        //   交集」。交集 = touched 里落在本单合同前缀之内（allowed/forbidden）的文件
        //   —— 才是这单 worker 接手/碰撞得到的；violations 仍是 auditTaskWriteScope
        //   对全量 touched 的越界结论。骑线混合（交集与越界并存）⇒ 这单要写的路径和
        //   交付不了的路径同时压在同一批 base 上，受理前点名拒掉；纯合同外的触点
        //   （别的单压着的 docs 笔记等）与本单交付零交集，不再构成拒单证据。
        //   foreign 键从此处起语义改为「触点 ∩ 合同」的交集清单（reason 键名不变）。
        const contractTouched = wipContractIntersection(probe.touched, audit);
        const violations = audit.violations ?? [];
        const ridingTheLine = contractTouched.length > 0 && violations.length > 0;
        const foreign = ridingTheLine ? contractTouched : [];
        // 零交集 ⇒ 本预检整段不说话：既不拒、也不警示、也不带 wipPreflight 键
        //   （既有 WIP 与本单合同无关时，行为与回执形状和无 WIP 场景逐字一致）。
        if (ridingTheLine && !allowForeign) {
          throw new McpToolError(
            'invalid_arguments',
            `续 WIP 预检：工作区已压着 ${probe.touched.length} 个文件的未提交/未合并改动，` +
              `与本单合同相交 ${foreign.length} 个（${foreign.slice(0, 5).join('、')}` +
              `${foreign.length > 5 ? ' 等' : ''}），且其中压着落在本单合同外的改动 —— 本次不派单`,
            {
              retryable: false,
              hint:
                '同一批 base 上既压着本单合同要写的路径、又压着合同外的改动 —— 这单接手续写会与越界改动碰撞' +
                '（交付时 G2 判 write_scope_violation）。要么把缺失路径补进 allowedPaths 后重派，' +
                '要么显式传 allowForeign=true 放行 —— 放行只豁免本预检，G2 的事后审计仍按同一份合同判越界；' +
                '要么用 stratix_task_discard_delivery 作废压着改动的交付后重派（completed 与 failed 交付都可走交付作废正门）',
              details: {
                reason: 'wip_touched_outside_allowed',
                baseCommit: probe.baseCommit,
                branch: workspace.branch ?? null,
                touchedCount: probe.touched.length,
                truncated: probe.truncated,
                foreign,
                allowedPaths: workspace.delivery.allowedPaths ?? [],
              },
            }
          );
        }
        if (foreign.length > 0 && allowForeign) {
          // 警示留痕（合同面）：显式放行 ≠ 交付也放行 —— G2 仍会判越界（auditTaskWriteScope 语义未动）。
          console.warn(
            `[Stratix][gateway] 续WIP预检显式放行：本单合同与既有 WIP 相交 ${foreign.length} 个触点` +
              `（${foreign.slice(0, 5).join('、')}${foreign.length > 5 ? ' 等' : ''}），且压着合同外的改动 —— ` +
              '本次派单继续，但交付时 G2 仍按同一份合同判 write_scope_violation'
          );
        }
        // 交集为空 / 全在合同内 ⇒ 本段不说话（回执不带 wipPreflight 键）；
        //   但「有工作区因已废弃交付被跳过」是要说的（跳了几条）—— 回执里如实带出来。
        if (contractTouched.length > 0 || (probe.discardedSkipped ?? 0) > 0) {
          wipPreflight = {
            status: foreign.length > 0 ? 'allowed_foreign' : 'covered',
            touchedCount: probe.touched.length,
            foreign,
            untrackedCount: probe.untracked.length,
            truncated: probe.truncated,
            baseCommit: probe.baseCommit,
            branch: workspace.branch ?? null,
            discardedSkipped: probe.discardedSkipped ?? 0,
          };
        }
      }
    }

    // ── 分支前置校验（@since task_1797096446632_29）：指定分支已存在 ⇒ 零副作用拒收 ──
    //   why 必须在**受理前**拦：工作区创建（`git worktree add -b`）在分支已存在时**必败**
    //   —— 受理后才炸 = 任务秒失败（worker 一步都没跑）+ 编组任务被连带取消
    //   （真机事故 2026-12-12 22:5x：--branch 指向被 R5 工作区占用的分支 ⇒ 任务落 failed，
    //   同编组下**已完成待复核**的任务被连带打成 cancelled）。
    //   R2 判据修正（@since task_1797100435829_3）：**分支已存在 ⇒ 一律拒**（不再看
    //   「目录在不在盘 / 登记处有没有占用行」）—— 创建路径永远 `git worktree add -b <分支> <新路径>`，
    //   从不复用既有分支；旧口径「有可复用工作区就放行」是虚构判据
    //   （真机事故 2026-12-13 02:1x：前置放行 ⇒ 创建相位秒败 ⇒ 任务落 failed）。
    //   why 只查**显式指定**的分支：缺省分支（stratix/<task_id>）按任务号唯一生成，
    //   不会被别人占着 ⇒ 缺省路径的行为逐字不变（本段整段跳过）。
    //   why 探针缺席 / 探针抛错时放行：没有分支真相可问的宿主（stdio 等）照旧受理；
    //   探不出来的**后果**由失败分类码 `workspace_unavailable` 兜住
    //   （任务如实 failed、编组任务不被连带取消）—— 放行是安全的。
    if (workspace.branch && host.branchAvailability) {
      let availability: Awaited<ReturnType<NonNullable<McpHost['branchAvailability']>>> | null = null;
      try {
        availability = await host.branchAvailability({ branch: workspace.branch, characterId });
      } catch {
        availability = null;
      }
      if (availability && !availability.available) {
        throw new McpToolError(
          'invalid_arguments',
          `工作区分支不可用：${availability.reason ?? `分支「${workspace.branch}」已存在`} —— 本次不派单`,
          {
            retryable: false,
            hint:
              '换一个分支名（例如缺省的 stratix/<task_id>），或先回收占用该分支的工作区' +
              '（git branch -D / 回收工作区）再派单：分支已存在时 `git worktree add -b` 必败，' +
              '任务会在工作区创建相位就失败',
            details: {
              reason: 'branch_unavailable',
              branch: workspace.branch,
              exists: availability.exists,
              reusable: availability.reusable,
              occupiedByTaskId: availability.occupiedByTaskId,
            },
          }
        );
      }
    }

    // ── 扇出前成本预估 + 两道闸（@since task_1797908333930_10）──
    //   位置：**派单命令之前**（撞闸 ⇒ 不建单、不起 CLI、不动编组相位 —— 零副作用拒派）。
    //   ① 超扇出闸：单 prompt 扇出的子 agent 数超上限（缺省 5）⇒ 询问 owner；
    //   ② 80% 预算阈值闸：本副本近 N 天累计消耗达预算 80% ⇒ 询问 owner。
    //   两道闸都经**既有询问通道**（副驾事件档案的 question 包）请示 owner；
    //   逃生门 fanout.allow_overrun=true 放行（留痕：warn + 回执 fanout_gate 键）。
    //   why 在容量守门之后、派单之前：账单读数与提问投递都不该在注定被拒的单上花。
    const fanoutOutcome = await runFanoutCostPreflight({
      host,
      prompt,
      instanceId,
      config: fanoutConfig,
      now: Date.now(),
    });

    // ── 派单：只发 core 命令，落库与相位由 core 状态机裁决 ──
    // 差分基准读**活 store**（写后回读也读活 store）：写落在 store 当前装的那本副本里，
    // 差分的前后两端必须读同一处，否则会把「已落地」误报成「未落地」（路线 B 的读数分层：
    // 驾驶面读数按副本，写后核对按落点 —— 见报告考据清单）。
    const before = new Set((host.getWorldState().tasks ?? []).map((task) => task.id));
    // 派单**前**的 Notice 快照：core 的拒收走 Notice（同步落库，回执据此分辨
    //   「命令没人接管」与「core 拒收」—— 两者排查方向完全不同）。
    // 快照是**有界**的：只认这次派单之后新增的 Notice，几分钟前的旧 Notice 不算这次的。
    const noticeIdsBefore = new Set((host.getWorldState().notices ?? []).map((notice) => notice.id));
    host.dispatchCommand({
      type: 'task.assign',
      characterId,
      prompt,
      missionId,
      timeoutMs: requestedTimeout,
      idleTimeoutMs,
      // 受理段窗口（@since task_1798591680085_7）：缺省 undefined ⇒ 命令不带键（零变化钉子）。
      ...(provisionTimeoutMs !== undefined ? { provisionTimeoutMs } : {}),
      maxOutputEvents: maxOutputEventsEffective,
      idempotencyKey,
      driver,
      workspace,
      // 参考图：缺省时**连键都不带**（命令形状与旧版逐字不变 —— 零变化钉子）。
      ...(referenceFiles !== undefined ? { referenceFiles } : {}),
    });

    // 回读核对：命令通道是 fire-and-forget（runtime 不回传结果），只能靠状态差分确认落地。
    const afterState = host.getWorldState();
    const created = (afterState.tasks ?? [])
      .filter((task) => !before.has(task.id) && task.characterId === characterId && task.prompt === prompt)
      .pop();
    if (!created) {
      const rejection = host.drivers?.authorize(instanceId, driver);
      if (rejection) throw new McpToolError('driver_not_active', rejection, { retryable: false });
      // core 拒收的原因如实透出（@since task_272）：本次派单刚产生的 warn Notice 里，
      //   若是「任务指令过长 / 不能为空」这两条，说明**指令本身**被 core 拒了 ——
      //   报 internal_error「本进程没有 core 运行时接管这条命令」会把排查方向带偏
      //   （真因是 prompt 超限，不是运行时没起来；task_267_02 R2 观察）。
      const coreRejection = (afterState.notices ?? []).find(
        (notice) =>
          !noticeIdsBefore.has(notice.id) &&
          notice.level === 'warn' &&
          (notice.text.startsWith('任务指令过长') || notice.text.startsWith('任务指令不能为空'))
      );
      if (coreRejection) {
        throw new McpToolError('invalid_arguments', coreRejection.text, {
          hint: '缩短 prompt（或 title）后重试：需求全文超过 core 的长度上限，core 不建单',
        });
      }
      throw new McpToolError(
        'internal_error',
        '派单未落地：本进程没有 core 运行时接管这条命令',
        { hint: '确认 Stratix 运行时在本进程已启动后再派单' }
      );
    }

    // ── 交付归属台账（@since task_1797970009553_8）──
    //   记下「这条任务挂在哪个编组任务下」—— 未并回清单判「同 mission 链收敛」时，
    //   唯一的归属事实源就是这张台账（工具层读不到任务库的 mission_id 列）。
    //   why 记在派单这一刻：派单是**唯一**知道 mission_id 的入口（core 落库那条路也带 mission_id，
    //   但工具层拿不到落库回执）；派单不记 ⇒ 这条交付永远查不出归属 ⇒ 永远不参与同链收敛。
    //   why 记不上只 warn：旁路记账不该绑架派单主路径（回执与任务本身照旧有效）；
    //     没归属的后果只是「不参与同链收敛」（保持 unmerged，不误标）。
    if (missionId && host.dataDir) {
      try {
        await appendMissionBinding(host.dataDir, {
          taskId: created.id,
          missionId,
          at: Date.now(),
          instanceId,
        });
      } catch (error) {
        console.warn(
          `[stratix_task_assign] 交付归属台账记不上（${created.id}）：`
          + `${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }

    // ── 附加可写仓的基线采集（@since task_1797886639168_12 · m4）──
    //   合同点名了 `workspace.extra_rw_paths` ⇒ 建单**当场**给每个附加仓采一份基线
    //   （HEAD + 当时已脏的路径），落 sidecar（`task-extra-rw/<taskId>.json`）。
    //   why 派单时采：附加仓是**共享检出**（world 仓本来就挂着老脏文件）——
    //     交付时才知道的脏文件分不清是本单留下的还是别人的；只有派单时的快照能当归属的分界线。
    //   另一层：worker 把改动**提交**进附加仓时（m119 的正常用法）交付时工作树是干净的
    //     ⇒ 不看提交面就一个字都看不见（交付失明）。
    //   why 失败不打死派单：基线采不到只是「提交面判不了」（审计据此不判越界），
    //     不是派单本身的错 —— 门禁那侧 fail-open，这里同理（fail-closed 会让派单链被探针拖死）。
    if (host.extraRepoBaseline && workspace.extraRwPaths && workspace.extraRwPaths.length > 0) {
      try {
        await host.extraRepoBaseline({
          taskId: created.id,
          repos: [...workspace.extraRwPaths],
          ...(extraRwScope.length > 0 ? { declarations: [...extraRwScope] } : {}),
        });
      } catch (error) {
        console.warn(
          `[stratix_task_assign] 附加仓基线采集失败（${created.id}）：`
          + `${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }

    // 回执证据（@since task_1797257833770_50）：预检说话时才挂 wipPreflight 键 ——
    //   无探针 / 判不了 / 真没有 WIP 的回执形状与旧版**逐字不变**。
    const receipt = assignmentReceipt(created, readCharacterWorldState(host, created.characterId), origin, false, title,
      timeoutWarningFor(created), explicitInstance, fanoutReceiptSection(fanoutOutcome), null, targetReceipt);
    // 预估落账（与实耗同一本 usage 账 —— 同一事实源）：
    //   落账失败只 warn（旁路记账不该绑架派单主路径；回执里的预估数字仍然有效）。
    appendFanoutEstimate(host, buildEstimateEvent(created.id, fanoutOutcome, Date.now()));
    // 验收命令输出副作用的警告也在回执里点名（@since task_1797515427097_81）：
    //   预检说了话就要在回执里看得见 —— 只打 stderr 的话，调用方从回执看不到
    //   「这条合同跑完会越界」这件事。零命中时**连键都不带**（回执形状逐字不变）。
    const verificationOutputScope =
      verificationOutputWarnings.length > 0
        ? {
            status: 'warned' as const,
            findings: verificationOutputWarnings,
            warning: formatVerificationOutputScopeWarning(verificationOutputWarnings),
          }
        : null;
    // ── 合同↔验收一致性预检的留痕（@since task_1797734010972_71 · mission_1797725381009_5）──
    //   差集非空 ⇒ 带键（findings = 差集逐条点名 + 补合同建议 + 红线冲突）；
    //   差集为空 ⇒ **连键都不带**（回执形状与旧版逐字不变 —— 零干扰）。
    //   auto_extended = 本次是否把建议**自动并进**了合同（开关缺省关）。
    // why 用断言把声明类型读回来：TS 的控制流分析不跟踪「闭包里赋值」的窄化 ——
    //   直接读 acceptanceGap 会被窄成 null（可预检其实跑过了、结果就在变量里）。
    const acceptanceGapForReceipt = acceptanceGap as ContractAcceptanceGap | null;
    const contractAcceptanceConsistency = acceptanceGapForReceipt
      && acceptanceGapForReceipt.uncovered.length > 0
      ? {
          status: 'warned' as const,
          findings: acceptanceGapForReceipt.uncovered,
          forbidden_conflicts: acceptanceGapForReceipt.forbiddenConflicts,
          suggested_allowed_paths: acceptanceGapForReceipt.suggestedAllowedPaths,
          auto_extended: acceptanceExtendedPaths.length > 0,
          ...(acceptanceExtendedPaths.length > 0
            ? { extended_allowed_paths: acceptanceExtendedPaths }
            : {}),
          warning: acceptanceExtendedPaths.length > 0
            ? formatContractAcceptanceAutoExtend(acceptanceGapForReceipt, acceptanceExtendedPaths)
            : formatContractAcceptanceWarning(acceptanceGapForReceipt),
        }
      : null;
    // ── 合同一致性豁免的审计留痕（@since task_1797528857056_6）──
    //   显式豁免放行是「明知合同自相矛盾仍然派单」的决定 ⇒ 事后要能核对
    //   「谁、何时、豁免了哪几条越界路径」：台账一行（append-only）+ 回执键 + console.warn。
    //   why 台账写在**建单之后**：行里要带 taskId（建单前还没有）—— 豁免的决定在受理前
    //   已被预检记住，台账在受理后补齐（谁/何时/路径一条不缺）。
    //   why 警示与台账**同一处**发：留痕与建单是同一件事 —— 受理失败就没有「被豁免的单」，
    //   不该留下一条「放行留痕」却无单可指；受理成功则三件齐（warn + 台账 + 回执键）。
    //   why 台账写失败不把已受理的派单打成失败：留痕降级为一行 warn，回执照旧带全。
    let contractMismatchExemptionReceipt: {
      readonly status: 'allowed_contract_mismatch';
      readonly at: number;
      readonly actor: string;
      readonly origin: string;
      readonly task_id: string;
      readonly paths: readonly string[];
      readonly commands: readonly string[];
      readonly allowed_paths: readonly string[];
      readonly exemption: string;
    } | null = null;
    if (contractMismatchExemption) {
      const at = Date.now();
      const paths = contractMismatchExemption.map((finding) => finding.path);
      const commands = [...new Set(contractMismatchExemption.map((finding) => finding.command))];
      const allowedPaths = contractMismatchExemption[0]?.allowedPaths ?? [];
      console.warn(
        `[Stratix][gateway] ${formatContractMismatchExemption(contractMismatchExemption)}`,
      );
      if (host.dataDir) {
        try {
          await appendContractMismatchExemptionAudit(host.dataDir, {
            kind: 'contract_mismatch_exemption',
            at,
            actor: driver,
            origin,
            taskId: created.id,
            paths,
            commands,
            allowedPaths,
          });
        } catch (error) {
          console.warn(
            `[Stratix][gateway] 合同一致性豁免台账写入失败（留痕降级为日志）：${
              error instanceof Error ? error.message : String(error)
            }`,
          );
        }
      }
      contractMismatchExemptionReceipt = {
        status: 'allowed_contract_mismatch',
        at,
        actor: driver,
        origin,
        task_id: created.id,
        paths,
        commands,
        allowed_paths: allowedPaths,
        exemption: formatContractMismatchExemption(contractMismatchExemption),
      };
    }
    // ── 只读验收声明的留痕（@since task_1798222774585_54）──
    //   显式声明「验收命令本质只读」⇒ 派单合同一致性预检整段跳过 —— 放行也要留痕
    //   （要么拒，要么留痕放行，不做「警告但放行」的半吊子）。
    //   why 与合同一致性豁免台账分账：那一行记的是「明知合同自相矛盾仍然派单」，
    //   这一条记的是「合同面事实声明（验收单只读）」—— 语义不同，不混进同一份台账。
    //   why 留痕在受理后发：与既有豁免同款（受理失败就没有「被放行的单」，
    //   不该留下一条放行留痕却无单可指）—— 行里要带 task_id。
    let verificationReadonlyReceipt: {
      readonly status: 'declared_readonly_verification';
      readonly at: number;
      readonly actor: string;
      readonly origin: string;
      readonly task_id: string;
      readonly commands: readonly string[];
      readonly released_paths: readonly string[];
      readonly exemption: string;
    } | null = null;
    if (verificationReadonly) {
      const at = Date.now();
      const commands = [...(workspace.delivery?.verificationCommands ?? [])];
      const releasedPaths = (readonlyReleasedFindings ?? []).map((finding) => finding.path);
      const exemption = formatVerificationReadonlyExemption();
      console.warn(`[Stratix][gateway] ${exemption}`);
      verificationReadonlyReceipt = {
        status: 'declared_readonly_verification',
        at,
        actor: driver,
        origin,
        task_id: created.id,
        commands,
        released_paths: releasedPaths,
        exemption,
      };
    }
    // ── 交付物写域闸豁免的留痕（@since task_1798222774585_54）──
    //   与合同一致性豁免同款纪律：显式豁免放行是「明知合同漏列仍然派单」的决定 ⇒
    //   事后要能核对「谁、何时、豁免了哪几条漏列交付路径」：console.warn + 回执键。
    //   why 不落台账：台账的 kind 是**闭集字面量**（contract-mismatch-audit.ts 的
    //   'contract_mismatch_exemption'），新增一类豁免要改那个文件 —— 不在本单写域内；
    //   本单先以「回执键 + console.warn」留痕（可查、可对账），台账面留待同口径扩展。
    let deliverableScopeExemptionReceipt: {
      readonly status: 'allowed_deliverable_scope_mismatch';
      readonly at: number;
      readonly actor: string;
      readonly origin: string;
      readonly task_id: string;
      readonly mission_id: string;
      readonly paths: readonly string[];
      readonly read_deliverables: readonly string[];
      readonly allowed_paths: readonly string[];
      readonly exemption: string;
    } | null = null;
    if (deliverableScopeExemption) {
      const at = Date.now();
      const exemption = formatDeliverableScopeExemption(deliverableScopeExemption.uncovered);
      console.warn(`[Stratix][gateway] ${exemption}`);
      deliverableScopeExemptionReceipt = {
        status: 'allowed_deliverable_scope_mismatch',
        at,
        actor: driver,
        origin,
        task_id: created.id,
        mission_id: deliverableScopeExemption.missionId,
        paths: [...deliverableScopeExemption.uncovered],
        read_deliverables: [...deliverableScopeExemption.readDeliverables],
        allowed_paths: [...(workspace.delivery?.allowedPaths ?? [])],
        exemption,
      };
    }
    return toToolResult({
      ok: true,
      data: {
        // 回执**首行**（@since task_1798051473178_18）：改道发生 ⇒ 第一行就点名「点名 X 已改道到 Y」。
        //   why 放最前：改道是改合同的动作 —— 埋在长回执中部 = 派单方看不见（dsh 秒死第三案）。
        ...(rerouteNotice !== null ? { reroute_notice: rerouteNotice } : {}),
        ...receipt,
        // 改道回执（@since task_1798037696563_18）：改道发生（或按 queue 政策明确不挪）时才带这三个字段 ——
        //   没改道时**连键都不带**（回执形状与旧版逐字不变）。
        ...(rerouteReceipt ? rerouteReceipt : {}),
        // reroute_policy 键只在调用方**显式给了**该参数时出现（缺省调用回执形状逐字不变）。
        ...(reroutePolicyExplicit !== undefined && reroutePolicyExplicit !== 'allow_reroute'
          ? { reroute_policy: reroutePolicyExplicit }
          : {}),
        ...(wipPreflight ? { wipPreflight } : {}),
        ...(verificationOutputScope ? { verification_output_scope: verificationOutputScope } : {}),
        ...(gitignoreConflictWarning
          ? {
              gitignore_conflict: {
                status: 'warned' as const,
                findings: gitignoreConflicts,
                warning: gitignoreConflictWarning,
              },
            }
          : {}),
        ...(deliverableIgnoreWarning
          ? {
              deliverable_ignore_conflict: {
                status: 'warned' as const,
                findings: deliverableIgnoreConflicts,
                warning: deliverableIgnoreWarning,
              },
            }
          : {}),
        ...(contractMismatchExemptionReceipt
          ? { contract_mismatch_exemption: contractMismatchExemptionReceipt }
          : {}),
        // 只读验收声明的留痕键（@since task_1798222774585_54）：只在**显式声明**时出现
        //   （缺省调用回执形状逐字不变，零回归）。
        ...(verificationReadonlyReceipt ? { verification_readonly: verificationReadonlyReceipt } : {}),
        // 交付物写域闸豁免的留痕键（@since task_1798222774585_54）：只在**显式豁免放行**时出现
        //   （没豁免就没这闸，回执形状逐字不变）。
        ...(deliverableScopeExemptionReceipt
          ? { deliverable_scope_exemption: deliverableScopeExemptionReceipt }
          : {}),
        // ── 合同↔验收一致性预检的留痕（@since task_1797734010972_71）──
        //   差集非空才带这个键（零差集 ⇒ **连键都不带** —— 回执形状与旧版逐字不变）。
        ...(contractAcceptanceConsistency
          ? { contract_acceptance_consistency: contractAcceptanceConsistency }
          : {}),
      },
    });
  },
};

function taskResults(host: McpHost) {
  if (!host.taskResults) {
    throw new McpToolError('internal_error', '任务结果读口未接入本进程', {
      hint: '需要与 service 同进程的 gateway MCP 端点',
    });
  }
  return host.taskResults;
}

export const taskResultTool: ToolSpec = {
  name: 'stratix_task_result', domain: 'task', verb: 'result', order: 3.1, readOnly: true,
  description: [
    '读取结构化任务结果信封：状态/failureCode、workspace、changes、真实 verification、writeScope/g2 门状态与违规路径、artifacts 和编排依赖；G2 数据来自持久审计，服务重建后仍可读取。',
    '空参调用（不带 task_id，缺省=列表）：按本端点副本列出结果信封（view=active 口径，与 stratix_task_list 同一读口）——',
    '回执带 default_view、tasks[]、next_cursor 与读法提示；要读单条再带 task_id。',
    '排队中的任务（status=queued）额外带排队原因：queueReason（character_busy=角色执行位被占，上一条收尾就自动出队；dependency_not_ready=依赖没满足，要人管；instance_not_ready=这条任务属于本端点没服务的那本副本，要人管；unknown=归因不出来且从未出队、滞留超阈值，没人会来出队它；null=刚排上、暂无可归因的阻塞源），',
    '同时带 blockingTaskId（占着角色执行位的那条任务）、queueWaitMs（自入队起算的已等待毫秒）、missingDependencyIds（缺哪条依赖）、missingInstanceId（缺哪本副本）—— 不用再靠猜判断这条任务在等谁。',
    '失败任务另有 postMortem 段（对现场保存提交跑的验尸门禁，与 g2 同形；没跑则为 null）。',
  ].join('\n'),
  // scope_token 入参载体（SAC FIX5 · R3-03 半边）：带作用域令牌的 worker 查结果不再撞 schema 门。
  inputSchema: {
    type: 'object',
    properties: {
      task_id: {
        type: 'string',
        minLength: 1,
        description:
          '任务 id；缺省（不带 task_id）= 按本端点副本列出结果信封（缺省=列表）；带 scope_token / Authorization: Bearer 时可省 —— 那是「能从上下文推导」的字段。',
      },
      scope_token: SCOPE_TOKEN_ARG_PROPERTY,
    },
    required: [],
    additionalProperties: false,
  },
  errors: ['invalid_arguments', 'task_not_found', 'internal_error'],
  handler: async (args, host) => {
    // 空参缺省分支（task_1798504449100_56 · S8）：不带任务键 = 列出结果信封（按本端点副本收窄、
    //   view=active 口径与 stratix_task_list 一致），不是报参数缺失 —— 「缺省=列表」。
    //   显式给了任务键才走单条读口；带了任务键但值为空（trim 后空串）仍按入参不合法拒收。
    if (args.task_id === undefined && args.taskId === undefined) {
      const page: TaskResultListPage = await taskResults(host).list({
        view: 'active',
        limit: 20,
        instanceId: scopeOf(host.getWorldState().activeInstanceId),
      });
      return toToolResult({
        ok: true,
        data: {
          default_view: 'active',
          tasks: page.tasks,
          next_cursor: page.nextCursor,
          poll: {
            tool: 'stratix_task_result',
            args: { task_id: page.tasks[0]?.taskId ?? null },
          },
          hint: '不带 task_id 的 stratix_task_result = 按本端点副本列出结果信封（view=active 口径）；要读单条就带 task_id。',
        },
      });
    }
    const taskId = requireString(args, 'task_id');
    const result = await taskResults(host).get(taskId);
    if (!result) throw new McpToolError('task_not_found', `任务「${taskId}」不存在`);
    return toToolResult({ ok: true, data: result });
  },
};

/**
 * 任务批量读口（账本口径）。
 *
 *   `stratix_task_list` 直读账本（`character_tasks` 表）；`stratix_task_status` 先读世界态，
 *   未命中再按 id 回读同一账本；`stratix_task_cancel` 仍只处理本副本世界态里的在办任务。
 *   在办行不在世界态时由 `findTaskForRead` 按需收编，保证它能被继续执行或取消；
 *   终态与其它副本的行不装载，status 以 `from_store=false` 投影库行。
 *
 *   列表缺省按本端点副本收窄（大厅态 = 默认沙盒）；显式 `instance` 可读其它副本。
 *   `data.read_scope` 分别说明 status 能否按 id 读取、cancel 能否在本端点收尾，
 *   不把「可读」误写成「可取消」。
 */
export const taskListTool: ToolSpec = {
  name: 'stratix_task_list', domain: 'task', verb: 'list', order: 3.2, readOnly: true,
  description: [
    '按 view=active|done|failed|aggregate 与可选 instance 读取批量结果信封；next_cursor 非空时原样传入继续翻页。',
    '副本口径：缺省只读**本端点服务的那本副本**（= 当前活跃副本；大厅态 = 默认沙盒）—— 与 stratix_task_cancel 同一本副本、同一批在办条目；',
    '要读别的副本就显式传 instance（status 可按 id 回库读取；cancel 仍只收本端点在办条目，收尾去那本副本的端点）。',
    '排队中的条目（status=queued）带排队原因：queueReason（character_busy=角色执行位被占，会自动出队；dependency_not_ready=依赖没满足；instance_not_ready=副本未进入；unknown=没人会来出队它）、blockingTaskId（占着执行位的那条任务）、queueWaitMs（已等待毫秒）、missingDependencyIds / missingInstanceId（缺什么）—— 不用猜这条在等谁。',
    '口径回执：data.read_scope 给出本次实际生效的副本与本端点能不能查 / 收这些条目；完整结果用 stratix_task_result。',
    'view=aggregate（跨实例聚合视图，@since task_1797322410195_8）：**一次看全部项目副本**的任务面 —— 按实例分组给在办（running / awaiting_approval）、就绪（queued）、终态（completed / failed / cancelled）三档计数，每本副本再带至多 5 条在办 / 就绪任务的摘要（task_id / 角色 / 状态 / 标题 / 编组 id / 起止时刻），末尾给一份合计。给 instance 则只看那一本（totals 随之只算那一本）；给 driver 则只数该来源发起的任务。aggregate 视图不翻页（cursor 不适用 —— 它不是一页信封，是一张分组表；明细走 view=active/done/failed + instance）。',
  ].join('\n'),
  inputSchema: {
    type: 'object', properties: {
      view: { type: 'string', enum: ['active', 'done', 'failed', 'aggregate'], default: 'active' },
      instance: { type: 'string' }, cursor: { type: 'string' },
      project: {
        type: 'string',
        description:
          '可选：只读这个**项目**（Project）的条目（规范口径；project_id）。给 project 等于按项目过滤 —— ' +
          '项目是规范名，instance 只是迁移期的内部兼容别名（旧 wsp_ 前缀自动映射到项目 stratix）。',
      },
      driver: { type: 'string', description: '可选：只读指定来源发起的任务。' },
      paused_on: {
        type: 'string',
        enum: ['approval', 'question'],
        description:
          "可选：只读停在某处的在办条目（仅 view=active 生效）—— 'approval' = 等人批准（awaiting_approval）；'question' = 挂着阻塞提问（等人回答，pipeline.stage=needs_copilot）。给两组都关心的过滤时按缺省翻页后逐条判断。",
      },
      limit: { type: 'integer', minimum: 1, maximum: 100, default: 20 },
    }, additionalProperties: false,
  },
  errors: ['invalid_arguments', 'internal_error'],
  handler: async (args, host) => {
    const view = optionalString(args, 'view') ?? 'active';
    if (view !== 'active' && view !== 'done' && view !== 'failed' && view !== 'aggregate') {
      throw new McpToolError('invalid_arguments', 'view 只能是 active / done / failed / aggregate');
    }
    const limit = optionalInteger(args, 'limit', { min: 1, max: 100 }) ?? 20;
    const instanceId = optionalString(args, 'instance');
    // 项目口径（@since task_1797345040499_19）：`project` 是规范名（项目 id），
    //   `instance` 是迁移期的内部兼容别名。两个都给了 ⇒ 必须指向同一个项目，否则拒收
    //   （给两个矛盾的过滤条件 = 读到空集还以为是「没有任务」）。
    const projectId = optionalString(args, 'project');
    const driver = optionalString(args, 'driver');
    // paused_on 过滤（@since task_1798470703170_16 · S3 T3 组 10「list pausedOn」）：只看停在
    //   approval（等人批准）/ question（挂着阻塞提问）的在办条目 —— 只在 view=active 生效。
    const pausedOn = optionalEnum(args, 'paused_on', ['approval', 'question'] as const);
    const cursor = optionalString(args, 'cursor');
    // 本端点服务的那本副本（大厅态 ⇒ 默认沙盒）—— 与收编（adoptResidualTask）同一套归一口径。
    const endpointScope = scopeOf(host.getWorldState().activeInstanceId);
    // 缺省按本端点的副本收窄；显式传了 instance 就按调用方要的读（那本副本的条目本端点管不了，
    //   下面的 read_scope 如实标出来）。
    // 项目口径（@since task_1797345040499_19）：`project` 是规范名（项目 id），
    //   `instance` 是迁移期的内部兼容别名。给 project ⇒ 读那一**项目**的条目
    //   （读库那一侧用它的兼容别名实例 id —— 新项目 id 本身就是实例 id）。
    //   两个都给了却指向不同项目 ⇒ 零副作用拒收（矛盾过滤条件读出来会是空集，
    //   副驾会误判成「那个项目没有任务」）。
    if (projectId !== undefined && instanceId !== undefined
        && canonicalProjectId(projectId) !== canonicalProjectId(instanceId)) {
      throw new McpToolError('invalid_arguments',
        `project「${projectId}」与 instance「${instanceId}」指向的不是同一个项目`, {
          hint: 'project 是规范名、instance 是兼容别名 —— 两者指向同一项目时只给一个就行',
        });
    }
    const effectiveInstance = projectId !== undefined
      ? canonicalInstanceId(projectId)
      : instanceId ?? endpointScope;
    // ── 跨实例聚合视图（@since task_1797322410195_8）：一次看全部副本 ──
    //   why 单独一条路：其余三个 view 读的是「一页信封」（单副本 + keyset 翻页），
    //   聚合视图是「一张按副本分组的表」—— 形状与翻页语义都不同，塞进同一份分页协议会拧巴。
    if (view === 'aggregate') {
      if (cursor !== undefined) {
        throw new McpToolError('invalid_arguments', 'view=aggregate 不支持 cursor', {
          hint: '聚合视图是一张分组表（不翻页）；要明细用 view=active / done / failed + instance + cursor',
        });
      }
      const aggregate = host.taskResults?.aggregate;
      if (!aggregate) {
        throw new McpToolError('internal_error', '本进程没有跨副本聚合读口', {
          hint: '聚合视图需要与 service 同进程的 /mcp 端点（有任务库读口）；换端点重试',
        });
      }
      const snapshot = await aggregate({
        limit,
        ...(driver ? { driver } : {}),
      });
      const instances = instanceId === undefined && projectId === undefined
        ? snapshot.instances
        : snapshot.instances.filter((item) => (
            projectId !== undefined
              ? canonicalProjectId(item.instanceId) === canonicalProjectId(projectId)
              : item.instanceId === scopeOf(instanceId)
          ));
      // 项目维度聚合（@since task_1797345040499_19）：`instances` 段按**实例别名**分组（兼容期口径，逐字不变），
      //   `projects` 段按**项目**归并 —— 一个项目一个分组，组内列出它的实例别名与合并后的计数。
      //   why 两段都在：副驾要按项目看（规范口径），老调用方仍按实例看（兼容口径不破坏）。
      const projects = aggregateByProject(instances);
      return toToolResult({
        ok: true,
        data: {
          view: 'aggregate',
          projects: projects.map((item) => ({
            project_id: item.projectId,
            instance_ids: [...item.instanceIds],
            in_flight: item.inFlight,
            ready: item.ready,
            terminal: item.terminal,
            tasks: item.tasks.map((task) => ({
              task_id: task.taskId,
              character_id: task.characterId,
              status: task.status,
              mission_id: task.missionId,
              title: task.title,
              created_at: task.createdAt,
              started_at: task.startedAt,
              ended_at: task.endedAt,
            })),
          })),
          project_totals: {
            projects: projects.length,
            in_flight: projects.reduce((sum, item) => sum + item.inFlight, 0),
            ready: projects.reduce((sum, item) => sum + item.ready, 0),
            terminal: projects.reduce((sum, item) => sum + item.terminal, 0),
          },
          instances: instances.map((item) => ({
            instance_id: item.instanceId,
            title: item.title,
            in_flight: item.inFlight,
            ready: item.ready,
            terminal: item.terminal,
            tasks: item.tasks.map((task) => ({
              task_id: task.taskId,
              character_id: task.characterId,
              status: task.status,
              mission_id: task.missionId,
              title: task.title,
              created_at: task.createdAt,
              started_at: task.startedAt,
              ended_at: task.endedAt,
            })),
          })),
          totals: {
            instances: instances.length,
            in_flight: instances.reduce((sum, item) => sum + item.inFlight, 0),
            ready: instances.reduce((sum, item) => sum + item.ready, 0),
            terminal: instances.reduce((sum, item) => sum + item.terminal, 0),
          },
          read_scope: {
            // 聚合视图是**跨副本**的 ⇒ 这一格是 null（没有「本次读的那本副本」）。
            instance: null,
            status_reachable: host.taskResults !== undefined,
            cancel_reachable: false,
          },
        },
      });
    }
    try {
      const page: TaskResultListPage = await taskResults(host).list({
        view, limit,
        instanceId: effectiveInstance,
        ...(driver ? { driver } : {}),
        ...(cursor ? { cursor } : {}),
      });
      // 口径说明（不静默）：status 先查世界态、未命中再按 id 回库；cancel 仍只管本副本的在办条目。
      const statusReadable = host.taskResults !== undefined;
      const cancelReachable = view === 'active'
        && effectiveInstance === endpointScope
        && host.adoptResidualTask !== undefined;
      // paused_on 过滤（@since task_1798470703170_16 · S3 T3 组 10）：在**信封页**上过滤（读库
      //   分页不动 —— 判据住在信封投影里，库行没有这个投影）。过滤后会不满一页（如实，
      //   next_cursor 照旧可用：把过滤条件带上继续翻就是）。命中条目的投影加 paused_on 键
      //   （机器事实：approval / question），工具层加键，信封投影一字不动。
      const filteredTasks = pausedOn === undefined || view !== 'active'
        ? page.tasks
        : page.tasks.filter((item) => pausedOnOfEnvelope(item) === pausedOn);
      const projectedTasks = pausedOn === undefined
        ? page.tasks
        : filteredTasks.map((item) => ({ ...item, paused_on: pausedOnOfEnvelope(item) }));
      return toToolResult({
        ok: true,
        data: {
          tasks: projectedTasks,
          next_cursor: page.nextCursor,
          read_scope: {
            instance: effectiveInstance,
            status_reachable: statusReadable,
            cancel_reachable: cancelReachable,
          },
        },
      });
    } catch (error) {
      if (error instanceof Error && error.message === 'bad cursor') {
        throw new McpToolError('invalid_arguments', 'cursor 无效或与当前 view/instance/driver 不匹配');
      }
      throw error;
    }
  },
};

export const taskWaitTool: ToolSpec = {
  name: 'stratix_task_wait', domain: 'task', verb: 'wait', order: 3.3, readOnly: true,
  description: '长等待一条任务到 completed/failed/cancelled，终态立即返回完整结果信封，调用方无需手写轮询。timeout 为毫秒（0..60000，缺省30000）；超时返回 timed_out=true 与当时真实相位。',
  inputSchema: {
    type: 'object', properties: {
      task_id: { type: 'string' },
      timeout: { type: 'integer', minimum: 0, maximum: 60000, default: 30000 },
    }, required: ['task_id'], additionalProperties: false,
  },
  errors: ['invalid_arguments', 'task_not_found', 'internal_error'],
  handler: async (args, host) => {
    const taskId = requireString(args, 'task_id');
    const timeout = optionalInteger(args, 'timeout', { min: 0, max: 60000 }) ?? 30000;
    const waited: TaskWaitResult | null = await taskResults(host).wait(taskId, timeout);
    if (!waited) throw new McpToolError('task_not_found', `任务「${taskId}」不存在`);
    return toToolResult({ ok: true, data: { ...waited.result, timed_out: waited.timedOut } });
  },
};

/**
 * 在世界态里找一条任务；**世界态里没有**且宿主带收编口 ⇒ 从账本把这条**残单**收编进来再找一次。
 *
 * ★ 为什么需要这一步（@since task_1797086285215_18，真机事故 mission_1797072108265_46）：
 *   `stratix_task_list` 直读账本（`character_tasks` 表），而 `stratix_task_status` /
 *   `stratix_task_cancel` / `stratix_world_snapshot` 读的是**世界态**。service 开机是**大厅态**
 *   （任务不进内存态 —— 进副本才读库）⇒ 重启前排队的行留在账本里、**不在**世界态里
 *   ⇒ 三口径不一致：list 看得见、status / cancel 报 task_not_found、world_snapshot 里没有。
 *   那条行从此**既占列表又不可操作**（没人能认领、没人能撤）。
 *
 *   收编（adopt）把这一行**装进世界态**：它于是是一条**真的在办**的任务 ——
 *   查得到、停得掉、撤得掉（撤掉后账本那一行落 cancelled ⇒ 离开在办列表）。
 *   收编**不改账本**（只回填内存态），所以「查一条单」不产生任何持久副作用。
 *
 *   why 不在**开机**时水合：开机水合会打破被三处单测钉死的大厅态铁律
 *   （「开机这一拍交还 0 条」—— 装进去的派单活会被 `requeueOnBoot()` 交给任务泵当场开跑）。
 *   ⇒ 收编只发生在**有人问**的时候（按需），不改变开机行为。
 *
 * 边界：宿主没挂收编口（stdio 等无账本通路）⇒ 只认世界态（旧口径逐字不变）。
 */
export function findTaskForRead(host: McpHost, taskId: string): CharacterTask | undefined {
  const present = (host.getWorldState().tasks ?? []).find((task) => task.id === taskId);
  if (present) return present;
  if (!host.adoptResidualTask) return undefined;
  const outcome = host.adoptResidualTask(taskId);
  if (outcome.reason !== 'adopted' && outcome.reason !== 'already_present') return undefined;
  // 收编是同步写世界态 ⇒ 重读一次世界态拿**权威**那份（工具层不拿端口回执里的副本当真相）。
  return (host.getWorldState().tasks ?? []).find((task) => task.id === taskId) ?? outcome.task;
}

/** 读库兜底：终态或不可收编的 id 回读 SQLite 的 character_tasks 同一行（不改写、不装载任务）。
 * @since task_1798458602204_9（S3 T1）：从私有改 export —— `task.get`（tools/task-s3.ts）复用同一份库行读口。 */
export function findPersistedTaskForRead(host: McpHost, taskId: string): PersistedTaskRecord | null {
  if (!host.taskResults) return null;
  try {
    const db = getDatabase().getDatabase() as unknown as SqliteDatabaseLike;
    return loadTaskById(db, taskId);
  } catch (error) {
    throw new McpToolError('internal_error', `任务「${taskId}」的持久化记录读取失败`, {
      hint: error instanceof Error ? error.message : String(error),
    });
  }
}
/**
 * **run 回执的对外投影**（@since task_1797970004686_6 · Agent 兼容 S4 读面接线）——
 *   一条任务**当前这一轮**的受理事实：runId（当前轮）/ firstRunId（首次派发那一轮）+
 *   受理 / 完成两态 + 观测到的 seq 跨度。
 *
 * why 投影成 snake_case：MCP 数据面的键名口径（`task_id` / `created_at` / `output_activity`…）。
 * why 单独一段而不是把字段摊平进任务详情：回执是**这一轮**的事实，任务相位是**这条任务**的事实 ——
 *   两者的生命周期不同（一条任务可以有多轮；摊平会让人分不清「相位」与「这一轮的受理事实」）。
 */
interface RunReceiptProjection {
  readonly run_id: string;
  readonly first_run_id: string;
  readonly state: TaskRunState;
  readonly kind: string;
  readonly seq_max: number;
  readonly event_count: number;
  readonly accepted_at?: number;
  readonly settled_at?: number;
  readonly updated_at: number;
}

/** 回执 → 对外投影（纯投影：不加工、不补默认值 —— 缺的就是缺的）。 */
function runReceiptProjection(receipt: PersistedTaskRunReceipt): RunReceiptProjection {
  return {
    run_id: receipt.runId,
    first_run_id: receipt.firstRunId,
    state: receipt.state,
    kind: receipt.kind,
    seq_max: receipt.seqMax,
    event_count: receipt.eventCount,
    ...(receipt.acceptedAt !== undefined ? { accepted_at: receipt.acceptedAt } : {}),
    ...(receipt.settledAt !== undefined ? { settled_at: receipt.settledAt } : {}),
    updated_at: receipt.updatedAt,
  };
}

/**
 * 读一条任务的 run 回执（**两腿**）：
 *   ① 进程内腿 —— 宿主挂的 `runReceipt` 读口（app 层 TaskService 的进程内台账）；
 *   ② 跨重启腿 —— 直读 `task_run_receipts` 表（持久层；进程重启后①空，②才有）。
 *
 * 两腿都没有 ⇒ null（如实说「没有」）—— **绝不造一份默认回执**：没跑过 run 的任务，
 *   回执段必须整个缺席（零回退：老任务的回执 / 详情形状逐字不变）。
 */
function readRunReceipt(host: McpHost, taskId: string): PersistedTaskRunReceipt | null {
  const inProcess = host.runReceipt?.(taskId) ?? null;
  if (inProcess !== null) return inProcess;
  return readRunReceiptFromLedger(host, (db) => loadRunReceiptByTaskId(db, taskId));
}

/**
 * 按**幂等派单键**读 run 回执（两腿同上；跨重启那腿按键查 ——
 *   「受理结果未知时查原 run」按幂等键查才是 AGENT-COMPAT §7.6 的口径）。
 */
function readRunReceiptByIdempotencyKey(
  host: McpHost,
  idempotencyKey: string,
): PersistedTaskRunReceipt | null {
  const inProcess = host.runReceiptByIdempotencyKey?.(idempotencyKey) ?? null;
  if (inProcess !== null) return inProcess;
  return readRunReceiptFromLedger(host, (db) => loadRunReceiptByIdempotencyKey(db, idempotencyKey));
}

/**
 * 跨重启腿：直读 `task_run_receipts` 表（DAO 的两个读口，坏行按缺省字段归一、不抛）。
 *
 * why 只在「宿主有账本通路」时回库：回执表与任务账本同库（tasks.sqlite）——
 *   宿主压根没有账本通路（stdio worker 等）⇒ 那张表在它眼里不存在 ⇒ 不必开库
 *   （开库是有副作用的动作：会打开 / 创建数据目录里的库文件）。
 * 读不出来（表还没建 / 库不可用 / 行坏了）⇒ null（如实说「没有回执」），**不打断查询**
 *   （回执是**旁挂**事实 —— 与 DAO 读口同一条纪律）。
 */
function readRunReceiptFromLedger(
  host: McpHost,
  read: (db: SqliteDatabaseLike) => PersistedTaskRunReceipt | null,
): PersistedTaskRunReceipt | null {
  if (!host.taskResults) return null;
  try {
    const db = getDatabase().getDatabase() as unknown as SqliteDatabaseLike;
    return read(db);
  } catch {
    return null;
  }
}

export const taskStatusTool: ToolSpec = {
  name: 'stratix_task_status',
  domain: 'task',
  verb: 'status',
  order: 3,
  description: [
    '读取一条角色任务的当前状态与结果摘要。',
    '空参调用（不带 task_id，缺省=列表）：按本端点副本列出在办状态清单（view=active 口径，与 stratix_task_list 同一读口）——',
    '回执带 default_view、tasks[]（task_id / character / status / failure_code / mission_id / title / 起止时刻）、next_cursor 与读法提示；要查单条再带 task_id。',
    '何时用：派单后查进展；任务回报完成时取结果；不带 task_id 时 = 先看本副本还有哪些在办。',
    '何时不用：只想知道"还有谁在忙" —— 用 stratix_world_snapshot；要取消或停止一条角色任务 —— 用 stratix_task_cancel。',
    '边界：优先读世界态；在办残单沿用既有按需收编，终态或不可收编的 id 再回读 SQLite 的 character_tasks 同一行，库兜底本身不改写、不装载任务。库行命中返回 from_store=false，store 命中返回 true；两处都没有（含 GC 已删除）才回 task_not_found。',
    'include_output=false（缺省）时 output 是摘要（core 侧 CharacterTask.output 本就只存摘要，上限 2000 码点）；',
    'include_output=true 时取 SQLite 里的全文（可能很长，仅在确需原文时用；库里还没有这一条时回落摘要并把',
    'output_truncated 置为 true）。任务处于 awaiting_approval 时额外返回 plan（计划草稿，待用户裁决；此时任务不会自行继续）。',
    '任务死于跨重启对账（failureCode=reconciled_after_restart）且宿主挂了对账判死读口时，额外返回 reconcile_death',
    '（判死回执 details：走的哪条通道、死因码、三方证据摘要、applied/terminal_before_channel 区分「本通道落的库」',
    '与「既有通道已落终态只留痕」）。',
    'pending_questions 恒在（空数组 = 没有待裁决提问）：worker 在执行中问「合同漏了」（写在工作区的',
    'contract-question.json）时实时带出 —— question 提问原文、blocking 是否阻塞、asked_at 提问落盘毫秒时间、',
    'requested_paths 声称漏列的落点；提问被裁决后（改名 .answered 归档）自动回落为空数组。读不干净时',
    '（文件坏 / 超限）额外带一行 pending_questions_warning，提问按无提问处理，查询本身不受影响。',
    'output_activity 恒在（null = 未知）：这条任务最近一次被观测到「还在产出」的时刻 ——',
    'last_output_at（ms 时间戳）。拿它与当前时刻相减即得「多久没产出」；没观测到（本进程没跑过这条',
    '任务的落库观测 / 服务重启后台账清空）⇒ null，如实当未知，不当成 0 或当前时刻。',
    '错误：task_not_found（store 与库行都不存在，含 GC 已删除）/ internal_error（库读失败）。',
  ].join('\n'),
  inputSchema: {
    type: 'object',
    properties: {
      task_id: {
        type: 'string',
        minLength: 1,
        description:
          '任务 id；缺省（不带 task_id）= 按本端点副本列出在办状态清单（缺省=列表）；带 scope_token / Authorization: Bearer 时可省 —— 那是「能从上下文推导」的字段。',
      },
      include_output: {
        type: 'boolean',
        default: false,
        description: 'true = 返回执行结果全文；false = 只回摘要。',
      },
      // scope_token 入参载体（SAC FIX5 · R3-03 半边）：带作用域令牌的 worker 查状态不再撞 schema 门。
      scope_token: SCOPE_TOKEN_ARG_PROPERTY,
    },
    required: [],
    additionalProperties: false,
  },
  errors: ['task_not_found', 'invalid_arguments', 'internal_error'],
  readOnly: true,
  handler: async (args, host) => {
    // 空参缺省分支（task_1798504449100_56 · S8）：不带任务键 = 列出状态信封（按本端点副本收窄、
    //   view=active 口径与 stratix_task_list 一致），不是报参数缺失 —— 「缺省=列表」。
    //   显式给了任务键才走单条读法；带了任务键但值为空（trim 后空串）仍按入参不合法拒收。
    if (args.task_id === undefined && args.taskId === undefined) {
      const page: TaskResultListPage = await taskResults(host).list({
        view: 'active',
        limit: 20,
        instanceId: scopeOf(host.getWorldState().activeInstanceId),
      });
      return toToolResult({
        ok: true,
        data: {
          default_view: 'active',
          tasks: page.tasks.map((item) => ({
            task_id: item.taskId,
            character: { id: item.characterId, name: null },
            status: item.status,
            failureCode: item.failureCode,
            title: item.goalTitle ?? null,
            created_at: item.createdAt ?? null,
            started_at: item.startedAt ?? null,
            ended_at: item.endedAt ?? null,
          })),
          next_cursor: page.nextCursor,
          poll: {
            tool: 'stratix_task_status',
            args: { task_id: page.tasks[0]?.taskId ?? null },
          },
          hint: '不带 task_id 的 stratix_task_status = 按本端点副本列出状态信封（view=active 口径）；要查单条就带 task_id。',
        },
      });
    }
    const taskId = requireString(args, 'task_id');
    const includeOutput = optionalBoolean(args, 'include_output', false);

    const storeTask = findTaskForRead(host, taskId);
    const persistedTask = storeTask ? null : findPersistedTaskForRead(host, taskId);
    const task: CharacterTask | PersistedTaskRecord | undefined = storeTask ?? persistedTask ?? undefined;
    if (!task) {
      throw new McpToolError('task_not_found', `任务「${taskId}」不存在`, {
        hint: '用 stratix_world_snapshot 或 stratix_task_list 确认任务 id',
      });
    }
    const fromStore = storeTask !== undefined;
    // 缺省超时警告（task_1797313713300_6·b）：任务详情与受理回执同一函数、同一结论。
    const timeoutDefaultWarning = timeoutWarningFor(task);
    // 角色名取**角色归属副本**那份读数（路线 B：读数按副本，归属由 common.resolveCharacterInstance 解析）——
    // 界面切副本 / 退大厅不再让回执里的角色名读空（它跟着界面的活 store 走）。
    const state = readCharacterWorldState(host, task.characterId);

    const character = state.characters.find((c) => c.id === task.characterId);
    const summary = !fromStore && task.status === 'completed'
      ? summarizeTaskOutput(task.output)
      : task.output ?? '';

    let output = summary;
    let outputTruncated: boolean;
    if (includeOutput) {
      const full = fromStore
        ? host.readTaskOutput ? await host.readTaskOutput(taskId) : null
        : task.output;
      if (full !== null && full.length > 0) {
        output = full;
        outputTruncated = false;
      } else {
        // 全文不可得（尚未落库 / 库不可用）：回落摘要，并如实标出"这是截断的"。
        output = summary;
        outputTruncated = true;
      }
    } else {
      outputTruncated = countCodePoints(summary) >= MAX_TASK_SUMMARY_LEN;
    }

    // 跨重启对账判死回执（task_1797404420493_35）：宿主挂了只读读口且查到这条任务的
    //   判死回执时才带 —— 让 MCP 侧直接看到「谁被判死、为何、走的哪条既有通道」。
    //   缺口如实：读口缺席 / 查无回执 ⇒ 字段整个不出现（绝不造默认值假装对过账）。
    const reconcileDeath = host.taskReconcileDeaths
      ? ((await host.taskReconcileDeaths(task.id))?.[0] ?? null)
      : null;

    // 未裁决合同提问（@since task_1797841297758_5）：实时读工作区提问文件的现场 ——
    //   worker 在执行中问「合同漏了」时，派单方查单就能看到，不用等任务收尾。
    //   读口缺席（stdio 等宿主）/ 查无工作区登记 ⇒ 按空数组兜底（**恒有**这个键，
    //   消费方 `length === 0` 即「没有待裁决提问」）；读口不炸：异常已折叠在读口内。
    const pendingQuestionsReading = host.pendingContractQuestions
      ? await host.pendingContractQuestions(task.id)
      : null;
    const pendingQuestions = pendingQuestionsReading?.questions ?? [];
    const pendingQuestionsWarning = pendingQuestionsReading?.warning;

    // 任务侧阻塞提问状态位（@since task_1798143989943_23 · 合同提问可见性）：任务记录
    //   （pipeline.stage/question）上的「等人回答」读数 —— pending_questions 是**工作区盘面
    //   文件**的实时读数（泵拾取前也看得见），本位是**任务记录**上的派生位，两条读数对账：
    //   文件已答而位仍挂 = 泵还没拍到清位那一拍。判据只有一份：
    //   @stratix-rts/task-engine 的 pendingBlockingQuestionOfTask（本读口只投影，不另写口径）。
    const blockingQuestion = pendingBlockingQuestionOfTask(task);

    // 输出活动读数（@since task_1797857393388_25）：「这条任务最近一次被观测到还在产出」的时刻 ——
    //   派单方据此能算出**输出冻结了多久**（上游静默挂起时信封尾部会冻结，而 idle 看门狗
    //   被 `api-request` 这类会话事件喂活、硬顶不触发 ⇒ 只有这个读面能让机器看见冻结）。
    //   缺口如实：读口缺席 / 没观测到 ⇒ null（**未知**，绝不拿 0 或当前时刻冒充「对过账」）。
    const outputActivity = host.taskOutputActivity ? host.taskOutputActivity(task.id) : null;

    // run 回执（@since task_1797970004686_6 · Agent 兼容 S4 读面接线）—— 这条任务**跑过 run** 时
    //   如实带回那一轮的受理事实（两腿：进程内台账 → 跨重启的 task_run_receipts 表）。
    //   没跑过 run ⇒ 整个键**缺席**（零回退：没回执的任务详情形状逐字不变）。
    const runReceipt = readRunReceipt(host, task.id);

    return toToolResult({
      ok: true,
      data: {
        task_id: task.id,
        character: {
          id: task.characterId,
          name: character?.name ?? null,
        },
        status: task.status,
        failureCode: taskFailureCode(task),
        from_store: fromStore,
        mission_id: task.missionId ?? null,
        driver: task.driver ?? null,
        // 未显式传 timeout_ms 时才带（b 方案）：与受理回执的 timeout_default_warning 同名同文案。
        ...(timeoutDefaultWarning ? { timeout_default_warning: timeoutDefaultWarning } : {}),
        // 未裁决合同提问（@since task_1797841297758_5）：**恒有**这个键（空数组兜底 ——
        //   读口缺席 / 无提问 / 已回答 / 工作区已回收都落到这里），消费方 `length === 0`
        //   即「没有待裁决提问」，不用判 undefined；warning 读不干净才带，一行人话、
        //   不回显文件内容（内容是 worker 的现场，读口不替它发言）。
        pending_questions: pendingQuestions.map((item) => ({
          question: item.question,
          blocking: item.blocking,
          asked_at: item.askedAt,
          requested_paths: item.requestedPaths,
          ...(item.assumption !== undefined ? { assumption: item.assumption } : {}),
        })),
        ...(pendingQuestionsWarning ? { pending_questions_warning: pendingQuestionsWarning } : {}),
        // 任务侧阻塞提问状态位（@since task_1798143989943_23）：恒有键（null = 位没挂，
        //   不用判 undefined）；挂起时带正文 / 时刻。位 = running + needs_copilot + 非空问题，
        //   判据单一来源是 task-engine 的 pendingBlockingQuestionOfTask（读面只投影）。
        blocked: blockingQuestion !== null,
        pending_question: blockingQuestion
          ? {
              text: blockingQuestion.text,
              ...(blockingQuestion.assumption !== undefined
                ? { assumption: blockingQuestion.assumption }
                : {}),
              asked_at: blockingQuestion.askedAt,
            }
          : null,
        // 输出活动读数（@since task_1797857393388_25）：**恒有**这个键（没观测到 ⇒ null = 未知）。
        //   last_output_at = 最近一次被观测到「运行中 + 有产出」的时刻（ms 时间戳）；
        //   消费方拿它与自己的当前时刻相减即得「多久没产出」。
        //   why null 而不是缺键：compact 投影会把 null 字段丢键（mcp/compact.ts）⇒
        //   线面上「键不存在」与「键为 null」同义；这里在 handler 层面保留 null 以便如实表达未知。
        output_activity: outputActivity
          ? { last_output_at: outputActivity.lastOutputAt }
          : null,
        // run 回执段（@since task_1797970004686_6）：**有回执才出键**（无则整个缺席）。
        ...(runReceipt !== null ? { run_receipt: runReceiptProjection(runReceipt) } : {}),
        created_at: task.createdAt,
        started_at: task.startedAt,
        ended_at: task.endedAt,
        output,
        output_truncated: outputTruncated,
        plan: task.plan ?? null,
        workspace: task.workspace
          ? {
              base_ref: task.workspace.baseRef ?? 'HEAD',
              branch: task.workspace.branch ?? `stratix/${task.id}`,
              retain: task.workspace.retain ?? true,
              allowed_paths: task.workspace.delivery?.allowedPaths ?? null,
              forbidden_paths: task.workspace.delivery?.forbiddenPaths ?? null,
              verification_commands: task.workspace.delivery?.verificationCommands ?? null,
              // 附加可写仓路径（@since task_1797877158370_79）：只在显式声明时带这个键。
              ...(task.workspace.extraRwPaths !== undefined
                ? { extra_rw_paths: [...task.workspace.extraRwPaths] }
                : {}),
            }
          : null,
        poll: {
          tool: 'stratix_task_status',
          args: { task_id: task.id },
        },
        ...(reconcileDeath
          ? { reconcile_death: { ...reconcileDeath.details, reason: reconcileDeath.reason } }
          : {}),
      },
    });
  },
};

/**
 * 评估自循环边界的读口结论（@since task_252 R2）。
 *
 * - `'none'`：读口**明确**回报这条任务没有进行中的自循环 ⇒ 可以继续；
 * - `'running'`：挂着进行中的自循环 ⇒ 必须拒（普通停止不代劳自循环的停止）；
 * - `'unavailable'`：读口缺席 / 读口抛错 / 读不到这条任务的结果信封 ⇒ **无法确认**。
 */
type EvaluationProbe = 'none' | 'running' | 'unavailable';

/**
 * 停止在跑 / 待批准的任务前，先查这条任务有没有挂着**进行中的评估自循环**。
 *
 * why 边界在这里守（@since task_252）：自循环的停止走**既有 evaluation halt**
 *   （POST /api/tasks/:taskId/evaluation/halt）—— 那是另一套状态机（自循环自己的相位、
 *   预算、审计）。普通任务取消**不冒名**：它既不去 halt 自循环，也不该在自循环还活着的时候
 *   把它的父任务打死（那会留下"任务已死、自循环还在跑"的半截现场）。
 *
 * why 读口不可用 ⇒ **fail-closed**（@since task_252 R2 修正首轮口径）：首轮这里"读不到就不拒"
 *   （`get` 抛错 / 读口缺席一律当"没查到自循环"）⇒ 读口一坏，普通停止照样放行 ⇒ 自循环还在跑、
 *   父任务被打死 ⇒ 留下半截现场。**猜不得**：读口只有明确回报"没有进行中的自循环"才放行；
 *   读不到 / 读崩了 = 无法确认 = 不放行（见调用处的 internal_error）。
 *
 * @returns 读口结论：'none' 可继续 / 'running' 必须拒 / 'unavailable' 无法确认（不放行）。
 */
async function probeActiveEvaluation(host: McpHost, taskId: string): Promise<EvaluationProbe> {
  if (!host.taskResults) return 'unavailable';
  try {
    const envelope = await host.taskResults.get(taskId);
    // 读不到这条任务的结果信封 = 同样无法确认（不是"确认没有自循环"）。
    if (!envelope) return 'unavailable';
    return envelope.evaluation?.status === 'running' ? 'running' : 'none';
  } catch {
    return 'unavailable';
  }
}

/**
 * 停止原因 → 写进任务失败原因的那句话（@since task_252）。
 *
 * why 把 driver 写进原因：失败原因 = 审计痕迹 ⇒ 事后能看出「谁叫停的」。
 */
function stopReasonFor(driver: string, note: string | undefined): string {
  return `任务已被 driver「${driver}」请求停止${note ? `：${note}` : ''}`;
}

/**
 * 父会话撤单的**停止原因**（@since task_1798237110467_6 · mission_1798089710171_23）——
 * 「在办撤单」意图的**透传面**：本工具是父会话撤掉在办任务的那个入口 ⇒ 传给 app 层停止链的
 * 原因必须带**判据前缀**（`父会话撤单：`），app 层据此判「这次收尾是父会话撤单，不是跑砸了」。
 *
 * why 用前缀而不是多传一个参数：停止面（`host.stopTask`）的端口签名是既有契约
 * （`src/stratix-gateway/mcp/types.ts`），改签名会波及每一处注入点（组合根 / 残留收尾 / 单测替身）；
 * 而「前缀即判据」在本仓是**既有**纪律（失败分类码就是这么判的）⇒ 判据仍只有一份
 * （@stratix-rts/task-engine 的 task-cancel.ts）。
 *
 * why 不改既有文案本体：`任务已被 driver「x」请求停止` 这句是既有的停止原因口径
 * （单测与审计都认它）⇒ 这里只**加前缀**，不改一个字。
 */
function parentCancelStopReason(driver: string, note: string | undefined): string {
  return `${PARENT_CANCEL_REASON_PREFIX}${stopReasonFor(driver, note)}`;
}

/**
 * 受控停止后的终态等待上限（ms）—— **有界**。
 *
 * why 要等：停止是「发起」（abort），收尾（进程退出 → 失败落库）是**异步**的 ——
 *   立刻回读世界态大概率还是 running ⇒ 回执会说"停了但还在跑"，读的人不信。
 * 取 3s 的依据：传输层 TERM 之后 2s 才升 SIGKILL（`KILL_ESCALATION_DELAY_MS`），
 *   3s 足够让终态落下来；再久就是拖住调用方了。
 */
const STOP_SETTLE_WAIT_MS = 3_000;
/** 终态等待的轮询间隔（ms）。 */
const STOP_SETTLE_POLL_MS = 50;
/** 任务的终态相位全集（既有六态里的三个终态）。 */
const TERMINAL_TASK_STATUSES: readonly string[] = ['completed', 'failed', 'cancelled'];

/**
 * 等停止后的终态落下来（有界）。
 *
 * why 有界而不是无限等：CLI 可能吞掉 SIGTERM（虽有 KILL 兜底，但兜底本身也可能失败）；
 *   等不到就如实回**观测到的**相位（不假装成功、也不假装失败）。
 */
/** steer 回执投递结局的有界等待（task_1797364262794_1）：读口是**非阻塞快照** —— 受理了
 * 但投递还没走到裁决时如实回 null，所以这里按 50ms 一拍轮询，上限 = 投递重投窗口总预算
 * （1s→2s→4s→8s 封顶 × 12 次 = 79s）+ 续轮起步时延与余量 —— 最慢的 bounced（第 13 次
 * 投递被拒后收口）也赶得上进回执（bounced 档的退回原因 + 重投指引是回执契约的一部分，
 * 窗口短了它就永远传不出去）。宿主没接读口 ⇒ **不等**，直接 null。等待只挂这一条回执，执行环照跑不受
 * 影响；窗口耗尽 null = 这次没话，不是失败。 */
const STEER_DELIVERY_OUTCOME_WAIT_MS = 85_000;
const STEER_DELIVERY_OUTCOME_POLL_MS = 50;

/** 有界轮询：delivered / bounced 是**最终档**，先到先回；queued 只是中间态（窗口稍后
 * 会收口成 delivered / bounced），记下但继续等 —— 见到 queued 就收手的话，bounced 的
 * 退回原因 + 重投指引永远进不了回执。到点还没等来最终档 ⇒ 交还快照里见过的 queued
 * （确实进过队列、最终档没来 —— 例如任务随后被停）；没见过任何档 ⇒ null。读口是
 * 非阻塞快照、无副作用，多读几拍不消耗它。 */
async function waitForSteerDeliveryOutcome(
  read: () => Promise<SteerDeliveryOutcome | null>,
): Promise<SteerDeliveryOutcome | null> {
  const deadline = Date.now() + STEER_DELIVERY_OUTCOME_WAIT_MS;
  let sawQueued = false;
  for (;;) {
    const outcome = await read();
    if (outcome === 'delivered' || outcome === 'bounced') return outcome;
    if (outcome === 'queued') sawQueued = true;
    const remaining = deadline - Date.now();
    if (remaining <= 0) return sawQueued ? 'queued' : null;
    await new Promise<void>((resolve) => {
      setTimeout(resolve, Math.min(STEER_DELIVERY_OUTCOME_POLL_MS, remaining));
    });
  }
}

async function waitForTerminalStatus(
  host: McpHost,
  taskId: string,
): Promise<{ status: string | undefined; output: string | undefined }> {
  const deadline = Date.now() + STOP_SETTLE_WAIT_MS;
  for (;;) {
    const task = (host.getWorldState().tasks ?? []).find((item) => item.id === taskId);
    const status = task?.status;
    if (status && TERMINAL_TASK_STATUSES.includes(status)) {
      return { status, output: task?.output };
    }
    if (Date.now() >= deadline) return { status, output: task?.output };
    await new Promise((resolve) => setTimeout(resolve, STOP_SETTLE_POLL_MS));
  }
}

export const taskCancelTool: ToolSpec = {
  name: 'stratix_task_cancel',
  domain: 'task',
  verb: 'cancel',
  order: 4,
  description: [
    '取消或停止一条角色任务：排队中的直接撤掉；在跑的**父会话撤单**（真的叫停 CLI 进程）。',
    '何时用：派错了单、任务不再需要（排队中 → 撤掉）；任务卡住 / 长时间没产出，想让它停下来（在跑 → 撤单）。',
    '何时不用：任务已终态 —— 历史不改写（回 task_not_cancellable）；',
    '要停一条**评估自循环** —— 自循环走既有 evaluation halt（POST /api/tasks/:taskId/evaluation/halt），本工具不代劳、也不冒名。',
    '边界：queued → 撤掉（不产生结果输出，output 恒为「任务在排队时被取消」）；',
    'running / awaiting_approval → 父会话撤单：中止那一轮执行 → CLI 进程树被杀 → 任务落 **cancelled**（既有终态，不新增状态），撤单原因进任务 output（审计可见），现场（worktree / diff / log）保留；',
    '撤单**不连坐编组**（@since task_1798237110467_6）：这是「这单不要了」，不是「这单做砸了」⇒ 编组保持原相位，可对同一条编组任务原地重派；',
    '停止需要**当前副本的活跃 driver 身份**（driver_not_active）与副本归属（不在当前副本的任务按 task_not_found 拒）；',
    '重复停止是幂等的 —— 第二次不会二次收尾，回执里 idempotent=true；',
    '评估自循环进行中时拒绝普通停止（task_not_cancellable）：自循环的停止归 evaluation halt。',
    '自循环状态**读口不可用**时同样拒绝停止（internal_error）：确认不了"没有进行中的自循环"就不停 —— 不靠猜测放行。',
    '错误：task_not_found（任务不存在 / 不在当前副本）/ task_not_cancellable（已终态 / 挂着进行中的自循环）/ driver_not_active / invalid_arguments / internal_error（本进程没有执行环，或自循环状态读口不可用）。',
  ].join('\n'),
  inputSchema: {
    type: 'object',
    properties: {
      task_id: { type: 'string', description: '任务 id（派单回执里给的那个）。' },
      reason: {
        type: 'string',
        maxLength: 200,
        description: '撤单原因（一句话，会写进任务 output 的「父会话撤单：…」⇒ 审计可见）；缺省 = 只带 driver 名的停止说明。',
      },
      driver: {
        type: 'string',
        minLength: 1,
        maxLength: 100,
        description: '项目活跃驱动者标识；缺省使用当前 MCP 端点身份。',
      },
    },
    required: ['task_id'],
    additionalProperties: false,
  },
  errors: [
    'task_not_found',
    'task_not_cancellable',
    'driver_not_active',
    'invalid_arguments',
    'internal_error',
  ],
  readOnly: false,
  handler: async (args, host) => {
    const taskId = requireString(args, 'task_id');

    // 存在性是**查**出来的（不是判出来的）：不在状态里就是 not-found。
    //   —— 但「不在状态里」有两种：真没有，或**残单**（账本里有、在办、世界态里还没有）。
    //   后者按需收编（见 findTaskForRead）⇒ 收编后它就是一条能撤的在办任务。
    const before = findTaskForRead(host, taskId);
    if (!before) {
      throw new McpToolError('task_not_found', `任务「${taskId}」不存在`, {
        hint: '用 stratix_world_snapshot 确认任务 id',
      });
    }
    const state = host.getWorldState();
    const previousStatus = before.status;

    // ── 排队取消（既有口径，逐字保留）──
    // 相位裁决交给 core 状态机（core/task/machine.ts 的 cancel 分支：只认 queued）——
    // 工具侧不另写一套判定，否则两套规则必然漂移。命令是同步的，投完就能读回结果。
    if (before.status === 'queued') {
      host.dispatchCommand({ type: 'task.cancel', taskId });

      const after = (host.getWorldState().tasks ?? []).find((task) => task.id === taskId);
      if (!after) {
        throw new McpToolError('internal_error', '取消后任务从状态里消失了（不应发生）', {
          hint: '查服务端日志确认 core 运行时是否异常',
        });
      }
      if (after.status === 'cancelled') {
        return toToolResult({
          ok: true,
          data: {
            task_id: after.id,
            status: after.status,
            previous_status: previousStatus,
            output: after.output,
            poll: {
              tool: 'stratix_task_status',
              args: { task_id: after.id },
            },
          },
        });
      }
      // 仍是 queued —— 排队中的任务被取消后必然变 cancelled，所以"没变"只可能是命令没人接管。
      throw new McpToolError(
        'internal_error',
        '取消未落地：本进程没有 core 运行时接管这条命令',
        { hint: '确认 Stratix 运行时在本进程已启动后再取消' }
      );
    }

    // ── 受控停止（running / awaiting_approval）──
    // ① 副本归属：只停**当前副本**的任务（其它副本的活儿归别的项目管）。
    const taskInstance = scopeOf(before.instanceId);
    const activeInstance = scopeOf(state.activeInstanceId);
    if (taskInstance !== activeInstance) {
      throw new McpToolError(
        'task_not_found',
        `任务「${taskId}」不在当前副本（${activeInstance}）里`,
        { hint: `该任务属于副本 ${taskInstance}；切到那个副本再停，或用 stratix_world_snapshot 确认任务 id` },
      );
    }
    // ② driver 归属：停止是编排动作 ⇒ 必须由该项目的**活跃 driver** 发起。
    const driver = normalizeTaskDriver(optionalString(args, 'driver')
      ?? host.defaultDriver
      ?? DEFAULT_EXTERNAL_TASK_DRIVER);
    if (!driver) throw new McpToolError('invalid_arguments', 'driver 不能含空白或控制字符，且最长 100 字');
    const driverRejection = host.drivers?.authorize(taskInstance, driver);
    if (driverRejection) {
      throw new McpToolError('driver_not_active', driverRejection, {
        retryable: false,
        hint: `先用 stratix_driver_claim 为项目 ${taskInstance} 显式接管 driver=${driver}，或改用当前活跃 driver`,
      });
    }
    // ③ 评估自循环边界：普通停止不冒名自循环的停止（自循环走既有 evaluation halt）。
    const evaluationProbe = await probeActiveEvaluation(host, taskId);
    if (evaluationProbe === 'running') {
      throw new McpToolError(
        'task_not_cancellable',
        `任务「${taskId}」挂着进行中的评估自循环，普通停止不代劳自循环的停止`,
        {
          retryable: false,
          hint: '自循环请走既有 evaluation halt（POST /api/tasks/:taskId/evaluation/halt）；本工具只停角色任务本身',
        },
      );
    }
    // ③b fail-closed（@since task_252 R2）：读口不可用 ⇒ **无法确认**这条任务没挂着进行中的自循环
    //     ⇒ 宁可不停止，也不留下「任务已死、自循环还在跑」的半截现场（首轮此处是"读不到就放行"，
    //     读口一崩就等于自循环边界形同虚设）。可读地报 internal_error：说清是**读口**不可用，
    //     不是"停不掉"，任务状态一个字不改。
    //     宿主同时缺 taskResults 与 stopTask ⇒ 不在这里拦（那儿根本停不了 ⇒ 走既有的「无执行环」错误）。
    if (evaluationProbe === 'unavailable' && host.stopTask) {
      throw new McpToolError(
        'internal_error',
        `任务「${taskId}」的评估自循环状态读口不可用，无法确认它是否挂着进行中的自循环；` +
          '为避免留下「任务已死、自循环还在跑」的半截现场，本次未停止（任务状态未改写）',
        {
          hint: '读口恢复后重试；若这条任务确实挂着自循环，请走既有 evaluation halt（POST /api/tasks/:taskId/evaluation/halt）',
        },
      );
    }
    // ④ 终态：历史不改写（与排队取消同一条边界 —— 不是"停不掉"，是"已经收尾了"）。
    //    **例外**：这条任务刚被停过 ⇒ 那不是"又停一次"，而是同一次停止的第二次观测
    //    （幂等）—— 判据在权威实现手里（stopTask 记得受理记录）⇒ 问它，不在这里另判。
    if (before.status !== 'running' && before.status !== 'awaiting_approval') {
      // ④b 孤儿收尾过的任务（@since task_1797792082052_2 · mission_103 SPEC P1）：
      //     「worker 执行体没了 ⇒ 落 failed」这条收尾路径已经走过一遍 ⇒ 重复取消是
      //     同一次收尾的第二次观测（幂等），**不是**「又停一次」。
      //     判据看失败码（execution_body_lost）不看文案 —— 文案变体不影响判定。
      if (isOrphanSettledTask(before)) {
        return toToolResult({
          ok: true,
          data: {
            task_id: taskId,
            status: before.status,
            previous_status: 'running',
            stopped: true,
            /** true = 这条任务此前已按孤儿收过尾（重复取消是幂等观测，不二次收尾）。 */
            idempotent: true,
            orphan_settled: true,
            reason: before.output ?? '',
            output: before.output ?? '',
            poll: { tool: 'stratix_task_status', args: { task_id: taskId } },
          },
        });
      }
      if (!host.stopTask) {
        throw new McpToolError(
          'task_not_cancellable',
          `任务「${taskId}」当前是 ${before.status} 相位，已收尾的任务不改写历史`,
          { hint: '用 stratix_task_status 看当前相位与结果；终态任务只能新派一条' },
        );
      }
      const outcome = await host.stopTask(taskId, parentCancelStopReason(driver, optionalString(args, 'reason')));
      if (!outcome.ok) {
        throw new McpToolError('task_not_cancellable', outcome.message, {
          retryable: false,
          hint: '先查 stratix_task_status 看当前相位；终态任务不改写历史',
        });
      }
      // 幂等命中：这条任务此前已被受理过停止 —— 回执如实说"停过了"，不二次收尾。
      return toToolResult({
        ok: true,
        data: {
          task_id: taskId,
          status: before.status,
          previous_status: outcome.previousStatus,
          stopped: true,
          idempotent: outcome.idempotent,
          reason: outcome.reason,
          output: before.output,
          poll: { tool: 'stratix_task_status', args: { task_id: taskId } },
        },
      });
    }
    // ⑤ 执行现场：本进程没有执行环就**如实说清** —— 绝不"改个状态就算停掉了"。
    if (!host.stopTask) {
      throw new McpToolError('internal_error', '本进程没有任务执行环，无法受控停止在跑的任务', {
        hint: '受控停止需要与执行环同进程（MCP 与 service 同进程时可用）',
      });
    }
    const outcome = await host.stopTask(taskId, parentCancelStopReason(driver, optionalString(args, 'reason')));
    if (!outcome.ok) {
      if (outcome.code === 'not-found') {
        throw new McpToolError('task_not_found', outcome.message, {
          hint: '用 stratix_world_snapshot 确认任务 id',
        });
      }
      // ⑤b 无现场收尾（@since task_1797792082052_2 · mission_103 SPEC P1）：
      //     「本进程没有执行现场」有两种：执行在别处（活的，别碰）或执行体没了（孤儿）。
      //     事实判据在 @stratix-rts/task-engine（classifyExecutionSite）；本工具层只喂事实、收一次尾。
      //     判不了的（unknown）⇒ 维持既有拒绝措辞（宁可不收，不可误杀正在跑的活儿）。
      if (outcome.code === 'no-active-run') {
        const settled = await settleOrphanTaskIfEligible(host, before, {
          detail: 'worker 执行体没了（进程死亡 / 执行现场消失）—— 取消按孤儿收尾',
        });
        if (settled.settled) {
          return toToolResult({
            ok: true,
            data: {
              task_id: taskId,
              status: settled.status ?? 'failed',
              previous_status: 'running',
              stopped: true,
              /** true = 这条任务是按「执行体没了」收的尾（不是本进程停掉的活儿）。 */
              orphan_settled: true,
              idempotent: false,
              reason: settled.reason ?? '',
              poll: { tool: 'stratix_task_status', args: { task_id: taskId } },
            },
          });
        }
      }
      throw new McpToolError('task_not_cancellable', outcome.message, {
        retryable: false,
        hint:
          outcome.code === 'no-active-run'
            ? '该任务的执行不在本进程（或已收尾）；本进程没有它的执行现场，不能只改状态 —— 请在执行所在的那一侧停它'
            : '先查 stratix_task_status 看当前相位；终态任务不改写历史',
      });
    }
    const after = (host.getWorldState().tasks ?? []).find((task) => task.id === taskId);
    const settled = await waitForTerminalStatus(host, taskId);
    return toToolResult({
      ok: true,
      data: {
        task_id: taskId,
        status: settled.status ?? after?.status ?? outcome.status,
        previous_status: outcome.previousStatus,
        stopped: true,
        /** true = 这条任务此前已被受理过停止（重复停止是同一次停止的第二次观测，不二次收尾）。 */
        idempotent: outcome.idempotent,
        reason: outcome.reason,
        output: settled.output ?? after?.output ?? '',
        poll: {
          tool: 'stratix_task_status',
          args: { task_id: taskId },
        },
      },
    });
  },
};

/**
 * 运行中追加一条指令（`stratix_task_steer`，mission_1797008960193_18 S3）。
 *
 * 普通追加仍是**端口**而不是 HudCommand（与 `stratix_task_cancel` 同一纪律）：要真的
 * 中止当前轮并接一轮，只有握着执行现场的 app 层 task-service 做得成。带 `allowed_paths`
 * 时走补授权端口：不杀进程，只增量改交付合同、落审计并复跑同一 worktree 的 G2。
 * 两种分支都只在这里做副本 / driver 归属与结果映射，相位与门禁由各自权威实现裁决。
 *
 * why 不新增状态词：普通 steer 全程 `running`；补授权复验也不改写任务相位或原失败历史。
 */

/**
 * 全量参数契约（mission_1797294524849_7）：本工具每一发 invalid_arguments 都把它带全 ——
 * 必填、互斥、上限一次列清，派单方不再为一条例行纠偏试错三轮（实测 08:1x 三连拒）。
 * why 单独常量：schema 门（未知字段 / 必填缺失）与 handler（互斥 / 越界）两条出口都要同一份全文，
 *   抄两份必漂移；tools/list 的 description 引用同一口径。
 */
const STEER_ARGUMENT_CONTRACT =
  '本工具参数契约（一次列全）：必填 taskId、by。' +
  'instruction / allowed_paths+reason / timeout_ms+reason 三选一，不可同时给出。' +
  `普通追加 = instruction（trim 后 1..${MAX_TASK_STEER_INSTRUCTION_LEN} 码点）；` +
  '补授权 = allowed_paths（非空 repo-relative 路径数组，禁绝对路径、..、反斜杠、.git）+ reason（1..2000 码点，写进授权审计）。' +
  `墙钟延长 = timeout_ms（1..${MAX_TASK_TIMEOUT_EXTENSION_MS} 的整数毫秒，只延不缩）+ reason（1..2000 码点，写进授权审计）。` +
  'by = 追加者标识，不含空白与控制字符，最长 100 字（如 external:mcp）。' +
  'instance_id 选填（@since task_1798725039410_7）：非空字符串，指定**任务归属的副本**（跨副本 steer）；' +
  '缺省沿用旧口径（当前活跃副本，零参数老调用零变化）；给了却查不到该副本里的那条任务 ⇒ task_not_found；' +
  '本进程没接跨副本执行环 ⇒ internal_error（结构化拒收，不先受理再 not-found）。';

export const taskSteerTool: ToolSpec = {
  name: 'stratix_task_steer',
  domain: 'task',
  verb: 'steer',
  order: 4.1,
  argumentContract: STEER_ARGUMENT_CONTRACT,
  description: [
    '给任务追加一条指令、为 G2 写范围合同增补 allowed_paths，或延长运行中任务的墙钟（timeout_ms）。',
    '必填 taskId、by；instruction 与 allowed_paths+reason 二选一不可同给 —— 写错时 invalid_arguments 的 hint 会一次性带全参数契约，照它改一轮就能对，不用试错。',
    '普通追加（instruction）：中止当前那一轮，按新指令再跑一轮（同会话续一轮 resume / 重发原合同 restart），任务全程仍是 running。',
    '补授权（allowed_paths + reason）：只增量合并允许写入的 repo-relative 路径，不删除既有条目、不修改 forbiddenPaths；落授权审计。已有 G2 审计时，在同一 worktree 重跑全部 verificationCommands 与写范围门禁。',
    '墙钟延长（timeout_ms + reason）：只延不缩 —— 收的是增量，合同期限只会更晚；延限 1..3600000ms，只认运行中且算得出绝对到期时刻的任务；受理即落授权审计（与补授权同一写口）。',
    '何时用：运行中改口径用 instruction；SPEC 漏授权导致或可能导致 write_scope_violation 时用 allowed_paths；worker 快到墙钟还在干活时用 timeout_ms。',
    '何时不用：三种字段不能同时给；任务还没开跑（queued）或已经收尾且不是 G2 写范围失败 —— 不接追加（task_not_steerable）；要停一条任务用 stratix_task_cancel；要新派一条用 stratix_task_assign。',
    '边界：缺省只对当前副本生效（给了 instance_id 才按那一本副本动手 —— 见下面「跨副本」那条）；普通追加还要求本进程有执行现场。补授权接受 running、所属编组 awaiting_review，或已有 write_scope_violation 审计的 failed 交付；其它失败不能借补授权翻绿。',
    '门禁不放宽：增补只覆盖列出的 allowed_paths；清单外路径、forbiddenPaths 命中、验证命令失败或证据不完整仍然 failed。复验不改写任务相位或原失败历史，只更新最新 G2 审计。',
    '追加指令最长 8000 码点；补授权理由最长 2000 码点；同一时刻只受理一条普通追加指令。',
    '自循环任务不接普通追加；任务已受理停止时也不接（task_not_steerable）。',
    '归属：三种操作都需要**任务归属副本**的活跃 driver 身份（driver_not_active）与副本归属（缺省口径下不在当前副本按 task_not_found 拒）。',
    '跨副本（@since task_1798725039410_7）：给 instance_id 就对**那一本副本**里的任务动手 —— 不切界面、不改当前活跃副本；' +
      'driver 按**任务归属副本**鉴权（sandbox 的 driver 不能操作 world 的任务）；查不到那条任务按 task_not_found 拒。' +
      '三条分路（instruction / allowed_paths / timeout_ms）都按那一本副本动手；底层取不到 ⇒ 结构化拒收，不先受理再 not_found。' +
      '缺省不传 instance_id ⇒ 沿用旧口径（当前活跃副本），零参数老调用逐字不变。',
    '错误：task_not_found / task_not_steerable / driver_not_active / invalid_arguments / internal_error（本进程没有对应执行环 / 没有按副本取数的读面）。',
  ].join('\n'),
  inputSchema: {
    type: 'object',
    properties: {
      task_id: { type: 'string', description: '任务 id（派单回执里给的那个）。' },
      instruction: {
        type: 'string',
        minLength: 1,
        maxLength: MAX_TASK_STEER_INSTRUCTION_LEN,
        description: `普通追加指令；与 allowed_paths 二选一。trim 后 1..${MAX_TASK_STEER_INSTRUCTION_LEN} 码点。`,
      },
      allowed_paths: {
        type: 'array',
        items: { type: 'string', minLength: 1 },
        description: 'G2 补授权路径；与 instruction 二选一。只增量合并，禁止绝对路径、..、反斜杠和 .git。',
      },
      reason: {
        type: 'string',
        minLength: 1,
        maxLength: 2000,
        description: '补授权理由（allowed_paths 必填，会写进授权审计）；最长 2000 码点。',
      },
      by: {
        type: 'string',
        minLength: 1,
        maxLength: MAX_TASK_DRIVER_LENGTH,
        pattern: '^[^\\s\\u0000-\\u001f\\u007f]+$',
        description: '追加者标识（= 发起方 driver，会写进审计）；不含空白与控制字符，最长 100 字。',
      },
      timeout_ms: {
        type: 'integer',
        minimum: 1,
        maximum: MAX_TASK_TIMEOUT_EXTENSION_MS,
        description: `墙钟延长毫秒数（增量，只延不缩）；与 instruction / allowed_paths 三选一，必带 reason。1..${MAX_TASK_TIMEOUT_EXTENSION_MS}。`,
      },
      instance_id: {
        type: 'string',
        minLength: 1,
        description:
          '任务归属的副本 id（@since task_1798725039410_7 · 跨副本 steer）：给了就对那一本副本里的任务动手' +
          '（不切界面、不改当前活跃副本）；缺省沿用旧口径（当前活跃副本）。driver 按**任务归属副本**鉴权。',
      },
    },
    required: ['task_id', 'by'],
    additionalProperties: false,
  },
  errors: [
    'task_not_found',
    'task_not_steerable',
    'driver_not_active',
    'invalid_arguments',
    'internal_error',
  ],
  readOnly: false,
  handler: async (args, host) => {
    const taskId = requireString(args, 'task_id');
    // 分派旗标只看 allowed_paths：reason 是「allowed_paths 与 timeout_ms 两条分路共用」的参数
    //   （补授权必填、墙钟延长也必填），拿它当旗标会把 timeout_ms + reason 的合法组合
    //   撞进三条互斥门（task_1797844996618_12 接线复验时实证修正）。
    const pathAuthorization = args.allowed_paths !== undefined;
    const timeoutExtension = args.timeout_ms !== undefined;
    const additionalPaths = optionalStringArray(args, 'allowed_paths');
    const by = requireString(args, 'by');
    let reason: string | undefined;
    if (timeoutExtension) {
      if (args.instruction !== undefined || pathAuthorization) {
        throw new McpToolError('invalid_arguments', 'instruction、allowed_paths、timeout_ms 三者只能给一个', {
          hint: STEER_ARGUMENT_CONTRACT,
        });
      }
      reason = requireString(args, 'reason');
    }
    if (pathAuthorization) {
      if (args.instruction !== undefined) {
        throw new McpToolError('invalid_arguments', 'instruction 与 allowed_paths 不能同时给出', {
          hint: STEER_ARGUMENT_CONTRACT,
        });
      }
      if (!additionalPaths || additionalPaths.length === 0) {
        throw new McpToolError('invalid_arguments', 'allowed_paths 必须是非空 repo-relative 路径数组', {
          hint: STEER_ARGUMENT_CONTRACT,
        });
      }
      reason = requireString(args, 'reason');
      if (countCodePoints(reason) > 2000) {
        throw new McpToolError('invalid_arguments', '补授权理由最长 2000 码点', {
          hint: STEER_ARGUMENT_CONTRACT,
        });
      }
    }
    // 只有普通追加分路要求 instruction；补授权与墙钟延长两条分路不带它。
    const instruction = pathAuthorization || timeoutExtension ? '' : requireString(args, 'instruction');

    // 指令长度：码点上限（与 app 层那份**同一个常量** —— 不抄第二份）。
    if (!pathAuthorization && countCodePoints(instruction) > MAX_TASK_STEER_INSTRUCTION_LEN) {
      throw new McpToolError(
        'invalid_arguments',
        `追加指令最长 ${MAX_TASK_STEER_INSTRUCTION_LEN} 码点（本次 ${countCodePoints(instruction)} 码点）`,
        { hint: '把指令压到上限以内再发；本工具不静默截断' },
      );
    }
    // 追加者 = 发起方 driver（与 task_cancel 的 driver 同一口径：driver 标识不含空白与控制字符）。
    const driver = normalizeTaskDriver(by);
    if (!driver) {
      throw new McpToolError('invalid_arguments', 'by 不能含空白或控制字符，且最长 100 字', {
        hint: STEER_ARGUMENT_CONTRACT,
      });
    }

    // ① 副本口径（@since task_1798725039410_7 · 跨副本 steer）：
    //   缺省 = 旧口径（**当前活跃副本**；零参数老调用逐字不变 —— 不随 R3 的「驾驶面读数缺省沙盒」
    //   一起改：那是读面缺省，这是写动作的归属，SPEC §1 明确要求沿用 activeInstance）；
    //   显式 instance_id = 对**那一本副本**里的任务动手（不切界面、不改 activeInstanceId）。
    const instanceGiven = args.instance_id !== undefined && args.instance_id !== null;
    const requestedInstance = optionalString(args, 'instance_id');
    if (instanceGiven && requestedInstance === undefined) {
      throw new McpToolError('invalid_arguments', 'instance_id 不能是空字符串', {
        hint: STEER_ARGUMENT_CONTRACT,
      });
    }
    const explicitInstance = requestedInstance === undefined ? null : scopeOf(requestedInstance);

    // ② 存在性是**查**出来的：不在状态里就是 not-found。
    //   跨副本时按那一本副本的读面查（readWorldState ⇒ 活动副本给 live store、其它副本给镜像桶）。
    const state =
      explicitInstance === null ? host.getWorldState() : readWorldState(host, explicitInstance);
    const before = (state.tasks ?? []).find((task) => task.id === taskId);
    if (!before) {
      throw new McpToolError('task_not_found', `任务「${taskId}」不存在`, {
        hint: '用 stratix_world_snapshot 确认任务 id',
      });
    }

    // ③ 副本归属：只追加**请求的那本副本**里的任务（其它副本的活儿归别的项目管）。
    const taskInstance = scopeOf(before.instanceId);
    if (explicitInstance !== null) {
      // 显式副本：那条任务必须**属于**那一本副本（借显式副本越权查别本副本的任务 ⇒ task_not_found）。
      if (taskInstance !== explicitInstance) {
        throw new McpToolError(
          'task_not_found',
          `任务「${taskId}」不在副本（${explicitInstance}）里`,
          { hint: `该任务属于副本 ${taskInstance}；instance_id 要给**任务归属的那本副本**` },
        );
      }
    } else {
      // 缺省：旧口径逐字不变（只追加当前活跃副本的任务）。
      const activeInstance = scopeOf(state.activeInstanceId);
      if (taskInstance !== activeInstance) {
        throw new McpToolError(
          'task_not_found',
          `任务「${taskId}」不在当前副本（${activeInstance}）里`,
          { hint: `该任务属于副本 ${taskInstance}；切到那个副本再追加，或用 stratix_world_snapshot 确认任务 id` },
        );
      }
    }

    // ④ driver 归属：追加是编排动作 ⇒ 必须由该项目的**活跃 driver** 发起。
    //   鉴权按**任务归属副本**（跨副本时 = 显式 instance_id 那本）：driver 不是全局通行证 ——
    //   sandbox 的 driver 不能操作 world 的任务（SPEC §1）。
    const driverRejection = host.drivers?.authorize(taskInstance, driver);
    if (driverRejection) {
      throw new McpToolError('driver_not_active', driverRejection, {
        retryable: false,
        hint: `先用 stratix_driver_claim 为项目 ${taskInstance} 显式接管 driver=${driver}，或改用当前活跃 driver`,
      });
    }

    // ⑤ 补授权 / 墙钟延长 / 普通 steer 三路分派：前两者不杀进程 —— 补授权只更新合同并复验 G2，
    //   延时走执行环的 extendTaskTimeout（改合同墙钟 + 审计 + 在飞轮次续期）。
    //   跨副本（@since task_1798725039410_7）：三路都按那一本副本动手；底层取不到那条任务时
    //   **结构化拒收**（写清缺口），绝不「先受理再 not-found」。
    if (timeoutExtension) {
      const timeoutMs = requireNumber(args, 'timeout_ms');
      let outcome: TaskTimeoutExtendOutcome;
      if (explicitInstance === null) {
        if (!host.extendTaskTimeout) {
          throw new McpToolError('internal_error', '本进程没有任务执行环，无法延长在跑任务的墙钟', {
            hint: '墙钟延长需要与执行环同进程（MCP 与 service 同进程时可用）',
          });
        }
        outcome = await host.extendTaskTimeout(taskId, timeoutMs, reason ?? '', driver);
      } else {
        if (!host.extendTaskTimeoutInInstance) {
          throw new McpToolError(
            'internal_error',
            `本进程没有跨副本的墙钟延长执行环（副本 ${explicitInstance}）`,
            {
              hint: '跨副本延墙钟需要执行环按副本取任务与墙钟锚点（组合根没接这个口）',
            },
          );
        }
        outcome = await host.extendTaskTimeoutInInstance(
          taskId,
          timeoutMs,
          reason ?? '',
          driver,
          explicitInstance,
        );
      }
      if (!outcome.ok) {
        if (outcome.code === 'not-found') {
          throw new McpToolError('task_not_found', outcome.message, {
            hint: '用 stratix_world_snapshot 确认任务 id',
          });
        }
        if (outcome.code === 'invalid-input') {
          throw new McpToolError('invalid_arguments', outcome.message, {
            hint: `timeout_ms 要 1..${MAX_TASK_TIMEOUT_EXTENSION_MS} 的整数毫秒，reason trim 后 1..2000 码点`,
          });
        }
        // 其余拒因（not-running / no-deadline）统一 task_not_steerable：details 带拒因原文。
        throw new McpToolError('task_not_steerable', outcome.message, {
          retryable: false,
          hint: '先查 stratix_task_status 看当前相位：只有运行中且算得出绝对到期时刻的任务能延长墙钟',
          details: { code: outcome.code, reason: outcome.message },
        });
      }
      return toToolResult({
        ok: true,
        data: {
          taskId: outcome.taskId,
          taskStatus: outcome.taskStatus,
          oldDeadlineAt: outcome.oldDeadlineAt,
          newDeadlineAt: outcome.newDeadlineAt,
          addedMs: outcome.addedMs,
          at: outcome.at,
          poll: { tool: 'stratix_task_status', args: { task_id: outcome.taskId } },
        },
      });
    }
    if (pathAuthorization) {
      if (!host.authorizeTaskPaths) {
        throw new McpToolError('internal_error', '本进程没有 G2 补授权执行环', {
          hint: '补授权需要与任务存储及 worktree 登记处同进程的 gateway MCP 端点',
        });
      }
      const outcome = await host.authorizeTaskPaths({
        taskId,
        allowedPaths: additionalPaths ?? [],
        reason: reason ?? '',
        by: driver,
        // 跨副本（@since task_1798725039410_7）：目标副本带上 ⇒ 授权服务按**那一本副本**取
        //   任务与编组相位，写回也只写那一本（不把 world 的任务插进 sandbox live store）。
        ...(explicitInstance !== null ? { instanceId: explicitInstance } : {}),
      });
      if (!outcome.ok) {
        if (outcome.code === 'not-found') {
          throw new McpToolError('task_not_found', outcome.message);
        }
        if (outcome.code === 'invalid-paths') {
          throw new McpToolError('invalid_arguments', outcome.message, {
            hint: `路径只接受非空 repo-relative POSIX 文件/目录前缀；禁止绝对路径、..、反斜杠和 .git。${STEER_ARGUMENT_CONTRACT}`,
          });
        }
        throw new McpToolError('task_not_steerable', outcome.message, {
          retryable: false,
          details: { code: outcome.code, reason: outcome.message },
        });
      }
      return toToolResult({
        ok: true,
        data: {
          taskId: outcome.taskId,
          taskStatus: outcome.taskStatus,
          addedPaths: outcome.addedPaths,
          allowedPaths: outcome.allowedPaths,
          forbiddenPaths: outcome.forbiddenPaths,
          at: outcome.at,
          auditPath: outcome.auditPath,
          workspace: outcome.workspace,
          g2: outcome.g2,
          poll: { tool: 'stratix_task_status', args: { task_id: outcome.taskId } },
        },
      });
    }

    // ⑥ 普通追加的执行现场：本进程没有执行环就**如实说清**。
    //   跨副本时走「按副本取任务」的那一口（组合根没接 ⇒ 结构化拒收，不假装受理）。
    let outcome: TaskSteerOutcome;
    if (explicitInstance === null) {
      if (!host.steerTask) {
        throw new McpToolError('internal_error', '本进程没有任务执行环，无法给在跑的任务追加指令', {
          hint: '追加指令需要与执行环同进程（MCP 与 service 同进程时可用）',
        });
      }
      outcome = await host.steerTask(taskId, instruction, driver);
    } else {
      if (!host.steerTaskInInstance) {
        throw new McpToolError(
          'internal_error',
          `本进程没有跨副本的追加指令执行环（副本 ${explicitInstance}）`,
          {
            hint: '跨副本追加需要执行环按副本取任务（组合根没接这个口）',
          },
        );
      }
      outcome = await host.steerTaskInInstance(taskId, instruction, driver, explicitInstance);
    }
    if (!outcome.ok) {
      // 任务不存在（与上面的查重口径一致：权威实现那边查不到就是不存在）。
      if (outcome.code === 'not-found') {
        throw new McpToolError('task_not_found', outcome.message, {
          hint: '用 stratix_world_snapshot 确认任务 id',
        });
      }
      // 入参不合法（工具侧已先卡过一道，这里是权威实现那侧的兜底）。
      if (outcome.code === 'invalid-instruction') {
        throw new McpToolError('invalid_arguments', outcome.message, {
          hint: `追加指令 trim 后要 1..${MAX_TASK_STEER_INSTRUCTION_LEN} 码点`,
        });
      }
      // 其余拒因（没在跑 / 已终态 / 本进程没有执行现场 / 上一条还没被接手 / 待批准 /
      // 自循环 / 已受理停止）统一一码 **task_not_steerable**：details 带拒因原文。
      throw new McpToolError('task_not_steerable', outcome.message, {
        retryable: false,
        hint: '先查 stratix_task_status 看当前相位：只有正在跑（本进程有执行现场）且上一条追加指令已被接手的任务才接追加',
        details: { code: outcome.code, reason: outcome.message },
      });
    }

    // 阻塞提问的回答（mode = answered）：没有执行现场、没有续轮 ⇒ 没有「投递结局」可等 ——
    //   照常走 waitForSteerDeliveryOutcome 只会白等 85s（登记口从没开过）。指令已在服务层落账
    //   （task.question_answered）并清了 pipeline 上的提问（阶段回 implementing），worker 读到
    //   就继续原 run。早返回回执带 answered 语义 + 状态查询指引。
    if (outcome.mode === 'answered') {
      return toToolResult({
        ok: true,
        data: {
          taskId: outcome.taskId,
          mode: outcome.mode,
          at: Date.now(),
          instructionChars: countCodePoints(instruction),
          /** answered = 这条指令作为阻塞提问的回答落账，提问已清（不再等投递结局 —— 没有续轮）。 */
          deliveryOutcome: null,
          poll: {
            tool: 'stratix_task_status',
            args: { task_id: outcome.taskId },
          },
        },
      });
    }

    // 投递结局读口（task_1797364262794_1）：受理是同步的，投递要等被中止的首轮退出、续轮
    // 真正向 CLI 投出去才知道 —— 非阻塞快照 + 有界轮询（85s 上限 / 50ms 一拍，上限盖过
    // 投递重投窗口 79s），等**最终档**（delivered / bounced）收口；宿主没接读口 ⇒
    // **不等**，如实 null（绝不造默认值）。等待只挂这一条回执，执行环照跑不受影响；
    // null（窗口耗尽也没等到任何档）= 这次没话，不是失败。
    const deliveryOutcome = host.steerDeliveryOutcome
      ? await waitForSteerDeliveryOutcome(() => host.steerDeliveryOutcome!(taskId))
      : null;
    const data: Record<string, unknown> = {
      taskId: outcome.taskId,
      /** resume = 中止当前轮后同会话续一轮；restart = 没有会话 id，重发原合同并带追加指令。 */
      mode: outcome.mode,
      /** 受理时刻（ms）。 */
      at: Date.now(),
      /** 追加指令的码点数。 */
      instructionChars: countCodePoints(instruction),
      /**
       * 投递结局（task_1797364262794_1，可空）：delivered = 续轮投递 CLI 真接了；
       * queued = 进了 busy 重投等待队列、回执窗口收口时最终档还没来（例如任务随后
       * 被停 / 失败，投递没有最终下文）；bounced = 窗口耗尽、指令退回受理表（details
       * 带退回原因与重投指引）。null = 无结局可报 —— 宿主没接投递结局读口，或窗口
       * 耗尽也没走到任何一档。
       */
      deliveryOutcome,
      poll: {
        tool: 'stratix_task_status',
        args: { task_id: outcome.taskId },
      },
    };
    if (deliveryOutcome === 'bounced') {
      // SPEC：bounced 时回执 data 附退回原因 + 重投指引（下一拍重投 / 改用 chat_send 直递）。
      data.details = {
        code: 'delivery-bounced',
        reason: '续轮投递被 busy 指纹反复拒绝，重投窗口耗尽，指令已退回受理表',
        redeliveryHint: '任务仍是 running：下一拍再发一次 stratix_task_steer 即可重投；或改用 stratix_chat_send 直接把话递给角色。',
      };
    }
    return toToolResult({ ok: true, data });
  },
};

/**
 * 计划批准 / 驳回（`stratix_task_approve` / `stratix_task_reject`；mission_1796679285548_11）。
 *
 * why 这两条此前只有界面能点：HUD 的 agent 面板渲染「批准 / 驳回」两个按钮（src/hud/panels/
 *   agent-catalog.ts 的 buildTaskApproveCommand / buildTaskRejectCommand），直接派 core 的
 *   `task.approve` / `task.reject` 命令。外部 agent 手上只有 MCP 这条路 ⇒ 计划挂起来等人点按钮时，
 *   agent 只能干等（对等账本 GAP：task.approve / task.reject）。
 * why 批准 / 驳回分成两件工具而不是一件带 decision 的工具：§1.1「一个工具只做一个动作」——
 *   「看过计划说行」与「看过计划说不行」是两个动作、两个后果（一个回 running 续执行，一个保持
 *   awaiting_approval 并写 rejectedAt），合成一件带枚举参数的工具会让模型在"我到底批没批"上分不清。
 * why 落点是 core 既有命令：core 的 task.approve / task.reject 已经是完整的状态机迁移
 *   （awaiting_approval → running / awaiting_approval（驳回写 rejectedAt）），app 层 task-service 听 `task.approved` 事件接手续执行
 *   —— 工具侧**不**另写一套相位规则，也不自己续执行。
 */
export const taskApproveTool: ToolSpec = {
  name: 'stratix_task_approve',
  domain: 'task',
  verb: 'approve',
  order: 4.2,
  description: [
    '批准一条**待批准**的角色任务的执行计划 —— 放行它继续执行（与界面 agent 面板的「批准」同一个动作）。',
    '何时用：角色提交了执行计划（任务停在 awaiting_approval），计划看着没问题，放它开工；',
    '外部 agent 接手一条挂起等批准的任务（此前只有界面能点，agent 只能干等）。',
    '何时不用：计划不对 —— 用 stratix_task_reject（驳回保持 awaiting_approval，可修订后重提）；',
    '任务还没提交计划（queued / running）—— 没有可批的计划（回 illegal_transition）；',
    '要停一条在跑的任务 —— 用 stratix_task_cancel；要追加指令 —— 用 stratix_task_steer。',
    '边界：只认 awaiting_approval 相位（core 的状态机裁决，工具不另写一套）；批准 = 任务回 running 续执行',
    '（app 层听 core 的 task.approved 事件接手续执行 —— 工具不自己起执行环）；',
    '批准需要当前副本的**活跃 driver 身份**（driver_not_active）与副本归属（不在当前副本的任务按 task_not_found 拒）；',
    '批准不改任务的目标 / 合同内容（那要用 steer 追加指令）。',
    '错误：task_not_found（任务不存在 / 不在当前副本）/ illegal_transition（任务不在待批准相位）/',
    'driver_not_active / invalid_arguments / internal_error（本进程没有 core 运行时接管这条命令）。',
  ].join('\n'),
  inputSchema: {
    type: 'object',
    properties: {
      task_id: { type: 'string', description: '任务 id（待批准的那条角色任务）。' },
      driver: {
        type: 'string',
        minLength: 1,
        maxLength: 100,
        description: '项目活跃驱动者标识；缺省使用当前 MCP 端点身份。',
      },
    },
    required: ['task_id'],
    additionalProperties: false,
  },
  errors: [
    'task_not_found',
    'illegal_transition',
    'driver_not_active',
    'invalid_arguments',
    'internal_error',
  ],
  readOnly: false,
  handler: async (args, host) => {
    const guard = guardTaskApproval(args, host, 'approve');
    if (guard.mode !== 'plain') {
      // 批准没有代位形态（身份豁免只在 reject 分支判）—— 上面守卫只可能回 plain，类型收窄用。
      throw new McpToolError('internal_error', '批准守卫不应返回代位形态（不应发生）');
    }
    const { taskId, previousStatus } = guard;

    // 只发命令：批准 / 驳回的相位迁移由 core 状态机裁决（工具侧不另写相位规则）。
    host.dispatchCommand({ type: 'task.approve', taskId });

    // 回读核对：命令通道是 fire-and-forget（runtime 不回传结果），只能靠状态差分确认落地。
    const after = (host.getWorldState().tasks ?? []).find((task) => task.id === taskId);
    if (!after) {
      throw new McpToolError('internal_error', '批准过程中任务从状态里消失了（不应发生）', {
        hint: '查服务端日志确认 core 运行时是否异常',
      });
    }
    if (after.status === 'awaiting_approval') {
      // 派发前后都是待批准 ⇒ core 没收下这条命令（本进程没有 core 运行时接管）。
      throw new McpToolError(
        'internal_error',
        '批准未落地：任务仍在待批准相位（本进程没有 core 运行时接管这条命令）',
        { hint: '确认 Stratix 运行时在本进程已启动后再批准' }
      );
    }
    return toToolResult({
      ok: true,
      data: {
        task_id: after.id,
        status: after.status,
        previous_status: previousStatus,
        approved: true,
        note:
          after.status === 'running'
            ? '计划已批准：任务回到 running 续执行（core 状态机裁决，app 层听 task.approved 事件接手）。'
            : `计划已批准：任务已离开待批准相位（当前 ${after.status} 相位）—— 批准动作由 core 状态机裁决。`,
        poll: {
          tool: 'stratix_task_status',
          args: { task_id: after.id },
        },
      },
    });
  },
};

/**
 * 计划驳回 —— 计划不对时说不行（与界面 agent 面板的「驳回」同一个动作）。
 *
 * 与取消分开：驳回是「看过计划后说不行」的显式裁决（保持 awaiting_approval 并写 rejectedAt），
 * 不是「排错了队」的取消（task.cancel）；可修订后重提，不进入终态。
 */
export const taskRejectTool: ToolSpec = {
  name: 'stratix_task_reject',
  domain: 'task',
  verb: 'reject',
  order: 4.3,
  description: [
    '驳回一条**待批准**的角色任务的执行计划 —— 计划不对，说不行，任务保持 awaiting_approval（与界面 agent 面板的「驳回」同一个动作）。',
    '何时用：角色提交了执行计划（任务停在 awaiting_approval），计划跑偏 / 不合要求，别让它开工；',
    '外部 agent 接手一条挂起等批准的计划（此前只有界面能点，agent 只能干等）。',
    '代位拒收（@since task_1797772843838_10）：任务**已完成（completed）**、调用方不是本项目的活跃 driver、',
    '项目里有显式接管过的 driver 在册 ⇒ 本工具代位拒收这条交付 —— 任务照实落 failed（原因前缀「父会话拒收」，',
    '带拒收方与彼时活跃 driver），带 mission_id 的编组任务连带取消（cancelled 墓碑 + 取消审计检查点）。',
    '这是唯一能对 completed 任务说「不行」的口 —— 计划驳回对终态任务必然 illegal_transition。',
    '何时不用：计划没问题 —— 用 stratix_task_approve；',
    '任务还没提交计划（queued / running）—— 没有可驳的计划（回 illegal_transition）；',
    '要撤掉一条排队的任务 —— 用 stratix_task_cancel（那是撤单，不是裁决计划）。',
    '边界：只认 awaiting_approval 相位（core 的状态机裁决，工具不另写一套）；',
    '驳回 = 任务保持 awaiting_approval 并写 rejectedAt（计划原文留在 task.plan，可修订后重提）；',
    '驳回需要当前副本的**活跃 driver 身份**（driver_not_active）与副本归属（不在当前副本的任务按 task_not_found 拒）；',
    '代位拒收只在 completed + 非活跃 driver 命中 —— 活跃 driver 自己拒 completed 仍回 illegal_transition（裁决面不缺座）。',
    '错误：task_not_found（任务不存在 / 不在当前副本）/ illegal_transition（任务不在待批准相位）/',
    'driver_not_active / invalid_arguments / internal_error（本进程没有 core 运行时接管这条命令）。',
  ].join('\n'),
  inputSchema: {
    type: 'object',
    properties: {
      task_id: { type: 'string', description: '任务 id（待批准的那条角色任务）。' },
      driver: {
        type: 'string',
        minLength: 1,
        maxLength: 100,
        description: '项目活跃驱动者标识；缺省使用当前 MCP 端点身份。',
      },
      reason: {
        type: 'string',
        maxLength: 200,
        description:
          '拒收原因（代位拒收用；计划驳回忽略）：一句话说清哪里不行，落进失败原因与编组取消审计。',
      },
    },
    required: ['task_id'],
    additionalProperties: false,
  },
  errors: [
    'task_not_found',
    'illegal_transition',
    'driver_not_active',
    'invalid_arguments',
    'internal_error',
  ],
  readOnly: false,
  handler: async (args, host) => {
    const guard = guardTaskApproval(args, host, 'reject');
    if (guard.mode === 'proxy') {
      return proxyRejectCompletedTask(host, guard, guard.previousStatus);
    }
    const { taskId, previousStatus } = guard;
    const previousRejectedAt = (host.getWorldState().tasks ?? [])
      .find((task) => task.id === taskId)?.rejectedAt ?? null;

    host.dispatchCommand({ type: 'task.reject', taskId });

    const after = (host.getWorldState().tasks ?? []).find((task) => task.id === taskId);
    if (!after) {
      throw new McpToolError('internal_error', '驳回过程中任务从状态里消失了（不应发生）', {
        hint: '查服务端日志确认 core 运行时是否异常',
      });
    }
    if (after.status === 'awaiting_approval' && after.rejectedAt == null) {
      throw new McpToolError(
        'internal_error',
        '驳回未落地：任务没有 rejectedAt（本进程没有 core 运行时接管这条命令）',
        { hint: '确认 Stratix 运行时在本进程已启动后再驳回' }
      );
    }
    if (after.status === 'awaiting_approval' && after.rejectedAt === previousRejectedAt) {
      throw new McpToolError(
        'internal_error',
        '驳回未落地：rejectedAt 未更新（本进程没有 core 运行时接管这条命令）',
        { hint: '确认 Stratix 运行时在本进程已启动后再驳回' }
      );
    }
    return toToolResult({
      ok: true,
      data: {
        task_id: after.id,
        status: after.status,
        previous_status: previousStatus,
        rejected: true,
        rejected_at: after.rejectedAt ?? null,
        note: '计划已驳回：任务保持 awaiting_approval，可修订后重提；rejectedAt 与重提计数进入时间线。',
        poll: {
          tool: 'stratix_task_status',
          args: { task_id: after.id },
        },
      },
    });
  },
};

/**
 * 代位拒收的执行面（@since task_1797772843838_10 · 拒收路径落地，方案 A 定稿）。
 *
 * 前提：guardTaskApproval 已判过身份豁免（completed + 名册之外 + 有显式接管过的活跃 driver）。
 * 顺序（每步都先落地再走下一步，失败即抛，绝不假装成功）：
 *   ① 任务照实落 failed —— 经 host.taskWriter.proxyRejectTask（core 的状态机裁决 ——
 *      唯一受控终态开口 completed → failed，task.failed 事件 + warn Notice），
 *      失败原因 = proxyRejectionOutput（前缀「父会话拒收」 ⇒ 失败分类码 proxy_rejected，
 *      正文带拒收方与彼时活跃 driver）。缺端口 ⇒ internal_error（不假装）。
 *      why 不走 manager.failTask / rejectTask：fail 走的状态机「终态一律拒」（历史不改写
 *      的既有契约），reject 只认 awaiting_approval（计划面）—— completed 上两者都必然
 *      illegal_transition，这正是本单要补的缺口（由状态机的受控 proxyReject 动作补）。
 *   ② 编组面**不直连取消**：proxy_rejected 不在 hold 名单（mission-machine.ts 的
 *      HOLD_ON_TASK_FAILURE_CODES）⇒ missionDispositionForTaskFailure 判 `abort` ⇒ 既有
 *      task.failed 连坐链（task-service onMissionSettled → mission-report
 *      settleMissionFromTaskReport → cancelMissionWithAudit，source='task-failed'）会把带
 *      mission_id 的编组任务带去 cancelled 墓碑 —— 取消审计由连坐链自带，本工具不重复开火
 *      （直连会跟连坐链抢同一个终态，还会让检查点里出现两个取消来源）。
 * 回执带 substitute: true 与审计三件套（拒收方身份落在 output 正文与回执 —— 连坐取消审计
 * 只认 task-failed 来源，这是拒收方身份的唯一留痕处）。幂等：failTask 对已终态任务返回
 * null ⇒ internal_error（completed 只可能被代位拒一次 —— 第二次调用任务已不是 completed，
 * 豁免不再命中，走既有错误面，不会到这里）。
 */
function proxyRejectCompletedTask(
  host: McpHost,
  guard: ProxyRejectionGuard,
  previousStatus: string
) {
  const output = proxyRejectionOutput(guard.reason, guard.callerDriver, guard.activeDriver);
  const failed = host.taskWriter?.proxyRejectTask(guard.taskId, {
    reason: output,
    by: guard.callerDriver,
  });
  if (!failed) {
    throw new McpToolError(
      'internal_error',
      `代位拒收未落地：任务「${guard.taskId}」没有落成 failed（本进程没有 core 运行时接管写面，或任务已离开 completed）`,
      { hint: '确认 Stratix 运行时在本进程已启动；再用 stratix_task_status 看当前相位' }
    );
  }

  // 编组连带看一眼（只读）：给回执的 mission 字段一个如实的当下快照 —— 真正的取消动作
  // 由既有连坐链异步完成（见上 ②），本回执不承诺相位，只报告 mission_id 在不在。
  const missionId = failed.missionId ?? null;

  return toToolResult({
    ok: true,
    data: {
      task_id: failed.id,
      status: failed.status,
      previous_status: previousStatus,
      substitute: true,
      rejected_by: guard.callerDriver,
      active_driver: guard.activeDriver,
      failure_code: taskFailureCode({ status: failed.status, output: failed.output }),
      output: failed.output,
      mission_id: missionId,
      note: missionId
        ? '代位拒收已落地：任务落 failed（父会话拒收）；带 mission_id 的编组任务由失败连坐链取消（cancelled 墓碑 + 取消审计检查点，来源 task-failed）。'
        : '代位拒收已落地：任务落 failed（父会话拒收）；任务不带 mission_id，无编组可连带。',
      poll: {
        tool: 'stratix_task_status',
        args: { task_id: failed.id },
      },
    },
  });
}

/**
 * 代位拒收的守卫产出（@since task_1797772843838_10 · 拒收路径落地，方案 A）。
 *
 * `mode: 'proxy'`：调用方身份**不在**活跃 driver 名册、项目**有**活跃 driver 在册、
 *   任务**已 completed** ⇒ 身份豁免命中 —— 审计三件套齐了：拒收方（callerDriver）、
 *   彼时活跃 driver（activeDriver）、拒收原因（reason）。工具据此走
 *   「failTask + 取消编组」的代位分支，**不**派 task.reject（计划驳回只认在办相位，
 *   completed 上它必然 illegal_transition）。
 */
export interface ProxyRejectionGuard {
  readonly mode: 'proxy';
  readonly taskId: string;
  /** 守卫核对时的相位快照（豁免命中 ⇒ 恒 'completed'；回执 previous_status 用）。 */
  readonly previousStatus: string;
  readonly callerDriver: string;
  readonly activeDriver: string;
  readonly reason: string;
}

/** 守卫的普通产出（计划驳回 / 批准走的老路径）：判别字段 mode = 'plain'。 */
export interface PlainApprovalGuard {
  readonly mode: 'plain';
  readonly taskId: string;
  readonly previousStatus: string;
}

/** 审批守卫产出：普通路径 / 代位拒收二选一（判别字段 mode）。 */
export type ApprovalGuard = PlainApprovalGuard | ProxyRejectionGuard;

/** 代位拒收原因上限：检查点正文预算（码点）扣掉身份尾注后的余量（防超长文本进状态广播）。 */
const PROXY_REJECTION_REASON_MAX_CODE_POINTS = 200;

/**
 * 审批两件工具共用的前置闸（存在性 → 副本归属 → driver 归属 → 相位）。
 *
 * why 顺序照抄 `stratix_task_cancel` 的受控停止分支：先查得到（存在性是**查**出来的，不是判出来的），
 *   再查归属（副本），再查身份（driver），最后才轮到相位 —— 前面三道闸各有各的下一步
 *   （换 id / 切副本 / 接管 driver），不能混成一句话；相位的拒因要最具体，放在最后说。
 * why 相位判据只认 awaiting_approval：core 的 task.approve / task.reject 只认这一相位
 *   （core/task/manager.ts 的 approveTask / rejectTask → 状态机迁移）—— 工具侧判的是**同一件事**
 *   （好让回执说清「不是停不掉，是这一步本来就不该做」），不是另立一套规则。
 *
 * @returns 普通产出 {@link PlainApprovalGuard}：任务 id 与**派发前**的相位
 *   （回读对比用 —— 前后都是待批准 ⇒ 命令没人接管）；
 *   代位拒收命中时回 {@link ProxyRejectionGuard}（审计三件套：拒收方 / 彼时活跃 driver / 原因）。
 */
function guardTaskApproval(
  args: Readonly<Record<string, unknown>>,
  host: McpHost,
  action: 'approve' | 'reject'
): ApprovalGuard {
  const taskId = requireString(args, 'task_id');

  const state = host.getWorldState();
  const before = (state.tasks ?? []).find((task) => task.id === taskId);
  if (!before) {
    throw new McpToolError('task_not_found', `任务「${taskId}」不存在`, {
      hint: '用 stratix_world_snapshot 确认任务 id',
    });
  }

  // ① 副本归属：只审批**当前副本**的任务（其它副本的活儿归别的项目管）。
  const taskInstance = scopeOf(before.instanceId);
  const activeInstance = scopeOf(state.activeInstanceId);
  if (taskInstance !== activeInstance) {
    throw new McpToolError(
      'task_not_found',
      `任务「${taskId}」不在当前副本（${activeInstance}）里`,
      { hint: `该任务属于副本 ${taskInstance}；切到那个副本再${action === 'approve' ? '批准' : '驳回'}，或用 stratix_world_snapshot 确认任务 id` }
    );
  }

  // ② driver 归属：审批是编排动作（放行 / 否决一条角色任务的执行计划）⇒ 必须由该项目的**活跃 driver** 发起。
  const driver = normalizeTaskDriver(optionalString(args, 'driver')
    ?? host.defaultDriver
    ?? DEFAULT_EXTERNAL_TASK_DRIVER);
  if (!driver) throw new McpToolError('invalid_arguments', 'driver 不能含空白或控制字符，且最长 100 字');
  const driverRejection = host.drivers?.authorize(taskInstance, driver);

  // ②′ 身份豁免的代位拒收（@since task_1797772843838_10 · 拒收路径落地，方案 A）：
  //   调用方**不是**活跃 driver、项目**有**显式接管过的 driver 在册、任务**已 completed**
  //   ⇒ 放行为代位拒收（completed 交付的裁决面开口，计划面一字不松）。
  //   判据唯一出处 = @stratix-rts/task-engine 的 isProxyRejectionExempted（纯函数）；本处只做
  //   数据转译 —— 「在册」从 driver 名册直读（显式接管过 = updatedAt 非 null，缺省占位不算）。
  //   why 先判豁免再落 driver_not_active：豁免只在「名册之外」成立，名册之内（authorize 放行）
  //   照旧走计划驳回；awaiting_approval 的计划驳回**永远不豁免**（那是给执行者的可修订机会，
  //   身份纪律一字不松）—— completed + 名册之外时 driverRejection 必非 null，此分支与下方
  //   driver_not_active 拒绝互斥。
  //   reason 缺省口径与 missionCancelAuditNote 同款：不硬拒，落默认标注（入口硬拒会把
  //   「验证通过但复核说不行」这条最短的诚实路径打死）；上限 200 码点 —— 下游 output 与
  //   检查点正文还要拼身份尾注，别把 MAX_TASK_SUMMARY_LEN 的尾部预算吃穿。
  if (action === 'reject') {
    const driverState = host.drivers?.get(taskInstance);
    const exempted = isProxyRejectionExempted({
      status: before.status,
      activeDriver: driverState && driverState.updatedAt !== null ? driverState.driver : null,
      callerDriver: driver,
    });
    if (exempted) {
      const reason = optionalString(args, 'reason')?.trim() ?? '';
      if (countCodePoints(reason) > PROXY_REJECTION_REASON_MAX_CODE_POINTS) {
        throw new McpToolError(
          'invalid_arguments',
          `reason 超过 ${PROXY_REJECTION_REASON_MAX_CODE_POINTS} 码点上限`,
          { hint: '把拒收原因写短一点（一句话说清哪里不行）' }
        );
      }
      return {
        mode: 'proxy',
        taskId,
        previousStatus: before.status,
        callerDriver: driver,
        activeDriver: driverState!.driver,
        reason,
      };
    }
  }

  if (driverRejection) {
    throw new McpToolError('driver_not_active', driverRejection, {
      retryable: false,
      hint: `先用 stratix_driver_claim 为项目 ${taskInstance} 显式接管 driver=${driver}，或改用当前活跃 driver`,
    });
  }

  // ③ 相位：只有**待批准**的计划能批准 / 驳回。
  if (before.status !== 'awaiting_approval') {
    throw new McpToolError(
      'illegal_transition',
      `任务「${taskId}」当前是 ${before.status} 相位，只有待批准（awaiting_approval）的任务能${action === 'approve' ? '批准' : '驳回'}`,
      { hint: '先查 stratix_task_status 看当前相位：待批准的任务带 plan（等批准的计划），别的相位没有可批的计划' }
    );
  }

  return { mode: 'plain', taskId, previousStatus: before.status };
}

/**
 * 交付外链回填（@since task_1798285067365_129 · 演示 M1-C）。
 *
 * what：给一条任务回填外部链接（至少 PR URL）—— 结果信封的 `links` 段（可选、整键缺席）
 *   由此落地：旧信封（无 links）解析逐字段不变是硬要求，回填工具是唯一写入入口。
 *
 * how：落盘走 dataDir 下的**外链账本**（task-links.ts，与编组任务元数据账本同一类文件面）——
 *   why 不直写信封：交付后任务常已回收工作区（R1 情报），交付审计文件与 artifacts 不在
 *   本单写范围内；引擎零 IO，信封真相里 links 的**读取口径**（taskResultPrUrl）已在引擎钉死。
 *
 * 纪律：
 *   - 同 URL 幂等：同一任务重复挂同一 URL = 不追加重复条目（label 显式给了才更新），
 *     回执 `attached_new_link: false` 如实说明；
 *   - 非法 URL（非 http(s)、空串、纯空白）拒收 —— 判据只有一份（引擎的 normalizeTaskLinkUrl）；
 *   - 存在性：任务在 store（含收编）或 SQLite 里都找不到 ⇒ task_not_found（零写入）；
 *   - 单任务外链上限 LINKS_PER_TASK_LIMIT 条（上限是防线，不是静默截断）；
 *   - 进审计：每次回填 / 幂等命中都追加一行 jsonl 台账（task-links 审计，dataDir 下）；
 *   - 不改 service/**（另一单在改）、不碰 cli-transport、settle 管线不猜 PR。
 *
 * 错误：task_not_found / invalid_arguments / internal_error（无 dataDir 宿主 = 无处落盘）。
 */
export const taskAttachLinkTool: ToolSpec = {
  name: 'stratix_task_attach_link',
  domain: 'task',
  verb: 'attach-link',
  order: 4.4,
  description: [
    '给一条任务回填外部链接（PR URL 等）—— 结果信封的 links 段由此落地，演示战报卡的 PR 行与交付勋章脚注读它。',
    '何时用：交付已并入（PR 建好 / 合并），要把「这单的交付在哪个 PR」如实回填到任务上 —— 不猜、不编造，链接必须由回填动作给。',
    '何时不用：任务还没交付（PR 都没有）—— 先干活；要改任务状态或失败原因 —— 用 stratix_task_cancel / stratix_task_reject（本工具不改相位）。',
    '边界：同 URL 幂等（重复挂同一链接不追加重复条目）；非法 URL（非 http(s)、空串）拒收；每次调用进审计台账。',
    '错误：task_not_found（任务不存在）/ invalid_arguments（url 非法 / label 超上限 / 外链条数超上限）/',
    'internal_error（本进程没有数据目录，外链无处落盘）。',
  ].join('\n'),
  inputSchema: {
    type: 'object',
    properties: {
      task_id: {
        type: 'string',
        description: '任务 id（要回填外链的那条任务）。',
      },
      url: {
        type: 'string',
        minLength: 1,
        // 门事实回写（task_1798504449100_56 · S8）：normalizeTaskLinkUrl 只收 http/https ——
        //   pattern 表达「协议必须为 http:/https:」这一既有限制；URL 的其余合法性（可被
        //   new URL 解析）仍由 handler 的引擎纯函数裁决，广播面如实写不冒充全量。
        pattern: '^https?://\\S+$',
        description: '外链 URL（必须 http/https；trim 后判定，空串拒收）。示例：https://github.com/stratix-rts/stratix/pull/233',
      },
      label: {
        type: 'string',
        maxLength: TASK_LINK_LABEL_MAX_CODE_POINTS,
        description: `可选人话标签（如「修复 PR」；≤${TASK_LINK_LABEL_MAX_CODE_POINTS} 码点）。`,
      },
    },
    required: ['task_id', 'url'],
    additionalProperties: false,
  },
  errors: ['task_not_found', 'invalid_arguments', 'internal_error'],
  readOnly: false,
  handler: async (args, host) => {
    const taskId = requireString(args, 'task_id');
    const url = requireString(args, 'url');
    const label = optionalString(args, 'label');
    // URL 合法性先行（零副作用拒收）—— 判据与读侧共用引擎的那一份纯函数。
    if (!normalizeTaskLinkUrl(url)) {
      throw new McpToolError(
        'invalid_arguments',
        'url 必须是合法的 http(s) 链接（空串 / 纯空白 / 其它协议一律拒收）',
        { hint: '示例：https://github.com/stratix-rts/stratix/pull/233' },
      );
    }
    // 存在性闸：store（含在办残单收编）或 SQLite 账本都找不到 ⇒ task_not_found，零写入。
    const storeTask = findTaskForRead(host, taskId);
    const persistedTask = storeTask ? null : findPersistedTaskForRead(host, taskId);
    if (!storeTask && !persistedTask) {
      throw new McpToolError('task_not_found', `任务「${taskId}」不存在`, {
        hint: '用 stratix_world_snapshot 或 stratix_task_list 确认任务 id',
      });
    }
    // 落盘：没有 dataDir 的宿主（stdio 等）= 无处落盘 ⇒ 账本抛 internal_error（绝不假装回填过）。
    const dataDir = requireDataDirForTaskLinks(host);
    const before = readTaskLinks(dataDir, taskId);
    const hadLink = before?.links.some((link) => link.url === normalizeTaskLinkUrl(url)) ?? false;
    const record = attachTaskLink(dataDir, {
      taskId,
      url,
      ...(label !== undefined ? { label } : {}),
    });
    // 进审计（契约）：每次回填 / 幂等命中都留一行（谁、何时、哪条任务、哪个链接、是否新增）。
    //   写失败不炸回执（台账自己降级为日志）—— 外链本体已在账本里。
    void appendTaskLinkAudit(dataDir, {
      kind: 'task_link_attached',
      at: Date.now(),
      actor: host.defaultDriver ?? null,
      taskId: record.taskId,
      url: normalizeTaskLinkUrl(url)!,
      attachedNewLink: !hadLink,
    });
    return toToolResult({
      ok: true,
      data: {
        task_id: record.taskId,
        url: normalizeTaskLinkUrl(url),
        attached_new_link: !hadLink,
        links_total: record.links.length,
        links_max: LINKS_PER_TASK_LIMIT,
        links: record.links,
        note: '外链已回填：结果信封读口（stratix_task_result / REST /api/tasks/:id/result）经 links 段透出；演示战报卡 PR 行读同一份。',
        poll: {
          tool: 'stratix_task_result',
          args: { task_id: record.taskId },
        },
      },
    });
  },
};

/**
 * `stratix_task_assign` 的**导出面**（@since task_1798037696563_18 · mission_1797999789279_35）——
 *   底座工具（taskAssignToolBase）外面套一层：**派单失败 ⇒ 那条编组任务回 pending**。
 *
 * why 包在导出面而不是改底座：底座是一段上千行的受理链（十余处守门各抛各的错），
 *   在每一处失败点都补一句回退 = 十几个漏写点；包在**唯一出口**上 = 失败一次就问一次，
 *   一个漏写点都没有（这正是「守门在最外层」的老规矩）。
 *
 * 回退判据在 tools/assign-mission-rollback.ts：只在「这条编组任务零挂载 + 相位 running/confirmed」时动 ——
 *   已经派出去的活儿不跟着回退（正在干的活儿不会被悬空），已创建任务的成功路径零行为变化。
 *   另有一条**归因分档**（@since task_1798429805204_10 · mission_1798412611652_23）：
 *   **请求形状类**拒收（调用方这次请求本身不成立 —— 参数写错 / 合同形状不合法）**不回退** ——
 *   那条编组没病，它在等一次正确的派单；回退它既归因错误，又把「改对参数重试」这条正路
 *   堵死（重试会撞挂载闸 mission_pending_not_confirmed）。编组侧 / 环境侧的拒收照旧回退。
 *
 * 失败**原样抛出**：回退是补救，不是改写错误 —— 调用方拿到的仍是真实的失败原因。
 */
export const taskAssignTool: ToolSpec = {
  ...taskAssignToolBase,
  handler: async (args, host) => {
    try {
      return await taskAssignToolBase.handler(args, host);
    } catch (error) {
      const rollback = rollbackMissionOnAssignFailure(
        host,
        optionalStringOrNull(args as Record<string, unknown>, 'mission_id') ?? null,
        error
      );
      if (rollback.attempted) {
        console.warn(
          `[stratix_task_assign] 派单失败回退：编组任务「${rollback.mission_id}」` +
            (rollback.rolled_back
              ? '已回 pending（白占的在制名额已释放）'
              : `回退未生效（${rollback.reason}）`)
        );
      } else if (rollback.kind === 'request_shape') {
        // 请求形状类拒收 ⇒ **不回退**（@since task_1798429805204_10）：编组相位保持不变，
        //   调用方改对参数重试即可 —— 这一行是「为什么相位没动」的唯一可见线索。
        console.warn(
          `[stratix_task_assign] 派单失败但**不回退**（请求形状类拒收）：编组任务「${rollback.mission_id}」` +
            '相位保持不变 —— 改对参数重试即可（把编组打回 pending 只会堵死这条重试正路）'
        );
      }
      throw error;
    }
  },
};

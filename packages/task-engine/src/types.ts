export const MAX_SELECTION_SIZE = 256;
export const MAX_MISSION_CHECKPOINTS = 64;
export const MAX_MISSION_DEPENDENCIES = 32;
/**
 * 一条编组任务最多挂多少个标签（@since mission_1797126419047_14 R2）。
 * why 要有上限：标签随任务进 WorldState 全量广播，无界标签能把一次广播撑爆。
 */
export const MAX_MISSION_LABELS = 16;
export const MISSION_PRIORITIES = ['P0', 'P1', 'P2', 'P3'] as const;
export type MissionPriority = (typeof MISSION_PRIORITIES)[number];
export const DEFAULT_MISSION_PRIORITY: MissionPriority = 'P2';
export const DEFAULT_MISSION_WIP_LIMIT = 2;
export const MAX_TASK_SUMMARY_LEN = 2_000;
export const MAX_TASK_PLAN_LEN = 8_000;
/**
 * @since v3.16 一条派发给角色的任务指令长度上限（**码点**，不是 UTF-16 code unit）。
 *
 * **单位：码点（Unicode code point），不是 UTF-16 code unit**（@since task_272）。
 * why 写死在这里：core 的 assignTask 守门、MCP 工具的入参校验（countCodePoints）、
 *   schema 的 maxLength 三处判的是同一个上限 —— 三处必须用同一把尺子。
 *   按 UTF-16 单元判时，一个星平面字符（emoji 等）占 2 个单元 ⇒ 19999 个 emoji 在工具侧
 *   （按码点）放行、在 core（按单元）拒收，同一批输入两侧结论相反（task_267_02 R2 观察）。
 *
 * @since task-engine-extract-s2：原定义在 @stratix/contracts（packages/contracts/src/core/types.ts）——
 *   本单把**值**下沉到任务域包（实现随之迁入包内），contracts 侧改为原样再导出，
 *   消费方 import 路径与取值逐字不变。
 */
export const MAX_TASK_PROMPT_LEN = 20_000;
/**
 * @since v3.27（task_051）{{prev_output}} 的截断上限（码点）。截断规则：**保头截尾** ——
 *   保留前 PREV_OUTPUT_MAX 码点，尾部替换为一行注明（文本在 pipeline.ts，属实现而非契约）。
 *   why 4000：MAX_TASK_PROMPT_LEN 是 20k，模板 + 议题 + 4k 前序输出后仍有充足裕量。
 *
 * @since task-engine-extract-s2：原定义在 @stratix/contracts —— 值下沉到任务域包，
 *   contracts 侧改为原样再导出（取值逐字不变）。
 */
export const PREV_OUTPUT_MAX = 4_000;

/**
 * @since v3.27（task_051）流水线站数上限（广播/落库体积必须有界；预设 2-3 站，自定义两站）。
 *
 * @since task-engine-extract-s2：原定义在 @stratix/contracts —— 值下沉到任务域包。
 */
export const MAX_PIPELINE_STEPS = 6;

/**
 * @since v3.27（task_051）流水线名长度上限（码点）。
 *
 * @since task-engine-extract-s2：原定义在 @stratix/contracts —— 值下沉到任务域包。
 */
export const MAX_PIPELINE_NAME_LEN = 64;

/**
 * @since v3.27（task_051）单站模板长度上限（码点）。渲染产物 = 模板 + 议题 + 截断后的
 *   前序输出（≤ PREV_OUTPUT_MAX + 注明行），三段和必须稳在 MAX_TASK_PROMPT_LEN 之内 ——
 *   8k 模板是留了双倍裕量的硬闸（超限在 validatePipelineSpec 被拒，不静默截断模板）。
 *
 * @since task-engine-extract-s2：原定义在 @stratix/contracts —— 值下沉到任务域包。
 */
export const MAX_PIPELINE_TEMPLATE_LEN = 8_000;

/**
 * @since v3.27（task_051）原始议题（{{task}} 的源文本）长度上限（码点）。
 *
 * @since task-engine-extract-s2：原定义在 @stratix/contracts —— 值下沉到任务域包。
 */
export const MAX_PIPELINE_ISSUE_LEN = 2_000;
/**
 * @since v3.25（task_049）计划挂起标记。plan-first 人设的任务 prompt 尾部指示 agent
 * 「先输出执行计划并以单独一行 PLAN_WAIT 结束」；app 层 task-service 在流结束后检测
 * 输出中**独占一行的**该标记（trim 相等）判定挂起，hud 任务输出面板显示时剥离该协议行。
 * 原定义在 core（core/types.ts）：它是 prompt 指令（app 拼）、挂起检测（app）与展示剥离（hud）
 * 三方共用的契约词，放任何一侧都会逼着另一侧跨层 import —— @since task-engine-extract-s2 归到
 * 任务域包（本文件），core 侧改为原样再导出，消费方 import 路径不变。
 */
export const TASK_PLAN_WAIT_MARKER = 'PLAN_WAIT';
export const DEFAULT_INSTANCE_ID = 'wsp_sandbox';

/**
 * @since mission_1798216997307_34（跨仓长链 R1）world 仓在兼容别名层的实例 id。
 *
 * why 兼容别名而不是新词表：仓归属的规范名是「项目 id」（owner 2026-12-15 21:43 裁定，
 *   见 docs/UBIQUITOUS-LANGUAGE.md §7），而任务行的归属维度（character_tasks.instance_id）
 *   迁移期仍是旧实例 id（数据库行不改写 —— project-data-paths.ts 的口径）。派发路由的
 *   落点必须是任务真正落库的那个维度 ⇒ 本词表用兼容别名层的实例 id，
 *   项目 id ↔ 实例 id 的映射单源仍在 src/app/services/project-data-paths.ts（canonicalInstanceId）。
 */
export const WORLD_INSTANCE_ID = 'wsp_world';
export const MIN_DECOMPOSITION_CHILDREN = 2;
export const MAX_DECOMPOSITION_CHILDREN = 6;
export const DEFAULT_MISSION_TOKEN_BUDGET_TOKENS = 200_000;
export const DEFAULT_MISSION_AUTOMATIC_REASSIGN_LIMIT = 3;

export type ProjectInstanceId = string;

/**
 * 编组任务相位词表（**唯一出处**）。
 *
 * @since task_1797009318241_10 新增 `awaiting_review`（待复核）——
 *   真机证据（**旧口径下的观测**，2026-12-07，专用实例 aea2050b）：挂 mission_id 的角色任务
 *   一进 completed，编组任务同一拍就 phase=done，而父会话的复核 / 合并 / 发版验证全发生在 done 之后 ——
 *   板上 done 不等于已落地。`awaiting_review` 把「活干完了」与「父会话复核后显式关单」拆成两拍。
 *
 * 相位语义（改 done 那一拍的事，其余相位不变）：
 *   draft → pending → confirmed → running → awaiting_review → done
 *   （running → awaiting_review 是任务完成回报；awaiting_review → running 是返修回路；
 *     awaiting_review → done 只有显式关单一条路；cancelled 可从任一在办相位进入。
 *     token 超阈值时 confirmed 会停到父会话再次显式确认；manualReviewReason 把
 *     awaiting_review 进一步标识为自动重派超限后的人工评审。）
 */
export const MISSION_PHASES = [
  'draft',
  'pending',
  'confirmed',
  'running',
  'halted',
  'awaiting_review',
  'done',
  'cancelled',
] as const;
export type MissionPhase = (typeof MISSION_PHASES)[number];

export type MissionTokenEstimateTier = 'unknown' | 'small' | 'medium' | 'large' | 'xlarge';

export interface MissionTokenEstimate {
  readonly tier: MissionTokenEstimateTier;
  readonly kind: string;
  readonly sampleCount: number;
  readonly medianTokens: number | null;
  readonly sourceMissionIds: readonly string[];
  readonly reason: string | null;
}

export interface MissionTokenBudget {
  readonly estimatedTotalTokens: number;
  readonly thresholdTokens: number;
  readonly unknownEstimates: number;
}

export interface MissionBrief {
  readonly requirements?: string;
  readonly acceptance?: string;
  readonly deliverables?: string;
  readonly constraints?: string;
}

export interface MissionCheckpoint {
  readonly at: number;
  readonly note: string;
}

export interface MissionDecompositionChildRecord {
  /** 客户端 key：拆解计划内的稳定标识，重进状态后据此关联子任务。 */
  readonly key: string;
  /** 物化出的子 mission id。 */
  readonly missionId: string;
}

export interface MissionDecompositionRecord {
  /** 拆解时间戳。 */
  readonly at: number;
  /** 按输入顺序排列的 key -> missionId 映射。 */
  readonly children: readonly MissionDecompositionChildRecord[];
}

export interface MissionView {
  readonly id: string;
  readonly title: string;
  readonly phase: MissionPhase;
  readonly unitIds: readonly string[];
  readonly createdAt: number;
  readonly brief?: MissionBrief;
  readonly checkpoints?: readonly MissionCheckpoint[];
  readonly dependsOn?: readonly string[];
  readonly priority?: MissionPriority;
  /**
   * 任务级标签（@since mission_1797126419047_14 R2）—— 受控词表里的 `<命名空间>:<名字>`
   * （四个命名空间 kind / lang / domain / skill；词表由 stratix_label_define 维护）。
   *
   * why 此前没有：标签只挂在 worker 画像上，任务本体的聚合只能靠标题关键词 grep。
   * 缺省 = 没挂标签（与其余可选字段同一口径：缺省即无键）。
   */
  readonly labels?: readonly string[];
  readonly instanceId?: ProjectInstanceId | null;
  readonly parentId?: string | null;
  /**
   * 返修回挂标注（@since task_1797652285353_5）：本单被叫停（cancelled）后接替它的
   * 新编组任务 id —— 返修按纪律立成**新编组任务**独立派单（R2 模式），父聚合收敛按
   * 替代单相位判定（convergeParentMissionCompletion：替代单 done ⇒ 本单收敛；
   * 替代单在办 ⇒ 父门继续挡，回挂不是橡皮图章）。缺省即无键（与其余可选字段同一口径）。
   */
  readonly supersededBy?: string;
  readonly decomposition?: MissionDecompositionRecord;
  readonly tokenEstimate?: MissionTokenEstimate;
  readonly tokenBudget?: MissionTokenBudget;
  readonly automaticReassignCount?: number;
  readonly automaticReassignLimit?: number;
  readonly manualReviewReason?: 'automatic-reassign-limit';
  /**
   * 编组挂起留痕（§6 连坐表口径：「halt → 在跑 task 会话 interrupt → held（留现场）」，挂起
   * 可逆 —— resume 回原相位）。**只挂起编组自己**：挂载的角色任务不跟着改相位（照 core 口径
   * 「叫停不停挂载任务」），级联 interrupt 由编排面（MCP 工具层）读快照逐条投递，不进相位机。
   *
   * why 可选字段（缺省 = 无键）：与 supersededBy / manualReviewReason 同一口径 —— 不挂起就
   *   不带键，老快照 / 老回执逐字不变，序列化面零回归。
   *
   * @since task_1798476695694_22（S3 T4 · §6 组 5 mission.halt/resume）。
   */
  readonly haltedAt?: number;
  /**
   * halt 入场的**自动恢复策略**（§2.2 halt{maxWaitSec?,onTimeout?}）：maxWaitSec 秒内没有
   * 显式 resume ⇒ 按 onTimeout 裁决。缺省（不带键）= 没有自动恢复策略（只等人显式 resume
   * —— 保守口径：治理文档没有现成拍板，宁可少自动动作）。裁决函数 = missionHaltTimeoutDecision。
   */
  readonly haltPolicy?: {
    /** 最长挂起等待（秒）；到点即按 onTimeout 裁决。正整数。 */
    readonly maxWaitSec: number;
    /** 超时动作：本批只实现 `resume`（自动恢复）；`cancel` 留位（本批不裁决，进则拒收）。 */
    readonly onTimeout: 'resume' | 'cancel';
  };
  /** 挂起前的相位（resume 的回退落点；挂起写面保证只在 confirmed/running/awaiting_review 上挂起）。 */
  readonly haltedFrom?: MissionPhase;
}

export type ConfirmDecision = 'accept' | 'reject';

export type TaskStatus =
  | 'queued'
  | 'running'
  | 'awaiting_approval'
  | 'completed'
  | 'failed'
  | 'cancelled';

/**
 * 依赖目录形态登记（@since task_1797274250204_3）—— 交付合同自带的**豁免登记**。
 *
 * why 落在合同上而不是只落在工作区登记处：工作区登记处（registry.json）由**派单方**在
 * 派单前就能写好的只有合同本身；合同是「谁派、派什么、允许什么」的唯一载体，
 * 把「本任务允许本地实目录依赖」写进合同 ⇒ 派单方一句话就能登记豁免，
 * 不需要另一条需要运维/父会话手工改登记处的旁路。
 *
 * 词表：
 * - 'symlink' —— 正常形态：工作区 node_modules 是指向共享依赖的软链（等价于缺省）。
 * - 'exempt_real' —— 本任务**已登记**豁免：node_modules 允许是本地实目录（真实 npm 实装
 *   或本地 overlay 物化），G2 不再因「依赖实目录未登记豁免」拒收。
 *
 * 缺省（undefined）= 未登记 = 沿用既有判定：实目录且无豁免 ⇒ 拒收（行为零变更）。
 */
export type TaskNodeModulesDependency = 'symlink' | 'exempt_real';

/**
 * 素材落点**登记**（@since mission_1798260743354_41）—— 素材类交付的**跨仓落点**声明。
 *
 * why 落在合同上：与 allowLargeFiles / nodeModulesDependency 同模式 —— 合同是「谁派、派什么、
 * 允许什么」的唯一载体，派单方一句话就能登记。
 *
 * why 需要这一份登记（事故实证 mission_1798259005997_33 / hunyuan R3）：素材类交付
 * （sprite / 贴图 / 音频等二进制资源）按**资源落点纪律**不进主仓（判例 7f1804e5：
 * sprites 树不得进主仓），实物落在**素材仓**（例：stratix-sprites）⇒ 交付 commit 天然
 * 不在主仓 master 血统上 ⇒ 血统闸恒判越线 ⇒ 编组任务关不了单 —— 父会话被迫
 * 'git merge -s ours' 空吸收血统（commit 4ec8068a）才关单（**绕过式 workaround**：
 * 主仓凭空多出一条无内容的血统边，素材实物仍在别处）。
 *
 * 派单方在合同上登记这份落点 ⇒ 血统闸按「战报入主仓 + 素材入登记仓」**双落点**判定放行：
 * 素材侧按本登记放行，主仓侧（战报 / 代码）仍按既有血统口径判 —— 纯代码交付一点不放宽。
 *
 * 口径：
 * - repo 必填：素材的归属仓标识（例：stratix-sprites）；
 * - commit / branch **至少给一个**：素材仓上可复算的锚点（**只有仓名没有锚点 =
 *   「听说收割过」，不可审计** ⇒ 归一面当场拒收，与外部归宿读口同一把尺）；
 * - paths 可选：素材路径前缀（仓内相对）—— 声明后只有命中它的改动算素材侧，
 *   落在声明之外的改动仍算主仓侧代码改动（血统门照旧要求它并回 master）；
 * - 缺省不传 = 未登记 = 既有血统闸逐字不变。
 */
export interface TaskAssetLanding {
  /** 素材的归属仓标识（例：stratix-sprites）。 */
  readonly repo: string;
  /** 素材仓上的归属提交（7..40 位十六进制）—— 外部仓里可复算的锚点。 */
  readonly commit?: string;
  /** 素材仓上的归属分支（commit 缺省时的另一把锚点）。 */
  readonly branch?: string;
  /** 素材路径前缀（仓内相对；段前缀匹配）—— 命中它的改动算素材侧。 */
  readonly paths?: readonly string[];
}

export interface TaskDeliveryContract {
  readonly allowedPaths: readonly string[];
  readonly forbiddenPaths: readonly string[];
  readonly verificationCommands: readonly string[];
  readonly allowEmptyDelivery?: boolean;
  /**
   * 超大文件**豁免登记**（@since task_1797390045006_1 · G2 交付体积守卫）。
   *
   * why 落在合同上：与 allowEmptyDelivery / nodeModulesDependency 同模式 ——
   * 合同是「谁派、派什么、允许什么」的唯一载体，派单方一句话就能登记豁免。
   * 显式 true ⇒ 超限交付放行，但 G2 审计留 `sizeGuard.exempted: true` + 完整超限清单
   * （豁免必须留痕，不能静默）；缺省 false ⇒ 单文件超阈值或总量超阈值即拒收
   * （size_limit_exceeded；背景事故 GH001：180.34MB 单文件被 pre-receive 拒推）。
   */
  readonly allowLargeFiles?: boolean;
  /**
   * 依赖目录形态的**豁免登记**（@since task_1797274250204_3）。
   *
   * 缺省 = 未登记 ⇒ 实目录依赖照旧拒收；显式 'exempt_real' ⇒ 该任务已获豁免。
   */
  readonly nodeModulesDependency?: TaskNodeModulesDependency;
  /**
   * G2 内置空白检查（`git diff --check`）的**豁免登记**（@since task_1797919170023_24）。
   *
   * why 落在合同上：与 allowLargeFiles / nodeModulesDependency 同模式 —— 真机捕获样例
   * （如 Windows 环境落库的行尾差异）会在已提交内容里产生合法的尾随空白，G2 的内置
   * 检查逐行判罚 ⇒ 整单被误判 verification_failed。派单方在合同上显式登记豁免路径，
   * G2 才把命中的判罚行从判罚集合里摘出（其余路径照旧判罚，红线零放宽）。
   *
   * 口径：
   * - 仅作用于 G2 内置空白检查这一条门禁，不影响任何合同命令判定；
   * - 条目为确定性路径前缀：`文件路径`（逐字相等）或 `目录`/`目录/`（目录前缀匹配）；
   * - 条目不得包含 `:`（判罚行定位 `文件:行` 用它切分，含冒号的条目无法判定）；
   * - 缺省不传 = 无豁免 = 判定行为逐字不变。
   */
  readonly whitespaceExemptPaths?: readonly string[];
  /**
   * 预置目录**登记**（@since task_1798177939438_15）。
   *
   * 预置目录是父会话在派出任务前预复制进任务 worktree 的**运行时依赖**
   * （如 `.kling-home` 凭据目录）：任务期间必然被写动，但它**永不属于交付物**。
   *
   * 口径：
   * - 条目为确定性路径前缀：`目录`（段前缀匹配，覆盖目录内全部文件与子路径）；
   * - 声明后由两层闸门强制排除：交付枚举点把命中条目从 changes 剔除
   *   （审计留 `presetPathExclusions`），集成合并面把 merge 带入的命中条目
   *   从集成分支的索引与工作树剔除（合并记录留痕）；
   * - 派单面会把 presetPaths 自动并入 allowedPaths（任务写动预置目录不算越界），
   *   但「排除」语义永远赢——写动了也进不了交付物与集成分支；
   * - 缺省不传 = 未登记 = 两层闸门零动作，全链路行为逐字不变。
   */
  readonly presetPaths?: readonly string[];
  /**
   * 已知副产物**豁免登记**（@since task_1798322048567_1 · 收尾快照副产物豁免）。
   *
   * why 落在合同上：与 presetPaths / whitespaceExemptPaths 同模式 —— 合同是
   *   「谁派、派什么、允许什么」的唯一载体，派单方一句话就能登记豁免。
   *
   * 背景（task_1798310733147_64 实证）：验收链 pretypecheck→sync:dev-fallback 会自动
   *   改写 `scripts/repo-split/dev-fallback-manifest.json`（worldRoot 相对形态 +
   *   sourceBlob 漂移），该文件不在合同写范围 ⇒ worker 只能发 blocking 提问停机等
   *   父会话裁决「快照排除还是收录」，收尾多一轮往返。
   *
   * 口径：
   * - 条目为确定性路径前缀：`文件路径`（逐字相等）或 `目录`/`目录/`（目录前缀匹配，
   *   与 presetPaths 同一把尺：matchesPathPrefix 段前缀）；
   * - 收尾生成 WIP 快照/交付 diff **之前**，命中条目按登记基点（baseCommit）内容级恢复，
   *   使其不进交付 diff 与快照（未声明豁免、副产物出现在 diff 里 ⇒ 维持现状）；
   * - 「要豁免」由「登记了条目」本身表达 —— 不另设布尔开关；
   * - 缺省不传 = 未登记 = 全链路行为逐字不变（零回归）。
   */
  readonly sideEffectExemptPaths?: readonly string[];
  /**
   * 素材落点**登记**（@since mission_1798260743354_41）—— 素材类交付的跨仓落点声明。
   *
   * 口径：
   * - 缺省 = 未登记 = 血统闸按既有口径逐字不变（纯代码交付一点不放宽）；
   * - 登记了 ⇒ 血统闸按「战报入主仓 + 素材入登记仓」双落点判定：素材侧按登记放行，
   *   主仓侧仍按既有血统口径判（落在素材路径声明之外的改动仍要并回 master）。
   */
  readonly assetLanding?: TaskAssetLanding;
}

export interface TaskWorkspaceSpec {
  readonly baseRef?: string;
  readonly branch?: string;
  readonly retain?: boolean;
  readonly delivery?: TaskDeliveryContract;
  /**
   * 附加可写仓路径（绝对路径数组；@since task_1797877158370_79）。
   *
   * why 落在工作区声明上：这条任务要在**任务 worktree 之外**的另一个仓里干活
   *   （world 仓 / LPC 素材仓）—— 那个仓不在只读根的白名单里 ⇒ worker 的
   *   `git switch -c` 写 .git/refs 撞 EROFS（只读文件系统），一条交付都落不下
   *   （事故 task_1797865668123_59：父会话只能手工把 world 仓克隆进
   *   execution/data/world-clone 才解堵）。派单方在合同里点名这些仓路径
   *   ⇒ 沙箱给它们各开一个**可写**洞（bwrap --bind），git 写 refs 就不撞只读根了。
   *
   * 口径：
   *   - 缺省 = **不带**（键都不物化）⇒ 沙箱 bind 清单与本字段引入前**逐字相同**（零回归）；
   *   - 每项必须是**绝对路径**、禁 `..` 段、禁 `.git` 段、禁 `/`、禁落在
   *     `/proc`·`/dev` 之下（校验在派单面**零副作用拒收**，沙箱侧纵深防御再判一次）；
   *   - 只影响**可写面**，不改写范围审计（G2 仍按 delivery.allowedPaths 判仓内越界）。
   */
  readonly extraRwPaths?: readonly string[];
}

/**
 * 重开记录链的一环（@since task_1798458602204_9 · S3 T1 · docs/design/mcp-surface-final-spec.md
 *   §6 组 3「task.reopen」/ §2.1 注记**选项 C**）：任务从终态原位复活（failed / cancelled → queued）
 *   那一刻，把**上一轮终态记录**（相位 / 收尾时刻 / 收尾文本）与复活事实（谁 / 何时 / 为什么）
 *   原封不动记下 —— 原终态事实不改写，复活是一次**受控迁移边**，历史在任务本体上可查。
 */
export interface TaskReopenRecord {
  /** 复活前的相位（只有 failed / cancelled 可复活）。 */
  readonly fromStatus: TaskStatus;
  /** 复活前的收尾时刻（endedAt；无 = null）。 */
  readonly endedAt: number | null;
  /** 复活前的收尾文本（output 摘要；失败原因 / 撤单原因都在这里）。 */
  readonly output: string;
  /** 复活时刻（毫秒时间戳）。 */
  readonly reopenedAt: number;
  /** 重开理由（调用方给的，trim 后非空）。 */
  readonly reason: string;
  /** 重开方标识（活跃 driver）。 */
  readonly by: string;
}

/** 重开记录链上限（任务本体只留最近 N 环；每环 output ≤ MAX_TASK_SUMMARY_LEN，防无限增长）。 */
export const MAX_TASK_REOPEN_HISTORY = 20;

export interface CharacterTask {
  readonly id: string;
  readonly characterId: string;
  readonly prompt: string;
  readonly status: TaskStatus;
  readonly createdAt: number;
  readonly startedAt: number | null;
  readonly endedAt: number | null;
  readonly output: string;
  readonly plan?: string;
  readonly missionId?: string | null;
  readonly instanceId?: ProjectInstanceId | null;
  readonly timeoutMs?: number;
  readonly idleTimeoutMs?: number;
  /**
   * openclaw 型执行体的**受理段（provision）快速失败窗口**（ms，可选，
   * @since task_1798591680085_7）：派单合同 provision_timeout_ms 随任务快照带过
   * （core 只原样带过），app 层执行时展开成 spawn options 的 per-task 受理段窗口；
   * 缺省（无键）= 服务级缺省 120000ms，行为与引入前逐字不变。持久化随 task_meta JSON
   * 既有车（不新增列）；历史行无此键按缺省归一。
   */
  readonly provisionTimeoutMs?: number;
  readonly maxOutputEvents?: number;
  readonly idempotencyKey?: string;
  readonly driver?: string;
  readonly workspace?: TaskWorkspaceSpec;
  /**
   * 参考图（派单时给的本地图片路径；派单**前**已校验：只接受允许目录内的现存图片）。
   *
   * @since mission_1796617749404_46（S1）：可选字段 —— 缺省 = 不带参考图（行为与旧版逐字不变）。
   * 形状与 `workspace` 同型（可选 + 缺省即缺省）：core 与本包都只**原样带过**，不解释、不校验 ——
   *   校验在派单前做（MCP 工具层 + 宿主端口，见 src/app/services/task-reference-files-node.ts）。
   */
  readonly referenceFiles?: readonly string[];
  /**
   * 任务来源（SAC A1）：`push` = 旧的派单式（派给某个角色，进它的 FIFO）；`pull` = 拉取式
   * （副驾只入队，worker 认领时才确定承接人）。**缺省 = push**（旧数据按缺省，不迁历史）。
   */
  readonly source?: TaskSource;
  /** SPEC 全文与版本（SAC A1）：pull 任务的合同本体；返修时 version 递增。 */
  readonly spec?: TaskSpec;
  /** 任务标签（SAC A1）：kind 必有，requires / excludes 可选。 */
  readonly labels?: TaskLabels;
  /** 任务族（决定比哪一维的能力档）。 */
  readonly family?: TaskFamily;
  /** 难度档（决定能力档够不够得着）。 */
  readonly difficulty?: TaskDifficulty;
  /** 需要的模态能力（如 vision）。 */
  readonly needs?: readonly string[];
  /** 风险类（决定合并要不要等人批准）。 */
  readonly risk?: TaskRisk;
  /** 优先级（第一排序键；词表复用 MissionPriority）。缺省按 DEFAULT_MISSION_PRIORITY。 */
  readonly priority?: MissionPriority;
  /** 池提示（副驾与人商量后的建议，匹配切片读）。 */
  readonly poolHint?: readonly string[];
  /** 认领记录（SAC A1）：认领时写入；过期后带 expiredAt 且 epoch 已递增。 */
  readonly claim?: TaskClaim;
  /** 流水线细分阶段（SAC A1）：任务相位不新增，阶段记在这里。 */
  readonly pipeline?: TaskPipeline;
  /** 评审任务的实现者线索（SAC FIX3 · F-11）：评审 worker 必须与实现者不同模型族。 */
  readonly reviewOf?: TaskReviewOf;
  /**
   * 任务目标（SAC E15）：爬山循环的状态（版本 / 相位 / 轮次 / 最优分）。
   * goal.phase 是 goal 自己的相位（GOAL_PHASES），**不是**任务相位 —— 任务相位词表不动。
   */
  readonly goal?: TaskGoal;
  /**
   * 工作链（SAC E16 · 会话衔接）：本任务当前 / 最近一条链的在档记录。
   * link.state 是链自己的状态词表（LINK_STATES），**不是**任务相位 —— 任务相位词表不动。
   */
  readonly link?: TaskLinkRecord;
  /**
   * 所属 program（SAC W4 · program 级 goal 编组）：可选 —— 挂了 program 的任务是它的叶子，
   * task 只挂 SPEC 合同，goal 由 program 的聚合推进（E15 的 task 级 goal 保留兼容）。
   * 缺省 = 不属于任何 program（读写口径与其余可空字段一致：缺省 = 无键）。
   */
  readonly programId?: string;
  /**
   * 任务类型（task-214 契约增补①）：**词表由项目类型包定义**（开发 / 教学 / 漫剧 / 调研 …），
   * core 与本包只**原样带过**，不解释、不校验。
   *
   * why 绝不用 prompt 猜类型：类型决定「工作地点 / 设施配方」（见 task-214 SYNTHESIS §1），
   *   猜出来的类型会让同一份工作在不同批次落进不同配方 —— 那是不可复现的。
   *   没给就是没给（缺省 = 无键），读口按 {@link resolveTaskKind} 归一到「通用工坊」。
   */
  readonly kind?: string;
  /**
   * 前置角色任务 id（task-214 契约增补⑧）：工序链只从真实依赖自下而上投影，
   * 项目类型包不预置执行顺序。缺省 = 无前置依赖。
   */
  readonly dependsOn?: readonly string[];
  /**
   * 批准时刻（task-214 契约增补②）：awaiting_approval → running 的迁移时刻（毫秒时间戳）。
   * null / 缺省 = 还没被批准过（老数据按缺省，不炸）。
   */
  readonly approvedAt?: number | null;
  /**
   * 取消时刻（task-214 契约增补②）：queued → cancelled 的迁移时刻（毫秒时间戳）。
   * null / 缺省 = 没被取消过（老数据按缺省，不炸）。
   *
   * @since task_1798237110467_6：在办撤单（父会话经 stratix_task_cancel 撤掉 running /
   *   awaiting_approval 的任务）也落这个字段 —— 「什么时候撤的」与「什么时候收尾的」
   *   是两个问题（与 failed 的 endedAt 分开的理由同款）。
   */
  readonly cancelledAt?: number | null;
  /**
   * 最近一次计划驳回时刻（task-214 契约增补⑦）。驳回不是终态：任务保持
   * awaiting_approval，可修订后重提；null / 缺省 = 从未驳回（老数据按缺省）。
   */
  readonly rejectedAt?: number | null;
  /**
   * 最近一次计划驳回的**代位拒收方**（@since task_1797772843838_10 · 拒收路径落地）。
   *
   * what：`stratix_task_reject` 以「非活跃 driver 的外部会话身份」拒收 completed 任务时
   *   记下的真实调用方标识（driver 名册之外的代位方，如 external:mcp 的父会话端点）；
   *   活跃 driver 自己驳回的走既有口径，这个键**缺省不带**。
   * why 是契约字段而不是只落在回执里：审计面（rejectedBy 谁拒的）要能从任务本体查证，
   *   不能只活在一次 MCP 回执里（终态不改写历史，回执翻篇就没处问了）。
   * 形状：非空字符串（调用方未标识时缺省 external:mcp，见 task.ts 的代位分支）；
   *   null / 缺省 = 从未代位拒收（老数据按缺省，不炸）。
   */
  readonly rejectedBy?: string | null;
  /** 计划重提次数（task-214 契约增补⑦）；每次重提同时追加 resubmitted 时间线事件。 */
  readonly resubmissionCount?: number;
  /**
   * 成果物清单（task-214 契约增补⑤）：**正式契约字段**（此前只有 DB 列，契约面没有）。
   * 缺省 = 无成果物（老数据按缺省，不炸）。
   */
  readonly artifacts?: TaskArtifacts;
  /**
   * 最近一次重开时刻（@since task_1798458602204_9 · S3 T1）：failed / cancelled → queued 的复活时刻。
   * null / 缺省 = 从未重开（老数据按缺省，不炸；有内容才出键 —— 既有键集逐字不变）。
   */
  readonly reopenedAt?: number | null;
  /** 重开次数（@since task_1798458602204_9 · S3 T1）：每次 reopen +1；缺省 = 从未重开。 */
  readonly reopenCount?: number;
  /**
   * 最近一次重开理由（@since task_1798458602204_9 · S3 T1）：调用方给的那一条（trim 后非空）；
   * 缺省 = 从未重开（有内容才出键）。
   */
  readonly reopenReason?: string;
  /**
   * 重开记录链（@since task_1798458602204_9 · S3 T1，设计 §2.1 注记选项 C）：每环是复活前的终态记录，
   * 只追加不改写，最多留 MAX_TASK_REOPEN_HISTORY 环；缺省 = 从未重开。
   */
  readonly reopenHistory?: readonly TaskReopenRecord[];
  /**
   * 挂起留痕（@since task_1798476695694_22 · S3 T4 §6 组 7 task.hold / resume）。
   *
   * ⚠️ **不是新相位**：TaskStatus 六值联合是冻结契约（src/core 的取值域测试钉它、SQLite
   *   CHECK 词表与镜像库 DDL 同构约束）⇒ 本单**不动相位机词表**，挂起是「status 原值不动 +
   *   这份可选留痕」—— resume 回原态 = 清掉这份键。挂起中的任务对派发泵是**冻结**的
   *   （§6 连坐表：halt → 在跑 task 冻结不派；resume 解冻可派），冻结的裁决面在编排面
   *   （认领 / 派发读 hold 在位与否），相位机不为它开第六态。
   *
   * 缺省 = 无键（从未挂起；与其余可选字段同一口径，老快照 / 老回执逐字不变）。
   */
  readonly hold?: TaskHoldRecord;
}

/**
 * 挂起留痕记录（{@link CharacterTask.hold} 的形状）：挂起时刻 / 原因 / 挂起前的相位 ——
 * resume 按 {@link TaskHoldRecord.previousStatus} 原样回退（§2.1：resume 回原态）。
 * previousStatus 只可能是三个在办值（queued / running / awaiting_approval —— hold 只认它们，
 * completed → hold 按既有 illegal_transition 拒收，见 task-machine 的 hold 动作）。
 */
export interface TaskHoldRecord {
  /** 挂起时刻（epoch ms）。 */
  readonly heldAt: number;
  /** 挂起原因（一句话）；调用方没带 ⇒ 缺省标注「调用方未携带」（不拒绝 —— 与取消审计同款）。 */
  readonly reason?: string;
  /** 挂起前的相位（resume 的回退落点）。 */
  readonly previousStatus: 'queued' | 'running' | 'awaiting_approval';
}

// ============================================================================
// 任务类型（kind）—— 词表由项目类型包定义
// ============================================================================

/**
 * 缺省任务类型（task-214 契约增补①）：项目类型包没给出类型时的回落值（「通用工坊」）。
 *
 * why 是**固定回落**而不是「按 prompt 猜」：类型决定设施配方，猜出来的类型不可复现 ——
 *   缺省就明说「这是通用活儿」，让读口知道它没有专属配方。
 */
export const DEFAULT_TASK_KIND = 'general';

/**
 * 归一任务类型（task-214 契约增补①）：空 / 空白 / 非串 ⇒ {@link DEFAULT_TASK_KIND}。
 *
 * why 不在这里校验「是不是包里的合法词」：词表住在项目类型包里，core 不认识那份词表 ——
 *   本包只保证「有一个可读的字符串」，合法性由给 kind 的那一侧（类型包）负责。
 */
export function resolveTaskKind(kind?: string | null): string {
  if (typeof kind !== 'string') return DEFAULT_TASK_KIND;
  const trimmed = kind.trim();
  return trimmed.length === 0 ? DEFAULT_TASK_KIND : trimmed;
}

// ============================================================================
// 成果物（artifacts）—— 正式契约
// ============================================================================

/** 成果物清单里的一个文件条目。 */
export interface TaskArtifactFile {
  /** 文件路径（相对工作区；形态由产出方给，契约只保证是串）。 */
  readonly path: string;
  /** 新增行数（缺省 = 未知 / 不适用）。 */
  readonly added?: number;
  /** 删除行数（缺省 = 未知 / 不适用）。 */
  readonly removed?: number;
}

/**
 * 成果物清单（task-214 契约增补⑤）：一条任务「产出了什么」的正式契约。
 *
 * why 要升为契约字段：此前成果物只有 DB 列（`character_tasks.artifacts`），
 *   契约面没有 ⇒ 读侧（世界层 / HUD / 回放）拿不到「这单做了什么」，只能看到一段文本输出。
 */
export interface TaskArtifacts {
  /** 产出文件清单（空数组 = 没有文件产出）。 */
  readonly files: readonly TaskArtifactFile[];
  /** 成果摘要（空串 = 无摘要）。 */
  readonly summary: string;
}

/** 空成果物清单（缺省值；引用共享 —— 只读对象，别改）。 */
export const EMPTY_TASK_ARTIFACTS: Readonly<TaskArtifacts> = Object.freeze({
  files: Object.freeze([]) as readonly TaskArtifactFile[],
  summary: '',
});

// ============================================================================
// 任务时间线（task_timeline）—— append-only、按天分区
// ============================================================================

/**
 * 时间线条目的事件类型词表（task-214 契约增补④）。
 *
 * why 与任务六态**分开**：时间线记的是「发生过什么」（含挂起 / 批准 / 成果清单这类
 *   中间拍），任务状态只记「现在是什么」—— 一个终态任务的时间线上有好几拍。
 */
export const TASK_TIMELINE_EVENT_TYPES = [
  'queued',
  'enqueued',
  'claimed',
  'started',
  'awaiting_approval',
  'approved',
  'rejected',
  'resubmitted',
  'completed',
  'failed',
  'cancelled',
  'artifacts',
] as const;
export type TaskTimelineEventType = (typeof TASK_TIMELINE_EVENT_TYPES)[number];

/** 时间线事件类型的判别（词表外一律 false —— 读口防御坏行）。 */
export function isTaskTimelineEventType(value: unknown): value is TaskTimelineEventType {
  return (
    typeof value === 'string' &&
    (TASK_TIMELINE_EVENT_TYPES as readonly string[]).includes(value)
  );
}

/**
 * 一条时间线条目（task-214 契约增补④）。
 *
 * append-only：条目一旦落盘**不可改**（改了就是毁证）—— 落盘口只有 append，没有 update。
 */
export interface TaskTimelineEntry {
  /** 任务 id。 */
  readonly taskId: string;
  /** 承接角色 id。 */
  readonly characterId: string;
  /** 事件类型（词表见 {@link TASK_TIMELINE_EVENT_TYPES}）。 */
  readonly type: TaskTimelineEventType;
  /** 事件时刻（毫秒时间戳）。 */
  readonly at: number;
  /** 分区日（本地日历日 'YYYY-MM-DD'；按天分区的键）。 */
  readonly day: string;
  /** 附加载荷（JSON 串；缺省 = 无 —— 例如成果清单事件的清单体）。 */
  readonly payload?: string;
}

/**
 * 时间线分区日（task-214 契约增补④）：事件时刻 → 本地日历日 'YYYY-MM-DD'。
 *
 * why 本地日而不是 UTC 日：回放给观众看的是「我们这边的今天」（与 day-replay 的口径一致）。
 * @param at 事件时刻（毫秒时间戳）。
 * @param offsetMinutes 时区偏移（分钟）；缺省 = 本机此刻的偏移。**测试传显式值**（时区无关）。
 */
export function taskTimelineDay(at: number, offsetMinutes?: number): string {
  const offset = offsetMinutes ?? -new Date(at).getTimezoneOffset();
  const shifted = new Date(at + offset * 60_000);
  const year = shifted.getUTCFullYear();
  const month = `${shifted.getUTCMonth() + 1}`.padStart(2, '0');
  const day = `${shifted.getUTCDate()}`.padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/**
 * 评审任务的实现者线索（SAC FIX3 · F-11）。
 * 评审任务用它记「这条评审针对的实现活儿是谁做的」，匹配时（`core/dispatch/match.ts`）据此排除
 * 与实现者同模型族的评审 worker 所在的池（族的词表 = 策略 `pools.*.modelFamilies`）—— 自己不评审自己。
 * - `family`：实现者的模型族，直接记；
 * - `pool`：实现者所在的池，族由策略里该池的 `modelFamilies` 给（池不在策略里 ⇒ 判不了，不做排除）；
 * - `taskId`（SAC C08）：被评审任务的 id —— 评审任务与被评审任务的链路，verdict 回读与幂等扫描都靠它。
 * 两个身份字段都不写 ⇒ 不做族排除（老任务按缺省）；写了的都计入排除。
 */
export interface TaskReviewOf {
  /** 实现者的模型族（如 `qwen`）。 */
  readonly family?: string;
  /** 实现者所在的池名（策略 `pools` 的键）。 */
  readonly pool?: string;
  /** 被评审任务的 id（SAC C08）：裁决回读时由它定位被评审任务；缺了只记事件、不驱动流水线。 */
  readonly taskId?: string;
}

// ============================================================================
// 拉取式任务（SAC A1）—— 字段形状与冻结常量
// ============================================================================

/**
 * pull 任务入队时的 `characterId` 占位值（SAC A1）。
 *
 * why 占位而不是把 characterId 放宽成可选：`CharacterTask.characterId` 在仓内二十余处被当
 *   `string` 读（任务泵的队列 / 忙闲键、单位忙闲派生、HUD 面板、MCP 回执、落库列 NOT NULL）——
 *   放宽成可选，每一处都要补空值分支。占位值让这些读口**天然落空**：按角色等值匹配的读口
 *   （队列键 / 单位 / 面板）永远不会命中它，任务对它们「不存在」。认领时若带 characterId 才改写。
 * why 带命名空间前缀：角色 id 由 core 造（`ch_…` / `<roleId>_<instanceId>`），带冒号的前缀
 *   不会与任何真实角色 id 撞车。
 */
export const PULL_TASK_UNASSIGNED_CHARACTER_ID = 'pool:unclaimed';

/** 任务来源：push（派给角色，缺省）/ pull（入队等认领）。 */
export type TaskSource = 'push' | 'pull';

/** 任务族（起始四类，DESIGN §15）。 */
export const TASK_FAMILIES = ['code', 'docs', 'ui', 'analysis'] as const;
export type TaskFamily = (typeof TASK_FAMILIES)[number];

/** 难度档。 */
export const TASK_DIFFICULTIES = ['simple', 'medium', 'hard'] as const;
export type TaskDifficulty = (typeof TASK_DIFFICULTIES)[number];

/** 风险类。 */
export const TASK_RISKS = ['low', 'medium', 'high', 'critical'] as const;
export type TaskRisk = (typeof TASK_RISKS)[number];

/** SPEC：全文 + 版本（返修时递增）+ 可选的作者与假设。 */
export interface TaskSpec {
  readonly text: string;
  readonly version: number;
  readonly author?: string;
  /** worker / 副驾写下的假设，交评审核对（DESIGN §15 决策 3）。 */
  readonly assumptions?: readonly string[];
  /** 返修轮追加的附注（SAC C07）：每轮一条门禁失败摘要（失败门禁名 + 日志首行），version 随之一并递增。 */
  readonly notes?: readonly string[];
}

/** 任务标签：kind 单值必有；requires / excludes 是 `<命名空间>:<名字>` 形状的标签。 */
export interface TaskLabels {
  readonly kind: string;
  readonly requires?: readonly string[];
  readonly excludes?: readonly string[];
}

/**
 * 认领记录（SAC A1）。
 * - epoch：fencing 计数，每次认领与每次过期都递增（旧 epoch 的后续调用一律拒）；
 * - leaseUntil：租约到期时刻，心跳续租；
 * - expiredAt：租约过期标记（本切片到期处理只做「标过期并递增 epoch」，相位不变）。
 */
export interface TaskClaim {
  readonly workerId: string;
  /** 认领时确定的承接角色（没有角色身份的池 worker 不带）。 */
  readonly characterId?: string;
  readonly epoch: number;
  readonly claimedAt: number;
  readonly leaseUntil: number;
  readonly wakeTicketId?: string;
  readonly expiredAt?: number;
}

/**
 * 流水线细分阶段（任务相位不新增，DESIGN §8.3）。
 * stage 是开放词表（`queued` → `implementing` → …；本切片用到 `queued` / `implementing` /
 * `lease_expired`），attempts 是认领（执行）次数。
 */
export interface TaskPipeline {
  readonly stage: string;
  readonly attempts: number;
  readonly lastError?: string;
  /** worker 显式交付时自报的提交号（SAC B04；只有拉取式任务会有）。 */
  readonly commit?: string;
  /** 最近一次挂起的阻塞提问（SAC B04：pipeline.stage = needs_copilot 时有值）。 */
  readonly question?: TaskPipelineQuestion;
  /**
   * 最近一次交付门禁运行的汇总文件路径（SAC C07）：
   * `<dataDir>/task-artifacts/<taskId>/gates/gates.json`，逐条日志在旁边的 `r<attempt>-<n>.log`。
   */
  readonly lastGateRun?: string;
  /** 门禁因交付 diff 命中保护路径而升档后的风险类（SAC C07；与任务自身的 risk 同值镜像）。 */
  readonly risk?: TaskRisk;
  /** 保护路径升档标记（SAC C07）：true = 这条任务的交付 diff 命中过 protectedPaths。 */
  readonly riskEscalated?: boolean;
}

/** 挂起的阻塞提问（SAC B04，stratix_task_question）—— 进「需要你」的 task_question 类别。 */
export interface TaskPipelineQuestion {
  readonly text: string;
  /** worker 提问时自带的假设（可以没有）。 */
  readonly assumption?: string;
  /** 任务域时钟的毫秒时间戳。 */
  readonly askedAt: number;
}

/** 认领租约缺省时长（15 分钟，DESIGN §8.1 的孤儿回收口径）。 */
export const DEFAULT_CLAIM_LEASE_MS = 15 * 60_000;

// ============================================================================
// 任务目标（SAC E15：goal 爬山循环）—— 字段形状与冻结常量
// ============================================================================

/**
 * goal 自己的相位（SAC E15）。**不是任务相位**：任务相位仍只有 TaskStatus 的六个取值，
 * goal.phase 挂在任务的 `goal` 字段上，是爬山循环自己的状态机 —— 两套词表零交集，
 * 取值域测试（core/goal）钉住这一点，防止有人把它误挂到任务相位上。
 */
export const GOAL_PHASES = ['climbing', 'converged', 'stalled', 'aborted'] as const;
export type GoalPhase = (typeof GOAL_PHASES)[number];

export function isGoalPhase(value: unknown): value is GoalPhase {
  return typeof value === 'string' && (GOAL_PHASES as readonly unknown[]).includes(value);
}

/** 触顶上限的缺省值（SPEC：maxRounds 缺省 5）。 */
export const DEFAULT_GOAL_MAX_ROUNDS = 5;
/** maxRounds 的合法上限（有界：goal 快照随任务进 WorldState / 落库，不收无界数字）。 */
export const MAX_GOAL_ROUNDS = 50;
/** goal 文本的码点上限（与任务指令 / SPEC 全文同一预算）。 */
export const MAX_GOAL_TEXT_LEN = 20_000;
/** goal 提案附注（rationale）的码点上限。 */
export const MAX_GOAL_RATIONALE_LEN = 2_000;

/**
 * 任务的目标（SAC E15）：任务可以带一个 goal 而不是一次性 SPEC —— worker 干一轮 →
 * 门禁/评审打分 → 按分数决定采纳或回滚 goal 的改写 → 继续爬，直到收敛或触顶。
 * 可选字段：没有 goal 的任务不进爬山循环（读写口径与其余可空字段一致 —— 缺省 = 无键）。
 */
export interface TaskGoal {
  /** 当前 goal 版本（迭代中被改写）。 */
  readonly text: string;
  /** 每次采纳 +1，回滚不变。挂载时从 1 起。 */
  readonly version: number;
  /** goal 自己的相位（非任务相位，见 GOAL_PHASES）。 */
  readonly phase: GoalPhase;
  /** 触顶上限（缺省 DEFAULT_GOAL_MAX_ROUNDS）。 */
  readonly maxRounds: number;
  /** 当前轮次：已完成的爬山轮数（挂载时 0，每推进一轮 +1）。 */
  readonly round: number;
  /** 历史最优分数（0–100；还没有任何一轮打分时为 null）。 */
  readonly bestScore: number | null;
  /**
   * 爬山轨迹 jsonl 的路径（`<dataDir>/task-artifacts/<taskId>/goal-trail.jsonl`）。
   * 缺省 = 没挂这个键，读写方按同一条缺省路径解析（路径规则只有一份，在消费方）。
   */
  readonly trailFile?: string;
  /**
   * 关单存档（@since task_1798476695694_22 · S3 T4 §6 组 6 goal.close）：外部显式关单
   * （goal-service 的 closeGoal，落既有 aborted 相位 —— GOAL_PHASES 词表本单不动）那拍的
   * 关单理由；爬到一半的 goal.text 已归位任务指令原文，被关掉的改写方向就记在这里。
   * 缺省 = 无键（不是 close 关的 aborted —— 泵失败轮的 aborted 不带这个键，两种来源可分）。
   */
  readonly closeSummary?: string;
}

// ============================================================================
// 工作链（SAC E16 · 会话衔接）—— 链状态是链自己的字段，**不是任务相位**（TaskStatus 词表不动）
// ============================================================================

/** 工作链的状态词表：open 在推进；stalled 爬山无果被关；closed 换思路被关（两态都是终态）。 */
export const LINK_STATES = ['open', 'stalled', 'closed'] as const;
export type LinkState = (typeof LINK_STATES)[number];

export function isLinkState(value: unknown): value is LinkState {
  return typeof value === 'string' && (LINK_STATES as readonly unknown[]).includes(value);
}

/**
 * 工作链的在档记录（SAC E16）：一个目标下按同一思路推进的一串动作 ——
 *   链挂在任务上（v1；program 级是后续）。会话的载体不是任务也不是池，是链：
 *   同任务同思路 → 续链上的会话；换思路 / 连续无果 → 关链开新链（产出物引用继承）。
 * 可选字段：没有链的任务不在任何衔接判定里（读写口径与 goal 一致 —— 缺省 = 无键）。
 */
export interface TaskLinkRecord {
  /** 链 id（开链时生成；一条任务同一时刻至多一条 open 链）。 */
  readonly linkId: string;
  /** 链挂在哪条任务上（v1 链级 = 任务级）。 */
  readonly taskId: string;
  /** 思路指纹（方案文本的哈希；同文本同值，换批次/换角度时调用方传不同指纹即触发换链）。 */
  readonly approachFingerprint: string;
  /** 链上复用的会话 id（结算时从 worker 信封回填；还没有 = 链刚开，衔接按 fresh 处理）。 */
  readonly sessionId?: string;
  /** 每轮分数（按轮追加；没有分数信号的轮不追加 —— 判据只在有分数时看）。 */
  readonly scoreHistory: readonly number[];
  /** 本链下已派发的轮数（开链的那一单算第 1 轮）。 */
  readonly rounds: number;
  /** 链状态（LINK_STATES 词表 —— 链自己的字段，不是任务相位）。 */
  readonly state: LinkState;
  /** 开链时刻（epoch ms）。 */
  readonly createdAt: number;
  /** 关链时刻（epoch ms）；open 链没有这个键。 */
  readonly closedAt?: number;
}

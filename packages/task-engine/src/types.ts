export const MAX_SELECTION_SIZE = 256;
export const MAX_MISSION_CHECKPOINTS = 64;
export const MAX_MISSION_DEPENDENCIES = 32;
export const MISSION_PRIORITIES = ['P0', 'P1', 'P2', 'P3'] as const;
export type MissionPriority = (typeof MISSION_PRIORITIES)[number];
export const DEFAULT_MISSION_PRIORITY: MissionPriority = 'P2';
export const DEFAULT_MISSION_WIP_LIMIT = 2;
export const MAX_TASK_SUMMARY_LEN = 2_000;
export const MAX_TASK_PLAN_LEN = 8_000;
export const DEFAULT_INSTANCE_ID = 'wsp_sandbox';
export const MIN_DECOMPOSITION_CHILDREN = 2;
export const MAX_DECOMPOSITION_CHILDREN = 6;

export type ProjectInstanceId = string;
export type MissionPhase = 'draft' | 'pending' | 'confirmed' | 'running' | 'done' | 'cancelled';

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
  readonly instanceId?: ProjectInstanceId | null;
  readonly parentId?: string | null;
  readonly decomposition?: MissionDecompositionRecord;
}

export type ConfirmDecision = 'accept' | 'reject';

export type TaskStatus =
  | 'queued'
  | 'running'
  | 'awaiting_approval'
  | 'completed'
  | 'failed'
  | 'cancelled';

export interface TaskDeliveryContract {
  readonly allowedPaths: readonly string[];
  readonly forbiddenPaths: readonly string[];
  readonly verificationCommands: readonly string[];
}

export interface TaskWorkspaceSpec {
  readonly baseRef?: string;
  readonly branch?: string;
  readonly retain?: boolean;
  readonly delivery?: TaskDeliveryContract;
}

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
  readonly maxOutputEvents?: number;
  readonly idempotencyKey?: string;
  readonly driver?: string;
  readonly workspace?: TaskWorkspaceSpec;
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

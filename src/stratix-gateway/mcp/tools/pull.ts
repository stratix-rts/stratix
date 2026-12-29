/**
 * 文件职责：拉取式任务的六件工具（SAC A1 三件 + SAC B04 三件）——
 *   `stratix_task_enqueue`（副驾入队：只把 SPEC 放进待领池，不派给任何角色）/
 *   `stratix_task_claim`（worker 原子认领：一步到位拿到 SPEC + 交付合同 + 隔离工作区）/
 *   `stratix_task_heartbeat`（给认领持有中的任务续租）；
 *   worker 协议（结局只能由 worker 显式声明，回合结束不算交付）：
 *   `stratix_task_complete`（交付：收尾成 completed）/
 *   `stratix_task_fail`（干不成：收尾成 failed，带原因码）/
 *   `stratix_task_question`（提问：阻塞的进「需要你」，非阻塞的只记事件、worker 继续干）。
 * 输入：enqueue = title / prompt（SPEC 全文）/ kind / 标签与档位 / 交付合同；
 *      claim = 唤醒票（wake_ticket）或自报的 worker_id；heartbeat = task_id；
 *      结局三件 = task_id + 各自载荷（summary / reason_code + detail / question + blocking）+ 与 claim 同一把尺的身份。
 * 输出：入队回执（标识 + 状态 + 查法 + 认领入口）/ 认领回执或候选清单 / 续租后的租约 / 结局回执。
 * 禁止事项：
 *   1. 绕过 core 总线直接写状态 —— 入队只发 HudCommand.task.assign（source = 'pull'），建单与相位由 core 裁决；
 *   2. 在工具侧另写一套认领裁决 —— 读-判-写在 app 层 task-service 的 claimPullTask（一次同步段）里，
 *      工具只做入参校验、鉴权回落与结果映射；
 *   3. 把唤醒票的 secret 回显进回执 / Notice —— 票是凭据，只进不出；
 *   4. 在这里查标签词表 —— 词表归调度代码化 A0，本工具只经可注入的 host.labelValidator 问一句在不在；
 *      不在 ⇒ unknown_label（与 stratix_label_define / stratix_worker_profile_set 同一枚码）；没挂校验口 = 只查形状；
 *   5. 把 claim / heartbeat 开给副驾 —— 副驾只入队（白名单见 copilot.ts；公共端点 /mcp 三件都有）；
 *   6. SAC B04：结局三件是 **worker 用的**，同样不开给副驾；持有校验（只对调用方持有的在办 pull 任务生效）
 *      不在工具侧重写一遍 —— 读-判-写在 app 层 task-service，工具只做入参校验、鉴权回落与结果映射。
 *
 * @since SAC A1（任务字段 + stratix_task_enqueue + 原子认领）。
 * @since SAC B04（worker 协议：stratix_task_complete / stratix_task_fail / stratix_task_question）。
 */

// 任务域的终态口径与标题上限只有包里那一份（与 tools/task.ts 同源）—— 这里不另抄。
import { dropSettledTasks, GOAL_TITLE_MAX, MAX_TASK_SUMMARY_LEN } from '@stratix-rts/task-engine';

import {
  crossInstancePoolUsage,
  staggerVerdict,
  taskPoolOf,
} from '../../../app/services/dispatch-instance-stagger';
import { RECOMMENDED_IDLE_TIMEOUT_MS } from '../../../app/services/idle-timeout-default';
import type { ReviewSubmitOutcome } from '../../../app/services/review-service';
import { normalizeTaskDeliveryContract } from '../../../app/services/task-delivery';
import type {
  PullClaimFailureCode,
  PullClaimOutcome,
  PullTaskResultFailure,
} from '../../../app/services/task-service';
import {
  checkFanout,
  deriveDefaultWiringScopePaths,
  fanoutTreeFacts,
  findTaskDeliveryPathViolation,
  resolveFanoutLimits,
  type FanoutDecision,
  type FanoutTreeFacts,
} from '../../../core/dispatch';
import { buildEventPacket } from '../../../core/needs-you/event-packet';
import { filterInstanceScope, scopeOf } from '../../../core/project/entity-scope';
import {
  MAX_REVIEW_FINDINGS,
  MAX_REVIEW_FINDING_NOTE,
  MAX_REVIEW_FILE_LENGTH,
  MAX_REVIEW_NOTE,
  REVIEW_DECISIONS,
  REVIEW_SEVERITIES,
  validateReviewVerdictInput,
} from '../../../core/review';
import {
  DEFAULT_EXTERNAL_TASK_DRIVER,
  hasTaskDriverControlCharacter,
  isPullTask,
  normalizeTaskDriver,
  PULL_TASK_FAIL_REASON_CODES,
} from '../../../core/task';
import {
  DEFAULT_CLAIM_LEASE_MS,
  DEFAULT_INSTANCE_ID,
  DEFAULT_MISSION_PRIORITY,
  DEFAULT_TASK_TIMEOUT_MS,
  MAX_TASKS,
  MAX_TASK_PROMPT_LEN,
  MISSION_PRIORITIES,
  PULL_TASK_UNASSIGNED_CHARACTER_ID,
  TASK_DIFFICULTIES,
  TASK_FAMILIES,
  TASK_RISKS,
  type CharacterTask,
  type TaskDeliveryContract,
  type WorldState,
} from '../../../core/types';
import {
  countCodePoints,
  optionalBoolean,
  optionalEnum,
  optionalInteger,
  optionalObject,
  optionalString,
  optionalStringArray,
  optionalStringOrNull,
  requireString,
} from '../args';
import { appendLedgerRecord, readLedgerRecords } from './append-only-ledger';
import { McpToolError, toToolResult } from '../envelope';
import type { McpHost, ToolSpec } from '../types';


/** 入队基点 ref 的缺省值（SPEC：base_ref 缺省 origin/master）。 */
const DEFAULT_PULL_BASE_REF = 'origin/master';
/** 单任务超时的合法上限（60 分钟）；下限保持 1000ms —— 与 task_assign 同一把尺。 */
const MAX_TASK_TIMEOUT_MS = 3_600_000;
const MAX_TASK_IDLE_TIMEOUT_MS = 3_600_000;
/** `claim:false` 最多回几条候选（SPEC：1–3）。 */
const MAX_CLAIM_CANDIDATES = 3;
/** 唤醒票 secret 的码点上限（现役票是 64 位十六进制；留余量，不卡死将来的格式）。 */
const MAX_WAKE_TICKET_LENGTH = 512;
/**
 * 作用域令牌的第二种载体（SAC B05b）：工具入参 `scope_token` —— 没有头载体能力的 worker
 * （如经嵌入式 exec 起的进程）随每次调用携带。与 `Authorization: Bearer` 头同一校验、同一口径，
 * 头优先于入参；键不存在时与此前逐字一致（legacy 判定不变）。
 * 作用域白名单里**已实现**的工具都声明它（worker 协议五件 + 只读四件 status/result/registry/capability_get，
 * SAC FIX5 · R3-03 半边收口）：guard 跑在 schema 门之前，但 schema 门（additionalProperties:false）
 * 会拒未声明的键 —— 不声明的话带令牌入参的调用过不了门，worker 被逼着把令牌摘掉（R3 的 E4-C）。
 */
export const SCOPE_TOKEN_ARG_PROPERTY = {
  type: 'string',
  minLength: 1,
  maxLength: MAX_WAKE_TICKET_LENGTH,
  description:
    '作用域令牌（st_…，认领回执里的 scope_token）的第二种载体：没有 Authorization 头载体能力的调用方随每次调用携带。'
    + '与 Authorization: Bearer 头同一校验（有效期、任务绑定），头里有令牌时这份被忽略（头优先）；'
    + '带了它 ⇒ 只能调作用域白名单里的工具、task_id 必须是令牌绑定的那一个，校验不过一律被拒（不退回无令牌路径）。',
} as const;
/** 一个标签 / 名字的码点上限（与 driver 标识同尺）。 */
const MAX_LABEL_LENGTH = 100;
/** 一条任务每类标签数组的条数上限（标签随 WorldState 全量广播 ⇒ 必须有界）。 */
const MAX_LABELS_PER_FIELD = 32;
/** base_ref 的码点上限（git 的 ref 名上限）。 */
const MAX_BASE_REF_LENGTH = 255;
/** 提问原文 / 假设的码点上限（提问随 pipeline 进 WorldState 全量广播 ⇒ 必须有界；与任务摘要同尺）。 */
const MAX_QUESTION_LENGTH = MAX_TASK_SUMMARY_LEN;

/**
 * 问题↔升级关联台账（@since task_1798470703170_16 · S3 T3 组 8）：stratix_task_question 带
 * escalate_id 时另落一行（{kind:'escalate_question_link', at, task_id, escalate_id, blocking, by}）——
 * 升级台账（escalations.jsonl）只追加不改写，关联事实走自己的文件（append-only 同一条纪律）。
 */
export const ESCALATE_QUESTION_LINKS_LEDGER_FILE_NAME = 'escalate-question-links.jsonl';
/** 提交号的码点上限（全长 sha1 是 40、sha256 是 64；留余量，不卡死将来的对象格式）。 */
const MAX_COMMIT_LENGTH = 100;
/** 提交号形状：恰好一段、不含空白（防把命令输出或多行文本粘进来）。 */
const COMMIT_SHAPE = /^\S+$/u;

/** 标签形状：<命名空间>:<名字>（两段都非空、不含空白、恰好一个冒号）。 */
const LABEL_SHAPE = /^[^\s:]+:[^\s:]+$/u;
/** 单个名字（kind / 模态 / 池提示）：非空、不含空白与冒号。 */
const BARE_NAME_SHAPE = /^[^\s:]+$/u;

/** core 入队分支拒收时发的 warn Notice 的开头（回读不到任务时据此分辨原因）。 */
const CORE_REJECTION_CAPACITY_PREFIX = '任务数已达上限';
const CORE_REJECTION_PROMPT_PREFIXES = ['任务指令过长', '任务指令不能为空'] as const;
/** core 入队分支的扇出闸拒收（SAC W1）：与工具侧先拒同一句话的开头（文案只有一份出处：core 通知）。 */
const CORE_REJECTION_FANOUT_PREFIX = '扇出闸拦截';

type Args = Readonly<Record<string, unknown>>;

/**
 * 标签校验：形状 + 词表。
 * why 词表经端口：词表归调度代码化 A0（落盘在 service 进程），本工具只保证「形状不对一律拒」；
 *   宿主挂了校验口才查词表，没挂 = 只查形状（stdio 等宿主与单测夹具不被词表卡死）。
 * why 词表外是 unknown_label 而不是 invalid_arguments：与词表 / 画像两件工具同一枚码（core/labels 的
 *   LabelValidation.code 同名），调用方拿到它就知道下一步是 stratix_label_define（action=list / add）。
 */
function checkLabel(label: string, key: string, host: McpHost): void {
  if (!LABEL_SHAPE.test(label) || countCodePoints(label) > MAX_LABEL_LENGTH) {
    throw new McpToolError('invalid_arguments', `参数 ${key} 的「${label}」不是 <命名空间>:<名字> 形状的标签`, {
      hint: '标签写成 <命名空间>:<名字>，例如 lang:ts / domain:gateway / skill:review',
    });
  }
  if (host.labelValidator && !host.labelValidator(label)) {
    throw new McpToolError('unknown_label', `标签「${label}」不在受控词表里`, {
      details: { unknown: [label] },
    });
  }
}

/** 数组的公共一段：条数上限 + 逐项校验；空数组按没给处理（可选字段不落空壳）。 */
function checkedList(
  items: readonly string[] | undefined,
  key: string,
  check: (item: string) => void
): readonly string[] | undefined {
  if (!items) return undefined;
  if (items.length > MAX_LABELS_PER_FIELD) {
    throw new McpToolError('invalid_arguments', `参数 ${key} 最多 ${MAX_LABELS_PER_FIELD} 项`);
  }
  for (const item of items) check(item);
  return items.length === 0 ? undefined : items;
}

/** 读取标签数组（requires / excludes）：形状 + 词表。 */
function optionalLabels(args: Args, key: string, host: McpHost): readonly string[] | undefined {
  return checkedList(optionalStringArray(args, key), key, (label) => checkLabel(label, key, host));
}

/** 读取名字数组（needs / pool_hint）：只查形状 —— 它们不是受控词表里的标签。 */
function optionalNames(args: Args, key: string): readonly string[] | undefined {
  return checkedList(optionalStringArray(args, key), key, (name) => {
    if (!BARE_NAME_SHAPE.test(name) || countCodePoints(name) > MAX_LABEL_LENGTH) {
      throw new McpToolError('invalid_arguments', `参数 ${key} 的「${name}」必须是单个名字（不含空白与冒号）`, {
        hint: `每项写一个名字，例如 ${key}:["vision"]`,
      });
    }
  });
}

/**
 * 交付合同（delivery 子对象）—— 必填规则与 task_assign 逐条同款（allowedPaths / verificationCommands 非空）；
 * 路径条目的空白检查与泵共用 core/dispatch 的谓词，其余路径规则过包里同一个归一。
 * why 本地一份而不从 tools/task.ts 导出：那边是模块私有函数，为新工具去改它的导出面 = 动既有工具的文件；
 *   两处同取 @stratix-rts/task-engine 的 normalizeTaskDeliveryContract，判定不会分叉。
 */
function requiredDelivery(value: Args): TaskDeliveryContract {
  const allowedPaths = optionalStringArray(value, 'allowedPaths');
  const forbiddenPaths = optionalStringArray(value, 'forbiddenPaths') ?? [];
  const verificationCommands = optionalStringArray(value, 'verificationCommands');
  if (!allowedPaths || allowedPaths.length === 0) {
    throw new McpToolError('invalid_arguments', 'delivery.allowedPaths 必须是非空 repo-relative 路径数组', {
      hint: '声明允许写入的精确文件或目录前缀，例如 delivery.allowedPaths:["src/app", "scripts/tool.py"]',
    });
  }
  if (!verificationCommands || verificationCommands.length === 0) {
    throw new McpToolError('invalid_arguments', 'delivery.verificationCommands 必须是非空命令数组', {
      hint: '给出会在任务 worktree 内真实执行的验收命令，例如 delivery.verificationCommands:["npm test -- --runInBand"]',
    });
  }
  const pathViolation = findTaskDeliveryPathViolation({ allowedPaths, forbiddenPaths });
  if (pathViolation) {
    const location = `delivery.${pathViolation.field}[${pathViolation.index}]`;
    throw new McpToolError(
      'invalid_arguments',
      `${location}「${pathViolation.entry}」含空白字符；每条路径必须单独作为数组一项，不按空白拆分`,
      { hint: '把多条路径写成独立数组项，例如 allowedPaths:["src/hud", "src/app", "tests"]' },
    );
  }
  let contract: TaskDeliveryContract;
  try {
    contract = normalizeTaskDeliveryContract({ allowedPaths, forbiddenPaths, verificationCommands });
  } catch (error) {
    throw new McpToolError('invalid_arguments', error instanceof Error ? error.message : String(error), {
      hint: '路径只接受非空 repo-relative POSIX 文件/目录前缀；禁止绝对路径、..、反斜杠和 .git',
    });
  }
  // 组合根接线缺省写域（@since task_1797513034002_65）：与 task_assign 同一份缺省清单
  // （core/dispatch/delivery-contract.ts 的 deriveDefaultWiringScopePaths）——
  // 两条派单通道各写一份必然漂移，漂移的后果是「一条通道放行、交付面判死」。
  // 幂等 + forbidden 压制优先由派生函数保证；门禁裁决逐字不动。
  const wiringDefaults = deriveDefaultWiringScopePaths(contract.allowedPaths, contract.forbiddenPaths);
  if (wiringDefaults.length === 0) return contract;
  return normalizeTaskDeliveryContract({
    ...contract,
    allowedPaths: [...contract.allowedPaths, ...wiringDefaults],
  });
}

/** driver / worker 标识的形状（同一把尺：trim 后 1..100 码点，不含空白与控制字符）。 */
function normalizeIdentity(value: string, key: string): string {
  const normalized = normalizeTaskDriver(value);
  if (!normalized) {
    throw new McpToolError('invalid_arguments', `${key} 不能含空白或控制字符，且最长 100 字`);
  }
  return normalized;
}

/** 缺省 driver = 当前 MCP 端点的身份（公共端点 external:mcp，副驾端点 ui-copilot）。 */
function resolveDriver(args: Args, host: McpHost): string {
  return normalizeIdentity(
    optionalString(args, 'driver') ?? host.defaultDriver ?? DEFAULT_EXTERNAL_TASK_DRIVER,
    'driver'
  );
}

/**
 * 鉴权回落（与 task_assign 同一把尺）：driver 不是该项目活跃驱动者 ⇒ driver_not_active。
 * 导出给同样要过活跃 driver 判定的工具用（调度策略 get / set，SAC FIX2 · A2-2）—— 判法只此一份。
 */
export function authorizeDriver(host: McpHost, driver: string): void {
  const instanceId = host.getWorldState().activeInstanceId ?? DEFAULT_INSTANCE_ID;
  const rejection = host.drivers?.authorize(instanceId, driver);
  if (rejection) {
    throw new McpToolError('driver_not_active', rejection, {
      retryable: false,
      hint: `先用 stratix_driver_claim 为项目 ${instanceId} 显式接管 driver=${driver}，或改用当前活跃 driver`,
    });
  }
}

/** 入队回执（受理回执：标识 + 状态 + 查法 poll + 认领入口）。 */
function enqueueReceipt(task: CharacterTask, title: string) {
  const workspace = task.workspace;
  return {
    task_id: task.id,
    title,
    status: task.status,
    source: task.source ?? null,
    /** 任务落进的副本（认领与候选都按副本过滤；大厅态入队落默认沙盒口径）。 */
    instance_id: task.instanceId ?? DEFAULT_INSTANCE_ID,
    kind: task.labels?.kind ?? null,
    requires: task.labels?.requires ?? [],
    excludes: task.labels?.excludes ?? [],
    needs: task.needs ?? [],
    pool_hint: task.poolHint ?? [],
    family: task.family ?? null,
    difficulty: task.difficulty ?? null,
    risk: task.risk ?? null,
    /** 没给优先级的任务按缺省档参与候选排序 —— 回执回的是**生效**的那一档。 */
    priority: task.priority ?? DEFAULT_MISSION_PRIORITY,
    mission_id: task.missionId ?? null,
    driver: task.driver ?? null,
    pipeline: task.pipeline ?? null,
    workspace: workspace
      ? {
          base_ref: workspace.baseRef ?? DEFAULT_PULL_BASE_REF,
          allowed_paths: workspace.delivery?.allowedPaths ?? null,
          forbidden_paths: workspace.delivery?.forbiddenPaths ?? null,
          verification_commands: workspace.delivery?.verificationCommands ?? null,
        }
      : null,
    timeout_ms: task.timeoutMs ?? DEFAULT_TASK_TIMEOUT_MS,
    idle_timeout_ms: task.idleTimeoutMs ?? null,
    queued_at: task.createdAt,
    poll: { tool: 'stratix_task_status', args: { task_id: task.id } },
    // 认领入口只指工具、不给 args：认领的入参是 worker 自己的凭据（唤醒票或 worker_id），入队方没有也不该有。
    claim: { tool: 'stratix_task_claim' },
  };
}

/** 扇出闸拦截的全套事实：判定结论 + 树事实 + 生效上限（回执 details 与事件包共用）。 */
interface FanoutBlock {
  readonly decision: Extract<FanoutDecision, { action: 'block' }>;
  readonly facts: FanoutTreeFacts;
}

/**
 * 入队口的扇出闸判定（SAC W1）：任务带 parent（mission_id）时，从**当下**状态取树事实，
 * 按调度策略的生效上限（逐池覆盖，A2 的读取口；宿主没挂策略服务 = 用缺省上限）判放不放。
 * 不带 parent（含 null）/ 父任务不在名册（存在性先验在它前面报 mission_not_found）⇒ null（不设闸）。
 * why 判定只在 fanout-gate 一份：MCP 先拒与 core 入队分支的复审是同一套算法，各写一遍必分叉。
 */
function fanoutBlockOf(
  state: WorldState,
  missionId: string | null,
  poolHint: readonly string[] | undefined,
  host: McpHost
): FanoutBlock | null {
  if (missionId === null) return null;
  const policy = host.dispatchPolicy?.get().policy;
  const limits = resolveFanoutLimits(policy, poolHint);
  const facts = fanoutTreeFacts(state.missions ?? [], state.tasks ?? [], missionId);
  if (facts === null) return null;
  const decision = checkFanout(facts, limits);
  return decision.action === 'block' ? { decision, facts } : null;
}

/**
 * 拦下的入队发一份副驾事件包（D11 管线，kind = fanout_blocked）：火过即忘，写失败不影响回执
 * （档案口缺席 = stdio 等宿主没有事件面，拒绝照旧，只是不留痕）。
 */
function emitFanoutBlockedEvent(
  host: McpHost,
  block: FanoutBlock,
  input: { readonly title: string; readonly spec: string; readonly missionId: string }
): void {
  const append = host.copilotEvents?.append;
  if (!append) return;
  const packet = buildEventPacket({
    kind: 'fanout_blocked',
    title: input.title,
    spec: input.spec,
    detail:
      block.decision.reason === 'depth'
        ? `父任务 ${input.missionId} 已在第 ${block.facts.depthOfParent} 层，新任务会到第 ${block.facts.depthOfParent + 1} 层（上限 ${block.decision.limit} 层）`
        : `父任务 ${input.missionId} 下已有 ${block.facts.activeSiblingsOfParent} 个活跃子任务（上限 ${block.decision.limit} 个）`,
    fanoutReason: block.decision.reason,
    fanoutLimit: block.decision.limit,
    fanoutParentId: input.missionId,
  });
  void append(packet).catch(() => {
    // 事件写失败不阻塞主流程（与 goal-service 的 emitEvent 同一口径）；这里没有 logger，静默留待档案口自己报。
  });
}

/** 扇出闸拦截的失败信封（details 给全：撞的哪条上限、父任务在哪层、名下几个活跃兄弟）。 */
function fanoutBlockedError(block: FanoutBlock, missionId: string): McpToolError {
  const { decision, facts } = block;
  return new McpToolError(
    'fanout_blocked',
    decision.reason === 'depth'
      ? `任务树深度超上限：父任务在第 ${facts.depthOfParent} 层，这条任务挂上去会到第 ${facts.depthOfParent + 1} 层（上限 ${decision.limit} 层）`
      : `每层并发超上限：父任务「${missionId}」下已有 ${facts.activeSiblingsOfParent} 个活跃子任务（上限 ${decision.limit} 个）`,
    {
      retryable: false,
      hint: '砍枝或提额：收掉父任务下的活跃子任务、或把任务挂到更浅的父任务（上到根）上；确要放宽就经 stratix_dispatch_policy_set 调高 fanout 上限（details.limit 是撞上的那条），再重新入队',
      details: {
        mission_id: missionId,
        reason: decision.reason,
        limit: decision.limit,
        depth_of_parent: facts.depthOfParent,
        active_siblings: facts.activeSiblingsOfParent,
      },
    }
  );
}

export const taskEnqueueTool: ToolSpec = {
  name: 'stratix_task_enqueue',
  domain: 'task',
  verb: 'enqueue',
  order: 29.6,
  description: [
    '把一件活放进待领池（拉取式任务）：只入队、不派给任何角色，等 worker 用 stratix_task_claim 认领时才定承接人。',
    '何时用：副驾和人商量出一件可独立交付的活（有明确的 SPEC、写范围与验收命令），交给池里的 worker 去干。',
    '何时不用：要指定某个角色立刻去干 —— 用 stratix_task_assign。',
    `边界：入队即返回，不等开工。title 必填（trim 后 1..${GOAL_TITLE_MAX} 码点、单行）；prompt 是 SPEC 全文（不含标题行）；`,
    `落库的需求全文 = "# <title>" + 空行 + prompt，拼接后整体上限 ${MAX_TASK_PROMPT_LEN} 码点。`,
    'kind 必填，传裸名字（如 tests / feature / review，不带 kind: 前缀）；requires / excludes 是 <命名空间>:<名字> 形状的标签（如 lang:ts）。',
    'kind / requires / excludes 必须在受控词表里（不在 ⇒ unknown_label，details.unknown 列出是哪些；先用 stratix_label_define 查词表 / 加标签）。',
    'delivery 必填：allowedPaths（非空）与 verificationCommands（非空），forbiddenPaths 可缺省为 []；认领时 Stratix 据此建隔离 worktree，base_ref 缺省 origin/master。',
    '组合根接线缺省写域：delivery 缺省放行一组「接线常客」文件（渲染/Electron 组合根、网关组合根、服务启动与任务执行接线、MCP 工具注册与端口类型）—— 显式清单已盖住的不重复追加，forbidden 盖住（或落在其内）的不放行（forbidden 压制优先），其余按普通路径前缀授权：门禁的 forbidden 优先与越界判死语义一字不动。',
    'allowedPaths / forbiddenPaths 每项只能是一条不含空白的路径；多条路径必须写成独立数组项。条目含空白时 invalid_arguments 零副作用拒收并点名条目，不按空白猜测拆分。',
    'priority（P0–P3）是候选排序的第一键，缺省按 P2；family / difficulty / risk / needs / pool_hint 原样落在任务上，匹配与池策略由后续切片读。',
    `timeout_ms 缺省 ${DEFAULT_TASK_TIMEOUT_MS}、上限 ${MAX_TASK_TIMEOUT_MS}；idle_timeout_ms 缺省不启用，传 0 用推荐默认 ${RECOMMENDED_IDLE_TIMEOUT_MS}。`,
    '任务落进当前活跃副本（回执 instance_id），计入该副本的在办任务上限；入队后相位 queued、pipeline.stage = queued。',
    'driver 是入队方的项目活跃驱动者标识（缺省 = 当前 MCP 端点身份）；外部 agent 先用 stratix_driver_claim 显式接管再携同一 driver 入队。',
    'mission_id 给了就把任务挂在那条编组任务上；编组任务不存在时拒收（mission_not_found），零副作用：不建单。',
    '任务树扇出闸（fanout）：带 mission_id 的入队，深度或每层活跃并发超上限会被拒（fanout_blocked，details 说明撞的是哪条）——',
    '上限缺省深度 3 层 / 每层 8 个，调度策略的 fanout 段可整体与逐池覆盖；被拦就砍枝（收子任务或挂更浅的父任务）或提额后重试。',
    '错误：invalid_arguments（title / prompt / kind / 标签形状 / 交付合同 / 超时越界、顶层或 delivery 内的未知字段）/',
    'unknown_label（kind / requires / excludes 不在受控词表，不可重试：先 stratix_label_define）/ driver_not_active（不可重试）/ mission_not_found（不可重试）/ fanout_blocked（不可重试：任务树扇出超上限，砍枝或提额后再入队）/ task_capacity_exceeded（可重试：在办任务到了上限）/ internal_error。',
  ].join('\n'),
  inputSchema: {
    type: 'object',
    properties: {
      title: {
        type: 'string',
        minLength: 1,
        description: `任务标题（必填）：trim 后 1..${GOAL_TITLE_MAX} 码点、单行。落库的需求全文 = "# <title>" + 空行 + prompt；候选清单与任务看板用这个标题。`,
      },
      prompt: {
        type: 'string',
        minLength: 1,
        maxLength: MAX_TASK_PROMPT_LEN,
        description: `SPEC 全文（任务指令原文，不含标题行）；拼接标题后整体上限 ${MAX_TASK_PROMPT_LEN} 码点。`,
      },
      kind: {
        type: 'string',
        minLength: 1,
        maxLength: MAX_LABEL_LENGTH,
        pattern: BARE_NAME_SHAPE.source,
        description: '任务类型（必填），传裸名字，如 tests / feature / review；不带 kind: 前缀。',
      },
      family: {
        type: 'string',
        enum: [...TASK_FAMILIES],
        description: '任务族（决定比哪一维的能力档）：code / docs / ui / analysis；缺省不标。',
      },
      difficulty: {
        type: 'string',
        enum: [...TASK_DIFFICULTIES],
        description: '难度档：simple / medium / hard；缺省不标。',
      },
      risk: {
        type: 'string',
        enum: [...TASK_RISKS],
        description: '风险类：low / medium / high / critical；缺省不标。',
      },
      priority: {
        type: 'string',
        enum: [...MISSION_PRIORITIES],
        description: '优先级 P0–P3，候选排序的第一键；缺省按 P2。',
      },
      needs: {
        type: 'array',
        items: { type: 'string', minLength: 1, pattern: BARE_NAME_SHAPE.source },
        maxItems: MAX_LABELS_PER_FIELD,
        description: '需要的模态能力（如 vision）；每项一个名字。',
      },
      requires: {
        type: 'array',
        items: { type: 'string', minLength: 1, pattern: LABEL_SHAPE.source },
        maxItems: MAX_LABELS_PER_FIELD,
        description: 'worker 必须有的标签，<命名空间>:<名字>，如 ["lang:ts"]。',
      },
      excludes: {
        type: 'array',
        items: { type: 'string', minLength: 1, pattern: LABEL_SHAPE.source },
        maxItems: MAX_LABELS_PER_FIELD,
        description: 'worker 不能有的标签，<命名空间>:<名字>。',
      },
      pool_hint: {
        type: 'array',
        items: { type: 'string', minLength: 1, pattern: BARE_NAME_SHAPE.source },
        maxItems: MAX_LABELS_PER_FIELD,
        description: '池提示（副驾与人商量后的建议，如 ["local"]）；每项一个名字。',
      },
      base_ref: {
        type: 'string',
        minLength: 1,
        maxLength: MAX_BASE_REF_LENGTH,
        description: '隔离工作区的基点 ref（分支 / 标签 / 提交号）；缺省 origin/master。',
      },
      timeout_ms: {
        type: 'integer',
        minimum: 1000,
        maximum: MAX_TASK_TIMEOUT_MS,
        default: DEFAULT_TASK_TIMEOUT_MS,
        description: `这条任务每轮 CLI 执行的超时（毫秒）；缺省 ${DEFAULT_TASK_TIMEOUT_MS}，上限 ${MAX_TASK_TIMEOUT_MS}。`,
      },
      idle_timeout_ms: {
        type: 'integer',
        minimum: 0,
        maximum: MAX_TASK_IDLE_TIMEOUT_MS,
        description: `连续无输出判死阈值（毫秒）。缺省不启用；传 0 使用推荐默认 ${RECOMMENDED_IDLE_TIMEOUT_MS}；正整数为自定义阈值。`,
      },
      mission_id: {
        type: ['string', 'null'],
        description:
          '关联的编组任务 id（必须来自 stratix_mission_create 的回执或 stratix_world_snapshot 的 missions 列表）；缺省 = 不挂编组任务。id 不存在 → mission_not_found（拒收，不建单）。',
      },
      driver: {
        type: 'string',
        minLength: 1,
        maxLength: MAX_LABEL_LENGTH,
        description: '项目活跃驱动者标识；缺省使用当前 MCP 端点身份。',
      },
      delivery: {
        type: 'object',
        // 子对象自己也要有 description：模型只看得到这段入参说明，缺了就是入参契约的缺口。
        description:
          '交付合同（必填）：allowedPaths（非空）与 verificationCommands（非空），forbiddenPaths 可缺省为 []。认领时 Stratix 据此建隔离 worktree。',
        properties: {
          allowedPaths: {
            type: 'array',
            minItems: 1,
            items: { type: 'string', minLength: 1 },
            description: '允许写入的 repo-relative 精确文件或目录前缀；每项一条、不含空白，多条路径写独立数组项；禁止绝对路径、..、反斜杠和 .git。',
          },
          forbiddenPaths: {
            type: 'array',
            items: { type: 'string', minLength: 1 },
            default: [],
            description: '禁止写入的 repo-relative 精确文件或目录前缀；每项一条、不含空白，多条路径写独立数组项；优先级高于 allowedPaths，缺省 []。',
          },
          verificationCommands: {
            type: 'array',
            items: { type: 'string', minLength: 1 },
            description: 'worker done 后在任务 worktree 内逐条真实执行的交付验证命令；全部 exit 0 才可 completed。',
          },
        },
        required: ['allowedPaths', 'verificationCommands'],
        additionalProperties: false,
      },
    },
    required: ['title', 'prompt', 'kind', 'delivery'],
    additionalProperties: false,
  },
  errors: [
    'invalid_arguments',
    'unknown_label',
    'task_capacity_exceeded',
    'driver_not_active',
    'mission_not_found',
    'fanout_blocked',
    'internal_error',
  ],
  readOnly: false,
  handler: (args, host) => {
    // ── 读取与校验：全部先于一切副作用（不建单、不发命令）──
    const title = requireString(args, 'title');
    // 换行按**原值**判：尾随换行 trim 后看不见，但它仍说明调用方没把标题当一行写。
    if (typeof args.title === 'string' && /[\r\n]/.test(args.title)) {
      throw new McpToolError('invalid_arguments', 'title 不能含换行', {
        hint: 'title 是一行短标题；展开的内容请写进 prompt',
      });
    }
    if (countCodePoints(title) > GOAL_TITLE_MAX) {
      throw new McpToolError('invalid_arguments', `title 超过 ${GOAL_TITLE_MAX} 码点上限`, {
        hint: `把标题压到 ${GOAL_TITLE_MAX} 码点以内；细节写进 prompt`,
      });
    }
    // 需求全文 = 标题首行 + SPEC 正文（与 task_assign 同一份拼法；pull 任务的 spec.text 就是它）。
    const prompt = `# ${title}\n\n${requireString(args, 'prompt')}`;
    // 长度判拼接后的全文：标题也占额度。
    if (countCodePoints(prompt) > MAX_TASK_PROMPT_LEN) {
      throw new McpToolError(
        'invalid_arguments',
        `prompt 拼接标题后超过 ${MAX_TASK_PROMPT_LEN} 码点上限`,
        { hint: '缩短 title 或 prompt 后重试' }
      );
    }

    // kind 是单值：受控词表里它归 kind:* 一类 ⇒ 词表校验按完整标签 kind:<名字> 问。
    const kind = requireString(args, 'kind');
    if (!BARE_NAME_SHAPE.test(kind) || countCodePoints(kind) > MAX_LABEL_LENGTH) {
      throw new McpToolError('invalid_arguments', `kind「${kind}」必须是单个名字（不含空白与冒号，不带 kind: 前缀）`, {
        hint: 'kind 传裸名字，例如 tests / feature / review',
      });
    }
    checkLabel(`kind:${kind}`, 'kind', host);
    const requires = optionalLabels(args, 'requires', host);
    const excludes = optionalLabels(args, 'excludes', host);
    const labels = { kind, ...(requires ? { requires } : {}), ...(excludes ? { excludes } : {}) };
    const family = optionalEnum(args, 'family', TASK_FAMILIES);
    const difficulty = optionalEnum(args, 'difficulty', TASK_DIFFICULTIES);
    const risk = optionalEnum(args, 'risk', TASK_RISKS);
    const priority = optionalEnum(args, 'priority', MISSION_PRIORITIES);
    const needs = optionalNames(args, 'needs');
    const poolHint = optionalNames(args, 'pool_hint');

    const deliveryValue = optionalObject(args, 'delivery');
    if (!deliveryValue) {
      throw new McpToolError('invalid_arguments', '入队必须声明交付合同 delivery', {
        hint: '传入 delivery: { allowedPaths: [...], verificationCommands: [...] }（forbiddenPaths 可缺省）',
      });
    }
    const delivery = requiredDelivery(deliveryValue);
    const baseRef = optionalString(args, 'base_ref') ?? DEFAULT_PULL_BASE_REF;
    // ref 会原样交给 git：挡掉选项形态（- 开头）与空白 / 控制字符，免得被当成 git 的参数。
    if (
      baseRef.startsWith('-') ||
      /\s/u.test(baseRef) ||
      hasTaskDriverControlCharacter(baseRef) ||
      countCodePoints(baseRef) > MAX_BASE_REF_LENGTH
    ) {
      throw new McpToolError('invalid_arguments', `base_ref「${baseRef}」不是合法的 ref`, {
        hint: 'base_ref 写 git 能解析的 ref（分支 / 标签 / 提交号），如 origin/master；缺省即 origin/master',
      });
    }

    const requestedTimeout = optionalInteger(args, 'timeout_ms', { min: 1000, max: MAX_TASK_TIMEOUT_MS });
    const requestedIdleTimeout = optionalInteger(args, 'idle_timeout_ms', {
      min: 0,
      max: MAX_TASK_IDLE_TIMEOUT_MS,
    });
    const idleTimeoutMs =
      requestedIdleTimeout === undefined
        ? undefined
        : requestedIdleTimeout === 0
          ? RECOMMENDED_IDLE_TIMEOUT_MS
          : requestedIdleTimeout;
    const missionId = optionalStringOrNull(args, 'mission_id') ?? null;
    const driver = resolveDriver(args, host);
    const state = host.getWorldState();

    // ── mission_id 存在性先验（零副作用）：不在名册里 = 不存在 ──
    if (missionId !== null && !(state.missions ?? []).some((mission) => mission.id === missionId)) {
      throw new McpToolError('mission_not_found', `编组任务「${missionId}」不存在`, {
        retryable: false,
        hint:
          'mission_id 必须来自 stratix_mission_create 的回执（或 stratix_world_snapshot 的 missions 列表）：先用 mission_create 建一条，或用 snapshot 查真实 id 后重试',
      });
    }

    // ── 扇出闸先拒（SAC W1，零副作用）：带 parent 的入队，深度 / 每层活跃并发超上限先拒（core 入队分支还会复审）──
    if (missionId !== null) {
      const fanoutBlock = fanoutBlockOf(state, missionId, poolHint, host);
      if (fanoutBlock) {
        emitFanoutBlockedEvent(host, fanoutBlock, { title, spec: prompt, missionId });
        throw fanoutBlockedError(fanoutBlock, missionId);
      }
    }

    // ── 鉴权与容量：与 task_assign 同一把尺（core 入队分支还会再守一次，这里是零副作用的先拒）──
    authorizeDriver(host, driver);
    const capacityScope = scopeOf(state.activeInstanceId);
    const scopedTasks = filterInstanceScope(state.tasks ?? [], capacityScope);
    const keptTasks = dropSettledTasks(scopedTasks, MAX_TASKS - 1);
    if (keptTasks.length >= MAX_TASKS) {
      // lane_busy holder（@since task_1798470703170_16 · S3 T3 组 9）：拒收带 occupants —— 谁占着队列
      //   （id + 相位，至多 20 条防回执爆炸），人不用再发一遍 list 就知道等谁收尾。
      throw new McpToolError('task_capacity_exceeded', `任务队列已满（上限 ${MAX_TASKS}）`, {
        hint: '等在办任务收尾后重试',
        details: {
          occupants: keptTasks.slice(0, 20).map((task) => ({ id: task.id, status: task.status })),
          occupants_total: keptTasks.length,
        },
      });
    }

    // ── 跨实例的池错峰先拒（@since task_1797322410195_8 · mission_1797235013353_49）──
    //   池 = 一组共用上游配额的模型通道；它的并发额度是**整个部署共用**的。
    //   而 core 的调度泵算「这个池此刻在办几个」时数的是**当前副本**的活
    //   （src/core/dispatch/pump.ts:909-913）⇒ 副本一多，同一个池的额度被按副本各算一份
    //   ⇒ 超发共享配额（本单要补的缺口）。这里按**跨实例**口径先拒：
    //   池的跨实例在办已达它在策略里的并发上限 ⇒ 本条先不入队（错峰：等这一波收尾）。
    //   可重试（task_capacity_exceeded，details.reason=pool_staggered）。
    //   why 只在**点了名**的池上生效：没点名就不知道它会去哪个池 ⇒ 不猜、不拦（fail-open）。
    //   why 单副本部署逐字不变：判据要求「还有别的副本占着这个池」才算争用（见判据模块），
    //     只有本副本占着 ⇒ 那是既有语义（core 的 pool_full 在派活时判），本闸不碰。
    //   why 判据只有一份：app/services/dispatch-instance-stagger.ts（跨实例口径的唯一出处）。
    const poolPolicy = host.dispatchPolicy?.get().policy;
    if (poolPolicy && poolHint !== undefined && poolHint.length > 0 && host.taskPoolUsage) {
      const usage = crossInstancePoolUsage(host.taskPoolUsage(), poolPolicy);
      const verdict = staggerVerdict(
        usage,
        poolPolicy,
        taskPoolOf({ poolHint }, poolPolicy),
        scopeOf(state.activeInstanceId)
      );
      if (!verdict.ok) {
        throw new McpToolError(
          'task_capacity_exceeded',
          verdict.detail ?? '该池的并发额度已满 —— 本次不入队',
          {
            retryable: true,
            hint: '同一池的多实例任务错峰：等这一波收尾后再入队，或换一个池（pool_hint）',
            details: {
              reason: 'pool_staggered',
              pool: verdict.pool,
              in_flight: verdict.inFlight,
              other_in_flight: verdict.otherInFlight,
              capacity: verdict.capacity,
            },
          }
        );
      }
    }

    // ── 入队：只发 core 命令，建单与相位由 core 状态机裁决 ──
    const before = new Set((state.tasks ?? []).map((task) => task.id));
    // 入队**前**的 Notice 快照：core 的拒收走 Notice（同步落库，回执据此分辨「没人接管」与「core 拒收」）。
    const noticeIdsBefore = new Set((state.notices ?? []).map((notice) => notice.id));
    host.dispatchCommand({
      type: 'task.assign',
      characterId: PULL_TASK_UNASSIGNED_CHARACTER_ID,
      prompt,
      missionId,
      timeoutMs: requestedTimeout,
      idleTimeoutMs,
      driver,
      source: 'pull',
      labels,
      ...(family !== undefined ? { family } : {}),
      ...(difficulty !== undefined ? { difficulty } : {}),
      ...(needs !== undefined ? { needs } : {}),
      ...(risk !== undefined ? { risk } : {}),
      ...(priority !== undefined ? { priority } : {}),
      ...(poolHint !== undefined ? { poolHint } : {}),
      // spec / pipeline 不传：core 入队分支的缺省就是 { text: 需求全文, version: 1 } 与 { stage: 'queued', attempts: 0 }。
      workspace: { baseRef, delivery },
    });

    // 回读核对：命令通道是 fire-and-forget，只能靠状态差分确认落地。
    const afterState = host.getWorldState();
    const created = (afterState.tasks ?? [])
      .filter((task) => !before.has(task.id) && isPullTask(task) && task.prompt === prompt)
      .pop();
    if (!created) {
      // 没落地：先看是不是 driver 在这一拍被换掉，再看 core 的拒收 Notice 说了什么。
      authorizeDriver(host, driver);
      const coreRejection = (afterState.notices ?? []).find(
        (notice) => !noticeIdsBefore.has(notice.id) && notice.level === 'warn'
      );
      if (coreRejection) {
        if (coreRejection.text.startsWith(CORE_REJECTION_CAPACITY_PREFIX)) {
          throw new McpToolError('task_capacity_exceeded', coreRejection.text, {
            hint: '等在办任务收尾后重试',
          });
        }
        if (CORE_REJECTION_PROMPT_PREFIXES.some((prefix) => coreRejection.text.startsWith(prefix))) {
          throw new McpToolError('invalid_arguments', coreRejection.text, {
            hint: '缩短 prompt（或 title）后重试：需求全文不合规，core 不建单',
          });
        }
        if (coreRejection.text.startsWith(CORE_REJECTION_FANOUT_PREFIX)) {
          // core 入队分支的扇出闸复审拦下（先拒没拦住 = 先拒与落地之间状态有变，或宿主策略口与 core 口径不一致）：
          // 按**落地后**的状态重算树事实（与 core 看到的同一拍）回信封；重算不出拦截 = 口径不一致，如实带 core 原话报内部错误。
          const block = fanoutBlockOf(afterState, missionId, poolHint, host);
          if (block === null || missionId === null) {
            throw new McpToolError('internal_error', `入队被 core 扇出闸拒收：${coreRejection.text}`, {
              hint: '入队口与 core 的扇出闸口径对不上（或判定与落地之间状态有变）：请查服务端日志，别改参数重试',
            });
          }
          emitFanoutBlockedEvent(host, block, { title, spec: prompt, missionId });
          throw fanoutBlockedError(block, missionId);
        }
        // 别的拒收（走到这里 = 驱动者守门拒：工具层的复查没拦住说明两处口径不一致）：
        // 如实带 core 的原话，不谎报成「没人接管」。
        throw new McpToolError('internal_error', `入队被 core 拒收：${coreRejection.text}`, {
          hint: '入队口与 core 的驱动者口径对不上（或 core 新增了拒收条件）：请查服务端日志，别改参数重试',
        });
      }
      throw new McpToolError('internal_error', '入队未落地：本进程没有 core 运行时接管这条命令', {
        hint: '确认 Stratix 运行时在本进程已启动后再入队',
      });
    }

    return toToolResult({ ok: true, data: enqueueReceipt(created, title) });
  },
};

/** 候选被排除的条目（线上名字是 snake_case：task_id / reason）。 */
function excludedView(entry: { readonly taskId: string; readonly reason: string }) {
  return { task_id: entry.taskId, reason: entry.reason };
}

/** 认领失败的结构化补充：服务给了哪些就带哪些（没有就不出 details 键）。 */
function claimFailureDetails(
  outcome: Extract<PullClaimOutcome, { readonly ok: false }>
): Readonly<Record<string, unknown>> | undefined {
  const details: Record<string, unknown> = {};
  if (outcome.reason !== undefined) details.reason = outcome.reason;
  if (outcome.excluded !== undefined) details.excluded = outcome.excluded.map(excludedView);
  // 钉死独立通道（m127）：taskId + detail **原样透传**（引擎侧人话措辞，不自造、不转拼写）——
  //   服务非空才给 ⇒ 无钉死 / 名册没给的回执 details 无此键（零回归）。
  if (outcome.units_pinned !== undefined) details.units_pinned = outcome.units_pinned;
  if (outcome.tasks !== undefined) details.tasks = outcome.tasks;
  // next_candidate 同款（既有精确断言「没有 ⇒ 键不存在」逐字保持）：null = 没有下一条，不出这个键。
  if (outcome.next_candidate) details.next_candidate = outcome.next_candidate;
  return Object.keys(details).length === 0 ? undefined : details;
}

/** 服务里并进 internal_error 的三个失败码（其余五个是认领专用码，原样透出）。 */
type PullClaimInternalCode = Extract<
  PullClaimFailureCode,
  'workspace_unavailable' | 'persist_failed' | 'invalid_request'
>;

/** 认领没提交、任务原样留在池里的两个服务失败码的下一步（workspace_unavailable 另算，见 claimInternalHint）。 */
const CLAIM_INTERNAL_HINTS: Record<Exclude<PullClaimInternalCode, 'workspace_unavailable'>, string> = {
  persist_failed: '同步落库失败，认领没提交，任务仍在队列里：稍后用同样的参数重试；持续失败请查服务端日志',
  invalid_request: '认领需要唤醒票（wake_ticket）或 worker_id',
};

/**
 * 服务里并进 internal_error 的那三个码各自的下一步。
 * why `workspace_unavailable` 分两种、下一步相反：提交**前**发现执行环缺件 ⇒ 认领没提交、任务还在队列里；
 *   提交**后**执行环境备不出来（隔离工作区建不出来 / 作用域令牌签发失败）⇒ 任务已按失败收尾。
 *   服务用 `claimed` 把两者分开，文案不许含糊（错误文案必须与真实触发条件一一对应）。
 */
function claimInternalHint(code: PullClaimInternalCode, claimed: boolean | undefined): string {
  if (code === 'workspace_unavailable') {
    return claimed
      ? '认领后执行环境没备齐（隔离工作区没建出来，或作用域令牌签发失败）：这次认领已提交，任务已按失败收尾（不在待领池里）——确认项目根可用、数据目录可写后让入队方重新入队'
      : '任务声明了隔离工作区，但执行环没有项目根或 worktree 托管器：让界面进入该项目副本后再认领；认领没提交，任务仍在队列里';
  }
  return CLAIM_INTERNAL_HINTS[code];
}

/**
 * 服务的失败码 → MCP 错误码。
 * why 五个认领专用码原样透出：它们各自给模型不同的下一步（重试 / 换候选 / 换票 / 放弃）。
 * why 其余三个并进 internal_error：附录 A 里没有它们的码，不凭空造码。
 */
function throwClaimFailure(outcome: Extract<PullClaimOutcome, { readonly ok: false }>): never {
  const code = outcome.code;
  switch (code) {
    case 'wake_ticket_invalid':
    case 'claim_conflict':
    case 'task_not_claimable':
    case 'no_claimable_task':
    case 'wake_receipt_mismatch':
      throw new McpToolError(code, outcome.message, { details: claimFailureDetails(outcome) });
    default:
      throw new McpToolError('internal_error', outcome.message, {
        hint: claimInternalHint(code, outcome.claimed),
      });
  }
}

export const taskClaimTool: ToolSpec = {
  name: 'stratix_task_claim',
  domain: 'task',
  verb: 'claim',
  order: 29.7,
  description: [
    '从待领池认领一件拉取式任务：一步到位拿到 SPEC 全文、交付合同与隔离工作区（worktree 路径 / 分支 / 基点提交）；认领是原子的。',
    '何时用：worker（池里的执行者）有空位、要领活干。带泵签发的唤醒票（wake_ticket）；没有票时自报 worker_id，',
    '鉴权退回 driver 授权（与 stratix_task_assign 同一把尺），回执 identity = driver-fallback。',
    '何时不用：只看池里有什么、先不领 —— 传 claim:false（仍要带 wake_ticket 或 worker_id：候选对每名 worker 不一样）。',
    '把活放进池里用 stratix_task_enqueue。',
    '边界：幂等 —— 同一张票重复认领、或同一 worker 已有在办任务时，回的是同一份回执（identity 标的是那条认领当时凭的凭据，不随这次调用改写），拿到的都能直接开工。',
    'scope_token：作用域令牌（st_…，明文只随这份回执给一次；同一张票重放回的是同一枚），与这份租约同寿。',
    '后续调用把它放进 Authorization: Bearer 头，或以 scope_token 入参随每次调用携带（两种载体同一校验，头优先）—— 带它的调用只能动这一条任务、只能调作用域白名单里的工具（查状态 / 结果、续租、交付 / 失败 / 提问）；过期或已吊销后带它的调用一律被拒。',
    '本进程没接凭据口时 scope_token 为 null。',
    `认领成功后任务相位 running、pipeline.stage = implementing；租约缺省 ${DEFAULT_CLAIM_LEASE_MS / 60_000} 分钟，到期前用 stratix_task_heartbeat 续租，`,
    '否则被标过期并递增 claim_epoch（旧 epoch 的后续调用一律作废）。',
    'limit（1–3，缺省 1）只在 claim:false 时生效：最多回几条候选；返回带 returned / total / truncated。',
    '错误：wake_ticket_invalid（票未知 / 过期 / 已回收，或与 worker_id 不是同一个 worker；不可重试）/',
    'claim_conflict（可重试：票面的任务已被别人领走或占住；details.next_candidate 是此刻最合适的下一条，带 worker_id 或新票重新认领）/',
    'task_not_claimable（不可重试：票面的任务都领不了 —— 依赖未满足 / 写范围互斥 / 已不在排队，见 details.tasks；被编组钉死名单拦下的任务去向标 units_pinned，明细在 details.units_pinned）/',
    'no_claimable_task（可重试：没有可领的 —— 无候选或全被排除，details.reason 说明是哪种；details.units_pinned 是被编组钉死名单拦下的逐条 taskId + detail，原样透传）/',
    'wake_receipt_mismatch（不可重试：票绑定的任务与这次认领对不上，回执作废、票未消费 —— 向编排方报告换票，别拿同一张票反复重试）/',
    'driver_not_active（没有票、driver 不是活跃驱动者）/ invalid_arguments / internal_error（工作区托管器缺失或同步落库失败：任务原样留在池里）。',
  ].join('\n'),
  inputSchema: {
    type: 'object',
    properties: {
      wake_ticket: {
        type: 'string',
        minLength: 1,
        maxLength: MAX_WAKE_TICKET_LENGTH,
        description: '泵签发的唤醒票（签发时只回给 worker 的那一份）。带了票 ⇒ worker 身份来自票。',
      },
      worker_id: {
        type: 'string',
        minLength: 1,
        maxLength: MAX_LABEL_LENGTH,
        description: '没有票时的身份（自报）：鉴权退回 driver 授权，回执 identity = driver-fallback。带了票时必须与票是同一个 worker。',
      },
      driver: {
        type: 'string',
        minLength: 1,
        maxLength: MAX_LABEL_LENGTH,
        description: '项目活跃驱动者标识（只在没有票时用于鉴权）；缺省使用当前 MCP 端点身份。',
      },
      claim: {
        type: 'boolean',
        default: true,
        description: 'false = 只看候选，不认领。',
      },
      limit: {
        type: 'integer',
        minimum: 1,
        maximum: MAX_CLAIM_CANDIDATES,
        default: 1,
        description: `claim:false 时最多回几条候选（1–${MAX_CLAIM_CANDIDATES}）；认领时不起作用。`,
      },
      scope_token: SCOPE_TOKEN_ARG_PROPERTY,
    },
    additionalProperties: false,
  },
  errors: [
    'invalid_arguments',
    'driver_not_active',
    'wake_ticket_invalid',
    'claim_conflict',
    'task_not_claimable',
    'no_claimable_task',
    'wake_receipt_mismatch',
    'internal_error',
  ],
  readOnly: false,
  handler: async (args, host) => {
    const wakeTicket = optionalString(args, 'wake_ticket');
    const workerIdRaw = optionalString(args, 'worker_id');
    const claim = optionalBoolean(args, 'claim', true);
    const limit = optionalInteger(args, 'limit', { min: 1, max: MAX_CLAIM_CANDIDATES }) ?? 1;
    // 只看候选也要身份：候选对每名 worker 不一样（软预留 / 在办互斥都按 worker 算）。
    if (wakeTicket === undefined && workerIdRaw === undefined) {
      throw new McpToolError('invalid_arguments', '认领需要唤醒票（wake_ticket）或 worker_id', {
        hint: '泵签发的票放在 wake_ticket；没有票的 worker 自报 worker_id（鉴权退回 driver 授权）',
      });
    }
    const workerId = workerIdRaw === undefined ? undefined : normalizeIdentity(workerIdRaw, 'worker_id');
    if (!host.claimPullTask) {
      throw new McpToolError('internal_error', '认领口未接入本进程', {
        hint: '需要与 service 同进程的 gateway MCP 端点；没有执行环的宿主不提供认领',
      });
    }
    // 票是凭据：带票不问 driver。没有票 ⇒ 身份是自报的，鉴权退回 driver 授权。
    if (wakeTicket === undefined) authorizeDriver(host, resolveDriver(args, host));
    const outcome = await host.claimPullTask({ wakeTicket, workerId, claim, limit });
    if (!outcome.ok) throwClaimFailure(outcome);

    if (outcome.receipt) {
      const { task_id: taskId, scope_token: scopeToken, ...receiptRest } = outcome.receipt;
      return toToolResult({
        ok: true,
        data: {
          ...receiptRest,
          task_id: taskId,
          // 回喂字段与入参同拼写（方言层口径）：作用域令牌既是这份回执的字段、又是后续调用的**入参**
          //   （scopeToken）—— 同一拼写 ⇒ agent 可以逐字复制回下一次调用；写成下划线拼写的话，
          //   照抄回执的 agent 会把下划线键递进来，也照收（拼写归一层归一成驼峰，task_1797576437869_4）。
          scopeToken: scopeToken ?? null,
          poll: { tool: 'stratix_task_status', args: { task_id: taskId } },
          heartbeat: { tool: 'stratix_task_heartbeat', args: { task_id: taskId } },
        },
      });
    }
    const total = outcome.candidateTotal ?? outcome.candidates.length;
    return toToolResult({
      ok: true,
      data: {
        claim: false,
        candidates: outcome.candidates,
        excluded: outcome.excluded.map(excludedView),
        returned: outcome.candidates.length,
        total,
        truncated: total > outcome.candidates.length,
      },
    });
  },
};

export const taskHeartbeatTool: ToolSpec = {
  name: 'stratix_task_heartbeat',
  domain: 'task',
  verb: 'heartbeat',
  order: 29.8,
  description: [
    `给一条自己认领中的拉取式任务续租（stratix_task_claim 拿到的 task_id）：把租约再延一个缺省周期（${DEFAULT_CLAIM_LEASE_MS / 60_000} 分钟）。`,
    '何时用：活还在干、离 lease_until 快到了 —— 在到期前调一次。',
    '何时不用：还没认领（先用 stratix_task_claim）；任务不是拉取式、或不在认领持有中。',
    '边界：续租不改变相位与 claim_epoch。租约到期后没续 ⇒ 任务被标过期并递增 claim_epoch，之后续租被拒（task_not_claimable）。',
    '本工具不校验调用方身份（没有 worker_id / epoch 入参）—— 持有校验由后续能力接。',
    '错误：task_not_found（任务不存在，不可重试）/ task_not_claimable（不是认领持有中的拉取式任务，或租约已过期；不可重试）/',
    'invalid_arguments / internal_error。',
  ].join('\n'),
  inputSchema: {
    type: 'object',
    properties: {
      task_id: {
        type: 'string',
        minLength: 1,
        description: '要续租的任务 id（stratix_task_claim 回执里的 task_id）；缺省 = 作用域令牌绑定的那一条（带 scope_token / Authorization: Bearer 时可省 —— 那是「能从上下文推导」的字段）。',
      },
      scope_token: SCOPE_TOKEN_ARG_PROPERTY,
    },
    required: [],
    additionalProperties: false,
  },
  errors: ['invalid_arguments', 'task_not_found', 'task_not_claimable', 'internal_error'],
  readOnly: false,
  handler: (args, host) => {
    const taskId = requireString(args, 'task_id');
    if (!host.heartbeatPullTask) {
      throw new McpToolError('internal_error', '续租口未接入本进程', {
        hint: '需要与 service 同进程的 gateway MCP 端点；没有执行环的宿主不提供续租',
      });
    }
    const outcome = host.heartbeatPullTask(taskId);
    if (!outcome.ok) {
      if (outcome.code === 'not-found') throw new McpToolError('task_not_found', outcome.message);
      throw new McpToolError('task_not_claimable', outcome.message, { retryable: false });
    }
    return toToolResult({
      ok: true,
      data: {
        task_id: outcome.task_id,
        status: 'running',
        claim_epoch: outcome.claim_epoch,
        lease_until: outcome.lease_until,
        lease_ms: DEFAULT_CLAIM_LEASE_MS,
        heartbeat: { tool: 'stratix_task_heartbeat', args: { task_id: outcome.task_id } },
      },
    });
  },
};

/* ------------------------------------------------------------------ *
 * worker 协议（SAC B04）：显式 complete / fail / question —— 回合结束不算交付
 * ------------------------------------------------------------------ */

/**
 * 结局调用的身份入参（三件工具同款，与 claim 同一把尺）：票是凭据 —— 带票不问 driver，worker 身份来自票；
 * 没有票 ⇒ 身份是自报的 worker_id，鉴权退回 driver 授权；
 * 两样都没有但带了作用域令牌（scope_token 入参，SAC B05b）⇒ 令牌就是身份：中央守门已经用同一凭据口
 * 验过它（到得了这里 = 校验通过、绑定本 task_id），这里再验一次拿 workerId 与 epoch 组持有校验的
 * holder（哈希查表、无副作用；验不过按 invalid_arguments 拒 —— 正常到不了这一步，防御性兜底）。
 * Authorization 头载体的调用拿不到头（handler 只看得见入参）：仍要 wake_ticket / worker_id（现状不变）。
 * 带票时 task_id 必须等于票换来的那条任务（这张票只能对它报结局）—— 那条判定在服务层，票面事实只有它读得到。
 * claim_epoch（可选的 fencing 入参，DESIGN §9.6）：认领回执里的那个；给了就交服务层与任务当前的认领 epoch 比对 ——
 * 同一个 worker 租约过期后重新认领时，旧回合晚到的结局靠它挡（只比 worker_id 挡不住）。
 * 令牌载体时调用方没给 claim_epoch 就用令牌绑定的 epoch（守门的 applyTaskScopeDefaults 已补了同一枚，这里再兜一次）；
 * 调用方显式给了就以调用方的为准（给错了由服务层的 fencing 判 claim_epoch_mismatch，不静默改写）。
 */
function resolveResultIdentity(
  args: Args,
  host: McpHost,
): { readonly wakeTicket?: string; readonly workerId?: string; readonly claimEpoch?: number } {
  const wakeTicket = optionalString(args, 'wake_ticket');
  const workerIdRaw = optionalString(args, 'worker_id');
  const claimEpoch = optionalInteger(args, 'claim_epoch', { min: 1, max: Number.MAX_SAFE_INTEGER });
  if (wakeTicket === undefined && workerIdRaw === undefined) {
    const scopeToken = optionalString(args, 'scope_token');
    const verification =
      scopeToken === undefined ? undefined : host.taskClaimCredentials?.verifyTaskClaimCredential(scopeToken);
    if (!verification || !verification.ok || verification.scope.taskId !== requireString(args, 'task_id')) {
      throw new McpToolError('invalid_arguments', '报结局需要唤醒票（wake_ticket）、worker_id 或作用域令牌（scope_token）', {
        hint: '认领时凭的凭据原样带上：泵签发的票放 wake_ticket；没有票的 worker 自报 worker_id（鉴权退回 driver 授权），或带认领回执里的 scope_token（守门校验通过即身份）',
      });
    }
    return { workerId: verification.scope.workerId, claimEpoch: claimEpoch ?? verification.scope.epoch };
  }
  if (wakeTicket === undefined) authorizeDriver(host, resolveDriver(args, host));
  return {
    ...(wakeTicket === undefined ? {} : { wakeTicket }),
    ...(workerIdRaw === undefined ? {} : { workerId: normalizeIdentity(workerIdRaw, 'worker_id') }),
    ...(claimEpoch === undefined ? {} : { claimEpoch }),
  };
}

/**
 * 评审裁决提交的身份（SAC C08）—— 与结局三件的 resolveResultIdentity 同一把尺，**少了票这一路**：
 * 评审服务收不了唤醒票（票绑定在实现者任务的认领上，评审任务是另一条认领；收了票也没法做持有校验），
 * 所以 schema 不声明 wake_ticket，这里只认两条：自报 worker_id（鉴权退回 driver 授权）或
 * scope_token（守门校验通过即身份，workerId / epoch 取自令牌）。
 */
function resolveReviewIdentity(
  args: Args,
  host: McpHost,
  taskId: string,
): { readonly workerId: string; readonly claimEpoch?: number } {
  const workerIdRaw = optionalString(args, 'worker_id');
  const claimEpoch = optionalInteger(args, 'claim_epoch', { min: 1, max: Number.MAX_SAFE_INTEGER });
  if (workerIdRaw === undefined) {
    const scopeToken = optionalString(args, 'scope_token');
    const verification =
      scopeToken === undefined ? undefined : host.taskClaimCredentials?.verifyTaskClaimCredential(scopeToken);
    if (!verification || !verification.ok || verification.scope.taskId !== taskId) {
      throw new McpToolError('invalid_arguments', '裁决提交需要身份：worker_id 或作用域令牌（scope_token）', {
        hint: '认领评审任务时凭的凭据原样带上：自报 worker_id（鉴权退回 driver 授权），或带认领回执里的 scope_token（守门校验通过即身份）；唤醒票不支持 —— 裁决提交不走票',
      });
    }
    return { workerId: verification.scope.workerId, claimEpoch: claimEpoch ?? verification.scope.epoch };
  }
  authorizeDriver(host, resolveDriver(args, host));
  return {
    workerId: normalizeIdentity(workerIdRaw, 'worker_id'),
    ...(claimEpoch === undefined ? {} : { claimEpoch }),
  };
}

/** 有界文本：非空字符串、码点数不超过上限（超了如实拒，不悄悄截断 worker 写的话）。 */
function boundedText(args: Args, key: string, maxCodePoints: number): string {
  const value = requireString(args, key);
  if (countCodePoints(value) > maxCodePoints) {
    throw new McpToolError('invalid_arguments', `参数 ${key} 超过 ${maxCodePoints} 字`, {
      hint: `写短一些（最多 ${maxCodePoints} 字）；细节写进提交信息或工作区里的文件，这里只留要点`,
    });
  }
  return value;
}

/** 提交号：可给；给了必须是一段不含空白的短文本（原样记进任务现场，不解析、不校验存在）。 */
function optionalCommit(args: Args): string | undefined {
  const commit = optionalString(args, 'commit');
  if (commit === undefined) return undefined;
  if (!COMMIT_SHAPE.test(commit) || countCodePoints(commit) > MAX_COMMIT_LENGTH) {
    throw new McpToolError('invalid_arguments', '参数 commit 必须是一个提交号（不含空白的短文本，最长 100 字）', {
      hint: '只传提交号本身，例如 abc1234 或完整的 40 位哈希；多个提交用最末那个',
    });
  }
  return commit;
}

/** 结局口的失败面 ⇒ 工具错误（三件工具同一张映射：服务层的码与附录 A 一一对应，不另造码）。 */
function throwResultFailure(outcome: PullTaskResultFailure, taskId: string): never {
  const status = outcome.status;
  switch (outcome.code) {
    case 'invalid_request':
      throw new McpToolError('invalid_arguments', outcome.message, {
        hint: '报结局需要唤醒票（wake_ticket）或 worker_id：认领时凭的凭据原样带上',
      });
    case 'wake_ticket_invalid':
      throw new McpToolError('wake_ticket_invalid', outcome.message, { retryable: false });
    case 'task_not_found':
      throw new McpToolError('task_not_found', outcome.message, { retryable: false });
    case 'claim_epoch_mismatch':
      throw new McpToolError('claim_epoch_mismatch', outcome.message, {
        retryable: false,
        details: { task_id: taskId, ...(status === null ? {} : { status }) },
      });
    case 'task_not_held':
      throw new McpToolError('task_not_held', outcome.message, {
        retryable: false,
        details: {
          task_id: taskId,
          reason: outcome.reason,
          ...(status === null ? {} : { status }),
        },
      });
  }
}

/** 结局三件共用的身份入参 schema（与 claim 同名同义；claim_epoch 是可选的 fencing 入参）。 */
const RESULT_IDENTITY_PROPERTIES = {
  wake_ticket: {
    type: 'string',
    minLength: 1,
    maxLength: MAX_WAKE_TICKET_LENGTH,
    description: '认领时用的唤醒票：带了 ⇒ worker 身份来自票，且只对这张票换来的那条任务生效。',
  },
  worker_id: {
    type: 'string',
    minLength: 1,
    maxLength: MAX_LABEL_LENGTH,
    description: '没有票时的身份（自报）：鉴权退回 driver 授权。带了票时必须与票是同一个 worker。',
  },
  driver: {
    type: 'string',
    minLength: 1,
    maxLength: MAX_LABEL_LENGTH,
    description: '项目活跃驱动者标识（只在没有票时用于鉴权）；缺省使用当前 MCP 端点身份。',
  },
  claim_epoch: {
    type: 'integer',
    minimum: 1,
    description:
      '认领回执里的 claim_epoch。给了就必须等于任务当前的认领 epoch，对不上 ⇒ claim_epoch_mismatch —— 租约过期后任务被重新认领时，挡住旧回合晚到的结局。入参 / wake_ticket / 作用域令牌三处至少要给得到一处（带作用域令牌调用时入口自动补上）；一处都没有 ⇒ claim_epoch_mismatch。',
  },
  scope_token: SCOPE_TOKEN_ARG_PROPERTY,
} as const;

const RESULT_ERRORS = [
  'invalid_arguments',
  'driver_not_active',
  'wake_ticket_invalid',
  'task_not_found',
  'task_not_held',
  'claim_epoch_mismatch',
  'internal_error',
] as const;

/**
 * 交付口（stratix_task_complete）额外的错误码（@since task_1797555065214_35）：
 * 交付前置拒绝 —— 工作区压着未提交改动且没有新增 commit ⇒ illegal_transition。
 * why 单列而不塞进共用表：fail / question 两件**不会**抛这一码，
 * 错误码清单是「本工具可能返回的码」—— 声明一个不会发生的码就是撒谎。
 */
const COMPLETE_ERRORS = [...RESULT_ERRORS, 'illegal_transition'] as const;

/**
 * 交付口的附加仓审计回执段（@since task_1797886639168_12 · m4）。
 *
 * 形状（回执里 `extra_rw` 键）：计数 + 明细路径 + 人话摘要 + 留痕落点。
 * 明细按仓分组：提交面（新提交动过的路径）与脏污面（新弄脏的路径）分开列 ——
 *   两者都算本单的改动，但形状不同（提交面 = 已落成提交，脏污面 = 还在工作区里）。
 */
interface ExtraRepoDeliveryReceipt {
  readonly status: 'passed' | 'failed' | 'unknown';
  readonly changed_repo_count: number;
  readonly changed_path_count: number;
  readonly repos: readonly {
    readonly repo: string;
    readonly state: 'clean' | 'changed' | 'unavailable';
    /** 该仓的判定是否完整（false ⇒ 有半边判不了，如提交面看不见）。 */
    readonly known: boolean;
    readonly changed_count: number;
    readonly committed_paths: readonly string[];
    readonly dirty_paths: readonly string[];
    readonly violations: readonly string[];
  }[];
  readonly summary: string;
  readonly audit_path: string | null;
}

/**
 * 交付口跑一次附加仓审计（@since task_1797886639168_12 · m4）。
 *
 * 口径：
 *   - 宿主没挂这个端口 ⇒ **缺席**（返回 null ⇒ 回执不带键，形状逐字不变）；
 *   - 审计抛错 ⇒ 缺席（fail-open：探针坏掉不该把交付打死）；
 *   - 任务没声明附加仓 ⇒ 缺席；
 *   - 声明了但**零改动** ⇒ 缺席（零改动的事实落审计留痕 `extra-rw-audit.json`，
 *     回执不因为「查过了、什么都没有」而多一个键 —— 形状不变纪律）。
 */
async function auditExtraReposOnDelivery(
  host: McpHost,
  taskId: string,
): Promise<ExtraRepoDeliveryReceipt | null> {
  if (!host.extraRepoAudit) return null;
  try {
    const outcome = await host.extraRepoAudit({ taskId });
    if (!outcome.declared || outcome.audit === null) return null;
    const audit = outcome.audit;
    const hasSomething = audit.changedPathCount > 0
      || audit.violations.length > 0
      || outcome.status === 'unknown'
      || audit.repos.some((entry) => entry.state === 'unavailable' || !entry.known);
    if (!hasSomething) return null;
    return {
      status: outcome.status,
      changed_repo_count: audit.changedRepoCount,
      changed_path_count: audit.changedPathCount,
      repos: audit.repos.map((entry) => ({
        repo: entry.repo,
        state: entry.state,
        known: entry.known,
        changed_count: entry.changedCount,
        committed_paths: [...entry.committedPaths],
        dirty_paths: [...entry.dirtyPaths],
        violations: [...entry.violations],
      })),
      summary: outcome.summary,
      audit_path: outcome.auditPath,
    };
  } catch {
    // 判不了 ≠ 判没了：审计坏掉不改变交付结局（留痕缺口由审计面自己如实标）。
    return null;
  }
}

export const taskCompleteTool: ToolSpec = {
  name: 'stratix_task_complete',
  domain: 'task',
  verb: 'complete',
  order: 29.9,
  description: [
    '交付：显式声明「这条拉取式任务做完了」—— 任务收尾成 completed，output 是 summary，pipeline.stage = delivered，提交号记进任务现场；有托管工作区时先过交付复核（G2 写范围审计，@since task_1798510930750_72）：越界 ⇒ 改判 failed，回执 status=failed / stage=rejected / failure_code=write_scope_violation / violations / audit_path。',
    '回执时序：有托管工作区时本调用会等交付复核跑完再回（复核真跑合同验收命令，重合同可能数分钟）；超时后重试会并入同一份在途回执。',
    '何时用：worker（stratix_task_claim 认领到任务的那一方）做完了、验收也过了 —— 在回合结束前调一次。',
    '何时不用：还没做完（继续干，到期前用 stratix_task_heartbeat 续租）；干不成 —— 用 stratix_task_fail；',
    '有阻塞问题要问 —— 用 stratix_task_question。',
    '边界：只对调用方持有的在办 pull 任务生效（与 claim 同一把尺：带票 ⇒ 身份来自票，且 task_id 必须是这张票换来的那条；',
    '没有票 ⇒ 自报 worker_id，鉴权退回 driver 授权；或只带作用域令牌（scope_token 入参，v1.33 起：守门校验通过即身份，workerId / epoch 取自令牌））。本工具说交付就是交付 —— 不做内容评审（评审不在本工具）；只做写范围复核（越界即拒）。',
    '回合结束不算交付：会话结束了却没调本工具或 stratix_task_fail ⇒ 任务按失败收（worker_exited_without_result）。',
    '交付前置：工作区里的改动必须**落成提交**（HEAD 离开登记基点）才算交付 —— 改动留在未提交工作区时本工具拒收（illegal_transition），并在 hint 里给「如何正确交付」的一行指引（先 git commit 再回来交付）；合同带 allowEmptyDelivery（派单脚本的 --allow-empty-delivery）时豁免。',
    '错误：task_not_held（不可重试：不是 pull 任务 / 不在办 / 在别的 worker 名下，见 details.reason）/',
    'claim_epoch_mismatch（不可重试：租约已过期、epoch 已递增，或入参 claim_epoch 与当前认领对不上，或入参 / 唤醒票 / 作用域令牌一处都没带 claim_epoch；重新认领后再报）/',
    'illegal_transition（不可重试：工作区有未提交改动且没有新增 commit —— 先 git commit 再重新交付）/',
    'task_not_found（不可重试）/ wake_ticket_invalid（不可重试）/',
    'driver_not_active（没有票、driver 不是活跃驱动者）/ invalid_arguments / internal_error。',
  ].join('\n'),
  inputSchema: {
    type: 'object',
    properties: {
      task_id: {
        type: 'string',
        minLength: 1,
        description: '要交付的任务 id（stratix_task_claim 回执里的 task_id）；缺省 = 作用域令牌绑定的那一条（带 scope_token / Authorization: Bearer 时可省 —— 那是「能从上下文推导」的字段）。',
      },
      summary: {
        type: 'string',
        minLength: 1,
        maxLength: MAX_TASK_SUMMARY_LEN,
        description: `交付摘要（成为任务的 output，最长 ${MAX_TASK_SUMMARY_LEN} 字）：做了什么、怎么验证的。`,
      },
      commit: {
        type: 'string',
        minLength: 1,
        maxLength: MAX_COMMIT_LENGTH,
        description: '提交号（可选）：记进任务现场（pipeline.commit）。',
      },
      ...RESULT_IDENTITY_PROPERTIES,
    },
    required: ['summary'],
    additionalProperties: false,
  },
  errors: COMPLETE_ERRORS,
  readOnly: false,
  handler: async (args, host) => {
    const taskId = requireString(args, 'task_id');
    const summary = boundedText(args, 'summary', MAX_TASK_SUMMARY_LEN);
    const identity = resolveResultIdentity(args, host);
    if (!host.completePullTask) {
      throw new McpToolError('internal_error', '结局口未接入本进程', {
        hint: '需要与 service 同进程的 gateway MCP 端点；没有执行环的宿主不提供结局口',
      });
    }
    const commit = optionalCommit(args);
    // —— 交付门禁前置（@since task_1797555065214_35）：「有没有落成提交」——
    //   工作区压着未提交改动、而 HEAD 仍停在登记基点 ⇒ **拒绝收付**。
    //   why 在这里（交付入口）挡：交付门禁 G2 跑在 completePullTask 之后 ——
    //   放到那里只能把「没提交」报成别的命令的验失败，血统还会失真（实证
    //   task_1797552253533_23：delivery.json 里 headCommit == baseCommit，
    //   门禁照样跑完、任务落 failed(verification_failed)）。
    //   豁免：合同带 allowEmptyDelivery（派单脚本的 --allow-empty-delivery）⇒ 放行；
    //   零改动（工作区干净）⇒ 放行（zero_change 门禁自己判）；判不了 ⇒ 放行（不猜）。
    if (host.deliveryCommitGate) {
      const verdict = await host.deliveryCommitGate({ taskId });
      if (!verdict.ok) {
        throw new McpToolError(
          'illegal_transition',
          verdict.message ?? '交付被拒：工作区的改动没有落成提交',
          {
            retryable: false,
            hint: verdict.hint ?? '在工作区里 git commit 之后重新交付',
            details: {
              task_id: taskId,
              reason: verdict.reason,
              head_commit: verdict.headCommit,
              base_commit: verdict.baseCommit,
              dirty_count: verdict.dirtyPaths.length,
              dirty_paths: [...verdict.dirtyPaths],
            },
          },
        );
      }
    }
    // 没给的可选键不落 undefined（请求对象里只留真给了的字段）。
    // @since task_1798510930750_72：交付复核先于终态（有托管工作区时复核真跑验收命令）⇒ 必须 await；
    //   调用因此会等到复核结束，客户端超时后重试并入同一份在途回执（task-service 侧幂等）。
    const outcome = await host.completePullTask({ taskId, summary, ...(commit === undefined ? {} : { commit }), ...identity });
    if (!outcome.ok) throwResultFailure(outcome, taskId);
    // ── 附加可写仓的改动审计（@since task_1797886639168_12 · m4）──
    //   附加仓（`workspace.extra_rw_paths` 点名的那些仓）在 worker 沙箱里真可写，
    //   但**不进**任务工作区的写范围审计（`changes` 只扫任务 worktree）⇒
    //   素材类任务合法改世界仓时，交付面一个字都看不见（实证 task_1797884483745_5：
    //   探针在 world 仓 touch/ls/rm 全程，交付信封仍是 changes=[] / workspace.diff 空）。
    //   这里在交付口扫一遍附加仓的改动（提交面 + 脏污面），按合同声明判越界，
    //   结论落 `task-artifacts/<taskId>/extra-rw-audit.json`（零改动也如实记零）。
    //   why 不在这里**拒收**：附加仓审计是留痕面（越界清单进审计留痕），
    //   交付成败仍由既有门禁（提交态守卫 + G2）裁决 —— 这里另起一条拒收链会
    //   把「附加仓越界」变成第二种死因（失败码词表一字不动是硬纪律）。
    const extraRepo = await auditExtraReposOnDelivery(host, taskId);
    return toToolResult({
      ok: true,
      data: {
        task_id: outcome.task_id,
        status: outcome.status,
        stage: outcome.stage,
        commit: outcome.commit,
        claim_epoch: outcome.claim_epoch,
        identity: outcome.identity,
        result: { tool: 'stratix_task_result', args: { task_id: outcome.task_id } },
        // 交付被 G2 复核改判（@since task_1798510930750_72）：任务终态是 failed，不是 completed ——
        //   只在改判时带这三个键；绿交付回执形状与本单引入前逐字不变（零回归）。
        ...(outcome.status === 'failed'
          ? {
              failure_code: outcome.failure_code,
              violations: [...outcome.violations],
              audit_path: outcome.audit_path,
            }
          : {}),
        // 附加仓改动事实（@since task_1797886639168_12 · m4）：**只在有话说时**带这个键 ——
        //   没声明附加仓 / 零改动 ⇒ 回执形状与本单引入前逐字不变（零回归）。
        ...(extraRepo ? { extra_rw: extraRepo } : {}),
      },
    });
  },
};

export const taskFailTool: ToolSpec = {
  name: 'stratix_task_fail',
  domain: 'task',
  verb: 'fail',
  // 位次是 JS 数：29.10 就是 29.1（会排到 29.2 之前），所以 29.9 之后用 29.91 / 29.92。
  order: 29.91,
  description: [
    '干不成：显式声明「这条拉取式任务做不下去」—— 任务收尾成 failed，pipeline.lastError 同步成「原因码：说明」。',
    '何时用：worker（stratix_task_claim 认领到任务的那一方）确认做不成 —— SPEC 说不清、复现不了、被写范围挡住、环境起不来……',
    '何时不用：只是有个问题想确认、但还能往下做 —— 用 stratix_task_question（blocking:false）；',
    '不做了想撒手 —— 同样本工具（原因码按实情选），别让回合空结束。',
    '边界：只对调用方持有的在办 pull 任务生效（与 claim 同一把尺：带票 ⇒ 身份来自票，且 task_id 必须是这张票换来的那条；',
    '没有票 ⇒ 自报 worker_id，鉴权退回 driver 授权；或只带作用域令牌（scope_token 入参，v1.33 起：守门校验通过即身份，workerId / epoch 取自令牌））。回合结束同样不算交付：没调本工具或 stratix_task_complete 就结束，',
    '任务也按失败收（原因 worker_exited_without_result）—— 所以干不成要显式报，原因码才准。',
    '错误：task_not_held（不可重试：不是 pull 任务 / 不在办 / 在别的 worker 名下，见 details.reason）/',
    'claim_epoch_mismatch（不可重试：租约已过期、epoch 已递增，或入参 claim_epoch 与当前认领对不上，或入参 / 唤醒票 / 作用域令牌一处都没带 claim_epoch；重新认领后再报）/',
    'task_not_found（不可重试）/ wake_ticket_invalid（不可重试）/',
    'driver_not_active（没有票、driver 不是活跃驱动者）/ invalid_arguments / internal_error。',
  ].join('\n'),
  inputSchema: {
    type: 'object',
    properties: {
      task_id: {
        type: 'string',
        minLength: 1,
        description: '要报失败的任务 id（stratix_task_claim 回执里的 task_id）；缺省 = 作用域令牌绑定的那一条（带 scope_token / Authorization: Bearer 时可省 —— 那是「能从上下文推导」的字段）。',
      },
      reason_code: {
        type: 'string',
        enum: PULL_TASK_FAIL_REASON_CODES,
        description:
          '原因码：spec_unclear（SPEC 说不清）/ cannot_reproduce（复现不了）/ out_of_scope_blocked（被写范围挡住）/ environment（环境问题）/ other（以上都不是）。',
      },
      detail: {
        type: 'string',
        minLength: 1,
        maxLength: MAX_TASK_SUMMARY_LEN,
        description: `具体说明（卡在哪、试过什么；成为 output 的一部分，最长 ${MAX_TASK_SUMMARY_LEN} 字）。`,
      },
      ...RESULT_IDENTITY_PROPERTIES,
    },
    required: ['reason_code', 'detail'],
    additionalProperties: false,
  },
  errors: RESULT_ERRORS,
  readOnly: false,
  handler: (args, host) => {
    const taskId = requireString(args, 'task_id');
    const reasonCode = optionalEnum(args, 'reason_code', PULL_TASK_FAIL_REASON_CODES);
    if (reasonCode === undefined) {
      throw new McpToolError('invalid_arguments', '参数 reason_code 缺失', {
        hint: `从这五个里选一个：${PULL_TASK_FAIL_REASON_CODES.join(' / ')}`,
      });
    }
    const detail = boundedText(args, 'detail', MAX_TASK_SUMMARY_LEN);
    const identity = resolveResultIdentity(args, host);
    if (!host.failPullTask) {
      throw new McpToolError('internal_error', '结局口未接入本进程', {
        hint: '需要与 service 同进程的 gateway MCP 端点；没有执行环的宿主不提供结局口',
      });
    }
    const outcome = host.failPullTask({ taskId, reasonCode, detail, ...identity });
    if (!outcome.ok) throwResultFailure(outcome, taskId);
    // 结构化失败档案（@since task_1798470703170_16 · S3 T3 组 11「failure 结构化」）：谁（by）按哪个
    //   原因码（code）说的什么（reason）在何时（at）—— 纯增键：老回执形状逐字不变（只多这一块）。
    //   by 的口径与结局三件同一把尺：带票 = 身份来自票（不猜 worker 名字，如实记 wake_ticket）；
    //   没票 = 自报 worker_id，没自报才落到端点缺省 driver。
    const failureBy = outcome.identity === 'wake_ticket'
      ? 'wake_ticket'
      : (identity.workerId ?? resolveDriver(args, host));
    return toToolResult({
      ok: true,
      data: {
        task_id: outcome.task_id,
        status: outcome.status,
        reason_code: outcome.reason_code,
        claim_epoch: outcome.claim_epoch,
        identity: outcome.identity,
        failure: { by: failureBy, code: outcome.reason_code, reason: detail, at: Date.now() },
        status_check: { tool: 'stratix_task_status', args: { task_id: outcome.task_id } },
      },
    });
  },
};

export const taskQuestionTool: ToolSpec = {
  name: 'stratix_task_question',
  domain: 'task',
  verb: 'question',
  order: 29.92,
  description: [
    '提问：记一条 task.question_asked 事件（任务 id / 问题原文 / 是否阻塞 / 假设）。任务相位不动。',
    '何时用：worker（stratix_task_claim 认领到任务的那一方）干的过程中有问题。',
    'blocking:true（阻塞）—— 不问清楚没法往下做：pipeline.stage = needs_copilot，这条进「需要你」汇总（类别 task_question，',
    'stratix_copilot_status 的 needs_you 段），worker 这一轮可以结束（不会被当成「没结果就走了」）。',
    'blocking:false（非阻塞）—— 只记事件，worker 按自己的假设（assumption）继续干；不进「需要你」。',
    '何时不用：做完了 —— 用 stratix_task_complete；做不成 —— 用 stratix_task_fail（都不是「问一句」）。',
    '边界：只对调用方持有的在办 pull 任务生效（与 claim 同一把尺：带票 ⇒ 身份来自票，且 task_id 必须是这张票换来的那条；',
    '没有票 ⇒ 自报 worker_id，鉴权退回 driver 授权；或只带作用域令牌（scope_token 入参，v1.33 起：守门校验通过即身份，workerId / epoch 取自令牌））。本工具只管问，不管答：回答（steer）不在本工具。',
    '升级关联（@since task_1798470703170_16 · S3 T3 组 8）：给 escalate_id（stratix_escalate_report 回执里的号）= 这条问题挂到那笔升级事件上 —— 关联行另落 escalate-question-links.jsonl（升级台账只追加不改写），回执带 escalate_id 与 pending_question；之后 stratix_escalate_get / escalate_wait 按任务实况读回。',
    '错误：task_not_held（不可重试：不是 pull 任务 / 不在办 / 在别的 worker 名下，见 details.reason）/',
    'claim_epoch_mismatch（不可重试：租约已过期、epoch 已递增，或入参 claim_epoch 与当前认领对不上，或入参 / 唤醒票 / 作用域令牌一处都没带 claim_epoch；重新认领后再报）/',
    'task_not_found（不可重试）/ wake_ticket_invalid（不可重试）/',
    'driver_not_active（没有票、driver 不是活跃驱动者）/ invalid_arguments / internal_error。',
  ].join('\n'),
  inputSchema: {
    type: 'object',
    properties: {
      task_id: {
        type: 'string',
        minLength: 1,
        description: '要提问的任务 id（stratix_task_claim 回执里的 task_id）；缺省 = 作用域令牌绑定的那一条（带 scope_token / Authorization: Bearer 时可省 —— 那是「能从上下文推导」的字段）。',
      },
      question: {
        type: 'string',
        minLength: 1,
        maxLength: MAX_QUESTION_LENGTH,
        description: `问题原文（最长 ${MAX_QUESTION_LENGTH} 字）：要人回答的那一件事。`,
      },
      blocking: {
        type: 'boolean',
        description: 'true = 阻塞（不答没法往下做，进「需要你」）；false = 非阻塞（只记事件，worker 继续干）。必填。',
      },
      assumption: {
        type: 'string',
        minLength: 1,
        maxLength: MAX_QUESTION_LENGTH,
        description: 'worker 打算按哪个假设继续（可选；阻塞时也可以写上「你不答我就按这个来」的打算）。',
      },
      escalate_id: {
        type: 'string',
        minLength: 1,
        description: '可选：把这条问题挂到一笔升级事件上（stratix_escalate_report 回执里的 escalate_id）——升级台账按它反查这条问题；关联行落 escalate-question-links.jsonl，回执带 escalate_id 与 pending_question 结构化块。',
      },
      ...RESULT_IDENTITY_PROPERTIES,
    },
    required: ['question', 'blocking'],
    additionalProperties: false,
  },
  errors: RESULT_ERRORS,
  readOnly: false,
  handler: async (args, host) => {
    const taskId = requireString(args, 'task_id');
    const question = boundedText(args, 'question', MAX_QUESTION_LENGTH);
    const blockingRaw = args['blocking'];
    // 必填且必须是布尔：缺省不猜 —— 把阻塞问题当成非阻塞，人就永远看不到它。
    if (typeof blockingRaw !== 'boolean') {
      throw new McpToolError('invalid_arguments', '参数 blocking 缺失', {
        hint: '阻塞（不答没法往下做）传 true；非阻塞（自己按假设继续）传 false',
      });
    }
    const assumption = optionalString(args, 'assumption');
    if (assumption !== undefined && countCodePoints(assumption) > MAX_QUESTION_LENGTH) {
      throw new McpToolError('invalid_arguments', `参数 assumption 超过 ${MAX_QUESTION_LENGTH} 字`, {
        hint: `写短一些（最多 ${MAX_QUESTION_LENGTH} 字）`,
      });
    }
    // escalate_id 关联（@since task_1798470703170_16 · S3 T3 组 8）：给 escalate_id = 这条问题
    //   挂到一笔升级事件上（escalations.jsonl 台账按 escalate_id 反查）。台账只读不改（append-only）⇒
    //   关联是**另落一行**（escalate-question-links.jsonl），升级行与问题事件都原样保留。
    const escalateId = optionalString(args, 'escalate_id');
    if (escalateId !== undefined) {
      // 升级台账文件名常量住 orchestration.ts（它的 escalate_report 是唯一写口）；pull 不静态 import 它
      // （orchestration 反向 import 本文件的 authorizeDriver，静态成环）—— 动态取，调用期才解引用。
      const { ESCALATIONS_LEDGER_FILE_NAME } = await import('./orchestration');
      const dataDir = host.dataDir;
      if (!dataDir) {
        throw new McpToolError('internal_error', '本进程没有落盘目录，escalate_id 关联不可用', {
          hint: '需要与 service 同进程的 gateway MCP 端点；stdio 等无账本通路不带这个入参',
        });
      }
      // 先验（零副作用）：升级台账里没有这个号 = 关联不上去，先拒（问题事件不落半截）。
      //   老行（本单之前落的）没有 escalate_id 键 ⇒ 同样查不到 —— 文案写明，不回填历史。
      const escalationRows = await readLedgerRecords<{ readonly kind: string; readonly escalate_id?: unknown }>(dataDir, ESCALATIONS_LEDGER_FILE_NAME, 'escalation', () => true);
      if (!escalationRows.some((row) => row['escalate_id'] === escalateId)) {
        throw new McpToolError('task_not_found', `升级事件「${escalateId}」不在升级台账（${ESCALATIONS_LEDGER_FILE_NAME}）里 —— 关联不上去`, {
          retryable: false,
          hint: 'escalate_id 取 stratix_escalate_report 回执的 escalate_id；本单之前落的旧行没有这个号（用 stratix_escalate_get 也读不到）',
        });
      }
    }
    const identity = resolveResultIdentity(args, host);
    if (!host.askPullTaskQuestion) {
      throw new McpToolError('internal_error', '结局口未接入本进程', {
        hint: '需要与 service 同进程的 gateway MCP 端点；没有执行环的宿主不提供结局口',
      });
    }
    const outcome = host.askPullTaskQuestion({
      taskId,
      question,
      blocking: blockingRaw,
      ...(assumption === undefined ? {} : { assumption }),
      ...identity,
    });
    if (!outcome.ok) throwResultFailure(outcome, taskId);
    if (escalateId !== undefined) {
      // 关联行落台账（问题事件已成立才落这行；写失败如实喊 —— 不静默吞掉关联缺失）。
      try {
        await appendLedgerRecord(host.dataDir as string, ESCALATE_QUESTION_LINKS_LEDGER_FILE_NAME, {
          kind: 'escalate_question_link',
          at: Date.now(),
          task_id: outcome.task_id,
          escalate_id: escalateId,
          question,
          blocking: outcome.blocking,
          by: outcome.identity === 'wake_ticket' ? 'wake_ticket' : (identity.workerId ?? resolveDriver(args, host)),
        });
      } catch (error) {
        throw new McpToolError('internal_error', `问题已记（${outcome.task_id}）但升级关联落盘失败：${error instanceof Error ? error.message : String(error)}`, {
          hint: '查 service 进程日志确认 dataDir 是否可读写；问题事件本身已落，不要重问',
        });
      }
    }
    return toToolResult({
      ok: true,
      data: {
        task_id: outcome.task_id,
        status: outcome.status,
        stage: outcome.stage,
        blocking: outcome.blocking,
        claim_epoch: outcome.claim_epoch,
        identity: outcome.identity,
        event: 'task.question_asked',
        ...(escalateId !== undefined
          ? {
              escalate_id: escalateId,
              pending_question: {
                escalate_id: escalateId,
                task_id: outcome.task_id,
                question,
                blocking: outcome.blocking,
                asked_at: Date.now(),
              },
            }
          : {}),
        ...(blockingRaw
          ? {
              needs_you: 'task_question',
              next: '这一轮可以结束：任务停在 needs_copilot 等回答，不会被当成「没结果就走了」。拿到回答后继续，做完调 stratix_task_complete。',
            }
          : { next: '按你的假设继续干；回合结束前必须调 stratix_task_complete 或 stratix_task_fail（回合结束不算交付）。' }),
      },
    });
  },
};

/** 裁决口的失败面 ⇒ 工具错误：B04 三码同一张映射，not_review_task 归 invalid_arguments（持有校验都过了、任务形状不对）。 */
function throwReviewSubmitFailure(outcome: Extract<ReviewSubmitOutcome, { ok: false }>, taskId: string): never {
  const status = outcome.status;
  switch (outcome.code) {
    case 'task_not_found':
      throw new McpToolError('task_not_found', outcome.message, { retryable: false });
    case 'claim_epoch_mismatch':
      throw new McpToolError('claim_epoch_mismatch', outcome.message, {
        retryable: false,
        details: { task_id: taskId, ...(status === null ? {} : { status }) },
      });
    case 'not_review_task':
      throw new McpToolError('invalid_arguments', outcome.message, {
        hint: '裁决只对 kind=review 的评审任务提交：先 stratix_task_claim 认领一条评审任务（requires 带 skill:review 的任务）',
        details: { task_id: taskId, ...(status === null ? {} : { status }) },
      });
    case 'task_not_held':
      throw new McpToolError('task_not_held', outcome.message, {
        retryable: false,
        details: {
          task_id: taskId,
          ...(outcome.reason !== undefined ? { reason: outcome.reason } : {}),
          ...(status === null ? {} : { status }),
        },
      });
  }
}

/** 裁决提交共用的身份入参 schema（结局三件的子集：没有 wake_ticket —— 评审服务收不了票）。 */
const REVIEW_IDENTITY_PROPERTIES = {
  worker_id: {
    type: 'string',
    minLength: 1,
    maxLength: MAX_LABEL_LENGTH,
    description: '自报的 worker 身份（stratix_task_claim 用的那个）：鉴权退回 driver 授权。带了作用域令牌时不需要它。',
  },
  driver: {
    type: 'string',
    minLength: 1,
    maxLength: MAX_LABEL_LENGTH,
    description: '项目活跃驱动者标识（只在自报 worker_id 时用于鉴权）；缺省使用当前 MCP 端点身份。',
  },
  claim_epoch: {
    type: 'integer',
    minimum: 1,
    description:
      '认领回执里的 claim_epoch（fencing）。给了就必须等于评审任务当前的认领 epoch，对不上 ⇒ claim_epoch_mismatch —— 租约过期后评审任务被重新认领时，挡住旧回合晚到的裁决。入参 / 作用域令牌两处至少要给得到一处（带作用域令牌调用时缺省取令牌绑定的 epoch）；一处都没有 ⇒ claim_epoch_mismatch。',
  },
  scope_token: SCOPE_TOKEN_ARG_PROPERTY,
} as const;

const REVIEW_SUBMIT_ERRORS = [
  'invalid_arguments',
  'driver_not_active',
  'task_not_found',
  'task_not_held',
  'claim_epoch_mismatch',
  'internal_error',
] as const;

export const reviewSubmitTool: ToolSpec = {
  name: 'stratix_review_submit',
  domain: 'task',
  verb: 'review',
  order: 29.93,
  description: [
    '评审裁决提交：worker（stratix_task_claim 认领到 kind=review 评审任务的那一方）对自己在办的评审任务',
    '显式交一份结构化裁决 —— decision（approve / request_changes）+ 逐条 findings（severity + note，file / line 可选）+ 总体 note。',
    '裁决在评审任务收尾（stratix_task_complete 交付）时生效：approve ⇒ 被评审任务 pipeline.stage = review_passed；',
    'request_changes ⇒ 被评审任务返修（findings 并进它的 SPEC 附注；两轮返修用完进「需要你」）。',
    '何时用：评审做完了、结论想结构化地交（评审指令默认要求的方式）。',
    '何时不用：评审还没做完（继续读代码与 diff）；结构性意见之外还想留正文 —— 正文写进交付摘要（结尾可再放一份等价的 JSON）。',
    '边界：只对调用方持有的在办 kind=review 任务生效（与结局三件同一把持有校验）。身份两种：自报 worker_id（鉴权退回 driver 授权）',
    '或作用域令牌（scope_token 入参：守门校验通过即身份，workerId / epoch 取自令牌）。唤醒票不支持 —— 票绑定在实现者任务的认领上，评审提交不走票。',
    '没调本工具也可以交裁决：交付摘要结尾放一份 {"decision":...,"findings":[...]} 的 JSON，服务读回时解析（结构化字段不猜文本）。',
    '错误：task_not_held（不可重试：不在办 / 在别的 worker 名下，见 details.reason）/ claim_epoch_mismatch（不可重试：租约已过期、',
    'epoch 已递增，或入参 / 作用域令牌一处都没带 claim_epoch；重新认领后再报）/ task_not_found（不可重试）/',
    'driver_not_active（自报 worker_id 且 driver 不是活跃驱动者）/ invalid_arguments（裁决结构不合法：decision 词表外、findings 条目缺 severity / note、',
    '超长，或 task_id 不是评审任务）/ internal_error。',
  ].join('\n'),
  inputSchema: {
    type: 'object',
    properties: {
      task_id: {
        type: 'string',
        minLength: 1,
        description: '评审任务的 id（stratix_task_claim 认领 kind=review 任务回执里的 task_id）；缺省 = 作用域令牌绑定的那一条（带 scope_token / Authorization: Bearer 时可省 —— 那是「能从上下文推导」的字段）。',
      },
      decision: {
        type: 'string',
        enum: [...REVIEW_DECISIONS],
        description:
          'approve = 交付过评审（被评审任务 review_passed）；request_changes = 要改（被评审任务按 findings 返修）。必填。',
      },
      findings: {
        type: 'array',
        maxItems: MAX_REVIEW_FINDINGS,
        items: {
          type: 'object',
          properties: {
            file: {
              type: 'string',
              maxLength: MAX_REVIEW_FILE_LENGTH,
              description: '相关文件（相对被评审任务工作区根的路径，可选）。',
            },
            line: { type: 'integer', minimum: 1, description: '相关行号（可选）。' },
            severity: {
              type: 'string',
              enum: [...REVIEW_SEVERITIES],
              description: 'blocker = 不改不能过；major = 应当改；minor = 可改可不改。',
            },
            note: {
              type: 'string',
              minLength: 1,
              maxLength: MAX_REVIEW_FINDING_NOTE,
              description: `这条发现的一句话说明（最长 ${MAX_REVIEW_FINDING_NOTE} 字）：写清在哪、什么问题、为什么。`,
            },
          },
          required: ['severity', 'note'],
          additionalProperties: false,
        },
        description: '逐条发现（必填；approve 时给空数组）。request_changes 时每条并进被评审任务的 SPEC 附注。',
      },
      note: {
        type: 'string',
        maxLength: MAX_REVIEW_NOTE,
        description: `总体意见（可选，最长 ${MAX_REVIEW_NOTE} 字）：给被评审任务 worker 看的返修说明（request_changes 时排在 findings 前）。`,
      },
      ...REVIEW_IDENTITY_PROPERTIES,
    },
    required: ['decision', 'findings'],
    additionalProperties: false,
  },
  errors: REVIEW_SUBMIT_ERRORS,
  readOnly: false,
  handler: (args, host) => {
    const taskId = requireString(args, 'task_id');
    const decisionRaw = requireString(args, 'decision');
    const findingsRaw = args['findings'];
    if (!Array.isArray(findingsRaw)) {
      throw new McpToolError('invalid_arguments', '参数 findings 缺失或不是数组', {
        hint: '逐条发现放 findings 数组（approve 时给空数组）；每条 { severity, note, file?, line? }',
      });
    }
    const note = optionalString(args, 'note');
    // 裁决形状只在 core/review 校验一次（词表、条目归一、长度上限都是它的尺），工具不另抄一套。
    const validation = validateReviewVerdictInput({
      decision: decisionRaw,
      findings: findingsRaw,
      ...(note === undefined ? {} : { note }),
    });
    if (!validation.ok) {
      throw new McpToolError('invalid_arguments', `裁决不合法：${validation.problems.join('；')}`, {
        hint: 'decision 是 approve / request_changes；findings 每条带 severity（blocker / major / minor）与 note，file / line 可选',
      });
    }
    const identity = resolveReviewIdentity(args, host, taskId);
    if (!host.reviewService) {
      throw new McpToolError('internal_error', '评审裁决口未接入本进程', {
        hint: '需要与评审服务同进程的 gateway MCP 端点；没有评审服务的宿主不提供裁决口',
      });
    }
    const outcome = host.reviewService.submitVerdict({
      taskId,
      ...validation.input,
      ...identity,
    });
    if (!outcome.ok) throwReviewSubmitFailure(outcome, taskId);
    return toToolResult({
      ok: true,
      data: {
        task_id: taskId,
        decision: outcome.verdict.decision,
        findings_count: outcome.verdict.findings.length,
        ...(outcome.verdict.note !== undefined ? { note: outcome.verdict.note } : {}),
        reviewer: outcome.verdict.reviewer,
        reviewed_at: outcome.verdict.reviewedAt,
        next:
          '裁决已收下：评审任务收尾（回合结束前调 stratix_task_complete 交付）时按它驱动被评审任务 —— approve ⇒ review_passed，request_changes ⇒ 返修。',
      },
    });
  },
};

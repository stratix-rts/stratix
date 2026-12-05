/**
 * 文件职责：`stratix_task_assign`（派单）/ `stratix_task_status`（查单）/ `stratix_task_cancel`（取消）
 *   —— 角色任务域的六个工具。
 * 输入：assign = character / prompt / mission_id / timeout_ms / idle_timeout_ms /
 *      max_output_events / origin；status = task_id / include_output；
 *      cancel = task_id。
 * 输出：受理回执（标识 + 状态 + 查法 poll）或任务状态与结果摘要 / 全文。
 * 禁止事项：
 *   1. 绕过 core 总线直接写状态 —— 派单只发 HudCommand.task.assign，由 core 状态机裁决落库；
 *   2. 自己判"能不能派" —— 前置守门走 common.ts 的 guardCharacter（与 app 层 guardTaskCharacter
 *      同一份判定口径），**不改变 app 层出队时的裁决权**；
 *   3. 回显角色人设全文 —— 人设不进回执（那是角色自己的设定，不是这次派单的结果）；
 *   4. 把 origin 当鉴权凭据 —— origin 是审计留痕（调用方自称），不构成任何信任；
 *   5. 在工具侧另写一套相位判定 —— 取消能不能成由 core 状态机裁决，工具只读回结果。
 *
 * @since v3.8（task_143）**mission_id 存在性先验**：派单前查名册 —— 编组任务不存在时拒收
 *   （mission_not_found / 不可重试 / hint 指 mission_create 或 snapshot），零副作用（不建单不派活）。
 *   why：此前 mission_id 是裸通道（假 id 照收、任务照跑、终态回报静默蒸发，评估报告 r4 P1）。
 * @since task_201_05 **顶层未知字段运行期拒收**：schema 的 additionalProperties: false 此前只写在
 *   文档上 —— 运行期没有 schema 校验器（server.ts 只广播 schema，不做入参校验），调用方把
 *   mission_id 手滑成 camelCase 的 missionId 会被静默忽略：任务照派、照跑、照 completed，
 *   但 mission 关联键从未落库，父聚合永远等不到终态回报。现在 handler 入口先对齐
 *   ASSIGN_TOP_FIELDS 白名单，未知字段一律 invalid_arguments 零副作用拒收。
 */

import type { PersistedTaskRecord } from '../../../app/services/persistence/task-record-dao';
import { normalizeTaskDeliveryContract } from '../../../app/services/task-delivery';
import type { TaskResultListPage, TaskWaitResult } from '../../../app/services/task-result';
import {
  DEFAULT_EXTERNAL_TASK_DRIVER,
  normalizeTaskDriver,
} from '../../../core/task';
import {
  DEFAULT_TASK_IDLE_TIMEOUT_MS,
  DEFAULT_TASK_MAX_OUTPUT_EVENTS,
  DEFAULT_TASK_TIMEOUT_MS,
  DEFAULT_INSTANCE_ID,
  MAX_TASKS,
  MAX_TASK_PROMPT_LEN,
  MAX_TASK_SUMMARY_LEN,
  type CharacterTask,
  type TaskWorkspaceSpec,
  type WorldState,
} from '../../../core/types';
import {
  countCodePoints,
  optionalBoolean,
  optionalInteger,
  optionalObject,
  optionalString,
  optionalStringArray,
  optionalStringOrNull,
  requireString,
} from '../args';
import { McpToolError, toToolResult } from '../envelope';
import type { McpHost, ToolSpec } from '../types';

import { guardCharacter } from './common';

/** 单任务超时的合法上限（60 分钟）；下限保持 1000ms。 */
const MAX_TASK_TIMEOUT_MS = 3_600_000;
const MAX_TASK_IDLE_TIMEOUT_MS = 3_600_000;
const MAX_TASK_OUTPUT_EVENTS = 1_000_000;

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

type Origin = (typeof ORIGIN_VALUES)[number];

/**
 * assign 顶层字段词表 —— schema `additionalProperties: false` 的运行期落地。
 * why 必须有这道门：运行期没有 schema 校验器，schema 是否被遵守取决于客户端自觉；
 *   不设门 = camelCase 手滑（missionId）静默透传，任务照派但 mission 关联丢失，
 *   父聚合永远等不到终态回报（task_201_05 真实事故：任务 completed、G2 passed、mission 卡 running）。
 * why 不做 camelCase 静默兼容：schema 写的是哪个键就用哪个 —— 兼容等于教调用方继续写错，
 *   且两套键名会慢慢漂移出第二套事实合同。
 * why idempotencyKey / idempotency_key 双键都在词表里：双键是既有公开合同（历史调用方两种
 *   都可能在用，两者一致时任意一个生效），不是 camelCase 手滑 —— 与 missionId 情形不同类。
 */
const ASSIGN_TOP_FIELDS = [
  'character',
  'prompt',
  'mission_id',
  'timeout_ms',
  'idle_timeout_ms',
  'max_output_events',
  'workspace',
  'allowedPaths',
  'forbiddenPaths',
  'verificationCommands',
  'origin',
  'idempotencyKey',
  'idempotency_key',
  'driver',
] as const;

function assignmentReceipt(
  task: CharacterTask | PersistedTaskRecord,
  state: WorldState,
  origin: Origin,
  replay: boolean,
) {
  const character = state.characters.find((item) => item.id === task.characterId);
  const workspace = 'workspace' in task ? task.workspace : undefined;
  return {
    task_id: task.id,
    character: { id: task.characterId, name: character?.name ?? null, agent_kind: character?.agentKind ?? null },
    status: task.status,
    mission_id: task.missionId ?? null,
    driver: task.driver ?? null,
    origin,
    idempotency_key: task.idempotencyKey ?? null,
    idempotent_replay: replay,
    timeout_ms: task.timeoutMs ?? DEFAULT_TASK_TIMEOUT_MS,
    idle_timeout_ms: task.idleTimeoutMs ?? null,
    max_output_events: task.maxOutputEvents ?? null,
    workspace: workspace ? {
      base_ref: workspace.baseRef ?? 'HEAD',
      branch: workspace.branch ?? `stratix/${task.id}`,
      retain: workspace.retain ?? true,
      allowed_paths: workspace.delivery?.allowedPaths ?? null,
      forbidden_paths: workspace.delivery?.forbiddenPaths ?? null,
      verification_commands: workspace.delivery?.verificationCommands ?? null,
    } : null,
    queued_at: task.createdAt,
    poll: { tool: 'stratix_task_status', args: { task_id: task.id } },
    wait: { tool: 'stratix_task_wait', args: { task_id: task.id } },
  };
}

function optionalWorkspace(args: Readonly<Record<string, unknown>>): TaskWorkspaceSpec | undefined {
  const value = optionalObject(args, 'workspace');
  if (!value) return undefined;
  const baseRef = optionalString(value, 'base_ref');
  const branch = optionalString(value, 'branch');
  const retain = optionalBoolean(value, 'retain', true);
  return {
    ...(baseRef !== undefined ? { baseRef } : {}),
    ...(branch !== undefined ? { branch } : {}),
    retain,
  };
}

function requiredDelivery(args: Readonly<Record<string, unknown>>) {
  const allowedPaths = optionalStringArray(args, 'allowedPaths');
  const forbiddenPaths = optionalStringArray(args, 'forbiddenPaths') ?? [];
  const verificationCommands = optionalStringArray(args, 'verificationCommands');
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
  try {
    return normalizeTaskDeliveryContract({ allowedPaths, forbiddenPaths, verificationCommands });
  } catch (error) {
    throw new McpToolError('invalid_arguments', error instanceof Error ? error.message : String(error), {
      hint: '路径只接受非空 repo-relative POSIX 文件/目录前缀；禁止绝对路径、..、反斜杠和 .git',
    });
  }
}

export const taskAssignTool: ToolSpec = {
  name: 'stratix_task_assign',
  domain: 'task',
  verb: 'assign',
  order: 2,
  description: [
    '派一条角色任务：把一段自由文本指令交给指定角色，由该角色绑定的 CLI agent 执行，产出文本结果。',
    '何时用：需要某个角色干一件具体的事（写代码、查资料、审阅）。',
    '何时不用：只问一句话或要一次讨论 —— 用 stratix_chat_send（⚠ 本部署暂不可用，见其描述：对话只在应用内的聊天抽屉里发生）；要编组多人协同 —— 用 stratix_mission_create。',
    '边界：每个角色串行执行（并发 1），入队即返回、不等执行完。timeout_ms 是这条任务每轮 CLI 执行的超时（缺省 600000，上限 3600000），',
    '首轮与计划批准后的续段都按该值计时，超时判失败；回执回显这条任务的实际生效值。',
    'idle_timeout_ms 是连续无输出判死阈值：缺省不启用（保持旧行为）；传 0 启用推荐默认 180000ms，正整数表示自定义阈值。',
    'max_output_events 是输出事件数预算：缺省不限；传 0 使用默认 10000，正整数表示自定义上限；超额以 output_budget_exceeded 失败。',
    'workspace 必填并声明隔离工作区：base_ref 缺省 HEAD，branch 缺省 stratix/<task_id>；Stratix 创建 git worktree 并以其为 agent cwd。',
    'allowedPaths（非空）与 verificationCommands（非空）必填，forbiddenPaths 可缺省 []：它们是持久化交付合同，不是提示词建议。',
    'worker 返回 done 后，G2 会在 worktree 内真实逐条执行验证并审计 baseCommit 到当前工作区的已跟踪/untracked 文件；forbidden 优先，越界或验证失败均走 failed。',
    'workspace.retain 缺省 true（保留目录）；false 会在自动 WIP commit、保存 commit/diff/log/交付审计后回收目录，分支与登记记录保留。',
    'mission_id 给了就把该任务挂在这条编组任务上，任务终态自动回报给它（完成 → 编组任务收尾；失败 → 按中止收尾）。',
    'mission_id 必须来自 stratix_mission_create 的回执（或 stratix_world_snapshot 的 missions 列表）—— 编组任务不存在时一律拒收（mission_not_found），零副作用：不建单、不派活、不起 CLI。',
    'origin 是审计来源（合法取值 mcp / agent / script）：缺省记 mcp；由 agent 经 MCP 派单时必须显式传 origin="agent"（区分"人派的单"与"agent 派的单"）。',
    'idempotencyKey（别名 idempotency_key）是幂等派单键：重复提交返回同一 task_id，不再次入队或执行；回执可用 stratix_task_wait 等待终态。',
    'driver 是派单来源与项目活跃驱动者标识；外部 agent 先用 stratix_driver_claim 显式接管，再携同一 driver 派单。非活跃 driver 返回 driver_not_active。',
    '错误：unknown_character / character_unbound / agent_not_installed / character_offline（可重试）/',
    'task_capacity_exceeded（可重试）/ mission_not_found（mission_id 不存在，不可重试）/',
    'invalid_arguments（prompt 为空或超长、timeout_ms / idle_timeout_ms / max_output_events 越界、origin 非法、顶层未知字段 —— 如把 mission_id 写成 camelCase 的 missionId，一律拒收不做静默兼容）。',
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
      mission_id: {
        type: ['string', 'null'],
        description:
          '关联的编组任务 id（必须来自 stratix_mission_create 的回执或 stratix_world_snapshot 的 missions 列表）；缺省 = 普通派发。id 不存在 → mission_not_found（拒收，不建单）。键名必须逐字是 mission_id：camelCase 的 missionId 属未知字段，invalid_arguments 拒收。',
      },
      timeout_ms: {
        type: 'integer',
        minimum: 1000,
        maximum: MAX_TASK_TIMEOUT_MS,
        default: DEFAULT_TASK_TIMEOUT_MS,
        description: '这条任务每轮 CLI 执行的超时（毫秒），首轮与续段都生效；缺省 600000，上限 3600000。',
      },
      idle_timeout_ms: {
        type: 'integer',
        minimum: 0,
        maximum: MAX_TASK_IDLE_TIMEOUT_MS,
        description:
          '连续无输出判死阈值（毫秒）。缺省不启用；传 0 使用推荐默认 180000；正整数为自定义阈值，上限 3600000。',
      },
      max_output_events: {
        type: 'integer',
        minimum: 0,
        maximum: MAX_TASK_OUTPUT_EVENTS,
        description:
          '非终态输出事件数预算。缺省不限；传 0 使用默认 10000；正整数为自定义上限，上限 1000000。',
      },
      workspace: {
        type: 'object',
        properties: {
          base_ref: { type: 'string', description: '基点 ref，缺省 HEAD；派发时固定为 commit。' },
          branch: { type: 'string', description: '新分支名，缺省 stratix/<task_id>。' },
          retain: {
            type: 'boolean',
            default: true,
            description: '终态后是否保留目录；false = 保存现场后回收（分支与登记不删）。',
          },
        },
        additionalProperties: false,
      },
      allowedPaths: {
        type: 'array',
        items: { type: 'string', minLength: 1 },
        description: '允许写入的 repo-relative 精确文件或目录前缀；禁止绝对路径、..、反斜杠和 .git。',
      },
      forbiddenPaths: {
        type: 'array',
        items: { type: 'string', minLength: 1 },
        default: [],
        description: '禁止写入的 repo-relative 精确文件或目录前缀；优先级高于 allowedPaths，缺省 []。',
      },
      verificationCommands: {
        type: 'array',
        items: { type: 'string', minLength: 1 },
        description: 'worker done 后在任务 worktree 内逐条真实执行的交付验证命令；全部 exit 0 才可 completed。',
      },
      origin: {
        type: 'string',
        enum: [...ORIGIN_VALUES],
        default: DEFAULT_ORIGIN,
        description:
          '审计来源（取值 mcp / agent / script；ui 不接受）。缺省按调用通道记为 mcp；agent 经 MCP 派单必须显式传 agent。',
      },
      idempotencyKey: { type: 'string', minLength: 1, maxLength: 200, description: '幂等派单键；同键重复提交返回首次任务。' },
      idempotency_key: { type: 'string', minLength: 1, maxLength: 200, description: 'idempotencyKey 的 snake_case 别名。' },
      driver: { type: 'string', minLength: 1, maxLength: 100, description: '项目活跃驱动者标识；缺省使用当前 MCP 端点身份。' },
    },
    required: ['character', 'prompt', 'workspace', 'allowedPaths', 'verificationCommands'],
    additionalProperties: false,
  },
  errors: [
    'invalid_arguments',
    'unknown_character',
    'character_unbound',
    'agent_not_installed',
    'character_offline',
    'task_capacity_exceeded',
    'driver_not_active',
    'mission_not_found',
    'internal_error',
  ],
  readOnly: false,
  handler: async (args, host) => {
    // ⓪ 顶层未知字段拒绝（task_201_05）：先于一切读取与副作用 —— 此刻连世界态都还没读，
    //    拒收天然零副作用（不建单、不派 CLI、不动 mission）。词表依据见 ASSIGN_TOP_FIELDS。
    const unknownTopField = Object.keys(args).find(
      (key) => !ASSIGN_TOP_FIELDS.includes(key as (typeof ASSIGN_TOP_FIELDS)[number])
    );
    if (unknownTopField) {
      throw new McpToolError('invalid_arguments', `参数 ${unknownTopField} 不是已知字段`, {
        hint: `本工具只接受这些参数：${ASSIGN_TOP_FIELDS.join(' / ')}；键名逐字按 schema 写（编组关联是 mission_id，camelCase 的 missionId 不做静默兼容）`,
      });
    }
    const characterId = requireString(args, 'character');
    const promptRaw = requireString(args, 'prompt');
    const missionId = optionalStringOrNull(args, 'mission_id') ?? null;
    const requestedTimeout = optionalInteger(args, 'timeout_ms', { min: 1000, max: MAX_TASK_TIMEOUT_MS });
    const requestedIdleTimeout = optionalInteger(args, 'idle_timeout_ms', {
      min: 0,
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
          ? DEFAULT_TASK_IDLE_TIMEOUT_MS
          : requestedIdleTimeout;
    const maxOutputEvents =
      requestedMaxOutputEvents === undefined
        ? undefined
        : requestedMaxOutputEvents === 0
          ? DEFAULT_TASK_MAX_OUTPUT_EVENTS
          : requestedMaxOutputEvents;
    const workspaceValue = optionalWorkspace(args);
    if (!workspaceValue) {
      throw new McpToolError('invalid_arguments', '外部派单必须声明托管 workspace', {
        hint: '传入 workspace:{}（可选 base_ref/branch/retain），由 Stratix 创建并托管独立 worktree；不要传本地绝对路径',
      });
    }
    const workspace = { ...workspaceValue, delivery: requiredDelivery(args) };
    const camelKey = optionalString(args, 'idempotencyKey');
    const snakeKey = optionalString(args, 'idempotency_key');
    if (camelKey && snakeKey && camelKey !== snakeKey) {
      throw new McpToolError('invalid_arguments', 'idempotencyKey 与 idempotency_key 同时给出时必须一致');
    }
    const idempotencyKey = camelKey ?? snakeKey;
    if (idempotencyKey && idempotencyKey.length > 200) {
      throw new McpToolError('invalid_arguments', 'idempotencyKey 不能超过 200 字符');
    }
    const driver = normalizeTaskDriver(optionalString(args, 'driver')
      ?? host.defaultDriver
      ?? DEFAULT_EXTERNAL_TASK_DRIVER);
    if (!driver) throw new McpToolError('invalid_arguments', 'driver 不能含空白或控制字符，且最长 100 字');

    // origin：显式值必须在合法取值集内（mcp / agent / script）；缺省 = mcp。
    const originRaw = optionalString(args, 'origin');
    let origin: Origin = DEFAULT_ORIGIN;
    if (originRaw !== undefined) {
      if (!ORIGIN_VALUES.includes(originRaw as (typeof ORIGIN_VALUES)[number])) {
        throw new McpToolError('invalid_arguments', `origin「${originRaw}」不合法`, {
          hint: 'origin 只能是 mcp / agent / script；经 MCP 派单缺省即记 mcp',
        });
      }
      origin = originRaw as Origin;
    }

    const prompt = promptRaw.trim();
    if (prompt.length === 0) {
      throw new McpToolError('invalid_arguments', 'prompt 不能为空', {
        hint: '给出一句明确的任务指令',
      });
    }
    if (countCodePoints(prompt) > MAX_TASK_PROMPT_LEN) {
      throw new McpToolError(
        'invalid_arguments',
        `prompt 超过 ${MAX_TASK_PROMPT_LEN} 码点上限`,
        { hint: '把指令拆短后重试' }
      );
    }
    const state = host.getWorldState();

    // 重复键先于角色/容量守门：原角色可能已删除，原任务也可能已终态；重放仍只取原回执。
    if (idempotencyKey) {
      const inMemory = (state.tasks ?? []).find((task) => task.idempotencyKey === idempotencyKey);
      let persisted: PersistedTaskRecord | null = null;
      if (!inMemory && host.findTaskByIdempotencyKey) {
        try {
          persisted = await host.findTaskByIdempotencyKey(idempotencyKey);
        } catch (error) {
          throw new McpToolError('internal_error', '幂等派单键读取失败；为避免重复执行，本次未派单', {
            hint: error instanceof Error ? error.message : String(error),
          });
        }
      }
      const existing = inMemory ?? persisted;
      if (existing) {
        return toToolResult({ ok: true, data: assignmentReceipt(existing, host.getWorldState(), origin, true) });
      }
    }

    // ── mission_id 存在性校验（@since v3.8 / task_143）：**先验后派**，零副作用 ──
    // why 必须先验：mission_id 是**引用型入参**，此前是裸通道 —— 手滑一位（mission_R1_ID）
    //   照收照跑，任务真执行、产出可取，但终态回报无处可落（编组永远等不到回报），
    //   且全程零信号（评估报告 r4 P1：假 id 照收 / 回执回显 / 回报静默蒸发）。
    // why 判据是**查**出来的不是算出来的：不在名册里就是不存在（与 mission_cancel 的 unknown 拒绝同口径）。
    // why 放在派单命令**之前**：拒收时一条单都不建、一次 CLI 都不起（零副作用铁律）。
    if (missionId !== null) {
      const missions = state.missions ?? [];
      if (!missions.some((mission) => mission.id === missionId)) {
        throw new McpToolError('mission_not_found', `编组任务「${missionId}」不存在`, {
          retryable: false,
          hint:
            'mission_id 必须来自 stratix_mission_create 的回执（或 stratix_world_snapshot 的 missions 列表）：先用 mission_create 建一条，或用 snapshot 查真实 id 后重试',
        });
      }
    }

    // ── 前置守门（与 app 层 guardTaskCharacter 同一份判定口径；app 层出队时仍会再守一次）──
    guardCharacter(state, characterId, 'assign');
    const character = state.characters.find((item) => item.id === characterId);
    const instanceId = character?.instanceId ?? state.activeInstanceId ?? DEFAULT_INSTANCE_ID;
    const driverRejection = host.drivers?.authorize(instanceId, driver);
    if (driverRejection) {
      throw new McpToolError('driver_not_active', driverRejection, {
        retryable: false,
        hint: `先用 stratix_driver_claim 为项目 ${instanceId} 显式接管 driver=${driver}，或改用当前活跃 driver`,
      });
    }
    if ((state.tasks ?? []).length >= MAX_TASKS) {
      throw new McpToolError('task_capacity_exceeded', `任务队列已满（上限 ${MAX_TASKS}）`, {
        hint: '等在办任务收尾后重试',
      });
    }

    // ── 派单：只发 core 命令，落库与相位由 core 状态机裁决 ──
    const before = new Set((state.tasks ?? []).map((task) => task.id));
    host.dispatchCommand({
      type: 'task.assign',
      characterId,
      prompt,
      missionId,
      timeoutMs: requestedTimeout,
      idleTimeoutMs,
      maxOutputEvents,
      idempotencyKey,
      driver,
      workspace,
    });

    // 回读核对：命令通道是 fire-and-forget（runtime 不回传结果），只能靠状态差分确认落地。
    const created = (host.getWorldState().tasks ?? [])
      .filter((task) => !before.has(task.id) && task.characterId === characterId && task.prompt === prompt)
      .pop();
    if (!created) {
      const rejection = host.drivers?.authorize(instanceId, driver);
      if (rejection) throw new McpToolError('driver_not_active', rejection, { retryable: false });
      throw new McpToolError(
        'internal_error',
        '派单未落地：本进程没有 core 运行时接管这条命令',
        { hint: '确认 Stratix 运行时在本进程已启动后再派单' }
      );
    }

    return toToolResult({ ok: true, data: assignmentReceipt(created, host.getWorldState(), origin, false) });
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
  description: '读取结构化任务结果信封：状态/failureCode、workspace、changes、真实 verification、writeScope/g2 门状态与违规路径、artifacts 和编排依赖；G2 数据来自持久审计，服务重建后仍可读取。',
  inputSchema: { type: 'object', properties: { task_id: { type: 'string' } }, required: ['task_id'], additionalProperties: false },
  errors: ['invalid_arguments', 'task_not_found', 'internal_error'],
  handler: async (args, host) => {
    const taskId = requireString(args, 'task_id');
    const result = await taskResults(host).get(taskId);
    if (!result) throw new McpToolError('task_not_found', `任务「${taskId}」不存在`);
    return toToolResult({ ok: true, data: result });
  },
};

export const taskListTool: ToolSpec = {
  name: 'stratix_task_list', domain: 'task', verb: 'list', order: 3.2, readOnly: true,
  description: '按 view=active|done|failed 与可选 instance 读取批量结果信封；next_cursor 非空时原样传入继续翻页。',
  inputSchema: {
    type: 'object', properties: {
      view: { type: 'string', enum: ['active', 'done', 'failed'], default: 'active' },
      instance: { type: 'string' }, cursor: { type: 'string' },
      driver: { type: 'string', description: '可选：只读指定来源发起的任务。' },
      limit: { type: 'integer', minimum: 1, maximum: 100, default: 20 },
    }, additionalProperties: false,
  },
  errors: ['invalid_arguments', 'internal_error'],
  handler: async (args, host) => {
    const view = optionalString(args, 'view') ?? 'active';
    if (view !== 'active' && view !== 'done' && view !== 'failed') {
      throw new McpToolError('invalid_arguments', 'view 只能是 active / done / failed');
    }
    const limit = optionalInteger(args, 'limit', { min: 1, max: 100 }) ?? 20;
    const instanceId = optionalString(args, 'instance');
    const driver = optionalString(args, 'driver');
    const cursor = optionalString(args, 'cursor');
    try {
      const page: TaskResultListPage = await taskResults(host).list({
        view, limit,
        ...(instanceId ? { instanceId } : {}),
        ...(driver ? { driver } : {}),
        ...(cursor ? { cursor } : {}),
      });
      return toToolResult({ ok: true, data: { tasks: page.tasks, next_cursor: page.nextCursor } });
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

export const taskStatusTool: ToolSpec = {
  name: 'stratix_task_status',
  domain: 'task',
  verb: 'status',
  order: 3,
  description: [
    '读取一条角色任务的当前状态与结果摘要。',
    '何时用：派单后查进展；任务回报完成时取结果。',
    '何时不用：只想知道"还有谁在忙" —— 用 stratix_world_snapshot；要取消一条排队中的任务 —— 用 stratix_task_cancel。',
    '边界：include_output=false（缺省）时 output 是摘要（core 侧 CharacterTask.output 本就只存摘要，上限 2000 码点）；',
    'include_output=true 时取 SQLite 里的全文（可能很长，仅在确需原文时用；库里还没有这一条时回落摘要并把',
    'output_truncated 置为 true）。任务处于 awaiting_approval 时额外返回 plan（计划草稿，待用户裁决；此时任务不会自行继续）。',
    '错误：task_not_found。',
  ].join('\n'),
  inputSchema: {
    type: 'object',
    properties: {
      task_id: { type: 'string', description: '任务 id（派单回执里给的那个）。' },
      include_output: {
        type: 'boolean',
        default: false,
        description: 'true = 返回执行结果全文；false = 只回摘要。',
      },
    },
    required: ['task_id'],
    additionalProperties: false,
  },
  errors: ['task_not_found', 'invalid_arguments'],
  readOnly: true,
  handler: async (args, host) => {
    const taskId = requireString(args, 'task_id');
    const includeOutput = optionalBoolean(args, 'include_output', false);

    const state = host.getWorldState();
    const task = (state.tasks ?? []).find((item) => item.id === taskId);
    if (!task) {
      throw new McpToolError('task_not_found', `任务「${taskId}」不存在`, {
        hint: '用 stratix_world_snapshot 确认任务 id',
      });
    }

    const character = state.characters.find((c) => c.id === task.characterId);
    const summary = task.output ?? '';

    let output = summary;
    let outputTruncated: boolean;
    if (includeOutput) {
      const full = host.readTaskOutput ? await host.readTaskOutput(taskId) : null;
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

    return toToolResult({
      ok: true,
      data: {
        task_id: task.id,
        character: {
          id: task.characterId,
          name: character?.name ?? null,
        },
        status: task.status,
        mission_id: task.missionId ?? null,
        driver: task.driver ?? null,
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
            }
          : null,
        poll: {
          tool: 'stratix_task_status',
          args: { task_id: task.id },
        },
      },
    });
  },
};

export const taskCancelTool: ToolSpec = {
  name: 'stratix_task_cancel',
  domain: 'task',
  verb: 'cancel',
  order: 4,
  description: [
    '取消一条**排队中**的角色任务。',
    '何时用：派错了单、任务不再需要，在它开跑之前叫停。',
    '何时不用：任务已经在跑 —— 取消**不杀在跑的任务**，此时会返回 task_not_cancellable（在跑的任务只能等它跑完或失败）；',
    '任务已终态 —— 同上，历史不改写。',
    '边界：只有 queued 相位可取消；running / awaiting_approval / 终态一律拒绝并回当前相位。',
    '取消不产生结果输出（output 恒为固定占位文案「任务在排队时被取消」）。',
    '错误：task_not_found / task_not_cancellable。',
  ].join('\n'),
  inputSchema: {
    type: 'object',
    properties: {
      task_id: { type: 'string', description: '任务 id（派单回执里给的那个）。' },
    },
    required: ['task_id'],
    additionalProperties: false,
  },
  errors: ['task_not_found', 'task_not_cancellable', 'invalid_arguments'],
  readOnly: false,
  handler: (args, host) => {
    const taskId = requireString(args, 'task_id');

    // 存在性是**查**出来的（不是判出来的）：不在状态里就是 not-found。
    const before = (host.getWorldState().tasks ?? []).find((task) => task.id === taskId);
    if (!before) {
      throw new McpToolError('task_not_found', `任务「${taskId}」不存在`, {
        hint: '用 stratix_world_snapshot 确认任务 id',
      });
    }
    const previousStatus = before.status;

    // 相位裁决交给 core 状态机（core/task/machine.ts 的 cancel 分支：只认 queued）——
    // 工具侧不另写一套判定，否则两套规则必然漂移。命令是同步的，投完就能读回结果。
    host.dispatchCommand({ type: 'task.cancel', taskId });

    const after = (host.getWorldState().tasks ?? []).find((task) => task.id === taskId);
    if (!after) {
      throw new McpToolError('internal_error', '取消后任务从状态里消失了（不应发生）', {
        hint: '查服务端日志确认 core 运行时是否异常',
      });
    }
    if (before.status === 'queued' && after.status === 'cancelled') {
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
    if (after.status !== 'queued') {
      // 状态机拒了（running / awaiting_approval / 终态）—— 如实回当前相位。
      throw new McpToolError(
        'task_not_cancellable',
        `任务「${taskId}」当前是 ${after.status} 相位，只有排队中的任务可取消`,
        { hint: '先查 stratix_task_status 看当前相位；在跑的任务只能等它跑完或失败' }
      );
    }
    // 仍是 queued —— 排队中的任务被取消后必然变 cancelled，所以"没变"只可能是命令没人接管。
    throw new McpToolError(
      'internal_error',
      '取消未落地：本进程没有 core 运行时接管这条命令',
      { hint: '确认 Stratix 运行时在本进程已启动后再取消' }
    );
  },
};

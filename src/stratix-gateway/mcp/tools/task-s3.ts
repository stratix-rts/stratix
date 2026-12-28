/**
 * 文件职责：S3 T1（task_1798458602204_9 · docs/design/mcp-surface-final-spec.md §6 必含清单组 3）——
 *   `stratix_task` 域工具的四个新 action 的实现件：get（任务全文）/ checkpoint（进度检查点留痕）/
 *   update（受控改单：墙钟延长）/ reopen（failed / cancelled 原位复活 → queued）。
 *   四件**只进域路由表**（tools/domain.ts TASK_ROUTES），不进 DEFAULT_MCP_TOOLS —— tools/list 的
 *   工具数不变（101），编排面经 `stratix_task{action:…}` 调用。
 *   留痕两份台账（都是 `<dataDir>/` 下的 append-only jsonl）：checkpoint → task-checkpoint-ledger.ts；
 *   reopen 的复活事实 → task-reopen-ledger.ts（任务本体上的 reopenHistory 只活在**世界态**里，落库快照
 *   没有 reopen 字段 ⇒ 台账是它在盘上的持久投影，服务重启后 task.get 仍读得到）。
 * 输入：`task_id`（+ 各自的必填项）与可选 `driver`（身份取「入参 → 端点缺省」，与 cancel / steer 同一把尺）。
 * 输出：旧面同形回执 `{ok:true, data:{task_id, …}}`（v3 信封按 task.* 桥接具名主键 taskId + state）。
 * 禁止事项：
 *   1. 在工具层写相位 —— reopen 的相位裁决在 core 状态机（task-engine 的 `reopen` 动作：只认
 *      failed / cancelled），工具只投动作、读回权威快照；
 *   2. 冒充 core 没有的写面 —— update 今天只有「墙钟延长」一条真实写口（执行环 extendTaskTimeout），
 *      其它 patch 键显式拒收并列出支持清单，不静默吞掉；
 *   3. 把检查点写成任务契约字段 —— 它是编排面留痕（台账 jsonl），core 不为它开字段。
 *
 * @since task_1798458602204_9（S3 T1 · mission_1798423016232_25）。
 */

import type { CharacterTask } from '@stratix-rts/task-engine';
import { MAX_TASK_SUMMARY_LEN } from '@stratix-rts/task-engine';

import type { PersistedTaskRecord } from '../../../app/services/persistence/task-record-dao';
import { MAX_TASK_TIMEOUT_EXTENSION_MS } from '../../../app/services/task-service';
import { scopeOf } from '../../../core/project/entity-scope';
import { DEFAULT_EXTERNAL_TASK_DRIVER, isTerminalTaskStatus, normalizeTaskDriver } from '../../../core/task';
import { countCodePoints, optionalString, requireNumber, requireString } from '../args';
import { McpToolError, toToolResult } from '../envelope';
import type { McpHost, ToolSpec } from '../types';

import { findPersistedTaskForRead, findTaskForRead } from './task';
import {
  appendTaskCheckpoint,
  MAX_TASK_CHECKPOINT_NOTE_CODE_POINTS,
  readTaskCheckpoints,
} from './task-checkpoint-ledger';
import { appendTaskReopenRecord, readTaskReopenRecords, type TaskReopenLedgerRecord } from './task-reopen-ledger';

/** reopen 理由上限（码点）。 */
export const MAX_TASK_REOPEN_REASON_CODE_POINTS = 500;
/** update 理由上限（码点；与 steer 延时分支的 reason 同一口径）。 */
const MAX_TASK_UPDATE_REASON_CODE_POINTS = 2_000;

/** 读一条任务（世界态优先，残单按需收编；再退库行）—— 四件共用同一份读口。 */
function readTaskOrThrow(host: McpHost, taskId: string, verb: string): CharacterTask | PersistedTaskRecord {
  const storeTask = findTaskForRead(host, taskId);
  const persisted = storeTask ? null : findPersistedTaskForRead(host, taskId);
  const task = storeTask ?? persisted ?? undefined;
  if (!task) {
    throw new McpToolError('task_not_found', `任务「${taskId}」不存在`, {
      hint: `用 stratix_task list / stratix_field battlefield_snapshot 确认任务 id（${verb} 只对在册任务生效）`,
    });
  }
  return task;
}

/**
 * 编排写动作的三道门（与 cancel / steer 的在办分支同一把尺）：① 副本归属 ② 活跃 driver 鉴权 ③ 返回归一后的 driver。
 * 返回 null = 任务不在世界态（库行没有副本归属可比，调用方按 not_found 处理）。
 */
function guardOrchestrationWrite(host: McpHost, args: Readonly<Record<string, unknown>>, task: CharacterTask): string {
  const state = host.getWorldState();
  const taskInstance = scopeOf(task.instanceId);
  const activeInstance = scopeOf(state.activeInstanceId);
  if (taskInstance !== activeInstance) {
    throw new McpToolError('task_not_found', `任务「${task.id}」不在当前副本（${activeInstance}）里`, {
      hint: `该任务属于副本 ${taskInstance}；切到那个副本再操作`,
    });
  }
  const driver = normalizeTaskDriver(optionalString(args, 'driver') ?? host.defaultDriver ?? DEFAULT_EXTERNAL_TASK_DRIVER);
  if (!driver) throw new McpToolError('invalid_arguments', 'driver 不能含空白或控制字符，且最长 100 字');
  const driverRejection = host.drivers?.authorize(taskInstance, driver);
  if (driverRejection) {
    throw new McpToolError('driver_not_active', driverRejection, {
      retryable: false,
      hint: `先用 stratix_driver_claim 为项目 ${taskInstance} 显式接管 driver=${driver}，或改用当前活跃 driver`,
    });
  }
  return driver;
}

/** 理由文本的门：trim 后 1..max 码点（空串 / 超长拒收）。 */
function requireReason(args: Readonly<Record<string, unknown>>, key: string, max: number): string {
  const raw = optionalString(args, key);
  if (raw === undefined || raw.trim().length === 0) {
    throw new McpToolError('invalid_arguments', `参数 ${key} 必填（trim 后 1..${max} 码点）`);
  }
  const reason = raw.trim();
  if (countCodePoints(reason) > max) {
    throw new McpToolError('invalid_arguments', `参数 ${key} 超长（上限 ${max} 码点，实得 ${countCodePoints(reason)}）`);
  }
  return reason;
}

/* ────────────────────────── get：任务全文 ────────────────────────── */

export const taskGetTool: ToolSpec = {
  name: 'stratix_task_get',
  domain: 'task',
  verb: 'get',
  order: 3.5,
  description: [
    '读取一条角色任务的**全文**：任务指令原文（prompt）、全部契约字段（编组 / 副本 / 承接人 / 超时 / 工作区 / 合同 spec / 标签 / 依赖 / 认领 / 成果物 / 重开记录）、进度检查点（checkpoints）与决策字段 reopenable（此刻能不能 stratix_task reopen）。',
    '何时用：要读任务指令原文或合同全文； reopen 后看上一轮终态记录（reopen_history）；看编排者在任务上记过哪些检查点。',
    '何时不用：只要当前相位与结果摘要 —— 用 stratix_task_status（轻量）；要等它到某个相位 —— 用 stratix_task_wait。',
    '边界：世界态优先，在办残单按需收编，终态或不可收编的 id 再回读库行（来源标 from_store —— 默认投影按既有 compact 口径不带该键，debug:true 取回）；output 是结果全文（库里没有时回落摘要并置 output_truncated=true）；checkpoints 恒在（空数组 = 没记过；宿主没有落盘目录时同样为空）；reopen_history 优先取任务本体的记录链（世界态）；任务本体不带链（重启后被收编的在办行）或读的是库行（终态行不收编）时回落到重开台账 <dataDir>/task-reopens.jsonl（同一批事实、同一形状；库行腿的 reopen_history 恒在）。',
    '错误：task_not_found（世界态与库行都不存在）/ invalid_arguments / internal_error（库读失败）。',
  ].join('\n'),
  inputSchema: {
    type: 'object',
    properties: {
      task_id: { type: 'string', description: '任务 id（派单回执里给的那个）。' },
    },
    required: ['task_id'],
    additionalProperties: false,
  },
  errors: ['task_not_found', 'invalid_arguments', 'internal_error'],
  readOnly: true,
  handler: async (args, host) => {
    const taskId = requireString(args, 'task_id');
    const storeTask = findTaskForRead(host, taskId);
    const persisted = storeTask ? null : findPersistedTaskForRead(host, taskId);
    const task = storeTask ?? persisted ?? undefined;
    if (!task) {
      throw new McpToolError('task_not_found', `任务「${taskId}」不存在`, {
        hint: '用 stratix_task list / stratix_field battlefield_snapshot 确认任务 id',
      });
    }
    const fromStore = storeTask !== undefined;

    // 结果全文：世界态任务走宿主全文读口；库行的 output 本就是全文（completed=结果 / failed=原因）。
    const summary = task.output ?? '';
    let output = summary;
    let outputTruncated: boolean;
    if (fromStore) {
      const full = host.readTaskOutput ? await host.readTaskOutput(taskId) : null;
      if (full !== null && full.length > 0) {
        output = full;
        outputTruncated = false;
      } else {
        output = summary;
        outputTruncated = countCodePoints(summary) >= 2_000;
      }
    } else {
      outputTruncated = false;
    }

    // 检查点台账（编排面留痕）：没有落盘目录 = 记不了也读不到 ⇒ 空数组（如实）。
    const checkpoints = host.dataDir ? await readTaskCheckpoints(host.dataDir, taskId) : [];

    const live = fromStore ? (task as CharacterTask) : null;
    // 重开台账（同一批事实的持久投影）：任务不在世界态（库行腿）、或世界态里的任务本体不带记录链
    //   （重启后被收编的在办行 —— 库行快照没有 reopen 字段）时，从这里读回重开记录。
    const reopens = host.dataDir ? await readTaskReopenRecords(host.dataDir, taskId) : [];
    const reopenFieldsOf = (records: readonly TaskReopenLedgerRecord[]): Record<string, unknown> => {
      const latest = records[records.length - 1];
      return latest === undefined
        ? {}
        : {
            reopened_at: latest.reopenedAt,
            reopen_count: records.length,
            reopen_reason: latest.reason,
            reopen_history: records.map(({ kind: _kind, task_id: _taskId, ...record }) => record),
          };
    };
    const data: Record<string, unknown> = {
      task_id: task.id,
      from_store: fromStore,
      status: task.status,
      character_id: task.characterId,
      prompt: task.prompt,
      created_at: task.createdAt,
      started_at: task.startedAt,
      ended_at: task.endedAt,
      output,
      output_truncated: outputTruncated,
      ...(task.missionId !== undefined && task.missionId !== null ? { mission_id: task.missionId } : {}),
      ...(task.instanceId !== undefined && task.instanceId !== null ? { instance_id: task.instanceId } : {}),
      ...(task.artifacts !== undefined && task.artifacts !== '' ? { artifacts: task.artifacts } : {}),
      ...(task.plan !== undefined && task.plan !== '' ? { plan: task.plan } : {}),
      checkpoints,
    };
    if (live !== null) {
      Object.assign(data, {
        ...(live.approvedAt !== undefined ? { approved_at: live.approvedAt } : {}),
        ...(live.cancelledAt !== undefined ? { cancelled_at: live.cancelledAt } : {}),
        ...(live.rejectedAt !== undefined ? { rejected_at: live.rejectedAt } : {}),
        ...(live.rejectedBy !== undefined && live.rejectedBy !== null ? { rejected_by: live.rejectedBy } : {}),
        ...(live.resubmissionCount !== undefined ? { resubmission_count: live.resubmissionCount } : {}),
        ...(live.driver !== undefined ? { driver: live.driver } : {}),
        ...(live.timeoutMs !== undefined ? { timeout_ms: live.timeoutMs } : {}),
        ...(live.idleTimeoutMs !== undefined ? { idle_timeout_ms: live.idleTimeoutMs } : {}),
        ...(live.source !== undefined ? { source: live.source } : {}),
        ...(live.spec !== undefined ? { spec: live.spec } : {}),
        ...(live.workspace !== undefined ? { workspace: live.workspace } : {}),
        ...(live.labels !== undefined ? { labels: live.labels } : {}),
        ...(live.priority !== undefined ? { priority: live.priority } : {}),
        ...(live.poolHint !== undefined ? { pool_hint: live.poolHint } : {}),
        ...(live.pipeline !== undefined ? { pipeline: live.pipeline } : {}),
        ...(live.dependsOn !== undefined ? { depends_on: live.dependsOn } : {}),
        ...(live.kind !== undefined ? { kind: live.kind } : {}),
        ...(live.claim !== undefined ? { claim: live.claim } : {}),
        ...(live.link !== undefined ? { link: live.link } : {}),
        // 重开记录（@since S3 T1）：failed / cancelled 原位复活的留痕 —— 有内容才出键。
        ...(live.reopenedAt !== undefined && live.reopenedAt !== null ? { reopened_at: live.reopenedAt } : {}),
        ...(live.reopenCount !== undefined ? { reopen_count: live.reopenCount } : {}),
        ...(live.reopenReason !== undefined && live.reopenReason !== '' ? { reopen_reason: live.reopenReason } : {}),
        ...(live.reopenHistory !== undefined ? { reopen_history: live.reopenHistory } : {}),
        // 任务本体不带记录链（重启后被收编的在办行）⇒ 回落到重开台账，不让历史随大厅态满掉。
        ...(live.reopenHistory === undefined ? reopenFieldsOf(reopens) : {}),
      });
    } else {
      const row = task as PersistedTaskRecord;
      if (row.timeoutMs !== undefined) data['timeout_ms'] = row.timeoutMs;
      if (row.pipelineId !== undefined && row.pipelineId !== '') data['pipeline_id'] = row.pipelineId;
      // 库行腿的重开记录（@since S3 T1）：任务不在世界态（服务重启后的大厅态 / 已被清出）时，
      //   任务本体上的 reopenHistory 读不到 ⇒ 回落到重开台账（同一批事实的持久投影，形状与记录链同构）；
      //   库行腿的 reopen_history 恒在（空数组 = 台账里也没它的重开记录）。
      const fromLedger = reopenFieldsOf(reopens);
      Object.assign(data, fromLedger, { reopen_history: (fromLedger['reopen_history'] as unknown[] | undefined) ?? [] });
    }
    // 决策字段（§2.4「消费者决策反推字段」）：读到全文后的下一步决策之一是「这条能不能重开」——
    //   只有 failed / cancelled 可 reopen（与 task.reopen 同一把尺：isTerminalTaskStatus 里的两个可逆终态）。
    data['reopenable'] = task.status === 'failed' || task.status === 'cancelled';
    return toToolResult({ ok: true, data });
  },
};

/* ────────────────────────── checkpoint：进度检查点留痕 ────────────────────────── */

export const taskCheckpointTool: ToolSpec = {
  name: 'stratix_task_checkpoint',
  domain: 'task',
  verb: 'checkpoint',
  order: 3.6,
  description: [
    '在一条在办任务上记一条进度检查点（编排面留痕：谁 / 何时 / 哪个相位 / 备注），追加进检查点台账；stratix_task get 的 checkpoints 读回。',
    '何时用：长任务的编排节点（「已过门禁 A」「返修第二轮」）要在任务上留一条可回读的记录；reopen 前记下上一轮的死因摘要。',
    '何时不用：worker 侧的执行进度 —— 走 CLI 自举层的 progress（不接触本面）；编组级检查点 —— 用 stratix_mission checkpoint。',
    '边界：只对在办任务生效（终态任务回 illegal_transition：要续做先 stratix_task reopen）；备注 ≤ 2000 码点；台账 500 行滚动（旧检查点会被挤出）；需要当前副本的活跃 driver 身份（driver_not_active）；宿主没有落盘目录时如实报 internal_error。',
    '错误：task_not_found / illegal_transition / driver_not_active / invalid_arguments / internal_error。',
  ].join('\n'),
  inputSchema: {
    type: 'object',
    properties: {
      task_id: { type: 'string', description: '任务 id（派单回执里给的那个）。' },
      note: {
        type: 'string',
        minLength: 1,
        description: `检查点备注（trim 后 1..${MAX_TASK_CHECKPOINT_NOTE_CODE_POINTS} 码点，逐字落台账）。`,
      },
      driver: {
        type: 'string',
        minLength: 1,
        maxLength: 100,
        description: '项目活跃驱动者标识；缺省使用当前 MCP 端点身份。',
      },
    },
    required: ['task_id', 'note'],
    additionalProperties: false,
  },
  errors: ['task_not_found', 'illegal_transition', 'driver_not_active', 'invalid_arguments', 'internal_error'],
  readOnly: false,
  handler: async (args, host) => {
    const taskId = requireString(args, 'task_id');
    const note = requireReason(args, 'note', MAX_TASK_CHECKPOINT_NOTE_CODE_POINTS);
    const task = readTaskOrThrow(host, taskId, 'checkpoint') as CharacterTask;
    const driver = guardOrchestrationWrite(host, args, task);
    if (isTerminalTaskStatus(task.status)) {
      throw new McpToolError('illegal_transition', `任务「${taskId}」已终态（${task.status}），不再记检查点`, {
        retryable: false,
        hint: '要续做这条任务：stratix_task reopen（failed / cancelled → queued）',
        details: { status: task.status },
      });
    }
    if (!host.dataDir) {
      throw new McpToolError('internal_error', '本进程没有落盘目录，检查点记不了（不假装记上了）', {
        hint: '检查点台账随 service 进程的 dataDir 落盘；stdio 等宿主没有这个目录',
      });
    }
    const existing = await readTaskCheckpoints(host.dataDir, taskId);
    const at = Date.now();
    const record = {
      kind: 'task_checkpoint' as const,
      checkpoint_id: `checkpoint_${at}_${existing.length + 1}`,
      task_id: taskId,
      at,
      note,
      by: driver,
      task_status: task.status,
    };
    await appendTaskCheckpoint(host.dataDir, record);
    return toToolResult({
      ok: true,
      data: {
        task_id: taskId,
        status: task.status,
        checkpoint_id: record.checkpoint_id,
        at,
        note,
        by: driver,
        checkpoints_total: existing.length + 1,
        poll: { tool: 'stratix_task', args: { action: 'get', task_id: taskId } },
      },
    });
  },
};

/* ────────────────────────── update：受控改单 ────────────────────────── */

export const taskUpdateTool: ToolSpec = {
  name: 'stratix_task_update',
  domain: 'task',
  verb: 'update',
  order: 3.7,
  description: [
    '受控改单：按 patch 改一条在办任务的合同字段，并记下改单理由（reason）与改单人（driver）。',
    '何时用：在跑任务要延长墙钟（patch.timeoutMs = 本次加多少毫秒，1..3600000）。',
    '何时不用：改任务指令或追加要求 —— 用 stratix_task steer；换承接人 —— 撤单后重派；改编组字段 —— 用 stratix_mission update。',
    `边界：patch 今天只有 timeout_ms 一条真实写口（执行环 extendTaskTimeout：改合同墙钟 + 审计 + 在飞轮次续期，只有 running 且算得出绝对到期时刻的任务受理）；其余键显式拒收（invalid_arguments，details.supported 列出支持清单）—— core 没有那些写面，不静默吞掉；reason 必填（≤ ${MAX_TASK_UPDATE_REASON_CODE_POINTS} 码点）；需要当前副本的活跃 driver 身份（driver_not_active）。`,
    '错误：task_not_found / invalid_arguments / task_not_steerable（非 running / 无可延期限）/ driver_not_active / internal_error（本进程没有执行环）。',
  ].join('\n'),
  inputSchema: {
    type: 'object',
    properties: {
      task_id: { type: 'string', description: '任务 id（派单回执里给的那个）。' },
      patch: {
        type: 'object',
        description: '要改的字段（键 = 字段名，值 = 新值）；今天只认 timeout_ms。',
        properties: {
          timeout_ms: {
            type: 'integer',
            minimum: 1,
            maximum: MAX_TASK_TIMEOUT_EXTENSION_MS,
            description: `墙钟延长量（毫秒，本次加多少）：1..${MAX_TASK_TIMEOUT_EXTENSION_MS}。`,
          },
        },
        required: ['timeout_ms'],
        additionalProperties: false,
      },
      reason: {
        type: 'string',
        minLength: 1,
        description: `改单理由（trim 后 1..${MAX_TASK_UPDATE_REASON_CODE_POINTS} 码点，进审计）。`,
      },
      driver: {
        type: 'string',
        minLength: 1,
        maxLength: 100,
        description: '项目活跃驱动者标识；缺省使用当前 MCP 端点身份。',
      },
    },
    required: ['task_id', 'patch', 'reason'],
    additionalProperties: false,
  },
  errors: ['task_not_found', 'invalid_arguments', 'task_not_steerable', 'driver_not_active', 'internal_error'],
  readOnly: false,
  handler: async (args, host) => {
    const taskId = requireString(args, 'task_id');
    const reason = requireReason(args, 'reason', MAX_TASK_UPDATE_REASON_CODE_POINTS);
    const patch = (args['patch'] ?? {}) as Record<string, unknown>;
    if (Object.keys(patch).length === 0) {
      throw new McpToolError('invalid_arguments', '参数 patch 不能为空', {
        details: { supported: ['timeout_ms'] },
        hint: '今天只有 timeout_ms 一条写口：patch={timeout_ms:<毫秒>}',
      });
    }
    const task = readTaskOrThrow(host, taskId, 'update') as CharacterTask;
    const driver = guardOrchestrationWrite(host, args, task);
    const timeoutMs = requireNumber({ timeout_ms: patch['timeout_ms'] }, 'timeout_ms');
    if (!host.extendTaskTimeout) {
      throw new McpToolError('internal_error', '本进程没有任务执行环，无法延长在跑任务的墙钟', {
        hint: '墙钟延长需要与执行环同进程（MCP 与 service 同进程时可用）',
      });
    }
    const outcome = await host.extendTaskTimeout(taskId, timeoutMs, reason, driver);
    if (!outcome.ok) {
      if (outcome.code === 'not-found') {
        throw new McpToolError('task_not_found', outcome.message, { hint: '用 stratix_task list 确认任务 id' });
      }
      if (outcome.code === 'invalid-input') {
        throw new McpToolError('invalid_arguments', outcome.message, {
          hint: `timeout_ms 要 1..${MAX_TASK_TIMEOUT_EXTENSION_MS} 的整数毫秒，reason trim 后 1..${MAX_TASK_UPDATE_REASON_CODE_POINTS} 码点`,
        });
      }
      throw new McpToolError('task_not_steerable', outcome.message, {
        retryable: false,
        hint: '先查 stratix_task status 看当前相位：只有运行中且算得出绝对到期时刻的任务能延长墙钟',
        details: { code: outcome.code, reason: outcome.message },
      });
    }
    return toToolResult({
      ok: true,
      data: {
        task_id: outcome.taskId,
        status: outcome.taskStatus,
        applied: ['timeout_ms'],
        unsupported: [],
        reason,
        by: driver,
        old_deadline_at: outcome.oldDeadlineAt,
        new_deadline_at: outcome.newDeadlineAt,
        added_ms: outcome.addedMs,
        at: outcome.at,
        poll: { tool: 'stratix_task', args: { action: 'get', task_id: outcome.taskId } },
      },
    });
  },
};

/* ────────────────────────── reopen：failed / cancelled 原位复活 ────────────────────────── */

export const taskReopenTool: ToolSpec = {
  name: 'stratix_task_reopen',
  domain: 'task',
  verb: 'reopen',
  order: 3.8,
  description: [
    '把一条 failed / cancelled 的任务**原位复活**回 queued（同一个任务号、同一段指令、同一份工作区合同）：上一轮终态（相位 / 收尾时刻 / 收尾文本）记进 reopen_history，任务重新进派发队列。',
    '何时用：一条死任务要续做（原因已排除 / 换人重跑同一条单），又不想另起新单丢掉任务号与编组归属。',
    '何时不用：要带着上一轮 WIP 另起新单 —— 用 stratix_task enqueue（continueFromTaskId）；计划被驳回待重提 —— 用 stratix_task approve / reject（awaiting_approval 不是终态）；已完成的单 —— completed 唯一不可逆，不 reopen。',
    '边界：只认 failed / cancelled（其余相位回 illegal_transition，details.status 带当前相位）；completed 不在此列；需要当前副本的活跃 driver 身份（driver_not_active）；编组相位**不随任务重开**（编组若已被连坐 cancelled，走 stratix_mission reopen / 另建编组）；复活后任务回 queued 走正常派发泵（拉取式任务回待领池等认领）；世界态里已被清出的终态任务无法原位复活（回 task_not_found，指路续 WIP 新单）。',
    '留痕：上一轮终态记录（相位 / 收尾时刻 / 收尾文本）+ 重开理由 + 重开方，一处记进任务本体的 reopen_history（世界态），一处追加进重开台账 <dataDir>/task-reopens.jsonl（落盘，服务重启后 stratix_task get 仍读得到；500 行滚动）。',
    `错误：task_not_found / illegal_transition / driver_not_active / invalid_arguments（reason 必填，≤ ${MAX_TASK_REOPEN_REASON_CODE_POINTS} 码点）/ internal_error（本进程没有 core 运行时接管写面 / 没有落盘目录 —— 这两种未重开；或重开已生效但台账落盘失败 —— 文案会说明世界态已变）。`,
  ].join('\n'),
  inputSchema: {
    type: 'object',
    properties: {
      task_id: { type: 'string', description: '任务 id（派单回执里给的那个）。' },
      reason: {
        type: 'string',
        minLength: 1,
        description: `重开理由（trim 后 1..${MAX_TASK_REOPEN_REASON_CODE_POINTS} 码点，进任务的重开记录）。`,
      },
      driver: {
        type: 'string',
        minLength: 1,
        maxLength: 100,
        description: '项目活跃驱动者标识；缺省使用当前 MCP 端点身份。',
      },
    },
    required: ['task_id', 'reason'],
    additionalProperties: false,
  },
  errors: ['task_not_found', 'illegal_transition', 'driver_not_active', 'invalid_arguments', 'internal_error'],
  readOnly: false,
  handler: async (args, host) => {
    const taskId = requireString(args, 'task_id');
    const reason = requireReason(args, 'reason', MAX_TASK_REOPEN_REASON_CODE_POINTS);
    // reopen 的落点在世界态（core 状态机只裁决世界态里的任务）⇒ 只认 findTaskForRead，不退库行。
    const before = findTaskForRead(host, taskId);
    if (!before) {
      throw new McpToolError('task_not_found', `任务「${taskId}」不存在或已从世界态清出`, {
        hint: '终态任务会被归档清出世界态：要续做请用 stratix_task enqueue（continueFromTaskId 续上一轮 WIP）另起新单',
      });
    }
    const driver = guardOrchestrationWrite(host, args, before);
    if (before.status !== 'failed' && before.status !== 'cancelled') {
      throw new McpToolError(
        'illegal_transition',
        `任务「${taskId}」当前是 ${before.status}，只有 failed / cancelled 可 reopen（completed 唯一不可逆）`,
        {
          retryable: false,
          hint: 'awaiting_approval 用 approve / reject；queued / running 不需要重开；completed 不在此列',
          details: { status: before.status },
        },
      );
    }
    if (!host.taskWriter?.reopenTask) {
      throw new McpToolError('internal_error', '本进程没有 core 运行时接管任务写面，reopen 未落地', {
        hint: '确认 Stratix 运行时在本进程已启动；再用 stratix_task status 看当前相位',
      });
    }
    // 落盘目录是**前置条件**而不是事后补记：重开记录（上一轮终态 + 理由 + 重开方）要进重开台账 ——
    //   没有目录就不重开（在改状态之前拒，不留「复活了、账没记」的半截状态）。
    if (!host.dataDir) {
      throw new McpToolError('internal_error', '本进程没有落盘目录，重开记录无法留痕（设计 §9.1：无内存-only 状态），未重开', {
        hint: '重开台账随 service 进程的 dataDir 落盘；stdio 等宿主没有这个目录',
      });
    }
    const dataDir = host.dataDir;
    const reopened = host.taskWriter.reopenTask(taskId, { reason, by: driver });
    if (!reopened) {
      // 状态机拒了（并发下相位刚变 / 不在世界态）—— 按当下实况回话，不假装复活。
      const current = findTaskForRead(host, taskId);
      throw new McpToolError('illegal_transition', `任务「${taskId}」reopen 未落地（状态机拒绝）`, {
        retryable: false,
        details: { status: current?.status ?? null },
        hint: '再查一次 stratix_task status；只有 failed / cancelled 可 reopen',
      });
    }
    // 重开已生效 ⇒ 把这条复活事实追加进落盘台账（与世界态里的 reopenHistory 同一批事实）。
    //   写失败不吞：世界态已经变了，如实报 internal_error 并在文案里说明「任务已重开、账没记」。
    try {
      await appendTaskReopenRecord(dataDir, {
        kind: 'task_reopen',
        task_id: reopened.id,
        fromStatus: before.status,
        endedAt: before.endedAt ?? null,
        output: before.output.length > MAX_TASK_SUMMARY_LEN
          ? `${before.output.slice(0, MAX_TASK_SUMMARY_LEN)}…`
          : before.output,
        reopenedAt: reopened.reopenedAt ?? Date.now(),
        reason,
        by: driver,
      });
    } catch (error) {
      throw new McpToolError(
        'internal_error',
        `任务「${taskId}」已重开回 queued（世界态已变），但重开记录落盘失败：${error instanceof Error ? error.message : String(error)}`,
        {
          hint: '任务本体上的 reopen_history 仍在世界态里；查 dataDir 的磁盘与权限，必要时用 stratix_task checkpoint 把这次重开补记成检查点',
          details: { status: reopened.status, reopen_count: reopened.reopenCount ?? null },
        },
      );
    }
    return toToolResult({
      ok: true,
      data: {
        task_id: reopened.id,
        status: reopened.status,
        previous_status: before.status,
        reopen_count: reopened.reopenCount ?? null,
        reopened_at: reopened.reopenedAt ?? null,
        reopen_history: reopened.reopenHistory ?? [],
        ...(reopened.missionId !== undefined && reopened.missionId !== null ? { mission_id: reopened.missionId } : {}),
        poll: { tool: 'stratix_task', args: { action: 'wait', task_id: reopened.id } },
      },
    });
  },
};

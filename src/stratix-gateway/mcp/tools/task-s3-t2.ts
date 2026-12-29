/**
 * 文件职责：S3 T2（task_1798466215231_11 · docs/design/mcp-surface-final-spec.md §6 必含清单组 4 / 组 7）——
 *   `stratix_task` 域工具的三件 T2 新增 / 增强能力实现件：
 *   ① assign（增强，路由目标换成本件）：双参数 `characterId`（派给谁）+ `driverName`（以哪个 driver 身份派）
 *      —— R1 全员命中的「driver 语义歧义（填角色还是执行体名）」在此拆成两个具名参数；旧面键 `character`
 *      与同族的 `driver` 照收（两种拼写都认，不破坏既有调用）；实现 = 把身份换进宿主缺省 driver 后
 *      **原样委托旧面 stratix_task_assign 的 handler**（含派单失败回退编组相位那一层），回执只**增**键
 *      （character_id / driver_name：§2.4「assign 的决策是派给谁、占哪条车道 ⇒ 返回体必含」）。
 *   ④ retry（新增）：`retry{fromTaskId, characterId?, driverName?, carryWip?, extraBrief?}` —— 对一条
 *      failed / cancelled 的任务**原子承接重试**：按旧任务自己的合同（写范围 / 验收命令 / 编组 / 超时 /
 *      副本 / 附加可写仓）重建派单参数，carryWip=true（缺省）走 `continueFromTaskId` 续上一轮 WIP 快照，
 *      一次调用 = 一条新任务承接（旧任务原样留在终态，血缘经重试台账可查）。原子性来自旧面派单的
 *      零副作用拒收（预检不过 = 不建单、不占角色、不起 CLI）+ 台账落盘是**前置条件**。
 *   ④ log（新增）：`log{taskId, tail?, since?}` —— 编排面读一条任务的进度：worker 进度台账（S4 的
 *      `stratix progress` 写）+ 检查点留痕（T1）+ 重试承接记录 + 执行会话事件尾部（session_tail /
 *      output_tail 等），按时刻归并、游标续读（§2.3 G9）。
 * 输入：见各件 inputSchema。输出：旧面同形回执 `{ok:true, data:{task_id, …}}`（v3 信封桥接具名主键 taskId）。
 * 禁止事项：
 *   1. 改旧面 stratix_task_assign —— 本文件只读它的 schema / handler；新旧并存金丝雀；
 *   2. 在工具层写相位 —— retry 不动旧任务（它留在终态），新任务的全部语义由旧面派单面裁决；
 *   3. 把 retry 做成「原位复活」—— 原位复活是 task.reopen（T1）；retry 是换代不换组的**新单承接**；
 *   4. 编造进度 —— log 的四个来源里哪个没有就计数 0，不拿别的段冒充。
 *
 * @since task_1798466215231_11（S3 T2 · mission_1798465007636_5）。
 */

import { MAX_TASK_PROMPT_LEN, type CharacterTask } from '@stratix-rts/task-engine';

import type { PersistedTaskRecord } from '../../../app/services/persistence/task-record-dao';
import { DEFAULT_EXTERNAL_TASK_DRIVER, normalizeTaskDriver } from '../../../core/task';
import { countCodePoints, optionalBoolean, optionalInteger, optionalString, requireString } from '../args';
import { McpToolError, toToolResult } from '../envelope';
import type { McpHost, JsonSchemaObject, ToolSpec } from '../types';

import { findTaskSessionId } from './ask-progress';
import { hostWithDriver, resolveIdentity, withAddedDataKeys } from './s3-shared';
import { taskAssignTool, findPersistedTaskForRead, findTaskForRead } from './task';
import { readTaskCheckpoints } from './task-checkpoint-ledger';
import { readTaskProgress } from './task-progress-ledger';
import { appendTaskRetry, readTaskRetriesTo } from './task-retry-ledger';

/** retry 追加要求上限（码点）。 */
export const MAX_TASK_RETRY_EXTRA_BRIEF_CODE_POINTS = 2_000;
/** log 单次返回条数上限 / 缺省。 */
export const TASK_LOG_MAX_TAIL = 200;
export const TASK_LOG_DEFAULT_TAIL = 50;
/** 读会话事件时一次捞的窗口（条）；log 的 tail / since 都在这个窗口里切。 */
const LOG_SESSION_SCAN_LIMIT = TASK_LOG_MAX_TAIL;
/** 一条 log 文本的码点上限（会话事件载荷投影用）。 */
const LOG_ENTRY_TEXT_MAX_CODE_POINTS = 500;

/** 读一条任务（世界态优先，残单按需收编；再退库行）—— retry / log 共用同一份读口（与 T1 四件同尺）。 */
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

/* ────────────────────────── assign：双参数（characterId + driverName） ────────────────────────── */

const LEGACY_ASSIGN_SCHEMA = taskAssignTool.inputSchema;

export const taskAssignS3Tool: ToolSpec = {
  name: 'stratix_task_assign_s3',
  domain: 'task',
  verb: 'assign',
  order: 2,
  description: [
    ...taskAssignTool.description.split('\n'),
    '双参数（S3 T2 · 设计 §2.2 `assign{characterId, driverName}`）：characterId = 派给谁（角色 id；与旧面键 character 同义，给一个即可），'
      + 'driverName = 以哪个 driver 身份派（stratix_driver claim 回执里的那个；与同族键 driver 同义；缺省 = 当前 MCP 端点身份）。'
      + '两个身份各有各的闸：角色不在场 / 在办满 ⇒ 旧面拒收；driver 非活跃 ⇒ driver_not_active。',
    '回执在旧面基础上多两个具名字段：character_id（实际承接的角色）、driver_name（发起方身份）—— '
      + '§2.4「assign 的决策是派给谁、占哪条车道 ⇒ 返回体必含」。',
  ].join('\n'),
  inputSchema: {
    ...LEGACY_ASSIGN_SCHEMA,
    properties: {
      ...LEGACY_ASSIGN_SCHEMA.properties,
      characterId: {
        type: 'string',
        minLength: 1,
        description: '派给谁：角色 id（= 旧面键 character；两键同义，给一个即可，两个都给必须一致）。',
      },
      driverName: {
        type: 'string',
        minLength: 1,
        maxLength: 100,
        description: '以哪个 driver 身份派单（= 同族键 driver；stratix_driver claim 回执里的 driverName）；缺省使用当前 MCP 端点身份。',
      },
      driver: {
        type: 'string',
        minLength: 1,
        maxLength: 100,
        description: '发起方 driver 身份（与 driverName 同义，给一个即可）。',
      },
    },
    // character 改由 handler 裁决「character / characterId 二选一」⇒ 门级必填去掉它，其余必填照旧面。
    required: (LEGACY_ASSIGN_SCHEMA.required ?? []).filter((key) => key !== 'character'),
    additionalProperties: false,
  } as JsonSchemaObject,
  errors: taskAssignTool.errors,
  readOnly: false,
  handler: async (args, host) => {
    const character = resolveIdentity(args, ['character', 'characterId']);
    if (character === undefined) {
      throw new McpToolError('invalid_arguments', '参数 characterId（或旧面键 character）必填：派给哪个角色', {
        hint: 'characterId = 角色 id（stratix_team registry 可列名册）',
      });
    }
    // 幂等重放（@since task_1798470703170_16 · S3 T3 组 10「idempotencyKey 幂等」）：带 idempotencyKey
    //   且宿主挂了跨重启反查口 ⇒ 先查账，同键已有单 ⇒ 直接回原单（**零调用旧面** —— 不二次占执行位）。
    //   账上没有 / 反查口缺席 ⇒ 照旧走派单（幂等键在旧面受理链上照旧生效：撞键由唯一索引兜底）。
    const idempotencyKey = optionalString(args, 'idempotencyKey');
    if (idempotencyKey !== undefined && host.findTaskByIdempotencyKey) {
      const replayed = await host.findTaskByIdempotencyKey(idempotencyKey);
      if (replayed) {
        const replayDriver = resolveIdentity(args, ['driverName', 'driver']);
        return toToolResult({
          ok: true,
          data: {
            task_id: replayed.id,
            idempotent_replay: true,
            status: replayed.status,
            character_id: replayed.characterId,
            driver_name: replayDriver ?? host.defaultDriver ?? DEFAULT_EXTERNAL_TASK_DRIVER,
            created_at: replayed.createdAt,
          },
        });
      }
    }
    const driverName = resolveIdentity(args, ['driverName', 'driver']);
    const rest: Record<string, unknown> = { ...args };
    for (const key of ['characterId', 'character', 'driverName', 'driver']) delete rest[key];
    const result = await taskAssignTool.handler({ ...rest, character }, hostWithDriver(host, driverName));
    const data = (result.structuredContent as { data?: Record<string, unknown> } | undefined)?.data;
    const characterId = (data?.['character'] as { id?: string } | undefined)?.id ?? character;
    return withAddedDataKeys(result, {
      character_id: characterId,
      driver_name: data?.['driver'] ?? driverName ?? host.defaultDriver ?? DEFAULT_EXTERNAL_TASK_DRIVER,
    });
  },
};

/* ────────────────────────── retry：WIP 原子承接 ────────────────────────── */

export const taskRetryTool: ToolSpec = {
  name: 'stratix_task_retry',
  domain: 'task',
  verb: 'retry',
  order: 3.9,
  description: [
    '对一条 failed / cancelled 的任务**原子承接重试**：按旧任务自己的合同（写范围 / 验收命令 / 禁改路径 / 编组 / 超时 / 副本 / 附加可写仓）重建一份派单，'
      + '缺省带上上一轮 WIP（carryWip=true ⇒ 新任务基点 = 旧任务登记处的 WIP 快照提交），一次调用 = 一条新任务承接；旧任务原样留在终态，承接事实进重试台账。',
    '何时用：一条死任务的死因已排除（通道恢复 / 换承接人 / 补一条追加要求），要带着已落的 WIP 续做，又不想手抄合同字段再派一遍。',
    '何时不用：想**原位复活**同一条任务号 —— 用 stratix_task reopen（failed / cancelled → queued）；'
      + '任务还在跑只想追加要求 —— 用 stratix_task steer；上一轮零改动且要从干净基线重来 —— carryWip=false 或直接 stratix_task assign。',
    `边界：只认 failed / cancelled（其余相位回 illegal_transition：completed 唯一不可逆不重试、running 用 steer、queued 等派发）；`
      + `carryWip=true 但登记处没有可续的 WIP（上一轮零改动 / 没落终态）⇒ 旧面续 WIP 预检拒收（零副作用，指路 carryWip=false 或 workspace.baseRef）；`
      + `extraBrief ≤ ${MAX_TASK_RETRY_EXTRA_BRIEF_CODE_POINTS} 码点，拼在原指令之后（新 prompt ≤ ${MAX_TASK_PROMPT_LEN} 码点）；`
      + 'priority 不在派单面上 ⇒ 重试单沿用派单缺省；旧任务没有工作区合同（delivery）⇒ invalid_arguments（无从重建合同，手工 assign 带 continueFromTaskId）；'
      + '承接人 characterId 缺省 = 旧任务的承接人（换人重跑就给新的）；driverName = 发起方身份（非活跃 driver ⇒ driver_not_active）；'
      + '落盘目录是前置条件（没有目录就不重试：不留「建了单、账没记」的半截状态）；编组相位不随重试改动（编组若已被连坐 cancelled，先 stratix_mission reopen / 另建编组）。',
    '留痕：重试台账 <dataDir>/task-retries.jsonl（旧任务号 / 新任务号 / 带没带 WIP / 追加要求 / 发起方 / 时刻；500 行滚动），stratix_task get / log 读回。',
    '错误：task_not_found / illegal_transition / invalid_arguments / driver_not_active / 旧面派单面的全部拒收码（原样透传）/ internal_error（本进程没有落盘目录 —— 未重试；或重试单已建、台账落盘失败 —— 文案会说明）。',
  ].join('\n'),
  inputSchema: {
    type: 'object',
    properties: {
      from_task_id: { type: 'string', minLength: 1, description: '要承接重试的旧任务 id（failed / cancelled）。' },
      character_id: { type: 'string', minLength: 1, description: '承接人（角色 id）；缺省 = 旧任务的承接人。换人重跑时给。' },
      driver_name: {
        type: 'string',
        minLength: 1,
        maxLength: 100,
        description: '发起方 driver 身份（stratix_driver claim 回执里的 driverName）；缺省使用当前 MCP 端点身份。',
      },
      driver: { type: 'string', minLength: 1, maxLength: 100, description: '发起方 driver 身份（与 driver_name 同义，给一个即可）。' },
      carry_wip: {
        type: 'boolean',
        description: '带不带上一轮 WIP（缺省 true = 续旧任务登记处的 WIP 快照提交；false = 从派单缺省基线重来）。',
      },
      extra_brief: {
        type: 'string',
        minLength: 1,
        description: `追加要求（拼在原指令之后；≤ ${MAX_TASK_RETRY_EXTRA_BRIEF_CODE_POINTS} 码点）。`,
      },
      idempotency_key: { type: 'string', minLength: 1, description: '幂等键（透传派单面：同键重试返回同一张单）。' },
    },
    required: ['from_task_id'],
    additionalProperties: false,
  },
  errors: [...taskAssignTool.errors, 'task_not_found'],
  readOnly: false,
  handler: async (args, host) => {
    const fromTaskId = requireString(args, 'from_task_id');
    const carryWip = optionalBoolean(args, 'carry_wip', true);
    const extraBriefRaw = optionalString(args, 'extra_brief');
    const extraBrief = extraBriefRaw?.trim() ?? '';
    if (extraBrief.length > 0 && countCodePoints(extraBrief) > MAX_TASK_RETRY_EXTRA_BRIEF_CODE_POINTS) {
      throw new McpToolError('invalid_arguments', `参数 extra_brief 超长（上限 ${MAX_TASK_RETRY_EXTRA_BRIEF_CODE_POINTS} 码点，实得 ${countCodePoints(extraBrief)}）`);
    }
    const driverName = resolveIdentity(args, ['driver_name', 'driver']);
    const characterId = optionalString(args, 'character_id')?.trim() || undefined;

    const before = readTaskOrThrow(host, fromTaskId, 'retry');
    if (before.status !== 'failed' && before.status !== 'cancelled') {
      throw new McpToolError(
        'illegal_transition',
        `任务「${fromTaskId}」当前是 ${before.status}，retry 只认 failed / cancelled`,
        {
          retryable: false,
          hint: before.status === 'completed'
            ? 'completed 唯一不可逆、不重试；要在它的 WIP 上另起一单用 stratix_task assign 带 continueFromTaskId'
            : before.status === 'running'
              ? '在跑的任务追加要求用 stratix_task steer'
              : before.status === 'queued' || before.status === 'awaiting_approval'
                ? '没死不用重试：queued 等派发，awaiting_approval 用 approve / reject'
                : '先查 stratix_task status 看当前相位',
          details: { status: before.status },
        },
      );
    }
    const delivery = before.workspace?.delivery;
    if (!delivery) {
      throw new McpToolError('invalid_arguments', `任务「${fromTaskId}」没有工作区合同（delivery），无从重建派单参数`, {
        hint: '这类任务不是经派单面建的；要续它的 WIP 请手工 stratix_task assign 带 continueFromTaskId',
      });
    }
    if (!host.dataDir) {
      throw new McpToolError('internal_error', '本进程没有落盘目录，承接记录无法留痕（设计 §9.1：无内存-only 状态），未重试', {
        hint: '重试台账随 service 进程的 dataDir 落盘；stdio 等宿主没有这个目录',
      });
    }
    const dataDir = host.dataDir;

    // 原指令 + 追加要求（新 prompt 受派单面上限约束）。
    const prompt = extraBrief.length > 0 ? `${before.prompt}\n\n【重试追加要求】\n${extraBrief}` : before.prompt;
    if (countCodePoints(prompt) > MAX_TASK_PROMPT_LEN) {
      throw new McpToolError('invalid_arguments', `拼接后的指令超过上限 ${MAX_TASK_PROMPT_LEN} 码点（原指令 ${countCodePoints(before.prompt)} + 追加 ${countCodePoints(extraBrief)}）`, {
        hint: '把 extra_brief 写短一点',
      });
    }
    const workspace = before.workspace ?? {};
    const assignArgs: Record<string, unknown> = {
      character: characterId ?? before.characterId,
      prompt,
      ...(before.missionId !== undefined && before.missionId !== null ? { mission_id: before.missionId } : {}),
      ...(before.timeoutMs !== undefined ? { timeout_ms: before.timeoutMs } : {}),
      ...(before.idleTimeoutMs !== undefined ? { idle_timeout_ms: before.idleTimeoutMs } : {}),
      ...(before.maxOutputEvents !== undefined ? { max_output_events: before.maxOutputEvents } : {}),
      ...('referenceFiles' in before && before.referenceFiles !== undefined && before.referenceFiles.length > 0 ? { referenceFiles: before.referenceFiles } : {}),
      ...(before.instanceId !== undefined && before.instanceId !== null ? { instance: before.instanceId } : {}),
      ...(delivery.allowEmptyDelivery !== undefined ? { allowEmptyDelivery: delivery.allowEmptyDelivery } : {}),
      ...(delivery.nodeModulesDependency !== undefined ? { nodeModulesDependency: delivery.nodeModulesDependency } : {}),
      allowedPaths: delivery.allowedPaths,
      forbiddenPaths: delivery.forbiddenPaths,
      verificationCommands: delivery.verificationCommands,
      workspace: {
        ...(workspace.extraRwPaths !== undefined && workspace.extraRwPaths.length > 0 ? { extraRwPaths: workspace.extraRwPaths } : {}),
        ...(workspace.retain !== undefined ? { retain: workspace.retain } : {}),
      },
      // carryWip：基点 = 旧任务登记处的 WIP 快照提交（与 workspace.baseRef 互斥，所以这里绝不带 baseRef）。
      ...(carryWip ? { continueFromTaskId: fromTaskId } : {}),
      ...(optionalString(args, 'idempotency_key') !== undefined ? { idempotencyKey: optionalString(args, 'idempotency_key') } : {}),
    };

    // 原子性来自旧面派单的零副作用拒收：预检不过 ⇒ 不建单、不占角色、不起 CLI（异常原样抛出）。
    const result = await taskAssignTool.handler(assignArgs, hostWithDriver(host, driverName));
    const data = (result.structuredContent as { ok?: unknown; data?: Record<string, unknown> } | undefined);
    const newData = data?.data;
    if (data?.ok !== true || !newData || typeof newData['task_id'] !== 'string') {
      throw new McpToolError('internal_error', '派单面回执形状漂移：没有拿到新任务号（未记台账）', {
        hint: '用 stratix_task list 核对是否已建单；若已建请手工补记检查点',
      });
    }
    const newTaskId = newData['task_id'];
    const driver = driverName !== undefined ? normalizeTaskDriver(driverName) : (host.defaultDriver ?? DEFAULT_EXTERNAL_TASK_DRIVER);
    const at = Date.now();
    try {
      await appendTaskRetry(dataDir, {
        kind: 'task_retry',
        from_task_id: fromTaskId,
        task_id: newTaskId,
        from_status: before.status,
        carry_wip: carryWip,
        extra_brief: extraBrief,
        by: driver ?? DEFAULT_EXTERNAL_TASK_DRIVER,
        at,
      });
    } catch (error) {
      throw new McpToolError(
        'internal_error',
        `重试单「${newTaskId}」已建（承接自 ${fromTaskId}），但承接记录落盘失败：${error instanceof Error ? error.message : String(error)}`,
        { hint: '查 dataDir 的磁盘与权限；新任务本身照常可派发，可用 stratix_task checkpoint 把这次承接补记成检查点', details: { task_id: newTaskId } },
      );
    }
    return withAddedDataKeys(result, {
      from_task_id: fromTaskId,
      from_status: before.status,
      carry_wip: carryWip,
      extra_brief: extraBrief,
      retried_by: driver ?? DEFAULT_EXTERNAL_TASK_DRIVER,
      retried_at: at,
      character_id: characterId ?? before.characterId,
      driver_name: driver ?? DEFAULT_EXTERNAL_TASK_DRIVER,
      ...(before.missionId !== undefined && before.missionId !== null ? { mission_id: before.missionId } : {}),
    });
  },
};

/* ────────────────────────── log：进度读面 ────────────────────────── */

/** log 的一条读回项（四个来源归并成同一形状）。 */
interface TaskLogEntry {
  readonly at: number;
  readonly kind: 'progress' | 'checkpoint' | 'retry' | string;
  readonly seq?: number;
  readonly text: string;
  readonly [key: string]: unknown;
}

/** 会话事件载荷 → 一行文本（认 tail / text / content 三个常见键；其余 JSON 截断投影，不编造）。 */
function textOfSessionEvent(type: string, payload: unknown): string {
  if (payload !== null && typeof payload === 'object' && !Array.isArray(payload)) {
    const record = payload as Readonly<Record<string, unknown>>;
    for (const key of ['tail', 'text', 'content', 'message']) {
      const value = record[key];
      if (typeof value === 'string' && value.trim().length > 0) return value;
    }
  }
  const raw = payload === undefined ? '' : JSON.stringify(payload);
  return raw.length > LOG_ENTRY_TEXT_MAX_CODE_POINTS ? `${Array.from(raw).slice(0, LOG_ENTRY_TEXT_MAX_CODE_POINTS).join('')}…` : raw;
}

export const taskLogTool: ToolSpec = {
  name: 'stratix_task_log',
  domain: 'task',
  verb: 'log',
  order: 3.95,
  description: [
    '读一条任务的**进度日志**：把四个来源按时刻归并成一份时间线 —— worker 进度行（CLI `stratix progress` 经 /api/work/progress 写入的进度台账）、'
      + '编排面检查点（stratix_task checkpoint）、重试承接记录（stratix_task retry）、执行会话事件尾部（session_tail / output_tail 等，经会话读口）。',
    '何时用：任务在跑但迟迟没产出，想看 worker 自己报的进度与它会话的尾部；接手一条长任务先过一遍时间线；retry / checkpoint 之后核对留痕落了没有。',
    '何时不用：只要当前相位与结果摘要 —— 用 stratix_task status；要读任务全文与契约 —— 用 stratix_task get；'
      + '要主动问 worker 一句 —— 用 stratix_task ask_progress；要看整条会话事件流 —— 用 stratix_session get。',
    `边界：纯只读；tail（1..${TASK_LOG_MAX_TAIL}，缺省 ${TASK_LOG_DEFAULT_TAIL}）= 取归并时间线的最后几条；since = 游标（上次回执的 next_since，epoch ms），只回时刻严格大于它的条目（同毫秒多条可能跨页，精确续读用会话面的 seq）；`
      + '会话定位 = task_run 会话的 refId 直查（没有会话 ⇒ 该段计数 0，不编）；宿主没有落盘目录 ⇒ 三个台账段计数 0；文本按码点截断到 500。',
    '错误：task_not_found / invalid_arguments。',
  ].join('\n'),
  inputSchema: {
    type: 'object',
    properties: {
      task_id: { type: 'string', description: '任务 id（派单回执里给的那个）。' },
      tail: {
        type: 'integer',
        minimum: 1,
        maximum: TASK_LOG_MAX_TAIL,
        description: `取时间线最后几条（1..${TASK_LOG_MAX_TAIL}，缺省 ${TASK_LOG_DEFAULT_TAIL}）。`,
      },
      since: {
        type: 'integer',
        minimum: 0,
        description: '游标：只回时刻（epoch ms）严格大于它的条目；首次不传。续读时带上上次回执的 next_since。',
      },
    },
    required: ['task_id'],
    additionalProperties: false,
  },
  errors: ['task_not_found', 'invalid_arguments'],
  readOnly: true,
  handler: async (args, host) => {
    const taskId = requireString(args, 'task_id');
    const tail = optionalInteger(args, 'tail', { min: 1, max: TASK_LOG_MAX_TAIL }) ?? TASK_LOG_DEFAULT_TAIL;
    const since = optionalInteger(args, 'since', { min: 0 });
    const task = readTaskOrThrow(host, taskId, 'log');

    const entries: TaskLogEntry[] = [];
    const progress = host.dataDir ? await readTaskProgress(host.dataDir, taskId) : [];
    for (const record of progress) {
      entries.push({
        at: record.at, kind: 'progress', text: record.text, progress_id: record.progress_id,
        ...(record.wip_commit !== undefined ? { wip_commit: record.wip_commit } : {}),
        ...(record.percent !== undefined ? { percent: record.percent } : {}),
        ...(record.blocked !== undefined ? { blocked: record.blocked } : {}),
      });
    }
    const checkpoints = host.dataDir ? await readTaskCheckpoints(host.dataDir, taskId) : [];
    for (const record of checkpoints) {
      entries.push({ at: record.at, kind: 'checkpoint', text: record.note, checkpoint_id: record.checkpoint_id, by: record.by, task_status: record.task_status });
    }
    const retries = host.dataDir ? await readTaskRetriesTo(host.dataDir, taskId) : [];
    for (const record of retries) {
      entries.push({ at: record.at, kind: 'retry', text: `承接自 ${record.from_task_id}（${record.from_status}，${record.carry_wip ? '带 WIP' : '不带 WIP'}）${record.extra_brief.length > 0 ? `：${record.extra_brief}` : ''}`, from_task_id: record.from_task_id, carry_wip: record.carry_wip, by: record.by });
    }
    const reader = host.readSessions;
    const sessionId = reader ? findTaskSessionId(reader, taskId) : null;
    let sessionEvents = 0;
    if (reader && sessionId) {
      let events: readonly { seq: number; type: string; payload: unknown; createdAt: number }[] = [];
      try {
        events = reader.readSessionEvents(sessionId, { limit: LOG_SESSION_SCAN_LIMIT });
      } catch {
        events = []; // 读口抛错 = 本进程读不到会话（如库未初始化）—— 如实当「没有会话段」。
      }
      for (const event of events) {
        entries.push({ at: event.createdAt, kind: `session:${event.type}`, seq: event.seq, text: textOfSessionEvent(event.type, event.payload) });
        sessionEvents += 1;
      }
    }

    // 归并：时刻升序（同刻保持来源序：进度 → 检查点 → 重试 → 会话），再过游标，再取尾部。
    const ordered = entries
      .map((entry, index) => ({ entry, index }))
      .sort((left, right) => (left.entry.at - right.entry.at) || (left.index - right.index))
      .map((item) => item.entry);
    const afterCursor = since === undefined ? ordered : ordered.filter((entry) => entry.at > since);
    const page = afterCursor.slice(-tail);
    const nextSince = page.length > 0 ? page[page.length - 1]!.at : since ?? null;
    return toToolResult({
      ok: true,
      data: {
        task_id: task.id,
        status: task.status,
        session_id: sessionId,
        entries: page,
        counts: {
          progress: progress.length,
          checkpoints: checkpoints.length,
          retries: retries.length,
          session: sessionEvents,
        },
        matched: afterCursor.length,
        returned: page.length,
        truncated: afterCursor.length > page.length,
        next_since: nextSince,
        poll: { tool: 'stratix_task', args: { action: 'log', task_id: task.id, ...(nextSince !== null ? { since: nextSince } : {}) } },
      },
    });
  },
};

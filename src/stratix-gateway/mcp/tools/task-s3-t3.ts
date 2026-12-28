/**
 * 文件职责：S3 T3（task_1798470703170_16 · docs/design/mcp-surface-final-spec.md §6 必含清单组 9/10）——
 *   `stratix_task_verify` / `stratix_task_dispatch` 两件新增件的实现件（路由目标自成的 domain/verb，
 *   只进 tools/domain.ts 的 TASK_ROUTES，不进 DEFAULT_MCP_TOOLS —— tools/list 工具数照 S3 T1/T2 口径不变）。
 *
 *   ① verify（§2.2 `verify{taskId, acceptance[]}` → `{verdict, results[]}`）：**证据裁决读面** ——
 *      只读任务结果信封里的现成门禁证据（g2 / postMortem 的 verification 记录，与
 *      stratix_delivery_merge 的门禁证据同一源），逐条验收命令匹配（子串含于证据记录的 command；
 *      没点验收清单 ⇒ 用信封里的全部 verification 记录）⇒ {verdict, results[]}。
 *      verdict 三档：passed（有证据且每条匹配的 exitCode=0 且无超时）/ failed（有证据但有红的）/
 *      no_evidence（信封没有门禁段 —— 如实，绝不重跑命令：重跑就把工具变成门禁的平行宇宙，
 *      orchestration.ts 文件头纪律）。MCP 工具层零子进程是文件级纪律（types.ts 头），本件零执行。
 *   ② dispatch（§2.2 `dispatch{missionId, taskIds[], characterId, driverName}`）：**批量承接派发** ——
 *      core 没有「改派承接人」的写面（换人 = 撤单重派，见 task-s3.ts 注）⇒ 本件按共识口径做成
 *      批量承接：对 taskIds 逐条按**旧任务自己的合同**重建派单参数（复用 retry 的重建字段集），
 *      委托旧面派单 handler（全套门禁原样生效：容量 / 鉴权 / 扇出 / 形状）。两段式：先全量预检
 *      （逐条在册 + 相位合格：queued / failed / cancelled —— running 用 steer、completed 不可逆、
 *      awaiting_approval 走 approve / reject），预检有枪毙项 ⇒ 一条都不派（零副作用）；
 *      再逐条派，单项失败不中断整批，逐项回执 `{task_id, ok:true, new_task_id,…}` 或
 *      `{task_id, ok:false, error:{code,message}}`，末尾 counts。
 *
 * 输入：见各件 inputSchema。输出：`{ok:true, data:{verdict|results…}}`（v3 信封 task.* 桥接 taskId）。
 * 禁止事项：
 *   1. 在工具层执行命令 —— verify 只读证据；dispatch 只重建参数委托旧面，两者零子进程；
 *   2. 冒充 core 没有的写面 —— dispatch 不改旧任务（旧单原样留在原相位），新单语义全由旧面派单面裁决；
 *   3. 预检过了、单项派发又被拒 ⇒ 只把这一项记失败（「预检与落地之间状态有变」是批量面的常态），
 *      其余项照常派 —— 不回滚已派成功的项（各自都是一次完整的旧面派单）。
 *
 * @since task_1798470703170_16（S3 T3）。
 */

import type { CharacterTask } from '@stratix-rts/task-engine';
import { MAX_TASK_PROMPT_LEN, MAX_TASK_SUMMARY_LEN } from '@stratix-rts/task-engine';

import { countCodePoints, optionalBoolean, optionalString, optionalStringArray, requireString } from '../args';
import { McpToolError, toToolResult } from '../envelope';
import type { McpHost, ToolSpec } from '../types';
import { resolveIdentity, hostWithDriver } from './s3-shared';
import { taskAssignTool } from './task';
import { findTaskForRead } from './task';

/** dispatch 可承接的相位（重试承接同一组：failed / cancelled 之外放开 queued —— 排队中的可改派承接人）。 */
const DISPATCH_ELIGIBLE_STATUSES = new Set(['queued', 'failed', 'cancelled']);

/** 信封里的门禁证据记录（投影自 g2 / postMortem 的 verification 数组；只读用得到的几个键）。 */
interface EvidenceRecord {
  readonly command: string | null;
  readonly exitCode: number | null;
  readonly timedOut?: boolean;
}

/** 信封里取门禁证据段（g2 优先、postMortem 兜底 —— 验尸不许冒充 G2，但裁决读面两段都认）。 */
function gateEvidenceOf(envelope: unknown): { readonly status: string | null; readonly verification: readonly EvidenceRecord[] } | null {
  if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope)) return null;
  const record = envelope as Readonly<Record<string, unknown>>;
  for (const key of ['g2', 'postMortem']) {
    const section = record[key];
    if (section && typeof section === 'object' && !Array.isArray(section)) {
      const gate = section as Readonly<Record<string, unknown>>;
      const verification = Array.isArray(gate['verification']) ? (gate['verification'] as unknown[]) : [];
      const records = verification
        .filter((item): item is EvidenceRecord => !!item && typeof item === 'object' && !Array.isArray(item))
        .map((item) => ({
          command: typeof item['command'] === 'string' ? (item['command'] as string) : null,
          exitCode: typeof item['exitCode'] === 'number' ? (item['exitCode'] as number) : null,
          ...(item['timedOut'] === true ? { timedOut: true } : {}),
        }));
      return {
        status: typeof gate['status'] === 'string' ? (gate['status'] as string) : null,
        verification: records,
      };
    }
  }
  return null;
}

export const taskVerifyTool: ToolSpec = {
  name: 'stratix_task_verify',
  domain: 'task',
  verb: 'verify',
  order: 3.91,
  readOnly: true,
  description: [
    '对一条任务跑**证据裁决**（只读，零子进程）：verify{taskId, acceptance[]} → {verdict, results[]}。',
    '证据源 = 任务结果信封里的门禁证据段（g2 / postMortem 的 verification 记录 —— 与 stratix_delivery_merge 并回前核对的同一份）：逐条验收命令在证据记录的 command 里匹配（acceptance 缺省 = 信封里的全部证据记录），verdict 判 exitCode=0 且没超时。',
    'verdict 三档：passed（有证据且逐条绿）/ failed（有证据但有红的）/ no_evidence（信封没有门禁段 —— 如实说没有，**绝不重跑命令**：执行环跑验收是 G2 门禁的事，工具层再跑一份就是平行宇宙）。',
    '何时用：并回（stratix_delivery_merge）之前核对「验收命令的机器证据在不在、绿不绿」；任务 completed 但要二次确认证据链。',
    '何时不用：想**现在跑一遍**验收 —— 用任务合同自己的门禁（G2），本工具不执行任何命令。',
    '错误：task_not_found（任务不存在且无结果信封）/ invalid_arguments（acceptance 超 50 条或单条超长）/ internal_error。',
  ].join('\n'),
  inputSchema: {
    type: 'object',
    properties: {
      task_id: { type: 'string', minLength: 1, description: '要裁决的任务 id。' },
      acceptance: {
        type: 'array',
        items: { type: 'string', minLength: 1, maxLength: MAX_TASK_SUMMARY_LEN },
        maxItems: 50,
        description: `验收命令清单（≤50 条，单条 ≤${MAX_TASK_SUMMARY_LEN} 字）；缺省 = 用信封里的全部证据记录逐条裁。`,
      },
    },
    required: ['task_id'],
    additionalProperties: false,
  },
  errors: ['task_not_found', 'invalid_arguments', 'internal_error'],
  async handler(args, host) {
    const taskId = requireString(args, 'task_id');
    const acceptance = optionalStringArray(args, 'acceptance');
    if (acceptance !== undefined && acceptance.length > 50) {
      throw new McpToolError('invalid_arguments', `acceptance 超过 50 条上限（实得 ${acceptance.length}）`);
    }
    const task = findTaskForRead(host, taskId);
    if (task === undefined && !host.taskResults) {
      throw new McpToolError('task_not_found', `任务「${taskId}」不存在`, {
        hint: '用 stratix_task status 确认 id；终态任务的结果要走有任务库读口的端点',
      });
    }
    const envelope = host.taskResults ? await host.taskResults.get(taskId) : null;
    if (!envelope) {
      throw new McpToolError('task_not_found', `任务「${taskId}」不存在（或没有结果信封）`, {
        hint: '用 stratix_task status 确认 id；没跑完的任务还没有结果信封',
      });
    }
    const gate = gateEvidenceOf(envelope);
    const wanted = acceptance ?? [];
    if (!gate) {
      return toToolResult({
        ok: true,
        data: {
          task_id: taskId,
          verdict: 'no_evidence',
          results: [],
          note: '信封里没有门禁证据段（g2 / postMortem 都没有）—— 没有可裁决的机器证据；不是「没过」，是「没证据」',
          poll: { tool: 'stratix_task', args: { action: 'verify', task_id: taskId } },
        },
      });
    }
    // 逐条裁决：acceptance 点名的命令在证据记录的 command 里找子串；没点名 ⇒ 证据记录就是裁决清单。
    const matched = wanted.length > 0
      ? gate.verification.filter((record) => record.command !== null && wanted.some((item) => record.command!.includes(item)))
      : [...gate.verification];
    const results = (wanted.length > 0
      ? wanted.map((item) => {
          const record = matched.find((entry) => entry.command?.includes(item)) ?? null;
          return {
            command: item,
            matched: record !== null,
            exit_code: record?.exitCode ?? null,
            timed_out: record?.timedOut === true,
            passed: record !== null && record.exitCode === 0 && record.timedOut !== true,
          };
        })
      : matched.map((record) => ({
          command: record.command ?? '(unknown command)',
          matched: true,
          exit_code: record.exitCode,
          timed_out: record.timedOut === true,
          passed: record.exitCode === 0 && record.timedOut !== true,
        })));
    const verdict = matched.length > 0 && results.every((item) => item.passed)
      ? 'passed'
      : matched.length > 0 ? 'failed' : 'no_evidence';
    return toToolResult({
      ok: true,
      data: {
        task_id: taskId,
        verdict,
        results,
        gate_status: gate.status,
        evidence_count: gate.verification.length,
        ...(results.length === 0
          ? { note: '门禁段在，但里面没有任何 verification 记录可对 —— 按无证据落（不猜）' }
          : {}),
        poll: { tool: 'stratix_task', args: { action: 'verify', task_id: taskId } },
      },
    });
  },
};

/** dispatch 逐项回执的一项（成功 / 失败两态）。 */
type DispatchItemReceipt =
  | { readonly task_id: string; readonly ok: true; readonly new_task_id: string; readonly character_id: string }
  | { readonly task_id: string; readonly ok: false; readonly error: { readonly code: string; readonly message: string } };

export const taskDispatchTool: ToolSpec = {
  name: 'stratix_task_dispatch',
  domain: 'task',
  verb: 'dispatch',
  order: 3.92,
  readOnly: false,
  description: [
    '批量承接派发：dispatch{missionId, taskIds[], characterId?, driverName?} —— 对一批任务逐条**按旧任务自己的合同重建派单**（复用 retry 的重建字段集：写范围 / 验收命令 / 编组 / 超时 / 副本 / 附加可写仓），委托旧面派单 handler（全套门禁原样生效）。',
    '两段式（批量面的原子性）：先全量预检 —— 逐条在册 + 相位合格（queued / failed / cancelled：排队中的可改派、死单可承接）；有不合格项 ⇒ **一条都不派**（零副作用，逐项给 reason）；预检过了再逐条派，单项失败不中断整批，逐项回执 {task_id, ok:true, new_task_id} 或 {task_id, ok:false, error:{code,message}}，末尾 counts。',
    'characterId 缺省 = 各任务自己的承接人（点名 = 整批换承接人 —— core 没有「改派」写面，换人本来就是撤单重派，本工具把它批量化）；driverName = 发起方身份（非活跃 ⇒ driver_not_active）。新任务带 idempotencyKey = `dispatch:<旧任务号>`（同批重发不重复建单）。',
    '旧任务原样留在原相位（不撤单、不改写）—— 承接事实看新单的 mission_id / 合同字段；要显式清旧单用 cancel / discard_delivery。',
    `边界：taskIds 1..20 条且逐条不重复；整批同编组（missionId 只做存在性与逐条归属核对，预检不过整批枪毙）；旧任务没有工作区合同（delivery）⇒ 预检就毙（无从重建）。`,
    '错误：task_not_found（预检有不在册的 id，details.issues 逐条）/ illegal_transition（预检有相位不合格的，details.issues 逐条 —— 任务域没有独立的 invalid_transition 码，状态机拒绝统一落这一码）/ invalid_arguments / driver_not_active / 旧面派单面的逐项拒收码（在逐项回执里，不抛）/ internal_error。',
  ].join('\n'),
  inputSchema: {
    type: 'object',
    properties: {
      mission_id: { type: 'string', minLength: 1, description: '目标编组任务 id（整批同编组；批量口径必填 —— 没有编组的批量直接逐条 assign 即可）。' },
      task_ids: {
        type: 'array',
        items: { type: 'string', minLength: 1 },
        minItems: 1,
        maxItems: 20,
        description: '要承接的任务 id 清单（1..20 条，不重复；逐条须在册且 queued / failed / cancelled）。',
      },
      character_id: { type: 'string', minLength: 1, description: '承接人（角色 id）；缺省 = 各任务自己的承接人。点名 = 整批换承接人。' },
      driver_name: { type: 'string', minLength: 1, maxLength: 100, description: '发起方 driver 身份（stratix_driver claim 回执里的 driverName）；缺省使用当前 MCP 端点身份。' },
      driver: { type: 'string', minLength: 1, maxLength: 100, description: '发起方 driver 身份（与 driver_name 同义，给一个即可）。' },
      carry_wip: { type: 'boolean', description: '带不带旧任务的 WIP（缺省 true = 续登记处的 WIP 快照提交；与 retry 同一口径）。' },
      dry_run: {
        type: 'boolean',
        description: '可选：true = 只跑全量预检不派单（逐项给 would_dispatch / reason；零副作用）。缺省 false。',
      },
    },
    required: ['mission_id', 'task_ids'],
    additionalProperties: false,
  },
  errors: ['task_not_found', 'illegal_transition', 'invalid_arguments', 'driver_not_active', 'internal_error'],
  async handler(args, host) {
    const missionId = requireString(args, 'mission_id');
    const taskIds = optionalStringArray(args, 'task_ids');
    if (!taskIds || taskIds.length === 0) {
      throw new McpToolError('invalid_arguments', 'task_ids 必填且至少一条（1..20 条）');
    }
    const unique = [...new Set(taskIds)];
    if (unique.length !== taskIds.length) {
      throw new McpToolError('invalid_arguments', 'task_ids 里有重复 id —— 批量承接逐条对应一张新单，重复 id 无法对应', {
        hint: '去重后重发；同一任务承接两次请分两批（各带不同意图）',
      });
    }
    const characterId = optionalString(args, 'character_id')?.trim() || undefined;
    const driverName = resolveIdentity(args, ['driver_name', 'driver']);
    const carryWip = optionalBoolean(args, 'carry_wip', true);
    const dryRun = optionalBoolean(args, 'dry_run', false);

    // 预检一：编组存在性（零副作用）。
    const state = host.getWorldState();
    if (!(state.missions ?? []).some((mission) => mission.id === missionId)) {
      throw new McpToolError('mission_not_found', `编组任务「${missionId}」不存在`, {
        hint: '用 stratix_mission_status 确认 id；批量承接只挂已在册的编组',
      });
    }

    // 预检二：逐条在册 + 相位合格 + 有合同可重建。任何一项不合格 ⇒ 整批枪毙（零副作用）。
    const issues: Array<{ task_id: string; reason: string }> = [];
    const tasks = new Map<string, CharacterTask>();
    for (const id of unique) {
      const task = findTaskForRead(host, id);
      if (task === undefined) {
        issues.push({ task_id: id, reason: 'not_found' });
        continue;
      }
      tasks.set(id, task);
      if (!DISPATCH_ELIGIBLE_STATUSES.has(task.status)) {
        issues.push({ task_id: id, reason: `status_${task.status}` });
        continue;
      }
      if (!task.workspace?.delivery) {
        issues.push({ task_id: id, reason: 'no_delivery_contract' });
      }
    }
    if (issues.length > 0) {
      const notFound = issues.filter((item) => item.reason === 'not_found');
      if (notFound.length > 0) {
        throw new McpToolError('task_not_found', `预检不过：${notFound.length} 条不在册（${notFound.map((item) => item.task_id).join('、')}）—— 整批未派（零副作用）`, {
          details: { issues },
        });
      }
      const badStatus = issues.filter((item) => item.reason.startsWith('status_'));
      // 附录 A 词表是关死的（任务域没有独立的 invalid_transition 码）—— 状态机拒绝统一落 illegal_transition。
      const code = badStatus.length > 0 ? 'illegal_transition' : 'invalid_arguments';
      throw new McpToolError(code, `预检不过：${issues.length} 条不合格（${issues.map((item) => `${item.task_id}:${item.reason}`).join('、')}）—— 整批未派（零副作用）`, {
        hint: 'queued / failed / cancelled 才可承接：running 用 steer 追加要求，awaiting_approval 走 approve / reject，completed 不可逆',
        details: { issues },
      });
    }

    if (dryRun) {
      return toToolResult({
        ok: true,
        data: {
          mission_id: missionId,
          dry_run: true,
          would_dispatch: unique.length,
          results: unique.map((id) => ({
            task_id: id,
            ok: true,
            new_task_id: null,
            character_id: characterId ?? tasks.get(id)?.characterId ?? null,
          })),
          counts: { total: unique.length, dispatched: 0, failed: 0 },
        },
      });
    }

    // 逐条派（单项失败不中断；各自都是一次完整的旧面派单 —— 成功的不回滚）。
    const results: DispatchItemReceipt[] = [];
    for (const id of unique) {
      const before = tasks.get(id)!;
      const delivery = before.workspace!.delivery!;
      const workspace = before.workspace!;
      const assignArgs: Record<string, unknown> = {
        character: characterId ?? before.characterId,
        prompt: before.prompt,
        mission_id: missionId,
        ...(before.timeoutMs !== undefined ? { timeout_ms: before.timeoutMs } : {}),
        ...(before.idleTimeoutMs !== undefined ? { idle_timeout_ms: before.idleTimeoutMs } : {}),
        ...(before.maxOutputEvents !== undefined ? { max_output_events: before.maxOutputEvents } : {}),
        ...('referenceFiles' in before && before.referenceFiles !== undefined && before.referenceFiles.length > 0
          ? { referenceFiles: before.referenceFiles }
          : {}),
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
        // 承接带 WIP 与 retry 同一口径（基点 = 旧任务登记处的 WIP 快照提交）。
        ...(carryWip ? { continueFromTaskId: id } : {}),
        // 批量幂等键：同批重发不重复建单（键带旧任务号，跨重启由库的幂等索引兜）。
        idempotencyKey: `dispatch:${id}`,
      };
      if (countCodePoints(before.prompt) > MAX_TASK_PROMPT_LEN) {
        results.push({ task_id: id, ok: false, error: { code: 'invalid_arguments', message: `旧指令超派单面上限（${countCodePoints(before.prompt)} 码点）—— 这一项无法原样重建` } });
        continue;
      }
      try {
        const result = await taskAssignTool.handler(assignArgs, hostWithDriver(host, driverName));
        const data = (result.structuredContent as { ok?: unknown; data?: Record<string, unknown> } | undefined)?.data;
        const newTaskId = typeof data?.['task_id'] === 'string' ? (data['task_id'] as string) : null;
        if (!newTaskId) {
          results.push({ task_id: id, ok: false, error: { code: 'internal_error', message: '派单回执形状漂移：没有拿到新任务号' } });
          continue;
        }
        results.push({
          task_id: id,
          ok: true,
          new_task_id: newTaskId,
          character_id: ((data?.['character'] as { id?: string } | undefined)?.id) ?? characterId ?? before.characterId,
        });
      } catch (error) {
        const code = error instanceof McpToolError ? error.code : 'internal_error';
        const message = error instanceof McpToolError ? error.message : (error instanceof Error ? error.message : String(error));
        results.push({ task_id: id, ok: false, error: { code, message } });
      }
    }
    const dispatched = results.filter((item) => item.ok).length;
    return toToolResult({
      ok: true,
      data: {
        mission_id: missionId,
        task_ids: [...unique],
        results,
        counts: { total: unique.length, dispatched, failed: unique.length - dispatched },
        poll: { tool: 'stratix_task', args: { action: 'status', task_id: results.find((item) => item.ok)?.new_task_id ?? '' } },
      },
    });
  },
};

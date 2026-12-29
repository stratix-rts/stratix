/**
 * 文件职责：S3 T3（task_1798470703170_16 · docs/design/mcp-surface-final-spec.md §6 必含清单组 8/9/10 的
 *   escalate / verify / dispatch 面）—— `stratix_escalate_get` / `stratix_escalate_wait` 两件新工具 +
 *   `stratix_task_verify`（证据裁决读面，零子进程）+ `stratix_task_dispatch`（批量承接派发，逐项回执）。
 *
 *   ① escalate_get / escalate_wait（§2.2 governance 行）：升级上报的**读回与等待** ——
 *      `escalate_get{escalateId}` → `{state: open|answered, …}`；`escalate_wait{escalateId, timeoutSec}`
 *      → answered（或 timeout=true 带当时实况）。台账只写不改（append-only）⇒ **不存在 acknowledged
 *      这个可写的态**：state 只有两档（open / answered），裁决事实从「关联任务的实况」反推 ——
 *      关联任务已终态，或不再挂着阻塞提问（needs_copilot 状态位清了）⇒ answered；否则 open。
 *      回答面（裁决正文）不存在 ⇒ 回执**不造 answer 文本**，给的是裁决的机器事实（task 状态 / 阶段 /
 *      提问是否仍挂）—— 不立假契约。
 *   ② task.verify（§2.2 task 行）：对一条任务跑**证据裁决** —— 只读信封里的现成门禁证据
 *      （g2 / postMortem 的 verification 记录，与 stratix_delivery_merge 的门禁证据同一源），逐条验收命令
 *      匹配 ⇒ {verdict, results[]}；信封没有门禁段 ⇒ verdict=no_evidence（如实，绝不重跑命令 ——
 *      重跑就把工具变成门禁的平行宇宙，orchestration.ts 文件头纪律）。worker 实跑验收命令是执行环的事，
 *      编排面这里只裁证据。
 *   ③ task.dispatch（§2.2 task 行）：`dispatch{missionId, taskIds[], characterId, driverName}` 批量承接派发 ——
 *      先全量预检（逐条在册 + 相位合格：queued / failed / cancelled），再逐条按旧任务合同重建派单参数
 *      （复用 retry 的重建字段集）委托旧面派单 handler；单项失败**不中断**整批，逐项回执
 *      `{task_id, ok:true|error:{code,message}}`，末尾给 counts。
 *
 * 输入：见各件 inputSchema。输出：旧面同形回执 `{ok:true, data:{…}}`（v3 信封按域桥接具名主键）。
 * 禁止事项：
 *   1. 写升级台账 —— get / wait 是纯读面（读 + 轮询），裁决事实只从任务实况反推，不另写裁决行；
 *   2. 在工具层重跑验收命令 —— verify 只读信封证据；没有证据就如实说没有；
 *   3. 批量派发绕过旧面闸 —— 每一条都经旧面派单 handler 的全套门禁（容量 / 鉴权 / 扇出 / 形状），
 *      单项被拒只是这一项失败，整批的其余项照常；
 *   4. 把等待写成忙轮询 —— escalate_wait 的 sleep 放 await 链上（事件循环让得出去），上限 60 秒。
 *
 * @since task_1798470703170_16（S3 T3 · §6 必含清单组 8–11）。
 */

import { isTerminalTaskStatus, pendingBlockingQuestionOfTask } from '@stratix-rts/task-engine';

import { optionalInteger, requireString } from '../args';
import { McpToolError, toToolResult } from '../envelope';
import type { McpHost, ToolSpec } from '../types';
import { readLedgerRecords } from './append-only-ledger';
import { ESCALATE_QUESTION_LINKS_LEDGER_FILE_NAME } from './pull';
import { findTaskForRead } from './task';
import { taskVerifyTool, taskDispatchTool } from './task-s3-t3';

/**
 * 台账行形状（orchestration.ts serializedEscalate 的**落盘实况**：snake_case 写键 ——
 * 只读不写，形状对账按台账实况，不按写侧的内存变量名）。
 */
interface EscalationLedgerLine {
  readonly kind: 'escalation';
  readonly at: number;
  readonly level: 'copilot' | 'human';
  readonly event: string;
  readonly task_id: string | null;
  readonly context: string | null;
  readonly by: string;
  readonly escalate_id?: string;
  readonly delivered_to?: string | null;
}

interface EscalateQuestionLinkLedgerLine {
  readonly kind: 'escalate_question_link';
  readonly at: number;
  readonly task_id: string;
  readonly escalate_id: string;
  readonly question?: string;
  readonly blocking: boolean;
  readonly by: string;
}

/** 台账行 → 对外读回（snake_case 数据面，逐键镜像落盘行）。 */
function lineView(line: EscalationLedgerLine): Record<string, unknown> {
  return {
    escalate_id: line.escalate_id ?? null,
    at: line.at,
    level: line.level,
    event: line.event,
    task_id: line.task_id,
    context: line.context,
    by: line.by,
    ...(line.delivered_to !== undefined ? { delivered_to: line.delivered_to } : {}),
  };
}

/** 读整个台账（坏行如实抛 —— 调用方折叠成 internal_error）。 */
async function readEscalations(host: McpHost, fileName: string): Promise<EscalationLedgerLine[]> {
  const dataDir = host.dataDir;
  if (!dataDir) {
    throw new McpToolError('internal_error', '本进程没有落盘目录，升级台账读不了', {
      hint: '升级台账随 service 进程的 dataDir 落盘；stdio 等宿主没有这个目录',
    });
  }
  const { promises: fs } = await import('fs');
  const path = await import('path');
  let existing = '';
  try {
    existing = await fs.readFile(path.join(dataDir, fileName), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return [];
  }
  const lines: EscalationLedgerLine[] = [];
  for (const line of existing.split('\n')) {
    if (line.trim().length === 0) continue;
    const parsed: unknown = JSON.parse(line);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error(`${fileName} 里有一行不是 JSON 对象`);
    }
    lines.push(parsed as EscalationLedgerLine);
  }
  return lines;
}

async function findQuestionLink(
  host: McpHost,
  escalateId: string,
): Promise<EscalateQuestionLinkLedgerLine | undefined> {
  const links = await readLedgerRecords<EscalateQuestionLinkLedgerLine>(
    host.dataDir as string,
    ESCALATE_QUESTION_LINKS_LEDGER_FILE_NAME,
    'escalate_question_link',
    (record) => record.escalate_id === escalateId,
  );
  return links[links.length - 1];
}

/** 裁决事实：关联任务的实况 → open / answered（没有关联任务 / 任务找不到 ⇒ null —— open 恒成立但证据不足，逐键如实 null）。 */
function escalationStateOf(
  host: McpHost,
  line: EscalationLedgerLine,
  questionLink?: EscalateQuestionLinkLedgerLine,
): {
  readonly state: 'open' | 'answered';
  readonly basis: 'task_settled' | 'question_cleared' | null;
  readonly task_status: string | null;
  readonly question_pending: boolean | null;
} | null {
  const taskId = line.task_id ?? questionLink?.task_id ?? null;
  if (taskId === null) return null;
  const task = findTaskForRead(host, taskId);
  if (task === undefined) return null;
  const question = pendingBlockingQuestionOfTask(task);
  if (isTerminalTaskStatus(task.status)) {
    return { state: 'answered', basis: 'task_settled', task_status: task.status, question_pending: question !== null };
  }
  if (question === null) {
    return { state: 'answered', basis: 'question_cleared', task_status: task.status, question_pending: false };
  }
  // 还挂着阻塞提问 = open：没有 basis（answered 才有裁决依据），任务相位如实带出。
  return { state: 'open', basis: null, task_status: task.status, question_pending: true };
}

/** 找一条升级（escalate_id 非法 / 不存在 ⇒ task_not_found，文案点名 escalateId）。 */
async function findEscalationOrThrow(
  host: McpHost,
  fileName: string,
  escalateId: string,
): Promise<EscalationLedgerLine> {
  const lines = await readEscalations(host, fileName);
  const line = lines.find((item) => item.escalate_id === escalateId);
  if (!line) {
    throw new McpToolError('task_not_found', `升级「${escalateId}」不存在（台账里没有这一行）`, {
      hint: 'escalate_id 来自 stratix_escalate_report 的回执；台账 ≤500 行滚动，太老的升级可能已被挤出',
    });
  }
  return line;
}

function questionView(host: McpHost, link: EscalateQuestionLinkLedgerLine): Record<string, unknown> {
  const task = findTaskForRead(host, link.task_id);
  const pending = task ? pendingBlockingQuestionOfTask(task) : null;
  return {
    task_id: link.task_id,
    escalate_id: link.escalate_id,
    question: link.question ?? pending?.text ?? null,
    blocking: link.blocking,
    asked_at: link.at,
    by: link.by,
    pending: task ? pending !== null : null,
  };
}

/** 读回一段（escalate_id + state + 裁决事实 + 台账行本身 + 可选的问题关联）。 */
function readReceipt(
  host: McpHost,
  line: EscalationLedgerLine,
  verdict: ReturnType<typeof escalationStateOf>,
  questionLink?: EscalateQuestionLinkLedgerLine,
): Record<string, unknown> {
  const basis = verdict?.basis ?? null;
  return {
    escalate_id: line.escalate_id ?? null,
    state: verdict?.state ?? 'open',
    // 裁决的机器事实（不造 answer 文本 —— 回答面不存在，不立假契约）：
    basis,
    task_status: verdict?.task_status ?? null,
    question_pending: verdict?.question_pending ?? null,
    escalation: lineView(line),
    ...(questionLink ? { question: questionView(host, questionLink) } : {}),
  };
}

const MAX_WAIT_SECONDS = 60;
const WAIT_STEP_MS = 500;

const SHARED_ESCALATE_SCHEMA = {
  escalate_id: { type: 'string', minLength: 1, maxLength: 120, description: '升级号（stratix_escalate_report 回执里的 escalate_id）。' },
} as const;

export const escalateGetTool: ToolSpec = {
  name: 'stratix_escalate_get',
  domain: 'escalate',
  verb: 'get',
  order: 34.1,
  readOnly: true,
  errors: ['invalid_arguments', 'task_not_found', 'internal_error'],
  description: [
    '读一条升级上报的裁决现状：escalate_get{escalateId} → {state: open|answered, basis, task_status, question_pending, escalation, question?}。',
    'question 是 task.question 经 escalate_id 挂到本升级的最新关联：任务号、问题原文、提问时刻与当前 pending 位同帧读回；没有关联时不出这个键。',
    'state 的判据（裁决事实只从关联任务反推 —— 台账 append-only，不存在可写的 acknowledged 态）：',
    '关联任务已终态 ⇒ answered（basis=task_settled）；任务不终态但不再挂阻塞提问（needs_copilot 清了）⇒ answered（basis=question_cleared）；否则 open。',
    '没有关联任务（上报时没带 task_id）的升级恒 open —— 没有可反推的裁决事实，如实说 open，不猜。',
    'answer 文本不在回执里：裁决正文的回答面（escalate.answer）还不存在，本工具只给机器可读的裁决事实，不虚构回答。',
    '何时用：副驾要核对「这条升级有人接了吗」；escalate_wait 超时后回来逐拍查。',
    '错误：task_not_found（escalate_id 不存在）/ invalid_arguments / internal_error（台账读不了 —— 坏行如实报，不拿空账本冒充「没有升级」）。',
  ].join('\n'),
  inputSchema: {
    type: 'object',
    properties: { ...SHARED_ESCALATE_SCHEMA },
    required: ['escalate_id'],
    additionalProperties: false,
  },
  async handler(args, host) {
    const escalateId = requireString(args, 'escalate_id');
    const { ESCALATIONS_LEDGER_FILE_NAME } = await import('./orchestration');
    const line = await findEscalationOrThrow(host, ESCALATIONS_LEDGER_FILE_NAME, escalateId);
    const questionLink = await findQuestionLink(host, escalateId);
    const verdict = escalationStateOf(host, line, questionLink);
    return toToolResult({ ok: true, data: readReceipt(host, line, verdict, questionLink) });
  },
};

export const escalateWaitTool: ToolSpec = {
  name: 'stratix_escalate_wait',
  domain: 'escalate',
  verb: 'wait',
  order: 34.2,
  readOnly: true,
  errors: ['invalid_arguments', 'task_not_found', 'internal_error'],
  description: [
    '等一条升级到 answered：escalate_wait{escalateId, timeoutSec} → answered 立即返回；到时（timeoutSec，缺省 30，上限 60）仍 open ⇒ 回执 timed_out=true 带当时实况（open 就是 open，不谎报 answered）。',
    '回执与 escalate_get 同形：有 task.question 关联时带 question 块（含 escalate_id、原文与 pending 位），哪条提问挂着哪条升级不必另查台账。',
    '轮询步长 500ms；每拍用 escalate_get 同一条判据重算（任务终态 / 提问位清了 ⇒ answered）。escalate_id 不存在 ⇒ 立即 task_not_found（不空等）。',
    '何时用：编排循环里「升了级就要等裁决」的那一步（设计 §7 盲测 Q5 口径）；只想查一次现状用 escalate_get。',
    '错误：task_not_found（escalate_id 不存在）/ invalid_arguments（timeoutSec 越界）/ internal_error（台账读不了）。',
  ].join('\n'),
  inputSchema: {
    type: 'object',
    properties: {
      ...SHARED_ESCALATE_SCHEMA,
      timeout_sec: {
        type: 'integer',
        minimum: 1,
        maximum: MAX_WAIT_SECONDS,
        default: 30,
        description: `最多等多久（秒；1..${MAX_WAIT_SECONDS}，缺省 30）。`,
      },
    },
    required: ['escalate_id'],
    additionalProperties: false,
  },
  async handler(args, host) {
    const escalateId = requireString(args, 'escalate_id');
    const timeoutSec = optionalInteger(args, 'timeout_sec', { min: 1, max: MAX_WAIT_SECONDS }) ?? 30;
    const { ESCALATIONS_LEDGER_FILE_NAME } = await import('./orchestration');
    const deadline = Date.now() + timeoutSec * 1000;
    for (;;) {
      const line = await findEscalationOrThrow(host, ESCALATIONS_LEDGER_FILE_NAME, escalateId);
      const questionLink = await findQuestionLink(host, escalateId);
      const verdict = escalationStateOf(host, line, questionLink);
      if (verdict?.state === 'answered') {
        return toToolResult({ ok: true, data: { ...readReceipt(host, line, verdict, questionLink), timed_out: false } });
      }
      if (Date.now() >= deadline) {
        return toToolResult({ ok: true, data: { ...readReceipt(host, line, verdict, questionLink), timed_out: true } });
      }
      await new Promise((resolve) => setTimeout(resolve, WAIT_STEP_MS));
    }
  },
};

/** 组9/10 的工具在 task-s3-t3.ts；这里重导出给 domain.ts 的路由表用（一处 import 读全部 S3 T3 新件）。 */
export { taskVerifyTool, taskDispatchTool };

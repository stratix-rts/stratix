"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.isTerminalTaskStatus = isTerminalTaskStatus;
exports.isActiveTaskStatus = isActiveTaskStatus;
exports.createQueuedTask = createQueuedTask;
exports.applyTaskAction = applyTaskAction;
exports.summarizeTaskOutput = summarizeTaskOutput;
exports.capTaskPlan = capTaskPlan;
exports.dropSettledTasks = dropSettledTasks;
const types_1 = require("./types");
const TERMINAL_STATUSES = ['completed', 'failed', 'cancelled'];
function isTerminalTaskStatus(status) {
    return TERMINAL_STATUSES.includes(status);
}
function isActiveTaskStatus(status) {
    return !isTerminalTaskStatus(status);
}
function reject(current) {
    return { next: current, changed: false, error: 'illegal-transition' };
}
function move(current, status, patch = {}) {
    return { next: { ...current, ...patch, status }, changed: true };
}
function createQueuedTask(input) {
    return {
        id: input.id,
        characterId: input.characterId,
        prompt: input.prompt,
        status: 'queued',
        createdAt: input.createdAt,
        startedAt: null,
        endedAt: null,
        output: '',
        ...(input.missionId !== undefined ? { missionId: input.missionId } : {}),
        ...(input.instanceId !== undefined && input.instanceId !== null
            ? { instanceId: input.instanceId }
            : {}),
        ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}),
        ...(input.idleTimeoutMs !== undefined ? { idleTimeoutMs: input.idleTimeoutMs } : {}),
        ...(input.maxOutputEvents !== undefined ? { maxOutputEvents: input.maxOutputEvents } : {}),
        ...(input.idempotencyKey !== undefined ? { idempotencyKey: input.idempotencyKey } : {}),
        ...(input.driver !== undefined ? { driver: input.driver } : {}),
        ...(input.workspace !== undefined ? { workspace: input.workspace } : {}),
        ...(input.referenceFiles !== undefined ? { referenceFiles: input.referenceFiles } : {}),
        ...(input.source !== undefined ? { source: input.source } : {}),
        ...(input.spec !== undefined ? { spec: input.spec } : {}),
        ...(input.labels !== undefined ? { labels: input.labels } : {}),
        ...(input.family !== undefined ? { family: input.family } : {}),
        ...(input.difficulty !== undefined ? { difficulty: input.difficulty } : {}),
        ...(input.needs !== undefined ? { needs: input.needs } : {}),
        ...(input.risk !== undefined ? { risk: input.risk } : {}),
        ...(input.priority !== undefined ? { priority: input.priority } : {}),
        ...(input.poolHint !== undefined ? { poolHint: input.poolHint } : {}),
        ...(input.pipeline !== undefined ? { pipeline: input.pipeline } : {}),
        ...(input.reviewOf !== undefined ? { reviewOf: input.reviewOf } : {}),
        // 任务类型（task-214 契约增补①）：给了才带这个键（缺省 = 无键，与其余可空字段同款）。
        ...(input.kind !== undefined ? { kind: input.kind } : {}),
    };
}
function applyTaskAction(current, action) {
    if (isTerminalTaskStatus(current.status))
        return reject(current);
    switch (action.type) {
        case 'start': {
            if (current.status !== 'queued')
                return reject(current);
            return move(current, 'running', { startedAt: action.at });
        }
        case 'complete': {
            if (current.status !== 'running')
                return reject(current);
            return move(current, 'completed', {
                endedAt: action.at,
                output: summarizeTaskOutput(action.output),
                // 成果物清单（task-214 契约增补⑤）：给了就写进契约字段（正式契约，不再只是 DB 列）。
                ...(action.artifacts !== undefined ? { artifacts: action.artifacts } : {}),
            });
        }
        case 'fail': {
            return move(current, 'failed', {
                endedAt: action.at,
                output: action.reason.length > 0 ? action.reason : '任务失败（未提供原因）',
            });
        }
        case 'requestApproval': {
            if (current.status !== 'running')
                return reject(current);
            return move(current, 'awaiting_approval', { plan: capTaskPlan(action.plan) });
        }
        case 'approve': {
            if (current.status !== 'awaiting_approval')
                return reject(current);
            // 批准时刻（task-214 契约增补②）：批准是**一次事件**，时刻要落在契约里（此前只有
            // 「回 running」这个相位变化，批准发生过没有查不到）。
            return move(current, 'running', { approvedAt: action.at });
        }
        case 'reject': {
            if (current.status !== 'awaiting_approval')
                return reject(current);
            return move(current, 'failed', { endedAt: action.at, output: '计划被驳回' });
        }
        case 'cancel': {
            if (current.status !== 'queued')
                return reject(current);
            return move(current, 'cancelled', {
                endedAt: action.at,
                // 取消时刻（task-214 契约增补②）：与 failed 的 endedAt 分开 —— 「什么时候取消的」
                // 与「什么时候收尾的」是两个问题（取消只发生在排队期）。
                cancelledAt: action.at,
                output: '任务在排队时被取消',
            });
        }
        case 'claim': {
            // 终态在最上面已拒；这里再守一道「只有 queued 可认领」（running 的不是没人要的任务）。
            if (current.status !== 'queued')
                return reject(current);
            return move(current, 'running', {
                startedAt: action.at,
                ...(action.characterId !== undefined ? { characterId: action.characterId } : {}),
                claim: {
                    workerId: action.workerId,
                    ...(action.characterId !== undefined ? { characterId: action.characterId } : {}),
                    // epoch 每次认领递增：首次 = 1，再次认领（过期后重排）接着上一轮的数往上加。
                    epoch: (current.claim?.epoch ?? 0) + 1,
                    claimedAt: action.at,
                    leaseUntil: action.at + action.leaseMs,
                    ...(action.wakeTicketId !== undefined ? { wakeTicketId: action.wakeTicketId } : {}),
                },
                pipeline: {
                    stage: 'implementing',
                    attempts: (current.pipeline?.attempts ?? 0) + 1,
                },
            });
        }
        case 'renewLease': {
            if (current.status !== 'running' || !current.claim || current.claim.expiredAt !== undefined) {
                return reject(current);
            }
            return move(current, 'running', {
                claim: { ...current.claim, leaseUntil: action.at + action.leaseMs },
            });
        }
        case 'expireLease': {
            if (current.status !== 'running' ||
                !current.claim ||
                current.claim.expiredAt !== undefined ||
                current.claim.leaseUntil > action.at) {
                return reject(current);
            }
            return move(current, 'running', {
                claim: {
                    ...current.claim,
                    // epoch 每次过期递增：旧 worker 手里的 epoch 从此失效。
                    epoch: current.claim.epoch + 1,
                    expiredAt: action.at,
                },
                pipeline: {
                    stage: 'lease_expired',
                    attempts: current.pipeline?.attempts ?? 1,
                    lastError: `租约于 ${action.at} 到期，未收到心跳`,
                },
            });
        }
    }
}
function summarizeTaskOutput(text) {
    const trimmed = text.trim();
    if (trimmed.length === 0)
        return '（任务完成，无文本输出）';
    if (trimmed.length <= types_1.MAX_TASK_SUMMARY_LEN)
        return trimmed;
    return `${trimmed.slice(0, types_1.MAX_TASK_SUMMARY_LEN)}…`;
}
function capTaskPlan(plan) {
    if (plan.length <= types_1.MAX_TASK_PLAN_LEN)
        return plan;
    return `${plan.slice(0, types_1.MAX_TASK_PLAN_LEN)}…`;
}
function dropSettledTasks(tasks, keep) {
    const drop = new Set();
    let remaining = tasks.length;
    for (let i = 0; i < tasks.length && remaining > keep; i += 1) {
        if (isTerminalTaskStatus(tasks[i].status)) {
            drop.add(i);
            remaining -= 1;
        }
    }
    return drop.size === 0 ? tasks.slice() : tasks.filter((_, i) => !drop.has(i));
}

"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.GATE_DEPENDENCY_NOT_PASSED = exports.MISSION_BRIEF_FIELDS = void 0;
exports.isTerminalPhase = isTerminalPhase;
exports.isDependencyStatusSatisfied = isDependencyStatusSatisfied;
exports.canRemoveMission = canRemoveMission;
exports.isActivePhase = isActivePhase;
exports.normalizeUnitIds = normalizeUnitIds;
exports.missionDispositionForTaskFailure = missionDispositionForTaskFailure;
exports.normalizeBrief = normalizeBrief;
exports.normalizeDependsOn = normalizeDependsOn;
exports.createMission = createMission;
exports.applyMissionAction = applyMissionAction;
exports.appendMissionCheckpoint = appendMissionCheckpoint;
exports.renameMission = renameMission;
exports.isMissionUnlocked = isMissionUnlocked;
exports.scopeOf = scopeOf;
exports.isGateDependencySatisfied = isGateDependencySatisfied;
exports.resolveMissionDependencies = resolveMissionDependencies;
exports.findMissingDependencies = findMissingDependencies;
exports.shortMissionId = shortMissionId;
exports.collectNewlyUnlocked = collectNewlyUnlocked;
exports.dropSettledMissions = dropSettledMissions;
const types_1 = require("./types");
const result_1 = require("./result");
/** 终态只有 done / cancelled —— `awaiting_review` 是**在办**相位（等父会话复核，不是 worker 的活在制）。 */
const TERMINAL_PHASES = ['done', 'cancelled'];
const COMPLETED_STATUSES = ['completed', 'success', 'finalized', 'done'];
function isTerminalPhase(phase) {
    return TERMINAL_PHASES.includes(phase);
}
function isDependencyStatusSatisfied(status) {
    return COMPLETED_STATUSES.includes(status) || status === 'cancelled';
}
function canRemoveMission(mission) {
    return mission.phase === 'draft' || mission.phase === 'pending';
}
function isActivePhase(phase) {
    return !isTerminalPhase(phase);
}
function normalizeUnitIds(unitIds) {
    return Array.from(new Set(unitIds.filter((id) => id.length > 0))).slice(0, types_1.MAX_SELECTION_SIZE);
}
function sameMembers(a, b) {
    if (a.length !== b.length)
        return false;
    const set = new Set(b);
    return a.every((id) => set.has(id));
}
function reject(current) {
    return { next: current, changed: false, error: 'illegal-transition' };
}
function move(current, phase, patch = {}) {
    return { next: { ...current, ...patch, phase }, changed: true };
}
exports.MISSION_BRIEF_FIELDS = ['requirements', 'acceptance', 'deliverables', 'constraints'];
/**
 * 触发 `hold` 的失败分类码名单。
 *
 * why 是名单不是单条 if：可重派失败不止工作区基础设施故障，挂单零改动也没有交付物可复核；
 * 名单是它们的唯一登记处 —— 判据仍然只有 `taskFailureCode` 一份。
 */
const HOLD_ON_TASK_FAILURE_CODES = new Set([
    result_1.WORKSPACE_UNAVAILABLE_FAILURE_CODE,
    // 挂单任务没有交付物：任务 failed，但编组留在原相位等重派，不得收尾。
    result_1.ZERO_CHANGE_FAILURE_CODE,
]);
/**
 * 编组任务对一次任务失败的处置（@since task_1797096446632_29）。
 *
 * @param failureCode 失败分类码（`taskFailureCode(...)` 的结果）；null / 未知码 ⇒ `abort`（既有口径）。
 */
function missionDispositionForTaskFailure(failureCode) {
    if (failureCode === null)
        return 'abort';
    return HOLD_ON_TASK_FAILURE_CODES.has(failureCode) ? 'hold' : 'abort';
}
function normalizeBrief(brief) {
    if (!brief)
        return undefined;
    const next = {};
    for (const field of exports.MISSION_BRIEF_FIELDS) {
        const raw = brief[field];
        if (raw === undefined)
            continue;
        const value = raw.trim();
        if (value.length > 0)
            next[field] = value;
    }
    return Object.keys(next).length > 0 ? next : undefined;
}
function normalizeDependsOn(dependsOn, selfId) {
    if (!dependsOn || dependsOn.length === 0)
        return undefined;
    const seen = new Set();
    const out = [];
    for (const id of dependsOn) {
        if (id.length === 0 || id === selfId || seen.has(id))
            continue;
        if (out.length >= types_1.MAX_MISSION_DEPENDENCIES)
            break;
        seen.add(id);
        out.push(id);
    }
    return out.length > 0 ? out : undefined;
}
function createMission(input) {
    const unitIds = normalizeUnitIds(input.unitIds);
    const brief = normalizeBrief(input.brief);
    const dependsOn = normalizeDependsOn(input.dependsOn, input.id);
    return {
        id: input.id,
        title: input.title,
        unitIds,
        createdAt: input.createdAt,
        phase: unitIds.length > 0 ? 'pending' : 'draft',
        ...(input.priority ? { priority: input.priority } : {}),
        ...(brief ? { brief } : {}),
        ...(dependsOn ? { dependsOn } : {}),
        ...(input.instanceId !== undefined && input.instanceId !== null
            ? { instanceId: input.instanceId }
            : {}),
        ...(input.parentId !== undefined && input.parentId !== null
            ? { parentId: input.parentId }
            : {}),
        ...(input.tokenEstimate ? { tokenEstimate: input.tokenEstimate } : {}),
        ...(input.tokenBudget ? { tokenBudget: input.tokenBudget } : {}),
    };
}
function applyMissionAction(current, action) {
    if (isTerminalPhase(current.phase))
        return reject(current);
    switch (action.type) {
        case 'assign': {
            if (current.phase !== 'draft' && current.phase !== 'pending')
                return reject(current);
            const unitIds = normalizeUnitIds(action.unitIds);
            const phase = unitIds.length > 0 ? 'pending' : 'draft';
            if (sameMembers(current.unitIds, unitIds) && current.phase === phase) {
                return { next: current, changed: false };
            }
            return move(current, phase, { unitIds });
        }
        case 'decide': {
            if (current.phase !== 'pending')
                return reject(current);
            return action.decision === 'accept'
                ? move(current, 'confirmed')
                : move(current, 'cancelled');
        }
        case 'start': {
            if (current.phase !== 'confirmed')
                return reject(current);
            return move(current, 'running');
        }
        case 'retry-automatic': {
            if (current.phase !== 'awaiting_review' || current.manualReviewReason)
                return reject(current);
            return move(current, 'running', {
                automaticReassignCount: (current.automaticReassignCount ?? 0) + 1,
                automaticReassignLimit: action.limit,
            });
        }
        case 'retry-limit': {
            if (current.phase !== 'awaiting_review')
                return reject(current);
            return move(current, 'awaiting_review', {
                automaticReassignLimit: action.limit,
                manualReviewReason: 'automatic-reassign-limit',
            });
        }
        case 'release-manual-review': {
            if (current.phase !== 'awaiting_review'
                || current.manualReviewReason !== 'automatic-reassign-limit')
                return reject(current);
            return move(current, 'running', { manualReviewReason: undefined });
        }
        // running → awaiting_review（@since task_1797009318241_10）：任务完成回报只到「待复核」，
        // 关单留给父会话显式做（complete）。running 上直接 complete 是非法迁移 —— 空收尾关单的闸门。
        case 'settle': {
            if (current.phase !== 'running')
                return reject(current);
            return move(current, 'awaiting_review');
        }
        // awaiting_review → running（@since task_1797009318241_10）：返修回路 —— 继续派返修任务。
        case 'reopen': {
            if (current.phase !== 'awaiting_review')
                return reject(current);
            return move(current, 'running');
        }
        case 'complete': {
            // 只认 awaiting_review（@since task_1797009318241_10）：done 只认**复核后的显式关闭**。
            if (current.phase !== 'awaiting_review')
                return reject(current);
            return move(current, 'done');
        }
        case 'cancel': {
            return move(current, 'cancelled');
        }
    }
}
function appendMissionCheckpoint(current, note, at) {
    if (isTerminalPhase(current.phase))
        return reject(current);
    const checkpoints = [...(current.checkpoints ?? []), { at, note }];
    const trimmed = checkpoints.length > types_1.MAX_MISSION_CHECKPOINTS
        ? checkpoints.slice(checkpoints.length - types_1.MAX_MISSION_CHECKPOINTS)
        : checkpoints;
    return { next: { ...current, checkpoints: trimmed }, changed: true };
}
function renameMission(current, title) {
    if (isTerminalPhase(current.phase))
        return reject(current);
    const next = title.trim();
    if (next.length === 0)
        return reject(current);
    if (next === current.title)
        return { next: current, changed: false };
    return { next: { ...current, title: next }, changed: true };
}
function isMissionUnlocked(mission, allMissions, options) {
    return findMissingDependencies(mission, allMissions, options).length === 0;
}
/** 门依赖未满足时的机器可读原因（写在依赖明细的 reason 上）。 */
exports.GATE_DEPENDENCY_NOT_PASSED = 'gate-not-passed';
function scopeOf(instanceId) {
    return instanceId ?? types_1.DEFAULT_INSTANCE_ID;
}
function filterInstanceScope(items, instanceId) {
    const scope = scopeOf(instanceId);
    return items.filter((item) => scopeOf(item.instanceId) === scope);
}
/**
 * 门依赖的满足判据：**只有 'done' 才算门通过**。
 *
 * why 门判据与普通依赖不同：普通依赖「cancelled 算满足」（前置撤了就不挡路），
 *   门依赖撤了 / 失败了 = **门没过**（真机证据 2026-12-08 10:41，master 5e8fe523：
 *   G0 需求门编组任务被 core 打成 cancelled 后，依赖它的实施子任务立刻可确认）。
 *   门那条编组任务没有 'failed' 相位（任务 failed ⇒ 编组任务 cancelled），
 *   所以「失败来源」与「直接取消来源」在判定层都到达 phase='cancelled' —— 判据只有一条。
 * why 找不到门任务也不算过：门那条被撤下 / 删了 ≠ 门过了，账本里的门还在，只是没人收尾。
 */
function isGateDependencySatisfied(phase) {
    return phase === 'done';
}
function resolveMissionDependencies(mission, allMissions, options) {
    const dependsOn = mission.dependsOn ?? [];
    if (dependsOn.length === 0)
        return [];
    const byId = new Map(filterInstanceScope(allMissions, scopeOf(mission.instanceId)).map((item) => [item.id, item]));
    const gateIds = options?.gateDependencyIds;
    const gateKinds = options?.gateKinds;
    return dependsOn.map((depId) => {
        const dep = byId.get(depId);
        const isGate = gateIds?.has(depId) === true;
        const satisfied = depId === mission.id
            ? false
            : isGate
                ? isGateDependencySatisfied(dep?.phase ?? null)
                : dep
                    ? isDependencyStatusSatisfied(dep.phase)
                    : true;
        const gateKind = isGate ? gateKinds?.get(depId) : undefined;
        return {
            id: depId,
            shortId: shortMissionId(depId),
            title: dep?.title ?? null,
            phase: dep?.phase ?? null,
            satisfied,
            // 普通依赖的形状逐字不变（不给它安新原因、不给它加门字段）。
            ...(isGate && gateKind !== undefined ? { gateKind } : {}),
            ...(isGate && !satisfied ? { reason: exports.GATE_DEPENDENCY_NOT_PASSED } : {}),
        };
    });
}
function findMissingDependencies(mission, allMissions, options) {
    return resolveMissionDependencies(mission, allMissions, options)
        .filter((dep) => !dep.satisfied)
        .map((dep) => dep.id);
}
function shortMissionId(id) {
    const trimmed = id.trim();
    const parts = trimmed.split('_');
    if (parts.length < 2)
        return trimmed;
    const head = parts[0];
    const tail = parts[parts.length - 1];
    if (!head || !tail)
        return trimmed;
    return `${head}_${tail}`;
}
function collectNewlyUnlocked(before, after, finishedId, options) {
    const beforeById = new Map(before.map((mission) => [mission.id, mission]));
    const unlocked = [];
    for (const mission of after) {
        if (mission.id === finishedId)
            continue;
        if (!(mission.dependsOn ?? []).includes(finishedId))
            continue;
        const previous = beforeById.get(mission.id);
        const wasUnlocked = previous ? isMissionUnlocked(previous, before, options) : false;
        if (wasUnlocked)
            continue;
        if (isMissionUnlocked(mission, after, options))
            unlocked.push(mission);
    }
    return unlocked;
}
function dropSettledMissions(missions, keep) {
    const drop = new Set();
    let remaining = missions.length;
    for (let i = 0; i < missions.length && remaining > keep; i += 1) {
        if (isTerminalPhase(missions[i].phase)) {
            drop.add(i);
            remaining -= 1;
        }
    }
    return drop.size === 0 ? missions.slice() : missions.filter((_, i) => !drop.has(i));
}

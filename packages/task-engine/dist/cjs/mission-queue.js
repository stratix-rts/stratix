"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.missionPriorityOf = missionPriorityOf;
exports.compareMissionReadiness = compareMissionReadiness;
exports.buildMissionQueue = buildMissionQueue;
const mission_machine_1 = require("./mission-machine");
const types_1 = require("./types");
function scopeOf(instanceId) {
    return instanceId ?? types_1.DEFAULT_INSTANCE_ID;
}
function missionPriorityOf(mission) {
    return mission.priority ?? types_1.DEFAULT_MISSION_PRIORITY;
}
function compareMissionReadiness(a, b) {
    const priority = types_1.MISSION_PRIORITIES.indexOf(missionPriorityOf(a))
        - types_1.MISSION_PRIORITIES.indexOf(missionPriorityOf(b));
    if (priority !== 0)
        return priority;
    if (a.createdAt !== b.createdAt)
        return a.createdAt - b.createdAt;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}
function buildMissionQueue(missions, instanceId, limit = types_1.DEFAULT_MISSION_WIP_LIMIT, options) {
    const scope = scopeOf(instanceId);
    const scoped = missions.filter((mission) => scopeOf(mission.instanceId) === scope);
    // 在制口径：只数 confirmed / running（@since task_1797009318241_10 口径不变）。
    // why awaiting_review 不计入在制：那一拍是**父会话在复核**，不是 worker 手上的活在制 ——
    //   复核不该占 worker 的 WIP 名额（否则父会话一复核，别的任务就没法开工了）。
    //   同时它也不进 ready（ready 只收 pending）—— 待复核不是「可开工」。
    const inProgress = scoped.filter((mission) => mission.phase === 'confirmed' || mission.phase === 'running').length;
    const ready = [];
    const blocked = [];
    for (const mission of scoped) {
        if (mission.phase !== 'pending')
            continue;
        const dependencies = (0, mission_machine_1.resolveMissionDependencies)(mission, scoped, options)
            .filter((dependency) => !dependency.satisfied);
        if (dependencies.length > 0)
            blocked.push({ mission, dependencies });
        else
            ready.push(mission);
    }
    ready.sort(compareMissionReadiness);
    blocked.sort((a, b) => compareMissionReadiness(a.mission, b.mission));
    return {
        instanceId: scope,
        inProgress,
        limit,
        ready: inProgress >= limit ? [] : ready,
        blocked,
    };
}

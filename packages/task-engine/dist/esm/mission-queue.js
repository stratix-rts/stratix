import { resolveMissionDependencies, } from './mission-machine';
import { DEFAULT_INSTANCE_ID, DEFAULT_MISSION_PRIORITY, DEFAULT_MISSION_WIP_LIMIT, MISSION_PRIORITIES, } from './types';
function scopeOf(instanceId) {
    return instanceId ?? DEFAULT_INSTANCE_ID;
}
export function missionPriorityOf(mission) {
    return mission.priority ?? DEFAULT_MISSION_PRIORITY;
}
export function compareMissionReadiness(a, b) {
    const priority = MISSION_PRIORITIES.indexOf(missionPriorityOf(a))
        - MISSION_PRIORITIES.indexOf(missionPriorityOf(b));
    if (priority !== 0)
        return priority;
    if (a.createdAt !== b.createdAt)
        return a.createdAt - b.createdAt;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}
export function buildMissionQueue(missions, instanceId, limit = DEFAULT_MISSION_WIP_LIMIT, options) {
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
        const dependencies = resolveMissionDependencies(mission, scoped, options)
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

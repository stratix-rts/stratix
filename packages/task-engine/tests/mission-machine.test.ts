import {
  MAX_MISSION_CHECKPOINTS,
  MAX_MISSION_DEPENDENCIES,
  appendMissionCheckpoint,
  applyMissionAction,
  canRemoveMission,
  collectNewlyUnlocked,
  createMission,
  dropSettledMissions,
  findMissingDependencies,
  isDependencyStatusSatisfied,
  isMissionUnlocked,
  isTerminalPhase,
  normalizeBrief,
  normalizeDependsOn,
  renameMission,
  resolveMissionDependencies,
  shortMissionId,
  type MissionAction,
  type MissionPhase,
  type MissionView,
} from '@stratix/task-engine';

function missionAt(phase: MissionPhase, patch: Partial<MissionView> = {}): MissionView {
  return {
    id: 'mission_1', title: 'mission', unitIds: ['unit_1'], createdAt: 1, phase, ...patch,
  };
}

describe('mission brief and state machine', () => {
  it('normalizes brief fields and omits an empty brief', () => {
    expect(normalizeBrief({ requirements: ' goal ', acceptance: ' ', deliverables: ' report ' }))
      .toEqual({ requirements: 'goal', deliverables: 'report' });
    expect(normalizeBrief({ constraints: ' ' })).toBeUndefined();
    expect(createMission({
      id: 'm', title: 't', unitIds: [], createdAt: 1, brief: { acceptance: ' ' },
    })).toEqual({ id: 'm', title: 't', unitIds: [], createdAt: 1, phase: 'draft' });
  });

  it('normalizes dependencies without changing the legacy limits', () => {
    expect(normalizeDependsOn(['a', 'a', '', 'self', 'b'], 'self')).toEqual(['a', 'b']);
    expect(normalizeDependsOn([], 'self')).toBeUndefined();
    const many = Array.from({ length: 100 }, (_, index) => `m${index}`);
    expect(normalizeDependsOn(many, 'self')).toHaveLength(MAX_MISSION_DEPENDENCIES);
  });

  it('walks draft -> pending -> confirmed -> running -> done', () => {
    let current = missionAt('draft', { unitIds: [] });
    const actions: readonly MissionAction[] = [
      { type: 'assign', unitIds: ['u1'] }, { type: 'decide', decision: 'accept' },
      { type: 'start' }, { type: 'complete' },
    ];
    for (const action of actions) current = applyMissionAction(current, action).next;
    expect(current.phase).toBe('done');
    expect(isTerminalPhase(current.phase)).toBe(true);
  });

  it('keeps reassignment, rejection and cancellation behavior unchanged', () => {
    const pending = missionAt('pending');
    expect(applyMissionAction(pending, { type: 'assign', unitIds: ['u2'] }).next.unitIds).toEqual(['u2']);
    expect(applyMissionAction(pending, { type: 'assign', unitIds: [] }).next.phase).toBe('draft');
    expect(applyMissionAction(pending, { type: 'decide', decision: 'reject' }).next.phase).toBe('cancelled');
    expect(applyMissionAction(missionAt('running'), { type: 'cancel' }).next.phase).toBe('cancelled');
  });

  it('rejects illegal transitions and all terminal actions by reference', () => {
    expect(applyMissionAction(missionAt('draft'), { type: 'decide', decision: 'accept' }).error)
      .toBe('illegal-transition');
    expect(applyMissionAction(missionAt('pending'), { type: 'start' }).error).toBe('illegal-transition');
    expect(applyMissionAction(missionAt('confirmed'), { type: 'complete' }).error).toBe('illegal-transition');
    for (const phase of ['done', 'cancelled'] as const) {
      const current = missionAt(phase);
      for (const action of [{ type: 'cancel' }, { type: 'complete' }, { type: 'start' }] as const) {
        expect(applyMissionAction(current, action)).toEqual({
          next: current, changed: false, error: 'illegal-transition',
        });
      }
    }
  });

  it('treats an equivalent assignment as unchanged', () => {
    const current = missionAt('pending', { unitIds: ['u1', 'u2'] });
    expect(applyMissionAction(current, { type: 'assign', unitIds: ['u2', 'u1', 'u1'] }))
      .toEqual({ next: current, changed: false });
  });

  it('bounds checkpoints and protects terminal history', () => {
    let current = missionAt('running');
    for (let index = 0; index < MAX_MISSION_CHECKPOINTS + 1; index += 1) {
      current = appendMissionCheckpoint(current, `n${index}`, index).next;
    }
    expect(current.checkpoints).toHaveLength(MAX_MISSION_CHECKPOINTS);
    expect(current.checkpoints?.[0].note).toBe('n1');
    expect(appendMissionCheckpoint(missionAt('done'), 'late', 1).changed).toBe(false);
    expect(renameMission(missionAt('running'), ' new ').next.title).toBe('new');
    expect(renameMission(missionAt('cancelled'), 'new').changed).toBe(false);
    expect(canRemoveMission(missionAt('draft'))).toBe(true);
    expect(canRemoveMission(missionAt('running'))).toBe(false);
    expect(dropSettledMissions([missionAt('done'), missionAt('running')], 1)[0].phase).toBe('running');
  });
});

describe('mission dependencies and instance isolation', () => {
  it('centralizes LRA completion aliases and cancelled dependency settlement', () => {
    for (const status of ['completed', 'success', 'finalized', 'done', 'cancelled']) {
      expect(isDependencyStatusSatisfied(status)).toBe(true);
    }
    for (const status of ['pending', 'running', 'failed', 'skipped']) {
      expect(isDependencyStatusSatisfied(status)).toBe(false);
    }
  });

  it('resolves terminal, missing and self dependencies with the existing semantics', () => {
    const target = missionAt('pending', { dependsOn: ['done', 'running', 'gone'] });
    const all = [missionAt('done', { id: 'done' }), missionAt('running', { id: 'running' })];
    expect(findMissingDependencies(target, all)).toEqual(['running']);
    expect(isMissionUnlocked(target, all)).toBe(false);
    expect(isMissionUnlocked(missionAt('pending', { dependsOn: ['gone'] }), [])).toBe(true);
    const self = missionAt('pending', { id: 'self', dependsOn: ['self'] });
    expect(isMissionUnlocked(self, [self])).toBe(false);
  });

  it('does not resolve dependencies across instances and coalesces legacy rows to sandbox', () => {
    const target = missionAt('pending', { id: 'a', instanceId: 'wsp_a', dependsOn: ['dep'] });
    const foreign = missionAt('running', { id: 'dep', instanceId: 'wsp_b' });
    expect(resolveMissionDependencies(target, [foreign])).toEqual([{
      id: 'dep', shortId: 'dep', title: null, phase: null, satisfied: true,
    }]);
    const legacy = missionAt('pending', { id: 'legacy', dependsOn: ['legacy-dep'] });
    const running = missionAt('running', { id: 'legacy-dep' });
    expect(isMissionUnlocked(legacy, [running])).toBe(false);
  });

  it('collects only newly unlocked dependents', () => {
    const before = [missionAt('running', { id: 'dep' }), missionAt('pending', { id: 'm', dependsOn: ['dep'] })];
    const after = [missionAt('done', { id: 'dep' }), before[1]];
    expect(collectNewlyUnlocked(before, after, 'dep').map((mission) => mission.id)).toEqual(['m']);
    expect(collectNewlyUnlocked(after, after, 'dep')).toEqual([]);
    expect(shortMissionId('mission_123_4')).toBe('mission_4');
  });
});

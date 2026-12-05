import {
  DEFAULT_MISSION_PRIORITY,
  DEFAULT_MISSION_WIP_LIMIT,
  buildMissionQueue,
  missionPriorityOf,
  type MissionPhase,
  type MissionView,
} from '@stratix/task-engine';

function mission(id: string, phase: MissionPhase, patch: Partial<MissionView> = {}): MissionView {
  return {
    id, title: id, phase, unitIds: ['u1'], createdAt: 1, instanceId: 'wsp_a', ...patch,
  };
}

describe('mission ready queue', () => {
  it('sorts ready work by priority, creation time and id while retaining blockages', () => {
    const queue = buildMissionQueue([
      mission('p2-b', 'pending', { createdAt: 1 }),
      mission('p0', 'pending', { priority: 'P0', createdAt: 2 }),
      mission('p2-a', 'pending', { createdAt: 1 }),
      mission('p1', 'pending', { priority: 'P1' }),
      mission('blocked', 'pending', { priority: 'P0', dependsOn: ['dep'] }),
      mission('dep', 'running'),
      mission('foreign', 'pending', { instanceId: 'wsp_b', priority: 'P0' }),
    ], 'wsp_a');
    expect(queue.ready.map((item) => item.id)).toEqual(['p0', 'p1', 'p2-a', 'p2-b']);
    expect(queue.blocked.map((item) => item.mission.id)).toEqual(['blocked']);
    expect(queue.blocked[0].dependencies[0]).toMatchObject({ id: 'dep', satisfied: false });
  });

  it('projects confirmed and running work against the WIP limit without mutating missions', () => {
    const missions = [mission('confirmed', 'confirmed'), mission('running', 'running'),
      mission('ready', 'pending')];
    expect(buildMissionQueue(missions, 'wsp_a')).toMatchObject({
      inProgress: DEFAULT_MISSION_WIP_LIMIT, limit: 2, ready: [],
    });
    expect(buildMissionQueue(missions, 'wsp_a', 3).ready.map((item) => item.id)).toEqual(['ready']);
    expect(missions[2].phase).toBe('pending');
  });

  it('uses P2 and the default sandbox for legacy mission records', () => {
    const legacy = { ...mission('legacy', 'pending'), instanceId: undefined, priority: undefined };
    expect(missionPriorityOf(legacy)).toBe(DEFAULT_MISSION_PRIORITY);
    expect(buildMissionQueue([legacy]).instanceId).toBe('wsp_sandbox');
    expect(buildMissionQueue([legacy]).ready).toEqual([legacy]);
  });
});

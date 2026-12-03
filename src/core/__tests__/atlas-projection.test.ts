import {
  ATLAS_ACTIVITY_WINDOW_MS,
  buildAtlasProjection,
  projectAtlasInstance,
  type AtlasInstanceProjectionInput,
} from '../project/atlas-projection';
import type {
  CharacterTask,
  ProjectInstanceView,
  SessionRecord,
  UnitView,
} from '../types';

const NOW = 1_700_000_000_000;
const CUTOFF = NOW - ATLAS_ACTIVITY_WINDOW_MS;

function instance(patch: Partial<ProjectInstanceView> = {}): ProjectInstanceView {
  return {
    instanceId: 'wsp_a',
    projectId: 'spx_a',
    path: '/work/alpha',
    title: 'Alpha worktree',
    lastOpenedAt: NOW,
    pinned: false,
    archived: false,
    status: 'idle',
    vcs: { branch: 'feat/alpha' },
    ...patch,
  };
}

function unit(patch: Partial<UnitView> = {}): UnitView {
  return {
    id: 'unit_ch_a',
    name: '阿青',
    status: 'idle',
    missionId: null,
    power: 0,
    characterId: 'ch_a',
    instanceId: 'wsp_a',
    ...patch,
  };
}

function task(patch: Partial<CharacterTask> = {}): CharacterTask {
  return {
    id: 'task_a',
    characterId: 'ch_a',
    prompt: '干活',
    status: 'completed',
    output: '完成',
    createdAt: CUTOFF - 1_000,
    startedAt: CUTOFF - 900,
    endedAt: CUTOFF - 800,
    instanceId: 'wsp_a',
    ...patch,
  };
}

function session(patch: Partial<SessionRecord> = {}): SessionRecord {
  return {
    id: 'session_a',
    kind: 'character_chat',
    title: '会话',
    participants: ['ch_a'],
    status: 'closed',
    createdAt: CUTOFF - 1_000,
    lastEventAt: CUTOFF - 1_000,
    closedAt: CUTOFF - 1_000,
    eventCount: 1,
    instanceId: 'wsp_a',
    ...patch,
  };
}

function input(patch: Partial<AtlasInstanceProjectionInput> = {}): AtlasInstanceProjectionInput {
  return {
    instance: instance(),
    entities: { units: [], tasks: [], sessions: [] },
    now: NOW,
    ...patch,
  };
}

describe('Atlas 实例只读投影（task_170）', () => {
  it('两个实例各拿各的项目、单位、计数与异常，不串数据', () => {
    const projection = buildAtlasProjection(
      [
        input({
          projectName: 'Alpha',
          unreadNotificationCount: 3,
          entities: {
            units: [unit()],
            tasks: [task({ status: 'running', endedAt: null })],
            sessions: [session({ id: 'session_alpha' })],
          },
        }),
        input({
          instance: instance({
            instanceId: 'wsp_b',
            projectId: 'spx_b',
            path: '/work/beta',
            title: 'Beta',
            vcs: { branch: 'main' },
          }),
          projectName: 'Beta',
          unreadNotificationCount: 7,
          directoryMissing: true,
          entities: {
            units: [unit({ id: 'unit_ch_b', characterId: 'ch_b', name: '小满', instanceId: 'wsp_b' })],
            tasks: [task({ id: 'task_b', characterId: 'ch_b', instanceId: 'wsp_b' })],
            sessions: [],
          },
        }),
      ],
      NOW
    );

    expect(projection.generatedAt).toBe(NOW);
    expect(projection.activeInstanceCount).toBe(1);
    expect(projection.instances.map((item) => item.instanceId)).toEqual(['wsp_a', 'wsp_b']);
    expect(projection.instances[0]).toMatchObject({
      projectName: 'Alpha',
      branch: 'feat/alpha',
      path: '/work/alpha',
      activeTaskCount: 1,
      unreadNotificationCount: 3,
      active: true,
      directoryMissing: false,
      units: [{ id: 'unit_ch_a', name: '阿青', status: 'executing', statusColor: 'green' }],
    });
    expect(projection.instances[1]).toMatchObject({
      projectName: 'Beta',
      branch: 'main',
      path: '/work/beta',
      activeTaskCount: 0,
      unreadNotificationCount: 7,
      active: false,
      directoryMissing: true,
      hasAnomaly: true,
      units: [{ id: 'unit_ch_b', name: '小满', status: 'completed', statusColor: 'blue' }],
    });
    expect(projection.instances[0].units).not.toContainEqual(
      expect.objectContaining({ id: 'unit_ch_b' })
    );
    expect(Object.isFrozen(projection)).toBe(true);
    expect(Object.isFrozen(projection.instances[0])).toBe(true);
    expect(Object.isFrozen(projection.instances[0].units)).toBe(true);
  });

  it.each([
    ['queued', 'queued'],
    ['running', 'running'],
    ['awaiting_approval', 'awaiting_approval'],
  ] as const)('有 %s 未终结任务即活跃，不计它最后活动时间', (_label, status) => {
    const summary = projectAtlasInstance(
      input({
        entities: {
          units: [],
          tasks: [task({ status, createdAt: 1, startedAt: null, endedAt: null })],
          sessions: [],
        },
      })
    );
    expect(summary.active).toBe(true);
    expect(summary.activeTaskCount).toBe(1);
    expect(summary.anomalies.pendingApproval).toBe(status === 'awaiting_approval');
  });

  it('任务与会话在 10 分钟边界内活跃，超出边界且未终结则为非活跃', () => {
    const atBoundary = projectAtlasInstance(
      input({ entities: { units: [], tasks: [task({ endedAt: CUTOFF })], sessions: [] } })
    );
    const recentSession = projectAtlasInstance(
      input({
        entities: { units: [], tasks: [], sessions: [session({ lastEventAt: NOW - 1 })] },
      })
    );
    const inactive = projectAtlasInstance(
      input({
        entities: {
          units: [],
          tasks: [task({ endedAt: CUTOFF - 1 })],
          sessions: [session({ lastEventAt: CUTOFF - 2 })],
        },
      })
    );

    expect(atBoundary.active).toBe(true);
    expect(recentSession.active).toBe(true);
    expect(inactive.active).toBe(false);
    expect(inactive.activeTaskCount).toBe(0);
  });

  it('五色单位口径完整：离线优先，其后执行、失败、完成、空闲', () => {
    const summary = projectAtlasInstance(
      input({
        entities: {
          units: [
            unit({ id: 'idle', characterId: 'idle' }),
            unit({ id: 'running', characterId: 'running', status: 'busy' }),
            unit({ id: 'failed', characterId: 'failed', status: 'error' }),
            unit({ id: 'completed', characterId: 'completed' }),
            unit({ id: 'offline', characterId: 'offline', status: 'busy', online: false }),
          ],
          tasks: [
            task({ id: 'failed-task', characterId: 'failed', status: 'failed' }),
            task({ id: 'completed-task', characterId: 'completed', status: 'completed' }),
          ],
          sessions: [],
        },
      })
    );

    expect(summary.units.map(({ status, statusColor }) => [status, statusColor])).toEqual([
      ['idle', 'gray'],
      ['executing', 'green'],
      ['failed', 'red'],
      ['completed', 'blue'],
      ['offline', 'dark'],
    ]);
  });
});

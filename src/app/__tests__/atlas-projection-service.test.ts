import {
  createAtlasProjectionService,
  type AtlasInstanceSourceSnapshot,
  type AtlasProjectionSource,
} from '../../app/services/atlas-projection-service';
import { createInMemoryInstanceRegistry } from '../../app/services/persistence/instance-loader';
import { createStore } from '../../core/store';
import type {
  CharacterTask,
  ProjectInstanceView,
  SessionRecord,
  UnitView,
} from '../../core/types';

const NOW = 1_700_000_000_000;

function instance(patch: Partial<ProjectInstanceView> = {}): ProjectInstanceView {
  return {
    instanceId: 'wsp_a',
    projectId: 'spx_a',
    path: '/work/a',
    title: 'A',
    lastOpenedAt: NOW,
    pinned: false,
    archived: false,
    status: 'active',
    vcs: { branch: 'a-branch' },
    ...patch,
  };
}

function unit(id: string, instanceId: string): UnitView {
  return {
    id: `unit_${id}`,
    name: id,
    status: 'idle',
    missionId: null,
    power: 0,
    characterId: id,
    instanceId,
  };
}

function task(id: string, characterId: string, instanceId: string): CharacterTask {
  return {
    id,
    characterId,
    prompt: id,
    status: 'running',
    output: '',
    createdAt: NOW - 1_000,
    startedAt: NOW - 900,
    endedAt: null,
    instanceId,
  };
}

function session(id: string, instanceId: string, lastEventAt: number): SessionRecord {
  return {
    id,
    kind: 'character_chat',
    title: id,
    participants: [],
    status: 'closed',
    createdAt: lastEventAt,
    lastEventAt,
    closedAt: lastEventAt,
    eventCount: 1,
    instanceId,
  };
}

function sourceSnapshot(
  entities: AtlasInstanceSourceSnapshot['entities'],
  unreadNotificationCount: number
): AtlasInstanceSourceSnapshot {
  return { entities, unreadNotificationCount };
}

describe('AtlasProjectionService', () => {
  it('多实例独立聚合；活跃实例读当前 store，调用前后 activeInstanceId 与世界态引用不变', async () => {
    const liveUnits = [unit('live-a', 'wsp_a')];
    const liveTasks = [task('live-task-a', 'live-a', 'wsp_a')];
    const liveSessions = [session('live-session-a', 'wsp_a', NOW - 10)];
    const store = createStore({
      activeInstanceId: 'wsp_a',
      projects: [
        { id: 'spx_a', name: 'Project A', description: '', formatVersion: 1 },
        { id: 'spx_b', name: 'Project B', description: '', formatVersion: 1 },
      ],
      units: liveUnits,
      tasks: liveTasks,
      sessions: liveSessions,
    });
    const registry = createInMemoryInstanceRegistry([
      instance(),
      instance({
        instanceId: 'wsp_b',
        projectId: 'spx_b',
        path: '/work/b',
        title: 'B',
        status: 'idle',
        vcs: { branch: 'b-branch' },
      }),
    ]);
    const reads: string[] = [];
    const source: AtlasProjectionSource = {
      read: async (instanceId) => {
        reads.push(instanceId);
        if (instanceId === 'wsp_a') {
          // 故意给过期/不同数据：活跃实例必须采用 store 实时实体，不能回读库覆盖真相。
          return sourceSnapshot(
            {
              units: [unit('stale-a', 'wsp_a')],
              tasks: [],
              sessions: [],
            },
            2
          );
        }
        return sourceSnapshot(
          {
            units: [unit('only-b', 'wsp_b')],
            tasks: [task('only-task-b', 'only-b', 'wsp_b')],
            sessions: [session('only-session-b', 'wsp_b', NOW - 20)],
          },
          5
        );
      },
    };
    const service = createAtlasProjectionService({
      store,
      registry,
      source,
      pathExists: () => true,
      now: () => NOW,
    });
    const before = store.getState();
    let broadcasts = 0;
    const unsubscribe = store.subscribe(() => {
      broadcasts += 1;
    });

    const projection = await service.snapshot();

    expect(reads.sort()).toEqual(['wsp_a', 'wsp_b']);
    expect(projection.instances).toHaveLength(2);
    expect(projection.instances[0]).toMatchObject({
      instanceId: 'wsp_a',
      projectName: 'Project A',
      branch: 'a-branch',
      activeTaskCount: 1,
      unreadNotificationCount: 2,
      active: true,
      units: [{ id: 'unit_live-a', name: 'live-a' }],
    });
    expect(projection.instances[1]).toMatchObject({
      instanceId: 'wsp_b',
      projectName: 'Project B',
      branch: 'b-branch',
      activeTaskCount: 1,
      unreadNotificationCount: 5,
      active: true,
      units: [{ id: 'unit_only-b', name: 'only-b' }],
    });
    expect(projection.instances[0].units).not.toContainEqual(
      expect.objectContaining({ id: 'unit_only-b' })
    );
    expect(store.getState()).toBe(before);
    expect(store.getState().activeInstanceId).toBe('wsp_a');
    expect(store.getState().units).toBe(liveUnits);
    expect(store.getState().tasks).toBe(liveTasks);
    expect(store.getState().sessions).toBe(liveSessions);
    expect(broadcasts).toBe(0);
    unsubscribe();
  });

  it('目录丢失和单实例读取失败只标自己的异常；活跃实例故障时仍保留内存实体', async () => {
    const liveUnits = [unit('live-a', 'wsp_a')];
    const store = createStore({ activeInstanceId: 'wsp_a', units: liveUnits, tasks: [], sessions: [] });
    const registry = createInMemoryInstanceRegistry([
      instance(),
      instance({ instanceId: 'wsp_b', projectId: 'spx_b', path: '/gone/b', title: 'B', status: 'missing' }),
    ]);
    const service = createAtlasProjectionService({
      store,
      registry,
      source: {
        read: async (instanceId) => {
          if (instanceId === 'wsp_b') throw new Error('database unavailable');
          return sourceSnapshot({ units: [], tasks: [], sessions: [] }, 0);
        },
      },
      pathExists: (path) => path !== '/gone/b',
      now: () => NOW,
    });

    const projection = await service.snapshot();

    expect(projection.instances[0]).toMatchObject({
      instanceId: 'wsp_a',
      units: [{ id: 'unit_live-a' }],
      directoryMissing: false,
      hasAnomaly: false,
      anomalies: { directoryMissing: false, serviceError: false, pendingApproval: false },
    });
    expect(projection.instances[1]).toMatchObject({
      instanceId: 'wsp_b',
      units: [],
      active: false,
      directoryMissing: true,
      hasAnomaly: true,
      anomalies: { directoryMissing: true, serviceError: true, pendingApproval: false },
    });
  });
});

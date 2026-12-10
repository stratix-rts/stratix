import {
  ATLAS_ACTIVITY_WINDOW_MS,
  atlasAnomalyLabels,
  buildAtlasProjection,
  countAtlasUnitStatuses,
  projectAtlasInstance,
  summarizeAtlasUnits,
  type AtlasInstanceProjectionInput,
  type AtlasInstanceSummary,
} from '../project/atlas-projection';
import { countActiveTasks, countQueuedTasks } from '../project/instance-display';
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

describe('Atlas 投影扩字段：排队数与单位五型计数（task_223 / S3）', () => {
  const queued = (id: string, characterId: string): CharacterTask =>
    task({ id, characterId, status: 'queued', startedAt: null, endedAt: null });

  /** 同一份任务集：queued ×2 + running ×1 + awaiting_approval ×1 + completed ×1。 */
  function mixedTasks(): CharacterTask[] {
    return [
      queued('q_1', 'ch_a'),
      queued('q_2', 'ch_b'),
      task({ id: 'r_1', status: 'running', endedAt: null }),
      task({ id: 'a_1', status: 'awaiting_approval', endedAt: null }),
      task({ id: 'c_1', status: 'completed' }),
    ];
  }

  it('countQueuedTasks 只数 queued：queued ×2 + running + awaiting_approval + completed ⇒ 2；空数组 ⇒ 0', () => {
    expect(countQueuedTasks(mixedTasks())).toBe(2);
    expect(countQueuedTasks([])).toBe(0);
    // 终态的 failed / cancelled 同样不算待办
    expect(
      countQueuedTasks([task({ id: 'f_1', status: 'failed' }), task({ id: 'x_1', status: 'cancelled' })])
    ).toBe(0);
  });

  it('projectAtlasInstance：同一份任务集 ⇒ activeTaskCount 4（三相之和）、queuedTaskCount 2（其中 queued 那一相）', () => {
    const summary = projectAtlasInstance(
      input({ entities: { units: [], tasks: mixedTasks(), sessions: [] } })
    );

    expect(summary.activeTaskCount).toBe(4);
    expect(summary.queuedTaskCount).toBe(2);
  });

  it('单位摘要只数自己的 queued：甲 1 条 queued + 1 条 running ⇒ 1 且 executing；乙没任务 ⇒ 0；未归属单位 ⇒ 0', () => {
    const summary = projectAtlasInstance(
      input({
        entities: {
          units: [
            unit({ id: 'unit_ch_a', characterId: 'ch_a', name: '甲' }),
            unit({ id: 'unit_ch_b', characterId: 'ch_b', name: '乙' }),
            unit({ id: 'unit_unassigned', characterId: null, name: '待分配' }),
          ],
          tasks: [
            queued('a_queued', 'ch_a'),
            task({ id: 'a_running', characterId: 'ch_a', status: 'running', endedAt: null }),
            // 没有单位的角色也排着一条：它不许被认领到任何单位头上
            queued('nobody_queued', 'ch_nobody'),
          ],
          sessions: [],
        },
      })
    );

    expect(summary.units.map(({ id, status, queuedTaskCount }) => [id, status, queuedTaskCount])).toEqual([
      ['unit_ch_a', 'executing', 1],
      ['unit_ch_b', 'idle', 0],
      ['unit_unassigned', 'idle', 0],
    ]);
    // 副本级只数相态：甲的 1 条 + 无单位角色的 1 条
    expect(summary.queuedTaskCount).toBe(2);
    expect(Object.isFrozen(summary.units[0])).toBe(true);
  });

  it('summarizeAtlasUnits：characterId 为 null / 缺省的未归属单位都不认领排队任务', () => {
    const [nullId, absentId] = summarizeAtlasUnits(
      [unit({ id: 'null_id', characterId: null }), unit({ id: 'absent_id', characterId: undefined })],
      [queued('q_1', 'ch_a')]
    );

    expect(nullId).toMatchObject({ status: 'idle', statusColor: 'gray', queuedTaskCount: 0 });
    expect(absentId).toMatchObject({ status: 'idle', statusColor: 'gray', queuedTaskCount: 0 });
  });

  it('unitStatusCounts：五个单位覆盖五型 ⇒ 各 1、和 = 5；空单位 ⇒ 五个 0；结果冻结', () => {
    const five = projectAtlasInstance(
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

    expect(five.unitStatusCounts).toEqual({ idle: 1, executing: 1, failed: 1, completed: 1, offline: 1 });
    // 键恰为五型，不多不少
    expect(Object.keys(five.unitStatusCounts).sort()).toEqual([
      'completed', 'executing', 'failed', 'idle', 'offline',
    ]);
    expect(Object.values(five.unitStatusCounts).reduce((sum, value) => sum + value, 0)).toBe(five.units.length);
    expect(Object.isFrozen(five.unitStatusCounts)).toBe(true);

    const empty = projectAtlasInstance(input());
    expect(empty.unitStatusCounts).toEqual({ idle: 0, executing: 0, failed: 0, completed: 0, offline: 0 });
    expect(Object.values(empty.unitStatusCounts).reduce((sum, value) => sum + value, 0)).toBe(0);

    // 同型多个要累加（不是只记「有没有」）；只认摘要上已判好的 status
    const weighted = countAtlasUnitStatuses([
      { id: 'i1', name: 'i1', status: 'idle', statusColor: 'gray', queuedTaskCount: 0 },
      { id: 'i2', name: 'i2', status: 'idle', statusColor: 'gray', queuedTaskCount: 2 },
      { id: 'e1', name: 'e1', status: 'executing', statusColor: 'green', queuedTaskCount: 0 },
    ]);
    expect(weighted).toEqual({ idle: 2, executing: 1, failed: 0, completed: 0, offline: 0 });
    expect(Object.isFrozen(weighted)).toBe(true);
    expect(countAtlasUnitStatuses([])).toEqual({ idle: 0, executing: 0, failed: 0, completed: 0, offline: 0 });
  });
});

describe('异常分项文案 atlasAnomalyLabels（task_223 / S4a）', () => {
  /** 手写一份**可变**的异常位（故意不冻结：要证明函数不改入参）。 */
  function flags(patch: Partial<AtlasInstanceSummary['anomalies']> = {}): AtlasInstanceSummary['anomalies'] {
    return { directoryMissing: false, serviceError: false, pendingApproval: false, ...patch };
  }
  /** 只带 Pick 的两个字段就能用（不需要完整摘要）。 */
  const labelsOf = (
    anomalies: AtlasInstanceSummary['anomalies'],
    directoryMissing = anomalies.directoryMissing,
  ): readonly string[] => atlasAnomalyLabels({ anomalies, directoryMissing });

  it('三项同真 ⇒ 三条按序：目录丢失 → 服务异常 → 待审批（摘要来自真实的 projectAtlasInstance）；结果冻结', () => {
    const summary = projectAtlasInstance(input({
      directoryMissing: true,
      serviceError: true,
      entities: {
        units: [],
        tasks: [task({ id: 'a_1', status: 'awaiting_approval', endedAt: null })],
        sessions: [],
      },
    }));
    expect(summary.anomalies).toEqual({ directoryMissing: true, serviceError: true, pendingApproval: true });
    expect(summary.hasAnomaly).toBe(true);

    const labels = atlasAnomalyLabels(summary);
    expect(labels).toEqual(['目录丢失', '服务异常', '待审批']);
    expect(Object.isFrozen(labels)).toBe(true);
  });

  it('全假 ⇒ [] 且冻结', () => {
    const summary = projectAtlasInstance(input());
    expect(summary.hasAnomaly).toBe(false);

    const labels = atlasAnomalyLabels(summary);
    expect(labels).toEqual([]);
    expect(Object.isFrozen(labels)).toBe(true);
  });

  it('只缺目录 ⇒ 只有「目录丢失」（服务异常 / 待审批不占位）；显式探测与注册表 missing 快照都落成这一条', () => {
    // 实时路径探测结果
    expect(atlasAnomalyLabels(projectAtlasInstance(input({ directoryMissing: true })))).toEqual(['目录丢失']);
    // 注册表里的 missing 快照（没传显式探测时的回落）
    expect(atlasAnomalyLabels(projectAtlasInstance(input({ instance: instance({ missing: true }) })))).toEqual(['目录丢失']);
    expect(labelsOf(flags({ directoryMissing: true }), true)).toEqual(['目录丢失']);
  });

  it('单项 / 双项也按固定顺序，不随哪几位为真而变', () => {
    expect(labelsOf(flags({ serviceError: true }))).toEqual(['服务异常']);
    expect(labelsOf(flags({ pendingApproval: true }))).toEqual(['待审批']);
    expect(labelsOf(flags({ pendingApproval: true, serviceError: true }))).toEqual(['服务异常', '待审批']);
    expect(labelsOf(flags({ directoryMissing: true, pendingApproval: true }), true)).toEqual(['目录丢失', '待审批']);
  });

  it('只认严格的 === true：缺省 / 真值但不是布尔 true 的脏位都不算异常（不拿真值判断把脏数据写成「异常」）', () => {
    // 真值、但不是布尔 true —— 真值判断会把它们写成异常
    expect(labelsOf(flags({ serviceError: 1 as unknown as boolean }))).toEqual([]);
    expect(labelsOf(flags({ pendingApproval: 'true' as unknown as boolean }))).toEqual([]);
    expect(labelsOf(flags(), 1 as unknown as boolean)).toEqual([]);
    // 缺省位
    expect(labelsOf(flags({ serviceError: undefined as unknown as boolean }))).toEqual([]);
  });

  it('纯函数：入参没有被改（深比较调用前后相等）', () => {
    const summary = { anomalies: flags({ serviceError: true }), directoryMissing: true };
    const before = JSON.parse(JSON.stringify(summary));
    // 夹具是可变对象 —— 入参本身没被冻结，「函数没去改它」才证明得了
    expect(Object.isFrozen(summary)).toBe(false);
    expect(Object.isFrozen(summary.anomalies)).toBe(false);

    const labels = atlasAnomalyLabels(summary);

    expect(labels).toEqual(['目录丢失', '服务异常']);
    expect(summary).toEqual(before);
    expect(Object.isFrozen(summary)).toBe(false);
    expect(Object.isFrozen(summary.anomalies)).toBe(false);
  });
});

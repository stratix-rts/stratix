/**
 * 单测：**依赖接力光路的纯投影**（world/objects/dependency-flow.ts，task_210_02 / M1②）。
 *
 * 覆盖（任务卡验收①②）：
 *   ① dependsOn 兄弟依赖边与父 decomposition.children 聚合边的 id / 方向 / 类型 / 状态全对 ——
 *      方向恒为「上游 → 下游」（前置 → 被阻塞方；child → parent）；
 *   ② 成功（上游 done）/ 失败断红（上游 cancelled 或其归属任务 failed/cancelled）/
 *      未完成灰化（blocked）/ 缺失（依赖 id 或 child 不在名册）四态各有回归，
 *      且缺失绝不按成功处理；
 *   ③ 坐标只来自真实区域：可画线段两端收进区域边界 + pad；缺失端坐标为 null（不猜位置）；
 *      名册外的 id（含未归属空地区域）不配当端点；
 *   ④ 防御与确定性：空输入空输出、自依赖/重复声明去重、循环依赖不炸、重复同步幂等、
 *      相位函数可复现。
 *
 * why 纯 node 直打：本文件零 Phaser 依赖，直接构造 MissionView / CharacterTask / MapRegion
 *   真实类型断言投影输出（不 mock、不读源码字符串）。
 *
 * @jest-environment node
 *
 * @since v3.3（task_210_02）
 */

import type { CharacterTask, MissionView } from '../../../core/types';
import {
  DEPENDENCY_FLOW_EDGE_PAD_PX,
  flowPhaseForId,
  flowSegmentBetween,
  projectDependencyFlows,
  regionAnchorOf,
} from '../dependency-flow';
import type { MapRegion } from '../task-building';

function makeRegion(
  id: string,
  centerX: number,
  centerY: number,
  width = 200,
  height = 120
): MapRegion {
  return {
    id,
    name: `区域 ${id}`,
    x: centerX - width / 2,
    y: centerY - height / 2,
    width,
    height,
    cleared: false,
    buildingCount: 0,
  };
}

function makeMission(input: {
  id: string;
  phase?: MissionView['phase'];
  dependsOn?: readonly string[];
  parentId?: string | null;
  decomposition?: MissionView['decomposition'];
}): MissionView {
  return {
    id: input.id,
    title: `任务 ${input.id}`,
    phase: input.phase ?? 'running',
    unitIds: [],
    createdAt: 1,
    ...(input.dependsOn ? { dependsOn: input.dependsOn } : {}),
    ...(input.parentId !== undefined ? { parentId: input.parentId } : {}),
    ...(input.decomposition ? { decomposition: input.decomposition } : {}),
  };
}

function makeTask(id: string, missionId: string | null, status: CharacterTask['status'] = 'running'): CharacterTask {
  return {
    id,
    characterId: `char-${id}`,
    prompt: `任务 ${id}`,
    status,
    createdAt: 1,
    startedAt: null,
    endedAt: null,
    output: '',
    ...(missionId !== null ? { missionId } : {}),
  };
}

describe('projectDependencyFlows：dependsOn 兄弟依赖边（方向 = 前置 → 被阻塞方）', () => {
  test('B dependsOn A ⇒ 恰好一条边 A → B，id/类型/端点全对', () => {
    const regions = [makeRegion('A', 100, 100), makeRegion('B', 500, 100)];
    const edges = projectDependencyFlows(
      [makeMission({ id: 'A', phase: 'done' }), makeMission({ id: 'B', dependsOn: ['A'] })],
      [],
      regions
    );

    expect(edges).toHaveLength(1);
    const edge = edges[0];
    expect(edge.id).toBe('dependency:A->B');
    expect(edge.kind).toBe('dependency');
    expect(edge.fromId).toBe('A'); // 前置在上游
    expect(edge.toId).toBe('B'); // 被阻塞方在下游
    expect(edge.from).toEqual({ x: 100, y: 100 }); // 真实区域中心，不是猜的
    expect(edge.to).toEqual({ x: 500, y: 100 });
    expect(edge.missingEnd).toBeNull();
    expect(edge.state).toBe('flowing'); // 上游 done ⇒ 成功接通
    expect(edge.segment).not.toBeNull();
  });

  test('无 dependsOn / 空数组 ⇒ 无边（空任务不画）', () => {
    expect(projectDependencyFlows([makeMission({ id: 'A' })], [], [makeRegion('A', 0, 0)])) //
      .toEqual([]);
    expect(
      projectDependencyFlows(
        [makeMission({ id: 'A', dependsOn: [] })],
        [],
        [makeRegion('A', 0, 0)]
      )
    ).toEqual([]);
    expect(projectDependencyFlows([], [], [])).toEqual([]);
  });

  test('防御：自依赖跳过、空 id 跳过、重复声明去重', () => {
    const edges = projectDependencyFlows(
      [
        makeMission({ id: 'A', phase: 'done' }),
        makeMission({ id: 'B', dependsOn: ['A', 'A', '', 'B'] }),
      ],
      [],
      [makeRegion('A', 0, 0), makeRegion('B', 300, 0)]
    );

    expect(edges).toHaveLength(1);
    expect(edges[0].id).toBe('dependency:A->B');
  });

  test('child 物化后的 dependsOn 是兄弟 DAG —— 画兄弟依赖边，不与父子包含混淆', () => {
    // 真实物化形状（packages/task-engine decomposition.ts）：父带 decomposition 记录，
    //   child 带 parentId 且 dependsOn 是兄弟 mission id。
    const parent = makeMission({
      id: 'P',
      phase: 'running',
      decomposition: {
        at: 1,
        children: [
          { key: 'k1', missionId: 'c1' },
          { key: 'k2', missionId: 'c2' },
        ],
      },
    });
    const c1 = makeMission({ id: 'c1', phase: 'done', parentId: 'P' });
    const c2 = makeMission({ id: 'c2', phase: 'running', dependsOn: ['c1'], parentId: 'P' });
    const regions = [
      makeRegion('P', 300, 300),
      makeRegion('c1', 100, 100),
      makeRegion('c2', 500, 100),
    ];
    const edges = projectDependencyFlows([parent, c1, c2], [], regions);

    const kinds = new Map(edges.map((edge) => [edge.id, edge]));
    // 兄弟依赖：c1 → c2（dependency，不是 aggregation）
    expect(kinds.get('dependency:c1->c2')).toMatchObject({
      kind: 'dependency',
      fromId: 'c1',
      toId: 'c2',
      state: 'flowing',
    });
    // 父子聚合：c1 → P、c2 → P（aggregation，不是 dependency）
    expect(kinds.get('aggregation:c1->P')).toMatchObject({ kind: 'aggregation', fromId: 'c1', toId: 'P' });
    expect(kinds.get('aggregation:c2->P')).toMatchObject({ kind: 'aggregation', fromId: 'c2', toId: 'P' });
    expect(edges).toHaveLength(3);
    // 依赖边在前、聚合边在后（确定性次序）
    expect(edges.map((edge) => edge.kind)).toEqual(['dependency', 'aggregation', 'aggregation']);
  });
});

describe('projectDependencyFlows：decomposition 聚合边（方向 = child → parent）', () => {
  test('父记录的每个 child 投影一条聚合边，端点为真实区域中心', () => {
    const parent = makeMission({
      id: 'P',
      decomposition: {
        at: 1,
        children: [
          { key: 'k1', missionId: 'c1' },
          { key: 'k2', missionId: 'c2' },
        ],
      },
    });
    const edges = projectDependencyFlows(
      [parent, makeMission({ id: 'c1' }), makeMission({ id: 'c2' })],
      [],
      [makeRegion('P', 0, 0), makeRegion('c1', 100, 0), makeRegion('c2', 200, 0)]
    );

    expect(edges.map((edge) => edge.id)).toEqual(['aggregation:c1->P', 'aggregation:c2->P']);
    expect(edges[0].from).toEqual({ x: 100, y: 0 });
    expect(edges[0].to).toEqual({ x: 0, y: 0 });
  });

  test('聚合边的上游是 child：child done ⇒ flowing（与父自身相位无关）', () => {
    const parent = makeMission({
      id: 'P',
      phase: 'running',
      decomposition: { at: 1, children: [{ key: 'k1', missionId: 'c1' }] },
    });
    const edges = projectDependencyFlows(
      [parent, makeMission({ id: 'c1', phase: 'done' })],
      [],
      [makeRegion('P', 0, 0), makeRegion('c1', 100, 0)]
    );
    expect(edges[0].state).toBe('flowing');

    // 反向对照：父 done、child 还在跑 ⇒ 聚合边不是成功（状态跟着上游 child 走）
    const doneParent = makeMission({
      id: 'P',
      phase: 'done',
      decomposition: { at: 1, children: [{ key: 'k1', missionId: 'c1' }] },
    });
    const edges2 = projectDependencyFlows(
      [doneParent, makeMission({ id: 'c1', phase: 'running' })],
      [],
      [makeRegion('P', 0, 0), makeRegion('c1', 100, 0)]
    );
    expect(edges2[0].state).toBe('blocked');
  });

  test('child missionId 不在名册（跨副本合法 child）⇒ missing，绝不按成功处理', () => {
    const parent = makeMission({
      id: 'P',
      decomposition: {
        at: 1,
        children: [
          { key: 'k1', missionId: 'c-here' },
          { key: 'k2', missionId: 'c-elsewhere' },
        ],
      },
    });
    const edges = projectDependencyFlows(
      [parent, makeMission({ id: 'c-here', phase: 'done' })],
      [],
      [makeRegion('P', 0, 0), makeRegion('c-here', 100, 0)]
    );

    const missing = edges.find((edge) => edge.id === 'aggregation:c-elsewhere->P');
    expect(missing).toMatchObject({
      kind: 'aggregation',
      state: 'missing',
      missingEnd: 'from',
      from: null, // 缺失端坐标为 null —— 不猜位置
      to: { x: 0, y: 0 }, // 已知端保留真实坐标（可审计）
      segment: null, // 缺失 ⇒ 无可画线段
    });
    // 在册的 child 不受影响
    expect(edges.find((edge) => edge.id === 'aggregation:c-here->P')?.state).toBe('flowing');
  });
});

describe('projectDependencyFlows：状态投影（表现投影，不另造业务门）', () => {
  const regions = [makeRegion('A', 100, 100), makeRegion('B', 500, 100)];

  test.each([
    ['done', 'flowing'],
    ['cancelled', 'broken'],
    ['running', 'blocked'],
    ['confirmed', 'blocked'],
    ['pending', 'blocked'],
    ['draft', 'blocked'],
  ] as const)('上游 phase=%s ⇒ 边状态 %s', (phase, expected) => {
    const edges = projectDependencyFlows(
      [makeMission({ id: 'A', phase }), makeMission({ id: 'B', dependsOn: ['A'] })],
      [],
      regions
    );
    expect(edges[0].state).toBe(expected);
  });

  test('上游归属角色任务 failed / cancelled ⇒ 断红（比相位更早可见）', () => {
    const base = (taskStatus: CharacterTask['status']): unknown =>
      projectDependencyFlows(
        [makeMission({ id: 'A', phase: 'running' }), makeMission({ id: 'B', dependsOn: ['A'] })],
        [makeTask('t1', 'A', taskStatus)],
        regions
      )[0].state;
    expect(base('failed')).toBe('broken');
    expect(base('cancelled')).toBe('broken');
    expect(base('running')).toBe('blocked');
    expect(base('queued')).toBe('blocked');
    expect(base('completed')).toBe('blocked'); // 任务全成但父相位未翻 ⇒ 仍按未完成灰化
  });

  test('失败只看**上游**归属的任务：下游自己的失败不把上游边断红', () => {
    const edges = projectDependencyFlows(
      [
        makeMission({ id: 'A', phase: 'done' }),
        makeMission({ id: 'B', dependsOn: ['A'] }),
      ],
      [makeTask('t1', 'B', 'failed')],
      regions
    );
    expect(edges[0].state).toBe('flowing');
  });

  test('没挂 mission 的自由任务不参与任何边的状态判定', () => {
    const edges = projectDependencyFlows(
      [makeMission({ id: 'A', phase: 'running' }), makeMission({ id: 'B', dependsOn: ['A'] })],
      [makeTask('t1', null, 'failed'), makeTask('t2', 'B', 'failed')],
      regions
    );
    // 上游 running 本就未完成 ⇒ 灰化；t1 自由失败不把边断红，t2 是下游的失败也不波及上游
    expect(edges[0].state).toBe('blocked');
  });
});

describe('projectDependencyFlows：坐标与缺失（不猜位置）', () => {
  test('依赖 id 不在名册 ⇒ missing：缺失端 null、已知端真实坐标、segment null', () => {
    const edges = projectDependencyFlows(
      [makeMission({ id: 'B', dependsOn: ['ghost'] })],
      [],
      [makeRegion('B', 500, 100)]
    );

    expect(edges).toHaveLength(1);
    expect(edges[0]).toMatchObject({
      id: 'dependency:ghost->B',
      state: 'missing',
      missingEnd: 'from',
      from: null,
      to: { x: 500, y: 100 },
      segment: null,
    });
  });

  test('名册外的区域（如未归属空地）不配当端点 —— 锚点只打名册 mission', () => {
    const free = 'stratix:region:unassigned';
    const edges = projectDependencyFlows(
      [makeMission({ id: 'B', dependsOn: [free] })],
      [],
      [makeRegion(free, 0, 0), makeRegion('B', 500, 100)]
    );
    expect(edges[0].state).toBe('missing');
    expect(edges[0].from).toBeNull();
  });

  test('名册 mission 缺区域（契约失配的防御）⇒ 按坐标缺失处理，不猜坐标', () => {
    const edges = projectDependencyFlows(
      [
        makeMission({ id: 'A', phase: 'done' }),
        makeMission({ id: 'B', dependsOn: ['A'] }),
      ],
      [],
      [makeRegion('B', 500, 100)] // A 没有区域
    );
    expect(edges[0].state).toBe('missing');
    expect(edges[0].missingEnd).toBe('from');
    expect(edges[0].from).toBeNull();
    expect(edges[0].segment).toBeNull();
  });

  test('两端都缺失 ⇒ missing + missingEnd both + 双端坐标 null（渲染层无处可画）', () => {
    const edges = projectDependencyFlows(
      [makeMission({ id: 'B', dependsOn: ['ghost'] })],
      [],
      [] // B 也没区域
    );
    expect(edges[0]).toMatchObject({ state: 'missing', missingEnd: 'both', from: null, to: null });
  });
});

describe('flowSegmentBetween：线段几何（两端收进区域边界 + pad）', () => {
  test('水平相邻区域：精确解 —— 出发点 = 出源矩形边界 + pad，到达点 = 入目标矩形边界 - pad', () => {
    const a = regionAnchorOf(makeRegion('A', 100, 100)); // 半宽 100 半高 60
    const b = regionAnchorOf(makeRegion('B', 500, 100));
    const segment = flowSegmentBetween(a, b, DEPENDENCY_FLOW_EDGE_PAD_PX);
    // 水平线从左右边界出/入（dy=0 ⇒ 只看半宽）：出边参数 100/400=0.25，pad=10/400=0.025
    //   ⇒ t0=0.275 ⇒ x = 100 + 400×0.275 = 210
    expect(segment.from.x).toBeCloseTo(210, 6);
    expect(segment.from.y).toBe(100);
    // t1 = 1 - 0.25 - 0.025 = 0.725 ⇒ x = 100 + 400×0.725 = 390
    expect(segment.to.x).toBeCloseTo(390, 6);
    expect(segment.to.y).toBe(100);
  });

  test('区域重叠（防御）：两端钳到半程，恒不倒退', () => {
    const a = regionAnchorOf(makeRegion('A', 100, 100, 400, 200));
    const b = regionAnchorOf(makeRegion('B', 140, 100, 400, 200));
    const segment = flowSegmentBetween(a, b, DEPENDENCY_FLOW_EDGE_PAD_PX);
    expect(segment.from.x).toBeLessThanOrEqual(segment.to.x);
    expect(segment.from.x).toBeGreaterThanOrEqual(a.centerX - 1);
    expect(segment.to.x).toBeLessThanOrEqual(b.centerX + 1);
  });

  test('完全重叠（防御）：退化为零长线段且不抛错', () => {
    const a = regionAnchorOf(makeRegion('A', 100, 100));
    const segment = flowSegmentBetween(a, { ...a, id: 'B' }, DEPENDENCY_FLOW_EDGE_PAD_PX);
    expect(segment.from).toEqual({ x: 100, y: 100 });
    expect(segment.to).toEqual({ x: 100, y: 100 });
  });

  test('投影边携带的 segment 与纯函数直接算的一致（同一口径）', () => {
    const regions = [makeRegion('A', 100, 100), makeRegion('B', 500, 100)];
    const edges = projectDependencyFlows(
      [makeMission({ id: 'A', phase: 'done' }), makeMission({ id: 'B', dependsOn: ['A'] })],
      [],
      regions
    );
    expect(edges[0].segment).toEqual(
      flowSegmentBetween(regionAnchorOf(regions[0]), regionAnchorOf(regions[1]), DEPENDENCY_FLOW_EDGE_PAD_PX)
    );
  });
});

describe('确定性与防御', () => {
  test('循环依赖：两条边都投影，不炸、不无限循环', () => {
    const edges = projectDependencyFlows(
      [
        makeMission({ id: 'A', dependsOn: ['B'] }),
        makeMission({ id: 'B', dependsOn: ['A'] }),
      ],
      [],
      [makeRegion('A', 0, 0), makeRegion('B', 300, 0)]
    );
    expect(edges.map((edge) => edge.id).sort()).toEqual(['dependency:A->B', 'dependency:B->A']);
  });

  test('名册里重复的 mission 条目去重（先到者赢），边只出一份', () => {
    const edges = projectDependencyFlows(
      [
        makeMission({ id: 'A', phase: 'running' }),
        makeMission({ id: 'A', phase: 'done' }), // 重复条目：被忽略
        makeMission({ id: 'B', dependsOn: ['A'] }),
      ],
      [],
      [makeRegion('A', 0, 0), makeRegion('B', 300, 0)]
    );
    expect(edges).toHaveLength(1);
    expect(edges[0].state).toBe('blocked'); // 先到的 running 生效，不是后到的 done
  });

  test('重复调用（重复同步）结果幂等', () => {
    const missions = [
      makeMission({ id: 'A', phase: 'done' }),
      makeMission({ id: 'B', dependsOn: ['A'] }),
    ];
    const regions = [makeRegion('A', 0, 0), makeRegion('B', 300, 0)];
    const first = projectDependencyFlows(missions, [], regions);
    const second = projectDependencyFlows(missions, [], regions);
    expect(second).toEqual(first);
  });

  test('flowPhaseForId：同 id 恒定、相位 ∈ [0, period)、不同 id 至少两档', () => {
    expect(flowPhaseForId('dependency:A->B', 1320)).toBe(flowPhaseForId('dependency:A->B', 1320));
    for (const id of ['a', 'b', 'dependency:c->d', 'aggregation:e->f']) {
      const phase = flowPhaseForId(id, 1320);
      expect(phase).toBeGreaterThanOrEqual(0);
      expect(phase).toBeLessThan(1320);
    }
    const phases = new Set(['x', 'y', 'z', 'w'].map((id) => flowPhaseForId(id, 1320)));
    expect(phases.size).toBeGreaterThan(1);
  });
});

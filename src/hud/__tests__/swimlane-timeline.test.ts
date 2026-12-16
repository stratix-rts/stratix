/**
 * 泳道时序映射（第二刀）：时序网格 + 依赖边几何 + 图例/归属标注。
 *
 * 守的纪律（docs/PRODUCT-task-cards.md §5）：
 *   1. **列 = 依赖步序、行 = 泳道**：同一条依赖链上的段落在同一水平轴上（左→右）；
 *   2. **依赖边几何**是纯函数：连线从上游卡右缘出发、箭头尖贴住下游卡左缘（不糊）；
 *   3. **色彩语义**有图例（失败红 / 阻断黄 / 进行蓝 / 完成绿 / 待完成灰），一处定义；
 *   4. **归属标注**：非主产出泳道里的段（独立集成工作区 / 消费段）标明属于哪组编排；
 *   5. **上游写标题**（R1）：卡面不写裸 taskId。
 *
 * @jest-environment jsdom
 */

import type { TaskResultEnvelope } from '../../app/services/task-result';
import type { WorldState } from '../../core/types';

import {
  resolveSwimlane,
  SWIMLANE_LEGEND,
} from '../panels/swimlane-catalog';
import {
  resolveSwimlaneTimeline,
  swimlaneEdgeGeometry,
  timelineCellOf,
} from '../panels/swimlane-timeline';
import {
  mountSwimlane,
  SWIMLANE_TAG,
  type SwimlaneDeps,
} from '../panels/swimlane';

function envelope(
  taskId: string,
  status: TaskResultEnvelope['status'],
  patch: Partial<TaskResultEnvelope> = {},
): TaskResultEnvelope {
  return {
    taskId,
    characterId: 'ch_neo',
    instanceId: 'wsp_alpha',
    driver: 'ui-test',
    status,
    failureCode: status === 'failed' ? 'task_failed' : null,
    workspace: {
      path: `/tmp/${taskId}`,
      branch: `stratix/${taskId}`,
      baseCommit: 'a'.repeat(40),
      headCommit: status === 'completed' ? 'b'.repeat(40) : null,
      wipCommit: null,
    },
    changes: { files: [{ path: 'src/a.ts', added: 12, removed: 3 }], untracked: [] },
    verification: {
      command: 'npm run test -- --coverage --reporter=verbose --runInBand',
      exitCode: 0, passed: 4, failed: 0, skipped: null,
      logPath: `/tmp/${taskId}/test.log`,
    },
    artifacts: {
      reportPath: `/tmp/${taskId}/report.md`,
      rescueDir: `/tmp/${taskId}/rescue`,
      diffPath: `/tmp/${taskId}/workspace.diff`,
      sessionLogPath: `/tmp/${taskId}/session.log`,
    },
    dependsOn: [],
    blockedBy: null,
    segments: [],
    ...patch,
  };
}

function segment(
  taskId: string,
  status: string,
  patch: Partial<NonNullable<TaskResultEnvelope['segments']>[number]> = {},
): NonNullable<TaskResultEnvelope['segments']>[number] {
  return {
    source: 'joint_debug',
    requestId: 'orch_1',
    segmentId: `seg_${taskId}`,
    instanceId: 'wsp_alpha',
    characterId: 'ch_neo',
    taskId,
    status,
    summary: `段 ${taskId}`,
    dependsOnTaskId: null,
    ...patch,
  };
}

function stateOf(): WorldState {
  return {
    units: [{ id: 'u-neo', characterId: 'ch_neo', name: 'Neo', status: 'idle', missionId: null, power: 1 }],
    missions: [],
    selection: { unitIds: [], previewUnitIds: [], revision: 0 },
    characters: [
      { id: 'ch_neo', name: 'Neo', persona: '', level: 1, experience: 0 },
      { id: 'ch_trinity', name: 'Trinity', persona: '', level: 1, experience: 0 },
    ],
    notices: [], links: [], messages: [], tasks: [],
    projects: [
      { id: 'spx_alpha', name: 'Alpha', description: '', formatVersion: 1 },
      { id: 'spx_gamma', name: 'Integration', description: '', formatVersion: 1 },
    ],
    projectInstances: [
      {
        instanceId: 'wsp_alpha', projectId: 'spx_alpha', path: '/tmp/alpha', title: 'A 项目',
        lastOpenedAt: 1, pinned: false, archived: false, status: 'active',
      },
      {
        instanceId: 'wsp_gamma', projectId: 'spx_gamma', path: '/tmp/gamma', title: '独立集成工作区',
        lastOpenedAt: 1, pinned: false, archived: false, status: 'active',
      },
    ],
  };
}

/** 三段编排：A（产出）→ B（消费）→ C（独立集成工作区）。 */
function threeSegments(): TaskResultEnvelope[] {
  return [
    envelope('task_a', 'completed', {
      instanceId: 'wsp_alpha',
      segments: [segment('task_a', 'completed', { instanceId: 'wsp_alpha' })],
    }),
    envelope('task_b', 'running', {
      instanceId: 'wsp_beta',
      characterId: 'ch_trinity',
      segments: [segment('task_b', 'running', {
        instanceId: 'wsp_beta', characterId: 'ch_trinity', dependsOnTaskId: 'task_a',
      })],
    }),
    envelope('task_c', 'queued', {
      instanceId: 'wsp_gamma',
      characterId: 'ch_trinity',
      segments: [segment('task_c', 'queued', {
        instanceId: 'wsp_gamma', characterId: 'ch_trinity', dependsOnTaskId: 'task_b',
      })],
    }),
  ];
}

describe('泳道时序映射（第二刀）', () => {
  test('例一 · 时序网格：列 = 依赖步序，行 = 泳道；每列至多一段', () => {
    const model = resolveSwimlane(threeSegments(), stateOf());
    expect(model.groups).toHaveLength(1);
    const group = model.groups[0];
    const timeline = resolveSwimlaneTimeline(group);

    // 三段 ⇒ 三列（横向时序轴），三条泳道（纵向）。
    expect(timeline.columnCount).toBe(3);
    expect(timeline.rowCount).toBe(3);
    expect(timeline.axisLabels).toEqual(['步骤 1', '步骤 2', '步骤 3']);

    // 依赖链上的段按拓扑序左→右：a 在第 1 列，c 在第 3 列。
    expect(timelineCellOf(timeline, 'task_a')?.columnIndex).toBe(0);
    expect(timelineCellOf(timeline, 'task_b')?.columnIndex).toBe(1);
    expect(timelineCellOf(timeline, 'task_c')?.columnIndex).toBe(2);

    // 行 = 泳道：A 项目在上，独立集成工作区在下。
    expect(timelineCellOf(timeline, 'task_a')?.rowIndex).toBe(0);
    expect(timelineCellOf(timeline, 'task_c')?.rowIndex).toBe(2);

    // 每列至多一段（依赖图是链 ⇒ 列与段一一对应）。
    const columns = timeline.cells.map((cell) => cell.columnIndex);
    expect(new Set(columns).size).toBe(columns.length);
  });

  test('例二 · 时序网格是确定的：同一份数据两次映射结果一致', () => {
    const model = resolveSwimlane(threeSegments(), stateOf());
    const first = resolveSwimlaneTimeline(model.groups[0]);
    const second = resolveSwimlaneTimeline(model.groups[0]);
    expect(JSON.stringify(first)).toBe(JSON.stringify(second));
    // 到达序换了也不能改图（把信封数组倒过来再来一遍）。
    const reversed = resolveSwimlane([...threeSegments()].reverse(), stateOf());
    expect(JSON.stringify(resolveSwimlaneTimeline(reversed.groups[0])))
      .toBe(JSON.stringify(first));
  });

  test('例三 · 依赖边几何：从上游卡右缘出发，箭头尖贴住下游卡左缘', () => {
    // 上游卡在 x=[100,300]，下游卡在 x=[400,600]（列间距 100px）。
    const geometry = swimlaneEdgeGeometry(
      { left: 100, right: 300, top: 10, bottom: 90 },
      { left: 400, right: 600, top: 200, bottom: 280 },
    );
    // 起点 = 上游卡右缘中线。
    expect(geometry.path.startsWith('M 300 50')).toBe(true);
    // 竖直段落在列间空隙里（夹在 300 与 400 之间）⇒ 不横穿别人的卡面。
    const elbow = Number(geometry.path.match(/H (\d+)/)?.[1] ?? '0');
    expect(elbow).toBeGreaterThan(300);
    expect(elbow).toBeLessThan(400);
    // 终点贴住下游卡左缘（400），箭头尖就在那儿。
    expect(geometry.tipX).toBe(400);
    expect(geometry.tipY).toBe(240);
    expect(geometry.arrow.startsWith('400,240')).toBe(true);
    // 终点横段不超过箭头尖。
    expect(geometry.path.endsWith(`H ${geometry.path.match(/H (\d+)$/)?.[1] ?? ''}`)).toBe(true);
  });

  test('例四 · 归属标注：非主产出泳道的段标明归属编排组；上游写标题', () => {
    const model = resolveSwimlane(threeSegments(), stateOf());
    const group = model.groups[0];
    const byId = new Map(
      group.lanes.flatMap((lane) => lane.segments).map((segment) => [segment.taskId, segment]),
    );
    // 主产出泳道（A 项目）里的段不标归属（它就是产出方）。
    expect(byId.get('task_a')?.crossLane).toBe(false);
    // 消费段与独立集成工作区里的段要标归属。
    expect(byId.get('task_b')?.crossLane).toBe(true);
    expect(byId.get('task_c')?.crossLane).toBe(true);
    // 上游写标题而不是裸 id（R1）。
    expect(byId.get('task_b')?.dependsOnTitle).toBe('段 task_a');
    expect(byId.get('task_c')?.dependsOnTitle).toBe('段 task_b');
  });

  test('例五 · 色彩语义图例：五色各对应一个状态（失败红 / 阻断黄 / 进行蓝 / 完成绿 / 待完成灰）', () => {
    const states = SWIMLANE_LEGEND.map((item) => item.state);
    expect(states).toEqual(['failed', 'blocked', 'running', 'completed', 'queued']);
    expect(SWIMLANE_LEGEND.map((item) => item.token)).toEqual([
      '--srf-danger', '--srf-warn', '--srf-accent', '--srf-success', '--srf-border-strong',
    ]);
    // 图例不许有重复状态（重复 = 两处定义打架）。
    expect(new Set(states).size).toBe(states.length);
  });

  test('例六 · 视图：时序轴 / 图例 / 归属标注 / 折叠验证命令都在 DOM 里', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const deps: SwimlaneDeps = {
      port: {
        async list(view) {
          return { tasks: view === 'active' ? threeSegments() : [], nextCursor: null };
        },
      },
    };
    mountSwimlane(deps, host);
    const panel = host.querySelector(SWIMLANE_TAG) as HTMLElement & { setOpen(open: boolean): void };
    panel.setOpen(true);
    await new Promise((resolve) => { setTimeout(resolve, 0); });

    const root = panel.shadowRoot;
    expect(root).not.toBeNull();

    // 时序轴：列标签 + 每段的网格位置。
    const axis = Array.from(root?.querySelectorAll('[data-role="axis-cell"]') ?? []);
    expect(axis.map((cell) => cell.textContent)).toEqual(['步骤 1', '步骤 2', '步骤 3']);
    const segments = Array.from(root?.querySelectorAll('[data-segment]') ?? []);
    expect(segments.length).toBe(3);
    // 列号随依赖步序递增（style 里的 grid-column = 列号 + 2，第 1 列是泳道名列）。
    expect(segments[0]?.getAttribute('style')).toContain('grid-column: 2');
    expect(segments[2]?.getAttribute('style')).toContain('grid-column: 4');

    // 图例：五个语义色块。
    const legend = Array.from(root?.querySelectorAll('[data-legend]') ?? []);
    expect(legend.map((item) => item.getAttribute('data-legend')))
      .toEqual(['failed', 'blocked', 'running', 'completed', 'queued']);

    // 归属标注：独立集成工作区那段写明归属哪组编排。
    const attribution = root?.querySelector('[data-segment="task_c"] [data-role="group-attribution"]');
    expect(attribution?.textContent).toContain('归属编排组');
    expect(attribution?.textContent).toContain('段 task_a');

    // 验证命令：默认折叠（details 不带 open），展开层里是逐字命令。
    const command = root?.querySelector('[data-role="verify-command"]') as HTMLDetailsElement | null;
    expect(command).not.toBeNull();
    expect(command?.hasAttribute('open')).toBe(false);
    expect(command?.querySelector('code')?.textContent)
      .toBe('npm run test -- --coverage --reporter=verbose --runInBand');
    // 折叠摘要不超长（长串被折叠，不是硬塞进卡面）。
    expect((command?.querySelector('summary')?.textContent ?? '').length).toBeLessThan(45);

    document.body.innerHTML = '';
  });
});

/**
 * 泳道编排视图：纯投影验收（docs/PRODUCT-task-cards.md §5 · task_1797434559915_12）。
 *
 * 守的纪律：
 *   1. 泳道只画**多段编排**（有依赖边的连通分量）—— 单段任务不进泳道；
 *   2. 段的事实（改动 / 验证 / 交付）只从**该段自己的信封**读 —— 取不到就是「未记录」，
 *      不许拿别的段的数据充数（诚实镜头）；
 *   3. 上游失败 / 取消 ⇒ 下游标 blocked 并写明被谁挡住（阻断画在图上，不是事后解释）；
 *   4. 泳道口径可切（项目 / 角色），且同一输入必得同一输出（确定）。
 */

import type { TaskResultEnvelope } from '../../app/services/task-result';
import type { WorldState } from '../../core/types';

import {
  resolveSwimlane,
  SWIMLANE_STATE_LABELS,
  swimlaneStateOf,
  swimlaneTimeLabel,
  type SwimlaneSegmentState,
} from '../panels/swimlane-catalog';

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
      command: 'npm test', exitCode: 0, passed: 4, failed: 0, skipped: null,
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
      { id: 'spx_beta', name: 'Beta', description: '', formatVersion: 1 },
    ],
    projectInstances: [
      {
        instanceId: 'wsp_alpha', projectId: 'spx_alpha', path: '/tmp/alpha', title: 'Alpha 工作区',
        lastOpenedAt: 1, pinned: false, archived: false, status: 'active',
      },
      {
        instanceId: 'wsp_beta', projectId: 'spx_beta', path: '/tmp/beta', title: 'Beta 工作区',
        lastOpenedAt: 1, pinned: false, archived: false, status: 'active',
      },
    ],
  };
}

function segmentOf(
  model: ReturnType<typeof resolveSwimlane>,
  taskId: string,
): { state: SwimlaneSegmentState; laneLabel: string; blockedReason: string | null; verificationLabel: string; changesLabel: string; deliveryLabel: string; title: string } | null {
  for (const group of model.groups) {
    for (const lane of group.lanes) {
      const found = lane.segments.find((item) => item.taskId === taskId);
      if (found) {
        return {
          state: found.state,
          laneLabel: lane.label,
          blockedReason: found.blockedReason,
          verificationLabel: found.verificationLabel,
          changesLabel: found.changesLabel,
          deliveryLabel: found.deliveryLabel,
          title: found.title,
        };
      }
    }
  }
  return null;
}

describe('泳道编排纯投影', () => {
  test('例一 · 多段编排：按项目切泳道，每段读自己那份信封的事实', () => {
    const results: TaskResultEnvelope[] = [
      envelope('task_a', 'completed', {
        instanceId: 'wsp_alpha',
        segments: [segment('task_a', 'completed', { instanceId: 'wsp_alpha' })],
      }),
      envelope('task_b', 'running', {
        instanceId: 'wsp_beta',
        characterId: 'ch_trinity',
        verification: { command: 'npm test', exitCode: null, passed: 2, failed: null, skipped: null, logPath: null },
        segments: [
          segment('task_b', 'running', {
            instanceId: 'wsp_beta',
            characterId: 'ch_trinity',
            dependsOnTaskId: 'task_a',
          }),
        ],
      }),
    ];
    const model = resolveSwimlane(results, stateOf());

    expect(model.empty).toBe(false);
    expect(model.groups).toHaveLength(1);
    const group = model.groups[0];
    expect(group.segmentCount).toBe(2);
    // 两个项目 ⇒ 两条泳道。
    expect(group.lanes.map((lane) => lane.label)).toEqual(['Alpha 工作区', 'Beta 工作区']);

    const a = segmentOf(model, 'task_a');
    const b = segmentOf(model, 'task_b');
    expect(a?.state).toBe('completed');
    expect(b?.state).toBe('running');
    // 事实来自各自信封：b 的验证计数是 2 passed，不是 a 的 4 passed。
    expect(a?.verificationLabel).toContain('4 passed');
    expect(b?.verificationLabel).toContain('2 passed');
    expect(a?.changesLabel).toBe('+12/-3');
    expect(a?.deliveryLabel).toContain('stratix/task_a');
    // 段间依赖有箭头。
    expect(group.edges.map((edge) => `${edge.fromTaskId}->${edge.toTaskId}`)).toEqual(['task_a->task_b']);
  });

  test('例二 · 上游失败：下游标阻断并写明被谁挡住（阻断画在图上）', () => {
    const results: TaskResultEnvelope[] = [
      envelope('task_a', 'failed', {
        segments: [segment('task_a', 'failed')],
      }),
      envelope('task_b', 'queued', {
        segments: [segment('task_b', 'queued', { dependsOnTaskId: 'task_a' })],
      }),
    ];
    const model = resolveSwimlane(results, stateOf());

    const a = segmentOf(model, 'task_a');
    const b = segmentOf(model, 'task_b');
    expect(a?.state).toBe('failed');
    // 下游不是「自己也失败」，是被挡住。
    expect(b?.state).toBe('blocked');
    expect(b?.blockedReason).toContain('task_a');
    expect(model.blockedSegments).toBe(1);
    // 阻断原因同时挂在依赖边上（箭头旁标等待原因）。
    const group = model.groups[0];
    expect(group.edges[0]?.reason).toContain('task_a');
    expect(group.state).toBe('failed');
  });

  test('例三 · 工序链（信封 dependsOn，无 segments）也成组并画边', () => {
    const results: TaskResultEnvelope[] = [
      envelope('task_a', 'completed'),
      envelope('task_b', 'running', { dependsOn: ['task_a'] }),
    ];
    const model = resolveSwimlane(results, stateOf());

    expect(model.groups).toHaveLength(1);
    expect(model.groups[0].segmentCount).toBe(2);
    expect(model.groups[0].edges.map((edge) => edge.fromTaskId)).toEqual(['task_a']);
    expect(segmentOf(model, 'task_b')?.state).toBe('running');
  });

  test('例四 · 诚实边界：单段任务不进泳道；证据取不到写「证据未取回」而不是「未运行」', () => {
    const solo = resolveSwimlane([envelope('task_solo', 'running')], stateOf());
    expect(solo.empty).toBe(true);
    expect(solo.groups).toHaveLength(0);

    // 段在信封里，但**该段自己的信封没取到**（这一批结果里没有它）⇒ 标签是「未记录 / 证据未取回」。
    const results: TaskResultEnvelope[] = [
      envelope('task_a', 'completed', {
        segments: [
          segment('task_a', 'completed'),
          segment('task_c', 'queued', { dependsOnTaskId: 'task_a' }),
        ],
      }),
    ];
    const model = resolveSwimlane(results, stateOf());
    const c = segmentOf(model, 'task_c');
    expect(c?.verificationLabel).toBe('证据未取回');
    expect(c?.changesLabel).toBe('未记录');
    expect(c?.deliveryLabel).toBe('未记录');
    // 段自身的状态仍来自段摘要（不是凭空 unknown）。
    expect(c?.state).toBe('queued');
  });

  test('例五 · 泳道口径可切：项目 ↔ 角色', () => {
    const results: TaskResultEnvelope[] = [
      envelope('task_a', 'completed', {
        instanceId: 'wsp_alpha', characterId: 'ch_neo',
        segments: [segment('task_a', 'completed', { instanceId: 'wsp_alpha', characterId: 'ch_neo' })],
      }),
      envelope('task_b', 'running', {
        instanceId: 'wsp_beta', characterId: 'ch_trinity',
        segments: [segment('task_b', 'running', {
          instanceId: 'wsp_beta', characterId: 'ch_trinity', dependsOnTaskId: 'task_a',
        })],
      }),
    ];
    const byProject = resolveSwimlane(results, stateOf(), { laneMode: 'project' });
    const byAgent = resolveSwimlane(results, stateOf(), { laneMode: 'agent' });
    expect(byProject.groups[0].lanes.map((lane) => lane.label)).toEqual(['Alpha 工作区', 'Beta 工作区']);
    expect(byAgent.groups[0].lanes.map((lane) => lane.label)).toEqual(['Neo', 'Trinity']);
    expect(byAgent.laneMode).toBe('agent');
  });

  test('例六 · 确定性：同一输入必得同一输出（组序与段序稳定）', () => {
    const results: TaskResultEnvelope[] = [
      envelope('task_a', 'completed', { segments: [segment('task_a', 'completed')] }),
      envelope('task_b', 'running', {
        segments: [segment('task_b', 'running', { dependsOnTaskId: 'task_a' })],
      }),
    ];
    const first = resolveSwimlane(results, stateOf());
    const second = resolveSwimlane(results, stateOf());
    expect(JSON.stringify(first)).toBe(JSON.stringify(second));
    // 上游在前（拓扑序），不是信封数组序的反面。
    const order = first.groups[0].lanes.flatMap((lane) => lane.segments).map((item) => item.taskId);
    expect(order).toEqual(['task_a', 'task_b']);
  });

  test('例七 · 到达序不影响呈现：换个取数批次，组标题与泳道次序不变', () => {
    // 三段编排：A（完成）→ B（进行中）→ C（待完成）。
    const build = (): TaskResultEnvelope[] => [
      envelope('task_a', 'completed', { segments: [segment('task_a', 'completed')] }),
      envelope('task_b', 'running', {
        segments: [segment('task_b', 'running', { dependsOnTaskId: 'task_a' })],
      }),
      envelope('task_c', 'queued', {
        segments: [segment('task_c', 'queued', { dependsOnTaskId: 'task_b' })],
      }),
    ];
    // 到达序 A/B/C（批量视图按 active → done → failed 分批到，先到的是 B）。
    const first = resolveSwimlane(build(), stateOf());
    // 到达序 C/B/A（另一种批次）。
    const second = resolveSwimlane([...build()].reverse(), stateOf());
    expect(first.groups[0].title).toBe('段 task_a');
    expect(second.groups[0].title).toBe('段 task_a');
    expect(first.groups[0].lanes.map((lane) => lane.label)).toEqual(second.groups[0].lanes.map((lane) => lane.label));
  });

  test('相位归一：只认 core 的六相位，其余 unknown（不猜）', () => {
    expect(swimlaneStateOf('queued')).toBe('queued');
    expect(swimlaneStateOf('running')).toBe('running');
    expect(swimlaneStateOf('awaiting_approval')).toBe('awaiting_approval');
    expect(swimlaneStateOf('completed')).toBe('completed');
    expect(swimlaneStateOf('failed')).toBe('failed');
    expect(swimlaneStateOf('cancelled')).toBe('cancelled');
    expect(swimlaneStateOf('blocked')).toBe('unknown');
    expect(swimlaneStateOf(null)).toBe('unknown');
    expect(SWIMLANE_STATE_LABELS.unknown).toBe('状态未记录');
    expect(swimlaneTimeLabel(null)).toBe('未记录');
  });
});

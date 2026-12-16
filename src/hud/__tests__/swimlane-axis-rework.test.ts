/**
 * 泳道第三刀：**列头段名** + **返修入口**（mission_1797440648643_17）。
 *
 * 守的纪律（reports/ui-ab/2026-12-17-swimlane-v2/verdict.md §5 的 N3 + 镜头 19）：
 *   1. **列头写段名**：时序轴每列头标出该列段的标题（列 = 步序 = 一段 ⇒ 一一对应）；
 *   2. **长名截断但逐字可取**：显示位截断（列宽有界），逐字全文在悬停 title / 展开层里；
 *   3. **返修入口下沉到段卡**：阻断 / 失败段卡上有一个显式「去返修」动作，
 *      指向**该返修的那条任务**（失败段=本段；阻断段=挡住它的上游）；
 *   4. **只读既有投影**：返修目标是从既有信封推出来的，不新增第二份状态源；
 *   5. **找不到就如实说找不到**：看板快照里没有那条任务时，泳道不假装跳过去了。
 *
 * @jest-environment jsdom
 */

import type { TaskResultEnvelope } from '../../app/services/task-result';
import type { WorldState } from '../../core/types';

import { resolveSwimlane } from '../panels/swimlane-catalog';
import {
  resolveSwimlaneTimeline,
  SWIMLANE_AXIS_TITLE_MAX,
  truncateAxisTitle,
} from '../panels/swimlane-timeline';
import {
  mountSwimlane,
  SWIMLANE_REWORK_EVENT,
  SWIMLANE_TAG,
  type SwimlaneDeps,
} from '../panels/swimlane';
import { mountTaskBoard, TASK_BOARD_TAG } from '../panels/task-board';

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
    failureCode: status === 'failed' ? 'verification_failed' : null,
    workspace: {
      path: `/tmp/${taskId}`,
      branch: `stratix/${taskId}`,
      baseCommit: 'a'.repeat(40),
      headCommit: status === 'completed' ? 'b'.repeat(40) : null,
      wipCommit: null,
    },
    changes: { files: [{ path: 'src/a.ts', added: 12, removed: 3 }], untracked: [] },
    verification: {
      command: 'npm run test', exitCode: 0, passed: 4, failed: 0, skipped: null,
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
  summary: string,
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
    summary,
    dependsOnTaskId: null,
    ...patch,
  };
}

function stateOf(): WorldState {
  return {
    units: [{ id: 'u-neo', characterId: 'ch_neo', name: 'Neo', status: 'idle', missionId: null, power: 1 }],
    missions: [],
    selection: { unitIds: [], previewUnitIds: [], revision: 0 },
    characters: [{ id: 'ch_neo', name: 'Neo', persona: '', level: 1, experience: 0 }],
    notices: [], links: [], messages: [], tasks: [],
    projects: [{ id: 'spx_alpha', name: 'Alpha', description: '', formatVersion: 1 }],
    projectInstances: [
      {
        instanceId: 'wsp_alpha', projectId: 'spx_alpha', path: '/tmp/alpha', title: 'A 项目',
        lastOpenedAt: 1, pinned: false, archived: false, status: 'active',
      },
    ],
  };
}

/** 编排一：成功链（一段长标题 ⇒ 列头截断）。编排二：上游失败 ⇒ 下游阻断。 */
const LONG_TITLE = '跨项目冒烟与契约一致性回归验证（含集成工作区全量回归）';

function envelopes(): TaskResultEnvelope[] {
  return [
    envelope('task_ok', 'completed', {
      segments: [segment('task_ok', 'completed', LONG_TITLE)],
    }),
    envelope('task_next', 'running', {
      segments: [segment('task_next', 'running', '按契约改调用方', { dependsOnTaskId: 'task_ok' })],
    }),
    envelope('task_broken', 'failed', {
      segments: [segment('task_broken', 'failed', '依赖修复')],
    }),
    envelope('task_blocked', 'queued', {
      segments: [segment('task_blocked', 'queued', '下游返修', { dependsOnTaskId: 'task_broken' })],
    }),
  ];
}

function swimlanePort(tasks: TaskResultEnvelope[]): SwimlaneDeps['port'] {
  return {
    async list(view) {
      if (view === 'done') return { tasks: tasks.filter((item) => item.status === 'completed'), nextCursor: null };
      if (view === 'failed') return { tasks: tasks.filter((item) => item.status === 'failed'), nextCursor: null };
      return {
        tasks: tasks.filter((item) => item.status !== 'completed' && item.status !== 'failed'),
        nextCursor: null,
      };
    },
  };
}

describe('泳道第三刀 · 列头段名 + 返修入口', () => {
  test('例一 · 列头写段名：每列头标出该列段的标题（列 = 步序 = 一段 ⇒ 一一对应）', () => {
    const model = resolveSwimlane(envelopes(), stateOf());
    const group = model.groups.find((item) => item.lanes.some((lane) =>
      lane.segments.some((segment) => segment.taskId === 'task_ok')));
    expect(group).toBeDefined();
    const timeline = resolveSwimlaneTimeline(group!);

    // 列数 = 段数；列头与列一一对应。
    expect(timeline.axis).toHaveLength(timeline.columnCount);
    expect(timeline.axis.map((entry) => entry.taskId)).toEqual(
      timeline.cells.map((cell) => cell.taskId),
    );
    // 列头标题 = 该列那一段的标题（逐字全文，不是 id）。
    const okEntry = timeline.axis.find((entry) => entry.taskId === 'task_ok');
    expect(okEntry?.title).toBe(LONG_TITLE);
    expect(okEntry?.label).toBe(`步骤 ${okEntry?.step}`);
    // 列头不许写裸 taskId（段标题取不到时才是 id）。
    for (const entry of timeline.axis) {
      expect(entry.title.length).toBeGreaterThan(0);
    }
  });

  test('例二 · 长名截断但逐字可取：显示位有界、全文一字不差', () => {
    // 截断函数：有界 + 带省略号；原文一字不少地保留在 axis.title 里。
    expect(truncateAxisTitle(LONG_TITLE).length).toBe(SWIMLANE_AXIS_TITLE_MAX);
    expect(truncateAxisTitle(LONG_TITLE).endsWith('…')).toBe(true);
    expect(truncateAxisTitle('短标题')).toBe('短标题');

    const model = resolveSwimlane(envelopes(), stateOf());
    const group = model.groups.find((item) => item.lanes.some((lane) =>
      lane.segments.some((segment) => segment.taskId === 'task_ok')));
    const timeline = resolveSwimlaneTimeline(group!);
    const entry = timeline.axis.find((item) => item.taskId === 'task_ok');
    expect(entry?.truncated).toBe(true);
    expect(entry?.displayTitle.length).toBeLessThanOrEqual(SWIMLANE_AXIS_TITLE_MAX);
    // 逐字全文：截断掉的那些字仍在 title 里一个字不少。
    expect(entry?.title).toBe(LONG_TITLE);
    expect(entry?.title.startsWith(entry!.displayTitle.slice(0, -1))).toBe(true);
  });

  test('例三 · 视图 DOM：列头段名在轴上，悬停 title 与展开层给逐字全文', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    mountSwimlane({ port: swimlanePort(envelopes()) }, host);
    const panel = host.querySelector(SWIMLANE_TAG) as HTMLElement & { setOpen(open: boolean): void };
    panel.setOpen(true);
    await new Promise((resolve) => { setTimeout(resolve, 0); });
    const root = panel.shadowRoot;

    const titleCells = Array.from(root?.querySelectorAll('[data-role="axis-title-cell"]') ?? []);
    expect(titleCells.length).toBeGreaterThan(0);
    const okCell = titleCells.find((cell) => cell.getAttribute('data-axis-segment') === 'task_ok');
    expect(okCell).toBeDefined();
    // 悬停 title = 逐字全文（一个字不少）。
    expect(okCell?.getAttribute('title')).toBe(LONG_TITLE);
    // 显示位是截断的（带省略号）。
    const shown = okCell?.querySelector('[data-role="axis-title"]')?.textContent ?? '';
    expect(shown.endsWith('…')).toBe(true);
    expect(shown.length).toBeLessThanOrEqual(SWIMLANE_AXIS_TITLE_MAX);
    // 展开层默认折叠，展开层里是逐字全文。
    const expand = okCell?.querySelector('[data-role="axis-expand"]') as HTMLDetailsElement | null;
    expect(expand).not.toBeNull();
    expect(expand?.hasAttribute('open')).toBe(false);
    expect(expand?.querySelector('[data-role="axis-full-title"]')?.textContent).toBe(LONG_TITLE);

    document.body.innerHTML = '';
  });

  test('例四 · 返修目标（投影层）：失败段返修自己，阻断段返修上游，好段没有入口', () => {
    const model = resolveSwimlane(envelopes(), stateOf());
    const byId = new Map(model.groups.flatMap((group) => group.lanes
      .flatMap((lane) => lane.segments)
      .map((segment) => [segment.taskId, segment])));

    // 失败段：坏的是自己 ⇒ 返修对象 = 本段。
    expect(byId.get('task_broken')?.state).toBe('failed');
    expect(byId.get('task_broken')?.reworkTaskId).toBe('task_broken');
    expect(byId.get('task_broken')?.reworkSelf).toBe(true);

    // 阻断段：本段没坏，是上游坏了 ⇒ 返修对象 = 上游那条失败段。
    expect(byId.get('task_blocked')?.state).toBe('blocked');
    expect(byId.get('task_blocked')?.reworkTaskId).toBe('task_broken');
    expect(byId.get('task_blocked')?.reworkSelf).toBe(false);

    // 正常段不挂返修入口（不制造没用的按钮）。
    expect(byId.get('task_ok')?.reworkTaskId).toBeNull();
    expect(byId.get('task_next')?.reworkTaskId).toBeNull();
  });

  test('例五 · 视图 DOM：失败 / 阻断段卡上有「去返修」，目标 id 写在卡面上', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    mountSwimlane({ port: swimlanePort(envelopes()) }, host);
    const panel = host.querySelector(SWIMLANE_TAG) as HTMLElement & { setOpen(open: boolean): void };
    panel.setOpen(true);
    await new Promise((resolve) => { setTimeout(resolve, 0); });
    const root = panel.shadowRoot;

    // 失败段：按钮 + 目标 id（可手抄）。
    const broken = root?.querySelector('[data-segment="task_broken"]');
    const brokenButton = broken?.querySelector('[data-role="rework-button"]') as HTMLButtonElement | null;
    expect(brokenButton?.textContent).toContain('去返修');
    expect(brokenButton?.getAttribute('data-task')).toBe('task_broken');
    expect(broken?.querySelector('[data-role="rework-target"]')?.textContent).toContain('task_broken');

    // 阻断段：目标指向上游（不是它自己）。
    const blocked = root?.querySelector('[data-segment="task_blocked"]');
    const blockedButton = blocked?.querySelector('[data-role="rework-button"]') as HTMLButtonElement | null;
    expect(blockedButton?.getAttribute('data-task')).toBe('task_broken');

    // 正常段没有这个入口。
    expect(root?.querySelector('[data-segment="task_ok"] [data-role="rework-button"]')).toBeNull();

    document.body.innerHTML = '';
  });

  test('例六 · 点「去返修」：看板定位到那条任务（同一批信封上没有第二份状态源）', async () => {
    const tasks = envelopes();
    const host = document.createElement('div');
    document.body.appendChild(host);

    // 看板与泳道读**同一批**信封（同一份投影）。
    mountTaskBoard({
      port: {
        ...swimlanePort(tasks)!,
        async get(taskId: string) {
          const found = tasks.find((item) => item.taskId === taskId);
          if (!found) throw new Error(`没有这条任务：${taskId}`);
          return found;
        },
        async readOutput() { return null; },
      },
      dispatch: () => {},
      subscribe: () => () => {},
    }, host);
    mountSwimlane({ port: swimlanePort(tasks) }, host);
    await new Promise((resolve) => { setTimeout(resolve, 0); });

    const board = host.querySelector(TASK_BOARD_TAG) as HTMLElement;
    const panel = host.querySelector(SWIMLANE_TAG) as HTMLElement & { setOpen(open: boolean): void };
    panel.setOpen(true);
    await new Promise((resolve) => { setTimeout(resolve, 0); });

    // 定位事件确实发出去了（泳道 → 看板，DOM 事件，不走 HudCommand）。
    const seen: string[] = [];
    document.addEventListener(SWIMLANE_REWORK_EVENT, (event) => {
      seen.push((event as CustomEvent<{ taskId?: string }>).detail?.taskId ?? '');
    });

    const button = panel.shadowRoot
      ?.querySelector('[data-segment="task_broken"] [data-role="rework-button"]') as HTMLButtonElement | null;
    expect(button).not.toBeNull();
    button?.click();
    await new Promise((resolve) => { setTimeout(resolve, 0); });

    expect(seen).toEqual(['task_broken']);
    // 看板把那张卡定位出来（高亮 + 展开）—— 位置落在看板那份既有快照上。
    const card = board.shadowRoot?.querySelector('[data-task-card="task_broken"]') as HTMLDetailsElement | null;
    expect(card?.getAttribute('data-focus')).toBe('1');
    expect(card?.hasAttribute('open')).toBe(true);

    document.body.innerHTML = '';
  });

  test('例七 · 看板快照里没有那条任务时：泳道如实说找不到（不假装跳转）', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    // 看板读的是**另一批**信封（没有 task_broken）⇒ 定位不到。
    mountTaskBoard({
      port: {
        async list() { return { tasks: [], nextCursor: null }; },
        async get(taskId: string) { throw new Error(`没有这条任务：${taskId}`); },
        async readOutput() { return null; },
      },
      dispatch: () => {},
      subscribe: () => () => {},
    }, host);
    mountSwimlane({ port: swimlanePort(envelopes()) }, host);
    await new Promise((resolve) => { setTimeout(resolve, 0); });

    const panel = host.querySelector(SWIMLANE_TAG) as HTMLElement & { setOpen(open: boolean): void };
    panel.setOpen(true);
    await new Promise((resolve) => { setTimeout(resolve, 0); });

    const button = panel.shadowRoot
      ?.querySelector('[data-segment="task_broken"] [data-role="rework-button"]') as HTMLButtonElement | null;
    button?.click();
    await new Promise((resolve) => { setTimeout(resolve, 0); });

    const result = panel.shadowRoot
      ?.querySelector('[data-segment="task_broken"] [data-role="rework-result"]')?.textContent ?? '';
    expect(result).toContain('不在看板当前快照');
    // 泳道不自己收起（没跳过去，就没有「跳过去了」的姿态）。
    expect(panel.getAttribute('open')).not.toBeNull();

    document.body.innerHTML = '';
  });
});

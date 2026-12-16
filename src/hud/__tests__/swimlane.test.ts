/**
 * 泳道编排视图：组件验收（task_1797434559915_12 · docs/PRODUCT-task-cards.md §5/§7）。
 *
 * 守的纪律：
 *   1. 泳道是**独立视图**：默认收起，看板头栏的『编排』按钮（DOM 事件）才打开 ——
 *      不挤占主界面常驻区（§7）；
 *   2. 卡片正面一眼可读：状态 / 改动 / 验证 / 交付 四个事实位都在；
 *   3. 阻断画在图上：段上写明「依赖阻断：被谁挡住」；
 *   4. 断开组件即退订（不留监听器）。
 *
 * @jest-environment jsdom
 */

import type { TaskResultEnvelope } from '../../app/services/task-result';

import {
  mountSwimlane,
  SWIMLANE_TAG,
  SWIMLANE_TOGGLE_EVENT,
  type SwimlaneDeps,
  type SwimlaneElement,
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
  dependsOnTaskId: string | null = null,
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
    dependsOnTaskId,
  };
}

const MULTI_SEGMENT: TaskResultEnvelope[] = [
  envelope('task_a', 'completed', { segments: [segment('task_a', 'completed')] }),
  envelope('task_b', 'queued', {
    segments: [segment('task_b', 'queued', 'task_a')],
  }),
];

function host(): HTMLElement {
  const element = document.createElement('div');
  document.body.appendChild(element);
  return element;
}

function depsFor(results: readonly TaskResultEnvelope[]): SwimlaneDeps {
  return {
    port: {
      async list(view) {
        if (view === 'active') return { tasks: results, nextCursor: null };
        return { tasks: [], nextCursor: null };
      },
    },
  };
}

describe('泳道编排视图组件', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  test('默认收起：主屏不因为泳道多占位', () => {
    const element = host();
    mountSwimlane(depsFor(MULTI_SEGMENT), element);
    const panel = element.querySelector(SWIMLANE_TAG);
    expect(panel).not.toBeNull();
    expect(panel?.hasAttribute('open')).toBe(false);
  });

  test('编排按钮 ⇒ 打开泳道：泳道分组 + 每段四个事实位', async () => {
    const element = host();
    mountSwimlane(depsFor(MULTI_SEGMENT), element);
    const panel = element.querySelector(SWIMLANE_TAG) as SwimlaneElement;

    document.dispatchEvent(new CustomEvent(SWIMLANE_TOGGLE_EVENT, { bubbles: true }));
    expect(panel.hasAttribute('open')).toBe(true);
    await new Promise((resolve) => { setTimeout(resolve, 0); });

    const root = panel.shadowRoot;
    expect(root).not.toBeNull();
    const groups = root?.querySelectorAll('[data-role="group-title"]') ?? [];
    expect(groups.length).toBe(1);
    const lanes = root?.querySelectorAll('[data-role="lane-label"]') ?? [];
    expect(lanes.length).toBe(1);
    expect(lanes[0]?.textContent).toBe('wsp_alpha');
    const segments = root?.querySelectorAll('[data-segment]') ?? [];
    expect(segments.length).toBe(2);
    // 正面事实位：状态 / 改动 / 验证 / 交付。
    const facts = segments[0]?.querySelector('[data-role="segment-facts"]')?.textContent ?? '';
    expect(facts).toContain('改动');
    expect(facts).toContain('+12/-3');
    expect(facts).toContain('4 passed / 0 failed');
    expect(facts).toContain('stratix/task_a');
    // 段序链：上游在前。
    const chain = Array.from(root?.querySelectorAll('[data-role="chain-item"]') ?? []);
    expect(chain.map((item) => item.textContent)).toEqual(['段 task_a', '段 task_b']);
  });

  test('上游失败 ⇒ 段上直接写出阻断原因', async () => {
    const failed: TaskResultEnvelope[] = [
      envelope('task_a', 'failed', { segments: [segment('task_a', 'failed')] }),
      envelope('task_b', 'queued', { segments: [segment('task_b', 'queued', 'task_a')] }),
    ];
    const element = host();
    mountSwimlane(depsFor(failed), element);
    const panel = element.querySelector(SWIMLANE_TAG) as SwimlaneElement;
    panel.setOpen(true);
    await new Promise((resolve) => { setTimeout(resolve, 0); });

    const blocked = panel.shadowRoot?.querySelector('[data-role="blocked-reason"]');
    expect(blocked?.textContent).toContain('依赖阻断');
    expect(blocked?.textContent).toContain('task_a');
    const blockedSegment = panel.shadowRoot?.querySelector('[data-segment="task_b"]');
    expect(blockedSegment?.getAttribute('data-state')).toBe('blocked');
  });

  test('没有多段编排 ⇒ 诚实空态（不是加载中）', async () => {
    const element = host();
    mountSwimlane(depsFor([envelope('task_solo', 'running')]), element);
    const panel = element.querySelector(SWIMLANE_TAG) as SwimlaneElement;
    panel.setOpen(true);
    await new Promise((resolve) => { setTimeout(resolve, 0); });

    expect(panel.shadowRoot?.querySelector('[data-role="empty"]')?.textContent).toContain('没有多段编排');
  });

  test('泳道口径可切：按项目 ↔ 按角色', async () => {
    const element = host();
    mountSwimlane(depsFor(MULTI_SEGMENT), element);
    const panel = element.querySelector(SWIMLANE_TAG) as SwimlaneElement;
    panel.setOpen(true);
    await new Promise((resolve) => { setTimeout(resolve, 0); });

    const modeButton = panel.shadowRoot?.querySelector<HTMLButtonElement>('button[data-action="mode"]');
    expect(modeButton?.textContent).toBe('按项目');
    modeButton?.click();
    expect(modeButton?.textContent).toBe('按角色');
  });

  test('Esc 收起泳道（与项目抽屉同一手势）', async () => {
    const element = host();
    mountSwimlane(depsFor(MULTI_SEGMENT), element);
    const panel = element.querySelector(SWIMLANE_TAG) as SwimlaneElement;
    panel.setOpen(true);
    await new Promise((resolve) => { setTimeout(resolve, 0); });
    expect(panel.hasAttribute('open')).toBe(true);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(panel.hasAttribute('open')).toBe(false);
  });

  test('断开组件即退订：事件不再改动已卸载的元素', () => {
    const element = host();
    const handle = mountSwimlane(depsFor(MULTI_SEGMENT), element);
    handle.unmount();
    expect(element.querySelector(SWIMLANE_TAG)).toBeNull();
    // 卸载后再发事件不应抛错（监听器已摘）。
    expect(() => document.dispatchEvent(new CustomEvent(SWIMLANE_TOGGLE_EVENT, { bubbles: true }))).not.toThrow();
  });
});

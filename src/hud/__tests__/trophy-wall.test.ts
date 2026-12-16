/**
 * 战果墙（像素勋章墙）：纯投影 + 组件验收（task_1797441293405_14 · mission_1797440649578_20）。
 *
 * 守的纪律：
 *   1. **勋章数据来源唯一**：数字只从既有批量视图（done / failed）的结果信封里数 ——
 *      面板只读那一条读口，不读演示回放链、不另建状态源；
 *   2. **「未记录」诚实态**：没有证据的勋章写「未记录」+ 说明缺什么，**不写 0**、
 *      不补时间、不造 PR；
 *   3. **像素勋章是代码画的网格**：16×16 网格逐行等长、每个勋章都有实心像素。
 *
 * @jest-environment jsdom
 */

import type { TaskResultEnvelope } from '../../app/services/task-result';

import {
  resolveTrophyWall,
  TROPHY_ICON_GRIDS,
  TROPHY_MEDAL_IDS,
  TROPHY_UNRECORDED,
} from '../panels/trophy-catalog';
import {
  mountTrophyWall,
  TROPHY_TAG,
  trophyIconSvg,
  type TrophyWallElement,
  type TrophyWallReadPort,
} from '../panels/trophy-wall';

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

function medalValue(model: ReturnType<typeof resolveTrophyWall>, id: string): string {
  const medal = model.medals.find((item) => item.id === id);
  if (!medal) throw new Error(`没有这枚勋章：${id}`);
  return medal.value;
}

function medalOf(model: ReturnType<typeof resolveTrophyWall>, id: string) {
  const medal = model.medals.find((item) => item.id === id);
  if (!medal) throw new Error(`没有这枚勋章：${id}`);
  return medal;
}

describe('战果墙 · 勋章数据来源', () => {
  test('改动 / 测试 / 交付 / 完成四条数字都从信封里数出来', () => {
    const model = resolveTrophyWall([
      envelope('task_a', 'completed'),
      envelope('task_b', 'completed', {
        changes: { files: [{ path: 'src/b.ts', added: 5, removed: 0 }], untracked: [] },
        verification: {
          command: 'npm test', exitCode: 0, passed: 6, failed: 1, skipped: 2,
          logPath: '/tmp/task_b/test.log',
        },
      }),
    ]);

    // 改动行数 = (12+3) + (5+0) = 20
    expect(medalValue(model, 'changed-lines')).toBe('20');
    // 测试通过数 = 4 + 6 = 10
    expect(medalValue(model, 'tests-passed')).toBe('10');
    // 交付数 = 两条完成任务都带 headCommit / 报告证据
    expect(medalValue(model, 'deliveries')).toBe('2');
    expect(medalValue(model, 'completed-tasks')).toBe('2');
    // 失败计数照实写在脚注里
    expect(medalOf(model, 'tests-passed').note).toContain('失败 1 项');
  });

  test('面板只读批量视图（done / failed）那一条读口，不碰演示回放链', async () => {
    const asked: string[] = [];
    const port: TrophyWallReadPort = {
      list: async (view) => {
        asked.push(view);
        return {
          tasks: view === 'done' ? [envelope('task_a', 'completed')] : [],
          nextCursor: null,
        };
      },
    };
    const host = document.createElement('div');
    document.body.appendChild(host);
    const handle = mountTrophyWall({ port }, host);
    handle.element.setOpen(true);
    await handle.element.refresh();

    // 只读 done / failed 两个批量视图（active 不在其中 ⇒ 不把在办任务算进战果）。
    expect(new Set(asked)).toEqual(new Set(['done', 'failed']));
    expect(asked).not.toContain('active');
    const root = handle.element.shadowRoot;
    const values = Array.from(root?.querySelectorAll('[data-role="medal-value"]') ?? [])
      .map((node) => node.textContent ?? '');
    expect(values.join(' | ')).toContain('15'); // 改动行数 = 12 + 3
    handle.unmount();
    host.remove();
  });

  test('勋章数量在 3~5 枚之间且每枚都有像素图标', () => {
    expect(TROPHY_MEDAL_IDS.length).toBeGreaterThanOrEqual(3);
    expect(TROPHY_MEDAL_IDS.length).toBeLessThanOrEqual(5);
    for (const id of TROPHY_MEDAL_IDS) {
      const grid = TROPHY_ICON_GRIDS[id];
      expect(grid.length).toBe(16);
      for (const row of grid) expect(row.length).toBe(16);
      expect(grid.join('').replace(/\./g, '').length).toBeGreaterThan(0);
      expect(trophyIconSvg(id)).toContain('<rect');
    }
  });
});

describe('战果墙 · 「未记录」诚实态', () => {
  test('一条终态任务都没有 ⇒ 五枚全是「未记录」，不是 0', () => {
    const model = resolveTrophyWall([]);
    expect(model.empty).toBe(true);
    for (const medal of model.medals) {
      expect(medal.value).toBe(TROPHY_UNRECORDED);
      expect(medal.recorded).toBe(false);
    }
    expect(model.summary).toContain('未记录');
  });

  test('没有逐文件行数 ⇒ 改动行数写「未记录」，不写 0', () => {
    const model = resolveTrophyWall([
      envelope('task_a', 'completed', {
        changes: { files: [{ path: 'src/a.ts', added: null, removed: null }], untracked: [] },
      }),
    ]);
    const medal = medalOf(model, 'changed-lines');
    expect(medal.recorded).toBe(false);
    expect(medal.value).toBe(TROPHY_UNRECORDED);
    expect(medal.note).toContain('没有逐文件行数记录');
  });

  test('没有验证计数 ⇒ 测试通过数写「未记录」；交付证据缺失也如实说', () => {
    const model = resolveTrophyWall([
      envelope('task_a', 'completed', {
        verification: {
          command: null, exitCode: null, passed: null, failed: null, skipped: null, logPath: null,
        },
        workspace: {
          path: '/tmp/task_a', branch: 'stratix/task_a', baseCommit: 'a'.repeat(40),
          headCommit: null, wipCommit: null,
        },
        artifacts: {
          reportPath: null, rescueDir: null, diffPath: null, sessionLogPath: null,
        },
      }),
    ]);
    expect(medalOf(model, 'tests-passed').recorded).toBe(false);
    expect(medalOf(model, 'tests-passed').value).toBe(TROPHY_UNRECORDED);
    expect(medalOf(model, 'deliveries').recorded).toBe(false);
    expect(medalOf(model, 'deliveries').value).toBe(TROPHY_UNRECORDED);
  });

  test('PR 链接没有记录 ⇒ 交付数的脚注如实说明（不编 PR 数）', () => {
    const model = resolveTrophyWall([envelope('task_a', 'completed')]);
    expect(medalOf(model, 'deliveries').note).toContain('PR 链接未记录');
  });

  test('没有时间戳 ⇒ 连续绿档天数写「未记录」，不拿当前时钟补', () => {
    const model = resolveTrophyWall([
      envelope('task_a', 'completed', { endedAt: null, startedAt: null, createdAt: null }),
    ]);
    const medal = medalOf(model, 'green-streak');
    expect(medal.recorded).toBe(false);
    expect(medal.value).toBe(TROPHY_UNRECORDED);
    expect(medal.note).toContain('没有时间戳');
  });

  test('组件把未记录的勋章画成灰章（data-recorded=false）', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const handle = mountTrophyWall({ port: null }, host);
    handle.element.setOpen(true);
    const root = handle.element.shadowRoot;
    const medals = Array.from(root?.querySelectorAll('[data-role="medal"]') ?? []);
    expect(medals.length).toBe(TROPHY_MEDAL_IDS.length);
    expect(medals.every((node) => node.getAttribute('data-recorded') === 'false')).toBe(true);
    const values = Array.from(root?.querySelectorAll('[data-role="medal-value"]') ?? [])
      .map((node) => node.textContent ?? '');
    expect(values.every((value) => value.includes(TROPHY_UNRECORDED))).toBe(true);
    handle.unmount();
    host.remove();
  });
});

describe('战果墙 · 连续绿档天数', () => {
  const day = (offsetDays: number): number => {
    const base = new Date(2026, 11, 10, 12, 0, 0).getTime();
    return base + offsetDays * 24 * 60 * 60 * 1000;
  };

  test('连续三天的任务全绿 ⇒ 3 天', () => {
    const model = resolveTrophyWall([
      envelope('task_a', 'completed', { endedAt: day(0) }),
      envelope('task_b', 'completed', { endedAt: day(1) }),
      envelope('task_c', 'completed', { endedAt: day(2) }),
    ]);
    expect(medalValue(model, 'green-streak')).toBe('3');
  });

  test('最近那天有失败 ⇒ 连续绿档归零并说明原因', () => {
    const model = resolveTrophyWall([
      envelope('task_a', 'completed', { endedAt: day(0) }),
      envelope('task_b', 'failed', { endedAt: day(1) }),
    ]);
    const medal = medalOf(model, 'green-streak');
    expect(medal.value).toBe('0');
    expect(medal.recorded).toBe(true);
    expect(medal.note).toContain('失败');
  });
});

describe('战果墙 · 组件生命周期', () => {
  test('断开组件即退订（DOM 事件不再触发它）', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const handle = mountTrophyWall({ port: null }, host);
    const element = handle.element as TrophyWallElement;
    expect(element.open).toBe(false);
    handle.unmount();
    document.dispatchEvent(new CustomEvent('strat:trophy:toggle', { bubbles: true }));
    expect(element.open).toBe(false);
    host.remove();
  });

  test('挂载的元素带自定义标签与 id（便于取证脚本定位）', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const handle = mountTrophyWall({ port: null }, host);
    expect(handle.element.tagName.toLowerCase()).toBe(TROPHY_TAG);
    expect(handle.element.id).toBe('strat-trophy-wall-panel');
    handle.unmount();
    host.remove();
  });
});

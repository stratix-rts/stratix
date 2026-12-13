import { expect, test, type Page } from '@playwright/test';

import type { WorldState } from '../../src/core/types';
import type { SessionHistoryPort } from '../../src/hud/panels/session-catalog';

async function loadPanelModule(page: Page): Promise<void> {
  for (let attempt = 0; attempt < 4; attempt += 1) {
    try {
      const loaded = await page.evaluate(async () => {
        try {
          const mod = await import('/src/hud/panels/session-panel.ts');
          (window as unknown as { __sessionPanelModule: typeof mod }).__sessionPanelModule = mod;
          return true;
        } catch {
          return false;
        }
      });
      if (loaded) return;
    } catch {
      // Vite 首次补预打包会刷新页面，下一轮重试。
    }
    await page.waitForTimeout(800);
    await page.reload();
  }
  throw new Error('会话面板模块加载失败');
}

test('200 条会话下，历史 fetch 落地只重绘抽屉且结算路径小于 50ms', async ({ page }) => {
  await page.route('**/session-panel-perf', (route) => route.fulfill({
    contentType: 'text/html',
    body: '<!doctype html><html><body><script type="module" src="/@vite/client"></script></body></html>',
  }));
  await page.goto('/session-panel-perf');
  await loadPanelModule(page);

  const result = await page.evaluate(async () => {
    const mod = (window as unknown as {
      __sessionPanelModule: typeof import('/src/hud/panels/session-panel.ts');
    }).__sessionPanelModule;
    const host = document.createElement('div');
    host.style.cssText = 'width:360px;height:640px';
    document.body.appendChild(host);

    let pendingResolve: (() => void) | null = null;
    const history: SessionHistoryPort = {
      loadSessionEvents: () => new Promise((resolve) => {
        pendingResolve = () => resolve([{
          id: 'event-1', cursor: '1', at: Date.now(), author: '步骤',
          text: '真实数据量回归', tone: 'normal', seq: 1,
        }]);
      }),
    };
    let emit: ((state: WorldState) => void) | null = null;
    mod.mountSessionPanel({
      adapter: {
        dispatch: () => undefined,
        subscribe: (handler) => {
          emit = handler;
          return () => { emit = null; };
        },
      },
      history,
    }, host, { collapsed: false });

    const element = host.querySelector(mod.SESSION_PANEL_TAG) as import(
      '../../src/hud/panels/session-panel'
    ).StratSessionPanelElement;
    const sessions = Array.from({ length: 200 }, (_, index) => ({
      id: `session-${index}`,
      kind: 'task_run' as const,
      title: `真实任务 ${index}`,
      participants: ['character-1'],
      status: 'closed' as const,
      refId: `task-${index}`,
      createdAt: 1_700_000_000_000 + index,
      lastEventAt: 1_700_000_000_000 + index,
      closedAt: 1_700_000_000_100 + index,
      eventCount: 4,
    }));
    emit?.({
      units: [], missions: [], selection: { unitIds: [], previewUnitIds: [], revision: 0 },
      characters: [], notices: [], links: [], messages: [], sessions,
    });

    const settlementDurations: number[] = [];
    let preserved = true;
    let completed = true;
    for (let round = 0; round < 12; round += 1) {
      element.expandSession('session-150');
      await Promise.resolve();
      if (!pendingResolve) throw new Error('历史读取没有进入待完成状态');
      const filters = element.shadowRoot?.querySelector('[data-role="filters"]');
      const rows = element.shadowRoot?.querySelector('[data-role="rows"]');
      const started = performance.now();
      pendingResolve();
      pendingResolve = null;
      await Promise.resolve();
      await Promise.resolve();
      settlementDurations.push(performance.now() - started);
      completed = completed && element.historyStatus === 'loaded' &&
        element.shadowRoot?.querySelector('[data-role="entry-text"]')?.textContent === '真实数据量回归';
      preserved = preserved &&
        element.shadowRoot?.querySelector('[data-role="filters"]') === filters &&
        element.shadowRoot?.querySelector('[data-role="rows"]') === rows;
      element.expandSession(null);
    }
    host.remove();
    return { preserved, completed, settlementDurations };
  });

  console.log(JSON.stringify(result));
  expect(result.preserved).toBe(true);
  expect(result.completed).toBe(true);
  expect(result.settlementDurations).toHaveLength(12);
  expect(Math.max(...result.settlementDurations)).toBeLessThan(50);
});

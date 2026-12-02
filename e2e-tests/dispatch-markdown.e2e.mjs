import fs from 'node:fs';
import path from 'node:path';

import { chromium, expect } from '@playwright/test';

const APP_URL = process.env.STRATIX_APP_URL ?? 'http://127.0.0.1:7523';
const WORLD_SYNC_URL = process.env.STRATIX_WORLD_SYNC_URL ?? 'ws://127.0.0.1:7524/ws/world-sync';
const SCREENSHOT = process.env.STRATIX_SCREENSHOT ?? 'tmp/dispatch-markdown.png';
const PROMPT = [
  '不要调用任何工具，不要解释，严格原样输出下面这段 Markdown（保留表格、链接和代码块）：',
  '',
  '## 0 角色派发闭环',
  '',
  '| 验收项 | 结果 |',
  '| --- | --- |',
  '| kimi 接单 | 通过 |',
  '| 输出回流 | 通过 |',
  '',
  '[Stratix 项目](https://github.com/stratix-rts/stratix)',
  '',
  '```ts',
  'const dispatchClosedLoop = true;',
  '```',
].join('\n');

async function readState(page) {
  return page.evaluate(() => window.__srfApp?.snapshot?.() ?? null);
}

async function main() {
  const browser = await chromium.launch({
    channel: process.env.STRATIX_BROWSER_CHANNEL ?? 'chrome',
    headless: process.env.SX_HEADED !== '1',
  });
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
    await context.addInitScript((url) => {
      window.electronAPI = { env: { STRATIX_WORLD_SYNC_URL: url } };
    }, WORLD_SYNC_URL);
    const page = await context.newPage();
    const pageErrors = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));

    await page.goto(APP_URL, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('strat-status-screen', { state: 'attached', timeout: 60_000 });
    await expect.poll(async () => {
      const state = await readState(page);
      return state && Object.prototype.hasOwnProperty.call(state, 'activeInstanceId');
    }, { timeout: 30_000 }).toBe(true);

    if ((await readState(page)).activeInstanceId === null) {
      await page.locator('strat-lobby-panel').locator('[data-role="enter"][data-instance-id="wsp_sandbox"]').click();
    }
    await expect.poll(async () => (await readState(page))?.activeInstanceId, { timeout: 30_000 })
      .toBe('wsp_sandbox');

    await expect.poll(async () => {
      const state = await readState(page);
      const installed = new Set(
        (state?.detectedAgents ?? []).filter((agent) => agent.installed).map((agent) => agent.kind)
      );
      const found = (state?.characters ?? []).find(
        (item) => item.agentKind && installed.has(item.agentKind)
      );
      return found?.id ?? null;
    }, { timeout: 120_000, intervals: [500, 1_000, 2_000] }).not.toBeNull();

    const stateWithCharacter = await readState(page);
    const installedKinds = new Set(
      stateWithCharacter.detectedAgents.filter((agent) => agent.installed).map((agent) => agent.kind)
    );
    const candidates = stateWithCharacter.characters.filter(
      (item) => item.agentKind && installedKinds.has(item.agentKind)
    );
    const target = candidates.find((item) => item.agentKind === 'kimi') ?? candidates[0];
    if (!target) throw new Error('页面状态里没有可派发角色');
    const unit = stateWithCharacter.units.find((item) => item.characterId === target.id);
    if (!unit) throw new Error(`角色 ${target.name} 没有对应战场单位`);

    await page.evaluate((unitId) => {
      window.__srfApp.emitCommand({ type: 'unit.select', unitIds: [unitId], mode: 'set' });
    }, unit.id);
    const agentPanel = page.locator('strat-agent-panel');
    await agentPanel.locator('[data-action="task-open"]').click();
    await agentPanel.locator('[data-role="task-input"]').fill(PROMPT);

    const beforeTaskIds = (await readState(page)).tasks.map((task) => task.id);
    await agentPanel.locator('[data-action="task-submit"]').click();
    await page.waitForFunction(
      ({ characterId: id, beforeTaskIds: known }) => {
        const state = window.__srfApp?.snapshot?.();
        return (state?.tasks ?? []).some(
          (task) => task.characterId === id && !known.includes(task.id) &&
            ['completed', 'failed', 'cancelled'].includes(task.status)
        );
      },
      { characterId: target.id, beforeTaskIds },
      { timeout: 600_000, polling: 1_000 }
    );

    const completedState = await readState(page);
    const task = completedState.tasks.find(
      (item) => item.characterId === target.id && !beforeTaskIds.includes(item.id)
    );
    expect(task?.status, `任务输出：${task?.output ?? '无'}`).toBe('completed');

    await page.evaluate((id) => {
      document.querySelector('strat-character-chat-drawer')?.open(id);
    }, target.id);
    const outputPanel = page.locator('strat-task-output-panel');
    await expect(outputPanel.locator('[data-role="root"]')).toBeVisible();
    if (await outputPanel.locator('[data-role="root"]').getAttribute('data-expanded') !== 'true') {
      await outputPanel.locator('[data-role="toggle"]').click();
    }
    const output = outputPanel.locator('[data-role="output"]');
    await expect(output.locator('table')).toHaveCount(1, { timeout: 30_000 });
    await expect(output.locator('a[href="https://github.com/stratix-rts/stratix"]')).toHaveCount(1);
    await expect(output.locator('pre code')).toHaveCount(1);
    await expect(output.locator('[data-role="code-copy"]')).toHaveCount(1);
    await expect(output.locator('a')).toHaveAttribute('target', '_blank');
    await expect(output).toContainText('dispatchClosedLoop');

    fs.mkdirSync(path.dirname(SCREENSHOT), { recursive: true });
    await page.screenshot({ path: SCREENSHOT, fullPage: true });
    const evidence = await output.evaluate((element) => ({
      text: element.textContent,
      tables: element.querySelectorAll('table').length,
      links: element.querySelectorAll('a[href]').length,
      codeBlocks: element.querySelectorAll('pre code').length,
      copyButtons: element.querySelectorAll('[data-role="code-copy"]').length,
    }));
    console.log(JSON.stringify({
      ok: true,
      app: APP_URL,
      character: { id: target.id, name: target.name, agentKind: target.agentKind },
      task: { id: task.id, status: task.status },
      markdown: evidence,
      screenshot: SCREENSHOT,
      pageErrors,
    }, null, 2));
  } finally {
    await browser.close();
  }
}

main().catch((error) => {
  console.error(error?.stack ?? error);
  process.exitCode = 1;
});

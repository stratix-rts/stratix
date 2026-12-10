#!/usr/bin/env node

import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { chromium } from 'playwright';

import { createObserver } from '../../../e2e-tests/lib/service-harness.mjs';
import {
  installWizardProbe,
  wizardClick,
  wizardDump,
} from '../../../e2e-tests/lib/wizard-probe.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP_URL = process.env.TASK_211_APP_URL ?? 'http://127.0.0.1:7681/';
const WORLD_SYNC_URL = process.env.TASK_211_WORLD_SYNC_URL ?? 'ws://127.0.0.1:7881/ws/world-sync';
const OUTPUT_DIR = path.resolve(process.env.TASK_211_OUTPUT_DIR ?? HERE);
const CHROMIUM_EXECUTABLE = process.env.TASK_211_CHROMIUM_EXECUTABLE ?? '/usr/bin/chromium';
const NORMAL_GOAL = '把登录页报错补齐';
const LONG_GOAL = `完成首启建队预览${'与真实验证'.repeat(50)}${'并保留完整目标'.repeat(2)}不截断内容。`;
const VIEWPORTS = [
  { width: 1440, height: 900 },
  { width: 640, height: 900 },
];

function must(condition, message) {
  if (!condition) throw new Error(message);
}

async function waitFor(label, check, timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs;
  let last;
  while (Date.now() < deadline) {
    last = await check();
    if (last) return last;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`${label} 超时；最后观测：${JSON.stringify(last)}`);
}

async function clickWizardStep(page, action, expectedStep) {
  const result = await wizardClick(page, action);
  must(result === `clicked:${action}`, `向导动作 ${action} 失败：${result}`);
  await waitFor(`向导进入 ${expectedStep}`, async () => {
    const dump = await wizardDump(page);
    return dump?.step === expectedStep;
  }, 15_000);
}

async function selectAgents(page, kinds) {
  const result = await page.evaluate((wanted) => {
    const root = document.querySelector('strat-onboarding-screen')?.shadowRoot;
    if (!root) return 'no-wizard';
    const boxes = [...root.querySelectorAll('input[data-role="scan-select"]')];
    for (const box of boxes) {
      const checked = wanted.includes(box.getAttribute('data-kind'));
      if (box.checked !== checked) {
        box.checked = checked;
        box.dispatchEvent(new Event('change', { bubbles: true }));
      }
    }
    return 'selected';
  }, kinds);
  must(result === 'selected', `选择建档 agent 失败：${result}`);
}

async function finishEmptyWizard(page) {
  await selectAgents(page, []);
  await clickWizardStep(page, 'next', 'identity');
  await clickWizardStep(page, 'next', 'persona');
  await clickWizardStep(page, 'next', 'copilot');
  await waitFor('空建档的副驾选择就绪', async () => {
    const dump = await wizardDump(page);
    return dump?.actions?.some((item) => item.action === 'next' && !item.disabled);
  }, 15_000);
  await clickWizardStep(page, 'next', 'confirm');
  const result = await wizardClick(page, 'submit');
  must(result === 'clicked:submit', `空建档提交失败：${result}`);
  await page.waitForSelector('strat-team-onboarding', { timeout: 15_000 });
  await page.evaluate(() => { window.__teamPlanEvidence.commandForward.length = 0; });
}

async function createCharacters(page) {
  const result = await page.evaluate(() => {
    const root = document.querySelector('strat-team-onboarding')?.shadowRoot;
    const widget = root?.querySelector('[data-action="create-character"]');
    const button = widget?.shadowRoot?.querySelector('button') ?? widget;
    if (!button) return 'missing';
    button.click();
    return 'clicked';
  });
  must(result === 'clicked', `返回建档失败：${result}`);
  await page.waitForSelector('strat-onboarding-screen', { timeout: 15_000 });
  await selectAgents(page, ['claude-code', 'codex']);
  await clickWizardStep(page, 'next', 'identity');

  for (const [kind, name] of [['claude-code', '衡镜'], ['codex', '拾薪']]) {
    const filled = await page.evaluate(({ agentKind, value }) => {
      const root = document.querySelector('strat-onboarding-screen')?.shadowRoot;
      const input = root?.querySelector(`[data-role="name-input"][data-kind="${agentKind}"]`);
      if (!input) return 'missing';
      input.value = value;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      return 'filled';
    }, { agentKind: kind, value: name });
    must(filled === 'filled', `填写 ${kind} 角色名失败：${filled}`);
  }
  await clickWizardStep(page, 'next', 'persona');

  for (const kind of ['claude-code', 'codex']) {
    const configured = await page.evaluate((agentKind) => {
      const root = document.querySelector('strat-onboarding-screen')?.shadowRoot;
      const tab = root?.querySelector(`[data-action="select-agent"][data-kind="${agentKind}"]`);
      if (!tab) return 'missing-tab';
      tab.click();
      const widget = root.querySelector('[data-action="use-default-template"]');
      if (!widget) return root.querySelector('[data-role="default-template-state"]') ? 'configured' : 'missing-template';
      const button = widget.shadowRoot?.querySelector('button') ?? widget;
      button.click();
      return 'configured';
    }, kind);
    must(configured === 'configured', `配置 ${kind} 默认人设失败：${configured}`);
  }
  await clickWizardStep(page, 'next', 'copilot');

  await waitFor('Claude Code 副驾可选', () => page.evaluate(() => {
    const root = document.querySelector('strat-onboarding-screen')?.shadowRoot;
    const input = root?.querySelector('input[data-field="copilot-agent"][value="claude-code"]');
    if (!input || input.disabled) return false;
    input.checked = true;
    input.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  }), 15_000);
  await clickWizardStep(page, 'next', 'confirm');
  const submitted = await wizardClick(page, 'submit');
  must(submitted === 'clicked:submit', `真实建档提交失败：${submitted}`);
  await page.waitForSelector('strat-team-onboarding', { timeout: 30_000 });
  await waitFor('两个真实角色进入 TeamPlan 名册', () => page.evaluate(() => {
    const root = document.querySelector('strat-team-onboarding')?.shadowRoot;
    return root?.querySelectorAll('[data-role="lead-select"] option').length === 2;
  }), 30_000);
}

async function setGoal(page, goal) {
  const result = await page.evaluate((value) => {
    const root = document.querySelector('strat-team-onboarding')?.shadowRoot;
    const input = root?.querySelector('[data-role="goal-input"]');
    if (!input) return 'missing';
    input.value = value;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    return 'filled';
  }, goal);
  must(result === 'filled', `填写 TeamPlan 目标失败：${result}`);
}

async function preview(page) {
  await page.evaluate(() => {
    window.__teamPlanEvidence.commandForward.length = 0;
    const root = document.querySelector('strat-team-onboarding')?.shadowRoot;
    const widget = root?.querySelector('[data-action="preview"]');
    const button = widget?.shadowRoot?.querySelector('button') ?? widget;
    if (!button) throw new Error('找不到 TeamPlan 预览按钮');
    button.click();
  });
}

async function capture(page, observer, scenario) {
  for (const viewport of VIEWPORTS) {
    await page.setViewportSize(viewport);
    await page.evaluate(async () => { await document.fonts.ready; });
    await page.screenshot({
      path: path.join(OUTPUT_DIR, `${scenario}-${viewport.width}x${viewport.height}.png`),
      fullPage: false,
    });
  }
  const evidence = await page.evaluate(() => ({
    commandForward: window.__teamPlanEvidence.commandForward.slice(),
  }));
  const state = observer.state.lastSnapshot;
  const result = {
    scenario,
    coreDispatch: evidence.commandForward.length,
    missions: state?.missions?.length ?? 0,
    characterTasks: state?.tasks?.length ?? 0,
  };
  must(result.coreDispatch === 0, `${scenario} 出现 core dispatch：${JSON.stringify(evidence.commandForward)}`);
  must(result.missions === 0 && result.characterTasks === 0, `${scenario} 创建了 Mission/CharacterTask`);
  console.log(JSON.stringify(result));
}

async function main() {
  must(Array.from(LONG_GOAL).length === 278, `长目标应为 278 码点，实际 ${Array.from(LONG_GOAL).length}`);
  console.log(JSON.stringify({ APP_URL, WORLD_SYNC_URL, OUTPUT_DIR, CHROMIUM_EXECUTABLE, longGoalCodePoints: 278 }));

  const observer = createObserver(WORLD_SYNC_URL, 'task-211-02-01-capture');
  await observer.opened;
  await observer.probeSeq();
  const browser = await chromium.launch({ headless: true, executablePath: CHROMIUM_EXECUTABLE });
  try {
    const context = await browser.newContext({ viewport: VIEWPORTS[0] });
    await context.addInitScript((worldSyncUrl) => {
      window.electronAPI = { env: { STRATIX_WORLD_SYNC_URL: worldSyncUrl } };
      window.__teamPlanEvidence = { commandForward: [] };
      const send = WebSocket.prototype.send;
      WebSocket.prototype.send = function (data) {
        try {
          const message = JSON.parse(String(data));
          if (message.type === 'command.forward') window.__teamPlanEvidence.commandForward.push(message);
        } catch {
          // 非 JSON 帧不属于本证据口径。
        }
        return send.call(this, data);
      };
    }, WORLD_SYNC_URL);
    await installWizardProbe(context);
    const page = await context.newPage();
    await page.goto(APP_URL, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('strat-onboarding-screen', { timeout: 60_000 });

    await finishEmptyWizard(page);
    await waitFor('TeamPlan 空态', () => page.evaluate(() => Boolean(
      document.querySelector('strat-team-onboarding')?.shadowRoot?.querySelector('[data-role="team-empty"]'),
    )), 15_000);
    await capture(page, observer, 'empty');

    await createCharacters(page);
    await setGoal(page, NORMAL_GOAL);
    await preview(page);
    await waitFor('正常 TeamPlan 草稿', () => page.evaluate(() => Boolean(
      document.querySelector('strat-team-onboarding')?.shadowRoot?.querySelector('[data-role="team-plan"]'),
    )), 30_000);
    await capture(page, observer, 'preview');

    await setGoal(page, LONG_GOAL);
    await preview(page);
    await waitFor('278 码点 TeamPlan 草稿', () => page.evaluate((goal) => (
      document.querySelector('strat-team-onboarding')?.shadowRoot?.querySelector('[data-role="plan-goal"]')?.textContent === goal
    ), LONG_GOAL), 30_000);
    await capture(page, observer, 'long-goal');

    await page.route('**/api/team-plans', (route) => route.fulfill({
      status: 503,
      contentType: 'application/json',
      body: JSON.stringify({ success: false, error: 'team plan service not attached' }),
    }));
    await setGoal(page, '服务失败仍保留目标');
    await preview(page);
    await waitFor('TeamPlan 503 错误呈现', () => page.evaluate(() => (
      document.querySelector('strat-team-onboarding')?.shadowRoot?.querySelector('[data-role="team-error"]')?.textContent?.includes('服务暂不可用')
    )), 15_000);
    await capture(page, observer, 'service-failure');
  } finally {
    await browser.close();
    observer.close();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? (error.stack ?? error.message) : String(error));
  process.exitCode = 1;
});

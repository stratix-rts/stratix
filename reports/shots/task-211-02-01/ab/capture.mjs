#!/usr/bin/env node

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { chromium } from 'playwright';

import { createObserver } from '../../../../e2e-tests/lib/service-harness.mjs';
import {
  installWizardProbe,
  wizardClick,
  wizardDump,
} from '../../../../e2e-tests/lib/wizard-probe.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const VERSION = process.env.TASK_211_VERSION;
const COMMIT = process.env.TASK_211_COMMIT;
const APP_URL = process.env.TASK_211_APP_URL;
const WORLD_SYNC_URL = process.env.TASK_211_WORLD_SYNC_URL;
const OUTPUT_DIR = path.resolve(process.env.TASK_211_OUTPUT_DIR ?? path.join(HERE, VERSION ?? 'unknown'));
const CHROMIUM_EXECUTABLE = process.env.TASK_211_CHROMIUM_EXECUTABLE ?? '/usr/bin/chromium';
const FAKE_GATE = process.env.TASK_211_FAKE_GATE;
const NORMAL_GOAL = '把登录页报错补齐';
const LONG_GOAL = `完成首启建队预览${'与真实验证'.repeat(50)}${'并保留完整目标'.repeat(2)}不截断内容。`;
const LARGE_GOAL = '大名册下选择最后一位主控并生成真实 TeamPlan';
const VIEWPORTS = [
  { width: 1440, height: 900 },
  { width: 640, height: 900 },
];
const SCENARIOS = ['empty', 'preview', 'long-goal', 'service-failure', 'large-roster'];
const EXTRA_ROSTER = Array.from({ length: 10 }, (_, index) => ({
  name: `角色${String(index + 3).padStart(2, '0')}`,
  agentKind: index % 2 === 0 ? 'claude-code' : 'codex',
}));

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
  let observed = null;
  await waitFor(`向导进入 ${expectedStep}`, async () => {
    observed = await wizardDump(page);
    return observed?.step === expectedStep;
  }, 15_000).catch((error) => {
    throw new Error(`${error.message}；向导状态：${JSON.stringify(observed)}`);
  });
}

async function selectAgents(page, kinds) {
  if (kinds.length > 0) {
    await waitFor('两种 fake CLI 均进入扫描名册', () => page.evaluate((wanted) => {
      const root = document.querySelector('strat-onboarding-screen')?.shadowRoot;
      const actual = [...(root?.querySelectorAll('input[data-role="scan-select"]') ?? [])]
        .map((box) => box.getAttribute('data-kind'));
      return wanted.every((kind) => actual.includes(kind));
    }, kinds), 60_000);
  }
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
  await waitForProductionDestination(page);
  await resetCoreObservation(page);
}

async function waitForProductionDestination(page) {
  if (VERSION === 'B') {
    await page.waitForSelector('strat-team-onboarding', { timeout: 30_000 });
    return;
  }
  await page.waitForSelector('strat-onboarding-screen', { state: 'detached', timeout: 30_000 });
  await page.waitForSelector('strat-character-screen', { timeout: 30_000 });
  await waitFor('基线角色中心已渲染', () => page.evaluate(() => Boolean(
    document.querySelector('strat-character-screen')?.shadowRoot?.querySelector('[data-role="create-character"]'),
  )), 30_000);
  must(await page.locator('strat-team-onboarding').count() === 0, '基线出现了不应存在的 TeamPlan DOM');
}

async function openMainWizard(page) {
  const result = await page.evaluate(() => {
    const widget = document.querySelector('.hud-root [data-topbar-item="create-character"]');
    const button = widget?.shadowRoot?.querySelector('button') ?? widget;
    if (!button) return 'missing';
    button.click();
    return 'clicked';
  });
  must(result === 'clicked', `从主屏打开建档失败：${result}`);
  await page.waitForSelector('strat-onboarding-screen', { timeout: 15_000 });
}

async function reopenWizard(page) {
  if (VERSION === 'A') {
    const result = await page.evaluate(() => {
      const widget = document.querySelector('strat-character-screen')?.shadowRoot?.querySelector('[data-role="create-character"]');
      const button = widget?.shadowRoot?.querySelector('button') ?? widget;
      if (!button) return 'missing';
      button.click();
      return 'clicked';
    });
    must(result === 'clicked', `从基线角色中心重返建档失败：${result}`);
    await page.waitForSelector('strat-onboarding-screen', { timeout: 15_000 });
    return;
  }
  const result = await page.evaluate(() => {
    const root = document.querySelector('strat-team-onboarding')?.shadowRoot;
    const widget = root?.querySelector('[data-action="create-character"]');
    const button = widget?.shadowRoot?.querySelector('button') ?? widget;
    if (!button) return 'missing';
    button.click();
    return 'clicked';
  });
  must(result === 'clicked', `从 TeamPlan 重返建档失败：${result}`);
  await page.waitForSelector('strat-onboarding-screen', { timeout: 15_000 });
}

function releaseFakeCliDetection() {
  must(FAKE_GATE, '必须提供本次临时 fake CLI 探测放行文件');
  fs.writeFileSync(FAKE_GATE, `${VERSION} empty capture completed\n`);
}

async function createCharacters(page, observer) {
  releaseFakeCliDetection();
  await reopenWizard(page);
  await selectAgents(page, ['claude-code', 'codex']);
  const selection = await page.evaluate(() => {
    const screen = document.querySelector('strat-onboarding-screen');
    return {
      checked: [...(screen?.shadowRoot?.querySelectorAll('input[data-role="scan-select"]') ?? [])]
        .filter((input) => input.checked).map((input) => input.getAttribute('data-kind')),
      selectedKinds: [...(screen?._selectedKinds ?? [])],
      bindable: (screen?._state?.detectedAgents ?? []).filter((agent) => agent.installed).map((agent) => agent.kind),
    };
  });
  console.log(JSON.stringify({ version: VERSION, selection }));
  must(['claude-code', 'codex'].every((kind) => selection.checked.includes(kind) && selection.selectedKinds.includes(kind)),
    `双 agent 勾选未进入真实组件状态：${JSON.stringify(selection)}`);
  await clickWizardStep(page, 'next', 'identity');
  await waitFor('Claude Code 与 Codex 身份切换标签均已渲染', () => page.evaluate(() => {
    const root = document.querySelector('strat-onboarding-screen')?.shadowRoot;
    return ['claude-code', 'codex'].every((kind) => Boolean(root?.querySelector(`[data-action="select-agent"][data-kind="${kind}"]`)));
  }), 15_000).catch(async (error) => {
    const observed = await wizardDump(page);
    throw new Error(`${error.message}；身份页状态：${JSON.stringify(observed)}`);
  });

  for (const [kind, name] of [['claude-code', '衡镜'], ['codex', '拾薪']]) {
    const filled = await page.evaluate(({ agentKind, value }) => {
      const root = document.querySelector('strat-onboarding-screen')?.shadowRoot;
      const tab = root?.querySelector(`[data-action="select-agent"][data-kind="${agentKind}"]`);
      if (!tab) return 'missing-tab';
      tab.click();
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
  await waitForProductionDestination(page);
  await waitFor('两个真实角色与单位进入 core 快照', async () => {
    await observer.probeSeq();
    const state = observer.state.lastSnapshot;
    const names = state?.characters?.map((character) => character.name) ?? [];
    return names.includes('衡镜') && names.includes('拾薪')
      && state.characters.every((character) => state.units.some((unit) => unit.characterId === character.id));
  }, 30_000);
  if (VERSION === 'B') {
    await waitFor('两个真实角色进入 TeamPlan 名册', () => page.evaluate(() => (
      document.querySelector('strat-team-onboarding')?.shadowRoot?.querySelectorAll('[data-role="lead-select"] option').length === 2
    )), 30_000);
  }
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

async function resetCoreObservation(page) {
  await page.evaluate(() => { window.__teamPlanEvidence.commandForward.length = 0; });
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

async function selectLastLead(page) {
  return page.evaluate(() => {
    const root = document.querySelector('strat-team-onboarding')?.shadowRoot;
    const select = root?.querySelector('[data-role="lead-select"]');
    if (!select) throw new Error('找不到主控选择器');
    const options = [...select.querySelectorAll('option')];
    const target = options.find((option) => option.textContent.startsWith('角色12 · '));
    if (!target) throw new Error(`角色12 不在主控候选：${options.map((option) => option.textContent).join(', ')}`);
    select.value = target.value;
    select.dispatchEvent(new Event('change', { bubbles: true }));
    return {
      optionCount: options.length,
      disabled: select.disabled,
      selectedCharacterId: target.value,
      selectedLabel: target.textContent,
    };
  });
}

async function growRoster(observer) {
  for (const character of EXTRA_ROSTER) {
    await observer.sendCommand({
      type: 'character.create',
      name: character.name,
      agentKind: character.agentKind,
      skinId: 'skin-default',
    });
  }
  return waitFor('12 个当前副本角色均有可用单位', async () => {
    await observer.probeSeq();
    const state = observer.state.lastSnapshot;
    if (!state) return false;
    const instanceId = state.activeInstanceId ?? 'wsp_sandbox';
    const characters = state.characters.filter((character) => (character.instanceId ?? 'wsp_sandbox') === instanceId);
    const usable = characters.filter((character) => state.units.some((unit) => unit.characterId === character.id
      && unit.online !== false && unit.status !== 'offline' && unit.status !== 'error'));
    return usable.length >= 12 ? {
      activeInstanceId: instanceId,
      currentCharacters: characters.length,
      usableCharacters: usable.length,
      currentUnits: state.units.filter((unit) => characters.some((character) => character.id === unit.characterId)).length,
      names: characters.map((character) => character.name),
    } : false;
  }, 30_000);
}

async function capture(page, observer, results, scenario, extra = {}) {
  if (VERSION === 'A') await resetCoreObservation(page);
  await observer.probeSeq();
  const files = [];
  for (const viewport of VIEWPORTS) {
    await page.setViewportSize(viewport);
    await page.evaluate(async () => { await document.fonts.ready; });
    const file = path.join(OUTPUT_DIR, `${scenario}-${viewport.width}x${viewport.height}.png`);
    await page.screenshot({ path: file, fullPage: false });
    files.push(path.basename(file));
  }
  const evidence = await page.evaluate(() => ({
    commandForward: window.__teamPlanEvidence.commandForward.slice(),
    teamPlanPresent: Boolean(document.querySelector('strat-team-onboarding')),
    goal: document.querySelector('strat-team-onboarding')?.goal ?? null,
    leadCharacterId: document.querySelector('strat-team-onboarding')?.leadCharacterId ?? null,
    planId: document.querySelector('strat-team-onboarding')?.plan?.planId ?? null,
    planLeadName: document.querySelector('strat-team-onboarding')?.plan?.lead?.characterName ?? null,
  }));
  const state = observer.state.lastSnapshot;
  const result = {
    version: VERSION,
    commit: COMMIT,
    scenario,
    files,
    coreDispatch: evidence.commandForward.length,
    missions: state?.missions?.length ?? 0,
    characterTasks: state?.tasks?.length ?? 0,
    teamPlanPresent: evidence.teamPlanPresent,
    goal: evidence.goal,
    leadCharacterId: evidence.leadCharacterId,
    planId: evidence.planId,
    planLeadName: evidence.planLeadName,
    baselineNote: VERSION === 'A' ? '基线无 TeamPlan 预览；原始截图为建档完成后的真实角色中心，未注入目标、预览 DOM 或失败文案。' : null,
    ...extra,
  };
  must(result.coreDispatch === 0, `${VERSION}/${scenario} 预览或对应截图阶段出现 core dispatch：${JSON.stringify(evidence.commandForward)}`);
  must(result.missions === 0 && result.characterTasks === 0, `${VERSION}/${scenario} 创建了 Mission/CharacterTask`);
  must(result.teamPlanPresent === (VERSION === 'B'), `${VERSION}/${scenario} TeamPlan 存在性不符合真实版本能力`);
  results.push(result);
  console.log(JSON.stringify(result));
}

async function main() {
  must(VERSION === 'A' || VERSION === 'B', 'TASK_211_VERSION 必须为 A 或 B');
  must(/^[0-9a-f]{40}$/.test(COMMIT ?? ''), 'TASK_211_COMMIT 必须为完整 SHA');
  must(APP_URL && WORLD_SYNC_URL, '必须显式提供隔离的 APP_URL 与 WORLD_SYNC_URL');
  must(Array.from(LONG_GOAL).length === 278, `长目标应为 278 码点，实际 ${Array.from(LONG_GOAL).length}`);
  fs.mkdirSync(OUTPUT_DIR, { recursive: true });
  console.log(JSON.stringify({ VERSION, COMMIT, APP_URL, WORLD_SYNC_URL, OUTPUT_DIR, CHROMIUM_EXECUTABLE, longGoalCodePoints: 278 }));

  const results = [];
  const observer = createObserver(WORLD_SYNC_URL, `task-211-02-01-ab-${VERSION}`);
  let browser;
  try {
    await observer.opened;
    await observer.probeSeq();
    browser = await chromium.launch({ headless: true, executablePath: CHROMIUM_EXECUTABLE });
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
          return send.call(this, data);
        }
        return send.call(this, data);
      };
    }, WORLD_SYNC_URL);
    await installWizardProbe(context);
    const page = await context.newPage();
    await page.goto(APP_URL, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.hud-root [data-topbar-item="create-character"]', { timeout: 60_000 });
    await openMainWizard(page);

    await finishEmptyWizard(page);
    if (VERSION === 'B') {
      await waitFor('TeamPlan 空态', () => page.evaluate(() => Boolean(
        document.querySelector('strat-team-onboarding')?.shadowRoot?.querySelector('[data-role="team-empty"]'),
      )), 15_000);
    }
    await capture(page, observer, results, 'empty');

    await createCharacters(page, observer);
    if (VERSION === 'B') {
      await setGoal(page, NORMAL_GOAL);
      await preview(page);
      await waitFor('正常 TeamPlan 草稿', () => page.evaluate(() => Boolean(
        document.querySelector('strat-team-onboarding')?.shadowRoot?.querySelector('[data-role="team-plan"]'),
      )), 30_000);
    }
    await capture(page, observer, results, 'preview');

    if (VERSION === 'B') {
      await setGoal(page, LONG_GOAL);
      await preview(page);
      await waitFor('278 码点 TeamPlan 草稿', () => page.evaluate((goal) => (
        document.querySelector('strat-team-onboarding')?.shadowRoot?.querySelector('[data-role="plan-goal"]')?.textContent === goal
      ), LONG_GOAL), 30_000);
    }
    await capture(page, observer, results, 'long-goal', { longGoalCodePoints: 278 });

    if (VERSION === 'B') {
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
    }
    await capture(page, observer, results, 'service-failure', {
      injectedHttpStatus: VERSION === 'B' ? 503 : null,
    });

    if (VERSION === 'B') await page.unroute('**/api/team-plans');
    const roster = await growRoster(observer);
    let selection = null;
    if (VERSION === 'B') {
      await waitFor('TeamPlan 主控列出 12 位角色', () => page.evaluate(() => (
        document.querySelector('strat-team-onboarding')?.shadowRoot?.querySelectorAll('[data-role="lead-select"] option').length >= 12
      )), 30_000);
      selection = await selectLastLead(page);
      must(selection.optionCount >= 12 && !selection.disabled, `大名册主控选择不可用：${JSON.stringify(selection)}`);
      await setGoal(page, LARGE_GOAL);
      await preview(page);
      await waitFor('角色12 成为真实 TeamPlan 主控', () => page.evaluate(() => (
        document.querySelector('strat-team-onboarding')?.plan?.lead?.characterName === '角色12'
      )), 30_000);
    }
    await capture(page, observer, results, 'large-roster', {
      roster,
      setupCharacterCreateCommands: EXTRA_ROSTER.length,
      selection,
    });
    must(results.length === SCENARIOS.length, `场景不完整：${results.map((item) => item.scenario).join(', ')}`);
  } finally {
    fs.writeFileSync(path.join(OUTPUT_DIR, 'evidence.json'), `${JSON.stringify({
      version: VERSION,
      commit: COMMIT,
      appUrl: APP_URL,
      worldSyncUrl: WORLD_SYNC_URL,
      fakeCli: 'the same e2e-tests/demo-flow/fake-claude.mjs copied as claude and codex; initial which discovery is gated until the empty capture completes',
      fakeCliDiscoveryGatedUntilAfterEmpty: true,
      roster: ['衡镜', '拾薪', ...EXTRA_ROSTER.map((character) => character.name)],
      normalGoal: NORMAL_GOAL,
      longGoal: LONG_GOAL,
      largeGoal: VERSION === 'B' ? LARGE_GOAL : null,
      scenarios: results,
    }, null, 2)}\n`);
    if (browser) await browser.close();
    observer.close();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? (error.stack ?? error.message) : String(error));
  process.exitCode = 1;
});

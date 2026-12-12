#!/usr/bin/env node
/**
 * 昼夜 A/B 证据捕获（mission_1796651148230_5）。
 *
 * what：同一个战场、同一批数据、同一个视角，昼 / 夜各截一张。
 * how：复用仓内既有 e2e 夹具（e2e-tests/lib/service-harness.mjs + qa-full-flow 的 service / vite）
 *   —— 自己的端口、临时 DATA_DIR、临时沙盒根，**不碰用户的 7523/7524/9222 与真实库**；
 *   数据是真链路造的（task.assign 真命令 → core 状态机 → 真 spawn 假 claude 干活）。
 * why 两次加载而不是同页切：模式在**启动时**由 URL 覆盖参数定档，两次加载各自从同一初态出发
 *   ⇒ 相机位姿与数据完全同源，只有灯光不同（这才是「同一套建模换灯光」的证据）。
 *
 * 用法：node reports/ui-ab/2026-12-12-daynight/ab-capture-daynight.mjs
 * 产出：day.png / night.png / day-detail.png / night-detail.png / capture-state.json
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

import { chromium } from 'playwright';

import {
  killTree,
  launch,
  log,
  must,
  portFree,
  printSummary,
  waitFor,
} from '../../../e2e-tests/lib/service-harness.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..', '..', '..');
const TSX = path.join(REPO, 'node_modules', '.bin', 'tsx');
const TSCONFIG = path.join(REPO, 'tsconfig.json');
const SERVICE_PROCESS = path.join(REPO, 'e2e-tests', 'qa-full-flow', 'qa-service-process.ts');
const VITE_SERVER = path.join(HERE, 'capture-vite-server.ts');
const FAKE_CLAUDE_SRC = path.join(REPO, 'e2e-tests', 'demo-flow', 'fake-claude.mjs');
/** 「按住不放」的替身：让任务停在 running ⇒ 窗光「推进/待批」（琥珀）那一态在截图时亮着。 */
const HOLD_CLAUDE_SRC = path.join(HERE, 'fake-claude-hold.mjs');
const INSTANCE_A = path.join(REPO, 'e2e-tests', 'fixtures', 'm2-instance-a');
const INSTANCE_B = path.join(REPO, 'e2e-tests', 'fixtures', 'm2-instance-b');

/** 用户实例端口（永远不碰）。 */
const USER_PORTS = [7523, 7524, 7525, 9222];
const VITE_PORT_RANGE = [7600, 7699];
const SERVICE_PORT_RANGE = [7800, 7899];
const VIEWPORT = { width: 1440, height: 900 };
/** 场景稳定等待（ms）：状态齐了再等一会儿，让相机取景与逐窗点亮都落定。 */
const SETTLE_MS = 4000;

async function pickFreePort(range, taken) {
  for (let port = range[0]; port <= range[1]; port += 1) {
    if (USER_PORTS.includes(port) || taken.has(port)) continue;
    if (await portFree(port)) return port;
  }
  throw new Error(`区间 ${range[0]}-${range[1]} 里没有空闲端口`);
}

/** 页面侧：读世界态快照（走组合根的 dev 调试句柄）。 */
async function snapshot(page) {
  return page.evaluate(() => window.__srfApp?.snapshot?.() ?? null);
}

/** 页面侧：派一条真 HudCommand（task.assign / task.cancel）。 */
async function dispatch(page, command) {
  return page.evaluate((cmd) => window.__srfApp?.emitCommand?.(cmd) ?? 'no-handle', command);
}

/**
 * 关掉首启向导（它整屏盖着战场 —— 截图必须拍到战场本身）。
 * why 要点它自己的「跳过引导」：那是真用户路径；点不到才退回摘掉宿主节点。
 */
async function dismissOnboarding(page) {
  const skip = page.getByText('跳过引导').first();
  if ((await skip.count()) > 0) {
    await skip.click({ timeout: 5000 }).catch(() => undefined);
    await new Promise((resolve) => setTimeout(resolve, 800));
  }
  const still = await page.evaluate(() =>
    Boolean(document.querySelector('#onboarding-host')?.children.length),
  );
  if (still) {
    await page.evaluate(() => {
      document.querySelector('#onboarding-host')?.remove();
    });
  }
}

/** 任务态摘要（只要 id + 状态）。 */
function taskSummary(state) {
  return (state?.tasks ?? []).map((task) => ({
    id: task.id,
    status: task.status,
    prompt: String(task.prompt ?? ''),
  }));
}

async function main() {
  const taken = new Set();
  const vitePort = await pickFreePort(VITE_PORT_RANGE, taken);
  taken.add(vitePort);
  const servicePort = await pickFreePort(SERVICE_PORT_RANGE, taken);

  const workdir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-daynight-ab-'));
  const sandboxRoot = path.join(workdir, 'sandbox');
  const instanceBRoot = path.join(workdir, 'instance-b');
  const dataDir = path.join(workdir, 'data');
  const fakeBin = path.join(workdir, 'bin');
  fs.mkdirSync(sandboxRoot, { recursive: true });
  fs.mkdirSync(fakeBin, { recursive: true });
  fs.cpSync(INSTANCE_A, sandboxRoot, { recursive: true });
  fs.cpSync(INSTANCE_B, instanceBRoot, { recursive: true });
  // PATH 首位放一个**分发器**：普通 prompt 走仓内 fake-claude（400ms 干完），
  // 带 E2E_HOLD 的 prompt 走按住不放的替身（任务停在 running ⇒ 琥珀窗光那态抓得到）。
  const fakeClaude = path.join(fakeBin, 'claude');
  fs.writeFileSync(
    fakeClaude,
    [
      '#!/bin/sh',
      'for arg in "$@"; do',
      '  case "$arg" in',
      `    *E2E_HOLD*) exec node ${JSON.stringify(HOLD_CLAUDE_SRC)} "$@" ;;`,
      '  esac',
      'done',
      `exec node ${JSON.stringify(FAKE_CLAUDE_SRC)} "$@"`,
      '',
    ].join('\n')
  );
  fs.chmodSync(fakeClaude, 0o755);
  log(`临时工作目录 ${workdir}`);

  let service = null;
  let vite = null;
  let browser = null;
  let page = null;
  const errors = [];
  const consoleLines = [];

  try {
    service = launch('ab-service', TSX, ['--tsconfig', TSCONFIG, SERVICE_PROCESS], {
      cwd: sandboxRoot,
      env: {
        PORT: String(servicePort),
        WS_PORT: String(servicePort),
        DATA_DIR: dataDir,
        BIND_ADDRESS: '127.0.0.1',
        NOCO_ENABLED: 'false',
        SX_QA_PORT: String(servicePort),
        SX_QA_DATA_DIR: dataDir,
        SX_QA_SANDBOX_ROOT: sandboxRoot,
        SX_QA_INSTANCE_B_ROOT: instanceBRoot,
        PATH: `${fakeBin}${path.delimiter}${process.env.PATH ?? ''}`,
      },
    });
    await waitFor(
      'service 进程就绪',
      () => service.output.some((line) => line.includes('SX_QA_SERVICE_READY')),
      { timeoutMs: 120_000, intervalMs: 200 }
    );

    vite = launch('ab-vite', TSX, ['--tsconfig', TSCONFIG, VITE_SERVER], {
      cwd: REPO,
      env: {
        SX_QA_VITE_PORT: String(vitePort),
        SX_QA_SERVICE_PORT: String(servicePort),
      },
    });
    await waitFor(
      'vite dev server 就绪',
      () => vite.output.some((line) => line.includes('SX_QA_VITE_READY')),
      { timeoutMs: 150_000, intervalMs: 250 }
    );

    browser = await chromium.launch({
      executablePath: '/usr/bin/chromium',
      headless: true,
      args: ['--no-sandbox'],
    });
    const context = await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: 1 });
    await context.addInitScript((url) => {
      window.electronAPI = { env: { STRATIX_WORLD_SYNC_URL: url } };
    }, `ws://127.0.0.1:${servicePort}/ws/world-sync`);

    page = await context.newPage();
    page.on('pageerror', (error) => errors.push(String(error).slice(0, 400)));
    page.on('console', (msg) => {
      consoleLines.push(`[${msg.type()}] ${msg.text().slice(0, 300)}`);
    });
    page.on('requestfailed', (request) => {
      consoleLines.push(`[requestfailed] ${request.url().slice(0, 160)}`);
    });

    // ===== 第一次加载（白天）：先把数据造出来 =====
    await page.goto(`http://127.0.0.1:${vitePort}/?stratix-day-night=day`, {
      waitUntil: 'domcontentloaded',
    });
    await waitFor(
      '组合根就绪（window.__srfApp）',
      async () => Boolean(await snapshot(page)),
      { timeoutMs: 60_000, intervalMs: 300 }
    );
    const before = await snapshot(page);
    let characters = before.characters ?? [];
    if (characters.length === 0) {
      // 名册空（夹具的 roster 在这套 service 装配下没被物化）⇒ 走**真命令**建三个角色。
      // why 用真命令而不是往 store 里塞：角色要走 core 的建档校验与广播，落库也是真的。
      for (const name of ['夜班工匠 甲', '夜班工匠 乙', '夜班工匠 丙']) {
        await dispatch(page, {
          type: 'character.create',
          name,
          agentKind: 'claude-code',
          skinId: 'default',
        });
      }
      characters = await waitFor(
        '角色建档落地（character.create 真命令）',
        async () => {
          const state = await snapshot(page);
          const list = state?.characters ?? [];
          return list.length >= 3 ? list : false;
        },
        { timeoutMs: 60_000, intervalMs: 500 }
      );
    }
    must('场上有角色', characters.length > 0, `characters=${characters.length}`);
    // 向导整屏盖着战场 ⇒ 先关掉它，再造数据。
    await dismissOnboarding(page);

    // 造四种任务态：正常（完成）/ 带 E2E_FAIL（失败）/ 排队中取消（取消）/ 按住不放（推进中）。
    // why 第三单派给**同一个角色**：它会排队等第一单跑完 ⇒ 有一段可观测的 queued 窗口 ⇒ 真取消。
    // why 第四单带 E2E_HOLD：替身按住不放 ⇒ 任务停在 running ⇒ 琥珀（推进/待批）那一态亮着。
    // why 每单 prompt 带不同标记：两单派给同一个角色，光看 status 分不出谁是谁 ⇒ 按标记认领。
    const plan = [
      { key: 'done', characterId: characters[0].id, prompt: '请回复一句 READY（不要做任何其他操作）。' },
      { key: 'fail', characterId: characters[1].id, prompt: '请回复一句 READY。 E2E_FAIL' },
      { key: 'cancel', characterId: characters[0].id, prompt: '请回复一句 READY（不要做任何其他操作）。 E2E_DROP' },
      { key: 'hold', characterId: characters[2].id, prompt: '请回复一句 READY。 E2E_HOLD' },
    ];
    for (const item of plan) {
      await dispatch(page, { type: 'task.assign', characterId: item.characterId, prompt: item.prompt });
    }
    log(`已派 ${plan.length} 单（真命令 task.assign）`);

    // 取消那一单排队中的任务（取消态要真走 task.cancel 命令）。
    const cancellable = await waitFor(
      '出现排队中的任务',
      async () => {
        const state = await snapshot(page);
        const queued = (state?.tasks ?? []).find(
          (task) => task.status === 'queued' && String(task.prompt ?? '').includes('E2E_DROP')
        );
        return queued ?? false;
      },
      { timeoutMs: 60_000, intervalMs: 50 }
    );
    await dispatch(page, { type: 'task.cancel', taskId: cancellable.id });
    log(`已取消一单：${cancellable.id}`);

    // 四态各就各位：完成 / 失败 / 取消 落终态，按住不放那单停在 running。
    const settled = await waitFor(
      '四态各就各位（完成 / 失败 / 取消 终态 + 推进中 running）',
      async () => {
        const state = await snapshot(page);
        const tasks = state?.tasks ?? [];
        if (tasks.length < plan.length) return false;
        const statusOf = (needle) =>
          tasks.find((task) => String(task.prompt ?? '').includes(needle))?.status ?? null;
        const ok =
          statusOf('E2E_FAIL') === 'failed' &&
          statusOf('E2E_DROP') === 'cancelled' &&
          statusOf('E2E_HOLD') === 'running' &&
          tasks.some(
            (task) =>
              task.status === 'completed' && !String(task.prompt ?? '').includes('E2E_')
          );
        return ok ? state : false;
      },
      { timeoutMs: 180_000, intervalMs: 500 }
    );
    const dayState = settled;
    const dayTasks = taskSummary(dayState);
    log(`任务终态：${JSON.stringify(dayTasks)}`);
    must('战场上有任务（建筑层有东西可画）', dayTasks.length > 0, `tasks=${dayTasks.length}`);

    await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
    await page.screenshot({ path: path.join(HERE, 'day.png') });
    await zoomIn(page);
    await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
    await page.screenshot({ path: path.join(HERE, 'day-detail.png') });
    log('白天两屏已存（day.png / day-detail.png）');

    // ===== 第二次加载（夜里）：同一批数据、同一视角 =====
    await page.goto(`http://127.0.0.1:${vitePort}/?stratix-day-night=night`, {
      waitUntil: 'domcontentloaded',
    });
    await waitFor(
      '组合根就绪（夜里档）',
      async () => Boolean(await snapshot(page)),
      { timeoutMs: 60_000, intervalMs: 300 }
    );
    const nightState = await waitFor(
      '同一批任务到齐（id 逐条相同、状态逐条相同）',
      async () => {
        const state = await snapshot(page);
        const tasks = taskSummary(state);
        if (tasks.length !== dayTasks.length) return false;
        const same = tasks.every((task) =>
          dayTasks.some((item) => item.id === task.id && item.status === task.status)
        );
        if (!same) return false;
        const terminal = tasks.filter((task) =>
          ['completed', 'failed', 'cancelled'].includes(task.status)
        );
        return terminal.length === tasks.length - 1 ? state : false;
      },
      { timeoutMs: 120_000, intervalMs: 1000 }
    );
    must(
      '两屏是同一批数据（任务 id 逐条相同）',
      true,
      `day=${JSON.stringify(dayTasks)} night=${JSON.stringify(taskSummary(nightState))}`
    );
    await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
    await page.screenshot({ path: path.join(HERE, 'night.png') });
    await zoomIn(page);
    await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
    await page.screenshot({ path: path.join(HERE, 'night-detail.png') });
    log('夜里两屏已存（night.png / night-detail.png）');

    const mode = await page.evaluate(() =>
      document.documentElement.getAttribute('data-srf-time-mode'),
    );
    must('HUD 侧模式标记 = night（app 层偏好读口生效）', mode === 'night', `mode=${mode}`);

    fs.writeFileSync(
      path.join(HERE, 'capture-state.json'),
      JSON.stringify(
        {
          capturedAt: new Date().toISOString(),
          viewport: VIEWPORT,
          characters: characters.map((character) => ({ id: character.id, name: character.name })),
          tasks: dayTasks,
          hudTimeMode: mode,
          pageErrors: errors,
        },
        null,
        2
      )
    );
    must('页面无未捕获异常', errors.length === 0, errors.join(' | '));
    printSummary('昼夜 A/B 证据已就绪（昼 / 夜各两屏 + 同数据同视角）');
    return 0;
  } catch (error) {
    console.error('[ab] 失败：', error);
    if (typeof page !== 'undefined' && page) {
      try {
        const diag = await page.evaluate(() => ({
          url: location.href,
          title: document.title,
          hasApp: Boolean(window.__srfApp),
          bootError: document.querySelector('#boot-error')?.textContent?.slice(0, 600) ?? null,
          bodyHead: document.body?.innerText?.slice(0, 400) ?? null,
          canvas: document.querySelectorAll('canvas').length,
        }));
        console.error('[ab] 页面诊断：', JSON.stringify(diag, null, 1));
      } catch (probeError) {
        console.error('[ab] 诊断探针也失败了：', String(probeError));
      }
    }
    console.error('[ab] 页面 console 末 40 行：');
    for (const line of consoleLines.slice(-40)) console.error('   ', line);
    console.error('[ab] 页面异常：', errors.slice(0, 10));
    console.error('[ab] vite 输出末 30 行：');
    for (const line of (vite?.output ?? []).slice(-30)) console.error('   ', String(line).slice(0, 300));
    console.error('[ab] service 输出末 20 行：');
    for (const line of (service?.output ?? []).slice(-20)) console.error('   ', String(line).slice(0, 300));
    return 1;
  } finally {
    if (browser) await browser.close().catch(() => undefined);
    if (vite) killTree(vite.pid);
    if (service) killTree(service.pid);
    fs.rmSync(workdir, { recursive: true, force: true });
  }
}

/** 滚轮放大战场（固定坐标 ⇒ 两次加载同一位置，便于对照）。 */
async function zoomIn(page) {
  await page.mouse.move(VIEWPORT.width / 2, VIEWPORT.height / 2);
  for (let step = 0; step < 8; step += 1) {
    await page.mouse.wheel(0, -240);
    await new Promise((resolve) => setTimeout(resolve, 120));
  }
}

const code = await main();
process.exit(code);

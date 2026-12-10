/**
 * M0 真实验收：隔离 gateway + 真实子进程任务 + 正式 Vite 入口 + Playwright。
 * completed/failed/running 都由 core/task-service 真实执行落库；回放只读结果信封和会话。
 * 运行：mise exec -- npx tsx scripts/demo-mode-m0-acceptance.ts
 */

import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';

import { createNodeProcessFactory } from '../src/app/services/cli-transport/node-process';
import { createCliTransport } from '../src/app/services/cli-transport/runtime';
import type { CliAdapter, CliProcessHandle } from '../src/app/services/cli-transport/transport';
import type { TaskResultEnvelope } from '../src/app/services/task-result';
import type { TaskTransportFactory } from '../src/app/services/task-service';
import { startGatewayService, type GatewayServiceInstance } from '../src/stratix-gateway/index';

const ROOT = path.resolve(__dirname, '..');
const OUTPUT = path.join(ROOT, 'reports', 'demo-mode-m0');
const PORT = 7724;
const WS_PORT = 7725;
const VITE_PORT = 7533;
const BASE = `http://127.0.0.1:${PORT}`;
let sequence = 0;
let acceptanceSucceeded = false;
const liveTaskProcesses = new Set<CliProcessHandle>();

const TASK_PROCESS_SOURCE = String.raw`
const fs = require('fs');
const mode = process.argv[1];
if (mode === 'running') {
  fs.writeFileSync('m0-running.txt', 'still running\n');
  console.log('M0 running task is active');
  setTimeout(() => { console.log('M0 running task finished'); }, 60000);
} else {
  setTimeout(() => {
    if (mode === 'failed') {
      fs.writeFileSync('m0-failed.txt', 'real failed task evidence\n');
      console.error('M0 intentional nonzero exit: validation failed');
      process.exit(7);
    }
    fs.writeFileSync('m0-completed.txt', 'real completed task evidence\n');
    console.log('M0 real subprocess completed\nTests: 2 passed, 0 failed, 1 skipped');
  }, 150);
}
`;

function transportFactory(): TaskTransportFactory {
  const nodeFactory = createNodeProcessFactory();
  const factory = ((command, args, options) => {
    const handle = nodeFactory(command, args, options);
    liveTaskProcesses.add(handle);
    void handle.exit.finally(() => { liveTaskProcesses.delete(handle); });
    return handle;
  }) satisfies typeof nodeFactory;
  return () => {
    const adapter: CliAdapter = {
      kind: 'claude',
      binary: process.execPath,
      outputMode: 'text',
      buildArgs: (prompt) => {
        const mode = prompt.includes('M0_ACCEPT_RUNNING')
          ? 'running'
          : prompt.includes('M0_ACCEPT_FAIL') ? 'failed' : 'completed';
        return ['-e', TASK_PROCESS_SOURCE, mode];
      },
      parseLine: () => [],
    };
    return createCliTransport(adapter, { factory });
  };
}

async function mcp<T = Record<string, unknown>>(tool: string, args: Record<string, unknown>): Promise<T> {
  const response = await fetch(`${BASE}/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0', id: ++sequence, method: 'tools/call',
      params: { name: tool, arguments: args },
    }),
  });
  const frame = await response.json() as {
    error?: unknown;
    result?: { structuredContent?: { ok: boolean; data?: T; error?: { message?: string } } };
  };
  assert.equal(response.ok, true, `${tool} HTTP ${response.status}`);
  assert.equal(frame.error, undefined, `${tool} protocol ${JSON.stringify(frame.error)}`);
  const envelope = frame.result?.structuredContent;
  assert.ok(envelope, `${tool} missing envelope`);
  assert.equal(envelope.ok, true, `${tool}: ${envelope.error?.message ?? 'failed'}`);
  return envelope.data as T;
}

async function result(taskId: string, wait = false): Promise<TaskResultEnvelope> {
  const url = wait
    ? `${BASE}/api/tasks/${encodeURIComponent(taskId)}/wait?timeout=30000`
    : `${BASE}/api/tasks/${encodeURIComponent(taskId)}/result`;
  const response = await fetch(url);
  const body = await response.json() as {
    success: boolean;
    error?: string;
    data: TaskResultEnvelope | { result: TaskResultEnvelope };
  };
  assert.equal(response.ok, true, `${taskId}: ${body.error ?? response.status}`);
  return 'result' in body.data ? body.data.result : body.data;
}

async function assign(characterId: string, prompt: string): Promise<string> {
  const assigned = await mcp<{ task_id: string }>('stratix_task_assign', {
    character: characterId,
    prompt,
    origin: 'script',
    workspace: { retain: true },
  });
  return assigned.task_id;
}

async function waitForDetectedAgent(timeoutMs = 20_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const registry = await mcp<{ agents: Array<{ kind: string; installed: boolean }> }>('stratix_registry', {});
    if (registry.agents.some((agent) => agent.installed)) return;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error('等待真实 claude CLI 检测就绪超时');
}

async function portFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.unref();
    server.once('error', () => resolve(false));
    server.listen(port, '127.0.0.1', () => server.close(() => resolve(true)));
  });
}

async function waitHttp(url: string, timeoutMs = 30_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let lastError: unknown;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url);
      if (response.ok) return;
      lastError = new Error(`HTTP ${response.status}`);
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`等待 ${url} 超时：${String(lastError)}`);
}

async function enableDemo(page: Page): Promise<void> {
  await page.locator('[data-role="overflow"]').click({ noWaitAfter: true });
  await page.locator('[data-role="demo"]').click({ noWaitAfter: true });
  await page.locator('strat-demo-playback:not([hidden])').waitFor();
}

async function dismissOnboarding(page: Page): Promise<void> {
  const screen = page.locator('strat-onboarding-screen');
  if (await screen.count() === 0 || !await screen.isVisible()) return;
  await page.locator('strat-onboarding-screen [data-action="skip"]').click({ noWaitAfter: true });
  await screen.waitFor({ state: 'detached', timeout: 5000 });
}

async function installStageRecorder(page: Page): Promise<void> {
  // 用源码字符串注入，避免 tsx 的 keepNames helper（__name）泄进浏览器闭包。
  await page.evaluate(`(() => {
    const host = document.querySelector('strat-demo-playback');
    const stage = host && host.shadowRoot && host.shadowRoot.querySelector('[data-role="stage-name"]');
    if (!stage) throw new Error('stage recorder target missing');
    window.__m0Stages = [];
    function record() {
      const text = (stage.textContent || '').trim();
      const list = window.__m0Stages;
      if (text && list[list.length - 1] !== text) list.push(text);
    }
    new MutationObserver(record).observe(stage, { childList: true, characterData: true, subtree: true });
    record();
  })()`);
}

async function stages(page: Page): Promise<string[]> {
  return page.evaluate(`window.__m0Stages || []`) as Promise<string[]>;
}

async function replayAndExport(
  page: Page,
  envelope: TaskResultEnvelope,
  label: 'completed' | 'failed',
): Promise<{ stages: string[]; reportText: string; png: string; sha256: string; screenshot: string }> {
  await dismissOnboarding(page);
  await installStageRecorder(page);
  await page.locator('strat-demo-playback [data-role="task-id"]').fill(envelope.taskId);
  await page.locator('strat-demo-playback [data-role="load"]').click({ noWaitAfter: true });
  // 上一任务的终态可能还留在 DOM；从本次点击之后开始记录本次四段。
  await page.evaluate(`window.__m0Stages = []`);
  const report = page.locator('strat-demo-playback [data-role="battle-report"]');
  await report.waitFor({ state: 'visible', timeout: 25_000 });
  const reportText = (await report.textContent()) ?? '';
  assert.ok(reportText.includes(envelope.status.toUpperCase()), `${label} 终态不一致：${reportText}`);
  assert.ok(reportText.includes(envelope.characterId), `${label} 角色不一致`);
  if (envelope.workspace) assert.ok(reportText.includes(envelope.workspace.branch), `${label} 分支不一致`);
  const screenshot = path.join(OUTPUT, `${label}-replay.png`);
  await dismissOnboarding(page);
  await page.screenshot({ path: screenshot, fullPage: true });
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('strat-demo-playback [data-role="export"]').click({ noWaitAfter: true }),
  ]);
  const png = path.join(OUTPUT, `${label}-battle-report.png`);
  await download.saveAs(png);
  const bytes = await fs.readFile(png);
  assert.deepEqual([...bytes.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  assert.ok(bytes.length > 1000, `${label} PNG 异常小：${bytes.length}`);
  const observedStages = await stages(page);
  for (const expected of ['接单', '施工', '验证', '完工 / 失败']) {
    assert.ok(observedStages.includes(expected), `${label} 缺少阶段 ${expected}：${observedStages.join(' → ')}`);
  }
  return {
    stages: observedStages,
    reportText,
    png,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    screenshot,
  };
}

async function main(): Promise<void> {
  for (const port of [PORT, WS_PORT, VITE_PORT]) {
    assert.equal(await portFree(port), true, `端口 ${port} 被占用；验收不会碰既有进程`);
  }
  await fs.mkdir(OUTPUT, { recursive: true });
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'stratix-m0-acceptance-'));
  process.env.PORT = String(PORT);
  process.env.WS_PORT = String(WS_PORT);
  process.env.NOCO_ENABLED = 'false';
  let gateway: GatewayServiceInstance | null = null;
  let vite: ChildProcess | null = null;
  let browser: Browser | null = null;
  try {
    gateway = await startGatewayService({
      port: PORT,
      bindAddress: '127.0.0.1',
      dataDir,
      mode: 'embedded',
      serviceTransport: transportFactory(),
      copilotEnabled: false,
    });
    await waitForDetectedAgent();
    const character = await mcp<{ character_id: string }>('stratix_character_create', {
      name: 'M0真实验收 Agent', archetype: 'claude-code',
    });
    const completedId = await assign(character.character_id, 'M0_ACCEPT_OK 战报卡真实改动与验证');
    const completed = await result(completedId, true);
    assert.equal(completed.status, 'completed');
    const failedId = await assign(character.character_id, 'M0_ACCEPT_FAIL 真实非零退出失败');
    const failed = await result(failedId, true);
    assert.equal(failed.status, 'failed');
    assert.equal(failed.failureCode, 'nonzero_exit');
    const runningId = await assign(character.character_id, 'M0_ACCEPT_RUNNING 回放期间保持运行');
    const runningBefore = await result(runningId);
    assert.equal(runningBefore.status, 'running');

    vite = spawn(process.execPath, [
      path.join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js'),
      '--host', '127.0.0.1', '--port', String(VITE_PORT), '--strictPort',
    ], {
      cwd: ROOT,
      env: {
        ...process.env,
        STRATIX_REMOTE: '1',
        STRATIX_WORLD_SYNC_URL: `ws://127.0.0.1:${PORT}/ws/world-sync`,
        STRATIX_ONBOARDING_FORCE: '',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: true,
    });
    vite.stdout?.on('data', () => undefined);
    vite.stderr?.on('data', (chunk) => process.stderr.write(chunk));
    await waitHttp(`http://127.0.0.1:${VITE_PORT}/`);

    browser = await chromium.launch({
      headless: true,
      executablePath: process.env.CHROMIUM_PATH ?? '/usr/bin/chromium',
      args: ['--no-sandbox'],
    });
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      acceptDownloads: true,
    });
    const page = await context.newPage();
    page.on('pageerror', (error) => { console.error('[renderer pageerror]', error); });
    page.on('console', (message) => {
      if (message.type() === 'error') console.error('[renderer console]', message.text());
    });
    const readRequests: string[] = [];
    page.on('request', (request) => {
      if (request.url().includes('/api/tasks/') || request.url().includes('/api/storage/sessions')) {
        readRequests.push(`${request.method()} ${request.url()}`);
      }
    });
    await page.goto(`http://127.0.0.1:${VITE_PORT}/`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => Boolean((window as unknown as { __srfApp?: unknown }).__srfApp));
    await page.locator('#battlefield canvas').waitFor({ timeout: 30_000 });
    // 首屏即 RTS 画布（task_224 / task_226：Atlas 页已下线，见 docs/DEPRECATION-atlas.md）：
    // 打开顶栏「项目」抽屉确认管理入口在、保留现场，再进入后续回放。
    const drawerToggle = page.locator('[data-role="project-drawer-toggle"]').first();
    await drawerToggle.waitFor({ state: 'visible', timeout: 15_000 });
    await drawerToggle.click();
    const drawer = page.locator('strat-project-drawer').first();
    await drawer.locator('[data-role="project-list"] [data-role="project-row"]').first()
      .waitFor({ state: 'visible', timeout: 15_000 });
    assert.equal(await drawerToggle.getAttribute('aria-expanded'), 'true');
    await page.waitForTimeout(1000);
    const projectDrawerScreenshot = path.join(OUTPUT, 'project-drawer-running-task.png');
    await dismissOnboarding(page);
    await page.screenshot({ path: projectDrawerScreenshot, fullPage: true });
    await page.keyboard.press('Escape');
    await drawer.waitFor({ state: 'hidden', timeout: 15_000 });
    assert.equal((await result(runningId)).status, 'running');
    await enableDemo(page);
    const completedEvidence = await replayAndExport(page, completed, 'completed');
    const runningAfterCompleted = await result(runningId);
    assert.equal(runningAfterCompleted.status, 'running');
    const failedEvidence = await replayAndExport(page, failed, 'failed');
    const runningAfterFailed = await result(runningId);
    assert.equal(runningAfterFailed.status, 'running');

    // 只读拦截：从同一个公开命令口尝试派单，必须被 demo guard 吃掉，任务总数不变。
    const beforeWrite = await mcp<{ totals: { tasks: number } }>('stratix_world_snapshot', {
      filters: { domains: ['tasks'], limit: 100 },
    });
    await page.evaluate((characterId) => {
      (window as unknown as { __srfApp: { emitCommand(command: unknown): void } }).__srfApp.emitCommand({
        type: 'task.assign', characterId, prompt: 'M0_READ_ONLY_MUST_NOT_RUN',
      });
    }, character.character_id);
    await page.locator('strat-demo-playback [data-role="status"]').filter({ hasText: 'task.assign' }).waitFor();
    const afterWrite = await mcp<{ totals: { tasks: number } }>('stratix_world_snapshot', {
      filters: { domains: ['tasks'], limit: 100 },
    });
    assert.equal(afterWrite.totals.tasks, beforeWrite.totals.tasks);
    assert.ok(readRequests.every((line) => line.startsWith('GET ')), readRequests.join('\n'));

    // Esc 退出演示；最终再读一次 running，覆盖回放 + 项目抽屉 + 只读拦截全过程。
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('strat-demo-playback').evaluate((element) => element.hidden), true);
    const runningFinal = await result(runningId);
    assert.equal(runningFinal.status, 'running');

    const evidence = {
      ok: true,
      generatedAt: new Date().toISOString(),
      dataDir,
      characterId: character.character_id,
      completed: { envelope: completed, ...completedEvidence },
      failed: { envelope: failed, ...failedEvidence },
      running: { before: runningBefore, afterCompleted: runningAfterCompleted, afterFailed: runningAfterFailed, final: runningFinal },
      readonly: {
        tasksBefore: beforeWrite.totals.tasks,
        tasksAfter: afterWrite.totals.tasks,
        requests: readRequests,
      },
      projectDrawer: { taskId: runningId, screenshot: projectDrawerScreenshot },
    };
    await fs.writeFile(path.join(OUTPUT, 'acceptance.json'), JSON.stringify(evidence, null, 2));
    acceptanceSucceeded = true;
    console.log(JSON.stringify({
      ok: true,
      completed: { taskId: completedId, status: completed.status, stages: completedEvidence.stages, png: completedEvidence.png },
      failed: { taskId: failedId, status: failed.status, failureCode: failed.failureCode, stages: failedEvidence.stages, png: failedEvidence.png },
      running: { taskId: runningId, before: runningBefore.status, final: runningFinal.status },
      readonly: { tasksBefore: beforeWrite.totals.tasks, tasksAfter: afterWrite.totals.tasks, getRequests: readRequests.length },
      projectDrawer: { taskId: runningId, screenshot: projectDrawerScreenshot },
      report: path.join(OUTPUT, 'acceptance.json'),
    }, null, 2));
  } finally {
    await browser?.close();
    if (vite?.pid) {
      try { process.kill(-vite.pid, 'SIGTERM'); } catch { /* already stopped */ }
    }
    await gateway?.close();
    for (const handle of liveTaskProcesses) handle.killTree();
    liveTaskProcesses.clear();
    if (acceptanceSucceeded && process.env.SX_M0_KEEP !== '1') {
      await fs.rm(dataDir, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 })
        .catch((error: unknown) => { console.warn(`验收临时目录清理降级为保留：${String(error)}`); });
    } else {
      console.log(`验收数据保留：${dataDir}`);
    }
  }
}

main().then(() => {
  process.exit(0);
}).catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});

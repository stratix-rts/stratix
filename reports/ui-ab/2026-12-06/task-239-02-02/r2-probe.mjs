import assert from 'node:assert/strict';
import { readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { createServer } from 'vite';

const out = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(out, '../../../..');
const cacheDir = path.join(out, '.vite-r2-probe');
const candidate = process.env.CANDIDATE_HEAD ?? 'autopilot/task-239-02-02-focus-r2';
const fixtureHtml = `<!doctype html>
<html lang="zh-CN"><head><meta charset="UTF-8"><title>R2 focus navigation probe</title></head><body>
<script type="module">
import { emitWorldEvent, onWorldEvent } from '/src/core/bus.ts';
import { createStore } from '/src/core/store.ts';
import { createWorldFocusNavigation } from '/src/app/services/world-focus-navigation.ts';

const project = (id) => ({ id: 'spx_' + id, name: id, description: '', formatVersion: 1 });
const instance = (id) => ({
  instanceId: id, projectId: 'spx_' + id, path: '/fixture/' + id, title: id,
  lastOpenedAt: 1, pinned: false, archived: false, status: 'idle',
});
const unit = (id, instanceId) => ({
  id, name: id, status: 'idle', missionId: null, power: 1,
  characterId: 'chr_agent', instanceId,
});
const task = (id, instanceId) => ({
  id, characterId: 'chr_agent', prompt: '真实任务 ' + id, status: 'running',
  createdAt: 1, startedAt: 1, endedAt: null, output: '', instanceId,
});
const initial = {
  units: [unit('agent_01', 'wsp_01')], missions: [],
  selection: { unitIds: [], previewUnitIds: [], revision: 0 },
  characters: [], notices: [], links: [], messages: [],
  tasks: [task('task_01', 'wsp_01'), task('task_02', 'wsp_02')],
  projects: [project('wsp_00'), project('wsp_01'), project('wsp_02')],
  projectInstances: [instance('wsp_00'), instance('wsp_01'), instance('wsp_02')],
  activeInstanceId: 'wsp_00',
};
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const commandText = (command) => command.type + (command.instanceId ? ':' + command.instanceId : command.unitId ? ':' + command.unitId : '');

function harness() {
  const store = createStore(initial);
  const commands = [];
  const trace = [];
  const events = [];
  const offWorld = onWorldEvent((event) => {
    events.push(event);
    if (event.type === 'project.changed' || event.type === 'demo.focus') {
      trace.push('event ' + event.type + (event.instanceId ? ':' + event.instanceId : event.taskId ? ':' + event.taskId : ''));
    }
  });
  const navigation = createWorldFocusNavigation({
    getState: store.getState,
    subscribeState: store.subscribe,
    onWorldEvent,
    dispatch: (command) => {
      commands.push(command);
      trace.push('command ' + commandText(command));
    },
    emitWorldEvent,
  });
  return { store, commands, trace, events, navigation, offWorld };
}

async function crossTaskFocus() {
  const h = harness();
  const pending = h.navigation.focus({
    kind: 'task', instanceId: 'wsp_01', taskId: 'task_01', characterId: 'chr_agent',
  });
  h.store.patch({ ...initial, activeInstanceId: 'wsp_01', units: [], tasks: [task('task_01', 'wsp_01')] });
  h.trace.push('state activeInstanceId:wsp_01');
  emitWorldEvent({ type: 'project.changed', instanceId: 'wsp_01' });
  await wait(90);
  await pending;
  const result = {
    activeInstanceId: h.store.getState().activeInstanceId,
    commands: h.commands.map(commandText),
    trace: [...h.trace],
    focusEvents: h.events.filter((event) => event.type === 'demo.focus'),
  };
  h.navigation.dispose();
  h.offWorld();
  return result;
}

async function staleScheduledCallback() {
  const h = harness();
  const first = h.navigation.focus({ kind: 'unit', instanceId: 'wsp_01', unitId: 'agent_01' });
  const firstOutcome = first.then(() => null, (error) => error.name);
  h.store.patch({ ...initial, activeInstanceId: 'wsp_01' });
  h.trace.push('state activeInstanceId:wsp_01');
  emitWorldEvent({ type: 'project.changed', instanceId: 'wsp_01' });
  await wait(25);
  const second = h.navigation.focus({
    kind: 'task', instanceId: 'wsp_02', taskId: 'task_02', characterId: 'chr_agent',
  });
  const firstCancellation = await firstOutcome;
  await wait(30);
  const beforeNewScope = {
    commands: h.commands.map(commandText),
    focusEvents: h.events.filter((event) => event.type === 'unit.focus' || event.type === 'demo.focus'),
  };
  h.store.patch({ ...initial, activeInstanceId: 'wsp_02', units: [], tasks: [task('task_02', 'wsp_02')] });
  h.trace.push('state activeInstanceId:wsp_02');
  emitWorldEvent({ type: 'project.changed', instanceId: 'wsp_02' });
  emitWorldEvent({ type: 'project.changed', instanceId: 'wsp_02' });
  await wait(90);
  await second;
  const result = {
    firstCancellation,
    beforeNewScope,
    activeInstanceId: h.store.getState().activeInstanceId,
    commands: h.commands.map(commandText),
    trace: [...h.trace],
    focusEvents: h.events.filter((event) => event.type === 'unit.focus' || event.type === 'demo.focus'),
  };
  h.navigation.dispose();
  h.offWorld();
  return result;
}

window.runR2Probe = async () => ({
  crossTaskFocus: await crossTaskFocus(),
  staleScheduledCallback: await staleScheduledCallback(),
});
window.fixtureReady = true;
</script></body></html>`;

const server = await createServer({
  root,
  configFile: false,
  cacheDir,
  logLevel: 'error',
  server: { host: '127.0.0.1', port: 7813, strictPort: true },
  plugins: [{
    name: 'r2-focus-navigation-probe',
    configureServer(vite) {
      vite.middlewares.use((request, response, next) => {
        if ((request.url ?? '').split('?')[0] !== '/r2-focus-probe.html') return next();
        response.setHeader('Content-Type', 'text/html; charset=utf-8');
        response.end(fixtureHtml);
      });
    },
  }],
});
const browser = await chromium.launch({ headless: true, executablePath: '/usr/bin/chromium' });
const errors = [];
try {
  await server.listen();
  const page = await browser.newPage();
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('http://127.0.0.1:7813/r2-focus-probe.html');
  await page.waitForFunction(() => window.fixtureReady === true);
  const scenarios = await page.evaluate(() => window.runR2Probe());
  assert.deepEqual(scenarios.crossTaskFocus.commands, ['project.enter:wsp_01']);
  assert.deepEqual(scenarios.crossTaskFocus.trace, [
    'command project.enter:wsp_01',
    'state activeInstanceId:wsp_01',
    'event project.changed:wsp_01',
    'event demo.focus:task_01',
  ]);
  assert.equal(scenarios.staleScheduledCallback.firstCancellation, 'WorldFocusNavigationCancelledError');
  assert.deepEqual(scenarios.staleScheduledCallback.beforeNewScope.focusEvents, []);
  assert.deepEqual(scenarios.staleScheduledCallback.commands, ['project.enter:wsp_01', 'project.enter:wsp_02']);
  assert.deepEqual(scenarios.staleScheduledCallback.focusEvents, [{
    type: 'demo.focus', taskId: 'task_02', characterId: 'chr_agent',
  }]);
  assert.deepEqual(errors, []);
  const capturePath = path.join(out, 'capture.json');
  const capture = JSON.parse(await readFile(capturePath, 'utf8'));
  capture.r2Supplement = {
    generatedBy: 'r2-probe.mjs',
    candidate,
    fixture: '真实 createStore/createWorldFocusNavigation + Chromium；仅补跨项目任务焦点与迟到回调零误投，不重拍 A/B',
    scenarios,
    pageerrorCount: errors.length,
    errors,
  };
  await writeFile(capturePath, JSON.stringify(capture, null, 2) + '\n');
  console.log('R2 focus navigation probe passed: crossTaskFocus, staleScheduledCallback; pageerror=0');
} finally {
  await browser.close();
  await server.close();
  await rm(cacheDir, { recursive: true, force: true });
}

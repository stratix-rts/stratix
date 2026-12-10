import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { createServer } from 'vite';

const out = path.dirname(fileURLToPath(import.meta.url));
const candidateRoot = path.resolve(out, '../../../..');
const baselineRoot = '/home/hotjp/Work/stratix-autopilot';
const baseline = '4f8a03d8de29cc318292267157f10d99febddb01';
const candidate = process.env.CANDIDATE_HEAD ?? 'autopilot/task-239-02-02-focus';

const fixtureHtml = `<!doctype html>
<html lang="zh-CN"><head><meta charset="UTF-8"><style>
  html,body { margin:0; width:100%; height:100%; overflow:hidden; background:#0b1114; }
  #fixture-host { position:absolute; inset:0; }
  #fixture-backdrop { position:absolute; inset:0; display:grid; place-items:center; color:#577078; font:16px monospace; }
  #fixture-evidence { position:fixed; right:12px; bottom:12px; z-index:99999; max-width:min(720px,90vw); max-height:110px; overflow:auto; margin:0; padding:8px 10px; border:1px solid #557078; border-radius:6px; background:rgba(5,12,15,.94); color:#b8d8dc; font:11px/1.45 monospace; white-space:pre-wrap; pointer-events:none; }
</style></head><body>
<div id="fixture-backdrop">RTS 画布 · 隔离测试 WorldState（非生产数据注入）</div>
<div id="fixture-host"></div><pre id="fixture-evidence">fixture ready</pre>
<script type="module">
import defaultCss from '/src/hud/theme/tokens-default.css?inline';
import { emitWorldEvent, onWorldEvent } from '/src/core/bus.ts';
import { createStore } from '/src/core/store.ts';
import { createHudBusAdapter } from '/src/hud/bridge/bus-adapter.ts';
import { createMainScreen } from '/src/hud/screens/main-screen.ts';
import { installLayerTokens } from '/src/hud/theme/layer-tokens.ts';
import { installMotionTokens } from '/src/hud/theme/motion-tokens.ts';
import { createThemeController } from '/src/hud/theme/theme-controller.ts';
import { installVisualTokens } from '/src/hud/theme/visual-tokens.ts';
import { projectOverviewItems } from '/src/world/bridge/bus-adapter.ts';

const candidate = new URLSearchParams(location.search).get('candidate') === '1';
const projects = Array.from({length:32}, (_, index) => ({
  id:'spx_' + index,
  name:index === 0 ? '衡镜项目实例·跨团队统一焦点与超长名称验收·完整标题保留·0123456789·ABCDEFGHIJKLMN' : '项目实例 ' + String(index).padStart(2, '0'),
  description:'', formatVersion:1,
}));
const projectInstances = projects.map((project, index) => ({
  instanceId:'wsp_' + String(index).padStart(2, '0'), projectId:project.id,
  path:'/fixture/' + index, title:project.name, lastOpenedAt:index,
  pinned:false, archived:index === 31, status:index === 31 ? 'archived' : index === 30 ? 'missing' : 'idle',
  missing:index === 30,
}));
const unit = (id, instanceId) => ({id, name:id === 'agent_00' ? '衡镜' : '观澜', status:'idle', missionId:null, power:1, characterId:'chr_' + id, instanceId});
const task = (id, instanceId) => ({id, characterId:'chr_agent_' + (id.endsWith('00') ? '00' : '01'), prompt:'真实任务 ' + id + ' · 统一焦点', status:'running', createdAt:1, startedAt:1, endedAt:null, output:'', instanceId});
const initial = {
  units:[unit('agent_00','wsp_00'), unit('agent_01','wsp_01')], missions:[],
  selection:{unitIds:[],previewUnitIds:[],revision:0},
  characters:[
    {id:'chr_agent_00',name:'衡镜',persona:'',level:2,experience:160,agentKind:'kimi',instanceId:'wsp_00'},
    {id:'chr_agent_01',name:'观澜',persona:'',level:1,experience:0,agentKind:'claude-code',instanceId:'wsp_01'},
  ],
  notices:[],links:[],messages:[],tasks:[task('task_00','wsp_00'),task('task_01','wsp_01')],
  projects,projectInstances,activeInstanceId:'wsp_00',
};
const store = createStore(initial);
const trace = [];
const commands = [];
const evidence = document.getElementById('fixture-evidence');
const renderTrace = () => { evidence.textContent = trace.join('\\n'); };
const themeController = createThemeController({sources:{default:defaultCss,pixel:defaultCss},initial:'default'});
installLayerTokens(); installMotionTokens(); installVisualTokens();
const adapter = createHudBusAdapter({themeController,onState:(handler) => store.subscribe(handler),emitCommand:(command) => {
  commands.push(command); trace.push('command ' + command.type + (command.instanceId ? ':' + command.instanceId : command.unitId ? ':' + command.unitId : '')); renderTrace();
}});
const offWorld = onWorldEvent((event) => {
  if (event.type === 'project.changed' || event.type === 'demo.focus') {
    trace.push('event ' + event.type + (event.instanceId ? ':' + event.instanceId : event.taskId ? ':' + event.taskId : '')); renderTrace();
  }
});
let navigation = null;
if (candidate) {
  const module = await import('/src/app/services/world-focus-navigation.ts');
  navigation = module.createWorldFocusNavigation({
    getState:store.getState,subscribeState:(handler) => adapter.subscribe(handler),onWorldEvent,
    dispatch:(command) => adapter.dispatch(command),emitWorldEvent,
  });
}
const unmountScreen = createMainScreen(adapter,{focusSearch:navigation ? {
  projectOverview:(state) => projectOverviewItems(state),
  onNavigate:(target) => navigation.focus(target),
  onCancelNavigate:() => navigation.cancel(),
} : undefined}).mount(document.getElementById('fixture-host'));
const unmountAdapter = adapter.mount(); store.patch(initial);
trace.push(candidate ? 'B · 真实统一焦点协调器' : 'A · 基线无统一搜索'); renderTrace();
const input = () => document.querySelector('[data-role="focus-search-input"]');
window.fixture = {
  reset() {
    store.patch({...initial});
    commands.length = 0; trace.length = 0;
    trace.push(candidate ? 'B · 真实统一焦点协调器' : 'A · 基线无统一搜索');
    document.documentElement.removeAttribute('data-rts-overview');
    renderTrace();
  },
  search(value) { const el=input(); if (!el) return false; el.value=value; el.dispatchEvent(new Event('input',{bubbles:true})); return true; },
  enter() { const el=input(); if (!el) return false; el.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true})); return true; },
  completeCrossProject() {
    store.patch({...initial,activeInstanceId:'wsp_01',units:[unit('agent_01','wsp_01')],tasks:[task('task_01','wsp_01')]});
    trace.push('state activeInstanceId:wsp_01'); renderTrace();
    emitWorldEvent({type:'project.changed',instanceId:'wsp_01'});
  },
  returnOverview() {
    document.querySelector('[data-role="return-atlas"]')?.click();
    document.documentElement.setAttribute('data-rts-overview','true');
    trace.push('fixture data-rts-overview:true（CSS 让位场景）'); renderTrace();
  },
  snapshot() {
    const list = document.querySelector('[data-role="focus-search-results"]');
    const popover = document.querySelector('[data-role="focus-search-popover"]');
    return {
      candidate,activeInstanceId:store.getState().activeInstanceId,projectCount:store.getState().projectInstances.length,
      commands:commands.map((command) => command.type + (command.instanceId ? ':' + command.instanceId : command.unitId ? ':' + command.unitId : '')),
      trace:[...trace],expanded:input()?.getAttribute('aria-expanded') ?? null,
      resultCount:document.querySelectorAll('[data-role="focus-search-option"]').length,
      emptyText:document.querySelector('.hud-focus-search-empty')?.textContent ?? null,
      firstTitle:document.querySelector('.hud-focus-search-option-label')?.getAttribute('title') ?? null,
      popover:popover ? {hidden:popover.hidden,height:popover.getBoundingClientRect().height,width:popover.getBoundingClientRect().width,scrollHeight:list?.scrollHeight ?? 0,clientHeight:list?.clientHeight ?? 0} : null,
      overview:document.documentElement.getAttribute('data-rts-overview'),
      leftRailDisplay:getComputedStyle(document.querySelector('.hud-rail-left')).display,
    };
  },
};
window.addEventListener('pagehide',() => { navigation?.dispose(); unmountScreen(); unmountAdapter(); offWorld(); },{once:true});
window.fixtureReady = true;
</script></body></html>`;

async function serve(root, port, cacheName) {
  const server = await createServer({
    root,
    configFile: false,
    cacheDir: path.join(out, cacheName),
    logLevel: 'error',
    server: { host: '127.0.0.1', port, strictPort: true },
    plugins: [{
      name: 'rts-focus-fixture',
      configureServer(vite) {
        vite.middlewares.use((request, response, next) => {
          if ((request.url ?? '').split('?')[0] !== '/focus-fixture.html') return next();
          response.setHeader('Content-Type', 'text/html; charset=utf-8');
          response.end(fixtureHtml);
        });
      },
    }],
  });
  await server.listen();
  return server;
}

const servers = [];
const browser = await chromium.launch({ headless: true, executablePath: '/usr/bin/chromium' });
const capture = { baseline, candidate, fixture: '隔离 createStore + 真实 createMainScreen/projectOverviewItems；B 使用真实 createWorldFocusNavigation', viewports: { desktop: { width: 1440, height: 900 }, narrow: { width: 640, height: 900 } }, scenarios: {}, errors: {} };
try {
  for (const [side, root, port] of [['A', baselineRoot, 7811], ['B', candidateRoot, 7812]]) {
    const server = await serve(root, port, `.vite-${side}`);
    servers.push(server);
    const page = await browser.newPage({ viewport: capture.viewports.desktop });
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto(`http://127.0.0.1:${port}/focus-fixture.html${side === 'B' ? '?candidate=1' : ''}`);
    await page.waitForFunction(() => window.fixtureReady === true);
    capture.errors[side] = errors;
    for (const [sizeName, viewport] of Object.entries(capture.viewports)) {
      await page.setViewportSize(viewport);
      const scenarios = [
        ['empty', async () => { await page.evaluate(() => window.fixture.search('')); }],
        ['no-result', async () => { await page.evaluate(() => window.fixture.search('没有这条实体')); }],
        ['long-32', async () => { await page.evaluate(() => window.fixture.search('')); }],
        ['cross-focus', async () => {
          await page.evaluate(() => window.fixture.search('观澜'));
          if (side === 'B') {
            await page.evaluate(() => window.fixture.enter());
            await page.evaluate(() => window.fixture.completeCrossProject());
            await page.waitForTimeout(90);
          } else {
            await page.evaluate(() => window.fixture.completeCrossProject());
          }
        }],
        ['return-global', async () => { await page.evaluate(() => window.fixture.returnOverview()); }],
      ];
      for (const [scenario, action] of scenarios) {
        await page.evaluate(() => window.fixture.reset());
        await action();
        await page.waitForTimeout(50);
        const name = `${side}-${scenario}-${sizeName}.png`;
        await page.screenshot({ path: path.join(out, name), fullPage: true });
        capture.scenarios[`${scenario}-${sizeName}`] ??= {};
        capture.scenarios[`${scenario}-${sizeName}`][side] = { file: name, snapshot: await page.evaluate(() => window.fixture.snapshot()) };
      }
      await page.evaluate(() => {
        document.documentElement.removeAttribute('data-rts-overview');
        window.fixture.search('');
      });
    }
    await page.close();
  }
  for (const [scenario, sides] of Object.entries(capture.scenarios)) {
    const left = await readFile(path.join(out, sides.A.file));
    const right = await readFile(path.join(out, sides.B.file));
    const viewport = scenario.endsWith('-narrow') ? capture.viewports.narrow : capture.viewports.desktop;
    const page = await browser.newPage({ viewport: { width: viewport.width * 2 + 12, height: viewport.height + 48 } });
    await page.setContent(`<body style="margin:0;background:#081014;color:#d7e8eb;font:14px monospace"><div style="display:grid;grid-template-columns:${viewport.width}px ${viewport.width}px;gap:12px"><div style="padding:14px 16px">A · 4f8a03d8 · ${scenario}</div><div style="padding:14px 16px">B · ${candidate} · ${scenario}</div><img style="width:${viewport.width}px;height:${viewport.height}px;object-fit:cover" src="data:image/png;base64,${left.toString('base64')}"><img style="width:${viewport.width}px;height:${viewport.height}px;object-fit:cover" src="data:image/png;base64,${right.toString('base64')}"></div></body>`);
    const name = `AB-${scenario}.png`;
    await page.screenshot({ path: path.join(out, name) });
    sides.file = name;
    await page.close();
  }
  await writeFile(path.join(out, 'capture.json'), JSON.stringify(capture, null, 2) + '\n');
} finally {
  await browser.close();
  await Promise.all(servers.map((server) => server.close()));
}
console.log(`captured ${Object.keys(capture.scenarios).length} A/B scenarios`);

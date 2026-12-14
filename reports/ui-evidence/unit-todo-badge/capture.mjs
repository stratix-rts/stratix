/** 真机取样：HUD 单位「试锋」的待办徽标（真实渲染，不造假数据）。
 *  手段：自起无头 Chromium（CDP 直连）→ 打开运行中的 HUD（127.0.0.1:7723）→
 *  用 HUD 自己的两条合法命令（unit.select 选中单位 / unit.focus 把镜头对过去）→
 *  等面板渲染出 [data-role="queue-badge"] 后截图。
 *  纪律：不立单 / 不取消 / 不确认任何任务；不改网关配置；只发选择与镜头两条瞬态命令。
 */
import fs from 'node:fs';
import { launchChromium, Cdp, openPage, evaluate, screenshot } from './cdp.mjs';

const URL = process.argv[2] || 'http://127.0.0.1:7723/';
const OUT = 'reports/ui-evidence/unit-todo-badge';
const TARGET_NAME = process.argv[3] || '试锋';
const PORT = Number(process.argv[4] || 9333);

const { proc, port } = await launchChromium({ port: PORT });
const version = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
const cdp = await Cdp.connect(version.webSocketDebuggerUrl);
const { sessionId } = await openPage(cdp, URL, { width: 1920, height: 1080 });
await evaluate(cdp, sessionId, `(() => { try { localStorage.setItem('stratix.onboarding.tour.done','1'); } catch (e) {} return true; })()`);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ① 等应用起来
let state = null;
for (let i = 0; i < 45; i += 1) {
  await sleep(1000);
  state = await evaluate(cdp, sessionId, `(() => {
    const app = window.__srfApp; if (!app) return null;
    const s = app.snapshot();
    return {
      units: (s.units || []).map((u) => ({ id: u.id, name: u.name, characterId: u.characterId, status: u.status })),
      selection: s.selection,
      tasks: (s.tasks || []).map((t) => ({ id: t.id, characterId: t.characterId, status: t.status })),
      instances: (s.instances || []).map((i) => ({ id: i.id, name: i.name, current: i.current })),
    };
  })()`);
  if (state) break;
}
if (!state) throw new Error('__srfApp 没出现：HUD 没起来');
const unit = state.units.find((u) => u.name === TARGET_NAME);
if (!unit) throw new Error(`现场没有单位「${TARGET_NAME}」`);

// ② 选中 + 聚焦（HUD 自带的两条命令；不动任何任务）
await evaluate(cdp, sessionId, `(() => {
  const app = window.__srfApp;
  app.emitCommand({ type: 'unit.select', unitIds: [${JSON.stringify(unit.id)}], mode: 'set' });
  app.emitCommand({ type: 'unit.focus', unitId: ${JSON.stringify(unit.id)} });
  return true;
})()`);

// ③ 等面板渲染出徽标
let badge = null;
for (let i = 0; i < 30; i += 1) {
  await sleep(700);
  badge = await evaluate(cdp, sessionId, `(() => {
    const find = (root) => {
      for (const el of root.querySelectorAll('*')) {
        if (el.shadowRoot) { const hit = find(el.shadowRoot); if (hit) return hit; }
        if (el.dataset && el.dataset.role === 'queue-badge') return el;
      }
      return null;
    };
    const el = find(document);
    if (!el) return null;
    const detail = el.closest('[data-role="detail"]') || el.parentElement;
    const r = el.getBoundingClientRect();
    const dr = detail.getBoundingClientRect();
    const panel = detail.closest('[data-role="body"]') || detail;
    const pr = panel.getBoundingClientRect();
    return {
      badgeText: el.textContent, badgeRect: { x: r.x, y: r.y, w: r.width, h: r.height },
      detailRect: { x: dr.x, y: dr.y, w: dr.width, h: dr.height },
      panelRect: { x: pr.x, y: pr.y, w: pr.width, h: pr.height },
      detailText: (detail.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 400),
      panelText: (panel.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 900),
    };
  })()`);
  if (badge) break;
}
if (!badge) throw new Error('面板没渲染出 queue-badge（详情面未打开）');

// ④ 截图：全屏 + 面板局部 + 战场中心（单位身旁的待办徽标）
await sleep(1500);
await screenshot(cdp, sessionId, `${OUT}/hud-full-1920x1080.png`);
const clipOf = (r, pad = 12) => ({ x: Math.max(0, r.x - pad), y: Math.max(0, r.y - pad), width: Math.min(1920, r.w + pad * 2), height: Math.min(1080, r.h + pad * 2) });
await screenshot(cdp, sessionId, `${OUT}/unit-card-shifeng-queue-badge.png`, { clip: clipOf(badge.detailRect) });
await screenshot(cdp, sessionId, `${OUT}/agent-panel-shifeng.png`, { clip: clipOf(badge.panelRect) });
await screenshot(cdp, sessionId, `${OUT}/battlefield-center-unit-badge.png`, { clip: { x: 660, y: 300, width: 600, height: 480 } });

const finalState = await evaluate(cdp, sessionId, `(() => {
  const s = window.__srfApp.snapshot();
  return { selection: s.selection, tasks: (s.tasks||[]).map(t => ({id:t.id,characterId:t.characterId,status:t.status})) };
})()`);

const meta = {
  capturedAt: new Date().toISOString(),
  hudUrl: URL,
  chromium: version['User-Agent'],
  unit,
  badge,
  selectionAfter: finalState.selection,
  tasksAfter: finalState.tasks,
};
fs.writeFileSync(`${OUT}/capture-meta.json`, JSON.stringify(meta, null, 2));
console.log(JSON.stringify(meta, null, 2));
cdp.close();
proc.kill('SIGKILL');

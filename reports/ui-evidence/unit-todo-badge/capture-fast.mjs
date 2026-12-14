/** 快拍：HUD 起来后几秒内 renderer 可能被真机事件流压死 —— 所以顺序是「先拍后问」。
 *  纪律：只读（unit.select 一条瞬态命令）；不立单/取消/确认任务；不改网关配置。
 */
import fs from 'node:fs';
import { launchChromium, Cdp, openPage, evaluate, screenshot } from './cdp.mjs';

const t0 = Date.now();
const log = (...a) => console.log(`[+${((Date.now() - t0) / 1000).toFixed(1)}s]`, ...a);
const capped = (p, ms, tag) => Promise.race([
  p, new Promise((_, rej) => setTimeout(() => rej(new Error(`超时 ${tag}`)), ms)),
]);

const URL = process.argv[2] || 'http://127.0.0.1:7723/';
const OUT = 'reports/ui-evidence/unit-todo-badge';
const TARGET_NAME = process.argv[3] || '试锋';
const W = Number(process.env.W || 1440);
const H = Number(process.env.H || 900);
const STAMP = process.env.STAMP || new Date().toISOString().replace(/[:.]/g, '-');

const { proc, port, version } = await launchChromium({ port: Number(process.env.CDP_PORT || 9333) });
const cdp = await capped(Cdp.connect(version.webSocketDebuggerUrl), 10000, 'connect');
const { sessionId } = await capped(openPage(cdp, URL, { width: W, height: H }), 20000, 'openPage');
log('页面打开', `${W}x${H}`);

await capped(evaluate(cdp, sessionId, `(() => { try { localStorage.setItem('stratix.onboarding.tour.done','1'); } catch (e) {} return true; })()`), 5000, 'ls');

let state = null;
for (let i = 0; i < 12; i += 1) {
  await new Promise((r) => setTimeout(r, 500));
  try {
    state = await capped(evaluate(cdp, sessionId, `(() => {
      const app = window.__srfApp; if (!app) return null;
      const s = app.snapshot();
      return {
        units: (s.units || []).map((u) => ({ id: u.id, name: u.name, characterId: u.characterId, status: u.status })),
        tasks: (s.tasks || []).map((t) => ({ id: t.id, characterId: t.characterId, status: t.status, prompt: (t.prompt||'').slice(0,60) })),
        selection: s.selection,
      };
    })()`), 4000, 'snapshot');
  } catch { break; }
  if (state) break;
}
if (!state) { log('没抓到现场快照（主线程已被压死）'); }
const unit = state?.units.find((u) => u.name === TARGET_NAME);
const ownTasks = state ? state.tasks.filter((t) => t.characterId === unit?.characterId) : [];
log('单位', JSON.stringify(unit), '名下任务', JSON.stringify(ownTasks));

// 先拍一张「选中前」的全屏（保险）
try {
  await capped(screenshot(cdp, sessionId, `${OUT}/hud-before-select-${STAMP}.png`), 8000, 'shot-before');
  log('选中前全屏落盘');
} catch (e) { log('选中前截图失败：', e.message); }

// 选中（唯一一条命令）
if (unit) {
  try {
    const r = await capped(evaluate(cdp, sessionId, `(() => {
      try { window.__srfApp.emitCommand({ type: 'unit.select', unitIds: [${JSON.stringify(unit.id)}], mode: 'set' }); return 'ok'; }
      catch (e) { return 'fail:' + e.message; }
    })()`, { awaitPromise: false }), 4000, 'select');
    log('unit.select →', r);
  } catch (e) { log('unit.select 失败：', e.message); }
}

// 选中后立刻拍（先图后问）
await new Promise((r) => setTimeout(r, 1200));
let badge = null;
try {
  badge = await capped(evaluate(cdp, sessionId, `(() => {
    const el = document.querySelector('strat-agent-panel');
    const deep = (root) => {
      const hit = root.querySelector('[data-role="queue-badge"]');
      if (hit) return hit;
      for (const e of root.querySelectorAll('*')) {
        if (e.shadowRoot) { const h = deep(e.shadowRoot); if (h) return h; }
      }
      return null;
    };
    const hit = el ? deep(el.shadowRoot || el) : null;
    if (!hit) return null;
    const r = hit.getBoundingClientRect();
    const panel = hit.closest('[data-role="body"]') || hit.parentElement;
    const pr = panel.getBoundingClientRect();
    return { badgeText: hit.textContent, rect: { x: r.x, y: r.y, w: r.width, h: r.height }, panelRect: { x: pr.x, y: pr.y, w: pr.width, h: pr.height } };
  })()`), 5000, 'badge');
  log('徽标读数 →', badge?.badgeText, JSON.stringify(badge?.rect));
} catch (e) { log('徽标求值失败：', e.message); }

try {
  await capped(screenshot(cdp, sessionId, `${OUT}/hud-after-select-${STAMP}.png`), 8000, 'shot-after');
  log('选中后全屏落盘');
} catch (e) { log('选中后截图失败：', e.message); }

if (badge) {
  const clip = (r, pad = 14) => ({ x: Math.max(0, r.x - pad), y: Math.max(0, r.y - pad), width: Math.min(W, r.w + pad * 2), height: Math.min(H, r.h + pad * 2) });
  for (const [p, r] of [[`${OUT}/badge-crop-${STAMP}.png`, badge.rect], [`${OUT}/panel-crop-${STAMP}.png`, badge.panelRect]]) {
    try { await capped(screenshot(cdp, sessionId, p, { clip: clip(r) }), 8000, 'crop'); log('裁切落盘 →', p); } catch (e) { log('裁切失败', p, e.message); }
  }
}

const meta = {
  capturedAt: new Date().toISOString(),
  hudUrl: URL,
  viewport: `${W}x${H}`,
  chromium: version['User-Agent'],
  unit,
  unitOwnTasks: ownTasks,
  badge,
  stateCaptured: !!state,
};
fs.writeFileSync(`${OUT}/capture-meta-${STAMP}.json`, JSON.stringify(meta, null, 2));
log('meta →', `${OUT}/capture-meta-${STAMP}.json`);
cdp.close();
proc.kill('SIGKILL');
log('结束');

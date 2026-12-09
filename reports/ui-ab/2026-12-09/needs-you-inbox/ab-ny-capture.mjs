// 「需要你」收件箱 A/B 取证（父会话复核用）：A = origin/master（无收件箱）/ B = 候选分支。
// 用法：node ab-ny-capture.mjs <out-dir> <before|after> <base-url> <fixture-http-base>
import { createRequire } from 'node:module';
import fs from 'node:fs';
const require = createRequire('/home/hotjp/Work/stratix-autopilot/package.json');
const { chromium } = require('playwright');
const { WebSocket } = require('ws');
const [OUT, LABEL, BASE, FIX_HTTP] = process.argv.slice(2);
fs.mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const SCALE = Number(process.env.NY_SCALE ?? 1);
const LENSES = [{ key: 'wide', width: 1440, height: 900, scale: SCALE }, { key: 'narrow', width: 640, height: 1200, scale: SCALE }];
const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', headless: true, args: ['--no-sandbox'] });
const report = { capturedAt: new Date().toISOString(), label: LABEL, base: BASE, lenses: {} };
const setMode = async (mode) => { await fetch(`${FIX_HTTP}/__ab/needs-you`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ mode }) }); };
try {
  for (const lens of LENSES) {
    const context = await browser.newContext({ viewport: { width: lens.width, height: lens.height }, deviceScaleFactor: lens.scale, reducedMotion: 'reduce' });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(`pageerror: ${String(e).slice(0, 200)}`));
    page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource|net::ERR_|status of 404|status of 5\d\d/.test(m.text())) errors.push(`console: ${m.text().slice(0, 200)}`); });
    await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => document.querySelector('strat-agent-panel') !== null, null, { timeout: 120000 });
    await page.evaluate(() => document.documentElement.removeAttribute('data-rts-overview'));
    await sleep(1500);
    const geo = () => page.evaluate(() => {
      const round = (n) => Math.round(n * 10) / 10;
      const rectOf = (el) => { if (!el) return null; const r = el.getBoundingClientRect(); return { x: round(r.x), y: round(r.y), w: round(r.width), h: round(r.height), right: round(r.right), bottom: round(r.bottom) }; };
      const q = (s) => document.querySelector(s);
      const chipHost = q('[data-role="needs-you-chip"]');
      const chip = chipHost?.querySelector('strat-needs-you-chip') ?? null;
      const chipBtn = chip?.shadowRoot?.querySelector('button') ?? null;
      const panelHost = q('[data-role="needs-you-inbox"]');
      const panel = panelHost?.querySelector('strat-needs-you-inbox') ?? null;
      const hit = (el) => { if (!el) return null; const r = el.getBoundingClientRect(); const x = r.x + r.width / 2, y = r.y + r.height / 2; const top = document.elementsFromPoint(x, y)[0]; return top ? top.tagName.toLowerCase() : null; };
      const rows = panel?.shadowRoot?.querySelectorAll('[data-id]') ?? [];
      const texts = (sel) => (panel?.shadowRoot ? Array.from(panel.shadowRoot.querySelectorAll(sel)).map((n) => (n.textContent || '').trim()).filter(Boolean) : []);
      return {
        viewport: { w: window.innerWidth, h: window.innerHeight },
        chipPresent: !!chip, chipText: chipBtn ? (chipBtn.textContent || '').trim() : null, chipRect: rectOf(chipBtn), chipExpanded: chipBtn?.getAttribute('aria-expanded') ?? null, chipCenterTop: hit(chipBtn),
        panelHostRect: rectOf(panelHost), panelHostHidden: panelHost ? panelHost.hidden : null, panelPresent: !!panel, panelRect: rectOf(panel),
        rowCount: rows.length, rowIds: Array.from(rows).slice(0, 12).map((n) => n.getAttribute('data-id')), rowTexts: texts('[data-id]').slice(0, 12),
        headline: texts('[data-role="ny-headline"]')[0] ?? null, footnotes: texts('[data-role="ny-footnote"], .ny-foot, footer').slice(0, 6),
        statusToggleRect: rectOf(q('[data-role="status-toggle"]')), statusToggleCenterTop: hit(q('[data-role="status-toggle"]')),
        zones: { railLeft: rectOf(q('.hud-rail-left')), agent: rectOf(q('.hud-rail-left-agent')), mission: rectOf(q('.hud-mission-slot')), railRight: rectOf(q('.hud-rail-right')), disclosure: rectOf(q('.hud-disclosure-bar')), status: rectOf(q('[data-role="status-screen"]')), session: rectOf(q('[data-role="session-panel"]')), drawer: rectOf(q('[data-role="log-drawer"]')), minimap: rectOf(q('strat-minimap')), bottomBar: rectOf(q('.hud-bottom-bar')) },
        scroll: { doc: document.scrollingElement?.scrollTop ?? 0, railLeft: q('.hud-rail-left')?.scrollTop ?? 0 },
      };
    });
    // 整屏 + 裁图：宽屏裁右栏（x 1056–1440，y 40–470），窄屏裁面板一带（y 660–1160）。裁图给看图模型用（2× 时小字才读得准）。
    const shot = async (state) => {
      await page.screenshot({ path: `${OUT}/${LABEL}-${lens.key}-${state}.png` });
      const clip = lens.key === 'wide'
        ? { x: 1056, y: 40, width: 384, height: 430 }
        : { x: 0, y: 660, width: 640, height: 500 };
      await page.screenshot({ path: `${OUT}/${LABEL}-${lens.key}-${state}-crop.png`, clip });
    };
    const states = {};
    await setMode('ready'); await sleep(300);
    states.closed = await geo(); await shot('closed');
    if (LABEL === 'after') {
      const clickChip = async () => { const c = await page.evaluate(() => { const b = document.querySelector('[data-role="needs-you-chip"] strat-needs-you-chip')?.shadowRoot?.querySelector('button'); if (!b) return null; const r = b.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; }); if (c) await page.mouse.click(c.x, c.y); return c; };
      await clickChip(); await sleep(900);
      states.open = await geo(); await shot('open');
      // 展开第一条详情
      const clickDetail = async () => { const c = await page.evaluate(() => { const b = document.querySelector('[data-role="needs-you-inbox"] strat-needs-you-inbox')?.shadowRoot?.querySelector('button[data-action="detail"]'); if (!b) return null; const r = b.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; }); if (c) await page.mouse.click(c.x, c.y); return c; };
      await clickDetail(); await sleep(400);
      states.openDetail = await geo(); await shot('open-detail');
      // 收起（点芯片）
      await clickChip(); await sleep(400);
      states.reclosed = await geo();
      for (const mode of ['empty', 'degraded', 'error']) {
        await setMode(mode); await clickChip(); await sleep(1200);
        states[`open-${mode}`] = await geo(); await shot(`open-${mode}`);
        await clickChip(); await sleep(300);
      }
      await setMode('ready');
    }
    report.lenses[lens.key] = { states, errors };
    await context.close();
  }
} finally {
  await browser.close();
}
fs.writeFileSync(`${OUT}/${LABEL}-geometry.json`, JSON.stringify(report, null, 1));
console.log(`${LABEL} done; errors: ${JSON.stringify(Object.fromEntries(Object.entries(report.lenses).map(([k, v]) => [k, v.errors])))}`);

#!/usr/bin/env node
// task_212_02 A/B：设置屏「轻引导 / 重看」行的左右拼图素材 + 机器可读事实 + 启动判定与重看的行为探针。
// 前提：夹具 ab-onboarding-fixture.mjs 已在 7751 起；A（master）在 7731、B（候选）在 7732（ab-ui.mjs）。
// 用法：OUT=<dir> [SIDES=a-master:7731,b-candidate:7732] [FIXTURE=http://127.0.0.1:7751] node ab-capture-settings.mjs
import { createRequire } from 'node:module';
import fs from 'node:fs';
const require = createRequire('/home/hotjp/Work/stratix-autopilot/package.json');
const { chromium } = require('playwright');

const OUT = process.env.OUT;
const FIXTURE = process.env.FIXTURE ?? 'http://127.0.0.1:7751';
const SIDES = (process.env.SIDES ?? 'a-master:7731,b-candidate:7732').split(',').map((s) => {
  const [label, port] = s.split(':');
  return { label, port: Number(port) };
});
fs.mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const LEGACY_KEY = 'stratix.onboarding.tour.done';

/** 穿透 open shadow root 的查询（屏都挂在壳的 shadow DOM 里，document.querySelector 查不到）。 */
const DEEP_HELPERS = `
window.__abDeep = (sel) => {
  const walk = (root) => { const el = root.querySelector(sel); if (el) return el; for (const e of root.querySelectorAll('*')) { if (e.shadowRoot) { const f = walk(e.shadowRoot); if (f) return f; } } return null; };
  return walk(document);
};
window.__abDeepAll = (sel) => {
  const out = [];
  const walk = (root) => { root.querySelectorAll(sel).forEach((e) => out.push(e)); root.querySelectorAll('*').forEach((e) => { if (e.shadowRoot) walk(e.shadowRoot); }); };
  walk(document);
  return out;
};
`;

const tourState = () => {
  const tour = window.__abDeep('strat-onboarding-tour');
  let legacy = null;
  try { legacy = localStorage.getItem('stratix.onboarding.tour.done'); } catch { legacy = 'unreadable'; }
  if (!tour) return { present: false, legacy };
  const root = tour.shadowRoot;
  const bubble = root?.querySelector('[data-role="bubble"]');
  const ring = root?.querySelector('[data-role="ring"]');
  const cs = bubble ? getComputedStyle(bubble) : null;
  const r = bubble?.getBoundingClientRect();
  return {
    present: true,
    bubbleVisible: !!bubble && cs.display !== 'none' && cs.visibility !== 'hidden' && r.width > 0 && r.height > 0,
    title: root?.querySelector('[data-role="title"]')?.textContent?.trim() ?? null,
    count: root?.querySelector('[data-role="count"]')?.textContent?.trim() ?? null,
    text: root?.querySelector('[data-role="text"]')?.textContent?.trim().slice(0, 120) ?? null,
    bubbleRect: r ? r.toJSON() : null,
    ringRect: ring ? ring.getBoundingClientRect().toJSON() : null,
    legacy,
  };
};

const settingsFacts = () => {
  const screen = window.__abDeep('strat-settings-screen');
  const root = screen?.shadowRoot;
  const body = root?.querySelector('[data-role="body"]');
  if (!body) return { present: false };
  const cs = getComputedStyle(body);
  const br = body.getBoundingClientRect();
  const contentRight = br.right - parseFloat(cs.paddingRight) - parseFloat(cs.borderRightWidth);
  const contentLeft = br.left + parseFloat(cs.paddingLeft) + parseFloat(cs.borderLeftWidth);
  const roundRect = (r) => ({ left: Math.round(r.left), right: Math.round(r.right), top: Math.round(r.top), bottom: Math.round(r.bottom), width: Math.round(r.width), height: Math.round(r.height) });
  const rows = [...body.querySelectorAll('.row')].map((row) => {
    const btn = [...row.querySelectorAll('button')].map((b) => ({ text: b.textContent.trim(), disabled: b.disabled, ariaLabel: b.getAttribute('aria-label'), rect: roundRect(b.getBoundingClientRect()) }));
    return {
      label: row.querySelector('.row-label')?.textContent?.trim() ?? null,
      hint: row.querySelector('.row-hint')?.textContent?.trim().slice(0, 80) ?? null,
      rect: roundRect(row.getBoundingClientRect()),
      buttons: btn,
      text: row.textContent.trim().replace(/\s+/g, ' ').slice(0, 120),
    };
  });
  const tourRow = rows.find((r) => r.label === '轻引导') ?? null;
  const overflow = [...body.querySelectorAll('*')]
    .filter((el) => { const r = el.getBoundingClientRect(); return r.width > 0 && (r.right > contentRight + 1 || r.left < contentLeft - 1); })
    .slice(0, 6)
    .map((el) => `${el.tagName.toLowerCase()}.${String(el.className).split(' ')[0]} left=${Math.round(el.getBoundingClientRect().left)} right=${Math.round(el.getBoundingClientRect().right)}`);
  return {
    present: true,
    rowCount: rows.length,
    labels: rows.map((r) => r.label),
    tourRow,
    body: { rect: br.toJSON(), scrollW: body.scrollWidth, clientW: body.clientWidth, scrollH: body.scrollHeight, clientH: body.clientHeight, contentLeft: Math.round(contentLeft), contentRight: Math.round(contentRight) },
    overflow,
    bodyScrollOverflow: body.scrollWidth > body.clientWidth + 1,
  };
};

/** 截设置屏 body 在视口内的可见区（超长元素的整元素截图会出现大片空白，不可信）。 */
const bodyClip = () => {
  const body = window.__abDeep('strat-settings-screen')?.shadowRoot?.querySelector('[data-role="body"]');
  const r = body.getBoundingClientRect();
  return { x: Math.max(0, Math.round(r.left)), y: Math.max(0, Math.round(r.top)), width: Math.round(r.width), height: Math.max(0, Math.round(Math.min(r.bottom, window.innerHeight) - Math.max(r.top, 0))) };
};

/**
 * 把「偏好」组滚到 body 顶部（两版同一规则 ⇒ 同一滚动位，可左右拼）。
 * why：设置屏的顺序是 外观 → 模型与副驾 → 偏好 → 危险区，body 高 730px、内容 1316px ——
 *   偏好组在首屏折叠线以下，不滚根本看不到（真人也是滚下来才看到「轻引导 / 重看」）。
 */
const scrollPreferences = () => {
  const body = window.__abDeep('strat-settings-screen')?.shadowRoot?.querySelector('[data-role="body"]');
  const group = body?.querySelector('[data-group="preferences"]');
  if (!body || !group) return null;
  body.scrollTop = body.scrollTop + (group.getBoundingClientRect().top - body.getBoundingClientRect().top) - 14;
  return { scrollTop: Math.round(body.scrollTop) };
};

async function readFixtureLog() {
  try { return fs.readFileSync(process.env.FIXTURE_LOG ?? '/tmp/ab21202/fixture.jsonl', 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean); }
  catch { return []; }
}

async function setBackend(cfg) {
  const r = await fetch(`${FIXTURE}/__ctl/onboarding`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(cfg) });
  return r.json();
}

async function openSide(browser, port, { legacy = null, scale = 1 } = {}) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: scale, reducedMotion: 'reduce' });
  if (legacy !== null) {
    await context.addInitScript(([k, v]) => { try { localStorage.setItem(k, v); } catch { /* 隐私模式：忽略 */ } }, [LEGACY_KEY, legacy ? '1' : '0']);
  }
  await context.addInitScript(DEEP_HELPERS);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${String(e).slice(0, 200)}`));
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const text = m.text();
    if (/Failed to load resource/.test(text)) return; // 素材 404（A/B 检出没挂 spritesheets 符号链接）与设置屏无关
    errors.push(`console: ${text.slice(0, 200)}`);
  });
  await page.goto(`http://127.0.0.1:${port}/?stratix-remote=1`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.querySelector('[data-role="overflow"]') !== null, null, { timeout: 120000 });
  return { context, page, errors };
}

/** 与真人同一条路径：顶栏「⋯」→「设置」。 */
async function openSettings(page) {
  await page.locator('[data-role="overflow"]').first().click();
  await sleep(500);
  await page.locator('[data-role="settings"]').first().click();
  await page.waitForFunction(() => {
    const body = window.__abDeep('strat-settings-screen')?.shadowRoot?.querySelector('[data-role="body"]');
    return !!body && body.querySelectorAll('.row').length > 0;
  }, null, { timeout: 30000 });
  await sleep(900);
}

const evidence = { capturedAt: new Date().toISOString(), sides: {} };

// ───────── 1. 行为探针：启动判定（A = 对照：只认 localStorage；B = 后端为真相源） ─────────
const STARTUP = [
  { name: 'backend-done', backend: { mode: 'ok', tourDone: true, historyTasks: 5, delayMs: 0 }, legacy: null },
  { name: 'backend-unreachable', backend: { mode: 'unreachable', tourDone: true, historyTasks: 5, delayMs: 0 }, legacy: null },
  { name: 'legacy-migrate', backend: { mode: 'ok', tourDone: false, historyTasks: 0, delayMs: 0 }, legacy: true },
  { name: 'fresh-user', backend: { mode: 'ok', tourDone: false, historyTasks: 0, delayMs: 0 }, legacy: false },
  { name: 'backend-slow-8s', backend: { mode: 'ok', tourDone: true, historyTasks: 5, delayMs: 8000 }, legacy: false },
];
const STARTUP_WAIT = { 'backend-done': 12000, 'backend-unreachable': 12000, 'legacy-migrate': 12000, 'fresh-user': 12000, 'backend-slow-8s': 14000 };

const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', headless: true, args: ['--no-sandbox'] });
for (const side of SIDES) {
  const record = { startup: {}, settings: {}, replay: {}, shots: [] };
  evidence.sides[side.label] = record;
  for (const sc of STARTUP) {
    await setBackend(sc.backend);
    const mark = Date.now();
    const { context, page, errors } = await openSide(browser, side.port, { legacy: sc.legacy });
    const t0 = Date.now();
    let everVisible = false; let visibleAt = null; let firstSeenAt = null; let last = null;
    while (Date.now() - t0 < STARTUP_WAIT[sc.name]) {
      last = await page.evaluate(tourState);
      if (last.present && firstSeenAt === null) firstSeenAt = Date.now() - t0;
      if (last.present && last.bubbleVisible) { everVisible = true; if (visibleAt === null) visibleAt = Date.now() - t0; }
      await sleep(200);
    }
    record.startup[sc.name] = {
      legacyFlagBefore: sc.legacy, backend: sc.backend,
      tourEverVisible: everVisible, tourVisibleAfterMs: visibleAt, tourAttachedAfterMs: firstSeenAt,
      finalPresent: last?.present ?? null, legacyFlagAfter: last?.legacy ?? null, title: last?.title ?? null, count: last?.count ?? null,
      gets: (await readFixtureLog()).filter((e) => e.type === 'get-onboarding' && e.at >= mark).length,
      putBodies: (await readFixtureLog()).filter((e) => e.type === 'put-onboarding' && e.at >= mark).map((e) => e.body),
      errors: errors.slice(0, 4),
    };
    await context.close();
    fs.writeFileSync(`${OUT}/ab-capture-settings.json`, JSON.stringify(evidence, null, 2));
  }

  // ───────── 2. 视觉：设置屏滚到「偏好」组（轻引导行 + 重看按钮），1440 与 640 两档宽度，2 倍图 ─────────
  await setBackend({ mode: 'ok', tourDone: true, historyTasks: 5, delayMs: 0 });
  {
    const { context, page, errors } = await openSide(browser, side.port, { legacy: true, scale: 2 });
    await sleep(2500);
    const tourBeforeSettings = await page.evaluate(tourState);
    await openSettings(page);
    const factsTop = await page.evaluate(settingsFacts);
    const scrolled = await page.evaluate(scrollPreferences);
    await sleep(500);
    const factsWide = await page.evaluate(settingsFacts);
    const clipWide = await page.evaluate(bodyClip);
    const shot = async (name, clip) => {
      const file = `${side.label}-${name}.png`;
      try {
        if (clip && clip.height > 8 && clip.width > 8) await page.screenshot({ path: `${OUT}/${file}`, clip });
        else await page.screenshot({ path: `${OUT}/${file}` });
        record.shots.push(file);
        return file;
      } catch (e) {
        record.shotErrors = [...(record.shotErrors ?? []), `${name}: ${String(e).slice(0, 160)}`];
        return null;
      }
    };
    await shot('settings-full-1440x900@2x');
    await shot('settings-body-1440x900@2x', clipWide);
    // 新行特写（B 才有；A 没有「轻引导」行就不截，事实里如实记 null）
    let rowZoom = null;
    if (factsWide.tourRow) {
      const r = factsWide.tourRow.rect;
      const vw = await page.evaluate(() => ({ w: window.innerWidth, h: window.innerHeight }));
      rowZoom = {
        x: Math.max(0, r.left - 32), y: Math.max(0, r.top - 64),
        width: Math.min(vw.w, r.width + 64), height: Math.min(vw.h - Math.max(0, r.top - 64), r.height + 128),
      };
      await shot('tour-row-zoom@2x', rowZoom);
    }
    await page.setViewportSize({ width: 640, height: 900 });
    await sleep(900);
    await page.evaluate(scrollPreferences);
    await sleep(400);
    const factsNarrow = await page.evaluate(settingsFacts);
    const clipNarrow = await page.evaluate(bodyClip);
    await shot('settings-full-640x900@2x');
    await shot('settings-body-640x900@2x', clipNarrow);
    record.settings = { tourBeforeSettings: tourBeforeSettings.present, atTop: factsTop, scrolled, wide: factsWide, narrow: factsNarrow, clipWide, clipNarrow, rowZoom, errors: errors.slice(0, 6) };
    fs.writeFileSync(`${OUT}/ab-capture-settings.json`, JSON.stringify(evidence, null, 2));

    // ───────── 3. 行为：重看 —— 点「重看」⇒ 轻引导出现；走完 / 跳过 ⇒ 收场并 PUT { tourDone: true } ─────────
    await page.setViewportSize({ width: 1440, height: 900 });
    await sleep(900);
    if (factsWide.tourRow) {
      const btn = page.locator('strat-settings-screen .row', { hasText: '轻引导' }).locator('button', { hasText: '重看' }).first();
      const mark = await page.evaluate(() => Date.now());
      await btn.click();
      let shown = null;
      const t0 = Date.now();
      while (Date.now() - t0 < 6000) { shown = await page.evaluate(tourState); if (shown.present && shown.bubbleVisible) break; await sleep(150); }
      const shownAfterMs = Date.now() - t0;
      await sleep(600);
      await shot('replay-step1-1440x900@2x');
      const settingsStillOpen = await page.evaluate(() => window.__abDeep('strat-settings-screen') !== null);
      // 三步逐个走：每一步的气泡 / 聚光框几何（看聚光有没有落在真实目标上）
      const steps = [];
      for (let i = 0; i < 3; i += 1) {
        steps.push(await page.evaluate(tourState));
        if (i === 1) await shot('replay-step2-1440x900@2x');
        const next = page.locator('strat-onboarding-tour [data-role="next"]').first();
        if (await next.count()) await next.click();
        await sleep(500);
      }
      const afterNext = await page.evaluate(tourState);
      if (afterNext.present) {
        const skip = page.locator('strat-onboarding-tour [data-role="skip"]').first();
        if (await skip.count()) await skip.click();
        await sleep(800);
      }
      const ended = await page.evaluate(tourState);
      const puts = (await readFixtureLog()).filter((e) => e.type === 'put-onboarding' && e.at >= mark - 500).map((e) => e.body);
      const gets = (await readFixtureLog()).filter((e) => e.type === 'get-onboarding' && e.at >= mark - 500).length;
      record.replay = {
        shownAfterMs, settingsStillOpenWhileTourShown: settingsStillOpen,
        steps: steps.map((s) => ({ count: s?.count ?? null, title: s?.title ?? null, text: s?.text ?? null, bubbleVisible: s?.bubbleVisible ?? null, bubbleRect: s?.bubbleRect ?? null, ringRect: s?.ringRect ?? null, bubbleInViewport: s?.bubbleRect ? s.bubbleRect.left >= 0 && s.bubbleRect.right <= 1440 && s.bubbleRect.top >= 0 && s.bubbleRect.bottom <= 900 : null })),
        afterNext: afterNext.present, afterSkip: ended.present, putBodiesAfterClick: puts, getAfterClick: gets,
      };
    } else {
      record.replay = { replayButton: null, note: '本版设置屏没有「轻引导」行' };
    }
    await context.close();
  }
}
await browser.close();
fs.writeFileSync(`${OUT}/ab-capture-settings.json`, JSON.stringify(evidence, null, 2));
console.log(JSON.stringify(Object.fromEntries(SIDES.map((s) => [s.label, {
  startup: Object.fromEntries(Object.entries(evidence.sides[s.label].startup).map(([k, v]) => [k, { tourEverVisible: v.tourEverVisible, visibleAfterMs: v.tourVisibleAfterMs, legacyAfter: v.legacyFlagAfter, title: v.title }])),
  settingsWide: { labels: evidence.sides[s.label].settings.wide?.labels, tourRow: evidence.sides[s.label].settings.wide?.tourRow?.rect ?? null, overflow: evidence.sides[s.label].settings.wide?.overflow, bodyScrollOverflow: evidence.sides[s.label].settings.wide?.bodyScrollOverflow },
  settingsNarrow: { tourRow: evidence.sides[s.label].settings.narrow?.tourRow?.rect ?? null, overflow: evidence.sides[s.label].settings.narrow?.overflow, bodyScrollOverflow: evidence.sides[s.label].settings.narrow?.bodyScrollOverflow, body: evidence.sides[s.label].settings.narrow?.body },
  replay: evidence.sides[s.label].replay,
}])), null, 2));
function windowW(facts) { return (facts?.body?.rect?.right ?? 1440) + 8; }

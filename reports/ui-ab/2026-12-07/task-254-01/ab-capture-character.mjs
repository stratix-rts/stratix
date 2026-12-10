#!/usr/bin/env node
// task_254_01 A/B 截图：同一份世界快照（夹具 7751：三个角色被显式赋上「绑定 / 未绑定 / 超长模型名」）
// 在两版角色屏「能力」tab 上的同一组镜头 + 机器可读事实（模型行文本、能力表行数、几何是否溢出）。
// 只截 tab body 在视口内的可见区（超长元素的整元素截图会出现大片空白，不可信）。
// 用法：OUT=<dir> TARGETS=<targets.json> [SIDES=a-master:7731,b-candidate:7732] node ab-capture-character.mjs
import { createRequire } from 'node:module';
import fs from 'node:fs';
const require = createRequire('/home/hotjp/Work/stratix-autopilot/package.json');
const { chromium } = require('playwright');

const OUT = process.env.OUT;
const TARGETS = JSON.parse(fs.readFileSync(process.env.TARGETS, 'utf8'));
fs.mkdirSync(OUT, { recursive: true });
const SIDES = (process.env.SIDES ?? 'a-master:7731,b-candidate:7732').split(',').map((s) => {
  const [label, port] = s.split(':');
  return { label, port: Number(port) };
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const TERMINAL = '[data-role="capabilities-no-kind"], [data-role="capabilities-missing"], [data-role="capabilities-error"], [data-role="capabilities-unavailable"]';

/** 主屏就绪：顶栏「⋯」按钮已渲染（顶栏在 light DOM：header[data-role=topbar]）。 */
const mainReady = () => document.querySelector('[data-role="overflow"]') !== null;

const screenReady = () => {
  const screen = document.querySelector('strat-character-screen');
  const root = screen?.shadowRoot;
  if (!root) return false;
  return root.querySelectorAll('[data-role="card"]').length > 0;
};

const facts = (terminal) => {
  const screen = document.querySelector('strat-character-screen');
  const root = screen.shadowRoot;
  const body = root.querySelector('[data-tab-body="capabilities"]');
  if (!body) return { present: false };
  const cs = getComputedStyle(body);
  const br = body.getBoundingClientRect();
  const contentRight = br.right - parseFloat(cs.paddingRight) - parseFloat(cs.borderRightWidth);
  const model = body.querySelector('[data-role="capabilities-model"]');
  const mr = model?.getBoundingClientRect();
  const rows = [...body.querySelectorAll('tr[data-cap-row]')];
  const detail = root.querySelector('[data-group="focus"]');
  return {
    present: true,
    focus: detail?.getAttribute('data-character-id') ?? null,
    focusName: (detail?.querySelector('[data-role="focus-name"]')?.textContent ?? '').trim() || null,
    tabs: [...root.querySelectorAll('[data-role="editor-tab"]')].map((el) => el.getAttribute('data-tab')),
    modelLine: model ? { text: model.textContent, heightPx: Math.round(mr.height), widthPx: Math.round(mr.width), topPx: Math.round(mr.top), lineHeightPx: parseFloat(getComputedStyle(model).lineHeight) } : null,
    rows: rows.map((r) => (r.querySelector('td')?.textContent ?? '').trim().slice(0, 24)),
    terminal: [...body.querySelectorAll(terminal)].map((el) => el.getAttribute('data-role')),
    body: { scrollW: body.scrollWidth, clientW: body.clientWidth, heightPx: Math.round(br.height), topPx: Math.round(br.top), bottomPx: Math.round(br.bottom) },
    overflow: [...body.querySelectorAll('*')].filter((el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.right > contentRight + 1; }).slice(0, 5).map((el) => `${el.tagName.toLowerCase()}${el.className ? '.' + String(el.className).split(' ')[0] : ''} right=${Math.round(el.getBoundingClientRect().right)}`),
    bodyScrollOverflow: body.scrollWidth > body.clientWidth + 1,
  };
};

const bodyClip = () => {
  const body = document.querySelector('strat-character-screen').shadowRoot.querySelector('[data-tab-body="capabilities"]');
  const r = body.getBoundingClientRect();
  return { x: Math.round(r.left), y: Math.round(r.top), width: Math.round(r.width), height: Math.max(0, Math.round(Math.min(r.bottom, window.innerHeight) - r.top)) };
};

const evidence = { capturedAt: new Date().toISOString(), targets: TARGETS, sides: {} };
for (const side of SIDES) {
  const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', headless: true, args: ['--no-sandbox'] });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, reducedMotion: 'reduce' });
  await context.addInitScript(() => { try { localStorage.setItem('stratix.onboarding.tour.done', '1'); } catch { /* 隐私模式：忽略 */ } });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${String(e).slice(0, 200)}`));
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const text = m.text();
    if (/Failed to load resource/.test(text)) return; // 素材 404（A/B 检出没挂 spritesheets 符号链接）与角色屏无关
    errors.push(`console: ${text.slice(0, 200)}`);
  });
  await page.goto(`http://127.0.0.1:${side.port}/?stratix-remote=1`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(mainReady, null, { timeout: 120000 });
  await sleep(3000);
  // 与真人同一条路径：顶栏「⋯」→「角色」→ 角色屏（ui.navigate；远程模式下屏位是客户端本地视图状态）。
  await page.locator('[data-role="overflow"]').first().click();
  await sleep(500);
  await page.locator('[data-role="character"]').first().click();
  await page.waitForFunction(screenReady, null, { timeout: 60000 });
  await sleep(1500);
  const record = { shots: [], clips: {}, errors: [], facts: {} };
  evidence.sides[side.label] = record;
  const sr = (sel) => `strat-character-screen ${sel}`;
  const shotBody = async (name) => {
    const clip = await page.evaluate(bodyClip);
    const file = `${side.label}-${name}.png`;
    await page.screenshot({ path: `${OUT}/${file}`, clip });
    record.shots.push(file);
    record.clips[name] = clip;
  };
  const openCapabilities = async (characterId) => {
    await page.locator(sr(`[data-role="card"][data-character-id="${characterId}"]`)).first().click();
    await sleep(500);
    await page.locator(sr('[data-role="editor-tab"][data-tab="capabilities"]')).first().click();
    await page.waitForFunction((terminal) => {
      const body = document.querySelector('strat-character-screen')?.shadowRoot?.querySelector('[data-tab-body="capabilities"]');
      if (!body) return false;
      return body.querySelectorAll('tr[data-cap-row]').length > 0 || body.querySelector(terminal) !== null;
    }, TERMINAL, { timeout: 30000 });
    await sleep(700);
  };

  // 镜头 1：绑定模型的角色（1440×900）
  await openCapabilities(TARGETS.bound);
  record.facts.bound = await page.evaluate(facts, TERMINAL);
  await page.screenshot({ path: `${OUT}/${side.label}-full-bound-1440x900.png` });
  record.shots.push(`${side.label}-full-bound-1440x900.png`);
  await shotBody('capabilities-bound-1440x900');

  // 镜头 2：未绑定模型的角色（老档案形状：档案里没有 model 键）
  await openCapabilities(TARGETS.unbound);
  record.facts.unbound = await page.evaluate(facts, TERMINAL);
  await shotBody('capabilities-unbound-1440x900');

  // 镜头 3：超长模型名（接近 120 码点上限的换行表现）
  await openCapabilities(TARGETS.long);
  record.facts.long = await page.evaluate(facts, TERMINAL);
  await shotBody('capabilities-long-1440x900');

  // 镜头 4：640px 窄屏下的绑定角色（几何：tab body 不许横向滚动）
  await page.setViewportSize({ width: 640, height: 900 });
  await sleep(800);
  await openCapabilities(TARGETS.bound);
  record.facts.boundNarrow = await page.evaluate(facts, TERMINAL);
  record.bodyWidthNarrow = await page.evaluate(() => ({ bodyW: document.body.scrollWidth, viewportW: window.innerWidth }));
  await shotBody('capabilities-bound-640x900');

  // 镜头 5：640px 窄屏下的超长模型名（折行证据：行高应大于单行、不许被右边界硬切、不许横向滚动）
  await openCapabilities(TARGETS.long);
  record.facts.longNarrow = await page.evaluate(facts, TERMINAL);
  await shotBody('capabilities-long-640x900');

  record.errors = errors.slice(0, 8);
  await browser.close();
}
fs.writeFileSync(`${OUT}/ab-capture-character.json`, JSON.stringify(evidence, null, 1));
for (const [label, r] of Object.entries(evidence.sides)) {
  const line = (f) => f?.modelLine ? `${f.modelLine.text} (h=${f.modelLine.heightPx})` : '(无模型行)';
  console.log(JSON.stringify({
    label,
    bound: { focus: r.facts.bound?.focus, tabs: r.facts.bound?.tabs, model: line(r.facts.bound), rows: r.facts.bound?.rows?.length, overflow: r.facts.bound?.bodyScrollOverflow },
    unbound: { focus: r.facts.unbound?.focus, model: line(r.facts.unbound), rows: r.facts.unbound?.rows?.length },
    long: { focus: r.facts.long?.focus, model: line(r.facts.long), rows: r.facts.long?.rows?.length, overflow: r.facts.long?.bodyScrollOverflow, overflowEls: r.facts.long?.overflow },
    narrow: { model: line(r.facts.boundNarrow), bodyScrollOverflow: r.facts.boundNarrow?.bodyScrollOverflow, body: r.facts.boundNarrow?.body, page: r.bodyWidthNarrow },
    longNarrow: { model: line(r.facts.longNarrow), modelLine: r.facts.longNarrow?.modelLine, bodyScrollOverflow: r.facts.longNarrow?.bodyScrollOverflow, overflowEls: r.facts.longNarrow?.overflow, body: r.facts.longNarrow?.body },
    clips: r.clips,
    errors: r.errors,
  }));
}

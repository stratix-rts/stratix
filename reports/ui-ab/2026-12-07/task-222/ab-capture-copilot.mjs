#!/usr/bin/env node
// task_222 A/B 取证：对一版 UI 截图并量副驾工具栏的几何（父会话模型无图像输入 ⇒ 几何探针 + 给视觉模型的截图）。
// 用法：node ab-capture-copilot.mjs <url> <outPrefix> [clickSelector]
//   产出：<outPrefix>-full-1440.png、<outPrefix>-bottom-x2.png、<outPrefix>-full-640x1200.png、<outPrefix>-probe.json
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';

const require = createRequire('/home/hotjp/Work/stratix-autopilot/package.json');
const { chromium } = require('playwright');

const [url, prefix, clickSelector] = process.argv.slice(2);
const outDir = prefix.substring(0, prefix.lastIndexOf('/'));
mkdirSync(outDir, { recursive: true });

const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', headless: true, args: ['--no-sandbox'] });

/** 深度遍历（穿透 shadow root），对每个元素跑 visit。 */
const probe = (page) => page.evaluate(() => {
  const box = (el) => {
    const r = el.getBoundingClientRect();
    return [Math.round(r.x * 10) / 10, Math.round(r.y * 10) / 10, Math.round(r.width * 10) / 10, Math.round(r.height * 10) / 10];
  };
  const text = (el) => (el.innerText ?? el.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 140);
  const out = { viewport: [innerWidth, innerHeight], roles: {}, command: null, counts: {} };
  const deep = (node, visit) => {
    for (const child of node.children ?? []) {
      visit(child);
      if (child.shadowRoot) deep(child.shadowRoot, visit);
      deep(child, visit);
    }
  };
  deep(document.body, (el) => {
    const role = el.getAttribute?.('data-role');
    const tag = el.tagName.toLowerCase();
    if (role && /^(replay|command-panel|agent-panel|mission-confirm|session-panel|log-drawer|copilot-recipient|copilot-send|copilot-status|driver-badge|copilot-summary|copilot-action|copilot-receipt|copilot-candidate|task-bar)$/.test(role)) {
      out.roles[role] = out.roles[role] || [];
      out.roles[role].push({ tag, box: box(el), hidden: el.hidden, text: text(el), kind: el.getAttribute('data-kind'), disabled: el.disabled === true });
    }
    if (el.matches?.('.hud-bottom-bar, .hud-topbar, .hud-rail-left, .hud-rail-right, strat-minimap')) {
      out.roles[`@${tag}`] = [{ tag, box: box(el) }];
    }
    if (tag === 'textarea' || (tag === 'input' && el.getAttribute('type') === 'text')) {
      const r = el.getBoundingClientRect();
      const inViewport = r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < innerHeight;
      out.counts.inputs = (out.counts.inputs ?? 0) + 1;
      out.counts.inputsInViewport = (out.counts.inputsInViewport ?? 0) + (inViewport ? 1 : 0);
      out.counts.lastPlaceholder = el.getAttribute('placeholder');
      out.counts.lastInputDisabled = el.disabled === true;
      out.counts.lastInputReadOnly = el.readOnly === true;
    }
    if (el.parentElement?.closest?.('[data-role="command-panel"]') && el.shadowRoot) out.command = el;
  });
  const root = out.command?.shadowRoot;
  if (root) {
    out.commandButtons = [...root.querySelectorAll('[data-command]')].map((el) => ({ label: el.getAttribute('aria-label') || el.getAttribute('title') || text(el), box: box(el) }));
    out.commandText = (root.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 400);
    out.command = { tag: out.command.tagName.toLowerCase(), box: box(out.command) };
  }
  out.docScrollWidth = document.scrollingElement?.scrollWidth;
  return out;
});

async function run(width, height, scale, suffix, clipRole) {
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: scale, reducedMotion: 'reduce' });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(String(error).slice(0, 200)));
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(7000);
  if (clickSelector) {
    await page.locator(clickSelector).first().click({ timeout: 8000 }).catch((error) => console.log('click fail', String(error).slice(0, 120)));
    await page.waitForTimeout(2500);
  }
  await page.screenshot({ path: `${prefix}-full-${suffix}.png` });
  const data = await probe(page);
  data.pageErrors = errors;
  if (scale === 2 && data.roles['command-panel']) {
    const [x, y, w, h] = data.roles['command-panel'][0].box;
    const bar = data.roles['replay']?.[0]?.box;
    const top = Math.max(0, (bar ? Math.min(bar[1], y) : y) - 6);
    const clip = { x: 0, y: top, width, height: Math.min(height - top, y + h - top + 6) };
    await page.screenshot({ path: `${prefix}-bottom-x2.png`, clip });
    data.bottomClip = clip;
  }
  writeFileSync(`${prefix}-probe-${suffix}.json`, JSON.stringify(data, null, 1));
  console.log(`[${suffix}] inputs=${data.counts.inputs} inViewport=${data.counts.inputsInViewport} placeholder=${data.counts.lastPlaceholder} docScrollWidth=${data.docScrollWidth} errors=${errors.length}`);
  for (const [role, list] of Object.entries(data.roles)) {
    for (const item of list) console.log(`   ${role.padEnd(18)} ${JSON.stringify(item.box)} hidden=${item.hidden} ${item.text ? 'text=' + JSON.stringify(item.text.slice(0, 60)) : ''} ${item.kind ? 'kind=' + item.kind : ''}`);
  }
  console.log(`   commandButtons=${(data.commandButtons || []).length}`);
  await context.close();
}

await run(1440, 900, 1, '1440');
await run(1440, 900, 2, '1440x2');
await run(640, 1200, 1, '640x1200');
await browser.close();

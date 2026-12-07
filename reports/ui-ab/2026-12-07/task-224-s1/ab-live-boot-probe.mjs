#!/usr/bin/env node
// task_224 S1 真机验收：对**自动驾驶专用实例的真实前端**（7723，vite dev，源码 = 运行中的 master）开一个全新浏览器上下文，
// 不点任何东西，只看首屏落点 —— 没有上次项目时应当自动进默认沙盒（S1 合并后）。
// 用法：OUT=<dir> node ab-live-boot-probe.mjs [http://127.0.0.1:7723/]
import { createRequire } from 'node:module';
import fs from 'node:fs';
const require = createRequire('/home/hotjp/Work/stratix-autopilot/package.json');
const { chromium } = require('playwright');

const OUT = process.env.OUT;
const url = process.argv[2] ?? 'http://127.0.0.1:7723/';
if (!OUT) { console.error('usage: OUT=<dir> node ab-live-boot-probe.mjs [url]'); process.exit(2); }
fs.mkdirSync(OUT, { recursive: true });
const health = await (await fetch('http://127.0.0.1:7724/health')).json();
const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', headless: true, args: ['--no-sandbox'] });
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, reducedMotion: 'reduce' });
const page = await context.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(`pageerror: ${String(e).slice(0, 200)}`));
page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(`console: ${m.text().slice(0, 200)}`); });
const t0 = Date.now();
await page.goto(url, { waitUntil: 'domcontentloaded' });
await page.waitForFunction(() => document.querySelector('[data-role="overflow"]') !== null, null, { timeout: 120000 });
const mainLayoutAt = Date.now() - t0;
await page.waitForTimeout(8000);
const facts = await page.evaluate(() => {
  const deep = (node, visit) => { for (const child of node.children ?? []) { visit(child); if (child.shadowRoot) deep(child.shadowRoot, visit); deep(child, visit); } };
  const visible = (el) => { const r = el?.getBoundingClientRect(); return !!r && r.width > 0 && r.height > 0; };
  let atlas = null; let tour = null;
  deep(document.body, (el) => { const tag = el.tagName.toLowerCase(); if (tag === 'strat-atlas-screen') atlas = el; if (tag === 'strat-onboarding-tour') tour = el; });
  const brand = document.querySelector('[data-role="return-atlas"]');
  const label = document.querySelector('[data-role="return-atlas-label"]');
  return {
    brandDisabled: brand ? brand.disabled === true || brand.getAttribute('aria-disabled') === 'true' : null,
    brandText: (brand?.innerText ?? '').replace(/\s+/g, ' ').trim(),
    labelHidden: label ? label.hidden : null,
    atlasScreenPresent: !!atlas,
    atlasScreenVisible: visible(atlas),
    onboardingTourPresent: !!tour,
    onboardingTourVisible: visible(tour),
    dialogs: document.querySelectorAll('[role="dialog"]').length,
    lastProject: localStorage.getItem('stratix.world-navigation.last-project'),
  };
});
await page.screenshot({ path: `${OUT}/live-boot-1440x900.png` });
const snapshot = await (async () => {
  const { WebSocket } = require('ws');
  return new Promise((resolve, reject) => {
    const ws = new WebSocket('ws://127.0.0.1:7724/ws/world-sync');
    const timer = setTimeout(() => { ws.close(); reject(new Error('snapshot timeout')); }, 15000);
    ws.on('open', () => ws.send(JSON.stringify({ type: 'hello', protocolVersion: 3, clientId: 'ab-224-s1-live-probe' })));
    ws.on('error', reject);
    ws.on('message', (raw) => {
      const m = JSON.parse(String(raw));
      if (m.type !== 'snapshot') return;
      clearTimeout(timer);
      ws.close();
      resolve({ seq: m.seq, activeInstanceId: m.state.activeInstanceId, instances: (m.state.projectInstances ?? []).map((i) => ({ instanceId: i.instanceId, status: i.status, archived: i.archived })) });
    });
  });
})();
const result = { capturedAt: new Date().toISOString(), url, commit: health.commit, taskEngine: health.build?.taskEngine?.status, mainLayoutAtMs: mainLayoutAt, ...facts, snapshot, pageErrors: errors.slice(0, 8) };
fs.writeFileSync(`${OUT}/ab-live-boot-probe.json`, JSON.stringify(result, null, 1));
console.log(JSON.stringify(result));
await browser.close();

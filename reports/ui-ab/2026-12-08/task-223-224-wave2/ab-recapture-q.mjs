#!/usr/bin/env node
// M4 wave-2 复拍：总览态「?」小标记区域（M4 报 B 侧低 1px）。每侧连拍 2 次（全新上下文），2x 像素密度，裁同一块区域。
// 用法：OUT=<dir> node ab-recapture-q.mjs a-master=<url> b-candidate=<url>
import { createRequire } from 'node:module';
import fs from 'node:fs';
const require = createRequire('/home/hotjp/Work/stratix-autopilot/package.json');
const { chromium } = require('playwright');
const OUT = process.env.OUT;
const sides = Object.fromEntries(process.argv.slice(2).map((pair) => pair.split('=')));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', headless: true, args: ['--no-sandbox'] });
for (const [name, base] of Object.entries(sides)) {
  for (const run of [1, 2]) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, reducedMotion: 'reduce' });
    const page = await context.newPage();
    await page.goto(`${base}/?stratix-remote=1`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => document.querySelector('[data-role="overflow"]') !== null, null, { timeout: 120000 });
    await page.waitForFunction(() => document.querySelector('[data-role="return-atlas"]')?.disabled === false, null, { timeout: 60000 }).catch(() => undefined);
    await sleep(8000);
    await page.locator('[data-role="return-atlas"]').first().click({ timeout: 8000 });
    await sleep(3500);
    await page.screenshot({ path: `${OUT}/${name}-overview-run${run}@2x.png` });
    await context.close();
    console.log(`[${name}] run ${run} saved`);
  }
}
await browser.close();

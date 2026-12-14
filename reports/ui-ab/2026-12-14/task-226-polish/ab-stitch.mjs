#!/usr/bin/env node
/**
 * A/B 左右拼图（task_1797214550031_62）。
 *
 * 四张：桌面 1440×900 / 窄屏 640×1200 × 抽屉关 / 开。每张 = 左「A 修前」+ 右「B 修后」，
 * 同一份数据、同一视口，只差代码版本（两版的取证来自同一台 vite 的前后两轮，代理同一台 service 7724）。
 *
 * 拼图用浏览器 canvas 做（Playwright 已在本机就位，不引新依赖）：两张 PNG 各画一半，
 * 顶上压一条标签带（A / B + 镜头名），中间 2px 分隔线。
 *
 * 用法：node ab-stitch.mjs
 */
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';

const require = createRequire('/home/hotjp/Work/stratix-autopilot/package.json');
const { chromium } = require('playwright');

const DIR = path.dirname(new URL(import.meta.url).pathname);
const CAPTURE = path.join(DIR, 'capture');
const SHOTS = [
  { key: '1440x900', state: 'closed', label: '桌面 1440×900 · 抽屉关' },
  { key: '1440x900', state: 'open', label: '桌面 1440×900 · 抽屉开' },
  { key: '640x1200', state: 'closed', label: '窄屏 640×1200 · 抽屉关' },
  { key: '640x1200', state: 'open', label: '窄屏 640×1200 · 抽屉开' },
];

const readDataUrl = (file) => `data:image/png;base64,${fs.readFileSync(file).toString('base64')}`;

const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', headless: true, args: ['--no-sandbox'] });
const page = await browser.newPage();
const written = [];

for (const shot of SHOTS) {
  const aFile = path.join(CAPTURE, 'a', `a-${shot.key}-${shot.state}.png`);
  const bFile = path.join(CAPTURE, 'b', `b-${shot.key}-${shot.state}.png`);
  if (!fs.existsSync(aFile) || !fs.existsSync(bFile)) {
    console.error(`missing ${aFile} / ${bFile}`);
    continue;
  }
  const out = path.join(DIR, `ab-${shot.key}-${shot.state}.png`);
  const dataUrl = await page.evaluate(async ({ aUrl, bUrl, label }) => {
    const load = (src) => new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('image decode failed'));
      img.src = src;
    });
    const [a, b] = await Promise.all([load(aUrl), load(bUrl)]);
    const header = 34;
    const gap = 2;
    const canvas = document.createElement('canvas');
    canvas.width = a.width + b.width + gap;
    canvas.height = Math.max(a.height, b.height) + header;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#0b0e13';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(a, 0, header);
    ctx.drawImage(b, a.width + gap, header);
    ctx.fillStyle = '#11151c';
    ctx.fillRect(0, 0, canvas.width, header);
    ctx.fillStyle = '#8fb7ff';
    ctx.font = 'bold 20px sans-serif';
    ctx.fillText(`A 修前 · ${label}`, 10, 23);
    ctx.fillStyle = '#7ee0a1';
    ctx.fillText(`B 修后 · ${label}`, a.width + gap + 10, 23);
    ctx.fillStyle = '#e6e9ef';
    ctx.fillRect(a.width, header, gap, canvas.height - header);
    return canvas.toDataURL('image/png');
  }, { aUrl: readDataUrl(aFile), bUrl: readDataUrl(bFile), label: shot.label });
  fs.writeFileSync(out, Buffer.from(dataUrl.split(',')[1], 'base64'));
  written.push(out);
  console.log(`written ${out}`);
}

await browser.close();
console.log(`done: ${written.length} 张拼图`);

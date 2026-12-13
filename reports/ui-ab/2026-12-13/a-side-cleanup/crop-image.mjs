#!/usr/bin/env node
// 图片取景器：把一张 PNG 的某个矩形放大裁出来（给强视觉模型看细节 / 自己也好看）。
// 用法：node crop-image.mjs <in.png> <out.png> <x> <y> <w> <h> [scale]
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';

const require = createRequire(path.join(process.cwd(), 'package.json'));
const { chromium } = require('playwright');

const [inFile, outFile, x, y, w, h, scaleArg] = process.argv.slice(2);
if (!inFile || !outFile) {
  console.error('usage: node crop-image.mjs <in.png> <out.png> <x> <y> <w> <h> [scale]');
  process.exit(2);
}
const scale = Number(scaleArg ?? 3);
const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', headless: true, args: ['--no-sandbox'] });
const page = await browser.newPage({ viewport: { width: 400, height: 300 }, deviceScaleFactor: 1 });
const data = fs.readFileSync(path.resolve(inFile)).toString('base64');
const html = `<!doctype html><html><body style="margin:0;background:#000">
<img id="i" src="data:image/png;base64,${data}" style="display:block;image-rendering:pixelated">
<script>
  const img = document.getElementById('i');
  img.onload = () => {
    const d = document.createElement('div');
    d.id = 'crop';
    d.style.cssText = 'position:absolute;left:0;top:0;overflow:hidden;image-rendering:pixelated';
    d.style.width = (${w} * ${scale}) + 'px';
    d.style.height = (${h} * ${scale}) + 'px';
    const c = document.createElement('canvas');
    c.width = ${w} * ${scale};
    c.height = ${h} * ${scale};
    const ctx = c.getContext('2d');
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(img, ${x}, ${y}, ${w}, ${h}, 0, 0, c.width, c.height);
    document.body.innerHTML = '';
    document.body.appendChild(c);
    document.title = 'ready';
  };
</script></body></html>`;
await page.setContent(html);
await page.waitForFunction(() => document.title === 'ready', null, { timeout: 20000 });
await page.setViewportSize({ width: Math.round(w * scale), height: Math.round(h * scale) });
await page.screenshot({ path: path.resolve(outFile) });
await browser.close();
console.log(`wrote ${outFile} (${w}x${h} @${scale}x)`);

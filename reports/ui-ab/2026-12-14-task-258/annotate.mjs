#!/usr/bin/env node
/**
 * 新手引导窄屏几何 · 几何标注（2026-12-14 · task_1797202187842_18）
 *
 * why 要标注图：评审要**真看图**才能判断「遮罩压没压满屏 / 聚光环在不在视野里 /
 * 气泡有没有被裁」—— 但几何差异（几百 px 的位置）光看整屏图看不出来。
 * 本脚本把取证时量到的矩形**画回**截图上：
 *   · 红 = 四块遮罩（veil-t/b/l/r）实际覆盖到的区域（含视口外溢出部分）；
 *   · 绿 = 聚光环（ring）；蓝 = 提示气泡（bubble）；黄 = 视口边界。
 *
 * 用法：node annotate.mjs <out-dir> <side> [lens]
 */
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const [OUT, SIDE, LENS] = process.argv.slice(2);
if (!OUT || !SIDE) {
  console.error('usage: node annotate.mjs <out-dir> <side> [lens]');
  process.exit(2);
}
const report = JSON.parse(fs.readFileSync(path.join(OUT, `capture-${SIDE}.json`), 'utf8'));

const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', headless: true, args: ['--no-sandbox'] });
const page = await browser.newPage();

for (const [lens, data] of Object.entries(report.lenses)) {
  if (LENS && !lens.startsWith(LENS)) continue;
  for (const step of data.steps) {
    const src = path.join(OUT, `${SIDE}-${lens}-step${step.index + 1}.png`);
    if (!fs.existsSync(src)) continue;
    // 视口尺寸（截图就是视口大小 —— 1:1，无需缩放）。
    const { vw, vh } = step.viewport;
    const draws = [];
    // 视口边界（黄虚线）。
    draws.push('-stroke', '#ffd84d', '-strokewidth', '2', '-fill', 'none', '-draw', `rectangle 1,1 ${vw - 2},${vh - 2}`);
    // 四块遮罩（红半透明填充 + 红边）。
    for (const role of ['veil-t', 'veil-b', 'veil-l', 'veil-r']) {
      const r = step.rects[role];
      if (!r || r.display === 'none' || r.w <= 0 || r.h <= 0) continue;
      draws.push(
        '-fill', 'rgba(255,64,64,0.18)', '-stroke', '#ff4040', '-strokewidth', '1',
        '-draw', `rectangle ${r.x},${r.y} ${r.x + r.w},${r.y + r.h}`
      );
    }
    // 聚光环（绿）。
    const ring = step.ring ?? step.rects.ring;
    if (ring && ring.display !== 'none') {
      draws.push(
        '-fill', 'none', '-stroke', '#39d353', '-strokewidth', '2',
        '-draw', `rectangle ${ring.x},${ring.y} ${ring.x + ring.w},${ring.y + ring.h}`
      );
    }
    // 气泡（蓝）。
    const bubble = step.rects.bubble;
    if (bubble && bubble.display !== 'none') {
      draws.push(
        '-fill', 'none', '-stroke', '#58a6ff', '-strokewidth', '2',
        '-draw', `rectangle ${bubble.x},${bubble.y} ${bubble.x + bubble.w},${bubble.y + bubble.h}`
      );
    }
    const out = path.join(OUT, `annotated-${SIDE}-${lens}-step${step.index + 1}.png`);
    execFileSync('convert', [src, ...draws, out]);
    console.log(`${out}  视口 ${vw}×${vh}  遮罩覆盖 ${step.veilArea.ratio}`);
  }
}

await browser.close();

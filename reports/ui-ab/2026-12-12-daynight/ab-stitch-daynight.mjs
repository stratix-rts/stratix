#!/usr/bin/env node
/**
 * 昼夜 A/B 拼图（左=昼，右=夜）—— mission_1796651148230_5。
 *
 * what：把捕获脚本拍的两屏拼成一张（左昼右夜），另出一张细节对照（放大后的窗光）。
 * how：ImageMagick（与仓内既有 ab-stitch 脚本同款：nearest 放大 + 左上角标注）。
 * why 不改标签字号：评审看的是「同一场景两种灯光」，标注只用来标明哪边是哪边。
 *
 * 用法：node reports/ui-ab/2026-12-12-daynight/ab-stitch-daynight.mjs
 */
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FONT_CANDIDATES = [
  '/usr/share/fonts/noto-cjk/NotoSansCJK-Light.ttc',
  '/usr/share/fonts/noto-cjk/NotoSansCJK-Regular.ttc',
  '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf',
];
const FONT = FONT_CANDIDATES.find((file) => fs.existsSync(file)) ?? null;

const magick = (...args) => execFileSync('magick', args, { stdio: ['ignore', 'ignore', 'ignore'] });

/** 打标签（左上角一条横带）。 */
function labeled(src, text, dst, scale) {
  const args = [src, '-filter', 'point', '-resize', `${Math.round(scale * 100)}%`];
  if (FONT) args.push('-font', FONT);
  args.push(
    '-background', '#121418',
    '-gravity', 'NorthWest',
    '-splice', '0x26',
    '-pointsize', '15',
    '-fill', '#e6eaf0',
    '-annotate', '+6+3', text,
    dst
  );
  magick(...args);
}

/** 左右拼（中间留 3px 缝）。 */
function hstack(files, out) {
  magick(...files, '-background', '#5a6068', '-splice', '3x0', '+append', out);
}

function pair(dayFile, nightFile, out, labelDay, labelNight, scale) {
  const tmpDay = `${out}.day.tmp.png`;
  const tmpNight = `${out}.night.tmp.png`;
  labeled(dayFile, labelDay, tmpDay, scale);
  labeled(nightFile, labelNight, tmpNight, scale);
  hstack([tmpDay, tmpNight], out);
  fs.rmSync(tmpDay, { force: true });
  fs.rmSync(tmpNight, { force: true });
}

const made = [];
const day = path.join(HERE, 'day.png');
const night = path.join(HERE, 'night.png');
if (!fs.existsSync(day) || !fs.existsSync(night)) {
  console.error('缺 day.png / night.png —— 先跑 ab-capture-daynight.mjs');
  process.exit(2);
}
pair(day, night, path.join(HERE, 'day-night.png'), '昼（day）· 同一套建模', '夜（night）· 同一套建模', 1);
made.push('day-night.png');

const dayDetail = path.join(HERE, 'day-detail.png');
const nightDetail = path.join(HERE, 'night-detail.png');
if (fs.existsSync(dayDetail) && fs.existsSync(nightDetail)) {
  pair(
    dayDetail,
    nightDetail,
    path.join(HERE, 'day-night-detail.png'),
    '昼（day）· 窗光细节',
    '夜（night）· 窗光细节',
    1
  );
  made.push('day-night-detail.png');
}

fs.writeFileSync(
  path.join(HERE, 'stitch-summary.json'),
  JSON.stringify({ made, font: FONT }, null, 2)
);
console.log(made.join('\n'));

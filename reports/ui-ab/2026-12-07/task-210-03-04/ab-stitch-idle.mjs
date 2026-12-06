#!/usr/bin/env node
// task_210_03_04 评审图：
//  ① 帧条：A（master）四个冻结时刻 ×4 最近邻放大一行，B（候选）四个冻结时刻一行，上下叠放；
//  ② 全幅 1440 左右拼图（0.6x）；③ 窄屏 640 左右拼图（1x）。
// 用法：OUT=<dir> DST=<dir> node stitch-idle.mjs
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
const OUT = process.env.OUT;
const DST = process.env.DST;
fs.mkdirSync(DST, { recursive: true });
const cap = JSON.parse(fs.readFileSync(`${OUT}/ab-capture.json`, 'utf8'));
const FONT = '/usr/share/fonts/noto-cjk/NotoSansCJK-Light.ttc';
const magick = (...args) => execFileSync('magick', args, { stdio: ['ignore', 'ignore', 'ignore'] });
const LA = 'a-master', LB = 'b-idle';
const tmp = (n) => `${DST}/.${n}.png`;
function labeled(src, text, dst, scale, point = 15) {
  magick(src, '-filter', 'point', '-resize', `${Math.round(scale * 100)}%`, '-background', '#121418', '-gravity', 'NorthWest', '-splice', '0x26', '-font', FONT, '-pointsize', String(point), '-fill', '#e6eaf0', '-annotate', '+6+3', text, dst);
}
function hstack(files, out) {
  magick(...files, '-background', '#5a6068', '-splice', '3x0', '+append', out);
}
function pair(left, right, out, textA, textB, scale) {
  labeled(left, textA, tmp('la'), scale); labeled(right, textB, tmp('lb'), scale);
  hstack([tmp('la'), tmp('lb')], out);
  [tmp('la'), tmp('lb')].forEach((f) => fs.unlinkSync(f));
}
const made = [];
// ① 帧条
const strip = (label, title) => {
  const files = [];
  cap.frozen[label].forEach((f, i) => {
    const src = f.file;
    if (!src || !fs.existsSync(src)) return;
    const name = f.facts?.name ?? '?';
    const dst = tmp(`${label}-${i}`);
    labeled(src, `${title} · 时刻 ${i + 1} · 帧 ${name}`, dst, 4);
    files.push(dst);
  });
  hstack(files, tmp(`${label}-strip`));
  files.forEach((f) => fs.unlinkSync(f));
  return tmp(`${label}-strip`);
};
const sa = strip(LA, 'A（基线 master）');
const sb = strip(LB, 'B（候选 idle 行）');
magick(sa, sb, '-background', '#5a6068', '-splice', '0x3', '-append', `${DST}/AB-frame-strip-x4.png`);
[sa, sb].forEach((f) => fs.unlinkSync(f));
made.push('AB-frame-strip-x4.png');
// ② 全幅
pair(`${OUT}/${LA}-full-1440.png`, `${OUT}/${LB}-full-1440.png`, `${DST}/AB-full-1440.png`, 'A（基线 master）· 静止战场', 'B（候选 idle 行）· 静止战场', 0.6);
made.push('AB-full-1440.png');
// ③ 窄屏
pair(`${OUT}/${LA}-narrow-full-640.png`, `${OUT}/${LB}-narrow-full-640.png`, `${DST}/AB-full-640.png`, 'A（基线 master）· 640', 'B（候选 idle 行）· 640', 1);
made.push('AB-full-640.png');
fs.writeFileSync(`${DST}/stitch-summary.json`, JSON.stringify({ made }, null, 1));
console.log(made.join('\n'));

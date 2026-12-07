#!/usr/bin/env node
// task_212_02 评审图：设置屏（滚到「偏好」组）的左右拼图 —— A = master 90d425c2，B = 候选 90ae5366。
// 两侧同一份世界快照（夹具 7751）、同一条点击路径（顶栏「⋯」→「设置」）、同一滚动位（偏好组贴顶）。
//  ① 1440×900 设置屏 body 可见区；② 640×900 同上；③ 设置屏默认滚动位整屏（看「轻引导」行相对首屏折叠线的位置）；
//  ④ B 的「轻引导」行特写（2 倍图原尺寸）；⑤ B 在设置屏点「重看」后的第 1 步（返修证据）。
// 用法：OUT=/tmp/ab21202/out DST=<dir> node ab-stitch-settings.mjs
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
const OUT = process.env.OUT;
const DST = process.env.DST;
const LA = 'a-master', LB = 'b-candidate';
const TA = 'A · master 90d425c2', TB = 'B · 候选 90ae5366';
fs.mkdirSync(DST, { recursive: true });
const FONT = '/usr/share/fonts/noto-cjk/NotoSansCJK-Light.ttc';
const magick = (...args) => execFileSync('magick', args, { stdio: ['ignore', 'ignore', 'ignore'], maxBuffer: 1 << 28 });
const tmp = (n) => `${DST}/.${n}.png`;
const made = [];
/** 左右各一张：缩放 → 顶部加标注条，再左右拼（中间 3px 分隔）。 */
function pair(name, fileA, fileB, scale, textA, textB) {
  const one = (src, text, dst) => {
    const args = [`${OUT}/${src}`];
    if (scale !== 1) args.push('-filter', 'Lanczos', '-resize', `${Math.round(scale * 100)}%`);
    args.push('-background', '#121418', '-gravity', 'NorthWest', '-splice', '0x26',
      '-font', FONT, '-pointsize', '14', '-fill', '#e6eaf0', '-annotate', '+6+4', text, dst);
    magick(...args);
  };
  one(fileA, textA, tmp('la'));
  one(fileB, textB, tmp('lb'));
  magick(tmp('la'), tmp('lb'), '-background', '#5a6068', '-splice', '3x0', '+append', `${DST}/${name}`);
  [tmp('la'), tmp('lb')].forEach((f) => fs.unlinkSync(f));
  made.push(name);
}
function single(name, src, scale, text) {
  const args = [`${OUT}/${src}`];
  if (scale !== 1) args.push('-filter', 'Lanczos', '-resize', `${Math.round(scale * 100)}%`);
  args.push('-background', '#121418', '-gravity', 'NorthWest', '-splice', '0x26',
    '-font', FONT, '-pointsize', '14', '-fill', '#e6eaf0', '-annotate', '+6+4', text, `${DST}/${name}`);
  magick(...args);
  made.push(name);
}
pair('AB-1-settings-preferences-1440x900.png', `${LA}-settings-body-1440x900@2x.png`, `${LB}-settings-body-1440x900@2x.png`, 0.5,
  `${TA} · 设置屏（滚到「偏好」组）· 1440×900`, `${TB} · 同一滚动位 · 偏好组末行多了「轻引导 / 重看」`);
pair('AB-2-settings-preferences-640x900.png', `${LA}-settings-body-640x900@2x.png`, `${LB}-settings-body-640x900@2x.png`, 0.5,
  `${TA} · 设置屏（滚到「偏好」组）· 640×900`, `${TB} · 同一滚动位 · 640×900`);
pair('AB-3-settings-default-scroll-1440x900.png', `${LA}-settings-full-1440x900@2x.png`, `${LB}-settings-full-1440x900@2x.png`, 0.5,
  `${TA} · 设置屏打开时的默认滚动位（整屏）`, `${TB} · 设置屏打开时的默认滚动位（整屏）`);
single('B-4-tour-row-zoom@2x.png', `${LB}-tour-row-zoom@2x.png`, 1, `${TB} · 「轻引导」行特写（2 倍图原尺寸）`);
single('B-5-replay-step1-from-settings-1440x900.png', `${LB}-replay-step1-1440x900@2x.png`, 0.5, `${TB} · 在设置屏点「重看」后的第 1 步（R3 返修证据）`);
console.log(JSON.stringify(made));

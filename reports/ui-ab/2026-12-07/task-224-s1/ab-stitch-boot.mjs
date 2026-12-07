#!/usr/bin/env node
// task_224 S1 评审图：冷启动首屏落点的左右拼图 —— A = master 3a8f4bb3（停在全局地图），B = 候选（自动进默认沙盒战场）。
// 两版读同一份模板快照（夹具 7751：大厅态 activeInstanceId=null，实例清单 = 默认沙盒 + wsp_alpha），各自独立连接态。
//  ① 冷启动·没有上次项目 1440×900；② 冷启动·上次项目已归档 1440×900；③ 冷启动·没有上次项目 640×1200；
//  ④ 顶栏品牌位放大（1440·fresh，左上 360×48 裁剪 ×3）—— 文案与可用性差异。
// 用法：OUT=/tmp/ab224s1/out DST=<dir> node ab-stitch-boot.mjs
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
const OUT = process.env.OUT ?? '/tmp/ab224s1/out';
const DST = process.env.DST ?? '.';
const LA = 'a-master';
const LB = 'b-candidate';
const TA = process.env.TA ?? 'A · master 3a8f4bb3';
const TB = process.env.TB ?? 'B · 候选 S1 (task_224)';
fs.mkdirSync(DST, { recursive: true });
const FONT = '/usr/share/fonts/noto-cjk/NotoSansCJK-Light.ttc';
const magick = (...args) => execFileSync('magick', args, { stdio: ['ignore', 'ignore', 'ignore'], maxBuffer: 1 << 28 });
const tmp = (n) => `${DST}/.${n}.png`;
const made = [];

/** 左右各一张：裁剪 → 缩放 → 顶部加标注条，再左右拼（中间 3px 分隔）。 */
function pair(name, fileA, fileB, crop, scale, textA, textB) {
  const one = (src, text, dst) => {
    const args = [`${OUT}/${src}`];
    if (crop) args.push('-crop', crop, '+repage');
    if (scale !== 1) args.push('-filter', 'point', '-resize', `${Math.round(scale * 100)}%`);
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

pair('AB-1-boot-fresh-1440x900.png',
  `${LA}-fresh-1440x900.png`, `${LB}-fresh-1440x900.png`, null, 0.75,
  `${TA} · 冷启动 · 没有上次项目 1440×900`,
  `${TB} · 同一份快照 · 冷启动 · 没有上次项目 1440×900`);

pair('AB-2-boot-stale-archived-1440x900.png',
  `${LA}-stale-1440x900.png`, `${LB}-stale-1440x900.png`, null, 0.75,
  `${TA} · 冷启动 · 上次项目已归档 1440×900`,
  `${TB} · 同一份快照 · 冷启动 · 上次项目已归档 1440×900`);

pair('AB-3-boot-fresh-640x1200.png',
  `${LA}-fresh-640x1200.png`, `${LB}-fresh-640x1200.png`, null, 0.75,
  `${TA} · 冷启动 · 没有上次项目 640×1200`,
  `${TB} · 同一份快照 · 冷启动 · 没有上次项目 640×1200`);

pair('AB-4-brand-slot-x3-1440.png',
  `${LA}-fresh-1440x900.png`, `${LB}-fresh-1440x900.png`, '360x48+0+0', 3,
  `${TA} · 顶栏品牌位（左上 360×48 ×3）`,
  `${TB} · 顶栏品牌位（左上 360×48 ×3）`);

fs.writeFileSync(`${DST}/stitch-summary.json`, JSON.stringify({ made, capturedAt: new Date().toISOString() }, null, 1));
console.log(made.join('\n'));

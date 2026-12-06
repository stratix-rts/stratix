#!/usr/bin/env node
// task_231 评审图：任务看板（<strat-task-board>）的左右拼图 —— A = master 19caefab，B = 候选；
// 两版读的是同一份任务数据（夹具 7751 的 world-sync 快照 + 首读缓存回放的结果信封）。
//  ① 默认状态整屏 1440×900；② 默认状态下看板槽位的可见区（1440×900）；
//  ③ 展开「已完成」列后的槽位可见区（1440×900，真实默认视口）；④ 同上但视口 1440×2000；
//  ⑤ 点开「已完成」第一条的详情（1440×2000）；⑥ 展开「异常阻断」列（1440×2000）。
// 用法：OUT=/tmp/ab231/out DST=<dir> node ab-stitch-board.mjs
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
const OUT = process.env.OUT;
const DST = process.env.DST;
const LA = process.env.LA ?? 'a-master';
const LB = process.env.LB ?? 'b-candidate';
const TA = process.env.TA ?? 'A · master 19caefab';
const TB = process.env.TB ?? 'B · 候选';
fs.mkdirSync(DST, { recursive: true });
const cap = JSON.parse(fs.readFileSync(`${OUT}/ab-capture-board.json`, 'utf8'));
const A = cap.sides[LA];
const B = cap.sides[LB];
const FONT = '/usr/share/fonts/noto-cjk/NotoSansCJK-Light.ttc';
const magick = (...args) => execFileSync('magick', args, { stdio: ['ignore', 'ignore', 'ignore'], maxBuffer: 1 << 28 });
const tmp = (n) => `${DST}/.${n}.png`;
const made = [];
const h = (r) => `看板内容高 ${r.board.h}px`;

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

pair('AB-1-full-default-1440x900.png',
  `${LA}-full-default-1440x900.png`, `${LB}-full-default-1440x900.png`, null, 0.75,
  `${TA} · 任务看板默认状态 1440×900 · ${h(A.default)}`,
  `${TB} · 同一份数据 · ${h(B.default)}`);

pair('AB-2-board-default-slot-1440x900.png',
  `${LA}-board-default-slot-1440x900.png`, `${LB}-board-default-slot-1440x900.png`, null, 1,
  `${TA} · 看板槽位可见区 1440×900 · ${h(A.default)}`,
  `${TB} · 看板槽位可见区 1440×900 · ${h(B.default)}`);

pair('AB-3-board-completed-open-slot-1440x900.png',
  `${LA}-board-completed-open-slot-1440x900.png`, `${LB}-board-completed-open-slot-1440x900.png`, null, 1,
  `${TA} · 「已完成」列展开 · 槽位可见区 1440×900`,
  `${TB} · 「已完成」列展开 · 槽位可见区 1440×900`);

pair('AB-4-board-completed-open-slot-1440x2000.png',
  `${LA}-board-completed-open-slot-1440x2000.png`, `${LB}-board-completed-open-slot-1440x2000.png`, null, 1,
  `${TA} · 「已完成」列展开 · 槽位可见区 1440×2000`,
  `${TB} · 「已完成」列展开 · 槽位可见区 1440×2000`);

pair('AB-5-board-detail-first-completed-slot-1440x2000.png',
  `${LA}-board-detail-first-completed-slot-1440x2000.png`, `${LB}-board-detail-first-completed-slot-1440x2000.png`, null, 1,
  `${TA} · 点开「已完成」第一条的详情 · 槽位可见区 1440×2000`,
  `${TB} · 点开「已完成」第一条的详情 · 槽位可见区 1440×2000`);

pair('AB-6-board-failed-open-slot-1440x2000.png',
  `${LA}-board-failed-open-slot-1440x2000.png`, `${LB}-board-failed-open-slot-1440x2000.png`, null, 1,
  `${TA} · 「异常阻断」列展开 · 槽位可见区 1440×2000`,
  `${TB} · 「异常阻断」列展开 · 槽位可见区 1440×2000`);

fs.writeFileSync(`${DST}/stitch-summary.json`, JSON.stringify({ made, capturedAt: cap.capturedAt }, null, 1));
console.log(made.join('\n'));

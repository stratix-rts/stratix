#!/usr/bin/env node
// 机器量图（不是看图）：逐像素核对每张 A|B 拼图 —— 顶部 30px 标题条之下，左半 == A 源图、右半 == B 源图，
// 中间 8px 分隔条。只证明「拼图没有改动两侧像素」，不替代视觉评审。
import { createRequire } from 'node:module';
import fs from 'node:fs';
const require = createRequire('/home/hotjp/Work/stratix-autopilot/package.json');
const { PNG } = require('pngjs');
const read = (file) => PNG.sync.read(fs.readFileSync(file));
const same = (ab, ax, a) => {
  if (ab.width !== a.width || ab.height !== a.height) return false;
  for (let i = 0; i < a.data.length; i += 1) if (ab.data[i] !== a.data[i]) return false;
  return true;
};
const crop = (img, x0, y0, w, h) => {
  const out = new PNG({ width: w, height: h });
  PNG.bitblt(img, out, x0, y0, w, h, 0, 0);
  return out;
};
const PAIRS = {
  'AB-1-default-slot-1440x900.png': ['a-board-default-slot-1440x900.png', 'b-board-default-slot-1440x900.png'],
  'AB-2-completed-open-slot-1440x900.png': ['a-board-completed-open-slot-1440x900.png', 'b-board-completed-open-slot-1440x900.png'],
  'AB-3-completed-open-slot-1440x2000.png': ['a-board-completed-open-slot-1440x2000.png', 'b-board-completed-open-slot-1440x2000.png'],
  'AB-4-old-card-detail-slot-1440x900.png': ['a-board-detail-old-completed-slot-1440x900.png', 'b-board-detail-old-completed-slot-1440x900.png'],
  'AB-5-old-card-detail-card.png': ['a-board-detail-old-completed-card-1440x900.png', 'b-board-detail-old-completed-card-1440x900.png'],
  'AB-6-failed-open-slot-1440x900.png': ['a-board-failed-open-slot-1440x900.png', 'b-board-failed-open-slot-1440x900.png'],
};
let allOk = true;
const results = {};
for (const [name, [fa, fb]] of Object.entries(PAIRS)) {
  const ab = read(name); const a = read(fa); const b = read(fb);
  const h = Math.max(a.height, b.height);
  const left = same(crop(ab, 0, 30, a.width, a.height), null, a);
  const right = same(crop(ab, a.width + 8, 30, b.width, b.height), null, b);
  const sizeOk = ab.width === a.width + 8 + b.width && ab.height === h + 30;
  // 分隔条颜色（取正中一像素）
  const di = (30 * ab.width + a.width + 4) * 4;
  const divider = [ab.data[di], ab.data[di + 1], ab.data[di + 2]];
  const dividerOk = divider.join(',') === '240,160,48';
  allOk = allOk && left && right && sizeOk && dividerOk;
  results[name] = { size: `${ab.width}x${ab.height}`, leftEqualsA: left, rightEqualsB: right, sizeOk, dividerOk };
  console.log(`${name}: ${ab.width}x${ab.height} left==A:${left} right==B:${right} size:${sizeOk} divider:${dividerOk}`);
}
fs.writeFileSync('ab-stitch-verify.json', JSON.stringify({ allOk, results }, null, 1));
console.log(allOk ? 'ALL_OK' : 'MISMATCH');
process.exit(allOk ? 0 : 1);

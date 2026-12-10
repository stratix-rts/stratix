#!/usr/bin/env node
// v2（冻结帧）采集 → 评审图：每张事件图三份：全幅左右拼图、裁剪区左右拼图、主演 2x 最近邻放大左右拼图。
// 用法：node stitch2.mjs <outDir> <labelA> <labelB> <stitchDir> "<A 标题>" "<B 标题>"
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
const [OUT, LA, LB, DST, TITLE_A, TITLE_B] = process.argv.slice(2);
fs.mkdirSync(DST, { recursive: true });
const cap = JSON.parse(fs.readFileSync(`${OUT}/capture.json`, 'utf8'));
const FONT = '/usr/share/fonts/noto-cjk/NotoSansCJK-Light.ttc';
const magick = (...args) => execFileSync('magick', args, { stdio: ['ignore', 'ignore', 'ignore'] });
function label(src, text, dst, point = 16) {
  magick(src, '-background', '#121418', '-gravity', 'NorthWest', '-splice', '0x28', '-font', FONT, '-pointsize', String(point), '-fill', '#e6eaf0', '-annotate', '+8+4', text, dst);
}
function pair(left, right, out, textA, textB, scale = 1) {
  const l = `${DST}/.l.png`; const r = `${DST}/.r.png`;
  const prep = (src, dst) => {
    if (scale === 1) fs.copyFileSync(src, dst);
    else magick(src, '-filter', 'point', '-resize', `${Math.round(scale * 100)}%`, dst);
  };
  prep(left, l); prep(right, r);
  label(l, textA, `${DST}/.la.png`); label(r, textB, `${DST}/.lb.png`);
  magick(`${DST}/.la.png`, `${DST}/.lb.png`, '+append', '-background', '#5a6068', '-splice', '4x0', out);
  [l, r, `${DST}/.la.png`, `${DST}/.lb.png`].forEach((f) => fs.unlinkSync(f));
}
function crop(src, box, dst, scale) {
  magick(src, '-crop', `${box.width}x${box.height}+${box.x}+${box.y}`, '+repage', '-filter', 'point', '-resize', `${Math.round(scale * 100)}%`, dst);
}
const position = {};
for (const ev of cap.events) {
  if (!ev.still) continue;
  for (const lab of Object.keys(ev.still)) for (const u of ev.still[lab].units) position[`${ev.name}|${lab}|${u.name}`] = { sx: u.sx, sy: u.sy };
}
const ACTOR = { '01-started-salute-350ms': '拾薪', '02-completed-twirl-450ms': '执矩', '03-failed-scratch-50ms': '衡宇', '04-completed-long-1500ms': '织云', '11-narrow-completed-bubble-1500ms': '拾薪', '12-narrow-started-salute-350ms': '砚青', '13-narrow-completed-450ms': '砚青', '20-reduced-started-350ms': '拾薪', '21-reduced-completed-450ms': '执矩', '22-reduced-failed-50ms': '衡宇' };
const made = [];
for (const ev of cap.events) {
  const name = ev.name;
  if (!ev.still && !ev.frozen) continue;
  const reduced = name.includes('reduced');
  const la = reduced ? `${LA}-reduced` : LA;
  const lb = reduced ? `${LB}-reduced` : LB;
  const fa = `${OUT}/${la}-${name}.png`; const fb = `${OUT}/${lb}-${name}.png`;
  if (fs.existsSync(fa) && fs.existsSync(fb)) { pair(fa, fb, `${DST}/AB-full-${name}.png`, `${TITLE_A} · ${name}`, `${TITLE_B} · ${name}`, 0.6); made.push(`AB-full-${name}.png`); }
  const ca = `${OUT}/${la}-${name}-clip.png`; const cb = `${OUT}/${lb}-${name}-clip.png`;
  if (fs.existsSync(ca) && fs.existsSync(cb)) { pair(ca, cb, `${DST}/AB-clip-${name}.png`, `${TITLE_A} · ${name}`, `${TITLE_B} · ${name}`, 1.3); made.push(`AB-clip-${name}.png`); }
  const actor = ACTOR[name];
  if (!actor) continue;
  const base = name.startsWith('1') ? '10-narrow-idle' : '00-idle';
  const posA = position[`${base}|${LA}|${actor}`]; const posB = position[`${base}|${LB}|${actor}`];
  if (!posA || !posB) { made.push(`(skip actor crop ${name}: no position)`); continue; }
  const box = (p) => ({ x: Math.max(0, Math.round(p.sx - 120)), y: Math.max(0, Math.round(p.sy - 285)), width: 240, height: 325 });
  crop(fa, box(posA), `${DST}/.ca.png`, 2); crop(fb, box(posB), `${DST}/.cb.png`, 2);
  pair(`${DST}/.ca.png`, `${DST}/.cb.png`, `${DST}/AB-actor-${name}.png`, `${TITLE_A} · ${actor}`, `${TITLE_B} · ${actor}`);
  fs.unlinkSync(`${DST}/.ca.png`); fs.unlinkSync(`${DST}/.cb.png`);
  made.push(`AB-actor-${name}.png`);
}
fs.writeFileSync(`${DST}/stitch-summary.json`, JSON.stringify({ made }, null, 1));
console.log(made.join('\n'));

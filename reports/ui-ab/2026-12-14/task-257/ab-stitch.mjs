#!/usr/bin/env node
/**
 * task-257 A/B 拼图：把采集帧左右拼成评审图。
 *
 * 产出（落在采集目录下）：
 *   AB-full-<stage>.png   左 = A 基线（缺陷态）· 右 = B 候选（本任务）—— 全幅
 *   AB-clip-<stage>.png   同上，但只裁主角区（气泡所在处）
 *   AB-actor-<stage>.png  同上，但只裁「本段主角」并放大 2 倍（气泡细节）
 *   stitch-summary.json   拼出来的清单（机器可读）
 *
 * why 标题要写清「哪边是什么」：评审看图时不能猜左右。
 * 用法：node ab-stitch.mjs
 *   环境：OUT=<采集目录>
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const OUT = process.env.OUT || path.join(path.dirname(new URL(import.meta.url).pathname), 'capture');
const FONT = '/usr/share/fonts/noto-cjk/NotoSansCJK-Light.ttc';
const A = 'a-baseline';
const B = 'b-candidate';
const TITLE_A = 'A · 基线（缺陷态：快照路不冒任务气泡）';
const TITLE_B = 'B · 候选（本任务：快照路与事件路共用同一份判断）';

const STAGES = [
  { key: '00-baseline', label: '首帧（存量完成态 · 不补说）', actor: null },
  { key: '01-started', label: 'running 跳变（开工气泡）', actor: '拾薪' },
  { key: '02-completed', label: 'completed 跳变（完成气泡）', actor: '执矩' },
  { key: '03-failed', label: 'failed 跳变（报错气泡）', actor: '观澜' },
  { key: 'narrow-00-baseline', label: '窄屏 640 首帧（不补说）', actor: null },
  { key: 'narrow-01-started', label: '窄屏 640 running 跳变', actor: '拾薪' },
  { key: 'narrow-02-completed', label: '窄屏 640 completed 跳变', actor: '执矩' },
  { key: 'narrow-03-failed', label: '窄屏 640 failed 跳变', actor: '观澜' },
];

const capture = JSON.parse(fs.readFileSync(path.join(OUT, 'ab-capture.json'), 'utf8'));
const magick = (...args) => execFileSync('magick', args, { stdio: ['ignore', 'ignore', 'ignore'] });

/** 给图加一条标题条。 */
function label(src, text, dst, point = 16) {
  magick(
    src,
    '-background', '#121418',
    '-gravity', 'NorthWest',
    '-splice', '0x28',
    '-font', FONT,
    '-pointsize', String(point),
    '-fill', '#e6eaf0',
    '-annotate', '+8+4', text,
    dst,
  );
}

/** 左右拼（左 + 右，中间 4px 灰缝）。 */
function pair(left, right, out, textA, textB, scale = 1) {
  const l = `${out}.l.png`;
  const r = `${out}.r.png`;
  const prep = (src, dst) => {
    if (scale === 1) fs.copyFileSync(src, dst);
    else magick(src, '-filter', 'point', '-resize', `${Math.round(scale * 100)}%`, dst);
  };
  prep(left, l);
  prep(right, r);
  label(l, textA, `${out}.la.png`);
  label(r, textB, `${out}.lb.png`);
  magick(`${out}.la.png`, `${out}.lb.png`, '+append', '-background', '#5a6068', '-splice', '4x0', out);
  for (const f of [l, r, `${out}.la.png`, `${out}.lb.png`]) fs.unlinkSync(f);
}

/** 裁剪（最近邻放大，保持像素锐利）。 */
function crop(src, box, dst, scale) {
  magick(src, '-crop', `${box.width}x${box.height}+${box.x}+${box.y}`, '+repage', '-filter', 'point', '-resize', `${Math.round(scale * 100)}%`, dst);
}

const made = [];
for (const stage of STAGES) {
  const frame = capture.frames[stage.key];
  if (!frame) continue;
  const fa = path.join(OUT, `${A}-${stage.key}.png`);
  const fb = path.join(OUT, `${B}-${stage.key}.png`);
  if (!fs.existsSync(fa) || !fs.existsSync(fb)) continue;

  pair(fa, fb, path.join(OUT, `AB-full-${stage.key}.png`), `${TITLE_A} · ${stage.label}`, `${TITLE_B} · ${stage.label}`, 0.62);
  made.push(`AB-full-${stage.key}.png`);

  const ca = path.join(OUT, `${A}-${stage.key}-clip.png`);
  const cb = path.join(OUT, `${B}-${stage.key}-clip.png`);
  if (fs.existsSync(ca) && fs.existsSync(cb)) {
    pair(ca, cb, path.join(OUT, `AB-clip-${stage.key}.png`), `${TITLE_A} · ${stage.label}`, `${TITLE_B} · ${stage.label}`, 1.25);
    made.push(`AB-clip-${stage.key}.png`);
  }

  // 窄屏另有「仅战场画布」帧（产品的侧栏 HUD 在窄屏盖住整个视口 —— 见 ab-capture.json 的 notes）。
  const ka = path.join(OUT, `${A}-${stage.key}-canvas.png`);
  const kb = path.join(OUT, `${B}-${stage.key}-canvas.png`);
  if (fs.existsSync(ka) && fs.existsSync(kb)) {
    pair(ka, kb, path.join(OUT, `AB-canvas-${stage.key}.png`), `${TITLE_A} · ${stage.label}`, `${TITLE_B} · ${stage.label}`, 0.62);
    made.push(`AB-canvas-${stage.key}.png`);
  }

  // 主角特写：气泡细节。
  if (!stage.actor) continue;
  const posA = (frame[A]?.units ?? []).find((u) => u.name === stage.actor);
  const posB = (frame[B]?.units ?? []).find((u) => u.name === stage.actor);
  const boxOf = (p) => ({ x: Math.max(0, Math.round(p.sx - 120)), y: Math.max(0, Math.round(p.sy - 285)), width: 240, height: 325 });
  if (!posA || !posB) {
    made.push(`(skip actor crop ${stage.key}: no position)`);
    continue;
  }
  // 窄屏：全幅帧上盖着侧栏 HUD ⇒ 主角特写改用「仅战场画布」那份（坐标同源，裁切位置不变）。
  const canvasA = path.join(OUT, `${A}-${stage.key}-canvas.png`);
  const canvasB = path.join(OUT, `${B}-${stage.key}-canvas.png`);
  const srcA = fs.existsSync(canvasA) ? canvasA : fa;
  const srcB = fs.existsSync(canvasB) ? canvasB : fb;
  const tmpA = path.join(OUT, `.actor-a.png`);
  const tmpB = path.join(OUT, `.actor-b.png`);
  crop(srcA, boxOf(posA), tmpA, 2);
  crop(srcB, boxOf(posB), tmpB, 2);
  pair(tmpA, tmpB, path.join(OUT, `AB-actor-${stage.key}.png`), `${TITLE_A} · ${stage.actor}`, `${TITLE_B} · ${stage.actor}`);
  fs.unlinkSync(tmpA);
  fs.unlinkSync(tmpB);
  made.push(`AB-actor-${stage.key}.png`);
}

fs.writeFileSync(path.join(OUT, 'stitch-summary.json'), JSON.stringify({ made }, null, 1));
console.log(made.join('\n'));

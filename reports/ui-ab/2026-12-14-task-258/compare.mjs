#!/usr/bin/env node
/**
 * 新手引导窄屏几何 · 前后对比（2026-12-14 · task_1797202187842_18）
 *
 * 逐项比对 before/after 两份取证 JSON：
 *   · 桌面 1440×900 ⇒ **必须逐项一致**（要求④：桌面行为不变）；
 *   · 窄屏 640×900 ⇒ 打印每一步的变化（目标位置 / 遮罩覆盖率 / 聚光环 / 气泡）。
 *
 * 用法：node compare.mjs <out-dir>
 */
import fs from 'node:fs';
import path from 'node:path';

const OUT = process.argv[2] || '.';
const before = JSON.parse(fs.readFileSync(path.join(OUT, 'capture-before.json'), 'utf8'));
const after = JSON.parse(fs.readFileSync(path.join(OUT, 'capture-after.json'), 'utf8'));

/** 只看这些字段（页面错误等运行时噪声不进对比）。 */
const STEP_KEYS = ['index', 'stepId', 'title', 'count', 'viewport', 'target', 'rects', 'bubbleClip', 'veilArea'];

const pick = (step) => {
  const out = {};
  for (const key of STEP_KEYS) out[key] = step[key];
  return out;
};

const lines = [];
const push = (s) => { lines.push(s); console.log(s); };

let desktopSame = true;
for (const lens of Object.keys(before.lenses)) {
  const b = before.lenses[lens].steps;
  const a = after.lenses[lens].steps;
  push(`\n=== ${lens} ===`);
  for (let i = 0; i < b.length; i += 1) {
    const same = JSON.stringify(pick(b[i])) === JSON.stringify(pick(a[i]));
    if (lens.startsWith('wide') && !same) desktopSame = false;
    const bt = b[i].target;
    const at = a[i].target;
    push(
      ` step${i + 1} ${b[i].stepId}: ${same ? '一致' : '有变化'}` +
        ` | 目标 y ${bt ? bt.y : 'null'} → ${at ? at.y : 'null'}` +
        ` | 完整在视口内 ${bt ? bt.fullyInViewport : '-'} → ${at ? at.fullyInViewport : '-'}` +
        ` | 遮罩覆盖 ${b[i].veilArea.ratio} → ${a[i].veilArea.ratio}` +
        ` | 环 ${fmt(b[i].rects.ring)} → ${fmt(a[i].rects.ring)}` +
        ` | 气泡 ${fmt(a[i].rects.bubble)}`
    );
  }
}

function fmt(r) {
  if (!r) return 'null';
  return `[${r.x},${r.y},${r.w},${r.h}]`;
}

push(`\n桌面 1440×900 逐项一致：${desktopSame ? '是' : '否'}`);
fs.writeFileSync(path.join(OUT, 'compare.txt'), `${lines.join('\n')}\n`);
process.exitCode = desktopSame ? 0 : 1;

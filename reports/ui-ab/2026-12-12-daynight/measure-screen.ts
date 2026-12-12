#!/usr/bin/env node
/**
 * 屏幕级读数：从 A/B 截图里**量**出来的对比度（不是 token 推算）。
 *
 * why 要两套读数：
 *   ① token 级（readings.ts）：色值与背景 token 的对比度 —— 与钉住测试同口径，改 token 就红。
 *   ② 屏幕级（本脚本）：截图里**实际像素**的对比度 —— 战场有既有的压暗合成（渐晕层），
 *      渲染值比 token 暗，屏幕级读数才是评审眼睛看到的那一套。
 * 两套一起给，报告才不骗人。
 *
 * how：magick 把指定取样框导成 txt，逐像素归类（按色相桶挑代表像素），
 *   再用 core 的 contrastRatio 算 —— 同一套 WCAG 公式，与单测同源。
 *
 * 用法：npx tsx reports/ui-ab/2026-12-12-daynight/measure-screen.ts
 */
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';

import { contrastRatio } from '../../../src/core/theme/visual-spec';

const HERE = __dirname;

/** 取样框（detail 截图的像素坐标；两档同框 ⇒ 同视角）。 */
const BOXES = {
  /** 空旷战场底面（建筑上方空白处）。 */
  ground: { x: 560, y: 240, w: 120, h: 40 },
  /** 完成那栋塔：墙 + 翠绿窗 + 暖色屋顶帽。 */
  tower: { x: 445, y: 380, w: 60, h: 115 },
  /** 失败那栋：绯红叉。 */
  failed: { x: 595, y: 400, w: 90, h: 90 },
  /** 取消那栋：灰叉。 */
  cancelled: { x: 755, y: 400, w: 90, h: 90 },
  /** 推进中那栋（按住不放那单）：琥珀脚手架。 */
  running: { x: 915, y: 380, w: 90, h: 110 },
};

const IMAGES = { day: 'day-detail.png', night: 'night-detail.png' };

/** 读一个框里的所有像素。 */
function pixels(file, box) {
  const out = execFileSync(
    'magick',
    [
      file,
      '-crop',
      `${box.w}x${box.h}+${box.x}+${box.y}`,
      '+repage',
      'txt:-',
    ],
    { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }
  );
  const list = [];
  for (const line of out.split('\n')) {
    const m = line.match(/^(\d+),(\d+):\s*\((\d+),(\d+),(\d+)/);
    if (m) list.push([Number(m[3]), Number(m[4]), Number(m[5])]);
  }
  return list;
}

/** 众数色（战场底面 / 墙都是大面积 ⇒ 众数最稳）。 */
function modal(list) {
  const counts = new Map();
  for (const [r, g, b] of list) {
    const key = `${r},${g},${b}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  let best = null;
  let bestCount = -1;
  for (const [key, count] of counts) {
    if (count > bestCount) {
      bestCount = count;
      best = key.split(',').map(Number);
    }
  }
  return best;
}

const lum = (rgb) => {
  const [r, g, b] = rgb.map((v) => v / 255);
  const lin = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
};

/** 挑代表像素：按打分函数取最高分那个。 */
function pick(list, score) {
  let best = null;
  let bestScore = -Infinity;
  for (const px of list) {
    const s = score(px);
    if (s > bestScore) {
      bestScore = s;
      best = px;
    }
  }
  return { rgb: best, score: Number(bestScore.toFixed(2)) };
}

/** 在给定底色上，色相最"正"的那个像素（离中性灰最远）。 */
const saturation = (px) => {
  const max = Math.max(...px);
  const min = Math.min(...px);
  return max - min;
};

const hex = (rgb) => `#${rgb.map((v) => v.toString(16).padStart(2, '0')).join('')}`;

const results = {};
for (const [mode, file] of Object.entries(IMAGES)) {
  const full = path.join(HERE, file);
  if (!fs.existsSync(full)) {
    console.error(`缺 ${file} —— 先跑 ab-capture-daynight.mjs`);
    process.exit(2);
  }
  const groundBox = pixels(full, BOXES.ground);
  const ground = modal(groundBox);
  const towerBox = pixels(full, BOXES.tower);
  const wall = modal(towerBox);
  const success = pick(towerBox, (px) => (px[1] > px[0] + 8 ? px[1] : -1));
  const danger = pick(pixels(full, BOXES.failed), (px) => px[0] - Math.max(px[1], px[2]));
  const cancelled = pick(
    pixels(full, BOXES.cancelled),
    (px) => (saturation(px) < 40 ? Math.min(px[0], px[1], px[2]) : -1)
  );
  const progress = pick(
    pixels(full, BOXES.running),
    (px) => (px[0] + px[1]) / 2 - px[2]
  );

  results[mode] = {
    rendered: {
      ground: { hex: hex(ground), rgb: ground },
      wall: { hex: hex(wall), rgb: wall },
      windowLights: {
        progress: { hex: hex(progress.rgb), rgb: progress.rgb, score: progress.score },
        success: { hex: hex(success.rgb), rgb: success.rgb, score: success.score },
        danger: { hex: hex(danger.rgb), rgb: danger.rgb, score: danger.score },
        cancelled: { hex: hex(cancelled.rgb), rgb: cancelled.rgb, score: cancelled.score },
      },
    },
    screenContrast: {
      /** 翠绿窗画在塔身上 ⇒ 对比塔墙。 */
      successOnWall: Number(contrastRatio(hex(success.rgb), hex(wall)).toFixed(2)),
      /** 琥珀 / 绯红 / 灰画在地基（脚手架）上 ⇒ 对比战场底面。 */
      progressOnGround: Number(contrastRatio(hex(progress.rgb), hex(ground)).toFixed(2)),
      dangerOnGround: Number(contrastRatio(hex(danger.rgb), hex(ground)).toFixed(2)),
      cancelledOnGround: Number(contrastRatio(hex(cancelled.rgb), hex(ground)).toFixed(2)),
      /** 战场底面自身：与塔墙的分离度（轮廓能不能看出来）。 */
      wallOnGround: Number(contrastRatio(hex(wall), hex(ground)).toFixed(2)),
    },
    /** 窗光四态两两可辨性（屏幕级）。 */
    windowLightPairwise: (() => {
      const states = { progress, success, danger, cancelled };
      const out: Record<string, number> = {};
      const keys = Object.keys(states) as (keyof typeof states)[];
      for (let i = 0; i < keys.length; i += 1) {
        for (let j = i + 1; j < keys.length; j += 1) {
          out[`${keys[i]}-vs-${keys[j]}`] = Number(
            contrastRatio(hex(states[keys[i]].rgb), hex(states[keys[j]].rgb)).toFixed(2)
          );
        }
      }
      return out;
    })(),
    /** 渲染值 ÷ token 值 = 既有合成（渐晕层）吃掉的亮度比例。 */
    dimFactor: {
      ground: Number((lum(ground) / lum(mode === 'day' ? [40, 50, 78] : [16, 21, 42])).toFixed(3)),
      wall: Number((lum(wall) / lum(mode === 'day' ? [84, 92, 112] : [57, 65, 90])).toFixed(3)),
    },
  };
}

fs.writeFileSync(path.join(HERE, 'screen-readings.json'), JSON.stringify(results, null, 2));
console.log(JSON.stringify(results, null, 2));

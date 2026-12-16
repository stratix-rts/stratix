/**
 * 难点一：sprite stacking（30 层 × 50 建筑 = 1500 个切片精灵）。
 *
 * 四格口径：
 *   A      canvas2d，共享单张切片源图（canvas2d 最优路径：同源矩形重复 drawImage）
 *   C1     canvas2d，C1 资产形状（每建筑每层一张独立切片 → 1500 个不同源矩形）
 *   B      PixiJS/WebGL，1500 个 Sprite 指向**同一张图集**的不同帧（合批路径）
 *   B2     PixiJS/WebGL，C1 资产形状（每切片一张独立纹理 → 合批被纹理切换打断）
 *
 * B2 是 B 的「C1 资产变体」，用来回答：C1 切片落进 PixiJS 后合批还剩多少。
 */

import { Application, Rectangle, Sprite, Texture } from '/vendor/pixi.mjs';
import { runFrames, installGlCallCounter, mulberry32, fmtResult, syncGl } from './common.js';

const BUILDINGS = 50;
const LAYERS = 30;
const SLICE = 64;
const CANVAS_W = 1280;
const CANVAS_H = 720;

/**
 * 切片源图：
 *   shared  = 单张 64×64 切片（canvas2d 最优路径：1500 次 drawImage 同一源矩形）
 *   atlas   = 50×30 格图集，每格一张独立切片（C1 资产形状）
 */
function buildSlices(kind) {
  if (kind === 'shared') {
    const c = document.createElement('canvas');
    c.width = SLICE;
    c.height = SLICE;
    const ctx = c.getContext('2d');
    const rnd = mulberry32(1337);
    const hue = 18 + rnd() * 40;
    const shade = 40 + rnd() * 60;
    ctx.fillStyle = `hsl(${hue}, 45%, ${shade}%)`;
    ctx.fillRect(0, 0, SLICE, SLICE);
    ctx.fillStyle = `hsl(${hue + 10}, 40%, ${Math.max(10, shade - 35)}%)`;
    ctx.fillRect(0, 0, SLICE, 6);
    ctx.fillStyle = `hsl(${hue + 200}, 30%, ${shade + 20}%)`;
    ctx.fillRect(6 + rnd() * 40, 14 + rnd() * 30, 12, 10);
    return c;
  }
  const c = document.createElement('canvas');
  c.width = BUILDINGS * SLICE;
  c.height = LAYERS * SLICE;
  const ctx = c.getContext('2d');
  const rnd = mulberry32(1337);
  for (let b = 0; b < BUILDINGS; b++) {
    for (let l = 0; l < LAYERS; l++) {
      const x = b * SLICE;
      const y = l * SLICE;
      const hue = 18 + rnd() * 40;
      const shade = 40 + rnd() * 60;
      ctx.fillStyle = `hsl(${hue}, 45%, ${shade}%)`;
      ctx.fillRect(x, y, SLICE, SLICE);
      ctx.fillStyle = `hsl(${hue + 10}, 40%, ${Math.max(10, shade - 35)}%)`;
      ctx.fillRect(x, y, SLICE, 6);
      ctx.fillStyle = `hsl(${hue + 200}, 30%, ${shade + 20}%)`;
      ctx.fillRect(x + 6 + rnd() * 40, y + 14 + rnd() * 30, 12, 10);
    }
  }
  return c;
}

export async function run({ tier }) {
  document.getElementById('host').innerHTML = '';
  if (tier === 'A' || tier === 'C1') {
    return runCanvas2d(tier);
  }
  return runPixi(tier);
}

// ------------------------------------------------------------ A / C1：canvas2d

async function runCanvas2d(tier) {
  const canvas = document.createElement('canvas');
  canvas.width = CANVAS_W;
  canvas.height = CANVAS_H;
  document.getElementById('host').appendChild(canvas);
  const ctx = canvas.getContext('2d', { alpha: false });

  const slices = buildSlices(tier === 'A' ? 'shared' : 'atlas');
  const rnd = mulberry32(20251216);

  const buildings = [];
  for (let b = 0; b < BUILDINGS; b++) {
    const gx = (b % 10) * (CANVAS_W / 10) + 40;
    const gy = Math.floor(b / 10) * (CANVAS_H / 10) + 120;
    buildings.push({ gx: gx + rnd() * 8, gy, sway: 0.2 + rnd() * 0.6 });
  }

  let t = 0;
  const draw = () => {
    t += 1 / 60;
    ctx.fillStyle = '#101018';
    ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);
    for (let b = 0; b < BUILDINGS; b++) {
      const bd = buildings[b];
      for (let l = 0; l < LAYERS; l++) {
        const srcX = tier === 'A' ? 0 : b * SLICE;
        const srcY = tier === 'A' ? 0 : l * SLICE;
        const sway = Math.sin(t * 2 + bd.sway * 6 + l * 0.05) * (1 + l * 0.35);
        ctx.drawImage(slices, srcX, srcY, SLICE, SLICE, bd.gx - SLICE / 2 + sway, bd.gy - l * 3, SLICE, SLICE);
      }
    }
    ctx.getImageData(0, 0, 1, 1); // 强制光栅化（同步 canvas2d 光栅队列）
  };

  const result = await runFrames({ draw, frames: 60, warmup: 5 });
  return {
    cell: `stacking/${tier}`,
    engine: 'canvas2d (Chromium headless)',
    scene: `${BUILDINGS} buildings × ${LAYERS} layers = ${BUILDINGS * LAYERS} slice draws/frame`,
    drawCallsPerFrame: BUILDINGS * LAYERS,
    notes:
      tier === 'A'
        ? '共享单张切片源图（canvas2d 最优路径：1500 次 drawImage 同一源矩形）'
        : 'C1 资产形状：1500 个不同源矩形（50×30 图集，每建筑每层独立切片）',
    ...result,
    summary: fmtResult(result),
  };
}

// --------------------------------------------------------------- B / B2：PixiJS

async function runPixi(tier) {
  const app = new Application();
  await app.init({
    width: CANVAS_W,
    height: CANVAS_H,
    backgroundColor: 0x101018,
    antialias: false,
    resolution: 1,
    autoDensity: false,
    preference: 'webgl',
  });
  document.getElementById('host').appendChild(app.canvas);

  const gl = app.renderer.gl;
  const counter = installGlCallCounter(gl);

  const sprites = [];
  const rnd = mulberry32(20251216);

  if (tier === 'B') {
    // 1500 个 Sprite 指向同一张图集的不同帧 ⇒ 单一 texture source ⇒ 走 PixiJS 合批
    const atlas = buildSlices('atlas');
    const baseTexture = Texture.from(atlas);
    for (let b = 0; b < BUILDINGS; b++) {
      const gx = (b % 10) * (CANVAS_W / 10) + 40;
      const gy = Math.floor(b / 10) * (CANVAS_H / 10) + 120;
      for (let l = 0; l < LAYERS; l++) {
        const texture = new Texture({
          source: baseTexture.source,
          frame: new Rectangle(b * SLICE, l * SLICE, SLICE, SLICE),
        });
        const sprite = new Sprite(texture);
        sprite.anchor.set(0.5, 1);
        const bx = gx + rnd() * 8;
        const by = gy - l * 3;
        sprite.x = bx;
        sprite.y = by;
        sprite.zIndex = by;
        sprite.__sway = 0.2 + rnd() * 0.6;
        sprite.__layer = l;
        sprite.__bx = bx;
        sprite.__by = by;
        app.stage.addChild(sprite);
        sprites.push(sprite);
      }
    }
  } else {
    // C1 资产形状：每切片一张独立纹理 ⇒ 纹理切换打断合批
    for (let b = 0; b < BUILDINGS; b++) {
      const gx = (b % 10) * (CANVAS_W / 10) + 40;
      const gy = Math.floor(b / 10) * (CANVAS_H / 10) + 120;
      for (let l = 0; l < LAYERS; l++) {
        const slice = buildSlices('shared');
        const c2 = slice.getContext('2d');
        c2.fillStyle = `hsl(${(b * 7 + l) % 360}, 45%, ${40 + ((b * 13 + l * 7) % 60)}%)`;
        c2.fillRect(0, 0, SLICE, SLICE);
        const sprite = new Sprite(Texture.from(slice));
        sprite.anchor.set(0.5, 1);
        const bx = gx + rnd() * 8;
        const by = gy - l * 3;
        sprite.x = bx;
        sprite.y = by;
        sprite.zIndex = by;
        sprite.__sway = 0.2 + rnd() * 0.6;
        sprite.__layer = l;
        sprite.__bx = bx;
        sprite.__by = by;
        app.stage.addChild(sprite);
        sprites.push(sprite);
      }
    }
  }
  app.stage.sortableChildren = true;

  let t = 0;
  const draw = () => {
    t += 1 / 60;
    for (const s of sprites) {
      const sway = Math.sin(t * 2 + s.__sway * 6 + s.__layer * 0.05) * (1 + s.__layer * 0.35);
      s.x = s.__bx + sway;
    }
    app.renderer.render(app.stage);
    syncGl(gl);
  };

  const result = await runFrames({ draw, frames: 60, warmup: 5 });
  const perFrame = counter.counts.total / (result.frames + 5);
  counter.uninstall();

  return {
    cell: `stacking/${tier}`,
    engine: 'pixi.js@8.23.0 (WebGL2 via ANGLE-SwiftShader)',
    scene: `${BUILDINGS} buildings × ${LAYERS} layers = ${BUILDINGS * LAYERS} sprites`,
    drawCallsPerFrame: Math.round(perFrame),
    drawCallsPerFrameNote: 'gl.drawElements/drawArrays 计数补丁实测（均值，含 warmup 帧摊薄）',
    textureSources: tier === 'B' ? 1 : BUILDINGS * LAYERS,
    notes:
      tier === 'B'
        ? '1500 个 Sprite 指向同一张图集的不同帧 ⇒ 单一 texture source ⇒ PixiJS 合批路径'
        : 'C1 资产形状：1500 张独立纹理 ⇒ 合批被纹理切换打断',
    ...result,
    summary: fmtResult(result),
  };
}

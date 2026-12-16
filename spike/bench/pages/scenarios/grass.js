/**
 * 难点二：10 万草叶批处理 + 风场驱动。
 *
 * A（canvas2d）：风场驱动意味着每帧几何都要重算 ⇒ canvas2d 上限做法是
 *   「每帧重建一条 Path2D（10 万片草叶各 3 个点）→ 一次 fill」。
 *   这是 canvas2d 在该难点上能达到的最优路径（单次填充调用，无 draw call 爆炸，
 *   但 CPU 侧每帧 30 万次路径操作）。
 *
 * B（WebGL 渲染层）：同一份数据搬进 GPU——顶点着色器里做风场位移，
 *   整场草叶一次 draw call（300k 顶点）。
 *
 * 风场用简谐位移近似（数据优先于真实性）：bend = sin(t·ω + phase) · height。
 */

import { runFrames, mulberry32, fmtResult, syncGl } from './common.js';

const BLADES = 100000;
const CANVAS_W = 1280;
const CANVAS_H = 720;

export async function run({ tier }) {
  document.getElementById('host').innerHTML = '';
  if (tier === 'A') return runCanvas2d();
  return runWebGL();
}

// ------------------------------------------------------------------ 数据生成

/** 固定种子的草叶数据：底端位置、相位、高度、色相档。 */
function buildBlades() {
  const rnd = mulberry32(424242);
  const x = new Float32Array(BLADES);
  const y = new Float32Array(BLADES);
  const phase = new Float32Array(BLADES);
  const height = new Float32Array(BLADES);
  const hue = new Float32Array(BLADES);
  for (let i = 0; i < BLADES; i++) {
    x[i] = rnd() * CANVAS_W;
    // 越靠下（前景）越高，模拟近大远小
    y[i] = CANVAS_H * (0.35 + 0.65 * rnd());
    phase[i] = rnd() * Math.PI * 2;
    height[i] = 8 + rnd() * 22;
    hue[i] = 90 + rnd() * 40;
  }
  return { x, y, phase, height, hue };
}

// ---------------------------------------------------------------- A：canvas2d

async function runCanvas2d() {
  const canvas = document.createElement('canvas');
  canvas.width = CANVAS_W;
  canvas.height = CANVAS_H;
  document.getElementById('host').appendChild(canvas);
  const ctx = canvas.getContext('2d', { alpha: false });

  const blades = buildBlades();

  let t = 0;
  // 分段计时：把「几何重建」与「填充+同步」拆开 ⇒ 报告能说清 canvas2d 卡在哪。
  const phase = { build: 0, fill: 0, sync: 0, frames: 0 };
  const draw = () => {
    t += 1 / 60;
    // 每帧新建 Path2D —— 复用同一个 Path2D 会让子路径逐帧累积（实测 3 帧后即超时）。
    const path = new Path2D();
    const t0 = performance.now();
    ctx.fillStyle = '#101018';
    ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);
    // 每帧重建 10 万片草叶的三角形（风场驱动 ⇒ 几何必须逐帧重算）。
    // 注：不调用 closePath() —— Chromium 的 Path2D.closePath 在 10 万子路径规模下是
    //     病态慢（实测 build 24.2s vs 不 close 7.3ms，见 bench/debug-webgl.mjs 同类探针）。
    //     canvas 的 fill() 会隐式闭合子路径，三角形填充结果等价。
    for (let i = 0; i < BLADES; i++) {
      const bend = Math.sin(t * 1.7 + blades.phase[i]) * (1 + blades.height[i] * 0.06);
      const bx = blades.x[i];
      const by = blades.y[i];
      const h = blades.height[i];
      const w = 1.2;
      const tipX = bx + bend * h * 0.35;
      const tipY = by - h;
      path.moveTo(bx - w, by);
      path.lineTo(bx + w, by);
      path.lineTo(tipX, tipY);
    }
    const t1 = performance.now();
    ctx.fillStyle = '#5aa04a';
    ctx.fill(path);
    const t2 = performance.now();
    ctx.getImageData(0, 0, 1, 1);
    const t3 = performance.now();
    phase.build += t1 - t0;
    phase.fill += t2 - t1;
    phase.sync += t3 - t2;
    phase.frames += 1;
  };

  const result = await runFrames({ draw, frames: 20, warmup: 2 });
  const pf = phase.frames || 1;
  return {
    cell: 'grass/A',
    engine: 'canvas2d (Chromium headless)',
    scene: `${BLADES} blades, 每帧重建 Path2D + 单次 fill`,
    drawCallsPerFrame: 1,
    notes: '风场在 CPU 侧逐帧重算几何（canvas2d 唯一可行路径）',
    phaseBreakdownMs: {
      geometryRebuild: +(phase.build / pf).toFixed(1),
      fill: +(phase.fill / pf).toFixed(1),
      rasterSync: +(phase.sync / pf).toFixed(1),
    },
    ...result,
    summary: fmtResult(result),
  };
}

// ----------------------------------------------------------------- B：WebGL2

async function runWebGL() {
  const canvas = document.createElement('canvas');
  canvas.width = CANVAS_W;
  canvas.height = CANVAS_H;
  document.getElementById('host').appendChild(canvas);
  const gl = canvas.getContext('webgl2', { antialias: false, alpha: false });
  if (!gl) {
    return { cell: 'grass/B', error: 'WebGL2 unavailable in this Chromium build' };
  }

  const blades = buildBlades();

  const vs = `#version 300 es
precision highp float;
in vec2 aBase;      // 草叶底端（像素坐标）
in vec4 aParams;    // x=相位 y=高度 z=色相档 w=未用
uniform float uTime;
uniform vec2 uResolution;
out vec3 vColor;
void main() {
  // 每片草叶 3 个顶点：底左、底右、梢
  float idx = float(gl_VertexID / 3);
  float corner = float(gl_VertexID - 3 * int(idx));
  float h = aParams.y;
  float bend = sin(uTime * 1.7 + aParams.x) * (1.0 + h * 0.06);
  float w = 1.2;
  vec2 p;
  if (corner < 0.5)      p = aBase + vec2(-w, 0.0);
  else if (corner < 1.5) p = aBase + vec2( w, 0.0);
  else                   p = aBase + vec2(bend * h * 0.35, -h);
  vColor = vec3(0.30 + aParams.z * 0.002, 0.62, 0.28);
  vec2 clip = (p / uResolution) * 2.0 - 1.0;
  gl_Position = vec4(clip.x, -clip.y, 0.0, 1.0);
}`;

  const fs = `#version 300 es
precision highp float;
in vec3 vColor;
out vec4 outColor;
void main() { outColor = vec4(vColor, 1.0); }`;

  function compile(type, src) {
    const sh = gl.createShader(type);
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      throw new Error(gl.getShaderInfoLog(sh) || 'shader compile failed');
    }
    return sh;
  }

  const program = gl.createProgram();
  gl.attachShader(program, compile(gl.VERTEX_SHADER, vs));
  gl.attachShader(program, compile(gl.FRAGMENT_SHADER, fs));
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    throw new Error(gl.getProgramInfoLog(program) || 'link failed');
  }
  gl.useProgram(program);

  const aBase = gl.getAttribLocation(program, 'aBase');
  const aParams = gl.getAttribLocation(program, 'aParams');
  const uTime = gl.getUniformLocation(program, 'uTime');
  const uResolution = gl.getUniformLocation(program, 'uResolution');

  // 每片草叶 3 个顶点（三角带不行：梢位要按 bend 算，故用分离三角形）
  const base = new Float32Array(BLADES * 3 * 2);
  const params = new Float32Array(BLADES * 3 * 4);
  for (let i = 0; i < BLADES; i++) {
    for (let k = 0; k < 3; k++) {
      base[(i * 3 + k) * 2] = blades.x[i];
      base[(i * 3 + k) * 2 + 1] = blades.y[i];
      const o = (i * 3 + k) * 4;
      params[o] = blades.phase[i];
      params[o + 1] = blades.height[i];
      params[o + 2] = blades.hue[i];
      params[o + 3] = 0;
    }
  }

  const bufBase = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, bufBase);
  gl.bufferData(gl.ARRAY_BUFFER, base, gl.STATIC_DRAW);
  gl.enableVertexAttribArray(aBase);
  gl.vertexAttribPointer(aBase, 2, gl.FLOAT, false, 0, 0);

  const bufParams = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, bufParams);
  gl.bufferData(gl.ARRAY_BUFFER, params, gl.STATIC_DRAW);
  gl.enableVertexAttribArray(aParams);
  gl.vertexAttribPointer(aParams, 4, gl.FLOAT, false, 0, 0);

  gl.viewport(0, 0, CANVAS_W, CANVAS_H);
  gl.clearColor(0.062, 0.062, 0.094, 1);

  let t = 0;
  const draw = () => {
    t += 1 / 60;
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.uniform1f(uTime, t);
    gl.uniform2f(uResolution, CANVAS_W, CANVAS_H);
    gl.drawArrays(gl.TRIANGLES, 0, BLADES * 3);
    syncGl(gl);
  };

  const result = await runFrames({ draw, frames: 60, warmup: 5 });
  return {
    cell: 'grass/B',
    engine: 'raw WebGL2 (ANGLE-SwiftShader) — 对应「嵌入 WebGL 渲染层」档',
    scene: `${BLADES} blades = ${BLADES * 3} vertices, 1 draw call/frame, 风场在顶点着色器`,
    drawCallsPerFrame: 1,
    notes: '顶点着色器内做简谐风场位移 ⇒ CPU 每帧零几何重建',
    ...result,
    summary: fmtResult(result),
  };
}

/**
 * 校准格（不是难点，是口径校准）：本机**无 GPU**（/dev/dri 不存在，Chromium 回落到
 * ANGLE-SwiftShader 软件光栅化）。所以 B 档（WebGL）数字是「软件光栅下的下界」，
 * 不等于真实显卡上的表现。
 *
 * 本格用**同一份简单工作负载**（一张纹理铺满 1280×720）分别走 canvas2d 与 WebGL，
 * 量出两条路径的填充率倍率 ⇒ 报告里据此说明 B 档数据的偏置方向与量级。
 */

import { runFrames, fmtResult, syncGl } from './common.js';

const W = 1280;
const H = 720;

export async function run({ tier }) {
  document.getElementById('host').innerHTML = '';
  if (tier === 'canvas2d') return runCanvas2d();
  return runWebGL();
}

function makeTextureCanvas() {
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 64;
  const ctx = c.getContext('2d');
  const grad = ctx.createLinearGradient(0, 0, 64, 64);
  grad.addColorStop(0, '#3366cc');
  grad.addColorStop(1, '#cc3366');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 64, 64);
  return c;
}

async function runCanvas2d() {
  const tex = makeTextureCanvas();
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  document.getElementById('host').appendChild(canvas);
  const ctx = canvas.getContext('2d', { alpha: false });

  const draw = () => {
    ctx.drawImage(tex, 0, 0, W, H);
    ctx.getImageData(0, 0, 1, 1);
  };
  const result = await runFrames({ draw, frames: 40, warmup: 5 });
  return {
    cell: 'calibration/canvas2d',
    engine: 'canvas2d (Chromium headless)',
    scene: `1 次 drawImage 铺满 ${W}×${H}（≈${((W * H) / 1e6).toFixed(2)}M 像素）`,
    ...result,
    summary: fmtResult(result),
  };
}

async function runWebGL() {
  const tex = makeTextureCanvas();
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  document.getElementById('host').appendChild(canvas);
  const gl = canvas.getContext('webgl2', { antialias: false, alpha: false });
  if (!gl) return { cell: 'calibration/webgl', error: 'WebGL2 unavailable' };

  const vs = `#version 300 es
precision highp float; in vec2 aPos; out vec2 vUv;
void main(){ vUv = aPos*0.5+0.5; gl_Position = vec4(aPos,0.0,1.0); }`;
  const fs = `#version 300 es
precision highp float; in vec2 vUv; uniform sampler2D uTex; out vec4 o;
void main(){ o = texture(uTex, vUv); }`;

  function compile(type, src) {
    const sh = gl.createShader(type);
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(sh));
    return sh;
  }
  const p = gl.createProgram();
  gl.attachShader(p, compile(gl.VERTEX_SHADER, vs));
  gl.attachShader(p, compile(gl.FRAGMENT_SHADER, fs));
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
  gl.useProgram(p);

  const t = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, t);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, tex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

  const qb = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, qb);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const ap = gl.getAttribLocation(p, 'aPos');
  gl.enableVertexAttribArray(ap);
  gl.vertexAttribPointer(ap, 2, gl.FLOAT, false, 0, 0);
  gl.viewport(0, 0, W, H);

  const draw = () => {
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    syncGl(gl);
  };
  const result = await runFrames({ draw, frames: 40, warmup: 5 });
  return {
    cell: 'calibration/webgl',
    engine: 'raw WebGL2 (ANGLE-SwiftShader 软件光栅)',
    scene: `1 个全屏 textured quad（≈${((W * H) / 1e6).toFixed(2)}M 像素）`,
    ...result,
    summary: fmtResult(result),
  };
}

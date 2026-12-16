/**
 * 难点三：HD-2D 打光 / 景深虚化。
 *
 * A（canvas2d 近似）：分层透明 + 滤镜。
 *   - 景深：canvas2d 只有 ctx.filter='blur(Npx)' 整块模糊，没有按深度分层的 CoC；
 *     近似做法 = 把远景层单独画到离屏画布 → ctx.filter 模糊 → 合成回主画布。
 *   - 色阶打光：canvas2d 没有着色器，只能靠 globalCompositeOperation 叠色 + 逐像素
 *     getImageData/putImageData 做色阶量化（921k 像素/帧）。
 *
 * B（WebGL 渲染层）：一个 fragment shader 同时做
 *   - 景深：按深度算 CoC → 多 tap 圆形模糊（简化的 HD-2D tilt-shift 虚化）
 *   - 色阶打光：亮度分档 + 暖色光晕
 *   整场景 1 次 draw call。
 *
 * 场景深度编码在离屏画布的 alpha 通道里（0=最近，1=最远），
 * 这样两档读的是同一份场景数据，可比。
 */

import { runFrames, fmtResult, syncGl } from './common.js';

const W = 1280;
const H = 720;

/** 生成场景：RGB=颜色，A=深度（0 最近 → 1 最远）。 */
function buildScene() {
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });

  // 远景（深度 1）
  ctx.fillStyle = 'rgba(30, 40, 70, 1)';
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = 'rgba(52, 66, 110, 1)';
  for (let i = 0; i < 40; i++) {
    ctx.fillRect((i * 137) % W, 200 + ((i * 53) % 120), 90, 260);
  }
  // 中景（深度 0.55）
  ctx.fillStyle = 'rgba(96, 88, 70, 0.55)';
  ctx.fillRect(0, 380, W, H - 380);
  for (let i = 0; i < 60; i++) {
    ctx.fillStyle = `rgba(120 + (i % 5) * 12}, 100, 60, 0.55)`;
    ctx.fillRect((i * 211) % W, 300 + ((i * 71) % 140), 40, 120);
  }
  // 近景单位（深度 0.05）
  for (let i = 0; i < 24; i++) {
    ctx.fillStyle = 'rgba(220, 210, 180, 0.05)';
    ctx.fillRect((i * 97) % W, 470 + ((i * 31) % 180), 26, 46);
  }
  // 灯光点（深度 0，接近焦平面）
  ctx.fillStyle = 'rgba(255, 210, 140, 0)';
  for (let i = 0; i < 8; i++) {
    ctx.fillRect((i * 331) % W, 300 + ((i * 47) % 200), 60, 60);
  }
  return canvas;
}

// ---------------------------------------------------------------- A：canvas2d

async function runCanvas2d() {
  const scene = buildScene();
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  document.getElementById('host').appendChild(canvas);
  const ctx = canvas.getContext('2d', { alpha: false, willReadFrequently: true });

  const far = document.createElement('canvas');
  far.width = W;
  far.height = H;
  const farCtx = far.getContext('2d', { willReadFrequently: true });

  const lamp = document.createElement('canvas');
  lamp.width = W;
  lamp.height = H;
  const lampCtx = lamp.getContext('2d');

  let t = 0;
  const draw = () => {
    t += 1 / 60;
    // ① 远景层 → ctx.filter 模糊（canvas2d 的景深近似手段）
    farCtx.clearRect(0, 0, W, H);
    farCtx.filter = 'blur(6px)';
    farCtx.drawImage(scene, 0, 0);
    farCtx.filter = 'none';

    ctx.fillStyle = '#0a0c14';
    ctx.fillRect(0, 0, W, H);
    ctx.drawImage(far, 0, 0);

    // ② 中景 + 近景（不模糊）
    ctx.globalAlpha = 0.75;
    ctx.drawImage(scene, 0, 0);
    ctx.globalAlpha = 1;

    // ③ 色阶打光：逐像素量化亮度到 6 档 + 暖色叠加（canvas2d 无着色器的唯一近似）
    const img = ctx.getImageData(0, 0, W, H);
    const d = img.data;
    for (let i = 0; i < d.length; i += 4) {
      const lum = (d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114) / 255;
      const banded = Math.round(lum * 6) / 6;
      const boost = 1 + banded * 0.35;
      d[i] = Math.min(255, d[i] * boost);
      d[i + 1] = Math.min(255, d[i + 1] * boost * 0.98);
      d[i + 2] = Math.min(255, d[i + 2] * boost * 0.9);
    }
    ctx.putImageData(img, 0, 0);

    // ④ 暖灯光晕（globalCompositeOperation 叠加）
    lampCtx.clearRect(0, 0, W, H);
    const grad = lampCtx.createRadialGradient(W * 0.5, H * 0.45, 20, W * 0.5, H * 0.45, 420);
    grad.addColorStop(0, 'rgba(255, 190, 110, 0.35)');
    grad.addColorStop(1, 'rgba(255, 190, 110, 0)');
    lampCtx.fillStyle = grad;
    lampCtx.fillRect(0, 0, W, H);
    ctx.globalCompositeOperation = 'lighter';
    ctx.drawImage(lamp, 0, 0);
    ctx.globalCompositeOperation = 'source-over';

    ctx.getImageData(0, 0, 1, 1);
  };

  const result = await runFrames({ draw, frames: 30, warmup: 3 });
  return {
    cell: 'lighting/A',
    engine: 'canvas2d (Chromium headless)',
    scene: `${W}×${H} 场景：远景 ctx.filter blur + 逐像素色阶量化 + lighter 合成灯光`,
    drawCallsPerFrame: 4,
    notes: '景深=整层 blur（无逐像素 CoC）；色阶=CPU 逐像素 921k px 处理',
    ...result,
    summary: fmtResult(result),
  };
}

// ------------------------------------------------------------------ B：WebGL2

async function runWebGL() {
  const scene = buildScene();
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  document.getElementById('host').appendChild(canvas);
  const gl = canvas.getContext('webgl2', { antialias: false, alpha: false });
  if (!gl) {
    return { cell: 'lighting/B', error: 'WebGL2 unavailable in this Chromium build' };
  }

  const vs = `#version 300 es
precision highp float;
in vec2 aPos;
out vec2 vUv;
void main() {
  vUv = aPos * 0.5 + 0.5;
  gl_Position = vec4(aPos, 0.0, 1.0);
}`;

  const fs = `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uScene;   // RGB=颜色, A=深度(0近→1远)
uniform vec2 uTexel;
uniform float uFocus;        // 焦平面深度
uniform float uAperture;     // CoC 强度
uniform float uBands;        // 色阶档数
uniform float uTime;
out vec4 outColor;

const int TAPS = 12;

void main() {
  vec4 center = texture(uScene, vUv);
  float depth = center.a;                       // 0 近 / 1 远
  float coc = clamp(abs(depth - uFocus) * uAperture, 0.0, 1.0);
  float radius = coc * 18.0;                   // 像素半径

  // 圆形多 tap 模糊（简化的 HD-2D tilt-shift 虚化）
  vec3 acc = vec3(0.0);
  float wsum = 0.0;
  for (int i = 0; i < TAPS; i++) {
    float a = 6.2831853 * float(i) / float(TAPS);
    float r = (i == 0) ? 0.0 : radius;
    vec2 off = vec2(cos(a), sin(a)) * r * uTexel;
    float w = (i == 0) ? 2.0 : 1.0;
    vec4 s = texture(uScene, vUv + off);
    // 远景不该把近景颜色拖进来：用深度加权
    float dw = (s.a >= depth - 0.05) ? w : w * 0.15;
    acc += s.rgb * dw;
    wsum += dw;
  }
  vec3 color = acc / max(wsum, 0.0001);

  // 色阶打光：亮度分档 + 暖色光晕（随时间轻微呼吸）
  float lum = dot(color, vec3(0.299, 0.587, 0.114));
  float band = floor(lum * uBands) / uBands;
  color = mix(color, vec3(band), 0.75);
  vec3 warm = vec3(1.12, 0.98, 0.82);
  color *= warm * (1.0 + 0.06 * sin(uTime * 1.3));
  float glow = exp(-length(vUv - vec2(0.5, 0.45)) * 3.4);
  color += vec3(0.28, 0.19, 0.08) * glow;

  outColor = vec4(color, 1.0);
}`;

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

  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, scene);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

  const quad = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, quad);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const aPos = gl.getAttribLocation(program, 'aPos');
  gl.enableVertexAttribArray(aPos);
  gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);

  gl.viewport(0, 0, W, H);
  const uScene = gl.getUniformLocation(program, 'uScene');
  const uTexel = gl.getUniformLocation(program, 'uTexel');
  const uFocus = gl.getUniformLocation(program, 'uFocus');
  const uAperture = gl.getUniformLocation(program, 'uAperture');
  const uBands = gl.getUniformLocation(program, 'uBands');
  const uTime = gl.getUniformLocation(program, 'uTime');

  let t = 0;
  const draw = () => {
    t += 1 / 60;
    gl.clearColor(0.04, 0.05, 0.08, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.uniform1i(uScene, 0);
    gl.uniform2f(uTexel, 1 / W, 1 / H);
    gl.uniform1f(uFocus, 0.18);
    gl.uniform1f(uAperture, 2.4);
    gl.uniform1f(uBands, 6.0);
    gl.uniform1f(uTime, t);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    syncGl(gl);
  };

  const result = await runFrames({ draw, frames: 60, warmup: 5 });
  return {
    cell: 'lighting/B',
    engine: 'raw WebGL2 (ANGLE-SwiftShader) — 对应「嵌入 WebGL 渲染层」档',
    scene: `${W}×${H} 全屏 1 个 fragment shader：CoC 12-tap 圆模糊 + 6 档色阶 + 暖光晕`,
    drawCallsPerFrame: 1,
    notes: '景深与色阶打光都在 fragment shader 内完成 ⇒ CPU 每帧零像素处理',
    ...result,
    summary: fmtResult(result),
  };
}

export async function run({ tier }) {
  document.getElementById('host').innerHTML = '';
  if (tier === 'A') return runCanvas2d();
  return runWebGL();
}

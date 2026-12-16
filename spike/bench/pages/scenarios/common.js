/**
 * 共用测量工具（spike 内部；不进 master）。
 *
 * 口径（写死，不可换）：
 *   - 帧预算 66ms/帧（≈15fps 下限）。
 *   - 主指标 = 每帧「绘制 + 强制同步」耗时（ms）。headless Chromium 的 rAF 受 vsync
 *     节流（恒 ~60fps），所以墙钟 fps 不能反映真实吞吐，必须用同步后的每帧耗时。
 *   - canvas2d 强制同步 = ctx.getImageData(0,0,1,1)（触发光栅化）。
 *   - WebGL 强制同步 = gl.readPixels(1px)（强制等待光栅化完成）。
 *
 * ⚠ 实测校正（spike/bench/debug-webgl.mjs 证据）：Chromium 的 `gl.finish()` **不等**光栅化完成
 *   （同一帧 12-tap 全屏 shader：finish 0.01ms vs readPixels 40.4ms）。所以 WebGL 侧一律用
 *   readPixels 同步，否则测出的是「命令提交耗时」而非「帧耗时」，会系统性低估 B 档。
 */

/**
 * WebGL 强制同步：读回 1 个像素 ⇒ 光栅化必须已完成。
 * （Chromium 的 gl.finish() 不保证这一点，见文件头说明。）
 */
export function syncGl(gl) {
  const px = new Uint8Array(4);
  gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
}

/** 一帧一帧地跑；返回每帧耗时数组与统计量。 */
export async function runFrames({ draw, frames, warmup = 5 }) {
  for (let i = 0; i < warmup; i++) {
    draw();
    await raf();
  }
  const times = [];
  const wallStart = performance.now();
  for (let i = 0; i < frames; i++) {
    const s = performance.now();
    draw();
    const e = performance.now();
    times.push(e - s);
    await raf();
  }
  const wallMs = performance.now() - wallStart;
  return {
    frames,
    wallMs,
    wallFps: (frames / wallMs) * 1000,
    frameMs: times,
    ...stats(times),
  };
}

function stats(times) {
  const sorted = [...times].sort((a, b) => a - b);
  const sum = times.reduce((a, b) => a + b, 0);
  const avg = sum / times.length;
  const p50 = percentile(sorted, 0.5);
  const p95 = percentile(sorted, 0.95);
  const max = sorted[sorted.length - 1];
  return {
    avgMs: round(avg),
    p50Ms: round(p50),
    p95Ms: round(p95),
    maxMs: round(max),
    minMs: round(sorted[0]),
    /** 无节流下的吞吐上限（1000/avg），即「若不 vsync 节流能跑多少 fps」。 */
    unthrottledFps: round(1000 / avg),
    /** 帧预算 66ms 是否守住（按 p95 判，p95 更贴近「用户能感觉到的卡顿」）。 */
    withinBudget66: p95 <= 66,
  };
}

function percentile(sorted, q) {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor(q * sorted.length));
  return sorted[idx];
}

function round(n) {
  return Math.round(n * 1000) / 1000;
}

export function raf() {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()));
}

/** 把统计结果压成一行，便于贴报告表格。 */
export function fmtResult(r) {
  return `avg=${r.avgMs}ms p50=${r.p50Ms}ms p95=${r.p95Ms}ms max=${r.maxMs}ms unthrottledFps=${r.unthrottledFps} within66=${r.withinBudget66}`;
}

/** 计数 WebGL 绘制调用（drawElements/drawArrays 系）。用完必须 uninstall。 */
export function installGlCallCounter(gl) {
  const counts = { drawElements: 0, drawArrays: 0, drawElementsInstanced: 0, drawArraysInstanced: 0, total: 0 };
  const originals = {};
  for (const name of Object.keys(counts)) {
    if (name === 'total') continue;
    originals[name] = gl[name];
    gl[name] = function patched(...args) {
      counts[name]++;
      counts.total++;
      return originals[name].apply(gl, args);
    };
  }
  return {
    counts,
    reset() {
      counts.drawElements = 0;
      counts.drawArrays = 0;
      counts.drawElementsInstanced = 0;
      counts.drawArraysInstanced = 0;
      counts.total = 0;
    },
    uninstall() {
      for (const name of Object.keys(originals)) gl[name] = originals[name];
    },
  };
}

/** 生成确定性伪随机（同一 seed 每次结果一致）。 */
export function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

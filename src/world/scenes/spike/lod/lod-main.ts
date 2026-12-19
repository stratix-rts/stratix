/**
 * 文件职责：**LOD 大地图 spike 的页面入口 + 压测口径**（不进生产路径）。
 *
 * 做的是哪一段：起两套渲染器，把同一座程序化小镇各画一遍，并提供三种量法：
 *   - `mode=far|near` —— 出图模式：远景/近景各出一张截图，并提供**并排拼图**；
 *   - `mode=perf` —— 压测模式：N 栋同屏时的「每帧渲染 + 强制同步」耗时、
 *     **渲染调用数**、堆内存增量；
 *   - `mode=switch` —— 切换模式：远景跑一段 → 帧内切到近景 → 近景跑一段，
 *     单独记录**切换那一帧**的耗时（切换瞬间帧耗时）。
 *
 * 两档渲染器（`renderer=canvas2d|webgl`）：
 *   - `canvas2d` = **A 档候选**：纯 Canvas2D 直渲（lod-canvas2d.ts）；
 *   - `webgl`    = Phaser 3.90 WebGL 批渲染（lod-scene.ts）。
 *   why 要两档：本单要给「canvas2d 直渲可行 / 需 A-1 WebGL 切口 / 需 B 升 v4」三选一结论，
 *   只有一档的数字没有可比性 ⇒ 必须同机、同画布、同镇、同口径各测一遍。
 *
 * 口径（与仓内 spike/bench 同源，便于横向比）：
 *   1. **主指标 = 每帧「渲染 + 强制同步」耗时**：rAF 受 vsync 节流，墙钟 fps 会骗人；
 *      WebGL 侧同步用 `gl.readPixels(1px)`（Chromium 的 `gl.finish()` 不等光栅化完成）；
 *      canvas2d 侧同步用 `ctx.getImageData(0,0,1,1)`（触发光栅化）；
 *   2. **渲染调用数**：WebGL 侧 = 真实 GL 提交次数（在上下文上包一层
 *      `drawArrays`/`drawElements` 计数）；canvas2d 侧 = 每帧 drawImage/fillRect 次数；
 *   3. **堆内存**取 `performance.memory.usedJSHeapSize`（需 `--enable-precise-memory-info`），
 *      基线点在「渲染器起之前」，增量 = 图集 + 场景 + N 栋显示对象；
 *   4. **帧预算 66ms/帧**（60fps 的 2 帧余量），按 p95 判。
 *
 * 禁止事项：
 *   1. 往正式入口挂本页（demo 页专用，不进 scene-switch）；
 *   2. 用估计值/编造值填任何一格数字（本页只报实测值，测不到就报 null）。
 */

import Phaser from 'phaser';

import { Canvas2dRenderer } from './lod-canvas2d';
import { LOD_SCENE_KEY, LodScene, type LodSceneData } from './lod-scene';
import { buildTown, type TownData } from './lod-town';
import type { LodLevel } from './lod-view';

/** 画布宽（世界像素 = 源像素）。 */
const VIEW_W = 2048;
/** 画布高（世界像素 = 源像素）。 */
const VIEW_H = 1152;
/** 帧预算（ms/帧，60fps 的 2 帧余量）。 */
const FRAME_BUDGET_MS = 66;

/** 页面模式。 */
type LodMode = 'far' | 'near' | 'perf' | 'switch';

/** 渲染档。 */
type LodRenderer = 'canvas2d' | 'canvas2d-cpu' | 'canvas2d-accel' | 'webgl';

interface LodQuery {
  readonly mode: LodMode;
  readonly renderer: LodRenderer;
  readonly n: number;
  readonly frames: number;
  readonly seed: number;
  readonly switchAt: number;
}

function readQuery(): LodQuery {
  const params = new URLSearchParams(globalThis.location?.search ?? '');
  const rawMode = params.get('mode');
  const mode: LodMode =
    rawMode === 'near' || rawMode === 'perf' || rawMode === 'switch' ? rawMode : 'far';
  const rawRenderer = params.get('renderer');
  // canvas2d-cpu = 同一条 canvas2d 直渲路径，但强制 Chromium 走 CPU 侧画布
  //   （willReadFrequently）—— 用来把「画布后端差异」和「直渲本身不可行」分开。
  const renderer: LodRenderer =
    rawRenderer === 'webgl'
      ? 'webgl'
      : rawRenderer === 'canvas2d-cpu'
        ? 'canvas2d-cpu'
        : rawRenderer === 'canvas2d-accel'
          ? 'canvas2d-accel'
          : 'canvas2d';
  const n = Number.parseInt(params.get('n') ?? '1000', 10);
  const frames = Number.parseInt(params.get('frames') ?? '240', 10);
  const seed = Number.parseInt(params.get('seed') ?? '20261218', 10);
  const switchAt = Number.parseInt(params.get('switchAt') ?? '60', 10);
  return {
    mode,
    renderer,
    n: Number.isFinite(n) && n >= 0 ? n : 1000,
    frames: Number.isFinite(frames) && frames > 0 ? frames : 240,
    seed: Number.isFinite(seed) ? seed : 20261218,
    switchAt: Number.isFinite(switchAt) && switchAt > 0 ? switchAt : 60,
  };
}

/** Chrome 专有的堆内存读数（不可用时返回 null，不编数）。 */
function heapUsed(): number | null {
  const perf = globalThis.performance as unknown as {
    memory?: { usedJSHeapSize: number };
  };
  return perf.memory ? perf.memory.usedJSHeapSize : null;
}

/** 主动 GC（Chromium 用 --js-flags=--expose-gc 启动时可用）。 */
function collectGarbage(): void {
  const g = globalThis as unknown as { gc?: () => void };
  if (typeof g.gc === 'function') g.gc();
}

/** 等一帧（rAF）。 */
function raf(): Promise<void> {
  return new Promise((resolve) => {
    requestAnimationFrame(() => resolve());
  });
}

/** 等若干帧（rAF 轮询，不往场景里塞回调）。 */
async function waitFrames(count: number): Promise<void> {
  for (let i = 0; i < count; i += 1) await raf();
}

/** 等一个条件成立。 */
function waitFor(produce: () => boolean | null): Promise<void> {
  return new Promise((resolve) => {
    const check = (): void => {
      if (produce()) {
        resolve();
        return;
      }
      requestAnimationFrame(check);
    };
    check();
  });
}

/** 帧耗时统计（avg/p50/p95/max/min）。 */
interface Stats {
  readonly frames: number;
  readonly avg: number;
  readonly p50: number;
  readonly p95: number;
  readonly max: number;
  readonly min: number;
}

function frameStats(values: readonly number[]): Stats {
  if (values.length === 0) {
    return { frames: 0, avg: 0, p50: 0, p95: 0, max: 0, min: 0 };
  }
  const sorted = [...values].sort((a, b) => a - b);
  const sum = sorted.reduce((a, b) => a + b, 0);
  const round = (n: number): number => Math.round(n * 1000) / 1000;
  const pct = (q: number): number => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
  return {
    frames: sorted.length,
    avg: round(sum / sorted.length),
    p50: round(pct(0.5)),
    p95: round(pct(0.95)),
    max: round(sorted[sorted.length - 1]),
    min: round(sorted[0]),
  };
}

/** 内存块（单位同时给字节与 MB）。 */
interface MemoryBlock {
  readonly heapBefore: number | null;
  readonly heapAfter: number | null;
  readonly heapDelta: number | null;
  readonly heapDeltaMB: number | null;
}

function memoryBlock(before: number | null, after: number | null): MemoryBlock {
  const delta = before !== null && after !== null ? after - before : null;
  const round = (n: number): number => Math.round(n * 1000) / 1000;
  return {
    heapBefore: before,
    heapAfter: after,
    heapDelta: delta,
    heapDeltaMB: delta !== null ? round(delta / 1048576) : null,
  };
}

/** 一帧的采样。 */
interface FrameSample {
  readonly ms: number;
  readonly calls: number;
  readonly level: LodLevel;
}

/** 页面侧暴露的 API（驱动脚本靠它取图/取数）。 */
interface LodApi {
  info: () => unknown;
  snapshot: () => string;
  setLevel: (level: 'far' | 'near') => void;
  montage: () => Promise<string>;
  stats: () => unknown;
}

async function main(): Promise<void> {
  const query = readQuery();
  const town: TownData = buildTown(query.n, query.seed);

  const host = document.getElementById('lod-host');
  if (!host) throw new Error('[lod] #lod-host missing');

  // ★ 渲染档分发（三个 canvas2d 变体都必须走 canvas2d 路径 —— R4 踩过坑：
  //   只加了类型与查询解析、忘了改这里，canvas2d-cpu 掉进 WebGL 分支，
  //   结果「canvas2d-cpu 的渲染调用数 = 1」——canvas2d 不可能有 1 次 drawImage，
  //   这个反常值就是掉错分支的信号）。
  if (
    query.renderer === 'canvas2d' ||
    query.renderer === 'canvas2d-cpu' ||
    query.renderer === 'canvas2d-accel'
  ) {
    await runCanvas2d(query, town, host);
    return;
  }
  await runWebgl(query, town, host);
}

/* ------------------------------------------------------------------ *
 * A 档：canvas2d 直渲
 * ------------------------------------------------------------------ */

async function runCanvas2d(query: LodQuery, town: TownData, host: HTMLElement): Promise<void> {
  const isPerf = query.mode === 'perf' || query.mode === 'switch';

  // 先让启动垃圾沉掉，再测基线堆，然后才建渲染器 ⇒ 差值 = 图集 + 绘制表 + 画布。
  await waitFrames(5);
  collectGarbage();
  await new Promise((resolve) => setTimeout(resolve, 120));
  collectGarbage();
  const heapBefore = heapUsed();

  const createStart = performance.now();
  const renderer = new Canvas2dRenderer(town, VIEW_W, VIEW_H, {
    contextMode:
      query.renderer === 'canvas2d-cpu'
        ? 'cpu'
        : query.renderer === 'canvas2d-accel'
          ? 'explicit-false'
          : 'omit',
  });
  renderer.mount(host);
  const createMs = performance.now() - createStart;

  const api: LodApi = {
    info: () => ({
      rendererType:
        query.renderer === 'canvas2d-cpu'
          ? 'CANVAS2D-CPU'
          : query.renderer === 'canvas2d-accel'
            ? 'CANVAS2D-EXPLICIT-FALSE'
            : 'CANVAS2D',
      createMs: Math.round(createMs * 1000) / 1000,
      view: { width: VIEW_W, height: VIEW_H },
      seed: query.seed,
      n: town.n,
      stats: renderer.stats(),
    }),
    snapshot: () => renderer.snapshot().toDataURL('image/png'),
    setLevel: (level: 'far' | 'near'): void => {
      if (level === 'near') renderer.setNear();
      else renderer.setFar();
    },
    montage: async (): Promise<string> => {
      renderer.setFar();
      renderer.draw();
      await waitFrames(3);
      const far = renderer.snapshot();
      renderer.setNear();
      renderer.draw();
      await waitFrames(3);
      const near = renderer.snapshot();
      renderer.setFar();
      renderer.draw();
      return composeMontage(far, near).toDataURL('image/png');
    },
    stats: () => renderer.stats(),
  };
  (globalThis as unknown as { __lod: unknown }).__lod = api;

  if (!isPerf) {
    if (query.mode === 'near') renderer.setNear();
    renderer.draw();
    await waitFrames(2);
    document.body.dataset.lodReady = '1';
    return;
  }

  // —— 压测 / 切档 ——
  const samples: FrameSample[] = [];
  let switchOpMs = 0;
  let switchFrameIndex = -1;
  const wallStart = performance.now();
  for (let i = 0; i < query.frames; i += 1) {
    const isSwitchFrame = query.mode === 'switch' && i === query.switchAt;
    if (isSwitchFrame) {
      const t0 = performance.now();
      renderer.setNear();
      switchOpMs = performance.now() - t0;
      switchFrameIndex = i;
    }
    const t0 = performance.now();
    const calls = renderer.draw();
    renderer.sync();
    const ms = performance.now() - t0;
    samples.push({ ms, calls, level: renderer.level });
    await raf();
  }
  const wallMs = performance.now() - wallStart;

  collectGarbage();
  await new Promise((resolve) => setTimeout(resolve, 120));
  collectGarbage();
  const heapAfter = heapUsed();

  const result = buildResult({
    query,
    rendererType: 'CANVAS2D',
    createMs,
    samples,
    wallMs,
    heapBefore,
    heapAfter,
    stats: renderer.stats(),
    switchOpMs,
    switchFrameIndex,
  });
  if (query.mode === 'switch') {
    (globalThis as unknown as { __lodSwitch: unknown }).__lodSwitch = result;
  } else {
    (globalThis as unknown as { __lodPerf: unknown }).__lodPerf = result;
  }
  document.body.dataset.lodReady = '1';
}

/* ------------------------------------------------------------------ *
 * B 档：Phaser 3.90 WebGL
 * ------------------------------------------------------------------ */

/** WebGL 上下文类型（只取本 spike 用到的面）。 */
interface GlLike {
  drawArrays: (...args: unknown[]) => void;
  drawElements: (...args: unknown[]) => void;
  drawArraysInstanced?: (...args: unknown[]) => void;
  drawElementsInstanced?: (...args: unknown[]) => void;
  readPixels: (
    x: number,
    y: number,
    w: number,
    h: number,
    format: number,
    type: number,
    pixels: Uint8Array,
  ) => void;
  RGBA: number;
  UNSIGNED_BYTE: number;
}

async function runWebgl(query: LodQuery, town: TownData, host: HTMLElement): Promise<void> {
  const isPerf = query.mode === 'perf' || query.mode === 'switch';
  const game = new Phaser.Game({
    type: Phaser.AUTO,
    parent: host,
    width: VIEW_W,
    height: VIEW_H,
    // 透明背景：截图靠页面底色；Phaser 的 backgroundColor 不吃 8 位 alpha（会退化成黑）。
    transparent: true,
    // ★ 像素宪法条款二：pixelArt = Nearest 采样 + roundPixels（禁亚像素）。
    pixelArt: true,
    // 出图模式要读像素（拼图/取样）⇒ 必须 preserveDrawingBuffer；
    // 压测模式不开（开了会改写帧耗时口径）。
    render: { preserveDrawingBuffer: !isPerf },
    scale: { mode: Phaser.Scale.NONE },
    banner: false,
    scene: [],
  });

  const sceneData: LodSceneData = {
    town,
    viewW: VIEW_W,
    viewH: VIEW_H,
    switchAtFrame: query.mode === 'switch' ? query.switchAt : -1,
  };

  const createStart = performance.now();
  let heapBefore: number | null = null;
  let startScene: (() => void) | null = null;
  game.events.once(Phaser.Core.Events.READY, () => {
    startScene = () => game.scene.add(LOD_SCENE_KEY, LodScene, true, sceneData);
    if (isPerf) {
      void (async () => {
        // 先让启动垃圾沉掉，再测基线堆，然后才起场景 ⇒ 差值 = 场景 + N 栋 + 图集。
        for (let i = 0; i < 5; i += 1) await waitFrames(1);
        collectGarbage();
        await new Promise((resolve) => setTimeout(resolve, 120));
        collectGarbage();
        heapBefore = heapUsed();
        startScene();
      })();
    } else {
      startScene();
    }
  });

  const scene = await waitForScene(game);
  const createMs = performance.now() - createStart;
  const rendererType = game.renderer.type === Phaser.WEBGL ? 'WEBGL' : 'CANVAS';

  const api: LodApi = {
    info: () => ({
      rendererType,
      createMs: Math.round(createMs * 1000) / 1000,
      phaserVersion: Phaser.VERSION,
      view: { width: VIEW_W, height: VIEW_H },
      seed: query.seed,
      n: town.n,
      stats: scene.stats(),
    }),
    snapshot: (): string => snapshotCanvas(game).toDataURL('image/png'),
    setLevel: (level: 'far' | 'near'): void => {
      if (level === 'near') scene.setNear();
      else scene.setFar();
    },
    montage: async (): Promise<string> => {
      scene.setFar();
      await waitFrames(3);
      const far = snapshotCanvas(game);
      scene.setNear();
      await waitFrames(3);
      const near = snapshotCanvas(game);
      scene.setFar();
      await waitFrames(3);
      return composeMontage(far, near).toDataURL('image/png');
    },
    stats: () => scene.stats(),
  };
  (globalThis as unknown as { __lod: unknown }).__lod = api;

  if (!isPerf) {
    if (query.mode === 'near') scene.setNear();
    await waitFrames(3);
    document.body.dataset.lodReady = '1';
    return;
  }

  const renderer = game.renderer as unknown as { gl?: GlLike };
  const gl = renderer.gl;
  if (!gl) throw new Error('[lod] WebGL renderer expected for perf mode');

  // —— 真实渲染调用计数：在 WebGL 上下文上包一层。
  const counter = { calls: 0 };
  const originalDrawArrays = gl.drawArrays.bind(gl);
  gl.drawArrays = (...args: unknown[]): void => {
    counter.calls += 1;
    originalDrawArrays(...args);
  };
  const originalDrawElements = gl.drawElements.bind(gl);
  gl.drawElements = (...args: unknown[]): void => {
    counter.calls += 1;
    originalDrawElements(...args);
  };
  if (typeof gl.drawArraysInstanced === 'function') {
    const originalInstanced = gl.drawArraysInstanced.bind(gl);
    gl.drawArraysInstanced = (...args: unknown[]): void => {
      counter.calls += 1;
      originalInstanced(...args);
    };
  }
  if (typeof gl.drawElementsInstanced === 'function') {
    const originalInstanced = gl.drawElementsInstanced.bind(gl);
    gl.drawElementsInstanced = (...args: unknown[]): void => {
      counter.calls += 1;
      originalInstanced(...args);
    };
  }

  const samples: FrameSample[] = [];
  let frameStart = 0;
  game.events.on(Phaser.Core.Events.PRE_RENDER, () => {
    frameStart = performance.now();
    counter.calls = 0;
  });
  game.events.on(Phaser.Core.Events.POST_RENDER, () => {
    // 强制同步：等光栅化真的完成（gl.finish() 不等，必须 readPixels）。
    const px = new Uint8Array(4);
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
    samples.push({
      ms: performance.now() - frameStart,
      calls: counter.calls,
      level: scene.level,
    });
  });

  const wallStart = performance.now();
  await waitFor(() => (samples.length >= query.frames ? true : null));
  const wallMs = performance.now() - wallStart;

  collectGarbage();
  await new Promise((resolve) => setTimeout(resolve, 120));
  collectGarbage();
  const heapAfter = heapUsed();

  // 切档帧 = 档位发生变化的那一帧（切换发生在 update 阶段 ⇒ 该帧的渲染耗时不含切档开销，
  // 切档开销单列为 switchOpMs，两项相加 = 「切换瞬间那一帧」的真实成本）。
  let switchFrameIndex = -1;
  for (let i = 1; i < samples.length; i += 1) {
    if (samples[i].level !== samples[i - 1].level) {
      switchFrameIndex = i;
      break;
    }
  }
  const switchOpMs = scene.switchOpMs;

  const result = buildResult({
    query,
    rendererType,
    createMs,
    samples: samples.slice(0, query.frames),
    wallMs,
    heapBefore,
    heapAfter,
    stats: scene.stats(),
    switchOpMs,
    switchFrameIndex,
  });
  if (query.mode === 'switch') {
    (globalThis as unknown as { __lodSwitch: unknown }).__lodSwitch = result;
  } else {
    (globalThis as unknown as { __lodPerf: unknown }).__lodPerf = result;
  }
  document.body.dataset.lodReady = '1';
}

/** 等场景就绪。 */
function waitForScene(game: Phaser.Game): Promise<LodScene> {
  return new Promise((resolve) => {
    const check = (): void => {
      const s = game.scene.getScene(LOD_SCENE_KEY) as LodScene | null;
      if (s && s.children?.list.length > 0) {
        resolve(s);
        return;
      }
      requestAnimationFrame(check);
    };
    check();
  });
}

/** 把 WebGL 画布抓成一张 **2D** 画布（读像素 + 手工上下翻转行序）。 */
function snapshotCanvas(game: Phaser.Game): HTMLCanvasElement {
  const renderer = game.renderer as unknown as { gl?: GlLike };
  const gl = renderer.gl;
  if (!gl) throw new Error('[lod] WebGL renderer expected for canvas snapshot');
  const width = game.canvas.width;
  const height = game.canvas.height;
  const buffer = new Uint8Array(width * height * 4);
  gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, buffer);
  const out = document.createElement('canvas');
  out.width = width;
  out.height = height;
  const ctx = out.getContext('2d');
  if (!ctx) throw new Error('[lod] canvas 2d context unavailable');
  const image = ctx.createImageData(width, height);
  for (let y = 0; y < height; y += 1) {
    const src = (height - 1 - y) * width * 4;
    image.data.set(buffer.subarray(src, src + width * 4), y * width * 4);
  }
  ctx.putImageData(image, 0, 0);
  return out;
}

/** 远景 ⇄ 近景并排拼图（带标题行）。 */
function composeMontage(far: HTMLCanvasElement, near: HTMLCanvasElement): HTMLCanvasElement {
  const cellW = 900;
  const cellH = 520;
  const titleH = 56;
  const out = document.createElement('canvas');
  out.width = cellW * 2;
  out.height = cellH + titleH;
  const ctx = out.getContext('2d');
  if (!ctx) throw new Error('[lod] canvas 2d context unavailable');
  ctx.fillStyle = '#0f131b';
  ctx.fillRect(0, 0, out.width, out.height);
  ctx.imageSmoothingEnabled = false;
  ctx.font = '18px monospace';
  ctx.textBaseline = 'top';
  const draw = (src: HTMLCanvasElement, index: number, title: string, note: string): void => {
    const scale = Math.min((cellW - 16) / src.width, (cellH - 16) / src.height);
    const w = Math.max(1, Math.round(src.width * scale));
    const h = Math.max(1, Math.round(src.height * scale));
    const dx = index * cellW + Math.round((cellW - w) / 2);
    const dy = titleH + cellH - 8 - h;
    ctx.drawImage(src, 0, 0, src.width, src.height, dx, dy, w, h);
    ctx.strokeStyle = '#3a4557';
    ctx.strokeRect(index * cellW + 0.5, titleH + 0.5, cellW - 1, cellH - 1);
    ctx.fillStyle = '#e8f1ff';
    ctx.fillText(title, index * cellW + 10, 10);
    ctx.fillStyle = '#94a3b8';
    ctx.fillText(note, index * cellW + 10, 32);
  };
  draw(far, 0, '远景 · roofClosed 整镇', '相机 zoom=1（1:1，零重采样）· 圆圈聚合标识 = 屋里有人');
  draw(near, 1, '近景 · roofOpen 单建筑', '相机 zoom=3（整数比）· 掀顶露出工位与 worker 位点');
  return out;
}

/** 汇总一份结果（perf 与 switch 共用同一形状）。 */
interface ResultInput {
  readonly query: LodQuery;
  readonly rendererType: string;
  readonly createMs: number;
  readonly samples: readonly FrameSample[];
  readonly wallMs: number;
  readonly heapBefore: number | null;
  readonly heapAfter: number | null;
  readonly stats: unknown;
  readonly switchOpMs: number;
  readonly switchFrameIndex: number;
}

function buildResult(input: ResultInput): Record<string, unknown> {
  const { query, samples } = input;
  const round = (n: number): number => Math.round(n * 1000) / 1000;
  const frameStatsAll = frameStats(samples.map((s) => s.ms));
  const callStatsAll = frameStats(samples.map((s) => s.calls));
  const memory = memoryBlock(input.heapBefore, input.heapAfter);
  const base = {
    renderer: query.renderer,
    mode: query.mode,
    n: query.n,
    seed: query.seed,
    frames: samples.length,
    rendererType: input.rendererType,
    createMs: round(input.createMs),
    unthrottledFps: frameStatsAll.avg > 0 ? round(1000 / frameStatsAll.avg) : null,
    wallFps: round((samples.length / input.wallMs) * 1000),
    withinBudget66: frameStatsAll.p95 <= FRAME_BUDGET_MS,
    memory,
    stats: input.stats,
  };

  if (query.mode !== 'switch') {
    return {
      ...base,
      frameMs: frameStatsAll,
      drawCalls: callStatsAll,
      // 原始每帧序列（R4 补）：聚合统计（p50/p95）会抹掉「随帧号劣化」这类时间维度，
      //   而那恰恰是判断 canvas2d 直渲能不能扛住持续重绘的关键证据。
      frameMsRaw: samples.map((s) => s.ms),
      callsRaw: samples.map((s) => s.calls),
    };
  }

  const idx = input.switchFrameIndex;
  const farSamples = idx > 0 ? samples.slice(0, idx) : samples;
  const nearSamples = idx >= 0 ? samples.slice(idx + 1) : [];
  const switchFrameMs = idx >= 0 ? round(input.switchOpMs + samples[idx].ms) : null;
  return {
    ...base,
    switchAtFrame: query.switchAt,
    switchFrameIndex: idx,
    switchOpMs: round(input.switchOpMs),
    switchFrameMs,
    far: {
      frameMs: frameStats(farSamples.map((s) => s.ms)),
      drawCalls: frameStats(farSamples.map((s) => s.calls)),
      frameMsRaw: farSamples.map((s) => s.ms),
    },
    near: {
      frameMs: frameStats(nearSamples.map((s) => s.ms)),
      drawCalls: frameStats(nearSamples.map((s) => s.calls)),
      frameMsRaw: nearSamples.map((s) => s.ms),
    },
  };
}

void main().catch((err: unknown) => {
  const message = err instanceof Error ? err.message : String(err);
  document.body.dataset.lodError = message;
  (globalThis as unknown as { __lodError: string }).__lodError = message;
  // eslint-disable-next-line no-console
  console.error('[lod]', err);
});

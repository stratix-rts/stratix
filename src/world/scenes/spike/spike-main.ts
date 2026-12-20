/**
 * 文件职责：**spike 页面入口**（task_1797584415990_20 spike；不进生产路径）。
 *
 * 页面有两种模式（`?mode=`）：
 *   - `ab`   —— A/B 出图：Phaser 适配器侧 + ply2d core 侧同帧出图，拼 PNG + 像素采样；
 *   - `perf` —— 同屏 N 个 SpriteStack 的压测：帧耗时（渲染 + 强制同步）与内存。
 *
 * 口径（与上一轮渲染 spike（spike/bench）同源，便于横向比）：
 *   - **主指标 = 每帧「渲染 + 强制同步」耗时**（ms）：headless Chromium 的 rAF 受 vsync
 *     节流，墙钟 fps 不反映真实吞吐 ⇒ 必须同步光栅化后才准；
 *   - WebGL 侧同步用 `gl.readPixels(1px)`（Chromium 的 `gl.finish()` **不等**光栅化完成，
 *     实测见 spike/bench/debug-webgl.mjs）；Canvas2D 侧用 `ctx.getImageData(0,0,1,1)`；
 *   - 内存取 `performance.memory.usedJSHeapSize`（Chrome 专有；不可用时如实记 null）。
 *
 * 禁止事项：
 *   1. 把本页挂进正式入口 —— 本文件只配 spike-phaser.html 用；
 *   2. 在本页里塞假数据 —— 画面里的每一个像素都来自真实渲染。
 */

import Phaser from 'phaser';

import { buildSpikeAssets, type SpikeStripAsset } from './spike-assets';
import { renderCoreToCanvas } from './spike-core';
import {
  composePanels,
  cropToContent,
  diffCanvases,
  regionStats,
  samplePoints,
  type SpikeDiffResult,
} from './spike-measure';
import { SPIKE_AB_PLACEMENTS, SPIKE_SCENE_KEY, SpikePhaserScene, type SpikeSceneData } from './spike-scene';

/** §三十七.1 的 45° 轴测（yaw）。 */
const YAW = Math.PI / 4;
/** core 与适配器共用的垂直俯仰压缩。 */
const SQUASH = 0.68;
/** 两边共用的整数放大倍数（像素尺度一致才可比）。 */
const SCALE = 4;

interface SpikeQuery {
  readonly mode: 'ab' | 'perf';
  readonly count: number;
  readonly frames: number;
}

function readQuery(): SpikeQuery {
  const params = new URLSearchParams(globalThis.location?.search ?? '');
  const mode = params.get('mode') === 'perf' ? 'perf' : 'ab';
  const count = Number.parseInt(params.get('n') ?? '30', 10);
  const frames = Number.parseInt(params.get('frames') ?? '240', 10);
  return {
    mode,
    count: Number.isFinite(count) && count >= 0 ? count : 30,
    frames: Number.isFinite(frames) && frames > 0 ? frames : 240,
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

/** 等场景就绪（用 rAF 轮询，避免往场景里塞回调 —— 场景不许为 spike 加钩子）。 */
function waitFor<T>(produce: () => T | null): Promise<T> {
  return new Promise((resolve) => {
    const check = (): void => {
      const value = produce();
      if (value !== null) {
        resolve(value);
        return;
      }
      requestAnimationFrame(check);
    };
    check();
  });
}

/**
 * 把 Phaser 的 WebGL 画布抓成一张 **2D** 画布（拼图/采样都在 2D 画布上做）。
 *
 * why 要这一步：`canvas.getContext('2d')` 对一块已经有 WebGL 上下文的画布返回 null
 *   （一块画布只能有一种上下文）⇒ 不能直接拿 Phaser 画布取像素。
 *   改走 `gl.readPixels` 读帧缓冲，自己按行翻转（WebGL 原点在左下、2D 原点在左上）。
 *   前提：游戏配置开了 `render.preserveDrawingBuffer`（否则帧缓冲在合成后即被清空）。
 */
function snapshotCanvas(game: Phaser.Game): HTMLCanvasElement {
  const renderer = game.renderer;
  const gl = (renderer as unknown as { gl?: WebGLRenderingContext }).gl;
  if (!gl) throw new Error('[spike] WebGL renderer expected for canvas snapshot');
  const width = game.canvas.width;
  const height = game.canvas.height;
  const buffer = new Uint8Array(width * height * 4);
  gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, buffer);
  const out = document.createElement('canvas');
  out.width = width;
  out.height = height;
  const ctx = out.getContext('2d');
  if (!ctx) throw new Error('[spike] canvas 2d context unavailable');
  const image = ctx.createImageData(width, height);
  for (let y = 0; y < height; y += 1) {
    const src = (height - 1 - y) * width * 4;
    image.data.set(buffer.subarray(src, src + width * 4), y * width * 4);
  }
  ctx.putImageData(image, 0, 0);
  return out;
}

function makeCanvas(width: number, height: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

async function main(): Promise<void> {
  const query = readQuery();
  const { library, tree } = await buildSpikeAssets();

  const host = document.getElementById('phaser-host');
  if (!host) throw new Error('[spike] #phaser-host missing');

  const game = new Phaser.Game({
    type: Phaser.AUTO,
    parent: host,
    width: query.mode === 'ab' ? 960 : 1280,
    height: query.mode === 'ab' ? 720 : 760,
    // ★ 透明背景：拼图/采样要按「非透明像素」裁内容包围盒；
    //   Phaser 的 backgroundColor 不接受 8 位 hex 的 alpha（会退化成不透明黑）⇒ 用 transparent。
    transparent: true,
    pixelArt: true,
    // ★ 只有 ab 模式需要读像素（拼图/采样）⇒ WebGL 下必须 preserveDrawingBuffer；
    //   perf 模式不开（开了会改写帧耗时口径）。
    render: { preserveDrawingBuffer: query.mode === 'ab' },
    scale: { mode: Phaser.Scale.NONE },
    banner: false,
    scene: [],
  });

  const sceneData: SpikeSceneData = {
    assets: { library, tree },
    mode: query.mode,
    count: query.count,
    scale: SCALE,
    yaw: YAW,
    squash: SQUASH,
  };

  const createStart = performance.now();

  // ★ perf 模式的内存口径：先让 Phaser 的启动垃圾沉掉，再测「基线堆」，
  //   然后才起场景（场景起完再测一次）⇒ 差值 = 场景与 N 个堆的真实增量。
  //   （否则「起场景前」那一测会把启动垃圾算进去，GC 一跑就变成负数 —— 量出来的是噪声。）
  let heapBefore: number | null = null;
  let startScene: (() => void) | null = null;
  game.events.once(Phaser.Core.Events.READY, () => {
    startScene = () => game.scene.add(SPIKE_SCENE_KEY, SpikePhaserScene, true, sceneData);
    if (query.mode === 'perf') {
      void (async () => {
        for (let i = 0; i < 5; i += 1) await new Promise((r) => requestAnimationFrame(() => r(null)));
        collectGarbage();
        await new Promise((r) => setTimeout(r, 120));
        collectGarbage();
        heapBefore = heapUsed();
        startScene();
      })();
    } else {
      startScene();
    }
  });

  const scene = await waitFor<SpikePhaserScene>(() => {
    const s = game.scene.getScene(SPIKE_SCENE_KEY) as SpikePhaserScene | null;
    if (!s) return null;
    if (query.mode === 'ab' && s.stacks.size < 3) return null;
    if (query.mode === 'perf' && s.stacks.size < query.count) return null;
    return s;
  });

  const createMs = performance.now() - createStart;
  const rendererType = game.renderer.type === Phaser.WEBGL ? 'WEBGL' : 'CANVAS';

  if (query.mode === 'perf') {
    await runPerf(game, scene, query, rendererType, createMs, heapBefore);
    return;
  }

  await runAb(game, scene, library, tree, rendererType, createMs);
}

/** A/B 模式：core 侧出图 + 拼图 + 采样，产物挂到 window.__spike。 */
async function runAb(
  game: Phaser.Game,
  scene: SpikePhaserScene,
  library: SpikeStripAsset,
  tree: SpikeStripAsset,
  rendererType: string,
  createMs: number,
): Promise<void> {
  const coreHost = document.getElementById('core-host');
  if (!coreHost) throw new Error('[spike] #core-host missing');

  const coreLibraryNoOutline = makeCanvas(320, 320);
  const coreLibraryOutline = makeCanvas(320, 320);
  const coreLibraryDimetric = makeCanvas(320, 320);
  const coreTreeDimetric = makeCanvas(320, 320);

  renderCoreToCanvas(library.decoded, coreLibraryNoOutline, {
    yaw: YAW, pitch: 0, scale: SCALE, squash: SQUASH, spacing: 1, outline: false, shadow: false,
  });
  renderCoreToCanvas(library.decoded, coreLibraryOutline, {
    yaw: YAW, pitch: 0, scale: SCALE, squash: SQUASH, spacing: 1, outline: true, shadow: false,
  });
  renderCoreToCanvas(library.decoded, coreLibraryDimetric, {
    yaw: YAW, pitch: 0.6, scale: SCALE, squash: SQUASH, spacing: 1, outline: true, shadow: true,
  });
  renderCoreToCanvas(tree.decoded, coreTreeDimetric, {
    yaw: YAW, pitch: 0.6, scale: SCALE, squash: SQUASH, spacing: 1, outline: true, shadow: false,
  });

  for (const canvas of [coreLibraryNoOutline, coreLibraryOutline, coreLibraryDimetric, coreTreeDimetric]) {
    canvas.classList.add('core-panel');
    coreHost.appendChild(canvas);
  }


  /** 适配器侧三个堆的切带（按落位切，cropToContent 会再收到内容包围盒）。 */
  const band = (index: number): { x: number; y: number; w: number; h: number } => {
    const p = SPIKE_AB_PLACEMENTS[index];
    return { x: p.x - 120, y: p.y - 260, w: 240, h: 300 };
  };

  const api = {
    info: () => ({
      rendererType,
      createMs,
      phaserCanvas: { width: game.canvas.width, height: game.canvas.height },
      assets: {
        library: {
          frames: library.slices,
          frameWidth: library.frameWidth,
          frameHeight: library.frameHeight,
          pngBytes: library.pngBytes.byteLength,
          decodedVoxels: library.decoded.occCount,
          sourceVoxels: library.source.occCount,
        },
        tree: {
          frames: tree.slices,
          frameWidth: tree.frameWidth,
          frameHeight: tree.frameHeight,
          pngBytes: tree.pngBytes.byteLength,
          decodedVoxels: tree.decoded.occCount,
          sourceVoxels: tree.source.occCount,
          crownStartZ: tree.crownStartZ,
        },
      },
      stacks: [...scene.stacks.keys()],
    }),
    outlineComposite: (): string => composePanels([
      {
        title: 'A · adapter (Phaser 3.90, ply2d SpriteStack)',
        note: 'spacing=1 squash=0.68 yaw=45° · 无 outline · 无光照',
        canvas: snapshotCanvas(game),
        region: band(0),
      },
      {
        title: 'B1 · core renderer (outline OFF)',
        note: 'pitch=0 yaw=45° squash=0.68 · 有光照 · 无描边',
        canvas: coreLibraryNoOutline,
      },
      {
        title: 'B2 · core renderer (outline ON)',
        note: '同 B1，仅多一层 applyOutlines',
        canvas: coreLibraryOutline,
      },
      {
        title: 'B3 · core renderer (dimetric)',
        note: 'pitch=0.6 · §三十七 的 45° 轴测参考（适配器无 pitch，够不着）',
        canvas: coreLibraryDimetric,
      },
    ], { cellWidth: 360, cellHeight: 300, titleHeight: 44, background: '#0f131b' }),

    silhouetteComposite: (): string => composePanels([
      {
        title: 'A · adapter tree (normal)',
        note: '树冠 = 叶色三档 + heightShade',
        canvas: snapshotCanvas(game),
        region: band(1),
      },
      {
        title: 'B · adapter tree (setTintFill 剪影)',
        note: '树冠层 setTintFill(#142c15)，树干不动',
        canvas: snapshotCanvas(game),
        region: band(2),
      },
      {
        title: 'C · core renderer (dimetric, outline ON)',
        note: 'pitch=0.6 · 无剪影模式（core 没有 occlusion 模式）',
        canvas: coreTreeDimetric,
      },
    ], { cellWidth: 360, cellHeight: 300, titleHeight: 44, background: '#0f131b' }),

    /** 剪影的逐像素差（同一物体、同一像素坐标）。 */
    silhouetteDiff: (): SpikeDiffResult => {
      const normal = cropToContent(snapshotCanvas(game), band(1));
      const silhouette = cropToContent(snapshotCanvas(game), band(2));
      return diffCanvases(normal.canvas, silhouette.canvas);
    },

    /** 描边的像素贡献：core outline ON vs OFF 的逐像素差（隔离「描边」这一个变量）。 */
    outlineDiff: (): SpikeDiffResult =>
      diffCanvases(coreLibraryNoOutline, coreLibraryOutline),

    /** 适配器 duck-typed 接口 vs Phaser 3.90 实际 API 的运行时核对表。 */
    interfaceProbe: (): unknown => {
      const probeScene = game.scene.getScene(SPIKE_SCENE_KEY) as SpikePhaserScene;
      const container = probeScene.children?.list[0] as Phaser.GameObjects.Container | undefined;
      // 适配器把 image 放在每层的 pivot 容器里（容器 → pivot → image），故要下钻一层。
      const pivot = container?.list?.find(
        (c) => c instanceof Phaser.GameObjects.Container,
      ) as Phaser.GameObjects.Container | undefined;
      const image = pivot?.list?.find((c) => c instanceof Phaser.GameObjects.Image) as
        | Phaser.GameObjects.Image
        | undefined;
      const checks = [
        { api: 'scene.add.container(x, y)', owner: 'Phaser.GameObjects.GameObjectFactory', found: typeof probeScene.add.container === 'function' },
        { api: 'scene.add.image(x, y, texture, frame)', owner: 'Phaser.GameObjects.GameObjectFactory', found: typeof probeScene.add.image === 'function' },
        { api: 'Container#add(child)', owner: 'Phaser.GameObjects.Container', found: typeof container?.add === 'function' },
        { api: 'Container#addAt(child, index)', owner: 'Phaser.GameObjects.Container', found: typeof container?.addAt === 'function' },
        { api: 'Container#setScale(x, y)', owner: 'Phaser.GameObjects.Components.Transform', found: typeof container?.setScale === 'function' },
        { api: 'Container#setPosition(x, y)', owner: 'Phaser.GameObjects.Components.Transform', found: typeof container?.setPosition === 'function' },
        { api: 'Container#setDepth(value)', owner: 'Phaser.GameObjects.Components.Depth', found: typeof container?.setDepth === 'function' },
        { api: 'Container#setVisible(value)', owner: 'Phaser.GameObjects.Components.Visible', found: typeof container?.setVisible === 'function' },
        { api: 'Container#destroy(fromScene)', owner: 'Phaser.GameObjects.GameObject', found: typeof container?.destroy === 'function' },
        { api: 'Image#setRotation(radians)', owner: 'Phaser.GameObjects.Components.Transform', found: typeof image?.setRotation === 'function' },
        { api: 'Image#setTint(color)', owner: 'Phaser.GameObjects.Components.Tint', found: typeof image?.setTint === 'function' },
        { api: 'Image#setTintFill(color)', owner: 'Phaser.GameObjects.Components.Tint', found: typeof image?.setTintFill === 'function' },
        { api: 'Image#clearTint()', owner: 'Phaser.GameObjects.Components.Tint', found: typeof image?.clearTint === 'function' },
        { api: 'Image#setAlpha(value)', owner: 'Phaser.GameObjects.Components.Alpha', found: typeof image?.setAlpha === 'function' },
      ];
      return {
        phaserVersion: Phaser.VERSION,
        rendererType,
        checks,
        allFound: checks.every((c) => c.found),
        depthProbe: probeScene.depthProbe,
        layerCount: probeScene.stacks.get('adapter:library')?.layers.length ?? null,
        containerCount: container?.list?.length ?? null,
      };
    },

    /** 剪影两侧的像素采样点（同一坐标，两侧各采一次）。 */
    silhouetteSamples: (): unknown => {
      const normal = cropToContent(snapshotCanvas(game), band(1));
      const silhouette = cropToContent(snapshotCanvas(game), band(2));
      const points = [
        { x: Math.round(normal.canvas.width * 0.5), y: Math.round(normal.canvas.height * 0.18) },
        { x: Math.round(normal.canvas.width * 0.42), y: Math.round(normal.canvas.height * 0.28) },
        { x: Math.round(normal.canvas.width * 0.58), y: Math.round(normal.canvas.height * 0.3) },
        { x: Math.round(normal.canvas.width * 0.5), y: Math.round(normal.canvas.height * 0.42) },
        { x: Math.round(normal.canvas.width * 0.3), y: Math.round(normal.canvas.height * 0.35) },
        { x: Math.round(normal.canvas.width * 0.7), y: Math.round(normal.canvas.height * 0.35) },
      ];
      return {
        size: { width: normal.canvas.width, height: normal.canvas.height },
        points: points.map((p) => ({
          point: p,
          normal: samplePoints(normal.canvas, [p])[0],
          silhouette: samplePoints(silhouette.canvas, [p])[0],
        })),
      };
    },

    /** 两侧面板的整块区域统计（用于拼图报告里的「同一区域」均值）。 */
    regionStats: (): unknown => {
      const normal = cropToContent(snapshotCanvas(game), band(1));
      const silhouette = cropToContent(snapshotCanvas(game), band(2));
      const treeCore = cropToContent(coreTreeDimetric);
      const box = {
        x: Math.round(normal.canvas.width * 0.3),
        y: Math.round(normal.canvas.height * 0.1),
        w: Math.round(normal.canvas.width * 0.4),
        h: Math.round(normal.canvas.height * 0.35),
      };
      return {
        size: { width: normal.canvas.width, height: normal.canvas.height },
        box,
        normal: regionStats(normal.canvas, box),
        silhouette: regionStats(silhouette.canvas, box),
        coreDimetric: regionStats(treeCore.canvas, {
          x: Math.round(treeCore.canvas.width * 0.3),
          y: Math.round(treeCore.canvas.height * 0.1),
          w: Math.round(treeCore.canvas.width * 0.4),
          h: Math.round(treeCore.canvas.height * 0.35),
        }),
      };
    },

    /** 单面板原图（用于把原始截图也存进 ab/ 目录）。 */
    panels: (): Record<string, string> => {
      const snapshot = snapshotCanvas(game);
      const lib = cropToContent(snapshot, band(0));
      const treeN = cropToContent(snapshot, band(1));
      const treeS = cropToContent(snapshot, band(2));
      return {
        adapterLibrary: lib.canvas.toDataURL('image/png'),
        adapterTreeNormal: treeN.canvas.toDataURL('image/png'),
        adapterTreeSilhouette: treeS.canvas.toDataURL('image/png'),
        coreLibraryNoOutline: coreLibraryNoOutline.toDataURL('image/png'),
        coreLibraryOutline: coreLibraryOutline.toDataURL('image/png'),
        coreLibraryDimetric: coreLibraryDimetric.toDataURL('image/png'),
        coreTreeDimetric: coreTreeDimetric.toDataURL('image/png'),
      };
    },
  };

  (globalThis as unknown as { __spike: unknown }).__spike = api;
  // 把 game 句柄挂出来（spike 页面专用）：驱动脚本要读渲染器上下文属性做口径自证。
  (globalThis as unknown as { __spikeGame: unknown }).__spikeGame = game;
  document.body.dataset.spikeReady = '1';
}

/** perf 模式：帧耗时（渲染 + 同步）+ 内存。 */
async function runPerf(
  game: Phaser.Game,
  scene: SpikePhaserScene,
  query: SpikeQuery,
  rendererType: string,
  createMs: number,
  heapBefore: number | null,
): Promise<void> {
  const renderer = game.renderer;
  const gl = (renderer as unknown as { gl?: WebGLRenderingContext }).gl;
  const ctx2d = (renderer as unknown as { canvas?: HTMLCanvasElement }).canvas?.getContext('2d');

  const sync = (): void => {
    if (gl) {
      const px = new Uint8Array(4);
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
    } else if (ctx2d) {
      ctx2d.getImageData(0, 0, 1, 1);
    }
  };

  const frameTimes: number[] = [];
  let frameStart = 0;
  game.events.on(Phaser.Core.Events.PRE_RENDER, () => {
    frameStart = performance.now();
  });
  game.events.on(Phaser.Core.Events.POST_RENDER, () => {
    sync();
    frameTimes.push(performance.now() - frameStart);
  });

  const wallStart = performance.now();
  let rafCount = 0;
  const countRaf = (): void => {
    rafCount += 1;
    if (frameTimes.length < query.frames) requestAnimationFrame(countRaf);
  };
  requestAnimationFrame(countRaf);

  await waitFor(() => (frameTimes.length >= query.frames ? true : null));

  const wallMs = performance.now() - wallStart;
  const sorted = [...frameTimes].sort((a, b) => a - b);
  const sum = sorted.reduce((a, b) => a + b, 0);
  const avg = sum / sorted.length;
  const pct = (q: number): number => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
  const round = (n: number): number => Math.round(n * 1000) / 1000;

  collectGarbage();
  await new Promise((resolve) => setTimeout(resolve, 120));
  collectGarbage();
  const heapAfter = heapUsed();

  const result = {
    mode: 'perf',
    count: query.count,
    frames: sorted.length,
    rendererType,
    createMs: round(createMs),
    wallMs: round(wallMs),
    wallFps: round((sorted.length / wallMs) * 1000),
    rafFps: round((rafCount / wallMs) * 1000),
    frameMs: {
      avg: round(avg),
      p50: round(pct(0.5)),
      p95: round(pct(0.95)),
      max: round(sorted[sorted.length - 1]),
      min: round(sorted[0]),
    },
    unthrottledFps: round(1000 / avg),
    withinBudget66: pct(0.95) <= 66,
    memory: {
      heapBefore,
      heapAfter,
      heapDelta: heapBefore !== null && heapAfter !== null ? heapAfter - heapBefore : null,
      heapBeforeMB: heapBefore !== null ? round(heapBefore / 1048576) : null,
      heapAfterMB: heapAfter !== null ? round(heapAfter / 1048576) : null,
      heapDeltaMB:
        heapBefore !== null && heapAfter !== null ? round((heapAfter - heapBefore) / 1048576) : null,
    },
    displayObjects: {
      stacks: scene.stacks.size,
      // 每层 = 1 个 pivot 容器 + 1 张 image；影子副本同数 ⇒ 每层 4 个显示对象。
      perStack: 20 * 4,
      total: scene.stacks.size * 20 * 4,
    },
    phaserLoop: {
      actualFps: round(game.loop.actualFps),
      delta: round(game.loop.delta),
    },
  };

  (globalThis as unknown as { __spikePerf: unknown }).__spikePerf = result;
  document.body.dataset.spikeReady = '1';
}

void main().catch((err: unknown) => {
  const message = err instanceof Error ? err.message : String(err);
  document.body.dataset.spikeError = message;
  (globalThis as unknown as { __spikeError: string }).__spikeError = message;
  // eslint-disable-next-line no-console
  console.error('[spike]', err);
});

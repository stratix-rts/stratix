/**
 * 样例渲染器（植被与地面 tile 的**文件态**证据）：把样例配方渲染成 PNG 并写到
 * **worktree 之外**的目录（默认 /tmp/stratix-scenery-samples）。
 *
 * why 写 worktree 之外：G2 审计把「未跟踪文件」一并计入 ⇒ worktree 里不许留任何产物。
 *   本文件只往调用方给的目录写（默认 /tmp），不碰仓库。
 *
 * 用法（node 侧，直接跑）：
 *   npx tsx --tsconfig tsconfig.test.json \
 *     src/world/appearance/__tests__/helpers/scenery-sample-writer.ts [输出目录]
 *
 * 边界：
 *   1. 只做「渲染 + 落盘」—— 管线逻辑一律在 building-render-pipeline.ts（此处不重画）；
 *   2. PNG 编码走 building-sprite-png.ts（纯 TS，浏览器侧同一份实现）；
 *   3. 不写仓库内任何路径（输出目录必须绝对路径且不在 worktree 内，由调用方保证）。
 *   4. 额外产物「4 倍最近邻放大图」—— 人检剪影用（清单 §3 是人眼项，
 *      1:1 看不清轮廓；放大走**最近邻**复制，不做插值，插值会把硬边糊掉）。
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';

import { renderBuildingSprite } from '../../building-render-pipeline';
import { encodeBuildingSpritePng } from '../../building-sprite-png';
import type { BuildingSpriteRequest } from '../../building-render-pipeline';
import { SCENERY_SAMPLE_RECIPES } from './scenery-sample-recipes';

/** 样例渲染参数（每条配方各自的昼夜环境色）。 */
interface SampleRender {
  /** 样例配方 id。 */
  readonly recipeId: string;
  /** 落盘文件后缀。 */
  readonly fileSuffix: string;
  /** 渲染请求（缺省配方）。 */
  readonly request: Omit<BuildingSpriteRequest, 'recipe'>;
}

/** 样例渲染清单（5 条：园地 / 草甸 / 石板路 / 土路 / 水岸）。 */
export const SCENERY_SAMPLE_RENDERS: readonly SampleRender[] = Object.freeze([
  {
    recipeId: 'sample-scenery-park',
    fileSuffix: 'day',
    request: { mode: 'day' },
  },
  {
    recipeId: 'sample-scenery-meadow',
    fileSuffix: 'day',
    request: { mode: 'day' },
  },
  {
    recipeId: 'sample-scenery-stone-lane',
    fileSuffix: 'day',
    request: { mode: 'day' },
  },
  {
    recipeId: 'sample-scenery-dirt-path',
    fileSuffix: 'day',
    request: { mode: 'day' },
  },
  {
    recipeId: 'sample-scenery-shore',
    fileSuffix: 'day',
    request: { mode: 'day' },
  },
]);

/** 内容区边长（px）—— 地面铺陈 48×48 在 128×128 画布里的那块。 */
const CONTENT_PX = 48;

/** 放大倍率（最近邻复制）。 */
const ZOOM = 4;

/**
 * 渲染样例并落盘。
 *
 * @param outDir 输出目录（绝对路径；默认 /tmp/stratix-scenery-samples）。
 * @returns 落盘清单（每条含绝对路径与产物键）。
 */
export function writeScenerySamples(
  outDir: string = '/tmp/stratix-scenery-samples'
): SampleWritten[] {
  const target = resolve(outDir);
  if (!isAbsolute(target)) {
    throw new Error(`[scenery-samples] 输出目录必须是绝对路径："${outDir}"`);
  }
  mkdirSync(target, { recursive: true });

  const written: SampleWritten[] = [];
  for (const sample of SCENERY_SAMPLE_RENDERS) {
    const recipe = SCENERY_SAMPLE_RECIPES.find((entry) => entry.id === sample.recipeId);
    if (!recipe) {
      throw new Error(`[scenery-samples] 样例配方不存在："${sample.recipeId}"`);
    }
    const render = renderBuildingSprite({ ...sample.request, recipe });
    if (!render.ok) {
      throw new Error(
        `[scenery-samples] 样例渲染被拒："${sample.recipeId}" → ${render.reasons.join('；')}`
      );
    }
    const png = encodeBuildingSpritePng(
      render.artifact.width,
      render.artifact.height,
      render.artifact.pixels
    );
    const path = join(target, `${sample.recipeId}-${sample.fileSuffix}.png`);
    writeFileSync(path, png);

    // 4 倍最近邻放大图（人检剪影用；裁内容区，不放大空白）。
    const zoomed = zoomNearest(render.artifact.pixels, render.artifact.width, render.artifact.height);
    const zoomPath = join(target, `${sample.recipeId}-${sample.fileSuffix}-zoom${ZOOM}.png`);
    writeFileSync(
      zoomPath,
      encodeBuildingSpritePng(zoomed.width, zoomed.height, zoomed.pixels)
    );

    written.push({
      path,
      zoomPath,
      recipeId: sample.recipeId,
      version: recipe.version,
      key: render.artifact.key,
      bytes: png.length,
    });
  }
  return written;
}

/**
 * 裁内容区并按最近邻放大（不插值 —— 插值会把像素硬边糊掉，违纪律五）。
 *
 * @param pixels 源像素（行优先 RGBA8）。
 * @param width 源宽。
 * @param height 源高。
 */
function zoomNearest(
  pixels: Uint8Array,
  width: number,
  height: number
): { width: number; height: number; pixels: Uint8Array } {
  const origin = Math.floor((width - CONTENT_PX) / 2);
  const outWidth = CONTENT_PX * ZOOM;
  const outHeight = CONTENT_PX * ZOOM;
  const out = new Uint8Array(outWidth * outHeight * 4);
  for (let y = 0; y < outHeight; y += 1) {
    const sourceY = origin + Math.floor(y / ZOOM);
    for (let x = 0; x < outWidth; x += 1) {
      const sourceX = origin + Math.floor(x / ZOOM);
      const source = (sourceY * width + sourceX) * 4;
      const target = (y * outWidth + x) * 4;
      out[target] = pixels[source]!;
      out[target + 1] = pixels[source + 1]!;
      out[target + 2] = pixels[source + 2]!;
      out[target + 3] = pixels[source + 3]!;
    }
  }
  return { width: outWidth, height: outHeight, pixels: out };
}

/** 一条落盘记录。 */
export interface SampleWritten {
  /** 原尺寸 PNG 的绝对路径。 */
  readonly path: string;
  /** 4 倍最近邻放大图的绝对路径。 */
  readonly zoomPath: string;
  /** 配方 id。 */
  readonly recipeId: string;
  /** 配方版本。 */
  readonly version: string;
  /** 产物键。 */
  readonly key: string;
  /** PNG 字节数。 */
  readonly bytes: number;
}

/* 直接运行时：渲染并打印落盘清单。 */
if (typeof require !== 'undefined' && typeof module !== 'undefined' && require.main === module) {
  const dir = process.argv[2] ?? '/tmp/stratix-scenery-samples';
  const written = writeScenerySamples(dir);
  for (const entry of written) {
    process.stdout.write(`${entry.path}  ${entry.bytes}B  key=${entry.key}\n`);
    process.stdout.write(`${entry.zoomPath}  (4x 最近邻放大)\n`);
  }
}

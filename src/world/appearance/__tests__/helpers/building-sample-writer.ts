/**
 * 样例渲染器（D8 的**文件态**证据）：把样例配方渲染成 PNG 并写到 **worktree 之外**的目录。
 *
 * why 写 worktree 之外：G2 审计把「未跟踪文件」一并计入 ⇒ worktree 里不许留任何产物。
 *   本文件只往调用方给的目录写（默认 /tmp/d8-samples），不碰仓库。
 *
 * 用法（node 侧，直接跑）：
 *   npx tsx src/world/appearance/__tests__/helpers/building-sample-writer.ts [输出目录]
 *
 * 边界：
 *   1. 只做「渲染 + 落盘」—— 管线逻辑一律在 building-render-pipeline.ts（此处不重画）；
 *   2. PNG 编码走 building-sprite-png.ts（纯 TS，浏览器侧同一份实现）——
 *      不引 node:zlib，样例字节与浏览器落盘字节一致；
 *   3. 不写仓库内任何路径（输出目录必须绝对路径且不在 worktree 内，由调用方保证）。
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';

import { renderBuildingSprite } from '../../building-render-pipeline';
import { encodeBuildingSpritePng } from '../../building-sprite-png';
import type { BuildingSpriteRequest } from '../../building-render-pipeline';
import { BUILDING_SAMPLE_RECIPES } from './building-sample-recipes';

/** 样例渲染参数（每条配方各自的态 / 昼夜 / 窗光）。 */
interface SampleRender {
  readonly recipeId: string;
  readonly fileSuffix: string;
  readonly request: Omit<BuildingSpriteRequest, 'recipe'>;
}

/** 样例渲染清单（≥3 条；覆盖三种形制与两种版本）。 */
export const BUILDING_SAMPLE_RENDERS: readonly SampleRender[] = Object.freeze([
  {
    recipeId: 'sample-library-tower',
    fileSuffix: 'complete-day',
    request: {
      state: 'complete',
      mode: 'day',
      windowLights: ['progress', 'success', 'danger', 'cancelled'],
      litWindows: 4,
      ownLight: 'success',
    },
  },
  {
    recipeId: 'sample-workshop-hall',
    fileSuffix: 'complete-day',
    request: {
      state: 'complete',
      mode: 'day',
      windowLights: ['progress', 'progress', 'success'],
      litWindows: 3,
      ownLight: 'progress',
    },
  },
  {
    recipeId: 'sample-laboratory-annex',
    fileSuffix: 'complete-day',
    request: {
      state: 'complete',
      mode: 'day',
      windowLights: ['success'],
      litWindows: 1,
      ownLight: 'success',
    },
  },
  {
    recipeId: 'sample-studio-landmark',
    fileSuffix: 'construction-night',
    request: {
      state: 'construction',
      mode: 'night',
      windowLights: ['progress', 'cancelled'],
      litWindows: 1,
      ownLight: 'progress',
    },
  },
]);

/**
 * 渲染样例并落盘。
 *
 * @param outDir 输出目录（绝对路径；默认 /tmp/d8-samples）。
 * @returns 落盘清单（每条含绝对路径与产物键）。
 */
export function writeBuildingSamples(outDir: string = '/tmp/d8-samples'): SampleWritten[] {
  const target = resolve(outDir);
  if (!isAbsolute(target)) {
    throw new Error(`[building-samples] 输出目录必须是绝对路径："${outDir}"`);
  }
  mkdirSync(target, { recursive: true });

  const written: SampleWritten[] = [];
  for (const sample of BUILDING_SAMPLE_RENDERS) {
    const recipe = BUILDING_SAMPLE_RECIPES.find((entry) => entry.id === sample.recipeId);
    if (!recipe) {
      throw new Error(`[building-samples] 样例配方不存在："${sample.recipeId}"`);
    }
    const render = renderBuildingSprite({ ...sample.request, recipe });
    if (!render.ok) {
      throw new Error(`[building-samples] 样例渲染被拒："${sample.recipeId}" → ${render.reasons.join('；')}`);
    }
    const png = encodeBuildingSpritePng(
      render.artifact.width,
      render.artifact.height,
      render.artifact.pixels
    );
    const path = join(target, `${sample.recipeId}-${sample.fileSuffix}.png`);
    writeFileSync(path, png);
    written.push({
      path,
      recipeId: sample.recipeId,
      version: recipe.version,
      key: render.artifact.key,
      bytes: png.length,
    });
  }
  return written;
}

/** 一条落盘记录。 */
export interface SampleWritten {
  /** PNG 的绝对路径。 */
  readonly path: string;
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
  const dir = process.argv[2] ?? '/tmp/d8-samples';
  const written = writeBuildingSamples(dir);
  for (const entry of written) {
    process.stdout.write(`${entry.path}  ${entry.bytes}B  key=${entry.key}\n`);
  }
}

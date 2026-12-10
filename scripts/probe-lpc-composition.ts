/**
 * 探针：**真素材 × 真合成器** —— 合成一个真实品牌角色，并把结果落成 PNG 证据。
 *
 * 用法（先装素材）：
 *   bash scripts/setup-lpc-assets.sh
 *   npx tsx scripts/probe-lpc-composition.ts [--kind claude-code] [--out reports/weak-model]
 *
 * why 需要它（可执行探针，不是单测）：
 *   单测给的是**断言**（通过/失败）；这个探针给的是**产物 + 事实** ——
 *   合成出来的那张精灵表（PNG）、每一层来自哪个文件、署名是谁、
 *   walk 动画每帧多少像素、合成花了多久。父会话要复核「素材真的亮了」时，
 *   跑一条命令就能拿到可看的证据，而不是只能读日志。
 *
 * 口径（诚实说明）：
 *   node 侧跑的是**真注册表 + 真合成器 + 真 PNG**（逐像素解码 + 真 alpha 合成），
 *   但**不是浏览器**（无 GPU / 无色彩管理）—— 验证的是素材供给链与合成逻辑，不是渲染管线。
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs';
import { join, resolve } from 'path';

import { CharacterComposer } from '../src/world/appearance/character-composer';
import { PartRegistry } from '../src/world/appearance/part-registry';
import { getBrandPreset } from '../src/world/appearance/brand-presets';
import { ANIMATION_OFFSETS, FRAME_SIZE, SHEET_WIDTH } from '../src/world/appearance/constants';

import {
  createNodeCanvas,
  createNodeImageFactory,
  spriteUrlToFile,
} from './lib/lpc-node-canvas';

const PROJECT_ROOT = resolve(__dirname, '..');
const ASSETS_ROOT = join(PROJECT_ROOT, 'assets');
const METADATA_PATH = join(ASSETS_ROOT, 'spritesheets', 'item-metadata.json');
/** 运行时素材根 URL（与 constants.ts 的 SPRITESHEET_BASE_PATH 同口径）。 */
const BASE_PATH = '/spritesheets';

function readArg(name: string, fallback: string): string {
  const index = process.argv.indexOf(`--${name}`);
  if (index >= 0 && index + 1 < process.argv.length) return process.argv[index + 1];
  return fallback;
}

/** 磁盘版 fetch（只服务元数据；其余 URL 404 —— 与静态服务同口径）。 */
function createDiskFetch(): (url: string) => Promise<{
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}> {
  return async (url: string) => {
    if (url === `${BASE_PATH}/item-metadata.json`) {
      const content = readFileSync(METADATA_PATH, 'utf-8');
      return { ok: true, status: 200, json: async () => JSON.parse(content) };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };
}

/** 裁一块像素（RGBA8，行优先）。 */
function crop(
  pixels: Uint8ClampedArray,
  sourceWidth: number,
  x: number,
  y: number,
  width: number,
  height: number
): Uint8Array {
  const out = new Uint8Array(width * height * 4);
  for (let row = 0; row < height; row += 1) {
    for (let col = 0; col < width; col += 1) {
      const from = ((y + row) * sourceWidth + (x + col)) * 4;
      const to = (row * width + col) * 4;
      out[to] = pixels[from] ?? 0;
      out[to + 1] = pixels[from + 1] ?? 0;
      out[to + 2] = pixels[from + 2] ?? 0;
      out[to + 3] = pixels[from + 3] ?? 0;
    }
  }
  return out;
}

async function main(): Promise<void> {
  if (!existsSync(METADATA_PATH)) {
    console.error(
      `[probe] 找不到真素材元数据：${METADATA_PATH}\n` +
        '   先跑：bash scripts/setup-lpc-assets.sh',
    );
    process.exit(1);
  }

  const kind = readArg('kind', 'claude-code');
  const outDir = resolve(PROJECT_ROOT, readArg('out', 'reports/weak-model'));

  const registry = new PartRegistry({ basePath: BASE_PATH, fetchImpl: createDiskFetch() });
  await registry.loadMetadata();
  console.log(`[probe] 元数据条目：${registry.size}`);

  const appearance = getBrandPreset(kind);
  const selections = registry.resolveSelections(appearance);
  console.log(`[probe] 品牌预设 ${kind}（体型 ${appearance.bodyType}）解析出 ${Object.keys(selections).length} 个部位`);

  const images = createNodeImageFactory({ assetsRoot: ASSETS_ROOT, basePath: BASE_PATH });
  const canvas = createNodeCanvas();
  const composer = new CharacterComposer({
    registry,
    createCanvas: () => canvas.canvas,
    createImage: images.createImage,
  });

  const startedAt = Date.now();
  const result = await composer.composeCharacter(selections, {
    bodyType: appearance.bodyType,
    animations: ['walk'],
  });
  const elapsedMs = Date.now() - startedAt;

  console.log(`[probe] 合成层（z 序）：`);
  for (const part of result.parts) {
    const file = spriteUrlToFile(ASSETS_ROOT, BASE_PATH, part.spritePath);
    console.log(
      `  z=${String(part.zPos).padStart(3)}  ${part.itemId.padEnd(34)} ${part.spritePath}` +
        `  ${existsSync(file) ? '✔ 文件在位' : '✘ 文件缺失'}`,
    );
  }
  console.log(
    `[probe] 真缺件：${result.failedParts?.length ?? 0}；合法缺失：${result.missingParts?.length ?? 0}`,
  );
  console.log(`[probe] 取图成功 ${images.loaded.length} 张 / 失败 ${images.failed.length} 张`);

  console.log(`[probe] 署名（作者 / 许可）：`);
  for (const credit of result.credits) {
    console.log(`  ${credit.authors.join('、')} —— ${credit.licenses.join(' / ')}`);
  }

  // walk 动画：每帧的非透明像素数（相邻帧不同 ⇒ 动画在动）。
  const walkY = ANIMATION_OFFSETS.walk;
  const frameCounts: number[] = [];
  for (let frame = 0; frame < 9; frame += 1) {
    const pixels = crop(canvas.pixels, SHEET_WIDTH, frame * FRAME_SIZE, walkY, FRAME_SIZE, FRAME_SIZE * 4);
    let opaque = 0;
    for (let i = 3; i < pixels.length; i += 4) if ((pixels[i] ?? 0) > 0) opaque += 1;
    frameCounts.push(opaque);
  }
  console.log(`[probe] walk 各帧非透明像素数：${frameCounts.join(' / ')}`);

  // 落 PNG 证据（用仓内 vendor/pixelfx 的 encodePNG —— 不引新依赖）。
  const { encodePNG } = await import('../vendor/pixelfx/tools/lib/png.mjs');
  mkdirSync(outDir, { recursive: true });

  const strip = crop(canvas.pixels, SHEET_WIDTH, 0, walkY, SHEET_WIDTH, FRAME_SIZE * 4);
  const stripPath = join(outDir, `task-213-composed-walk-${kind}.png`);
  writeFileSync(stripPath, encodePNG(SHEET_WIDTH, FRAME_SIZE * 4, strip));

  const frame = crop(canvas.pixels, SHEET_WIDTH, 0, walkY + FRAME_SIZE * 2, FRAME_SIZE, FRAME_SIZE);
  const framePath = join(outDir, `task-213-composed-frame-${kind}.png`);
  writeFileSync(framePath, encodePNG(FRAME_SIZE, FRAME_SIZE, frame));

  console.log(`[probe] 合成耗时 ${elapsedMs}ms`);
  console.log(`[probe] 证据图：${stripPath}`);
  console.log(`[probe] 证据图：${framePath}`);
}

main().catch((error) => {
  console.error('[probe] 失败：', error);
  process.exit(1);
});

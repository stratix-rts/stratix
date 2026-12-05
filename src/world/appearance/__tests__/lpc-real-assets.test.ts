/**
 * 单测：**真素材 × 真合成器** —— 素材装上之后，运行时那条路真的能出角色吗？（@since task_213）
 *
 * ★ 与其它 appearance 单测的差别：
 *   其它单测用**仓内夹具**（小元数据 + 假图片）验「合成逻辑对不对」；
 *   本单测用**磁盘上的真 LPC PNG** + **真元数据** + **真注册表 + 真合成器**验
 *   「素材供应链接上了没有」——
 *     · 元数据能不能被运行时加载（条目数、字段形状）；
 *     · 品牌预设拼出的 URL 对应的文件**真的存在**（路径约定没断）；
 *     · 合出来的画布里**真有像素**，且 walk 动画的相邻帧**真的不一样**（动画在动）；
 *     · 署名带出来的是**上游真实的作者与许可**（不是编的、也不是统统 CC0）。
 *
 * ★ 缺素材时的口径（不许装作测过了）：
 *   素材不在仓内（.gitignore 排除，1.4G）⇒ 显式 skip，并说明跑哪个脚本能装上。
 *   但**本 worktree 实测时装了真素材** ⇒ 这套用例**不得 skip**（skip 会在报告里显式标出）。
 */

import { existsSync } from 'fs';
import { join } from 'path';

import { CharacterComposer } from '../character-composer';
import { PartRegistry } from '../part-registry';
import { BRAND_PRESETS, getBrandPreset } from '../brand-presets';
import { ANIMATION_OFFSETS, FRAME_SIZE } from '../constants';
import { DETECTABLE_AGENT_KINDS } from '../../../core/types';

import {
  createNodeCanvas,
  createNodeImageFactory,
  spriteUrlToFile,
} from '../../../../scripts/lib/lpc-node-canvas';

/** 仓根（tests 在 src/world/appearance/__tests__ 下）。 */
const REPO_ROOT = join(__dirname, '../../../..');
/** 素材根目录（vite `publicDir: 'assets'` ⇒ 站点根下的 /spritesheets 就是它）。 */
const ASSETS_ROOT = join(REPO_ROOT, 'assets');
/** 运行时真正会请求的元数据路径。 */
const METADATA_PATH = join(ASSETS_ROOT, 'spritesheets', 'item-metadata.json');
/** 真素材是否已安装。 */
const HAS_REAL_ASSETS = existsSync(METADATA_PATH);

/** 运行时素材根 URL（与 src/world/appearance/constants.ts 的 SPRITESHEET_BASE_PATH 同口径）。 */
const BASE_PATH = '/spritesheets';

/** 磁盘版的 fetch（只服务元数据；其余 URL 一律 404 —— 与静态服务同口径）。 */
function createDiskFetch(): (url: string) => Promise<{
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}> {
  return async (url: string) => {
    if (url === `${BASE_PATH}/item-metadata.json`) {
      const content = await import('fs').then((fs) => fs.readFileSync(METADATA_PATH, 'utf-8'));
      return { ok: true, status: 200, json: async () => JSON.parse(content) };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };
}

/** 造一套「真注册表 + 真合成器 + node 侧画布」。 */
async function createRealComposer(): Promise<{
  registry: PartRegistry;
  composer: CharacterComposer;
  canvas: ReturnType<typeof createNodeCanvas>;
  images: ReturnType<typeof createNodeImageFactory>;
}> {
  const registry = new PartRegistry({ basePath: BASE_PATH, fetchImpl: createDiskFetch() });
  await registry.loadMetadata();

  const images = createNodeImageFactory({ assetsRoot: ASSETS_ROOT, basePath: BASE_PATH });
  const canvas = createNodeCanvas();
  const composer = new CharacterComposer({
    registry,
    createCanvas: () => canvas.canvas,
    createImage: images.createImage,
  });

  return { registry, composer, canvas, images };
}

const describeReal = HAS_REAL_ASSETS ? describe : describe.skip;
const skipReason = HAS_REAL_ASSETS
  ? ''
  : '（素材未安装：跑 bash scripts/setup-lpc-assets.sh 装上真素材后再跑）';

describeReal(`真素材 × 真合成器 ${skipReason}`, () => {
  test('运行时元数据能被真注册表加载（条目齐全、字段形状对）', async () => {
    const { registry } = await createRealComposer();

    expect(registry.size).toBeGreaterThan(500);
    expect(registry.getPart('body')).not.toBeNull();
    expect(registry.getPart('eye_color')).not.toBeNull();
    expect(registry.getPart('hair_parted')).not.toBeNull();
    expect(registry.getPart('shadow')).not.toBeNull();

    const body = registry.getPart('body');
    expect(body?.required).toContain('male');
    expect(body?.variants).toContain('light');
    expect(body?.variants).toContain('amber');
    // 眼睛层的模板变量路径是运行时插值的关键（不插值必然 404）。
    expect(body === null ? '' : registry.getPart('eye_color')?.layers?.layer_1?.male).toBe(
      'eyes/human/${head}/${expression}/',
    );
  });

  test('claude-code 品牌预设：合成的每一层都对应磁盘上真实存在的文件', async () => {
    const { registry, composer, images } = await createRealComposer();

    const appearance = getBrandPreset('claude-code');
    const selections = registry.resolveSelections(appearance);
    expect(Object.keys(selections).length).toBeGreaterThanOrEqual(8);

    const result = await composer.composeCharacter(selections, {
      bodyType: appearance.bodyType,
      animations: ['walk'],
    });

    // 真素材在位 ⇒ 不该有真缺件；合法缺失也不该有（walk 是最全的动画）。
    expect(result.failedParts).toEqual([]);
    expect(result.missingParts).toEqual([]);

    expect(result.parts.length).toBeGreaterThanOrEqual(8);
    for (const part of result.parts) {
      const file = spriteUrlToFile(ASSETS_ROOT, BASE_PATH, part.spritePath);
      expect(existsSync(file)).toBe(true);
    }

    // 每层都真的被读到了（图片工厂按 URL 找到了文件）。
    expect(images.failed).toEqual([]);
    expect(images.loaded.length).toBe(result.parts.length);
  }, 30000);

  test('合出来的是真像素：walk 行有内容，且相邻帧真的在动', async () => {
    const { registry, composer, canvas } = await createRealComposer();

    const appearance = getBrandPreset('claude-code');
    const selections = registry.resolveSelections(appearance);
    await composer.composeCharacter(selections, {
      bodyType: appearance.bodyType,
      animations: ['walk'],
    });

    const walkY = ANIMATION_OFFSETS.walk;
    const walkRows = canvas.readPixels(0, walkY, FRAME_SIZE * 9, FRAME_SIZE * 4);

    // 非透明像素数（整行都有内容 ⇒ 合成真出了东西）。
    let opaque = 0;
    for (let i = 3; i < walkRows.length; i += 4) {
      if (walkRows[i] > 0) opaque += 1;
    }
    expect(opaque).toBeGreaterThan(500);

    // 相邻帧（每帧 64px 宽）必须**不一样** —— 不一样才说明 walk 动画在动。
    const framePixels = (frame: number): number => {
      let count = 0;
      const base = frame * FRAME_SIZE * 4;
      for (let row = 0; row < FRAME_SIZE * 4; row += 1) {
        for (let col = 0; col < FRAME_SIZE; col += 1) {
          const offset = base + (row * FRAME_SIZE + col) * 4;
          if (walkRows[offset + 3] > 0) count += 1;
        }
      }
      return count;
    };
    const frames = [1, 2, 3, 4, 5, 6, 7, 8].map(framePixels);
    expect(frames.every((count) => count > 0)).toBe(true);
    expect(new Set(frames).size).toBeGreaterThan(1);
  }, 30000);

  test('署名带出来的是上游真实的作者与许可（多种许可并存，不是统统 CC0）', async () => {
    const { registry, composer } = await createRealComposer();

    const appearance = getBrandPreset('claude-code');
    const selections = registry.resolveSelections(appearance);
    const result = await composer.composeCharacter(selections, {
      bodyType: appearance.bodyType,
      animations: ['walk'],
    });

    expect(result.credits.length).toBeGreaterThan(0);
    const licenses = new Set<string>();
    const authors = new Set<string>();
    for (const credit of result.credits) {
      expect(credit.authors.length).toBeGreaterThan(0);
      expect(credit.licenses.length).toBeGreaterThan(0);
      credit.authors.forEach((author) => authors.add(author));
      credit.licenses.forEach((license) => licenses.add(license));
    }

    // 上游现实：一件素材常同时挂多种许可（OGA-BY / CC-BY-SA / GPL …）。
    expect(licenses.size).toBeGreaterThan(1);
    // 关键红线：**不许把 LPC 素材统一写成 CC0**（上游有 GPL / CC-BY-SA / OGA-BY 等档位）。
    expect([...licenses].every((license) => license === 'CC0')).toBe(false);
    expect(authors.size).toBeGreaterThan(1);
  }, 30000);

  test('13 种品牌预设的每一层都能落到真实文件（素材覆盖度体检）', async () => {
    const { registry } = await createRealComposer();

    const missing: string[] = [];
    for (const kind of DETECTABLE_AGENT_KINDS) {
      const appearance = BRAND_PRESETS[kind];
      const selections = registry.resolveSelections(appearance);
      for (const [category, selection] of Object.entries(selections)) {
        const path = registry.buildSpritePath(
          selection.itemId,
          selection.variant,
          appearance.bodyType,
          'walk',
          1,
        );
        if (!path) {
          missing.push(`${kind}/${category}: 拼不出路径（${selection.itemId}）`);
          continue;
        }
        if (!existsSync(spriteUrlToFile(ASSETS_ROOT, BASE_PATH, path))) {
          missing.push(`${kind}/${category}: ${path}`);
        }
      }
    }

    expect(missing).toEqual([]);
  }, 30000);

  test('渲染预算：单次合成（真素材 + 真合成器）耗时在可接受区间内', async () => {
    const { registry, composer } = await createRealComposer();

    const appearance = getBrandPreset('claude-code');
    const selections = registry.resolveSelections(appearance);

    const startedAt = Date.now();
    await composer.composeCharacter(selections, {
      bodyType: appearance.bodyType,
      animations: ['walk'],
    });
    const elapsedMs = Date.now() - startedAt;

    console.log(`[lpc-real-assets] 单次合成耗时 ${elapsedMs}ms（node 侧，含 9 张 PNG 解码）`);
    // 上限给得宽松（这是**回归护栏**，不是性能承诺）：超过 5s 说明素材读取路径退化了。
    expect(elapsedMs).toBeLessThan(5000);
  }, 30000);
});

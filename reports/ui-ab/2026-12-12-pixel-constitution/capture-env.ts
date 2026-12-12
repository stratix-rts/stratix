/**
 * 文件职责：像素宪法 A/B 证据页的**共享环境**（素材注册表 / 合成器 / 单位形象源）。
 *
 * why 单开一个模块：Phaser 自己 new 场景（不能给构造器传参），
 *   而素材注册表必须**先加载完元数据**（1.4MB）才能合成角色 ——
 *   故把环境在页面入口里造好，再通过本模块递给场景。
 *
 * why 素材基址写死 '/spritesheets'：vite 的 publicDir 就是 assets/（见 vite.config.ts），
 *   dev server 把 assets/spritesheets 挂在站点根 —— 生产与 dev 同路径。
 *
 * 禁止事项：
 *   1. 被生产入口 import —— 本目录只配 capture.html；
 *   2. 在这里造业务数据 —— 场景与生产模块共用同一份相位规格。
 */

import { createUnitSpriteSource } from '../../../src/app/services/unit-sprite-source';
import { CharacterComposer } from '../../../src/world/appearance/character-composer';
import { PartRegistry } from '../../../src/world/appearance/part-registry';
import type { UnitSpriteSource } from '../../../src/world/objects/unit-sprite-source';

/** 证据页的共享环境。 */
export interface CaptureEnv {
  /** 素材注册表（元数据已加载）。 */
  readonly registry: PartRegistry;
  /** 合成器。 */
  readonly composer: CharacterComposer;
  /** 单位形象源（world 侧端口的实现 —— app 层绑定）。 */
  readonly spriteSource: UnitSpriteSource;
}

let env: CaptureEnv | null = null;

/**
 * 造环境：注册表 → 合成器 → 单位形象源。
 *
 * why 形象源走 app 层（createUnitSpriteSource）：world 层零 DOM，
 *   合成要 canvas / Image —— 绑定落在 app 层是本仓的铁律。
 */
export async function buildCaptureEnv(): Promise<CaptureEnv> {
  const registry = new PartRegistry({ basePath: '/spritesheets' });
  await registry.loadMetadata();
  const composer = new CharacterComposer({
    registry,
    createCanvas: () => document.createElement('canvas'),
    createImage: () => new Image(),
  });
  const spriteSource = createUnitSpriteSource({
    registry,
    composer,
    createCanvas: () => document.createElement('canvas'),
  });
  env = { registry, composer, spriteSource };
  return env;
}

/** 取环境（场景里用）。 */
export function getCaptureEnv(): CaptureEnv {
  if (!env) throw new Error('证据页环境还没造好（buildCaptureEnv 未跑）');
  return env;
}

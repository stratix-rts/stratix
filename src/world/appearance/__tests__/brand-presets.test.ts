/**
 * 单测：**品牌 agent 默认形象库**（src/world/appearance/brand-presets.ts）。
 *
 * 覆盖四件事：
 *   1. 全量性 —— DETECTABLE_AGENT_KINDS 的 13 种 kind 每个都有预设（漏一个 = 有 agent 掉兜底）；
 *   2. 有效性 —— 每个预设引用的 itemId + variant **逐一**存在于仓内最小素材元数据
 *      （真素材体积大且被 .gitignore 排除，不能依赖 dist/frontend 构建产物）；
 *   3. 可解析性 —— 预设经 PartRegistry.resolveSelections 逐类别**精确命中**
 *      （itemId 属于该类别、变体真实存在，不触发任何回落路径）；
 *   4. 确定性与体面 —— getBrandPreset 同输入同输出（无随机）、未知 kind 走中性兜底、
 *      全部素材避开"不体面"黑名单（伤口/轮椅/绷带/僵尸/骷髅/兽毛/独眼…）。
 *
 * 与其它 appearance 单测的区别：本测试除了纯函数规则，还用**独立维护的最小元数据**锁住
 *   预设里的具体 itemId / variant / category / bodyType，防手滑编造或改错选择。
 */

import {
  DETECTABLE_AGENT_KINDS,
  appearancePartItemId,
  appearancePartVariant,
  type CharacterAppearance,
} from '../../../core/types';
import { BRAND_PRESETS, COMMONER_FALLBACK_PRESET, getBrandPreset } from '../brand-presets';
import { PartRegistry } from '../part-registry';

/**
 * 品牌预设引用的最小素材清单（独立于 BRAND_PRESETS 维护）。
 * 只保留 PartRegistry 解析与这些断言需要的 typeName / required / variants；
 * 无文件 IO、无构建前置，预设改成清单外的 itemId 或 variant 会立即失败。
 */
function metadataPart(typeName: string, variants: readonly string[]) {
  return { typeName, required: ['male'], variants: [...variants] };
}

const MINIMAL_METADATA = {
  shadow: metadataPart('shadow', ['shadow']),
  body: metadataPart('body', ['light', 'amber', 'taupe']),
  heads_human_male: metadataPart('head', ['light', 'amber', 'taupe']),
  eye_color: metadataPart('eye_color', ['brown', 'blue', 'purple', 'orange', 'green']),
  head_ears_medium: metadataPart('ears', ['light', 'amber', 'taupe']),
  head_ears_elven: metadataPart('ears', ['amber']),
  head_nose_straight: metadataPart('nose', ['light', 'amber', 'taupe']),
  hair_parted: metadataPart('hair', ['chestnut']),
  hair_long_straight: metadataPart('hair', ['raven']),
  hair_spiked: metadataPart('hair', ['purple']),
  hair_shorthawk: metadataPart('hair', ['orange', 'blue']),
  hair_buzzcut: metadataPart('hair', ['ash']),
  hair_swoop: metadataPart('hair', ['blue']),
  hair_plain: metadataPart('hair', ['black', 'dark brown', 'gray', 'light brown', 'chestnut']),
  torso_clothes_longsleeve2_cardigan: metadataPart('clothes', ['orange', 'blue']),
  torso_clothes_longsleeve: metadataPart('clothes', ['navy', 'blue']),
  torso_clothes_tshirt: metadataPart('clothes', ['purple', 'gray']),
  torso_clothes_longsleeve_formal: metadataPart('clothes', ['white']),
  torso_armour_leather: metadataPart('armour', ['orange']),
  legs_pants: metadataPart('legs', ['tan', 'black', 'charcoal', 'navy', 'brown']),
  legs_pants2: metadataPart('legs', ['leather']),
  legs_formal: metadataPart('legs', ['gray']),
  feet_shoes_revised: metadataPart('shoes', ['brown', 'gray']),
  feet_shoes_basic: metadataPart('shoes', ['black', 'blue', 'brown']),
  feet_boots_basic: metadataPart('shoes', ['black', 'silver', 'blue']),
  feet_boots_revised: metadataPart('shoes', ['brown']),
};

// 解析成 PartRegistry 一次，全部断言复用（parseMetadata 是纯逻辑，不需要 fetch）。
const registry = new PartRegistry();
registry.parseMetadata(MINIMAL_METADATA);

/** 所有要校验的预设（品牌库 + 兜底）。 */
const ALL_PRESETS: ReadonlyArray<readonly [string, CharacterAppearance]> = [
  ...DETECTABLE_AGENT_KINDS.map((kind) => [kind, BRAND_PRESETS[kind]] as const),
  ['<fallback>', COMMONER_FALLBACK_PRESET] as const,
];

// ============================================================================
// 1. 全量性
// ============================================================================

describe('品牌预设库 · 全量性', () => {
  test('DETECTABLE_AGENT_KINDS 的每种 kind 都有具名预设', () => {
    expect(Object.keys(BRAND_PRESETS).sort()).toEqual([...DETECTABLE_AGENT_KINDS].sort());
  });

  test('T1 各家（claude-code/codex/opencode/kimi/openclaw/dsh）各有独立预设且互不相同', () => {
    const t1 = ['claude-code', 'codex', 'opencode', 'kimi', 'openclaw', 'dsh'] as const;
    const seen = new Set<string>();
    for (const kind of t1) {
      const preset = BRAND_PRESETS[kind];
      expect(preset).toBeDefined();
      const key = JSON.stringify(preset);
      expect(seen.has(key)).toBe(false); // T1 预设两两不同（品牌辨识度的底线）
      seen.add(key);
    }
  });

  /**
   * minimax（@since task_217_02_02 R2）：**没有**独立品牌形象。
   * why 单独钉住：MiniMax 认证被凭据挡住（auth/drivability = blocked），此时沿用既有中性
   *   平民形象是工程兜底；视觉设计只由强视觉模型产出，弱模型不得自创「暖橙瞳 + 蓝色侧刘海」
   *   之类的专属配色。断言用引用相等（toBe）而非深比较 —— 必须是**同一份**兜底常量，
   *   不是另造一份等值副本冒充独立设计。
   */
  test('minimax：复用既有 COMMONER_FALLBACK_PRESET，不冒充独立视觉设计', () => {
    expect(BRAND_PRESETS.minimax).toBe(COMMONER_FALLBACK_PRESET); // 同一份常量引用
    expect(getBrandPreset('minimax')).toBe(COMMONER_FALLBACK_PRESET);
    // 兜底里不出现 minimax 专属的「暖橙瞳 + 蓝色侧刘海」自创配色
    expect(appearancePartVariant(BRAND_PRESETS.minimax.parts.eyes)).toBe('brown');
    expect(appearancePartVariant(BRAND_PRESETS.minimax.parts.hair)).toBe('dark brown');
    expect(appearancePartItemId(BRAND_PRESETS.minimax.parts.hair)).toBe('hair_plain');
  });
});

// ============================================================================
// 2. 有效性（itemId + variant 真实存在 + 体型支持）
// ============================================================================

describe('品牌预设库 · 素材有效性（最小元数据）', () => {
  test.each(ALL_PRESETS)('%s：每个部位的 itemId 存在、variant 在其变体清单内、支持该体型', (_label, preset) => {
    expect(Object.keys(preset.parts).length).toBeGreaterThan(0);
    for (const [category, value] of Object.entries(preset.parts)) {
      expect(typeof value).toBe('object'); // 品牌预设一律是精确形态（带 itemId）
      const { variant, itemId } = value as { variant: string; itemId?: string };
      expect(itemId).toBeDefined();

      const meta = registry.getPart(itemId as string);
      expect(meta).not.toBeNull(); // itemId 必须真实存在
      expect(meta!.variants).toContain(variant); // variant 必须在该素材的变体清单里
      expect(meta!.required).toContain(preset.bodyType); // 该体型必须有图，否则画不出来
      expect(category).toBeTruthy();
    }
  });

  test.each(ALL_PRESETS)('%s：部位键都是已知代码类别', (_label, preset) => {
    for (const category of Object.keys(preset.parts)) {
      expect(registry.getPartsByCategory(category).length).toBeGreaterThan(0);
    }
  });
});

// ============================================================================
// 3. 可解析性（resolveSelections 精确命中，不触发回落）
// ============================================================================

describe('品牌预设库 · 渲染侧可解析', () => {
  test.each(ALL_PRESETS)('%s：resolveSelections 逐类别精确命中指定素材', (_label, preset) => {
    const selections = registry.resolveSelections(preset);
    expect(Object.keys(selections).length).toBe(Object.keys(preset.parts).length); // 一个都不许丢
    for (const [category, value] of Object.entries(preset.parts)) {
      const { variant, itemId } = value as { variant: string; itemId?: string };
      // 精确命中 = 解析结果与预设完全一致（没走"第一个命中项"顶替、也没换变体兜底）
      expect(selections[category]).toEqual({ itemId, variant });
    }
  });
});

// ============================================================================
// 4. 确定性与体面
// ============================================================================

describe('品牌预设库 · 兜底与体面', () => {
  test('getBrandPreset 对词表内 kind 返回品牌预设（与库内同一份数据）', () => {
    for (const kind of DETECTABLE_AGENT_KINDS) {
      expect(getBrandPreset(kind)).toBe(BRAND_PRESETS[kind]);
    }
  });

  test('未知 kind 走中性平民兜底，且确定性（重复调用同结果）', () => {
    const first = getBrandPreset('not-a-real-agent');
    expect(first).toBe(COMMONER_FALLBACK_PRESET);
    expect(getBrandPreset('another-unknown')).toBe(first); // 未知 kind 都同一份
    expect(getBrandPreset('not-a-real-agent')).toBe(first); // 无随机：同输入同输出
  });

  test('兜底不是空壳（有身体/头/衣裤鞋，能画出一个体面的人）', () => {
    const categories = Object.keys(COMMONER_FALLBACK_PRESET.parts);
    for (const must of ['body', 'head', 'hair', 'torso', 'legs', 'feet']) {
      expect(categories).toContain(must);
    }
  });

  test.each(ALL_PRESETS)('%s：不使用不体面素材（伤口/轮椅/绷带/僵尸/骷髅/兽毛/独眼…）', (_label, preset) => {
    const indecentToken = /wound|wheelchair|bandage|zombie|skeleton|cyclops|prosthesis|fur_|frankenstein|vampire/;
    for (const value of Object.values(preset.parts)) {
      const { variant, itemId } = value as { variant: string; itemId?: string };
      expect(`${itemId ?? ''}|${variant}`).not.toMatch(indecentToken);
    }
  });
});

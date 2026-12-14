/**
 * 守卫测试：**建筑合成器配方 schema + 校验器**。
 *   被测：src/world/appearance/building-recipe-schema.ts
 * 覆盖：合法配方通过并原样返回；五类坏配方逐类拒收且原因可读；同配方两次校验结果引用同一（确定性）。
 * 纪律：
 *   1. 只断言契约面（通过 / 拒收 / 原因可读 / 引用同一），不锁死内部实现细节；
 *   2. 不删不 skip 不放宽断言；
 *   3. 本模块是纯函数 —— 用例里不出现任何 IO。
 */

import {
  BUILDING_RECIPE_KIND_VOCABULARY,
  BUILDING_RECIPE_VARIANT_IDS,
  validateBuildingRecipe,
  validateBuildingRecipeSet,
  type BuildingRecipeData,
} from '../building-recipe-schema';
import { AGENT_KINDS } from '../../../core/types';
import { BUILDING_VARIANTS } from '../building-part-registry';

/** 一份合法配方（各用例在此基础上做最小改动）。 */
function validRecipe(): BuildingRecipeData {
  return {
    id: 'facility.tower.standard',
    version: '1.0.0',
    variant: 'tower',
    kind: 'library',
    assets: [
      { path: 'buildings/tower/base.png' },
      { path: 'buildings/tower/wall.png' },
    ],
  };
}

describe('配方 schema 校验器', () => {
  test('合法配方通过并原样返回结构化对象', () => {
    const recipe = validRecipe();
    const result = validateBuildingRecipe(recipe);

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error('合法配方不该被拒收');
    // 原样返回：字段与值逐项一致（不多不少地是配方本身）。
    expect(result.recipe).toEqual(recipe);
    expect(result.recipe.id).toBe(recipe.id);
    expect(result.recipe.version).toBe(recipe.version);
    expect(result.recipe.variant).toBe(recipe.variant);
    expect(result.recipe.kind).toBe(recipe.kind);
    expect(result.recipe.assets).toEqual(recipe.assets);
  });

  test('坏配方 ①：缺版本号 → 拒收且原因可读', () => {
    const { version: _dropped, ...withoutVersion } = validRecipe();
    const result = validateBuildingRecipe(withoutVersion);

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('缺版本号不该通过');
    expect(result.reasons.length).toBeGreaterThan(0);
    expect(result.reasons.join('；')).toContain('version');
  });

  test('坏配方 ②：版本格式非法 → 拒收且原因可读', () => {
    for (const bad of ['1.0', 'v1.0.0', '1.0.0.0', 'abc', '']) {
      const result = validateBuildingRecipe({ ...validRecipe(), version: bad });
      expect(result.ok).toBe(false);
      if (result.ok) throw new Error(`版本 "${bad}" 不该通过`);
      expect(result.reasons.join('；')).toContain('version');
    }
  });

  test('坏配方 ③：kind 超词表 → 拒收且原因可读', () => {
    const result = validateBuildingRecipe({ ...validRecipe(), kind: 'not-a-real-kind' });

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('超词表的 kind 不该通过');
    expect(result.reasons.join('；')).toContain('kind');
  });

  test('坏配方 ④：素材引用为空 → 拒收且原因可读', () => {
    const result = validateBuildingRecipe({ ...validRecipe(), assets: [] });

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('空素材引用不该通过');
    expect(result.reasons.join('；')).toContain('assets');
  });

  test('坏配方 ⑤：重复 id → 拒收且原因可读', () => {
    const first = validRecipe();
    const second = { ...validRecipe(), version: '2.0.0' };
    const result = validateBuildingRecipeSet([first, second]);

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('重复 id 不该通过');
    expect(result.reasons.join('；')).toContain('重复');
    expect(result.reasons.join('；')).toContain(first.id);
  });

  test('同配方两次校验结果引用同一（确定性）', () => {
    const recipe = validRecipe();

    const first = validateBuildingRecipe(recipe);
    const second = validateBuildingRecipe(recipe);

    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    if (!first.ok || !second.ok) throw new Error('合法配方不该被拒收');
    // 结果引用同一个结构化对象（校验器不改写、不复制、不归一化）。
    expect(first.recipe).toBe(recipe);
    expect(second.recipe).toBe(recipe);
    expect(first.recipe).toBe(second.recipe);
    expect(second).toEqual(first);
  });

  test('变体引用必须是 BUILDING_VARIANT id', () => {
    for (const variant of BUILDING_VARIANTS.map((entry) => entry.id)) {
      const result = validateBuildingRecipe({ ...validRecipe(), variant });
      expect(result.ok).toBe(true);
    }
    const bad = validateBuildingRecipe({ ...validRecipe(), variant: 'castle' });
    expect(bad.ok).toBe(false);
    if (bad.ok) throw new Error('词表外的变体不该通过');
    expect(bad.reasons.join('；')).toContain('variant');
  });

  test('kind 词表 = facilityTypeForKind 合法返回值 ∪ AGENT_KINDS', () => {
    // 设施类型四值（facilityTypeForKind 的合法返回值）逐个可引用。
    for (const facilityType of ['workshop', 'library', 'laboratory', 'studio']) {
      const result = validateBuildingRecipe({ ...validRecipe(), kind: facilityType });
      expect(result.ok).toBe(true);
    }
    // agent 种类词表（core）逐个可引用。
    for (const agentKind of AGENT_KINDS) {
      const result = validateBuildingRecipe({ ...validRecipe(), kind: agentKind });
      expect(result.ok).toBe(true);
    }
    // 词表外一律拒收。
    for (const outside of ['not-a-real-kind', 'general', 'RESEARCH']) {
      const result = validateBuildingRecipe({ ...validRecipe(), kind: outside });
      expect(result.ok).toBe(false);
    }
    // 词表本身可枚举、且两处事实源都在里面。
    expect(BUILDING_RECIPE_KIND_VOCABULARY).toContain('library');
    expect(BUILDING_RECIPE_KIND_VOCABULARY).toContain('claude-code');
    expect(BUILDING_RECIPE_KIND_VOCABULARY.length).toBe(4 + AGENT_KINDS.length);
  });

  test('素材引用路径形态校验（存在性不归本模块）', () => {
    const badPaths = ['/abs/path.png', 'http://host/a.png', '../up/a.png'];
    for (const path of badPaths) {
      const result = validateBuildingRecipe({ ...validRecipe(), assets: [{ path }] });
      expect(result.ok).toBe(false);
      if (result.ok) throw new Error(`路径 "${path}" 不该通过`);
      expect(result.reasons.join('；')).toContain('path');
    }
    // 素材清单非数组 / 元素非对象 / path 缺失，都拒收。
    for (const assets of [undefined, 'nope', [null], [{ path: '' }], [{ path: 42 }]]) {
      const result = validateBuildingRecipe({ ...validRecipe(), assets });
      expect(result.ok).toBe(false);
    }
  });

  test('非对象输入 → 拒收且不抛裸错', () => {
    for (const input of [null, undefined, 42, 'recipe', []]) {
      const result = validateBuildingRecipe(input);
      expect(result.ok).toBe(false);
      if (result.ok) throw new Error('非对象输入不该通过');
      expect(result.reasons.length).toBeGreaterThan(0);
    }
  });

  test('集合级校验：多条合法配方通过并原样返回', () => {
    const first = validRecipe();
    const second = { ...validRecipe(), id: 'facility.hall.standard', variant: 'hall' as const };
    const result = validateBuildingRecipeSet([first, second]);

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error('两条合法配方不该被拒收');
    expect(result.recipes).toHaveLength(2);
    expect(result.recipes[0]).toBe(first);
    expect(result.recipes[1]).toBe(second);
  });

  test('集合级校验：单条坏配方也逐条给原因（带项序号）', () => {
    const result = validateBuildingRecipeSet([
      validRecipe(),
      { ...validRecipe(), id: 'facility.tower.v2', version: 'not-semver' },
    ]);

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('含坏配方的集合不该通过');
    expect(result.reasons.join('；')).toContain('第 1 项');
    expect(result.reasons.join('；')).toContain('version');
  });

  test('变体词表取自登记表本身（单一真相）', () => {
    expect([...BUILDING_RECIPE_VARIANT_IDS].sort()).toEqual(
      BUILDING_VARIANTS.map((entry) => entry.id).sort()
    );
  });
});

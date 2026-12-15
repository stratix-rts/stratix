import {
  BUILDING_LAYERS,
  BUILDING_PARTS,
  BUILDING_RECIPES,
  BUILDING_VARIANTS,
  visibleLayersForRecipe,
} from '../building-part-registry';

describe('建筑部件登记：六层 × 变体 × 配方', () => {
  test('六层层序固定为基座、墙体、门窗、屋顶、附属物、状态件', () => {
    expect(BUILDING_LAYERS.map((layer) => layer.key)).toEqual([
      'base',
      'wall',
      'openings',
      'roof',
      'accessory',
      'status',
    ]);
    expect(BUILDING_LAYERS.map((layer) => layer.z)).toEqual([0, 1, 2, 3, 4, 5]);
  });

  test('可见层只由配方部件决定，空层不显示', () => {
    for (const recipe of BUILDING_RECIPES) {
      expect(visibleLayersForRecipe(recipe.parts)).toEqual(
        BUILDING_LAYERS.filter((layer) => recipe.parts[layer.key].length > 0).map((layer) => layer.key)
      );
      expect(visibleLayersForRecipe(recipe.parts)).not.toContain('accessory');
      expect(visibleLayersForRecipe(recipe.parts)).not.toContain('status');
    }
    const empty = {
      base: [], wall: [], openings: [], roof: [], accessory: [], status: [],
    };
    expect(visibleLayersForRecipe(empty)).toEqual([]);
  });

  test('配方只引用已登记的程序化部件，且部件归属层一致', () => {
    expect(BUILDING_VARIANTS.length).toBeGreaterThanOrEqual(3);
    expect(BUILDING_RECIPES.length).toBeGreaterThanOrEqual(3);
    const parts = new Map(BUILDING_PARTS.map((part) => [part.id, part]));

    for (const recipe of BUILDING_RECIPES) {
      for (const layer of BUILDING_LAYERS) {
        for (const partId of recipe.parts[layer.key]) {
          expect(parts.get(partId)?.layer).toBe(layer.key);
          expect(parts.get(partId)?.draw).toEqual(expect.any(Function));
        }
      }
    }
  });
});

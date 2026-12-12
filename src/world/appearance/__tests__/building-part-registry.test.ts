import {
  BUILDING_LAYERS,
  BUILDING_PARTS,
  BUILDING_RECIPES,
  BUILDING_STATES,
  BUILDING_STATE_SPECS,
  BUILDING_VARIANTS,
  visibleLayersFor,
} from '../building-part-registry';

describe('建筑部件登记：六层 × 六态 × 变体 × 配方', () => {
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

  test('六态语义写入登记，隐藏态为空集合', () => {
    expect(BUILDING_STATES.map((state) => state.key)).toEqual([
      'foundation',
      'construction',
      'complete',
      'damaged',
      'abandoned',
      'hidden',
    ]);
    expect(visibleLayersFor('foundation')).toEqual(['base', 'openings']);
    expect(visibleLayersFor('construction')).toEqual(['base', 'openings', 'accessory']);
    expect(visibleLayersFor('complete')).toEqual(['base', 'wall', 'openings', 'roof']);
    expect(visibleLayersFor('damaged')).toEqual(['base', 'openings', 'status']);
    expect(visibleLayersFor('abandoned')).toEqual(['base', 'openings', 'status']);
    expect(BUILDING_STATE_SPECS.hidden.visibleLayers).toEqual([]);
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

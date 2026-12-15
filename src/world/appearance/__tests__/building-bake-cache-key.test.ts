import {
  BUILDING_COMPOSER_VERSION,
  buildingBakeKey,
  buildingCanonicalForm,
  buildingFingerprint,
  buildingLayerKey,
  type BuildingBakeKeyInput,
} from '../building-bake-cache-key';

const BASE: BuildingBakeKeyInput = {
  facilityId: 'task-1',
  variant: 'tower',
  recipe: 'standard',
  seed: 42,
};

describe('建筑烘焙缓存键', () => {
  test('设施标识 + 变体/配方/种子指纹 + Composer 版本号三段齐全', () => {
    const key = buildingBakeKey(BASE);
    expect(key.split('__')).toEqual([
      'task-1',
      buildingFingerprint(BASE),
      BUILDING_COMPOSER_VERSION,
    ]);
    expect(buildingLayerKey(BASE, 'wall')).toBe(`${key}__wall`);
    expect(buildingCanonicalForm(BASE)).toBe(
      'variant=tower\nrecipe=standard\nrecipeSignature=\nseed=42'
    );
  });

  test.each([
    ['设施', { facilityId: 'task-2' }],
    ['变体', { variant: 'hall' }],
    ['配方', { recipe: 'landmark' }],
    ['种子', { seed: 43 }],
    ['版本', { composerVersion: 'r2-deadbeef' }],
  ] as const)('换%s ⇒ 键变', (_label, patch) => {
    expect(buildingBakeKey({ ...BASE, ...patch })).not.toBe(buildingBakeKey(BASE));
  });

  test('同一配置键稳定，设施 id 消毒后不能逃逸缓存目录', () => {
    expect(buildingBakeKey(BASE)).toBe(buildingBakeKey({ ...BASE }));
    const key = buildingBakeKey({ ...BASE, facilityId: '../../etc/passwd' });
    expect(key).not.toContain('/');
    expect(key).not.toContain('..');
    expect(key.split('__')[0]).toBe('etc-passwd');
  });
});

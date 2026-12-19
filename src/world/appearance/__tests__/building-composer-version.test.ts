import {
  BUILDING_COMPOSER_VERSION,
  BUILDING_COMPOSER_VERSION_SOURCE_FILES,
} from '../building-composer-version';
import { computeSourceHash } from './helpers/composer-version-hash';

describe('建筑合成器版本号', () => {
  test('源码变化会自动要求缓存版本失效', () => {
    // 手工位（r2）= 素材/形制升级位：@since task_1797628041597_1 新增植被与地面 tile
    //   两族素材形态 ⇒ 手工位 1 → 2（旧产物必须作废重烘）；哈希位随源码自动对账。
    expect(BUILDING_COMPOSER_VERSION).toBe(
      `r2-${computeSourceHash(BUILDING_COMPOSER_VERSION_SOURCE_FILES)}`
    );
  });

  test('版本格式固定，哈希清单不包含版本文件自身', () => {
    expect(BUILDING_COMPOSER_VERSION).toMatch(/^r\d+-[0-9a-f]{8}$/);
    expect(BUILDING_COMPOSER_VERSION_SOURCE_FILES.length).toBeGreaterThan(0);
    expect(BUILDING_COMPOSER_VERSION_SOURCE_FILES).not.toContain('building-composer-version.ts');
  });
});

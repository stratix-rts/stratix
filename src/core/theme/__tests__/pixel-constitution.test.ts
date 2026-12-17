/**
 * 像素宪法的单测（@since mission_1796651148231_6，task-214 线 §4.1；
 *   @since task_1797470972526_41，**v2**：补「GBA 画风纪律五条」的机检面）。
 *
 * 覆盖三块：
 *   ① 技术层三条规矩（采样 / 烘焙 / 整数比缩放）—— 既有断言**一字不删**，
 *      它们与画风五纪律不冲突（纪律管「长什么样」，三条规矩管「怎么被采样缩放」）；
 *   ② 画风五纪律（调色盘 / 图块化 / 剪影优先 / 帧数 / 导入铁律）——
 *      每条视觉断言旁都注明它钉的是**第几条纪律**；
 *   ③ 已作废 / 只记方向的记账（240×160 锚定作废、伪 3D sprite stacking 只记方向）。
 *
 * why 这些要钉死：纪律一旦松掉，画面就会退回「每块自己配色 / 每段自己定帧数」的碎感，
 *   而这种漂移肉眼难辨、评审难抓 —— 只能靠守卫钉。
 */

import * as constitution from '../pixel-constitution';
import {
  PIXEL_CONSTITUTION,
  PIXEL_CONSTITUTION_RESOLUTIONS,
  PIXEL_CONSTITUTION_VERSION,
  PIXEL_DISCIPLINE_TABLE,
  PIXEL_FRAME_DISCIPLINE,
  PIXEL_IMPORT_DISCIPLINE,
  PIXEL_PALETTE_DISCIPLINE,
  PIXEL_SCALE_ALLOWED,
  PIXEL_SCALE_TABLE,
  PIXEL_SILHOUETTE_DISCIPLINE,
  PIXEL_STYLE_DISCIPLINES,
  PIXEL_TILE_DISCIPLINE,
  isAllowedPixelScale,
  isFrameCountWithinDiscipline,
  isSilhouetteSizeCompliant,
  pixelScaleRatioLabel,
  resolvePixelScale,
  validatePixelScale,
} from '../pixel-constitution';
import {
  FRAME_SPEC,
  GBA_MASTER_PALETTE,
  SCENE_SUB_PALETTES,
  type MasterColorKey,
  type PaletteRole,
} from '../visual-spec';

describe('像素宪法 · 技术层：整数比白名单与降级（既有断言保留，不与画风纪律冲突）', () => {
  test('整数比白名单就是那五档，且顺序固定', () => {
    expect(PIXEL_SCALE_TABLE.map((entry) => entry.ratio)).toEqual([
      '1:3',
      '1:2',
      '1:1',
      '2:1',
      '3:1',
    ]);
    expect(PIXEL_SCALE_ALLOWED).toEqual([1 / 3, 1 / 2, 1, 2, 3]);
  });

  test('合规缩放：整数比原样放行（ok=true，比例写法可读）', () => {
    for (const scale of PIXEL_SCALE_ALLOWED) {
      expect(isAllowedPixelScale(scale)).toBe(true);
      const verdict = validatePixelScale(scale);
      expect(verdict.ok).toBe(true);
      if (!verdict.ok) throw new Error(`${scale} 不该被判为不合规`);
      expect(verdict.scale).toBe(scale);
      expect(verdict.ratio).toBe(pixelScaleRatioLabel(scale));
    }
  });

  test('不合规缩放：0.8（4:5）被拒绝并降级到最近的整数比 1:1', () => {
    expect(isAllowedPixelScale(0.8)).toBe(false);
    const verdict = validatePixelScale(0.8);
    expect(verdict.ok).toBe(false);
    if (verdict.ok) throw new Error('0.8 不该被判为合规');
    // 请求值原样带回（报告里说清「本来想要多少」）。
    expect(verdict.requested).toBe(0.8);
    // 最近的整数比是 1:1（0.8 离 1 差 0.2，比离 1/2 差 0.3 近）。
    expect(verdict.scale).toBe(1);
    expect(verdict.ratio).toBe('1:1');
    // 降级理由要含「整数比」三个字（人能读懂）。
    expect(verdict.reason).toContain('整数比');
    // 取实际值：降级值。
    expect(resolvePixelScale(0.8)).toBe(1);
  });

  test('降级取「最近」而不是「一律向下」：1.6 → 2:1（不是 1:1）', () => {
    const verdict = validatePixelScale(1.6);
    expect(verdict.ok).toBe(false);
    if (verdict.ok) throw new Error('1.6 不该被判为合规');
    expect(verdict.scale).toBe(2);
    expect(verdict.ratio).toBe('2:1');
  });

  test('非法输入（0 / 负数 / NaN / Infinity）一律降级到 1:1，不抛异常', () => {
    for (const bad of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(isAllowedPixelScale(bad)).toBe(false);
      const verdict = validatePixelScale(bad);
      expect(verdict.ok).toBe(false);
      if (verdict.ok) throw new Error(`${bad} 不该被判为合规`);
      expect(verdict.scale).toBe(1);
      expect(verdict.ratio).toBe('1:1');
      expect(resolvePixelScale(bad)).toBe(1);
    }
  });

  test('宪法常量：采样开关开启、源格 64px、降级口径写死', () => {
    expect(PIXEL_CONSTITUTION.version).toBe(PIXEL_CONSTITUTION_VERSION);
    expect(PIXEL_CONSTITUTION.pixelArt).toBe(true);
    expect(PIXEL_CONSTITUTION.roundPixels).toBe(true);
    expect(PIXEL_CONSTITUTION.sourceCellSize).toBe(64);
    expect(PIXEL_CONSTITUTION.allowedScales).toBe(PIXEL_SCALE_ALLOWED);
    expect(PIXEL_CONSTITUTION.degradation).toBe('nearest-allowed-ratio');
  });

  test('宪法常量与白名单是冻结的（运行时改不动）', () => {
    expect(Object.isFrozen(PIXEL_CONSTITUTION)).toBe(true);
    expect(Object.isFrozen(PIXEL_SCALE_TABLE)).toBe(true);
    expect(Object.isFrozen(PIXEL_SCALE_ALLOWED)).toBe(true);
  });
});

describe('像素宪法 · 画风五纪律（owner 2026-12-15 拍板）', () => {
  test('纪律表恰五条，编号 1~5，每条的常量锚点都真实导出', () => {
    // 纪律条目表 = 五条纪律的成文口径（报告与检查清单按它走）。
    expect(PIXEL_DISCIPLINE_TABLE).toHaveLength(5);
    expect(PIXEL_DISCIPLINE_TABLE.map((entry) => entry.id)).toEqual([1, 2, 3, 4, 5]);
    expect(PIXEL_DISCIPLINE_TABLE.map((entry) => entry.title)).toEqual([
      '调色盘',
      '图块化',
      '剪影优先',
      '帧数',
      '导入铁律',
    ]);
    for (const entry of PIXEL_DISCIPLINE_TABLE) {
      expect(entry.rule.length).toBeGreaterThan(0);
      // 锚点必须是真的导出名 —— 否则纪律与代码对不上（文档写了、代码没有）。
      expect(entry.anchor in constitution).toBe(true);
    }
    // 聚合入口与五条一一对应。
    expect(Object.keys(PIXEL_STYLE_DISCIPLINES).sort()).toEqual([
      'frames',
      'import',
      'palette',
      'silhouette',
      'tiling',
    ]);
  });

  test('纪律一 · 调色盘：丰缘系三族与宝石系 accent 族在主盘里都有落点', () => {
    // 依据：纪律一（调色盘）—— 丰缘系自然色 + 宝石系 accent。
    expect(PIXEL_PALETTE_DISCIPLINE.masterColorLimit).toBe(32);
    expect(GBA_MASTER_PALETTE).toHaveLength(PIXEL_PALETTE_DISCIPLINE.masterColorLimit);

    const rolesInMaster = new Set<PaletteRole>(
      GBA_MASTER_PALETTE.map((swatch) => swatch.role),
    );
    // 丰缘系：草木饱和绿 / 水系 teal / 高明度白日感 —— 三族都得在主盘里有色。
    for (const role of PIXEL_PALETTE_DISCIPLINE.foliageRoles) {
      expect(rolesInMaster.has(role)).toBe(true);
    }
    for (const role of PIXEL_PALETTE_DISCIPLINE.waterRoles) {
      expect(rolesInMaster.has(role)).toBe(true);
    }
    for (const role of PIXEL_PALETTE_DISCIPLINE.daylightRoles) {
      expect(rolesInMaster.has(role)).toBe(true);
    }
    // 宝石系 accent：屋顶陶红族（建筑子盘的暖色）。
    for (const role of PIXEL_PALETTE_DISCIPLINE.roofTerracottaRoles) {
      expect(rolesInMaster.has(role)).toBe(true);
    }
    // 宝石系 accent：红 / 蓝 / 绿徽记原色（各取一族主色 —— 主盘无纯原色，偏差已记账）。
    for (const role of Object.values(PIXEL_PALETTE_DISCIPLINE.emblemPrimaryRoles)) {
      expect(rolesInMaster.has(role)).toBe(true);
    }
  });

  test('纪律一 · 调色盘：子盘落域 —— 建筑有陶红、植被有饱和绿、地面与植被同向靠拢', () => {
    // 依据：纪律一（调色盘）+ owner 补充决议「植被与地面同向靠拢宝石系调色盘」。
    const masterByKey = new Map<MasterColorKey, PaletteRole>(
      GBA_MASTER_PALETTE.map((swatch) => [swatch.key, swatch.role]),
    );
    const rolesOf = (keys: readonly MasterColorKey[]): PaletteRole[] =>
      keys.map((key) => {
        const role = masterByKey.get(key);
        if (!role) throw new Error(`子盘色键 ${key} 不在主盘内`);
        return role;
      });

    const buildingRoles = rolesOf(SCENE_SUB_PALETTES.building);
    const vegetationRoles = rolesOf(SCENE_SUB_PALETTES.vegetation);
    const groundRoles = rolesOf(SCENE_SUB_PALETTES.ground);

    // 建筑子盘必须落陶红族（屋顶陶红）。
    for (const role of PIXEL_PALETTE_DISCIPLINE.requiredSubPaletteRoles.building) {
      expect(buildingRoles).toContain(role);
    }
    // 植被子盘必须落草木饱和绿族。
    for (const role of PIXEL_PALETTE_DISCIPLINE.requiredSubPaletteRoles.vegetation) {
      expect(vegetationRoles).toContain(role);
    }
    // 地面子盘也必须落草木饱和绿族（与植被同向 —— 可机检的「同向靠拢」形态）。
    for (const role of PIXEL_PALETTE_DISCIPLINE.requiredSubPaletteRoles.ground) {
      expect(groundRoles).toContain(role);
    }
    // 子盘不许长出主盘之外的色（纪律一的硬边界）。
    const masterKeys = new Set<MasterColorKey>(
      GBA_MASTER_PALETTE.map((swatch) => swatch.key),
    );
    for (const subPalette of Object.values(SCENE_SUB_PALETTES)) {
      for (const key of subPalette) {
        expect(masterKeys.has(key)).toBe(true);
      }
    }
  });

  test('纪律二 · 图块化：构图格恰 16×16，细节 8px，建筑占位是整数格', () => {
    // 依据：纪律二（图块化）—— 16×16 tile 构成。
    expect(PIXEL_TILE_DISCIPLINE.tilePx).toBe(16);
    expect(PIXEL_TILE_DISCIPLINE.detailPx).toBe(8);
    expect(PIXEL_TILE_DISCIPLINE.tilePx % PIXEL_TILE_DISCIPLINE.detailPx).toBe(0);
    for (const footprint of Object.values(PIXEL_TILE_DISCIPLINE.footprintTiles)) {
      expect(Number.isInteger(footprint.width)).toBe(true);
      expect(Number.isInteger(footprint.height)).toBe(true);
      // 占位尺寸 = 整数格 × 构图格 ⇒ 建筑之间天然对齐，不靠手工像素微调。
      expect(footprint.width * PIXEL_TILE_DISCIPLINE.tilePx).toBe(
        footprint.width * 16,
      );
      expect(footprint.height * PIXEL_TILE_DISCIPLINE.tilePx).toBe(
        footprint.height * 16,
      );
    }
  });

  test('纪律三 · 剪影优先：16~32px 区间可读，区间外不可读', () => {
    // 依据：纪律三（剪影优先）—— 角色 16~32px 轮廓可读。
    expect(PIXEL_SILHOUETTE_DISCIPLINE.minPx).toBe(16);
    expect(PIXEL_SILHOUETTE_DISCIPLINE.maxPx).toBe(32);
    expect(PIXEL_SILHOUETTE_DISCIPLINE.readableAtQuarterScale).toBe(true);

    expect(isSilhouetteSizeCompliant(16)).toBe(true);
    expect(isSilhouetteSizeCompliant(24)).toBe(true);
    expect(isSilhouetteSizeCompliant(32)).toBe(true);
    expect(isSilhouetteSizeCompliant(15)).toBe(false);
    expect(isSilhouetteSizeCompliant(33)).toBe(false);
    expect(isSilhouetteSizeCompliant(0)).toBe(false);
    expect(isSilhouetteSizeCompliant(Number.NaN)).toBe(false);
  });

  test('纪律四 · 帧数：walk 4-6 / idle 2-4，现行选档落在档位内', () => {
    // 依据：纪律四（帧数）—— walk 4-6 帧 / idle 2-4 帧。
    expect(PIXEL_FRAME_DISCIPLINE.walk).toEqual({ min: 4, max: 6 });
    expect(PIXEL_FRAME_DISCIPLINE.idle).toEqual({ min: 2, max: 4 });

    expect(isFrameCountWithinDiscipline('walk', 4)).toBe(true);
    expect(isFrameCountWithinDiscipline('walk', 6)).toBe(true);
    expect(isFrameCountWithinDiscipline('walk', 3)).toBe(false);
    expect(isFrameCountWithinDiscipline('walk', 7)).toBe(false);
    expect(isFrameCountWithinDiscipline('idle', 2)).toBe(true);
    expect(isFrameCountWithinDiscipline('idle', 4)).toBe(true);
    expect(isFrameCountWithinDiscipline('idle', 1)).toBe(false);
    expect(isFrameCountWithinDiscipline('idle', 5)).toBe(false);
    // 帧数必须是整数（半帧不是帧）。
    expect(isFrameCountWithinDiscipline('idle', 3.5)).toBe(false);

    // 现行选档（FRAME_SPEC）必须落在纪律四的档位内 —— 纪律与现状同源。
    expect(isFrameCountWithinDiscipline('walk', FRAME_SPEC.walk.frames)).toBe(true);
    expect(isFrameCountWithinDiscipline('idle', FRAME_SPEC.idle.frames)).toBe(true);
    // 单动作帧数上限沿用既有口径（与新纪律不冲突，保留）。
    expect(PIXEL_FRAME_DISCIPLINE.maxFramesPerAction).toBe(
      FRAME_SPEC.maxFramesPerAction,
    );
    for (const action of [
      FRAME_SPEC.idle,
      FRAME_SPEC.walk,
      FRAME_SPEC.work,
      FRAME_SPEC.celebrate,
    ] as const) {
      expect(action.frames).toBeLessThanOrEqual(PIXEL_FRAME_DISCIPLINE.maxFramesPerAction);
    }
  });

  test('纪律五 · 导入铁律：Nearest/Point 采样 + 关 Mipmap', () => {
    // 依据：纪律五（导入铁律）—— Nearest/Point 采样、关 Mipmap。
    expect(PIXEL_IMPORT_DISCIPLINE.textureFilter).toBe('nearest');
    expect(PIXEL_IMPORT_DISCIPLINE.mipmap).toBe(false);
    // 渲染器侧开关与宪法常量同一份取值（不另写一个 true）。
    expect(PIXEL_IMPORT_DISCIPLINE.pixelArt).toBe(PIXEL_CONSTITUTION.pixelArt);
    expect(PIXEL_IMPORT_DISCIPLINE.roundPixels).toBe(PIXEL_CONSTITUTION.roundPixels);
    // Mipmap 的唯一事实源在宪法常量块。
    expect(PIXEL_CONSTITUTION.mipmap).toBe(false);
  });

  test('五纪律的常量块都是冻结的（运行时改不动）', () => {
    expect(Object.isFrozen(PIXEL_DISCIPLINE_TABLE)).toBe(true);
    expect(Object.isFrozen(PIXEL_STYLE_DISCIPLINES)).toBe(true);
    expect(Object.isFrozen(PIXEL_PALETTE_DISCIPLINE)).toBe(true);
    expect(Object.isFrozen(PIXEL_TILE_DISCIPLINE)).toBe(true);
    expect(Object.isFrozen(PIXEL_SILHOUETTE_DISCIPLINE)).toBe(true);
    expect(Object.isFrozen(PIXEL_FRAME_DISCIPLINE)).toBe(true);
    expect(Object.isFrozen(PIXEL_IMPORT_DISCIPLINE)).toBe(true);
  });
});

describe('像素宪法 · 已作废 / 只记方向的记账', () => {
  test('240×160 分辨率锚定条已作废，且宪法里不留任何分辨率字段', () => {
    const retired = PIXEL_CONSTITUTION_RESOLUTIONS.find(
      (entry) => entry.id === 'resolution-anchor-240x160',
    );
    expect(retired).toBeDefined();
    if (!retired) throw new Error('240×160 作废记账丢了');
    expect(retired.status).toBe('retired');
    // 作废原因必须落在这一条里（不写「见别处」）。
    expect(retired.reason).toContain('维持现状');
    expect(retired.reason.length).toBeGreaterThan(10);

    // 宪法常量里不许出现画布分辨率锚定（web 画布分辨率维持现状）。
    for (const key of Object.keys(PIXEL_CONSTITUTION)) {
      expect(key).not.toMatch(/width|height|resolution|canvas/i);
    }
    for (const key of Object.keys(PIXEL_STYLE_DISCIPLINES)) {
      expect(key).not.toMatch(/width|height|resolution|canvas/i);
    }
  });

  test('伪 3D sprite stacking 只记方向、不做实现', () => {
    const stacking = PIXEL_CONSTITUTION_RESOLUTIONS.find(
      (entry) => entry.id === 'sprite-stacking',
    );
    expect(stacking).toBeDefined();
    if (!stacking) throw new Error('sprite stacking 方向记账丢了');
    expect(stacking.status).toBe('direction-only');
    expect(stacking.reason).toContain('方向');
    expect(stacking.reason).toContain('不做实现');
    // 只记方向 ⇒ 宪法里没有对应的实现常量。
    expect('PIXEL_SPRITE_STACKING' in constitution).toBe(false);
  });

  test('决议表只有已作废与只记方向两类，没有把作废的事悄悄放回来', () => {
    expect(PIXEL_CONSTITUTION_RESOLUTIONS.length).toBeGreaterThanOrEqual(2);
    for (const entry of PIXEL_CONSTITUTION_RESOLUTIONS) {
      expect(['retired', 'direction-only']).toContain(entry.status);
      expect(entry.reason.length).toBeGreaterThan(10);
    }
  });
});

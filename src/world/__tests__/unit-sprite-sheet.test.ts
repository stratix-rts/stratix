/**
 * 单测：单位形象精灵表的几何与命名（world/objects/unit-sprite-sheet.ts）。
 * why 单独测：这一层是**纯函数**（零 Phaser、零 DOM）—— 帧名与列数算错，
 *   战场上就是"贴错帧 / 画面糊成一团"，而这种错在肉眼手测里很难定位。
 */

import {
  MAX_UNIT_SHEET_TEXTURES,
  UNIT_BAND_IDLE_ROWS,
  UNIT_BAND_WALK_ROWS,
  UNIT_FRAME_SIZE,
  UNIT_IDLE_ADVANCE_EVERY,
  UNIT_IDLE_CYCLE,
  UNIT_IDLE_COLUMNS,
  UNIT_SHEET_COLUMNS,
  UNIT_SHEET_ROWS,
  UNIT_SPRITE_SCALE,
  UNIT_WALK_CYCLE,
  UNIT_WALK_DIRECTION,
  UNIT_WALK_FPS,
  advanceIdleTick,
  resolveUnitSheetKey,
  unitBandHasIdleRows,
  unitBandRowCount,
  unitFrameName,
  unitIdleFrameName,
  unitSheetTextureKey,
} from '../objects/unit-sprite-sheet';

describe('单位形象精灵表（几何与命名）', () => {
  test('纹理 key 按角色 id 走（同一角色的多个单位共用一张精灵表）', () => {
    expect(unitSheetTextureKey('character_1')).toBe('strat-unit-sheet:character_1');
    expect(unitSheetTextureKey('character_1')).not.toBe(unitSheetTextureKey('character_2'));
  });

  test('帧名 = 方向-列号', () => {
    expect(unitFrameName(2, 3)).toBe('2-3');
  });

  test('走路帧序沿用 LPC 的 cycle 表（帧序只有一份真相）', () => {
    expect(UNIT_WALK_CYCLE).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    // 列数 = 最大列号 + 1（0..8 共 9 列，其余列用不到 —— 省显存）。
    expect(UNIT_SHEET_COLUMNS).toBe(9);
  });

  test('方向行 4 行、单帧 64px、朝下', () => {
    expect(UNIT_FRAME_SIZE).toBe(64);
    expect(UNIT_WALK_DIRECTION).toBe(2);
  });

  test('精灵带 8 行：走路 4 行 + idle 4 行（站着不迈步才有 idle 行可播）', () => {
    expect(UNIT_BAND_WALK_ROWS).toBe(4);
    expect(UNIT_BAND_IDLE_ROWS).toBe(4);
    expect(UNIT_SHEET_ROWS).toBe(8);
  });

  test('idle 帧序沿用 LPC 的 cycle 表（[0, 0, 1] —— 同一份真相）', () => {
    expect(UNIT_IDLE_CYCLE).toEqual([0, 0, 1]);
    expect(UNIT_IDLE_COLUMNS).toBe(2);
  });

  test('idle 帧名带 i 前缀（与走路帧名分得开）', () => {
    expect(unitIdleFrameName(2, 1)).toBe('i2-1');
    // 走路帧名**保持不变**（旧纹理/旧调用点不受影响）。
    expect(unitFrameName(2, 1)).toBe('2-1');
    expect(unitIdleFrameName(2, 1)).not.toBe(unitFrameName(2, 1));
  });

  test('精灵带行数按高度算（4 行带没有 idle 行 → 行为与今天一致）', () => {
    expect(unitBandRowCount(256)).toBe(4);
    expect(unitBandRowCount(512)).toBe(8);
    expect(unitBandHasIdleRows(256)).toBe(false);
    expect(unitBandHasIdleRows(512)).toBe(true);
  });

  test('idle 拍子：每 8 拍前进一帧（1fps —— LPC 的 [0,0,1] 一圈 3 秒）', () => {
    expect(UNIT_IDLE_ADVANCE_EVERY).toBe(8);
    // 0→1→2→…→7：连续 8 拍里都不归零（不换姿势）。
    for (let tick = 0; tick < 7; tick += 1) {
      expect(advanceIdleTick(tick)).toBe(tick + 1);
    }
    // 第 8 拍归零 = 走满一圈 = 该换一次 idle 姿势了。
    expect(advanceIdleTick(7)).toBe(0);
    expect(advanceIdleTick(0)).toBe(1);
  });

  test('动画参数有界（缩放 / 帧率 / 缓存上限）', () => {
    expect(UNIT_SPRITE_SCALE).toBeGreaterThan(0);
    expect(UNIT_SPRITE_SCALE).toBeLessThanOrEqual(1);
    expect(UNIT_WALK_FPS).toBeGreaterThan(0);
    // perf 硬约束：纹理缓存必须封顶（不许无限增长）。
    expect(MAX_UNIT_SHEET_TEXTURES).toBeGreaterThan(0);
    expect(Number.isFinite(MAX_UNIT_SHEET_TEXTURES)).toBe(true);
  });

  test('要不要形象精灵：认角色 id 即可（长相由形象源按 agent 种类兜底裁决）', () => {
    // @since v3.8（task_140）：角色没自带外观也能贴形象 —— 长相在形象源那一侧裁决。
    expect(resolveUnitSheetKey('character_1')).toBe('strat-unit-sheet:character_1');
    // 没有角色 id → 不是角色单位 → 走占位形体。
    expect(resolveUnitSheetKey(null)).toBeNull();
    expect(resolveUnitSheetKey(undefined)).toBeNull();
    expect(resolveUnitSheetKey('')).toBeNull();
  });
});

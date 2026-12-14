/**
 * 窄屏战场预留带 · 公式复算与用法范围（mission_1797235389754_46 · R2 返修）。
 *
 * 缺陷（R1 残差，mission_1797233195237_36 的已知残差）：
 *   640×900 真机实测 —— 顶栏实高 79px + 预留带 360px（40cqh）= 439px
 *   < 视口中点 450px ⇒ agent 面板的**顶缘**压住中点 11px：
 *   相机把跟随单位放在视口中点时，单位**本体**躲在面板后（名牌 / 等级 / 气泡可见）。
 *
 * 本测试钉住两件事：
 *   ① 预留带是一条**能被复算的公式**，不是魔数：
 *      预留带 = 视口中点（容器高的 50%）+ 单位精灵半高
 *      预留区总高（视口顶 → 面板顶缘）= 顶栏实高 + 预留带 ≥ 顶栏 + 50% 视口高 + 单位半高。
 *   ② 预留带的**用法**只在窄屏容器查询里（宽屏逐项不变）。
 *
 * 刻度事实源：src/hud/layout/battle-reserve.ts（公式与刻度）、core 的像素宪法 / visual-spec。
 * @jest-environment jsdom
 */

import fs from 'node:fs';
import path from 'node:path';

import {
  BATTLE_RESERVE_VIEWPORT_FRACTION,
  BATTLE_TOPBAR_MIN_H_PX,
  BATTLE_UNIT_FRAME_SIZE_PX,
  BATTLE_UNIT_SPRITE_HALF_H_PX,
  BATTLE_UNIT_SPRITE_SCALE,
  battleReserveBandPx,
  battleReservedHeightPx,
} from '../layout/battle-reserve';
import { MAIN_SCREEN_STYLE } from '../screens/main-screen-style';

/** 真机实测的顶栏实高（640×900 窄屏，顶栏换行到两行）—— 640×900 探针读数。 */
const NARROW_TOPBAR_MEASURED_PX = 79;

/** 真机实测的容器高（= 视口高，cqh 的基准）。 */
const NARROW_VIEWPORT_H_PX = 900;

/** world 侧源文件（只读回查 —— hud 不得 import world，见 src/core/types.ts 的通信铁律）。 */
function readRepoFile(relative: string): string {
  return fs.readFileSync(path.join(__dirname, '..', '..', relative), 'utf8');
}

describe('窄屏战场预留带 · 公式与用法（mission_1797235389754_46）', () => {
  test('刻度单源：单位精灵半高 = 单帧边长 × 缩放 ÷ 2 × 相机最大缩放（可复算）', () => {
    expect(BATTLE_UNIT_FRAME_SIZE_PX).toBe(64); // core 像素宪法 §2：LPC 一格 64px
    expect(BATTLE_UNIT_SPRITE_SCALE).toBe(1); // 0.8 不是整数比 ⇒ 宪法降级取最近整数比 1:1
    // 64 × 1 ÷ 2 × 1.6 = 51.2
    expect(BATTLE_UNIT_SPRITE_HALF_H_PX).toBeCloseTo(51.2, 6);
  });

  test('镜像回查：world 侧的单帧边长 / 请求缩放与 HUD 侧镜像一致（防镜像漂移）', () => {
    const worldFrame = readRepoFile('world/appearance/constants.ts');
    expect(worldFrame).toMatch(/export const FRAME_SIZE = 64;/);
    const worldSheet = readRepoFile('world/objects/unit-sprite-sheet.ts');
    expect(worldSheet).toMatch(/export const UNIT_SPRITE_SCALE_DESIRED = 0\.8;/);
  });

  test('预留带 = 视口中点 + 单位精灵半高（640×900 ⇒ 501.2px）', () => {
    expect(BATTLE_RESERVE_VIEWPORT_FRACTION).toBe(0.5);
    expect(battleReserveBandPx(NARROW_VIEWPORT_H_PX)).toBeCloseTo(501.2, 6);
    expect(battleReserveBandPx(NARROW_VIEWPORT_H_PX)).toBeCloseTo(
      NARROW_VIEWPORT_H_PX * 0.5 + BATTLE_UNIT_SPRITE_HALF_H_PX,
      6,
    );
  });

  test('预留区总高 ≥ 顶栏 + 50% 视口高 + 单位半高（顶栏下限与真机实高都算）', () => {
    for (const topbar of [BATTLE_TOPBAR_MIN_H_PX, NARROW_TOPBAR_MEASURED_PX]) {
      const reserved = battleReservedHeightPx(NARROW_VIEWPORT_H_PX, topbar);
      const required = topbar + NARROW_VIEWPORT_H_PX * 0.5 + BATTLE_UNIT_SPRITE_HALF_H_PX;
      expect(reserved).toBeGreaterThanOrEqual(required);
    }
    // 预留带本身也要盖住「视口中点 + 单位本体」这一段（面板顶缘在顶栏下沿之下）。
    expect(battleReserveBandPx(NARROW_VIEWPORT_H_PX)).toBeGreaterThanOrEqual(
      NARROW_VIEWPORT_H_PX * 0.5 + BATTLE_UNIT_SPRITE_HALF_H_PX,
    );
  });

  test('R1 的 40cqh 不得复活（回归钉子：它盖不住 640×900 的视口中点）', () => {
    // R1：面板顶缘 = 顶栏 79 + 360 = 439 < 450 ⇒ 中点被盖 11px。
    const r1PanelTop = NARROW_TOPBAR_MEASURED_PX + NARROW_VIEWPORT_H_PX * 0.4;
    expect(r1PanelTop).toBeLessThan(NARROW_VIEWPORT_H_PX);
    // R2：面板顶缘必须越过「中点 + 单位本体半高」。
    const r2PanelTop = battleReservedHeightPx(NARROW_VIEWPORT_H_PX, NARROW_TOPBAR_MEASURED_PX);
    expect(r2PanelTop).toBeGreaterThanOrEqual(
      NARROW_VIEWPORT_H_PX * 0.5 + BATTLE_UNIT_SPRITE_HALF_H_PX,
    );
    expect(r2PanelTop).toBeGreaterThan(r1PanelTop);
  });

  test('样式表刻度与公式一致（--hud-battle-sprite-half-h + calc(50cqh + …)）', () => {
    expect(MAIN_SCREEN_STYLE).toContain(
      `--hud-battle-sprite-half-h: ${BATTLE_UNIT_SPRITE_HALF_H_PX}px;`,
    );
    expect(MAIN_SCREEN_STYLE).toContain(
      '--hud-battle-min-h: calc(50cqh + var(--hud-battle-sprite-half-h));',
    );
    // 旧的 40cqh 写法不许再出现（刻度单源：只有一个公式）。
    expect(MAIN_SCREEN_STYLE).not.toContain('--hud-battle-min-h: 40cqh;');
  });

  test('用法只在窄屏容器查询里（宽屏逐项不变）', () => {
    const narrowStart = MAIN_SCREEN_STYLE.indexOf('@container (max-width: 700px)');
    expect(narrowStart).toBeGreaterThan(-1);
    expect(MAIN_SCREEN_STYLE.slice(narrowStart)).toContain('margin-top: var(--hud-battle-min-h);');
    expect(MAIN_SCREEN_STYLE.slice(0, narrowStart)).not.toContain('margin-top: var(--hud-battle-min-h);');
  });
});

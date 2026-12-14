/**
 * 单测：布局计划 planRegionLayout 的三档策略（task_1797208212809_39）。
 *
 * why 单独成文件：几何边界回归（task-building-layout-bounds.test.ts）只用**基线已有**的导出，
 *   这样它能在修复前直接跑红（编译通过、断言失败）—— 红的证据必须是几何断言本身，
 *   不能是「新导出不存在导致整个 suite 编译不过」。
 *
 * @jest-environment node
 */

import { BUILDING_COLUMNS, BUILDING_ROWS, BUILDING_SIZE, planRegionLayout } from '../objects/task-building';

/** 默认战场（3200×2400）下一个地块格的内缩矩形：409.14 × 432。 */
const REGION_WIDTH = 3200 / 7 - 48;
const REGION_HEIGHT = 2400 / 5 - 48;

describe('planRegionLayout：三档策略的布局计划（task_1797208212809_39）', () => {
  test('≤ 12 个任务：走首屏（4 列 × 3 行），单页装得下', () => {
    for (const count of [0, 1, 5, 12]) {
      const plan = planRegionLayout(count, REGION_WIDTH, REGION_HEIGHT);
      expect(plan.columns).toBe(BUILDING_COLUMNS);
      expect(plan.pageRows).toBe(BUILDING_ROWS);
      expect(plan.pages).toBe(1);
    }
  });

  test('13 ~ 单页容量：单页收敛（扩列/扩行），仍是一页', () => {
    const plan = planRegionLayout(13, REGION_WIDTH, REGION_HEIGHT);
    expect(plan.pages).toBe(1);
    expect(plan.columns).toBeGreaterThanOrEqual(BUILDING_COLUMNS);
    expect(plan.pageRows).toBeGreaterThanOrEqual(BUILDING_ROWS);
    // 列数上限 = floor(页宽 / 占地)、行数上限 = floor(页高 / 占地)：行距恒 ≥ 占地 ⇒ 不重叠。
    expect(plan.columns).toBeLessThanOrEqual(Math.floor(REGION_WIDTH / BUILDING_SIZE));
    expect(plan.pageRows).toBeLessThanOrEqual(Math.floor(REGION_HEIGHT / BUILDING_SIZE));
    expect(plan.pageCapacity).toBeGreaterThanOrEqual(13);
  });

  test('超单页容量：分页（页数向上取整，末页可不满 ⇒ 一个任务都不丢）', () => {
    const plan = planRegionLayout(100, REGION_WIDTH, REGION_HEIGHT);
    expect(plan.pages).toBeGreaterThan(1);
    expect(plan.pages * plan.pageCapacity).toBeGreaterThanOrEqual(100);
  });

  test('页矩形随区域尺寸变化：区域越小 ⇒ 单页容量越小（占地是硬约束）', () => {
    const big = planRegionLayout(40, REGION_WIDTH, REGION_HEIGHT);
    const small = planRegionLayout(40, REGION_WIDTH / 2, REGION_HEIGHT / 2);
    expect(small.pageCapacity).toBeLessThan(big.pageCapacity);
  });
});

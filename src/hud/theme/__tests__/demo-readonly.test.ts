/**
 * 演示模式的业务写命令守门（@since task_254_01 R2）。
 *
 * 覆盖：
 *   - 角色档案写命令一律拦截：R1 新增的 `character.model.update`（绑定 / 解绑角色级模型）
 *     与既有的 `character.name.update` 同一口径；
 *   - 视图类命令（选择单位）不拦截 —— 演示模式只冻结业务写，不冻结导航 / 选择 / 相机 / 皮肤。
 *
 * 口径说明：为什么把 `character.model.update` 钉进守门清单 ——
 *   它与 `character.name.update` / `character.delete` 一样是**角色档案的写命令**：
 *   演示模式下角色档案是只读的，任何绑定 / 解绑都不该发出去（发出去就等于在演示里改了档）。
 *   注意本条**不断言**这条命令今天有没有 HUD 入口（task_254_01 不新增 HUD 入口）；
 *   守门清单按命令**类型**冻结，与谁会发它无关 —— 将来有入口时自动生效。
 */

import type { HudCommand } from '../../../core/types';
import { isDemoWriteCommand } from '../demo-readonly';

describe('演示模式 · 业务写命令守门（demo-readonly）', () => {
  test('角色档案写命令：R1 新增的 character.model.update 一律拦截（解绑 payload 也拦）', () => {
    expect(isDemoWriteCommand({ type: 'character.model.update', characterId: 'c', model: null })).toBe(true);
    expect(
      isDemoWriteCommand({ type: 'character.model.update', characterId: 'c', model: 'minimax/MiniMax-M4' }),
    ).toBe(true);
  });

  test('既有角色档案写命令：character.name.update 仍然拦截（同一口径）', () => {
    expect(isDemoWriteCommand({ type: 'character.name.update', characterId: 'c', name: 'Neo' })).toBe(true);
  });

  test('视图类命令不拦截：演示模式只冻结业务写，导航 / 选择照常', () => {
    expect(isDemoWriteCommand({ type: 'unit.select', unitIds: ['unit-1'], mode: 'set' })).toBe(false);
  });
});

/**
 * 单位帧序推进的单测（@since mission_1796651148231_6，task-214 线 §4.2）。
 *
 * 钉死三件事：
 *   ① **原地踏步的修复**：位移 ⇒ 走路行；静止（在线无位移）⇒ idle 行（不播走路帧）；
 *      离线 ⇒ sit 行；相位行（emote / hurt）优先于 idle。
 *   ② **各分组的拍子语义**：walk 每拍一帧循环、idle 每 8 拍换一次姿势、
 *      emote 每拍一帧循环、hurt 放完停在最后一帧、sit 不推进。
 *   ③ 帧名与落位：帧名带分组前缀（walk 无前缀 / idle 'i' / emote 'e' / hurt 'h' 无方向段 / sit 's'）。
 *
 * why 单测放这里（而不是 unit-layer.ts 里）：unit-layer 的 advanceFrames 是 Phaser 私有方法，
 *   没法在 jsdom 里驱动；帧序逻辑抽成了纯模块（unit-frame-runner.ts），这里直接引它。
 */

import {
  UNIT_IDLE_ADVANCE_EVERY,
  UNIT_SHEET_ROWS,
  type UnitFrameGroup,
} from '../unit-sprite-sheet';
import {
  advanceUnitFrames,
  bandSlotFor,
  frameGroupFor,
  initialUnitFrameState,
  phaseRowFor,
  unitFrameNameFor,
} from '../unit-frame-runner';

/** 五组齐备的可用分组（旧缓存带只有 walk + idle）。 */
const ALL_GROUPS: readonly UnitFrameGroup[] = ['walk', 'idle', 'emote', 'hurt', 'sit'];
/** 旧烘焙缓存带：只有走路与 idle（8 行）。 */
const LEGACY_GROUPS: readonly UnitFrameGroup[] = ['walk', 'idle'];

describe('帧分组选择（原地踏步修复）', () => {
  test('正在位移 ⇒ 走路行（相位让位）', () => {
    expect(
      frameGroupFor({ phase: 'running', online: true, moving: true, available: ALL_GROUPS }),
    ).toBe('walk');
    expect(
      frameGroupFor({ phase: 'awaiting_approval', online: true, moving: true, available: ALL_GROUPS }),
    ).toBe('walk');
  });

  test('在线且静止 ⇒ idle 行（不播走路帧 —— 原地踏步的老毛病在此钉死）', () => {
    expect(frameGroupFor({ phase: 'none', online: true, moving: false, available: ALL_GROUPS })).toBe(
      'idle',
    );
    expect(
      frameGroupFor({ phase: 'running', online: true, moving: false, available: ALL_GROUPS }),
    ).toBe('idle');
  });

  test('离线 ⇒ sit 行（不动了）；旧缓存带没有 sit ⇒ 回落到 idle', () => {
    expect(frameGroupFor({ phase: 'none', online: false, moving: false, available: ALL_GROUPS })).toBe(
      'sit',
    );
    expect(
      frameGroupFor({ phase: 'none', online: false, moving: false, available: LEGACY_GROUPS }),
    ).toBe('idle');
  });

  test('相位 ⇒ 行：等裁决播 emote、失败播 hurt', () => {
    expect(
      frameGroupFor({ phase: 'awaiting_approval', online: true, moving: false, available: ALL_GROUPS }),
    ).toBe('emote');
    expect(
      frameGroupFor({ phase: 'failed', online: true, moving: false, available: ALL_GROUPS }),
    ).toBe('hurt');
  });

  test('相位要的行不在带里（素材缺 / 旧缓存）⇒ 回落到 idle，不切空帧', () => {
    // 旧带没有 emote ⇒ 待裁决回落 idle。
    expect(
      frameGroupFor({ phase: 'awaiting_approval', online: true, moving: false, available: LEGACY_GROUPS }),
    ).toBe('idle');
    // 连 idle 都没有 ⇒ 走路（总得有个帧）。
    expect(
      frameGroupFor({ phase: 'none', online: true, moving: false, available: ['walk'] }),
    ).toBe('walk');
  });

  test('相位 → 行查表：none 没有专属行', () => {
    expect(phaseRowFor('none')).toBeNull();
    expect(phaseRowFor('queued')).toBe('idle');
    expect(phaseRowFor('running')).toBe('idle');
    expect(phaseRowFor('awaiting_approval')).toBe('emote');
    expect(phaseRowFor('completed')).toBe('idle');
    expect(phaseRowFor('failed')).toBe('hurt');
    expect(phaseRowFor('cancelled')).toBe('sit');
  });
});

describe('帧序推进', () => {
  test('走路：每拍一帧，循环；顺手把 idle 拍子归零', () => {
    let state = initialUnitFrameState();
    state = advanceUnitFrames(state, 'walk');
    expect(state.index.walk).toBe(1);
    state = advanceUnitFrames(state, 'walk');
    expect(state.index.walk).toBe(2);
    // 走满一圈后回到 0。
    for (let i = 0; i < 6; i += 1) state = advanceUnitFrames(state, 'walk');
    expect(state.index.walk).toBe(0);
    // idle 拍子被走路清零。
    const ticked = advanceUnitFrames({ ...initialUnitFrameState(), idleTick: 5 }, 'walk');
    expect(ticked.idleTick).toBe(0);
  });

  test('idle：每拍只加 idle 拍子，走满 8 拍才换一次姿势', () => {
    let state = initialUnitFrameState();
    for (let i = 0; i < UNIT_IDLE_ADVANCE_EVERY - 1; i += 1) {
      state = advanceUnitFrames(state, 'idle');
      // 姿势还没换。
      expect(state.index.idle).toBe(0);
    }
    expect(state.idleTick).toBe(UNIT_IDLE_ADVANCE_EVERY - 1);
    state = advanceUnitFrames(state, 'idle');
    // 走满一圈 ⇒ 换姿势。
    expect(state.idleTick).toBe(0);
    expect(state.index.idle).toBe(1);
  });

  test('emote：每拍一帧，循环', () => {
    let state = initialUnitFrameState();
    state = advanceUnitFrames(state, 'emote');
    expect(state.index.emote).toBe(1);
    state = advanceUnitFrames(state, 'emote');
    expect(state.index.emote).toBe(2);
  });

  test('hurt：放完停在最后一帧，不循环重播', () => {
    let state = initialUnitFrameState();
    // hurt 的帧序有 6 列（ANIMATION_CONFIGS.hurt.cycle）。
    for (let i = 0; i < 5; i += 1) state = advanceUnitFrames(state, 'hurt');
    expect(state.hurtDone).toBe(false);
    expect(state.index.hurt).toBe(5);
    state = advanceUnitFrames(state, 'hurt');
    expect(state.hurtDone).toBe(true);
    // 放完后再推 ⇒ 状态不变（不重播）。
    const after = advanceUnitFrames(state, 'hurt');
    expect(after).toBe(state);
  });

  test('sit：静态，不推进', () => {
    const state = initialUnitFrameState();
    const next = advanceUnitFrames(state, 'sit');
    expect(next).toBe(state);
  });
});

describe('帧名与落位', () => {
  test('帧名带分组前缀（walk 无前缀 / idle i / emote e / hurt h / sit s）', () => {
    // 帧名列号由「状态里的帧序步数」决定（unitFrameNameFor 读 state.index）。
    const base = initialUnitFrameState();
    const withIndex = (group: UnitFrameGroup, step: number) => ({
      ...base,
      index: { ...base.index, [group]: step },
    });
    expect(unitFrameNameFor(withIndex('walk', 2), 'walk', 2)).toBe('2-3');
    expect(unitFrameNameFor(withIndex('idle', 2), 'idle', 2)).toBe('i2-1');
    expect(unitFrameNameFor(withIndex('emote', 10), 'emote', 0)).toBe('e0-2');
    expect(unitFrameNameFor(withIndex('sit', 0), 'sit', 3)).toBe('s3-0');
    // hurt 不分方向 ⇒ 帧名里没有方向段。
    expect(unitFrameNameFor(withIndex('hurt', 5), 'hurt', 2)).toBe('h5');
  });

  test('落位与精灵带行偏移一致（各组行段首尾相接，总高 17 行）', () => {
    let expected = 0;
    for (const group of ALL_GROUPS) {
      const slot = bandSlotFor(group);
      expect(slot).not.toBeNull();
      if (!slot) throw new Error(`${group} 没有落位`);
      expect(slot.startRow).toBe(expected);
      expect(slot.rows).toBeGreaterThan(0);
      expected += slot.rows;
    }
    expect(expected).toBe(UNIT_SHEET_ROWS);
  });
});

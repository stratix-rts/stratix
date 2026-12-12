/**
 * 单测：**回放化身吃站位投影**（mission_1796651148231_9 的 R2 补测）。
 *
 * 为什么要有这份用例：
 *   投影本身（world/objects/pose-projection）上一轮已有 16 条用例，但**消费端**
 *   —— 化身怎么把「拍里带的站位」变成屏幕上的落位 —— 上一轮**没有用例**。
 *   这一段是投影能不能被看见的最后一环：
 *     拍带 pose → ReplayBoard.apply 存下 pose → replayAvatarPosition 按 pose 落位。
 *   任一环被改坏（优先级调回、pose 没存下），画面上表现为「回放化身不站在投影位置」，
 *   而投影侧的用例全绿 ⇒ 缺口就在这里。本文件把这条链钉住。
 *
 * 覆盖：
 *   ① 拍带 pose ⇒ ReplayBoard.apply 把它存进化身状态（不丢）；
 *   ② 落位优先级：**投影 > 真实单位位置 > 稳定槽位**；
 *   ③ 没带 pose ⇒ 老口径逐字不变（真实单位位置优先，其次稳定槽位）。
 */

import type { Bounds, Point, ReplayBeat, UnitPose } from '../../../core/types';

import { ReplayBoard, replayAvatarPosition, replaySlotPosition } from '../replay-board';

const BOUNDS: Bounds = { x: 0, y: 0, width: 3200, height: 2400 };

const POSE: UnitPose = { x: 111, y: 222, source: 'projected', phase: 'running' };

/** 一个带站位的化身（落位函数的入参形状）。 */
function avatar(pose?: UnitPose): {
  characterId: string;
  phase: 'spawn';
  slotIndex: number;
  at: number;
  label: string;
  pose?: UnitPose;
} {
  return {
    characterId: 'ch_a',
    phase: 'spawn',
    slotIndex: 3,
    at: 1_000,
    label: '',
    ...(pose ? { pose } : {}),
  };
}

describe('回放化身吃站位投影', () => {
  test('拍带 pose ⇒ ReplayBoard.apply 把站位存进化身状态（不丢）', () => {
    const board = new ReplayBoard();
    const beat: ReplayBeat = {
      at: 1_000,
      kind: 'spawn',
      characterId: 'ch_a',
      pose: POSE,
    };
    const applied = board.apply(beat);
    expect(applied?.pose).toEqual(POSE);
  });

  test('拍不带 pose ⇒ 化身状态里没有站位（老路径不变）', () => {
    const board = new ReplayBoard();
    const applied = board.apply({ at: 1_000, kind: 'spawn', characterId: 'ch_a' });
    expect(applied?.pose).toBeUndefined();
  });

  test('落位优先级：投影 > 真实单位位置 > 稳定槽位', () => {
    const unitPosition: Point = { x: 500, y: 600 };
    // ① 投影在场 ⇒ 站投影位置（真实单位位置与槽位都被压住）。
    expect(replayAvatarPosition(avatar(POSE), unitPosition, BOUNDS)).toEqual({ x: 111, y: 222 });
    expect(replayAvatarPosition(avatar(POSE), null, BOUNDS)).toEqual({ x: 111, y: 222 });
    // ② 没有投影但角色还在战场 ⇒ 老口径（真实单位位置）。
    expect(replayAvatarPosition(avatar(), unitPosition, BOUNDS)).toEqual({ x: 500, y: 600 });
    // ③ 投影没有、角色也不在场 ⇒ 稳定槽位。
    expect(replayAvatarPosition(avatar(), null, BOUNDS)).toEqual(replaySlotPosition(3, BOUNDS));
  });

  test('投影来源不改变落位口径（pinned 与 projected 都照投影走）', () => {
    const pinned: UnitPose = { x: 1, y: 2, source: 'pinned', phase: 'queued' };
    expect(replayAvatarPosition(avatar(pinned), { x: 9, y: 9 }, BOUNDS)).toEqual({ x: 1, y: 2 });
  });
});

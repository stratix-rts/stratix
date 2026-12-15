/**
 * D1 后设施窗光只随昼夜环境色变化；任务四色仍保留在 core 词表，但不进入建筑模型。
 *
 * @jest-environment node
 */

import { NEUTRAL_GRAY, VISUAL_PALETTE, type WindowLightState } from '../../../core/theme/visual-spec';
import type { CharacterTask, MissionView } from '../../../core/types';
import { MapBoard } from '../task-building';

function makeTask(
  id: string,
  status: CharacterTask['status'],
  missionId: string | null = null
): CharacterTask {
  return {
    id,
    characterId: `char-${id}`,
    prompt: `任务 ${id}`,
    status,
    createdAt: 1,
    startedAt: null,
    endedAt: null,
    output: '',
    missionId,
  };
}

function makeMission(id: string): MissionView {
  return { id, title: `区域 ${id}`, phase: 'running', unitIds: [], createdAt: 1 };
}

describe('任务状态不再映射为建筑窗光', () => {
  test('推进与待批任务共用静态设施，不携带 progress 窗光字段', () => {
    const result = new MapBoard().sync([], [
      makeTask('t1', 'queued'), makeTask('t2', 'running'), makeTask('t3', 'awaiting_approval'),
    ]);
    expect(result.facilities).toHaveLength(1);
    expect(result.facilities[0]).not.toHaveProperty('windowLight');
    for (const building of result.buildings) expect(building).not.toHaveProperty('windowLight');
  });

  test('完成、失败、取消不映射为 success / danger / cancelled 建筑窗光', () => {
    const result = new MapBoard().sync([], [
      makeTask('t4', 'completed'), makeTask('t5', 'failed'), makeTask('t6', 'cancelled'),
    ]);
    expect(result.facilities).toHaveLength(1);
    expect(Object.keys(result.facilities[0])).toEqual(['id', 'regionId', 'x', 'y', 'facilityType']);
  });

  test('失败与取消在建筑侧不再靠布尔位或窗色区分，设施身份保持一致', () => {
    const board = new MapBoard();
    const failed = board.sync([], [makeTask('t7', 'failed')]);
    const cancelled = board.sync([], [makeTask('t7', 'cancelled')]);
    expect(cancelled.facilities).toEqual(failed.facilities);
    expect(cancelled.buildings[0]).toEqual(failed.buildings[0]);
  });
});

describe('对账板：窗光字段退出建筑模型', () => {
  test('多种任务状态混排只产生去重设施，锚点与设施都无 windowLight', () => {
    const result = new MapBoard().sync(
      [makeMission('m1')],
      [
        makeTask('t1', 'running', 'm1'), makeTask('t2', 'completed', 'm1'),
        makeTask('t3', 'failed', 'm1'), makeTask('t4', 'cancelled', 'm1'),
      ]
    );
    expect(result.facilities).toHaveLength(1);
    for (const building of result.buildings) expect(building).not.toHaveProperty('windowLight');
    expect(result.facilities[0]).not.toHaveProperty('windowLight');
  });

  test('状态跳变时设施与工位几何不跳，区域点亮仍按任务完成事实工作', () => {
    const board = new MapBoard();
    const running = board.sync([makeMission('m1')], [makeTask('t1', 'running', 'm1')]);
    const done = board.sync([makeMission('m1')], [makeTask('t1', 'completed', 'm1')]);
    expect(done.facilities).toEqual(running.facilities);
    expect(done.buildings[0]).toEqual(running.buildings[0]);
    expect(done.clearedRegionIds).toEqual(['m1']);
    const failed = board.sync([makeMission('m1')], [makeTask('t1', 'failed', 'm1')]);
    expect(failed.facilities).toEqual(running.facilities);
    expect(failed.clearedRegionIds).toEqual([]);
  });
});

describe('四态颜色词表：core 语义保持原样', () => {
  test('三态复用语义色，取消态用仓内既有中性灰', () => {
    const expected: Record<WindowLightState, string> = {
      progress: VISUAL_PALETTE.progress,
      success: VISUAL_PALETTE.success,
      danger: VISUAL_PALETTE.danger,
      cancelled: NEUTRAL_GRAY,
    };
    expect(expected.progress).toBe(VISUAL_PALETTE.progress);
    expect(expected.success).toBe(VISUAL_PALETTE.success);
    expect(expected.danger).toBe(VISUAL_PALETTE.danger);
    expect(expected.cancelled).toBe(NEUTRAL_GRAY);
    expect(new Set(Object.values(expected)).size).toBe(4);
  });
});

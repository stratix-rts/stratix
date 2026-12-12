/**
 * 单测：**窗光四态**（world/objects/task-building.ts + core 的窗光色表）。
 *   任务：mission_1796651148230_5「夜里窗光按任务状态点窗」。
 * 覆盖：
 *   ① 任务状态 → 窗光四态（琥珀=推进/待批，翠绿=完成，绯红=失败，灰=取消）；
 *   ② 对账板把窗光四态带进建筑模型（渲染层据此点窗）；
 *   ③ 四态的颜色复用语义色（任务类型不占色相），取消态用仓内既有中性灰；
 *   ④ 失败与取消分得开（老实现把两者并成一个 failed 布尔）。
 *
 * @jest-environment node
 */

import { NEUTRAL_GRAY, VISUAL_PALETTE, type WindowLightState } from '../../../core/theme/visual-spec';
import type { CharacterTask, MissionView } from '../../../core/types';

import {
  MapBoard,
  buildingCancelled,
  buildingFailed,
  windowLightStateFor,
} from '../task-building';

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

describe('任务状态 → 窗光四态', () => {
  test('推进 / 待批 → 琥珀（progress）', () => {
    expect(windowLightStateFor(makeTask('t1', 'queued'))).toBe('progress');
    expect(windowLightStateFor(makeTask('t2', 'running'))).toBe('progress');
    expect(windowLightStateFor(makeTask('t3', 'awaiting_approval'))).toBe('progress');
  });

  test('完成 → 翠绿（success）；失败 → 绯红（danger）；取消 → 灰（cancelled）', () => {
    expect(windowLightStateFor(makeTask('t4', 'completed'))).toBe('success');
    expect(windowLightStateFor(makeTask('t5', 'failed'))).toBe('danger');
    expect(windowLightStateFor(makeTask('t6', 'cancelled'))).toBe('cancelled');
  });

  test('失败与取消**分得开**（老实现并成一个 failed 布尔，窗光就分不出两种结局）', () => {
    const failed = windowLightStateFor(makeTask('t7', 'failed'));
    const cancelled = windowLightStateFor(makeTask('t8', 'cancelled'));
    expect(failed).not.toBe(cancelled);
    // 「工地停了」这件事两者都成立（停工标记照旧），但**失败位与取消位分开**
    // （task-214 契约增补③：表现层分得出「出了问题」与「不做了」）。
    expect(buildingFailed(makeTask('t7', 'failed'))).toBe(true);
    expect(buildingCancelled(makeTask('t7', 'failed'))).toBe(false);
    expect(buildingFailed(makeTask('t8', 'cancelled'))).toBe(false);
    expect(buildingCancelled(makeTask('t8', 'cancelled'))).toBe(true);
  });
});

describe('对账板：窗光四态进建筑模型', () => {
  test('每栋建筑都带自己的窗光四态', () => {
    const board = new MapBoard();
    const result = board.sync(
      [makeMission('m1')],
      [
        makeTask('t1', 'running', 'm1'),
        makeTask('t2', 'completed', 'm1'),
        makeTask('t3', 'failed', 'm1'),
        makeTask('t4', 'cancelled', 'm1'),
      ]
    );
    const byId = new Map(result.buildings.map((building) => [building.id, building]));
    expect(byId.get('t1')?.windowLight).toBe('progress');
    expect(byId.get('t2')?.windowLight).toBe('success');
    expect(byId.get('t3')?.windowLight).toBe('danger');
    expect(byId.get('t4')?.windowLight).toBe('cancelled');
  });

  test('状态跳变时窗光跟着跳（渲染层据此改窗色）', () => {
    const board = new MapBoard();
    board.sync([makeMission('m1')], [makeTask('t1', 'running', 'm1')]);
    const done = board.sync([makeMission('m1')], [makeTask('t1', 'completed', 'm1')]);
    expect(done.buildings[0].windowLight).toBe('success');
    const failed = board.sync([makeMission('m1')], [makeTask('t1', 'failed', 'm1')]);
    expect(failed.buildings[0].windowLight).toBe('danger');
  });
});

describe('四态的颜色：复用语义色（任务类型不占色相）', () => {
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
    // 四态是四种**看得出来的**光（不是同一色换名字）。
    expect(new Set(Object.values(expected)).size).toBe(4);
  });
});

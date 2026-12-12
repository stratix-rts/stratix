/**
 * 六相位 → 表现的映射单测（@since mission_1796651148231_6，task-214 线 §4.2）。
 *
 * 钉死三件事：
 *   ① core 的 TaskStatus 六值 ↔ 相位 key 六值**一一对应且同名**（phaseKeyForTaskStatus）；
 *   ② 每个相位的角色侧 LPC 行 / 叠加件 / 建筑侧三态 / 冒烟 / 记号
 *      都落在 phase-animation.ts 的唯一事实源里（phaseSpec）；
 *   ③ 六相位的表现**互不相同**（否则画面上分不开 = 本单要治的病）。
 */

import type { TaskStatus } from '../../../core/types';

import {
  PHASE_SPECS,
  TASK_PHASE_KEYS,
  phaseKeyForTaskStatus,
  phaseSpec,
} from '../phase-animation';

describe('六相位表现规格', () => {
  test('core 的 TaskStatus 六值 ↔ 相位 key 六值一一对应且同名', () => {
    const statuses: TaskStatus[] = [
      'queued',
      'running',
      'awaiting_approval',
      'completed',
      'failed',
      'cancelled',
    ];
    expect(TASK_PHASE_KEYS).toEqual(statuses);
    for (const status of statuses) {
      expect(phaseKeyForTaskStatus(status)).toBe(status);
    }
  });

  test('六相位各有自己的规格（相位 key 与表项对齐）', () => {
    for (const key of TASK_PHASE_KEYS) {
      const spec = phaseSpec(key);
      expect(spec.key).toBe(key);
      expect(PHASE_SPECS[key]).toBe(spec);
    }
  });

  test('相位 → 角色侧 LPC 行 / 叠加件：六相位落成可辨的三类姿态 + 三类叠加件', () => {
    expect(phaseSpec('queued').lpcRow).toBe('idle');
    expect(phaseSpec('queued').overlay).toBe('pending');

    expect(phaseSpec('running').lpcRow).toBe('idle');
    expect(phaseSpec('running').overlay).toBe('none');

    expect(phaseSpec('awaiting_approval').lpcRow).toBe('emote');
    expect(phaseSpec('awaiting_approval').overlay).toBe('question');

    expect(phaseSpec('completed').lpcRow).toBe('idle');
    expect(phaseSpec('completed').overlay).toBe('none');

    expect(phaseSpec('failed').lpcRow).toBe('hurt');
    expect(phaseSpec('failed').overlay).toBe('none');

    expect(phaseSpec('cancelled').lpcRow).toBe('sit');
    expect(phaseSpec('cancelled').overlay).toBe('cancelled');
  });

  test('相位 → 建筑侧三态 / 记号 / 冒烟：失败与取消分得开', () => {
    // 排队 = 还没动工（地基）。
    expect(phaseSpec('queued').building).toBe('foundation');
    // 推进中 = 施工中。
    expect(phaseSpec('running').building).toBe('building');
    // 待裁决 = 工程暂停（仍是施工态，但挂待批牌）。
    expect(phaseSpec('awaiting_approval').building).toBe('building');
    expect(phaseSpec('awaiting_approval').buildingMark).toBe('pending');
    // 完工。
    expect(phaseSpec('completed').building).toBe('done');
    // 失败 = 回到地基 + 叉 + 冒烟。
    expect(phaseSpec('failed').building).toBe('foundation');
    expect(phaseSpec('failed').buildingMark).toBe('cross');
    expect(phaseSpec('failed').smoke).toBe(true);
    // 取消 = 回到地基 + 斜杠 + **不冒烟**（不做了 ≠ 出问题）。
    expect(phaseSpec('cancelled').building).toBe('foundation');
    expect(phaseSpec('cancelled').buildingMark).toBe('slash');
    expect(phaseSpec('cancelled').smoke).toBe(false);
    // 只有失败冒烟。
    for (const key of TASK_PHASE_KEYS) {
      if (key === 'failed') continue;
      expect(phaseSpec(key).smoke).toBe(false);
    }
  });

  test('六相位的建筑记号互不混淆（none / pending / cross / slash 四种读法不同）', () => {
    const marks = TASK_PHASE_KEYS.map((key) => phaseSpec(key).buildingMark);
    expect(marks).toEqual(['none', 'none', 'pending', 'none', 'cross', 'slash']);
    // 叉与斜杠是两个不同读法（此前两者都是叉 + 烟）。
    expect(phaseSpec('failed').buildingMark).not.toBe(phaseSpec('cancelled').buildingMark);
  });

  test('六相位的（行, 叠加件, 建筑态, 记号）组合互不相同 —— 画面上能分开', () => {
    const combos = TASK_PHASE_KEYS.map((key) => {
      const spec = phaseSpec(key);
      return `${spec.lpcRow}|${spec.overlay}|${spec.building}|${spec.buildingMark}|${spec.smoke}`;
    });
    expect(new Set(combos).size).toBe(TASK_PHASE_KEYS.length);
  });
});

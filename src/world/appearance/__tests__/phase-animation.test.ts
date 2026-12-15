/**
 * 六相位 → 表现的映射单测（@since mission_1796651148231_6，task-214 线 §4.2）。
 *
 * 钉死三件事：
 *   ① core 的 TaskStatus 六值 ↔ 相位 key 六值**一一对应且同名**（phaseKeyForTaskStatus）；
 *   ② 每个相位的角色侧 LPC 行与头顶叠加件都落在 phase-animation.ts 的
 *      唯一事实源里（phaseSpec）；D1 后建筑不再承接任务相位；
 *   ③ 六相位的角色表现按姿态与叠加件可辨，建筑输出不含相位字段。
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

  test('相位规格不再携带建筑三态、建筑记号或冒烟字段', () => {
    for (const key of TASK_PHASE_KEYS) {
      expect(phaseSpec(key)).not.toHaveProperty('building');
      expect(phaseSpec(key)).not.toHaveProperty('buildingMark');
      expect(phaseSpec(key)).not.toHaveProperty('smoke');
    }
  });

  test('失败与取消仍在单位姿态和叠加件上分开', () => {
    expect(phaseSpec('failed').lpcRow).toBe('hurt');
    expect(phaseSpec('failed').overlay).toBe('none');
    expect(phaseSpec('cancelled').lpcRow).toBe('sit');
    expect(phaseSpec('cancelled').overlay).toBe('cancelled');
  });

  test('六相位只按单位（行, 叠加件）组合表达，不再拼接建筑态', () => {
    const combos = TASK_PHASE_KEYS.map((key) => {
      const spec = phaseSpec(key);
      return `${spec.lpcRow}|${spec.overlay}`;
    });
    expect(combos).toEqual([
      'idle|pending',
      'idle|none',
      'emote|question',
      'idle|none',
      'hurt|none',
      'sit|cancelled',
    ]);
    expect(new Set(combos).size).toBe(5);
  });
});

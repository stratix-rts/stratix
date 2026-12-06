/**
 * 测试职责：**任务事件 → 个性动作 / 口头禅的演出提示**（@since task_210_03_02）。
 *   输入：被测模块 src/world/objects/personality-cue.ts（纯函数，零 IO）。
 *   覆盖：动作与事件相位的映射（敬礼=开工 / 转圈=完工 / 挠头=搞砸）、
 *   相位跳变闸门（unchanged / cleared 不演）、口头禅取值。
 * 输出：断言（无返回值）。
 * 禁止事项：
 *   1. 在本文件实现映射逻辑 —— 映射口径在 core/theme/personality.ts 与本被测模块；
 *   2. import phaser —— 本层是纯函数（node 单测直接跑）。
 */

import type { PersonalityGestureKind, PersonalityProfile } from '../../core/theme/personality';
import type { TaskPhaseTransition } from '../appearance/task-animation';
import type { TaskFxPhase } from '../objects/task-fx';
import { completionLineFor, gestureCueFor, snapshotGestureCueFor } from '../objects/personality-cue';

/** 造一份只声明了动作的画像。 */
function profileOf(gesture: PersonalityGestureKind): PersonalityProfile {
  return { catchphrase: null, gesture };
}

/** 四个事件相位（TaskFxPhase 全集）。 */
const PHASES: readonly TaskFxPhase[] = ['started', 'completed', 'failed', 'awaiting_approval'];

/** 三种动作（PersonalityGestureKind 全集）。 */
const GESTURES: readonly PersonalityGestureKind[] = ['salute', 'twirl', 'scratch'];

/** 相位确实发生了跳变时的迁移结果（都会演）。 */
const JUMPING: readonly TaskPhaseTransition[] = [
  'seeded',
  'entered-running',
  'entered-completed',
  'entered-failed',
];

describe('gestureCueFor：动作与事件相位的映射', () => {
  test('敬礼只在 started 上演', () => {
    expect(gestureCueFor(profileOf('salute'), 'started', 'entered-running')).toBe('salute');
    expect(gestureCueFor(profileOf('salute'), 'completed', 'entered-completed')).toBeNull();
    expect(gestureCueFor(profileOf('salute'), 'failed', 'entered-failed')).toBeNull();
    expect(gestureCueFor(profileOf('salute'), 'awaiting_approval', 'seeded')).toBeNull();
  });

  test('转圈只在 completed 上演', () => {
    expect(gestureCueFor(profileOf('twirl'), 'completed', 'entered-completed')).toBe('twirl');
    expect(gestureCueFor(profileOf('twirl'), 'started', 'entered-running')).toBeNull();
    expect(gestureCueFor(profileOf('twirl'), 'failed', 'entered-failed')).toBeNull();
    expect(gestureCueFor(profileOf('twirl'), 'awaiting_approval', 'seeded')).toBeNull();
  });

  test('挠头只在 failed 上演', () => {
    expect(gestureCueFor(profileOf('scratch'), 'failed', 'entered-failed')).toBe('scratch');
    expect(gestureCueFor(profileOf('scratch'), 'started', 'entered-running')).toBeNull();
    expect(gestureCueFor(profileOf('scratch'), 'completed', 'entered-completed')).toBeNull();
    expect(gestureCueFor(profileOf('scratch'), 'awaiting_approval', 'seeded')).toBeNull();
  });

  test('awaiting_approval 永不触发（挂起不是任何动作的上演时刻）', () => {
    for (const gesture of GESTURES) {
      expect(gestureCueFor(profileOf(gesture), 'awaiting_approval', 'seeded')).toBeNull();
      expect(gestureCueFor(profileOf(gesture), 'awaiting_approval', 'entered-running')).toBeNull();
    }
  });

  test('九宫格：每个动作在每个相位上的判定都是唯一的', () => {
    for (const gesture of GESTURES) {
      const hits = PHASES.filter((phase) => gestureCueFor(profileOf(gesture), phase, 'seeded') !== null);
      expect(hits).toHaveLength(1);
    }
  });
});

describe('gestureCueFor：相位跳变闸门', () => {
  test('unchanged → null（同一事件被两路各送一次时只演一次）', () => {
    expect(gestureCueFor(profileOf('salute'), 'started', 'unchanged')).toBeNull();
    expect(gestureCueFor(profileOf('twirl'), 'completed', 'unchanged')).toBeNull();
    expect(gestureCueFor(profileOf('scratch'), 'failed', 'unchanged')).toBeNull();
  });

  test('cleared → null（相位被撤了，不是演出的时刻）', () => {
    expect(gestureCueFor(profileOf('salute'), 'started', 'cleared')).toBeNull();
    expect(gestureCueFor(profileOf('twirl'), 'completed', 'cleared')).toBeNull();
    expect(gestureCueFor(profileOf('scratch'), 'failed', 'cleared')).toBeNull();
  });

  test('seeded / entered-* → 有值（确实发生了跳变就演）', () => {
    for (const transition of JUMPING) {
      expect(gestureCueFor(profileOf('salute'), 'started', transition)).toBe('salute');
      expect(gestureCueFor(profileOf('twirl'), 'completed', transition)).toBe('twirl');
      expect(gestureCueFor(profileOf('scratch'), 'failed', transition)).toBe('scratch');
    }
  });
});

describe('gestureCueFor：没声明就不演', () => {
  test('profile 为 undefined → null', () => {
    for (const phase of PHASES) {
      expect(gestureCueFor(undefined, phase, 'seeded')).toBeNull();
    }
  });

  test('profile 存在但没声明动作 → null', () => {
    const profile: PersonalityProfile = { catchphrase: '收工', gesture: null };
    for (const phase of PHASES) {
      expect(gestureCueFor(profile, phase, 'seeded')).toBeNull();
    }
  });
});

describe('completionLineFor：完工时该说哪句', () => {
  test('声明了口头禅 → 原句返回', () => {
    expect(completionLineFor({ catchphrase: '收工', gesture: null })).toBe('收工');
    expect(completionLineFor({ catchphrase: '收工', gesture: 'twirl' })).toBe('收工');
  });

  test('没声明口头禅 → null（调用方回落通用事件池文案）', () => {
    expect(completionLineFor({ catchphrase: null, gesture: 'twirl' })).toBeNull();
  });

  test('profile 为 undefined → null', () => {
    expect(completionLineFor(undefined)).toBeNull();
  });
});

describe('snapshotGestureCueFor：快照路（state 通道相位跳变）的手势判定', () => {
  test('三种 entered-* 各命中对应动作', () => {
    expect(snapshotGestureCueFor(profileOf('salute'), 'running', 'entered-running', true)).toBe('salute');
    expect(snapshotGestureCueFor(profileOf('twirl'), 'completed', 'entered-completed', true)).toBe('twirl');
    expect(snapshotGestureCueFor(profileOf('scratch'), 'failed', 'entered-failed', true)).toBe('scratch');
  });

  test('seeded + running + 此前同步过 → 命中敬礼（客户端在场时接的单）', () => {
    expect(snapshotGestureCueFor(profileOf('salute'), 'running', 'seeded', true)).toBe('salute');
  });

  test('seeded + running + 此前没同步过 → null（客户端不在场，不补演）', () => {
    expect(snapshotGestureCueFor(profileOf('salute'), 'running', 'seeded', false)).toBeNull();
  });

  test('seeded + failed / completed → null（无论此前同步过没有）', () => {
    expect(snapshotGestureCueFor(profileOf('scratch'), 'failed', 'seeded', true)).toBeNull();
    expect(snapshotGestureCueFor(profileOf('scratch'), 'failed', 'seeded', false)).toBeNull();
    expect(snapshotGestureCueFor(profileOf('twirl'), 'completed', 'seeded', true)).toBeNull();
    expect(snapshotGestureCueFor(profileOf('twirl'), 'completed', 'seeded', false)).toBeNull();
  });

  test('unchanged / cleared → null（没跳变 / 相位被撤）', () => {
    for (const transition of ['unchanged', 'cleared'] as const) {
      expect(snapshotGestureCueFor(profileOf('salute'), 'running', transition, true)).toBeNull();
      expect(snapshotGestureCueFor(profileOf('twirl'), 'completed', transition, true)).toBeNull();
      expect(snapshotGestureCueFor(profileOf('scratch'), 'failed', transition, true)).toBeNull();
    }
  });

  test('没声明动作 / profile 为 undefined → null', () => {
    expect(snapshotGestureCueFor(undefined, 'running', 'entered-running', true)).toBeNull();
    const noGesture: PersonalityProfile = { catchphrase: '收工', gesture: null };
    expect(snapshotGestureCueFor(noGesture, 'running', 'entered-running', true)).toBeNull();
    expect(snapshotGestureCueFor(noGesture, 'completed', 'entered-completed', true)).toBeNull();
    expect(snapshotGestureCueFor(noGesture, 'failed', 'entered-failed', true)).toBeNull();
    expect(snapshotGestureCueFor(noGesture, 'running', 'seeded', true)).toBeNull();
  });

  test('动作与时刻不对应 → null（声明转圈的角色在开工时刻不演）', () => {
    expect(snapshotGestureCueFor(profileOf('twirl'), 'running', 'entered-running', true)).toBeNull();
    expect(snapshotGestureCueFor(profileOf('salute'), 'completed', 'entered-completed', true)).toBeNull();
    expect(snapshotGestureCueFor(profileOf('scratch'), 'running', 'seeded', true)).toBeNull();
    expect(snapshotGestureCueFor(profileOf('salute'), 'failed', 'entered-failed', true)).toBeNull();
  });
});

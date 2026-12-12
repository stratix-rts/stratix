/**
 * 单测：**SoundId 词表扩容**（task-214 契约增补⑥，mission_1796651148231_8）。
 *
 * why 单独立文件：此前声音面只有五音（select / command / complete / error / milestone）——
 *   任务审批门（挂起 / 批准）、任务取消、成果清单这三种拍**是哑的**：事件面有了，
 *   声音面不跟上 ⇒ 玩家听不出「这单挂起等裁决」与「这单被取消了」。
 *
 * 覆盖：
 *   1. 词表扩容到八音：三个新 id 都在，且**每个 id 都有合成参数**（有 id 没声音 = 哑键）。
 *   2. 事件 → 声音接线：awaiting_approval / approved / cancelled / artifacts 各有自己的声音，
 *      与「失败 = error」「完成 = 引擎自裁决」互不串台。
 *   3. 新声音**暂无真实音源** ⇒ 直接走合成器（不发注定 404 的请求），合成参数齐备可播。
 *
 * @jest-environment node
 */

import { SOUND_METRICS, type SoundId } from '../../core/theme/visual-spec';
import { SFX_FILES, soundIdForEvent } from '../sound-engine';
import type { CharacterTask, WorldEvent } from '../../core/types';

function task(patch: Partial<CharacterTask> = {}): CharacterTask {
  return {
    id: 'task-1',
    characterId: 'ch-1',
    prompt: '写个函数',
    status: 'queued',
    createdAt: 1,
    startedAt: null,
    endedAt: null,
    output: '',
    ...patch,
  } as CharacterTask;
}

describe('⑥ SoundId：词表扩容到八音', () => {
  test('三个新 id 都在词表里', () => {
    const ids = Object.keys(SOUND_METRICS.sounds) as SoundId[];
    expect(ids).toContain('approval');
    expect(ids).toContain('cancelled');
    expect(ids).toContain('artifact');
    // 旧五音一个没少（扩的是词表，不是替换）。
    for (const legacy of ['select', 'command', 'complete', 'error', 'milestone'] as const) {
      expect(ids).toContain(legacy);
    }
  });

  test('每个 id 都有合成参数（有 id 没声音 = 哑键）', () => {
    for (const [id, notes] of Object.entries(SOUND_METRICS.sounds)) {
      expect(notes.length).toBeGreaterThan(0);
      for (const note of notes) {
        expect(note.frequency).toBeGreaterThan(0);
        expect(note.durationMs).toBeGreaterThan(0);
        expect(note.gain).toBeGreaterThan(0);
        expect(note.gain).toBeLessThanOrEqual(1);
      }
      expect(id).toBeTruthy();
    }
  });

  test('新声音各自的音高不同（听得出来：批准 ≠ 取消 ≠ 成果）', () => {
    const approval = SOUND_METRICS.sounds.approval[0]?.frequency;
    const cancelled = SOUND_METRICS.sounds.cancelled[0]?.frequency;
    const artifact = SOUND_METRICS.sounds.artifact[0]?.frequency;
    expect(approval).toBeTruthy();
    expect(cancelled).toBeTruthy();
    expect(artifact).toBeTruthy();
    expect(new Set([approval, cancelled, artifact]).size).toBe(3);
  });
});

describe('⑥ 事件 → 声音接线', () => {
  test('审批门 / 取消 / 成果清单各给自己的声音', () => {
    expect(soundIdForEvent({ type: 'task.awaiting_approval', task: task() })).toBe('approval');
    expect(soundIdForEvent({ type: 'task.approved', task: task() })).toBe('approval');
    expect(soundIdForEvent({ type: 'task.cancelled', task: task() })).toBe('cancelled');
    expect(soundIdForEvent({
      type: 'task.artifacts',
      task: task(),
      artifacts: { files: [], summary: '' },
      at: 1,
    })).toBe('artifact');
  });

  test('与旧音互不串台（失败仍是 error；完成仍交引擎自裁决）', () => {
    expect(soundIdForEvent({ type: 'task.failed', task: task() })).toBe('error');
    // task.completed 缺省返回 null —— 完成 / 里程碑由引擎按「第几次」自裁决（既有口径未动）。
    const completed = soundIdForEvent({ type: 'task.completed', task: task() } as WorldEvent);
    expect(completed).toBeNull();
  });
});

describe('⑥ 新声音无真实音源 ⇒ 直接走合成器', () => {
  test('三个新 id 没有文件条目（不发注定 404 的请求）', () => {
    expect(SFX_FILES.approval).toBeUndefined();
    expect(SFX_FILES.cancelled).toBeUndefined();
    expect(SFX_FILES.artifact).toBeUndefined();
  });

  test('旧五音的真实音源一个没少', () => {
    for (const legacy of ['select', 'command', 'complete', 'error', 'milestone'] as const) {
      expect(SFX_FILES[legacy]).toBeDefined();
    }
  });
});

import type { CoreCommandRejection } from '../command-rejection';
import {
  createMissionManager,
  MAX_MISSION_FAILURE_CHECKPOINT_NOTE_CODE_POINTS,
} from '../mission';
import { createStore } from '../store';
import type { MissionPhase } from '../types';

const MISSION_ID = 'mission-task-failure';

function setup(phase: MissionPhase = 'running') {
  const store = createStore();
  store.setState((state) => ({
    ...state,
    missions: [{
      id: MISSION_ID,
      title: '自动驾驶返修',
      phase,
      unitIds: [],
      createdAt: 1,
    }],
  }));
  const rejections: CoreCommandRejection[] = [];
  const manager = createMissionManager({
    store,
    now: () => Date.now(),
    onRejection: (rejection) => rejections.push(rejection),
  });
  return { store, manager, rejections };
}

describe('noteTaskFailure（mission_1796617843257_126）', () => {
  test('running 编组任务追加含任务 id 与失败原因的检查点，相位不变', () => {
    const h = setup();

    const result = h.manager.noteTaskFailure(MISSION_ID, 'task-429', '上游 429');

    expect(result?.phase).toBe('running');
    expect(result?.checkpoints).toHaveLength(1);
    expect(result?.checkpoints?.[0].note).toContain('task-429');
    expect(result?.checkpoints?.[0].note).toContain('上游 429');
    expect(h.store.getState().missions[0].phase).toBe('running');
    expect(h.rejections).toEqual([]);
    expect(h.store.getState().notices).toEqual([]);
  });

  test('同一 mission 两次失败追加两条检查点', () => {
    const h = setup();

    h.manager.noteTaskFailure(MISSION_ID, 'task-first', '写范围越界');
    h.manager.noteTaskFailure(MISSION_ID, 'task-second', '验证失败');

    const mission = h.store.getState().missions[0];
    expect(mission.phase).toBe('running');
    expect(mission.checkpoints).toHaveLength(2);
    expect(mission.checkpoints?.[0].note).toContain('task-first');
    expect(mission.checkpoints?.[0].note).toContain('写范围越界');
    expect(mission.checkpoints?.[1].note).toContain('task-second');
    expect(mission.checkpoints?.[1].note).toContain('验证失败');
  });

  test('超长 output 只取含失败码的首行，note 按码点截断并以省略号结尾', () => {
    const h = setup();
    const output = `[cli_error] ${'🚨'.repeat(400)}\n不应进入检查点的全量回报`;

    const result = h.manager.noteTaskFailure(MISSION_ID, 'task-long', output);

    const note = result?.checkpoints?.[0].note ?? '';
    expect(Array.from(note)).toHaveLength(MAX_MISSION_FAILURE_CHECKPOINT_NOTE_CODE_POINTS);
    expect(note.startsWith('角色任务 task-long 失败：[cli_error] 🚨')).toBe(true);
    expect(note.endsWith('…')).toBe(true);
    expect(note).not.toContain('不应进入检查点的全量回报');
    expect(result?.phase).toBe('running');
  });

  test('失败记账后显式 cancel 仍可将 running 编组任务终态化', () => {
    const h = setup();
    h.manager.noteTaskFailure(MISSION_ID, 'task-cancel', '待返修');

    const cancelled = h.manager.cancelMission(MISSION_ID);

    expect(cancelled?.phase).toBe('cancelled');
    expect(cancelled?.checkpoints?.[0].note).toContain('task-cancel');
  });

  test.each<MissionPhase>(['draft', 'pending', 'confirmed', 'awaiting_review', 'done', 'cancelled'])(
    '非 running 相位 %s 结构化拒绝，不改写、不抛异常',
    (phase) => {
      const h = setup(phase);
      const before = h.store.getState().missions;

      expect(h.manager.noteTaskFailure(MISSION_ID, 'task-late', '迟到回报')).toBeNull();

      expect(h.store.getState().missions).toBe(before);
      expect(h.store.getState().missions[0].checkpoints).toBeUndefined();
      expect(h.rejections).toEqual([{
        command: 'mission.note-task-failure',
        code: 'illegal-transition',
        targetId: MISSION_ID,
        instanceId: null,
      }]);
      expect(h.store.getState().notices).toEqual([
        expect.objectContaining({ level: 'warn', text: expect.stringContaining(phase) }),
      ]);
    },
  );
});

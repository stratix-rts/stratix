/** M0 单任务时间线与播放控制。 */

import type { ReplayBeat } from '../../core/types';
import { createDemoReplayController } from '../components/demo-mode/demo-replay-controller';
import {
  buildDemoReplaySteps,
  demoTaskDurationMs,
  demoTaskTitle,
  type DemoTaskReplayData,
  type DemoTaskResult,
} from '../components/demo-mode/demo-task-replay';

function result(patch: Partial<DemoTaskResult> = {}): DemoTaskResult {
  return {
    taskId: 'task_real', characterId: 'ch_1', instanceId: 'wsp_a', status: 'completed', failureCode: null,
    workspace: { path: '/work/a', branch: 'feat/real', baseCommit: 'a', headCommit: 'b', wipCommit: null },
    changes: { files: [{ path: 'a.ts', added: 3, removed: 1 }], untracked: ['new.ts'] },
    verification: { command: 'npm test', exitCode: 0, passed: 4, failed: 0, skipped: null, logPath: '/tmp/log' },
    artifacts: { reportPath: null, rescueDir: null, diffPath: null, sessionLogPath: '/tmp/log' },
    dependsOn: [], blockedBy: null, segments: [],
    ...patch,
  };
}

function completedData(): DemoTaskReplayData {
  return {
    result: result(),
    entries: [
      { at: 1000, kind: 'spawn', characterId: 'ch_1', taskId: 'task_real', label: '实现真实任务', sessionId: 's1' },
      { at: 2000, kind: 'work', characterId: 'ch_1', taskId: 'task_real', label: '修改实现', sessionId: 's1' },
      { at: 3000, kind: 'work', characterId: 'ch_1', taskId: 'task_real', label: '运行 jest 验证', sessionId: 's1' },
      { at: 5000, kind: 'done', characterId: 'ch_1', taskId: 'task_real', label: '完成', sessionId: 's1' },
    ],
  };
}

describe('demo task replay timeline', () => {
  test('completed：接单→施工→验证→完工，标题/耗时只取真实会话', () => {
    const data = completedData();
    const steps = buildDemoReplaySteps(data);
    expect(steps.map((step) => step.stage)).toEqual(['accepted', 'construction', 'verification', 'terminal']);
    expect(steps.every((step) => step.fromSession)).toBe(true);
    expect(steps.at(-1)?.beat).toMatchObject({ kind: 'done', taskId: 'task_real', characterId: 'ch_1' });
    expect(demoTaskTitle(data)).toBe('实现真实任务');
    expect(demoTaskDurationMs(data)).toBe(4000);
  });

  test('failed：无会话时如实降级，终态/失败码来自信封，不造标题和耗时', () => {
    const data: DemoTaskReplayData = {
      result: result({
        taskId: 'task_failed', status: 'failed', failureCode: 'nonzero_exit',
        verification: { command: null, exitCode: null, passed: null, failed: null, skipped: null, logPath: null },
      }),
      entries: [],
      warning: '会话不可用',
    };
    const steps = buildDemoReplaySteps(data);
    expect(steps.map((step) => step.stage)).toEqual(['accepted', 'construction', 'verification', 'terminal']);
    expect(steps.some((step) => step.fromSession)).toBe(false);
    expect(steps.at(-1)?.beat).toMatchObject({ kind: 'error', label: '失败 · nonzero_exit', taskId: 'task_failed' });
    expect(steps[2]?.beat.label).toContain('结果信封未记录验证');
    expect(demoTaskTitle(data)).toBe('task_failed');
    expect(demoTaskDurationMs(data)).toBeNull();
  });

  test('长过程日志有硬顶且保留首末，避免渲染预算失控', () => {
    const data = completedData();
    const many = Array.from({ length: 100 }, (_, index) => ({
      at: 2000 + index, kind: 'work' as const, characterId: 'ch_1', taskId: 'task_real',
      label: `施工 ${index}`, sessionId: 's1',
    }));
    const steps = buildDemoReplaySteps({ ...data, entries: [data.entries[0]!, ...many, data.entries[3]!] });
    expect(steps.length).toBeLessThanOrEqual(27);
    const construction = steps.filter((step) => step.stage === 'construction');
    expect(construction[0]?.beat.label).toBe('施工 0');
    expect(construction.at(-1)?.beat.label).toBe('施工 99');
  });
});

describe('demo replay controller', () => {
  function harness(data = completedData()) {
    const emitted: ReplayBeat[] = [];
    const pending = new Map<number, { handler: () => void; delay: number }>();
    let nextTimer = 1;
    const enters: string[] = [];
    const controller = createDemoReplayController({
      port: { load: jest.fn(async () => data) },
      emitBeat: (beat) => emitted.push(beat),
      enterInstance: async (loaded) => { enters.push(loaded.result.instanceId ?? ''); },
      timers: {
        setTimeout: (handler, delay) => { const id = nextTimer++; pending.set(id, { handler, delay }); return id; },
        clearTimeout: (id) => { pending.delete(id); },
      },
    });
    return {
      controller, emitted, pending, enters,
      runNext: () => {
        const first = [...pending.entries()].sort((a, b) => a[1].delay - b[1].delay)[0];
        expect(first).toBeDefined();
        pending.delete(first![0]);
        first![1].handler();
      },
    };
  }

  test('加载后播放/暂停/倍速/前后步只发 replay.beat，不碰 task.*', async () => {
    const h = harness();
    await expect(h.controller.load('task_real')).resolves.toBe(true);
    expect(h.enters).toEqual(['wsp_a']);
    expect(h.emitted[0]?.kind).toBe('reset');
    h.controller.play();
    expect(h.pending.size).toBe(1);
    h.controller.setSpeed(2);
    expect([...h.pending.values()][0]?.delay).toBe(700);
    h.runNext();
    expect(h.controller.state.index).toBe(1);
    h.controller.pause();
    expect(h.pending.size).toBe(0);
    h.controller.next();
    expect(h.controller.state.index).toBe(2);
    h.controller.previous();
    expect(h.controller.state.index).toBe(1);
    expect(h.emitted.every((beat) => ['reset', 'spawn', 'work', 'done', 'error'].includes(beat.kind))).toBe(true);
    h.controller.seek(h.controller.state.steps.length - 1);
    expect(h.controller.state.index).toBe(h.controller.state.steps.length - 1);
    h.controller.dispose();
    expect(h.pending.size).toBe(0);
  });

  test('在办任务拒绝回放，不进入项目也不自动播放', async () => {
    const data: DemoTaskReplayData = { ...completedData(), result: result({ status: 'running' }) };
    const h = harness(data);
    await expect(h.controller.load('task_real')).resolves.toBe(false);
    expect(h.controller.state.error).toContain('只回放终态');
    expect(h.enters).toEqual([]);
    expect(h.controller.state.playing).toBe(false);
    expect(h.pending.size).toBe(0);
  });
});

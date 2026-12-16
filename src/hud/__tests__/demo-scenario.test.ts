/**
 * 演示场景装配的守卫（@since task_1797429806506_3 · M0 第一刀）。
 *
 * 守的是**演示态装配**这一半：
 *   ① 候选任务只从真实终态任务里挑（completed 优先 → failed → cancelled；同档取最近）；
 *   ② 演示队伍是**真正参与过这条任务的角色**（会话事件 ∪ 结果信封），查不到名字就只显示 id；
 *   ③ 没有真实终态任务时**不造**队伍、不编 task id（面板如实说「没有」）。
 *
 * @jest-environment jsdom
 */

import type { WorldState } from '../../core/types';
import {
  buildDemoTeam,
  collectDemoScenarioCandidates,
  describeDemoFlow,
  describeDemoTeam,
  DEMO_FLOW_PLACEHOLDER,
  pickDemoScenarioCandidate,
} from '../components/demo-mode/demo-scenario';
import { buildDemoReplaySteps, type DemoTaskReplayData } from '../components/demo-mode/demo-task-replay';

function stateWith(tasks: NonNullable<WorldState['tasks']>): WorldState {
  return {
    units: [],
    missions: [],
    selection: { unitIds: [], previewUnitIds: [], revision: 0 },
    characters: [],
    notices: [],
    links: [],
    messages: [],
    tasks,
  };
}

function task(overrides: Partial<NonNullable<WorldState['tasks']>[number]> & { id: string }): NonNullable<WorldState['tasks']>[number] {
  return {
    characterId: 'ch_a',
    prompt: '真实任务',
    status: 'completed',
    createdAt: 1000,
    startedAt: 1100,
    endedAt: 2000,
    output: 'ok',
    ...overrides,
  } as NonNullable<WorldState['tasks']>[number];
}

const envelope: DemoTaskReplayData = {
  result: {
    taskId: 'task_1',
    characterId: 'ch_lead',
    instanceId: 'wsp_1',
    status: 'completed',
    failureCode: null,
    workspace: { path: '/work/1', branch: 'feat/1', baseCommit: 'a', headCommit: 'b', wipCommit: null },
    changes: { files: [{ path: 'a.ts', added: 1, removed: 0 }], untracked: [] },
    verification: { command: 'npm test', exitCode: 0, passed: 1, failed: 0, skipped: null, logPath: null },
    artifacts: { reportPath: null, rescueDir: null, diffPath: null, sessionLogPath: null },
    dependsOn: [],
    blockedBy: null,
    segments: [],
  },
  entries: [
    { at: 1000, kind: 'spawn', characterId: 'ch_lead', taskId: 'task_1', label: '接单', sessionId: 's1' },
    { at: 1200, kind: 'work', characterId: 'ch_worker', taskId: 'task_1', label: '施工', sessionId: 's1' },
    { at: 1800, kind: 'work', characterId: 'ch_worker', taskId: 'task_1', label: '跑测试', sessionId: 's1' },
    { at: 2000, kind: 'done', characterId: 'ch_lead', taskId: 'task_1', label: '完工', sessionId: 's1' },
  ],
};

describe('演示场景 · 候选任务挑选（真实终态）', () => {
  test('completed 优先于 failed / cancelled；同档取最近终态的那条', () => {
    const candidates = collectDemoScenarioCandidates(stateWith([
      task({ id: 't_failed', status: 'failed', endedAt: 9000 }),
      task({ id: 't_done_old', status: 'completed', endedAt: 1000 }),
      task({ id: 't_done_new', status: 'completed', endedAt: 5000 }),
      task({ id: 't_cancelled', status: 'cancelled', endedAt: 9999 }),
    ]));
    expect(pickDemoScenarioCandidate(candidates)?.taskId).toBe('t_done_new');
  });

  test('没有终态任务时返回空（不造假任务、不编 id）', () => {
    const candidates = collectDemoScenarioCandidates(stateWith([
      task({ id: 't_running', status: 'running', endedAt: null }),
      task({ id: 't_queued', status: 'queued', endedAt: null }),
    ]));
    expect(candidates).toHaveLength(0);
    expect(pickDemoScenarioCandidate(candidates)).toBeNull();
  });

  test('同一时刻的多条候选取 id 最小的那条（结果稳定，不随数组顺序漂）', () => {
    const candidates = collectDemoScenarioCandidates(stateWith([
      task({ id: 't_b', status: 'completed', endedAt: 1000 }),
      task({ id: 't_a', status: 'completed', endedAt: 1000 }),
    ]));
    expect(pickDemoScenarioCandidate(candidates)?.taskId).toBe('t_a');
  });
});

describe('演示场景 · 演示队伍与任务流程（真实来源）', () => {
  test('队伍 = 真正参与过这条任务的角色（信封角色排第一，名字缺失只显示 id）', () => {
    const team = buildDemoTeam(envelope, (id) => (id === 'ch_lead' ? '领队' : null));
    expect(team.map((member) => member.characterId)).toEqual(['ch_lead', 'ch_worker']);
    expect(team[0]?.name).toBe('领队');
    expect(team[1]?.name).toBeNull();
    expect(describeDemoTeam(team)).toContain('领队（ch_lead）');
    expect(describeDemoTeam(team)).toContain('ch_worker');
  });

  test('任务流程是四段剧本（去重后按出现顺序），空剧本给结构说明', () => {
    const steps = buildDemoReplaySteps(envelope);
    const flow = describeDemoFlow(steps);
    expect(flow).toBe('接单 → 施工 → 验证 → 完工 / 失败');
    expect(describeDemoFlow([])).toBe('');
    expect(DEMO_FLOW_PLACEHOLDER).toContain('接单');
  });

  test('没有真实信封时队伍为空（不预置假队伍）', () => {
    expect(describeDemoTeam([])).toContain('不预置假队伍');
  });
});

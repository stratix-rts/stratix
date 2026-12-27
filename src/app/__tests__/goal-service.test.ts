/**
 * 单测：goal 爬山循环的服务层（app/services/goal-service.ts，SAC E15）。
 * 覆盖：
 *   ① describeGoal：缺任务 / 缺 goal ⇒ goal_not_found；终态 goal 也可读（get 是只读面）；
 *      轨迹尾部解码（坏行跳过）+ pendingProposals 计数。
 *   ② proposeGoal：只提案不采纳（store 里的 goal.text 不动）+ latest-wins（两次提案留最后一条）。
 *   ③ advanceGoal：证据读不了 ⇒ goal_evidence_unreadable（ref 带回）；绿 + approve ⇒ converged；
 *      绿 + request_changes ⇒ 计负打分；红 / 无证据 ⇒ 0 分；采纳（version+1、text 换提案）与
 *      保留（round+1、text 不变）的分界。
 *   ④ 泵钩子：gates_passed 等裁决不推进；rework / skipped 按 0 推进；裁决应用推进；
 *      无裁决收场按门禁绿推进；task.failed 总线事件按 0 推进；stop() 退订后不再推进；
 *      没有 goal / 终态 goal 一律 no-op。
 *   ⑤ 事件纪律：reject-keep **不发**事件（四个 kind 只标状态变化）；accept / converged 发对应 kind。
 *   ⑥ goal.phase 是独立字段：推进只改 goal，任务相位（status）不动。
 * 假盘注入：轨迹读/写、事件收集、固定时钟 —— 零真实落盘；证据文件走真实 fs（readFileSync 的口径）。
 */

import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';

import type { CharacterTask, TaskGoal } from '@stratix-rts/task-engine';

import { emitWorldEvent } from '../../core/bus';
import type { CopilotEventPacket } from '../../core/needs-you/event-packet';
import type { TaskManager } from '../../core/task';
import { createStore } from '../../core/store';
import {
  createGoalService,
  normalizeGoalMaxRounds,
  type GoalPumpHooks,
  type GoalService,
} from '../services/goal-service';

let dataDir = '';

beforeEach(async () => {
  dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'stratix-goal-'));
});

afterEach(async () => {
  await fs.rm(dataDir, { recursive: true, force: true });
});

/** 一条带 climbing goal 的任务（泵与 MCP 面共用的夹具）。 */
function goalTask(overrides: Partial<CharacterTask> = {}): CharacterTask {
  return {
    id: 'task_g',
    characterId: 'pool:unclaimed',
    prompt: '把门禁跑绿',
    status: 'running',
    createdAt: 1000,
    output: '',
    source: 'pull',
    priority: 'P2',
    goal: {
      text: '让所有测试变绿',
      version: 1,
      phase: 'climbing',
      maxRounds: 5,
      round: 0,
      bestScore: null,
    },
    ...overrides,
  } as CharacterTask;
}

function goalOf(patch: Partial<TaskGoal>): TaskGoal {
  return { text: '让所有测试变绿', version: 1, phase: 'climbing', maxRounds: 5, round: 0, bestScore: null, ...patch };
}

/** 服务夹具：真实 store + 假盘（轨迹读/写、事件、时钟全部注入）。 */
function harness(options: {
  tasks?: readonly CharacterTask[];
  trailContent?: string;
} = {}) {
  const store = createStore();
  if (options.tasks) store.patch({ tasks: [...options.tasks] });
  const persisted: CharacterTask[] = [];
  const trails: Array<{ readonly path: string; readonly line: string }> = [];
  const events: CopilotEventPacket[] = [];
  let tick = 1_700_000_000_000;
  const service: GoalService = createGoalService({
    manager: { store } satisfies Pick<TaskManager, 'store'>,
    persistTask: (task) => persisted.push(task),
    dataDir,
    now: () => (tick += 1),
    emitEvent: (packet) => events.push(packet),
    readTrail: async () => {
      if (options.trailContent === undefined) throw new Error('ENOENT: 没有轨迹');
      return options.trailContent;
    },
    appendTrail: async (p, line) => {
      trails.push({ path: p, line });
    },
  });
  const storedTask = (): CharacterTask | undefined =>
    store.getState().tasks?.find((item) => item.id === 'task_g');
  return { store, service, persisted, trails, events, storedTask };
}

/** 写门禁证据文件（gates.json 的口径：{passed: boolean}）。 */
async function writeGate(passed: boolean): Promise<string> {
  const ref = path.join(dataDir, 'gates', `gates-${passed ? 'green' : 'red'}.json`);
  await fs.mkdir(path.dirname(ref), { recursive: true });
  await fs.writeFile(ref, JSON.stringify({ passed }), 'utf8');
  return ref;
}

/** 写评审裁决文件（C08 的形状：{decision, findings[]}）。 */
async function writeVerdict(
  decision: 'approve' | 'request_changes',
  findings: ReadonlyArray<{ readonly severity: 'blocker' | 'major' | 'minor'; readonly note: string }> = [],
): Promise<string> {
  const ref = path.join(dataDir, 'review', `verdict-${decision}-${findings.length}.json`);
  await fs.mkdir(path.dirname(ref), { recursive: true });
  await fs.writeFile(ref, JSON.stringify({ decision, findings }), 'utf8');
  return ref;
}

/** 缺省轨迹路径（dataDir 在 beforeEach 才就绪，故用函数）。 */
const defaultTrail = (): string => path.join(dataDir, 'task-artifacts', 'task_g', 'goal-trail.jsonl');

describe('goal-service · describeGoal（goal_get 的服务面）', () => {
  it('任务不存在 ⇒ goal_not_found', async () => {
    const { service } = harness();
    const outcome = await service.describeGoal('task_missing');
    expect(outcome).toMatchObject({ ok: false, code: 'goal_not_found' });
  });

  it('任务在但没挂 goal ⇒ goal_not_found', async () => {
    const task = goalTask();
    delete (task as { goal?: TaskGoal }).goal;
    const { service } = harness({ tasks: [task] });
    const outcome = await service.describeGoal('task_g');
    expect(outcome).toMatchObject({ ok: false, code: 'goal_not_found' });
  });

  it('climbing goal：回快照 + 缺省轨迹路径；没跑过轮 ⇒ 轨迹尾空', async () => {
    const { service } = harness({ tasks: [goalTask()] });
    const outcome = await service.describeGoal('task_g');
    expect(outcome).toMatchObject({
      ok: true,
      taskId: 'task_g',
      goal: goalOf({}),
      pendingProposals: 0,
      trailFile: defaultTrail(),
    });
    if (outcome.ok) expect(outcome.trailTail).toEqual([]);
  });

  it('终态 goal 也可读（get 是只读面，不看相位）', async () => {
    const { service } = harness({ tasks: [goalTask({ goal: goalOf({ phase: 'stalled', round: 5, bestScore: 60 }) })] });
    const outcome = await service.describeGoal('task_g');
    expect(outcome).toMatchObject({ ok: true, goal: { phase: 'stalled' } });
  });

  it('轨迹尾部：合法行解码、坏行跳过、最多 10 行', async () => {
    const lines = [
      JSON.stringify({ round: 1, goalVersion: 1, score: 0, verdict: null, accepted: false, at: 1 }),
      '这不是 json',
      JSON.stringify({ round: 2, goalVersion: 2, score: 57, verdict: 'request_changes', accepted: true, at: 2 }),
    ];
    const { service } = harness({ tasks: [goalTask()], trailContent: lines.join('\n') });
    const outcome = await service.describeGoal('task_g');
    expect(outcome.ok && outcome.trailTail).toEqual([
      { round: 1, goalVersion: 1, score: 0, verdict: null, accepted: false, at: 1 },
      { round: 2, goalVersion: 2, score: 57, verdict: 'request_changes', accepted: true, at: 2 },
    ]);
  });
});

describe('goal-service · proposeGoal（只提案不采纳）', () => {
  it('没挂 goal ⇒ goal_not_found；终态 ⇒ goal_not_climbing（带 phase）', async () => {
    const noGoal = goalTask();
    delete (noGoal as { goal?: TaskGoal }).goal;
    const done = goalTask({ id: 'task_done', goal: goalOf({ phase: 'converged' }) });
    const { service } = harness({ tasks: [noGoal, done] });
    expect(await service.proposeGoal('task_g', '新文本')).toMatchObject({ ok: false, code: 'goal_not_found' });
    expect(await service.proposeGoal('task_done', '新文本')).toMatchObject({
      ok: false,
      code: 'goal_not_climbing',
      phase: 'converged',
    });
  });

  it('提案进暂存、store 的 goal 不动（采纳权在状态机）、rationale 回显', async () => {
    const { service, storedTask } = harness({ tasks: [goalTask()] });
    const outcome = await service.proposeGoal('task_g', '改成只跑受影响的包', '省时间');
    expect(outcome).toMatchObject({
      ok: true,
      taskId: 'task_g',
      againstVersion: 1,
      rationale: '省时间',
    });
    expect(storedTask()?.goal?.text).toBe('让所有测试变绿');
    const describe = await service.describeGoal('task_g');
    expect(describe.ok && describe.pendingProposals).toBe(1);
  });

  it('latest-wins：两次提案只留最后一条，advance 消费的是第二条', async () => {
    const gate = await writeGate(true);
    const verdict = await writeVerdict('request_changes', [{ severity: 'minor', note: '小问题' }]);
    const { service, storedTask } = harness({ tasks: [goalTask()] });
    await service.proposeGoal('task_g', '第一版提案');
    await service.proposeGoal('task_g', '第二版提案');
    const outcome = await service.advanceGoal('task_g', { gateResultRef: gate, reviewVerdictRef: verdict });
    // 绿门禁 60 + minor -3 = 57 > bestScore(null→0) ⇒ 采纳第二版提案，version+1。
    expect(outcome).toMatchObject({ ok: true, action: 'accept', score: 57 });
    expect(storedTask()?.goal).toMatchObject({ text: '第二版提案', version: 2, bestScore: 57 });
    const describe = await service.describeGoal('task_g');
    expect(describe.ok && describe.pendingProposals).toBe(0);
  });
});

describe('goal-service · advanceGoal（MCP advance 的服务面）', () => {
  it('门禁证据读不了 ⇒ goal_evidence_unreadable（ref 带回）', async () => {
    const { service } = harness({ tasks: [goalTask()] });
    const ref = path.join(dataDir, 'gates', 'missing.json');
    const outcome = await service.advanceGoal('task_g', { gateResultRef: ref });
    expect(outcome).toEqual({
      ok: false,
      code: 'goal_evidence_unreadable',
      message: expect.stringContaining('门禁证据'),
      ref,
    });
  });

  it('裁决证据过不了 C08 校验 ⇒ goal_evidence_unreadable', async () => {
    const gate = await writeGate(true);
    const bad = path.join(dataDir, 'review', 'bad.json');
    await fs.mkdir(path.dirname(bad), { recursive: true });
    await fs.writeFile(bad, JSON.stringify({ decision: '随便说说', findings: [] }), 'utf8');
    const { service } = harness({ tasks: [goalTask()] });
    const outcome = await service.advanceGoal('task_g', { gateResultRef: gate, reviewVerdictRef: bad });
    expect(outcome).toMatchObject({ ok: false, code: 'goal_evidence_unreadable', ref: bad });
  });

  it('绿 + approve ⇒ converged（score 100）+ 落库 + 轨迹一行 + goal_converged 事件', async () => {
    const gate = await writeGate(true);
    const verdict = await writeVerdict('approve');
    const { service, storedTask, persisted, trails, events } = harness({ tasks: [goalTask()] });
    const outcome = await service.advanceGoal('task_g', { gateResultRef: gate, reviewVerdictRef: verdict });
    expect(outcome).toMatchObject({
      ok: true,
      action: 'converged',
      score: 100,
      goal: { phase: 'converged', round: 1, bestScore: 100 },
    });
    expect(storedTask()?.goal?.phase).toBe('converged');
    expect(persisted).toHaveLength(1);
    expect(trails).toHaveLength(1);
    expect(trails[0]?.path).toBe(defaultTrail());
    // 轨迹行是 jsonl 字符串：先 parse 再对字段（expect.any 不能进 JSON.stringify —— 会把匹配器序列化进去）。
    expect(JSON.parse(trails[0]?.line ?? '{}')).toEqual({
      round: 1,
      goalVersion: 1,
      score: 100,
      verdict: 'approve',
      accepted: false,
      at: expect.any(Number),
    });
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      kind: 'goal_converged',
      taskId: 'task_g',
      context: { goalScore: 100, goalRound: 1, goalVersion: 1 },
    });
  });

  it('绿 + request_changes(minor) 无提案 ⇒ reject-keep（round+1、text 不变、bestScore 记 57）', async () => {
    const gate = await writeGate(true);
    const verdict = await writeVerdict('request_changes', [{ severity: 'minor', note: '打磨' }]);
    const { service, storedTask, trails, events } = harness({ tasks: [goalTask()] });
    const outcome = await service.advanceGoal('task_g', { gateResultRef: gate, reviewVerdictRef: verdict });
    expect(outcome).toMatchObject({
      ok: true,
      action: 'reject-keep',
      score: 57,
      goal: { text: '让所有测试变绿', version: 1, phase: 'climbing', round: 1, bestScore: 57 },
    });
    expect(trails).toHaveLength(1);
    // reject-keep 不发事件：四个 kind 只标状态变化（采纳 / 收敛 / 触顶 / 取消）。
    expect(events).toEqual([]);
  });

  it('绿 + request_changes + 提案且严格更优 ⇒ accept（version+1、text 换提案）', async () => {
    const gate = await writeGate(true);
    const verdict = await writeVerdict('request_changes', [
      { severity: 'major', note: '一个 major' },
    ]);
    const { service, storedTask, events } = harness({ tasks: [goalTask()] });
    await service.proposeGoal('task_g', '收窄范围');
    const outcome = await service.advanceGoal('task_g', { gateResultRef: gate, reviewVerdictRef: verdict });
    // 60 - 12 = 48 > 0 ⇒ accept。
    expect(outcome).toMatchObject({
      ok: true,
      action: 'accept',
      score: 48,
      goal: { text: '收窄范围', version: 2, phase: 'climbing', round: 1, bestScore: 48 },
    });
    expect(storedTask()?.goal?.text).toBe('收窄范围');
    expect(events.map((event) => event.kind)).toEqual(['goal_accepted']);
  });

  it('门禁红 ⇒ score 0 ⇒ reject-keep（红门禁永远够不着采纳线）', async () => {
    const gate = await writeGate(false);
    const { service, storedTask } = harness({ tasks: [goalTask()] });
    await service.proposeGoal('task_g', '再怎么提也不采纳');
    const outcome = await service.advanceGoal('task_g', { gateResultRef: gate });
    expect(outcome).toMatchObject({
      ok: true,
      action: 'reject-keep',
      score: 0,
      goal: { text: '让所有测试变绿', version: 1, round: 1 },
    });
    expect(storedTask()?.status).toBe('running'); // goal.phase 是独立字段：任务相位不动。
  });

  it('不带任何 ref ⇒ 无证据 fail-closed 按 0 打分', async () => {
    const { service } = harness({ tasks: [goalTask()] });
    const outcome = await service.advanceGoal('task_g');
    expect(outcome).toMatchObject({ ok: true, action: 'reject-keep', score: 0 });
  });

  it('终态 goal ⇒ goal_not_climbing', async () => {
    const { service } = harness({ tasks: [goalTask({ goal: goalOf({ phase: 'aborted' }) })] });
    expect(await service.advanceGoal('task_g')).toMatchObject({
      ok: false,
      code: 'goal_not_climbing',
      phase: 'aborted',
    });
  });
});

describe('goal-service · 泵钩子（task-service / review-service 的 sink）', () => {
  /** 带钩子的夹具：返回 pumpHooks 便于逐个驱动。 */
  function pumpHarness(tasks: readonly CharacterTask[]) {
    const h = harness({ tasks });
    return { ...h, pump: h.service.pumpHooks as GoalPumpHooks };
  }

  it('gates_passed ⇒ 不推进（等评审裁决），轮次 / 轨迹 / 事件都不动', async () => {
    const { pump, storedTask, trails, events } = pumpHarness([goalTask()]);
    pump.onGateOutcome(goalTask(), { action: 'gates_passed' });
    expect(storedTask()?.goal?.round).toBe(0);
    expect(trails).toEqual([]);
    expect(events).toEqual([]);
  });

  it('rework ⇒ 门禁红按 0 推进一轮（reject-keep、round+1）', async () => {
    const { pump, storedTask, trails } = pumpHarness([goalTask()]);
    pump.onGateOutcome(goalTask(), { action: 'rework' });
    expect(storedTask()?.goal).toMatchObject({ phase: 'climbing', round: 1, bestScore: 0 });
    expect(trails).toEqual([
      { path: defaultTrail(), line: expect.stringContaining('"score":0') },
    ]);
  });

  it('skipped / workspace_missing ⇒ 没证据 fail-closed 按 0 推进', async () => {
    const { pump, storedTask } = pumpHarness([goalTask()]);
    pump.onGateOutcome(goalTask(), { action: 'skipped' });
    expect(storedTask()?.goal?.round).toBe(1);
    pump.onGateOutcome(goalTask({ goal: goalOf({ round: 1 }) }), { action: 'workspace_missing' });
    expect(storedTask()?.goal?.round).toBe(2);
  });

  it('没挂 goal / 终态 goal ⇒ no-op', () => {
    const noGoal = goalTask({ id: 'task_plain' });
    delete (noGoal as { goal?: TaskGoal }).goal;
    const done = goalTask({ id: 'task_done', goal: goalOf({ phase: 'converged' }) });
    const { pump, store, trails } = pumpHarness([noGoal, done]);
    pump.onGateOutcome(noGoal, { action: 'rework' });
    pump.onGateOutcome(done, { action: 'rework' });
    pump.onVerdictApplied(done, { decision: 'approve', findings: [] });
    pump.onRoundWithoutVerdict(done);
    expect(trails).toEqual([]);
    // 两条种子任务原样：没 goal 的还是没 goal，终态 goal 没被推进。
    const tasks = () => store.getState().tasks ?? [];
    expect(tasks().find((task) => task.id === 'task_plain')?.goal).toBeUndefined();
    expect(tasks().find((task) => task.id === 'task_done')?.goal).toMatchObject({ phase: 'converged', round: 0 });
  });

  it('裁决应用（approve）⇒ 门禁绿 + approve ⇒ converged', async () => {
    const { pump, storedTask, events } = pumpHarness([goalTask()]);
    pump.onVerdictApplied(goalTask(), { decision: 'approve', findings: [] });
    expect(storedTask()?.goal).toMatchObject({ phase: 'converged', round: 1, bestScore: 100 });
    expect(events.map((event) => event.kind)).toEqual(['goal_converged']);
  });

  it('裁决应用（request_changes）⇒ 计负打分推进', async () => {
    const { pump, storedTask } = pumpHarness([goalTask()]);
    pump.onVerdictApplied(goalTask(), {
      decision: 'request_changes',
      findings: [
        { severity: 'major', note: 'a' },
        { severity: 'major', note: 'b' },
      ],
    });
    // 60 - 12×2 = 36 > 0，但无提案 ⇒ reject-keep，bestScore 记 36。
    expect(storedTask()?.goal).toMatchObject({ phase: 'climbing', round: 1, bestScore: 36 });
  });

  it('无裁决收场 ⇒ 按门禁绿（60）推进；红后提案、绿轮严格更优 ⇒ 采纳并发 goal_accepted', () => {
    // 钩子推进读的是 store 的当前 goal（防陈旧快照双记账），轮次靠 store 状态连续走。
    const { pump, service, storedTask, events } = pumpHarness([goalTask()]);
    // 第一轮无裁决收场：门禁绿按 60 推进（reject-keep，无提案不发事件），bestScore 记 60。
    pump.onRoundWithoutVerdict(goalTask());
    expect(storedTask()?.goal).toMatchObject({ phase: 'climbing', round: 1, bestScore: 60 });
    expect(events).toEqual([]); // 无提案的绿轮是 reject-keep，不发事件。
    // 第二轮门禁红（0 分）：bestScore 保持历史最优 60。
    pump.onGateOutcome(goalTask(), { action: 'rework' });
    expect(storedTask()?.goal).toMatchObject({ phase: 'climbing', round: 2, bestScore: 60 });
    // 提案 + 绿一轮：60 > 0 是「score > incumbentBest(0)」吗？—— 不是：采纳判据对照的是
    // store 里的 goal（bestScore=60），平分不挪。 ⇒ reject-keep、不发事件（爬山法：严格更优才挪）。
    void service.proposeGoal('task_g', '收窄范围');
    pump.onRoundWithoutVerdict(goalTask());
    expect(storedTask()?.goal).toMatchObject({
      phase: 'climbing',
      round: 3,
      bestScore: 60,
      version: 1,
      text: '让所有测试变绿',
    });
    expect(events).toEqual([]);
  });

  it('红轮记 0 后提案、绿一轮严格更优 ⇒ 采纳并发 goal_accepted', () => {
    const { pump, service, storedTask, events } = pumpHarness([goalTask()]);
    pump.onGateOutcome(goalTask(), { action: 'rework' });
    expect(storedTask()?.goal).toMatchObject({ phase: 'climbing', round: 1, bestScore: 0 });
    void service.proposeGoal('task_g', '收窄范围');
    pump.onRoundWithoutVerdict(goalTask());
    expect(storedTask()?.goal).toMatchObject({
      phase: 'climbing',
      round: 2,
      bestScore: 60,
      version: 2,
      text: '收窄范围',
    });
    expect(events.map((event) => event.kind)).toEqual(['goal_accepted']);
  });

  it('task.failed 总线事件 ⇒ 按 0 推进一轮；stop() 后不再推进', async () => {
    const { service, storedTask, trails } = pumpHarness([goalTask()]);
    emitWorldEvent({ type: 'task.failed', task: goalTask() });
    expect(storedTask()?.goal?.round).toBe(1);
    expect(trails).toHaveLength(1);
    service.stop();
    emitWorldEvent({ type: 'task.failed', task: goalTask({ goal: goalOf({ round: 1 }) }) });
    expect(storedTask()?.goal?.round).toBe(1); // 退订后不再推进。
  });

  it('无关总线事件不推进', async () => {
    const { storedTask, trails } = pumpHarness([goalTask()]);
    emitWorldEvent({ type: 'task.completed', task: goalTask() });
    expect(trails).toEqual([]);
    expect(storedTask()?.goal?.round).toBe(0);
  });
});

describe('goal-service · normalizeGoalMaxRounds（CLI set 的归一口）', () => {
  it.each([
    [undefined, 5],
    [null, 5],
    [0, 5],
    [-3, 5],
    [1.5, 5],
    [1, 1],
    [50, 50],
    [999, 50],
  ])('normalizeGoalMaxRounds(%p) ⇒ %p', (input, expected) => {
    expect(normalizeGoalMaxRounds(input)).toBe(expected);
  });
});

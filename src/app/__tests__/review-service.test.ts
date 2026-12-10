/**
 * 单测：评审任务生命周期（app/services/review-service.ts，SAC C08）。
 * 切片一：enqueueReviewTask —— gates_passed 后自动排 kind=review 评审任务（requires=skill:review，
 *   reviewOf 带实现者池 / 族与被评审任务 id）、幂等（同目标未结评审任务不重排）、
 *   评审的评审不排、assignTask 拒收如实报、门禁证据与 diff 范围进指令。
 * 调度策略与能力登记表都注入（不读 dataDir 落盘件）；store / persistTask 用真实 core store + 收集数组。
 */

import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';

import { createQueuedTask, type CharacterTask, type TaskLabels } from '@stratix/task-engine';

import { parseCapabilityRecord, type CapabilityRecord } from '../../core/capability';
import { defaultPolicy, type DispatchPolicy } from '../../core/dispatch-policy';
import type { TaskManager } from '../../core/task';
import { createStore } from '../../core/store';
import { PULL_TASK_UNASSIGNED_CHARACTER_ID } from '../../core/types';
import { enqueueReviewTask, type ReviewEnqueueOutcome } from '../services/review-service';

let dataDir = '';

beforeEach(async () => {
  dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'stratix-review-'));
});

afterEach(async () => {
  await fs.rm(dataDir, { recursive: true, force: true });
});

const GATES_JSON = path.join('task-artifacts', 'task_src', 'gates', 'gates.json');

/** 一条已过门禁的被评审任务（gates_passed、认领在 mini-lane 池的 worker 名下）。 */
function reviewedTask(overrides: Partial<CharacterTask> = {}): CharacterTask {
  return {
    id: 'task_src',
    characterId: 'pool:unclaimed',
    prompt: '修复门禁报错',
    status: 'completed',
    createdAt: 1000,
    startedAt: 2000,
    endedAt: 3000,
    output: '完成',
    source: 'pull',
    labels: { kind: 'code-light' },
    claim: { workerId: 'openclaw+mini-a3b#2', epoch: 1, claimedAt: 1500, leaseUntil: 999_999 },
    pipeline: { stage: 'gates_passed', attempts: 1, lastGateRun: `/data/${GATES_JSON}` },
    spec: { text: '修复门禁报错', version: 1 },
    priority: 'P2',
    ...overrides,
  } as CharacterTask;
}

/** 真实形状的能力记录（池 = mini-lane）。 */
function record(): CapabilityRecord {
  const parsed = parseCapabilityRecord({
    key: 'openclaw+mini-a3b',
    runtime: 'openclaw',
    model: 'mini-a3b',
    competence: { code: 'medium', docs: 'medium', ui: 'medium', analysis: 'medium' },
    pool: 'mini-lane',
  });
  if (!parsed) throw new Error('夹具记录不合法');
  return parsed;
}

function policy(): DispatchPolicy {
  return {
    ...defaultPolicy(),
    pools: { 'mini-lane': { modelFamilies: ['mini'], concurrency: 4 } },
    priority: { default: ['mini-lane'], byKind: {} },
  };
}

interface AssignedRecord {
  readonly prompt: string;
  readonly source?: string;
  readonly labels?: TaskLabels;
  readonly characterId: string;
  readonly priority?: string;
}

type Harness = ReturnType<typeof managerWith>;

/** store + assignTask 桩：入队分支的行为（建任务进 store），记录收到的入参。 */
function managerWith(behavior: 'ok' | 'reject' = 'ok') {
  const store = createStore();
  const assigned: AssignedRecord[] = [];
  let sequence = 0;
  const manager: Pick<TaskManager, 'store' | 'assignTask'> = {
    store,
    assignTask: (input) => {
      assigned.push({
        prompt: input.prompt,
        source: input.source,
        characterId: input.characterId,
        ...(input.labels ? { labels: input.labels } : {}),
        ...(input.priority !== undefined ? { priority: input.priority } : {}),
      });
      if (behavior === 'reject') return null;
      sequence += 1;
      const task = createQueuedTask({
        id: `task_review_${sequence}`,
        characterId: input.characterId,
        prompt: input.prompt,
        createdAt: 5_000,
        source: 'pull',
        ...(input.labels ? { labels: input.labels } : {}),
        ...(input.priority !== undefined ? { priority: input.priority } : {}),
      });
      store.patch({ tasks: [...(store.getState().tasks ?? []), task] });
      return task;
    },
  };
  return { store, assigned, manager };
}

async function writeGatesEvidence(gatesJson: Record<string, unknown>): Promise<void> {
  await fs.mkdir(path.dirname(path.join(dataDir, GATES_JSON)), { recursive: true });
  await fs.writeFile(path.join(dataDir, GATES_JSON), JSON.stringify(gatesJson), 'utf8');
}

async function enqueue(
  task: CharacterTask,
  harness: Harness,
  overrides: Partial<Parameters<typeof enqueueReviewTask>[0]> = {}
): Promise<{ outcome: ReviewEnqueueOutcome; assigned: readonly AssignedRecord[] }> {
  const outcome = await enqueueReviewTask({
    reviewedTask: task,
    manager: harness.manager,
    persistTask: () => undefined,
    gatesEvidencePath: path.join(dataDir, GATES_JSON),
    dataDir,
    readPolicy: () => policy(),
    readRegistry: () => [record()],
    ...overrides,
  });
  return { outcome, assigned: harness.assigned };
}

describe('enqueueReviewTask（gates_passed 后自动排评审任务）', () => {
  it('正常入队：kind=review + requires=[skill:review]，reviewOf 带被评审任务 id 与实现者池，补丁后的快照落库', async () => {
    const harness = managerWith();
    const persisted: CharacterTask[] = [];
    const { outcome } = await enqueue(reviewedTask(), harness, {
      persistTask: (snapshot) => persisted.push(snapshot),
    });
    expect(outcome.action).toBe('enqueued');
    if (outcome.action !== 'enqueued') return;
    expect(outcome.taskId).toBe('task_review_1');
    expect(outcome.reviewOf).toEqual({ taskId: 'task_src', pool: 'mini-lane', family: 'mini' });
    const assigned = harness.assigned[0];
    expect(assigned.source).toBe('pull');
    expect(assigned.characterId).toBe(PULL_TASK_UNASSIGNED_CHARACTER_ID);
    expect(assigned.labels).toEqual({ kind: 'review', requires: ['skill:review'] });
    expect(assigned.priority).toBe('P2');
    // reviewOf 补丁：入队后的快照带链路（assignTask 本身不收这个字段）。
    const stored = harness.store.getState().tasks?.find((item) => item.id === outcome.taskId);
    expect(stored?.reviewOf).toEqual({ taskId: 'task_src', pool: 'mini-lane', family: 'mini' });
    const lastPersisted = persisted.at(-1);
    expect(lastPersisted?.id).toBe(outcome.taskId);
    expect(lastPersisted?.reviewOf).toEqual({ taskId: 'task_src', pool: 'mini-lane', family: 'mini' });
  });

  it('幂等：同目标已有未结评审任务 → already_pending，不排第二条', async () => {
    const harness = managerWith();
    const pending = createQueuedTask({
      id: 'task_review_pending',
      characterId: PULL_TASK_UNASSIGNED_CHARACTER_ID,
      prompt: '评审',
      createdAt: 5_000,
      source: 'pull',
      labels: { kind: 'review', requires: ['skill:review'] },
      reviewOf: { taskId: 'task_src' },
    });
    harness.store.patch({ tasks: [pending] });
    const { outcome, assigned } = await enqueue(reviewedTask(), harness);
    expect(outcome).toEqual({ action: 'already_pending', taskId: 'task_review_pending' });
    expect(assigned).toHaveLength(0);
  });

  it('评审任务自己过门禁 → 不排「评审的评审」', async () => {
    const harness = managerWith();
    const reviewTask = reviewedTask({
      id: 'task_review_1',
      labels: { kind: 'review', requires: ['skill:review'] },
      reviewOf: { taskId: 'task_src', pool: 'mini-lane' },
    });
    const { outcome, assigned } = await enqueue(reviewTask, harness);
    expect(outcome).toEqual({ action: 'skipped', reason: 'review_task' });
    expect(assigned).toHaveLength(0);
  });

  it('阶段不是 gates_passed → skipped（不重排历史交付）', async () => {
    const harness = managerWith();
    const { outcome, assigned } = await enqueue(reviewedTask({ pipeline: { stage: 'delivered', attempts: 1 } }), harness);
    expect(outcome).toEqual({ action: 'skipped', reason: 'stage_not_gates_passed' });
    expect(assigned).toHaveLength(0);
  });

  it('非 pull 任务 → skipped', async () => {
    const harness = managerWith();
    const { outcome } = await enqueue(reviewedTask({ source: undefined }), harness);
    expect(outcome).toEqual({ action: 'skipped', reason: 'not_pull' });
  });

  it('assignTask 拒收（容量 / 指令超长）→ skipped assign_rejected，被评审任务停在 gates_passed', async () => {
    const harness = managerWith('reject');
    const { outcome, assigned } = await enqueue(reviewedTask(), harness);
    expect(outcome).toEqual({ action: 'skipped', reason: 'assign_rejected' });
    expect(assigned).toHaveLength(1);
  });

  it('门禁证据文件在 → 评审指令带证据路径、得分与逐条门禁', async () => {
    const harness = managerWith();
    await writeGatesEvidence({
      score: 1,
      gates: [
        { name: 'typecheck', exit: 0, required: true, timedOut: false },
        { name: 'eslint', exit: 0, required: true, timedOut: false },
      ],
    });
    const { assigned } = await enqueue(reviewedTask(), harness);
    const prompt = assigned[0].prompt;
    expect(prompt).toContain('gates.json（得分 1');
    expect(prompt).toContain('- typecheck（exit=0, required）');
    expect(prompt).toContain('stratix_review_submit');
  });

  it('门禁证据文件不在 → 指令如实写缺席，不编证据', async () => {
    const harness = managerWith();
    const { assigned } = await enqueue(reviewedTask(), harness);
    expect(assigned[0].prompt).toContain('门禁证据文件缺席');
  });

  it('工作区登记处有 retained 条目 → 评审指令带 diff 范围（git diff 基点..HEAD）', async () => {
    const harness = managerWith();
    await fs.mkdir(path.join(dataDir, 'task-workspaces'), { recursive: true });
    await fs.writeFile(
      path.join(dataDir, 'task-workspaces', 'registry.json'),
      JSON.stringify({
        version: 1,
        tasks: [
          {
            taskId: 'task_src',
            sourceRoot: dataDir,
            directory: path.join(dataDir, 'worktrees', 'task_src'),
            branch: 'stratix/task_src',
            baseRef: 'origin/master',
            baseCommit: 'abc123',
            retainRequested: true,
            state: 'retained',
            createdAt: new Date(1000).toISOString(),
          },
        ],
      }),
      'utf8'
    );
    const { outcome, assigned } = await enqueue(reviewedTask(), harness);
    expect(outcome.action).toBe('enqueued');
    expect(assigned[0].prompt).toContain(`git -C ${path.join(dataDir, 'worktrees', 'task_src')} diff abc123..HEAD`);
  });
});

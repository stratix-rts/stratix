/**
 * 单测：评审任务生命周期（app/services/review-service.ts，SAC C08）。
 * 切片一：enqueueReviewTask —— gates_passed 后自动排 kind=review 评审任务（requires=skill:review，
 *   reviewOf 带实现者池 / 族与被评审任务 id）、幂等（同目标未结评审任务不重排）、
 *   评审的评审不排、assignTask 拒收如实报、门禁证据与 diff 范围进指令。
 * 调度策略与能力登记表都注入（不读 dataDir 落盘件）；store / persistTask 用真实 core store + 收集数组。
 */

import { execFile } from 'child_process';
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';

import { createQueuedTask, type CharacterTask, type TaskLabels } from '@stratix-rts/task-engine';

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

/* ------------------------------------------------------------------ *
 * 切片三：createReviewService —— 裁决的收下（submitVerdict）与回读驱动（consume*）
 * ------------------------------------------------------------------ */

import { createReviewService, type ReviewConsumeOutcome, type ReviewService } from '../services/review-service';
import { emitWorldEvent, resetBus } from '../../core/bus';

const VERDICT_JSON = JSON.stringify({
  decision: 'request_changes',
  findings: [{ file: 'src/a.ts', line: 12, severity: 'blocker', note: '登录态没清' }],
  note: '总体要改',
});

/** 评审任务交付摘要：正文 + 结尾围栏 JSON（服务回落解析的就是它）。 */
const REVIEW_OUTPUT = `看完了。\n\`\`\`json\n${VERDICT_JSON}\n\`\`\``;

/** 一条在办的评审任务（认领在 worker-r 名下，链路指向 task_src）。 */
function reviewTask(overrides: Partial<CharacterTask> = {}): CharacterTask {
  return {
    id: 'task_review_1',
    characterId: 'pool:unclaimed',
    prompt: '评审',
    status: 'running',
    createdAt: 1000,
    startedAt: 1500,
    endedAt: null,
    output: '',
    source: 'pull',
    labels: { kind: 'review', requires: ['skill:review'] },
    claim: { workerId: 'worker-r', epoch: 2, claimedAt: 1500, leaseUntil: 999_999 },
    reviewOf: { taskId: 'task_src', pool: 'mini-lane', family: 'mini' },
    pipeline: { stage: 'delivered', attempts: 1 },
    ...overrides,
  } as CharacterTask;
}

function serviceWith(harness: ReturnType<typeof managerWith>, overrides: Partial<Parameters<typeof createReviewService>[0]> = {}): ReviewService {
  return createReviewService({
    manager: harness.manager,
    persistTask: () => undefined,
    dataDir,
    now: () => 5_000,
    ...overrides,
  });
}

describe('createReviewService.submitVerdict（裁决的收下）', () => {
  it('持有校验过了就收下：reviewer / reviewedAt 由服务落，暂存一条', () => {
    const harness = managerWith();
    harness.store.patch({ tasks: [reviewedTask(), reviewTask()] });
    const service = serviceWith(harness);
    const outcome = service.submitVerdict({
      taskId: 'task_review_1',
      workerId: 'worker-r',
      claimEpoch: 2,
      decision: 'request_changes',
      findings: [{ severity: 'blocker', note: '登录态没清' }],
      note: '总体要改',
    });
    expect(outcome.ok).toBe(true);
    expect(service.pendingVerdictCount()).toBe(1);
    if (outcome.ok) {
      expect(outcome.verdict.reviewer).toBe('worker-r');
      expect(outcome.verdict.reviewedAt).toBe(5_000);
    }
    service.stop();
  });

  it('不是持有者 / epoch 不对 / 不是评审任务 / 任务不存在，各自如实拒', () => {
    const harness = managerWith();
    // 一条在办的非评审任务（kind 检查只在持有校验通过后才轮得到 —— 不向非持有者泄露任务形状）。
    const plainRunning = {
      ...reviewedTask({ id: 'task_plain' }),
      status: 'running',
      startedAt: 1500,
      endedAt: null,
    } as CharacterTask;
    harness.store.patch({ tasks: [reviewedTask(), plainRunning, reviewTask()] });
    const service = serviceWith(harness);
    const held = {
      taskId: 'task_review_1',
      decision: 'approve' as const,
      findings: [],
    };
    expect(service.submitVerdict({ ...held, workerId: 'worker-x', claimEpoch: 2 }).ok).toBe(false);
    const wrongEpoch = service.submitVerdict({ ...held, workerId: 'worker-r' });
    expect(wrongEpoch.ok === false && wrongEpoch.code).toBe('claim_epoch_mismatch');
    // 持有校验先过（用这条在办任务自己的认领身份），然后才轮到 kind 检查。
    const notReview = service.submitVerdict({
      taskId: 'task_plain',
      workerId: 'openclaw+mini-a3b#2',
      claimEpoch: 1,
      decision: 'approve',
      findings: [],
    });
    expect(notReview.ok === false && notReview.code).toBe('not_review_task');
    const missing = service.submitVerdict({ taskId: 'task_ghost', workerId: 'worker-r', claimEpoch: 1, decision: 'approve', findings: [] });
    expect(missing.ok === false && missing.code).toBe('task_not_found');
    expect(service.pendingVerdictCount()).toBe(0);
    service.stop();
  });

  it('暂存有界：超过上限丢最旧（不随任务数无界增长）', () => {
    const harness = managerWith();
    const tasks: CharacterTask[] = [];
    for (let index = 0; index < 3; index++) {
      tasks.push(reviewTask({ id: `task_review_${index}`, claim: { workerId: `worker-${index}`, epoch: 1, claimedAt: 1000, leaseUntil: 999_999 } }));
    }
    harness.store.patch({ tasks });
    const service = serviceWith(harness, { maxStoredVerdicts: 2 });
    for (let index = 0; index < 3; index++) {
      const outcome = service.submitVerdict({
        taskId: `task_review_${index}`,
        workerId: `worker-${index}`,
        claimEpoch: 1,
        decision: 'approve',
        findings: [],
      });
      expect(outcome.ok).toBe(true);
    }
    expect(service.pendingVerdictCount()).toBe(2);
    service.stop();
  });
});

describe('createReviewService.consumeReviewTaskCompleted（裁决回读驱动被评审任务）', () => {
  it('暂存的 approve → 被评审任务 review_passed，暂存清空', async () => {
    const harness = managerWith();
    const persisted: CharacterTask[] = [];
    harness.store.patch({ tasks: [reviewedTask(), reviewTask()] });
    const service = serviceWith(harness, { persistTask: (snapshot) => persisted.push(snapshot) });
    service.submitVerdict({
      taskId: 'task_review_1',
      workerId: 'worker-r',
      claimEpoch: 2,
      decision: 'approve',
      findings: [],
    });
    const outcome = await service.consumeReviewTaskCompleted(reviewTask());
    expect(outcome).toEqual({ action: 'approved', taskId: 'task_src' });
    const target = harness.store.getState().tasks?.find((item) => item.id === 'task_src');
    expect(target?.pipeline?.stage).toBe('review_passed');
    expect(persisted.at(-1)?.pipeline?.stage).toBe('review_passed');
    expect(service.pendingVerdictCount()).toBe(0);
    service.stop();
  });

  it('回落解析输出里的 JSON：request_changes → 返修（SPEC 附注并进 findings、回 queued、旧租约作废、工作区回收）', async () => {
    const harness = managerWith();
    const gitCalls: string[][] = [];
    harness.store.patch({ tasks: [reviewedTask(), reviewTask({ output: REVIEW_OUTPUT })] });
    await fs.mkdir(path.join(dataDir, 'task-workspaces'), { recursive: true });
    await fs.writeFile(
      path.join(dataDir, 'task-workspaces', 'registry.json'),
      JSON.stringify({
        version: 1,
        tasks: [{
          taskId: 'task_src', sourceRoot: dataDir, directory: path.join(dataDir, 'wt'), branch: 'b',
          baseRef: 'origin/master', baseCommit: 'abc', retainRequested: true, state: 'retained',
          createdAt: new Date(1000).toISOString(),
        }],
      }),
      'utf8'
    );
    const service = serviceWith(harness, { runGit: async (_cwd, args) => { gitCalls.push([...args]); return ''; } });
    const outcome = await service.consumeReviewTaskCompleted(reviewTask({ output: REVIEW_OUTPUT }));
    expect(outcome).toEqual({ action: 'rework', taskId: 'task_src', round: 2 });
    const target = harness.store.getState().tasks?.find((item) => item.id === 'task_src');
    expect(target?.status).toBe('queued');
    expect(target?.pipeline?.stage).toBe('queued');
    expect(target?.pipeline?.lastError).toContain('评审 request_changes');
    expect(target?.spec?.version).toBe(2);
    // R4-02：附注带上上一轮交付的去向（分支 b / HEAD abc / 归档目录 wt-r1）—— 与门禁侧同一句式。
    expect(target?.spec?.notes).toEqual([
      '评审意见：总体要改',
      '[blocker] src/a.ts:12 登录态没清',
      `上一轮交付已保留：分支 b（HEAD abc、目录 ${path.join(dataDir, 'wt')}-r1），下一轮在同一工作区路径从该提交接着改`,
    ]);
    expect(target?.startedAt).toBeNull();
    expect(target?.endedAt).toBeNull();
    expect(target?.claim?.epoch).toBe(2);
    expect(target?.claim?.expiredAt).toBe(5_000);
    expect(gitCalls.some((args) => args.includes('worktree'))).toBe(true);
    service.stop();
  });

  it('评审返修也接工作区（SAC FIX5 · R4-02，真 git）：request_changes ⇒ worktree 归档 + workspace 合同改写（新分支 + 上轮 HEAD），按合同重建起步就带上一轮交付', async () => {
    // 真 git 夹具（与门禁返修真 git 用例同一形状）：源仓库 + 上一轮 worktree（带一个真提交）。
    const sourceRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'stratix-review-rework-src-'));
    const realData = await fs.mkdtemp(path.join(os.tmpdir(), 'stratix-review-rework-data-'));
    try {
      const gitIn = (cwd: string, args: readonly string[]): Promise<string> =>
        new Promise((resolve, reject) => {
          execFile(
            'git',
            [...args],
            { cwd, timeout: 10_000, windowsHide: true },
            (error, stdout) => (error ? reject(error) : resolve(stdout))
          );
        });
      await gitIn(sourceRoot, ['init', '-q', '-b', 'main']);
      await gitIn(sourceRoot, ['config', 'user.email', 't@t']);
      await gitIn(sourceRoot, ['config', 'user.name', 't']);
      await fs.writeFile(path.join(sourceRoot, 'base.txt'), 'base\n', 'utf8');
      await gitIn(sourceRoot, ['add', '-A']);
      await gitIn(sourceRoot, ['commit', '-qm', 'base']);
      const baseCommit = (await gitIn(sourceRoot, ['rev-parse', 'HEAD'])).trim();
      const taskId = 'task_review_rework_real';
      const directory = path.join(realData, 'task-workspaces', taskId, 'worktree');
      await fs.mkdir(path.dirname(directory), { recursive: true });
      await gitIn(sourceRoot, ['worktree', 'add', '-b', `stratix/${taskId}`, directory, baseCommit]);
      // 上一轮的交付：改文件 + 真提交。
      await fs.writeFile(path.join(directory, 'feature.txt'), '上一轮的交付\n', 'utf8');
      await gitIn(directory, ['add', '-A']);
      await gitIn(directory, ['commit', '-qm', 'round-1 delivery']);
      const roundOneHead = (await gitIn(directory, ['rev-parse', 'HEAD'])).trim();
      await fs.writeFile(
        path.join(realData, 'task-workspaces', 'registry.json'),
        JSON.stringify({
          version: 1,
          tasks: [{
            taskId,
            sourceRoot,
            directory,
            branch: `stratix/${taskId}`,
            baseRef: 'HEAD',
            baseCommit,
            retainRequested: true,
            state: 'retained',
            headCommit: roundOneHead,
            createdAt: '2026-12-10T00:00:00.000Z',
          }],
        }),
        'utf8'
      );

      const harness = managerWith();
      harness.store.patch({
        tasks: [
          reviewedTask({
            id: taskId,
            workspace: { retain: true, baseRef: 'HEAD', branch: `stratix/${taskId}` },
          }),
          reviewTask({ output: REVIEW_OUTPUT, reviewOf: { taskId, pool: 'mini-lane', family: 'mini' } }),
        ],
      });
      // 不注 runGit：走缺省 execGateGit（真 git），与门禁侧同一条归档实现。
      const service = serviceWith(harness, { dataDir: realData });
      const outcome = await service.consumeReviewTaskCompleted(reviewTask({ output: REVIEW_OUTPUT, reviewOf: { taskId, pool: 'mini-lane', family: 'mini' } }));
      expect(outcome).toEqual({ action: 'rework', taskId, round: 2 });

      const saved = harness.store.getState().tasks?.find((item) => item.id === taskId);
      const archivedDirectory = `${directory}-r1`;
      const nextBranch = `stratix/${taskId}-r2`;
      // 合同改写（R4-02 的核心）：下一轮认领拿新分支名 + 上一轮 HEAD 当基点。
      expect(saved?.workspace).toMatchObject({ retain: true, baseRef: roundOneHead, branch: nextBranch });
      // 附注带上一轮去向（新 worker 找得到上一轮做了什么）。
      expect(
        saved?.spec?.notes?.some(
          (note) =>
            note.includes('上一轮交付已保留') &&
            note.includes(`stratix/${taskId}`) &&
            note.includes(roundOneHead.slice(0, 12)) &&
            note.includes(archivedDirectory)
        )
      ).toBe(true);
      // 真 git 效果：分支仍在（原提交可解析）、worktree 挪到 -r1、内容原样。
      expect((await gitIn(sourceRoot, ['rev-parse', '--verify', `stratix/${taskId}`])).trim()).toBe(roundOneHead);
      await expect(fs.readFile(path.join(archivedDirectory, 'feature.txt'), 'utf8')).resolves.toBe('上一轮的交付\n');
      expect(await gitIn(sourceRoot, ['worktree', 'list', '--porcelain'])).toContain(archivedDirectory);
      // 反例的正面（R4-02 病根）：按**改写后的任务合同**做下一轮认领的 prepare（worktree add -b <合同分支> <原路径> <合同基点>）
      // 必须走得通，且新工作区起步就带着上一轮的交付。修前合同还是旧分支名（被归档 worktree 占着）⇒ 这里会撞死。
      const contract = saved?.workspace;
      if (!contract?.branch || !contract.baseRef) throw new Error('夹具前置不成立：任务合同没有改写出分支与基点');
      await gitIn(sourceRoot, ['worktree', 'add', '-b', contract.branch, directory, contract.baseRef]);
      await expect(fs.readFile(path.join(directory, 'feature.txt'), 'utf8')).resolves.toBe('上一轮的交付\n');
      expect((await gitIn(directory, ['rev-parse', 'HEAD'])).trim()).toBe(roundOneHead);
      // 登记处：目录指向归档位、分支字段不动、仍 retained。
      const raw = JSON.parse(
        await fs.readFile(path.join(realData, 'task-workspaces', 'registry.json'), 'utf8')
      ) as { tasks: { state: string; directory: string; branch: string }[] };
      expect(raw.tasks[0]).toMatchObject({ state: 'retained', directory: archivedDirectory, branch: `stratix/${taskId}` });
      service.stop();
    } finally {
      await fs.rm(sourceRoot, { recursive: true, force: true });
      await fs.rm(realData, { recursive: true, force: true });
    }
  }, 30_000);

  it('第 2 轮再被要求返修（attempts=2）→ 转副驾 needs_copilot + 挂起提问', async () => {
    const harness = managerWith();
    harness.store.patch({
      tasks: [
        reviewedTask({ pipeline: { stage: 'gates_passed', attempts: 2 } }),
        reviewTask({ output: REVIEW_OUTPUT }),
      ],
    });
    const service = serviceWith(harness);
    const outcome = await service.consumeReviewTaskCompleted(reviewTask({ output: REVIEW_OUTPUT }));
    expect(outcome).toEqual({ action: 'needs_copilot', taskId: 'task_src', why: 'verdict' });
    const target = harness.store.getState().tasks?.find((item) => item.id === 'task_src');
    expect(target?.status).toBe('running');
    expect(target?.pipeline?.stage).toBe('needs_copilot');
    expect(target?.pipeline?.question?.text).toContain('评审 request_changes');
    service.stop();
  });

  it('裁决读不出（散文、无暂存）→ 如实转副驾，不猜结论', async () => {
    const harness = managerWith();
    harness.store.patch({ tasks: [reviewedTask(), reviewTask({ output: '看了一遍，挺好的，没问题。' })] });
    const service = serviceWith(harness);
    const outcome = await service.consumeReviewTaskCompleted(reviewTask({ output: '看了一遍，挺好的，没问题。' }));
    expect(outcome).toEqual({ action: 'needs_copilot', taskId: 'task_src', why: 'unparseable' });
    const target = harness.store.getState().tasks?.find((item) => item.id === 'task_src');
    expect(target?.pipeline?.stage).toBe('needs_copilot');
    expect(target?.pipeline?.question?.text).toContain('裁决读不出');
    service.stop();
  });

  it('暂存裁决优先于输出里的任何 JSON；consume 之后暂存清掉（第二次完结不再驱动）', async () => {
    const harness = managerWith();
    const changesOutput = `\`\`\`json\n${JSON.stringify({ decision: 'request_changes', findings: [] })}\n\`\`\``;
    harness.store.patch({
      tasks: [
        reviewedTask(),
        reviewTask({ output: changesOutput }),
      ],
    });
    const service = serviceWith(harness);
    service.submitVerdict({
      taskId: 'task_review_1',
      workerId: 'worker-r',
      claimEpoch: 2,
      decision: 'approve',
      findings: [],
    });
    // 输出里那份 request_changes 在，但显式提交的 approve 优先 —— 结果是放行不是返修。
    const first = await service.consumeReviewTaskCompleted(reviewTask({ output: changesOutput }));
    expect(first).toEqual({ action: 'approved', taskId: 'task_src' });
    // 第二份（输出里的 request_changes）晚到：目标任务已离开 gates_passed → 幂等跳过。
    const second = await service.consumeReviewTaskCompleted(reviewTask());
    expect(second).toEqual({ action: 'skipped', reason: 'target_not_gates_passed' });
    service.stop();
  });

  it('链路缺失 / 目标不在 / 目标不在 gates_passed：幂等跳过，不瞎写', async () => {
    const harness = managerWith();
    harness.store.patch({ tasks: [reviewedTask()] });
    const service = serviceWith(harness);
    expect(await service.consumeReviewTaskCompleted(reviewTask({ reviewOf: undefined }))).toEqual({
      action: 'skipped', reason: 'no_target',
    });
    expect(await service.consumeReviewTaskCompleted(reviewTask({ reviewOf: { taskId: 'task_ghost' } }))).toEqual({
      action: 'skipped', reason: 'target_missing',
    });
    // 目标已离开 gates_passed（比如上一轮已裁决完）：晚到的重放幂等跳过。
    harness.store.patch({ tasks: [reviewedTask({ pipeline: { stage: 'review_passed', attempts: 1 } })] });
    expect(
      await service.consumeReviewTaskCompleted(
        reviewTask({ reviewOf: { taskId: 'task_src' } })
      )
    ).toEqual({ action: 'skipped', reason: 'target_not_gates_passed' });
    service.stop();
  });
});

describe('createReviewService.consumeReviewTaskFailed（评审任务失败 → 目标转副驾）', () => {
  it('评审任务 failed：被评审任务 needs_copilot，提问正文带评审失败原因', async () => {
    const harness = managerWith();
    harness.store.patch({
      tasks: [
        reviewedTask(),
        reviewTask({ pipeline: { stage: 'delivered', attempts: 1, lastError: 'other：环境起不来' } }),
      ],
    });
    const service = serviceWith(harness);
    const outcome = await service.consumeReviewTaskFailed(reviewTask());
    expect(outcome).toEqual({ action: 'needs_copilot', taskId: 'task_src', why: 'review_failed' });
    const target = harness.store.getState().tasks?.find((item) => item.id === 'task_src');
    expect(target?.status).toBe('running');
    expect(target?.pipeline?.stage).toBe('needs_copilot');
    expect(target?.pipeline?.question?.text).toContain('评审任务 task_review_1 失败');
    service.stop();
  });
});

describe('createReviewService 与总线（评审任务完结事件驱动回读）', () => {
  beforeEach(() => {
    resetBus();
  });

  afterEach(() => {
    resetBus();
  });

  it('task.completed 事件进来 → 裁决自动回读（无需手工调 consume）', async () => {
    const harness = managerWith();
    const persisted: CharacterTask[] = [];
    harness.store.patch({
      tasks: [
        reviewedTask(),
        reviewTask({ output: `\`\`\`json\n${JSON.stringify({ decision: 'approve', findings: [] })}\n\`\`\`` }),
      ],
    });
    const service = serviceWith(harness, { persistTask: (snapshot) => persisted.push(snapshot) });
    emitWorldEvent({ type: 'task.completed', task: reviewTask({ output: `\`\`\`json\n${JSON.stringify({ decision: 'approve', findings: [] })}\n\`\`\`` }) });
    await new Promise((resolve) => setTimeout(resolve, 60));
    const target = harness.store.getState().tasks?.find((item) => item.id === 'task_src');
    expect(target?.pipeline?.stage).toBe('review_passed');
    expect(persisted.at(-1)?.pipeline?.stage).toBe('review_passed');
    service.stop();
    expect(await service.consumeReviewTaskCompleted(reviewTask())).toEqual({
      action: 'skipped', reason: 'target_not_gates_passed',
    });
  });
});

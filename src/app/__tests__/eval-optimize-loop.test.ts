/** task_186 验收：真实 worktree/命令输出下的独立复核、差异返修与共享护栏。 */

import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

import {
  createEvalOptimizeLoopService,
  createMemoryEvalOptimizeLoopStore,
  type EvalOptimizeImplementInput,
  type EvalOptimizeLoopState,
  type EvalOptimizeReviewInput,
  type EvalOptimizeStartInput,
} from '../services/eval-optimize-loop';
import {
  createNodeEvalOptimizeDiffReader,
  createNodeEvalOptimizeVerifier,
} from '../services/eval-optimize-evidence-node';
import { createNodeEvalOptimizeLoopStore } from '../services/persistence/eval-optimize-loop-store-node';
import { MAX_WORKER_CONTEXT_PROJECT_GOAL_LENGTH, type EvalOptimizeWorkerContext } from '../services/worker-context';

const temps: string[] = [];

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' });
}

function workspace(): { cwd: string; branch: string; baseCommit: string; auditDir: string } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-eval-loop-'));
  temps.push(root);
  const source = path.join(root, 'source');
  const cwd = path.join(root, 'worktree');
  fs.mkdirSync(source);
  git(source, 'init');
  git(source, 'config', 'user.email', 'eval@example.invalid');
  git(source, 'config', 'user.name', 'Eval Test');
  fs.writeFileSync(path.join(source, 'README.md'), 'base\n');
  git(source, 'add', 'README.md');
  git(source, 'commit', '-m', 'base');
  const baseCommit = git(source, 'rev-parse', 'HEAD').trim();
  const branch = 'stratix/eval-acceptance';
  git(source, 'worktree', 'add', '-b', branch, cwd, baseCommit);
  return { cwd, branch, baseCommit, auditDir: path.join(root, 'audit') };
}

const VERIFY_FIXED = `node -e "const fs=require('fs');const actual=fs.readFileSync('result.txt','utf8').trim();if(actual!=='fixed'){console.error('expected fixed, got '+actual);process.exit(1)};console.log('Tests: 1 passed, 0 failed')"`;

function input(
  site: ReturnType<typeof workspace>,
  patch: Partial<EvalOptimizeStartInput> = {},
): EvalOptimizeStartInput {
  return {
    taskId: 'task_186_acceptance',
    prompt: '把 result.txt 修到真实测试通过',
    implementerId: 'worker-agent',
    reviewerId: 'reviewer-agent',
    workspace: { cwd: site.cwd, branch: site.branch, baseCommit: site.baseCommit },
    verificationCommands: [VERIFY_FIXED],
    ...patch,
  };
}

function evidence() {
  return {
    verifier: createNodeEvalOptimizeVerifier(),
    diffReader: createNodeEvalOptimizeDiffReader(),
  };
}

function reviewing(inputLog: EvalOptimizeReviewInput[] = []) {
  return {
    async review(reviewInput: EvalOptimizeReviewInput) {
      inputLog.push(reviewInput);
      return {
        reviewerId: reviewInput.reviewerId,
        decision: reviewInput.verificationPassed ? 'pass' as const : 'rework' as const,
        summary: reviewInput.verificationPassed ? '真实输出与 diff 一致，通过' : '测试红灯，按差异返修',
        differences: reviewInput.verificationPassed ? [] : [{
          path: 'result.txt', expected: 'fixed', actual: `第 ${reviewInput.attempt} 轮仍未通过真实验证`,
        }],
        usage: { outputEvents: 1 },
      };
    },
  };
}

afterEach(() => {
  for (const directory of temps.splice(0)) fs.rmSync(directory, { recursive: true, force: true });
});

test('首轮真实失败会自动带 diff/测试差异返修，第二轮在原 worktree 修复后才通过', async () => {
  const site = workspace();
  const implementations: EvalOptimizeImplementInput[] = [];
  const reviews: EvalOptimizeReviewInput[] = [];
  const service = createEvalOptimizeLoopService({
    ...evidence(),
    reviewer: reviewing(reviews),
    getActiveDriver: () => 'ui-copilot',
    driverConfirmer: {
      confirm: async (confirmInput) => ({
        driverId: confirmInput.driverId,
        decision: 'approve_merge',
        summary: '验证和独立复核均通过，授权后续合并',
      }),
    },
    implementer: {
      async run(implementInput) {
        implementations.push(implementInput);
        const fixed = implementInput.attempt === 2;
        fs.writeFileSync(path.join(site.cwd, 'result.txt'), fixed ? 'fixed\n' : 'broken\n');
        return {
          summary: fixed ? '按第 1 轮差异改为 fixed' : '首轮已自称完成，但写入 broken',
          claimedCompleted: true,
          usage: { outputEvents: 1 },
        };
      },
    },
  });

  const state = await service.start(input(site, { instanceId: 'wsp_eval' }));
  expect(state.status).toBe('completed');
  expect(state.attempts).toHaveLength(2);
  expect(state.attempts[0]).toMatchObject({
    status: 'rework',
    implementation: { claimedCompleted: true },
    verification: [{ status: 'failed', exitCode: 1 }],
    review: { reviewerId: 'reviewer-agent', decision: 'rework', effectiveDecision: 'rework' },
  });
  expect(state.attempts[0]?.verification[0]?.stderr).toContain('expected fixed, got broken');
  expect(state.attempts[0]?.diff?.patch).toContain('?? result.txt');
  expect(state.attempts[0]?.diff?.patch).toContain('+broken');
  expect(state.attempts[0]?.reworkPrompt).toContain('expected fixed, got broken');
  expect(state.attempts[0]?.reworkPrompt).toContain('"expected": "fixed"');
  expect(implementations[1]?.prompt).toBe(state.attempts[0]?.reworkPrompt);
  expect(implementations.map((item) => [item.workspace.cwd, item.workspace.branch])).toEqual([
    [site.cwd, site.branch], [site.cwd, site.branch],
  ]);
  expect(reviews[0]?.diff.changes.untracked).toContain('result.txt');
  expect(reviews[0]?.implementerId).toBe('worker-agent');
  expect(reviews[0]?.reviewerId).toBe('reviewer-agent');
  expect(state.attempts[1]).toMatchObject({
    status: 'passed', verification: [{ status: 'passed', exitCode: 0 }],
    review: { effectiveDecision: 'pass' },
  });
  expect(state.humanAction).toBeNull();
  expect(state.confirmations).toEqual([
    expect.objectContaining({
      driverId: 'ui-copilot', decision: 'approve_merge', reason: 'merge_confirmation',
    }),
  ]);
  expect(state.budget.usedOutputEvents).toBe(4);
  console.log(`[task_186 acceptance] first=exit ${state.attempts[0]?.verification[0]?.exitCode}, second=exit ${state.attempts[1]?.verification[0]?.exitCode}, attempts=${state.attempts.length}, merge=${state.confirmations?.[0]?.decision}`);
});

test('默认三轮上限自动停止转人工，每轮都有真实失败原因、diff 与返修差异', async () => {
  const site = workspace();
  let implementations = 0;
  const service = createEvalOptimizeLoopService({
    ...evidence(),
    reviewer: reviewing(),
    implementer: {
      async run(implementInput) {
        implementations += 1;
        fs.writeFileSync(path.join(site.cwd, 'result.txt'), `broken-${implementInput.attempt}\n`);
        return { summary: `第 ${implementInput.attempt} 轮产出`, claimedCompleted: true, usage: { outputEvents: 1 } };
      },
    },
  });
  const state = await service.start(input(site));
  expect(implementations).toBe(3);
  expect(state).toMatchObject({
    status: 'needs_human', currentAttempt: 3, maxAttempts: 3,
    humanAction: { kind: 'intervention', reason: 'max_attempts' },
  });
  expect(state.attempts.map((attempt) => attempt.attempt)).toEqual([1, 2, 3]);
  for (const attempt of state.attempts) {
    expect(attempt.failureReason).toContain('真实验证失败');
    expect(attempt.verification[0]?.exitCode).toBe(1);
    expect(attempt.diff?.patch).toContain('?? result.txt');
    expect(attempt.review?.differences).toEqual(expect.arrayContaining([
      expect.objectContaining({ path: 'result.txt', expected: 'fixed' }),
    ]));
    expect(attempt.reworkPrompt).toContain(`failedAttempt: ${attempt.attempt}`);
  }
  expect(fs.readFileSync(path.join(site.cwd, 'result.txt'), 'utf8')).toBe('broken-3\n');
  console.log(`[task_186 acceptance] max-attempts status=${state.status}, reason=${state.humanAction?.reason}, rounds=${state.attempts.map((attempt) => `${attempt.attempt}:exit${attempt.verification[0]?.exitCode}`).join(',')}`);
});

test('输出预算跨轮累计而不重置，耗尽后不再给下一轮新预算', async () => {
  const site = workspace();
  let implementations = 0;
  const remaining: Array<number | null> = [];
  const service = createEvalOptimizeLoopService({
    ...evidence(),
    reviewer: reviewing(),
    implementer: {
      async run(implementInput) {
        implementations += 1;
        remaining.push(implementInput.remainingOutputEvents);
        fs.writeFileSync(path.join(site.cwd, 'result.txt'), 'broken\n');
        // worker 1 + reviewer 1；max=4 恰好允许两个完整失败轮，第三轮不能再启动。
        return { summary: '仍失败', claimedCompleted: true, usage: { outputEvents: 1 } };
      },
    },
  });
  const state = await service.start(input(site, { maxAttempts: 5, maxOutputEvents: 4 }));
  expect(state.status).toBe('needs_human');
  expect(state.humanAction?.reason).toBe('budget_exceeded');
  expect(state.attempts).toHaveLength(2);
  expect(implementations).toBe(2);
  expect(remaining).toEqual([4, 2]);
  expect(state.budget).toMatchObject({ maxOutputEvents: 4, usedOutputEvents: 4 });
  expect(fs.existsSync(path.join(site.cwd, 'result.txt'))).toBe(true);
  console.log(`[task_186 acceptance] shared-output-budget=${state.budget.usedOutputEvents}/${state.budget.maxOutputEvents}, remaining-seen=${remaining.join(',')}, status=${state.status}`);
});

test('硬超时跨实施/验证/复核共享，第二轮看到更小剩余时间且到时转人工', async () => {
  const site = workspace();
  const remaining: number[] = [];
  const service = createEvalOptimizeLoopService({
    ...evidence(),
    reviewer: reviewing(),
    implementer: {
      async run(implementInput) {
        remaining.push(implementInput.remainingMs);
        fs.writeFileSync(path.join(site.cwd, 'result.txt'), 'broken\n');
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(resolve, 60);
          implementInput.signal.addEventListener('abort', () => {
            clearTimeout(timer);
            reject(new Error('implementation aborted'));
          }, { once: true });
        });
        return { summary: '慢实施', claimedCompleted: true, usage: { outputEvents: 1 } };
      },
    },
  });
  const state = await service.start(input(site, { timeoutMs: 220, maxAttempts: 4 }));
  expect(state.status).toBe('needs_human');
  expect(state.humanAction?.reason).toBe('deadline_exceeded');
  expect(state.attempts.length).toBeGreaterThanOrEqual(1);
  expect(remaining.length).toBeGreaterThanOrEqual(2);
  expect(remaining[1]!).toBeLessThan(remaining[0]!);
  expect(state.budget.timeoutMs).toBe(220);
  expect(fs.existsSync(path.join(site.cwd, 'result.txt'))).toBe(true);
  console.log(`[task_186 acceptance] shared-deadline remaining=${remaining.join(',')}ms, reason=${state.humanAction?.reason}`);
});

test('一键 halt 中止在跑阶段，JSON 审计与 worktree 已产出均保留', async () => {
  const site = workspace();
  const store = createNodeEvalOptimizeLoopStore(site.auditDir);
  let started!: () => void;
  const running = new Promise<void>((resolve) => { started = resolve; });
  let verifications = 0;
  const service = createEvalOptimizeLoopService({
    verifier: { async run() { verifications += 1; return []; } },
    diffReader: createNodeEvalOptimizeDiffReader(),
    reviewer: reviewing(),
    implementer: {
      async run(implementInput) {
        fs.writeFileSync(path.join(site.cwd, 'result.txt'), 'partial-output\n');
        started();
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(resolve, 5000);
          implementInput.signal.addEventListener('abort', () => {
            clearTimeout(timer);
            reject(new Error('halted by user'));
          }, { once: true });
        });
        return { summary: '不应到达', claimedCompleted: true, usage: { outputEvents: 1 } };
      },
    },
    store,
  });
  const starting = service.start(input(site));
  await running;
  const halted = service.haltForTask('task_186_acceptance');
  expect(halted?.status).toBe('halted');
  const state = await starting;
  expect(state.status).toBe('halted');
  expect(verifications).toBe(0);
  expect(fs.readFileSync(path.join(site.cwd, 'result.txt'), 'utf8')).toBe('partial-output\n');
  expect(state.workspace.cwd).toBe(site.cwd);
  expect(state.attempts[0]?.status).toBe('halted');
  const auditPath = path.join(site.auditDir, `${state.loopId}.json`);
  expect(fs.existsSync(auditPath)).toBe(true);
  const restored = createEvalOptimizeLoopService({
    implementer: { run: async () => { throw new Error('not used'); } },
    reviewer: reviewing(), ...evidence(), store,
  }).getForTask('task_186_acceptance');
  expect(restored?.status).toBe('halted');
  expect(restored?.audit.some((event) => event.type === 'halted')).toBe(true);
  console.log(`[task_186 acceptance] halt=${state.status}, retained=${fs.existsSync(state.workspace.cwd)}, audit=${auditPath}`);
});

test('实现者不能自批；测试失败时 reviewer 的 pass 也会被真实验证否决', async () => {
  const site = workspace();
  const base = input(site);
  const service = createEvalOptimizeLoopService({
    ...evidence(), reviewer: reviewing(),
    implementer: { run: async () => ({ summary: 'x', claimedCompleted: true, usage: { outputEvents: 0 } }) },
  });
  await expect(service.start({ ...base, reviewerId: base.implementerId })).rejects.toThrow('禁止自批');

  let calls = 0;
  const falselyApproved = createEvalOptimizeLoopService({
    ...evidence(),
    implementer: {
      run: async () => {
        calls += 1;
        fs.writeFileSync(path.join(site.cwd, 'result.txt'), 'broken\n');
        return { summary: '自称完成', claimedCompleted: true, usage: { outputEvents: 0 } };
      },
    },
    reviewer: {
      review: async (reviewInput) => ({
        reviewerId: reviewInput.reviewerId, decision: 'pass', summary: '错误地放行',
        differences: [], usage: { outputEvents: 0 },
      }),
    },
  });
  const state = await falselyApproved.start({ ...base, maxAttempts: 1 });
  expect(calls).toBe(1);
  expect(state.status).toBe('needs_human');
  expect(state.attempts[0]?.review).toMatchObject({ decision: 'pass', effectiveDecision: 'rework' });
  expect(state.attempts[0]?.failureReason).toContain('真实验证失败');
});

test('task_187：超轮次由活跃副驾加轮并批准合并，全程无需人类且身份可审计', async () => {
  const site = workspace();
  const confirmations: string[] = [];
  const service = createEvalOptimizeLoopService({
    ...evidence(),
    reviewer: reviewing(),
    getActiveDriver: (instanceId) => instanceId === 'wsp_eval' ? 'ui-copilot' : null,
    driverConfirmer: {
      confirm: async (confirmInput) => {
        confirmations.push(`${confirmInput.reason}:${confirmInput.driverId}`);
        if (confirmInput.reason === 'max_attempts') {
          return {
            driverId: 'ui-copilot', decision: 'continue', summary: '只差一处修复，追加一轮',
            additionalAttempts: 1,
          };
        }
        return { driverId: 'ui-copilot', decision: 'approve_merge', summary: '真实验证已通过，授权合并' };
      },
    },
    implementer: {
      run: async (implementInput) => {
        const fixed = implementInput.attempt === 2;
        fs.writeFileSync(path.join(site.cwd, 'result.txt'), fixed ? 'fixed\n' : 'broken\n');
        return { summary: fixed ? '副驾加轮后修复' : '首轮未修好', claimedCompleted: true, usage: { outputEvents: 1 } };
      },
    },
  });
  const state = await service.start(input(site, { instanceId: 'wsp_eval', maxAttempts: 1 }));
  expect(state.status).toBe('completed');
  expect(state.maxAttempts).toBe(2);
  expect(state.attempts.map((attempt) => attempt.verification[0]?.exitCode)).toEqual([1, 0]);
  expect(state.humanAction).toBeNull();
  expect(confirmations).toEqual(['max_attempts:ui-copilot', 'merge_confirmation:ui-copilot']);
  expect(state.confirmations).toEqual([
    expect.objectContaining({ driverId: 'ui-copilot', decision: 'continue', additionalAttempts: 1 }),
    expect.objectContaining({ driverId: 'ui-copilot', decision: 'approve_merge' }),
  ]);
  expect(state.audit.filter((item) => item.type === 'driver_decided')).toHaveLength(2);
  console.log(`[task_187 acceptance] active-driver rounds=${state.attempts.length}, exits=${state.attempts.map((attempt) => attempt.verification[0]?.exitCode).join(',')}, decisions=${state.confirmations?.map((item) => `${item.driverId}:${item.decision}`).join(',')}, human=${state.humanAction === null ? 'none' : 'required'}`);
});

test('task_187：超输出预算由活跃副驾 abort，保留现场且不转人工', async () => {
  const site = workspace();
  const service = createEvalOptimizeLoopService({
    ...evidence(),
    reviewer: reviewing(),
    getActiveDriver: () => 'external:budget-driver',
    driverConfirmer: {
      confirm: async (confirmInput) => ({
        driverId: confirmInput.driverId, decision: 'abort', summary: '预算不足，停止并保留现场',
      }),
    },
    implementer: {
      run: async () => {
        fs.writeFileSync(path.join(site.cwd, 'result.txt'), 'partial-budget-output\n');
        return { summary: '已消耗预算', claimedCompleted: true, usage: { outputEvents: 1 } };
      },
    },
  });
  const state = await service.start(input(site, { instanceId: 'wsp_eval', maxOutputEvents: 1 }));
  expect(state.status).toBe('halted');
  expect(state.humanAction).toBeNull();
  expect(state.driverAction).toBeNull();
  expect(state.confirmations).toEqual([
    expect.objectContaining({
      driverId: 'external:budget-driver', decision: 'abort', reason: 'budget_exceeded',
    }),
  ]);
  expect(fs.readFileSync(path.join(site.cwd, 'result.txt'), 'utf8')).toBe('partial-budget-output\n');
  console.log(`[task_187 acceptance] budget-driver=${state.confirmations?.[0]?.driverId}, decision=${state.confirmations?.[0]?.decision}, status=${state.status}, retained=true`);
});

test('task_187：外部活跃 driver 可从 needs_driver 提交返修与合并决策，无活跃 driver 才转人工', async () => {
  const site = workspace();
  const service = createEvalOptimizeLoopService({
    ...evidence(),
    reviewer: reviewing(),
    getActiveDriver: () => 'external:openclaw',
    implementer: {
      run: async (implementInput) => {
        const fixed = implementInput.attempt === 2;
        fs.writeFileSync(path.join(site.cwd, 'result.txt'), fixed ? 'fixed\n' : 'broken\n');
        return { summary: `第 ${implementInput.attempt} 轮`, claimedCompleted: true, usage: { outputEvents: 0 } };
      },
    },
  });
  const pending = await service.start(input(site, { instanceId: 'wsp_eval', maxAttempts: 1 }));
  expect(pending).toMatchObject({
    status: 'needs_driver', humanAction: null,
    driverAction: { driverId: 'external:openclaw', reason: 'max_attempts' },
  });
  const reworked = await service.decideForTask(pending.taskId, {
    driverId: 'external:openclaw', decision: 'rework', summary: '按失败差异再修一轮', additionalAttempts: 1,
  });
  expect(reworked).toMatchObject({
    status: 'needs_driver', currentAttempt: 2,
    driverAction: { driverId: 'external:openclaw', reason: 'merge_confirmation' },
  });
  const completed = await service.decideForTask(pending.taskId, {
    driverId: 'external:openclaw', decision: 'approve_merge', summary: '第二轮证据充分，授权合并',
  });
  expect(completed?.status).toBe('completed');
  expect(completed?.confirmations?.map((item) => [item.driverId, item.decision])).toEqual([
    ['external:openclaw', 'rework'], ['external:openclaw', 'approve_merge'],
  ]);
  expect(service.get(pending.loopId)?.audit.some((item) =>
    item.type === 'driver_decided' && item.summary.includes('external:openclaw'))).toBe(true);

  const humanSite = workspace();
  let automaticCalls = 0;
  const withoutDriver = createEvalOptimizeLoopService({
    ...evidence(), reviewer: reviewing(), getActiveDriver: () => null,
    driverConfirmer: { confirm: async () => { automaticCalls += 1; return null; } },
    implementer: {
      run: async () => {
        fs.writeFileSync(path.join(humanSite.cwd, 'result.txt'), 'broken\n');
        return { summary: '失败', claimedCompleted: true, usage: { outputEvents: 0 } };
      },
    },
  });
  const human = await withoutDriver.start(input(humanSite, { instanceId: 'wsp_none', maxAttempts: 1 }));
  expect(human.status).toBe('needs_human');
  expect(human.humanAction?.reason).toBe('max_attempts');
  expect(automaticCalls).toBe(0);
  console.log(`[task_187 acceptance] external=${completed?.confirmations?.map((item) => item.decision).join(',')}; no-driver=${human.status}`);
});

test('内存 store 深拷贝隔离审计，调用方不能篡改持久化状态', async () => {
  const store = createMemoryEvalOptimizeLoopStore();
  const site = workspace();
  const service = createEvalOptimizeLoopService({
    ...evidence(), reviewer: reviewing(), store,
    implementer: {
      run: async () => {
        fs.writeFileSync(path.join(site.cwd, 'result.txt'), 'fixed\n');
        return { summary: '完成', claimedCompleted: true, usage: { outputEvents: 0 } };
      },
    },
  });
  const completed = await service.start(input(site));
  const read = service.get(completed.loopId)!;
  (read.budget as { usedOutputEvents: number }).usedOutputEvents = 999;
  expect(service.get(completed.loopId)?.budget.usedOutputEvents).toBe(1);
});

test('task_209：workerContext 坏形状在 start 即被拒绝，不会带病进入循环', async () => {
  const site = workspace();
  let implementCalls = 0;
  const service = createEvalOptimizeLoopService({
    ...evidence(), reviewer: reviewing(),
    implementer: { run: async () => { implementCalls += 1; return { summary: '不应执行', claimedCompleted: true, usage: { outputEvents: 0 } }; } },
  });
  await expect(service.start(input(site, { workerContext: 'nope' }))).rejects.toThrow('必须是普通对象');
  await expect(service.start(input(site, { workerContext: { projectGoal: 42 } }))).rejects.toThrow('projectGoal 必须是字符串');
  await expect(service.start(input(site, {
    workerContext: { parentTask: { taskId: 'p1', title: 't', contractSummary: 1 } },
  }))).rejects.toThrow('parentTask.contractSummary 必须是字符串');
  await expect(service.start(input(site, {
    workerContext: { parentTask: { title: '缺少 id' } },
  }))).rejects.toThrow('parentTask.taskId 必须是非空字符串');
  await expect(service.start(input(site, { workerContext: { completedSiblings: 'nope' } })))
    .rejects.toThrow('completedSiblings 必须是数组');
  await expect(service.start(input(site, { workerContext: { completedSiblings: [{ taskId: 's1' }, 'bad'] } })))
    .rejects.toThrow('completedSiblings[] 必须是普通对象');
  await expect(service.start(input(site, { workerContext: { completedSiblings: [{ taskId: '   ' }] } })))
    .rejects.toThrow('completedSiblings[].taskId 必须是非空字符串');
  expect(implementCalls).toBe(0);
});

test('task_209：上下文归一后有界持久化（逐层截断 + 兄弟省略计数），思维链字段不进 state/implement input', async () => {
  const site = workspace();
  const seen: Array<EvalOptimizeWorkerContext | null> = [];
  const service = createEvalOptimizeLoopService({
    ...evidence(), reviewer: reviewing(),
    implementer: {
      run: async (implementInput) => {
        seen.push(implementInput.workerContext);
        fs.writeFileSync(path.join(site.cwd, 'result.txt'), 'fixed\n');
        return { summary: '完成', claimedCompleted: true, usage: { outputEvents: 0 } };
      },
    },
  });
  const state = await service.start(input(site, {
    workerContext: {
      projectGoal: `${'G'.repeat(2500)}GOAL-TAIL`,
      parentTask: { taskId: 'parent-9', title: '父任务', contractSummary: `${'C'.repeat(2500)}CONTRACT-TAIL` },
      completedSiblings: [
        { taskId: 'sib-big', title: '大兄弟', deliverySummary: `${'D'.repeat(2500)}SIB-TAIL`, reasoning: 'hidden-chain' },
        ...Array.from({ length: 6 }, (_, index) => ({
          taskId: `s-${index}`, title: '', deliverySummary: `d${index}`,
        })),
      ],
    },
  }));
  const context = state.workerContext!;
  expect(context.projectGoal).toContain('[...已截断...]');
  expect(context.projectGoal).not.toContain('GOAL-TAIL');
  expect(context.projectGoal!.length).toBeLessThanOrEqual(MAX_WORKER_CONTEXT_PROJECT_GOAL_LENGTH + '[...已截断...]'.length);
  expect(context.parentTask?.contractSummary).toContain('[...已截断...]');
  expect(context.parentTask?.contractSummary).not.toContain('CONTRACT-TAIL');
  expect(context.completedSiblings).toHaveLength(5);
  expect(context.omittedSiblings).toBe(2);
  expect(context.completedSiblings?.[0]?.deliverySummary).toContain('[...已截断...]');
  const serialized = JSON.stringify(state);
  expect(serialized).not.toContain('reasoning');
  expect(serialized).not.toContain('hidden-chain');
  expect(serialized).not.toContain('SIB-TAIL');
  // 实现者收到的也是同一份有界结构（含省略计数），不是原始输入。
  expect(seen[0]?.completedSiblings).toHaveLength(5);
  expect(seen[0]?.omittedSiblings).toBe(2);
});

test('task_209：老持久化状态缺 session/workerContext 字段也能读取并续作（会话凭据为 null）', async () => {
  const site = workspace();
  const store = createMemoryEvalOptimizeLoopStore();
  const first = createEvalOptimizeLoopService({
    ...evidence(), reviewer: reviewing(), store, getActiveDriver: () => 'external:legacy',
    implementer: {
      run: async () => {
        fs.writeFileSync(path.join(site.cwd, 'result.txt'), 'broken\n');
        return { summary: '老首轮', claimedCompleted: true, usage: { outputEvents: 0 } };
      },
    },
  });
  const pending = await first.start(input(site, { instanceId: 'wsp_old', maxAttempts: 1 }));
  expect(pending.status).toBe('needs_driver');

  // 模拟老版本审计文件：删除 task_209 新增字段后重新载入。
  const legacy = JSON.parse(JSON.stringify(pending)) as Record<string, unknown>;
  delete legacy.workerContext;
  const legacyAttempts = legacy.attempts as Array<Record<string, unknown>>;
  delete (legacyAttempts[0]!.implementation as Record<string, unknown>).sessionId;
  const oldStore = createMemoryEvalOptimizeLoopStore([legacy as unknown as EvalOptimizeLoopState]);
  const sessionIdsSeen: Array<string | null> = [];
  const contextsSeen: Array<unknown> = [];
  const restored = createEvalOptimizeLoopService({
    ...evidence(), reviewer: reviewing(), store: oldStore, getActiveDriver: () => 'external:legacy',
    implementer: {
      run: async (implementInput) => {
        sessionIdsSeen.push(implementInput.sessionId);
        contextsSeen.push(implementInput.workerContext);
        fs.writeFileSync(path.join(site.cwd, 'result.txt'), 'fixed\n');
        return { summary: '老数据续作修复', claimedCompleted: true, usage: { outputEvents: 0 } };
      },
    },
  });
  expect(restored.get(pending.loopId)?.status).toBe('needs_driver');
  const next = await restored.decide(pending.loopId, {
    driverId: 'external:legacy', decision: 'rework', summary: '老审计续作，追加一轮', additionalAttempts: 1,
  });
  expect(next.status).toBe('needs_driver');
  expect(next.currentAttempt).toBe(2);
  expect(sessionIdsSeen).toEqual([null]);
  expect(contextsSeen).toEqual([null]);
  expect(next.attempts[1]?.implementation?.summary).toBe('老数据续作修复');
});

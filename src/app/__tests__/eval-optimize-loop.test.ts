/** task_186 验收：真实 worktree/命令输出下的独立复核、差异返修与共享护栏。 */

import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

import {
  createNodeEvalOptimizeDiffReader,
  createNodeEvalOptimizeVerifier,
} from '../services/eval-optimize-evidence-node';
import {
  createEvalOptimizeLoopService,
  createMemoryEvalOptimizeLoopStore,
  EvalOptimizeRepairableOutputError,
  type EvalOptimizeDiffInput,
  type EvalOptimizeImplementInput,
  type EvalOptimizeLoopState,
  type EvalOptimizeReviewInput,
  type EvalOptimizeStartInput,
  type EvalOptimizeVerificationRecord,
  type EvalOptimizeVerifyInput,
} from '../services/eval-optimize-loop';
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

/**
 * task_256：共享 deadline 用例专用的「零子进程」证据口。
 *
 * why 不用 createNodeEvalOptimizeVerifier / createNodeEvalOptimizeDiffReader：
 * 真实 node / git 子进程在满载机器上要几十到上百毫秒，而共享 deadline 用例里留给
 * 验证 / diff 阶段的窗口只有 120ms —— 机器一慢，「共享 deadline」这条用例就被拖成 flaky
 * （2026-12-06 事故：第一轮后 deadline 已耗尽，remaining 只剩 1 条）。
 * 这条用例要验的是「共享 deadline 的账」，不是证据适配器的真实输出；
 * 真实 node / git 验证由同文件其它用例（真实验证失败、diff 证据）继续覆盖。
 */
function fastEvidence() {
  return {
    verifier: {
      async run(verifyInput: EvalOptimizeVerifyInput): Promise<readonly EvalOptimizeVerificationRecord[]> {
        return verifyInput.commands.map((command) => ({
          command,
          status: 'failed' as const,
          exitCode: 1,
          timedOut: false,
          durationMs: 0,
          stdout: '',
          stderr: 'task_256 桩：验证失败',
        }));
      },
    },
    diffReader: {
      async capture(diffInput: EvalOptimizeDiffInput) {
        return {
          baseCommit: diffInput.baseCommit,
          headCommit: 'b'.repeat(40),
          patch: 'diff',
          truncated: false,
          changes: { files: [], untracked: [] },
        };
      },
    },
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

test('subscribe 在每次 persist 后给只读快照，单个订阅者异常不影响自循环或其它订阅者', async () => {
  const site = workspace();
  const memory = createMemoryEvalOptimizeLoopStore();
  let saves = 0;
  const observed: EvalOptimizeLoopState[] = [];
  const service = createEvalOptimizeLoopService({
    store: {
      save: (state) => { saves += 1; memory.save(state); },
      get: (loopId) => memory.get(loopId),
      list: () => memory.list(),
    },
    implementer: {
      run: async () => ({ summary: 'implemented', claimedCompleted: true, usage: { outputEvents: 1 } }),
    },
    reviewer: {
      review: async (reviewInput) => ({
        reviewerId: reviewInput.reviewerId, decision: 'pass', summary: 'passed', differences: [], usage: { outputEvents: 1 },
      }),
    },
    verifier: {
      run: async (verifyInput) => verifyInput.commands.map((command) => ({
        command, status: 'passed' as const, exitCode: 0, timedOut: false, durationMs: 1, stdout: 'ok', stderr: '',
      })),
    },
    diffReader: {
      capture: async (diffInput) => ({
        baseCommit: diffInput.baseCommit, headCommit: 'b'.repeat(40), patch: 'diff', truncated: false,
        changes: { files: [], untracked: [] },
      }),
    },
    getActiveDriver: () => 'ui-copilot',
  });
  service.subscribe(() => { throw new Error('observer failure'); });
  const off = service.subscribe((state) => { observed.push(state); });

  const pending = await service.start(input(site, { instanceId: 'wsp_eval' }));
  expect(pending.status).toBe('needs_driver');
  const completed = await service.decide(pending.loopId, {
    driverId: 'ui-copilot', decision: 'approve_merge', summary: 'approve',
  });
  expect(completed.status).toBe('completed');
  expect(service.get(pending.loopId)?.status).toBe('completed');
  expect(observed).toHaveLength(saves);
  expect(observed[0]?.status).toBe('running');
  expect(observed.map((state) => state.status)).toContain('needs_driver');
  expect(observed[observed.length - 1]?.status).toBe('completed');
  expect(observed[observed.length - 1]).toEqual(completed);
  off();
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

/**
 * task_256：硬超时用例去墙钟化（语义不变，只把「时间从哪来」改成可控的）。
 *
 * 改前：timeoutMs 220 + 假实施者真睡 60ms，隐含假设「两轮实施 + 验证 + 复核」能在 220ms 墙钟内跑完。
 * 全量 Jest 并行满载时机器变慢，第一轮后 deadline 就耗尽 → remaining 只剩 1 条 → 偶发红。
 * 改后：注入可控时钟 now（createdAt / deadlineAt 都由它推导），阶段内不派生任何子进程，
 * 剩余时间完全由测试自己推进：第 1 轮 220ms（推进 100 → 剩 120），第 2 轮 120ms（推进 200 → 越过 deadline）。
 */
test('硬超时跨实施/验证/复核共享，第二轮看到更小剩余时间且到时转人工', async () => {
  const site = workspace();
  const remaining: number[] = [];
  let clock = 1_000_000;
  const service = createEvalOptimizeLoopService({
    ...fastEvidence(),
    now: () => clock,
    reviewer: reviewing(),
    implementer: {
      async run(implementInput) {
        remaining.push(implementInput.remainingMs);
        fs.writeFileSync(path.join(site.cwd, 'result.txt'), 'broken\n');
        // 第 1 轮推进 100ms（余 120），第 2 轮推进 200ms（越过 deadline → 到时转人工）。
        clock += implementInput.attempt === 1 ? 100 : 200;
        return { summary: `第 ${implementInput.attempt} 轮假实施`, claimedCompleted: true, usage: { outputEvents: 1 } };
      },
    },
  });
  const state = await service.start(input(site, { timeoutMs: 220, maxAttempts: 4 }));
  expect(state.status).toBe('needs_human');
  expect(state.humanAction?.reason).toBe('deadline_exceeded');
  expect(remaining).toEqual([220, 120]);
  expect(state.attempts.map((attempt) => attempt.attempt)).toEqual([1, 2]);
  expect(state.createdAt).toBe(1_000_000);
  expect(state.budget.timeoutMs).toBe(220);
  expect(state.budget.deadlineAt).toBe(1_000_220);
  expect(fs.existsSync(path.join(site.cwd, 'result.txt'))).toBe(true);
  console.log(`[task_256] shared-deadline remaining=${remaining.join(',')}ms, deadlineAt=${state.budget.deadlineAt}, reason=${state.humanAction?.reason}`);
});

/**
 * task_256：保留「真实定时器到点中止挂起阶段」这条机制的覆盖。
 *
 * 实施者永不返回（只等 abort），服务侧 setTimeout(remainingMs) 到点触发 → phaseControl.abort()
 * → 阶段以 DeadlineError 结束 → 整个自循环转人工。此处只有下界语义：
 * 到点必转人工（needs_human + deadline_exceeded）、现场文件保留；不断言任何墙钟上界。
 */
test('真实定时器到点中止挂起阶段：到时转人工且现场文件保留', async () => {
  const site = workspace();
  const clock = 2_000_000;
  const service = createEvalOptimizeLoopService({
    ...fastEvidence(),
    now: () => clock,
    reviewer: reviewing(),
    implementer: {
      async run(implementInput) {
        fs.writeFileSync(path.join(site.cwd, 'result.txt'), 'partial\n');
        await new Promise<void>((_resolve, reject) => {
          implementInput.signal.addEventListener('abort', () => {
            reject(new Error('implementation aborted'));
          }, { once: true });
        });
        return { summary: '不应到达', claimedCompleted: true, usage: { outputEvents: 1 } };
      },
    },
  });
  const state = await service.start(input(site, { timeoutMs: 200, maxAttempts: 4 }));
  expect(state.status).toBe('needs_human');
  expect(state.humanAction?.reason).toBe('deadline_exceeded');
  expect(fs.existsSync(path.join(site.cwd, 'result.txt'))).toBe(true);
  console.log(`[task_256] timer-abort status=${state.status}, reason=${state.humanAction?.reason}, retained=${fs.existsSync(path.join(site.cwd, 'result.txt'))}`);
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

/** task_250：启动对账（重启中断）的夹具与用例。 */

const TASK250_NOW = 2_000;

const task250Implementation = {
  summary: '第 1 轮实施：写了 result.txt',
  usage: { outputEvents: 3, costUnits: 1 },
  claimedCompleted: true,
  sessionId: 'session-impl-1',
};

const task250Verification = [{
  command: VERIFY_FIXED,
  status: 'failed' as const,
  exitCode: 1,
  timedOut: false,
  durationMs: 12,
  stdout: '',
  stderr: 'expected fixed, got broken',
}];

const task250Diff = {
  baseCommit: 'a'.repeat(40),
  headCommit: 'b'.repeat(40),
  patch: '--- a/result.txt\n+++ b/result.txt\n+broken\n',
  truncated: false,
  changes: { files: [{ path: 'result.txt', added: 1, removed: 0 }], untracked: ['result.txt'] },
};

/** 一条「上一个进程留在盘上」的自循环状态（真实持久 JSON 的形状）。 */
function task250Persisted(
  site: ReturnType<typeof workspace>,
  overrides: Partial<EvalOptimizeLoopState> = {},
): EvalOptimizeLoopState {
  const state: EvalOptimizeLoopState = {
    version: 1,
    loopId: 'eval_task250',
    taskId: 'task_250',
    instanceId: 'wsp_task250',
    workerContext: null,
    prompt: '把 result.txt 修到真实测试通过',
    implementerId: 'worker-agent',
    reviewerId: 'reviewer-agent',
    workspace: { cwd: site.cwd, branch: site.branch, baseCommit: site.baseCommit },
    verificationCommands: [VERIFY_FIXED],
    status: 'running',
    currentAttempt: 1,
    maxAttempts: 3,
    createdAt: 1_000,
    updatedAt: 1_000,
    endedAt: null,
    budget: {
      timeoutMs: 600_000,
      deadlineAt: 601_000,
      maxOutputEvents: 100,
      usedOutputEvents: 7,
      maxCostUnits: 50,
      usedCostUnits: 3,
    },
    attempts: [{
      attempt: 1,
      status: 'running',
      startedAt: 1_000,
      endedAt: null,
      implementation: null,
      verification: [],
      diff: null,
      review: null,
      failureReason: null,
      reworkPrompt: null,
    }],
    humanAction: null,
    driverAction: null,
    confirmations: [],
    audit: [{ at: 1_000, type: 'loop_started', attempt: null, summary: 'worker=worker-agent; reviewer=reviewer-agent' }],
  };
  return { ...state, ...overrides };
}

/** 业务端口计数器：对账期间任何一次调用都必须保持 0。 */
function task250Ports(calls: Record<string, number>) {
  return {
    implementer: {
      async run(): Promise<{ summary: string; claimedCompleted: boolean; usage: { outputEvents: number } }> {
        calls.implementer += 1;
        return { summary: '不应在启动对账里被调用', claimedCompleted: true, usage: { outputEvents: 1 } };
      },
    },
    reviewer: {
      async review(reviewInput: EvalOptimizeReviewInput) {
        calls.reviewer += 1;
        return {
          reviewerId: reviewInput.reviewerId,
          decision: 'pass' as const,
          summary: '不应在启动对账里被调用',
          differences: [],
          usage: { outputEvents: 1 },
        };
      },
    },
    verifier: {
      async run(): Promise<readonly never[]> {
        calls.verifier += 1;
        return [];
      },
    },
    diffReader: {
      async capture(diffInput: { baseCommit: string }) {
        calls.diffReader += 1;
        return {
          baseCommit: diffInput.baseCommit,
          headCommit: 'c'.repeat(40),
          patch: '',
          truncated: false,
          changes: { files: [], untracked: [] },
        };
      },
    },
    driverConfirmer: {
      async confirm(confirmInput: { driverId: string }) {
        calls.confirmer += 1;
        return { driverId: confirmInput.driverId, decision: 'approve_merge' as const, summary: '不应在启动对账里被调用' };
      },
    },
  };
}

/** 通过路径的业务端口（真实验证 exit 0 + 独立复核 pass），让续办只跑一轮、可断言。 */
function task250PassingPorts(calls: Record<string, number>) {
  return {
    verifier: {
      async run(): Promise<readonly EvalOptimizeVerificationRecord[]> {
        calls.verifier += 1;
        return [{
          command: VERIFY_FIXED,
          status: 'passed' as const,
          exitCode: 0,
          timedOut: false,
          durationMs: 9,
          stdout: 'Tests: 1 passed, 0 failed',
          stderr: '',
        }];
      },
    },
    diffReader: {
      async capture(diffInput: { baseCommit: string }) {
        calls.diffReader += 1;
        return {
          baseCommit: diffInput.baseCommit,
          headCommit: 'd'.repeat(40),
          patch: 'patch',
          truncated: false,
          changes: { files: [], untracked: [] },
        };
      },
    },
    reviewer: {
      async review(reviewInput: EvalOptimizeReviewInput) {
        calls.reviewer += 1;
        return {
          reviewerId: reviewInput.reviewerId,
          decision: 'pass' as const,
          summary: '真实输出与 diff 一致，通过',
          differences: [],
          // 显式已知 0：合法已知零值（自定义适配器自报成本为 0），与 unknown 分开。
          usage: { outputEvents: 1, costUnits: 0 },
        };
      },
    },
  };
}

/** 「重启」：把状态落到真实 JSON 文件，再用**全新的 service** 读回来对账。 */
function task250Restart(
  site: ReturnType<typeof workspace>,
  persisted: EvalOptimizeLoopState,
  extra: {
    calls?: Record<string, number>;
    driver?: string | null;
    now?: () => number;
  } = {},
) {
  const calls = extra.calls ?? { implementer: 0, reviewer: 0, verifier: 0, diffReader: 0, confirmer: 0 };
  const store = createNodeEvalOptimizeLoopStore(site.auditDir);
  store.save(persisted);
  const service = createEvalOptimizeLoopService({
    ...task250Ports(calls),
    getActiveDriver: () => (extra.driver === undefined ? 'ui-copilot' : extra.driver),
    store,
    now: extra.now ?? (() => TASK250_NOW),
  });
  return { calls, store, service };
}

test('task_250：四类在途（实施/验证/复核/自动副驾确认）重启后都不再显示 running，且零自动业务副作用', async () => {
  const site = workspace();
  const cases = [
    {
      name: 'implementation 在途',
      from: 'running',
      persisted: task250Persisted(site),
      phase: 'implementation',
    },
    {
      name: 'verification 在途',
      from: 'running',
      persisted: task250Persisted(site, {
        attempts: [{
          attempt: 1, status: 'running', startedAt: 1_000, endedAt: null,
          implementation: task250Implementation, verification: [], diff: null, review: null,
          failureReason: null, reworkPrompt: null,
        }],
      }),
      phase: 'verification',
    },
    {
      name: 'review 在途',
      from: 'running',
      persisted: task250Persisted(site, {
        attempts: [{
          attempt: 1, status: 'running', startedAt: 1_000, endedAt: null,
          implementation: task250Implementation, verification: task250Verification, diff: task250Diff,
          review: null, failureReason: null, reworkPrompt: null,
        }],
      }),
      phase: 'review',
    },
    {
      name: 'automatic driver confirmation 在途',
      from: 'needs_driver',
      persisted: task250Persisted(site, {
        status: 'needs_driver',
        driverAction: {
          driverId: 'ui-copilot',
          reason: 'max_attempts',
          summary: '待副驾确认',
          requestedAt: 1_000,
          automatic: true,
        },
        attempts: [{
          attempt: 1, status: 'failed', startedAt: 1_000, endedAt: 1_100,
          implementation: task250Implementation, verification: task250Verification, diff: task250Diff,
          review: null, failureReason: '真实验证失败', reworkPrompt: null,
        }],
      }),
      phase: 'driver_confirmation',
    },
  ];

  for (const testCase of cases) {
    const restart = task250Restart(site, testCase.persisted);
    const entries = restart.service.reconcileInterrupted();
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ from: testCase.from, phase: testCase.phase, reason: 'restart_interrupted' });
    // 业务端口一次都没被调用：对账只是读盘 + 落一条审计。
    expect(restart.calls).toEqual({ implementer: 0, reviewer: 0, verifier: 0, diffReader: 0, confirmer: 0 });
    const state = restart.service.get(testCase.persisted.loopId)!;
    expect(state.status).not.toBe('running');
    expect(state.status).toBe('needs_driver');
    expect(state.driverAction?.interruption?.phase).toBe(testCase.phase);
    expect(state.driverAction?.interruption?.summary).toContain('重启对账');
    // 现场、attempt、预算、已有证据全部保留。
    expect(state.workspace.cwd).toBe(site.cwd);
    expect(state.attempts).toHaveLength(1);
    expect(state.budget.deadlineAt).toBe(601_000);
    expect(state.budget.usedOutputEvents).toBe(7);
    expect(state.budget.usedCostUnits).toBe(3);
    expect(state.attempts[0]?.implementation).toEqual(testCase.persisted.attempts[0]?.implementation);
    // 真实 JSON 文件可被 Node store 重新读回（形状合法）。
    const reread = createNodeEvalOptimizeLoopStore(site.auditDir).get(testCase.persisted.loopId);
    expect(reread?.status).toBe('needs_driver');
    expect(reread?.driverAction?.interruption?.reason).toBe('restart_interrupted');
  }
  console.log(`[task_250 acceptance] reconciled phases=${cases.map((item) => item.phase).join(',')}; business port calls=0`);
});

test('task_250：自动副驾确认在途的中断只结算给当前活跃 driver，两次 reconcile 幂等且不重复确认/审计', async () => {
  const site = workspace();
  const restart = task250Restart(site, task250Persisted(site, {
    status: 'needs_driver',
    driverAction: {
      driverId: 'ui-copilot',
      reason: 'max_attempts',
      summary: '待副驾确认',
      requestedAt: 1_000,
      automatic: true,
    },
  }));

  const first = restart.service.reconcileInterrupted();
  expect(first).toHaveLength(1);
  const settled = restart.service.get('eval_task250')!;
  expect(settled.status).toBe('needs_driver');
  expect(settled.driverAction?.automatic).toBe(false);
  expect(settled.driverAction?.driverId).toBe('ui-copilot');
  expect(settled.confirmations).toEqual([]);

  // 第二次对账：不再改状态、不再重复审计、不重复副作用。
  const second = restart.service.reconcileInterrupted();
  expect(second).toEqual([]);
  const afterSecond = restart.service.get('eval_task250')!;
  expect(afterSecond.audit.filter((item) => item.type === 'restart_interrupted')).toHaveLength(1);
  expect(afterSecond.updatedAt).toBe(settled.updatedAt);
  expect(restart.calls.confirmer).toBe(0);

  // 当前活跃 driver 可以显式接手（这里用 abort 收尾，证明结算链路通、且不由内置副驾代决策）。
  const aborted = await restart.service.decide('eval_task250', {
    driverId: 'ui-copilot', decision: 'abort', summary: '重启打断了自动确认，副驾决定停止并保留现场',
  });
  expect(aborted.status).toBe('halted');
  expect(aborted.confirmations).toEqual([
    expect.objectContaining({ driverId: 'ui-copilot', decision: 'abort' }),
  ]);
  expect(restart.calls.confirmer).toBe(0);
  console.log(`[task_250 acceptance] automatic-in-flight settled by ui-copilot, confirmations=${aborted.confirmations?.length}, idempotent=true`);
});

test('task_250：continue/rework/abort 走既有状态机，deadline 与两项用量不重置', async () => {
  const site = workspace();
  const provable = task250Persisted(site, {
    attempts: [{
      attempt: 1, status: 'running', startedAt: 1_000, endedAt: null,
      implementation: task250Implementation, verification: [], diff: null, review: null,
      failureReason: null, reworkPrompt: null,
    }],
  });

  // continue：从最后已持久边界续作（新 attempt 拿的是边界载荷，不是原任务 prompt）。
  const continued = task250Restart(site, provable);
  continued.service.reconcileInterrupted();
  const prompts: string[] = [];
  const resumed = createEvalOptimizeLoopService({
    ...task250PassingPorts(continued.calls),
    getActiveDriver: () => 'ui-copilot',
    store: continued.store,
    now: () => TASK250_NOW,
    implementer: {
      async run(input) {
        prompts.push(input.prompt);
        continued.calls.implementer += 1;
        return { summary: '按边界续作', claimedCompleted: true, usage: { outputEvents: 2, costUnits: 1 } };
      },
    },
  });
  const afterContinue = await resumed.decide('eval_task250', {
    driverId: 'ui-copilot', decision: 'continue', summary: '从最后已持久边界继续',
  });
  expect(prompts).toHaveLength(1);
  expect(prompts[0]).toContain('[STRATIX_EVAL_RESTART_RESUME]');
  expect(prompts[0]).toContain('lastPersistedBoundary');
  expect(prompts[0]).toContain('把 result.txt 修到真实测试通过');
  // deadline 与两项用量：只增不减，绝不因重启清零。
  expect(afterContinue.budget.deadlineAt).toBe(601_000);
  expect(afterContinue.budget.timeoutMs).toBe(600_000);
  expect(afterContinue.budget.maxOutputEvents).toBe(100);
  expect(afterContinue.budget.maxCostUnits).toBe(50);
  expect(afterContinue.budget.usedOutputEvents).toBe(7 + 2 + 1);
  expect(afterContinue.budget.usedCostUnits).toBe(3 + 1);
  expect(afterContinue.status).toBe('needs_driver');
  expect(afterContinue.driverAction?.reason).toBe('merge_confirmation');
  // 上一轮证据保留，新一轮在原 worktree 续作。
  expect(afterContinue.attempts).toHaveLength(2);
  expect(afterContinue.attempts[0]?.implementation?.summary).toBe(task250Implementation.summary);
  expect(afterContinue.attempts[1]?.implementation?.sessionId).toBe(null);
  expect(afterContinue.workspace.cwd).toBe(site.cwd);

  // rework：副驾明确返修，边界载荷仍随行。
  const reworked = task250Restart(site, provable);
  reworked.service.reconcileInterrupted();
  const reworkPrompts: string[] = [];
  const reworkService = createEvalOptimizeLoopService({
    ...task250PassingPorts(reworked.calls),
    getActiveDriver: () => 'ui-copilot',
    store: reworked.store,
    now: () => TASK250_NOW,
    implementer: {
      async run(input) {
        reworkPrompts.push(input.prompt);
        reworked.calls.implementer += 1;
        // 显式已知 0：该用例跑在 maxCostUnits=50 的持久记录上，成本必须可证明才能走完既有路径。
        return { summary: '按副驾指令返修', claimedCompleted: true, usage: { outputEvents: 0, costUnits: 0 } };
      },
    },
  });
  const afterRework = await reworkService.decide('eval_task250', {
    driverId: 'ui-copilot', decision: 'rework', summary: '按副驾指令返修一轮',
  });
  expect(reworkPrompts).toHaveLength(1);
  expect(reworkPrompts[0]).toContain('[STRATIX_DRIVER_CONFIRMATION]');
  expect(reworkPrompts[0]).toContain('[STRATIX_EVAL_RESTART_RESUME]');
  expect(afterRework.attempts).toHaveLength(2);
  expect(afterRework.budget.usedOutputEvents).toBe(7 + 1);
  expect(afterRework.status).toBe('needs_driver');

  // abort：停止并保留现场。
  const aborted = task250Restart(site, provable);
  aborted.service.reconcileInterrupted();
  const afterAbort = await aborted.service.decide('eval_task250', {
    driverId: 'ui-copilot', decision: 'abort', summary: '放弃本轮，现场保留',
  });
  expect(afterAbort.status).toBe('halted');
  expect(afterAbort.attempts).toHaveLength(1);
  expect(fs.existsSync(site.cwd)).toBe(true);
  console.log(`[task_250 acceptance] continue/rework/abort 走既有状态机；used=${afterContinue.budget.usedOutputEvents}/${afterContinue.budget.maxOutputEvents}，deadline 未重置`);
});

test('task_250：已超 deadline/预算的不得借重启恢复 running', async () => {
  const site = workspace();
  const overDeadline = task250Restart(site, task250Persisted(site, {
    budget: {
      timeoutMs: 600_000, deadlineAt: 1_500, maxOutputEvents: 100, usedOutputEvents: 7,
      maxCostUnits: 50, usedCostUnits: 3,
    },
  }));
  const deadlineEntries = overDeadline.service.reconcileInterrupted();
  expect(deadlineEntries).toHaveLength(1);
  const deadlineState = overDeadline.service.get('eval_task250')!;
  expect(deadlineState.status).toBe('needs_human');
  expect(deadlineState.status).not.toBe('running');
  expect(deadlineState.humanAction?.reason).toBe('deadline_exceeded');
  expect(deadlineState.driverAction).toBeNull();

  const overBudget = task250Restart(site, task250Persisted(site, {
    budget: {
      timeoutMs: 600_000, deadlineAt: 601_000, maxOutputEvents: 10, usedOutputEvents: 10,
      maxCostUnits: 50, usedCostUnits: 3,
    },
    attempts: [{
      attempt: 1, status: 'running', startedAt: 1_000, endedAt: null,
      implementation: task250Implementation, verification: [], diff: null, review: null,
      failureReason: null, reworkPrompt: null,
    }],
  }));
  expect(overBudget.service.reconcileInterrupted()).toHaveLength(1);
  const budgetState = overBudget.service.get('eval_task250')!;
  expect(budgetState.status).toBe('needs_driver');
  expect(budgetState.status).not.toBe('running');
  expect(budgetState.driverAction?.reason).toBe('budget_exceeded');
  // 既有状态机自己会拒绝「不追加预算就继续」。
  await expect(overBudget.service.decide('eval_task250', {
    driverId: 'ui-copilot', decision: 'continue', summary: '想直接继续',
  })).rejects.toThrow('输出预算已耗尽');
  expect(overBudget.calls.implementer).toBe(0);
  console.log('[task_250 acceptance] over-deadline=needs_human/deadline_exceeded; over-budget=needs_driver/budget_exceeded，continue 被既有预算门拒绝');
});

test('task_250：实施在途且边界不可证明时不盲重放；稳定的 needs_driver/needs_human/halted/completed 不被误改', async () => {
  const site = workspace();
  const unprovable = task250Restart(site, task250Persisted(site));
  unprovable.service.reconcileInterrupted();
  const pending = unprovable.service.get('eval_task250')!;
  expect(pending.driverAction?.interruption?.phase).toBe('implementation');
  expect(pending.attempts[0]?.implementation).toBeNull();

  // continue 被拒：不得盲目重放未落盘的实施。
  await expect(unprovable.service.decide('eval_task250', {
    driverId: 'ui-copilot', decision: 'continue', summary: '直接继续',
  })).rejects.toThrow('禁止盲目重放');
  expect(unprovable.calls.implementer).toBe(0);

  // rework 允许：副驾明确返修时带着「边界不可证明」的说明走既有状态机。
  const reworkPrompts: string[] = [];
  const reworkService = createEvalOptimizeLoopService({
    ...task250PassingPorts(unprovable.calls),
    getActiveDriver: () => 'ui-copilot',
    store: unprovable.store,
    now: () => TASK250_NOW,
    implementer: {
      async run(input) {
        reworkPrompts.push(input.prompt);
        unprovable.calls.implementer += 1;
        return { summary: '按副驾指令核对现场后返修', claimedCompleted: true, usage: { outputEvents: 0 } };
      },
    },
  });
  const reworked = await reworkService.decide('eval_task250', {
    driverId: 'ui-copilot', decision: 'rework', summary: '先核对现场 diff 再返修',
  });
  expect(unprovable.calls.implementer).toBe(1);
  expect(reworkPrompts[0]).toContain('boundaryProvable: no');
  expect(reworkPrompts[0]).toContain('禁止盲目重放');
  expect(reworked.attempts).toHaveLength(2);

  // 稳定状态一律不动。
  const stable = [
    { status: 'needs_driver' as const, driverAction: { driverId: 'external:driver', reason: 'max_attempts' as const, summary: '稳定外部确认点', requestedAt: 1_000, automatic: false } },
    { status: 'needs_human' as const, humanAction: { kind: 'intervention' as const, reason: 'max_attempts' as const, summary: '稳定待人工' } },
    { status: 'halted' as const },
    { status: 'completed' as const },
  ];
  for (const override of stable) {
    const untouched = task250Restart(site, task250Persisted(site, override));
    const before = fs.readFileSync(path.join(site.auditDir, 'eval_task250.json'), 'utf8');
    expect(untouched.service.reconcileInterrupted()).toEqual([]);
    const after = fs.readFileSync(path.join(site.auditDir, 'eval_task250.json'), 'utf8');
    expect(after).toBe(before);
    expect(untouched.service.get('eval_task250')?.status).toBe(override.status);
  }
  console.log('[task_250 acceptance] unprovable-implementation 不盲重放；稳定状态 4 种零改动');
});

/** task_251：回执 repair-only —— 只修格式，不重做业务，不伪造决策。 */

test('task_251：副驾回执坏 JSON 后同一 driver/同一确认点有限修复即合法，只结算一次确认', async () => {
  const site = workspace();
  const confirmations: Array<{ driverId: string; reason: string; repair: number | null }> = [];
  const service = createEvalOptimizeLoopService({
    ...evidence(),
    reviewer: reviewing(),
    getActiveDriver: () => 'ui-copilot',
    driverConfirmer: {
      async confirm(confirmInput) {
        confirmations.push({
          driverId: confirmInput.driverId,
          reason: confirmInput.reason,
          repair: confirmInput.repair?.number ?? null,
        });
        if (!confirmInput.repair) {
          throw new EvalOptimizeRepairableOutputError('活跃副驾未返回纯 JSON，拒绝代其决策', {
            kind: 'driver_decision',
            error: '活跃副驾未返回纯 JSON，拒绝代其决策',
            output: '我同意合并',
            sessionId: 'copilot-session-1',
          });
        }
        return {
          driverId: confirmInput.driverId,
          decision: 'approve_merge' as const,
          summary: '补齐 JSON 后授权合并',
        };
      },
    },
    implementer: {
      async run() {
        fs.writeFileSync(path.join(site.cwd, 'result.txt'), 'fixed\n');
        return { summary: '完成', claimedCompleted: true, usage: { outputEvents: 1 } };
      },
    },
  });
  const state = await service.start(input(site, { instanceId: 'wsp_eval' }));
  // 同一活跃 driver、同一确认点；修复轮带序号，requestId 由组合根据此保持唯一。
  expect(confirmations).toEqual([
    { driverId: 'ui-copilot', reason: 'merge_confirmation', repair: null },
    { driverId: 'ui-copilot', reason: 'merge_confirmation', repair: 1 },
  ]);
  // 只结算一次确认，不因修复重复记账。
  expect(state.status).toBe('completed');
  expect(state.confirmations).toHaveLength(1);
  expect(state.confirmations?.[0]).toMatchObject({ driverId: 'ui-copilot', decision: 'approve_merge' });
  expect(state.audit.filter((item) => item.type === 'driver_repair_attempted')).toHaveLength(1);
  expect(state.audit.filter((item) => item.type === 'driver_repair_exhausted')).toHaveLength(0);
});

test('task_251：副驾回执连续坏到修复上限 ⇒ 保留确认点、不伪造任何决策、不重复结算', async () => {
  const site = workspace();
  let calls = 0;
  const service = createEvalOptimizeLoopService({
    ...evidence(),
    reviewer: reviewing(),
    getActiveDriver: () => 'ui-copilot',
    driverConfirmer: {
      async confirm(_confirmInput) {
        calls += 1;
        throw new EvalOptimizeRepairableOutputError('活跃副驾 JSON 必须含合法 decision/summary', {
          kind: 'driver_decision',
          error: '活跃副驾 JSON 必须含合法 decision/summary',
          output: '{"driver_id":"ui-copilot"}',
          sessionId: 'copilot-session-1',
        });
      },
    },
    implementer: {
      async run() {
        fs.writeFileSync(path.join(site.cwd, 'result.txt'), 'fixed\n');
        return { summary: '完成', claimedCompleted: true, usage: { outputEvents: 1 } };
      },
    },
  });
  const state = await service.start(input(site, { instanceId: 'wsp_eval' }));
  // 初次 + 最多两次修复 = 三次回执。
  expect(calls).toBe(3);
  // 确认点保留给同一活跃 driver；没有任何伪造决策、没有 confirmation 记录。
  expect(state.status).toBe('needs_driver');
  expect(state.humanAction).toBeNull();
  expect(state.driverAction).toMatchObject({
    driverId: 'ui-copilot', reason: 'merge_confirmation', automatic: false,
  });
  expect(state.confirmations).toEqual([]);
  expect(state.audit.filter((item) => item.type === 'driver_repair_attempted')).toHaveLength(2);
  expect(state.audit.filter((item) => item.type === 'driver_repair_exhausted')).toHaveLength(1);
  // 外部/活跃 driver 仍可显式提交同一确认点。
  const decided = await service.decide(state.loopId, {
    driverId: 'ui-copilot', decision: 'abort', summary: '回执一直不合法，停止并保留现场',
  });
  expect(decided.status).toBe('halted');
  expect(decided.confirmations).toHaveLength(1);
});

test('task_251：修复轮共享同一 deadline 与剩余输出预算，坏输出那一轮的用量照记', async () => {
  const site = workspace();
  const seen: Array<{ remainingOutputEvents: number | null; remainingMs: number }> = [];
  let reviewCalls = 0;
  const service = createEvalOptimizeLoopService({
    ...evidence(),
    reviewer: {
      async review(reviewInput) {
        reviewCalls += 1;
        seen.push({
          remainingOutputEvents: reviewInput.remainingOutputEvents,
          remainingMs: reviewInput.remainingMs,
        });
        if (reviewCalls === 1) {
          throw new EvalOptimizeRepairableOutputError('独立复核者未返回纯 JSON，拒绝放行', {
            kind: 'review',
            error: '独立复核者未返回纯 JSON，拒绝放行',
            output: '看起来没问题',
            sessionId: 'sess-review-1',
            usage: { outputEvents: 2 },
          });
        }
        return {
          reviewerId: reviewInput.reviewerId,
          decision: 'pass' as const,
          summary: '修复后通过',
          differences: [],
          usage: { outputEvents: 1 },
        };
      },
    },
    implementer: {
      async run() {
        fs.writeFileSync(path.join(site.cwd, 'result.txt'), 'fixed\n');
        return { summary: '完成', claimedCompleted: true, usage: { outputEvents: 1 } };
      },
    },
  });
  const state = await service.start(input(site, { maxOutputEvents: 10 }));
  // 剩余预算逐轮递减（扣减后给修复轮），绝不重置。
  expect(seen[0]?.remainingOutputEvents).toBe(9);
  expect(seen[1]?.remainingOutputEvents).toBe(7);
  expect(seen[1]!.remainingMs).toBeLessThanOrEqual(seen[0]!.remainingMs);
  // 用量汇总：实现者 1 + 坏输出那一轮 2 + 修复成功那一轮 1。
  expect(state.budget.usedOutputEvents).toBe(4);
  expect(state.budget.maxOutputEvents).toBe(10);
  expect(state.attempts[0]?.review).toMatchObject({ decision: 'pass', effectiveDecision: 'pass' });
});

test('task_251：修复进行中 halt 立即生效 —— 不再发起下一次修复，现场与证据保留', async () => {
  const site = workspace();
  let reviewCalls = 0;
  let repairing!: () => void;
  const repairingStarted = new Promise<void>((resolve) => { repairing = resolve; });
  const service = createEvalOptimizeLoopService({
    ...evidence(),
    reviewer: {
      async review(reviewInput) {
        reviewCalls += 1;
        if (reviewCalls === 1) {
          throw new EvalOptimizeRepairableOutputError('独立复核者未返回纯 JSON，拒绝放行', {
            kind: 'review',
            error: '独立复核者未返回纯 JSON，拒绝放行',
            output: '看起来没问题',
            sessionId: 'sess-review-1',
            usage: { outputEvents: 1 },
          });
        }
        repairing();
        await new Promise<void>((_resolve, reject) => {
          const timer = setTimeout(() => reject(new Error('不应到达')), 5_000);
          reviewInput.signal.addEventListener('abort', () => {
            clearTimeout(timer);
            reject(new Error('修复轮被中止'));
          }, { once: true });
        });
        return {
          reviewerId: reviewInput.reviewerId, decision: 'pass' as const, summary: '不应到达',
          differences: [], usage: { outputEvents: 1 },
        };
      },
    },
    implementer: {
      async run() {
        fs.writeFileSync(path.join(site.cwd, 'result.txt'), 'fixed\n');
        return { summary: '完成', claimedCompleted: true, usage: { outputEvents: 1 } };
      },
    },
  });
  const starting = service.start(input(site));
  await repairingStarted;
  const halted = service.haltForTask('task_186_acceptance');
  expect(halted?.status).toBe('halted');
  const state = await starting;
  expect(state.status).toBe('halted');
  // 修复轮被中止后不再发起下一次修复。
  expect(reviewCalls).toBe(2);
  expect(fs.readFileSync(path.join(site.cwd, 'result.txt'), 'utf8')).toBe('fixed\n');
});

describe('审批绑定 commit（审查改造① 第 1 片）', () => {
  /** 真实验证 + 真实 git worktree + 外部活跃 driver（走 decide 的显式确认路径）。 */
  function approvalSite() {
    const site = workspace();
    const service = createEvalOptimizeLoopService({
      ...evidence(),
      reviewer: reviewing(),
      getActiveDriver: () => 'external:openclaw',
      implementer: {
        run: async () => {
          fs.writeFileSync(path.join(site.cwd, 'result.txt'), 'fixed\n');
          return { summary: '完成', claimedCompleted: true, usage: { outputEvents: 1 } };
        },
      },
    });
    return { site, service };
  }

  test('① 批准时当前 HEAD 与被复核 commit 相同 ⇒ 行为与今天逐字相同（completed + driver_decided 落 1 条）', async () => {
    const { site, service } = approvalSite();
    const pending = await service.start(input(site, { instanceId: 'wsp_eval' }));
    expect(pending.status).toBe('needs_driver');
    const reviewed = pending.driverAction?.headCommit ?? null;
    expect(reviewed).toBe(pending.attempts[pending.attempts.length - 1]?.diff?.headCommit);
    expect(reviewed).toBeTruthy();

    const completed = await service.decide(pending.loopId, {
      driverId: 'external:openclaw', decision: 'approve_merge', summary: '证据充分，授权合并',
    });
    expect(completed.status).toBe('completed');
    expect(completed.audit.filter((item) => item.type === 'driver_decided')).toHaveLength(1);
    expect(completed.confirmations).toEqual([
      expect.objectContaining({
        driverId: 'external:openclaw', decision: 'approve_merge', reason: 'merge_confirmation',
        headCommit: reviewed,
      }),
    ]);
  });

  test('② 批准前工作区多了新提交 ⇒ approval_stale 拒绝、不落 driver_decided、不进终态、仍可再次确认', async () => {
    const { site, service } = approvalSite();
    const pending = await service.start(input(site, { instanceId: 'wsp_eval' }));
    expect(pending.status).toBe('needs_driver');
    const reviewed = pending.driverAction?.headCommit ?? null;
    expect(reviewed).toBeTruthy();

    // 批准之前工作区多了一个新提交：现场 HEAD 前进，旧复核看到的 commit 已不是当前 HEAD。
    fs.writeFileSync(path.join(site.cwd, 'extra.txt'), 'extra\n');
    git(site.cwd, 'add', '-A');
    git(site.cwd, 'commit', '-m', 'approve 之前新增的提交');
    const movedHead = git(site.cwd, 'rev-parse', 'HEAD').trim();
    expect(movedHead).not.toBe(reviewed);

    await expect(service.decide(pending.loopId, {
      driverId: 'external:openclaw', decision: 'approve_merge', summary: '按旧证据批准',
    })).rejects.toMatchObject({
      code: 'approval_stale', expectedCommit: reviewed, actualCommit: movedHead,
    });

    const after = service.get(pending.loopId)!;
    expect(after.status).toBe('needs_driver');
    expect(after.endedAt).toBeNull();
    expect(after.driverAction).toMatchObject({ driverId: 'external:openclaw', reason: 'merge_confirmation' });
    expect(after.audit.filter((item) => item.type === 'driver_decided')).toHaveLength(0);
    expect(after.confirmations).toEqual([]);

    // 确认点仍在：副驾可以再次决策（这里用 rework 证明链路没被这次拒绝卡死）。
    const reworked = await service.decide(pending.loopId, {
      driverId: 'external:openclaw', decision: 'rework', summary: '现场已变，按新 HEAD 重新走一轮',
      additionalAttempts: 1,
    });
    expect(reworked.status).toBe('needs_driver');
    expect(reworked.driverAction?.reason).toBe('merge_confirmation');
    expect(reworked.driverAction?.headCommit).toBe(movedHead);
  });

  test('③ 取不到当前 HEAD ⇒ 从严拒绝且码如实（approval_head_unavailable）', async () => {
    const site = workspace();
    let captures = 0;
    const service = createEvalOptimizeLoopService({
      verifier: {
        run: async (verifyInput: EvalOptimizeVerifyInput) => verifyInput.commands.map((command) => ({
          command, status: 'passed' as const, exitCode: 0, timedOut: false, durationMs: 1, stdout: 'ok', stderr: '',
        })),
      },
      diffReader: {
        async capture(diffInput: EvalOptimizeDiffInput) {
          captures += 1;
          // 决策时刻那次读取失败：读不到当前 HEAD ⇒ 无法证明批准仍绑定被复核 commit。
          if (captures > 1) throw new Error('git rev-parse HEAD 失败');
          return {
            baseCommit: diffInput.baseCommit, headCommit: 'a'.repeat(40), patch: 'diff', truncated: false,
            changes: { files: [], untracked: [] },
          };
        },
      },
      reviewer: {
        review: async (reviewInput) => ({
          reviewerId: reviewInput.reviewerId, decision: 'pass' as const, summary: '通过',
          differences: [], usage: { outputEvents: 1 },
        }),
      },
      implementer: { run: async () => ({ summary: '完成', claimedCompleted: true, usage: { outputEvents: 1 } }) },
      getActiveDriver: () => 'external:openclaw',
    });
    const pending = await service.start(input(site, { instanceId: 'wsp_eval' }));
    expect(pending.status).toBe('needs_driver');
    expect(pending.driverAction?.headCommit).toBe('a'.repeat(40));

    await expect(service.decide(pending.loopId, {
      driverId: 'external:openclaw', decision: 'approve_merge', summary: '批准',
    })).rejects.toMatchObject({
      code: 'approval_head_unavailable', expectedCommit: 'a'.repeat(40), actualCommit: null,
    });

    const after = service.get(pending.loopId)!;
    expect(after.status).toBe('needs_driver');
    expect(after.audit.filter((item) => item.type === 'driver_decided')).toHaveLength(0);
    expect(after.confirmations).toEqual([]);
  });
});
test('task_1798827839442_4：真实 token / 实跑模型经既有 charge 路径保留，预算门口径不变', async () => {
  const site = workspace();
  const service = createEvalOptimizeLoopService({
    ...evidence(),
    reviewer: {
      review: async (reviewInput: EvalOptimizeReviewInput) => ({
        reviewerId: reviewInput.reviewerId, decision: 'pass' as const, summary: '证据通过',
        differences: [],
        usage: {
          outputEvents: 2, costUnits: 0,
          inputTokens: 120, outputTokens: 30, totalTokens: 150, model: 'real-model-reviewer',
        },
      }),
    },
    implementer: {
      run: async () => {
        fs.writeFileSync(path.join(site.cwd, 'result.txt'), 'fixed\n');
        return {
          summary: '完成', claimedCompleted: true,
          usage: {
            outputEvents: 3, costUnits: 0,
            inputTokens: 11, outputTokens: 22, totalTokens: 33, model: 'real-model-worker',
          },
        };
      },
    },
  });
  const state = await service.start(input(site));
  expect(state.status).toBe('needs_human');
  // 真实读数逐字保留在**既有** usage 形状里（不新增持久化字段、不另起账本）。
  expect(state.attempts[0]?.implementation?.usage).toEqual({
    outputEvents: 3, costUnits: 0, inputTokens: 11, outputTokens: 22, totalTokens: 33, model: 'real-model-worker',
  });
  expect(state.attempts[0]?.review?.usage).toEqual({
    outputEvents: 2, costUnits: 0, inputTokens: 120, outputTokens: 30, totalTokens: 150, model: 'real-model-reviewer',
  });
  // 预算门只认 outputEvents / costUnits：token 进来**没有**改写预算口径。
  expect(state.budget.usedOutputEvents).toBe(5);
  expect(state.budget.usedCostUnits).toBe(0);
});

test('task_1798827839442_4：执行器没报 usage/model ⇒ 三个 token 键与 model 键都不存在（不被写成 0）', async () => {
  const site = workspace();
  const service = createEvalOptimizeLoopService({
    ...evidence(),
    reviewer: reviewing(),
    implementer: {
      run: async () => {
        fs.writeFileSync(path.join(site.cwd, 'result.txt'), 'fixed\n');
        return { summary: '完成', claimedCompleted: true, usage: { outputEvents: 1 } };
      },
    },
  });
  const state = await service.start(input(site));
  const implementationUsage = state.attempts[0]?.implementation?.usage;
  expect(implementationUsage).toEqual({ outputEvents: 1 });
  expect(implementationUsage).not.toHaveProperty('inputTokens');
  expect(implementationUsage).not.toHaveProperty('outputTokens');
  expect(implementationUsage).not.toHaveProperty('totalTokens');
  expect(implementationUsage).not.toHaveProperty('model');
  const reviewUsage = state.attempts[0]?.review?.usage;
  expect(reviewUsage).toEqual({ outputEvents: 1 });
  expect(reviewUsage).not.toHaveProperty('inputTokens');
  expect(reviewUsage).not.toHaveProperty('outputTokens');
  expect(reviewUsage).not.toHaveProperty('totalTokens');
  expect(reviewUsage).not.toHaveProperty('model');
});

/**
 * eval-unknown-cost（task_1798839132218_28）：预算对未知用量保持未知。
 *
 * 语义钉子：agent/执行器缺省不填 costUnits=0；显式已知 0 与 undefined 分开；
 * unknown 一旦置位（budget.costUnitsUnknown=true）不在重启/续作/返修中消失；
 * 无 max 只记录，有 max 阻断（BudgetError → budget_exceeded）；
 * implementation 与 review 首次未知都进预算人工/副驾路径；additionalCostUnits 洗不白；
 * abort 可用；旧记录无标志行为不变；文案显示 costUnits=unknown(known=N)。
 */

test('eval-unknown-cost：无 maxCostUnits —— unknown 只记录不阻断，续作不受标志影响，标志随状态可读', async () => {
  const site = workspace();
  const service = createEvalOptimizeLoopService({
    ...evidence(),
    getActiveDriver: () => 'ui-copilot',
    // 复核判 rework + 单轮上限：停在 max_attempts 确认点（continue 在该点合法）。
    reviewer: {
      review: async (reviewInput: EvalOptimizeReviewInput) => ({
        reviewerId: reviewInput.reviewerId, decision: 'rework' as const, summary: '按差异返修',
        differences: [{ path: 'result.txt', expected: 'fixed', actual: '待返修' }],
        usage: { outputEvents: 1 },
      }),
    },
    implementer: {
      run: async () => {
        fs.writeFileSync(path.join(site.cwd, 'result.txt'), 'fixed\n');
        return { summary: '完成', claimedCompleted: true, usage: { outputEvents: 2 } };
      },
    },
  });
  const state = await service.start(input(site, { instanceId: 'wsp_eval_unknown', maxAttempts: 1 }));
  // 无 max：unknown 不阻断 —— 循环走到正常的 max_attempts 确认点（待副驾决策）。
  expect(state.status).toBe('needs_driver');
  expect(state.driverAction?.reason).toBe('max_attempts');
  // 状态可读：标志置位、已知数值不被编造（usedCostUnits 保持 0），outputEvents 照常累计。
  expect(state.budget.costUnitsUnknown).toBe(true);
  expect(state.budget.usedCostUnits).toBe(0);
  expect(state.budget.usedOutputEvents).toBe(3);
  expect(state.budget.maxCostUnits).toBeNull();
  // 续作：无 max 不受此标志影响 —— continue 照常跑一轮，标志保留。
  const after = await service.decide(state.loopId, {
    driverId: 'ui-copilot', decision: 'continue', summary: '再跑一轮',
  });
  expect(after.status).toBe('needs_driver');
  expect(after.driverAction?.reason).toBe('max_attempts');
  expect(after.budget.costUnitsUnknown).toBe(true);
  expect(after.budget.usedCostUnits).toBe(0);
  expect(after.attempts).toHaveLength(2);
  console.log('[eval-unknown-cost] no-max: flag=%s usedCostUnits=%d reason=%s',
    state.budget.costUnitsUnknown, state.budget.usedCostUnits, state.driverAction?.reason);
});

test('eval-unknown-cost：有 maxCostUnits —— implementation 首次 unknown 即阻断 budget_exceeded；additionalCostUnits 洗不白；abort 可用', async () => {
  const site = workspace();
  let implementations = 0;
  const service = createEvalOptimizeLoopService({
    ...evidence(),
    getActiveDriver: () => 'ui-copilot',
    reviewer: {
      review: async (reviewInput: EvalOptimizeReviewInput) => ({
        reviewerId: reviewInput.reviewerId, decision: 'pass' as const, summary: '证据通过',
        differences: [], usage: { outputEvents: 1, costUnits: 0 },
      }),
    },
    implementer: {
      run: async () => {
        implementations += 1;
        fs.writeFileSync(path.join(site.cwd, 'result.txt'), 'fixed\n');
        return { summary: '完成', claimedCompleted: true, usage: { outputEvents: 1 } };
      },
    },
  });
  const state = await service.start(input(site, { instanceId: 'wsp_eval_unknown', maxCostUnits: 50 }));
  expect(state.status).toBe('needs_driver');
  expect(state.driverAction?.reason).toBe('budget_exceeded');
  expect(implementations).toBe(1);
  // 标志持久、unknown 不增加数值；文案显示 unknown(known=0)，禁止只显示 0。
  expect(state.budget.costUnitsUnknown).toBe(true);
  expect(state.budget.usedCostUnits).toBe(0);
  expect(state.driverAction?.summary).toContain('costUnits=unknown(known=0)');
  // continue + additionalCostUnits：明确拒绝（追加数字不能让未知变已知）。
  await expect(service.decide(state.loopId, {
    driverId: 'ui-copilot', decision: 'continue', summary: '追加预算继续', additionalCostUnits: 100,
  })).rejects.toThrow('成本预算不可证明');
  // rework 同样拒绝。
  await expect(service.decide(state.loopId, {
    driverId: 'ui-copilot', decision: 'rework', summary: '追加预算返修', additionalCostUnits: 100,
  })).rejects.toThrow('成本预算不可证明');
  // abort 不受影响：停止并保留现场；标志不消失。
  const halted = await service.decide(state.loopId, {
    driverId: 'ui-copilot', decision: 'abort', summary: '停止',
  });
  expect(halted.status).toBe('halted');
  expect(halted.budget.costUnitsUnknown).toBe(true);
  expect(fs.existsSync(site.cwd)).toBe(true);
  console.log('[eval-unknown-cost] impl-unknown+max: reason=%s summary-hint=%s',
    state.driverAction?.reason, state.driverAction?.summary.includes('costUnits=unknown(known=0)'));
});

test('eval-unknown-cost：有 maxCostUnits —— review 首次 unknown 也阻断，不能绕到 merge_confirmation', async () => {
  const site = workspace();
  const service = createEvalOptimizeLoopService({
    ...evidence(),
    getActiveDriver: () => 'ui-copilot',
    reviewer: {
      review: async (reviewInput: EvalOptimizeReviewInput) => ({
        reviewerId: reviewInput.reviewerId, decision: 'pass' as const, summary: '证据通过',
        differences: [], usage: { outputEvents: 1 },
      }),
    },
    implementer: {
      run: async () => {
        fs.writeFileSync(path.join(site.cwd, 'result.txt'), 'fixed\n');
        return { summary: '完成', claimedCompleted: true, usage: { outputEvents: 2, costUnits: 1 } };
      },
    },
  });
  const state = await service.start(input(site, { instanceId: 'wsp_eval_unknown', maxCostUnits: 50 }));
  expect(state.status).toBe('needs_driver');
  expect(state.driverAction?.reason).toBe('budget_exceeded');
  // review 的 pass 裁决不绕过硬门：merge_confirmation 不许出现。
  expect(state.driverAction?.reason).not.toBe('merge_confirmation');
  // 只累计已知值；review 记录照常持久化作证据；文案同读 known=1。
  expect(state.budget.usedCostUnits).toBe(1);
  expect(state.budget.costUnitsUnknown).toBe(true);
  expect(state.attempts[0]?.review?.effectiveDecision).toBe('pass');
  expect(state.driverAction?.summary).toContain('costUnits=unknown(known=1)');
  console.log('[eval-unknown-cost] review-unknown+max: reason=%s used=%d flag=%s',
    state.driverAction?.reason, state.budget.usedCostUnits, state.budget.costUnitsUnknown);
});

test('eval-unknown-cost：混合 known+unknown 只累计 known，标志保留；显式已知 0 不被吞成 unknown', async () => {
  const site = workspace();
  const service = createEvalOptimizeLoopService({
    ...evidence(),
    reviewer: {
      review: async (reviewInput: EvalOptimizeReviewInput) => ({
        reviewerId: reviewInput.reviewerId, decision: 'pass' as const, summary: '证据通过',
        differences: [], usage: { outputEvents: 1 },
      }),
    },
    implementer: {
      run: async () => {
        fs.writeFileSync(path.join(site.cwd, 'result.txt'), 'fixed\n');
        // 显式已知 0：合法已知零值，与 undefined（unknown）分开。
        return { summary: '完成', claimedCompleted: true, usage: { outputEvents: 1, costUnits: 0 } };
      },
    },
  });
  const state = await service.start(input(site, { instanceId: 'wsp_eval_unknown' }));
  expect(state.status).toBe('needs_human');
  expect(state.humanAction?.reason).toBe('merge_confirmation');
  // implementation 已知 0 + review unknown ⇒ 标志置位，但已知数值不被编造、unknown 不增加数值。
  expect(state.budget.costUnitsUnknown).toBe(true);
  expect(state.budget.usedCostUnits).toBe(0);
  expect(state.attempts[0]?.implementation?.usage.costUnits).toBe(0);
  expect(state.attempts[0]?.review?.usage).not.toHaveProperty('costUnits');
  console.log('[eval-unknown-cost] mixed known+unknown: flag=%s usedCostUnits=%d',
    state.budget.costUnitsUnknown, state.budget.usedCostUnits);
});

test('eval-unknown-cost：显式已知 0 / 已知正数 —— costUnitsUnknown 键永不出现（旧回执键集），有 max 走通 merge_confirmation', async () => {
  const site = workspace();
  const service = createEvalOptimizeLoopService({
    ...evidence(),
    getActiveDriver: () => 'ui-copilot',
    reviewer: {
      review: async (reviewInput: EvalOptimizeReviewInput) => ({
        reviewerId: reviewInput.reviewerId, decision: 'pass' as const, summary: '证据通过',
        differences: [], usage: { outputEvents: 1, costUnits: 0 },
      }),
    },
    implementer: {
      run: async () => {
        fs.writeFileSync(path.join(site.cwd, 'result.txt'), 'fixed\n');
        return { summary: '完成', claimedCompleted: true, usage: { outputEvents: 1, costUnits: 7 } };
      },
    },
  });
  const state = await service.start(input(site, { instanceId: 'wsp_eval_unknown', maxCostUnits: 50 }));
  expect(state.status).toBe('needs_driver');
  expect(state.driverAction?.reason).toBe('merge_confirmation');
  // 已知且从未未知 ⇒ 标志键**不存在**（不是 false，是键不在）—— 旧回执键集不变。
  expect(state.budget).not.toHaveProperty('costUnitsUnknown');
  expect(state.budget.usedCostUnits).toBe(7);
  // 既有数字文案保持（不出现 unknown 字样）。
  expect(state.driverAction?.summary).not.toContain('unknown');
  console.log('[eval-unknown-cost] known-only: used=%d flag-key=%s',
    state.budget.usedCostUnits, Object.prototype.hasOwnProperty.call(state.budget, 'costUnitsUnknown'));
});

test('eval-unknown-cost：非法 costUnits 照旧抛错 —— 不进 unknown、不进预算', async () => {
  const site = workspace();
  const service = createEvalOptimizeLoopService({
    ...evidence(),
    implementer: {
      run: async () => {
        fs.writeFileSync(path.join(site.cwd, 'result.txt'), 'fixed\n');
        return { summary: '完成', claimedCompleted: true, usage: { outputEvents: 1, costUnits: -1 } };
      },
    },
    reviewer: {
      review: async (reviewInput: EvalOptimizeReviewInput) => ({
        reviewerId: reviewInput.reviewerId, decision: 'pass' as const, summary: '证据通过',
        differences: [], usage: { outputEvents: 1 },
      }),
    },
  });
  const state = await service.start(input(site, { instanceId: 'wsp_eval_unknown' }));
  expect(state.status).toBe('needs_human');
  expect(state.humanAction?.reason).toBe('execution_failed');
  expect(state.humanAction?.summary).toContain('非法 costUnits');
  // 非法值既不被洗成 unknown，也不进预算账。
  expect(state.budget).not.toHaveProperty('costUnitsUnknown');
  expect(state.budget.usedCostUnits).toBe(0);
});

test('eval-unknown-cost：重启对账不清标志 —— 旧记录无标志按已知；有标志+max 走 budget_exceeded，continue/rework 被拒、abort 可用；无 max 续作不受影响', async () => {
  const site = workspace();
  const runningAttempt = () => [{
    attempt: 1, status: 'running' as const, startedAt: 1_000, endedAt: null,
    implementation: task250Implementation, verification: [], diff: null, review: null,
    failureReason: null, reworkPrompt: null,
  }];

  // 旧记录：budget 没有 costUnitsUnknown 键 ⇒ 按已知处理，既有语义不变。
  const legacy = task250Restart(site, task250Persisted(site, { attempts: runningAttempt() }));
  legacy.service.reconcileInterrupted();
  const legacyState = legacy.service.get('eval_task250')!;
  expect(legacyState.budget).not.toHaveProperty('costUnitsUnknown');
  // 预算未耗尽 ⇒ 走既有 restart_interrupted 确认点，不误伤进 budget_exceeded。
  expect(legacyState.status).toBe('needs_driver');
  expect(legacyState.driverAction?.reason).toBe('restart_interrupted');

  // 新记录：标志已置位 + 有 max ⇒ 对账走既有 budget_exceeded 路径，标志原样保留。
  const flagged = task250Restart(site, task250Persisted(site, {
    budget: {
      timeoutMs: 600_000, deadlineAt: 601_000, maxOutputEvents: 100, usedOutputEvents: 7,
      maxCostUnits: 50, usedCostUnits: 3, costUnitsUnknown: true,
    },
    attempts: runningAttempt(),
  }));
  expect(flagged.service.reconcileInterrupted()).toHaveLength(1);
  const flaggedState = flagged.service.get('eval_task250')!;
  expect(flaggedState.status).toBe('needs_driver');
  expect(flaggedState.driverAction?.reason).toBe('budget_exceeded');
  expect(flaggedState.budget.costUnitsUnknown).toBe(true);
  expect(flaggedState.driverAction?.summary).toContain('costUnits=unknown(known=3)');
  // continue/rework：即使追加 additionalCostUnits 也明确拒绝；abort 可用；标志全程不消失。
  await expect(flagged.service.decide('eval_task250', {
    driverId: 'ui-copilot', decision: 'continue', summary: '追加预算继续', additionalCostUnits: 100,
  })).rejects.toThrow('成本预算不可证明');
  await expect(flagged.service.decide('eval_task250', {
    driverId: 'ui-copilot', decision: 'rework', summary: '追加预算返修', additionalCostUnits: 100,
  })).rejects.toThrow('成本预算不可证明');
  const halted = await flagged.service.decide('eval_task250', {
    driverId: 'ui-copilot', decision: 'abort', summary: '停止保留现场',
  });
  expect(halted.status).toBe('halted');
  expect(halted.budget.costUnitsUnknown).toBe(true);

  // 无 max 的续作不受此标志影响：对账走既有 restart_interrupted，continue 照常跑。
  const noMax = task250Restart(site, task250Persisted(site, {
    budget: {
      timeoutMs: 600_000, deadlineAt: 601_000, maxOutputEvents: null, usedOutputEvents: 7,
      maxCostUnits: null, usedCostUnits: 3, costUnitsUnknown: true,
    },
    attempts: runningAttempt(),
  }));
  noMax.service.reconcileInterrupted();
  const noMaxState = noMax.service.get('eval_task250')!;
  expect(noMaxState.driverAction?.reason).toBe('restart_interrupted');
  expect(noMaxState.budget.costUnitsUnknown).toBe(true);
  const resumed = createEvalOptimizeLoopService({
    ...task250PassingPorts(noMax.calls),
    getActiveDriver: () => 'ui-copilot',
    store: noMax.store,
    now: () => TASK250_NOW,
    implementer: {
      async run() {
        noMax.calls.implementer += 1;
        // 继续报 unknown：无 max ⇒ 不阻断，只保留标志。
        return { summary: '未知成本续作', claimedCompleted: true, usage: { outputEvents: 1 } };
      },
    },
  });
  const afterContinue = await resumed.decide('eval_task250', {
    driverId: 'ui-copilot', decision: 'continue', summary: '无 max 继续',
  });
  expect(afterContinue.status).toBe('needs_driver');
  expect(afterContinue.driverAction?.reason).toBe('merge_confirmation');
  expect(afterContinue.budget.costUnitsUnknown).toBe(true);
  // 已知值照常累计（review 显式 0），unknown 不增加数值。
  expect(afterContinue.budget.usedCostUnits).toBe(3);
  console.log('[eval-unknown-cost] restart: legacy=%s flagged=%s noMax-resume=%s',
    legacyState.driverAction?.reason, flaggedState.driverAction?.reason, afterContinue.driverAction?.reason);
});

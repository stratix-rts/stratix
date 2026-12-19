/**
 * 文件职责：`stratix_eval_confirm`（v1.61）背后的**服务层裁决**直测 ——
 *   MCP 工具（src/stratix-gateway/mcp/tools/eval.ts）与 HTTP 确认口
 *   （POST /api/tasks/:taskId/evaluation/confirmation）落点是**同一个**
 *   `EvalOptimizeLoopService.decideForTask`；本文件把四类决策
 *   （continue / rework / abort / approve_merge）与两类拒绝
 *   （非 needs_driver 拒、实现者自批拒）在真服务上各走一遍，
 *   证明「MCP 层没有第二套裁决」—— 工具直调单测见
 *   src/stratix-gateway/mcp/__tests__/eval-confirm.test.ts。
 * 证据口用真 git worktree + 真 diffReader（approve_merge 的 headCommit 绑定要读现场 HEAD）；
 *   实现 / 复核 / 验证用进程内桩（零 CLI 子进程，不拖全量 jest）。
 */

import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

import {
  createEvalOptimizeLoopService,
  evalOptimizeApprovalRejectionOf,
  type EvalOptimizeDriverDecision,
  type EvalOptimizeLoopState,
  type EvalOptimizeStartInput,
} from '../services/eval-optimize-loop';
import { createNodeEvalOptimizeDiffReader } from '../services/eval-optimize-evidence-node';

const temps: string[] = [];

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' });
}

/** 一个真 git 仓库 + 干净 worktree（approve_merge 决策时刻要读现场 HEAD）。 */
function workspace(): { cwd: string; branch: string; baseCommit: string } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-eval-confirm-'));
  temps.push(root);
  const source = path.join(root, 'source');
  const cwd = path.join(root, 'worktree');
  fs.mkdirSync(source);
  git(source, 'init');
  git(source, 'config', 'user.email', 'eval-confirm@example.invalid');
  git(source, 'config', 'user.name', 'Eval Confirm Test');
  fs.writeFileSync(path.join(source, 'README.md'), 'base\n');
  git(source, 'add', 'README.md');
  git(source, 'commit', '-m', 'base');
  const baseCommit = git(source, 'rev-parse', 'HEAD').trim();
  const branch = 'stratix/eval-confirm';
  git(source, 'worktree', 'add', '-b', branch, cwd, baseCommit);
  return { cwd, branch, baseCommit };
}

function input(site: ReturnType<typeof workspace>, patch: Partial<EvalOptimizeStartInput> = {}): EvalOptimizeStartInput {
  return {
    taskId: 'task_eval_confirm',
    prompt: '把 result.txt 修到真实测试通过',
    implementerId: 'worker-imp',
    reviewerId: 'reviewer-rev',
    instanceId: 'wsp_eval',
    workspace: { cwd: site.cwd, branch: site.branch, baseCommit: site.baseCommit },
    verificationCommands: ['true'],
    ...patch,
  };
}

/**
 * 构造一个「一定不同于 baseCommit」的合法 40 位十六进制 commit（approve_merge 的 approval_stale 夹具）。
 *
 * 旧写法是 `${baseCommit.slice(0, 38)}aa` —— 当 baseCommit 尾两字符**恰好是 aa** 时，
 * 拼出来的 stale === baseCommit，夹具自带的 `expect(stale).not.toBe(baseCommit)` 必红，
 * 且是 1/256 概率的幽灵红（单套件重跑全绿、全量首跑才炸）。
 * 这里改成「改写末位十六进制位」：末位为 0 ⇒ 1，否则 ⇒ 0，
 * 对任意 baseCommit 都确定不同，且仍是合法 40 位十六进制、用例语义不变。
 */
function staleCommitOf(baseCommit: string): string {
  return baseCommit.slice(0, -1) + (baseCommit.slice(-1) === '0' ? '1' : '0');
}

interface ServiceOptions {
  /** 活跃副驾（缺省 copilot-a；测试里可换人来验确认者闸）。 */
  activeDriver?: string | null;
}

/**
 * 真服务 + 进程内桩：实现 / 验证 / 复核零子进程；diff 用真 Node 读口 ——
 * needs_driver 的确认请求与 approve_merge 的 headCommit 绑定都吃同一份「现场 HEAD」事实。
 */
function serviceWith(options: ServiceOptions = {}) {
  return createEvalOptimizeLoopService({
    implementer: {
      run: async () => ({ summary: 'implemented', claimedCompleted: true, usage: { outputEvents: 1 } }),
    },
    reviewer: {
      review: async (reviewInput) => ({
        reviewerId: reviewInput.reviewerId,
        decision: 'pass' as const,
        summary: '验证与差异一致，通过',
        differences: [],
        usage: { outputEvents: 1 },
      }),
    },
    verifier: {
      run: async (verifyInput) => verifyInput.commands.map((command) => ({
        command,
        status: 'passed' as const,
        exitCode: 0,
        timedOut: false,
        durationMs: 1,
        stdout: 'ok',
        stderr: '',
      })),
    },
    diffReader: createNodeEvalOptimizeDiffReader(),
    getActiveDriver: () => options.activeDriver ?? 'copilot-a',
  });
}

/** 把一条自循环推进到 needs_driver（真服务全流程：实施 → 验证 → 复核通过 → 求副驾确认）。 */
async function pendingLoop(
  service: ReturnType<typeof serviceWith>,
  site: ReturnType<typeof workspace>,
): Promise<EvalOptimizeLoopState> {
  const pending = await service.start(input(site));
  expect(pending.status).toBe('needs_driver');
  expect(pending.driverAction).toMatchObject({ driverId: 'copilot-a', reason: 'merge_confirmation', automatic: false });
  return pending;
}

const baseDecision: Pick<EvalOptimizeDriverDecision, 'driverId' | 'summary'> = {
  driverId: 'copilot-a',
  summary: '核过现场与确认点，给出裁决',
};

afterEach(() => {
  for (const directory of temps.splice(0)) fs.rmSync(directory, { recursive: true, force: true });
});

describe('自循环副驾确认 · 服务层四类决策（decideForTask —— MCP 与 HTTP 同一个落点）', () => {
  test('approve_merge：needs_driver 经真 HEAD 绑定校验后收尾 completed，确认记录入账', async () => {
    const site = workspace();
    const service = serviceWith();
    const pending = await pendingLoop(service, site);

    const next = await service.decideForTask(pending.taskId, {
      ...baseDecision,
      decision: 'approve_merge',
    });
    expect(next?.status).toBe('completed');
    expect(next?.endedAt).not.toBeNull();
    expect(next?.driverAction).toBeNull();
    const confirmation = next?.confirmations?.[next.confirmations.length - 1];
    expect(confirmation).toMatchObject({
      driverId: 'copilot-a',
      decision: 'approve_merge',
      reason: 'merge_confirmation',
    });
    // headCommit 绑定：确认记录绑的是「被复核那一轮」的现场 commit（本夹具 = 基线 commit）。
    expect(confirmation?.headCommit).toBe(site.baseCommit);
    // taskId 寻址（decideForTask）与 loopId 寻址（decide）读到同一份终态。
    expect(service.getForTask(pending.taskId)?.status).toBe('completed');
  });

  test('approve_merge 声明的 head_commit 不是被复核 commit ⇒ approval_stale 拒，自循环仍停在 needs_driver', async () => {
    const site = workspace();
    const service = serviceWith();
    const pending = await pendingLoop(service, site);

    const stale = staleCommitOf(site.baseCommit);
    expect(stale).not.toBe(site.baseCommit);
    // 仍是合法 40 位十六进制（构造没把 commit 格式玩坏）。
    expect(stale).toMatch(/^[0-9a-f]{40}$/);
    const error = await service
      .decideForTask(pending.taskId, { ...baseDecision, decision: 'approve_merge', headCommit: stale })
      .then((value) => null, (thrown) => thrown);
    expect(error).toBeInstanceOf(Error);
    const rejection = evalOptimizeApprovalRejectionOf(error);
    expect(rejection?.code).toBe('approval_stale');
    expect(rejection?.expectedCommit).toBe(site.baseCommit);
    expect(rejection?.actualCommit).toBe(stale);
    // 拒绝不留痕：不落 driver_decided、不进终态 —— 之后仍可重新复核再确认。
    const after = service.getForTask(pending.taskId);
    expect(after?.status).toBe('needs_driver');
    expect(after?.confirmations ?? []).toHaveLength(0);
  });

  test('continue：max_attempts 确认点上按裁决推进到下一轮（轮次 +1），随后停在下一次副驾确认点', async () => {
    const site = workspace();
    // 复核恒返修 + maxAttempts=1 ⇒ 第一轮跑完就卡在 max_attempts 确认点（continue 的合法确认点）。
    const service = createEvalOptimizeLoopService({
      implementer: { run: async () => ({ summary: 'implemented', claimedCompleted: true, usage: { outputEvents: 1 } }) },
      reviewer: {
        review: async (reviewInput) => ({
          reviewerId: reviewInput.reviewerId,
          decision: 'rework' as const,
          summary: '测试红灯，按差异返修',
          differences: [],
          usage: { outputEvents: 1 },
        }),
      },
      verifier: {
        run: async (verifyInput) => verifyInput.commands.map((command) => ({
          command,
          status: 'passed' as const,
          exitCode: 0,
          timedOut: false,
          durationMs: 1,
          stdout: 'ok',
          stderr: '',
        })),
      },
      diffReader: createNodeEvalOptimizeDiffReader(),
      getActiveDriver: () => 'copilot-a',
    });
    const pending = await service.start(input(site, { maxAttempts: 1 }));
    expect(pending.status).toBe('needs_driver');
    expect(pending.driverAction).toMatchObject({ driverId: 'copilot-a', reason: 'max_attempts' });

    const next = await service.decideForTask(pending.taskId, {
      ...baseDecision,
      decision: 'continue',
      additionalAttempts: 1,
    });
    // decideForTask 会把「续作后的那一轮」跑完才返回：第二轮复核仍返修 ⇒ 再次等副驾确认。
    expect(next?.status).toBe('needs_driver');
    expect(next?.currentAttempt).toBe(2);
    expect(next?.maxAttempts).toBe(pending.maxAttempts + 1);
    expect(next?.driverAction).toMatchObject({ reason: 'max_attempts' });
    expect(next?.confirmations?.map((item) => item.decision)).toEqual(['continue']);
  });

  test('merge_confirmation 确认点拒 continue（只能 rework / abort / approve_merge）—— 服务拒了工具如实翻译', async () => {
    const site = workspace();
    const service = serviceWith();
    const pending = await pendingLoop(service, site);

    await expect(
      service.decideForTask(pending.taskId, { ...baseDecision, decision: 'continue' }),
    ).rejects.toThrow('副驾决策与当前确认点不匹配');
    // 拒绝不落任何确认记录，自循环仍停在原确认点。
    const after = service.getForTask(pending.taskId);
    expect(after?.status).toBe('needs_driver');
    expect(after?.confirmations ?? []).toHaveLength(0);
  });

  test('rework：带副驾指令返工 —— 实施轮记 rework 与返修提示词，续跑后回到确认点', async () => {
    const site = workspace();
    const service = serviceWith();
    const pending = await pendingLoop(service, site);

    const next = await service.decideForTask(pending.taskId, {
      ...baseDecision,
      decision: 'rework',
      summary: '差异没盖住验收口径，带指令返修',
    });
    expect(next?.status).toBe('needs_driver');
    expect(next?.currentAttempt).toBe(2);
    const reworked = next?.attempts.find((attempt) => attempt.attempt === 1);
    expect(reworked?.status).toBe('rework');
    expect(reworked?.failureReason).toContain('活跃副驾要求返修');
    expect(reworked?.reworkPrompt).toContain('[STRATIX_DRIVER_CONFIRMATION]');
  });

  test('abort：副驾喊停 ⇒ halted 收尾，现场与已产出保留', async () => {
    const site = workspace();
    const service = serviceWith();
    const pending = await pendingLoop(service, site);

    const next = await service.decideForTask(pending.taskId, { ...baseDecision, decision: 'abort' });
    expect(next?.status).toBe('halted');
    expect(next?.endedAt).not.toBeNull();
    expect(next?.driverAction).toBeNull();
    expect(next?.confirmations?.map((item) => item.decision)).toEqual(['abort']);
    expect(fs.existsSync(site.cwd)).toBe(true);
  });
});

describe('stale commit 构造 · 对任意 baseCommit 确定不同（幽灵红加固）', () => {
  const HEX40 = /^[0-9a-f]{40}$/;

  test('旧构造在 baseCommit 尾两字符为 aa 时会撞车 —— 复现旧碰撞输入（幽灵红真身）', () => {
    const base = `${'a'.repeat(38)}aa`;
    // 旧写法 `${base.slice(0, 38)}aa` 在这里拼回 baseCommit 本身 ⇒ 旧夹具的
    // `expect(stale).not.toBe(baseCommit)` 必红（1/256 概率）。
    expect(`${base.slice(0, 38)}aa`).toBe(base);
    // 新写法在同一个输入上不撞车。
    expect(staleCommitOf(base)).not.toBe(base);
  });

  test.each([
    {
      label: 'baseCommit 尾字符 = 0 ⇒ stale 尾字符 = 1',
      base: `${'a'.repeat(39)}0`,
      expectedTail: '1',
    },
    {
      label: 'baseCommit 尾两字符 = aa（旧碰撞形态）⇒ stale ≠ baseCommit',
      base: `${'a'.repeat(38)}aa`,
      expectedTail: '0',
    },
  ])('$label', ({ base, expectedTail }) => {
    const stale = staleCommitOf(base);
    expect(stale).not.toBe(base);
    expect(stale).toHaveLength(40);
    expect(stale).toMatch(HEX40);
    expect(stale.slice(-1)).toBe(expectedTail);
  });
});

describe('自循环副驾确认 · 服务层两类拒绝', () => {
  test('非 needs_driver 拒：自循环已被裁决收尾后再确认 ⇒ 拒（副驾确认只认 needs_driver）', async () => {
    const site = workspace();
    const service = serviceWith();
    const pending = await pendingLoop(service, site);
    await service.decideForTask(pending.taskId, { ...baseDecision, decision: 'abort' });

    await expect(
      service.decideForTask(pending.taskId, { ...baseDecision, decision: 'continue' }),
    ).rejects.toThrow('自循环当前没有待副驾确认请求');
    // 回当前状态：终态不被二次改写。
    expect(service.getForTask(pending.taskId)?.status).toBe('halted');
  });

  test('禁自批拒：实现者接管活跃副驾后确认自己的自循环 ⇒ 拒（driver 不能是实现者本人）', async () => {
    const site = workspace();
    // 真实剧本：确认请求登记时活跃副驾是 copilot-a；随后实现者经 stratix_driver_claim 接管了
    // 副驾位 —— 活跃 driver 变成 worker-imp。这里用可变 activeDriver + 内存 store 落出该现场。
    let driver = 'copilot-a';
    const memory = (() => {
      const rows = new Map<string, EvalOptimizeLoopState>();
      return {
        save: (state: EvalOptimizeLoopState) => void rows.set(state.loopId, state),
        get: (loopId: string) => rows.get(loopId) ?? null,
        list: () => [...rows.values()],
      };
    })();
    const service = createEvalOptimizeLoopService({
      implementer: { run: async () => ({ summary: 'implemented', claimedCompleted: true, usage: { outputEvents: 1 } }) },
      reviewer: {
        review: async (reviewInput) => ({
          reviewerId: reviewInput.reviewerId,
          decision: 'pass' as const,
          summary: '通过',
          differences: [],
          usage: { outputEvents: 1 },
        }),
      },
      verifier: {
        run: async (verifyInput) => verifyInput.commands.map((command) => ({
          command,
          status: 'passed' as const,
          exitCode: 0,
          timedOut: false,
          durationMs: 1,
          stdout: 'ok',
          stderr: '',
        })),
      },
      diffReader: createNodeEvalOptimizeDiffReader(),
      store: memory,
      getActiveDriver: () => driver,
    });
    const pending = await pendingLoop(service, site);

    // 实现者接管副驾位：活跃 driver 与登记在案的确认者都变成 worker-imp（= implementerId）。
    driver = 'worker-imp';
    const action = pending.driverAction!;
    memory.save({ ...pending, driverAction: { ...action, driverId: 'worker-imp' } });

    await expect(
      service.decideForTask(pending.taskId, {
        driverId: 'worker-imp',
        decision: 'approve_merge',
        summary: '我做的我批',
      }),
    ).rejects.toThrow('实现者不能冒充活跃副驾确认自己的自循环');
    // 拒绝不落任何确认记录，自循环原地不动。
    const after = service.getForTask(pending.taskId);
    expect(after?.status).toBe('needs_driver');
    expect(after?.confirmations ?? []).toHaveLength(0);
  });
});

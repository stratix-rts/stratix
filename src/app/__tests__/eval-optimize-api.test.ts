/** task_186：真实 HTTP 自循环启动与一键 halt；保留同一内存审计供响应复查。 */

import express from 'express';
import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';

import type { CharacterView, MissionView } from '../../core/types';
import type { TransportEvent } from '../services/cli-transport/transport';
import {
  createEvalOptimizeLoopService,
  createMemoryEvalOptimizeLoopStore,
  type EvalOptimizeLoopState,
} from '../services/eval-optimize-loop';
import { createTaskEvalOptimizeAgent } from '../services/eval-optimize-agent';
import { createWorkerContextHydrator } from '../services/worker-context-resolver';
import type { TaskResultEnvelope, TaskResultService } from '../services/task-result';
import { createTaskResultRoutes } from '../../stratix-gateway/api/routes/tasks';

function result(taskId: string): TaskResultEnvelope {
  return {
    taskId, characterId: 'worker', instanceId: 'wsp_api', driver: null, status: 'running', failureCode: null,
    workspace: null, changes: { files: [], untracked: [] },
    verification: { command: null, exitCode: null, passed: null, failed: null, skipped: null, logPath: null },
    artifacts: { reportPath: null, rescueDir: null, diffPath: null, sessionLogPath: null },
    dependsOn: [], blockedBy: null, segments: [],
  };
}

test('POST evaluation 启动真实循环，POST evaluation/halt 立即停且两个请求读回同一 halted 现场', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-eval-api-'));
  let started!: () => void;
  const running = new Promise<void>((resolve) => { started = resolve; });
  const loops = createEvalOptimizeLoopService({
    implementer: {
      async run(input) {
        fs.writeFileSync(path.join(root, 'partial.txt'), 'keep\n');
        started();
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(resolve, 5000);
          input.signal.addEventListener('abort', () => { clearTimeout(timer); reject(new Error('halt')); }, { once: true });
        });
        return { summary: 'unreachable', claimedCompleted: true, usage: { outputEvents: 1 } };
      },
    },
    reviewer: { review: async () => { throw new Error('not reached'); } },
    verifier: { run: async () => [] },
    diffReader: { capture: async () => { throw new Error('not reached'); } },
  });
  const tasks: TaskResultService = {
    get: async (taskId) => result(taskId),
    list: async () => ({ tasks: [], nextCursor: null }),
    wait: async () => null,
  };
  const app = express();
  app.use(express.json());
  app.use('/api/tasks', createTaskResultRoutes(tasks, loops));
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as { port: number };
  const base = `http://127.0.0.1:${address.port}/api/tasks/task_api`;
  try {
    const starting = fetch(`${base}/evaluation`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        prompt: 'run until halted', implementerId: 'worker', reviewerId: 'reviewer',
        workspace: { cwd: root, branch: 'stratix/task_api', baseCommit: 'a'.repeat(40) },
        verificationCommands: ['true'],
      }),
    });
    await running;
    const haltResponse = await fetch(`${base}/evaluation/halt`, { method: 'POST' });
    const halted = await haltResponse.json() as { success: boolean; data: { status: string; loopId: string; workspace: { cwd: string } } };
    expect(haltResponse.status).toBe(200);
    expect(halted.data).toMatchObject({ status: 'halted', instanceId: 'wsp_api', workspace: { cwd: root } });
    const startResponse = await starting;
    const startedBody = await startResponse.json() as { data: { status: string; loopId: string } };
    expect(startedBody.data).toMatchObject({ status: 'halted', loopId: halted.data.loopId });
    expect(fs.readFileSync(path.join(root, 'partial.txt'), 'utf8')).toBe('keep\n');
    console.log(`[task_186 acceptance] HTTP halt=${halted.data.status}, loop=${halted.data.loopId}, retained=${root}`);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    fs.rmSync(root, { recursive: true, force: true });
  }
});

/** task_209 R2 水合测试共用夹具：真实 MissionView / 结果信封 / task 记录的内存版生产端口。 */
function hydrationFixtures() {
  const missions: MissionView[] = [{
    id: 'mission-parent', title: 'REAL-PARENT-TITLE 真实父任务标题', phase: 'running', unitIds: [], createdAt: 1,
    brief: {
      requirements: 'REAL-REQUIREMENTS 真实需求段',
      acceptance: 'REAL-ACCEPTANCE 真实验收段',
      deliverables: 'REAL-DELIVERABLES 真实交付段',
      constraints: 'REAL-CONSTRAINTS 真实约束段',
    },
  }];
  const envelopes = new Map<string, TaskResultEnvelope>([
    ['sib-ok', {
      ...result('sib-ok'), status: 'completed',
      changes: { files: [{ path: 'src/real-sibling.ts', added: 10, removed: 2 }], untracked: ['scripts/real-new.ts'] },
      verification: { command: 'npm run real-test', exitCode: 0, passed: 5, failed: 0, skipped: 0, logPath: null },
    }],
    ['sib-running', { ...result('sib-running'), status: 'running' }],
  ]);
  const taskRecords = new Map([['sib-ok', { prompt: '真实兄弟合同标题\n正文细节不应进 title' }]]);
  const hydrator = createWorkerContextHydrator({
    getMission: (missionId) => missions.find((mission) => mission.id === missionId) ?? null,
    getTask: (taskId) => taskRecords.get(taskId) ?? null,
    getTaskResult: (taskId) => Promise.resolve(envelopes.get(taskId) ?? null),
  });
  return { hydrator };
}

/** 与 R1 相同口径的生产 adapter + loop：实现者 prompt 可被抓取；reviewer 恒返修 → 1 轮后 needs_human。 */
function captureAgent(root: string, prompts: string[]) {
  return createTaskEvalOptimizeAgent({
    resolveCharacter: (id): CharacterView =>
      ({ id, name: id, persona: '', level: 1, experience: 0, agentKind: 'kimi' }),
    createTransport: () => ({
      spawn(prompt: string): AsyncIterable<TransportEvent> {
        prompts.push(prompt);
        return (async function *(): AsyncGenerator<TransportEvent> {
          if (prompt.includes('你是独立复核者')) {
            yield { type: 'message', text: JSON.stringify({
              decision: 'rework', summary: '验证缺失，必须返修', differences: [],
            }) };
          } else {
            fs.writeFileSync(path.join(root, 'kept.txt'), 'implemented\n');
            yield { type: 'message', text: '自称完成' };
          }
          yield { type: 'done', exitCode: 0, text: null, sessionId: null };
        })();
      },
    }),
  });
}

function loopWith(agent: ReturnType<typeof captureAgent>) {
  return createEvalOptimizeLoopService({
    implementer: agent,
    reviewer: {
      review: async (reviewInput) => ({
        reviewerId: reviewInput.reviewerId, decision: 'rework' as const, summary: '验证缺失，必须返修',
        differences: [], usage: { outputEvents: 0 },
      }),
    },
    verifier: { run: async () => [] },
    diffReader: {
      capture: async (diffInput) => ({
        baseCommit: diffInput.baseCommit, headCommit: '0'.repeat(40), patch: '', truncated: false,
        changes: { files: [], untracked: [] },
      }),
    },
  });
}

function httpApp(tasks: TaskResultService, loops: ReturnType<typeof loopWith>, hydrator?: ReturnType<typeof hydrationFixtures>['hydrator']) {
  const app = express();
  app.use(express.json());
  app.use('/api/tasks', createTaskResultRoutes(tasks, loops, hydrator ?? null));
  return http.createServer(app);
}

async function listen(server: http.Server): Promise<string> {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as { port: number };
  return `http://127.0.0.1:${address.port}`;
}

async function close(server: http.Server): Promise<void> {
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
}

test('task_209 R2：HTTP 服务端水合 —— 调用方伪造/空摘要被忽略，真实 MissionView 与结果信封事实进 state 与实现者 prompt', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-eval-api-hydrate-'));
  const prompts: string[] = [];
  const agent = captureAgent(root, prompts);
  const { hydrator } = hydrationFixtures();
  const loops = loopWith(agent);
  const tasks: TaskResultService = {
    get: async (taskId) => result(taskId),
    list: async () => ({ tasks: [], nextCursor: null }),
    wait: async () => null,
  };
  const server = httpApp(tasks, loops, hydrator);
  const origin = await listen(server);
  const base = `${origin}/api/tasks/task_hydrate`;
  const startBody = (workerContext: unknown): string => JSON.stringify({
    prompt: '实现本子任务合同', implementerId: 'worker', reviewerId: 'reviewer',
    workspace: { cwd: root, branch: 'stratix/hydrate', baseCommit: 'b'.repeat(40) },
    verificationCommands: ['true'], maxAttempts: 1,
    ...(workerContext === undefined ? {} : { workerContext }),
  });
  try {
    const good = await fetch(`${base}/evaluation`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: startBody({
        projectGoal: 'CALLER-GOAL 项目目标由调用方提供',
        // 伪造摘要 + 空 title/contractSummary：生产合同只信 id，摘要事实必须由服务端水合。
        parentTask: { taskId: 'mission-parent', title: 'FAKE-PARENT-TITLE', contractSummary: '' },
        completedSiblings: [
          { taskId: 'sib-ok', title: '', deliverySummary: 'FAKE-SIB-DELIVERY' },
          { taskId: 'sib-ok', deliverySummary: '重复 id 应被去重' },
        ],
      }),
    });
    expect(good.status).toBe(200);
    const started = await good.json() as { data: {
      status: string;
      workerContext: {
        projectGoal?: string;
        parentTask?: { taskId: string; title: string; contractSummary: string };
        completedSiblings?: Array<{ taskId: string; title: string; deliverySummary: string }>;
      } | null;
    } };
    expect(started.data.status).toBe('needs_human');
    const context = started.data.workerContext!;
    // 调用方伪造值一律不进 state —— 摘要事实只来自服务端水合。
    expect(JSON.stringify(started.data)).not.toContain('FAKE-PARENT-TITLE');
    expect(JSON.stringify(started.data)).not.toContain('FAKE-SIB-DELIVERY');
    expect(JSON.stringify(started.data)).not.toContain('重复 id 应被去重');
    // 父任务：真实 MissionView title + MissionBrief 四段。
    expect(context.parentTask).toMatchObject({ taskId: 'mission-parent', title: 'REAL-PARENT-TITLE 真实父任务标题' });
    expect(context.parentTask?.contractSummary).toContain('REAL-REQUIREMENTS 真实需求段');
    expect(context.parentTask?.contractSummary).toContain('REAL-ACCEPTANCE 真实验收段');
    expect(context.parentTask?.contractSummary).toContain('REAL-DELIVERABLES 真实交付段');
    expect(context.parentTask?.contractSummary).toContain('REAL-CONSTRAINTS 真实约束段');
    // 兄弟：真实 completed 信封的结构化交付事实；重复 id 去重。
    expect(context.completedSiblings).toHaveLength(1);
    const sibling = context.completedSiblings![0]!;
    expect(sibling.taskId).toBe('sib-ok');
    expect(sibling.title).toBe('真实兄弟合同标题');
    expect(sibling.deliverySummary).toContain('status=completed');
    expect(sibling.deliverySummary).toContain('src/real-sibling.ts (+10/-2)');
    expect(sibling.deliverySummary).toContain('scripts/real-new.ts');
    expect(sibling.deliverySummary).toContain('npm run real-test');
    expect(sibling.deliverySummary).toContain('exit=0');
    expect(context.projectGoal).toBe('CALLER-GOAL 项目目标由调用方提供');
    // 实现 prompt：真实水合事实渲染进分层上下文；伪造值不出现；只读展开口带真实 id。
    const implementerPrompt = prompts.find((prompt) => !prompt.includes('你是独立复核者'))!;
    expect(implementerPrompt).toContain('REAL-PARENT-TITLE');
    expect(implementerPrompt).toContain('REAL-REQUIREMENTS');
    expect(implementerPrompt).toContain('status=completed');
    expect(implementerPrompt).toContain('src/real-sibling.ts');
    expect(implementerPrompt).not.toContain('FAKE-PARENT-TITLE');
    expect(implementerPrompt).not.toContain('FAKE-SIB-DELIVERY');
    expect(implementerPrompt).toContain('"mission_id":"mission-parent"');
    expect(implementerPrompt).toContain('"task_id":"sib-ok"');
    expect(implementerPrompt).toContain('"task_id":"task_hydrate"');
    const implementCalls = prompts.filter((prompt) => !prompt.includes('你是独立复核者')).length;

    // 父 mission 缺失 → 400 显式拒绝，实现器不启动。
    const missingParent = await fetch(`${base}/evaluation`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: startBody({ parentTask: { taskId: 'mission-missing', title: 'FAKE-PARENT-TITLE', contractSummary: 'FAKE-CONTRACT' } }),
    });
    expect(missingParent.status).toBe(400);
    expect(await missingParent.json() as { success: boolean; error: string }).toMatchObject({
      success: false, error: expect.stringContaining('父任务 mission 不存在：mission-missing'),
    });

    // 兄弟缺失 → 400。
    const missingSibling = await fetch(`${base}/evaluation`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: startBody({ completedSiblings: [{ taskId: 'sib-missing', deliverySummary: 'FAKE-SIB-DELIVERY' }] }),
    });
    expect(missingSibling.status).toBe(400);
    expect(await missingSibling.json() as { success: boolean; error: string }).toMatchObject({
      success: false, error: expect.stringContaining('任务结果不存在：sib-missing'),
    });

    // 兄弟 running → 400（只有真实 completed 可进入上下文）。
    const runningSibling = await fetch(`${base}/evaluation`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: startBody({ completedSiblings: [{ taskId: 'sib-running' }] }),
    });
    expect(runningSibling.status).toBe(400);
    expect(await runningSibling.json() as { success: boolean; error: string }).toMatchObject({
      success: false, error: expect.stringContaining('未完成（status=running）：sib-running'),
    });

    // 兄弟 id 超请求上限 → 400（防无限 IO）。
    const tooMany = await fetch(`${base}/evaluation`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: startBody({ completedSiblings: Array.from({ length: 21 }, () => ({ taskId: 'sib-ok' })) }),
    });
    expect(tooMany.status).toBe(400);
    expect(await tooMany.json() as { success: boolean }).toMatchObject({ success: false });

    // 坏形状（R1 合同保留）：completedSiblings 非数组 → 400。
    const badShape = await fetch(`${base}/evaluation`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: startBody({ completedSiblings: 'not-an-array' }),
    });
    expect(badShape.status).toBe(400);
    expect(await badShape.json() as { success: boolean }).toMatchObject({ success: false });

    // 以上 400 全部发生在 start 之前：实现器一次都没有再启动。
    expect(prompts.filter((prompt) => !prompt.includes('你是独立复核者'))).toHaveLength(implementCalls);
    console.log(`[task_209 R2 acceptance] hydration=state+prompt real facts; rejections=parent-missing/sibling-missing/sibling-running/too-many/bad-shape all 400 before start`);
  } finally {
    await close(server);
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('task_209 R2：未接水合口时带 workerContext 的调用 503；不带 workerContext 的旧调用照常启动', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-eval-api-nohydrator-'));
  const prompts: string[] = [];
  const agent = captureAgent(root, prompts);
  const loops = loopWith(agent);
  const tasks: TaskResultService = {
    get: async (taskId) => result(taskId),
    list: async () => ({ tasks: [], nextCursor: null }),
    wait: async () => null,
  };
  const server = httpApp(tasks, loops);
  const origin = await listen(server);
  const base = `${origin}/api/tasks/task_no_hydrator`;
  const body = (workerContext: unknown): string => JSON.stringify({
    prompt: '实现本子任务合同', implementerId: 'worker', reviewerId: 'reviewer',
    workspace: { cwd: root, branch: 'stratix/no_hydrator', baseCommit: 'c'.repeat(40) },
    verificationCommands: ['true'], maxAttempts: 1,
    ...(workerContext === undefined ? {} : { workerContext }),
  });
  try {
    // 带 workerContext 但路由未接水合口：显式 503，不静默丢上下文照跑。
    const withContext = await fetch(`${base}/evaluation`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: body({ projectGoal: 'ONLY-GOAL' }),
    });
    expect(withContext.status).toBe(503);
    expect(await withContext.json() as { success: boolean; error: string }).toMatchObject({
      success: false, error: 'worker context hydrator not attached',
    });
    // 旧调用（不传 workerContext）保持兼容：正常启动真实循环。
    const legacy = await fetch(`${base}/evaluation`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: body(undefined),
    });
    expect(legacy.status).toBe(200);
    const started = await legacy.json() as { data: { status: string; workerContext?: unknown } };
    expect(started.data.status).toBe('needs_human');
    expect(started.data.workerContext ?? null).toBeNull();
    expect(prompts.filter((prompt) => !prompt.includes('你是独立复核者'))).toHaveLength(1);
    console.log(`[task_209 R2 acceptance] no-hydrator workerContext=503, legacy start=needs_human`);
  } finally {
    await close(server);
    fs.rmSync(root, { recursive: true, force: true });
  }
});

/**
 * task_250：重启中断的自循环在 HTTP 面上**不再显示为 running**，
 *   并且只能由当前活跃副驾显式结算；不可证明的实施边界不许盲目重放。
 */
test('task_250：中断待确认的自循环经 HTTP 结算，continue 被边界守卫拒绝、abort 由活跃副驾收尾', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-eval-api-reconcile-'));
  const calls = { implementer: 0, reviewer: 0, verifier: 0, diffReader: 0, confirmer: 0 };
  const persisted = {
    version: 1,
    loopId: 'eval_task250_api',
    taskId: 'task_250_api',
    instanceId: 'wsp_api',
    workerContext: null,
    prompt: '实现本子任务合同',
    implementerId: 'worker',
    reviewerId: 'reviewer',
    workspace: { cwd: root, branch: 'stratix/api-reconcile', baseCommit: 'd'.repeat(40) },
    verificationCommands: ['true'],
    status: 'running',
    currentAttempt: 1,
    maxAttempts: 3,
    createdAt: 1_000,
    updatedAt: 1_000,
    endedAt: null,
    budget: {
      timeoutMs: 600_000, deadlineAt: 601_000, maxOutputEvents: 100, usedOutputEvents: 7,
      maxCostUnits: 50, usedCostUnits: 3,
    },
    attempts: [{
      attempt: 1, status: 'running', startedAt: 1_000, endedAt: null,
      implementation: null, verification: [], diff: null, review: null,
      failureReason: null, reworkPrompt: null,
    }],
    humanAction: null,
    driverAction: null,
    confirmations: [],
    audit: [{ at: 1_000, type: 'loop_started', attempt: null, summary: 'worker=worker' }],
  };
  const loops = createEvalOptimizeLoopService({
    implementer: {
      async run() {
        calls.implementer += 1;
        return { summary: '不应被调用', claimedCompleted: true, usage: { outputEvents: 0 } };
      },
    },
    reviewer: {
      async review(reviewInput) {
        calls.reviewer += 1;
        return {
          reviewerId: reviewInput.reviewerId, decision: 'pass' as const, summary: '不应被调用',
          differences: [], usage: { outputEvents: 0 },
        };
      },
    },
    verifier: {
      async run() {
        calls.verifier += 1;
        return [];
      },
    },
    diffReader: {
      async capture(diffInput) {
        calls.diffReader += 1;
        return {
          baseCommit: diffInput.baseCommit, headCommit: '0'.repeat(40), patch: '', truncated: false,
          changes: { files: [], untracked: [] },
        };
      },
    },
    driverConfirmer: {
      async confirm(confirmInput) {
        calls.confirmer += 1;
        return { driverId: confirmInput.driverId, decision: 'approve_merge' as const, summary: '不应被调用' };
      },
    },
    getActiveDriver: () => 'ui-copilot',
    store: createMemoryEvalOptimizeLoopStore([persisted as unknown as EvalOptimizeLoopState]),
    now: () => 2_000,
  });

  // 启动对账：进程重启后立刻落成中断待确认态（零业务副作用）。
  const entries = loops.reconcileInterrupted();
  expect(entries).toHaveLength(1);
  expect(calls).toEqual({ implementer: 0, reviewer: 0, verifier: 0, diffReader: 0, confirmer: 0 });
  const reconciled = loops.get('eval_task250_api')!;
  expect(reconciled.status).not.toBe('running');
  expect(reconciled.status).toBe('needs_driver');
  expect(reconciled.driverAction?.interruption?.phase).toBe('implementation');

  const tasks: TaskResultService = {
    get: async (taskId) => result(taskId),
    list: async () => ({ tasks: [], nextCursor: null }),
    wait: async () => null,
  };
  const app = express();
  app.use(express.json());
  app.use('/api/tasks', createTaskResultRoutes(tasks, loops));
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as { port: number };
  const base = `http://127.0.0.1:${address.port}/api/tasks/task_250_api`;
  try {
    // 实施在途且边界不可证明 ⇒ continue 被拒（HTTP 400，可读原因）。
    const continued = await fetch(`${base}/evaluation/confirmation`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ driverId: 'ui-copilot', decision: 'continue', summary: '直接继续' }),
    });
    expect(continued.status).toBe(400);
    expect(await continued.json() as { success: boolean; error: string }).toMatchObject({
      success: false, error: expect.stringContaining('禁止盲目重放'),
    });
    expect(calls.implementer).toBe(0);

    // 当前活跃副驾可以显式收尾（abort）：中断项只结算给活跃 driver。
    const aborted = await fetch(`${base}/evaluation/confirmation`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ driverId: 'ui-copilot', decision: 'abort', summary: '重启打断，停止并保留现场' }),
    });
    expect(aborted.status).toBe(200);
    const body = await aborted.json() as { success: boolean; data: { status: string; confirmations: unknown[] } };
    expect(body.data.status).toBe('halted');
    expect(body.data.confirmations).toHaveLength(1);
    expect(calls.implementer).toBe(0);
    console.log(`[task_250 acceptance] HTTP reconcile ⇒ needs_driver；continue=400 拒绝盲重放；abort=${body.data.status}`);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    fs.rmSync(root, { recursive: true, force: true });
  }
});

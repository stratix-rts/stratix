/**
 * 端到端：**补授权受理联动墙钟续期**（@since task_1798167182871_1 · mission_1798081877280_37 R1）。
 *
 * 事故（task_1798078110915_12）：11:05:15 父会话 steer 补授权受理（只改合同、不刷新墙钟）
 *   ⇒ 11:08:31 墙钟到点杀进程（扩域后只剩 3.5 分钟）⇒ 「批了也做不完」。
 *
 * 本文件钉的是**验收单①**（端到端那一半）：
 *   - 真执行环 + 真补授权受理面（同一个 store 实例 ⇒ 登记处认得到人）⇒ 补授权受理后
 *     running 任务的墙钟**真续上**：合同 timeoutMs 累加、绝对到期时刻后移、
 *     且**旧墙钟到点时在飞轮次不被杀**（没续期的话 runtime 那时早就 terminate('timeout') 了）；
 *   - 续期失败（不在 running / 本进程没有续期执行环）**不阻断授权受理**，审计行如实留痕。
 *
 * 权威实现：app 层 task-service 的 `renewTaskTimeoutAfterPathAuthorization`
 *   （续期量口径唯一事实源，内部走既有 `extendTaskTimeout`）。
 */

import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

import type { TaskDeliveryContract } from '@stratix-rts/task-engine';

import { resetBus } from '../../../core/bus';
import { createStore, type CoreStore } from '../../../core/store';
import { createTaskManager } from '../../../core/task';
import type { CharacterTask } from '../../../core/types';
import { createTaskService } from '../../../app/services/task-service';
import { createClaudeAdapter } from '../../../app/services/cli-transport/adapters/claude';
import { createCliTransport } from '../../../app/services/cli-transport/runtime';
import { createFakeProcessFactory } from '../../../app/__tests__/helpers/fake-process';
import { createTaskPathAuthorizationService } from '../task-path-authorization';

const CHARACTER_ID = 'ch-kimi';
const DRIVER = 'external:mcp';

function git(cwd: string, args: readonly string[]): string {
  return execFileSync('git', [...args], { cwd, encoding: 'utf8' }).trim();
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(predicate: () => boolean, timeoutMs = 8000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('waitFor 超时');
    await delay(10);
  }
}

interface Harness {
  readonly dataDir: string;
  readonly store: CoreStore;
  readonly service: ReturnType<typeof createTaskService>;
  readonly fake: ReturnType<typeof createFakeProcessFactory>;
  readonly taskById: (taskId: string) => CharacterTask | undefined;
  readonly stop: () => void;
}

/**
 * 起一套「真执行环 + 真工作区 + 真登记处」：
 *   - 真执行环（假 transport）：墙钟、在飞轮次、activeRuns 续期句柄都是真的；
 *   - 真 git 工作区 + 登记处条目：补授权受理面要读它；
 *   - 任务跑起来后把交付合同挂到任务上（补授权受理的前提之一）。
 */
async function makeHarness(timeoutMs: number): Promise<Harness> {
  resetBus();
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-auth-renew-'));
  const workspace = path.join(dataDir, 'worktree');
  fs.mkdirSync(workspace, { recursive: true });
  git(workspace, ['init', '-b', 'main']);
  git(workspace, ['config', 'user.email', 'stratix@example.invalid']);
  git(workspace, ['config', 'user.name', 'Stratix Test']);
  fs.writeFileSync(path.join(workspace, 'README.md'), 'base\n');
  git(workspace, ['add', 'README.md']);
  git(workspace, ['commit', '-m', 'base']);
  const baseCommit = git(workspace, ['rev-parse', 'HEAD']);

  const contract: TaskDeliveryContract = {
    allowedPaths: ['src/app/services'],
    forbiddenPaths: [],
    verificationCommands: ['node -e "process.exit(0)"'],
  };

  const fake = createFakeProcessFactory({ autoClose: false, pid: 424273 });
  const transport = createCliTransport(createClaudeAdapter(), { factory: fake.factory });
  const store = createStore();
  store.setState((state) => ({
    ...state,
    characters: [{
      id: CHARACTER_ID,
      name: '补授权续期核算员',
      persona: '验证补授权受理后墙钟真续上。',
      level: 1,
      experience: 0,
      agentKind: 'claude-code',
      skinId: null,
      externalSessionId: null,
    }],
    detectedAgents: [
      { kind: 'claude-code', tier: 'T1', installed: true, status: 'installed', version: null, path: null },
    ],
    units: [],
  }));
  const manager = createTaskManager({ store });
  const service = createTaskService({
    getState: () => store.getState(),
    taskManager: manager,
    createTransport: () => transport,
    logger: () => { /* 静默 */ },
  });
  const stopLoop = service.start();

  const dispatched = manager.assignTask({
    characterId: CHARACTER_ID,
    prompt: '跑着，等补授权扩域',
    timeoutMs,
  });
  if (!dispatched) throw new Error('派发失败');
  const taskById = (taskId: string) => store.getState().tasks?.find((item) => item.id === taskId);
  await waitFor(() => taskById(dispatched.id)?.status === 'running');
  // 等 spawn 现场把续期句柄登记进 activeRuns（登记在 runtime 武装完成后递出）——
  //   否则受理早于登记 ⇒ 合同照改、在飞计时器不重排，验的就不是真链路了。
  await waitFor(() => fake.calls.length >= 1);
  await delay(200);

  // 交付合同挂到任务上（补授权受理的前提：task.workspace.delivery）。
  store.setState((state) => ({
    ...state,
    tasks: state.tasks?.map((item) => (item.id === dispatched.id
      ? {
        ...item,
        workspace: { baseRef: 'HEAD', branch: 'stratix/task_g2_authorize_renew', retain: true, delivery: contract },
      }
      : item)),
  }));

  const registryDirectory = path.join(dataDir, 'task-workspaces');
  fs.mkdirSync(registryDirectory, { recursive: true });
  fs.writeFileSync(path.join(registryDirectory, 'registry.json'), `${JSON.stringify({
    version: 1,
    tasks: [{
      taskId: dispatched.id,
      sourceRoot: workspace,
      directory: workspace,
      branch: 'stratix/task_g2_authorize_renew',
      baseRef: 'HEAD',
      baseCommit,
      retainRequested: true,
      state: 'retained',
      createdAt: '2026-12-25T00:00:00.000Z',
      headCommit: baseCommit,
      delivery: contract,
    }],
  }, null, 2)}\n`);

  return {
    dataDir,
    store,
    service,
    fake,
    taskById,
    stop: () => {
      stopLoop();
      resetBus();
    },
  };
}

function readAuthorizationAudit(dataDir: string, taskId: string) {
  const file = path.join(dataDir, 'task-artifacts', taskId, 'path-authorizations.jsonl');
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
}

describe('补授权受理联动墙钟续期（task_1798167182871_1）', () => {
  test('running 任务补授权后墙钟真续上：旧墙钟到点不被杀、合同累加、审计留痕', async () => {
    const timeoutMs = 4000;
    const h = await makeHarness(timeoutMs);
    const taskId = h.store.getState().tasks?.[0]?.id ?? '';
    try {
      expect(taskId).not.toBe('');
      const authorizer = createTaskPathAuthorizationService({
        dataDir: h.dataDir,
        store: h.store,
        persistTask: () => { /* 落库面本单不验（合同写由状态面断言） */ },
      });

      const outcome = await authorizer.authorize({
        taskId,
        allowedPaths: ['src/app/__tests__/helpers'],
        reason: 'SPEC 漏授权共享测试夹具',
        by: DRIVER,
      });

      expect(outcome.ok).toBe(true);
      if (!outcome.ok) throw new Error('应当受理');
      // —— 墙钟真续上：旧墙钟 + 一个完整合同预算（既有 timeout-ms 为下限）。
      expect(outcome.timeoutRenewal.status).toBe('extended');
      expect(outcome.timeoutRenewal.addedMs).toBe(timeoutMs);
      expect(outcome.timeoutRenewal.clamped).toBe(false);
      expect(outcome.timeoutRenewal.newDeadlineAt).toBe(
        (outcome.timeoutRenewal.oldDeadlineAt ?? 0) + timeoutMs,
      );
      // —— 验收口径：新墙钟 ≥ 受理时刻 + 既有 timeout-ms。
      expect(outcome.timeoutRenewal.newDeadlineAt ?? 0).toBeGreaterThanOrEqual(
        outcome.at + timeoutMs,
      );
      // —— 合同累加（墙钟账在任务面上）。
      expect(h.taskById(taskId)?.timeoutMs).toBe(timeoutMs * 2);

      // —— 在飞轮次真续期：旧墙钟到点后任务仍在跑、零 kill。
      const waitToPastOldDeadline = Math.max(0, (outcome.timeoutRenewal.oldDeadlineAt ?? Date.now()) - Date.now()) + 300;
      await delay(waitToPastOldDeadline);
      expect(h.taskById(taskId)?.status).toBe('running');
      expect(h.fake.kills).toEqual([]);

      // —— 审计留痕：补授权行带续期栏。
      const audit = readAuthorizationAudit(h.dataDir, taskId);
      expect(audit).toHaveLength(1);
      expect(audit[0]).toMatchObject({
        taskId,
        by: DRIVER,
        timeoutRenewal: {
          status: 'extended',
          addedMs: timeoutMs,
          requestedMs: timeoutMs,
          clamped: false,
        },
      });
    } finally {
      // 收尾：先让假进程退出（在飞轮次结束 ⇒ 墙钟计时器随轮次清掉），再停执行环。
      h.fake.close(0);
      h.stop();
      fs.rmSync(h.dataDir, { recursive: true, force: true });
    }
  });

  test('续期被拒（非 running 档）：**不阻断受理**，审计行如实留痕', async () => {
    const h = await makeHarness(4000);
    const taskId = h.store.getState().tasks?.[0]?.id ?? '';
    try {
      // —— 显式注入一个「不续」的替身端口（模拟任务已不在 running）：受理照常、墙钟账不动、留痕可读。
      const authorizer = createTaskPathAuthorizationService({
        dataDir: h.dataDir,
        store: h.store,
        persistTask: () => { /* 落库面本单不验 */ },
        extendTaskTimeout: async () => ({
          ok: false,
          taskId,
          code: 'not-running',
          taskStatus: 'running',
          message: '替身端口：拒绝续期',
        }),
      });
      const outcome = await authorizer.authorize({
        taskId,
        allowedPaths: ['src/app/__tests__/helpers'],
        reason: '补授权（续期被拒）',
        by: DRIVER,
      });
      expect(outcome.ok).toBe(true);
      if (!outcome.ok) throw new Error('应当受理');
      expect(outcome.timeoutRenewal).toMatchObject({ status: 'skipped', code: 'not-running' });
      // —— 合同确实补上了（受理不受续期失败影响）。
      expect(h.taskById(taskId)?.workspace?.delivery?.allowedPaths).toContain('src/app/__tests__/helpers');
      // —— 墙钟账没被动过（没有在飞轮次可续）。
      expect(h.taskById(taskId)?.timeoutMs).toBe(4000);
      const audit = readAuthorizationAudit(h.dataDir, taskId);
      expect(audit[0]).toMatchObject({ timeoutRenewal: { status: 'skipped', code: 'not-running' } });
    } finally {
      // 收尾：先让假进程退出（在飞轮次结束 ⇒ 墙钟计时器随轮次清掉），再停执行环。
      h.fake.close(0);
      h.stop();
      fs.rmSync(h.dataDir, { recursive: true, force: true });
    }
  });

  test('本进程没有续期执行环：受理照常，审计行记 no-port（如实说不知道）', async () => {
    const h = await makeHarness(4000);
    const taskId = h.store.getState().tasks?.[0]?.id ?? '';
    try {
      // —— 换一个**没有登记续期口**的 store（模拟「本进程没有执行环」）：
      //   任务快照照搬，但那个 store 上没有 app 层执行环自登记的端口 ⇒ 续期无从发生（如实 no-port）。
      const bareStore = createStore();
      bareStore.setState((state) => ({
        ...state,
        tasks: h.store.getState().tasks,
      }));
      const authorizer = createTaskPathAuthorizationService({
        dataDir: h.dataDir,
        store: bareStore,
        persistTask: () => { /* 落库面本单不验 */ },
      });
      const outcome = await authorizer.authorize({
        taskId,
        allowedPaths: ['src/app/__tests__/helpers'],
        reason: '补授权（本进程没有执行环）',
        by: DRIVER,
      });
      expect(outcome.ok).toBe(true);
      if (!outcome.ok) throw new Error('应当受理');
      expect(outcome.timeoutRenewal).toMatchObject({ status: 'skipped', code: 'no-port' });
      // —— 执行环那一侧的墙钟账没被动过。
      expect(h.taskById(taskId)?.timeoutMs).toBe(4000);
    } finally {
      // 收尾：先让假进程退出（在飞轮次结束 ⇒ 墙钟计时器随轮次清掉），再停执行环。
      h.fake.close(0);
      h.stop();
      fs.rmSync(h.dataDir, { recursive: true, force: true });
    }
  });
});

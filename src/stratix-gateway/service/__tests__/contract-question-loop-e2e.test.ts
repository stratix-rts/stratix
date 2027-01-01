/**
 * 文件职责：**worker 侧合同修订回路**的端到端用例（@since task_1797742123403_1 ·
 *   mission_1797734977554_72）—— 全链断言：
 *
 *   ① worker 在自己工作区落盘提问（合同漏列落点）；
 *   ② 派单泵下一拍拾取 ⇒ 任务记录挂上提问（pipeline.question + stage = needs_copilot）；
 *   ③ **父会话可见**：「需要你」投影里出现这条提问（kind = task_question，detail 带原文）；
 *   ④ 父会话裁决扩域（stratix_task_steer 的补授权通道：合同当场扩开 + 授权审计 + G2 复验）；
 *   ⑤ 泵下一拍把回执写回 worker（contract-answer.json，verdict = granted）；
 *   ⑥ **合同扩域生效**：worker 按扩域后的合同写盘，写范围审计不再判越界。
 *
 * 输入：真的临时目录（工作区登记册 / 提问文件 / 回执 / 授权审计都真落盘）+ 真的 store +
 *   真的派单泵 + 真的补授权服务 + 真的「需要你」投影。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. mock 扩域 —— 扩域那一段（合同 + 登记册 + 授权审计）必须是真的，否则第 ⑥ 步是空话；
 *   2. 只测一段 —— 本单要的就是「全链」：任何一段断掉，这条回路对 worker 就是死信。
 *
 * 本用例走**派单式**任务那条路（CC / DSH / minimax 通道现在真正走的那条）：没有认领 / 持有概念。
 */

import fs from 'fs';
import path from 'path';

import { auditTaskWriteScope, type TaskDeliveryContract } from '@stratix-rts/task-engine';

import type { SpawnOptions, TransportEvent } from '../../../app/services/cli-transport/transport';
import { createDispatchPumpService } from '../../../app/services/dispatch-pump-service';
import {
  contractAnswerPath,
  contractQuestionArchivePath,
  contractQuestionPath,
} from '../../../app/services/dispatch-contract-question';
import type { SqliteDatabaseLike } from '../../../app/services/persistence/game-save-dao';
import { ensureCharacterTasksTable } from '../../../app/services/persistence/task-record-dao';
import { createTaskDriverService } from '../../../app/services/task-driver';
import { createNodeTaskResultService } from '../../../app/services/task-result-node';
import { createTaskService, type TaskService } from '../../../app/services/task-service';
import { buildNeedsYouSummary } from '../../../core/needs-you';
import { createStore } from '../../../core/store';
import { createTaskManager } from '../../../core/task';
import { DEFAULT_INSTANCE_ID, type CharacterTask } from '../../../core/types';
import { destroyDatabase, getDatabase, initializeDatabase } from '../../../stratix-database';
import { createCoreMcpHost } from '../../mcp/context';
import { taskSteerTool } from '../../mcp/tools/task';

import { createTaskPathAuthorizationService } from '../task-path-authorization';

const TASK_ID = 'task_contract_e2e';
const DRIVER = 'external:mcp';
const T0 = 1_765_500_000_000;

interface Rig {
  readonly dataDir: string;
  readonly workspace: string;
  readonly store: ReturnType<typeof createStore>;
  readonly pump: ReturnType<typeof createDispatchPumpService>;
  readonly makePump: () => ReturnType<typeof createDispatchPumpService>;
  readonly authorize: ReturnType<typeof createTaskPathAuthorizationService>['authorize'];
  readonly persisted: CharacterTask[];
  readonly taskService?: TaskService;
  readonly stopTaskService?: () => void;
  readonly finishActiveRun?: () => void;
}

function contract(allowedPaths: string[]): TaskDeliveryContract {
  return {
    allowedPaths,
    forbiddenPaths: [],
    verificationCommands: ['node -e "process.exit(0)"'],
  };
}

function makeRig(options: { readonly activeRun?: boolean } = {}): Rig {
  const dataDir = fs.mkdtempSync(path.join('/tmp', 'stratix-contract-e2e-'));
  const workspace = path.join(dataDir, 'task-workspaces', TASK_ID, 'worktree');
  fs.mkdirSync(workspace, { recursive: true });

  const delivery = contract(['src/a']);
  const task: CharacterTask = {
    id: TASK_ID,
    characterId: 'ch_kimi',
    prompt: '# 实现 HUD\n\n合同只列了 src/a，但 HUD 落点在 src/hud。',
    status: 'running',
    createdAt: T0,
    startedAt: T0,
    endedAt: null,
    output: '',
    source: 'push',
    pipeline: { stage: 'implementing', attempts: 1 },
    workspace: { baseRef: 'origin/master', branch: `stratix/${TASK_ID}`, delivery },
  };
  const store = createStore({
    tasks: options.activeRun ? [] : [task],
    characters: [{
      id: 'ch_kimi',
      name: 'Kimi',
      persona: 'Kimi',
      level: 1,
      experience: 0,
      agentKind: 'kimi',
    }],
    detectedAgents: [{
      kind: 'kimi',
      tier: 'T1',
      installed: true,
      status: 'installed',
      version: '1.0.0',
      path: '/usr/local/bin/kimi',
    }],
    units: [{
      id: 'unit_kimi',
      name: 'Kimi',
      status: 'idle',
      missionId: null,
      power: 0,
      characterId: 'ch_kimi',
      online: true,
    }],
  });

  // 工作区登记册（派单泵按它找提问文件；补授权服务按它改合同）。
  const registryDirectory = path.join(dataDir, 'task-workspaces');
  fs.mkdirSync(registryDirectory, { recursive: true });
  fs.writeFileSync(
    path.join(registryDirectory, 'registry.json'),
    `${JSON.stringify({
      version: 1,
      tasks: [{
        taskId: TASK_ID,
        sourceRoot: workspace,
        directory: workspace,
        branch: `stratix/${TASK_ID}`,
        baseRef: 'origin/master',
        baseCommit: 'abc123',
        retainRequested: true,
        state: 'active',
        createdAt: '2026-12-20T00:00:00.000Z',
        delivery,
      }],
    }, null, 2)}\n`,
    'utf8',
  );

  const persisted: CharacterTask[] = [];
  const authorization = createTaskPathAuthorizationService({
    dataDir,
    store,
    persistTask: (snapshot) => persisted.push(snapshot),
    now: () => T0,
  });

  let taskService: TaskService | undefined;
  let stopTaskService: (() => void) | undefined;
  let finishActiveRun: (() => void) | undefined;
  if (options.activeRun) {
    const manager = createTaskManager({
      store,
      now: () => T0,
      createId: () => TASK_ID,
    });
    let round = 0;
    let releaseRound: (() => void) | undefined;
    finishActiveRun = () => releaseRound?.();
    taskService = createTaskService({
      getState: () => store.getState(),
      taskManager: manager,
      now: () => T0,
      cwdProvider: () => workspace,
      workspaceLifecycle: {
        prepare: async () => ({
          cwd: workspace,
          branch: `stratix/${TASK_ID}`,
          baseCommit: 'abc123',
          executionEnvironment: {},
          reviewDelivery: async () => null,
          settle: async () => ({
            directory: workspace,
            branch: `stratix/${TASK_ID}`,
            headCommit: 'abc123',
            retained: true,
            artifactDirectory: path.join(dataDir, 'task-artifacts', TASK_ID),
          }),
        }),
        restore: async () => null,
      },
      createTransport: () => ({
        spawn: (_prompt: string, spawnOptions?: SpawnOptions): AsyncIterable<TransportEvent> => ({
          async *[Symbol.asyncIterator](): AsyncIterator<TransportEvent> {
            round += 1;
            yield { type: 'message', text: round === 1 ? '等待合同提问' : '追加指令已收到' };
            const signal = spawnOptions?.signal;
            if (!signal) return;
            let aborted = false;
            await new Promise<void>((resolve) => {
              releaseRound = resolve;
              if (signal.aborted) {
                aborted = true;
                resolve();
                return;
              }
              signal.addEventListener('abort', () => {
                aborted = true;
                resolve();
              }, { once: true });
            });
            if (aborted) {
              yield { type: 'error', message: '调用被取消，已终止进程', code: 'aborted' };
            } else {
              yield { type: 'done', exitCode: 0, text: '追加指令执行完成', sessionId: null };
            }
          },
        }),
      }),
    });
    stopTaskService = taskService.start();
    const assigned = manager.assignTask({
      characterId: 'ch_kimi',
      prompt: task.prompt,
      driver: DRIVER,
      workspace: task.workspace,
    });
    if (!assigned) throw new Error('夹具前置不成立：真实执行环任务未入队');
  }

  const makePump = (): ReturnType<typeof createDispatchPumpService> => createDispatchPumpService({
    dataDir,
    holderId: 'pump-e2e',
    now: () => T0,
    logger: () => {},
    warn: () => {},
    env: { STRATIX_DISPATCH_WAKE: '0' },
    ports: {
      getState: () => store.getState(),
      issueWakeTicket: () => {
        throw new Error('夹具前置不成立：本用例不该签票');
      },
      readPolicy: () => ({ pools: {}, priority: { default: [], byKind: {} } }) as never,
      readRegistry: () => [],
      // 派单式任务没有认领 ⇒ 提问直接挂 pipeline（与组合根同一份接线口径）。
      patchTaskPipeline: (taskId, pipeline) => {
        store.setState((state) => ({
          ...state,
          tasks: state.tasks?.map((item) => (item.id === taskId ? { ...item, pipeline } : item)),
        }));
        const updated = store.getState().tasks?.find((item) => item.id === taskId);
        if (updated !== undefined) persisted.push(updated);
      },
    },
  });
  const pump = makePump();

  return {
    dataDir,
    workspace,
    store,
    pump,
    makePump,
    authorize: authorization.authorize,
    persisted,
    ...(taskService ? { taskService } : {}),
    ...(stopTaskService ? { stopTaskService } : {}),
    ...(finishActiveRun ? { finishActiveRun } : {}),
  };
}

function writeQuestion(workspace: string, patch: Record<string, unknown> = {}): void {
  const target = contractQuestionPath(workspace);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(
    target,
    JSON.stringify({
      task_id: TASK_ID,
      question: '落点 src/hud 不在合同的 allowedPaths 里，能扩域吗？',
      blocking: true,
      assumption: '若不扩域就只改 src/a',
      requested_paths: ['src/hud'],
      ...patch,
    }),
    'utf8',
  );
}

async function flush(times = 24): Promise<void> {
  for (let i = 0; i < times; i += 1) await Promise.resolve();
}

async function cleanupRig(rig: Rig): Promise<void> {
  rig.stopTaskService?.();
  await flush();
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  await flush();
  destroyDatabase();
  fs.rmSync(rig.dataDir, { recursive: true, force: true });
}

describe('合同修订回路（端到端：worker 提问 → 父会话可见 → 裁决扩域 → 回执回传）', () => {
  let rig: Rig;

  beforeEach(() => {
    rig = makeRig();
  });

  afterEach(async () => {
    await cleanupRig(rig);
  });

  it('全链走通：提问进任务记录 →「需要你」看得见 → 裁决扩域 → 回执回传 → 写盘不再越界', async () => {
    // ① worker 落盘提问（合同漏列落点）。
    writeQuestion(rig.workspace);

    // ② 派单泵一拍：拾取并抬升（任务记录挂上提问）。
    await rig.pump.tick(T0);
    const asked = rig.store.getState().tasks?.find((item) => item.id === TASK_ID);
    expect(asked).toMatchObject({
      status: 'running',
      pipeline: {
        stage: 'needs_copilot',
        question: {
          text: '落点 src/hud 不在合同的 allowedPaths 里，能扩域吗？',
          assumption: '若不扩域就只改 src/a',
        },
      },
    });

    // ③ 父会话可见：「需要你」投影里出现这条提问（kind = task_question）。
    const summary = buildNeedsYouSummary({
      now: T0 + 1_000,
      tasks: [
        {
          id: TASK_ID,
          status: asked?.status ?? 'running',
          title: '实现 HUD',
          pipeline: asked?.pipeline ?? null,
        },
      ],
    });
    const item = summary.items.find((entry) => entry.id === `task_question:${TASK_ID}`);
    expect(item).toBeDefined();
    expect(item?.kind).toBe('task_question');
    expect(item?.detail).toContain('落点 src/hud 不在合同的 allowedPaths 里');

    // ④ 父会话裁决扩域（stratix_task_steer 的补授权模式走的就是这一口）。
    const ruling = await rig.authorize({
      taskId: TASK_ID,
      allowedPaths: ['src/hud'],
      reason: 'SPEC 漏列 HUD 落点',
      by: DRIVER,
    });
    expect(ruling).toMatchObject({ ok: true, addedPaths: ['src/hud'] });
    expect(
      rig.store.getState().tasks?.find((item) => item.id === TASK_ID)?.workspace?.delivery?.allowedPaths,
    ).toEqual(['src/a', 'src/hud']);

    // ⑤ 泵下一拍把回执写回 worker。
    await rig.pump.tick(T0 + 10_000);
    const answer = JSON.parse(fs.readFileSync(contractAnswerPath(rig.workspace), 'utf8')) as Record<string, unknown>;
    expect(answer).toMatchObject({
      task_id: TASK_ID,
      verdict: 'granted',
      granted_paths: ['src/hud'],
      missing_paths: [],
    });
    expect(fs.existsSync(contractQuestionPath(rig.workspace))).toBe(false);

    // ⑥ 合同扩域生效：worker 按扩域后的合同写 src/hud ⇒ 写范围审计不再判越界。
    const expanded = rig.store.getState().tasks?.find((item) => item.id === TASK_ID)?.workspace?.delivery;
    expect(expanded).toBeDefined();
    expect(
      auditTaskWriteScope(['src/hud/HUD.tsx'], {
        allowedPaths: expanded?.allowedPaths ?? [],
        forbiddenPaths: expanded?.forbiddenPaths ?? [],
      }),
    ).toMatchObject({ status: 'passed', violations: [] });
    // 对照：扩域之前那个落点确实是越界的（否则这条用例证明不了任何事）。
    expect(
      auditTaskWriteScope(['src/hud/HUD.tsx'], { allowedPaths: ['src/a'], forbiddenPaths: [] }),
    ).toMatchObject({ status: 'failed' });
  });

  it('授权留痕：父会话扩域那一笔进 path-authorizations.jsonl（事后查得到谁批的）', async () => {
    await rig.authorize({
      taskId: TASK_ID,
      allowedPaths: ['src/hud'],
      reason: 'SPEC 漏列 HUD 落点',
      by: DRIVER,
    });
    const audit = path.join(rig.dataDir, 'task-artifacts', TASK_ID, 'path-authorizations.jsonl');
    const lines = fs.readFileSync(audit, 'utf8').trim().split('\n');
    expect(JSON.parse(lines[0]!)).toMatchObject({
      taskId: TASK_ID,
      by: DRIVER,
      reason: 'SPEC 漏列 HUD 落点',
      addedPaths: ['src/hud'],
    });
  });

  it('非法提问重复轮询只有有界拒收，不造 granted 裁决，也不重复抬升', async () => {
    writeQuestion(rig.workspace, {
      question: '这条提问的路径不合法',
      requested_paths: ['../outside'],
    });

    for (let i = 0; i < 10; i += 1) await rig.pump.tick(T0 + i * 10_000);

    const answerPath = contractAnswerPath(rig.workspace);
    const answer = JSON.parse(fs.readFileSync(answerPath, 'utf8')) as Record<string, unknown>;
    expect(answer).toMatchObject({
      task_id: TASK_ID,
      verdict: 'rejected',
      rejection: { code: 'paths_invalid', strikes: 9, escalated: true },
    });
    expect(answer).not.toHaveProperty('granted_paths');
    expect(answer).not.toHaveProperty('missing_paths');
    expect(fs.existsSync(contractQuestionPath(rig.workspace))).toBe(true);
    expect(fs.existsSync(contractQuestionArchivePath(rig.workspace))).toBe(false);
    expect(rig.persisted).toHaveLength(0);

    const audit = path.join(rig.dataDir, 'task-artifacts', TASK_ID, 'contract-questions.jsonl');
    expect(fs.readFileSync(audit, 'utf8').trim().split('\n')).toHaveLength(3);
  });
});


describe('空路径阻塞提问（普通 instruction 裁决 → 回执与结果信封同步收口）', () => {
  let rig: Rig;

  beforeEach(() => {
    rig = makeRig({ activeRun: true });
  });

  afterEach(async () => {
    await cleanupRig(rig);
  });

  it('未裁决不写；restart/delivered 后写 granted 空路径回执；重复拍与重启不重复写或归档', async () => {
    if (!rig.taskService) throw new Error('夹具前置不成立：真实任务服务未接线');
    await flush();
    expect(rig.store.getState().tasks?.find((item) => item.id === TASK_ID)?.status).toBe('running');

    await initializeDatabase({ dataDir: rig.dataDir });
    const db = getDatabase().getDatabase() as unknown as SqliteDatabaseLike;
    ensureCharacterTasksTable(db);
    const results = createNodeTaskResultService({ db, dataDir: rig.dataDir, store: rig.store });

    writeQuestion(rig.workspace, {
      question: '普通追加指令已经回答问题时，worker 是否还应等合同回执？',
      assumption: '不扩权，只按当前合同继续',
      requested_paths: [],
    });
    expect((await results.get(TASK_ID))?.pendingQuestions).toHaveLength(1);

    await rig.pump.tick(T0);
    expect(rig.store.getState().tasks?.find((item) => item.id === TASK_ID)?.pipeline).toMatchObject({
      stage: 'needs_copilot',
      question: { text: '普通追加指令已经回答问题时，worker 是否还应等合同回执？' },
    });
    expect(fs.existsSync(contractAnswerPath(rig.workspace))).toBe(false);
    expect((await results.get(TASK_ID))?.pendingQuestions).toHaveLength(1);

    await rig.pump.tick(T0 + 10_000);
    expect(fs.existsSync(contractAnswerPath(rig.workspace))).toBe(false);
    expect(rig.persisted).toHaveLength(1);

    const drivers = createTaskDriverService();
    drivers.claim(DEFAULT_INSTANCE_ID, DRIVER);
    const taskService = rig.taskService;
    const host = {
      ...createCoreMcpHost({ store: rig.store, drivers, defaultDriver: DRIVER }),
      steerTask: (taskId: string, instruction: string, by: string) =>
        taskService.steerTask(taskId, instruction, by),
      steerDeliveryOutcome: (taskId: string) => taskService.steerDeliveryOutcome(taskId),
    };
    const steered = await taskSteerTool.handler({
      task_id: TASK_ID,
      instruction: '是，普通 instruction 裁决后仍由泵写回执；不增加任何写路径。',
      by: DRIVER,
    }, host);
    expect(steered.structuredContent).toMatchObject({
      ok: true,
      data: { taskId: TASK_ID, mode: 'restart', deliveryOutcome: 'delivered' },
    });
    expect(rig.store.getState().tasks?.find((item) => item.id === TASK_ID)?.pipeline).toMatchObject({
      stage: 'implementing',
    });
    expect(rig.store.getState().tasks?.find((item) => item.id === TASK_ID)?.pipeline).not.toHaveProperty('question');
    expect(fs.existsSync(contractAnswerPath(rig.workspace))).toBe(false);

    await rig.pump.tick(T0 + 20_000);
    const answerPath = contractAnswerPath(rig.workspace);
    const answer = JSON.parse(fs.readFileSync(answerPath, 'utf8')) as Record<string, unknown>;
    expect(answer).toMatchObject({
      task_id: TASK_ID,
      verdict: 'granted',
      allowed_paths: ['src/a'],
      granted_paths: [],
      missing_paths: [],
    });
    expect(rig.store.getState().tasks?.find((item) => item.id === TASK_ID)?.workspace?.delivery?.allowedPaths)
      .toEqual(['src/a']);
    expect(fs.existsSync(contractQuestionPath(rig.workspace))).toBe(false);
    expect(fs.existsSync(contractQuestionArchivePath(rig.workspace))).toBe(true);
    expect((await results.get(TASK_ID))?.pendingQuestions).toEqual([]);

    const answerRaw = fs.readFileSync(answerPath, 'utf8');
    const answerMtime = fs.statSync(answerPath).mtimeMs;
    const archiveMtime = fs.statSync(contractQuestionArchivePath(rig.workspace)).mtimeMs;
    const persistedCount = rig.persisted.length;
    await rig.pump.tick(T0 + 30_000);
    const restarted = rig.makePump();
    await restarted.tick(T0 + 40_000);

    expect(fs.readFileSync(answerPath, 'utf8')).toBe(answerRaw);
    expect(fs.statSync(answerPath).mtimeMs).toBe(answerMtime);
    expect(fs.statSync(contractQuestionArchivePath(rig.workspace)).mtimeMs).toBe(archiveMtime);
    expect(rig.persisted).toHaveLength(persistedCount);
    expect(restarted.snapshot().events.filter((event) => event.type === 'task.contract_question_raised'))
      .toHaveLength(0);
    expect((await results.get(TASK_ID))?.pendingQuestions).toEqual([]);
    rig.finishActiveRun?.();
    await flush();
  }, 20_000);
});

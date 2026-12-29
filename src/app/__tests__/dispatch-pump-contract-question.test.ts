/**
 * 文件职责：调度泵的**合同修订回路**轮询步（dispatch-pump-service.ts 的 4.6 步）单测 ——
 *   提问拾取 → 抬升（拉取式走 worker 协议那条路 / 派单式走 pipeline 写口）→ 裁决后写回执 → 归档；
 *   以及权限面（串号 / 非法路径 / 抬升被拒 ⇒ 拒收并留痕）。
 * 时序面（@since task_1798521783946_102 · R5）：blocking 提问在父会话裁决前**不落任何回执**
 *   （①30 分钟不裁决不落 partial）→ steer 补授权后一拍落 granted（②）→ 显式拒绝落 rejected（③）
 *   → 非阻塞维持现状可 partial（④）。
 * 输入：真的临时目录（工作区登记册 + 提问文件 + 回执 + 审计都真落盘）+ 注入的端口与时钟。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. mock fs —— 登记册 / 提问文件 / 回执 / 审计的读写真落盘才验得出；
 *   2. 在这里测扩域本身 —— 那是 stratix_task_steer 的补授权通道（task-path-authorization.test.ts）；
 *      本单只验「泵看得见扩域结果 ⇒ 回执写给 worker」。
 *
 * @since task_1797742123403_1（mission_1797734977554_72）
 */

import fs from 'fs';
import path from 'path';

import { pipelineAfterQuestion, pipelineAfterSteerAnswer } from '@stratix-rts/task-engine';

import { defaultPolicy } from '../../core/dispatch-policy';
import type { DispatchPumpEvent } from '../../core/dispatch';
import type { CharacterTask } from '../../core/types';

import {
  MAX_CONTRACT_QUESTION_ATTEMPTS,
  createDispatchPumpService,
  type DispatchPumpService,
} from '../services/dispatch-pump-service';
import {
  contractAnswerPath,
  contractQuestionArchivePath,
  contractQuestionPath,
} from '../services/dispatch-contract-question';

const T0 = 5_000_000;
const TASK_ID = 'task_contract_pump';

interface AskCall {
  readonly taskId: string;
  readonly workerId: string;
  readonly claimEpoch: number;
  readonly question: string;
  readonly blocking: boolean;
  readonly assumption?: string;
}

interface Harness {
  readonly service: DispatchPumpService;
  readonly asks: AskCall[];
  readonly patches: {
    readonly taskId: string;
    readonly stage: string | undefined;
    readonly question: unknown;
  }[];
  readonly events: DispatchPumpEvent[];
  readonly warns: string[];
  readonly dataDir: string;
  readonly workspace: string;
  setAskOutcome: (outcome: { ok: true } | { ok: false; code: string; message: string }) => void;
}

function pullTask(id: string, patch: Partial<CharacterTask> = {}): CharacterTask {
  return {
    id,
    characterId: 'pool:unclaimed',
    prompt: `# 标题 ${id}\n\n正文`,
    status: 'running',
    createdAt: T0 - 1_000,
    startedAt: T0,
    endedAt: null,
    output: '',
    source: 'pull',
    pipeline: { stage: 'implementing', attempts: 1 },
    claim: { workerId: 'worker-a', epoch: 1, claimedAt: T0, leaseUntil: T0 + 900_000 },
    workspace: {
      baseRef: 'origin/master',
      delivery: { allowedPaths: ['src/a'], forbiddenPaths: [], verificationCommands: ['npm test'] },
    },
    ...patch,
  };
}

/** 派单式任务：没有认领 / 没有持有概念（CC / DSH / minimax 通道真正走的那条路）。 */
function pushTask(id: string, patch: Partial<CharacterTask> = {}): CharacterTask {
  const { claim: _claim, source: _source, ...rest } = pullTask(id, patch);
  return { ...rest, source: 'push' } as CharacterTask;
}

function writeRegistry(dataDir: string, entry: Record<string, unknown>): void {
  const directory = path.join(dataDir, 'task-workspaces');
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(
    path.join(directory, 'registry.json'),
    `${JSON.stringify({ version: 1, tasks: [entry] }, null, 2)}\n`,
    'utf8',
  );
}

function registryEntry(taskId: string, directory: string, allowedPaths: string[]): Record<string, unknown> {
  return {
    taskId,
    sourceRoot: directory,
    directory,
    branch: `stratix/${taskId}`,
    baseRef: 'origin/master',
    baseCommit: 'abc123',
    retainRequested: true,
    state: 'active',
    createdAt: '2026-12-20T00:00:00.000Z',
    delivery: { allowedPaths, forbiddenPaths: [], verificationCommands: ['npm test'] },
  };
}

function writeQuestion(workspace: string, payload: Record<string, unknown>): void {
  const target = contractQuestionPath(workspace);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, JSON.stringify(payload), 'utf8');
}

function questionPayload(patch: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    task_id: TASK_ID,
    question: '落点 src/hud 不在写范围里，能扩域吗？',
    blocking: true,
    assumption: '若不扩域就只改 src/app',
    requested_paths: ['src/hud'],
    ...patch,
  };
}

function harness(
  task: CharacterTask,
  options: {
    readonly allowedPaths?: string[];
    readonly state?: string;
    readonly withPorts?: boolean;
  } = {},
): Harness {
  const dataDir = fs.mkdtempSync(path.join('/tmp', 'stratix-pump-contract-'));
  const workspace = path.join(dataDir, 'worktree');
  fs.mkdirSync(workspace, { recursive: true });
  writeRegistry(
    dataDir,
    registryEntry(task.id, workspace, options.allowedPaths ?? ['src/a']),
  );
  const asks: AskCall[] = [];
  const patches: { readonly taskId: string; readonly stage: string | undefined; readonly question: unknown }[] = [];
  const events: DispatchPumpEvent[] = [];
  const warns: string[] = [];
  let outcome: { ok: true } | { ok: false; code: string; message: string } = { ok: true };
  const service = createDispatchPumpService({
    dataDir,
    holderId: 'pump-contract',
    now: () => T0,
    warn: (line) => warns.push(line),
    logger: () => {},
    env: { STRATIX_DISPATCH_WAKE: '0' },
    onEvent: (event) => events.push(event),
    ports: {
      getState: () => ({ tasks: [task], missions: [] }),
      issueWakeTicket: () => {
        throw new Error('夹具前置不成立：这条用例不该签票');
      },
      readPolicy: () => defaultPolicy(),
      readRegistry: () => [],
      ...(options.withPorts === false
        ? {}
        : {
            askPullTaskQuestion: (request: AskCall) => {
              asks.push(request);
              if (outcome.ok) {
                // 与真 askPullTaskQuestion 同语义（SAC B04）：受理即把阻塞提问位写上任务
                //   —— 泵下一拍的「位被清 ⇒ 已裁决」判据读的就是这份事实。
                if (request.blocking) {
                  Object.assign(task, {
                    pipeline: pipelineAfterQuestion(
                      task.pipeline,
                      { text: request.question, askedAt: T0 },
                      true,
                    ),
                  });
                }
                return { ok: true as const, task_id: request.taskId };
              }
              return { ok: false as const, code: outcome.code, message: outcome.message };
            },
            patchTaskPipeline: (taskId: string, pipeline: { stage?: string; question?: unknown }) => {
              patches.push({ taskId, stage: pipeline.stage, question: pipeline.question });
              // 与 store 写口同语义：pipeline 落任务表（泵下一拍读的就是它，不是开拍快照）。
              Object.assign(task, { pipeline });
            },
          }),
    },
  });
  return {
    service,
    asks,
    patches,
    events,
    warns,
    dataDir,
    workspace,
    setAskOutcome: (next) => {
      outcome = next;
    },
  };
}

describe('派单泵的合同修订回路轮询步', () => {
  const cases: Harness[] = [];

  afterEach(() => {
    for (const h of cases.splice(0)) fs.rmSync(h.dataDir, { recursive: true, force: true });
  });

  it('工作区里有提问文件 ⇒ 抬升：走 worker 协议那条路（认领的 workerId + epoch）', async () => {
    const task = pullTask(TASK_ID);
    const h = harness(task);
    cases.push(h);
    writeQuestion(h.workspace, questionPayload());

    await h.service.tick(T0);

    expect(h.asks).toHaveLength(1);
    expect(h.asks[0]).toMatchObject({
      taskId: TASK_ID,
      workerId: 'worker-a',
      claimEpoch: 1,
      blocking: true,
      assumption: '若不扩域就只改 src/app',
    });
    expect(
      h.events.some(
        (event): event is Extract<DispatchPumpEvent, { type: 'task.contract_question_raised' }> =>
          event.type === 'task.contract_question_raised',
      ),
    ).toBe(true);
  });

  it('同一条提问下一拍不重复抬升（去重：多一条事件不算事，漏抬才是事）', async () => {
    const h = harness(pullTask(TASK_ID));
    cases.push(h);
    writeQuestion(h.workspace, questionPayload());

    await h.service.tick(T0);
    await h.service.tick(T0 + 10_000);

    expect(h.asks).toHaveLength(1);
  });

  it('派单式任务（无认领）⇒ 走 pipeline 写口那条路（父会话在「需要你」里看得到）', async () => {
    const h = harness(pushTask(TASK_ID));
    cases.push(h);
    writeQuestion(h.workspace, questionPayload());

    await h.service.tick(T0);

    expect(h.asks).toHaveLength(0);
    expect(h.patches).toHaveLength(1);
    expect(h.patches[0]).toMatchObject({ taskId: TASK_ID, stage: 'needs_copilot' });
  });

  it('抬升被拒（没人持有 / epoch 对不上）⇒ 告警 + 审计留痕 + 有界重试（不无限刷屏）', async () => {
    const h = harness(pullTask(TASK_ID));
    cases.push(h);
    h.setAskOutcome({ ok: false, code: 'task_not_held', message: '在别的 worker 名下' });
    writeQuestion(h.workspace, questionPayload());

    await h.service.tick(T0);
    expect(h.warns.some((line) => line.includes('合同提问抬升被拒'))).toBe(true);

    const audit = path.join(h.dataDir, 'task-artifacts', TASK_ID, 'contract-questions.jsonl');
    expect(fs.existsSync(audit)).toBe(true);
    const lines = fs.readFileSync(audit, 'utf8').trim().split('\n');
    expect(JSON.parse(lines[0]!)).toMatchObject({ outcome: 'not_raised', code: 'task_not_held' });

    // 重试有界：到顶就不再每拍刷一遍（免得真告警被淹掉）。
    for (let i = 0; i < MAX_CONTRACT_QUESTION_ATTEMPTS + 2; i += 1) {
      await h.service.tick(T0 + (i + 1) * 10_000);
    }
    expect(h.asks.length).toBe(MAX_CONTRACT_QUESTION_ATTEMPTS);
  });

  it('串号的提问（别的任务号）⇒ 拒收 + 留痕（越权提问不许混进来）', async () => {
    const h = harness(pullTask(TASK_ID));
    cases.push(h);
    writeQuestion(h.workspace, questionPayload({ task_id: 'task_someone_else' }));

    await h.service.tick(T0);

    expect(h.asks).toHaveLength(0);
    expect(h.warns.some((line) => line.includes('合同提问不合法'))).toBe(true);
    const audit = path.join(h.dataDir, 'task-artifacts', TASK_ID, 'contract-questions.jsonl');
    expect(JSON.parse(fs.readFileSync(audit, 'utf8').trim().split('\n')[0]!)).toMatchObject({
      outcome: 'rejected',
      code: 'task_mismatch',
    });
  });

  it('非法提问的留痕与告警都有界（R2 返修补：写坏的文件会一直躺在盘上 ⇒ 无界增长）', async () => {
    const h = harness(pullTask(TASK_ID));
    cases.push(h);
    // 串号提问（越权）：文件写坏后泵**不替人删**（留着给人看）⇒ 每拍都会再读到它。
    writeQuestion(h.workspace, questionPayload({ task_id: 'task_someone_else' }));

    for (let i = 0; i < MAX_CONTRACT_QUESTION_ATTEMPTS + 5; i += 1) {
      await h.service.tick(T0 + i * 10_000);
    }

    // 留痕有界：同一个拒绝码最多留 MAX_CONTRACT_QUESTION_ATTEMPTS 段（审计里查得到「拒过」）。
    const audit = path.join(h.dataDir, 'task-artifacts', TASK_ID, 'contract-questions.jsonl');
    const lines = fs.readFileSync(audit, 'utf8').trim().split('\n');
    expect(lines).toHaveLength(MAX_CONTRACT_QUESTION_ATTEMPTS);
    expect(JSON.parse(lines[0]!)).toMatchObject({ outcome: 'rejected', code: 'task_mismatch' });
    expect(JSON.parse(lines[0]!)).toMatchObject({ attempts: 1 });

    // 告警有界：到顶就不再每拍刷一遍（免得真告警被淹掉）。
    expect(h.warns.filter((line) => line.includes('合同提问不合法'))).toHaveLength(
      MAX_CONTRACT_QUESTION_ATTEMPTS,
    );
  });

  it('非法路径（绝对路径 / .. / .git）⇒ 拒收 + 留痕（越权路径不进合同）', async () => {
    const h = harness(pullTask(TASK_ID));
    cases.push(h);
    writeQuestion(h.workspace, questionPayload({ requested_paths: ['/etc/passwd'] }));

    await h.service.tick(T0);

    expect(h.asks).toHaveLength(0);
    const audit = path.join(h.dataDir, 'task-artifacts', TASK_ID, 'contract-questions.jsonl');
    expect(JSON.parse(fs.readFileSync(audit, 'utf8').trim().split('\n')[0]!)).toMatchObject({
      outcome: 'rejected',
      code: 'paths_invalid',
    });
  });

  it('父会话扩域后 ⇒ 写回执（granted）+ 归档提问文件（收口，不重复抬升）', async () => {
    const h = harness(pullTask(TASK_ID));
    cases.push(h);
    writeQuestion(h.workspace, questionPayload());

    await h.service.tick(T0);
    // 父会话裁决扩域（stratix_task_steer 的补授权模式）：登记册里的合同多了 src/hud。
    writeRegistry(h.dataDir, registryEntry(TASK_ID, h.workspace, ['src/a', 'src/hud']));
    await h.service.tick(T0 + 10_000);

    const answer = JSON.parse(fs.readFileSync(contractAnswerPath(h.workspace), 'utf8')) as Record<string, unknown>;
    expect(answer).toMatchObject({
      task_id: TASK_ID,
      verdict: 'granted',
      granted_paths: ['src/hud'],
      missing_paths: [],
    });
    expect(answer['allowed_paths']).toEqual(['src/a', 'src/hud']);
    expect(fs.existsSync(contractQuestionPath(h.workspace))).toBe(false);
  });

  it('非阻塞提问只扩了一半 ⇒ 回执 partial（worker 只写覆盖到的那几条，缺的那几条别写）', async () => {
    // 时序面（R5 第④条）：partial 只落在**非阻塞**提问上 —— blocking 缺路径是「还没裁决」，
    //   落 partial 会误导 worker 走必红降级路（见下方「阻塞提问的时序」组）。
    const h = harness(pullTask(TASK_ID));
    cases.push(h);
    writeQuestion(
      h.workspace,
      questionPayload({ requested_paths: ['src/hud', 'src/other'], blocking: false }),
    );

    await h.service.tick(T0);
    writeRegistry(h.dataDir, registryEntry(TASK_ID, h.workspace, ['src/a', 'src/hud']));
    await h.service.tick(T0 + 10_000);

    const answer = JSON.parse(fs.readFileSync(contractAnswerPath(h.workspace), 'utf8')) as Record<string, unknown>;
    expect(answer).toMatchObject({
      verdict: 'partial',
      granted_paths: ['src/hud'],
      missing_paths: ['src/other'],
    });
  });

  it('阻塞提问的时序：没扩域 ⇒ 不写回执（worker 继续等；没有回执就别假装裁过了）', async () => {
    const h = harness(pullTask(TASK_ID));
    cases.push(h);
    writeQuestion(h.workspace, questionPayload());

    await h.service.tick(T0);

    // 泵把提问抬进了任务记录（pull 走 ask 口；「位曾被置上」是显式拒绝判据的前置）。
    expect(h.asks).toHaveLength(1);
    // 30 分钟（30 拍）过去了还没有任何回执：挂起期间（位还在）的真相是「还没裁决」，不落 partial。
    for (let i = 1; i <= 30; i += 1) {
      await h.service.tick(T0 + i * 10_000);
    }
    expect(fs.existsSync(contractAnswerPath(h.workspace))).toBe(false);
    // 提问文件原位不动（没归档 ⇒ 下一拍还会再看），pipeline 还停在 needs_copilot。
    expect(fs.existsSync(contractQuestionPath(h.workspace))).toBe(true);
    // pull 任务抬升走 ask 口，全程不碰 pipeline 写口。
    expect(h.patches).toHaveLength(0);
  });

  it('回路没接线（没给端口）⇒ 一拍都不多做：不抬升、不告警、零行为变更', async () => {
    const h = harness(pullTask(TASK_ID), { withPorts: false });
    cases.push(h);
    writeQuestion(h.workspace, questionPayload());

    await h.service.tick(T0);

    expect(h.asks).toHaveLength(0);
    expect(h.patches).toHaveLength(0);
    expect(h.warns).toHaveLength(0);
  });
});

describe('阻塞提问的时序（R5：等裁决，不落 partial）', () => {
  const cases: Harness[] = [];

  afterEach(() => {
    for (const h of cases.splice(0)) fs.rmSync(h.dataDir, { recursive: true, force: true });
  });

  /**
   * 模拟父会话 stratix_task_steer 受理：pipelineAfterSteerAnswer 清挂起位
   *   （与 task-service 两条受理分路同一个纯函数，口径逐字同款）。
   *
   * why 展开替换而不是 `task.pipeline = …`：CharacterTask.pipeline 是只读属性；
   *   夹具把任务对象放在 harness 的 getState 闭包里 ⇒ 原位改写才对泵可见。
   */
  function steerAnswered(task: CharacterTask): void {
    Object.assign(task, { pipeline: pipelineAfterSteerAnswer(task.pipeline) });
  }

  it('父会话扩域（allowed_paths 补授权）后 ⇒ 一拍内落 granted 全覆盖回执并归档提问', async () => {
    // 走派单式那条路（CC / DSH / minimax 真实形态）：补授权不清位、只扩合同；
    //   全覆盖回执由泵收口（granted 路自己 patch 清位 —— e2e 套件钉着的那条既有链）。
    const task = pushTask(TASK_ID);
    const h = harness(task, { allowedPaths: ['src/a'] });
    cases.push(h);
    writeQuestion(h.workspace, questionPayload());

    await h.service.tick(T0);
    expect(h.patches[0]).toMatchObject({ taskId: TASK_ID, stage: 'needs_copilot' });
    expect(fs.existsSync(contractAnswerPath(h.workspace))).toBe(false);

    // 父会话 stratix_task_steer 补授权：合同当场扩开（挂起位不动，下一拍才被 granted 收口）。
    writeRegistry(h.dataDir, registryEntry(TASK_ID, h.workspace, ['src/a', 'src/hud']));
    await h.service.tick(T0 + 10_000);

    const answer = JSON.parse(fs.readFileSync(contractAnswerPath(h.workspace), 'utf8')) as Record<string, unknown>;
    expect(answer).toMatchObject({
      task_id: TASK_ID,
      verdict: 'granted',
      granted_paths: ['src/hud'],
      missing_paths: [],
    });
    expect(fs.existsSync(contractQuestionPath(h.workspace))).toBe(false);
    expect(fs.existsSync(contractQuestionArchivePath(h.workspace))).toBe(true);
    // 收口同时清位：worker 读到回执继续原 run，「需要你」不再挂这条。
    expect(h.patches[1]).toMatchObject({ taskId: TASK_ID, stage: 'implementing', question: undefined });
  });

  it('父会话显式拒绝（位被清、合同没扩）⇒ 落 rejected 终局回执并归档，pipeline 不再动', async () => {
    const task = pushTask(TASK_ID);
    const h = harness(task, { allowedPaths: ['src/a'] });
    cases.push(h);
    writeQuestion(h.workspace, questionPayload());

    await h.service.tick(T0);
    expect(h.patches).toHaveLength(1);

    // 父会话 stratix_task_steer 给了一条 instruction（回答/拒绝，没批任何路径）：
    //   受理即裁决 —— task-service 两条分路都会 pipelineAfterSteerAnswer 清位；合同原地不动。
    steerAnswered(task);
    await h.service.tick(T0 + 10_000);

    const answer = JSON.parse(fs.readFileSync(contractAnswerPath(h.workspace), 'utf8')) as Record<string, unknown>;
    expect(answer).toMatchObject({
      task_id: TASK_ID,
      verdict: 'rejected',
      allowed_paths: ['src/a'],
      granted_paths: [],
      missing_paths: ['src/hud'],
    });
    // 终局收口：提问归档（worker 读到回执就不再等）；位已由 steer 清过，泵不重复 patch。
    expect(fs.existsSync(contractQuestionPath(h.workspace))).toBe(false);
    expect(fs.existsSync(contractQuestionArchivePath(h.workspace))).toBe(true);
    expect(h.patches).toHaveLength(1);
  });

  it('抬升一直没成功（父会话没见过提问）⇒ 位从没置上，不造 rejected（fail-safe）', async () => {
    const h = harness(pullTask(TASK_ID), { allowedPaths: ['src/a'] });
    cases.push(h);
    h.setAskOutcome({ ok: false, code: 'task_not_held', message: '在别的 worker 名下' });
    writeQuestion(h.workspace, questionPayload());

    await h.service.tick(T0);
    for (let i = 1; i < MAX_CONTRACT_QUESTION_ATTEMPTS; i += 1) {
      await h.service.tick(T0 + i * 10_000);
    }

    // 抬升到顶也没成过功 ⇒ 挂起位从没置上；就算合同没扩也不写「全被拒」的回执。
    expect(h.asks).toHaveLength(MAX_CONTRACT_QUESTION_ATTEMPTS);
    expect(fs.existsSync(contractAnswerPath(h.workspace))).toBe(false);
    expect(fs.existsSync(contractQuestionPath(h.workspace))).toBe(true);
  });
});

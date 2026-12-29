import { applyMissionAction } from '@stratix-rts/task-engine';
import * as fs from 'fs';
import * as path from 'path';

import { createTaskDriverService } from '../../../app/services/task-driver';
import { emitCommand } from '../../../core/bus';
import { createMissionManager } from '../../../core/mission';
import { scopeOf } from '../../../core/project/entity-scope';
import { createCoreRuntime } from '../../../core/runtime';
import { createStore, type CoreStore } from '../../../core/store';
import type { CharacterTask, MissionView } from '../../../core/types';
import { createCoreMcpHost } from '../context';
import { buildToolRegistry } from '../registry';
import { createMcpServer, DEFAULT_MCP_TOOLS, type McpServer } from '../server';
import { ESCALATE_QUESTION_LINKS_LEDGER_FILE_NAME } from '../tools/pull';
import { MISSION_REOPEN_LEDGER_FILE_NAME } from '../tools/mission-reopen-ledger';
import type { JsonRpcResponse, McpHost, ToolCallResult } from '../types';

const T0 = 1_700_000_000_000;
const DRIVER = 'external:leiqing';
type Structured = Record<string, unknown>;

const DELIVERY = {
  allowedPaths: ['src/stratix-gateway/mcp/**'],
  forbiddenPaths: ['src/core/**'],
  verificationCommands: ['npm run -s typecheck'],
  allowEmptyDelivery: true,
};

function makeMission(id: string, phase: MissionView['phase'], patch: Partial<MissionView> = {}): MissionView {
  return { id, title: `编组-${id}`, phase, unitIds: [], createdAt: T0, ...patch } as MissionView;
}

function makeTask(id: string, patch: Partial<CharacterTask> = {}): CharacterTask {
  return {
    id,
    characterId: 'ch_other',
    prompt: '# 任务\n把状态画清楚',
    status: 'running',
    createdAt: T0,
    startedAt: T0 + 10,
    endedAt: null,
    output: '',
    missionId: 'mission_table',
    timeoutMs: 600_000,
    priority: 'P1',
    ...patch,
  } as CharacterTask;
}

function makeStore(missions: readonly MissionView[], tasks: readonly CharacterTask[]): CoreStore {
  return createStore({
    characters: [
      { id: 'ch_kimi', name: 'Kimi', persona: '你是 Kimi', level: 7, experience: 120, agentKind: 'kimi' },
    ],
    detectedAgents: [{ kind: 'kimi', tier: 'T1', installed: true, status: 'installed', version: '1.0.0', path: '/usr/bin/kimi' }],
    units: [],
    missions: [...missions],
    tasks: [...tasks],
  });
}

interface Context {
  readonly dataDir: string;
  readonly store: CoreStore;
}

function makeHost(context: Context, overrides: Partial<McpHost> = {}): McpHost {
  const drivers = createTaskDriverService();
  drivers.claim(scopeOf(null), DRIVER);
  return {
    ...createCoreMcpHost({
      store: context.store,
      dispatch: emitCommand,
      drivers,
      defaultDriver: DRIVER,
      dataDir: context.dataDir,
    }),
    ...overrides,
  } as McpHost;
}

function makeServer(host: McpHost): McpServer {
  return createMcpServer({
    host,
    registry: buildToolRegistry(DEFAULT_MCP_TOOLS),
    v3Envelope: true,
    v3EnvelopeScope: 'domain',
  });
}

let rpcSequence = 0;
async function callServer(server: McpServer, name: string, args: Readonly<Record<string, unknown>>): Promise<ToolCallResult> {
  const response: JsonRpcResponse | null = await server.handlePayload({
    jsonrpc: '2.0',
    id: ++rpcSequence,
    method: 'tools/call',
    params: { name, arguments: args },
  });
  if (response === null || !('result' in response)) throw new Error('期望 JSON-RPC 成功帧');
  return (response as { result: ToolCallResult }).result;
}

function structuredOf(result: ToolCallResult): Structured {
  return (result.structuredContent ?? {}) as Structured;
}

function dataOf(result: ToolCallResult): Structured {
  return structuredOf(result);
}

function dataPlain(result: ToolCallResult): Structured {
  const data = structuredOf(result)['data'];
  return (data && typeof data === 'object' && !Array.isArray(data) ? data : {}) as Structured;
}

function callDomain(server: McpServer, action: string, args: Readonly<Record<string, unknown>> = {}, tool = 'stratix_mission'): Promise<ToolCallResult> {
  return callServer(server, tool, { action, ...args });
}

function ledgerLines(dataDir: string, fileName: string): Structured[] {
  const target = path.join(dataDir, fileName);
  if (!fs.existsSync(target)) return [];
  return fs.readFileSync(target, 'utf8').split('\n').filter((line) => line.trim().length > 0).map((line) => JSON.parse(line) as Structured);
}

function useContext(missions: readonly MissionView[], tasks: readonly CharacterTask[]): { readonly get: () => Context } {
  let context: Context;
  let stopRuntime: () => void;
  beforeEach(() => {
    context = { dataDir: fs.mkdtempSync(path.join('/tmp', 'stratix-s3a-')), store: makeStore(missions, tasks) };
    stopRuntime = createCoreRuntime({ store: context.store }).start();
  });
  afterEach(() => {
    stopRuntime();
    fs.rmSync(context.dataDir, { recursive: true, force: true });
    jest.restoreAllMocks();
  });
  return { get: () => context };
}

describe('S3a 组 1 · escalate get/wait 读回 task.question ↔ escalateId', () => {
  const ctx = useContext(
    [makeMission('mission_table', 'running')],
    [makeTask('task_question', {
      pipeline: { stage: 'needs_copilot', attempts: 1, question: { text: '南门钥匙给谁', askedAt: T0 + 20 } },
    })],
  );

  it('上报 → 关联提问 → get/wait 同帧读回问题；清位后原文仍在、pending=false', async () => {
    const host = makeHost(ctx.get(), {
      askPullTaskQuestion: (request) => ({
        ok: true,
        task_id: request.taskId,
        status: 'running',
        stage: 'needs_copilot',
        blocking: request.blocking,
        claim_epoch: 1,
        identity: 'driver-fallback',
      }),
    });
    const server = makeServer(host);
    const reported = dataPlain(await callServer(server, 'stratix_escalate_report', {
      event: 'worker_blocked', level: 'copilot', context: '钥匙归属不明',
    }));
    const escalateId = String(reported['escalate_id']);
    await callServer(server, 'stratix_task_question', {
      task_id: 'task_question', question: '南门钥匙给谁', blocking: true, escalate_id: escalateId, worker_id: 'wk_s3a',
    });

    const open = dataPlain(await callServer(server, 'stratix_escalate_get', { escalate_id: escalateId }));
    expect(open).toEqual(expect.objectContaining({ state: 'open', task_status: 'running', question_pending: true }));
    expect(open['question']).toEqual(expect.objectContaining({
      task_id: 'task_question', escalate_id: escalateId, question: '南门钥匙给谁', blocking: true, pending: true,
    }));
    const waited = dataPlain(await callServer(server, 'stratix_escalate_wait', { escalate_id: escalateId, timeout_sec: 1 }));
    expect(waited).toEqual(expect.objectContaining({ state: 'open', timed_out: true }));
    expect(waited['question']).toEqual(expect.objectContaining({ escalate_id: escalateId, question: '南门钥匙给谁' }));

    ctx.get().store.patch({
      tasks: [makeTask('task_question', { pipeline: { stage: 'implementing', attempts: 1 } })],
    });
    const answered = dataPlain(await callServer(server, 'stratix_escalate_get', { escalate_id: escalateId }));
    expect(answered).toEqual(expect.objectContaining({ state: 'answered', basis: 'question_cleared', question_pending: false }));
    expect(answered['question']).toEqual(expect.objectContaining({ question: '南门钥匙给谁', pending: false }));
    const done = dataPlain(await callServer(server, 'stratix_escalate_wait', { escalate_id: escalateId, timeout_sec: 1 }));
    expect(done).toEqual(expect.objectContaining({ state: 'answered', timed_out: false }));
    expect(ledgerLines(ctx.get().dataDir, ESCALATE_QUESTION_LINKS_LEDGER_FILE_NAME)[0]).toEqual(expect.objectContaining({
      kind: 'escalate_question_link', escalate_id: escalateId, question: '南门钥匙给谁',
    }));
  });
});

describe('S3a 组 2 · mission cancelled → pending 受控复活全链', () => {
  const cancelCheckpoint = { at: T0 + 1, note: '取消（cancelled）：来源=mission-halt；原因=先停；任务=-；操作者=driver' };
  const ctx = useContext([
    makeMission('mission_cancelled', 'cancelled', { checkpoints: [cancelCheckpoint] }),
    makeMission('mission_done', 'done'),
    makeMission('mission_review', 'awaiting_review'),
  ], [makeTask('task_cancelled', { missionId: 'mission_cancelled', status: 'cancelled', endedAt: T0 + 1 })]);

  it('真实域调用复活并追加 mission_reopen；原检查点不动，done 与旧返修语义各自保持', async () => {
    const host = makeHost(ctx.get());
    const server = makeServer(host);
    const revived = dataOf(await callDomain(server, 'reopen', { mission_id: 'mission_cancelled', reason: '误判取消，恢复需求' }));
    expect(revived).toEqual(expect.objectContaining({
      mission_id: 'mission_cancelled', previous_phase: 'cancelled', phase: 'pending', reopened: true,
    }));
    const mission = ctx.get().store.getState().missions.find((item) => item.id === 'mission_cancelled')!;
    expect(mission.checkpoints?.[0]).toEqual(cancelCheckpoint);
    expect(mission.checkpoints?.[1]?.note).toContain('重开（cancelled → pending）：误判取消，恢复需求');
    expect((ctx.get().store.getState().tasks ?? [])[0]?.status).toBe('cancelled');
    expect(ledgerLines(ctx.get().dataDir, MISSION_REOPEN_LEDGER_FILE_NAME)).toEqual([
      expect.objectContaining({
        kind: 'mission_reopen', mission_id: 'mission_cancelled', from_phase: 'cancelled', to_phase: 'pending', by: DRIVER,
      }),
    ]);

    const again = await callDomain(server, 'reopen', { mission_id: 'mission_cancelled', reason: '重复复活' });
    expect(again.isError).toBe(true);
    expect(ledgerLines(ctx.get().dataDir, MISSION_REOPEN_LEDGER_FILE_NAME)).toHaveLength(1);

    const repaired = dataOf(await callDomain(server, 'reopen', { mission_id: 'mission_review', reason: '旧返修不变' }));
    expect(repaired).toEqual(expect.objectContaining({ previous_phase: 'awaiting_review', phase: 'running' }));
    const done = await callDomain(server, 'reopen', { mission_id: 'mission_done', reason: 'completed 不可逆' });
    expect(done.isError).toBe(true);
    expect(ctx.get().store.getState().missions.find((item) => item.id === 'mission_done')?.phase).toBe('done');
    expect(ledgerLines(ctx.get().dataDir, MISSION_REOPEN_LEDGER_FILE_NAME)).toHaveLength(1);
  });

  it('相位机只新增 revive: cancelled→pending；旧 reopen 与 done 终态规则不变', () => {
    const cancelled = makeMission('mission_cancelled', 'cancelled', { checkpoints: [cancelCheckpoint] });
    const revived = applyMissionAction(cancelled, { type: 'revive' });
    expect(revived.changed).toBe(true);
    expect(revived.next.phase).toBe('pending');
    expect(revived.next.checkpoints).toEqual([cancelCheckpoint]);
    expect(applyMissionAction(cancelled, { type: 'reopen' }).error).toBe('illegal-transition');
    expect(applyMissionAction(makeMission('mission_done', 'done'), { type: 'revive' }).error).toBe('illegal-transition');
  });
});

describe('S3a 组 3 · §2.1 级联语义表逐行钉', () => {
  const ctx = useContext([
    makeMission('mission_table', 'running'),
    makeMission('mission_pending', 'pending'),
    makeMission('mission_review', 'awaiting_review'),
    makeMission('mission_cancelled', 'cancelled'),
  ], [
    makeTask('task_running', { status: 'running' }),
    makeTask('task_queued', { status: 'queued', startedAt: null }),
    makeTask('task_outside', { missionId: undefined, status: 'queued', startedAt: null }),
    makeTask('task_done', { missionId: 'mission_review', status: 'completed', endedAt: T0 + 20 }),
    makeTask('task_cancelled', { missionId: 'mission_cancelled', status: 'cancelled', endedAt: T0 + 20 }),
  ]);

  it('confirm 行：pending→running 放行；既有 task 不动，新 task 可正常 assign', async () => {
    const server = makeServer(makeHost(ctx.get()));
    const confirmed = dataOf(await callDomain(server, 'confirm', { mission_id: 'mission_pending' }));
    expect(confirmed).toEqual(expect.objectContaining({ mission_id: 'mission_pending', phase: 'running' }));
    const assigned = await callDomain(server, 'assign', {
      characterId: 'ch_kimi', driverName: DRIVER, prompt: '确认后挂载', missionId: 'mission_pending', workspace: {},
      allowedPaths: DELIVERY.allowedPaths, forbiddenPaths: DELIVERY.forbiddenPaths,
      verificationCommands: DELIVERY.verificationCommands, allowEmptyDelivery: true,
    }, 'stratix_task');
    expect(structuredOf(assigned)).toEqual(expect.objectContaining({ ok: true }));
    expect(dataOf(assigned)).toEqual(expect.objectContaining({ mission_id: 'mission_pending', character_id: 'ch_kimi' }));
  });

  it('halt 行（现役可逆 halt=suspend）：running→halted；名下 running/queued 留 held，域外不动', async () => {
    const result = dataOf(await callDomain(makeServer(makeHost(ctx.get())), 'suspend', { mission_id: 'mission_table', reason: '留现场' }));
    expect(result).toEqual(expect.objectContaining({ previous_phase: 'running', phase: 'halted', tasks_held: 2 }));
    const tasks = ctx.get().store.getState().tasks ?? [];
    expect(tasks.find((task) => task.id === 'task_running')?.hold?.previousStatus).toBe('running');
    expect(tasks.find((task) => task.id === 'task_queued')?.hold?.previousStatus).toBe('queued');
    expect(tasks.find((task) => task.id === 'task_outside')?.hold).toBeUndefined();
  });

  it('resume 行：halted→running；held 逐个清账，queued 可继续派', async () => {
    const host = makeHost(ctx.get());
    const server = makeServer(host);
    await callDomain(server, 'suspend', { mission_id: 'mission_table', reason: '先停' });
    const resumed = dataOf(await callDomain(server, 'resume', { mission_id: 'mission_table', reason: '继续' }));
    expect(resumed).toEqual(expect.objectContaining({ action: 'resumed', phase: 'running' }));
    expect((ctx.get().store.getState().tasks ?? []).find((task) => task.id === 'task_running')?.hold).toBeUndefined();
    expect((ctx.get().store.getState().tasks ?? []).find((task) => task.id === 'task_queued')?.hold).toBeUndefined();
  });

  it('cancelled 行：旧 halt 留 cancelled 墓碑；不连锁改写 task（旧 83 金丝雀行为不变）', async () => {
    const before = ctx.get().store.getState().tasks;
    const result = dataOf(await callDomain(makeServer(makeHost(ctx.get())), 'halt', { mission_id: 'mission_table', reason: '人为取消' }));
    expect(result).toEqual(expect.objectContaining({ phase: 'cancelled', halted: true }));
    expect(ctx.get().store.getState().tasks).toEqual(before);
  });

  it('complete 行：task 完成并到 awaiting_review 才允许 done；仍在 running 明确挡门', async () => {
    const server = makeServer(makeHost(ctx.get()));
    const completed = dataOf(await callDomain(server, 'complete', { mission_id: 'mission_review' }));
    expect(completed).toEqual(expect.objectContaining({ mission_id: 'mission_review', phase: 'done' }));
    const blocked = await callDomain(server, 'complete', { mission_id: 'mission_table' });
    expect(blocked.isError).toBe(true);
    expect(ctx.get().store.getState().missions.find((item) => item.id === 'mission_table')?.phase).toBe('running');
  });

  it('reopen 行：cancelled→pending；个别 cancelled task 不随组复活，需另走 task 级动作', async () => {
    const result = dataOf(await callDomain(makeServer(makeHost(ctx.get())), 'reopen', { mission_id: 'mission_cancelled', reason: '恢复原组' }));
    expect(result).toEqual(expect.objectContaining({ previous_phase: 'cancelled', phase: 'pending' }));
    expect((ctx.get().store.getState().tasks ?? []).find((task) => task.id === 'task_cancelled')?.status).toBe('cancelled');
  });

  it('任务挂载 / 撤单 / 完成回报：awaiting_review 挂载拉回 running，撤单不连坐，完成回报 settle 回复核', async () => {
    const host = makeHost(ctx.get());
    const server = makeServer(host);
    const assigned = dataOf(await callDomain(server, 'assign', {
      characterId: 'ch_kimi', driverName: DRIVER, prompt: '返修挂载', missionId: 'mission_review', workspace: {},
      allowedPaths: DELIVERY.allowedPaths, forbiddenPaths: DELIVERY.forbiddenPaths,
      verificationCommands: DELIVERY.verificationCommands, allowEmptyDelivery: true,
    }, 'stratix_task'));
    expect(assigned).toEqual(expect.objectContaining({ ok: true }));
    const taskId = String(assigned['task_id']);
    expect(ctx.get().store.getState().missions.find((item) => item.id === 'mission_review')?.phase).toBe('running');

    const cancelled = await callDomain(server, 'cancel', { task_id: taskId, reason: '父会话撤单' }, 'stratix_task');
    expect(cancelled.isError).toBeFalsy();
    expect(ctx.get().store.getState().missions.find((item) => item.id === 'mission_review')?.phase).toBe('running');

    const manager = createMissionManager({ store: ctx.get().store });
    expect(manager.settleMission('mission_review')?.phase).toBe('awaiting_review');
    expect(ctx.get().store.getState().missions.find((item) => item.id === 'mission_review')?.phase).toBe('awaiting_review');
  });
});

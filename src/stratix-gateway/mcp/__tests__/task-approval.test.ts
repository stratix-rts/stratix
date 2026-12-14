/**
 * 文件职责：`stratix_task_approve` / `stratix_task_reject` 的单测 —— 计划批准 / 驳回
 *   （mission_1796679285548_11；此前只有界面能点）。
 * 输入：真实 core 运行时（createCoreRuntime + createStore）+ 真实总线（emitCommand）。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 不打桩 core —— 批准 / 驳回是状态机迁移，必须真的过一遍 core 状态机
 *      （否则测的是"回执长得对"，不是"任务真的被批准 / 驳回了"）；
 *   2. 不在工具侧另写相位规则 —— 用例只断言「待批准 → running / failed」这条 core 口径。
 */

import { createTaskDriverService } from '../../../app/services/task-driver';
import { emitCommand } from '../../../core/bus';
import { createCoreRuntime } from '../../../core/runtime';
import { createStore, type CoreStore } from '../../../core/store';
import type { CharacterTask, WorldState } from '../../../core/types';
import { createCoreMcpHost } from '../context';
import { McpToolError } from '../envelope';
import { taskApproveTool, taskRejectTool } from '../tools/task';
import type { McpHost, ToolSpec } from '../types';

function makeTask(patch: Partial<CharacterTask> = {}): CharacterTask {
  return {
    id: 'task_1',
    characterId: 'ch_kimi',
    prompt: '摸清北门的部署',
    status: 'awaiting_approval',
    createdAt: 1000,
    startedAt: 900,
    endedAt: null,
    output: '',
    plan: '一、先摸底\n二、再动手',
    ...patch,
  };
}

function makeStore(tasks: CharacterTask[]): CoreStore {
  return createStore({
    characters: [
      { id: 'ch_kimi', name: 'Kimi', persona: '你是 Kimi', level: 7, experience: 120, agentKind: 'kimi' },
    ],
    detectedAgents: [],
    units: [
      {
        id: 'unit_kimi',
        name: 'Kimi',
        status: 'idle',
        missionId: null,
        power: 0,
        characterId: 'ch_kimi',
        online: true,
      },
    ],
    missions: [],
    tasks,
  });
}

interface ApprovalData {
  task_id: string;
  status: string;
  previous_status: string;
  approved?: boolean;
  rejected?: boolean;
  rejected_at?: number | null;
  note: string;
  poll: { tool: string; args: Record<string, unknown> };
}

async function call(
  tool: ToolSpec,
  host: McpHost,
  args: Record<string, unknown>
): Promise<ApprovalData> {
  const result = (await tool.handler(args, host)) as {
    structuredContent: { ok: boolean; data: ApprovalData };
  };
  expect(result.structuredContent.ok).toBe(true);
  return result.structuredContent.data;
}

describe('stratix_task_approve / stratix_task_reject（mission_1796679285548_11）', () => {
  let store: CoreStore;
  let stopRuntime: () => void;

  beforeEach(() => {
    store = makeStore([makeTask()]);
    const runtime = createCoreRuntime({ store });
    stopRuntime = runtime.start();
  });

  afterEach(() => {
    stopRuntime();
  });

  const makeHost = (): McpHost => createCoreMcpHost({ store, dispatch: emitCommand });

  it('批准：待批准 → running（core 状态机裁决，任务真的回到在跑）', async () => {
    const host = makeHost();
    const data = await call(taskApproveTool, host, { task_id: 'task_1' });

    expect(data.approved).toBe(true);
    expect(data.previous_status).toBe('awaiting_approval');
    expect(data.status).toBe('running');
    expect(data.poll).toEqual({ tool: 'stratix_task_status', args: { task_id: 'task_1' } });

    // 不是回执自说自话：世界态里的任务真的回到 running 了。
    const task = (store.getState().tasks ?? []).find((item) => item.id === 'task_1');
    expect(task?.status).toBe('running');
  });

  it('驳回：保持待批准并写 rejectedAt（计划原文留在 task.plan，可重提）', async () => {
    const host = makeHost();
    const data = await call(taskRejectTool, host, { task_id: 'task_1' });

    expect(data.rejected).toBe(true);
    expect(data.previous_status).toBe('awaiting_approval');
    expect(data.status).toBe('awaiting_approval');
    expect(data.rejected_at).toEqual(expect.any(Number));

    const task = (store.getState().tasks ?? []).find((item) => item.id === 'task_1');
    expect(task?.status).toBe('awaiting_approval');
    expect(task?.rejectedAt).toBe(data.rejected_at);
    expect(task?.plan).toBe('一、先摸底\n二、再动手');
  });

  it('重复调用被状态机拒绝：批准过一次的任务再来一次 → illegal_transition', async () => {
    const host = makeHost();
    await call(taskApproveTool, host, { task_id: 'task_1' });

    await expect(taskApproveTool.handler({ task_id: 'task_1' }, host)).rejects.toMatchObject({
      code: 'illegal_transition',
    });
    // 第二次没有把任务改回待批准（历史不改写）。
    expect((store.getState().tasks ?? []).find((item) => item.id === 'task_1')?.status).toBe('running');
  });

  it('不在待批准相位 → illegal_transition（queued 的任务没有可批的计划，一条命令都不发）', async () => {
    stopRuntime();
    store = makeStore([makeTask({ status: 'queued', plan: undefined })]);
    const runtime = createCoreRuntime({ store });
    stopRuntime = runtime.start();
    const host = makeHost();

    await expect(taskApproveTool.handler({ task_id: 'task_1' }, host)).rejects.toMatchObject({
      code: 'illegal_transition',
    });
    expect((store.getState().tasks ?? []).find((item) => item.id === 'task_1')?.status).toBe('queued');
  });

  it('任务不存在 → task_not_found', async () => {
    const host = makeHost();
    await expect(taskApproveTool.handler({ task_id: 'task_ghost' }, host)).rejects.toMatchObject({
      code: 'task_not_found',
    });
  });

  it('driver 不是活跃驱动者 → driver_not_active（审批是编排动作）', async () => {
    const host = createCoreMcpHost({
      store,
      dispatch: emitCommand,
      drivers: createTaskDriverService(),
      defaultDriver: 'external:agent-x',
    });

    await expect(taskApproveTool.handler({ task_id: 'task_1' }, host)).rejects.toMatchObject({
      code: 'driver_not_active',
    });
    // 没批准成：任务还在待批准。
    expect((store.getState().tasks ?? []).find((item) => item.id === 'task_1')?.status).toBe('awaiting_approval');
  });

  it('本进程没有 core 运行时接管命令 → internal_error（不假装批准成功）', async () => {
    stopRuntime();
    const host = createCoreMcpHost({ store, dispatch: emitCommand });

    await expect(taskApproveTool.handler({ task_id: 'task_1' }, host)).rejects.toMatchObject({
      code: 'internal_error',
    });
    expect((store.getState().tasks ?? []).find((item) => item.id === 'task_1')?.status).toBe('awaiting_approval');
  });

  it('守门抛的是 McpToolError 本体（不是子类），信封四元组齐整', async () => {
    const host = makeHost();
    const error = await Promise.resolve()
      .then(() => taskApproveTool.handler({ task_id: 'task_ghost' }, host))
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(McpToolError);
    expect(Object.getPrototypeOf(error)).toBe(McpToolError.prototype);
    const envelope = (error as McpToolError).toEnvelope();
    expect(envelope.ok).toBe(false);
    expect(envelope.error.code).toBe('task_not_found');
    expect(envelope.error.hint.length).toBeGreaterThan(0);
  });
});

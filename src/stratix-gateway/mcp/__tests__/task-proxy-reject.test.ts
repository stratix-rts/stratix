/**
 * 文件职责：`stratix_task_reject` 的**代位拒收**单测（task_1797772843838_10 · 拒收路径落地，
 *   方案 A 定稿）—— completed 交付的裁决面开口。
 * 输入：真实 core 运行时（createCoreRuntime + createStore）+ 真实总线（emitCommand）+ 真实
 *   task manager（context 布线的 taskWriter）。driver 名册用 createTaskDriverService 的
 *   内存态（claim 一次 = updatedAt 非 null = 「在册」）。
 * 输出：jest 断言。
 * 禁止事项（同 task-approval.test.ts）：
 *   1. 不打桩 core —— 代位拒收必须真的过一遍 core 状态机（proxyReject 受控终态开口），
 *      断言「任务真的落 failed + rejectedBy 落契约」，不是「回执长得对」；
 *   2. 不在工具侧另写相位规则 —— 豁免判据唯一出处是引擎纯函数，用例只对准工具的分流行为。
 */

import { createTaskDriverService } from '../../../app/services/task-driver';
import { emitCommand } from '../../../core/bus';
import { scopeOf } from '../../../core/project/entity-scope';
import { createCoreRuntime } from '../../../core/runtime';
import { createStore, type CoreStore } from '../../../core/store';
import type { CharacterTask, WorldState } from '../../../core/types';
import { createCoreMcpHost } from '../context';
import { taskRejectTool } from '../tools/task';
import type { McpHost, ToolSpec } from '../types';

function makeTask(patch: Partial<CharacterTask> = {}): CharacterTask {
  return {
    id: 'task_1',
    characterId: 'ch_kimi',
    prompt: '摸清北门的部署',
    status: 'completed',
    createdAt: 1000,
    startedAt: 900,
    endedAt: 1200,
    output: '北门布防图已拿到',
    plan: undefined,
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

interface ProxyRejectData {
  task_id: string;
  status: string;
  previous_status: string;
  substitute: boolean;
  rejected_by: string;
  active_driver: string;
  failure_code: string;
  output: string;
  mission_id: string | null;
  note: string;
  poll: { tool: string; args: Record<string, unknown> };
}

async function call(
  tool: ToolSpec,
  host: McpHost,
  args: Record<string, unknown>
): Promise<ProxyRejectData> {
  const result = (await tool.handler(args, host)) as {
    structuredContent: { ok: boolean; data: ProxyRejectData };
  };
  expect(result.structuredContent.ok).toBe(true);
  return result.structuredContent.data;
}

describe('stratix_task_reject 代位拒收（task_1797772843838_10）', () => {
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

  /**
   * 名册里显式接管过的 driver（updatedAt 非 null = 「在册」，豁免判据的第三条边）。
   * 项目键 = scopeOf(task.instanceId)：夹具任务不带 instanceId ⇒ 归一默认沙盒，claim 用同一口径。
   */
  function makeHostWithActiveDriver(activeDriver: string): McpHost {
    const drivers = createTaskDriverService();
    drivers.claim(scopeOf(null), activeDriver);
    return createCoreMcpHost({
      store,
      dispatch: emitCommand,
      drivers,
      defaultDriver: 'external:reviewer',
    });
  }

  it('代位拒收：completed + 名册之外 + 在册 ⇒ 任务落 failed（rejectedBy 落契约，分类码 proxy_rejected）', async () => {
    const host = makeHostWithActiveDriver('external:xunji');
    const data = await call(taskRejectTool, host, {
      task_id: 'task_1',
      driver: 'external:reviewer',
      reason: '门禁没红，但复核说取证不完整',
    });

    expect(data.substitute).toBe(true);
    expect(data.previous_status).toBe('completed');
    expect(data.status).toBe('failed');
    expect(data.rejected_by).toBe('external:reviewer');
    expect(data.active_driver).toBe('external:xunji');
    expect(data.failure_code).toBe('proxy_rejected');
    expect(data.output).toContain('父会话拒收');
    expect(data.output).toContain('拒收方=external:reviewer');
    expect(data.output).toContain('活跃 driver=external:xunji');
    expect(data.mission_id).toBeNull();
    expect(data.poll).toEqual({ tool: 'stratix_task_status', args: { task_id: 'task_1' } });

    // 不是回执自说自话：世界态里的任务真的落 failed，且拒收方落了契约字段。
    const task = (store.getState().tasks ?? []).find((item) => item.id === 'task_1');
    expect(task?.status).toBe('failed');
    expect(task?.rejectedBy).toBe('external:reviewer');
    expect(task?.endedAt).toEqual(expect.any(Number));
  });

  it('reason 缺省 ⇒ 落默认标注，拒收照常成事', async () => {
    const host = makeHostWithActiveDriver('external:xunji');
    const data = await call(taskRejectTool, host, { task_id: 'task_1', driver: 'external:reviewer' });

    expect(data.status).toBe('failed');
    expect(data.output).toContain('未提供原因');
  });

  it('非 completed 的身份拒绝照旧：awaiting_approval 上名册之外仍 driver_not_active（计划面不豁免）', async () => {
    stopRuntime();
    store = makeStore([makeTask({ status: 'awaiting_approval', plan: '一、先摸底' })]);
    const runtime = createCoreRuntime({ store });
    stopRuntime = runtime.start();
    const host = makeHostWithActiveDriver('external:xunji');

    await expect(
      taskRejectTool.handler({ task_id: 'task_1', driver: 'external:reviewer' }, host)
    ).rejects.toMatchObject({ code: 'driver_not_active' });
    // 计划驳回没有被代位：任务还停在待批准。
    expect((store.getState().tasks ?? []).find((item) => item.id === 'task_1')?.status)
      .toBe('awaiting_approval');
  });

  it('completed 但项目没有显式接管过的 driver（缺省占位）⇒ 不豁免，driver_not_active', async () => {
    const drivers = createTaskDriverService(); // 从未 claim：名册只有缺省占位（updatedAt null）
    const host = createCoreMcpHost({
      store,
      dispatch: emitCommand,
      drivers,
      defaultDriver: 'external:reviewer',
    });

    await expect(
      taskRejectTool.handler({ task_id: 'task_1', driver: 'external:reviewer' }, host)
    ).rejects.toMatchObject({ code: 'driver_not_active' });
    expect((store.getState().tasks ?? []).find((item) => item.id === 'task_1')?.status)
      .toBe('completed');
  });

  it('reason 超过 200 码点 ⇒ invalid_arguments（拒收不成事）', async () => {
    const host = makeHostWithActiveDriver('external:xunji');
    const longReason = '复'.repeat(201);

    await expect(
      taskRejectTool.handler({ task_id: 'task_1', driver: 'external:reviewer', reason: longReason }, host)
    ).rejects.toMatchObject({ code: 'invalid_arguments' });
    expect((store.getState().tasks ?? []).find((item) => item.id === 'task_1')?.status)
      .toBe('completed');
  });

  it('宿主没挂 taskWriter 端口 ⇒ internal_error（绝不「在 MCP 层改状态」）', async () => {
    const drivers = createTaskDriverService();
    drivers.claim(scopeOf(null), 'external:xunji');
    const hostWithoutWriter = createCoreMcpHost({
      store,
      dispatch: emitCommand,
      drivers,
      defaultDriver: 'external:reviewer',
    });
    // 拆掉 taskWriter 端口（模拟 stdio 等无运行时宿主）：豁免已命中，执行面必须如实报错。
    const bareHost = { ...hostWithoutWriter, taskWriter: undefined } as unknown as McpHost;

    await expect(
      taskRejectTool.handler({ task_id: 'task_1', driver: 'external:reviewer' }, bareHost)
    ).rejects.toMatchObject({ code: 'internal_error' });
    expect((store.getState().tasks ?? []).find((item) => item.id === 'task_1')?.status)
      .toBe('completed');
  });
});

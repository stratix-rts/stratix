/**
 * 文件职责：派单在途挂载占位（task_1797043642850_4）的钉住测试 ——
 *   `stratix_task_assign` 受理路径的幂等键回查（SQLite await）是 handler 里唯一真实的事件循环让点：
 *   并发的 `stratix_mission_cancel` 可以在「assign 已受理、挂载任务尚未在 WorldState 物化」的间隙里
 *   读到 active=0，把受控释放口（R1d）误判成「结清」而放行叫停 —— 刚派下去的活儿连坐取消。
 *   封法：受理即占位 —— (missionId, idempotencyKey) 在回查**之前**登记成在途挂载，mountedTaskState
 *   把它计入 mounted 统计（占位天然非终态 ⇒ active>0 ⇒ 必拒）；物化成功或受理结束（try/finally）即解除。
 * 钉住的不变量：
 *   ① 占位在途 ⇒ mission_cancel 必拒（illegal_transition、**零派发**）；解除后同一编组照常放行（结清语义不放宽）；
 *   ② 真实并发时序：assign 在回查挂起时 cancel 必拒；assign 落地后真挂载照旧挡门，挂载收尾后释放口照常放行；
 *   ③ 不带幂等键的派单路径一字不动（照常落账、物化后照旧拒）。
 * 输入：真实 core 运行时（createCoreRuntime + createStore）+ core 总线（emitCommand 真路径）。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 不打桩 core —— 叫停与派单必须真的过一遍 core 状态机（否则测的是"回执长得对"）；
 *   2. 不复用全局 worldStore —— 每个用例一份隔离的 store，跑完即弃。
 */

import type { PersistedTaskRecord } from '../../../app/services/persistence/task-record-dao';
import { emitCommand } from '../../../core/bus';
import { createCoreRuntime } from '../../../core/runtime';
import { createStore, type CoreStore } from '../../../core/store';
import type { HudCommand } from '../../../core/types';
import { createCoreMcpHost } from '../context';
import { McpToolError } from '../envelope';
import {
  beginInFlightPlacement,
  endInFlightPlacement,
  missionCancelTool,
  missionCreateTool,
} from '../tools/mission';
import { taskAssignTool } from '../tools/task';
import type { McpHost, ToolSpec } from '../types';

function makeStore(): CoreStore {
  return createStore({
    characters: [
      { id: 'ch_kimi', name: 'Kimi', persona: '你是 Kimi', level: 7, experience: 120, agentKind: 'kimi' },
      { id: 'ch_codex', name: 'Codex', persona: '你是 Codex', level: 5, experience: 40, agentKind: 'codex' },
    ],
    detectedAgents: [
      { kind: 'kimi', tier: 'T1', installed: true, status: 'installed', version: '1.0.0', path: '/bin/kimi' },
    ],
    units: [
      { id: 'unit_kimi', name: 'Kimi', status: 'idle', missionId: null, power: 0, characterId: 'ch_kimi', online: true },
      { id: 'unit_codex', name: 'Codex', status: 'idle', missionId: null, power: 0, characterId: 'ch_codex', online: true },
    ],
    missions: [],
    tasks: [],
  });
}

/** 直接调 handler（绕过注册表的 schema 门）并断言它抛了 McpToolError。 */
async function toolError(
  tool: ToolSpec,
  host: McpHost,
  args: Record<string, unknown>
): Promise<McpToolError> {
  try {
    await tool.handler(args, host);
  } catch (error) {
    if (error instanceof McpToolError) return error;
    throw error;
  }
  throw new Error('应当抛错');
}

describe('stratix_mission_cancel × 派单在途占位（task_1797043642850_4 竞态窗口封堵）', () => {
  let store: CoreStore;
  let stopRuntime: () => void;

  beforeEach(() => {
    store = makeStore();
    stopRuntime = createCoreRuntime({ store }).start();
  });

  afterEach(() => {
    stopRuntime();
  });

  /** 派发捕获 host：每条 HudCommand 先记账再进真总线（core 真落账）。 */
  function captureHost(
    overrides: Parameters<typeof createCoreMcpHost>[0] = {}
  ): { host: McpHost; dispatched: HudCommand[] } {
    const dispatched: HudCommand[] = [];
    const host = createCoreMcpHost({
      store,
      dispatch: (command) => {
        dispatched.push(command);
        emitCommand(command);
      },
      ...overrides,
    });
    return { host, dispatched };
  }

  /** 建一条 running 的编组任务（auto_confirm 缺省即开 ⇒ 直接进 running）。 */
  async function runningMission(host: McpHost, title: string): Promise<string> {
    const result = await missionCreateTool.handler({ title, units: ['unit_kimi'] }, host);
    return (result.structuredContent as { data: { mission_id: string } }).data.mission_id;
  }

  function phaseOf(missionId: string): string | undefined {
    return store.getState().missions.find((mission) => mission.id === missionId)?.phase;
  }

  it('① 钉住判据：在途占位 ⇒ 释放口必拒（零派发）；解除后同一编组照常放行（结清语义不放宽）', async () => {
    const { host, dispatched } = captureHost();
    const missionId = await runningMission(host, '派单在途的编组');
    dispatched.length = 0;

    beginInFlightPlacement(missionId, 'idem_race_1');
    try {
      const error = await toolError(missionCancelTool, host, { mission_id: missionId });
      expect(error.code).toBe('illegal_transition');
      expect(error.message).toContain('排队中 1 条');
      // 零派发：窗口期一条命令都不发（修复前这里会放行 mission.cancel）。
      expect(dispatched).toHaveLength(0);
      expect(phaseOf(missionId)).toBe('running');
    } finally {
      endInFlightPlacement(missionId, 'idem_race_1');
    }

    // 解除后：0 挂载 ⇒ 真实结清 ⇒ 照常放行（占位不改变结清语义，只堵在途窗口）。
    const result = await missionCancelTool.handler({ mission_id: missionId }, host);
    const data = (result.structuredContent as { ok: boolean; data: Record<string, unknown> }).data;
    // 取消审计链（task_1797480260230_14）：解除占位后放行 —— 先派 mission.checkpoint（审计正文），再派 mission.cancel。
    expect(dispatched).toEqual([
      { type: 'mission.checkpoint', missionId, note: expect.stringContaining('来源=mission-cancel') },
      { type: 'mission.cancel', missionId },
    ]);
    expect(data).toMatchObject({
      mission_id: missionId,
      previous_phase: 'running',
      abandoned: true,
      released: true,
      mounted_tasks: { total: 0, active: 0 },
    });
    expect(phaseOf(missionId)).toBe('cancelled');
  });

  it('② 真实并发：assign 在幂等回查挂起时 cancel 必拒（零派发）；assign 落地、挂载收尾后释放口照常放行', async () => {
    let releaseLookup: () => void = () => undefined;
    const lookupGate = new Promise<PersistedTaskRecord | null>((resolve) => {
      releaseLookup = () => resolve(null);
    });
    const { host, dispatched } = captureHost({
      // 幂等回查替身：挂起，直到本测放行 —— 复现「受理已开始、落账未发生」的窗口。
      findTaskByIdempotencyKey: () => lookupGate,
    });

    const missionId = await runningMission(host, '竞态窗口里的编组');
    dispatched.length = 0;

    const assign = taskAssignTool.handler(
      {
        workspace: {},
        allowedPaths: ['src'],
        verificationCommands: ['npm test'],
        character: 'ch_kimi',
        prompt: '竞态探针',
        mission_id: missionId,
        idempotencyKey: 'idem_race_window',
      },
      host
    );
    // 驱到回查挂起点：受理门前全同步（占位已登记），派发（task.assign）尚未发生。
    await Promise.resolve();

    // 窗口内：WorldState 里还没有这条挂载任务 —— 但占位已替它占住统计位。
    expect((store.getState().tasks ?? []).some((task) => task.missionId === missionId)).toBe(false);
    const error = await toolError(missionCancelTool, host, { mission_id: missionId });
    expect(error.code).toBe('illegal_transition');
    expect(error.message).toContain('排队中 1 条');
    expect(dispatched).toHaveLength(0);
    expect(phaseOf(missionId)).toBe('running');

    // 放行回查 ⇒ assign 走完受理：派发 → core 物化（queued）→ 回执。
    releaseLookup();
    const assignResult = await assign;
    const assignData = (
      assignResult.structuredContent as { ok: boolean; data: { task_id: string } }
    ).data;
    expect(assignData.task_id).toBeTruthy();
    expect(store.getState().tasks?.find((task) => task.id === assignData.task_id)?.status).toBe(
      'queued'
    );

    // 物化后：真挂载在队 ⇒ 释放口照旧拒（不放宽结清语义）。
    const blocked = await toolError(missionCancelTool, host, { mission_id: missionId });
    expect(blocked.code).toBe('illegal_transition');
    expect(dispatched.map((command) => command.type)).toEqual(['task.assign']);

    // 挂载收尾（真路径：task.cancel 把 queued 转 cancelled）⇒ 结清 ⇒ 释放口照常放行。
    emitCommand({ type: 'task.cancel', taskId: assignData.task_id });
    expect(store.getState().tasks?.find((task) => task.id === assignData.task_id)?.status).toBe(
      'cancelled'
    );
    const result = await missionCancelTool.handler({ mission_id: missionId }, host);
    const data = (result.structuredContent as { ok: boolean; data: Record<string, unknown> }).data;
    expect(data).toMatchObject({
      mission_id: missionId,
      abandoned: true,
      released: true,
      mounted_tasks: { total: 1, active: 0 },
    });
    // capture 只记 MCP 工具的派发：task.cancel 是直接发总线（真路径收尾挂载），不进 capture。
    // 取消审计链（task_1797480260230_14）：放行路径先派 mission.checkpoint（审计正文）再派 mission.cancel。
    expect(dispatched.map((command) => command.type)).toEqual([
      'task.assign',
      'mission.checkpoint',
      'mission.cancel',
    ]);
    expect(phaseOf(missionId)).toBe('cancelled');
  });

  it('③ 回归：不带幂等键的派单路径一字不动 —— 照常落账，物化后释放口照旧挡门', async () => {
    const { host, dispatched } = captureHost();
    const missionId = await runningMission(host, '不带幂等键的编组');
    dispatched.length = 0;

    const result = await taskAssignTool.handler(
      {
        workspace: {},
        allowedPaths: ['src'],
        verificationCommands: ['npm test'],
        character: 'ch_kimi',
        prompt: '普通派单',
        mission_id: missionId,
      },
      host
    );
    expect((result.structuredContent as { ok: boolean }).ok).toBe(true);
    const mounted = (store.getState().tasks ?? []).filter((task) => task.missionId === missionId);
    expect(mounted).toHaveLength(1);
    expect(mounted[0]?.status).toBe('queued');

    const error = await toolError(missionCancelTool, host, { mission_id: missionId });
    expect(error.code).toBe('illegal_transition');
    // 零派发拒因之外，派单这条命令真发过（capture 记账）。
    expect(dispatched.map((command) => command.type)).toEqual(['task.assign']);
  });
});

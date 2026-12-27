/**
 * 文件职责：受控释放口（R1d · mission_1797038335850_21）的钉住测试 ——
 *   `stratix_mission_cancel` 对 **running / awaiting_review 且挂载任务已结清**（名下没有任何非终态的
 *   角色任务）的编组任务放行叫停：派 core 既有的 `mission.cancel`，转 cancelled 留墓碑，在制名额归还。
 * 四条主分支（SPEC 验收条目 2）：
 *   ① running + 0 挂载 ⇒ 放行（转 cancelled 留墓碑、在制名额立即归还）；
 *   ② running + 有在跑挂载 ⇒ 仍拒（illegal_transition、**零派发**、拒因说清挂载任务）；
 *   ③ 需求门放弃出口回归不破（门卡住的 running 仍走 mission.cancel，回执逐字不变）；
 *   ④ awaiting_review + 结清 ⇒ 放行。
 * 另有回归：挂载全是终态 ⇒ 放行 / draft·pending 撤掉路径不变 / 终态与不存在仍拒 / 待复核有活儿仍拒。
 * 输入：真实 core 运行时（createCoreRuntime + createStore）+ core 总线（emitCommand）+ 纯逻辑需求门账本。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 不打桩 core —— 叫停必须真的过一遍 core 状态机（否则测的是"回执长得对"）；
 *   2. 不复用全局 worldStore —— 每个用例一份隔离的 store，跑完即弃。
 */

import { buildMissionQueue, type CharacterTask, type TaskStatus } from '@stratix-rts/task-engine';

import {
  createRequirementGateLedger,
  type RequirementGateLedger,
} from '../../../app/services/requirement-gate';
import { emitCommand } from '../../../core/bus';
import { createMissionManager } from '../../../core/mission';
import { createCoreRuntime } from '../../../core/runtime';
import { createStore, type CoreStore } from '../../../core/store';
import type { HudCommand } from '../../../core/types';
import { createCoreMcpHost, type CoreMcpHostOptions } from '../context';
import { McpToolError } from '../envelope';
import { missionCancelTool, missionCreateTool } from '../tools/mission';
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

/** 账本（纯逻辑，不落盘）；时钟递增，登记先后稳定。 */
function makeGates(): RequirementGateLedger {
  let clock = 0;
  return createRequirementGateLedger({ now: () => ++clock, append: () => undefined });
}

/** 问初的澄清单（围栏代码块）：空问题清单 ⇒ 门判 passed。 */
function clarifyDelivery(questions: ReadonlyArray<{ id: string; ask: string }>): string {
  return [
    '```requirement-clarify',
    JSON.stringify({
      version: 1,
      gate: 'requirement-clarify',
      restatement: '把需求门接进 MCP',
      checklist: [
        { id: 'c1', question: '拆解带 gate 是否登记', evidence: 'mission-release-port.test.ts' },
      ],
      questions,
    }),
    '```',
  ].join('\n');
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

describe('stratix_mission_cancel · 受控释放口（R1d · mission_1797038335850_21）', () => {
  let store: CoreStore;
  let stopRuntime: () => void;

  beforeEach(() => {
    store = makeStore();
    stopRuntime = createCoreRuntime({ store }).start();
  });

  afterEach(() => {
    stopRuntime();
  });

  const makeHost = (overrides: Partial<CoreMcpHostOptions> = {}): McpHost =>
    createCoreMcpHost({ store, dispatch: emitCommand, ...overrides });

  /** 捕获派发的每一条 HudCommand（建任务那条不算）。 */
  function captureHost(overrides: Partial<CoreMcpHostOptions> = {}): {
    host: McpHost;
    dispatched: HudCommand[];
  } {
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
  async function runningMission(host: McpHost, title: string, unit = 'unit_kimi'): Promise<string> {
    const result = await missionCreateTool.handler({ title, units: [unit] }, host);
    return (result.structuredContent as { data: { mission_id: string } }).data.mission_id;
  }

  /** 在制名额（buildMissionQueue 的 inProgress 只数 confirmed / running）。 */
  function inProgress(): number {
    return buildMissionQueue(store.getState().missions, 'wsp_sandbox', 2).inProgress;
  }

  /**
   * 真实派发一条带 mission_id 的角色任务（真路径：core 的 task.assign ⇒ 落 queued）。
   * why 走真路径：排队中的挂载任务是"待批准"那一类，工具层必须能认出它。
   */
  function dispatchMountedTask(missionId: string, prompt = '跑这条活儿'): CharacterTask {
    emitCommand({ type: 'task.assign', characterId: 'ch_kimi', prompt, missionId });
    const task = (store.getState().tasks ?? []).find((item) => item.missionId === missionId);
    if (!task) throw new Error('挂载任务没派出去');
    return task;
  }

  /**
   * 直接把一条挂载任务写成指定相位。
   * why 写世界态而不是派命令：角色任务的 queued → running / completed 由 app 层执行环驱动
   * （MCP 单测没有执行环，也没有对应的 HudCommand）—— 这里要的是「世界态长这样」的那份事实，
   * 与 app 层回报后的落库形状一致。
   */
  function mountTask(
    missionId: string,
    status: TaskStatus,
    id = `task_mounted_${status}`
  ): void {
    const task: CharacterTask = {
      id,
      characterId: 'ch_kimi',
      prompt: '跑这条活儿',
      status,
      createdAt: 1,
      startedAt: status === 'queued' ? null : 1,
      endedAt:
        status === 'completed' || status === 'failed' || status === 'cancelled' ? 2 : null,
      output: '',
      missionId,
    };
    store.setState((state) => ({ ...state, tasks: [...(state.tasks ?? []), task] }));
  }

  it('① running + 挂载任务为 0 ⇒ 放行：派 mission.cancel、转 cancelled 留墓碑、在制名额立即归还', async () => {
    const { host, dispatched } = captureHost();
    const missionId = await runningMission(host, '在办但没挂活儿的编组');
    expect(inProgress()).toBe(1);
    dispatched.length = 0;

    const result = await missionCancelTool.handler({ mission_id: missionId }, host);
    const data = (result.structuredContent as { ok: boolean; data: Record<string, unknown> }).data;

    // 取消审计链（task_1797480260230_14）：放弃出口先派 mission.checkpoint（审计正文），再派 mission.cancel。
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
    // 墓碑：任务还在名册里，相位是 cancelled（不是撤掉消失）。
    expect(store.getState().missions.find((mission) => mission.id === missionId)?.phase).toBe(
      'cancelled'
    );
    // 在制名额立即归还（cancelled 是终态 ⇒ 不再计入 confirmed / running）。
    expect(inProgress()).toBe(0);
  });

  it('② running + 有在跑的挂载任务 ⇒ 仍拒：零派发、illegal_transition、拒因说清挂载任务', async () => {
    const { host, dispatched } = captureHost();
    const missionId = await runningMission(host, '还有活儿在跑的编组');
    mountTask(missionId, 'running');
    dispatched.length = 0;

    const error = await toolError(missionCancelTool, host, { mission_id: missionId });

    expect(error.code).toBe('illegal_transition');
    expect(error.message).toContain('挂载任务没收尾');
    expect(error.message).toContain('在跑 1 条');
    expect(error.message).toContain('撤任务不等于撤活儿');
    expect(error.hint).toContain('stratix_task_cancel');
    // 零派发：一条命令都不发（旧的 mission.remove 在 running 上注定被 core 拒，白跑一趟）。
    expect(dispatched).toHaveLength(0);
    expect(store.getState().missions.find((mission) => mission.id === missionId)?.phase).toBe(
      'running'
    );
  });

  it('②b running + 有排队中的挂载任务（真派发路径）⇒ 仍拒、零派发，拒因说"排队中"', async () => {
    const { host, dispatched } = captureHost();
    const missionId = await runningMission(host, '有活儿排队的编组');
    const task = dispatchMountedTask(missionId);
    expect(task.status).toBe('queued');
    expect(task.missionId).toBe(missionId);
    dispatched.length = 0;

    const error = await toolError(missionCancelTool, host, { mission_id: missionId });

    expect(error.code).toBe('illegal_transition');
    expect(error.message).toContain('排队中 1 条');
    expect(dispatched).toHaveLength(0);
    expect(store.getState().missions.find((mission) => mission.id === missionId)?.phase).toBe(
      'running'
    );
  });

  it('③ 需求门放弃出口回归不破：门卡住的 running 仍派 mission.cancel、回执逐字不变（没有 released 字段）', async () => {
    const gates = makeGates();
    const { host, dispatched } = captureHost({ requirementGates: gates });
    const missionId = await runningMission(host, '挂门的在办编组');
    gates.register({ missionId, kind: 'requirement-match' });
    dispatched.length = 0;

    const result = await missionCancelTool.handler({ mission_id: missionId }, host);
    const data = (result.structuredContent as { ok: boolean; data: Record<string, unknown> }).data;

    // 取消审计链（task_1797480260230_14）：放弃出口先派 mission.checkpoint（审计正文），再派 mission.cancel。
    expect(dispatched).toEqual([
      { type: 'mission.checkpoint', missionId, note: expect.stringContaining('来源=mission-cancel') },
      { type: 'mission.cancel', missionId },
    ]);
    expect(data['gate']).toEqual({ kind: 'requirement-match', status: 'open' });
    // R1 的回执契约逐字不变：没有受控释放口的 released 字段。
    expect(data).not.toHaveProperty('released');
    expect(String(data['note'])).toContain('放弃出口');
    expect(store.getState().missions.find((mission) => mission.id === missionId)?.phase).toBe(
      'cancelled'
    );
  });

  it('③a 门已 passed + 挂载结清 ⇒ 走受控释放口放行（回执带 gate.status=passed）', async () => {
    const gates = makeGates();
    const { host, dispatched } = captureHost({ requirementGates: gates });
    const missionId = await runningMission(host, '门已过的在办编组');
    gates.register({ missionId, kind: 'requirement-clarify' });
    gates.recordVerdict({ missionId, taskId: 'task_qimo', resultText: clarifyDelivery([]) });
    expect(gates.get(missionId)?.status).toBe('passed');
    dispatched.length = 0;

    const result = await missionCancelTool.handler({ mission_id: missionId }, host);
    const data = (result.structuredContent as { ok: boolean; data: Record<string, unknown> }).data;

    // 取消审计链（task_1797480260230_14）：放弃出口先派 mission.checkpoint（审计正文），再派 mission.cancel。
    expect(dispatched).toEqual([
      { type: 'mission.checkpoint', missionId, note: expect.stringContaining('来源=mission-cancel') },
      { type: 'mission.cancel', missionId },
    ]);
    expect(data['gate']).toEqual({ kind: 'requirement-clarify', status: 'passed' });
    expect(data).toMatchObject({ abandoned: true, released: true });
    expect(store.getState().missions.find((mission) => mission.id === missionId)?.phase).toBe(
      'cancelled'
    );
  });

  it('③b 门卡住 + 名下还有在跑的挂载任务 ⇒ 放弃出口**仍然**放行（R1 的现状不变，门优先）', async () => {
    // why 钉这一条：门卡住时不能因为"还有活儿在跑"就把出口堵死 —— 那是 R1 的现状，本单不动。
    //   也正是"manager 纵深防御不做"的证据：给 cancelMission 加"有非终态挂载就拒"的闸必然误伤这一路。
    const gates = makeGates();
    const { host, dispatched } = captureHost({ requirementGates: gates });
    const missionId = await runningMission(host, '挂门且活儿在跑的编组');
    gates.register({ missionId, kind: 'requirement-match' });
    mountTask(missionId, 'running');
    dispatched.length = 0;

    const result = await missionCancelTool.handler({ mission_id: missionId }, host);
    const data = (result.structuredContent as { ok: boolean; data: Record<string, unknown> }).data;

    // 取消审计链（task_1797480260230_14）：放弃出口先派 mission.checkpoint（审计正文），再派 mission.cancel。
    expect(dispatched).toEqual([
      { type: 'mission.checkpoint', missionId, note: expect.stringContaining('来源=mission-cancel') },
      { type: 'mission.cancel', missionId },
    ]);
    expect(data).toMatchObject({ abandoned: true, previous_phase: 'running' });
    expect(data).not.toHaveProperty('released');
    expect(store.getState().missions.find((mission) => mission.id === missionId)?.phase).toBe(
      'cancelled'
    );
  });

  it('④ awaiting_review + 挂载结清 ⇒ 放行（转 cancelled 留墓碑）', async () => {
    const { host, dispatched } = captureHost();
    const manager = createMissionManager({ store });
    const missionId = await runningMission(host, '待复核的编组');
    manager.settleMission(missionId);
    expect(
      store.getState().missions.find((mission) => mission.id === missionId)?.phase
    ).toBe('awaiting_review');
    dispatched.length = 0;

    const result = await missionCancelTool.handler({ mission_id: missionId }, host);
    const data = (result.structuredContent as { ok: boolean; data: Record<string, unknown> }).data;

    // 取消审计链（task_1797480260230_14）：放弃出口先派 mission.checkpoint（审计正文），再派 mission.cancel。
    expect(dispatched).toEqual([
      { type: 'mission.checkpoint', missionId, note: expect.stringContaining('来源=mission-cancel') },
      { type: 'mission.cancel', missionId },
    ]);
    expect(data).toMatchObject({
      abandoned: true,
      released: true,
      previous_phase: 'awaiting_review',
    });
    expect(store.getState().missions.find((mission) => mission.id === missionId)?.phase).toBe(
      'cancelled'
    );
  });

  it('④b awaiting_review + 有在跑的挂载任务 ⇒ 仍拒、零派发（待复核也不许踩掉活儿）', async () => {
    const { host, dispatched } = captureHost();
    const manager = createMissionManager({ store });
    const missionId = await runningMission(host, '待复核但活儿还在跑');
    manager.settleMission(missionId);
    mountTask(missionId, 'running');
    dispatched.length = 0;

    const error = await toolError(missionCancelTool, host, { mission_id: missionId });

    expect(error.code).toBe('illegal_transition');
    expect(error.message).toContain('挂载任务没收尾');
    expect(dispatched).toHaveLength(0);
    expect(
      store.getState().missions.find((mission) => mission.id === missionId)?.phase
    ).toBe('awaiting_review');
  });

  it('挂载任务全是终态（completed / failed / cancelled）⇒ 放行（结清口径只认非终态）', async () => {
    const { host, dispatched } = captureHost();
    const missionId = await runningMission(host, '活儿都收尾了的编组');
    mountTask(missionId, 'completed');
    mountTask(missionId, 'failed', 'task_mounted_failed');
    mountTask(missionId, 'cancelled', 'task_mounted_cancelled');
    dispatched.length = 0;

    const result = await missionCancelTool.handler({ mission_id: missionId }, host);
    const data = (result.structuredContent as { ok: boolean; data: Record<string, unknown> }).data;

    // 取消审计链（task_1797480260230_14）：放弃出口先派 mission.checkpoint（审计正文），再派 mission.cancel。
    expect(dispatched).toEqual([
      { type: 'mission.checkpoint', missionId, note: expect.stringContaining('来源=mission-cancel') },
      { type: 'mission.cancel', missionId },
    ]);
    expect(data).toMatchObject({
      released: true,
      mounted_tasks: { total: 3, active: 0 },
    });
    expect(store.getState().missions.find((mission) => mission.id === missionId)?.phase).toBe(
      'cancelled'
    );
  });

  it('draft / pending ⇒ 撤掉路径一字不变：派 mission.remove、removed=true、任务从名册消失', async () => {
    const { host, dispatched } = captureHost();
    const created = await missionCreateTool.handler(
      { title: '草稿编组', units: [], auto_confirm: false },
      host
    );
    const missionId = (created.structuredContent as { data: { mission_id: string } }).data
      .mission_id;
    dispatched.length = 0;

    const result = await missionCancelTool.handler({ mission_id: missionId }, host);
    const data = (result.structuredContent as { ok: boolean; data: Record<string, unknown> }).data;

    expect(dispatched).toEqual([{ type: 'mission.remove', missionId }]);
    expect(data).toMatchObject({ removed: true, previous_phase: 'draft' });
    expect(store.getState().missions).toHaveLength(0);
  });

  it('存在性与终态预检仍在最前：不存在的任务回 mission_not_found、墓碑回 mission_terminal', async () => {
    const { host, dispatched } = captureHost();
    const missionId = await runningMission(host, '在办的编组');

    expect((await toolError(missionCancelTool, host, { mission_id: 'mission_nope' })).code).toBe(
      'mission_not_found'
    );

    // 叫停一次留墓碑，再撤一次 ⇒ 终态不改写。
    await missionCancelTool.handler({ mission_id: missionId }, host);
    dispatched.length = 0;
    expect((await toolError(missionCancelTool, host, { mission_id: missionId })).code).toBe(
      'mission_terminal'
    );
    expect(dispatched).toHaveLength(0);
  });
});

/**
 * 文件职责：需求门依赖在 **MCP 工具面**的判定（task_1797091811197_5）——
 *   门没过（门那条被取消 / 待复核 / 还在办）⇒ 依赖它的下游编组任务**不许**确认开工，
 *   `stratix_mission_confirm` 回**可操作**的失败信封（点名门 id / 门种类 / 当前相位 + 出路），
 *   且零副作用（相位仍 pending、不建任务、门那条的相位一个字不动）。
 * 输入：真实 core 运行时（createCoreRuntime + createStore）+ core 总线（emitCommand）+ 纯逻辑需求门账本。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 不打桩 core —— 建任务 / 取消 / 确认都要真的过一遍 core 状态机；
 *   2. 不复用全局 worldStore —— 每个用例一份隔离的 store，跑完即弃；
 *   3. 不用"改 store 里的相位"造场景 —— 相位一律由 core 的命令推进（cancel / halt / settle / complete）。
 *
 * 真机证据（2026-12-08 10:41，master 5e8fe523）：G0 需求门编组任务被 core 打成 cancelled 后，
 *   依赖它的实施子任务立刻可确认（confirmed=true / phase=running / blocked_by=None）—— G0 形同虚设。
 */

import { createRequirementGateLedger, type RequirementGateLedger } from '../../../app/services/requirement-gate';
import { emitCommand } from '../../../core/bus';
import { createMissionManager } from '../../../core/mission';
import { createCoreRuntime } from '../../../core/runtime';
import { createStore, type CoreStore } from '../../../core/store';
import type { HudCommand } from '../../../core/types';
import { createCoreMcpHost, type CoreMcpHostOptions } from '../context';
import { McpToolError, type McpFailureEnvelope } from '../envelope';
import {
  missionCancelTool,
  missionCompleteTool,
  missionConfirmTool,
  missionCreateTool,
  missionHaltTool,
} from '../tools/mission';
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

/** 问初的澄清单（围栏代码块）：没有问题 ⇒ 门通过（requirement-clarify 的 passed 口径）。 */
function passedClarifyDelivery(): string {
  return [
    '```requirement-clarify',
    JSON.stringify({
      version: 1,
      gate: 'requirement-clarify',
      restatement: '把需求门接进 MCP',
      checklist: [{ id: 'c1', question: '拆解带 gate 是否登记', evidence: 'mission-gate-dependency.test.ts' }],
      questions: [],
    }),
    '```',
  ].join('\n');
}

async function createMission(host: McpHost, args: Record<string, unknown>): Promise<string> {
  const result = await missionCreateTool.handler(args, host);
  return ((result.structuredContent as { data: { mission_id: string } }).data).mission_id;
}

/** 直接调 handler（绕过注册表的 schema 门）并断言它抛了 McpToolError。 */
async function toolError(tool: ToolSpec, host: McpHost, args: Record<string, unknown>): Promise<McpToolError> {
  try {
    await tool.handler(args, host);
  } catch (error) {
    if (error instanceof McpToolError) return error;
    throw error;
  }
  throw new Error('应当抛错');
}

describe('需求门依赖：门没过 ⇒ 下游不放行（task_1797091811197_5）', () => {
  let store: CoreStore;
  let stopRuntime: () => void;
  let gates: RequirementGateLedger;
  let dispatched: HudCommand[];
  let host: McpHost;

  beforeEach(() => {
    store = makeStore();
    stopRuntime = createCoreRuntime({ store }).start();
    gates = makeGates();
    dispatched = [];
    host = createCoreMcpHost({
      store,
      requirementGates: gates,
      dispatch: (command) => {
        dispatched.push(command);
        emitCommand(command);
      },
    });
  });

  afterEach(() => {
    stopRuntime();
  });

  /** 建一条门编组任务（需求澄清门）并把它登记进账本；返回门那条的 id。 */
  async function makeGateMission(kind: 'requirement-clarify' | 'requirement-match' = 'requirement-clarify'): Promise<string> {
    const gateId = await createMission(host, {
      title: 'G0 需求澄清门',
      units: ['unit_kimi'],
      auto_confirm: true,
    });
    gates.register({ missionId: gateId, kind, parentMissionId: null, instanceId: 'wsp_sandbox' });
    return gateId;
  }

  /** 建一条依赖门那条的下游编组任务（pending 待确认）。 */
  async function makeDependent(gateId: string): Promise<string> {
    return createMission(host, {
      title: '实施子任务',
      units: ['unit_codex'],
      auto_confirm: false,
      depends_on: [gateId],
    });
  }

  function phaseOf(missionId: string): string | undefined {
    return store.getState().missions.find((mission) => mission.id === missionId)?.phase;
  }

  it('门被取消（问初交付验证失败派生：需求门放弃出口）⇒ 下游 confirm 被拒、零副作用、相位仍 pending', async () => {
    const gateId = await makeGateMission();
    const dependentId = await makeDependent(gateId);

    // 门那条：running 且挂着未通过的门 ⇒ 放弃出口（mission.cancel）⇒ cancelled。
    await missionCancelTool.handler({ mission_id: gateId }, host);
    expect(phaseOf(gateId)).toBe('cancelled');

    dispatched = [];
    const error = await toolError(missionConfirmTool, host, { mission_id: dependentId });

    // ① 可操作的失败信封：点名门 id / 门种类 / 当前相位，给出路（重派问初任务或新建门任务）。
    expect(error.code).toBe('illegal_transition');
    expect(error.retryable).toBe(false);
    expect(error.message).toContain(gateId);
    expect(error.message).toContain('requirement-clarify');
    expect(error.message).toContain('cancelled');
    expect(error.hint).toContain('重派');
    expect(error.hint).toContain('新建门任务');
    const envelope: McpFailureEnvelope = error.toEnvelope();
    expect(envelope.ok).toBe(false);
    expect(envelope.error.details).toMatchObject({
      reason: 'gate-not-passed',
      gates: [{ mission_id: gateId, kind: 'requirement-clarify', phase: 'cancelled', reason: 'gate-not-passed' }],
    });

    // ② 零副作用：没发 confirm（没开工）、相位仍 pending、没建任务、门那条的相位一个字不动。
    expect(dispatched.filter((command) => command.type === 'mission.confirm')).toHaveLength(0);
    expect(phaseOf(dependentId)).toBe('pending');
    expect(phaseOf(gateId)).toBe('cancelled');
    expect(store.getState().tasks).toHaveLength(0);
  });

  it('门被直接叫停（通用 halt 路径）⇒ 同判：下游 confirm 同样被拒', async () => {
    const gateId = await makeGateMission();
    const dependentId = await makeDependent(gateId);

    await missionHaltTool.handler({ mission_id: gateId }, host);
    expect(phaseOf(gateId)).toBe('cancelled');

    const error = await toolError(missionConfirmTool, host, { mission_id: dependentId });
    expect(error.code).toBe('illegal_transition');
    expect(error.retryable).toBe(false);
    expect(error.message).toContain(gateId);
    expect(phaseOf(dependentId)).toBe('pending');
    expect(store.getState().tasks).toHaveLength(0);
  });

  it('门还在办（running）/ 待复核（awaiting_review）⇒ 下游不放行', async () => {
    // running：门那条刚开工，还没收尾。
    const runningGate = await makeGateMission();
    const runningDependent = await makeDependent(runningGate);
    const runningError = await toolError(missionConfirmTool, host, { mission_id: runningDependent });
    expect(runningError.code).toBe('illegal_transition');
    expect(runningError.message).toContain(runningGate);
    expect(runningError.message).toContain('running');
    expect(phaseOf(runningDependent)).toBe('pending');

    // awaiting_review：活干完了、等父会话复核（复核 ≠ 门通过）。
    const reviewGate = await makeGateMission();
    const reviewDependent = await makeDependent(reviewGate);
    createMissionManager({ store }).settleMission(reviewGate);
    expect(phaseOf(reviewGate)).toBe('awaiting_review');
    const reviewError = await toolError(missionConfirmTool, host, { mission_id: reviewDependent });
    expect(reviewError.code).toBe('illegal_transition');
    expect(reviewError.message).toContain(reviewGate);
    expect(reviewError.message).toContain('awaiting_review');
    expect(phaseOf(reviewDependent)).toBe('pending');
  });

  it('门过了（done）⇒ 下游正常解锁（confirmed=true / phase=running）', async () => {
    const gateId = await makeGateMission();
    const dependentId = await makeDependent(gateId);

    // 门裁定通过 → 门那条收尾（settle → 显式关单 done）。
    gates.recordVerdict({ missionId: gateId, taskId: null, resultText: passedClarifyDelivery() });
    createMissionManager({ store }).settleMission(gateId);
    await missionCompleteTool.handler({ mission_id: gateId }, host);
    expect(phaseOf(gateId)).toBe('done');

    const result = await missionConfirmTool.handler({ mission_id: dependentId }, host);
    const data = (result.structuredContent as { ok: boolean; data: Record<string, unknown> }).data;
    expect(data.confirmed).toBe(true);
    expect(data.phase).toBe('running');
    expect(phaseOf(dependentId)).toBe('running');
  });

  it('普通依赖被取消 ⇒ 依旧解锁（回归保护：防"为放行而改判定"）', async () => {
    const plainDep = await createMission(host, {
      title: '普通前置',
      units: ['unit_kimi'],
      auto_confirm: true,
    });
    const dependentId = await createMission(host, {
      title: '下游实施',
      units: ['unit_codex'],
      auto_confirm: false,
      depends_on: [plainDep],
    });

    await missionHaltTool.handler({ mission_id: plainDep }, host);
    expect(phaseOf(plainDep)).toBe('cancelled');

    const result = await missionConfirmTool.handler({ mission_id: dependentId }, host);
    const data = (result.structuredContent as { ok: boolean; data: Record<string, unknown> }).data;
    expect(data.confirmed).toBe(true);
    expect(data.phase).toBe('running');
  });

  it('auto_confirm=true 且前置是没过门的门 ⇒ 不自动开工（停在 pending，回执报出门的事实）', async () => {
    const gateId = await makeGateMission();
    await missionCancelTool.handler({ mission_id: gateId }, host);

    const result = await missionCreateTool.handler(
      {
        title: '带门依赖的下游',
        units: ['unit_codex'],
        auto_confirm: true,
        depends_on: [gateId],
      },
      host
    );
    const data = (result.structuredContent as { ok: boolean; data: Record<string, unknown> }).data;
    expect(data.auto_confirm_applied).toBe(false);
    expect(data.phase).toBe('pending');
    expect(data.blocked_by_dependencies).toEqual([gateId]);
    expect(data.blocked_by_gates).toEqual([
      { mission_id: gateId, kind: 'requirement-clarify', phase: 'cancelled', reason: 'gate-not-passed' },
    ]);
    expect(String((data['next'] as { hint?: string } | undefined)?.hint)).toContain('重派');
  });
});

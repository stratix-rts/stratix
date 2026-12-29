/**
 * 文件职责：`stratix_mission_withdraw` 的**相位语义陷阱**单测（task_1798516859291_87 ·
 *   mission_1798516190513_131）—— pending 相位的撤回 ≠ 撤单。
 * 输入：真实 core 运行时（createCoreRuntime + createStore）+ 真实总线（emitCommand，外面包一层
 *   记录派发的 spy）+ 真实的派单失败回退（rollbackMissionOnAssignFailure）+ 真实的
 *   stratix_mission_halt（造终态）。
 * 输出：jest 断言。
 * 事故（2026-12-29，mission_1798509009035_108）：派单失败自动回退把编组任务退回 pending，父会话调
 *   stratix_mission_withdraw（本意「撤回这次派单」）；相位机把 pending 起点的 withdraw-confirm
 *   解释成撤单（落既有终态 cancelled 留墓碑，missionWithdrawLanding 单源）⇒ 编组任务无声丢失。
 * 修法（src/stratix-gateway/mcp/tools/mission.ts 的 missionWithdrawTool.handler）：pending 相位在
 *   **派发前**拒绝（illegal_transition，指向 stratix_mission_cancel），一条命令都不发；
 *   confirmed / 零挂载 running 起点的行为逐字不变；终态不可逆语义不变。
 * 禁止事项：
 *   1. 不打桩 core —— running → pending 的回归断言必须真的过一遍 core 状态机；
 *   2. 不动 core 的 pending → cancelled 撤单边（派单失败回退等直接发 core 命令的路径不受影响）；
 *   3. 不动 stratix_mission_cancel / stratix_mission_halt 的语义。
 */

import { emitCommand } from '../../../core/bus';
import { createCoreRuntime } from '../../../core/runtime';
import { createStore, type CoreStore } from '../../../core/store';
import type { CharacterTask, HudCommand, MissionView } from '../../../core/types';
import { createCoreMcpHost } from '../context';
import { McpToolError } from '../envelope';
import { rollbackMissionOnAssignFailure } from '../tools/assign-mission-rollback';
import { missionConfirmTool, missionHaltTool, missionWithdrawTool } from '../tools/mission';
import type { McpHost } from '../types';

const MISSION_ID = 'mission_1';

function makeMission(patch: Partial<MissionView> = {}): MissionView {
  return {
    id: MISSION_ID,
    title: 'withdraw 契约自测编组',
    phase: 'confirmed',
    unitIds: ['unit_kimi'],
    createdAt: 1000,
    ...patch,
  };
}

function makeStore(missions: MissionView[], tasks: CharacterTask[] = []): CoreStore {
  return createStore({
    characters: [
      { id: 'ch_kimi', name: 'Kimi', persona: '你是 Kimi', level: 7, experience: 120, agentKind: 'kimi' },
    ],
    detectedAgents: [],
    units: [
      {
        id: 'unit_kimi',
        name: 'Kimi',
        status: 'busy',
        missionId: MISSION_ID,
        power: 0,
        characterId: 'ch_kimi',
        online: true,
      },
    ],
    missions,
    tasks,
  });
}

interface WithdrawData {
  mission_id: string;
  title: string;
  previous_phase: string;
  phase: string;
  withdrawn: boolean;
  mounted_tasks: { total: number; active: Array<{ id: string; status: string }> };
  note: string;
  poll: { tool: string; args: Record<string, unknown> };
}

async function call(tool: typeof missionWithdrawTool, host: McpHost, args: Record<string, unknown>): Promise<WithdrawData> {
  const result = (await tool.handler(args, host)) as {
    structuredContent: { ok: boolean; data: WithdrawData };
  };
  expect(result.structuredContent.ok).toBe(true);
  return result.structuredContent.data;
}

/** 真总线 + 一层记录派发的 spy：拒绝路径要证明「一条命令都没发」。 */
function makeSpyHost(store: CoreStore): { host: McpHost; sent: HudCommand[] } {
  const sent: HudCommand[] = [];
  const host = createCoreMcpHost({
    store,
    dispatch: (command) => {
      sent.push(command);
      emitCommand(command);
    },
  });
  return { host, sent };
}

describe('stratix_mission_withdraw 相位陷阱闸（task_1798516859291_87）：pending 撤回 ≠ 撤单', () => {
  let store: CoreStore;
  let stopRuntime: () => void = () => {};

  /** 重建世界态并拉起真实 core 运行时（相位迁移真的过状态机）。 */
  const boot = (missions: MissionView[]): void => {
    stopRuntime();
    store = makeStore(missions);
    stopRuntime = createCoreRuntime({ store }).start();
  };
  const missionOf = () => (store.getState().missions ?? []).find((item) => item.id === MISSION_ID);
  /** 深拷贝快照：整条记录（相位 + 检查点账 + 名单）逐字比对。 */
  const snapshot = () => JSON.parse(JSON.stringify(missionOf()));

  beforeEach(() => {
    boot([makeMission()]);
  });

  afterEach(() => {
    stopRuntime();
  });

  it('pending 无显式撤单参数 ⇒ 派发前拒绝：illegal_transition，回执指向 stratix_mission_cancel，一条命令都不发', async () => {
    boot([makeMission({ phase: 'pending' })]);
    const { host, sent } = makeSpyHost(store);
    const before = snapshot();
    const noticesBefore = store.getState().notices.length;

    const rejection = (await Promise.resolve(
      missionWithdrawTool.handler({ mission_id: MISSION_ID }, host),
    ).catch((error: unknown) => error as McpToolError)) as McpToolError;
    expect(rejection).toBeInstanceOf(McpToolError);
    expect(rejection).toMatchObject({
      code: 'illegal_transition',
      message: expect.stringContaining('stratix_mission_cancel'),
      hint: expect.stringContaining('stratix_mission_cancel'),
      details: {
        code: 'mission_pending_no_confirmation_to_withdraw',
        mission_id: MISSION_ID,
        phase: 'pending',
        use_tool: 'stratix_mission_cancel',
      },
    });
    // 失败信封（模型侧实际读到的形状）：ok=false，hint / details 都带着出口指引。
    const envelope = rejection.toEnvelope();
    expect(envelope.ok).toBe(false);
    expect(envelope.error.code).toBe('illegal_transition');
    expect(envelope.error.hint).toContain('stratix_mission_cancel');
    expect(JSON.stringify(envelope)).toContain('stratix_mission_cancel');

    // 零派发：没有 withdraw-confirm 到 core ⇒ 相位机那条「pending → cancelled 撤单」边根本没被触发。
    expect(sent).toEqual([]);
    // 相位与账本一个字没动：仍是 pending、仍在名册、整条记录逐字相同、没有新 Notice。
    expect(missionOf()?.phase).toBe('pending');
    expect(missionOf()).toEqual(before);
    expect(store.getState().notices.length).toBe(noticesBefore);
  });

  it('事故重放：派单失败回退把 running 退回 pending 后，再 withdraw ⇒ 拒绝且编组仍在 pending（不再落墓碑）', async () => {
    boot([makeMission({ phase: 'running' })]);
    const { host } = makeSpyHost(store);
    // 真实回退路径（tools/assign-mission-rollback.ts）：环境侧失败 ⇒ running → pending，
    //   并留一条「派单失败回退」检查点 —— 这是事故现场里 withdraw 之前的编组状态。
    const rollback = rollbackMissionOnAssignFailure(
      host,
      MISSION_ID,
      new McpToolError('invalid_arguments', '通道熔断冷却中'),
    );
    expect(rollback.rolled_back).toBe(true);
    expect(rollback.phase).toBe('pending');
    const before = snapshot();

    // 父会话「撤回这次派单」：旧口径在这里落 cancelled 墓碑；现在派发前拒绝、零派发。
    const { host: retryHost, sent } = makeSpyHost(store);
    await expect(missionWithdrawTool.handler({ mission_id: MISSION_ID }, retryHost)).rejects.toMatchObject({
      code: 'illegal_transition',
      details: { code: 'mission_pending_no_confirmation_to_withdraw' },
    });
    expect(sent).toEqual([]);
    expect(missionOf()?.phase).toBe('pending');
    expect(missionOf()).toEqual(before);
  });

  it('重试重放：running（零挂载）第一次 withdraw 成功回 pending，重试 ⇒ 零副作用拒绝，之后 confirm 仍可开工', async () => {
    boot([makeMission({ phase: 'running' })]);
    const { host, sent } = makeSpyHost(store);
    const first = await call(missionWithdrawTool, host, { mission_id: MISSION_ID });
    expect(first.previous_phase).toBe('running');
    expect(first.phase).toBe('pending');
    expect(sent.map((item) => item.type)).toEqual(['mission.withdraw-confirm']);
    const afterFirstWithdraw = snapshot();
    sent.length = 0;

    // 调用方误判失败后的重试：旧口径 = 撤单落 cancelled；现在 = 零派发的拒绝。
    await expect(missionWithdrawTool.handler({ mission_id: MISSION_ID }, host)).rejects.toMatchObject({
      code: 'illegal_transition',
      hint: expect.stringContaining('stratix_mission_cancel'),
    });
    expect(sent).toEqual([]);
    expect(missionOf()?.phase).toBe('pending');
    expect(missionOf()).toEqual(afterFirstWithdraw);

    // 编组没有丢：回执指的 confirm 真的能把它推回 running（可逆性没有被墓碑打断）。
    const confirmed = (await missionConfirmTool.handler({ mission_id: MISSION_ID }, host)) as {
      structuredContent: { data: { phase: string } };
    };
    expect(confirmed.structuredContent.data.phase).toBe('running');
    expect(missionOf()?.phase).toBe('running');
  });

  it('running → pending 的回执逐字不变（回归保护）', async () => {
    boot([makeMission({ phase: 'running' })]);
    const data = await call(missionWithdrawTool, makeSpyHost(store).host, { mission_id: MISSION_ID });
    expect(data).toEqual({
      mission_id: MISSION_ID,
      title: 'withdraw 契约自测编组',
      previous_phase: 'running',
      phase: 'pending',
      withdrawn: true,
      mounted_tasks: { total: 0, active: [] },
      note: '确认已撤回（running → pending）：派单从未落地（名下零挂载），可用 stratix_mission_confirm 重新确认派单。',
      poll: { tool: 'stratix_mission_status', args: { mission_id: MISSION_ID } },
    });
    expect(missionOf()?.phase).toBe('pending');
  });

  it('confirmed → pending 的回执逐字不变（回归保护）', async () => {
    boot([makeMission()]);
    const data = await call(missionWithdrawTool, makeSpyHost(store).host, { mission_id: MISSION_ID });
    expect(data).toEqual({
      mission_id: MISSION_ID,
      title: 'withdraw 契约自测编组',
      previous_phase: 'confirmed',
      phase: 'pending',
      withdrawn: true,
      mounted_tasks: { total: 0, active: [] },
      note: '确认已撤回（confirmed → pending）；名下挂载任务已全部收尾，可用 stratix_mission_confirm 再次确认。',
      poll: { tool: 'stratix_mission_status', args: { mission_id: MISSION_ID } },
    });
    expect(missionOf()?.phase).toBe('pending');
  });

  it('终态不可逆：经 stratix_mission_halt 落成 cancelled 的编组再 withdraw ⇒ mission_terminal，不复活、历史不改写', async () => {
    boot([makeMission({ phase: 'pending' })]);
    const { host, sent } = makeSpyHost(store);
    await missionHaltTool.handler({ mission_id: MISSION_ID }, host);
    expect(missionOf()?.phase).toBe('cancelled');
    const tombstone = snapshot();
    sent.length = 0;

    await expect(missionWithdrawTool.handler({ mission_id: MISSION_ID }, host)).rejects.toMatchObject({
      code: 'mission_terminal',
    });
    expect(sent).toEqual([]);
    expect(missionOf()?.phase).toBe('cancelled');
    expect(missionOf()).toEqual(tombstone);
  });

  it('陷阱闸只拦 pending：draft / awaiting_review 起点仍由 core 裁决拒绝（相位不动，不是撤单）', async () => {
    for (const phase of ['draft', 'awaiting_review'] as const) {
      boot([makeMission({ phase })]);
      const before = snapshot();
      await expect(missionWithdrawTool.handler({ mission_id: MISSION_ID }, makeSpyHost(store).host)).rejects.toMatchObject({
        code: 'illegal_transition',
      });
      expect(missionOf()?.phase).toBe(phase);
      expect(missionOf()).toEqual(before);
    }
  });
});

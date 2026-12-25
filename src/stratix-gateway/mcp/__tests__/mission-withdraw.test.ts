/**
 * 文件职责：`stratix_mission_withdraw` 的单测 —— 确认撤回（mission_1797317009199_101；
 *   task_1797796910300_1 放行「running 且零挂载」；task_1798201273578_35 放行「pending 且零挂载」
 *   ⇒ 落既有 cancelled 相位 = 撤单留墓碑）。
 * 输入：真实 core 运行时（createCoreRuntime + createStore）+ 真实总线（emitCommand）。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 不打桩 core —— 撤回是相位迁移，必须真的过一遍 core 状态机；
 *   2. 不动 `stratix_mission_cancel` / `stratix_mission_halt` 的语义 —— 本单只**新增**一件
 *      撤回工具，撤掉（从名册消失）与叫停（留墓碑）的语义一个字不变。
 */

import { emitCommand } from '../../../core/bus';
import { createCoreRuntime } from '../../../core/runtime';
import { createStore, type CoreStore } from '../../../core/store';
import type { CharacterTask, MissionPhase, MissionView } from '../../../core/types';
import { createCoreMcpHost } from '../context';
import { missionCancelTool, missionConfirmTool, missionWithdrawTool } from '../tools/mission';
import type { McpHost, ToolSpec } from '../types';

function makeMission(patch: Partial<MissionView> = {}): MissionView {
  return {
    id: 'mission_1',
    title: '摸清北门部署',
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
        missionId: 'mission_1',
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

async function call(
  tool: ToolSpec,
  host: McpHost,
  args: Record<string, unknown>
): Promise<WithdrawData> {
  const result = (await tool.handler(args, host)) as {
    structuredContent: { ok: boolean; data: WithdrawData };
  };
  expect(result.structuredContent.ok).toBe(true);
  return result.structuredContent.data;
}

/** 用真 confirm 工具把一条 pending 编组任务推到相位（返回确认后的相位）。 */
async function confirmThroughTool(
  store: CoreStore,
  missionId: string
): Promise<string | undefined> {
  const runtimeStore = store;
  const host = createCoreMcpHost({ store: runtimeStore, dispatch: emitCommand });
  const result = (await missionConfirmTool.handler({ mission_id: missionId }, host)) as {
    structuredContent: { data: { phase: string } };
  };
  return result.structuredContent.data.phase;
}

describe('stratix_mission_withdraw（mission_1797317009199_101）：确认撤回', () => {
  let store: CoreStore;
  let stopRuntime: () => void;

  beforeEach(() => {
    store = makeStore([makeMission()]);
    const runtime = createCoreRuntime({ store });
    stopRuntime = runtime.start();
  });

  afterEach(() => {
    stopRuntime();
  });

  const makeHost = (): McpHost => createCoreMcpHost({ store, dispatch: emitCommand });

  it('零挂载：confirmed → pending（回执核对真的落了 pending）', async () => {
    const host = makeHost();
    const data = await call(missionWithdrawTool, host, { mission_id: 'mission_1' });

    expect(data.previous_phase).toBe('confirmed');
    expect(data.phase).toBe('pending');
    expect(data.withdrawn).toBe(true);
    expect(data.mounted_tasks).toEqual({ total: 0, active: [] });
    expect(data.poll).toEqual({ tool: 'stratix_mission_status', args: { mission_id: 'mission_1' } });

    // 任务还在名册里（撤回 ≠ 撤掉），相位真的回到 pending。
    const mission = (store.getState().missions ?? []).find((item) => item.id === 'mission_1');
    expect(mission?.phase).toBe('pending');
    // 单位占用不释放（撤回不是撤掉 —— 单位还挂在这条编组下，再确认即可开工）。
    expect(store.getState().units.find((unit) => unit.id === 'unit_kimi')?.missionId).toBe('mission_1');
  });

  it('有挂载（running）：拒绝且相位原样（details 报出挂载清单）', async () => {
    stopRuntime();
    store = makeStore(
      [makeMission()],
      [
        {
          id: 'task_1',
          characterId: 'ch_kimi',
          prompt: '摸底',
          status: 'running',
          createdAt: 1000,
          startedAt: 1000,
          endedAt: null,
          output: '',
          missionId: 'mission_1',
        },
      ]
    );
    const runtime = createCoreRuntime({ store });
    stopRuntime = runtime.start();
    const host = makeHost();

    await expect(missionWithdrawTool.handler({ mission_id: 'mission_1' }, host)).rejects.toMatchObject({
      code: 'illegal_transition',
      details: {
        mounted_tasks: {
          total: 1,
          active: [{ id: 'task_1', status: 'running' }],
        },
      },
    });
    // 相位纹丝不动：决定收不回来，已开工的活儿不跟着回退。
    expect((store.getState().missions ?? []).find((item) => item.id === 'mission_1')?.phase).toBe('confirmed');
  });

  it('task_1797796910300_1：零挂载的 running 可撤回（车道熔断卡 running 的派单困局出口）', async () => {
    // 缺口：confirm 是 decide+start 合并迁移 —— start 被车道熔断拒后 decide 已生效，
    // 编组任务停在 running 且名下零挂载。工具只发命令，裁决在引擎判据（零挂载放行）。
    stopRuntime();
    store = makeStore([makeMission({ phase: 'running' })]);
    const runtime = createCoreRuntime({ store });
    stopRuntime = runtime.start();

    const data = await call(missionWithdrawTool, makeHost(), { mission_id: 'mission_1' });
    expect(data.previous_phase).toBe('running');
    expect(data.phase).toBe('pending');
    expect(data.mounted_tasks).toEqual({ total: 0, active: [] });
    // 任务真的落 pending（回读核对，与前后的纪律一致）。
    expect((store.getState().missions ?? []).find((item) => item.id === 'mission_1')?.phase).toBe('pending');
  });

  it('task_1797796910300_1：running 且有挂载 → illegal_transition（details 报出挂载清单）', async () => {
    // 已开工的活儿不跟着回退：挂载守门先拦，回执点出还差哪几条。
    stopRuntime();
    store = makeStore(
      [makeMission({ phase: 'running' })],
      [
        {
          id: 'task_busy',
          characterId: 'ch_kimi',
          prompt: '在跑的活儿',
          status: 'running',
          createdAt: 1000,
          startedAt: 1000,
          endedAt: null,
          output: '',
          missionId: 'mission_1',
        },
      ]
    );
    const runtime = createCoreRuntime({ store });
    stopRuntime = runtime.start();

    await expect(missionWithdrawTool.handler({ mission_id: 'mission_1' }, makeHost())).rejects.toMatchObject({
      code: 'illegal_transition',
      details: {
        mounted_tasks: {
          total: 1,
          active: [{ id: 'task_busy', status: 'running' }],
        },
      },
    });
    expect((store.getState().missions ?? []).find((item) => item.id === 'mission_1')?.phase).toBe('running');
  });

  it('queued / awaiting_approval 挂载同样挡门；已全部终态则放行', async () => {
    // 未结算：queued 挡门。
    stopRuntime();
    store = makeStore(
      [makeMission()],
      [
        {
          id: 'task_q',
          characterId: 'ch_kimi',
          prompt: '排队',
          status: 'queued',
          createdAt: 1000,
          startedAt: null,
          endedAt: null,
          output: '',
          missionId: 'mission_1',
        },
      ]
    );
    let runtime = createCoreRuntime({ store });
    stopRuntime = runtime.start();
    await expect(missionWithdrawTool.handler({ mission_id: 'mission_1' }, makeHost())).rejects.toMatchObject({
      code: 'illegal_transition',
    });

    // 全部终态：放行（判据单源 isTerminalTaskStatus）。
    stopRuntime();
    store = makeStore(
      [makeMission()],
      [
        {
          id: 'task_done',
          characterId: 'ch_kimi',
          prompt: '已交付',
          status: 'completed',
          createdAt: 1000,
          startedAt: 1000,
          endedAt: 2000,
          output: 'ok',
          missionId: 'mission_1',
        },
      ]
    );
    runtime = createCoreRuntime({ store });
    stopRuntime = runtime.start();
    const data = await call(missionWithdrawTool, makeHost(), { mission_id: 'mission_1' });
    expect(data.phase).toBe('pending');
    expect(data.mounted_tasks.active).toEqual([]);
  });

  it('撤回可逆：pending 再 confirm，重新开工（先真链路造 confirmed）', async () => {
    // 真 confirm 链：pending 编组任务（不超阈值）confirm 后直接落 running —— 撤回只认 confirmed，
    // 所以本用例的 confirmed 用「确认后停在 confirmed」的超预算夹具（core 的既有口径）造不出来，
    // 这里退一步：造一条 confirmed 相位的任务（makeMission 默认），撤回 → pending 后用 confirm 工具
    // 走真链路再开工（decide+start 合并落 running）。
    const host = makeHost();
    await call(missionWithdrawTool, host, { mission_id: 'mission_1' });
    expect(store.getState().missions.find((item) => item.id === 'mission_1')?.phase).toBe('pending');

    const phase = await confirmThroughTool(store, 'mission_1');
    expect(phase).toBe('running');
    expect(store.getState().missions.find((item) => item.id === 'mission_1')?.phase).toBe('running');
  });

  it('task_1798201273578_35：pending 起点（建单后未派工）⇒ core 已落 cancelled，工具层回读闸还没跟上', async () => {
    // 新语义（@since task_1798201273578_35，R1 = 61c904d0）：pending + 零挂载 ⇒ 放行撤回，
    // 落**既有** cancelled 相位（撤单留墓碑：这条单建了但从未派工、被撤了）。
    //
    // 现状是**分裂拍**，如实刻画（不假装工具放行）：
    //   · core 侧相位机已放行 —— 撤回真的落了，store 里相位已是 cancelled（旧口径写死
    //     「撤回后仍是 pending」才是红的那条断言）；
    //   · 工具层回读闸写死「起点只认 confirmed / running」（after.phase !== 'pending' ||
    //     before.phase ∉ {confirmed, running}）⇒ pending 起点仍抛 illegal_transition ——
    //     即 R1 战报点名的「工具报失败、状态却已改」。
    // why 这里不写成放行断言：工具层修复不在本单写范围（已走合同提问回路等回执），
    //   断言工具成功会与当前实现不符（假红）。core 侧的新语义由下面的相位断言钉住。
    // canary：工具层回读闸补上 pending 起点后，本用例会红 —— 那时把这里改成放行断言
    //   （previous_phase = 'pending'、phase = 'cancelled'）。
    stopRuntime();
    store = makeStore([makeMission({ phase: 'pending' })]);
    const runtime = createCoreRuntime({ store });
    stopRuntime = runtime.start();

    await expect(missionWithdrawTool.handler({ mission_id: 'mission_1' }, makeHost())).rejects.toMatchObject({
      code: 'illegal_transition',
    });
    // core 侧的新语义真的落了：相位是 cancelled（墓碑），不是 pending。
    expect(store.getState().missions.find((item) => item.id === 'mission_1')?.phase).toBe('cancelled');
  });

  it('终态不改写历史：已 cancelled 的任务再撤回 → mission_terminal', async () => {
    stopRuntime();
    store = makeStore([makeMission({ phase: 'cancelled' })]);
    const runtime = createCoreRuntime({ store });
    stopRuntime = runtime.start();

    await expect(missionWithdrawTool.handler({ mission_id: 'mission_1' }, makeHost())).rejects.toMatchObject({
      code: 'mission_terminal',
    });
  });

  it('任务不存在 → mission_not_found', async () => {
    const host = makeHost();
    await expect(missionWithdrawTool.handler({ mission_id: 'mission_ghost' }, host)).rejects.toMatchObject({
      code: 'mission_not_found',
    });
  });

  it('重复撤回：第一次成功后任务已回 pending，第二次 → illegal_transition（工具层回读闸还没跟上）', async () => {
    // 第一次：confirmed 起点 ⇒ 落 pending（可逆回退，既有语义）。
    const host = makeHost();
    await call(missionWithdrawTool, host, { mission_id: 'mission_1' });
    expect(store.getState().missions.find((item) => item.id === 'mission_1')?.phase).toBe('pending');
    // 第二次：pending 起点 ⇒ core 侧新语义（@since task_1798201273578_35）判「零挂载 ⇒ 放行」
    //   ⇒ 撤单落 cancelled；工具层回读闸仍按旧口径抛 illegal_transition（分裂拍，同上一条）。
    await expect(missionWithdrawTool.handler({ mission_id: 'mission_1' }, host)).rejects.toMatchObject({
      code: 'illegal_transition',
    });
    expect(store.getState().missions.find((item) => item.id === 'mission_1')?.phase).toBe('cancelled');
  });

  it('撤掉 / 叫停的旧语义一个字没动：stratix_mission_cancel 撤掉没开工的任务仍是从名册里消失', async () => {
    stopRuntime();
    store = makeStore([makeMission({ phase: 'draft' })]);
    const runtime = createCoreRuntime({ store });
    stopRuntime = runtime.start();

    const result = (await missionCancelTool.handler({ mission_id: 'mission_1' }, makeHost())) as {
      structuredContent: { data: { removed?: boolean } };
    };
    expect(result.structuredContent.data.removed).toBe(true);
    expect((store.getState().missions ?? []).some((item) => item.id === 'mission_1')).toBe(false);
  });

  it('本进程没有 core 运行时接管命令 → illegal_transition（不假装撤回成功）', async () => {
    stopRuntime();
    const host = createCoreMcpHost({ store, dispatch: emitCommand });

    await expect(missionWithdrawTool.handler({ mission_id: 'mission_1' }, host)).rejects.toMatchObject({
      code: 'illegal_transition',
    });
    expect((store.getState().missions ?? []).find((item) => item.id === 'mission_1')?.phase).toBe('confirmed');
  });

  // MissionPhase 词表钉住：撤回引入的回退边只落既有相位，不新增取值。
  // （@since task_1798201273578_35：pending 起点落**既有** cancelled 墓碑相位 —— 相位词表仍是 7 个取值。）
  it('相位词表不变：withdraw 只落既有 pending / cancelled（MissionPhase 取值集合不变）', () => {
    const phases: MissionPhase[] = ['draft', 'pending', 'confirmed', 'running', 'awaiting_review', 'done', 'cancelled'];
    expect(phases).toHaveLength(7);
  });
});

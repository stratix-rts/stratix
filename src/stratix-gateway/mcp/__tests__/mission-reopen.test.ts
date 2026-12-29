/**
 * 文件职责：`stratix_mission_reopen` 的守卫单测（task_1797384993509_29）——
 *   受控重开（awaiting_review → running 返修回路）。
 * 输入：真实 core 运行时（createCoreRuntime + createStore）+ 真实总线（emitCommand）
 *   + 真实写入面（createCoreMcpHost 挂 missionWriter = 同一份 store 的 manager）。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 不打桩 core —— 重开是相位迁移，必须真的过一遍 core 状态机（含
 *      automatic-reassign-limit 的 release-manual-review 真实路径）；
 *   2. 不动 confirm / withdraw / halt 的语义 —— 本单只**新增**一件重开工具；
 *   3. 不在测试里自写一套相位判定 —— 断言全部对着 core 落库后的真实状态。
 */

import * as fs from 'fs';
import * as path from 'path';

import { emitCommand } from '../../../core/bus';
import { createMissionManager } from '../../../core/mission';
import { createCoreRuntime } from '../../../core/runtime';
import { createStore, type CoreStore } from '../../../core/store';
import { DEFAULT_EXTERNAL_TASK_DRIVER } from '../../../core/task';
import type { CharacterTask, MissionView } from '../../../core/types';
import { createCoreMcpHost, type CoreMcpHostOptions } from '../context';
import { McpToolError } from '../envelope';
import { missionReopenTool } from '../tools/mission';
import type { McpHost, ToolSpec } from '../types';

function makeMission(patch: Partial<MissionView> = {}): MissionView {
  return {
    id: 'mission_1',
    title: '摸清北门部署',
    phase: 'awaiting_review',
    unitIds: ['unit_kimi'],
    createdAt: 1000,
    ...patch,
  };
}

function makeStore(missions: MissionView[] = [], tasks: CharacterTask[] = []): CoreStore {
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
    missions,
    tasks,
  });
}

interface ReopenData {
  mission_id: string;
  title: string;
  previous_phase: string;
  phase: string;
  reopened: boolean;
  manual_review_cleared?: boolean;
  checkpoint: { note: string; at: number; count: number; limit: number };
  note: string;
  poll: { tool: string; args: Record<string, unknown> };
}

async function call(
  tool: ToolSpec,
  host: McpHost,
  args: Record<string, unknown>
): Promise<ReopenData> {
  const result = (await tool.handler(args, host)) as {
    structuredContent: { ok: boolean; data: ReopenData };
  };
  expect(result.structuredContent.ok).toBe(true);
  return result.structuredContent.data;
}

/** 调工具并断言它以某个错误码失败（返回 McpToolError 供继续断言 message / hint）。 */
async function expectToolError(
  tool: ToolSpec,
  host: McpHost,
  args: Record<string, unknown>,
  code: string
): Promise<McpToolError> {
  try {
    await tool.handler(args, host);
    throw new Error('应当抛错');
  } catch (error) {
    expect((error as McpToolError).code).toBe(code);
    return error as McpToolError;
  }
}

describe('stratix_mission_reopen（task_1797384993509_29）：受控重开', () => {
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

  const makeHost = (overrides: Partial<CoreMcpHostOptions> = {}): McpHost =>
    createCoreMcpHost({ store, dispatch: emitCommand, ...overrides });

  it('awaiting_review → running 成功：回执核对、store 相位真变、检查点含 reason 原文与操作者身份', async () => {
    const host = makeHost();
    const reason = '评审意见回来了：边界分支没覆盖，接着改';
    const data = await call(missionReopenTool, host, { mission_id: 'mission_1', reason });

    expect(data.previous_phase).toBe('awaiting_review');
    expect(data.phase).toBe('running');
    expect(data.reopened).toBe(true);
    expect(data.poll).toEqual({ tool: 'stratix_mission_status', args: { mission_id: 'mission_1' } });
    // 检查点确认（计数 / 上限）进回执。
    expect(data.checkpoint.count).toBe(1);
    expect(data.checkpoint.limit).toBe(64);

    // store 相位真的变了（不是回执好看）。
    const mission = (store.getState().missions ?? []).find((item) => item.id === 'mission_1');
    expect(mission?.phase).toBe('running');

    // 留痕：检查点里有 reason 原文、操作者身份（缺省 external:mcp）、ISO 时间。
    const notes = (mission?.checkpoints ?? []).map((item) => item.note);
    expect(notes.some((note) => note.includes(reason))).toBe(true);
    expect(notes.some((note) => note.includes(`操作者 ${DEFAULT_EXTERNAL_TASK_DRIVER}`))).toBe(true);
    expect(notes.some((note) => /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/.test(note))).toBe(true);
    expect(mission?.checkpoints?.[0]?.at).toBeGreaterThan(0);
  });

  it('defaultDriver 覆盖缺省：操作者身份用宿主的端点 driver，不是写死 external:mcp', async () => {
    const host = makeHost({ defaultDriver: 'external:xunji' });
    await call(missionReopenTool, host, { mission_id: 'mission_1', reason: '续验' });

    const mission = (store.getState().missions ?? []).find((item) => item.id === 'mission_1');
    expect(
      (mission?.checkpoints ?? []).some((item) => item.note.includes('操作者 external:xunji'))
    ).toBe(true);
  });

  it('task_id 透传：core 顺带记一条含该 id 的返修检查点（真实 reopenMission 第二参行为）', async () => {
    const host = makeHost();
    await call(missionReopenTool, host, { mission_id: 'mission_1', reason: '返修续派', task_id: 'task_re_1' });

    const mission = (store.getState().missions ?? []).find((item) => item.id === 'mission_1');
    const notes = (mission?.checkpoints ?? []).map((item) => item.note);
    // core 的返修检查点（含新任务 id）与工具的操作留痕是两条，都在。
    expect(notes.some((note) => note.includes('task_re_1') && note.includes('返修'))).toBe(true);
    expect(notes.some((note) => note.includes('操作者'))).toBe(true);
    expect(mission?.checkpoints?.length).toBe(2);
  });

  /** 经 manager 真实建单并推到指定相位（confirm 只认 pending —— 不能从种子单跳相）。 */
  function createMissionViaManager(
    manager: ReturnType<typeof createMissionManager>,
    options: { readonly tokenBudget?: { readonly estimatedTotalTokens: number; readonly thresholdTokens: number } } = {}
  ): string {
    const created = manager.createMission({ title: '重开夹具单', unitIds: ['unit_kimi'] });
    expect(created).not.toBeNull();
    const missionId = created!.id;
    if (options.tokenBudget) {
      // 超预算时 accept 停在显式确认相位（confirmed）—— manager 的既有合并语义。
      store.setState((state) => ({
        ...state,
        missions: state.missions.map((item) =>
          item.id === missionId
            ? {
                ...item,
                tokenBudget: {
                  ...options.tokenBudget!,
                  unknownEstimates: 0,
                },
              }
            : item
        ),
      }));
    }
    return missionId;
  }

  it('running 拒绝 illegal_transition（显式，不静默；相位不动）', async () => {
    const host = makeHost();
    const manager = createMissionManager({ store });
    // 真链路造 running：建单（pending）→ 确认放行（running）—— 与派单后的自动重开同一落点。
    const missionId = createMissionViaManager(manager);
    expect(manager.decideMission(missionId, 'accept')?.phase).toBe('running');

    const error = await expectToolError(
      missionReopenTool,
      host,
      { mission_id: missionId, reason: '不该重开' },
      'illegal_transition'
    );
    expect(error.message).toContain('running');
    expect(error.message).toContain('awaiting_review');

    // 拒绝不改变状态。
    const mission = (store.getState().missions ?? []).find((item) => item.id === missionId);
    expect(mission?.phase).toBe('running');
    expect(mission?.checkpoints ?? []).toEqual([]);
  });

  it('pending 拒绝 illegal_transition，hint 指路 stratix_mission_confirm', async () => {
    const host = makeHost();
    const manager = createMissionManager({ store });
    const missionId = createMissionViaManager(manager);
    expect(
      (store.getState().missions ?? []).find((item) => item.id === missionId)?.phase
    ).toBe('pending');

    const error = await expectToolError(
      missionReopenTool,
      host,
      { mission_id: missionId, reason: '还没确认过' },
      'illegal_transition'
    );
    expect(error.message).toContain('pending');
    expect(error.hint).toContain('stratix_mission_confirm');

    const mission = (store.getState().missions ?? []).find((item) => item.id === missionId);
    expect(mission?.phase).toBe('pending');
  });

  it('confirmed 拒绝 illegal_transition（确认过的没在待复核，不能跳相重开）', async () => {
    const host = makeHost();
    const manager = createMissionManager({ store });
    // 超预算时 accept 只到 confirmed（显式确认相位）—— manager 的既有合并语义。
    const missionId = createMissionViaManager(manager, {
      tokenBudget: { estimatedTotalTokens: 999_999, thresholdTokens: 1000 },
    });
    expect(manager.decideMission(missionId, 'accept')?.phase).toBe('confirmed');
    expect(
      (store.getState().missions ?? []).find((item) => item.id === missionId)?.phase
    ).toBe('confirmed');

    const error = await expectToolError(
      missionReopenTool,
      host,
      { mission_id: missionId, reason: '还没开工' },
      'illegal_transition'
    );
    expect(error.message).toContain('confirmed');
    expect(
      (store.getState().missions ?? []).find((item) => item.id === missionId)?.phase
    ).toBe('confirmed');
  });

  it('done 拒绝 mission_terminal（终态优先于相位判断，历史不改写）', async () => {
    const host = makeHost();
    const manager = createMissionManager({ store });
    const missionId = createMissionViaManager(manager);
    manager.decideMission(missionId, 'accept');
    expect(manager.settleMission(missionId)?.phase).toBe('awaiting_review');
    expect(manager.completeMission(missionId)?.phase).toBe('done');

    const error = await expectToolError(
      missionReopenTool,
      host,
      { mission_id: missionId, reason: '关了再开' },
      'mission_terminal'
    );
    expect(error.message).toContain('done');
    expect(
      (store.getState().missions ?? []).find((item) => item.id === missionId)?.phase
    ).toBe('done');
  });

  it('cancelled → pending 受控复活（原检查点保留，相位真过 core）', async () => {
    const dataDir = fs.mkdtempSync(path.join('/tmp', 'stratix-mission-reopen-'));
    try {
      const host = makeHost({ dataDir });
      const manager = createMissionManager({ store });
      const missionId = createMissionViaManager(manager);
      expect(manager.cancelMission(missionId)?.phase).toBe('cancelled');

      const data = await call(missionReopenTool, host, { mission_id: missionId, reason: '叫停了再开' });
      expect(data.previous_phase).toBe('cancelled');
      expect(data.phase).toBe('pending');
      expect((store.getState().missions ?? []).find((item) => item.id === missionId)?.phase).toBe('pending');
    } finally {
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('任务不存在 → mission_not_found', async () => {
    const host = makeHost();
    const error = await expectToolError(
      missionReopenTool,
      host,
      { mission_id: 'mission_missing', reason: '没有这条' },
      'mission_not_found'
    );
    expect(error.hint).toContain('stratix_mission_status');
  });

  it('reason 缺失 / 空白 / 超长 → invalid_arguments（缺失与空白由 requireString 挡，超长由码点门挡）', async () => {
    const host = makeHost();

    const missing = await expectToolError(
      missionReopenTool,
      host,
      { mission_id: 'mission_1' },
      'invalid_arguments'
    );
    expect(missing.message).toContain('reason');

    await expectToolError(
      missionReopenTool,
      host,
      { mission_id: 'mission_1', reason: '   ' },
      'invalid_arguments'
    );

    const tooLong = await expectToolError(
      missionReopenTool,
      host,
      { mission_id: 'mission_1', reason: '长'.repeat(501) },
      'invalid_arguments'
    );
    expect(tooLong.message).toContain('500');

    // 三个都没写进去：相位没动、没有检查点。
    const mission = (store.getState().missions ?? []).find((item) => item.id === 'mission_1');
    expect(mission?.phase).toBe('awaiting_review');
    expect(mission?.checkpoints ?? []).toEqual([]);
  });

  it('写入口缺席的宿主 → internal_error（不假装成功，不改状态）', async () => {
    // 没有 core 运行时的裸宿主：missionWriter 不挂、命令没人接管。
    const bareStore = makeStore([makeMission()]);
    const bareHost = createCoreMcpHost({ store: bareStore, dispatch: () => {} }) as McpHost & {
      missionWriter?: unknown;
    };
    const noWriterHost = Object.fromEntries(
      Object.entries(bareHost).filter(([key]) => key !== 'missionWriter')
    ) as McpHost;

    const error = await expectToolError(
      missionReopenTool,
      noWriterHost,
      { mission_id: 'mission_1', reason: '没人干活' },
      'internal_error'
    );
    expect(error.hint).toContain('/mcp');
    // 状态一个字没动。
    expect(
      (bareStore.getState().missions ?? []).find((item) => item.id === 'mission_1')?.phase
    ).toBe('awaiting_review');
    expect(bareStore.getState().missions[0]?.checkpoints ?? []).toEqual([]);
  });

  it('人工评审单（automatic-reassign-limit）：手动重开即显式放行 —— release-manual-review 真实路径回 running', async () => {
    const host = makeHost();
    const manager = createMissionManager({ store, maxAutomaticReassignments: 1 });
    const missionId = createMissionViaManager(manager);
    expect(manager.decideMission(missionId, 'accept')?.phase).toBe('running');

    // 自动重派 1 次到上限 → 第 2 次落人工评审（awaiting_review + manualReviewReason）。
    expect(manager.settleMission(missionId)?.phase).toBe('awaiting_review');
    expect(
      manager.reopenMission(missionId, 'task_auto_1', { automatic: true })?.phase
    ).toBe('running');
    expect(manager.settleMission(missionId)?.phase).toBe('awaiting_review');
    const limited = manager.reopenMission(missionId, 'task_auto_2', { automatic: true });
    expect(limited).toMatchObject({
      phase: 'awaiting_review',
      manualReviewReason: 'automatic-reassign-limit',
    });

    // 用 MCP 工具手动重开：走 core 的 release-manual-review 路径显式放行。
    const data = await call(missionReopenTool, host, {
      mission_id: missionId,
      reason: '人工评审通过：放行返修',
    });
    expect(data.phase).toBe('running');
    expect(data.manual_review_cleared).toBe(true);

    const mission = (store.getState().missions ?? []).find((item) => item.id === missionId);
    expect(mission?.phase).toBe('running');
    expect(mission?.manualReviewReason).toBeUndefined();
    // 自动计数保留（放行 ≠ 清账）—— 与 core 直调同款（token-estimate 用例同一口径）。
    expect(mission?.automaticReassignCount).toBe(1);
  });
});

describe('stratix_mission_reopen：契约与注册面', () => {
  it('schema：mission_id 与 reason 必填、reason 上限 500 码点、task_id 选填', () => {
    expect(missionReopenTool.name).toBe('stratix_mission_reopen');
    expect(missionReopenTool.domain).toBe('mission');
    expect(missionReopenTool.verb).toBe('reopen');
    expect(missionReopenTool.order).toBe(9.15);
    expect(missionReopenTool.readOnly).toBe(false);
    expect(missionReopenTool.inputSchema.required).toEqual(['mission_id', 'reason']);
    expect(missionReopenTool.inputSchema.properties?.reason?.maxLength).toBe(500);
    expect(missionReopenTool.inputSchema.properties?.reason?.minLength).toBe(1);
    expect(missionReopenTool.inputSchema.properties?.task_id).toBeDefined();
    expect(missionReopenTool.inputSchema.additionalProperties).toBe(false);
    // 描述四要素：何时用 / 何时不用 / 边界 / 错误。
    expect(missionReopenTool.description).toContain('何时用');
    expect(missionReopenTool.description).toContain('何时不用');
    expect(missionReopenTool.description).toContain('边界');
    expect(missionReopenTool.description).toContain('错误');
  });

  it('errors 词表：not_found / terminal / illegal_transition / invalid_arguments / internal_error', () => {
    expect([...missionReopenTool.errors].sort()).toEqual(
      [
        'mission_not_found',
        'mission_terminal',
        'illegal_transition',
        'invalid_arguments',
        'internal_error',
      ].sort()
    );
  });
});

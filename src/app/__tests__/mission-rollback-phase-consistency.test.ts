/**
 * 文件职责：**派单失败回退的相位与账本必须一致**（@since task_1798373071742_3 ·
 *   mission_1798359647229_41 真机实证）—— 跨层复演（core 状态机 + MCP 派单面 + 熔断门）。
 *
 * 真机事实（mission_1798359647229_41，2026-12-26/27）：一条 confirmed 的编组任务在
 *   `stratix_task_assign` 撞 `character_offline`（通道熔断）后触发派单失败回退，
 *   检查点链完整记了两步：
 *     · 1798366343297「派单失败回退（running → pending）：…错误码=character_offline…」；
 *     · 1798366343298「已撤回确认（confirmed → pending，可再次确认）」。
 *   而 `stratix_mission_status` 读回 **phase=cancelled**（终态）、`stratix_mission_withdraw`
 *   报 `mission_terminal`「已收尾（cancelled 相位）」—— 账上写着 pending、相位却是终态 cancelled，
 *   **相位与账本打架**，且没有任何一笔记录说它是怎么变过去的。
 *
 * 本文件复演这条路径并钉三件事（acceptance #2）：
 *   ① 回退后**终态是 pending**（不是 cancelled）：一条已确认、已写好 SPEC 的编组任务
 *      不该被一次派单失败静默打成终态；
 *   ② 回退后**账上最后一条检查点说的落点 = 真实相位**（禁「pending 检查点 + cancelled 终态」）；
 *   ③ 回退后**可再次确认派单**（`stratix_mission_confirm` 仍能把它推回在跑相位）。
 *
 * 输入：真 core 运行时（createCoreRuntime + emitCommand + createCoreMcpHost，不打桩 core）+
 *      熔断快照（手工注入，形状与 app 层 rateLimitSnapshot() 的投影同形）。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 不打桩 core —— 派单与相位回退都要真过一遍状态机；
 *   2. 不复用全局 worldStore —— 每个用例一份隔离 store，跑完即弃。
 */

import { emitCommand } from '../../core/bus';
import { createCoreRuntime } from '../../core/runtime';
import { createStore, type CoreStore } from '../../core/store';
import type { MissionView, WorldState } from '../../core/types';
import type { TaskRateLimitSnapshot } from '../services/task-service';
import { createCoreMcpHost } from '../../stratix-gateway/mcp/context';
import { McpToolError } from '../../stratix-gateway/mcp/envelope';
import { missionConfirmTool } from '../../stratix-gateway/mcp/tools/mission';
import { taskAssignTool } from '../../stratix-gateway/mcp/tools/task';
import type { McpHost } from '../../stratix-gateway/mcp/types';

const MISSION_ID = 'mission_1798359647229_41';
const INSTANCE = 'wsp_sandbox';

/** 角色走 kimi 通道（requiredEnv = [] —— 测试进程不需要注入凭据）。 */
const CHARACTERS = [
  { id: 'ch_offline', name: '熔断角色', persona: '熔断', level: 3, experience: 30, agentKind: 'kimi' },
];

function makeStore(startPhase: 'confirmed' | 'running' = 'running'): CoreStore {
  return createStore({
    characters: CHARACTERS as unknown as WorldState['characters'],
    detectedAgents: [
      { kind: 'kimi', tier: 'T1', installed: true, status: 'installed', version: '1.0.0', path: '/usr/local/bin/kimi' },
    ],
    units: [
      { id: 'unit_offline', name: '熔断角色', status: 'idle', missionId: null, power: 1, characterId: 'ch_offline', online: true },
    ],
    tasks: [],
    // 已确认的起点：confirm 是 decide+start 的合并迁移 ⇒ 真链路上「确认」之后编组任务在跑
    //   （真机回退留痕原文「派单失败回退（running → pending）」就是 running 起点）。
    //   两种起点各复演一遍：confirmed（决定已生效、还没起活儿）与 running（已确认在跑）。
    missions: [
      {
        id: MISSION_ID,
        title: '派单失败回退夹具',
        phase: startPhase,
        unitIds: ['unit_offline'],
        createdAt: 1,
        instanceId: INSTANCE,
      } as unknown as MissionView,
    ],
  } as unknown as Parameters<typeof createStore>[0]);
}

/** 冷却中的熔断快照（受理前熔断门会拒收这一档 ⇒ character_offline，与真机同码）。 */
function breakerSnapshot(): TaskRateLimitSnapshot {
  const now = 1_700_000_000_000;
  return {
    quotaGroups: [],
    channels: [
      {
        key: 'kimi',
        kinds: ['kimi'],
        view: {
          status: 'open',
          cooldownUntil: now + 60_000,
          failures: 1,
          quotaFailures: 1,
          generation: 1,
          restored: false,
          observation: 'healthy',
          nextHeartbeatAt: 0,
          heartbeatFailures: 0,
          lastHeartbeatAt: 0,
          lastHeartbeatOk: false,
          unavailable: false,
        },
      },
    ],
    now,
  } as unknown as TaskRateLimitSnapshot;
}

/** 账上最后一条检查点正文（相位口径只跟它对齐）。 */
function lastNote(mission: MissionView | null | undefined): string {
  const notes = mission?.checkpoints?.map((item) => item.note) ?? [];
  expect(notes.length).toBeGreaterThan(0);
  return notes[notes.length - 1];
}

/** 检查点正文里说的落点相位（「… → pending」/「… → cancelled」）。 */
function claimedLanding(note: string): string | null {
  const matched = note.match(/→\s*([a-z_]+)/);
  return matched ? matched[1] : null;
}

describe('派单失败回退的相位一致性（task_1798373071742_3 · mission_1798359647229_41）', () => {
  let store: CoreStore;
  let stopRuntime: () => void;
  let host: McpHost;

  /** 起一份隔离现场（起点相位：confirmed = 决定已生效；running = 已确认在跑 = 真机起点）。 */
  function boot(startPhase: 'confirmed' | 'running'): void {
    store = makeStore(startPhase);
    const runtime = createCoreRuntime({ store });
    stopRuntime = runtime.start();
    host = createCoreMcpHost({
      store,
      dispatch: emitCommand,
      rateLimitSnapshot: () => breakerSnapshot(),
    });
  }

  afterEach(() => {
    stopRuntime();
  });

  it.each([
    ['running', '真机起点（确认即开工 ⇒ 回退留痕原文「running → pending」）'],
    ['confirmed', '决定已生效、还没起活儿'],
  ] as const)(
    '%s 起点 + assign 失败（character_offline）⇒ 回退终态是 pending、账与相位一致、可再次 confirm',
    async (startPhase, _label) => {
      boot(startPhase);

      // 派单撞熔断门（受理前拒收 ⇒ character_offline，与真机同一错误码）。
      let thrown: McpToolError | null = null;
      try {
        await taskAssignTool.handler(
          {
            character: 'ch_offline',
            prompt: '会被熔断门拒掉的派单',
            mission_id: MISSION_ID,
            workspace: {},
            allowedPaths: ['src'],
            verificationCommands: ['npm test'],
          },
          host
        );
      } catch (error) {
        thrown = error as McpToolError;
      }
      expect(thrown).not.toBeNull();
      expect(thrown?.code).toBe('character_offline');

      // ① 回退终态是 pending（不是 cancelled）：一次派单失败不该把已确认的编组任务打成终态。
      const after = store.getState().missions?.find((item) => item.id === MISSION_ID);
      expect(after?.phase).toBe('pending');

      // ② 账上最后一条检查点说的落点 = 真实相位；禁「pending 检查点 + cancelled 终态」。
      const note = lastNote(after);
      expect(claimedLanding(note)).toBe('pending');
      expect(claimedLanding(note) === 'pending' && after?.phase === 'cancelled').toBe(false);
      // 账上写的**起点**也是真的（不许写死成 confirmed：真机起点是 running）。
      expect(note).toContain(`已撤回确认（${startPhase} → pending`);
      // 回退那一步在账上有痕（真机口径：写明为什么回退）。
      expect(
        (after?.checkpoints ?? []).map((item) => item.note).some((item) => item.includes('派单失败回退')),
      ).toBe(true);

      // ③ 可再次确认派单：confirm 仍能把它推回在跑相位（回退是可逆的，不是墓碑）。
      const confirmed = (await missionConfirmTool.handler({ mission_id: MISSION_ID }, host)) as {
        structuredContent: { data: { phase: string } };
      };
      expect(confirmed.structuredContent.data.phase).toBe('running');
      expect(store.getState().missions?.find((item) => item.id === MISSION_ID)?.phase).toBe('running');
    },
  );

  it('回退后的 pending 被再撤一次（撤单）⇒ 终态 cancelled **且账上说得清**（禁「pending 检查点 + cancelled 终态」）', async () => {
    // 真机现场（mission_1798359647229_41）：回退后编组任务在 pending；父会话对这条 pending
    //   再撤一次 ⇒ core 按「撤单」义落终态 cancelled ⇒ **改前账上零痕迹**（最后一条检查点还写着
    //   「→ pending」），相位与账本永久打架。本单把撤单那一笔记在账上 ⇒ 账与相位一致。
    boot('running');

    // 先走一遍派单失败回退（character_offline）。
    await expect(
      taskAssignTool.handler(
        {
          character: 'ch_offline',
          prompt: '会被熔断门拒掉的派单',
          mission_id: MISSION_ID,
          workspace: {},
          allowedPaths: ['src'],
          verificationCommands: ['npm test'],
        },
        host
      ),
    ).rejects.toThrow();
    expect(store.getState().missions?.find((item) => item.id === MISSION_ID)?.phase).toBe('pending');

    // 再撤一次（pending 起点 ⇒ 撤单落终态）。驱动改走 core 直接命令（@since task_1798516859291_87）：
    //   MCP 面 stratix_mission_withdraw 对 pending 在**派发前**拒绝（撤回 ≠ 撤单，指向
    //   stratix_mission_cancel；真机事故 mission_1798509009035_108），这条 core 语义
    //   （pending → cancelled 且账上留痕）改由相位机直接命令驱动 —— core 与断言逐字不动。
    //   本用例只钉**账与相位**：撤单那一笔必须在账上看得见。
    emitCommand({ type: 'mission.withdraw-confirm', missionId: MISSION_ID });

    const after = store.getState().missions?.find((item) => item.id === MISSION_ID);
    expect(after?.phase).toBe('cancelled');
    // 账上最后一条检查点说的落点 = 真实相位（不再是「pending 检查点 + cancelled 终态」）。
    const note = lastNote(after);
    expect(claimedLanding(note)).toBe('cancelled');
    expect(note).toContain('撤单（pending → cancelled');
  });
});

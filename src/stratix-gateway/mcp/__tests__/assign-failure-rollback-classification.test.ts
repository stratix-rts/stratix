/**
 * 文件职责：**派单失败回退的归因分档**（@since task_1798429805204_10 · mission_1798412611652_23）
 *   —— 「确认后不因 attach 被拒回 pending」。
 *
 * 真机事故（mission_1798411078225_3，2026-12-28 07:0x）：
 *   `stratix_mission_confirm` 确认后编组相位 = running；随后带 mission_id 的挂载尝试
 *   连续两次被**参数校验**拒收（invalid_arguments）—— 每一次拒收都触发
 *   `rollbackMissionOnAssignFailure` 的「派单失败回退」（running → pending）；
 *   第三次重试撞上挂载闸 `illegal_transition: mission_pending_not_confirmed` ——
 *   **报出来的错还把责任指错了地方**（说「你还没 confirm」，实际是系统自己把确认收回去了）。
 *
 * 本文件钉住五件事：
 *   ① 归因分档判据（`classifyAssignFailure`，单一出处）：请求形状类 vs 编组 / 环境侧；
 *   ② **事故时序复现**：confirm → 挂载被参数校验拒收（invalid_arguments）→ **编组相位保持
 *      running** → 改对参数重试 ⇒ 正常受理（**不再出现** mission_pending_not_confirmed 误报）；
 *   ③ 挂载被拒的**契约语义不变**：invalid_arguments 该拒还拒（错误码 / 零副作用逐字不变）；
 *   ④ 既有回退语义不回归：熔断拒收（character_offline）仍回 pending 且留检查点；
 *   ⑤ 编组侧矛盾（deliverable_scope_violation）仍回 pending —— 那不是「请求形状」，是
 *      「这条编组与合同互相矛盾」，回退它释放的是真·白占名额。
 *
 * 输入：真 core 运行时（createCoreRuntime + emitCommand + createCoreMcpHost，不打桩 core）。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 不打桩 core —— 派单与相位回退都要真过一遍状态机；
 *   2. 不复用全局 worldStore —— 每个用例一份隔离 store，跑完即弃；
 *   3. 不动相位机 —— 判据只有 `classifyAssignFailure`（网关面）一份。
 */

import { emitCommand } from '../../../core/bus';
import { createCoreRuntime } from '../../../core/runtime';
import { createStore, type CoreStore } from '../../../core/store';
import type { WorldState } from '../../../core/types';
import type { TaskRateLimitSnapshot } from '../../../app/services/task-service';
import { createCoreMcpHost } from '../context';
import { McpToolError } from '../envelope';
import { classifyAssignFailure, markRequestShapeFailure } from '../tools/assign-mission-rollback';
import { taskAssignTool } from '../tools/task';
import type { McpHost } from '../types';

const MISSION_ID = 'mission_1798412611652_23';

/** 事故同形状的最小世界态：一条编组任务（待确认）+ 一个在档在线角色（kimi 通道，测试进程不需要凭据）。 */
function makeStore(missions: WorldState['missions'] = []): CoreStore {
  return createStore({
    characters: [
      {
        id: 'ch_kimi',
        name: 'Kimi',
        persona: '你是 Kimi',
        level: 7,
        experience: 120,
        agentKind: 'kimi',
      },
    ],
    detectedAgents: [
      {
        kind: 'kimi',
        tier: 'T1',
        installed: true,
        status: 'installed',
        version: '1.0.0',
        path: '/usr/local/bin/kimi',
      },
    ],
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
    tasks: [],
    missions,
  });
}

function missionView(
  overrides: Partial<NonNullable<WorldState['missions']>[number]> = {},
): NonNullable<WorldState['missions']>[number] {
  return {
    id: MISSION_ID,
    title: '确认后相位回退复现夹具',
    phase: 'pending',
    unitIds: ['unit_kimi'],
    createdAt: 1,
    ...overrides,
  };
}

/** 派一次单（默认带一份合法合同；各用例按需覆盖）。 */
async function assignCall(host: McpHost, args: Record<string, unknown>): Promise<void> {
  await taskAssignTool.handler(
    {
      workspace: {},
      allowedPaths: ['src'],
      verificationCommands: ['npm test'],
      ...args,
    },
    host,
  );
}

/** 记 driver 授权调用的探针宿主（证明拒收发生在 driver 闸之前 ⇒ 不占 driver）。 */
function withDriverSpy(host: McpHost): { host: McpHost; authorizeCalls: () => number } {
  let calls = 0;
  const wrapped = Object.assign(Object.create(host) as McpHost, {
    drivers: {
      authorize: () => {
        calls += 1;
        return null;
      },
    },
  });
  return { host: wrapped, authorizeCalls: () => calls };
}

/** 冷却中的熔断快照（受理前熔断门会拒收这一档）。 */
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
          lastHeartbeatOk: null,
          unavailable: false,
        },
      },
    ],
    now,
  } as unknown as TaskRateLimitSnapshot;
}

describe('派单失败回退的归因分档（task_1798429805204_10 · mission_1798412611652_23）', () => {
  it('① 判据单源：只有显式打过「入参形状类」标记的拒收 ⇒ request_shape；其余 ⇒ mission_or_environment', () => {
    // 请求形状类：派单面的入参形状拒收点都打了标记（标记只落在错误对象上，信封不变）。
    expect(
      classifyAssignFailure(
        markRequestShapeFailure(new McpToolError('invalid_arguments', 'title 不能为空')),
      ),
    ).toBe('request_shape');
    // 没打标记的一律沿用既有回退语义（零回归由构造保证，不靠清单）。
    expect(classifyAssignFailure(new McpToolError('invalid_arguments', 'title 不能为空'))).toBe(
      'mission_or_environment',
    );
    // 编组侧：交付落点没被合同写域覆盖 —— 这条编组与合同互相矛盾。
    expect(
      classifyAssignFailure(
        new McpToolError('invalid_arguments', '漏列交付物', {
          details: { reason: 'deliverable_scope_violation', missionId: MISSION_ID },
        }),
      ),
    ).toBe('mission_or_environment');
    // 编组侧：编组 units 钉死点名角色。
    expect(
      classifyAssignFailure(
        new McpToolError('invalid_arguments', '不许改道', {
          details: { reason: 'reroute_blocked_by_mission_units', mission_id: MISSION_ID },
        }),
      ),
    ).toBe('mission_or_environment');
    // 环境侧：点名角色满载（显式 reject 策略）。
    expect(
      classifyAssignFailure(
        new McpToolError('invalid_arguments', '角色在办满载', {
          details: { reason: 'reroute_rejected' },
        }),
      ),
    ).toBe('mission_or_environment');
    // 环境侧：通道熔断（错误码不是 invalid_arguments ⇒ 受理门类）。
    expect(
      classifyAssignFailure(
        new McpToolError('character_offline', '通道熔断', {
          details: { reason: 'rate_limit_breaker_open' },
        }),
      ),
    ).toBe('mission_or_environment');
    // 认不出的异常按既有语义归「编组 / 环境侧」（不静默改账）。
    expect(classifyAssignFailure(new Error('未知异常'))).toBe('mission_or_environment');
  });

  it('② 事故时序复现：confirm → 挂载被参数校验拒收 ⇒ 相位保持 running；改对参数重试正常受理', async () => {
    const store = makeStore([missionView()]);
    const runtime = createCoreRuntime({ store });
    const stopRuntime = runtime.start();
    try {
      const host = createCoreMcpHost({ store, dispatch: emitCommand });

      // ① confirm：pending → confirmed → running（真过一遍相位机）。
      emitCommand({ type: 'mission.confirm', missionId: MISSION_ID, decision: 'accept' });
      expect(store.getState().missions?.[0]?.phase).toBe('running');

      // ② 挂载被参数校验拒收（title 空 ⇒ invalid_arguments）：**契约语义不变**（该拒还拒）。
      let thrown: McpToolError | null = null;
      try {
        await assignCall(host, {
          character: 'ch_kimi',
          prompt: '事故同形状的挂载尝试',
          mission_id: MISSION_ID,
          title: '   ',
        });
      } catch (error) {
        thrown = error as McpToolError;
      }
      expect(thrown).toBeInstanceOf(McpToolError);
      expect(thrown?.code).toBe('invalid_arguments');
      expect(String(thrown?.message)).toContain('title');

      // ③ **相位保持 running** —— 这是本次修复的核心断言（事故里它被错误地打回了 pending）。
      const after = store.getState().missions?.find((item) => item.id === MISSION_ID);
      expect(after?.phase).toBe('running');
      // 零副作用：没建出任务、没留回退检查点（相位账一个字没动）。
      expect(store.getState().tasks ?? []).toHaveLength(0);
      expect((after?.checkpoints ?? []).some((item) => item.note.includes('派单失败回退'))).toBe(false);

      // ④ 改对参数重试 ⇒ 正常受理（**不再出现** mission_pending_not_confirmed 误报）。
      await assignCall(host, {
        character: 'ch_kimi',
        prompt: '事故同形状的挂载尝试',
        mission_id: MISSION_ID,
      });
      expect(store.getState().tasks ?? []).toHaveLength(1);
      expect(store.getState().missions?.find((item) => item.id === MISSION_ID)?.phase).toBe('running');
    } finally {
      stopRuntime();
    }
  });

  it('③ 挂载被拒时编组相位不动、driver 不被占（请求形状类拒收零副作用）', async () => {
    const store = makeStore([missionView({ phase: 'running' })]);
    const runtime = createCoreRuntime({ store });
    const stopRuntime = runtime.start();
    try {
      const host = createCoreMcpHost({ store, dispatch: emitCommand });
      const { host: probed, authorizeCalls } = withDriverSpy(host);

      await expect(
        assignCall(probed, {
          character: 'ch_kimi',
          prompt: '参数写错的挂载尝试',
          mission_id: MISSION_ID,
          title: '   ',
        }),
      ).rejects.toThrow();

      expect(store.getState().missions?.find((item) => item.id === MISSION_ID)?.phase).toBe('running');
      expect(store.getState().tasks ?? []).toHaveLength(0);
      // 拒收发生在 driver 授权闸之前 ⇒ 不占 driver。
      expect(authorizeCalls()).toBe(0);
    } finally {
      stopRuntime();
    }
  });

  it('④ 既有语义不回归：熔断门拒收仍回 pending，且留一条写明原因与操作者的检查点', async () => {
    const store = makeStore([missionView({ phase: 'running' })]);
    const runtime = createCoreRuntime({ store });
    const stopRuntime = runtime.start();
    try {
      const host = createCoreMcpHost({
        store,
        dispatch: emitCommand,
        rateLimitSnapshot: () => breakerSnapshot(),
      });

      await expect(
        assignCall(host, {
          character: 'ch_kimi',
          prompt: '会被熔断门拒掉的派单',
          mission_id: MISSION_ID,
        }),
      ).rejects.toThrow();

      const after = store.getState().missions?.find((item) => item.id === MISSION_ID);
      // 白占的在制名额照旧释放（既有口径 task_1798037696563_18）。
      expect(after?.phase).toBe('pending');
      const notes = (after?.checkpoints ?? []).map((item) => item.note);
      const rollbackNote = notes.find((note) => note.includes('派单失败回退'));
      expect(rollbackNote).toBeTruthy();
      // 留痕三要素：原因（错误码 + 文案）/ 操作者 / 时间（检查点本体的 at，由 core 盖章）。
      expect(rollbackNote).toContain('错误码=character_offline');
      expect(rollbackNote).toContain('操作者=driver');
      const checkpoint = (after?.checkpoints ?? []).find((item) => item.note.includes('派单失败回退'));
      expect(typeof checkpoint?.at).toBe('number');
      expect((checkpoint?.at ?? 0)).toBeGreaterThan(0);
      // 零副作用：没建出任务。
      expect(store.getState().tasks ?? []).toHaveLength(0);
    } finally {
      stopRuntime();
    }
  });

  it('⑤ 编组侧矛盾（交付落点没被合同写域覆盖）仍回 pending —— 那不是「请求形状」', async () => {
    const store = makeStore([
      missionView({
        phase: 'running',
        brief: {
          requirements: '实现交付',
          acceptance: '测试通过',
          deliverables: '- `reports/weak-model/x.md`',
          constraints: '零副作用',
        },
      }),
    ]);
    const runtime = createCoreRuntime({ store });
    const stopRuntime = runtime.start();
    try {
      const host = createCoreMcpHost({ store, dispatch: emitCommand });

      let thrown: McpToolError | null = null;
      try {
        await assignCall(host, {
          character: 'ch_kimi',
          prompt: '交付物写范围预检',
          mission_id: MISSION_ID,
          allowedPaths: ['src'],
        });
      } catch (error) {
        thrown = error as McpToolError;
      }
      expect(thrown?.code).toBe('invalid_arguments');
      expect(thrown?.details?.reason).toBe('deliverable_scope_violation');

      // 既有语义：这条编组与合同互相矛盾 ⇒ 释放白占名额、回 pending、留检查点。
      const after = store.getState().missions?.find((item) => item.id === MISSION_ID);
      expect(after?.phase).toBe('pending');
      expect((after?.checkpoints ?? []).some((item) => item.note.includes('派单失败回退'))).toBe(true);
      expect(store.getState().tasks ?? []).toHaveLength(0);
    } finally {
      stopRuntime();
    }
  });
});

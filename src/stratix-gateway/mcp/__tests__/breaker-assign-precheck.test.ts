/**
 * 文件职责：**熔断期间的派单前置拒绝**（task_1797090875678_1）——
 *   目标角色绑定的 CLI 通道正在熔断（冷却未过）时，`stratix_task_assign` 直接拒收：
 *   可重试的错误信封 + details.retryAfterMs，**零副作用**（不建单、不起 CLI、不动编组任务相位）；
 *   非熔断 / 未挂快照口时照旧受理。
 * 输入：真实 core 运行时（createCoreRuntime + createStore）+ core 总线（emitCommand）；
 *      熔断快照：主用例接**真实熔断器开闸后的那份快照**（真执行环 + 打桩 transport 撞配额耗尽），
 *      判据注入用例用手工快照把每个分支都打一遍。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 不打桩 core —— 拒收路径也要真过一遍 core（否则测的是"抛了个错"，不是"零副作用"）；
 *   2. 不用手工快照冒充真实熔断态 —— 真实熔断那条用例接的是真执行环开闸后的那份快照；
 *   3. 不复用全局 worldStore —— 每个用例一份隔离的 store，跑完即弃。
 */

import { mkdtemp, rm } from 'fs/promises';
import os from 'os';
import path from 'path';

import { emitCommand } from '../../../core/bus';
import { createCoreRuntime } from '../../../core/runtime';
import { createStore, type CoreStore } from '../../../core/store';
import { createTaskManager } from '../../../core/task';
import type { AgentKind, WorldState } from '../../../core/types';
import type {
  RateLimitChannelSummary,
  RateLimitChannelView,
  RateLimitStatus,
  TaskRateLimitSnapshot,
  TaskTransportFactory,
} from '../../../app/services/task-service';
import { createRateLimitBreaker } from '../../../app/services/task-service';
import { createServiceTaskExecution } from '../../service/task-execution';
import { createCoreMcpHost } from '../context';
import { McpToolError } from '../envelope';
import { breakerGateBlock } from '../tools/breaker-gate';
import { taskAssignTool } from '../tools/task';
import type { McpHost } from '../types';

/** 固定时钟（熔断器注入同一口钟 ⇒ 冷却剩余可精确断言）。 */
const NOW = 1_700_000_000_000;

function makeStore(overrides: Partial<WorldState> = {}): CoreStore {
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
    missions: [],
    ...overrides,
  });
}

/** 一条通道的观察视图（其余字段按熔断器的默认形状补齐）。 */
function channelView(overrides: Partial<RateLimitChannelView> = {}): RateLimitChannelView {
  return {
    status: 'open' as RateLimitStatus,
    cooldownUntil: 0,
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
    ...overrides,
  };
}

/** 手工快照（判据注入用）—— 形状与 app 层 `rateLimitSnapshot()` 的投影逐字段同形。 */
function snapshotOf(
  channels: readonly RateLimitChannelSummary[],
  now: number = NOW
): TaskRateLimitSnapshot {
  return { quotaGroups: [], channels, now };
}

function channelOf(
  key: AgentKind,
  kinds: readonly AgentKind[],
  view: RateLimitChannelView
): RateLimitChannelSummary {
  return {
    key,
    kinds,
    view,
  };
}

async function assignCall(host: McpHost, args: Record<string, unknown>): Promise<void> {
  await taskAssignTool.handler(
    {
      workspace: {},
      allowedPaths: ['src'],
      verificationCommands: ['npm test'],
      ...args,
    },
    host
  );
}

describe('熔断期间的派单前置拒绝（task_1797090875678_1）', () => {
  describe('判据表（breakerGateBlock 纯函数）', () => {
    it('冷却中的 open ⇒ 拒，retryAfterMs = 冷却剩余（cooldownUntil - now）', () => {
      const block = breakerGateBlock(
        snapshotOf([channelOf('kimi', ['kimi'], channelView({ cooldownUntil: NOW + 3_008_000 }))]),
        'kimi'
      );
      expect(block).not.toBeNull();
      expect(block?.channel).toBe('kimi');
      expect(block?.retryAfterMs).toBe(3_008_000);
      expect(block?.cooldownUntil).toBe(NOW + 3_008_000);
      expect(block?.rateLimitKind).toBeNull();
    });

    it('closed / 没建过的通道 / 没挂快照口 / 没有 kind ⇒ 放行', () => {
      const closed = snapshotOf([channelOf('kimi', ['kimi'], channelView({ status: 'closed' }))]);
      expect(breakerGateBlock(closed, 'kimi')).toBeNull();
      expect(breakerGateBlock(snapshotOf([]), 'kimi')).toBeNull();
      expect(breakerGateBlock(undefined, 'kimi')).toBeNull();
      expect(breakerGateBlock(closed, null)).toBeNull();
    });

    it('half_open（试通在途）与冷却已过的「陈旧 open」⇒ 放行（熔断器自己会放一次探活）', () => {
      const halfOpen = snapshotOf([
        channelOf('kimi', ['kimi'], channelView({ status: 'half_open', cooldownUntil: NOW - 1 })),
      ]);
      expect(breakerGateBlock(halfOpen, 'kimi')).toBeNull();
      const staleOpen = snapshotOf([
        channelOf('kimi', ['kimi'], channelView({ status: 'open', cooldownUntil: NOW - 1 })),
      ]);
      expect(breakerGateBlock(staleOpen, 'kimi')).toBeNull();
    });

    it('配额分组：同组任一成员熔断 ⇒ 全组拒收（通道按 kinds 命中，不是按 key）', () => {
      const grouped = snapshotOf([
        channelOf('claude-code', ['claude-code', 'minimax'], channelView({ cooldownUntil: NOW + 60_000 })),
      ]);
      const block = breakerGateBlock(grouped, 'minimax');
      expect(block?.channel).toBe('claude-code');
      expect(block?.kinds).toEqual(['claude-code', 'minimax']);
      expect(block?.retryAfterMs).toBe(60_000);
      expect(breakerGateBlock(grouped, 'kimi')).toBeNull();
    });
  });

  describe('受理路径（stratix_task_assign）', () => {
    let store: CoreStore;
    let stopRuntime: () => void;

    beforeEach(() => {
      store = makeStore({
        missions: [{ id: 'mission_live_1', title: '在跑的编组', phase: 'running', unitIds: [], createdAt: 1 }],
      });
      const runtime = createCoreRuntime({ store });
      stopRuntime = runtime.start();
    });

    afterEach(() => {
      stopRuntime();
    });

    const makeHost = (snapshot?: TaskRateLimitSnapshot): McpHost =>
      createCoreMcpHost({
        store,
        dispatch: emitCommand,
        ...(snapshot ? { rateLimitSnapshot: () => snapshot } : {}),
      });

    it('通道冷却中 ⇒ 直接拒收（可重试 + retryAfterMs），任务侧零副作用（不建单）+ 编组任务回 pending（task_1798037696563_18）', async () => {
      const host = makeHost(
        snapshotOf([channelOf('kimi', ['kimi'], channelView({ cooldownUntil: NOW + 3_008_000 }))])
      );
      let thrown: McpToolError | null = null;
      try {
        await assignCall(host, {
          character: 'ch_kimi',
          prompt: '熔断中也要派单',
          mission_id: 'mission_live_1',
        });
      } catch (error) {
        thrown = error as McpToolError;
      }
      expect(thrown).toBeInstanceOf(McpToolError);
      expect(thrown?.code).toBe('character_offline');
      expect(thrown?.retryable).toBe(true);
      // retryAfterMs 来自熔断快照（cooldownUntil - now），不是另算的。
      expect(thrown?.details?.retryAfterMs).toBe(3_008_000);
      expect(thrown?.details?.channel).toBe('kimi');
      expect(thrown?.details?.reason).toBe('rate_limit_breaker_open');
      expect(String(thrown?.message)).toContain('熔断');
      expect(String(thrown?.hint)).toContain('retryAfterMs');
      // 零副作用铁律：一条单都没建（不建任务 = 不派 CLI），编组任务相位原样未动。
      expect(store.getState().tasks ?? []).toEqual([]);
      // 编组侧（@since task_1798037696563_18 更新口径）：带 mission_id 的派单被熔断门拒收 ⇒
      //   编组任务回 pending（不再 running + 零挂载白占在制名额），并留一条写明原因的审计检查点。
      //   旧口径是「不动编组相位」—— 那正是白占在制名额的成因；任务侧零副作用一字未改。
      expect(store.getState().missions?.[0]).toMatchObject({
        id: 'mission_live_1',
        phase: 'pending',
      });
      expect(
        (store.getState().missions?.[0]?.checkpoints ?? []).some((checkpoint) =>
          checkpoint.note.includes('派单失败回退')
        )
      ).toBe(true);
    });

    it('通道未熔断 ⇒ 照旧受理（任务照建）', async () => {
      const host = makeHost(
        snapshotOf([channelOf('kimi', ['kimi'], channelView({ status: 'closed' }))])
      );
      await assignCall(host, { character: 'ch_kimi', prompt: '通道正常，照旧派单' });
      expect(store.getState().tasks ?? []).toHaveLength(1);
    });

    it('没挂熔断快照口（stdio 等宿主）⇒ 行为逐字不变（照旧受理）', async () => {
      const host = makeHost();
      await assignCall(host, { character: 'ch_kimi', prompt: '没有熔断读口的宿主' });
      expect(store.getState().tasks ?? []).toHaveLength(1);
    });
  });

  describe('真实熔断器开闸（注入证据）', () => {
    const temps: string[] = [];

    afterEach(async () => {
      await Promise.all(temps.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
    });

    it('真执行环撞配额耗尽 ⇒ 熔断开闸 ⇒ MCP 派单被前置拒绝（同组成员一并拒）', async () => {
      const dataDir = await mkdtemp(path.join(os.tmpdir(), 'stratix-breaker-precheck-'));
      temps.push(dataDir);
      // 配额分组的唯一来源 = env（STRATIX_RATE_LIMIT_QUOTA_GROUPS）—— 这里显式钉住，
      // 不吃本机环境的偶然值（why 不注入 rateLimitBreaker 选项：service 执行环
      // createServiceTaskExecution 当前**不转发**那个选项，只有 env 这一条路 ⇒
      // 观察项见报告「已发现但未改」一节）。
      const previousGroups = process.env.STRATIX_RATE_LIMIT_QUOTA_GROUPS;
      process.env.STRATIX_RATE_LIMIT_QUOTA_GROUPS = 'claude-code+minimax';

      // 熔断器所在的执行环（真实熔断器 + 固定时钟 + 配额分组 claude-code+minimax）。
      const ringStore = makeStore({
        characters: [
          {
            id: 'ch_cc',
            name: 'CC',
            persona: '你是 CC',
            level: 7,
            experience: 120,
            agentKind: 'claude-code',
          },
          {
            id: 'ch_mm',
            name: 'MM',
            persona: '你是 MM',
            level: 7,
            experience: 120,
            agentKind: 'minimax',
          },
        ],
        detectedAgents: [
          { kind: 'claude-code', tier: 'T1', installed: true, status: 'installed', version: null, path: null },
          { kind: 'minimax', tier: 'T1', installed: true, status: 'installed', version: null, path: null },
        ],
      });
      const manager = createTaskManager({ store: ringStore, now: () => NOW });
      const createTransport: TaskTransportFactory = () => ({
        spawn: (): AsyncIterable<never> => ({
          [Symbol.asyncIterator]: () =>
            (async function* run(): AsyncGenerator<never> {
              yield {
                type: 'error',
                message: '上游配额耗尽（Token Plan 用量上限）',
                code: 'rate_limited',
                rateLimitKind: 'quota_exhausted',
              } as never;
            })(),
        }),
      });
      const ring = createServiceTaskExecution({
        store: ringStore,
        taskManager: manager,
        dataDir,
        createTransport,
      });
      const stopRing = ring.start();
      try {
        // 派一条单 ⇒ 打桩 transport 撞配额耗尽 ⇒ 熔断开闸（真实熔断器）。
        const failed = manager.assignTask({ characterId: 'ch_cc', prompt: '撞一次配额' });
        expect(failed).not.toBeNull();
        await new Promise<void>((resolve, reject) => {
          const deadline = Date.now() + 10_000;
          const tick = (): void => {
            const task = ringStore.getState().tasks?.find((item) => item.id === failed?.id);
            if (task?.status === 'failed') return resolve();
            if (Date.now() > deadline) return reject(new Error('任务未在 10s 内落终态'));
            setTimeout(tick, 20);
          };
          tick();
        });

        // 真实熔断态：一条通道（claude-code 组）承载两个 kind，冷却未过。
        const snapshot = ring.rateLimitSnapshot();
        const channel = snapshot.channels.find((item) => item.kinds.includes('claude-code'));
        expect(channel?.view.status).toBe('open');
        expect(channel?.view.cooldownUntil).toBeGreaterThan(snapshot.now);

        // MCP 侧：同组两个角色都被前置拒绝（一个配额 ⇒ 整组停）。
        const mcpStore = makeStore({
          characters: [
            { id: 'ch_cc', name: 'CC', persona: '你是 CC', level: 7, experience: 120, agentKind: 'claude-code' },
            { id: 'ch_mm', name: 'MM', persona: '你是 MM', level: 7, experience: 120, agentKind: 'minimax' },
          ],
          detectedAgents: [
            { kind: 'claude-code', tier: 'T1', installed: true, status: 'installed', version: null, path: null },
            { kind: 'minimax', tier: 'T1', installed: true, status: 'installed', version: null, path: null },
          ],
        });
        const runtime = createCoreRuntime({ store: mcpStore });
        const stopRuntime = runtime.start();
        try {
          const host = createCoreMcpHost({
            store: mcpStore,
            dispatch: emitCommand,
            rateLimitSnapshot: () => ring.rateLimitSnapshot(),
          });
          for (const characterId of ['ch_cc', 'ch_mm']) {
            let thrown: McpToolError | null = null;
            try {
              await assignCall(host, { character: characterId, prompt: '熔断中派单' });
            } catch (error) {
              thrown = error as McpToolError;
            }
            expect(thrown).toBeInstanceOf(McpToolError);
            expect(thrown?.code).toBe('character_offline');
            expect(thrown?.retryable).toBe(true);
            expect(thrown?.details?.channel).toBe('claude-code');
            expect(Number(thrown?.details?.retryAfterMs)).toBeGreaterThan(0);
          }
          // 零副作用：一条单都没建。
          expect(mcpStore.getState().tasks ?? []).toEqual([]);
        } finally {
          stopRuntime();
        }
      } finally {
        stopRing();
      }
    });
  });

  describe('开放期内的窗口稳定性（mission_1797712759344_10）', () => {
    /** 上游给的配额窗口（比探针首针长、比探针失败退避短 ⇒ 正是真机上会漂的那一种）。 */
    const QUOTA_WINDOW_MS = 27 * 60_000;

    it('连续 N 次试派（其间配额恢复探针失败）⇒ 报出的冷却点逐次相等，且一条单都不建', async () => {
      // 真实熔断器 + 可控时钟（不用手工快照冒充真实熔断态）。
      let at = NOW;
      const breaker = createRateLimitBreaker({
        now: () => at,
        baseCooldownMs: 60_000,
        maxCooldownMs: 30 * 60_000,
        heartbeatBaseIntervalMs: 15 * 60_000,
      });
      const admission = breaker.admit('kimi');
      breaker.settle('kimi', admission.generation, 'rate_limited', QUOTA_WINDOW_MS, {
        rateLimitKind: 'quota_exhausted',
      });
      const window0 = breaker.stateOf('kimi').cooldownUntil;
      expect(window0).toBe(NOW + QUOTA_WINDOW_MS);

      const store = makeStore({
        missions: [{ id: 'mission_live_1', title: '在跑的编组', phase: 'running', unitIds: [], createdAt: 1 }],
      });
      const runtime = createCoreRuntime({ store });
      const stopRuntime = runtime.start();
      try {
        const host = createCoreMcpHost({
          store,
          dispatch: emitCommand,
          rateLimitSnapshot: () => ({ quotaGroups: [], channels: breaker.list(), now: at }),
        });

        const cooldownUntils: number[] = [];
        const retryAts: number[] = [];
        for (let round = 0; round < 3; round += 1) {
          if (round === 1) {
            // 真机 2026-12-20 04:05:48 的那一步：探针在窗口内失败（老口径会把窗口往后拖）。
            at = breaker.nextHeartbeatAt() as number;
            const lease = breaker.claimHeartbeat();
            expect(lease).not.toBeNull();
            expect(breaker.settleHeartbeat(lease!, 'failed')).toEqual({ applied: true });
            expect(breaker.stateOf('kimi').cooldownUntil).toBe(window0);
          }
          at += 60_000; // 每次试派隔一分钟

          let thrown: McpToolError | null = null;
          try {
            await assignCall(host, { character: 'ch_kimi', prompt: '开放期内试派' });
          } catch (error) {
            thrown = error as McpToolError;
          }
          expect(thrown).toBeInstanceOf(McpToolError);
          expect(thrown?.code).toBe('character_offline');
          expect(thrown?.retryable).toBe(true);
          expect(thrown?.details?.reason).toBe('rate_limit_breaker_open');
          cooldownUntils.push(Number(thrown?.details?.cooldownUntil));
          retryAts.push(Number(thrown?.details?.retryAt));
        }

        // 冷却点逐次相等 ⇒ 派单方按同一个时刻排重试（不用追一个每次都在变的剩余秒数）。
        expect(cooldownUntils).toEqual([window0, window0, window0]);
        // details.retryAt = 下次可试时刻（绝对 ms），与冷却点同一个数。
        expect(retryAts).toEqual([window0, window0, window0]);
        // 零副作用：一条单都没建（拒绝不受理、不起 CLI、不动编组任务相位）。
        expect(store.getState().tasks ?? []).toEqual([]);
        expect(store.getState().missions?.[0]).toMatchObject({ id: 'mission_live_1', phase: 'running' });
      } finally {
        stopRuntime();
      }
    });
  });
});

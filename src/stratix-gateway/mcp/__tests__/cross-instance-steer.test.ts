/**
 * 文件职责：`stratix_task_steer` 的**跨副本**三路（补授权 / 追加指令 / 延墙钟）单测
 *   （@since task_1798725039410_7 · SPEC R2「task_steer 显式 instance_id 跨副本补授权与回执闭环」）。
 *
 * 事故背景（SPEC §任务与事故）：
 *   `wsp_world task_1798690588748_82` 在 sandbox 默认 MCP 上补授权报 task_not_found ——
 *   旧 steer 只认 `host.getWorldState()` + `state.activeInstanceId`，跨副本那条任务它根本看不见；
 *   旧路子（world-sync project.enter）曾诱发 P0，PR#241/#242 已修快照、活任务与大厅读面，
 *   **禁止再切 UI 副本绕过**。
 *
 * 本文件钉四件事（SPEC §实现要求 1/2/4/7 + §真实回归）：
 *   ① **显式 instance_id** ⇒ 三条分路都按**那一本副本**动手（任务与 driver 都按任务归属副本），
 *      而界面当前站的副本（activeInstanceId）**一个字都不改**；
 *   ② **缺省** ⇒ 旧口径逐字不变（当前活跃副本；world 的任务查不到 ⇒ task_not_found）；
 *   ③ **越权负例**：world 的 driver 没接管 ⇒ driver_not_active；显式 world 查 sandbox 的任务 id
 *      ⇒ task_not_found；底层 not-found **不被当作成功**；本进程没接跨副本执行环 ⇒
 *      internal_error（结构化拒收，不「先受理再 not-found」）；
 *   ④ **真件**：真的 core store、真的各副本镜像、真的 instance-loader 语义（整份替换）、
 *      真的执行环（task-service）、真的 MCP 宿主与工具。world 那条任务**只**在镜像里
 *      （界面切到 sandbox 之后 live store 里就没有它了 —— 这正是事故现场）。
 *
 * 不打桩的部分：任务解析、副本归属判据、driver 鉴权、墙钟锚点、合同写回（镜像桶）。
 *   打桩的部分：补授权那一条的数据面（真补授权服务 + 真 worktree + 真 G2 复验在
 *   service/__tests__/contract-question-loop-e2e.test.ts 里跑）。
 */

import { emitCommand } from '../../../core/bus';
import { createCoreRuntime } from '../../../core/runtime';
import { createStore, type CoreStore } from '../../../core/store';
import { createTaskManager } from '../../../core/task';
import {
  DEFAULT_INSTANCE_ID,
  type AgentKind,
  type CharacterTask,
  type ProjectInstanceId,
  type WorldState,
} from '../../../core/types';
import type { SpawnOptions, TransportEvent } from '../../../app/services/cli-transport/transport';
import { createTaskDriverService } from '../../../app/services/task-driver';
import { createTaskService, DEFAULT_TASK_TIMEOUT_MS } from '../../../app/services/task-service';
import {
  ensureInstanceMirror,
  readInstanceWorldState,
} from '../../../app/services/persistence/instance-loader-mirror';
import { createCoreMcpHost } from '../context';
import { McpToolError } from '../envelope';
import type { McpHost } from '../types';
import { taskSteerTool } from '../tools/task';

const SANDBOX: ProjectInstanceId = DEFAULT_INSTANCE_ID;
const WORLD: ProjectInstanceId = 'wsp_world';
const WORLD_DRIVER = 'world-driver';
const SANDBOX_DRIVER = 'sandbox-driver';

// ── 夹具 ────────────────────────────────────────────────────────────────────

/** world 那条任务（跑着；界面切到 sandbox 之后它只留在镜像桶里）。 */
function worldTask(id: string, characterId: string): CharacterTask {
  return {
    id,
    characterId,
    prompt: 'world 那本副本的活儿',
    status: 'running',
    createdAt: 1_700_000_000_000,
    startedAt: 1_700_000_000_000,
    endedAt: null,
    output: '',
    instanceId: WORLD,
    timeoutMs: 1_800_000,
  };
}

/** sandbox 那条任务（还留在 live store 里 —— 界面当前站的这本副本）。 */
function sandboxTask(id: string, characterId: string): CharacterTask {
  return {
    id,
    characterId,
    prompt: 'sandbox 的活儿',
    status: 'running',
    createdAt: 1_700_000_000_000,
    startedAt: 1_700_000_000_000,
    endedAt: null,
    output: '',
    instanceId: SANDBOX,
    timeoutMs: 1_800_000,
  };
}

function characterOf(id: string, name: string, instanceId: ProjectInstanceId) {
  return {
    id,
    name,
    persona: `你是 ${name}`,
    level: 7,
    experience: 120,
    agentKind: 'kimi' as const,
    instanceId,
  };
}

interface Harness {
  readonly host: McpHost;
  readonly store: CoreStore;
  readonly taskService: ReturnType<typeof createTaskService>;
  readonly worldTaskId: string;
  readonly sandboxTaskId: string;
  /** 补授权那一条的数据面收到的入参（断言 instance_id 真的传到了底层）。 */
  readonly authorizationInputs: Array<{ readonly taskId: string; readonly instanceId?: string }>;
  stop(): void;
}

/**
 * 双副本现场：world 在跑（执行现场在进程里），界面切到 sandbox。
 *
 * why 要真的「切副本」：跨副本事故的根因就是 core 的状态层纪律 ——
 *   一份 store 一次只装一本副本的实体 ⇒ 切走之后 world 那条任务在 live store 里**没有了**
 *   （只在各副本镜像桶里）。这里走真的 `replaceEntities`（instance-loader 的切副本语义）。
 */
async function makeCrossInstanceHarness(options: {
  /** world 的活跃 driver 是否已接管（缺省 = 已接管）。 */
  readonly claimWorldDriver?: boolean;
  /** sandbox 的活跃 driver 是否已接管（缺省 = 已接管）。 */
  readonly claimSandboxDriver?: boolean;
} = {}): Promise<Harness> {
  const worldCharacter = characterOf('ch_world', 'world 角色', WORLD);
  const sandboxCharacter = characterOf('ch_sandbox', 'sandbox 角色', SANDBOX);
  const store = createStore({
    characters: [worldCharacter, sandboxCharacter],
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
    units: [],
    activeInstanceId: WORLD,
  } as Partial<WorldState>);
  // 各副本镜像（组合根开机即装）—— 非活动副本的实体只在这里。
  ensureInstanceMirror(store);
  const runtime = createCoreRuntime({ store });
  const stopRuntime = runtime.start();
  const manager = createTaskManager({ store });
  const taskService = createTaskService({
    getState: () => store.getState(),
    taskManager: manager,
    // 通道一直挂着（被 abort 才收尾）—— 造「正在跑」这一档。
    createTransport: () => ({
      spawn: (_prompt: string, spawnOptions?: SpawnOptions): AsyncIterable<TransportEvent> => ({
        async *[Symbol.asyncIterator](): AsyncIterator<TransportEvent> {
          yield { type: 'session', sessionId: 'sess-cross-instance' };
          yield { type: 'message', text: '开工了' };
          const signal = spawnOptions?.signal;
          if (!signal) return;
          await new Promise<void>((resolve) => {
            if (signal.aborted) {
              resolve();
              return;
            }
            signal.addEventListener('abort', () => resolve(), { once: true });
          });
          yield { type: 'error', message: '调用被取消，已终止进程', code: 'aborted' };
        },
      }),
    }),
    persistTask: () => undefined,
  });
  const stopService = taskService.start();

  // world 那条任务：真跑起来（执行现场在进程里 —— 切副本不杀它）。
  const assigned = manager.assignTask({ characterId: 'ch_world', prompt: 'world 那本副本的活儿' });
  expect(assigned).not.toBeNull();
  const worldTaskId = (assigned as CharacterTask).id;
  for (let i = 0; i < 24; i += 1) await Promise.resolve();
  expect(store.getState().tasks?.find((task) => task.id === worldTaskId)?.status).toBe('running');

  // sandbox 那条任务（切副本之前派好 —— 切走之后它随 sandbox 那份快照一起进 live store）。
  const sandboxAssigned = manager.assignTask({
    characterId: 'ch_sandbox',
    prompt: 'sandbox 的活儿',
  });
  expect(sandboxAssigned).not.toBeNull();
  const sandboxTaskId = (sandboxAssigned as CharacterTask).id;
  for (let i = 0; i < 24; i += 1) await Promise.resolve();

  // 界面切到 sandbox（真的整份替换 —— 这正是「world 那条任务从 live store 里消失」的那一刻）：
  //   loader 换副本时会把**目标副本**的整份实体装进 store（instance-loader 的 load 语义）。
  store.replaceEntities({
    missions: [],
    tasks: [sandboxTask(sandboxTaskId, 'ch_sandbox')],
    sessions: [],
    characters: [sandboxCharacter],
    units: [],
  });
  store.patch({ activeInstanceId: SANDBOX });

  const drivers = createTaskDriverService();
  if (options.claimWorldDriver !== false) drivers.claim(WORLD, WORLD_DRIVER);
  if (options.claimSandboxDriver !== false) drivers.claim(SANDBOX, SANDBOX_DRIVER);

  const authorizationInputs: Array<{ readonly taskId: string; readonly instanceId?: string }> = [];
  const host: McpHost = {
    ...createCoreMcpHost({ store, dispatch: emitCommand, drivers }),
    // 跨副本那两口（组合根同款；context.ts 不在本单合同内 ⇒ 走展开注）。
    steerTaskInInstance: (taskId, instruction, by, instanceId) =>
      taskService.steerTask(taskId, instruction, by, instanceId),
    extendTaskTimeoutInInstance: (taskId, timeoutMs, reason, by, instanceId) =>
      taskService.extendTaskTimeout(taskId, timeoutMs, reason, by, undefined, instanceId),
    // 补授权那一条的数据面（真补授权服务在 service/__tests__ 的全链用例里跑）。
    authorizeTaskPaths: async (input) => {
      authorizationInputs.push({
        taskId: input.taskId,
        ...(input.instanceId !== undefined ? { instanceId: input.instanceId } : {}),
      });
      return {
        ok: true,
        taskId: input.taskId,
        taskStatus: 'running',
        addedPaths: [...input.allowedPaths],
        allowedPaths: [...input.allowedPaths],
        forbiddenPaths: [],
        at: 1_700_000_000_000,
        auditPath: '/tmp/does-not-matter.jsonl',
        workspace: { path: '/tmp/worktree', branch: 'main', baseCommit: 'abc1234' },
        g2: null,
        timeoutRenewal: {
          status: 'skipped',
          code: 'no-port',
          addedMs: null,
          requestedMs: null,
          oldDeadlineAt: null,
          newDeadlineAt: null,
          clamped: false,
          message: null,
        },
      };
    },
  };

  return {
    host,
    store,
    taskService,
    worldTaskId,
    sandboxTaskId,
    authorizationInputs,
    stop: () => {
      stopService();
      stopRuntime();
    },
  };
}

interface SteerData {
  readonly taskId: string;
  readonly mode?: string;
  readonly addedMs?: number;
  readonly oldDeadlineAt?: number;
  readonly newDeadlineAt?: number;
  readonly allowedPaths?: readonly string[];
}

async function callSteer(
  host: McpHost,
  args: Record<string, unknown>,
): Promise<SteerData> {
  const result = await taskSteerTool.handler(args, host);
  const envelope = result.structuredContent as { ok: boolean; data: SteerData };
  expect(envelope.ok).toBe(true);
  return envelope.data;
}

async function callSteerExpectError(
  host: McpHost,
  args: Record<string, unknown>,
): Promise<McpToolError> {
  try {
    await taskSteerTool.handler(args, host);
  } catch (error) {
    expect(error).toBeInstanceOf(McpToolError);
    return error as McpToolError;
  }
  throw new Error('应当抛错');
}

// ── 用例 ────────────────────────────────────────────────────────────────────

describe('跨副本 steer（SPEC R2）：显式 instance_id 对那一本副本里的任务动手', () => {
  it('① 三条分路都按那一本副本受理；界面站的副本一个字不改；world 任务不被插进 live store', async () => {
    const h = await makeCrossInstanceHarness();
    try {
      // 前置事实：world 那条任务只在镜像里（live store 里没有它 —— 事故现场）。
      expect(h.store.getState().tasks?.map((task) => task.id)).not.toContain(h.worldTaskId);
      expect(
        readInstanceWorldState(h.store, WORLD).tasks?.map((task) => task.id),
      ).toContain(h.worldTaskId);

      // —— 分路①：普通追加指令（跨副本）。
      const steered = await callSteer(h.host, {
        task_id: h.worldTaskId,
        instruction: '改成往东走',
        by: WORLD_DRIVER,
        instance_id: WORLD,
      });
      expect(steered.taskId).toBe(h.worldTaskId);
      expect(steered.mode).toBe('resume');

      // —— 分路②：墙钟延长（跨副本；只延不缩）。
      const extended = await callSteer(h.host, {
        task_id: h.worldTaskId,
        timeout_ms: 60_000,
        reason: '还要跑一会儿',
        by: WORLD_DRIVER,
        instance_id: WORLD,
      });
      expect(extended.taskId).toBe(h.worldTaskId);
      expect(extended.addedMs).toBe(60_000);
      expect(extended.newDeadlineAt!).toBeGreaterThan(extended.oldDeadlineAt!);

      // —— 分路③：补授权（跨副本；instance_id 真的传到了底层）。
      const authorized = await callSteer(h.host, {
        task_id: h.worldTaskId,
        allowed_paths: ['src/hud'],
        reason: '要写 hud 那一层',
        by: WORLD_DRIVER,
        instance_id: WORLD,
      });
      expect(authorized.taskId).toBe(h.worldTaskId);
      expect(authorized.allowedPaths).toEqual(['src/hud']);
      expect(h.authorizationInputs).toEqual([{ taskId: h.worldTaskId, instanceId: WORLD }]);

      // 界面当前站的副本**不变**（跨副本动作不改 UI 投影）。
      expect(h.store.getState().activeInstanceId).toBe(SANDBOX);
      // world 那条任务**没有**被插进 sandbox 的 live store。
      expect(h.store.getState().tasks?.map((task) => task.id)).not.toContain(h.worldTaskId);
    } finally {
      h.stop();
    }
  });

  it('② 延墙钟写回的是 world 那本副本的任务行（不是 sandbox 的 live store）', async () => {
    const h = await makeCrossInstanceHarness();
    try {
      const before = readInstanceWorldState(h.store, WORLD).tasks?.find(
        (task) => task.id === h.worldTaskId,
      );
      // 锚点必须是真的（@since task_1798733130055_10 R3 红①）：
      //   这条任务确实开工了（startedAt 是数），且派单没给硬超时（timeoutMs 缺省）
      //   ⇒ 合同墙钟按**服务缺省**记账（`task.timeoutMs ?? defaultTimeoutMs`）。
      //   why 要显式断言：原来那句 `?? 0` 把缺省吃掉了 ⇒ 锚点算成 startedAt+0，
      //   而服务按 startedAt+缺省记账 ⇒ 差值 = 缺省 + 增量（720000 而不是 120000）。
      //   那是**锚点不真**，不是实现错（实现与 task-service 的 effectiveDeadlineMs 同口径）。
      expect(typeof before?.startedAt).toBe('number');
      expect(before?.timeoutMs).toBeUndefined();
      const deadlineBefore = (before?.startedAt ?? 0) + (before?.timeoutMs ?? DEFAULT_TASK_TIMEOUT_MS);
      const extended = await callSteer(h.host, {
        task_id: h.worldTaskId,
        timeout_ms: 120_000,
        reason: '还要跑一会儿',
        by: WORLD_DRIVER,
        instance_id: WORLD,
      });
      const after = readInstanceWorldState(h.store, WORLD).tasks?.find(
        (task) => task.id === h.worldTaskId,
      );
      // 只延不缩：绝对到期时刻恰好后移 120000ms（任务行没写 timeout-ms ⇒ 走服务缺省）。
      const afterDeadline = (after?.startedAt ?? 0) + (after?.timeoutMs ?? DEFAULT_TASK_TIMEOUT_MS);
      expect(afterDeadline - deadlineBefore).toBe(120_000);
      expect(after?.timeoutMs).toBeGreaterThan(0);
      // 同一份账的另一半（服务自己算出来的到期时刻）：增量也恰好是 120000ms ——
      //   这一条不依赖测试侧对「缺省」的理解（那是服务的一口径）。
      expect(extended.newDeadlineAt! - extended.oldDeadlineAt!).toBe(120_000);
      // 界面上那本副本的任务行一个字节都没动。
      expect(h.store.getState().tasks?.some((task) => task.instanceId === WORLD)).toBe(false);
    } finally {
      h.stop();
    }
  });

  it('③ 缺省不传 instance_id ⇒ 旧口径逐字不变（当前活跃副本；world 的任务查不到）', async () => {
    const h = await makeCrossInstanceHarness();
    try {
      // world 的任务在缺省口径下**查不到**（live store 里没有它）⇒ task_not_found。
      const error = await callSteerExpectError(h.host, {
        task_id: h.worldTaskId,
        instruction: '改成往东走',
        by: WORLD_DRIVER,
      });
      expect(error.code).toBe('task_not_found');
      // 缺省口径**没有**碰跨副本那两口（没受理、没走跨副本分支）。
      expect(h.authorizationInputs).toEqual([]);
    } finally {
      h.stop();
    }
  });

  it('④ 缺省口径对「在 live store 里但不属于当前副本」的任务仍按旧文案拒（不在当前副本）', async () => {
    const h = await makeCrossInstanceHarness();
    try {
      // 造一个「world 的任务还在 live store 里」的现场（运行期写落到别的副本的实体）。
      h.store.setState((state) => ({
        ...state,
        tasks: [...(state.tasks ?? []), worldTask('task_world_residue', 'ch_world')],
      }));
      const error = await callSteerExpectError(h.host, {
        task_id: 'task_world_residue',
        instruction: '改成往东走',
        by: WORLD_DRIVER,
      });
      expect(error.code).toBe('task_not_found');
      expect(error.message).toContain('不在当前副本');
      expect(error.message).toContain(SANDBOX);
    } finally {
      h.stop();
    }
  });

  it('⑤ 越权负例：world 的 driver 没接管 ⇒ driver_not_active（driver 不是全局通行证）', async () => {
    const h = await makeCrossInstanceHarness({ claimWorldDriver: false });
    try {
      const error = await callSteerExpectError(h.host, {
        task_id: h.worldTaskId,
        instruction: '改成往东走',
        by: WORLD_DRIVER,
        instance_id: WORLD,
      });
      expect(error.code).toBe('driver_not_active');
    } finally {
      h.stop();
    }
  });

  it('⑥ 越权负例：sandbox 的 driver 不能操作 world 的任务', async () => {
    const h = await makeCrossInstanceHarness();
    try {
      // sandbox 的 driver 是 sandbox 那本副本的活跃 driver；world 那本副本的活跃 driver 是它自己。
      const error = await callSteerExpectError(h.host, {
        task_id: h.worldTaskId,
        instruction: '改成往东走',
        by: SANDBOX_DRIVER,
        instance_id: WORLD,
      });
      expect(error.code).toBe('driver_not_active');
    } finally {
      h.stop();
    }
  });

  it('⑦ 越权负例：显式 world 查 sandbox 的任务 id ⇒ task_not_found（不能借显式副本越权）', async () => {
    const h = await makeCrossInstanceHarness();
    try {
      const error = await callSteerExpectError(h.host, {
        task_id: h.sandboxTaskId,
        instruction: '改成往东走',
        by: WORLD_DRIVER,
        instance_id: WORLD,
      });
      expect(error.code).toBe('task_not_found');
    } finally {
      h.stop();
    }
  });

  it('⑧ 底层 not-found 不被当作成功（跨副本口说找不到 ⇒ 工具照实报错）', async () => {
    const h = await makeCrossInstanceHarness();
    try {
      const host: McpHost = {
        ...h.host,
        steerTaskInInstance: async () => ({
          ok: false,
          code: 'not-found' as const,
          status: null,
          message: '任务「x」不存在',
        }),
      };
      const error = await callSteerExpectError(host, {
        task_id: h.worldTaskId,
        instruction: '改成往东走',
        by: WORLD_DRIVER,
        instance_id: WORLD,
      });
      expect(error.code).toBe('task_not_found');
    } finally {
      h.stop();
    }
  });

  it('⑨ 本进程没接跨副本执行环 ⇒ 结构化拒收（internal_error），不先受理再 not_found', async () => {
    const h = await makeCrossInstanceHarness();
    try {
      const host: McpHost = {
        ...h.host,
        steerTaskInInstance: undefined,
        extendTaskTimeoutInInstance: undefined,
      };
      const steerError = await callSteerExpectError(host, {
        task_id: h.worldTaskId,
        instruction: '改成往东走',
        by: WORLD_DRIVER,
        instance_id: WORLD,
      });
      expect(steerError.code).toBe('internal_error');
      expect(steerError.message).toContain(WORLD);

      const timeoutError = await callSteerExpectError(host, {
        task_id: h.worldTaskId,
        timeout_ms: 1_000,
        reason: '还要跑一会儿',
        by: WORLD_DRIVER,
        instance_id: WORLD,
      });
      expect(timeoutError.code).toBe('internal_error');
    } finally {
      h.stop();
    }
  });

  it('⑩ 显式 instance_id = 任务归属的那本副本（沙盒那条）⇒ 受理（显式口径对活动副本同样成立）', async () => {
    const h = await makeCrossInstanceHarness();
    try {
      const steered = await callSteer(h.host, {
        task_id: h.sandboxTaskId,
        instruction: '改成往东走',
        by: SANDBOX_DRIVER,
        instance_id: SANDBOX,
      });
      expect(steered.taskId).toBe(h.sandboxTaskId);
      expect(steered.mode).toBe('resume');
      // 界面站的副本照旧不变。
      expect(h.store.getState().activeInstanceId).toBe(SANDBOX);
    } finally {
      h.stop();
    }
  });
});

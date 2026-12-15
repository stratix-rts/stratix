/**
 * 文件职责：**多实例统一调度面（N 实例）**的 MCP 层单测
 *   （@since task_1797322410195_8 · mission_1797235013353_49）。
 *
 * 本文件钉住三件事：
 *   ① **写路径参数化**（`stratix_task_assign` 的 `instance` 参数）：
 *      不给 ⇒ 回执与落点**逐字不变**；给了 ⇒ 落点必须与请求的那本副本一致，
 *      不一致 ⇒ **零副作用**拒收（character_instance_mismatch）；
 *   ② **双副本互不干扰**：两本副本各跑一条任务，一条落沙盒、一条落另一本，
 *      切副本不串味（沙盒那条在驾驶面仍读得到）；
 *   ③ **跨实例的池错峰**（`stratix_task_enqueue`）：同一个池被**别的副本**占满 ⇒
 *      错峰先拒（可重试）；只有本副本占着 ⇒ 放行（既有单副本语义逐字不变）。
 *
 * 夹具：真 core 运行时（createCoreRuntime + emitCommand）+ 真 instance-loader
 *   （切副本那一拍**真的**整份替换 store）+ 真策略对象（defaultPolicy 派生）。
 *   不 mock core —— 派单必须真的过一遍 core 状态机。
 *
 * why 用真 loader 切副本：core 的状态层纪律是「一份 store 一次只装一本副本的实体」——
 *   夹具若手工把两本副本的角色塞进同一份 store，测的就不是真机形态了。
 *   真 loader 走的那一拍（整份替换 + 显式 publish 镜像）正是「切副本不串味」的考据。
 */

import { createInstanceLoader, createInMemoryInstanceRegistry } from '../../../app/services/persistence/instance-loader';
import type { DispatchPolicyService } from '../../../app/services/dispatch-policy-service';
import { emitCommand, resetBus } from '../../../core/bus';
import { defaultPolicy, type DispatchPolicy } from '../../../core/dispatch-policy';
import { createCoreRuntime } from '../../../core/runtime';
import { createStore, type CoreStore, type EntitySnapshot } from '../../../core/store';
import {
  DEFAULT_INSTANCE_ID,
  type CharacterView,
  type ProjectInstanceId,
  type UnitView,
  type WorldState,
} from '../../../core/types';
import { createCoreMcpHost } from '../context';
import { McpToolError } from '../envelope';
import { taskAssignTool } from '../tools/task';
import { taskEnqueueTool } from '../tools/pull';
import type { McpHost } from '../types';

const T0 = 1_700_000_000_000;
const SANDBOX: ProjectInstanceId = DEFAULT_INSTANCE_ID;
const OTHER: ProjectInstanceId = 'wsp_uc_other';
const CH_SANDBOX = 'ch_zhiyun';
const CH_OTHER = 'ch_yanqing';

// ── 夹具 ────────────────────────────────────────────────────────────────────

function character(id: string, name: string, instanceId: ProjectInstanceId): CharacterView {
  return {
    id,
    name,
    persona: `${name}的人设`,
    level: 1,
    experience: 0,
    instanceId,
    roleId: null,
    agentKind: 'kimi',
  };
}

function unit(id: string, name: string, characterId: string, instanceId: ProjectInstanceId): UnitView {
  return { id, name, status: 'idle', missionId: null, power: 0, characterId, instanceId };
}

/** 某副本的整份实体（切副本时被整份替换的那一份）。 */
function entitiesOf(instanceId: ProjectInstanceId, label: string): EntitySnapshot {
  return {
    characters: [character(`ch_${label}`, label, instanceId)],
    units: [unit(`un_${label}`, label, `ch_${label}`, instanceId)],
    missions: [],
    tasks: [],
    sessions: [],
  };
}

function applyEntities(state: WorldState, entities: EntitySnapshot): WorldState {
  return {
    ...state,
    missions: [...entities.missions],
    tasks: [...entities.tasks],
    sessions: [...entities.sessions],
    characters: [...entities.characters],
    units: [...entities.units],
  };
}

/** 装一份「装着某副本实体」的 store（开机恢复后的样子）。 */
function storeWith(instanceId: ProjectInstanceId, label: string): CoreStore {
  const store = createStore();
  store.setState((state) => ({
    ...applyEntities(state, entitiesOf(instanceId, label)),
    activeInstanceId: instanceId,
    // 检出位：角色的守门要过「绑了 agent」与「CLI 已检出」两关（与真机同款口径）。
    detectedAgents: [
      { kind: 'kimi', tier: 'T1', installed: true, status: 'installed', version: '1.0.0', path: '/usr/local/bin/kimi' },
    ],
  }));
  return store;
}

/** 「界面切副本」：走**真的** instance-loader（load = 整份替换 store）。 */
async function switchCopy(store: CoreStore, target: ProjectInstanceId, label: string): Promise<void> {
  const registry = createInMemoryInstanceRegistry([
    {
      instanceId: SANDBOX,
      projectId: 'spx_sandbox',
      path: '/tmp/sandbox',
      title: '默认沙盒',
      lastOpenedAt: T0,
      pinned: false,
      archived: false,
      status: 'idle',
      sandbox: true,
    },
    {
      instanceId: OTHER,
      projectId: 'spx_other',
      path: '/tmp/other',
      title: '另一本副本',
      lastOpenedAt: T0,
      pinned: false,
      archived: false,
      status: 'idle',
      sandbox: false,
    },
  ]);
  const loader = createInstanceLoader({
    store,
    registry,
    source: {
      read: async (instanceId) => entitiesOf(instanceId, instanceId === SANDBOX ? 'zhiyun' : 'yanqing'),
    },
    pathExists: () => true,
  });
  const result = await loader.load(target);
  expect(result.ok).toBe(true);
  store.patch({ activeInstanceId: target });
  void label;
}

/** 一份带两个池的策略（qwen 并发 1 / glm 并发 2）。 */
function policyWithPools(): DispatchPolicy {
  const base = defaultPolicy();
  return {
    ...base,
    pools: {
      qwen: { modelFamilies: ['qwen'], concurrency: 1 },
      glm: { modelFamilies: ['glm'], concurrency: 2 },
    },
    priority: { default: ['qwen', 'glm'], byKind: {} },
  };
}

/** 只读策略面（夹具）：get 给一份固定的生效策略（判据只读它，不写）。 */
function policyServiceOf(policy: DispatchPolicy): DispatchPolicyService {
  return {
    get: () => ({ policy, source: 'file', problem: null }),
    preview: () => {
      throw new Error('本夹具不写策略');
    },
    set: () => {
      throw new Error('本夹具不写策略');
    },
  } as unknown as DispatchPolicyService;
}

// ── 用例 ────────────────────────────────────────────────────────────────────

describe('写路径参数化：stratix_task_assign 的 instance 参数', () => {
  let store: CoreStore;
  let stopRuntime: () => void;

  beforeEach(() => {
    resetBus();
    store = storeWith(SANDBOX, 'zhiyun');
    stopRuntime = createCoreRuntime({ store }).start();
  });

  afterEach(() => {
    stopRuntime();
  });

  const host = (): McpHost => createCoreMcpHost({ store, dispatch: emitCommand });

  const assign = async (
    args: Record<string, unknown>
  ): Promise<{ data: Record<string, unknown> }> => {
    const result = await taskAssignTool.handler(
      { workspace: {}, allowedPaths: ['src/app'], verificationCommands: ['npm test'], ...args },
      host()
    );
    return result.structuredContent as { data: Record<string, unknown> };
  };

  it('① 不给 instance ⇒ 回执逐字不变（没有 instance_id 这个键），落点仍由 core 的规则说了算', async () => {
    const { data } = await assign({ character: CH_SANDBOX, prompt: '补一条单测' });

    // 既有回执一个键都不多（instance_id 只在显式给了副本时才出现）。
    expect(Object.keys(data)).not.toContain('instance_id');
    // 落点 = core 的规则（`target.instanceId ?? scopeOf(state.activeInstanceId)`）。
    const task = (store.getState().tasks ?? []).find((item) => item.id === data.task_id);
    expect(task?.instanceId).toBe(SANDBOX);
  });

  it('② 显式 instance = 角色归属副本 ⇒ 派单成功，回执带 instance_id，任务落在那本副本', async () => {
    const { data } = await assign({
      character: CH_SANDBOX,
      prompt: '补一条单测',
      instance: SANDBOX,
    });

    expect(data.instance_id).toBe(SANDBOX);
    const task = (store.getState().tasks ?? []).find((item) => item.id === data.task_id);
    expect(task?.instanceId).toBe(SANDBOX);
  });

  it('③ 显式 instance 与角色归属不符 ⇒ 零副作用拒收（不建单），理由说清「它在哪儿、你要去哪儿」', async () => {
    await expect(
      assign({ character: CH_SANDBOX, prompt: '补一条单测', instance: OTHER })
    ).rejects.toMatchObject({
      code: 'invalid_arguments',
      details: {
        reason: 'character_instance_mismatch',
        requested_instance: OTHER,
        character_instance: SANDBOX,
        character_id: CH_SANDBOX,
      },
    });
    // 零副作用：一条单都没建。
    expect(store.getState().tasks ?? []).toEqual([]);
  });

  it('④ instance 给空串 ⇒ 参数错误零副作用拒收（空串 ≠ 缺省：缺省会悄悄按角色归属派出去）', async () => {
    await expect(
      assign({ character: CH_SANDBOX, prompt: '补一条单测', instance: '  ' })
    ).rejects.toBeInstanceOf(McpToolError);
    await expect(
      assign({ character: CH_SANDBOX, prompt: '补一条单测', instance: '  ' })
    ).rejects.toMatchObject({ code: 'invalid_arguments' });
    expect(store.getState().tasks ?? []).toEqual([]);
  });
});

describe('双副本各跑一条任务：互不干扰', () => {
  let store: CoreStore;
  let stopRuntime: () => void;

  beforeEach(() => {
    resetBus();
    store = storeWith(SANDBOX, 'zhiyun');
    stopRuntime = createCoreRuntime({ store }).start();
  });

  afterEach(() => {
    stopRuntime();
  });

  it('⑤ 两本副本各派一条 ⇒ 两条任务分属两本副本；切副本不把沙盒那条弄丢', async () => {
    const host = createCoreMcpHost({ store, dispatch: emitCommand });
    const assign = async (characterId: string, prompt: string): Promise<string> => {
      const result = await taskAssignTool.handler(
        { workspace: {}, allowedPaths: ['src/app'], verificationCommands: ['npm test'], character: characterId, prompt },
        host
      );
      const envelope = result.structuredContent as { data: { task_id: string } };
      return envelope.data.task_id;
    };

    // 第一本：沙盒。
    const sandboxTaskId = await assign(CH_SANDBOX, '沙盒那条活');
    // 界面切到另一本副本（真的整份替换 store）。
    await switchCopy(store, OTHER, '另一本副本');
    // 第二本：另一本副本。
    const otherTaskId = await assign(CH_OTHER, '另一本那条活');

    expect(sandboxTaskId).not.toBe(otherTaskId);
    // 两条任务分属两本副本（活 store 里此刻装着另一本 ⇒ 另一本那条在；沙盒那条在镜像里）。
    const live = store.getState().tasks ?? [];
    expect(live.map((item) => item.id)).toContain(otherTaskId);
    expect(live.find((item) => item.id === otherTaskId)?.instanceId).toBe(OTHER);
    const sandboxView = host.getWorldStateForInstance?.(SANDBOX);
    const sandboxTasks = sandboxView?.tasks ?? [];
    expect(sandboxTasks.map((item) => item.id)).toContain(sandboxTaskId);
    expect(sandboxTasks.find((item) => item.id === sandboxTaskId)?.instanceId).toBe(SANDBOX);
  });
});

describe('跨实例的池错峰：stratix_task_enqueue 的先拒', () => {
  let store: CoreStore;
  let stopRuntime: () => void;

  beforeEach(() => {
    resetBus();
    store = storeWith(SANDBOX, 'zhiyun');
    stopRuntime = createCoreRuntime({ store }).start();
  });

  afterEach(() => {
    stopRuntime();
  });

  const ENQUEUE = {
    title: '给任务行加 source 列',
    prompt: '给 character_tasks 加 source / priority / task_meta 三列，并补一条迁移测试。',
    kind: 'feature',
    delivery: {
      allowedPaths: ['src/app/services/persistence'],
      forbiddenPaths: [],
      verificationCommands: ['npx jest src/app/__tests__/persistence --runInBand'],
    },
  };

  /** 事实源：跨实例的在办任务（instance + 池提示 + 相位）。 */
  const hostWith = (
    facts: readonly { instanceId: string; poolHint?: readonly string[]; status: string }[]
  ): McpHost =>
    createCoreMcpHost({
      store,
      dispatch: emitCommand,
      dispatchPolicy: policyServiceOf(policyWithPools()),
      taskPoolUsage: () => facts,
    });

  it('⑥ 只有本副本占着这个池 ⇒ 放行（既有单副本语义逐字不变）', async () => {
    const host = hostWith([{ instanceId: SANDBOX, poolHint: ['qwen'], status: 'running' }]);
    const result = await taskEnqueueTool.handler({ ...ENQUEUE, pool_hint: ['qwen'] }, host);
    const envelope = result.structuredContent as { ok: boolean };
    expect(envelope.ok).toBe(true);
    expect((store.getState().tasks ?? []).length).toBe(1);
  });

  it('⑦ 别的副本也占着这个池、跨实例合计达上限 ⇒ 错峰先拒（可重试），零副作用', async () => {
    const host = hostWith([
      { instanceId: SANDBOX, poolHint: ['qwen'], status: 'running' },
      { instanceId: OTHER, poolHint: ['qwen'], status: 'running' },
    ]);
    // 入队工具的 handler 是同步的（受理即返回）⇒ 拒收也是同步抛出的。
    expect(() => taskEnqueueTool.handler({ ...ENQUEUE, pool_hint: ['qwen'] }, host)).toThrow(
      expect.objectContaining({
        code: 'task_capacity_exceeded',
        details: expect.objectContaining({
          reason: 'pool_staggered',
          pool: 'qwen',
          capacity: 1,
        }),
      })
    );
    // 零副作用：一条单都没建。
    expect(store.getState().tasks ?? []).toEqual([]);
  });

  it('⑧ 没点名池 ⇒ 不猜、不拦（不知道它会去哪个池 ⇒ fail-open，既有语义逐字不变）', async () => {
    const host = hostWith([
      { instanceId: SANDBOX, poolHint: ['qwen'], status: 'running' },
      { instanceId: OTHER, poolHint: ['qwen'], status: 'running' },
    ]);
    const result = await taskEnqueueTool.handler({ ...ENQUEUE }, host);
    const envelope = result.structuredContent as { ok: boolean };
    expect(envelope.ok).toBe(true);
    expect((store.getState().tasks ?? []).length).toBe(1);
  });
});

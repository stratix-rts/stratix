/**
 * 文件职责：**工作区分支的前置拒绝**（task_1797096446632_29；R2 判据修正 task_1797100435829_3）——
 *   派单受理前校验「指定分支已存在」⇒ 零副作用拒收
 *   （invalid_arguments / 不建单、不派活、不动编组任务相位）；
 *   分支可用、或未显式指定分支（缺省 stratix/<task_id>）⇒ 行为逐字不变。
 * 输入：真实 core 运行时（createCoreRuntime + createStore）+ core 总线（emitCommand）；
 *      分支可用性探针：手工探针把每个分支都打一遍（判据注入）。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 不打桩 core —— 拒收路径也要真过一遍 core（否则测的是「抛了个错」，不是「零副作用」）；
 *   2. 不复用全局 worldStore —— 每个用例一份隔离的 store，跑完即弃。
 */

import { emitCommand } from '../../../core/bus';
import { createCoreRuntime } from '../../../core/runtime';
import { createStore, type CoreStore } from '../../../core/store';
import type { WorldState } from '../../../core/types';
import { createCoreMcpHost } from '../context';
import { McpToolError } from '../envelope';
import { taskAssignTool } from '../tools/task';
import type { McpBranchAvailability, McpHost } from '../types';

function makeStore(): CoreStore {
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
      { kind: 'kimi', tier: 'T1', installed: true, status: 'installed', version: '1.0.0', path: '/usr/local/bin/kimi' },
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
  } satisfies Partial<WorldState>);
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

/** 手工探针（判据注入）—— 形状与 app 层 probeBranchAvailability 的投影同形。 */
function probeOf(overrides: Partial<McpBranchAvailability> & { readonly branch: string }): McpBranchAvailability {
  return {
    available: false,
    exists: true,
    reusable: false,
    occupiedByTaskId: null,
    reason: `分支「${overrides.branch}」已存在（可能是遗留分支或陈旧 worktree）`,
    ...overrides,
  };
}

describe('工作区分支的前置拒绝（task_1797096446632_29）', () => {
  let store: CoreStore;
  let stopRuntime: () => void;

  beforeEach(() => {
    store = makeStore();
    const runtime = createCoreRuntime({ store });
    stopRuntime = runtime.start();
  });

  afterEach(() => {
    stopRuntime();
  });

  it('指定分支已存在 ⇒ 拒收（invalid_arguments），零副作用', async () => {
    const host = createCoreMcpHost({
      store,
      dispatch: emitCommand,
      branchAvailability: async ({ branch }) => probeOf({ branch }),
    });

    let thrown: McpToolError | null = null;
    try {
      await assignCall(host, {
        character: 'ch_kimi',
        prompt: '在已被占用的分支上干活',
        workspace: { branch: 'stratix/task_1797084819244_12' },
      });
    } catch (error) {
      thrown = error as McpToolError;
    }
    expect(thrown).toBeInstanceOf(McpToolError);
    expect(thrown?.code).toBe('invalid_arguments');
    expect(thrown?.details?.reason).toBe('branch_unavailable');
    expect(thrown?.details?.branch).toBe('stratix/task_1797084819244_12');
    expect(String(thrown?.message)).toContain('分支');
    expect(String(thrown?.hint)).toContain('分支名');
    expect(String(thrown?.hint)).toContain('git branch -D / 回收工作区');
    // 零副作用铁律：一条单都没建，编组任务相位原样未动。
    expect(store.getState().tasks ?? []).toEqual([]);
  });

  it('R2：分支已存在 + 目录在盘 + 仅 retained 占用 ⇒ 拒收（零副作用）', async () => {
    // 真机事故 2026-12-13 02:1x：旧口径只数 active 占用 ⇒ retained 的工作区被当「无主」⇒
    //   前置校验放行 ⇒ 创建相位 `git worktree add -b` 秒败 ⇒ 任务落 failed。
    const host = createCoreMcpHost({
      store,
      dispatch: emitCommand,
      branchAvailability: async ({ branch }) => probeOf({
        branch,
        occupiedByTaskId: 'task_retained',
        reason: `分支「${branch}」已存在，且由任务 task_retained 的工作区占用（state=retained）`,
      }),
    });

    let thrown: McpToolError | null = null;
    try {
      await assignCall(host, {
        character: 'ch_kimi',
        prompt: '在保留态工作区占用的分支上干活',
        workspace: { branch: 'stratix/task_1797099344179_1' },
      });
    } catch (error) {
      thrown = error as McpToolError;
    }
    expect(thrown).toBeInstanceOf(McpToolError);
    expect(thrown?.code).toBe('invalid_arguments');
    expect(thrown?.details?.reason).toBe('branch_unavailable');
    expect(thrown?.details?.occupiedByTaskId).toBe('task_retained');
    expect(String(thrown?.message)).toContain('state=retained');
    expect(store.getState().tasks ?? []).toEqual([]);
  });

  it('分支被在办任务的工作区占用 ⇒ 拒收，且说清占用者', async () => {
    const host = createCoreMcpHost({
      store,
      dispatch: emitCommand,
      branchAvailability: async ({ branch }) => probeOf({
        branch,
        occupiedByTaskId: 'task_r5',
        reason: `分支「${branch}」已被任务 task_r5 的工作区占用`,
      }),
    });

    let thrown: McpToolError | null = null;
    try {
      await assignCall(host, {
        character: 'ch_kimi',
        prompt: '抢别人的分支',
        workspace: { branch: 'stratix/task_r5_branch' },
      });
    } catch (error) {
      thrown = error as McpToolError;
    }
    expect(thrown).toBeInstanceOf(McpToolError);
    expect(thrown?.code).toBe('invalid_arguments');
    expect(thrown?.details?.occupiedByTaskId).toBe('task_r5');
    expect(String(thrown?.message)).toContain('task_r5');
    expect(store.getState().tasks ?? []).toEqual([]);
  });

  it('分支可用 ⇒ 照旧受理（任务照建）', async () => {
    const host = createCoreMcpHost({
      store,
      dispatch: emitCommand,
      branchAvailability: async ({ branch }) => ({
        branch,
        available: true,
        exists: false,
        reusable: false,
        occupiedByTaskId: null,
        reason: null,
      }),
    });

    await assignCall(host, {
      character: 'ch_kimi',
      prompt: '分支可用，照旧派单',
      workspace: { branch: 'stratix/task_new' },
    });
    expect(store.getState().tasks ?? []).toHaveLength(1);
  });

  it('未显式指定分支（缺省 stratix/<task_id>）⇒ 不探、行为逐字不变', async () => {
    const probed: string[] = [];
    const host = createCoreMcpHost({
      store,
      dispatch: emitCommand,
      branchAvailability: async ({ branch }) => {
        probed.push(branch);
        return {
          branch,
          available: true,
          exists: false,
          reusable: false,
          occupiedByTaskId: null,
          reason: null,
        };
      },
    });

    await assignCall(host, { character: 'ch_kimi', prompt: '缺省分支' });
    // 缺省分支按任务号唯一生成 ⇒ 不存在被别人占着 ⇒ 压根不探。
    expect(probed).toEqual([]);
    expect(store.getState().tasks ?? []).toHaveLength(1);
  });

  it('没挂探针的宿主（stdio 等）⇒ 行为逐字不变（照旧受理）', async () => {
    const host = createCoreMcpHost({ store, dispatch: emitCommand });
    await assignCall(host, {
      character: 'ch_kimi',
      prompt: '没有分支探针的宿主',
      workspace: { branch: 'stratix/task_whatever' },
    });
    expect(store.getState().tasks ?? []).toHaveLength(1);
  });

  it('探针抛错 ⇒ 不绑架派单（放行；后果由失败分类码兜住）', async () => {
    const host = createCoreMcpHost({
      store,
      dispatch: emitCommand,
      branchAvailability: async () => {
        throw new Error('git 不在');
      },
    });

    await assignCall(host, {
      character: 'ch_kimi',
      prompt: '探针坏了',
      workspace: { branch: 'stratix/task_broken_probe' },
    });
    expect(store.getState().tasks ?? []).toHaveLength(1);
  });
});

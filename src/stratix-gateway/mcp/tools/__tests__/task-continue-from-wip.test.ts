/**
 * 文件职责：**续 WIP 派单**（`continueFromTaskId` · @since task_1797841741629_8）的契约回归 ——
 *   四态 + 解析口单测：
 *   1. 有 WIP ⇒ 续成功（新任务基点 = 那笔 WIP 提交、分支独立、回执 base_ref 回显）；
 *   2. 无 WIP ⇒ 零副作用拒收并**指路**（改用 base_ref 自指定基点）；
 *   3. 幂等键共存不串号（同键重放拿回首次那条单，基点不被第二次的入参改写）；
 *   4. 续 WIP 预检对续接单**整段跳过**（那批改动已经在基点里，不是压在上面）；
 *   5. 解析口本身：登记处 → WIP 主题核对 → 当前派单根可达性（只认登记处的 WIP 快照提交）。
 * 输入：真实 core 运行时（createCoreRuntime + createStore）+ core 总线（emitCommand）；
 *      WIP 基点解析口：手工替身（判据注入）。
 * 输出：jest 断言。
 * 禁止事项：不打桩 core —— 拒收路径也要真过一遍 core（否则测的是「抛了个错」，不是「零副作用」）。
 */

import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';

import { emitCommand } from '../../../../core/bus';
import { createCoreRuntime } from '../../../../core/runtime';
import { createStore, type CoreStore } from '../../../../core/store';
import type { WorldState } from '../../../../core/types';
import { createCoreMcpHost } from '../../context';
import { McpToolError } from '../../envelope';
import { normalizeArgumentSpelling } from '../../arg-spelling';
import { buildToolRegistry } from '../../registry';
import { DEFAULT_MCP_TOOLS } from '../../server';
import { createWipBaseResolverNode } from '../../../service/wip-base';
import { taskAssignTool } from '../task';
import type { JsonSchemaProperty, McpHost, McpWipBase, McpWipTouchedFiles, WipBaseProbe, WipTouchedFilesProbe } from '../../types';

const WIP_COMMIT = 'a'.repeat(40);
const OTHER_WIP_COMMIT = 'b'.repeat(40);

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

/** 手工基点解析口（判据注入）—— 形状与 service/wip-base.ts 的投影同形。 */
function resolverOf(overrides: Partial<McpWipBase> & { readonly sourceTaskId: string }): WipBaseProbe {
  return {
    resolve: async () => ({
      available: true,
      wipCommit: WIP_COMMIT,
      reasonCode: 'resolved',
      reason: null,
      ...overrides,
    }),
  };
}

async function assignCall(host: McpHost, args: Record<string, unknown>) {
  return taskAssignTool.handler(
    {
      workspace: {},
      allowedPaths: ['src'],
      verificationCommands: ['npm test'],
      ...args,
    },
    host
  );
}

function receiptData(result: { structuredContent?: unknown }): Record<string, unknown> {
  return (result.structuredContent as { ok: boolean; data: Record<string, unknown> }).data;
}

describe('续 WIP 派单 · continueFromTaskId（task_1797841741629_8）', () => {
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

  it('态一：有 WIP ⇒ 续成功：新任务基点 = 那笔 WIP 提交，分支独立，回执 base_ref 回显', async () => {
    const host = createCoreMcpHost({
      store,
      dispatch: emitCommand,
      wipBase: resolverOf({ sourceTaskId: 'task_prev' }),
    });

    const result = await assignCall(host, {
      character: 'ch_kimi',
      prompt: '接着上一轮继续干',
      continueFromTaskId: 'task_prev',
    });

    const data = receiptData(result);
    expect(data.task_id).toBeTruthy();
    // 基点 = 登记处的 WIP 快照提交（回执照现形状回显在 workspace.base_ref 上）。
    const workspace = data.workspace as Record<string, unknown>;
    expect(workspace.base_ref).toBe(WIP_COMMIT);
    // 分支照常是新任务自己的（stratix/<新任务号>）—— 不复用上一轮的分支。
    expect(workspace.branch).toBe(`stratix/${String(data.task_id)}`);
    // 落库的那条单也是这个基点（不是只在回执上好看）。
    const created = (store.getState().tasks ?? []).find((task) => task.id === data.task_id);
    expect(created?.workspace?.baseRef).toBe(WIP_COMMIT);
    expect(created?.workspace?.branch ?? `stratix/${String(data.task_id)}`).toBe(
      `stratix/${String(data.task_id)}`,
    );
    expect(store.getState().tasks ?? []).toHaveLength(1);
  });

  it('态二：无 WIP ⇒ 零副作用拒收并指路（改用 base-ref），一条单都不建', async () => {
    const host = createCoreMcpHost({
      store,
      dispatch: emitCommand,
      wipBase: {
        resolve: async () => ({
          available: true,
          wipCommit: null,
          reasonCode: 'no_wip_commit',
          reason: '任务「task_prev」的登记条目没有收尾提交（还没落终态 / 零改动）',
          sourceTaskId: 'task_prev',
        }),
      },
    });

    let thrown: McpToolError | null = null;
    try {
      await assignCall(host, {
        character: 'ch_kimi',
        prompt: '续接但源任务没有 WIP',
        continueFromTaskId: 'task_prev',
      });
    } catch (error) {
      thrown = error as McpToolError;
    }

    expect(thrown).toBeInstanceOf(McpToolError);
    expect(thrown?.code).toBe('invalid_arguments');
    expect(thrown?.details?.reason).toBe('no_wip_commit');
    // 指路：告诉派单方改用 base_ref 自指定基点。
    expect(String(thrown?.hint)).toContain('base_ref');
    // 零副作用：一条单都没建。
    expect(store.getState().tasks ?? []).toEqual([]);
  });

  it('态二之二：登记处没有该任务 ⇒ 同样拒收（判因 task_not_found），不给「任意 commit 都能当 base」开口子', async () => {
    const host = createCoreMcpHost({
      store,
      dispatch: emitCommand,
      wipBase: {
        resolve: async () => ({
          available: true,
          wipCommit: null,
          reasonCode: 'task_not_found',
          reason: '登记处里没有任务「task_ghost」的工作区记录',
          sourceTaskId: 'task_ghost',
        }),
      },
    });

    let thrown: McpToolError | null = null;
    try {
      await assignCall(host, {
        character: 'ch_kimi',
        prompt: '续接一个不存在的任务',
        continueFromTaskId: 'task_ghost',
      });
    } catch (error) {
      thrown = error as McpToolError;
    }

    expect(thrown?.code).toBe('invalid_arguments');
    expect(thrown?.details?.reason).toBe('task_not_found');
    expect(store.getState().tasks ?? []).toEqual([]);
  });

  it('态三：幂等键共存不串号 —— 同键重放拿回首次那条单，基点不被第二次的入参改写', async () => {
    const resolved: string[] = [];
    const host = createCoreMcpHost({
      store,
      dispatch: emitCommand,
      // 幂等回查口：本用例只验「内存里那条单说了算」的路径（库里查不到 ⇒ 当没有）。
      findTaskByIdempotencyKey: async () => null,
      wipBase: {
        resolve: async (input) => {
          resolved.push(input.taskId);
          return {
            available: true,
            wipCommit: input.taskId === 'task_prev' ? WIP_COMMIT : OTHER_WIP_COMMIT,
            reasonCode: 'resolved',
            reason: null,
            sourceTaskId: input.taskId,
          };
        },
      },
    });

    const first = await assignCall(host, {
      character: 'ch_kimi',
      prompt: '首轮派单',
      idempotencyKey: 'continue-key-1',
      continueFromTaskId: 'task_prev',
    });
    const firstData = receiptData(first);
    expect(firstData.task_id).toBeTruthy();
    expect((firstData.workspace as Record<string, unknown>).base_ref).toBe(WIP_COMMIT);

    // 重放：同键、换一个续接源 ⇒ 拿回首次那条单（幂等键说了算），基点不被改写。
    const replay = await assignCall(host, {
      character: 'ch_kimi',
      prompt: '首轮派单',
      idempotencyKey: 'continue-key-1',
      continueFromTaskId: 'task_other',
    });
    const replayData = receiptData(replay);
    expect(replayData.task_id).toBe(firstData.task_id);
    expect(replayData.idempotent_replay).toBe(true);
    expect((replayData.workspace as Record<string, unknown>).base_ref).toBe(WIP_COMMIT);
    // 一条单都没多建。
    expect(store.getState().tasks ?? []).toHaveLength(1);
    expect(resolved).toEqual(['task_prev', 'task_other']);
  });

  it('态四：续 WIP 预检对续接单整段跳过（那批改动已经在基点里），不带续接参数时照旧拒单', async () => {
    const probe = jest.fn(async () =>
      ({
        available: true,
        reason: null,
        baseCommit: 'BASE',
        touched: ['src/app/riding.ts', 'docs/other-task-note.md'],
        untracked: [],
        truncated: false,
        sources: ['worktree:task_prev'],
      }) as McpWipTouchedFiles
    );
    const host = createCoreMcpHost({
      store,
      dispatch: emitCommand,
      wipTouchedFiles: { probe: probe as unknown as WipTouchedFilesProbe['probe'] },
      wipBase: resolverOf({ sourceTaskId: 'task_prev' }),
    });

    // 续接单：预检整段跳过 ⇒ 探针压根没被问。
    const continued = await assignCall(host, {
      character: 'ch_kimi',
      prompt: '续接单不撞同基越界触点',
      continueFromTaskId: 'task_prev',
    });
    const continuedData = receiptData(continued);
    expect(continuedData.task_id).toBeTruthy();
    expect(probe).not.toHaveBeenCalled();
    // 回执形状照旧：不带 wipPreflight 键（预检整段没说话）。
    expect(continuedData).not.toHaveProperty('wipPreflight');
    expect(store.getState().tasks ?? []).toHaveLength(1);
  });

  it('态四之二：同一个宿主，不带续接参数时续 WIP 预检照旧拒单（跳过只对续接单生效）', async () => {
    const host = createCoreMcpHost({
      store,
      dispatch: emitCommand,
      wipTouchedFiles: {
        probe: (async () =>
          ({
            available: true,
            reason: null,
            baseCommit: 'BASE',
            touched: ['src/app/riding.ts', 'docs/other-task-note.md'],
            untracked: [],
            truncated: false,
            sources: ['worktree:task_prev'],
          }) as McpWipTouchedFiles) as unknown as WipTouchedFilesProbe['probe'],
      },
      wipBase: resolverOf({ sourceTaskId: 'task_prev' }),
    });

    let thrown: McpToolError | null = null;
    try {
      await assignCall(host, { character: 'ch_kimi', prompt: '普通派单照旧过预检' });
    } catch (error) {
      thrown = error as McpToolError;
    }
    expect(thrown?.code).toBe('invalid_arguments');
    expect(thrown?.details?.reason).toBe('wip_touched_outside_allowed');
    expect(store.getState().tasks ?? []).toEqual([]);
  });

  it('与 mission_id 共存：续接单照常挂上编组任务（基点与挂载互不干扰）', async () => {
    store.setState((state) => ({
      ...state,
      missions: [
        {
          id: 'mission_1',
          title: '返修链',
          phase: 'confirmed',
          unitIds: ['unit_kimi'],
          createdAt: 1000,
        },
      ],
    }));
    const host = createCoreMcpHost({
      store,
      dispatch: emitCommand,
      wipBase: resolverOf({ sourceTaskId: 'task_prev' }),
    });

    const result = await assignCall(host, {
      character: 'ch_kimi',
      prompt: '续接并挂编组',
      mission_id: 'mission_1',
      continueFromTaskId: 'task_prev',
    });

    const data = receiptData(result);
    expect(data.mission_id).toBe('mission_1');
    expect((data.workspace as Record<string, unknown>).base_ref).toBe(WIP_COMMIT);
    const created = (store.getState().tasks ?? []).find((task) => task.id === data.task_id);
    expect(created?.missionId).toBe('mission_1');
    expect(created?.workspace?.baseRef).toBe(WIP_COMMIT);
  });

  it('continueFromTaskId 与 workspace.base_ref 同时给 ⇒ 拒收（基点只有一个说法）', async () => {
    const host = createCoreMcpHost({
      store,
      dispatch: emitCommand,
      wipBase: resolverOf({ sourceTaskId: 'task_prev' }),
    });

    let thrown: McpToolError | null = null;
    try {
      await taskAssignTool.handler(
        {
          character: 'ch_kimi',
          prompt: '两个基点说法',
          workspace: { base_ref: 'origin/master' },
          allowedPaths: ['src'],
          verificationCommands: ['npm test'],
          continueFromTaskId: 'task_prev',
        },
        host
      );
    } catch (error) {
      thrown = error as McpToolError;
    }
    expect(thrown?.code).toBe('invalid_arguments');
    expect(thrown?.details?.reason).toBe('continue_from_conflicts_with_base_ref');
    expect(store.getState().tasks ?? []).toEqual([]);
  });

  it('下划线拼写 continue_from_task_id 也收（拼写归一层归一后进实现；广播面只有驼峰那一种）', async () => {
    const schema = taskAssignTool.inputSchema as JsonSchemaProperty;
    const broadcast = Object.keys(taskAssignTool.inputSchema.properties ?? {});
    // 广播面：只有驼峰那一种拼写（下划线拼写一个都不许剩）。
    expect(broadcast).toContain('continueFromTaskId');
    expect(broadcast).not.toContain('continue_from_task_id');
    // 归一层：下划线拼写归一到同一个驼峰键（协议边界的收法，handler 只认驼峰）。
    const normalized = normalizeArgumentSpelling(schema, { continue_from_task_id: 'task_prev' });
    expect(Object.keys(normalized.args)).toEqual(['continueFromTaskId']);
  });

  it('真门（注册表的运行期 schema 门）：continueFromTaskId 进得来 —— 没声明的话会被当成未知字段拒掉', async () => {
    const registry = buildToolRegistry(DEFAULT_MCP_TOOLS);
    const tool = registry.getTool('stratix_task_assign');
    expect(tool).toBeDefined();
    const host = createCoreMcpHost({
      store,
      dispatch: emitCommand,
      wipBase: resolverOf({ sourceTaskId: 'task_prev' }),
    });

    const result = await tool!.handler(
      {
        character: 'ch_kimi',
        prompt: '过真门也要进得来',
        workspace: {},
        allowedPaths: ['src'],
        verificationCommands: ['npm test'],
        continueFromTaskId: 'task_prev',
      },
      host
    );

    const data = receiptData(result);
    expect(data.task_id).toBeTruthy();
    expect((data.workspace as Record<string, unknown>).base_ref).toBe(WIP_COMMIT);
  });
});

describe('续 WIP 基点解析口（service/wip-base）', () => {
  /** 登记处里放一条带收尾提交的条目。 */
  async function registryWith(taskId: string, headCommit: string | null): Promise<string> {
    const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'wip-base-'));
    await fs.mkdir(path.join(dataDir, 'task-workspaces'), { recursive: true });
    await fs.writeFile(
      path.join(dataDir, 'task-workspaces', 'registry.json'),
      JSON.stringify({
        version: 1,
        tasks: [
          {
            taskId,
            sourceRoot: dataDir,
            directory: path.join(dataDir, 'task-workspaces', taskId, 'worktree'),
            branch: `stratix/${taskId}`,
            baseRef: 'HEAD',
            baseCommit: 'BASE',
            retainRequested: true,
            state: 'retained',
            createdAt: '2026-12-21T00:00:00.000Z',
            ...(headCommit ? { headCommit } : {}),
          },
        ],
      }),
    );
    return dataDir;
  }

  it('登记处的收尾提交主题是 WIP 快照 ⇒ 解析出那个提交当基点', async () => {
    const dataDir = await registryWith('task_prev', WIP_COMMIT);
    try {
      const resolver = createWipBaseResolverNode({
        repoCwd: () => dataDir,
        dataDir: () => dataDir,
        gitRunner: (args) => {
          if (args[0] === 'rev-parse') return { status: 0, stdout: `${WIP_COMMIT}\n` };
          if (args[0] === 'show') return { status: 0, stdout: `chore(stratix): WIP task_prev\n` };
          return { status: 1, stdout: '' };
        },
      });

      const result = await resolver.resolve({ taskId: 'task_prev' });
      expect(result.available).toBe(true);
      expect(result.reasonCode).toBe('resolved');
      expect(result.wipCommit).toBe(WIP_COMMIT);
    } finally {
      await fs.rm(dataDir, { recursive: true, force: true });
    }
  });

  it('收尾提交是 worker 自己的提交（主题不是 WIP 快照）⇒ 不当 WIP 基点用', async () => {
    const dataDir = await registryWith('task_prev', WIP_COMMIT);
    try {
      const resolver = createWipBaseResolverNode({
        repoCwd: () => dataDir,
        dataDir: () => dataDir,
        gitRunner: (args) => {
          if (args[0] === 'rev-parse') return { status: 0, stdout: `${WIP_COMMIT}\n` };
          if (args[0] === 'show') return { status: 0, stdout: 'feat: 干完了\n' };
          return { status: 1, stdout: '' };
        },
      });

      const result = await resolver.resolve({ taskId: 'task_prev' });
      expect(result.wipCommit).toBeNull();
      expect(result.reasonCode).toBe('no_wip_commit');
    } finally {
      await fs.rm(dataDir, { recursive: true, force: true });
    }
  });

  it('WIP 提交在当前派单根里解析不出 ⇒ 如实说不可达（不替派单方挑别的基点）', async () => {
    const dataDir = await registryWith('task_prev', WIP_COMMIT);
    try {
      const resolver = createWipBaseResolverNode({
        repoCwd: () => dataDir,
        dataDir: () => dataDir,
        gitRunner: () => ({ status: 128, stdout: '' }),
      });

      const result = await resolver.resolve({ taskId: 'task_prev' });
      expect(result.wipCommit).toBeNull();
      expect(result.reasonCode).toBe('wip_commit_unreachable');
    } finally {
      await fs.rm(dataDir, { recursive: true, force: true });
    }
  });

  it('登记处没有该任务 / 条目没有收尾提交 ⇒ 两种「没有 WIP」如实分开报', async () => {
    const dataDir = await registryWith('task_prev', null);
    try {
      const resolver = createWipBaseResolverNode({
        repoCwd: () => dataDir,
        dataDir: () => dataDir,
        gitRunner: () => ({ status: 1, stdout: '' }),
      });

      const missing = await resolver.resolve({ taskId: 'task_ghost' });
      expect(missing.reasonCode).toBe('task_not_found');
      expect(missing.wipCommit).toBeNull();

      const noHead = await resolver.resolve({ taskId: 'task_prev' });
      expect(noHead.reasonCode).toBe('no_wip_commit');
      expect(noHead.wipCommit).toBeNull();
    } finally {
      await fs.rm(dataDir, { recursive: true, force: true });
    }
  });
});

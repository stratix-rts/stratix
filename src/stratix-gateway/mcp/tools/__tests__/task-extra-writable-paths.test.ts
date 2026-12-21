/**
 * 文件职责：**附加可写仓路径**（`workspace.extra_rw_paths` · @since task_1797877158370_79）
 *   的派单面契约守卫。
 *
 * 事故背景（task_1797865668123_59 · m97）：「工作区即 world 仓」类任务的 worker 沙箱
 *   `--ro-bind / /` 把 world 仓留在只读根里 ⇒ `git switch -c` 写 .git/refs 撞 EROFS ⇒
 *   交付全丢；worker 连提两问阻塞，父会话只能手工把 world 仓克隆进 execution/data/world-clone。
 *
 * 本单口径（缺省零回归）：
 *   ① 派单入参 `workspace.extra_rw_paths` ⇒ 落进任务合同（`TaskWorkspaceSpec.extraRwPaths`）
 *      ⇒ 经 task-service 的 executionOptionsFor ⇒ SpawnOptions ⇒ cli-transport 的沙箱清单
 *      ⇒ world 仓在沙箱内以**可写** bind 挂载（git switch 能写 refs）；
 *   ② **缺省不物化**（键不出现）⇒ 落库 spec 与沙箱 bind 清单与本单之前**逐字相同**；
 *   ③ 非法路径（相对 / ".." / ".git" / "/" / \/proc·\/dev 之下）⇒ `invalid_arguments`
 *      **零副作用拒收**（不建单、不建工作区、不占角色、不起 CLI）。
 *
 * 禁止事项：不打桩 core —— 拒收路径也要真过一遍 core（否则测的是「抛了个错」，不是「零副作用」）。
 */

import { emitCommand } from '../../../../core/bus';
import { createCoreRuntime } from '../../../../core/runtime';
import { createStore, type CoreStore } from '../../../../core/store';
import type { HudCommand, WorldState } from '../../../../core/types';
import { createCoreMcpHost } from '../../context';
import { McpToolError } from '../../envelope';
import { buildToolRegistry } from '../../registry';
import { DEFAULT_MCP_TOOLS } from '../../server';
import type { McpHost, ToolCallResult } from '../../types';
import { taskAssignTool } from '../task';

const WORLD_REPO = '/home/hotjp/Work/stratix-world';

function makeStore(): CoreStore {
  return createStore({
    characters: [{
      id: 'ch_kimi',
      name: 'Kimi',
      persona: '只读调研与交付实现',
      level: 6,
      experience: 0,
      agentKind: 'kimi',
    }],
    detectedAgents: [{
      kind: 'kimi',
      tier: 'T1',
      installed: true,
      status: 'installed',
      version: '1.0.0',
      path: '/usr/local/bin/kimi',
    }],
    units: [{
      id: 'unit_kimi',
      name: 'Kimi',
      status: 'idle',
      missionId: null,
      power: 0,
      characterId: 'ch_kimi',
      online: true,
    }],
    tasks: [],
    missions: [],
  } satisfies Partial<WorldState>);
}

describe('taskAssignTool 附加可写仓路径（workspace.extra_rw_paths）', () => {
  let store: CoreStore;
  let stopRuntime: () => void;
  let host: McpHost;

  beforeEach(() => {
    store = makeStore();
    const runtime = createCoreRuntime({ store });
    stopRuntime = runtime.start();
    host = createCoreMcpHost({
      store,
      dispatch: (command: HudCommand) => emitCommand(command),
    });
  });

  afterEach(() => stopRuntime());

  /** 派一单（workspace 里可带 extra_rw_paths）。 */
  async function assign(extraRwPaths?: readonly string[]): Promise<{
    readonly spec: Record<string, unknown> | undefined;
    readonly hasExtraKey: boolean;
    readonly receiptWorkspace: Record<string, unknown> | null;
  }> {
    const result: ToolCallResult = await taskAssignTool.handler({
      character: 'ch_kimi',
      prompt: '在 world 仓里干活',
      workspace: extraRwPaths === undefined ? {} : { extra_rw_paths: [...extraRwPaths] },
      allowedPaths: ['reports'],
      verificationCommands: ['npm test'],
    }, host);
    const envelope = result.structuredContent as {
      data: { task_id: string; workspace: Record<string, unknown> | null };
    };
    const task = (store.getState().tasks ?? []).find((item) => item.id === envelope.data.task_id);
    const spec = task?.workspace as Record<string, unknown> | undefined;
    return {
      spec,
      hasExtraKey: spec !== undefined && Object.prototype.hasOwnProperty.call(spec, 'extraRwPaths'),
      receiptWorkspace: envelope.data.workspace ?? null,
    };
  }

  it('声明了 ⇒ 落进任务合同（extraRwPaths 归一后带绝对路径），回执回显', async () => {
    const outcome = await assign([WORLD_REPO]);

    expect(outcome.hasExtraKey).toBe(true);
    expect(outcome.spec?.extraRwPaths).toEqual([WORLD_REPO]);
    // 回执：显式声明时才带 extra_rw_paths 键。
    expect(outcome.receiptWorkspace?.extra_rw_paths).toEqual([WORLD_REPO]);
  });

  it('缺省 ⇒ **不物化**（spec 里没有这个键，回执里也没有）—— 零回归', async () => {
    const outcome = await assign();

    expect(outcome.hasExtraKey).toBe(false);
    expect(outcome.spec?.extraRwPaths).toBeUndefined();
    expect(outcome.receiptWorkspace?.extra_rw_paths).toBeUndefined();
  });

  it('空数组 ⇒ 同样不物化（等价于没声明）', async () => {
    const outcome = await assign([]);

    expect(outcome.hasExtraKey).toBe(false);
    expect(outcome.receiptWorkspace?.extra_rw_paths).toBeUndefined();
  });

  it('非法路径（相对 / ".." / ".git"）⇒ invalid_arguments **零副作用**拒收（不建单）', async () => {
    const illegal = ['relative/path', '/home/user/../etc', '/home/user/repo/.git', '/'];
    for (const candidate of illegal) {
      let thrown: McpToolError | null = null;
      try {
        await taskAssignTool.handler({
          character: 'ch_kimi',
          prompt: '非法路径',
          workspace: { extra_rw_paths: [candidate] },
          allowedPaths: ['reports'],
          verificationCommands: ['npm test'],
        }, host);
      } catch (error) {
        thrown = error as McpToolError;
      }
      expect(thrown?.code).toBe('invalid_arguments');
      // 零副作用：一条单都没建。
      expect(store.getState().tasks ?? []).toEqual([]);
    }
  });

  it('非法路径的报错点名是哪一条（逐条可定位）', async () => {
    let thrown: McpToolError | null = null;
    try {
      await taskAssignTool.handler({
        character: 'ch_kimi',
        prompt: '非法路径',
        workspace: { extra_rw_paths: ['/home/user/ok', 'relative/path'] },
        allowedPaths: ['reports'],
        verificationCommands: ['npm test'],
      }, host);
    } catch (error) {
      thrown = error as McpToolError;
    }
    expect(thrown?.code).toBe('invalid_arguments');
    expect(thrown?.message).toContain('workspace.extra_rw_paths[1]');
  });

  it('真门（注册表 schema 门 + 方言层）：广播拼写 extraRwPaths 与下划线拼写 extra_rw_paths 都收', async () => {
    const registry = buildToolRegistry(DEFAULT_MCP_TOOLS);
    const tool = registry.getTool('stratix_task_assign');
    expect(tool).toBeDefined();

    for (const spelling of [
      { extraRwPaths: [WORLD_REPO] },
      { extra_rw_paths: [WORLD_REPO] },
    ]) {
      const result = await tool!.handler({
        character: 'ch_kimi',
        prompt: 'world 仓里干活',
        workspace: spelling,
        allowedPaths: ['reports'],
        verificationCommands: ['npm test'],
      }, host);
      const envelope = result.structuredContent as { data: { task_id: string } };
      const task = (store.getState().tasks ?? []).find((item) => item.id === envelope.data.task_id);
      expect(task?.workspace?.extraRwPaths).toEqual([WORLD_REPO]);
    }
  });

  it('schema 广播面：workspace 里声明的是驼峰 extraRwPaths（下划线拼写一个都不许剩）', () => {
    const schema = taskAssignTool.inputSchema.properties?.workspace as {
      properties?: Record<string, unknown>;
    };
    const declared = Object.keys(schema.properties ?? {});

    expect(declared).toContain('extra_rw_paths');
    // 内部键是下划线口径；对外广播经方言层驼峰化（tools/list 那一面是 extraRwPaths）。
    expect(declared).not.toContain('extraRwPaths');
  });
});

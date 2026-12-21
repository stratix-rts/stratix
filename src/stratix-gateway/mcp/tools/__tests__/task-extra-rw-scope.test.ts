/**
 * 文件职责：**附加仓的写域声明**（`workspace.extra_rw_scope` · @since task_1797886639168_12）
 *   与**交付口附加仓审计**的协议层契约守卫。
 *
 * 钉住三件事：
 *   ① 派单面：声明的仓**必须已列进** `workspace.extra_rw_paths`（沙箱只给点名的仓开可写洞）
 *      —— 声明了没点名的仓 ⇒ `invalid_arguments` **零副作用拒收**（不建单、不建工作区）；
 *   ② 派单面：声明随基线一起落 sidecar（`task-extra-rw/<taskId>.json`）——
 *      附加仓的改动归属靠「派单时基线 vs 交付时现场」的差量，声明也走同一份落点；
 *   ③ 交付口：回执的 `extra_rw` 段**只在有话说时**出现（有改动 / 越界 / 判不了）——
 *      零改动 ⇒ 回执形状与本单引入前**逐字不变**（零回归）。
 *
 * 禁止事项：不打桩 core —— 拒收路径也要真过一遍 core（否则测的是「抛了个错」，不是「零副作用」）。
 */

import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';

import { emitCommand } from '../../../../core/bus';
import { createCoreRuntime } from '../../../../core/runtime';
import type { TaskDriverService } from '../../../../app/services/task-driver';
import { createStore, type CoreStore } from '../../../../core/store';
import type { HudCommand, WorldState } from '../../../../core/types';
import { createCoreMcpHost } from '../../context';
import { buildToolRegistry } from '../../registry';
import { McpToolError } from '../../envelope';
import type {
  ExtraRepoAuditOutcome,
  ExtraRepoBaselineCapture,
  McpHost,
  ToolCallResult,
} from '../../types';
import { taskAssignTool } from '../task';
import { taskCompleteTool } from '../pull';

const WORLD = '/home/hotjp/Work/stratix-world';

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

describe('附加仓写域声明与交付口附加仓审计（m4）', () => {
  let store: CoreStore;
  let stopRuntime: () => void;
  let dataDir: string;
  let captured: { taskId: string; repos: readonly string[]; declarations: readonly { repo: string; allowedPaths: readonly string[] }[] }[];

  beforeEach(async () => {
    store = makeStore();
    const runtime = createCoreRuntime({ store });
    stopRuntime = runtime.start();
    dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'extra-rw-scope-'));
    captured = [];
  });

  afterEach(() => stopRuntime());

  /** 带基线采集口的宿主（派单面）。 */
  function hostWithBaseline(): McpHost {
    const baseline: ExtraRepoBaselineCapture = async (input) => {
      captured.push({
        taskId: input.taskId,
        repos: [...input.repos],
        declarations: (input.declarations ?? []).map((item) => ({
          repo: item.repo,
          allowedPaths: [...item.allowedPaths],
        })),
      });
    };
    return createCoreMcpHost({
      store,
      dispatch: (command: HudCommand) => emitCommand(command),
      extraRepoBaseline: baseline,
    });
  }

  it('声明了已点名的仓 ⇒ 声明随基线一起落 sidecar', async () => {
    const host = hostWithBaseline();
    const result: ToolCallResult = await taskAssignTool.handler({
      character: 'ch_kimi',
      prompt: '在 world 仓里干活',
      workspace: {
        extra_rw_paths: [WORLD],
        extra_rw_scope: [{ repo: WORLD, scope_paths: ['assets/**'] }],
      },
      allowedPaths: ['reports'],
      verificationCommands: ['npm test'],
    }, host);

    const envelope = result.structuredContent as { data: { task_id: string } };
    expect(captured).toHaveLength(1);
    expect(captured[0]?.taskId).toBe(envelope.data.task_id);
    expect(captured[0]?.repos).toEqual([WORLD]);
    expect(captured[0]?.declarations).toEqual([{ repo: WORLD, allowedPaths: ['assets'] }]);
  });

  it('广播拼写（驼峰 extraRwScope / scopePaths）⇒ 同样收下（agent 照 tools/list 拼的键）', async () => {
    const host = hostWithBaseline();
    // 走**注册表**那条真链路（方言层 + schema 门）：广播出去的 schema 是驼峰，
    //   agent 照着它拼键 —— 这里钉住驼峰拼写能落到同一个内部键上。
    const registry = buildToolRegistry([taskAssignTool]);
    const spec = registry.getTool('stratix_task_assign');
    if (!spec) throw new Error('工具不存在');
    const result: ToolCallResult = await spec.handler({
      character: 'ch_kimi',
      prompt: '在 world 仓里干活',
      workspace: {
        extraRwPaths: [WORLD],
        extraRwScope: [{ repo: WORLD, scopePaths: ['assets/**'] }],
      },
      allowedPaths: ['reports'],
      verificationCommands: ['npm test'],
    }, host);

    const envelope = result.structuredContent as { data: { task_id: string } };
    expect(captured).toHaveLength(1);
    expect(captured[0]?.taskId).toBe(envelope.data.task_id);
    expect(captured[0]?.repos).toEqual([WORLD]);
    expect(captured[0]?.declarations).toEqual([{ repo: WORLD, allowedPaths: ['assets'] }]);
  });

  it('声明了未点名的仓 ⇒ invalid_arguments 零副作用拒收（不建单）', async () => {
    const host = hostWithBaseline();
    const before = (store.getState().tasks ?? []).length;
    await expect(taskAssignTool.handler({
      character: 'ch_kimi',
      prompt: '在没点名的仓里干活',
      workspace: {
        extra_rw_paths: [WORLD],
        extra_rw_scope: [{ repo: '/home/hotjp/Work/other-repo', scope_paths: ['assets'] }],
      },
      allowedPaths: ['reports'],
      verificationCommands: ['npm test'],
    }, host)).rejects.toBeInstanceOf(McpToolError);
    expect((store.getState().tasks ?? []).length).toBe(before);
    expect(captured).toHaveLength(0);
  });

  it('没声明 extra_rw_paths ⇒ 不采基线（派单行为逐字不变）', async () => {
    const host = hostWithBaseline();
    await taskAssignTool.handler({
      character: 'ch_kimi',
      prompt: '普通派单',
      workspace: {},
      allowedPaths: ['reports'],
      verificationCommands: ['npm test'],
    }, host);
    expect(captured).toHaveLength(0);
  });

  describe('交付口回执（extra_rw 段）', () => {
    /** 结局口齐全的替身宿主（只回执，不碰真账本）。 */
    function stubHost(outcome: ExtraRepoAuditOutcome | null): McpHost {
      const state = createStore({ activeInstanceId: 'project-a' }).getState();
      const drivers = {
        authorize: () => null,
      } as unknown as TaskDriverService;
      return {
        getWorldState: () => state,
        dispatchCommand: () => undefined,
        defaultDriver: 'external:mcp',
        drivers,
        completePullTask: (request) => ({
          ok: true,
          task_id: request.taskId,
          status: 'completed',
          stage: 'delivered',
          commit: null,
          claim_epoch: 1,
          identity: 'driver-fallback',
        }),
        ...(outcome ? { extraRepoAudit: async () => outcome } : {}),
      };
    }

    it('有改动 ⇒ 回执带 extra_rw 段（计数 + 明细路径）', async () => {
      const result = await taskCompleteTool.handler({
        task_id: 'task_1',
        summary: '改完了',
        worker_id: 'worker-a',
      }, stubHost({
        ok: true,
        declared: true,
        status: 'passed',
        audit: {
          status: 'passed',
          repos: [{
            repo: WORLD,
            state: 'changed',
            known: true,
            scope: 'repo_wide',
            allowedPaths: [],
            committedPaths: ['assets/lpc/banner.png'],
            dirtyPaths: [],
            changedCount: 1,
            violations: [],
          }],
          violations: [],
          changedRepoCount: 1,
          changedPathCount: 1,
        },
        auditPath: '/tmp/extra-rw-audit.json',
        summary: '附加可写仓 /home/hotjp/Work/stratix-world：1 个改动',
      }));

      const envelope = result.structuredContent as {
        data: { extra_rw?: { changed_path_count: number; repos: { repo: string; committed_paths: string[] }[] } };
      };
      expect(envelope.data.extra_rw?.changed_path_count).toBe(1);
      expect(envelope.data.extra_rw?.repos[0]?.repo).toBe(WORLD);
      expect(envelope.data.extra_rw?.repos[0]?.committed_paths).toEqual(['assets/lpc/banner.png']);
    });

    it('零改动 ⇒ 回执**不带** extra_rw 段（形状逐字不变）', async () => {
      const result = await taskCompleteTool.handler({
        task_id: 'task_1',
        summary: '没改东西',
        worker_id: 'worker-a',
      }, stubHost({
        ok: true,
        declared: true,
        status: 'passed',
        audit: {
          status: 'passed',
          repos: [{
            repo: WORLD,
            state: 'clean',
            known: true,
            scope: 'repo_wide',
            allowedPaths: [],
            committedPaths: [],
            dirtyPaths: [],
            changedCount: 0,
            violations: [],
          }],
          violations: [],
          changedRepoCount: 0,
          changedPathCount: 0,
        },
        auditPath: '/tmp/extra-rw-audit.json',
        summary: '附加可写仓 /home/hotjp/Work/stratix-world：零改动',
      }));

      const envelope = result.structuredContent as { data: Record<string, unknown> };
      expect(Object.prototype.hasOwnProperty.call(envelope.data, 'extra_rw')).toBe(false);
    });

    it('宿主没挂审计口 ⇒ 回执形状不变（缺席，不是失败）', async () => {
      const result = await taskCompleteTool.handler({
        task_id: 'task_1',
        summary: '交付',
        worker_id: 'worker-a',
      }, stubHost(null));

      const envelope = result.structuredContent as { data: Record<string, unknown> };
      expect(Object.prototype.hasOwnProperty.call(envelope.data, 'extra_rw')).toBe(false);
    });
  });
});

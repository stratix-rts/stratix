/**
 * 文件职责：**派单合同 target_repo** 的单测（@since task_1798354347777_3 · world-源任务交付形态）。
 *
 * 三组钉子（repo-ownership 纯函数在 service/__tests__/repo-ownership.test.ts）：
 *   ① 受理链零回归：缺省请求形状与引入前逐字相同（不读清单、回执无 target_repo 键）；
 *   ② 显式 target_repo=world + instance 透传 ⇒ 受理通过、回执回显顶层 target_repo 键、
 *      越界路径零副作用拒收（invalid_arguments + write_scope_outside_target_repo，
 *      清单真读 —— cwd=仓根时 repoRoot 解析成立）；
 *   ③ 词表外取值 ⇒ schema 门 invalid_arguments；
 *   ④ docs 线（@since task_1798415991026_31）：target_repo=docs 受理放行且回执 base_ref 自动钉
 *      docs/product-atlas（调用方显式 base_ref 赢）、清单里的代码面零副作用拒收、缺省单基点仍是 HEAD。
 *
 * 受理链用例走完整分发（createDefaultMcpServer schema 门 → handler），与 HTTP / stdio 同一条路；
 * 夹具照 task.test.ts：真 core 运行时 + 隔离 store，不打桩 core。受理面不物化 worktree
 * （物化归执行环的 task-workspace-lifecycle），本文件零 git 写操作。
 */

import { emitCommand } from '../../../core/bus';
import { createCoreRuntime } from '../../../core/runtime';
import { createStore, type CoreStore } from '../../../core/store';
import { DEFAULT_INSTANCE_ID, type WorldState } from '../../../core/types';
import { createCoreMcpHost } from '../context';
import type { McpEnvelope } from '../envelope';
import type { JsonRpcSuccessResponse, McpHost, ToolCallResult } from '../types';
import { createDefaultMcpServer } from '../server';
// ── 受理链（完整 schema 门 → handler）──────────────────────────────────────

const CHARACTERS = [
  { id: 'ch_kimi', name: 'Kimi', persona: '你是 Kimi', level: 7, experience: 120, agentKind: 'kimi' },
];

function makeStore(): CoreStore {
  return createStore({
    characters: CHARACTERS as unknown as WorldState['characters'],
    detectedAgents: [
      { kind: 'kimi', tier: 'T1', installed: true, status: 'installed', version: '1.0.0', path: '/usr/local/bin/kimi' },
    ],
    units: [
      { id: 'unit_kimi', name: 'Kimi', status: 'idle', missionId: null, power: 0, characterId: 'ch_kimi', online: true },
    ],
    tasks: [],
    missions: [],
  } as unknown as Parameters<typeof createStore>[0]);
}

type GateReceipt = { workspace: { target_repo?: string; base_ref?: string } | null; instance_id?: string };

/** 经统一 schema 门派单（与 HTTP / stdio 同一条路）；返回结构化信封。 */
async function callAssignViaGate(
  host: McpHost,
  args: Record<string, unknown>
): Promise<McpEnvelope<GateReceipt>> {
  const server = createDefaultMcpServer(host);
  const response = (await server.handlePayload({
    jsonrpc: '2.0',
    id: 'target-repo-gate',
    method: 'tools/call',
    params: {
      name: 'stratix_task_assign',
      arguments: {
        workspace: {}, allowedPaths: ['src'], verificationCommands: ['npm test'], ...args,
      },
    },
  })) as JsonRpcSuccessResponse;
  const result = response.result as ToolCallResult;
  return result.structuredContent as McpEnvelope<GateReceipt>;
}

describe('stratix_task_assign × workspace.target_repo（受理链）', () => {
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

  it('缺省（不带 target_repo）⇒ 受理通过、回执形状与引入前逐字相同（无 target_repo 键、无 instance_id 键）', async () => {
    const host = createCoreMcpHost({ store, dispatch: emitCommand });
    const envelope = await callAssignViaGate(host, { character: 'ch_kimi', prompt: '缺省单' });
    expect(envelope.ok).toBe(true);
    if (!envelope.ok) return;
    // 回执红线：缺省单不带 target_repo 键（workspace 段内外都不出现）。
    expect(JSON.stringify(envelope.data)).not.toContain('target_repo');
    expect(envelope.data.instance_id).toBeUndefined();
    expect(envelope.data.workspace).not.toBeNull();
  });

  it('显式 target_repo=world + instance ⇒ 受理通过、回执回显 target_repo 与 instance_id', async () => {
    const host = createCoreMcpHost({ store, dispatch: emitCommand });
    const envelope = await callAssignViaGate(host, {
      character: 'ch_kimi',
      prompt: 'world 单',
      instance: DEFAULT_INSTANCE_ID,
      workspace: { target_repo: 'world' },
    });
    expect(envelope.ok).toBe(true);
    if (!envelope.ok) return;
    // 回执红线：显式声明才带键（顶层 target_repo，run_receipt 之后；值 = 声明的 world）；
    // instance 透传时回执带 instance_id（顶层）。
    expect(envelope.data).toMatchObject({ target_repo: 'world' });
    expect(envelope.data.instance_id).toBe(DEFAULT_INSTANCE_ID);
  });

  it('world 单 + 纯 server 前缀写范围 ⇒ invalid_arguments 零副作用拒收（details 点名归属与 target_repo）', async () => {
    const host = createCoreMcpHost({ store, dispatch: emitCommand });
    // src/stratix-database/** 在真清单里全归 server（拆仓按文件语义切，纯 server 面）。
    const envelope = await callAssignViaGate(host, {
      character: 'ch_kimi',
      prompt: '越界 world 单',
      instance: DEFAULT_INSTANCE_ID,
      workspace: { target_repo: 'world' },
      allowedPaths: ['src/stratix-database'],
    });
    expect(envelope).toMatchObject({
      ok: false,
      error: {
        code: 'invalid_arguments',
        details: {
          reason: 'write_scope_outside_target_repo',
          ownership: 'server',
          target_repo: 'world',
        },
      },
    });
    // 零副作用：没建出任务。
    expect(store.getState().tasks ?? []).toHaveLength(0);
  });

  it('词表外取值 ⇒ schema 门 invalid_arguments', async () => {
    const host = createCoreMcpHost({ store, dispatch: emitCommand });
    const envelope = await callAssignViaGate(host, {
      character: 'ch_kimi',
      prompt: '词表外',
      workspace: { target_repo: 'galaxy' },
    });
    expect(envelope).toMatchObject({ ok: false, error: { code: 'invalid_arguments' } });
    expect(store.getState().tasks ?? []).toHaveLength(0);
  });

  // ── docs 线（@since task_1798415991026_31）────────────────────────────────────

  it('docs 单 + 文档面写范围 ⇒ 受理通过、回执回显 target_repo=docs 且 base_ref 自动钉 docs/product-atlas', async () => {
    const host = createCoreMcpHost({ store, dispatch: emitCommand });
    const envelope = await callAssignViaGate(host, {
      character: 'ch_kimi',
      prompt: '文档线单',
      instance: DEFAULT_INSTANCE_ID,
      workspace: { target_repo: 'docs' },
      allowedPaths: ['docs/integration-swimlanes.md', 'reports/weak-model'],
    });
    expect(envelope.ok).toBe(true);
    if (!envelope.ok) return;
    expect(envelope.data).toMatchObject({ target_repo: 'docs' });
    // 没给 base_ref ⇒ 受理面替文档单钉到 docs 线分支 tip（缺省 HEAD 是 master 系的）。
    expect(envelope.data.workspace?.base_ref).toBe('docs/product-atlas');
  });

  it('docs 单 + 显式 base_ref ⇒ 调用方赢（受理面不覆盖；派单脚本按自己口径传 origin/...）', async () => {
    const host = createCoreMcpHost({ store, dispatch: emitCommand });
    const envelope = await callAssignViaGate(host, {
      character: 'ch_kimi',
      prompt: '文档线单（显式基点）',
      instance: DEFAULT_INSTANCE_ID,
      workspace: { target_repo: 'docs', base_ref: 'origin/docs/product-atlas' },
      allowedPaths: ['docs/x.md'],
    });
    expect(envelope.ok).toBe(true);
    if (!envelope.ok) return;
    expect(envelope.data.workspace?.base_ref).toBe('origin/docs/product-atlas');
  });

  it('docs 单 + 清单里的代码面写范围 ⇒ invalid_arguments 零副作用拒收（否定式判据，含混合前缀）', async () => {
    const host = createCoreMcpHost({ store, dispatch: emitCommand });
    for (const allowedPaths of [['src/stratix-database'], ['src/app']]) {
      const envelope = await callAssignViaGate(host, {
        character: 'ch_kimi',
        prompt: '越界 docs 单',
        instance: DEFAULT_INSTANCE_ID,
        workspace: { target_repo: 'docs' },
        allowedPaths,
      });
      expect(envelope).toMatchObject({
        ok: false,
        error: {
          code: 'invalid_arguments',
          details: { reason: 'write_scope_outside_target_repo', target_repo: 'docs' },
        },
      });
      // 零副作用：两轮拒收都没建出任务。
      expect(store.getState().tasks ?? []).toHaveLength(0);
    }
  });

  it('缺省单（不带 target_repo）基点仍是 HEAD —— docs 缺省基点只给 docs 单（回归钉）', async () => {
    const host = createCoreMcpHost({ store, dispatch: emitCommand });
    const envelope = await callAssignViaGate(host, { character: 'ch_kimi', prompt: '缺省单基点' });
    expect(envelope.ok).toBe(true);
    if (!envelope.ok) return;
    expect(envelope.data.workspace?.base_ref).toBe('HEAD');
    expect(JSON.stringify(envelope.data)).not.toContain('docs/product-atlas');
  });
});

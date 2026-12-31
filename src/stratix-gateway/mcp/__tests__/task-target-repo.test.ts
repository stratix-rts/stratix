/**
 * 文件职责：**派单合同 target_repo** 的单测（@since task_1798354347777_3 · world-源任务交付形态；
 * R3 续 · @since task_1798751677513_7 补 world 线的**登记检出**解析契约）。
 *
 * 三组钉子（repo-ownership 纯函数在 service/__tests__/repo-ownership.test.ts）：
 *   ① 受理链零回归：缺省请求形状与引入前逐字相同（不读清单、回执无 target_repo 键）；
 *   ② 显式 target_repo=world + **已登记为 world 项目的承接 instance** ⇒ 受理通过、回执回显
 *      顶层 target_repo 键、越界路径零副作用拒收（invalid_arguments + write_scope_outside_target_repo，
 *      清单真读 —— cwd=仓根时 repoRoot 解析成立）；
 *      **负例（R3 补）**：承接 instance 未登记 / 登记的检出就是主仓 ⇒ 零副作用拒收，
 *      **绝不回退 server**（那正是本单的静默回退事故）；
 *   ③ 词表外取值 ⇒ schema 门 invalid_arguments；
 *   ④ docs 线（@since task_1798415991026_31）：target_repo=docs 受理放行且回执 base_ref 自动钉
 *      docs/product-atlas（调用方显式 base_ref 赢）、清单里的代码面零副作用拒收、缺省单基点仍是 HEAD。
 *
 * 受理链用例走完整分发（createDefaultMcpServer schema 门 → handler），与 HTTP / stdio 同一条路；
 * 夹具照 task.test.ts：真 core 运行时 + 隔离 store，不打桩 core。受理面不物化 worktree
 * （物化归执行环的 task-workspace-lifecycle），本文件零 git 写操作。
 *
 * ★ R3 口径修订（task_1798751677513_7）：world 单的**受理前提**变了 ——
 *   引入共享解析口（service/target-repo-resolver.ts）后，world 声明必须由**承接 instance 的
 *   项目登记检出**给出那份仓；world 未登记 / 检出不可用 / 检出就是主仓 ⇒ 结构化拒收
 *   （原 SPEC §1「world 未登记…结构化拒绝，不得回退 server」）。
 *   ⇒ 原用例 ② 用的承接 instance 是 `DEFAULT_INSTANCE_ID`（= **server** 那本沙盒），在旧口径下
 *   只是「透传一个 instance」的占位，在新口径下**恰是「world 单落回 server」的事故形态** ⇒
 *   原断言（受理通过）与新契约**互斥**。本轮把该用例改成**已登记的 world instance**
 *   （保留「受理通过 + 回执回显 target_repo 与 instance_id」的原意），并**另加**两条负例
 *   钉住「world 未登记 ⇒ 零副作用拒收」。**不删断言、不放宽契约**。
 */

import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

import { emitCommand } from '../../../core/bus';
import { createCoreRuntime } from '../../../core/runtime';
import { createStore, type CoreStore } from '../../../core/store';
import { DEFAULT_INSTANCE_ID, type WorldState } from '../../../core/types';
import type { ProjectRegistryService } from '../../../app/services/project-registry';
import { createCoreMcpHost } from '../context';
import type { McpEnvelope } from '../envelope';
import type { JsonRpcSuccessResponse, McpHost, ToolCallResult } from '../types';
import { createDefaultMcpServer } from '../server';
// ── 受理链（完整 schema 门 → handler）──────────────────────────────────────

/** world 线的承接副本 id（projectRegistry 里按这个 id 直登 world 检出）。 */
const WORLD_INSTANCE_ID = 'wsp_world';

const CHARACTERS = [
  { id: 'ch_kimi', name: 'Kimi', persona: '你是 Kimi', level: 7, experience: 120, agentKind: 'kimi' },
  // world 线承接角色：**归属副本必须就是 world 那本**（承接角色归属与承接 instance 不一致时
  //   另有 character_instance_mismatch 那道闸 —— 那是「派错副本」，不是「派错仓」）。
  { id: 'ch_world', name: 'World', persona: '你在 world 副本', level: 7, experience: 120, agentKind: 'kimi', instanceId: WORLD_INSTANCE_ID },
];

function makeStore(): CoreStore {
  return createStore({
    characters: CHARACTERS as unknown as WorldState['characters'],
    detectedAgents: [
      { kind: 'kimi', tier: 'T1', installed: true, status: 'installed', version: '1.0.0', path: '/usr/local/bin/kimi' },
    ],
    units: [
      { id: 'unit_kimi', name: 'Kimi', status: 'idle', missionId: null, power: 0, characterId: 'ch_kimi', online: true },
      { id: 'unit_world', name: 'World', status: 'idle', missionId: null, power: 0, characterId: 'ch_world', online: true },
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

// ── 目标仓解析口要用的**真登记检出**（临时 git 仓；不打桩 fs）────────────────

/** 造一个真 git 仓（有 .git ⇒ 检出可用探针放行）。 */
function makeTempCheckout(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  execFileSync('git', ['init', '-q', '-b', 'master', '.'], { cwd: dir, encoding: 'utf8' });
  fs.writeFileSync(path.join(dir, 'README.md'), '# fixture\n', 'utf8');
  execFileSync('git', ['add', 'README.md'], { cwd: dir, encoding: 'utf8' });
  execFileSync(
    'git',
    ['-c', 'user.email=worker@example.invalid', '-c', 'user.name=worker', 'commit', '-q', '-m', 'init'],
    { cwd: dir, encoding: 'utf8' },
  );
  return dir;
}

/**
 * 项目注册表读口（只实现 resolver 读的那三个字段：projectId / checkoutPath / status）。
 *
 * why 用真登记形态（server 一条 + world 一条）：resolver 的「world 的登记检出**就是主仓** ⇒
 *   判不了」那条硬校验要拿 server 那条比 —— 只给 world 一条时 serverRoot 判不出来，那条校验
 *   整条走不到（形同虚设）。
 */
function fakeRegistry(projects: readonly { projectId: string; checkoutPath: string; status: string }[]): ProjectRegistryService {
  return {
    list: () => projects as never,
  } as unknown as ProjectRegistryService;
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

  // ── world 线（R3：受理前提 = 承接 instance 在项目注册表里直登一份 world 检出）──────────

  describe('world 线（登记检出解析）', () => {
    let serverCheckout: string;
    let worldCheckout: string;

    beforeAll(() => {
      serverCheckout = makeTempCheckout('stratix-target-repo-server-');
      worldCheckout = makeTempCheckout('stratix-target-repo-world-');
    });

    afterAll(() => {
      fs.rmSync(serverCheckout, { recursive: true, force: true });
      fs.rmSync(worldCheckout, { recursive: true, force: true });
    });

    it('world + 已登记的 world 承接实例 ⇒ 受理通过、回执回显 target_repo 与 instance_id', async () => {
      const host = createCoreMcpHost({
        store,
        dispatch: emitCommand,
        projectRegistry: fakeRegistry([
          { projectId: 'stratix', checkoutPath: serverCheckout, status: 'active' },
          { projectId: WORLD_INSTANCE_ID, checkoutPath: worldCheckout, status: 'active' },
        ]),
      });
      const envelope = await callAssignViaGate(host, {
        character: 'ch_world',
        prompt: 'world 单',
        instance: WORLD_INSTANCE_ID,
        workspace: { target_repo: 'world' },
      });
      expect(envelope.ok).toBe(true);
      if (!envelope.ok) return;
      // 回执红线：显式声明才带键（顶层 target_repo，run_receipt 之后；值 = 声明的 world）；
      // instance 透传时回执带 instance_id（顶层）。
      expect(envelope.data).toMatchObject({ target_repo: 'world' });
      expect(envelope.data.instance_id).toBe(WORLD_INSTANCE_ID);
      // world 线的缺省基点钉**目标仓**的主线（master），不是 HEAD、不是 server 的 master。
      expect(envelope.data.workspace?.base_ref).toBe('master');
    });

    it('world + 承接实例登记的检出**就是主仓** ⇒ 零副作用拒收（目标类型不匹配，不回退 server）', async () => {
      // 承接实例是 server 那本沙盒（wsp_sandbox ⇒ 旧别名映射到 stratix = 主仓）——
      //   声明 world 却只能解析到主仓 ⇒ 正是「静默回退 server」的事故形态 ⇒ 必须拒收。
      const host = createCoreMcpHost({
        store,
        dispatch: emitCommand,
        projectRegistry: fakeRegistry([
          { projectId: 'stratix', checkoutPath: serverCheckout, status: 'active' },
          { projectId: WORLD_INSTANCE_ID, checkoutPath: worldCheckout, status: 'active' },
        ]),
      });
      const envelope = await callAssignViaGate(host, {
        character: 'ch_kimi',
        prompt: 'world 单（承接实例是 server 那本）',
        instance: DEFAULT_INSTANCE_ID,
        workspace: { target_repo: 'world' },
      });
      expect(envelope.ok).toBe(false);
      expect(envelope).toMatchObject({
        ok: false,
        error: { code: 'invalid_arguments', details: { reason: 'target_repo_checkout_mismatch' } },
      });
      // 零副作用：没建出任务。
      expect(store.getState().tasks ?? []).toHaveLength(0);
    });

    it('world + 宿主没有项目注册表读口 ⇒ 零副作用拒收（判不出 world 检出，不回退 server）', async () => {
      const host = createCoreMcpHost({ store, dispatch: emitCommand });
      const envelope = await callAssignViaGate(host, {
        character: 'ch_world',
        prompt: 'world 单（宿主无注册表）',
        instance: WORLD_INSTANCE_ID,
        workspace: { target_repo: 'world' },
      });
      expect(envelope.ok).toBe(false);
      expect(envelope).toMatchObject({
        ok: false,
        error: { code: 'invalid_arguments', details: { reason: 'target_repo_instance_unregistered' } },
      });
      expect(store.getState().tasks ?? []).toHaveLength(0);
    });

    it('world + 承接实例未登记 ⇒ 零副作用拒收（不回退 server）', async () => {
      const host = createCoreMcpHost({
        store,
        dispatch: emitCommand,
        projectRegistry: fakeRegistry([
          { projectId: 'stratix', checkoutPath: serverCheckout, status: 'active' },
        ]),
      });
      const envelope = await callAssignViaGate(host, {
        character: 'ch_world',
        prompt: 'world 单（承接实例未登记）',
        instance: WORLD_INSTANCE_ID,
        workspace: { target_repo: 'world' },
      });
      expect(envelope.ok).toBe(false);
      expect(envelope).toMatchObject({
        ok: false,
        error: { code: 'invalid_arguments', details: { reason: 'target_repo_instance_unregistered' } },
      });
      expect(store.getState().tasks ?? []).toHaveLength(0);
    });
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

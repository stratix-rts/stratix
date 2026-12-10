/**
 * 文件职责：词表两个端口的生产实现（service/label-ports.ts）与副驾端点补齐的单测 ——
 *   wave-a 评审收修 A0-1 / A0-2 / A0-3 / INT-1。
 *   ① 校验口：在词表里 / 不在；词表改了立即生效（不缓存）；
 *   ② 引用计数：任务（kind / requires / excludes）与画像（能力登记表）的真实计数；
 *   ③ 跨切片：真计数接到 `stratix_label_define` ⇒ 仍有任务或画像在用的标签移除不掉（label_in_use 口径），没人用的移得掉；
 *   ④ 副驾端点：白名单里新加的五件工具在副驾端点上真的能调（三个存储都挂上了），白名单外的照旧拒。
 * 输入：真临时目录 + 真落盘 store（词表 / 能力登记表 / 调度策略）+ 真 MCP server（公共端点与副驾端点各一）。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 不给端口打桩 —— 这里验的就是「真实现」；
 *   2. 不直接调 handler —— 走完整协议路径（schema 门 + 信封 + isError）；
 *   3. 不断言「没抛」—— 每类失败都要断言信封里的 error.code。
 */

import fs from 'fs';
import path from 'path';

import { createDispatchPolicyService } from '../../../app/services/dispatch-policy-service';
import { createNodeCapabilityStore } from '../../../app/services/persistence/capability-store';
import { createNodeLabelStore } from '../../../app/services/persistence/label-store';
import { parseCapabilityRecord } from '../../../core/capability';
import { INITIAL_LABEL_VOCABULARY } from '../../../core/labels';
import { createStore } from '../../../core/store';
import { createQueuedTask } from '../../../core/task';
import { PULL_TASK_UNASSIGNED_CHARACTER_ID } from '../../../core/types';

import { ATLAS_COPILOT_MCP_TOOL_NAMES, createAtlasCopilotMcpServer } from '../../mcp/copilot';
import { createCoreMcpHost } from '../../mcp/context';
import { createDefaultMcpServer, type McpServer } from '../../mcp/server';
import type { ToolCallResult } from '../../mcp/types';

import { createLabelReferenceCounter, createLabelValidator } from '../label-ports';

/** 临时根落在真正的系统 `/tmp`（同 dispatch-pump-wiring.test.ts：TMPDIR 可能被指进别的 git 工作区）。 */
const SYSTEM_TMP_ROOT = '/tmp';
const QUEUED_AT = 5_000_000 - 120_000;

interface Envelope {
  readonly ok: boolean;
  readonly data?: Record<string, unknown>;
  readonly error?: {
    readonly code: string;
    readonly message: string;
    readonly hint?: string;
    readonly details?: Record<string, unknown>;
  };
}

/** 一张带标签的拉取式任务单（形状与 core/dispatch 的匹配测试同一句）。 */
function labelledTask(
  id: string,
  labels: { readonly kind: string; readonly requires?: readonly string[]; readonly excludes?: readonly string[] },
): ReturnType<typeof createQueuedTask> {
  return createQueuedTask({
    id,
    characterId: PULL_TASK_UNASSIGNED_CHARACTER_ID,
    prompt: `# 标题 ${id}\n\n正文`,
    createdAt: QUEUED_AT,
    source: 'pull',
    pipeline: { stage: 'queued', attempts: 0 },
    family: 'code',
    difficulty: 'simple',
    labels,
  });
}

describe('词表端口的生产实现（service/label-ports.ts · wave-a 评审收修 A0-1 / A0-2 / A0-3）', () => {
  let dataDir: string;
  let logs: string[];
  let store: ReturnType<typeof createStore>;

  beforeEach(() => {
    dataDir = fs.mkdtempSync(path.join(SYSTEM_TMP_ROOT, 'stratix-label-ports-'));
    logs = [];
    // 每条用例一份新的世界态：引用计数读的是世界态里的任务单，用例之间不能互相带任务。
    store = createStore();
  });
  afterEach(() => {
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const labelStore = () => createNodeLabelStore({ dataDir, logger: (line) => logs.push(line) });
  const capabilityStore = () =>
    createNodeCapabilityStore({ dataDir, logger: (line) => logs.push(line) });

  /** 与组合根同一套接线：三个存储 + 两个端口闭包，公共端点与副驾端点共用同一个 host 对象的构造参数。 */
  const makeHost = () =>
    createCoreMcpHost({
      store,
      labelStore: labelStore(),
      capabilityStore: capabilityStore(),
      dispatchPolicy: createDispatchPolicyService({ dataDir, warn: (message) => logs.push(message) }),
      labelValidator: createLabelValidator(labelStore()),
      countLabelReferences: createLabelReferenceCounter({ store, capabilityStore: capabilityStore() }),
    });

  async function call(server: McpServer, name: string, args: Record<string, unknown>): Promise<Envelope> {
    const response = await server.handlePayload({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name, arguments: args },
    });
    const result = (response as { result: ToolCallResult }).result;
    return result.structuredContent as Envelope;
  }

  describe('labelValidator（入队查词表）', () => {
    it('在起始词表里的标签回 true，不在的回 false；形态歪的也回 false（不抛）', () => {
      const validator = createLabelValidator(labelStore());
      expect(validator('kind:tests')).toBe(true);
      expect(validator('lang:ts')).toBe(true);
      expect(validator('kind:cobol')).toBe(false);
      expect(validator('lang:go')).toBe(false);
      expect(validator('不是标签')).toBe(false);
      expect(validator('')).toBe(false);
      // 起始词表本身没被动过。
      expect(labelStore().load()).toEqual(INITIAL_LABEL_VOCABULARY);
    });

    it('词表改了立即生效：加进词表的标签下一次问就是 true（校验口不缓存）', async () => {
      const server = createDefaultMcpServer(makeHost());
      const validator = createLabelValidator(labelStore());
      expect(validator('lang:rust')).toBe(false);
      const added = await call(server, 'stratix_label_define', { action: 'add', labels: ['lang:rust'] });
      expect(added.ok).toBe(true);
      expect(validator('lang:rust')).toBe(true);
    });
  });

  describe('countLabelReferences（移除标签前查引用）', () => {
    it('数任务：kind（按 kind:<名字> 比）/ requires / excludes 各算一次引用，同一张任务单重复出现只记 1', () => {
      store.patch({
        tasks: [
          labelledTask('t1', { kind: 'tests' }),
          labelledTask('t2', { kind: 'tests', requires: ['lang:ts', 'lang:ts'], excludes: ['lang:go'] }),
          labelledTask('t3', { kind: 'feature', requires: ['lang:ts'] }),
        ],
      });
      const count = createLabelReferenceCounter({ store, capabilityStore: capabilityStore() });
      expect(count('kind:tests')).toEqual({ tasks: 2, profiles: 0 });
      expect(count('lang:ts')).toEqual({ tasks: 2, profiles: 0 });
      expect(count('lang:go')).toEqual({ tasks: 1, profiles: 0 });
      expect(count('skill:review')).toEqual({ tasks: 0, profiles: 0 });
    });

    it('数画像：能力登记表里 labels 含它的记录数（与任务计数分开给）', () => {
      capabilityStore().save({
        records: [
          parseCapabilityRecord({
            key: 'openclaw+mini',
            runtime: 'openclaw',
            model: 'mini',
            competence: { code: 'medium', docs: 'medium', ui: 'medium', analysis: 'medium' },
            labels: ['lang:ts', 'skill:review'],
          }) ?? fail('夹具前置不成立：能力记录应能解析'),
          parseCapabilityRecord({
            key: 'openclaw+big',
            runtime: 'openclaw',
            model: 'big',
            competence: { code: 'hard', docs: 'hard', ui: 'hard', analysis: 'hard' },
            labels: ['lang:ts'],
          }) ?? fail('夹具前置不成立：能力记录应能解析'),
        ],
      });
      store.patch({ tasks: [labelledTask('t1', { kind: 'tests', requires: ['lang:ts'] })] });
      const count = createLabelReferenceCounter({ store, capabilityStore: capabilityStore() });
      expect(count('lang:ts')).toEqual({ tasks: 1, profiles: 2 });
      expect(count('skill:review')).toEqual({ tasks: 0, profiles: 1 });
    });
  });

  describe('跨切片：真计数接到 stratix_label_define（A0 词表 × A1 任务字段 × A0 登记表）', () => {
    it('仍有任务在用的标签移除不掉：invalid_arguments，details 里带任务数；词表文件一个字不改', async () => {
      store.patch({ tasks: [labelledTask('t1', { kind: 'tests', excludes: ['lang:go'] })] });
      const server = createDefaultMcpServer(makeHost());
      // 先把 lang:go 加进词表（它不在起始词表里），再试着移除。
      expect((await call(server, 'stratix_label_define', { action: 'add', labels: ['lang:go'] })).ok).toBe(true);
      const before = labelStore().load();

      const removed = await call(server, 'stratix_label_define', { action: 'remove', labels: ['lang:go'] });
      expect(removed.ok).toBe(false);
      expect(removed.error?.code).toBe('invalid_arguments');
      expect(removed.error?.details).toMatchObject({ label: 'lang:go', tasks: 1 });
      expect(labelStore().load()).toEqual(before);
    });

    it('只剩画像在用的标签同样移除不掉；任务与画像都不再用它之后移得掉', async () => {
      capabilityStore().save({
        records: [
          parseCapabilityRecord({
            key: 'openclaw+mini',
            runtime: 'openclaw',
            model: 'mini',
            competence: { code: 'medium', docs: 'medium', ui: 'medium', analysis: 'medium' },
            labels: ['lang:ts'],
          }) ?? fail('夹具前置不成立：能力记录应能解析'),
        ],
      });
      const server = createDefaultMcpServer(makeHost());

      const blocked = await call(server, 'stratix_label_define', { action: 'remove', labels: ['lang:ts'] });
      expect(blocked.ok).toBe(false);
      expect(blocked.error?.details).toMatchObject({ label: 'lang:ts', tasks: 0, profiles: 1 });
      expect(labelStore().load()).toEqual(INITIAL_LABEL_VOCABULARY);

      // 画像不再用这个标签 ⇒ 引用归零 ⇒ 移除成功，且立即反映到盘上。
      capabilityStore().save({ records: [] });
      const removed = await call(server, 'stratix_label_define', { action: 'remove', labels: ['lang:ts'] });
      expect(removed.ok).toBe(true);
      expect(removed.data).toMatchObject({ action: 'remove', removed: ['lang:ts'] });
      expect(labelStore().load().lang).not.toContain('ts');
    });
  });

  describe('副驾端点（A0-3）', () => {
    /** 评审 A0-3 点名的五件：调度策略两件 + 词表 + 能力登记表两件里的三件。 */
    const ADDED = [
      'stratix_dispatch_policy_get',
      'stratix_dispatch_policy_set',
      'stratix_label_define',
      'stratix_capability_get',
      'stratix_worker_profile_set',
    ] as const;

    it('白名单含这五件，且副驾端点的 tools/list 里真的有它们', async () => {
      for (const name of ADDED) expect(ATLAS_COPILOT_MCP_TOOL_NAMES).toContain(name);
      const server = createAtlasCopilotMcpServer(makeHost());
      const listed = (await server.handlePayload({ jsonrpc: '2.0', id: 1, method: 'tools/list' })) as {
        result: { tools: Array<{ name: string }> };
      };
      const names = listed.result.tools.map((tool) => tool.name);
      for (const name of ADDED) expect(names).toContain(name);
    });

    it('三件只读工具在副驾端点上真的能调（三个存储都挂上了），不报 internal_error', async () => {
      const server = createAtlasCopilotMcpServer(makeHost());
      const policy = await call(server, 'stratix_dispatch_policy_get', {});
      expect(policy.ok).toBe(true);
      expect(policy.data).not.toHaveProperty('error');

      const labels = await call(server, 'stratix_label_define', { action: 'list' });
      expect(labels.ok).toBe(true);

      const capabilities = await call(server, 'stratix_capability_get', {});
      expect(capabilities.ok).toBe(true);
    });

    it('副驾端点上写词表与写画像落得到盘上（与公共端点同一份文件）；白名单外的工具照旧拒', async () => {
      const server = createAtlasCopilotMcpServer(makeHost());
      const added = await call(server, 'stratix_label_define', { action: 'add', labels: ['lang:rust'] });
      expect(added.ok).toBe(true);
      // 词表落盘按命名空间分桶存裸名字（lang: ['css', 'python', 'rust', 'ts']）。
      expect(labelStore().load().lang).toContain('rust');

      const profile = await call(server, 'stratix_worker_profile_set', {
        key: 'openclaw+mini',
        patch: { labels: ['lang:ts'] },
      });
      expect(profile.ok).toBe(true);
      expect(capabilityStore().load().records.map((record) => record.labels)).toEqual([['lang:ts']]);

      // 白名单外的工具：副驾端点不区分「没注册」与「不许调」—— 在它的注册表里就是不存在，
      // 回 JSON-RPC 参数级错误（-32602，与「未知工具」同一条出口），不进 isError 信封。
      const response = (await server.handlePayload({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'stratix_task_claim', arguments: { claim: false } },
      })) as { error?: { code: number; message: string } };
      expect(response.error?.code).toBe(-32602);
      expect(response.error?.message).toContain('stratix_task_claim');
    });
  });
});

function fail(message: string): never {
  throw new Error(message);
}

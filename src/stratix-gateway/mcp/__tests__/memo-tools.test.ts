/**
 * 文件职责：备忘录四件 MCP 工具（task_1797477892077_1 · 三层分域备忘录 · D3）的单测 ——
 *   副驾视图**注册**四件 / worker 视图**一件都不许有**（硬约束）/ 端口未接时报错 /
 *   写 → 列 → 读 → 删的真落盘回环 / 形状不合法即拒。
 * 输入：真 MCP server（走完整协议路径）+ 真落盘 memo store（临时目录）。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 不直接调 handler —— 走 tools/call（schema 门 + 信封 + isError）；
 *   2. 不打桩落盘 —— 分域落位只有真文件验得住；
 *   3. 不断言"没抛" —— 每类失败都要断言 error.code。
 */

import fs from 'fs';
import os from 'os';
import path from 'path';

import { createNodeMemoStore, type MemoStore } from '../../../app/services/persistence/memo-store';
import { createStore } from '../../../core/store';
import { ATLAS_COPILOT_MCP_TOOL_NAMES, createAtlasCopilotMcpServer } from '../copilot';
import { MEMO_MCP_TOOL_NAMES } from '../tools/memo';
import { WORKER_MCP_TOOL_NAMES, createWorkerMcpServer } from '../worker';
import type { McpHost, ToolCallResult } from '../types';

interface Envelope {
  readonly ok: boolean;
  readonly data?: Record<string, unknown>;
  readonly error?: { readonly code: string; readonly message: string; readonly hint: string };
}

describe('MCP 工具面 · 备忘录四件（副驾专用）', () => {
  let dataDir: string;

  beforeEach(() => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-memo-'));
  });

  afterEach(() => {
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const makeStore = (): MemoStore => createNodeMemoStore({ dataDir });

  const makeHost = (memo?: MemoStore): McpHost => {
    const baseState = createStore().getState();
    return {
      getWorldState: () => baseState,
      dispatchCommand: () => undefined,
      ...(memo ? { memo } : {}),
    };
  };

  async function call(
    host: McpHost,
    name: string,
    args: Record<string, unknown>
  ): Promise<ToolCallResult> {
    // 备忘录四件注册在**副驾视图**（ATLAS_MCP_TOOLS + 副驾白名单）⇒ 走副驾端点，
    //   不在主面 / worker 面（那两面看不见它们）。
    const server = createAtlasCopilotMcpServer(host);
    const response = await server.handlePayload({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name, arguments: args },
    });
    return (response as { result: ToolCallResult }).result;
  }

  const envelopeOf = (result: ToolCallResult): Envelope =>
    result.structuredContent as Envelope;

  it('副驾视图注册了备忘录四件（列 / 读 / 写 / 删）', () => {
    for (const name of MEMO_MCP_TOOL_NAMES) {
      expect(ATLAS_COPILOT_MCP_TOOL_NAMES).toContain(name);
    }
    expect(MEMO_MCP_TOOL_NAMES).toEqual([
      'stratix_memo_list',
      'stratix_memo_get',
      'stratix_memo_set',
      'stratix_memo_delete',
    ]);
  });

  it('worker 视图**一件都不许有**备忘录工具（硬约束）', () => {
    for (const name of MEMO_MCP_TOOL_NAMES) {
      expect(WORKER_MCP_TOOL_NAMES).not.toContain(name);
    }
  });

  it('副驾面装配不抛错（白名单没有悬空项）', () => {
    const host = makeHost();
    expect(() => createAtlasCopilotMcpServer(host)).not.toThrow();
  });

  it('副驾面 tools/list 里能看到备忘录四件', async () => {
    const server = createAtlasCopilotMcpServer(makeHost(makeStore()));
    const response = await server.handlePayload({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
    const result = (response as { result: { tools: Array<{ name: string }> } }).result;
    const names = result.tools.map((tool) => tool.name);
    for (const name of MEMO_MCP_TOOL_NAMES) {
      expect(names).toContain(name);
    }
  });

  it('worker 面 tools/list 里看不到备忘录四件', async () => {
    const server = createWorkerMcpServer(makeHost(makeStore()));
    const response = await server.handlePayload({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
    const result = (response as { result: { tools: Array<{ name: string }> } }).result;
    const names = result.tools.map((tool) => tool.name);
    for (const name of MEMO_MCP_TOOL_NAMES) {
      expect(names).not.toContain(name);
    }
  });

  it('没接 memo 端口 ⇒ 四件工具都如实报 internal_error', async () => {
    const host = makeHost();
    for (const [name, args] of [
      ['stratix_memo_list', { scope: 'system' }],
      ['stratix_memo_get', { scope: 'system', title: '车道画像' }],
      ['stratix_memo_set', { scope: 'system', title: '车道画像', content: '正文', updatedBy: 'copilot' }],
      ['stratix_memo_delete', { scope: 'system', title: '车道画像' }],
    ] as Array<[string, Record<string, unknown>]>) {
      const result = await call(host, name, args);
      const envelope = envelopeOf(result);
      expect(envelope.ok).toBe(false);
      expect(envelope.error?.code).toBe('internal_error');
    }
  });

  it('写 → 列 → 读 → 删 的真落盘回环', async () => {
    const host = makeHost(makeStore());

    const written = envelopeOf(
      await call(host, 'stratix_memo_set', {
        scope: 'project:stratix',
        title: '提交纪律',
        content: '提交前先跑门禁。',
        updatedBy: 'copilot',
      }),
    );
    expect(written.ok).toBe(true);
    expect((written.data?.memo as { title: string }).title).toBe('提交纪律');

    const listed = envelopeOf(await call(host, 'stratix_memo_list', { scope: 'project:stratix' }));
    expect(listed.ok).toBe(true);
    expect(listed.data?.count).toBe(1);

    const got = envelopeOf(
      await call(host, 'stratix_memo_get', { scope: 'project:stratix', title: '提交纪律' }),
    );
    expect(got.ok).toBe(true);
    expect(got.data?.found).toBe(true);

    const deleted = envelopeOf(
      await call(host, 'stratix_memo_delete', { scope: 'project:stratix', title: '提交纪律' }),
    );
    expect(deleted.ok).toBe(true);
    expect(deleted.data?.deleted).toBe(true);

    const after = envelopeOf(await call(host, 'stratix_memo_list', { scope: 'project:stratix' }));
    expect(after.data?.count).toBe(0);
  });

  it('跨项目零串扰：A 项目写的东西，B 项目列不出来', async () => {
    const host = makeHost(makeStore());
    await call(host, 'stratix_memo_set', {
      scope: 'project:alpha',
      title: 'A 规范',
      content: 'A 正文',
      updatedBy: 'copilot',
    });
    const beta = envelopeOf(await call(host, 'stratix_memo_list', { scope: 'project:beta' }));
    expect(beta.data?.count).toBe(0);
  });

  it('scope 形状不合法 ⇒ invalid_arguments（零副作用）', async () => {
    const host = makeHost(makeStore());
    const result = await call(host, 'stratix_memo_set', {
      scope: 'project:../escape',
      title: '越界',
      content: '正文',
      updatedBy: 'copilot',
    });
    const envelope = envelopeOf(result);
    expect(envelope.ok).toBe(false);
    expect(envelope.error?.code).toBe('invalid_arguments');
  });

  it('audience 非法 ⇒ invalid_arguments', async () => {
    const host = makeHost(makeStore());
    const result = await call(host, 'stratix_memo_set', {
      scope: 'project:stratix',
      audience: 'everyone',
      title: '标题',
      content: '正文',
      updatedBy: 'copilot',
    });
    expect(envelopeOf(result).error?.code).toBe('invalid_arguments');
  });

  it('单字段超长 ⇒ invalid_arguments（不静默截断）', async () => {
    const host = makeHost(makeStore());
    const result = await call(host, 'stratix_memo_set', {
      scope: 'project:stratix',
      title: '标题',
      content: 'x'.repeat(900),
      updatedBy: 'copilot',
    });
    expect(envelopeOf(result).error?.code).toBe('invalid_arguments');
  });

  it('读不到那条 ⇒ found=false（是事实，不是失败）', async () => {
    const host = makeHost(makeStore());
    const envelope = envelopeOf(
      await call(host, 'stratix_memo_get', { scope: 'system', title: '没有这条' }),
    );
    expect(envelope.ok).toBe(true);
    expect(envelope.data?.found).toBe(false);
  });

  it('list 的 all 口径：系统级 + 各级项目级（任务级不进全量）', async () => {
    const host = makeHost(makeStore());
    await call(host, 'stratix_memo_set', {
      scope: 'system',
      title: '车道画像',
      content: '本机车道',
      updatedBy: 'copilot',
    });
    await call(host, 'stratix_memo_set', {
      scope: 'project:stratix',
      title: '规范面',
      content: '规范正文',
      updatedBy: 'copilot',
    });
    await call(host, 'stratix_memo_set', {
      scope: 'task:task_1',
      title: '任务面',
      content: '任务正文',
      updatedBy: 'copilot',
    });
    const all = envelopeOf(await call(host, 'stratix_memo_list', { scope: 'all' }));
    const titles = (all.data?.memos as Array<{ title: string }>).map((memo) => memo.title).sort();
    expect(titles).toEqual(['规范面', '车道画像']);
  });
});

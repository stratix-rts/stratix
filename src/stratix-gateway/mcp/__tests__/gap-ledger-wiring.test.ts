import fs from 'fs';
import os from 'os';
import path from 'path';

import {
  GAP_LEDGER_DEFAULT_LIMIT,
  GapLedgerReadError,
  type GapLedger,
  type GapLedgerEntry,
  type GapRejectionInput,
  type GapSummaryOptions,
} from '../../../app/services/gap-ledger';
import { createNodeGapLedger } from '../../../app/services/persistence/gap-ledger-node';
import { createStore } from '../../../core/store';
import { buildToolRegistry } from '../registry';
import { createMcpServer, DEFAULT_MCP_TOOLS } from '../server';
import { copilotStatusTool } from '../tools/governance';
import type { McpHost, ToolCallResult, ToolSpec } from '../types';

const SAMPLE_ENTRY: GapLedgerEntry = {
  key: 'mcp|stratix_task_assign|task_capacity_exceeded|character_id,prompt',
  surface: 'mcp',
  tool: 'stratix_task_assign',
  code: 'task_capacity_exceeded',
  shape: 'character_id,prompt',
  count: 7,
  first_seen_at: 1,
  last_seen_at: 9,
  samples: [{ at: 9, instance_id: null, args: { character_id: 'unit_a' } }],
};

function recordingLedger(): { readonly ledger: GapLedger; readonly recorded: GapRejectionInput[] } {
  const recorded: GapRejectionInput[] = [];
  return {
    recorded,
    ledger: {
      record: (rejection) => {
        recorded.push(rejection);
        return { ok: true, error: null };
      },
      summary: () => ({
        generated_at: 0,
        file: { events: recorded.length, bytes: 0, truncated_tail: false },
        total_keys: 0,
        entries: [],
        last_write_error: null,
      }),
    },
  };
}

function makeHost(patch: Partial<McpHost> = {}): McpHost {
  const baseState = createStore().getState();
  return { getWorldState: () => baseState, dispatchCommand: () => undefined, ...patch };
}

const crashingTool: ToolSpec = {
  name: 'stratix_test_crash',
  description: '测试用：直接崩。',
  inputSchema: { type: 'object', additionalProperties: false },
  handler: () => {
    throw new Error('boom');
  },
  errors: ['internal_error'],
  readOnly: true,
};

const returningFailureTool: ToolSpec = {
  name: 'stratix_test_returned_failure',
  description: '测试用：返回失败信封（不抛错）。',
  inputSchema: { type: 'object', additionalProperties: false },
  errors: ['internal_error'],
  readOnly: true,
  handler: () => ({
    content: [{ type: 'text' as const, text: '{}' }],
    isError: true,
    structuredContent: {
      ok: false,
      error: { code: 'internal_error', message: 'x', retryable: false, hint: 'x' },
    },
  }),
};

async function call(
  host: McpHost,
  params: Record<string, unknown>,
  extraTools: readonly ToolSpec[] = []
): Promise<ToolCallResult | null> {
  const server = createMcpServer({ host, registry: buildToolRegistry([...DEFAULT_MCP_TOOLS, ...extraTools]) });
  const response = await server.handlePayload({ jsonrpc: '2.0', id: 1, method: 'tools/call', params });
  if (response === null || 'error' in response) return null;
  return response.result as ToolCallResult;
}

describe('缺口账本 · MCP 拒绝口（mission_1796653799589_22 K2）', () => {
  it('工具抛 McpToolError ⇒ 记一条（面 mcp / 工具名 / 错误码 / 入参），回执照常', async () => {
    const { ledger, recorded } = recordingLedger();
    const host = makeHost({ gapLedger: ledger });
    const result = await call(host, { name: 'stratix_mission_status', arguments: { missionId: 'mission_nope' } });

    expect(result?.isError).toBe(true);
    expect((result?.structuredContent as { error: { code: string } }).error.code).toBe('mission_not_found');
    expect(recorded).toHaveLength(1);
    expect(recorded[0]).toMatchObject({
      surface: 'mcp',
      tool: 'stratix_mission_status',
      code: 'mission_not_found',
      // 账本记的是**调用方原样给的入参**（对外方言 = 驼峰）。
      args: { missionId: 'mission_nope' },
    });
  });

  it('schema 门拒收（未知字段）⇒ 记 invalid_arguments；崩溃（-32603）不记；成功不记', async () => {
    const { ledger, recorded } = recordingLedger();
    const host = makeHost({ gapLedger: ledger });

    const rejected = await call(host, { name: 'stratix_mission_status', arguments: { nope: 1 } });
    expect(rejected?.isError).toBe(true);
    const crashed = await call(host, { name: 'stratix_test_crash', arguments: {} }, [crashingTool]);
    expect(crashed).toBeNull(); // -32603：JSON-RPC error
    const ok = await call(host, { name: 'stratix_mission_ready', arguments: {} });
    expect(ok?.isError).toBeUndefined();

    expect(recorded.map((item) => item.code)).toEqual(['invalid_arguments']);
  });

  it('未知工具 ⇒ 记 unknown_tool（工具名 = 请求里写的名字，入参形状一并记）；缺工具名 ⇒ 记 missing_tool_name', async () => {
    const { ledger, recorded } = recordingLedger();
    const host = makeHost({ gapLedger: ledger });

    await call(host, { name: 'stratix_mission_assign', arguments: { mission_id: 'mission_1', unit_ids: ['u1'] } });
    await call(host, { arguments: {} });

    expect(recorded).toEqual([
      {
        surface: 'mcp',
        tool: 'stratix_mission_assign',
        code: 'unknown_tool',
        args: { mission_id: 'mission_1', unit_ids: ['u1'] },
      },
      { surface: 'mcp', tool: '<missing>', code: 'missing_tool_name' },
    ]);
  });

  it('工具自己返回的失败信封（不抛错）同样入账，错误码取自信封', async () => {
    const { ledger, recorded } = recordingLedger();
    const host = makeHost({ gapLedger: ledger });
    const result = await call(host, { name: 'stratix_test_returned_failure', arguments: { a: 1 } }, [returningFailureTool]);

    expect(result?.isError).toBe(true);
    expect(recorded).toEqual([
      { surface: 'mcp', tool: 'stratix_test_returned_failure', code: 'internal_error', args: { a: 1 } },
    ]);
  });

  it('通知（无 id）里的被拒同样入账；没接账本端口的宿主照常工作', async () => {
    const { ledger, recorded } = recordingLedger();
    const server = createMcpServer({ host: makeHost({ gapLedger: ledger }) });
    const response = await server.handlePayload({
      jsonrpc: '2.0',
      method: 'tools/call',
      params: { name: 'stratix_nope', arguments: {} },
    });
    expect(response).toBeNull();
    expect(recorded).toHaveLength(1);

    const bare = createMcpServer({ host: makeHost() });
    const bareResponse = await bare.handlePayload({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'stratix_mission_status', arguments: { missionId: 'mission_nope' } },
    });
    expect(bareResponse).not.toBeNull();
  });

  it('账本的 record 抛错也不改变回执（记账永远不能绑架被拒调用）', async () => {
    const hostile: GapLedger = {
      record: () => {
        throw new Error('ledger exploded');
      },
      summary: () => {
        throw new Error('never');
      },
    };
    const result = await call(makeHost({ gapLedger: hostile }), {
      name: 'stratix_mission_status',
      arguments: { mission_id: 'mission_nope' },
    });
    expect(result?.isError).toBe(true);
  });

  it('端到端：真实账本文件里只有元数据，没有 prompt 正文', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-gap-ledger-'));
    try {
      const host = makeHost({ gapLedger: createNodeGapLedger({ dataDir }) });
      await call(host, {
        name: 'stratix_task_status',
        arguments: { task_id: 'task_nope', prompt: 'SECRET-PROMPT-BODY 实现并验证' },
      });
      const text = fs.readFileSync(path.join(dataDir, 'gap-ledger.jsonl'), 'utf8');
      expect(text).not.toContain('SECRET-PROMPT-BODY');
      expect(text).not.toContain('实现并验证');
      const event = JSON.parse(text) as { tool: string; code: string; shape: string; args: unknown };
      expect(event.tool).toBe('stratix_task_status');
      expect(event.code).toBe('invalid_arguments');
      expect(event.shape).toBe('prompt,task_id');
      expect(event.args).toEqual({ task_id: 'task_nope' });
    } finally {
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });
});

describe('缺口账本 · 副驾摘要（stratix_copilot_status 的 gap_ledger 段）', () => {
  async function gapSection(host: McpHost, args: Record<string, unknown>): Promise<Record<string, unknown>> {
    const result = (await copilotStatusTool.handler(args, host)) as ToolCallResult;
    return (result.structuredContent as { data: { gap_ledger: Record<string, unknown> } }).data.gap_ledger;
  }

  it('账本可读 ⇒ status=available，Top N 与样例原样带出，并按实例过滤', async () => {
    const seen: GapSummaryOptions[] = [];
    const ledger: GapLedger = {
      record: () => ({ ok: true, error: null }),
      summary: (options) => {
        seen.push(options ?? {});
        return {
          generated_at: 5,
          file: { events: 7, bytes: 100, truncated_tail: false },
          total_keys: 1,
          entries: [SAMPLE_ENTRY],
          last_write_error: null,
        };
      },
    };
    const section = await gapSection(makeHost({ gapLedger: ledger }), { instance_id: 'project-a' });

    expect(section).toMatchObject({ status: 'available', total_keys: 1, entries: [SAMPLE_ENTRY] });
    expect(seen[0]).toMatchObject({ instanceId: 'project-a', limit: GAP_LEDGER_DEFAULT_LIMIT });
  });

  it('读失败 ⇒ status=unavailable 并带原因（不吞成「没有缺口」）', async () => {
    const ledger: GapLedger = {
      record: () => ({ ok: true, error: null }),
      summary: () => {
        throw new GapLedgerReadError('缺口账本第 3 行不是合法 JSON', 3);
      },
    };
    const section = await gapSection(makeHost({ gapLedger: ledger }), {});
    expect(section.status).toBe('unavailable');
    expect(section.reason).toContain('第 3 行');
    expect(section.entries).toBeUndefined();
  });

  it('没接账本端口的宿主 ⇒ status=not_available；写失败事实随摘要带出', async () => {
    expect((await gapSection(makeHost(), {})).status).toBe('not_available');

    const ledger: GapLedger = {
      record: () => ({ ok: false, error: '写缺口账本失败（磁盘满）' }),
      summary: () => ({
        generated_at: 0,
        file: { events: 0, bytes: 0, truncated_tail: false },
        total_keys: 0,
        entries: [],
        last_write_error: '写缺口账本失败（磁盘满）',
      }),
    };
    expect(await gapSection(makeHost({ gapLedger: ledger }), {})).toMatchObject({
      status: 'available',
      last_write_error: '写缺口账本失败（磁盘满）',
    });
  });
});

/**
 * 文件职责：`stratix_context_get` / `stratix_context_append` / `stratix_context_compact` 的单测 ——
 *   端口未接时如实报错、缺省实例、追加回执、上限拒绝、压缩归档、schema 门（未知字段零副作用）。
 * 输入：真 MCP server（createMcpServer）+ 真落盘 store（临时目录）+ 计数用的 store 替身。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 不直接调 handler —— 走完整协议路径（schema 门 + 信封 + isError）；
 *   2. 不打桩落盘 —— 上限 / 归档这类语义只有真文件验得住；
 *   3. 不断言"没抛" —— 每类失败都要断言信封里的 error.code。
 */

import fs from 'fs';
import os from 'os';
import path from 'path';

import { createNodeContextFileStore } from '../../../app/services/persistence/context-file-node';
import type { ContextFileStore } from '../../../app/services/context-file';
import { createStore } from '../../../core/store';
import { createMcpServer } from '../server';
import type { McpHost, ToolCallResult } from '../types';

const INSTANCE = 'wsp_sandbox';

interface Envelope {
  readonly ok: boolean;
  readonly data?: Record<string, unknown>;
  readonly error?: { readonly code: string; readonly message: string; readonly hint: string };
}

describe('MCP 工具面 · 项目级上下文文件', () => {
  let dataDir: string;

  beforeEach(() => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-context-'));
  });

  afterEach(() => {
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const makeHost = (contextFile?: ContextFileStore): McpHost => {
    const baseState = createStore().getState();
    return {
      getWorldState: () => baseState,
      dispatchCommand: () => undefined,
      ...(contextFile ? { contextFile } : {}),
    };
  };

  async function call(
    host: McpHost,
    name: string,
    args: Record<string, unknown>
  ): Promise<ToolCallResult> {
    const server = createMcpServer({ host });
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

  it('没接 contextFile 端口时三件工具都如实报 internal_error', async () => {
    const host = makeHost();
    for (const [name, args] of [
      ['stratix_context_get', {}],
      ['stratix_context_append', { text: '一条', source: 'autopilot' }],
      ['stratix_context_compact', { content: '正文', source: 'autopilot' }],
    ] as Array<[string, Record<string, unknown>]>) {
      const result = await call(host, name, args);
      expect(result.isError).toBe(true);
      expect(envelopeOf(result).error?.code).toBe('internal_error');
    }
  });

  it('文件不存在时读回：exists=false / content 空 / limit 与 remaining 都是 2000 / 缺省实例', async () => {
    const host = makeHost(createNodeContextFileStore({ dataDir }));
    const result = await call(host, 'stratix_context_get', {});
    const envelope = envelopeOf(result);
    expect(result.isError).toBeUndefined();
    expect(envelope.ok).toBe(true);
    expect(envelope.data?.exists).toBe(false);
    expect(envelope.data?.content).toBe('');
    expect(envelope.data?.limit).toBe(2000);
    expect(envelope.data?.remaining).toBe(2000);
    expect(envelope.data?.length).toBe(0);
    expect(envelope.data?.instance_id).toBe(INSTANCE);
  });

  it('追加成功：回执带追加的那一行、line_count=1、warning 整键丢掉（compact 投影）', async () => {
    const host = makeHost(createNodeContextFileStore({ dataDir }));
    const result = await call(host, 'stratix_context_append', {
      text: '下一轮从 X 接',
      source: 'autopilot',
    });
    const envelope = envelopeOf(result);
    expect(envelope.ok).toBe(true);
    expect(String(envelope.data?.appended)).toMatch(
      /^- \d{4}-\d{2}-\d{2}T\d{2}:\d{2}Z \[autopilot\] 下一轮从 X 接$/
    );
    expect(envelope.data?.line_count).toBe(1);
    // compact 投影：null 字段整键丢掉（不是留一个 null）。
    expect(envelope.data).not.toHaveProperty('warning');
  });

  it('追加被拒：空行 / 多行 / 来源标记非法都是 invalid_arguments', async () => {
    const host = makeHost(createNodeContextFileStore({ dataDir }));
    for (const args of [
      { text: '   ', source: 'autopilot' },
      { text: 'a\nb', source: 'autopilot' },
      { text: '一条', source: 'Bad Source' },
    ]) {
      const result = await call(host, 'stratix_context_append', args);
      expect(result.isError).toBe(true);
      expect(envelopeOf(result).error?.code).toBe('invalid_arguments');
    }
  });

  it('追加会超上限 → context_capacity_exceeded，且文件逐字未变', async () => {
    const host = makeHost(createNodeContextFileStore({ dataDir }));
    const file = path.join(dataDir, INSTANCE, 'context.md');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${'x'.repeat(1980)}\n`, 'utf8');
    const before = fs.readFileSync(file, 'utf8');

    const result = await call(host, 'stratix_context_append', {
      text: '再来一条',
      source: 'autopilot',
    });
    expect(result.isError).toBe(true);
    expect(envelopeOf(result).error?.code).toBe('context_capacity_exceeded');
    expect(fs.readFileSync(file, 'utf8')).toBe(before);

    const after = await call(host, 'stratix_context_get', {});
    expect(String(envelopeOf(after).data?.content)).toBe(before);
  });

  it('压缩：正文变短、旧文进 context-history.md', async () => {
    const host = makeHost(createNodeContextFileStore({ dataDir }));
    await call(host, 'stratix_context_append', { text: '旧的第一行', source: 'autopilot' });
    await call(host, 'stratix_context_append', { text: '旧的第二行', source: 'autopilot' });

    const result = await call(host, 'stratix_context_compact', {
      content: '压短后的一行',
      source: 'autopilot',
    });
    const envelope = envelopeOf(result);
    expect(envelope.ok).toBe(true);
    expect(envelope.data?.content).toBe('压短后的一行\n');
    expect(envelope.data?.length).toBeLessThan(envelope.data?.previous_length as number);
    expect(
      fs.readFileSync(path.join(dataDir, INSTANCE, 'context-history.md'), 'utf8')
    ).toContain('旧的第一行');
  });

  it('对空实例压缩 → invalid_arguments', async () => {
    const host = makeHost(createNodeContextFileStore({ dataDir }));
    const result = await call(host, 'stratix_context_compact', {
      instanceId: 'wsp_empty',
      content: '没什么可压的',
      source: 'autopilot',
    });
    expect(result.isError).toBe(true);
    expect(envelopeOf(result).error?.code).toBe('invalid_arguments');
  });

  it('remaining 不足 200 码点时回执给出非空 warning', async () => {
    const host = makeHost(createNodeContextFileStore({ dataDir }));
    const file = path.join(dataDir, INSTANCE, 'context.md');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${'x'.repeat(1799)}\n`, 'utf8');

    const result = await call(host, 'stratix_context_append', {
      text: '提示一下',
      source: 'autopilot',
    });
    const envelope = envelopeOf(result);
    expect(envelope.ok).toBe(true);
    expect(envelope.data?.remaining).toBeLessThan(200);
    expect(typeof envelope.data?.warning).toBe('string');
    expect(String(envelope.data?.warning).length).toBeGreaterThan(0);
  });

  it('schema 门：未知字段一律 invalid_arguments，且一次存储都没被调用', async () => {
    const calls = { read: 0, append: 0, compact: 0 };
    const counting: ContextFileStore = {
      read: () => {
        calls.read += 1;
        throw new Error('不该被调用');
      },
      append: () => {
        calls.append += 1;
        throw new Error('不该被调用');
      },
      compact: () => {
        calls.compact += 1;
        throw new Error('不该被调用');
      },
    };
    const host = makeHost(counting);
    for (const [name, args] of [
      ['stratix_context_get', { text: 'x', source: 'autopilot', __unknown: 1 }],
      ['stratix_context_append', { text: 'x', source: 'autopilot', __unknown: 1 }],
      ['stratix_context_compact', { content: 'x', source: 'autopilot', __unknown: 1 }],
    ] as Array<[string, Record<string, unknown>]>) {
      const result = await call(host, name, args);
      expect(result.isError).toBe(true);
      expect(envelopeOf(result).error?.code).toBe('invalid_arguments');
    }
    expect(calls).toEqual({ read: 0, append: 0, compact: 0 });
  });
});

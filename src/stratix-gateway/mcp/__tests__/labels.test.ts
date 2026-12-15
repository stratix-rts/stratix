/**
 * 文件职责：`stratix_label_define` 的单测 —— schema 形状、端口未接时如实报错、list / add / remove
 *   三种动作的回执形状、词表外标签被拒、整批原子（一个被拒文件一个字不改）、引用计数挡住移除、
 *   落盘往返（换一份 store 实例读回）、坏文件降级为起始词表。
 * 输入：真 MCP server（createMcpServer）+ 真落盘 store（临时目录）。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 不直接调 handler —— 走完整协议路径（schema 门 + 信封 + isError）；
 *   2. 不打桩落盘 —— 「拒绝时文件不变」只有真文件验得住；
 *   3. 不断言「没抛」—— 每类失败都要断言信封里的 error.code。
 */

import fs from 'fs';
import os from 'os';
import path from 'path';

import { createNodeLabelStore, LABEL_VOCABULARY_FILENAME } from '../../../app/services/persistence/label-store';
import { INITIAL_LABEL_VOCABULARY, type LabelReferenceCount } from '../../../core/labels';
import { createStore } from '../../../core/store';
import { buildToolRegistry } from '../registry';
import { createMcpServer, DEFAULT_MCP_TOOLS } from '../server';
import { MAX_LABELS_PER_CALL } from '../tools/labels';
import type { McpHost, ToolCallResult } from '../types';

interface Envelope {
  readonly ok: boolean;
  readonly data?: Record<string, unknown>;
  readonly error?: {
    readonly code: string;
    readonly message: string;
    readonly hint: string;
    readonly details?: Record<string, unknown>;
  };
}

type Vocabulary = Record<string, string[]>;

describe('MCP 工具面 · stratix_label_define', () => {
  let dataDir: string;
  let target: string;
  let logs: string[];

  beforeEach(() => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-mcp-labels-'));
    target = path.join(dataDir, LABEL_VOCABULARY_FILENAME);
    logs = [];
  });

  afterEach(() => {
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const makeHost = (
    options: { readonly withStore?: boolean; readonly references?: (label: string) => LabelReferenceCount } = {}
  ): McpHost => {
    const baseState = createStore().getState();
    const withStore = options.withStore ?? true;
    return {
      getWorldState: () => baseState,
      dispatchCommand: () => undefined,
      ...(withStore ? { labelStore: createNodeLabelStore({ dataDir, logger: (line) => logs.push(line) }) } : {}),
      ...(options.references ? { countLabelReferences: options.references } : {}),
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

  const envelopeOf = (result: ToolCallResult): Envelope => result.structuredContent as Envelope;

  /** 磁盘上现在有没有词表文件（有 ⇒ 落过盘）。 */
  const fileExists = (): boolean => fs.existsSync(target);

  describe('schema 与声明', () => {
    it('tools/list 里有它：name / domain / verb / 排序位 / 写面 / 声明的错误码', async () => {
      const server = createMcpServer({ host: makeHost() });
      const tools = (await server.handlePayload({ jsonrpc: '2.0', id: 1, method: 'tools/list' })) as {
        result: { tools: Array<Record<string, unknown>> };
      };
      const tool = tools.result.tools.find((item) => item.name === 'stratix_label_define');
      expect(tool).toBeDefined();
      // 线上只带 name / description / inputSchema；域 / 动作词 / 排序位 / 写面 / 错误码在注册表的 ToolSpec 上。
      const spec = buildToolRegistry(DEFAULT_MCP_TOOLS).getTool('stratix_label_define');
      expect(spec?.domain).toBe('label');
      expect(spec?.verb).toBe('define');
      expect(spec?.order).toBe(29.3);
      expect(spec?.readOnly).toBe(false);
      expect(spec?.errors).toEqual(['invalid_arguments', 'unknown_label', 'internal_error']);
    });

    it('inputSchema：action 必填且枚举 add / remove / list；labels 是有界字符串数组；封闭对象', async () => {
      const server = createMcpServer({ host: makeHost() });
      const tools = (await server.handlePayload({ jsonrpc: '2.0', id: 1, method: 'tools/list' })) as {
        result: { tools: Array<{ name: string; inputSchema: Record<string, unknown> }> };
      };
      const schema = tools.result.tools.find((item) => item.name === 'stratix_label_define')
        ?.inputSchema as {
        properties: Record<string, { enum?: string[]; maxItems?: number; type?: string; items?: { maxLength?: number } }>;
        required: string[];
        additionalProperties: boolean;
      };
      expect(schema.required).toEqual(['action']);
      expect(schema.additionalProperties).toBe(false);
      expect(schema.properties.action.enum).toEqual(['add', 'remove', 'list']);
      expect(schema.properties.labels.type).toBe('array');
      expect(schema.properties.labels.maxItems).toBe(MAX_LABELS_PER_CALL);
      expect(schema.properties.labels.items?.maxLength).toBe(100);
    });

    it('description 带四段式（何时用 / 何时不用 / 边界 / 错误）', async () => {
      const server = createMcpServer({ host: makeHost() });
      const tools = (await server.handlePayload({ jsonrpc: '2.0', id: 1, method: 'tools/list' })) as {
        result: { tools: Array<{ name: string; description: string }> };
      };
      const description = tools.result.tools.find((item) => item.name === 'stratix_label_define')?.description ?? '';
      for (const section of ['何时用：', '何时不用：', '边界：', '错误：']) {
        expect(description).toContain(section);
      }
    });
  });

  it('没接 labelStore 端口时如实报 internal_error（不回一份起始词表冒充读到了）', async () => {
    const result = await call(makeHost({ withStore: false }), 'stratix_label_define', { action: 'list' });
    expect(result.isError).toBe(true);
    expect(envelopeOf(result).error?.code).toBe('internal_error');
    expect(fileExists()).toBe(false);
  });

  describe('action=list', () => {
    it('从没写过：回起始词表（21 个），四类齐全，total=21，不落盘', async () => {
      const result = await call(makeHost(), 'stratix_label_define', { action: 'list' });
      const envelope = envelopeOf(result);
      expect(result.isError).toBeUndefined();
      expect(envelope.ok).toBe(true);
      expect(envelope.data?.action).toBe('list');
      expect(envelope.data?.total).toBe(21);
      expect(envelope.data?.file).toBe('label-vocabulary.json');
      const vocabulary = envelope.data?.vocabulary as Vocabulary;
      expect(Object.keys(vocabulary)).toEqual(['kind', 'lang', 'domain', 'skill']);
      expect(vocabulary.kind).toEqual([...INITIAL_LABEL_VOCABULARY.kind]);
      expect(vocabulary.skill).toEqual(['integration', 'release', 'review', 'vision']);
      expect(fileExists()).toBe(false);
    });

    it('带 labels 的 list 被拒（invalid_arguments）', async () => {
      const result = await call(makeHost(), 'stratix_label_define', { action: 'list', labels: ['kind:tests'] });
      expect(result.isError).toBe(true);
      expect(envelopeOf(result).error?.code).toBe('invalid_arguments');
    });
  });

  describe('action=add', () => {
    it('成功：回执带 added / 改后的词表 / total，落盘；再 list 读得到（重启后仍在）', async () => {
      const host = makeHost();
      const result = await call(host, 'stratix_label_define', {
        action: 'add',
        labels: ['domain:scheduler', 'kind:refactor'],
        debug: true, // poll 回显在 compact 投影里被丢掉：要断言它就取全量投影。
      });
      const envelope = envelopeOf(result);
      expect(result.isError).toBeUndefined();
      expect(envelope.ok).toBe(true);
      expect(envelope.data?.action).toBe('add');
      expect(envelope.data?.added).toEqual(['domain:scheduler', 'kind:refactor']);
      expect(envelope.data?.total).toBe(23);
      expect(envelope.data?.poll).toEqual({ tool: 'stratix_label_define', args: { action: 'list' } });
      expect((envelope.data?.vocabulary as Vocabulary).domain).toContain('scheduler');
      expect(fileExists()).toBe(true);

      // 换一份 store 实例（= 重启）读回同样的词表。
      const reread = await call(makeHost(), 'stratix_label_define', { action: 'list' });
      expect((envelopeOf(reread).data?.vocabulary as Vocabulary).kind).toContain('refactor');
    });

    it('已在词表里的标签不能再加（invalid_arguments），文件不变', async () => {
      const result = await call(makeHost(), 'stratix_label_define', { action: 'add', labels: ['kind:tests'] });
      expect(result.isError).toBe(true);
      expect(envelopeOf(result).error?.code).toBe('invalid_arguments');
      expect(fileExists()).toBe(false);
    });

    it('形式不合法的标签被拒（invalid_arguments），并说清合法形式', async () => {
      for (const label of ['Kind:Tests', 'domain:', 'scheduler', 'domain:hud:extra', 'kind:tests ']) {
        const result = await call(makeHost(), 'stratix_label_define', { action: 'add', labels: [label] });
        expect(result.isError).toBe(true);
        const error = envelopeOf(result).error;
        expect(error?.code).toBe('invalid_arguments');
        expect(error?.message).toContain(label);
      }
      expect(fileExists()).toBe(false);
    });

    it('带首尾空白的标签不洗白：不 trim 成另一个标签加进去，文件一个字不改', async () => {
      // 「domain:scheduler 」若被洗成「domain:scheduler」就加进去了 —— 那是悄悄放宽标签形式。
      const result = await call(makeHost(), 'stratix_label_define', {
        action: 'add',
        labels: ['domain:scheduler '],
      });
      expect(result.isError).toBe(true);
      expect(envelopeOf(result).error?.code).toBe('invalid_arguments');

      const reread = await call(makeHost(), 'stratix_label_define', { action: 'list' });
      expect((envelopeOf(reread).data?.vocabulary as Vocabulary).domain).not.toContain('scheduler');
      expect(fileExists()).toBe(false);
    });

    it('不带 labels 的 add 被拒（invalid_arguments）', async () => {
      for (const args of [{ action: 'add' }, { action: 'add', labels: [] }]) {
        const result = await call(makeHost(), 'stratix_label_define', args);
        expect(result.isError).toBe(true);
        expect(envelopeOf(result).error?.code).toBe('invalid_arguments');
      }
    });

    it('整批原子：第二个标签已在词表里 ⇒ 整批被拒，第一个也不落盘', async () => {
      const result = await call(makeHost(), 'stratix_label_define', {
        action: 'add',
        labels: ['domain:scheduler', 'kind:tests'],
      });
      expect(result.isError).toBe(true);
      expect(envelopeOf(result).error?.code).toBe('invalid_arguments');
      expect(fileExists()).toBe(false);

      const reread = await call(makeHost(), 'stratix_label_define', { action: 'list' });
      expect((envelopeOf(reread).data?.vocabulary as Vocabulary).domain).not.toContain('scheduler');
    });

    it('未知字段被 schema 门拒收（invalid_arguments），零副作用', async () => {
      const result = await call(makeHost(), 'stratix_label_define', {
        action: 'add',
        labels: ['domain:scheduler'],
        force: true,
      });
      expect(result.isError).toBe(true);
      expect(envelopeOf(result).error?.code).toBe('invalid_arguments');
      expect(fileExists()).toBe(false);
    });

    it('action 缺失或不在枚举里 ⇒ invalid_arguments', async () => {
      for (const args of [{}, { action: 'delete', labels: ['kind:tests'] }]) {
        const result = await call(makeHost(), 'stratix_label_define', args);
        expect(result.isError).toBe(true);
        expect(envelopeOf(result).error?.code).toBe('invalid_arguments');
      }
    });
  });

  describe('action=remove', () => {
    it('没有引用：移除成功，回执带 removed 与改后的词表', async () => {
      const result = await call(makeHost(), 'stratix_label_define', { action: 'remove', labels: ['lang:python'] });
      const envelope = envelopeOf(result);
      expect(envelope.ok).toBe(true);
      expect(envelope.data?.removed).toEqual(['lang:python']);
      expect(envelope.data?.total).toBe(20);
      expect((envelope.data?.vocabulary as Vocabulary).lang).toEqual(['css', 'ts']);
      expect(fileExists()).toBe(true);
    });

    it('不在词表里 ⇒ unknown_label，details 列出是哪个；文件不变', async () => {
      const result = await call(makeHost(), 'stratix_label_define', {
        action: 'remove',
        labels: ['domain:scheduler'],
      });
      expect(result.isError).toBe(true);
      const error = envelopeOf(result).error;
      expect(error?.code).toBe('unknown_label');
      expect(error?.details).toEqual({ unknown: ['domain:scheduler'] });
      expect(fileExists()).toBe(false);
    });

    it('仍有引用 ⇒ 不能移除（invalid_arguments），details 带任务数与画像数；文件不变', async () => {
      const host = makeHost({
        references: (label) => (label === 'kind:tests' ? { tasks: 3, profiles: 1 } : { tasks: 0, profiles: 0 }),
      });
      const result = await call(host, 'stratix_label_define', { action: 'remove', labels: ['kind:tests'] });
      expect(result.isError).toBe(true);
      const error = envelopeOf(result).error;
      expect(error?.code).toBe('invalid_arguments');
      expect(error?.details).toEqual({ label: 'kind:tests', tasks: 3, profiles: 1 });
      expect(fileExists()).toBe(false);
    });

    it('只有画像引用也算在用；没被引用的标签照常移除', async () => {
      const host = makeHost({
        references: (label) => (label === 'skill:vision' ? { tasks: 0, profiles: 2 } : { tasks: 0, profiles: 0 }),
      });
      const blocked = await call(host, 'stratix_label_define', { action: 'remove', labels: ['skill:vision'] });
      expect(envelopeOf(blocked).error?.details).toEqual({ label: 'skill:vision', tasks: 0, profiles: 2 });

      const allowed = await call(host, 'stratix_label_define', { action: 'remove', labels: ['skill:release'] });
      expect(envelopeOf(allowed).ok).toBe(true);
    });

    it('没接引用计数端口时用恒回 0 的缺省实现（后续切片接真实计数）', async () => {
      const result = await call(makeHost(), 'stratix_label_define', { action: 'remove', labels: ['kind:tests'] });
      expect(envelopeOf(result).ok).toBe(true);
    });
  });

  describe('坏文件降级', () => {
    it('label-vocabulary.json 坏了 ⇒ list 回起始词表（不是空词表、也不是报错），文件原样不动', async () => {
      fs.writeFileSync(target, '{ "version": 1, ', 'utf8');
      const result = await call(makeHost(), 'stratix_label_define', { action: 'list' });
      expect(result.isError).toBeUndefined();
      expect(envelopeOf(result).data?.vocabulary).toEqual(INITIAL_LABEL_VOCABULARY);
      expect(envelopeOf(result).data?.total).toBe(21);
      expect(fs.readFileSync(target, 'utf8')).toBe('{ "version": 1, ');
      // 降级不是悄悄发生的：日志里留下一条带文件路径的线索。
      expect(logs).toHaveLength(1);
      expect(logs[0]).toContain(target);
    });

    it('坏文件之后 add 照常可用：从起始词表起算，落盘把坏文件盖掉；再读回是完整词表', async () => {
      fs.writeFileSync(target, 'not json', 'utf8');
      const added = await call(makeHost(), 'stratix_label_define', {
        action: 'add',
        labels: ['domain:scheduler'],
      });
      expect(envelopeOf(added).data?.added).toEqual(['domain:scheduler']);
      expect(envelopeOf(added).data?.total).toBe(22);

      const raw = JSON.parse(fs.readFileSync(target, 'utf8')) as { version: unknown };
      expect(raw.version).toBe(1);
      const reread = await call(makeHost(), 'stratix_label_define', { action: 'list' });
      expect((envelopeOf(reread).data?.vocabulary as Vocabulary).domain).toContain('scheduler');
      expect((envelopeOf(reread).data?.vocabulary as Vocabulary).kind).toEqual(INITIAL_LABEL_VOCABULARY.kind);
      expect(logs).toHaveLength(1);
    });
  });
});

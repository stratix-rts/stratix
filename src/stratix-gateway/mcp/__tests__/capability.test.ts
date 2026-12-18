/**
 * 文件职责：`stratix_capability_get` / `stratix_worker_profile_set` 的单测 —— schema 形状、端口未接时
 *   如实报错、列表与全文的回执形状（线上 snake_case）、新建 / 修改的受理回执（created / changed / poll）、
 *   patch 语义（给了才动 / 逐键合并 / null 清除）、标签必须在词表内、幂等、落盘往返、上限、坏文件降级。
 * 输入：真 MCP server（createMcpServer）+ 真落盘 store（临时目录）。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 不直接调 handler —— 走完整协议路径（schema 门 + 信封 + isError）；
 *   2. 不打桩落盘 —— 「拒绝时文件不变」「落盘往返」只有真文件验得住；
 *   3. 不断言「没抛」—— 每类失败都要断言信封里的 error.code。
 */

import fs from 'fs';
import os from 'os';
import path from 'path';

import {
  CAPABILITY_REGISTRY_FILENAME,
  createNodeCapabilityStore,
  type CapabilityRegistryFile,
} from '../../../app/services/persistence/capability-store';
import type { DispatchPolicyService, DispatchPolicySnapshot } from '../../../app/services/dispatch-policy-service';
import { createNodeLabelStore } from '../../../app/services/persistence/label-store';
import {
  CAPABILITY_KEY_MAX_LENGTH,
  COMPETENCE_TIERS,
  MAX_CAPABILITY_RECORDS,
  MAX_CHARTER_CODE_POINTS,
  MAX_CONCURRENCY,
  MAX_LABELS_PER_RECORD,
  MAX_PLAYBOOKS_PER_RECORD,
  MAX_POOL_LENGTH,
  MODALITIES,
  parseCapabilityRecord,
  type CapabilityRecord,
} from '../../../core/capability';
import { defaultPolicy } from '../../../core/dispatch-policy';
import { createStore } from '../../../core/store';
import { buildToolRegistry } from '../registry';
import { createMcpServer, DEFAULT_MCP_TOOLS } from '../server';
import type { McpHost, ToolCallResult } from '../types';

interface Envelope {
  readonly ok: boolean;
  readonly data?: Record<string, unknown>;
  readonly error?: {
    readonly code: string;
    readonly message: string;
    readonly retryable?: boolean;
    readonly hint: string;
    readonly details?: Record<string, unknown>;
  };
}

/** 读 inputSchema 用的最小形状（只读测试关心的那几个关键字）。 */
interface SchemaNode {
  readonly type?: string | readonly string[];
  readonly properties?: Record<string, SchemaNode>;
  readonly required?: readonly string[];
  readonly additionalProperties?: boolean;
  readonly enum?: readonly (string | null)[];
  readonly minimum?: number;
  readonly maximum?: number;
  readonly maxLength?: number;
  readonly maxItems?: number;
}

const KEY = 'openclaw+newapi/qwen4-35b-a3b';
const OTHER_KEY = 'plan-b+minimax/M3.1-Flash';
const RUNTIME = 'openclaw';
const MODEL = 'newapi/qwen4-35b-a3b';

const ALL_UNKNOWN = { code: 'unknown', docs: 'unknown', ui: 'unknown', analysis: 'unknown' };

/**
 * 一次把六个字段都给上的 patch（新建用）。
 *
 * 入参走**驼峰方言**（广播 schema 里的键名）：模态名 image_gen ⇒ imageGen，
 * 工具名键 via_tool ⇒ viaTool（下划线拼写不再被接受 —— schema 门按 additionalProperties:false 拒收）。
 */
const FULL_PATCH = {
  competence: { code: 'medium' },
  modalities: {
    vision: { native: true, probe: 'probe-48 @ 2026-12-09 通过' },
    imageGen: { native: false, viaTool: 'image_generate', granted: true },
  },
  labels: ['kind:tests'],
  pool: 'local',
  concurrency: 2,
  templates: { charter: '章程 v1', playbooks: { 'kind:tests': '剧本 A' } },
};

/** FULL_PATCH 建出来的那条记录的全文（线上格式）。 */
const FULL_RECORD = {
  key: KEY,
  runtime: RUNTIME,
  model: MODEL,
  competence: { code: 'medium', docs: 'unknown', ui: 'unknown', analysis: 'unknown' },
  evidence: { evaluated_at: null, stale: false, prior: {}, record: {} },
  modalities: {
    vision: { native: true, via_tool: null, granted: null, probe: 'probe-48 @ 2026-12-09 通过' },
    image_gen: { native: false, via_tool: 'image_generate', granted: true, probe: null },
  },
  modalities_supported: ['vision', 'image_gen'],
  labels: ['kind:tests'],
  pool: 'local',
  concurrency: 2,
  templates: { charter: '章程 v1', playbooks: { 'kind:tests': '剧本 A' } },
};

/** 同一条记录在列表里的摘要（不带章程 / 剧本正文 / 证据明细）。 */
const FULL_SUMMARY = {
  key: KEY,
  runtime: RUNTIME,
  model: MODEL,
  competence: FULL_RECORD.competence,
  modalities_supported: ['vision', 'image_gen'],
  labels: ['kind:tests'],
  pool: 'local',
  concurrency: 2,
  evidence: { evaluated_at: null, stale: false },
  templates: { charter: true, playbook_count: 1 },
};

/** 直接写进登记表的一条记录（证据只由评测写入 —— 工具写不了，夹具走 store）。 */
function storedRecord(key: string, fields: Record<string, unknown> = {}): CapabilityRecord {
  const separator = key.indexOf('+');
  const record = parseCapabilityRecord({
    key,
    runtime: key.slice(0, separator),
    model: key.slice(separator + 1),
    ...fields,
  });
  if (record === null) throw new Error(`测试夹具不是合法记录：${key}`);
  return record;
}

describe('MCP 工具面 · 能力登记表', () => {
  let dataDir: string;
  let target: string;
  let logs: string[];

  beforeEach(() => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-mcp-capability-'));
    target = path.join(dataDir, CAPABILITY_REGISTRY_FILENAME);
    logs = [];
  });

  afterEach(() => {
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  /** 真落盘：登记表与词表落在同一个 dataDir（生产上两者同源）。 */
  const makeRegistryStore = () =>
    createNodeCapabilityStore({ dataDir, logger: (line) => logs.push(line) });

  /**
   * 调度策略桩（wave-a 评审收修 A2-4）：画像的 pool 必须命中策略里已定义的池名。
   * 桩里定义了本文件用到的三个池；`policy: false` = 宿主没挂调度策略端口（stdio 等）。
   */
  const makePolicy = (): DispatchPolicyService => {
    const snapshot: DispatchPolicySnapshot = {
      policy: {
        ...defaultPolicy(),
        pools: Object.fromEntries(
          ['local', 'plan-b', 'glm'].map((name) => [name, { modelFamilies: ['family'], concurrency: 1 }])
        ),
      },
      source: 'default',
      problem: null,
    };
    return {
      get: () => snapshot,
      preview: () => {
        throw new Error('夹具不该调 preview');
      },
      set: () => {
        throw new Error('夹具不该调 set');
      },
    };
  };

  const makeHost = (
    options: { readonly registry?: boolean; readonly vocabulary?: boolean; readonly policy?: boolean } = {}
  ): McpHost => {
    const baseState = createStore().getState();
    return {
      getWorldState: () => baseState,
      dispatchCommand: () => undefined,
      ...(options.registry === false ? {} : { capabilityStore: makeRegistryStore() }),
      ...(options.vocabulary === false
        ? {}
        : { labelStore: createNodeLabelStore({ dataDir, logger: (line: string) => logs.push(line) }) }),
      ...(options.policy === false ? {} : { dispatchPolicy: makePolicy() }),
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

  /** 磁盘上的登记表文件原文（没有文件 = null）：用来断言「被拒时文件一个字不改」。 */
  const snapshotFile = (): string | null => (fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : null);

  const readRegistryFile = (): CapabilityRegistryFile =>
    JSON.parse(fs.readFileSync(target, 'utf8')) as CapabilityRegistryFile;

  const specOf = (name: string) => buildToolRegistry(DEFAULT_MCP_TOOLS).getTool(name);

  async function listedTool(name: string): Promise<{ name: string; description: string; inputSchema: unknown }> {
    const server = createMcpServer({ host: makeHost() });
    const tools = (await server.handlePayload({ jsonrpc: '2.0', id: 1, method: 'tools/list' })) as {
      result: { tools: Array<{ name: string; description: string; inputSchema: unknown }> };
    };
    return tools.result.tools.find((item) => item.name === name) as { name: string; description: string; inputSchema: unknown };
  }

  /** 断言一次调用以 invalid_arguments 被拒，且登记表文件一个字不改。 */
  async function expectRejected(args: Record<string, unknown>): Promise<void> {
    const before = snapshotFile();
    const result = await call(makeHost(), 'stratix_worker_profile_set', args);
    expect(result.isError).toBe(true);
    expect(envelopeOf(result).error?.code).toBe('invalid_arguments');
    expect(snapshotFile()).toBe(before);
  }

  describe('stratix_capability_get · schema 与声明', () => {
    it('tools/list 里有它：name / domain / verb / 排序位 / 只读 / 声明的错误码', async () => {
      expect(await listedTool('stratix_capability_get')).toBeDefined();
      // 线上只带 name / description / inputSchema；域 / 动作词 / 排序位 / 写面 / 错误码在注册表的 ToolSpec 上。
      const spec = specOf('stratix_capability_get');
      expect(spec?.domain).toBe('capability');
      expect(spec?.verb).toBe('get');
      expect(spec?.order).toBe(29.4);
      expect(spec?.readOnly).toBe(true);
      expect(spec?.errors).toEqual(['invalid_arguments', 'capability_not_found', 'internal_error']);
    });

    it('inputSchema：可选的 key（1..200 码点的字符串）+ 可选的 scopeToken 入参载体（SAC FIX5 · R3-03 半边）+ debug 开关，封闭对象', async () => {
      const schema = (await listedTool('stratix_capability_get')).inputSchema as SchemaNode;
      // 广播的 schema 是驼峰方言（scopeToken），外加每件工具都有的 debug 投影开关。
      expect(Object.keys(schema.properties ?? {})).toEqual(['key', 'scopeToken', 'debug']);
      expect(schema.required).toBeUndefined();
      expect(schema.additionalProperties).toBe(false);
      expect(schema.properties?.key).toEqual({
        type: 'string',
        minLength: 1,
        maxLength: CAPABILITY_KEY_MAX_LENGTH,
        description: expect.any(String),
      });
      expect(schema.properties?.scopeToken).toMatchObject({ type: 'string', minLength: 1 });
    });

    it('description 带四段式（何时用 / 何时不用 / 边界 / 错误）', async () => {
      const description = (await listedTool('stratix_capability_get')).description;
      for (const section of ['何时用：', '何时不用：', '边界：', '错误：']) {
        expect(description).toContain(section);
      }
    });
  });

  describe('stratix_capability_get · 读面', () => {
    it('从没登记：不带 key 回空清单（records / returned / total / truncated / file），只读不落盘', async () => {
      const result = await call(makeHost(), 'stratix_capability_get', {});
      expect(result.isError).toBeUndefined();
      expect(envelopeOf(result)).toEqual({
        ok: true,
        data: { records: [], returned: 0, total: 0, truncated: false, file: 'capability-registry.json' },
      });
      expect(fs.existsSync(target)).toBe(false);
    });

    it('带 key 回全文：线上格式是 snake_case（via_tool / first_pass / out_of_scope / evaluated_at）', async () => {
      makeRegistryStore().save({
        records: [
          storedRecord(KEY, {
            competence: { code: 'medium' },
            modalities: {
              vision: { native: true },
              image_gen: { native: false, viaTool: 'image_generate', granted: true },
            },
            labels: ['kind:tests'],
            // FIX4b · R3-08 起 pool 必填：夹具带上 pool，读口不再告警（缺 pool 的迁移行为在 capability-store 测）。
            pool: 'local',
            evidence: {
              prior: {
                code: {
                  firstPass: { simple: 0.92, medium: 0.71, hard: 0.18 },
                  outOfScope: 0,
                  bench: 'sac-bench@1',
                  at: 1765300000000,
                },
              },
              record: {
                code: {
                  outcomes: [
                    { difficulty: 'medium', passed: false, at: 2 },
                    { difficulty: 'medium', passed: true, at: 1 },
                  ],
                },
              },
              evaluatedAt: 1765300000000,
              stale: true,
            },
          }),
        ],
      });

      const result = await call(makeHost(), 'stratix_capability_get', { key: KEY, debug: true });
      expect(result.isError).toBeUndefined();
      expect(envelopeOf(result)).toEqual({
        ok: true,
        data: {
          record: {
            key: KEY,
            runtime: RUNTIME,
            model: MODEL,
            competence: { code: 'medium', docs: 'unknown', ui: 'unknown', analysis: 'unknown' },
            evidence: {
              evaluated_at: 1765300000000,
              stale: true,
              prior: {
                code: {
                  first_pass: { simple: 0.92, medium: 0.71, hard: 0.18 },
                  out_of_scope: 0,
                  bench: 'sac-bench@1',
                  at: 1765300000000,
                },
              },
              // 后验档案按时间排好（旧 → 新）再回。
              record: {
                code: {
                  outcomes: [
                    { difficulty: 'medium', passed: true, at: 1 },
                    { difficulty: 'medium', passed: false, at: 2 },
                  ],
                },
              },
            },
            modalities: {
              vision: { native: true, via_tool: null, granted: null, probe: null },
              image_gen: { native: false, via_tool: 'image_generate', granted: true, probe: null },
            },
            modalities_supported: ['vision', 'image_gen'],
            labels: ['kind:tests'],
            pool: 'local',
            concurrency: null,
            templates: null,
          },
        },
      });
      expect(fs.existsSync(target)).toBe(true);
      expect(logs).toEqual([]);
    });

    it('不带 key 列全部：按 key 码位序、只回摘要（不带章程 / 剧本正文 / 证据明细）', async () => {
      await call(makeHost(), 'stratix_worker_profile_set', { key: OTHER_KEY, patch: { pool: 'plan-b' } });
      await call(makeHost(), 'stratix_worker_profile_set', { key: KEY, patch: FULL_PATCH });

      const result = await call(makeHost(), 'stratix_capability_get', { debug: true });
      expect(envelopeOf(result)).toEqual({
        ok: true,
        data: {
          records: [
            FULL_SUMMARY,
            {
              key: OTHER_KEY,
              runtime: 'plan-b',
              model: 'minimax/M3.1-Flash',
              competence: ALL_UNKNOWN,
              modalities_supported: [],
              labels: [],
              pool: 'plan-b',
              concurrency: null,
              evidence: { evaluated_at: null, stale: false },
              templates: { charter: false, playbook_count: 0 },
            },
          ],
          returned: 2,
          total: 2,
          truncated: false,
          file: 'capability-registry.json',
        },
      });
      const text = JSON.stringify(envelopeOf(result).data);
      expect(text).not.toContain('章程 v1');
      expect(text).not.toContain('剧本 A');
    });

    it('只声明了工具但没授权的模态不算具备（不在 modalities_supported 里）', async () => {
      makeRegistryStore().save({
        records: [
          storedRecord(KEY, {
            modalities: { image_gen: { native: false, viaTool: 'image_generate', granted: false } },
          }),
        ],
      });
      const result = await call(makeHost(), 'stratix_capability_get', { key: KEY, debug: true });
      expect(envelopeOf(result).data).toEqual({
        record: {
          key: KEY,
          runtime: RUNTIME,
          model: MODEL,
          competence: ALL_UNKNOWN,
          evidence: { evaluated_at: null, stale: false, prior: {}, record: {} },
          modalities: {
            image_gen: { native: false, via_tool: 'image_generate', granted: false, probe: null },
          },
          modalities_supported: [],
          labels: [],
          pool: null,
          concurrency: null,
          templates: null,
        },
      });
    });

    it('key 不在登记表里 ⇒ capability_not_found，details 带这个 key；只读不落盘', async () => {
      const result = await call(makeHost(), 'stratix_capability_get', { key: KEY });
      expect(result.isError).toBe(true);
      expect(envelopeOf(result).error).toEqual({
        code: 'capability_not_found',
        message: `能力登记表里没有「${KEY}」这条记录`,
        retryable: false,
        hint: expect.any(String),
        details: { key: KEY },
      });
      expect(fs.existsSync(target)).toBe(false);
    });

    const BAD_GET_ARGS: Array<[string, Record<string, unknown>]> = [
      ['空串', { key: '' }],
      ['超长', { key: 'x'.repeat(CAPABILITY_KEY_MAX_LENGTH + 1) }],
      ['不是字符串', { key: 7 }],
      ['显式 null', { key: null }],
      ['未知字段', { force: true }],
    ];
    it.each(BAD_GET_ARGS)('入参不合法（%s）⇒ invalid_arguments（schema 门）', async (_name, args) => {
      const result = await call(makeHost(), 'stratix_capability_get', args);
      expect(result.isError).toBe(true);
      expect(envelopeOf(result).error?.code).toBe('invalid_arguments');
      expect(fs.existsSync(target)).toBe(false);
    });
  });

  describe('stratix_worker_profile_set · schema 与声明', () => {
    it('tools/list 里有它：name / domain / verb / 排序位 / 写面 / 声明的错误码', async () => {
      expect(await listedTool('stratix_worker_profile_set')).toBeDefined();
      const spec = specOf('stratix_worker_profile_set');
      expect(spec?.domain).toBe('worker');
      expect(spec?.verb).toBe('set');
      expect(spec?.order).toBe(29.5);
      expect(spec?.readOnly).toBe(false);
      // unknown_pool（wave-a 评审收修 A2-4）：pool 不是调度策略里已定义的池名。
      // driver_not_active（@since task_1797399499333_14）：补活跃 driver 守门后新增的错误码（既有码，不新增词表）。
      expect(spec?.errors).toEqual(['invalid_arguments', 'driver_not_active', 'unknown_label', 'unknown_pool', 'internal_error']);
    });

    it('inputSchema：key 与 patch 必填；patch 恰好六个字段；各层都是封闭对象', async () => {
      const schema = (await listedTool('stratix_worker_profile_set')).inputSchema as SchemaNode;
      expect(schema.type).toBe('object');
      expect(schema.required).toEqual(['key', 'patch']);
      expect(schema.additionalProperties).toBe(false);
      // 广播的 schema 是驼峰方言，外加每件工具都有的 debug 投影开关。
      // driver（@since task_1797399499333_14）：可选的调用方身份入参（活跃 driver 守门用）。
      expect(Object.keys(schema.properties ?? {})).toEqual(['key', 'patch', 'driver', 'debug']);

      const patch = schema.properties?.patch as SchemaNode;
      expect(patch.type).toBe('object');
      expect(patch.additionalProperties).toBe(false);
      const fields = patch.properties ?? {};
      expect(Object.keys(fields)).toEqual([
        'competence',
        'modalities',
        'labels',
        'pool',
        'concurrency',
        'templates',
      ]);

      // 能力档：按任务族，取值是四档之一或 null。
      const competence = fields.competence as SchemaNode;
      expect(Object.keys(competence.properties ?? {})).toEqual(['code', 'docs', 'ui', 'analysis']);
      expect(competence.additionalProperties).toBe(false);
      expect(competence.properties?.code.type).toEqual(['string', 'null']);
      // enum 必须含 null：描述承诺「null = 这个族回到 unknown」，实现也收；不含就是自相矛盾的 schema
      // （合规的客户端侧校验器会按 enum 拒掉这个 null —— wave-a 评审收修 A0-5）。
      expect(competence.properties?.code.enum).toEqual([...COMPETENCE_TIERS, null]);
      for (const family of ['docs', 'ui', 'analysis'] as const) {
        expect(competence.properties?.[family].type).toEqual(['string', 'null']);
        expect(competence.properties?.[family].enum).toEqual([...COMPETENCE_TIERS, null]);
      }

      // 模态：起始六项，逐项声明；声明里的键是线上的 viaTool（广播 schema 是驼峰方言）。
      const modalities = fields.modalities as SchemaNode;
      expect(Object.keys(modalities.properties ?? {})).toEqual([
        'vision', 'imageGen', 'videoGen', 'audioGen', 'browser', 'computerUse',
      ]);
      expect(modalities.additionalProperties).toBe(false);
      const vision = modalities.properties?.vision as SchemaNode;
      expect(vision.type).toEqual(['object', 'null']);
      expect(vision.required).toEqual(['native']);
      expect(Object.keys(vision.properties ?? {})).toEqual(['native', 'viaTool', 'granted', 'probe']);

      expect(fields.labels.maxItems).toBe(MAX_LABELS_PER_RECORD);
      expect(fields.pool.type).toEqual(['string', 'null']);
      expect(fields.pool.maxLength).toBe(MAX_POOL_LENGTH);
      expect(fields.concurrency.type).toEqual(['integer', 'null']);
      expect(fields.concurrency.minimum).toBe(1);
      expect(fields.concurrency.maximum).toBe(MAX_CONCURRENCY);
      const templates = fields.templates as SchemaNode;
      expect(Object.keys(templates.properties ?? {})).toEqual(['charter', 'playbooks']);
      expect(templates.additionalProperties).toBe(false);
      expect(templates.properties?.charter.maxLength).toBe(MAX_CHARTER_CODE_POINTS);
    });

    it('description 带四段式（何时用 / 何时不用 / 边界 / 错误）', async () => {
      const description = (await listedTool('stratix_worker_profile_set')).description;
      for (const section of ['何时用：', '何时不用：', '边界：', '错误：']) {
        expect(description).toContain(section);
      }
    });
  });

  describe('stratix_worker_profile_set · 端口', () => {
    it('没接 capabilityStore 端口时两件工具都如实报 internal_error，不落盘', async () => {
      const host = makeHost({ registry: false });
      for (const [name, args] of [
        ['stratix_capability_get', {}],
        ['stratix_worker_profile_set', { key: KEY, patch: { pool: 'local' } }],
      ] as Array<[string, Record<string, unknown>]>) {
        const result = await call(host, name, args);
        expect(result.isError).toBe(true);
        expect(envelopeOf(result).error?.code).toBe('internal_error');
      }
      expect(fs.existsSync(target)).toBe(false);
    });

    it('接了登记表但没接词表：set 如实报 internal_error（标签没处校验），get 照常可读', async () => {
      const host = makeHost({ vocabulary: false });
      const result = await call(host, 'stratix_worker_profile_set', { key: KEY, patch: { pool: 'local' } });
      expect(result.isError).toBe(true);
      expect(envelopeOf(result).error?.code).toBe('internal_error');
      expect(fs.existsSync(target)).toBe(false);

      const listed = await call(host, 'stratix_capability_get', {});
      expect(envelopeOf(listed).ok).toBe(true);
    });
  });

  describe('stratix_worker_profile_set · 受理回执与落盘', () => {
    it('新键：created=true，changed 列全，record 是摘要，poll 指向读全文；落盘', async () => {
      const result = await call(makeHost(), 'stratix_worker_profile_set', { key: KEY, patch: FULL_PATCH, debug: true });
      expect(result.isError).toBeUndefined();
      expect(envelopeOf(result)).toEqual({
        ok: true,
        data: {
          key: KEY,
          created: true,
          changed: ['competence', 'modalities', 'labels', 'pool', 'concurrency', 'templates'],
          record: FULL_SUMMARY,
          poll: { tool: 'stratix_capability_get', args: { key: KEY } },
        },
      });

      const file = readRegistryFile();
      expect(file.version).toBe(1);
      expect(file.records.map((record) => record.key)).toEqual([KEY]);
      // 落盘文件是领域格式（camelCase），不是线上格式。
      expect(file.records[0]?.modalities.image_gen?.viaTool).toBe('image_generate');
    });

    it('模态声明的下划线拼写（via_tool）被归一接受，落盘成领域格式的 viaTool（task_1797576437869_4）', async () => {
      // 广播面是驼峰（viaTool）；下划线拼写是它的等价写法 —— 拼写归一层归一后进实现。
      const result = await call(makeHost(), 'stratix_worker_profile_set', {
        key: KEY,
        patch: { modalities: { vision: { native: false, via_tool: 'image_generate', granted: true } } },
      });
      expect(result.isError).toBeUndefined();
      expect(envelopeOf(result).ok).toBe(true);
      // 落盘文件是领域格式（camelCase）：viaTool —— 与驼峰入参落的是同一份事实。
      const file = readRegistryFile();
      expect(file.records[0]?.modalities.vision?.viaTool).toBe('image_generate');
    });

    it('只给一个字段也能新建：其余字段是 unknown / 空，可选字段回 null', async () => {
      const result = await call(makeHost(), 'stratix_worker_profile_set', { key: KEY, patch: { labels: ['lang:ts'] }, debug: true });
      expect(envelopeOf(result).data).toEqual({
        key: KEY,
        created: true,
        changed: ['labels'],
        record: {
          key: KEY,
          runtime: RUNTIME,
          model: MODEL,
          competence: ALL_UNKNOWN,
          modalities_supported: [],
          labels: ['lang:ts'],
          pool: null,
          concurrency: null,
          evidence: { evaluated_at: null, stale: false },
          templates: { charter: false, playbook_count: 0 },
        },
        poll: { tool: 'stratix_capability_get', args: { key: KEY } },
      });
    });

    it('落盘往返：换一份 store 实例（= 重启）经 stratix_capability_get 读回同一条全文', async () => {
      await call(makeHost(), 'stratix_worker_profile_set', { key: KEY, patch: FULL_PATCH });

      const reread = await call(makeHost(), 'stratix_capability_get', { key: KEY, debug: true });
      expect(envelopeOf(reread).data).toEqual({ record: FULL_RECORD });
    });

    it('模型名里带 + 的 key 也拆得开：runtime / model 取自第一个 + 的两侧', async () => {
      const key = 'openclaw+vendor/model+8x22b';
      await call(makeHost(), 'stratix_worker_profile_set', { key, patch: { pool: 'local' } });
      const record = envelopeOf(await call(makeHost(), 'stratix_capability_get', { key })).data?.record as {
        runtime: string;
        model: string;
      };
      expect(record.runtime).toBe('openclaw');
      expect(record.model).toBe('vendor/model+8x22b');
    });

    it('按 poll 回读：回执里的 poll 就是一次合法的 stratix_capability_get 调用', async () => {
      // debug: true = 取全量投影（poll 回显在）；缺省投影把 poll 整键丢掉。
      const receipt = envelopeOf(
        await call(makeHost(), 'stratix_worker_profile_set', { key: KEY, patch: FULL_PATCH, debug: true })
      );
      const poll = receipt.data?.poll as { tool: string; args: Record<string, unknown> };
      expect(poll.tool).toBe('stratix_capability_get');
      // poll.args 照抄就能调通（键名是对外方言）；debug 是每件工具都有的可选投影开关。
      const reread = await call(makeHost(), poll.tool, { ...poll.args, debug: true });
      expect(envelopeOf(reread).data).toEqual({ record: FULL_RECORD });
    });
  });

  describe('stratix_worker_profile_set · patch 语义', () => {
    it('给了才动 / 逐键合并 / null 清除：一次 patch 把六类语义各走一遍', async () => {
      await call(makeHost(), 'stratix_worker_profile_set', { key: KEY, patch: FULL_PATCH });

      const result = await call(makeHost(), 'stratix_worker_profile_set', {
        key: KEY,
        patch: {
          competence: { code: null, ui: 'simple' },
          modalities: { vision: null, browser: { native: false, viaTool: 'browser_use', granted: true } },
          labels: ['lang:ts', 'kind:docs', 'lang:ts'],
          pool: null,
          concurrency: 3,
          templates: { charter: null, playbooks: { 'kind:tests': null, 'kind:docs': '按文档清单逐项核对' } },
        },
        debug: true,
      });
      expect(envelopeOf(result).data).toEqual({
        key: KEY,
        created: false,
        changed: ['competence', 'modalities', 'labels', 'pool', 'concurrency', 'templates'],
        record: {
          key: KEY,
          runtime: RUNTIME,
          model: MODEL,
          competence: { code: 'unknown', docs: 'unknown', ui: 'simple', analysis: 'unknown' },
          modalities_supported: ['image_gen', 'browser'],
          labels: ['kind:docs', 'lang:ts'],
          pool: null,
          concurrency: 3,
          evidence: { evaluated_at: null, stale: false },
          templates: { charter: false, playbook_count: 1 },
        },
        poll: { tool: 'stratix_capability_get', args: { key: KEY } },
      });

      const full = envelopeOf(await call(makeHost(), 'stratix_capability_get', { key: KEY, debug: true })).data?.record;
      expect(full).toEqual({
        key: KEY,
        runtime: RUNTIME,
        model: MODEL,
        competence: { code: 'unknown', docs: 'unknown', ui: 'simple', analysis: 'unknown' },
        evidence: { evaluated_at: null, stale: false, prior: {}, record: {} },
        modalities: {
          image_gen: { native: false, via_tool: 'image_generate', granted: true, probe: null },
          browser: { native: false, via_tool: 'browser_use', granted: true, probe: null },
        },
        modalities_supported: ['image_gen', 'browser'],
        labels: ['kind:docs', 'lang:ts'],
        pool: null,
        concurrency: 3,
        templates: { charter: null, playbooks: { 'kind:docs': '按文档清单逐项核对' } },
      });
    });

    it('幂等：重发同一个 patch ⇒ created=false、changed 为空，不产生第二条记录', async () => {
      await call(makeHost(), 'stratix_worker_profile_set', { key: KEY, patch: FULL_PATCH });
      const before = snapshotFile();

      const again = envelopeOf(
        await call(makeHost(), 'stratix_worker_profile_set', { key: KEY, patch: FULL_PATCH })
      );
      expect(again.ok).toBe(true);
      expect(again.data?.created).toBe(false);
      expect(again.data?.changed).toEqual([]);

      const listed = envelopeOf(await call(makeHost(), 'stratix_capability_get', {}));
      expect(listed.data?.total).toBe(1);
      expect(readRegistryFile().records.map((record) => record.key)).toEqual([KEY]);
      // 内容没变 ⇒ 文件里只有 savedAt 可能变，记录部分逐字相同。
      expect(readRegistryFile().records).toEqual(JSON.parse(before as string).records);
    });

    it('changed 只列真正改变了取值的字段（值没变的不列）', async () => {
      await call(makeHost(), 'stratix_worker_profile_set', { key: KEY, patch: FULL_PATCH });
      const result = await call(makeHost(), 'stratix_worker_profile_set', {
        key: KEY,
        patch: { competence: { code: 'medium' }, pool: 'local', concurrency: 5 },
      });
      expect(envelopeOf(result).data?.changed).toEqual(['concurrency']);
    });

    it('证据改不了：patch 里没有它的入口（evidence 字段被 schema 门拒），改完证据原样', async () => {
      makeRegistryStore().save({
        records: [
          storedRecord(KEY, {
            competence: { code: 'hard' },
            evidence: {
              prior: { code: { firstPass: { simple: 0.97, medium: 0.9, hard: 0.66 }, outOfScope: 0.01, bench: 'sac-bench@1' } },
              evaluatedAt: 1765300000000,
            },
          }),
        ],
      });
      const before = envelopeOf(await call(makeHost(), 'stratix_capability_get', { key: KEY })).data?.record as {
        evidence: unknown;
      };

      await expectRejected({ key: KEY, patch: { evidence: { stale: true } } });

      await call(makeHost(), 'stratix_worker_profile_set', { key: KEY, patch: { competence: { code: 'medium' } } });
      const after = envelopeOf(await call(makeHost(), 'stratix_capability_get', { key: KEY })).data?.record as {
        evidence: unknown;
      };
      expect(after.evidence).toEqual(before.evidence);
    });
  });

  describe('stratix_worker_profile_set · 标签必须在词表内', () => {
    it('有词表外的标签 ⇒ unknown_label，details.unknown 列出是哪些（保持顺序、去重）；不新建、不落盘', async () => {
      const result = await call(makeHost(), 'stratix_worker_profile_set', {
        key: KEY,
        patch: { labels: ['kind:tests', 'domain:nosuch', 'skill:nope', 'domain:nosuch'], pool: 'local' },
      });
      expect(result.isError).toBe(true);
      const error = envelopeOf(result).error;
      expect(error?.code).toBe('unknown_label');
      expect(error?.message).toContain('domain:nosuch、skill:nope');
      expect(error?.details).toEqual({ unknown: ['domain:nosuch', 'skill:nope'] });
      expect(fs.existsSync(target)).toBe(false);
    });

    it('已有记录带词表外标签的 patch 被拒：记录原样', async () => {
      await call(makeHost(), 'stratix_worker_profile_set', { key: KEY, patch: { labels: ['kind:tests'] } });
      const before = snapshotFile();
      const result = await call(makeHost(), 'stratix_worker_profile_set', {
        key: KEY,
        patch: { labels: ['lang:python', 'kind:nope'] },
      });
      expect(envelopeOf(result).error?.code).toBe('unknown_label');
      expect(envelopeOf(result).error?.details).toEqual({ unknown: ['kind:nope'] });
      expect(snapshotFile()).toBe(before);
    });

    it('两件工具共用一份词表：stratix_label_define 加进去之后，同一个 patch 被接受', async () => {
      const patch = { labels: ['kind:tests', 'domain:scheduler'] };
      const rejected = await call(makeHost(), 'stratix_worker_profile_set', { key: KEY, patch });
      expect(envelopeOf(rejected).error?.code).toBe('unknown_label');

      const added = await call(makeHost(), 'stratix_label_define', { action: 'add', labels: ['domain:scheduler'] });
      expect(envelopeOf(added).ok).toBe(true);

      const accepted = await call(makeHost(), 'stratix_worker_profile_set', { key: KEY, patch });
      expect(envelopeOf(accepted).data?.created).toBe(true);
      expect((envelopeOf(accepted).data?.record as { labels: string[] }).labels).toEqual([
        'domain:scheduler',
        'kind:tests',
      ]);
    });

    it('标签形式不合法 ⇒ invalid_arguments（不是 unknown_label：形式先于词表）', async () => {
      await expectRejected({ key: KEY, patch: { labels: ['Kind:Tests'] } });
      // 带首尾空白的标签不洗白。
      await expectRejected({ key: KEY, patch: { labels: ['kind:tests '] } });
    });
  });

  describe('stratix_worker_profile_set · 池必须在调度策略里（wave-a 评审收修 A2-4 / A2-3）', () => {
    it('pool 不是策略里已定义的池名 ⇒ unknown_pool，details.pool 是那个池名；不新建、不落盘', async () => {
      const result = await call(makeHost(), 'stratix_worker_profile_set', { key: KEY, patch: { pool: 'strong' } });
      expect(result.isError).toBe(true);
      const error = envelopeOf(result).error;
      expect(error?.code).toBe('unknown_pool');
      expect(error?.retryable).toBe(false);
      expect(error?.details).toEqual({ pool: 'strong' });
      expect(error?.hint).toContain('stratix_dispatch_policy_get');
      expect(fs.existsSync(target)).toBe(false);
    });

    it('形状过得去、策略里却定义不出来的池名（下划线 / 点）同样是 unknown_pool（不是换个拼写就能过）', async () => {
      // 策略桩里有 local；local_x / local.1 过得了画像的形状预检，但对不上策略里的池名
      // （策略的池名规范只认 ^[a-z][a-z0-9-]{0,39}$）。
      for (const pool of ['local_x', 'local.1']) {
        const result = await call(makeHost(), 'stratix_worker_profile_set', { key: KEY, patch: { pool } });
        expect(envelopeOf(result).error?.code).toBe('unknown_pool');
        expect(envelopeOf(result).error?.details).toEqual({ pool });
      }
      expect(fs.existsSync(target)).toBe(false);
    });

    it('大写开头的池名在形状预检就被挡下（invalid_arguments，画像这一侧的既有行为，没到核对策略那一步）', async () => {
      const result = await call(makeHost(), 'stratix_worker_profile_set', { key: KEY, patch: { pool: 'Local' } });
      const error = envelopeOf(result).error;
      expect(error?.code).toBe('invalid_arguments');
      expect(error?.message).toContain('patch.pool');
      expect(fs.existsSync(target)).toBe(false);
    });

    it('已有记录带对不上的池的 patch 被拒：记录原样；改成策略里有的池才落盘', async () => {
      await call(makeHost(), 'stratix_worker_profile_set', { key: KEY, patch: { pool: 'local' } });
      const before = snapshotFile();
      const rejected = await call(makeHost(), 'stratix_worker_profile_set', { key: KEY, patch: { pool: 'strong' } });
      expect(envelopeOf(rejected).error?.code).toBe('unknown_pool');
      expect(snapshotFile()).toBe(before);

      const accepted = await call(makeHost(), 'stratix_worker_profile_set', { key: KEY, patch: { pool: 'plan-b' } });
      expect(envelopeOf(accepted).data?.changed).toEqual(['pool']);
      expect(readRegistryFile().records.map((record) => record.pool)).toEqual(['plan-b']);
    });

    it('pool: null（清掉）不用核对策略：没挂调度策略端口的宿主也照常；给了非 null 的 pool 才报 internal_error', async () => {
      await call(makeHost(), 'stratix_worker_profile_set', { key: KEY, patch: { pool: 'local' } });
      const before = snapshotFile();

      // 没挂策略端口 + 非 null 的 pool：无从核对，如实报 internal_error（不是「策略里没有这个池」），不落盘。
      const cannotVerify = await call(makeHost({ policy: false }), 'stratix_worker_profile_set', {
        key: KEY,
        patch: { pool: 'plan-b' },
      });
      const error = envelopeOf(cannotVerify).error;
      expect(error?.code).toBe('internal_error');
      expect(error?.message).toContain('调度策略');
      expect(snapshotFile()).toBe(before);

      // 池名形状不对的仍是 invalid_arguments（形式先于策略，轮不到问策略）。
      await expectRejected({ key: KEY, patch: { pool: 'Local Pool' } });

      // null = 清掉：不用核对。
      const cleared = await call(makeHost({ policy: false }), 'stratix_worker_profile_set', {
        key: KEY,
        patch: { pool: null },
      });
      expect(envelopeOf(cleared).data?.changed).toEqual(['pool']);
      expect(readRegistryFile().records.map((record) => record.pool ?? null)).toEqual([null]);
    });

    it('策略里一个池都没定义（缺省策略）⇒ 任何池名都对不上', async () => {
      const empty: DispatchPolicyService = {
        get: () => ({ policy: defaultPolicy(), source: 'default', problem: null }),
        preview: () => {
          throw new Error('夹具不该调 preview');
        },
        set: () => {
          throw new Error('夹具不该调 set');
        },
      };
      const result = await call(
        { ...makeHost(), dispatchPolicy: empty },
        'stratix_worker_profile_set',
        { key: KEY, patch: { pool: 'local' } }
      );
      expect(envelopeOf(result).error?.code).toBe('unknown_pool');
      expect(fs.existsSync(target)).toBe(false);
    });
  });

  describe('stratix_worker_profile_set · 拒绝与上限', () => {
    const BAD_KEYS: Array<[string, string]> = [
      ['没有 +', 'openclaw'],
      ['缺通道', '+model'],
      ['通道大写', 'Openclaw+model'],
      ['缺模型', 'openclaw+'],
      ['模型带空白', 'openclaw+has space'],
      ['通道带空白', 'open claw+model'],
    ];
    it.each(BAD_KEYS)('key 不合法（%s）⇒ invalid_arguments，不落盘', async (_name, key) => {
      const result = await call(makeHost(), 'stratix_worker_profile_set', { key, patch: { pool: 'local' } });
      expect(result.isError).toBe(true);
      expect(envelopeOf(result).error?.code).toBe('invalid_arguments');
      expect(fs.existsSync(target)).toBe(false);
    });

    const BAD_SET_ARGS: Array<[string, Record<string, unknown>]> = [
      ['缺 key', { patch: { pool: 'local' } }],
      ['缺 patch', { key: KEY }],
      ['patch 不是对象', { key: KEY, patch: 'pool=local' }],
      ['顶层未知字段', { key: KEY, patch: { pool: 'local' }, force: true }],
      ['空 patch', { key: KEY, patch: {} }],
      ['patch 里不认识的字段', { key: KEY, patch: { evidence: { stale: true } } }],
      ['不认识的任务族', { key: KEY, patch: { competence: { frontend: 'hard' } } }],
      ['不在词表里的能力档', { key: KEY, patch: { competence: { code: 'expert' } } }],
      ['competence 是空对象', { key: KEY, patch: { competence: {} } }],
      ['不认识的模态', { key: KEY, patch: { modalities: { telepathy: { native: true } } } }],
      ['模态声明缺 native', { key: KEY, patch: { modalities: { vision: { granted: true } } } }],
      ['模态声明是空对象', { key: KEY, patch: { modalities: {} } }],
      ['标签不是字符串数组', { key: KEY, patch: { labels: 'kind:tests' } }],
      ['标签超过上限', { key: KEY, patch: { labels: Array.from({ length: MAX_LABELS_PER_RECORD + 1 }, () => 'kind:tests') } }],
      ['池名形状不对', { key: KEY, patch: { pool: 'Local Pool' } }],
      ['池名超长', { key: KEY, patch: { pool: `a${'b'.repeat(MAX_POOL_LENGTH)}` } }],
      ['并发是 0', { key: KEY, patch: { concurrency: 0 } }],
      ['并发超过上限', { key: KEY, patch: { concurrency: MAX_CONCURRENCY + 1 } }],
      ['并发不是整数', { key: KEY, patch: { concurrency: 1.5 } }],
      ['模板里只接受 charter / playbooks', { key: KEY, patch: { templates: { style: 'x' } } }],
      ['模板是空对象', { key: KEY, patch: { templates: {} } }],
      ['章程是空白正文', { key: KEY, patch: { templates: { charter: '   ' } } }],
      ['章程超长', { key: KEY, patch: { templates: { charter: '章'.repeat(MAX_CHARTER_CODE_POINTS + 1) } } }],
      ['剧本的键不是标签', { key: KEY, patch: { templates: { playbooks: { tests: '正文' } } } }],
      ['剧本的值是数字', { key: KEY, patch: { templates: { playbooks: { 'kind:tests': 1 } } } }],
    ];
    it.each(BAD_SET_ARGS)('入参不合法（%s）⇒ invalid_arguments，文件一个字不改', async (_name, args) => {
      await expectRejected(args);
    });

    it('core 的拒绝话里写的是领域格式 viaTool：回给调用方时 hint 点明线上键名是 viaTool（对外方言）', async () => {
      // schema 门放得过去（是字符串），core 判「空串不是工具名」。
      const result = await call(makeHost(), 'stratix_worker_profile_set', {
        key: KEY,
        patch: { modalities: { vision: { native: false, viaTool: '', granted: true } } },
      });
      expect(result.isError).toBe(true);
      const error = envelopeOf(result).error;
      expect(error?.code).toBe('invalid_arguments');
      // 错误文案里的键名按对外方言说（调用方拼的是驼峰键）。
      expect(error?.hint).toContain('viaTool');
      expect(fs.existsSync(target)).toBe(false);
    });

    it('上限值本身合法：并发 64、章程恰好 6000 码点（按码点算，不是 UTF-16 单元）、16 份剧本', async () => {
      const playbooks: Record<string, string> = {};
      for (let index = 0; index < MAX_PLAYBOOKS_PER_RECORD; index += 1) playbooks[`kind:p${index}`] = '正文';
      const result = await call(makeHost(), 'stratix_worker_profile_set', {
        key: KEY,
        patch: {
          concurrency: MAX_CONCURRENCY,
          templates: { charter: '📝'.repeat(MAX_CHARTER_CODE_POINTS), playbooks },
        },
      });
      expect(result.isError).toBeUndefined();
      const record = envelopeOf(result).data?.record as { concurrency: number; templates: { playbook_count: number } };
      expect(record.concurrency).toBe(MAX_CONCURRENCY);
      expect(record.templates.playbook_count).toBe(MAX_PLAYBOOKS_PER_RECORD);
    });

    it('合并后剧本超过上限 ⇒ invalid_arguments（先删旧的再加）', async () => {
      const playbooks: Record<string, string> = {};
      for (let index = 0; index < MAX_PLAYBOOKS_PER_RECORD; index += 1) playbooks[`kind:p${index}`] = '正文';
      await call(makeHost(), 'stratix_worker_profile_set', { key: KEY, patch: { templates: { playbooks } } });

      await expectRejected({ key: KEY, patch: { templates: { playbooks: { 'kind:overflow': '正文' } } } });
      const fixed = await call(makeHost(), 'stratix_worker_profile_set', {
        key: KEY,
        patch: { templates: { playbooks: { 'kind:p0': null, 'kind:overflow': '正文' } } },
      });
      expect(envelopeOf(fixed).ok).toBe(true);
    });

    it('登记表已满（64 条）：新建被拒（invalid_arguments，hint 说清没有删除工具），已有的照常能改', async () => {
      makeRegistryStore().save({
        records: Array.from({ length: MAX_CAPABILITY_RECORDS }, (_, index) =>
          storedRecord(`openclaw+model-${index}`)
        ),
      });
      const before = snapshotFile();

      const rejected = await call(makeHost(), 'stratix_worker_profile_set', {
        key: OTHER_KEY,
        patch: { pool: 'plan-b' },
      });
      expect(rejected.isError).toBe(true);
      const error = envelopeOf(rejected).error;
      expect(error?.code).toBe('invalid_arguments');
      expect(error?.hint).toContain('capability-registry.json');
      expect(snapshotFile()).toBe(before);

      const patched = await call(makeHost(), 'stratix_worker_profile_set', {
        key: 'openclaw+model-0',
        patch: { pool: 'local' },
      });
      expect(envelopeOf(patched).data?.created).toBe(false);
      expect(readRegistryFile().records).toHaveLength(MAX_CAPABILITY_RECORDS);
    });
  });

  describe('坏文件降级', () => {
    it('capability-registry.json 不是合法 JSON ⇒ get 列空表（不是报错），文件原样不动', async () => {
      fs.writeFileSync(target, 'not json', 'utf8');
      const result = await call(makeHost(), 'stratix_capability_get', {});
      expect(result.isError).toBeUndefined();
      expect(envelopeOf(result).data).toEqual({
        records: [],
        returned: 0,
        total: 0,
        truncated: false,
        file: 'capability-registry.json',
      });
      expect(fs.readFileSync(target, 'utf8')).toBe('not json');
      expect(logs).toHaveLength(1);
      expect(logs[0]).toContain(target);
    });

    it('某一条记录坏了 ⇒ 整份判损坏：按空表读（不半恢复），带 key 也查不到', async () => {
      fs.writeFileSync(
        target,
        JSON.stringify({ version: 1, savedAt: 1, records: [{ key: KEY, runtime: RUNTIME }] }),
        'utf8'
      );
      const listed = await call(makeHost(), 'stratix_capability_get', {});
      expect(envelopeOf(listed).data?.total).toBe(0);
      expect(logs[0]).toContain('校验不过');

      const byKey = await call(makeHost(), 'stratix_capability_get', { key: KEY });
      expect(envelopeOf(byKey).error?.code).toBe('capability_not_found');
    });

    it('坏文件之后 set 照常可用：从空表新建，落盘把坏文件盖掉；再读回是完整的一条', async () => {
      fs.writeFileSync(target, '{ "version": 1, ', 'utf8');
      const result = await call(makeHost(), 'stratix_worker_profile_set', { key: KEY, patch: FULL_PATCH });
      expect(envelopeOf(result).data?.created).toBe(true);

      const file = readRegistryFile();
      expect(file.version).toBe(1);
      expect(file.records.map((record) => record.key)).toEqual([KEY]);
      const reread = await call(makeHost(), 'stratix_capability_get', { key: KEY, debug: true });
      expect(envelopeOf(reread).data).toEqual({ record: FULL_RECORD });
    });

    it('写失败不冒充成功：internal_error，调用方看得到「没有落盘」', async () => {
      await call(makeHost(), 'stratix_worker_profile_set', { key: KEY, patch: FULL_PATCH });
      // 目标被一个同名目录占住 ⇒ rename 必然失败。
      fs.rmSync(target);
      fs.mkdirSync(target);
      const result = await call(makeHost(), 'stratix_worker_profile_set', {
        key: KEY,
        patch: { pool: 'glm' },
      });
      expect(result.isError).toBe(true);
      const error = envelopeOf(result).error;
      expect(error?.code).toBe('internal_error');
      expect(error?.hint).toContain('没有落盘');
      expect(fs.readdirSync(dataDir)).toEqual([CAPABILITY_REGISTRY_FILENAME]);
    });
  });

  describe('stratix_worker_profile_set · inputSchema 与实现一致（wave-a 评审收修 A0-5）', () => {
    it('competence.* 的 enum 含 null：四个族的 null 都真的过 schema 门，语义是「这个族回到 unknown」', async () => {
      const host = makeHost();
      await call(host, 'stratix_worker_profile_set', {
        key: KEY,
        patch: { competence: { code: 'hard', docs: 'medium', ui: 'hard', analysis: 'simple' } },
      });
      const result = await call(host, 'stratix_worker_profile_set', {
        key: KEY,
        patch: { competence: { code: null, docs: null, ui: null, analysis: null } },
      });
      expect(envelopeOf(result).data?.record).toMatchObject({
        competence: { code: 'unknown', docs: 'unknown', ui: 'unknown', analysis: 'unknown' },
      });
      expect(envelopeOf(result).data?.changed).toEqual(['competence']);
    });

    it('词表外的档位照旧在门口拒，文案把 null 一并列为合法取值', async () => {
      const result = await call(makeHost(), 'stratix_worker_profile_set', {
        key: KEY,
        patch: { competence: { code: 'high' } },
      });
      const error = envelopeOf(result).error;
      expect(error?.code).toBe('invalid_arguments');
      expect(error?.message).toContain('competence.code 只能是：simple / medium / hard / unknown / null');
      expect(fs.existsSync(target)).toBe(false);
    });
  });
});

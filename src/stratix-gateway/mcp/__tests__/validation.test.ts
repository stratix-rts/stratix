/**
 * 文件职责：MCP 统一运行期 schema 门（mcp/validation.ts + registry.ts 注册时包装）的单测。
 * 输入：真实 ToolSpec roster（DEFAULT_MCP_TOOLS + ATLAS_MCP_TOOLS）+ 一个覆盖 schema 子集
 *   全部关键字的专用矩阵工具；server 经 registry 分发（与 HTTP / stdio 同一路径）。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 不拿手写小样本冒充全工具 —— 未知字段拒收必须对**完整 roster 逐件**验证（task_201_06）；
 *   2. 不打桩校验器 —— 走的必须是 registry 包装后的真 handler 路径；
 *   3. 副作用工具的零副作用断言用 spy 证明（业务 handler 0 次执行），不靠"看起来没报错"。
 */

import { buildToolRegistry } from '../registry';
import { createMcpServer, createDefaultMcpServer, DEFAULT_MCP_TOOLS } from '../server';
import { ATLAS_MCP_TOOLS, atlasJointDebugStartTool } from '../tools/atlas';
import type {
  JsonRpcSuccessResponse,
  McpHost,
  ToolCallResult,
  ToolSpec,
} from '../types';
import type { JsonSchemaProperty } from '../types';
import { MAX_VALIDATION_DEPTH, validateAgainstSchema } from '../validation';
import type { McpFailureEnvelope, McpSuccessEnvelope } from '../envelope';
import { worldSnapshotTool } from '../tools/world';

/** 空世界态（roster 逐件测试不碰状态 —— handler 全部换成 spy，零副作用风险）。 */
function emptyHost(): McpHost {
  return {
    getWorldState: () => ({
      units: [],
      missions: [],
      selection: { unitIds: [], previewUnitIds: [], revision: 0 },
      characters: [],
      notices: [],
      links: [],
      messages: [],
      tasks: [],
    }),
    dispatchCommand: () => {
      throw new Error('测试里不该投递命令');
    },
  };
}

const ALL_SPECS: readonly ToolSpec[] = [...DEFAULT_MCP_TOOLS, ...ATLAS_MCP_TOOLS];

function okSpy(): jest.Mock {
  return jest.fn(async () => ({
    content: [{ type: 'text' as const, text: 'ok' }],
    structuredContent: { ok: true, data: 'spy' },
  }));
}

/** 经真实 server 分发一帧 tools/call（HTTP / stdio 与这里共用同一条 handlePayload 路径）。 */
async function callTool(
  server: ReturnType<typeof createMcpServer>,
  name: string,
  args: unknown
): Promise<ToolCallResult> {
  const response = (await server.handlePayload({
    jsonrpc: '2.0',
    id: 'validation-test',
    method: 'tools/call',
    params: { name, arguments: args },
  })) as JsonRpcSuccessResponse & { error?: unknown };
  expect(response.error).toBeUndefined();
  return response.result as ToolCallResult;
}

function failureEnvelope(result: ToolCallResult): McpFailureEnvelope {
  expect(result.isError).toBe(true);
  const envelope = result.structuredContent as McpFailureEnvelope;
  expect(envelope.ok).toBe(false);
  return envelope;
}

describe('统一运行期 schema 门 · 全 roster 未知字段拒收（task_201_06）', () => {
  it(`默认 27 件 + Atlas 8 件：每件传 {__unknown_top_field__:true} 全部 invalid_arguments，业务 handler 0 次执行`, async () => {
    const spies = new Map<string, jest.Mock>();
    const specs: ToolSpec[] = ALL_SPECS.map((spec) => {
      const spy = okSpy();
      spies.set(spec.name, spy);
      return { ...spec, handler: spy as unknown as ToolSpec['handler'] };
    });
    const server = createMcpServer({ host: emptyHost(), registry: buildToolRegistry(specs) });

    expect(ALL_SPECS).toHaveLength(DEFAULT_MCP_TOOLS.length + ATLAS_MCP_TOOLS.length);
    for (const spec of ALL_SPECS) {
      const envelope = failureEnvelope(await callTool(server, spec.name, { __unknown_top_field__: true }));
      expect(envelope.error.code).toBe('invalid_arguments');
      // 错误指名道姓：调用方不用猜哪个键出了问题（与 task_201_05 同一口径）。
      expect(envelope.error.message).toContain('__unknown_top_field__');
      expect(envelope.error.message).toContain('不是已知字段');
      // hint 引回合法词表（事故话术：missionId 手滑要被引回 mission_id 这类正确键）。
      expect(envelope.error.hint).toContain('只接受');
      // spy 证明：业务 handler 一次都没跑 —— 拒收在 handler 之前，天然零副作用。
      expect(spies.get(spec.name)).not.toHaveBeenCalled();
    }
  });

  it('无必填字段的工具：空参数不被误拒（门只拒 schema 拒的，不加戏）', async () => {
    const spies = new Map<string, jest.Mock>();
    const specs: ToolSpec[] = ALL_SPECS.map((spec) => {
      const spy = okSpy();
      spies.set(spec.name, spy);
      return { ...spec, handler: spy as unknown as ToolSpec['handler'] };
    });
    const server = createMcpServer({ host: emptyHost(), registry: buildToolRegistry(specs) });

    const noRequired = ALL_SPECS.filter((spec) => (spec.inputSchema.required ?? []).length === 0);
    expect(noRequired.length).toBeGreaterThan(0);
    for (const spec of noRequired) {
      const result = await callTool(server, spec.name, {});
      expect(result.isError).toBeUndefined();
      expect(spies.get(spec.name)).toHaveBeenCalledTimes(1);
    }
  });
});

describe('统一运行期 schema 门 · tools/list 与运行期同一真相', () => {
  it('注册表统一包方言层：tools/list 广播的是**驼峰化后的新对象**（不是工具原始 schema 的引用）；广播与运行期校验是同一个对象', async () => {
    const registry = buildToolRegistry(DEFAULT_MCP_TOOLS);
    for (const spec of DEFAULT_MCP_TOOLS) {
      const registered = registry.getTool(spec.name);
      expect(registered).toBeDefined();
      // 方言层产出**新对象**：工具原始 schema 原样不动（注册项是契约，不被就地改写）。
      expect(registered?.inputSchema).not.toBe(spec.inputSchema);
      const properties = Object.keys(
        (registered?.inputSchema as { properties?: Record<string, unknown> }).properties ?? {},
      );
      // 广播面是驼峰：入参键不带下划线，且每件工具都有 debug 开关（全量投影）。
      expect(properties.filter((key) => key.includes('_'))).toEqual([]);
      expect(properties).toContain('debug');
    }

    const server = createMcpServer({ host: emptyHost(), registry });
    const response = (await server.handlePayload({
      jsonrpc: '2.0',
      id: 'list',
      method: 'tools/list',
    })) as JsonRpcSuccessResponse;
    const tools = (response.result as { tools: Array<{ name: string; inputSchema: unknown }> }).tools;
    expect(tools).toHaveLength(DEFAULT_MCP_TOOLS.length);
    for (const tool of tools) {
      // 广播的就是注册表里那一份（同一引用）—— 运行期 schema 门执行的也是它。
      expect(tool.inputSchema).toBe(registry.getTool(tool.name)?.inputSchema);
    }
  });

  it('stdio（handleLine）与协议分发（handlePayload）给出同一拒收结论（两种传输不分裂）', async () => {
    const spy = okSpy();
    const server = createMcpServer({
      host: emptyHost(),
      registry: buildToolRegistry([{ ...worldSnapshotTool, handler: spy as unknown as ToolSpec['handler'] }]),
    });
    const frame = {
      jsonrpc: '2.0',
      id: 'split',
      method: 'tools/call',
      params: { name: 'stratix_world_snapshot', arguments: { __unknown_top_field__: true } },
    };

    const viaPayload = failureEnvelope(await callTool(server, 'stratix_world_snapshot', { __unknown_top_field__: true }));
    const rawLine = await server.handleLine(JSON.stringify(frame));
    expect(rawLine).not.toBeNull();
    const viaLine = JSON.parse(rawLine as string) as JsonRpcSuccessResponse;
    const lineEnvelope = (viaLine.result as ToolCallResult).structuredContent as McpFailureEnvelope;

    expect(lineEnvelope.ok).toBe(false);
    expect(lineEnvelope.error.code).toBe('invalid_arguments');
    expect(lineEnvelope.error.code).toBe(viaPayload.error.code);
    expect(lineEnvelope.error.message).toBe(viaPayload.error.message);
    expect(spy).not.toHaveBeenCalled();
  });
});

/**
 * schema 子集矩阵工具：properties 覆盖 type / enum / 上下界 / 长度 / 数组 / nullable / 嵌套封闭对象 /
 * 自由对象；required 两个；顶层 additionalProperties: false。
 *
 * why 这里写的是**内部口径**（下划线）：它是工具实现自己的 schema；注册表在入库前统一包一层
 *   方言层（驼峰化 + 入参转译）⇒ 广播给调用方的是驼峰，调用方必须按驼峰传参，
 *   handler 收到的仍是下划线口径（转译回去的那一份）。
 */
const MATRIX_TOOL: ToolSpec = {
  name: 'stratix_test_matrix',
  domain: 'test',
  verb: 'matrix',
  description: '测试用：schema 子集校验矩阵。',
  inputSchema: {
    type: 'object',
    properties: {
      required_string: { type: 'string', minLength: 2, maxLength: 5 },
      bounded_int: { type: 'integer', minimum: 1, maximum: 10 },
      plain_number: { type: 'number' },
      flag: { type: 'boolean' },
      tags: { type: 'array', items: { type: 'string', minLength: 1 }, maxItems: 3 },
      // pattern 形状门（task_1798504449100_56 · S8）：声明了就执行 —— 与广播出去的约束同一份。
      shaped_string: { type: 'string', pattern: '^[a-z]+:[a-z]+$' },
      nested: {
        type: 'object',
        properties: { inner: { type: 'string' } },
        required: ['inner'],
        additionalProperties: false,
      },
      nullable_id: { type: ['string', 'null'] },
      strict_string: { type: 'string' },
      pick: { type: 'string', enum: ['a', 'b'] },
      nullable_pick: { type: ['string', 'null'], enum: ['a', 'b', null] },
      // 故意的自相矛盾：type 说可以 null、enum 却没列 —— 门按 enum 判，null 进不来（与客户端侧校验器同口径）。
      nullable_strict: { type: ['string', 'null'], enum: ['x', 'y'] },
      free_form: { type: 'object', additionalProperties: true },
    },
    required: ['required_string', 'nested'],
    additionalProperties: false,
  },
  errors: ['invalid_arguments'],
  readOnly: true,
  handler: () => ({ content: [{ type: 'text', text: 'ok' }] }),
};

describe('统一运行期 schema 门 · schema 子集矩阵', () => {
  let spy: jest.Mock;
  let server: ReturnType<typeof createMcpServer>;

  beforeEach(() => {
    spy = okSpy();
    server = createMcpServer({
      host: emptyHost(),
      registry: buildToolRegistry([{ ...MATRIX_TOOL, handler: spy as unknown as ToolSpec['handler'] }]),
    });
  });

  // 调用方按**驼峰**传参（tools/list 广播的 schema 就是驼峰；下划线拼写会被门当成未知字段拒掉）。
  const validBase = (): Record<string, unknown> => ({
    requiredString: 'ab',
    nested: { inner: 'x' },
  });

  it('required 缺失：逐个点名（undefined 值与缺键同判）', async () => {
    const envelope = failureEnvelope(await callTool(server, 'stratix_test_matrix', {}));
    expect(envelope.error.code).toBe('invalid_arguments');
    expect(envelope.error.message).toContain('requiredString');
    expect(envelope.error.message).toContain('缺失');
    expect(spy).not.toHaveBeenCalled();
  });

  it('未知字段先于 required 报告（同一份参数既缺 required 又带未知键时，说"键不认识"）', async () => {
    const args = { ...validBase(), nested: {} as unknown, __unknown_top_field__: true };
    const envelope = failureEnvelope(await callTool(server, 'stratix_test_matrix', args));
    expect(envelope.error.code).toBe('invalid_arguments');
    expect(envelope.error.message).toContain('__unknown_top_field__');
    expect(envelope.error.message).toContain('不是已知字段');
    // 未知字段优先：不是先报 nested.inner 缺失。
    expect(envelope.error.message).not.toContain('缺失');
    expect(spy).not.toHaveBeenCalled();
  });

  it('类型矩阵：string / integer / number / boolean / array / object / null', async () => {
    const cases: Array<Record<string, unknown>> = [
      { ...validBase(), requiredString: 5 }, // string ← number
      { ...validBase(), boundedInt: 1.5 }, // integer ← 小数
      { ...validBase(), plainNumber: 'x' }, // number ← string
      { ...validBase(), flag: 'yes' }, // boolean ← string
      { ...validBase(), tags: 'x' }, // array ← string
      { ...validBase(), nested: 'x' }, // object ← string
      { ...validBase(), strictString: null }, // 显式 null 落在纯 string 上 → 拒（null 合法性由 type 决定）
    ];
    const expected: string[] = [
      '必须是字符串',
      '必须是整数',
      '必须是数字',
      '必须是布尔值',
      '必须是数组',
      '必须是对象',
      '必须是字符串',
    ];
    for (let index = 0; index < cases.length; index += 1) {
      const envelope = failureEnvelope(await callTool(server, 'stratix_test_matrix', cases[index]));
      expect(envelope.error.message).toContain(expected[index]);
    }
    expect(spy).not.toHaveBeenCalled();
  });

  it('nullable：type:[string,null] 收显式 null；联合之外的类型仍拒', async () => {
    spy.mockClear();
    const pass = await callTool(server, 'stratix_test_matrix', { ...validBase(), nullableId: null });
    expect(pass.isError).toBeUndefined();
    expect(spy).toHaveBeenCalledTimes(1);

    const reject = failureEnvelope(
      await callTool(server, 'stratix_test_matrix', { ...validBase(), nullableId: 5 })
    );
    expect(reject.error.message).toContain('必须是字符串或null');
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('enum / 上下界 / 字符串码点长度 / 数组条数与条目', async () => {
    const cases: Array<{ args: Record<string, unknown>; expectMessage: string }> = [
      { args: { ...validBase(), pick: 'c' }, expectMessage: '只能是：a / b' },
      { args: { ...validBase(), boundedInt: 0 }, expectMessage: '不能小于 1' },
      { args: { ...validBase(), boundedInt: 11 }, expectMessage: '不能大于 10' },
      { args: { ...validBase(), requiredString: 'a' }, expectMessage: '长度不能少于 2 码点' },
      { args: { ...validBase(), requiredString: 'abcdef' }, expectMessage: '超过 5 码点上限' },
      { args: { ...validBase(), tags: ['a', 'b', 'c', 'd'] }, expectMessage: '超过 3 条上限' },
      { args: { ...validBase(), tags: ['ok', ''] }, expectMessage: 'tags[1]' },
    ];
    for (const { args, expectMessage } of cases) {
      const envelope = failureEnvelope(await callTool(server, 'stratix_test_matrix', args));
      expect(envelope.error.message).toContain(expectMessage);
    }
    expect(spy).not.toHaveBeenCalled();
  });

  it('pattern 形状门：schema 声明了 pattern 就执行，形状不合拒收、形状合放行（task_1798504449100_56 · S8）', async () => {
    // 形状不合 ⇒ invalid_arguments，文案点名参数与 pattern。
    const rejected = failureEnvelope(
      await callTool(server, 'stratix_test_matrix', { ...validBase(), shapedString: 'no-colon' })
    );
    expect(rejected.error.code).toBe('invalid_arguments');
    expect(rejected.error.message).toContain('shapedString');
    expect(rejected.error.message).toContain('pattern');
    expect(spy).not.toHaveBeenCalled();

    // 形状合 ⇒ 过门（handler 收到的是方言转译后的内部键 shaped_string）。
    const passed = await callTool(server, 'stratix_test_matrix', {
      ...validBase(),
      shapedString: 'lang:ts',
    });
    expect(passed.isError).toBeUndefined();
    expect(spy).toHaveBeenCalledWith(
      expect.objectContaining({ shaped_string: 'lang:ts' }),
      expect.anything(),
    );
  });

  it('enum 含 null 才收 null：门对 null 与其它取值一视同仁（与客户端侧校验器同口径）', async () => {
    // enum 写了 null ⇒ 显式 null 过门（与不传这个键是两回事：不传是缺席，传 null 是一个取值）。
    const pass = await callTool(server, 'stratix_test_matrix', { ...validBase(), nullablePick: null });
    expect(pass.isError).toBeUndefined();
    // 门放行后，方言层把驼峰键转译回内部口径 ⇒ handler 收到的是 nullable_pick。
    expect(spy).toHaveBeenCalledWith(expect.objectContaining({ nullable_pick: null }), expect.anything());

    // enum 没写 null ⇒ 即使 type 允许 null 也拒；文案列的是 enum 里的取值（不含 null）。
    const rejected = failureEnvelope(
      await callTool(server, 'stratix_test_matrix', { ...validBase(), nullableStrict: null })
    );
    expect(rejected.error.code).toBe('invalid_arguments');
    expect(rejected.error.message).toContain('nullableStrict 只能是：x / y');
    // enum 里的 null 在文案里写成 null（不是空串）。
    const outside = failureEnvelope(await callTool(server, 'stratix_test_matrix', { ...validBase(), nullablePick: 'c' }));
    expect(outside.error.message).toContain('只能是：a / b / null');
    // 联合之外的类型照旧由 type 判拒。
    const typed = failureEnvelope(await callTool(server, 'stratix_test_matrix', { ...validBase(), nullablePick: 5 }));
    expect(typed.error.message).toContain('必须是字符串');
  });

  it('嵌套封闭对象递归：children 式嵌套的未知字段 / required / 类型都在门内拒掉', async () => {
    const nestedUnknown = failureEnvelope(
      await callTool(server, 'stratix_test_matrix', { ...validBase(), nested: { inner: 'x', extra: 1 } })
    );
    expect(nestedUnknown.error.message).toContain('nested.extra');
    expect(nestedUnknown.error.message).toContain('不是已知字段');

    const nestedMissing = failureEnvelope(
      await callTool(server, 'stratix_test_matrix', { ...validBase(), nested: {} })
    );
    expect(nestedMissing.error.message).toContain('nested.inner');
    expect(nestedMissing.error.message).toContain('缺失');

    const nestedType = failureEnvelope(
      await callTool(server, 'stratix_test_matrix', { ...validBase(), nested: ['x'] })
    );
    expect(nestedType.error.message).toContain('nested 必须是对象');
    expect(spy).not.toHaveBeenCalled();
  });

  it('additionalProperties:true 的显式自由对象不误伤（Atlas 自由 input 合同）', async () => {
    const pass = await callTool(server, 'stratix_test_matrix', {
      ...validBase(),
      freeForm: { anything: [1, 2, 3], deep: { unknown_key: null }, __weird__: true },
    });
    expect(pass.isError).toBeUndefined();
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('码点长度语义：星形区字符按码点数（与 handler 的 countCodePoints 同一把尺）', async () => {
    // '𠮷' 是星形区字符（1 码点 / 2 UTF-16 code unit）：3 个 = 3 码点（≤5 合法）但 6 个 UTF-16 单位
    //（>5 越界）—— spy 被调用即证明长度按码点算，与 handler 侧口径一致。
    const pass = await callTool(server, 'stratix_test_matrix', {
      ...validBase(),
      requiredString: '𠮷𠮷𠮷',
    });
    expect(pass.isError).toBeUndefined();
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('经 registry 直接调包装 handler：undefined 值视为缺失（不是类型错）', async () => {
    const registry = buildToolRegistry([MATRIX_TOOL]);
    const guarded = registry.getTool('stratix_test_matrix');
    expect(guarded).toBeDefined();
    await expect(
      guarded!.handler({ requiredString: undefined, nested: { inner: 'x' } }, emptyHost())
    ).rejects.toMatchObject({
      code: 'invalid_arguments',
      message: expect.stringContaining('requiredString'),
    });
  });
});

describe('统一运行期 schema 门 · Atlas 自由 input 与有界深度', () => {
  it('Atlas joint_debug_start：input 自由对象带任意字段照常过门（公开合同不误伤）', async () => {
    const spy = okSpy();
    const server = createMcpServer({
      host: emptyHost(),
      registry: buildToolRegistry([
        { ...atlasJointDebugStartTool, handler: spy as unknown as ToolSpec['handler'] },
      ]),
    });
    const result = await callTool(server, 'stratix_atlas_joint_debug_start', {
      input: { projects: ['p1'], roles: { lead: 'r1' }, whatever: { nested: true } },
      driver: 'driver_gate',
    });
    expect(result.isError).toBeUndefined();
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('递归深度有界：超过 MAX_VALIDATION_DEPTH 的嵌套拒绝，不递归到爆栈', () => {
    const deepNode = (depth: number): JsonSchemaProperty => {
      let node: JsonSchemaProperty = { type: 'string' };
      for (let i = 0; i < depth; i += 1) {
        node = {
          type: 'object',
          properties: { down: node },
          required: ['down'],
          additionalProperties: false,
        };
      }
      return node;
    };
    const deepValue = (levels: number): unknown => {
      let value: unknown = 'leaf';
      for (let i = 0; i < levels; i += 1) value = { down: value };
      return value;
    };

    // 界内（8 层对象嵌套，叶在深度 8）：正常通过。
    expect(
      validateAgainstSchema(deepValue(MAX_VALIDATION_DEPTH), deepNode(MAX_VALIDATION_DEPTH), 'arguments', 0)
    ).toBeNull();
    // 界外：拒绝并说明有界（不抛栈溢出）。
    const over = validateAgainstSchema(
      deepValue(MAX_VALIDATION_DEPTH + 2),
      deepNode(MAX_VALIDATION_DEPTH + 2),
      'arguments',
      0
    );
    expect(over).not.toBeNull();
    expect(over?.message).toContain('嵌套超过有界校验深度');
  });
});

describe('统一运行期 schema 门 · 非 object arguments 归一', () => {
  it('arguments 传标量：server 归一为 {} 后走 schema 门（required 缺失拒收，不是崩溃）', async () => {
    const server = createDefaultMcpServer(emptyHost());
    const result = await callTool(server, 'stratix_task_assign', 'not-an-object');
    const envelope = failureEnvelope(result);
    expect(envelope.error.code).toBe('invalid_arguments');
    expect(envelope.error.message).toContain('缺失');
  });

  it('合法信封原样透传：门不改变成功路径的形状', async () => {
    const spy = okSpy();
    const server = createMcpServer({
      host: emptyHost(),
      registry: buildToolRegistry([{ ...worldSnapshotTool, handler: spy as unknown as ToolSpec['handler'] }]),
    });
    const result = await callTool(server, 'stratix_world_snapshot', { filters: { domains: ['missions'] } });
    expect(result.isError).toBeUndefined();
    const envelope = result.structuredContent as McpSuccessEnvelope<unknown>;
    expect(envelope.ok).toBe(true);
    expect(spy).toHaveBeenCalledTimes(1);
    // spy 收到的就是调用方原参数（门不修改 arguments、不注入 default）。
    expect(spy).toHaveBeenCalledWith({ filters: { domains: ['missions'] } }, expect.anything());
  });
});

/**
 * 文件职责：**MCP 入参拼写归一层**的守卫用例 —— 钉住三方一致：
 *   ① schema 广播键（tools/list 广播出去的那份驼峰 schema）
 *   ⇄ ② 归一后实现收键（下划线拼写归一成驼峰后，工具实现读到的是它自己那一套键）
 *   ⇄ ③ scripts/stratix-dispatch.py 实发键（脚本层既成事实：snake_case 发明现状，脚本一个字不动）
 *
 * 事故背景（2026-12-18 部署 859ae7b2 之后派单链阻断）：对外广播的 schema 由契约包的 TS 类型驱动、
 *   键名是驼峰（`missionId` / `timeoutMs`），而派单脚本实发的是下划线拼写（`mission_id` /
 *   `timeout_ms` / `workspace.base_ref`）—— `additionalProperties:false` 的运行期 schema 门照旧拒收
 *   下划线拼写 ⇒ 派单请求被 invalid_arguments 拒在受理之前（"参数 mission_id 不是已知字段"）。
 *   本层的解法：**广播面不变（仍只驼峰）、解析面双拼写都收**，在协议边界归一。
 *
 * 三件代表工具（SPEC 指定）：stratix_mission_status（mission_id / missionId）、
 *   stratix_task_assign（allowedPaths / allowed_paths 双写）、
 *   stratix_unmerged_deliveries（excludedTaskIds / excluded_task_ids）。
 *
 * 禁止事项：
 *   1. 不改 scripts/stratix-dispatch.py —— 本用例只**读**它（钉住它实发的键）；
 *   2. 不抄一份键名清单当白名单 —— 键表必须来自注册表（tools/list 的同一份来源）；
 *   3. 不用桩替身冒充 dispatch 脚本 —— 实发键要从脚本真跑一遍取（照抄就会漂）。
 */

import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

import type { TaskResultEnvelope, TaskResultListFilter, TaskResultService } from '../../../app/services/task-result';
import { createStore } from '../../../core/store';
import type { CharacterTask, MissionView } from '../../../core/types';
import { normalizeArgumentSpelling, toSnakeCaseKey } from '../arg-spelling';
import { buildToolRegistry } from '../registry';
import { createMcpServer, DEFAULT_MCP_TOOLS } from '../server';
import type { JsonSchemaProperty, McpHost, ToolCallResult } from '../types';

const REPO_ROOT = path.resolve(__dirname, '../../../..');
const DISPATCH_SCRIPT = path.join(REPO_ROOT, 'scripts', 'stratix-dispatch.py');

const registry = buildToolRegistry(DEFAULT_MCP_TOOLS);

/** 一件工具的广播 schema（tools/list 广播出去的那一份）。 */
function broadcastSchema(name: string): JsonSchemaProperty {
  const spec = registry.getTool(name);
  if (!spec) throw new Error(`工具不存在：${name}`);
  return spec.inputSchema as JsonSchemaProperty;
}

/**
 * 一件工具在协议面**接受的**键（广播的驼峰键 + 它们的下划线别名；逐层递归）。
 *
 * why 要带路径：嵌套对象（`workspace.base_ref`）与顶层键走的是同一套规则，
 *   但键名本身不带层（`base_ref` 与别处的 `base_ref` 不是一回事）—— 路径才是完整的事实。
 */
function acceptedKeys(schema: JsonSchemaProperty, prefix = ''): Set<string> {
  const keys = new Set<string>();
  for (const [key, child] of Object.entries(schema.properties ?? {})) {
    const at = prefix ? `${prefix}.${key}` : key;
    keys.add(at);
    const snake = toSnakeCaseKey(key);
    if (snake !== key) keys.add(prefix ? `${prefix}.${snake}` : snake);
    if (child) for (const nested of acceptedKeys(child, at)) keys.add(nested);
  }
  return keys;
}

/** 调用方实发参数 → 键路径清单（逐层展开；数组按元素展开）。 */
function argPaths(args: Readonly<Record<string, unknown>>, prefix = ''): string[] {
  const paths: string[] = [];
  for (const [key, value] of Object.entries(args)) {
    const at = prefix ? `${prefix}.${key}` : key;
    paths.push(at);
    if (Array.isArray(value)) {
      for (const item of value) {
        if (item && typeof item === 'object' && !Array.isArray(item)) {
          paths.push(...argPaths(item as Readonly<Record<string, unknown>>, at));
        }
      }
      continue;
    }
    if (value && typeof value === 'object') {
      paths.push(...argPaths(value as Readonly<Record<string, unknown>>, at));
    }
  }
  return paths;
}

/** 派单脚本实发的调用（tool + args）。 */
interface DispatchCall {
  readonly tool: string;
  readonly args: Record<string, unknown>;
}

/**
 * 真跑一遍派单脚本，取它实发的 MCP 调用（工具名 + 入参）。
 *
 * why 真跑而不抄：脚本层的键名就是本用例要钉的那份事实 —— 抄一份就变成"用断言验证断言"，
 *   脚本改了键而用例不改，用例照样绿（钉不住任何东西）。
 * why 桩 `call`：本用例要的是**请求形状**，不是真派单（真派单要起服务、真建单 —— 副作用面太大）。
 */
function dispatchCalls(): readonly DispatchCall[] {
  const promptFile = path.join(
    fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-arg-spelling-')),
    'prompt.md',
  );
  fs.writeFileSync(promptFile, '派单合同用例\n', 'utf8');
  const harness = [
    'import importlib.util, json, sys',
    `spec = importlib.util.spec_from_file_location("stratix_dispatch", ${JSON.stringify(DISPATCH_SCRIPT)})`,
    'dispatch = importlib.util.module_from_spec(spec)',
    'spec.loader.exec_module(dispatch)',
    'dispatch.discover = lambda: "local://mcp"',
    'calls = []',
    'class _Stop(Exception):',
    '    pass',
    'def fake_call(base, tool, args, timeout=90):',
    '    calls.append({"tool": tool, "args": args})',
    '    if tool == "stratix_mission_status":',
    '        return {"mission": {"id": "mission_test", "brief": {"deliverables": []}}}',
    '    if tool == "stratix_task_assign":',
    '        raise _Stop()',
    '    return {}',
    'dispatch.call = fake_call',
    'try:',
    '    dispatch.main(sys.argv[1:])',
    'except _Stop:',
    '    pass',
    'print("CALLS=" + json.dumps(calls, ensure_ascii=False))',
  ].join('\n');
  const argv = [
    'assign',
    '--instance', 'wsp_test',
    '--character', 'character_test',
    '--prompt-file', promptFile,
    '--allowed-path', 'src/app',
    '--verification-command', 'npm run typecheck',
    '--mission-id', 'mission_test',
    '--idempotency-key', 'idem_test',
    '--title', '契约用例',
    '--timeout-ms', '1800000',
    '--idle-timeout-ms', '180000',
    '--max-output-events', '100',
    '--allow-empty-delivery',
    '--allow-contract-mismatch',
  ];
  try {
    const result = spawnSync('python3', ['-c', harness, ...argv], {
      encoding: 'utf8',
      env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' },
    });
    const line = (result.stdout ?? '').split('\n').find((item) => item.startsWith('CALLS='));
    if (!line) {
      throw new Error(`派单脚本没跑出调用清单（退出码 ${result.status}）：${result.stderr}`);
    }
    return JSON.parse(line.slice('CALLS='.length)) as DispatchCall[];
  } finally {
    fs.rmSync(path.dirname(promptFile), { recursive: true, force: true });
  }
}

/** 一条编组任务（最小形状）。 */
function mission(id: string, patch: Partial<MissionView> = {}): MissionView {
  return {
    id,
    title: `任务 ${id}`,
    phase: 'running',
    unitIds: [],
    createdAt: 100,
    instanceId: 'project-a',
    ...patch,
  };
}

/** 一条已完成任务的交付信封（最小形状）。 */
function delivered(id: string): TaskResultEnvelope {
  return {
    taskId: id,
    characterId: 'character-a',
    instanceId: 'project-a',
    driver: null,
    status: 'completed',
    failureCode: null,
    workspace: {
      path: `/tmp/ws/${id}`,
      branch: `stratix/${id}`,
      baseCommit: `base-${id}`,
      headCommit: `head-${id}`,
      wipCommit: null,
    },
    changes: { files: [], untracked: [] },
    verification: { command: null, exitCode: null, passed: null, failed: null, skipped: null, logPath: null },
    artifacts: { reportPath: null, rescueDir: null, diffPath: null, sessionLogPath: null },
    dependsOn: [],
    blockedBy: null,
    segments: [],
    createdAt: 100,
    startedAt: 1000,
    endedAt: 1_700_000_000_000,
    timing: { queuedAt: 0, startedAt: 0, completedAt: 1_700_000_000_000, durationMs: 0 },
    goalTitle: `修门槛（${id}）`,
  } as TaskResultEnvelope;
}

/** 未并回交付清单用的宿主（任务结果读口 + 血统探针）。 */
function deliveriesHost(ids: readonly string[]): McpHost {
  const store = createStore({ activeInstanceId: 'project-a' });
  const results = ids.map((id) => delivered(id));
  const taskResults: TaskResultService = {
    get: async (taskId: string) => results.find((item) => item.taskId === taskId) ?? null,
    list: async (filter: TaskResultListFilter) => ({
      tasks: filter.view === 'done' ? results : [],
      nextCursor: null,
    }),
    wait: async () => null,
  } as unknown as TaskResultService;
  return {
    getWorldState: () => store.getState(),
    dispatchCommand: () => undefined,
    taskResults,
    deliveryLineage: (head: string, base: string) => {
      const key = `${head}→${base}`;
      if (key.endsWith('→base-task-a')) return false;
      if (key.endsWith('→base-task-b')) return false;
      throw new Error(`git not available for ${key}`);
    },
  } as unknown as McpHost;
}

describe('拼写归一层（纯函数）', () => {
  it('toSnakeCaseKey：驼峰 → 下划线；无大写字母的键原样返回', () => {
    expect(toSnakeCaseKey('missionId')).toBe('mission_id');
    expect(toSnakeCaseKey('idleTimeoutMs')).toBe('idle_timeout_ms');
    expect(toSnakeCaseKey('maxOutputEvents')).toBe('max_output_events');
    expect(toSnakeCaseKey('allowedPaths')).toBe('allowed_paths');
    expect(toSnakeCaseKey('excludedTaskIds')).toBe('excluded_task_ids');
    expect(toSnakeCaseKey('baseRef')).toBe('base_ref');
    expect(toSnakeCaseKey('prompt')).toBe('prompt');
    expect(toSnakeCaseKey('mission_id')).toBe('mission_id');
  });

  it('下划线拼写归一成驼峰（别名表来自已声明的驼峰键，不是猜出来的）', () => {
    const schema = broadcastSchema('stratix_mission_status');
    const normalized = normalizeArgumentSpelling(schema, { mission_id: 'mission_x', limit: 5 });
    expect(normalized.args).toEqual({ missionId: 'mission_x', limit: 5 });
    expect(normalized.aliases).toEqual([
      { from: 'mission_id', to: 'missionId', path: 'mission_id' },
    ]);
    expect(normalized.conflicts).toEqual([]);
  });

  it('嵌套对象与数组元素逐层归一', () => {
    const schema = broadcastSchema('stratix_task_assign');
    const normalized = normalizeArgumentSpelling(schema, {
      workspace: { base_ref: 'origin/master', retain: true },
      allowed_paths: ['src/app'],
    });
    expect(normalized.args).toEqual({
      workspace: { baseRef: 'origin/master', retain: true },
      allowedPaths: ['src/app'],
    });
    expect(normalized.aliases.map((item) => item.path)).toEqual(['workspace.base_ref', 'allowed_paths']);
  });

  it('两拼写同时出现：取驼峰那份，并记下冲突（不静默取舍）', () => {
    const schema = broadcastSchema('stratix_mission_status');
    const normalized = normalizeArgumentSpelling(schema, { missionId: 'camel', mission_id: 'snake' });
    expect(normalized.args).toEqual({ missionId: 'camel' });
    expect(normalized.conflicts).toEqual([
      { camel: 'missionId', snake: 'mission_id', path: 'missionId', chosen: 'camel' },
    ]);
  });

  it('表外的键原样透传（不猜键 —— 未知字段由 schema 门照旧拒收）', () => {
    const schema = broadcastSchema('stratix_mission_status');
    const normalized = normalizeArgumentSpelling(schema, { mission_ids: 'typo', foo: 1 });
    expect(normalized.args).toEqual({ mission_ids: 'typo', foo: 1 });
    expect(normalized.aliases).toEqual([]);
    expect(normalized.conflicts).toEqual([]);
  });

  it('没有改写发生时不产生新对象（每次调用都拷贝一遍参数是白交的学费）', () => {
    const schema = broadcastSchema('stratix_mission_status');
    const args = { missionId: 'mission_x' };
    expect(normalizeArgumentSpelling(schema, args).args).toBe(args);
  });
});

describe('代表向量：三件工具的广播键 ⇄ 归一后收键', () => {
  const VECTORS = [
    { tool: 'stratix_mission_status', camel: 'missionId', snake: 'mission_id' },
    { tool: 'stratix_task_assign', camel: 'allowedPaths', snake: 'allowed_paths' },
    { tool: 'stratix_unmerged_deliveries', camel: 'excludedTaskIds', snake: 'excluded_task_ids' },
  ] as const;

  it.each(VECTORS)('$tool：广播面只有 $camel，两种拼写都收', ({ tool, camel, snake }) => {
    const spec = registry.getTool(tool)!;
    const broadcast = Object.keys(spec.inputSchema.properties ?? {});
    // ① 广播面：只有驼峰那一种拼写（下划线拼写一个都不许剩）。
    expect(broadcast).toContain(camel);
    expect(broadcast).not.toContain(snake);
    // ② 归一后：两种拼写归一到同一个驼峰键。
    const schema = spec.inputSchema as JsonSchemaProperty;
    expect(Object.keys(normalizeArgumentSpelling(schema, { [snake]: ['x'] }).args)).toEqual([camel]);
    expect(Object.keys(normalizeArgumentSpelling(schema, { [camel]: ['x'] }).args)).toEqual([camel]);
  });

  it('下划线拼写过的 schema 门（真门，不是纯函数）：进得来', async () => {
    const spec = registry.getTool('stratix_mission_status')!;
    const store = createStore({ activeInstanceId: 'project-a', missions: [mission('mission_x')] });
    const host = { getWorldState: () => store.getState() } as unknown as McpHost;
    const result = await spec.handler({ mission_id: 'mission_x' }, host);
    const envelope = result.structuredContent as { ok: boolean; data: { mission?: { id: string } } };
    expect(envelope.ok).toBe(true);
    // 归一 → 方言转回内部键 → 实现真的读到了那一条编组任务（不是"门放行了但值丢了"）。
    expect(envelope.data.mission?.id).toBe('mission_x');
  });

  it('下划线拼写真的落到了实现手里（处置过滤按 excluded_task_ids 生效）', async () => {
    const spec = registry.getTool('stratix_unmerged_deliveries')!;
    const host = deliveriesHost(['task-a', 'task-b']);
    // 副本口径补记（@since task_1798717413810_4 · R3）：未并回交付的读面**缺省副本是沙盒**
    //   （不随界面当前所在副本变），而本夹具的交付信封带 instanceId=project-a ⇒ 显式钉到同一本副本上。
    const result = await spec.handler({ excluded_task_ids: ['task-a'], instance_id: 'project-a' }, host);
    const envelope = result.structuredContent as {
      ok: boolean;
      data: { items: Array<{ task_id: string }>; excluded_count: number };
    };
    expect(envelope.ok).toBe(true);
    expect(envelope.data.items.map((item) => item.task_id)).toEqual(['task-b']);
    expect(envelope.data.excluded_count).toBe(1);
  });

  it('两拼写同时给：取驼峰那份，并在回执里点名（不静默取舍）', async () => {
    const spec = registry.getTool('stratix_mission_status')!;
    const store = createStore({ activeInstanceId: 'project-a', missions: [mission('mission_camel')] });
    const host = { getWorldState: () => store.getState() } as unknown as McpHost;
    const result = await spec.handler({ missionId: 'mission_camel', mission_id: 'mission_snake' }, host);
    const envelope = result.structuredContent as {
      ok: boolean;
      data: {
        mission?: { id: string };
        argument_spelling?: {
          status: string;
          conflicts: Array<{ camel: string; snake: string; chosen: string }>;
        };
      };
    };
    expect(envelope.ok).toBe(true);
    // 取驼峰那份（与广播 schema 同一口径）。
    expect(envelope.data.mission?.id).toBe('mission_camel');
    // 且留痕：调用方看得见自己给了两种拼写、哪一份被采用。
    expect(envelope.data.argument_spelling?.status).toBe('resolved');
    expect(envelope.data.argument_spelling?.conflicts).toEqual([
      { camel: 'missionId', snake: 'mission_id', path: 'missionId', chosen: 'camel' },
    ]);
  });
});

describe('三方一致守卫：scripts/stratix-dispatch.py 实发键', () => {
  const calls = dispatchCalls();

  it('脚本实发了这两笔调用（钉住事实：派单链要过 mission_status 与 task_assign 两道）', () => {
    expect(calls.map((item) => item.tool)).toEqual([
      'stratix_mission_status',
      'stratix_driver_claim',
      'stratix_task_assign',
    ]);
  });

  it('脚本实发的每个键都在广播 schema 或它的下划线别名里（缺一个就是一次拒派）', () => {
    const offenders: string[] = [];
    for (const call of calls) {
      // 逐笔检查，不漏任何一笔：脚本实发的三笔调用都在派单链上，
      //   漏检的那笔同样会在受理前被拒（键对不上 = 一次拒派）。
      const spec = registry.getTool(call.tool);
      if (!spec) {
        offenders.push(`${call.tool}：工具不存在`);
        continue;
      }
      const accepted = acceptedKeys(spec.inputSchema as JsonSchemaProperty);
      for (const at of argPaths(call.args)) {
        if (!accepted.has(at)) offenders.push(`${call.tool}：${at}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it('脚本实发键逐个列出（下划线拼写的那几个正是事故现场）', () => {
    const status = calls.find((item) => item.tool === 'stratix_mission_status')!;
    expect(Object.keys(status.args)).toEqual(['mission_id']);
    const assign = calls.find((item) => item.tool === 'stratix_task_assign')!;
    expect(Object.keys(assign.args).sort()).toEqual([
      'allowContractMismatch',
      'allowEmptyDelivery',
      'allowedPaths',
      'character',
      'driver',
      'forbiddenPaths',
      'idempotencyKey',
      'idle_timeout_ms',
      'max_output_events',
      'mission_id',
      'origin',
      'prompt',
      'timeout_ms',
      'title',
      'verificationCommands',
      'workspace',
    ]);
    // 嵌套那层也是下划线拼写（事故当天就是它被 schema 门拒的）。
    // task_1797610162708_9：脚本缺省**不物化** retain ⇒ 嵌套层只有 base_ref
    //   （显式 --no-retain 时才会多一个 retain: false）。
    expect(Object.keys(assign.args.workspace as Record<string, unknown>).sort()).toEqual([
      'base_ref',
    ]);
  });
});

describe('协议层端到端：派单脚本实发的那份请求形状', () => {
  it('脚本实发的 mission_status 请求（下划线 mission_id）经真 MCP server 打得通', async () => {
    // 这一发就是事故现场：脚本实发 {"mission_id": ...}，当天被 schema 门拒成
    //   invalid_arguments（"参数 mission_id 不是已知字段"）⇒ 派单链在读 brief 这一步就断了。
    const calls = dispatchCalls();
    const status = calls.find((item) => item.tool === 'stratix_mission_status');
    expect(status).toBeDefined();
    expect(status!.args).toEqual({ mission_id: 'mission_test' });

    const store = createStore({
      activeInstanceId: 'project-a',
      missions: [mission('mission_test')],
    });
    const host = { getWorldState: () => store.getState() } as unknown as McpHost;
    const server = createMcpServer({ host });
    const response = (await server.handlePayload({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'stratix_mission_status', arguments: status!.args },
    })) as { result: ToolCallResult };
    const envelope = response.result.structuredContent as {
      ok: boolean;
      data: { mission?: { id: string } };
      error?: { code: string; message: string };
    };
    expect(envelope.ok).toBe(true);
    expect(envelope.error).toBeUndefined();
    expect(envelope.data.mission?.id).toBe('mission_test');
  });
});

describe('归一层的边界不变量', () => {  it('任何工具的广播 schema 里都不同时出现某驼峰键与它的下划线写法（撞名会让归一表歧义）', () => {
    const offenders: string[] = [];
    const visit = (schema: JsonSchemaProperty | undefined, at: string): void => {
      if (!schema) return;
      const declared = new Set(Object.keys(schema.properties ?? {}));
      for (const key of declared) {
        const snake = toSnakeCaseKey(key);
        if (snake !== key && declared.has(snake)) offenders.push(`${at}：${key} 与 ${snake}`);
      }
      for (const child of Object.values(schema.properties ?? {})) visit(child, at);
      visit(schema.items, at);
    };
    for (const spec of registry.listTools()) visit(spec.inputSchema as JsonSchemaProperty, spec.name);
    expect(offenders).toEqual([]);
  });

  it('广播面仍然只有驼峰一种拼写（下划线拼写一个都不许剩）', () => {
    const offenders: string[] = [];
    const visit = (schema: JsonSchemaProperty | undefined, at: string): void => {
      if (!schema) return;
      for (const key of Object.keys(schema.properties ?? {})) {
        if (key.includes('_')) offenders.push(`${at}：${key}`);
      }
      for (const child of Object.values(schema.properties ?? {})) visit(child, at);
      visit(schema.items, at);
    };
    for (const spec of registry.listTools()) visit(spec.inputSchema as JsonSchemaProperty, spec.name);
    expect(offenders).toEqual([]);
  });
});

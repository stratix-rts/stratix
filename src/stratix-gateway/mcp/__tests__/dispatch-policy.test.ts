/**
 * 文件职责：`stratix_dispatch_policy_get` / `stratix_dispatch_policy_set` 的单测 —— 端口未接时如实报错、
 *   读回执带来源、不带 confirm 只预览、带 confirm 落盘并记审计、策略内容不合规报 dispatch_policy_invalid、
 *   入参形状不对在门口挡回（零副作用）；
 *   活跃 driver 判定（SAC FIX2 · A2-2）—— 项目不由当前端点的 driver 驱动时，读 / 预览 / 落盘一律 driver_not_active，
 *   且不落任何文件；接管之后放行，审计行的 actor 就是过鉴权的那个身份。
 * 输入：真 MCP server（createMcpServer）+ 真调度策略服务（临时目录）+ 生产装配的 host（createCoreMcpHost）。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 不直接调 handler —— 走完整协议路径（schema 门 + 信封 + isError）；
 *   2. 不打桩落盘 —— 「预览不落盘 / confirm 才落盘」只有真文件验得住；
 *   3. 不断言"没抛" —— 每类失败都要断言信封里的 error.code。
 */

import fs from 'fs';
import os from 'os';
import path from 'path';

import {
  DISPATCH_POLICY_AUDIT_FILE_NAME,
  DISPATCH_POLICY_FILE_NAME,
  createDispatchPolicyService,
  type DispatchPolicyAuditEntry,
  type DispatchPolicyService,
} from '../../../app/services/dispatch-policy-service';
import { createTaskDriverService, type TaskDriverService } from '../../../app/services/task-driver';
import { defaultPolicy } from '../../../core/dispatch-policy';
import { createStore } from '../../../core/store';
import { DEFAULT_INSTANCE_ID } from '../../../core/types';
import { createCoreMcpHost } from '../context';
import { MCP_ERROR_CATALOG } from '../envelope';
import { DEFAULT_MCP_TOOLS, createMcpServer } from '../server';
import type { McpHost, ToolCallResult } from '../types';

const GET = 'stratix_dispatch_policy_get';
const SET = 'stratix_dispatch_policy_set';
/** 固定时刻：2026-12-10T01:02:03Z。 */
const AT = Date.UTC(2026, 11, 10, 1, 2, 3);
const REASON = 'MiniMax 额度恢复了，多用它';

type Policy = Record<string, unknown>;

interface Envelope {
  readonly ok: boolean;
  readonly data?: Record<string, unknown>;
  readonly error?: {
    readonly code: string;
    readonly message: string;
    readonly retryable: boolean;
    readonly hint: string;
  };
}

/** 两个池的策略（设计 §6 的形态，缩成两池）。 */
function policyWithPools(): Policy {
  return {
    ...defaultPolicy(),
    pools: {
      local: { modelFamilies: ['qwen'], concurrency: 2 },
      glm: { modelFamilies: ['glm'], concurrency: 1 },
    },
    priority: { default: ['local', 'glm'], byKind: { review: ['glm', 'local'] } },
    balance: 'weighted',
    weights: { local: 3, glm: 1 },
  };
}

let dataDir: string;
let policyPath: string;
let auditPath: string;
const clock = { value: AT };

function makeService(): DispatchPolicyService {
  return createDispatchPolicyService({ dataDir, now: () => clock.value, warn: () => undefined });
}

/** 生产装配的 host：给了服务就挂 dispatchPolicy 端口，没给就不挂这个键（与 gateway 组合根同一口径）。 */
function makeHost(options: { readonly service?: DispatchPolicyService; readonly defaultDriver?: string } = {}): McpHost {
  return createCoreMcpHost({
    store: createStore(),
    dispatch: () => undefined,
    defaultDriver: options.defaultDriver,
    ...(options.service ? { dispatchPolicy: options.service } : {}),
  });
}

async function call(host: McpHost, name: string, args: Record<string, unknown>): Promise<ToolCallResult> {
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

/** 读回审计账本：一行一条 JSON。 */
function readAudit(): DispatchPolicyAuditEntry[] {
  return fs.readFileSync(auditPath, 'utf8')
    .split('\n')
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as DispatchPolicyAuditEntry);
}

beforeEach(() => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-dispatch-policy-mcp-'));
  policyPath = path.join(dataDir, DISPATCH_POLICY_FILE_NAME);
  auditPath = path.join(dataDir, DISPATCH_POLICY_AUDIT_FILE_NAME);
  clock.value = AT;
});

afterEach(() => {
  fs.rmSync(dataDir, { recursive: true, force: true });
});

describe('MCP 工具面 · 调度策略', () => {
  it('两件工具紧跟 context 域之后相邻注册：先读后写，一读一写', () => {
    // SAC 批次集成（wave-a）：本切片之后还合入了别的切片追加在清单末尾的工具，「默认工具面末尾」不再成立；
    // 改为按名字定位 —— 仍然钉住「紧跟 context 域、两件相邻、先读后写」，位次本身由 registry.test.ts 钉。
    const names = DEFAULT_MCP_TOOLS.map((tool) => tool.name);
    const readIndex = names.indexOf(GET);
    expect(names.slice(readIndex - 1, readIndex + 2)).toEqual(['stratix_context_compact', GET, SET]);
    const [read, write] = DEFAULT_MCP_TOOLS.slice(readIndex, readIndex + 2);
    expect(read).toMatchObject({
      name: GET, domain: 'dispatch_policy', verb: 'get', order: 29.1, readOnly: true,
      errors: ['invalid_arguments', 'driver_not_active', 'internal_error'],
    });
    expect(write).toMatchObject({
      name: SET, domain: 'dispatch_policy', verb: 'set', order: 29.2, readOnly: false,
      // driver_not_active：SAC FIX2 · A2-2 补的活跃 driver 判定（与 stratix_task_assign 同一把尺），不是新错误码。
      errors: ['invalid_arguments', 'driver_not_active', 'dispatch_policy_invalid', 'internal_error'],
    });
  });

  it('生产装配：给了服务就挂 dispatchPolicy 端口，没给就不挂这个键', () => {
    const service = makeService();
    expect(makeHost({ service }).dispatchPolicy).toBe(service);
    const bare = makeHost();
    expect('dispatchPolicy' in bare).toBe(false);
    expect(bare.dispatchPolicy).toBeUndefined();
  });

  it('没接端口（stdio 等宿主）：两件工具都如实报 internal_error，不回默认策略充数', async () => {
    const host = makeHost();
    const cases: Array<[string, Record<string, unknown>]> = [
      [GET, {}],
      [SET, { policy: policyWithPools(), reason: REASON, confirm: true }],
    ];
    for (const [name, args] of cases) {
      const result = await call(host, name, args);
      expect(result.isError).toBe(true);
      const error = envelopeOf(result).error;
      expect(error?.code).toBe('internal_error');
      expect(error?.message).toContain('本进程没有调度策略服务');
      expect(error?.retryable).toBe(true);
      expect(error?.hint).toContain('/mcp');
    }
    expect(fs.readdirSync(dataDir)).toEqual([]);
  });

  it('get：还没有策略文件 ⇒ 缺省策略 + source=default；落盘后 ⇒ 文件里那份 + source=file', async () => {
    const host = makeHost({ service: makeService() });
    // compact 投影：null 字段整键丢掉 —— healthy 时 problem=null ⇒ 回执里没有 problem 键。
    expect(envelopeOf(await call(host, GET, {}))).toEqual({
      ok: true,
      data: { policy: defaultPolicy(), source: 'default', audit_file: DISPATCH_POLICY_AUDIT_FILE_NAME },
    });

    await call(host, SET, { policy: policyWithPools(), reason: REASON, confirm: true });
    const after = envelopeOf(await call(host, GET, {}));
    expect(after.data?.source).toBe('file');
    expect(after.data?.policy).toEqual(policyWithPools());
    expect(after.data).not.toHaveProperty('problem');
  });

  it('get：策略文件坏了 ⇒ 如实回 source=degraded 与原因，不装作是正常的缺省策略', async () => {
    fs.writeFileSync(policyPath, '{ 坏文件');
    const { data } = envelopeOf(await call(makeHost({ service: makeService() }), GET, {}));
    expect(data?.source).toBe('degraded');
    expect(data?.policy).toEqual(defaultPolicy());
    expect(String(data?.problem)).toContain('不是合法 JSON');
    expect(String(data?.problem)).toContain('已降级为默认策略');
  });

  it('set 不带 confirm：只回 diff，回执标 policy_preview，策略文件与审计账本都不出现', async () => {
    const host = makeHost({ service: makeService() });
    const result = await call(host, SET, { policy: policyWithPools(), reason: REASON });
    expect(result.isError).toBeUndefined();
    const { data } = envelopeOf(result);
    expect(data?.status).toBe('policy_preview');
    expect(data?.previous_source).toBe('default');
    expect(data).not.toHaveProperty('problem');
    expect((data?.diff as Array<{ readonly path: string }>).map((change) => change.path)).toEqual([
      'pools.glm', 'pools.local', 'priority.default', 'priority.byKind.review',
      'balance', 'weights.glm', 'weights.local',
    ]);
    // 预览回执里没有「已落盘」才有的字段（compact 投影下 null 的 problem 也没有）。
    expect(Object.keys(data ?? {}).sort()).toEqual(['diff', 'previous_source', 'status']);

    // 明写 confirm=false 与不写 confirm 是一回事。
    const explicit = envelopeOf(await call(host, SET, { policy: policyWithPools(), reason: REASON, confirm: false }));
    expect(explicit.data?.status).toBe('policy_preview');
    expect(fs.readdirSync(dataDir)).toEqual([]);
  });

  it('set 带 confirm：落盘并追加一行审计 { at, actor, reason, diff }，回执标 policy_applied', async () => {
    const host = makeHost({ service: makeService(), defaultDriver: 'ui-copilot' });
    const preview = envelopeOf(
      await call(host, SET, { policy: policyWithPools(), reason: REASON })
    ).data;
    clock.value += 1000;

    const result = await call(host, SET, { policy: policyWithPools(), reason: REASON, confirm: true });
    expect(result.isError).toBeUndefined();
    expect(envelopeOf(result).data).toEqual({
      status: 'policy_applied',
      diff: preview?.diff,
      previous_source: 'default',
      actor: 'ui-copilot',
      audit_file: DISPATCH_POLICY_AUDIT_FILE_NAME,
    });
    expect(JSON.parse(fs.readFileSync(policyPath, 'utf8'))).toEqual(policyWithPools());
    // 审计行里的 diff 就是预览回给副驾的那一份。
    expect(readAudit()).toEqual([{ at: AT + 1000, actor: 'ui-copilot', reason: REASON, diff: preview?.diff }]);
  });

  it('审计行里的 actor：端点没标来源时记公共端点的 external:mcp', async () => {
    await call(makeHost({ service: makeService() }), SET, { policy: policyWithPools(), reason: REASON, confirm: true });
    expect(readAudit()).toHaveLength(1);
    expect(readAudit()[0]).toMatchObject({ at: AT, actor: 'external:mcp', reason: REASON });
  });

  it('策略文件坏了：预览如实带 previous_source=degraded 与原因，且不修文件；confirm 落盘顺手修好', async () => {
    const host = makeHost({ service: makeService() });
    fs.writeFileSync(policyPath, '坏的');

    const preview = envelopeOf(await call(host, SET, { policy: policyWithPools(), reason: REASON })).data;
    expect(preview?.status).toBe('policy_preview');
    expect(preview?.previous_source).toBe('degraded');
    expect(String(preview?.problem)).toContain('不是合法 JSON');
    expect(fs.readFileSync(policyPath, 'utf8')).toBe('坏的');

    const applied = envelopeOf(
      await call(host, SET, { policy: policyWithPools(), reason: REASON, confirm: true })
    ).data;
    expect(applied?.status).toBe('policy_applied');
    expect(applied?.previous_source).toBe('degraded');
    expect(JSON.parse(fs.readFileSync(policyPath, 'utf8'))).toEqual(policyWithPools());
    expect(readAudit()[0].diff).toEqual(preview?.diff);
  });

  it('策略内容不合规：不带 confirm 与带 confirm 都报 dispatch_policy_invalid，文案逐字段，什么都没写', async () => {
    const host = makeHost({ service: makeService() });
    fs.writeFileSync(policyPath, JSON.stringify(policyWithPools()));
    const before = fs.readFileSync(policyPath);
    // 两处不同章节的毛病一次报全（都带字段路径）；pools 自身不合规时先只报 pools，那是 core 的口径。
    const bad: Policy = { ...policyWithPools(), claimGraceMs: -1, weights: { local: 3, gpt: 1 } };

    for (const extra of [{}, { confirm: true }]) {
      const result = await call(host, SET, { policy: bad, reason: REASON, ...extra });
      expect(result.isError).toBe(true);
      const { error } = envelopeOf(result);
      expect(error).toEqual({
        code: 'dispatch_policy_invalid',
        message: '调度策略不合法，没有落盘：claimGraceMs 必须是正数（收到 -1）；weights.gpt 引用了不存在的池「gpt」（现有池：glm / local）',
        retryable: false,
        hint: MCP_ERROR_CATALOG.dispatch_policy_invalid.hint,
      });
    }
    expect(fs.readFileSync(policyPath).equals(before)).toBe(true);
    expect(fs.existsSync(auditPath)).toBe(false);
  });

  it('入参不合格：一律 invalid_arguments，服务零调用（数据目录始终是空的）', async () => {
    const host = makeHost({ service: makeService() });
    const valid = { policy: policyWithPools(), reason: REASON };
    const cases: Array<[string, Record<string, unknown>]> = [
      [SET, { ...valid, confirm: 'true' }],          // confirm 不是布尔
      [SET, { ...valid, unexpected: 1 }],            // 未知字段
      [SET, { policy: policyWithPools() }],          // 缺 reason
      [SET, { ...valid, reason: '   ' }],            // reason 全是空白
      [SET, { ...valid, reason: '改'.repeat(501) }], // reason 超过 500 码点
      [SET, { policy: [], reason: REASON }],         // policy 不是对象
      [SET, { reason: REASON }],                     // 缺 policy
      [GET, { unexpected: true }],                   // 读工具同样不认未知字段
    ];
    for (const [name, args] of cases) {
      const result = await call(host, name, args);
      expect([JSON.stringify(args), result.isError]).toEqual([JSON.stringify(args), true]);
      expect(envelopeOf(result).error?.code).toBe('invalid_arguments');
    }
    expect(fs.readdirSync(dataDir)).toEqual([]);
  });

  // ---- SAC FIX2 · A2-2：活跃 driver 判定（与 stratix_task_assign 同一把尺） ----

  /** 别的 driver 接管了项目。 */
  const OTHER_DRIVER = 'external:other-agent';

  /** 带驱动者守门的 host：与 gateway 组合根同一口径 —— MCP 面与 core 任务域共用同一个 drivers 服务。 */
  function makeGuardedHost(options: { readonly defaultDriver: string; readonly activeDriver?: string }): {
    readonly host: McpHost;
    readonly drivers: TaskDriverService;
  } {
    const drivers = createTaskDriverService();
    if (options.activeDriver) drivers.claim(DEFAULT_INSTANCE_ID, options.activeDriver);
    return {
      drivers,
      host: createCoreMcpHost({
        store: createStore(),
        dispatch: () => undefined,
        drivers,
        defaultDriver: options.defaultDriver,
        dispatchPolicy: makeService(),
      }),
    };
  }

  it('A2-2 项目由别的 driver 驱动 ⇒ 读 / 预览 / 落盘一律 driver_not_active（不可重试），策略文件与审计账本都不出现', async () => {
    const { host, drivers } = makeGuardedHost({ defaultDriver: 'external:mcp', activeDriver: OTHER_DRIVER });
    const cases: Array<[string, Record<string, unknown>]> = [
      [GET, {}],
      [SET, { policy: policyWithPools(), reason: REASON }],
      [SET, { policy: policyWithPools(), reason: REASON, confirm: true }],
    ];
    for (const [name, args] of cases) {
      const result = await call(host, name, args);
      expect([name, result.isError]).toEqual([name, true]);
      expect(envelopeOf(result).error).toEqual({
        code: 'driver_not_active',
        message: `项目「${DEFAULT_INSTANCE_ID}」当前由 driver「${OTHER_DRIVER}」编排；driver「external:mcp」不是活跃驱动者，请先显式接管后再派单`,
        retryable: false,
        hint: `先用 stratix_driver_claim 为项目 ${DEFAULT_INSTANCE_ID} 显式接管 driver=external:mcp，或改用当前活跃 driver`,
      });
    }
    expect(fs.readdirSync(dataDir)).toEqual([]);
    // 拒绝是只读的先拒：不替调用方改驱动者注册表。
    expect(drivers.get(DEFAULT_INSTANCE_ID).driver).toBe(OTHER_DRIVER);
  });

  it('A2-2 没人接管过 ⇒ 项目的活跃 driver 是内置缺省 ui-copilot，公共端点 external:mcp 照样被拒（同 task_assign：不隐式接管）', async () => {
    const { host } = makeGuardedHost({ defaultDriver: 'external:mcp' });
    const { error } = envelopeOf(await call(host, SET, { policy: policyWithPools(), reason: REASON, confirm: true }));
    expect(error).toMatchObject({ code: 'driver_not_active', retryable: false });
    expect(error?.message).toContain('当前由 driver「ui-copilot」编排；driver「external:mcp」不是活跃驱动者');
    expect(fs.readdirSync(dataDir)).toEqual([]);
  });

  it('A2-2 内置副驾被降级时（项目由外部 agent 驱动）：ui-copilot 端点连读也被拒', async () => {
    const { host } = makeGuardedHost({ defaultDriver: 'ui-copilot', activeDriver: OTHER_DRIVER });
    const { error } = envelopeOf(await call(host, GET, {}));
    expect(error).toMatchObject({ code: 'driver_not_active', retryable: false });
    expect(error?.message).toContain('内置副驾已降级为只读观察与解释');
  });

  it('A2-2 接管之后放行：读得到、落盘并记审计，审计行的 actor 就是过鉴权的那个身份', async () => {
    const { host, drivers } = makeGuardedHost({ defaultDriver: 'external:mcp', activeDriver: OTHER_DRIVER });
    expect(envelopeOf(await call(host, GET, {})).error?.code).toBe('driver_not_active');
    expect(drivers.claim(DEFAULT_INSTANCE_ID, 'external:mcp').previousDriver).toBe(OTHER_DRIVER);

    expect(envelopeOf(await call(host, GET, {}))).toEqual({
      ok: true,
      data: { policy: defaultPolicy(), source: 'default', audit_file: DISPATCH_POLICY_AUDIT_FILE_NAME },
    });
    const applied = envelopeOf(await call(host, SET, { policy: policyWithPools(), reason: REASON, confirm: true }));
    expect(applied.error).toBeUndefined();
    expect(applied.data).toMatchObject({ status: 'policy_applied', actor: 'external:mcp' });
    expect(JSON.parse(fs.readFileSync(policyPath, 'utf8'))).toEqual(policyWithPools());
    expect(readAudit()).toMatchObject([{ at: AT, actor: 'external:mcp', reason: REASON }]);
  });

  it('A2-2 形状门在鉴权之前：入参不合格 + 未授权 ⇒ 仍是 invalid_arguments（两道门都零副作用）', async () => {
    const { host } = makeGuardedHost({ defaultDriver: 'external:mcp', activeDriver: OTHER_DRIVER });
    const result = await call(host, SET, { policy: [], reason: REASON, confirm: true });
    expect(envelopeOf(result).error?.code).toBe('invalid_arguments');
    expect(fs.readdirSync(dataDir)).toEqual([]);
  });
});

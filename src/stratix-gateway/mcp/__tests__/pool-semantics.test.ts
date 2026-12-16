/**
 * 文件职责：池语义与档位判定的跨切片单测（wave-a 评审收修 A2-3 / A2-4 / A2-6）——
 *   ① 池的唯一权威是调度策略 `pools` 的键名：A0 能力记录的 `pool` 只是「这个 worker 属于哪个池」的标注，
 *      写入时必须逐字命中策略里已有的池，对不上回 unknown_pool、不落盘；策略改了立即生效；
 *   ② 池名只有一种写法：策略里定义不出大写 / 下划线 / 数字开头的池（dispatch_policy_invalid，文案带池名规范）；
 *   ③ 档位判定只有一份实现：缺省 tierFloor 由 A0 的 `tierCovers` 生成，`stratix_dispatch_policy_get` 回出来的
 *      就是它，B05 匹配泵（core/dispatch/match.ts）按它判档位。
 * 输入：真 MCP server + 真调度策略服务（临时目录）+ 真能力登记表 + 生产装配的 host（createCoreMcpHost）。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 不打桩策略服务与登记表 —— 验的就是「策略文件里写了什么，画像就只认什么」；
 *   2. 不直接调 handler —— 走完整协议路径（schema 门 + 信封 + isError）；
 *   3. 不断言「没抛」—— 每类失败都断言信封里的 error.code。
 */

import fs from 'fs';
import path from 'path';

import { createDispatchPolicyService } from '../../../app/services/dispatch-policy-service';
import { createNodeCapabilityStore } from '../../../app/services/persistence/capability-store';
import { createNodeLabelStore } from '../../../app/services/persistence/label-store';
import {
  COMPETENCE_TIERS,
  parseCapabilityRecord,
  tierCovers,
  type CapabilityRecord,
  type CompetenceTier,
} from '../../../core/capability';
import {
  DEFAULT_TIER_FLOOR,
  DISPATCH_POLICY_DIFFICULTIES,
  defaultPolicy,
  type DispatchPolicy,
  type DispatchPolicyDifficulty,
} from '../../../core/dispatch-policy';
import {
  matchTaskWorker,
  prepareTaskPools,
  type DispatchPoolState,
  type DispatchWorker,
  type MatchContext,
} from '../../../core/dispatch/match';
import { createStore } from '../../../core/store';
import { createQueuedTask } from '../../../core/task';
import { PULL_TASK_UNASSIGNED_CHARACTER_ID, type CharacterTask } from '../../../core/types';

import { ATLAS_COPILOT_MCP_TOOL_NAMES, createAtlasCopilotMcpServer } from '../copilot';
import { createCoreMcpHost } from '../context';
import { createDefaultMcpServer, type McpServer } from '../server';
import type { McpHost, ToolCallResult } from '../types';

/** 临时根落在真正的系统 `/tmp`（同 label-ports.test.ts：TMPDIR 可能被指进别的 git 工作区）。 */
const SYSTEM_TMP_ROOT = '/tmp';
const POLICY_GET = 'stratix_dispatch_policy_get';
const POLICY_SET = 'stratix_dispatch_policy_set';
const PROFILE_SET = 'stratix_worker_profile_set';
const REASON = '给 MiniMax 单开一个池';

type Policy = Record<string, unknown>;

interface Envelope {
  readonly ok: boolean;
  readonly data?: Record<string, unknown>;
  readonly error?: {
    readonly code: string;
    readonly message: string;
    readonly retryable: boolean;
    readonly hint: string;
    readonly details?: Record<string, unknown>;
  };
}

/** 只有一个池的最小策略：其余字段都是缺省值（tierFloor 即 A2 的缺省表）。 */
function policyWith(pool: string): Policy {
  return {
    ...defaultPolicy(),
    pools: { [pool]: { modelFamilies: ['mini'], concurrency: 2 } },
    priority: { default: [pool], byKind: {} },
  };
}

let dataDir: string;
let logs: string[];

beforeEach(() => {
  dataDir = fs.mkdtempSync(path.join(SYSTEM_TMP_ROOT, 'stratix-pool-semantics-'));
  logs = [];
});

afterEach(() => {
  fs.rmSync(dataDir, { recursive: true, force: true });
});

/**
 * 与组合根同一套接线：真调度策略服务 + 真能力登记表 + 词表存储（画像工具的既有前置）+ 一份世界态
 * （公共端点与副驾端点共用同一个 host）。
 */
function makeHost(): McpHost {
  return createCoreMcpHost({
    store: createStore(),
    dispatchPolicy: createDispatchPolicyService({ dataDir, warn: (message) => logs.push(message) }),
    capabilityStore: createNodeCapabilityStore({ dataDir, logger: (line) => logs.push(line) }),
    labelStore: createNodeLabelStore({ dataDir, logger: (line) => logs.push(line) }),
  });
}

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

/** 把策略落盘（带 confirm）；不成就把回执抛出来，测试自己炸得清楚。 */
async function definePolicy(server: McpServer, policy: Policy): Promise<void> {
  const applied = await call(server, POLICY_SET, { policy, reason: REASON, confirm: true });
  if (applied.data?.status !== 'policy_applied') throw new Error(`夹具前置不成立：策略没落盘 ${JSON.stringify(applied.error)}`);
}

const readPools = (): Array<[string, string | undefined]> =>
  createNodeCapabilityStore({ dataDir, logger: (line) => logs.push(line) })
    .load()
    .records.map((record) => [record.key, record.pool]);

describe('池语义：池的唯一权威是调度策略里的 pools 键名（A2 策略 × A0 画像）', () => {
  it('没定义的池 ⇒ unknown_pool（带出那个池名）且登记表不落盘；策略里定义之后同一份 patch 才成功', async () => {
    const server = createDefaultMcpServer(makeHost());
    const patch = { key: 'openclaw+mini', patch: { pool: 'mini' } };

    const rejected = await call(server, PROFILE_SET, patch);
    expect(rejected.ok).toBe(false);
    expect(rejected.error?.code).toBe('unknown_pool');
    expect(rejected.error?.retryable).toBe(false);
    expect(rejected.error?.details).toEqual({ pool: 'mini' });
    // 文案说清楚去哪看、怎么改。
    expect(rejected.error?.message).toContain('「mini」');
    expect(rejected.error?.hint).toContain('stratix_dispatch_policy_get');
    expect(readPools()).toEqual([]);

    await definePolicy(server, policyWith('mini'));

    const accepted = await call(server, PROFILE_SET, patch);
    expect(accepted.ok).toBe(true);
    expect(readPools()).toEqual([['openclaw+mini', 'mini']]);

    // 策略里只有 mini：另一个池照样对不上。
    const other = await call(server, PROFILE_SET, { key: 'openclaw+strong', patch: { pool: 'strong' } });
    expect(other.error?.code).toBe('unknown_pool');
    expect(readPools()).toEqual([['openclaw+mini', 'mini']]);
  });

  it('池名只有一种写法：策略里定义不出大写 / 下划线 / 数字开头的池；画像写这些名字一律 unknown_pool', async () => {
    const server = createDefaultMcpServer(makeHost());
    for (const name of ['Mini', 'my_pool', '1pool']) {
      const result = await call(server, POLICY_SET, { policy: policyWith(name), reason: REASON, confirm: true });
      expect(result.error?.code).toBe('dispatch_policy_invalid');
      expect(result.error?.message).toContain(`pools.${name}「${name}」不是合法的名字（池名`);
    }
    // 不合规的池名没落盘：策略仍是缺省（没有任何池）。
    expect((await call(server, POLICY_GET, {})).data?.source).toBe('default');

    // 大写开头在画像这一侧更早就被形状预检挡下（invalid_arguments，A0 既有行为）；形状过得去、策略里定义不出来的是下划线。
    const upper = await call(server, PROFILE_SET, { key: 'openclaw+mini', patch: { pool: 'Mini' } });
    expect(upper.error?.code).toBe('invalid_arguments');
    const before = await call(server, PROFILE_SET, { key: 'openclaw+mini', patch: { pool: 'my_pool' } });
    expect(before.error?.code).toBe('unknown_pool');

    await definePolicy(server, policyWith('mini'));
    // 策略里有 mini 之后，my_pool 仍然不是它（逐字比）。
    const after = await call(server, PROFILE_SET, { key: 'openclaw+mini', patch: { pool: 'my_pool' } });
    expect(after.error?.code).toBe('unknown_pool');
    expect(readPools()).toEqual([]);
  });

  it('策略改了立即生效：池被移出策略后，新画像再标它 ⇒ unknown_pool；已标好的旧记录不被改写', async () => {
    const server = createDefaultMcpServer(makeHost());
    await definePolicy(server, policyWith('mini'));
    expect((await call(server, PROFILE_SET, { key: 'openclaw+mini', patch: { pool: 'mini' } })).ok).toBe(true);

    await definePolicy(server, policyWith('pro'));

    const gone = await call(server, PROFILE_SET, { key: 'openclaw+strong', patch: { pool: 'mini' } });
    expect(gone.error?.code).toBe('unknown_pool');
    expect(readPools()).toEqual([['openclaw+mini', 'mini']]);
    // 新池可用。
    expect((await call(server, PROFILE_SET, { key: 'openclaw+strong', patch: { pool: 'pro' } })).ok).toBe(true);
    expect(readPools()).toEqual([
      ['openclaw+mini', 'mini'],
      ['openclaw+strong', 'pro'],
    ]);
  });

  it('副驾端点上同一条规则（副驾 host 也挂着调度策略与能力登记表）', async () => {
    for (const name of [POLICY_GET, POLICY_SET, PROFILE_SET]) expect(ATLAS_COPILOT_MCP_TOOL_NAMES).toContain(name);
    const server = createAtlasCopilotMcpServer(makeHost());

    const rejected = await call(server, PROFILE_SET, { key: 'openclaw+mini', patch: { pool: 'mini' } });
    expect(rejected.error?.code).toBe('unknown_pool');

    await definePolicy(server, policyWith('mini'));
    expect((await call(server, PROFILE_SET, { key: 'openclaw+mini', patch: { pool: 'mini' } })).ok).toBe(true);
    expect(readPools()).toEqual([['openclaw+mini', 'mini']]);
  });
});

describe('unknown_pool 的 hint 自解释（task_1797401552356_26）：码 / message / details / retryable 不变，只把 hint 按 pools 配置形态说全', () => {
  it('形态一 pools 未配置（缺省策略，一个池都没有）⇒ 仍 unknown_pool，hint 指路「先配 pools 再设画像」并点名 dispatch-policy.json；不落盘', async () => {
    // 真调度策略服务、没有策略文件：get 回缺省策略（source: 'default'，pools 为空）。
    const server = createDefaultMcpServer(makeHost());
    const rejected = await call(server, PROFILE_SET, { key: 'openclaw+mini', patch: { pool: 'mini' } });
    expect(rejected.error?.code).toBe('unknown_pool');
    expect(rejected.error?.message).toBe('池「mini」不在调度策略里：画像的 pool 必须是策略里已定义的池名');
    expect(rejected.error?.retryable).toBe(false);
    expect(rejected.error?.details).toEqual({ pool: 'mini' });
    // 形态一的指路：点名 dispatch-policy.json 与「先配 pools 再设画像」。
    expect(rejected.error?.hint).toContain('pools 未配置');
    expect(rejected.error?.hint).toContain('dispatch-policy.json');
    expect(rejected.error?.hint).toContain('再设画像');
    expect(readPools()).toEqual([]);
  });

  it('形态二 有 pools 但键不命中 ⇒ 仍 unknown_pool，hint 列出现有池名（码位序）与指路；超长截断时带省略语', async () => {
    const server = createDefaultMcpServer(makeHost());
    await definePolicy(server, policyWith('mini'));

    const rejected = await call(server, PROFILE_SET, { key: 'openclaw+mini', patch: { pool: 'pool-not-configured' } });
    expect(rejected.error?.code).toBe('unknown_pool');
    expect(rejected.error?.retryable).toBe(false);
    expect(rejected.error?.details).toEqual({ pool: 'pool-not-configured' });
    expect(rejected.error?.hint).toContain('调度策略 pools 里没有这个池名');
    expect(rejected.error?.hint).toContain('- mini');
    expect(rejected.error?.hint).toContain('stratix_dispatch_policy_get');
    expect(readPools()).toEqual([]);

    // 多池 ⇒ 现有池名清单超过 300 码点就截断，尾部带省略语（不假装列全了）。
    // 池名本体 ≤ 40 位（策略规范），靠条数把清单顶过 300 码点。
    const longNames = Array.from({ length: 12 }, (_unused, index) => `p${index}-${'x'.repeat(26)}`);
    await definePolicy(server, { ...policyWith(longNames[0]), pools: Object.fromEntries(longNames.map((name) => [name, { modelFamilies: ['mini'], concurrency: 2 }])) });
    const truncated = await call(server, PROFILE_SET, { key: 'openclaw+mini', patch: { pool: 'nope' } });
    expect(truncated.error?.code).toBe('unknown_pool');
    expect(truncated.error?.hint).toContain('……（还有更多，用 stratix_dispatch_policy_get 看全量）');
    // 每个被列出的名字都完整：截断发生在整行边界，不出现半截池名。
    for (const line of (truncated.error?.hint ?? '').split('\n').filter((text) => text.startsWith('- '))) {
      expect(longNames).toContain(line.slice(2));
    }
    expect(readPools()).toEqual([]);
  });
});

describe('档位判定只有一份实现（A2 缺省 tierFloor × A0 tierCovers × B05 匹配泵）', () => {
  const NOW = 5_000_000;
  /** 入队早已过了认领宽限期（缺省 60 秒）。 */
  const QUEUED_AT = NOW - 120_000;
  const OPEN_POOL: DispatchPoolState = {
    capacity: 4,
    inFlight: 0,
    backoffUntil: 0,
    breakerUntil: 0,
    probeBusy: false,
    spent: 0,
    throttledUntil: 0,
  };

  /** 一条真实形状的能力记录：四族都是这一档，标在池 mini 里，带 kind:tests。 */
  function recordOf(tier: CompetenceTier): CapabilityRecord {
    const parsed = parseCapabilityRecord({
      key: 'openclaw+mini',
      runtime: 'openclaw',
      model: 'mini',
      competence: { code: tier, docs: tier, ui: tier, analysis: tier },
      labels: ['kind:tests'],
      pool: 'mini',
    });
    if (parsed === null) throw new Error(`夹具记录不合法：${tier}`);
    return parsed;
  }

  function taskOf(id: string, difficulty: DispatchPolicyDifficulty): CharacterTask {
    return createQueuedTask({
      id,
      characterId: PULL_TASK_UNASSIGNED_CHARACTER_ID,
      prompt: `# 标题 ${id}\n\n正文`,
      createdAt: QUEUED_AT,
      source: 'pull',
      pipeline: { stage: 'queued', attempts: 0 },
      family: 'code',
      difficulty,
      labels: { kind: 'tests' },
    });
  }

  function workerOf(record: CapabilityRecord): DispatchWorker {
    return {
      id: `${record.key}#0`,
      capabilityKey: record.key,
      record,
      pool: 'mini',
      load: 0,
      lastWakeAt: null,
    };
  }

  /** 泵对这一对（任务，worker）的结论：可领，或第一条不满足的挡板。 */
  function verdictOf(policy: DispatchPolicy, difficulty: DispatchPolicyDifficulty, tier: CompetenceTier): string {
    const record = recordOf(tier);
    const candidate = workerOf(record);
    const target = taskOf(`t-${difficulty}-${tier}`, difficulty);
    const context: MatchContext = {
      now: NOW,
      policy,
      tasks: [],
      missions: [],
      holds: new Map(),
      pools: { mini: OPEN_POOL },
      knownPools: ['mini'],
      served: {},
    };
    const verdict = matchTaskWorker(target, candidate, context, prepareTaskPools(target, [record], context));
    return verdict.ok ? 'ok' : verdict.block;
  }

  it('缺省 tierFloor 逐难度逐档等于 tierCovers 的结论；stratix_dispatch_policy_get 回出来的就是它；泵按它判档位', async () => {
    const { data } = await call(createDefaultMcpServer(makeHost()), POLICY_GET, {});
    expect(data?.source).toBe('default');
    const policy = data?.policy as DispatchPolicy;

    for (const difficulty of DISPATCH_POLICY_DIFFICULTIES) {
      // A2 的表 = A0 的结论（保持 COMPETENCE_TIERS 的次序）。
      expect([...policy.tierFloor[difficulty]]).toEqual(
        COMPETENCE_TIERS.filter((tier) => tierCovers(tier, difficulty))
      );
      // 回出来的就是缺省表那份内容（引用相等不再是事实：协议层的投影与方言改写会重建对象）。
      expect(policy.tierFloor[difficulty]).toEqual(DEFAULT_TIER_FLOOR[difficulty]);
      for (const tier of COMPETENCE_TIERS) {
        // B05 的匹配泵：tierCovers 说够 ⇒ 放行；说不够 ⇒ 报 tier_insufficient。
        expect(verdictOf(policy, difficulty, tier)).toBe(tierCovers(tier, difficulty) ? 'ok' : 'tier_insufficient');
      }
    }
  });
});

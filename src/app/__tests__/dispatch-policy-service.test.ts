/**
 * 文件职责：调度策略服务（app/services/dispatch-policy-service.ts）的单测 —— 预览零写入、落盘并记审计、
 *   坏文件降级并告警、审计写失败回滚。
 * 输入：真实的临时目录与真实文件系统（不替身持久化）+ 注入的时钟与告警收集。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 用 mock 的 fs —— 落盘语义（原子替换 / 只追加 / 回滚）只有真文件系统验得出；
 *   2. 依赖「不是 root」—— 造读不了的文件用「路径是目录 / 超过大小上限」，不用 chmod；
 *   3. 在这里测校验规则与 diff 的算法 —— 那是 core/dispatch-policy 的单测。
 */

import fs from 'fs';
import os from 'os';
import path from 'path';

import {
  DISPATCH_POLICY_MAX_FAMILY_CODE_POINTS,
  DISPATCH_POLICY_MAX_KINDS,
  DISPATCH_POLICY_MAX_LIST_ITEMS,
  DISPATCH_POLICY_MAX_POOLS,
  DISPATCH_POLICY_POOL_NAME_MAX_LENGTH,
  defaultPolicy,
} from '../../core/dispatch-policy';
import {
  DISPATCH_POLICY_AUDIT_FILE_NAME,
  DISPATCH_POLICY_FILE_MAX_BYTES,
  DISPATCH_POLICY_FILE_NAME,
  DISPATCH_POLICY_MAX_ACTOR_CODE_POINTS,
  DISPATCH_POLICY_MAX_REASON_CODE_POINTS,
  DispatchPolicyError,
  createDispatchPolicyService,
  type DispatchPolicyAuditEntry,
  type DispatchPolicyService,
  type DispatchPolicySetMeta,
} from '../services/dispatch-policy-service';

/** 固定时刻：2026-12-10T01:02:03Z。 */
const AT = Date.UTC(2026, 11, 10, 1, 2, 3);
const META: DispatchPolicySetMeta = { actor: 'ui-copilot', reason: 'MiniMax 额度恢复了，多用它' };
const MAX_REASON = '改'.repeat(DISPATCH_POLICY_MAX_REASON_CODE_POINTS);

type Policy = Record<string, unknown>;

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

const temporaryDirectories: string[] = [];
let directory: string;
let policyPath: string;
let auditPath: string;
let warnings: string[];
const clock = { value: AT };

function freshDirectory(): string {
  const created = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-dispatch-policy-'));
  temporaryDirectories.push(created);
  return created;
}

function createService(): DispatchPolicyService {
  return createDispatchPolicyService({
    dataDir: directory,
    now: () => clock.value,
    warn: (message) => {
      warnings.push(message);
    },
  });
}

/** 读回审计账本：一行一条 JSON。 */
function readAudit(): DispatchPolicyAuditEntry[] {
  return fs.readFileSync(auditPath, 'utf8')
    .split('\n')
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as DispatchPolicyAuditEntry);
}

function listDirectory(): string[] {
  return fs.readdirSync(directory).sort();
}

/** 断言某次调用抛出指定错误码的 DispatchPolicyError，并把错误交回去。 */
function expectError(run: () => unknown, code: string): DispatchPolicyError {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(DispatchPolicyError);
    const dispatchError = error as DispatchPolicyError;
    expect(dispatchError.code).toBe(code);
    return dispatchError;
  }
  throw new Error(`期望抛出 DispatchPolicyError('${code}')，但调用成功了`);
}

/** 造一个超过读写上限的稀疏文件（不真写 4 MB）。 */
function writeOversizePolicyFile(): void {
  fs.writeFileSync(policyPath, '');
  fs.truncateSync(policyPath, DISPATCH_POLICY_FILE_MAX_BYTES + 1);
}

beforeEach(() => {
  directory = freshDirectory();
  policyPath = path.join(directory, DISPATCH_POLICY_FILE_NAME);
  auditPath = path.join(directory, DISPATCH_POLICY_AUDIT_FILE_NAME);
  warnings = [];
  clock.value = AT;
});

afterEach(() => {
  for (const created of temporaryDirectories.splice(0)) {
    fs.rmSync(created, { recursive: true, force: true });
  }
});

describe('调度策略服务 · 读', () => {
  it('还没有文件：回缺省策略，source = default，不告警', () => {
    expect(createService().get()).toEqual({ policy: defaultPolicy(), source: 'default', problem: null });
    expect(warnings).toEqual([]);
  });

  it('文件合法：source = file，策略与文件一致；每次都重新读盘，不缓存', () => {
    const service = createService();
    service.set(policyWithPools(), META);

    // 人手把文件换成另一份合法策略：同一个服务实例立刻读到新内容。
    const handEdited = { ...policyWithPools(), claimGraceMs: 30_000 };
    fs.writeFileSync(policyPath, JSON.stringify(handEdited));
    expect(service.get()).toEqual({ policy: handEdited, source: 'file', problem: null });
    expect(warnings).toEqual([]);
  });

  it('坏文件降级：不是 JSON / 空文件 / 校验不过 / 版本不对 ⇒ 缺省策略 + 原因 + 告警', () => {
    const cases: Array<[string, string, string]> = [
      ['不是 JSON', '{ 这不是 JSON', '不是合法 JSON'],
      ['空文件', '', '不是合法 JSON'],
      ['根不是对象', '[1, 2]', '不是合法策略：调度策略必须是对象（收到 数组）'],
      ['校验不过', JSON.stringify({ ...policyWithPools(), weights: { local: 3, gpt: 1 } }), '不是合法策略：weights.gpt 引用了不存在的池「gpt」'],
      ['版本不对', JSON.stringify({ ...policyWithPools(), version: 2 }), '不是合法策略：version 必须是 1（收到 2）—— 本版本只认 1'],
    ];
    for (const [label, content, detail] of cases) {
      fs.writeFileSync(policyPath, content);
      const snapshot = createService().get();
      expect([label, snapshot.source]).toEqual([label, 'degraded']);
      expect([label, snapshot.policy]).toEqual([label, defaultPolicy()]);
      expect(snapshot.problem).toContain(detail);
      expect(snapshot.problem).toMatch(/^调度策略文件.+，已降级为默认策略$/u);
      expect(warnings[warnings.length - 1]).toContain(policyPath);
      expect(warnings[warnings.length - 1]).toContain(detail);
    }
    expect(warnings).toHaveLength(cases.length);
  });

  it('降级说明只列前 5 处问题：文件里到处引用不存在的池时，回执不会被撑爆', () => {
    const missing = Array.from({ length: 20 }, (_, index) => `gpt${index}`);
    fs.writeFileSync(policyPath, JSON.stringify({
      ...policyWithPools(),
      priority: { default: ['local', ...missing], byKind: {} },
    }));
    const { problem } = createService().get();
    if (problem === null) throw new Error('期望降级说明');
    expect(problem).toContain('priority.default[1] 引用了不存在的池「gpt0」');
    expect(problem).toContain('priority.default[5] 引用了不存在的池「gpt4」');
    expect(problem).toContain('另有 15 条没有列出');
    expect(problem).not.toContain('gpt5');
  });

  it('同一个坏文件反复读只告警一次；换了别的毛病、或修好后又坏了，再告警', () => {
    const service = createService();
    fs.writeFileSync(policyPath, '坏文件');
    service.get();
    service.get();
    service.preview(policyWithPools(), META);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('不是合法 JSON');

    fs.writeFileSync(policyPath, JSON.stringify({ ...policyWithPools(), version: 2 }));
    service.get();
    expect(warnings).toHaveLength(2);
    expect(warnings[1]).toContain('不是合法策略');

    // 落盘把文件修好：不告警；之后再坏，重新告警。
    service.set(policyWithPools(), META);
    expect(warnings).toHaveLength(2);
    fs.writeFileSync(policyPath, '又坏了');
    service.get();
    expect(warnings).toHaveLength(3);
  });

  it('读不出来（路径是个目录）：get 降级并告警，原因说明读不出来', () => {
    fs.mkdirSync(policyPath);
    const snapshot = createService().get();
    expect(snapshot.source).toBe('degraded');
    expect(snapshot.policy).toEqual(defaultPolicy());
    expect(snapshot.problem).toContain('读不出来');
    expect(snapshot.problem).toContain('不是普通文件');
    expect(warnings).toHaveLength(1);
  });

  it('读不出来（超过大小上限）：get 降级并告警，不把大文件读进内存', () => {
    writeOversizePolicyFile();
    const snapshot = createService().get();
    expect(snapshot.source).toBe('degraded');
    expect(snapshot.problem).toContain(`${DISPATCH_POLICY_FILE_MAX_BYTES} 字节上限`);
    expect(warnings).toHaveLength(1);
  });
});

describe('调度策略服务 · 预览与落盘', () => {
  it('预览不落盘：回 diff，策略文件与审计账本都不出现', () => {
    const outcome = createService().preview(policyWithPools(), META);
    expect(outcome.policy).toEqual(policyWithPools());
    expect(outcome.previous).toEqual(defaultPolicy());
    expect(outcome.previousSource).toBe('default');
    expect(outcome.problem).toBe(null);
    expect(outcome.diff.map((change) => change.path)).toEqual([
      'pools.glm', 'pools.local', 'priority.default', 'priority.byKind.review',
      'balance', 'weights.glm', 'weights.local',
    ]);
    expect(outcome.diff).toContainEqual({
      path: 'priority.default', kind: 'changed', before: [], after: ['local', 'glm'],
    });
    expect(listDirectory()).toEqual([]);
  });

  it('预览不改现有文件：字节与修改时间都不变，账本不涨', () => {
    const service = createService();
    service.set(policyWithPools(), META);
    const before = fs.readFileSync(policyPath);
    const modifiedAt = fs.statSync(policyPath).mtimeMs;
    clock.value += 5000;

    const outcome = service.preview({ ...policyWithPools(), claimGraceMs: 30_000 }, META);
    expect(outcome.previousSource).toBe('file');
    expect(outcome.diff).toEqual([{ path: 'claimGraceMs', kind: 'changed', before: 60_000, after: 30_000 }]);
    expect(fs.readFileSync(policyPath).equals(before)).toBe(true);
    expect(fs.statSync(policyPath).mtimeMs).toBe(modifiedAt);
    expect(readAudit()).toHaveLength(1);
  });

  it('confirm 落盘并记审计：文件是带缩进的 JSON，账本恰一行 { at, actor, reason, diff }', () => {
    const service = createService();
    const previewed = service.preview(policyWithPools(), META);

    const outcome = service.set(policyWithPools(), META);
    expect(outcome).toEqual(previewed);
    expect(fs.readFileSync(policyPath, 'utf8')).toBe(`${JSON.stringify(outcome.policy, null, 2)}\n`);
    expect(readAudit()).toEqual([{
      at: AT,
      actor: 'ui-copilot',
      reason: 'MiniMax 额度恢复了，多用它',
      diff: previewed.diff,
    }]);
    // 只有两个文件，没有临时文件残留。
    expect(listDirectory()).toEqual([DISPATCH_POLICY_AUDIT_FILE_NAME, DISPATCH_POLICY_FILE_NAME]);
    // 同一个实例与新实例（换进程）读回的都是落盘的这份。
    expect(service.get()).toEqual({ policy: outcome.policy, source: 'file', problem: null });
    expect(createService().get()).toEqual({ policy: outcome.policy, source: 'file', problem: null });
  });

  it('连改两次：两行审计按先后追加，时间取时钟，后一行记的是相对上一版的 diff', () => {
    const service = createService();
    const first = service.set(policyWithPools(), META);
    clock.value += 60_000;
    const second = service.set({ ...policyWithPools(), claimGraceMs: 30_000 }, { actor: 'external:mcp', reason: '窗口收短' });

    expect(second.previous).toEqual(first.policy);
    expect(second.previousSource).toBe('file');
    expect(readAudit()).toHaveLength(2);
    expect(readAudit()[1]).toEqual({
      at: AT + 60_000,
      actor: 'external:mcp',
      reason: '窗口收短',
      diff: [{ path: 'claimGraceMs', kind: 'changed', before: 60_000, after: 30_000 }],
    });
    expect(readAudit()[0].at).toBe(AT);
  });

  it('同样的策略再 confirm：照样写盘并记一行审计，diff 为空（这是一次确认，不是改动）', () => {
    const service = createService();
    service.set(policyWithPools(), META);
    const again = service.set(policyWithPools(), { actor: 'external:mcp', reason: '确认一下' });
    expect(again.diff).toEqual([]);
    expect(readAudit()).toHaveLength(2);
    expect(readAudit()[1]).toEqual({ at: AT, actor: 'external:mcp', reason: '确认一下', diff: [] });
    expect(readAudit()[0].diff).not.toEqual([]);
  });

  it('文件坏了时预览与落盘都以缺省策略为基准、带着降级原因；落盘顺手把文件修好', () => {
    const service = createService();
    fs.writeFileSync(policyPath, '坏的');
    const previewed = service.preview(policyWithPools(), META);
    expect(previewed.previous).toEqual(defaultPolicy());
    expect(previewed.previousSource).toBe('degraded');
    expect(previewed.problem).toContain('不是合法 JSON');
    // 坏文件还在：预览不修。
    expect(fs.readFileSync(policyPath, 'utf8')).toBe('坏的');

    const outcome = service.set(policyWithPools(), META);
    expect(outcome.diff).toEqual(previewed.diff);
    expect(readAudit()[0].diff).toEqual(previewed.diff);
    expect(service.get()).toEqual({ policy: outcome.policy, source: 'file', problem: null });
  });

  it('actor 与 reason 去掉首尾空白后记账；码点数刚好到上限也收', () => {
    const actorLimit = 'a'.repeat(DISPATCH_POLICY_MAX_ACTOR_CODE_POINTS);
    createService().set(policyWithPools(), { actor: '  ui-copilot  ', reason: `  ${MAX_REASON}  ` });
    expect(readAudit()[0]).toMatchObject({ actor: 'ui-copilot', reason: MAX_REASON });

    createService().set(policyWithPools(), { actor: actorLimit, reason: MAX_REASON });
    expect(readAudit()[1]).toMatchObject({ actor: actorLimit, reason: MAX_REASON });
  });

  it('不合法的策略：预览与落盘都报 invalid_policy，带逐字段问题，零写入', () => {
    const service = createService();
    service.set(policyWithPools(), META);
    const before = fs.readFileSync(policyPath);
    const bad = { ...policyWithPools(), priority: { default: ['local', 'gpt'], byKind: {} } };

    for (const run of [() => service.preview(bad, META), () => service.set(bad, META)]) {
      const error = expectError(run, 'invalid_policy');
      expect(error.issues.map((issue) => issue.path)).toEqual(['priority.default[1]']);
      expect(error.issues[0].message).toContain('priority.default[1] 引用了不存在的池「gpt」');
      expect(error.message).toContain('priority.default[1] 引用了不存在的池「gpt」');
      expect(error.message).toContain('没有落盘');
    }
    expect(fs.readFileSync(policyPath).equals(before)).toBe(true);
    expect(readAudit()).toHaveLength(1);
  });

  it('actor / reason 不合格：预览与落盘都报 invalid_meta，零写入', () => {
    const service = createService();
    const cases: Array<[DispatchPolicySetMeta, string]> = [
      [{ actor: '', reason: '为什么' }, 'actor'],
      [{ actor: '   ', reason: '为什么' }, 'actor'],
      [{ actor: 'a'.repeat(101), reason: '为什么' }, 'actor'],
      [{ actor: 'ui-copilot', reason: '' }, 'reason'],
      [{ actor: 'ui-copilot', reason: ' \t ' }, 'reason'],
      [{ actor: 'ui-copilot', reason: `${MAX_REASON}改` }, 'reason'],
    ];
    for (const [meta, field] of cases) {
      for (const run of [() => service.preview(policyWithPools(), meta), () => service.set(policyWithPools(), meta)]) {
        const error = expectError(run, 'invalid_meta');
        expect(error.message).toContain(field);
      }
    }
    expect(listDirectory()).toEqual([]);
  });

  it('最大合法策略也落得下、读得回：没有触到大小上限', () => {
    // 各项都顶到上限：64 个 40 位的池名（池名上限见 DISPATCH_POLICY_POOL_NAME_MAX_LENGTH；类别名仍是 64 位）、
    // 每池 64 个 64 码点的模型族（取 4 字节的码点）、64 个类别 / 保留 / 预算条目各引用 64 个池名。
    const pad = (prefix: string, index: number): string => `${prefix}${String(index).padStart(2, '0')}`;
    const names = Array.from(
      { length: DISPATCH_POLICY_MAX_POOLS },
      (_, index) => pad('p', index) + 'x'.repeat(DISPATCH_POLICY_POOL_NAME_MAX_LENGTH - 3)
    );
    const tokens = Array.from({ length: DISPATCH_POLICY_MAX_LIST_ITEMS }, (_, index) => pad('t', index) + 'x'.repeat(61));
    const family = '𠀀'.repeat(DISPATCH_POLICY_MAX_FAMILY_CODE_POINTS - 2);
    const families = Array.from({ length: DISPATCH_POLICY_MAX_LIST_ITEMS }, (_, index) => `${family}${pad('', index)}`);
    const entries = <T>(make: (name: string) => T): Record<string, T> =>
      Object.fromEntries(names.map((name) => [name, make(name)]));
    const largest: Policy = {
      ...defaultPolicy(),
      pools: entries(() => ({ modelFamilies: families, concurrency: 1 })),
      priority: {
        default: names,
        byKind: Object.fromEntries(
          Array.from({ length: DISPATCH_POLICY_MAX_KINDS }, (_, index) => [pad('kind', index) + 'x'.repeat(58), names])
        ),
      },
      reserve: entries(() => ({ onlyFor: tokens })),
      balance: 'weighted',
      weights: entries(() => 1),
      budgets: entries(() => ({ perHour: 1, reserveFor: tokens })),
    };

    const outcome = createService().set(largest, META);
    const size = fs.statSync(policyPath).size;
    // 实测 1,940,364 字节（约 194 万；池名上限从 64 位收到 40 位之前是 2,046,348）：与「上限是它的两倍」那句注释
    // 绑在一起 —— 顶格策略超过 200 万字节说明上限常量该重新核对了。
    expect(size).toBeGreaterThan(1_900_000);
    expect(size).toBeLessThan(2_000_000);
    expect(size).toBeLessThanOrEqual(DISPATCH_POLICY_FILE_MAX_BYTES);
    expect(Object.keys(outcome.policy.pools)).toHaveLength(DISPATCH_POLICY_MAX_POOLS);
    expect(createService().get()).toEqual({ policy: outcome.policy, source: 'file', problem: null });
  });
});

describe('调度策略服务 · 写失败', () => {
  it('现有文件读不出来：预览与落盘都报 io，不拿新策略盖掉它', () => {
    const service = createService();
    fs.mkdirSync(policyPath);
    for (const run of [() => service.preview(policyWithPools(), META), () => service.set(policyWithPools(), META)]) {
      const error = expectError(run, 'io');
      expect(error.message).toContain('不是普通文件');
    }
    expect(fs.statSync(policyPath).isDirectory()).toBe(true);
    expect(fs.existsSync(auditPath)).toBe(false);
    // get 不受影响：照样降级给缺省策略。
    expect(service.get().source).toBe('degraded');
  });

  it('现有文件超过大小上限：落盘报 io，大文件原样不动', () => {
    writeOversizePolicyFile();
    const error = expectError(() => createService().set(policyWithPools(), META), 'io');
    expect(error.message).toContain('超过');
    expect(fs.statSync(policyPath).size).toBe(DISPATCH_POLICY_FILE_MAX_BYTES + 1);
    expect(fs.existsSync(auditPath)).toBe(false);
  });

  it('审计写不进去（账本路径被占）：报 io，策略文件按字节退回原样，不留临时文件', () => {
    const cases: Array<[string, Buffer | null]> = [
      ['原来没有文件', null],
      ['原来是另一份合法策略', Buffer.from(JSON.stringify({ ...policyWithPools(), claimGraceMs: 30_000 }))],
      ['原来是坏文件（含非法 UTF-8 字节）', Buffer.from([0x7b, 0xff, 0xfe, 0x7d])],
    ];
    for (const [label, before] of cases) {
      directory = freshDirectory();
      policyPath = path.join(directory, DISPATCH_POLICY_FILE_NAME);
      auditPath = path.join(directory, DISPATCH_POLICY_AUDIT_FILE_NAME);
      if (before !== null) fs.writeFileSync(policyPath, before);
      fs.mkdirSync(auditPath);

      const error = expectError(() => createService().set(policyWithPools(), META), 'io');
      expect([label, error.message]).toEqual([label, expect.stringContaining('写调度策略审计失败')]);
      expect(error.message).toContain('策略文件已退回改之前的样子，这次改动不算数');
      if (before === null) {
        expect(fs.existsSync(policyPath)).toBe(false);
      } else {
        expect(fs.readFileSync(policyPath).equals(before)).toBe(true);
      }
      // 目录里只剩占位的目录与退回去的策略文件：临时文件清干净了。
      expect(listDirectory()).toEqual(before === null
        ? [DISPATCH_POLICY_AUDIT_FILE_NAME]
        : [DISPATCH_POLICY_AUDIT_FILE_NAME, DISPATCH_POLICY_FILE_NAME]);
    }
  });

  it('回滚也失败：如实说「策略文件与审计账本可能对不上」，不谎称已退回', () => {
    const moved = `${directory}-moved`;
    temporaryDirectories.push(moved);
    const service = createDispatchPolicyService({
      dataDir: directory,
      // 时钟在记审计行那一刻才被调用：就在这时把数据目录挪走、原处换成一个同名普通文件，
      // 模拟「策略文件刚写完、还没记账」磁盘出问题（记账与回滚都写不进去）。
      now: () => {
        fs.renameSync(directory, moved);
        fs.writeFileSync(directory, '占位');
        return AT;
      },
      warn: (message) => {
        warnings.push(message);
      },
    });

    const error = expectError(() => service.set(policyWithPools(), META), 'io');
    expect(error.message).toContain('写调度策略审计失败');
    expect(error.message).toContain('回滚也失败了');
    expect(error.message).toContain('磁盘上的策略文件与审计账本可能对不上');
    expect(error.message).not.toContain('已退回改之前的样子');
    // 新策略确实留在挪走的目录里、没有审计行 —— 这就是错误里让人工核对的那份现场。
    expect(JSON.parse(fs.readFileSync(path.join(moved, DISPATCH_POLICY_FILE_NAME), 'utf8'))).toEqual(policyWithPools());
    expect(fs.existsSync(path.join(moved, DISPATCH_POLICY_AUDIT_FILE_NAME))).toBe(false);
  });
});

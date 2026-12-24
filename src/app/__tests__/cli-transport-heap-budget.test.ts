/**
 * worker 侧 V8 堆预算注入（task_1798080294260_21 · 报告 reports/ops/2026-12-23-worker-gate-node-oom.md）。
 *
 * 根因：worker 被关进 3 GiB 的 cgroup，而 Node 按**整机内存**自估堆上限 ⇒ CLI 自己派生的
 *   npm / jest / tsc 在堆里撞墙 ⇒ V8 `FatalProcessOutOfMemory` ⇒ SIGABRT + coredump
 *   （真机 7 天约 55 次 node coredump 全是这个形态）。
 * 本组钉住：
 *   1. **预算值**：从**同一份** worker 内存预算事实（cgroup 硬限）推导，并封顶在硬限之下
 *      （堆预算撞的是 V8 软墙，不撞内核硬墙）；
 *   2. **注入点**：CLI 进程的 spawn env 里带 `NODE_OPTIONS=--max-old-space-size=<MB>`
 *      ⇒ CLI 派生的门禁命令（jest/tsc）一并继承（这才是 coredump 的真正面）；
 *   3. **零影响**：不给预算时 env 逐字不变（既有调用方不受影响）。
 */

import { assembleSpawnEnv, resolveSpawnEnv } from '../services/cli-transport/spawn-env';
import {
  HEAP_BUDGET_ENV_VAR,
  HEAP_MEMORY_TIER_ENV_VAR,
  resolveWorkerHeapBudgetMb,
} from '../services/cli-transport/heap-budget';

const THREE_GIB = 3 * 1024 * 1024 * 1024;

describe('预算值：从 worker 硬限推导，且封顶在硬限之下', () => {
  it('硬限 3 GiB ⇒ 预算 2048 MB（constrained 档的 heavy 档）', () => {
    expect(resolveWorkerHeapBudgetMb({ workerMemoryMaxBytes: THREE_GIB, platform: 'linux' })).toBe(2048);
  });

  it('硬限未知 ⇒ 保守缺省档（不猜「内存充足」）', () => {
    expect(resolveWorkerHeapBudgetMb({ workerMemoryMaxBytes: null, platform: 'linux' })).toBe(2048);
  });

  it('硬限 1 GiB ⇒ 档位 tight，预算封顶在「硬限 − 非堆预留」之下', () => {
    const budget = resolveWorkerHeapBudgetMb({
      workerMemoryMaxBytes: 1024 * 1024 * 1024,
      platform: 'linux',
    });
    expect(budget).toBeLessThan(1024);
    expect(budget).toBeGreaterThan(0);
  });

  it('显式环境变量压过推导（预算可运维钉死）', () => {
    expect(
      resolveWorkerHeapBudgetMb({
        workerMemoryMaxBytes: THREE_GIB,
        platform: 'linux',
        env: { [HEAP_BUDGET_ENV_VAR]: '1234' },
      }),
    ).toBe(1234);
    expect(
      resolveWorkerHeapBudgetMb({
        workerMemoryMaxBytes: THREE_GIB,
        platform: 'linux',
        env: { [HEAP_MEMORY_TIER_ENV_VAR]: 'ample' },
      }),
    ).toBe(2560); // ample 档 3072 被 3 GiB 硬限封顶（3072 − 512 非堆预留）。
  });
});

describe('注入点：CLI 进程的 spawn env 带堆预算', () => {
  it('给了预算 ⇒ NODE_OPTIONS 带 --max-old-space-size', () => {
    const assembly = assembleSpawnEnv({ heapBudgetMb: 2048 });
    expect(assembly.env.NODE_OPTIONS).toBe('--max-old-space-size=2048');
    expect(assembly.warnings).toEqual([]);
  });

  it('用户 NODE_OPTIONS 的别的旗标保留；同名堆预算旗标被替换（预算必须唯一）', () => {
    const assembly = assembleSpawnEnv({
      extra: { NODE_OPTIONS: '--max-old-space-size=6144 --trace-warnings' },
      heapBudgetMb: 1024,
    });
    expect(assembly.env.NODE_OPTIONS).toBe('--trace-warnings --max-old-space-size=1024');
  });

  it('不给预算 ⇒ env 逐字不变（既有调用方零影响）', () => {
    const assembly = assembleSpawnEnv({ extra: { PATH: '/usr/bin' } });
    expect(assembly.env.NODE_OPTIONS).toBeUndefined();
    expect(Object.keys(assembly.env)).toEqual(['PATH']);
  });

  it('生产路径（resolveSpawnEnv）同样带上预算', () => {
    const assembly = resolveSpawnEnv(undefined, { heapBudgetMb: 1536 });
    expect(assembly.env.NODE_OPTIONS).toBe('--max-old-space-size=1536');
  });
});

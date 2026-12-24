/**
 * 文件职责：**V8 堆预算的单一事实源**（@since task_1798080294260_21 · 报告
 *   `reports/ops/2026-12-23-worker-gate-node-oom.md`）——
 *   把「一个 Node 子进程该拿多少堆」这件事收成一个纯函数模块，供**两个消费方**共用：
 *     ① 交付门禁的执行口（`../delivery-gate-service.ts`）：门禁命令（tsc / eslint / jest）；
 *     ② worker 侧 CLI 的 spawn env（`./spawn-env.ts`）：CLI 自己派生的 npm / jest / tsc 子进程。
 *
 * ============ 为什么需要这一层（根因）============
 *   Node 按**整机内存**自估 V8 堆上限（报告实测 ≈4.3 GiB；容器/cgroup 里还会被进一步压低），
 *   而 worker 被关进 **3 GiB 的 cgroup**（`./cgroup-limit.ts`）⇒ 堆比硬限还大 ⇒
 *   门禁命令在堆里撞墙 ⇒ V8 `FatalProcessOutOfMemory` ⇒ **SIGABRT + coredump**
 *   （失败形态不干净：不是一条命令失败，是一堆 coredump + 桌面崩溃通知 + 原样重试连撞）。
 *   修法：**显式堆预算**（`--max-old-space-size`）—— 撞的是 V8 的**软墙**（可控的失败），
 *   不是内核的**硬墙**（SIGKILL / coredump）。
 *
 * ============ 为什么 NODE_OPTIONS 是主抓手（跨平台专节 §6）============
 *   `NODE_OPTIONS=--max-old-space-size=<MB>` 三平台一致、**不依赖** cgroup / Job Object：
 *     - Linux：cgroup v2 硬限（本仓已实现，见 ./cgroup-limit.ts）；
 *     - Windows：Job Object —— **本仓未实现** ⇒ 降级为「只注入堆预算 + 靠调度并发控制」；
 *     - macOS：无 per-process 硬内存限的通用机制 ⇒ 同上。
 *   降级**必须留痕**（`degradation` 字段 + 调用方日志），不许静默失效。
 *
 * ============ 口径 ============
 *   - 堆预算**必须显式**（不许「让 Node 自估」—— 那正是根因本身）；
 *   - 预算来源优先级：**显式配置/环境变量 > worker 硬限推导 > 缺省保守档**；
 *   - 已知硬限时，预算封顶在「硬限 − 非堆预留」之下 ⇒ 撞软墙不撞硬墙；
 *   - 预算**按负载分类**给（重门禁 typecheck/jest 多、轻门禁 eslint/格式少）——
 *     一个预算给所有命令，必然有一边撞墙；
 *   - 旗标合并：**替换**既有的 `--max-old-space-size`、保留别的旗标（预算必须唯一）。
 *
 * 禁止事项：
 *   1. 在这里 import child_process / fs —— 本模块是纯逻辑（IO 归调用方）；
 *   2. 发明第二份预算事实 —— 门禁侧与 worker 侧共用本模块的同一张表与同一条解析链；
 *   3. 调大 worker 的 cgroup 硬限来「解决」堆预算问题（那是放松全局护栏，不做）。
 */

/** 门禁命令的负载分类（重门禁 / 轻门禁 / 其它）。 */
export type GateWorkloadClass = 'heavy' | 'light' | 'generic';

/** 内存档（三档同名同义于 `docs/design/worker-memory-budget-scheduling.md`）。 */
export type GateMemoryTier = 'ample' | 'constrained' | 'tight';

/** 平台的进程内存硬限能力（跨平台探测）。 */
export type MemoryHardLimitCapability = 'cgroup-v2' | 'job-object' | 'none';

/** 显式堆预算的环境变量名（单位 MB；两侧共用；缺省 = 走推导链）。 */
export const HEAP_BUDGET_ENV_VAR = 'STRATIX_HEAP_BUDGET_MB';

/** 显式内存档的环境变量名（ample / constrained / tight；两侧共用）。 */
export const HEAP_MEMORY_TIER_ENV_VAR = 'STRATIX_HEAP_MEMORY_TIER';

/** V8 堆上限旗标（NODE_OPTIONS 里给的那一个）。 */
export const MAX_OLD_SPACE_SIZE_FLAG = '--max-old-space-size';

/** 非堆开销预留（字节）：堆之外还有原生内存 / 线程栈 / 代码段 ⇒ 堆预算不能顶到硬限。 */
export const HEAP_NON_HEAP_RESERVE_BYTES = 512 * 1024 * 1024;

/** 各内存档 × 各负载类的缺省堆预算（MB）。 */
export const HEAP_BUDGET_MB_BY_TIER: Readonly<
  Record<GateMemoryTier, Readonly<Record<GateWorkloadClass, number>>>
> = Object.freeze({
  ample: Object.freeze({ heavy: 3072, light: 1536, generic: 2048 }),
  constrained: Object.freeze({ heavy: 2048, light: 1024, generic: 1536 }),
  tight: Object.freeze({ heavy: 1536, light: 768, generic: 1024 }),
});

/** 重门禁的识别词（typecheck / 全量 test / 构建 —— 吃内存的大头）。 */
const HEAVY_GATE_MARKERS: readonly string[] = [
  'jest',
  'vitest',
  'mocha',
  'tsc',
  'typecheck',
  'type-check',
  'build',
];

/** 轻门禁的识别词（lint / 格式 / 文档链接 —— 吃内存的小头）。 */
const LIGHT_GATE_MARKERS: readonly string[] = [
  'eslint',
  'lint',
  'prettier',
  'format',
  'markdown',
  'md-link',
  'diff --check',
  'knip',
];

/**
 * 门禁命令的负载分类。
 * why 需要分类：同一轮门禁里 `tsc` 与 `eslint` 的内存需求差一个量级 ⇒ 一个预算给两者
 *   必然有一边撞墙（重门禁被压死）或另一边浪费（轻门禁占着硬限）。
 */
export function classifyGateWorkload(command: string): GateWorkloadClass {
  const text = command.toLowerCase();
  let heavy = 0;
  let light = 0;
  for (const marker of HEAVY_GATE_MARKERS) if (text.includes(marker)) heavy += 1;
  for (const marker of LIGHT_GATE_MARKERS) if (text.includes(marker)) light += 1;
  if (heavy === 0 && light === 0) return 'generic';
  if (light === 0) return 'heavy';
  if (heavy === 0) return 'light';
  return heavy >= light ? 'heavy' : 'light';
}

/**
 * 平台能力探测（跨平台专节 §6.1）：这个平台能不能给进程设**内存硬限**。
 * - Linux：cgroup v2（memory.max）—— 本仓已实现（见 ./cgroup-limit.ts）。
 * - Windows：Job Object —— **本仓未实现** ⇒ 记成有名字但无实现（调用方据此降级）。
 * - macOS / 其它：无 per-process 硬内存限的通用机制 ⇒ 无。
 */
export function detectMemoryHardLimitCapability(platform: NodeJS.Platform): MemoryHardLimitCapability {
  if (platform === 'linux') return 'cgroup-v2';
  if (platform === 'win32') return 'job-object';
  return 'none';
}

/**
 * 把堆预算旗标并进 NODE_OPTIONS（**替换**既有的 `--max-old-space-size`，保留别的旗标）。
 * why 替换而不是叠加：叠加两个 `--max-old-space-size` 时 V8 取最后一个 ⇒ 结果不可预期；
 *   预算必须唯一（堆预算是**安全闸**，不许被命令自带的旗标顶掉）。
 */
export function mergeNodeOptions(existing: string | undefined, heapBudgetMb: number): string {
  const flags = (existing ?? '')
    .split(/\s+/)
    .filter((flag) => flag.length > 0 && !flag.startsWith(MAX_OLD_SPACE_SIZE_FLAG));
  flags.push(`${MAX_OLD_SPACE_SIZE_FLAG}=${heapBudgetMb}`);
  return flags.join(' ');
}

/** 内存预算方案（一轮门禁 / 一个 worker 进程树用的堆预算与它的来源）。 */
export interface HeapBudgetPlan {
  /** 内存档。 */
  readonly tier: GateMemoryTier;
  /** 档位来源（显式配置 / 环境变量 / 上一轮 OOM 升档 / worker 硬限推导 / 缺省）。 */
  readonly source: 'explicit-config' | 'env' | 'prior-round-oom' | 'worker-budget' | 'default';
  /** 平台硬限能力。 */
  readonly capability: MemoryHardLimitCapability;
  /** 已知硬限（字节；null = 这个平台没有硬限或读不到）。 */
  readonly hardLimitBytes: number | null;
  /** 非堆预留（字节）。 */
  readonly nonHeapReserveBytes: number;
  /** 各负载类的堆预算（MB）。 */
  readonly budgets: Readonly<Record<GateWorkloadClass, number>>;
  /** 降级说明（平台无硬限 / 硬限读不到时如实写；不许静默）。 */
  readonly degradation: string | null;
  /** 上一轮是否撞过 OOM（预算因此升档）。 */
  readonly priorRoundOom: boolean;
}

/** 内存预算方案的解析输入（各来源都可注入 ⇒ 单测不必碰真宿主）。 */
export interface HeapBudgetPlanInput {
  /** 显式内存档（配置 / 环境变量给的值；给了就不被推导覆盖）。 */
  readonly tier?: GateMemoryTier;
  /** 显式堆预算（MB；给了就压过档位表）。 */
  readonly heapBudgetMb?: number;
  /** worker 侧硬限（字节；来自 worker 内存预算配置）。null/undefined = 不知道。 */
  readonly workerMemoryMaxBytes?: number | null;
  /** 平台（缺省当前进程平台）。 */
  readonly platform?: NodeJS.Platform;
  /** 上一轮是否撞过 OOM（撞过 ⇒ 档位升一级，换更大的预算重来）。 */
  readonly priorRoundOom?: boolean;
}

/** 档位升一级（tight → constrained → ample；到顶就不再升）。 */
function escalateTier(tier: GateMemoryTier): GateMemoryTier {
  if (tier === 'tight') return 'constrained';
  if (tier === 'constrained') return 'ample';
  return 'ample';
}

/** 由 worker 硬限推档（≥4 GiB ⇒ ample；≥2 GiB ⇒ constrained；更低 ⇒ tight）。 */
function tierFromWorkerLimit(limitBytes: number | null | undefined): GateMemoryTier {
  if (limitBytes === null || limitBytes === undefined || !Number.isFinite(limitBytes)) {
    return 'constrained'; // 读不到 ⇒ 保守档（不许拿「猜内存充足」当口径）。
  }
  if (limitBytes >= 4 * 1024 * 1024 * 1024) return 'ample';
  if (limitBytes >= 2 * 1024 * 1024 * 1024) return 'constrained';
  return 'tight';
}

/**
 * 解析堆预算方案（**同一条链**：显式配置 → 环境变量 → worker 硬限推导 → 缺省）。
 *
 * 口径：
 *   - 显式值压过推导值 —— 运维要能钉死预算（跨平台专节 §6.3「堆预算显式化」）。
 *   - 上一轮撞过 OOM ⇒ 档位升一级（**退避**的一种：换更大的预算重来，不原样再撞）。
 *   - 已知硬限 ⇒ 堆预算封顶在「硬限 - 非堆预留」之下 ⇒ V8 撞软墙、内核不撞硬墙。
 *   - 平台没有硬限能力（Windows 未接 Job Object / macOS 无机制）⇒ **优雅降级**为「只注入堆预算」，
 *     并写下 degradation（留痕，不静默）。
 */
export function resolveHeapBudgetPlan(input: HeapBudgetPlanInput = {}): HeapBudgetPlan {
  const platform = input.platform ?? process.platform;
  const capability = detectMemoryHardLimitCapability(platform);
  const explicitTier = input.tier;
  const explicitBudget =
    input.heapBudgetMb !== undefined &&
    Number.isFinite(input.heapBudgetMb) &&
    input.heapBudgetMb > 0
      ? Math.floor(input.heapBudgetMb)
      : undefined;

  let tier: GateMemoryTier;
  let source: HeapBudgetPlan['source'];
  if (explicitTier !== undefined) {
    tier = explicitTier;
    source = 'explicit-config';
  } else if (input.priorRoundOom === true) {
    tier = escalateTier(tierFromWorkerLimit(input.workerMemoryMaxBytes));
    source = 'prior-round-oom';
  } else {
    tier = tierFromWorkerLimit(input.workerMemoryMaxBytes);
    source =
      input.workerMemoryMaxBytes === null || input.workerMemoryMaxBytes === undefined
        ? 'default'
        : 'worker-budget';
  }

  // 硬限：只有 Linux 的 cgroup 路径在本仓有实现；其它平台读不到 ⇒ null（降级）。
  const hardLimitBytes =
    capability === 'cgroup-v2' &&
    input.workerMemoryMaxBytes !== null &&
    input.workerMemoryMaxBytes !== undefined &&
    Number.isFinite(input.workerMemoryMaxBytes) &&
    input.workerMemoryMaxBytes > 0
      ? input.workerMemoryMaxBytes
      : null;

  const tierBudgets = HEAP_BUDGET_MB_BY_TIER[tier];
  let budgets: Record<GateWorkloadClass, number> = {
    heavy: tierBudgets.heavy,
    light: tierBudgets.light,
    generic: tierBudgets.generic,
  };
  if (explicitBudget !== undefined) {
    budgets = { heavy: explicitBudget, light: explicitBudget, generic: explicitBudget };
    source = 'explicit-config';
  } else if (hardLimitBytes !== null) {
    // 堆预算必须小于硬限（留出非堆开销）⇒ 撞的是 V8 的软墙，不是内核的硬墙。
    const capMb = Math.floor((hardLimitBytes - HEAP_NON_HEAP_RESERVE_BYTES) / (1024 * 1024));
    if (capMb > 0) {
      budgets = {
        heavy: Math.min(budgets.heavy, capMb),
        light: Math.min(budgets.light, capMb),
        generic: Math.min(budgets.generic, capMb),
      };
    }
  }

  const degradation =
    capability === 'cgroup-v2'
      ? hardLimitBytes === null
        ? '当前平台支持 cgroup v2 硬限，但 worker 侧硬限未知（未读到）⇒ 只注入堆预算，靠调度并发控制'
        : null
      : capability === 'job-object'
        ? '当前平台 win32 的进程内存硬限（Job Object）本仓未实现 ⇒ 只注入堆预算，靠调度并发控制'
        : '当前平台无 per-process 内存硬限机制 ⇒ 只注入堆预算，靠调度并发控制';

  return {
    tier,
    source,
    capability,
    hardLimitBytes,
    nonHeapReserveBytes: HEAP_NON_HEAP_RESERVE_BYTES,
    budgets,
    degradation,
    priorRoundOom: input.priorRoundOom === true,
  };
}

/**
 * 从环境变量读**显式**堆预算 / 内存档（两侧共用；缺省 = undefined = 走推导链）。
 * 口径：值非法 ⇒ undefined（不猜、不抛）—— 调用方据此走推导链并在日志里留痕。
 */
export function readExplicitHeapBudget(
  env: Readonly<Record<string, string | undefined>> = process.env
): { readonly tier?: GateMemoryTier; readonly heapBudgetMb?: number } {
  const result: { tier?: GateMemoryTier; heapBudgetMb?: number } = {};
  const tierRaw = env[HEAP_MEMORY_TIER_ENV_VAR];
  if (tierRaw === 'ample' || tierRaw === 'constrained' || tierRaw === 'tight') {
    result.tier = tierRaw;
  }
  const budgetRaw = env[HEAP_BUDGET_ENV_VAR];
  if (typeof budgetRaw === 'string' && budgetRaw.trim() !== '') {
    const parsed = Number(budgetRaw);
    if (Number.isFinite(parsed) && parsed > 0) result.heapBudgetMb = Math.floor(parsed);
  }
  return result;
}

/**
 * worker 侧（CLI 进程树）的堆预算：**一个**预算给整棵进程树（worker 跑的什么命令事先不知道）⇒
 *   取重门禁那一档（最吃内存的那种），并按已知硬限封顶。
 * why 不是「轻门禁档」：worker 自己就会跑 tsc / jest（门禁命令同款）⇒ 给轻档等于让它必然撞墙。
 */
export function resolveWorkerHeapBudgetMb(input: {
  readonly workerMemoryMaxBytes?: number | null;
  readonly platform?: NodeJS.Platform;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly priorRoundOom?: boolean;
}): number {
  const explicit = readExplicitHeapBudget(input.env ?? process.env);
  const plan = resolveHeapBudgetPlan({
    ...(explicit.tier !== undefined ? { tier: explicit.tier } : {}),
    ...(explicit.heapBudgetMb !== undefined ? { heapBudgetMb: explicit.heapBudgetMb } : {}),
    workerMemoryMaxBytes: input.workerMemoryMaxBytes ?? null,
    platform: input.platform ?? process.platform,
    ...(input.priorRoundOom !== undefined ? { priorRoundOom: input.priorRoundOom } : {}),
  });
  return plan.budgets.heavy;
}

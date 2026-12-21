/**
 * 负载感知预算（@since task_1797854254594_12）
 * -------------------------------------------------------------------------------------------
 * 干什么：给「等一个条件成立」的夹具预算一个**随机器负载伸缩**的上限，
 *   免得固定墙钟预算在并发载荷下变成假红的来源。
 *
 * why 需要它（2026-12-21 三例同族负载伪红的共同底座）：
 *   本仓的红有三类「时间/环境」成因，固定预算对它们一律无能为力：
 *     ① 另一个进程正在重建 task-engine dist ⇒ 构建清单被整份重写（撕裂窗口）；
 *     ② 另一个进程正在重写 World 面的 dev 回退物化副本 ⇒ ts-jest 读到半个文件；
 *     ③ 机器被并发任务挤满 ⇒ 本进程被抢占 ⇒ 一次 HTTP 往返/事件循环推进被拉长。
 *   判据见 docs/MISSION-GOVERNANCE.md § 负载伪红定性判据（隔离复跑 ×2）。
 *
 * 口径（刻意做窄，避免变成「什么都等」）：
 *   · **只放宽等待预算，不放宽断言**：一条都红照红，本模块只决定「等多久」。
 *   · 预算 = 基准 × 负载系数；负载系数 = clamp(1 + 2 × (loadavg1 / CPU 数), 1, 上限)。
 *   · 上限默认 3（最坏 3 倍基准）⇒ 机器越挤，等得越久，但不会无限等。
 *   · 环境变量 `${LOAD_BUDGET_FACTOR_ENV}` 可强制系数（CI/复现/契约测试用），
 *     取值同样被夹在 [1, 上限] 内 ⇒ 覆盖不了「放大到无限」。
 *   · 判「真红」的方向**一点没松**：夹具里「等不到就抛错」的语义原样保留。
 *
 * 纯函数：不读时钟、不做 IO ⇒ 同一份输入永远算出同一份预算，便于夹具直测。
 * 零相对 import（与 scripts/lib/*.ts 同纪律：那份目录里的模块被 node 类型剥离与 ts-jest 两侧消费）。
 */

import os from 'os';

/** 负载系数的环境覆盖键（强制系数用；取值被夹在 [1, 上限] 内）。 */
export const LOAD_BUDGET_FACTOR_ENV = 'STRATIX_LOAD_BUDGET_FACTOR';

/** 负载系数上限（默认 3）：机器越挤等得越久，但封顶。 */
export const LOAD_BUDGET_MAX_FACTOR = 3;

export interface LoadBudgetInput {
  /** 基准预算（毫秒）—— 机器空闲时的等待上限。 */
  readonly baseMs: number;
  /** 负载系数上限（默认 `${LOAD_BUDGET_MAX_FACTOR}`）。 */
  readonly maxFactor?: number;
  /** 1 分钟负载均值（默认取本机；注入便于夹具直测）。 */
  readonly loadavg1?: number;
  /** CPU 核数（默认取本机；注入便于夹具直测）。 */
  readonly cpuCount?: number;
  /** 环境覆盖值（默认读 `process.env`；注入便于夹具直测）。 */
  readonly envFactor?: string | undefined;
}

export interface LoadBudget {
  /** 基准预算（毫秒）。 */
  readonly baseMs: number;
  /** 实际用的负载系数（≥1）。 */
  readonly factor: number;
  /** 预算上限（毫秒）= baseMs × factor。 */
  readonly budgetMs: number;
  /** 参与计算的 1 分钟负载均值。 */
  readonly loadavg1: number;
  /** 参与计算的 CPU 核数。 */
  readonly cpuCount: number;
  /** 系数来源：环境强制 / 负载推算 / 兜底下限。 */
  readonly source: 'env' | 'loadavg' | 'floor';
}

function clamp(value: number, min: number, max: number): number {
  if (Number.isNaN(value)) return min;
  return Math.min(max, Math.max(min, value));
}

/**
 * 算一份负载感知预算。
 *
 * @param input 基准与采样点（均可注入，便于夹具直测）
 * @returns 预算与系数来源
 */
export function resolveLoadBudget(input: LoadBudgetInput): LoadBudget {
  const baseMs = Math.max(0, input.baseMs);
  const maxFactor = clamp(input.maxFactor ?? LOAD_BUDGET_MAX_FACTOR, 1, LOAD_BUDGET_MAX_FACTOR);
  const loadavg1 = input.loadavg1 ?? os.loadavg()[0] ?? 0;
  const cpuCount = Math.max(1, input.cpuCount ?? os.cpus().length ?? 1);

  const rawEnv = input.envFactor ?? process.env[LOAD_BUDGET_FACTOR_ENV];
  const envFactor = rawEnv === undefined || rawEnv === '' ? null : Number(rawEnv);
  if (envFactor !== null && Number.isFinite(envFactor)) {
    const factor = clamp(envFactor, 1, maxFactor);
    return {
      baseMs,
      factor,
      budgetMs: Math.round(baseMs * factor),
      loadavg1,
      cpuCount,
      source: 'env',
    };
  }

  // 负载压力：1 分钟负载均值摊到每核。机器 20 核、loadavg 20 ⇒ 压力 1.0。
  const pressure = Math.max(0, loadavg1) / cpuCount;
  const factor = clamp(1 + 2 * pressure, 1, maxFactor);
  return {
    baseMs,
    factor,
    budgetMs: Math.round(baseMs * factor),
    loadavg1,
    cpuCount,
    source: factor > 1 ? 'loadavg' : 'floor',
  };
}

/** 把预算渲染成一行人话（进报错文案 / 报告）。 */
export function formatLoadBudget(budget: LoadBudget): string {
  return [
    `基准 ${budget.baseMs}ms`,
    `系数 ${budget.factor.toFixed(2)}`,
    `上限 ${budget.budgetMs}ms`,
    `来源 ${budget.source}`,
    `负载 ${budget.loadavg1.toFixed(2)}/${budget.cpuCount}核`,
  ].join(' · ');
}

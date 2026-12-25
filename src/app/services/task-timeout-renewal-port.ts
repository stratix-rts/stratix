/**
 * 补授权受理联动墙钟续期的**端口契约与登记处**（@since task_1798167182871_1 · mission_1798081877280_37 R1）。
 *
 * ============ 为什么需要它（事故实证）============
 * task_1798078110915_12：10:11 起跑 60min 硬顶 → 10:49 worker 走合同提问回路请扩域 →
 *   11:05:15 父会话 steer 补授权受理（path-authorizations.jsonl at=1798081515532）→
 *   11:08:31 墙钟到点杀进程（存活 3596661ms ≈ timeout-ms 3596490）。
 *   补授权**只改合同不刷新墙钟预算** ⇒ 扩域后仅剩 3.5 分钟，worker 刚拿到 granted 回执开始落码即死。
 *
 * ============ 本模块的职责边界============
 *   - **只定契约与登记处**，不算续期量、不碰墙钟：续期量的口径（既有 timeout-ms 为下限）
 *     与「走既有 extendTaskTimeout 路径」的实现都在 app 层 task-service 里
 *     （单一事实源：本仓只有那一份墙钟语义）。
 *   - **登记处按 store 实例索引**（WeakMap）：组合根里可能同时存在多份执行环
 *     （渲染侧 / service 侧各一），按 store 认人 ⇒ 补授权受理的那个进程只会续自己那份墙钟。
 *     WeakMap ⇒ 进程退出即回收，不留悬挂引用（perf 硬约束：资源要清理）。
 *   - **零 IO、零 Node 内建**：本模块被 app 层 task-service 静态 import，而 task-service 在
 *     浏览器 client 静态 import 图上 ⇒ 这里不许出现 fs / path / 子进程。
 *
 * 禁止事项：
 *   1. 在本模块里另起计时器 / 另算到期时刻 —— 墙钟与兜底巡检共用同一绝对到期时刻（B-2），
 *      续期必须走 task-service 的 `extendTaskTimeout`（它才拿得到在飞轮次的续期句柄）。
 *   2. 在本模块里改任务状态 —— 状态写一律走 task-service（裁决在 core 是铁律）。
 */

import type { TaskStatus } from '../../core/types';

/** 续期请求（补授权受理方给的口）。 */
export interface TaskTimeoutRenewalRequest {
  /** 目标任务 id。 */
  readonly taskId: string;
  /** 续期理由（进墙钟延长审计的 reason 字段；受理方保证它满足长度门）。 */
  readonly reason: string;
  /** 谁授权的（driver 名 / 用户标识）。 */
  readonly by: string;
}

/** 续期结果（失败面装进 code，不抛 —— 与同族受理面同一设计口径）。 */
export type TaskTimeoutRenewalOutcome =
  | {
      readonly ok: true;
      readonly taskId: string;
      /** 受理续期那一刻的相位（只有 running 受理 ⇒ 恒 'running'）。 */
      readonly taskStatus: TaskStatus;
      /** 续期前的绝对到期时刻（epoch ms）。 */
      readonly oldDeadlineAt: number;
      /** 续期后的绝对到期时刻（epoch ms；= old + addedMs）。 */
      readonly newDeadlineAt: number;
      /** 实际加上的毫秒（已被单次上限夹紧 ⇒ ≤ appliedMs）。 */
      readonly addedMs: number;
      /** 期望加上的毫秒（= max(既有 timeout-ms, 已开工墙钟消耗)；夹紧前的口径值）。 */
      readonly requestedMs: number;
      /** 是否被单次上限夹紧（true ⇒ 实际加上的是上限值，不是口径值）。 */
      readonly clamped: boolean;
      readonly at: number;
    }
  | {
      readonly ok: false;
      readonly taskId: string;
      /** not-found：任务不存在；not-running：只有 running 受理；no-deadline：未开工或无硬超时；
       *  invalid-input：续期量 / 理由不合法。 */
      readonly code: 'not-found' | 'not-running' | 'no-deadline' | 'invalid-input';
      readonly taskStatus: TaskStatus | null;
      readonly message: string;
    };

/** 续期端口（生产实现 = app 层 task-service；单测可注入替身）。 */
export type TaskTimeoutRenewalPort = (
  request: TaskTimeoutRenewalRequest,
) => Promise<TaskTimeoutRenewalOutcome>;

/** 按 store 实例索引的端口登记处（WeakMap ⇒ 随 store 回收，无悬挂引用）。 */
const portsByStore = new WeakMap<object, TaskTimeoutRenewalPort>();

/**
 * 登记一个 store 的续期端口（生产路径：app 层 task-service 构造时自登记）。
 * 后登记的覆盖先登记的（同 store 只留一份执行环语义）。
 *
 * 防御：store 不是对象（undefined / null / 其它原始值）⇒ **no-op**（不登记、不抛）。
 *   why：`WeakMap.set` 对非对象键直接抛 TypeError（`Invalid value used as weak map key`），
 *   而「最小 TaskService 构造」路径（测试夹具、部分只读工具面）拿不到 store ——
 *   此时**没有可登记的执行环**（= 没有墙钟可续），语义上等同于 `resolve` 的 `get ?? null`：
 *   补授权受理面照样受理，只是留痕 `skipped / no-port`，不该把整个构造炸掉。
 *   续期既有行为零变化：有 store 时仍是「后登记覆盖先登记」。
 */
export function registerTaskTimeoutRenewalPort(
  store: object | null | undefined,
  port: TaskTimeoutRenewalPort,
): void {
  if (store === null || store === undefined || typeof store !== 'object') {
    return;
  }
  portsByStore.set(store, port);
}

/** 取某个 store 的续期端口；没登记 ⇒ null（= 本进程没有墙钟续期执行环，如实说不知道）。 */
export function resolveTaskTimeoutRenewalPort(store: object): TaskTimeoutRenewalPort | null {
  return portsByStore.get(store) ?? null;
}

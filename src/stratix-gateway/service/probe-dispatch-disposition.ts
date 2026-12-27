/**
 * 文件职责：**失联探测 timeout 判定后的自动处置节点**（probe-dispatch 处置链，
 *   @since task_1798378584096_10）——
 *   探测器（`probe-dispatch.ts`）只观测 + 直投；本模块是直投的**接收端之一**：
 *   收到 `type === 'timeout'` 的失联事件后，把那条仍写着 running 的任务**自动落 failed**，
 *   不再等执行环 / 传输层看门狗（零事件 run 超过 idle 阈值 ⇒ 任务不无限 running）。
 *
 * why 走 `failTask` 这一条窄口（而不是另写一套改派机制）：
 *   ① 失败前缀 `空闲超时：` 是引擎已有的 `idle_timeout` 分类码判据（前缀即判据，
 *      `@stratix-rts/task-engine` 的 taskFailureCode 前缀表）—— 处置结果沿既有
 *      `task.failed` 事件进总线的下游（检查点留痕 / mission 处置链）自动承接；
 *   ② `idle_timeout` 在 mission 的运营死因改道词表里（OPERATIONAL_FAILURE_CODES）
 *      —— 失败落地后改道链按既有判据自行裁决，本模块**不越权改 mission 相位**；
 *   ③ 处置结果（判定证据 + 动作）先写**检查点留痕**再落失败 —— 事后查得出
 *      「谁在哪一拍、凭什么判死」。
 *
 * 改道策略（policy，配置面透传）：`'fail'`（缺省）= 只落失败；`'reassign'` = 意图改派 ——
 *   留痕文案写明改派意图，**动作仍是 failTask**（改派由既有 idle_timeout 改道链承接；
 *   本模块不直接改 mission 相位，避免与改道链双结算）。
 *
 * 幂等：任务不存在 / 已终态 ⇒ skipped（不重判）；同一事件的 task_id 在节点生命周期内
 *   只处置一次（闭包防重表）。
 *
 * 禁止事项：
 *   1. 不改探测器判定逻辑 / 事件形状（`probe-dispatch.ts` 零改动）；
 *   2. 不直接改 mission 相位（cancel / defer / reopen 都不是本模块的权）—— 只留痕 + failTask；
 *   3. 处置抛错只 warn 不上抛 —— 本节点跑在 deliver 直投路径上，抛错会被探测器的
 *      重试 / 死信面当成「投递失败」，处置失败不该污染必达通知的判定。
 *
 * @since task_1798378584096_10
 */

import { isTerminalTaskStatus } from './retained-workspace-reclaim';
import type { LostContactEvent } from './probe-dispatch';

/** 处置节点观测的任务行（WorldState.tasks 的窄投影；只读它要判的字段）。 */
export interface DispositionTaskView {
  readonly id: string;
  readonly status: string;
  readonly missionId?: string | null;
}

/** 处置节点的依赖（组合根 / 测试注入；全部窄口，与 orphan-task-reconcile 同款纪律）。 */
export interface LostContactTimeoutDispositionOptions {
  /** 世界态快照读口（生产 = store.getState；测试 = 夹具函数）。 */
  readonly getState: () => { readonly tasks?: readonly DispositionTaskView[] };
  /**
   * 写：把任务落 failed（core 的任务写面；`failTask(taskId, reason)`）。
   * 返回落好的任务行（null = 任务不在 / 相位没走动 ⇒ skipped）。
   * core 的实现是同步返回；注入口兼容同步值与 Promise（宿主形态各异，不猜）。
   */
  readonly failTask: (taskId: string, reason: string) => Promise<unknown> | unknown;
  /**
   * 检查点留痕口（可选；生产 = service.mission.checkpointMission 的惰性窄口）。
   * 静默记账面：缺席 = 没有编组留痕面，只落失败（不留痕不挡处置）。
   */
  readonly checkpoint?: (missionId: string, note: string) => unknown;
  /** 失败理由前缀（缺省 `空闲超时：` —— 引擎 idle_timeout 分类码的判据前缀，逐字不改）。 */
  readonly failurePrefix?: string;
  /** 改道策略：`'fail'`（缺省）= 只落失败；`'reassign'` = 留痕写改派意图（动作仍是 failTask）。 */
  readonly policy?: 'fail' | 'reassign';
  /** 日志口（处置动作一行一条；缺省丢弃）。 */
  readonly logger?: (line: string) => void;
}

/** 处置节点（只暴露 handle —— 事件进来，动作出去；无定时器面）。 */
export interface LostContactTimeoutDispositionNode {
  /**
   * 处置一条失联事件（只认 `type === 'timeout'`；其它类型原样跳过）。
   * 返回动作：`failed` = 落了失败；`skipped` = 没处置（事件类型不符 / 任务不在 /
   *   已终态 / 重复事件）；处置抛错同样按 skipped 口径返回（不重抛 —— 直投路径不挡巡检）。
   */
  handle(event: LostContactEvent): { action: 'failed' | 'skipped'; reason?: string };
}

/** 缺省失败前缀：引擎 idle_timeout 分类码的判据前缀（`空闲超时：` 全角冒号、串首）。 */
export const PROBE_TIMEOUT_FAILURE_PREFIX = '空闲超时：';

/**
 * 失败理由（写进 failed.output 首句 ⇒ 分类码反推的判据串 + 判定证据）。
 * 证据口径：最后活动时刻 + 判定时刻两个时间戳都带上 —— 事后查得出是哪一拍、
 *   凭什么判死（判定证据随任务行与检查点留痕双面可查）。
 */
function timeoutFailureReason(
  prefix: string,
  event: LostContactEvent,
  policy: 'fail' | 'reassign'
): string {
  const evidence =
    `失联探测判定 timeout（最后活动=${event.last_activity_at ?? '未知'}，` +
    `判定时刻=${event.detected_at}，任务=${event.task_id}）`;
  const intent =
    policy === 'reassign'
      ? '；处置策略=reassign：按派单时改道策略自动改派，由既有空闲超时改道链承接'
      : '';
  return `${prefix}${evidence}${intent}`;
}

/**
 * 检查点留痕文案（先于 failTask 落 —— 留痕是「判死的证据」，失败行是「判死的结果」）。
 * 句式避开 lineage 的 BLOCKING_CHECKPOINT_RULES 词表（不冒充需求门 / 角色任务失败 /
 *   基础设施相位失败等既有语义）。
 */
function dispositionCheckpointNote(
  event: LostContactEvent,
  action: 'fail' | 'reassign'
): string {
  const actionText =
    action === 'reassign'
      ? 'reassign（按改道策略改派，由既有 idle_timeout 改道链承接）'
      : 'fail（落 failed，idle_timeout 分类码）';
  return (
    `失联处置（timeout）：任务 ${event.task_id} 判定超时失联` +
    `（最后活动=${event.last_activity_at ?? '未知'}，判定时刻=${event.detected_at}）` +
    `⇒ 处置动作=${actionText}`
  );
}

/** 收编失联事件处置节点（组合根 / 测试装配）。 */
export function createLostContactTimeoutDispositionNode(
  options: LostContactTimeoutDispositionOptions
): LostContactTimeoutDispositionNode {
  const prefix = options.failurePrefix ?? PROBE_TIMEOUT_FAILURE_PREFIX;
  const policy = options.policy ?? 'fail';
  const logger = options.logger ?? ((): void => undefined);
  // 同一节点生命周期内，一条任务只处置一次（探测器一拍可能对同一任务重复直投 ——
  //   timeout / stalled 互不排斥；防重表让第二次起全部 skipped，不重复写终态面）。
  const handled = new Set<string>();

  return {
    handle(event: LostContactEvent): { action: 'failed' | 'skipped'; reason?: string } {
      try {
        // 只认 timeout 判据：stalled / session_vanished 的处置语义不在本单范围
        //   （stalled 是「疑似慢」，session_vanished 的收口归 orphan-task-reconcile）。
        if (event.type !== 'timeout') {
          return { action: 'skipped', reason: `事件类型 ${event.type} 不在 timeout 处置范围` };
        }
        // 事件不带 missionId（探测器形状如此）⇒ 必须 getState 查任务行再取，查不到就跳过。
        const task = (options.getState().tasks ?? []).find((item) => item.id === event.task_id);
        if (!task) {
          return { action: 'skipped', reason: '任务不在世界态（已收口或换代）' };
        }
        if (isTerminalTaskStatus(task.status)) {
          return { action: 'skipped', reason: `任务已是终态（${task.status}）` };
        }
        if (handled.has(event.task_id)) {
          return { action: 'skipped', reason: '同节点已处置过该任务（幂等防重）' };
        }
        handled.add(event.task_id);

        // ① 先留痕（判定证据：stalled/timeout 时间戳随检查点落编组账），再落失败。
        const note = dispositionCheckpointNote(event, policy);
        if (task.missionId && options.checkpoint) {
          try {
            options.checkpoint(task.missionId, note);
          } catch (error) {
            logger(
              `[probe-disposition] 检查点留痕失败（mission=${task.missionId}，任务=${event.task_id}）：` +
                `${error instanceof Error ? error.message : String(error)}`
            );
          }
        }

        // ② 落 failed：前缀 `空闲超时：` ⇒ 引擎反推出 idle_timeout 分类码 ⇒
        //    task.failed 事件沿总线进既有处置链（留痕 / 改道裁决）。
        const reason = timeoutFailureReason(prefix, event, policy);
        const settled = options.failTask(event.task_id, reason);
        if (settled instanceof Promise) {
          // 宿主给了异步写口：只盯失败面（成功与否由宿主写口自己负责），不挡调用方。
          void settled.catch((error: unknown) => {
            logger(
              `[probe-disposition] 异步落失败失败（任务=${event.task_id}）：` +
                `${error instanceof Error ? error.message : String(error)}`
            );
          });
        }
        logger(
          `[probe-disposition] 失联处置：任务 ${event.task_id} 已按 timeout 判据落 failed` +
            `${task.missionId ? `（编组=${task.missionId}，已留痕）` : ''}`
        );
        return { action: 'failed' };
      } catch (error) {
        // 处置抛错只 warn 不上抛：本节点跑在 deliver 直投路径上，抛错会被探测器的
        //   重试 / 死信面当成「投递失败」—— 处置失败不污染必达通知的判定。
        logger(
          `[probe-disposition] 处置异常（任务=${event.task_id}）：` +
            `${error instanceof Error ? error.message : String(error)}`
        );
        return { action: 'skipped', reason: '处置抛错（已记日志，不上抛）' };
      }
    },
  };
}

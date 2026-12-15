/**
 * 投递层排队语义（steer 投递 R3，事故 task_1797355588435_1）。
 *
 * 事故形状：stratix_task_steer 受理回执 mode=resume 正常，但投递侧 `mcode exec --session <id>`
 * 被 CLI 拒：`Session already has an active Turn. Use queue send to deliver the message after it.`
 * ⇒ 既有路径把这条「CLI 不肯投递」当成了进程死亡收尾（failed(cli_error)），任务被冤杀。
 *
 * 修复口径（只动投递层，零词汇表改动）：
 *   1. **排队语义**：投递遇到「会话有活跃回合」形状的拒绝 ⇒ 不判死任务，指令进入
 *      投递层等待队列，按受控节奏重试投递，直到 CLI 侧活跃回合结算（或等待窗口耗尽）；
 *      排队/等待/重投都不是投递失败，任务全程保持 running。
 *   2. **失败不上收尾**：投递类失败绝不升格 failed —— 记结构化事件留现场；
 *      进程崩溃类（spawn_failed / nonzero_exit / timeout / idle_timeout / output_budget_exceeded /
 *      rate_limited / aborted / cli_error）在**没有**排队现场时走既有失败收尾，逐字不动。
 *
 * why 纯函数模块：判定逻辑不依赖执行现场（不 import transport / task-service 的运行时），
 *   事故形状直接钉进单测（错误文本逐字匹配），执行侧只消费判定结果。
 */

import type { TransportErrorCode, TransportEvent } from './cli-transport/transport';

/**
 * 错误形状判定（投递类 busy 拒绝的**指纹**）。
 *
 * 来源（实测）：minimax mcode（@minimax-ai/code 0.8.x，`mcode exec --session` resume
 * 遇会话有活跃回合时）ACP 层拒绝体：
 *   `Session already has an active Turn. Use queue send to deliver the message after it.`
 *   —— 错误码族 `local_session_busy`。0.8.8 的变体补了重试语义（`...Retry with queueing enabled...`）。
 */
export const TASK_DELIVERY_BUSY_PATTERNS: readonly string[] = [
  'Session already has an active Turn.',
  'Use queue send to deliver the message after it.',
  'Retry with queueing enabled',
  'local_session_busy',
];

/**
 * 投递层等待节奏：指数退避，窗口**有界**（1s → 2s → 4s → 8s 封顶 ×
 * {@link TASK_DELIVERY_RETRY_MAX_ATTEMPTS} 次 ≈ 1.5 分钟量级）——
 * 任务硬超时仍是最终兜底；这里绝不造第二个无界时钟。
 */
export const TASK_DELIVERY_RETRY_BASE_DELAY_MS = 1000;
/** 退避倍率（1s → 2s → 4s → 8s 封顶）。 */
export const TASK_DELIVERY_RETRY_BACKOFF_FACTOR = 2;
/** 封顶等待间隔（毫秒）。 */
export const TASK_DELIVERY_RETRY_MAX_DELAY_MS = 8000;
/** 重试上限 —— 达到后放弃本轮排队：指令退回受理表待下一拍重投，任务保持 running（绝不判死）。 */
export const TASK_DELIVERY_RETRY_MAX_ATTEMPTS = 12;

/**
 * 某条 error 事件是不是「会话有活跃回合」形状的投递拒绝。
 *
 * 口径：**码是进程存活类**（`nonzero_exit` / `cli_error` —— mcode 拒投递后以非 0 退出，
 * runtime 把 stderr 的报错尾巴译成这两档），**且错误文本命中 busy 指纹**。
 * 句子主体逐字为主串匹配 ⇒ 普通报错一个字不沾。
 */
export function isDeliveryBusyRejection(
  code: TransportErrorCode,
  message: string,
  evidence?: string
): boolean {
  if (code !== 'nonzero_exit' && code !== 'cli_error') return false;
  return matchesBusyText(`${message}\n${evidence ?? ''}`);
}

/**
 * busy 文本指纹匹配（错误信息 + 可选的原始证据一起过）。
 * 大小写不敏感 —— CLI 升级改了句式大小写也不至于漏判；句子主体逐字为主串匹配。
 */
function matchesBusyText(text: string): boolean {
  return TASK_DELIVERY_BUSY_PATTERNS.some((pattern) =>
    text.toLowerCase().includes(pattern.toLowerCase())
  );
}

/**
 * 投递层排队等待簿记（执行侧的等待重投循环用它记账）。
 * 封装「已试了几次 / 下一次等多久 / 窗口关了没」 —— 执行侧只管 sleep 与重投。
 */
export class TaskDeliveryQueueWait {
  private attempts = 0;
  private totalDelayMs = 0;

  /** 已发起的重试次数（不含首次被拒的那次投递）。 */
  get attemptCount(): number {
    return this.attempts;
  }

  /** 已累计的等待时长（毫秒）。 */
  get waitedMs(): number {
    return this.totalDelayMs;
  }

  /** 等待窗口还有没有剩余额度（false = 窗口耗尽，该放弃本轮排队了）。 */
  get hasBudget(): boolean {
    return this.attempts < TASK_DELIVERY_RETRY_MAX_ATTEMPTS;
  }

  /** 记一次重试，返回本次要等多久（毫秒）。 */
  nextDelay(): number {
    this.attempts += 1;
    const delay = Math.min(
      TASK_DELIVERY_RETRY_BASE_DELAY_MS * TASK_DELIVERY_RETRY_BACKOFF_FACTOR ** (this.attempts - 1),
      TASK_DELIVERY_RETRY_MAX_DELAY_MS
    );
    this.totalDelayMs += delay;
    return delay;
  }
}

/**
 * 投递循环的**重投裁决**：执行环的 error 分支据此决定「排队重投」还是「既有失败收尾」。
 *
 * - `redeliver = true` 且 `preserveRunning = false`：busy 拒绝 → 有界等待后**重投同一条
 *   指令**（resume / restart 语义原样保留）。指令不丢、任务保持 running。
 * - `redeliver = true` 且 `preserveRunning = true`：**已在排队等待中**又遇到别的错误
 *   （重投时进程起不来 / 抖动）⇒ 同样有界等待后重投 —— 已认定投递层暂时收不了这条
 *   指令，就不能再让一次偶发崩溃把它冤杀（窗口仍是同一个，总额度不追加）。
 * - `redeliver = false`：进程崩溃类错误且此前没有排队现场 → 调用方走既有失败收尾，逐字不动。
 */
export interface DeliveryRedeliveryPlan {
  readonly redeliver: boolean;
  readonly preserveRunning: boolean;
}

/**
 * 投递循环 error 分支的裁决。
 *
 * @param wait 本轮已用的排队等待簿记（null = 还没进过等待循环）。
 * @param event 当前的 error 事件。
 */
export function planDeliveryRedelivery(
  wait: TaskDeliveryQueueWait | null,
  event: Extract<TransportEvent, { type: 'error' }>
): DeliveryRedeliveryPlan {
  if (isDeliveryBusyRejection(event.code, event.message, event.evidence)) {
    return { redeliver: true, preserveRunning: false };
  }
  // 已在等待循环里 ⇒ 之前已认定投递层暂时收不了指令；换形状的失败也保持 running 续等，
  // 窗口耗尽由调用方收口（指令退回受理表，任务保持 running）。
  if (wait !== null) return { redeliver: true, preserveRunning: true };
  return { redeliver: false, preserveRunning: false };
}

/** busy 排队时给会话写的结构化 step 标签（留证口径与「已追加指令」同型）。 */
export const TASK_DELIVERY_QUEUED_STEP_LABEL = '追加指令进入等待队列';

/**
 * 重投窗口耗尽时的结构化 step 标签。
 * 此刻执行侧把指令退回受理表（同 mode 原样入表）—— 当前 worker 回合收尾的 error{aborted}
 * 会按既有 steer 接手链再起一轮续投；任务全程保持 running，绝不判死。
 */
export const TASK_DELIVERY_GIVE_UP_STEP_LABEL = '追加指令重投窗口耗尽';

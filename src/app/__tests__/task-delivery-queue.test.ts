/**
 * 投递层排队语义单测（steer-race-queue R4，事故 task_1797355588435_1）。
 *
 * 三个钉子（任务原文点名的三件）：
 *   ① 事故形状：busy 拒绝 ⇒ 判定命中排队（redeliver=true、不进失败收尾）；
 *   ② 非 busy 错误照旧收尾的回归钉（判定不命中 ⇒ 调用方走既有失败收尾）；
 *   ③ 退避节奏有界：重试 ≤ 12 次，间隔 1s → 2s → 4s → 8s 封顶，总窗口 ≈ 1.5 分钟量级。
 */

import {
  isDeliveryBusyRejection,
  planDeliveryRedelivery,
  TaskDeliveryQueueWait,
  TASK_DELIVERY_BUSY_PATTERNS,
  TASK_DELIVERY_GIVE_UP_STEP_LABEL,
  TASK_DELIVERY_QUEUED_STEP_LABEL,
  TASK_DELIVERY_RETRY_MAX_ATTEMPTS,
} from '../services/task-delivery-queue';
import type { TransportEvent } from '../services/cli-transport/transport';

/** 事故原文（2026-12-16 minimax mcode `mcode exec --session` resume 被拒的 stderr 尾巴）。 */
const BUSY_LINE =
  'Session already has an active Turn. Use queue send to deliver the message after it.';

/** 事故形状的 error 事件（码是进程存活类 nonzero_exit —— mcode 拒投递后非 0 退出）。 */
const busyError = (code: 'nonzero_exit' | 'cli_error' = 'nonzero_exit', evidence?: string) =>
  ({
    type: 'error',
    code,
    message: BUSY_LINE,
    ...(evidence !== undefined ? { evidence } : {}),
  }) as Extract<TransportEvent, { type: 'error' }>;

describe('投递层 busy 指纹：事故形状 ⇒ 命中排队，不进失败收尾', () => {
  test('事故原文逐字 + nonzero_exit ⇒ redeliver=true、preserveRunning=false', () => {
    expect(planDeliveryRedelivery(null, busyError('nonzero_exit'))).toEqual({
      redeliver: true,
      preserveRunning: false,
    });
  });

  test('事故原文 + cli_error（runtime 把 stderr 尾巴译成 cli_error 时）同样命中', () => {
    expect(planDeliveryRedelivery(null, busyError('cli_error'))).toEqual({
      redeliver: true,
      preserveRunning: false,
    });
  });

  test('上游证据（evidence）带 busy 指纹也命中（message 只有泛化文案的形状）', () => {
    expect(
      isDeliveryBusyRejection('nonzero_exit', 'CLI 执行失败', BUSY_LINE)
    ).toBe(true);
    expect(
      planDeliveryRedelivery(null, busyError('nonzero_exit', BUSY_LINE)).redeliver
    ).toBe(true);
  });

  test('四条指纹各自独立命中（0.8.8 的 queueing 变体 / 错误码族原文）', () => {
    for (const pattern of TASK_DELIVERY_BUSY_PATTERNS) {
      expect(
        isDeliveryBusyRejection('nonzero_exit', pattern)
      ).toBe(true);
    }
  });

  test('已在排队现场再次 busy ⇒ 仍重投、任务保持 running（preserveRunning=false 也是不判死）', () => {
    const wait = new TaskDeliveryQueueWait();
    const plan = planDeliveryRedelivery(wait, busyError());
    expect(plan.redeliver).toBe(true);
    expect(plan.preserveRunning).toBe(false);
  });
});

describe('非 busy 错误照旧收尾的回归钉', () => {
  test.each(['spawn_failed', 'timeout', 'idle_timeout', 'output_budget_exceeded', 'rate_limited', 'aborted'] as const)(
    '失败码 %s：即使文案偶然带 busy 字样也不命中（无排队现场 ⇒ redeliver=false 走既有收尾）',
    (code) => {
      expect(
        isDeliveryBusyRejection(code, `${BUSY_LINE}（伪装文案）`)
      ).toBe(false);
      const plan = planDeliveryRedelivery(
        null,
        { type: 'error', code, message: BUSY_LINE } as Extract<TransportEvent, { type: 'error' }>
      );
      expect(plan).toEqual({ redeliver: false, preserveRunning: false });
    }
  );

  test('nonzero_exit / cli_error 但文案是普通报错 ⇒ 不命中（照旧收尾）', () => {
    expect(isDeliveryBusyRejection('nonzero_exit', 'boom: exit code 1')).toBe(false);
    expect(isDeliveryBusyRejection('cli_error', 'Model is unavailable.')).toBe(false);
    expect(
      planDeliveryRedelivery(null, {
        type: 'error',
        code: 'nonzero_exit',
        message: 'boom: exit code 1',
      } as Extract<TransportEvent, { type: 'error' }>)
    ).toEqual({ redeliver: false, preserveRunning: false });
  });

  test('大小写变体也命中（指纹匹配大小写不敏感，句子主体逐字为主串匹配）', () => {
    expect(
      isDeliveryBusyRejection('nonzero_exit', 'session already has an active turn.')
    ).toBe(true);
  });
});

describe('排队现场内的换形失败：保持 running 续等，窗口不追加', () => {
  test('已在等待循环里又遇 spawn_failed ⇒ redeliver=true + preserveRunning=true', () => {
    const wait = new TaskDeliveryQueueWait();
    expect(
      planDeliveryRedelivery(wait, {
        type: 'error',
        code: 'spawn_failed',
        message: 'binary 不见了',
      } as Extract<TransportEvent, { type: 'error' }>)
    ).toEqual({ redeliver: true, preserveRunning: true });
  });

  test('窗口耗尽后（wait 无预算）busy 也只能 redeliver=true，但调用方以 hasBudget 收口放弃', () => {
    const wait = new TaskDeliveryQueueWait();
    while (wait.hasBudget) wait.nextDelay();
    expect(wait.hasBudget).toBe(false);
    // 判定器只管裁决；「窗口关了」是调用方（执行侧）以 hasBudget 主动收口的口径。
    expect(planDeliveryRedelivery(wait, busyError()).redeliver).toBe(true);
  });
});

describe('退避节奏有界（≤12 次）', () => {
  test('重试上限 = 12（模块常量逐字断言）', () => {
    expect(TASK_DELIVERY_RETRY_MAX_ATTEMPTS).toBe(12);
  });

  test('节奏 1s → 2s → 4s → 8s 封顶；第 12 次后窗口关闭', () => {
    const wait = new TaskDeliveryQueueWait();
    const delays: number[] = [];
    while (wait.hasBudget) delays.push(wait.nextDelay());
    expect(delays).toEqual([1000, 2000, 4000, 8000, 8000, 8000, 8000, 8000, 8000, 8000, 8000, 8000]);
    expect(wait.attemptCount).toBe(12);
    expect(wait.hasBudget).toBe(false);
  });

  test('总等待窗口 ≈ 1.5 分钟量级（77s = 1+2+4+8×9 秒），绝不造第二个无界时钟', () => {
    const wait = new TaskDeliveryQueueWait();
    let total = 0;
    let attempts = 0;
    while (wait.hasBudget) {
      total += wait.nextDelay();
      attempts += 1;
    }
    expect(attempts).toBe(TASK_DELIVERY_RETRY_MAX_ATTEMPTS);
    // 1s + 2s + 4s + 8s×9 = 79s ≈ 1.3 分钟量级。
    expect(total).toBe(79_000);
    expect(total).toBeLessThanOrEqual(12 * TASK_DELIVERY_RETRY_MAX_ATTEMPTS * 1000);
  });

  test('结构化 step 标签是常量（排队留证与耗尽收口共用同一口径）', () => {
    expect(TASK_DELIVERY_QUEUED_STEP_LABEL).toBe('追加指令进入等待队列');
    expect(TASK_DELIVERY_GIVE_UP_STEP_LABEL).toBe('追加指令重投窗口耗尽');
  });
});

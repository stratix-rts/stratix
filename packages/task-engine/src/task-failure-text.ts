/**
 * 文件职责：**任务失败原因文案的纯拼装**（@since task-engine-extract-s2）——
 *   ① 传输层错误码 → 带码的人话（`taskErrorText`：落 failed.output 与库）；
 *   ② 「exit 0 且双路零输出、零会话事件」的静默退出失败原因（`silentExitFailureText`）。
 * 输入：传输层错误码 + 消息；或静默退出的三类证据（cwd / PATH / 存活时长）。
 * 输出：一行失败原因文本。
 * 禁止事项：
 *   1. 写状态 / 发事件 —— 只拼文本，落库由 app 层做；
 *   2. 改文案 —— 前缀与失败码是**契约**：`taskFailureCode`（packages/task-engine/src/result.ts）
 *      靠首句前缀反推失败码，前缀一改 ⇒ 落因判据与文案漂移；
 *   3. 校验错误码 —— 词表外的码原样透出（不抛错、不改写），
 *      词表本身由本模块的 `TASK_ERROR_LABELS` 冻结。
 *
 * why 错误码词表在本包再写一份（app 层 cli-transport/transport.ts 有一份同成员的
 *   `TransportErrorCode`）：引擎包不能反向依赖 app 层传输实现（包内零 app 依赖铁律）
 *   ⇒ 本包持有「码 → 人话」这张表，app 层那条 `TransportErrorCode` 仍是传输实现的词汇表
 *   （两边成员逐字相同，迁移前后调用面零改动；app 侧运行时追加的细分码走 marker-field，
 *   不进本词表 —— 见 result.ts 的 WALL_CLOCK_TIMEOUT_FAILURE_CODE 注释块）。
 *
 * @since v3.11（task_155）起 taskErrorText 在 src/app/services/task-service.ts。
 * @since task-engine-extract-s2 自 src/app/services/task-service.ts 原样迁入本包
 *   （文案与词表逐字不变）。
 */

/**
 * 传输层错误码（任务域的一份词表）—— 与 app 层 cli-transport/transport.ts 的
 * `TransportErrorCode` **成员逐字相同**（八个码，次序一致）。
 *
 * why 引擎包自己持有一份：包内零 app/core 依赖 ⇒ 不能反向 import 传输实现文件。
 *   两边成员相同 ⇒ 既有的 `taskErrorText(code, message)` 调用面（code 来自传输事件）
 *   编译与运行时行为逐字不变。
 */
export type TaskTransportErrorCode =
  /** 子进程拉不起来（binary 不存在 / 无权限）。 */
  | 'spawn_failed'
  /** 调用方主动取消（AbortSignal）。 */
  | 'aborted'
  /** 超过 timeoutMs。 */
  | 'timeout'
  /** 连续 idleTimeoutMs 没有任何 stdout 活动。 */
  | 'idle_timeout'
  /** 输出事件数超过 maxOutputEvents。 */
  | 'output_budget_exceeded'
  /** 进程非 0 退出（CLI 自己失败）。 */
  | 'nonzero_exit'
  /** CLI 在事件流里自报了错误（如模型不存在）。 */
  | 'cli_error'
  /** 上游限流（429 / rate_limit）—— 可分类、可熔断。 */
  | 'rate_limited';

/**
 * 传输层错误码 → 任务失败原因前缀。
 *
 * why 是**前缀**而不是整句：`taskFailureCode`（packages/task-engine/src/result.ts）靠
 *   首句前缀反推失败码 —— 前缀是判据的一半，改了它落因就判错。
 */
export const TASK_ERROR_LABELS: Readonly<Record<TaskTransportErrorCode, string>> = {
  spawn_failed: 'CLI 拉起失败',
  aborted: '已中断',
  timeout: '执行超时',
  idle_timeout: '空闲超时',
  output_budget_exceeded: '输出预算耗尽',
  nonzero_exit: 'CLI 异常退出',
  cli_error: 'CLI 报错',
  rate_limited: 'CLI 触发上游限流',
};

/** 传输层错误 → 任务失败原因（带码的人话，落 failed.output 与库）。 */
export function taskErrorText(code: TaskTransportErrorCode, message: string): string {
  return `${TASK_ERROR_LABELS[code]}：${message}`;
}

/** exit 0 且双路零输出、零会话事件的失败原因；保留定位启动运行时所需的三类证据。 */
export function silentExitFailureText(evidence: {
  readonly cwd: string | null;
  readonly pathValue: string;
  readonly lifetimeMs: number;
}): string {
  const pathDelimiter = process.platform === 'win32' ? ';' : ':';
  const pathEntries = evidence.pathValue.split(pathDelimiter).filter((entry) => entry.length > 0);
  const pathTail = pathEntries.slice(-3).join(pathDelimiter) || '<未设置>';
  return taskErrorText(
    'cli_error',
    `静默退出（exit=0，stdout=0B，stderr=0B，无会话事件）；` +
      `cwd=${evidence.cwd ?? '<未设置>'}；PATH尾部=${pathTail}；` +
      `存活时长=${Math.max(0, Math.round(evidence.lifetimeMs))}ms`,
  );
}

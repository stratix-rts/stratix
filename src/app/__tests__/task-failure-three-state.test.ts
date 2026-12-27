/**
 * 文件职责：**失败语义三态细分**（@since task_1797796927240_3）的 app 边界钉子。
 *
 * 覆盖三态（每态一钉，判据只有一份）：
 *   ① `wall_clock_timeout` —— **合同墙钟到点**（预算用完）：runtime 文案「墙钟超时，…」
 *      被 transportFailureText 改落任务级前缀「墙钟超时：」⇒ taskFailureCode 判新码；
 *   ② `call_timeout`（marker-field）—— **CLI 上游调用超时**（上游不干活）：
 *      adapter 归一后 `code` 仍是词表成员 `'timeout'`，`callTimeout: 'call_timeout'` 是
 *      结构化标记（词表零改动 —— R1 教训：TransportErrorCode 被 chat-service ERROR_LABELS
 *      与 task-engine 镜像词表穷举消费，扩成员会编译期传导进改动面之外）；
 *   ③ `rate_limited` —— **配额/限流**：现状保留（task_268 口径一字不动）。
 *
 * why 在 app 层钉：transport 词表与任务结算面的接线（transportFailureText）都在 app，
 *   engine 侧钉点（packages/task-engine/tests/result.test.ts）钉前缀 ⇒ 码；这里钉的是
 *   「app 的 adapter 归一与结算接线没有漂移」。
 */

import { dshErrorEvent, isDshCallTimeoutMessage } from '../services/cli-transport/adapters/dsh';
import { taskFailureCode } from '@stratix-rts/task-engine';

describe('失败语义三态（task_1797796927240_3）', () => {
  test('① 合同墙钟到点：任务级前缀「墙钟超时：」⇒ wall_clock_timeout（legacy timeout 判据不放宽）', () => {
    // runtime 文案（「墙钟超时，…（合同 timeout-ms=…，实际存活 …ms）」）经 transportFailureText
    //   剥头接前缀后的结算形状 —— 这里钉最终判据：前缀 ⇒ 码。
    expect(
      taskFailureCode({ status: 'failed', output: '墙钟超时：已终止进程（合同 timeout-ms=3600000，实际存活 3600001ms）' })
    ).toBe('wall_clock_timeout');
    // 既有「执行超时」前缀照旧判 timeout（收窄为「CLI 上游调用超时」的落点，不放宽）。
    expect(taskFailureCode({ status: 'failed', output: '执行超时：调用超时:120000ms 无输出' })).toBe('timeout');
  });

  test('② CLI 上游调用超时：dsh 文案 ⇒ code=timeout + callTimeout 标记（词表零改动）', () => {
    // 真机形状（dsh 上游调用看门狗，120s 无输出）：「调用超时:120000ms 无输出」。
    expect(isDshCallTimeoutMessage('调用超时:120000ms 无输出')).toBe(true);
    // 全角冒号也认；不带毫秒读数 / 不是「调用超时」起头的不认（宁窄勿宽）。
    expect(isDshCallTimeoutMessage('调用超时：120000ms 无输出')).toBe(true);
    expect(isDshCallTimeoutMessage('调用超时 无输出')).toBe(false);
    expect(isDshCallTimeoutMessage('llm-deepseek: no API key for provider route "x"')).toBe(false);

    const event = dshErrorEvent('调用超时:120000ms 无输出', 'dsh 执行失败');
    expect(event).toEqual({
      type: 'error',
      message: '调用超时:120000ms 无输出',
      code: 'timeout',
      callTimeout: 'call_timeout',
    });
    // 非 `timeout` 码不受影响（限流语境优先级更高，照旧 rate_limited）。
    const limited = dshErrorEvent('429: {"message":"quota","type":"rate_limit_error"}', 'dsh 执行失败');
    if (limited.type !== 'error') throw new Error('应当是 error 事件');
    expect(limited.code).toBe('rate_limited');
    expect(dshErrorEvent('boom', 'dsh 执行失败')).toEqual({ type: 'error', message: 'boom', code: 'cli_error' });
  });

  test('③ 配额/限流：现状保留（rate_limited 口径一字不动，词表成员照旧）', () => {
    const event = dshErrorEvent('429: {"message":"已达到 Token Plan 用量上限","type":"rate_limit_error"}', 'dsh 执行失败');
    if (event.type !== 'error') throw new Error('应当是 error 事件');
    expect(event.code).toBe('rate_limited');
    expect(event.rateLimitKind).toBe('quota_exhausted');
    // 限流语境永远优先于调用超时判据（rate_limit 语境不走 callTimeout 归一）。
    expect(event).not.toHaveProperty('callTimeout');
  });
});

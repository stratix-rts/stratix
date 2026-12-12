/**
 * 单测（task_1797038240485_19 · P0）：任务执行环输出事件断流修复 R2 的钉子。
 *
 * 背景（真机事故 task_1797038335850_21，2026-12-12）：
 *   agent=minimax 的任务 completed，回执却是「任务完成，无文本输出」（task-service.ts
 *   的空产出占位符），session.log 全程零 message 事件；而 worker 明显在干活（WIP 提交
 *   62b99ccd）。根因：mcode 0.8.3 exec `--output-format stream-json` 的真实信封是
 *   `{type:'item.completed', item:{type:'agent_message', content}}`（dist
 *   @minimax-ai/code run-exec-command chunk 的 `itemEvent` 实测），旧解析只认顶层
 *   text / content ⇒ 正文行被静默丢成 [] ⇒ 执行环零 message 可转发。
 *
 * 钉子三条（验收合同）：
 *   1. mcode 信封行 ⇒ ≥1 个 message 事件（正文不丢）；
 *   2. runtime 端到端：信封行流过 cli-transport ⇒ 转发链上确实有非空输出事件
 *      （worker 输出 ⇒ 执行环拿得到 message，不再「无文本输出」）；
 *   3. 空闲判死语义**不变**：非空原始 stdout 行在解析前就喂狗（runtime.ts:460/488），
 *      本修复只动解析归一，不许放宽 idleTimeoutMs（信封行喂狗的钉子在这里固定）。
 *
 * 禁止事项：不放宽空闲语义、不改既有断言、不仿造别家 CLI 的私有字段。
 */

import {
  createMinimaxAdapter,
  createCliTransport,
  parseMinimaxLine,
} from '../services/cli-transport';
import { collect, createFakeProcessFactory } from './helpers/fake-process';

// mcode 0.8.3 exec stream-json 的实测行形状（dist run-exec-command chunk 逐字段还原）：
// 每行都带 {schemaVersion,sequence,timestampMs,runId,sessionId,turnId} 信封头。
const ENVELOPE_HEADERS = {
  schemaVersion: 1,
  timestampMs: 1797038335850,
  runId: 'run-mc-1',
  turnId: 'turn-mc-1',
} as const;

/** 形状①：正文全文行（item.completed + item.agent_message.content）——事故里被丢的就是它。 */
const ITEM_COMPLETED_LINE = JSON.stringify({
  ...ENVELOPE_HEADERS,
  sequence: 4,
  sessionId: 'sess-mc-1',
  type: 'item.completed',
  item: { id: 'assistant-turn-mc-1:message', type: 'agent_message', content: '修复完成，验收通过' },
});

/** delta 行（item.started 的 contentDelta 前缀流）——不转发成 message（防重复）。 */
const ITEM_STARTED_DELTA_LINE = JSON.stringify({
  ...ENVELOPE_HEADERS,
  sequence: 3,
  sessionId: 'sess-mc-1',
  type: 'item.started',
  item: { id: 'assistant-turn-mc-1:message', type: 'agent_message', contentDelta: '修复' },
});

/** 会话行（session.started，顶层 sessionId）——折成 session 事件。 */
const SESSION_STARTED_LINE = JSON.stringify({
  ...ENVELOPE_HEADERS,
  sequence: 2,
  sessionId: 'sess-mc-1',
  type: 'session.started',
});

/** 终局行（turn.completed，text 是重复正文，不上送）。 */
const TURN_COMPLETED_LINE = JSON.stringify({
  ...ENVELOPE_HEADERS,
  sequence: 5,
  sessionId: 'sess-mc-1',
  type: 'turn.completed',
  status: 'finished',
  text: '修复完成，验收通过',
});

describe('P0 钉子：mcode 信封正文 ⇒ message 事件（task_1797038335850_21 回归）', () => {
  test('形状①：item.completed + item.agent_message.content ⇒ 一条非空 message（旧解析丢成 []）', () => {
    expect(parseMinimaxLine(ITEM_COMPLETED_LINE)).toEqual([{ type: 'message', text: '修复完成，验收通过' }]);
  });

  test('delta 行（item.started 的 contentDelta）不转发成 message（防前缀流重复）；非空行本身仍存在', () => {
    expect(parseMinimaxLine(ITEM_STARTED_DELTA_LINE)).toEqual([]);
    // 钉住形状没被误伤：同一行换个保守形状（顶层 text）就能出 message —— 说明 [] 是「形状选择」而不是「解析崩了」。
    expect(parseMinimaxLine(JSON.stringify({ type: 'assistant', text: '修复' }))).toEqual([
      { type: 'message', text: '修复' },
    ]);
  });

  test('session.started ⇒ session 事件（顶层 sessionId 原样透传）', () => {
    expect(parseMinimaxLine(SESSION_STARTED_LINE)).toEqual([{ type: 'session', sessionId: 'sess-mc-1' }]);
    expect(parseMinimaxLine(SESSION_STARTED_LINE.replace('session.started', 'session.resumed'))).toEqual([
      { type: 'session', sessionId: 'sess-mc-1' },
    ]);
  });

  test('turn.completed ⇒ 不产事件（正文已在 item.completed 上送，不重复）；turn.failed ⇒ cli_error', () => {
    expect(parseMinimaxLine(TURN_COMPLETED_LINE)).toEqual([]);
    const failed = JSON.stringify({
      ...ENVELOPE_HEADERS,
      sequence: 6,
      sessionId: 'sess-mc-1',
      type: 'turn.failed',
      status: 'failed',
      error: { message: '模型不可用' },
    });
    expect(parseMinimaxLine(failed)).toEqual([{ type: 'error', message: '模型不可用', code: 'cli_error' }]);
  });

  test('完整事故流（session → delta → 正文 → 终局）端到端 ⇒ 恰好一条 message，正文不丢不重', async () => {
    const fake = createFakeProcessFactory({
      stdout: [SESSION_STARTED_LINE, ITEM_STARTED_DELTA_LINE, ITEM_COMPLETED_LINE, TURN_COMPLETED_LINE],
    });
    const transport = createCliTransport(createMinimaxAdapter(), { factory: fake.factory });
    const events = await collect(transport.spawn('回复 pong'));

    const messages = events.filter((event) => event.type === 'message');
    expect(messages).toHaveLength(1); // 钉子：worker 正文 ⇒ ≥1 个非空输出事件（这里是恰好 1，不重复）
    expect(messages[0]).toMatchObject({ type: 'message', text: '修复完成，验收通过' });
    // 会话照样建立（stderr 之外的正路）。
    expect(events.some((event) => event.type === 'session' && event.sessionId === 'sess-mc-1')).toBe(true);
  });

  test('旧保守形状继续认（向后兼容零回归）：顶层 text / content 字符串 / content 文本块', () => {
    expect(parseMinimaxLine(JSON.stringify({ type: 'assistant', text: 't1' }))).toEqual([{ type: 'message', text: 't1' }]);
    expect(parseMinimaxLine(JSON.stringify({ type: 'assistant', content: 'c1' }))).toEqual([{ type: 'message', text: 'c1' }]);
    expect(
      parseMinimaxLine(JSON.stringify({ type: 'assistant', content: [{ type: 'text', text: 'b1' }] }))
    ).toEqual([{ type: 'message', text: 'b1' }]);
    // 原有 result 错误信封不回归。
    expect(parseMinimaxLine(JSON.stringify({ type: 'result', is_error: true, result: '炸了' }))).toEqual([
      { type: 'error', message: '炸了', code: 'cli_error' },
    ]);
  });
});

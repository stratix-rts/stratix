/**
 * 守卫测试：**aider 受控折返的过滤行为**（@since task_1797536908460_23）。
 *
 * why 单独一份：折返识别是「认错代价不对称」的判定 —— 把正常回答误认成 JSON 折返会**吞掉**
 *   整段回答（比维持原文糟糕得多），把真折返漏认只是维持今天的整段兜底（不更坏）。
 *   所以口径必须钉死在「恰好只有一个 JSON 对象」上：任何前后缀（哪怕是换行）都降级 plain。
 */

import { parseAiderOutput } from '../aider';

describe('aider 受控折返：恰一 JSON 之外的形状一律降级 plain', () => {
  test('带前后缀（前后注释 / 空白）⇒ 降级 plain（返 []，交回 runtime 整段兜底）', () => {
    expect(parseAiderOutput('好的：{"text":"hi"}')).toEqual([]);
    expect(parseAiderOutput('{"text":"hi"} 以上')).toEqual([]);
    expect(parseAiderOutput('{"text":"hi"}\n尾部一行')).toEqual([]);
    expect(parseAiderOutput('  {"text":"hi"}  ')).toEqual([{ type: 'message', text: 'hi' }]);
  });

  test('多个 JSON 对象 / JSON 数组 / 标量 / 字符串字面量 ⇒ 降级 plain', () => {
    expect(parseAiderOutput('{"text":"a"}{"text":"b"}')).toEqual([]);
    expect(parseAiderOutput('[{"text":"a"}]')).toEqual([]);
    expect(parseAiderOutput('42')).toEqual([]);
    expect(parseAiderOutput('"just a string"')).toEqual([]);
  });

  test('text 字段缺失 / 非字符串值 ⇒ 降级 plain（不臆造字段）', () => {
    expect(parseAiderOutput('{"content":"不认这个字段"}')).toEqual([]);
    expect(parseAiderOutput('{"text":null}')).toEqual([]);
    expect(parseAiderOutput('{"text":123}')).toEqual([]);
    expect(parseAiderOutput('{}')).toEqual([]);
  });

  test('text 为空白串 ⇒ 降级 plain；非空（含首尾空白）⇒ 原值透传', () => {
    expect(parseAiderOutput('{"text":"   "}')).toEqual([]);
    expect(parseAiderOutput('{"text":"\\n  hi  "}')).toEqual([{ type: 'message', text: '\n  hi  ' }]);
  });

  test('认证错误优先级高于折返识别（错误语境不解 JSON）', () => {
    const mixed = 'litellm.AuthenticationError: AuthenticationError: OpenAIException - x\n{"text":"hi"}';
    const events = parseAiderOutput(mixed);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: 'error', code: 'cli_error' });
  });
});

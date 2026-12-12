/**
 * 文件职责：CC 通道的**模型映射表**与**通道级失败归类**的单测。
 * 输入：纯函数（cc-channel.ts）—— 主模型标识 / 子进程环境 / 失败原因文本。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 不打桩被测对象（这里测的就是纯函数本身）；
 *   2. 不抄字符串当期望值 —— 提示文本按真机形状构造（见 cc-channel.ts 文件头的 P1 证据）。
 */

import {
  CC_AGENT_KIND,
  CC_LIGHTWEIGHT_MODEL_ENV_KEYS,
  CC_RECOGNIZED_MODEL_ALIASES,
  CC_UNRECOGNIZED_MODEL_CODE,
  classifyCcChannelFailure,
  resolveCcLightweightModelEnv,
} from '../cc-channel';

/** 真机形状的 CC 提示行（CC 2.1.346 stderr，P1 实测）。 */
const NOTICE_LINE =
  '[claude-code:unrecognized_model] {"model":"MiniMax-M3.1-Flash","query_source":"sdk"}';

describe('CC 通道：轻量/后台模型映射表', () => {
  it('映射表内容钉死：三个轻量模型键 + 四个 CC 别名 + 通道种类', () => {
    expect(CC_AGENT_KIND).toBe('claude-code');
    // 三个键 = CC 决定「标题 / 压缩 / 子代理」打哪个模型的那三个环境变量。
    expect([...CC_LIGHTWEIGHT_MODEL_ENV_KEYS]).toEqual([
      'ANTHROPIC_DEFAULT_HAIKU_MODEL',
      'ANTHROPIC_SMALL_FAST_MODEL',
      'CLAUDE_CODE_SUBAGENT_MODEL',
    ]);
    expect([...CC_RECOGNIZED_MODEL_ALIASES]).toEqual(['sonnet', 'opus', 'haiku', 'fable']);
  });

  it('轻量/后台调用**随主模型**：三个键都钉成主模型那个 id', () => {
    const resolution = resolveCcLightweightModelEnv({ mainModel: 'MiniMax-M3.1-Flash' });
    expect(resolution.env).toEqual({
      ANTHROPIC_DEFAULT_HAIKU_MODEL: 'MiniMax-M3.1-Flash',
      ANTHROPIC_SMALL_FAST_MODEL: 'MiniMax-M3.1-Flash',
      CLAUDE_CODE_SUBAGENT_MODEL: 'MiniMax-M3.1-Flash',
    });
    expect(resolution.applied).toHaveLength(3);
    expect(resolution.skipped).toHaveLength(0);
    // 别名方案不取：映射表里**不许**出现 CC 别名（第三方端点不认那些 id）。
    for (const value of Object.values(resolution.env)) {
      expect(CC_RECOGNIZED_MODEL_ALIASES as readonly string[]).not.toContain(value);
    }
  });

  it('已经有人定了的键不覆盖（显式优先）', () => {
    const resolution = resolveCcLightweightModelEnv({
      mainModel: 'MiniMax-M3.1-Flash',
      env: { ANTHROPIC_DEFAULT_HAIKU_MODEL: 'glm-5.3-flash' },
    });
    expect(resolution.env.ANTHROPIC_DEFAULT_HAIKU_MODEL).toBeUndefined();
    expect(resolution.env.ANTHROPIC_SMALL_FAST_MODEL).toBe('MiniMax-M3.1-Flash');
    expect(resolution.skipped).toContainEqual({
      key: 'ANTHROPIC_DEFAULT_HAIKU_MODEL',
      reason: 'already_set',
    });
  });

  it('主模型没绑 ⇒ 一个键都不写（不猜）', () => {
    const resolution = resolveCcLightweightModelEnv({ mainModel: null });
    expect(resolution.env).toEqual({});
    expect(resolution.applied).toHaveLength(0);
    expect(resolution.skipped.every((item) => item.reason === 'no_main_model')).toBe(true);
  });
});

describe('CC 通道：unrecognized_model 的归类', () => {
  it('失败原因里**只剩**框架提示 ⇒ 通道级 transient', () => {
    // 真机形状：任务失败原因 = 标签前缀 + stderr 尾巴（尾巴就是这行提示）。
    const reason = `CLI 异常退出：${NOTICE_LINE}`;
    expect(classifyCcChannelFailure(reason)).toEqual({
      kind: 'channel_transient',
      code: CC_UNRECOGNIZED_MODEL_CODE,
    });
    // 传输层那条消息没有标签前缀，判同一结论。
    expect(classifyCcChannelFailure(NOTICE_LINE)).toEqual({
      kind: 'channel_transient',
      code: CC_UNRECOGNIZED_MODEL_CODE,
    });
  });

  it('提示之外**还有别的证据** ⇒ 任务级（既有口径不变，不降级真问题）', () => {
    const reason = `CLI 异常退出：API Error: 400 {"error":"model_not_found"}\n${NOTICE_LINE}`;
    expect(classifyCcChannelFailure(reason)).toEqual({ kind: 'task_level' });
  });

  it('压根不是这条提示 ⇒ 任务级', () => {
    expect(classifyCcChannelFailure('CLI 异常退出：API Error: 500')).toEqual({ kind: 'task_level' });
    expect(classifyCcChannelFailure('CLI 触发上游限流：429')).toEqual({ kind: 'task_level' });
    expect(classifyCcChannelFailure('')).toEqual({ kind: 'task_level' });
    expect(classifyCcChannelFailure(null)).toEqual({ kind: 'task_level' });
    expect(classifyCcChannelFailure(undefined)).toEqual({ kind: 'task_level' });
  });
});

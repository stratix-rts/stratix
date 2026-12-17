/**
 * 文件职责：**自定义 agent 注册的纯校验层**测试（task_056 规格⑥）—— 名字 / slug /
 *   探测命令 / 执行模板的白名单与形状裁决，注入面封死在纯函数层的行为证据。
 * 测试口径：
 *   1. 白名单拒绝（shell 元字符 / 引号 / 反斜杠 / 换行 / 花括号杂串）逐类穷举；
 *   2. 模板占位符语义（缺失 / 多个 / 无可执行文件名）；
 *   3. 名字 → slug 派生（中文折叠 / 连字符去重 / 首尾修剪）与 empty-id 拒绝；
 *   4. 合法输入的规范化（trim / 大小写）；
 *   5. 上限裁决（条数 / 长度）。
 * 真数据：全部直接调被测纯函数（零 mock —— 被 IO 的面在 IPC / DAO 层另有测试）。
 */

import {
  CUSTOM_AGENT_OUTPUT_PARSERS,
  CUSTOM_AGENT_WATCHDOG_DEFAULT_MS,
  CUSTOM_AGENT_WATCHDOG_MAX_MS,
  MAX_CUSTOM_AGENT_NAME_LEN,
  MAX_CUSTOM_AGENT_CMD_LEN,
  MAX_CUSTOM_AGENTS,
  canRegisterMoreCustomAgents,
  clampCustomWatchdogTimeoutMs,
  hasCharactersBoundToCustomKind,
  isAllowedCustomAgentCmd,
  isCustomAgentResponseSchema,
  slugifyCustomAgentId,
  validateCustomAgentDraft,
  type CustomAgentDraft,
} from '../../core/custom-agent';
import type { WorldState } from '../../core/types';

/** 合法草案样板（单测基线；各用例只覆写关心的字段）。 */
function validDraft(overrides: Partial<CustomAgentDraft> = {}): CustomAgentDraft {
  return {
    name: 'MyAgent',
    probeCmd: 'myagent --version',
    runCmdTemplate: 'myagent ask {prompt}',
    outputParser: 'plain',
    ...overrides,
  };
}

describe('task_056 core/custom-agent：注册草案校验', () => {
  describe('合法输入', () => {
    it('样板草案过审：id 由名字派生成小写 slug', () => {
      const result = validateCustomAgentDraft(validDraft());
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.draft).toEqual({
        name: 'MyAgent',
        id: 'myagent',
        probeCmd: 'myagent --version',
        runCmdTemplate: 'myagent ask {prompt}',
        outputParser: 'plain',
      });
    });

    it('常用旗标形态过审：路径 / = 赋值 / 相对路径', () => {
      const result = validateCustomAgentDraft(
        validDraft({ runCmdTemplate: './bin/myagent --mode=fast -p {prompt} --out /tmp/x' })
      );
      expect(result.ok).toBe(true);
    });

    it('占位符在首尾也过审（空段合法）', () => {
      expect(
        validateCustomAgentDraft(validDraft({ runCmdTemplate: 'myagent {prompt}' })).ok
      ).toBe(true);
      // 首段必须有可执行文件名 → 占位符打头 = 没有 binary → 拒。
      expect(
        validateCustomAgentDraft(validDraft({ runCmdTemplate: '{prompt} | tee' })).ok
      ).toBe(false);
    });

    it('前后空白被 trim（用户多打的空格不构成拒绝理由，也不进库）', () => {
      const result = validateCustomAgentDraft(
        validDraft({
          name: '  MyAgent  ',
          probeCmd: '  myagent --version ',
          runCmdTemplate: ' myagent ask {prompt} ',
        })
      );
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.draft.probeCmd).toBe('myagent --version');
      expect(result.draft.runCmdTemplate).toBe('myagent ask {prompt}');
    });

    it('json 解析器过审（词表两种都收）', () => {
      expect(validateCustomAgentDraft(validDraft({ outputParser: 'json' })).ok).toBe(true);
    });
  });

  describe('名字裁决', () => {
    it('空名字 / 非字符串拒（empty-name）', () => {
      expect(validateCustomAgentDraft(validDraft({ name: '' })).ok).toBe(false);
      expect(validateCustomAgentDraft(validDraft({ name: '   ' })).ok).toBe(false);
      expect(validateCustomAgentDraft(validDraft({ name: 42 })).ok).toBe(false);
      const result = validateCustomAgentDraft(validDraft({ name: '' }));
      expect(result).toEqual({ ok: false, code: 'empty-name' });
    });

    it(`超长名字拒（> ${MAX_CUSTOM_AGENT_NAME_LEN} 码点，按 Unicode 码点计）`, () => {
      const result = validateCustomAgentDraft(validDraft({ name: '甲'.repeat(MAX_CUSTOM_AGENT_NAME_LEN + 1) }));
      expect(result).toEqual({ ok: false, code: 'name-too-long' });
      // 恰好达标 = 过（且 slug 非空 —— 首字符是字母，后面的中文折叠掉）。白名单的语义是封
      // 注入载体，不是替用户选命令 —— 字符集内的破坏性命令与用户自己在终端里敲是同一件事。
      expect(
        validateCustomAgentDraft(validDraft({ name: `a${'甲'.repeat(MAX_CUSTOM_AGENT_NAME_LEN - 1)}` })).ok
      ).toBe(true);
    });

    it('纯符号名折叠后 slug 为空 → 拒（empty-id，不替用户编造 id）', () => {
      const result = validateCustomAgentDraft(validDraft({ name: '中文特工' }));
      expect(result).toEqual({ ok: false, code: 'empty-id' });
    });

    it('混排名派生 slug：非 [a-z0-9] 折叠成连字符', () => {
      expect(slugifyCustomAgentId('My Cool Agent')).toBe('my-cool-agent');
      expect(slugifyCustomAgentId('Agent---X')).toBe('agent-x');
      expect(slugifyCustomAgentId('A/B:C')).toBe('a-b-c');
      expect(slugifyCustomAgentId('v2.1 工具')).toBe('v2-1');
      expect(slugifyCustomAgentId('___')).toBe('');
    });
  });

  describe('命令白名单（防命令注入的第一道门）', () => {
    it.each([
      'myagent;rm -rf /',
      'myagent && ls',
      'myagent | cat',
      'myagent `ls`',
      'myagent $(whoami)',
      "myagent 'x'",
      'myagent "x"',
      'myagent \\x',
      'myagent > out',
      'myagent < in',
      'myagent *',
      'myagent ?',
      'myagent [a]',
      'myagent #c',
      'myagent ~x',
      'myagent !x',
      'myagent\nls',
      'myagent\tls',
      'myagent (x)',
    ])('探测命令含注入载体被拒：%s', (probeCmd) => {
      expect(validateCustomAgentDraft(validDraft({ probeCmd })).ok).toBe(false);
      expect(isAllowedCustomAgentCmd(probeCmd)).toBe(false);
    });

    it.each([
      'myagent ask {prompt} | tee /tmp/x',
      'myagent ask {prompt} > /tmp/x',
      'myagent {prompt} `ls`',
      "myagent '{prompt}'",
      'myagent {prompt} && echo pwn',
      'myagent {prompt};ls',
      'myagent {prompt}$IFS',
      'myagent ${prompt}',
    ])('执行模板含注入载体被拒：%s', (runCmdTemplate) => {
      const result = validateCustomAgentDraft(validDraft({ runCmdTemplate }));
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(['cmd-invalid-chars', 'template-missing-prompt', 'template-duplicate-prompt', 'template-no-binary']).toContain(result.code);
      }
    });

    it('模板里的花括号杂串（非 {prompt}）被白名单拒 —— 侧段不允许任何花括号', () => {
      const result = validateCustomAgentDraft(validDraft({ runCmdTemplate: 'myagent {foo} {prompt}' }));
      expect(result).toEqual({ ok: false, code: 'cmd-invalid-chars' });
    });
  });

  describe('模板占位符语义', () => {
    it('缺 {prompt} 拒（template-missing-prompt）', () => {
      const result = validateCustomAgentDraft(validDraft({ runCmdTemplate: 'myagent ask' }));
      expect(result).toEqual({ ok: false, code: 'template-missing-prompt' });
    });

    it('两个 {prompt} 拒（template-duplicate-prompt）', () => {
      const result = validateCustomAgentDraft(validDraft({ runCmdTemplate: 'myagent {prompt} {prompt}' }));
      expect(result).toEqual({ ok: false, code: 'template-duplicate-prompt' });
    });

    it('无可执行文件名拒（template-no-binary：占位符打头）', () => {
      const result = validateCustomAgentDraft(validDraft({ runCmdTemplate: '{prompt} myagent' }));
      expect(result).toEqual({ ok: false, code: 'template-no-binary' });
    });

    it('空模板 / 非字符串拒（empty-template）', () => {
      expect(validateCustomAgentDraft(validDraft({ runCmdTemplate: '' }))).toEqual({ ok: false, code: 'empty-template' });
      expect(validateCustomAgentDraft(validDraft({ runCmdTemplate: '  ' }))).toEqual({ ok: false, code: 'empty-template' });
      expect(validateCustomAgentDraft(validDraft({ runCmdTemplate: null }))).toEqual({ ok: false, code: 'empty-template' });
    });
  });

  describe('长度与词表上限', () => {
    it(`探测命令超 ${MAX_CUSTOM_AGENT_CMD_LEN} 字符拒（cmd-too-long）`, () => {
      const result = validateCustomAgentDraft(validDraft({ probeCmd: `a${'x'.repeat(MAX_CUSTOM_AGENT_CMD_LEN)}` }));
      expect(result).toEqual({ ok: false, code: 'cmd-too-long' });
    });

    it(`执行模板超 ${MAX_CUSTOM_AGENT_CMD_LEN} 字符拒（cmd-too-long）`, () => {
      const result = validateCustomAgentDraft(validDraft({ runCmdTemplate: `a${'x'.repeat(MAX_CUSTOM_AGENT_CMD_LEN)} {prompt}` }));
      expect(result).toEqual({ ok: false, code: 'cmd-too-long' });
    });

    it('解析器词表外拒（unknown-parser）', () => {
      const result = validateCustomAgentDraft(validDraft({ outputParser: 'xml' }));
      expect(result).toEqual({ ok: false, code: 'unknown-parser' });
      expect(validateCustomAgentDraft(validDraft({ outputParser: undefined })).ok).toBe(false);
    });

    it('词表冻结：plain 与 json，不多不少', () => {
      expect([...CUSTOM_AGENT_OUTPUT_PARSERS]).toEqual(['plain', 'json']);
    });

    it(`注册条数上限 ${MAX_CUSTOM_AGENTS}：满了不再收`, () => {
      expect(canRegisterMoreCustomAgents(0)).toBe(true);
      expect(canRegisterMoreCustomAgents(MAX_CUSTOM_AGENTS - 1)).toBe(true);
      expect(canRegisterMoreCustomAgents(MAX_CUSTOM_AGENTS)).toBe(false);
    });
  });

  describe('删除注册的角色保留裁决（hasCharactersBoundToCustomKind）', () => {
    it('kind 仍被角色引用 → true（删除注册时提示保留语义）', () => {
      const state = {
        characters: [
          { id: 'c1', agentKind: 'custom:myagent' },
          { id: 'c2', agentKind: 'kimi' },
        ],
      } as unknown as Pick<WorldState, 'characters'>;
      expect(hasCharactersBoundToCustomKind(state, 'custom:myagent')).toBe(true);
      expect(hasCharactersBoundToCustomKind(state, 'custom:other')).toBe(false);
      expect(hasCharactersBoundToCustomKind(null, 'custom:myagent')).toBe(false);
    });
  });

  describe('P1-4 能力声明校验（stdinPayload / responseSchema / watchdogTimeoutMs）', () => {
    it('合法声明全过审：三字段进 valid draft（未声明字段不出现）', () => {
      const schema = {
        type: 'object',
        properties: { answer: { type: 'string' }, score: { type: 'integer' } },
        required: ['answer'],
      };
      const result = validateCustomAgentDraft(
        validDraft({ stdinPayload: true, responseSchema: schema, watchdogTimeoutMs: 12000 })
      );
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.draft).toEqual({
        name: 'MyAgent',
        id: 'myagent',
        probeCmd: 'myagent --version',
        runCmdTemplate: 'myagent ask {prompt}',
        outputParser: 'plain',
        stdinPayload: true,
        responseSchema: schema,
        watchdogTimeoutMs: 12000,
      });
    });

    it('stdinPayload 非布尔拒（stdin-invalid）', () => {
      expect(validateCustomAgentDraft(validDraft({ stdinPayload: 'yes' }))).toEqual({
        ok: false,
        code: 'stdin-invalid',
      });
      expect(validateCustomAgentDraft(validDraft({ stdinPayload: 1 }))).toEqual({
        ok: false,
        code: 'stdin-invalid',
      });
    });

    it('responseSchema 白名单外拒（schema-invalid）', () => {
      expect(validateCustomAgentDraft(validDraft({ responseSchema: 'string' }))).toEqual({
        ok: false,
        code: 'schema-invalid',
      });
      expect(
        validateCustomAgentDraft(validDraft({ responseSchema: { type: 'alien' } }))
      ).toEqual({ ok: false, code: 'schema-invalid' });
      expect(
        validateCustomAgentDraft(
          validDraft({ responseSchema: { type: 'object', patternProperties: {} } })
        )
      ).toEqual({ ok: false, code: 'schema-invalid' });
    });

    it('watchdogTimeoutMs 非正数 / 非有限数拒（watchdog-invalid）；合法正数过审', () => {
      expect(validateCustomAgentDraft(validDraft({ watchdogTimeoutMs: 0 }))).toEqual({
        ok: false,
        code: 'watchdog-invalid',
      });
      expect(validateCustomAgentDraft(validDraft({ watchdogTimeoutMs: -5 }))).toEqual({
        ok: false,
        code: 'watchdog-invalid',
      });
      expect(validateCustomAgentDraft(validDraft({ watchdogTimeoutMs: Number.NaN }))).toEqual({
        ok: false,
        code: 'watchdog-invalid',
      });
      const result = validateCustomAgentDraft(validDraft({ watchdogTimeoutMs: 1 }));
      expect(result.ok).toBe(true);
    });
  });

  describe('P1-4 clampCustomWatchdogTimeoutMs（口径对齐 secretref）', () => {
    it('缺失 / 非数落默认 5000', () => {
      expect(clampCustomWatchdogTimeoutMs(undefined)).toBe(CUSTOM_AGENT_WATCHDOG_DEFAULT_MS);
      expect(clampCustomWatchdogTimeoutMs(null)).toBe(CUSTOM_AGENT_WATCHDOG_DEFAULT_MS);
      expect(clampCustomWatchdogTimeoutMs('9000')).toBe(CUSTOM_AGENT_WATCHDOG_DEFAULT_MS);
      expect(clampCustomWatchdogTimeoutMs(Number.NaN)).toBe(CUSTOM_AGENT_WATCHDOG_DEFAULT_MS);
      expect(clampCustomWatchdogTimeoutMs(Number.POSITIVE_INFINITY)).toBe(
        CUSTOM_AGENT_WATCHDOG_DEFAULT_MS
      );
    });

    it('区间内原样返回；<1 顶到 1；>60000 压到 60000', () => {
      expect(clampCustomWatchdogTimeoutMs(12000)).toBe(12000);
      expect(clampCustomWatchdogTimeoutMs(1)).toBe(1);
      expect(clampCustomWatchdogTimeoutMs(0.5)).toBe(1);
      expect(clampCustomWatchdogTimeoutMs(CUSTOM_AGENT_WATCHDOG_MAX_MS)).toBe(
        CUSTOM_AGENT_WATCHDOG_MAX_MS
      );
      expect(clampCustomWatchdogTimeoutMs(60001)).toBe(CUSTOM_AGENT_WATCHDOG_MAX_MS);
      expect(clampCustomWatchdogTimeoutMs(999999)).toBe(CUSTOM_AGENT_WATCHDOG_MAX_MS);
    });

    it('常量冻结：默认 5000、上限 60000', () => {
      expect(CUSTOM_AGENT_WATCHDOG_DEFAULT_MS).toBe(5000);
      expect(CUSTOM_AGENT_WATCHDOG_MAX_MS).toBe(60000);
    });
  });

  describe('P1-4 isCustomAgentResponseSchema（白名单子集判定）', () => {
    it('合法 schema 过审：type / properties / required / enum / items / additionalProperties', () => {
      expect(isCustomAgentResponseSchema({ type: 'object' })).toBe(true);
      expect(
        isCustomAgentResponseSchema({
          type: 'object',
          properties: { answer: { type: 'string' }, flags: { type: 'array', items: { type: 'string' } } },
          required: ['answer'],
        })
      ).toBe(true);
      expect(isCustomAgentResponseSchema({ type: ['string', 'null'] })).toBe(true);
      expect(isCustomAgentResponseSchema({ enum: ['a', 'b', 3] })).toBe(true);
      expect(
        isCustomAgentResponseSchema({ type: 'object', additionalProperties: false })
      ).toBe(true);
      expect(
        isCustomAgentResponseSchema({ type: 'object', additionalProperties: { type: 'string' } })
      ).toBe(true);
    });

    it('垃圾入参拒：非对象 / 数组 / 空对象也拒（空对象无任何约束键视为无效声明）', () => {
      expect(isCustomAgentResponseSchema('string')).toBe(false);
      expect(isCustomAgentResponseSchema(42)).toBe(false);
      expect(isCustomAgentResponseSchema(null)).toBe(false);
      expect(isCustomAgentResponseSchema([])).toBe(false);
      expect(isCustomAgentResponseSchema({})).toBe(false);
    });

    it('type 词表外 / required 非字符串数组 / 空 enum 拒', () => {
      expect(isCustomAgentResponseSchema({ type: 'alien' })).toBe(false);
      expect(isCustomAgentResponseSchema({ type: [] })).toBe(false);
      expect(isCustomAgentResponseSchema({ required: ['a', 2] })).toBe(false);
      expect(isCustomAgentResponseSchema({ enum: [] })).toBe(false);
    });

    it('白名单外键拒（fail closed）；深度超 8 拒', () => {
      expect(isCustomAgentResponseSchema({ type: 'object', patternProperties: {} })).toBe(false);
      const deep = { type: 'array' };
      let node: Record<string, unknown> = deep;
      for (let i = 0; i < 8; i += 1) node = { type: 'object', properties: { n: node as never } };
      expect(isCustomAgentResponseSchema(deep)).toBe(true);
      expect(isCustomAgentResponseSchema(node)).toBe(false);
    });
  });
});

import {
  CAPABILITY_PLACEHOLDER_WORDS,
  MODEL_CLI_NAME_ROOTS,
  validateCharacterName,
} from '../name';
import { createAgentProfile, resolveCharacterName } from '../profile';

const REGISTERED_NAMES = [
  '拾薪',
  '执矩',
  '观澜',
  '衡宇',
  '砚青',
  '织云',
  '衡镜',
  '绘岚',
  '织素',
  '垒青',
  '砌墨',
  '试墨',
  '验潮',
  '验枢',
  '试锋',
  '问初',
  '筑衡',
  '负暄',
] as const;

describe('validateCharacterName', () => {
  it('合法名字 trim 后返回', () => {
    expect(validateCharacterName('  绘岚  ')).toEqual({ ok: true, name: '绘岚' });
  });

  it.each([undefined, null, 42, '', '   '])('空白或非字符串 %p → empty-name', (name) => {
    expect(validateCharacterName(name)).toEqual({ ok: false, code: 'empty-name' });
  });

  it('长度按码点计算：24 个可过，25 个拒绝', () => {
    expect(validateCharacterName('😀'.repeat(24))).toEqual({
      ok: true,
      name: '😀'.repeat(24),
    });
    expect(validateCharacterName('界'.repeat(25))).toEqual({
      ok: false,
      code: 'name-too-long',
    });
  });

  it.each(MODEL_CLI_NAME_ROOTS)('模型/CLI 词根 %s → model-or-cli-name', (root) => {
    expect(validateCharacterName(`助手${root}甲`)).toEqual({
      ok: false,
      code: 'model-or-cli-name',
    });
  });

  it('模型/CLI 词根按大小写不敏感子串拒绝', () => {
    expect(validateCharacterName('小KiMi')).toEqual({ ok: false, code: 'model-or-cli-name' });
    expect(validateCharacterName('ACCess')).toEqual({ ok: false, code: 'model-or-cli-name' });
  });

  it.each(CAPABILITY_PLACEHOLDER_WORDS)('评价/占位词 %s → capability-or-placeholder', (word) => {
    expect(validateCharacterName(`角色${word}甲`)).toEqual({
      ok: false,
      code: 'capability-or-placeholder',
    });
  });

  it('评价/占位词按大小写不敏感子串拒绝，不设英文单词边界例外', () => {
    expect(validateCharacterName('我的TeSt助手')).toEqual({
      ok: false,
      code: 'capability-or-placeholder',
    });
    expect(validateCharacterName('Devon')).toEqual({
      ok: false,
      code: 'capability-or-placeholder',
    });
  });

  it.each(['绘岚v2', '绘岚V20', '绘岚4.5', '绘岚35b', '绘岚35B'])(
    '版本号或参数规模 %s → model-pattern',
    (name) => {
      expect(validateCharacterName(name)).toEqual({ ok: false, code: 'model-pattern' });
    }
  );

  it.each(['NEO', 'A1', 'R2-D2', 'ABC.D'])('短大写型号缩写 %s → model-pattern', (name) => {
    expect(validateCharacterName(name)).toEqual({ ok: false, code: 'model-pattern' });
  });

  it.each(['Neo', 'TRINITY', 'ＮＥＯ', '绘岚'])('非短 ASCII 型号名 %s 合法', (name) => {
    expect(validateCharacterName(name)).toEqual({ ok: true, name });
  });

  it.each(REGISTERED_NAMES)('在册角色名 %s 必须通过', (name) => {
    expect(validateCharacterName(name)).toEqual({ ok: true, name });
  });

  it('profile 的建档与改名入口复用同一人格名裁决', () => {
    expect(resolveCharacterName('最强助手')).toEqual({ error: 'capability-or-placeholder' });
    expect(
      createAgentProfile({
        id: 'character_name_rule',
        name: '绘岚v2',
        agentKind: 'kimi',
        skinId: 'default',
      })
    ).toEqual({ ok: false, code: 'model-pattern' });
  });
});

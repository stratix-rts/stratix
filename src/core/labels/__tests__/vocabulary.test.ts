/**
 * 文件职责：受控标签词表（core/labels/vocabulary）的单测 —— 标签形式与解析、起始词表、
 *   词表校验（未知标签被拒并列出）、增删（有引用的标签不能移除）。
 * 输入：纯函数调用（零 IO、零依赖）。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 打桩 —— 被测对象全是纯函数，直接调；
 *   2. 只断言「被拒」—— 每类拒绝都断言 code 与列出的事实（是哪个标签、哪些未知）。
 */

import {
  INITIAL_LABEL_VOCABULARY,
  MAX_LABELS_PER_NAMESPACE,
  addLabel,
  countLabels,
  createInitialVocabulary,
  emptyVocabulary,
  formatLabel,
  hasLabel,
  isLabel,
  listLabels,
  noLabelReferences,
  normalizeVocabulary,
  parseLabel,
  removeLabel,
  validateLabels,
  type LabelReferenceCounter,
  type LabelVocabulary,
} from '../vocabulary';

/** 测试用的空词表加几个标签（按给定顺序逐个加，加不进去的直接抛 —— 夹具不该静默缺项）。 */
function vocabularyOf(...labels: string[]): LabelVocabulary {
  return labels.reduce<LabelVocabulary>((vocabulary, label) => {
    const result = addLabel(vocabulary, label);
    if (!result.ok) throw new Error(`夹具标签「${label}」加不进去：${result.message}`);
    return result.vocabulary;
  }, emptyVocabulary());
}

describe('标签形式与解析', () => {
  it('四种命名空间都认：kind / lang / domain / skill', () => {
    expect(parseLabel('kind:bugfix')).toEqual({ namespace: 'kind', name: 'bugfix' });
    expect(parseLabel('lang:ts')).toEqual({ namespace: 'lang', name: 'ts' });
    expect(parseLabel('domain:gateway')).toEqual({ namespace: 'domain', name: 'gateway' });
    expect(parseLabel('skill:vision')).toEqual({ namespace: 'skill', name: 'vision' });
    for (const label of ['kind:bugfix', 'lang:ts', 'domain:gateway', 'skill:vision']) {
      expect(isLabel(label)).toBe(true);
    }
  });

  it('名字允许小写字母、数字、连字符（含多段连字符）', () => {
    for (const name of ['a', '0', 'ui-tweak', 'release-verify', 'a-1-b-2']) {
      expect(isLabel(`kind:${name}`)).toBe(true);
    }
  });

  it('不合法的形式一律拒：命名空间不在四种里、大写、空白、空名字、多余或缺失冒号', () => {
    const invalid = [
      'zone:hud', // 命名空间不认识
      'Kind:bugfix', // 大写
      'kind:Bugfix', // 名字大写
      'kind:bug fix', // 空格
      ' kind:bugfix', // 前导空白（不 trim）
      'kind:bugfix ', // 尾随空白
      'kind:', // 空名字
      ':bugfix', // 缺命名空间
      'bugfix', // 没有冒号
      'kind:bugfix:extra', // 多余冒号
      'kind:bug_fix', // 下划线不在词表里
    ];
    for (const label of invalid) {
      expect(parseLabel(label)).toBeNull();
      expect(isLabel(label)).toBe(false);
    }
    expect(isLabel('')).toBe(false);
  });

  it('formatLabel 是 parseLabel 的逆运算', () => {
    const parsed = parseLabel('skill:integration');
    expect(parsed).not.toBeNull();
    expect(formatLabel(parsed!)).toBe('skill:integration');
  });
});

describe('起始词表', () => {
  it('四个命名空间的内容与 DESIGN.md 附录 A 逐项一致', () => {
    expect([...INITIAL_LABEL_VOCABULARY.kind].sort()).toEqual(
      ['bugfix', 'tests', 'docs', 'ui-tweak', 'feature', 'evidence', 'review', 'integration', 'release-verify'].sort()
    );
    expect([...INITIAL_LABEL_VOCABULARY.lang]).toEqual(['css', 'python', 'ts']);
    expect([...INITIAL_LABEL_VOCABULARY.domain]).toEqual(['docs', 'engine', 'gateway', 'hud', 'mcp']);
    expect([...INITIAL_LABEL_VOCABULARY.skill]).toEqual(['integration', 'release', 'review', 'vision']);
  });

  it('每个命名空间内按码位序；总数 21', () => {
    for (const names of Object.values(INITIAL_LABEL_VOCABULARY)) {
      expect([...names]).toEqual([...names].sort());
    }
    expect(countLabels(INITIAL_LABEL_VOCABULARY)).toBe(9 + 3 + 5 + 4);
  });

  it('createInitialVocabulary 每次返回新对象：改它不影响常量', () => {
    const first = createInitialVocabulary();
    const second = createInitialVocabulary();
    expect(first).not.toBe(INITIAL_LABEL_VOCABULARY);
    expect(first).not.toBe(second);
    expect(first.kind).not.toBe(INITIAL_LABEL_VOCABULARY.kind);
    expect(first).toEqual(INITIAL_LABEL_VOCABULARY);
  });

  it('listLabels：命名空间顺序 kind → lang → domain → skill， namespace 内码位序', () => {
    expect(listLabels(INITIAL_LABEL_VOCABULARY).slice(0, 12)).toEqual([
      'kind:bugfix',
      'kind:docs',
      'kind:evidence',
      'kind:feature',
      'kind:integration',
      // 码位序：'rel…' < 'rev…'（l=108 < v=118），所以 release-verify 排在 review 前面。
      'kind:release-verify',
      'kind:review',
      'kind:tests',
      'kind:ui-tweak',
      'lang:css',
      'lang:python',
      'lang:ts',
    ]);
  });

  it('hasLabel：在词表里 true；形式不合法或不在词表 false', () => {
    expect(hasLabel(INITIAL_LABEL_VOCABULARY, 'kind:bugfix')).toBe(true);
    expect(hasLabel(INITIAL_LABEL_VOCABULARY, 'kind:rust')).toBe(false);
    expect(hasLabel(INITIAL_LABEL_VOCABULARY, 'not-a-label')).toBe(false);
  });

  it('normalizeVocabulary：丢掉不合法与重复的名字并排序；缺席的命名空间按空清单', () => {
    expect(
      normalizeVocabulary({ kind: ['tests', 'bugfix', 'tests', 'Bad', ''], lang: [], domain: [], skill: [] })
    ).toEqual({ kind: ['bugfix', 'tests'], lang: [], domain: [], skill: [] });
    expect(normalizeVocabulary(undefined)).toEqual(emptyVocabulary());
    expect(normalizeVocabulary({ kind: ['x'] } as unknown as LabelVocabulary)).toEqual({
      kind: ['x'],
      lang: [],
      domain: [],
      skill: [],
    });
  });
});

describe('validateLabels：不在词表的回 unknown_label 并列出是哪些', () => {
  const vocabulary = vocabularyOf('kind:tests', 'lang:ts', 'skill:vision');

  it('全部在词表里 ⇒ valid', () => {
    expect(validateLabels(vocabulary, ['kind:tests', 'lang:ts'])).toEqual({ valid: true });
    expect(validateLabels(vocabulary, [])).toEqual({ valid: true });
  });

  it('有不在词表的 ⇒ code=unknown_label，并列出是哪些（保持顺序、去重）', () => {
    const result = validateLabels(vocabulary, ['kind:tests', 'lang:rust', 'domain:hud', 'lang:rust']);
    expect(result).toEqual({
      valid: false,
      code: 'unknown_label',
      unknown: ['lang:rust', 'domain:hud'],
    });
  });

  it('形式不合法的标签同样算「不在词表里」', () => {
    const result = validateLabels(vocabulary, ['Kind:Tests', 'kind:', 'kind:tests']);
    expect(result.valid).toBe(false);
    expect(result.valid ? [] : result.unknown).toEqual(['Kind:Tests', 'kind:']);
  });
});

describe('addLabel', () => {
  it('加进去并保持码位序；入参词表不被改（返回新对象）', () => {
    const before = vocabularyOf('kind:tests', 'kind:ui-tweak');
    const result = addLabel(before, 'kind:bugfix');
    expect(result.ok).toBe(true);
    expect(result.ok && result.vocabulary.kind).toEqual(['bugfix', 'tests', 'ui-tweak']);
    expect(before.kind).toEqual(['tests', 'ui-tweak']);
  });

  it('同一个名字可以出现在不同命名空间（kind:review 与 skill:review 是两个标签）', () => {
    const vocabulary = vocabularyOf('kind:review', 'skill:review');
    expect(hasLabel(vocabulary, 'kind:review')).toBe(true);
    expect(hasLabel(vocabulary, 'skill:review')).toBe(true);
  });

  it('已在词表里 ⇒ duplicate_label（重复的写不产生第二个实体）', () => {
    const result = addLabel(vocabularyOf('kind:tests'), 'kind:tests');
    expect(result).toMatchObject({ ok: false, code: 'duplicate_label', label: 'kind:tests' });
    expect(result.ok ? '' : result.message).toContain('已在词表里');
  });

  it('形式不合法 ⇒ invalid_label', () => {
    for (const raw of ['zone:hud', 'kind:Bugfix', 'kind:', 'bugfix']) {
      expect(addLabel(emptyVocabulary(), raw)).toMatchObject({ ok: false, code: 'invalid_label', label: raw });
    }
  });

  it(`单个命名空间到上限（${MAX_LABELS_PER_NAMESPACE}）后再加 ⇒ label_capacity_exceeded；别的命名空间不受影响`, () => {
    let vocabulary = emptyVocabulary();
    for (let index = 0; index < MAX_LABELS_PER_NAMESPACE; index += 1) {
      const result = addLabel(vocabulary, `kind:k${index}`);
      if (!result.ok) throw new Error(result.message);
      vocabulary = result.vocabulary;
    }
    expect(addLabel(vocabulary, 'kind:overflow')).toMatchObject({ ok: false, code: 'label_capacity_exceeded' });
    expect(addLabel(vocabulary, 'lang:ts').ok).toBe(true);
  });
});

describe('removeLabel：移除前查引用计数', () => {
  const counter = (tasks: number, profiles: number): LabelReferenceCounter => () => ({ tasks, profiles });

  it('没有引用 ⇒ 移除成功；入参词表不被改', () => {
    const before = vocabularyOf('kind:tests', 'kind:docs');
    const result = removeLabel(before, 'kind:tests', counter(0, 0));
    expect(result.ok).toBe(true);
    expect(result.ok && result.vocabulary.kind).toEqual(['docs']);
    expect(before.kind).toEqual(['docs', 'tests']);
  });

  it('有任务引用 ⇒ label_in_use，并带回引用计数', () => {
    const result = removeLabel(vocabularyOf('kind:tests'), 'kind:tests', counter(3, 0));
    expect(result).toEqual({
      ok: false,
      code: 'label_in_use',
      label: 'kind:tests',
      message: expect.stringContaining('3 条任务'),
      references: { tasks: 3, profiles: 0 },
    });
  });

  it('只有画像引用也算在用', () => {
    const result = removeLabel(vocabularyOf('skill:vision'), 'skill:vision', counter(0, 2));
    expect(result).toMatchObject({ ok: false, code: 'label_in_use', references: { tasks: 0, profiles: 2 } });
  });

  it('不在词表里 ⇒ unknown_label；形式不合法 ⇒ invalid_label；这两种情况不去数引用', () => {
    let counted = 0;
    const counting: LabelReferenceCounter = (label) => {
      counted += 1;
      return { tasks: 1, profiles: 0 };
    };
    const vocabulary = vocabularyOf('kind:tests');
    expect(removeLabel(vocabulary, 'kind:docs', counting)).toMatchObject({ ok: false, code: 'unknown_label' });
    expect(removeLabel(vocabulary, 'kind:Tests', counting)).toMatchObject({ ok: false, code: 'invalid_label' });
    expect(counted).toBe(0);
  });

  it('缺省实现 noLabelReferences 恒回 0（后续切片接真实计数）', () => {
    expect(noLabelReferences('kind:tests')).toEqual({ tasks: 0, profiles: 0 });
    expect(removeLabel(vocabularyOf('kind:tests'), 'kind:tests', noLabelReferences).ok).toBe(true);
  });
});

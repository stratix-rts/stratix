/**
 * 单测：人设 → 口头禅 / 个性动作的解析（task_210_03_01）——
 *   固化 core/theme/personality.ts 的口径：标记只认行首（全角/半角冒号都认）、
 *   口头禅清洗 + 按码点截断、动作标签完全相等才认、认不出安静回落 null。
 * 输入：core/theme/personality.ts（零 IO / 零时钟 / 零随机，node 环境直接跑）。
 * 输出：断言结果。
 * 禁止事项：
 *   1. import phaser / hud / world —— 被测模块是纯文本解析，跨层 import 会破架构铁律；
 *   2. 断言实现细节（内部用了几个正则）—— 只锁**规格口径**（哪种人设解析成什么）。
 */

import {
  CATCHPHRASE_ELLIPSIS,
  CATCHPHRASE_MAX_CODEPOINTS,
  EMPTY_PERSONALITY,
  PERSONALITY_GESTURE_EVENTS,
  PERSONALITY_GESTURE_LABELS,
  PERSONA_CATCHPHRASE_MARKER,
  PERSONA_CATCHPHRASE_MARKER_ASCII,
  PERSONA_GESTURE_MARKER,
  PERSONA_GESTURE_MARKER_ASCII,
  gestureKindForLabel,
  resolvePersonality,
  truncateCatchphrase,
} from '../personality';

describe('标记常量（契约名唯一，人设与解析共用同一个词）', () => {
  it('标记就是那四个字 + 冒号（全角 / 半角两种写法都导出）', () => {
    expect(PERSONA_CATCHPHRASE_MARKER).toBe('口头禅：');
    expect(PERSONA_CATCHPHRASE_MARKER_ASCII).toBe('口头禅:');
    expect(PERSONA_GESTURE_MARKER).toBe('个性动作：');
    expect(PERSONA_GESTURE_MARKER_ASCII).toBe('个性动作:');
  });

  it('口头禅上限与省略号是导出常量（渲染层与 HUD 侧共用同一份）', () => {
    expect(CATCHPHRASE_MAX_CODEPOINTS).toBe(12);
    expect(CATCHPHRASE_ELLIPSIS).toBe('…');
  });
});

describe('口头禅解析（标记只认行首）', () => {
  it('全角冒号写法命中', () => {
    expect(resolvePersonality('口头禅：加油').catchphrase).toBe('加油');
  });

  it('半角冒号写法命中（等价写法）', () => {
    expect(resolvePersonality('口头禅:加油').catchphrase).toBe('加油');
  });

  it('行首有空白也算命中（逐行 trim 后再看行首）', () => {
    expect(resolvePersonality('   口头禅：加油').catchphrase).toBe('加油');
    expect(resolvePersonality('\t口头禅:加油').catchphrase).toBe('加油');
  });

  it('出现在行中间不算命中（「我的口头禅：加油」是叙述不是声明）', () => {
    expect(resolvePersonality('我的口头禅：加油').catchphrase).toBeNull();
    expect(resolvePersonality('他说：口头禅：加油').catchphrase).toBeNull();
  });

  it('多条命中时取第一条', () => {
    const persona = ['# 角色', '', '口头禅：第一句', '口头禅：第二句'].join('\n');
    expect(resolvePersonality(persona).catchphrase).toBe('第一句');
  });

  it('第一条命中为空 → 值为 null（不往后找第二条接管）', () => {
    const persona = ['口头禅：', '口头禅：第二句'].join('\n');
    expect(resolvePersonality(persona).catchphrase).toBeNull();
  });

  it('声明为空串 / 纯空白 → null', () => {
    expect(resolvePersonality('口头禅：').catchphrase).toBeNull();
    expect(resolvePersonality('口头禅：    ').catchphrase).toBeNull();
  });

  it('控制字符被删（粘贴进来的不可见字符不污染气泡文案）', () => {
    expect(resolvePersonality('口头禅：加\u0000油').catchphrase).toBe('加油');
    expect(resolvePersonality('口头禅：加\u0007油').catchphrase).toBe('加油');
    expect(resolvePersonality('口头禅：加\u007F油').catchphrase).toBe('加油');
  });

  it('连续空白压成单个空格', () => {
    expect(resolvePersonality('口头禅：加   油').catchphrase).toBe('加 油');
    expect(resolvePersonality('口头禅：加油   ').catchphrase).toBe('加油');
  });

  it('多行人设里只有行首的那一行是声明', () => {
    const persona = ['# 角色定位 ROLE', '', '口头禅：稳住别慌', '', '说话要算数'].join('\n');
    expect(resolvePersonality(persona).catchphrase).toBe('稳住别慌');
  });
});

describe('口头禅截断（按码点）', () => {
  it('11 个码点不截断', () => {
    const text = '一'.repeat(11);
    expect(resolvePersonality(`口头禅：${text}`).catchphrase).toBe(text);
  });

  it('12 个码点不截断', () => {
    const text = '一'.repeat(12);
    expect(resolvePersonality(`口头禅：${text}`).catchphrase).toBe(text);
  });

  it('13 个码点截成 11 + 省略号，总长恰好 12', () => {
    const text = '一'.repeat(13);
    const result = resolvePersonality(`口头禅：${text}`).catchphrase;
    expect(result).not.toBeNull();
    expect(result).toBe('一'.repeat(11) + CATCHPHRASE_ELLIPSIS);
    expect(Array.from(result as string)).toHaveLength(12);
  });

  it('emoji 按码点计（一个 emoji 算一个，不被劈成半个）', () => {
    const twelve = '😀'.repeat(12);
    expect(resolvePersonality(`口头禅：${twelve}`).catchphrase).toBe(twelve);
    const thirteen = '😀'.repeat(13);
    const result = resolvePersonality(`口头禅：${thirteen}`).catchphrase;
    expect(Array.from(result as string)).toHaveLength(12);
    expect(result).toBe('😀'.repeat(11) + CATCHPHRASE_ELLIPSIS);
    // 半个 surrogate pair 会在气泡里显示成乱码 —— 断言没有半个
    expect((result as string).includes('�')).toBe(false);
  });

  it('truncateCatchphrase 只负责截断这一步（不改内容）', () => {
    expect(truncateCatchphrase('一'.repeat(11))).toBe('一'.repeat(11));
    expect(truncateCatchphrase('一'.repeat(12))).toBe('一'.repeat(12));
    expect(truncateCatchphrase('一'.repeat(13))).toBe('一'.repeat(11) + CATCHPHRASE_ELLIPSIS);
    expect(truncateCatchphrase('')).toBe('');
  });
});

describe('个性动作解析（标签完全相等才认）', () => {
  it('三个标签各自映射到自己的动作', () => {
    expect(resolvePersonality('个性动作：敬礼').gesture).toBe('salute');
    expect(resolvePersonality('个性动作：转圈').gesture).toBe('twirl');
    expect(resolvePersonality('个性动作：挠头').gesture).toBe('scratch');
  });

  it('半角冒号写法同样命中', () => {
    expect(resolvePersonality('个性动作:敬礼').gesture).toBe('salute');
  });

  it('行首空白也算命中', () => {
    expect(resolvePersonality('  个性动作：转圈').gesture).toBe('twirl');
  });

  it('标签里有空格也认得出（手写自由文本）', () => {
    expect(resolvePersonality('个性动作：敬 礼').gesture).toBe('salute');
    expect(resolvePersonality('个性动作： 转 圈 ').gesture).toBe('twirl');
  });

  it('未知标签 → null（安静回落安全缺省，不抛错）', () => {
    expect(resolvePersonality('个性动作：跳舞').gesture).toBeNull();
    expect(resolvePersonality('个性动作：').gesture).toBeNull();
  });

  it('英文标签不认（标签词表是中文三个，不做大小写/语言兜底）', () => {
    expect(resolvePersonality('个性动作：salute').gesture).toBeNull();
    expect(resolvePersonality('个性动作：SALUTE').gesture).toBeNull();
  });

  it('动作标签出现在行中间不算命中', () => {
    expect(resolvePersonality('他喜欢敬礼').gesture).toBeNull();
  });

  it('gestureKindForLabel 直接按标签查（去空白后完全相等）', () => {
    expect(gestureKindForLabel('敬礼')).toBe('salute');
    expect(gestureKindForLabel('敬 礼')).toBe('salute');
    expect(gestureKindForLabel('转圈')).toBe('twirl');
    expect(gestureKindForLabel('挠头')).toBe('scratch');
    expect(gestureKindForLabel('跳舞')).toBeNull();
    expect(gestureKindForLabel('')).toBeNull();
    expect(gestureKindForLabel('salute')).toBeNull();
  });

  it('标签词表是导出常量（人设编辑器与战场共用同一份）', () => {
    expect(PERSONALITY_GESTURE_LABELS).toEqual({ salute: '敬礼', twirl: '转圈', scratch: '挠头' });
  });
});

describe('动作与生命周期事件的映射', () => {
  it('每个动作挂在各自的事件上（敬礼开工 / 转圈完工 / 挠头失败）', () => {
    expect(PERSONALITY_GESTURE_EVENTS.salute).toBe('started');
    expect(PERSONALITY_GESTURE_EVENTS.twirl).toBe('completed');
    expect(PERSONALITY_GESTURE_EVENTS.scratch).toBe('failed');
  });

  it('三个动作都恰好有映射（没有漏网的）', () => {
    expect(Object.keys(PERSONALITY_GESTURE_EVENTS).sort()).toEqual(['salute', 'scratch', 'twirl']);
  });
});

describe('缺省画像与两种声明互不影响', () => {
  it('null / undefined / 空白人设 → EMPTY_PERSONALITY 的同一引用', () => {
    expect(resolvePersonality(null)).toBe(EMPTY_PERSONALITY);
    expect(resolvePersonality(undefined)).toBe(EMPTY_PERSONALITY);
    expect(resolvePersonality('   ')).toBe(EMPTY_PERSONALITY);
    expect(resolvePersonality('\n\n')).toBe(EMPTY_PERSONALITY);
  });

  it('非命中的人设 → EMPTY_PERSONALITY 的同一引用，字段都为 null', () => {
    const profile = resolvePersonality('# 角色定位 ROLE\n大项目执行者。');
    expect(profile).toBe(EMPTY_PERSONALITY);
    expect(profile.catchphrase).toBeNull();
    expect(profile.gesture).toBeNull();
  });

  it('EMPTY_PERSONALITY 是冻结的（调用方改不动共享缺省）', () => {
    expect(Object.isFrozen(EMPTY_PERSONALITY)).toBe(true);
  });

  it('口头禅与动作互不影响（同一人设里两行都在，各取各的）', () => {
    const persona = ['口头禅：稳住别慌', '个性动作：敬礼'].join('\n');
    const profile = resolvePersonality(persona);
    expect(profile.catchphrase).toBe('稳住别慌');
    expect(profile.gesture).toBe('salute');
  });

  it('只有口头禅没有动作 → 动作为 null；只有动作没有口头禅 → 口头禅为 null', () => {
    const onlyCatch = resolvePersonality('口头禅：稳住别慌');
    expect(onlyCatch.catchphrase).toBe('稳住别慌');
    expect(onlyCatch.gesture).toBeNull();

    const onlyGesture = resolvePersonality('个性动作：转圈');
    expect(onlyGesture.catchphrase).toBeNull();
    expect(onlyGesture.gesture).toBe('twirl');
  });
});

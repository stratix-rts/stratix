/**
 * 测试职责：**角色档案 → 个性档案索引**（@since task_210_03_02）。
 *   state.characters（core 广播的角色档案全表）→ 按角色 id 的个性档案索引
 *   （口头禅 + 个性动作），外加两份索引的等价判定（桥接层「变了才转发」的闸门）。
 * 输入：被测模块 src/world/bridge/personality-index.ts（纯函数，零 IO）。
 * 输出：断言（无返回值）。
 * 禁止事项：
 *   1. mock core —— 解析口径在 core/theme/personality.ts（唯一事实源），这里直接引；
 *   2. 在本文件实现解析逻辑 —— 这里只断言「谁进了索引 / 两份索引算不算等价」；
 *   3. import phaser —— 本层是纯函数（node 单测直接跑）。
 */

import type { CharacterView, WorldState } from '../../core/types';
import { personalityIndex, samePersonalityIndex } from '../bridge/personality-index';

/** 一个够用的角色档案（只用到人设解析关心的字段）。 */
function makeCharacter(id: string, persona: string): CharacterView {
  return {
    id,
    name: `角色 ${id}`,
    persona,
    level: 1,
    experience: 0,
  };
}

/** 只取 characters 一片的状态（其它字段与本测无关）。 */
function stateOf(characters: CharacterView[]): Pick<WorldState, 'characters'> {
  return { characters };
}

describe('personalityIndex：只收「声明了个性」的角色', () => {
  test('characters 为空数组 → 空索引', () => {
    const index = personalityIndex(stateOf([]));
    expect(index.size).toBe(0);
  });

  test('characters 缺省（键都没有）→ 空索引（不抛错）', () => {
    const index = personalityIndex({} as Pick<WorldState, 'characters'>);
    expect(index.size).toBe(0);
  });

  test('characters 不是数组 → 空索引（安静回落，不抛错）', () => {
    const index = personalityIndex({ characters: null } as unknown as Pick<WorldState, 'characters'>);
    expect(index.size).toBe(0);
  });

  test('只收口头禅的角色', () => {
    const index = personalityIndex(stateOf([makeCharacter('c1', '口头禅：收工')]));
    expect(index.size).toBe(1);
    expect(index.get('c1')).toEqual({ catchphrase: '收工', gesture: null });
  });

  test('只收个性动作的角色', () => {
    const index = personalityIndex(stateOf([makeCharacter('c1', '个性动作：敬礼')]));
    expect(index.size).toBe(1);
    expect(index.get('c1')).toEqual({ catchphrase: null, gesture: 'salute' });
  });

  test('两者都声明的角色照收（两个字段各取各的）', () => {
    const index = personalityIndex(
      stateOf([makeCharacter('c1', '口头禅：收工\n个性动作：转圈')])
    );
    expect(index.get('c1')).toEqual({ catchphrase: '收工', gesture: 'twirl' });
  });

  test('什么都没声明的角色不进索引（不制造无用数据）', () => {
    const index = personalityIndex(
      stateOf([makeCharacter('c1', '一个普通的严谨工程师，手很稳。')])
    );
    expect(index.size).toBe(0);
    expect(index.has('c1')).toBe(false);
  });

  test('声明了但内容为空 / 标签认不出 → 同样不进索引', () => {
    const index = personalityIndex(
      stateOf([
        makeCharacter('c1', '口头禅：'),
        makeCharacter('c2', '个性动作：翻滚'),
      ])
    );
    expect(index.size).toBe(0);
  });

  test('混合清单：只有有声明的进索引', () => {
    const index = personalityIndex(
      stateOf([
        makeCharacter('c1', '普通的人设'),
        makeCharacter('c2', '口头禅：收工'),
        makeCharacter('c3', '个性动作：挠头'),
      ])
    );
    expect(Array.from(index.keys())).toEqual(['c2', 'c3']);
  });

  test('单条坏数据（persona 不是字符串）不掀翻整份索引', () => {
    const broken = { ...makeCharacter('c1', 'x'), persona: 42 as unknown as string };
    const index = personalityIndex(stateOf([broken, makeCharacter('c2', '口头禅：收工')]));
    expect(index.size).toBe(1);
    expect(index.has('c2')).toBe(true);
  });
});

describe('samePersonalityIndex：两份索引算不算同一份', () => {
  test('同一份输入 → true', () => {
    const a = personalityIndex(stateOf([makeCharacter('c1', '口头禅：收工')]));
    const b = personalityIndex(stateOf([makeCharacter('c1', '口头禅：收工')]));
    expect(samePersonalityIndex(a, b)).toBe(true);
  });

  test('两个空索引 → true', () => {
    expect(samePersonalityIndex(personalityIndex(stateOf([])), personalityIndex(stateOf([])))).toBe(
      true
    );
  });

  test('键集合不同（多一个角色）→ false', () => {
    const a = personalityIndex(stateOf([makeCharacter('c1', '口头禅：收工')]));
    const b = personalityIndex(
      stateOf([makeCharacter('c1', '口头禅：收工'), makeCharacter('c2', '个性动作：敬礼')])
    );
    expect(samePersonalityIndex(a, b)).toBe(false);
    expect(samePersonalityIndex(b, a)).toBe(false);
  });

  test('键相同但角色 id 不同 → false', () => {
    const a = personalityIndex(stateOf([makeCharacter('c1', '口头禅：收工')]));
    const b = personalityIndex(stateOf([makeCharacter('c9', '口头禅：收工')]));
    expect(samePersonalityIndex(a, b)).toBe(false);
  });

  test('口头禅不同 → false', () => {
    const a = personalityIndex(stateOf([makeCharacter('c1', '口头禅：收工')]));
    const b = personalityIndex(stateOf([makeCharacter('c1', '口头禅：收尾')]));
    expect(samePersonalityIndex(a, b)).toBe(false);
  });

  test('个性动作不同 → false', () => {
    const a = personalityIndex(stateOf([makeCharacter('c1', '个性动作：敬礼')]));
    const b = personalityIndex(stateOf([makeCharacter('c1', '个性动作：转圈')]));
    expect(samePersonalityIndex(a, b)).toBe(false);
  });

  test('从有到无（角色不再声明个性）→ false', () => {
    const a = personalityIndex(stateOf([makeCharacter('c1', '口头禅：收工')]));
    const b = personalityIndex(stateOf([makeCharacter('c1', '普通的人设')]));
    expect(samePersonalityIndex(a, b)).toBe(false);
  });
});

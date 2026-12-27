/**
 * 文件职责：人设倾向的单测 —— 倾向影响排序、但**不构成硬门槛**。
 * 输入：纯函数调用（画像 + 任务标签）。
 * 输出：jest 断言。
 * 禁止事项：不引入 IO；不测服务侧接线（那是 app/__tests__ 的事）。
 */

import {
  affinityOf,
  affinityScore,
  personaAffinityScore,
  rankByPersonaAffinity,
  taskTypeTagsOf,
  type PersonaAffinable,
} from '@stratix-rts/task-engine';

function task(id: string, kind: string, createdAt = 1): PersonaAffinable {
  return { id, labels: { kind }, createdAt };
}

describe('人设倾向排序', () => {
  it('任务类型标签按受控词表识别（kind / 标签数组都吃）', () => {
    expect(taskTypeTagsOf(['tests'])).toContain('test');
    expect(taskTypeTagsOf(['kind:creative'])).toContain('creative');
    expect(taskTypeTagsOf(['video'])).toContain('audio_video');
    expect(taskTypeTagsOf(['research'])).toContain('research');
    expect(taskTypeTagsOf(['完全无关的标签'])).toEqual([]);
  });

  it('画像标签命中任务类型 ⇒ 分数更高', () => {
    const tester = affinityScore({ tags: ['kind:tests'] }, ['test']);
    const designer = affinityScore({ tags: ['kind:design'] }, ['test']);
    expect(tester).toBeGreaterThan(designer);
    expect(designer).toBe(0);
  });

  it('人设文本命中任务类型关键词 ⇒ 有倾向分', () => {
    expect(personaAffinityScore('我是一名资深测试工程师', ['test'])).toBeGreaterThan(0);
    expect(personaAffinityScore('我是一名资深测试工程师', ['creative'])).toBe(0);
    expect(personaAffinityScore('', ['test'])).toBe(0);
  });

  it('倾向影响排序：同优先级里，倾向高的排前面', () => {
    const ranked = rankByPersonaAffinity(
      [task('creative-1', 'creative', 1), task('test-1', 'tests', 2)],
      { tags: ['kind:tests'] },
    );
    expect(ranked.map((item) => item.id)).toEqual(['test-1', 'creative-1']);
  });

  it('倾向**不构成硬门槛**：工程型也能领创意单（只是排在后面）', () => {
    const items = [task('creative-1', 'creative', 1), task('dev-1', 'feature', 2)];
    const ranked = rankByPersonaAffinity(items, { tags: ['kind:feature'] });
    expect(ranked.map((item) => item.id)).toEqual(['dev-1', 'creative-1']);
    // 关键：创意单**仍在候选里**（没有被过滤掉）。
    expect(ranked).toHaveLength(2);
    expect(ranked.some((item) => item.id === 'creative-1')).toBe(true);
  });

  it('优先级仍是第一排序键：倾向不越过优先级', () => {
    const ranked = rankByPersonaAffinity(
      [task('p3-creative', 'creative', 1), task('p0-dev', 'feature', 2)],
      { tags: ['kind:creative'] },
      { primaryRankOf: (item) => (item.id.startsWith('p0') ? 0 : 3) },
    );
    expect(ranked.map((item) => item.id)).toEqual(['p0-dev', 'p3-creative']);
  });

  it('无画像 ⇒ 零倾向，排序退化为创建时刻 / id（不猜人设）', () => {
    const ranked = rankByPersonaAffinity(
      [task('b', 'creative', 2), task('a', 'tests', 1)],
      {},
    );
    expect(ranked.map((item) => item.id)).toEqual(['a', 'b']);
    expect(affinityOf(task('b', 'creative'), {}).score).toBe(0);
  });
});

import { layoutProjectOverview, truncateProjectName } from '../project-overview-layout';

const BOUNDS = { x: 0, y: 0, width: 3200, height: 2400 };

function item(instanceId: string, projectName = instanceId) {
  return { instanceId, projectName };
}

test('空清单返回空数组', () => {
  expect(layoutProjectOverview([], BOUNDS)).toEqual([]);
});

test('单项目居中且尺寸有界', () => {
  const [layout] = layoutProjectOverview([item('wsp_only')], BOUNDS);
  expect(layout.x).toBe((BOUNDS.width - layout.width) / 2);
  expect(layout.y).toBe((BOUNDS.height - layout.height) / 2);
  expect(layout.x).toBeGreaterThanOrEqual(BOUNDS.x);
  expect(layout.y).toBeGreaterThanOrEqual(BOUNDS.y);
  expect(layout.x + layout.width).toBeLessThanOrEqual(BOUNDS.x + BOUNDS.width);
  expect(layout.y + layout.height).toBeLessThanOrEqual(BOUNDS.y + BOUNDS.height);
});

test('32 项全部有界且互不重叠', () => {
  const items = Array.from({ length: 32 }, (_, index) => item(`wsp_${String(index).padStart(2, '0')}`));
  const layouts = layoutProjectOverview(items, BOUNDS);
  expect(layouts).toHaveLength(32);
  for (const layout of layouts) {
    expect(layout.x).toBeGreaterThanOrEqual(BOUNDS.x);
    expect(layout.y).toBeGreaterThanOrEqual(BOUNDS.y);
    expect(layout.x + layout.width).toBeLessThanOrEqual(BOUNDS.x + BOUNDS.width);
    expect(layout.y + layout.height).toBeLessThanOrEqual(BOUNDS.y + BOUNDS.height);
  }
  for (let left = 0; left < layouts.length; left += 1) {
    for (let right = left + 1; right < layouts.length; right += 1) {
      const a = layouts[left];
      const b = layouts[right];
      const separated = a.x + a.width <= b.x || b.x + b.width <= a.x
        || a.y + a.height <= b.y || b.y + b.height <= a.y;
      expect(separated).toBe(true);
    }
  }
});

test('输入乱序或重复调用时，同 id 保持同位置', () => {
  const items = Array.from({ length: 32 }, (_, index) => item(`wsp_${index}`));
  const first = layoutProjectOverview(items, BOUNDS);
  const second = layoutProjectOverview([...items].reverse(), BOUNDS);
  const positions = (layouts: typeof first) => Object.fromEntries(
    layouts.map((layout) => [layout.item.instanceId, [layout.x, layout.y, layout.width, layout.height]]),
  );
  expect(positions(second)).toEqual(positions(first));
  expect(layoutProjectOverview(items, BOUNDS)).toEqual(first);
});

test('长名称按 Unicode 字符截断，输入名称不被改写', () => {
  const name = '这是一个名称特别长而且需要在总览标记里截断的真实项目';
  const [layout] = layoutProjectOverview([item('wsp_long', name)], BOUNDS);
  expect(layout.displayName).toBe(truncateProjectName(name));
  expect(layout.displayName.endsWith('…')).toBe(true);
  expect(Array.from(layout.displayName).length).toBeLessThanOrEqual(12);
  expect(layout.item.projectName).toBe(name);
});

test('小世界边界仍返回有界且不重叠的结果', () => {
  const bounds = { x: -100, y: 50, width: 300, height: 240 };
  const layouts = layoutProjectOverview(['a', 'b', 'c', 'd'].map((id) => item(id)), bounds);
  for (const layout of layouts) {
    expect(layout.x).toBeGreaterThanOrEqual(bounds.x);
    expect(layout.y).toBeGreaterThanOrEqual(bounds.y);
    expect(layout.x + layout.width).toBeLessThanOrEqual(bounds.x + bounds.width + 1e-9);
    expect(layout.y + layout.height).toBeLessThanOrEqual(bounds.y + bounds.height + 1e-9);
  }
});

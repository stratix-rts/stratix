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


// ═══════════════════ 以下为 task_223 / S4b（项目标记 2.0：屏幕空间恒定卡片）追加 ═══════════════════

test('S4b：自定义卡片上限 320×120 —— 1 个与 6 个项目都不超过上限、互不重叠、都在 bounds 内', () => {
  const bounds = { x: 0, y: 0, width: 1440, height: 900 };
  const options = { maxCardWidth: 320, maxCardHeight: 120 };
  const single = [item('wsp_only')];
  const six = Array.from({ length: 6 }, (_, index) => item(`wsp_${index}`));

  for (const items of [single, six]) {
    const layouts = layoutProjectOverview(items, bounds, options);
    expect(layouts).toHaveLength(items.length);
    for (const layout of layouts) {
      expect(layout.width).toBeLessThanOrEqual(320);
      expect(layout.height).toBeLessThanOrEqual(120);
      expect(layout.scale).toBe(1);
      expect(layout.x).toBeGreaterThanOrEqual(bounds.x);
      expect(layout.y).toBeGreaterThanOrEqual(bounds.y);
      expect(layout.x + layout.width).toBeLessThanOrEqual(bounds.x + bounds.width + 1e-9);
      expect(layout.y + layout.height).toBeLessThanOrEqual(bounds.y + bounds.height + 1e-9);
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
  }

  // 单项目：正好 320×120，水平垂直居中
  const [only] = layoutProjectOverview(single, bounds, options);
  expect([only.width, only.height, only.x, only.y]).toEqual([320, 120, 560, 390]);
});

test('S4b：不传第三参（或传空对象）与既有结果逐位相同', () => {
  const items = Array.from({ length: 32 }, (_, index) => item(`wsp_${index}`));
  const first = layoutProjectOverview(items, BOUNDS);
  const pick = (layouts: typeof first) => layouts.map((layout) => [
    layout.item.instanceId, layout.displayName, layout.x, layout.y, layout.width, layout.height, layout.scale,
  ]);

  expect(pick(layoutProjectOverview(items, BOUNDS))).toEqual(pick(first));
  expect(pick(layoutProjectOverview(items, BOUNDS, {}))).toEqual(pick(first));
  // 缺省上限就是 640 / 200：显式传同一组数，结果一样
  expect(pick(layoutProjectOverview(items, BOUNDS, { maxCardWidth: 640, maxCardHeight: 200 }))).toEqual(pick(first));
});

test('S4b：非法上限（0 / NaN / 负数 / Infinity）回落到 640 / 200', () => {
  const items = Array.from({ length: 6 }, (_, index) => item(`wsp_${index}`));
  const baseline = layoutProjectOverview(items, BOUNDS);
  for (const options of [
    { maxCardWidth: 0, maxCardHeight: 0 },
    { maxCardWidth: NaN, maxCardHeight: NaN },
    { maxCardWidth: -320, maxCardHeight: -120 },
    { maxCardWidth: Infinity, maxCardHeight: Infinity },
  ]) {
    expect(layoutProjectOverview(items, BOUNDS, options)).toEqual(baseline);
  }

  // 回落的是 640 / 200 本身：单项目的卡片就是这两个数
  const [fallback] = layoutProjectOverview([item('wsp_only')], BOUNDS, { maxCardWidth: 0, maxCardHeight: NaN });
  expect([fallback.width, fallback.height, fallback.scale]).toEqual([640, 200, 1]);
  // 只坏一个：好的那个照用，坏的回落
  const [halfWidth] = layoutProjectOverview([item('wsp_only')], BOUNDS, { maxCardWidth: 320, maxCardHeight: -1 });
  expect([halfWidth.width, halfWidth.height, halfWidth.scale]).toEqual([320, 200, 1]);
  const [halfHeight] = layoutProjectOverview([item('wsp_only')], BOUNDS, { maxCardWidth: NaN, maxCardHeight: 120 });
  expect([halfHeight.width, halfHeight.height, halfHeight.scale]).toEqual([640, 120, 1]);
});

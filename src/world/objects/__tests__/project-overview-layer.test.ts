/**
 * @jest-environment node
 */

jest.mock('phaser', () => ({ __esModule: true, default: {} }));

import type Phaser from 'phaser';
import type { ProjectOverviewItem } from '../../bridge/bus-adapter';
import { WORLD_PALETTE } from '../../theme';
import { canEnterProject, ProjectOverviewLayer, projectOverviewStatusLines } from '../project-overview-layer';

class FakeGraphics {
  readonly borders: Array<{ width: number; color: number }> = [];
  destroyed = false;

  fillStyle(): this { return this; }
  fillRoundedRect(): this { return this; }
  lineStyle(width: number, color: number): this {
    this.borders.push({ width, color });
    return this;
  }
  strokeRoundedRect(): this { return this; }
  destroy(): void { this.destroyed = true; }
}

class FakeText {
  visible = true;
  destroyed = false;
  constructor(readonly text: string) {}
  setOrigin(): this { return this; }
  setDepth(): this { return this; }
  setVisible(visible: boolean): this { this.visible = visible; return this; }
  destroy(): void { this.destroyed = true; }
}

class FakeContainer {
  visible = true;
  destroyed = false;
  constructor(readonly children: unknown[]) {}
  setDepth(): this { return this; }
  setVisible(visible: boolean): this { this.visible = visible; return this; }
  destroy(): void {
    this.destroyed = true;
    for (const child of this.children) (child as FakeGraphics | FakeText).destroy();
  }
}

function fakeScene() {
  const containers: FakeContainer[] = [];
  const texts: FakeText[] = [];
  const scene = {
    add: {
      graphics: () => new FakeGraphics(),
      text: (_x: number, _y: number, text: string) => {
        const object = new FakeText(text);
        texts.push(object);
        return object;
      },
      container: (_x: number, _y: number, children: unknown[]) => {
        const object = new FakeContainer(children);
        containers.push(object);
        return object;
      },
    },
  };
  return { scene: scene as unknown as Phaser.Scene, containers, texts };
}

function item(patch: Partial<ProjectOverviewItem> = {}): ProjectOverviewItem {
  return {
    instanceId: 'wsp_alpha',
    projectName: 'Alpha',
    current: false,
    archived: false,
    active: true,
    activeTaskCount: 2,
    // 非当前副本（current: false）走的是缓存摘要那条路：缓存里没有这两项 ⇒ 未知（null），不填 0
    queuedTaskCount: null,
    unitStatusCounts: null,
    // 同理（task_223 / S4a）：缓存摘要没有单位明细、没有异常分项 ⇒ 未知（null）
    units: null,
    anomalyLabels: null,
    hasAnomaly: false,
    directoryMissing: false,
    ...patch,
  };
}

const BOUNDS = { x: 0, y: 0, width: 3200, height: 2400 };

test('当前项目使用既有主色粗描边，摘要展示真实值', () => {
  const { scene, containers, texts } = fakeScene();
  const layer = new ProjectOverviewLayer(scene, BOUNDS);
  layer.sync([item({ current: true })]);

  const graphics = containers[0].children[0] as FakeGraphics;
  expect(graphics.borders).toEqual([{ width: 6, color: WORLD_PALETTE.unit }]);
  expect(texts.map((text) => text.text)).toEqual([
    'Alpha',
    '当前 · 活跃 是 · 在办 2 · 异常 无',
    '目录 正常 · 点击进入',
  ]);
  layer.destroy();
});

test('空清单显示暂无项目；未收到清单不冒充空态', () => {
  const { scene, texts } = fakeScene();
  const layer = new ProjectOverviewLayer(scene, BOUNDS);
  layer.sync(null);
  expect(layer.empty).toBe(false);
  expect(texts).toHaveLength(0);

  layer.sync([]);
  expect(layer.empty).toBe(true);
  expect(layer.markerCount).toBe(0);
  expect(texts.map((text) => text.text)).toEqual(['暂无项目']);
  layer.destroy();
});

test('归档与目录丢失明示且不可进入；缺失摘要显示未知', () => {
  const archived = item({ archived: true, active: null, activeTaskCount: null, hasAnomaly: null });
  const missing = item({ directoryMissing: true, hasAnomaly: true });
  expect(canEnterProject(archived)).toBe(false);
  expect(canEnterProject(missing)).toBe(false);
  expect(projectOverviewStatusLines(archived)).toEqual([
    '活跃 未知 · 在办 未知 · 异常 未知',
    '目录 正常 · 已归档 · 不可进入',
  ]);
  expect(projectOverviewStatusLines(missing)[1]).toBe('目录 丢失 · 不可进入');
  expect(canEnterProject(item())).toBe(true);
});

test('隐藏后命中失效；隐藏期间同步不会抢回可见性', () => {
  const { scene, containers } = fakeScene();
  const layer = new ProjectOverviewLayer(scene, BOUNDS);
  layer.sync([item()]);
  expect(layer.hitTest(1600, 1200)?.instanceId).toBe('wsp_alpha');

  layer.setVisible(false);
  expect(layer.visible).toBe(false);
  expect(containers[0].visible).toBe(false);
  expect(layer.hitTest(1600, 1200)).toBeNull();

  layer.sync([item({ projectName: ' renamed ' })]);
  expect(containers[1].visible).toBe(false);
  layer.setVisible(true);
  expect(containers[1].visible).toBe(true);
  layer.destroy();
  expect(containers[1].destroyed).toBe(true);
});

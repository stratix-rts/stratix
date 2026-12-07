/**
 * @jest-environment node
 */

import * as fs from 'fs';
import * as path from 'path';

const SOURCE = fs.readFileSync(path.join(__dirname, '..', 'scenes', 'BattlefieldScene.ts'), 'utf8');

function method(signature: string): string {
  const start = SOURCE.indexOf(signature);
  if (start < 0) throw new Error(`方法不存在：${signature}`);
  let depth = 0;
  for (let index = SOURCE.indexOf('{', start); index < SOURCE.length; index += 1) {
    if (SOURCE[index] === '{') depth += 1;
    if (SOURCE[index] === '}') {
      depth -= 1;
      if (depth === 0) return SOURCE.slice(start, index + 1);
    }
  }
  throw new Error(`方法括号不配对：${signature}`);
}

test('标记层在状态重放前装配，并在 shutdown 回收', () => {
  const create = method('create(): void {');
  expect(create.indexOf('new ProjectOverviewLayer(')).toBeGreaterThan(0);
  expect(create.indexOf('new ProjectOverviewLayer(')).toBeLessThan(create.indexOf('this.bridge.refresh?.()'));
  expect(method('private onShutdown(): void {')).toContain('this.projectOverviewLayer.destroy()');
});

test('顶栏与 ESC 的公共全景路径显示标记；细节镜头路径隐藏', () => {
  expect(method('private cameraHome(durationMs: number): void {')).toContain('this.setProjectOverviewVisible(true)');
  expect(method('private cameraHomeNow(): void {')).toContain('this.setProjectOverviewVisible(true)');
  expect(method('private tweenCameraTo(')).toContain('this.setProjectOverviewVisible(false)');
  expect(method('syncCameraCenter(x: number, y: number): void {')).toContain('this.setProjectOverviewVisible(false)');
  expect(method('private applyPanDelta(dx: number, dy: number): void {')).toContain('this.setProjectOverviewVisible(false)');
  expect(method('private frameFirstTaskRegion(')).toContain('this.setProjectOverviewVisible(false)');
  expect(method('private setProjectOverviewVisible(visible: boolean): void {')).toContain('this.projectOverviewLayer.setVisible(visible)');
});

test('状态同步只更新标记，不读或写相机', () => {
  const sync = method('syncProjectOverview(items: readonly ProjectOverviewItem[]): void {');
  expect(sync).toContain('this.projectOverviewLayer.sync(items)');
  expect(sync).not.toMatch(/this\.view|camera|tween|overviewPose/);
});

test('项目标记点击先做不可进入护栏，再发 project.click，不落单位选择', () => {
  const down = method('private onPointerDown(pointer: Phaser.Input.Pointer): void {');
  const up = method('private onPointerUp(pointer: Phaser.Input.Pointer): void {');
  expect(down).toContain("this.dragMode = 'project'");
  expect(up).toContain('canEnterProject(start)');
  expect(up.indexOf('canEnterProject(start)')).toBeLessThan(up.indexOf('this.bridge.projectClick(start.instanceId)'));
  const projectBranch = up.slice(up.indexOf("if (mode === 'project')"), up.indexOf("if (mode === 'box')"));
  expect(projectBranch).not.toContain('selectionBox');
  expect(projectBranch).not.toContain('unitClick');
});

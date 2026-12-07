/**
 * 单测：组合根接线（@since task_224 / S2b）—— 相机视图态端口接进 main-entry.ts。
 *
 *   手法同 world-navigation-preferences.test.ts 的「组合根接入状态观察」：读源码文本钉接线。
 *   why 读源码而不是真启动：main-entry.ts 是 vite build 的唯一装配脚本（要 Phaser、要 DOM 容器），
 *   不在 jest 里起；接线断了（端口没建 / 没喂给主屏 / 喂错了读口）这里先红。
 *   端口自己的行为（订阅即推、只认 camera.viewmode、facts 现算）在 camera-view-port.test.ts。
 * @jest-environment node
 */

import * as fs from 'fs';
import * as path from 'path';

const source = fs.readFileSync(path.join(__dirname, '..', 'main', 'main-entry.ts'), 'utf8');

/** createMainScreen(adapter, { … }) 的选项块（从调用起点到主屏挂载之前）。 */
const mainScreenOptions = source.slice(
  source.indexOf('const screen = createMainScreen(adapter, {'),
  source.indexOf('const unmountScreen = screen.mount(hudRoot);'),
);

/** createCameraViewPort({ … }) 的建端口块（从调用起点到它的收尾）。 */
const PORT_CALL = 'const cameraView = createCameraViewPort({';
const portBlock = source.slice(source.indexOf(PORT_CALL), source.indexOf('});', source.indexOf(PORT_CALL)));

describe('task_224 / S2b：组合根接入相机视图态端口', () => {
  test('端口建在组合根：core/bus 的 onWorldEvent + worldStore 读口 + world 的 projectOverviewItems', () => {
    expect(source).toContain("import { createCameraViewPort } from './camera-view-port';");
    expect(source).toContain('createCameraViewPort({');
    // 三个注入件逐个钉在建端口块里（读口换错 = 品牌位读到别的世界态 / 播报另算一份口径）。
    expect(portBlock.length).toBeGreaterThan(0);
    expect(portBlock).toContain('onWorldEvent,');
    expect(portBlock).toContain('getState: () => worldStore.getState()');
    expect(portBlock).toContain('overviewItems: (state) => projectOverviewItems(state)');
  });

  test('端口经 createMainScreen 的 cameraView 选项喂给主屏：单独一行 cameraView,', () => {
    expect(mainScreenOptions.length).toBeGreaterThan(0);
    // 单独一行（不是别的表达式里恰好含有这个词）。
    expect(mainScreenOptions).toMatch(/^ {4}cameraView,\r?$/m);
    // 与 worldSync 状态条同一条装配路：两个端口在同一个选项块里。
    expect(mainScreenOptions).toContain('worldSync: worldSyncStatus,');
  });

  test('顺序：端口先建、后交给主屏（建在后面 = 主屏拿到的是还没赋值的量）', () => {
    const builtAt = source.indexOf(PORT_CALL);
    const handedAt = source.indexOf('const screen = createMainScreen(adapter, {');
    expect(builtAt).toBeGreaterThan(-1);
    expect(handedAt).toBeGreaterThan(builtAt);
  });
});

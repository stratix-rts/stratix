/**
 * 单测：组合根接线（@since task_226 / S6-2b）—— 项目抽屉挂进 main-entry.ts。
 *
 *   手法同 camera-view-wiring.test.ts：读源码文本钉接线。why 读源码而不是真启动：main-entry.ts 是
 *   vite build 的唯一装配脚本（要 Phaser、要 DOM 容器），不在 jest 里起；接线断了这里先红。
 *   抽屉自己的行为在 src/hud/__tests__/project-drawer.test.ts；顶栏按钮与开关端口在 main-screen.test.ts。
 * @jest-environment node
 */

import * as fs from 'fs';
import * as path from 'path';

const source = fs.readFileSync(path.join(__dirname, '..', 'main', 'main-entry.ts'), 'utf8');
const MOUNT_CALL = 'const projectDrawer = mountProjectDrawer(';
const mountAt = source.indexOf(MOUNT_CALL);
const TOGGLE_CALL = 'const projectDrawerToggle: ProjectDrawerTogglePort = {';
const toggleAt = source.indexOf(TOGGLE_CALL);
/** 抽屉装配块：从挂载那一行到开关端口收尾。 */
const block = source.slice(mountAt, source.indexOf('  };\n', toggleAt) + 5);
const mainScreenOptions = source.slice(
  source.indexOf('const screen = createMainScreen(adapter, {'),
  source.indexOf('const unmountScreen = screen.mount(hudRoot);'),
);

describe('task_226 / S6-2b：组合根挂载项目抽屉', () => {
  test('抽屉挂在 #hud-side，端口复用 atlasPort（结构兼容 ProjectDrawerPort）', () => {
    expect(source).toContain("import { mountProjectDrawer, PROJECT_DRAWER_OPEN_EVENT, type ProjectDrawerOpenDetail } from '../../hud/panels/project-drawer';");
    expect(mountAt).toBeGreaterThan(-1);
    expect(source).toContain('const projectDrawer = mountProjectDrawer({ ...adapter, port: atlasPort }, hudSide);');
  });

  test('焦点归还与外部点击豁免都指向顶栏「项目」按钮；焦点在 Esc 那一刻才取（给的是函数）', () => {
    // 可聚焦的是 strat-button 内层的 <button>（真浏览器实测：宿主没有 tabindex，focus() 落不到它上）。
    expect(block).toContain("return toggle?.shadowRoot?.querySelector<HTMLElement>('button') ?? toggle;");
    expect(block).toContain("projectDrawer.element.dismissExemptSelector = '[data-role=\"project-drawer-toggle\"]';");
  });

  test('上沿量测：顶栏实测高 + 8px 写 --project-drawer-top（量不到回落规格高）；主屏重绘与窗口变化都重量', () => {
    expect(block).toContain("document.querySelector('.hud-topbar')?.getBoundingClientRect().height");
    expect(block).toContain('TOPBAR_METRICS.heightPx) + 8');
    expect(block).toContain("projectDrawer.element.style.setProperty('--project-drawer-top', `${Math.round(top)}px`);");
    expect(block).toContain('projectDrawerTopObserver?.observe(hudRoot, { childList: true, subtree: true });');
    expect(block).toContain("window.addEventListener('resize', syncProjectDrawerTop);");
  });

  test('空态自动展开：没有活动项目才展开；进了项目只收「自动展开过的那一次」', () => {
    expect(block).toContain('if (state.activeInstanceId === null) {');
    expect(block).toMatch(/projectDrawerAutoOpened = true;\s*\n\s*projectDrawer\.element\.setOpen\(true\);/);
    expect(block).toMatch(/if \(projectDrawerAutoOpened && projectDrawer\.element\.open\) \{\s*\n\s*projectDrawerAutoOpened = false;\s*\n\s*projectDrawer\.element\.setOpen\(false\);/);
  });

  test('开关端口经 createMainScreen 的 projectDrawer 选项喂给主屏：单独一行', () => {
    expect(mainScreenOptions.length).toBeGreaterThan(0);
    expect(mainScreenOptions).toMatch(/^ {4}projectDrawer: projectDrawerToggle,\r?$/m);
  });

  test('顺序：抽屉与开关端口先建、后交给主屏', () => {
    const handedAt = source.indexOf('const screen = createMainScreen(adapter, {');
    expect(mountAt).toBeGreaterThan(-1);
    expect(toggleAt).toBeGreaterThan(mountAt);
    expect(handedAt).toBeGreaterThan(toggleAt);
  });

  test('收尾：退状态订阅 + 摘量测 + 卸抽屉', () => {
    const unmountAt = source.indexOf('projectDrawer.unmount();');
    expect(unmountAt).toBeGreaterThan(mountAt);
    expect(source).toContain('stopProjectDrawerSync();');
    expect(source).toContain('projectDrawerTopObserver?.disconnect();');
    expect(source).toContain("window.removeEventListener('resize', syncProjectDrawerTop);");
  });

  test('镜头推进监听挂在抽屉元素上（原 Atlas 卡片双击事件，task_226 / S7）；收尾时摘掉', () => {
    expect(source).toContain("import { ATLAS_FOCUS_EVENT, type AtlasFocusDetail } from '../../hud/lib/atlas-focus-event';");
    expect(source).toContain('projectDrawer.element.addEventListener(ATLAS_FOCUS_EVENT, onAtlasFocus);');
    expect(source).toContain('projectDrawer.element.removeEventListener(ATLAS_FOCUS_EVENT, onAtlasFocus);');
    expect(source).toMatch(/kind: 'task',\s*\n\s*instanceId: detail\.instanceId,\s*\n\s*taskId: detail\.taskId \?\? undefined,/);
  });

  test('Atlas 页的挂载代码已删（task_226 / S7）', () => {
    for (const gone of ['mountAtlasScreen', 'syncAtlasLayer', 'stopAtlasLayer', 'atlasHost', 'unmountAtlasScreen', "screens/atlas-screen'"]) {
      expect(source).not.toContain(gone);
    }
  });
});

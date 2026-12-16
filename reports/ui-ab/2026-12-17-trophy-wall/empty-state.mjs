/**
 * 战果墙 · 空态 / 无记录态证据页（@since task_1797441293405_14）。
 *
 * why 单独一页：真实实例上的战果墙读的是**真实信封**（有数）⇒ 空态没法在真机上演。
 *   这一页用**同一个**组件、**同一个**皮肤 token，挂一个**没有读口**的依赖
 *   （port = null）⇒ 组件走「读口未接线 / 全章未记录」那条真实代码路径 ——
 *   不是画一张假的空墙。
 *
 * 用法：vite 起在 7740 ⇒ 打开
 *   http://127.0.0.1:7740/reports/ui-ab/2026-12-17-trophy-wall/empty-state.html
 */
import defaultCss from '../../../src/hud/theme/tokens-default.css?inline';
import pixelCss from '../../../src/hud/theme/tokens-pixel.css?inline';

import { mountTrophyWall } from '../../../src/hud/panels/trophy-wall';

const style = document.createElement('style');
style.textContent = `${defaultCss}\n${pixelCss}`;
document.head.appendChild(style);

const host = document.createElement('div');
document.body.appendChild(host);

// port = null ⇒ 组件报「任务结果读口未接线」，五枚勋章全是「未记录」。
const handle = mountTrophyWall({ port: null }, host);
handle.element.setOpen(true);
document.body.dataset.trophyReady = '1';

/**
 * A/B 取证页 · 候选侧：泳道编排视图（第三刀：列头段名 + 返修入口）。
 *
 * 数据：与 A 侧**同一份**夹具信封（fixture-envelopes.ts 里的同一个数组）。
 * 视图：本单新增的 <strat-swimlane>（src/hud/panels/swimlane.ts）。
 */

import '../../../src/hud/theme/tokens-default.css';
import { mountSwimlane } from '../../../src/hud/panels/swimlane';

import { fixtureList, FIXTURE_STATE } from './fixture-envelopes';

const host = document.querySelector<HTMLElement>('#swimlane-host');
if (!host) throw new Error('缺少 #swimlane-host');

const handle = mountSwimlane({
  port: {
    async list(view) {
      return { tasks: fixtureList(view), nextCursor: null };
    },
  },
  subscribe: (handler) => {
    handler(FIXTURE_STATE);
    return () => {};
  },
}, host);

// 泳道是覆盖层视图：默认收起 ⇒ 取证时打开（与用户点看板『编排』按钮同一条路径）。
handle.element.setOpen(true);

// 取证脚本等这个标记再截图（不等固定毫秒数）。
document.body.dataset.swimlaneReady = '1';

/**
 * A/B 取证页 · 候选侧的**列头展开态**（第三刀）。
 *
 * 数据：与候选侧主图**同一份**夹具（同一个数组对象）。
 * 动作：把列头里的「展开」全部打开 ⇒ 逐字全文直接摊在图上（截断不等于丢信息）。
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

handle.element.setOpen(true);

// 取数渲染完再展开（等一拍）：先让视图把列头画出来，再把每个「展开」打开。
setTimeout(() => {
  const root = handle.element.shadowRoot;
  for (const details of Array.from(root?.querySelectorAll<HTMLDetailsElement>('[data-role="axis-expand"]') ?? [])) {
    details.open = true;
  }
  document.body.dataset.swimlaneReady = '1';
}, 50);

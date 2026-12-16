/**
 * A/B 取证页 · 候选侧的**空态**（第三刀）。
 *
 * 数据：同一个夹具读口，但读口返回**空信封数组** ⇒ 泳道没有多段编排 ⇒ 视图画诚实的空态。
 * why 要单独取证：空态也是呈现的一部分 —— 「没有编排」必须看得见，不能靠脑补。
 */

import '../../../src/hud/theme/tokens-default.css';
import { mountSwimlane } from '../../../src/hud/panels/swimlane';

import { FIXTURE_STATE } from './fixture-envelopes';

const host = document.querySelector<HTMLElement>('#swimlane-host');
if (!host) throw new Error('缺少 #swimlane-host');

const handle = mountSwimlane({
  port: {
    async list() {
      return { tasks: [], nextCursor: null };
    },
  },
  subscribe: (handler) => {
    handler(FIXTURE_STATE);
    return () => {};
  },
}, host);

handle.element.setOpen(true);

document.body.dataset.swimlaneReady = '1';

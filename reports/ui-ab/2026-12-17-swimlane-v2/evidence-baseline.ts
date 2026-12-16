/**
 * A/B 取证页 · 基线侧：**第一刀**（task_1797434559915_12）的泳道实现，逐字取自
 * `HEAD:src/hud/panels/swimlane.ts` 与 `HEAD:src/hud/panels/swimlane-catalog.ts`，
 * 只改了 import 路径（仓内相对路径 → 仓根相对路径）。
 *
 * why 留一份基线源码在证据目录里：前后 PNG 必须是**同一视口、同一份夹具**，
 *   否则拼图里的差异分不清是「实现变了」还是「窗口变了」。
 *   基线不重新实现、不手抄 —— 是 git 里那份的副本（改路径除外）。
 */

import '../../../src/hud/theme/tokens-default.css';
import { mountSwimlane } from './baseline/swimlane';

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

document.body.dataset.swimlaneReady = '1';

/**
 * A/B 取证页 · A 侧：任务看板（**基线的卡片列表视图**）。
 *
 * 数据：与 B 侧**同一份**夹具信封（fixture-envelopes.ts 里的同一个数组）。
 * 视图：任务看板组件（src/hud/panels/task-board.ts）。
 *
 * why A 侧用候选分支里的看板组件：本单对 task-board.ts 的改动**只有**头栏一个『编排』入口按钮
 *   与一条配套 CSS；卡片渲染代码逐字未动（见 git diff src/hud/panels/task-board.ts）。
 *   真正逐字相同的基线页在 master 检出上，本轮**禁写主检出**，故用候选分支的同款看板充当 A 侧，
 *   差别（多一个入口按钮）在 verdict 里写明。
 */

import '../../../src/hud/theme/tokens-default.css';
import { mountTaskBoard } from '../../../src/hud/panels/task-board';

import { fixtureList, FIXTURE_ENVELOPES, FIXTURE_STATE } from './fixture-envelopes';

const host = document.querySelector<HTMLElement>('#board-host');
if (!host) throw new Error('缺少 #board-host');

mountTaskBoard({
  dispatch: () => {},
  subscribe: (handler) => {
    handler(FIXTURE_STATE);
    return () => {};
  },
  port: {
    async list(view) {
      return { tasks: fixtureList(view), nextCursor: null };
    },
    async get(taskId: string) {
      const found = FIXTURE_ENVELOPES.find((item) => item.taskId === taskId);
      if (!found) throw new Error(`夹具里没有这条任务：${taskId}`);
      return found;
    },
    async readOutput() {
      return null;
    },
  },
}, host);

document.body.dataset.boardReady = '1';

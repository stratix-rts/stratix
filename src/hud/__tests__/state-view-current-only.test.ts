/**
 * §十：状态视图只展示当前状态；历史进度归回放组件或右侧账本/面板。
 *
 * @jest-environment jsdom
 */

import { createStore } from '../../core/store';
import type { CharacterTask, CharacterView, UnitView, WorldState } from '../../core/types';
import { createHudBusAdapter } from '../bridge/bus-adapter';
import { resolveAgentPanel } from '../panels/agent-catalog';
import {
  AGENT_PANEL_TAG,
  type StratAgentPanelElement,
} from '../panels/agent-panel';
import { createMainScreen } from '../screens/main-screen';
import { renderMainScreenLayout, type MainScreenLayoutModel } from '../screens/main-screen-layout';
import type { ThemeController, ThemeId } from '../theme/theme-controller';

const PAST_AT = 1_700_000_000_000;
const CURRENT_AT = 1_800_000_000_000;

function task(patch: Partial<CharacterTask> & Pick<CharacterTask, 'id' | 'status'>): CharacterTask {
  return {
    characterId: 'ch_huilan',
    prompt: `任务 ${patch.id}`,
    createdAt: PAST_AT,
    startedAt: null,
    endedAt: null,
    output: '',
    missionId: null,
    ...patch,
  };
}

const unit: UnitView = {
  id: 'unit_huilan',
  characterId: 'ch_huilan',
  name: '绘岚',
  status: 'busy',
  missionId: null,
  power: 3,
};

const character: CharacterView = {
  id: 'ch_huilan',
  name: '绘岚',
  persona: '像素美术主设计',
  level: 6,
  experience: 1550,
  contextEnabled: true,
};

function stateWithCurrentAndHistory(): WorldState {
  return {
    units: [unit],
    missions: [],
    selection: { unitIds: [unit.id], previewUnitIds: [], revision: 1 },
    characters: [character],
    notices: [],
    links: [],
    messages: [],
    tasks: [
      task({
        id: 'task_history',
        status: 'completed',
        prompt: '过去时间点已经完成',
        startedAt: PAST_AT,
        endedAt: PAST_AT + 1_000,
      }),
      task({
        id: 'task_current',
        status: 'running',
        prompt: '当前正在评审状态视图',
        createdAt: CURRENT_AT,
        startedAt: CURRENT_AT,
      }),
    ],
  };
}

function modelKeys(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(modelKeys);
  if (typeof value !== 'object' || value === null) return [];
  return Object.entries(value).flatMap(([key, child]) => [key, ...modelKeys(child)]);
}

describe('§十 状态视图只渲染当前', () => {
  test('主屏布局模型不消费历史进度字段，回放只有独立槽位', () => {
    const model: MainScreenLayoutModel & Record<string, unknown> = {
      initialTask: '当前正在评审状态视图',
      soundVolume: 70,
      soundVolumeLabel: '70%',
      themeLabel: '默认',
      themeId: 'default',
      infoLayer: 'L1',
      historicalProgress: '过去时间点已经完成',
      replayCursorAt: PAST_AT,
    };
    const html = renderMainScreenLayout(model);

    expect(html).toContain('当前正在评审状态视图');
    expect(html).not.toContain('过去时间点已经完成');
    expect(html).not.toContain(String(PAST_AT));
    expect(html).not.toContain('historicalProgress');
    expect(html).not.toContain('replayCursorAt');
    expect(html.match(/data-role="replay"/g)).toHaveLength(1);
    expect(html).toContain('data-role="log-drawer"');
    expect(html).toContain('data-role="status-screen"');
  });

  test('单位卡模型与渲染树不含历史进度、过去时刻或回放字段', () => {
    const state = stateWithCurrentAndHistory();
    const resolved = resolveAgentPanel(state);
    expect(resolved.detail?.taskQueue.summary).toBe('当前正在评审状态视图');

    const keys = modelKeys(resolved.detail);
    expect(keys).not.toEqual(expect.arrayContaining([
      'history',
      'historicalProgress',
      'progress',
      'replay',
      'replayAt',
      'createdAt',
      'startedAt',
      'endedAt',
      'completedAt',
      'cursorAt',
    ]));

    const store = createStore(state);
    const themeController: ThemeController = {
      apply: (_id: ThemeId) => undefined,
      get current(): ThemeId | null { return null; },
      subscribe: () => () => undefined,
    };
    const adapter = createHudBusAdapter({
      themeController,
      onState: (handler) => store.subscribe(handler),
      emitCommand: () => {},
    });
    adapter.mount();
    store.patch(state);
    const host = document.createElement('div');
    document.body.appendChild(host);
    const screen = createMainScreen(adapter);
    const unmount = screen.mount(host);
    store.patch(state);

    const panel = host.querySelector(AGENT_PANEL_TAG) as StratAgentPanelElement;
    const root = panel.shadowRoot;
    expect(panel.lastState?.tasks?.map((item) => item.id)).toEqual(['task_current']);
    expect(root?.querySelector('[data-role="task-queue"]')?.textContent)
      .toBe('当前正在评审状态视图');
    expect(root?.querySelector('[data-role="status"]')?.textContent).toBe('忙碌');
    expect(root?.querySelector('[data-task="task_history"]')).toBeNull();
    expect(root?.textContent).not.toContain('过去时间点已经完成');
    expect(root?.querySelector(
      'progress, time, [data-role="history"], [data-role="historical-progress"], '
      + '[data-role="replay"], [data-role="replay-progress"]',
    )).toBeNull();
    expect(root?.innerHTML).not.toContain(String(PAST_AT));
    expect(root?.innerHTML).not.toContain(String(CURRENT_AT));

    unmount();
    host.remove();
  });
});

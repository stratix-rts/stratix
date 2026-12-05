/**
 * task_236：RTS 顶栏「当前任务」与任务看板「进行中」同源。
 *
 * 背景：顶栏「当前任务」原先读 WorldState.missions（战场编组任务），把未终结的编组任务
 *   当成"正在做的角色任务"；任务看板的「进行中」列读的是角色任务（结果信封 / 角色任务投影）。
 *   两处口径不同源 ⇒ owner 场景：missions=[] 且角色任务确实在跑，顶栏却写「暂无进行中的任务」。
 *
 * 本文件钉住：
 *   1. 口径 —— 「进行中」只认 running / awaiting_approval（queued 属待完成，终态不显示）；
 *   2. 真源 —— 读 WorldState.tasks（角色任务投影），不再读 missions；
 *   3. 同源 —— 顶栏与看板「进行中」列对同一份数据给出一致结论；
 *   4. 确定性 —— 多条进行中时只选一条（startedAt → createdAt → id）。
 *
 * @jest-environment jsdom
 */

// 接线断言用：把 currentTaskLine 包一层 spy，但行为仍是真实实现（requireActual）。
// why 需要它：初始渲染（adapter.latest）与 world-sync 订阅两条路径都写同一句话，
//   而订阅在挂载时会用同一份快照回灌 —— DOM 断言分不出"只修了一处"。
//   这里直接看两条路径各自把什么喂给了纯函数：只能是角色任务数组，绝不是 missions。
jest.mock('../screens/main-screen-view', () => {
  const actual = jest.requireActual<typeof import('../screens/main-screen-view')>(
    '../screens/main-screen-view',
  );
  return { ...actual, currentTaskLine: jest.fn(actual.currentTaskLine) };
});

import type { TaskResultEnvelope } from '../../app/services/task-result';
import { createStore } from '../../core/store';
import type { CharacterTask, WorldState } from '../../core/types';
import { createHudBusAdapter, type HudBusAdapter } from '../bridge/bus-adapter';
import { resolveTaskBoard, type TaskBoardReadPort } from '../panels/task-board-catalog';
import { TASK_BOARD_TAG, type StratTaskBoardElement } from '../panels/task-board';
import { createMainScreen, type MainScreenOptions } from '../screens/main-screen';
import { currentTaskLine as spiedCurrentTaskLine } from '../screens/main-screen-view';
import type { ThemeController, ThemeId } from '../theme/theme-controller';

/** 真实实现（纯函数用例直接用它，不看 spy 的调用记录）。 */
const actualView = jest.requireActual<typeof import('../screens/main-screen-view')>(
  '../screens/main-screen-view',
);
const currentTaskLine = actualView.currentTaskLine;

// ============================================================================
// 夹具
// ============================================================================

function stubThemeController(): ThemeController {
  return {
    apply: (_id: ThemeId) => undefined,
    get current(): ThemeId | null { return null; },
    subscribe: () => () => undefined,
  };
}

function makeState(partial: Partial<WorldState> = {}): WorldState {
  return {
    units: [],
    missions: [],
    selection: { unitIds: [], previewUnitIds: [], revision: 0 },
    characters: [],
    notices: [],
    links: [],
    messages: [],
    tasks: [],
    ...partial,
  };
}

function characterTask(patch: Partial<CharacterTask> & { readonly id: string }): CharacterTask {
  return {
    characterId: 'ch_neo',
    prompt: `目标 ${patch.id}`,
    status: 'queued',
    createdAt: 100,
    startedAt: null,
    endedAt: null,
    output: '',
    instanceId: 'wsp_alpha',
    ...patch,
  };
}

function envelope(
  taskId: string,
  status: TaskResultEnvelope['status'],
  patch: Partial<TaskResultEnvelope> = {},
): TaskResultEnvelope {
  return {
    taskId,
    characterId: 'ch_neo',
    instanceId: 'wsp_alpha',
    driver: 'ui-test',
    status,
    failureCode: status === 'failed' ? 'task_failed' : status === 'cancelled' ? 'cancelled' : null,
    workspace: null,
    changes: { files: [], untracked: [] },
    verification: {
      command: null, exitCode: null, passed: null, failed: null, skipped: null, logPath: null,
    },
    artifacts: {
      reportPath: null, rescueDir: null, diffPath: null, sessionLogPath: null,
    },
    dependsOn: [],
    blockedBy: null,
    segments: [],
    ...patch,
  };
}

function fakePort(results: readonly TaskResultEnvelope[]): TaskBoardReadPort {
  return {
    list: async (view: 'active' | 'done' | 'failed') => {
      const tasks = results.filter((result) => (view === 'active'
        ? ['queued', 'running', 'awaiting_approval'].includes(result.status)
        : view === 'done'
          ? result.status === 'completed'
          : ['failed', 'cancelled'].includes(result.status)));
      return { tasks, nextCursor: null };
    },
    get: async (taskId: string) => {
      const result = results.find((item) => item.taskId === taskId);
      if (!result) throw new Error(`未找到任务信封: ${taskId}`);
      return result;
    },
    readOutput: async () => null,
  };
}

interface Harness {
  readonly host: HTMLElement;
  emit(state: WorldState): void;
  unmount(): void;
}

/**
 * 挂主屏。
 * @param initial 初始世界态（进入 store；首帧不回放，需要时由调用方 emit 触发广播）
 * @param options 主屏选项（可注入任务看板读取口）
 * @param prefill true 时先 patch 一次 —— 让 adapter.latest 有快照，覆盖「初始渲染」那条路径
 */
function mountHarness(
  initial: WorldState,
  options: MainScreenOptions = {},
  prefill = false,
): Harness {
  const store = createStore(initial);
  const adapter: HudBusAdapter = createHudBusAdapter({
    themeController: stubThemeController(),
    onState: (handler) => store.subscribe(handler),
    emitCommand: () => {},
  });
  adapter.mount();
  if (prefill) store.patch(initial);

  const host = document.createElement('div');
  document.body.appendChild(host);
  const screen = createMainScreen(adapter, options);
  const unmountScreen = screen.mount(host);
  return {
    host,
    emit: (state: WorldState) => { store.patch(state); },
    unmount: () => { unmountScreen(); host.remove(); },
  };
}

function topbarTitle(host: HTMLElement): string {
  return host.querySelector<HTMLElement>('[data-role="current-task-title"]')?.textContent ?? '';
}

beforeEach(() => {
  jest.clearAllMocks();
});

// ============================================================================
// 1. 纯投影口径：「进行中」= running / awaiting_approval
// ============================================================================

describe('currentTaskLine：角色任务投影口径', () => {
  test('running 显示任务原文 prompt', () => {
    expect(currentTaskLine([characterTask({ id: 't1', status: 'running', prompt: '修看板空态' })]))
      .toBe('修看板空态');
  });

  test('awaiting_approval 同样算进行中（与看板「进行中」列一致）', () => {
    expect(currentTaskLine([characterTask({ id: 't1', status: 'awaiting_approval', prompt: '待审批任务' })]))
      .toBe('待审批任务');
  });

  test('queued 不算进行中（属看板「待完成」列）', () => {
    expect(currentTaskLine([characterTask({ id: 't1', status: 'queued' })]))
      .toBe('暂无进行中的任务');
  });

  test('终态（completed / failed / cancelled）都不显示', () => {
    for (const status of ['completed', 'failed', 'cancelled'] as const) {
      expect(currentTaskLine([characterTask({ id: `t_${status}`, status })])).toBe('暂无进行中的任务');
    }
  });

  test('空队列 / 缺省队列都是明确空态', () => {
    expect(currentTaskLine([])).toBe('暂无进行中的任务');
    expect(currentTaskLine(undefined)).toBe('暂无进行中的任务');
  });

  test('prompt 为空白时退回任务 id，不虚构摘要', () => {
    expect(currentTaskLine([characterTask({ id: 't_blank', status: 'running', prompt: '   ' })]))
      .toBe('t_blank');
  });
});

// ============================================================================
// 2. 多条进行中时的确定性选择
// ============================================================================

describe('currentTaskLine：多条进行中的确定性选择', () => {
  test('startedAt 最近者优先', () => {
    const tasks = [
      characterTask({ id: 'old', status: 'running', createdAt: 10, startedAt: 20, prompt: '早启动' }),
      characterTask({ id: 'new', status: 'running', createdAt: 30, startedAt: 90, prompt: '晚启动' }),
    ];
    expect(currentTaskLine(tasks)).toBe('晚启动');
  });

  test('startedAt 相同则 createdAt 较晚者胜', () => {
    const tasks = [
      characterTask({ id: 'a', status: 'running', createdAt: 10, startedAt: 50, prompt: '先创建' }),
      characterTask({ id: 'b', status: 'running', createdAt: 99, startedAt: 50, prompt: '后创建' }),
    ];
    expect(currentTaskLine(tasks)).toBe('后创建');
  });

  test('两者都相同则按 id 字典序升序（稳定 tie-break，与入参顺序无关）', () => {
    const tasks = [
      characterTask({ id: 'zz', status: 'running', createdAt: 10, startedAt: 50, prompt: 'Z' }),
      characterTask({ id: 'aa', status: 'running', createdAt: 10, startedAt: 50, prompt: 'A' }),
    ];
    expect(currentTaskLine(tasks)).toBe('A');
    expect(currentTaskLine([...tasks].reverse())).toBe('A');
  });

  test('startedAt 缺省视为最旧，不压过已启动的任务', () => {
    const tasks = [
      characterTask({ id: 'nostart', status: 'running', createdAt: 999, startedAt: null, prompt: '无启动时间' }),
      characterTask({ id: 'started', status: 'running', createdAt: 1, startedAt: 5, prompt: '已启动' }),
    ];
    expect(currentTaskLine(tasks)).toBe('已启动');
  });

  test('终态不参与竞争', () => {
    const tasks = [
      characterTask({ id: 'done', status: 'completed', createdAt: 999, startedAt: 999, prompt: '已完成的' }),
      characterTask({ id: 'live', status: 'running', createdAt: 1, startedAt: 2, prompt: '在跑的' }),
    ];
    expect(currentTaskLine(tasks)).toBe('在跑的');
  });
});

// ============================================================================
// 3. 与任务看板「进行中」列同源
// ============================================================================

describe('顶栏与看板「进行中」口径一致', () => {
  test('owner 场景：missions=[] 且有一条 running 时，看板 running=1，顶栏显示同一条 prompt', () => {
    const task = characterTask({ id: 'task_running', status: 'running', prompt: '补顶栏同源口径' });
    const results = [envelope('task_running', 'running')];
    const state = makeState({ missions: [], tasks: [task] });

    const board = resolveTaskBoard(results, state);
    expect(board.columns.running.count).toBe(1);
    expect(board.columns.running.cards[0]?.goal).toBe('补顶栏同源口径');

    expect(currentTaskLine(state.tasks)).toBe('补顶栏同源口径');
    expect(currentTaskLine(state.tasks)).not.toBe('暂无进行中的任务');
  });

  test('queued 只进「待完成」列，顶栏不显示进行中', () => {
    const task = characterTask({ id: 'task_queued', status: 'queued', prompt: '排队的任务' });
    const results = [envelope('task_queued', 'queued')];
    const state = makeState({ missions: [], tasks: [task] });

    const board = resolveTaskBoard(results, state);
    expect(board.columns.queued.count).toBe(1);
    expect(board.columns.running.count).toBe(0);
    expect(currentTaskLine(state.tasks)).toBe('暂无进行中的任务');
  });

  test('awaiting_approval 进「进行中」列，顶栏也显示', () => {
    const task = characterTask({ id: 'task_appr', status: 'awaiting_approval', prompt: '等审批的任务' });
    const results = [envelope('task_appr', 'awaiting_approval')];
    const state = makeState({ missions: [], tasks: [task] });

    const board = resolveTaskBoard(results, state);
    expect(board.columns.running.count).toBe(1);
    expect(currentTaskLine(state.tasks)).toBe('等审批的任务');
  });

  test('终态进终态列，顶栏不显示', () => {
    for (const status of ['completed', 'failed', 'cancelled'] as const) {
      const task = characterTask({ id: `task_${status}`, status });
      const results = [envelope(`task_${status}`, status)];
      const state = makeState({ missions: [], tasks: [task] });
      const board = resolveTaskBoard(results, state);
      expect(board.columns.running.count).toBe(0);
      expect(currentTaskLine(state.tasks)).toBe('暂无进行中的任务');
    }
  });
});

// ============================================================================
// 4. 主屏接线：初始渲染 + world-sync 订阅
// ============================================================================

describe('主屏顶栏：初始渲染与 world-sync 订阅', () => {
  test('初始渲染：顶栏显示进行中的角色任务 prompt', () => {
    const h = mountHarness(
      makeState({ missions: [], tasks: [characterTask({ id: 't1', status: 'running', prompt: '初始渲染的任务' })] }),
      {},
      true,
    );
    expect(topbarTitle(h.host)).toBe('初始渲染的任务');
    h.unmount();
  });

  test('world-sync：任务转 running 后顶栏更新；转终态后回到空态', () => {
    const h = mountHarness(makeState({ missions: [], tasks: [] }));
    expect(topbarTitle(h.host)).toBe('暂无进行中的任务');

    h.emit(makeState({
      missions: [],
      tasks: [characterTask({ id: 't1', status: 'running', prompt: '跑起来了' })],
    }));
    expect(topbarTitle(h.host)).toBe('跑起来了');

    h.emit(makeState({
      missions: [],
      tasks: [characterTask({ id: 't1', status: 'completed', prompt: '跑起来了' })],
    }));
    expect(topbarTitle(h.host)).toBe('暂无进行中的任务');
    h.unmount();
  });

  test('world-sync：多条进行中时顶栏与纯函数口径一致', () => {
    const tasks = [
      characterTask({ id: 'a', status: 'running', createdAt: 10, startedAt: 20, prompt: '甲' }),
      characterTask({ id: 'b', status: 'running', createdAt: 30, startedAt: 90, prompt: '乙' }),
    ];
    const h = mountHarness(makeState({ missions: [], tasks }));
    h.emit(makeState({ missions: [], tasks }));
    expect(topbarTitle(h.host)).toBe(currentTaskLine(tasks));
    expect(topbarTitle(h.host)).toBe('乙');
    h.unmount();
  });

  test('不再读 missions：战场编组任务在跑，顶栏也不显示进行中', () => {
    const h = mountHarness(makeState({
      missions: [{ id: 'm1', title: '编组任务', phase: 'running', unitIds: [], createdAt: 1 }],
      tasks: [],
    }));
    h.emit(makeState({
      missions: [{ id: 'm1', title: '编组任务', phase: 'running', unitIds: [], createdAt: 1 }],
      tasks: [],
    }));
    expect(topbarTitle(h.host)).toBe('暂无进行中的任务');
    h.unmount();
  });

  test('接线：初始渲染与订阅两条路径都只把角色任务投影喂给 currentTaskLine', () => {
    // 故意同时给一条"在跑的"战场编组任务：若实现仍读 missions，这一路的入参就带着 phase/title。
    const missions = [{ id: 'm1', title: '战场编组任务', phase: 'running' as const, unitIds: [], createdAt: 1 }];
    const tasks = [characterTask({ id: 't1', status: 'running', prompt: '接线检查' })];
    // prefill：先广播一次，挂载时 adapter.latest 已有快照 —— 初始渲染那条路径才拿到真任务。
    const h = mountHarness(makeState({ missions, tasks }), {}, true);

    // 初始渲染那条路径：挂载时就已经调用过（首帧渲染 + 订阅回灌）。
    const afterMount = (spiedCurrentTaskLine as jest.Mock).mock.calls.length;
    expect(afterMount).toBeGreaterThanOrEqual(1);

    h.emit(makeState({ missions, tasks }));
    const calls = (spiedCurrentTaskLine as jest.Mock).mock.calls;
    // world-sync 订阅那条路径也调用了（不是只修了初始渲染）。
    expect(calls.length).toBeGreaterThan(afterMount);

    for (const [arg] of calls) {
      expect(Array.isArray(arg)).toBe(true);
      expect((arg as readonly unknown[]).length).toBeGreaterThan(0);
      for (const item of arg as readonly unknown[]) {
        // CharacterTask 有 status / prompt；MissionView 有 phase / title —— 两者不能混。
        expect(item).toHaveProperty('status');
        expect(item).toHaveProperty('prompt');
        expect(item).not.toHaveProperty('phase');
        expect(item).not.toHaveProperty('title');
      }
    }
    h.unmount();
  });
});

// ============================================================================
// 5. owner 场景（DOM 级）：看板与顶栏同数据同结论
// ============================================================================

describe('owner 场景：顶栏与任务看板同数据同结论', () => {
  test('missions=[] 且角色任务在跑：看板 running=1，顶栏不是空态且显示同一 prompt', async () => {
    const prompt = '把顶栏当前任务接到角色任务投影';
    const task = characterTask({ id: 'task_owner', status: 'running', prompt });
    const results = [envelope('task_owner', 'running')];
    const state = makeState({ missions: [], tasks: [task] });

    const h = mountHarness(state, { taskBoard: fakePort(results) }, true);
    const panel = h.host.querySelector(TASK_BOARD_TAG) as StratTaskBoardElement;
    await panel.refresh();

    expect(panel.model.columns.running.count).toBe(1);
    expect(panel.model.columns.running.cards[0]?.goal).toBe(prompt);
    expect(topbarTitle(h.host)).toBe(prompt);
    expect(topbarTitle(h.host)).not.toBe('暂无进行中的任务');
    h.unmount();
  });

  test('queued 任务：看板在「待完成」，顶栏空态', async () => {
    const task = characterTask({ id: 'task_q', status: 'queued', prompt: '排队的任务' });
    const results = [envelope('task_q', 'queued')];
    const h = mountHarness(makeState({ missions: [], tasks: [task] }), { taskBoard: fakePort(results) }, true);
    const panel = h.host.querySelector(TASK_BOARD_TAG) as StratTaskBoardElement;
    await panel.refresh();

    expect(panel.model.columns.queued.count).toBe(1);
    expect(panel.model.columns.running.count).toBe(0);
    expect(topbarTitle(h.host)).toBe('暂无进行中的任务');
    h.unmount();
  });
});

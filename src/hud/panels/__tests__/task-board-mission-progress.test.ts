/**
 * M2 G8：编组建队后看板可见推进（task_1797517045457_91）。
 *
 * 钉死两条契约：
 *   ① pending 编组任务的推进卡随 mission 相位 / 单位数渲染（标题 / 相位 / 单位数 / 状态说明）；
 *   ② 既有任务卡的渲染在无 pending mission 时逐字不变（幂等）——
 *      与基线 170c1e96 抓下的四列 HTML 逐字比对，且有 / 无 pending 编组时四列 HTML 逐字相同。
 *
 * why 单独一个文件：本单只动 src/hud/panels/**，看板既有用例在 src/hud/__tests__/（写范围外，不动）。
 * @jest-environment jsdom
 */

import type { CharacterTask, HudCommand, WorldState } from '../../../core/types';
import type { TaskResultEnvelope } from '../../../app/services/task-result';
import {
  applyMissionAction,
  createMission,
  type MissionAction,
  type MissionView,
} from '@stratix/task-engine';
import {
  missionPhaseLabel,
  missionProgressRows,
  resolveMissionBacklog,
  type TaskBoardReadPort,
} from '../task-board-catalog';
import {
  mountTaskBoard,
  TASK_BOARD_TAG,
  type StratTaskBoardElement,
  type TaskBoardDeps,
} from '../task-board';

/**
 * 基线（170c1e96，改动前）抓下的「角色任务四列」HTML —— 一条 queued 任务、无任何编组任务。
 *
 * why 拿它当金标准：M2 G8 只许加东西、不许改任务卡 —— 「逐字不变」这句话要有可比的字节。
 * why 这条夹具不含时间标签：全字段卡正面没有时间位 ⇒ 与机器时区无关，别的机器跑也逐字相同。
 */
const BASELINE_COLUMNS_HTML = [
  "<details class=\"column\" data-column=\"queued\" data-role=\"column\">",
  "        <summary><span class=\"column-caret\" aria-hidden=\"true\"></span><span class=\"column-summary\"><span>待完成</span><span class=\"count\" data-role=\"count\">1</span></span></summary>",
  "        <div class=\"cards\"><details class=\"card\" data-task-card=\"q1\" data-column=\"queued\" draggable=\"false\">",
  "        <summary data-role=\"card-front\">",
  "          <span class=\"status\" data-column=\"queued\" data-role=\"status\">待完成</span>",
  "          <span class=\"goal\" data-role=\"goal\" title=\"目标 q1\">目标 q1</span>",
  "          ",
  "          <span class=\"meta fact\" data-role=\"owner\"><span class=\"fact-label\">承接</span><span>Neo · Alpha 工作区</span></span><span class=\"meta fact\" data-role=\"changes\"><span class=\"fact-label\">改动</span><span>+12/-3</span></span><span class=\"meta fact verification\" data-role=\"verification\"><span class=\"fact-label\">验证</span><span>4 passed / 0 failed · exit 0</span></span><span class=\"delivery fact\" data-role=\"delivery\"><span class=\"fact-label\">交付</span><a href=\"file:///tmp/q1\" target=\"_blank\" rel=\"noreferrer\" data-role=\"branch-link\" title=\"stratix/q1\">stratix/q1</a><span class=\"muted\">commit 未记录</span><a href=\"file:///tmp/q1\" target=\"_blank\" rel=\"noreferrer\" data-role=\"site-link\" title=\"/tmp/q1\">现场</a><a href=\"file:///tmp/q1/report.md\" target=\"_blank\" rel=\"noreferrer\" data-role=\"report-link\" title=\"/tmp/q1/report.md\">报告</a></span>",
  "        </summary>",
  "        ",
  "      </details></div>",
  "      </details><details class=\"column\" data-column=\"running\" data-role=\"column\" open=\"\">",
  "        <summary><span class=\"column-caret\" aria-hidden=\"true\"></span><span class=\"column-summary\"><span>进行中</span><span class=\"count\" data-role=\"count\">0</span></span></summary>",
  "        <div class=\"cards\"></div><div class=\"empty small\">这一列暂无任务</div>",
  "      </details><details class=\"column\" data-column=\"completed\" data-role=\"column\">",
  "        <summary><span class=\"column-caret\" aria-hidden=\"true\"></span><span class=\"column-summary\"><span>已完成</span><span class=\"count\" data-role=\"count\">0</span></span></summary>",
  "        <div class=\"cards\"></div><div class=\"empty small\">这一列暂无任务</div>",
  "      </details><details class=\"column\" data-column=\"failed\" data-role=\"column\">",
  "        <summary><span class=\"column-caret\" aria-hidden=\"true\"></span><span class=\"column-summary\"><span>异常阻断</span><span class=\"count\" data-role=\"count\">0</span></span></summary>",
  "        <div class=\"cards\"></div><div class=\"empty small\">这一列暂无任务</div>",
  "      </details>"
].join('\n');

function envelope(taskId: string, status: TaskResultEnvelope['status']): TaskResultEnvelope {
  return {
    taskId,
    characterId: 'ch_neo',
    instanceId: 'wsp_alpha',
    driver: 'ui-test',
    status,
    failureCode: null,
    workspace: {
      path: `/tmp/${taskId}`,
      branch: `stratix/${taskId}`,
      baseCommit: 'a'.repeat(40),
      headCommit: null,
      wipCommit: null,
    },
    changes: { files: [{ path: 'src/a.ts', added: 12, removed: 3 }], untracked: [] },
    verification: {
      command: 'npm test', exitCode: 0, passed: 4, failed: 0, skipped: null, logPath: `/tmp/${taskId}/test.log`,
    },
    artifacts: {
      reportPath: `/tmp/${taskId}/report.md`,
      rescueDir: `/tmp/${taskId}/rescue`,
      diffPath: `/tmp/${taskId}/workspace.diff`,
      sessionLogPath: `/tmp/${taskId}/session.log`,
    },
    dependsOn: [],
    blockedBy: null,
    segments: [],
  };
}

function taskOf(result: TaskResultEnvelope): CharacterTask {
  return {
    id: result.taskId,
    characterId: result.characterId,
    prompt: `目标 ${result.taskId}`,
    status: result.status,
    createdAt: 1,
    startedAt: null,
    endedAt: null,
    output: '',
    instanceId: result.instanceId,
  };
}

function stateWith(
  results: readonly TaskResultEnvelope[],
  missions: readonly MissionView[] = [],
): WorldState {
  return {
    units: [{ id: 'u-neo', characterId: 'ch_neo', name: 'Neo', status: 'idle', missionId: null, power: 1 }],
    missions: [...missions],
    selection: { unitIds: [], previewUnitIds: [], revision: 0 },
    characters: [{ id: 'ch_neo', name: 'Neo', persona: '', level: 1, experience: 0 }],
    notices: [], links: [], messages: [],
    tasks: results.map((result) => taskOf(result)),
    projects: [{ id: 'spx_alpha', name: 'Alpha', description: '', formatVersion: 1 }],
    projectInstances: [{
      instanceId: 'wsp_alpha', projectId: 'spx_alpha', path: '/tmp/alpha', title: 'Alpha 工作区',
      lastOpenedAt: 1, pinned: false, archived: false, status: 'active',
    }],
  };
}

function fakePort(results: readonly TaskResultEnvelope[]): TaskBoardReadPort {
  return {
    list: jest.fn(async (view: 'active' | 'done' | 'failed') => ({
      tasks: results.filter((result) => view === 'active'
        ? ['queued', 'running', 'awaiting_approval'].includes(result.status)
        : view === 'done' ? result.status === 'completed' : ['failed', 'cancelled'].includes(result.status)),
      nextCursor: null,
    })),
    get: jest.fn(async (taskId: string) => {
      const result = results.find((item) => item.taskId === taskId);
      if (!result) throw new Error('not found');
      return result;
    }),
    readOutput: jest.fn(async () => 'RAW\nTests: 4 passed'),
  };
}

interface Harness {
  readonly panel: StratTaskBoardElement;
  readonly commands: HudCommand[];
  readonly subscribers: Set<(state: WorldState) => void>;
  push(missions: readonly MissionView[]): void;
  unmount(): void;
}

async function mountHarness(
  results: readonly TaskResultEnvelope[] = [],
  missions: readonly MissionView[] = [],
): Promise<Harness> {
  const commands: HudCommand[] = [];
  const subscribers = new Set<(state: WorldState) => void>();
  const deps: TaskBoardDeps = {
    port: fakePort(results),
    dispatch: (command) => { commands.push(command); },
    subscribe: (handler) => {
      subscribers.add(handler);
      handler(stateWith(results, missions));
      return () => { subscribers.delete(handler); };
    },
  };
  const host = document.createElement('div');
  document.body.appendChild(host);
  const unmount = mountTaskBoard(deps, host);
  const panel = host.querySelector(TASK_BOARD_TAG) as StratTaskBoardElement;
  await panel.refresh();
  return {
    panel,
    commands,
    subscribers,
    push: (next) => {
      const state = stateWith(results, next);
      for (const subscriber of subscribers) subscriber(state);
    },
    unmount: () => { unmount(); host.remove(); },
  };
}

function shadow(panel: StratTaskBoardElement): ShadowRoot {
  const root = panel.shadowRoot;
  if (!root) throw new Error('看板没有 shadowRoot');
  return root;
}

/** 推进卡（编组推进段里的 pending 编组任务卡）。 */
function progressCards(panel: StratTaskBoardElement): HTMLElement[] {
  return Array.from(shadow(panel).querySelectorAll<HTMLElement>('[data-role="mission-progress-card"]'));
}

function progressSection(panel: StratTaskBoardElement): HTMLElement {
  const section = shadow(panel).querySelector<HTMLElement>('[data-role="mission-progress"]');
  if (!section) throw new Error('看板没有编组推进段');
  return section;
}

/** 角色任务四列的 HTML（任务卡渲染的逐字比对面）。 */
function columnsHtml(panel: StratTaskBoardElement): string {
  return shadow(panel).querySelector('[data-role="columns"]')?.innerHTML ?? '';
}

/** 沿状态机走零步或多步；任何一步没生效（非法迁移）当场红。 */
function act(source: MissionView, ...actions: readonly MissionAction[]): MissionView {
  return actions.reduce((current, action) => {
    const transition = applyMissionAction(current, action);
    expect(transition.changed).toBe(true);
    return transition.next;
  }, source);
}

/** 造一条编组任务：带单位 ⇒ pending；unitIds 为空 ⇒ draft（还没指派单位）。 */
function mission(id: string, patch: Partial<Parameters<typeof createMission>[0]> = {}): MissionView {
  return createMission({ id, title: `任务 ${id}`, unitIds: ['u-neo'], createdAt: 1, ...patch });
}

describe('M2 G8 · 编组推进段（pending 编组在看板有可见推进卡）', () => {
  let harness: Harness | null = null;
  afterEach(() => { harness?.unmount(); harness = null; });

  test('① pending 编组任务：推进卡随 mission 相位 / 单位数渲染（标题 / 相位 / 单位数 / 状态）', async () => {
    const team = createMission({
      id: 'mission_team',
      title: '把需求做完',
      unitIds: ['unit_a', 'unit_b', 'unit_c', 'unit_d'],
      createdAt: 1,
    });
    harness = await mountHarness([], [team]);
    const cards = progressCards(harness.panel);
    expect(cards).toHaveLength(1);
    const card = cards[0]!;
    expect(card.getAttribute('data-mission-id')).toBe('mission_team');
    expect(card.getAttribute('data-mission-phase')).toBe('pending');
    expect(card.getAttribute('data-unit-count')).toBe('4');
    expect(card.querySelector('[data-role="mission-progress-title"]')?.textContent).toBe('把需求做完');
    expect(card.querySelector('[data-role="mission-progress-phase"]')?.textContent).toBe('待确认开工');
    expect(card.querySelector('[data-role="mission-progress-units"]')?.textContent).toBe('4 个单位');
    expect(card.querySelector('[data-role="mission-progress-status"]')?.textContent).toBe('可开工');
    // 推进段是常显的：不是 details、不在待办区里（待办区默认折叠，编组推进不能跟着折叠）。
    const section = progressSection(harness.panel);
    expect(section.hasAttribute('hidden')).toBe(false);
    expect(section.closest('details')).toBeNull();
    expect(shadow(harness.panel).querySelector('[data-role="backlog"]')?.closest('details')).not.toBeNull();
    // 动作入口仍只有待办区一处：推进卡只读，不带确认 / 撤掉按钮。
    expect(card.querySelectorAll('button')).toHaveLength(0);
  });

  test('①b 相位决定取舍：draft / confirmed / running 都不进推进段，只有 pending 进', async () => {
    const draft = mission('mission_draft', { unitIds: [] });
    const pending = mission('mission_pending');
    const running = act(
      act(mission('mission_running'), { type: 'decide', decision: 'accept' }),
      { type: 'start' },
    );
    harness = await mountHarness([], [draft, pending, running]);
    const cards = progressCards(harness.panel);
    expect(cards.map((card) => card.getAttribute('data-mission-id'))).toEqual(['mission_pending']);
    // 纯视图模型同一口径：只有 pending 那一行。
    const rows = missionProgressRows(resolveMissionBacklog(harness.panel.lastState));
    expect(rows.map((row) => row.missionId)).toEqual(['mission_pending']);
    expect(rows[0]?.phase).toBe('pending');
    // 相位标签是查表来的，不是写死的字面量。
    expect(missionPhaseLabel('pending')).toBe('待确认开工');
    expect(missionPhaseLabel('draft')).toBe('草稿 · 未指派单位');
  });

  test('② 没有 pending 编组：整段隐藏、零占位（看板逐字不变的前提）', async () => {
    harness = await mountHarness([], [mission('mission_draft', { unitIds: [] })]);
    const section = progressSection(harness.panel);
    expect(section.hasAttribute('hidden')).toBe(true);
    expect(section.innerHTML).toBe('');
    expect(progressCards(harness.panel)).toHaveLength(0);
  });

  test('③ 既有任务卡逐字不变：无 pending mission 时四列 HTML 与基线金标准逐字相同', async () => {
    harness = await mountHarness([envelope('q1', 'queued')]);
    expect(columnsHtml(harness.panel)).toBe(BASELINE_COLUMNS_HTML);
  });

  test('④ 有 pending 编组时，任务卡的渲染一字不改（四列 HTML 与基线逐字相同）', async () => {
    harness = await mountHarness([envelope('q1', 'queued')], [mission('mission_pending')]);
    expect(columnsHtml(harness.panel)).toBe(BASELINE_COLUMNS_HTML);
    // 推进卡另起一段，不混进四列。
    expect(shadow(harness.panel).querySelector('[data-role="columns"] [data-role="mission-progress-card"]')).toBeNull();
  });

  test('⑤ 幂等：同一份快照推两次，四列 HTML 与推进段 HTML 逐字相同', async () => {
    const team = mission('mission_pending');
    harness = await mountHarness([envelope('q1', 'queued')], [team]);
    const columnsBefore = columnsHtml(harness.panel);
    const progressBefore = progressSection(harness.panel).innerHTML;
    harness.push([team]);
    expect(columnsHtml(harness.panel)).toBe(columnsBefore);
    expect(progressSection(harness.panel).innerHTML).toBe(progressBefore);
    harness.push([team]);
    expect(columnsHtml(harness.panel)).toBe(columnsBefore);
    expect(progressSection(harness.panel).innerHTML).toBe(progressBefore);
  });
});

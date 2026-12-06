/**
 * 集成测试：首启向导覆盖层的挂载管理（app/main/onboarding-host.ts）。
 * 覆盖：该挂才挂、只挂一次、完成 / 跳过后收起且不再弹、dispose 收干净，
 *   以及 @since v3.3（task_226）：force 路径**无条件挂**（入口不再替扫描结果做裁决）、
 *   非 force 路径（首启判定）行为不变。
 * @jest-environment jsdom
 *
 * 边界说明：宿主只做"挂不挂 / 什么时候收"—— 屏内四步由 hud/screens/onboarding-screen.ts 负责，
 *   那边已有自己的单测；这里测的是接线契约（挂载时机 + 事件 → 收起）。
 */

import type { DetectedAgent, HudCommand, WorldState } from '../../core/types';
import {
  TEAM_ONBOARDING_CLOSE_EVENT,
  TEAM_ONBOARDING_CREATE_CHARACTER_EVENT,
  TEAM_ONBOARDING_TAG,
  type StratTeamOnboardingElement,
} from '../../hud/components/team-onboarding/team-onboarding';
import { ONBOARDING_COMPLETE_EVENT, ONBOARDING_SCREEN_TAG } from '../../hud/screens/onboarding-screen';

import { createOnboardingHost } from '../main/onboarding-host';

function detected(partial: Partial<DetectedAgent> & { kind: DetectedAgent['kind'] }): DetectedAgent {
  return {
    tier: 'T1',
    installed: false,
    status: 'not-installed',
    version: null,
    path: null,
    ...partial,
  };
}

const CLAUDE = detected({ kind: 'claude-code', tier: 'T1', installed: true, status: 'installed' });

function stateWith(patch: Partial<WorldState>): WorldState {
  return {
    units: [],
    missions: [],
    selection: { unitIds: [], previewUnitIds: [], revision: 0 },
    characters: [],
    notices: [],
    links: [],
    messages: [],
    detectedAgents: [],
    ...patch,
  };
}

interface Harness {
  readonly host: HTMLElement;
  readonly commands: HudCommand[];
  readonly completed: unknown[];
  readonly skipped: number[];
  readonly controller: ReturnType<typeof createOnboardingHost>;
  /** 当前挂着的向导屏元素（未挂 = null）。 */
  screen(): HTMLElement | null;
}

function setup(force = false): Harness {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const commands: HudCommand[] = [];
  const completed: unknown[] = [];
  const skipped: number[] = [];

  const controller = createOnboardingHost({
    deps: {
      dispatch: (command) => { commands.push(command); },
      subscribe: () => () => { /* 本测试不关心状态回放 */ },
    },
    host,
    force,
    onComplete: (detail) => { completed.push(detail); },
    onSkip: () => { skipped.push(1); },
  });

  return {
    host,
    commands,
    completed,
    skipped,
    controller,
    screen: () => host.querySelector(ONBOARDING_SCREEN_TAG),
  };
}

afterEach(() => {
  document.body.innerHTML = '';
});

describe('首启向导覆盖层', () => {
  test('角色为空 + 探到已装 agent → 挂上向导屏', () => {
    const h = setup();

    h.controller.evaluate(stateWith({ detectedAgents: [CLAUDE] }));

    expect(h.screen()).not.toBeNull();
    expect(h.controller.mounted).toBe(true);
  });

  test('没探到已装 agent → 不挂', () => {
    const h = setup();

    h.controller.evaluate(stateWith({ detectedAgents: [] }));

    expect(h.screen()).toBeNull();
    expect(h.controller.mounted).toBe(false);
  });

  test('已经有角色 → 不挂（不是首启）', () => {
    const h = setup();

    h.controller.evaluate(
      stateWith({
        detectedAgents: [CLAUDE],
        characters: [
          { id: 'c1', name: 'Neo', persona: '', level: 1, experience: 0 },
        ],
      })
    );

    expect(h.screen()).toBeNull();
  });

  test('强制开关：没有 agent 也挂（开发期走查用）', () => {
    const h = setup(true);

    h.controller.evaluate(stateWith({ detectedAgents: [] }));

    expect(h.screen()).not.toBeNull();
  });

  test('只挂一次：后续广播不再重复挂', () => {
    const h = setup();

    h.controller.evaluate(stateWith({ detectedAgents: [CLAUDE] }));
    const first = h.screen();
    h.controller.evaluate(stateWith({ detectedAgents: [CLAUDE, CLAUDE] }));

    expect(h.screen()).toBe(first);
    expect(h.host.querySelectorAll(ONBOARDING_SCREEN_TAG)).toHaveLength(1);
  });

  test('用户跳过 → 收起覆盖层，且本次会话不再弹', () => {
    const h = setup();
    h.controller.evaluate(stateWith({ detectedAgents: [CLAUDE] }));

    const screen = h.screen() as HTMLElement & { skip: () => void };
    screen.skip();

    expect(h.screen()).toBeNull();
    expect(h.controller.mounted).toBe(false);
    expect(h.controller.settled).toBe(true);
    expect(h.skipped).toHaveLength(1);

    // 之后再评估也不挂（已结束）。
    h.controller.evaluate(stateWith({ detectedAgents: [CLAUDE] }));
    expect(h.screen()).toBeNull();
  });

  test('建档完成 → 收起覆盖层并回调（附带建了哪些角色）', () => {
    const h = setup();
    h.controller.evaluate(stateWith({ detectedAgents: [CLAUDE] }));

    const screen = h.screen() as HTMLElement;
    screen.dispatchEvent(
      new CustomEvent(ONBOARDING_COMPLETE_EVENT, {
        bubbles: true,
        composed: true,
        detail: { created: [{ kind: 'claude-code', name: 'Neo', skinId: 'crimson' }] },
      })
    );

    expect(h.screen()).toBeNull();
    expect(h.controller.settled).toBe(true);
    expect(h.completed).toHaveLength(1);
  });

  test('dispose：收掉覆盖层（元素移除即退订，不留监听器）', () => {
    const h = setup();
    h.controller.evaluate(stateWith({ detectedAgents: [CLAUDE] }));

    h.controller.dispose();

    expect(h.screen()).toBeNull();
    expect(h.controller.mounted).toBe(false);
  });

  /**
   * 主动建档（@since v3.10，task_154）：顶栏「+ 角色」/ 空态 CTA / ⌘K 都要能**再次**拉起向导 ——
   * 哪怕已经建过角色（建第 2 个角色同样要向导），否则一级入口就成了死路。
   *
   * @since v3.3（task_226，设计文档 §3.A）：force 路径改为**无条件挂** ——
   *   不再要求「探到可建档的 agent」（扫描竞态的温床）；扫描态交给向导的扫描步自己呈现。
   */
  describe('主动建档：reopen({ force: true })', () => {
    test('已经有角色 + 探到可建档的 agent → 仍挂上向导（不守首启门槛）', () => {
      const h = setup();
      h.controller.evaluate(
        stateWith({
          detectedAgents: [CLAUDE],
          characters: [{ id: 'c1', name: 'Neo', persona: '', level: 1, experience: 0 }],
        })
      );
      expect(h.screen()).toBeNull();

      h.controller.reopen({ force: true });

      expect(h.screen()).not.toBeNull();
      expect(h.controller.mounted).toBe(true);
    });

    test('跳过之后还能再拉起（主动建档不受"本次会话已结束"限制）', () => {
      const h = setup();
      h.controller.evaluate(stateWith({ detectedAgents: [CLAUDE] }));
      (h.screen() as HTMLElement & { skip: () => void }).skip();
      expect(h.controller.settled).toBe(true);

      h.controller.reopen({ force: true });

      expect(h.screen()).not.toBeNull();
    });

    test('没探到可建档的 agent → 仍挂上向导（@since v3.3，task_226：入口无条件挂）', () => {
      const h = setup();
      h.controller.evaluate(stateWith({ detectedAgents: [] }));

      h.controller.reopen({ force: true });

      // why 挂上：扫描竞态 —— 检测逐条广播，点按钮瞬间可能一个结果都还没到。
      //   「能不能建」由向导的扫描步自己呈现（正在等扫描结果… / 0 结果空态），入口不再替它裁决。
      expect(h.screen()).not.toBeNull();
      expect(h.controller.mounted).toBe(true);
    });

    test('探到的 agent 不可建档（T2/T3 只探测）→ 仍挂上向导（同样口径）', () => {
      const h = setup();
      h.controller.evaluate(
        stateWith({ detectedAgents: [detected({ kind: 'gemini', tier: 'T2', installed: true, status: 'installed' })] })
      );

      h.controller.reopen({ force: true });

      expect(h.screen()).not.toBeNull();
    });

    test('0 角色 + 0 agent（最坏情况）→ 挂上向导（入口永远可达）', () => {
      const h = setup();
      h.controller.evaluate(stateWith({ detectedAgents: [], characters: [] }));

      h.controller.reopen({ force: true });

      expect(h.screen()).not.toBeNull();
    });

    test('还没见过任何状态（连 evaluate 都没跑）→ 仍挂上向导（force 不看状态）', () => {
      const h = setup();

      h.controller.reopen({ force: true });

      expect(h.screen()).not.toBeNull();
    });
  });

  /**
   * 非 force 路径（首启判定）行为不变（task_226 验收：③）。
   */
  describe('非 force 路径：首启判定行为不变', () => {
    test('0 角色 + 探到 agent → 照旧挂上（首启该弹就弹）', () => {
      const h = setup();
      h.controller.evaluate(stateWith({ detectedAgents: [CLAUDE] }));

      h.controller.reopen();

      expect(h.screen()).not.toBeNull();
    });

    test('0 角色 + 没探到 agent → 照旧不挂（首启门槛仍在）', () => {
      const h = setup();
      h.controller.evaluate(stateWith({ detectedAgents: [] }));

      h.controller.reopen();

      expect(h.screen()).toBeNull();
      expect(h.controller.mounted).toBe(false);
    });

    test('已经有角色 → 照旧不挂（不是首启）', () => {
      const h = setup();
      h.controller.evaluate(
        stateWith({
          detectedAgents: [CLAUDE],
          characters: [{ id: 'c1', name: 'Neo', persona: '', level: 1, experience: 0 }],
        })
      );

      h.controller.reopen();

      expect(h.screen()).toBeNull();
    });
  });
});

describe('首启 TeamPlan 预览接线（task_211_02_01）', () => {
  function setupTeamHost() {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const commands: HudCommand[] = [];
    const completed: unknown[] = [];
    const create = jest.fn();
    const execute = jest.fn();
    const get = jest.fn();
    const teamPlans = { create, execute };
    const taskBoard = { get };
    const controller = createOnboardingHost({
      deps: {
        dispatch: (command) => { commands.push(command); },
        subscribe: () => () => undefined,
      },
      host,
      teamPlans,
      taskBoard,
      onComplete: (detail) => { completed.push(detail); },
    });
    return { host, commands, completed, create, execute, get, teamPlans, taskBoard, controller };
  }

  function complete(host: HTMLElement): void {
    const screen = host.querySelector(ONBOARDING_SCREEN_TAG);
    if (!screen) throw new Error('建档屏未挂载');
    screen.dispatchEvent(new CustomEvent(ONBOARDING_COMPLETE_EVENT, {
      bubbles: true,
      composed: true,
      detail: { created: [], ownership: { projectMode: false, text: '', toastNote: null } },
    }));
  }

  test('建档完成切到 TeamPlan 预览；关闭只收覆盖层，全程零 core dispatch / 零计划外请求', () => {
    const h = setupTeamHost();
    h.controller.evaluate(stateWith({ detectedAgents: [CLAUDE] }));
    complete(h.host);

    expect(h.host.querySelector(ONBOARDING_SCREEN_TAG)).toBeNull();
    expect(h.host.querySelector(TEAM_ONBOARDING_TAG)).not.toBeNull();
    expect(h.controller.mounted).toBe(true);
    expect(h.controller.settled).toBe(true);
    expect(h.completed).toHaveLength(1);
    expect(h.create).not.toHaveBeenCalled();

    const team = h.host.querySelector(TEAM_ONBOARDING_TAG) as HTMLElement;
    team.dispatchEvent(new CustomEvent(TEAM_ONBOARDING_CLOSE_EVENT, { bubbles: true, composed: true }));
    expect(h.host.querySelector(TEAM_ONBOARDING_TAG)).toBeNull();
    expect(h.controller.mounted).toBe(false);
    expect(h.commands).toEqual([]);
    h.controller.dispose();
  });

  test('0 角色空态的「先去建档」返回既有五步屏，不伪造主控也不发命令', () => {
    const h = setupTeamHost();
    h.controller.evaluate(stateWith({ detectedAgents: [CLAUDE] }));
    complete(h.host);

    const team = h.host.querySelector(TEAM_ONBOARDING_TAG) as HTMLElement;
    expect(team.shadowRoot?.querySelector('[data-role="team-empty"]')).not.toBeNull();
    team.dispatchEvent(new CustomEvent(TEAM_ONBOARDING_CREATE_CHARACTER_EVENT, { bubbles: true, composed: true }));

    expect(h.host.querySelector(TEAM_ONBOARDING_TAG)).toBeNull();
    expect(h.host.querySelector(ONBOARDING_SCREEN_TAG)).not.toBeNull();
    expect(h.controller.settled).toBe(false);
    expect(h.commands).toEqual([]);
    expect(h.create).not.toHaveBeenCalled();
    h.controller.dispose();
  });

  test('TeamPlanClient 与既有 TaskBoardClient 只读口按同一实例注入，宿主不复制业务状态', () => {
    const h = setupTeamHost();
    h.controller.evaluate(stateWith({ detectedAgents: [CLAUDE] }));
    complete(h.host);

    const team = h.host.querySelector(TEAM_ONBOARDING_TAG) as StratTeamOnboardingElement;
    expect(team.deps?.teamPlans).toBe(h.teamPlans);
    expect(team.deps?.taskBoard).toBe(h.taskBoard);
    expect(h.execute).not.toHaveBeenCalled();
    expect(h.get).not.toHaveBeenCalled();
    expect(h.commands).toEqual([]);
    h.controller.dispose();
  });
});

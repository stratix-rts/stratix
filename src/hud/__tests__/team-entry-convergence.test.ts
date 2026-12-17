/**
 * 守卫：三入口收敛的**同一性**（M2 · G4 三入口收敛 · task_1797523673479_7）。
 *
 * 判据（派单点名的三条）：
 *   ① 同请求经 (a) 命令面板与 (b) 看板向导 ⇒ **同一张预览**（队形 / 护栏 / plannedCommands 逐字相同）；
 *   ② 两者的结果与**直接调预览服务**（preview 直连）逐字一致；
 *   ③ (c) 首启/建档向导那条链消费**同一份事实源**（队形词表 + 护栏数值）——
 *      这条守卫在 src/app/__tests__/team-preview-guard.test.ts（应用层，挨着事实源）。
 *
 * why 用**真预览服务**当端口后端（不造替身预览）：替身只能证明「两条入口都调了同一个替身」，
 *   证明不了「两条入口拿到的队形与护栏来自同一份事实源」——
 *   只有真服务算出来的队形/护栏，才谈得上与 preview 直连逐字一致。
 *
 * @jest-environment jsdom
 */

import type { WorldState } from '../../core/types';
import {
  createTeamPreviewService,
  type TeamPreviewContext,
  type TeamPreviewServiceOptions,
} from '../../app/services/team-preview-service';
import {
  mountTeamWizard,
  TEAM_WIZARD_TAG,
  type StratTeamWizardElement,
  type TeamWizardDeps,
} from '../components/team-wizard/team-wizard';
import type {
  TeamWizardConfirmResult,
  TeamWizardPort,
  TeamWizardPreview,
} from '../components/team-wizard/team-wizard-port';
import {
  COMMAND_PANEL_TAG,
  mountCommandPanel,
  type StratCommandPanelElement,
} from '../panels/command-panel';

const INSTANCE = 'wsp_sandbox';
const GOAL = '按步骤来：先调研再实现';
/** 带**人数与职责**的一句（@since task_1797526561036_18）：消费 parser 的那类句子。 */
const GOAL_WITH_HEADCOUNT = '你看着分工，三个人，负责前端';

/** 名册里一个既有角色（老周）+ 活跃 driver 也是老周（预览侧要名册与 driver 才给建队）。 */
function rosterChar(id: string, name: string): {
  readonly id: string;
  readonly name: string;
  readonly agentKind: 'dsh';
  readonly instanceId: string;
} {
  return { id, name, agentKind: 'dsh', instanceId: INSTANCE };
}

/** 真预览服务（写面 mock：守卫只关心队形 / 护栏 / 载荷，不关心落库）。 */
function buildService(): ReturnType<typeof createTeamPreviewService> {
  const context: TeamPreviewContext = {
    characters: [rosterChar('char_lead', '老周')] as unknown as TeamPreviewContext['characters'],
    activeDriver: '老周',
  };
  const options: TeamPreviewServiceOptions = {
    characters: {
      createCharacter: (input) => ({ ok: true as const, character: { id: `char_${input.name}`, name: input.name } }),
    },
    missions: {
      createMission: () => ({ id: 'mission_1' }),
      // G3 确认链补开工步（task_1797530690518_1）：接单开工的收窄视图（HUD 侧不感知 core 相位机）。
      decideMission: () => ({ id: 'mission_1', phase: 'running' }),
    },
    getContext: () => context,
  };
  return createTeamPreviewService(options);
}

/** 端口适配器：把真预览服务摆成 HUD 侧的写面端口（两条入口用**同一个**端口）。 */
function portOver(service: ReturnType<typeof createTeamPreviewService>): {
  readonly port: TeamWizardPort;
  readonly previews: TeamWizardPreview[];
} {
  const previews: TeamWizardPreview[] = [];
  return {
    previews,
    port: {
      preview: async (goal: string, instanceId: string) => {
        const preview = service.preview(goal, instanceId) as unknown as TeamWizardPreview;
        previews.push(preview);
        return preview;
      },
      confirm: async (previewId: string, input: { instanceId: string; driverId: string; idempotencyKey: string }) => {
        const result = await service.confirm(previewId, {
          confirmed: true,
          instanceId: input.instanceId,
          driverId: input.driverId,
          idempotencyKey: input.idempotencyKey,
        });
        return result as unknown as TeamWizardConfirmResult;
      },
      read: async (previewId: string) => service.get(previewId) as unknown as TeamWizardPreview,
    },
  };
}

/** 去掉每张预览天然不同的两样（编号与时间戳），其余逐字比。 */
function stablePart(preview: TeamWizardPreview): Omit<TeamWizardPreview, 'previewId' | 'createdAt'> {
  const { previewId, createdAt, ...rest } = preview;
  void previewId; void createdAt;
  return rest;
}

function makeState(): WorldState {
  return {
    units: [],
    missions: [],
    selection: { unitIds: [], previewUnitIds: [], revision: 0 },
    characters: [],
    notices: [],
    links: [],
    messages: [],
  };
}

async function settle(times = 6): Promise<void> {
  for (let i = 0; i < times; i += 1) await Promise.resolve();
}

/** (a) 命令面板：走真组件，注入端口，回一句建队请求。 */
async function runEntryA(port: TeamWizardPort, goal: string = GOAL): Promise<{ readonly cleanup: () => void }> {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const unmount = mountCommandPanel(
    {
      dispatch: () => undefined,
      subscribe: (handler) => { handler(makeState()); return () => undefined; },
    },
    host,
    { teamPreview: port },
  );
  const panel = host.querySelector(COMMAND_PANEL_TAG) as StratCommandPanelElement;
  const input = panel.shadowRoot?.querySelector<HTMLTextAreaElement>('[data-role="query"]');
  if (!input) throw new Error('命令编辑区未渲染');
  input.value = goal;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  await settle();
  return { cleanup: () => { unmount(); host.remove(); } };
}

/** (b) 看板向导：走真组件，注入端口，回同一句建队请求。 */
async function runEntryB(port: TeamWizardPort, goal: string = GOAL): Promise<{ readonly wizard: StratTeamWizardElement; readonly cleanup: () => void }> {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const deps: TeamWizardDeps = {
    port,
    subscribe: (handler) => { handler(makeState()); return () => undefined; },
  };
  const handle = mountTeamWizard(deps, host);
  const wizard = host.querySelector(TEAM_WIZARD_TAG) as StratTeamWizardElement;
  wizard.setOpen(true);
  const input = wizard.shadowRoot?.querySelector<HTMLInputElement>('[data-role="team-wizard-goal"]');
  if (!input) throw new Error('向导目标输入未渲染');
  input.value = goal;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  await settle();
  await wizard.generatePreview();
  await settle();
  return { wizard, cleanup: () => { handle.unmount(); host.remove(); } };
}

let cleanups: Array<() => void> = [];

afterEach(() => {
  cleanups.forEach((fn) => fn());
  cleanups = [];
  document.body.innerHTML = '';
});

describe('一句话建队 · 三入口收敛（同一份事实源）', () => {
  test('(a) 命令面板 与 (b) 看板向导 对同一句话 ⇒ 同一张预览（队形/护栏/派发命令逐字相同）', async () => {
    const service = buildService();
    const { port, previews } = portOver(service);

    const a = await runEntryA(port);
    const b = await runEntryB(port);
    cleanups.push(a.cleanup, b.cleanup);

    expect(previews).toHaveLength(2);
    const fromA = previews[0];
    const fromB = previews[1];
    // ★ 两条入口的**预览本体**逐字相同（previewId / createdAt 天然不同，除此以外全等）。
    expect(stablePart(fromB)).toEqual(stablePart(fromA));
    // 队形与护栏确实是「随模板变」的那一套（不是固定四人队）：
    //   顺序链 = 编排者 + 工人（**没有复核者位**）；三槽是位置投影，不是角色。
    expect(fromA.orchestrator.roleLabel).toBe('编排者');
    expect([fromA.orchestrator, ...fromA.workers, fromA.reviewer].map((m) => m.roleLabel))
      .toEqual(['编排者', '工人']);
    expect(fromA.guardrails.timeoutMs).toBeGreaterThan(0);
    // 看板向导拿到的预览与命令面板拿到的是同一张内容（向导自己的读数也对得上）。
    expect(b.wizard.preview).not.toBeNull();
    expect(stablePart(b.wizard.preview as TeamWizardPreview)).toEqual(stablePart(fromA));
  });

  test('两条入口的结果与 preview 直连**逐字一致**（同一句 ⇒ 同一队形/护栏/plannedCommands）', async () => {
    const service = buildService();
    const { port, previews } = portOver(service);

    const a = await runEntryA(port);
    const b = await runEntryB(port);
    cleanups.push(a.cleanup, b.cleanup);

    // 直连预览服务（不经任何入口）。
    const direct = service.preview(GOAL, INSTANCE) as unknown as TeamWizardPreview;

    expect(stablePart(previews[0])).toEqual(stablePart(direct));
    expect(stablePart(previews[1])).toEqual(stablePart(direct));
    // 派发命令逐字一致（队形变了 ⇒ 派发命令数也跟着变）。
    expect(previews[0].plannedCommands).toEqual(direct.plannedCommands);
    expect(previews[1].plannedCommands).toEqual(direct.plannedCommands);
  });

  test('带人数与职责的同一句话：(a)(b) 入口与 preview 直连 ⇒ 队形与**来源标注**逐字一致', async () => {
    const service = buildService();
    const { port, previews } = portOver(service);

    const a = await runEntryA(port, GOAL_WITH_HEADCOUNT);
    const b = await runEntryB(port, GOAL_WITH_HEADCOUNT);
    cleanups.push(a.cleanup, b.cleanup);

    const direct = service.preview(GOAL_WITH_HEADCOUNT, INSTANCE) as unknown as TeamWizardPreview;

    // 三条路径的预览本体逐字相同（含新增的 headcountSource 与逐位 dutySource）。
    expect(stablePart(previews[0])).toEqual(stablePart(direct));
    expect(stablePart(previews[1])).toEqual(stablePart(direct));
    // 人数：用户明说三人 ⇒ 队形 3 人（编排者 1 + 工人 2），来源标「用户指定人数」。
    const formation = (direct as unknown as {
      readonly formation: { readonly size: number };
      readonly headcountSource: { readonly origin: string; readonly requested: number | null; readonly applied: number };
    });
    expect(formation.formation.size).toBe(3);
    expect(formation.headcountSource.origin).toBe('user-specified');
    expect(formation.headcountSource.requested).toBe(3);
    expect(formation.headcountSource.applied).toBe(3);
    // 职责：用户点名的「前端」落在工人位上，其余位子如实标 generic。
    const members = (direct as unknown as {
      readonly members: readonly { readonly role: string; readonly dutySource: { readonly duty: string | null; readonly generic: boolean } }[];
    }).members;
    expect(members.filter((m) => m.dutySource.duty === '前端')).toHaveLength(1);
    expect(members.filter((m) => m.dutySource.generic)).toHaveLength(2);
  });

  test('G3：确认回执带最终编组相位，经同一端口拿到一致相位；HUD 侧向导渲染出开工相位行', async () => {
    const service = buildService();
    const { port } = portOver(service);

    const b = await runEntryB(port);
    cleanups.push(b.cleanup);

    // 先经端口确认一次（同一事实源走 portOver 的 confirm），再让向导走自己的确认。
    const confirmViaPort = await port.confirm((b.wizard.preview as TeamWizardPreview).previewId, {
      instanceId: INSTANCE,
      driverId: '老周',
      idempotencyKey: 'idem-g3-convergence',
    });
    expect(confirmViaPort.status).toBe('succeeded');
    const last = (confirmViaPort as unknown as { readonly steps: readonly { readonly key: string; readonly executed: boolean }[] }).steps.at(-1);
    expect(last?.key).toBe('mission.confirm');
    expect(last?.executed).toBe(true);
    expect((confirmViaPort as unknown as { readonly missionPhase?: string }).missionPhase).toBe('running');

    // (b) 看板向导真渲染：开工相位行出现，文案 = 已开工（确认 = 接单并开工）。
    //   向导持有的预览已被 port.confirm 消耗 ⇒ 先再生一张自己的预览再确认。
    const wizard = b.wizard;
    const freshInput = wizard.shadowRoot?.querySelector<HTMLInputElement>('[data-role="team-wizard-goal"]');
    if (!freshInput) throw new Error('向导目标输入未渲染');
    freshInput.value = GOAL;
    freshInput.dispatchEvent(new Event('input', { bubbles: true }));
    await settle();
    await wizard.generatePreview();
    await settle();
    await wizard.confirmTeam();
    await settle();
    const shadow = wizard.shadowRoot;
    const resultSection = shadow?.querySelector('[data-role="team-wizard-result"]');
    expect(resultSection?.getAttribute('data-mission-phase')).toBe('running');
    const phaseNote = shadow?.querySelector('[data-role="team-wizard-mission-phase"]')?.textContent ?? '';
    expect(phaseNote).toContain('已开工');
  });
});

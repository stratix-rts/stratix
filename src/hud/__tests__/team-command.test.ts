/**
 * 集成测试：一句话建队**入口 (a) 命令面板**（M2 · G4 三入口收敛 · task_1797523673479_7）。
 *
 * 走真组件（真 Shadow DOM、真事件链），替身只有 adapter 与**建队写面端口** ——
 * 断言打在「端口被怎么调」「面板回执说了什么」与「**一个 core 命令都没派**」上。
 *
 * ★ G4 收敛的判据就在这里：命令面板**不再手写建队**
 *   （旧版：自己解析人数/职责 → 自己造 character.create → 自己下判断）。
 *   现在它只做两件事：把这句话交给**后端预览链**（与看板向导同一个端口），
 *   以及在用户显式确认后把**那张预览**拿去确认。
 *   ⇒ 断言「零 core 命令」+「端口调用逐字」+「回执说清队形与护栏」。
 *
 * @jest-environment jsdom
 */

import type { HudCommand, WorldState } from '../../core/types';
import {
  COMMAND_PALETTE_TAG,
  mountCommandPalette,
  type StratCommandPaletteElement,
} from '../components/command-palette/command-palette';
import { TEAM_BUILDER_OPEN_EVENT } from '../lib/command-registry';
import { TeamWizardRequestError } from '../components/team-wizard/team-wizard-port';
import type {
  TeamWizardConfirmResult,
  TeamWizardMember,
  TeamWizardPort,
  TeamWizardPreview,
} from '../components/team-wizard/team-wizard-port';
import type { CommandPanelDeps } from '../panels/command-panel';
import {
  COMMAND_PANEL_TAG,
  mountCommandPanel,
  type StratCommandPanelElement,
} from '../panels/command-panel';

function makeState(partial: Partial<WorldState> = {}): WorldState {
  return {
    units: [],
    missions: [],
    selection: { unitIds: [], previewUnitIds: [], revision: 0 },
    characters: [],
    notices: [],
    links: [],
    messages: [],
    ...partial,
  };
}

function member(role: TeamWizardMember['role'], roleLabel: string, name: string): TeamWizardMember {
  return { role, roleLabel, name, agentKind: 'claude-code', skinId: 'fx-01', persona: '人设' };
}

/** 后端回的那张预览（形状与后端逐字同形）。 */
function previewFixture(): TeamWizardPreview {
  return {
    version: 1,
    previewId: 'tprev_7_1700000000000',
    status: 'draft',
    goal: '把登录页重做一遍',
    template: 'orchestrator-workers',
    templateLabel: '你看着分工（编排者-工人）',
    instanceId: 'wsp_sandbox',
    createdAt: 1700000000000,
    orchestrator: member('orchestrator', '编排者', '编排者一号'),
    workers: [member('worker', '工人', '工人一号')],
    reviewer: member('reviewer', '复核者', '复核者一号'),
    guardrails: {
      verificationStopCondition: '真实验证作停止条件：验收命令全部 exit 0 才算完成。',
      maxReworkRounds: 0,
      timeoutMs: 7200000,
      maxOutputEvents: 200,
      wipLimit: 2,
      singleDriver: true,
      confirmedBy: '老周',
      haltEndpoint: 'POST /api/tasks/:taskId/evaluation/halt',
    },
    plannedCommands: [
      { key: 'character.create#1', command: 'character.create', payload: { name: '编排者一号' } },
      { key: 'mission.create', command: 'mission.create', payload: { title: '一句话建队' } },
    ],
  };
}

function confirmFixture(): TeamWizardConfirmResult {
  return {
    previewId: 'tprev_7_1700000000000',
    instanceId: 'wsp_sandbox',
    idempotencyKey: 'idem-1',
    status: 'succeeded',
    steps: [],
    characterIds: ['char_a', 'char_b', 'char_c'],
    missionId: 'mission_9',
    failedKey: null,
    error: null,
  };
}

interface PortCall {
  readonly kind: 'preview' | 'confirm' | 'read';
  readonly args: readonly unknown[];
}

function fakePort(overrides: Partial<TeamWizardPort> = {}): TeamWizardPort & { readonly calls: PortCall[] } {
  const calls: PortCall[] = [];
  return {
    calls,
    preview: jest.fn(async (goal: string, instanceId: string) => {
      calls.push({ kind: 'preview', args: [goal, instanceId] });
      return previewFixture();
    }),
    confirm: jest.fn(async (previewId: string, input: { instanceId: string; driverId: string; idempotencyKey: string }) => {
      calls.push({ kind: 'confirm', args: [previewId, input] });
      return confirmFixture();
    }),
    read: jest.fn(async (previewId: string) => {
      calls.push({ kind: 'read', args: [previewId] });
      return previewFixture();
    }),
    ...overrides,
  } as TeamWizardPort & { readonly calls: PortCall[] };
}

interface Harness {
  readonly panel: StratCommandPanelElement;
  readonly commands: HudCommand[];
  readonly port: TeamWizardPort & { readonly calls: PortCall[] };
  emit(state: WorldState): void;
  unmount(): void;
}

function mountPanel(port: TeamWizardPort | null): Harness {
  const commands: HudCommand[] = [];
  const subs = new Set<(state: WorldState) => void>();
  const deps: CommandPanelDeps = {
    dispatch: (command) => { commands.push(command); },
    subscribe: (handler) => {
      subs.add(handler);
      return () => { subs.delete(handler); };
    },
  };

  const host = document.createElement('div');
  document.body.appendChild(host);
  const unmountPanel = mountCommandPanel(deps, host, { teamPreview: port });
  const panel = host.querySelector(COMMAND_PANEL_TAG) as StratCommandPanelElement;
  if (!panel?.shadowRoot) throw new Error('命令面板未 upgrade（shadowRoot 为空）');

  const fake = port as Harness['port'];
  return {
    panel,
    commands,
    port: fake,
    emit: (state: WorldState) => { subs.forEach((handler) => handler(state)); },
    unmount: () => { unmountPanel(); host.remove(); },
  };
}

function setQuery(panel: StratCommandPanelElement, query: string): void {
  const input = panel.shadowRoot?.querySelector<HTMLTextAreaElement>('[data-role="query"]');
  if (!input) throw new Error('命令编辑区未渲染');
  input.value = query;
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

function pressInComposer(panel: StratCommandPanelElement, init: { key: string }): KeyboardEvent {
  const el = panel.shadowRoot?.querySelector<HTMLTextAreaElement>('[data-role="query"]');
  if (!el) throw new Error('命令编辑区未渲染');
  const ev = new KeyboardEvent('keydown', {
    key: init.key,
    bubbles: true,
    cancelable: true,
  });
  el.dispatchEvent(ev);
  return ev;
}

const outputText = (panel: StratCommandPanelElement): string =>
  panel.shadowRoot?.querySelector('[data-role="output"]')?.textContent ?? '';

/** 等异步链（端口 promise + 渲染）落定。 */
async function settle(times = 6): Promise<void> {
  for (let i = 0; i < times; i += 1) await Promise.resolve();
}

let mounted: Array<() => void> = [];

afterEach(() => {
  mounted.forEach((dispose) => dispose());
  mounted = [];
  document.body.innerHTML = '';
});

describe('指挥台 · 一句话建队（G4 收敛后走预览 → 确认链）', () => {
  test('建队句 ⇒ 只调后端预览端口，**一个 core 命令都不派**（手写建队路径已删）', async () => {
    const port = fakePort();
    const h = mountPanel(port);
    mounted.push(h.unmount);

    setQuery(h.panel, '帮我建一个三人开发队，负责前端');
    pressInComposer(h.panel, { key: 'Enter' });
    await settle();

    // 端口收到原话与当前副本（预览链的入参逐字）。
    expect(port.calls.map((call) => call.kind)).toEqual(['preview']);
    expect(port.calls[0]?.args).toEqual(['帮我建一个三人开发队，负责前端', 'wsp_sandbox']);
    // ★ 手写建档路径没了：HUD 不再自己造 character.create。
    expect(h.commands.filter((command) => command.type === 'character.create')).toHaveLength(0);
    expect(h.commands).toHaveLength(0);
    // 预览没确认前不写。
    expect(port.calls.filter((call) => call.kind === 'confirm')).toHaveLength(0);
    // 回执说清队形与护栏（展示差异，数值来自后端）。
    expect(outputText(h.panel)).toContain('团队预览就绪');
    expect(outputText(h.panel)).toContain('3 人');
    expect(outputText(h.panel)).toContain('编排者·工人·复核者');
    expect(outputText(h.panel)).toContain('确认建队');
  });

  test('回「确认建队」⇒ 拿**那张预览**去确认（driverId = 预览快照，幂等键合规）', async () => {
    const port = fakePort();
    const h = mountPanel(port);
    mounted.push(h.unmount);

    setQuery(h.panel, '按步骤来：先调研再实现');
    pressInComposer(h.panel, { key: 'Enter' });
    await settle();

    setQuery(h.panel, '确认建队');
    pressInComposer(h.panel, { key: 'Enter' });
    await settle();

    expect(port.calls.map((call) => call.kind)).toEqual(['preview', 'confirm']);
    const confirmCall = port.calls[1];
    expect(confirmCall?.args[0]).toBe('tprev_7_1700000000000');
    const input = confirmCall?.args[1] as { instanceId: string; driverId: string; idempotencyKey: string };
    expect(input.instanceId).toBe('wsp_sandbox');
    // 确认者取预览里的快照（后端要求三处一致）。
    expect(input.driverId).toBe('老周');
    expect(input.idempotencyKey).toMatch(/^[A-Za-z0-9_-]{1,128}$/);
    // 回执说清建了几个、编组 id 是多少。
    expect(outputText(h.panel)).toContain('已建队 3 人');
    expect(outputText(h.panel)).toContain('mission_9');
    // 确认也**不**由 HUD 派 core 命令（写面只有后端）。
    expect(h.commands).toHaveLength(0);
  });

  test('后端兜底（认不出建队方式）⇒ 原样显示 message + suggestion，不确认不写', async () => {
    const port = fakePort({
      preview: jest.fn(async () => {
        throw new TeamWizardRequestError(
          'no-template-match',
          '这句话里没认出建队方式 · 没把握就不硬猜，先不建队',
          '四类说法任选其一',
        );
      }),
    });
    const h = mountPanel(port);
    mounted.push(h.unmount);

    setQuery(h.panel, '帮我建个队');
    pressInComposer(h.panel, { key: 'Enter' });
    await settle();

    expect(outputText(h.panel)).toContain('没建队');
    expect(outputText(h.panel)).toContain('没认出建队方式');
    expect(outputText(h.panel)).toContain('四类说法任选其一');
    expect(port.calls.filter((call) => call.kind === 'confirm')).toHaveLength(0);
    expect(h.commands).toHaveLength(0);
  });

  test('写面端口缺席 ⇒ 如实说「未接入」，不假装能建（不派命令）', async () => {
    const h = mountPanel(null);
    mounted.push(h.unmount);

    setQuery(h.panel, '帮我建一个三人开发队，负责前端');
    pressInComposer(h.panel, { key: 'Enter' });
    await settle();

    expect(outputText(h.panel)).toContain('建队服务未接入');
    expect(h.commands).toHaveLength(0);
  });

  test('⌘K 面板的「一句话建队」⇒ 指挥台接管下一句（面板 ⇄ 指挥台整链）', async () => {
    const port = fakePort();
    const h = mountPanel(port);
    mounted.push(h.unmount);

    const host = document.createElement('div');
    document.body.appendChild(host);
    const unmount = mountCommandPalette(
      { dispatch: () => undefined, subscribe: () => () => undefined },
      host,
    );
    mounted.push(() => { unmount(); host.remove(); });

    const palette = host.querySelector(COMMAND_PALETTE_TAG) as StratCommandPaletteElement;
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true, bubbles: true }));
    const input = palette.shadowRoot?.querySelector<HTMLInputElement>('[data-role="search"]');
    if (!input) throw new Error('⌘K 搜索框未渲染');
    input.value = '建队';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));

    // 指挥台进了建队模式（回执里出现引导文案）。
    expect(outputText(h.panel)).toContain('一句话建队');

    // 下一句按建队解析 ⇒ 走预览链（不再自己造命令）。
    setQuery(h.panel, '三人队，负责前端');
    pressInComposer(h.panel, { key: 'Enter' });
    await settle();

    expect(port.calls.map((call) => call.kind)).toEqual(['preview']);
    expect(h.commands).toHaveLength(0);
  });

  test('⌘K 的「一句话建队」事件 ⇒ 下一句也走预览链（不带「建」字也认）', async () => {
    const port = fakePort();
    const h = mountPanel(port);
    mounted.push(h.unmount);

    document.dispatchEvent(new CustomEvent(TEAM_BUILDER_OPEN_EVENT, { bubbles: true, composed: true }));
    expect(outputText(h.panel)).toContain('一句话建队');

    setQuery(h.panel, '三人队，负责前端');
    pressInComposer(h.panel, { key: 'Enter' });
    await settle();

    expect(port.calls.map((call) => call.kind)).toEqual(['preview']);
    expect(outputText(h.panel)).toContain('团队预览就绪');
  });

  test('普通提示词不受影响（仍走既有直发通路，不被建队劫持）', async () => {
    const port = fakePort();
    const h = mountPanel(port);
    mounted.push(h.unmount);
    h.emit(makeState({
      characters: [{
        id: 'c-neo', name: 'Neo', persona: '', level: 1, experience: 0, agentKind: 'claude-code',
      }],
      units: [{ id: 'unit_c-neo', name: 'Neo', status: 'idle', missionId: null, power: 1, characterId: 'c-neo' }],
    }));

    setQuery(h.panel, '帮我重构总线');
    pressInComposer(h.panel, { key: 'Enter' });
    await settle();

    expect(port.calls).toHaveLength(0);
    expect(h.commands.some((command) => command.type === 'character.create')).toBe(false);
    expect(h.commands.length).toBeGreaterThan(0);
  });
});

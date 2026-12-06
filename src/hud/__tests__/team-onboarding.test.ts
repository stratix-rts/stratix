/**
 * @jest-environment jsdom
 */
import * as coreBus from '../../core/bus';
import type { CharacterView, UnitView, WorldState } from '../../core/types';
import { createTeamPlanClient } from '../../app/services/team-plan-client';
import { generateTeamPlan } from '../../app/services/team-plan';
import {
  mountTeamOnboarding,
  TEAM_ONBOARDING_CREATE_CHARACTER_EVENT,
  TEAM_ONBOARDING_TAG,
  TEAM_ONBOARDING_VERIFICATION_COMMANDS,
  type StratTeamOnboardingElement,
} from '../components/team-onboarding/team-onboarding';

const INSTANCE = 'wsp_ui';

function character(id: string, name: string, instanceId: string | null = INSTANCE): CharacterView {
  return { id, name, persona: '', level: 1, experience: 0, agentKind: 'kimi', instanceId };
}

function unit(id: string, characterId: string, patch: Partial<UnitView> = {}): UnitView {
  return { id, name: `单位:${id}`, status: 'idle', missionId: null, power: 10, characterId, ...patch };
}

function state(patch: Partial<WorldState> = {}): WorldState {
  return {
    units: [unit('unit_lead', 'char_lead'), unit('unit_worker', 'char_worker')],
    missions: [],
    tasks: [],
    selection: { unitIds: [], previewUnitIds: [], revision: 0 },
    characters: [character('char_lead', '衡镜'), character('char_worker', '拾薪')],
    notices: [],
    links: [],
    messages: [],
    activeInstanceId: INSTANCE,
    ...patch,
  };
}

function plan(goal = '把登录页报错补齐') {
  return generateTeamPlan({
    goal,
    instanceId: INSTANCE,
    leadCharacterId: 'char_lead',
    verificationCommands: [...TEAM_ONBOARDING_VERIFICATION_COMMANDS],
  }, {
    characters: state().characters,
    units: state().units,
    activeDriver: 'ui-copilot',
  }, { now: () => 456, planId: 'team_plan_ui' });
}

function response(body: unknown, status = 200): Response {
  return {
    status,
    ok: status >= 200 && status < 300,
    json: async () => body,
  } as Response;
}

interface Harness {
  readonly screen: StratTeamOnboardingElement;
  readonly calls: { url: string; init?: RequestInit }[];
  readonly currentState: WorldState;
  emit(state: WorldState): void;
  unmount(): void;
}

function mount(
  initial: WorldState | null = state(),
  fetchImpl?: (url: string, init?: RequestInit) => Promise<Response>,
): Harness {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const handlers: ((next: WorldState) => void)[] = [];
  const calls: { url: string; init?: RequestInit }[] = [];
  let current = initial;
  const client = createTeamPlanClient({
    baseUrl: 'http://service.test',
    fetchImpl: fetchImpl ?? (async (url, init) => {
      calls.push({ url, init });
      const body = init?.body ? JSON.parse(String(init.body)) as { goal: string } : { goal: '' };
      return response({ success: true, data: plan(body.goal) });
    }),
  });
  const unmount = mountTeamOnboarding({
    subscribe: (handler) => {
      handlers.push(handler);
      return () => {
        const index = handlers.indexOf(handler);
        if (index >= 0) handlers.splice(index, 1);
      };
    },
    teamPlans: client,
  }, host, { initialState: initial });
  const screen = host.querySelector(TEAM_ONBOARDING_TAG) as StratTeamOnboardingElement;
  return {
    screen,
    calls,
    get currentState() { return current as WorldState; },
    emit(next) {
      current = next;
      handlers.slice().forEach((handler) => handler(next));
    },
    unmount: () => { unmount(); host.remove(); },
  };
}

function one(screen: StratTeamOnboardingElement, selector: string): HTMLElement {
  const element = screen.shadowRoot?.querySelector(selector);
  if (!element) throw new Error(`节点未渲染：${selector}`);
  return element as HTMLElement;
}

function click(screen: StratTeamOnboardingElement, action: string): void {
  const widget = one(screen, `[data-action="${action}"]`);
  const button = widget.shadowRoot?.querySelector('button') ?? widget;
  (button as HTMLElement).click();
}

function typeGoal(screen: StratTeamOnboardingElement, value: string): void {
  const field = one(screen, '[data-role="goal-input"]') as HTMLTextAreaElement;
  field.value = value;
  field.dispatchEvent(new Event('input', { bubbles: true }));
}

function selectLead(screen: StratTeamOnboardingElement, value: string): void {
  const field = one(screen, '[data-role="lead-select"]') as HTMLSelectElement;
  field.value = value;
  field.dispatchEvent(new Event('change', { bubbles: true }));
}

let dispatchSpy: jest.SpyInstance;

beforeEach(() => {
  dispatchSpy = jest.spyOn(coreBus, 'emitCommand');
});

afterEach(() => {
  expect(dispatchSpy).not.toHaveBeenCalled();
  dispatchSpy.mockRestore();
  document.body.innerHTML = '';
});

test('正常预览：生产 UI × client 渲染 API 的分工、DAG、guardrails 与 stopContract，全程零 core 副作用', async () => {
  const h = mount();
  typeGoal(h.screen, '把登录页报错补齐');
  selectLead(h.screen, 'char_worker');
  click(h.screen, 'preview');
  await h.screen.preview();

  expect(h.calls).toHaveLength(1);
  expect(h.calls[0]?.url).toBe('http://service.test/api/team-plans');
  expect(JSON.parse(String(h.calls[0]?.init?.body))).toEqual({
    goal: '把登录页报错补齐',
    instanceId: INSTANCE,
    leadCharacterId: 'char_worker',
    verificationCommands: [...TEAM_ONBOARDING_VERIFICATION_COMMANDS],
  });
  expect(h.screen.shadowRoot?.querySelectorAll('[data-role="team-member"]')).toHaveLength(3);
  expect(h.screen.shadowRoot?.querySelectorAll('[data-role="dag-node"]')).toHaveLength(4);
  expect(one(h.screen, '[data-role="guardrails"]').textContent).toContain('最大实施轮次');
  expect(one(h.screen, '[data-role="stop-contract"]').textContent).toContain('evaluation/halt');
  expect(h.screen.shadowRoot?.querySelector('[data-action="confirm"], [data-action="start"], [data-action="submit"]')).toBeNull();
  expect(h.currentState.missions).toHaveLength(0);
  expect(h.currentState.tasks).toHaveLength(0);
  h.unmount();
});

test('请求中有明确状态，重复提交共用同一个 Promise 且只发一次 HTTP', async () => {
  const releases: ((value: Response) => void)[] = [];
  const h = mount(state(), async (url, init) => {
    h.calls.push({ url, init });
    return new Promise<Response>((resolve) => { releases.push(resolve); });
  });
  typeGoal(h.screen, '验证重复提交');

  const first = h.screen.preview();
  const second = h.screen.preview();
  expect(second).toBe(first);
  expect(h.screen.pending).toBe(true);
  expect(one(h.screen, '[data-role="team-pending"]').textContent).toContain('不会派发 core 命令');
  expect(one(h.screen, '[data-action="preview"]').hasAttribute('disabled')).toBe(true);
  expect(h.calls).toHaveLength(1);

  releases[0]?.(response({ success: true, data: plan('验证重复提交') }));
  await first;
  expect(h.screen.pending).toBe(false);
  expect(h.calls).toHaveLength(1);
  h.unmount();
});

test('空目标与超 500 码点在 UI 拦截，不发请求，目标与主控选择保留', async () => {
  const h = mount();
  selectLead(h.screen, 'char_worker');
  click(h.screen, 'preview');
  await h.screen.preview();
  expect(one(h.screen, '[data-role="team-error"]').textContent).toContain('目标不能为空');
  expect(h.screen.leadCharacterId).toBe('char_worker');

  const long = '长'.repeat(501);
  typeGoal(h.screen, long);
  await h.screen.preview();
  expect(one(h.screen, '[data-role="team-error"]').textContent).toContain('501');
  expect(h.screen.goal).toBe(long);
  expect(h.screen.leadCharacterId).toBe('char_worker');
  expect(h.calls).toHaveLength(0);
  h.unmount();
});

test('长目标在合法上限内由服务返回并完整按文本投影', async () => {
  const goal = `完成首启建队预览${'与真实验证'.repeat(50)}`;
  const h = mount();
  typeGoal(h.screen, goal);
  await h.screen.preview();
  expect(one(h.screen, '[data-role="plan-goal"]').textContent).toBe(goal);
  expect(h.screen.plan?.goal).toBe(goal);
  h.unmount();
});

test('0 角色与跨副本/无可用单位都显示建队空态和建档出口，不伪造主控', async () => {
  const empty = mount(state({ characters: [], units: [] }));
  expect(empty.screen.leadCharacterId).toBe('');
  expect(one(empty.screen, '[data-role="team-empty"]').textContent).toContain('不会伪造主控');
  let createRequested = 0;
  empty.screen.addEventListener(TEAM_ONBOARDING_CREATE_CHARACTER_EVENT, () => { createRequested += 1; });
  click(empty.screen, 'create-character');
  expect(createRequested).toBe(1);
  await empty.screen.preview();
  expect(empty.calls).toHaveLength(0);
  empty.unmount();

  const unavailable = mount(state({
    characters: [character('char_elsewhere', '邻副本', 'wsp_other'), character('char_offline', '离线', INSTANCE)],
    units: [unit('unit_elsewhere', 'char_elsewhere'), unit('unit_offline', 'char_offline', { status: 'offline' })],
  }));
  expect(unavailable.screen.leadCharacterId).toBe('');
  expect(one(unavailable.screen, '[data-role="team-empty"]')).toBeTruthy();
  unavailable.unmount();
});

test('主控缺少独立复核者：真实 400 文案可读，目标与主控不被清空', async () => {
  const h = mount(state({
    characters: [character('char_lead', '衡镜')],
    units: [unit('unit_lead', 'char_lead')],
  }), async (url, init) => {
    h.calls.push({ url, init });
    return response({ success: false, code: 'no-independent-reviewer', error: '当前副本除了主控没有可用的其他角色：缺独立复核者' }, 400);
  });
  typeGoal(h.screen, '只有主控也要保住目标');
  await h.screen.preview();
  expect(one(h.screen, '[data-role="team-error"]').textContent).toContain('缺独立复核者');
  expect(h.screen.goal).toBe('只有主控也要保住目标');
  expect(h.screen.leadCharacterId).toBe('char_lead');
  expect(h.screen.plan).toBeNull();
  h.unmount();
});

test.each([
  [503, { success: false, error: 'team plan service not attached' }, '服务暂不可用'],
  [404, { success: false, error: 'not found' }, '服务入口不存在'],
  [400, { success: false, error: 'goal is invalid' }, '未通过校验'],
])('远程 HTTP %s 失败保留输入并给出具体恢复文案', async (status, body, expected) => {
  const h = mount(state(), async () => response(body, status as number));
  typeGoal(h.screen, '远程失败不清空');
  selectLead(h.screen, 'char_worker');
  await h.screen.preview();
  expect(one(h.screen, '[data-role="team-error"]').textContent).toContain(expected as string);
  expect(h.screen.goal).toBe('远程失败不清空');
  expect(h.screen.leadCharacterId).toBe('char_worker');
  h.unmount();
});

test('网络失败与超时都走生产 client 错误路径，输入保留且可重试', async () => {
  const offline = mount(state(), async () => { throw new Error('ECONNREFUSED'); });
  typeGoal(offline.screen, '网络失败');
  await offline.screen.preview();
  expect(one(offline.screen, '[data-role="team-error"]').textContent).toContain('ECONNREFUSED');
  expect(offline.screen.goal).toBe('网络失败');
  offline.unmount();

  const timeoutHost = document.createElement('div');
  document.body.appendChild(timeoutHost);
  const client = createTeamPlanClient({
    baseUrl: 'http://service.test',
    timeoutMs: 5,
    fetchImpl: async (_url, init) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
    }),
  });
  const unmount = mountTeamOnboarding({ subscribe: () => () => undefined, teamPlans: client }, timeoutHost, { initialState: state() });
  const timeout = timeoutHost.querySelector(TEAM_ONBOARDING_TAG) as StratTeamOnboardingElement;
  typeGoal(timeout, '超时保留目标');
  await timeout.preview();
  expect(one(timeout, '[data-role="team-error"]').textContent).toContain('超时');
  expect(timeout.goal).toBe('超时保留目标');
  expect(timeout.leadCharacterId).toBe('char_lead');
  unmount();
  timeoutHost.remove();
});

test('角色广播更新与失败重绘不会清空用户已填目标和主控', async () => {
  const h = mount(state(), async () => response({ success: false, error: '暂时拒绝' }, 400));
  typeGoal(h.screen, '广播也不能清空');
  selectLead(h.screen, 'char_worker');
  await h.screen.preview();
  h.emit(state({ notices: [] }));
  expect(h.screen.goal).toBe('广播也不能清空');
  expect(h.screen.leadCharacterId).toBe('char_worker');
  expect((one(h.screen, '[data-role="goal-input"]') as HTMLTextAreaElement).value).toBe('广播也不能清空');
  h.unmount();
});

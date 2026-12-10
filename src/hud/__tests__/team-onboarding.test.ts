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
  TEAM_ONBOARDING_EVALUATION_POLL_INTERVAL_MS,
  TEAM_ONBOARDING_EVALUATION_READBACK_GRACE_MS,
  TEAM_ONBOARDING_TAG,
  TEAM_ONBOARDING_VERIFICATION_COMMANDS,
  type StratTeamOnboardingElement,
  type TeamOnboardingPlan,
  type TeamOnboardingTaskResultPort,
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

function executionResult(
  draft: TeamOnboardingPlan,
  idempotencyKey: string,
  patch: Record<string, unknown> = {},
) {
  return {
    planId: draft.planId,
    instanceId: draft.instanceId,
    idempotencyKey,
    status: 'succeeded',
    steps: [
      { key: 'create-parent', executed: true, entityIds: ['mission_parent'] },
      { key: 'start-evaluation', executed: true, entityIds: ['eval_server'] },
    ],
    parentMissionId: 'mission_parent',
    childMissionIds: { implement: 'mission_child' },
    taskId: 'task_server',
    workspace: { cwd: '/real/worktree', branch: 'stratix/server', baseCommit: 'b'.repeat(40) },
    evaluation: { loopId: 'eval_server', status: 'running' },
    resumeFrom: null,
    failedStep: null,
    failedKey: null,
    error: null,
    journalPersistence: 'memory-only',
    ...patch,
  };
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
  taskBoard?: TeamOnboardingTaskResultPort,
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
      const body = init?.body ? JSON.parse(String(init.body)) as { goal?: string; idempotencyKey?: string } : {};
      if (url.endsWith('/execute')) {
        return response({ success: true, data: executionResult(plan(), body.idempotencyKey ?? '') });
      }
      return response({ success: true, data: plan(body.goal ?? '') });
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
    ...(taskBoard ? { taskBoard } : {}),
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

function typeScope(screen: StratTeamOnboardingElement, value: string): void {
  const field = one(screen, '[data-role="scope-input"]') as HTMLTextAreaElement;
  field.value = value;
  field.dispatchEvent(new Event('input', { bubbles: true }));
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
  expect(h.screen.shadowRoot?.querySelectorAll('[data-action="confirm"]')).toHaveLength(1);
  expect(h.screen.shadowRoot?.querySelector('[data-action="start"], [data-action="submit"]')).toBeNull();
  expect(h.screen.shadowRoot?.querySelector('[data-role="execution"]')).toBeNull();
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


test('写范围必填：空确认不发 execute，目标、主控与草稿保留', async () => {
  const h = mount();
  typeGoal(h.screen, '写范围必须显式填写');
  selectLead(h.screen, 'char_worker');
  await h.screen.preview();
  await h.screen.confirm();

  expect(h.calls).toHaveLength(1);
  expect(one(h.screen, '[data-role="team-error"]').textContent).toContain('写范围必填');
  expect(h.screen.plan?.goal).toBe('写范围必须显式填写');
  expect(h.screen.goal).toBe('写范围必须显式填写');
  expect(h.screen.leadCharacterId).toBe('char_worker');
  h.unmount();
});

test('确认双击与并发 confirm 共享 single-flight，只发一次 execute，回执步骤与 id 全来自服务端', async () => {
  const releases: ((value: Response) => void)[] = [];
  let executeBody: Record<string, unknown> = {};
  const h = mount(state(), async (url, init) => {
    h.calls.push({ url, init });
    if (url.endsWith('/execute')) {
      executeBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return new Promise<Response>((resolve) => { releases.push(resolve); });
    }
    const body = JSON.parse(String(init?.body)) as { goal: string };
    return response({ success: true, data: plan(body.goal) });
  });
  typeGoal(h.screen, '只确认一次');
  await h.screen.preview();
  typeScope(h.screen, 'src/app\nreports/weak-model');

  const first = h.screen.confirm();
  const second = h.screen.confirm();
  click(h.screen, 'confirm');
  expect(second).toBe(first);
  expect(h.screen.confirming).toBe(true);
  expect(one(h.screen, '[data-action="confirm"]').hasAttribute('disabled')).toBe(true);
  expect(one(h.screen, '[data-role="team-pending"]').textContent).toContain('正在请求真实 execute API');
  expect(h.screen.shadowRoot?.querySelector('[data-role="execution"]')).toBeNull();
  expect(h.calls.filter((call) => call.url.endsWith('/execute'))).toHaveLength(1);
  expect(executeBody).toMatchObject({
    confirmed: true,
    instanceId: INSTANCE,
    driverId: 'ui-copilot',
    allowedPaths: ['src/app', 'reports/weak-model'],
  });

  releases[0]?.(response({
    success: true,
    data: executionResult(plan(), String(executeBody.idempotencyKey)),
  }));
  await first;
  expect(h.screen.confirming).toBe(false);
  const execution = one(h.screen, '[data-role="execution"]');
  expect(execution.textContent).toContain('executed=true');
  expect(execution.textContent).toContain('mission_parent');
  expect(execution.textContent).toContain('mission_child');
  expect(execution.textContent).toContain('task_server');
  expect(execution.textContent).toContain('stratix/server');
  expect(execution.textContent).toContain('eval_server');
  expect(h.screen.shadowRoot?.querySelectorAll('[data-role="execution-step"]')).toHaveLength(2);
  expect(h.calls.filter((call) => call.url.endsWith('/execute'))).toHaveLength(1);
  h.unmount();
});

test('HTTP 200 真实失败保留目标、主控、长写范围与草稿，并以同一幂等键重试', async () => {
  const keys: string[] = [];
  const longError = `服务端失败：${'真实错误'.repeat(80)}`;
  const scope = `src/${'long-path/'.repeat(30)}file.ts\nreports/weak-model`;
  const h = mount(state(), async (url, init) => {
    h.calls.push({ url, init });
    const body = JSON.parse(String(init?.body)) as { goal?: string; idempotencyKey?: string };
    if (!url.endsWith('/execute')) return response({ success: true, data: plan(body.goal ?? '') });
    keys.push(body.idempotencyKey ?? '');
    if (keys.length === 1) {
      return response({
        success: true,
        data: executionResult(plan(), keys[0]!, {
          status: 'failed',
          steps: [{ key: 'create-parent', executed: false, entityIds: [] }],
          parentMissionId: null,
          childMissionIds: {},
          taskId: null,
          workspace: null,
          evaluation: null,
          failedStep: 'create-parent',
          failedKey: 'implement',
          error: longError,
        }),
      });
    }
    return response({ success: true, data: executionResult(plan(), keys[1]!) });
  });
  typeGoal(h.screen, '失败不能清空输入');
  selectLead(h.screen, 'char_worker');
  await h.screen.preview();
  typeScope(h.screen, scope);
  await h.screen.confirm();

  expect(one(h.screen, '[data-role="execution-error"]').textContent).toContain('create-parent');
  expect(one(h.screen, '[data-role="execution-error"]').textContent).toContain(longError);
  expect(one(h.screen, '[data-action="confirm"]').getAttribute('label')).toContain('同一幂等键');
  expect(h.screen.plan).not.toBeNull();
  expect(h.screen.goal).toBe('失败不能清空输入');
  expect(h.screen.leadCharacterId).toBe('char_worker');
  expect(h.screen.allowedPaths).toBe(scope);

  await h.screen.confirm();
  expect(keys).toHaveLength(2);
  expect(keys[1]).toBe(keys[0]);
  expect(one(h.screen, '[data-role="execution"]').getAttribute('data-status')).toBe('succeeded');
  expect(h.screen.allowedPaths).toBe(scope);
  h.unmount();
});

test('无 driver 等服务端拒绝原样可读，写范围与草稿保留', async () => {
  const h = mount(state(), async (url, init) => {
    h.calls.push({ url, init });
    if (url.endsWith('/execute')) {
      return response({ success: false, error: '当前副本没有活跃 driver' }, 400);
    }
    const body = JSON.parse(String(init?.body)) as { goal: string };
    return response({ success: true, data: plan(body.goal) });
  });
  typeGoal(h.screen, '无 driver 如实失败');
  await h.screen.preview();
  typeScope(h.screen, 'src/app');
  await h.screen.confirm();

  expect(one(h.screen, '[data-role="team-error"]').textContent).toContain('当前副本没有活跃 driver');
  expect(h.screen.plan).not.toBeNull();
  expect(h.screen.allowedPaths).toBe('src/app');
  h.unmount();
});

test('Mission 与 CharacterTask 只按 execute id 从 WorldState 读回，未广播时明确等待', async () => {
  const h = mount();
  typeGoal(h.screen, '真实状态读回');
  await h.screen.preview();
  typeScope(h.screen, 'src/app');
  await h.screen.confirm();

  expect(one(h.screen, '[data-role="core-task"]').textContent).toContain('等待 core 状态广播');
  expect(h.screen.shadowRoot?.querySelectorAll('[data-role="core-mission"]')).toHaveLength(2);
  h.emit(state({
    missions: [
      { id: 'mission_parent', title: '父', phase: 'running', unitIds: [], createdAt: 1 },
      { id: 'mission_child', title: '子', phase: 'confirmed', unitIds: ['unit_worker'], createdAt: 2 },
      { id: 'mission_other', title: '无关', phase: 'done', unitIds: [], createdAt: 3 },
    ],
    tasks: [{
      id: 'task_server',
      characterId: 'char_worker',
      prompt: '真实任务',
      status: 'awaiting_approval',
      createdAt: 1,
      startedAt: 2,
      endedAt: null,
      output: '',
    }],
  }));

  expect(one(h.screen, '[data-mission-id="mission_parent"]').textContent).toContain('running');
  expect(one(h.screen, '[data-mission-id="mission_child"]').textContent).toContain('confirmed');
  expect(one(h.screen, '[data-role="core-task"]').textContent).toContain('awaiting_approval');
  expect(h.screen.shadowRoot?.querySelector('[data-mission-id="mission_other"]')).toBeNull();
  expect(h.currentState.missions.find((mission) => mission.id === 'mission_parent')?.phase).toBe('running');
  h.unmount();
});

test('TaskResultEnvelope 刷新 evaluation，读失败保留最后真实值并标 stale，终态与 dispose 清 timer', async () => {
  jest.useFakeTimers();
  const get = jest.fn()
    .mockResolvedValueOnce({ evaluation: { loopId: 'eval_envelope', status: 'needs_driver' } })
    .mockRejectedValueOnce(new Error('result API 暂不可读'))
    .mockResolvedValueOnce({ evaluation: { loopId: 'eval_envelope', status: 'completed' } });
  const h = mount(state(), undefined, { get });
  try {
    typeGoal(h.screen, 'evaluation 真值刷新');
    await h.screen.preview();
    typeScope(h.screen, 'src/app');
    await h.screen.confirm();
    expect(get).toHaveBeenCalledWith('task_server');
    expect(one(h.screen, '[data-role="execution-evaluation"]').textContent).toContain('eval_envelope');
    expect(one(h.screen, '[data-role="execution-evaluation"]').textContent).toContain('needs_driver');

    await jest.advanceTimersByTimeAsync(1_000);
    expect(one(h.screen, '[data-role="evaluation-stale"]').textContent).toContain('stale');
    expect(one(h.screen, '[data-role="execution-evaluation"]').textContent).toContain('needs_driver');
    expect(one(h.screen, '[data-role="execution-evaluation"]').textContent).not.toContain('completed');

    await jest.advanceTimersByTimeAsync(1_000);
    expect(one(h.screen, '[data-role="execution-evaluation"]').textContent).toContain('completed');
    expect(jest.getTimerCount()).toBe(0);
    h.screen.dispose();
    h.screen.dispose();
    expect(jest.getTimerCount()).toBe(0);
  } finally {
    h.unmount();
    jest.useRealTimers();
  }
});

test('新草稿使旧 evaluation 轮询失效并清理唯一 timer', async () => {
  jest.useFakeTimers();
  const get = jest.fn().mockResolvedValue({ evaluation: { loopId: 'eval_running', status: 'running' } });
  const h = mount(state(), undefined, { get });
  try {
    typeGoal(h.screen, '首份草稿');
    await h.screen.preview();
    typeScope(h.screen, 'src/app');
    await h.screen.confirm();
    await jest.advanceTimersByTimeAsync(1_000);
    expect(get).toHaveBeenCalledTimes(2);
    expect(jest.getTimerCount()).toBe(1);

    typeGoal(h.screen, '新草稿');
    expect(h.screen.execution).toBeNull();
    expect(jest.getTimerCount()).toBe(0);
    await jest.advanceTimersByTimeAsync(10_000);
    expect(get).toHaveBeenCalledTimes(2);
  } finally {
    h.unmount();
    jest.useRealTimers();
  }
});


test('默认 1800000ms 计划在第 121 次轮询后仍读回并接收 completed', async () => {
  jest.useFakeTimers();
  const base = plan('默认超时持续读回');
  const draft: TeamOnboardingPlan = {
    ...base,
    guardrails: { ...base.guardrails, timeoutMs: 1_800_000 },
  };
  const get = jest.fn().mockResolvedValue({ evaluation: { loopId: 'eval_envelope', status: 'running' } });
  const h = mount(state(), async (url, init) => {
    h.calls.push({ url, init });
    if (url.endsWith('/execute')) {
      const body = JSON.parse(String(init?.body)) as { idempotencyKey?: string };
      return response({ success: true, data: executionResult(draft, body.idempotencyKey ?? '') });
    }
    return response({ success: true, data: draft });
  }, { get });
  try {
    typeGoal(h.screen, '默认超时持续读回');
    await h.screen.preview();
    expect(h.screen.plan?.guardrails.timeoutMs).toBe(1_800_000);
    typeScope(h.screen, 'src/app');
    await h.screen.confirm();
    expect(get).toHaveBeenCalledTimes(1);

    await jest.advanceTimersByTimeAsync(120_000);
    expect(get).toHaveBeenCalledTimes(121);
    expect(one(h.screen, '[data-role="execution-evaluation"]').textContent).toContain('running');
    expect(h.screen.shadowRoot?.querySelector('[data-role="evaluation-stale"]')).toBeNull();
    expect(jest.getTimerCount()).toBe(1);

    get.mockResolvedValueOnce({ evaluation: { loopId: 'eval_envelope', status: 'completed' } });
    await jest.advanceTimersByTimeAsync(1_000);
    expect(get).toHaveBeenCalledTimes(122);
    expect(one(h.screen, '[data-role="execution-evaluation"]').textContent).toContain('completed');
    expect(jest.getTimerCount()).toBe(0);
  } finally {
    h.unmount();
    jest.useRealTimers();
  }
});

test('读回达到按计划派生的上限后保留真实值并指向任务看板，不再暗示 WorldState 广播', async () => {
  jest.useFakeTimers();
  const base = plan('有界读回上限');
  const draft: TeamOnboardingPlan = {
    ...base,
    guardrails: { ...base.guardrails, timeoutMs: 2_000 },
  };
  const get = jest.fn().mockResolvedValue({ evaluation: { loopId: 'eval_envelope', status: 'running' } });
  const h = mount(state(), async (url, init) => {
    h.calls.push({ url, init });
    if (url.endsWith('/execute')) {
      const body = JSON.parse(String(init?.body)) as { idempotencyKey?: string };
      return response({ success: true, data: executionResult(draft, body.idempotencyKey ?? '') });
    }
    return response({ success: true, data: draft });
  }, { get });
  try {
    typeGoal(h.screen, draft.goal);
    await h.screen.preview();
    typeScope(h.screen, 'src/app');
    await h.screen.confirm();
    const maxPolls = Math.ceil(draft.guardrails.timeoutMs / TEAM_ONBOARDING_EVALUATION_POLL_INTERVAL_MS)
      + Math.ceil(TEAM_ONBOARDING_EVALUATION_READBACK_GRACE_MS / TEAM_ONBOARDING_EVALUATION_POLL_INTERVAL_MS);

    await jest.advanceTimersByTimeAsync((maxPolls - 1) * TEAM_ONBOARDING_EVALUATION_POLL_INTERVAL_MS);
    expect(get).toHaveBeenCalledTimes(maxPolls);
    expect(one(h.screen, '[data-role="execution-evaluation"]').textContent).toContain('eval_envelope');
    expect(one(h.screen, '[data-role="execution-evaluation"]').textContent).toContain('running');
    const stale = one(h.screen, '[data-role="evaluation-stale"]').textContent ?? '';
    expect(stale).toContain('evaluation 读回已达本计划有界上限');
    expect(stale).toContain('taskId=task_server');
    expect(stale).toContain('任务看板');
    expect(stale).not.toContain('WorldState');
    expect(jest.getTimerCount()).toBe(0);

    await jest.advanceTimersByTimeAsync(10_000);
    expect(get).toHaveBeenCalledTimes(maxPolls);
    h.screen.dispose();
    h.screen.dispose();
    expect(jest.getTimerCount()).toBe(0);
  } finally {
    h.unmount();
    jest.useRealTimers();
  }
});

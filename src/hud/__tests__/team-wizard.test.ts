/**
 * 一句话建队向导（M2 · mission_1797444818877_8 · 织云）—— 守卫。
 *
 * 覆盖任务合同点名的六类守卫（外加两条边界）：
 *   ① 预览态不发 confirm（未确认零写）；取消也不写；
 *   ② 歧义兜底文案（message + suggestion）原样显示；四类兜底码逐个透出；
 *   ③ 确认成功后按预览回显 id（预览编号 / 角色 id / 编组 id）；
 *   ④ 匹配只走后端（HUD 层源码里没有模板信号词，也没有本地正则复刻）；
 *   ⑤ 『建队』入口挂在任务看板头栏，点开就是向导屏；
 *   ⑥ 诚实错误态（网络失败 / 400 / 404 各有真实文案，不吞错）；
 *   ⑦ HTTP 适配器逐字透传后端的 code / message / suggestion；
 *   ⑧ 确认请求逐字带 confirmed:true + 预览里的确认者 + 幂等键。
 *
 * @jest-environment jsdom
 */

import * as fs from 'fs';
import * as path from 'path';

import type { WorldState } from '../../core/types';
import {
  createTeamPreviewClient,
  resolveTeamPreviewBaseUrl,
} from '../bridge/team-preview-client';
import {
  ensureTeamWizard,
  mountTeamWizard,
  TEAM_WIZARD_TAG,
  type StratTeamWizardElement,
  type TeamWizardDeps,
} from '../components/team-wizard/team-wizard';
import {
  TeamWizardRequestError,
  type TeamWizardConfirmResult,
  type TeamWizardPort,
  type TeamWizardPreview,
} from '../components/team-wizard/team-wizard-port';
import { mountTaskBoard, TASK_BOARD_TAG } from '../panels/task-board';
import type { TaskBoardReadPort } from '../panels/task-board-catalog';

// ---------------------------------------------------------------- 夹具

const INSTANCE = 'wsp_alpha';

function member(role: 'orchestrator' | 'worker' | 'reviewer', roleLabel: string, name: string) {
  return { role, roleLabel, name, agentKind: 'claude-code', skinId: 'skin-default', persona: `【${roleLabel}】按目标协作` };
}

function previewFixture(patch: Partial<TeamWizardPreview> = {}): TeamWizardPreview {
  return {
    version: 1,
    previewId: 'tprev_1_1755000000000',
    status: 'draft',
    goal: '做完自己改到通过',
    template: 'evaluator-optimizer',
    templateLabel: '做完自己改到通过（评估-优化自循环）',
    instanceId: INSTANCE,
    createdAt: 1755000000000,
    orchestrator: member('orchestrator', '编排者', '目标编排者'),
    workers: [member('worker', '工人', '目标工人一'), member('worker', '工人', '目标工人二')],
    reviewer: member('reviewer', '复核者', '目标复核者'),
    guardrails: {
      verificationStopCondition: '真实验证作停止条件：验收命令全部 exit 0 才算完成。',
      maxReworkRounds: 3,
      timeoutMs: 900000,
      maxOutputEvents: 64,
      wipLimit: 4,
      singleDriver: true,
      confirmedBy: 'ui-copilot',
      haltEndpoint: 'POST /api/tasks/:taskId/evaluation/halt',
    },
    plannedCommands: [
      { key: 'character.create#1', command: 'character.create', payload: { name: '目标编排者' } },
      { key: 'character.create#2', command: 'character.create', payload: { name: '目标工人一' } },
      { key: 'character.create#3', command: 'character.create', payload: { name: '目标工人二' } },
      { key: 'character.create#4', command: 'character.create', payload: { name: '目标复核者' } },
      { key: 'mission.create', command: 'mission.create', payload: { title: '一句话建队 · 做完自己改到通过（评估-优化自循环）' } },
    ],
    ...patch,
  };
}

function confirmFixture(patch: Partial<TeamWizardConfirmResult> = {}): TeamWizardConfirmResult {
  return {
    previewId: 'tprev_1_1755000000000',
    instanceId: INSTANCE,
    idempotencyKey: 'tw_1',
    status: 'succeeded',
    steps: [
      { key: 'character.create#1', command: 'character.create', executed: true, ref: { kind: 'character', id: 'ch_a' } },
      { key: 'character.create#2', command: 'character.create', executed: true, ref: { kind: 'character', id: 'ch_b' } },
      { key: 'character.create#3', command: 'character.create', executed: true, ref: { kind: 'character', id: 'ch_c' } },
      { key: 'character.create#4', command: 'character.create', executed: true, ref: { kind: 'character', id: 'ch_d' } },
      { key: 'mission.create', command: 'mission.create', executed: true, ref: { kind: 'mission', id: 'ms_1' } },
    ],
    characterIds: ['ch_a', 'ch_b', 'ch_c', 'ch_d'],
    missionId: 'ms_1',
    failedKey: null,
    error: null,
    ...patch,
  };
}

interface PortCall { readonly kind: 'preview' | 'confirm' | 'read'; readonly args: unknown[] }

/** 记录调用的假端口（守卫里断言「发了什么、没发什么」）。 */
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
      return previewFixture({ status: 'confirmed' });
    }),
    ...overrides,
  } as TeamWizardPort & { readonly calls: PortCall[] };
}

function stateFixture(): WorldState {
  return {
    units: [{ id: 'u-neo', characterId: 'ch_neo', name: 'Neo', status: 'idle', missionId: null, power: 1 }],
    missions: [],
    selection: { unitIds: [], previewUnitIds: [], revision: 0 },
    characters: [{ id: 'ch_neo', name: 'Neo', persona: '', level: 1, experience: 0 }],
    notices: [], links: [], messages: [],
    tasks: [],
    projects: [{ id: 'spx_alpha', name: 'Alpha', description: '', formatVersion: 1 }],
    projectInstances: [{
      instanceId: INSTANCE, projectId: 'spx_alpha', path: '/tmp/alpha', title: 'Alpha 工作区',
      lastOpenedAt: 1, pinned: false, archived: false, status: 'active',
    }],
    activeInstanceId: INSTANCE,
  } as unknown as WorldState;
}

function depsWith(port: TeamWizardPort | null): TeamWizardDeps {
  return {
    port,
    subscribe: (handler) => {
      handler(stateFixture());
      return () => undefined;
    },
  };
}

async function mountWizard(port: TeamWizardPort | null): Promise<{
  wizard: StratTeamWizardElement;
  host: HTMLElement;
  unmount: () => void;
}> {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const handle = mountTeamWizard(depsWith(port), host);
  const wizard = host.querySelector(TEAM_WIZARD_TAG) as StratTeamWizardElement;
  wizard.setOpen(true);
  await Promise.resolve();
  return { wizard, host, unmount: () => { handle.unmount(); host.remove(); } };
}

function query(wizard: StratTeamWizardElement, role: string): HTMLElement | null {
  return wizard.shadowRoot?.querySelector<HTMLElement>(`[data-role="${role}"]`) ?? null;
}

function click(wizard: StratTeamWizardElement, action: string): void {
  const button = wizard.shadowRoot?.querySelector<HTMLElement>(`[data-action="${action}"]`);
  if (!button) throw new Error(`动作按钮不存在: ${action}`);
  button.click();
}

async function type(wizard: StratTeamWizardElement, value: string): Promise<void> {
  const input = query(wizard, 'team-wizard-goal') as HTMLInputElement;
  input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  await Promise.resolve();
}

/** 等异步链（端口 promise + 渲染）落定。 */
async function settle(times = 4): Promise<void> {
  for (let i = 0; i < times; i += 1) await Promise.resolve();
}

// ---------------------------------------------------------------- 守卫

describe('一句话建队向导（前端）', () => {
  test('① 预览态不发 confirm：生成预览后端口零 confirm 调用，取消也不写', async () => {
    const port = fakePort();
    const { wizard, unmount } = await mountWizard(port);
    try {
      await type(wizard, '做完自己改到通过');
      click(wizard, 'team-wizard-preview');
      await settle();

      expect(port.calls.map((call) => call.kind)).toEqual(['preview']);
      expect(query(wizard, 'team-wizard-preview')).not.toBeNull();
      expect(query(wizard, 'team-wizard-result')).toBeNull();

      // 预览态下 confirm 端点一次都没被调用。
      expect((port.confirm as jest.Mock).mock.calls.length).toBe(0);

      // 取消 = 丢掉预览，一个写请求都不发。
      click(wizard, 'team-wizard-cancel');
      await settle();
      expect(port.calls.map((call) => call.kind)).toEqual(['preview']);
      expect(query(wizard, 'team-wizard-preview')).toBeNull();
    } finally {
      unmount();
    }
  });

  test('② 歧义兜底文案原样显示（message + suggestion 逐字）', async () => {
    const message = '这句话同时认出了 2 类建队方式（按步骤来（顺序链）、几件事一起干（并行））· 不同方式产出的队伍不一样，请选一种说清';
    const suggestion = '只保留一种说法，例如「按步骤来（顺序链）」';
    const port = fakePort({
      preview: jest.fn(async () => {
        throw new TeamWizardRequestError('ambiguous-intent', message, suggestion, 400);
      }),
    });
    const { wizard, unmount } = await mountWizard(port);
    try {
      await type(wizard, '按步骤来也要几件事一起干');
      click(wizard, 'team-wizard-preview');
      await settle();

      const error = query(wizard, 'team-wizard-error');
      const suggestionNode = query(wizard, 'team-wizard-suggestion');
      expect(error?.textContent).toBe(message);
      expect(error?.getAttribute('data-error-code')).toBe('ambiguous-intent');
      expect(suggestionNode?.textContent).toBe(suggestion);
      // 兜底态不显示队形预览（没建队就不画队）。
      expect(query(wizard, 'team-wizard-preview')).toBeNull();
    } finally {
      unmount();
    }
  });

  test('②b 四类兜底码逐个原样透出（空 / 超长 / 无关 / 歧义）', async () => {
    const cases: readonly [string, string, string][] = [
      ['empty-request', '请先写一句话，例如「做完自己改到通过」', '四类说法：按步骤来 / 几件事一起干 / 你看着分工 / 做完自己改到通过'],
      ['request-too-long', '这句话太长了（上限 200 字）· 请一句话说清建队方式', '例如「按步骤来」「几件事一起干」'],
      ['no-template-match', '这句话里没认出建队方式 · 没把握就不硬猜，先不建队', '四类说法任选其一：按步骤来 / 几件事一起干 / 你看着分工 / 做完自己改到通过'],
      ['ambiguous-intent', '这句话同时认出了 2 类建队方式 · 请选一种说清', '只保留一种说法，例如「做完自己改到通过（评估-优化自循环）」'],
    ];
    for (const [code, message, suggestion] of cases) {
      const port = fakePort({
        preview: jest.fn(async () => {
          throw new TeamWizardRequestError(code, message, suggestion, 400);
        }),
      });
      const { wizard, unmount } = await mountWizard(port);
      try {
        click(wizard, 'team-wizard-preview');
        await settle();
        expect(query(wizard, 'team-wizard-error')?.textContent).toBe(message);
        expect(query(wizard, 'team-wizard-suggestion')?.textContent).toBe(suggestion);
        expect(query(wizard, 'team-wizard-error')?.getAttribute('data-error-code')).toBe(code);
      } finally {
        unmount();
      }
    }
  });

  test('③ 确认成功后按预览回显 id（预览编号 / 角色 id / 编组 id）', async () => {
    const port = fakePort();
    const { wizard, unmount } = await mountWizard(port);
    try {
      await type(wizard, '做完自己改到通过');
      click(wizard, 'team-wizard-preview');
      await settle();

      click(wizard, 'team-wizard-confirm');
      await settle();

      const result = query(wizard, 'team-wizard-result');
      expect(result).not.toBeNull();
      expect(result?.getAttribute('data-result-status')).toBe('succeeded');
      expect(result?.getAttribute('data-preview-id')).toBe('tprev_1_1755000000000');
      expect(result?.getAttribute('data-mission-id')).toBe('ms_1');
      expect(query(wizard, 'team-wizard-result-mission')?.textContent).toBe('ms_1');
      const characterIds = Array.from(wizard.shadowRoot?.querySelectorAll<HTMLElement>('[data-role="team-wizard-character"]') ?? [])
        .map((node) => node.getAttribute('data-character-id'));
      expect(characterIds).toEqual(['ch_a', 'ch_b', 'ch_c', 'ch_d']);
      // 读回：确认后 GET 一次同一份预览，状态已转 confirmed。
      expect(port.calls.map((call) => call.kind)).toEqual(['preview', 'confirm', 'read']);
      expect(query(wizard, 'team-wizard-readback')?.getAttribute('data-readback-status')).toBe('confirmed');
    } finally {
      unmount();
    }
  });

  test('③b 确认请求逐字带 confirmed 的确认者与幂等键（后端三处一致口径）', async () => {
    const port = fakePort();
    const { wizard, unmount } = await mountWizard(port);
    try {
      await type(wizard, '做完自己改到通过');
      click(wizard, 'team-wizard-preview');
      await settle();
      click(wizard, 'team-wizard-confirm');
      await settle();

      const confirmCall = port.calls.find((call) => call.kind === 'confirm');
      expect(confirmCall).toBeDefined();
      const [previewId, input] = confirmCall?.args as [string, { instanceId: string; driverId: string; idempotencyKey: string }];
      expect(previewId).toBe('tprev_1_1755000000000');
      expect(input.instanceId).toBe(INSTANCE);
      // driverId = 预览里的确认者快照（前端不自己挑 driver）。
      expect(input.driverId).toBe('ui-copilot');
      expect(input.idempotencyKey).toMatch(/^[A-Za-z0-9_-]{1,128}$/);
    } finally {
      unmount();
    }
  });

  test('④ 匹配只走后端：HUD 源码里没有模板信号词，也没有本地正则复刻', () => {
    const hudRoot = path.resolve(__dirname, '..');
    const phrases = ['按步骤来', '几件事一起干', '你看着分工', '做完自己改到通过'];
    const files: string[] = [];
    const walk = (dir: string): void => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (entry.name === '__tests__') continue;
          walk(full);
          continue;
        }
        if (!entry.name.endsWith('.ts')) continue;
        files.push(full);
      }
    };
    walk(hudRoot);
    expect(files.length).toBeGreaterThan(10);
    const hits: string[] = [];
    for (const file of files) {
      const text = fs.readFileSync(file, 'utf8');
      for (const phrase of phrases) {
        if (text.includes(phrase)) hits.push(`${path.relative(hudRoot, file)} :: ${phrase}`);
      }
    }
    expect(hits).toEqual([]);

    // 向导不许 import 后端的意图匹配器（前端不做二次匹配）。
    const wizardSource = fs.readFileSync(
      path.join(hudRoot, 'components', 'team-wizard', 'team-wizard.ts'),
      'utf8',
    );
    expect(wizardSource).not.toContain('team-intent-matcher');
    expect(wizardSource).not.toContain('matchTeamIntent');
  });

  test('⑤ 『建队』入口挂在看板头栏，点开就是向导屏', async () => {
    const port = fakePort();
    const boardPort: TaskBoardReadPort = {
      list: jest.fn(async () => ({ tasks: [], nextCursor: null })),
      get: jest.fn(async () => { throw new Error('not found'); }),
      readOutput: jest.fn(async () => null),
    };
    const host = document.createElement('div');
    document.body.appendChild(host);
    const unmountBoard = mountTaskBoard({
      dispatch: () => undefined,
      subscribe: (handler) => { handler(stateFixture()); return () => undefined; },
      port: boardPort,
      teamWizard: port,
    }, host);
    try {
      const board = host.querySelector(TASK_BOARD_TAG) as HTMLElement & { shadowRoot: ShadowRoot | null };
      const entry = board.shadowRoot?.querySelector<HTMLButtonElement>('button[data-action="team-wizard"]');
      expect(entry).not.toBeNull();
      expect(entry?.textContent).toBe('建队');

      entry?.click();
      await settle();

      const wizard = document.querySelector(TEAM_WIZARD_TAG) as StratTeamWizardElement | null;
      expect(wizard).not.toBeNull();
      expect(wizard?.open).toBe(true);
      expect(wizard?.shadowRoot?.querySelector('[data-role="team-wizard-composer"]')).not.toBeNull();
      // 入口本身不发任何写请求（只是打开向导）。
      expect(port.calls.length).toBe(0);
      wizard?.dispose();
      wizard?.remove();
    } finally {
      unmountBoard();
      host.remove();
    }
  });

  test('⑥ 诚实错误态：网络失败 / 400 / 404 都有真实文案，不吞错', async () => {
    const cases: readonly [TeamWizardRequestError, string][] = [
      [new TeamWizardRequestError('network-error', '生成团队预览失败（连不上后端：fetch failed）'), 'network-error'],
      [new TeamWizardRequestError('bad-request', 'unknown field(s): instanceId', '只用 goal 与 instanceId', 400), 'bad-request'],
      [new TeamWizardRequestError('not-found', '预览 tprev_x 不存在', null, 404), 'not-found'],
    ];
    for (const [error, code] of cases) {
      const port = fakePort({
        preview: jest.fn(async () => { throw error; }),
      });
      const { wizard, unmount } = await mountWizard(port);
      try {
        click(wizard, 'team-wizard-preview');
        await settle();
        const node = query(wizard, 'team-wizard-error');
        expect(node?.textContent).toBe(error.message);
        expect(node?.getAttribute('data-error-code')).toBe(code);
        expect(query(wizard, 'team-wizard-preview')).toBeNull();
      } finally {
        unmount();
      }
    }
  });

  test('⑦ HTTP 适配器逐字透传后端的 code / message / suggestion（400 兜底）', async () => {
    const fetchImpl = jest.fn(async () => ({
      ok: false,
      status: 400,
      json: async () => ({
        success: false,
        error: '这句话里没认出建队方式 · 没把握就不硬猜，先不建队',
        code: 'no-template-match',
        suggestion: '四类说法任选其一',
      }),
    })) as unknown as typeof fetch;
    const client = createTeamPreviewClient({ baseUrl: 'http://gw.test', fetchImpl });
    await expect(client.preview('随便一句', INSTANCE)).rejects.toMatchObject({
      code: 'no-template-match',
      message: '这句话里没认出建队方式 · 没把握就不硬猜，先不建队',
      suggestion: '四类说法任选其一',
      status: 400,
    });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = (fetchImpl as unknown as jest.Mock).mock.calls[0] as [string, RequestInit];
    expect(url).toBe('http://gw.test/api/team-previews');
    expect(init.method).toBe('POST');
    expect(JSON.parse(String(init.body))).toEqual({ goal: '随便一句', instanceId: INSTANCE });
  });

  test('⑦b HTTP 适配器：网络失败与 404 各有自己的诚实口径', async () => {
    const networkClient = createTeamPreviewClient({
      baseUrl: 'http://gw.test',
      fetchImpl: (async () => { throw new Error('fetch failed'); }) as unknown as typeof fetch,
    });
    await expect(networkClient.preview('随便一句', INSTANCE)).rejects.toMatchObject({ code: 'network-error' });

    const missingClient = createTeamPreviewClient({
      baseUrl: 'http://gw.test',
      fetchImpl: (async () => ({
        ok: false,
        status: 404,
        json: async () => ({ success: false, error: 'team preview not found', code: 'not-found' }),
      })) as unknown as typeof fetch,
    });
    await expect(missingClient.read('tprev_x')).rejects.toMatchObject({
      code: 'not-found',
      message: 'team preview not found',
      status: 404,
    });
  });

  test('⑦c 基址推导：同源走相对路径，file:// 走网关绝对地址', () => {
    expect(resolveTeamPreviewBaseUrl({ protocol: 'http:' })).toBe('');
    expect(resolveTeamPreviewBaseUrl({ protocol: 'file:' })).toBe('http://127.0.0.1:7524');
  });
});

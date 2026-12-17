/**
 * 文件职责：一句话建队向导的**预览过期**体验守卫
 *   （@since task_1797517670543_98 · 试墨）。
 *
 * ============ 覆盖 ============
 *   ① 文案映射：过期码（preview_not_found，网关 404 分型码）→ 专属过期文案；
 *      其它码 → **原样透出**后端 message（原兜底文案不受影响）；
 *   ② 向导渲染：过期码 ⇒ 专属过期文案 + 「重新生成预览」指引（能点的下一步）；
 *   ③ 未知码 ⇒ 走原有兜底文案（错误段落逐字 = 后端 message），且**不出现**过期块；
 *   ④ 确认侧 404（网关重启后旧预览编号失效）⇒ 同样是专属过期文案；
 *   ⑤ 过期块里的「重新生成预览」真的能点（**真实用户点击路径**：
 *      点 strat-button 内部的 <button>，而不是直接点宿主元素）。
 *
 * @jest-environment jsdom
 */

import type { WorldState } from '../../core/types';
import {
  mountTeamWizard,
  TEAM_WIZARD_TAG,
  type StratTeamWizardElement,
  type TeamWizardDeps,
} from '../components/team-wizard/team-wizard';
import {
  isTeamWizardExpiredCode,
  TEAM_WIZARD_EXPIRED_CODE,
  TEAM_WIZARD_EXPIRED_GUIDANCE,
  TEAM_WIZARD_EXPIRED_MESSAGE,
  TeamWizardRequestError,
  teamWizardErrorCopy,
  type TeamWizardConfirmResult,
  type TeamWizardPort,
  type TeamWizardPreview,
} from '../components/team-wizard/team-wizard-port';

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
      { key: 'mission.create', command: 'mission.create', payload: { title: '一句话建队 · 做完自己改到通过' } },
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
    steps: [],
    characterIds: ['ch_a'],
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
    units: [], missions: [], selection: { unitIds: [], previewUnitIds: [], revision: 0 },
    characters: [], notices: [], links: [], messages: [], tasks: [], projects: [],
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
  unmount: () => void;
}> {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const handle = mountTeamWizard(depsWith(port), host);
  const wizard = host.querySelector(TEAM_WIZARD_TAG) as StratTeamWizardElement;
  wizard.setOpen(true);
  await Promise.resolve();
  return { wizard, unmount: () => { handle.unmount(); host.remove(); } };
}

function query(wizard: StratTeamWizardElement, role: string): HTMLElement | null {
  return wizard.shadowRoot?.querySelector<HTMLElement>(`[data-role="${role}"]`) ?? null;
}

function actionNode(wizard: StratTeamWizardElement, action: string): HTMLElement | null {
  return wizard.shadowRoot?.querySelector<HTMLElement>(`[data-action="${action}"]`) ?? null;
}

async function settle(times = 4): Promise<void> {
  for (let i = 0; i < times; i += 1) await Promise.resolve();
}

/** 真实用户点击路径：点 strat-button **内部**的 <button>（composed ⇒ 穿影子边界）。 */
function realUserClick(wizard: StratTeamWizardElement, action: string): boolean {
  const host = actionNode(wizard, action);
  const inner = host?.shadowRoot?.querySelector('button');
  if (!inner) return false;
  inner.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, composed: true }));
  return true;
}

// ---------------------------------------------------------------- 守卫

describe('一句话建队向导 · 预览过期专属文案（task_1797517670543_98）', () => {
  test('① 文案映射：过期码 → 专属文案；其它码 → 原样透出后端 message', () => {
    expect(isTeamWizardExpiredCode(TEAM_WIZARD_EXPIRED_CODE)).toBe(true);
    expect(TEAM_WIZARD_EXPIRED_CODE).toBe('preview_not_found');

    // 过期码：专属文案（自带「预览已过期」与「请重新生成预览」）。
    const expiredCopy = teamWizardErrorCopy(TEAM_WIZARD_EXPIRED_CODE, '预览不存在或已过期');
    expect(expiredCopy).toBe(TEAM_WIZARD_EXPIRED_MESSAGE);
    expect(expiredCopy).toContain('预览已过期');
    expect(expiredCopy).toContain('请重新生成预览');

    // 其它码：原兜底文案（后端 message 逐字，不重写、不美化）。
    for (const code of ['network-error', 'bad-request', 'not-found', 'ambiguous-intent', 'weird-code']) {
      expect(teamWizardErrorCopy(code, '后端原话')).toBe('后端原话');
      expect(isTeamWizardExpiredCode(code)).toBe(false);
    }
  });

  test('② 过期码：专属过期文案 + 「重新生成预览」指引', async () => {
    const port = fakePort({
      preview: jest.fn(async () => {
        throw new TeamWizardRequestError(TEAM_WIZARD_EXPIRED_CODE, '预览不存在或已过期', null, 404);
      }),
    });
    const { wizard, unmount } = await mountWizard(port);
    try {
      actionNode(wizard, 'team-wizard-preview')?.click();
      await settle();

      const error = query(wizard, 'team-wizard-error');
      expect(error?.getAttribute('data-error-code')).toBe(TEAM_WIZARD_EXPIRED_CODE);
      expect(error?.getAttribute('data-error-kind')).toBe('过期');
      // 专属文案（不是裸 404 短语）。
      expect(error?.textContent).toBe(TEAM_WIZARD_EXPIRED_MESSAGE);
      expect(error?.textContent).not.toBe('预览不存在或已过期');

      // 过期块：指引 + 后端原话（不吞错）+ 可点的「重新生成预览」。
      expect(query(wizard, 'team-wizard-expired')).not.toBeNull();
      expect(query(wizard, 'team-wizard-expired-guidance')?.textContent).toBe(TEAM_WIZARD_EXPIRED_GUIDANCE);
      expect(query(wizard, 'team-wizard-expired-detail')?.textContent).toContain('预览不存在或已过期');
      expect(actionNode(wizard, 'team-wizard-regenerate')).not.toBeNull();
    } finally {
      unmount();
    }
  });

  test('③ 未知码：走原有兜底文案，且不出现过期块', async () => {
    const message = '生成团队预览失败（连不上后端：fetch failed）';
    const port = fakePort({
      preview: jest.fn(async () => {
        throw new TeamWizardRequestError('network-error', message, null, null);
      }),
    });
    const { wizard, unmount } = await mountWizard(port);
    try {
      actionNode(wizard, 'team-wizard-preview')?.click();
      await settle();

      const error = query(wizard, 'team-wizard-error');
      expect(error?.textContent).toBe(message);
      expect(error?.getAttribute('data-error-code')).toBe('network-error');
      expect(error?.getAttribute('data-error-kind')).toBe('失败');
      // 未知码不触发过期专属渲染。
      expect(query(wizard, 'team-wizard-expired')).toBeNull();
      expect(actionNode(wizard, 'team-wizard-regenerate')).toBeNull();
    } finally {
      unmount();
    }
  });

  test('④ 确认侧 404（网关重启后旧编号失效）⇒ 同样是专属过期文案', async () => {
    const port = fakePort({
      confirm: jest.fn(async () => {
        throw new TeamWizardRequestError(TEAM_WIZARD_EXPIRED_CODE, '预览不存在或已过期', null, 404);
      }),
    });
    const { wizard, unmount } = await mountWizard(port);
    try {
      actionNode(wizard, 'team-wizard-preview')?.click();
      await settle();
      actionNode(wizard, 'team-wizard-confirm')?.click();
      await settle();

      const error = query(wizard, 'team-wizard-error');
      expect(error?.textContent).toBe(TEAM_WIZARD_EXPIRED_MESSAGE);
      expect(error?.getAttribute('data-error-code')).toBe(TEAM_WIZARD_EXPIRED_CODE);
      expect(query(wizard, 'team-wizard-expired')).not.toBeNull();
      // 确认失败 ⇒ 不出成功回执（不回显编造 id）。
      expect(query(wizard, 'team-wizard-result')).toBeNull();
    } finally {
      unmount();
    }
  });

  test('⑤ 过期块的「重新生成预览」真的能点（真实用户点击路径 ⇒ 重新发预览请求）', async () => {
    // 第一次预览：过期（网关重启过）；第二次：重新生成成功（拿到新编号）。
    let attempt = 0;
    const port = fakePort({
      preview: jest.fn(async () => {
        attempt += 1;
        if (attempt === 1) {
          throw new TeamWizardRequestError(TEAM_WIZARD_EXPIRED_CODE, '预览不存在或已过期', null, 404);
        }
        return previewFixture({ previewId: 'tprev_2_1755000000001' });
      }),
    });
    const { wizard, unmount } = await mountWizard(port);
    try {
      actionNode(wizard, 'team-wizard-preview')?.click();
      await settle();
      expect((port.preview as jest.Mock).mock.calls.length).toBe(1);
      expect(query(wizard, 'team-wizard-expired')).not.toBeNull();

      // 点 strat-button 内部的 <button>（真实用户路径，不是直接点宿主元素）。
      expect(realUserClick(wizard, 'team-wizard-regenerate')).toBe(true);
      await settle();

      expect((port.preview as jest.Mock).mock.calls.length).toBe(2);
      // 重新生成后过期提示消失（错误态清零），换成新的预览卡。
      expect(query(wizard, 'team-wizard-error')).toBeNull();
      expect(query(wizard, 'team-wizard-expired')).toBeNull();
      expect(query(wizard, 'team-wizard-preview')?.getAttribute('data-preview-id')).toBe('tprev_2_1755000000001');
    } finally {
      unmount();
    }
  });
});

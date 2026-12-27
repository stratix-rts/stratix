/**
 * A/B 取证页（mission_1797444818877_8 · 一句话建队向导 UI）。
 *
 * 口径：**只换代码版本** —— 同一份夹具（同样的看板读口假数据、同样的世界状态快照）、
 *   同一视口、同一交互路径；「前」= HEAD 的 task-board.ts 副本（只改 import 路径），
 *   「后」= 仓内当前实现（多了『建队』入口 + 向导屏）。
 *
 * why 用动态 import：两份 task-board 注册的是**同一个自定义元素名**
 *   （strat-task-board）—— 同一页面里只能有一份，所以按 variant 二选一加载。
 *
 * 数据说明：看板读口与世界状态都是**假数据**（取证页不连后端）——
 *   两边用**同一份**夹具，差异只来自代码版本。
 */

import { createMission } from '@stratix-rts/task-engine';

import { installLayerTokens } from '/src/hud/theme/layer-tokens';
import { TeamWizardRequestError } from '/src/hud/components/team-wizard/team-wizard-port';

type Variant = 'before' | 'after';

const params = new URLSearchParams(globalThis.location.search);
const variant = (params.get('variant') === 'before' ? 'before' : 'after') as Variant;
/** case=fallback ⇒ 假端口在预览时抛「歧义兜底」错误（用来拍失败态）。 */
const scenario = params.get('case') === 'fallback' ? 'fallback' : 'preview';

installLayerTokens(document);

/** 假世界状态（两版同源）。 */
const STATE = {
  units: [{ id: 'u-neo', characterId: 'ch_neo', name: 'Neo', status: 'idle', missionId: null, power: 1 }],
  // 待办区塞 8 条编组任务（长标题）—— 让看板侧也覆盖「长文本 + 大数据量」难搞场景。
  missions: Array.from({ length: 8 }, (_, index) => createMission({
    id: `ms_${index + 1}`,
    title: `一句话建队 · 第 ${index + 1} 个待办编组任务（标题很长，用来测长文本会不会把面板撑破）`,
    unitIds: ['u-neo'],
    instanceId: 'wsp_alpha',
    createdAt: 1755000000000 + index,
  })),
  selection: { unitIds: [], previewUnitIds: [], revision: 0 },
  characters: [{ id: 'ch_neo', name: 'Neo', persona: '', level: 1, experience: 0 }],
  notices: [], links: [], messages: [],
  tasks: [],
  projects: [{ id: 'spx_alpha', name: 'Alpha', description: '', formatVersion: 1 }],
  projectInstances: [{
    instanceId: 'wsp_alpha', projectId: 'spx_alpha', path: '/tmp/alpha', title: 'Alpha 工作区',
    lastOpenedAt: 1, pinned: false, archived: false, status: 'active',
  }],
  activeInstanceId: 'wsp_alpha',
};

/** 假看板读口（两版同源：空列表，避免带入与本单无关的历史任务）。 */
const boardPort = {
  list: async () => ({ tasks: [], nextCursor: null }),
  get: async () => { throw new Error('取证页不取单条信封'); },
  readOutput: async () => null,
};

const member = (role: string, roleLabel: string, name: string) => ({
  role, roleLabel, name, agentKind: 'claude-code', skinId: 'skin-default', persona: `【${roleLabel}】按目标协作`,
});

/** 假建队写面（两版同源；只有后版会用到它 —— 前版根本没有这个入口）。 */
const wizardPort = {
  preview: async (goal: string, instanceId: string) => {
    if (scenario === 'fallback') {
      // 假后端的诚实兜底：歧义句 ⇒ message + suggestion 原样透出（前端不猜）。
      throw new TeamWizardRequestError(
        'ambiguous-intent',
        '这句话同时认出了 2 类建队方式（按步骤来（顺序链）、几件事一起干（并行））· 不同方式产出的队伍不一样，请选一种说清',
        '只保留一种说法，例如「做完自己改到通过（评估-优化自循环）」',
        400,
      );
    }
    return {
    version: 1,
    previewId: 'tprev_1_1755000000000',
    status: 'draft',
    goal,
    template: 'evaluator-optimizer',
    templateLabel: '做完自己改到通过（评估-优化自循环）',
    instanceId,
    createdAt: 1755000000000,
    orchestrator: member('orchestrator', '编排者', '目标编排者'),
    workers: [member('worker', '工人', '目标工人一'), member('worker', '工人', '目标工人二')],
    reviewer: member('reviewer', '复核者', '目标复核者'),
    guardrails: {
      verificationStopCondition: '真实验证作停止条件：验收命令全部 exit 0 才算完成，不得以任何成员自述完成代替真实验证。',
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
    };
  },
  confirm: async (previewId: string) => ({
    previewId, instanceId: 'wsp_alpha', idempotencyKey: 'tw_1', status: 'succeeded',
    steps: [], characterIds: [], missionId: null, failedKey: null, error: null,
  }),
  read: async (previewId: string) => ({
    version: 1, previewId, status: 'confirmed', goal: '', template: '', templateLabel: '',
    instanceId: 'wsp_alpha', createdAt: 0,
    orchestrator: member('orchestrator', '编排者', ''),
    workers: [], reviewer: member('reviewer', '复核者', ''),
    guardrails: {
      verificationStopCondition: '', maxReworkRounds: 0, timeoutMs: 0, maxOutputEvents: 0,
      wipLimit: 0, singleDriver: true, confirmedBy: '', haltEndpoint: '',
    },
    plannedCommands: [],
  }),
};

const boardModule = variant === 'before'
  ? await import('/reports/ui-ab/2026-12-17-team-wizard/baseline/task-board.ts')
  : await import('/src/hud/panels/task-board.ts');

const host = document.getElementById('board-host');
if (!host) throw new Error('取证页缺少 #board-host');

boardModule.mountTaskBoard({
  dispatch: () => undefined,
  subscribe: (handler: (state: unknown) => void) => {
    handler(STATE);
    return () => undefined;
  },
  port: boardPort,
  ...(variant === 'after' ? { teamWizard: wizardPort } : {}),
} as never, host);

const title = document.getElementById('stage-title');
const note = document.getElementById('stage-note');
if (title) {
  title.textContent = variant === 'before' ? 'A · 基线（HEAD）' : 'B · 候选（当前实现）';
}
if (note) {
  note.textContent = variant === 'before'
    ? '基线：任务看板头栏只有「编排 / 战果 / 刷新」—— 没有建队入口，也没有建队这件事的界面。'
    : '候选：头栏多了「建队」入口 → 点开是一句话建队向导（预览零写 → 确认才建队）。';
}

/** 给取证脚本的稳定钩子。 */
(globalThis as unknown as { __abReady?: boolean }).__abReady = true;
(globalThis as unknown as { __abVariant?: Variant }).__abVariant = variant;

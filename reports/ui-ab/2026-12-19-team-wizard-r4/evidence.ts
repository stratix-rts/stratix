/**
 * A/B 取证页（task_1797684978433_28 · R4 · 一句话建队向导的**护栏卡**）。
 *
 * 口径：**只换代码版本** —— 同一份夹具（同一份假预览回执、同一个视口、同一条交互路径）；
 *   「前」= HEAD 的 team-wizard.ts 副本（只改 import 路径，见 baseline/），
 *   「后」= 仓内当前实现（护栏卡多了「验收命令 / 允许写范围 / 禁改路径」三行）。
 *
 * 为什么用动态 import：两版注册的是**同一个自定义元素名**（strat-team-wizard）——
 *   同一页面里只能有一份，所以按 variant 二选一加载。
 *
 * 数据说明：预览回执是**假数据**（取证页不连后端）—— 两边用**同一份**夹具，
 *   差异只来自代码版本。夹具里的护栏字段与真机后端回执**同形**
 *   （含 verificationCommands / writeScope，见 reports/live/2026-12-19-team-wizard-r4/）。
 */

import { installLayerTokens } from '/src/hud/theme/layer-tokens';
import { TeamWizardRequestError } from '/src/hud/components/team-wizard/team-wizard-port';

type Variant = 'before' | 'after';

const params = new URLSearchParams(globalThis.location.search);
const variant = (params.get('variant') === 'before' ? 'before' : 'after') as Variant;

installLayerTokens(document);

/** 假世界状态（两版同源；向导只读当前副本归属）。 */
const STATE = {
  units: [],
  missions: [],
  selection: { unitIds: [], previewUnitIds: [], revision: 0 },
  characters: [],
  notices: [],
  links: [],
  messages: [],
  tasks: [],
  activeInstanceId: 'wsp_alpha',
};

const member = (role: string, roleLabel: string, name: string) => ({
  role, roleLabel, name, agentKind: 'claude-code', skinId: 'skin-default', persona: `【${roleLabel}】按目标协作`,
});

/** 假建队写面（两版同源）。护栏字段与真机回执同形（含护栏合同三项）。 */
const wizardPort = {
  preview: async (goal: string, instanceId: string) => ({
    version: 1 as const,
    previewId: 'tprev_1_1755000000000',
    status: 'draft' as const,
    goal,
    template: 'orchestrator-workers',
    templateLabel: '你看着分工（编排者-工人）',
    instanceId,
    createdAt: 1755000000000,
    orchestrator: member('orchestrator', '编排者', '把登录页重做一遍编排者'),
    workers: [member('worker', '工人', '把登录页重做一遍工人一'), member('worker', '工人', '把登录页重做一遍工人二')],
    reviewer: member('worker', '工人', '把登录页重做一遍工人二'),
    guardrails: {
      verificationStopCondition: '真实验证作停止条件：验收命令全部 exit 0 才算完成，不得以任何成员自述完成代替真实验证。',
      maxReworkRounds: 0,
      timeoutMs: 600000,
      maxOutputEvents: 10000,
      wipLimit: 2,
      singleDriver: true,
      confirmedBy: 'ui-copilot',
      haltEndpoint: 'POST /api/tasks/:taskId/evaluation/halt',
      dispatchPolicy: '编排者按依赖动态派工与汇总；同一工人同时只领一件活',
      // —— 护栏合同（R4 新增）：验收命令 + 写范围 ——
      verificationCommands: [
        { name: 'typecheck', command: 'npm run typecheck' },
        { name: 'typecheck:app', command: 'npm run typecheck:app' },
        { name: 'typecheck:tests', command: 'npm run typecheck:tests' },
        { name: 'jest-arch', command: 'npx jest src/architecture --runInBand' },
      ],
      writeScope: {
        allowedPaths: [],
        forbiddenPaths: ['.github', 'package-lock.json', 'packages/task-engine/src', 'src/core/types.ts', 'docs/rubric'],
      },
    },
    plannedCommands: [
      { key: 'character.create#1', command: 'character.create', payload: { name: '把登录页重做一遍编排者' } },
      { key: 'character.create#2', command: 'character.create', payload: { name: '把登录页重做一遍工人一' } },
      { key: 'character.create#3', command: 'character.create', payload: { name: '把登录页重做一遍工人二' } },
      { key: 'mission.create', command: 'mission.create', payload: { title: '一句话建队 · 你看着分工（编排者-工人）' } },
    ],
  }),
  confirm: async (previewId: string) => ({
    previewId, instanceId: 'wsp_alpha', idempotencyKey: 'tw_1', status: 'succeeded' as const,
    steps: [], characterIds: [], missionId: null, failedKey: null, error: null,
  }),
  read: async (previewId: string) => {
    throw new TeamWizardRequestError('preview_not_found', '预览不存在或已过期', null, 404);
  },
};

const wizardModule = variant === 'before'
  ? await import('/reports/ui-ab/2026-12-19-team-wizard-r4/baseline/team-wizard.ts')
  : await import('/src/hud/components/team-wizard/team-wizard.ts');

const host = document.getElementById('wizard-host');
if (!host) throw new Error('取证页缺少 #wizard-host');

const handle = wizardModule.mountTeamWizard({
  port: wizardPort,
  subscribe: (handler: (state: unknown) => void) => {
    handler(STATE);
    return () => undefined;
  },
} as never, host);
handle.setOpen(true);

/** 走同一条交互路径：写一句人话 → 生成预览（预览零写）。 */
await new Promise((resolve) => setTimeout(resolve, 200));
const wizard = document.querySelector('strat-team-wizard');
const input = wizard?.shadowRoot?.querySelector('[data-role="team-wizard-goal"]') as HTMLInputElement | null;
if (input) {
  input.value = '把登录页重做一遍，你看着分工';
  input.dispatchEvent(new Event('input', { bubbles: true }));
}
await new Promise((resolve) => setTimeout(resolve, 150));
wizard?.shadowRoot?.querySelector('[data-action="team-wizard-preview"]')?.click();

// 等预览卡渲染出来再放行（取证脚本据此判断可以拍了）。
const deadline = Date.now() + 15000;
while (Date.now() < deadline) {
  if (document.querySelector('strat-team-wizard')?.shadowRoot?.querySelector('[data-role="team-wizard-preview"]')) break;
  await new Promise((resolve) => setTimeout(resolve, 100));
}

const title = document.getElementById('stage-title');
const note = document.getElementById('stage-note');
if (title) title.textContent = variant === 'before' ? 'A · 基线（HEAD）' : 'B · 候选（当前实现）';
if (note) {
  note.textContent = variant === 'before'
    ? '基线：护栏卡只到「一键停止」八项 —— 看不到验收命令，也看不到写范围（这份合同在预览里存在，但屏上没画出来）。'
    : '候选：护栏卡补上「验收命令 / 允许写范围 / 禁改路径」三行 —— 合同随队生成、落进世界态，屏上也要看得见。';
}

(globalThis as unknown as { __abReady?: boolean }).__abReady = true;
(globalThis as unknown as { __abVariant?: Variant }).__abVariant = variant;

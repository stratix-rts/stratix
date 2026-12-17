/**
 * 单元测试：一句话建队的**入口侧触发与展示**（M2 · G4 三入口收敛 · task_1797523673479_7）。
 *
 * 覆盖：触发判定（动词短语 + 模板信号）、确认词判定、回执文案（队形 / 护栏 / 失败口径）。
 *
 * why 没有「命令构造」用例了：G4 收敛后 HUD 侧**不再造** `character.create` ——
 *   队形与护栏的事实源在后端预览链（app/services/team-preview-service.ts），
 *   HUD 只留两件事：**触发**（这句话是不是在要求建队）与**展示**（把回执说成人话）。
 *   本文件守的就是这两件事；写面（预览 → 确认）的守卫在
 *   `team-entry-convergence.test.ts` 与 `src/app/__tests__/team-preview-guard.test.ts`。
 */

import {
  formatTeamBuildError,
  formatTeamConfirmSummary,
  formatTeamPreviewSummary,
  isTeamBuildConfirmPhrase,
  looksLikeTeamBuildRequest,
  looksLikeTeamRequest,
} from '../lib/team-builder';
import { TeamWizardRequestError } from '../components/team-wizard/team-wizard-port';
import type {
  TeamWizardConfirmResult,
  TeamWizardMember,
  TeamWizardPreview,
} from '../components/team-wizard/team-wizard-port';

function member(role: TeamWizardMember['role'], roleLabel: string, name: string): TeamWizardMember {
  return { role, roleLabel, name, agentKind: 'claude-code', skinId: 'fx-01', persona: '人设' };
}

/** 一张 3 人预览（编排者 / 工人 / 复核者），形状与后端回执逐字同形。 */
function previewFixture(): TeamWizardPreview {
  const orchestrator = member('orchestrator', '编排者', '编排者一号');
  const worker = member('worker', '工人', '工人一号');
  const reviewer = member('reviewer', '复核者', '复核者一号');
  return {
    version: 1,
    previewId: 'tprev_1_1700000000000',
    status: 'draft',
    goal: '把登录页重做一遍',
    template: 'orchestrator-workers',
    templateLabel: '你看着分工（编排者-工人）',
    instanceId: 'wsp_demo',
    createdAt: 1700000000000,
    orchestrator,
    workers: [worker],
    reviewer,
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
      { key: 'mission.create', command: 'mission.create', payload: { title: '一句话建队 · 你看着分工（编排者-工人）' } },
    ],
  };
}

describe('一句话建队 · 入口触发判定', () => {
  test('动词短语建队句 ⇒ 建队意图（既有口径不变）', () => {
    expect(looksLikeTeamRequest('帮我建一个三人开发队，负责前端')).toBe(true);
    expect(looksLikeTeamRequest('组建一个三人小队')).toBe(true);
    expect(looksLikeTeamRequest('帮我总结这个团队的需求')).toBe(false);
    expect(looksLikeTeamRequest('帮我重构总线')).toBe(false);
  });

  test('入口触发 = 动词短语 **或** 模板信号（模板说法也进得了建队链）', () => {
    // 模板信号那一支调的是后端**同一份**匹配器（不是 HUD 侧第二份词表）。
    expect(looksLikeTeamBuildRequest('帮我建一个三人开发队，负责前端')).toBe(true);
    expect(looksLikeTeamBuildRequest('按步骤来：先调研再实现')).toBe(true);
    expect(looksLikeTeamBuildRequest('做完自己改到通过为止')).toBe(true);
    // 普通提示词不吃：既不是建队动词，也没有模板信号。
    expect(looksLikeTeamBuildRequest('帮我重构总线')).toBe(false);
    expect(looksLikeTeamBuildRequest('今天天气怎么样')).toBe(false);
    expect(looksLikeTeamBuildRequest('   ')).toBe(false);
  });

  test('确认词白名单：只有明确的确认词算数（预览是合同，不猜）', () => {
    expect(isTeamBuildConfirmPhrase('确认建队')).toBe(true);
    expect(isTeamBuildConfirmPhrase('确认')).toBe(true);
    expect(isTeamBuildConfirmPhrase('执行')).toBe(true);
    expect(isTeamBuildConfirmPhrase('确认一下')).toBe(false);
    expect(isTeamBuildConfirmPhrase('那就开始吧')).toBe(false);
    expect(isTeamBuildConfirmPhrase('')).toBe(false);
  });
});

describe('一句话建队 · 入口展示文案', () => {
  test('预览摘要：人数 / 角色位 / 模板 / 护栏数值 / 预览编号 / 确认提示都在', () => {
    const text = formatTeamPreviewSummary(previewFixture());
    expect(text).toContain('3 人');
    expect(text).toContain('编排者·工人·复核者');
    expect(text).toContain('你看着分工（编排者-工人）');
    expect(text).toContain('超时 7200000ms');
    expect(text).toContain('在制品≤2');
    expect(text).toContain('tprev_1_1700000000000');
    expect(text).toContain('确认建队');
  });

  test('预览摘要：来源标注入回执就显示（用户指定人数 / 用户指定职责 vs 模板补位）', () => {
    const base = previewFixture();
    const withSource = {
      ...base,
      headcountSource: {
        origin: 'user-specified' as const,
        label: '用户指定人数' as const,
        requested: 3,
        basis: 'explicit' as const,
        applied: 3,
        templateDefault: 3,
        clamped: false,
        clampedFrom: null,
        note: '用户指定 3 人（模板默认 3 人）· 已按用户指定的人数成形',
      },
      orchestrator: {
        ...base.orchestrator,
        dutySource: { origin: 'template-default' as const, label: '模板默认' as const, duty: null, generic: true, note: '用户没点名这个位子的职责' },
      },
      workers: [{
        ...base.workers[0]!,
        dutySource: { origin: 'user-specified' as const, label: '用户指定职责' as const, duty: '前端', generic: false, note: '职责「前端」是用户点名的' },
      }],
      reviewer: {
        ...base.reviewer,
        dutySource: { origin: 'template-default' as const, label: '模板默认' as const, duty: null, generic: true, note: '用户没点名这个位子的职责' },
      },
    };
    const text = formatTeamPreviewSummary(withSource);
    expect(text).toContain('人数来源 用户指定人数');
    expect(text).toContain('用户指定 3 人');
    expect(text).toContain('职责 前端（用户指定）');
    expect(text).toContain('另有 2 位用户未点名');
  });

  test('确认回执：成功说人数与编组 id；失败如实说原因与已建档人数', () => {
    const ok = formatTeamConfirmSummary({
      previewId: 'tprev_1',
      instanceId: 'wsp_demo',
      idempotencyKey: 'idem-1',
      status: 'succeeded',
      steps: [],
      characterIds: ['char_a', 'char_b'],
      missionId: 'mission_1',
      failedKey: null,
      error: null,
    });
    expect(ok).toContain('已建队 2 人');
    expect(ok).toContain('mission_1');

    const failed = formatTeamConfirmSummary({
      previewId: 'tprev_1',
      instanceId: 'wsp_demo',
      idempotencyKey: 'idem-2',
      status: 'failed',
      steps: [],
      characterIds: ['char_a'],
      missionId: null,
      failedKey: 'character.create#2',
      error: '建档「工人一号」被 core 拒绝（duplicate-name）',
    });
    expect(failed).toContain('建队未完成');
    expect(failed).toContain('duplicate-name');
    expect(failed).toContain('已建档 1 个角色');
  });

  test('失败文案：后端给的 message / suggestion 原样透出（不重写、不吞错）', () => {
    const text = formatTeamBuildError(new TeamWizardRequestError(
      'no-template-match',
      '这句话里没认出建队方式 · 没把握就不硬猜，先不建队',
      '四类说法任选其一',
    ));
    expect(text).toContain('没建队');
    expect(text).toContain('没认出建队方式');
    expect(text).toContain('四类说法任选其一');

    // 未知异常也要说实话（不编原因）。
    expect(formatTeamBuildError(new Error('boom'))).toContain('boom');
    expect(formatTeamBuildError('字符串错')).toContain('原因未知');
  });
});

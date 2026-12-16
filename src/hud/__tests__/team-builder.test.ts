/**
 * 单元测试：一句话建队②（M2 · task_1797429771733_1）—— 建队意图 → 既有 core 命令。
 * 覆盖：命令构造（character.create）、CLI 种类选择、名字降级与重名规避。
 */

import { validateCharacterName } from '../../core/character/name';
import type { CharacterView, DetectedAgent, WorldState } from '../../core/types';
import { parseTeamRequest } from '../../app/services/team-request-parser';
import {
  buildTeamPlan,
  looksLikeTeamRequest,
  resolveTeamAgentKinds,
  resolveTeamMemberNames,
} from '../lib/team-builder';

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

function character(name: string): CharacterView {
  return { id: `c-${name}`, name, persona: '', level: 1, experience: 0, agentKind: 'claude-code' };
}

const CODEX: DetectedAgent = {
  kind: 'codex',
  tier: 'T1',
  installed: true,
  status: 'installed',
  version: '1.0.0',
  path: '/usr/bin/codex',
};

function request(sentence: string) {
  const parsed = parseTeamRequest(sentence);
  if (!parsed.ok) throw new Error(`解析应当成功：${sentence}（${parsed.code}）`);
  return parsed.request;
}

describe('一句话建队 · 建队编排', () => {
  test('解析结果 ⇒ N 条 character.create 命令（既有 core 命令，不是新命令）', () => {
    const plan = buildTeamPlan(request('帮我建一个三人开发队，负责前端'), makeState());
    expect(plan.commands).toHaveLength(3);
    for (const command of plan.commands) {
      expect(command.type).toBe('character.create');
    }
    expect(plan.members.map((m) => m.role)).toEqual(['前端', '成员', '成员']);
    // 人设里带着目标与职责（Agent 知道自己干什么）。
    expect(plan.members[0].persona).toContain('前端');
    expect(plan.members[0].persona).toContain('前端');
  });

  test('成员名合法（过 core 的名册命名规则），且互不重名', () => {
    const plan = buildTeamPlan(request('帮我建一个三人开发队，负责前端'), makeState());
    const names = plan.members.map((m) => m.name);
    for (const name of names) {
      expect(validateCharacterName(name).ok).toBe(true);
    }
    expect(new Set(names).size).toBe(names.length);
  });

  test('职责含占位词（「测试」）⇒ 显示名降级但职责标签仍是「测试」（如实说明）', () => {
    const plan = buildTeamPlan(request('帮我建一个三人测试队，负责测试'), makeState());
    const roles = plan.members.map((m) => m.role);
    expect(roles).toContain('测试');
    for (const member of plan.members) {
      expect(validateCharacterName(member.name).ok).toBe(true);
    }
    expect(plan.notes.length).toBeGreaterThan(0);
  });

  test('名册里已有同名成员 ⇒ 换名（core 会拒重名，事前躲开）', () => {
    const { names } = resolveTeamMemberNames(
      [{ role: '前端', generic: false }],
      ['前端一号'],
    );
    expect(names[0]).not.toBe('前端一号');
    expect(validateCharacterName(names[0]).ok).toBe(true);
  });

  test('agent 种类只认「探测到且确认已安装」的；没有就回落 claude-code 并如实说明', () => {
    expect(resolveTeamAgentKinds(makeState())).toEqual(['claude-code']);
    expect(resolveTeamAgentKinds(makeState({ detectedAgents: [CODEX] }))).toEqual(['codex']);
    // 探测到但没确认安装 ⇒ 不算可用（installed 才是客观存在）。
    expect(resolveTeamAgentKinds(makeState({
      detectedAgents: [{ ...CODEX, installed: false, status: 'not-installed' }],
    }))).toEqual(['claude-code']);
  });

  test('意图判定：认得建队句，不吃普通提示词', () => {
    expect(looksLikeTeamRequest('帮我建一个三人开发队，负责前端')).toBe(true);
    expect(looksLikeTeamRequest('组建一个三人小队')).toBe(true);
    expect(looksLikeTeamRequest('帮我总结这个团队的需求')).toBe(false);
    expect(looksLikeTeamRequest('帮我重构总线')).toBe(false);
  });
});

/**
 * 单元测试：一句话建队②（M2 · task_1797429771733_1）—— 一句话 → 建队意图的解析。
 * 覆盖：人数 / 职责 / 目标的解析口径，以及**解析不出来时的结构化拒绝**（不瞎建）。
 */

import {
  GENERIC_TEAM_ROLE,
  MAX_TEAM_MEMBERS,
  parseTeamRequest,
  TEAM_REQUEST_MAX_CODEPOINTS,
} from '../services/team-request-parser';

describe('一句话建队 · 解析', () => {
  test('「帮我建一个三人开发队，负责前端」⇒ 3 人 · 目标「前端」· 前端 1 位 + 通用 2 位', () => {
    const result = parseTeamRequest('帮我建一个三人开发队，负责前端');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.request.headcount).toBe(3);
    expect(result.request.goal).toBe('前端');
    expect(result.request.members[0]).toEqual({ role: '前端', generic: false });
    // 没点名职责的位如实标成通用成员（不假装是用户说的）。
    expect(result.request.members.slice(1)).toEqual([
      { role: GENERIC_TEAM_ROLE, generic: true },
      { role: GENERIC_TEAM_ROLE, generic: true },
    ]);
  });

  test('「帮我建一个两人开发队，负责前端和后端」⇒ 2 人 · 职责按出现顺序', () => {
    const result = parseTeamRequest('帮我建一个两人开发队，负责前端和后端');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.request.headcount).toBe(2);
    expect(result.request.goal).toBe('前端和后端');
    expect(result.request.members.map((m) => m.role)).toEqual(['前端', '后端']);
    expect(result.request.members.every((m) => m.generic === false)).toBe(true);
  });

  test('没有人数但认得出职责 ⇒ 按职责数反推人数（「建个前端和后端队」）', () => {
    const result = parseTeamRequest('建个前端和后端队');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.request.headcount).toBe(2);
    expect(result.request.members.map((m) => m.role)).toEqual(['前端', '后端']);
  });

  test('句子里提到项目 ⇒ 如实记成 projectHint（只提示，不代劳建项目）', () => {
    const result = parseTeamRequest('帮我建一个三人支付项目队，负责前端');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.request.projectHint).toBe('支付');
  });

  test('解析不出人数 ⇒ 结构化拒绝（不瞎建）', () => {
    const result = parseTeamRequest('帮我重构总线');
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe('no-headcount');
    expect(result.message).toContain('没看出要建几个人');
  });

  test('职责比人数多 ⇒ 报冲突（如实问一句，不硬凑）', () => {
    const result = parseTeamRequest('建个两人队，负责前端后端测试');
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe('role-headcount-conflict');
    expect(result.message).toContain('前端');
  });

  test('人数超上限 ⇒ 拒（并说清上限）', () => {
    const result = parseTeamRequest('帮我建一个二十人开发队，负责前端');
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe('too-many-members');
    expect(result.message).toContain(String(MAX_TEAM_MEMBERS));
  });

  test('空输入 / 超长输入 ⇒ 结构化拒绝', () => {
    const empty = parseTeamRequest('   ');
    expect(empty.ok).toBe(false);
    if (!empty.ok) expect(empty.code).toBe('empty-request');

    const tooLong = parseTeamRequest('三人'.repeat(TEAM_REQUEST_MAX_CODEPOINTS));
    expect(tooLong.ok).toBe(false);
    if (!tooLong.ok) expect(tooLong.code).toBe('request-too-long');
  });

  test('剥不出目标 ⇒ no-goal（如实说没看出要做什么）', () => {
    const result = parseTeamRequest('帮我建三人队');
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe('no-goal');
  });
});

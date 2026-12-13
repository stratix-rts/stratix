/**
 * 通道标签一致性（task_1797182028609_35 —— R2 续作 task_1797178257999_14 的墙超时 WIP b1a3f4ca）
 * —— 渲染侧单测：四态裁决纯函数 + 角色行不一致标注。
 *
 * 三钉里的两钉落在这里（第三钉「同源交叉验证」在
 * src/stratix-gateway/mcp/__tests__/registry-channel-label.test.ts）：
 *   a. 一致角色（标签 = 绑定）⇒ 裁决 consistent，行不带标注；
 *   b. 不一致角色（执矩事故形态：契约标签 codex / 运行态绑定 claude-code）⇒ 裁决 mismatch
 *      且暴露两边值，行内标注露出运行态绑定（行首的 kind 仍是契约标签 —— 两边值一行内都看得见）。
 *
 * 禁止事项：不改渲染口径 —— 这里只钉行为；裁决的唯一实现是
 * project-context.ts 的 describeChannelLabelConsistency（registry 与渲染共用，不许有第二份）。
 */

import { buildProjectContextBlock, describeChannelLabelConsistency } from '../services/project-context';

describe('describeChannelLabelConsistency —— 四态裁决（registry ↔ 角色行共用的唯一纯函数）', () => {
  it('钉 a：标签 = 绑定 ⇒ consistent，且暴露两边值', () => {
    expect(
      describeChannelLabelConsistency({ runtimeAgentKind: 'claude-code', declaredAgentKind: 'claude-code' })
    ).toEqual({ status: 'consistent', runtimeAgentKind: 'claude-code', declaredAgentKind: 'claude-code' });
  });

  it('钉 b：标签 ≠ 绑定 ⇒ mismatch，且暴露两边值（2026-12-12 执矩事故形态）', () => {
    // 事故形态：契约角色卡写 codex 通道，运行态实绑 claude-code ——
    // 派单按标签选通道、transport 按绑定跑，不符即撞熔断。裁决必须把两边都摆出来。
    expect(
      describeChannelLabelConsistency({ runtimeAgentKind: 'claude-code', declaredAgentKind: 'codex' })
    ).toEqual({ status: 'mismatch', runtimeAgentKind: 'claude-code', declaredAgentKind: 'codex' });
  });

  it('无运行态绑定 ⇒ unbound（没有通道可比；契约标签看得见就一并给出，不编造绑定）', () => {
    expect(
      describeChannelLabelConsistency({ runtimeAgentKind: null, declaredAgentKind: 'codex' })
    ).toEqual({ status: 'unbound', runtimeAgentKind: null, declaredAgentKind: 'codex' });
    expect(describeChannelLabelConsistency({ runtimeAgentKind: '', declaredAgentKind: '' }).status).toBe('unbound');
    // 两边都没给 ⇒ 仍是 unbound（declaredAgentKind 为 null，不冒充「看过标签」）。
    expect(describeChannelLabelConsistency({})).toEqual({
      status: 'unbound',
      runtimeAgentKind: null,
      declaredAgentKind: null,
    });
  });

  it('运行态有绑定但契约标签不可见 ⇒ undeclared（不拿默认值冒充「一致」）', () => {
    expect(describeChannelLabelConsistency({ runtimeAgentKind: 'codex' })).toEqual({
      status: 'undeclared',
      runtimeAgentKind: 'codex',
      declaredAgentKind: null,
    });
  });

  it('两边去空白后比较；大小写不折叠（折叠会掩盖真实分歧）', () => {
    expect(
      describeChannelLabelConsistency({ runtimeAgentKind: '  codex  ', declaredAgentKind: 'codex' }).status
    ).toBe('consistent');
    expect(
      describeChannelLabelConsistency({ runtimeAgentKind: 'codex', declaredAgentKind: 'Codex' }).status
    ).toBe('mismatch');
  });

  it('纯函数：同一输入两次调用结果一致', () => {
    const input = { runtimeAgentKind: 'claude-code', declaredAgentKind: 'codex' };
    expect(describeChannelLabelConsistency(input)).toEqual(describeChannelLabelConsistency(input));
  });
});

describe('角色行渲染 —— 通道标签一致性标注（只在宿主注入运行态绑定时生效）', () => {
  it('未注入运行态绑定 ⇒ 行与既有行为逐字一致（无标注 —— 可选注入的缺省语义）', () => {
    const block = buildProjectContextBlock({
      projectName: '雨林哨站',
      roles: [{ id: 'zhiju', name: '执矩', agentKind: 'codex' }],
    });
    expect(block).toContain('- 执矩（zhiju）· codex');
    expect(block).not.toContain('通道标签不一致');
  });

  it('钉 a（渲染）：标签 = 绑定 ⇒ 行不带标注', () => {
    const block = buildProjectContextBlock({
      projectName: '雨林哨站',
      roles: [{ id: 'shifeng', name: '试锋', agentKind: 'dsh', runtimeAgentKind: 'dsh' }],
    });
    expect(block).toContain('- 试锋（shifeng）· dsh');
    expect(block).not.toContain('通道标签不一致');
  });

  it('钉 b（渲染）：mismatch ⇒ 行内标注露出运行态绑定；行首仍显示契约标签（两边值一行内都看得见）', () => {
    const block = buildProjectContextBlock({
      projectName: '雨林哨站',
      roles: [{ id: 'zhiju', name: '执矩', agentKind: 'codex', runtimeAgentKind: 'claude-code' }],
    });
    expect(block).toContain(
      '- 执矩（zhiju）· codex【通道标签不一致：运行态绑定 claude-code —— 派单以运行态绑定为准】'
    );
  });

  it('unbound / undeclared ⇒ 不标注（只有 mismatch 才标注 —— 标注是分歧警报，不是状态清单）', () => {
    // undeclared：运行态有绑定、契约标签不可见（角色未挂契约角色）⇒ 没有可比的两边，不喊警报。
    const undeclared = buildProjectContextBlock({
      projectName: '雨林哨站',
      roles: [{ id: 'sanbing', name: '散兵', runtimeAgentKind: 'openclaw' }],
    });
    expect(undeclared).not.toContain('通道标签不一致');
    // unbound：注入的运行态绑定为空 ⇒ 与「未注入」同样不标注。
    const unbound = buildProjectContextBlock({
      projectName: '雨林哨站',
      roles: [{ id: 'zhiju', name: '执矩', agentKind: 'codex', runtimeAgentKind: null }],
    });
    expect(unbound).not.toContain('通道标签不一致');
    expect(unbound).toContain('- 执矩（zhiju）· codex');
  });

  it('consistent 且宿主注入了运行态绑定 ⇒ 与未注入逐字一致（注入本身不改变行形状）', () => {
    const withRuntime = buildProjectContextBlock({
      projectName: '雨林哨站',
      roles: [{ id: 'zhiju', name: '执矩', agentKind: 'codex', runtimeAgentKind: 'codex' }],
    });
    const withoutRuntime = buildProjectContextBlock({
      projectName: '雨林哨站',
      roles: [{ id: 'zhiju', name: '执矩', agentKind: 'codex' }],
    });
    expect(withRuntime).toBe(withoutRuntime);
  });
});

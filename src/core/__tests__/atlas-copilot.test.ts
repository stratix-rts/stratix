import type { ProjectInstanceView } from '../types';
import {
  planAtlasCopilot,
  type AtlasCopilotProjectContext,
} from '../project/atlas-copilot';

function project(
  id: string,
  name: string,
  patch: Partial<AtlasCopilotProjectContext> = {},
): AtlasCopilotProjectContext {
  const instance: ProjectInstanceView = {
    instanceId: `wsp_${id}`,
    projectId: `spx_${id}`,
    path: `/work/${id}`,
    title: name,
    lastOpenedAt: 0,
    pinned: false,
    archived: false,
    status: 'idle',
  };
  return {
    instance,
    projectName: name,
    description: '',
    active: false,
    activeTaskCount: 0,
    lastActivityAt: null,
    ...patch,
  };
}

describe('Atlas 全局副驾路由规划', () => {
  it('点名项目直接路由，指令原文逐字成为该项目的独立段', () => {
    const plan = planAtlasCopilot('让 Alpha 修复登录接口', [
      project('a', 'Alpha'),
      project('b', 'Beta'),
    ]);
    expect(plan).toMatchObject({
      kind: 'ready',
      segments: [{
        prompt: '让 Alpha 修复登录接口',
        target: { instanceId: 'wsp_a', projectName: 'Alpha' },
        routeReason: 'explicit',
        dependsOn: null,
      }],
    });
  });

  it('无项目名且证据不唯一时只给确认提案，不拿最近打开记录直派', () => {
    const plan = planAtlasCopilot('修一下那个问题', [
      project('a', 'Alpha', { instance: { ...project('a', 'Alpha').instance, lastOpenedAt: 999 } }),
      project('b', 'Beta'),
    ]);
    expect(plan.kind).toBe('confirmation-required');
    if (plan.kind !== 'confirmation-required') return;
    expect(plan.confirmation.question).toContain('对吗？');
    expect(plan.confirmation.candidates.map((candidate) => candidate.instanceId)).toEqual([
      'wsp_a', 'wsp_b',
    ]);
    expect(plan.confirmation.proposedSegments).toHaveLength(1);
  });

  it('项目描述提供唯一语义证据时可直接推断；同分仍确认', () => {
    const projects = [
      project('a', 'Alpha', { description: '支付服务与订单接口' }),
      project('b', 'Beta', { description: '像素页面与视觉设计' }),
    ];
    expect(planAtlasCopilot('请修复支付接口', projects)).toMatchObject({
      kind: 'ready',
      segments: [{ routeReason: 'description', target: { instanceId: 'wsp_a' } }],
    });
    expect(planAtlasCopilot('请整理项目工作', projects).kind).toBe('confirmation-required');
  });

  it('唯一近期活跃可以推断；多个活跃项目不能靠上一个活跃项目决胜', () => {
    const active = project('a', 'Alpha', { active: true, activeTaskCount: 1 });
    const idle = project('b', 'Beta');
    expect(planAtlasCopilot('汇报当前进展', [idle, active])).toMatchObject({
      kind: 'ready', segments: [{ routeReason: 'recent-activity', target: { instanceId: 'wsp_a' } }],
    });
    expect(planAtlasCopilot('汇报当前进展', [active, { ...idle, active: true }]).kind)
      .toBe('confirmation-required');
  });

  it('“继续上次”才使用唯一历史活动；普通模糊指令不使用陈旧历史直派', () => {
    const projects = [
      project('a', 'Alpha', { lastActivityAt: 100 }),
      project('b', 'Beta', { lastActivityAt: 200 }),
    ];
    expect(planAtlasCopilot('继续上次的修复', projects)).toMatchObject({
      kind: 'ready', segments: [{ routeReason: 'history', target: { instanceId: 'wsp_b' } }],
    });
    expect(planAtlasCopilot('做个修复', projects).kind).toBe('confirmation-required');
  });

  it('跨项目指令拆成多段并记录段序依赖，不把两段拼进同一上下文', () => {
    const plan = planAtlasCopilot('Alpha 修复接口，和 Beta 更新页面', [
      project('a', 'Alpha'),
      project('b', 'Beta'),
    ]);
    expect(plan).toMatchObject({
      kind: 'ready',
      segments: [
        { prompt: 'Alpha 修复接口', target: { instanceId: 'wsp_a' }, dependsOn: null },
        { prompt: 'Beta 更新页面', target: { instanceId: 'wsp_b' }, dependsOn: 0 },
      ],
    });
  });

  it('同名多副本不会静默选择一个 Instance；归档点名与 / 命令如实拒绝', () => {
    const clone = project('a2', 'Alpha');
    expect(planAtlasCopilot('Alpha 修接口', [project('a', 'Alpha'), clone]).kind)
      .toBe('confirmation-required');
    const archived = project('a', 'Alpha', {
      instance: { ...project('a', 'Alpha').instance, archived: true, status: 'archived' },
    });
    expect(planAtlasCopilot('Alpha 修接口', [archived])).toMatchObject({ kind: 'rejected' });
    expect(planAtlasCopilot('/help', [project('a', 'Alpha')])).toMatchObject({ kind: 'rejected' });
  });
});

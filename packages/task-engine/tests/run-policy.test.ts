/**
 * 单测：run-scoped tool policy / MCP grant 的推导与票台（core/task/run-policy.ts，
 * AGENT-COMPAT §8 P1-1 守卫）—— 纯函数 + 纯内存票台，不起 store、不碰总线、零 IO。
 *
 * 钉三态（任务验收点名）：
 *   ① 两份不同合同的 run **互不串** —— 并发登记，各自的 policy / grant 只反映自己的合同；
 *   ② 缓存目录**不继承**上一 run —— 同 taskId 重派（新合同）后旧面被新面替换；无合同不签发；
 *   ③ run 结束后 policy / grant **失效** —— endRun 后查询恒 null，拿不到旧面。
 */

import {
  MAX_RUN_POLICIES,
  RUN_MCP_GRANT_TOOL_UPPER_BOUND,
  createRunPolicyRegistry,
  deriveRunGrantTools,
  deriveRunToolPolicy,
  isRunEndingStatus,
  isRunPathAllowed,
} from '../src/run-policy';
import { matchesPathPrefix } from '../src/delivery-gates';
import type { TaskDeliveryContract } from '../src/types';

/** 一份最小合同（allowedPaths / verificationCommands 必填非空 —— 派单门已钉死的形状）。 */
function contract(patch: Partial<TaskDeliveryContract> = {}): TaskDeliveryContract {
  return {
    allowedPaths: ['src/app/services'],
    forbiddenPaths: [],
    verificationCommands: ['npm test -- src/app'],
    ...patch,
  };
}

/** 定格时钟：每张票按序 +1s，判定可预测。 */
function fixedClock() {
  let tick = 1_000_000;
  return { now: () => (tick += 1_000) };
}

// ============================================================================
// 纯推导：合同 → policy / grant 工具面
// ============================================================================

describe('deriveRunToolPolicy（合同 → policy 纯推导）', () => {
  it('policy 逐字段来自合同；数组是拷贝（改不动原合同）', () => {
    const source = contract({ forbiddenPaths: ['src/app/services/private'] });
    const policy = deriveRunToolPolicy(source, 'inst-a');
    expect(policy.allowedPaths).toEqual(['src/app/services']);
    expect(policy.forbiddenPaths).toEqual(['src/app/services/private']);
    expect(policy.verificationCommands).toEqual(['npm test -- src/app']);
    expect(policy.instanceId).toBe('inst-a');
    // 快照语义：推导产物与合同脱钩 —— 后续改合同数组不影响已推导的 policy。
    (source.allowedPaths as string[]).push('src/injected');
    expect(policy.allowedPaths).toEqual(['src/app/services']);
  });

  it('forbiddenPaths 显式空数组 = 空拒绝面（合同类型必填该键）', () => {
    const policy = deriveRunToolPolicy(contract({ allowedPaths: ['src/a'], forbiddenPaths: [], verificationCommands: ['make'] }));
    expect(policy.forbiddenPaths).toEqual([]);
    expect(policy.instanceId).toBeNull();
  });
});

describe('deriveRunGrantTools（grant 工具面推导）', () => {
  it('结局三件 + 心跳恒在；有验收命令 ⇒ 状态/事件两件放行', () => {
    const tools = deriveRunGrantTools(deriveRunToolPolicy(contract()));
    expect(tools).toContain('stratix_task_complete');
    expect(tools).toContain('stratix_task_fail');
    expect(tools).toContain('stratix_task_question');
    expect(tools).toContain('stratix_task_heartbeat');
    expect(tools).toContain('stratix_task_status');
    expect(tools).toContain('stratix_task_events');
  });

  it('零验收命令 ⇒ 状态/事件不放行（宁缺不兜底），但结局三件仍在（没有报结局通道任务收不了尾）', () => {
    const tools = deriveRunGrantTools(deriveRunToolPolicy(contract({ verificationCommands: [] })));
    expect(tools).not.toContain('stratix_task_status');
    expect(tools).not.toContain('stratix_task_events');
    expect(tools).toEqual(expect.arrayContaining(['stratix_task_complete', 'stratix_task_fail', 'stratix_task_question']));
  });

  it('grant 工具面 ⊆ worker 白名单上界（RUN_MCP_GRANT_TOOL_UPPER_BOUND 的语义锁）', () => {
    const tools = deriveRunGrantTools(deriveRunToolPolicy(contract()));
    for (const tool of tools) expect(RUN_MCP_GRANT_TOOL_UPPER_BOUND).toContain(tool);
  });
});

describe('isRunPathAllowed（与 G2 写范围审计同一把尺）', () => {
  const policy = deriveRunToolPolicy(
    contract({ allowedPaths: ['src/app/services', 'docs'], forbiddenPaths: ['docs/internal'] }),
  );

  it('白名单命中（精确 + 段前缀）⇒ 许', () => {
    expect(isRunPathAllowed(policy, 'src/app/services')).toBe(true);
    expect(isRunPathAllowed(policy, 'src/app/services/task-service.ts')).toBe(true);
    expect(isRunPathAllowed(policy, 'docs')).toBe(true);
    expect(isRunPathAllowed(policy, 'docs/plan.md')).toBe(true);
  });

  it('黑名单命中 ⇒ 拒（黑名单优先，即使也在白名单下）', () => {
    expect(isRunPathAllowed(policy, 'docs/internal')).toBe(false);
    expect(isRunPathAllowed(policy, 'docs/internal/secret.md')).toBe(false);
  });

  it('白名单外 ⇒ 拒；字符串包含但非段前缀 ⇒ 拒（不许 prefix-in-middle 误放）', () => {
    expect(isRunPathAllowed(policy, 'src/app')).toBe(false);
    expect(isRunPathAllowed(policy, 'src/app-services/evil.ts')).toBe(false);
  });

  it('尺子一致性：isRunPathAllowed 的命中判定与 matchesPathPrefix 逐条同源', () => {
    const candidate = 'src/app/services/sub/file.ts';
    expect(isRunPathAllowed(policy, candidate)).toBe(matchesPathPrefix(candidate, 'src/app/services'));
  });
});

// ============================================================================
// 票台三态守卫（任务验收点名）
// ============================================================================

describe('票台三态守卫（AGENT-COMPAT §8 P1-1）', () => {
  it('① 并发两个 run（合同不同）互不串：各自 policy/grant 只反映自己的合同', () => {
    const clock = fixedClock();
    const registry = createRunPolicyRegistry({ now: clock.now, randomToken: () => 'tok' });
    const policyA = deriveRunToolPolicy(
      contract({ allowedPaths: ['src/a'], verificationCommands: ['npm test -- a'] }),
      'inst-a',
    );
    const policyB = deriveRunToolPolicy(
      contract({ allowedPaths: ['src/b'], verificationCommands: ['npm test -- b'] }),
      'inst-b',
    );
    registry.beginRun({ taskId: 'task-a', policy: policyA });
    registry.beginRun({ taskId: 'task-b', policy: policyB });

    // 各自查各自的：A 看不到 B 的路径面，反之亦然。
    const grantA = registry.resolveRunGrant('task-a');
    const grantB = registry.resolveRunGrant('task-b');
    expect(grantA).not.toBeNull();
    expect(grantB).not.toBeNull();
    expect(grantA!.instanceId).toBe('inst-a');
    expect(grantB!.instanceId).toBe('inst-b');
    expect(registry.resolveRunPolicy('task-a')!.allowedPaths).toEqual(['src/a']);
    expect(registry.resolveRunPolicy('task-b')!.allowedPaths).toEqual(['src/b']);
    expect(registry.isPathAllowed('task-a', 'src/b/file.ts')).toBe(false);
    expect(registry.isPathAllowed('task-b', 'src/b/file.ts')).toBe(true);
    // 登记 B 不改变 A 的票（不覆盖）。
    expect(registry.resolveRunGrant('task-a')).toEqual(grantA);
    expect(registry.size()).toBe(2);
  });

  it('② 缓存目录不继承：同 taskId 重派换新合同 ⇒ 旧面被新面整体替换；无合同不签发', () => {
    const clock = fixedClock();
    const tokens = ['tok-1', 'tok-2'];
    const registry = createRunPolicyRegistry({
      now: clock.now,
      randomToken: () => tokens.shift() ?? 'tok-n',
    });
    registry.beginRun({ taskId: 'task-r', policy: deriveRunToolPolicy(contract(), 'inst-old') });
    const firstGrant = registry.resolveRunGrant('task-r');
    expect(firstGrant!.instanceId).toBe('inst-old');

    // 重派（返修重开）：新合同 ⇒ 新面。旧 instance / 旧路径面 / 旧令牌必须全部消失。
    registry.beginRun({
      taskId: 'task-r',
      policy: deriveRunToolPolicy(
        contract({ allowedPaths: ['src/new-scope'], verificationCommands: [] }),
        'inst-new',
      ),
    });
    const secondGrant = registry.resolveRunGrant('task-r');
    expect(secondGrant!.instanceId).toBe('inst-new');
    expect(secondGrant!.grantToken).not.toBe(firstGrant!.grantToken);
    expect(registry.resolveRunPolicy('task-r')!.allowedPaths).toEqual(['src/new-scope']);
    expect(registry.isPathAllowed('task-r', 'src/app/services/x.ts')).toBe(false);
    // 新合同零验收命令 ⇒ 状态/事件面收回（重派不继承旧 grant 的工具面）。
    expect(secondGrant!.tools).not.toContain('stratix_task_status');

    // 另一个 taskId 从未签发过 ⇒ 查询恒 null（没有「全局默认面」可继承）。
    expect(registry.resolveRunPolicy('task-never')).toBeNull();
    expect(registry.resolveRunGrant('task-never')).toBeNull();
    expect(registry.isPathAllowed('task-never', 'src/a/x.ts')).toBe(false);
  });

  it('③ run 结束即失效：endRun 后 policy/grant 查询恒 null、路径判定恒拒', () => {
    const clock = fixedClock();
    const registry = createRunPolicyRegistry({ now: clock.now, randomToken: () => 'tok' });
    registry.beginRun({ taskId: 'task-e', policy: deriveRunToolPolicy(contract(), 'inst-e') });
    expect(registry.resolveRunPolicy('task-e')).not.toBeNull();

    expect(registry.endRun('task-e')).toBe(true);
    expect(registry.resolveRunPolicy('task-e')).toBeNull();
    expect(registry.resolveRunGrant('task-e')).toBeNull();
    expect(registry.isPathAllowed('task-e', 'src/app/services/x.ts')).toBe(false);
    // 重复 endRun 不再算一次（幂等）。
    expect(registry.endRun('task-e')).toBe(false);
    // sweep 把终态记录回收干净（缓存目录不继承 —— 票台不留旧面残骸）。
    expect(registry.size()).toBe(1);
    expect(registry.sweep()).toBe(1);
    expect(registry.size()).toBe(0);
  });

  it('未终态的 run 不被 sweep 回收（sweep 只收终态残骸）', () => {
    const clock = fixedClock();
    const registry = createRunPolicyRegistry({ now: clock.now, randomToken: () => 'tok' });
    registry.beginRun({ taskId: 'task-live', policy: deriveRunToolPolicy(contract()) });
    registry.beginRun({ taskId: 'task-dead', policy: deriveRunToolPolicy(contract()) });
    registry.endRun('task-dead');
    expect(registry.sweep()).toBe(1);
    expect(registry.resolveRunPolicy('task-live')).not.toBeNull();
    expect(registry.resolveRunPolicy('task-dead')).toBeNull();
  });

  it('在册上限有界：超出 MAX_RUN_POLICIES 从最旧的丢起（票台不无界增长）', () => {
    const registry = createRunPolicyRegistry({ now: () => 0, randomToken: () => 'tok' });
    for (let i = 0; i < MAX_RUN_POLICIES + 1; i += 1) {
      registry.beginRun({ taskId: `task-${i}`, policy: deriveRunToolPolicy(contract()) });
    }
    expect(registry.size()).toBe(MAX_RUN_POLICIES);
    // 最旧的（task-0）被挤掉；最新的还在。
    expect(registry.resolveRunPolicy('task-0')).toBeNull();
    expect(registry.resolveRunPolicy(`task-${MAX_RUN_POLICIES}`)).not.toBeNull();
  });
});

describe('isRunEndingStatus（终态 → run 结束）', () => {
  it('三终态为真；在办相位为假（与 task-engine 的 TERMINAL_STATUSES 同一词表）', () => {
    expect(isRunEndingStatus('completed')).toBe(true);
    expect(isRunEndingStatus('failed')).toBe(true);
    expect(isRunEndingStatus('cancelled')).toBe(true);
    expect(isRunEndingStatus('running')).toBe(false);
    expect(isRunEndingStatus('queued')).toBe(false);
    expect(isRunEndingStatus('awaiting_approval')).toBe(false);
  });
});

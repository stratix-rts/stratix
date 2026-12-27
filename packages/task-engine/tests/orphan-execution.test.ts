/**
 * 用例：**执行体在场判据 + 孤儿收尾语义 + 编组级联判据**（@since task_1797792082052_2）。
 *
 * 钉的三件事（与派单合同一一对应）：
 *   ① worker 进程死亡 ⇒ 判「执行体没了」⇒ 可按孤儿收尾（不再是永 running）；
 *   ② 无现场 cancel ⇒ 收尾口径成立（幂等、落既有 failed、不新增相位）；
 *   ③ mission_cancel 级联 ⇒ 名下挂载任务逐条判孤儿，活的 / 判不了的照样挡着。
 *
 * 判据本体在 `@stratix-rts/task-engine` 的 `orphan-execution.ts`；本文件只测判据本身。
 */
import {
  ORPHAN_EXECUTION_FAILURE_CODE,
  ORPHAN_EXECUTION_FAILURE_PREFIX,
  classifyExecutionSite,
  claimLeaseStateOf,
  isOrphanSettlementEligible,
  orphanExecutionFailureText,
  planMissionCancelCascade,
  taskFailureCode,
  type ExecutionSiteFacts,
  type TaskStatus,
} from '@stratix-rts/task-engine';

function facts(patch: Partial<ExecutionSiteFacts> = {}): ExecutionSiteFacts {
  return {
    status: 'running',
    inProcessSite: null,
    claimState: 'none',
    sessionState: 'missing',
    ...patch,
  };
}

describe('执行体在场判据（classifyExecutionSite）', () => {
  it('本进程有执行现场 ⇒ alive（铁证：这一轮就在这儿跑着）', () => {
    expect(classifyExecutionSite(facts({ inProcessSite: true }))).toBe('alive');
  });

  it('拉取式认领的租约还活着 ⇒ alive（外部 worker 名下有活儿，本进程没现场不等于它死了）', () => {
    expect(classifyExecutionSite(facts({ inProcessSite: false, claimState: 'live' }))).toBe('alive');
  });

  it('本进程明确没有执行现场 ⇒ gone（派单式任务的执行处只有本进程 ⇒ 现场没了就是没了）', () => {
    expect(classifyExecutionSite(facts({ inProcessSite: false }))).toBe('gone');
  });

  it('租约已过期 ⇒ gone（外部 worker 心跳断了）', () => {
    expect(classifyExecutionSite(facts({ inProcessSite: null, claimState: 'expired' }))).toBe('gone');
  });

  it('task_run 会话已收尾而任务还写着 running ⇒ gone（会话收尾是那一轮结束的坐实证据）', () => {
    expect(classifyExecutionSite(facts({ sessionState: 'closed' }))).toBe('gone');
    expect(classifyExecutionSite(facts({ sessionState: 'interrupted' }))).toBe('gone');
  });

  it('判不了 ⇒ unknown（绝不猜成死：宁可漏收，不可误杀正在跑的活儿）', () => {
    expect(classifyExecutionSite(facts())).toBe('unknown');
    expect(classifyExecutionSite(facts({ sessionState: 'active' }))).toBe('unknown');
  });

  it('非 running 相位一律 unknown（不适用：排队 / 待批准 / 终态都不谈执行体）', () => {
    for (const status of ['queued', 'awaiting_approval', 'completed', 'failed', 'cancelled'] as TaskStatus[]) {
      expect(classifyExecutionSite(facts({ status, inProcessSite: false }))).toBe('unknown');
    }
  });
});

describe('孤儿收尾判据（isOrphanSettlementEligible）', () => {
  it('running + 执行体没了 ⇒ 可收尾', () => {
    expect(isOrphanSettlementEligible(facts({ inProcessSite: false }))).toBe(true);
  });

  it('running + 执行体还在 ⇒ 不可收尾', () => {
    expect(isOrphanSettlementEligible(facts({ inProcessSite: true }))).toBe(false);
    expect(isOrphanSettlementEligible(facts({ inProcessSite: null, claimState: 'live' }))).toBe(false);
  });

  it('非 running ⇒ 不可收尾（不越权动排队 / 待批准 / 终态）', () => {
    expect(isOrphanSettlementEligible(facts({ status: 'queued', inProcessSite: false }))).toBe(false);
    expect(isOrphanSettlementEligible(facts({ status: 'awaiting_approval', inProcessSite: false }))).toBe(false);
    expect(isOrphanSettlementEligible(facts({ status: 'failed', inProcessSite: false }))).toBe(false);
  });

  it('失败文案带契约前缀 ⇒ taskFailureCode 反推出 execution_body_lost', () => {
    const output = orphanExecutionFailureText('worker 进程死亡（pid 无存活）');
    expect(output.startsWith(`${ORPHAN_EXECUTION_FAILURE_PREFIX}：`)).toBe(true);
    expect(taskFailureCode({ status: 'failed', output })).toBe(ORPHAN_EXECUTION_FAILURE_CODE);
  });

  it('契约前缀不与既有前缀互扰（执行超时 / 空闲超时 判据不受影响）', () => {
    expect(taskFailureCode({ status: 'failed', output: '执行超时：墙钟到点' })).toBe('timeout');
    expect(taskFailureCode({ status: 'failed', output: '空闲超时：没产出' })).toBe('idle_timeout');
  });
});

describe('认领租约状态（claimLeaseStateOf）', () => {
  it('非拉取式任务 ⇒ none', () => {
    expect(claimLeaseStateOf({ source: 'push' }, 1000)).toBe('none');
  });

  it('拉取式任务没认领 ⇒ none', () => {
    expect(claimLeaseStateOf({ source: 'pull' }, 1000)).toBe('none');
  });

  it('租约未到期 ⇒ live；到期 / 已标过期 ⇒ expired', () => {
    expect(claimLeaseStateOf({ source: 'pull', claim: { workerId: 'w', epoch: 1, claimedAt: 0, leaseUntil: 2000 } }, 1000)).toBe('live');
    expect(claimLeaseStateOf({ source: 'pull', claim: { workerId: 'w', epoch: 1, claimedAt: 0, leaseUntil: 500 } }, 1000)).toBe('expired');
    expect(claimLeaseStateOf({
      source: 'pull',
      claim: { workerId: 'w', epoch: 2, claimedAt: 0, leaseUntil: 500, expiredAt: 900 },
    }, 1000)).toBe('expired');
  });
});

describe('编组级联判据（planMissionCancelCascade）', () => {
  const mounted = [
    { id: 't_dead', status: 'running' as TaskStatus },
    { id: 't_alive', status: 'running' as TaskStatus },
    { id: 't_unknown', status: 'running' as TaskStatus },
    { id: 't_done', status: 'completed' as TaskStatus },
  ];

  it('孤儿进 orphan 桶，活的与判不了的进 blocking 桶（判不了也挡着，不连坐）', () => {
    const plan = planMissionCancelCascade({
      mountedTasks: mounted,
      factsOf: (id) => {
        if (id === 't_dead') return facts({ inProcessSite: false });
        if (id === 't_alive') return facts({ inProcessSite: true });
        return null;
      },
    });
    expect(plan.orphanTaskIds).toEqual(['t_dead']);
    expect(plan.blockingTaskIds).toEqual(['t_alive', 't_unknown']);
    expect(plan.canCancel).toBe(false);
  });

  it('终态挂载任务不进任何桶（历史不改写）', () => {
    const plan = planMissionCancelCascade({
      mountedTasks: [{ id: 't_done', status: 'completed' }],
      factsOf: () => facts({ inProcessSite: false }),
    });
    expect(plan.orphanTaskIds).toEqual([]);
    expect(plan.blockingTaskIds).toEqual([]);
    expect(plan.canCancel).toBe(true);
  });

  it('全是孤儿 ⇒ 收尾完就能撤编组', () => {
    const plan = planMissionCancelCascade({
      mountedTasks: [{ id: 't_dead', status: 'running' }],
      factsOf: () => facts({ inProcessSite: false }),
    });
    expect(plan.orphanTaskIds).toEqual(['t_dead']);
    expect(plan.canCancel).toBe(true);
  });
});

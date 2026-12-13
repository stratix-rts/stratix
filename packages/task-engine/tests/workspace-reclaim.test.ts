import {
  decideWorkspaceReclaim,
  isTerminalReclaimStatus,
  type WorkspaceReclaimFacts,
} from '../src/workspace-reclaim';

function facts(patch: Partial<WorkspaceReclaimFacts> = {}): WorkspaceReclaimFacts {
  return {
    taskStatus: 'completed',
    retainExplicit: false,
    envelopeRead: true,
    retentionExpired: false,
    activeLease: false,
    workspaceExists: true,
    branchExists: true,
    branchMerged: false,
    branchInUse: false,
    ...patch,
  };
}

describe('终态工作区回收判据', () => {
  it('终态 + 信封已读 + 未合并 ⇒ 只删工作区，分支留着', () => {
    expect(decideWorkspaceReclaim(facts())).toEqual({
      action: 'reclaim_workspace',
      deleteBranch: false,
      reason: 'branch_not_merged',
      detail: '分支未合并进 base ⇒ 只删工作区，分支保留',
    });
  });

  it('终态 + 信封已读 + 已合并 ⇒ 连分支一起删', () => {
    expect(decideWorkspaceReclaim(facts({ branchMerged: true }))).toEqual({
      action: 'reclaim_workspace_and_branch',
      deleteBranch: true,
      reason: 'branch_merged',
    });
  });

  it('合并但分支被别的活工作区占着 ⇒ 不删分支，只删工作区', () => {
    expect(decideWorkspaceReclaim(facts({ branchMerged: true, branchInUse: true }))).toMatchObject({
      action: 'reclaim_workspace',
      deleteBranch: false,
    });
  });

  it('合并判不出来（null）⇒ 保守按未合并处理，不删分支', () => {
    expect(decideWorkspaceReclaim(facts({ branchMerged: null }))).toMatchObject({
      action: 'reclaim_workspace',
      deleteBranch: false,
    });
  });

  it('显式 retain ⇒ 永不被回收', () => {
    expect(decideWorkspaceReclaim(facts({ retainExplicit: true }))).toMatchObject({
      action: 'skip',
      reason: 'retain_requested',
    });
  });

  it('在途租约 ⇒ 跳过', () => {
    expect(decideWorkspaceReclaim(facts({ activeLease: true }))).toMatchObject({
      action: 'skip',
      reason: 'active_lease',
    });
  });

  it('非终态 ⇒ 跳过（不凭登记处的 outcome 猜）', () => {
    for (const status of ['running', 'queued', 'awaiting_approval']) {
      expect(decideWorkspaceReclaim(facts({ taskStatus: status }))).toMatchObject({
        action: 'skip',
        reason: 'task_not_terminal',
        detail: status,
      });
    }
  });

  it('任务查不到 ⇒ 跳过', () => {
    expect(decideWorkspaceReclaim(facts({ taskStatus: null }))).toMatchObject({
      action: 'skip',
      reason: 'task_not_found',
    });
    expect(decideWorkspaceReclaim(facts({ taskStatus: undefined }))).toMatchObject({
      action: 'skip',
      reason: 'task_not_found',
    });
  });

  it('信封未读且未超保留期 ⇒ 跳过（不提前清掉还没人验收的现场）', () => {
    expect(decideWorkspaceReclaim(facts({ envelopeRead: false }))).toMatchObject({
      action: 'skip',
      reason: 'envelope_not_read',
    });
  });

  it('信封未读但已超保留期 ⇒ 照样回收', () => {
    expect(decideWorkspaceReclaim(facts({ envelopeRead: false, retentionExpired: true }))).toMatchObject({
      action: 'reclaim_workspace',
    });
  });

  it('工作区不在但分支已合并 ⇒ 只删分支', () => {
    expect(decideWorkspaceReclaim(facts({ workspaceExists: false, branchMerged: true }))).toEqual({
      action: 'delete_branch',
      deleteBranch: true,
      reason: 'branch_merged',
    });
  });

  it('工作区不在、分支未合并 ⇒ 跳过并说明为什么保留分支', () => {
    expect(decideWorkspaceReclaim(facts({ workspaceExists: false }))).toMatchObject({
      action: 'skip',
      reason: 'branch_not_merged',
    });
  });

  it('工作区与分支都不在 ⇒ 已经回收过，跳过', () => {
    expect(decideWorkspaceReclaim(facts({ workspaceExists: false, branchExists: false }))).toMatchObject({
      action: 'skip',
      reason: 'already_reclaimed',
    });
  });

  it('目录形状不合规 ⇒ 跳过（不许删根外目录）', () => {
    expect(decideWorkspaceReclaim(facts({ workspaceUnsafe: true }))).toMatchObject({
      action: 'skip',
      reason: 'unsafe_directory',
    });
  });

  it('终态口径只认 completed / failed / cancelled', () => {
    expect(isTerminalReclaimStatus('completed')).toBe(true);
    expect(isTerminalReclaimStatus('failed')).toBe(true);
    expect(isTerminalReclaimStatus('cancelled')).toBe(true);
    expect(isTerminalReclaimStatus('running')).toBe(false);
    expect(isTerminalReclaimStatus(null)).toBe(false);
    expect(isTerminalReclaimStatus(undefined)).toBe(false);
  });
});

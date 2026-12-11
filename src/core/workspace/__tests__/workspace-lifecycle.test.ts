/** SAC W2 交付四：工作区四态迁移全矩阵（合法 / 非法）。 */

import {
  transitionWorkspace,
  WORKSPACE_TRANSITIONS,
  type WorkspaceRecord,
  type WorkspaceState,
} from '../workspace-lifecycle';

function record(state: WorkspaceState, overrides: Partial<WorkspaceRecord> = {}): WorkspaceRecord {
  return {
    taskId: 'task_w2',
    path: '/data/task-workspaces/task_w2/worktree',
    branch: 'stratix/task_w2',
    baseCommit: 'base1234abcdef',
    state,
    updatedAt: 1_700_000_000_000,
    ...overrides,
  };
}

const ALL_STATES: readonly WorkspaceState[] = ['active', 'archived', 'restored', 'destroyed'];

describe('workspace-lifecycle 迁移矩阵', () => {
  it('合同点名的五条合法迁移都放行，且返回新记录（不改入参、updatedAt 刷新）', () => {
    const legal: readonly [WorkspaceState, WorkspaceState][] = [
      ['active', 'archived'],
      ['archived', 'restored'],
      ['restored', 'archived'],
      ['archived', 'destroyed'],
      ['active', 'destroyed'],
    ];
    for (const [from, to] of legal) {
      const before = Date.now();
      const input = record(from);
      const next = transitionWorkspace(input, to);
      expect(next).not.toBeNull();
      expect(next?.state).toBe(to);
      // 其余字段原样带过去（迁移不改身份 / 路径 / 分支 / 基点）。
      expect(next?.taskId).toBe(input.taskId);
      expect(next?.path).toBe(input.path);
      expect(next?.branch).toBe(input.branch);
      expect(next?.baseCommit).toBe(input.baseCommit);
      // 不变式：入参不被改写；updatedAt 刷成当前时刻（≥ 打点前，不是旧值）。
      expect(input.state).toBe(from);
      expect(next!.updatedAt).toBeGreaterThanOrEqual(before);
    }
  });

  it('其余全部 4×4 - 5 = 11 种组合返回 null（含自迁移与 destroyed 出口）', () => {
    const legal = new Set<string>([
      'active>archived',
      'archived>restored',
      'restored>archived',
      'archived>destroyed',
      'active>destroyed',
    ]);
    let illegalChecked = 0;
    for (const from of ALL_STATES) {
      for (const to of ALL_STATES) {
        if (legal.has(`${from}>${to}`)) continue;
        const input = record(from);
        expect(transitionWorkspace(input, to)).toBeNull();
        // 非法迁移不得顺手改写入参记录。
        expect(input.state).toBe(from);
        illegalChecked += 1;
      }
    }
    expect(illegalChecked).toBe(11);
  });

  it('迁移表本身与合同逐字一致（每个态的去向集合）', () => {
    expect(WORKSPACE_TRANSITIONS.active).toEqual(['archived', 'destroyed']);
    expect(WORKSPACE_TRANSITIONS.archived).toEqual(['restored', 'destroyed']);
    expect(WORKSPACE_TRANSITIONS.restored).toEqual(['archived']);
    expect(WORKSPACE_TRANSITIONS.destroyed).toEqual([]);
    // 每个合法去向都在矩阵表里（合计恰好 5 条）。
    const total = ALL_STATES.reduce((sum, state) => sum + WORKSPACE_TRANSITIONS[state].length, 0);
    expect(total).toBe(5);
  });

  it('合法迁移可成环走完整返修链：active→archived→restored→archived→destroyed', () => {
    let rec = record('active');
    for (const to of ['archived', 'restored', 'archived', 'destroyed'] as const) {
      const next = transitionWorkspace(rec, to);
      expect(next).not.toBeNull();
      rec = next!;
    }
    expect(rec.state).toBe('destroyed');
  });
});

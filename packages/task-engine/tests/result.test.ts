import {
  EMPTY_TASK_RESULT_CHANGES,
  taskFailureCode,
  taskVerificationCounts,
  type TaskResultEnvelope,
} from '@stratix/task-engine';

describe('task result envelope', () => {
  it('keeps the complete envelope field shape', () => {
    const envelope: TaskResultEnvelope<{ readonly reviewed: boolean }> = {
      taskId: 'task_1', characterId: 'character_1', instanceId: 'wsp_a', driver: 'test',
      status: 'completed', failureCode: null, workspace: null,
      changes: EMPTY_TASK_RESULT_CHANGES,
      verification: { command: 'npm test', exitCode: 0, passed: 1, failed: 0, skipped: null, logPath: null },
      writeScope: null, g2: null,
      artifacts: { reportPath: null, rescueDir: null, diffPath: null, sessionLogPath: null },
      dependsOn: [], blockedBy: null, segments: [], evaluation: { reviewed: true },
    };
    expect(envelope).toMatchObject({ taskId: 'task_1', evaluation: { reviewed: true } });
    expect(EMPTY_TASK_RESULT_CHANGES).toEqual({ files: [], untracked: [] });
  });

  it('extracts and sums existing pytest and generic counts without a Jest summary line', () => {
    expect(taskVerificationCounts('2 passed, 1 failed, 1 skipped\n1 passed, 2 pending'))
      .toEqual({ passed: 3, failed: 1, skipped: 3 });
    expect(taskVerificationCounts('3 passed in 0.2s')).toEqual({ passed: 3, failed: null, skipped: null });
    expect(taskVerificationCounts('completed without test evidence'))
      .toEqual({ passed: null, failed: null, skipped: null });
  });

  it('treats the Jest Tests: summary line as the only source of test-case counts', () => {
    // 真实事故形状（task_1796468548348_9 的 G2 日志）：套件数不得混进用例数。
    const log = [
      'Test Suites: 59 passed, 59 total',
      'Tests:       833 passed, 833 total',
      'Snapshots:   0 total',
      'Time:        32.401 s, estimated 60 s',
      'Ran all test suites.',
    ].join('\n');
    const counts = taskVerificationCounts(log);
    expect(counts).toEqual({ passed: 833, failed: null, skipped: null });
    expect(counts.passed).toBe(833);
    expect(counts.passed).not.toBe(892);
  });

  it('projects failed/skipped Jest summaries from the same Tests: line', () => {
    expect(taskVerificationCounts([
      'Test Suites: 1 failed, 58 passed, 1 skipped, 60 total',
      'Tests:       2 failed, 3 skipped, 828 passed, 833 total',
    ].join('\n'))).toEqual({ passed: 828, failed: 2, skipped: 3 });
  });

  it('keeps the pending mapping on the Jest summary line', () => {
    expect(taskVerificationCounts('Tests:       2 pending, 831 passed, 833 total'))
      .toEqual({ passed: 831, failed: null, skipped: 2 });
  });

  it('prefers the last Jest Tests: summary when a log holds several runs', () => {
    expect(taskVerificationCounts('Tests: 10 passed, 10 total\nTests: 833 passed, 3 skipped, 836 total'))
      .toEqual({ passed: 833, failed: null, skipped: 3 });
  });

  it('does not add other occurrences in the log to the Jest summary counts', () => {
    expect(taskVerificationCounts('Tests: 2 passed, 1 failed, 1 skipped\n1 passed, 2 pending'))
      .toEqual({ passed: 2, failed: 1, skipped: 1 });
  });

  it('falls back to generic counting when no Jest summary line carries counts', () => {
    expect(taskVerificationCounts('Tests:\n4 passed')).toEqual({ passed: 4, failed: null, skipped: null });
  });

  it('does not coerce unsafe numeric matches into test counts', () => {
    expect(taskVerificationCounts('9007199254740992 passed').passed).toBeNull();
  });

  it('keeps failure code and non-failure semantics stable', () => {
    expect(taskFailureCode({ status: 'failed', output: '写范围越界：src/no.ts' }))
      .toBe('write_scope_violation');
    expect(taskFailureCode({ status: 'failed', output: '交付验证失败：exit=1' }))
      .toBe('verification_failed');
    expect(taskFailureCode({ status: 'failed', output: '计划被驳回' })).toBe('rejected');
    expect(taskFailureCode({ status: 'failed', output: 'other' })).toBe('task_failed');
    expect(taskFailureCode({ status: 'cancelled', output: '' })).toBe('cancelled');
    expect(taskFailureCode({ status: 'completed', output: 'done' })).toBeNull();
  });

  // task_1797093090600_11 · S1：开机对账的中断原因要有自己的失败分类码。
  it('maps the reconcile interrupt prefix to restart_interrupted and keeps the aborted pin', () => {
    // 对账落账时写进 output 的中断原因（前缀即判据）。
    expect(taskFailureCode({ status: 'failed', output: '重启中断：服务重启导致执行中断' }))
      .toBe('restart_interrupted');
    // 现场保存把现场位置追加在末尾 ⇒ 头部前缀仍在 ⇒ 分类码不变（append 不破坏判定）。
    expect(taskFailureCode({
      status: 'failed',
      output: '重启中断：服务重启导致执行中断\n工作区 /wsp/x 有 2 处未提交改动，现场已保存到 /data/x',
    })).toBe('restart_interrupted');
    // 人工停止的既有口径不动 ⇒ 仍是 aborted（防回归钉子）。
    expect(taskFailureCode({
      status: 'failed',
      output: '已中断：任务已被受控停止（调用被取消，已终止进程）',
    })).toBe('aborted');
    // 顺序无歧义：两个前缀互不为前缀、匹配锚定串首 ⇒ 表内次序不影响判定。
    expect(taskFailureCode({ status: 'failed', output: '重启中断：x' })).toBe('restart_interrupted');
    expect(taskFailureCode({ status: 'failed', output: '已中断：x' })).toBe('aborted');
  });
});

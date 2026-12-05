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

  it('extracts and sums existing Jest and pytest counts', () => {
    expect(taskVerificationCounts('Tests: 2 passed, 1 failed, 1 skipped\n1 passed, 2 pending'))
      .toEqual({ passed: 3, failed: 1, skipped: 3 });
    expect(taskVerificationCounts('3 passed in 0.2s')).toEqual({ passed: 3, failed: null, skipped: null });
    expect(taskVerificationCounts('completed without test evidence'))
      .toEqual({ passed: null, failed: null, skipped: null });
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
});

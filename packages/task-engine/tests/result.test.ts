import {
  EMPTY_TASK_RESULT_CHANGES,
  SPAWN_FAILED_FAILURE_CODE,
  taskFailureCode,
  taskResultTiming,
  taskVerificationCounts,
  TURN_ENDED_WITHOUT_DELIVERY_FAILURE_CODE,
  TURN_ENDED_WITHOUT_DELIVERY_FAILURE_PREFIX,
  normalizeTaskLinkUrl,
  taskResultPrUrl,
  WALL_CLOCK_TIMEOUT_FAILURE_CODE,
  WALL_CLOCK_TIMEOUT_FAILURE_PREFIX,
  WORKSPACE_UNAVAILABLE_FAILURE_CODE,
  ZERO_CHANGE_FAILURE_CODE,
  type TaskResultEnvelope,
} from '@stratix-rts/task-engine';

describe('task result envelope', () => {
  it('keeps the complete envelope field shape', () => {
    const envelope: TaskResultEnvelope<{ readonly reviewed: boolean }> = {
      taskId: 'task_1', characterId: 'character_1', instanceId: 'wsp_a', driver: 'test',
      status: 'completed', failureCode: null, changedFileCount: 0, allowEmptyDelivery: false,
      timing: { queuedAt: 100, startedAt: 200, completedAt: 300, durationMs: 100 }, workspace: null,
      changes: EMPTY_TASK_RESULT_CHANGES,
      verification: { command: 'npm test', exitCode: 0, passed: 1, failed: 0, skipped: null, logPath: null },
      writeScope: null, g2: null,
      artifacts: { reportPath: null, rescueDir: null, diffPath: null, sessionLogPath: null },
      dependsOn: [], blockedBy: null, segments: [], evaluation: { reviewed: true },
    };
    expect(envelope).toMatchObject({ taskId: 'task_1', evaluation: { reviewed: true } });
    expect(EMPTY_TASK_RESULT_CHANGES).toEqual({ files: [], untracked: [] });
  });

  // task_1798285067365_129 · 演示 M1-C：信封补可选 links（含 pr）——向后兼容是硬要求。
  //   R1（task_1798282455259_120）在同方向留了 28 行回归（其工作区未及交付），按本仓现状重写吸收。
  it('keeps the legacy envelope (no links) field-for-field compatible', () => {
    // 旧形态信封（无 links 键）：解析结果与现状逐字段一致 —— links 不出现、其余字段原样。
    const legacy = {
      taskId: 'task_legacy', characterId: 'character_1', instanceId: 'wsp_a', driver: 'test',
      status: 'completed' as const, failureCode: null, changedFileCount: 1,
      workspace: null, changes: EMPTY_TASK_RESULT_CHANGES,
      verification: { command: null, exitCode: null, passed: null, failed: null, skipped: null, logPath: null },
      artifacts: { reportPath: null, rescueDir: null, diffPath: null, sessionLogPath: null },
      dependsOn: [], blockedBy: null, segments: [],
    };
    const envelope: TaskResultEnvelope = { ...legacy };
    // 键缺席 = 键缺席：序列化面不新增键（投影兼容钉）。
    expect(Object.keys(envelope)).not.toContain('links');
    expect(envelope).toEqual(legacy);
    // 读口：旧信封 → null（不回落分支号、不编造）。
    expect(taskResultPrUrl(envelope)).toBeNull();
    // 显式 null 同样合法（手工信封夹具的形状）→ null。
    expect(taskResultPrUrl({ ...legacy, links: null })).toBeNull();
    // links 对象在但没挂 pr → null；pr 空串 / 纯空白按没有处理 → null。
    expect(taskResultPrUrl({ ...legacy, links: {} })).toBeNull();
    expect(taskResultPrUrl({ ...legacy, links: { pr: '' } })).toBeNull();
    expect(taskResultPrUrl({ ...legacy, links: { pr: '   ' } })).toBeNull();
    // 挂上了 → trim 后原样透传（入口已保证合法 http(s)，读口不二次改写）。
    expect(taskResultPrUrl({ ...legacy, links: { pr: 'https://github.com/stratix-rts/stratix/pull/233' } }))
      .toBe('https://github.com/stratix-rts/stratix/pull/233');
    expect(taskResultPrUrl({ ...legacy, links: { pr: '  http://example.com/pr/1  ' } }))
      .toBe('http://example.com/pr/1');
  });

  // stratix_task_attach_link 的入口判据（与工具同一份纯函数）：非 http(s) 与空串拒收。
  it('rejects non-http(s) and empty link URLs at the entry predicate', () => {
    expect(normalizeTaskLinkUrl('https://github.com/stratix-rts/stratix/pull/233'))
      .toBe('https://github.com/stratix-rts/stratix/pull/233');
    expect(normalizeTaskLinkUrl('http://localhost:3000/pr/1')).toBe('http://localhost:3000/pr/1');
    expect(normalizeTaskLinkUrl('  https://example.com/a  ')).toBe('https://example.com/a');
    expect(normalizeTaskLinkUrl('')).toBeNull();
    expect(normalizeTaskLinkUrl('   ')).toBeNull();
    expect(normalizeTaskLinkUrl('ftp://example.com/file')).toBeNull();
    expect(normalizeTaskLinkUrl('file:///etc/passwd')).toBeNull();
    expect(normalizeTaskLinkUrl('javascript:alert(1)')).toBeNull();
    expect(normalizeTaskLinkUrl('不是 URL')).toBeNull();
  });

  it('projects duration from task timestamps and ignores worker-reported times', () => {
    const record = {
      createdAt: 100,
      startedAt: 200,
      endedAt: 350,
      output: 'worker 自述 16:10–16:30，durationMs=999999',
    };
    expect(taskResultTiming(record, 1000)).toEqual({
      queuedAt: 100,
      startedAt: 200,
      completedAt: 350,
      durationMs: 150,
    });
  });

  it('keeps available timing fields when startedAt is missing', () => {
    expect(taskResultTiming({ createdAt: 100, startedAt: null, endedAt: 350 }, 1000)).toEqual({
      queuedAt: 100,
      startedAt: null,
      completedAt: 350,
      durationMs: null,
    });
  });

  it.each([
    ['queuedAt', { createdAt: 1001, startedAt: 200, endedAt: 300 }, {
      queuedAt: null, startedAt: 200, completedAt: 300, durationMs: 100,
    }],
    ['startedAt', { createdAt: 100, startedAt: 1001, endedAt: 300 }, {
      queuedAt: 100, startedAt: null, completedAt: 300, durationMs: null,
    }],
    ['completedAt', { createdAt: 100, startedAt: 200, endedAt: 1001 }, {
      queuedAt: 100, startedAt: 200, completedAt: null, durationMs: null,
    }],
  ])('rejects future %s instead of inventing a duration', (_field, record, expected) => {
    expect(taskResultTiming(record, 1000)).toEqual(expected);
  });

  it('returns an explicit unknown duration for reversed timestamps', () => {
    expect(taskResultTiming({ createdAt: 100, startedAt: 300, endedAt: 200 }, 1000)).toEqual({
      queuedAt: 100,
      startedAt: 300,
      completedAt: 200,
      durationMs: null,
    });
    expect(taskResultTiming({ createdAt: 100, startedAt: 200, endedAt: 200 }, 1000).durationMs).toBe(0);
  });

  it('rejects malformed and negative timestamps without manufacturing values', () => {
    expect(taskResultTiming({ createdAt: -1, startedAt: Number.NaN, endedAt: 1.5 }, 1000)).toEqual({
      queuedAt: null,
      startedAt: null,
      completedAt: null,
      durationMs: null,
    });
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

  it('maps turn-ended delivery to its task-level code without changing verification_failed', () => {
    expect(TURN_ENDED_WITHOUT_DELIVERY_FAILURE_CODE).toBe('turn_ended_without_delivery');
    expect(TURN_ENDED_WITHOUT_DELIVERY_FAILURE_PREFIX).toBe('回合提前结束');
    expect(taskFailureCode({
      status: 'failed',
      output: '回合提前结束：worker 无提交无报告，CLI 正常回执\n交付验证失败：exit=1\n任务工作区已保留',
    })).toBe('turn_ended_without_delivery');
    expect(taskFailureCode({ status: 'failed', output: '交付验证失败：exit=1' }))
      .toBe('verification_failed');
  });

  it('keeps the turn-ended prefix order-safe against every other prefix', () => {
    const otherPrefixes = [
      '零改动交付', '写范围越界', '交付验证失败', '交付证据不完整', '空闲超时', '输出预算耗尽',
      'CLI 拉起失败', '隔离工作区创建失败', '执行超时', 'CLI 异常退出', 'CLI 报错',
      'CLI 触发上游限流', '重启中断', '已中断', '墙钟超时',
    ];
    for (const prefix of otherPrefixes) {
      expect(TURN_ENDED_WITHOUT_DELIVERY_FAILURE_PREFIX.startsWith(prefix)).toBe(false);
      expect(prefix.startsWith(TURN_ENDED_WITHOUT_DELIVERY_FAILURE_PREFIX)).toBe(false);
    }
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

  // task_1797096446632_29：工作区创建失败（基础设施相位）要有自己的失败分类码。
  it('maps zero-change delivery to zero_change, including appended artifact notices', () => {
    expect(taskFailureCode({
      status: 'failed',
      output: '零改动交付：相对基线没有非空合并 diff\n任务工作区已保留',
    })).toBe('zero_change');
    expect(ZERO_CHANGE_FAILURE_CODE).toBe('zero_change');
  });

  it('maps the spawn failure prefix to spawn_failed (task_1797691693486_44)', () => {
    // app 侧写入失败 output 时用的人话前缀（前缀即判据）：CLI 压根没起来。
    expect(taskFailureCode({
      status: 'failed',
      output: 'CLI 拉起失败：车道起不来：npx: command not found',
    })).toBe('spawn_failed');
    // 尾部追加现场信息不破坏判定（与既有两款同款纪律）。
    expect(taskFailureCode({
      status: 'failed',
      output: 'CLI 拉起失败：native-preflight 拦下：better-sqlite3 ABI 失配\n任务工作区未创建',
    })).toBe('spawn_failed');
    // 常量与表里的码逐字一致（别处引的是常量，不是另一份字面量）。
    expect(SPAWN_FAILED_FAILURE_CODE).toBe('spawn_failed');
  });

  it('maps the workspace creation prefix to workspace_unavailable', () => {
    // app 侧写入失败 output 时用的人话前缀（前缀即判据）。
    expect(taskFailureCode({
      status: 'failed',
      output: '隔离工作区创建失败：fatal: a branch named \'stratix/task_x\' already exists',
    })).toBe('workspace_unavailable');
    // 尾部追加现场信息不破坏判定（与 restart_interrupted 同款纪律）。
    expect(taskFailureCode({
      status: 'failed',
      output: '隔离工作区创建失败：工作区/分支已被并行任务 task_y 占用：stratix/task_x',
    })).toBe('workspace_unavailable');
    // 常量与表里的码逐字一致（别处引的是常量，不是另一份字面量）。
    expect(WORKSPACE_UNAVAILABLE_FAILURE_CODE).toBe('workspace_unavailable');
  });

  it('keeps the workspace prefix order-safe against every other prefix', () => {
    // 判据锚定在串首且带「：」⇒ 两个前缀要同时命中，必须互为前缀（其中一个是另一个的前缀）。
    // 这里逐条钉住：新前缀与既有前缀**互不为前缀** ⇒ 表内次序不影响判定。
    const otherPrefixes = [
      '写范围越界',
      '交付验证失败',
      '交付证据不完整',
      '空闲超时',
      '输出预算耗尽',
      'CLI 拉起失败',
      '执行超时',
      'CLI 异常退出',
      'CLI 报错',
      '重启中断',
      '已中断',
      '墙钟超时',
    ];
    const workspace = '隔离工作区创建失败';
    for (const prefix of otherPrefixes) {
      expect(workspace.startsWith(prefix)).toBe(false);
      expect(prefix.startsWith(workspace)).toBe(false);
      // 顺序无关的实证：既有前缀仍判各自的码。
      expect(taskFailureCode({ status: 'failed', output: `${prefix}：x` })).not.toBe('workspace_unavailable');
    }
    // 新前缀也不该被别的前缀抢走（表内次序无关）。
    expect(taskFailureCode({ status: 'failed', output: '隔离工作区创建失败：x' }))
      .toBe('workspace_unavailable');
    // 没带前缀的普通失败仍是泛化码（不放宽既有口径）。
    expect(taskFailureCode({ status: 'failed', output: '工作区创建失败但没带前缀' })).toBe('task_failed');
  });

  // task_1797796927240_3 · 三态细分：合同墙钟到点有自己的失败分类码（前缀 ⇒ 码）。
  it('maps the wall-clock budget prefix to wall_clock_timeout and keeps the legacy timeout pin', () => {
    expect(WALL_CLOCK_TIMEOUT_FAILURE_PREFIX).toBe('墙钟超时');
    expect(WALL_CLOCK_TIMEOUT_FAILURE_CODE).toBe('wall_clock_timeout');
    expect(taskFailureCode({ status: 'failed', output: '墙钟超时：合同 3600s，实际存活 3600s' }))
      .toBe('wall_clock_timeout');
    // 既有「执行超时」前缀照旧判 timeout（运行码面收窄为「CLI 上游调用超时」的落点，不放宽）。
    expect(taskFailureCode({ status: 'failed', output: '执行超时：超过任务时限' })).toBe('timeout');
  });

  it.each([
    ['结构化限流', 'CLI 触发上游限流：上游限流（429），请稍后重试'],
    ['stderr 配额行', 'CLI 触发上游限流：上游配额已耗尽\n上游原文：429 已达到 Token Plan 用量上限'],
    ['熔断快速失败', 'CLI 触发上游限流：限流熔断冷却中，本次未启动 CLI'],
  ])('maps the %s failure prefix to rate_limited', (_source, output) => {
    expect(taskFailureCode({ status: 'failed', output })).toBe('rate_limited');
  });
});

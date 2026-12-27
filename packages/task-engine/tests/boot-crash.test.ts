import {
  BOOT_CRASH_FAILURE_CODE,
  BOOT_CRASH_FAILURE_PREFIX,
  BOOT_CRASH_MAX_RETRIES,
  bootCrashStepText,
  decideBootCrashRetry,
  isBootCrashFailure,
  taskFailureCode,
} from '@stratix-rts/task-engine';

/** 造一条 crash_exit 死因链（形状对齐 runtime 的 formatDeathSourceChain 产物）。 */
const crashChain = (extra: Record<string, unknown> = {}): string =>
  JSON.stringify({
    exit: 1,
    cat: 'crash_exit',
    at: 1797981097760,
    paths: {},
    timers: 'idle=0;wall=0;call=0;reason=none',
    ...extra,
  });

describe('启动期崩溃判据（isBootCrashFailure）', () => {
  it('命中：nonzero_exit + 首个输出事件前 + cat=crash_exit + 无信号', () => {
    expect(
      isBootCrashFailure({
        code: 'nonzero_exit',
        deathChain: crashChain(),
        producedOutputEvent: false,
      }),
    ).toBe(true);
  });

  it('不命中：已经产出过输出事件（失败发生在运行期，不是启动期）', () => {
    expect(
      isBootCrashFailure({
        code: 'nonzero_exit',
        deathChain: crashChain(),
        producedOutputEvent: true,
      }),
    ).toBe(false);
  });

  it('不命中：错误码不是 nonzero_exit（timeout / aborted / idle_timeout 等都不算）', () => {
    for (const code of ['timeout', 'aborted', 'idle_timeout', 'rate_limited', 'cli_error', 'spawn_failed']) {
      expect(
        isBootCrashFailure({ code, deathChain: crashChain(), producedOutputEvent: false }),
      ).toBe(false);
    }
  });

  it('不命中：死因链 cat=spawn_failed（压根没起来 —— spawn_failed 既有码的档，不烧 boot 预算）', () => {
    expect(
      isBootCrashFailure({
        code: 'nonzero_exit',
        deathChain: crashChain({ cat: 'spawn_failed' }),
        producedOutputEvent: false,
      }),
    ).toBe(false);
  });

  it('不命中：死因链 cat=quota_death（限流死 —— 走既有退避环）', () => {
    expect(
      isBootCrashFailure({
        code: 'nonzero_exit',
        deathChain: crashChain({ cat: 'quota_death' }),
        producedOutputEvent: false,
      }),
    ).toBe(false);
  });

  it('不命中：死因链带信号证据（exit=137/sig=9 或 name=SIGKILL —— 外部强杀不是自己崩）', () => {
    expect(
      isBootCrashFailure({
        code: 'nonzero_exit',
        deathChain: crashChain({ sig: 9 }),
        producedOutputEvent: false,
      }),
    ).toBe(false);
    expect(
      isBootCrashFailure({
        code: 'nonzero_exit',
        deathChain: crashChain({ name: 'SIGKILL' }),
        producedOutputEvent: false,
      }),
    ).toBe(false);
  });

  it('不命中：失败原因人话带限流证据（429 / 限流 / rate_limit —— 结构化缺失时的兜底防线）', () => {
    for (const message of ['上游限流（429）', 'rate_limit hit', '触发上游限流']) {
      expect(
        isBootCrashFailure({ code: 'nonzero_exit', producedOutputEvent: false, message }),
      ).toBe(false);
    }
  });

  it('兜底：链缺失 / 链被截断成非法 JSON ⇒ 仍算（启动期失败宽兜底；限流已被人话防线挡住）', () => {
    expect(isBootCrashFailure({ code: 'nonzero_exit', producedOutputEvent: false })).toBe(true);
    expect(
      isBootCrashFailure({
        code: 'nonzero_exit',
        deathChain: '{"exit":1,"cat":"cra', // 截断的非法 JSON
        producedOutputEvent: false,
      }),
    ).toBe(true);
  });

  it('不命中：cat 是未知类别值（证据说不清就不算 —— 不凭空宽兜底到已知档之外）', () => {
    expect(
      isBootCrashFailure({
        code: 'nonzero_exit',
        deathChain: crashChain({ cat: 'sigterm_kill' }),
        producedOutputEvent: false,
      }),
    ).toBe(false);
  });
});

describe('防风暴决策（decideBootCrashRetry，合计 ≤ 2）', () => {
  it('第 0 次 ⇒ 同车道重试', () => {
    expect(decideBootCrashRetry({ attemptsUsed: 0, rerouted: false, candidates: ['r2'] })).toEqual({
      kind: 'retry',
    });
  });

  it('同车道重试烧掉（attemptsUsed=1）⇒ 按候选序改道第一个空闲角色', () => {
    expect(decideBootCrashRetry({ attemptsUsed: 1, rerouted: false, candidates: ['r2', 'r3'] })).toEqual({
      kind: 'reroute',
      characterId: 'r2',
    });
  });

  it('候选空 ⇒ exhausted（无处可改，如实失败）', () => {
    expect(decideBootCrashRetry({ attemptsUsed: 1, rerouted: false, candidates: [] })).toEqual({
      kind: 'exhausted',
    });
  });

  it('改道也已烧掉（attemptsUsed=2）⇒ exhausted（防风暴上限）', () => {
    expect(decideBootCrashRetry({ attemptsUsed: 2, rerouted: true, candidates: ['r3'] })).toEqual({
      kind: 'exhausted',
    });
  });

  it('已改道再崩 ⇒ exhausted（改道只许一次的硬边界）', () => {
    expect(decideBootCrashRetry({ attemptsUsed: 1, rerouted: true, candidates: ['r3'] })).toEqual({
      kind: 'exhausted',
    });
  });

  it('上限常量钉死为 2（同车道 1 + 改道 1；防风暴合同）', () => {
    expect(BOOT_CRASH_MAX_RETRIES).toBe(2);
  });
});

describe('失败码与前缀表（boot_crash 走既有前缀判据管线，无新管线）', () => {
  it('前缀常量 ⇒ taskFailureCode 反推出 boot_crash 码', () => {
    expect(
      taskFailureCode({ status: 'failed', output: `${BOOT_CRASH_FAILURE_PREFIX}：……` }),
    ).toBe(BOOT_CRASH_FAILURE_CODE);
    expect(BOOT_CRASH_FAILURE_CODE).toBe('boot_crash');
  });

  it('与既有 spawn_failed / nonzero_exit 前缀互不误判（人话对照清晰）', () => {
    expect(
      taskFailureCode({ status: 'failed', output: 'CLI 拉起失败：xxx' }),
    ).toBe('spawn_failed');
    expect(
      taskFailureCode({ status: 'failed', output: 'CLI 异常退出：xxx' }),
    ).toBe('nonzero_exit');
  });
});

describe('留痕文案单源（bootCrashStepText）', () => {
  it('同车道重试：label = 启动崩溃重试', () => {
    expect(bootCrashStepText({ attempt: 1, kind: 'claude' })).toBe(
      '启动崩溃重试（第 1 次）：车道 claude 启动期崩溃，同车道重拉',
    );
  });

  it('改道：label = 启动崩溃改道，带目标角色', () => {
    expect(bootCrashStepText({ attempt: 2, kind: 'claude', rerouteTargetId: 'char_b' })).toBe(
      '启动崩溃改道（第 2 次）：车道 claude 启动期崩溃，按派单策略序改道角色 char_b',
    );
  });
});

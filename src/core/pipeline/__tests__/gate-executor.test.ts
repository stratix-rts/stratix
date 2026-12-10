/** SAC C07：门禁执行编排 —— 顺序逐条、失败不提前退出、超时记录、得分与失败摘要。 */

import {
  GATE_LOG_TAIL_CODE_POINTS,
  type GateSpec,
} from '../gate-table';
import {
  gateFailureSummary,
  gateLogTail,
  gateRecordPassed,
  gateRunPassed,
  gateScore,
  runGates,
  type GateCommandResult,
  type GateCommandRunner,
  type GateRunRecord,
} from '../gate-executor';

function okResult(overrides: Partial<GateCommandResult>): GateCommandResult {
  return { exit: 0, timedOut: false, output: '', ...overrides };
}

function record(overrides: Partial<GateRunRecord> & { name?: string }): GateRunRecord {
  return {
    name: 'g',
    command: 'true',
    required: true,
    weight: 1,
    exit: 0,
    timedOut: false,
    durationMs: 1,
    logTail: '',
    ...overrides,
  };
}

/** 假 runner：按命令文本查表给结果；没查到的回成功。 */
function fakeRunner(
  table: Readonly<Record<string, Partial<GateCommandResult>>>,
  calls?: string[],
): GateCommandRunner {
  return async (request) => {
    calls?.push(request.command);
    const hit = table[request.command];
    return okResult(hit ?? {});
  };
}

describe('gateLogTail', () => {
  it('短输出原样；长输出按码点取尾部，不切坏代理对', () => {
    expect(gateLogTail('abc')).toBe('abc');
    const long = 'x'.repeat(GATE_LOG_TAIL_CODE_POINTS + 100);
    const tail = gateLogTail(long);
    expect(Array.from(tail)).toHaveLength(GATE_LOG_TAIL_CODE_POINTS);
    expect(long.endsWith(tail)).toBe(true);
    // 代理对：预算内的尾部由完整码点组成（emoji 一个码点 = 2 UTF-16 单元）。
    const emojis = '😀'.repeat(50);
    const emojiTail = gateLogTail(`${'y'.repeat(100)}${emojis}`, 10);
    expect(Array.from(emojiTail)).toHaveLength(10);
    expect(emojiTail).toBe(emojis.slice(-20));
  });

  it('预算 ≤ 0 回空串', () => {
    expect(gateLogTail('abc', 0)).toBe('');
  });
});

describe('gateRecordPassed / gateRunPassed / gateScore', () => {
  it('exit 0 且没超时才算过；null 退出码（信号杀死）不算', () => {
    expect(gateRecordPassed(record({}))).toBe(true);
    expect(gateRecordPassed(record({ exit: 1 }))).toBe(false);
    expect(gateRecordPassed(record({ exit: null }))).toBe(false);
    expect(gateRecordPassed(record({ timedOut: true }))).toBe(false);
  });

  it('passed = required 全过；非 required 失败不挡放行但扣分', () => {
    const gates = [
      record({ name: 'a', required: true, weight: 0.5 }),
      record({ name: 'b', required: false, exit: 1, weight: 0.5 }),
    ];
    expect(gateRunPassed(gates)).toBe(true);
    expect(gateScore(gates)).toBeCloseTo(0.5);
    expect(gateRunPassed([
      record({ name: 'a', required: true, weight: 0.25 }),
      record({ name: 'b', required: true, exit: 1, weight: 0.75 }),
    ])).toBe(false);
  });

  it('得分 = 过了的权重和 / 总权重和；空表按 1', () => {
    expect(gateScore([])).toBe(1);
    expect(gateScore([
      record({ name: 'a', weight: 0.3 }),
      record({ name: 'b', weight: 0.1 }),
    ])).toBeCloseTo(1);
    expect(gateScore([
      record({ name: 'a', exit: 1, weight: 0.3 }),
      record({ name: 'b', weight: 0.1 }),
    ])).toBeCloseTo(0.25);
  });
});

describe('runGates', () => {
  it('按清单顺序逐条跑，全部拿到结果与时长', async () => {
    const calls: string[] = [];
    const gates: GateSpec[] = [
      { name: 'one', command: 'echo 1', required: true },
      { name: 'two', command: 'echo 2', required: false, weight: 0.25 },
    ];
    let tick = 0;
    const summary = await runGates({
      gates,
      cwd: '/tmp',
      run: fakeRunner({}, calls),
      now: () => (tick += 5),
    });
    expect(calls).toStrictEqual(['echo 1', 'echo 2']);
    expect(summary.gates.map((gate) => gate.name)).toStrictEqual(['one', 'two']);
    expect(summary.passed).toBe(true);
    expect(summary.score).toBe(1);
    expect(summary.gates[0].durationMs).toBe(5);
    expect(summary.gates[1].weight).toBe(0.25);
  });

  it('required 失败不提前退出：后面的门禁照跑，passed=false', async () => {
    const calls: string[] = [];
    const gates: GateSpec[] = [
      { name: 'a', command: 'fail-hard', required: true },
      { name: 'b', command: 'still-runs', required: true },
    ];
    const summary = await runGates({
      gates,
      cwd: '/tmp',
      run: fakeRunner({ 'fail-hard': { exit: 2, output: 'ERR line\nmore' } }, calls),
    });
    expect(calls).toStrictEqual(['fail-hard', 'still-runs']);
    expect(summary.passed).toBe(false);
    expect(summary.gates[0].exit).toBe(2);
    expect(summary.gates[0].logTail).toBe('ERR line\nmore');
    expect(summary.gates[1].exit).toBe(0);
  });

  it('超时被 kill（exit null + timedOut）按失败记', async () => {
    const gates: GateSpec[] = [{ name: 'hang', command: 'sleep 30', required: true, timeoutMs: 120_000 }];
    const summary = await runGates({
      gates,
      cwd: '/tmp',
      run: fakeRunner({ 'sleep 30': { exit: null, timedOut: true, output: 'killed' } }),
    });
    expect(summary.passed).toBe(false);
    expect(summary.gates[0].timedOut).toBe(true);
    expect(summary.gates[0].exit).toBeNull();
  });

  it('执行端口抛错按该条失败记（exit null + 原因进 logTail），整轮不崩', async () => {
    const gates: GateSpec[] = [
      { name: 'boom', command: 'throwing', required: true },
      { name: 'after', command: 'fine', required: true },
    ];
    const runner: GateCommandRunner = async (request) => {
      if (request.command === 'throwing') throw new Error('spawn 炸了');
      return okResult({});
    };
    const summary = await runGates({ gates, cwd: '/tmp', run: runner });
    expect(summary.passed).toBe(false);
    expect(summary.gates[0].exit).toBeNull();
    expect(summary.gates[0].timedOut).toBe(false);
    expect(summary.gates[0].logTail).toContain('spawn 炸了');
    expect(summary.gates[1].exit).toBe(0);
  });

  it('环境变量原样交给执行端口', async () => {
    const seen: Array<Record<string, string> | undefined> = [];
    const runner: GateCommandRunner = async (request) => {
      seen.push(request.env);
      return okResult({});
    };
    await runGates({
      gates: [{ name: 'a', command: 'true', required: true }],
      cwd: '/tmp',
      run: runner,
      env: { SAC_BASE_COMMIT: 'abc123' },
    });
    expect(seen[0]).toStrictEqual({ SAC_BASE_COMMIT: 'abc123' });
  });
});

describe('gateFailureSummary', () => {
  it('required 失败列名字 + logTail 首行；全过回空串', () => {
    const gates = [
      record({ name: 'ok' }),
      record({ name: 'lint', exit: 1, logTail: 'error: unexpected token\n  at src/a.ts:1' }),
      record({ name: 'warn', required: false, exit: 3, logTail: 'warning only' }),
    ];
    expect(gateFailureSummary(gates)).toBe('lint：error: unexpected token');
    expect(gateFailureSummary([record({ name: 'ok' })])).toBe('');
  });

  it('logTail 为空的失败门禁给退出码兜底；超时说明被 kill', () => {
    expect(gateFailureSummary([record({ name: 'a', exit: 7, logTail: '' })])).toBe('a（exit=7）');
    expect(gateFailureSummary([record({ name: 'b', exit: null, timedOut: true, logTail: '' })])).toBe(
      'b（exit=null，超时被 kill）'
    );
  });
});

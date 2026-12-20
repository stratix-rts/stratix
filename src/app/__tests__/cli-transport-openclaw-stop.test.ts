/**
 * 单测：终止后**收掉网关侧 agent run**（mission_openclaw_stop_after_terminate，task_1796765158931_4）。
 *
 * 背景（2026-12-09 真机取证）：openclaw 通道的本地进程（`openclaw agent …`）只是网关的客户端，
 *   取消 / 超时时传输层 killTree 杀掉的只是这个客户端 —— 网关侧的 run 会继续跑、继续往任务 worktree
 *   写文件、提交（判死后 5.5 分钟才结束）。修法：adapter 成对提供 buildStopArgs / parseStopOutput，
 *   runtime 在终止路径上再拉一条「中止远端执行体」的命令，把回执如实拼进终局 error。
 *
 * 覆盖：
 *   1. 契约 —— 中止钩子成对提供才算（只给一半 = 没提供）；
 *   2. openclaw adapter —— 中止命令行逐项、四种回执形状各一条；
 *   3. runtime（内存替身，本文件自写的两进程工厂：第一次拉起 = 主命令，第二次 = 中止命令）——
 *      超时 / 取消都执行中止、没独占会话不执行、没钩子的 adapter 四条终止文案逐字不变；
 *   4. runtime（真进程）—— 磁盘上的假 `openclaw` 脚本：超时终止后中止命令真的被拉起；
 *      中止命令一直不退 ⇒ 有界收尾、没有残留进程。
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import {
  createClaudeAdapter,
  createCliTransport,
  createNodeProcessFactory,
  createOpenclawAdapter,
  type CliAdapter,
  type CliProcessHandle,
  type ProcessFactory,
  type TransportEvent,
} from '../services/cli-transport';
import {
  OPENCLAW_STOP_CALL_TIMEOUT_MS,
  parseOpenclawStopOutput,
} from '../services/cli-transport/adapters/openclaw';
import {
  KILL_ESCALATION_DELAY_MS,
  REMOTE_STOP_NO_SESSION_NOTE,
  REMOTE_STOP_TIMEOUT_MS,
} from '../services/cli-transport/runtime';
import { getRemoteStopHooks } from '../services/cli-transport/transport';

import { collect, createFakeProcessFactory } from './helpers/fake-process';

// ============================================================================
// 夹具：两进程内存替身（不改共享的 helpers/fake-process.ts —— 它只建模单个进程）
// ============================================================================

/** 一段可推可结束的异步行流（与共享 helper 同构，这里每个进程各一份）。 */
interface Pushable {
  readonly stream: AsyncIterable<string>;
  push(line: string): void;
  end(): void;
}

function createPushable(): Pushable {
  const queue: string[] = [];
  let ended = false;
  let waiter: (() => void) | null = null;
  const wake = (): void => {
    const resolve = waiter;
    waiter = null;
    resolve?.();
  };
  const stream: AsyncIterable<string> = {
    async *[Symbol.asyncIterator](): AsyncIterator<string> {
      for (;;) {
        if (queue.length > 0) {
          yield queue.shift() as string;
          continue;
        }
        if (ended) return;
        await new Promise<void>((resolve) => {
          waiter = resolve;
        });
      }
    },
  };
  return {
    stream,
    push(line: string): void {
      queue.push(line);
      wake();
    },
    end(): void {
      ended = true;
      wake();
    },
  };
}

/** 一个假进程的剧本：喂哪些行、自己以什么退出码收尾（null = 永不自己退出，只能被 killTree 收掉）。 */
interface ProcessScript {
  readonly stdout?: readonly string[];
  readonly stderr?: readonly string[];
  readonly exitCode?: number | null;
}

interface RecordedSpawn {
  readonly role: 'main' | 'stop';
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd: string | undefined;
  readonly env: Readonly<Record<string, string>> | undefined;
  readonly executionEnvironment: unknown;
}

interface TwoProcessFactory {
  readonly factory: ProcessFactory;
  readonly calls: RecordedSpawn[];
  readonly kills: Array<{ readonly role: 'main' | 'stop'; readonly signal: NodeJS.Signals | undefined }>;
}

/** 造两进程工厂：第一次拉起 = 主命令，第二次 = 中止命令，各有自己的流 / 退出码 / killTree 记录。 */
function createTwoProcessFactory(main: ProcessScript, stop: ProcessScript): TwoProcessFactory {
  const calls: RecordedSpawn[] = [];
  const kills: Array<{ role: 'main' | 'stop'; signal: NodeJS.Signals | undefined }> = [];
  const factory: ProcessFactory = (command, args, options) => {
    const role = calls.length === 0 ? 'main' : 'stop';
    calls.push({
      role,
      command,
      args: [...args],
      cwd: options?.cwd,
      env: options?.env ? { ...options.env } : undefined,
      executionEnvironment: options?.executionEnvironment,
    });

    const script = role === 'main' ? main : stop;
    const stdout = createPushable();
    const stderr = createPushable();
    let settled = false;
    let resolveExit: (code: number) => void = () => { /* 占位 */ };
    const exit = new Promise<number>((resolve) => {
      resolveExit = resolve;
    });
    const settle = (code: number): void => {
      if (settled) return;
      settled = true;
      resolveExit(code);
    };
    for (const line of script.stdout ?? []) stdout.push(line);
    for (const line of script.stderr ?? []) stderr.push(line);
    if (script.exitCode !== null) {
      stdout.end();
      stderr.end();
      settle(script.exitCode ?? 0);
    }

    const handle: CliProcessHandle = {
      stdout: stdout.stream,
      stderr: stderr.stream,
      exit,
      killTree: (signal?: NodeJS.Signals): void => {
        kills.push({ role, signal });
        // 真实实现里 killTree 会让进程退出 → 流结束、退出码落地。
        stdout.end();
        stderr.end();
        settle(143);
      },
    };
    return handle;
  };
  return { factory, calls, kills };
}

// ——— 常用剧本 ———

/** 主命令一直睡（只能被超时 / 取消收掉）。 */
const SLEEPING_MAIN: ProcessScript = { exitCode: null };
/** 中止命令的确认回执（父会话真机实测的形状）。 */
const CONFIRMED_STOP: ProcessScript = {
  stdout: ['{"ok":true,"aborted":true,"runIds":["5e9791c7-run"]}'],
  exitCode: 0,
};
/** 已确认时终局 error 里的附注（没有 ⚠ 前缀）。 */
const CONFIRMED_NOTE = '网关侧执行体已确认中止（run 1 个）';
/** 未确认时终局 error 里的附注前缀。 */
const UNCONFIRMED_PREFIX = '⚠ 执行体可能仍在运行：';
/** 网关回了「没命中」时的 detail（adapter 原文）。 */
const NOT_HIT_DETAIL = '中止命令没有命中在跑的 run（aborted=false：可能已自行结束，也可能没找对会话）';

/**
 * 带中止钩子的 jsonl 测试 adapter（与具体 CLI 无关）：用来证明「四条终止原因都走同一条远端中止路径」
 * —— openclaw 自己是 json 整段模式，进程没退出前不出事件，走不到输出预算那条分支。
 */
function createHookedJsonlAdapter(
  stop: (
    stdout: string,
    stderr: string,
    exitCode: number | null
  ) => { confirmed: boolean; detail: string } = () => ({ confirmed: true, detail: CONFIRMED_NOTE })
): CliAdapter {
  return {
    kind: 'openclaw',
    binary: 'openclaw',
    outputMode: 'jsonl',
    buildArgs: (prompt) => ['run', prompt],
    parseLine: (line): readonly TransportEvent[] => {
      const parsed = JSON.parse(line) as { type?: string; text?: string; sessionId?: string };
      if (parsed.type === 'message') return [{ type: 'message', text: parsed.text ?? '' }];
      if (parsed.type === 'session') return [{ type: 'session', sessionId: parsed.sessionId ?? '' }];
      if (parsed.type === 'rate_limit') {
        return [{ type: 'error', message: 'upstream 429', code: 'rate_limited' }];
      }
      return [];
    },
    buildStopArgs: (sessionId) => ['stop', sessionId],
    parseStopOutput: stop,
  };
}

/** 流里只该有一条 error，取出它。 */
function onlyError(events: readonly TransportEvent[]): Extract<TransportEvent, { readonly type: 'error' }> {
  expect(events).toHaveLength(1);
  const event = events[0];
  if (event === undefined || event.type !== 'error') throw new Error('应当恰好是一条 error 事件');
  return event;
}

/** 轮询直到条件成立（超时抛错）。 */
async function waitFor(predicate: () => boolean, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('等待条件超时');
}

/** 取中止命令 argv 里 `--params` 的 JSON（只要 sessionKey）。 */
function paramAt(args: readonly string[]): { sessionKey?: string } {
  return JSON.parse(args[args.indexOf('--params') + 1] ?? '{}') as { sessionKey?: string };
}

// ============================================================================
// 1. 契约：中止钩子成对提供才算
// ============================================================================

describe('契约：getRemoteStopHooks —— 两个钩子都在才算提供', () => {
  test('openclaw adapter（走网关）成对提供；claude adapter 没有', () => {
    const hooks = getRemoteStopHooks(createOpenclawAdapter());
    expect(hooks).not.toBeNull();
    expect(hooks?.buildStopArgs('sid')).toEqual([
      'gateway',
      'call',
      'chat.abort',
      '--params',
      JSON.stringify({ sessionKey: 'agent:main:explicit:sid' }),
      '--json',
      '--timeout',
      String(OPENCLAW_STOP_CALL_TIMEOUT_MS),
    ]);
    expect(typeof hooks?.parseStopOutput).toBe('function');
    expect(getRemoteStopHooks(createClaudeAdapter())).toBeNull();
  });

  test('只给一半（能拼命令却看不懂回执 / 反之）= 没提供', () => {
    const adapter = createOpenclawAdapter();
    const buildOnly = { ...adapter, parseStopOutput: undefined } as CliAdapter;
    expect(getRemoteStopHooks(buildOnly)).toBeNull();
    const parseOnly = { ...adapter, buildStopArgs: undefined } as CliAdapter;
    expect(getRemoteStopHooks(parseOnly)).toBeNull();
  });

  test('openclaw --local 模式跑的是内嵌 agent、没有网关侧 run ⇒ 不提供中止钩子', () => {
    const local = createOpenclawAdapter({ local: true });
    expect(getRemoteStopHooks(local)).toBeNull();
    expect(local.buildArgs('你好')).toContain('--local');
  });
});

// ============================================================================
// 2. openclaw adapter：buildStopArgs / parseStopOutput
// ============================================================================

describe('openclaw adapter：中止命令行与回执（纯函数）', () => {
  const SESSION_ID = '0f0e0d0c-0b0a-4908-8706-050403020100';

  test('buildStopArgs：gateway call chat.abort；--params 里的 sessionKey 落在 main 的 explicit 段下', () => {
    const args = createOpenclawAdapter().buildStopArgs?.(SESSION_ID) ?? [];
    expect(args).toEqual([
      'gateway',
      'call',
      'chat.abort',
      '--params',
      JSON.stringify({ sessionKey: `agent:main:explicit:${SESSION_ID}` }),
      '--json',
      '--timeout',
      '6000',
    ]);
    expect(paramAt(args).sessionKey).toMatch(/^agent:main:explicit:[0-9a-f-]{36}$/);
    // 给网关调用的 --timeout 必须短于 runtime 的有界等待：正常情况下命令自己先超时退出、把原因带回来。
    expect(OPENCLAW_STOP_CALL_TIMEOUT_MS).toBeLessThan(REMOTE_STOP_TIMEOUT_MS);
  });

  test('buildStopArgs：stopAgentId 只换会话键的命名空间前缀（网关默认 agent 不叫 main 时才配）', () => {
    const args = createOpenclawAdapter({ stopAgentId: 'worker' }).buildStopArgs?.(SESSION_ID) ?? [];
    expect(paramAt(args)).toEqual({ sessionKey: `agent:worker:explicit:${SESSION_ID}` });
  });

  test('回执① ok:true + aborted:true + runIds ⇒ 已确认，detail 报个数', () => {
    const stdout = JSON.stringify({ ok: true, aborted: true, runIds: ['r-1', 'r-2'] });
    expect(parseOpenclawStopOutput(stdout, '', 0)).toEqual({
      confirmed: true,
      detail: '网关侧执行体已确认中止（run 2 个）',
    });
  });

  test('回执①补：runIds 不是数组 / 缺失 ⇒ 已确认但不报个数（不编造数字）', () => {
    expect(parseOpenclawStopOutput('{"ok":true,"aborted":true}', '', 0)).toEqual({
      confirmed: true,
      detail: '网关侧执行体已确认中止',
    });
    expect(parseOpenclawStopOutput('{"ok":true,"aborted":true,"runIds":"r-1"}', '', 0).detail).toBe(
      '网关侧执行体已确认中止'
    );
  });

  test('回执①补：stdout 是 pretty-print 的多行 JSON（openclaw --json 的常态）同样认', () => {
    const pretty = JSON.stringify({ ok: true, aborted: true, runIds: ['r-1'] }, null, 2);
    expect(pretty).toContain('\n');
    expect(parseOpenclawStopOutput(pretty, '', 0)).toEqual({
      confirmed: true,
      detail: '网关侧执行体已确认中止（run 1 个）',
    });
  });

  test('回执② ok:true + aborted:false ⇒ 未确认「没有命中在跑的 run」', () => {
    const stdout = JSON.stringify({ ok: true, aborted: false, runIds: [] });
    expect(parseOpenclawStopOutput(stdout, '', 0)).toEqual({
      confirmed: false,
      detail: NOT_HIT_DETAIL,
    });
  });

  test('回执③ ok:false + error.message ⇒ 未确认，detail 带上那条错误文案', () => {
    const stdout = JSON.stringify({
      ok: false,
      error: { message: 'Session not found: agent:main:explicit:x' },
    });
    expect(parseOpenclawStopOutput(stdout, '', 0)).toEqual({
      confirmed: false,
      detail: '中止命令报错：Session not found: agent:main:explicit:x',
    });
    // 命令同时以非 0 退出 ⇒ 错误文案照带，退出码也说出来。
    expect(parseOpenclawStopOutput(stdout, '', 1).detail).toBe(
      '中止命令报错：Session not found: agent:main:explicit:x；退出码 1'
    );
  });

  test('回执④ 解析不出 JSON / 退出码非 0 ⇒ 未确认，detail 带退出码与 stderr 尾巴', () => {
    expect(parseOpenclawStopOutput('', 'Gateway call failed: connect ECONNREFUSED', 1)).toEqual({
      confirmed: false,
      detail: '中止命令没有给出可解析的结果（退出码 1）；stderr：Gateway call failed: connect ECONNREFUSED',
    });
    // 没有退出码可报（null）同样未确认。
    expect(parseOpenclawStopOutput('', '', null)).toEqual({
      confirmed: false,
      detail: '中止命令没有给出可解析的结果（退出码 null）',
    });
  });

  test('回执④补：stderr 尾巴封顶 200 字符（超出保留末尾）', () => {
    const stderr = `x${'y'.repeat(500)}`;
    const { detail } = parseOpenclawStopOutput('', stderr, 2);
    const head = '中止命令没有给出可解析的结果（退出码 2）；stderr：…';
    expect(detail.startsWith(head)).toBe(true);
    expect(detail.endsWith('y'.repeat(200))).toBe(true);
    expect(detail.length).toBeLessThan(head.length + 201);
  });

  test('宁窄勿宽：回执说已中止但退出码非 0 ⇒ 不采信（命令自己都没正常结束）', () => {
    const stdout = JSON.stringify({ ok: true, aborted: true, runIds: ['r-1'] });
    expect(parseOpenclawStopOutput(stdout, 'partial', 1)).toEqual({
      confirmed: false,
      detail: '中止命令回执说已中止，但退出码是 1，不采信；stderr：partial',
    });
    expect(parseOpenclawStopOutput(stdout, '', null).confirmed).toBe(false);
  });
});

// ============================================================================
// 3. runtime（内存替身）
// ============================================================================

describe('runtime：终止后收掉远端执行体（内存替身）', () => {
  test('① 超时终止：主命令一直睡 ⇒ 终局 error 说「已终止本地 CLI 进程；已确认中止」，中止命令的 argv 逐项一致', async () => {
    const adapter = createOpenclawAdapter();
    const fake = createTwoProcessFactory(SLEEPING_MAIN, CONFIRMED_STOP);
    const transport = createCliTransport(adapter, { factory: fake.factory });

    const events = await collect(transport.spawn('你好', { timeoutMs: 20, env: { OC_TEST_ENV: 'same' } }));

    const error = onlyError(events);
    expect(error.code).toBe('timeout');
    // 三态细分后 runtime 文案带「（合同 timeout-ms=…，实际存活 …ms）」尾巴 ⇒
    //   钉前缀（逐字）+ 原附注（逐字）两头，尾巴只钉形状不钉读数。
    expect(error.message).toMatch(/^墙钟超时，已终止本地 CLI 进程（合同 timeout-ms=\d+，实际存活 \d+ms）；/);
    expect(error.message.endsWith(CONFIRMED_NOTE)).toBe(true);

    // 主命令：--session-id <uuid>（prepare 种的独占会话）。
    expect(fake.calls).toHaveLength(2);
    const [mainCall, stopCall] = fake.calls;
    expect(mainCall?.role).toBe('main');
    expect(mainCall?.args.slice(0, 2)).toEqual(['agent', '--session-id']);
    expect(mainCall?.args[1]).toBe('--session-id');
    const uuid = mainCall?.args[2] ?? '';
    expect(uuid).toMatch(/^[0-9a-f-]{36}$/);

    // 中止命令：同一个二进制、argv 与 buildStopArgs(<同一个 uuid>) 逐项一致。
    expect(stopCall?.role).toBe('stop');
    expect(stopCall?.command).toBe('openclaw');
    expect(stopCall?.args).toEqual(adapter.buildStopArgs?.(uuid));
    const sessionKey = paramAt(stopCall?.args ?? []).sessionKey ?? '';
    expect(sessionKey).toMatch(/^agent:main:explicit:[0-9a-f-]{36}$/);
    // 会话键里的 uuid 就是主命令 --session-id 的那个（不是别的会话）。
    expect(sessionKey).toBe(`agent:main:explicit:${uuid}`);

    // 主命令先被杀树；中止命令自己正常退出，不该再被杀。
    expect(fake.kills.map((kill) => kill.role)).toEqual(['main']);
  });

  test('① 补：中止命令的 cwd 不给、不带 executionEnvironment；env 与主命令同一套', async () => {
    const fake = createTwoProcessFactory(SLEEPING_MAIN, CONFIRMED_STOP);
    const transport = createCliTransport(createOpenclawAdapter(), {
      factory: fake.factory,
      cwdProvider: () => '/task/worktree',
    });

    await collect(
      transport.spawn('你好', { timeoutMs: 20, env: { OC_TEST_ENV: 'same' }, executionEnvironment: {} })
    );

    expect(fake.calls[0]?.cwd).toBe('/task/worktree');
    expect(fake.calls[0]?.executionEnvironment).toEqual({});
    expect(fake.calls[1]?.cwd).toBeUndefined();
    expect(fake.calls[1]?.executionEnvironment).toBeUndefined();
    expect(fake.calls[1]?.env).toEqual(fake.calls[0]?.env);
    expect(fake.calls[1]?.env?.OC_TEST_ENV).toBe('same');
  });

  test('① 补：输出里回报的会话标识不许改写中止目标 —— 永远瞄准这条命令是用哪个 id 起的', async () => {
    const main: ProcessScript = {
      stdout: [JSON.stringify({ type: 'session', sessionId: 'agent:main:explicit:reported-by-cli' })],
      exitCode: null,
    };
    const fake = createTwoProcessFactory(main, CONFIRMED_STOP);
    const transport = createCliTransport(createHookedJsonlAdapter(), { factory: fake.factory });

    const events = await collect(transport.spawn('你好', { timeoutMs: 60, sessionId: 'launch-uuid' }));

    expect(events.map((event) => event.type)).toEqual(['session', 'error']);
    expect(fake.calls[1]?.args).toEqual(['stop', 'launch-uuid']);
  });

  test('② 中止命令回 aborted:false ⇒ 附注以「⚠ 执行体可能仍在运行：」起头，后接原因', async () => {
    const notHit: ProcessScript = { stdout: ['{"ok":true,"aborted":false,"runIds":[]}'], exitCode: 0 };
    const fake = createTwoProcessFactory(SLEEPING_MAIN, notHit);
    const transport = createCliTransport(createOpenclawAdapter(), { factory: fake.factory });

    const error = onlyError(await collect(transport.spawn('你好', { timeoutMs: 20 })));

    expect(error.code).toBe('timeout');
    expect(error.message).toMatch(/^墙钟超时，已终止本地 CLI 进程（合同 timeout-ms=\d+，实际存活 \d+ms）；/);
    expect(error.message.endsWith(`${UNCONFIRMED_PREFIX}${NOT_HIT_DETAIL}`)).toBe(true);
    expect(error.message).toContain(`${UNCONFIRMED_PREFIX}中止命令没有命中在跑的 run`);
  });

  test('② 补：中止命令报错 / 拉不起来 / 回执看不懂 ⇒ 都按未确认，不炸整条流', async () => {
    // 三态细分后 runtime 文案带预算尾巴 ⇒ 钉头（正则）+ 尾（原附注），不钉读数。
    const expected = (detail: string): RegExp =>
      /^墙钟超时，已终止本地 CLI 进程（合同 timeout-ms=\d+，实际存活 \d+ms）；⚠ 执行体可能仍在运行：/;

    // 网关回了 ok:false + error.message。
    const failing: ProcessScript = {
      stdout: ['{"ok":false,"error":{"message":"gateway unreachable"}}'],
      exitCode: 0,
    };
    const failingError = onlyError(
      await collect(
        createCliTransport(createOpenclawAdapter(), {
          factory: createTwoProcessFactory(SLEEPING_MAIN, failing).factory,
        }).spawn('你好', { timeoutMs: 20 })
      )
    );
    expect(failingError.code).toBe('timeout');
    expect(failingError.message).toMatch(expected('中止命令报错：gateway unreachable'));
    expect(failingError.message.endsWith('中止命令报错：gateway unreachable')).toBe(true);

    // 工厂在中止命令上**同步**抛错。
    const throwing = createTwoProcessFactory(SLEEPING_MAIN, CONFIRMED_STOP);
    const inner = throwing.factory;
    const spyFactory: ProcessFactory = (command, args, options) => {
      if (args[0] === 'gateway') throw new Error('spawn openclaw 失败：EACCES');
      return inner(command, args, options);
    };
    const spawnFailed = onlyError(
      await collect(
        createCliTransport(createOpenclawAdapter(), { factory: spyFactory }).spawn('你好', { timeoutMs: 20 })
      )
    );
    expect(spawnFailed.code).toBe('timeout');
    expect(spawnFailed.message).toMatch(expected('中止命令拉起失败：spawn openclaw 失败：EACCES'));
    expect(spawnFailed.message.endsWith('中止命令拉起失败：spawn openclaw 失败：EACCES')).toBe(true);

    // 钩子抛错。
    const hookThrew = onlyError(
      await collect(
        createCliTransport(
          createHookedJsonlAdapter(() => {
            throw new Error('boom');
          }),
          { factory: createTwoProcessFactory(SLEEPING_MAIN, CONFIRMED_STOP).factory }
        ).spawn('你好', { timeoutMs: 20, sessionId: 'sid-hook' })
      )
    );
    expect(hookThrew.code).toBe('timeout');
    expect(hookThrew.message).toMatch(expected('中止结果解析失败：boom'));
    expect(hookThrew.message.endsWith('中止结果解析失败：boom')).toBe(true);

    // 钩子交回的证据形状不对（confirmed 不是布尔）。
    const malformed = onlyError(
      await collect(
        createCliTransport(
          createHookedJsonlAdapter(() => ({ confirmed: 'yes' as unknown as boolean, detail: 'x' })),
          { factory: createTwoProcessFactory(SLEEPING_MAIN, CONFIRMED_STOP).factory }
        ).spawn('你好', { timeoutMs: 20, sessionId: 'sid-hook' })
      )
    );
    expect(malformed.code).toBe('timeout');
    expect(malformed.message).toContain(`${UNCONFIRMED_PREFIX}中止结果解析失败：中止钩子交回的证据形状不对`);

    // 钩子交回 detail 为空串。
    const emptyDetail = onlyError(
      await collect(
        createCliTransport(
          createHookedJsonlAdapter(() => ({ confirmed: false, detail: '' })),
          { factory: createTwoProcessFactory(SLEEPING_MAIN, CONFIRMED_STOP).factory }
        ).spawn('你好', { timeoutMs: 20, sessionId: 'sid-hook' })
      )
    );
    expect(emptyDetail.message).toContain(`${UNCONFIRMED_PREFIX}中止结果解析失败：`);

    // 退出码非 0 又解析不出 JSON ⇒ 未确认，带退出码与 stderr 尾巴。
    const brokenStop: ProcessScript = { stderr: ['Gateway call failed: timeout'], exitCode: 1 };
    const broken = onlyError(
      await collect(
        createCliTransport(createOpenclawAdapter(), {
          factory: createTwoProcessFactory(SLEEPING_MAIN, brokenStop).factory,
        }).spawn('你好', { timeoutMs: 20 })
      )
    );
    expect(broken.code).toBe('timeout');
    expect(broken.message).toMatch(
      expected(
        '中止命令没有给出可解析的结果（退出码 1）；stderr：Gateway call failed: timeout'
      )
    );
    expect(
      broken.message.endsWith('中止命令没有给出可解析的结果（退出码 1）；stderr：Gateway call failed: timeout')
    ).toBe(true);
  });

  test('④ 取消路径（AbortSignal）同样执行中止', async () => {
    const fake = createTwoProcessFactory(SLEEPING_MAIN, CONFIRMED_STOP);
    const transport = createCliTransport(createOpenclawAdapter(), { factory: fake.factory });
    const controller = new AbortController();

    const pumping = collect(transport.spawn('你好', { signal: controller.signal }));
    // 等传输真的拉起了主命令再取消（否则取消发生在 spawn 之前，测不到「先杀本地、再中止远端」）。
    await waitFor(() => fake.calls.length === 1);
    controller.abort();
    const events = await pumping;

    const error = onlyError(events);
    expect(error.code).toBe('aborted');
    expect(error.message).toBe(`调用被取消，已终止本地 CLI 进程；${CONFIRMED_NOTE}`);
    expect(fake.calls).toHaveLength(2);
    expect(fake.calls[1]?.args.slice(0, 3)).toEqual(['gateway', 'call', 'chat.abort']);
  });

  test('⑥ 有钩子但没有独占会话（按 agent 路由的那种形态）⇒ 不执行中止命令，附注写「没法安全中止」', async () => {
    const fake = createTwoProcessFactory(SLEEPING_MAIN, CONFIRMED_STOP);
    const transport = createCliTransport(createOpenclawAdapter({ agentId: 'ops' }), {
      factory: fake.factory,
    });

    const events = await collect(transport.spawn('你好', { timeoutMs: 20 }));

    // 主命令走的是 --agent ops（那个 agent 的主会话，不是本任务独占的）—— 绝不能去中止它。
    expect(fake.calls).toHaveLength(1);
    expect(fake.calls[0]?.args).toContain('--agent');
    const error = onlyError(events);
    expect(error.code).toBe('timeout');
    expect(error.message).toMatch(/^墙钟超时，已终止本地 CLI 进程（合同 timeout-ms=\d+，实际存活 \d+ms）；/);
    expect(error.message.endsWith(REMOTE_STOP_NO_SESSION_NOTE)).toBe(true);
    expect(REMOTE_STOP_NO_SESSION_NOTE).toBe(`${UNCONFIRMED_PREFIX}本任务没有独占的网关会话，没法安全中止`);
  });

  test('⑥ 补：调用方给了空串当会话 id、adapter 也没给它种 uuid ⇒ 运行时按「没有独占会话」处理', async () => {
    // （openclaw adapter 自己的 prepare 会把空串换成新 uuid —— 那是「有独占会话」，不在本题；
    //   这里用没有 prepare 的测试 adapter 钉运行时的守门。）
    const fake = createTwoProcessFactory(SLEEPING_MAIN, CONFIRMED_STOP);
    const events = await collect(
      createCliTransport(createHookedJsonlAdapter(), { factory: fake.factory }).spawn('你好', {
        timeoutMs: 20,
        sessionId: '',
      })
    );

    expect(fake.calls).toHaveLength(1);
    expect(onlyError(events).message).toMatch(/^墙钟超时，已终止本地 CLI 进程（合同 timeout-ms=\d+，实际存活 \d+ms）；/);
    expect(onlyError(events).message.endsWith(REMOTE_STOP_NO_SESSION_NOTE)).toBe(true);
  });

  test('结构化限流那条路径不执行远端中止（run 已随错误信封结束）', async () => {
    const fake = createTwoProcessFactory(
      { stdout: [JSON.stringify({ type: 'rate_limit' })], exitCode: 1 },
      CONFIRMED_STOP
    );
    const events = await collect(
      createCliTransport(createHookedJsonlAdapter(), { factory: fake.factory }).spawn('你好', {
        sessionId: 'sid-rate',
      })
    );

    expect(onlyError(events).code).toBe('rate_limited');
    expect(fake.calls).toHaveLength(1); // ← 没有第二条（中止）命令
  });

  test('⑤ 没有钩子的 adapter：四条终止文案与改动前逐字节相同，且不多拉任何进程', async () => {
    // claude 的 assistant 正文行（与 cli-transport.test.ts 的输出预算用例同一个形状）。
    const message = (text: string): string =>
      JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text }] } });

    // 超时。
    const timeoutFake = createFakeProcessFactory({ autoClose: false });
    const timeoutEvents = await collect(
      createCliTransport(createClaudeAdapter(), { factory: timeoutFake.factory }).spawn('你好', {
        timeoutMs: 20,
      })
    );
    // R7 起 error 事件带独立 deathChain 字段（链 JSON 的 cat 按死因如实分派），正文照旧原样透传。
    expect(timeoutEvents).toEqual([
      {
        type: 'error',
        message: expect.stringMatching(/^墙钟超时，已终止进程（合同 timeout-ms=\d+，实际存活 \d+ms）$/),
        code: 'timeout',
        deathChain: expect.stringContaining('"cat":"timeout"'),
      },
    ]);

    // idle 超时。
    const idleFake = createFakeProcessFactory({ autoClose: false });
    const idleEvents = await collect(
      createCliTransport(createClaudeAdapter(), { factory: idleFake.factory }).spawn('你好', {
        timeoutMs: 2000,
        idleTimeoutMs: 20,
      })
    );
    expect(idleEvents).toEqual([
      // R7 起 error 事件带独立 deathChain 字段（链 JSON 的 cat 按死因如实分派），正文照旧原样透传。
      { type: 'error', message: '连续 20ms 无输出，已终止进程', code: 'idle_timeout', deathChain: expect.stringContaining('"cat":"idle_timeout"') },
    ]);

    // 输出预算。
    const budgetFake = createFakeProcessFactory({
      stdout: [message('一'), message('二'), message('三')],
    });
    const budgetEvents = await collect(
      createCliTransport(createClaudeAdapter(), { factory: budgetFake.factory }).spawn('控制输出量', {
        maxOutputEvents: 2,
      })
    );
    expect(budgetEvents.map((event) => event.type)).toEqual(['message', 'message', 'error']);
    expect(budgetEvents[2]).toEqual({
      type: 'error',
      message: '输出事件数超过预算 2，已终止进程',
      code: 'output_budget_exceeded',
      // R7 起 error 事件带独立 deathChain 字段（链 JSON 的 cat 按死因如实分派），正文照旧原样透传。
      deathChain: expect.stringContaining('"cat":"idle_timeout"'),
    });

    // 取消。
    const abortFake = createFakeProcessFactory({ autoClose: false });
    const controller = new AbortController();
    const pumping = collect(
      createCliTransport(createClaudeAdapter(), { factory: abortFake.factory }).spawn('你好', {
        signal: controller.signal,
      })
    );
    await waitFor(() => abortFake.calls.length === 1);
    controller.abort();
    const abortEvents = await pumping;
    // R7 起 error 事件带独立 deathChain 字段（链 JSON 的 cat 按死因如实分派），正文照旧原样透传。
    expect(abortEvents).toEqual([
      { type: 'error', message: '调用被取消，已终止进程', code: 'aborted', deathChain: expect.stringContaining('"cat":"cancelled"') },
    ]);

    // 四条路径都只拉起过主命令这一个进程。
    for (const fake of [timeoutFake, idleFake, budgetFake, abortFake]) {
      expect(fake.calls).toHaveLength(1);
    }
  });

  test('⑤ 补：带钩子的 adapter —— 四条终止原因都把「已终止进程」换成「已终止本地 CLI 进程」并带上附注', async () => {
    const message = (text: string): string => JSON.stringify({ type: 'message', text });

    // 超时。
    const timeoutFake = createTwoProcessFactory(SLEEPING_MAIN, CONFIRMED_STOP);
    const timeoutError = onlyError(
      await collect(
        createCliTransport(createHookedJsonlAdapter(), { factory: timeoutFake.factory }).spawn('你好', {
          timeoutMs: 20,
          sessionId: 'sid-timeout',
        })
      )
    );
    expect(timeoutError).toEqual({
      type: 'error',
      message: expect.stringMatching(/^墙钟超时，已终止本地 CLI 进程（合同 timeout-ms=\d+，实际存活 \d+ms）；网关侧执行体已确认中止/),
      code: 'timeout',
      // R7 起 error 事件带独立 deathChain 字段（链 JSON 的 cat 按死因如实分派），正文照旧原样透传。
      deathChain: expect.stringContaining('"cat":"timeout"'),
    });
    expect(timeoutFake.calls[1]?.args).toEqual(['stop', 'sid-timeout']);

    // idle 超时。
    const idleFake = createTwoProcessFactory(SLEEPING_MAIN, CONFIRMED_STOP);
    const idleError = onlyError(
      await collect(
        createCliTransport(createHookedJsonlAdapter(), { factory: idleFake.factory }).spawn('你好', {
          timeoutMs: 2000,
          idleTimeoutMs: 37,
          sessionId: 'sid-idle',
        })
      )
    );
    expect(idleError).toEqual({
      type: 'error',
      message: `连续 37ms 无输出，已终止本地 CLI 进程；${CONFIRMED_NOTE}`,
      code: 'idle_timeout',
      // R7 起 error 事件带独立 deathChain 字段（链 JSON 的 cat 按死因如实分派），正文照旧原样透传。
      deathChain: expect.stringContaining('"cat":"idle_timeout"'),
    });
    expect(idleFake.calls[1]?.args).toEqual(['stop', 'sid-idle']);

    // 输出预算。
    const budgetFake = createTwoProcessFactory(
      { stdout: [message('一'), message('二'), message('三')], exitCode: null },
      CONFIRMED_STOP
    );
    const budgetEvents = await collect(
      createCliTransport(createHookedJsonlAdapter(), { factory: budgetFake.factory }).spawn('控制输出量', {
        maxOutputEvents: 2,
        sessionId: 'sid-budget',
      })
    );
    expect(budgetEvents.map((event) => event.type)).toEqual(['message', 'message', 'error']);
    expect(budgetEvents[2]).toEqual({
      type: 'error',
      message: `输出事件数超过预算 2，已终止本地 CLI 进程；${CONFIRMED_NOTE}`,
      code: 'output_budget_exceeded',
      // R7 起 error 事件带独立 deathChain 字段（链 JSON 的 cat 按死因如实分派），正文照旧原样透传。
      deathChain: expect.stringContaining('"cat":"idle_timeout"'),
    });
    expect(budgetFake.calls[1]?.args).toEqual(['stop', 'sid-budget']);

    // 取消。
    const abortFake = createTwoProcessFactory(SLEEPING_MAIN, CONFIRMED_STOP);
    const controller = new AbortController();
    const pumping = collect(
      createCliTransport(createHookedJsonlAdapter(), { factory: abortFake.factory }).spawn('你好', {
        signal: controller.signal,
        sessionId: 'sid-abort',
      })
    );
    await waitFor(() => abortFake.calls.length === 1);
    controller.abort();
    const abortError = onlyError(await pumping);
    expect(abortError).toEqual({
      type: 'error',
      message: `调用被取消，已终止本地 CLI 进程；${CONFIRMED_NOTE}`,
      code: 'aborted',
      // R7 起 error 事件带独立 deathChain 字段（链 JSON 的 cat 按死因如实分派），正文照旧原样透传。
      deathChain: expect.stringContaining('"cat":"cancelled"'),
    });
    expect(abortFake.calls[1]?.args).toEqual(['stop', 'sid-abort']);
  });
});

// ============================================================================
// 4. runtime（真进程：真实 child_process + 磁盘上的假 openclaw）
// ============================================================================

/**
 * 仅测试用的假 `openclaw`：把 argv 追加写进 `$FAKE_OPENCLAW_ARGV_FILE`（每次调用以一行 `#call` 起头、
 * 一项一行），再按子命令决定行为 —— 主命令一直睡；中止命令按 `FAKE_OPENCLAW_STOP_MODE` 回预设输出或一直睡。
 */
const FAKE_OPENCLAW_SCRIPT = `#!/usr/bin/env bash
set -u
{
  printf '#call\\n'
  for arg in "$@"; do printf '%s\\n' "$arg"; done
} >> "$FAKE_OPENCLAW_ARGV_FILE"
if [ "\${1-}" = gateway ] && [ "\${2-}" = call ] && [ "\${3-}" = chat.abort ]; then
  case "\${FAKE_OPENCLAW_STOP_MODE-}" in
    confirm) cat "$FAKE_OPENCLAW_STOP_STDOUT_FILE"; exit 0 ;;
    hang)
      # 忽略 TERM、一直睡：自己的 pid 与每一轮 sleep 的 pid 都记下来，测试结束后逐个确认已死。
      echo "$$" >> "$FAKE_OPENCLAW_STOP_PID_FILE"
      trap '' TERM
      while true; do sleep 600 & echo "$!" >> "$FAKE_OPENCLAW_STOP_PID_FILE"; wait $!; done ;;
  esac
  exit 3
fi
sleep 600 &
echo "$$ $!" >> "$FAKE_OPENCLAW_MAIN_PID_FILE"
wait
`;

/** 读假 CLI 落盘的调用记录（每次调用一组 argv）。 */
function readInvocations(file: string): string[][] {
  if (!fs.existsSync(file)) return [];
  const lines = fs.readFileSync(file, 'utf-8').split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  const calls: string[][] = [];
  for (const line of lines) {
    if (line === '#call') {
      calls.push([]);
      continue;
    }
    if (calls.length === 0) continue;
    calls[calls.length - 1]?.push(line);
  }
  return calls;
}

/** 读假 CLI 落盘的 pid（空白分隔）。 */
function readPids(file: string): number[] {
  if (!fs.existsSync(file)) return [];
  return fs
    .readFileSync(file, 'utf-8')
    .split(/\s+/)
    .map((item) => Number(item))
    .filter((pid) => Number.isInteger(pid) && pid > 0);
}

/** 进程还活着吗（signal 0 只做存在性检查，不真的发信号）。 */
function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

describe('runtime：终止后收掉远端执行体（真进程）', () => {
  const isPosix = process.platform !== 'win32';
  let binDir = '';

  beforeAll(() => {
    // 假 openclaw 只出现在「被拉起的子进程」的 PATH 最前面（经工厂级 env 注入），本进程的 PATH 不动。
    binDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ocstop-fake-'));
    fs.writeFileSync(path.join(binDir, 'openclaw'), FAKE_OPENCLAW_SCRIPT, { mode: 0o755 });
  });

  afterAll(() => {
    fs.rmSync(binDir, { recursive: true, force: true });
  });

  const fileOf = (name: string): string => path.join(binDir, name);
  const envFor = (name: string, stopMode: 'confirm' | 'hang'): Record<string, string> => ({
    FAKE_OPENCLAW_ARGV_FILE: fileOf(`${name}.argv`),
    FAKE_OPENCLAW_MAIN_PID_FILE: fileOf(`${name}.main.pid`),
    FAKE_OPENCLAW_STOP_PID_FILE: fileOf(`${name}.stop.pid`),
    FAKE_OPENCLAW_STOP_STDOUT_FILE: fileOf(`${name}.stop.stdout`),
    FAKE_OPENCLAW_STOP_MODE: stopMode,
  });
  const realFactory = (): ProcessFactory =>
    createNodeProcessFactory({ env: { PATH: `${binDir}:${process.env.PATH ?? ''}` } });

  (isPosix ? test : test.skip)(
    '① 真进程：超时终止后中止命令真的被拉起，argv 与 buildStopArgs 逐项一致，主命令的进程树已死',
    async () => {
      const env = envFor('confirm', 'confirm');
      fs.writeFileSync(env.FAKE_OPENCLAW_STOP_STDOUT_FILE, '{"ok":true,"aborted":true,"runIds":["5e9791c7-run"]}\n');
      const adapter = createOpenclawAdapter();
      const transport = createCliTransport(adapter, { factory: realFactory() });

      const events = await collect(transport.spawn('回复 pong', { timeoutMs: 500, env }));

      const error = onlyError(events);
      expect(error.code).toBe('timeout');
      expect(error.message).toMatch(/^墙钟超时，已终止本地 CLI 进程（合同 timeout-ms=\d+，实际存活 \d+ms）；/);
      expect(error.message.endsWith(CONFIRMED_NOTE)).toBe(true);

      const calls = readInvocations(env.FAKE_OPENCLAW_ARGV_FILE);
      expect(calls).toHaveLength(2);
      expect(calls[0]?.slice(0, 2)).toEqual(['agent', '--session-id']);
      const uuid = calls[0]?.[2] ?? '';
      expect(uuid).toMatch(/^[0-9a-f-]{36}$/);
      expect(calls[1]).toEqual(adapter.buildStopArgs?.(uuid));
      const sessionKey = paramAt(calls[1] ?? []).sessionKey ?? '';
      expect(sessionKey).toMatch(/^agent:main:explicit:[0-9a-f-]{36}$/);
      expect(sessionKey).toBe(`agent:main:explicit:${uuid}`);

      // 主命令（假 CLI 本体）与它拉的 sleep 都已被杀树收掉。
      const mainPids = readPids(env.FAKE_OPENCLAW_MAIN_PID_FILE);
      expect(mainPids).toHaveLength(2);
      await waitFor(() => mainPids.every((pid) => !isAlive(pid)), 3000);
      for (const pid of mainPids) expect(isAlive(pid)).toBe(false);
    },
    20000
  );

  (isPosix ? test : test.skip)(
    '③ 真进程：中止命令一直不退（还忽略 TERM）⇒ 有界收尾、按未确认标注，没有残留进程',
    async () => {
      const env = envFor('hang', 'hang');
      const transport = createCliTransport(createOpenclawAdapter(), { factory: realFactory() });

      const startedAt = Date.now();
      const events = await collect(transport.spawn('回复 pong', { timeoutMs: 300, env }));
      const elapsed = Date.now() - startedAt;

      const error = onlyError(events);
      expect(error.code).toBe('timeout');
      expect(error.message).toMatch(
        /^墙钟超时，已终止本地 CLI 进程（合同 timeout-ms=\d+，实际存活 \d+ms）；/
      );
      expect(error.message.endsWith(`${UNCONFIRMED_PREFIX}中止命令 ${REMOTE_STOP_TIMEOUT_MS}ms 内未结束，已终止本地中止命令，没法确认`)).toBe(true);

      // 有界：至少等满 REMOTE_STOP_TIMEOUT_MS；至多多出「TERM → 等 KILL_ESCALATION_DELAY_MS → KILL」
      // 这一档（假脚本忽略 TERM，所以走满）+ 进程回收的零头。
      expect(elapsed).toBeGreaterThanOrEqual(REMOTE_STOP_TIMEOUT_MS);
      expect(elapsed).toBeLessThan(REMOTE_STOP_TIMEOUT_MS + KILL_ESCALATION_DELAY_MS + 4000);

      // 中止命令确实被拉起过（argv 落盘）。
      const calls = readInvocations(env.FAKE_OPENCLAW_ARGV_FILE);
      expect(calls).toHaveLength(2);
      expect(calls[1]?.slice(0, 3)).toEqual(['gateway', 'call', 'chat.abort']);

      // 没有残留进程：假脚本本体与它每一轮拉的 sleep 都已不在。
      const stopPids = readPids(env.FAKE_OPENCLAW_STOP_PID_FILE);
      expect(stopPids.length).toBeGreaterThanOrEqual(2);
      await waitFor(() => stopPids.every((pid) => !isAlive(pid)), 3000);
      for (const pid of stopPids) expect(isAlive(pid)).toBe(false);
    },
    40000
  );
});

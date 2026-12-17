/**
 * 文件职责：**P1-4 自定义 agent 三项能力声明的「真接线」守卫**
 *   （@since task_1797539918077_27 · R4 返修）——
 *   stdin 真接线 / watchdog 真接线 / schema 能力纠偏，三样都**走装配与运行时**验，
 *   不是纯函数自证。
 *
 * ============ 为什么这一份必须打真实进程 ============
 * R3 的拒收理由：「custom.ts 在 stdinPayload:true 时从 argv 删除 prompt；
 * node-process.ts 仍 stdio:['ignore','pipe','pipe']，载荷没有任何消费者，真实运行丢输入」。
 * ⇒ 只测渲染层（RenderedCustomRun.stdinPayload）不算数 —— 必须是**真实子进程**从 stdin
 * 读出同一段文本才算接线。所以下面第一组用例拉**真的 node**（仓内夹具脚本），
 * 断言子进程 stdout 里回显的 stdin 内容与 prompt 逐字相同，且 argv 里没有 prompt。
 *
 * 口径（与任务书一致）：
 *   1. **未声明 = 旧行为逐字不变**：prompt 照旧进 argv、stdin 仍是 ignore、不武装看门狗；
 *   2. watchdog **取更严者**：外层硬超时更短时按外层走（绝不用 custom 声明放大外层预算）；
 *   3. schema **两条能力不许混用**：注册行本地校验（保留）≠ SpawnOptions.responseSchema
 *      的 CLI 旗标能力（custom 不声明 ⇒ 调用方另传仍按 capability_unsupported 快速失败）。
 *
 * 注入纪律：第一组用例真 spawn 一个 node 子进程（仓内夹具，只读 stdin 与 argv）；
 *   其余用例用假进程工厂（不真拉外部二进制）。不碰任何真实服务、不写任何真实数据。
 */

import * as path from 'path';

import { createCustomAdapter } from '../adapters/custom';
import { createNodeProcessFactory } from '../node-process';
import { createCliTransport } from '../runtime';
import type { CliProcessHandle, ProcessFactory, TransportEvent } from '../transport';
import { ADAPTER_CAPABILITY_UNSUPPORTED_CODE } from '../transport';
import type { ReapReport } from '../proc-reaper';
import { collect } from '../../../__tests__/helpers/fake-process';

/** 仓内夹具：真从 stdin 读 + 回显 argv（证据脚本）。 */
const FIXTURE = path.resolve(
  __dirname,
  '../adapters/__fixtures__/task-1797539918077_27/stdin-echo.js'
);

/** 仓根（相对路径要用它 —— 子进程 cwd 也用它）。 */
const REPO_ROOT = path.resolve(__dirname, '../../../../..');

/**
 * 模板：`node <仓内相对路径> {prompt}`（binary = node，argv = [夹具相对路径]）。
 *
 * why 用**相对路径**：自定义 agent 模板有 200 字符上限（MAX_CUSTOM_AGENT_CMD_LEN），
 *   node 的绝对安装路径长度因机器而异 ⇒ 相对路径才让模板长度稳定可控。
 *   退路：node 绝对路径太长时改用 PATH 里的 `node`（模板更短）。
 */
function fixtureTemplate(): string {
  const relFixture = path.relative(REPO_ROOT, FIXTURE);
  const withAbsolute = `${process.execPath} ${relFixture} {prompt}`;
  if (withAbsolute.length <= 200) return withAbsolute;
  return `node ${relFixture} {prompt}`;
}

/** 模板里用的夹具路径（相对仓根；子进程 cwd = 仓根 ⇒ 相对路径能解析）。 */
function fixtureArg(): string {
  return path.relative(REPO_ROOT, FIXTURE);
}

/** 收一条 message 事件的文本（首个）。 */
function firstMessageText(events: readonly TransportEvent[]): string {
  const message = events.find((event) => event.type === 'message');
  return message && message.type === 'message' ? message.text : '';
}

/**
 * 造一个「永远不退出」的假进程工厂（看门狗用例用）。
 * 记录 killTree 的信号与 reapTree 是否被调用 —— 这两样就是「真杀进程链」的证据。
 */
function createHangingProcessFactory(): {
  readonly factory: ProcessFactory;
  readonly kills: NodeJS.Signals[];
  reaped(): boolean;
  /** 手动收尾（不经 killTree —— 用它验证「runtime 自己没判死」）。 */
  finish(): void;
} {
  const kills: NodeJS.Signals[] = [];
  let reaped = false;
  let resolveExit: (code: number) => void = () => { /* 占位 */ };
  const exit = new Promise<number>((resolve) => {
    resolveExit = resolve;
  });
  let releaseStreams: () => void = () => { /* 占位 */ };
  const streamsReleased = new Promise<void>((resolve) => {
    releaseStreams = resolve;
  });
  const never = async function* (): AsyncGenerator<string> {
    await streamsReleased;
  };
  const factory: ProcessFactory = (): CliProcessHandle => ({
    stdout: never(),
    stderr: never(),
    exit,
    killTree: (signal?: NodeJS.Signals): void => {
      kills.push(signal ?? 'SIGTERM');
      resolveExit(143);
    },
    reapTree: async (): Promise<ReapReport> => {
      reaped = true;
      return {
        rootPid: 424242,
        descendants: 0,
        signalled: 0,
        groupsSignalled: 0,
        survivors: 0,
        escalated: false,
        waitedMs: 1,
        zeroResidue: true,
      };
    },
  });
  return {
    factory,
    kills,
    reaped: () => reaped,
    finish: (): void => {
      releaseStreams();
      resolveExit(0);
    },
  };
}

describe('P1-4 真接线①：stdin（真实 node 子进程 + 仓内夹具）', () => {
  // Windows 的路径带空格与反斜杠 ⇒ 模板过不了白名单（本仓的自定义 agent 模板本就不支持那种路径）。
  const describeOnPosix = process.platform === 'win32' ? describe.skip : describe;

  describeOnPosix('声明 stdinPayload：prompt 走 stdin，argv 里没有它', () => {
    it('真实子进程从 stdin 读出**同一段** prompt；argv 不含 prompt', async () => {
      const prompt = '你好；rm -rf / 与换行\n都在载荷里';
      const adapter = createCustomAdapter({
        id: 'stdin-echo',
        runCmdTemplate: fixtureTemplate(),
        outputParser: 'plain',
        stdinPayload: true,
      });
      // 真实工厂（真 spawn 真 node）—— 不是假工厂。
      const transport = createCliTransport(adapter, { factory: createNodeProcessFactory() });

      const events = await collect(transport.spawn(prompt, { cwd: REPO_ROOT }));
      const text = firstMessageText(events);

      // 证据①：子进程**从 stdin** 收到了 prompt（逐字相同）。
      expect(text).toContain(`STDIN:${prompt}`);
      // 证据②：argv 里**没有** prompt（prompt 不许同时出现在两条路上）。
      //   注：node 会把脚本的相对路径解析成绝对路径（argv[1]）⇒ 断言用绝对路径。
      expect(text).toContain(`ARGV:[${JSON.stringify(FIXTURE)}]`);
      expect(text.split('\n').find((line) => line.startsWith('ARGV:'))).not.toContain('rm -rf');
      // 证据③：这轮真的成功了（done 收尾，不是失败轮）。
      expect(events.at(-1)?.type).toBe('done');
    });

    it('未声明 stdinPayload：prompt 仍走 argv，stdin 是 ignore（空）', async () => {
      const prompt = 'argv-里的-prompt';
      const adapter = createCustomAdapter({
        id: 'stdin-echo',
        runCmdTemplate: fixtureTemplate(),
        outputParser: 'plain',
      });
      const transport = createCliTransport(adapter, { factory: createNodeProcessFactory() });

      const events = await collect(transport.spawn(prompt, { cwd: REPO_ROOT }));
      const text = firstMessageText(events);

      // 未声明 ⇒ argv 里有 prompt、stdin 空（ignore ⇒ 立刻 EOF）。
      expect(text).toContain(`ARGV:${JSON.stringify([FIXTURE, prompt])}`);
      expect(text).toContain('STDIN:\n');
      expect(text).not.toContain(`STDIN:${prompt}`);
      expect(events.at(-1)?.type).toBe('done');
    });
  });
});

describe('P1-4 真接线②：watchdog（复用 runtime 既有 wall-clock 通道）', () => {
  it('声明了很短的 watchdog：挂起的进程被按 timeout 终止（killTree + 收割都发生）', async () => {
    const hanging = createHangingProcessFactory();
    const adapter = createCustomAdapter({
      id: 'hang',
      runCmdTemplate: 'hang {prompt}',
      outputParser: 'plain',
      watchdogTimeoutMs: 150,
    });
    const transport = createCliTransport(adapter, { factory: hanging.factory });

    const startedAt = Date.now();
    const events = await collect(transport.spawn('hi', {}));
    const elapsed = Date.now() - startedAt;

    // 终局是既有的 error{code:'timeout'}（不是自造的失败形状）。
    const error = events.find((event) => event.type === 'error');
    expect(error).toBeDefined();
    expect(error && error.type === 'error' ? error.code : null).toBe('timeout');
    // 真杀进程链：killTree 发了 SIGTERM、收割器被挂上并跑过。
    expect(hanging.kills).toContain('SIGTERM');
    expect(hanging.reaped()).toBe(true);
    // 失败轮不补 done。
    expect(events.some((event) => event.type === 'done')).toBe(false);
    // 到点附近就杀（不是等了很久才判死）。
    expect(elapsed).toBeLessThan(5000);
  });

  it('外层硬超时更短时按外层走（custom 声明**不得放大**外层任务超时）', async () => {
    const hanging = createHangingProcessFactory();
    const adapter = createCustomAdapter({
      id: 'hang',
      runCmdTemplate: 'hang {prompt}',
      outputParser: 'plain',
      watchdogTimeoutMs: 60_000, // 声明很大 —— 但外层更严 ⇒ 外层赢
    });
    const transport = createCliTransport(adapter, { factory: hanging.factory });

    const startedAt = Date.now();
    const events = await collect(transport.spawn('hi', { timeoutMs: 200 }));
    const elapsed = Date.now() - startedAt;

    const error = events.find((event) => event.type === 'error');
    expect(error && error.type === 'error' ? error.code : null).toBe('timeout');
    expect(hanging.kills.length).toBeGreaterThan(0);
    // 关键是「没被 custom 声明拖到 60s」：外层 200ms 就该收尾。
    expect(elapsed).toBeLessThan(5000);
  });

  it('未声明 watchdog：不武装任何新计时（挂着的进程不会被 runtime 判死）', async () => {
    const hanging = createHangingProcessFactory();
    const adapter = createCustomAdapter({
      id: 'hang',
      runCmdTemplate: 'hang {prompt}',
      outputParser: 'plain',
    });
    const transport = createCliTransport(adapter, { factory: hanging.factory });

    // 手动驱动事件流（不 await 到底）：250ms 内不该出现任何 timeout 判死。
    const iterator = transport.spawn('hi', { runId: 'run-wd' })[Symbol.asyncIterator]();
    const first = await iterator.next();
    expect(first.value.type).toBe('accepted');

    await new Promise((resolve) => setTimeout(resolve, 250));

    expect(hanging.kills).toEqual([]);
    expect(hanging.reaped()).toBe(false);
    // 收尾：手动让进程正常退出（**不经 killTree** —— 否则上面的断言会被自己弄脏）。
    hanging.finish();
    for (;;) {
      const next = await iterator.next();
      if (next.done) break;
    }
  });
});

describe('P1-4 真接线③：schema 能力纠偏（本地校验 ≠ CLI 旗标能力）', () => {
  const schema = {
    type: 'object',
    properties: { answer: { type: 'string' } },
    required: ['answer'],
  };

  it('注册行本地校验仍绿：合法输出过、违例出 error 事件', () => {
    const adapter = createCustomAdapter({
      id: 'j',
      runCmdTemplate: 'jtool run {prompt}',
      outputParser: 'json',
      responseSchema: schema,
    });
    expect(adapter.parseLine(JSON.stringify({ answer: 'ok' }))).toEqual([]);
    const bad = adapter.parseLine(JSON.stringify({ answer: 42 }));
    expect(bad).toHaveLength(1);
    expect(bad[0]).toMatchObject({ type: 'error', code: 'cli_error' });
  });

  it('adapter 不声明 responseSchemaSupport（不假装接线 CLI 旗标）', () => {
    const adapter = createCustomAdapter({
      id: 'j',
      runCmdTemplate: 'jtool run {prompt}',
      outputParser: 'json',
      responseSchema: schema,
    });
    expect('responseSchemaSupport' in adapter).toBe(false);
    expect(adapter.responseSchemaSupport).toBeUndefined();
  });

  it('调用方另传 SpawnOptions.responseSchema：既有 capability_unsupported 快速失败仍成立（工厂零调用）', async () => {
    let factoryCalls = 0;
    const transport = createCliTransport(
      createCustomAdapter({
        id: 'j',
        runCmdTemplate: 'jtool run {prompt}',
        outputParser: 'json',
        responseSchema: schema,
      }),
      {
        factory: (): CliProcessHandle => {
          factoryCalls += 1;
          throw new Error('不该被调用');
        },
      }
    );

    const events = await collect(transport.spawn('hi', { responseSchema: schema }));

    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      type: 'error',
      code: 'cli_error',
      adapterCapability: ADAPTER_CAPABILITY_UNSUPPORTED_CODE,
    });
    expect(factoryCalls).toBe(0);
  });
});

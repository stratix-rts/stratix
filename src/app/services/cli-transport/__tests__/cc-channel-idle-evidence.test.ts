/**
 * 守卫：**CC 通道（claude-code）的空闲看门狗 —— 会话事件流证据只认「会话循环里的一步」**
 * （@since task_1797502189774_1 · 事故 task_1797473793083_47）。
 *
 * ============ 事故形态（实证，见报告 §1）============
 *   事故单 task_1797473793083_47（织云 / CC，bwrap + claude -p）：
 *   - 派单给了 `idle_timeout_ms = 180000` ⇒ 空闲看门狗**已武装**；
 *   - 死亡来源链写的是 `timers: idle=a; wall=f` ⇒ **idle  armed 但从未触发**，
 *     只有 1h 硬超时（wall）兜底 ⇒ 白烧一整条车道 1 小时；
 *   - 真机会话转写（756 行）里 **309 行是 CLI 的内部记账条目**
 *     （api-request-route / api-request-blob / last-prompt / atis-latch / tools-used …）——
 *     它们**照样让文件 mtime 跳动** ⇒ ②级探活（会话事件流）拿 mtime 当「最近事件时间」
 *     ⇒ **心跳把空闲判定喂活**：会话一步没往前走，探活照样判「活」⇒ 看门狗有牙但咬不到。
 *
 * ============ 本文件钉住的三条 ============
 *   ① **CC 通道静默任务（stdout 零输出 + 转写只有记账条目）⇒ 第一个整窗判 idle_timeout**
 *      —— 改动前这一拍会被「心跳喂活」的证据源豁免掉（红），改动后照杀（绿）；
 *   ② **真在干活不许误杀**：转写里有「一步」（模型的一轮产出 / 工具回执 / 请求已发出）
 *      ⇒ ②级探活判活 ⇒ 第一个整窗**不杀**（顺延）；
 *   ③ 转写读取器本身：记账条目 / 失败条目**不算一步**，只有 {@link CLAUDE_STEP_EVENT_TYPES}
 *      那几种算 —— 口径钉死在读口，不靠调用方自觉。
 *
 * 手法：假工厂（不真起进程）+ **真会话事件流探针**（读真转写文件）+ 假定时器（确定性时序）。
 */

import { mkdirSync, mkdtempSync, utimesSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { createClaudeAdapter } from '../adapters/claude';
import { claudeProjectDirName } from '../claude-transcript';
import { createCliTransport } from '../runtime';
import {
  CLAUDE_STEP_EVENT_TYPES,
  createSessionEventLivenessProbe,
  readLastClaudeStepEventAt,
} from '../session-event-liveness';
import type { ChildProcessActivityProbe } from '../transport';
import { collect, createFakeProcessFactory } from '../../../__tests__/helpers/fake-process';

/** 微任务冲刷：把 promise 链推到下一个真正等外部事件的挂起点（不碰真实时钟）。 */
async function spinUntil(predicate: () => boolean, maxSpins = 500): Promise<void> {
  for (let i = 0; i < maxSpins && !predicate(); i++) await Promise.resolve();
  if (!predicate()) throw new Error('spinUntil：微任务冲刷后仍未就绪');
}

/**
 * 空闲窗口 = 派单面推荐缺省档（900s = RECOMMENDED_IDLE_TIMEOUT_MS，
 *   src/app/services/idle-timeout-default.ts）—— 本用例**显式**配 180s
 *   （夹具要的是「整窗一拍」的粒度，不是生产缺省本身）。
 */
const IDLE_WINDOW_MS = 180_000;

/** 转写里的**记账条目**（真机形状：心跳 / 路由 / 提示词缓存 —— 不是会话的一步）。 */
const LEDGER_LINES: readonly string[] = [
  JSON.stringify({ type: 'api-request-route', provider: 'customEndpoint', credential: 'token' }),
  JSON.stringify({ type: 'last-prompt', lastPrompt: '干活', leafUuid: 'u1' }),
  JSON.stringify({ type: 'atis-latch', atis: '' }),
  JSON.stringify({ type: 'tools-used', tools: ['Bash'] }),
  JSON.stringify({ type: 'api-request-blob', message: { role: 'user' }, hash: 'h1' }),
];

/**
 * 造一份真转写文件（临时目录），返回它的路径与所在的项目目录。
 * why 走真目录布局：②级探针的生产定位口按 `<configDir>/projects/<项目目录名>/<sessionId>.jsonl`
 *   找文件 ⇒ 单测要复原这个布局才算走到生产那条路（不注入伪定位口）。
 */
function writeTranscript(options: {
  readonly lines: readonly string[];
  readonly sessionId: string;
  readonly configDir: string;
  readonly cwd: string;
}): string {
  const dir = join(options.configDir, 'projects', claudeProjectDirName(options.cwd));
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `${options.sessionId}.jsonl`);
  writeFileSync(path, options.lines.join('\n') + '\n', 'utf8');
  return path;
}

afterEach(() => {
  jest.useRealTimers();
  delete process.env.CLAUDE_CONFIG_DIR;
});

// ============================================================================
// ① CC 通道静默任务 ⇒ 第一个整窗判 idle_timeout（事故守卫）
// ============================================================================

describe('runtime：CC 通道静默任务（转写只有记账条目）⇒ 第一个整窗判 idle_timeout', () => {
  test('心跳把空闲判定喂活的那一格：stdout 零输出 + 转写只有记账条目 ⇒ 照杀', async () => {
    const configDir = mkdtempSync(join(tmpdir(), 'stratix-cc-evidence-'));
    process.env.CLAUDE_CONFIG_DIR = configDir;
    const cwd = join(configDir, 'worktree');
    const sessionId = 'sess-cc-evidence-1';
    const path = writeTranscript({ lines: LEDGER_LINES, sessionId, configDir, cwd });
    // mtime 保持「刚刚」—— 这正是心跳喂活的那一格：文件刚被写过，但会话一步没往前走。
    const now = Date.now();
    utimesSync(path, new Date(now), new Date(now));

    // ①级探活判「死」：主进程活着但名下没有产出型子进程（真挂死形态）。
    const activityProbe: ChildProcessActivityProbe = () => ({
      rootAlive: true,
      activeChildren: 0,
      productiveChildren: 0,
    });
    const fake = createFakeProcessFactory({ autoClose: false, pid: 424280 });
    const transport = createCliTransport(createClaudeAdapter(), {
      factory: fake.factory,
      childProcessActivityProbe: activityProbe,
      // **生产那条探针**（读真转写文件）：不注入伪实现 ⇒ 走的是修复后的口径。
      sessionEventLivenessProbe: createSessionEventLivenessProbe(),
    });

    jest.useFakeTimers();
    const pumping = collect(
      transport.spawn('CC 通道静默任务', {
        sessionId,
        cwd,
        timeoutMs: 600_000,
        idleTimeoutMs: IDLE_WINDOW_MS,
      })
    );
    await spinUntil(() => fake.calls.length === 1);

    // 第一个整窗到点：stdout 静默 + ②级探活**没有一步**（只有记账条目）⇒ 照杀。
    await jest.advanceTimersByTimeAsync(IDLE_WINDOW_MS);

    const events = await pumping;
    expect(fake.kills).toEqual(['SIGTERM']);
    expect(events[0]).toMatchObject({ type: 'error', code: 'idle_timeout' });
  });
});

// ============================================================================
// ② 真在干活的 CC worker 不许误杀
// ============================================================================

describe('runtime：转写里有「一步」⇒ ②级探活判活 ⇒ 第一个整窗不杀', () => {
  test('模型的一轮产出（assistant）落在静默窗内 ⇒ 豁免顺延，不判死', async () => {
    const configDir = mkdtempSync(join(tmpdir(), 'stratix-cc-evidence-'));
    process.env.CLAUDE_CONFIG_DIR = configDir;
    const cwd = join(configDir, 'worktree');
    const sessionId = 'sess-cc-evidence-2';
    // 假时钟先装上 ⇒ 转写里那一步的时刻 = 本轮 spawn 时刻（真机形状：会话在拉起之后才起步）。
    jest.useFakeTimers();
    writeTranscript({
      lines: [
        ...LEDGER_LINES,
        JSON.stringify({
          type: 'assistant',
          timestamp: new Date(Date.now()).toISOString(),
          message: { id: 'm1', role: 'assistant', content: [{ type: 'text', text: '在读文件' }] },
        }),
      ],
      sessionId,
      configDir,
      cwd,
    });

    const activityProbe: ChildProcessActivityProbe = () => ({
      rootAlive: true,
      activeChildren: 0,
      productiveChildren: 0,
    });
    const fake = createFakeProcessFactory({ autoClose: false, pid: 424281 });
    const transport = createCliTransport(createClaudeAdapter(), {
      factory: fake.factory,
      childProcessActivityProbe: activityProbe,
      sessionEventLivenessProbe: createSessionEventLivenessProbe(),
    });

    jest.useFakeTimers();
    const pumping = collect(
      transport.spawn('CC 通道在干活', {        sessionId,
        cwd,
        timeoutMs: 600_000,
        idleTimeoutMs: IDLE_WINDOW_MS,
      })
    );

    await spinUntil(() => fake.calls.length === 1);

    // stdout 也产出一行（@since task_1797807603173_21 零输出硬顶）：真机形状里
    //   「转写里有一步」与「stdout 有产出」是同一件事（CLI 边干边吐）；
    //   整轮零输出的 run 会被零输出硬顶判死（不进豁免顺延）。
    fake.pushStdout(
      JSON.stringify({
        type: 'assistant',
        message: { content: [{ type: 'text', text: '在读文件' }] },
      })
    );
    await jest.advanceTimersByTimeAsync(0);

    await jest.advanceTimersByTimeAsync(IDLE_WINDOW_MS);
    expect(fake.kills).toEqual([]); // 有一步 ⇒ 豁免顺延（不误杀）
    fake.pushStdout(JSON.stringify({ type: 'result', is_error: false }));
    fake.close(0);
    const events = await pumping;
    expect(events.some((event) => event.type === 'error')).toBe(false);
    expect(events.at(-1)).toMatchObject({ type: 'done', exitCode: 0 });
  });
});

// ============================================================================
// ③ 读口口径：什么算「一步」
// ============================================================================

describe('session-event-liveness：转写里什么算「会话循环里的一步」', () => {
  test('记账条目 / 失败条目不算一步；模型产出 / 工具回执 / 请求已发出才算', () => {
    const dir = mkdtempSync(join(tmpdir(), 'stratix-cc-steps-'));
    const path = join(dir, 'session.jsonl');
    const at = '2026-12-17T02:16:36.825Z';
    writeFileSync(
      path,
      [
        // 记账 / 元数据 / 失败条目：即便带 timestamp 也不算数。
        JSON.stringify({ type: 'api-request-route', timestamp: at }),
        JSON.stringify({ type: 'api-request-blob', timestamp: at }),
        JSON.stringify({ type: 'last-prompt', timestamp: at }),
        JSON.stringify({ type: 'atis-latch', timestamp: at }),
        JSON.stringify({ type: 'attachment', timestamp: at }),
        JSON.stringify({ type: 'system', subtype: 'api_error', timestamp: at }),
        // 会话循环里的一步。
        JSON.stringify({ type: 'assistant', timestamp: at, message: { role: 'assistant' } }),
      ].join('\n') + '\n',
      'utf8'
    );

    // 最后一条「一步」= assistant 那行（记账行在它前面，但都不算数）。
    expect(readLastClaudeStepEventAt(path)).toBe(Date.parse(at));

    // 只剩记账行 ⇒ **没有一步** ⇒ 没有证据（null）。
    const ledgerOnly = join(dir, 'ledger.jsonl');
    writeFileSync(
      ledgerOnly,
      [
        JSON.stringify({ type: 'api-request-blob', timestamp: at }),
        JSON.stringify({ type: 'last-prompt', timestamp: at }),
      ].join('\n') + '\n',
      'utf8'
    );
    expect(readLastClaudeStepEventAt(ledgerOnly)).toBeNull();

    // 读不到的文件 ⇒ null（不抛、不编造）。
    expect(readLastClaudeStepEventAt(join(dir, 'nope.jsonl'))).toBeNull();
  });

  test('「一步」的条目类型清单钉死（口径不漂）', () => {
    expect([...CLAUDE_STEP_EVENT_TYPES].sort()).toEqual([
      'api-request',
      'assistant',
      'call-started',
      'user',
    ]);
  });
});

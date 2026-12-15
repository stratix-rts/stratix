/**
 * 守卫测试：**CLI 信号死亡的死亡证据**（@since task_1797237493981_51）。
 *
 * 真机事故（2026-12-14 16:32，task_1797235389754_46，minimax CLI）：任务跑了 29 分钟、
 *   交付已 commit、报告写到一半时 CLI 被 SIGTERM 杀掉（exit=143）——
 *   失败原因只有「CLI 异常退出：启动失败留证 ts=… exit=143」+ 一行 mise 只读警告，
 *   **谁的信号、为何发完全不可考**。
 *
 * 钉住四件事：
 *   ① **四要素齐全** —— 信号名 / 来源判定 / 存活时长 / 死前输出条数（≥10 条）
 *      全部落在失败原因里（真机事故那一档 reason 只有「exit=143」一个数字）；
 *   ② **来源判定有分支** —— 外部信号（kill 事件可查 ⇒ 记发送方 pid / 进程名）、
 *      查不到来源（如实写 unknown，不编造）、OOM（cgroup 计数增长）、
 *      沙箱撤场（独立 mount ns 消失）；
 *   ③ **有界** —— 失败原因不许越界（perf：不许把会话行撑爆）；
 *   ④ **口径不回退** —— 普通非 0 退出的既有死因信封**逐字不变**
 *      （失败归类与截断口径都不受影响）。
 */

import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { normalizeSessionEventDraft } from '../../core/session';
import {
  createCliTransport,
  createDeathEvidenceProbe,
  createMinimaxAdapter,
  determineDeathSource,
  MAX_DEATH_OUTPUT_LINES,
  MAX_SPAWN_FAILURE_BODY_CHARS,
  signalNameForExitCode,
  type DeathKillEvent,
  type DeathKillQuery,
} from '../services/cli-transport';
import { collect, createFakeProcessFactory } from './helpers/fake-process';

/** app 层给失败原因加的前缀（app/services/task-service.ts 的 ERROR_LABELS）。 */
const APP_PREFIX = 'CLI 异常退出：';

/** 伪 CLI 的 pid（假工厂上报的主进程 pid）。 */
const CLI_PID = 4242;

/** 造一个空的伪 /proc 根（单测注入用 —— 不碰真机 /proc）。 */
function fakeProcRoot(): string {
  return mkdtempSync(join(tmpdir(), 'stratix-death-proc-'));
}

/** 死前输出的 12 行（真机形状：CLI 死前吐的最后几句）。 */
const DEAD_OUTPUT_LINES = Array.from(
  { length: 12 },
  (_, index) => `第 ${index + 1} 句：正在收尾（mcode exec）`
);

describe('死亡证据：信号名映射（退出码 ⇒ 信号名）', () => {
  test('143 → SIGTERM；137 → SIGKILL；普通退出码不是信号', () => {
    expect(signalNameForExitCode(143)).toBe('SIGTERM');
    expect(signalNameForExitCode(137)).toBe('SIGKILL');
    expect(signalNameForExitCode(1)).toBeNull();
    expect(signalNameForExitCode(0)).toBeNull();
  });
});

describe('死亡证据：非 Linux 平台', () => {
  test('darwin 不读真实 /proc/cgroup，明确返回无 Linux 证据', () => {
    const probe = createDeathEvidenceProbe({ platform: 'darwin' });
    const baseline = probe.captureBaseline(CLI_PID);
    expect(baseline).toEqual({
      pid: CLI_PID,
      cgroupPath: null,
      oomKillCount: null,
      mountNs: null,
      ownMountNs: null,
      sandboxed: false,
    });
    const facts = probe.collectDeathFacts(baseline, {
      pid: CLI_PID,
      signal: 'SIGTERM',
      signalNumber: 15,
      since: 1,
      until: 2,
    });
    expect(facts.notes.join('\n')).toContain('darwin');
    expect(facts.notes.join('\n')).toContain('Linux');
  });
});

describe('死亡证据：信号死亡的四要素（端到端）', () => {
  test('被 SIGTERM 杀死 ⇒ 信号名 / 来源判定 / 存活时长 / 死前输出（≥10 条）齐全', async () => {
    const procRoot = fakeProcRoot();
    const queries: DeathKillQuery[] = [];
    const probe = createDeathEvidenceProbe({
      procRoot,
      killEventSource: (query) => {
        queries.push(query);
        // 外部 kill 事件：发送方可查（Linux audit 那条路）。
        return { signal: 'SIGTERM', senderPid: 900, senderName: 'kill', at: Date.now() };
      },
    });
    const fake = createFakeProcessFactory({
      stdout: DEAD_OUTPUT_LINES,
      stderr: ['mise WARN tracking config: failed to ln -sf …: Read-only file system'],
      exitSignal: 'SIGTERM',
      pid: CLI_PID,
    });
    const transport = createCliTransport(createMinimaxAdapter(), {
      factory: fake.factory,
      deathEvidenceProbe: probe,
    });

    const events = await collect(transport.spawn('你好'));
    const message = (events[0] as { readonly message: string }).message;

    // ① 失败码不变（退出码语义不动）。
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: 'error', code: 'nonzero_exit' });
    // ② 信封头：退出码 143（128 + SIGTERM）。
    expect(message).toMatch(/^异常退出留证 ts=\d{4}-\d{2}-\d{2}T[\d:.]+Z exit=143\n/);
    // ③ 四要素：信号名 / 来源判定 / 存活时长 / 死前输出条数。
    expect(message).toContain('signal=SIGTERM');
    expect(message).toContain('来源=外部信号（发送方 pid=900 kill）');
    expect(message).toMatch(/存活=\d+(m\d\ds|s)/);
    expect(message).toContain(`死前输出=${MAX_DEATH_OUTPUT_LINES} 条`);
    // ④ 死前输出原文（≥10 条，编号列出，最新的在最后）。
    const outputSection = /死前输出：\n([\s\S]*?)\n上游原文：/.exec(message);
    expect(outputSection).not.toBeNull();
    const outputLines = (outputSection as RegExpExecArray)[1].split('\n');
    expect(outputLines.length).toBe(MAX_DEATH_OUTPUT_LINES);
    expect(outputLines[0]).toMatch(/^  1\. stdout: /);
    expect(outputLines[MAX_DEATH_OUTPUT_LINES - 1]).toMatch(/^  10\. stdout: /);
    // ⑤ 留证行在 ⇒ 会话层走 2000 档（整份证据一字不丢地落进 session.log）。
    expect(message).toContain('上游原文：');
    // ⑥ 有界（perf：不许把会话行撑爆）。
    expect(message.length).toBeLessThanOrEqual(MAX_SPAWN_FAILURE_BODY_CHARS);
    // ⑦ kill 事件查询拿到了受害 pid 与信号号（取证真的发生了）。
    expect(queries[0]).toMatchObject({ pid: CLI_PID, signalNumber: 15 });

    rmSync(procRoot, { recursive: true, force: true });
  });

  test('来源查不到 ⇒ 如实写 unknown（并列出已排查项，不编造来源）', async () => {
    const procRoot = fakeProcRoot();
    const probe = createDeathEvidenceProbe({
      procRoot,
      killEventSource: () => null, // kill 事件不可查（没装 auditd / 权限不够）。
    });
    const fake = createFakeProcessFactory({
      stdout: DEAD_OUTPUT_LINES,
      stderr: ['some stderr noise'],
      exitSignal: 'SIGTERM',
      pid: CLI_PID,
    });
    const transport = createCliTransport(createMinimaxAdapter(), {
      factory: fake.factory,
      deathEvidenceProbe: probe,
    });

    const events = await collect(transport.spawn('你好'));
    const message = (events[0] as { readonly message: string }).message;

    expect(message).toContain('signal=SIGTERM');
    expect(message).toContain('来源=unknown');
    // 已排查项要说出来（读者知道「查过、没查到」而不是「没查」）。
    expect(message).toContain('kill 事件不可查');
    expect(message).not.toContain('来源=外部信号');
    expect(message).not.toContain('来源=OOM');
    // 四要素仍然齐全（来源查不到 ≠ 其它三要素也丢）。
    expect(message).toMatch(/存活=\d+(m\d\ds|s)/);
    expect(message).toContain(`死前输出=${MAX_DEATH_OUTPUT_LINES} 条`);

    rmSync(procRoot, { recursive: true, force: true });
  });

  test('整份证据在会话层不被拦腰截断（真机事故那一档必须完整落进 session.log）', async () => {
    const procRoot = fakeProcRoot();
    const probe = createDeathEvidenceProbe({ procRoot, killEventSource: () => null });
    const fake = createFakeProcessFactory({
      stdout: DEAD_OUTPUT_LINES,
      stderr: ['stderr line'],
      exitSignal: 'SIGTERM',
      pid: CLI_PID,
    });
    const transport = createCliTransport(createMinimaxAdapter(), {
      factory: fake.factory,
      deathEvidenceProbe: probe,
    });

    const events = await collect(transport.spawn('你好'));
    const message = (events[0] as { readonly message: string }).message;
    const reason = `${APP_PREFIX}${message}`;
    const capped = normalizeSessionEventDraft({
      type: 'failed',
      payload: { reason },
      createdAt: 0,
    }).payload as { readonly reason: string };

    expect(capped.reason).toBe(reason);
    expect(capped.reason).toContain('signal=SIGTERM');
    expect(capped.reason).toContain('来源=');

    rmSync(procRoot, { recursive: true, force: true });
  });
});

describe('死亡证据：来源判定的其它两条路径', () => {
  test('cgroup 的 oom_kill 计数在存活窗口内增长 ⇒ 来源=OOM', () => {
    const procRoot = fakeProcRoot();
    const cgroupRoot = mkdtempSync(join(tmpdir(), 'stratix-death-cg-'));
    const pid = 5150;
    mkdirSync(join(procRoot, String(pid)), { recursive: true });
    writeFileSync(join(procRoot, String(pid), 'cgroup'), '0::/fake\n');
    mkdirSync(join(cgroupRoot, 'fake'), { recursive: true });
    writeFileSync(join(cgroupRoot, 'fake', 'memory.events'), 'oom 0\noom_kill 0\n');

    const probe = createDeathEvidenceProbe({ procRoot, cgroupRoot, killEventSource: () => null });
    const baseline = probe.captureBaseline(pid);
    expect(baseline.oomKillCount).toBe(0);
    expect(baseline.cgroupPath).toBe('/fake');

    // 窗口内发生了一次 OOM kill ⇒ 计数增长。
    writeFileSync(join(cgroupRoot, 'fake', 'memory.events'), 'oom 1\noom_kill 1\n');
    const facts = probe.collectDeathFacts(baseline, {
      pid,
      signal: 'SIGKILL',
      signalNumber: 9,
      since: 1000,
      until: 2000,
    });
    expect(facts.oomKillDelta).toBe(1);

    const source = determineDeathSource({ signal: 'SIGKILL', agentKill: null, baseline, facts });
    expect(source.kind).toBe('oom');

    rmSync(procRoot, { recursive: true, force: true });
    rmSync(cgroupRoot, { recursive: true, force: true });
  });

  test('CLI 跑在独立 mount ns 且死后该 ns 消失 ⇒ 来源=沙箱撤场', () => {
    const procRoot = fakeProcRoot();
    const pid = 6160;
    const ownPid = process.pid;
    mkdirSync(join(procRoot, String(pid), 'ns'), { recursive: true });
    mkdirSync(join(procRoot, String(ownPid), 'ns'), { recursive: true });
    // readlink 读的是符号链接的**目标文本** ⇒ 用它模拟 procfs 的 mnt:[…]。
    symlinkSync('mnt:[4026539999]', join(procRoot, String(pid), 'ns', 'mnt'));
    symlinkSync('mnt:[4026531840]', join(procRoot, String(ownPid), 'ns', 'mnt'));

    const probe = createDeathEvidenceProbe({ procRoot, killEventSource: () => null });
    const baseline = probe.captureBaseline(pid);
    expect(baseline.sandboxed).toBe(true);

    // 沙箱被撤场 ⇒ 那个 mount ns 不再被任何进程持有。
    rmSync(join(procRoot, String(pid)), { recursive: true, force: true });
    const facts = probe.collectDeathFacts(baseline, {
      pid,
      signal: 'SIGTERM',
      signalNumber: 15,
      since: 1000,
      until: 2000,
    });
    expect(facts.mountNsAlive).toBe(false);

    const source = determineDeathSource({ signal: 'SIGTERM', agentKill: null, baseline, facts });
    expect(source.kind).toBe('sandbox-teardown');

    rmSync(procRoot, { recursive: true, force: true });
  });
});

describe('死亡证据：口径不回退（普通非 0 退出的既有信封逐字不变）', () => {
  test('短 stderr + 普通退出码 ⇒ 失败原因原样透传（不带死亡证据段）', async () => {
    const procRoot = fakeProcRoot();
    const probe = createDeathEvidenceProbe({ procRoot, killEventSource: () => null });
    const fake = createFakeProcessFactory({ stderr: ['boom'], exitCode: 1, pid: CLI_PID });
    const transport = createCliTransport(createMinimaxAdapter(), {
      factory: fake.factory,
      deathEvidenceProbe: probe,
    });

    const events = await collect(transport.spawn('你好'));

    // 逐字不变（既有归类 —— 「只剩框架提示 ⇒ 通道级瞬态」—— 不受影响）；
    // R7 起 error 事件带独立 deathChain 字段（链 JSON：cat=crash_exit 一行），正文照旧原样透传。
    expect(events).toEqual([
      { type: 'error', message: 'boom', code: 'nonzero_exit', deathChain: expect.any(String) },
    ]);
    rmSync(procRoot, { recursive: true, force: true });
  });

  test('长 stderr + 普通退出码 ⇒ 既有「启动失败留证」信封逐字不变（不挂死亡证据段）', async () => {
    const procRoot = fakeProcRoot();
    const probe = createDeathEvidenceProbe({ procRoot, killEventSource: () => null });
    const filler = 'z'.repeat(2990);
    const fake = createFakeProcessFactory({
      stderr: ['FIRST-LINE-CLI-BOOT', filler],
      exitCode: 1,
      pid: CLI_PID,
    });
    const transport = createCliTransport(createMinimaxAdapter(), {
      factory: fake.factory,
      deathEvidenceProbe: probe,
    });

    const events = await collect(transport.spawn('你好'));
    const message = (events[0] as { readonly message: string }).message;

    // 既有形状逐字不变。
    expect(message).toMatch(/^启动失败留证 ts=\d{4}-\d{2}-\d{2}T[\d:.]+Z exit=1\n/);
    expect(message).toContain('上游原文：');
    expect(message).not.toContain('死亡证据');
    expect(message).not.toContain('死前输出');
    rmSync(procRoot, { recursive: true, force: true });
  });
});

/**
 * 单测：空闲看门狗的 **git 提交活性豁免**（@since task_1797277180972_7）。
 *
 * 背景（两单实证：task_1797262065908_56 / task_1797267488127_85）：
 *   worker 在静默窗里**正常提交了成果**（git log 可证），看门狗却只看输出事件 ⇒
 *   静默累计到 4 × 300s = 1200000ms 时按「真静默」判死 idle_timeout，
 *   把正在干活的 worker 连同它已交付的提交一起收尸。
 *
 * 本单口径（门禁：**真静默必须按时杀**，本段绝不放宽）：
 *   1. 判死**之前**读一次挂载任务工作区的 git rev-parse HEAD ——
 *      head ≠ 派单基点 ⇒ **有新提交** ⇒ 豁免顺延并**重置静默窗**；
 *   2. 没有新提交 ⇒ 照旧判死（原语义与日志字段逐字不变）；
 *   3. git 探测不了（非仓库 / git 缺失 / 超时 / 探针抛错）⇒ 降级为原行为，不崩。
 *
 * 另钉两条边界：
 *   4. 没有挂载工作区（普通聊天）⇒ **根本不问 git**（增强缺席 = 零行为变更）；
 *   5. 探针自身的提交比对口径（前缀语义 / 非零退出 ⇒ 探测不到）。
 *
 * 假 stdout 流与假工厂见 helpers/fake-process.ts。
 */

import { createClaudeAdapter } from '../adapters/claude';
import { createCliTransport } from '../runtime';
import { createWorkspaceGitActivityProbe, isSameCommit } from '../workspace-git-activity';
import type { ChildProcessActivityProbe, IdleCheckInfo } from '../transport';
import { collect, createFakeProcessFactory } from '../../../__tests__/helpers/fake-process';

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(predicate: () => boolean, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('waitFor 超时');
    await delay(10);
  }
}

/**
 * 微任务冲刷：把 promise 链推到下一个「真正在等外部事件」的挂起点。
 * why 不用 delay / waitFor：假定时器开着时它们背后的 setTimeout 永远不来。
 */
async function spinUntil(predicate: () => boolean, maxSpins = 500): Promise<void> {
  for (let i = 0; i < maxSpins && !predicate(); i++) await Promise.resolve();
  if (!predicate()) throw new Error('spinUntil：微任务冲刷后仍未就绪');
}

afterEach(() => {
  jest.useRealTimers(); // 假定时器不外泄
});

/** 工作区段（挂载任务的租约原样带下来）。 */
const WORKSPACE = {
  path: '/tmp/stratix-task-workspaces/task_x/worktree',
  branch: 'stratix/task_x',
  baseCommit: 'a'.repeat(40),
};

describe('runtime：空闲看门狗的 git 提交活性豁免（task_1797277180972_7）', () => {
  test('① 有新提交：豁免顺延，且静默窗被重置（重新计时，不累计）', async () => {
    const probe: ChildProcessActivityProbe = () => ({ rootAlive: true, activeChildren: 0 });
    // 探针答「有新提交」—— 静默期里 worker 交付过成果。
    const gitProbe = (): {
      workspacePath: string;
      head: string;
      baseline: string;
      hasNewCommit: boolean;
    } => ({
      workspacePath: WORKSPACE.path,
      head: 'b'.repeat(40),
      baseline: WORKSPACE.baseCommit,
      hasNewCommit: true,
    });
    const fake = createFakeProcessFactory({ autoClose: false, pid: 515001 });
    const receipts: IdleCheckInfo[] = [];
    const transport = createCliTransport(createClaudeAdapter(), {
      factory: fake.factory,
      childProcessActivityProbe: probe,
      workspaceGitActivityProbe: () => gitProbe(),
    });

    jest.useFakeTimers();
    const pumping = collect(
      transport.spawn('安静地干活', {
        timeoutMs: 5_000,
        idleTimeoutMs: 30,
        workspace: WORKSPACE,
        onIdleCheck: (info) => receipts.push(info),
      })
    );
    await spinUntil(() => fake.calls.length === 1);

    // 静默横跨 3 个 idle 周期（90ms >> 30ms）：每一次到点都因「有新提交」被豁免。
    await jest.advanceTimersByTimeAsync(90);
    expect(fake.kills).toEqual([]); // 一次都没杀

    // 豁免回执：动作 = exempt（顺延）。
    expect(receipts.length).toBeGreaterThanOrEqual(3);
    expect(receipts.every((receipt) => receipt.action === 'exempt')).toBe(true);

    // **静默窗重置**的钉子：第二次到点的静默时长应重新从 ~30ms 起算，
    //   而不是把前一段累计成 ~60ms（不重置就会是 60ms）。
    expect(receipts[0]!.silenceMs).toBeGreaterThanOrEqual(25);
    expect(receipts[1]!.silenceMs).toBeLessThanOrEqual(35);

    fake.pushStdout(JSON.stringify({ type: 'result', is_error: false }));
    fake.close(0);
    const events = await pumping;
    expect(events.some((event) => event.type === 'error')).toBe(false);
    expect(events.at(-1)).toMatchObject({ type: 'done', exitCode: 0 });
  });

  test('② 没有新提交：照旧判死，原语义与错误字段逐字不变（门禁钉子）', async () => {
    const probe: ChildProcessActivityProbe = () => ({ rootAlive: true, activeChildren: 0 });
    // 探针答「HEAD 仍是派单基点」⇒ 没有新提交 ⇒ 不许豁免。
    const gitProbe = (): {
      workspacePath: string;
      head: string;
      baseline: string;
      hasNewCommit: boolean;
    } => ({
      workspacePath: WORKSPACE.path,
      head: WORKSPACE.baseCommit,
      baseline: WORKSPACE.baseCommit,
      hasNewCommit: false,
    });
    const fake = createFakeProcessFactory({ autoClose: false, pid: 515002 });
    const receipts: IdleCheckInfo[] = [];
    const transport = createCliTransport(createClaudeAdapter(), {
      factory: fake.factory,
      childProcessActivityProbe: probe,
      workspaceGitActivityProbe: () => gitProbe(),
    });

    const events = await collect(
      transport.spawn('没提交就安静', {
        timeoutMs: 5_000,
        idleTimeoutMs: 25,
        workspace: WORKSPACE,
        onIdleCheck: (info) => receipts.push(info),
      })
    );

    expect(fake.kills).toEqual(['SIGTERM']);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      type: 'error',
      code: 'idle_timeout',
      message: '连续 25ms 无输出，已终止进程',
    });
    expect(receipts.at(-1)).toMatchObject({ action: 'kill' });
  });

  test('③ git 探测不了（非仓库）：降级为原行为，照旧判死、不崩', async () => {
    const probe: ChildProcessActivityProbe = () => ({ rootAlive: true, activeChildren: 0 });
    const fake = createFakeProcessFactory({ autoClose: false, pid: 515003 });
    const transport = createCliTransport(createClaudeAdapter(), {
      factory: fake.factory,
      childProcessActivityProbe: probe,
      workspaceGitActivityProbe: () => null, // 探测不到（非仓库 / git 缺失 / 超时）
    });

    const events = await collect(
      transport.spawn('工作区不是仓库', {
        timeoutMs: 5_000,
        idleTimeoutMs: 25,
        workspace: WORKSPACE,
      })
    );

    expect(fake.kills).toEqual(['SIGTERM']);
    expect(events[0]).toMatchObject({ type: 'error', code: 'idle_timeout' });
  });

  test('③b git 探针抛错：降级为原行为，照旧判死、不崩', async () => {
    const probe: ChildProcessActivityProbe = () => ({ rootAlive: true, activeChildren: 0 });
    const fake = createFakeProcessFactory({ autoClose: false, pid: 515004 });
    const transport = createCliTransport(createClaudeAdapter(), {
      factory: fake.factory,
      childProcessActivityProbe: probe,
      workspaceGitActivityProbe: () => {
        throw new Error('git 炸了');
      },
    });

    const events = await collect(
      transport.spawn('探针炸了', {
        timeoutMs: 5_000,
        idleTimeoutMs: 25,
        workspace: WORKSPACE,
      })
    );

    expect(fake.kills).toEqual(['SIGTERM']);
    expect(events[0]).toMatchObject({ type: 'error', code: 'idle_timeout' });
  });

  test('⑤ 提交过一次 ≠ 永久豁免：提交变陈旧后照旧判死（R3 收紧的门禁钉子）', async () => {
    const probe: ChildProcessActivityProbe = () => ({ rootAlive: true, activeChildren: 0 });
    // 探针一直答「同一个新提交」：worker 提交过一块之后就卡住不动了。
    const gitProbe = (): {
      workspacePath: string;
      head: string;
      baseline: string;
      hasNewCommit: boolean;
    } => ({
      workspacePath: WORKSPACE.path,
      head: 'b'.repeat(40),
      baseline: WORKSPACE.baseCommit,
      hasNewCommit: true,
    });
    const fake = createFakeProcessFactory({ autoClose: false, pid: 515006 });
    const receipts: IdleCheckInfo[] = [];
    const transport = createCliTransport(createClaudeAdapter(), {
      factory: fake.factory,
      childProcessActivityProbe: probe,
      workspaceGitActivityProbe: () => gitProbe(),
    });

    jest.useFakeTimers();
    const pumping = collect(
      transport.spawn('提交完就卡住', {
        timeoutMs: 5_000,
        idleTimeoutMs: 30,
        workspace: WORKSPACE,
        onIdleCheck: (info) => receipts.push(info),
      })
    );
    await spinUntil(() => fake.calls.length === 1);

    // 前 4 个周期：那个提交还在**新鲜期**（累计静默 < 4 × 30ms 豁免预算）⇒ 继续顺延。
    await jest.advanceTimersByTimeAsync(120);
    expect(fake.kills).toEqual([]);
    expect(receipts.length).toBeGreaterThanOrEqual(4);
    expect(receipts.every((receipt) => receipt.action === 'exempt')).toBe(true);

    // 第 5 个周期：提交已陈旧（累计静默 ≥ 预算）⇒ **照旧判死** ——
    //   「提交过一次就永久豁免」是 R2 静态基线比对的洞，R3 堵死它（真挂死必须还能被杀）。
    await jest.advanceTimersByTimeAsync(30);
    expect(fake.kills).toEqual(['SIGTERM']);

    const events = await pumping;
    expect(events[0]).toMatchObject({ type: 'error', code: 'idle_timeout' });
    expect(receipts.at(-1)).toMatchObject({ action: 'kill' });
  });

  test('⑥ HEAD 相对上次观察前移：豁免顺延且静默窗重新计时（每交付一块就拿一个新窗口）', async () => {
    const probe: ChildProcessActivityProbe = () => ({ rootAlive: true, activeChildren: 0 });
    let head = 'b'.repeat(40);
    const gitProbe = (): {
      workspacePath: string;
      head: string;
      baseline: string;
      hasNewCommit: boolean;
    } => ({
      workspacePath: WORKSPACE.path,
      head,
      baseline: WORKSPACE.baseCommit,
      hasNewCommit: true,
    });
    const fake = createFakeProcessFactory({ autoClose: false, pid: 515007 });
    const receipts: IdleCheckInfo[] = [];
    const transport = createCliTransport(createClaudeAdapter(), {
      factory: fake.factory,
      childProcessActivityProbe: probe,
      workspaceGitActivityProbe: () => gitProbe(),
    });

    jest.useFakeTimers();
    const pumping = collect(
      transport.spawn('一块一块交付', {
        timeoutMs: 5_000,
        idleTimeoutMs: 100,
        workspace: WORKSPACE,
        onIdleCheck: (info) => receipts.push(info),
      })
    );
    await spinUntil(() => fake.calls.length === 1);

    // 第一个窗口到点：HEAD 相对派单基点前移 ⇒ 豁免顺延 + 重置静默窗。
    await jest.advanceTimersByTimeAsync(100);
    expect(receipts.at(-1)).toMatchObject({ action: 'exempt' });
    expect(receipts[0]!.silenceMs).toBeGreaterThanOrEqual(95);

    // worker 又交付一块（HEAD 相对**上次观察**前移）⇒ 再次豁免，且静默窗**重新**起算。
    head = 'c'.repeat(40);
    await jest.advanceTimersByTimeAsync(100);
    expect(receipts.at(-1)).toMatchObject({ action: 'exempt' });
    // 不重置的话这里会是 200ms（从最初记账起累计）—— 重置后重新从 ~100ms 起算。
    expect(receipts[1]!.silenceMs).toBeLessThanOrEqual(150);
    expect(fake.kills).toEqual([]);

    fake.pushStdout(JSON.stringify({ type: 'result', is_error: false }));
    fake.close(0);
    const events = await pumping;
    expect(events.some((event) => event.type === 'error')).toBe(false);
  });

  test('④ 没有挂载工作区（普通聊天）：根本不问 git，行为与改动前逐字一致', async () => {
    const probe: ChildProcessActivityProbe = () => ({ rootAlive: true, activeChildren: 0 });
    const fake = createFakeProcessFactory({ autoClose: false, pid: 515005 });
    let asked = 0;
    const transport = createCliTransport(createClaudeAdapter(), {
      factory: fake.factory,
      childProcessActivityProbe: probe,
      workspaceGitActivityProbe: () => {
        asked += 1;
        return null;
      },
    });

    const events = await collect(transport.spawn('普通聊天', { timeoutMs: 5_000, idleTimeoutMs: 25 }));

    expect(asked).toBe(0); // 增强缺席 ⇒ 一眼都不问 git
    expect(fake.kills).toEqual(['SIGTERM']);
    expect(events[0]).toMatchObject({
      type: 'error',
      code: 'idle_timeout',
      message: '连续 25ms 无输出，已终止进程',
    });
  });
});

describe('workspace-git-activity：提交比对口径', () => {
  test('HEAD ≠ 基点 ⇒ 有新提交；HEAD == 基点 ⇒ 没有新提交', () => {
    const head = 'b'.repeat(40);
    const probe = createWorkspaceGitActivityProbe({
      gitRunner: () => ({ status: 0, stdout: head + '\n' }),
    });
    expect(probe({ workspacePath: '/tmp/w', baseline: 'a'.repeat(40) })).toMatchObject({
      head,
      hasNewCommit: true,
    });
    expect(probe({ workspacePath: '/tmp/w', baseline: head })).toMatchObject({
      hasNewCommit: false,
    });
  });

  test('短基点是长 HEAD 的前缀 ⇒ 同一个提交（不算新提交）', () => {
    const head = 'abcdef1234567890'.repeat(2) + 'abcd';
    const probe = createWorkspaceGitActivityProbe({
      gitRunner: () => ({ status: 0, stdout: head }),
    });
    expect(probe({ workspacePath: '/tmp/w', baseline: 'abcdef1' })).toMatchObject({
      hasNewCommit: false,
    });
  });

  test('git 非零退出（非仓库）⇒ 探测不到（null）⇒ 降级为原行为', () => {
    const probe = createWorkspaceGitActivityProbe({
      gitRunner: () => ({ status: 128, stdout: 'fatal: not a git repository' }),
    });
    expect(probe({ workspacePath: '/tmp/w', baseline: 'a'.repeat(40) })).toBeNull();
  });

  test('git 被杀 / 不可用（status = null）⇒ 探测不到（null）', () => {
    const probe = createWorkspaceGitActivityProbe({
      gitRunner: () => ({ status: null, stdout: '' }),
    });
    expect(probe({ workspacePath: '/tmp/w', baseline: 'a'.repeat(40) })).toBeNull();
  });

  test('isSameCommit：短 sha 是长 sha 的前缀 ⇒ 同一个提交（runtime 增量判定同款口径）', () => {
    expect(isSameCommit('abcdef1', 'abcdef1234567890')).toBe(true);
    expect(isSameCommit('abcdef1', 'abcdef2234567890')).toBe(false);
    expect(isSameCommit('abc', 'abcdef1234567890')).toBe(false); // 短于 7 位不认前缀
    expect(isSameCommit('abc', 'abc')).toBe(true);
  });

  test('基点缺失 ⇒ 探测不到（null）：没有锚就不编造「没变」的结论', () => {
    const probe = createWorkspaceGitActivityProbe({
      gitRunner: () => ({ status: 0, stdout: 'b'.repeat(40) }),
    });
    expect(probe({ workspacePath: '/tmp/w', baseline: '   ' })).toBeNull();
  });
});

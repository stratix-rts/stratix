/**
 * 文件职责：**openclaw 型执行体的受理段（provision）快速失败护栏**单测（网关侧装配层）。
 *
 * 覆盖合同验收口径：
 *   ① 适用范围：只管 openclaw（dsh / kimi / claude-code 等逐字不变）；
 *   ② 真挂起路径：受理后零产出且三信号可读 ⇒ 短窗到点 ⇒ 中止本轮 ⇒ 合成
 *      error{code:'idle_timeout'}（死亡来源链 cat=provision_timeout、runId/seq 续编号、底层被 abort）；
 *   ③ 事件解除：accepted 后吐出 message ⇒ 永久停表，跨多个窗口静默也不重新判死；
 *   ④ 工作区证据（新提交 / 未提交改动）⇒ 永久解封 —— 12-27 反转实证钉（_4 的 51KB 未提交 diff）；
 *   ⑤ 会话事件流判活 ⇒ 永久解封，后续 stale 不再误判 provision 挂起；
 *   ⑥ 探针全读不到 ⇒ 不杀（宁可不杀不冤杀）；
 *   ⑦ 无 runId 形态（运行上下文未启用）正常透传；
 *   ⑧ 事件逐条原样透传（一次都不多不少）。
 *
 * 输入：假 transport（按剧本吐事件 / 挂起到被 abort）+ 注入的产出探针。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 不真拉 CLI —— 打桩 transport（测的是护栏包装层，不测 cli-transport 的进程生命周期）；
 *   2. 不碰真仓 / 真状态库 —— git / 脏状态 / 会话事件流探针一律注入假实现；
 *   3. 不用假钟 —— 短窗口（几十 ms）+ 真 setTimeout（与 model-request-timeout.test.ts 同款手法）。
 */

import type {
  SessionEventLivenessProbe,
  SpawnOptions,
  TaskWorkspaceSegment,
  TransportEvent,
  WorkspaceGitActivityProbe,
} from '../../../app/services/cli-transport/transport';
import type { TaskTransportPort } from '../../../app/services/task-service';

import {
  PROVISION_TIMEOUT_DEATH_CATEGORY,
  PROVISION_TIMEOUT_DEFAULT_MS,
  provisionTimeoutAppliesTo,
  wrapProvisionTimeoutTransport,
} from '../provision-timeout';

/** 挂载工作区段（假路径；探针全是注入的假实现，不碰真仓）。 */
const WORKSPACE: TaskWorkspaceSegment = {
  path: '/tmp/stratix-fake-worktree',
  branch: 'stratix/task_fake',
  baseCommit: '1111111111111111111111111111111111111111',
};

/** 假 transport 的一轮剧本。 */
type SpawnScript =
  /** 立刻吐这批事件然后收场。 */
  | { readonly kind: 'events'; readonly events: readonly TransportEvent[] }
  /**
   * **真挂起**（openclaw 缓冲通道的受理段挂起形态）：先吐 accepted（受理 ≠ 产出），
   *   然后一条输出事件都不吐，挂到被 abort 为止（收尸后吐「被人取消」的 error ——
   *   护栏到点后应当把它**吞掉**并改写成受理段超时终局）。
   */
  | { readonly kind: 'hang'; readonly runId?: string }
  /** 等一会儿再吐这批事件（模拟「慢但在产出 / 证据可读」）。 */
  | { readonly kind: 'delay'; readonly ms: number; readonly events: readonly TransportEvent[] }
  /**
   * **会话在推进、传输流静默**（12-27 反转实证形态：_4 / _8 的会话都在正常干活，
   *   Stratix 侧传输流零事件）：传输层回执「本轮生效的独占会话 id」，全程不吐输出事件，
   *   挂到 `hangMs` 或被 abort 为止；未被 abort ⇒ 照常 done 收场。
   * `reportLaunchSessionId` = false ⇒ 模拟「传输层没回执」（回执缺席 ⇒ 增强缺席 = 零行为变更）。
   */
  | {
      readonly kind: 'session-advancing';
      readonly launchSessionId: string;
      readonly hangMs: number;
      readonly reportLaunchSessionId?: boolean;
      readonly emitAccepted?: boolean;
    }
  /** 首个非 accepted 事件后继续静默，模拟长模型推理。 */
  | { readonly kind: 'output-then-idle'; readonly hangMs: number };

interface Call {
  readonly prompt: string;
  readonly options: SpawnOptions | undefined;
}

/** 造一条按剧本走的假 transport（记录每次 spawn 的入参）。 */
function fakeTransport(scripts: readonly SpawnScript[]): {
  readonly transport: TaskTransportPort;
  readonly calls: Call[];
} {
  const calls: Call[] = [];
  let index = 0;
  return {
    calls,
    transport: {
      spawn: (prompt: string, options?: SpawnOptions): AsyncIterable<TransportEvent> => ({
        async *[Symbol.asyncIterator](): AsyncIterator<TransportEvent> {
          calls.push({ prompt, options });
          const script = scripts[Math.min(index, scripts.length - 1)];
          index += 1;
          if (script.kind === 'events') {
            for (const event of script.events) yield event;
            return;
          }
          if (script.kind === 'delay') {
            await new Promise<void>((resolve) => {
              setTimeout(resolve, script.ms);
            });
            for (const event of script.events) yield event;
            return;
          }
          if (script.kind === 'output-then-idle') {
            yield {
              type: 'accepted',
              runId: 'run-output-then-idle',
              seq: 1,
              receipt: {
                status: 'accepted' as const,
                runId: 'run-output-then-idle',
                kind: 'openclaw' as const,
                binary: 'openclaw',
                startedAt: 0,
              },
            };
            yield { type: 'message', text: '开始干活', runId: 'run-output-then-idle', seq: 2 };
            const signal = options?.signal;
            await new Promise<void>((resolve) => {
              const timer = setTimeout(resolve, script.hangMs);
              signal?.addEventListener(
                'abort',
                () => {
                  clearTimeout(timer);
                  resolve();
                },
                { once: true },
              );
            });
            if (signal?.aborted === true) {
              yield { type: 'error', message: '调用被取消，已终止进程', code: 'aborted' };
              return;
            }
            yield { type: 'done', exitCode: 0, text: '干完了', sessionId: null };
            return;
          }
          if (script.kind === 'session-advancing') {
            if (script.emitAccepted === true) {
              yield {
                type: 'accepted',
                runId: 'run-session-advancing',
                seq: 1,
                receipt: {
                  status: 'accepted' as const,
                  runId: 'run-session-advancing',
                  kind: 'openclaw' as const,
                  binary: 'openclaw',
                  startedAt: 0,
                },
              };
            }
            // 传输层回执「本轮生效的独占会话 id」（= adapter 的 prepare 之后的那份）。
            if (script.reportLaunchSessionId !== false) {
              options?.onLaunchSessionId?.(script.launchSessionId);
            }
            const signal = options?.signal;
            await new Promise<void>((resolve) => {
              const timer = setTimeout(resolve, script.hangMs);
              signal?.addEventListener(
                'abort',
                () => {
                  clearTimeout(timer);
                  resolve();
                },
                { once: true },
              );
            });
            if (signal?.aborted === true) {
              yield { type: 'error', message: '调用被取消，已终止进程', code: 'aborted' };
              return;
            }
            yield { type: 'done', exitCode: 0, text: '干完了', sessionId: script.launchSessionId };
            return;
          }
          // —— 真挂起：accepted（受理 ≠ 产出）之后一条输出事件都没有，等 abort ——
          yield {
            type: 'accepted',
            ...(script.runId !== undefined ? { runId: script.runId, seq: 1 } : {}),
            receipt: {
              status: 'accepted' as const,
              runId: script.runId ?? 'run-unknown',
              kind: 'openclaw' as const,
              binary: 'openclaw',
              startedAt: 0,
            },
          };
          const signal = options?.signal;
          if (signal === undefined) {
            await new Promise<void>(() => {
              /* 没有信号 ⇒ 永不收尾（护栏不该走到这里） */
            });
            return;
          }
          await new Promise<void>((resolve) => {
            if (signal.aborted) {
              resolve();
              return;
            }
            signal.addEventListener('abort', () => resolve(), { once: true });
          });
          // 收尸后的终局：runtime 走的是「被人取消」口径（护栏到点会把它吞掉改写）。
          yield { type: 'error', message: '调用被取消，已终止进程', code: 'aborted' };
        },
      }),
    },
  };
}

/** 「读得到、但没有新提交」的工作区提交活性探针（零产出证据之一：读得到 ⇒ 可裁决）。 */
const NO_COMMIT_PROBE: WorkspaceGitActivityProbe = () => ({
  workspacePath: WORKSPACE.path,
  head: WORKSPACE.baseCommit,
  baseline: WORKSPACE.baseCommit,
  hasNewCommit: false,
});

/** 「读得到、且有新提交」的探针（= worker 在交付成果 ⇒ 有产出）。 */
const NEW_COMMIT_PROBE: WorkspaceGitActivityProbe = () => ({
  workspacePath: WORKSPACE.path,
  head: '2222222222222222222222222222222222222222',
  baseline: WORKSPACE.baseCommit,
  hasNewCommit: true,
});

/** 会话事件流探针：读不到（= 没有独占会话 id 时的常态）。 */
const NO_SESSION_PROBE: SessionEventLivenessProbe = () => null;

/**
 * 记录护栏问过哪个会话 id 的探针。
 *
 * `alive` = true  ⇒ 会话事件流**在推进**（最近事件就是此刻）⇒ ②级判活；
 * `alive` = false ⇒ 会话事件流**陈旧**（最近事件在十分钟前）⇒ 这一级不判活。
 */
function recordingSessionProbe(input: {
  readonly alive: boolean;
  readonly seen: string[];
}): SessionEventLivenessProbe {
  return (query) => {
    input.seen.push(query.launchSessionId ?? '');
    return {
      lastEventAtMs: input.alive ? Date.now() : Date.now() - 10 * 60 * 1000,
      source: 'openclaw-audit:/fake/openclaw.sqlite#' + (query.launchSessionId ?? ''),
    };
  };
}

/**
 * 断言「探活问的**只有**那一个会话 id」。
 *
 * why 不是「恰好问了一次」：护栏每拍（deadline）都重判一次（产出是可恢复的 ⇒ 不能一判死）
 *   ⇒ 探针会被问多次；钉的是「问的**是谁**」，不是「问了几次」。
 */
function expectOnlySession(seen: readonly string[], sessionId: string): void {
  expect(seen.length).toBeGreaterThan(0);
  expect(seen.every((asked) => asked === sessionId)).toBe(true);
}

describe('受理段快速失败护栏：适用范围', () => {
  it('只管 openclaw 型执行体（别的 kind 逐字不变）', () => {
    expect(provisionTimeoutAppliesTo('openclaw')).toBe(true);
    expect(provisionTimeoutAppliesTo('dsh')).toBe(false);
    expect(provisionTimeoutAppliesTo('kimi')).toBe(false);
    expect(provisionTimeoutAppliesTo('claude-code')).toBe(false);
    expect(provisionTimeoutAppliesTo('codex')).toBe(false);
    expect(provisionTimeoutAppliesTo('opencode')).toBe(false);
    expect(provisionTimeoutAppliesTo('minimax')).toBe(false);
    expect(provisionTimeoutAppliesTo('custom:abc')).toBe(false);
  });

  it('普通缺省窗口 120s（exec 专用窗口的装配回归见 task-execution-adapter-options）', () => {
    expect(PROVISION_TIMEOUT_DEFAULT_MS).toBe(120_000);
  });
});

describe('受理段快速失败护栏：真挂起 ⇒ 合成受理段超时终局', () => {
  it('受理后零产出且三信号可读 ⇒ 到点中止 ⇒ 合成 error{code:idle_timeout}（不重试、底层被 abort）', async () => {
    const { transport, calls } = fakeTransport([{ kind: 'hang', runId: 'run-1' }]);
    const logs: string[] = [];
    const wrapped = wrapProvisionTimeoutTransport(transport, {
      timeoutMs: 20,
      logger: (line) => logs.push(line),
      workspaceGitActivityProbe: NO_COMMIT_PROBE,
      workspaceDirtyProbe: () => '',
      sessionEventLivenessProbe: NO_SESSION_PROBE,
    });

    const out: TransportEvent[] = [];
    for await (const event of wrapped.spawn('干活', { workspace: WORKSPACE, runId: 'run-1' })) {
      out.push(event);
    }

    // 只 spawn 一轮（本护栏不重试 —— 重派改道比原地重试对）。
    expect(calls).toHaveLength(1);
    // 底层确实被 abort（进程树被中止）。
    expect(calls[0]?.options?.signal?.aborted).toBe(true);
    expect(logs.filter((line) => line.includes('timeout kind=openclaw window=20ms'))).toHaveLength(1);
    // 上送两条：accepted（受理事实——发生在受理那一刻，照常上送）+ 合成的受理段超时终局；
    //   「被人取消」的收尸 error 不上送（真相不是被取消，是受理段挂起）。
    expect(out).toHaveLength(2);
    expect(out[0]).toMatchObject({ type: 'accepted' });
    const failure = out[1];
    expect(failure).toMatchObject({ type: 'error', code: 'idle_timeout' });
    if (failure?.type !== 'error') throw new Error('应当是 error 事件');
    // 首句 = 受理段语义（与「跑到一半空闲超时」区分；引擎分类码仍按 空闲超时： 前缀反推）。
    expect(failure.message).toContain('执行体受理后未产出（provision 超时）');
    expect(failure.phase).toBe('launch');

    // 死亡来源链：cat = provision_timeout（死因分类走链，不走 code 词表）。
    const chain = JSON.parse(failure.deathChain ?? '{}') as {
      readonly cat?: string;
      readonly exit?: number;
      readonly timers?: string;
    };
    expect(chain.cat).toBe(PROVISION_TIMEOUT_DEATH_CATEGORY);
    expect(chain.exit).toBe(143);
    expect(chain.timers).toContain(`reason=${PROVISION_TIMEOUT_DEATH_CATEGORY}`);
    // 链要落在会话 step 的 200 码点预算里。
    expect((failure.deathChain ?? '').length).toBeLessThanOrEqual(200);

    // run 上下文续编号：accepted 是 seq 1 ⇒ 合成终局是 seq 2；runId 原样带上。
    expect(failure.runId).toBe('run-1');
    expect(failure.seq).toBe(2);
  });
});

describe('受理段快速失败护栏：per-task 窗口（@since task_1798591680085_7）', () => {
  it('spawn options 带正整数 provisionTimeoutMs ⇒ 优先于包装级 timeoutMs（60 生效，不是 20）', async () => {
    const { transport, calls } = fakeTransport([{ kind: 'hang', runId: 'run-pt-1' }]);
    const wrapped = wrapProvisionTimeoutTransport(transport, {
      timeoutMs: 20,
      workspaceGitActivityProbe: NO_COMMIT_PROBE,
      workspaceDirtyProbe: () => '',
      sessionEventLivenessProbe: NO_SESSION_PROBE,
    });

    const out: TransportEvent[] = [];
    for await (const event of wrapped.spawn('干活', {
      workspace: WORKSPACE,
      runId: 'run-pt-1',
      provisionTimeoutMs: 60,
    })) {
      out.push(event);
    }

    // 包装级 20ms 到点时窗口已被 per-task 60ms 接管 ⇒ 60ms 才合成终局（20ms 不杀）。
    expect(calls[0]?.options?.signal?.aborted).toBe(true);
    expect(out).toHaveLength(2);
    const failure = out[1];
    expect(failure).toMatchObject({ type: 'error', code: 'idle_timeout' });
    if (failure?.type !== 'error') throw new Error('应当是 error 事件');
    // 死因文案里的窗口 = per-task 60ms（不是包装级 20ms）。
    expect(failure.message).toContain('60ms 内三信号皆零');
  });

  it('包装级没给 timeoutMs ⇒ per-task 窗口独立生效（不依赖服务级缺省通道）', async () => {
    const { transport } = fakeTransport([{ kind: 'hang', runId: 'run-pt-2' }]);
    const wrapped = wrapProvisionTimeoutTransport(transport, {
      workspaceGitActivityProbe: NO_COMMIT_PROBE,
      workspaceDirtyProbe: () => '',
      sessionEventLivenessProbe: NO_SESSION_PROBE,
    });

    const out: TransportEvent[] = [];
    for await (const event of wrapped.spawn('干活', {
      workspace: WORKSPACE,
      runId: 'run-pt-2',
      provisionTimeoutMs: 25,
    })) {
      out.push(event);
    }

    expect(out).toHaveLength(2);
    const failure = out[1];
    expect(failure).toMatchObject({ type: 'error', code: 'idle_timeout' });
    if (failure?.type !== 'error') throw new Error('应当是 error 事件');
    expect(failure.message).toContain('25ms 内三信号皆零');
  });

  it('非法值（0 / 负数）回落包装级窗口（缺省口径：不抛错不打断派单链）', async () => {
    for (const illegal of [0, -5]) {
      const { transport } = fakeTransport([{ kind: 'hang', runId: `run-pt-3-${illegal}` }]);
      const wrapped = wrapProvisionTimeoutTransport(transport, {
        timeoutMs: 20,
        workspaceGitActivityProbe: NO_COMMIT_PROBE,
        workspaceDirtyProbe: () => '',
        sessionEventLivenessProbe: NO_SESSION_PROBE,
      });

      const out: TransportEvent[] = [];
      for await (const event of wrapped.spawn('干活', {
        workspace: WORKSPACE,
        runId: `run-pt-3-${illegal}`,
        provisionTimeoutMs: illegal,
      })) {
        out.push(event);
      }

      // 回落包装级 20ms ⇒ 合成终局文案里是 20ms（不是非法值本身）。
      expect(out).toHaveLength(2);
      const failure = out[1];
      expect(failure).toMatchObject({ type: 'error', code: 'idle_timeout' });
      if (failure?.type !== 'error') throw new Error('应当是 error 事件');
      expect(failure.message).toContain('20ms 内三信号皆零');
    }
  });

  it('exec 缺省 300000ms 下，显式 120000 / 240000 原样优先（观测定时器，不真等待）', async () => {
    const setIntervalSpy = jest.spyOn(global, 'setInterval');
    try {
      for (const provisionTimeoutMs of [undefined, 120_000, 240_000] as const) {
        const { transport } = fakeTransport([
          { kind: 'events', events: [{ type: 'done', exitCode: 0, text: '好了', sessionId: null }] },
        ]);
        const wrapped = wrapProvisionTimeoutTransport(transport, {
          timeoutMs: 300_000,
          workspaceGitActivityProbe: NO_COMMIT_PROBE,
          workspaceDirtyProbe: () => '',
          sessionEventLivenessProbe: NO_SESSION_PROBE,
        });
        const out: TransportEvent[] = [];
        for await (const event of wrapped.spawn('干活', {
          workspace: WORKSPACE,
          ...(provisionTimeoutMs !== undefined ? { provisionTimeoutMs } : {}),
        })) {
          out.push(event);
        }
        expect(out).toHaveLength(1);
      }
      expect(setIntervalSpy.mock.calls.map((call) => call[1])).toEqual([300_000, 120_000, 240_000]);
    } finally {
      setIntervalSpy.mockRestore();
    }
  });

  it('缺省（spawn options 不带键）⇒ 包装级窗口原样生效（服务级缺省通道零变化）', async () => {
    const { transport } = fakeTransport([{ kind: 'hang', runId: 'run-pt-4' }]);
    const wrapped = wrapProvisionTimeoutTransport(transport, {
      timeoutMs: 20,
      workspaceGitActivityProbe: NO_COMMIT_PROBE,
      workspaceDirtyProbe: () => '',
      sessionEventLivenessProbe: NO_SESSION_PROBE,
    });

    const out: TransportEvent[] = [];
    for await (const event of wrapped.spawn('干活', { workspace: WORKSPACE, runId: 'run-pt-4' })) {
      out.push(event);
    }

    expect(out).toHaveLength(2);
    const failure = out[1];
    expect(failure).toMatchObject({ type: 'error', code: 'idle_timeout' });
    if (failure?.type !== 'error') throw new Error('应当是 error 事件');
    expect(failure.message).toContain('20ms 内三信号皆零');
  });
});

describe('受理段快速失败护栏：健康路径零回归', () => {
  it('预热 spawn 不带工作区 ⇒ 不武装，也不读取产出探针', async () => {
    const { transport, calls } = fakeTransport([
      { kind: 'delay', ms: 60, events: [{ type: 'done', exitCode: 0, text: '预热完成', sessionId: null }] },
    ]);
    const wrapped = wrapProvisionTimeoutTransport(transport, {
      timeoutMs: 20,
      workspaceGitActivityProbe: () => {
        throw new Error('预热不该读取 git 探针');
      },
      workspaceDirtyProbe: () => {
        throw new Error('预热不该读取脏状态探针');
      },
      sessionEventLivenessProbe: NO_SESSION_PROBE,
    });

    const out: TransportEvent[] = [];
    for await (const event of wrapped.spawn('预热')) out.push(event);

    expect(calls[0]?.options?.signal?.aborted).toBe(false);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ type: 'done', exitCode: 0 });
  });

  it('事故形态：首拍会话 alive 后跨拍变 stale、工作区干净，也已永久解封', async () => {
    const { transport, calls } = fakeTransport([
      {
        kind: 'session-advancing',
        launchSessionId: '0940575e-fake',
        hangMs: 110,
        emitAccepted: true,
      },
    ]);
    let sessionQueries = 0;
    const wrapped = wrapProvisionTimeoutTransport(transport, {
      timeoutMs: 20,
      workspaceGitActivityProbe: NO_COMMIT_PROBE,
      workspaceDirtyProbe: () => '',
      sessionEventLivenessProbe: (query) => {
        sessionQueries += 1;
        return {
          lastEventAtMs: sessionQueries === 1 ? Date.now() : Date.now() - 10 * 60 * 1000,
          source: `openclaw-audit:/fake/openclaw.sqlite#${query.launchSessionId ?? ''}`,
        };
      },
    });

    const out: TransportEvent[] = [];
    for await (const event of wrapped.spawn('干活', { workspace: WORKSPACE })) out.push(event);

    expect(sessionQueries).toBe(1);
    expect(calls[0]?.options?.signal?.aborted).toBe(false);
    expect(out).toHaveLength(2);
    expect(out[0]).toMatchObject({ type: 'accepted' });
    expect(out[1]).toMatchObject({ type: 'done', exitCode: 0 });
  });

  it('事故形态：首拍工作区有改动后恢复干净，也已永久解封', async () => {
    const { transport, calls } = fakeTransport([
      {
        kind: 'session-advancing',
        launchSessionId: 'workspace-release',
        hangMs: 110,
        emitAccepted: true,
      },
    ]);
    let dirtyQueries = 0;
    const wrapped = wrapProvisionTimeoutTransport(transport, {
      timeoutMs: 20,
      workspaceGitActivityProbe: NO_COMMIT_PROBE,
      workspaceDirtyProbe: () => {
        dirtyQueries += 1;
        return dirtyQueries === 1 ? ' M src/a.ts' : '';
      },
      sessionEventLivenessProbe: recordingSessionProbe({ alive: false, seen: [] }),
    });

    const out: TransportEvent[] = [];
    for await (const event of wrapped.spawn('干活', { workspace: WORKSPACE })) out.push(event);

    expect(dirtyQueries).toBe(1);
    expect(calls[0]?.options?.signal?.aborted).toBe(false);
    expect(out).toHaveLength(2);
    expect(out[0]).toMatchObject({ type: 'accepted' });
    expect(out[1]).toMatchObject({ type: 'done', exitCode: 0 });
  });

  it('首个非 accepted 事件一次性解封：跨多个窗口静默也不重新武装', async () => {
    const { transport, calls } = fakeTransport([{ kind: 'output-then-idle', hangMs: 110 }]);
    const wrapped = wrapProvisionTimeoutTransport(transport, {
      timeoutMs: 20,
      workspaceGitActivityProbe: NO_COMMIT_PROBE,
      workspaceDirtyProbe: () => '',
      sessionEventLivenessProbe: NO_SESSION_PROBE,
    });

    const out: TransportEvent[] = [];
    for await (const event of wrapped.spawn('干活', { workspace: WORKSPACE })) out.push(event);

    expect(calls[0]?.options?.signal?.aborted).toBe(false);
    expect(out.map((event) => event.type)).toEqual(['accepted', 'message', 'done']);
    expect(out[2]).toMatchObject({ exitCode: 0, text: '干完了' });
  });

  it('accepted 后吐出 message ⇒ 计时解除，事件逐条透传，无合成终局', async () => {
    const events: TransportEvent[] = [
      { type: 'accepted', runId: 'run-2', seq: 1, receipt: { status: 'accepted', runId: 'run-2', kind: 'openclaw', binary: 'openclaw', startedAt: 0 } },
      { type: 'message', text: '开始干活' },
      { type: 'done', exitCode: 0, text: '干完了', sessionId: null },
    ];
    const { transport, calls } = fakeTransport([{ kind: 'events', events }]);
    const wrapped = wrapProvisionTimeoutTransport(transport, {
      timeoutMs: 20,
      workspaceGitActivityProbe: NO_COMMIT_PROBE,
      workspaceDirtyProbe: () => '',
      sessionEventLivenessProbe: NO_SESSION_PROBE,
    });

    const out: TransportEvent[] = [];
    for await (const event of wrapped.spawn('干活', { workspace: WORKSPACE, runId: 'run-2' })) {
      out.push(event);
    }

    expect(out).toEqual(events);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.options?.signal?.aborted).toBe(false);
  });

  it('工作区有新提交 ⇒ 不判超时，本轮照常收场（12-27 反转实证钉：_4 交付过 51KB diff）', async () => {
    const { transport } = fakeTransport([
      { kind: 'delay', ms: 120, events: [{ type: 'done', exitCode: 0, text: '好了', sessionId: null }] },
    ]);
    const wrapped = wrapProvisionTimeoutTransport(transport, {
      timeoutMs: 20,
      workspaceGitActivityProbe: NEW_COMMIT_PROBE,
      workspaceDirtyProbe: () => '',
      sessionEventLivenessProbe: NO_SESSION_PROBE,
    });

    const out: TransportEvent[] = [];
    for await (const event of wrapped.spawn('干活', { workspace: WORKSPACE })) out.push(event);

    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ type: 'done' });
  });

  it('工作区有未提交改动 ⇒ 不判超时（worker 在动文件 = 在干活）', async () => {
    const { transport } = fakeTransport([
      { kind: 'delay', ms: 120, events: [{ type: 'done', exitCode: 0, text: '好了', sessionId: null }] },
    ]);
    let dirtyQueried = 0;
    const wrapped = wrapProvisionTimeoutTransport(transport, {
      timeoutMs: 20,
      workspaceGitActivityProbe: NO_COMMIT_PROBE,
      workspaceDirtyProbe: (input) => {
        dirtyQueried += 1;
        expect(input.workspacePath).toBe(WORKSPACE.path);
        return ' M src/a.ts\n?? src/b.ts';
      },
      sessionEventLivenessProbe: NO_SESSION_PROBE,
    });

    const out: TransportEvent[] = [];
    for await (const event of wrapped.spawn('干活', { workspace: WORKSPACE })) out.push(event);

    expect(dirtyQueried).toBeGreaterThan(0);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ type: 'done' });
  });

  it('会话事件流判活 ⇒ 不杀（12-26/12-27 教训钉：问的是生效的独占会话 id）', async () => {
    const seen: string[] = [];
    const { transport } = fakeTransport([
      { kind: 'session-advancing', launchSessionId: '670e32a2-fake', hangMs: 120 },
    ]);
    const wrapped = wrapProvisionTimeoutTransport(transport, {
      timeoutMs: 20,
      workspaceGitActivityProbe: NO_COMMIT_PROBE,
      workspaceDirtyProbe: () => '',
      sessionEventLivenessProbe: recordingSessionProbe({ alive: true, seen }),
    });

    const out: TransportEvent[] = [];
    for await (const event of wrapped.spawn('干活', { workspace: WORKSPACE })) out.push(event);

    // 探活问的必须是传输层回执的那份生效 id（不是调用方给的 null）。
    expectOnlySession(seen, '670e32a2-fake');
    // 传输流全程零事件（缓冲通道的健康形态），会话在推进 ⇒ 不杀 ⇒ 照常 done 收场。
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ type: 'done', exitCode: 0 });
  });
});

describe('受理段快速失败护栏：证据不可读 ⇒ 不杀（宁可不杀不冤杀）', () => {
  it('unreadable 只顺延当前拍，不解封；后续可读且零产出仍判死', async () => {
    const { transport, calls } = fakeTransport([
      {
        kind: 'session-advancing',
        launchSessionId: 'unreadable-then-readable',
        hangMs: 110,
        reportLaunchSessionId: false,
        emitAccepted: true,
      },
    ]);
    let gitQueries = 0;
    let dirtyQueries = 0;
    const wrapped = wrapProvisionTimeoutTransport(transport, {
      timeoutMs: 20,
      workspaceGitActivityProbe: () => {
        gitQueries += 1;
        return gitQueries === 1
          ? null
          : NO_COMMIT_PROBE({ workspacePath: WORKSPACE.path, baseline: WORKSPACE.baseCommit });
      },
      workspaceDirtyProbe: () => {
        dirtyQueries += 1;
        return dirtyQueries === 1 ? null : '';
      },
      sessionEventLivenessProbe: NO_SESSION_PROBE,
    });

    const out: TransportEvent[] = [];
    for await (const event of wrapped.spawn('干活', { workspace: WORKSPACE })) out.push(event);

    expect(gitQueries).toBe(2);
    expect(dirtyQueries).toBe(2);
    expect(calls[0]?.options?.signal?.aborted).toBe(true);
    expect(out).toHaveLength(2);
    expect(out[0]).toMatchObject({ type: 'accepted' });
    expect(out[1]).toMatchObject({ type: 'error', code: 'idle_timeout' });
  });

  it('探针全读不到（git null / dirty null / 无会话 id）⇒ 静默也不判死，照常收场', async () => {
    const { transport, calls } = fakeTransport([
      { kind: 'session-advancing', launchSessionId: 'no-report', hangMs: 100, reportLaunchSessionId: false },
    ]);
    const wrapped = wrapProvisionTimeoutTransport(transport, {
      timeoutMs: 20,
      workspaceGitActivityProbe: () => null,
      workspaceDirtyProbe: () => null,
      sessionEventLivenessProbe: NO_SESSION_PROBE,
    });

    const out: TransportEvent[] = [];
    for await (const event of wrapped.spawn('干活', { workspace: WORKSPACE })) out.push(event);

    // 到点过（20ms < 100ms）但证据不可读 ⇒ 不杀：底层没被 abort，done 原样上送。
    expect(calls[0]?.options?.signal?.aborted).toBe(false);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ type: 'done', exitCode: 0 });
  });
});

describe('受理段快速失败护栏：透传保真', () => {
  it('无 runId 形态（运行上下文未启用）正常透传', async () => {
    const events: TransportEvent[] = [
      { type: 'session', sessionId: 'sess_1' },
      { type: 'message', text: '干活中' },
      { type: 'done', exitCode: 0, text: '干完了', sessionId: 'sess_1' },
    ];
    const { transport, calls } = fakeTransport([{ kind: 'events', events }]);
    const wrapped = wrapProvisionTimeoutTransport(transport, {
      timeoutMs: 20,
      workspaceGitActivityProbe: NO_COMMIT_PROBE,
      workspaceDirtyProbe: () => '',
      sessionEventLivenessProbe: NO_SESSION_PROBE,
    });

    const out: TransportEvent[] = [];
    for await (const event of wrapped.spawn('干活', { workspace: WORKSPACE })) out.push(event);

    expect(out).toEqual(events);
    expect(calls).toHaveLength(1);
  });

  it('逐条原样透传（accepted / session / tool_use / tool_result / message / done，一次都不多不少）', async () => {
    const events: TransportEvent[] = [
      { type: 'accepted', runId: 'run-8', seq: 1, receipt: { status: 'accepted', runId: 'run-8', kind: 'openclaw', binary: 'openclaw', startedAt: 0 } },
      { type: 'session', sessionId: 'sess_8', runId: 'run-8', seq: 2 },
      { type: 'tool_use', tool: 'exec', input: { cmd: 'ls' }, runId: 'run-8', seq: 3 },
      { type: 'tool_result', tool: 'exec', text: 'ok', runId: 'run-8', seq: 4 },
      { type: 'message', text: '干完了', runId: 'run-8', seq: 5 },
      { type: 'done', exitCode: 0, text: '干完了', sessionId: 'sess_8', runId: 'run-8', seq: 6 },
    ];
    const { transport, calls } = fakeTransport([{ kind: 'events', events }]);
    const wrapped = wrapProvisionTimeoutTransport(transport, {
      timeoutMs: 20,
      workspaceGitActivityProbe: NO_COMMIT_PROBE,
      workspaceDirtyProbe: () => '',
      sessionEventLivenessProbe: NO_SESSION_PROBE,
    });

    const out: TransportEvent[] = [];
    for await (const event of wrapped.spawn('干活', { workspace: WORKSPACE, runId: 'run-8' })) {
      out.push(event);
    }

    expect(out).toEqual(events);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.options?.signal?.aborted).toBe(false);
  });
});

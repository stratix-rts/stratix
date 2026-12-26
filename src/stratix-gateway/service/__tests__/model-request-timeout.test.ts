/**
 * 文件职责：**openclaw 型执行体的模型请求级超时护栏**单测（网关侧装配层）。
 *
 * 覆盖合同验收口径：
 *   ① 请求级超时（到点且零产出 ⇒ 中止）+ **1 次重试**；
 *   ② 重试仍超时 ⇒ 主动 fail-fast（error 事件 + 死亡来源链 cat=model_request_timeout）；
 *   ③ 预热已超时中止过（降级信号）⇒ fail-fast **不重试**（不进第二次执行）且**明确记因**；
 *   ④ **健康路径零回归**（事件流逐条原样上送，一次都不多不少）。
 *
 * 输入：假 transport（按脚本吐事件 / 挂起到被 abort）+ 注入的产出探针。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 不真拉 CLI —— 打桩 transport（测的是护栏包装层，不测 cli-transport 的进程生命周期）；
 *   2. 不碰真仓 —— git 活性 / 脏状态探针一律注入假实现。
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
  MODEL_REQUEST_TIMEOUT_DEATH_CATEGORY,
  MODEL_REQUEST_TIMEOUT_DEFAULT_MS,
  modelRequestTimeoutAppliesTo,
  resolveModelRequestWindowMs,
  wrapModelRequestTimeoutTransport,
} from '../model-request-timeout';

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
  /** 挂住不动，直到被 abort（模拟模型请求挂起）。 */
  | { readonly kind: 'hang' }
  /** 等一会儿再吐这批事件（模拟「慢但在产出」）。 */
  | { readonly kind: 'delay'; readonly ms: number; readonly events: readonly TransportEvent[] }
  /**
   * **会话在推进、但桥不转发**（真机事故形态 @since task_1798275970352_96）：
   *   传输层回执一个「本轮生效的独占会话 id」（模拟 adapter 的 `prepare` 种出 uuid），
   *   全程**不吐任何输出事件**（openclaw 是缓冲通道：stdout 到进程退出才吐），
   *   挂到 `hangMs` 或被 abort 为止。
   *
   * `reportLaunchSessionId` = false ⇒ 模拟「传输层没回执」（回执缺席 ⇒ 增强缺席 = 零行为变更）。
   */
  | {
      readonly kind: 'session-advancing';
      readonly launchSessionId: string;
      readonly hangMs: number;
      readonly reportLaunchSessionId?: boolean;
    };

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
          if (script.kind === 'session-advancing') {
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
              // 收尸后的终局：runtime 走的是「被人取消」口径（护栏会把它改写成超时终局）。
              yield { type: 'error', message: '调用被取消，已终止进程', code: 'aborted' };
              return;
            }
            yield { type: 'done', exitCode: 0, text: '干完了', sessionId: script.launchSessionId };
            return;
          }
          // 挂起：等 abort（护栏到点会 abort）。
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
          // 收尸后的终局：runtime 走的是「被人取消」口径（护栏会把它改写成超时终局）。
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

/** 「读得到、且有���提交」的探针（= worker 在交付成果 ⇒ 有产出）。 */
const NEW_COMMIT_PROBE: WorkspaceGitActivityProbe = () => ({
  workspacePath: WORKSPACE.path,
  head: '2222222222222222222222222222222222222222',
  baseline: WORKSPACE.baseCommit,
  hasNewCommit: true,
});

/** 会话事件流探针：读不到（= 没有独占会话 id 时的常态）。 */
const NO_SESSION_PROBE: SessionEventLivenessProbe = () => null;

/**
 * 记录护栏问过哪个会话 id 的探针（@since task_1798275970352_96）。
 *
 * `alive` = true  ⇒ 会话事件流**在推进**（最近事件就是此刻）⇒ ②级判活；
 * `alive` = false ⇒ 会话事件流**陈旧**（最近事件在十分钟前）⇒ ②级判死（真死路径）。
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
 * 断言「④号信号问的**只有**那一个会话 id」。
 *
 * why 不是「恰好问了一次」：护栏每拍（deadline）都重判一次（产出是可恢复的 ⇒ 不能一判死）
 *   ⇒ 探针会被问多次；钉的是「问的**是谁**」，不是「问了几次」。
 */
function expectOnlySession(seen: readonly string[], sessionId: string): void {
  expect(seen.length).toBeGreaterThan(0);
  expect(seen.every((asked) => asked === sessionId)).toBe(true);
}

describe('模型请求级超时护栏：适用范围', () => {
  it('只管 openclaw 型执行体（别的 kind 逐字不变）', () => {
    expect(modelRequestTimeoutAppliesTo('openclaw')).toBe(true);
    expect(modelRequestTimeoutAppliesTo('claude-code')).toBe(false);
    expect(modelRequestTimeoutAppliesTo('dsh')).toBe(false);
    expect(modelRequestTimeoutAppliesTo('kimi')).toBe(false);
  });

  it('请求级窗口：命中车道取车道自己的窗口，没命中车道用缺省 180s', () => {
    const laneRules = [
      {
        lane: 'qwen',
        agentKinds: ['openclaw' as const],
        modelKeywords: ['qwen'],
        capacity: 1,
        idleTimeoutMs: 360_000,
      },
    ];
    expect(
      resolveModelRequestWindowMs({
        baseTimeoutMs: MODEL_REQUEST_TIMEOUT_DEFAULT_MS,
        model: 'qwen-max',
        agentKind: 'openclaw',
        laneRules,
      }),
    ).toBe(360_000);
    expect(
      resolveModelRequestWindowMs({
        baseTimeoutMs: MODEL_REQUEST_TIMEOUT_DEFAULT_MS,
        model: 'glm-5.4',
        agentKind: 'openclaw',
        laneRules,
      }),
    ).toBe(MODEL_REQUEST_TIMEOUT_DEFAULT_MS);
  });
});

describe('模型请求级超时护栏：健康路径零回归', () => {
  it('正常产出 ⇒ 事件流逐条原样上送，一次都不多不少', async () => {
    const events: TransportEvent[] = [
      { type: 'session', sessionId: 'sess_1' },
      { type: 'message', text: '干活中' },
      { type: 'done', exitCode: 0, text: '干完了', sessionId: 'sess_1' },
    ];
    const { transport, calls } = fakeTransport([{ kind: 'events', events }]);
    const wrapped = wrapModelRequestTimeoutTransport(transport, {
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

  it('有产出证据（工作区新提交）⇒ 不判超时，本轮照常收场', async () => {
    const { transport } = fakeTransport([
      { kind: 'delay', ms: 120, events: [{ type: 'done', exitCode: 0, text: '好了', sessionId: null }] },
    ]);
    const wrapped = wrapModelRequestTimeoutTransport(transport, {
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
});

describe('模型请求级超时护栏：挂起 ⇒ 重试一次 ⇒ 主动 fail-fast', () => {
  it('挂起 ⇒ 中止本轮 ⇒ 重试一次 ⇒ 仍挂起 ⇒ 上送一条带死亡来源链的 error', async () => {
    const { transport, calls } = fakeTransport([{ kind: 'hang' }]);
    const wrapped = wrapModelRequestTimeoutTransport(transport, {
      timeoutMs: 20,
      workspaceGitActivityProbe: NO_COMMIT_PROBE,
      workspaceDirtyProbe: () => '',
      sessionEventLivenessProbe: NO_SESSION_PROBE,
    });

    const out: TransportEvent[] = [];
    for await (const event of wrapped.spawn('干活', { workspace: WORKSPACE })) out.push(event);

    // 首轮 + 1 次重试 = 两轮 spawn（不多不少）。
    expect(calls).toHaveLength(2);
    expect(out).toHaveLength(1);
    const failure = out[0];
    expect(failure).toMatchObject({ type: 'error', code: 'timeout' });
    if (failure?.type !== 'error') throw new Error('应当是 error 事件');
    expect(failure.message).toContain('模型请求超时');
    expect(failure.message).toContain('重试');

    // 死亡来源链：cat = model_request_timeout（合同验收②的「死因分类」）。
    const chain = JSON.parse(failure.deathChain ?? '{}') as {
      readonly cat?: string;
      readonly exit?: number;
      readonly timers?: string;
    };
    expect(chain.cat).toBe(MODEL_REQUEST_TIMEOUT_DEATH_CATEGORY);
    expect(chain.exit).toBe(143);
    expect(chain.timers).toContain(`reason=${MODEL_REQUEST_TIMEOUT_DEATH_CATEGORY}`);
    // 链要落在会话 step 的 200 码点预算里。
    expect((failure.deathChain ?? '').length).toBeLessThanOrEqual(200);
  });

  it('挂起 ⇒ 重试这一轮成功 ⇒ 照常上送成功事件（不产生失败终局）', async () => {
    const { transport, calls } = fakeTransport([
      { kind: 'hang' },
      { kind: 'events', events: [{ type: 'message', text: '好了' }, { type: 'done', exitCode: 0, text: '好了', sessionId: null }] },
    ]);
    const wrapped = wrapModelRequestTimeoutTransport(transport, {
      timeoutMs: 20,
      workspaceGitActivityProbe: NO_COMMIT_PROBE,
      workspaceDirtyProbe: () => '',
      sessionEventLivenessProbe: NO_SESSION_PROBE,
    });

    const out: TransportEvent[] = [];
    for await (const event of wrapped.spawn('干活', { workspace: WORKSPACE })) out.push(event);

    expect(calls).toHaveLength(2);
    expect(out.map((event) => event.type)).toEqual(['message', 'done']);
  });

  it('重试**不续**上一轮那可能已经挂死的会话（新会话重发同一条 prompt）', async () => {
    const { transport, calls } = fakeTransport([{ kind: 'hang' }]);
    const wrapped = wrapModelRequestTimeoutTransport(transport, {
      timeoutMs: 20,
      workspaceGitActivityProbe: NO_COMMIT_PROBE,
      workspaceDirtyProbe: () => '',
      sessionEventLivenessProbe: NO_SESSION_PROBE,
    });

    for await (const _event of wrapped.spawn('干活', { workspace: WORKSPACE, sessionId: 'sess_old' })) {
      /* 跑完即可 */
    }

    expect(calls[0]?.options?.sessionId).toBe('sess_old');
    expect(calls[1]?.options?.sessionId).toBeNull();
    expect(calls[1]?.prompt).toBe('干活');
  });
});

describe('模型请求级超时护栏：预热降级信号（合同验收③）', () => {  it('预热 ping 没拿到回复 ⇒ 后续请求超时不重试（不进第二次执行）且明确记因', async () => {
    const { transport, calls } = fakeTransport([
      // 预热探针：报败（没有 message 事件 ⇒ 降级信号置位）。
      { kind: 'events', events: [{ type: 'error', message: '预热 ping 失败：端点不可达', code: 'cli_error' }] },
      // 正式执行：挂起。
      { kind: 'hang' },
    ]);
    const wrapped = wrapModelRequestTimeoutTransport(transport, {
      timeoutMs: 20,
      preheatPingPrompts: ['只回一个字「好」，不要做任何别的事。'],
      workspaceGitActivityProbe: NO_COMMIT_PROBE,
      workspaceDirtyProbe: () => '',
      sessionEventLivenessProbe: NO_SESSION_PROBE,
    });

    // ① 预热探针（ping 提示词）。
    for await (const _event of wrapped.spawn('只回一个字「好」，不要做任何别的事。', {})) {
      /* 跑完即可 */
    }
    // ② 正式执行。
    const out: TransportEvent[] = [];
    for await (const event of wrapped.spawn('干活', { workspace: WORKSPACE })) out.push(event);

    // 预热 1 轮 + 正式 1 轮（**没有**重试那一轮）。
    expect(calls).toHaveLength(2);
    expect(out).toHaveLength(1);
    const failure = out[0];
    if (failure?.type !== 'error') throw new Error('应当是 error 事件');
    expect(failure.code).toBe('timeout');
    expect(failure.message).toContain('模型请求超时');
    expect(failure.message).toContain('预热');
    expect(failure.message).toContain('不再重试');
  });
});

// ============================================================================
// ④号信号「会话事件推进」必须接的是**真实执行会话**
// （@since task_1798275970352_96 · 真机事故 task_1798268852485_80 的修复单）
// ============================================================================

describe('模型请求级超时护栏：会话事件推进必须来自真实执行会话', () => {
  it('子会话持续推进但桥不转发 ⇒ 不得判超时（本轮照常收场）', async () => {
    // 真机事故形态：openclaw 是缓冲通道 ⇒ stdout 一个字节都不吐；
    //   而子会话在 openclaw 状态库里持续写活动事件（实测每 4–13s 一条）⇒
    //   修复前的护栏拿不到「本轮生效的会话 id」⇒ ④号信号整级缺席 ⇒
    //   180s 零产出 ⇒ 把一个正在读文件的健康 worker 判死。
    const seen: string[] = [];
    const { transport } = fakeTransport([
      { kind: 'session-advancing', launchSessionId: 'sess_planted_1', hangMs: 150 },
    ]);
    const wrapped = wrapModelRequestTimeoutTransport(transport, {
      timeoutMs: 30,
      workspaceGitActivityProbe: NO_COMMIT_PROBE,
      workspaceDirtyProbe: () => '',
      sessionEventLivenessProbe: recordingSessionProbe({ alive: true, seen }),
    });

    const out: TransportEvent[] = [];
    for await (const event of wrapped.spawn('干活', { workspace: WORKSPACE })) out.push(event);

    // 不得出现超时终局；本轮照常收场。
    expect(out.map((event) => event.type)).toEqual(['done']);
    // 且 ④号信号问的必须是**传输层回执的那份**会话 id（不是调用方给的 null）。
    expectOnlySession(seen, 'sess_planted_1');
  });

  it('确无会话推进 ⇒ 仍按现行超时 fail-fast（真死路径零放宽）', async () => {
    const seen: string[] = [];
    const { transport, calls } = fakeTransport([
      { kind: 'session-advancing', launchSessionId: 'sess_dead_1', hangMs: 10_000 },
    ]);
    const wrapped = wrapModelRequestTimeoutTransport(transport, {
      timeoutMs: 30,
      workspaceGitActivityProbe: NO_COMMIT_PROBE,
      workspaceDirtyProbe: () => '',
      sessionEventLivenessProbe: recordingSessionProbe({ alive: false, seen }),
    });

    const out: TransportEvent[] = [];
    for await (const event of wrapped.spawn('干活', { workspace: WORKSPACE })) out.push(event);

    // 首轮 + 1 次重试 = 两轮 spawn；终局是带死亡来源链的 timeout error。
    expect(calls).toHaveLength(2);
    expect(out).toHaveLength(1);
    const failure = out[0];
    if (failure?.type !== 'error') throw new Error('应当是 error 事件');
    expect(failure.code).toBe('timeout');
    expect(failure.message).toContain('模型请求超时');
    const chain = JSON.parse(failure.deathChain ?? '{}') as { readonly cat?: string };
    expect(chain.cat).toBe(MODEL_REQUEST_TIMEOUT_DEATH_CATEGORY);
    // ④号信号确实被问了（问的是本轮那份会话 id），且答「不推进」⇒ 判死。
    expectOnlySession(seen, 'sess_dead_1');
  });

  it('没有独占会话 id ⇒ ④号信号整级缺席（不是「问了没推进」）⇒ 照旧 fail-fast', async () => {
    // 这正是事故那次的形状：护栏拿不到 id ⇒ 连探针都没问 ⇒
    //   只剩「输出事件 / 工作区变更」两个信号 ⇒ 零产出 ⇒ 判死。
    // 修复**不许**顺带把这一格放宽（fail closed 逐字不变）。
    const seen: string[] = [];
    const { transport, calls } = fakeTransport([{ kind: 'hang' }]);
    const wrapped = wrapModelRequestTimeoutTransport(transport, {
      timeoutMs: 30,
      workspaceGitActivityProbe: NO_COMMIT_PROBE,
      workspaceDirtyProbe: () => '',
      sessionEventLivenessProbe: recordingSessionProbe({ alive: true, seen }),
    });

    const out: TransportEvent[] = [];
    for await (const event of wrapped.spawn('干活', { workspace: WORKSPACE })) out.push(event);

    expect(calls).toHaveLength(2);
    expect(out).toHaveLength(1);
    const failure = out[0];
    if (failure?.type !== 'error') throw new Error('应当是 error 事件');
    expect(failure.code).toBe('timeout');
    // 探针一次都没被问（没有会话 id ⇒ 这一级压根不存在）。
    expect(seen).toEqual([]);
  });

  it('重试那一轮是新会话 ⇒ ④号信号必须跟着换到新会话 id', async () => {
    const seen: string[] = [];
    const { transport, calls } = fakeTransport([
      // 首轮：没有独占会话 id ⇒ 判死 ⇒ 触发重试。
      { kind: 'hang' },
      // 重试：传输层回执**新**会话 id（重试不续上一轮的会话）。
      { kind: 'session-advancing', launchSessionId: 'sess_planted_2', hangMs: 150 },
    ]);
    const wrapped = wrapModelRequestTimeoutTransport(transport, {
      timeoutMs: 30,
      workspaceGitActivityProbe: NO_COMMIT_PROBE,
      workspaceDirtyProbe: () => '',
      sessionEventLivenessProbe: recordingSessionProbe({ alive: true, seen }),
    });

    const out: TransportEvent[] = [];
    for await (const event of wrapped.spawn('干活', { workspace: WORKSPACE })) out.push(event);

    expect(calls).toHaveLength(2);
    // 重试那一轮照常收场（不产生失败终局）。
    expect(out.map((event) => event.type)).toEqual(['done']);
    // ④号信号问的是重试那一轮自己的会话 id。
    expectOnlySession(seen, 'sess_planted_2');
  });

  it('调用方自己给了会话 id ⇒ 没有回执也照样用它（回执是补充，不是替代）', async () => {
    const seen: string[] = [];
    const { transport } = fakeTransport([
      {
        kind: 'session-advancing',
        launchSessionId: 'sess_never_reported',
        hangMs: 150,
        reportLaunchSessionId: false,
      },
    ]);
    const wrapped = wrapModelRequestTimeoutTransport(transport, {
      timeoutMs: 30,
      workspaceGitActivityProbe: NO_COMMIT_PROBE,
      workspaceDirtyProbe: () => '',
      sessionEventLivenessProbe: recordingSessionProbe({ alive: true, seen }),
    });

    const out: TransportEvent[] = [];
    for await (const event of wrapped.spawn('干活', { workspace: WORKSPACE, sessionId: 'sess_caller' })) {
      out.push(event);
    }

    expect(out.map((event) => event.type)).toEqual(['done']);
    expectOnlySession(seen, 'sess_caller');
  });
});

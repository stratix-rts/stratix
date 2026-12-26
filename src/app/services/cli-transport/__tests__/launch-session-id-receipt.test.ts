/**
 * 文件职责：**独占会话 id 回执**（`SpawnOptions.onLaunchSessionId`）的传输层单测。
 *
 * ============ 这个回执为什么必须有（真机事故 task_1798268852485_80）============
 *   「本轮实际在跑的那条会话 id」常常**不是调用方给的那个**：
 *   openclaw adapter 的 `prepare` 在「无 sessionId 且无 agentId」时**自己种一个 uuid**
 *   （task_055 的会话隔离策略：避免裸 `agent` 命令落到 gateway 主会话）。
 *   传输层**之上**的包装层（请求级超时护栏）手里只有调用方给的那份（= `null`）
 *   ⇒ 「会话事件推进」那一级活性证据**整条断链** ⇒ 一个正在读文件、
 *   会话事件流持续推进的健康 openclaw worker 被 180s 零产出误杀。
 *
 * ============ 本文件锁的行为 ============
 *   ① 回执的 id 与 argv 里 `--session-id` 那个值**逐字一致**（同一份事实，不是两份拷贝）；
 *   ② 调用方自己给了 id ⇒ 回执就是它（原样透传，不改写）；
 *   ③ 按 agent 路由的形态（没有独占会话）⇒ 回执 `null`（「本轮确定没有独占会话」，
 *      与「还没知道」要分得开 —— fail closed 逐字不变）。
 *
 * 禁止事项：
 *   1. 不真拉 openclaw —— 打桩 ProcessFactory（本文件测的是回执的**接线**，不是 CLI 行为）；
 *   2. 不碰真状态库 —— 本文件不碰 `~/.openclaw`（②级读口的读口另有其单测）。
 */

import { createOpenclawAdapter } from '../adapters/openclaw';
import { createCliTransport } from '../runtime';
import { collect, createFakeProcessFactory } from '../../../__tests__/helpers/fake-process';

describe('传输层：独占会话 id 回执（@since task_1798275970352_96）', () => {
  it('openclaw 网关形态（无 sessionId 无 agentId）⇒ 回执就是 argv 里 --session-id 那个 uuid', async () => {
    const fake = createFakeProcessFactory({ stdout: [] });
    const transport = createCliTransport(createOpenclawAdapter(), { factory: fake.factory });
    const receipts: Array<string | null> = [];

    await collect(
      transport.spawn('干活', { onLaunchSessionId: (sessionId) => receipts.push(sessionId) }),
    );

    expect(receipts).toHaveLength(1);
    const planted = receipts[0];
    expect(typeof planted).toBe('string');
    // 关键断言：回执的 id 与**实际 argv** 里的 --session-id 逐字一致
    // ⇒ 回执说的就是「本轮真正在跑的那条会话」，不是另一份拷贝。
    const args = fake.calls[0]?.args ?? [];
    expect(args).toContain('--session-id');
    expect(args[args.indexOf('--session-id') + 1]).toBe(planted);
  });

  it('调用方自己给了会话 id ⇒ 回执原样透传（不改写、不另种）', async () => {
    const fake = createFakeProcessFactory({ stdout: [] });
    const transport = createCliTransport(createOpenclawAdapter(), { factory: fake.factory });
    const receipts: Array<string | null> = [];

    await collect(
      transport.spawn('干活', {
        sessionId: 'sess_given_by_caller',
        onLaunchSessionId: (sessionId) => receipts.push(sessionId),
      }),
    );

    expect(receipts).toEqual(['sess_given_by_caller']);
    const args = fake.calls[0]?.args ?? [];
    expect(args[args.indexOf('--session-id') + 1]).toBe('sess_given_by_caller');
  });

  it('按 agent 路由的形态 ⇒ 回执 null（本轮没有独占会话；不是「还没知道」）', async () => {
    const fake = createFakeProcessFactory({ stdout: [] });
    const transport = createCliTransport(createOpenclawAdapter({ agentId: 'main' }), {
      factory: fake.factory,
    });
    const receipts: Array<string | null> = [];

    await collect(
      transport.spawn('干活', { onLaunchSessionId: (sessionId) => receipts.push(sessionId) }),
    );

    expect(receipts).toEqual([null]);
    const args = fake.calls[0]?.args ?? [];
    expect(args).toContain('--agent');
    expect(args).not.toContain('--session-id');
  });

  it('回执缺席（调用方不挂钩子）⇒ 本轮照常跑（增强缺席 = 零行为变更）', async () => {
    const fake = createFakeProcessFactory({ stdout: [] });
    const transport = createCliTransport(createOpenclawAdapter(), { factory: fake.factory });

    const events = await collect(transport.spawn('干活'));

    expect(events.length).toBeGreaterThan(0);
    // argv 仍带 --session-id（种 uuid 这件事逐字不变）。
    expect(fake.calls[0]?.args ?? []).toContain('--session-id');
  });
});

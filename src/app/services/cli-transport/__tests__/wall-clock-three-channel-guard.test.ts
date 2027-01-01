/**
 * 守卫测试（@since task_1797397222409_4）：cli-transport 的**墙钟强收**必须三通道同律。
 *
 * 背景（真机事故 task_39）：同一把「墙钟到点 ⇒ 杀树 + 终局 error{timeout}」的尺子，
 *   claude-code / dsh 通道恰点强收，openclaw 通道却挂到用户手工取消 —— 缺的正是
 *   「openclaw 形态也吃 deadline 看门狗」这颗钉子。本文件把三通道各钉一例：
 *   进程拉起后零输出僵挂（born-silent，idle 看门狗故意不触发）⇒ 墙钟到点 ⇒ SIGTERM 杀树
 *   ⇒ 终局 error{timeout}（文案带「墙钟超时」）⇒ collect() 自然返回（零残留 promise）。
 */

import { createClaudeAdapter } from '../adapters/claude';
import { createDshAdapter } from '../adapters/dsh';
import { createOpenclawAdapter } from '../adapters/openclaw';
import { createCliTransport } from '../runtime';
import type { CliTransport, ProcessFactory } from '../transport';
import { collect, createFakeProcessFactory } from '../../../__tests__/helpers/fake-process';

/** 真实事件循环的 setImmediate：fake timers 只接管墙钟，不挡住 prepare 的真实文件系统等待。 */
const realSetImmediate = jest.requireActual<typeof import('timers')>('timers').setImmediate;

/** 等 prepare 的真实异步工作与微任务链完成；有界轮询，不推进 fake timers 的墙钟。 */
async function spinUntil(predicate: () => boolean, maxSpins = 500): Promise<void> {
  for (let i = 0; i < maxSpins && !predicate(); i++) {
    await Promise.resolve();
    await new Promise<void>((resolve) => realSetImmediate(resolve));
  }
  if (!predicate()) throw new Error('spinUntil：等待真实异步准备后仍未就绪');
}

interface ChannelSpec {
  readonly label: string;
  readonly makeTransport: (factory: ProcessFactory) => CliTransport;
}

/**
 * 三通道共享同一套「born-silent 僵挂 → 墙钟到点强收」剧本：
 *   timeoutMs = 100（墙钟）；idleTimeoutMs = 5_000（远大于墙钟 ⇒ idle 看门狗不抢跑，
 *   死因只能是墙钟）。probe 报 rootAlive + 零活跃子进程（idle 语义由看门狗自判）。
 */
const CHANNELS: ReadonlyArray<{
  readonly spec: ChannelSpec;
  readonly spawnOptions: { timeoutMs: number; idleTimeoutMs: number };
}> = [
  {
    spec: {
      label: 'claude-code',
      makeTransport: (factory) =>
        createCliTransport(createClaudeAdapter(), {
          factory,
          childProcessActivityProbe: () => ({ rootAlive: true, activeChildren: 0 }),
        }),
    },
    spawnOptions: { timeoutMs: 100, idleTimeoutMs: 5_000 },
  },
  {
    spec: {
      label: 'dsh',
      makeTransport: (factory) =>
        createCliTransport(createDshAdapter(), {
          factory,
          childProcessActivityProbe: () => ({ rootAlive: true, activeChildren: 0 }),
        }),
    },
    spawnOptions: { timeoutMs: 100, idleTimeoutMs: 5_000 },
  },
  {
    spec: {
      label: 'openclaw (exec 形态)',
      makeTransport: (factory) =>
        createCliTransport(createOpenclawAdapter({ exec: true }), {
          factory,
          childProcessActivityProbe: () => ({ rootAlive: true, activeChildren: 0 }),
        }),
    },
    spawnOptions: { timeoutMs: 100, idleTimeoutMs: 5_000 },
  },
];

afterEach(() => {
  jest.useRealTimers();
});

describe('墙钟强收三通道同律（task_1797397222409_4 · 门禁钉子）', () => {
  for (const { spec, spawnOptions } of CHANNELS) {
    test(`${spec.label}：born-silent 僵挂 → 墙钟到点 ⇒ SIGTERM 杀树 + error{timeout}，collect 自然返回`, async () => {
      const fake = createFakeProcessFactory({ autoClose: false, pid: 424310 });
      const transport = spec.makeTransport(fake.factory);

      jest.useFakeTimers();
      const pumping = collect(transport.spawn('墙钟强收', spawnOptions));
      await spinUntil(() => fake.calls.length === 1);

      // 墙钟到点（100ms）：SIGTERM 杀树发生 —— deadline 看门狗确实武装了。
      await jest.advanceTimersByTimeAsync(100);
      expect(fake.kills).toEqual(['SIGTERM']);

      // killTree 后伪工厂自动 settle exit(143) + 关流 ⇒ 结算链走完 ⇒ 终局事件产出，
      //   collect 自然返回（零残留 promise = 没有「僵挂到有人手工取消」的形态）。
      const events = await pumping;
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({ type: 'error', code: 'timeout' });
      expect(String((events[0] as { message?: string }).message)).toContain('墙钟超时');
    });
  }
});

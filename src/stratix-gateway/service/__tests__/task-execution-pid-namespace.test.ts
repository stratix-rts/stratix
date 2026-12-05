/**
 * 文件职责：service 侧 **PID namespace 隔离**的装配单测（task_244_02）——
 *   证明两件事：
 *   ① 默认真实工厂带 `pidNamespace: true`（service worker 的 CLI 一律关进独立 PID ns）；
 *   ② 显式注入的 fake transport **原样不变**（单测 / e2e 剧本那条路不受影响）。
 * 输入：无（自足单测；node-process 模块打桩 ⇒ 本单不拉任何真实进程）。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 真拉 CLI / 真起 bwrap —— 那是集成测的活（app/__tests__/cli-transport-pid-namespace.integration.test.ts）；
 *   2. 改产品代码来迁就测试。
 */

import { resetBus } from '../../../core/bus';
import { createStore } from '../../../core/store';
import type { TaskTransportFactory } from '../../../app/services/task-service';
import { createNodeProcessFactory } from '../../../app/services/cli-transport/node-process';
import { createStratixService } from '../stratix-service';
import { createNodeCliTransportFactory } from '../task-execution';

// node-process 打桩：只关心「真实工厂是被怎么造出来的」，不关心它拉什么进程。
jest.mock('../../../app/services/cli-transport/node-process', () => ({
  createNodeProcessFactory: jest.fn(() => ({
    stdout: {
      async *[Symbol.asyncIterator](): AsyncIterator<string> {
        /* 空 */
      },
    },
    stderr: {
      async *[Symbol.asyncIterator](): AsyncIterator<string> {
        /* 空 */
      },
    },
    exit: Promise.resolve(0),
    killTree: jest.fn(),
  })),
  killTree: jest.fn(),
}));

const createNodeProcessFactoryMock = createNodeProcessFactory as unknown as jest.Mock;

/** 等条件成立（执行环是 fire-and-forget 的异步链路）。 */
async function waitFor(predicate: () => boolean, label: string, timeoutMs = 5000): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) throw new Error(`等待超时：${label}`);
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
}

describe('service 侧 PID namespace 隔离的装配（task_244_02）', () => {
  beforeEach(() => {
    resetBus();
    createNodeProcessFactoryMock.mockClear();
  });

  afterEach(() => {
    resetBus();
  });

  it('默认真实工厂带 pidNamespace=true（service worker 的 CLI 默认关进独立 PID ns）', () => {
    const transport = createNodeCliTransportFactory()('claude-code');

    expect(createNodeProcessFactoryMock).toHaveBeenCalledTimes(1);
    expect(createNodeProcessFactoryMock).toHaveBeenCalledWith({ pidNamespace: true });
    expect(typeof transport.spawn).toBe('function');
  });

  it('自定义 agent 仍走「不支持」那条路（不碰真实工厂）', () => {
    const transport = createNodeCliTransportFactory()('custom:whatever' as never);

    expect(createNodeProcessFactoryMock).not.toHaveBeenCalled();
    expect(typeof transport.spawn).toBe('function');
  });

  it('显式注入的 fake transport 原样生效：走 fake 那一路，真实工厂一次都不造', async () => {
    const store = createStore();
    const prompts: string[] = [];
    const fakeTransport: TaskTransportFactory = () => ({
      spawn: (prompt: string) => {
        prompts.push(prompt);
        return {
          async *[Symbol.asyncIterator](): AsyncIterator<never> {
            yield { type: 'message', text: 'fake' } as never;
            yield { type: 'done', exitCode: 0, text: 'fake', sessionId: null } as never;
          },
        };
      },
    });

    const service = createStratixService({
      store,
      taskExecution: { createTransport: fakeTransport },
    });
    try {
      const created = service.character.createCharacter({
        name: '阿尔法',
        agentKind: 'claude-code',
        skinId: 'skin-default',
        persona: '冷静的战术分析师。',
      });
      if (!created.ok) throw new Error(`建档失败：${created.code}`);
      store.setDetectedAgents([
        { kind: 'claude-code', tier: 'T1', installed: true, status: 'installed', version: null, path: null },
      ]);

      const task = service.task.assignTask({ characterId: created.character.id, prompt: '跑一轮' });
      if (!task) throw new Error('派发失败');

      await waitFor(() => prompts.length === 1, 'fake transport 被调用一次');

      expect(prompts[0]).toContain('跑一轮');
      expect(createNodeProcessFactoryMock).not.toHaveBeenCalled();
    } finally {
      service.stop();
    }
  });
});

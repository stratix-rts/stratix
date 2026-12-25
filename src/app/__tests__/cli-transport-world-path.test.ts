/**
 * worker 会话进程 env 的 world 路径展开（@since task_1798158934073_6）。
 *
 * 钉的是 runtime 的**展开点**语义（解析在 lifecycle prepare，见 task-workspace-lifecycle 的用例）：
 *   ① 任务执行（带 executionEnvironment）且租约带 worldPath ⇒ spawn env 出现 STRATIX_WORLD_PATH；
 *   ② 租约事实盖过宿主残留（同一键在宿主 env 里也有 ⇒ 以租约为准，单一事实源）；
 *   ③ 键缺席（未命中 / 显式关闭）⇒ env 与今天逐字一致（零回退）；
 *   ④ 普通聊天（不带 executionEnvironment）⇒ 永不因本改动注入。
 *
 * 假工厂 = 注入桩（helpers/fake-process.ts），不真调外部二进制。
 */

import { createClaudeAdapter, createCliTransport } from '../services/cli-transport';
import { WORLD_PATH_ENV_VAR } from '../services/world-path';
import { collect, createFakeProcessFactory } from './helpers/fake-process';

/** 把宿主 env 里的同名键摘干净再跑断言（防开发机全局配置串味）；返回恢复函数。 */
function withoutHostWorldPath(): () => void {
  const previous = process.env[WORLD_PATH_ENV_VAR];
  delete process.env[WORLD_PATH_ENV_VAR];
  return () => {
    if (previous !== undefined) process.env[WORLD_PATH_ENV_VAR] = previous;
  };
}

describe('cli-transport：world 路径展开进 worker 会话 env', () => {
  test('① 任务执行 + 租约带 worldPath ⇒ spawn env 命中 STRATIX_WORLD_PATH', async () => {
    const restore = withoutHostWorldPath();
    try {
      const fake = createFakeProcessFactory({ stdout: [] });
      const transport = createCliTransport(createClaudeAdapter(), { factory: fake.factory });

      await collect(transport.spawn('干World的活', {
        executionEnvironment: {
          dataDir: '/tmp/task-exec/data',
          logDir: '/tmp/task-exec/logs',
          worldPath: '/tmp/checkout/stratix-world',
        },
      }));

      expect(fake.spawnOptions).toHaveLength(1);
      expect(fake.spawnOptions[0].env?.[WORLD_PATH_ENV_VAR]).toBe('/tmp/checkout/stratix-world');
      // 证明确实走了任务执行分支（数据目录盖章照旧），注入是加法不是替换。
      expect(fake.spawnOptions[0].env?.STRATIX_DATA_DIR).toBe('/tmp/task-exec/data');
    } finally {
      restore();
    }
  });

  test('② 租约事实盖过宿主残留（同名键以租约为准）', async () => {
    process.env[WORLD_PATH_ENV_VAR] = '/stale/host-residue';
    try {
      const fake = createFakeProcessFactory({ stdout: [] });
      const transport = createCliTransport(createClaudeAdapter(), { factory: fake.factory });

      await collect(transport.spawn('干World的活', {
        executionEnvironment: { worldPath: '/real/from-lease' },
      }));

      expect(fake.spawnOptions[0].env?.[WORLD_PATH_ENV_VAR]).toBe('/real/from-lease');
    } finally {
      delete process.env[WORLD_PATH_ENV_VAR];
    }
  });
});

describe('cli-transport：零注入（键缺席 = env 与今天逐字一致）', () => {
  test('③ 任务执行但租约没解析到 world ⇒ 键缺席（哪怕宿主 env 有残留也不注）', async () => {
    process.env[WORLD_PATH_ENV_VAR] = '/stale/host-residue';
    try {
      const fake = createFakeProcessFactory({ stdout: [] });
      const transport = createCliTransport(createClaudeAdapter(), { factory: fake.factory });

      await collect(transport.spawn('干普通任务', { executionEnvironment: {} }));

      expect(fake.spawnOptions[0].env?.[WORLD_PATH_ENV_VAR]).toBeUndefined();
    } finally {
      delete process.env[WORLD_PATH_ENV_VAR];
    }
  });

  test('④ 带 dataDir 的任务执行同样零注入（盖章照旧、world 键缺席）', async () => {
    const restore = withoutHostWorldPath();
    try {
      const fake = createFakeProcessFactory({ stdout: [] });
      const transport = createCliTransport(createClaudeAdapter(), { factory: fake.factory });

      await collect(transport.spawn('干普通任务', {
        executionEnvironment: { dataDir: '/tmp/task-exec/data' },
      }));

      expect(fake.spawnOptions[0].env?.STRATIX_DATA_DIR).toBe('/tmp/task-exec/data');
      expect(fake.spawnOptions[0].env?.[WORLD_PATH_ENV_VAR]).toBeUndefined();
    } finally {
      restore();
    }
  });

  test('⑤ 普通聊天（不带 executionEnvironment）⇒ 永不注入', async () => {
    const restore = withoutHostWorldPath();
    try {
      const fake = createFakeProcessFactory({ stdout: [] });
      const transport = createCliTransport(createClaudeAdapter(), { factory: fake.factory });

      await collect(transport.spawn('闲聊', { env: { FOO: 'bar' } }));

      expect(fake.spawnOptions[0].env?.[WORLD_PATH_ENV_VAR]).toBeUndefined();
      expect(fake.spawnOptions[0].env?.FOO).toBe('bar');
    } finally {
      restore();
    }
  });
});

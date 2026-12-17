/**
 * 单测：**组合根注册 SecretRef store 后端**（@since task_1797546394637_3 · AGENT-COMPAT §8 P1-2）。
 *
 * 验的是**组合根那一把**（`service/boot.ts`）：服务启动时探测 libsecret 后端 ⇒
 *   可用 ⇒ 注册进进程级注册表（并设为缺省后端）⇒ `store` 形状能取值；
 *   不可用 ⇒ **不注册** ⇒ `store` 形状照旧报 `capability_unavailable`
 *   （**不猜、不静默降级**成 env / file）；重复 boot ⇒ **不重复注册**。
 *
 * 为什么必须有这层（`secretref-store-registration.test.ts` 只验模块内口径）：
 *   注册表与后端工厂一直都在，**缺的正是组合根那一注册** ⇒ 以前生产上 `store` 形状必然报能力缺失。
 *   「模块能用」与「生产真的接上了」是两件事 —— 这条用例钉的是后者。
 *
 * 夹具纪律：探测口是**注入口** ⇒ 单测不 spawn 真命令、不碰系统钥匙串；
 *   真机那条（默认探测）只跑 `secret-tool --version`（打印用法、不读钥匙串）。
 */

import { accessSync, constants, existsSync } from 'fs';
import path from 'path';

import {
  defaultSecretStoreRegistry,
  resolveSecretRef,
  LIBSECRET_STORE_PROVIDER_ID,
  type SecretStoreProbe,
} from '../../../app/services/secretref';
import { createStore } from '../../../core/store';

import { bootStratixService } from '../boot';

/** 命令在 PATH 上能不能跑起来（不经 shell：逐个目录查可执行位）。 */
function isOnPath(command: string): boolean {
  const raw = process.env['PATH'] ?? '';
  for (const dir of raw.split(path.delimiter)) {
    if (dir.length === 0) continue;
    const candidate = path.join(dir, command);
    if (!existsSync(candidate)) continue;
    try {
      accessSync(candidate, constants.X_OK);
      return true;
    } catch {
      // 不可执行 ⇒ 当作不在。
    }
  }
  return false;
}

/** 起一个服务（隔离 store + 不起 agent 探测）。 */
function boot(options: {
  readonly probe?: SecretStoreProbe;
  readonly logs: string[];
}): ReturnType<typeof bootStratixService> {
  return bootStratixService({
    store: createStore(),
    detectAgents: false,
    logger: (line) => options.logs.push(line),
    ...(options.probe !== undefined ? { secretStoreProbe: options.probe } : {}),
  });
}

afterEach(() => {
  // 进程级注册表是单例 ⇒ 每条用例之后清干净（否则用例之间互相污染）。
  defaultSecretStoreRegistry.unregister(LIBSECRET_STORE_PROVIDER_ID);
});

describe('组合根：SecretRef store 后端的注册（service/boot.ts）', () => {
  test('探测可用 ⇒ 进程级注册表里有后端且是缺省后端 + 一行结构化日志', () => {
    const logs: string[] = [];
    const booted = boot({
      logs,
      probe: () => ({ available: true, reason: 'ok' }),
    });
    try {
      expect(booted.secretStoreRegistration.registered).toBe(true);
      expect(booted.secretStoreRegistration.reason).toBe('registered');
      expect(defaultSecretStoreRegistry.list()).toEqual([LIBSECRET_STORE_PROVIDER_ID]);
      // 缺省后端 = 它（`store` 形状不指定 provider id 也能取到）。
      expect(defaultSecretStoreRegistry.get()).toBeDefined();
      expect(defaultSecretStoreRegistry.get()?.id).toBe(LIBSECRET_STORE_PROVIDER_ID);
      // 一行结构化日志（说清「注册了什么、探测结论是什么」）。
      const lines = logs.filter((line) => line.includes('SecretRef store 后端'));
      expect(lines).toHaveLength(1);
      expect(lines[0]).toContain('已注册');
      expect(lines[0]).toContain(LIBSECRET_STORE_PROVIDER_ID);
    } finally {
      booted.stop();
    }
  });

  test('探测不可用 ⇒ **不注册** + 日志说 capability 缺失 + 解析报 capability_unavailable', async () => {
    const logs: string[] = [];
    const booted = boot({
      logs,
      probe: () => ({ available: false, reason: 'spawn_failed' }),
    });
    try {
      expect(booted.secretStoreRegistration.registered).toBe(false);
      expect(booted.secretStoreRegistration.reason).toBe('probe_unavailable');
      expect(defaultSecretStoreRegistry.list()).toEqual([]);

      const lines = logs.filter((line) => line.includes('SecretRef store 后端'));
      expect(lines).toHaveLength(1);
      expect(lines[0]).toContain('未注册');
      expect(lines[0]).toContain('capability');

      // 后续解析：能力缺失（**不猜、不静默降级**）。
      const resolved = await resolveSecretRef({ kind: 'store', key: 'svc' });
      expect(resolved.ok).toBe(false);
      if (resolved.ok) return;
      expect(resolved.error.code).toBe('capability_unavailable');
    } finally {
      booted.stop();
    }
  });

  test('重复 boot ⇒ 幂等（不重复注册；第二次报「此前已注册」）', () => {
    const logs: string[] = [];
    const first = boot({ logs, probe: () => ({ available: true, reason: 'ok' }) });
    try {
      expect(first.secretStoreRegistration.reason).toBe('registered');
      const provider = defaultSecretStoreRegistry.get();

      const second = boot({ logs, probe: () => ({ available: true, reason: 'ok' }) });
      try {
        expect(second.secretStoreRegistration.reason).toBe('already_registered');
        expect(second.secretStoreRegistration.registered).toBe(true);
        // 注册表里仍然只有**一个**后端（同一个实例 ⇒ 没被替换）。
        expect(defaultSecretStoreRegistry.list()).toEqual([LIBSECRET_STORE_PROVIDER_ID]);
        expect(defaultSecretStoreRegistry.get()).toBe(provider);
      } finally {
        second.stop();
      }
    } finally {
      first.stop();
    }
  });

  test('真机口径：默认探测的结论与「secret-tool 在不在 PATH 上」一致', () => {
    const logs: string[] = [];
    const booted = boot({ logs });
    try {
      const expected = isOnPath('secret-tool');
      expect(booted.secretStoreRegistration.registered).toBe(expected);
      expect(defaultSecretStoreRegistry.list().length).toBe(expected ? 1 : 0);
    } finally {
      booted.stop();
    }
  });
});

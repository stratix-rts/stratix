/**
 * 单测：**SecretRef store 后端的注册与红线守卫**（@since task_1797546394637_3 · AGENT-COMPAT §8 P1-2）。
 *
 * 覆盖四块：
 *   1. **探测口径**：`secret-tool` 在位 ⇒ 可用；压根没起来 ⇒ 不可用；超时 ⇒ 不可用；
 *      **非 0 退出仍算「跑起来了」** —— 本机实测 `secret-tool --version` 的退出码**是 2**（打印用法），
 *      判据必须是「有没有退出码」，不是「退出码是不是 0」（口径见 store-registration.ts 文件头）。
 *   2. **注册口径**：探测可用 ⇒ 注册表里有后端且是**缺省后端**；
 *      探测不可用 / 探测抛错 ⇒ **不注册**，后续解析照旧报 `capability_unavailable`
 *      （**不猜、不静默降级**成 env / file）。
 *   3. **幂等**：注册路径跑两遍 ⇒ **不重复注册**（同一个后端实例、探测只跑一次）。
 *   4. **红线守卫（store 路径补齐）**：后端取到的值**只**进子进程环境，
 *      **不进 argv / 日志 / 回执 / 事件序列化**。
 *
 * 夹具纪律：**不碰系统钥匙串** —— 后端一律用假 provider；真机那条只跑 `secret-tool --version`
 *   （打印用法、**不读钥匙串**）。
 */

import { accessSync, constants, existsSync } from 'fs';
import path from 'path';

import {
  createCliTransport,
  createDshAdapter,
  parseDshModelEndpoint,
  type DshModelEndpoint,
  type TransportEvent,
} from '../services/cli-transport';
import {
  createLibsecretAvailabilityProbe,
  createSecretStoreRegistry,
  registerSecretStoreProviders,
  resolveSecretRef,
  LIBSECRET_STORE_PROVIDER_ID,
  type SecretStoreProbe,
  type SecretStoreProvider,
  type SecretStoreRegistry,
} from '../services/secretref';
import { collect, createFakeProcessFactory } from './helpers/fake-process';

/** 哨兵串 = 凭据值。任何一条出口里出现它 ⇒ 红线破了。 */
const SENTINEL = 'sk-SENTINEL-STORE-GUARD-VALUE';

/** dsh 的 NDJSON 夹具（一轮正常对话）。 */
const RUN_LINES = [
  '{"type":"session","sessionId":"session-1","cwd":"/x"}',
  '{"type":"text","text":"我看一下目录"}',
  '{"type":"final","text":"我看一下目录"}',
];

/** 假后端（返回值固定；**不碰系统钥匙串**）。 */
function fakeProvider(id: string, value: string, calls: string[] = []): SecretStoreProvider {
  return {
    id,
    get: async (key: string) => {
      calls.push(key);
      return { ok: true, value };
    },
  };
}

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
      // 不可执行 ⇒ 当作不在（继续找下一个目录）。
    }
  }
  return false;
}

/** 造一个端点（配置 JSON ⇒ 解析后的端点）。 */
function endpointFrom(config: Record<string, unknown>): DshModelEndpoint {
  const parsed = parseDshModelEndpoint(JSON.stringify(config));
  if (!parsed.ok) throw new Error(`端点配置不该被拒：${parsed.error}`);
  return parsed.endpoint;
}

/** 端点的最小配置（其余字段照 dsh 端点配置的必填项）。 */
function baseConfig(apiKeyEnv: unknown): Record<string, unknown> {
  return {
    provider: 'openai-gateway',
    api: 'openai-completions',
    baseURL: 'https://gateway.example/v1',
    model: 'stub-model-1',
    apiKeyEnv,
  };
}

/** 把整条事件流 JSON 化（事件序列化出口）。 */
function serializeEvents(events: readonly TransportEvent[]): string {
  return JSON.stringify(events);
}

// ============================================================================
// 1. 探测口径
// ============================================================================

describe('libsecret 可用性探测：判据是「跑起来过没有」', () => {
  test('退出码非 0 但**跑起来了** ⇒ 可用（secret-tool 的 --version 退出码就是 2）', () => {
    const probe = createLibsecretAvailabilityProbe(() => ({
      ok: false,
      code: 'exec_failed',
      exitCode: 2,
    }));
    expect(probe()).toEqual({ available: true, reason: 'nonzero_exit' });
  });

  test('压根没起来（没有退出码）⇒ 不可用', () => {
    const probe = createLibsecretAvailabilityProbe(() => ({
      ok: false,
      code: 'exec_failed',
      exitCode: null,
    }));
    expect(probe()).toEqual({ available: false, reason: 'spawn_failed' });
  });

  test('退出码 0 ⇒ 可用', () => {
    const probe = createLibsecretAvailabilityProbe(() => ({ ok: true, stdout: '' }));
    expect(probe()).toEqual({ available: true, reason: 'ok' });
  });

  test('超时 ⇒ 不可用（不悬挂）', () => {
    const probe = createLibsecretAvailabilityProbe(() => ({
      ok: false,
      code: 'exec_timeout',
      exitCode: null,
    }));
    expect(probe()).toEqual({ available: false, reason: 'exec_timeout' });
  });

  test('真机口径：探测结论与「secret-tool 在不在 PATH 上」一致（不读钥匙串）', () => {
    const outcome = createLibsecretAvailabilityProbe()();
    const expected = isOnPath('secret-tool');
    expect(outcome.available).toBe(expected);
    if (expected) {
      // 在位 ⇒ 结论是「跑起来了」（ok 或 nonzero_exit 都算）。
      expect(['ok', 'nonzero_exit']).toContain(outcome.reason);
    } else {
      expect(outcome).toEqual({ available: false, reason: 'spawn_failed' });
    }
  });
});

// ============================================================================
// 2. 注册口径
// ============================================================================

describe('注册：可用才注册，不可用就如实说不可用', () => {
  test('探测可用 ⇒ 注册表里有后端，且是**缺省后端**', () => {
    const registry = createSecretStoreRegistry();
    const provider = fakeProvider('libsecret', SENTINEL);
    const outcome = registerSecretStoreProviders({
      registry,
      probe: () => ({ available: true, reason: 'ok' }),
      createProvider: () => provider,
    });

    expect(outcome.registered).toBe(true);
    expect(outcome.reason).toBe('registered');
    expect(registry.list()).toEqual([LIBSECRET_STORE_PROVIDER_ID]);
    // 缺省后端 = 它（不指定 provider id 也能取到）。
    expect(registry.get()).toBe(provider);
    expect(registry.get(LIBSECRET_STORE_PROVIDER_ID)).toBe(provider);
  });

  test('探测不可用 ⇒ **不注册**，解析照旧报 capability_unavailable', async () => {
    const registry = createSecretStoreRegistry();
    const outcome = registerSecretStoreProviders({
      registry,
      probe: () => ({ available: false, reason: 'spawn_failed' }),
      createProvider: () => fakeProvider('libsecret', SENTINEL),
    });

    expect(outcome.registered).toBe(false);
    expect(outcome.reason).toBe('probe_unavailable');
    expect(registry.list()).toEqual([]);

    // 后续解析：capability 缺失（**不猜、不静默降级**成 env / file）。
    const resolved = await resolveSecretRef({ kind: 'store', key: 'svc' }, { storeRegistry: registry });
    expect(resolved.ok).toBe(false);
    if (resolved.ok) return;
    expect(resolved.error.code).toBe('capability_unavailable');
    expect(resolved.error.message).not.toContain(SENTINEL);
  });

  test('探测抛错 ⇒ **不注册**（能力到底在不在，此时不知道 ⇒ 如实说不知道）', async () => {
    const registry = createSecretStoreRegistry();
    const outcome = registerSecretStoreProviders({
      registry,
      probe: () => {
        throw new Error('spawn 炸了');
      },
      createProvider: () => fakeProvider('libsecret', SENTINEL),
    });

    expect(outcome.registered).toBe(false);
    expect(outcome.reason).toBe('probe_failed');
    expect(registry.list()).toEqual([]);

    const resolved = await resolveSecretRef(
      { kind: 'store', key: 'svc', provider: 'libsecret' },
      { storeRegistry: registry }
    );
    expect(resolved.ok).toBe(false);
    if (resolved.ok) return;
    expect(resolved.error.code).toBe('capability_unavailable');
  });
});

// ============================================================================
// 3. 幂等
// ============================================================================

describe('注册幂等：进程级单例，重复调用不重复注册', () => {
  test('注册路径跑两遍 ⇒ 同一个后端实例、探测只跑一次', () => {
    const registry = createSecretStoreRegistry();
    const provider = fakeProvider('libsecret', SENTINEL);
    let probeCalls = 0;
    let factoryCalls = 0;
    const probe: SecretStoreProbe = () => {
      probeCalls += 1;
      return { available: true, reason: 'ok' };
    };

    const first = registerSecretStoreProviders({
      registry,
      probe,
      createProvider: () => {
        factoryCalls += 1;
        return provider;
      },
    });
    const second = registerSecretStoreProviders({
      registry,
      probe,
      createProvider: () => {
        factoryCalls += 1;
        return provider;
      },
    });

    expect(first.reason).toBe('registered');
    expect(second.reason).toBe('already_registered');
    expect(second.registered).toBe(true);
    // 第二遍**没探测、没注册**（幂等不是「再注册一次同样的」）。
    expect(probeCalls).toBe(1);
    expect(factoryCalls).toBe(1);
    expect(registry.list()).toEqual([LIBSECRET_STORE_PROVIDER_ID]);
    expect(registry.get()).toBe(provider);
  });
});

// ============================================================================
// 4. 红线守卫（store 路径补齐）：值只进子进程环境
// ============================================================================

describe('红线守卫（store 路径）：值只许进子进程环境', () => {
  test('store 后端取到的值 ⇒ 四条出口全干净', async () => {
    const providerCalls: string[] = [];
    const registry = createSecretStoreRegistry();
    registry.register(fakeProvider('libsecret', SENTINEL, providerCalls), { default: true });

    const endpoint = endpointFrom(
      baseConfig({ kind: 'store', key: 'svc', provider: 'libsecret', targetEnv: 'STRATIX_GUARD_KEY' })
    );
    const fake = createFakeProcessFactory({ stdout: RUN_LINES });
    const logLines: string[] = [];
    const transport = createCliTransport(
      createDshAdapter({
        dshRunner: 'local',
        dshModelEndpoint: endpoint,
        dshPatchDir: path.join('/tmp', 'stratix-secretref-store-guard', 'dsh'),
        // 走**真解析路径**（store 分支 ⇒ 注册表 ⇒ 后端），只是把注册表换成假后端。
        resolveSecret: async (ref) => resolveSecretRef(ref, { storeRegistry: registry }),
      }),
      { factory: fake.factory, logger: (line) => logLines.push(line) }
    );

    const events = await collect(transport.spawn('列目录', { runId: 'run-store-guard-1' }));

    // —— 非空转前提：这一轮真的跑了、真的受理了、后端真的被问过 ——
    expect(events.length).toBeGreaterThan(0);
    expect(events.some((event) => event.type === 'accepted')).toBe(true);
    expect(providerCalls).toEqual(['svc']);

    // —— 出口 1：argv ——
    expect(JSON.stringify(fake.calls[0].args)).not.toContain(SENTINEL);

    // —— 出口 2：日志输出 ——
    expect(logLines.join('\n')).not.toContain(SENTINEL);

    // —— 出口 3：回执 JSON ——
    const accepted = events.find((event) => event.type === 'accepted');
    expect(accepted).toBeDefined();
    const receipt =
      accepted !== undefined && accepted.type === 'accepted' ? accepted.receipt : undefined;
    expect(receipt).toBeDefined();
    expect(JSON.stringify(receipt)).not.toContain(SENTINEL);

    // —— 出口 4：事件序列化 ——
    expect(serializeEvents(events)).not.toContain(SENTINEL);

    // —— 唯一允许的通道：子进程环境（值**确实**在那儿 ⇒ 上面四条不是空转）——
    expect((fake.spawnOptions[0].env ?? {})['STRATIX_GUARD_KEY']).toBe(SENTINEL);
  });

  test('store 后端没注册 ⇒ 准备阶段失败并说清 capability 缺失（不裸跑、不回显值）', async () => {
    const registry: SecretStoreRegistry = createSecretStoreRegistry();
    const endpoint = endpointFrom(
      baseConfig({ kind: 'store', key: 'svc', provider: 'libsecret', targetEnv: 'STRATIX_GUARD_KEY' })
    );
    const fake = createFakeProcessFactory({ stdout: RUN_LINES });
    const logLines: string[] = [];
    const transport = createCliTransport(
      createDshAdapter({
        dshRunner: 'local',
        dshModelEndpoint: endpoint,
        dshPatchDir: path.join('/tmp', 'stratix-secretref-store-guard', 'dsh'),
        resolveSecret: async (ref) => resolveSecretRef(ref, { storeRegistry: registry }),
      }),
      { factory: fake.factory, logger: (line) => logLines.push(line) }
    );

    const events = await collect(transport.spawn('列目录', { runId: 'run-store-guard-2' }));

    const error = events.find((event) => event.type === 'error');
    expect(error).toBeDefined();
    if (error !== undefined && error.type === 'error') {
      expect(error.message).toContain('capability');
      expect(error.message).not.toContain(SENTINEL);
    }
    expect(serializeEvents(events)).not.toContain(SENTINEL);
    expect(logLines.join('\n')).not.toContain(SENTINEL);
    // 值没解析出来 ⇒ 子进程压根没被拉起（不许拿空凭据裸跑）。
    expect(fake.calls.length).toBe(0);
  });
});

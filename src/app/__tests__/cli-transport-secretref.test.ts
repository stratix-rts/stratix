/**
 * 单测：**自声明路由的 SecretRef 接线**（@since task_1797532214727_9 · AGENT-COMPAT §8 P1-2）。
 *
 * ============ 这一单把「凭据从哪来」接到哪儿了============
 * 现状（基线）：dsh 自声明路由的 `apiKeyEnv` **只认变量名**，值由 dsh 自己从继承的进程环境解析。
 * 本单：`apiKeyEnv` 额外接受 **SecretRef**（`env` / `file` / `exec` / `store`）——
 *   - `env` 形状与旧字符串形状**逐字等价**（零回退：既不解析、也不注入）；
 *   - `file` / `exec` / `store` 三类：Stratix 在 prepare 阶段解析出值，
 *     再**只**注入子进程环境（通道名 = `apiKeyEnv`）。
 *
 * 覆盖四块：
 *   1. **解析层**：旧形状逐字不变；`env` 形状与旧形状**逐字等价**；
 *      `file` / `exec` / `store` 落 `apiKeySecret`；通道名（显式 / 合成）确定；
 *      坏形状在**配置处**被拒（且错误文案不回显取值）。
 *   2. **接线层**：值进子进程环境；argv 与覆盖层里只有通道名。
 *   3. **零回退**：旧形状端点 ⇒ 子进程 env **没有** apiKeyEnv 这个键（与今天逐字一致）。
 *   4. **能力缺失**：`store` 后端没注册 ⇒ 准备阶段失败（明确说 capability 缺失），
 *      **不静默降级**、不拿空凭据裸跑。
 *
 * 夹具纪律：文件用临时目录；命令用假解析口（**不真读用户凭据**）。
 */

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import os from 'os';
import path from 'path';

import {
  createCliTransport,
  createDshAdapter,
  parseDshModelEndpoint,
  renderDshModelEndpointPatch,
  type DshModelEndpoint,
} from '../services/cli-transport';
import { collect, createFakeProcessFactory } from './helpers/fake-process';

/** 哨兵串 = 凭据值。 */
const SENTINEL = 'sk-SENTINEL-WIRE-VALUE';

/** dsh 的 NDJSON 夹具（一轮正常对话）。 */
const RUN_LINES = [
  '{"type":"session","sessionId":"session-1","cwd":"/x"}',
  '{"type":"text","text":"我看一下目录"}',
  '{"type":"final","text":"我看一下目录"}',
];

/** 临时目录。 */
const tempRoots: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'stratix-secretref-wire-'));
  tempRoots.push(dir);
  return dir;
}

afterAll(() => {
  for (const dir of tempRoots) rmSync(dir, { recursive: true, force: true });
});

/** 端点的最小配置。 */
function baseConfig(apiKeyEnv: unknown): Record<string, unknown> {
  return {
    provider: 'openai-gateway',
    api: 'openai-completions',
    baseURL: 'https://gateway.example/v1',
    model: 'stub-model-1',
    apiKeyEnv,
  };
}

/** 解析一份端点配置（不该被拒）。 */
function endpointFrom(config: Record<string, unknown>): DshModelEndpoint {
  const parsed = parseDshModelEndpoint(JSON.stringify(config));
  if (!parsed.ok) throw new Error(`端点配置不该被拒：${parsed.error}`);
  return parsed.endpoint;
}

// ============================================================================
// 1. 解析层
// ============================================================================

describe('端点配置：apiKeyEnv 接受 SecretRef（旧形状逐字不变）', () => {
  test('旧形状（字符串）⇒ 端点与今天逐字相同（**没有** apiKeySecret 这个键）', () => {
    const endpoint = endpointFrom(baseConfig('STRATIX_DSH_STUB_KEY'));
    expect(endpoint.apiKeyEnv).toBe('STRATIX_DSH_STUB_KEY');
    expect('apiKeySecret' in endpoint).toBe(false);
  });

  test('`env` 形状 ⇒ 与旧字符串形状**逐字等价**（归一成同一个端点）', () => {
    const legacy = endpointFrom(baseConfig('STRATIX_DSH_STUB_KEY'));
    const viaRef = endpointFrom(baseConfig({ kind: 'env', name: 'STRATIX_DSH_STUB_KEY' }));
    expect(viaRef).toEqual(legacy);
    expect('apiKeySecret' in viaRef).toBe(false);
  });

  test('`file` 形状 ⇒ 落 apiKeySecret，通道名 = targetEnv', () => {
    const endpoint = endpointFrom(
      baseConfig({ kind: 'file', path: '/run/secrets/x', targetEnv: 'STRATIX_X' })
    );
    expect(endpoint.apiKeyEnv).toBe('STRATIX_X');
    expect(endpoint.apiKeySecret).toEqual({
      kind: 'file',
      path: '/run/secrets/x',
      targetEnv: 'STRATIX_X',
    });
  });

  test('`file` 形状没写 targetEnv ⇒ 通道名**合成**且确定（同输入同名字）', () => {
    const first = endpointFrom(baseConfig({ kind: 'file', path: '/run/secrets/x' }));
    const second = endpointFrom(baseConfig({ kind: 'file', path: '/run/secrets/x' }));
    expect(first.apiKeyEnv).toBe(second.apiKeyEnv);
    expect(first.apiKeyEnv).toMatch(/^STRATIX_SECRET_[0-9A-F]{8}$/);
  });

  test('`exec` / `store` 形状 ⇒ 落 apiKeySecret', () => {
    const exec = endpointFrom(
      baseConfig({ kind: 'exec', command: 'secret-tool', args: ['lookup'], targetEnv: 'STRATIX_X' })
    );
    expect(exec.apiKeySecret?.kind).toBe('exec');
    const store = endpointFrom(
      baseConfig({ kind: 'store', key: 'svc', provider: 'libsecret', targetEnv: 'STRATIX_X' })
    );
    expect(store.apiKeySecret?.kind).toBe('store');
  });

  test('坏形状 ⇒ 在**配置处**被拒（错误文案不回显取值）', () => {
    const bad = parseDshModelEndpoint(
      JSON.stringify(baseConfig({ kind: 'file', path: '/x', apiKey: SENTINEL }))
    );
    expect(bad.ok).toBe(false);
    if (bad.ok) return;
    expect(bad.error).toContain('apiKey');
    expect(bad.error).not.toContain(SENTINEL);
  });

  test('kind 不认识 ⇒ 被拒', () => {
    const bad = parseDshModelEndpoint(JSON.stringify(baseConfig({ kind: 'vault', key: 'x' })));
    expect(bad.ok).toBe(false);
    if (bad.ok) return;
    expect(bad.error).toContain('apiKeyEnv');
  });

  test('旧形状的非法变量名仍按旧口径被拒（连字符不许）', () => {
    const bad = parseDshModelEndpoint(JSON.stringify(baseConfig('bad-name')));
    expect(bad.ok).toBe(false);
    if (bad.ok) return;
    expect(bad.error).toContain('apiKeyEnv');
  });
});

// ============================================================================
// 2 + 3. 接线层与零回退
// ============================================================================

describe('dsh adapter：SecretRef 接线与零回退', () => {
  test('旧形状端点 ⇒ 子进程 env **没有** apiKeyEnv（凭据仍由 dsh 自己从继承的环境解析）', async () => {
    const dir = makeTempDir();
    const fake = createFakeProcessFactory({ stdout: RUN_LINES });
    const transport = createCliTransport(
      createDshAdapter({
        dshRunner: 'local',
        dshModelEndpoint: endpointFrom(baseConfig('STRATIX_DSH_STUB_KEY')),
        dshPatchDir: path.join(dir, 'dsh'),
      }),
      { factory: fake.factory }
    );
    await collect(transport.spawn('列目录'));
    expect(fake.spawnOptions[0].env ?? {}).not.toHaveProperty('STRATIX_DSH_STUB_KEY');
  });

  test('`env` 形状端点 ⇒ 同样**不注入**（与旧形状逐字一致）', async () => {
    const dir = makeTempDir();
    const fake = createFakeProcessFactory({ stdout: RUN_LINES });
    const transport = createCliTransport(
      createDshAdapter({
        dshRunner: 'local',
        dshModelEndpoint: endpointFrom(
          baseConfig({ kind: 'env', name: 'STRATIX_DSH_STUB_KEY' })
        ),
        dshPatchDir: path.join(dir, 'dsh'),
      }),
      { factory: fake.factory }
    );
    await collect(transport.spawn('列目录'));
    expect(fake.spawnOptions[0].env ?? {}).not.toHaveProperty('STRATIX_DSH_STUB_KEY');
  });

  test('`file` 形状端点 ⇒ 值进子进程环境（通道名），argv 与覆盖层里只有通道名', async () => {
    const dir = makeTempDir();
    const secretFile = path.join(dir, 'token');
    writeFileSync(secretFile, `${SENTINEL}\n`, 'utf-8');
    const patchDir = path.join(dir, 'dsh');
    const fake = createFakeProcessFactory({ stdout: RUN_LINES });
    const transport = createCliTransport(
      createDshAdapter({
        dshRunner: 'local',
        dshModelEndpoint: endpointFrom(
          baseConfig({ kind: 'file', path: secretFile, targetEnv: 'STRATIX_WIRE_KEY' })
        ),
        dshPatchDir: patchDir,
      }),
      { factory: fake.factory }
    );
    const events = await collect(transport.spawn('列目录'));
    expect(events.map((event) => event.type)).toEqual(['session', 'message', 'done']);
    // 值到了唯一允许的通道。
    expect((fake.spawnOptions[0].env ?? {})['STRATIX_WIRE_KEY']).toBe(SENTINEL);
    // argv 与覆盖层里只有通道名。
    const argv = JSON.stringify(fake.calls[0].args);
    expect(argv).not.toContain(SENTINEL);
    const patchPath = fake.calls[0].args[fake.calls[0].args.indexOf('--patch') + 1];
    expect(readFileSync(patchPath, 'utf-8')).toContain('apiKeyEnv: STRATIX_WIRE_KEY');
  });

  test('`exec` 形状端点 ⇒ 走注入的解析口，值进子进程环境', async () => {
    const dir = makeTempDir();
    const fake = createFakeProcessFactory({ stdout: RUN_LINES });
    const transport = createCliTransport(
      createDshAdapter({
        dshRunner: 'local',
        dshModelEndpoint: endpointFrom(
          baseConfig({ kind: 'exec', command: 'secret-tool', targetEnv: 'STRATIX_WIRE_KEY' })
        ),
        dshPatchDir: path.join(dir, 'dsh'),
        resolveSecret: async () => ({ ok: true, value: SENTINEL }),
      }),
      { factory: fake.factory }
    );
    await collect(transport.spawn('列目录'));
    expect((fake.spawnOptions[0].env ?? {})['STRATIX_WIRE_KEY']).toBe(SENTINEL);
  });

  test('`store` 后端没注册 ⇒ 准备阶段失败（**明确说 capability 缺失**），不裸跑', async () => {
    const dir = makeTempDir();
    const fake = createFakeProcessFactory({ stdout: RUN_LINES });
    const transport = createCliTransport(
      createDshAdapter({
        dshRunner: 'local',
        dshModelEndpoint: endpointFrom(
          baseConfig({ kind: 'store', key: 'svc', provider: 'libsecret', targetEnv: 'STRATIX_WIRE_KEY' })
        ),
        dshPatchDir: path.join(dir, 'dsh'),
      }),
      { factory: fake.factory }
    );
    const events = await collect(transport.spawn('列目录'));
    const error = events.find((event) => event.type === 'error');
    expect(error).toBeDefined();
    if (error !== undefined && error.type === 'error') {
      expect(error.code).toBe('spawn_failed');
      expect(error.message).toContain('capability');
    }
    // 不许拿空凭据裸跑。
    expect(fake.calls.length).toBe(0);
  });

  test('覆盖层渲染（SecretRef 端点）⇒ 只有通道名，没有值', () => {
    const endpoint = endpointFrom(
      baseConfig({ kind: 'file', path: '/run/secrets/x', targetEnv: 'STRATIX_WIRE_KEY' })
    );
    const rendered = renderDshModelEndpointPatch(endpoint);
    expect(rendered).toContain('apiKeyEnv: STRATIX_WIRE_KEY');
    expect(rendered).not.toContain(SENTINEL);
    expect(rendered).not.toContain('/run/secrets/x');
  });
});

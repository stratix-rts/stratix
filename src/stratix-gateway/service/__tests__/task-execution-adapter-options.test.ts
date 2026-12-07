/**
 * 单测：**service 侧 adapter 的进程级配置解析**（@since task_219）。
 *
 * 覆盖四块：
 *   1. 两个环境变量都没设 ⇒ 返回 `{}`（调用方拿到的参数与 task_219 之前逐字相同）；
 *   2. 合法端点 JSON + dataDir ⇒ 端点逐项正确、覆盖层落在 `<dataDir>/dsh`；
 *   3. 非法端点 JSON / 非法运行器 ⇒ **不配端点**（dsh 走出厂路由，如实 MISSING_CREDENTIAL），
 *      告警文案含**变量名与规则**、**不含原始 JSON**（哨兵串断言）；
 *   4. `createNodeCliTransportFactory({ adapterOptions })('dsh')` 造出的 transport，
 *      其 argv 预演口含 `--patch`（接线真的落到拼参上）。
 *
 * 禁止事项：
 *   1. 真拉 dsh —— 真机往返在 scripts/dsh-endpoint-smoke.ts（探针）；
 *   2. 读宿主 process.env —— 本文件一律显式注入 env（否则机器上的环境变量会污染断言）。
 */

import path from 'path';

import type { CliTransport } from '../../../app/services/cli-transport/transport';
import {
  createNodeCliTransportFactory,
  resolveServiceAdapterOptions,
} from '../task-execution';

/** 哨兵串：告警文案里不许出现它（配置串里可能混着密钥）。 */
const SENTINEL = 'sk-SENTINEL-DO-NOT-LOG';

/** 一份合法的端点配置（JSON 串）。 */
const VALID_ENDPOINT_JSON = JSON.stringify({
  provider: 'openai-gateway',
  displayName: 'OpenAI-compatible gateway',
  api: 'openai-completions',
  baseURL: 'https://gateway.example/v1',
  model: 'stub-model-1',
  apiKeyEnv: 'STRATIX_DSH_STUB_KEY',
  contextWindow: 200000,
  maxTokens: 32000,
});

// ============================================================================
// 1. 什么都没配
// ============================================================================

describe('resolveServiceAdapterOptions：什么都没配', () => {
  test('两个变量都没设 ⇒ 深等于 {}（与 task_219 之前逐字相同）', () => {
    const result = resolveServiceAdapterOptions({ env: {} });
    expect(result).toEqual({});
    expect(Object.keys(result)).toEqual([]);
  });

  test('变量存在但是空白 ⇒ 同样当没配（不配端点、不配运行器）', () => {
    const result = resolveServiceAdapterOptions({
      env: { STRATIX_DSH_MODEL_ENDPOINT: '   ', STRATIX_DSH_RUNNER: '  ' },
    });
    expect(result).toEqual({});
    expect(Object.keys(result)).toEqual([]);
  });
});

// ============================================================================
// 2. 合法配置
// ============================================================================

describe('resolveServiceAdapterOptions：合法端点配置', () => {
  test('端点逐项正确 + 覆盖层落在 <dataDir>/dsh', () => {
    const dataDir = '/tmp/stratix-data-task-219';
    const result = resolveServiceAdapterOptions({
      env: { STRATIX_DSH_MODEL_ENDPOINT: VALID_ENDPOINT_JSON },
      dataDir,
    });

    expect(result.dshModelEndpoint).toEqual({
      provider: 'openai-gateway',
      displayName: 'OpenAI-compatible gateway',
      api: 'openai-completions',
      baseURL: 'https://gateway.example/v1',
      model: 'stub-model-1',
      apiKeyEnv: 'STRATIX_DSH_STUB_KEY',
      contextWindow: 200000,
      maxTokens: 32000,
    });
    expect(result.dshPatchDir).toBe(path.join(dataDir, 'dsh'));
    expect(result.dshRunner).toBeUndefined();
  });

  test('运行器变量合法 ⇒ dshRunner 落位（npx / local）', () => {
    expect(
      resolveServiceAdapterOptions({ env: { STRATIX_DSH_RUNNER: 'local' } }).dshRunner
    ).toBe('local');
    expect(
      resolveServiceAdapterOptions({ env: { STRATIX_DSH_RUNNER: 'npx' } }).dshRunner
    ).toBe('npx');
  });

  test('没给 dataDir ⇒ 不落 dshPatchDir（用 adapter 的缺省落点）', () => {
    const result = resolveServiceAdapterOptions({
      env: { STRATIX_DSH_MODEL_ENDPOINT: VALID_ENDPOINT_JSON },
    });
    expect(result.dshPatchDir).toBeUndefined();
    expect(result.dshModelEndpoint).toBeDefined();
  });
});

// ============================================================================
// 3. 非法配置：告警 + 不配
// ============================================================================

describe('resolveServiceAdapterOptions：非法配置 ⇒ 告警 + 不配（不吞错也不假装配好）', () => {
  test('非法端点 JSON ⇒ 不配端点，告警含变量名与规则、不含原始 JSON', () => {
    const lines: string[] = [];
    const result = resolveServiceAdapterOptions({
      env: { STRATIX_DSH_MODEL_ENDPOINT: `{ 不是 JSON ${SENTINEL}` },
      logger: (line) => lines.push(line),
    });

    expect(result.dshModelEndpoint).toBeUndefined();
    expect(lines).toHaveLength(1);
    const line = lines[0];
    expect(line).toContain('STRATIX_DSH_MODEL_ENDPOINT');
    expect(line).toContain('JSON');
    expect(line).not.toContain(SENTINEL);
  });

  test('端点配置里出现未知键（手滑写了 apiKey）⇒ 点名那个键，且不回显值', () => {
    const lines: string[] = [];
    const result = resolveServiceAdapterOptions({
      env: {
        STRATIX_DSH_MODEL_ENDPOINT: JSON.stringify({
          provider: 'openai-gateway',
          api: 'openai-completions',
          baseURL: 'https://gateway.example/v1',
          model: 'stub-model-1',
          apiKeyEnv: 'STRATIX_DSH_STUB_KEY',
          apiKey: SENTINEL,
        }),
      },
      logger: (line) => lines.push(line),
    });

    expect(result.dshModelEndpoint).toBeUndefined();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('STRATIX_DSH_MODEL_ENDPOINT');
    expect(lines[0]).toContain('apiKey');
    expect(lines[0]).not.toContain(SENTINEL);
  });

  test('非法运行器 ⇒ 不配运行器（用缺省 npx），告警含变量名与规则、不含取值', () => {
    const lines: string[] = [];
    const result = resolveServiceAdapterOptions({
      env: { STRATIX_DSH_RUNNER: `bogus-${SENTINEL}` },
      logger: (line) => lines.push(line),
    });

    expect(result.dshRunner).toBeUndefined();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('STRATIX_DSH_RUNNER');
    expect(lines[0]).toContain('npx');
    expect(lines[0]).toContain('local');
    expect(lines[0]).not.toContain(SENTINEL);
  });

  test('两个都非法 ⇒ 两条告警，端点与运行器都不配', () => {
    const lines: string[] = [];
    const result = resolveServiceAdapterOptions({
      env: {
        STRATIX_DSH_MODEL_ENDPOINT: `{ ${SENTINEL}`,
        STRATIX_DSH_RUNNER: `bogus-${SENTINEL}`,
      },
      logger: (line) => lines.push(line),
    });

    expect(result.dshModelEndpoint).toBeUndefined();
    expect(result.dshRunner).toBeUndefined();
    expect(lines).toHaveLength(2);
    expect(lines.join('\n')).not.toContain(SENTINEL);
  });

  test('没给 logger ⇒ 不炸（缺省静默）', () => {
    expect(() =>
      resolveServiceAdapterOptions({ env: { STRATIX_DSH_MODEL_ENDPOINT: '{ 坏' } })
    ).not.toThrow();
  });
});

// ============================================================================
// 4. 接线：工厂造出的 dsh transport 的 argv 含 --patch
// ============================================================================

describe('service 侧接线：adapterOptions 真的落到 dsh 的 argv 上', () => {
  test('配了端点 ⇒ dsh transport 的 argv 含 --patch 与覆盖层路径', () => {
    const dataDir = '/tmp/stratix-data-task-219-wire';
    const adapterOptions = resolveServiceAdapterOptions({
      env: { STRATIX_DSH_MODEL_ENDPOINT: VALID_ENDPOINT_JSON, STRATIX_DSH_RUNNER: 'local' },
      dataDir,
    });

    // 预演口：TaskTransportPort 只暴露 spawn，真实对象是 CliTransport（带 buildArgs）。
    const transport = createNodeCliTransportFactory({ adapterOptions })('dsh') as CliTransport;
    const args = transport.buildArgs('列目录');

    expect(args).toContain('--patch');
    expect(args[args.indexOf('--patch') + 1]).toBe(
      path.join(dataDir, 'dsh', 'model-endpoint.patch.yml')
    );
    expect(args[args.length - 1]).toBe('列目录');
    expect(transport.binary).toBe('dsh');
  });

  test('什么都没配 ⇒ argv 与 task_219 之前逐字相同（缺省 npx 运行器）', () => {
    const adapterOptions = resolveServiceAdapterOptions({ env: {} });
    const transport = createNodeCliTransportFactory({ adapterOptions })('dsh') as CliTransport;
    expect(transport.buildArgs('列目录')).toEqual([
      '-y',
      '@deepseek-ai/dsh',
      '--profile',
      'headless',
      '--json',
      '列目录',
    ]);
  });
});

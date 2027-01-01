/**
 * 单测：**service 侧 adapter 的进程级配置解析**（@since task_219）。
 *
 * 覆盖五块：
 *   1. 两个环境变量都没设 ⇒ 返回 `{}`（调用方拿到的参数与 task_219 之前逐字相同）；
 *   2. 合法端点 JSON + dataDir ⇒ 端点逐项正确、覆盖层落在 `<dataDir>/dsh`；
 *   3. 非法端点 JSON / 非法运行器 ⇒ **不配端点**（dsh 走出厂路由，如实 MISSING_CREDENTIAL），
 *      告警文案含**变量名与规则**、**不含原始 JSON**（哨兵串断言）；
 *   4. `createNodeCliTransportFactory({ adapterOptions })('dsh')` 造出的 transport，
 *      其 argv 预演口含 `--patch`（接线真的落到拼参上）；
 *   5. openclaw 嵌入式 exec 开关 `STRATIX_OPENCLAW_EXEC`（@since SAC B06a）—— 只认 `1`、缺省关、
 *      非法取值告警 + 按关处理；开了之后 argv 真的换成 exec 形态、`TMPDIR` 落 `<dataDir>/tmp`。
 *
 * 禁止事项：
 *   1. 真拉 dsh / openclaw —— 真机往返在 scripts/dsh-endpoint-smoke.ts（探针）与
 *      scripts/sac-openclaw-exec-gate.sh（门禁）；这里只走 argv 预演口，不起任何进程；
 *   2. 读宿主 process.env —— 本文件一律显式注入 env（否则机器上的环境变量会污染断言）。
 */

import path from 'path';

import {
  buildOpenclawExecArgs,
  openclawExecConfigOverride,
} from '../../../app/services/cli-transport/adapters/openclaw';
import type { CliTransport } from '../../../app/services/cli-transport/transport';
import {
  OPENCLAW_EXEC_ENV_VAR,
  createNodeCliTransportFactory,
  parseOpenclawExecSwitch,
  resolveServiceAdapterOptions,
} from '../task-execution';
import {
  PROVISION_TIMEOUT_DEFAULT_MS,
  wrapProvisionTimeoutTransport,
} from '../provision-timeout';
import {
  readDshModelEndpointParseRecord,
  resetDshModelEndpointParseRecordForTests,
} from '../../../app/services/cli-transport/dsh-endpoint';

jest.mock('../provision-timeout', () => {
  const actual = jest.requireActual('../provision-timeout') as typeof import('../provision-timeout');
  return {
    ...actual,
    wrapProvisionTimeoutTransport: jest.fn(actual.wrapProvisionTimeoutTransport),
  };
});

const wrapProvisionTimeoutTransportMock = wrapProvisionTimeoutTransport as unknown as jest.Mock;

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
      '--package',
      '@deepseek-ai/dsh',
      'dsh',
      '--profile',
      'headless',
      '--json',
      '列目录',
    ]);
  });
});

// ============================================================================
// 5. openclaw 嵌入式 exec 开关 STRATIX_OPENCLAW_EXEC（@since SAC B06a；缺省关）
// ============================================================================

/** 开关关着时的返回值（给了数据目录 ⇒ 只有 dsh 覆盖层落点这一项 —— 与改动前逐字相同）。 */
const SWITCH_OFF = (dataDir: string): Record<string, unknown> => ({ dshPatchDir: path.join(dataDir, 'dsh') });

describe('parseOpenclawExecSwitch：只认 1（纯函数，不读环境）', () => {
  test('undefined / 空白 ⇒ 关', () => {
    expect(parseOpenclawExecSwitch(undefined)).toEqual({ ok: true, enabled: false });
    expect(parseOpenclawExecSwitch('')).toEqual({ ok: true, enabled: false });
    expect(parseOpenclawExecSwitch('  \n ')).toEqual({ ok: true, enabled: false });
  });

  test('1（首尾空白不计）⇒ 开', () => {
    expect(parseOpenclawExecSwitch('1')).toEqual({ ok: true, enabled: true });
    expect(parseOpenclawExecSwitch(' 1 ')).toEqual({ ok: true, enabled: true });
  });

  test('其它取值 ⇒ 失败；错误文案只说规则、不回显取值', () => {
    for (const raw of ['0', '2', 'true', 'false', 'yes', 'no', 'on', 'off', '01', `x-${SENTINEL}`]) {
      const parsed = parseOpenclawExecSwitch(raw);
      expect(parsed.ok).toBe(false);
      if (parsed.ok) throw new Error('不应当成功');
      expect(parsed.error).toContain('1');
      expect(parsed.error).not.toContain(SENTINEL);
      expect(parsed.error).not.toContain(raw);
    }
  });
});

describe('resolveServiceAdapterOptions：STRATIX_OPENCLAW_EXEC（缺省关，行为不变）', () => {
  const DATA_DIR = '/tmp/stratix-data-sac-b6';

  test('没设 / 空白 ⇒ 关：没有 exec / tmpDir 键（与改动前逐字相同），也不打日志', () => {
    for (const raw of [undefined, '', '   '] as const) {
      const lines: string[] = [];
      const result = resolveServiceAdapterOptions({
        env: { [OPENCLAW_EXEC_ENV_VAR]: raw },
        dataDir: DATA_DIR,
        logger: (line) => lines.push(line),
      });
      expect(result).toEqual(SWITCH_OFF(DATA_DIR));
      expect(lines).toEqual([]);
    }
    // 变量名就是合同里那一个。
    expect(OPENCLAW_EXEC_ENV_VAR).toBe('STRATIX_OPENCLAW_EXEC');
  });

  test('值为 1 ⇒ 开：exec=true、tmpDir 落在 <dataDir>/tmp；不打日志', () => {
    const lines: string[] = [];
    const result = resolveServiceAdapterOptions({
      env: { [OPENCLAW_EXEC_ENV_VAR]: ' 1 ' },
      dataDir: DATA_DIR,
      logger: (line) => lines.push(line),
    });
    expect(result).toEqual({
      dshPatchDir: path.join(DATA_DIR, 'dsh'),
      exec: true,
      tmpDir: path.join(DATA_DIR, 'tmp'),
    });
    expect(lines).toEqual([]);
  });

  test('开了开关但没给 dataDir ⇒ exec=true、不钉 tmpDir（adapter 就不碰 TMPDIR）', () => {
    expect(resolveServiceAdapterOptions({ env: { [OPENCLAW_EXEC_ENV_VAR]: '1' } })).toEqual({ exec: true });
  });

  test('其它取值 ⇒ 按关处理 + 一条告警（含变量名与规则、不含取值），不配 exec / tmpDir', () => {
    for (const raw of ['0', 'true', 'yes', 'on', `1;${SENTINEL}`]) {
      const lines: string[] = [];
      const result = resolveServiceAdapterOptions({
        env: { [OPENCLAW_EXEC_ENV_VAR]: raw },
        dataDir: DATA_DIR,
        logger: (line) => lines.push(line),
      });
      expect(result).toEqual(SWITCH_OFF(DATA_DIR));
      expect(lines).toHaveLength(1);
      expect(lines[0]).toContain('STRATIX_OPENCLAW_EXEC');
      expect(lines[0]).toContain('网关');
      expect(lines[0]).toContain('只许 1');
      expect(lines[0]).not.toContain(SENTINEL);
    }
  });

  test('开关的告警与 dsh 的告警各走各的：两个都非法 ⇒ 两条，各自的配置互不影响', () => {
    const lines: string[] = [];
    const result = resolveServiceAdapterOptions({
      env: {
        STRATIX_DSH_RUNNER: `bogus-${SENTINEL}`,
        [OPENCLAW_EXEC_ENV_VAR]: `bogus-${SENTINEL}`,
      },
      logger: (line) => lines.push(line),
    });
    expect(result).toEqual({});
    expect(lines).toHaveLength(2);
    expect(lines.some((line) => line.includes('STRATIX_DSH_RUNNER'))).toBe(true);
    expect(lines.some((line) => line.includes('STRATIX_OPENCLAW_EXEC'))).toBe(true);
    expect(lines.join('\n')).not.toContain(SENTINEL);
  });

  test('没给 logger ⇒ 取值非法也不炸（缺省静默）', () => {
    expect(() => resolveServiceAdapterOptions({ env: { [OPENCLAW_EXEC_ENV_VAR]: 'yes' } })).not.toThrow();
  });
});

describe('service 侧接线：开关真的落到 openclaw transport 的 argv 上', () => {
  const WORKTREE = '/repo/.stratix/task-workspaces/task-1';
  const MODEL = 'provider/role-model-1';
  /** 开关开（带数据目录）时造出的 openclaw transport。 */
  const openclawTransport = (raw: string | undefined, dataDir?: string): CliTransport =>
    createNodeCliTransportFactory({
      adapterOptions: resolveServiceAdapterOptions({ env: { [OPENCLAW_EXEC_ENV_VAR]: raw }, dataDir }),
    })('openclaw') as CliTransport;

  test('开关开 ⇒ argv 是 exec 形态：--cwd 取派单 cwd、--model 原样、override 是合同内容、prompt 走 -- 之后', () => {
    const args = openclawTransport('1', '/tmp/stratix-data-sac-b6-wire').buildArgs('列目录', {
      cwd: WORKTREE,
      model: MODEL,
    });
    const productionArgs = buildOpenclawExecArgs('列目录', { cwd: WORKTREE, model: MODEL });
    const configPath = productionArgs[productionArgs.indexOf('--config') + 1];
    expect(configPath).toBeDefined();
    expect(args).toEqual([
      'agent',
      'exec',
      '--cwd',
      WORKTREE,
      '--model',
      MODEL,
      '--config',
      configPath,
      '--config-override',
      JSON.stringify(openclawExecConfigOverride()),
      '--json',
      '--',
      '列目录',
    ]);
  });

  test('开关开 ⇒ adapter 拿到的 tmpDir 是 <dataDir>/tmp（cli-transport 的单测钉了它会钉成子进程的 TMPDIR）', () => {
    const dataDir = '/tmp/stratix-data-sac-b6-wire';
    expect(resolveServiceAdapterOptions({ env: { [OPENCLAW_EXEC_ENV_VAR]: '1' }, dataDir })).toEqual({
      dshPatchDir: path.join(dataDir, 'dsh'),
      exec: true,
      tmpDir: path.join(dataDir, 'tmp'),
    });
  });

  test('开关关 / 没设 / 取值非法 ⇒ argv 仍是网关路径（与改动前逐字相同）；binary 不变', () => {
    const gateway = ['agent', '--message', '列目录', '--json'];
    for (const raw of [undefined, '', '0', 'true'] as const) {
      const transport = openclawTransport(raw, '/tmp/stratix-data-sac-b6-wire');
      expect(transport.buildArgs('列目录', { cwd: WORKTREE })).toEqual(gateway);
      expect(transport.binary).toBe('openclaw');
    }
  });

  test('开关只作用于 openclaw：dsh 的 argv 一个字不变', () => {
    const transport = createNodeCliTransportFactory({
      adapterOptions: resolveServiceAdapterOptions({ env: { [OPENCLAW_EXEC_ENV_VAR]: '1' } }),
    })('dsh') as CliTransport;
    expect(transport.buildArgs('列目录')).toEqual([
      '-y',
      '--package',
      '@deepseek-ai/dsh',
      'dsh',
      '--profile',
      'headless',
      '--json',
      '列目录',
    ]);
  });
});

describe('OpenClaw exec 的 provision 缺省窗口（@since mission_1798808406843_4）', () => {
  beforeEach(() => {
    wrapProvisionTimeoutTransportMock.mockClear();
  });

  const provisionOptionsFor = (exec?: boolean): Record<string, unknown> | undefined => {
    createNodeCliTransportFactory({ adapterOptions: exec === undefined ? {} : { exec } })('openclaw');
    expect(wrapProvisionTimeoutTransportMock).toHaveBeenCalledTimes(1);
    return wrapProvisionTimeoutTransportMock.mock.calls[0]?.[1];
  };

  test('exec=true ⇒ 实际护栏装配窗口 300000ms', () => {
    expect(provisionOptionsFor(true)?.timeoutMs).toBe(300_000);
  });

  test('exec=false / 未指定 ⇒ 仍走普通缺省 120000ms（不显式覆盖包装级缺省）', () => {
    for (const exec of [false, undefined] as const) {
      wrapProvisionTimeoutTransportMock.mockClear();
      const options = provisionOptionsFor(exec);
      expect(options?.timeoutMs).toBeUndefined();
      expect(options?.timeoutMs ?? PROVISION_TIMEOUT_DEFAULT_MS).toBe(120_000);
    }
  });

  test('其它执行体不安装 OpenClaw provision 护栏', () => {
    createNodeCliTransportFactory({ adapterOptions: { exec: true } })('dsh');
    createNodeCliTransportFactory({ adapterOptions: { exec: true } })('claude-code');
    expect(wrapProvisionTimeoutTransportMock).not.toHaveBeenCalled();
  });
});

// ============================================================================
// 6. dsh 端点解析登记（@since task_1798214428791_27；纯观测，行为零变化）
// ============================================================================

describe('resolveServiceAdapterOptions：dsh 端点解析登记（进程级快照，观测面）', () => {
  test('成功 ⇒ 登记 ok；失败 ⇒ 登记 invalid + 稳定原因码；返回值与既有形状逐字相同', () => {
    // 成功：登记 ok，返回值仍带端点（装配行为不变）。
    resetDshModelEndpointParseRecordForTests();
    const okResult = resolveServiceAdapterOptions({
      env: { STRATIX_DSH_MODEL_ENDPOINT: VALID_ENDPOINT_JSON },
    });
    expect(okResult.dshModelEndpoint).toBeDefined();
    expect(readDshModelEndpointParseRecord()?.status).toBe('ok');

    // 失败：登记 invalid + 原因码；返回值仍不配端点（出厂回退一个字不改），快照零泄漏。
    resetDshModelEndpointParseRecordForTests();
    const invalidResult = resolveServiceAdapterOptions({
      env: { STRATIX_DSH_MODEL_ENDPOINT: `{ 不是 JSON ${SENTINEL}` },
      logger: () => {},
    });
    expect(invalidResult.dshModelEndpoint).toBeUndefined();
    const record = readDshModelEndpointParseRecord();
    expect(record?.status).toBe('invalid');
    if (record?.status !== 'invalid') throw new Error('快照应为 invalid 态');
    expect(record.reason).toBe('invalid_json');
    expect(JSON.stringify(record)).not.toContain(SENTINEL);
  });

  test('没配端点 ⇒ 不登记（快照保持缺席，健康面按缺席如实呈现，不编数）', () => {
    resetDshModelEndpointParseRecordForTests();
    resolveServiceAdapterOptions({ env: {} });
    expect(readDshModelEndpointParseRecord()).toBeUndefined();
  });

  test('重复 resolve（boot 后的认领路径会再跑）⇒ 最后一次解析赢（覆盖，不累积）', () => {
    resetDshModelEndpointParseRecordForTests();
    resolveServiceAdapterOptions({ env: { STRATIX_DSH_MODEL_ENDPOINT: VALID_ENDPOINT_JSON } });
    resolveServiceAdapterOptions({
      env: { STRATIX_DSH_MODEL_ENDPOINT: 'deepseek-official:deepseek-flash' },
      logger: () => {},
    });
    expect(readDshModelEndpointParseRecord()).toEqual({ status: 'invalid', reason: 'invalid_json' });
  });
});

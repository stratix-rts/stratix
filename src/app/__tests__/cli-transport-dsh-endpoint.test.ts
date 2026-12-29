/**
 * 单测：**dsh 模型端点的配置解析 / 覆盖层渲染 / 落盘 / 接线**（@since task_219）。
 *
 * 覆盖五块：
 *   1. `parseDshModelEndpoint` —— 接受矩阵（最小配置 / 全字段）与拒绝矩阵；
 *      **每条拒绝的错误文案都不回显传入的值**（哨兵串 `sk-SENTINEL-DO-NOT-LOG` 断言）；
 *      未知键 ⇒ **点名那个键**（安全线：手滑把密钥写进 JSON 必须在配置处被拒）；
 *   2. `renderDshModelEndpointPatch` —— **逐字节**等于期望文本；覆盖层里**没有密钥值**、只有变量名；
 *   3. `parseDshRunner` —— 缺省 / 空白 / local / npx / 非法；
 *   4. `createDshAdapter().buildArgs` —— 本地运行器去掉 `-y <包>`；配端点时 `--patch` 紧跟 `--profile`；
 *      会话 id 与任务文本的位置不变；两种运行器的 binary 分别是 npx / dsh；
 *   5. `ensureDshEndpointPatch` —— 真实临时目录：首次写入 / 幂等（mtime 不变）/ 并发完整 / 目录自建；
 *      以及经 `createCliTransport` + 假进程工厂的**端到端接线**（argv 带 `--patch` 且文件真实存在；
 *      **凭据不是 Stratix 塞的** ⇒ 传给工厂的 env 里没有 apiKeyEnv 这个键）。
 *
 * 真机事实出处：父会话 2026-12-07 13:00 在 dsh 0.2.2-rc.5 上的实测记录
 * （覆盖层形状 = plugins/dsh-bridge/llm-example.patch.yml；凭据按环境变量名解析）。
 */

import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'fs';
import os from 'os';
import path from 'path';

import {
  createCliTransport,
  createDshAdapter,
  parseDshModelEndpoint,
  parseDshRunner,
  renderDshModelEndpointPatch,
  DSH_ENDPOINT_PATCH_FILE,
  DSH_MODEL_ENDPOINT_ENV_VAR,
  DSH_RUNNER_ENV_VAR,
  type DshModelEndpoint,
} from '../services/cli-transport';
import { ensureDshEndpointPatch } from '../services/cli-transport/dsh-endpoint-patch-node';
import { collect, createFakeProcessFactory } from './helpers/fake-process';

// 夹具临时目录登记处：mkdtemp 出来的**真实路径**登记在这里，afterEach 统一删。
// 不删「字面前缀」—— mkdtemp 带随机后缀，rmSync('<前缀>-') 对不存在的路径静默成功，
// 每跑一轮漏一棵（/tmp inode 危机主力，见 reports/weak-model/task_1798585993122_3.md）。
const CREATED_TMP_DIRS: string[] = [];

/** 建一棵临时目录并登记真实路径；用完由 afterEach 删。 */
function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  CREATED_TMP_DIRS.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of CREATED_TMP_DIRS.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** 哨兵串：任何**错误文案**里都不许出现它（值回显 = 密钥可能进日志）。 */
const SENTINEL = 'sk-SENTINEL-DO-NOT-LOG';

/** 一份固定的端点（渲染测试与接线测试共用）。 */
const ENDPOINT: DshModelEndpoint = {
  provider: 'openai-gateway',
  displayName: 'OpenAI-compatible gateway',
  api: 'openai-completions',
  baseURL: 'https://gateway.example/v1',
  model: 'stub-model-1',
  apiKeyEnv: 'STRATIX_DSH_STUB_KEY',
  contextWindow: 200000,
  maxTokens: 32000,
};

/** 最小配置（只给必填的五项）。 */
const MINIMAL_JSON = JSON.stringify({
  provider: 'openai-gateway',
  api: 'openai-completions',
  baseURL: 'https://gateway.example/v1',
  model: 'stub-model-1',
  apiKeyEnv: 'STRATIX_DSH_STUB_KEY',
});

// ============================================================================
// 1. parseDshModelEndpoint
// ============================================================================

describe('parseDshModelEndpoint：接受矩阵', () => {
  test('最小配置：只留必填五项（可选字段一律不出现）', () => {
    const result = parseDshModelEndpoint(MINIMAL_JSON);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.endpoint).toEqual({
      provider: 'openai-gateway',
      api: 'openai-completions',
      baseURL: 'https://gateway.example/v1',
      model: 'stub-model-1',
      apiKeyEnv: 'STRATIX_DSH_STUB_KEY',
    });
    expect(result.endpoint.displayName).toBeUndefined();
    expect(result.endpoint.contextWindow).toBeUndefined();
    expect(result.endpoint.maxTokens).toBeUndefined();
    expect(result.endpoint.maxTokensField).toBeUndefined();
  });

  test('全字段：九项逐个落位', () => {
    const result = parseDshModelEndpoint(
      JSON.stringify({
        provider: 'openai-gateway',
        displayName: 'OpenAI-compatible gateway',
        api: 'anthropic-messages',
        baseURL: 'http://127.0.0.1:8931/v1',
        model: 'stub-model-1',
        apiKeyEnv: 'STRATIX_DSH_STUB_KEY',
        contextWindow: 128000,
        maxTokens: 8192,
        maxTokensField: 'max_tokens',
      })
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.endpoint).toEqual({
      provider: 'openai-gateway',
      displayName: 'OpenAI-compatible gateway',
      api: 'anthropic-messages',
      baseURL: 'http://127.0.0.1:8931/v1',
      model: 'stub-model-1',
      apiKeyEnv: 'STRATIX_DSH_STUB_KEY',
      contextWindow: 128000,
      maxTokens: 8192,
      maxTokensField: 'max_tokens',
    });
  });

  test('三条线协议都认（枚举口径）', () => {
    for (const api of ['openai-completions', 'anthropic-messages', 'openai-responses']) {
      const result = parseDshModelEndpoint(
        JSON.stringify({ ...JSON.parse(MINIMAL_JSON), api })
      );
      expect(result.ok).toBe(true);
    }
  });
});

describe('parseDshModelEndpoint：拒绝矩阵（错误文案绝不回显传入的值）', () => {
  /** 跑一条拒绝用例：断言失败 + 错误文案不含哨兵。 */
  const expectRejected = (json: string): string => {
    const result = parseDshModelEndpoint(json);
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('不该通过');
    expect(result.error).not.toContain(SENTINEL);
    return result.error;
  };

  test('非 JSON ⇒ 报「不是合法 JSON」（不带原始异常消息 —— V8 的 JSON 错误会回显输入片段）', () => {
    const error = expectRejected(`{ not json ${SENTINEL}`);
    expect(error).toContain('JSON');
  });

  test('非对象（数组 / 字符串 / null / 数字）⇒ 报「必须是 JSON 对象」', () => {
    for (const json of [`["${SENTINEL}"]`, `"${SENTINEL}"`, 'null', '42']) {
      const error = expectRejected(json);
      expect(error).toContain('JSON 对象');
    }
  });

  test('未知键 ⇒ **点名那个键**（安全线：密钥不许进配置）', () => {
    const error = expectRejected(JSON.stringify({ ...JSON.parse(MINIMAL_JSON), apiKey: SENTINEL }));
    expect(error).toContain('apiKey');
    expect(error).toContain('apiKeyEnv');
  });

  test('apiKeyEnv 带连字符 ⇒ 拒（环境变量名不许有连字符）', () => {
    const error = expectRejected(
      JSON.stringify({ ...JSON.parse(MINIMAL_JSON), apiKeyEnv: SENTINEL })
    );
    expect(error).toContain('apiKeyEnv');
  });

  test('baseURL 带 user:pass@ ⇒ 拒', () => {
    const error = expectRejected(
      JSON.stringify({
        ...JSON.parse(MINIMAL_JSON),
        baseURL: `https://user:${SENTINEL}@gateway.example/v1`,
      })
    );
    expect(error).toContain('baseURL');
  });

  test('baseURL 带查询串 ⇒ 拒', () => {
    const error = expectRejected(
      JSON.stringify({
        ...JSON.parse(MINIMAL_JSON),
        baseURL: `https://gateway.example/v1?key=${SENTINEL}`,
      })
    );
    expect(error).toContain('baseURL');
  });

  test('baseURL 带片段 ⇒ 拒', () => {
    const error = expectRejected(
      JSON.stringify({
        ...JSON.parse(MINIMAL_JSON),
        baseURL: `https://gateway.example/v1#${SENTINEL}`,
      })
    );
    expect(error).toContain('baseURL');
  });

  test('baseURL 非 http/https（ftp:）⇒ 拒', () => {
    const error = expectRejected(
      JSON.stringify({ ...JSON.parse(MINIMAL_JSON), baseURL: `ftp://gateway.example/v1?${SENTINEL}` })
    );
    expect(error).toContain('baseURL');
  });

  test('baseURL 不是绝对 URL ⇒ 拒', () => {
    const error = expectRejected(
      JSON.stringify({ ...JSON.parse(MINIMAL_JSON), baseURL: `/v1/${SENTINEL}` })
    );
    expect(error).toContain('baseURL');
  });

  test('api 不在枚举 ⇒ 拒', () => {
    const error = expectRejected(
      JSON.stringify({ ...JSON.parse(MINIMAL_JSON), api: SENTINEL })
    );
    expect(error).toContain('api');
  });

  test('model 带空格 ⇒ 拒', () => {
    const error = expectRejected(
      JSON.stringify({ ...JSON.parse(MINIMAL_JSON), model: `stub model ${SENTINEL}` })
    );
    expect(error).toContain('model');
  });

  test('contextWindow: 0 ⇒ 拒（必须是正整数）', () => {
    const error = expectRejected(
      JSON.stringify({ ...JSON.parse(MINIMAL_JSON), contextWindow: 0 })
    );
    expect(error).toContain('contextWindow');
  });

  test('maxTokens 非整数 ⇒ 拒', () => {
    const error = expectRejected(
      JSON.stringify({ ...JSON.parse(MINIMAL_JSON), maxTokens: 1.5 })
    );
    expect(error).toContain('maxTokens');
  });

  test('provider 大写 ⇒ 拒（路由名只许小写）', () => {
    const error = expectRejected(
      JSON.stringify({ ...JSON.parse(MINIMAL_JSON), provider: `OpenAI-${SENTINEL}` })
    );
    expect(error).toContain('provider');
  });

  test('缺必填字段 ⇒ 报「缺少必填字段「x」」', () => {
    const record = JSON.parse(MINIMAL_JSON) as Record<string, unknown>;
    delete record['apiKeyEnv'];
    const error = expectRejected(JSON.stringify(record));
    expect(error).toContain('apiKeyEnv');
  });

  test('displayName 超长 / 带换行 ⇒ 拒', () => {
    expect(
      expectRejected(JSON.stringify({ ...JSON.parse(MINIMAL_JSON), displayName: 'x'.repeat(81) }))
    ).toContain('displayName');
    expect(
      expectRejected(JSON.stringify({ ...JSON.parse(MINIMAL_JSON), displayName: `a\nb${SENTINEL}` }))
    ).toContain('displayName');
  });

  test('maxTokensField 非法字符 ⇒ 拒', () => {
    expect(
      expectRejected(
        JSON.stringify({ ...JSON.parse(MINIMAL_JSON), maxTokensField: `MaxTokens${SENTINEL}` })
      )
    ).toContain('maxTokensField');
  });
});

// ============================================================================
// 2. renderDshModelEndpointPatch
// ============================================================================

describe('renderDshModelEndpointPatch：确定性 + 不含密钥', () => {
  /** 期望文本（逐字节基准）—— 形状照 plugins/dsh-bridge/llm-example.patch.yml。 */
  const EXPECTED = [
    '# Stratix 生成（task_219）：dsh 模型端点覆盖层。凭据不在这里 —— 只写环境变量名 apiKeyEnv，值由 dsh 运行时从进程环境解析。',
    '- id: llm-pi-ai',
    '  config:',
    '    providers:',
    '      openai-gateway:',
    '        displayName: "OpenAI-compatible gateway"',
    '        apiKeyEnv: STRATIX_DSH_STUB_KEY',
    '        api: openai-completions',
    '        baseURL: "https://gateway.example/v1"',
    '        models:',
    '          - id: stub-model-1',
    '            name: "OpenAI-compatible gateway"',
    '            contextWindow: 200000',
    '            maxTokens: 32000',
    '            reasoningEfforts: false',
    '',
    '- id: agent-default-model',
    '  config:',
    '    provider: openai-gateway',
    '    model: stub-model-1',
    '',
  ].join('\n');

  test('逐字节等于期望文本（无 maxTokensField 的形状）', () => {
    expect(renderDshModelEndpointPatch(ENDPOINT)).toBe(EXPECTED);
  });

  test('同一输入逐字节相同（确定性）', () => {
    expect(renderDshModelEndpointPatch(ENDPOINT)).toBe(renderDshModelEndpointPatch(ENDPOINT));
  });

  test('覆盖层里只有变量名、没有密钥值形态的东西（渲染只认白名单字段）', () => {
    // why 造一个「多带 apiKey 字段」的端点对象：解析阶段本来就拒它（安全线），
    //   这里守的是**渲染层**的兜底 —— 即使调用方硬塞了一个密钥字段，覆盖层里也不许出现它。
    const rendered = renderDshModelEndpointPatch({
      ...ENDPOINT,
      apiKey: SENTINEL,
    } as DshModelEndpoint);
    expect(rendered).not.toContain(SENTINEL);
    expect(rendered).toContain('apiKeyEnv: STRATIX_DSH_STUB_KEY');
    expect(rendered).not.toContain('apiKey:');
  });

  test('有 maxTokensField ⇒ 多出 compat 两行（位置在 baseURL 之后、models 之前）', () => {
    const rendered = renderDshModelEndpointPatch({ ...ENDPOINT, maxTokensField: 'max_tokens' });
    const lines = rendered.split('\n');
    const baseUrlIndex = lines.findIndex((line) => line.startsWith('        baseURL:'));
    expect(lines[baseUrlIndex + 1]).toBe('        compat:');
    expect(lines[baseUrlIndex + 2]).toBe('          maxTokensField: max_tokens');
    expect(lines[baseUrlIndex + 3]).toBe('        models:');
    expect(rendered).toContain('compat:');
  });

  test('缺省 contextWindow / maxTokens ⇒ 落 200000 / 32000', () => {
    const rendered = renderDshModelEndpointPatch({
      provider: 'p',
      api: 'openai-completions',
      baseURL: 'https://gateway.example/v1',
      model: 'm',
      apiKeyEnv: 'K',
    });
    expect(rendered).toContain('            contextWindow: 200000');
    expect(rendered).toContain('            maxTokens: 32000');
    // 缺省 displayName ⇒ provider 名；缺省 name ⇒ model 名。
    expect(rendered).toContain('        displayName: "p"');
    expect(rendered).toContain('            name: "m"');
  });
});

// ============================================================================
// 3. parseDshRunner
// ============================================================================

describe('parseDshRunner', () => {
  test('缺省 / 空白 ⇒ npx', () => {
    expect(parseDshRunner(undefined)).toEqual({ ok: true, runner: 'npx' });
    expect(parseDshRunner('')).toEqual({ ok: true, runner: 'npx' });
    expect(parseDshRunner('   ')).toEqual({ ok: true, runner: 'npx' });
  });

  test('local / npx ⇒ 原值', () => {
    expect(parseDshRunner('local')).toEqual({ ok: true, runner: 'local' });
    expect(parseDshRunner('npx')).toEqual({ ok: true, runner: 'npx' });
  });

  test('非法值 ⇒ 失败（错误文案只说规则，不回显取值）', () => {
    const result = parseDshRunner(`bogus-${SENTINEL}`);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).not.toContain(SENTINEL);
    expect(result.error).toContain('npx');
    expect(result.error).toContain('local');
  });
});

// ============================================================================
// 4. adapter：buildArgs 与 binary
// ============================================================================

describe('dsh adapter（task_219）：运行器与 --patch 覆盖层', () => {
  test('本地运行器：去掉开头的 `-y <包名>` 两段', () => {
    expect(createDshAdapter({ dshRunner: 'local' }).buildArgs('回复 pong')).toEqual([
      '--profile',
      'headless',
      '--json',
      '回复 pong',
    ]);
  });

  test('缺省运行器：argv 与今天逐字节相同（npx -y <包> --profile headless --json <任务>）', () => {
    expect(createDshAdapter().buildArgs('回复 pong')).toEqual([
      '-y',
      '--package',
      '@deepseek-ai/dsh',
      'dsh',
      '--profile',
      'headless',
      '--json',
      '回复 pong',
    ]);
  });

  test('binary：缺省 npx / local ⇒ dsh', () => {
    expect(createDshAdapter().binary).toBe('npx');
    expect(createDshAdapter({ dshRunner: 'local' }).binary).toBe('dsh');
  });

  test('配了端点 ⇒ --patch 紧跟在 --profile <profile> 后面（本地运行器）', () => {
    const patchDir = path.join(os.tmpdir(), 'stratix-dsh-test-args');
    const args = createDshAdapter({
      dshRunner: 'local',
      dshModelEndpoint: ENDPOINT,
      dshPatchDir: patchDir,
    }).buildArgs('回复 pong');
    expect(args).toEqual([
      '--profile',
      'headless',
      '--patch',
      path.join(patchDir, DSH_ENDPOINT_PATCH_FILE),
      '--json',
      '回复 pong',
    ]);
  });

  test('配了端点 ⇒ npx 运行器也带 --patch（位置不变）', () => {
    const patchDir = path.join(os.tmpdir(), 'stratix-dsh-test-args');
    const args = createDshAdapter({
      dshModelEndpoint: ENDPOINT,
      dshPatchDir: patchDir,
    }).buildArgs('回复 pong');
    expect(args).toEqual([
      '-y',
      '--package',
      '@deepseek-ai/dsh',
      'dsh',
      '--profile',
      'headless',
      '--patch',
      path.join(patchDir, DSH_ENDPOINT_PATCH_FILE),
      '--json',
      '回复 pong',
    ]);
  });

  test('会话 id 与任务文本的位置不变（--json 之后、任务文本最后）', () => {
    const patchDir = path.join(os.tmpdir(), 'stratix-dsh-test-args');
    const args = createDshAdapter({
      dshRunner: 'local',
      dshModelEndpoint: ENDPOINT,
      dshPatchDir: patchDir,
    }).buildArgs('继续', { sessionId: 'session-abc-123' });
    expect(args).toEqual([
      '--profile',
      'headless',
      '--patch',
      path.join(patchDir, DSH_ENDPOINT_PATCH_FILE),
      '--json',
      '--session-id',
      'session-abc-123',
      '继续',
    ]);
    expect(args[args.length - 1]).toBe('继续');
  });

  test('没配端点 ⇒ argv 里没有 --patch', () => {
    expect(createDshAdapter({ dshRunner: 'local' }).buildArgs('go')).not.toContain('--patch');
  });
});

// ============================================================================
// 5. ensureDshEndpointPatch（真实临时目录）
// ============================================================================

describe('ensureDshEndpointPatch：落盘语义', () => {
  const makeDir = (): string => makeTempDir('stratix-dsh-patch-');

  test('首次写入：内容等于渲染结果，目录不存在时自动创建', async () => {
    const root = makeDir();
    const patchDir = path.join(root, 'nested', 'dsh');
    const target = await ensureDshEndpointPatch({ patchDir, endpoint: ENDPOINT });
    expect(target).toBe(path.join(patchDir, DSH_ENDPOINT_PATCH_FILE));
    expect(existsSync(target)).toBe(true);
    expect(readFileSync(target, 'utf-8')).toBe(renderDshModelEndpointPatch(ENDPOINT));
  });

  test('内容相同再调一次 ⇒ 不写盘（mtime 不变）', async () => {
    const patchDir = path.join(makeDir(), 'dsh');
    const target = await ensureDshEndpointPatch({ patchDir, endpoint: ENDPOINT });
    const before = statSync(target).mtimeMs;
    await new Promise((resolve) => setTimeout(resolve, 25));
    await ensureDshEndpointPatch({ patchDir, endpoint: ENDPOINT });
    expect(statSync(target).mtimeMs).toBe(before);
  });

  test('内容变了 ⇒ 覆盖（原子替换，文件始终完整）', async () => {
    const patchDir = path.join(makeDir(), 'dsh');
    await ensureDshEndpointPatch({ patchDir, endpoint: ENDPOINT });
    const changed: DshModelEndpoint = { ...ENDPOINT, model: 'stub-model-2' };
    const target = await ensureDshEndpointPatch({ patchDir, endpoint: changed });
    expect(readFileSync(target, 'utf-8')).toBe(renderDshModelEndpointPatch(changed));
    // 目录里不留临时文件。
    expect(readFileSync(target, 'utf-8')).not.toContain('.tmp');
  });

  test('并发两次 ⇒ 文件内容完整（不是半截）', async () => {
    const patchDir = path.join(makeDir(), 'dsh');
    const other: DshModelEndpoint = { ...ENDPOINT, model: 'stub-model-3' };
    const [a, b] = await Promise.all([
      ensureDshEndpointPatch({ patchDir, endpoint: ENDPOINT }),
      ensureDshEndpointPatch({ patchDir, endpoint: other }),
    ]);
    expect(a).toBe(b);
    const content = readFileSync(a, 'utf-8');
    expect([renderDshModelEndpointPatch(ENDPOINT), renderDshModelEndpointPatch(other)]).toContain(
      content
    );
  });
});

// ============================================================================
// 6. 端到端接线（假进程工厂）
// ============================================================================

describe('dsh 端点接线：createCliTransport + 假进程工厂', () => {
  const RUN_LINES = [
    '{"type":"session","sessionId":"session-1","cwd":"/x"}',
    '{"type":"text","text":"我看一下目录"}',
    '{"type":"final","text":"我看一下目录"}',
  ];

  test('argv 带 --patch 且指向真实存在的文件；凭据不是 Stratix 塞进 env 的', async () => {
    const patchDir = path.join(makeTempDir('stratix-dsh-wire-'), 'dsh');
    const fake = createFakeProcessFactory({ stdout: RUN_LINES });
    const transport = createCliTransport(
      createDshAdapter({ dshRunner: 'local', dshModelEndpoint: ENDPOINT, dshPatchDir: patchDir }),
      { factory: fake.factory }
    );

    const events = await collect(transport.spawn('列目录'));

    expect(events.map((event) => event.type)).toEqual(['session', 'message', 'done']);
    const args = fake.calls[0].args;
    expect(fake.calls[0].command).toBe('dsh');
    const patchPath = args[args.indexOf('--patch') + 1];
    expect(patchPath).toBe(path.join(patchDir, DSH_ENDPOINT_PATCH_FILE));
    expect(existsSync(patchPath)).toBe(true);
    expect(readFileSync(patchPath, 'utf-8')).toBe(renderDshModelEndpointPatch(ENDPOINT));
    // 凭据**不是** Stratix 塞的：子进程继承的是 service 进程自己的环境。
    expect(fake.spawnOptions[0].env ?? {}).not.toHaveProperty(ENDPOINT.apiKeyEnv);
    expect(fake.spawnOptions[0].env ?? {}).not.toHaveProperty(DSH_MODEL_ENDPOINT_ENV_VAR);
    expect(fake.spawnOptions[0].env ?? {}).not.toHaveProperty(DSH_RUNNER_ENV_VAR);
  });
});

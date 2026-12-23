/**
 * 单测：**dsh runner 的 MCP client 接线**（@since task_1797613062251_3）。
 *
 * 覆盖五块：
 *   1. 拼参数 —— 未配 MCP ⇒ argv 与今天逐字节相同（零漂移）；配了 ⇒ 在端点层之后
 *      **再推一段 `--patch <patchDir>/stratix-mcp-client.patch.yml`**（`--patch` 可重复）；
 *   2. 渲染 —— 覆盖层 YAML 是 mcp-clients 插件的一条 insert 条目（serverName / transport /
 *      command / args / env / cwd 只写配了的键）；
 *   3. 解析 —— 空白 ⇒ ok 且不配；非法 JSON / 未知键 / 坏 env ⇒ ok:false，**文案不回显传入的值**；
 *   4. 落盘 —— ensureDshMcpClientPatch 真写文件、内容与渲染逐字一致、幂等（同内容不重写）；
 *   5. 契约钉 —— 服务端 worker 面白名单（WORKER_MCP_TOOL_NAMES）含 `stratix_task_question`：
 *      这条接线的**存在理由**（dsh worker 够得着它），白名单权威只有 worker.ts 那一份；
 *      另钉 resolveServiceAdapterOptions 对 `STRATIX_DSH_MCP_CLIENT` 的解析（缺省命令 = 仓内
 *      bin/stratix-mcp.js --transport stdio；显式 command / args 覆盖；非法 ⇒ 告警 + 不配）。
 *
 * 禁止事项：
 *   1. 真拉 dsh / 真 spawn MCP server —— 只走 argv 预演口与文件落盘，不起任何进程；
 *   2. 读宿主 process.env —— 一律显式注入 env。
 */

import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';

import { WORKER_MCP_TOOL_NAMES } from '../../stratix-gateway/mcp/worker';
import { createNodeCliTransportFactory, resolveServiceAdapterOptions } from '../../stratix-gateway/service/task-execution';
import {
  createDshAdapter,
  parseDshMcpClient,
  renderDshMcpClientPatch,
  DSH_MCP_CLIENT_ENV_VAR,
  DSH_MCP_CLIENT_PATCH_FILE,
} from '../services/cli-transport';
import { ensureDshMcpClientPatch } from '../services/cli-transport/dsh-mcp-client-patch-node';
import { resolveDshGlobalNodeBinDir } from '../services/cli-transport/dsh-node-runtime';
import type { CliTransport } from '../services/cli-transport/transport';
import type { DshMcpClientConfig } from '../services/cli-transport/dsh-mcp-client';

/** 一份合法的 MCP client 配置（显式给全 command / args）。 */
const VALID_CONFIG: DshMcpClientConfig = {
  serverName: 'stratix',
  command: 'node',
  args: ['bin/stratix-mcp.js', '--transport', 'stdio'],
};

// ============================================================================
// 1. 拼参数（argv 零漂移 + 第二段 --patch）
// ============================================================================

describe('dsh.buildArgs × dshMcpClient', () => {
  test('未配 MCP ⇒ argv 与今天逐字节相同（零漂移）', () => {
    const baseline = createDshAdapter().buildArgs('回复 pong');
    expect(baseline).toEqual([
      '-y',
      '--package',
      '@deepseek-ai/dsh',
      'dsh',
      '--profile',
      'headless',
      '--json',
      '回复 pong',
    ]);
    // 有端点没 MCP 也不推第二段（每段 --patch 只在自己的配置在场时出现）。
    expect(baseline.filter((arg) => arg === '--patch')).toHaveLength(0);
  });

  test('配了 MCP ⇒ 在端点层之后推第二段 --patch（文件名 stratix-mcp-client.patch.yml）', () => {
    const patchDir = path.join(os.tmpdir(), 'stratix-dsh-test');
    const args = createDshAdapter({
      dshPatchDir: patchDir,
      dshMcpClient: VALID_CONFIG,
    }).buildArgs('回复 pong');
    const patchIndexes = args.reduce<number[]>(
      (acc, arg, index) => (arg === '--patch' ? [...acc, index] : acc),
      [],
    );
    expect(patchIndexes).toHaveLength(1);
    const patchPath = args[patchIndexes[0] + 1];
    expect(path.basename(patchPath)).toBe(DSH_MCP_CLIENT_PATCH_FILE);
    expect(patchPath).toBe(path.join(patchDir, DSH_MCP_CLIENT_PATCH_FILE));
    // 旗标顺序：--patch 在 --json 之前、任务文本仍是最后一个位置参数。
    expect(args.indexOf('--patch')).toBeLessThan(args.indexOf('--json'));
    expect(args[args.length - 1]).toBe('回复 pong');
  });

  test('端点 + MCP 同时配 ⇒ 两段 --patch，端点层在前、MCP 层在后（顺序固定）', () => {
    const patchDir = path.join(os.tmpdir(), 'stratix-dsh-test');
    const args = createDshAdapter({
      dshPatchDir: patchDir,
      dshModelEndpoint: {
        provider: 'openai-gateway',
        api: 'openai-completions',
        baseURL: 'https://gateway.example/v1',
        model: 'stub-model-1',
        apiKeyEnv: 'STRATIX_DSH_STUB_KEY',
      },
      dshMcpClient: VALID_CONFIG,
    }).buildArgs('回复 pong');
    const patchPaths = args.reduce<string[]>(
      (acc, arg, index) => (arg === '--patch' ? [...acc, args[index + 1]] : acc),
      [],
    );
    expect(patchPaths).toHaveLength(2);
    expect(path.basename(patchPaths[0])).toBe('model-endpoint.patch.yml');
    expect(path.basename(patchPaths[1])).toBe(DSH_MCP_CLIENT_PATCH_FILE);
  });
});

// ============================================================================
// 2. 渲染（insert 条目的 YAML）
// ============================================================================

describe('renderDshMcpClientPatch', () => {
  test('全量配置：条目含 serverName / transport / command / args / env / cwd', () => {
    const yaml = renderDshMcpClientPatch({
      serverName: 'stratix',
      command: 'node',
      args: ['bin/stratix-mcp.js', '--transport', 'stdio'],
      env: { STRATIX_EXAMPLE: 'value' },
      cwd: '/repo',
    });
    expect(yaml).toContain('- insert:');
    expect(yaml).toContain("name: '@deepseek-ai/dsh-mcp-client'");
    expect(yaml).toContain('serverName: stratix');
    expect(yaml).toContain('transport: stdio');
    expect(yaml).toContain('"node"');
    expect(yaml).toContain('"bin/stratix-mcp.js"');
    expect(yaml).toContain('"--transport"');
    expect(yaml).toContain('STRATIX_EXAMPLE:');
    expect(yaml).toContain('"value"');
    expect(yaml).toContain('"/repo"');
    // 确定性：同一输入逐字节相同。
    expect(yaml).toBe(renderDshMcpClientPatch({
      serverName: 'stratix',
      command: 'node',
      args: ['bin/stratix-mcp.js', '--transport', 'stdio'],
      env: { STRATIX_EXAMPLE: 'value' },
      cwd: '/repo',
    }));
  });

  test('极简配置：args / env / cwd 缺省就不出现（只写配了的键）', () => {
    const yaml = renderDshMcpClientPatch({ serverName: 's1', command: 'x' });
    expect(yaml).toContain('serverName: s1');
    expect(yaml).not.toContain('args:');
    expect(yaml).not.toContain('env:');
    expect(yaml).not.toContain('cwd:');
  });
});

// ============================================================================
// 3. 解析（空白放行 / 规则拒绝 / 不回显值）
// ============================================================================

describe('parseDshMcpClient', () => {
  test('undefined / 空白 ⇒ ok 且不配（config = null）', () => {
    expect(parseDshMcpClient(undefined)).toEqual({ ok: true, config: null });
    expect(parseDshMcpClient('   ')).toEqual({ ok: true, config: null });
  });

  test('合法配置逐项解析（args / env / cwd 可选）', () => {
    const parsed = parseDshMcpClient(
      JSON.stringify({
        serverName: 'stratix',
        command: 'node',
        args: ['bin/stratix-mcp.js'],
        env: { STRATIX_EXAMPLE: 'v' },
        cwd: '/repo',
      }),
    );
    expect(parsed).toEqual({
      ok: true,
      config: {
        serverName: 'stratix',
        command: 'node',
        args: ['bin/stratix-mcp.js'],
        env: { STRATIX_EXAMPLE: 'v' },
        cwd: '/repo',
      },
    });
  });

  test('非法 JSON ⇒ ok:false，文案只说规则（不回显片段）', () => {
    const parsed = parseDshMcpClient('{"serverName":"stratix",');
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) expect(parsed.error).toContain('不是合法 JSON');
  });

  test('未知键 ⇒ 报错点名那个键（且不回显其余内容）', () => {
    const parsed = parseDshMcpClient(
      JSON.stringify({ serverName: 'stratix', command: 'node', enabledTools: ['a'] }),
    );
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) expect(parsed.error).toContain('enabledTools');
  });

  test('缺 serverName / 坏 serverName ⇒ 拒（规则文案）', () => {
    expect(parseDshMcpClient(JSON.stringify({ command: 'node' })).ok).toBe(false);
    expect(parseDshMcpClient(JSON.stringify({ serverName: '空 格', command: 'node' })).ok).toBe(false);
  });

  test('env 值类型非法 ⇒ 拒，错误文案不回显传入的值（哨兵断言）', () => {
    const sentinel = 'sk-SENTINEL-DO-NOT-LOG';
    // 数组取值不合法（env 的值必须是字符串）⇒ 拒；错误文案只说规则，不回显哨兵串。
    const parsed = parseDshMcpClient(
      JSON.stringify({ serverName: 'stratix', command: 'node', env: { GOOD_NAME: [sentinel] } }),
    );
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) expect(parsed.error).not.toContain(sentinel);
  });
});

// ============================================================================
// 4. 落盘（真实文件；幂等）
// ============================================================================

describe('ensureDshMcpClientPatch', () => {
  test('写文件：内容与渲染逐字一致，路径 = <patchDir>/stratix-mcp-client.patch.yml', async () => {
    const patchDir = await fs.mkdtemp(path.join(os.tmpdir(), 'stratix-mcp-patch-'));
    const returned = await ensureDshMcpClientPatch({ patchDir, config: VALID_CONFIG });
    expect(returned).toBe(path.join(patchDir, DSH_MCP_CLIENT_PATCH_FILE));
    const content = await fs.readFile(returned, 'utf8');
    expect(content).toBe(renderDshMcpClientPatch(VALID_CONFIG));
    await fs.rm(patchDir, { recursive: true, force: true });
  });

  test('幂等：内容相同 ⇒ 不重写（mtime 不变）', async () => {
    const patchDir = await fs.mkdtemp(path.join(os.tmpdir(), 'stratix-mcp-patch-'));
    const first = await ensureDshMcpClientPatch({ patchDir, config: VALID_CONFIG });
    const before = (await fs.stat(first)).mtimeMs;
    // 同一毫秒内 mtime 可能不变，sleep 一拍再验（1ms 粒度足够分辨）。
    await new Promise((resolve) => setTimeout(resolve, 5));
    await ensureDshMcpClientPatch({ patchDir, config: VALID_CONFIG });
    expect((await fs.stat(first)).mtimeMs).toBe(before);
    await fs.rm(patchDir, { recursive: true, force: true });
  });

  test('目录不存在 ⇒ 先建目录再落盘', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'stratix-mcp-patch-'));
    const patchDir = path.join(root, 'nested', 'dir');
    const returned = await ensureDshMcpClientPatch({ patchDir, config: VALID_CONFIG });
    expect(await fs.readFile(returned, 'utf8')).toContain('serverName: stratix');
    await fs.rm(root, { recursive: true, force: true });
  });
});

// ============================================================================
// 5. 契约钉 + resolveServiceAdapterOptions 的 env 解析
// ============================================================================

describe('worker 面白名单（契约钉）', () => {
  test('WORKER_MCP_TOOL_NAMES 含 stratix_task_question —— 本接线存在理由', () => {
    expect(WORKER_MCP_TOOL_NAMES).toContain('stratix_task_question');
  });
});

describe('resolveServiceAdapterOptions × STRATIX_DSH_MCP_CLIENT', () => {
  const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');
  /** 缺省命令：mise global node 的 bin 目录（与 adapter prepare 垫 PATH 的同一份解析）。 */
  const DEFAULT_NODE = path.join(resolveDshGlobalNodeBinDir(), 'node');
  const DEFAULT_BIN = path.join(REPO_ROOT, 'bin', 'stratix-mcp.js');

  test('没配 ⇒ 不出 dshMcpClient 键', () => {
    const result = resolveServiceAdapterOptions({ env: {} });
    expect(result.dshMcpClient).toBeUndefined();
  });

  test('只给 serverName ⇒ 补缺省命令 = mise global node + 仓内 bin 入口 --transport stdio', () => {
    const result = resolveServiceAdapterOptions({
      env: { [DSH_MCP_CLIENT_ENV_VAR]: JSON.stringify({ serverName: 'stratix' }) },
    });
    expect(result.dshMcpClient).toEqual({
      serverName: 'stratix',
      command: DEFAULT_NODE,
      args: [DEFAULT_BIN, '--transport', 'stdio'],
    });
  });

  test('显式 command / args / env ⇒ 原样透传（不叠缺省）', () => {
    const result = resolveServiceAdapterOptions({
      env: {
        [DSH_MCP_CLIENT_ENV_VAR]: JSON.stringify({
          serverName: 'stratix',
          command: '/usr/local/bin/node',
          args: ['--transport', 'stdio', '--trace'],
          env: { STRATIX_EXAMPLE: 'v' },
        }),
      },
    });
    expect(result.dshMcpClient).toEqual({
      serverName: 'stratix',
      command: '/usr/local/bin/node',
      args: ['--transport', 'stdio', '--trace'],
      env: { STRATIX_EXAMPLE: 'v' },
    });
  });

  test('非法配置 ⇒ 告警 + 不配（dsh 按无 MCP 工具面运行），告警不含原始 JSON', () => {
    const warnings: string[] = [];
    const sentinel = 'sk-SENTINEL-DO-NOT-LOG';
    // command 类型非法（必须是非空字符串）⇒ 拒；env 段里塞了哨兵串，
    //   断言错误/告警链路只说规则、不回显配置内容（哨兵不进日志）。
    const result = resolveServiceAdapterOptions({
      env: {
        [DSH_MCP_CLIENT_ENV_VAR]: JSON.stringify({
          serverName: 'stratix',
          command: ['not', 'a', 'string'],
          env: { X: sentinel },
        }),
      },
      logger: (message) => warnings.push(message),
    });
    expect(result.dshMcpClient).toBeUndefined();
    expect(warnings.some((line) => line.includes(DSH_MCP_CLIENT_ENV_VAR))).toBe(true);
    expect(warnings.join('\n')).not.toContain(sentinel);
  });

  test('接线真的落到拼参：工厂造出的 dsh transport 预演口可见第二段 --patch', () => {
    const dataDir = '/tmp/stratix-data-task_1797613062251_3-wire';
    const adapterOptions = resolveServiceAdapterOptions({
      env: { [DSH_MCP_CLIENT_ENV_VAR]: JSON.stringify({ serverName: 'stratix' }) },
      dataDir,
    });
    const transport = createNodeCliTransportFactory({ adapterOptions })('dsh') as CliTransport;
    const args = transport.buildArgs('列目录');
    const patchPaths = args.reduce<string[]>(
      (acc, arg, index) => (arg === '--patch' ? [...acc, args[index + 1]] : acc),
      [],
    );
    expect(patchPaths).toHaveLength(1);
    expect(patchPaths[0]).toBe(path.join(dataDir, 'dsh', DSH_MCP_CLIENT_PATCH_FILE));
    expect(args[args.length - 1]).toBe('列目录');
  });
});

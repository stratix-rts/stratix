/**
 * 单测：**Claude Code 车道的 MCP client 接线**（@since task_1797781999698_38 ·
 *   mission_1797776848820_17 ③「CC/minimax 认领接线」的 CC 侧）。
 *
 * 覆盖五块（与 dsh 那层同款机制，逐条对照）：
 *   1. 拼参数 —— 未配 MCP ⇒ argv 与今天逐字节相同（零漂移）；配了 ⇒ 追加
 *      `--mcp-config <configDir>/stratix-mcp-client.json`；
 *   2. 渲染 —— 覆盖层 JSON 是 `{"mcpServers":{"<name>":{…}}}`（只写配了的键）；
 *   3. 解析 —— 与 dsh 那层**同一个校验器**（空白放行 / 非法 JSON / 未知键 / 坏 env 拒，
 *      **文案不回显传入的值**）；
 *   4. 落盘 —— ensureClaudeMcpConfig 真写文件、内容与渲染逐字一致、幂等；
 *   5. 契约钉 —— 服务端 worker 面白名单（WORKER_MCP_TOOL_NAMES）含 `stratix_task_claim`：
 *      这条接线的**存在理由**（CC 的 worker 够得着认领入口），白名单权威只有 worker.ts 那一份；
 *      另钉 resolveServiceAdapterOptions 对 `STRATIX_CLAUDE_MCP_CLIENT` 的解析。
 *
 * 禁止事项：
 *   1. 真拉 claude / 真 spawn MCP server —— 只走 argv 预演口与文件落盘，不起任何进程；
 *   2. 读宿主 process.env —— 一律显式注入 env。
 */

import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';

import { WORKER_MCP_TOOL_NAMES } from '../../stratix-gateway/mcp/worker';
import { resolveServiceAdapterOptions } from '../../stratix-gateway/service/task-execution';
import {
  createClaudeAdapter,
  parseClaudeMcpClient,
  renderClaudeMcpConfig,
  CLAUDE_MCP_CLIENT_ENV_VAR,
  CLAUDE_MCP_CONFIG_FILE,
} from '../services/cli-transport';
import { ensureClaudeMcpConfig } from '../services/cli-transport/claude-mcp-client-node';
import { resolveDshGlobalNodeBinDir } from '../services/cli-transport/dsh-node-runtime';
import type { ClaudeMcpClientConfig } from '../services/cli-transport/claude-mcp-client';

/** 一份合法的 MCP client 配置（显式给全 command / args）。 */
const VALID_CONFIG: ClaudeMcpClientConfig = {
  serverName: 'stratix',
  command: 'node',
  args: ['bin/stratix-mcp.js', '--transport', 'stdio'],
};

// ============================================================================
// 1. 拼参数（argv 零漂移 + --mcp-config）
// ============================================================================

describe('claude.buildArgs × claudeMcpClient', () => {
  test('未配 MCP ⇒ argv 里没有 --mcp-config（零漂移）', () => {
    const baseline = createClaudeAdapter().buildArgs('回复 pong');
    expect(baseline.filter((arg) => arg === '--mcp-config')).toHaveLength(0);
    // claude 的形态是 `-p <prompt> …`（prompt 在第二个位置，不在末尾）。
    expect(baseline[0]).toBe('-p');
    expect(baseline[1]).toBe('回复 pong');
  });

  test('配了 MCP ⇒ 追加 --mcp-config <configDir>/stratix-mcp-client.json', () => {
    const configDir = path.join(os.tmpdir(), 'stratix-claude-test');
    const args = createClaudeAdapter({
      claudeMcpConfigDir: configDir,
      claudeMcpClient: VALID_CONFIG,
    }).buildArgs('回复 pong');
    const indexes = args.reduce<number[]>(
      (acc, arg, index) => (arg === '--mcp-config' ? [...acc, index] : acc),
      [],
    );
    expect(indexes).toHaveLength(1);
    const configPath = args[indexes[0] + 1];
    expect(configPath).toBe(path.join(configDir, CLAUDE_MCP_CONFIG_FILE));
    expect(path.basename(configPath)).toBe(CLAUDE_MCP_CONFIG_FILE);
  });

  test('配了 client 却没给目录 ⇒ 不推旗标（如实不加，不假装接上了）', () => {
    const args = createClaudeAdapter({ claudeMcpClient: VALID_CONFIG }).buildArgs('回复 pong');
    expect(args.filter((arg) => arg === '--mcp-config')).toHaveLength(0);
  });
});

// ============================================================================
// 2. 渲染（--mcp-config 的 JSON）
// ============================================================================

describe('renderClaudeMcpConfig', () => {
  test('全量配置：mcpServers 下含 command / args / env / cwd', () => {
    const text = renderClaudeMcpConfig({
      serverName: 'stratix',
      command: 'node',
      args: ['bin/stratix-mcp.js', '--transport', 'stdio'],
      env: { STRATIX_EXAMPLE: 'value' },
      cwd: '/repo',
    });
    const parsed = JSON.parse(text) as {
      mcpServers: Record<string, { command: string; args?: string[]; env?: Record<string, string>; cwd?: string }>;
    };
    expect(Object.keys(parsed.mcpServers)).toEqual(['stratix']);
    expect(parsed.mcpServers.stratix.command).toBe('node');
    expect(parsed.mcpServers.stratix.args).toEqual(['bin/stratix-mcp.js', '--transport', 'stdio']);
    expect(parsed.mcpServers.stratix.env).toEqual({ STRATIX_EXAMPLE: 'value' });
    expect(parsed.mcpServers.stratix.cwd).toBe('/repo');
    // 确定性：同一输入逐字节相同。
    expect(text).toBe(
      renderClaudeMcpConfig({
        serverName: 'stratix',
        command: 'node',
        args: ['bin/stratix-mcp.js', '--transport', 'stdio'],
        env: { STRATIX_EXAMPLE: 'value' },
        cwd: '/repo',
      }),
    );
  });

  test('极简配置：args / env / cwd 缺省就不出现（只写配了的键）', () => {
    const parsed = JSON.parse(renderClaudeMcpConfig({ serverName: 's1', command: 'x' })) as {
      mcpServers: Record<string, Record<string, unknown>>;
    };
    expect(parsed.mcpServers.s1.command).toBe('x');
    expect(parsed.mcpServers.s1.args).toBeUndefined();
    expect(parsed.mcpServers.s1.env).toBeUndefined();
    expect(parsed.mcpServers.s1.cwd).toBeUndefined();
  });
});

// ============================================================================
// 3. 解析（与 dsh 那层同一个校验器）
// ============================================================================

describe('parseClaudeMcpClient', () => {
  test('undefined / 空白 ⇒ ok 且不配（config = null）', () => {
    expect(parseClaudeMcpClient(undefined)).toEqual({ ok: true, config: null });
    expect(parseClaudeMcpClient('   ')).toEqual({ ok: true, config: null });
  });

  test('合法配置逐项解析', () => {
    expect(
      parseClaudeMcpClient(
        JSON.stringify({
          serverName: 'stratix',
          command: 'node',
          args: ['bin/stratix-mcp.js'],
          env: { STRATIX_EXAMPLE: 'v' },
          cwd: '/repo',
        }),
      ),
    ).toEqual({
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

  test('非法 JSON / 未知键 / 缺 serverName ⇒ 拒（规则文案）', () => {
    expect(parseClaudeMcpClient('{"serverName":"stratix",').ok).toBe(false);
    const unknown = parseClaudeMcpClient(
      JSON.stringify({ serverName: 'stratix', command: 'node', enabledTools: ['a'] }),
    );
    expect(unknown.ok).toBe(false);
    if (!unknown.ok) expect(unknown.error).toContain('enabledTools');
    expect(parseClaudeMcpClient(JSON.stringify({ command: 'node' })).ok).toBe(false);
  });

  test('env 值类型非法 ⇒ 拒，错误文案不回显传入的值（哨兵断言）', () => {
    const sentinel = 'sk-SENTINEL-DO-NOT-LOG';
    const parsed = parseClaudeMcpClient(
      JSON.stringify({ serverName: 'stratix', command: 'node', env: { GOOD_NAME: [sentinel] } }),
    );
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) expect(parsed.error).not.toContain(sentinel);
  });
});

// ============================================================================
// 4. 落盘（真实文件；幂等）
// ============================================================================

describe('ensureClaudeMcpConfig', () => {
  test('写文件：内容与渲染逐字一致，路径 = <configDir>/stratix-mcp-client.json', async () => {
    const configDir = await fs.mkdtemp(path.join(os.tmpdir(), 'stratix-claude-mcp-'));
    const returned = await ensureClaudeMcpConfig({ configDir, config: VALID_CONFIG });
    expect(returned).toBe(path.join(configDir, CLAUDE_MCP_CONFIG_FILE));
    expect(await fs.readFile(returned, 'utf8')).toBe(renderClaudeMcpConfig(VALID_CONFIG));
    await fs.rm(configDir, { recursive: true, force: true });
  });

  test('幂等：内容相同 ⇒ 不重写（mtime 不变）', async () => {
    const configDir = await fs.mkdtemp(path.join(os.tmpdir(), 'stratix-claude-mcp-'));
    const first = await ensureClaudeMcpConfig({ configDir, config: VALID_CONFIG });
    const before = (await fs.stat(first)).mtimeMs;
    await new Promise((resolve) => setTimeout(resolve, 5));
    await ensureClaudeMcpConfig({ configDir, config: VALID_CONFIG });
    expect((await fs.stat(first)).mtimeMs).toBe(before);
    await fs.rm(configDir, { recursive: true, force: true });
  });

  test('目录不存在 ⇒ 先建目录再落盘', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'stratix-claude-mcp-'));
    const configDir = path.join(root, 'nested', 'dir');
    const returned = await ensureClaudeMcpConfig({ configDir, config: VALID_CONFIG });
    expect(await fs.readFile(returned, 'utf8')).toContain('"stratix"');
    await fs.rm(root, { recursive: true, force: true });
  });
});

// ============================================================================
// 5. 契约钉 + resolveServiceAdapterOptions 的 env 解析
// ============================================================================

describe('worker 面白名单（契约钉）', () => {
  test('WORKER_MCP_TOOL_NAMES 含 stratix_task_claim —— 本接线存在理由', () => {
    expect(WORKER_MCP_TOOL_NAMES).toContain('stratix_task_claim');
  });
});

describe('resolveServiceAdapterOptions × STRATIX_CLAUDE_MCP_CLIENT', () => {
  const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');
  /** 缺省命令：mise global node 的 bin 目录（与 adapter prepare 垫 PATH 的同一份解析）。 */
  const DEFAULT_NODE = path.join(resolveDshGlobalNodeBinDir(), 'node');
  const DEFAULT_BIN = path.join(REPO_ROOT, 'bin', 'stratix-mcp.js');

  test('没配 ⇒ 不出 claudeMcpClient 键', () => {
    expect(resolveServiceAdapterOptions({ env: {} }).claudeMcpClient).toBeUndefined();
  });

  test('只给 serverName ⇒ 补缺省命令 = mise global node + 仓内 bin 入口 --transport stdio', () => {
    const result = resolveServiceAdapterOptions({
      env: { [CLAUDE_MCP_CLIENT_ENV_VAR]: JSON.stringify({ serverName: 'stratix' }) },
    });
    expect(result.claudeMcpClient).toEqual({
      serverName: 'stratix',
      command: DEFAULT_NODE,
      args: [DEFAULT_BIN, '--transport', 'stdio'],
    });
  });

  test('显式 command / args / env ⇒ 原样透传（不叠缺省）', () => {
    const result = resolveServiceAdapterOptions({
      env: {
        [CLAUDE_MCP_CLIENT_ENV_VAR]: JSON.stringify({
          serverName: 'stratix',
          command: '/usr/local/bin/node',
          args: ['--transport', 'stdio', '--trace'],
          env: { STRATIX_EXAMPLE: 'v' },
        }),
      },
    });
    expect(result.claudeMcpClient).toEqual({
      serverName: 'stratix',
      command: '/usr/local/bin/node',
      args: ['--transport', 'stdio', '--trace'],
      env: { STRATIX_EXAMPLE: 'v' },
    });
  });

  test('非法配置 ⇒ 告警 + 不配（CC 按无 MCP 工具面运行），告警不含原始 JSON', () => {
    const warnings: string[] = [];
    const sentinel = 'sk-SENTINEL-DO-NOT-LOG';
    const result = resolveServiceAdapterOptions({
      env: {
        [CLAUDE_MCP_CLIENT_ENV_VAR]: JSON.stringify({
          serverName: 'stratix',
          command: ['not', 'a', 'string'],
          env: { X: sentinel },
        }),
      },
      logger: (message) => warnings.push(message),
    });
    expect(result.claudeMcpClient).toBeUndefined();
    expect(warnings.some((line) => line.includes(CLAUDE_MCP_CLIENT_ENV_VAR))).toBe(true);
    expect(warnings.join('\n')).not.toContain(sentinel);
  });

  test('接线真的落到拼参：配置层解析出来的选项喂给 adapter ⇒ argv 里有 --mcp-config', () => {
    const dataDir = '/tmp/stratix-data-task_1797781999698_38-wire';
    const options = resolveServiceAdapterOptions({
      env: { [CLAUDE_MCP_CLIENT_ENV_VAR]: JSON.stringify({ serverName: 'stratix' }) },
      dataDir,
    });
    expect(options.claudeMcpConfigDir).toBe(path.join(dataDir, 'claude'));
    const args = createClaudeAdapter({
      claudeMcpClient: options.claudeMcpClient,
      claudeMcpConfigDir: options.claudeMcpConfigDir,
    }).buildArgs('列目录');
    const configPaths = args.reduce<string[]>(
      (acc, arg, index) => (arg === '--mcp-config' ? [...acc, args[index + 1]] : acc),
      [],
    );
    expect(configPaths).toHaveLength(1);
    expect(configPaths[0]).toBe(path.join(dataDir, 'claude', CLAUDE_MCP_CONFIG_FILE));
  });
});

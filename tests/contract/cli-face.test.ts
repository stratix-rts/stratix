/**
 * 文件职责：**CLI 面**契约测试（拆仓 M2 准备② / task_1797648876305_27）。
 *
 * 钉的是**契约形状**，不是行为（派单原话：不做行为深测 —— 那是各域既有测试的事）：
 *   1. CLI 入口文件在位（薄 CLI + stdio MCP bin + 两个运维脚本）；
 *   2. 对外顶层命令面 + `task` 子命令面（清单即契约：加/删命令必须显式改这份清单）；
 *   3. CLI 握手用的 MCP 协议版本与 MCP 面**同一口径**（版本协商矩阵的 MCP 层）；
 *   4. CLI 会调用的 MCP 工具名**在 MCP 注册表里在册**（拆仓后 CLI 与 server 分仓，
 *      这是跨仓最容易被悄悄打断的一根线）。
 *
 * why 读源码文本而不 import：scripts/*.mjs 是 ESM，而 jest 的 moduleFileExtensions 不含 mjs、
 *   ts-jest 的 transform 也不吃 .mjs —— 只能读文本钉形状，再用子进程跑一次 --help
 *   证明入口**真能起来**（不是只有文件在位）。
 */

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import * as path from 'node:path';

import { DEFAULT_MCP_TOOLS, MCP_PROTOCOL_VERSION } from '@/stratix-gateway/mcp/server';

const ROOT = path.resolve(__dirname, '..', '..');
const CLI_REL = path.join('scripts', 'stratix-cli.mjs');
const CLI_PATH = path.join(ROOT, CLI_REL);
const CLI_SOURCE = readFileSync(CLI_PATH, 'utf8');

/** 对外顶层命令面（契约清单 —— 顺序即分派顺序）。 */
const TOP_LEVEL_COMMANDS = [
  'ready',
  'claim',
  'heartbeat',
  'complete',
  'fail',
  'task',
  'status',
  'merge-train',
  'doctor',
];

/** `task` 的子命令面。 */
const TASK_SUBCOMMANDS = ['list', 'show', 'reset'];

/** 失败原因码（CLI 公开的封闭词表，--reason 取值）。 */
const FAIL_REASON_CODES = [
  'spec_unclear',
  'cannot_reproduce',
  'out_of_scope_blocked',
  'environment',
  'other',
];

/** 切出主分派 switch 的块（`switch (cmd) {` … `default:` 之前）。 */
function sliceCommandSwitch(source: string): string {
  const start = source.indexOf('switch (cmd) {');
  if (start < 0) throw new Error('CLI 源码里找不到主分派 switch (cmd) {');
  const end = source.indexOf('\n    default:', start);
  if (end < 0) throw new Error('CLI 源码里找不到主分派的 default 分支');
  return source.slice(start, end);
}

/** 从源码里取一个字符串常量字面量。 */
function readStringConst(source: string, name: string): string {
  const match = source.match(new RegExp(`const ${name} = '([^']+)'`));
  if (!match) throw new Error(`CLI 源码里找不到常量 ${name}`);
  return match[1];
}

describe('CLI 面契约', () => {
  it('入口文件在位', () => {
    const entries = [
      CLI_REL,
      path.join('scripts', 'stratix-ledger.mjs'),
      path.join('scripts', 'stratix-usage.mjs'),
      path.join('bin', 'stratix-mcp.js'),
      path.join('src', 'stratix-gateway', 'mcp', 'bin', 'stratix-mcp.ts'),
    ];
    const missing = entries.filter((rel) => !existsSync(path.join(ROOT, rel)));
    expect(missing).toEqual([]);
  });

  it('顶层命令面与契约清单一致', () => {
    const cases = [...sliceCommandSwitch(CLI_SOURCE).matchAll(/case '([^']+)'/g)].map((m) => m[1]);
    expect(cases).toEqual(TOP_LEVEL_COMMANDS);
  });

  it('task 子命令面与契约清单一致', () => {
    const subs = [...sliceCommandSwitch(CLI_SOURCE).matchAll(/sub === '([^']+)'/g)].map((m) => m[1]);
    expect(subs).toEqual(TASK_SUBCOMMANDS);
  });

  it('失败原因码词表在位（封闭 5 项）', () => {
    const match = CLI_SOURCE.match(/const FAIL_REASON_CODES = \[([^\]]+)\]/);
    if (!match) throw new Error('CLI 源码里找不到 FAIL_REASON_CODES');
    const codes = [...match[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
    expect(codes).toEqual(FAIL_REASON_CODES);
  });

  it('入口真能起来：--help 退出码 0 且列出全部顶层命令', () => {
    const stdout = execFileSync(process.execPath, [CLI_PATH, '--help'], {
      cwd: ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const missing = TOP_LEVEL_COMMANDS.filter((cmd) => !stdout.includes(cmd));
    expect(missing).toEqual([]);
  });

  it('握手用的 MCP 协议版本与 MCP 面同一口径', () => {
    expect(readStringConst(CLI_SOURCE, 'PROTOCOL_VERSION')).toBe(MCP_PROTOCOL_VERSION);
    expect(MCP_PROTOCOL_VERSION).toBe('2024-11-05');
  });

  it('CLI 调用的 MCP 工具在注册表里在册', () => {
    const called = [
      ...new Set([...CLI_SOURCE.matchAll(/callTool\('([^']+)'/g)].map((m) => m[1])),
    ];
    expect(called.length).toBeGreaterThan(0);
    const registered = new Set(DEFAULT_MCP_TOOLS.map((tool) => tool.name));
    const missing = called.filter((name) => !registered.has(name));
    expect(missing).toEqual([]);
  });

  it('默认 MCP 端点路径是 /mcp（与 gateway 挂载点同口径）', () => {
    const url = readStringConst(CLI_SOURCE, 'DEFAULT_MCP_URL');
    expect(new URL(url).pathname).toBe('/mcp');
  });
});

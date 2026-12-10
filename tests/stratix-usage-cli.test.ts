/**
 * 端到端：usage 事件读口 CLI（scripts/stratix-usage.mjs，SAC L2 交付三）。
 *
 * 跑的是**真实进程**：node 直跑 .mjs（node 23 类型剥离加载 core 纯模块），夹具是
 * `<dataDir>/usage/*.jsonl` 文本文件。覆盖：
 *   - list（--date）输出快照：一行头 + 每事件一行紧凑 JSON（按 at 升序）；
 *   - list 缺省今天（无事件 ⇒ 头行 0）；list 非法日期 ⇒ exit 2；
 *   - summary 缺省全量 + --by model / --by day / --date 过滤的输出快照；
 *   - summary --by 非法值 ⇒ exit 2；未知命令 ⇒ exit 2；
 *   - 坏行跳过（半截 JSON 不炸读口）。
 */

import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const CLI = path.join(__dirname, '..', 'scripts', 'stratix-usage.mjs');

function runCli(args: readonly string[], dataDir: string): {
  readonly status: number;
  readonly stdout: string;
  readonly stderr: string;
} {
  const result = spawnSync(process.execPath, [CLI, ...args, '--data-dir', dataDir], {
    encoding: 'utf8',
    timeout: 30_000,
  });
  return {
    status: result.status ?? -1,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
  };
}

/** 事件行（写夹具用；与 CLI 读回的 JSON.stringify 同形）。 */
function line(patch: Record<string, unknown>): string {
  return JSON.stringify({
    taskId: 'task_x',
    round: 1,
    inputTokens: 0,
    outputTokens: 0,
    at: 0,
    ...patch,
  });
}

describe('usage 读口 CLI（SAC L2 交付三）', () => {
  const roots: string[] = [];
  let dataDir: string;

  beforeEach(() => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'l2-usage-cli-'));
    roots.push(dataDir);
    const dir = path.join(dataDir, 'usage');
    fs.mkdirSync(dir, { recursive: true });
    // 两天账（**故意避开真实的「今天」**，缺省-today 用例才有 0 事件）：06-15 两事件
    //（一缸含 cache 与 model），06-16 一事件（无 model / 无 pool）。
    fs.writeFileSync(
      path.join(dir, '2020-06-15.jsonl'),
      [
        line({
          taskId: 'task_b',
          round: 2,
          model: 'zz/model',
          pool: 'mini',
          inputTokens: 100,
          cachedTokens: 300,
          outputTokens: 50,
          at: new Date(2020, 5, 15, 10, 0, 0).getTime(),
        }),
        line({
          taskId: 'task_a',
          round: 1,
          model: 'aa/model',
          pool: 'heavy',
          inputTokens: 20,
          outputTokens: 10,
          at: new Date(2020, 5, 15, 9, 0, 0).getTime(),
        }),
        '半截行 {"taskId":', // 坏行：读口跳过
      ].join('\n') + '\n',
      'utf8'
    );
    fs.writeFileSync(
      path.join(dir, '2020-06-16.jsonl'),
      `${line({ taskId: 'task_c', inputTokens: 30, outputTokens: 5, at: new Date(2020, 5, 16, 8, 0, 0).getTime() })}\n`,
      'utf8'
    );
  });

  afterEach(() => {
    for (const dir of roots.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  });

  test('list --date：头行 + 事件按 at 升序一行一 JSON（快照）', () => {
    const result = runCli(['list', '--date', '2020-06-15'], dataDir);
    expect(result.status).toBe(0);
    // stderr 不判空（node 类型剥离的实验性告警会进 stderr）——只判没有 CLI 自己的报错前缀。
    expect(result.stderr).not.toContain('[stratix-usage]');
    const lines = result.stdout.split('\n');
    expect(lines).toHaveLength(4); // 头 + 两事件 + 末尾换行空串
    expect(lines[0]).toBe('2020-06-15 events: 2');
    // CLI 打的是**读回归一后**的事件（coerceUsageEvent 重建键序：taskId → round → model → pool
    // → 计数 → at），与夹具行的键序不同 —— 快照钉的是读口的输出合同。
    expect(lines[1]).toBe(
      JSON.stringify({
        taskId: 'task_a',
        round: 1,
        model: 'aa/model',
        pool: 'heavy',
        inputTokens: 20,
        outputTokens: 10,
        at: new Date(2020, 5, 15, 9, 0, 0).getTime(),
      })
    );
    expect(lines[2]).toBe(
      JSON.stringify({
        taskId: 'task_b',
        round: 2,
        model: 'zz/model',
        pool: 'mini',
        inputTokens: 100,
        cachedTokens: 300,
        outputTokens: 50,
        at: new Date(2020, 5, 15, 10, 0, 0).getTime(),
      })
    );
    expect(lines[3]).toBe('');
  });

  test('list 缺省今天：目录里没有今天 ⇒ 头行 0', () => {
    const result = runCli(['list'], dataDir);
    expect(result.status).toBe(0);
    expect(result.stdout).toBe(`${usageTodayKey()} events: 0\n`);
  });

  test('summary 缺省全量（总计行，无分组）', () => {
    const result = runCli(['summary'], dataDir);
    expect(result.status).toBe(0);
    expect(result.stdout).toBe(
      'usage summary (all-days) count=3 input=150 cached=300 output=65 cachedRatio=0.6667\n'
    );
  });

  test('summary --date 只聚那一天', () => {
    const result = runCli(['summary', '--date', '2020-06-16'], dataDir);
    expect(result.status).toBe(0);
    expect(result.stdout).toBe(
      'usage summary (day=2020-06-16) count=1 input=30 cached=0 output=5 cachedRatio=0.0000\n'
    );
  });

  test('summary --by model：组名升序（占位键 `(` 在字母前），无 model 事件进占位键（快照）', () => {
    const result = runCli(['summary', '--by', 'model'], dataDir);
    expect(result.status).toBe(0);
    expect(result.stdout.split('\n')).toEqual([
      'usage summary (all-days) count=3 input=150 cached=300 output=65 cachedRatio=0.6667',
      '  model=(unknown)（无 model/pool 字段） count=1 input=30 cached=0 output=5 cachedRatio=0.0000',
      '  model=aa/model count=1 input=20 cached=0 output=10 cachedRatio=0.0000',
      '  model=zz/model count=1 input=100 cached=300 output=50 cachedRatio=0.7500',
      '',
    ]);
  });

  test('summary --by day：按天分组（快照）', () => {
    const result = runCli(['summary', '--by', 'day'], dataDir);
    expect(result.status).toBe(0);
    expect(result.stdout.split('\n')).toEqual([
      'usage summary (all-days) count=3 input=150 cached=300 output=65 cachedRatio=0.6667',
      '  day=2020-06-15 count=2 input=120 cached=300 output=60 cachedRatio=0.7143',
      '  day=2020-06-16 count=1 input=30 cached=0 output=5 cachedRatio=0.0000',
      '',
    ]);
  });

  test('用法错误：非法 --date / 非法 --by / 未知命令 ⇒ exit 2 且提示进 stderr', () => {
    expect(runCli(['list', '--date', 'not-a-date'], dataDir)).toMatchObject({
      status: 2,
      stderr: expect.stringContaining('[stratix-usage]'),
    });
    expect(runCli(['summary', '--by', 'pool'], dataDir).status).toBe(2);
    expect(runCli(['wat'], dataDir).status).toBe(2);
    expect(runCli([], dataDir).status).toBe(2);
  });

  test('零 token 红线的字面口径：CLI 全程无网络模块调用（spawn 只带 node + 脚本）', () => {
    // 直接读脚本源码断言：不得 import http/https/net/fetch 一族（与 L1 CLI 同款自查）。
    const source = fs.readFileSync(CLI, 'utf8');
    expect(source).not.toMatch(/from\s+'(node:)?(http|https|net|tls)'/);
    expect(source).not.toMatch(/\bfetch\(/);
  });
});

/** 「今天」的本地日键（与 CLI 的缺省口径同一份算法 —— 临时目录夹具里不会有今天的事件）。 */
function usageTodayKey(): string {
  const now = new Date();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${now.getFullYear()}-${month}-${day}`;
}

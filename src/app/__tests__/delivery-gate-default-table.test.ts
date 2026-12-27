/**
 * SAC FIX4a · R3-05：缺省门禁表对「正常交付」必挂的反例用例（REVIEW3 E1a / E1d / E2a / E2b）。
 *
 * 直接真跑 gate-table 里的缺省命令串（`bash -c` + 假 `npx` 记录 argv，node 用当前 jest 的那份）：
 *   - eslint-changed：清单含 .md / .json（E1d）、已删 / 改名的 .ts（E1a）、纯文档清单 ⇒ eslint
 *     只收存在着的 ts/tsx/js/mjs/cjs；没有可 lint 文件时一次都不跑、按通过计；
 *   - md-links：子目录文档里相对所在文件合法的链接不再按 cwd 误判（E2a）、清单里有已删的
 *     .md 不再抛 ENOENT（E2b）；真断链与真语法错误仍要抓（不放宽）。
 * 另有一条走完整管线的 E1d（code-light 任务改动含 README.md / package.json / src/a.ts 必须过）。
 */

import { promises as fs } from 'fs';
import { readlinkSync } from 'fs';
import os from 'os';
import path from 'path';
import { spawn } from 'child_process';

import type { CharacterTask } from '@stratix-rts/task-engine';

import {
  CODE_LIGHT_GATES,
  DEFAULT_MD_LINK_CHECK_COMMAND,
} from '../../core/pipeline/gate-table';
import type { GateCommandResult, GateCommandRunner } from '../../core/pipeline/gate-executor';
import { createStore } from '../../core/store';
import {
  createGateCommandRunner,
  GATE_ENV_WHITELIST,
  runDeliveryGatePipeline,
  type GateGitRunner,
} from '../services/delivery-gate-service';
import { readHostPidNamespace } from '../services/cli-transport/pid-namespace-command';
import { detectSandboxAvailability } from '../services/cli-transport/sandbox-availability';
import type { TaskWorkspaceRegistryEntry } from '../services/task-workspace-lifecycle-node';

let dataDir = '';
let binDir = '';
const extraDirs: string[] = [];

beforeEach(async () => {
  dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'stratix-gates-default-'));
  binDir = path.join(dataDir, 'bin');
  await fs.mkdir(binDir, { recursive: true });
  await fs.writeFile(
    path.join(binDir, 'npx'),
    [
      '#!/bin/sh',
      'for a in "$@"; do printf \'%s\\n\' "$a" >> "$NPMX_LOG"; done',
      'exit "${NPMX_EXIT:-0}"',
      '',
    ].join('\n'),
    { mode: 0o755 }
  );
});

afterEach(async () => {
  await fs.rm(dataDir, { recursive: true, force: true });
  await Promise.all(extraDirs.map((dir) => fs.rm(dir, { recursive: true, force: true })));
  extraDirs.length = 0;
});

/** 在临时目录里铺改动现场：files 相对路径 → 内容；list = 改动清单内容。 */
async function workspace(taskId: string, files: Readonly<Record<string, string>>, list: readonly string[]): Promise<string> {
  const directory = path.join(dataDir, 'ws', taskId);
  for (const [relative, content] of Object.entries(files)) {
    const target = path.join(directory, relative);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, content, 'utf8');
  }
  await fs.mkdir(path.join(dataDir, 'task-workspaces'), { recursive: true });
  const entry: TaskWorkspaceRegistryEntry = {
    taskId,
    sourceRoot: dataDir,
    directory,
    branch: `stratix/${taskId}`,
    baseRef: 'HEAD',
    baseCommit: 'base1234abcdef',
    retainRequested: true,
    state: 'retained',
    createdAt: '2026-12-10T00:00:00.000Z',
  };
  await fs.writeFile(
    path.join(dataDir, 'task-workspaces', 'registry.json'),
    JSON.stringify({ version: 1, tasks: [entry] }),
    'utf8'
  );
  await fs.writeFile(path.join(dataDir, 'changed.txt'), `${list.join('\n')}\n`, 'utf8');
  return directory;
}

/** 真 `bash -c` 执行一条缺省命令串：PATH 前置假 npx 目录与当前 node 目录，其余 env 原样。 */
async function runDefaultCommand(command: string, cwd: string, extraEnv: Readonly<Record<string, string>> = {}): Promise<GateCommandResult> {
  return await new Promise((resolve) => {
    const child = spawn('bash', ['-c', command], {
      cwd,
      env: {
        ...process.env,
        ...extraEnv,
        PATH: `${binDir}:${path.dirname(process.execPath)}:${process.env.PATH ?? ''}`,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    child.stdout?.on('data', (chunk: Buffer) => (output += chunk.toString('utf8')));
    child.stderr?.on('data', (chunk: Buffer) => (output += chunk.toString('utf8')));
    child.on('error', (error) => resolve({ exit: null, timedOut: false, output: String(error) }));
    child.on('close', (code) => resolve({ exit: code, timedOut: false, output }));
  });
}

/** eslint-changed / md-links 两条缺省命令（从源码常量原样取）。 */
function defaultEslintCommand(): string {
  const spec = CODE_LIGHT_GATES.find((gate) => gate.name === 'eslint-changed');
  if (!spec) throw new Error('缺省表里没有 eslint-changed');
  return spec.command;
}

async function readNpmxLog(): Promise<string[]> {
  try {
    const raw = await fs.readFile(path.join(dataDir, 'npmx.log'), 'utf8');
    return raw.split('\n').filter((line) => line.length > 0);
  } catch {
    return [];
  }
}

describe('eslint-changed（缺省命令串，真跑）', () => {
  const eslintCase = (list: readonly string[], files: Readonly<Record<string, string>>): (() => Promise<GateCommandResult>) => {
    return async () => {
      const taskId = 'task_eslint';
      const directory = await workspace(taskId, files, list);
      return await runDefaultCommand(defaultEslintCommand(), directory, {
        NPMX_LOG: path.join(dataDir, 'npmx.log'),
        SAC_CHANGED_FILES_FILE: path.join(dataDir, 'changed.txt'),
      });
    };
  };

  it('E1d：清单 = package.json + README.md + 一个 .ts ⇒ 只把 .ts 交给 eslint，门禁过', async () => {
    const run = eslintCase(
      ['package.json', 'README.md', 'src/a.ts'],
      { 'package.json': '{}\n', 'README.md': '# x\n', 'src/a.ts': 'export {};\n' }
    );
    const result = await run();
    expect(result.exit).toBe(0);
    await expect(readNpmxLog()).resolves.toStrictEqual(['eslint', 'src/a.ts']);
  });

  it('清单全是 .md / .json ⇒ eslint 一次都不跑，直接通过', async () => {
    const result = await eslintCase(
      ['README.md', 'package.json', 'docs/guide.md'],
      { 'README.md': '# x\n', 'package.json': '{}\n', 'docs/guide.md': '# g\n' }
    )();
    expect(result.exit).toBe(0);
    await expect(readNpmxLog()).resolves.toStrictEqual([]);
  });

  it('E1a：清单里的 .ts 已被删除（工作区里不存在）⇒ 不交给 eslint，直接通过', async () => {
    const result = await eslintCase(
      ['README.md', 'src/gone.ts'],
      { 'README.md': '# x\n' }
    )();
    expect(result.exit).toBe(0);
    await expect(readNpmxLog()).resolves.toStrictEqual([]);
  });

  it('不放宽：存在的 .ts 真失败（假 npx 退出 1）⇒ 门禁仍失败', async () => {
    const taskId = 'task_eslint';
    const directory = await workspace(taskId, { 'src/a.ts': 'const x = ;\n' }, ['src/a.ts']);
    // 假 npx 以 NPMX_EXIT=1 退出：过滤器不能吞掉 eslint 自己的失败。
    // xargs 有调用失败时整条管道退出 123（REVIEW3 E1d 同款）—— 非 0 即门禁失败。
    const result = await runDefaultCommand(defaultEslintCommand(), directory, {
      NPMX_LOG: path.join(dataDir, 'npmx.log'),
      NPMX_EXIT: '1',
      SAC_CHANGED_FILES_FILE: path.join(dataDir, 'changed.txt'),
    });
    expect(result.exit).not.toBe(0);
    await expect(readNpmxLog()).resolves.toStrictEqual(['eslint', 'src/a.ts']);
  });
});

describe('md-links（缺省命令串，真跑）', () => {
  const mdLinks = async (list: readonly string[], files: Readonly<Record<string, string>>): Promise<GateCommandResult> => {
    const taskId = 'task_mdlinks';
    const directory = await workspace(taskId, files, list);
    return await runDefaultCommand(DEFAULT_MD_LINK_CHECK_COMMAND, directory, {
      SAC_CHANGED_FILES_FILE: path.join(dataDir, 'changed.txt'),
    });
  };

  it('E2a：子目录文档里相对所在文件合法的链接 ⇒ 通过（不再按 cwd 误判断链）', async () => {
    const result = await mdLinks(
      ['docs/sub/a.md'],
      {
        'docs/sub/a.md': '看 [上级](../b.md) 与 [同级目录](sub/a.md)。\n',
        'docs/b.md': '# b\n',
        'docs/sub/sub/a.md': '# a\n',
      }
    );
    expect(result.exit).toBe(0);
  });

  it('E2b：清单里有已删除的 .md ⇒ 跳过该文件，不再抛 ENOENT', async () => {
    const result = await mdLinks(
      ['README.md', 'docs/gone.md'],
      { 'README.md': '# x\n' }
    );
    expect(result.exit).toBe(0);
  });

  it('http(s) / mailto / 页内锚点不算断链', async () => {
    const result = await mdLinks(
      ['README.md'],
      { 'README.md': '[w](https://example.com) [m](mailto:a@b.c) [锚](#sec)。\n' }
    );
    expect(result.exit).toBe(0);
  });

  it('不放宽：真断链仍报断链、退出 1', async () => {
    const result = await mdLinks(
      ['README.md'],
      { 'README.md': '[缺](docs/no-such-target.md)\n' }
    );
    expect(result.exit).toBe(1);
    expect(result.output).toContain('断链');
  });
});

// 真 namespace 行为只在 Linux + bwrap 可用时验证；macOS 降级路径不伪造 /proc 证据。
const describeIfSandbox = detectSandboxAvailability().available ? describe : describe.skip;

describeIfSandbox('R3-04：门禁命令进沙箱（缺省执行口，真 bwrap）', () => {
  it('命令在独立 PID/UTS/IPC namespace 里跑，env 只有白名单 + SAC_*，TMPDIR 钉数据目录', async () => {
    const tmpDir = path.join(dataDir, 'tmp');
    await fs.mkdir(tmpDir, { recursive: true });
    const run = createGateCommandRunner({ dataDir });
    // 哨兵：网关进程环境里的变量不得泄进门禁进程（白名单之外一律不带）。
    process.env.__FIX4A_GATE_SENTINEL__ = 'leak-probe';
    try {
      // node 用绝对路径（不依赖沙箱内 PATH 的解析结果），脚本打 env 键 / 三个 ns inode / TMPDIR。
      const script = [
        JSON.stringify(process.execPath),
        // -e 前必须留空格：bash 里 `"/path/node"-e` 会连成一个词（node-e）⇒ command not found。
        " -e 'const fs=require(\"fs\");",
        'console.log(JSON.stringify({env:Object.keys(process.env).sort(),',
        'pid:fs.readlinkSync("/proc/self/ns/pid"),',
        'uts:fs.readlinkSync("/proc/self/ns/uts"),',
        'ipc:fs.readlinkSync("/proc/self/ns/ipc"),',
        "tmp:process.env.TMPDIR}))'",
      ].join('');
      const result = await run({
        command: script,
        cwd: dataDir,
        timeoutMs: 30_000,
        env: { SAC_TASK_ID: 'task_sandbox' },
      });
      expect(result.exit).toBe(0);
      const payload = JSON.parse(result.output) as {
        env: string[];
        pid: string;
        uts: string;
        ipc: string;
        tmp: string;
      };
      // env：白名单 + 注入口必在场；网关哨兵（任意网关变量）绝不在场。白名单之外的键只允许
      // `bash -lc` 登录 shell 的 profile 脚本与 bash 自身注入的固定几个（PWD / SHLVL / _ 与
      // 本机 /etc/profile 的 OMARCHY_PATH 等）——它们来自机器全局配置、不是网关环境；spawn
      // 边界的「env 恰好 = 白名单 + SAC_*」精确断言在 delivery-gate-sandbox.test.ts。
      // STRATIX_WORLD_PATH 在场是合法的：门禁 env 自持（world 路径命中时注入，见 delivery-gate-service）。
      //   本例的仓根候选是临时目录、宿主 env 又未必带 ⇒ 通常不在场；放进 allowed 是为了
      //   在**导出了该变量的机器**上也不假红（不许拿宿主 env 的有无当断言口径）。
      const allowed = new Set<string>([...GATE_ENV_WHITELIST, 'SAC_TASK_ID', 'STRATIX_WORLD_PATH']);
      const shellInjected = new Set<string>([
        'PWD',
        'SHLVL',
        '_',
        'OMARCHY_PATH',
        'DEBUGINFOD_URLS',
        'VSSCRIPT_PATH',
      ]);
      expect(payload.env.every((key) => allowed.has(key) || shellInjected.has(key))).toBe(true);
      expect(payload.env).toEqual(expect.arrayContaining(['PATH', 'HOME', 'TMPDIR', 'SAC_TASK_ID']));
      expect(payload.env).not.toContain('__FIX4A_GATE_SENTINEL__');
      expect(payload.tmp).toBe(tmpDir);
      // 三个 namespace 全与宿主不同 ⇒ bwrap 的 unshare-pid/uts/ipc 都生效（argv 断言的行为面）。
      expect(payload.pid).not.toBe(readHostPidNamespace());
      expect(payload.uts).not.toBe(readlinkSync('/proc/self/ns/uts'));
      expect(payload.ipc).not.toBe(readlinkSync('/proc/self/ns/ipc'));
    } finally {
      delete process.env.__FIX4A_GATE_SENTINEL__;
    }
  }, 30_000);
});

describe('管线级 E1d：code-light 改动含 .md / .json 必须过', () => {
  it('改动清单 = README.md + package.json + src/a.ts，缺省 eslint-changed 门禁通过且只 lint 了 .ts', async () => {
    const task: CharacterTask = {
      id: 'task_gate_e1d',
      characterId: 'pool:unclaimed',
      prompt: '顺带改文档的代码交付',
      status: 'completed',
      createdAt: 1000,
      startedAt: 2000,
      endedAt: 3000,
      output: '完成',
      source: 'pull',
      labels: { kind: 'code-light' },
      workspace: { retain: true },
      claim: { workerId: 'worker-a', epoch: 1, claimedAt: 1500, leaseUntil: 999_999 },
      pipeline: { stage: 'delivered', attempts: 1 },
      spec: { text: '顺带改文档的代码交付', version: 1 },
    };
    const directory = await workspace(
      task.id,
      { 'README.md': '# x\n', 'package.json': '{}\n', 'src/a.ts': 'export {};\n' },
      ['README.md', 'package.json', 'src/a.ts']
    );
    const store = createStore();
    store.patch({ tasks: [task] });
    const eslintSpec = CODE_LIGHT_GATES.find((gate) => gate.name === 'eslint-changed');
    if (!eslintSpec) throw new Error('缺省表里没有 eslint-changed');
    await fs.writeFile(
      path.join(dataDir, 'pipeline-config.json'),
      JSON.stringify({ gates: { 'code-light': [eslintSpec] } }),
      'utf8'
    );
    const git: GateGitRunner = async (_cwd, args) => (args.includes('diff') ? 'README.md\npackage.json\nsrc/a.ts\n' : '');
    const outcome = await runDeliveryGatePipeline({
      task,
      manager: { store, assignTask: () => null },
      persistTask: (): void => undefined,
      now: (): number => 5_000,
      dataDir,
      // 真 bash 跑缺省命令串（与上面同口径：假 npx 记录 argv）。
      runGateCommand: async (request) => await runDefaultCommand(request.command, request.cwd, {
        NPMX_LOG: path.join(dataDir, 'npmx.log'),
        ...(request.env ?? {}),
      }),
      runGit: git,
      workspaceWaitMs: 40,
      workspacePollMs: 10,
    });
    expect(outcome.action).toBe('gates_passed');
    await expect(readNpmxLog()).resolves.toStrictEqual(['eslint', 'src/a.ts']);
    expect(directory).toBeTruthy();
  });
});

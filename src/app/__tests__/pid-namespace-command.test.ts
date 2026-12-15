/**
 * 文件职责：service worker 默认 **PID namespace 隔离**（task_244_02）的纯合同单测 ——
 *   参数顺序 / 原 argv 不丢不改 / cwd·env 透传 / demo 先替换再包裹 / Linux 不支持时 fail closed /
 *   非 Linux 可见降级直跑。
 * 输入：无（自足单测；spawn 打桩，只观察「spawn 收到了什么」）。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 真拉 CLI —— 本单只验参数形状（真机 bwrap 另见 pid-namespace-process.test.ts）；
 *   2. 依赖 bwrap 存在 —— 纯合同单测在任何机器上都要能跑；
 *   3. 改动产品代码来迁就测试。
 */

import { spawnSync, type ChildProcess } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { readlinkSync } from 'fs';

import { createNodeProcessFactory } from '../services/cli-transport/node-process';
import {
  createTransportFor,
  createTransportForCustomAgent,
} from '../services/cli-transport';
import type { ProcessFactory } from '../services/cli-transport/transport';
import {
  buildPidNamespaceInvocation,
  PID_NAMESPACE_BWRAP_ARGS,
  PID_NAMESPACE_BWRAP_BINARY,
  PID_NAMESPACE_GUARD_ARGV0,
  PID_NAMESPACE_GUARD_SCRIPT,
  PID_NAMESPACE_GUARD_SHELL,
  type PidNamespaceInvocation,
} from '../services/cli-transport/pid-namespace-command';

/**
 * 拿到 child_process 的**真模块对象**（不是 `import * as` 的命名空间副本 ——
 * 那份是 `__importStar` 造出来的 getter 拷贝，属性不可重定义，spy 不上去）。
 * why 要打桩：被测工厂内部 `require('child_process')` 拿到的就是同一个对象 ⇒ spy 生效。
 */
// eslint-disable-next-line @typescript-eslint/no-require-imports
const childProcessModule = require('child_process') as typeof import('child_process');

// Linux 专属实现测试：macOS 没有 /proc/self/ns/pid；纯 argv 合同仍在上方跨平台运行。
const linuxIt = process.platform === 'linux' ? it : it.skip;

// ============================================================================
// 夹具
// ============================================================================

interface SpawnCall {
  readonly command: string;
  readonly args: readonly string[];
  readonly options: Record<string, unknown>;
}

/** 空流（行迭代器一创建不消费，什么都不会发生）。 */
function emptyStream(): NodeJS.ReadableStream {
  return {
    async *[Symbol.asyncIterator](): AsyncIterator<string> {
      /* 空 */
    },
  } as unknown as NodeJS.ReadableStream;
}

/** 假子进程：够工厂把句柄组装出来即可（本单不消费 stdout/stderr）。 */
function fakeChild(pid = 4242): ChildProcess {
  return {
    pid,
    once: jest.fn(),
    off: jest.fn(),
    kill: jest.fn(),
    stdout: emptyStream(),
    stderr: emptyStream(),
  } as unknown as ChildProcess;
}

/**
 * 从包裹后的 argv 里把「内层原命令 + 原 argv」摘出来。
 * 形状： [...bwrapArgs, '--', '/bin/sh', '-c', <脚本>, <ARGV0>, <宿主 ns>, <原命令>, ...<原 argv>]
 */
function innerInvocation(invocation: PidNamespaceInvocation): { command: string; args: string[] } {
  const guardIndex = invocation.args.indexOf(PID_NAMESPACE_GUARD_ARGV0);
  if (guardIndex === -1) throw new Error('包裹后的 argv 里找不到守卫标记');
  const commandIndex = guardIndex + 2; // ARGV0、宿主 ns 各占一位
  return {
    command: invocation.args[commandIndex] as string,
    args: [...invocation.args.slice(commandIndex + 1)],
  };
}

// ============================================================================
// 1. 纯参数合同
// ============================================================================

describe('PID namespace 包裹（纯合同）', () => {
  it('bwrap 参数就是约定的那一串，且顺序固定（顺序即契约）', () => {
    expect(PID_NAMESPACE_BWRAP_ARGS).toEqual([
      '--unshare-pid',
      '--unshare-uts',
      '--unshare-ipc',
      '--bind',
      '/',
      '/',
      '--proc',
      '/proc',
      '--dev',
      '/dev',
      '--die-with-parent',
    ]);
  });

  it('包裹后的 command 是 bwrap，argv 顺序 = bwrap 参数 → -- → 守卫 → 原命令 → 原 argv', () => {
    const invocation = buildPidNamespaceInvocation('claude', ['--print', 'hi'], 'pid:[4026531836]');

    expect(invocation.command).toBe(PID_NAMESPACE_BWRAP_BINARY);
    expect(invocation.args.slice(0, PID_NAMESPACE_BWRAP_ARGS.length)).toEqual([
      ...PID_NAMESPACE_BWRAP_ARGS,
    ]);
    expect(invocation.args[PID_NAMESPACE_BWRAP_ARGS.length]).toBe('--');
    expect(invocation.args[PID_NAMESPACE_BWRAP_ARGS.length + 1]).toBe('/bin/sh');
    expect(invocation.args[PID_NAMESPACE_BWRAP_ARGS.length + 1]).toBe(PID_NAMESPACE_GUARD_SHELL);
    expect(invocation.args[PID_NAMESPACE_BWRAP_ARGS.length + 2]).toBe('-c');
    expect(invocation.args[PID_NAMESPACE_BWRAP_ARGS.length + 3]).toBe(PID_NAMESPACE_GUARD_SCRIPT);
    expect(invocation.args[PID_NAMESPACE_BWRAP_ARGS.length + 4]).toBe(PID_NAMESPACE_GUARD_ARGV0);
    expect(invocation.args[PID_NAMESPACE_BWRAP_ARGS.length + 5]).toBe('pid:[4026531836]');
  });

  it('原 argv 一个字节都不丢不改（顺序 / 空串 / 空格 / 非 ASCII 都在）', () => {
    const args = ['--print', 'a b', '', '中文提示', '--x=1', '-'];
    const invocation = buildPidNamespaceInvocation('claude', args, 'pid:[1]');

    expect(innerInvocation(invocation)).toEqual({ command: 'claude', args });
  });

  it('内层守卫：比较 /proc/self/ns/pid 与宿主 inode，不同才 exec 原命令', () => {
    expect(PID_NAMESPACE_GUARD_SCRIPT).toContain('readlink /proc/self/ns/pid');
    expect(PID_NAMESPACE_GUARD_SCRIPT).toContain('[ "$cur" != "$host" ]');
    expect(PID_NAMESPACE_GUARD_SCRIPT).toContain('exec "$@"');
    // fail closed 的三个出口都要是「非零退出」，不能有任何一个是「照样 exec」。
    expect(PID_NAMESPACE_GUARD_SCRIPT).toContain('exit 41');
    expect(PID_NAMESPACE_GUARD_SCRIPT).toContain('exit 43');
  });
});

// ============================================================================
// 2. 工厂行为（spawn 打桩 —— 只看「spawn 收到了什么」）
// ============================================================================

describe('PID namespace 包裹（工厂行为 · spawn 打桩）', () => {
  let calls: SpawnCall[] = [];
  let spawnSpy: jest.SpyInstance;

  beforeEach(() => {
    calls = [];
    spawnSpy = jest.spyOn(childProcessModule, 'spawn').mockImplementation(((
      command: string,
      args: readonly string[],
      options: Record<string, unknown>
    ) => {
      calls.push({ command, args, options });
      return fakeChild();
    }) as unknown as typeof childProcessModule.spawn);
  });

  afterEach(() => {
    spawnSpy.mockRestore();
  });

  it('缺省不开隔离：spawn 的就是原命令与原 argv', () => {
    const factory = createNodeProcessFactory();
    factory('claude', ['--print'], {});

    expect(calls).toHaveLength(1);
    expect(calls[0]?.command).toBe('claude');
    expect(calls[0]?.args).toEqual(['--print']);
  });

  linuxIt('开隔离：spawn 的是 bwrap，原命令与原 argv 原样塞在守卫后面', () => {
    const factory = createNodeProcessFactory({ pidNamespace: true });
    factory('claude', ['--print', 'hi'], {});

    expect(calls).toHaveLength(1);
    expect(calls[0]?.command).toBe('bwrap');
    const inner = innerInvocation({
      command: calls[0]?.command as string,
      args: calls[0]?.args as readonly string[],
    });
    expect(inner).toEqual({ command: 'claude', args: ['--print', 'hi'] });
  });

  linuxIt('cwd / env 原样透传（包裹不改它们）', () => {
    const factory = createNodeProcessFactory({ pidNamespace: true });
    factory('claude', [], { cwd: '/tmp', env: { STRATIX_TEST_ENV: 'yes' } });

    expect(calls[0]?.options.cwd).toBe('/tmp');
    const env = calls[0]?.options.env as Record<string, string>;
    expect(env.STRATIX_TEST_ENV).toBe('yes');
  });

  linuxIt('demo 模式：先替换成离线 CLI，再包裹（内层命令是离线 CLI，不是 claude）', () => {
    const previousDemo = process.env.STRATIX_DEMO;
    const previousCli = process.env.STRATIX_DEMO_CLI;
    process.env.STRATIX_DEMO = '1';
    process.env.STRATIX_DEMO_CLI = '/tmp/stratix-offline-claude';
    try {
      const factory = createNodeProcessFactory({ pidNamespace: true });
      factory('claude', ['--print'], {});

      expect(calls[0]?.command).toBe('bwrap');
      const inner = innerInvocation({
        command: calls[0]?.command as string,
        args: calls[0]?.args as readonly string[],
      });
      expect(inner.command).toBe('/tmp/stratix-offline-claude');
      expect(inner.args).toEqual(['--print']);
    } finally {
      if (previousDemo === undefined) delete process.env.STRATIX_DEMO;
      else process.env.STRATIX_DEMO = previousDemo;
      if (previousCli === undefined) delete process.env.STRATIX_DEMO_CLI;
      else process.env.STRATIX_DEMO_CLI = previousCli;
    }
  });

  it('demo 模式的白名单仍按**原** command 裁决（非 claude 依旧被拒）', () => {
    const previousDemo = process.env.STRATIX_DEMO;
    const previousCli = process.env.STRATIX_DEMO_CLI;
    process.env.STRATIX_DEMO = '1';
    process.env.STRATIX_DEMO_CLI = '/tmp/stratix-offline-claude';
    try {
      const factory = createNodeProcessFactory({ pidNamespace: true });
      expect(() => factory('codex', [], {})).toThrow('演示模式只允许内置离线 CLI');
      expect(calls).toHaveLength(0);
    } finally {
      if (previousDemo === undefined) delete process.env.STRATIX_DEMO;
      else process.env.STRATIX_DEMO = previousDemo;
      if (previousCli === undefined) delete process.env.STRATIX_DEMO_CLI;
      else process.env.STRATIX_DEMO_CLI = previousCli;
    }
  });

  it('darwin 沙箱不可用：记录降级说明，spawn 原命令且不读宿主 namespace', () => {
    const previousHint = process.env.STRATIX_SANDBOX_HINT;
    delete process.env.STRATIX_SANDBOX_HINT;
    try {
      const lines: string[] = [];
      const factory = createNodeProcessFactory({
        pidNamespace: true,
        platform: 'darwin',
        logger: (line) => lines.push(line),
      });
      factory('claude', ['--print'], { sandbox: { writableDirs: ['/tmp'] } });

      expect(calls).toHaveLength(1);
      expect(calls[0]?.command).toBe('claude');
      expect(calls[0]?.args).toEqual(['--print']);
      expect(lines.join('\n')).toContain('已降级');
      expect(lines.join('\n')).toContain('PID namespace');
      const env = calls[0]?.options.env as Record<string, string | undefined>;
      expect(env.STRATIX_SANDBOX_HINT).toBeUndefined();
    } finally {
      if (previousHint === undefined) delete process.env.STRATIX_SANDBOX_HINT;
      else process.env.STRATIX_SANDBOX_HINT = previousHint;
    }
  });
});

// ============================================================================
// 3. fail closed（真 spawn —— 但不真跑 CLI）
// ============================================================================

describe('PID namespace 包裹（fail closed · 真 spawn）', () => {
  linuxIt('bwrap 缺失 ⇒ 非零退出，且原命令**没有**被直跑（不留退路）', async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-pidns-'));
    const marker = path.join(directory, 'ran.txt');
    const fakeCli = path.join(directory, 'fake-cli');
    fs.writeFileSync(fakeCli, `#!/bin/sh\necho ran > "${marker}"\n`, { mode: 0o755 });
    try {
      // PATH 里只有假 CLI —— bwrap 找不到 ⇒ 必须 fail closed，而不是退回宿主直跑。
      const factory = createNodeProcessFactory({ pidNamespace: true, env: { PATH: directory } });
      const handle = factory(fakeCli, [], {});

      const exitCode = await handle.exit;
      const stderr: string[] = [];
      for await (const line of handle.stderr) stderr.push(line);

      expect(exitCode).not.toBe(0);
      expect(stderr.join('\n')).toContain('bwrap');
      expect(fs.existsSync(marker)).toBe(false);
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  linuxIt(
    '内层守卫：ns inode 相同 ⇒ 拒绝 exec 原命令（非零退出）',
    () => {
      const hostNamespace = readlinkSync('/proc/self/ns/pid');
      const result = spawnSync(
        '/bin/sh',
        ['-c', PID_NAMESPACE_GUARD_SCRIPT, PID_NAMESPACE_GUARD_ARGV0, hostNamespace, '/bin/sh', '-c', 'echo SHOULD_NOT_RUN'],
        { encoding: 'utf-8' }
      );

      expect(result.status).toBe(43);
      expect(result.stdout).not.toContain('SHOULD_NOT_RUN');
    }
  );

  linuxIt(
    '内层守卫：ns inode 不同 ⇒ 放行原命令与原 argv',
    () => {
      const result = spawnSync(
        '/bin/sh',
        ['-c', PID_NAMESPACE_GUARD_SCRIPT, PID_NAMESPACE_GUARD_ARGV0, 'pid:[0]', '/bin/sh', '-c', 'printf "%s" "$1"', 'inner', 'OK'],
        { encoding: 'utf-8' }
      );

      expect(result.status).toBe(0);
      expect(result.stdout).toBe('OK');
    }
  );
});

// ============================================================================
// 4. 注入语义（@since task_244_03：Electron 主进程 chat:run 也走同一份合同）
// ============================================================================

describe('PID namespace 与「显式注入的替身」的关系', () => {
  /** 记录式假工厂：离线测试替身用它顶掉真实 spawn。 */
  function recordingFactory(): { factory: ProcessFactory; calls: { command: string; args: readonly string[] }[] } {
    const calls: { command: string; args: readonly string[] }[] = [];
    const factory: ProcessFactory = (command, args) => {
      calls.push({ command, args: [...args] });
      return {
        stdout: {
          async *[Symbol.asyncIterator](): AsyncIterator<string> {
            /* 空 */
          },
        },
        stderr: {
          async *[Symbol.asyncIterator](): AsyncIterator<string> {
            /* 空 */
          },
        },
        exit: Promise.resolve(0),
        killTree: () => undefined,
      };
    };
    return { factory, calls };
  }

  it('显式注入的假工厂原样生效（不被 bwrap 包裹）—— 离线替身语义保留', async () => {
    const { factory, calls } = recordingFactory();
    const transport = createTransportFor('claude-code', {}, { factory });

    for await (const _event of transport.spawn('hi')) {
      /* 事件内容本单不关心 */
    }

    expect(calls).toHaveLength(1);
    // 注入优先：拿到的是**原命令**，不是 bwrap（注入即「显式离线替身」语义）。
    expect(calls[0]?.command).not.toBe(PID_NAMESPACE_BWRAP_BINARY);
    expect(calls[0]?.command).toContain('claude');
  });

  it('自定义 agent 的注入工厂同样原样生效（不被 bwrap 包裹）', async () => {
    const { factory, calls } = recordingFactory();
    const transport = createTransportForCustomAgent(
      { id: 'demo', runCmdTemplate: 'demo-cli {prompt}', outputParser: 'plain' },
      { factory }
    );

    for await (const _event of transport.spawn('hi')) {
      /* 事件内容本单不关心 */
    }

    expect(calls).toHaveLength(1);
    expect(calls[0]?.command).toBe('demo-cli');
    expect(calls[0]?.args).toEqual(['hi']);
  });
});

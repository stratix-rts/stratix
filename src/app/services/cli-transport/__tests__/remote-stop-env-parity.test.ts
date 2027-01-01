/**
 * 文件职责：**中止命令与主命令的 env 同源**回归（@since task_1798795181907_4 · R4）。
 *
 * ============ 这条回归钉的是什么 ============
 * 远端中止钩子（openclaw 的 `gateway call chat.abort`）是**主命令之外**的第二条进程。
 * R3 把「沙箱感知的 mise 状态目录重定向」（applyMiseSandboxRemediation）与
 * 「任务 env 展开」（resolveTaskExecutionEnv）都放在宿主 env 组装（resolveSpawnEnv）**之后**，
 * ⇒ 主命令真正拿到的是重定向后的那一份，而中止命令拿的还是**重定向前**的那一份
 *   ⇒ 两者**不是同一套环境**（真机差异：主命令 env 有 MISE_STATE_DIR=…/mise-state，
 *   中止命令 env 没有）。
 *
 * R4 的口径：**中止命令的 env 必须来自本轮主命令最终生效的那一份**（逐键同一套），
 * 但它**仍然不带** cwd / executionEnvironment（这条命令走的是网关，不是任务工作区 ⇒ 不沙箱化）。
 *
 * ============ 为什么这条钉子与宿主无关（R3 头上必红） ============
 * 既有断言（src/app/__tests__/cli-transport-openclaw-stop.test.ts:439）那条红**依赖宿主**：
 *   宿主 `~/.local/state/mise` 可写 ⇒ 宿主预检 kind=ok ⇒ 零注入 ⇒ 只有沙箱重定向
 *   才会带上 MISE_STATE_DIR ⇒ 中止命令少一截；宿主那目录**不可写**（只读根 worker 沙箱里）
 *   ⇒ 宿主预检**先**重定向 ⇒ 两份 env 相同 ⇒ 既有断言假绿。
 * ⇒ 本文件的钉子另开一条**与宿主无关**的红：任务 env 键（DATA_DIR / STRATIX_DATA_DIR /
 *   STRATIX_LOG_DIR）由 resolveTaskExecutionEnv 注入，**任何宿主上**都只进主命令那一份
 *   ⇒ R3 头上必红；同时把沙箱感知后的 MISE_STATE_DIR 一并钉住（宿主可写时的真机差异）。
 *
 * ============ 边界 ============
 *   - 只写临时目录；假状态目录指向**仓根下一个不存在的路径**（只被 access(W_OK) 探，
 *     **从不创建** ⇒ 仓内零落盘）；
 *   - 不改真实 mise 状态目录、不改白名单、不改生产参数。
 *
 * @since task_1798795181907_4
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { createCliTransport, createOpenclawAdapter } from '../index';
import type { CliProcessHandle, ProcessFactory } from '../transport';
import { collect } from '../../../__tests__/helpers/fake-process';

/** 仓根（本文件所在目录往上五级）—— 只用来推导一个**不存在**的假状态目录路径。 */
const REPO_ROOT = path.resolve(__dirname, '../../../../..');

/** 一次 spawn 的留痕（只看 env / cwd / executionEnvironment / sandbox）。 */
interface RecordedSpawn {
  readonly role: 'main' | 'stop';
  readonly cwd: string | undefined;
  readonly env: Readonly<Record<string, string>> | undefined;
  readonly executionEnvironment: unknown;
  readonly sandbox: unknown;
}

/** 一段可推可结束的异步行流。 */
interface Pushable {
  readonly stream: AsyncIterable<string>;
  push(line: string): void;
  end(): void;
}

function createPushable(): Pushable {
  const queue: string[] = [];
  let ended = false;
  let waiter: (() => void) | null = null;
  const wake = (): void => {
    const resolve = waiter;
    waiter = null;
    resolve?.();
  };
  const stream: AsyncIterable<string> = {
    async *[Symbol.asyncIterator](): AsyncIterator<string> {
      for (;;) {
        if (queue.length > 0) {
          yield queue.shift() as string;
          continue;
        }
        if (ended) return;
        await new Promise<void>((resolve) => {
          waiter = resolve;
        });
      }
    },
  };
  return {
    stream,
    push(line: string): void {
      queue.push(line);
      wake();
    },
    end(): void {
      ended = true;
      wake();
    },
  };
}

/**
 * 两进程内存替身：第一次拉起 = 主命令（一直睡，只能被超时收掉），第二次 = 中止命令
 * （自己正常退出并给出「已确认中止」的回执）。
 */
function createTwoProcessFactory(): {
  readonly factory: ProcessFactory;
  readonly calls: RecordedSpawn[];
} {
  const calls: RecordedSpawn[] = [];
  const factory: ProcessFactory = (_command, _args, options) => {
    const role = calls.length === 0 ? 'main' : 'stop';
    calls.push({
      role,
      cwd: options?.cwd,
      env: options?.env ? { ...options.env } : undefined,
      executionEnvironment: options?.executionEnvironment,
      sandbox: options?.sandbox,
    });

    const stdout = createPushable();
    const stderr = createPushable();
    let settled = false;
    let resolveExit: (code: number) => void = () => { /* 占位 */ };
    const exit = new Promise<number>((resolve) => {
      resolveExit = resolve;
    });
    const settle = (code: number): void => {
      if (settled) return;
      settled = true;
      resolveExit(code);
    };
    if (role === 'stop') {
      stdout.push('{"ok":true,"aborted":true,"runIds":["r4-run"]}');
      stdout.end();
      stderr.end();
      settle(0);
    }

    const handle: CliProcessHandle = {
      stdout: stdout.stream,
      stderr: stderr.stream,
      exit,
      killTree: (): void => {
        stdout.end();
        stderr.end();
        settle(143);
      },
    };
    return handle;
  };
  return { factory, calls };
}

/**
 * async 版 env 补丁：**整个 await 期间**保持 patched。
 *
 * why 必须是 async 版：runtime 的 env 组装发生在异步生成器的第一次 yield 之后 ⇒
 *   同步版会在 await 之前就把 env 还原 ⇒ 被测代码看到的根本不是 patch 过的 env
 *   ⇒ 断言是假绿（R3 那轮变异抽检已经踩过这个坑，见 mission_1798792804352_11.md）。
 */
async function withEnvAsync<T>(
  patch: Readonly<Record<string, string | undefined>>,
  run: () => Promise<T>
): Promise<T> {
  const saved: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(patch)) {
    saved[key] = process.env[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    return await run();
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

/** 任务工作区布局（真机同形）：`<root>/task-workspaces/t1/{worktree,execution/{data,logs}}`。 */
function taskWorkspaceLayout(): {
  readonly worktree: string;
  readonly dataDir: string;
  readonly logDir: string;
} {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-r4-env-'));
  const taskRoot = path.join(root, 'task-workspaces', 't1');
  const worktree = path.join(taskRoot, 'worktree');
  const dataDir = path.join(taskRoot, 'execution', 'data');
  const logDir = path.join(taskRoot, 'execution', 'logs');
  fs.mkdirSync(worktree, { recursive: true });
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(logDir, { recursive: true });
  return { worktree, dataDir, logDir };
}

const roots: string[] = [];

afterEach(() => {
  for (const dir of roots.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ============================================================================
// ① 中止命令的 env 必须与主命令**最终生效的那一份**逐键同一套
// ============================================================================

describe('远端中止：中止命令与主命令的 env 同源（R4）', () => {
  test('任务执行（带 executionEnvironment）⇒ 中止命令 env 与主命令逐键同一套：沙箱感知后的 MISE_STATE_DIR、任务 env 键、既有 NODE_OPTIONS、调用方 env 一个不缺', async () => {
    const layout = taskWorkspaceLayout();
    roots.push(path.dirname(path.dirname(layout.worktree)));

    // —— 宿主可写、但**不在沙箱可写洞内**的假状态目录 ——
    //   指向仓根下一个**不存在**的路径：宿主预检探「最近已存在祖先」= 仓根（可写）⇒ kind=ok
    //   ⇒ 零注入 ⇒ MISE_STATE_DIR 只能由**沙箱重定向**产出 ⇒ 钉住的就是那条真机差异。
    //   这个路径**从不被创建**（只被 access(W_OK) 探）⇒ 仓内零落盘。
    const fakeStateDir = path.join(REPO_ROOT, '.stratix-r4-mise-state-probe');
    expect(fs.existsSync(fakeStateDir)).toBe(false);

    const fake = createTwoProcessFactory();
    const transport = createCliTransport(createOpenclawAdapter(), {
      factory: fake.factory,
      cwdProvider: () => layout.worktree,
    });

    await withEnvAsync(
      { MISE_STATE_DIR: fakeStateDir, STRATIX_SANDBOX_RO: '1' },
      async () =>
        await collect(
          transport.spawn('你好', {
            timeoutMs: 20,
            env: { OC_TEST_ENV: 'same' },
            executionEnvironment: { dataDir: layout.dataDir, logDir: layout.logDir },
          })
        )
    );

    expect(fake.calls).toHaveLength(2);
    const mainCall = fake.calls[0];
    const stopCall = fake.calls[1];
    expect(mainCall?.role).toBe('main');
    expect(stopCall?.role).toBe('stop');

    // —— 主命令最终生效的那一份 env（沙箱感知 + 任务 env 展开）——
    expect(mainCall?.cwd).toBe(layout.worktree);
    expect(mainCall?.env?.MISE_STATE_DIR).toBe(path.join(layout.dataDir, 'mise-state'));
    expect(mainCall?.env?.DATA_DIR).toBe(layout.dataDir);
    expect(mainCall?.env?.STRATIX_DATA_DIR).toBe(layout.dataDir);
    expect(mainCall?.env?.STRATIX_LOG_DIR).toBe(layout.logDir);
    expect(mainCall?.env?.OC_TEST_ENV).toBe('same');

    // —— 中止命令：env **逐键同一套**，但仍不带 cwd / executionEnvironment / 沙箱 ——
    expect(stopCall?.cwd).toBeUndefined();
    expect(stopCall?.executionEnvironment).toBeUndefined();
    expect(stopCall?.sandbox).toBeUndefined();
    expect(stopCall?.env).toEqual(mainCall?.env);
    expect(stopCall?.env?.MISE_STATE_DIR).toBe(path.join(layout.dataDir, 'mise-state'));
    expect(stopCall?.env?.DATA_DIR).toBe(layout.dataDir);
    expect(stopCall?.env?.OC_TEST_ENV).toBe('same');
  });

  test('普通聊天（无 executionEnvironment）⇒ 中止命令 env 仍与主命令同一套，且不带沙箱', async () => {
    const fake = createTwoProcessFactory();
    const transport = createCliTransport(createOpenclawAdapter(), { factory: fake.factory });

    await collect(transport.spawn('你好', { timeoutMs: 20, env: { OC_TEST_ENV: 'same' } }));

    expect(fake.calls).toHaveLength(2);
    expect(fake.calls[0]?.sandbox).toBeUndefined();
    expect(fake.calls[1]?.cwd).toBeUndefined();
    expect(fake.calls[1]?.executionEnvironment).toBeUndefined();
    expect(fake.calls[1]?.sandbox).toBeUndefined();
    expect(fake.calls[1]?.env).toEqual(fake.calls[0]?.env);
    expect(fake.calls[1]?.env?.OC_TEST_ENV).toBe('same');
  });
});

/**
 * 文件职责：**minimax 通道的沙箱可写面守卫**（@since task_1797185497045_59）——
 *   钉住「minimax 任务 spawn 的首次写路径落在可写面内」。
 *
 * ============ 为什么要有这个守卫（真机事故）============
 *   任务 task_1797184650863_50 / task_1797185121767_54（试墨 / minimax 通道）：
 *   启动 2.3 秒即 nonzero_exit。stderr 被截断到 200 码点，可见首行是
 *   `mise WARN tracking config: failed to ln -sf … → ~/.local/state/mise/tracked-configs/…`
 *   （**误线索**：那行只是 WARN，mise 随后照常跑完 node@26.14.0 → npx → mcode）。
 *   完整 stderr 的第二行才是真凶：
 *   `mcode exec failed: The run failed: EROFS: read-only file system,
 *    open '/home/<user>/.minimax/v2/migration/migration.lock'.`
 *   —— mcode 的**应用状态根 `~/.minimax` 不在沙箱白名单里** ⇒ 它的第一次写就撞只读根。
 *
 *   why 这个文件**不叫** `sandbox-whitelist.test.ts`：标准门禁用
 *   `--testPathIgnorePatterns … "sandbox-whitelist"` 剔掉那一套（本工作区 HOME 只读 ⇒ 必假红），
 *   名字里带这个子串会被一起剔掉 ⇒ 守卫就永远不跑。改叫 `minimax-sandbox-writable` ⇒ 进得了门禁。
 *
 * ============ 守卫钉的四件事（逐条对应事故链）============
 *   ① 六通道各自的 HOME 状态目录**都被收编**（漏一个 ⇒ 那个通道 spawn 即死）；
 *   ② minimax 通道的任务 spawn（真 runtime）拿到的白名单**含 `~/.minimax`**；
 *   ③ **mcode 的首次写路径**（`~/.minimax/v2/migration/migration.lock`）落在白名单覆盖内；
 *   ④ bwrap argv 里 `~/.minimax` 真的拿到一个 `--bind` 写洞。
 *   ⑤ 真 bwrap 行为（环境探测）：本机 `~/.minimax` 本身可写时，沙箱内也必须可写；
 *      本机不可写（外层只读沙箱）⇒ 跳过并写明原因（**不 silent skip**）。
 *
 * 边界：只写临时目录 + `~/.minimax` 下一个**探针文件**（写完即删）——
 *   绝不写主检出、绝不写别的任务工作区、绝不碰 `~/.minimax` 里任何真实状态文件。
 *
 * @since task_1797185497045_59
 */

import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

import {
  buildPidNamespaceInvocation,
  readHostPidNamespace,
} from '../services/cli-transport/pid-namespace-command';
import { resolveClaudeConfigDir } from '../services/cli-transport/claude-transcript';
import {
  buildSandboxWhitelist,
  SANDBOX_CHANNEL_STATE_DIRS,
  SANDBOX_RO_CHANNELS,
  type SandboxRoChannel,
} from '../services/cli-transport/sandbox-whitelist';
import { detectSandboxAvailability } from '../services/cli-transport/sandbox-availability';
import { createTransportFor, type CliProcessHandle, type ProcessFactory } from '../services/cli-transport';
import { collect } from './helpers/fake-process';
import { okNativePreflightProbe } from './helpers/native-preflight-stub';

/** 本文件造过的临时根（afterEach 统一清）。 */
const roots: string[] = [];

function tempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join('/tmp', prefix));
  roots.push(dir);
  return dir;
}

/** 任务工作区布局（真机同形：`<root>/task-workspaces/t1/{worktree,execution/data,execution/logs}`）。 */
function taskWorkspaceLayout(prefix: string): {
  readonly worktree: string;
  readonly dataDir: string;
  readonly logDir: string;
} {
  const root = tempDir(prefix);
  const worktree = path.join(root, 'task-workspaces', 't1', 'worktree');
  const dataDir = path.join(root, 'task-workspaces', 't1', 'execution', 'data');
  const logDir = path.join(root, 'task-workspaces', 't1', 'execution', 'logs');
  fs.mkdirSync(worktree, { recursive: true });
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(logDir, { recursive: true });
  return { worktree, dataDir, logDir };
}

/** 假的 ProcessFactory：只记录 spawn 选项（重点是沙箱策略），不真拉进程。 */
function captureFactory(): {
  factory: ProcessFactory;
  options: Array<{ sandbox?: { writableDirs: readonly string[] } }>;
} {
  const options: Array<{ sandbox?: { writableDirs: readonly string[] } }> = [];
  const factory: ProcessFactory = (_command, _args, spawnOptions) => {
    options.push({ sandbox: spawnOptions.sandbox });
    const handle: CliProcessHandle = {
      stdout: (async function* empty(): AsyncGenerator<string> {
        // 空输出：进程直接退出 0。
      })(),
      stderr: (async function* empty(): AsyncGenerator<string> {
        // 空输出。
      })(),
      exit: Promise.resolve(0),
      killTree: () => { /* 不真杀 */ },
    };
    return handle;
  };
  return { factory, options };
}

/** 路径是否落在某个可写目录之下（`dir` 本身或其子路径都算）。 */
function isCoveredBy(writableDirs: readonly string[], target: string): boolean {
  return writableDirs.some((dir) => {
    const relative = path.relative(dir, target);
    if (relative.length === 0) return true;
    if (path.isAbsolute(relative)) return false;
    return !relative.split(path.sep).includes('..');
  });
}

/** 目录在本进程视角下是否可写（探针文件写完即删）。 */
function isWritableDir(dir: string): boolean {
  const probe = path.join(dir, `.stratix-minimax-probe-${process.pid}`);
  try {
    fs.writeFileSync(probe, 'probe\n', 'utf-8');
    return true;
  } catch {
    return false;
  } finally {
    fs.rmSync(probe, { force: true });
  }
}

/** 本机有没有 bwrap（环境探测；没有 ⇒ 真沙箱那组 skip）。 */
function bwrapAvailable(): boolean {
  return detectSandboxAvailability().available;
}

/** mcode（MiniMax 官方编码 agent）的应用状态根。 */
const MINIMAX_HOME = path.join(os.homedir(), SANDBOX_CHANNEL_STATE_DIRS.minimax);

/**
 * mcode 的**首次写**路径（真机实测：EROFS 就发生在这个文件的 open 上）。
 * why 钉这一个具体文件：mcode 起来先做状态目录迁移（写 migration.lock），
 *   这比「会话落盘」早 ⇒ 它挂了，任务连第一句话都说不出来。
 */
const MCODE_FIRST_WRITE = path.join(MINIMAX_HOME, 'v2', 'migration', 'migration.lock');

afterEach(() => {
  for (const dir of roots.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

// ============================================================================
// ① 六通道状态目录都收编（漏一个 ⇒ 那个通道 spawn 即死）
// ============================================================================

describe('minimax 通道沙箱可写面：六通道状态目录都收编', () => {
  test('六通道各自的 HOME 状态目录都在白名单里（存在即收编）', () => {
    const home = os.homedir();
    const writable = buildSandboxWhitelist({ env: {} });

    for (const kind of SANDBOX_RO_CHANNELS) {
      const name = SANDBOX_CHANNEL_STATE_DIRS[kind as SandboxRoChannel];
      // claude-code 的根可被 CLAUDE_CONFIG_DIR 改写 ⇒ 取它自己的口径。
      const target =
        kind === 'claude-code' ? resolveClaudeConfigDir({ env: {} }) : path.join(home, name);
      if (!fs.existsSync(target)) continue; // 本机没这个目录 ⇒ 本来就没东西可写。
      expect(writable).toContain(target);
    }
  });

  test('状态目录表覆盖六个内置通道（少一个通道 = 少一条守卫）', () => {
    expect(Object.keys(SANDBOX_CHANNEL_STATE_DIRS).sort()).toEqual(
      [...SANDBOX_RO_CHANNELS].sort()
    );
    // minimax 那格是本单的根因所在：mcode 的状态根。
    expect(SANDBOX_CHANNEL_STATE_DIRS.minimax).toBe('.minimax');
  });
});

// ============================================================================
// ② ③ minimax 通道的任务 spawn：白名单含 ~/.minimax，首次写路径被覆盖
// ============================================================================

describe('minimax 通道沙箱可写面：任务 spawn 的首次写路径', () => {
  test('minimax 任务 spawn 拿到的白名单含 ~/.minimax', async () => {
    const layout = taskWorkspaceLayout('stratix-mm-wl-');
    const capture = captureFactory();
    // —— 注入恒 ok 的 native 预检桩（@since task_1797692444591_47）——
    //   why：本用例只验「白名单含 ~/.minimax」，不该被**本机 mcode 的安装状态**左右
    //   （真实探针判 blocked ⇒ 工厂不被调 ⇒ 白名单拿不到 ⇒ 假红）。
    //   预检层本身的拦截语义另有专测（native-preflight.test.ts）。
    const transport = createTransportFor('minimax', {}, {
      factory: capture.factory,
      nativePreflightProbe: okNativePreflightProbe,
    });

    const events = await collect(
      transport.spawn('ping', {
        cwd: layout.worktree,
        executionEnvironment: { dataDir: layout.dataDir, logDir: layout.logDir },
      })
    );

    expect(events.length).toBeGreaterThan(0);
    const writableDirs = capture.options[0]?.sandbox?.writableDirs;
    expect(writableDirs).toBeDefined();
    if (!fs.existsSync(MINIMAX_HOME)) return; // 本机没有 ~/.minimax ⇒ 无从收编。
    expect(writableDirs).toContain(MINIMAX_HOME);
  });

  test('mcode 的首次写路径（~/.minimax/v2/migration/migration.lock）落在可写面内', () => {
    const layout = taskWorkspaceLayout('stratix-mm-first-');
    const writable = buildSandboxWhitelist({
      workspacePath: layout.worktree,
      executionDirs: [layout.dataDir, layout.logDir],
      env: {},
    });

    if (fs.existsSync(MINIMAX_HOME)) {
      // 真机事故的失败点就是这个文件的 open（EROFS）⇒ 它必须在可写面内。
      expect(isCoveredBy(writable, MCODE_FIRST_WRITE)).toBe(true);
    } else {
      // 本机没有 ~/.minimax ⇒ 白名单按 bwrap 契约**不收编不存在的路径**
      // （bwrap 碰到不存在的 bind 源会整体起不来 —— 那比少一个洞更糟）。
      // 声明层（哪个通道该有哪个状态根）由上面「状态目录表」那条钉住。
      expect(SANDBOX_CHANNEL_STATE_DIRS.minimax).toBe('.minimax');
    }
    // 反向：HOME 的其余部分仍然只读（不放宽沙箱安全语义）。
    expect(writable).not.toContain(os.homedir());
    expect(isCoveredBy(writable, path.join(os.homedir(), '.ssh'))).toBe(false);
  });

  test('bwrap argv 里 ~/.minimax 拿到一个 --bind 写洞', () => {
    const layout = taskWorkspaceLayout('stratix-mm-argv-');
    const writable = buildSandboxWhitelist({
      workspacePath: layout.worktree,
      executionDirs: [layout.dataDir, layout.logDir],
      env: {},
    });

    const invocation = buildPidNamespaceInvocation('/bin/sh', ['-c', 'true'], 'pid:[1]', {
      roRoot: true,
      writableDirs: writable,
    });

    expect(invocation.command).toBe('bwrap');
    expect(invocation.args).toContain('--ro-bind');
    if (!fs.existsSync(MINIMAX_HOME)) return;
    const hole = invocation.args.findIndex(
      (arg, index) => arg === '--bind' && invocation.args[index + 1] === MINIMAX_HOME
    );
    expect(hole).toBeGreaterThanOrEqual(0);
    expect(invocation.args[hole + 2]).toBe(MINIMAX_HOME);
  });
});

// ============================================================================
// ④ 真 bwrap 行为（环境探测）
// ============================================================================

describe('minimax 通道沙箱可写面：真 bwrap 行为（环境探测）', () => {
  const available = bwrapAvailable();

  if (!available) {
    test.skip('本机没有 bwrap（bwrap --version 失败）⇒ 跳过真沙箱行为验证', () => {
      expect(available).toBe(false);
    });
    return;
  }

  /**
   * 这条真机断言的前提 = **本进程视角下 `~/.minimax` 本身可写**：
   *   - 本机没有 ~/.minimax（mcode 从没在本机跑过）⇒ 无从验证；
   *   - 本进程视角下就不可写（外层只读沙箱 —— 本工作区形态）⇒ 沙箱内当然也不可写，
   *     这不是本单代码的锅。
   * 两种情形都**跳过并把理由写进用例名**（不 silent skip）；白名单侧的断言仍全跑。
   */
  const hostWritable = fs.existsSync(MINIMAX_HOME) && isWritableDir(MINIMAX_HOME);
  const skipReason = !fs.existsSync(MINIMAX_HOME)
    ? '本机没有 ~/.minimax（mcode 从没在本机跑过）'
    : '本机 ~/.minimax 在当前进程视角下不可写（外层只读沙箱）';

  const realTest = hostWritable ? test : test.skip;

  realTest(
    `沙箱内写 ~/.minimax 成功${hostWritable ? '' : `｜跳过原因：${skipReason}`}`,
    () => {
      const layout = taskWorkspaceLayout('stratix-mm-real-');
      const writable = buildSandboxWhitelist({
        workspacePath: layout.worktree,
        executionDirs: [layout.dataDir, layout.logDir],
        env: {},
      });
      const probe = path.join(MINIMAX_HOME, `.stratix-minimax-real-probe-${process.pid}`);

      const invocation = buildPidNamespaceInvocation(
        '/bin/sh',
        ['-c', `echo ok > ${probe} 2>/dev/null; echo "minimax_rc=$?"`],
        readHostPidNamespace(),
        { roRoot: true, writableDirs: writable }
      );

      try {
        const result = spawnSync(invocation.command, [...invocation.args], {
          encoding: 'utf-8',
          timeout: 30_000,
        });

        expect(result.status).toBe(0);
        expect(result.stdout).toContain('minimax_rc=0');
        expect(fs.existsSync(probe)).toBe(true);
      } finally {
        fs.rmSync(probe, { force: true });
      }
    }
  );
});

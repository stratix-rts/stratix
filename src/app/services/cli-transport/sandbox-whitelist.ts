/**
 * 文件职责：任务沙箱**只读收口（R2）**的**共享白名单构造函数** —— 一处实现，六通道共用。
 *
 * 背景（为什么上一轮没做成）：worker 通道的沙箱把整个根留成可写（`--bind / /`），
 *   而 dsh 通道早前又踩过「共享 git 目录挂只读 ⇒ worker 不能 commit」的坑
 *   （见 reports/weak-model/2026-12-07.md:31、reports/weak-model/task-222.md:628）。
 *   本单把两件事合成**一个口径**：根只读 + 白名单开洞，**六通道同一份构造函数**。
 *
 * 白名单口径（可写洞清单，顺序即 bwrap argv 里的顺序）：
 *   ① 任务工作区整目录（含其下 node_modules —— 跟随符号链接到实体路径）；
 *   ② 该工作区 `git rev-parse --git-dir` 指向的真实 git 目录（链接 worktree 形态下
 *      gitdir 落在主检出 `.git/worktrees/<名字>`，且 objects/refs 在**公共** `.git` 里 ——
 *      只放开 worktrees/<名字> 仍然提交不了，故两者都按**精确路径**放开，
 *      但**不放开主检出本身**（主检出的工作树文件始终只读））；
 *   ③ 任务执行数据/日志目录（`executionEnvironment` 给的那两个）；
 *   ④ `/tmp`；
 *   ⑤ 各通道 spawn 代码里**已经出现过**的包/工具缓存（HOME 下按精确路径逐个开洞）；
 *   ⑤' **六通道各自的 HOME 状态目录**（见 {@link SANDBOX_CHANNEL_STATE_DIRS}）。
 * 其余一律只读：其它任务工作区、主检出、owner dev 检出、HOME 非白名单部分。
 *
 * 边界（本文件只做「算清单」；落地是 node-process.ts 的 bwrap 参数）：
 *   - 不做业务判断（这个通道要不要收紧 —— 那是 runtime.ts 的口径）；
 *   - 不猜路径（路径读不到就**不给**洞 —— bwrap 碰到不存在的 bind 源会整体起不来）；
 *   - 不实测（依据 = 既有参数契约与既有代码证据，SPEC 已定）。
 *
 * @since task_1797095522556_21
 */

import { realpathSync, statSync } from 'fs';
import os from 'os';
import path from 'path';

import type { TaskExecutionEnvironment } from '../task-execution-environment';

import { resolveClaudeConfigDir } from './claude-transcript';
import { resolveWorktreeGitDirs, sanitizeWritableDirs } from './pid-namespace-command';

/** 提示环境变量名 —— 写进 CLI 子进程环境，CLI 撞 EROFS 时能自解释（白名单范围 + 拒写口径）。 */
export const SANDBOX_HINT_ENV_VAR = 'STRATIX_SANDBOX_HINT';

/**
 * 六通道口径：只有这六个内置通道的**任务 spawn** 缺省收紧到只读根。
 * why 不含 opencode / custom：这两个通道的落盘位置不在本仓口径内（opencode 自管状态目录、
 *   custom 是用户自注册通道）—— 收紧它们是另一单的事，不在本次收口范围内。
 * 六通道共用同一份构造函数（不许每通道各写一份）。
 */
export const SANDBOX_RO_CHANNELS = ['claude-code', 'codex', 'dsh', 'kimi', 'minimax', 'openclaw'] as const;

export type SandboxRoChannel = (typeof SANDBOX_RO_CHANNELS)[number];

/** 该通道是否在「只读收口」口径内。 */
export function isSandboxRoChannel(kind: string): boolean {
  return (SANDBOX_RO_CHANNELS as readonly string[]).includes(kind);
}

/** 交给工厂的沙箱策略（只有可写洞清单 —— 落地成 bwrap 参数是工厂的事）。 */
export interface SandboxPolicy {
  /** 可写洞清单（bwrap 的 `--bind <源> <目标>`）。顺序即 argv 顺序。 */
  readonly writableDirs: readonly string[];
}

export interface SandboxWhitelistInput {
  /** 任务工作区路径（认不到就**不给**工作区写权限 —— fail closed）。 */
  readonly workspacePath?: string;
  /** 任务执行数据/日志目录。 */
  readonly executionDirs?: readonly string[];
  /** 子进程 env（取 `CLAUDE_CONFIG_DIR` 之类的通道口径）。 */
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** 主目录覆盖（测试用；缺省 `os.homedir()`）。 */
  readonly homeDir?: string;
}

/** 路径是否在 `root` 之内（不含 root 本身；`..` 与绝对路径都算「不在内」）。 */
function isInside(root: string, target: string): boolean {
  const relative = path.relative(root, target);
  if (relative.length === 0) return false;
  if (path.isAbsolute(relative)) return false;
  return !relative.split(path.sep).includes('..');
}

/**
 * 任务工作区路径（fail closed）。
 *
 * 口径：**必须**落在执行环境反推出来的任务根 `<dataDir>/task-workspaces/<taskId>/` 之内。
 * why：派发链的 cwd 缺省是「活跃实例的项目根」（owner dev 检出）—— 那是**只读**对象；
 *   把它当工作区放开，等于给 worker 开了主检出的写权限。认不到任务根 ⇒ 一律不给工作区写权限。
 * 依据：`task-workspace-lifecycle-node.ts:220`（worktree 目录）与 `:235-239`（execution/data、execution/logs）。
 */
export function resolveTaskWorkspacePath(context: {
  readonly cwd?: string;
  readonly executionEnvironment?: TaskExecutionEnvironment;
}): string | undefined {
  const cwd = context.cwd;
  const dataDir = context.executionEnvironment?.dataDir;
  if (!cwd || !dataDir) return undefined;
  // `<...>/task-workspaces/<taskId>/execution/data` ⇒ `<...>/task-workspaces/<taskId>`
  const taskRoot = path.dirname(path.dirname(dataDir));
  if (!isInside(taskRoot, cwd)) return undefined;
  return cwd;
}

/** 工作区里的 node_modules（跟随符号链接到实体路径；不是目录 / 不存在 ⇒ undefined）。 */
function resolveWorkspaceNodeModules(workspacePath: string): string | undefined {
  const modules = path.join(workspacePath, 'node_modules');
  try {
    if (!statSync(modules).isDirectory()) return undefined;
    return realpathSync(modules);
  } catch {
    return undefined;
  }
}

/**
 * **六通道各自的 HOME 状态目录**（相对 HOME 的目录名）——
 * 每个 CLI 起来后要在自己的状态根里落东西（会话 / 迁移锁 / 缓存），
 * 那就是它**启动后的第一次写**。目录只读 ⇒ 第一次写就 EROFS ⇒ 该通道 spawn 即死。
 *
 * why 显式列成一张表（而不是散落在别处）：漏一个通道 ⇒ 那个通道 100% spawn 即死，
 *   而症状只表现为「非 0 退出 + stderr 被截断」，极难定位（真机事故：minimax 通道漏了
 *   `~/.minimax` ⇒ mcode 首次写 `~/.minimax/v2/migration/migration.lock` 撞 EROFS ⇒
 *   2.3 秒 exit 4；见 reports/weak-model/task_1797185497045_59.md）。
 *   声明式的一张表 + 守卫测试 = 「再漏一个」当场红。
 *
 * claude-code 那格是**缺省**目录名：`CLAUDE_CONFIG_DIR` 设了就以它为准
 *   （见 {@link resolveClaudeConfigDir}）—— 那是 claude 自己读写的根。
 */
export const SANDBOX_CHANNEL_STATE_DIRS: Readonly<Record<SandboxRoChannel, string>> = Object.freeze({
  'claude-code': '.claude',
  codex: '.codex',
  dsh: '.dsh',
  kimi: '.kimi-code',
  minimax: '.minimax',
  openclaw: '.openclaw',
});

/**
 * 包/工具缓存（HOME 下按精确路径逐个开洞）—— 依据 = 各通道 spawn 代码里**已经出现过**的路径：
 *   - `~/.npm`：npx 拉包缓存（dsh 走 npx：adapters/dsh.ts:98、:389；minimax 走 npx：adapters/minimax.ts:84、:116）；
 *   - `~/.local/share/mise`：mise 装的 node 运行时（adapters/minimax.ts:3、:86；agent-detector.ts:284）；
 *   - claude 配置根（`~/.claude` 或 `CLAUDE_CONFIG_DIR`）：claude-transcript.ts:60、:97-105；
 *   - `~/.codex`：codex 配置与会话（docs/research/tencent-agent-memory-eval.md:122）；
 *   - `~/.kimi-code`：kimi 会话日志（kimi-session-log.ts:93）；
 *   - `~/.openclaw`：openclaw 配置与工作区（claude-transcript.ts:112；src/stratix-openclaw-adapter/test-connection.ts:12）；
 *   - `~/.dsh`：DSH_HOME（adapters/dsh.ts:16；manifest.ts:361）；
 *   - `~/.minimax`：mcode（MiniMax 官方编码 agent）的应用状态根
 *     （adapters/minimax.ts:3 的启动链；首次写 = `v2/migration/migration.lock`）。
 *
 * why `~/.minimax` 以前不在清单里（漏项）：六通道里**只有** minimax 的状态根没被收编 ——
 *   其它五个（.claude/.codex/.dsh/.kimi-code/.openclaw）都在。
 *   ⇒ minimax 通道的任务 spawn 一起来就撞只读根（EROFS），任务 2.3 秒即死。
 */
function toolCacheDirs(homeDir: string, env?: Readonly<Record<string, string | undefined>>): string[] {
  const claudeConfigDir = resolveClaudeConfigDir({ env: env ? { ...env } : {} });
  const channelStateDirs = Object.entries(SANDBOX_CHANNEL_STATE_DIRS)
    .filter(([kind]) => kind !== 'claude-code')
    .map(([, name]) => path.join(homeDir, name));
  return [
    path.join(homeDir, '.npm'),
    path.join(homeDir, '.local', 'share', 'mise'),
    claudeConfigDir,
    ...channelStateDirs,
  ];
}

/** bind 源存在与否（文件、目录都算 —— 个别通道要写的是 HOME 下的**文件**）。 */
function existsForBind(target: string): boolean {
  try {
    statSync(target);
    return true;
  } catch {
    return false;
  }
}

/**
 * **共享白名单构造函数**（唯一实现，六通道共用）：输入 = 任务工作区路径等；输出 = 可写洞清单。
 *
 * why 剔掉不存在的路径：bwrap 碰到不存在的 bind 源会**整体起不来**（整条命令跑不了）——
 *   宁可少给一个洞，也不要让整条沙箱报废；路径本来就不存在 ⇒ 本来也没东西可写。
 */
export function buildSandboxWhitelist(input: SandboxWhitelistInput): readonly string[] {
  const candidates: string[] = [];
  const workspace = input.workspacePath;
  if (workspace) {
    // ① 工作区整目录
    candidates.push(workspace);
    // ① 工作区里的 node_modules（符号链接指向的实体路径也要 —— 否则 npm 装包直接 EROFS）
    const modules = resolveWorkspaceNodeModules(workspace);
    if (modules) candidates.push(modules);
    // ② 工作区的 git 目录（gitdir + 公共 gitdir）—— 提交必须能写
    candidates.push(...resolveWorktreeGitDirs(workspace));
  }
  // ③ 任务执行数据/日志目录
  for (const dir of input.executionDirs ?? []) {
    if (dir) candidates.push(dir);
  }
  // ④ /tmp
  candidates.push('/tmp');
  // ⑤ 包/工具缓存
  candidates.push(...toolCacheDirs(input.homeDir ?? os.homedir(), input.env));
  return sanitizeWritableDirs(candidates.filter((candidate) => existsForBind(candidate)));
}

/**
 * 可读的拒写提示（写进子进程环境）—— 白名单范围 + 「EROFS = 越界写入被拒」。
 */
export function buildSandboxHint(writableDirs: readonly string[]): string {
  const scope = writableDirs.length > 0 ? writableDirs.join('、') : '（本次没有可写路径）';
  return (
    `${SANDBOX_HINT_ENV_VAR}：根文件系统只读（--ro-bind / /），仅下列路径可写：` +
    `${scope}。` +
    'EROFS = 越界写入被拒（只读根）—— 请改到上述白名单路径内再写；' +
    'HOME 其余部分、其它任务工作区、主检出与 owner dev 检出均为只读。'
  );
}

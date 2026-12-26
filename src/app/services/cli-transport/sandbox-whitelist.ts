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
 *   ⑤' **六通道各自的 HOME 状态目录**（见 {@link SANDBOX_CHANNEL_STATE_DIRS}）；
 *   ⑥ **附加可写仓路径**（@since task_1797877158370_79）—— 任务合同
 *      （`workspace.extra_rw_paths`）点名的、任务 worktree **之外**的那些仓
 *      （world 仓 / LPC 素材仓）。不带这个键 ⇒ 清单逐字不变；带了 ⇒ 末尾多一条可写洞。
 *   ⑥' **附加可写仓里的链接 worktree 的 git 目录**（@since task_1798297993019_29）—— 点名的
 *      目录若本身是链接 worktree（`.git` 是文件 ⇒ gitdir 落在主检出 `.git/worktrees/<名字>`），
 *      再带出 gitdir 与公共 gitdir（见 {@link resolveExtraWritableGitDirs}）；普通仓 / 主检出
 *      的 `.git` 已在点名目录之内 ⇒ 不另开。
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
  /**
   * **附加可写仓路径**（@since task_1797877158370_79）—— 任务合同点名的、任务 worktree 之外的
   * 那些仓（world 仓 / LPC 素材仓）：它们要各开一个**可写**洞，否则 worker 在里面
   * `git switch -c` 写 .git/refs 撞只读根（EROFS），一条交付都落不下。
   *
   * 来源字段 = 派单入参 `workspace.extra_rw_paths` → `TaskWorkspaceSpec.extraRwPaths`
   *   → `SpawnOptions.extraWritableDirs`（app/services/task-service.ts 的 executionOptionsFor 接线）
   *   → 本文件的清单。
   * 校验依据 = {@link checkExtraWritablePath}（**与派单面同一把尺**；这里再判一次是纵深防御）。
   * 缺省 = 不带 ⇒ 清单与本字段引入前**逐字相同**（零回归）。
   */
  readonly extraWritableDirs?: readonly string[];
}

/**
 * 附加可写仓路径的**形状校验**（@since task_1797877158370_79）—— 一把尺两处用：
 *   派单面（gateway 的 stratix_task_assign）用它**零副作用拒收**非法路径；
 *   沙箱面（{@link buildSandboxWhitelist}）再用它兜一次（纵深防御：清单里绝不出现非法路径）。
 *
 * 口径（与既有交付合同路径同一把尺，只是把「必须 repo-relative」换成「必须绝对路径」——
 *   附加可写仓**本来就在仓外**，给相对路径等于没给）：
 *   ① 非空；
 *   ② **绝对路径**（以 `/` 开头）；
 *   ③ 禁 `..` 路径段（不许借上级目录越界）；
 *   ④ 禁 `.git` 路径段（只放**仓根**，不放 git 目录本身 —— 那是白名单里 git 目录那条的职责）；
 *   ⑤ 禁 `/` 本身（把整根挂成可写 = 沙箱作废）；
 *   ⑥ 禁落在 `/proc`·`/dev` 之下（那两处归 bwrap 自管，盖掉会伤守卫）。
 *
 * @returns 合法 ⇒ `{ ok: true, path }`（**归一后**的路径：去尾斜杠）；非法 ⇒ `{ ok: false, reason }`。
 */
export function checkExtraWritablePath(
  candidate: string
): { readonly ok: true; readonly path: string } | { readonly ok: false; readonly reason: string } {
  const trimmed = candidate.trim();
  if (trimmed.length === 0) return { ok: false, reason: '路径不能为空' };
  if (!trimmed.startsWith('/')) return { ok: false, reason: '必须是绝对路径（以 / 开头）' };
  if (trimmed.includes('\\')) return { ok: false, reason: '不许含反斜杠' };
  const segments = trimmed.split('/').filter((segment) => segment.length > 0);
  if (segments.length === 0) {
    return { ok: false, reason: '不许是根目录 /（那会让整根文件系统可写，等于没有沙箱）' };
  }
  if (segments.some((segment) => segment === '..')) {
    return { ok: false, reason: '不许含 ".." 路径段' };
  }
  if (segments.some((segment) => segment === '.git')) {
    return { ok: false, reason: '不许含 ".git" 路径段（只放仓根，不放 git 目录本身）' };
  }
  if (segments[0] === 'proc' || segments[0] === 'dev') {
    return { ok: false, reason: '不许落在 /proc 或 /dev 之下（那两处归 bwrap 自管）' };
  }
  // 尾斜杠去掉：清单按**字符串**去重（sanitizeWritableDirs），留着尾斜杠会多出一条重复洞。
  return { ok: true, path: trimmed.replace(/\/+$/, '') };
}

/** 路径是否在 `root` 之内（不含 root 本身；`..` 与绝对路径都算「不在内」）。 */
function isInside(root: string, target: string): boolean {
  const relative = path.relative(root, target);
  if (relative.length === 0) return false;
  if (path.isAbsolute(relative)) return false;
  return !relative.split(path.sep).includes('..');
}

/** bind 源存在且是目录（附加根必须是目录：dsh 的 additionalWritableRoots 对非目录根整单起不来）。 */
function isDirectoryForBind(target: string): boolean {
  try {
    return statSync(target).isDirectory();
  } catch {
    return false;
  }
}

/**
 * 附加可写路径里的**链接 worktree**要额外带出的 git 目录（@since task_1798297993019_29 · mission_35）。
 *
 * 事故（task_1798293693153_11 · R4）：派单合同把 world 的**链接 worktree**
 *   `/home/hotjp/Work/stratix-world/worktrees/r4-board-m1` 点进 `extra_rw_paths`。白名单只给这个
 *   目录开了洞，而它的 `.git` 是一个**文件**（`gitdir: <主检出>/.git/worktrees/r4-board-m1`）——
 *   `git add` / `git commit` 真正要写的 `index.lock`、objects、refs 都落在 `<主检出>/.git/` 里，
 *   仍在只读根 ⇒ EROFS，改动滞留工作树，父会话只能手工收割（world master d308461）。
 *   对照组（task_1798295586100_18）点的是**仓根** `/home/hotjp/Work/stratix-world` ⇒ `.git/` 整个
 *   在洞里 ⇒ 同样是派单前预建的链接 worktree，commit 可行（3911498）。
 *   ⇒ 变量不是时序（两单的 worktree 都在派单基线里有账），是**点名粒度**。
 *
 * 口径（与 ② 对任务工作区做的那条**同一逻辑**，搬到附加仓上）:
 *   - 点名目录的 `.git` 是文件（链接 worktree）⇒ 读 `gitdir:` 行，带出 gitdir **与**公共 gitdir
 *     （objects / refs 在公共目录里 —— 只放开 worktrees/<名字> 仍然提交不了）；
 *   - `.git` 是目录（普通仓 / 主检出）⇒ 已在点名目录之内 ⇒ **不另开**（父 bind 已覆盖）；
 *   - 只给**存在且是目录**的（bwrap 碰到坏 bind 源整体起不来；dsh 的 additionalWritableRoots
 *     对坏根抛 SandboxInvalidRootError 整单起不来 —— 宁可少给一个洞）；
 *   - 只带出 `.git` 下的目录，**不放开主检出的工作树**（主检出文件仍只读）。
 *
 * why 不过 {@link checkExtraWritablePath}：那把尺拒 `.git` 段是防**派单面**把 git 目录当仓根点名；
 *   这里是从 worktree 自己的 `.git` 文件读出来的**派生**路径（与 ② 同源），不是用户输入。
 * why 一处实现、三处消费：bwrap 白名单（{@link buildSandboxWhitelist} ⑥'）、dsh `--add-dir`、
 *   claude `--add-dir` —— 两层沙箱（node-process → bwrap / CLI 自带沙箱）各有一份只读根，
 *   少放行一层就还是 EROFS。
 *
 * @param extraDirs 已经过 {@link checkExtraWritablePath} 归一的附加可写目录。
 * @returns 要**追加**的可写洞（不含入参；读不到 / 不存在 ⇒ 空数组，不猜）。
 */
export function resolveExtraWritableGitDirs(extraDirs: readonly string[]): string[] {
  const result: string[] = [];
  for (const dir of extraDirs) {
    for (const gitDir of resolveWorktreeGitDirs(dir)) {
      if (isInside(dir, gitDir)) continue;
      if (result.includes(gitDir)) continue;
      if (!isDirectoryForBind(gitDir)) continue;
      result.push(gitDir);
    }
  }
  return result;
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
  // ⑥ 附加可写仓路径（@since task_1797877158370_79）—— 排在**最后**：
  //   缺省不带这个键 ⇒ 清单与本单之前**逐字相同**（零回归）；
  //   带了这个键 ⇒ 清单末尾**多一条**可写洞（bwrap --bind <仓> <仓>）——
  //   worker 在那个仓里 git switch / commit 写 refs 不再撞只读根。
  //   非法路径**不给洞**（派单面已零副作用拒收；这里是纵深防御 —— 清单里绝不出现非法路径）。
  const extraDirs: string[] = [];
  for (const dir of input.extraWritableDirs ?? []) {
    const checked = checkExtraWritablePath(dir);
    if (checked.ok) extraDirs.push(checked.path);
  }
  candidates.push(...extraDirs);
  // ⑥' 附加可写仓里的链接 worktree ⇒ 带出它的 git 目录（@since task_1798297993019_29）——
  //   点名的是 worktree 目录而 `.git` 落在主检出里时，不开这两个洞 commit 就撞只读根（EROFS）。
  //   紧跟在点名目录之后；普通仓 / 主检出 ⇒ 空数组 ⇒ 清单与之前逐字相同（零回归）。
  candidates.push(...resolveExtraWritableGitDirs(extraDirs));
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

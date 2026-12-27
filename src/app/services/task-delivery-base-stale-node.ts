/**
 * 文件职责：**交付门禁「基线漂移复核」的 Node 实现**（@since task_1797688376238_38 ·
 *   事故 task_1797678972802_5 / mission_1797670114688_1）—— 建临时 worktree、并基线、
 *   把验收命令再真跑一遍。
 *
 * 契约面（分类码 / 证据形状 / 人话一行）在 `./task-delivery-base-stale.ts`（纯、零 import）；
 * 本文件只放**要跑 git、建目录、拉子进程**的那部分 —— 只有交付门禁（G2）那条链引它，
 * 客户端入口的静态 import 图里看不见本文件（`client-import-graph.test.ts` 钉着）。
 *
 * 复核工作区怎么建（临时 worktree，在系统临时目录下）：
 *   ⓪ **磁盘预检**（@since task_1797859118148_32）：建之前查落点可用空间 vs 仓检出估算
 *      体积；不足 ⇒ 换配置的持久盘落点，全都不足 ⇒ 明确拒绝（disk_short + 清理线索）——
 *      不再「建到一半 ENOSPC」（契约面见 `./task-delivery-base-stale-disk.ts`）；
 *   ① `git worktree add --detach <tmp>/merged <交付头>`（交付头 = 交付树 HEAD）；
 *   ② 把交付工作区**未提交**的现场搬过去（tracked 走 patch、untracked 走复制）——
 *      不搬就不是同一个现场，复跑结论不可比；
 *   ③ `git merge --no-ff <集成分支头>`（并基线；--no-ff ⇒ 必落**真合并提交**，
 *      合并这件事在 git 里看得见 —— 见 ④）；
 *   ④ **留 git 证据**（@since task_1798278306812_102 · 事故 task_1798265281839_67）：
 *      把复核现场（并基线 + 搬过来的未提交现场）落成提交，记录合并提交 / 树哈希 / 父提交，
 *      并落一条证据引用（`refs/stratix/base-stale-recheck/…`）——
 *      临时 worktree 用完即删，**证据必须留在仓库里**才追得回（否则「已排除」是空口断言）；
 *   ⑤ 在并基线后的树上重跑验收命令（合同命令 + 类型耦合扫）。
 *
 * 边界（明确承认，不装懂）：
 *   - 只认 `origin/master` 与 `master` 两条集成分支引用；都没有 ⇒ 不复核；
 *   - 登记基点必须**在**集成分支血统上（`merge-base --is-ancestor`）——
 *     基点被 rebase 掉 / master 被强推过的形态判不了，不复核；
 *   - 复核**只重跑验证命令**，不重跑写范围审计（并基线后的差量含集成分支自己的历史增量，
 *     拿它判越界必误伤）⇒ 写范围判定仍在交付工作区里按原口径做；
 *   - 内置空白检查（`git diff --check base..HEAD`）**不参与**复核（它只看本单自己的差量，
 *     与基线漂移无关；并基线后重跑反而会把集成分支自己的提交算进来）。
 */

import { execFile } from 'child_process';
import { promises as fs } from 'fs';
import { rm as fsRm } from 'fs/promises';
import os from 'os';
import path from 'path';

import {
  BASE_STALE_DISPOSITION_MARK_FOR_PARENT_REVIEW,
  BASE_STALE_DISPOSITION_REBASE_AND_RERUN,
  BASE_STALE_EXCLUDED_CODE,
  BASE_STALE_RESOLVED_CODE,
  BASE_STALE_UNAVAILABLE_CODE,
  type BaseStaleDisposition,
  type BaseStaleEvidence,
  type BaseStaleMergeEvidence,
  type BaseStaleRecheckCommand,
  type VerificationEnvironmentPreparation,
} from './task-delivery-base-stale';
import {
  BASE_STALE_DISK_SHORT_CODE,
  BASE_STALE_FALLBACK_ROOT_ENV,
  describeDiskShort,
  decideDiskPrecheck,
  type BaseStaleDiskPrecheckDecision,
} from './task-delivery-base-stale-disk';
import { ensureStratixLinkFamily } from './task-workspace-stratix-links-node';
// 预置目录排除的纯判定件（@since task_1798177939438_15）：包内唯一出处，经包索引引用。
import { excludePresetPaths } from '@stratix-rts/task-engine';

/**
 * 磁盘满分类码的重导出（门禁调用侧从此处取码，与复核本体的依赖同源 —— 不复制第二份 import）。
 */
export { BASE_STALE_DISK_SHORT_CODE };

/** 集成分支候选引用（按「已发布血统优先、就新者胜」的次序判定）。 */
const INTEGRATION_REFS: readonly string[] = ['refs/remotes/origin/master', 'refs/heads/master'];

/** 单次 git 调用超时（20s）—— 与工作区生命周期探针同量级。 */
const GIT_TIMEOUT_MS = 20_000;
/** git 调用输出上限（16MB）。 */
const GIT_MAX_BUFFER = 16 * 1024 * 1024;
/** 并基线的超时（120s）—— 冲突或大仓时不该把复核拖死。 */
const MERGE_TIMEOUT_MS = 120_000;
/** 漂移提交清单上限（留痕用；超了截断，结论不变）。 */
export const MAX_DRIFT_COMMITS = 200;
/** 搬现场时允许复制的未跟踪文件数上限。 */
const MAX_UNTRACKED_FILES = 500;
/** 搬现场时允许复制的未跟踪文件总字节上限。 */
const MAX_UNTRACKED_BYTES = 32 * 1024 * 1024;
/**
 * 复核落点换盘可配置项（缺省仍 os.tmpdir()，行为与历史一致）：
 *   非空 ⇒ 作为**第二候选**落点（持久盘），tmpdir 装不下时换过去。
 * why 环境变量不是 `STRATIX_...`：换盘落点是**部署机属性**（盘在哪、多大），
 *   跟 Stratix 运行时行为无关；变量名单一出处存于契约面
 *   （`BASE_STALE_FALLBACK_ROOT_ENV`）—— `describeDiskShort` 的清理线索提示的就是这个名字，
 *   运维照人话配，配了就生效。
 */
const BASE_STALE_FALLBACK_ROOT = (process.env[BASE_STALE_FALLBACK_ROOT_ENV] ?? '').trim();
/**
 * 证据提交的身份 / 签名口径（@since task_1798278306812_102）。
 *
 * why 固定身份：复核工作区里的提交只是**证据对象**（从不推送、从不进分支），但 git 落提交
 *   需要 user.name / user.email —— 机器上没配全时 `git merge`（非快进时）与 `git commit`
 *   会直接失败 ⇒ 复核被判不了（本该判得了的单被无谓地拖进「判不了」）。
 *   固定身份 + 关掉签名 ⇒ 复核不依赖仓/全局 git 配置，证据提交一律可落。
 */
const EVIDENCE_GIT_ARGS: readonly string[] = [
  '-c', 'user.name=stratix-base-stale',
  '-c', 'user.email=stratix-base-stale@localhost',
  '-c', 'commit.gpgsign=false',
];

/**
 * 证据引用的命名空间（@since task_1798278306812_102）。
 *
 * why 落在 `refs/stratix/` 下：既不与分支/标签混在一起（`git branch -a` 看不见），
 *   也不会被 fetch/push 带去远端（默认只传 refs/heads 与 refs/tags）——
 *   证据留在**本地仓**里，随时可 `git show refs/stratix/base-stale-recheck/<sha>` 复核。
 */
const BASE_STALE_EVIDENCE_REF_PREFIX = 'refs/stratix/base-stale-recheck';

/** 预检与归类用的落点可用空间探测：`df -k -P`，解析 Available 列（KB）。 */
async function statFreeKb(root: string): Promise<number | null> {
  const result = await execText('df', ['-k', '-P', '--', root], root, 5_000).catch(() => null);
  if (!result || result.status !== 0) return null;
  const lines = result.stdout.split('\n').map((line) => line.trim()).filter((line) => line.length > 0);
  if (lines.length < 2) return null;
  const columns = lines[lines.length - 1]!.split(/\s+/);
  // POSIX 形态：Filesystem 1024-blocks Used Available Capacity Mounted-on ⇒ Available 是倒数第 3 列。
  const available = columns.length >= 4 ? Number.parseInt(columns[columns.length - 3] ?? '', 10) : Number.NaN;
  return Number.isFinite(available) && available >= 0 ? available : null;
}

/** 仓检出估算体积（KB）：`git ls-tree -r -l` 的 blob 尺寸求和 + 每文件 1KB 落盘开销。 */
async function estimateRepoKb(cwd: string): Promise<number | null> {
  const result = await git(cwd, ['ls-tree', '-r', '-l', 'HEAD']);
  if (result.status !== 0) return null;
  let totalKb = 0;
  let files = 0;
  for (const line of result.stdout.split('\n')) {
    // ls-tree -l 行形态：<mode> blob <sha>␣…␣<size>\t<path>（size 列右对齐补空格，实测 sha 与
    //   size 之间 4 个空格）⇒ 用 \s+ 吞掉对齐填充。
    const match = /^\d+ blob [0-9a-f]{40}\s+(\d+)\t/.exec(line);
    if (!match) continue;
    totalKb += Number.parseInt(match[1] ?? '0', 10) / 1024;
    files += 1;
  }
  if (files === 0) return null;
  return Math.ceil(totalKb + files / 1024);
}

/** 一条复核命令的执行结果（只取门禁判定要用的三项）。 */
export interface BaseStaleCommandOutcome {
  readonly exitCode: number;
  readonly timedOut: boolean;
  readonly durationMs: number;
}

/** 复核命令的执行器（由交付门禁注入 —— 同一份命令执行口径，不复制第二份）。 */
export type BaseStaleCommandRunner = (
  command: string,
  cwd: string,
  env: Record<string, string>,
  timeoutMs: number,
  maxBuffer: number,
  maxOutputChars: number,
) => Promise<BaseStaleCommandOutcome>;

/**
 * 复核的入参（由交付门禁注入）。
 */
export interface BaseStaleRecheckInput {
  /** 交付工作区目录（门禁的 cwd）。 */
  readonly cwd: string;
  /** 本单登记基点。 */
  readonly baseCommit: string;
  /** 交付树 HEAD（已提交部分）。 */
  readonly headCommit: string;
  /** 合同验收命令（并基线后逐条重跑）。 */
  readonly contractCommands: readonly string[];
  /** 类型耦合扫命令（门禁本来会追加的那条；不适用时为 null）。 */
  readonly sweepCommand: string | null;
  /** 执行环境（与门禁首跑同一份）。 */
  readonly env: Record<string, string>;
  readonly timeoutMs: number;
  readonly maxBuffer: number;
  readonly maxOutputChars: number;
  /** 命令执行器（注入交付门禁那一份）。 */
  readonly runCommand: BaseStaleCommandRunner;
  /** 日志口（旁路事实留痕；不记文件内容、不记环境变量值）。 */
  readonly logger?: (line: string) => void;
  /**
   * 复核落点候选（@since task_1797859118148_32）：[0] 缺省（os.tmpdir()），
   * 之后是配置的换盘持久盘路径。不传 ⇒ 缺省单落点，行为与历史版本一致。
   */
  readonly diskRoots?: readonly string[];
  /**
   * 磁盘预检与落点空间探测（注入面）：不传 ⇒ 生产实现（真跑 df）。
   * 预检判据本身在契约面的纯函数里，契约测试注入假读数钉住判定路径（不真塞盘）。
   */
  readonly statFreeKb?: (root: string) => Promise<number | null>;
  /**
   * `git worktree add` 的专用环境（@since task_1797859118148_32）：不传 ⇒ 继承进程环境。
   * why 只有这一条调用拿到专用 env：它是**唯一直接往复核落点写文件**的 git 调用
   *   （ENOSPC 的「写不进去」就发生在它身上）；契约测试经它注入 PATH 垫片伪造
   *   ENOSPC stderr —— 不依赖改进程 PATH（jest worker 的进程 env 改动不保证传导）。
   */
  readonly worktreeCommandEnv?: Readonly<Record<string, string>>;
  /**
   * 预置目录登记（@since task_1798177939438_15）：复核工作区并入集成分支后，把 merge
   * 带入的预置目录从索引与工作树剔除再跑验收命令——复核树要贴近**收割后**的真实 master
   * 形态（预置目录永不进 master）。缺省不传 ⇒ 复核树不剔除，行为与既有链路一致。
   */
  readonly presetPaths?: readonly string[];
  /**
   * **验收环境自持的准备器**（注入面 · @since task_1798239073346_14 · 单 A · mission_1798238390079_5）。
   *
   * what：复核工作区（临时 worktree）是**另一个现场** —— 它天生没有 dev 回退物化的
   *   World 面（`src/{world,hud}` 在 git 里已出树）⇒ 不补齐的话，复核会拿
   *   「环境不齐」当「仍红」⇒ 误判 `base_stale_excluded`（= 把环境缺口记成基线漂移）。
   *
   * why 注入而不是直接调：实现住在交付门禁本体（`task-delivery-node.ts`）——
   *   本文件若直接 import 它就成环（门禁本体 import 本文件）⇒ 用注入面把
   *   「同一把尺」这件事交给组合根接线，两处共用**同一个实现**。
   *
   * 不传 ⇒ 不补齐（既有行为逐字不变；契约测试不依赖它）。
   */
  readonly prepareEnvironment?: (
    cwd: string,
    env: Record<string, string>,
  ) => Promise<VerificationEnvironmentPreparation>;
}

interface GitResult {
  readonly status: number;
  readonly stdout: string;
  readonly stderr: string;
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function git(
  cwd: string,
  args: readonly string[],
  timeoutMs: number = GIT_TIMEOUT_MS,
  commandEnv?: Readonly<Record<string, string>>,
): Promise<GitResult> {
  return new Promise((resolve) => {
    execFile(
      'git',
      [...args],
      {
        cwd,
        timeout: timeoutMs,
        maxBuffer: GIT_MAX_BUFFER,
        windowsHide: true,
        encoding: 'utf8',
        ...(commandEnv ? { env: { ...commandEnv } } : {}),
      },
      (error, stdout, stderr) => {
        const code = (error as { code?: unknown } | null)?.code;
        resolve({
          status: error ? (typeof code === 'number' ? code : 1) : 0,
          stdout: stdout ?? '',
          stderr: stderr ?? '',
        });
      },
    );
  });
}

/** git 退出码判定（`merge-base --is-ancestor` 的正常非零不是错误）。 */
async function gitSucceeds(cwd: string, args: readonly string[]): Promise<boolean> {
  const result = await git(cwd, args);
  return result.status === 0;
}

/**
 * 单条文本命令的最低限度执行器（`df` 这类非 git 探测用；复用 git() 的超时/缓冲口径）。
 * cwd 探不到时退回进程 cwd —— df 的 cwd 不参与判定（`--` 后面的 root 才是）。
 */
async function execText(
  command: string,
  args: readonly string[],
  cwd: string,
  timeoutMs: number,
): Promise<GitResult> {
  return new Promise((resolve) => {
    execFile(
      command,
      [...args],
      {
        cwd: cwdOrProcessCwd(cwd),
        timeout: timeoutMs,
        maxBuffer: GIT_MAX_BUFFER,
        windowsHide: true,
        encoding: 'utf8',
      },
      (error, stdout, stderr) => {
        const code = (error as { code?: unknown } | null)?.code;
        resolve({
          status: error ? (typeof code === 'number' ? code : 1) : 0,
          stdout: stdout ?? '',
          stderr: stderr ?? '',
        });
      },
    );
  });
}

/** cwd 兜底：传空串时退回进程 cwd（execFile 不接受空串 cwd）。 */
function cwdOrProcessCwd(cwd: string): string {
  return cwd.length > 0 ? cwd : process.cwd();
}

/**
 * 集成分支头（master head）。
 *
 * 取法：两条候选引用都探；都在时取**就新**的那条（后代优先）——
 *   本地 master 常常比 origin/master 新（本地合并不 push ⇒ 追踪引用陈旧），
 *   只认 origin/master 会漏掉「修复就在本地 master 上」的漂移。
 *   两条互不为祖先时取 origin/master（已发布的血统为准，不猜）。
 */
async function resolveIntegrationHead(cwd: string): Promise<{ ref: string; head: string } | null> {
  const found: { ref: string; head: string }[] = [];
  for (const ref of INTEGRATION_REFS) {
    const result = await git(cwd, ['rev-parse', '--verify', '--end-of-options', `${ref}^{commit}`]);
    const head = result.status === 0 ? result.stdout.trim() : '';
    if (head.length > 0) found.push({ ref, head });
  }
  if (found.length === 0) return null;
  if (found.length === 1) return found[0]!;
  const [first, second] = found as [{ ref: string; head: string }, { ref: string; head: string }];
  if (first.head === second.head) return first;
  if (await gitSucceeds(cwd, ['merge-base', '--is-ancestor', first.head, second.head])) return second;
  if (await gitSucceeds(cwd, ['merge-base', '--is-ancestor', second.head, first.head])) return first;
  return first;
}

/** 漂移提交清单（基点..集成分支头，时间正序；超上限截断）。 */
async function collectDriftCommits(
  cwd: string,
  baseCommit: string,
  masterHead: string,
): Promise<{ commits: string[]; total: number; truncated: boolean }> {
  const result = await git(cwd, ['rev-list', '--reverse', `${baseCommit}..${masterHead}`]);
  const commits = result.status === 0
    ? result.stdout.split('\n').map((line) => line.trim()).filter((line) => line.length > 0)
    : [];
  const total = commits.length;
  const truncated = total > MAX_DRIFT_COMMITS;
  return { commits: truncated ? commits.slice(0, MAX_DRIFT_COMMITS) : commits, total, truncated };
}

/** 复核工作区的依赖供给：node_modules 软链 + @stratix 软链族 + .worktreeinclude 文件。 */
async function prepareMergedWorktree(
  sourceCwd: string,
  mergedDir: string,
  logger: (line: string) => void,
): Promise<void> {
  const modules = path.join(sourceCwd, 'node_modules');
  try {
    const real = await fs.realpath(modules);
    const target = path.join(mergedDir, 'node_modules');
    if (!(await fs.lstat(target).catch(() => null))) {
      await fs.symlink(real, target, 'dir');
    }
  } catch {
    logger('[task-delivery] 复核工作区没有可借用的 node_modules，按缺省依赖形态继续');
  }
  await ensureStratixLinkFamily({
    scopeDir: path.join(mergedDir, 'src', 'node_modules', '@stratix'),
    packagesRoot: mergedDir,
    logger,
    scopeLabel: '复核工作区',
    linkNoun: '软链',
    note: '复核工作区自有包',
  });
  // .worktreeinclude：交付工作区里已经搬过一次，这里按同一份清单再搬一次。
  const includeFile = path.join(sourceCwd, '.worktreeinclude');
  try {
    const text = await fs.readFile(includeFile, 'utf8');
    for (const line of text.split(/\r?\n/)) {
      const relative = line.trim();
      if (relative.length === 0 || relative.startsWith('#')) continue;
      const from = path.join(sourceCwd, relative);
      const to = path.join(mergedDir, relative);
      try {
        const stat = await fs.stat(from);
        if (!stat.isFile()) continue;
        await fs.mkdir(path.dirname(to), { recursive: true });
        await fs.copyFile(from, to);
      } catch {
        // 搬不动就跳过（该文件不是复现现场的必要条件时，缺了也不该把复核打死）。
      }
    }
  } catch {
    // 没有 .worktreeinclude ⇒ 无需搬。
  }
}

/**
 * 把交付工作区**未提交**的现场搬进复核工作区。
 *
 * why 必须搬：不搬就不是同一个现场 —— 复跑结论不可比（worker 常常把最后一版改动
 *   留在工作区里没提交；门禁首跑看到的就是那份现场）。
 *
 * 顺序有讲究：先搬 patch（此时复核工作区与交付工作区同处交付头 ⇒ patch 必然干净落下），
 *   再并基线（并基线若碰到这份未提交改动 ⇒ git 拒绝 ⇒ 判不了，不硬来）。
 */
async function carryUncommittedState(
  sourceCwd: string,
  mergedDir: string,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const patch = await git(sourceCwd, ['diff', 'HEAD', '--binary']);
  if (patch.status !== 0) return { ok: false, reason: '取交付工作区未提交差量失败' };
  if (patch.stdout.trim().length > 0) {
    const patchFile = path.join(mergedDir, '.stratix-base-stale.patch');
    await fs.writeFile(patchFile, patch.stdout, 'utf8');
    const applied = await git(mergedDir, ['apply', '--whitespace=nowarn', patchFile]);
    await fs.rm(patchFile, { force: true });
    if (applied.status !== 0) {
      return { ok: false, reason: '未提交改动搬不进复核工作区（现场不可复现）' };
    }
  }
  const untracked = await git(sourceCwd, ['ls-files', '--others', '--exclude-standard', '-z']);
  if (untracked.status !== 0) return { ok: false, reason: '取未跟踪文件清单失败' };
  const entries = untracked.stdout.split('\0').filter((item) => item.length > 0);
  if (entries.length > MAX_UNTRACKED_FILES) {
    return { ok: false, reason: `未跟踪文件过多（${entries.length} 个），现场不可复现` };
  }
  let totalBytes = 0;
  for (const relative of entries) {
    const from = path.join(sourceCwd, relative);
    const to = path.join(mergedDir, relative);
    let stat;
    try {
      stat = await fs.lstat(from);
    } catch {
      continue;
    }
    if (!stat.isFile()) continue;
    totalBytes += stat.size;
    if (totalBytes > MAX_UNTRACKED_BYTES) {
      return { ok: false, reason: '未跟踪文件总量过大，现场不可复现' };
    }
    try {
      await fs.mkdir(path.dirname(to), { recursive: true });
      await fs.copyFile(from, to);
    } catch {
      return { ok: false, reason: `未跟踪文件「${relative}」搬不进复核工作区` };
    }
  }
  return { ok: true };
}

/** 复核跑一条命令（偶发红口径：首跑红则同环境复跑一次，判定取第二次）。 */
async function runRecheckCommand(
  input: BaseStaleRecheckInput,
  kind: 'contract' | 'type-coupling-sweep',
  command: string,
  mergedDir: string,
): Promise<BaseStaleRecheckCommand> {
  const run = (): Promise<BaseStaleCommandOutcome> => input.runCommand(
    command,
    mergedDir,
    input.env,
    input.timeoutMs,
    input.maxBuffer,
    input.maxOutputChars,
  );
  const first = await run();
  if (first.exitCode === 0 && !first.timedOut) {
    return {
      kind,
      command,
      exitCode: first.exitCode,
      timedOut: first.timedOut,
      durationMs: first.durationMs,
      reran: false,
    };
  }
  const second = await run();
  return {
    kind,
    command,
    exitCode: second.exitCode,
    timedOut: second.timedOut,
    durationMs: second.durationMs,
    reran: true,
  };
}

/**
 * 「借依赖用的软链」清单（复核工作区里由 `prepareMergedWorktree` 铺出来的那两条）。
 *
 * what：`node_modules`（软链到源检出的依赖）与 `src/node_modules/@stratix/*`（包族软链）
 *   —— 它们只是**借依赖**，永远不是交付内容。
 * why 落证前要把它们挪走（而不是当排除路径规格传给 `git add`）：
 *   git 对「**显式路径规格命中被忽略项**」直接 fatal —— 退出码 1，stderr =
 *   `The following paths are ignored by one of your .gitignore files`。
 *   `node_modules` / `src/node_modules` 两条路径**确实存在**（软链 / 目录）**且**被忽略
 *   （仓根 `.gitignore` 的 `node_modules/` + 仓级 `.git/info/exclude` 的 `node_modules`）
 *   ⇒ 把它们当 `:(exclude)` 路径规格传进去 ⇒ `git add` 必 fatal ⇒ **复核现场永远落不成提交**
 *   ⇒ 复核恒判不了（`base_stale_unavailable`）⇒ 救援路径恒不生效 ⇒ 健康交付被误判死。
 *
 * 真机实证（task_1798359827164_21 · 2026-12-27 17:21）：复核现场以
 * 「复核现场落不成提交（git add 失败）」判不了 ⇒ 交付被判 `verification_failed` ⇒
 * 编组任务连坐 cancelled —— 而交付本身完整无误（父会话手动重放合同命令即通过）。
 */
const BORROWED_LINK_PATHS: readonly string[] = ['node_modules', 'src/node_modules'];

/** 被挪走的软链（挪走位置在**临时根**下 —— 在复核工作区之外 ⇒ 不会被 `git add` 收进去）。 */
interface DetachedBorrowedLink {
  /** 复核工作区内的相对路径。 */
  readonly relative: string;
  /** 临时根下的暂存位置。 */
  readonly stash: string;
  /** 挪回时用的工作区绝对路径。 */
  readonly original: string;
}

/**
 * 把借依赖用的软链挪出复核工作区（落证前）。
 *
 * why 挪而不是「当排除路径规格」：见 {@link BORROWED_LINK_PATHS} 的注释 ——
 *   排除路径规格命中被忽略的现存路径 ⇒ `git add` 直接 fatal ⇒ 复核现场永远落不成提交。
 * why 挪到**临时根**（工作区之外）：挪进工作区会被 `git add -A` 当成交付内容收进证据提交。
 * 挪不动（rename 失败）就留在原处 ⇒ 后续 `git add` 仍可能 fatal ⇒ 走既有的落证失败诊断口径
 *   （不静默、不假装成功）。
 */
async function detachBorrowedLinks(mergedDir: string): Promise<readonly DetachedBorrowedLink[]> {
  const stashRoot = path.dirname(mergedDir);
  const detached: DetachedBorrowedLink[] = [];
  for (const relative of BORROWED_LINK_PATHS) {
    const original = path.join(mergedDir, relative);
    const stat = await fs.lstat(original).catch(() => null);
    if (!stat) continue;
    const stash = path.join(stashRoot, `borrowed-${relative.replace(/\//g, '-')}`);
    try {
      await fs.rename(original, stash);
      detached.push({ relative, stash, original });
    } catch {
      // 挪不动就留在原处（下面的 git add 会照旧失败并留下诊断证据）。
    }
  }
  return detached;
}

/** 把挪走的软链原样挪回（复跑命令要靠它们借依赖）。挪不回就如实跳过（临时工作区，用完即删）。 */
async function restoreBorrowedLinks(detached: readonly DetachedBorrowedLink[]): Promise<void> {
  for (const item of detached) {
    await fs.rename(item.stash, item.original).catch(() => undefined);
  }
}

/**
 * 复核现场的 git 落点（@since task_1798278306812_102）。
 *
 * what：复核跑命令时**工作区里是什么**，要能落成一个 git 对象 —— 否则审计里那串
 *   「mergedHead」指的是并基线提交的树，而复跑实际跑的是「并基线 + 搬过来的未提交现场」，
 *   两棵树不是一回事（事故 task_1798265281839_67：交付未提交 ⇒ 并基线提交的树就是
 *   master 的树 ⇒ 记它等于什么都没记）。所以：现场脏 ⇒ 落一个**证据提交**，
 *   它的树 = 复跑命令实际跑的那棵树；现场本来就干净 ⇒ 现场就是并基线提交本身。
 */
interface SceneCapture {
  readonly ok: true;
  /** 现场是否落过提交（false ⇒ 现场本来就干净，复跑现场 = 并基线提交）。 */
  readonly committed: boolean;
  /** 复核现场的头。 */
  readonly head: string;
  /** 复核现场的树哈希（= 复跑命令实际跑的那棵树）。 */
  readonly tree: string;
}

interface SceneCaptureFailure {
  readonly ok: false;
  readonly reason: string;
}

/**
 * git 落证失败的诊断收集（可诊断 · @since task_1798355116812_6 · 实证 task_1798348111844_15）。
 *
 * what：git add / git commit 失败时，把**失败命令 + stderr 原文 + 退出码**带回来；
 *   失败当场**已排进索引区的路径清单**（`git diff --cached --name-only` 当场读）由
 *   `buildSceneCaptureFailure` 收进审计 —— add 失败经常是「一部分排进去了、一部分排不进去」
 *   ⇒ 清单本身就是诊断（排进去的有哪些，排不进去的从 stderr 的 fatal 行里找）。
 * why 索引清单**当场读**：commit 失败后索引区还在（证据提交没落成 ⇒ 没人动过它）；
 *   读清单这一步自己失败时也如实留痕（`stagedPathsError`），不猜。
 */
interface SceneCaptureDiagnostics {
  /** 失败的 git 子命令（人话重建，不含 `-c` 身份参数）。 */
  readonly command: string;
  /** git stderr 原文（空串 = git 没吐 stderr）。 */
  readonly stderr: string;
  /** git 退出码。 */
  readonly exitCode: number;
}

/** 索引区已排进路径清单（读不出 ⇒ `error` 带原因，不猜）。 */
async function collectStagedPaths(
  mergedDir: string,
): Promise<{ paths: readonly string[]; error?: string }> {
  const staged = await git(mergedDir, ['diff', '--cached', '--name-only', '-z']);
  if (staged.status !== 0) {
    return { paths: [], error: `读索引区失败：${staged.stderr.trim() || `exit=${staged.status}`}` };
  }
  const paths = staged.stdout.split('\0').filter((entry) => entry.length > 0).sort();
  return { paths };
}

/**
 * 落证失败 → reason 人话（带 stderr 首行与失败命令 —— 第一眼可诊断）。
 * why 只取首行：reason 是给人看的一句话，stderr 原文完整落在 `sceneCaptureFailure` 里。
 */
function describeSceneCaptureFailure(diagnostics: SceneCaptureDiagnostics): string {
  const firstStderrLine = diagnostics.stderr.split('\n').map((line) => line.trim())
    .find((line) => line.length > 0) ?? '';
  return `复核现场落不成提交（git ${diagnostics.command} 失败，exit=${diagnostics.exitCode}`
    + `${firstStderrLine.length > 0 ? `：${firstStderrLine}` : ''}）`;
}

/** 失败诊断 + 当场索引清单 → 审计的 `sceneCaptureFailure` 键。 */
async function buildSceneCaptureFailure(
  mergedDir: string,
  diagnostics: SceneCaptureDiagnostics,
): Promise<NonNullable<BaseStaleEvidence['sceneCaptureFailure']>> {
  const staged = await collectStagedPaths(mergedDir);
  return {
    command: diagnostics.command,
    stderr: diagnostics.stderr,
    exitCode: diagnostics.exitCode,
    stagedPaths: staged.paths,
    ...(staged.error !== undefined ? { stagedPathsError: staged.error } : {}),
  };
}

async function captureScene(
  mergedDir: string,
  mergedHead: string,
  mergedTree: string,
): Promise<SceneCapture | (SceneCaptureFailure & { diagnostics: SceneCaptureDiagnostics })> {
  const status = await git(mergedDir, ['status', '--porcelain']);
  if (status.status !== 0) {
    return {
      ok: false,
      reason: '复核现场状态读不出',
      diagnostics: { command: 'status --porcelain', stderr: status.stderr, exitCode: status.status },
    };
  }
  if (status.stdout.trim().length === 0) {
    return { ok: true, committed: false, head: mergedHead, tree: mergedTree };
  }
  // why 显式排掉 node_modules：复核工作区里的 node_modules 是**软链**（借依赖用），
  //   而 .gitignore 的 `node_modules/` 只匹配目录 ⇒ 软链不在忽略范围 ⇒ 不排就会把这条
  //   软链当成交付内容落进证据提交（噪声，且指向本机绝对路径）。
  //
  // why 落证前先把这两条软链**挪走**（@since task_1798364379952_39 · 事故 task_1798359827164_21）：
  //   把「被忽略的现存路径」当 `:(exclude)` 路径规格传给 `git add` ⇒ git 判
  //   「显式路径规格命中被忽略项」⇒ **直接 fatal**（退出码 1，stderr =
  //   "The following paths are ignored by one of your .gitignore files"）
  //   ⇒ 复核现场永远落不成提交 ⇒ 复核恒判不了（base_stale_unavailable）
  //   ⇒ 救援路径恒不生效 ⇒ 健康交付被误判死（真机 task_1798359827164_21 的死因）。
  //   挪走 ⇒ 排除路径规格不命中任何现存路径 ⇒ `git add` 正常退出（证据提交不含软链）。
  const detachedLinks = await detachBorrowedLinks(mergedDir);
  let added: GitResult;
  try {
    added = await git(
      mergedDir,
      [...EVIDENCE_GIT_ARGS, 'add', '-A', '--', '.', ':(exclude)node_modules', ':(exclude)src/node_modules'],
    );
  } finally {
    await restoreBorrowedLinks(detachedLinks);
  }
  if (added.status !== 0) {
    const diagnostics: SceneCaptureDiagnostics = {
      command: 'add',
      stderr: added.stderr,
      exitCode: added.status,
    };
    return { ok: false, reason: describeSceneCaptureFailure(diagnostics), diagnostics };
  }
  // --no-verify：证据提交不该被仓里的 pre-commit 钩子拦住（复核不是被审对象）。
  const committed = await git(
    mergedDir,
    [...EVIDENCE_GIT_ARGS, 'commit', '--no-verify', '-m', 'base-stale recheck scene'],
  );
  if (committed.status !== 0) {
    const diagnostics: SceneCaptureDiagnostics = {
      command: 'commit',
      stderr: committed.stderr,
      exitCode: committed.status,
    };
    return { ok: false, reason: describeSceneCaptureFailure(diagnostics), diagnostics };
  }
  const head = (await git(mergedDir, ['rev-parse', 'HEAD'])).stdout.trim();
  const tree = (await git(mergedDir, ['rev-parse', 'HEAD^{tree}'])).stdout.trim();
  if (head.length === 0 || tree.length === 0) {
    return {
      ok: false,
      reason: '复核现场提交读不出头/树',
      diagnostics: { command: 'rev-parse', stderr: '', exitCode: 1 },
    };
  }
  return { ok: true, committed: true, head, tree };
}

/**
 * 并基线的 git 证据（@since task_1798278306812_102）。
 *
 * what：并基线之后，把「合并提交 / 树哈希 / 父提交 / 两侧血统 / 证据引用」一起收进证据里；
 *   并落一条**留在仓里**的证据引用（`refs/stratix/base-stale-recheck/<sha>`）——
 *   临时 worktree 用完即删，没有这条引用，复核现场过两天就被 gc 掉、追不回来。
 *
 * 返回两个闸（why 分开：两种「不成立」的后果不一样）：
 *   - `mergeFaithful` = 合并**真的把两边合到一起了**（并基线提交/树哈希读得出、两侧血统都在
 *     复核现场里）。不成立 ⇒ 复跑跑的不是「本单交付 + 集成分支」那个现场 ⇒ 复跑结论一律不算
 *     （连绿也不算数：绿只说明那棵树绿，不能替这一单开脱）⇒ 判不了。
 *   - `durable` = 证据**留在仓里可追**（证据引用落成了）。不成立时「已排除」这句**指责**
 *     （= 基线没问题、是这一单做砸了）就没有可复核的凭据 ⇒ 不许落 excluded；
 *     但「复跑通过 ⇒ 不判 failed」这句**救回**不因留痕手段失效而被卡住（不误杀健康交付）。
 */
async function captureMergeEvidence(
  mergedDir: string,
  deliveryHead: string,
  integrationHead: string,
  mergedHead: string,
  mergedTree: string,
  mergedParents: readonly string[],
  scene: SceneCapture,
): Promise<{
  evidence: BaseStaleMergeEvidence;
  mergeFaithful: boolean;
  durable: boolean;
  reason?: string;
}> {
  const deliveryHeadIncluded = await gitSucceeds(
    mergedDir, ['merge-base', '--is-ancestor', deliveryHead, scene.head],
  );
  const integrationHeadIncluded = await gitSucceeds(
    mergedDir, ['merge-base', '--is-ancestor', integrationHead, scene.head],
  );
  const evidenceRef = `${BASE_STALE_EVIDENCE_REF_PREFIX}/${scene.head.slice(0, 12)}`;
  const updated = await git(mergedDir, ['update-ref', evidenceRef, scene.head]);
  const evidenceCommit = updated.status === 0 ? scene.head : null;
  const evidence: BaseStaleMergeEvidence = {
    mergedHead,
    mergedTree,
    mergedParents,
    sceneHead: scene.committed ? scene.head : null,
    sceneTree: scene.tree,
    deliveryHeadIncluded,
    integrationHeadIncluded,
    evidenceRef: evidenceCommit ? evidenceRef : null,
    evidenceCommit,
  };
  const gaps: string[] = [];
  if (mergedHead.length === 0 || mergedTree.length === 0) gaps.push('并基线提交或树哈希读不出');
  if (!deliveryHeadIncluded) gaps.push('交付头不在复核现场的血统里');
  if (!integrationHeadIncluded) gaps.push('集成分支头不在复核现场的血统里');
  const mergeFaithful = gaps.length === 0;
  const durable = evidenceCommit !== null;
  return {
    evidence,
    mergeFaithful,
    durable,
    ...(mergeFaithful ? {} : { reason: gaps.join('；') }),
  };
}

/**
 * 复核结论 → 终局处置（处置明确不静默 · @since task_1798355116812_6）。
 *
 * 二选一的**理由写在常量注释里**（`BASE_STALE_DISPOSITION_*`），这里只做映射：
 *   - resolved / excluded ⇒ `rebase_and_rerun`：复核现场本来就是「交付 + 当前集成分支头」
 *     的真合并树，验收命令已在新基线上真跑过 ——「按合同重基准重跑验收」的实质已落地；
 *   - unavailable / disk_short ⇒ `mark_for_parent_review`：复核现场自己落不成提交 /
 *     建不出来 ⇒ 同形态现场上按合同重跑验收同样跑不了；复核本体只读重跑（不重写登记
 *     基点、不动 worker 工作树）⇒ 自动重基准不可达也不该做 ⇒ 终态标记 + 审计留痕
 *     交父会话裁决（保留 worker 成果，不丢工作树）。
 */
function dispositionFor(code: string): BaseStaleDisposition {
  return code === BASE_STALE_RESOLVED_CODE || code === BASE_STALE_EXCLUDED_CODE
    ? BASE_STALE_DISPOSITION_REBASE_AND_RERUN
    : BASE_STALE_DISPOSITION_MARK_FOR_PARENT_REVIEW;
}

/**
 * 基线漂移复核的入口。
 *
 * 返回 null = **不适用**（没有漂移 / 判不了集成分支头 / 基点不在集成分支血统上）
 *   —— 调用方据此维持原判定，审计里**不写** `baseStale` 键（形状不变纪律：空则不写）。
 * 返回证据 = 复核确实发生过（resolved / excluded / unavailable 三种结论）。
 */
export async function resolveBaseStaleEvidence(
  input: BaseStaleRecheckInput,
): Promise<BaseStaleEvidence | null> {
  const logger = input.logger ?? ((): void => undefined);
  if (input.baseCommit.length === 0 || input.headCommit.length === 0) return null;

  const integration = await resolveIntegrationHead(input.cwd);
  if (!integration) {
    logger('[task-delivery] 集成分支头判不了（origin/master 与 master 都解析不到），不做基线漂移复核');
    return null;
  }
  if (integration.head === input.baseCommit) return null;
  // 基点必须在集成分支血统上：否则不是「过期基线」形态（master 被强推 / 基点被 rebase 掉）。
  if (!(await gitSucceeds(input.cwd, ['merge-base', '--is-ancestor', input.baseCommit, integration.head]))) {
    logger('[task-delivery] 登记基点不在集成分支血统上，不做基线漂移复核');
    return null;
  }

  const drift = await collectDriftCommits(input.cwd, input.baseCommit, integration.head);
  const base = {
    code: BASE_STALE_UNAVAILABLE_CODE,
    // 处置明确不静默（@since task_1798355116812_6）：缺省出口 = 终态标记交父会话裁决
    //   （理由见 dispositionFor / 处置常量注释）；resolved / excluded 出口按其覆盖。
    disposition: BASE_STALE_DISPOSITION_MARK_FOR_PARENT_REVIEW,
    baseCommit: input.baseCommit,
    masterRef: integration.ref,
    masterHead: integration.head,
    driftedCommits: drift.commits,
    driftedCommitCount: drift.total,
    driftedCommitsTruncated: drift.truncated,
    mergedHead: null,
    recheck: [] as readonly BaseStaleRecheckCommand[],
  } as const;

  const commands: { kind: 'contract' | 'type-coupling-sweep'; command: string }[] = [
    ...input.contractCommands.map((command) => ({ kind: 'contract' as const, command })),
    ...(input.sweepCommand ? [{ kind: 'type-coupling-sweep' as const, command: input.sweepCommand }] : []),
  ];
  if (commands.length === 0) return null;

  // 磁盘预检（只补输入端健壮性，不改判定语义）：建 worktree **之前**判「落点装不装得下」。
  //   装不下 ⇒ 换配置的持久盘落点；所有落点都装不下 ⇒ 明确拒绝（disk_short，附清理线索）；
  //   探不出读数 ⇒ 维持历史行为（照旧建，失败由 worktree add 的 stderr 归类兜住）。
  const roots: string[] = input.diskRoots?.length
    ? [...input.diskRoots]
    : [os.tmpdir()];
  if (BASE_STALE_FALLBACK_ROOT.length > 0 && !roots.includes(BASE_STALE_FALLBACK_ROOT)) {
    roots.push(BASE_STALE_FALLBACK_ROOT);
  }
  const requiredKb = await estimateRepoKb(input.cwd);
  const decision = await decideDiskPrecheck({
    requiredKb: requiredKb ?? 0,
    roots,
    statFreeKb: input.statFreeKb ?? statFreeKb,
  });
  if (decision.verdict === 'reject') {
    const line = describeDiskShort('ENOSPC', decision) ?? '复核落点空间不足';
    logger(`[task-delivery] ${line}`);
    return { ...base, code: BASE_STALE_DISK_SHORT_CODE, reason: line };
  }

  const temporaryRoot = await fs.mkdtemp(path.join(decision.root, 'stratix-base-stale-'));
  const mergedDir = path.join(temporaryRoot, 'merged');
  let worktreeAdded = false;
  try {
    const added = await git(
      input.cwd,
      ['worktree', 'add', '--detach', '--', mergedDir, input.headCommit],
      GIT_TIMEOUT_MS,
      input.worktreeCommandEnv,
    );
    if (added.status !== 0) {
      // 失败归类（只加人话，不改结论）：stderr 命中磁盘满词表 ⇒ 写「哪里满、差多少、建议清什么」；
      //   未命中 ⇒ 维持裸 git 报错串（不把别的失败误标成磁盘满）。
      const stderr = describe(added.stderr).trim();
      // 走到这里 decision 必非 reject（reject 已提前返回）⇒ 读数取当前落点那份。
      const reading = {
        requiredKb: requiredKb ?? 0,
        candidates: [{ root: decision.root, availableKb: decision.availableKb }],
      };
      const diskReason = describeDiskShort(stderr, reading);
      return {
        ...base,
        ...(diskReason ? { code: BASE_STALE_DISK_SHORT_CODE } : {}),
        reason: diskReason ?? `建不出复核工作区：${stderr || 'git worktree add 失败'}`,
      };
    }
    worktreeAdded = true;
    await prepareMergedWorktree(input.cwd, mergedDir, logger);

    const carried = await carryUncommittedState(input.cwd, mergedDir);
    if (!carried.ok) return { ...base, reason: carried.reason };

    // --no-ff：并基线必落**真合并提交**（父提交 = 交付头 + 集成分支头）⇒
    //   「并集成分支」这件事在 git 里看得见，审计上分得清「并过」与「没并过」。
    //   （快进合并的 mergedHead 与 masterHead 同 sha ⇒ 分不清 —— 事故 task_1798265281839_67。）
    const merged = await git(
      mergedDir,
      [...EVIDENCE_GIT_ARGS, 'merge', '--no-ff', '--no-edit', integration.head],
      MERGE_TIMEOUT_MS,
    );
    if (merged.status !== 0) {
      await git(mergedDir, ['merge', '--abort']);
      return { ...base, reason: '并基线合不上（master 与本单改动冲突），复核判不了' };
    }
    // 预置目录排除（@since task_1798177939438_15）：worktree 起点是交付头，并上集成分支后
    // `diff --name-only <交付头>` 就是 merge 卷入的全部内容 —— 命中 presetPaths 的条目
    // 从索引与工作树剔除，让复核跑在「收割后 master」的真实形态上（预置目录永不进 master）。
    // 排除失败按「复核判不了」处理（与合不上同一结论档），不下新结论、不改词表。
    const presetPaths = input.presetPaths;
    if (presetPaths && presetPaths.length > 0) {
      const mergeDiff = (await git(
        mergedDir, ['diff', '--name-only', '-z', input.headCommit], MERGE_TIMEOUT_MS
      )).stdout.split('\0').filter((entry) => entry.length > 0);
      const scan = excludePresetPaths(mergeDiff, presetPaths);
      for (const excludedPath of scan.excluded) {
        const removed = await git(mergedDir, ['rm', '-rf', '--', excludedPath], MERGE_TIMEOUT_MS);
        if (removed.status !== 0) {
          return { ...base, reason: `复核区剔除预置目录失败（${excludedPath}），复核判不了` };
        }
      }
      if (scan.excluded.length > 0) {
        logger(`[task-delivery] 复核区剔除预置路径（收割后 master 不含预置目录）: ${scan.excluded.join(', ')}`);
      }
    }
    const mergedHead = (await git(mergedDir, ['rev-parse', 'HEAD'])).stdout.trim();
    const mergedTree = (await git(mergedDir, ['rev-parse', 'HEAD^{tree}'])).stdout.trim();
    const parentLine = (await git(mergedDir, ['rev-list', '--parents', '-n', '1', 'HEAD'])).stdout.trim();
    const mergedParents = parentLine.split(/\s+/).filter((part) => part.length > 0).slice(1);

    // ── 并基线的 git 证据（@since task_1798278306812_102 · 事故 task_1798265281839_67）────
    //   复核工作区用完即删 ⇒ 证据必须**留在仓里**（证据提交 + 证据引用），否则审计上只剩
    //   一串读不回去的 sha，「基线漂移已排除」就成了空口断言。
    //   合并不忠实（两侧没真合到一起）⇒ 复跑结论一律不算 ⇒ 判不了（连绿也不救）。
    const scene = await captureScene(mergedDir, mergedHead, mergedTree);
    if (!scene.ok) {
      const sceneCaptureFailure = await buildSceneCaptureFailure(mergedDir, scene.diagnostics);
      return {
        ...base,
        mergedHead,
        // 合并确实发生过 ⇒ 留痕（复核现场没落成提交 ⇒ scene 两侧字段为空）。
        merge: {
          mergedHead,
          mergedTree,
          mergedParents,
          sceneHead: null,
          sceneTree: null,
          deliveryHeadIncluded: false,
          integrationHeadIncluded: false,
          evidenceRef: null,
          evidenceCommit: null,
        },
        sceneCaptureFailure,
        reason: `并基线的 git 证据不成立：${scene.reason}，复核判不了`,
      };
    }
    const captured = await captureMergeEvidence(
      mergedDir,
      input.headCommit,
      integration.head,
      mergedHead,
      mergedTree,
      mergedParents,
      scene,
    );
    // ── 场景完整性闸（@since task_1798364379952_39 · 事故 task_1798359827164_21）──────
    //   复核现场必须**包含交付**（deliveryHeadIncluded=true）才允许跑合同验收命令：
    //   现场不含交付 ⇒ 复跑判红绿判的是**场景态差集**（别人的提交），不是本单交付
    //   ⇒ 红绿都不算数（当「判不了」处理，绝不据此判死或放行）。
    //   场景构建失败（git add / git commit 失败 / 交付应用失败）⇒ 一条合同命令都不跑，
    //   直接落 base_stale_unavailable 并留痕（诊断复用 m1 的 sceneCaptureFailure 字段）。
    if (!captured.evidence.deliveryHeadIncluded) {
      return {
        ...base,
        mergedHead,
        merge: captured.evidence,
        reason: '复核现场不含本单交付（deliveryHeadIncluded=false）：复跑判的是场景态差集、不是交付差集 ⇒ 一条合同命令都不跑，复核判不了',
      };
    }
    if (!captured.mergeFaithful) {
      return {
        ...base,
        mergedHead,
        merge: captured.evidence,
        reason: `并基线的 git 证据不成立（${captured.reason}），复核判不了（基线相关死因保持）`,
      };
    }

    // ── 验收环境自持（单 A · @since task_1798239073346_14）──────────────────────────
    //   复核工作区是**另一个现场**：dev 回退物化的 World 面（src/{world,hud}）在 git 里已出树
    //   ⇒ 临时 worktree 天生没有 ⇒ 不补齐就拿「环境不齐」当「仍红」⇒ 误判 base_stale_excluded。
    //   补不齐 ⇒ 落**判不了**（base_stale_unavailable），不下「仍红」的结论。
    if (input.prepareEnvironment) {
      const preparation = await input.prepareEnvironment(mergedDir, input.env);
      if (preparation.status === 'unavailable') {
        return {
          ...base,
          reason: `复核工作区的验收环境补不齐：${preparation.reason ?? '验收环境不可用'}`,
        };
      }
    }

    const recheck: BaseStaleRecheckCommand[] = [];
    for (const entry of commands) {
      recheck.push(await runRecheckCommand(input, entry.kind, entry.command, mergedDir));
    }
    const failed = recheck.filter((record) => record.exitCode !== 0 || record.timedOut);
    if (failed.length === 0) {
      // 复跑通过 ⇒ 不判 failed（救回健康交付）。这一句**不因留痕手段失效而被卡住**：
      //   复跑本身跑在忠实合并后的现场上，绿就绿 ⇒ 不误杀。
      return {
        ...base,
        code: BASE_STALE_RESOLVED_CODE,
        disposition: BASE_STALE_DISPOSITION_REBASE_AND_RERUN,
        mergedHead,
        merge: captured.evidence,
        recheck,
      };
    }
    // 「基线漂移已排除」= **指责**（基线没问题、是这一单做砸了）⇒ 必须有可复核的 git 证据。
    //   证据留不进仓库 ⇒ 这句断言不可证 ⇒ 不落 excluded，死因保持基线相关分类（判不了）。
    if (!captured.durable) {
      return {
        ...base,
        mergedHead,
        merge: captured.evidence,
        recheck,
        reason: '并基线复跑仍红，但并基线的 git 证据留不进仓库（证据引用落不下）⇒ 复核判不了（基线相关死因保持）',
      };
    }
    return {
      ...base,
      code: BASE_STALE_EXCLUDED_CODE,
      disposition: BASE_STALE_DISPOSITION_REBASE_AND_RERUN,
      mergedHead,
      merge: captured.evidence,
      recheck,
      reason: `并基线复跑仍红（${failed.map((record) => record.command).join('；')}）`,
    };
  } catch (error) {
    return { ...base, reason: `复核抛错：${describe(error)}` };
  } finally {
    try {
      if (worktreeAdded) await git(input.cwd, ['worktree', 'remove', '--force', mergedDir]);
    } finally {
      await fsRm(temporaryRoot, { recursive: true, force: true }).catch(() => undefined);
    }
  }
}

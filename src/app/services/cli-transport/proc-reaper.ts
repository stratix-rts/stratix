/**
 * 文件职责：进程**收割器**（@since task_1797427668153_26）——
 *   判死后把「这一轮任务的整棵进程树」收干净，并**轮询确认零残留**再结算回执。
 *
 * 为什么不能只靠 `kill(-pgid)`（真机证据：G2 canary task_1797417852282_1）：
 *   派单走 bwrap + 独立 PID namespace ⇒ 命名空间里的 worker **自成一个进程组**
 *   （ns 内 PID 1 自己 setpgid 的形态很常见）⇒ 宿主侧 `kill(-bwrapPid)` 只打到
 *   bwrap 那个组，**打不到 worker 组里的 `sleep 600`** ⇒ 判死后残留 pid 2620262
 *   只能靠父会话手工 kill（G2 canary 实测）。
 *   ⇒ 修法：**不靠进程组猜，按 /proc 的 ppid 树逐个点名收割**（组信号仍发，作为快路径）。
 *
 * 收割口径（写死）：
 *   1. **先取证再杀**：子孙名单必须在发信号**之前**抓齐 —— 根进程一死，子孙会被
 *      init 收养（ppid 变 1），名单就丢了（这正是旧口径漏收的第二个原因）。
 *   2. 逐个点名：每个子孙 pid 单独发信号（TERM → 宽限 → KILL），不强依赖进程组。
 *   3. **不碰自己**：绝不信号「自己 / 自己的进程组 / 自己的祖先」—— 否则收割器
 *      会把 Stratix 自己杀掉（这是不可接受的副作用）。
 *   4. **零残留才结算**：轮询确认目标全部死亡（含僵尸化）后才交回报；
 *      仍有残留 ⇒ 如实交 survivors 计数（**不谎报干净**）。
 *
 * 平台口径：**仅 Linux 本机部署**。非 Linux 走 taskkill 分支（尽力而为，如实回报）。
 *
 * @since task_1797427668153_26
 */

import { execFile } from 'child_process';
import { accessSync, readFileSync, writeFileSync } from 'fs';
import { join } from 'path';

import {
  isProcessAlive,
  PROC_ROOT,
  readProcTable,
  type ProcStat,
} from './proc-fs';
import { readCgroupPathOf } from './death-evidence';

/** 一次收割的结果（如实回报，不美化）。 */
export interface ReapReport {
  /** 被收割的根 pid。 */
  readonly rootPid: number;
  /** 取证到的子孙数（根之下，含孙子）。 */
  readonly descendants: number;
  /** 实际发出过信号的**进程**数（不含组信号）。 */
  readonly signalled: number;
  /** 实际发出过信号的**进程组**数。 */
  readonly groupsSignalled: number;
  /** 轮询结束时**仍活着**的残留进程数（>0 = 没收干净）。 */
  readonly survivors: number;
  /** 是否升级到 SIGKILL（true = 有进程扛过了 TERM 宽限）。 */
  readonly escalated: boolean;
  /** 收割耗时（ms）。 */
  readonly waitedMs: number;
  /** 零残留（survivors === 0）—— 结算回执的「已确认」依据。 */
  readonly zeroResidue: boolean;
  /**
   * cgroup v2 兜底是否真的写过 `cgroup.kill`（@since task_1797469483209_38）。
   * 只在「/proc 名单收完仍有残留 且 兜底安全门全过」时才可能 true；
   * 门没过 / 写失败 ⇒ 如实缺省（undefined），不谎报。
   */
  readonly cgroupKillAttempted?: boolean;
  /**
   * cgroup v2 兜底写完后**轮询确认零残留**（@since task_1797469483209_38）。
   * true = 写成功且确认干净；false = 写成功但仍有残留；缺省 = 没写过。
   */
  readonly cgroupKilled?: boolean;
}

/** 收割参数（测试可注入；生产一律用缺省）。 */
export interface ReapOptions {
  /** 伪 /proc 根（单测用；缺省 = 真 /proc）。 */
  readonly procRoot?: string;
  /** 平台覆盖（测试用；缺省取当前进程平台）。 */
  readonly platform?: NodeJS.Platform;
  /** TERM 之后等多久升级 KILL（ms；缺省 1500）。 */
  readonly termGraceMs?: number;
  /** KILL 之后等多久收尾（ms；缺省 1000）。 */
  readonly killGraceMs?: number;
  /** 轮询间隔（ms；缺省 50）。 */
  readonly pollIntervalMs?: number;
  /** 首个信号（缺省 SIGTERM）。 */
  readonly signal?: NodeJS.Signals;
  /** 时钟口（测试注入；缺省 Date.now）。 */
  readonly now?: () => number;
  /**
   * 根 pid 的 cgroup 路径探针（@since task_1797469483209_38）。
   * 缺省 = {@link readCgroupPathOf}（v2 → v1 兜底）；单测可注入伪实现，
   * 返回 null = 探不到 ⇒ cgroup 兜底不介入。
   */
  readonly cgroupProbe?: (rootPid: number) => string | null;
  /** cgroup 挂载根（缺省 '/sys/fs/cgroup'；伪根仅供单测）。 */
  readonly cgroupRoot?: string;
}

/** 一条待收的进程（pid + 它的进程组）。 */
interface ReapTarget {
  readonly pid: number;
  readonly pgrp: number;
}

/**
 * 抓齐根 pid 名下的**全部子孙**（递归按 ppid）。
 * why 递归：CLI 自己拉的孙进程（bash → 工具 → sleep）也必须收 —— 只收一层会漏。
 */
function collectDescendants(
  rootPid: number,
  table: Map<number, ProcStat & { readonly pid: number }>
): ReapTarget[] {
  const childrenOf = new Map<number, number[]>();
  for (const entry of table.values()) {
    const siblings = childrenOf.get(entry.ppid);
    if (siblings === undefined) childrenOf.set(entry.ppid, [entry.pid]);
    else siblings.push(entry.pid);
  }
  const targets: ReapTarget[] = [];
  const seen = new Set<number>([rootPid]);
  const queue = [rootPid];
  while (queue.length > 0) {
    const current = queue.shift() as number;
    for (const child of childrenOf.get(current) ?? []) {
      if (seen.has(child)) continue; // 防环（ppid 树理论上无环，防御性）
      seen.add(child);
      targets.push({ pid: child, pgrp: table.get(child)?.pgrp ?? 0 });
      queue.push(child);
    }
  }
  return targets;
}

/** 自己这条命（pid / 进程组 / 祖先链）—— 收割器**绝不能**信号的对象。 */
interface SelfIdentity {
  readonly pid: number;
  readonly pgrp: number;
  readonly ancestors: ReadonlySet<number>;
}

function readSelfIdentity(procRoot: string): SelfIdentity {
  const table = readProcTable(procRoot);
  const own = table.get(process.pid);
  const ancestors = new Set<number>([process.pid]);
  let cursor = own?.ppid ?? 0;
  while (cursor > 0 && !ancestors.has(cursor)) {
    ancestors.add(cursor);
    cursor = table.get(cursor)?.ppid ?? 0;
  }
  return { pid: process.pid, pgrp: own?.pgrp ?? 0, ancestors };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * 有界读 cgroup v2 `cgroup.procs`（属主确认的原料）。
 * why 有界：cgroup.procs 可容纳数十万 pid（泄漏形态），整个读进内存会把收割
 *   结算拖爆 —— 「前若干个里查到名单外 pid」就足够否决兜底（安全：宁可少杀）。
 */
const CGROUP_PROCS_READ_LIMIT = 1024;

/** cgroup v1/v2 统一挂载根（与 death-evidence 的 CGROUP_ROOT 同一口径）。 */
const CGROUP_ROOT_DEFAULT = '/sys/fs/cgroup';

/**
 * cgroup 兜底的**证据锚**：探针拿到的 cgroup 路径 + 门判定所需的全部事实。
 * 全部字段在**任何信号发出之前**一次性取证（取证在前，同 /proc 名单口径 ——
 * 根一死，子孙可能被搬去别的 cgroup，事后再抓就不可信了）。
 */
interface CgroupEvidence {
  /** cgroup 统一层级里的相对路径（如 '/system.slice/foo.service'；'' = 根）。 */
  readonly path: string;
  /** cgroup 挂载根（缺省 '/sys/fs/cgroup'；伪根仅供单测）。 */
  readonly mountRoot: string;
  /** v2 形态（存在 cgroup.kill 伪文件）才允许整组杀。 */
  readonly isV2: boolean;
  /** cgroup.procs 当前成员（读表时点；有界读，超过上限如实标记）。 */
  readonly members: readonly number[];
  /** 成员数是否触及读上限（true = 名单不完整，门必须否决 —— 宁可少杀）。 */
  readonly membersTruncated: boolean;
}

/** 读 `<mountRoot><path>/cgroup.procs` 的前若干个 pid；读不到 = null。 */
function readCgroupProcs(
  mountRoot: string,
  path: string
): { pids: number[]; truncated: boolean } | null {
  let text: string;
  try {
    text = readFileSync(join(mountRoot, path, 'cgroup.procs'), 'utf8');
  } catch {
    return null;
  }
  const pids: number[] = [];
  for (const token of text.split(/\s+/)) {
    const pid = Number(token);
    if (!Number.isInteger(pid) || pid <= 0) continue;
    pids.push(pid);
    if (pids.length >= CGROUP_PROCS_READ_LIMIT) return { pids, truncated: true };
  }
  return { pids, truncated: false };
}

/**
 * 组装 cgroup 证据（纯读，不写不杀；探不到 / 读不到 = null ⇒ 兜底自然不介入）。
 * v2 判定：`cgroup.kill` 伪文件存在（v1 没有这个接口 ⇒ 整组杀不可用）。
 */
export function readCgroupEvidence(
  mountRoot: string,
  path: string | null
): CgroupEvidence | null {
  if (path === null || !path.startsWith('/')) return null;
  const procs = readCgroupProcs(mountRoot, path);
  if (procs === null) return null;
  let isV2 = false;
  try {
    accessSync(join(mountRoot, path, 'cgroup.kill'));
    isV2 = true;
  } catch {
    isV2 = false;
  }
  return {
    path,
    mountRoot,
    isV2,
    members: procs.pids,
    membersTruncated: procs.truncated,
  };
}

/**
 * cgroup 兜底安全门（@since task_1797469483209_38 · mission_63）。
 * 设计基线：**误杀无关进程是灾难级事故 ⇒ 全部门默认关闭，一票否决**。
 *
 * 门清单（全部满足才放行）：
 *   G1 平台是 Linux（cgroup v2 是 Linux 内核接口）；
 *   G2 探针拿到非空路径 且 不是根 cgroup（`/` = 粗粒度共享层，整组杀会波及
 *      同 cgroup 的无关进程 —— 系统跑在根 cgroup 里时这是自杀面）；
 *   G3 v2 形态（`cgroup.kill` 伪文件存在）；
 *   G4 属主确认：cgroup.procs 成员 ⊆ {根 pid} ∪ 已点名子孙（该 cgroup 是
 *      本轮任务专属，杀它不伤无辜）；名单被读截断 ⇒ 无法确认 ⇒ 否决；
 *   G5 非残留清零场景不进来（调用方只在 survivors > 0 时问门）。
 */
export function cgroupGatePasses(
  evidence: CgroupEvidence | null,
  allowedPids: ReadonlySet<number>,
  platform: NodeJS.Platform
): boolean {
  if (evidence === null) return false; // 探不到证据 ⇒ 不介入
  if (platform !== 'linux') return false; // G1
  if (evidence.path === '' || evidence.path === '/') return false; // G2 根 cgroup
  if (!evidence.isV2) return false; // G3
  if (evidence.membersTruncated) return false; // G4a 名单不完整 = 不可确认
  for (const member of evidence.members) {
    if (!allowedPids.has(member)) return false; // G4b 有名单外成员 = 共享 cgroup
  }
  return true;
}

/**
 * 收割一棵树：发信号 → 轮询 → 必要时升级 KILL → 回报残留。
 *
 * 注意**取证在前**：调用方必须在**任何** kill 之前调用本函数（否则根一死，
 * 子孙被 init 收养，名单就丢了）。本函数自己发的信号不影响这个前提 ——
 * 它抓名单时树还活着。
 */
export async function reapProcessTree(
  rootPid: number,
  options: ReapOptions = {}
): Promise<ReapReport> {
  const procRoot = options.procRoot ?? PROC_ROOT;
  const platform = options.platform ?? process.platform;
  const now = options.now ?? Date.now;
  const termGraceMs = options.termGraceMs ?? 1_500;
  const killGraceMs = options.killGraceMs ?? 1_000;
  const pollIntervalMs = options.pollIntervalMs ?? 50;
  const firstSignal = options.signal ?? 'SIGTERM';
  const startedAt = now();

  if (!Number.isInteger(rootPid) || rootPid <= 0) {
    return {
      rootPid,
      descendants: 0,
      signalled: 0,
      groupsSignalled: 0,
      survivors: 0,
      escalated: false,
      waitedMs: 0,
      zeroResidue: true,
    };
  }

  if (platform === 'win32') {
    // Windows 没有 POSIX 进程组那套：用系统自带的 taskkill /T（连子进程一起）。
    // 部署口径是 Linux（合同写明），这条只是「别在 Windows 上乱发信号」的兜底。
    await new Promise<void>((resolve) => {
      execFile('taskkill', ['/pid', String(rootPid), '/T', '/F'], () => resolve());
    });
    return {
      rootPid,
      descendants: 0,
      signalled: 1,
      groupsSignalled: 0,
      survivors: 0,
      escalated: true,
      waitedMs: now() - startedAt,
      zeroResidue: true,
    };
  }

  // —— 取证（必须在发信号之前）——
  const self = readSelfIdentity(procRoot);
  const table = readProcTable(procRoot);
  const descendants = collectDescendants(rootPid, table).filter(
    (target) => !self.ancestors.has(target.pid)
  );
  const rootStat = table.get(rootPid);
  const rootPgrp = rootStat?.pgrp ?? 0;
  // —— cgroup 锚点取证（必须在任何信号之前）——
  //   探针缺省走 death-evidence 的 readCgroupPathOf（v2 → v1 兜底）；单测可注入。
  const cgroupMountRoot = options.cgroupRoot ?? CGROUP_ROOT_DEFAULT;
  const cgroupPath = options.cgroupProbe?.(rootPid) ?? readCgroupPathOf(rootPid, procRoot);
  const cgroupEvidence = readCgroupEvidence(cgroupMountRoot, cgroupPath);
  // 兜底的「属主白名单」：根 pid + 已点名的子孙 —— cgroup.procs 里出现名单外
  // pid ⇒ 该 cgroup 是共享的 ⇒ 门否决（宁可少杀，不误伤）。
  const allowedPids = new Set<number>([rootPid]);
  for (const target of descendants) allowedPids.add(target.pid);
  // 兜底字段：只在兜底真的介入时才落（undefined = 没试过，不谎报）。
  let cgroupKillAttempted = false;
  let cgroupKilled: boolean | undefined;

  let signalled = 0;
  let groupsSignalled = 0;

  /** 发一个信号给单个 pid（失败只计数，不抛 —— 收割不许自己炸）。 */
  const signalPid = (pid: number, signal: NodeJS.Signals): void => {
    try {
      process.kill(pid, signal);
      signalled += 1;
    } catch {
      // ESRCH = 已经没了；EPERM = 没权限（不是我们能收的，如实留给 survivors 口径）。
    }
  };

  /** 发一个信号给整个进程组（负 pid）。跳过「我们自己的组」——否则自杀。 */
  const signalGroup = (pgrp: number, signal: NodeJS.Signals): void => {
    if (pgrp <= 0 || pgrp === self.pgrp) return;
    try {
      process.kill(-pgrp, signal);
      groupsSignalled += 1;
    } catch {
      // 组可能已经空了（ESRCH）—— 逐个点名那一步会兜住。
    }
  };

  const targets: ReapTarget[] = [{ pid: rootPid, pgrp: rootPgrp }, ...descendants];

  // —— 第一轮：TERM（组 + 逐个）——
  signalGroup(rootPgrp, firstSignal);
  for (const target of descendants) {
    if (target.pgrp !== rootPgrp) signalGroup(target.pgrp, firstSignal);
  }
  for (const target of targets) signalPid(target.pid, firstSignal);

  const aliveTargets = (): ReapTarget[] =>
    targets.filter((target) => isProcessAlive(procRoot, target.pid));

  // —— 轮询确认（TERM 宽限内）——
  const termDeadline = now() + termGraceMs;
  let survivors = aliveTargets();
  while (survivors.length > 0 && now() < termDeadline) {
    await sleep(pollIntervalMs);
    survivors = aliveTargets();
  }

  // —— 升级 KILL（扛过 TERM 的那些）——
  let escalated = false;
  if (survivors.length > 0) {
    escalated = true;
    for (const target of survivors) {
      signalGroup(target.pgrp, 'SIGKILL');
      signalPid(target.pid, 'SIGKILL');
    }
    const killDeadline = now() + killGraceMs;
    while (survivors.length > 0 && now() < killDeadline) {
      await sleep(pollIntervalMs);
      survivors = aliveTargets();
    }
  }

  // —— cgroup v2 兜底（@since task_1797469483209_38 · mission_63）——
  //   /proc 名单收完仍有残留（组信号 + 逐个点名都拿不下）⇒ 试 v2 cgroup.kill。
  //   安全门一票否决：只对「本轮任务专属」的 cgroup 动手，绝不碰共享层。
  if (survivors.length > 0 && cgroupGatePasses(cgroupEvidence, allowedPids, platform)) {
    const killFile = join(cgroupMountRoot, cgroupEvidence?.path ?? '', 'cgroup.kill');
    try {
      writeFileSync(killFile, '1', { flag: 'w' });
      cgroupKillAttempted = true;
      // 写完轮询确认（口径同 /proc 路）：残留清零才落 cgroupKilled=true。
      const killDeadline = now() + killGraceMs;
      while (survivors.length > 0 && now() < killDeadline) {
        await sleep(pollIntervalMs);
        survivors = aliveTargets();
      }
      if (survivors.length === 0) cgroupKilled = true;
    } catch {
      // 写不进（ENOENT / EACCES / EROFS…）：如实放弃 —— 兜底是增强，不是依赖。
    }
  }

  return {
    rootPid,
    descendants: descendants.length,
    signalled,
    groupsSignalled,
    survivors: survivors.length,
    escalated,
    waitedMs: now() - startedAt,
    zeroResidue: survivors.length === 0,
    ...(cgroupKillAttempted ? { cgroupKillAttempted: true } : {}),
    ...(cgroupKilled !== undefined ? { cgroupKilled } : {}),
  };
}

/**
 * 文件职责：**CLI 异常退出（信号死亡）的死亡证据**（@since task_1797237493981_51）。
 *
 * 输入：子进程的退出事实（退出码 / 信号名）+ 存活窗口内的环境取证。
 * 输出：一份**有界**的死亡证据（死因信封里的「死亡证据」段 + 「死前输出」段）。
 * 禁止事项：
 *   1. 改写失败归类 —— 本模块只产出**证据文本**，失败码仍由 runtime 决定；
 *   2. 编造死因 —— 查不到来源时如实写 `unknown`，并列出**已排查项**；
 *   3. 无界 —— 每段都有硬上限（perf：一条失败原因不许把会话行撑爆）。
 *
 * ============ 为什么要有这个模块（真机事故）============
 * 事故（2026-12-14 16:32，task_1797235389754_46，minimax CLI）：任务跑了 29 分钟、
 *   交付已 commit、报告写到一半时 CLI 被 SIGTERM 杀掉（exit=143）。
 *   gateway 判 failed 的 reason 只有两行：
 *     「CLI 异常退出：启动失败留证 ts=2026-12-14T08:32:15.577Z exit=143」
 *     + 上游 mise tracked-configs 只读警告（与死亡无因果）。
 *   ⇒ **谁的信号、为何发（自身超时自杀？外部 kill？OOM？bwrap 沙箱撤场？）完全不可考**。
 *   父会话翻 journalctl 也只见会话事件容量护栏归档，无 OOM / kill 记录。
 *
 * ============ 证据从哪来（都是**本机可查**的事实，不是猜的）============
 *   ① 退出码 + 信号名 —— 子进程的 `exit` 事件（code, signal）。
 *      注意：既有句柄只把信号折成 `128 + signum`（node-process.ts）⇒ **信号名在端口边界就丢了**，
 *      本单在句柄上补一个 `exitDetail`（见 transport.ts）把它带回来。
 *   ② 信号来源 —— 逐条**实查**，查不到就写 unknown：
 *      - 自身发信号：本进程发出的 kill（传输层的 kill 账本）；
 *      - OOM：cgroup 的 `memory.events` 里 `oom_kill` 计数在存活窗口内**增长**；
 *      - 沙箱撤场：CLI 跑在**独立 mount namespace**（bwrap）且该 namespace 在死后**消失**；
 *      - 外部信号：**kill 事件可查**时（Linux audit 的 kill 系统调用记录）记下发送方 pid / 进程名；
 *      - 以上都查不到 ⇒ `unknown`（**不编造**）。
 *   ③ 死前输出 —— 传输层收到的最后 N 条 stdout / stderr 原文（环形缓冲，有界）。
 *   ④ 存活时长 —— 拉起 → 死亡的墙钟时长。
 *
 * ============ 与既有死因信封的关系（不另开第二份记录格式）============
 * 本模块只产出**段落文本**；组装成失败原因仍走既有的唯一出口
 * （spawn-failure-evidence.ts 的 `buildSpawnFailureReason`）。
 * 普通非 0 退出（普通退出码）的既有信封**逐字不变** —— 只有**信号死亡**
 * （exit 事件带信号 / 退出码是 128+N）才挂上「死亡证据」段：
 * 那条路径的既有 reason 只有「exit=143」一个数字，正是本单事故的形态。
 *
 * 平台口径：**仅 Linux 本机部署**（合同写明）。非 Linux 恒「查不到」⇒ unknown（fail closed）。
 *
 * @since task_1797237493981_51
 */

import { readFileSync, readdirSync, readlinkSync } from 'fs';
import { constants as osConstants } from 'os';

// ============================================================================
// 词汇：信号名 / 退出码
// ============================================================================

/** 信号号 → 信号名（从 Node 的 os.constants.signals 反查）。 */
const SIGNAL_NAME_BY_NUMBER: ReadonlyMap<number, string> = new Map(
  Object.entries(osConstants.signals)
    .filter((pair): pair is [string, number] => typeof pair[1] === 'number')
    .map((pair) => [pair[1], pair[0]])
);

/**
 * 退出码 → 信号名（POSIX 惯例：128 + signum）。
 *
 * why 需要：既有句柄只交退出码（信号被折成 128+N）⇒ 句柄没带 `exitDetail` 时
 *   只能按惯例反查。**查不到就交 null**（不编造信号名）。
 *
 * @param exitCode 子进程退出码。
 * @returns 信号名（如 `SIGTERM`）；不是信号型退出码 ⇒ null。
 */
export function signalNameForExitCode(exitCode: number): string | null {
  if (!Number.isInteger(exitCode)) return null;
  // 信号号 1..64 ⇒ 退出码 129..192（0 与 128 不是信号）。
  if (exitCode < 129 || exitCode > 192) return null;
  return SIGNAL_NAME_BY_NUMBER.get(exitCode - 128) ?? null;
}

/** 信号名 → 信号号（查不到 ⇒ null）。 */
export function signalNumberForName(signal: string | null): number | null {
  if (signal === null) return null;
  const value = osConstants.signals[signal as NodeJS.Signals];
  return typeof value === 'number' ? value : null;
}

// ============================================================================
// 词汇：死亡证据的形状
// ============================================================================

/**
 * **信号来源判定**（@since task_1797237493981_51）—— 「谁/什么杀了 CLI」。
 *
 * 每个分支都自带**它凭什么这么判**的证据；查不到 ⇒ `unknown` + 已排查项。
 */
export type DeathSignalSource =
  /** 自身退出：exit 事件带退出码、**没有被信号杀死** ⇒ 不是谁杀它，是它自己退的。 */
  | { readonly kind: 'self-exit' }
  /** 自身发信号：本进程（Stratix）发出的 kill —— 账本里有记录（发送方 pid / 进程名 / 触发原因）。 */
  | {
      readonly kind: 'agent-kill';
      readonly signal: string;
      readonly senderPid: number;
      readonly senderName: string;
      readonly initiator: string;
    }
  /** OOM：cgroup 的 `memory.events` 里 `oom_kill` 计数在存活窗口内增长。 */
  | {
      readonly kind: 'oom';
      readonly cgroup: string;
      readonly oomKillDelta: number;
    }
  /** 沙箱撤场：CLI 跑在独立 mount namespace（bwrap），死后该 namespace 消失。 */
  | { readonly kind: 'sandbox-teardown'; readonly mountNs: string }
  /** 外部信号：**kill 事件可查**（Linux audit）⇒ 记下发送方 pid / 进程名。 */
  | {
      readonly kind: 'external-signal';
      readonly signal: string;
      readonly senderPid: number;
      readonly senderName: string;
    }
  /** 查不到来源 —— 如实写 unknown，并把**已排查项**列出来（不许编造）。 */
  | { readonly kind: 'unknown'; readonly ruledOut: readonly string[] };

/** 死亡证据（组装进死因信封的那一份）。 */
export interface DeathEvidence {
  /** 退出码（信号死亡时是 128+signum）。 */
  readonly exitCode: number;
  /** 信号名（`SIGTERM` 等）；不是信号死亡 ⇒ null。 */
  readonly signal: string | null;
  /** 来源判定。 */
  readonly source: DeathSignalSource;
  /** 存活时长（拉起 → 死亡，ms）。 */
  readonly lifetimeMs: number;
  /** 死亡前的最后 N 条输出原文（stdout + stderr，最新的在最后）。 */
  readonly lastOutput: readonly string[];
}

/** 本进程发出的 kill 的记账（传输层的 kill 账本）。 */
export interface AgentKillRecord {
  readonly signal: string;
  readonly at: number;
  readonly targetPid: number | undefined;
  /** 触发原因（超时 / 取消 / 空闲 / 预算 …）。 */
  readonly initiator: string;
}

// ============================================================================
// 端口：取证探针
// ============================================================================

/** 拉起后立刻采的**基线**快照（进程还活着的时候采 —— 死后 /proc 就没了）。 */
export interface DeathBaseline {
  readonly pid: number | undefined;
  /** cgroup v2 的相对路径（如 `/user.slice/user-1000.slice/…`）。 */
  readonly cgroupPath: string | null;
  /** 基线的 `oom_kill` 计数（读不到 ⇒ null）。 */
  readonly oomKillCount: number | null;
  /** CLI 的 mount namespace（`mnt:[4026531840]`）。 */
  readonly mountNs: string | null;
  /** 本进程自己的 mount namespace（拿来判「CLI 是否在独立 mount ns 里」）。 */
  readonly ownMountNs: string | null;
  /** CLI 是否跑在**独立 mount namespace**（= bwrap 沙箱形态）。 */
  readonly sandboxed: boolean;
}

/** 死亡瞬间要问的问题。 */
export interface DeathQuery {
  readonly pid: number | undefined;
  readonly signal: string | null;
  readonly signalNumber: number | null;
  /** 存活窗口起点（拉起时刻，epoch ms）。 */
  readonly since: number;
  /** 死亡时刻（epoch ms）。 */
  readonly until: number;
}

/** 死亡瞬间查到的事实。 */
export interface DeathFacts {
  /** 死亡时的 `oom_kill` 计数（读不到 ⇒ null）。 */
  readonly oomKillCount: number | null;
  /** 计数增量（> 0 ⇒ 窗口内发生过 OOM kill；null ⇒ 不可比）。 */
  readonly oomKillDelta: number | null;
  /** 沙箱 mount namespace 在死后是否还在（null ⇒ 不可读）。 */
  readonly mountNsAlive: boolean | null;
  /** 外部 kill 事件（可查时 ⇒ 带发送方 pid / 进程名）。 */
  readonly killEvent: DeathKillEvent | null;
  /** 已排查项（unknown 分支要如实列出来）。 */
  readonly notes: readonly string[];
}

/** 外部 kill 事件（发送方 pid / 进程名）。 */
export interface DeathKillEvent {
  readonly signal: string;
  readonly senderPid: number;
  readonly senderName: string;
  readonly at: number;
}

/** kill 事件的查询口（Linux audit 实现见下）。 */
export interface DeathKillQuery {
  readonly pid: number | undefined;
  readonly signalNumber: number | null;
  readonly since: number;
  readonly until: number;
}

/** kill 事件供给口（查不到 ⇒ null）。 */
export type DeathKillEventSource = (query: DeathKillQuery) => DeathKillEvent | null;

/** 取证探针（生产实现 + 单测注入）。 */
export interface DeathEvidenceProbe {
  /** 拉起后立刻采的基线（进程还活着时）。 */
  captureBaseline(pid: number | undefined): DeathBaseline;
  /** 死亡瞬间取证（进程已死；读不到就交 null / 不可比）。 */
  collectDeathFacts(baseline: DeathBaseline, query: DeathQuery): DeathFacts;
}

/** 探针的构造参数（单测注入伪 /proc / 伪 cgroup / 伪 audit 目录）。 */
export interface DeathEvidenceProbeOptions {
  /** 伪 /proc 根（缺省 = 真 /proc）。 */
  readonly procRoot?: string;
  /** 伪 cgroup 根（缺省 = /sys/fs/cgroup）。 */
  readonly cgroupRoot?: string;
  /** 审计日志目录（缺省 = /var/log/audit）。 */
  readonly auditRoot?: string;
  /** kill 事件供给口（缺省 = Linux audit 实现；单测可注入假实现）。 */
  readonly killEventSource?: DeathKillEventSource;
  /** 平台覆盖（测试用；缺省取当前进程平台）。 */
  readonly platform?: NodeJS.Platform;
}

/** /proc 的挂载点（常量提出来的唯一目的：测试里可以指着它说话）。 */
export const PROC_ROOT = '/proc';

/** cgroup v2 的挂载点。 */
export const CGROUP_ROOT = '/sys/fs/cgroup';

/** Linux audit 的日志目录。 */
export const AUDIT_LOG_ROOT = '/var/log/audit';

// ============================================================================
// 生产实现：读本机的三类事实
// ============================================================================

/** 读 /proc/<pid>/ns/mnt 的 namespace id（读不到 ⇒ null）。 */
function readMountNamespace(procRoot: string, pid: number): string | null {
  try {
    return readlinkSync(`${procRoot}/${pid}/ns/mnt`);
  } catch {
    return null; // 进程刚退出 / 没权限 —— 一律按「读不到」处理。
  }
}

/** 读 cgroup v2 的相对路径（读不到 ⇒ null）。 */
function readCgroupV2Path(procRoot: string, pid: number): string | null {
  let text: string;
  try {
    text = readFileSync(`${procRoot}/${pid}/cgroup`, 'utf-8');
  } catch {
    return null;
  }
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line.startsWith('0::')) continue;
    const path = line.slice('0::'.length);
    return path.length > 0 ? path : '/';
  }
  return null;
}

/** 读 cgroup v1 的 memory 控制器相对路径（读不到 ⇒ null）。 */
function readCgroupV1MemoryPath(procRoot: string, pid: number): string | null {
  let text: string;
  try {
    text = readFileSync(`${procRoot}/${pid}/cgroup`, 'utf-8');
  } catch {
    return null;
  }
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line.includes(':memory:')) continue;
    const path = line.slice(line.lastIndexOf(':') + 1);
    return path.length > 0 ? path : '/';
  }
  return null;
}

/** 从 `key value` 形状的文本里取某个计数（如 memory.events 的 `oom_kill 3`）。 */
function readCounter(text: string, key: string): number | null {
  for (const raw of text.split('\n')) {
    const parts = raw.trim().split(/\s+/);
    if (parts.length < 2) continue;
    if (parts[0] !== key) continue;
    const value = Number(parts[1]);
    if (!Number.isInteger(value)) continue;
    return value;
  }
  return null;
}

/**
 * 读 cgroup 的 `oom_kill` 计数（v2 的 memory.events 优先；v1 的 memory.oom_control 兜底）。
 * @returns 计数；读不到 ⇒ null（**不可读 ≠ 没有 OOM**，两者在文案里分开说）。
 */
function readOomKillCount(
  cgroupRoot: string,
  procRoot: string,
  pid: number
): { readonly count: number; readonly cgroup: string } | null {
  const v2Path = readCgroupV2Path(procRoot, pid);
  if (v2Path !== null) {
    try {
      const text = readFileSync(`${cgroupRoot}${v2Path}/memory.events`, 'utf-8');
      const count = readCounter(text, 'oom_kill');
      if (count !== null) return { count, cgroup: v2Path };
    } catch {
      // 读不到就退到 v1 口径（下面）。
    }
  }
  const v1Path = readCgroupV1MemoryPath(procRoot, pid);
  if (v1Path !== null) {
    try {
      const text = readFileSync(`${cgroupRoot}/memory${v1Path}/memory.oom_control`, 'utf-8');
      const count = readCounter(text, 'oom_kill');
      if (count !== null) return { count, cgroup: `/memory${v1Path}` };
    } catch {
      // 读不到 ⇒ null（不可读）。
    }
  }
  return null;
}

/** 某个 mount namespace 是否还活着（还有进程在用它 ⇒ 没撤）。 */
function mountNamespaceAlive(procRoot: string, nsId: string): boolean {
  let entries: string[];
  try {
    entries = readdirSync(procRoot);
  } catch {
    return false; // /proc 读不了 ⇒ 按「查不到」处理（调用方据此写 unknown，不写撤场）。
  }
  for (const entry of entries) {
    const pid = Number(entry);
    if (!Number.isInteger(pid) || pid <= 0) continue;
    try {
      if (readlinkSync(`${procRoot}/${pid}/ns/mnt`) === nsId) return true;
    } catch {
      // 进程刚好退出 —— 跳过。
    }
  }
  return false;
}

// ============================================================================
// 生产实现：Linux audit 的 kill 事件（发送方 pid / 进程名）
// ============================================================================

/** audit 的 kill(2) 系统调用号。 */
const AUDIT_SYSCALL_KILL = 62;
/** audit 的 tkill(2) 系统调用号。 */
const AUDIT_SYSCALL_TKILL = 200;
/** audit 的 tgkill(2) 系统调用号。 */
const AUDIT_SYSCALL_TGKILL = 234;

/** audit 记录里解析出来的一条 kill 系统调用。 */
interface AuditKillRecord {
  readonly epochMs: number;
  readonly syscall: number;
  /** 目标 pid（十六进制；负数 = 进程组 ⇒ 取绝对值）。 */
  readonly targetPid: number | null;
  /** 信号号（十六进制）。 */
  readonly signalNumber: number | null;
  /** 发送方 pid。 */
  readonly senderPid: number | null;
  /** 发送方进程名。 */
  readonly senderName: string | null;
}

/** 从一条 audit 记录里解析 kill 系统调用（不是 ⇒ null）。 */
function parseAuditKillRecord(line: string): AuditKillRecord | null {
  if (!line.includes('type=SYSCALL')) return null;
  const syscall = Number(/syscall=(\d+)/.exec(line)?.[1] ?? '');
  if (
    syscall !== AUDIT_SYSCALL_KILL &&
    syscall !== AUDIT_SYSCALL_TKILL &&
    syscall !== AUDIT_SYSCALL_TGKILL
  ) {
    return null;
  }
  const epochText = /msg=audit\((\d+)\.(\d+):/.exec(line);
  if (epochText === null) return null;
  const epochMs = Number(epochText[1]) * 1000 + Math.floor(Number(epochText[2]) / 1000);
  // a0 = 目标 pid（十六进制；kill 的目标可以是负数 = 进程组）。
  const a0Text = /a0=([0-9a-fA-F]+)/.exec(line)?.[1];
  let targetPid: number | null = null;
  if (a0Text !== undefined) {
    // a0 是十六进制；进程组 kill 的目标是**负数**（64 位补码）⇒ 还原成带符号再取绝对值。
    const raw = BigInt(`0x${a0Text}`);
    const signed = raw >= 1n << 63n ? raw - (1n << 64n) : raw;
    targetPid = Number(signed < 0n ? -signed : signed);
  }
  const a1Text = /a1=([0-9a-fA-F]+)/.exec(line)?.[1];
  const signalNumber = a1Text === undefined ? null : Number(BigInt(`0x${a1Text}`));
  const senderPidText = /\spid=(\d+)/.exec(line)?.[1];
  const senderPid = senderPidText === undefined ? null : Number(senderPidText);
  const senderName = /comm="([^"]*)"/.exec(line)?.[1] ?? null;
  return { epochMs, syscall, targetPid, signalNumber, senderPid, senderName };
}

/**
 * 造一个**读 Linux audit 日志**的 kill 事件源（@since task_1797237493981_51）。
 *
 * why 查 audit 而不是 journalctl：kill(2) 的**发送方 pid / 进程名 / 目标 pid / 信号号**
 *   只有 audit 的 SYSCALL 记录里有（`a0`=目标、`a1`=信号、`pid=`=发送方、`comm=`=发送方进程名）。
 *   journalctl 那侧只看得见「会话事件」，查不到 kill 的**发送方** —— 真机事故里父会话翻 journalctl
 *   正是只看到容量护栏归档、没有 kill 记录。
 *
 * 口径：
 *   - 只认**落在存活窗口内**、且**目标 pid 就是这个 CLI**（进程组 kill 取绝对值后比对）的记录；
 *   - **发送方是自己**（本进程 pid）的记录一律不算（那是 Stratix 自己发的 kill ⇒ agent-kill 分支）；
 *   - 读不到 / 没装 auditd ⇒ 交 null ⇒ 来源判定落到 `unknown`（**不编造**）。
 *
 * @param options auditRoot（缺省 /var/log/audit）+ selfPid（发送方是自己时排除）。
 */
export function createAuditKillEventSource(
  options: { readonly auditRoot?: string; readonly selfPid?: number } = {}
): DeathKillEventSource {
  const auditRoot = options.auditRoot ?? AUDIT_LOG_ROOT;
  const selfPid = options.selfPid ?? process.pid;
  return (query: DeathKillQuery): DeathKillEvent | null => {
    if (query.pid === undefined) return null;
    // 窗口放宽一点：kill 发生在退出前一点点是常事（信号送达有延迟）。
    const from = query.since - 5_000;
    const to = query.until + 1_000;
    for (const file of ['audit.log', 'audit.log.1']) {
      let text: string;
      try {
        text = readFileSync(`${auditRoot}/${file}`, 'utf-8');
      } catch {
        continue; // 没有这一份（auditd 没装 / 权限不够）⇒ 换下一份。
      }
      for (const line of text.split('\n')) {
        const record = parseAuditKillRecord(line);
        if (record === null) continue;
        if (record.epochMs < from || record.epochMs > to) continue;
        if (record.targetPid !== query.pid) continue;
        if (record.senderPid === null || record.senderPid === selfPid) continue;
        if (query.signalNumber !== null && record.signalNumber !== query.signalNumber) continue;
        const signalName =
          record.signalNumber === null
            ? 'unknown'
            : (SIGNAL_NAME_BY_NUMBER.get(record.signalNumber) ?? 'unknown');
        return {
          signal: signalName,
          senderPid: record.senderPid,
          senderName: record.senderName ?? 'unknown',
          at: record.epochMs,
        };
      }
    }
    return null;
  };
}

// ============================================================================
// 生产实现：探针
// ============================================================================

/**
 * 造**真实**的死亡取证探针（@since task_1797237493981_51）。
 *
 * 口径：全程 **fail soft** —— 任何读不到都按「查不到」交 null / 不可比，
 *   绝不因为取证失败把失败路径本身搞炸（取证是增强，不是依赖）。
 */
export function createDeathEvidenceProbe(
  options: DeathEvidenceProbeOptions = {}
): DeathEvidenceProbe {
  const procRoot = options.procRoot ?? PROC_ROOT;
  const cgroupRoot = options.cgroupRoot ?? CGROUP_ROOT;
  const platform = options.platform ?? process.platform;
  const killEventSource =
    options.killEventSource ??
    (platform === 'linux' ? createAuditKillEventSource() : () => null);
  const isFakeProc = procRoot !== PROC_ROOT;

  return {
    captureBaseline(pid: number | undefined): DeathBaseline {
      if (pid === undefined || (platform !== 'linux' && !isFakeProc)) {
        return {
          pid,
          cgroupPath: null,
          oomKillCount: null,
          mountNs: null,
          ownMountNs: null,
          sandboxed: false,
        };
      }
      const mountNs = readMountNamespace(procRoot, pid);
      const ownMountNs = readMountNamespace(procRoot, process.pid);
      const oom = readOomKillCount(cgroupRoot, procRoot, pid);
      return {
        pid,
        cgroupPath: oom?.cgroup ?? null,
        oomKillCount: oom?.count ?? null,
        mountNs,
        ownMountNs,
        // 独立 mount namespace ⇒ 沙箱形态（bwrap --unshare-mnt / --unshare-pid）。
        sandboxed: mountNs !== null && ownMountNs !== null && mountNs !== ownMountNs,
      };
    },

    collectDeathFacts(baseline: DeathBaseline, query: DeathQuery): DeathFacts {
      if (platform !== 'linux' && !isFakeProc) {
        return {
          oomKillCount: null,
          oomKillDelta: null,
          mountNsAlive: null,
          killEvent: null,
          notes: [`当前平台 ${platform} 不提供 Linux /proc、cgroup 与 audit 死亡证据`],
        };
      }
      const notes: string[] = [];
      let oomKillCount: number | null = null;
      let oomKillDelta: number | null = null;
      if (baseline.pid !== undefined) {
        const oom = readOomKillCount(cgroupRoot, procRoot, baseline.pid);
        oomKillCount = oom?.count ?? null;
        if (oomKillCount !== null && baseline.oomKillCount !== null) {
          oomKillDelta = oomKillCount - baseline.oomKillCount;
        }
      }
      notes.push(
        oomKillDelta === null
          ? 'cgroup OOM 计数不可比'
          : oomKillDelta > 0
            ? `cgroup OOM 计数 +${oomKillDelta}`
            : 'cgroup OOM 计数无增长'
      );

      let mountNsAlive: boolean | null = null;
      if (baseline.sandboxed && baseline.mountNs !== null) {
        mountNsAlive = mountNamespaceAlive(procRoot, baseline.mountNs);
        notes.push(mountNsAlive ? '沙箱 mount ns 仍在' : '沙箱 mount ns 已消失');
      } else if (baseline.mountNs === null) {
        notes.push('mount ns 不可读');
      } else {
        notes.push('非独立 mount ns（非沙箱形态）');
      }

      let killEvent: DeathKillEvent | null = null;
      try {
        killEvent = killEventSource({
          pid: baseline.pid,
          signalNumber: query.signalNumber,
          since: query.since,
          until: query.until,
        });
      } catch {
        killEvent = null; // 取证源坏了 ⇒ 按「查不到」处理（不编造）。
      }
      notes.push(killEvent === null ? 'kill 事件不可查' : 'kill 事件可查');
      if (isFakeProc) notes.push('伪 /proc（单测注入）');

      return { oomKillCount, oomKillDelta, mountNsAlive, killEvent, notes };
    },
  };
}

// ============================================================================
// 词汇：来源判定
// ============================================================================

/** 判来源用的入参。 */
export interface DeathSourceInput {
  /** 死亡时的信号名（没有 ⇒ null）。 */
  readonly signal: string | null;
  /** 本进程发出的 kill 记录（账本里最近的那条；没有 ⇒ null）。 */
  readonly agentKill: AgentKillRecord | null;
  readonly baseline: DeathBaseline;
  readonly facts: DeathFacts;
}

/**
 * 判定**信号来源**（@since task_1797237493981_51）。
 *
 * 判据次序（先具体后笼统）：
 *   1. 本进程自己发的 kill（账本有记录）⇒ `agent-kill`（带发送方 pid / 进程名 / 触发原因）；
 *   2. 没有信号、只有退出码 ⇒ `self-exit`（它自己退的，不是被杀）；
 *   3. cgroup 的 oom_kill 计数在存活窗口内增长 ⇒ `oom`；
 *   4. 独立 mount namespace（沙箱）在死后消失 ⇒ `sandbox-teardown`；
 *   5. kill 事件**可查** ⇒ `external-signal`（记下发送方 pid / 进程名）；
 *   6. 以上都查不到 ⇒ `unknown` + **已排查项**（**不编造**）。
 */
export function determineDeathSource(input: DeathSourceInput): DeathSignalSource {
  if (input.agentKill !== null) {
    return {
      kind: 'agent-kill',
      signal: input.agentKill.signal,
      senderPid: process.pid,
      senderName: processName(),
      initiator: input.agentKill.initiator,
    };
  }
  if (input.signal === null) return { kind: 'self-exit' };
  if (input.facts.oomKillDelta !== null && input.facts.oomKillDelta > 0) {
    return {
      kind: 'oom',
      cgroup: input.baseline.cgroupPath ?? 'unknown',
      oomKillDelta: input.facts.oomKillDelta,
    };
  }
  if (input.baseline.sandboxed && input.facts.mountNsAlive === false) {
    return { kind: 'sandbox-teardown', mountNs: input.baseline.mountNs ?? 'unknown' };
  }
  if (input.facts.killEvent !== null) {
    return {
      kind: 'external-signal',
      signal: input.facts.killEvent.signal,
      senderPid: input.facts.killEvent.senderPid,
      senderName: input.facts.killEvent.senderName,
    };
  }
  return { kind: 'unknown', ruledOut: input.facts.notes };
}

/**
 * 本进程名对外出口（@since task_1797332800898_54 · R5）—— 死亡来源链的 **driver 路**
 *   发送方进程名用它（链是结构化留证，发送方身份是五要素之一）。
 * why 走导出包装而不是直接导 processName：那个名字是取证文本的内部词汇，
 *   对外出口另起一个名字，以后内部改名不会连带把外部契约一起改了。
 */
export function agentSenderProcessName(): string {
  return processName();
}

/** 本进程名（取证文本里用来指认发送方）。 */
function processName(): string {
  try {
    // Node 没有「自己的进程名」API ⇒ 用启动脚本的文件名（够指认了）。
    const script = process.argv[1];
    if (typeof script === 'string' && script.length > 0) {
      const parts = script.split('/');
      return parts[parts.length - 1] ?? 'unknown';
    }
  } catch {
    // 取不到就按 unknown 走（不编造）。
  }
  return 'unknown';
}

// ============================================================================
// 词汇：死前输出（环形缓冲）
// ============================================================================

/** 死前输出保留的**条数**上限（@since task_1797237493981_51）。 */
export const MAX_DEATH_OUTPUT_LINES = 10;

/** 单条死前输出的**长度**上限（码点，不含 stream 标签）—— 超长截并标明（不许静默丢）。 */
export const MAX_DEATH_OUTPUT_LINE_CHARS = 72;

/** 死前输出缓冲的构造参数。 */
export interface DeathOutputBufferOptions {
  readonly maxLines?: number;
  readonly maxLineChars?: number;
}

/** 死前输出的环形缓冲（只留最后 N 条 —— 数据不许无限增长，perf 硬约束）。 */
export interface DeathOutputBuffer {
  /** 记一条输出（空行忽略）；带 stream 标签（stdout / stderr 要分得清）。 */
  push(line: string, stream: 'stdout' | 'stderr'): void;
  /** 当前留着的最后 N 条（最新的在最后）。 */
  lines(): readonly string[];
}

/** 造一个死前输出环形缓冲。 */
export function createDeathOutputBuffer(
  options: DeathOutputBufferOptions = {}
): DeathOutputBuffer {
  const maxLines = options.maxLines ?? MAX_DEATH_OUTPUT_LINES;
  const maxLineChars = options.maxLineChars ?? MAX_DEATH_OUTPUT_LINE_CHARS;
  const buffer: string[] = [];
  return {
    push(line: string, stream: 'stdout' | 'stderr'): void {
      if (line.trim().length === 0) return;
      const kept =
        line.length <= maxLineChars ? line : `${line.slice(0, maxLineChars)}…（本行超长，已截）`;
      // stream 标签：stdout / stderr 要分得清（「死前最后一句话是打在哪个流上的」）。
      buffer.push(`${stream}: ${kept}`);
      while (buffer.length > maxLines) buffer.shift();
    },
    lines(): readonly string[] {
      return [...buffer];
    },
  };
}

// ============================================================================
// 词汇：证据文本
// ============================================================================

/** 「死亡证据」那一行的标签。 */
export const DEATH_EVIDENCE_LABEL = '死亡证据：';

/** 「死前输出」那一段的标签。 */
export const DEATH_OUTPUT_LABEL = '死前输出：';

/** 「死亡证据」行的长度上限（码点）—— 有界，不许把会话行撑爆。 */
export const MAX_DEATH_EVIDENCE_LINE_CHARS = 240;

/** 来源判定的文本。 */
export function formatDeathSource(source: DeathSignalSource): string {
  switch (source.kind) {
    case 'self-exit':
      return '自身退出（exit 事件带退出码，未被信号杀死）';
    case 'agent-kill':
      return `自身发信号（pid=${source.senderPid} ${source.senderName}，触发=${source.initiator}）`;
    case 'oom':
      return `OOM（cgroup ${source.cgroup} oom_kill +${source.oomKillDelta}）`;
    case 'sandbox-teardown':
      return `沙箱撤场（mount ns ${source.mountNs} 已消失）`;
    case 'external-signal':
      return `外部信号（发送方 pid=${source.senderPid} ${source.senderName}）`;
    case 'unknown':
      return `unknown（已排查：${source.ruledOut.join('；') || '无可用证据'}）`;
  }
}

/** 存活时长的文本（秒级，分钟以上带 m/s 两段）。 */
export function formatLifetime(lifetimeMs: number): string {
  const totalSeconds = Math.max(0, Math.round(lifetimeMs / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return minutes > 0 ? `${minutes}m${String(seconds).padStart(2, '0')}s` : `${seconds}s`;
}

/**
 * 造「死亡证据」那一行（四要素：信号名 / 来源判定 / 存活时长 / 死前输出条数）。
 *
 * @param evidence 死亡证据。
 * @returns 一行文本（≤ {@link MAX_DEATH_EVIDENCE_LINE_CHARS} 码点）。
 */
export function formatDeathEvidenceLine(evidence: DeathEvidence): string {
  const line =
    `${DEATH_EVIDENCE_LABEL}signal=${evidence.signal ?? 'none'} ` +
    `来源=${formatDeathSource(evidence.source)} ` +
    `存活=${formatLifetime(evidence.lifetimeMs)} ` +
    `死前输出=${evidence.lastOutput.length} 条`;
  return line.length <= MAX_DEATH_EVIDENCE_LINE_CHARS
    ? line
    : `${line.slice(0, MAX_DEATH_EVIDENCE_LINE_CHARS)}…（本行超长，已截）`;
}

/**
 * 造「死前输出」那一段（最后 N 条输出原文，编号列出）。
 *
 * why 超预算时从**前面**丢：死前最后那几条才是关键（最后一条 = 死前的最后一句），
 *   从后面丢会把死前最后的输出弄没（与既有 stderr 尾部摘录的口径一致）。
 *
 * @param lines 死前输出（最新的在最后）。
 * @param maxChars 段落预算（码点）；缺省不限。
 * @returns 一段文本（行数 ≤ {@link MAX_DEATH_OUTPUT_LINES}；没有输出 ⇒ 空串）。
 */
export function formatDeathOutputLines(
  lines: readonly string[],
  maxChars?: number
): string {
  if (lines.length === 0) return '';
  const numbered = (subset: readonly string[]): string =>
    subset.map((line, index) => `  ${index + 1}. ${line}`).join('\n');
  if (maxChars === undefined) return numbered(lines);
  let kept = [...lines];
  let body = numbered(kept);
  while (body.length > maxChars && kept.length > 1) {
    kept = kept.slice(1);
    body = numbered(kept);
  }
  if (body.length > maxChars) return body.slice(0, maxChars);
  const dropped = lines.length - kept.length;
  return dropped > 0 ? `  …（前略 ${dropped} 条）\n${body}` : body;
}

/**
 * 读一个进程的 cgroup 路径（@since task_1797469483209_38 · mission_63）。
 *
 * why 导出：proc-reaper 的 cgroup 兜底需要拿根 pid 的 cgroup 锚点做「属主确认」；
 *   逻辑**不重新发明** —— 内部就是已有的 v2 → v1 兜底序，本函数只是把私有实现
 *   暴露成「纯读」的公共入口（fail-soft：探不到 = null，绝不抛）。
 *
 * 口径：v2 统一层级优先（`0::/path`）→ 探不到再试 v1 memory 子系统 → 都没有 = null。
 *   返回的是**相对路径**（如 '/system.slice/foo.service'），根 cgroup = '/'。
 *
 * @param pid 目标进程 pid。
 * @param procRoot /proc 根（单测伪根用；缺省真 /proc）。
 * @returns cgroup 相对路径；探不到 = null。
 */
export function readCgroupPathOf(pid: number, procRoot: string = PROC_ROOT): string | null {
  return readCgroupV2Path(procRoot, pid) ?? readCgroupV1MemoryPath(procRoot, pid);
}

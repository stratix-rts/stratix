/**
 * 文件职责：**worker 被 SIGKILL 族信号杀死时的 oomd 根因取证**（@since task_1797812985830_6 ·
 *   mission_1797810656313_32）。
 *
 * ============ 为什么要有这个模块 ============
 *   2026-12-21 两单（task_1797807603173_21 / task_1797807627021_23）交付全绿却被杀，
 *   任务面只看得见「CLI 异常退出 exit=137」—— **根因要人肉翻 journal** 才看得见
 *   （systemd-oomd 的击杀行）。本模块把这一步**收进失败原因**：worker 组被信号杀死时，
 *   自动读 worker cgroup 的 `memory.events` 与 journal 里的 oomd 击杀行，
 *   把结论句写进失败 output（读不到就如实说读不到，**不编造**）。
 *
 * ============ 证据从哪来（都是**本机可查**的事实）============
 *   ① **worker cgroup 的 `memory.events`** —— `oom_kill` 计数：
 *      内核 OOM killer 杀过 ⇒ 计数 > 0；systemd-oomd 杀的 ⇒ 计数**仍然是 0**
 *      （它走 `cgroup.kill` 发 SIGKILL，不经内核 OOM 路径）⇒ 计数为 0 **不能**当成
 *      「没被 oomd 杀」的证据。
 *   ② **journal 里 systemd-oomd 的击杀行** —— oomd 压力击杀的**唯一**现场：
 *      `Marked <cgroup 路径> for killing due to memory pressure for <祖先> being 53.29% > 50.00% ...`
 *      （systemd ≤256 的旧措辞是 `Killing '<cgroup>' due to memory pressure as ...`）。
 *      两条措辞都认。
 *
 * ============ 判定次序（先具体后笼统）============
 *   1. journal 命中 oomd 击杀行且**指名的就是本 worker 组** ⇒ `oomd-pressure-kill`；
 *   2. `memory.events` 的 `oom_kill > 0` ⇒ `kernel-oom-kill`（内核 OOM，不是 oomd）；
 *   3. 两处都读到、都没有 ⇒ `no-oom-kill`（**读到了但没这回事** —— 与「读不到」分开说）；
 *   4. 证据源缺失（组目录读不到 / journalctl 不可用）⇒ `unavailable`（如实说读不到）。
 *
 * 禁止事项：
 *   1. 编造死因 —— 查不到就写「读不到」；
 *   2. 改写失败归类 —— 本模块只产出**结论句**，失败码仍由 runtime 决定；
 *   3. 无界 —— journal 读的行数有上限、命令有界等待（perf：取证不许拖死失败收尾）。
 */

import { readFileSync } from 'fs';

import type { ProcessFactory } from './transport';

// ============================================================================
// 词汇
// ============================================================================

/** oomd 击杀的判定结论。 */
export type OomdKillVerdict =
  /** systemd-oomd 以**内存压力**杀的（真机两单就是这个）。 */
  | 'oomd-pressure-kill'
  /** 内核 OOM killer 杀的（`memory.events` 的 `oom_kill` 计数涨了）。 */
  | 'kernel-oom-kill'
  /** 证据都读到了，但**没有** oomd 击杀的记录。 */
  | 'no-oom-kill'
  /** 证据源缺失 —— **读不到**（不是「没有」）。 */
  | 'unavailable';

/** oomd 取证结论（一句话 + 支撑事实）。 */
export interface OomdKillEvidence {
  /** 判定结论。 */
  readonly verdict: OomdKillVerdict;
  /** 结论句（写进失败原因的那一句）。 */
  readonly conclusion: string;
  /** worker cgroup 的 `memory.events` 里的 `oom_kill` 计数（读不到 ⇒ null）。 */
  readonly oomKillCount: number | null;
  /** journal 里命中的 oomd 击杀行（摘录；没有 ⇒ null）。 */
  readonly journalExcerpt: string | null;
  /** 已排查项（供「读不到」时说明查过什么）。 */
  readonly notes: readonly string[];
}

/** 取证入参。 */
export interface OomdKillEvidenceQuery {
  /** worker cgroup 目录的宿主绝对路径（`/sys/fs/cgroup/…/stratix-worker-x`）。 */
  readonly cgroupMountPath: string;
  /** 存活窗口起点（epoch ms）。 */
  readonly since: number;
  /** 死亡时刻（epoch ms）。 */
  readonly until: number;
}

/** oomd 取证探针（端口；单测注入替身）。 */
export interface OomdKillEvidenceProbe {
  collect(query: OomdKillEvidenceQuery): Promise<OomdKillEvidence>;
}

/** 结论句的标签（写进失败原因时用）。 */
export const OOMD_CONCLUSION_LABEL = 'oomd 结论：';

// ============================================================================
// 内部：journal 击杀行的形状
// ============================================================================

/**
 * oomd 击杀行的两种措辞（systemd 262 与更早版本）。
 * - 262：`Marked <cgroup> for killing due to memory pressure for <祖先> being …`
 * - ≤256：`Killing '<cgroup>' due to memory pressure as …`
 */
const OOMD_KILL_PATTERNS: readonly RegExp[] = [
  /Marked\s+(?<path>\S+)\s+for killing due to memory pressure/,
  /Killing\s+'(?<path>[^']+)'\s+due to memory pressure/,
];

/** journal 命令的**有界等待**（ms）—— 取证不许把失败收尾拖死。 */
export const OOMD_JOURNAL_TIMEOUT_MS = 2_000;

/** journal 读到的最大行数（perf：数据不许无界增长）。 */
export const OOMD_JOURNAL_MAX_LINES = 400;

/** 摘录的长度上限（码点）—— 一行就够定位，不许把失败原因撑爆。 */
export const OOMD_EXCERPT_MAX_CHARS = 240;

/** cgroup v2 挂载根（缺省；用来把宿主绝对路径换算成 oomd 打印的统一层级路径）。 */
export const OOMD_CGROUP_ROOT = '/sys/fs/cgroup';

// ============================================================================
// 结论句
// ============================================================================

/**
 * 造结论句（**唯一**的文案出口 —— 失败原因里那一句由这里说了算）。
 *
 * 口径：
 *   - `oomd-pressure-kill` ⇒ 「worker cgroup 被 systemd-oomd 以内存压力击杀：<原文摘录>」；
 *   - `kernel-oom-kill`   ⇒ 「worker cgroup 被内核 OOM killer 击杀（memory.events oom_kill=N）」；
 *   - `no-oom-kill`       ⇒ 「未发现 oomd 击杀记录（…）」—— **读到了但没这回事**；
 *   - `unavailable`       ⇒ 「读不到 oomd 证据（…）」—— **读不到**（不编造）。
 */
export function formatOomdKillConclusion(evidence: OomdKillEvidence): string {
  switch (evidence.verdict) {
    case 'oomd-pressure-kill':
      return `worker cgroup 被 systemd-oomd 以内存压力击杀：${evidence.journalExcerpt ?? '（journal 行读不全）'}`;
    case 'kernel-oom-kill':
      return `worker cgroup 被内核 OOM killer 击杀（memory.events oom_kill=${evidence.oomKillCount ?? '?'}）`;
    case 'no-oom-kill':
      return `未发现 oomd 击杀记录（memory.events oom_kill=${evidence.oomKillCount ?? '读不到'}，journal 窗口内无 systemd-oomd 击杀行）`;
    case 'unavailable':
      return `读不到 oomd 证据（${evidence.notes.join('；') || '未知原因'}）`;
  }
}

// ============================================================================
// 内部：读事实
// ============================================================================

/** 把错误说成一句人话。 */
function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * 读 worker cgroup 的 `memory.events` 里的 `oom_kill` 计数。
 * @returns 计数；读不到 ⇒ null（**读不到 ≠ 0** —— 文案里分开说）。
 */
export function readCgroupOomKillCount(cgroupMountPath: string): number | null {
  let text: string;
  try {
    text = readFileSync(`${cgroupMountPath}/memory.events`, 'utf-8');
  } catch {
    return null;
  }
  for (const raw of text.split('\n')) {
    const parts = raw.trim().split(/\s+/);
    if (parts.length < 2) continue;
    if (parts[0] !== 'oom_kill') continue;
    const value = Number(parts[1]);
    if (Number.isInteger(value)) return value;
  }
  return null;
}

/**
 * 把宿主绝对路径换算成 **统一层级路径**（oomd 打印的那种：`/user.slice/…/stratix-worker-x`）。
 * @returns 统一层级路径；换算不出 ⇒ null。
 */
export function toUnifiedCgroupPath(
  cgroupMountPath: string,
  cgroupRoot: string = OOMD_CGROUP_ROOT
): string | null {
  if (!cgroupMountPath.startsWith(cgroupRoot)) return null;
  const rest = cgroupMountPath.slice(cgroupRoot.length);
  if (rest.length === 0) return null;
  return rest.startsWith('/') ? rest : `/${rest}`;
}

/**
 * 在一行 journal 里找 oomd 的击杀行，并取出它指名的 cgroup 路径。
 * @returns cgroup 路径；这行不是击杀行 ⇒ null。
 */
export function parseOomdKillLine(line: string): string | null {
  for (const pattern of OOMD_KILL_PATTERNS) {
    const matched = pattern.exec(line);
    const path = matched?.groups?.['path'];
    if (path !== undefined && path.length > 0) return path;
  }
  return null;
}

/**
 * 这行 oomd 击杀行说的**是不是本 worker 组**。
 * 口径：统一层级路径**逐字相等**算命中；否则退一步按**组名**（basename）比对
 *   （oomd 打印的路径形态随 systemd 版本变过，逐字相等不总是成立）。
 */
export function oomdKillLineTargetsGroup(
  line: string,
  unifiedCgroupPath: string | null,
  groupName: string
): boolean {
  const marked = parseOomdKillLine(line);
  if (marked === null) return false;
  if (unifiedCgroupPath !== null && marked === unifiedCgroupPath) return true;
  const markedName = marked.split('/').filter((part) => part.length > 0).pop() ?? '';
  return markedName.length > 0 && markedName === groupName;
}

/** 组名（basename）。 */
function groupNameOf(cgroupMountPath: string): string {
  return cgroupMountPath.split('/').filter((part) => part.length > 0).pop() ?? '';
}

/** 摘录一行（过长就截并标明）。 */
function excerptOf(line: string): string {
  const text = line.trim();
  return text.length <= OOMD_EXCERPT_MAX_CHARS
    ? text
    : `${text.slice(0, OOMD_EXCERPT_MAX_CHARS)}…（本行超长，已截）`;
}

// ============================================================================
// 生产实现：探针
// ============================================================================

/** 探针的构造参数。 */
export interface OomdKillEvidenceProbeOptions {
  /** 子进程工厂（拉 journalctl 用；走**注入的**工厂 ⇒ 单测不拉真命令）。 */
  readonly factory: ProcessFactory;
  /** cgroup v2 挂载根（缺省 `/sys/fs/cgroup`）。 */
  readonly cgroupRoot?: string;
  /** 日志口（留痕用；缺省静默）。 */
  readonly logger?: (line: string) => void;
  /** journal 命令的有界等待（ms；缺省 {@link OOMD_JOURNAL_TIMEOUT_MS}）。 */
  readonly timeoutMs?: number;
  /** journal 读到的最大行数（缺省 {@link OOMD_JOURNAL_MAX_LINES}）。 */
  readonly maxLines?: number;
  /** 读 `memory.events` 的口（单测注入）。 */
  readonly readOomKillCount?: (cgroupMountPath: string) => number | null;
}

/**
 * 造**真实**的 oomd 取证探针（读 cgroup 事实 + 拉 journalctl）。
 *
 * why 走**注入的 ProcessFactory**：本目录的铁律是「子进程一律走注入的 ProcessFactory」
 *   （transport.ts 的禁止事项②）—— 取证命令也不例外（单测注入假工厂照样能测这条路径）。
 */
export function createOomdKillEvidenceProbe(
  options: OomdKillEvidenceProbeOptions
): OomdKillEvidenceProbe {
  const logger = options.logger ?? ((): void => { /* 缺省静默 */ });
  const cgroupRoot = options.cgroupRoot ?? OOMD_CGROUP_ROOT;
  const timeoutMs = options.timeoutMs ?? OOMD_JOURNAL_TIMEOUT_MS;
  const maxLines = options.maxLines ?? OOMD_JOURNAL_MAX_LINES;
  const readOomKillCount = options.readOomKillCount ?? readCgroupOomKillCount;

  /** 拉 journalctl（有界）⇒ 交回 stdout 的行。 */
  const readJournalLines = async (
    since: number,
    until: number
  ): Promise<{ readonly lines: readonly string[]; readonly error: string | null }> => {
    let handle: ReturnType<ProcessFactory>;
    try {
      handle = options.factory(
        'journalctl',
        [
          '--no-pager',
          '-q',
          '--output=short-precise',
          // 只看 systemd-oomd 自己的日志（窗口可能很长 ⇒ 不拉全量 journal）。
          '_COMM=systemd-oomd',
          '--since',
          `@${Math.floor(since / 1000)}`,
          '--until',
          `@${Math.floor(until / 1000)}`,
        ],
        {}
      );
    } catch (error) {
      return { lines: [], error: describeError(error) };
    }
    const lines: string[] = [];
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<'timeout'>((resolve) => {
      timer = setTimeout(() => resolve('timeout'), timeoutMs);
    });
    const pump = (async (): Promise<void> => {
      for await (const line of handle.stdout) {
        if (lines.length >= maxLines) break;
        lines.push(line);
      }
    })();
    const outcome = await Promise.race([pump.then(() => 'done' as const), timeout]);
    if (timer !== undefined) clearTimeout(timer);
    if (outcome === 'timeout') {
      try {
        handle.killTree('SIGKILL');
      } catch {
        // 杀不掉也不该把取证带崩（取证是增强，不是依赖）。
      }
      return { lines, error: `journalctl 超时（${timeoutMs}ms）` };
    }
    return { lines, error: null };
  };

  return {
    async collect(query: OomdKillEvidenceQuery): Promise<OomdKillEvidence> {
      const notes: string[] = [];
      const unifiedPath = toUnifiedCgroupPath(query.cgroupMountPath, cgroupRoot);
      const groupName = groupNameOf(query.cgroupMountPath);

      // —— ① worker cgroup 的 memory.events ——
      let oomKillCount: number | null = null;
      try {
        oomKillCount = readOomKillCount(query.cgroupMountPath);
      } catch (error) {
        notes.push(`读 memory.events 失败：${describeError(error)}`);
      }
      if (oomKillCount === null) notes.push('cgroup memory.events 读不到（oom_kill 计数不可知）');
      else notes.push(`cgroup memory.events oom_kill=${oomKillCount}`);

      // —— ② journal 里的 oomd 击杀行 ——
      const journal = await readJournalLines(query.since, query.until);
      let excerpt: string | null = null;
      for (const line of journal.lines) {
        if (!oomdKillLineTargetsGroup(line, unifiedPath, groupName)) continue;
        excerpt = excerptOf(line);
        break;
      }
      if (excerpt !== null) {
        const evidence: OomdKillEvidence = {
          verdict: 'oomd-pressure-kill',
          conclusion: '',
          oomKillCount,
          journalExcerpt: excerpt,
          notes,
        };
        return { ...evidence, conclusion: formatOomdKillConclusion(evidence) };
      }
      if (journal.error !== null) notes.push(`journal 不可查：${journal.error}`);
      else notes.push('journal 窗口内无 systemd-oomd 击杀行');

      // —— ③ 判定 ——
      if (oomKillCount !== null && oomKillCount > 0) {
        const evidence: OomdKillEvidence = {
          verdict: 'kernel-oom-kill',
          conclusion: '',
          oomKillCount,
          journalExcerpt: null,
          notes,
        };
        return { ...evidence, conclusion: formatOomdKillConclusion(evidence) };
      }
      const unavailable = oomKillCount === null && journal.error !== null;
      const evidence: OomdKillEvidence = {
        verdict: unavailable ? 'unavailable' : 'no-oom-kill',
        conclusion: '',
        oomKillCount,
        journalExcerpt: null,
        notes,
      };
      logger(`[worker-oomd] 取证 verdict=${evidence.verdict} cgroup=${query.cgroupMountPath}`);
      return { ...evidence, conclusion: formatOomdKillConclusion(evidence) };
    },
  };
}

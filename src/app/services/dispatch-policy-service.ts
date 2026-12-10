/**
 * 文件职责：调度策略服务 —— <dataDir>/dispatch-policy.json 的读取与校验后落盘，外加
 *   <dataDir>/dispatch-policy-audit.jsonl 审计账本（只追加，一次改动一行 { at, actor, reason, diff }）。
 *   副驾经 MCP 工具改策略（DESIGN §6：改之前回显 diff、每次修改进审计）落在这里；文件坏了就降级为
 *   默认策略并打日志 —— 一份坏配置不该让调度停摆。
 * 输入：dataDir；想写入的策略（unknown，先过 validatePolicy）；谁改的、为什么改；可注入的时钟与告警口。
 * 输出：DispatchPolicyService —— get()（现在生效的策略与来路）/ preview()（set 的干跑：同样的校验与
 *   diff，零写入）/ set()（校验 → 写盘 → 追加审计行）。
 * 禁止事项：
 *   1. 落盘不过校验 —— set / preview 的第一步都是 validatePolicy，不合法的策略连 diff 都不算；
 *   2. 改写 / 截断审计账本 —— 只追加；审计行写不进去就把策略文件原样退回（没有审计行的改动不算数）；
 *   3. 盲写 —— 现有文件读不出来（权限 / 不是普通文件 / 超过大小上限）时 set 报 io，不拿新策略盖掉读不到的东西；
 *   4. 中间让出 —— 全程同步、没有 await，两次 set 天然一前一后，不会交错写坏文件；
 *   5. 缓存读到的策略 —— 每次调用都重新读盘，人手改了文件立刻生效；
 *   6. 在这里做业务判断（这份策略好不好）—— 只管形状合法、落盘、记账；怎么执行是调度泵的事。
 */

import { randomUUID } from 'crypto';
import fs from 'fs';
import path from 'path';

import {
  defaultPolicy,
  diffPolicy,
  formatPolicyIssues,
  validatePolicy,
  type DispatchPolicy,
  type DispatchPolicyChange,
  type DispatchPolicyIssue,
} from '../../core/dispatch-policy';

export const DISPATCH_POLICY_FILE_NAME = 'dispatch-policy.json';
export const DISPATCH_POLICY_AUDIT_FILE_NAME = 'dispatch-policy-audit.jsonl';

/**
 * 策略文件的读写上限。合法策略带缩进序列化后有硬上界 —— 池 / 类别 / 名单条数各不超过 64、
 * 池名不超过 40 位、其余名字不超过 64 码点 —— 各项顶格时实测 1,940,364 字节（约 194 万），上限是它的两倍；
 * 所以过了校验的策略一定能写进去、也一定能读回来。超过这个数的一定不是本服务写的文件，
 * 按坏文件处理，不读进内存。
 */
export const DISPATCH_POLICY_FILE_MAX_BYTES = 4 * 1024 * 1024;

/** 审计行里 actor / reason 的码点上限。 */
export const DISPATCH_POLICY_MAX_ACTOR_CODE_POINTS = 100;
export const DISPATCH_POLICY_MAX_REASON_CODE_POINTS = 500;

/** 降级说明里最多逐条列几处校验问题（其余只报条数）：这句话会原样进工具回执，不能撑爆上下文。 */
const MAX_PROBLEM_ISSUES = 5;

export type DispatchPolicyErrorCode = 'invalid_policy' | 'invalid_meta' | 'io';

export class DispatchPolicyError extends Error {
  readonly code: DispatchPolicyErrorCode;
  /** 逐字段的问题清单（只有 invalid_policy 带；其余为空数组）。 */
  readonly issues: readonly DispatchPolicyIssue[];

  constructor(
    code: DispatchPolicyErrorCode,
    message: string,
    issues: readonly DispatchPolicyIssue[] = []
  ) {
    super(message);
    this.name = 'DispatchPolicyError';
    this.code = code;
    this.issues = issues;
  }
}

/** 谁改的、为什么改 —— 原样进审计行。 */
export interface DispatchPolicySetMeta {
  readonly actor: string;
  readonly reason: string;
}

/** 审计账本的一行。 */
export interface DispatchPolicyAuditEntry {
  /** 写入时刻（epoch 毫秒）。 */
  readonly at: number;
  readonly actor: string;
  readonly reason: string;
  /** 这次改了什么（改之前 → 改之后），与预览回给副驾的 diff 是同一份。 */
  readonly diff: readonly DispatchPolicyChange[];
}

/** 现在生效的策略从哪来。 */
export type DispatchPolicySource =
  /** 落盘的那份。 */
  | 'file'
  /** 还没有文件，用的是缺省策略。 */
  | 'default'
  /** 文件坏了，降级用的缺省策略。 */
  | 'degraded';

export interface DispatchPolicySnapshot {
  readonly policy: DispatchPolicy;
  readonly source: DispatchPolicySource;
  /** 降级的原因（source 为 degraded 时有内容，其余为 null）。 */
  readonly problem: string | null;
}

/** 预览与落盘共用的结果：校验通过并规范化后的策略、改之前生效的策略、差异清单。 */
export interface DispatchPolicyOutcome {
  readonly policy: DispatchPolicy;
  /** 改之前生效的策略（与 get() 同一口径：文件坏了时是降级后的缺省策略）。 */
  readonly previous: DispatchPolicy;
  readonly diff: readonly DispatchPolicyChange[];
  /** 改之前生效的策略从哪来（取值同 DispatchPolicySnapshot.source）。 */
  readonly previousSource: DispatchPolicySource;
  /** 改之前的降级原因（previousSource 为 degraded 时有内容，其余为 null）。 */
  readonly problem: string | null;
}

export interface DispatchPolicyService {
  /** 现在生效的策略与来路。坏文件降级为默认策略并告警，不抛。 */
  get(): DispatchPolicySnapshot;
  /** set 的干跑：同样的校验、同样的 diff、同样的报错，零写入。 */
  preview(next: unknown, meta: DispatchPolicySetMeta): DispatchPolicyOutcome;
  /** 先校验，再写盘，再追加审计行 `{ at, actor, reason, diff }`。 */
  set(next: unknown, meta: DispatchPolicySetMeta): DispatchPolicyOutcome;
}

export interface DispatchPolicyServiceOptions {
  readonly dataDir: string;
  readonly now?: () => number;
  /** 告警口（缺省 console.warn）；单测注入收集。 */
  readonly warn?: (message: string) => void;
}

/** 策略文件在磁盘上的现状。 */
type PolicyFile =
  /** 还没有这个文件。 */
  | { readonly kind: 'absent' }
  /** 合法策略。bytes 是磁盘上的原始字节（审计写失败时原样写回）。 */
  | { readonly kind: 'valid'; readonly bytes: Buffer; readonly policy: DispatchPolicy }
  /** 有文件但不合法（不是 JSON / 校验不过）。 */
  | { readonly kind: 'invalid'; readonly bytes: Buffer; readonly detail: string }
  /** 读不出来（权限 / 不是普通文件 / 超过大小上限）。只有 get() 会走到这一支 —— set 遇到它直接报 io。 */
  | { readonly kind: 'unreadable'; readonly detail: string };

type WritablePolicyFile = Exclude<PolicyFile, { readonly kind: 'unreadable' }>;

interface PreparedChange {
  readonly state: WritablePolicyFile;
  readonly meta: DispatchPolicySetMeta;
  /** 新策略序列化后的字节（带缩进与结尾换行）。 */
  readonly bytes: Buffer;
  readonly outcome: DispatchPolicyOutcome;
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function codePointLength(text: string): number {
  return [...text].length;
}

/** 压成单行并截断：JSON 解析器的报错会带一段文件原文（可能有换行），不能原样进日志。 */
function singleLine(text: string): string {
  const collapsed = text.replace(/\s+/gu, ' ').trim();
  return collapsed.length <= 200 ? collapsed : `${collapsed.slice(0, 200)}…`;
}

/** 校验问题挑前几条拼成一句话；后面的只报条数。 */
function describeIssues(errors: readonly DispatchPolicyIssue[]): string {
  const shown = errors.slice(0, MAX_PROBLEM_ISSUES);
  const hidden = errors.length - shown.length;
  return hidden === 0
    ? formatPolicyIssues(shown)
    : `${formatPolicyIssues(shown)}；另有 ${hidden} 条没有列出（先改上面这些）`;
}

function validateMeta(meta: DispatchPolicySetMeta): DispatchPolicySetMeta {
  const actor = typeof meta.actor === 'string' ? meta.actor.trim() : '';
  const reason = typeof meta.reason === 'string' ? meta.reason.trim() : '';
  if (actor === '' || codePointLength(actor) > DISPATCH_POLICY_MAX_ACTOR_CODE_POINTS) {
    throw new DispatchPolicyError(
      'invalid_meta',
      `actor 要是 1–${DISPATCH_POLICY_MAX_ACTOR_CODE_POINTS} 码点的一句话（审计行里记「谁改的」）`
    );
  }
  if (reason === '' || codePointLength(reason) > DISPATCH_POLICY_MAX_REASON_CODE_POINTS) {
    throw new DispatchPolicyError(
      'invalid_meta',
      `reason 要是 1–${DISPATCH_POLICY_MAX_REASON_CODE_POINTS} 码点的一句话（审计行里记「为什么改」）`
    );
  }
  return { actor, reason };
}

/** 文件文本 → 合法的策略，或「哪里不对」的一句话。 */
function inspectPolicyText(text: string):
  | { readonly ok: true; readonly policy: DispatchPolicy }
  | { readonly ok: false; readonly detail: string } {
  let input: unknown;
  try {
    input = JSON.parse(text);
  } catch (error) {
    return { ok: false, detail: `不是合法 JSON（${singleLine(describe(error))}）` };
  }
  const validation = validatePolicy(input);
  if (validation.ok) return { ok: true, policy: validation.policy };
  return { ok: false, detail: `不是合法策略：${describeIssues(validation.errors)}` };
}

function snapshotOf(state: PolicyFile): DispatchPolicySnapshot {
  if (state.kind === 'valid') return { policy: state.policy, source: 'file', problem: null };
  if (state.kind === 'absent') return { policy: defaultPolicy(), source: 'default', problem: null };
  return {
    policy: defaultPolicy(),
    source: 'degraded',
    problem: `调度策略文件${state.detail}，已降级为默认策略`,
  };
}

export function createDispatchPolicyService(options: DispatchPolicyServiceOptions): DispatchPolicyService {
  const now = options.now ?? ((): number => Date.now());
  const warn = options.warn ?? ((message: string): void => {
    console.warn(`[dispatch-policy] ${message}`);
  });
  const policyPath = path.join(options.dataDir, DISPATCH_POLICY_FILE_NAME);
  const auditPath = path.join(options.dataDir, DISPATCH_POLICY_AUDIT_FILE_NAME);

  /** 上一次告警过（或确认过没问题）的原因。同一个坏文件反复读只告警一次，内容换了再报。 */
  let lastDetail: string | null = null;

  const report = (detail: string | null): void => {
    if (detail === lastDetail) return;
    lastDetail = detail;
    if (detail !== null) warn(`调度策略文件（${policyPath}）${detail}，已降级为默认策略`);
  };

  /** 读现状。读不出来（不是 ENOENT）抛 io —— 调用方决定是降级还是停手。 */
  const readPolicyFile = (): WritablePolicyFile => {
    let bytes: Buffer;
    try {
      const stat = fs.statSync(policyPath);
      if (!stat.isFile() || stat.size > DISPATCH_POLICY_FILE_MAX_BYTES) {
        throw new DispatchPolicyError(
          'io',
          stat.isFile()
            ? `调度策略文件有 ${stat.size} 字节，超过 ${DISPATCH_POLICY_FILE_MAX_BYTES} 字节上限，没有读`
            : '调度策略文件不是普通文件，没有读'
        );
      }
      bytes = fs.readFileSync(policyPath);
    } catch (error) {
      if (error instanceof DispatchPolicyError) throw error;
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { kind: 'absent' };
      throw new DispatchPolicyError('io', `读调度策略文件失败：${describe(error)}`);
    }
    const inspected = inspectPolicyText(bytes.toString('utf8'));
    return inspected.ok
      ? { kind: 'valid', bytes, policy: inspected.policy }
      : { kind: 'invalid', bytes, detail: inspected.detail };
  };

  /** 临时文件 + rename：任何时刻磁盘上要么是旧文件、要么是新文件，没有写了一半的中间态。 */
  const writePolicyBytes = (bytes: Buffer): void => {
    const temporary = `${policyPath}.${process.pid}.${randomUUID()}.tmp`;
    try {
      fs.mkdirSync(path.dirname(policyPath), { recursive: true });
      fs.writeFileSync(temporary, bytes, { flag: 'wx' });
      fs.renameSync(temporary, policyPath);
    } catch (error) {
      throw new DispatchPolicyError('io', `写调度策略文件失败：${describe(error)}`);
    } finally {
      try {
        if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
      } catch {
        // 清理临时文件失败不影响结果（rename 成功时它已不存在）。
      }
    }
  };

  /** 审计行写不进去时把策略文件退回改之前的样子（字节原样；原来没有文件就删掉）。 */
  const restorePolicyFile = (state: WritablePolicyFile): void => {
    if (state.kind === 'absent') {
      fs.unlinkSync(policyPath);
      return;
    }
    writePolicyBytes(state.bytes);
  };

  /** preview 与 set 共用的前半段：校验 → 读现状 → 算 diff。到这里为止零写入。 */
  const prepare = (next: unknown, rawMeta: DispatchPolicySetMeta): PreparedChange => {
    const validation = validatePolicy(next);
    if (!validation.ok) {
      throw new DispatchPolicyError(
        'invalid_policy',
        `调度策略不合法，没有落盘：${formatPolicyIssues(validation.errors)}`,
        validation.errors
      );
    }
    const meta = validateMeta(rawMeta);
    const bytes = Buffer.from(`${JSON.stringify(validation.policy, null, 2)}\n`, 'utf8');
    if (bytes.byteLength > DISPATCH_POLICY_FILE_MAX_BYTES) {
      throw new DispatchPolicyError(
        'invalid_policy',
        `调度策略落盘后会有 ${bytes.byteLength} 字节，超过 ${DISPATCH_POLICY_FILE_MAX_BYTES} 字节上限`
      );
    }
    // 读不出来时让 io 往上抛：读不到现有文件就不写，免得盖掉一份可能还能救的配置。
    const state = readPolicyFile();
    const current = snapshotOf(state);
    return {
      state,
      meta,
      bytes,
      outcome: {
        policy: validation.policy,
        previous: current.policy,
        previousSource: current.source,
        problem: current.problem,
        diff: diffPolicy(current.policy, validation.policy),
      },
    };
  };

  return {
    get() {
      let state: PolicyFile;
      try {
        state = readPolicyFile();
      } catch (error) {
        // 读不出来也算坏文件：get 是在问「现在生效的是什么」，回缺省策略并说明原因，不抛。
        state = { kind: 'unreadable', detail: `读不出来（${describe(error)}）` };
      }
      report(state.kind === 'valid' || state.kind === 'absent' ? null : state.detail);
      return snapshotOf(state);
    },

    preview(next, meta) {
      const { state, outcome } = prepare(next, meta);
      report(state.kind === 'invalid' ? state.detail : null);
      return outcome;
    },

    set(next, rawMeta) {
      const { state, meta, bytes, outcome } = prepare(next, rawMeta);
      report(state.kind === 'invalid' ? state.detail : null);
      writePolicyBytes(bytes);
      const entry = { at: now(), actor: meta.actor, reason: meta.reason, diff: outcome.diff };
      try {
        fs.appendFileSync(auditPath, `${JSON.stringify(entry)}\n`, { encoding: 'utf8', flag: 'a' });
      } catch (error) {
        let rollback = '策略文件已退回改之前的样子，这次改动不算数';
        try {
          restorePolicyFile(state);
        } catch (rollbackError) {
          rollback = `回滚也失败了（${describe(rollbackError)}）：磁盘上的策略文件与审计账本可能对不上，请人工核对`;
        }
        throw new DispatchPolicyError(
          'io',
          `写调度策略审计失败：${describe(error)}；${rollback}`
        );
      }
      report(null);
      return outcome;
    },
  };
}

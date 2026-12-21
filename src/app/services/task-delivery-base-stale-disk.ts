/**
 * 文件职责：**基线漂移复核工作区的磁盘空间预检**（@since task_1797859118148_32 ·
 *   事故 task_1797854261305_14 复核链）—— 建复核 worktree **之前**判定「落点装不装得下」。
 *
 * 事故形状（2026-12-21 晚班，task_1797854261305_14）：
 *   复核的临时 worktree 落 `os.tmpdir()`（tmpfs 32G）；同一时刻 m25 验证并发在跑、
 *   `/tmp` 已积 25G 残留、jest cache 共写，tmpfs 余量被压到仓检出体积（2.7G）以下；
 *   `git worktree add` **部分写入失败**（stderr 数十条 unable to write file），
 *   门禁只能落 `base_stale_unavailable`、reason 是裸 git 报错串 —— 判不出磁盘满，
 *   「复核判不了」的真实原因（磁盘满）对读报告的人不可见。
 *
 * 缺口与修补（只补输入端健壮性，不改 G2 判定语义）：
 *   ① **预检**：建 worktree 前查落点可用空间与仓检出估算体积；不足 ⇒ 判不出「装不下」
 *      的结论不下，先换盘（可配置持久盘路径）或明确拒绝（给清理线索）；
 *   ② **归类**：worktree add 失败 stderr 命中 ENOSPC / No space left 时，reason 写人话
 *      （磁盘满 + 当时余量读数 + 建议清理对象），不再是裸 git 报错串。
 *
 * why 本文件**零 import**（纯契约面 + 纯函数判据）：与 `./task-delivery-base-stale.ts`
 *   同一纪律 —— 分类码与人话要能被任何一侧引用（包括客户端静态 import 图上的链）；
 *   真正跑 `df` / 探测空间的那部分在 `task-delivery-base-stale-node.ts`。
 */

/** 分类码：复核落点空间不足、且没有可用的换盘落点 —— 明确拒绝，不给「半途 ENOSPC」的机会。 */
export const BASE_STALE_DISK_SHORT_CODE = 'disk_short';

/**
 * 复核落点换盘的部署环境变量名（@since task_1797867045533_62）：非空 ⇒ 作为 tmpdir 之后的
 *   第二候选落点（持久盘）。导出常量而非裸字符串：实现（-node 读 env）与清理线索
 *   （`describeDiskShort` 的人话提示）引用同一份 —— 运维照着人话里的名字配，配了就生效，
 *   不靠两处字符串恰好同步。
 * why 部署机属性命名（非 STRATIX_ 前缀）：盘在哪、多大是部署机的事，与 Stratix 运行时行为无关。
 */
export const BASE_STALE_FALLBACK_ROOT_ENV = 'BASE_STALE_FALLBACK_ROOT';

/** 磁盘满失败的 stderr 命中词表（跨语言/跨工具的最小公共集，大小写不敏感）。 */
const ENOSPC_PATTERNS: readonly RegExp[] = [
  /\bENOSPC\b/i,
  /no space left on device/i,
  /磁盘满/,
  /空间不足/,
  /设备上没有空间/,
];

/** 预检的入参（探测函数可注入 —— 契约测试不真塞盘）。 */
export interface BaseStaleDiskPrecheckInput {
  /** 仓检出估算体积（KB）—— `git ls-tree -r -l` 首列 blob 尺寸求和 + 1KB/文件开销。 */
  readonly requiredKb: number;
  /** 落点候选（按序尝试）：[0] 是缺省落点（os.tmpdir()），其余是配置的换盘持久盘路径。 */
  readonly roots: readonly string[];
  /** 落点可用空间探测（生产实现包 `df -k -P`；测试注入假读数）。 */
  readonly statFreeKb: (root: string) => Promise<number | null>;
  /** 估算体积的安全倍率（缺省 1.5：worktree 要写 index/checkout + merge 另一轮写入）。 */
  readonly safetyMultiplier?: number;
}

/** 预检判定（三种出口，互斥）。 */
export type BaseStaleDiskPrecheckDecision =
  | {
      /** 缺省落点（os.tmpdir()）装得下 —— 按原路径继续，行为与历史版本一致。 */
      readonly verdict: 'use-default';
      readonly root: string;
      readonly availableKb: number;
    }
  | {
      /** 缺省落点装不下、换盘落点装得下 —— 换到持久盘继续（不拒绝、不半途 ENOSPC）。 */
      readonly verdict: 'use-fallback';
      readonly root: string;
      readonly availableKb: number;
      /** 缺省落点当时的余量（人话里给对照）。 */
      readonly defaultAvailableKb: number | null;
    }
  | {
      /** 所有落点都装不下 —— 明确拒绝（附清理线索），不做一半再炸。 */
      readonly verdict: 'reject';
      readonly requiredKb: number;
      /** 逐落点的余量读数（给清理线索：哪里满了、差多少）。 */
      readonly candidates: readonly { root: string; availableKb: number | null }[];
    };

/**
 * 预检判定（纯函数）：按落点候选序逐个判「可用空间 ≥ 估算体积 × 安全倍率」。
 *
 * 判据（不做隐式聪明事）：
 *   - 探测失败（availableKb=null）⇒ 该落点**不采信也不拒绝**：跳过换下一个；
 *     所有落点都探不明 ⇒ 走 `use-default`（维持历史行为：空间探不明时照旧建、
 *     失败由②的 stderr 归类兜住）—— 预检只在**判得出来**时收窄行为。
 *   - 余量足 ⇒ 用它（缺省落点优先，所以「平时」行为不变）。
 *   - 全都不足 ⇒ `reject`（附逐落点读数，人话里给清理线索）。
 */
/** 预检缺省安全倍率（导出：报告与测试引用同一常量，不复制第二份）。 */
export const DISK_PRECHECK_DEFAULT_SAFETY_MULTIPLIER = 1.5;

export function decideDiskPrecheck(input: BaseStaleDiskPrecheckInput): Promise<BaseStaleDiskPrecheckDecision> {
  const multiplier = input.safetyMultiplier ?? DISK_PRECHECK_DEFAULT_SAFETY_MULTIPLIER;
  const required = Math.max(1, Math.ceil(input.requiredKb * multiplier));
  const probe = async (root: string): Promise<number | null> => {
    try {
      return await input.statFreeKb(root);
    } catch {
      return null;
    }
  };
  return (async () => {
    const readings: { root: string; availableKb: number | null }[] = [];
    for (const root of input.roots) {
      const availableKb = await probe(root);
      readings.push({ root, availableKb });
      if (availableKb === null) continue;
      if (availableKb >= required) {
        if (root === input.roots[0]) return { verdict: 'use-default', root, availableKb };
        return {
          verdict: 'use-fallback',
          root,
          availableKb,
          defaultAvailableKb: readings[0]?.availableKb ?? null,
        };
      }
    }
    // 全部落点都判不出「装得下」：
    //   - 有读数且都判了不足 ⇒ reject（明确拒绝 + 清理线索）；
    //   - 一个读数都没有（全探失败/没有落点）⇒ 维持历史行为（use-default），
    //     失败由 worktree add 的 stderr 归类兜住 —— 预检不在探不明时瞎拒。
    const measured = readings.filter((entry) => entry.availableKb !== null);
    if (measured.length === 0) {
      const fallbackRoot = input.roots[0] ?? '';
      return fallbackRoot.length > 0
        ? { verdict: 'use-default', root: fallbackRoot, availableKb: 0 }
        : { verdict: 'reject', requiredKb: required, candidates: readings };
    }
    return { verdict: 'reject', requiredKb: required, candidates: readings };
  })();
}

/**
 * 磁盘满的人话一行：命中 ENOSPC 词表时给出「哪里满、差多少、建议清什么」；
 *   不命中返回 null（调用方维持裸 git 报错串 —— 不把别的失败误标成磁盘满）。
 */
export function describeDiskShort(
  stderr: string,
  reading: { requiredKb: number; candidates: readonly { root: string; availableKb: number | null }[] },
): string | null {
  const hit = ENOSPC_PATTERNS.some((pattern) => pattern.test(stderr));
  if (!hit) return null;
  const readings = reading.candidates
    .map((entry) => `${entry.root} 可用 ${formatKb(entry.availableKb)}`)
    .join('，');
  return `复核工作区落点磁盘满（ENOSPC）：git worktree add 写不进去。当时空间读数——${readings}；` +
    `复核工作区约需 ${formatKb(reading.requiredKb)}。建议清理对象：/tmp 下 stratix-base-stale-* ` +
    `与 stratix-worktree-* 残留、jest/husky 缓存（/tmp 为 tmpfs 时重启即清）、` +
    `以及交付工作区里未跟踪的大文件；或设置 ${BASE_STALE_FALLBACK_ROOT_ENV}=<持久盘路径> ` +
    `换落点后重跑复核。`;
}

/** KB 的人话格式（无读数显式说探不到，不写 0B 冒充）。 */
function formatKb(kb: number | null): string {
  if (kb === null) return '读不到';
  if (kb >= 1024 * 1024) return `${(kb / 1024 / 1024).toFixed(1)}GB`;
  if (kb >= 1024) return `${(kb / 1024).toFixed(1)}MB`;
  return `${kb}KB`;
}

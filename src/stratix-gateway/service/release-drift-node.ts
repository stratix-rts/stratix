/**
 * 文件职责：**发版漂移只读探针**（@since task_1797886721654_14）—— 运行中实例的提交
 *   vs origin/master 的落后合并清单（发版漂移可观测的只读查询面）。
 *
 * 事故背景（2026-12-22 实证）：04:18 实例重启到 aaa92507 后 30 分钟内 master 又并了
 *   m78-R2.1(078b9a21) 与 m45(5f32c790)，运行实例落后 2 合并；父会话只能手 curl
 *   /api/health 对照 git log 才发现 —— 「合并后第一空窗换新版」这条纪律没有产品支撑，
 *   漂移不可见就会带旧语义派新单。本探针把这项事实做成**可查询的面**（不自动做任何事）。
 *
 * 输入：运行中实例的提交（与 health.commit **同源** —— 组合根 captureRuntimeIdentity
 *   那一份，见 stratix-gateway/index.ts:323 与 :370）+ 本仓检出目录。
 * 输出：`ReleaseDriftOutcome`（成功给快照 / 失败给可读死因，不抛裸异常）。
 *
 * 边界（红线）：
 *   1. **只读 git**：只用 `rev-parse` / `merge-base --is-ancestor` / `log` 三类只读命令 ——
 *      **绝不 fetch**（fetch 会改远端追踪引用 ⇒ 越界）、绝不 push / merge / checkout / reset。
 *      代价要说清楚：基线取的是**本地已知的**远端追踪引用（上次 fetch 时的状态），
 *      不是远端实时状态；想知道远端实时 ⇒ 人工 fetch，本探针不代劳。
 *   2. **不自动重启**：漂移只报，不动进程 —— 执行面归 stratix_release_deploy。
 *   3. **有上限**：落后合并清单最多回 20 条（超出置 truncated 标注），不是无限增长。
 *   4. **不造默认值**：拿不到基线（仓库没有 master 引用）/ 拿不到实例提交 ⇒ 如实报失败，
 *      绝不回「清单为空 + count=0」冒充「同步」。
 *   5. **不重复造轮子**：基线引用的「就新者胜」口径与交付门禁基线漂移复核同源
 *      （src/app/services/task-delivery-base-stale-node.ts 的 INTEGRATION_REFS /
 *      resolveIntegrationHead），但**不复用那份实现**（那在 app 层，本包不引 app 依赖），
 *      这里独立落一份窄口径并把口径写进回执（origin_master_source 键可自证）。
 *
 * @since task_1797886721654_14
 */

import { execFile } from 'child_process';

/** 落后合并清单上限（回执最多回这么多条；超出置 truncated 标注 —— 宁可标注残缺，不冒充全景）。 */
export const RELEASE_DRIFT_MERGE_LIMIT = 20;

/**
 * 集成分支候选引用（字面量联合 —— 回执的 origin_master_source 键直接用它，来源可自证）。
 */
type IntegrationRef = 'refs/remotes/origin/master' | 'refs/heads/master';

/**
 * 集成分支候选引用（就新者胜 —— 与交付门禁基线漂移复核同口径）。
 * why 两条都探：本地 master 常比 origin/master 新（本地合并不 push ⇒ 追踪引用陈旧），
 *   只认 origin/master 会漏掉「修复就在本地 master 上」的漂移。
 */
const INTEGRATION_REFS: readonly IntegrationRef[] = ['refs/remotes/origin/master', 'refs/heads/master'];

/** 单次 git 调用超时（20s —— 与交付门禁的 git 口径同量级；超时报失败，不挂死请求）。 */
const GIT_TIMEOUT_MS = 20_000;

/** git 调用输出上限（16MB）—— 落后清单再长也不许把内存吃穿。 */
const GIT_MAX_BUFFER = 16 * 1024 * 1024;

/** 一条落后合并（短 sha + subject 摘要）。 */
export interface ReleaseDriftMerge {
  /** 短 sha（git log 的 %h 口径）。 */
  readonly sha: string;
  /** subject 摘要（一行；git log 的 %s 口径）。 */
  readonly subject: string;
}

/**
 * 漂移快照（回执形状）。
 *
 * why 七键全是非空且恒在：compact 投影会**丢掉 null 值的键**
 * （src/stratix-gateway/mcp/compact.ts:29-68）—— 若这里用 null 表示「不可知」，
 * 投影后键会整个消失，调用方拿到两份形状不同的回执。这里改成「不可知 ⇒ 探针报失败，
 * 不出快照」，成功路径的形状恒定。
 */
export interface ReleaseDriftSnapshot {
  /** 运行中实例的提交（全量 sha；与 health.commit 同源）。 */
  readonly runtime_commit: string;
  /** 基线提交（全量 sha；就新者胜后的那条引用的头）。 */
  readonly origin_master_commit: string;
  /** 基线取自哪条引用（refs/remotes/origin/master 或 refs/heads/master）—— 让「就新者胜」可自证。 */
  readonly origin_master_source: IntegrationRef;
  /** 落后的合并提交数（清单口径的**全量**计数 —— 清单被上限裁过时计数仍是真数）。 */
  readonly behind_merge_count: number;
  /** 落后合并清单（最多 20 条；近的在前）。 */
  readonly behind_merges: readonly ReleaseDriftMerge[];
  /** 清单是否被上限裁过（true ⇒ 计数是全量、清单是近 20 条）。 */
  readonly behind_merges_truncated: boolean;
  /** 实例提交与基线提交是否逐字相同（true ⇒ 完全同步）。 */
  readonly in_sync: boolean;
}

/** 探针失败死因（工具层据此给 internal_error 的可读文案；不新增错误码）。 */
export type ReleaseDriftFailureReason =
  /** 实例运行提交不可知（既没 STRATIX_GIT_COMMIT，也不是 git 检出）。 */
  | 'runtime_commit_unknown'
  /** 仓库里没有 master 引用 —— 没有可比对的基线。 */
  | 'baseline_ref_missing'
  /** 实例运行提交不在本仓库里 —— 区间查不了。 */
  | 'runtime_commit_not_in_repo'
  /** git 只读命令本身失败（探针异常）。 */
  | 'git_probe_failed';

/** 探针结局（成功给快照 / 失败给死因 —— 不抛裸异常，工具层直接投影成失败信封）。 */
export type ReleaseDriftOutcome =
  | { readonly ok: true; readonly snapshot: ReleaseDriftSnapshot }
  | {
      readonly ok: false;
      readonly reason: ReleaseDriftFailureReason;
      readonly message: string;
      readonly hint?: string;
    };

/** git 执行器（注入面 —— 契约测试用假读数钉形状，不真跑 git）。 */
export type ReleaseDriftGitRunner = (
  args: readonly string[],
) => Promise<{ readonly status: number; readonly stdout: string; readonly stderr: string }>;

/** 探针入参。 */
export interface ReleaseDriftNodeOptions {
  /** 仓库根（git 命令的 cwd）；缺省 = 进程 cwd。 */
  readonly cwd?: string;
  /**
   * 运行中实例的提交（与 health.commit 同源 —— 组合根 captureRuntimeIdentity 那一份）。
   * null / 空串 ⇒ 探针如实报「实例提交不可知」，不回空清单冒充同步。
   */
  readonly runtimeCommit: string | null;
  /** git 执行器（注入面）；不传 ⇒ 真跑 git（只读命令）。 */
  readonly runGit?: ReleaseDriftGitRunner;
}

/** 漂移探针（组合根持有，经 McpHost 端口挂给工具）。 */
export interface ReleaseDriftNode {
  /** 读一次当前漂移（每次都重新探 git —— 漂移是**活事实**，不是快照）。 */
  readonly drift: () => Promise<ReleaseDriftOutcome>;
}

/** 真跑 git 的执行器（只读命令由调用方保证 —— 本文件只发 rev-parse / merge-base / log）。 */
function defaultRunGit(
  cwd: string,
  args: readonly string[],
): Promise<{ status: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(
      'git',
      [...args],
      {
        cwd,
        timeout: GIT_TIMEOUT_MS,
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

/** 解析 git log 的落后合并清单（形态：<短 sha>\t<subject>；形态不符的行丢掉，不猜 sha）。 */
function parseMerges(stdout: string): ReleaseDriftMerge[] {
  const merges: ReleaseDriftMerge[] = [];
  for (const raw of stdout.split('\n')) {
    const line = raw.trim();
    if (line.length === 0) continue;
    const tab = line.indexOf('\t');
    if (tab <= 0) continue;
    const sha = line.slice(0, tab).trim();
    if (sha.length === 0) continue;
    merges.push({ sha, subject: line.slice(tab + 1).trim() });
  }
  return merges;
}

/**
 * 创建漂移探针（组合根装配；公共端点与副驾端点**同一个实例**）。
 *
 * why 实例而非每次现造：git 命令的 cwd / 运行提交 / 执行器口径只有一份，
 * 两端点各造一份 ⇒ 两边可能看到不同的基线（同把尺子不许有两副）。
 */
export function createReleaseDriftNode(options: ReleaseDriftNodeOptions): ReleaseDriftNode {
  const cwd = options.cwd !== undefined && options.cwd.length > 0 ? options.cwd : process.cwd();
  const runGit: ReleaseDriftGitRunner = options.runGit ?? ((args) => defaultRunGit(cwd, args));

  /** 解析一个修订到全量 sha（引用或提交都可）；拿不到 ⇒ null。 */
  const resolveCommit = async (revision: string): Promise<string | null> => {
    const result = await runGit(['rev-parse', '--verify', '--end-of-options', `${revision}^{commit}`]);
    if (result.status !== 0) return null;
    const sha = result.stdout.trim();
    return sha.length > 0 ? sha : null;
  };

  /** 祖先判定（`merge-base --is-ancestor` 的非零是「不是祖先」，不是错误）。 */
  const isAncestor = async (ancestor: string, descendant: string): Promise<boolean> => {
    const result = await runGit(['merge-base', '--is-ancestor', ancestor, descendant]);
    return result.status === 0;
  };

  /**
   * 基线引用（就新者胜）：
   *   两条都探；都在时取**就新**的那条（本地 master 常比 origin/master 新）；
   *   互不为祖先时取 origin/master（已发布的血统为准，不猜）。
   */
  const resolveBaseline = async (): Promise<{ ref: IntegrationRef; commit: string } | null> => {
    const found: { ref: IntegrationRef; commit: string }[] = [];
    for (const ref of INTEGRATION_REFS) {
      const commit = await resolveCommit(ref);
      if (commit !== null) found.push({ ref, commit });
    }
    if (found.length === 0) return null;
    if (found.length === 1) return found[0]!;
    const [first, second] = found as [{ ref: IntegrationRef; commit: string }, { ref: IntegrationRef; commit: string }];
    if (first.commit === second.commit) return first;
    if (await isAncestor(first.commit, second.commit)) return second;
    if (await isAncestor(second.commit, first.commit)) return first;
    return first;
  };

  const drift = async (): Promise<ReleaseDriftOutcome> => {
    const runtimeCommit = (options.runtimeCommit ?? '').trim();
    if (runtimeCommit.length === 0) {
      return {
        ok: false,
        reason: 'runtime_commit_unknown',
        message: '本实例的运行提交不可知 —— 没有可比对的基点',
        hint: '实例启动时没解析出 git 提交（既没有 STRATIX_GIT_COMMIT，也不是 git 检出）⇒ 漂移无从比对，不回空清单冒充同步',
      };
    }

    const runtimeSha = await resolveCommit(runtimeCommit);
    if (runtimeSha === null) {
      return {
        ok: false,
        reason: 'runtime_commit_not_in_repo',
        message: `本实例的运行提交 ${runtimeCommit} 不在本仓库里 —— 算不出落后清单`,
        hint: '提交被 rebase 掉 / 强推过 / 来自另一份检出 ⇒ 区间查不了；先人工核对本仓历史，不猜',
      };
    }

    const baseline = await resolveBaseline();
    if (baseline === null) {
      return {
        ok: false,
        reason: 'baseline_ref_missing',
        message: '本仓库没有 origin/master / master 引用 —— 没有可比对的基线',
        hint: '漂移要有比对对象；仓库没有集成分支引用时如实说没有，不回「清单为空 + 计数 0」冒充同步',
      };
    }

    // 落后合并清单：基线**首父链**上并进来的合并提交（master 并了谁 —— 发版漂移的计数单位）。
    const logResult = await runGit([
      'log',
      '--first-parent',
      '--merges',
      '--format=%h%x09%s',
      `${runtimeSha}..${baseline.commit}`,
    ]);
    if (logResult.status !== 0) {
      const detail = logResult.stderr.trim();
      return {
        ok: false,
        reason: 'git_probe_failed',
        message: `取落后合并清单失败${detail.length > 0 ? `：${detail}` : ''}`,
        hint: 'git log 只读命令失败 ⇒ 漂移读数不可知；不猜清单',
      };
    }

    const merges = parseMerges(logResult.stdout);
    const truncated = merges.length > RELEASE_DRIFT_MERGE_LIMIT;
    return {
      ok: true,
      snapshot: {
        runtime_commit: runtimeSha,
        origin_master_commit: baseline.commit,
        origin_master_source: baseline.ref,
        behind_merge_count: merges.length,
        behind_merges: truncated ? merges.slice(0, RELEASE_DRIFT_MERGE_LIMIT) : merges,
        behind_merges_truncated: truncated,
        in_sync: runtimeSha === baseline.commit,
      },
    };
  };

  return { drift };
}

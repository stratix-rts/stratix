import type { TaskAssetLanding, TaskDeliveryContract } from './types';

export type TaskDeliveryFailureCode =
  | 'verification_failed'
  | 'verification_environment_unavailable'
  | 'write_scope_violation'
  | 'node_modules_real_directory'
  | 'delivery_evidence_incomplete'
  | 'size_limit_exceeded'
  | 'untracked_not_committed';

/**
 * **验收环境不可用**的分类码（@since task_1798239073346_14 · 单 A · mission_1798238390079_5）。
 *
 * what：G2 交付门禁跑验收命令的**现场没备齐**（world 路径探不到 + dev 回退物化补不上）
 *   ⇒ 门禁**判不了**（与 `base_stale_unavailable` 同级语义）⇒ 落本码，
 *   **不**落 `verification_failed`。
 *
 * why 不是 verification_failed：环境缺口不是 worker 的错（真机 S3：任务 worktree 天生没有
 *   dev 回退物化的 World 面 ⇒ 裸 `npx jest tests/asset-pipeline` 三套件 11 例红，红因与
 *   worker 改动集**零交集**）⇒ 落红就是**误杀健康交付**。
 *
 * 红线零放宽：命令真红这件事仍留在审计的 `verification` 记录里（证据不丢），
 *   变的只是**归因**（从「这单做砸了」改成「现场没备齐，判不了」）。
 */
export const VERIFICATION_ENVIRONMENT_UNAVAILABLE_FAILURE_CODE = 'verification_environment_unavailable';

/**
 * 该码的**人话前缀**（契约：首句前缀 ⇒ `taskFailureCode` 反推出上面的码）。
 *
 * 前缀互扰自证（startsWith 串首锚定）：既有前缀里**没有**以「验」开头的（零改动交付 /
 *   回合提前结束 / 重启对账判死 / 执行体失联 / 写范围越界 / 交付体积超限 / 交付验证失败 /
 *   交付证据不完整 / 空闲超时 / 输出预算耗尽 / CLI 拉起失败 / CLI 启动崩溃 /
 *   隔离工作区创建失败 / 执行超时 / 墙钟超时 / CLI 异常退出 / CLI 报错 / CLI 触发上游限流 /
 *   重启中断 / 已中断 / 父会话拒收）⇒ 本前缀**不是**它们中任何一个的前缀；
 *   反向也不成立（既有前缀没有一个以「验收环境不齐」开头）⇒ 表内次序不影响判定。
 */
export const VERIFICATION_ENVIRONMENT_UNAVAILABLE_FAILURE_PREFIX = '验收环境不齐';

/**
 * **编组战报缺失**的失败分类码（@since task_1798366969699_57 · 交付门禁治本）。
 *
 * what：编组 mission 的合同 `brief.deliverables` **声明了战报**（写语义路径落在
 *   `reports/weak-model/` 前缀下、文件名 `task_<本任务id>.md` 形态，占位 `<id>` 或已
 *   实例化都算）⇒ completed 收尾时对 G2 审计的改动清单核这一条：声明路径不在改动里
 *   ⇒ 任务落 failed（不落 complete）。
 *
 * why 单列一码、且归 **hold 档**（见 `mission-machine.ts` 的 hold 名单）：战报缺失
 *   **≠ 这单做砸了** —— 活儿可能干完了，只是收尾那一步没把战报写出来（真机三案：
 *   战报写在声明路径之外 / 根本没写 / 写了但没进交付改动）⇒ 归因不是 worker 做砸，
 *   补交战报后即可重派 ⇒ 编组任务**不连带 cancel**（留在原相位，可重派；与
 *   `zero_change` 同档语义：都是「没有可复核的东西，补上再派」）。
 */
export const MISSION_REPORT_MISSING_FAILURE_CODE = 'mission_report_missing';

/** {@link MISSION_REPORT_MISSING_FAILURE_CODE} 的人话前缀（契约：首句前缀 ⇒ 上面的码）。 */
export const MISSION_REPORT_MISSING_FAILURE_PREFIX = '缺战报';

/** 战报路径的**目录前缀**（本单只钉这一前缀；其他前缀的报告类声明不动）。 */
export const MISSION_REPORT_DIRECTORY_PREFIX = 'reports/weak-model';

/**
 * **未提交实现**的失败分类码（@since task_1798636931699_8 · 事故 task_1798591671078_5）。
 *
 * what：交付工作区里还**没进任何提交**的实现文件（git 未跟踪）—— 且它们**落在合同写范围内**
 *   ⇒ 判交付失败，不许 completed 空壳。
 *
 * why 单列一码（不并进 write_scope_violation）：合同内的未提交文件**不是越界**（写范围没破），
 *   它破的是另一条红线 —— 「交付必须真的把货带进提交」。事故 task_1798591671078_5：
 *   completed 登记的 head 只含文档，15 个 spike 实现仍躺在工作区没进提交（被单列成
 *   outOfScopeUntracked 且不判死）⇒ writeScope/G2 全绿、unmerged=0 ⇒ 父会话看不到任何
 *   「货没进来」的信号 ⇒ 一条**空壳交付**被当成完成合并。
 *
 * why 与越界 untracked 分两码：越界 untracked 的处置是「别提交这些 / 改合同」，
 *   合同内 untracked 的处置是「把这些提交进来 / 改合同」—— 指引不同，归因也不同。
 *   判罚优先级：越界在前（write_scope_violation），合同内未提交在后（本码）。
 */
export const UNTRACKED_NOT_COMMITTED_FAILURE_CODE = 'untracked_not_committed';

/**
 * {@link UNTRACKED_NOT_COMMITTED_FAILURE_CODE} 的人话前缀（契约：首句前缀 ⇒ `taskFailureCode`
 *   反推出上面的码）。
 *
 * 前缀互扰自证（startsWith 串首锚定）：既有前缀里**没有**以「交付存在」开头的
 *   （「交付体积超限」/「交付验证失败」/「交付证据不完整」第四个字即分岔：存/体/验/证），
 *   本前缀也不是它们中任何一个的前缀 ⇒ 表内次序不影响判定。
 */
export const UNTRACKED_NOT_COMMITTED_FAILURE_PREFIX = '交付存在未提交实现';

export interface TaskDeliveryVerificationRecord {
  readonly command: string;
  readonly cwd: string;
  readonly exitCode: number;
  readonly timedOut: boolean;
  readonly durationMs: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly stdoutTruncated?: boolean;
  readonly stderrTruncated?: boolean;
}

export interface TaskDeliveryWriteScopeAudit {
  readonly status: 'passed' | 'failed';
  readonly allowedPaths: readonly string[];
  readonly forbiddenPaths: readonly string[];
  readonly violations: readonly string[];
}

export interface TaskDeliveryNodeModulesAudit {
  readonly status: 'real_directory';
  readonly path: string;
  readonly exemption: 'exempt_real' | null;
}

/**
 * 单个附加可写仓（extra_rw_paths）的交付差量条目（快照交付 · @since task_1797950282510_19）。
 *
 * 背景：附加仓在 worker 沙箱里真可写，但 G2 的 `changes` 只看任务工作区 ⇒ worker 在
 *   world 仓里的交付性改动（提交或新弄脏）在「零改动交付」判定里失明 ——
 *   合法素材任务被误判 zero_change（验收 G2：判定必须计入 extraRw 各仓的 commit + 工作树改动）。
 *
 * why 独立审计键而不是并进 `changes`：`changes` 是任务工作区相对基点的差量清单，
 *   写范围审计 / 体积守卫 / 类型耦合扫都吃它 —— 附加仓路径混进去会被当成工作区路径
 *   重新判一遍（误伤），故另立一把尺，只加不减（G2 词表与失败码一字不动）。
 *
 * 差量口径（与 core 的 dispatch/extra-repo-audit 同语义）：派单时基线 → 交付时现场，
 *   ① 提交面（committedPaths：基线 HEAD..当前 HEAD 提交动过的路径）；
 *   ② 脏污面（dirtyPaths：当前脏路径 − 基线脏路径；存量脏文件不算本单的）。
 * 判不了的口径（不猜）：`known=false` ⇒ 只留痕，**不参与**「零改动交付」的内容判定
 *   （保守 —— 红线不放宽：判不了 ≠ 用它把 zero_change 救回来）。
 */
export interface TaskDeliveryExtraRwChange {
  /** 附加仓绝对路径（合同 `workspace.extraRwPaths` 的那一条）。 */
  readonly repo: string;
  /** 派单时该仓的 HEAD；null = 派单时判不出来。 */
  readonly headCommitFrom: string | null;
  /** 交付时该仓的 HEAD；null = 交付时判不出来（提交面判不了 ⇒ known=false）。 */
  readonly headCommitTo: string | null;
  /** 本单在该仓**新提交**动过的路径（仓内相对路径，已排序）。 */
  readonly committedPaths: readonly string[];
  /** 本单在该仓**新弄脏**的路径（仓内相对路径，已排序；存量不在其中）。 */
  readonly dirtyPaths: readonly string[];
  /**
   * 差量是否**可信**（提交面与脏污面都判得出来）。false ⇒ 只留痕，不据此救/判任何东西。
   */
  readonly known: boolean;
  /**
   * 差量**能不能归属到本单**（派单时有没有基线可减）。false ⇒ 一条路径都不算本单的改动。
   */
  readonly attributable: boolean;
  /** 判不出（半边）时的原因（人话）。 */
  readonly detail?: string;
}

export interface TaskDeliveryAudit {
  readonly version: 1;
  readonly taskId: string;
  readonly status: 'passed' | 'failed';
  readonly failureCode: TaskDeliveryFailureCode | null;
  readonly baseCommit: string;
  readonly headCommit: string;
  readonly changes: readonly string[];
  readonly verificationCommands: readonly string[];
  readonly verification: readonly TaskDeliveryVerificationRecord[];
  readonly writeScope: TaskDeliveryWriteScopeAudit;
  readonly nodeModules?: TaskDeliveryNodeModulesAudit;
  /**
   * 附加可写仓（extra_rw_paths）的差量留痕（@since task_1797950282510_19）。
   * 仅**声明过**附加仓时写出；仓内零改动也如实记（state 判定在消费侧按腿算）。
   * 与 `changes` 互不混装（见 TaskDeliveryExtraRwChange 的 why）。
   */
  readonly extraRwChanges?: readonly TaskDeliveryExtraRwChange[];
  /**
   * 已知副产物豁免剔除**前**的原始改动清单（@since task_1798358468023_17 · 事故 task_1798357579116_14）。
   *
   * 背景：合同把唯一交付路径（战报）误登记进 sideEffectExemptPaths ⇒ G2 枚举点把它从
   *   `changes` 剔除 ⇒ `changes=[]` ⇒ 内容级判空（completed 零改动门 / 交付复核 /
   *   验尸的 zero_change·hasContent）见空判零 ⇒ 任务 failed、编组延后；而同一次审计的
   *   workspace.diff 完整含战报 diff —— 审计工件自相矛盾。
   *
   * 口径（两层清单并存，各吃各的）：
   *   - `changes`（剔除后）：写范围审计 / 体积守卫 / 类型耦合扫 / 交付血统证据 —— 豁免语义
   *     不放宽也不收紧；
   *   - `preExemptionChanges`（剔除前）：**内容级判空**的唯一输入 —— 豁免的本意是
   *     「工具副产物不算交付」，但它不该吞掉唯一实质交付。
   *
   * 形状不变纪律：仅在枚举点**确有豁免命中**（sideEffectExclusions 非空）时写出；
   *   未命中 ⇒ 键不出现，此时 `changes` 就是原始清单（消费侧按 `preExemptionChanges ?? changes` 读）。
   */
  readonly preExemptionChanges?: readonly string[];
  /**
   * **合同内但未提交**的文件清单（@since task_1798636931699_8 · 事故 task_1798591671078_5）。
   *
   * 仅在**确有一批**时写出（形状不变纪律：空则不写键，同 observed_untracked / sizeGuard）。
   * 这些文件落在合同写范围内、却没进任何提交 ⇒ 实现没进交付 ⇒ 判
   * {@link UNTRACKED_NOT_COMMITTED_FAILURE_CODE}，不许 completed 空壳。
   */
  readonly untrackedNotCommitted?: readonly string[];
  readonly auditPath: string;
  readonly startedAt: string;
  readonly endedAt: string;
  readonly evidenceError?: string;
}

export interface TaskDeliveryReview {
  readonly status: 'passed' | 'failed';
  readonly failureCode: TaskDeliveryFailureCode | null;
  readonly auditPath: string;
  readonly audit: TaskDeliveryAudit;
}

// ── G2 交付体积守卫（@since task_1797390045006_1）────────────────────────────────────
// 事故背景（2026-12-16 09:15 · GH001）：worker 把运行时目录倾倒进交付，单文件 180.34MB，
// GitHub pre-receive 以 GH001（单文件超 100MB 硬墙）拒推，通道被迫 squash 重建历史二次 push。
// why 把闸放在 G2 交付审计而不是等推远端才被发现：门禁拒收只废一次交付，远端拒推要重建历史。

/** 单文件默认阈值：50MB。取 GitHub 100MB 硬墙的一半 —— 预警线，超过即要求显式豁免。 */
export const DEFAULT_DELIVERY_FILE_SIZE_LIMIT_BYTES = 50 * 1024 * 1024;
/** 交付总量默认阈值：200MB。兜住「单文件都小但堆成山」的仓库膨胀形态。 */
export const DEFAULT_DELIVERY_TOTAL_SIZE_LIMIT_BYTES = 200 * 1024 * 1024;
/** 失败人话前缀：taskFailureCode 按「前缀：」锚定串首分类（见 result.ts 前缀表）。 */
export const DELIVERY_SIZE_FAILURE_PREFIX = '交付体积超限';

export interface TaskDeliverySizeViolation {
  readonly path: string;
  readonly bytes: number;
  readonly limitBytes: number;
}

export interface TaskDeliverySizeAudit {
  readonly status: 'passed' | 'failed';
  readonly fileLimitBytes: number;
  readonly totalLimitBytes: number;
  readonly totalBytes: number;
  readonly violations: readonly TaskDeliverySizeViolation[];
}

/** 体积守卫在审计里的留痕字段：仅在「确有超限判定」时写出（failed 或豁免放行），全小不写键 —— 审计形状不变纪律。 */
export interface TaskDeliverySizeGuardAudit extends Omit<TaskDeliverySizeAudit, 'status'> {
  readonly status: 'failed' | 'exempted';
  readonly exempted?: boolean;
}

/**
 * 体积守卫在审计里的形状（node 层局部展开用）：仅「确有超限判定」（failed 或豁免放行）时
 * 出现 `sizeGuard` 键，全小不写 —— 审计形状不变纪律，同 typeCouplingSweep。
 */
export type TaskDeliveryAuditWithSizeGuard = TaskDeliveryAudit & {
  readonly sizeGuard?: TaskDeliverySizeGuardAudit;
};

/**
 * 交付体积纯函数判定：只吃「逐文件字节数」，不碰 fs —— task-engine 包被架构边界测试
 * 禁止 import node:fs，stat IO 留在 src/app/services/task-delivery-node.ts（枚举 changes 后
 * 逐文件取字节数）。文件级违例按体积降序 + 路径升序排：最大的最先看（复盘第一眼即元凶）。
 */
export function auditDeliverySize(
  entries: readonly { readonly path: string; readonly bytes: number }[],
  limits: { readonly fileLimitBytes: number; readonly totalLimitBytes: number },
): TaskDeliverySizeAudit {
  const violations = entries
    .filter((entry) => entry.bytes > limits.fileLimitBytes)
    .map((entry) => ({ path: entry.path, bytes: entry.bytes, limitBytes: limits.fileLimitBytes }))
    .sort((a, b) => b.bytes - a.bytes || a.path.localeCompare(b.path));
  const totalBytes = entries.reduce((sum, entry) => sum + entry.bytes, 0);
  return {
    status: violations.length > 0 || totalBytes > limits.totalLimitBytes ? 'failed' : 'passed',
    fileLimitBytes: limits.fileLimitBytes,
    totalLimitBytes: limits.totalLimitBytes,
    totalBytes,
    violations,
  };
}

export function normalizeRepoRelativePath(raw: string): string {
  const value = raw.trim();
  if (
    value.length === 0 || value.includes('\0') || value.includes('\\') ||
    value.startsWith('/') || /^[A-Za-z]:/.test(value)
  ) {
    throw new Error(`路径必须是非空 repo-relative POSIX 路径：${raw}`);
  }
  const withoutTrailingSlash = value.replace(/\/+$/, '');
  const segments = withoutTrailingSlash.split('/');
  if (
    withoutTrailingSlash.length === 0 || withoutTrailingSlash === '.' ||
    segments.some((segment) => segment.length === 0 || segment === '.' || segment === '..')
  ) {
    throw new Error(`路径不能包含空段、. 或 ..：${raw}`);
  }
  if (segments.includes('.git')) {
    throw new Error(`.git 永远禁止出现在写范围合同中：${raw}`);
  }
  return withoutTrailingSlash;
}

function normalizeTaskContractPath(raw: string): string {
  const path = normalizeRepoRelativePath(raw);
  if (path.endsWith('/**')) {
    const prefix = path.slice(0, -3);
    if (!prefix.includes('*') && !prefix.includes('?')) return prefix;
  }
  if (path.includes('*') || path.includes('?')) {
    throw new Error(`写范围路径含不支持的通配符：${path}；仅允许结尾的 /** 展开为目录前缀，其它 * 或 ? 形态请改用纯前缀`);
  }
  return path;
}

/**
 * 素材落点登记的**归一**（@since mission_1798260743354_41）。
 *
 * why 当场拒收拼错的登记值（与 nodeModulesDependency 同一纪律）：
 *   登记值拼错时若「悄悄当成未登记」⇒ 派单方以为素材落点登记生效了（以为关单不会被血统门拦），
 *   实际交付时照样被拒 —— 那是**静默失效**；若「悄悄当成已登记」⇒ 一条坏登记就把血统门打开。
 *   两种都错 ⇒ 拼错当场拒收（零副作用），让派单方改对再来。
 *
 * 锚点要求（commit 或 branch 至少一个）：**只有仓名没有锚点 = 「听说收割过」**，
 *   不可审计（与外部归宿读口的 isCommitLike 同一把尺）⇒ 不给出口。
 */
function normalizeTaskAssetLanding(raw: TaskAssetLanding): TaskAssetLanding {
  const repo = typeof raw.repo === 'string' ? raw.repo.trim() : '';
  if (repo.length === 0) {
    throw new Error('assetLanding.repo 必须是非空的素材仓标识（例：stratix-sprites）');
  }
  const commit = typeof raw.commit === 'string' ? raw.commit.trim() : undefined;
  const branch = typeof raw.branch === 'string' ? raw.branch.trim() : undefined;
  if (commit !== undefined && commit.length > 0 && !/^[0-9a-f]{7,40}$/i.test(commit)) {
    throw new Error(`assetLanding.commit 必须是 7..40 位十六进制提交号：${raw.commit}`);
  }
  if (branch !== undefined && branch.length > 0 && !/^[0-9A-Za-z._/-]+$/.test(branch)) {
    throw new Error(`assetLanding.branch 不是合法的分支名：${raw.branch}`);
  }
  if (!commit && !branch) {
    throw new Error('assetLanding 必须至少给一个落点锚点（commit 或 branch）—— 只有仓名没有锚点不可审计');
  }
  const paths = raw.paths === undefined
    ? undefined
    : [...new Set(raw.paths.map((entry) => normalizeRepoRelativePath(entry)))];
  return {
    repo,
    ...(commit ? { commit } : {}),
    ...(branch ? { branch } : {}),
    ...(paths !== undefined ? { paths } : {}),
  };
}
export function normalizeTaskDeliveryContract(contract: TaskDeliveryContract): TaskDeliveryContract {
  if (contract.allowedPaths.length === 0) throw new Error('allowedPaths 必须是非空数组');
  if (contract.verificationCommands.length === 0) {
    throw new Error('verificationCommands 必须是非空数组');
  }
  const allowedPaths = contract.allowedPaths.map(normalizeTaskContractPath);
  const forbiddenPaths = contract.forbiddenPaths.map(normalizeTaskContractPath);
  const verificationCommands = contract.verificationCommands.map((command) => command.trim());
  if (verificationCommands.some((command) => command.length === 0)) {
    throw new Error('verificationCommands 不能包含空命令');
  }
  // 依赖形态登记只认两个词表值：拼错的登记值必须当场拒收（不能默默当成「已豁免」，
  // 也不能默默当成「未登记」—— 后者会让派单方以为豁免生效了）。
  if (
    contract.nodeModulesDependency !== undefined &&
    contract.nodeModulesDependency !== 'symlink' &&
    contract.nodeModulesDependency !== 'exempt_real'
  ) {
    throw new Error(
      `nodeModulesDependency 只允许 'symlink' 或 'exempt_real'：${String(contract.nodeModulesDependency)}`
    );
  }
  // 素材落点登记（@since mission_1798260743354_41）：拼错的登记值当场拒收（零副作用）。
  //   缺省 = 未登记 = 既有血统闸逐字不变（纯代码交付一点不放宽）。
  const assetLanding = contract.assetLanding !== undefined
    ? normalizeTaskAssetLanding(contract.assetLanding)
    : undefined;
  return {
    allowedPaths,
    forbiddenPaths,
    verificationCommands,
    ...(contract.allowEmptyDelivery !== undefined
      ? { allowEmptyDelivery: contract.allowEmptyDelivery }
      : {}),
    // 豁免登记只条件保留：不传 ⇒ 不出键（既有全形状 toEqual 断言不因新键而红）。
    ...(contract.allowLargeFiles !== undefined ? { allowLargeFiles: contract.allowLargeFiles } : {}),
    ...(contract.nodeModulesDependency !== undefined
      ? { nodeModulesDependency: contract.nodeModulesDependency }
      : {}),
    // 预置目录登记只条件保留：不传 ⇒ 不出键（既有全形状 toEqual 断言不因新键而红）。
    ...(contract.presetPaths !== undefined
      ? { presetPaths: contract.presetPaths.map(normalizeRepoRelativePath) }
      : {}),
    // 已知副产物豁免登记只条件保留（@since task_1798322048567_1）：不传 ⇒ 不出键
    //   （既有全形状 toEqual 断言不因新键而红）；条目归一与 presetPaths 同一把尺。
    ...(contract.sideEffectExemptPaths !== undefined
      ? { sideEffectExemptPaths: contract.sideEffectExemptPaths.map(normalizeRepoRelativePath) }
      : {}),
    // 素材落点登记只条件保留：不传 ⇒ 不出键（既有全形状 toEqual 断言不因新键而红）。
    ...(assetLanding !== undefined ? { assetLanding } : {}),
  };
}

export interface TaskAllowedPathsSupplement {
  readonly contract: TaskDeliveryContract;
  readonly addedPaths: readonly string[];
}

export function supplementTaskAllowedPaths(
  contract: TaskDeliveryContract,
  additionalPaths: readonly string[],
): TaskAllowedPathsSupplement {
  if (additionalPaths.length === 0) throw new Error('allowed_paths 必须是非空数组');
  const current = normalizeTaskDeliveryContract(contract);
  const addedPaths = [...new Set(additionalPaths.map(normalizeRepoRelativePath))]
    .filter((candidate) => !current.allowedPaths.includes(candidate));
  return {
    contract: normalizeTaskDeliveryContract({
      ...current,
      allowedPaths: [...current.allowedPaths, ...addedPaths],
    }),
    addedPaths,
  };
}

/**
 * 路径前缀判定（段前缀包含或精确相等）—— 写范围审计与 run 工具面判定共用的**一把尺**。
 *
 * @since task-engine-extract-s2：自 core/pipeline/gate-table.ts 原样迁入并对外导出 ——
 *   此前本文件内私有一份、core 侧另有一份，两处同源不同处；现在包内是唯一出处，
 *   core 侧（core/pipeline/gate-table.ts）改为再导出本函数，语义逐字不变。
 */
export function matchesPathPrefix(candidate: string, prefix: string): boolean {
  return candidate === prefix || candidate.startsWith(`${prefix}/`);
}

/**
 * 任务 id 与战报文件名的对应关系（@since task_1798366969699_57）。
 *
 * what：战报的**实例化**路径是 `reports/weak-model/task_<任务id>.md`；
 *   编组合同里的声明常写**占位**形态 `task_<id>.md`（`<id>` = 段内占位符，泛指本任务）。
 *   实例化口径以真机为准：任务 `task_1798366969699_57` 的战报是
 *   `reports/weak-model/task_1798366969699_57.md` —— 即 id 自带 `task_` 前缀时
 *   文件名就是 `${taskId}.md`（占位 `<id>` = id 去掉 `task_` 词干）；id 不带前缀时
 *   文件名是 `task_${taskId}.md`。两种口径都收（宁可不误杀）。
 *
 * returns：这个声明是不是本任务的战报声明（精确匹配实例化名，或占位形态）。
 */
function isDeclaredMissionReportSegment(segment: string, taskId: string): boolean {
  if (/^task_.+\.md$/i.test(segment) === false) return false;
  if (/<[^/]*>/.test(segment)) return true;
  const id = taskId.trim().toLowerCase();
  const lower = segment.toLowerCase();
  return lower === `${id}.md` || lower === `task_${id}.md`;
}

/**
 * 这份写语义声明是不是**本任务的编组战报**声明（纯函数，@since task_1798366969699_57）。
 *
 * 判据（两条同时成立）：
 *  ① 目录落在 {@link MISSION_REPORT_DIRECTORY_PREFIX} 前缀下（`matchesPathPrefix` 口径：
 *     `reports/weak-model` / `reports/weak-model/`（尾斜杠目录条目）/ 更深子目录都算）；
 *  ② 文件名段（前缀后的最后一段）是 `task_<本任务id>.md`（实例化精确匹配）**或**
 *     占位形态（段内含 `<…>`，泛指本任务 —— 合同是编组维度写的，占位 `<id>` 由各任务实例化）。
 *
 * why 不收其他形态：`reports/task_x.md`（根形态）没落在 `reports/weak-model/` 下，
 *   不是本单钉的战报位；文件名对不上本任务 id 的（`task_别的单.md`）也不是本单的战报。
 */
export function isDeclaredMissionReportPath(path: string, taskId: string): boolean {
  const normalized = path.trim().replace(/\/+$/, '');
  if (normalized.length === 0) return false;
  if (matchesPathPrefix(normalized, MISSION_REPORT_DIRECTORY_PREFIX) === false) return false;
  // 文件名段取最后一段：深子目录声明（reports/weak-model/后续批次/task_<id>.md）同样武装；
  // 纯目录条目（reports/weak-model/）最后一段不是文件名 ⇒ 不武装（那是泛目录声明，
  //   不是 SPEC 钉的 task_<id>.md 战报形态 —— 那一档由交付点验信号旁路留痕，不进硬门禁）。
  const segment = normalized.slice(normalized.lastIndexOf('/') + 1);
  return isDeclaredMissionReportSegment(segment, taskId);
}

/**
 * 编组战报门禁（纯函数，@since task_1798366969699_57 · 交付门禁治本）。
 *
 * what：合同 deliverables 的**写语义**摞里声明了本任务的战报 ⇒ 对 G2 交付审计的改动
 *   清单核「战报在不在改动里」；不在 ⇒ 返回缺失的**声明原文**（调用方据此拦 complete、
 *   按前缀 {@link MISSION_REPORT_MISSING_FAILURE_PREFIX} 落失败原因）。
 *
 * 入参契约：
 * - `declaredWritePaths`：`splitDeliverablePaths(deliverables).writePaths` 的结果 ——
 *   「怎么从 deliverables 文本提取写语义」仍只有 src 侧那一份（本包不复制提取口径，
 *   只消费提取结果）；
 * - `changes`：G2 交付审计的改动清单（含 untracked；worker 未 commit 的战报也在内）。
 *
 * 豁免与 fail-open（按序）：
 *  1. **纯报告单豁免优先**：改动清单非空且**全部**落在 `reports/` 下 ⇒ 恒放行（返回 null）
 *     —— 纯报告类交付（血统台账同款口径：改动全在报告目录下）不因战报缺失拦 complete；
 *  2. 无写语义声明 / 声明里没有本任务的战报 ⇒ 不拦（null）—— 无声明零影响；
 *  3. 改动清单为空 ⇒ 豁免不适用，按缺失判（声明了而清单里没有 ⇒ 缺失；判定语义
 *     不依赖上游顺序 —— 生产链上这一态先被零改动门拦下，到不了本函数）。
 */
export function missingDeclaredMissionReport(input: {
  readonly taskId: string;
  /** 写语义声明摞（`splitDeliverablePaths(deliverables).writePaths`）。 */
  readonly declaredWritePaths: readonly string[];
  /** G2 交付审计的改动清单（含 untracked）。 */
  readonly changes: readonly string[];
}): string | null {
  // fail-open 纪律：任务 id 判不了（空 / 纯空白）⇒ 不拦（零影响）。
  if (input.taskId.trim().length === 0) return null;
  const declared = input.declaredWritePaths.find((path) => isDeclaredMissionReportPath(path, input.taskId));
  if (declared === undefined) return null;
  if (input.changes.length > 0
    && input.changes.every((change) => matchesPathPrefix(change.trim(), 'reports'))) {
    return null;
  }
  const normalized = input.changes.map((change) => change.trim().replace(/\/+$/, ''));
  const delivered = normalized.some((change) => isDeclaredMissionReportPath(change, input.taskId));
  return delivered ? null : declared;
}

export function auditTaskWriteScope(
  changes: readonly string[],
  contract: Pick<TaskDeliveryContract, 'allowedPaths' | 'forbiddenPaths'>,
): TaskDeliveryWriteScopeAudit {
  const normalized = normalizeTaskDeliveryContract({
    ...contract,
    verificationCommands: ['true'],
  });
  const violations = [...new Set(changes.filter((candidate) => {
    if (normalized.forbiddenPaths.some((prefix) => matchesPathPrefix(candidate, prefix))) return true;
    return !normalized.allowedPaths.some((prefix) => matchesPathPrefix(candidate, prefix));
  }))].sort();
  return {
    status: violations.length === 0 ? 'passed' : 'failed',
    allowedPaths: normalized.allowedPaths,
    forbiddenPaths: normalized.forbiddenPaths,
    violations,
  };
}

/**
 * **未提交文件**的交付审计（纯函数 · @since task_1798636931699_8 · 事故 task_1798591671078_5）。
 *
 * what：把交付工作区里**还没进任何提交**的文件（`git ls-files --others` 腿）按合同分成两堆：
 *   - `inScope`：落在合同写范围内、也不在 forbidden 内 ⇒ **实现未入提交**（本单新判的一档）；
 *   - `outOfScope`：合同外（或命中 forbidden）⇒ **越界未提交**（判写范围违规）。
 *
 * why 要在交付面把「未跟踪」重新分堆（此前只有「合同外单列留痕、不判死」一档）：
 *   事故 task_1798591671078_5 —— completed 登记的 head 只含文档，实现仍躺在工作区未进提交；
 *   写范围审计（G2）全绿 ⇒ 父会话拿到的信号是「干净完成」，实际交付是**空壳**。
 *   本函数是那道判红的**判据单源**：两堆都非空 ⇒ 交付判失败。
 *
 * 口径要点：
 *   - 只吃**已剔除豁免产物之后**的未跟踪清单（scratch / 预置目录 / 已知副产物豁免 /
 *     通道工具产物目录在枚举点已剔除，本函数不重复判它们）；
 *   - 「合同内」按**生效写范围**判（含 import 贯通面派生路径）—— 派生出来的路径是
 *     合同认可的落点，它同样必须进提交才算交付；
 *   - 路径匹配用 `matchesPathPrefix`（段前缀包含或精确相等）—— 与写范围审计同一把尺。
 */
export interface TaskDeliveryUntrackedAudit {
  readonly status: 'passed' | 'failed';
  /** 合同内但未提交的路径（已排序、去重）。 */
  readonly inScope: readonly string[];
  /** 合同外（或命中 forbidden）的未提交路径（已排序、去重）。 */
  readonly outOfScope: readonly string[];
}

export function auditUntrackedDeliveryFiles(
  untrackedPaths: readonly string[],
  contract: Pick<TaskDeliveryContract, 'allowedPaths' | 'forbiddenPaths'>,
): TaskDeliveryUntrackedAudit {
  const normalized = normalizeTaskDeliveryContract({
    ...contract,
    verificationCommands: ['true'],
  });
  const candidates = [...new Set(
    untrackedPaths.map((path) => path.trim()).filter((path) => path.length > 0),
  )].sort();
  const inScope: string[] = [];
  const outOfScope: string[] = [];
  for (const candidate of candidates) {
    const forbidden = normalized.forbiddenPaths.some((prefix) => matchesPathPrefix(candidate, prefix));
    const allowed = normalized.allowedPaths.some((prefix) => matchesPathPrefix(candidate, prefix));
    if (forbidden || !allowed) outOfScope.push(candidate);
    else inScope.push(candidate);
  }
  return {
    status: candidates.length === 0 ? 'passed' : 'failed',
    inScope,
    outOfScope,
  };
}

export function taskDeliveryFailureText(review: TaskDeliveryReview): string {
  const suffix = `审计：${review.auditPath}`;
  if (review.failureCode === 'write_scope_violation') {
    return `写范围越界：${review.audit.writeScope.violations.join(', ') || '见审计'}；${suffix}`;
  }
  if (review.failureCode === 'node_modules_real_directory') {
    return `依赖实目录未登记豁免：${review.audit.nodeModules?.path ?? 'node_modules'}；${suffix}`;
  }
  if (review.failureCode === VERIFICATION_ENVIRONMENT_UNAVAILABLE_FAILURE_CODE) {
    // 判不了（不是「做砸了」）—— 人话必须把这两件事分开说：父会话复核时看到的是
    //   「现场没备齐」，不是「这单写砸了」。
    return `${VERIFICATION_ENVIRONMENT_UNAVAILABLE_FAILURE_PREFIX}：交付门禁的验收现场没备齐`
      + `（world 路径未命中 / dev 回退物化补不上）—— 本次验收判不了，不是这单做砸了；${suffix}`;
  }
  if (review.failureCode === 'verification_failed') {
    const failed = review.audit.verification
      .filter((record) => record.exitCode !== 0 || record.timedOut)
      .map((record) => `${record.command} (exit=${record.exitCode}, timedOut=${record.timedOut})`);
    return `交付验证失败：${failed.join('；') || '验证记录不完整'}；${suffix}`;
  }
  if (review.failureCode === UNTRACKED_NOT_COMMITTED_FAILURE_CODE) {
    // 未提交实现：逐文件点名（父会话要能一眼看出「货没进提交的是哪几个」）+
    //   给两条出路（提交进来 / 改合同），不留「请自行排查」的空话。
    const untracked = review.audit.untrackedNotCommitted ?? [];
    const listed = untracked.length > 0 ? untracked.join('、') : '见审计';
    return `${UNTRACKED_NOT_COMMITTED_FAILURE_PREFIX}：交付工作区里还有 ${untracked.length} 个文件没进任何提交`
      + `（${listed}）—— 提交这些文件（或把它们登记进合同的豁免/写范围）后重派；`
      + `未进提交的实现不算交付，completed 空壳一律拒收；${suffix}`;
  }
  if (review.failureCode === 'size_limit_exceeded') {
    // 回执必须逐文件带字节数与阈值（SPEC：回执写明超限文件清单）；总量超限同样点名。
    const sizeGuard = (review.audit as TaskDeliveryAuditWithSizeGuard).sizeGuard;
    const parts = sizeGuard?.violations.map((violation) =>
      `${violation.path} (${violation.bytes} bytes > ${violation.limitBytes} bytes 阈值)`
    ) ?? [];
    if (sizeGuard && sizeGuard.totalBytes > sizeGuard.totalLimitBytes) {
      parts.push(`总量 ${sizeGuard.totalBytes} bytes > ${sizeGuard.totalLimitBytes} bytes 阈值`);
    }
    return `交付体积超限：${parts.join('；') || '见审计'}；${suffix}`;
  }
  return `交付证据不完整：${review.audit.evidenceError ?? 'base/head/changes/verification/audit 未齐全'}；${suffix}`;
}

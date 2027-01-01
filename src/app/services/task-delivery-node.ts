import { exec, execFile } from 'child_process';
import { existsSync, promises as fs } from 'fs';
import path from 'path';

import {
  decideTaskDeliveryScope,
  type TaskDeliveryScopeDecision,
} from '../../core/dispatch/delivery-contract';
import {
  diffExtraRepoChanges,
  isIgnoredPorcelainEntry,
  parseGitPorcelainEntries,
  type ExtraRepoBaseline,
  type ExtraRepoDeltaResult,
  type ExtraRepoFact,
} from '../../core/dispatch/extra-repo-audit';
import {
  DEFAULT_PROTECTED_PATHS,
  findProtectedPathHits,
  matchesPathPrefix,
} from '../../core/pipeline/gate-table';
import type { TaskDeliveryContract } from '../../core/types';
// 预置目录排除的纯判定件（@since task_1798177939438_15）：包内唯一出处，经包索引引用。
// 验收环境不可用的分类码（@since task_1798239073346_14 · 单 A）：与 `verification_failed` 同级
//   的**判不了**语义 —— 环境补不齐 ⇒ 落它，**不**落 verification_failed（误杀健康交付）。
import {
  auditUntrackedDeliveryFiles,
  excludePresetPaths,
  UNTRACKED_NOT_COMMITTED_FAILURE_CODE,
  VERIFICATION_ENVIRONMENT_UNAVAILABLE_FAILURE_CODE,
  selectSideEffectExemptPaths,
} from '@stratix-rts/task-engine';

import {
  auditDeliverySize,
  auditTaskWriteScope,
  DEFAULT_DELIVERY_FILE_SIZE_LIMIT_BYTES,
  DEFAULT_DELIVERY_TOTAL_SIZE_LIMIT_BYTES,
  normalizeTaskDeliveryContract,
  type TaskDeliveryAudit,
  type TaskDeliveryAuditWithSizeGuard,
  type TaskDeliveryExtraRwChange,
  type TaskDeliveryFailureCode,
  type TaskDeliveryReview,
  type TaskDeliveryVerificationRecord,
} from './task-delivery';
import {
  BASE_STALE_RESOLVED_CODE,
  type BaseStaleEvidence,
  type VerificationEnvironmentPreparation,
} from './task-delivery-base-stale';
import { resolveBaseStaleEvidence } from './task-delivery-base-stale-node';
import {
  isTypeCouplingSweepSkipped,
  planTypeCouplingSweep,
} from './task-delivery-coupling';
import { BUILTIN_WHITESPACE_KIND } from './task-delivery-whitespace';
import type { TaskDerivedScopeEntry } from './task-derived-scope';
import {
  appendDerivedScopeLedger,
  resolveDerivedScope,
} from './task-derived-scope-node';
import { resolveTaskExecutionEnv, type TaskExecutionEnvironment } from './task-execution-environment';
import { wipCommitSubject } from './task-workspace-lifecycle-node';
import { resolveWorldPath, WORLD_PATH_ENV_VAR } from './world-path';

/**
 * 失败归因摘要（结构化）：从**完整**命令输出里提取，**不受 stdout/stderr 64KB 截断影响**
 * （截断只作用于原样 stdout/stderr 字段）。
 *
 * jest 形态：`format: 'jest'` —— `failedSuites`（FAIL 行）、`failedTests`（✕ / ● 用例行）、
 * `summaryLines`（Tests / Test Suites 汇总行）；
 * 通用形态：`format: 'generic'` —— 退化成 `tailLines`（输出最后 N 行）与 `stderrTailLines`（stderr 尾部 N 行），
 * 非 jest 命令同样有归因可读。
 */
export interface TaskDeliveryFailureSummary {
  readonly format: 'jest' | 'generic';
  readonly failedSuites: readonly string[];
  readonly failedTests: readonly string[];
  readonly summaryLines: readonly string[];
  readonly tailLines: readonly string[];
  readonly stderrTailLines: readonly string[];
}

/**
 * 偶发红复跑的一次复跑结果：嵌在失败记录旁（`record.rerun`），
 * 两次运行证据都留档，**任务判定取第二次**（复跑绿 ⇒ 任务照常 completed）。
 */
export interface TaskDeliveryVerificationRerun {
  readonly exitCode: number;
  readonly timedOut: boolean;
  readonly durationMs: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly stdoutTruncated?: boolean;
  readonly stderrTruncated?: boolean;
  readonly failureSummary?: TaskDeliveryFailureSummary;
}

/**
 * 本地扩展（不改 packages/task-engine 里的 `TaskDeliveryVerificationRecord` —— 该目录不在本单允许写入范围）：
 * 合同验证记录不带 `kind`（缺省即 'contract'，向后兼容）；
 * 内置空白检查与类型耦合扫分别显式带 `kind: 'builtin-whitespace'` / `'type-coupling-sweep'`；
 * 写范围失败记录补 `logPath` 指向持久审计；
 * 失败记录补 `failureSummary`（结构化失败归因）与 `rerun`（偶发红复跑证据）。
 */
type TaskDeliveryVerificationRecordWithKind = TaskDeliveryVerificationRecord & {
  readonly kind?: 'contract' | 'type-coupling-sweep' | typeof BUILTIN_WHITESPACE_KIND;
  readonly locations?: readonly string[];
  readonly logPath?: string;
  readonly failureSummary?: TaskDeliveryFailureSummary;
  readonly rerun?: TaskDeliveryVerificationRerun;
};

/** 类型耦合扫在审计里的留痕字段；仅在「确有追加」或「扫描被放弃」时出现，空选择不写（形状不变）。 */
type TaskDeliveryAuditWithTypeCouplingSweep = TaskDeliveryAudit & {
  readonly typeCouplingSweep?: {
    readonly status: 'appended' | 'skipped';
    readonly suites: readonly string[];
    readonly truncated: boolean;
    readonly durationMs: number;
    readonly skipReason?: string;
  };
};

/**
 * 通道工具产物目录排除在审计里的留痕字段；仅在「确有排除」时出现，空排除不写（形状不变，同 typeCouplingSweep）。
 *
 * why 必须留痕：排除是「枚举折叠产物的豁免」，父会话复核交付时得看得见排除了什么，
 * 否则豁免就成了静默吞证据（.git-shadow 误伤案 · mission_1797264638403_134）。
 */
type TaskDeliveryAuditWithToolArtifactExclusions = TaskDeliveryAudit & {
  readonly toolArtifactExclusions?: readonly string[];
};

/**
 * 落基线检测的留痕字段（快照交付基线漂移 · @since task_1797397195529_2）。
 * 仅在**确有漂移证据**时出现（形状不变纪律：空则不写，同 typeCouplingSweep / sizeGuard）。
 */
export type TaskDeliveryAuditWithBaselineDrift = TaskDeliveryAudit & {
  readonly baselineDrift?: SnapshotBaselineDrift;
};

/**
 * **验收环境自持**的留痕字段（@since task_1798239073346_14 · 单 A · mission_1798238390079_5）。
 *
 * 仅在**环境补不齐**（门禁判不了）时出现；环境齐备时不写键（形状不变纪律：空则不写，
 * 同 typeCouplingSweep / sizeGuard）。
 *
 * why 要留痕：「判不了也要留痕」—— 父会话复核时得一眼看见「这次不是这单做砸了，
 * 是现场没备齐（world 路径没命中 / dev 回退物化没落地）」，否则只能去猜。
 */
export type TaskDeliveryAuditWithVerificationEnvironment = TaskDeliveryAudit & {
  readonly verificationEnvironment?: {
    readonly status: 'unavailable';
    /** 解析到的 world 仓路径（没命中 = null）。 */
    readonly worldPath: string | null;
    /** 判不了的原因（人话）。 */
    readonly reason: string;
  };
};

/**
 * 受保护路径命中在审计里的留痕字段（写范围×受保护路径语义冲突修复 · task_1797456478581_3）。
 * 仅在**确有命中**时出现，空则不写键 —— 形状不变纪律，同 typeCouplingSweep / sizeGuard。
 * 导出供消费方（验尸门禁 / 结果信封 / 守卫测试）按同一形状读取。
 */
export type TaskDeliveryAuditWithProtectedPathHits = TaskDeliveryAudit & {
  readonly protectedPathHits?: readonly string[];
};

/**
 * 脚手架临时目录排除在审计里的留痕字段（@since task_1797609965342_7）。
 * 仅在**确有排除**时出现，空则不写键 —— 形状不变纪律，同 toolArtifactExclusions / typeCouplingSweep。
 */
type TaskDeliveryAuditWithScratchExclusions = TaskDeliveryAudit & {
  readonly scratchExclusions?: readonly string[];
};

/**
 * 预置目录（presetPaths）排除在审计里的留痕字段（@since task_1798177939438_15）。
 * 仅在**确有排除**时出现，空则不写键 —— 形状不变纪律，同 toolArtifactExclusions / scratchExclusions。
 *
 * why 必须留痕：预置目录是父会话预复制进 worktree 的运行时依赖（如 `.kling-home` 凭据），
 * 任务期间被写动属预期，但它**永不属交付物**。排除动作卷走的是 WIP 快照里的预置目录证据，
 * 父会话复核交付时得看得见剔除了什么，否则排除就成了静默吞证据。
 */
type TaskDeliveryAuditWithPresetPathExclusions = TaskDeliveryAudit & {
  readonly presetPathExclusions?: readonly string[];
};

/**
 * 已知副产物豁免在审计里的留痕字段（@since task_1798322048567_1）。
 * 仅在**确有排除**时出现，空则不写键 —— 形状不变纪律，同 presetPathExclusions。
 *
 * why 必须留痕：收尾恢复面（task-workspace-lifecycle-node）已把命中条目恢复登记基点，
 * 但 G2 与收尾之间存在窗口（G2 自己跑验收命令 / worker 完成后未立即收尾）⇒ 枚举点仍可能
 * 看见命中条目。此刻出现 = 副产物改写未恢复或恢复后又写动 —— 审计得看得见剔除了什么，
 * 否则排除就成了静默吞证据。
 */
type TaskDeliveryAuditWithSideEffectExclusions = TaskDeliveryAudit & {
  readonly sideEffectExclusions?: readonly string[];
};

/**
 * 写域外**未跟踪**文件在审计里的单列留痕（快照交付 R2 修面 · task_1797829760952_20；
 * 判罚口径已由 @since task_1798636931699_8 改回「越界即判死」）。
 *
 * 历史：R2 修面曾把「写域外但未跟踪」的文件从 writeScope.violations 里摘出、只单列留痕
 *   （理由：验尸/救援两条链路对同一批文件只单列清点，G2 判死会造成口径分裂）。
 * 事故 task_1798591671078_5 证明那个「不判死」是**空壳交付的成因**：实现没进任何提交
 *   ⇒ 交付看起来干净 ⇒ 父会话看不到任何信号 ⇒ 未并回清单也是 0。
 *
 * 现行口径（@since task_1798636931699_8）：
 *   - 写域外未跟踪文件**保留**在 writeScope.violations 里（逐条点名）⇒ 判
 *     `write_scope_violation`；`observed_untracked` 仍单列留痕（父会话复核看得见清单）；
 *   - 合同内未跟踪文件**另判一码** `untracked_not_committed`（不是越界，是「货没进提交」）；
 *   - tracked 腿（基点相对差量、基线漂移三眼差量）判定**逐字不变**；
 *   - staged 未提交（`git add` 过）走基点差量腿 ⇒ 照旧判死（staging ≠ untracked）。
 * 明细口径：只记「untracked 且合同外」；合同内未提交文件另记 `untrackedNotCommitted`；
 * scratch / 预置目录 / 已知副产物豁免 / 工具产物目录在枚举点已剔除，不在此列。
 */
type TaskDeliveryAuditWithObservedUntracked = TaskDeliveryAudit & {
  readonly observed_untracked?: readonly string[];
};

/**
 * G2 内置空白检查合同级豁免在审计里的留痕字段（@since task_1797919170023_24）。
 *
 * 仅在**合同显式登记了 `whitespaceExemptPaths`** 时出现（形状不变纪律：无豁免声明
 * ⇒ 键永不出现，同 typeCouplingSweep / sizeGuard）；`invalidEntries` 非空同样写键
 * —— 豁免条目非法必须留痕，不能静默吞（同 .git-shadow 误伤案的豁免留痕纪律）。
 */
type TaskDeliveryAuditWithWhitespaceCheck = TaskDeliveryAudit & {
  readonly whitespaceCheck?: {
    /** 命中豁免被摘出的完整判罚行（`文件:行`），保序去重。 */
    readonly exempted: readonly string[];
    /** 无法判定的豁免条目（空串 / 含 `:`）；留痕不判死，判定按未豁免口径走。 */
    readonly invalidEntries: readonly string[];
  };
};

/**
 * 基线漂移复核在审计里的留痕字段（@since task_1797688376238_38 · 事故 task_1797678972802_5）。
 * 仅在**复核确实发生过**时出现（resolved / excluded / unavailable 三种结论）；
 * 没发生复核（没有漂移 / 判不了集成分支头）⇒ **不写键**（形状不变纪律，空则不写）。
 */
export type TaskDeliveryAuditWithBaseStale = TaskDeliveryAudit & {
  readonly baseStale?: BaseStaleEvidence;
};

/**
 * 验收竞态的**重跑原因**（@since task_1798364379952_39 · 事故 task_1798359827164_21）。
 *
 * 事故形状（真机 2026-12-27 17:21 · task_1798359827164_21）：交付门禁跑合同验收命令的
 *   **验收窗口**内 HEAD 挪了（收尾 WIP 提交落定 / worker 自行提交）⇒ 首跑结论判的是
 *   **旧现场** ⇒ 本次验收结果作废 ⇒ 按最终提交态**重跑一次**再裁决。
 *
 * why 用固定文案：审计里要能一眼分辨「重跑是因为验收窗口内 HEAD 移动」与其它重跑
 *   （偶发红复跑那条口径把两次运行嵌在同一条记录里，不改判定口径）。
 */
export const VERIFICATION_RERUN_HEAD_MOVED_REASON = 'HEAD moved during verification';

/**
 * 验收竞态重跑的留痕字段（@since task_1798364379952_39 · 事故 task_1798359827164_21）。
 *
 * 仅在**确有重跑**时出现（形状不变纪律：没重跑 ⇒ 键不出现，同 baseStale / sizeGuard）。
 * why 必须留痕：重跑意味着「首跑的结论没算数」—— 父会话复核时得一眼看见「这次不是
 *   首跑判红的，是验收窗口里 HEAD 挪了、按最终提交态重跑过」，否则误判与救回都无从追溯。
 */
export type TaskDeliveryAuditWithVerificationRerun = TaskDeliveryAudit & {
  readonly verificationRerun?: {
    /** 重跑原因（当前唯一取值：{@link VERIFICATION_RERUN_HEAD_MOVED_REASON}）。 */
    readonly reason: string;
    /** 验收窗口起点的 HEAD（合同命令执行**前**取的快照）。 */
    readonly headBefore: string;
    /** 验收窗口终点的 HEAD（合同命令执行**后**取的快照）。 */
    readonly headAfter: string;
  };
};

/**
 * 附加可写仓差量在审计里的形状（@since task_1797950282510_19）：仅声明过附加仓时
 * 出现 `extraRwChanges` 键，零改动也如实记 —— 审计形状不变纪律，同 typeCouplingSweep。
 */
type TaskDeliveryAuditWithExtraRwChanges = TaskDeliveryAudit & {
  readonly extraRwChanges?: readonly TaskDeliveryExtraRwChange[];
};

/**
 * 合同派生写范围在审计里的留痕字段（@since task_1798164140171_10 ·
 * mission_1798122373512_138）。
 *
 * 仅在**确有派生放行**时出现（形状不变纪律：一条都没派生 ⇒ 键永不出现，
 * 同 typeCouplingSweep / sizeGuard）。每条派生路径都带派生依据
 * （哪个改动文件引出了它、那条 import 说明符原文、依据链）—— 派生放行必须可审计。
 */
export type TaskDeliveryAuditWithDerivedScope = TaskDeliveryAudit & {
  readonly derivedScope?: {
    /** 派生放行的路径与派生依据（按路径升序）。 */
    readonly entries: readonly TaskDerivedScopeEntry[];
    /** 派生出来的路径（白名单视角，省得从 entries 里再挑一遍）。 */
    readonly derivedPaths: readonly string[];
    /** 改动集过大 / 说明符过多 ⇒ 扫读被截断（认不全，如实记）。 */
    readonly truncated: boolean;
  };
};

/**
 * 合同外路径的**显式判定结果**留痕字段（@since task_1798232755044_5 ·
 * mission_1798204962797_43 R1）。
 *
 * why 要这一段：写范围审计此前对「既不在 allowedPaths 也不在 forbiddenPaths」的灰区路径
 *   只有两种结局 —— 判越界（进 `writeScope.violations`）或**无声混过**（生效 allowedPaths
 *   里含派单面自动并进来的组合根接线缺省白名单条目 ⇒ 不判越界，回执里也不留痕）。
 *   后者让父会话复核时看到「合同未列却通过了」却查不到任何结论 —— 判定面不一致
 *   （实证：task_1798201285815_37 静默通过 vs task_1798201245503_33 判越界拒收）。
 *   本字段把每条灰区路径的**结论 + 依据 + 理由**钉在审计回执里：静默变成有结论。
 *
 * 仅在**确有灰区路径**时出现（形状不变纪律：一条都没有 ⇒ 键永不出现，
 *   同 typeCouplingSweep / sizeGuard / writeScopeAttribution）。纯留痕：**不改判定**
 *   —— failureCode / G2 裁决口径一字不动（不新增拦截面）。
 */
export type TaskDeliveryAuditWithScopeDecisions = TaskDeliveryAudit & {
  readonly writeScopeDecisions?: readonly TaskDeliveryScopeDecision[];
};

/**
 * 写范围越界的**归因留痕**字段（@since task_1798039631194_26 ·
 * mission_1798039631194_26）。
 *
 * why 要这一段：`writeScope.violations` 只点名「哪些路径越界」，`failureCode`
 *   只给分类 —— 「**这条验收命令验出来的活，为什么被判越界**」没有答案载体
 *   （实证形态：验收命令跑 typecheck / jest ⇒ tsconfig*.json / jest.config.js
 *   没进合同写范围 ⇒ worker 补写编译配置即越界，审计里却查不到对应关系）。
 *   本字段把越界路径与**触发判罚的那组验收命令**钉在同一处，验尸时按图索骥。
 *
 * 仅在**确有越界**时出现（形状不变纪律：`writeScope.status === 'failed'` 且
 *   `violations` 非空 ⇒ 才写键，同 typeCouplingSweep / sizeGuard / derivedScope）。
 * 纯留痕，不改变判定：failureCode / G2 裁决口径一字不动。
 */
export type TaskDeliveryAuditWithWriteScopeAttribution = TaskDeliveryAudit & {
  readonly writeScopeAttribution?: {
    /** 越界路径清单（= writeScope.violations 原样，保序）。 */
    readonly violations: readonly string[];
    /** 合同面的验收命令原文（触发判罚的那组工作命令）。 */
    readonly relatedVerificationCommands: readonly string[];
  };
};

/**
 * 脚手架临时目录（@since task_1797609965342_7 · .git-shadow 误伤案同款纪律）：
 * 验证脚手架临时文件约定落 `<仓根>/.stratix-scratch/`，该目录**允许产生、不入交付、收尾清理**。
 * 写范围审计在送审前从未跟踪枚举与基点差量里剔除以该目录为前缀的条目；
 * 合同外其余路径照旧判死（`write_scope_violation` 行为零放宽），确有排除才在审计留痕
 * `scratchExclusions`（与既有 protectedPathHits 重分类不同：这里是「不送审」，不进 changes 语义）。
 */
export const STRATIX_SCRATCH_DIR = '.stratix-scratch/';

/** 路径是否落在脚手架临时目录内（`dir/` 前缀 ⇒ 整目录豁免；仅目录、不扫全库）。 */
function isScratchPath(candidate: string): boolean {
  return candidate.startsWith(STRATIX_SCRATCH_DIR);
}

interface ProcessError extends Error {
  readonly code?: number | string | null;
  readonly killed?: boolean;
  readonly signal?: string | null;
}

export interface NodeTaskDeliveryOptions {
  readonly timeoutMs?: number;
  readonly maxBuffer?: number;
  readonly maxOutputChars?: number;
  /**
   * G2 交付体积守卫阈值（@since task_1797390045006_1 · 事故 GH001）：单文件与交付总量
   * 字节数上限。缺省 50MB / 200MB（依据见 delivery-gates.ts 常量注释）；测试用小阈值注入，
   * 不必造真 50MB 文件。
   */
  readonly fileSizeLimitBytes?: number;
  readonly totalSizeLimitBytes?: number;
  /**
   * 日志口（缺省 console.warn，同 character-bake-service / ledger-projection-service 的既有口径）。
   * 只记**降级/异常**这类事实（不记文件内容、不记环境变量值）——
   * 落基线探测失败等旁路异常在这里留一行痕，审计面本身不因此改形状。
   */
  readonly logger?: (line: string) => void;
  /**
   * 宿主 env 的取值源（缺省 `process.env`）：验收命令 env 从它取（@since task_1798239073346_14 · 单 A）。
   *
   * why 要可注入：门禁在 service 进程里跑，命令 env 该是哪一套必须可控；
   *   （进程 env 是全局的，测试里改它会串到别的用例）。
   * **world 路径不再从这里取**（@since task_1798448643902_1 订阅契约）：改读 world 发布的 manifest，
   *   测「world 不可达」那一档 = 不放 manifest，不用摘 env。
   */
  readonly hostEnv?: Readonly<Record<string, string | undefined>>;
  /**
   * 运行时订阅槽的基目录（服务数据目录；契约 docs/design/world-subscription-contract.md §2 ①，@since task_1798448643902_1）：
   * 验收环境自持查 `<dataDir>/.stratix/world-manifest.json` 时用。缺省只探开发期槽
   * （`<工作区|检出根>/.stratix/…`）。生命周期装配时把自己的 dataDir 递进来（同一实例、同一槽）。
   */
  readonly dataDir?: string;
}

export interface NodeTaskDeliveryReviewInput {
  readonly taskId: string;
  readonly cwd: string;
  readonly baseCommit: string;
  readonly contract: TaskDeliveryContract;
  readonly auditPath: string;
  readonly executionEnvironment?: TaskExecutionEnvironment;
  readonly nodeModulesDependency?: 'symlink' | 'exempt_real';
  /**
   * 基线漂移复核开关（@since task_1797688376238_38 · 事故 task_1797678972802_5）。
   *
   * 缺省**开**：门禁红了、且集成分支已领先本单登记基点时，自动做一次
   * 「并上集成分支重跑门禁」的复核（并基线复跑通过 ⇒ 不判 failed，落 base_stale_resolved）。
   * 显式 false ⇒ 不复核（维持原判定，审计里不写 baseStale 键）。
   *
   * why 验尸门禁那侧要显式关：验尸是**旁路**门禁（不改任务终态），复核是为把
   * 「健康交付被误判失败」救回来 —— 旁路不判死活，就不必再花一遍门禁的墙钟。
   */
  readonly baseStaleRecheck?: boolean;
  /**
   * 附加可写仓（extra_rw_paths）的**派单时基线**（@since task_1797950282510_19）。
   * 给了 ⇒ 逐仓扫交付时现场、与基线算差量，审计写 `extraRwChanges` 键
   * （零改动也如实记；工作区合同没点名附加仓 ⇒ 不扫、不写键，形状不变）。
   * 没给但点名过附加仓 ⇒ 该仓记「不可归属」（老条目，不猜 —— 不拿它救零改动判定）。
   */
  readonly extraRwBaselines?: readonly ExtraRepoBaseline[];
}

const DEFAULT_TIMEOUT_MS = 15 * 60_000;
const DEFAULT_MAX_BUFFER = 16 * 1024 * 1024;
const DEFAULT_MAX_OUTPUT_CHARS = 64_000;

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function git(cwd: string, args: readonly string[], maxBuffer: number): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile('git', [...args], {
      cwd,
      timeout: 10_000,
      maxBuffer,
      windowsHide: true,
      encoding: 'utf8',
    }, (error, stdout) => error ? reject(error) : resolve(stdout));
  });
}

function nulLines(text: string): string[] {
  return text.split('\0').filter((item) => item.length > 0);
}

/**
 * 当前 HEAD（验收窗口的边界快照用）。
 *
 * why 读不出就返回空串而不是抛：验收窗口边界判不了 ⇒ **不重跑**（判不了 ≠ 用重跑掩盖），
 *   也不许把「读不出」变成整单失败（读不出时后续证据采集会照旧按既有口径处理）。
 */
async function readHeadCommit(cwd: string, maxBuffer: number): Promise<string> {
  try {
    return (await git(cwd, ['rev-parse', 'HEAD'], maxBuffer)).trim();
  } catch {
    return '';
  }
}

// ── 附加可写仓（extra_rw_paths）交付时差量（@since task_1797950282510_19）────────────
// 取数参数镜像 gateway 的 extra-repo-audit（rev-parse HEAD / status --porcelain -z /
// diff --name-only --no-renames -z）；差量**判定**只有 core 那一份（diffExtraRepoChanges），
// 这里只取数 —— 另写一份判定口径必然漂。全 no-throw：单仓判不出 ⇒ known=false 留痕，
// 不把门禁翻失败（附加仓审计是旁路留痕）。

/** 扫一个附加仓的交付时现场（HEAD + 脏路径 + 基线..当前提交动过的路径）。 */
const scanExtraRwRepo = async (
  repo: string,
  baselineHead: string | null,
  maxBuffer: number,
): Promise<ExtraRepoFact> => {
  let headCommit: string;
  try {
    headCommit = (await git(repo, ['rev-parse', 'HEAD'], maxBuffer)).trim();
  } catch (error) {
    return {
      repo,
      state: 'unavailable',
      headCommit: null,
      dirtyPaths: [],
      committedPaths: [],
      detail: `读不出 HEAD：${describe(error)}`,
    };
  }
  if (headCommit.length === 0) {
    return {
      repo,
      state: 'unavailable',
      headCommit: null,
      dirtyPaths: [],
      committedPaths: [],
      detail: 'HEAD 是空串',
    };
  }
  let dirtyPaths: readonly string[];
  try {
    const status = await git(repo, ['status', '--porcelain', '-z'], maxBuffer);
    dirtyPaths = [...new Set(
      parseGitPorcelainEntries(status)
        .filter((entry) => !isIgnoredPorcelainEntry(entry))
        .map((entry) => entry.path),
    )].sort();
  } catch (error) {
    return {
      repo,
      state: 'unavailable',
      headCommit,
      dirtyPaths: [],
      committedPaths: [],
      detail: `读不出状态：${describe(error)}`,
    };
  }
  let committedPaths: readonly string[] = [];
  let committedFaceDetail: string | undefined;
  if (baselineHead !== null && baselineHead !== headCommit) {
    try {
      const diff = await git(
        repo,
        ['diff', '--name-only', '--no-renames', '-z', `${baselineHead}..${headCommit}`],
        maxBuffer,
      );
      committedPaths = diff.split('\0').filter((item) => item.length > 0);
    } catch (error) {
      // diff 失败（基线提交不可达 / 仓库被重写）⇒ 提交面判不了：headCommit 置 null
      //   （差量侧据此 known=false ⇒ 提交面那条腿不参与判定），脏污面照旧可归属。
      committedFaceDetail = `提交面判不了（git diff 失败）：${describe(error)}`;
    }
  }
  return {
    repo,
    state: 'scanned',
    headCommit: committedFaceDetail ? null : headCommit,
    dirtyPaths,
    committedPaths,
    ...(committedFaceDetail ? { detail: committedFaceDetail } : {}),
  };
};

/**
 * 逐仓取交付时现场并与派单基线算差量。
 *
 * 输入基线为空（声明过但登记条目没基线 —— 老条目/采集失败）⇒ 仍逐仓扫现场：
 *   差量侧判「不可归属」（known=false attributable=false），留痕但不参与判定（不猜）。
 */
const diffExtraRwRepos = async (
  baselines: readonly ExtraRepoBaseline[],
  maxBuffer: number,
): Promise<readonly { readonly delta: ExtraRepoDeltaResult; readonly headCommitTo: string | null }[]> => {
  const deltas: { readonly delta: ExtraRepoDeltaResult; readonly headCommitTo: string | null }[] = [];
  for (const baseline of baselines) {
    const fact = await scanExtraRwRepo(baseline.repo, baseline.headCommit, maxBuffer);
    deltas.push({ delta: diffExtraRepoChanges(baseline, fact), headCommitTo: fact.headCommit });
  }
  return deltas;
};

// ── 落基线检测（快照交付基线漂移 · 事故 task_1797381283775_12 / task_1797381363436_13）────
//
// 事故形状（2026-12-16 两次 WIP 快照交付，master 修复提交 1a52e42a 只读参考）：
//   任务工作树的内容停在**过期基线**上，而分支 HEAD 已被挪到集成分支的新提交；
//   快照收尾把整棵树原样落盘 ⇒ 交付分支相对集成分支**回退**了合同外路径
//   （M0 一例：m4new 的 usage pool 维 / world pool 投影 / 253 行守卫 / 两份 worker 报告
//   与 docs 行被整段打掉，守卫同被删 ⇒ 其后四轮全量 jest 全绿，静默回退）。
//
// 为什么会全绿：G2 写范围审计此前只看**基点相对差异**（`git diff --name-only baseCommit --`）。
//   过期基线与工作树内容一致 ⇒ 这批回退在基点相对差异里**根本不出现**（基点与工作树两侧
//   都没有那些文件）⇒ 审计看不见 ⇒ 全绿放行。真正能看见它的是**工作树相对分支 HEAD 的差异**
//   （`git diff --name-only HEAD --`）：分支 HEAD 有、工作树没有 ⇒ 一眼可见。
//
// 本次口径（不改失败码词汇表）：
//   写范围审计吃**三份差异的并集** ——
//     ① 基点相对差异（既有口径，changes）；
//     ② 工作树相对**分支 HEAD**的差异（第一只眼睛：工作树停在过期基线、分支 HEAD 已挪走）；
//     ③ 交付树相对**与集成分支的共同祖先**的差异（第二只眼睛：过期内容已被提交进分支历史，
//        此时工作树 == 分支 HEAD，② 看不见，只有 ③ 看得见 —— 那正是并回集成分支时真正会落下的改动）。
//   并集里落在合同外的路径一律判越界（既有失败码 write_scope_violation，不新增码）。
//   ②③ 多出来的那批另记 `baselineDrift` 留痕，便于事后复盘。
//
// why ③ 要一道「登记基点必须是共同祖先的后代」的闸：共同祖先比登记基点更旧时，
//   ③ 的差异里会混进集成分支自己的历史增量（那些路径本来就不归本单合同管）⇒ 会误伤正常交付。
//   闸不过就跳过 ③（保守：判不了 ≠ 判没了）。
//
// ── 两向语义（事故 task_1797507513286_35 · 合法前移基点被误判越界）────────────────────
// 事故形状：worker 合法把分支建到比**登记基点更新**的集成分支提交上（例：把 master 的新提交
//   并进自己的分支），而登记基点还停在更旧的提交。此时 ①（基点相对差异）里混进了 master
//   自己的历史增量 —— 那些路径根本不归本单合同管（事故现场：M0-2 的 3 个 repo-split 文件
//   被判 write_scope_violation），而 ③ 已经算出了共同祖先相对差异（只见 worker 自身提交），
//   判定却没采用 ⇒ 差量口径与共同祖先口径各说各话。
//
// 修复口径（两向，闸不放松、失败码词汇表不动）：
//   方向一（共同祖先是登记基点的后代）：worker 合法前移了基点 ⇒ **以共同祖先为有效基点
//     重算差量**：相对它算出来的路径与 worker 实际动过的文件一一对应（只见 worker 自身提交，
//     安全等价）⇒ master 自己的历史增量不再混进写范围审计（不误伤）；worker 自己的越界照判。
//   方向二（共同祖先不比登记基点更新：更旧 / 相等 / 无祖先关系）：维持现闸 —— 跳过 ③
//     （mergeBase 留空、mergeBasePaths 为空），有效基点仍是登记基点（保守：判不了 ≠ 判没了）。
//
// 方向一还有一道自限闸：共同祖先必须是分支 HEAD 的**真祖先**（不能是分支 HEAD 本身）。
//   共同祖先 == 分支 HEAD 时（分支自身就是集成分支的尖端：worker 直接在集成分支上提交、
//   或分支 HEAD 被挪到集成分支提交上），相对它算差量**看不见 worker 已提交的改动**
//   ⇒ 那种形态的有效基点仍是登记基点，否则等于把 worker 的提交从写范围审计里抹掉。
//
// 方向一判据的快照基点链上溯放宽（@since task_1797871583165_73 · t22/t62 两连实证）：
//   登记基点是**快照/WIP 提交**（不在集成分支祖先链上）时，「共同祖先是登记基点的后代」
//   永不成立 ⇒ 一律落保守方向二 ⇒ 快照续跑单合法并 master 后，merge 带入的集成分支
//   历史增量混进基点相对差量被误判 write_scope_violation。放宽：沿登记基点的第一父链
//   上溯，取它与集成分支头的最近公共提交为**锚点**（= 快照链的 master 侧父），判据改为
//   「共同祖先是锚点的后代」。登记基点在集成分支祖先链上时锚点就是登记基点本身
//   ⇒ 与旧闸逐字等价；无公共祖先 / 锚点解析不到 ⇒ 维持保守方向二（现状不变）。
//
// ── 方向一误伤非主干血统基点（task_1797915196904_11 · 实证 task_1797914927142_8）────────
// 事故形状：基点 `--base-ref docs/product-atlas`（stratix 仓的 docs 长驻分支，991b75b5，
//   74 个提交未并 master）。任务工作区正常落基点，worker 未及写盘即被判
//   write_scope_violation，violations = 全部 docs/*.md 与若干 docs/** 文件 ——
//   即 docs 分支相对 master 的**差量面**，全都不是 worker 的改动。
// 根因链（task-delivery-node.ts）：① resolveIntegrationHead 取共享检出 HEAD = master；
//   ② candidate = merge-base(integrationHead, headCommit) 与 anchor =
//   merge-base(integrationHead, baseCommit) 对 docs 基点同为分叉点 D；③ 既有锚点闸
//   「D 是自身祖先 ⇒ 过」+「D 是分支 HEAD 祖先 ⇒ 过」双双放行 ⇒ effectiveBase 前移到 D；
//   ④ effectivePaths = diff(D..工作树) = docs 分支 74 提交差量 ⇒ 全被当 worker 越界。
// 关键认知：**纯 git 拓扑无法区分「WIP 快照链基点」与「分支自有历史基点」** ——
//   两者都是「分叉点的后代」。m12 的锚点上溯缺一个判别器。
//
// 修法（方向一闸收紧为三选一放行，其余一律跳过方向一、维持保守方向二）：
//   a) 基点在集成血统上：`merge-base --is-ancestor baseCommit integrationHead`
//      （正常主干基点形态）；
//   b) 基点带本系统 WIP 快照血统：自身**或第一父链祖先**带快照双特征 —— 主题逐字前缀
//      `chore(stratix): WIP <非空id>`（wipCommitSubject，续 WIP 基点解析口 wip-base.ts
//      用同一判据）＋ 作者邮箱逐字 `stratix@localhost`（收尾 commit 的 `-c user.email`
//      覆写标记）。R2 起沿第一父链上溯（封顶 64 步）：覆盖 m12 形态④的**快照合并提交**
//      基点（第一父链剪掉集成血统 ⇒ docs/master 自有历史不可达，判别面与闸 a 不重叠）；
//   c) 既有锚点闸两条件（is-ancestor(anchor, candidate) 与 workerOwnsCommitsOnTop）
//      在 a/b 之上**继续保留**，不回退 m12 语义（R2 复核：m12 的 anchor 严格先于
//      candidate 收紧**整体回退** —— 它误杀了 m12 回归钉④，见锚点闸处的 R2 复核注释）。
// docs 分支基点：a 不满足（不在 master 祖先链）、b 不满足（第一父链全是 docs 自有历史，
//   无 Stratix 快照特征提交）⇒ 跳过方向一 ⇒ 有效基点 = 登记基点 ⇒ violations 只含
//   worker 自身改动。
// 审计放行语义零放松：既有 failureCode、受保护路径重分类、工具产物目录排除全部不变。

/** 落基线检测的判定结果（快照交付基线漂移）。 */
export interface SnapshotBaselineDrift {
  /** 任务登记的基点（合同 baseCommit）——过期基线就是它。 */
  readonly baseCommit: string;
  /** 分支 HEAD（快照提交以它为父；交付的落差相对它成立）。 */
  readonly headCommit: string;
  /** 集成分支头（源检出 HEAD）；解析不到 = null（只作证据，不参与裁决）。 */
  readonly integrationHead: string | null;
  /** 交付分支与集成分支的共同祖先；解析不到 = null。 */
  readonly mergeBase: string | null;
  /**
   * 快照基点锚点（@since task_1797871583165_73）：登记基点沿第一父链上溯到集成分支
   * 血统的最近公共提交（`git merge-base <integrationHead> <baseCommit>`）。
   * 登记基点在集成分支祖先链上时就是登记基点本身；无公共祖先 / 解析失败 = null
   * （null 时方向一闸不放行，锚点不参与裁决，只作留痕）。
   */
  readonly anchorCommit: string | null;
  /**
   * 方向一放行依据（@since task_1797915196904_11 · 三选一放行闸的自证留痕）：
   *   - `integration_lineage`：闸 a 放行（基点在集成血统上，正常主干基点形态）；
   *   - `wip_snapshot`：闸 b 放行（基点带本系统 WIP 快照血统 —— 自身或第一父链祖先
   *     带快照双特征：WIP 主题 `chore(stratix): WIP <taskId>` + Stratix 作者邮箱
   *     `stratix@localhost`；第一父链上溯封顶 64 步，防长链步数抖动）；
   *   - null：没走方向一（a、b 都不满足 ⇒ 保守方向二，长驻分支基点的形态）。
   * 仅在探测真的跑过时与 baselineDrift 同现（形状不变纪律：空则不写）。
   */
  readonly directionOneGate?: 'integration_lineage' | 'wip_snapshot' | null;
  /**
   * 写范围审计实际采用的**有效基点**（方向一 = 共同祖先；方向二 = 登记基点）。
   * 留痕用：事后复盘能一眼看出「这单到底按哪个基点判的」。
   */
  readonly effectiveBase: string;
  /** 基点相对差异盖住、只有「工作树 vs 分支 HEAD」才看得见的路径（已排序）。 */
  readonly hiddenPaths: readonly string[];
  /** 共同祖先相对差异盖住、只有「交付树 vs 共同祖先」才看得见的路径（已排序）。 */
  readonly mergeBasePaths: readonly string[];
  /**
   * 继承内容豁免（@since task_1798247770109_6 · 冤案 task_1798245784271_1）：
   * 在「**登记基点是集成分支头的真后代**」（基座分支领先 master）的前提下，与登记基点树
   * 内容**逐字节相同**、且与分支 HEAD 也相同（本单零触碰）的路径 —— 典型是「基座分支继承自
   * 上一轮」的交付路径（随 ③ 腿整批混进审计）。这批路径已从写范围审计输入剔除
   * （不是本单的写面 ⇒ 不判越界）。仅在确有剔除时出现（形状不变纪律：空则不写）。
   */
  readonly inheritedPaths?: readonly string[];
  /** 上面两批路径里落在合同外的（= 快照整树覆盖 / 回退的合同外路径）。 */
  readonly rolledBackPaths: readonly string[];
}

/** 落基线探测的产物：留痕 + 写范围审计实际采用的差量路径集。 */
interface SnapshotBaselineProbe {
  readonly drift: SnapshotBaselineDrift;
  /** 写范围审计采用的差量路径集（有效基点口径的已跟踪差异 + 未跟踪文件；已排序）。 */
  readonly effectivePaths: readonly string[];
  /**
   * 继承内容豁免名单（@since task_1798247770109_6 · 冤案 task_1798245784271_1）：
   * 与登记基点树内容**逐字节相同**、且与分支 HEAD 也相同（本单零触碰）的路径 ——
   * 从写范围审计的送审并集里剔除（不是本单的写面 ⇒ 不判越界）。已排序；空 = 无剔除。
   */
  readonly inheritedPaths: readonly string[];
}

/**
 * 集成分支头（源检出 HEAD）——既作证据，也参与 ③ 的共同祖先计算。
 * 取法：worktree 的 git common dir（= 源检出的 .git）里的 HEAD。
 * 解析不到（无 git / 目录不可读 / 命令失败）⇒ null，既有判定逐字不变。
 */
async function resolveIntegrationHead(cwd: string, maxBuffer: number): Promise<string | null> {
  try {
    const commonDir = (await git(cwd, ['rev-parse', '--git-common-dir'], maxBuffer)).trim();
    if (commonDir.length === 0) return null;
    const resolved = path.isAbsolute(commonDir) ? commonDir : path.resolve(cwd, commonDir);
    const head = (await git(cwd, ['--git-dir', resolved, 'rev-parse', 'HEAD'], maxBuffer)).trim();
    return head.length > 0 ? head : null;
  } catch {
    return null;
  }
}

/** git 退出码判定（`merge-base --is-ancestor` 的正常非零不是错误）。 */
async function gitSucceeds(cwd: string, args: readonly string[], maxBuffer: number): Promise<boolean> {
  try {
    await git(cwd, args, maxBuffer);
    return true;
  } catch {
    return false;
  }
}

/** 单个提交的格式化字段（`git show -s --format=…`）；解析失败 ⇒ null（判不了 ≠ 判是）。 */
async function commitFormatField(
  cwd: string,
  commit: string,
  format: readonly string[],
  maxBuffer: number,
): Promise<readonly string[] | null> {
  try {
    const out = (await git(
      cwd,
      ['show', '-s', `--format=${format.map((field) => `%${field}`).join('%x1f')}`, commit],
      maxBuffer,
    )).trim();
    if (out.length === 0) return null;
    return out.split('\x1f').map((field) => field.trim());
  } catch {
    return null;
  }
}

/**
 * **WIP 快照提交的作者标记**（@since task_1797915196904_11）—— 字面量落在本文件，原因：
 *   它的**定义处**（task-workspace-lifecycle-node.ts 收尾环 commit 行）不在本任务的
 *   写范围合同内，抽公共常量就得写那个文件 ⇒ 本单以「判别读口本地常量 + 注释指回
 *   定义处」替代跨文件抽取；格式与 lifecycle 收尾环的 `-c user.email=stratix@localhost`
 *   覆写逐字同形，两处判据漂移由快照基点链上溯套件（同形夹具）回归钉住。
 * 语义：收尾快照提交的作者邮箱；worker 工作区统一配 `stratix@example.invalid`，
 *   两域永不重叠 ⇒ 可作快照判别特征。
 */
const WIP_SNAPSHOT_AUTHOR_EMAIL = 'stratix@localhost';

/**
 * WIP 快照主题的**格式前缀**（单一事实源仍是 lifecycle 的 wipCommitSubject）。
 *
 * 即 `wipCommitSubject('')` —— `chore(stratix): WIP `（尾随空格）。`<taskId>` 位非空由
 * 判别处的 `subject.length > prefix.length` 保证（恰好等长 = 空 id ⇒ 判非）；普通交付
 * 提交（`snapshot wip` / `worker delivery`）根本不以该前缀开头，starts 判假。格式漂移时
 * 这里自动跟随（函数包一层只为集中注释与单一引用点）。
 */
function wipSubjectPrefix(): string {
  return wipCommitSubject('');
}

/**
 * 基点有没有**本系统创建的 WIP 快照血统**（确定性特征 · task_1797915196904_11 调研结论；
 * R2 修正 @task_1797917754811_20：闸 b 覆盖**快照合并提交基点** —— m12 回归钉④的登记基点形态）。
 *
 * 收尾快照由 Stratix 代提交（task-workspace-lifecycle-node.ts 的收尾环），快照提交有两个
 * 源码级确定性特征，缺一即可判非（宁可保守落方向二，不可把长驻分支历史误当快照）：
 *   ① 主题形如 `chore(stratix): WIP <某任务id>`（wipCommitSubject 的格式 —— 续 WIP 基点
 *     解析口 gateway/service/wip-base.ts 用同一判据认提交；快照可能来自**任一前序任务**，
 *     主题内嵌的是那笔任务自己的 id，故认**格式**不认具体 id）；
 *   ② 作者邮箱逐字等于 `stratix@localhost`（收尾 commit 用 `-c user.email=…` 临时覆写；
 *     worker 侧 git config 不会用这个保留域邮箱 —— 真实任务工作区统一配
 *     `stratix@example.invalid`，两域永不重叠）。
 *
 * R2 缺口修补（task_1797917754811_20）：b41f8bf9 半成品只 `show -s` 基点**自身**——
 *   m12 回归钉④的登记基点是快照**合并提交**（双父：快照 S1 + 集成分支头；git merge 默认
 *   主题 + worker git config 邮箱，双特征天然落空）⇒ 闸 b 判非 ⇒ 方向一跳过 ⇒ M1 并
 *   master 带入的集成分支历史增量重新混进 violations（正是 m12 要消灭的假阳）。
 *   修法：闸 b 升级为**沿基点第一父链上溯**找快照特征提交——快照基点链是收尾环代提交的
 *   **第一父**历史（S1 ← 续跑 S2 ← …），合并进来的集成分支头永远在**第二父**侧 ⇒
 *   第一父链天然剪掉集成血统 ⇒ docs / master 自有历史不可达 ⇒ 判别面与闸 a 不重叠；
 *   上溯步数封顶 64（WIP 续跑链远短于此；防异常长链的步数抖动，超顶保守判非）。
 *   命中判据与半成品逐字相同：WIP 主题前缀（`<id>` 位非空）+ 作者邮箱逐字相等。
 *
 * 双特征都验**原文 equality / 前缀**，不做宽松子串匹配：能伪造出这两串原文的提交，
 * 必然也走过本仓的收尾环或刻意仿冒 —— 后者不属于本闸的威胁模型（闸只防「拓扑同形
 * 的长驻分支基点被误放」，不防「蓄意伪造快照特征」；真伪造在写范围审计里照样现形）。
 * 解析不出（对象缺失 / 命令失败 / 链走尽）⇒ false，维持保守方向二。
 * 调研与修复全程记录：reports/weak-model/task_1797917754811_20.md §快照提交特征调研。
 *
 * 禁止事项：判别函数**只读 git**（show -s / rev-parse），不 checkout、不写盘、不建引用。
 */
async function isWipSnapshotLineageBase(
  cwd: string,
  baseCommit: string,
  maxBuffer: number,
): Promise<boolean> {
  // 快照链第一父历史上溯深度上限：WIP 续跑链远短于此（收尾环每轮任务至多一个快照提交，
  // 续跑也只在链尾追加）；封顶只防异常长链的步数抖动，超顶按「判不了」保守落 false。
  const WIP_CHAIN_WALK_MAX_STEPS = 64;
  const wipPrefix = wipSubjectPrefix();
  let current = baseCommit;
  for (let step = 0; step < WIP_CHAIN_WALK_MAX_STEPS; step += 1) {
    const [subject, authorEmail, parent] = await commitFormatField(
      cwd,
      current,
      ['s', 'ae', 'P'],
      maxBuffer,
    ) ?? [];
    if (subject === undefined || authorEmail === undefined) return false;
    if (subject.startsWith(wipPrefix) && subject.length > wipPrefix.length
      && authorEmail === WIP_SNAPSHOT_AUTHOR_EMAIL) {
      return true;
    }
    if (parent === undefined || parent.length === 0) return false; // 根提交：链走尽。
    current = parent.split(' ')[0] as string; // 第一父（快照链）。
  }
  return false; // 上溯封顶：保守判非。
}



/**
 * 落基线检测：两份「基点相对差异盖不住」的落差，各有多少路径、其中多少落在合同外。
 *
 *   ② 工作树相对**分支 HEAD**的差异（`git diff HEAD --`）——
 *      抓「工作树停在过期基线、分支 HEAD 已被挪到集成分支新提交」的形态（事故原形）。
 *   ③ 交付树相对**与集成分支的共同祖先**的差异（`git diff <mergeBase> --`）——
 *      抓「过期内容已被提交进分支历史」的形态（此时工作树 == 分支 HEAD，② 看不见）。
 *      闸：共同祖先必须是**有效基点锚点**的后代（登记基点沿第一父链上溯到集成分支血统的
 *      最近公共提交，正常形态即登记基点本身），否则跳过（避免把集成分支自己的历史增量误当越界）。
 *
 * 两向语义（方向一 / 方向二，见本文件上方的口径注释）：共同祖先是登记基点的后代时，
 *   **以共同祖先为有效基点重算差量**（只见 worker 自身提交）；否则有效基点仍是登记基点。
 *
 * @param baseRelativePaths 基点相对差异的路径集合（已归一，仓库相对 POSIX）。
 * @param untrackedPaths 未跟踪文件路径集合（已归一；未跟踪文件永远算 worker 自己的改动）。
 */
async function detectSnapshotBaselineDrift(input: {
  readonly cwd: string;
  readonly baseCommit: string;
  readonly headCommit: string;
  readonly contract: TaskDeliveryContract;
  readonly baseRelativePaths: readonly string[];
  readonly untrackedPaths: readonly string[];
  readonly maxBuffer: number;
  readonly nodeModulesSymlink: boolean;
}): Promise<SnapshotBaselineProbe> {
  const keepNodeModules = (file: string): boolean =>
    file !== 'node_modules' || !input.nodeModulesSymlink;
  // ② 工作树相对分支 HEAD 的落差。
  const pending = nulLines(await git(
    input.cwd,
    ['diff', '--name-only', '--no-renames', '-z', 'HEAD', '--'],
    input.maxBuffer,
  )).filter(keepNodeModules);
  const baseSet = new Set(input.baseRelativePaths);
  const hiddenPaths = [...new Set(pending.filter((file) => !baseSet.has(file)))].sort();

  // ── 继承内容豁免的两张「内容差」底表（@since task_1798247770109_6 · 冤案 task_1798245784271_1）──
  // ① 工作树相对**登记基点**的当前内容差（`git diff --name-only --no-renames -z <baseCommit> --`）：
  //    差集之外 ⇒ 工作树内容与登记基点树内容**逐字节相同** ⇒ 该路径不是本单写面。
  // ② ② 腿的落差集合（`git diff HEAD --`，即上面那条 pending）：命中 ⇒ 工作树内容与分支
  //    HEAD 不同 ⇒ 那是「工作树停在过期基线、分支 HEAD 已挪走」的**整树回退**信号
  //    （快照交付静默回退案的老看门狗）⇒ **不豁免**（豁免它等于把回退放回去，零放宽不变量）。
  // ③ 未跟踪文件：git 的两条 diff 都不列未跟踪文件 ⇒ 必须显式排除（未跟踪永远算本单改动）。
  // 零放宽不变量：本修复只剔「内容与登记基点相同 **且** 与分支 HEAD 也相同」的路径；
  //   worker 真正重写过的路径（内容 ≠ 基点内容）照旧进审计判死。
  const baseContentDiff = new Set(nulLines(await git(
    input.cwd,
    ['diff', '--name-only', '--no-renames', '-z', input.baseCommit, '--'],
    input.maxBuffer,
  )).filter(keepNodeModules));
  const pendingSet = new Set(pending);
  const untrackedSet = new Set(input.untrackedPaths);

  // ③ 交付树相对共同祖先的落差 ＋ 有效基点（两向语义）。
  const integrationHead = await resolveIntegrationHead(input.cwd, input.maxBuffer);
  let mergeBase: string | null = null;
  // 快照基点锚点：登记基点与集成分支头的最近公共提交（见上方口径注释 · 快照基点链上溯）。
  let anchorCommit: string | null = null;
  let mergeBasePaths: string[] = [];
  // 方向一放行依据的自证留痕（@since task_1797915196904_11）：null = 没走方向一（保守方向二）。
  let directionOneGate: 'integration_lineage' | 'wip_snapshot' | null = null;
  // 方向二的默认：有效基点 = 登记基点，差量 = 基点相对差异（既有口径，逐字不变）。
  let effectiveBase = input.baseCommit;
  let effectivePaths = [...new Set(input.baseRelativePaths)].sort();
  if (integrationHead !== null) {
    // ── 方向一闸 a：基点在集成血统上（正常主干基点形态）⇒ 照走方向一 ──
    // 主干基点天然满足；长驻分支基点（如 docs 血统）必不满足 —— 它只在自身分支上可达。
    const gateA = await gitSucceeds(
      input.cwd,
      ['merge-base', '--is-ancestor', input.baseCommit, integrationHead],
      input.maxBuffer,
    );
    // ── 方向一闸 b：基点带本系统 WIP 快照血统（m12 续跑形态；R2 起含快照合并提交
    //   基点——沿第一父链上溯找快照双特征提交，封顶 64 步）⇒ 照走方向一 ──
    // 按上方判别函数判定；解析失败保守判非。a 已满足时不必再验 b（放行依据取更强证据
    // integration_lineage）。
    const gateB = gateA ? false : await isWipSnapshotLineageBase(
      input.cwd,
      input.baseCommit,
      input.maxBuffer,
    );
    // ── 三选一放行（a / b / 既有锚点闸）：a、b 都不满足 ⇒ 直接跳过方向一 ──
    // 维持保守方向二（有效基点 = 登记基点）⇒ 长驻分支自有历史不再被误判成 worker 越界。
    // 既有锚点闸（is-ancestor(anchor, candidate) 与 workerOwnsCommitsOnTop）在 a/b 之上
    // **继续保留**，不回退 m12 语义 —— 它在 a/b 放行之后照旧裁决 candidate 是否可用。
    if (gateA || gateB) {
      directionOneGate = gateA ? 'integration_lineage' : 'wip_snapshot';
      const candidate = (await git(
        input.cwd,
        ['merge-base', integrationHead, input.headCommit],
        input.maxBuffer,
      )).trim();
      // 共同祖先 == 登记基点 ⇒ 与基点相对差异同解，不重复判。
      if (candidate.length > 0 && candidate !== input.baseCommit) {
        // 锚点解析：登记基点不在集成分支祖先链上（快照/WIP 提交）时，沿第一父链上溯到
        //   快照链的 master 侧父；登记基点在链上时就是登记基点本身。无公共祖先（两棵
        //   不相交的提交树）/ 解析失败 ⇒ null ⇒ 闸不放行，维持保守方向二（现状不变）。
        try {
          const anchor = (await git(
            input.cwd,
            ['merge-base', integrationHead, input.baseCommit],
            input.maxBuffer,
          )).trim();
          anchorCommit = anchor.length > 0 ? anchor : null;
        } catch {
          anchorCommit = null;
        }
        // 方向一闸（快照基点链上溯放宽）：共同祖先必须是**锚点**的后代。登记基点在
        //   集成分支祖先链上 ⇒ 锚点 == 登记基点，与旧闸逐字等价；登记基点是快照提交
        //   ⇒ 锚点是快照链的 master 侧父，快照基点 + 合法并 master 的形态不再一律落
        //   保守方向二（否则 merge 带入的集成分支历史增量会被误判成 worker 越界）。
        //   R2 复核（task_1797917754811_20）：m12 的「anchor 严格先于 candidate」收紧
        //   **整体回退** —— m12 形态④（登记基点是快照合并提交 M1，锚点 == 候选 == 集成
        //   分支头）里，收紧让④不再走方向一，M1 并 master 带入的集成增量重新混进
        //   violations（假阳回归，半成品实跑钉死）。④ 的放行安全由闸 b 的快照血统判别
        //   兜住：M1 第一父链上有 Stratix 代提交的快照 ⇒ docs 血统形态依旧过不了闸 b
        //   ⇒ 该形态在 b41f8bf9 半成品上已实证隔离。「门禁以合并提交为 HEAD 复审」的
        //   形态由 workerOwnsCommitsOnTop（candidate !== headCommit ⇒ 差量看不见 worker
        //   已提交改动 ⇒ 不动判罚）与 ② 工作树腿共同兜底，不靠牺牲④。
        //   R2 缺口修补（task_1797935001864_5 · 冤案 task_1797924912724_7 docs/AGENT-COMPAT.md）：
        //   旧判据仍漏一种**落后形态** —— 登记基点是普通提交（其第一父才是快照链，闸 b 上溯
        //   命中放行），而集成分支其后又独立推进 ⇒ 共同祖先 candidate 是登记基点的**严格
        //   祖先**（不是后代）：旧闸 `is-ancestor(anchor, candidate)` 里 anchor == candidate
        //   平凡为真 ⇒ 方向一误放行 ⇒ `diff candidate --` 把登记基点之后混入交付分支的
        //   父线/集成分支自带改动（如 docs/AGENT-COMPAT.md）整批判成 worker 越界（假阳）。
        //   落后形态的判别特征：candidate 没跟上集成分支头 —— 共同祖先只有在集成分支头
        //   **本身**（candidate == integrationHead）才保证集成分支在基点之后的全部增量
        //   都已被交付分支吸收、diff 里不含第三方改动；candidate 落后（≠ 集成头）⇒
        //   diff candidate..worktree 必然混入集成分支未吸收增量 ⇒ 闸关，保守落方向二
        //   （有效基点留在登记基点，与既有方向二语义逐字一致）。
        //   等价性与零回归：candidate == integrationHead ⇔ `is-ancestor(candidate,
        //   integrationHead)`（candidate 由 merge-base 解析，必是集成头的祖先），即裁决
        //   `is-ancestor(baseCommit, candidate)` 想拦的「candidate 落后于基点血统」形态；
        //   m12 ①④ 两处 `wip_snapshot` 留痕钉在该判据下逐字不变（① 的 candidate 是
        //   集成头、④ 的 candidate 是快照合并提交吸收的集成头，两者都 == integrationHead）。
        const anchorQualifies = anchorCommit !== null && await gitSucceeds(
            input.cwd,
            ['merge-base', '--is-ancestor', anchorCommit, candidate],
            input.maxBuffer,
          ) && candidate === integrationHead;
        if (anchorQualifies) {
          mergeBase = candidate;
          mergeBasePaths = [...new Set(nulLines(await git(
            input.cwd,
            ['diff', '--name-only', '--no-renames', '-z', candidate, '--'],
            input.maxBuffer,
          )).filter(keepNodeModules))].sort();
          // 方向一：worker 合法把基点前移到共同祖先上（共同祖先是登记基点的后代），
          //   且共同祖先是分支 HEAD 的**真祖先**（worker 在其上有自己的提交）⇒
          //   以共同祖先为有效基点重算差量：只见 worker 自身提交，master 自己的历史增量
          //   不再混进写范围审计（不误伤）。共同祖先 == 分支 HEAD 时该形态不成立
          //   （相对它算差量看不见 worker 已提交的改动）⇒ 有效基点留在登记基点。
          const workerOwnsCommitsOnTop = candidate !== input.headCommit
            && await gitSucceeds(
              input.cwd,
              ['merge-base', '--is-ancestor', candidate, input.headCommit],
              input.maxBuffer,
            );
          if (workerOwnsCommitsOnTop) {
            effectiveBase = candidate;
            effectivePaths = [...new Set([...mergeBasePaths, ...input.untrackedPaths])].sort();
          }
        }
        // 方向二（共同祖先不比锚点更新：无祖先关系 / 锚点解析不到）：维持现闸 —— 跳过 ③，
        //   有效基点仍是登记基点（保守：判不了 ≠ 判没了）。
      }
    }
  }

  const driftedPaths = [...new Set([...hiddenPaths, ...mergeBasePaths])].sort();
  // ── 继承内容豁免（@since task_1798247770109_6 · 冤案 task_1798245784271_1）──────────
  // 三眼差量**并集**里混进来的「继承自登记基点」的路径（基座分支领先 master 时，基座分支
  // 里上一轮已验证的交付路径随 ③ 腿整批进审计）—— 它们的**当前内容与登记基点树内容
  // 逐字节相同**（worker 从未写它）⇒ 不是本单的写面 ⇒ 从送审并集剔除。
  //
  // 形态前提（零放宽的关键闸）：**登记基点是集成分支头的真后代**（基座分支领先 master）——
  //   此时「内容与基点相同」意味着交付**带着基座分支自己的内容往前走**（继承上一轮的交付），
  //   不是回退 ⇒ 豁免。
  //   反过来（基座分支**落后**集成分支头 / 无祖先关系）时，同样的「内容与基点相同」意味着
  //   交付**回退**了集成分支的内容（快照交付静默回退案 task_1797381283775_12 的老看门狗）
  //   ⇒ 绝不豁免。方向二（③ 腿跳过）时 mergeBase 为空 ⇒ 同样不豁免（保守）。
  // 判据（四条全中才算继承，见上面的两张底表注释）：
  //   ⓪ 登记基点是共同祖先的**真后代**（`merge-base --is-ancestor <共同祖先> <登记基点>`；
  //      方向一闸下共同祖先恒等于集成分支头 ⇒ 即「基座分支领先集成分支」）；
  //   ① 不在「工作树相对登记基点的内容差」里 ⇒ 内容与基点逐字节相同；
  //   ② 不在「工作树相对分支 HEAD 的落差」里 ⇒ 内容与 HEAD 也相同（② 腿的回退信号不豁免）；
  //   ③ 不是未跟踪文件（未跟踪永远算本单改动）。
  // 留痕：inheritedPaths 挂 baselineDrift 键下（确有剔除才写，形状不变纪律）。
  const baseAheadOfMergeBase = mergeBase !== null
    && mergeBase !== input.baseCommit
    && await gitSucceeds(
      input.cwd,
      ['merge-base', '--is-ancestor', mergeBase, input.baseCommit],
      input.maxBuffer,
    );
  const unionPaths = [...new Set([...effectivePaths, ...hiddenPaths, ...mergeBasePaths])].sort();
  const inheritedPaths = baseAheadOfMergeBase
    ? unionPaths.filter((candidate) =>
      !baseContentDiff.has(candidate)
      && !pendingSet.has(candidate)
      && !untrackedSet.has(candidate))
    : [];
  return {
    drift: {
      baseCommit: input.baseCommit,
      headCommit: input.headCommit,
      integrationHead,
      mergeBase,
      anchorCommit,
      directionOneGate,
      effectiveBase,
      hiddenPaths,
      mergeBasePaths,
      rolledBackPaths: auditTaskWriteScope(driftedPaths, input.contract).violations,
      ...(inheritedPaths.length > 0 ? { inheritedPaths } : {}),
    },
    effectivePaths,
    inheritedPaths,
  };
}

// ── 通道工具产物目录排除（.git-shadow 误伤案 · mission_1797264638403_134 R1）──────────
//
// 枚举机理（task_1797258412245_52 取证 + 本地 git 实测复验）：`git ls-files --others` 对
// **普通目录逐文件枚举**，对**内嵌 `.git` 的目录折叠成单条「名/」带尾斜杠条目**——
// git 不进入嵌入式仓库内部枚举其文件。通道工具产物（如 dsh 通道快照机制留下的
// `.git-shadow/`，内嵌一个真 `.git`）恰好落进这个折叠形状，被写范围审计判成「可疑提交」，
// 干净交付被冤死。识别特征是「目录内嵌 .git」，**不认任何具体目录名**。

const TOOL_ARTIFACT_DIR_ENTRY = /\/$/;

/** 目录内嵌 `.git`（`.git` 目录本身，不是同名普通文件）⇒ 判工具产物目录。 */
async function directoryEmbedsGit(dirAbsPath: string): Promise<boolean> {
  try {
    return (await fs.lstat(path.join(dirAbsPath, '.git'))).isDirectory();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

/**
 * 从「未跟踪文件枚举」里剔除通道工具产物目录（内嵌 `.git` 的目录折叠条目）。
 *
 * 只认**两个特征同时成立**的条目：
 *   ① 尾斜杠「名/」—— git 对内嵌 `.git` 目录的折叠枚举形状（普通目录不会折叠出这种条目）；
 *   ② 目录内真嵌一个 `.git` 目录 —— 工具产物目录的本质特征（嵌普通仓库而非业务文件）。
 * 任一不成立（含同名模式但目录里没有 `.git` 的业务目录）一律**原样保留**，不放松越界判定：
 * 业务文件越界照旧必须被抓，既有 failureCode 语义全保留。
 *
 * 返回 `excluded`：确有排除时给出被排除条目（审计留痕）；无排除时为空数组。
 */
async function excludeToolArtifactDirectories(
  untrackedFiles: readonly string[],
  cwd: string,
): Promise<{ readonly files: readonly string[]; readonly excluded: readonly string[] }> {
  const excluded: string[] = [];
  const kept: string[] = [];
  for (const entry of untrackedFiles) {
    if (TOOL_ARTIFACT_DIR_ENTRY.test(entry) && await directoryEmbedsGit(path.join(cwd, entry))) {
      excluded.push(entry);
      continue;
    }
    kept.push(entry);
  }
  return { files: kept, excluded };
}

function boundedOutput(text: string, limit: number): { text: string; truncated: boolean } {
  if (text.length <= limit) return { text, truncated: false };
  return {
    text: `${text.slice(0, limit)}\n[输出过长已截断；完整命令退出状态与时长仍如实记录]`,
    truncated: true,
  };
}

// ── 失败归因摘要（结构化 · 从完整输出提取）──────────────────────────────────────────
// 动机：门禁失败时 stdout/stderr 各被截到 ~64KB，jest 的 FAIL 行、失败用例名与
// Tests/Test Suites 汇总行全被吃掉，父会话无法归因（偶发红更是无据可查）。
// 这里的提取**只读完整输出**，与原样 stdout/stderr 字段的截断互不影响。

const FAILURE_SUMMARY_MAX_ITEMS = 50;
const FAILURE_SUMMARY_MAX_TAIL_LINES = 40;
const FAILURE_SUMMARY_MAX_LINE_CHARS = 400;

// jest 的彩色输出带 ANSI 转义；正则字面量里写控制字符会被 no-control-regex 拒 ⇒ 用构造式。
const ANSI_COLOR = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, 'g');
const JEST_FAIL_LINE = /^\s*FAIL\s+(.+?)\s*$/;
const JEST_SUMMARY_LINE = /^(Tests|Test Suites|Snapshots|Time):/;
const JEST_FAILURE_BULLET = /^●\s+(.+)$/;
const JEST_BULLET_NOISE = /^(Console|Test suite failed to run|Cannot log after tests are done)\b/;

function stripAnsiCodes(text: string): string {
  return text.replace(ANSI_COLOR, '');
}

function clampLine(line: string): string {
  return line.length > FAILURE_SUMMARY_MAX_LINE_CHARS
    ? `${line.slice(0, FAILURE_SUMMARY_MAX_LINE_CHARS)}…`
    : line;
}

function tailLines(lines: readonly string[], limit: number): string[] {
  const picked: string[] = [];
  for (let index = lines.length - 1; index >= 0 && picked.length < limit; index -= 1) {
    const trimmed = lines[index]!.trim();
    if (trimmed.length > 0) picked.push(clampLine(trimmed));
  }
  return picked.reverse();
}

/**
 * 从完整输出里提取结构化失败归因。jest 形态给全套件 / 用例 / 汇总；
 * 非 jest 输出退化成尾部若干行（stderr 尾部与输出末尾），仍有归因可读。
 *
 * 单趟扫描：所有集合都有上限（套件 / 用例 / 汇总各 ≤ 50 条、尾部 ≤ 40 行），
 * 输出再大也不会把摘要撑成无界对象。
 */
export function extractFailureSummary(stdout: string, stderr: string): TaskDeliveryFailureSummary {
  const cleanStdout = stripAnsiCodes(stdout);
  const cleanStderr = stripAnsiCodes(stderr);
  const stdoutLines = cleanStdout.split('\n');
  const stderrLines = cleanStderr.split('\n');
  const lines = [...stdoutLines, ...stderrLines];

  const failedSuites: string[] = [];
  const seenSuites = new Set<string>();
  const summaryLines: string[] = [];
  const testCandidates: string[] = [];

  for (const line of lines) {
    const trimmed = line.trim();
    const failMatch = JEST_FAIL_LINE.exec(line);
    const suite = failMatch?.[1]?.replace(/\s*\(\d+(?:\.\d+)?\s*s\)\s*$/, '').trim();
    if (suite && suite.length > 0 && !seenSuites.has(suite) && failedSuites.length < FAILURE_SUMMARY_MAX_ITEMS) {
      seenSuites.add(suite);
      failedSuites.push(suite);
    }
    if (summaryLines.length < FAILURE_SUMMARY_MAX_ITEMS && JEST_SUMMARY_LINE.test(trimmed)) {
      summaryLines.push(trimmed);
    }
    if (testCandidates.length < FAILURE_SUMMARY_MAX_ITEMS) {
      if (trimmed.includes('✕')) testCandidates.push(clampLine(trimmed));
      else {
        const bullet = JEST_FAILURE_BULLET.exec(trimmed);
        const name = bullet?.[1]?.trim();
        if (name && !JEST_BULLET_NOISE.test(name)) testCandidates.push(clampLine(`● ${name}`));
      }
    }
  }

  const jestLike = failedSuites.length > 0
    || summaryLines.some((line) => line.startsWith('Tests:') || line.startsWith('Test Suites:'));

  return {
    format: jestLike ? 'jest' : 'generic',
    failedSuites,
    // 非 jest 输出里的 `●` / `✕` 只是巧合，不冒充失败用例清单。
    failedTests: jestLike ? testCandidates : [],
    summaryLines,
    tailLines: tailLines(lines, FAILURE_SUMMARY_MAX_TAIL_LINES),
    stderrTailLines: tailLines(stderrLines, FAILURE_SUMMARY_MAX_TAIL_LINES),
  };
}

/**
 * 契约验收命令环境里的任务 id 变量名（m18 SPEC · task_1797895777786_15）。
 *
 * 实证缺口（真机 2026-12-22，task_1797894311128_5）：两份交付文件都已落 WIP 提交，
 * 但验收命令 `test -f reports/weak-model/$STRATIX_TASK_ID.md && …` 判 exit=1 ——
 * 契约验收命令的执行环境里没有 `STRATIX_TASK_ID`，`$STRATIX_TASK_ID` 展开成空串，
 * 命令实际变成 `test -f reports/weak-model/.md` ⇒ 健康交付被判 verification_failed。
 * 本变量让 SPEC 作者可以在验收命令里引用任务域落点（例：`reports/weak-model/$STRATIX_TASK_ID.md`）。
 */
export const CONTRACT_COMMAND_TASK_ID_ENV_VAR = 'STRATIX_TASK_ID';

/**
 * 给契约验收命令的执行 env 叠加 `STRATIX_TASK_ID`（合同命令循环与 type-coupling
 * 聚合扫两处调用点共用这一个 helper —— 不许各抄一份，两腿 env 必须一致）。
 *
 * 叠加口径：**只加这一个键**，`resolveTaskExecutionEnv` 的既有键（PATH/HOME/LANG/
 * TMPDIR 与宿主继承面、屏蔽词表、STRATIX_DATA_DIR 等登记注入）逐字不动。
 *
 * 空 / 缺 taskId ⇒ **抛错**，不静默跳过注入。why 不选「跳过注入」：
 * 那正是本次要修的事故形态 —— 变量缺席 ⇒ SPEC 里 `$STRATIX_TASK_ID` 展开空串 ⇒
 * 假红且难验尸。`input.taskId` 在 `NodeTaskDeliveryReviewInput` 里是必填字段，
 * 走到这里还缺 id 只可能是调用侧编程错误 ⇒ 宁可门禁当场报错，也不注入空任务 id。
 */
export function withContractCommandEnv(
  env: ReturnType<typeof resolveTaskExecutionEnv>,
  taskId: string | undefined,
): Record<string, string> {
  const id = taskId?.trim() ?? '';
  if (id.length === 0) {
    throw new Error(
      `withContractCommandEnv：taskId 缺失 ⇒ 拒绝构造契约验收命令 env`
        + `（不静默注入空 ${CONTRACT_COMMAND_TASK_ID_ENV_VAR}，避免验收命令展开成空任务域路径）`,
    );
  }
  return { ...env, [CONTRACT_COMMAND_TASK_ID_ENV_VAR]: id };
}

// ── 验收环境自持（单 A · @since task_1798239073346_14 · mission_1798238390079_5）────────
//
// 口径（一句）：**门禁跑命令 ⇒ 环境必须齐备；环境不齐 ⇒ 先补齐再跑，补不齐 ⇒ 落「判不了」
// 分类码，绝不落 verification_failed 误杀健康交付。**
//
// why 需要这一段（真机证据 · docs/designs/known-red-baseline.md §2.2 / §3 的 S3、S4）：
//   `src/{world,hud,electron,spike}` 已物理出树（主仓不再跟踪）⇒ **任何任务 worktree 都没有
//   这几棵树**；dev 回退物化（scripts/sync-dev-fallback.mjs）只挂在 npm pre-hook 上
//   ⇒ **裸 `npx jest` 不触发物化** ⇒ 现场缺 World 面 ⇒ 编译/测试必红
//   （TS2307「Cannot find module '../../world/objects/code-fx-layer」/ vite「Could not resolve
//   ./src/world/appearance/fx-asset-path」）⇒ 健康交付被门禁判成 verification_failed。
//   门禁管线（delivery-gate-service）**自带** world 路径注入，G2 交付审计面**没有** ——
//   靠的是 service 进程 env（systemd drop-in 钉的 STRATIX_WORLD_PATH）；非 systemd 启动就失守。
//
// 三步（顺序即成本序，齐备的现场零写入）：
//   ① **world 路径**：复用 `./world-path.ts` 的 `resolveWorldPath` —— **与门禁管线同一把尺**
//      （订阅契约 @since task_1798448643902_1：读 world 发布的 manifest，不读 env、不探邻居目录；
//      判据 = `src/hud` 标记层）。
//      命中 ⇒ 注入契约传递键 `STRATIX_WORLD_PATH` 进命令 env（服务 → 脚本，脚本收不了 argv）；
//      无 manifest ⇒ 不注入（「world 不可达」档）。
//   ② **dev 回退物化**：跑 `node scripts/sync-dev-fallback.mjs`（npm pre-hook 用的同一个脚本）
//      —— **只在标记目录缺失时**跑（齐备的现场不写一个字节）；物化面 = world 仓的 World 面；
//   ③ **就位判定**：物化后标记目录仍缺 ⇒ 环境补不齐 ⇒ 落「判不了」分类码
//      （`verification_environment_unavailable`，与 `base_stale_unavailable` 同级语义）。

/** dev 回退物化的仓内脚本（与 npm pre-hook 用的是同一个脚本）。 */
const DEV_FALLBACK_SCRIPT_RELATIVE = path.join('scripts', 'sync-dev-fallback.mjs');

/**
 * World 面的**就位标记**（仓内相对目录）：主仓自己的源码 import `../../world/…`（50 处）
 * 与 `../../hud/…`（86 处）⇒ 这两棵缺一 ⇒ 编译与测试必红（TS2307 / vite Could not resolve）。
 * why 判 `src/hud` 而不是 `src/world`：dev 回退物化面（scripts/sync-dev-fallback.mjs 的
 * WORLD_DIRS）两棵都出，且 `src/hud` 正是 world 仓的**标记层**（`./world-path.ts` 同一把尺）。
 */
const DEV_FALLBACK_MARKER_DIRS: readonly string[] = ['src/world', 'src/hud'];

/** dev 回退物化的超时（120s —— 与基线漂移复核的并基线超时同量级）。 */
const DEV_FALLBACK_TIMEOUT_MS = 120_000;

/** World 面是否已就位（两棵标记目录都在）。 */
function hasDevFallbackMarkers(cwd: string): boolean {
  return DEV_FALLBACK_MARKER_DIRS.every((relative) => existsSync(path.join(cwd, relative)));
}

/**
 * manifest 开发期槽的基目录候选（订阅契约 @since task_1798448643902_1）：任务工作区 + **检出根**。
 *
 * why 要检出根：任务工作区与检出根是兄弟目录（`task-workspaces/<id>/worktree` vs `<检出根>`），
 * 本机开发手工放的 manifest（`<检出根>/.stratix/world-manifest.json`）在检出根那侧 ⇒ 只探工作区探不到。
 * 门禁管线（delivery-gate-service）同口径探两处（`repoRoots: [任务工作区, 检出根]`）—— 这里取同一把尺。
 * 检出根从 git 公共目录反推（worktree 的 `.git` 是文件 ⇒ `--git-common-dir` 指回主仓 `.git`）。
 */
async function resolveRepoRootCandidates(cwd: string): Promise<string[]> {
  const candidates: string[] = [cwd];
  try {
    const common = (await git(cwd, ['rev-parse', '--git-common-dir'], 10_000)).trim();
    if (common.length > 0) {
      const absolute = path.isAbsolute(common) ? common : path.resolve(cwd, common);
      const root = path.dirname(absolute);
      if (root.length > 0 && !candidates.includes(root)) candidates.push(root);
    }
  } catch {
    // 探不出检出根 ⇒ 只探工作区（判不了不猜）。
  }
  return candidates;
}

/** 跑一次 dev 回退物化（`node scripts/sync-dev-fallback.mjs`）：返回人话一行（成功 / 失败）。 */
function runDevFallbackMaterialization(
  cwd: string,
  env: Record<string, string>,
): Promise<{ ok: boolean; detail: string }> {
  return new Promise((resolve) => {
    execFile(
      'node',
      [path.join(cwd, DEV_FALLBACK_SCRIPT_RELATIVE)],
      {
        cwd,
        env,
        timeout: DEV_FALLBACK_TIMEOUT_MS,
        maxBuffer: 16 * 1024 * 1024,
        windowsHide: true,
        encoding: 'utf8',
      },
      (error, stdout, stderr) => {
        if (!error) {
          resolve({ ok: true, detail: 'dev 回退物化已执行' });
          return;
        }
        const code = (error as { code?: unknown }).code;
        const exitCode = typeof code === 'number' ? code : 1;
        const tail = `${stderr ?? ''}${stdout ?? ''}`.trim().split('\n').slice(-3).join(' / ');
        resolve({ ok: false, detail: `dev 回退物化退出码=${exitCode}${tail ? `（${tail}）` : ''}` });
      },
    );
  });
}

/**
 * **验收环境自持**：跑验收命令之前把现场备齐（world 路径 + dev 回退物化）。
 *
 * 返回 status='unavailable' ⇒ **判不了**（落 `verification_environment_unavailable`），
 * 绝不落 `verification_failed` —— 环境缺口不是 worker 的错（红线零放宽：真错仍判红，
 * 判红的是「命令真红」这件事，不是「环境没备齐」）。
 */
export async function prepareVerificationEnvironment(input: {
  readonly cwd: string;
  readonly hostEnv: Readonly<Record<string, string | undefined>>;
  readonly logger: (line: string) => void;
  /**
   * 显式 world 路径（**优先**，不探测）：工作区生命周期那侧已按同一把尺从 manifest 解析过
   * （`TaskExecutionEnvironment.worldPath`）⇒ 直接采信，不再各读一遍（两把尺必然漂）。
   * 缺省（undefined）⇒ 自己查槽读 manifest（运行时槽由调用方无 dataDir 时跳过 ⇒ 开发期槽：
   * `<工作区|检出根>/.stratix/world-manifest.json`）。无 manifest ⇒ 不注入（「world 不可达」档）。
   */
  readonly explicitWorldPath?: string;
  /** 运行时订阅槽基目录（服务数据目录；契约 §2 ①）；缺省只探开发期槽。 */
  readonly dataDir?: string;
}): Promise<VerificationEnvironmentPreparation> {
  const repoRoots = await resolveRepoRootCandidates(input.cwd);
  const worldPath = resolveWorldPath({
    ...(input.dataDir !== undefined ? { dataDir: input.dataDir } : {}),
    repoRoots,
    logger: input.logger,
    ...(input.explicitWorldPath !== undefined ? { worldPath: input.explicitWorldPath } : {}),
  });
  const hostEnv: Record<string, string> = {};
  for (const [key, value] of Object.entries(input.hostEnv)) {
    if (value !== undefined) hostEnv[key] = value;
  }
  // 命中 ⇒ 注入 world 路径（契约传递键，服务 → 脚本；没命中就不注入 —— env 与今天逐字一致）。
  const materializationEnv = worldPath
    ? { ...hostEnv, [WORLD_PATH_ENV_VAR]: worldPath }
    : hostEnv;

  if (hasDevFallbackMarkers(input.cwd)) {
    return { status: 'ready', worldPath, materialized: false };
  }
  if (!existsSync(path.join(input.cwd, DEV_FALLBACK_SCRIPT_RELATIVE))) {
    // 这个仓没有 dev 回退物化机制 ⇒ 没有「World 面」这回事 ⇒ 环境按现状判定（不判不了）。
    return { status: 'ready', worldPath, materialized: false };
  }
  const result = await runDevFallbackMaterialization(input.cwd, materializationEnv);
  if (hasDevFallbackMarkers(input.cwd)) {
    input.logger(
      `[task-delivery] 验收环境自持：dev 回退物化已补齐 World 面（world=${worldPath ?? '未命中'}）`,
    );
    return { status: 'ready', worldPath, materialized: true };
  }
  const reason = `验收环境补不齐：${result.detail}；world 路径=${worldPath ?? '未命中'}`;
  input.logger(`[task-delivery] ${reason}`);
  return { status: 'unavailable', worldPath, materialized: false, reason };
}

function runVerificationCommand(
  command: string,
  cwd: string,
  env: ReturnType<typeof resolveTaskExecutionEnv>,
  timeoutMs: number,
  maxBuffer: number,
  maxOutputChars: number,
): Promise<TaskDeliveryVerificationRecordWithKind> {
  const started = Date.now();
  return new Promise((resolve) => {
    exec(command, {
      cwd,
      env,
      timeout: timeoutMs,
      maxBuffer,
      windowsHide: true,
      encoding: 'utf8',
    }, (error: ProcessError | null, stdout, stderr) => {
      const timedOut = error?.killed === true || error?.signal === 'SIGTERM';
      const exitCode = error
        ? typeof error.code === 'number' ? error.code : error.killed || error.signal ? -1 : 127
        : 0;
      const boundedStdout = boundedOutput(stdout, maxOutputChars);
      const boundedStderr = boundedOutput(stderr, maxOutputChars);
      // 失败归因摘要取自**完整**输出（stdout/stderr 的截断不影响它）。
      const failureSummary = exitCode !== 0 || timedOut
        ? extractFailureSummary(stdout, stderr)
        : undefined;
      resolve({
        command,
        cwd,
        exitCode,
        timedOut,
        durationMs: Date.now() - started,
        stdout: boundedStdout.text,
        stderr: boundedStderr.text,
        ...(boundedStdout.truncated ? { stdoutTruncated: true } : {}),
        ...(boundedStderr.truncated ? { stderrTruncated: true } : {}),
        ...(failureSummary ? { failureSummary } : {}),
      });
    });
  });
}

/** 一次复跑的证据（嵌在失败记录旁）：与首跑同形但去掉 kind / locations。 */
function toRerunRecord(record: TaskDeliveryVerificationRecordWithKind): TaskDeliveryVerificationRerun {
  return {
    exitCode: record.exitCode,
    timedOut: record.timedOut,
    durationMs: record.durationMs,
    stdout: record.stdout,
    stderr: record.stderr,
    ...(record.stdoutTruncated ? { stdoutTruncated: true } : {}),
    ...(record.stderrTruncated ? { stderrTruncated: true } : {}),
    ...(record.failureSummary ? { failureSummary: record.failureSummary } : {}),
  };
}

/**
 * 偶发红自动复跑一次：**同环境**（同 cwd / 同 env）复跑，最多一次，绝不无限重试。
 *
 * 只对**合同命令**（含类型耦合扫这种 jest 聚合命令）生效：
 * 内置空白检查（`git diff --check`）是确定性命令，写范围判定压根不是命令 —— 两者都不参与复跑。
 * 复跑结果嵌在首跑记录的 `rerun` 字段里（两次运行证据都留档），**任务判定取第二次**。
 */
async function runContractCommand(
  command: string,
  cwd: string,
  env: ReturnType<typeof resolveTaskExecutionEnv>,
  timeoutMs: number,
  maxBuffer: number,
  maxOutputChars: number,
): Promise<TaskDeliveryVerificationRecordWithKind> {
  const record = await runVerificationCommand(command, cwd, env, timeoutMs, maxBuffer, maxOutputChars);
  if (record.exitCode === 0 && !record.timedOut) return record;
  const rerun = await runVerificationCommand(command, cwd, env, timeoutMs, maxBuffer, maxOutputChars);
  return { ...record, rerun: toRerunRecord(rerun) };
}

/** 判定口径：**取第二次**（有复跑就以复跑为准）。首跑红了、复跑绿 ⇒ 任务照常 completed。 */
function effectiveVerificationOutcome(
  record: TaskDeliveryVerificationRecordWithKind,
): { exitCode: number; timedOut: boolean } {
  if (record.rerun) return { exitCode: record.rerun.exitCode, timedOut: record.rerun.timedOut };
  return { exitCode: record.exitCode, timedOut: record.timedOut };
}

// ── 内置空白检查的检查域（@since task_1797978455168_13 · 误杀案 task_1797974053482_23）──
// continue-from 返修单把 master 并进任务分支后，`base..HEAD` 两点域会把 master 上的
// 存量空白（前序单落在集成分支里的历史改动）误判为本单新增 ⇒ 误杀健康交付。修法：
//   - 分支**含 merge** ⇒ 改用 `merge-base(集成分支头, HEAD)..HEAD` 三点域，只看本单
//     自己的差量（与 task-delivery-base-stale-node「内置空白检查只看本单差量」的既有
//     口径对齐）；集成分支头解析同 base-stale 口径（refs/remotes/origin/master 优先、
//     refs/heads/master 就新者胜、互不为祖先取 origin/master）。
//   - 分支**不含 merge** ⇒ 域与命令字符串逐字不变（既有测试断言的形状不动）。
//   - 探测/解析/merge-base 任一步判不出 ⇒ 维持原两点域（判不了 ≠ 判没了，保守不放宽）；
//     任务自身改动里的空白仍逐条判罚 —— 红线零放宽。
const WHITESPACE_INTEGRATION_REFS: readonly string[] = ['refs/remotes/origin/master', 'refs/heads/master'];

/** 分支是否含合并提交（`rev-list --merges base..HEAD` 非空）。探测失败 ⇒ 视为含
 * （走集成分支解析的救回路径；解析不成仍回原域，不因探测故障放宽或误杀）。 */
async function branchContainsMergeCommit(cwd: string, baseCommit: string, maxBuffer: number): Promise<boolean> {
  try {
    return (await git(cwd, ['rev-list', '--merges', `${baseCommit}..HEAD`], maxBuffer)).trim().length > 0;
  } catch {
    return true;
  }
}

/** 集成分支头（与 task-delivery-base-stale-node.resolveIntegrationHead 同口径）：两条 ref 都探、
 * 就新者胜、互不为祖先取 origin/master；一条都解析不出 ⇒ null（调用方维持原域）。 */
async function resolveWhitespaceIntegrationHead(cwd: string, maxBuffer: number): Promise<string | null> {
  const found: string[] = [];
  for (const ref of WHITESPACE_INTEGRATION_REFS) {
    try {
      const head = (await git(cwd, ['rev-parse', '--verify', '--end-of-options', `${ref}^{commit}`], maxBuffer)).trim();
      if (head.length > 0) found.push(head);
    } catch {
      // 该 ref 不存在 ⇒ 跳过（两条都探，同 base-stale）。
    }
  }
  if (found.length === 0) return null;
  if (found.length === 1) return found[0]!;
  const [first, second] = found as [string, string];
  if (first === second) return first;
  if (await gitSucceeds(cwd, ['merge-base', '--is-ancestor', first, second], maxBuffer)) return second;
  if (await gitSucceeds(cwd, ['merge-base', '--is-ancestor', second, first], maxBuffer)) return first;
  return first;
}

const UNTRACKED_WHITESPACE_SKIP =
  '未跟踪文件：skip（内置检查只覆盖 baseCommit..HEAD 的已提交 diff；未跟踪文件不属于提交，不执行 git add -N）。';

async function runCommittedWhitespaceCheck(
  input: NodeTaskDeliveryReviewInput,
  timeoutMs: number,
  maxBuffer: number,
  maxOutputChars: number,
): Promise<{
  record: TaskDeliveryVerificationRecordWithKind;
  /** 合同登记了豁免才携带；无豁免声明 ⇒ undefined（审计不出键，判定行为逐字不变）。 */
  exemption?: {
    readonly exempted: readonly string[];
    readonly invalidEntries: readonly string[];
  };
}> {
  let command = `git diff --check ${input.baseCommit}..HEAD`;
  if (await branchContainsMergeCommit(input.cwd, input.baseCommit, maxBuffer)) {
    const integrationHead = await resolveWhitespaceIntegrationHead(input.cwd, maxBuffer);
    if (integrationHead !== null) {
      try {
        const mergeBase = (await git(input.cwd, ['merge-base', integrationHead, 'HEAD'], maxBuffer)).trim();
        // 完整 OID 形状校验：拼坏值进命令字符串 = 判罚域不可信，不如维持原域。
        if (/^[0-9a-f]{40}$/iu.test(mergeBase)) {
          command = `git diff --check ${mergeBase}..HEAD`;
        }
      } catch {
        // merge-base 算不出 ⇒ 维持原两点域（判不了 ≠ 判没了）。
      }
    }
  }
  const record = await runVerificationCommand(
    command,
    input.cwd,
    resolveTaskExecutionEnv(process.env, input.executionEnvironment),
    timeoutMs,
    maxBuffer,
    maxOutputChars,
  );
  const stdout = boundedOutput(
    `${UNTRACKED_WHITESPACE_SKIP}${record.stdout ? `\n${record.stdout}` : ''}`,
    maxOutputChars,
  );
  const locations = [...new Set(
    [...`${record.stdout}\n${record.stderr}`.matchAll(
      /^(.+:\d+): (?:trailing whitespace|space before tab in indent)\.\r?$/gm,
    )].map((match) => match[1]!),
  )];

  // ── G2 内置空白检查合同级豁免（@since task_1797919170023_24 · 误杀案 task_1797916649390_17）──
  // 真机捕获样例（Windows 环境落库的行尾差异）在已提交内容里带合法尾随空白，内置检查
  // 逐行判罚 ⇒ 整单被误判 verification_failed。合同 `whitespaceExemptPaths` 显式登记的
  // 确定性路径前缀（`文件` 逐字相等 / `目录/` 前缀）命中 ⇒ 该判罚行从判罚集合摘出，
  // 其余路径照旧判罚 —— 红线零放宽。必须读**归一前的原始合同**（input.contract）：
  // normalizeTaskDeliveryContract 是白名单归一，会剥掉未列出的键（delivery-gates.ts）。
  // 非法条目（空串 / 含 `:`，后者与判罚行定位的 `文件:行` 形状冲突）不判定、留痕
  // invalidEntries，按未豁免口径走 —— 不静默吞。
  const declared = input.contract.whitespaceExemptPaths;
  let exemption: {
    readonly exempted: readonly string[];
    readonly invalidEntries: readonly string[];
  } | undefined;
  let punishedLocations = locations;
  let exitCode = record.exitCode;
  if (declared && declared.length > 0) {
    const validEntries: string[] = [];
    const invalidEntries: string[] = [];
    for (const entry of declared) {
      if (typeof entry === 'string' && entry.length > 0 && !entry.includes(':')) {
        // 尾斜杠容忍：`目录/` 与 `目录` 同义（判罚行 path 是 repo-relative、不带尾斜杠）。
        validEntries.push(entry.replace(/\/+$/u, ''));
      } else invalidEntries.push(String(entry));
    }
    const exempted: string[] = [];
    const punished: string[] = [];
    for (const location of locations) {
      const filePath = location.slice(0, location.lastIndexOf(':'));
      if (validEntries.some((entry) => filePath === entry || filePath.startsWith(`${entry}/`))) {
        exempted.push(location);
      } else {
        punished.push(location);
      }
    }
    exemption = { exempted, invalidEntries };
    punishedLocations = punished;
    // 判罚集合被豁免摘空 ⇒ 这条内置检查的失败正是登记过的误杀形态，判罚撤掉
    // （exitCode 改 0，stdout/stderr 原文不动 —— 两次证据都留档）。超时不在此列：
    // 检查没跑完不算「摘干净」，维持原判定。
    if (punished.length === 0 && record.exitCode !== 0 && !record.timedOut) exitCode = 0;
  }
  return {
    record: {
      ...record,
      exitCode,
      kind: BUILTIN_WHITESPACE_KIND,
      stdout: stdout.text,
      ...(stdout.truncated ? { stdoutTruncated: true } : {}),
      locations: punishedLocations,
    },
    ...(exemption ? { exemption } : {}),
  };
}

async function hasNodeModulesSymlink(cwd: string): Promise<boolean> {
  try {
    return (await fs.lstat(path.join(cwd, 'node_modules'))).isSymbolicLink();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

async function hasRealNodeModulesDirectory(cwd: string): Promise<boolean> {
  try {
    return !(await fs.lstat(path.join(cwd, 'node_modules'))).isSymbolicLink();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

async function atomicWriteJson(filePath: string, value: unknown): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const temporary = `${filePath}.${process.pid}.${Math.random().toString(16).slice(2)}.tmp`;
  await fs.writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  await fs.rename(temporary, filePath);
}

export async function readTaskDeliveryAudit(auditPath: string): Promise<TaskDeliveryAudit | null> {
  try {
    const parsed = JSON.parse(await fs.readFile(auditPath, 'utf8')) as Partial<TaskDeliveryAudit>;
    if (parsed.version !== 1 || !parsed.writeScope || !Array.isArray(parsed.verification)) return null;
    return parsed as TaskDeliveryAudit;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    return null;
  }
}

export function createNodeTaskDeliveryReviewer(options: NodeTaskDeliveryOptions = {}) {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxBuffer = options.maxBuffer ?? DEFAULT_MAX_BUFFER;
  const maxOutputChars = options.maxOutputChars ?? DEFAULT_MAX_OUTPUT_CHARS;
  const fileSizeLimitBytes = options.fileSizeLimitBytes ?? DEFAULT_DELIVERY_FILE_SIZE_LIMIT_BYTES;
  const totalSizeLimitBytes = options.totalSizeLimitBytes ?? DEFAULT_DELIVERY_TOTAL_SIZE_LIMIT_BYTES;
  const logger = options.logger ?? ((line: string): void => console.warn(line));

  return async (
    input: NodeTaskDeliveryReviewInput,
  ): Promise<TaskDeliveryReview & {
    readonly audit: TaskDeliveryAuditWithBaselineDrift & TaskDeliveryAuditWithBaseStale
      & TaskDeliveryAuditWithObservedUntracked & TaskDeliveryAuditWithVerificationRerun;
  }> => {
    const startedAt = new Date().toISOString();
    let contract: TaskDeliveryContract;
    try {
      contract = normalizeTaskDeliveryContract(input.contract);
    } catch (error) {
      contract = { allowedPaths: [], forbiddenPaths: [], verificationCommands: [] };
      const audit: TaskDeliveryAudit = {
        version: 1, taskId: input.taskId, status: 'failed', failureCode: 'delivery_evidence_incomplete',
        baseCommit: input.baseCommit, headCommit: '', changes: [], verificationCommands: [], verification: [],
        writeScope: { status: 'failed', allowedPaths: [], forbiddenPaths: [], violations: [] },
        auditPath: input.auditPath, startedAt, endedAt: new Date().toISOString(), evidenceError: describe(error),
      };
      await atomicWriteJson(input.auditPath, audit);
      return { status: 'failed', failureCode: audit.failureCode, auditPath: input.auditPath, audit };
    }

    const verification: TaskDeliveryVerificationRecordWithKind[] = [];
    // 契约验收命令 env（m18 · task_1797895777786_15）：在 resolveTaskExecutionEnv 之上
    //   叠加 STRATIX_TASK_ID（本次事故缺口）；合同命令循环与 type-coupling 聚合扫共用
    //   这一份，内置空白检查不在此列（它是确定性 git diff，不是契约验收命令）。
    // ── 验收环境自持（单 A · @since task_1798239073346_14）─────────────────────────────
    //   跑验收命令**之前**把现场备齐：world 路径（与门禁管线同一把尺）+ dev 回退物化。
    //   补不齐 ⇒ 不判 verification_failed（误杀健康交付），改落「判不了」分类码。
    const hostEnv = options.hostEnv ?? process.env;
    const environment = await prepareVerificationEnvironment({
      cwd: input.cwd,
      hostEnv,
      logger,
      // 运行时槽基目录（契约 §2 ①）：生命周期装配时递进来的 dataDir。
      ...(options.dataDir !== undefined ? { dataDir: options.dataDir } : {}),
      // 工作区生命周期那侧已按同一把尺解析过 ⇒ 采信它（不各探一遍）。
      ...(input.executionEnvironment?.worldPath !== undefined
        ? { explicitWorldPath: input.executionEnvironment.worldPath }
        : {}),
    });
    const executionEnv = withContractCommandEnv(
      environment.worldPath
        ? {
          ...resolveTaskExecutionEnv(hostEnv, input.executionEnvironment),
          // world 路径命中 ⇒ 注入（键名与合同内联口径一致；没命中就不注入 ⇒ env 与今天逐字一致）。
          [WORLD_PATH_ENV_VAR]: environment.worldPath,
        }
        : resolveTaskExecutionEnv(hostEnv, input.executionEnvironment),
      input.taskId,
    );
    // ── 验收竞态守卫（@since task_1798364379952_39 · 事故 task_1798359827164_21）────────
    //   验收窗口 = 合同命令执行**前后**各取一次 HEAD。窗口内 HEAD 挪了（收尾提交落定 /
    //   worker 自行提交）⇒ 首跑结论判的是**旧现场** ⇒ 本次验收结果作废
    //   ⇒ 按最终提交态**重跑一次**再裁决（重跑仍按合同判，判定口径一字不动）。
    //   取不到 HEAD（空串）⇒ 判不了窗口边界 ⇒ 不重跑（判不了 ≠ 用重跑掩盖）。
    const headBeforeVerification = await readHeadCommit(input.cwd, maxBuffer);
    for (const command of contract.verificationCommands) {
      // 合同命令失败 ⇒ 同环境自动复跑一次（偶发红留证；判定取第二次）。
      verification.push(await runContractCommand(
        command,
        input.cwd,
        executionEnv,
        timeoutMs,
        maxBuffer,
        maxOutputChars,
      ));
    }
    const headAfterVerification = await readHeadCommit(input.cwd, maxBuffer);
    let verificationRerun: TaskDeliveryAuditWithVerificationRerun['verificationRerun'];
    if (
      contract.verificationCommands.length > 0
      && headBeforeVerification.length > 0
      && headAfterVerification.length > 0
      && headBeforeVerification !== headAfterVerification
    ) {
      // 首跑结论作废 ⇒ 按最终提交态重跑一次（同一现场、同一 env；判定取重跑结果）。
      const rerunRecords: TaskDeliveryVerificationRecordWithKind[] = [];
      for (const command of contract.verificationCommands) {
        rerunRecords.push(await runContractCommand(
          command,
          input.cwd,
          executionEnv,
          timeoutMs,
          maxBuffer,
          maxOutputChars,
        ));
      }
      // 用重跑结果替换首跑结果（位置不变：合同命令在前，内置检查在后）。
      verification.splice(0, contract.verificationCommands.length, ...rerunRecords);
      verificationRerun = {
        reason: VERIFICATION_RERUN_HEAD_MOVED_REASON,
        headBefore: headBeforeVerification,
        headAfter: headAfterVerification,
      };
      logger(
        `[task-delivery] 验收窗口内 HEAD 移动（${input.taskId}）：`
          + `${headBeforeVerification.slice(0, 8)} → ${headAfterVerification.slice(0, 8)}`
          + ` ⇒ 首跑结论作废，按最终提交态重跑一次`,
      );
    }

    const baseCommit = input.baseCommit;
    let headCommit = '';
    let changes: string[] = [];
    let untrackedFiles: readonly string[] = [];
    let evidenceError: string | undefined;
    let nodeModulesRealDirectory = false;
    let toolArtifactExclusions: readonly string[] = [];
    let scratchExclusions: readonly string[] = [];
    let presetPathExclusions: readonly string[] = [];
    let sideEffectExclusions: readonly string[] = [];
    // 豁免剔除前原始清单（@since task_1798358468023_17）：确有豁免命中才赋值（与
    //   sideEffectExclusions 同拍），内容级判空（task-service deliveryZeroChange）吃它。
    let preExemptionChanges: readonly string[] | undefined;
    let nodeModulesSymlink = false;
    try {
      const ignoredAllowedPathspecs = contract.allowedPaths.map((allowed) => `:(top,literal)${allowed}`);
      const [tracked, untracked, ignoredAllowedUntracked, head, symlink, realNodeModulesDirectory] = await Promise.all([
        git(input.cwd, ['diff', '--name-only', '--no-renames', '-z', input.baseCommit, '--'], maxBuffer),
        git(input.cwd, ['ls-files', '--others', '--exclude-standard', '-z'], maxBuffer),
        git(input.cwd, [
          'ls-files', '--others', '--ignored', '--exclude-standard', '-z', '--', ...ignoredAllowedPathspecs,
        ], maxBuffer),
        git(input.cwd, ['rev-parse', 'HEAD'], maxBuffer),
        hasNodeModulesSymlink(input.cwd),
        hasRealNodeModulesDirectory(input.cwd),
      ]);
      headCommit = head.trim();
      nodeModulesRealDirectory = realNodeModulesDirectory;
      nodeModulesSymlink = symlink;
      // ignored ≠ 无实现：只补扫合同明确允许的路径，既不漏 allowed+ignored 的货，
      // 也不把 node_modules、构建缓存等全仓 ignored 产物卷进交付判定。
      const untrackedCandidates = [...new Set([
        ...nulLines(untracked),
        ...nulLines(ignoredAllowedUntracked),
      ])].sort().filter((file) => file !== 'node_modules' || !nodeModulesSymlink);
      // 脚手架临时目录（@since task_1797609965342_7）在枚举点即剔除：不进 changes、
      // 不进体积守卫、不为它找耦合扫套件（与工具产物目录排除同一落点）；剔除留痕。
      scratchExclusions = untrackedCandidates.filter((file) => isScratchPath(file));
      // 通道工具产物目录排除（.git-shadow 误伤案 · R1）落在枚举点本体：
      // git 对内嵌 .git 的目录折叠成单条「名/」条目，工具产物目录恰好落进这个形状；
      // 只有「折叠条目 + 目录内真嵌 .git」两特征同时成立才排除，业务文件越界判定不受影响。
      const untrackedScan = await excludeToolArtifactDirectories(untrackedCandidates, input.cwd);
      toolArtifactExclusions = untrackedScan.excluded;
      untrackedFiles = untrackedScan.files;
      changes = [...new Set([...nulLines(tracked), ...untrackedFiles])].sort();
      // 预置目录排除（@since task_1798177939438_15）落在枚举点本体：tracked 修改腿与
      // untracked 新增腿合并成 changes 后统一剔除——预置目录（如 `.kling-home` 凭据）
      // 是父会话预复制的运行时依赖，任务期间被写动属预期，但它永不属交付物。
      // 未登记 presetPaths ⇒ excludePresetPaths 原样返回 ⇒ 全链路行为逐字不变（零回归腿）。
      // 合同读原始 `input.contract`（不读归一产物）：与 1226 行 whitespaceExemptPaths 同口径。
      const presetScan = excludePresetPaths(changes, input.contract.presetPaths);
      if (presetScan.excluded.length > 0) {
        changes = [...presetScan.files];
        presetPathExclusions = presetScan.excluded;
        logger(
          `[task-delivery] 预置目录在任务期间被写动——WIP 快照卷入证据，已从交付剔除`
          + `（${input.taskId}）：${presetPathExclusions.join('、')}`,
        );
      }
      // 已知副产物豁免排除（@since task_1798322048567_1）落在枚举点本体：合同登记了
      // sideEffectExemptPaths（如 pretypecheck→sync:dev-fallback 自动改写的
      // dev-fallback-manifest.json）⇒ 命中条目从交付 changes 剔除 —— 收尾恢复面已把
      // 它恢复基点（零动作 ⇒ 零命中），但 G2 自己跑验收命令会再次改写、恢复与枚举之间
      // 也有窗口 ⇒ 枚举点兜底排除同一批条目，diff 清单不卷副产物。未登记 ⇒ 纯判定件
      // 原样返回 ⇒ 全链路行为逐字不变（零回归腿）。合同读原始 `input.contract`（不读
      // 归一产物）：与上一行 presetPaths 同口径。
      //
      // 两层清单并存（@since task_1798358468023_17 · 事故 task_1798357579116_14）：剔除前
      // 原始清单留痕 `preExemptionChanges`。豁免只作用于消费 `changes` 的写范围审计 /
      // 体积守卫 / 类型耦合扫（这些继续吃剔除后清单，口径逐字不变）；**内容级判空**
      // （completed 零改动门 / 交付复核 / 验尸的 zero_change·hasContent）吃剔除前原始清单
      // —— 豁免的本意是「工具副产物不算交付」，但它不该吞掉唯一实质交付（事故：合同把
      // 唯一战报路径误登记进豁免 ⇒ changes=[] ⇒ 任务 failed/zero_change，而同一次审计的
      // workspace.diff 完整含战报 diff）。
      const sideEffectScan = selectSideEffectExemptPaths(changes, input.contract.sideEffectExemptPaths);
      if (sideEffectScan.hits.length > 0) {
        // 原始清单取副本（不与 changes 共享引用）：剔除后 changes 另起数组，但共享引用会让
        //   将来任何原地变更（push/sort）悄悄改写留痕 —— 副本把这个隐患关掉。
        preExemptionChanges = [...changes];
        changes = [...sideEffectScan.others];
        sideEffectExclusions = sideEffectScan.hits;
        logger(
          `[task-delivery] 已知副产物命中豁免登记——从交付 diff 剔除（${input.taskId}）：`
            + `${sideEffectExclusions.join('、')}`,
        );
      }
      if (!baseCommit || !headCommit) throw new Error('base/head commit 缺失');
    } catch (error) {
      evidenceError = `无法采集 base/head/changes：${describe(error)}`;
    }

    // G2 内置空白检查（@since task_1797919170023_24）：合同登记豁免 ⇒ 判罚行摘出留痕；
    // 无豁免声明 / 声明了但既无命中也无非法条目 ⇒ 不写留痕键，判定行为逐字不变。
    const whitespaceCheckResult = await runCommittedWhitespaceCheck(input, timeoutMs, maxBuffer, maxOutputChars);
    verification.push(whitespaceCheckResult.record);
    let whitespaceCheck: TaskDeliveryAuditWithWhitespaceCheck['whitespaceCheck'];
    if (
      whitespaceCheckResult.exemption
      && (whitespaceCheckResult.exemption.exempted.length > 0
        || whitespaceCheckResult.exemption.invalidEntries.length > 0)
    ) {
      whitespaceCheck = whitespaceCheckResult.exemption;
    }

    // 附加可写仓差量（@since task_1797950282510_19）：登记条目带基线才扫（缺省 = 工作区
    //   合同没点名附加仓 ⇒ 不扫、审计不写键，形状逐字不变）。no-throw：扫描抛错按
    //   「该批判不了」留痕，门禁照常出结论。
    let extraRwDeltas: readonly { readonly delta: ExtraRepoDeltaResult; readonly headCommitTo: string | null }[] | undefined;
    if (input.extraRwBaselines !== undefined && input.extraRwBaselines.length > 0) {
      try {
        extraRwDeltas = await diffExtraRwRepos(input.extraRwBaselines, maxBuffer);
      } catch (error) {
        extraRwDeltas = input.extraRwBaselines.map((baseline) => ({
          delta: {
            repo: baseline.repo,
            committedPaths: [],
            dirtyPaths: [],
            known: false,
            attributable: false,
            detail: `附加仓扫描抛错：${describe(error)}`,
          },
          headCommitTo: null,
        }));
      }
    }

    // ── 落基线检测（快照交付基线漂移 · 事故 task_1797381283775_12 / task_1797381363436_13）──
    // 基点相对差异（changes）看不见「工作树停在过期基线、分支 HEAD 已挪到集成分支新提交」
    // 这一批落差：过期基线与工作树内容一致 ⇒ 合同外路径在基点两侧都不出现 ⇒ 全绿放行。
    // 这里补上第二只眼睛（工作树相对分支 HEAD）与第三只眼睛（交付树相对共同祖先），
    // 并把**三份差异的并集**送进写范围审计：并集里落合同外的路径一律判越界。
    // 判不了 ≠ 判没了：探测失败按「无漂移证据」继续，既有判定逐字不变（只记日志）。
    //
    // 差量口径（两向语义 · 事故 task_1797507513286_35）：写范围审计吃的**基点相对差量**
    // 用的是「有效基点」——共同祖先是登记基点的后代（worker 合法前移基点）时，有效基点
    // 是共同祖先，差量只见 worker 自身提交（master 自己的历史增量不再混进来 ⇒ 不误伤）；
    // 否则有效基点仍是登记基点（保守，维持现闸）。
    let baselineDrift: SnapshotBaselineDrift | undefined;
    let writeScopePaths = changes;
    // 脚手架临时目录的**已跟踪腿**（@since task_1797609965342_7）：目录已被 .gitignore 忽略，
    // 正常不会出现在任何差量里；但 git 的「已跟踪文件不看 ignore 规则」意味着历史提交里
    // 真带过该目录内容的树（旧仓快照、误入册后修 ignore）会把 `.stratix-scratch/…` 差量
    // 送进基线漂移三眼差量 ⇒ 越界误伤。基点差量与漂移差量并集统一剔除，留痕见 scratchExclusions。
    if (!evidenceError && headCommit.length > 0) {
      try {
        const probe = await detectSnapshotBaselineDrift({
          cwd: input.cwd,
          baseCommit,
          headCommit,
          contract,
          baseRelativePaths: changes,
          untrackedPaths: untrackedFiles,
          maxBuffer,
          nodeModulesSymlink,
        });
        writeScopePaths = [
          ...new Set([...probe.effectivePaths, ...probe.drift.hiddenPaths, ...probe.drift.mergeBasePaths]),
        ].sort();
        // ── 继承内容豁免（@since task_1798247770109_6 · 冤案 task_1798245784271_1）────
        // 冤案形态：基座分支领先 master（基座分支 = master + 上一轮已验证的交付 cherry-pick）
        //   ⇒ 方向一闸（wip_snapshot 血统放行）把有效基点前移到共同祖先（= master）⇒
        //   ③ 腿（mergeBasePaths）把基座分支里「继承自上一轮」的路径整批混进审计 ——
        //   那些路径的**当前内容与登记基点树内容逐字节相同**（worker 从未写它）
        //   ⇒ 不是本单的写面 ⇒ 从送审并集剔除（留痕：baselineDrift.inheritedPaths）。
        // 零放宽不变量：worker 重写过的路径（内容 ≠ 基点内容）照旧进审计判死；
        //   ② 腿的整树回退信号不豁免；基座分支**落后**集成分支头时不豁免（那是回退不是继承）；
        //   untracked 腿重分类 / protectedPathHits 重分类 / violation 词表 /
        //   failureCode 判定顺序 / 方向一·二闸判据 / scratch 豁免 —— 全部一字不动。
        if (probe.inheritedPaths.length > 0) {
          const inheritedSet = new Set(probe.inheritedPaths);
          writeScopePaths = writeScopePaths.filter((candidate) => !inheritedSet.has(candidate));
        }
        if (probe.drift.hiddenPaths.length > 0 || probe.drift.mergeBasePaths.length > 0) {
          baselineDrift = probe.drift;
        }
      } catch (error) {
        logger(`[task-delivery] 落基线探测失败，按无漂移证据继续（${input.taskId}）：${describe(error)}`);
      }
    }

    // 已知副产物豁免的**差量并集腿**（@since task_1798322048567_1）：枚举点已把命中条目
    // 剔出 changes，但 G2 自己跑验收命令会再次改写副产物（恢复面不在 G2 链上）⇒
    // 落基线探测按 diff 重算送审并集时又把它们带回 —— 与 inheritedPaths 同形剔除。
    // 只从写范围送审剔除、不另写留痕键（sideEffectExclusions 已在枚举点留痕）；
    // 未登记豁免 ⇒ 集合为空 ⇒ 过滤器零动作 ⇒ 判罚行为逐字不变（零回归腿）。
    if (sideEffectExclusions.length > 0) {
      const sideEffectSet = new Set(sideEffectExclusions);
      writeScopePaths = writeScopePaths.filter((candidate) => !sideEffectSet.has(candidate));
    }

    // 脚手架临时目录豁免的**差量并集腿**（@since task_1797609965342_7）：未跟踪腿已在枚举点
    // 剔除，基线漂移三眼差量仍可能把历史树里的 `.stratix-scratch/…`（git 不看 ignore 规则的
    // 已跟踪内容）带回并集 —— 送审前统一剔除。只整目录剔除（`dir/` 前缀）、不扫全库；
    // 两腿合并留痕 scratchExclusions，确有排除才写键（形状不变纪律）。
    // 合同外其余路径照旧判死 —— write_scope_violation 行为零放宽。
    const driftLegScratch = writeScopePaths.filter((candidate) => isScratchPath(candidate));
    if (driftLegScratch.length > 0) {
      writeScopePaths = writeScopePaths.filter((candidate) => !isScratchPath(candidate));
    }
    const scratchExclusionTrace = [...new Set([...scratchExclusions, ...driftLegScratch])].sort();

    // ── 合同派生写范围（import 贯通面派生 · task_1798164140171_10）──────────────────
    // 派单合同 allowedPaths 全靠人肉枚举：worker 改了 A（合同内），A import 的 B
    // （合同外）往往也必须跟着改（签名 / 类型 / 导出面）—— 那张「改了谁就必须改谁」的
    // 表只能由**改动集 × import 图**现算，人肉枚举穷举不了（_82 R1：scripts 三件套
    // 不在合同 ⇒ 好交付被判 write_scope_violation ⇒ 整轮白烧）。
    //
    // 口径：**只补白名单**。forbidden 判定与 G2 的裁决函数（auditTaskWriteScope）
    // 一字不动 —— 这里只是把派生出来的那几条并进送审的白名单（生效写范围），
    // 派生依据逐条留痕（审计的 derivedScope 键 + 审计台账 derived-scope.jsonl）。
    // 与 import 图无关的真越界路径照旧判死（派生只在改动集内、且必须由合同内的改动引出）。
    let derivedScope: Awaited<ReturnType<typeof resolveDerivedScope>> | null = null;
    try {
      derivedScope = await resolveDerivedScope({
        cwd: input.cwd,
        changedPaths: writeScopePaths,
        allowedPaths: contract.allowedPaths,
        forbiddenPaths: contract.forbiddenPaths,
        baseCommit,
      });
      if (derivedScope.baseTreeStatus === 'unreadable') {
        logger(`[task-delivery] 基点文件树读不出来 ⇒ 本次不派生任何路径（${input.taskId}）`);
      }
    } catch (error) {
      // 派生面判不出来（读盘炸了 / 路径怪了）⇒ 按「无派生」继续：门禁照旧判，
      // 派生只是白名单的补充，不是放行口 —— 判不出不许当成放行。
      logger(`[task-delivery] 合同派生写范围求解失败，按无派生继续（${input.taskId}）：${describe(error)}`);
    }
    const effectiveContract = derivedScope && derivedScope.entries.length > 0
      ? { ...contract, allowedPaths: derivedScope.effectiveAllowedPaths }
      : contract;

    // 派生放行必须留痕可审计：台账（append-only JSONL，与交付审计同目录）逐条记
    // 「哪条派生路径 ← 哪个改动文件引出（说明符原文 + 依据链）」。
    // 落盘失败不影响判定（审计留痕失败不改变门禁结论，与 steer 审计同一条口径）。
    if (derivedScope && derivedScope.entries.length > 0) {
      try {
        await appendDerivedScopeLedger(input.auditPath, {
          taskId: input.taskId,
          at: Date.now(),
          entries: derivedScope.entries,
          effectiveAllowedPaths: derivedScope.effectiveAllowedPaths,
        });
      } catch (error) {
        logger(`[task-delivery] 派生写范围台账落盘失败，不影响判定（${input.taskId}）：${describe(error)}`);
      }
    }

    let writeScope = auditTaskWriteScope(writeScopePaths, effectiveContract);
    // ── 写范围×受保护路径语义冲突修复（task_1797456478581_3 · 事故 task_1797451913016_14）──
    // 两套门禁语义打架：受保护路径本意是「风险升档」（改 docs/rubric ⇒ task.risk 与
    // pipeline.risk 双写 high + riskEscalated，证据记命中清单），写范围审计却把同一批
    // 路径硬判 write_scope_violation ⇒ 守仓内惯例（自评报告落 docs/rubric/agent_*.md）的
    // worker 被判违规。现在的口径：**受保护路径命中不再计入 writeScope.violations**——
    // 它们本就在 DEFAULT_PROTECTED_PATHS 这份敏感清单上、只是没被写进合同 allowedPaths；
    // 命中走门禁层的**升档审计**（G1 pipeline 门禁照旧 findProtectedPathHits ⇒ 双写 high），
    // 留痕见审计的 protectedPathHits。这不放宽写范围红线：
    //   1) 红线由合同（allowedPaths）画定，这里只把「本来就属于受保护路径清单」的路径从
    //      「违规」重分类为「升档」——清单外的路径照旧硬拒（violation 词表与失败码逐字不变）；
    //   2) 升档已双写 high risk + riskEscalated，审计留 protectedPathHits 命中清单，
    //      门禁层现有断言（delivery-gate-service.test.ts 保护路径升档）逐字不变。
    // 集合严格更小：受保护路径 ⊆ 敏感路径，不存在「越权路径借道放行」。
    const protectedPathHits = findProtectedPathHits(writeScopePaths, DEFAULT_PROTECTED_PATHS)
      .filter((hit) => !contract.allowedPaths.some((allowed) => matchesPathPrefix(hit, allowed)));
    if (protectedPathHits.length > 0) {
      // 逐条重分类：受保护路径命中从 violations 摘出（记进 protectedPathHits 留痕）；
      // 摘完全空 ⇒ status 重分类为 passed（下游失败码只看 status，不看 violations 数）；
      // 还有别的越界 ⇒ 维持 failed，只拒那批普通越界。
      const remainingViolations = writeScope.violations.filter(
        (violation) => !protectedPathHits.some((hit) => matchesPathPrefix(hit, violation)),
      );
      writeScope = {
        ...writeScope,
        status: remainingViolations.length === 0 ? 'passed' : 'failed',
        violations: remainingViolations,
      };
    }

    // ── 未提交文件（@since task_1798636931699_8 · 事故 task_1798591671078_5）──────────
    // 事故形状（真机）：completed 登记的 head 只含文档，15 个 spike 实现仍躺在工作区
    //   没进任何提交；写范围审计把它们单列成「合同外未跟踪」后**放行** ⇒ G2 全绿、
    //   unmerged=0 ⇒ 父会话拿到的信号是「干净完成」，实际交付是**空壳**（货没进提交）。
    // 修面口径（两堆都判失败，处置指引不同 —— 判据单源在引擎包的 auditUntrackedDeliveryFiles）：
    //   ① 合同外未提交 ⇒ **保留写范围违规**（不再单列后放行）：越界就是越界，
    //      文件清单留在 violations 里逐条点名；不自动 git add、不删产物（不吞证据）。
    //   ② 合同内未提交 ⇒ 新判一码 untracked_not_committed：它**不是越界**（写范围没破），
    //      破的是「交付必须真把货带进提交」⇒ 失败原因逐文件点名 + 指引（提交 / 改合同）。
    // 既有排除语义**一字不变**：scratch 脚手架 / 预置目录 / 已知副产物豁免 / 通道工具
    //   产物目录在枚举点已剔除（不进 changes ⇒ 也不进本判据）；受保护路径升档仍照旧。
    const untrackedSet = new Set(untrackedFiles);
    // 只吃**剔除豁免产物之后**仍在 changes 里的未跟踪文件（豁免语义不变 ⇒ 本判据零动作）。
    const deliveredUntracked = untrackedFiles.filter((file) => changes.includes(file));
    const untrackedAudit = auditUntrackedDeliveryFiles(deliveredUntracked, effectiveContract);
    // 合同外未提交：违规**保留**在 violations（不摘）⇒ 写范围判红；清单同时单列留痕。
    const observedUntracked = writeScope.violations.filter((violation) => untrackedSet.has(violation));
    // 合同内未提交：实现没进提交 ⇒ 单列留痕 + 另判一码（见下方 failureCode 判定）。
    const untrackedNotCommitted = untrackedAudit.inScope;
    // ── 合同外路径的显式判定（mission_1798204962797_43 · R1）──────────────────────────
    // 灰区路径（既不在合同 allowedPaths、也不在 forbiddenPaths）一律产出**带理由的判定**：
    //   ① 生效写域由组合根接线缺省白名单覆盖 ⇒ 显式放行留痕（allowed / default_wiring_scope）
    //      —— 此前这一格是**无声混过**（派单面把缺省条目自动并进 allowedPaths，回执里查不到
    //      任何结论 ⇒ 实证 task_1798201285815_37 的「静默通过」）；
    //   ② 生效写域由 import 贯通面派生覆盖 ⇒ 显式放行留痕（allowed / derived_scope，带依据）；
    //   ③ 无人覆盖 ⇒ 按既有口径判越界（rejected）或按受保护路径升档口径留痕（recorded）。
    // 纯留痕：failureCode / G2 裁决口径一字不动（不新增拦截面）；合同内路径零判定。
    // 未跟踪腿不再进 toleratedPaths：合同外未提交现在是**判死**（写范围违规保留），
    //   不是「单列留痕」档 ⇒ 判定结论与 violations 一致（不两处口径打架）。
    const scopeDecisions: TaskDeliveryScopeDecision[] = decideTaskDeliveryScope({
      paths: writeScopePaths,
      allowedPaths: contract.allowedPaths,
      forbiddenPaths: contract.forbiddenPaths,
      derivedEntries: derivedScope ? derivedScope.entries : [],
      toleratedPaths: [...protectedPathHits],
    });

    // ── G2 交付体积守卫（task_1797390045006_1 · 事故 GH001）──────────────────────────
    // worker 把运行时目录倾倒进交付（单文件 180.34MB 被 GitHub pre-receive GH001 拒推、
    // 通道被迫 squash 重建历史）的形态必须在门禁就拒，不能等推远端才发现。
    // 逐文件 stat 取字节数（fs IO 留在 node 层：task-engine 包被架构边界测试禁止 import fs，
    // 纯判定在包内 auditDeliverySize）。豁免两条来源同 node_modules 口径：只有交付合同
    // `allowLargeFiles: true` 一条（本单落点）；豁免放行也必须留痕（sizeGuard.exempted）。
    // 缺失文件跳过不计（tracked diff 里可能有交付后被删的文件）：拿不到字节数就当不存在
    // —— 不存在的文件推不到远端，没有 GH001 风险；宁可少判，不可误伤。
    let sizeGuard: TaskDeliveryAuditWithSizeGuard['sizeGuard'];
    if (!evidenceError) {
      const entries: { path: string; bytes: number }[] = [];
      for (const relative of changes) {
        try {
          entries.push({ path: relative, bytes: (await fs.stat(path.join(input.cwd, relative))).size });
        } catch {
          // stat 失败（ENOENT 等）＝ 该文件已不在交付树里 ⇒ 跳过，不计入总量。
        }
      }
      const sizeAudit = auditDeliverySize(entries, {
        fileLimitBytes: fileSizeLimitBytes,
        totalLimitBytes: totalSizeLimitBytes,
      });
      if (sizeAudit.status === 'failed') {
        const exempted = contract.allowLargeFiles === true;
        sizeGuard = {
          ...sizeAudit,
          status: exempted ? 'exempted' : 'failed',
          ...(exempted ? { exempted: true } : {}),
        };
      }
      // 全小（passed）不写 sizeGuard 键：审计形状不变纪律，空则不写（同 typeCouplingSweep）。
    }
    // 豁免两条来源（@since task_1797274250204_3）：
    //   ① 工作区登记处登记的依赖形态（input.nodeModulesDependency，既有口径，零变更）；
    //   ② 交付合同自带的豁免登记（contract.nodeModulesDependency，任务合同可带豁免登记）。
    // 两条都是「登记过的豁免」；都缺省时沿用既有判定：实目录 ⇒ 拒收。
    const nodeModulesExempt = input.nodeModulesDependency === 'exempt_real'
      || contract.nodeModulesDependency === 'exempt_real';
    const contractRecordCount = verification.filter((record) => !record.kind || record.kind === 'contract').length;
    const verificationRed = contractRecordCount !== contract.verificationCommands.length
      || verification.some((record) => {
        // 判定口径取第二次（复跑）：首跑红、复跑绿 ⇒ 不算失败。
        const outcome = effectiveVerificationOutcome(record);
        return outcome.exitCode !== 0 || outcome.timedOut;
      });
    let failureCode: TaskDeliveryFailureCode | null = null;
    if (writeScope.status === 'failed') failureCode = 'write_scope_violation';
    else if (nodeModulesRealDirectory && !nodeModulesExempt) failureCode = 'node_modules_real_directory';
    else if (verificationRed) {
      // 验收环境补不齐 ⇒ **判不了**，不落 verification_failed。
      // why：环境缺口不是 worker 的错（真机 S3：dev 回退物化缺失 ⇒ 裸 npx jest 三套件 11 例红，
      //   与 worker 改动零交集）⇒ 落 verification_failed 就是**误杀健康交付**。
      // 红线零放宽：命令真红这件事仍被记在审计的 verification 记录里（证据不丢），
      //   只是**归因**从「这单做砸了」改成「现场没备齐，判不了」。
      failureCode = environment.status === 'unavailable'
        ? VERIFICATION_ENVIRONMENT_UNAVAILABLE_FAILURE_CODE
        : 'verification_failed';
    }
    // 合同内未提交的实现（@since task_1798636931699_8 · 事故 task_1798591671078_5）：
    //   排在既有失败码**之后** —— 既有码的相对优先序一字不动（写范围 > node_modules 实目录 >
    //   验收），本码只插在验收之后、体积守卫之前：验收红着的时候，红因先归验收
    //   （基线漂移复核那条救回路径也照旧能跑：它只对验收类失败生效）。
    //   本码自己判的是「交付必须真把货带进提交」—— 验收命令若是「树必须干净」那类、
    //   **因未提交而红**时，处置指引仍逐文件点名（审计里 untrackedNotCommitted 一项不缺）。
    else if (untrackedNotCommitted.length > 0) failureCode = UNTRACKED_NOT_COMMITTED_FAILURE_CODE;
    else if (sizeGuard?.status === 'failed') failureCode = 'size_limit_exceeded';
    else if (evidenceError) failureCode = 'delivery_evidence_incomplete';
    else if (environment.status === 'unavailable') {
      // 命令没红，但现场是**残缺的** ⇒ 门禁判不了（不能凭残缺现场判通过）。
      failureCode = VERIFICATION_ENVIRONMENT_UNAVAILABLE_FAILURE_CODE;
    }

    // ── 类型耦合扫（mission_1797113821059_71 · G2 增补）───────────────────────────────
    // 触发条件：合同命令、内置空白检查均通过且写入范围无违例（failureCode === null）。
    // 任一前置检查红了（或写入范围违例 / 证据缺失），这里直接跳过，不再追加耦合扫。
    // 聚合命令红了同样判 verification_failed：追加集本身就是验证集的一部分；
    // 它的记录带 kind: 'type-coupling-sweep'，父会话据此与合同命令区分。
    let typeCouplingSweep: TaskDeliveryAuditWithTypeCouplingSweep['typeCouplingSweep'];
    if (failureCode === null) {
      // 耦合扫吃的是已过滤的 changes（工具产物目录不在其中 ⇒ 不会为它们找测试套件）。
      const plan = await planTypeCouplingSweep(changes, input.cwd);
      if (isTypeCouplingSweepSkipped(plan)) {
        // 扫描超预算 / 读目录异常：如实留痕 skipped，不判失败（任务口径：放弃追加 ≠ 失败）。
        typeCouplingSweep = {
          status: 'skipped',
          suites: [],
          truncated: false,
          durationMs: plan.durationMs,
          skipReason: plan.skipReason,
        };
      } else if (plan.suites.length > 0) {
        const suites = [...plan.suites];
        const command = `npx jest ${suites.join(' ')} --silent`;
        // type-coupling 聚合扫与合同命令**逐字同源**（A2 · @since task_1798239073346_14）：
        //   env 直接复用循环外那一份 `executionEnv`（含 STRATIX_TASK_ID 与 world 路径注入）
        //   —— 不再就地重新 resolve 一份（两份 env 迟早漂；旧实现的「重新 resolve」正是
        //   漏注入就会不完整的那个坑）。
        const record = await runContractCommand(
          command,
          input.cwd,
          executionEnv,
          timeoutMs,
          maxBuffer,
          maxOutputChars,
        );
        verification.push({ ...record, kind: 'type-coupling-sweep' });
        typeCouplingSweep = {
          status: 'appended',
          suites,
          truncated: plan.truncated,
          durationMs: plan.durationMs,
        };
        const sweepOutcome = effectiveVerificationOutcome(record);
        if (sweepOutcome.exitCode !== 0 || sweepOutcome.timedOut) failureCode = 'verification_failed';
      }
    }

    // ── 基线漂移复核（@since task_1797688376238_38 · 事故 task_1797678972802_5）────────
    // 事故形状：任务跑了 46 分钟，期间 master 前进（修掉了 `spike-scene.ts(22) TS2578`）；
    // 交付门禁仍按**旧基线**跑验收命令 ⇒ 撞上 master 已修的红线 ⇒ failed(verification_failed)
    // ⇒ 编组 mission 连坐 cancelled。改动与该文件零交集 —— **健康交付被误判为失败**。
    //
    // 口径（只加这一条路径，不动门禁严格度）：
    //   触发：门禁红了（verification_failed）**且**集成分支已领先本单登记基点；
    //   复核：在临时 worktree 里并上集成分支、把验收命令**再真跑一遍**（含类型耦合扫）；
    //   通过 ⇒ 本单不判 failed，落分类码 base_stale_resolved（附基点 / master 头 / 漂移提交清单）；
    //   仍红 ⇒ 维持 failed，但失败原因要能区分「基线漂移已排除」（证据落 baseStale）；
    //   判不了（合不上 / 现场不可复现）⇒ 不下结论，维持原判定。
    // 只在**验证类**失败上复核：写范围越界 / 体积超限 / 证据缺失与基线漂移无关。
    let baseStale: BaseStaleEvidence | undefined;
    if (failureCode === 'verification_failed' && input.baseStaleRecheck !== false && !evidenceError) {
      try {
        // 复核要跑的门禁命令集 = 合同命令 + 类型耦合扫（门禁本来会追加的那条）。
        // why 带上耦合扫：合同命令在旧基线上红 ⇒ 耦合扫在任务工作区里压根没跑过
        //   （门禁的追加条件是「前置全绿」）⇒ 不带上它，复核通过就等于**免掉**了
        //   一次类型耦合检查（那是放宽，不是复核）。带上它 ⇒ 复核比首跑更严，不放宽。
        const sweepPlan = await planTypeCouplingSweep(changes, input.cwd);
        const sweepCommand = isTypeCouplingSweepSkipped(sweepPlan) || sweepPlan.suites.length === 0
          ? null
          : `npx jest ${sweepPlan.suites.join(' ')} --silent`;
        const evidence = await resolveBaseStaleEvidence({
          cwd: input.cwd,
          baseCommit,
          headCommit,
          contractCommands: contract.verificationCommands,
          sweepCommand,
          // 预置目录透传（@since task_1798177939438_15）：复核树剔除 merge 卷入的预置目录，
          // 贴近收割后 master 的真实形态（原始合同读键，与 whitespaceExemptPaths 同口径）。
          ...(input.contract.presetPaths !== undefined ? { presetPaths: input.contract.presetPaths } : {}),
          env: executionEnv,
          // 验收环境自持（单 A · @since task_1798239073346_14）：复核工作区是**另一个现场**
          //   ⇒ 必须与主现场同一把尺地补齐（world 路径 + dev 回退物化），否则复核会拿
          //   「环境不齐」当「仍红」⇒ 误判 base_stale_excluded。
          //   world 路径复用主现场的解析结果（订阅契约：运行时槽经租约/主现场解出，复核树不再各读一遍 ——
          //   复核工作区是另一个现场，它自己的开发期槽可能是空的）。
          prepareEnvironment: async (reviewCwd, reviewEnv) => prepareVerificationEnvironment({
            cwd: reviewCwd,
            hostEnv: reviewEnv,
            logger,
            ...(options.dataDir !== undefined ? { dataDir: options.dataDir } : {}),
            ...(environment.worldPath !== null ? { explicitWorldPath: environment.worldPath } : {}),
          }),
          timeoutMs,
          maxBuffer,
          maxOutputChars,
          runCommand: async (
            command,
            commandCwd,
            commandEnv,
            commandTimeoutMs,
            commandMaxBuffer,
            commandMaxOutputChars,
          ) => {
            const record = await runVerificationCommand(
              command,
              commandCwd,
              commandEnv,
              commandTimeoutMs,
              commandMaxBuffer,
              commandMaxOutputChars,
            );
            return {
              exitCode: record.exitCode,
              timedOut: record.timedOut,
              durationMs: record.durationMs,
            };
          },
          logger,
        });
        if (evidence) {
          baseStale = evidence;
          // 只有「并基线复跑通过」才把失败撤掉（其余结论维持原判定）。
          if (evidence.code === BASE_STALE_RESOLVED_CODE) failureCode = null;
        }
      } catch (error) {
        logger(`[task-delivery] 基线漂移复核抛错，按原判定继续（${input.taskId}）：${describe(error)}`);
      }
    }

    const audit: TaskDeliveryAuditWithTypeCouplingSweep & TaskDeliveryAuditWithToolArtifactExclusions
      & TaskDeliveryAuditWithSizeGuard & TaskDeliveryAuditWithBaselineDrift
      & TaskDeliveryAuditWithScratchExclusions & TaskDeliveryAuditWithBaseStale
      & TaskDeliveryAuditWithObservedUntracked & TaskDeliveryAuditWithWhitespaceCheck
      & TaskDeliveryAuditWithExtraRwChanges & TaskDeliveryAuditWithDerivedScope
      & TaskDeliveryAuditWithWriteScopeAttribution & TaskDeliveryAuditWithPresetPathExclusions
      & TaskDeliveryAuditWithSideEffectExclusions & TaskDeliveryAuditWithScopeDecisions & TaskDeliveryAuditWithVerificationEnvironment
      & TaskDeliveryAuditWithVerificationRerun = {
      version: 1,
      taskId: input.taskId,
      status: failureCode ? 'failed' : 'passed',
      failureCode,
      baseCommit,
      headCommit,
      changes,
      verificationCommands: contract.verificationCommands,
      verification: writeScope.status === 'failed'
        ? verification.map((record) => ({ ...record, logPath: input.auditPath }))
        : verification,
      writeScope,
      ...(nodeModulesRealDirectory ? {
        nodeModules: {
          status: 'real_directory' as const,
          path: path.join(input.cwd, 'node_modules'),
          exemption: nodeModulesExempt ? 'exempt_real' as const : null,
        },
      } : {}),
      ...(toolArtifactExclusions.length > 0 ? { toolArtifactExclusions } : {}),
      ...(sizeGuard ? { sizeGuard } : {}),
      ...(baselineDrift ? { baselineDrift } : {}),
      ...(protectedPathHits.length > 0 ? { protectedPathHits } : {}),
      ...(observedUntracked.length > 0 ? { observed_untracked: observedUntracked } : {}),
      // 合同内未提交的实现（@since task_1798636931699_8）：仅在**确有一批**时写键
      //   （形状不变纪律：空则不写键，同 observed_untracked / sizeGuard）。
      //   父会话复核时一眼看见「货没进提交的是哪几个文件」⇒ 失败原因逐文件点名。
      ...(untrackedNotCommitted.length > 0 ? { untrackedNotCommitted } : {}),
      ...(scratchExclusionTrace.length > 0 ? { scratchExclusions: scratchExclusionTrace } : {}),
      ...(presetPathExclusions.length > 0 ? { presetPathExclusions } : {}),
      ...(sideEffectExclusions.length > 0
        ? { sideEffectExclusions, ...(preExemptionChanges !== undefined ? { preExemptionChanges } : {}) }
        : {}),
      ...(whitespaceCheck ? { whitespaceCheck } : {}),
      ...(baseStale ? { baseStale } : {}),
      // 验收竞态重跑（@since task_1798364379952_39）：仅在**确有重跑**时写键
      //   （形状不变纪律：没重跑 ⇒ 键不出现，同 baseStale / sizeGuard）。
      ...(verificationRerun ? { verificationRerun } : {}),
      // 验收环境自持（单 A · @since task_1798239073346_14）：**仅在补不齐时**写键
      //   （形状不变纪律：环境齐备 ⇒ 键永不出现）。判不了也要留痕：父会话复核时得一眼
      //   看见「这次不是这单做砸了，是现场没备齐」。
      ...(environment.status === 'unavailable'
        ? {
          verificationEnvironment: {
            status: 'unavailable' as const,
            worldPath: environment.worldPath,
            reason: environment.reason ?? '验收环境补不齐',
          },
        }
        : {}),
      // 合同派生写范围（@since task_1798164140171_10）：仅在**确有派生放行**时写键
      //   （形状不变纪律：一条都没派生 ⇒ 键永不出现）。派生依据逐条留痕 ——
      //   哪个改动文件引出了哪条路径、那条 import 说明符原文、依据链。
      ...(derivedScope && derivedScope.entries.length > 0
        ? {
          derivedScope: {
            entries: derivedScope.entries,
            derivedPaths: derivedScope.entries.map((entry) => entry.path),
            truncated: derivedScope.truncated,
          },
        }
        : {}),
      // 合同外路径的显式判定（@since task_1798232755044_5 · mission_1798204962797_43 R1）：
      //   仅在**确有灰区路径**时写键（形状不变纪律：一条都没有 ⇒ 键永不出现，
      //   同 writeScopeAttribution / derivedScope）。每条带结论 + 依据 + 理由 ——
      //   把「静默混过」变成「有结论」。纯留痕：判定口径一字不动。
      ...(scopeDecisions.length > 0 ? { writeScopeDecisions: scopeDecisions } : {}),
      // 写范围越界归因（@since task_1798039631194_26 · mission_1798039631194_26）：
      //   仅在**确有越界**时写键（形状不变纪律，空则不写，同 derivedScope）——
      //   把越界路径与**触发判罚的那组验收命令**钉在同一处，验尸按图索骥。
      //   纯留痕：failureCode / G2 裁决口径一字不动。
      ...(writeScope.status === 'failed' && writeScope.violations.length > 0
        ? {
          writeScopeAttribution: {
            violations: [...writeScope.violations],
            relatedVerificationCommands: [...contract.verificationCommands],
          },
        }
        : {}),
      // 附加仓差量（@since task_1797950282510_19）：仅声明过附加仓才写键（形状不变纪律）；
      //   零改动也如实记 —— 消费侧（task-service 零改动判定）按 known 条目的腿算。
      ...(extraRwDeltas !== undefined && extraRwDeltas.length > 0
        ? {
          extraRwChanges: extraRwDeltas.map(({ delta, headCommitTo }) => ({
            repo: delta.repo,
            headCommitFrom: input.extraRwBaselines?.find((item) => item.repo === delta.repo)?.headCommit ?? null,
            headCommitTo,
            committedPaths: delta.committedPaths,
            dirtyPaths: delta.dirtyPaths,
            known: delta.known,
            attributable: delta.attributable,
            ...(delta.detail ? { detail: delta.detail } : {}),
          })),
        }
        : {}),
      auditPath: input.auditPath,
      startedAt,
      endedAt: new Date().toISOString(),
      ...(evidenceError ? { evidenceError } : {}),
      ...(typeCouplingSweep ? { typeCouplingSweep } : {}),
    };
    try {
      await atomicWriteJson(input.auditPath, audit);
    } catch (error) {
      const failedAudit: TaskDeliveryAudit = {
        ...audit,
        status: 'failed',
        failureCode: 'delivery_evidence_incomplete',
        evidenceError: `审计写入失败：${describe(error)}`,
      };
      return {
        status: 'failed', failureCode: 'delivery_evidence_incomplete', auditPath: input.auditPath, audit: failedAudit,
      };
    }
    return { status: audit.status, failureCode, auditPath: input.auditPath, audit };
  };
}

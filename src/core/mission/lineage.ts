/**
 * 文件职责：**编组任务关单前的「交付血统」判据**（纯逻辑，无 IO）——
 *   回答「这条编组任务里的交付，落在 master 血统上了吗」。
 *
 * 背景（mission_1797133068050_9，2026-12-13 实证家族）：
 *   P0 webboot 修复那一单被关成 done、周报记「一次通过」，但**交付 commit 从未落在 master 血统** ——
 *   前端坏半天才被发现。关单那一刻没人问过血统，于是「板上 done」被当成了「已落地」。
 *
 * 口径（SPEC §1）：
 *   1. 判据只对**有 headCommit 的 completed 交付**生效（没有交付证据 = 没有可判的对象，跳过）；
 *   2. `git merge-base --is-ancestor <headCommit> origin/master` 不成立 ⇒ 该交付**不在 master 血统**；
 *      **docs 线交付**（@since task_1798415991026_31）：head 是 `origin/docs/product-atlas` 的祖先 ⇒ 在
 *      **docs 线血统**上，与「在 master 血统上」同等放行（同仓分支线：文档交付按设计永不并回 master，
 *      拿 master 判它是把设计事实当事故）；结论带 `lineageRef` 点名是哪条线，审计不冒充「在 master 上」；
 *   3. 不在血统的交付里，**含代码改动**的（changedFiles 有 reports/ 之外的文件）⇒ 关单被拒；
 *   4. **纯报告交付**（changedFiles 全在 reports/ 下）或 **allowEmptyDelivery** ⇒ 豁免放行
 *      （报告分支从不合并是设计事实，不是漏合）；
 *   5. 探针给不出结论（origin/master 缺失 / git 不可用）⇒ **跳过校验并留痕，不误杀**。
 *
 * 分层：本模块**只判**（纯函数 + 端口类型），不跑 git、不读仓库、不写状态 ——
 *   git 探针由服务侧注入（见 manager.ts 的 deliveryLineageGuard 端口），
 *   core 不读账本、也不自己开进程（与「关单守门端口」同一纪律：core 只认结论）。
 *
 * @since mission_1797133068050_9
 */

import { DOCS_LINE_LINEAGE_REF } from '../dispatch/target-repo';
import type { MissionCheckpoint, MissionView } from '../types';

import {
  getMissionExternalHomeReader,
  readExternalHomeSafe,
  type MissionExternalHomeEvidence,
  type MissionExternalHomeReader,
} from './settlement';

/** 报告目录前缀：落在它下面的交付**不算代码改动**（报告分支从不合并是设计事实）。 */
export const MISSION_REPORTS_PATH_PREFIX = 'reports/';

/**
 * 一条交付的证据（由服务侧从交付审计里搬来）。
 *
 * why 不是 CharacterTask 的字段：交付审计（headCommit / changedFiles）属于**工作区收尾**的事实，
 *   任务记录本身不背它（core 的任务契约面不扩字段 —— 见 types.ts 的契约纪律）。
 */
export interface MissionDeliveryEvidence {
  /** 交付这条的角色任务 id（关单被拒时要点名它）。 */
  readonly taskId: string;
  /** 交付落地的 commit（空串 = 没有交付证据，跳过判定）。 */
  readonly headCommit: string;
  /** 本次交付改动的文件（repo-relative POSIX 路径）。 */
  readonly changedFiles: readonly string[];
  /** 交付合同声明了「允许空交付」⇒ 豁免血统校验（合同面显式声明的合法例外）。 */
  readonly allowEmptyDelivery?: boolean;
}

/* ── 血统门的 SPEC 放行道（@since task_1798540112980_117 · R4）────────────────
 *
 * 背景（SPEC · mission_1798540105219_170 的现场实证）：
 *   a) **supersede**：mission_26 实证 db9e8d47 → d77bab40 —— 旧交付被返修合并取代后，
 *      旧单 `stratix_mission_complete` 被血统门拒、只能 cancel 留墓碑；
 *   b) **rebase**：2026-12-29 mission_66 / 63 / 69 实证 —— 交付经 rebase 后 git merge 进
 *      master（内容同 patch），关单探针 `merge-base --is-ancestor` 对着 rebase 前的旧 sha
 *      恒判「不在 master 血统」。
 *
 * 两条道都是**显式关单专用**：血统重评的自动关单判据（reevaluation.ts 的
 *   decideLineageProbeOutcome）只认图可达正结论（onMaster）与登记落点，
 *   本节新增的放行记录不进那些桶 ⇒ 自动关单准入一字不放。
 */

/** 一条走 SPEC 放行道的交付的审计记录（判别联合：kind 点名走的是哪条道）。 */
export type MissionLineageRelease =
  | {
      /** 放行道：patch-id 等价（交付经 rebase 后内容同 patch 并进 master）。 */
      readonly kind: 'patch-id';
      /** 交付这条的角色任务 id（审计要能追到单）。 */
      readonly taskId: string;
      /** 交付自己的末端提交（不在血统链上，但内容补丁与 master 等价）。 */
      readonly commit: string;
    }
  | {
      /** 放行道：supersede（交付被返修合并取代，SPEC a 实证形态）。 */
      readonly kind: 'supersede';
      /** 交付这条的角色任务 id（审计要能追到单）。 */
      readonly taskId: string;
      /** 被取代的那笔交付末端提交。 */
      readonly commit: string;
      /** 取代它的返修编组任务 id（SPEC：audit 记替代 mission id）。 */
      readonly supersededByMissionId: string;
      /** 返修交付并回基线的**合并提交**（SPEC：audit 记合并 commit）。 */
      readonly mergeCommit: string;
    };

/** 血统探针的结论。 */
export type MissionLineageProbeResult =
  /** 该 commit 已是 origin/master 的祖先（在 master 血统上）。 */
  | 'ancestor'
  /**
   * 该 commit 已是 docs 线基线（origin/docs/product-atlas）的祖先（在 **docs 线血统**上 · @since task_1798415991026_31）。
   * 与 'ancestor' 同等放行（文档交付按设计永不并回 master）；单列一个值是为了审计能点名是哪条线。
   */
  | 'ancestor-docs-line'
  /** 该 commit 不在任何血统基线上（master 与 docs 线都不是）。 */
  | 'off-master'
  /** 判不了（基线缺失 / git 不可用 / commit 不存在）⇒ 跳过，不误杀。 */
  | 'unknown';

/**
 * 血统探针端口（同步）：给定 commit 给出结论。
 *
 * why 同步：关单走的是命令总线（同步语义），守门不能是异步的 ——
 *   同步探针 = 一次 `git merge-base --is-ancestor`（毫秒级），由服务侧实现并自己控超时。
 */
export type MissionLineageProbe = (commit: string) => MissionLineageProbeResult;

/**
 * patch-id 等价探针（@since task_1798540112980_117 · R4）：给定交付末端提交，
 *   答「它的内容补丁与基线（origin/master）上的是否等价」（生产实现 =
 *   `git cherry origin/master <commit>` 输出无 `+` 行 ⇒ 等价）。
 *
 * 三态（与血统探针同一纪律）：true = 等价 ⇒ 放行；false = 查过、不等价 ⇒ 不放行；
 *   null = 判不了（git 跑不通 / 提交不可达）⇒ **不放行**（fail closed ——
 *   放行道绝不因为「查不了」就开门）。
 * why 同步：与血统探针同款 —— 关单走同步命令总线，探针由服务侧实现并自己控超时。
 */
export type MissionPatchIdProbe = (commit: string) => boolean | null;

/** 越线的一条交付（关单被拒时逐条点名）。 */
export interface MissionLineageViolation {
  readonly taskId: string;
  readonly commit: string;
  /** 触发判定的改动文件（reports/ 之外的那些）。 */
  readonly changedFiles: readonly string[];
}

/**
 * 一条**已并回 master 血统**的交付（@since mission_1797356576012_7 · R4）——
 *   审计证据源：「哪笔合并关掉了哪条编组」要能事后查得到。
 *
 * why 记交付的**末端提交**而不是 master 上的合并提交号：git 不直接暴露「哪个 merge 提交并了它」
 *   （squash / rebase / 直推 master 都没有独立的合并提交可指）—— 判据能稳定拿到的锚点只有一个：
 *   **交付自己的 head commit**（探针判它是 `origin/master` 的祖先）。记它 ⇒ 事后可复算：
 *   `git merge-base --is-ancestor <commit> origin/master` 仍成立 ⇒ 这笔变更确实落在 master 血统上。
 */
export interface MissionLineageOnMaster {
  /** 交付这条的角色任务 id（审计要能追到单）。 */
  readonly taskId: string;
  /** 交付的末端提交（已并回目标基线血统 ⇒ 它是该基线的祖先）。 */
  readonly commit: string;
  /**
   * 并回到的**那条线**的基线引用（@since task_1798415991026_31）：缺席 = 主仓 origin/master（既有语义，
   * 零回归）；docs 线交付 = `origin/docs/product-atlas`。审计串据此点名，不把 docs 线交付说成「在 master 上」。
   */
  readonly lineageRef?: string;
}

/** 血统判定的结论。 */
export interface MissionLineageVerdict {
  /** true = 没有越线的代码交付（可以关单）。 */
  readonly ok: boolean;
  /** 越线清单（ok=false 时非空；一条都不少）。 */
  readonly violations: readonly MissionLineageViolation[];
  /** 跳过原因（没有交付证据 / 探针判不了）—— 留痕用，让人知道「哪些没查」。 */
  readonly skipped: readonly string[];
  /**
   * **已并回 master 血统**的交付清单（@since mission_1797356576012_7 · R4）——
   *   审计证据源：自动关单那刻把它写进检查点 ⇒ 「missionId ↔ merge commit」可审计、可查询。
   *
   * why 与 violations 互补而不是重复：violations 是「**还没**并回」的那批（判据翻之前留下的越线清单），
   *   这一份是「**已经**并回」的那批（判据翻之后留下的落地凭据）—— 自动关单要落的正是后者。
   */
  readonly onMaster: readonly MissionLineageOnMaster[];
  /**
   * **外部归宿**的交付清单（@since task_1798116805342_53 · mission_1798093192502_34）——
   *   「这条交付不在 master 血统上，但它落在外部仓的哪个提交上」的证据源。
   *
   * why 与 violations / onMaster 分开装：violations 是「**不该**在这儿」的越线清单，
   *   onMaster 是「**已经在 master 上**」的落地凭据，而这一份是「**已经在别处**」的落地凭据 ——
   *   三者互斥（一条交付只可能落在一处），合在一起就没法说清「这条到底在哪」。
   *
  * 缺省字段（undefined）= 没有外部归宿 —— 读侧按空集处理（兼容既有构造点，零删零弱化）。
  */
  readonly onExternalHome?: readonly MissionExternalHomeEvidence[];
  /**
   * 走 SPEC 放行道的交付清单（@since task_1798540112980_117 · R4）——
   *   「这条交付不在基线血统上，但按哪条放行道放的、凭的是什么」的审计证据源。
   *
   * why 不并进 onMaster：onMaster 是**图可达正结论**（探针 `--is-ancestor` 成立），
   *   是血统重评兜底证据门（decideLineageProbeOutcome）的放行依据；把内容级等价 /
   *   取代放行混进它 ⇒ 自动关单准入被放宽（治理口径明文「内容级等价不得单独作为
   *   通过依据」）。放行记录走独立通道：显式关单路径放行，自动重评路径照旧。
   *
   * 缺省字段（undefined）= 没有走放行道的交付 —— 既有构造点零改动。
   */
  readonly releases?: readonly MissionLineageRelease[];
}

/**
 * 关单守门端口（血统）：给定编组任务给出判定结论。
 *
 * 缺省 = 不设守门（行为与此前完全一致）—— 由组合根/服务侧注入，
 * core 只认结论、不自己跑 git、不读仓库（与 requirement-gate 守门同一纪律）。
 */
export type MissionDeliveryLineageGuard = (mission: MissionView) => MissionLineageVerdict;

/** 路径归一：去掉前导 './' 与尾部 '/'（判定只看目录归属，不看写法）。 */
function normalizePath(raw: string): string {
  let value = raw.trim();
  while (value.startsWith('./')) value = value.slice(2);
  while (value.endsWith('/')) value = value.slice(0, -1);
  return value;
}

/** 这个路径是不是落在 reports/ 下（报告交付豁免）。 */
export function isReportOnlyPath(raw: string): boolean {
  const value = normalizePath(raw);
  return value === 'reports' || value.startsWith(MISSION_REPORTS_PATH_PREFIX);
}

/**
 * 这次交付是不是**纯报告**（改动全在 reports/ 下）。
 *
 * why 纯报告要豁免：报告分支**从不合并**是设计事实（SPEC §1.4）——
 *   把「报告没合进 master」当违规，等于把设计事实当事故，守卫就会天天误杀。
 * 空改动集算纯报告（没有代码改动就没有「代码没落地」这回事；
 *   零改动交付另有交付门（zero_change）在把关，不在本守卫的口径里）。
 */
export function isReportOnlyDelivery(changedFiles: readonly string[]): boolean {
  return changedFiles.every((file) => isReportOnlyPath(file));
}

/** 越线交付的展示串（关单拒绝时逐条点名：任务 id ↔ commit）。 */
export function describeLineageViolation(violation: MissionLineageViolation): string {
  const files = violation.changedFiles.length > 0 ? `（改动 ${violation.changedFiles.join('、')}）` : '';
  return `任务 ${violation.taskId} 的交付 commit ${violation.commit} 不在 master 血统${files}`;
}

/**
 * 判定一批交付证据的血统（纯函数 —— 探针与外部归宿读口由调用方注入，本函数自己不碰 git、不碰盘）。
 *
 * @param evidence 编组任务内 **completed 且有交付证据** 的那批交付。
 * @param probe 血统探针（服务侧注入）。
 * @param externalHome 外部归宿读口（服务侧注入；缺省问模块级登记处）——
 *   读口给出落点（外部仓 + 外部提交）⇒ 这条交付**不算越线**（落点进 onExternalHome）；
 *   没有落点 ⇒ 照旧判越线（**不放宽既有门**：真未收割的交付照样拒关）。
 */
export function evaluateMissionDeliveryLineage(
  evidence: readonly MissionDeliveryEvidence[],
  probe: MissionLineageProbe,
  externalHome: MissionExternalHomeReader | null = getMissionExternalHomeReader()
): MissionLineageVerdict {
  const violations: MissionLineageViolation[] = [];
  const skipped: string[] = [];
  // 已并回 master 血统的交付（@since mission_1797356576012_7 · R4）：审计证据源 ——
  //   自动关单那刻写进检查点 ⇒ 「missionId ↔ merge commit」可审计、可查询。
  const onMaster: MissionLineageOnMaster[] = [];
  // 外部归宿的交付（@since task_1798116805342_53）：跨仓收割型交付的落点证据 ——
  //   不判越线，但落点（外部仓 + 外部提交）要能进留痕、可审计。
  const onExternalHome: MissionExternalHomeEvidence[] = [];
  // 走 SPEC 放行道的交付（@since task_1798540112980_117）：patch-id 道的审计记录 ——
  //   supersede 道的证据住在编组检查点通道里，守门闭包看不见它，
  //   由 manager 在拿到守门结论后补判（与素材落点 decideAssetLandingRelease 同款后置装配）。
  const releases: MissionLineageRelease[] = [];

  for (const item of evidence) {
    const commit = item.headCommit.trim();
    if (commit.length === 0) {
      skipped.push(`任务 ${item.taskId}：没有交付 commit（跳过）`);
      continue;
    }
    let result: MissionLineageProbeResult;
    try {
      result = probe(commit);
    } catch {
      // 探针炸了 = 判不了 ⇒ 跳过（不误杀）。理由进 skipped 留痕。
      result = 'unknown';
    }
    if (result === 'ancestor') {
      // 已并回 master 血统 ⇒ 记下「哪个任务的那笔提交」并回去了（审计证据源，R4）。
      onMaster.push({ taskId: item.taskId, commit });
      continue;
    }
    if (result === 'ancestor-docs-line') {
      // docs 线交付已并回 docs/product-atlas 血统（@since task_1798415991026_31）：与 master 同等放行，
      //   但 lineageRef 点名是哪条线 —— 审计不冒充「在 master 上」。
      onMaster.push({ taskId: item.taskId, commit, lineageRef: DOCS_LINE_LINEAGE_REF });
      continue;
    }
    if (result === 'unknown') {
      skipped.push(`任务 ${item.taskId}：commit ${commit} 判不了（血统基线缺失或 git 不可用，跳过）`);
      continue;
    }
    // 不在 master 血统：先看豁免（空交付合同 / 纯报告），再看是不是代码改动。
    if (item.allowEmptyDelivery === true) {
      skipped.push(`任务 ${item.taskId}：commit ${commit} 不在 master 血统，但交付合同声明 allowEmptyDelivery（豁免）`);
      continue;
    }
    if (isReportOnlyDelivery(item.changedFiles)) {
      skipped.push(`任务 ${item.taskId}：commit ${commit} 不在 master 血统，但交付是纯报告（豁免）`);
      continue;
    }
    // 外部归宿（@since task_1798116805342_53）：跨仓收割型交付的落点 ——
    //   读口给出「外部仓 + 外部提交」⇒ 这条交付落在别处（已收割），不算越线。
    //   没有落点 ⇒ 照旧判越线（真未收割的交付不许借这条道过门）。
    const home = externalHome ? readExternalHomeSafe(externalHome, item.taskId) : null;
    if (home) {
      onExternalHome.push(home);
      continue;
    }
    const codeFiles = item.changedFiles.filter((file) => !isReportOnlyPath(file));
    // 放行道一（patch-id 等价）：commit 不在血统链上，但内容补丁与基线上的等价
    //   （rebase 后合并的典型形态：旧 head 不在祖先链上，内容已经落地）⇒ 放行。
    //   探针缺席 / 判不了（null）/ 判否 / 抛错 ⇒ 照旧越线（fail closed）。
    const patchIdProbe = getMissionPatchIdProbe();
    if (patchIdProbe && askMissionPatchIdEquivalenceSafe(patchIdProbe, commit) === true) {
      releases.push({ kind: 'patch-id', taskId: item.taskId, commit });
      continue;
    }
    violations.push({ taskId: item.taskId, commit, changedFiles: codeFiles });
  }

  return {
    ok: violations.length === 0,
    violations,
    skipped,
    onMaster,
    onExternalHome,
    ...(releases.length > 0 ? { releases } : {}),
  };
}

/** patch-id 探针的安全问值：探针抛错按「判不了」处理（⇒ 不放行，fail closed）。 */
function askMissionPatchIdEquivalenceSafe(probe: MissionPatchIdProbe, commit: string): boolean | null {
  try {
    return probe(commit);
  } catch {
    return null;
  }
}

/* ── patch-id 等价探针的登记处（@since task_1798540112980_117 · R4）────────────
 *
 * why 登记处而不是参数：evaluateMissionDeliveryLineage 的签名既有调用方
 *   （task-service.ts 的守门闭包）不能为放行道改形 —— 探针由服务侧（gateway 工具层）
 *   经登记处注入，没登记 ⇒ 放行道整路缺席，判定行为与此前逐字一致（fail closed）。
 */
let registeredPatchIdProbe: MissionPatchIdProbe | null = null;

/** 登记默认 patch-id 等价探针（gateway 工具层接线；传 null = 撤下）。 */
export function setMissionPatchIdProbe(probe: MissionPatchIdProbe | null): void {
  registeredPatchIdProbe = probe;
}

/** 取默认 patch-id 等价探针（没登记 = null = patch-id 放行道缺席，照旧越线）。 */
export function getMissionPatchIdProbe(): MissionPatchIdProbe | null {
  return registeredPatchIdProbe;
}

/** 空结论（没有要判的交付 ⇒ 放行）。 */
export const EMPTY_LINEAGE_VERDICT: MissionLineageVerdict = {
  ok: true,
  violations: [],
  skipped: [],
  onMaster: [],
  onExternalHome: [],
};

/* ── 血统检查点的标记与「未过检查点」判定（@since mission_1797347877314_48 · R3）────────
 *
 * why 需要标记：检查点的形状只有 `{ at, note }` 两个字段（core 契约见 packages/task-engine），
 *   没有结构化的门标识 ⇒ 只能靠**行首标记**认「哪一条检查点记的是血统」。
 *   标记写在**写侧与读侧共用的一份**地方（本文件）：改了写侧忘了改读侧 ⇒
 *   重评路径认不出自己写的检查点 ⇒ 静默失效（最难查的一类 bug）。
 */

/**
 * 自动收尾路径留的血统检查点行首（写侧用；读侧认的是下面那份标记表）。
 *
 * why 单独一个常量：写侧（manager 的 noteDeliveryLineageOnSettle）直接用它拼检查点 ——
 *   写与读共用一份标记 ⇒ 改了文案不会把读侧认成别的检查点（静默失效的经典成因）。
 */
export const MISSION_LINEAGE_CHECKPOINT_PREFIX = '交付血统检查：';

/**
 * **「没判出来」**的留痕行首（@since task_1797530939138_3）。
 *
 * why 要与 `MISSION_LINEAGE_CHECKPOINT_PREFIX` 区分开：这一条**不是**「交付不在 master 血统上」
 *   的越线留痕 —— 它记的是「这次收尾**没判**血统」（守门未注入 / 守门抛错 / 探针判不了）。
 *   两者后果不同：越线留痕会让血统重评的 ② 血统门放行（自动关单路径适用）；
 *   「没判出来」**不构成**任何越线 ⇒ 不得被认成血统检查点。
 *
 * why 不得进 `MISSION_LINEAGE_CHECKPOINT_MARKERS`：那份标记表就是重评路径 ② 血统门的判据 ——
 *   把「没判出来」混进去 ⇒ 没判出血统的任务会被当成「卡在血统上」⇒ 自动关单路径被误开
 *   （判都没判就关单 = 绕过门禁）。本文件头说的正是「改了写侧忘了改读侧 ⇒ 静默失效」。
 */
export const MISSION_LINEAGE_UNDECIDED_CHECKPOINT_PREFIX = '交付血统未判：';

/**
 * 血统检查点的行首标记（写侧与读侧共用一份）。
 *
 * 四条分别对应：① 自动收尾时留的越线点名（manager 的 noteDeliveryLineageOnSettle）；
 * ② 关单被拒时留的越线点名（noteDeliveryLineage）；③ 血统重评自动关单的留痕；
 * ④ 血统重评关单被守门拒时的留痕。
 *
 * @since mission_1797356576012_7 · R4 修正：R3 写的第三条是「交付血统重评」，
 *   而写侧留痕的原文是「血统重评自动关单…」/「血统重评未能自动关单…」—— 两边对不上
 *   ⇒ 读侧认不出自己写的检查点。本文件头说的正是「改了写侧忘了改读侧 ⇒ 静默失效」，
 *   这里按写侧原文对齐（判定口径不变：命中的还是同一批血统留痕）。
 */
export const MISSION_LINEAGE_CHECKPOINT_MARKERS: readonly string[] = [
  MISSION_LINEAGE_CHECKPOINT_PREFIX,
  '交付血统越线',
  '血统重评自动关单',
  '血统重评未能自动关单',
];

/**
 * 这条检查点是不是「血统检查点」—— 即这条编组任务曾因「交付不在 master 血统上」被点名。
 *
 * why 有这个判据：自动关单只认「**唯一未过检查点是血统**」的那些任务
 * （见 manager.ts 的 reevaluateDeliveryLineage）—— 没有这条血统检查点，
 * 说明这条任务根本不是卡在血统上（它在等别的东西：人工复核 / 发版验证），不该被自动推进。
 */
export function isMissionLineageCheckpointNote(note: string): boolean {
  const value = note.trim();
  return MISSION_LINEAGE_CHECKPOINT_MARKERS.some((marker) => value.startsWith(marker));
}

/**
 * 挡着自动关单的一条「未过检查点」（命中了就是一条；没命中返回 null）。
 *
 * label = 挡住的是什么（人话，留痕用）；note = 检查点原文。
 */
export interface MissionBlockingCheckpoint {
  /** 这条检查点挡住的是什么（人话）。 */
  readonly label: string;
  /** 检查点原文。 */
  readonly note: string;
}

/**
 * 「未过检查点」的判定规则（@since mission_1797347877314_48 · R3）。
 *
 * why 要这份规则：自动关单的准入是「唯一未过检查点是血统」——
 *   撞上下面任何一条（需求门没裁定 / 角色任务失败没人处理 / 基础设施失败 / 零改动交付 /
 *   人工评审待办）都说明**还有一道门没过** ⇒ 自动关单就是绕过门禁 ⇒ 一律**行为完全不变**。
 *
 * why 靠行首标记而不是结构化字段：检查点的形状只有 `{ at, note }`（core 契约不扩字段）。
 *   规则表集中在这里（不散在调用点）—— 改一处就够，且每条都能指回它的写侧。
 */
const BLOCKING_CHECKPOINT_RULES: readonly {
  readonly label: string;
  readonly matches: (note: string) => boolean;
}[] = [
  // 需求门（requirement-gate.ts 的 decideRequirementGate 写的 checkpointNote）。
  { label: '需求门未过', matches: (note) => note.startsWith('[需求门') },
  // 角色任务失败检查点（core/mission/machine.ts 的 noteMissionTaskFailure）。
  {
    label: '角色任务失败未处理',
    matches: (note) => note.startsWith('角色任务 ') && note.includes('失败：'),
  },
  // 基础设施相位失败（stratix-gateway/service/mission-report.ts 的 holdMissionForInfrastructureFailure）。
  { label: '基础设施相位失败未处理', matches: (note) => note.includes('基础设施相位失败') },
  // 零改动交付（同一处的 zero_change 分支）。
  { label: '零改动交付未处理', matches: (note) => note.startsWith('零改动交付') },
  // 人工评审待办（自动重派超限 ⇒ 转人工评审；manager 的 reopenMission）。
  {
    label: '人工评审待办',
    matches: (note) => note.includes('转人工评审') || note.includes('自动重派已达上限'),
  },
];

/**
 * 找出挡着自动关单的那条「未过检查点」（没有 ⇒ null）。
 *
 * why 只报**第一条**：命中即停（不枚举）—— 调用方要的是「能不能自动关单」这个布尔，
 *   多报几条只是在留痕里加噪音。
 */
export function findBlockingCheckpointNote(
  checkpoints: readonly MissionCheckpoint[]
): MissionBlockingCheckpoint | null {
  for (const checkpoint of checkpoints) {
    const note = checkpoint.note.trim();
    if (note.length === 0) continue;
    for (const rule of BLOCKING_CHECKPOINT_RULES) {
      if (rule.matches(note)) return { label: rule.label, note };
    }
  }
  return null;
}

/* ── 默认守门登记处（组合根注入用）────────────────────────────────────────────
 *
 * why 是模块级而不是构造参数：mission manager 在两个组合根里构造（main-entry / gateway），
 *   而守门要的**证据与 git 探针住在服务侧**（task-service）—— 两者不在同一条构造链上，
 *   硬塞进构造参数就得改两个组合根（本次范围内不允许改）。
 * 登记处是**单一真相**：manager 优先用自己构造参数上的守门，缺省才问登记处；
 *   没登记 ⇒ 不设守门（行为与此前逐字一致）。
 */
let registeredLineageGuard: MissionDeliveryLineageGuard | null = null;

/** 登记默认守门（服务侧在拿到证据与探针之后登记；传 null = 撤下）。 */
export function setMissionDeliveryLineageGuard(guard: MissionDeliveryLineageGuard | null): void {
  registeredLineageGuard = guard;
}

/** 取默认守门（没登记 = null = 不设守门）。 */
export function getMissionDeliveryLineageGuard(): MissionDeliveryLineageGuard | null {
  return registeredLineageGuard;
}

/* ── supersede 证据的检查点通道（@since task_1798540112980_117 · R4）──────────
 *
 * why 走检查点通道而不是新账本 / 新命令面：supersede 证据（返修单 id + 合并提交）是
 *   **复核轨迹里的一句话事实**，而编组检查点本就是「事后可查的轨迹」
 *   （`stratix_mission_checkpoint` 是既有公开写口，父会话零新命令就能登记证据）。
 *   检查点形状只有 `{ at, note }`（core 契约不扩字段）⇒ 只能靠**行首标记**认
 *   「哪一条记的是取代证据」。标记写与读共用一份（本文件）—— 改了写侧忘了改读侧
 *   ⇒ 静默失效（本文件头警告的那一类 bug）。
 */

/** supersede 证据（「这份交付被哪条返修单取代、返修并回基线的合并提交是哪笔」）。 */
export interface MissionSupersedeEvidence {
  /** 取代旧交付的返修编组任务 id。 */
  readonly supersededByMissionId: string;
  /** 返修交付并回基线的合并提交（旧交付的实物由此进入基线血统）。 */
  readonly mergeCommit: string;
}

/** supersede 证据检查点的行首标记（写侧与读侧共用一份）。 */
export const MISSION_SUPERSEDE_CHECKPOINT_PREFIX = '交付取代证据：';

/**
 * 把一份 supersede 证据序列化成检查点行（**写侧**；文案即格式 ——
 *   读侧 parseSupersedeCheckpointNote 按同一份文案反解，改文案两边一起改）。
 */
export function formatSupersedeCheckpointNote(evidence: MissionSupersedeEvidence): string {
  return (
    `${MISSION_SUPERSEDE_CHECKPOINT_PREFIX}本单交付被返修编组任务 ${evidence.supersededByMissionId} ` +
    `取代，返修交付并回基线的合并提交为 ${evidence.mergeCommit}` +
    '（旧交付按 supersede 口径放行，旧单落正常终态）'
  );
}

/** 解析检查点行 → supersede 证据；不是取代证据行 / 字段残缺 ⇒ null（宽容，不抛）。 */
export function parseSupersedeCheckpointNote(note: string): MissionSupersedeEvidence | null {
  const value = note.trim();
  if (!value.startsWith(MISSION_SUPERSEDE_CHECKPOINT_PREFIX)) return null;
  const missionMatch = /被返修编组任务\s+(\S+)\s+取代/.exec(value);
  // 合并提交后常跟尾注「（…）」（canonical 文案自带）⇒ 字段在第一个空白或全角左括号处结束。
  const commitMatch = /合并提交为\s+([^\s（(]+)/.exec(value);
  const supersededByMissionId = missionMatch?.[1]?.trim() ?? '';
  const mergeCommit = commitMatch?.[1]?.trim() ?? '';
  if (supersededByMissionId.length === 0 || mergeCommit.length === 0) return null;
  return { supersededByMissionId, mergeCommit };
}

/**
 * 从一批编组的检查点收集 supersede 证据（纯函数，IO 由调用方注入轨迹）——
 *   生产读口的装配体：遍历各编组的检查点，按**检查点所属编组 id**（= 被取代的旧单）
 *   归一 —— 取代证据记在旧单自己的轨迹上（复核那次点名「本单被谁取代、合并提交是哪笔」），
 *   关单守门对旧单查自己的 id 即得。同键多条取最后一条 = 最新声明赢。
 */
export function collectSupersedeEvidence(
  missions: readonly {
    readonly id?: string;
    readonly checkpoints?: readonly MissionCheckpoint[];
  }[] | null
): Map<string, MissionSupersedeEvidence> {
  const collected = new Map<string, MissionSupersedeEvidence>();
  if (!missions) return collected; // 世界态读口没登记 / 读挂了 ⇒ 没有证据（fail closed）。
  for (const mission of missions) {
    if (!mission.id || mission.id.length === 0) continue;
    for (const checkpoint of mission.checkpoints ?? []) {
      const evidence = parseSupersedeCheckpointNote(checkpoint.note);
      if (evidence) collected.set(mission.id, evidence);
    }
  }
  return collected;
}

/**
 * supersede 放行道裁决（@since task_1798540112980_117 · R4，纯函数）——
 *   对守门点名的越线交付问取代证据：证据在案（替代单 id + 合并提交）且合并提交
 *   经复核探针判「在基线血统上」⇒ 摘出越线、记放行审计；其余照旧越线。
 *
 * why 放在 verdict 之后的**后置装配**（与素材落点 decideAssetLandingRelease 同款）：
 *   证据住在检查点通道里，守门闭包（evidence + probe）看不见它。判据只有一份：
 *   谁调它都同口径（manager 关单路 / 读面预检路同源）。
 *
 * why 双证：检查点声明（人写的）+ 合并提交图可达复核（git 事实）。声明可能编、
 *   提交可能错，只有锚定可复算事实的声明才够格把一条越线交付放成 done
 *   （SPEC 的「有…证据 ⇒ 放行」读作「证据在案**且经复核**」）。
 *
 * @param input.verdict 守门的血统判定（越线清单是待裁决的候选）。
 * @param input.missionId 正在关单的编组任务 id（= 被取代的旧单）—— 证据按它查。
 * @param input.evidence 被取代编组 id → 取代证据的台账；null/缺省 = 问模块级登记处的世界态读口。
 * @param input.mergeCommitProbe 合并提交复核探针；缺省问登记处；缺席 / 判不了 ⇒ 不放行
 *   （fail closed —— supersede 道整路缺席时判定行为与此前逐字一致）。
 */
export function decideSupersedeRelease(input: {
  readonly verdict: MissionLineageVerdict;
  readonly missionId: string;
  readonly evidence?: ReadonlyMap<string, MissionSupersedeEvidence> | null;
  readonly mergeCommitProbe?: MissionLineageProbe | null;
}): { readonly verdict: MissionLineageVerdict; readonly releases: readonly MissionLineageRelease[] } {
  const { verdict, missionId } = input;
  const table = input.evidence ?? collectSupersedeEvidence(readRegisteredMissionViews());
  const probe = input.mergeCommitProbe ?? getMissionMergeCommitProbe();
  // 证据缺席 / 探针缺席 / 该单不在证据表 ⇒ 放行道不生效（结论原样返回 = 照旧拒）。
  const items = table ?? [];
  if (items.size === 0 || !probe) return { verdict, releases: [] };
  const item = items.get(missionId) ?? null;
  if (!item) return { verdict, releases: [] };
  let result: MissionLineageProbeResult;
  try {
    result = probe(item.mergeCommit);
  } catch {
    result = 'unknown';
  }
  // 合并提交复核不过（off-master / unknown / 探针炸了）⇒ 不放行：声明的锚点锚不住
  //   可复算事实，证据不成立（绝不凭一句检查点放行越线交付）。
  if (result !== 'ancestor') return { verdict, releases: [] };
  const releases: MissionLineageRelease[] = verdict.violations.map((violation) => ({
    kind: 'supersede' as const,
    taskId: violation.taskId,
    commit: violation.commit,
    supersededByMissionId: item.supersededByMissionId,
    mergeCommit: item.mergeCommit,
  }));
  return {
    verdict: {
      ...verdict,
      ok: true,
      violations: [],
      releases: [...(verdict.releases ?? []), ...releases],
    },
    releases,
  };
}

/** 放行记录的审计串（关单留痕用：「哪条道、凭的是什么」逐条点名）。 */
export function describeMissionLineageReleases(releases: readonly MissionLineageRelease[]): string {
  if (releases.length === 0) return '';
  return releases
    .map((item) =>
      item.kind === 'patch-id'
        ? `任务 ${item.taskId} 的交付 commit ${item.commit} 不在基线血统上，但内容补丁与基线等价（patch-id 判据，rebase 后内容同）`
        : `任务 ${item.taskId} 的交付 commit ${item.commit} 已被返修编组任务 ${item.supersededByMissionId} 取代` +
          `（返修并回基线的合并提交 ${item.mergeCommit}，图可达复核成立）`
    )
    .join('；');
}

/* ── supersede 供给口的登记处（@since task_1798540112980_117 · R4）────────────
 *
 * 两台登记处各管一半：世界态编组视图读口（core 自己就能给：store.getState().missions，
 *   由 gateway 工具层接线）+ 合并提交复核探针（git IO，同层接线）——
 *   判据（decideSupersedeRelease）只有 core 这一份。都没登记 ⇒ 放行道整路缺席，
 *   判定行为与此前逐字一致（「非取代场景照旧红」的回归钉子钉的就是缺省路径）。
 */

/** 世界态编组视图读口（supersede 证据收集的输入源）。 */
export type MissionWorldMissionsReader = () => readonly {
  readonly id?: string;
  readonly checkpoints?: readonly MissionCheckpoint[];
}[];

let registeredWorldMissionsReader: MissionWorldMissionsReader | null = null;
let registeredMergeCommitProbe: MissionLineageProbe | null = null;

/** 登记世界态编组视图读口（gateway 工具层接线；传 null = 撤下）。 */
export function setMissionWorldMissionsReader(reader: MissionWorldMissionsReader | null): void {
  registeredWorldMissionsReader = reader;
}

/** 取世界态编组视图读口（没登记 = null = supersede 证据读不到 ⇒ 照旧拒）。 */
export function getMissionWorldMissionsReader(): MissionWorldMissionsReader | null {
  return registeredWorldMissionsReader;
}

/** 登记默认合并提交复核探针（gateway 工具层接线；传 null = 撤下）。 */
export function setMissionMergeCommitProbe(probe: MissionLineageProbe | null): void {
  registeredMergeCommitProbe = probe;
}

/**
 * 取默认合并提交复核探针（没登记 = null = 合并提交证不了图可达 ⇒ 相关放行道缺席，判定照旧拒）。
 *
 * 两处消费（@since task_1798560256867_5 起共享同一台）：supersede 放行道（返修并回提交复核）与
 *   血统重评的收割回执兜底（stratix_delivery_merge 记下的合并提交复核）—— 两者问的都是
 *   「这个合并提交是不是基线祖先」，同一台探针、同一张基线表，不另登记一台。
 */
export function getMissionMergeCommitProbe(): MissionLineageProbe | null {
  return registeredMergeCommitProbe;
}

/** 世界态读口的**安全取值**：没登记 / 抛错按「没有轨迹」处理（⇒ 放行道缺席，fail closed）。 */
function readRegisteredMissionViews():
  | readonly { readonly id?: string; readonly checkpoints?: readonly MissionCheckpoint[] }[]
  | null {
  const reader = registeredWorldMissionsReader;
  if (!reader) return null;
  try {
    return reader();
  } catch {
    return null;
  }
}

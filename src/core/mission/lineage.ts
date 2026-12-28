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
    violations.push({ taskId: item.taskId, commit, changedFiles: codeFiles });
  }

  return { ok: violations.length === 0, violations, skipped, onMaster, onExternalHome };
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

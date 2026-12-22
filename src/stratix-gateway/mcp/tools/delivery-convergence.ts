/**
 * 文件职责：**交付收敛（superseded）与跨链收编辅助判定**的判据与数据面
 *   （@since task_1797970009553_8）——
 *   ① 交付记录数据结构（{@link DeliveryConvergenceRecord}：任务号 / 编组归属 / 交付头 / 交付基点 /
 *      状态 / 完成时间）—— 收敛判据与辅助判定的**共同输入**；
 *   ② 同 mission 链的收敛判据（{@link computeSupersededBy}：链内**后完成**的交付接替前一条 ⇒
 *      旧记录 superseded_by=<新任务号>）；
 *   ③ 跨链收编的**辅助**判定（{@link computeAdoptionEvidence} + git 探针：
 *      patch-id 等价 / 内容级收编 / 同链兄弟已并回 / 合并台账记过并回）；
 *   ④ 任务→编组归属台账（`<dataDir>/delivery-mission-bindings.jsonl`）的读写口。
 *
 * why 判据是纯函数（与 core/needs-you/delivery-lineage.ts 同一纪律）：
 *   git 的事交给**可注入的探针**（{@link AdoptionGitProbe}），本模块只回答两个问题 ——
 *   「哪些交付接替了哪些」与「这些证据意味着什么」—— 两件事都是纯函数，可单测、可复算。
 *
 * 三条红线（不得放宽）：
 *   1. **不误标**：没有收编证据 ⇒ 保持 unmerged（历史记录一行口径都不改）；
 *   2. **不改正门**：本模块只产出辅助判定与收敛标记，不改 merge / delivery_merge 的任何行为；
 *   3. **判不了就说判不了**：git 不可用 / 台账读不动 / 提交不可达 ⇒ unknown，**不猜**。
 *
 * 收编证据的四类来源（判据各自独立，结论取最强的那一类）：
 *   - `patch_equivalent`：交付的每个提交在基线里都有**等价补丁**（`git cherry` 全为 '-'）
 *     —— cherry-pick / rebase 收编的典型形态（信封 head 永远不在血统上，只有补丁等价能认出它）；
 *   - `content_in_baseline`：交付改过的每个文件，其**交付版本**都出现在基线该文件的历史里
 *     （squash 并回 / 同功能重做的典型形态：补丁不同、内容同源）；
 *   - `same_mission_superseded` / `sibling_merged`：同 mission 链的链级证据；
 *   - `merge_ledger`：合并台账记过并回（stratix_delivery_merge 留下的账）。
 */

import { spawnSync } from 'child_process';
import { promises as fs } from 'fs';
import path from 'path';
import { StringDecoder } from 'string_decoder';

/** 任务→编组归属台账文件名（相对 dataDir）。 */
export const DELIVERY_MISSION_BINDINGS_FILE_NAME = 'delivery-mission-bindings.jsonl';

/** 归属台账条数上限（滚动：超了只留最近若干条 —— 落盘体积纪律，与合并台账同款）。 */
export const MAX_MISSION_BINDING_LINES = 2000;

/**
 * 一次调用里最多做多少次收编探针（每次探针要问 git —— 封顶，不给无界调用留口子）。
 *
 * why 取扫描窗口上限（200）而不是更小的数（@since task_1797973188431_16 续作修正）：
 *   探针封顶若小于候选条数 ⇒ **排在探不到的那部分条永远判不出收编** ⇒ 它们留在默认视图里
 *   当「真悬空」⇒ 收割核对还是要人工过一遍**已经被收编**的交付（本单要消灭的那件事）。
 *   真机 2026-12-23 实测：封顶 40 时 80 条候选里 36 条没探到，其中 15 条独立复核明明有强证据
 *   （漏标 15）—— 封顶直接变成了「判不全」。
 *   成本可控：探针在**补丁证据成立时早停**（只问一次 git），真机实测
 *   `git cherry` ≈ 3 ms、`git log --raw` ≈ 40 ms ⇒ 200 条最坏 ≈ 10 s、典型 ≈ 1 s。
 *   上界仍然在（探针次数不随数据量无界增长），且与扫描窗口同量级 —— 不给无界调用留口子。
 */
export const MAX_ADOPTION_PROBES = 200;

/** 收编探针的 git 超时（毫秒）—— 超时算「判不了」⇒ 如实报 unknown，不猜。 */
export const ADOPTION_GIT_TIMEOUT_MS = 10_000;

/** 工作区登记处（相对 dataDir）—— 取每条任务所在仓库的根（sourceRoot）。 */
const TASK_WORKSPACE_REGISTRY_RELATIVE_PATH = path.join('task-workspaces', 'registry.json');

/** 登记处流式扫描的读块大小（256 KiB —— 够快，又不至于把整份登记处读进内存）。 */
const REGISTRY_SCAN_CHUNK_BYTES = 256 * 1024;

/** 跨块边界的粘尾长度（一个 JSON 字符串值远小于此；超出按坏值处理，不猜）。 */
const REGISTRY_SCAN_CARRY_CHARS = 512;

/** 登记处里要找的那一对键（紧凑排版与缩进排版都吃）。 */
const REGISTRY_PAIR_PATTERN = /"(taskId|sourceRoot)"\s*:\s*"((?:[^"\\]|\\.)*)"/g;

// ============================================================================
// 交付记录数据结构
// ============================================================================

/**
 * 一条**交付记录**（收敛判据与辅助判定的共同输入形状）。
 *
 * why 单独一个形状（不直接吃 TaskResultEnvelope）：判据要**零 IO、可单测**，
 *   信封是 IO 面的产物 —— 两边用一份小结构对接，口径不漂。
 */
export interface DeliveryConvergenceRecord {
  /** 任务号。 */
  readonly taskId: string;
  /** 编组归属（mission id）；没有归属 ⇒ **不参与同链收敛**（不误标）。 */
  readonly missionId: string | null;
  /** 交付头（工作区分支末端提交）。 */
  readonly headCommit: string | null;
  /** 交付基点（交付分支的分叉点）。 */
  readonly baseCommit: string | null;
  /** 任务状态（completed / failed / cancelled）。 */
  readonly status: string;
  /** 完成时间（毫秒时间戳）；没有就 null（不编造时间）。 */
  readonly completedAt: number | null;
}

/** 信封里「没记下提交」的落法：字段存在但值是字符串 "null"。 */
const NULL_COMMIT = 'null';

/** 提交指称可判定：非空白、非 null、非字面量 "null"。 */
function isUsableCommit(value: string | null | undefined): value is string {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  return trimmed.length > 0 && trimmed.toLowerCase() !== NULL_COMMIT;
}

/**
 * 这条记录**有没有交付快照**（工作区分支长出过提交）。
 *
 * 口径与 core/needs-you/delivery-lineage.ts 的资格门同款：head / base 都是可判定的非空提交指称，
 * 且 head ≠ base（相等 = 分支从基点起没长过任何提交，没有「交付」可言）。
 */
export function hasDeliverySnapshot(record: DeliveryConvergenceRecord): boolean {
  if (!isUsableCommit(record.headCommit) || !isUsableCommit(record.baseCommit)) return false;
  return record.headCommit.trim() !== record.baseCommit.trim();
}

/** 完成时间排序键（没有时间的排最后 —— 不编造时间）。 */
function completionOrder(record: DeliveryConvergenceRecord): number {
  return record.completedAt ?? Number.MAX_SAFE_INTEGER;
}

/** 排序：完成时间升序；并列按任务号码位序（确定性 —— 同一份输入必得同一份结论）。 */
function compareByCompletion(left: DeliveryConvergenceRecord, right: DeliveryConvergenceRecord): number {
  const byTime = completionOrder(left) - completionOrder(right);
  if (byTime !== 0) return byTime;
  return left.taskId < right.taskId ? -1 : left.taskId > right.taskId ? 1 : 0;
}

/**
 * 这条**后来**的记录能不能接替 earlier（同 mission 链）。
 *
 * 三道门（缺一不可）：
 *   ① 状态是 completed —— **只有完成的交付才接替前一条**（失败的交付不是接替者）；
 *   ② 它自己**有交付快照**（head ≠ base）—— 没留下东西的交付接替不了谁；
 *   ③ 完成时间**严格晚于** earlier —— 判不出先后就不判（不猜）。
 */
function canSupersede(later: DeliveryConvergenceRecord, earlier: DeliveryConvergenceRecord): boolean {
  if (later.status !== 'completed') return false;
  if (!hasDeliverySnapshot(later)) return false;
  if (later.completedAt === null || earlier.completedAt === null) return false;
  return later.completedAt > earlier.completedAt;
}

/**
 * **同 mission 链的收敛判据**（纯函数、零 IO）：taskId → 接替它的任务号。
 *
 * 口径：同一个 missionId 的交付按完成时间排成一条链；链上每条交付被**链内第一条更晚完成、
 * 且自己留下了交付快照的 completed 交付**接替 ⇒ 旧记录 superseded_by=<新任务号>。
 *
 * 红线：
 *   - **没有编组归属的记录不参与**（missionId 为空 ⇒ 判不出同链 ⇒ 保持 unmerged）；
 *   - 判不出先后的（完成时间缺失 / 相同）**不判**（不猜）；
 *   - failed / cancelled 的交付**不被**当成接替者（它们没完成，不接替谁），
 *     但它们**可以**被后来的完成交付接替（失败的那次交付被重做后的那次顶掉）。
 *
 * why 纯函数：判据是产品口径的一部分，必须能被单测钉住，也必须能被复算（父会话复核同一份输入）。
 */
export function computeSupersededBy(
  records: readonly DeliveryConvergenceRecord[]
): ReadonlyMap<string, string> {
  const byMission = new Map<string, DeliveryConvergenceRecord[]>();
  for (const record of records) {
    const missionId = typeof record.missionId === 'string' ? record.missionId.trim() : '';
    if (missionId.length === 0) continue;
    if (!hasDeliverySnapshot(record)) continue;
    const bucket = byMission.get(missionId);
    if (bucket) bucket.push(record);
    else byMission.set(missionId, [record]);
  }
  const superseded = new Map<string, string>();
  for (const bucket of byMission.values()) {
    const ordered = [...bucket].sort(compareByCompletion);
    for (let index = 0; index < ordered.length; index += 1) {
      const record = ordered[index]!;
      const successor = ordered.slice(index + 1).find((later) => canSupersede(later, record));
      if (successor) superseded.set(record.taskId, successor.taskId);
    }
  }
  return superseded;
}

// ============================================================================
// 跨链收编的辅助判定
// ============================================================================

/** 收编证据的种类（每一类各自独立取证，结论取最强的那一类）。 */
export type AdoptionSignalKind =
  /** 交付的每个提交在基线里都有等价补丁（`git cherry` 全为 '-'）。 */
  | 'patch_equivalent'
  /** 交付改过的每个文件，其交付版本都出现在基线该文件的历史里。 */
  | 'content_in_baseline'
  /** 部分文件 / 部分提交有收编证据（不完整 —— 不能当强证据用）。 */
  | 'partial_content'
  /** 同 mission 链：被链内更晚完成的交付接替。 */
  | 'same_mission_superseded'
  /** 同 mission 链：链上另有交付已并回基线。 */
  | 'sibling_merged'
  /** 合并台账记过这个任务的并回。 */
  | 'merge_ledger';

/** 一条收编证据（带人话说明 —— 调用方看得懂，不必回查 git）。 */
export interface AdoptionSignal {
  readonly kind: AdoptionSignalKind;
  readonly detail: string;
}

/**
 * 收编判定的结论（五档，**没有「没被收编」这一档** ——
 *   我们判不出「一定没被收编」，只能判「本轮没找到证据」）。
 *
 * - `adopted`：**强证据** —— 交付内容整份已在基线里（补丁等价 或 内容级收编）；
 * - `partially_adopted`：部分收编（部分文件 / 部分提交有证据）—— 还要人看；
 * - `likely_adopted`：链级证据（同链接替 / 兄弟已并回 / 台账记过）—— 没有内容级证明；
 * - `no_evidence`：判得了、但本轮没找到收编证据（**不是**「没被收编」的断言）；
 * - `unknown`：判不了（git 不可用 / 台账读不动 / 提交不可达）。
 */
export type AdoptionVerdict =
  | 'adopted'
  | 'partially_adopted'
  | 'likely_adopted'
  | 'no_evidence'
  | 'unknown';

/** 收编辅助判定的结果（条目上挂的那份证据）。 */
export interface AdoptionEvidence {
  readonly verdict: AdoptionVerdict;
  readonly signals: readonly AdoptionSignal[];
}

/** git 探针给出的内容级收编事实（可注入 —— 单测不碰真仓）。 */
export interface AdoptionGitEvidence {
  /** 交付的每个提交在基线里都有等价补丁（null = 判不了）。 */
  readonly patchEquivalent: boolean | null;
  /** 交付改过的每个文件，其交付版本都在基线该文件的历史里（null = 判不了）。 */
  readonly contentAdopted: boolean | null;
  /** 部分文件 / 部分提交有证据（不完整）。 */
  readonly partial: boolean;
  /** 人话说明（判不了 / 判成了什么，一句话说清）。 */
  readonly detail: string;
  /** 本次实际核过的文件数（0 = 没核过）。 */
  readonly checkedFiles: number;
}

/** 收编探针的入参（一次问一条交付）。 */
export interface AdoptionProbeInput {
  /** 仓库根（任务工作区登记处里的 sourceRoot）。 */
  readonly repoRoot: string;
  /** 交付头提交。 */
  readonly headCommit: string;
  /** 交付基点提交（算交付自身 diff 用）。 */
  readonly baseCommit: string;
  /** 交付改过的文件（相对仓库根）。 */
  readonly files: readonly string[];
}

/** 收编探针：问 git「这份交付的内容还在不在基线里」；返回 null = 判不了。 */
export type AdoptionGitProbe = (input: AdoptionProbeInput) => AdoptionGitEvidence | null;

/** 辅助判定的输入（纯函数那一半）。 */
export interface AdoptionEvidenceInput {
  /** 同链接替者（taskId）；没有就 null。 */
  readonly supersededBy?: string | null;
  /** 同 mission 链里已并回基线的其它交付（任务号集合）。 */
  readonly mergedSiblingTaskIds?: ReadonlySet<string>;
  /** 合并台账记过并回的任务号集合。 */
  readonly mergeLedgerTaskIds?: ReadonlySet<string>;
  /** git 探针给出的内容级事实；null = 没探（判不了）。 */
  readonly git?: AdoptionGitEvidence | null;
}

/**
 * **收编辅助判定**（纯函数、零 IO）：把四类证据合成一个结论。
 *
 * why 结论取最强的一类而不是「全票通过」：证据之间不互相担保 ——
 *   链级证据（同链接替）证明不了内容进了基线，内容级证据证明不了同一条链 ——
 *   合成时只让**强证据**（内容级）升到 `adopted`，链级证据最多到 `likely_adopted`。
 *
 * 红线：`git` 判不了（null）且没有任何其它证据 ⇒ `unknown`（**不猜**）。
 */
export function computeAdoptionEvidence(input: AdoptionEvidenceInput): AdoptionEvidence {
  const signals: AdoptionSignal[] = [];
  let strong = false;
  let partial = false;
  let chain = false;

  const git = input.git ?? null;
  if (git) {
    if (git.patchEquivalent === true) {
      strong = true;
      signals.push({ kind: 'patch_equivalent', detail: '交付的每个提交在基线里都有等价补丁（cherry-pick / rebase 收编的典型形态）' });
    }
    if (git.contentAdopted === true) {
      strong = true;
      signals.push({ kind: 'content_in_baseline', detail: '交付改过的每个文件，其交付版本都出现在基线该文件的历史里（内容级收编）' });
    }
    if (git.partial) {
      partial = true;
      signals.push({ kind: 'partial_content', detail: git.detail });
    }
  }
  if (input.supersededBy) {
    chain = true;
    signals.push({ kind: 'same_mission_superseded', detail: `同 mission 链：被 ${input.supersededBy} 接替` });
  }
  const siblings = input.mergedSiblingTaskIds;
  if (siblings && siblings.size > 0) {
    chain = true;
    signals.push({
      kind: 'sibling_merged',
      detail: `同 mission 链上另有 ${siblings.size} 条交付已并回基线`,
    });
  }
  const ledger = input.mergeLedgerTaskIds;
  if (ledger && ledger.size > 0) {
    chain = true;
    signals.push({ kind: 'merge_ledger', detail: '合并台账记过这个任务的并回' });
  }

  if (strong) return { verdict: 'adopted', signals };
  if (partial) return { verdict: 'partially_adopted', signals };
  if (chain) return { verdict: 'likely_adopted', signals };
  if (git) return { verdict: 'no_evidence', signals };
  return { verdict: 'unknown', signals };
}

// ============================================================================
// git 探针（Node 侧实现）
// ============================================================================

/** 跑一次 git 的最小结果面（可注入 —— 单测用替身，不碰真仓）。 */
export interface GitRunner {
  (args: readonly string[], options: { readonly cwd: string; readonly timeoutMs: number }): {
    readonly code: number | null;
    readonly stdout: string;
    readonly stderr: string;
  };
}

/** 默认 git 运行口（spawnSync；超时 / 异常 ⇒ code=null ⇒ 判不了）。 */
const defaultGitRunner: GitRunner = (args, options) => {
  try {
    const result = spawnSync('git', [...args], {
      cwd: options.cwd,
      timeout: options.timeoutMs,
      maxBuffer: 16 * 1024 * 1024,
      windowsHide: true,
      encoding: 'utf8',
    });
    return {
      code: result.status ?? null,
      stdout: result.stdout ?? '',
      stderr: result.stderr ?? '',
    };
  } catch (error) {
    return { code: null, stdout: '', stderr: error instanceof Error ? error.message : String(error) };
  }
};

/** 解析 `git ls-tree <rev> -- <paths>` 的输出 → 路径 → blob sha。 */
function parseLsTree(stdout: string): Map<string, string> {
  const result = new Map<string, string>();
  for (const line of stdout.split('\n')) {
    if (line.trim().length === 0) continue;
    const tab = line.indexOf('\t');
    if (tab < 0) continue;
    const meta = line.slice(0, tab).split(/\s+/);
    const blob = meta[2];
    if (!blob) continue;
    result.set(line.slice(tab + 1), blob);
  }
  return result;
}

/** 解析 `git log --raw` 的输出 → 该文件历史上出现过的全部 blob sha。 */
function parseRawBlobs(stdout: string): Set<string> {
  const shas = new Set<string>();
  for (const line of stdout.split('\n')) {
    if (!line.startsWith(':')) continue;
    const parts = line.slice(1).split(/\s+/);
    if (parts.length < 4) continue;
    shas.add(parts[2]!);
    shas.add(parts[3]!);
  }
  return shas;
}

/**
 * 收编探针的 Node 实现（跑真 git）。
 *
 * 两道判据，各自独立：
 *   ① **patch-id 等价**（`git cherry <baseline> <head>`）：输出里每个提交行前缀 '-' ⇒
 *      该提交在基线里有等价补丁；全为 '-' ⇒ 整份交付的补丁都在基线里（cherry-pick / rebase 收编）。
 *      全为 '+' ⇒ 没有等价补丁；混着 ⇒ 部分（不完整证据）。
 *   ② **内容级收编**（`git ls-tree` + `git log --raw`）：交付改过的每个文件，
 *      其**交付版本**（blob）要么与基线 tip 上那份逐字相同，要么出现在基线该文件的历史里
 *      ⇒ 这份文件的内容进过主线（squash 并回 / 同功能重做的典型形态）。
 *
 * why 不做「反向套用」（`git apply --reverse --check`）当主判据：上下文演进后它会大量误报
 *   「不在基线里」——2026-12-23 真机实测 157 条里只有 35 条能反向套用，而内容级判据能认出 110 条；
 *   口径宁可保守到「部分证据」，也不把没进主线的交付说成进了。
 */
export function createGitAdoptionProbe(
  options: { readonly runGit?: GitRunner; readonly baseline?: string; readonly timeoutMs?: number } = {}
): AdoptionGitProbe {
  const runGit = options.runGit ?? defaultGitRunner;
  const baseline = options.baseline ?? 'origin/master';
  const timeoutMs = options.timeoutMs ?? ADOPTION_GIT_TIMEOUT_MS;
  return (input) => {
    const files = input.files.filter((file) => file.length > 0);
    if (files.length === 0) {
      return {
        patchEquivalent: null,
        contentAdopted: null,
        partial: false,
        detail: '这条交付没有改动清单（changes 为空）—— 内容级判不了',
        checkedFiles: 0,
      };
    }
    // ① patch-id 等价
    const cherry = runGit(['cherry', baseline, input.headCommit], { cwd: input.repoRoot, timeoutMs });
    let patchEquivalent: boolean | null = null;
    let partial = false;
    let patchDetail = '';
    if (cherry.code === 0) {
      const lines = cherry.stdout.split('\n').map((line) => line.trim()).filter((line) => line.length > 0);
      const minus = lines.filter((line) => line.startsWith('- ')).length;
      const plus = lines.filter((line) => line.startsWith('+ ')).length;
      if (lines.length === 0) {
        // head 的提交全在基线里（已经并回去了）—— 等价于「补丁都在基线里」。
        patchEquivalent = true;
        patchDetail = '交付的提交都已在基线里';
      } else if (minus > 0 && plus === 0) {
        patchEquivalent = true;
        patchDetail = '交付的每个提交在基线里都有等价补丁';
      } else if (minus > 0) {
        // 混合：有等价补丁的也有没有的 ⇒ 「每个提交都有等价补丁」这个问句的答案是**确定的否**
        //   （不是「判不了」）—— 报 false 是诚实值，partial 另开一档记「部分有」。
        patchEquivalent = false;
        partial = true;
        patchDetail = `交付的部分提交在基线里有等价补丁（${minus}/${lines.length}）`;
      } else {
        // 全是 '+' ⇒ 确定没有等价补丁（查过了，不是查不了）⇒ 报 false，不报 null。
        //   why 不报 null（@since task_1797973188431_16 续作修正）：null 在本接口的口径里是
        //   「判不了」（git 跑不通 / 提交不可达）。把「查过了、没有」说成「判不了」，
        //   会让调用方把一条**已判否**的记录当成待查 —— 证据面的谎。
        patchEquivalent = false;
        patchDetail = '交付的提交在基线里没有等价补丁';
      }
    } else {
      patchDetail = `补丁等价判不了（git cherry 退出码 ${String(cherry.code)}）`;
    }
    // ② 内容级收编 —— **补丁证据已成立就早停**（@since task_1797973188431_16 续作修正）：
    //   「每个提交在基线里都有等价补丁」本身就是强证据（整份交付已被收编），内容级那条是**冗余**的；
    //   而它是最贵的一步（`git log --raw` 要走该文件在基线上的整段历史，真机实测 ≈ 40 ms，
    //   而 `git cherry` ≈ 3 ms）⇒ 早停把典型探针成本压到 1/10。
    //   why 不改判定口径：内容级判定的**结论**（verdict=adopted）在早停前后**一致** ——
    //   早停只是不重复取证，不是放松取证。
    if (patchEquivalent === true) {
      return {
        patchEquivalent: true,
        contentAdopted: null,
        partial: false,
        detail: `${patchDetail}（补丁等价已成立，内容级复核早停 —— 冗余取证不重复做）`,
        checkedFiles: 0,
      };
    }
    const headTree = runGit(['ls-tree', input.headCommit, '--', ...files], { cwd: input.repoRoot, timeoutMs });
    const tipTree = runGit(['ls-tree', baseline, '--', ...files], { cwd: input.repoRoot, timeoutMs });
    const history = runGit(
      ['log', '--raw', '--no-abbrev', '--format=%H', baseline, '--', ...files],
      { cwd: input.repoRoot, timeoutMs }
    );
    let contentAdopted: boolean | null = null;
    let contentDetail = '';
    let adoptedCount = 0;
    let checked = 0;
    if (headTree.code === 0 && tipTree.code === 0 && history.code === 0) {
      const delivery = parseLsTree(headTree.stdout);
      const tip = parseLsTree(tipTree.stdout);
      const historyBlobs = parseRawBlobs(history.stdout);
      for (const file of files) {
        const blob = delivery.get(file);
        if (!blob) continue;
        checked += 1;
        const tipBlob = tip.get(file);
        if (tipBlob === blob) {
          adoptedCount += 1;
          continue;
        }
        if (tipBlob !== undefined && historyBlobs.has(blob)) {
          adoptedCount += 1;
          continue;
        }
      }
      if (checked === 0) {
        contentAdopted = null;
        contentDetail = '交付改过的文件在交付树里找不到（判不了）';
      } else if (adoptedCount === checked) {
        contentAdopted = true;
        contentDetail = '交付改过的每个文件，其交付版本都在基线该文件的历史里';
      } else if (adoptedCount > 0) {
        contentAdopted = false;
        partial = true;
        contentDetail = `部分文件的内容在基线里（${adoptedCount}/${checked}）`;
      } else {
        contentAdopted = false;
        contentDetail = '交付改过的文件在基线里都不是交付时的版本';
      }
    } else {
      contentDetail = '内容级判不了（ls-tree / log 跑不通）';
    }
    const detail = [patchDetail, contentDetail].filter((item) => item.length > 0).join('；');
    return { patchEquivalent, contentAdopted, partial, detail, checkedFiles: checked };
  };
}

// ============================================================================
// 归属台账（任务 → 编组）与工作区登记处
// ============================================================================

/** 归属台账的一条事实。 */
export interface MissionBindingFact {
  readonly taskId: string;
  readonly missionId: string;
  /** 记账时刻（毫秒时间戳）。 */
  readonly at: number;
  /** 副本归属（缺省 = 默认沙盒）。 */
  readonly instanceId?: string | null;
}

/** 归属台账的读面（三态，与合并台账同款纪律）。 */
export interface MissionBindingLedgerView {
  /** ok = 读到了；missing = 还没有台账（= 从没记过归属）；degraded = 读不动 / 整档坏。 */
  readonly state: 'ok' | 'missing' | 'degraded';
  /** taskId → missionId（同任务多行取 at 最新的一条）。 */
  readonly bindings: ReadonlyMap<string, string>;
  /** 跳过的坏行数。 */
  readonly ignoredLines: number;
}

/** 归属台账的绝对路径。 */
export function deliveryMissionBindingsPath(dataDir: string): string {
  return path.join(dataDir, DELIVERY_MISSION_BINDINGS_FILE_NAME);
}

/** 一行台账 → 有效事实；不合格 ⇒ null（调用方跳过计数，不掀翻整个读口）。 */
function toBindingFact(parsed: unknown): MissionBindingFact | null {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const record = parsed as {
    readonly kind?: unknown;
    readonly taskId?: unknown;
    readonly missionId?: unknown;
    readonly at?: unknown;
    readonly instanceId?: unknown;
  };
  if (record.kind !== undefined && record.kind !== 'delivery_mission_binding') return null;
  if (typeof record.taskId !== 'string' || record.taskId.trim().length === 0) return null;
  if (typeof record.missionId !== 'string' || record.missionId.trim().length === 0) return null;
  if (typeof record.at !== 'number' || !Number.isFinite(record.at)) return null;
  return {
    taskId: record.taskId.trim(),
    missionId: record.missionId.trim(),
    at: record.at,
    instanceId: typeof record.instanceId === 'string' ? record.instanceId : null,
  };
}

/**
 * 读归属台账（**只读**）：taskId → missionId。
 *
 * 纪律与合并台账同款：缺文件 = missing（没记过归属 = 不排除谁）；读不动 / 整档坏 = degraded
 *   （空集降级，照旧按分支实况报 —— 判不了 ≠ 判没了）；坏行跳过并计数。
 */
export async function readMissionBindingLedger(dataDir: string): Promise<MissionBindingLedgerView> {
  let raw: string;
  try {
    raw = await fs.readFile(deliveryMissionBindingsPath(dataDir), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { state: 'missing', bindings: new Map(), ignoredLines: 0 };
    }
    return { state: 'degraded', bindings: new Map(), ignoredLines: 0 };
  }
  const bindings = new Map<string, { missionId: string; at: number }>();
  let ignoredLines = 0;
  for (const line of raw.split('\n')) {
    if (line.trim().length === 0) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      ignoredLines += 1;
      continue;
    }
    const fact = toBindingFact(parsed);
    if (!fact) {
      ignoredLines += 1;
      continue;
    }
    const previous = bindings.get(fact.taskId);
    if (!previous || previous.at <= fact.at) bindings.set(fact.taskId, { missionId: fact.missionId, at: fact.at });
  }
  if (bindings.size === 0 && ignoredLines > 0) {
    return { state: 'degraded', bindings: new Map(), ignoredLines };
  }
  return {
    state: 'ok',
    bindings: new Map([...bindings.entries()].map(([taskId, value]) => [taskId, value.missionId])),
    ignoredLines,
  };
}

/**
 * 追加一条归属事实（**只追加**；超上限整档重写只留最近若干行）。
 *
 * why 落盘而不是只留内存：归属事实要跨重启活（重启后同链收敛还得认得出），
 *   而内存态重启即丢 ⇒ 一次重启就退回「全部认不出链」。
 */
export async function appendMissionBinding(dataDir: string, fact: MissionBindingFact): Promise<void> {
  const target = deliveryMissionBindingsPath(dataDir);
  const line = `${JSON.stringify({
    kind: 'delivery_mission_binding',
    at: fact.at,
    taskId: fact.taskId,
    missionId: fact.missionId,
    ...(fact.instanceId ? { instanceId: fact.instanceId } : {}),
  })}\n`;
  let existing = '';
  try {
    existing = await fs.readFile(target, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  const lines = existing.split('\n').filter((item) => item.trim().length > 0);
  const next = [...lines, line.trim()];
  if (next.length <= MAX_MISSION_BINDING_LINES) {
    await fs.appendFile(target, line, { encoding: 'utf8', flag: 'a' });
    return;
  }
  const kept = next.slice(next.length - MAX_MISSION_BINDING_LINES);
  await fs.writeFile(target, `${kept.join('\n')}\n`, { encoding: 'utf8' });
}

/**
 * 读工作区登记处里的**仓库根**（taskId → sourceRoot）。
 *
 * why 需要它：收编判定要问 git「这份交付的内容还在不在基线里」，而 git 得在**那个仓**里跑；
 *   任务工作区被回收后目录是空的（只剩 execution/），worktree 路径不再可用 ——
 *   登记处里的 sourceRoot 才是活着的那个仓的根。
 *
 * why **流式扫描**而不是整份读进来再 JSON.parse（@since task_1797973188431_16 续作修正）：
 *   登记处是**无界增长**的运行期文件 —— 真机 2026-12-23 实测已达 **72 MB / 数千条目**。
 *   整份 readFile + JSON.parse 一次要吃掉几百 MB 堆（整份 JSON 对象图常驻到 GC），
 *   而本读口**只需要 taskId → sourceRoot** 这一对字段 ⇒ 改成**按块流式扫**：
 *   - 内存有界（只留一个读块 + 一小段粘尾），不随登记处增长；
 *   - 只认 `"taskId"` 与 `"sourceRoot"` 两个键（紧凑排版与缩进排版都吃），
 *     不解析整个 JSON ⇒ 解析成本与登记处**条目数**脱钩；
 *   - 支持**早停**：调用方只关心本轮要探的那几十条 ⇒ 扫到就停，不读后半份。
 *
 * why 配对规则是「最近的 taskId 配最近的 sourceRoot」：登记处由 JSON.stringify 写出，
 *   每条条目里 taskId 在 sourceRoot 之前 ⇒ 顺序即配对；遇到没有 taskId 的 sourceRoot
 *   （脏条目）直接跳过，**不猜**（宁可少一条收编证据，也不把别的仓配错）。
 *
 * 读不动 / 没有这一条 ⇒ 空集（调用方据此报「判不了」，不猜）。
 *
 * @param wanted 只关心这些任务号时传（早停用）；缺省 = 全量扫描。
 */
export async function readWorkspaceSourceRoots(
  dataDir: string,
  wanted?: ReadonlySet<string>,
): Promise<ReadonlyMap<string, string>> {
  const filePath = path.join(dataDir, TASK_WORKSPACE_REGISTRY_RELATIVE_PATH);
  const signature = await registrySignature(filePath);
  const cached = sourceRootsCache.get(filePath);
  // 缓存命中且**覆盖了要的全部任务号** ⇒ 直接复用（登记处没变过）。
  if (cached && cached.signature === signature && coversAll(cached.roots, wanted)) {
    return cached.roots;
  }
  let scan: SourceRootScanResult;
  try {
    scan = await scanWorkspaceSourceRoots(filePath, wanted);
  } catch {
    return new Map();
  }
  // 只有**扫到文件尾**的结果才是全量（可缓存）；早停的结果是残缺的，**不进缓存**
  //   （进了缓存就会把残缺结果当全量用 —— 后一轮全量查询只拿到半份，静默漏条目）。
  if (scan.complete) {
    cacheSourceRoots(filePath, { signature, roots: scan.roots });
  }
  return scan.roots;
}

/**
 * 这份结果覆盖了要的全部任务号吗（缓存能不能直接复用）。
 *
 * why 缺省（不带 wanted）恒真：全量结果当然覆盖「全部」—— 但缺省时缓存只可能来自
 *   全量扫描（早停的那份不进缓存），所以恒真成立。
 */
function coversAll(
  roots: ReadonlyMap<string, string>,
  wanted?: ReadonlySet<string>,
): boolean {
  if (!wanted || wanted.size === 0) return true;
  for (const taskId of wanted) {
    if (!roots.has(taskId)) return false;
  }
  return true;
}

/** 登记处的一次签名（mtime + size）—— 登记处没动就复用上次扫出来的结果。 */
async function registrySignature(filePath: string): Promise<string> {
  try {
    const stat = await fs.stat(filePath);
    return `${stat.mtimeMs}:${stat.size}`;
  } catch {
    return 'missing';
  }
}

/** 一次登记处扫描的缓存项（按文件路径存；登记处换了内容签名就变 ⇒ 自动失效）。 */
interface SourceRootsCacheEntry {
  readonly signature: string;
  readonly roots: ReadonlyMap<string, string>;
}

/** 登记处扫描结果缓存的条目上限（进程内缓存不许无界长 —— 内存纪律）。 */
const MAX_SOURCE_ROOTS_CACHE_ENTRIES = 4;

/** 登记处扫描结果缓存（进程内、有界：按文件路径存，超上限淘汰最旧的一条）。 */
const sourceRootsCache = new Map<string, SourceRootsCacheEntry>();

/** 写缓存（超上限就淘汰最旧的一条 —— Map 的插入序 = 时间序）。 */
function cacheSourceRoots(filePath: string, entry: SourceRootsCacheEntry): void {
  sourceRootsCache.delete(filePath);
  sourceRootsCache.set(filePath, entry);
  while (sourceRootsCache.size > MAX_SOURCE_ROOTS_CACHE_ENTRIES) {
    const oldest = sourceRootsCache.keys().next();
    if (oldest.done) break;
    sourceRootsCache.delete(oldest.value);
  }
}

/** 一次流式扫描的结果（取到的映射 + 是否扫到了文件尾）。 */
interface SourceRootScanResult {
  readonly roots: ReadonlyMap<string, string>;
  /** true = 读到了文件尾（这份结果是全量，可缓存）；false = 早停（残缺，不可缓存）。 */
  readonly complete: boolean;
}

/** 流式扫描登记处，取出 taskId → sourceRoot（早停：要的都拿到了就停）。 */
async function scanWorkspaceSourceRoots(
  filePath: string,
  wanted?: ReadonlySet<string>,
): Promise<SourceRootScanResult> {
  const roots = new Map<string, string>();
  const handle = await fs.open(filePath, 'r');
  const decoder = new StringDecoder('utf8');
  const buffer = Buffer.allocUnsafe(REGISTRY_SCAN_CHUNK_BYTES);
  let carry = '';
  let pendingTaskId: string | null = null;
  try {
    for (;;) {
      const { bytesRead } = await handle.read(buffer, 0, REGISTRY_SCAN_CHUNK_BYTES, null);
      if (bytesRead === 0) break;
      carry += decoder.write(buffer.subarray(0, bytesRead));
      const done = scanSourceRootPairs(carry, roots, pendingTaskId, wanted);
      pendingTaskId = done.pendingTaskId;
      if (done.complete) return { roots, complete: false };
      // 只留一小段粘尾：跨块边界的匹配下一轮还能接上。
      carry = carry.slice(-REGISTRY_SCAN_CARRY_CHARS);
    }
    carry += decoder.end();
    scanSourceRootPairs(carry, roots, pendingTaskId, wanted);
  } finally {
    await handle.close();
  }
  return { roots, complete: true };
}

/** 一轮扫描的结果（新的待配对 taskId + 是否早停完成）。 */
interface SourceRootScanState {
  readonly pendingTaskId: string | null;
  readonly complete: boolean;
}

/**
 * 在一段文本里扫出 taskId / sourceRoot 的配对（紧凑与缩进排版都吃）。
 *
 * why 用正则扫而不是解析 JSON：登记处有几十 MB，解析整份 JSON 的代价与条目数成正比；
 *   这里只找两个键，代价与**字节数**成正比且不建对象图。
 */
function scanSourceRootPairs(
  text: string,
  roots: Map<string, string>,
  pendingTaskId: string | null,
  wanted?: ReadonlySet<string>,
): SourceRootScanState {
  const pattern = new RegExp(REGISTRY_PAIR_PATTERN.source, 'g');
  let taskId = pendingTaskId;
  let complete = false;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    if (match[1] === 'taskId') {
      const value = decodeJsonStringContent(match[2]);
      if (value !== null) taskId = value;
      continue;
    }
    if (taskId === null) continue;
    const value = decodeJsonStringContent(match[2]);
    if (value === null) continue;
    roots.set(taskId, value);
    taskId = null;
    if (wanted && wanted.size > 0 && coversAll(roots, wanted)) {
      complete = true;
      break;
    }
  }
  return { pendingTaskId: taskId, complete };
}

/** JSON 字符串字面量的内容（去转义）；解不开 ⇒ null（坏值不猜）。 */
function decodeJsonStringContent(raw: string): string | null {
  try {
    const value = JSON.parse(`"${raw}"`) as unknown;
    return typeof value === 'string' && value.length > 0 ? value : null;
  } catch {
    return null;
  }
}

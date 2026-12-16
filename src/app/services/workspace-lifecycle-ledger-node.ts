/**
 * 文件职责：**工作区生命周期的落账适配**（SAC W2 交付一后半）—— 把
 *   `src/core/workspace/workspace-lifecycle.ts` 的四态迁移落到
 *   `<dataDir>/workspaces/state.json`（持久化风格沿用 task-workspaces 登记处：JSON +
 *   临时文件 rename 原子写；每 taskId 至多一条当前记录）。
 *
 * 三个钩子（都是**不抛错**的 fire-and-forget 记账：落账失败只记日志，绝不绑架既有路径 ——
 *   与 ledger-projection-service 的 no-throw 纪律同一理由）：
 *   - `ledgerWorkspaceClaimed`  ：认领建 worktree（prepare 成功）⇒ active；登记处里该任务
 *     上一轮是 archived ⇒ 返修重开 ⇒ restored；其余旧态（stale active / destroyed 后重领）
 *     按全新一轮强制重开 active（历史留痕，绝不静默丢）。
 *   - `ledgerWorkspaceArchived` ：archiveReworkWorkspace 归档成功 ⇒ archived（门禁与评审两个
 *     调用点共用这一个函数，钩子挂一处盖两边）。登记处无记录的存量工作区也建 archived 初始
 *     记录 —— 存量资产从此进账，gc 才看得见。
 *   - `ledgerWorkspaceDestroyed`：settle 删盘成功（登记处 recycled）⇒ destroyed。这是既有删盘
 *     路径的事后记账，不是新的删盘决策 —— 「destroyed 才删盘」的铁律不在这里改写历史。
 *
 * 并发：同进程的 read-modify-write 经模块级 promise 链串行（登记处 mutate 同一手法）；
 *   跨进程只有引擎一个写者，gc 脚本独立跑、写前整份重读。
 *
 * @since SAC W2。
 */

import { promises as fs } from 'fs';
import path from 'path';

import {
  transitionWorkspace,
  type WorkspaceRecord,
  type WorkspaceState,
} from '../../core/workspace/workspace-lifecycle';

/** 账本文件版本（形状变更才 +1；读侧对别的版本判废）。 */
export const WORKSPACE_LEDGER_VERSION = 1 as const;

/** 账本里的一条记录：合同 WorkspaceRecord + 有界的迁移轨迹（轨迹进账本，见文件头）。 */
export type WorkspaceLedgerEntry = WorkspaceRecord & {
  /** 迁移轨迹（最新在后，上限 10 条，超出丢最旧 —— 有界，不随轮次无限增长）。 */
  readonly history?: readonly string[];
};

export interface WorkspaceLedgerFile {
  readonly version: typeof WORKSPACE_LEDGER_VERSION;
  readonly records: readonly WorkspaceLedgerEntry[];
}

const EMPTY_LEDGER: WorkspaceLedgerFile = { version: WORKSPACE_LEDGER_VERSION, records: [] };
/** 单条记录的轨迹上限（正常一轮 ≤ 5 次迁移；10 是纯防御值）。 */
const HISTORY_MAX = 10;

/** 账本文件路径（gc 脚本与测试共用同一推导，不各写一份）。 */
export function workspaceLedgerPath(dataDir: string): string {
  return path.join(dataDir, 'workspaces', 'state.json');
}

export class WorkspaceLedgerCorruptError extends Error {}

/** 读取账本：缺席 = 空账本（首次落账前的常态）；形状非法抛错（绝不静默当空覆盖真数据）。 */
export async function readWorkspaceLedger(dataDir: string): Promise<readonly WorkspaceLedgerEntry[]> {
  let raw: string;
  try {
    raw = await fs.readFile(workspaceLedgerPath(dataDir), 'utf8');
  } catch (error) {
    // ENOENT = 账本还没建（常态）；ENOTDIR = `<dataDir>/workspaces` 是个**文件**
    //   （真机上 `workspaces.json` 是实例注册表，与本账本同名不同物）⇒ 同样按「账本缺席」处理，
    //   不让读口为一个不存在分域的账本抛错。
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return EMPTY_LEDGER.records;
    throw error;
  }
  const parsed = JSON.parse(raw) as Partial<WorkspaceLedgerFile>;
  if (
    parsed.version !== WORKSPACE_LEDGER_VERSION ||
    !Array.isArray(parsed.records) ||
    parsed.records.some(
      (item) =>
        item === null ||
        typeof item !== 'object' ||
        typeof (item as WorkspaceLedgerEntry).taskId !== 'string' ||
        typeof (item as WorkspaceLedgerEntry).state !== 'string'
    )
  ) {
    throw new WorkspaceLedgerCorruptError(`工作区账本形状非法：${workspaceLedgerPath(dataDir)}`);
  }
  return parsed.records as readonly WorkspaceLedgerEntry[];
}

async function writeLedger(dataDir: string, records: readonly WorkspaceLedgerEntry[]): Promise<void> {
  const filePath = workspaceLedgerPath(dataDir);
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const temporary = `${filePath}.${process.pid}.${Math.random().toString(16).slice(2)}.tmp`;
  await fs.writeFile(temporary, `${JSON.stringify({ version: WORKSPACE_LEDGER_VERSION, records }, null, 2)}\n`, 'utf8');
  await fs.rename(temporary, filePath);
}

// 同进程 read-modify-write 串行（登记处 mutate 同一手法；写者只有引擎一个）。
let chain: Promise<unknown> = Promise.resolve();
const serialize = <T>(operation: () => Promise<T>): Promise<T> => {
  const result = chain.then(operation, operation);
  chain = result.then(() => undefined, () => undefined);
  return result;
};

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isoOf(ms: number): string {
  const date = new Date(ms);
  return Number.isNaN(date.getTime()) ? String(ms) : date.toISOString();
}

/** 追一条轨迹（有界：超出丢最旧）；`forced` 标记不合状态机的强制重开（如实留痕，不冒充合法迁移）。 */
function withHistory(
  entry: WorkspaceLedgerEntry,
  from: WorkspaceState | null,
  line: string,
): WorkspaceLedgerEntry {
  const stamp = isoOf(entry.updatedAt);
  const row = from === null ? `${stamp} ${line}` : `${stamp} ${from}→${line}`;
  const history = [...(entry.history ?? []), row].slice(-HISTORY_MAX);
  return { ...entry, history };
}

/** 三类钩子共用的 read-modify-write：拿到现有记录 → 策略给新记录（null = 如实不动）→ 整份原子写回。 */
async function mutateLedger(
  dataDir: string,
  taskId: string,
  policy: (existing: WorkspaceLedgerEntry | null) => WorkspaceLedgerEntry | null,
  logger: (line: string) => void,
  label: string,
): Promise<WorkspaceLedgerEntry | null> {
  return serialize(async () => {
    try {
      const records = await readWorkspaceLedger(dataDir);
      const existing = records.find((item) => item.taskId === taskId) ?? null;
      const next = policy(existing);
      if (next === null) return null;
      const recordsNext = existing === null
        ? [...records, next]
        : records.map((item) => (item.taskId === taskId ? next : item));
      await writeLedger(dataDir, recordsNext);
      return next;
    } catch (error) {
      // no-throw 纪律：落账失败不绑架认领 / 归档 / 回收路径，如实留一条日志。
      logger(`[workspace-ledger] ${label}落账失败（${taskId}）：${describe(error)}`);
      return null;
    }
  });
}

/** 认领建 worktree 的落账（prepare 成功后调；返回落账后的记录，失败 / 拒绝 = null）。 */
export function ledgerWorkspaceClaimed(
  dataDir: string,
  claim: { readonly taskId: string; readonly path: string; readonly branch: string; readonly baseCommit: string },
  logger: (line: string) => void,
): Promise<WorkspaceLedgerEntry | null> {
  return mutateLedger(
    dataDir,
    claim.taskId,
    (existing) => {
      if (!existing) {
        // 首次认领：直接造 active 初始记录（初始创建不是迁移，不走 transitionWorkspace）。
        return withHistory(
          {
            taskId: claim.taskId, path: claim.path, branch: claim.branch,
            baseCommit: claim.baseCommit, state: 'active', updatedAt: Date.now(),
          },
          null,
          'active（认领建账）',
        );
      }
      if (existing.state === 'archived') {
        // 返修重开：archived → restored（合法迁移），落点换成新一轮的工作区路径 / 分支 / 基点。
        const moved = transitionWorkspace(
          { ...existing, path: claim.path, branch: claim.branch, baseCommit: claim.baseCommit },
          'restored',
        );
        return moved === null ? null : withHistory(moved, 'archived', `restored（返修重开 @ ${claim.path}）`);
      }
      // 其余旧态（上轮 active/destroyed 的 stale 记录）≠ 合法迁移：按全新一轮强制重开，历史留痕。
      const restarted: WorkspaceLedgerEntry = withHistory(
        {
          taskId: claim.taskId, path: claim.path, branch: claim.branch,
          baseCommit: claim.baseCommit, state: 'active', updatedAt: Date.now(),
        },
        existing.state,
        `active（重新认领，旧记录 state=${existing.state} 强制重开）`,
      );
      return restarted;
    },
    logger,
    '认领',
  );
}

/** 归档的落账（archiveReworkWorkspace 的 move + 登记处更新都成功后调）。 */
export function ledgerWorkspaceArchived(
  dataDir: string,
  archived: { readonly taskId: string; readonly path: string; readonly branch: string; readonly baseCommit: string },
  logger: (line: string) => void,
): Promise<WorkspaceLedgerEntry | null> {
  return mutateLedger(
    dataDir,
    archived.taskId,
    (existing) => {
      if (!existing) {
        // 存量工作区（账本之前没有它）被归档：建 archived 初始记录 —— 从此进账，gc 才看得见。
        return withHistory(
          {
            taskId: archived.taskId, path: archived.path, branch: archived.branch,
            baseCommit: archived.baseCommit, state: 'archived', updatedAt: Date.now(),
          },
          null,
          'archived（存量归档补账）',
        );
      }
      const moved = transitionWorkspace({ ...existing, path: archived.path }, 'archived');
      if (moved === null) {
        logger(`[workspace-ledger] ${archived.taskId} 的归档迁移非法（当前 ${existing.state} → archived），账本如实不动`);
        return null;
      }
      return withHistory(moved, existing.state, `archived（返修归档 @ ${archived.path}）`);
    },
    logger,
    '归档',
  );
}

/**
 * 对账判死的落账（跨重启对账用；@since task_1797399463686_10）。
 *
 * 语义：台账里那条 `active` / `restored` 记录对应的任务已经不在了
 *   （名册里没有在途任务）、worker 进程也不在、工作区没有干活痕迹
 *   ⇒ 那条工作区**不再在用** ⇒ 按既有状态机迁到 `archived`（现场留着，
 *   删盘归既有 reclaim 通道，本条只管「不再在途」）。
 *
 * why 迁 `archived` 而不是 `destroyed`：`destroyed` 的语义是「盘已删」
 *   （见文件头与 core/workspace/workspace-lifecycle.ts）—— 本单不删盘，
 *   写 `destroyed` 会让 gc 脚本按「账本 destroyed 但目录还在」把现场删掉，
 *   那是本单明确不做的事（只对账 + 留痕 + 可回收清单）。
 *
 * 幂等：已经是 `archived` / `destroyed` 的记录 ⇒ 如实不动（不重复迁移、不报错）。
 * 非法迁移 ⇒ 返回 null 并记日志（同 `ledgerWorkspaceArchived` 的口径）。
 */
export function ledgerWorkspaceReconciled(
  dataDir: string,
  target: { readonly taskId: string; readonly path: string; readonly branch: string; readonly baseCommit: string },
  reason: string,
  logger: (line: string) => void,
): Promise<WorkspaceLedgerEntry | null> {
  return mutateLedger(
    dataDir,
    target.taskId,
    (existing) => {
      if (!existing) return null; // 台账里没有这条 ⇒ 没建过账，如实不动。
      if (existing.state !== 'active' && existing.state !== 'restored') {
        logger(
          `[workspace-ledger] ${target.taskId} 的对账判死跳过（当前 ${existing.state}，不再在途）`
        );
        return null;
      }
      const moved = transitionWorkspace(
        { ...existing, path: target.path, branch: target.branch, baseCommit: target.baseCommit },
        'archived',
      );
      if (moved === null) {
        logger(`[workspace-ledger] ${target.taskId} 的对账判死迁移非法（当前 ${existing.state} → archived），账本如实不动`);
        return null;
      }
      return withHistory(moved, existing.state, `archived（对账判死：${reason}）`);
    },
    logger,
    '对账判死',
  );
}

/** 删盘的事后记账（settle 删盘成功后调；登记处无记录 = 没建过账，如实不动）。 */
export function ledgerWorkspaceDestroyed(
  dataDir: string,
  taskId: string,
  logger: (line: string) => void,
): Promise<WorkspaceLedgerEntry | null> {
  return mutateLedger(
    dataDir,
    taskId,
    (existing) => {
      if (!existing) return null;
      const moved = transitionWorkspace(existing, 'destroyed');
      if (moved === null) {
        logger(`[workspace-ledger] ${taskId} 的销毁迁移非法（当前 ${existing.state} → destroyed），账本如实不动`);
        return null;
      }
      return withHistory(moved, existing.state, 'destroyed（收尾删盘）');
    },
    logger,
    '销毁',
  );
}

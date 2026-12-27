/**
 * 文件职责：**复活合同回放**（revive contract replay · @since task_1798373071693_1）——
 *   网关复活 run（跨重启 restore 接缝）找回租约之后、续跑 spawn 之前，把**任务行
 *   （character_tasks.task_meta.workspace.delivery）里持久化的原派单交付合同**回放进
 *   task-workspaces 登记处的条目（`registry.json` 的 `entry.delivery`），两处不一致才写，
 *   一致零动作，读不到真相时显式降级留痕、**绝不静默窄化**。
 *
 * ============ 为什么要有这一件（事故实证） ============
 * 2026-12-27，task_1798366969699_57：派单面 SPEC 指名要改 `src/core/mission/failed-delivery-disposition.ts`，
 *   但交付合同（allowedPaths 16 条）没给这条路径 —— SPEC↔合同不一致。R1 被 systemd-oomd 中途击杀，
 *   父会话 19:04 落 WIP 快照（50605c1e，9 文件，含 src/core/mission 与 dev-fallback 物化伪影）；
 *   19:06 R2 复活续跑，19:08 G2 审计用**同一份窄合同**审那批**继承的 WIP 改动** ⇒
 *   `writeScopeDecisions[1] = {path: "src/core/mission/failed-delivery-disposition.ts",
 *   verdict: "rejected", basis: "out_of_contract"}` ⇒ 任务判死。
 *   当时复活链上没有任何「按原派单合同回放登记处」或「回放失败显式降级」的机制 —— 本模块补的正是这一块。
 *
 * ============ 真相源与消费面 ============
 * 原派单合同的持久化点 = 任务行 task_meta.workspace.delivery（taskEventToRecord 随车落库，
 *   整对象存储）；登记处条目 = `entry.delivery`（buildLease 时随 lease 三消费面：G2 交付审计、
 *   收尾快照范围裁决、续段审计）。**修登记处即全局生效**：reviewDelivery 与 settle 都先
 *   `readRegistry` 重读登记处（`current = find(...) ?? current`）再干活 ⇒ 本模块在 restore 相位
 *   用 `updateTaskWorkspaceRegistryEntry` 原子改写一条，三个消费面自动吃到，不动其它字段
 *   （deliveryAudit 等历史留痕原样保留）。
 *
 * ============ 口径 ============
 *   ① 真相读取只经**进程内单例库**（生产 gateway 已初始化；单例缺失 ⇒ 降级不抛、不自建连接）。
 *   ② 比较用**规范化 JSON**（递归排序对象键，数组保序）—— 键序差异不算分歧。
 *   ③ 不一致 ⇒ **整对象替换** `entry.delivery = 任务行原合同`（TaskDeliveryContract 含多个可选键，
 *      禁止只重建三键窄对象）。
 *   ④ 降级**不动合同**（禁静默窄化）：读不到任务行 / 库不可用 / 坏 JSON / 缺 workspace /
 *      缺 delivery / 登记处无条目 / 登记处写失败 ⇒ 侧车留痕
 *      `<dataDir>/task-artifacts/<taskId>/revive-contract-replay.json`（tmp+rename 原子写，
 *      单文件覆盖，不无限增长），继续复活续跑。
 *   ⑤ prepare 逐字透传（复活 run 不经 prepare）；base.restore 抛错 / 返回 null 原样上抛透传。
 *   ⑥ **全程 no-throw（fail-open）**：回放任何一步失败只记日志留痕 —— 复活续跑不被本层卡死
 *      （与复活前 WIP 快照同一纪律）。
 *
 * 禁止事项：不碰任务行（只读）；不发明第二套原子写（登记处走既有
 *   updateTaskWorkspaceRegistryEntry，侧车自己 tmp+rename）；不在降级时"猜"一份合同写进去；
 *   不写日志文件以外的运行时状态。
 *
 * @since task_1798373071693_1
 */

import { mkdir, rename, writeFile } from 'node:fs/promises';
import * as path from 'node:path';

import type { TaskDeliveryContract } from '../../core/types';
import type { SqliteDatabaseLike } from '../../app/services/persistence/game-save-dao';
import { getDatabase } from '../../stratix-database';
import type {
  TaskWorkspaceLease,
  TaskWorkspaceLeaseRef,
  TaskWorkspaceLifecycle,
  TaskWorkspacePrepareInput,
} from '../../app/services/task-workspace-lifecycle';
import {
  readTaskWorkspaceRegistry,
  updateTaskWorkspaceRegistryEntry,
  type TaskWorkspaceRegistryEntry,
} from '../../app/services/task-workspace-lifecycle-node';

/** 复活回放的三种结果：不一致已回放 / 一致零动作 / 读不到真相显式降级。 */
export type ReviveContractReplayOutcomeKind = 'replayed' | 'identical' | 'degraded';

/** 降级原因词表（侧车 `reason` 只取这里；扩词 = 扩判据，别在调用点现造字符串）。 */
export type ReviveContractReplayDegradeReason =
  | 'db_unavailable'
  | 'task_row_missing'
  | 'task_meta_unparsable'
  | 'workspace_spec_missing'
  | 'delivery_contract_missing'
  | 'registry_entry_missing'
  | 'registry_write_failed';

/** 一次复活合同回放的结论（restore 包裹器日志与测试断言用）。 */
export interface ReviveContractReplayOutcome {
  readonly outcome: ReviveContractReplayOutcomeKind;
  /** 仅 degraded 时携带：为什么没回放。 */
  readonly reason?: ReviveContractReplayDegradeReason;
}

/** 侧车留痕文件的固定形状（单文件覆盖：同一任务多次复活只留最新一份）。 */
interface ReviveContractReplaySidecar {
  readonly taskId: string;
  /** ISO8601。 */
  readonly at: string;
  readonly outcome: ReviveContractReplayOutcomeKind;
  /** 仅 replayed：规范化 JSON（窄合同缺 delivery 时为 null）。 */
  readonly from?: string | null;
  /** 仅 replayed：规范化 JSON（任务行原合同）。 */
  readonly to?: string;
  /** 仅 degraded：降级原因词表。 */
  readonly reason?: ReviveContractReplayDegradeReason;
  /** 仅 degraded：人话细节（异常消息等）。 */
  readonly detail?: string;
}

export interface ReviveContractReplayOptions {
  /** 数据目录：登记处（task-workspaces/registry.json）与侧车留痕（task-artifacts/）的根。 */
  readonly dataDir: string;
  /** 结构化日志（回放 / 零动作 / 降级留痕用；缺省静默）。 */
  readonly logger?: (line: string) => void;
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** 降级信号：读真相各阶段失败统一抛它，由回放本体转成侧车留痕。 */
class ReviveContractDegrade extends Error {
  constructor(
    readonly reason: ReviveContractReplayDegradeReason,
    message: string,
  ) {
    super(message);
  }
}

/**
 * 规范化 JSON：对象键递归排序、数组保序 —— 两份合同的「语义相等」判据。
 * 值里出现 undefined / 函数等不可序列化形态时 JSON.stringify 产出 undefined ⇒ 兜底 'null'
 * （合同是 JSON 落库再读出的，正常到不了这一支）。
 */
function canonicalJson(value: unknown): string {
  const text = JSON.stringify(value, (_key, nested: unknown) => {
    if (nested === null || typeof nested !== 'object' || Array.isArray(nested)) return nested;
    const source = nested as Record<string, unknown>;
    const ordered: Record<string, unknown> = {};
    for (const key of Object.keys(source).sort()) ordered[key] = source[key];
    return ordered;
  });
  return text === undefined ? 'null' : text;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * 从进程内单例库读任务行里的原派单合同（只读，不改任务行）。
 * 任何一步读不到 / 形不对 ⇒ 抛 ReviveContractDegrade（词表 reason），由回放本体留痕降级。
 */
function readOriginalContractFromTaskRow(taskId: string): TaskDeliveryContract {
  let row: { task_meta?: unknown } | undefined;
  try {
    const db = getDatabase().getDatabase() as unknown as SqliteDatabaseLike;
    row = db
      .prepare('SELECT task_meta FROM character_tasks WHERE id = ?')
      .get(taskId) as { task_meta?: unknown } | undefined;
  } catch (error) {
    // 单例缺失（getDatabase throw）与查询失败同判：库不可用 ⇒ 降级，不自建连接。
    throw new ReviveContractDegrade('db_unavailable', describe(error));
  }
  if (!row) {
    throw new ReviveContractDegrade('task_row_missing', `character_tasks 无任务行：${taskId}`);
  }
  if (typeof row.task_meta !== 'string' || row.task_meta.length === 0) {
    throw new ReviveContractDegrade('task_meta_unparsable', `task_meta 非非空字符串：${taskId}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(row.task_meta);
  } catch (error) {
    throw new ReviveContractDegrade('task_meta_unparsable', describe(error));
  }
  const workspace = isPlainObject(parsed) ? parsed.workspace : undefined;
  if (!isPlainObject(workspace)) {
    throw new ReviveContractDegrade('workspace_spec_missing', `task_meta.workspace 不是对象：${taskId}`);
  }
  const delivery: unknown = workspace.delivery;
  if (!isPlainObject(delivery)) {
    throw new ReviveContractDegrade('delivery_contract_missing', `workspace.delivery 不是对象：${taskId}`);
  }
  // 保守验收：合同主体键 allowedPaths 出现时必须是字符串数组（与 G2 审计口径同构）；
  // 形不对 = 这份持久化合同不可信 ⇒ 不回放（禁静默窄化的反面：也不回放一份坏合同）。
  const allowedPaths: unknown = delivery.allowedPaths;
  if (allowedPaths !== undefined) {
    const valid =
      Array.isArray(allowedPaths) && allowedPaths.every((item) => typeof item === 'string');
    if (!valid) {
      throw new ReviveContractDegrade(
        'delivery_contract_missing',
        `workspace.delivery.allowedPaths 形不对（须字符串数组）：${taskId}`,
      );
    }
  }
  return delivery as unknown as TaskDeliveryContract;
}

/** 侧车留痕路径：`<dataDir>/task-artifacts/<taskId>/revive-contract-replay.json`。 */
function sidecarPath(dataDir: string, taskId: string): string {
  return path.join(dataDir, 'task-artifacts', taskId, 'revive-contract-replay.json');
}

/** 侧车原子写（tmp+rename，POSIX rename 原子：读口只见旧整份或新整份）。失败不抛（留痕尽力而为）。 */
async function writeSidecar(dataDir: string, record: ReviveContractReplaySidecar): Promise<string | null> {
  const filePath = sidecarPath(dataDir, record.taskId);
  try {
    const temporary = `${filePath}.tmp-${process.pid}`;
    await mkdir(path.dirname(filePath), { recursive: true });
    await writeFile(temporary, `${JSON.stringify(record, null, 2)}\n`, 'utf8');
    await rename(temporary, filePath);
    return filePath;
  } catch {
    return null;
  }
}

/**
 * 复活合同回放本体。**永不抛错**：结论只表达回放成败，任何失败都转成降级留痕 + 日志。
 */
async function replayDeliveryContract(
  taskId: string,
  options: ReviveContractReplayOptions,
): Promise<ReviveContractReplayOutcome> {
  const logger = options.logger;
  const prefix = `[revive-contract-replay]`;

  // ① 任务行里的原派单合同（真相源）。
  let original: TaskDeliveryContract;
  try {
    original = readOriginalContractFromTaskRow(taskId);
  } catch (error) {
    const reason =
      error instanceof ReviveContractDegrade ? error.reason : ('db_unavailable' as const);
    const detail = describe(error);
    const written = await writeSidecar(options.dataDir, {
      taskId,
      at: new Date().toISOString(),
      outcome: 'degraded',
      reason,
      detail,
    });
    logger?.(
      `${prefix} 合同回放降级（${taskId}）：${reason}（${detail}）—— 不动登记处合同，续跑继续`
      + `${written ? `，留痕 ${written}` : '（侧车留痕失败，只有本日志）'}`,
    );
    return { outcome: 'degraded', reason };
  }

  // ② 登记处条目（当前生效合同）。
  let entry: TaskWorkspaceRegistryEntry | undefined;
  let registryReadError: string | undefined;
  try {
    const entries = await readTaskWorkspaceRegistry(options.dataDir);
    entry = entries.find((item) => item.taskId === taskId);
  } catch (error) {
    registryReadError = describe(error);
  }
  if (!entry) {
    const detail = registryReadError ?? '登记处无该任务条目';
    const written = await writeSidecar(options.dataDir, {
      taskId,
      at: new Date().toISOString(),
      outcome: 'degraded',
      reason: 'registry_entry_missing',
      detail,
    });
    logger?.(
      `${prefix} 合同回放降级（${taskId}）：registry_entry_missing（${detail}）—— 不动登记处合同，续跑继续`
      + `${written ? `，留痕 ${written}` : '（侧车留痕失败，只有本日志）'}`,
    );
    return { outcome: 'degraded', reason: 'registry_entry_missing' };
  }

  // ③ 规范化比较：一致 ⇒ 零动作留痕；不一致 ⇒ 整对象替换（不改条目其它字段）。
  const to = canonicalJson(original);
  const from = entry.delivery ? canonicalJson(entry.delivery) : null;
  if (from === to) {
    const written = await writeSidecar(options.dataDir, {
      taskId,
      at: new Date().toISOString(),
      outcome: 'identical',
    });
    logger?.(
      `${prefix} 登记处合同与任务行原合同一致，零动作（${taskId}）${written ? `，留痕 ${written}` : ''}`,
    );
    return { outcome: 'identical' };
  }

  try {
    await updateTaskWorkspaceRegistryEntry(options.dataDir, { ...entry, delivery: original });
  } catch (error) {
    const detail = describe(error);
    const written = await writeSidecar(options.dataDir, {
      taskId,
      at: new Date().toISOString(),
      outcome: 'degraded',
      reason: 'registry_write_failed',
      detail,
    });
    logger?.(
      `${prefix} 合同回放降级（${taskId}）：registry_write_failed（${detail}）—— 登记处合同保持原样，续跑继续`
      + `${written ? `，留痕 ${written}` : '（侧车留痕失败，只有本日志）'}`,
    );
    return { outcome: 'degraded', reason: 'registry_write_failed' };
  }

  const written = await writeSidecar(options.dataDir, {
    taskId,
    at: new Date().toISOString(),
    outcome: 'replayed',
    from,
    to,
  });
  logger?.(
    `${prefix} 已按任务行回放原派单合同（${taskId}）：`
    + `${from === null ? '登记处缺 delivery' : '登记处窄合同'} → 任务行合同`
    + `（G2 / 收尾快照 / 续段审计经登记处重读自动吃到）${written ? `，留痕 ${written}` : ''}`,
  );
  return { outcome: 'replayed' };
}

/**
 * 给工作区托管器套一层**复活合同回放**：restore 成功找回租约之后、返回给续跑链之前，
 * 把任务行里持久化的原派单交付合同回放进登记处条目（不一致才写）。
 *
 * why 包在 restore 而不是 prepare：复活 run 不经过 prepare（worktree 已存在），restore
 *   是复活链上「登记处租约 → 续跑」的必经窄口 —— 在这里动手，spawn 之前三消费面
 *   （G2 交付审计 / 收尾快照 / 续段审计）看到的一定是回放后的合同（它们都先重读登记处），
 *   不靠调用方自觉。
 * why 挂在 withReviveWipSnapshotLifecycle 内层：WIP 快照只管「脏必入册」，本层只管
 *   「合同对齐派单真相」—— 两件正交，restore 链顺序 = 快照先（对继承的脏改动落快照）、
 *   回放后（续跑审计按原合同裁决）。
 */
export function withReviveContractReplayLifecycle(
  base: TaskWorkspaceLifecycle,
  options: ReviveContractReplayOptions,
): TaskWorkspaceLifecycle {
  const baseRestore = base.restore;
  return {
    prepare: (input: TaskWorkspacePrepareInput): Promise<TaskWorkspaceLease> => base.prepare(input),
    ...(baseRestore
      ? {
          restore: async (ref: TaskWorkspaceLeaseRef): Promise<TaskWorkspaceLease | null> => {
            const lease = await baseRestore.call(base, ref);
            if (!lease) return null; // 登记不一致 / 已回收：原样透传，复活链照旧诚实失败。
            try {
              await replayDeliveryContract(ref.taskId, options);
            } catch (error) {
              // 双保险：回放本体已 no-throw，这里兜住注入件/未来改动抛错的口子。
              options.logger?.(
                `[revive-contract-replay] 回放意外失败，续跑继续（${ref.taskId}）：${describe(error)}`,
              );
            }
            return lease;
          },
        }
      : {}),
  };
}

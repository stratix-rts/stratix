import { promises as fs } from 'fs';
import path from 'path';

import {
  supplementTaskAllowedPaths,
  type TaskDeliveryFailureCode,
  type TaskDeliveryReview,
} from '@stratix-rts/task-engine';

// 各副本的实体镜像（@since task_1798725039410_7 · 跨副本补授权）：非活动副本的实体只在这里。
import { readInstanceWorldState } from '../../app/services/persistence/instance-loader-mirror';
import { createNodeTaskDeliveryReviewer } from '../../app/services/task-delivery-node';
import {
  mergeAcceptedAllowedPaths,
  readAcceptedPathAuthorizations,
} from '../../app/services/task-path-authorization-ledger';
import {
  MAX_TASK_TIMEOUT_REASON_LEN,
  writeTaskRowInInstanceView,
} from '../../app/services/task-service';
import {
  resolveTaskTimeoutRenewalPort,
  type TaskTimeoutRenewalPort,
} from '../../app/services/task-timeout-renewal-port';
import type {
  NodeTaskDeliveryReviewer,
  TaskWorkspaceRegistryEntry,
} from '../../app/services/task-workspace-lifecycle-node';
import {
  normalizeMaterializedOwnedFiles,
  readTaskWorkspaceRegistry,
} from '../../app/services/task-workspace-lifecycle-node';
import { scopeOf } from '../../core/project/entity-scope';
import type { CoreStore } from '../../core/store';
import type { CharacterTask, ProjectInstanceId, TaskStatus } from '../../core/types';

export interface TaskPathAuthorizationInput {
  readonly taskId: string;
  readonly allowedPaths: readonly string[];
  readonly reason: string;
  readonly by: string;
  /**
   * 目标副本（@since task_1798725039410_7 · 跨副本补授权）：给了 ⇒ 任务与编组相位都按**那一本
   * 副本**读，写回也只写那一本（不把 world 的任务插进 sandbox 的 live store）。
   *
   * 缺省 = 旧口径（live store；零参数老调用逐字不变）。
   */
  readonly instanceId?: ProjectInstanceId;
}

/**
 * 补授权受理后的**墙钟续期留痕**（@since task_1798167182871_1 · mission_1798081877280_37 R1）。
 *
 * 三态：
 *   - `extended`：墙钟真续上了（addedMs > 0；old/new 是同一拍绝对到期时刻）。
 *   - `skipped`：没续上也不算失败 —— 任务不在 running（不适用）、本进程没有续期执行环、
 *     或续期被拒（not-running / no-deadline / invalid-input）；**不阻断授权受理本身**。
 *   - `failed`：续期过程抛错（异常）；同样不阻断受理，但如实标出来。
 *
 * why 单列一栏而不是塞进 message：补授权审计行要能机器读出「这次扩域有没有换来额外墙钟」。
 */
export interface TaskPathAuthorizationTimeoutRenewal {
  readonly status: 'extended' | 'skipped' | 'failed';
  /** 拒因 / 跳过原因（not-running / no-deadline / invalid-input / no-port / exception）；没有则 null。 */
  readonly code: string | null;
  readonly addedMs: number | null;
  /** 期望续期量（= max(既有 timeout-ms, 已开工墙钟消耗)）；被夹紧时与 addedMs 不同。 */
  readonly requestedMs: number | null;
  readonly oldDeadlineAt: number | null;
  readonly newDeadlineAt: number | null;
  /** 是否被单次延长上限夹紧（true ⇒ 没给满，别当成给满了）。 */
  readonly clamped: boolean;
  readonly message: string | null;
}


export interface TaskPathAuthorizationG2 {
  readonly status: 'passed' | 'failed';
  readonly failureCode: TaskDeliveryFailureCode | null;
  readonly violations: readonly string[];
  readonly auditPath: string;
}

export type TaskPathAuthorizationOutcome =
  | {
      readonly ok: true;
      readonly taskId: string;
      readonly taskStatus: TaskStatus;
      readonly addedPaths: readonly string[];
      readonly allowedPaths: readonly string[];
      readonly forbiddenPaths: readonly string[];
      readonly at: number;
      readonly auditPath: string;
      readonly workspace: {
        readonly path: string;
        readonly branch: string;
        readonly baseCommit: string;
      };
      readonly g2: TaskPathAuthorizationG2 | null;
      /** 补授权受理后的墙钟续期留痕（@since task_1798167182871_1）。 */
      readonly timeoutRenewal: TaskPathAuthorizationTimeoutRenewal;
    }
  | {
      readonly ok: false;
      readonly code:
        | 'not-found'
        | 'not-authorizable'
        | 'invalid-paths'
        | 'workspace-unavailable'
        | 'not-write-scope-violation';
      readonly message: string;
    };

export interface TaskPathAuthorizationService {
  authorize(input: TaskPathAuthorizationInput): Promise<TaskPathAuthorizationOutcome>;
}

export interface TaskPathAuthorizationServiceOptions {
  readonly dataDir: string;
  readonly store: CoreStore;
  readonly persistTask: (task: CharacterTask) => void;
  readonly reviewDelivery?: NodeTaskDeliveryReviewer;
  readonly now?: () => number;
  /**
   * 墙钟续期口（@since task_1798167182871_1）：补授权受理后按剩余工作量给墙钟续期。
   * 缺省 = 按 `store` 从 app 层执行环的登记处取（生产路径：执行环构造时自登记）。
   * 显式注入优先（单测可换替身）—— 注入什么就用什么，不偷偷换。
   */
  readonly extendTaskTimeout?: TaskTimeoutRenewalPort;
}

interface RegistryFile {
  readonly version: 1;
  readonly tasks: readonly TaskWorkspaceRegistryEntry[];
}

function registryPath(dataDir: string): string {
  return path.join(dataDir, 'task-workspaces', 'registry.json');
}

function authorizationAuditPath(dataDir: string, taskId: string): string {
  return path.join(dataDir, 'task-artifacts', taskId, 'path-authorizations.jsonl');
}

async function writeRegistry(dataDir: string, tasks: readonly TaskWorkspaceRegistryEntry[]): Promise<void> {
  const target = registryPath(dataDir);
  await fs.mkdir(path.dirname(target), { recursive: true });
  const temporary = `${target}.${process.pid}.${Math.random().toString(16).slice(2)}.tmp`;
  const registry: RegistryFile = { version: 1, tasks };
  await fs.writeFile(temporary, `${JSON.stringify(registry, null, 2)}\n`, 'utf8');
  await fs.rename(temporary, target);
}

async function appendAudit(filePath: string, entry: unknown): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.appendFile(filePath, `${JSON.stringify(entry)}\n`, 'utf8');
}

/** steer 延时模式的审计行形状（@since task_1797841281754_3；与 TaskTimeoutExtendAuditEntry 同源）。 */
export interface TaskTimeoutExtensionAuditRecord {
  readonly taskId: string;
  readonly characterId: string;
  /** 谁授权的延长（driver 名 / 用户标识）。 */
  readonly who: string;
  /** 受理时刻（epoch ms）。 */
  readonly at: number;
  /** 延长前的绝对到期时刻（epoch ms）。 */
  readonly old_deadline_at: number;
  /** 延长后的绝对到期时刻（epoch ms；= old + timeout_ms）。 */
  readonly new_deadline_at: number;
  /** 授权理由（1..2000 码点，受理时已 trim）。 */
  readonly reason: string;
}

/**
 * 墙钟延长的审计落盘（steer 延时模式，@since task_1797841281754_3）——
 *   **与路径扩权审计同一个文件、同一个写口**：`task-artifacts/<taskId>/path-authorizations.jsonl`，
 *   复用 {@link authorizationAuditPath} + {@link appendAudit}（mkdir recursive + 一行一条 JSON 追加）。
 *   用 `kind` 键区分两类授权行（路径扩权行不带 kind，延时行 `kind: 'timeout_extension'`），
 *   其余字段与既有行的「谁 / 何时 / 对什么 / 凭什么」风格对齐。
 * 调用方（组合根）fire-and-forget：落盘失败不影响受理结果（与 steer 审计同一条口径）。
 */
export async function appendTaskTimeoutExtensionAudit(
  dataDir: string,
  entry: TaskTimeoutExtensionAuditRecord
): Promise<void> {
  await appendAudit(authorizationAuditPath(dataDir, entry.taskId), {
    kind: 'timeout_extension',
    taskId: entry.taskId,
    characterId: entry.characterId,
    who: entry.who,
    at: entry.at,
    old_deadline_at: entry.old_deadline_at,
    new_deadline_at: entry.new_deadline_at,
    reason: entry.reason,
  });
}

function projectG2(review: TaskDeliveryReview): TaskPathAuthorizationG2 {
  return {
    status: review.status,
    failureCode: review.failureCode,
    violations: review.audit.writeScope.violations,
    auditPath: review.auditPath,
  };
}

/** 续期理由前缀（进墙钟延长审计的 reason 字段；让人一眼看出这次续期是补授权带出来的）。 */
const RENEWAL_REASON_PREFIX = '补授权受理联动墙钟续期：';

/**
 * 拼续期理由（@since task_1798167182871_1）：前缀 + 原理由（按码点截到理由长度门内）。
 *
 * why 要截：墙钟延长的理由门是 1..{@link MAX_TASK_TIMEOUT_REASON_LEN} 码点（`extendTaskTimeout` 拒收
 * 超长理由）⇒ 原理由不受门约束（补授权的理由只进审计）⇒ 这里必须自己裁到门内，
 * 否则一次合法的补授权会因为理由超长而续不上（静默失败 = 又一次「批了也做不完」）。
 */
function renewalReason(rawReason: string): string {
  const budget = MAX_TASK_TIMEOUT_REASON_LEN - RENEWAL_REASON_PREFIX.length;
  const tail = budget <= 0 ? '' : Array.from(rawReason.trim()).slice(0, budget).join('');
  return tail.length > 0 ? `${RENEWAL_REASON_PREFIX}${tail}` : RENEWAL_REASON_PREFIX;
}

export function createTaskPathAuthorizationService(
  options: TaskPathAuthorizationServiceOptions,
): TaskPathAuthorizationService {
  const reviewDelivery = options.reviewDelivery ?? createNodeTaskDeliveryReviewer();
  const now = options.now ?? Date.now;
  let mutations: Promise<void> = Promise.resolve();

  /**
   * 墙钟续期（@since task_1798167182871_1）：补授权受理后按剩余工作量给墙钟续期。
   *
   * 三条纪律：
   *   1. **只对 running**：其它相位没有在飞轮次 ⇒ 不续（如实记 skipped）。
   *   2. **不阻断受理**：续期失败（没端口 / 被拒 / 抛错）只如实留痕，合同已经改完的事照常算受理成功。
   *   3. **走既有 extendTaskTimeout**：续期语义、绝对到期时刻（B-2）、在飞轮次重排全在 app 层，
   *      这里只负责触发与留痕 —— 不另起计时器。
   */
  const renewWallClock = async (input: {
    readonly taskId: string;
    readonly taskStatus: TaskStatus;
    readonly reason: string;
    readonly by: string;
  }): Promise<TaskPathAuthorizationTimeoutRenewal> => {
    if (input.taskStatus !== 'running') {
      return {
        status: 'skipped',
        code: 'not-running',
        addedMs: null,
        requestedMs: null,
        oldDeadlineAt: null,
        newDeadlineAt: null,
        clamped: false,
        message: `任务「${input.taskId}」当前是 ${input.taskStatus} 相位，没有在飞轮次可续`,
      };
    }
    const port = options.extendTaskTimeout ?? resolveTaskTimeoutRenewalPort(options.store);
    if (!port) {
      return {
        status: 'skipped',
        code: 'no-port',
        addedMs: null,
        requestedMs: null,
        oldDeadlineAt: null,
        newDeadlineAt: null,
        clamped: false,
        message: '本进程没有墙钟续期执行环（补授权已受理，墙钟未续）',
      };
    }
    try {
      const outcome = await port({
        taskId: input.taskId,
        reason: input.reason,
        by: input.by,
      });
      if (!outcome.ok) {
        return {
          status: 'skipped',
          code: outcome.code,
          addedMs: null,
          requestedMs: null,
          oldDeadlineAt: null,
          newDeadlineAt: null,
          clamped: false,
          message: outcome.message,
        };
      }
      return {
        status: 'extended',
        code: null,
        addedMs: outcome.addedMs,
        requestedMs: outcome.requestedMs,
        oldDeadlineAt: outcome.oldDeadlineAt,
        newDeadlineAt: outcome.newDeadlineAt,
        clamped: outcome.clamped,
        message: null,
      };
    } catch (error) {
      return {
        status: 'failed',
        code: 'exception',
        addedMs: null,
        requestedMs: null,
        oldDeadlineAt: null,
        newDeadlineAt: null,
        clamped: false,
        message: error instanceof Error ? error.message : String(error),
      };
    }
  };

  const authorizeNow = async (
    input: TaskPathAuthorizationInput,
  ): Promise<TaskPathAuthorizationOutcome> => {
    // 副本口径（@since task_1798725039410_7 · 跨副本补授权）：
    //   缺省 = 旧口径（live store；零参数老调用逐字不变）；
    //   显式 instance_id ⇒ 任务与编组相位都按**那一本副本**读
    //   （活动副本给 live store、其它副本给该副本的镜像桶 —— 不切副本、不改界面）。
    const targetInstance = input.instanceId === undefined ? null : scopeOf(input.instanceId);
    const state =
      targetInstance === null
        ? options.store.getState()
        : readInstanceWorldState(options.store, targetInstance);
    const task = state.tasks?.find((item) => item.id === input.taskId);
    if (!task) return { ok: false, code: 'not-found', message: `任务「${input.taskId}」不存在` };
    // 归属判据：那一本副本里的那一条（借显式副本越权补授权 ⇒ not-found）。
    if (targetInstance !== null && scopeOf(task.instanceId) !== targetInstance) {
      return {
        ok: false,
        code: 'not-found',
        message: `任务「${input.taskId}」不在副本（${targetInstance}）里`,
      };
    }

    const registry = await readTaskWorkspaceRegistry(options.dataDir);
    const entry = registry.find((item) => item.taskId === input.taskId);
    if (!entry || !entry.delivery || !task.workspace?.delivery) {
      return {
        ok: false,
        code: 'workspace-unavailable',
        message: `任务「${input.taskId}」没有可补授权的托管工作区交付合同`,
      };
    }

    const missionAwaitingReview = task.missionId
      ? state.missions?.some((mission) => mission.id === task.missionId && mission.phase === 'awaiting_review')
      : false;
    if (task.status !== 'running' && !missionAwaitingReview && task.status !== 'failed') {
      return {
        ok: false,
        code: 'not-authorizable',
        message: `任务「${input.taskId}」当前是 ${task.status} 相位，只有 running、编组待复核或 G2 写范围失败的交付能补授权`,
      };
    }
    if (task.status === 'failed' && entry.deliveryAudit?.failureCode !== 'write_scope_violation') {
      return {
        ok: false,
        code: 'not-write-scope-violation',
        message: `任务「${input.taskId}」不是 G2 写范围越界失败，不能用补授权改写其它失败`,
      };
    }

    let supplemented: ReturnType<typeof supplementTaskAllowedPaths>;
    try {
      supplemented = supplementTaskAllowedPaths(task.workspace.delivery, input.allowedPaths);
    } catch (error) {
      return {
        ok: false,
        code: 'invalid-paths',
        message: error instanceof Error ? error.message : String(error),
      };
    }

    // 受理事实的单一出处是**审计账**（path-authorizations.jsonl）：任务记录里那份合同是
    //   「派单合同的投影」，可能没跟上运行中的前几笔补授权（实证 task_1798285067365_129：
    //   账上两笔补授权、任务记录那份合同只跟上一笔）⇒ 这里把账上已受理的增量并进来。
    //   why 在受理这一层就并：受理后的交付复核（delivery-recheck）与本笔的审计行都吃
    //   同一份合同 —— 合同不完整 ⇒ 复核照样误判 write_scope_violation（补授权白批）。
    //   合并口径见 task-path-authorization-ledger.ts：只加不减、forbidden 仍优先。
    const accepted = await readAcceptedPathAuthorizations({
      dataDir: options.dataDir,
      taskId: task.id,
    });
    const contract = mergeAcceptedAllowedPaths(supplemented.contract, accepted.addedPaths);

    const at = now();
    const nextTask: CharacterTask = {
      ...task,
      workspace: { ...task.workspace, delivery: contract },
    };
    // 写回**那条任务所在的那本副本**（@since task_1798725039410_7）：
    //   活动副本 ⇒ live store（既有口径逐字不变）；非活动副本 ⇒ 该副本的镜像桶
    //   （绝不把 world 的任务插进 sandbox 的 live store —— 那会让界面串副本）。
    writeTaskRowInInstanceView(options.store, task.id, () => nextTask);
    options.persistTask(nextTask);

    let nextEntry: TaskWorkspaceRegistryEntry = { ...entry, delivery: contract };
    await writeRegistry(
      options.dataDir,
      registry.map((item) => item.taskId === entry.taskId ? nextEntry : item),
    );

    // —— 补授权受理联动墙钟续期（@since task_1798167182871_1 · mission_1798081877280_37 R1）——
    //   why 排在 G2 复验**之前**：复验要跑一遍验证命令（可能几十秒到几分钟），worker 的墙钟在
    //   这段时间里照走 ⇒ 先把预算续上，别让「等复验」吃掉worker 的命。
    //   why 只对 running 续：其它相位（failed 复验 / 编组待复核）没有在飞轮次，续期无意义。
    //   why 失败不阻断：合同已经改完并落库了 —— 续期是**附加收益**，不是受理的前置条件。
    const timeoutRenewal = await renewWallClock({
      taskId: task.id,
      taskStatus: task.status,
      reason: renewalReason(input.reason),
      by: input.by,
    });

    let review: TaskDeliveryReview | null = null;
    if (entry.deliveryAudit) {
      // 物化拥有面归一化（@since task_1797788719833_63）：补授权后重跑复核前先把
      //   「物化纯改写」对 git 隐形、把「worker 有意改动」恢复可见 ——
      //   否则被授权的路径仍可能藏在 skip-worktree 里（补授权形同无效）。
      await normalizeMaterializedOwnedFiles({ directory: entry.directory });
      const auditPath = path.join(options.dataDir, 'task-artifacts', task.id, 'delivery-recheck.json');
      review = await reviewDelivery({
        taskId: task.id,
        cwd: entry.directory,
        baseCommit: entry.baseCommit,
        contract,
        auditPath,
        executionEnvironment: {},
      });
      nextEntry = { ...nextEntry, deliveryAudit: review.audit };
      const latest = await readTaskWorkspaceRegistry(options.dataDir);
      await writeRegistry(
        options.dataDir,
        latest.map((item) => item.taskId === entry.taskId ? nextEntry : item),
      );
    }

    const auditPath = authorizationAuditPath(options.dataDir, task.id);
    await appendAudit(auditPath, {
      version: 1,
      taskId: task.id,
      at,
      by: input.by,
      reason: input.reason,
      addedPaths: supplemented.addedPaths,
      allowedPaths: contract.allowedPaths,
      forbiddenPaths: contract.forbiddenPaths,
      workspace: { path: entry.directory, branch: entry.branch, baseCommit: entry.baseCommit },
      previousG2: entry.deliveryAudit ? projectG2({
        status: entry.deliveryAudit.status,
        failureCode: entry.deliveryAudit.failureCode,
        auditPath: entry.deliveryAudit.auditPath,
        audit: entry.deliveryAudit,
      }) : null,
      g2: review ? projectG2(review) : null,
      // 墙钟续期留痕（@since task_1798167182871_1）：这次扩域有没有换来额外墙钟，机器可读。
      timeoutRenewal,
    });

    return {
      ok: true,
      taskId: task.id,
      taskStatus: task.status,
      addedPaths: supplemented.addedPaths,
      allowedPaths: contract.allowedPaths,
      forbiddenPaths: contract.forbiddenPaths,
      at,
      auditPath,
      workspace: { path: entry.directory, branch: entry.branch, baseCommit: entry.baseCommit },
      g2: review ? projectG2(review) : null,
      timeoutRenewal,
    };
  };

  return {
    authorize(input: TaskPathAuthorizationInput): Promise<TaskPathAuthorizationOutcome> {
      const result = mutations.then(() => authorizeNow(input), () => authorizeNow(input));
      mutations = result.then(() => undefined, () => undefined);
      return result;
    },
  };
}

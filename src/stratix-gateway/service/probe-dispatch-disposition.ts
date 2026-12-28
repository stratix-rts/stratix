/**
 * 文件职责：**失联探测 timeout 判定后的自动处置节点**（probe-dispatch 处置链，
 *   @since task_1798378584096_10）——
 *   探测器（`probe-dispatch.ts`）只观测 + 直投；本模块是直投的**接收端之一**：
 *   收到 `type === 'timeout'` 的失联事件后，把那条仍写着 running 的任务**自动落 failed**，
 *   不再等执行环 / 传输层看门狗（零事件 run 超过 idle 阈值 ⇒ 任务不无限 running）。
 *
 * why 走 `failTask` 这一条窄口（而不是另写一套改派机制）：
 *   ① 失败前缀 `空闲超时：` 是引擎已有的 `idle_timeout` 分类码判据（前缀即判据，
 *      `@stratix-rts/task-engine` 的 taskFailureCode 前缀表）—— 处置结果沿既有
 *      `task.failed` 事件进总线的下游（检查点留痕 / mission 处置链）自动承接；
 *   ② `idle_timeout` 在 mission 的运营死因改道词表里（OPERATIONAL_FAILURE_CODES）
 *      —— 失败落地后改道链按既有判据自行裁决，本模块**不越权改 mission 相位**；
 *   ③ 处置结果（判定证据 + 动作）先写**检查点留痕**再落失败 —— 事后查得出
 *      「谁在哪一拍、凭什么判死」。
 *
 * 改道策略（policy，配置面透传）：`'fail'`（缺省）= 只落失败；`'reassign'` = 意图改派 ——
 *   留痕文案写明改派意图，**动作仍是 failTask**（改派由既有 idle_timeout 改道链承接；
 *   本模块不直接改 mission 相位，避免与改道链双结算）。
 *
 * 幂等：任务不存在 / 已终态 ⇒ skipped（不重判）；同一事件的 task_id 在节点生命周期内
 *   只处置一次（闭包防重表）。
 *
 * 禁止事项：
 *   1. 不改探测器判定逻辑 / 事件形状（`probe-dispatch.ts` 零改动）；
 *   2. 不直接改 mission 相位（cancel / defer / reopen 都不是本模块的权）—— 只留痕 + failTask；
 *   3. 处置抛错只 warn 不上抛 —— 本节点跑在 deliver 直投路径上，抛错会被探测器的
 *      重试 / 死信面当成「投递失败」，处置失败不该污染必达通知的判定。
 *
 * @since task_1798378584096_10
 */

import { spawnSync } from 'child_process';
import path from 'node:path';

import {
  encodeFailedDeliveryEnvelope,
  failedDeliveryState,
  type FailedDeliveryEnvelope,
} from '../../core/mission';

import {
  hasExecutionIdleRuler,
  readExecutionLiveness,
  verdictDefersForLiveExecution,
  type LostActivitySource,
  type LostContactEvent,
  type ReadExecutionLiveness,
} from './probe-dispatch';
import { isTerminalTaskStatus } from './retained-workspace-reclaim';

/** 处置节点观测的任务行（WorldState.tasks 的窄投影；只读它要判的字段）。 */
export interface DispositionTaskView {
  readonly id: string;
  readonly status: string;
  readonly missionId?: string | null;
  /**
   * 任务自带的 idle 尺（毫秒；@since task_1798465934725_7）——
   *   「执行层看门狗的 idle 窗口」与「探针的非活动阈值」是不是同一把尺。
   *
   * why 处置层也要看它：让位（不判死）是**移交**而不是弃权 —— 只有执行层拿着同一把尺
   *   也在判（且它的裁决有界），网关让位才不丢判死能力（判据见
   *   {@link hasExecutionIdleRuler}）。任务没带尺 ⇒ 网关照旧判死。
   */
  readonly idleTimeoutMs?: number | null;
  /**
   * 工作区合同面（可选）：分支名 + 基点引用 —— 判死前定位工作区并算交付事实时要用。
   *
   * why 收窄成两个字段：工作区**在哪**由 `<dataDir>/task-workspaces/<taskId>/worktree`
   *   这个固定落点决定（`task-workspace-lifecycle-node.ts` 的 prepare 口径），
   *   分支名与基点引用才是这里必须知道的；其余工作区字段判死这一步用不上。
   */
  readonly workspace?: {
    readonly branch?: string | null;
    readonly baseRef?: string | null;
  } | null;
}

/** 处置节点的依赖（组合根 / 测试注入；全部窄口，与 orphan-task-reconcile 同款纪律）。 */
export interface LostContactTimeoutDispositionOptions {
  /** 世界态快照读口（生产 = store.getState；测试 = 夹具函数）。 */
  readonly getState: () => { readonly tasks?: readonly DispositionTaskView[] };
  /**
   * 写：把任务落 failed（core 的任务写面；`failTask(taskId, reason)`）。
   * 返回落好的任务行（null = 任务不在 / 相位没走动 ⇒ skipped）。
   * core 的实现是同步返回；注入口兼容同步值与 Promise（宿主形态各异，不猜）。
   */
  readonly failTask: (taskId: string, reason: string) => Promise<unknown> | unknown;
  /**
   * 检查点留痕口（可选；生产 = service.mission.checkpointMission 的惰性窄口）。
   * 静默记账面：缺席 = 没有编组留痕面，只落失败（不留痕不挡处置）。
   */
  readonly checkpoint?: (missionId: string, note: string) => unknown;
  /** 失败理由前缀（缺省 `空闲超时：` —— 引擎 idle_timeout 分类码的判据前缀，逐字不改）。 */
  readonly failurePrefix?: string;
  /**
   * **交付事实读口**（可选；@since task_1798409510735_1）—— 判死**前**读工作区
   * （提交 + 未提交改动），把事实随失败原因带下去。
   *
   * why 需要它：失联判死这条路**不经**执行环的失败收尾 ⇒ app 侧的交付事实换乘表
   *   拿不到东西 ⇒ 编组相位的交付状态维输入恒为 `unknown` ⇒ P3-R2 的 ②-b 档
   *   （`idle_timeout` + 非空 WIP ⇒ `hold`）在这条路径上**恒不可达**
   *   ⇒ 编组被连坐烧成 `cancelled`（真机 mission_1798403314022_24）。
   *   读口缺省 / 读不出来（null）⇒ 失败原因不带事实 ⇒ 判据落回既有口径（逐字不变）。
   */
  readonly readDeliveryEnvelope?: DeliveryEnvelopeReader;
  /** 改道策略：`'fail'`（缺省）= 只落失败；`'reassign'` = 留痕写改派意图（动作仍是 failTask）。 */
  readonly policy?: 'fail' | 'reassign';
  /**
   * **泵侧最后输出活动现查口**（可选；@since task_1798450459820_7 · 判死留痕钉）——
   * 判死落锤当刻按 taskId 查 task-output-activity 账（boot 的影子账读口注入）。
   * 缺席 = 既有装配 ⇒ 不现查、不追加对照段与结构化行，文案与现状逐字一致（零回归面）。
   */
  readonly readPumpLastOutputAt?: ReadPumpLastOutputAt;
  /**
   * **执行体活性读口**（可选；@since task_1798465934725_7 · 长静默命令失联误杀修复）——
   * 判死落锤当刻问「这条任务还有没有活着的执行体」。
   *
   * why 需要它：判死是**不可逆**动作（落 failed ⇒ 终态），而网关这条判死路径只看
   *   「事件流静默多久」—— 看不见 worker 正在跑一条无输出的长命令（全量 jest 365s+）。
   *   真机实证（task_1798459232087_12）：worker 正在跑全量 jest，20:17 → 20:32 零输出，
   *   900s idle 宽限到点即被本节点落了 failed（传输层看门狗此时正按忙树证据顺延）。
   *   活性读口把「执行体还在」这条证据补到**落锤那一拍** ⇒ 冤杀在最后一道闸上被拦下。
   *
   * 口径：读口缺席 / 抛错 ⇒ `unknown`（判不了）⇒ 照旧判死（**护栏不放宽**判死面）。
   */
  readonly readExecutionLiveness?: ReadExecutionLiveness;
  /**
   * **活动锚刷新口**（可选；@since task_1798465934725_7）——
   * 顺延（不判死）时把活动锚刷到判定时刻 ⇒ idle 从新锚起算（长命令结束后仍有完整窗口）。
   * 缺席 = 刷不了锚 ⇒ **不让位**（刷不了锚就没有新的 idle 起点 ⇒ 让位 = 永不判死 ⇒ 照旧判死）。
   */
  readonly refreshActivityAnchor?: (taskId: string, at?: number) => void;
  /** 日志口（处置动作一行一条；缺省丢弃）。 */
  readonly logger?: (line: string) => void;
}

/** 处置节点（只暴露 handle —— 事件进来，动作出去；无定时器面）。 */
export interface LostContactTimeoutDispositionNode {
  /**
   * 处置一条失联事件（只认 `type === 'timeout'`；其它类型原样跳过）。
   * 返回动作：`failed` = 落了失败；`skipped` = 没处置（事件类型不符 / 任务不在 /
   *   已终态 / 重复事件）；处置抛错同样按 skipped 口径返回（不重抛 —— 直投路径不挡巡检）。
   */
  handle(event: LostContactEvent): { action: 'failed' | 'skipped'; reason?: string };
}

/** 缺省失败前缀：引擎 idle_timeout 分类码的判据前缀（`空闲超时：` 全角冒号、串首）。 */
export const PROBE_TIMEOUT_FAILURE_PREFIX = '空闲超时：';

/**
 * **最后活动口径信封标记**（@since task_1798450459820_7 · 判死留痕钉）——
 * 失败原因里的结构化定位串：`[最后活动口径] source=…;at=…;pump_last_output_at=…`。
 * why 仿 `[交付事实]` 信封先例：失败原因本来就是判死证据的载体 ⇒ 结构化口径
 *   顺同一条串一路到底（core 任务行 → app 侧记录 → 复盘面），不另开第二条写路径。
 * 结构化行**只认这一个串**（解码面按标记定位），人类可读的对照段仍在前一行行尾
 *   —— 机器事实不挤占人话那一行（与交付事实信封的分行纪律同款）。
 */
export const LAST_ACTIVITY_TRACE_MARKER = '[最后活动口径]';

/**
 * 判死留痕的结构化 **lastActivity** 三件事（SPEC 口径，字段命名与源码既有口径对齐）：
 *   1. `source` —— 判据信号源（{@link LostActivitySource} 词表；判据读的是哪条流/哪个时刻字段）；
 *   2. `at`     —— 判据认定的最后活动时刻（= 事件的 `last_activity_at`，同源不做第二份）；
 *   3. 泵侧最后输出活动时刻 —— 判死落锤当刻从 task-output-activity 账**现查**（读口注入），
 *      与 `at` 并列对照 ⇒ 两侧时差一眼可复盘（误杀可自证、真失联可对账）。
 */
export interface LastActivityTrace {
  readonly source: LostActivitySource;
  /** 判据认定的最后活动时刻（= `event.last_activity_at`；null = 连基线都没有）。 */
  readonly at: number | null;
  /** 泵侧最后输出活动时刻（现查读口；null = 没查到 —— 文案如实写「未知」，不编数）。 */
  readonly pumpLastOutputAt: number | null;
}

/**
 * 泵侧最后输出活动**现查口**（可选注入）：判死落锤当刻按 taskId 查 task-output-activity 账。
 * 缺省缺席 = 不查 ⇒ 对照段如实写「未知」，失败原因与检查点留痕与现状**逐字一致**（零回归面）。
 */
export type ReadPumpLastOutputAt = (taskId: string) => number | null;

/**
 * 组装 lastActivity 结构化口径（纯函数）：信号源**以事件自带口径为准**（探测器判定拍
 *   已按三级优先钉好；事件没带（老生产者）⇒ 按「最后活动值非空」回落到 unknown 不猜级）。
 */
function lastActivityTraceOf(
  event: LostContactEvent,
  readPumpLastOutputAt: ReadPumpLastOutputAt | null
): LastActivityTrace {
  const source: LostActivitySource = event.last_activity_source ?? 'task_started_at';
  const pumpLastOutputAt = readPumpLastOutputAt?.(event.task_id) ?? null;
  return { source, at: event.last_activity_at, pumpLastOutputAt };
}

/** 结构化信封一行（分号键值；时刻原样 epoch ms —— 与文案同源同一数值，不做两套时钟）。 */
function encodeLastActivityTrace(trace: LastActivityTrace): string {
  return (
    `${LAST_ACTIVITY_TRACE_MARKER} source=${trace.source}` +
    `;at=${JSON.stringify(trace.at)}` +
    `;pump_last_output_at=${JSON.stringify(trace.pumpLastOutputAt)}`
  );
}

/**
 * 人类可读的**对照段**（拼在既有「（最后活动=…，判定时刻=…，任务=…）」之后）——
 * 泵侧时刻与结构化字段取**同一个数值**（文案与结构化同源，不许两套时钟各说各话）。
 */
function pumpContrastSegment(trace: LastActivityTrace): string {
  const pumpText = trace.pumpLastOutputAt === null ? '未知' : String(trace.pumpLastOutputAt);
  return `；泵侧最后输出活动=${pumpText}（信号源=${trace.source}）`;
}
/**
 * 交付事实读口（判死前读工作区）。
 *
 * @param taskId 任务 id（工作区落点由它决定）。
 * @param branch 工作区分支名（null = 不知道 ⇒ 读口自己兜底）。
 * @param baseRef 基点引用（null = 不知道 ⇒ 读口自己兜底）。
 * @returns 事实信封；null = **判不了**（工作区不在 / git 读不出来）—— 绝不猜成「零交付」。
 */
export type DeliveryEnvelopeReader = (
  taskId: string,
  branch: string | null,
  baseRef: string | null
) => FailedDeliveryEnvelope | null;

/**
 * 失败理由（写进 failed.output 首句 ⇒ 分类码反推的判据串 + 判定证据）。
 * 证据口径：最后活动时刻 + 判定时刻两个时间戳都带上 —— 事后查得出是哪一拍、
 *   凭什么判死（判定证据随任务行与检查点留痕双面可查）。
 *
 * @since task_1798409510735_1 追加**交付事实信封**（判死前取的工作区提交 + 未提交改动）：
 *   失败原因是判死证据的载体 ⇒ 交付事实顺着同一条串一路到底（core 任务行 → app 侧记录
 *   → 编组回报面），**不多开第二条写路径 / 不多写一份状态**。
 *   信封格式与解码只有一份（`src/core/mission/failed-delivery-envelope.ts`），
 *   判据仍只有一份（`failed-delivery-disposition.ts`）—— 本文件一行判据都不写。
 */
function timeoutFailureReason(
  prefix: string,
  event: LostContactEvent,
  policy: 'fail' | 'reassign',
  envelope: FailedDeliveryEnvelope | null,
  trace: LastActivityTrace | null
): string {
  const evidence =
    `失联探测判定 timeout（最后活动=${event.last_activity_at ?? '未知'}，` +
    `判定时刻=${event.detected_at}，任务=${event.task_id}）`;
  // —— 泵侧对照段（@since task_1798450459820_7）：人类可读时刻与结构化行**同源**
  //   （同一个数值两种写法）；误杀场景「判据停在 16:50:39、泵侧 16:53:59 仍在产出」
  //   这 3 分钟级时差自此在留痕里一眼可对，不再两处口径各说各话。
  //   现查口缺席（trace null）⇒ 两段都不追加 —— 失败原因与现状**逐字一致**。
  const contrast = trace === null ? '' : pumpContrastSegment(trace);
  const intent =
    policy === 'reassign'
      ? '；处置策略=reassign：按派单时改道策略自动改派，由既有空闲超时改道链承接'
      : '';
  // 信封**另起一行**：失败原因的第一行是人读的那句（判定证据）——
  //   失败 Notice / 取消审计链都取第一行（`firstLine`）⇒ 机器事实不许挤占人话那一行。
  //   分类码判据仍逐字不变（前缀在串首，行尾多一行不影响前缀匹配）。
  const facts = envelope ? `\n${encodeFailedDeliveryEnvelope(envelope)}` : '';
  // 结构化口径信封（`[最后活动口径]`）追加在**末行**：既有的 `[交付事实]` 断言钉在
  //   `split('\n')[1]`（有信封时第二行必须是交付事实）⇒ 口径行永远排在它后面；
  //   第一行行尾只追加人类可读对照段（既有 toContain / startsWith 断言不受影响）。
  const traceLine = trace === null ? '' : `\n${encodeLastActivityTrace(trace)}`;
  return `${prefix}${evidence}${intent}${contrast}${facts}${traceLine}`;
}

/**
 * 检查点留痕文案（先于 failTask 落 —— 留痕是「判死的证据」，失败行是「判死的结果」）。
 * 句式避开 lineage 的 BLOCKING_CHECKPOINT_RULES 词表（不冒充需求门 / 角色任务失败 /
 *   基础设施相位失败等既有语义）。
 */
function dispositionCheckpointNote(
  event: LostContactEvent,
  action: 'fail' | 'reassign',
  contrast: string
): string {
  const actionText =
    action === 'reassign'
      ? 'reassign（按改道策略改派，由既有 idle_timeout 改道链承接）'
      : 'fail（落 failed，idle_timeout 分类码）';
  return (
    `失联处置（timeout）：任务 ${event.task_id} 判定超时失联` +
    `（最后活动=${event.last_activity_at ?? '未知'}，判定时刻=${event.detected_at}）` +
    contrast +
    `⇒ 处置动作=${actionText}`
  );
}

/**
 * 读交付事实（**包住异常**）：读口抛错 / 读不出来都不许挡判死 ——
 *   判死是本节点的既有职责，交付事实只是**附加证据**（拿不到就当没有这一条事实）。
 */
function readDeliveryEnvelopeSafely(
  options: LostContactTimeoutDispositionOptions,
  task: DispositionTaskView,
  taskId: string,
  logger: (line: string) => void
): FailedDeliveryEnvelope | null {
  const reader = options.readDeliveryEnvelope;
  if (!reader) return null;
  try {
    return reader(taskId, task.workspace?.branch ?? null, task.workspace?.baseRef ?? null);
  } catch (error) {
    logger(
      `[probe-disposition] 交付事实读取失败（任务=${taskId}）：` +
        `${error instanceof Error ? error.message : String(error)}`
    );
    return null;
  }
}

/** 收编失联事件处置节点（组合根 / 测试装配）。 */
export function createLostContactTimeoutDispositionNode(
  options: LostContactTimeoutDispositionOptions
): LostContactTimeoutDispositionNode {
  const prefix = options.failurePrefix ?? PROBE_TIMEOUT_FAILURE_PREFIX;
  const policy = options.policy ?? 'fail';
  const readPumpLastOutputAt = options.readPumpLastOutputAt ?? null;
  const logger = options.logger ?? ((): void => undefined);
  // 同一节点生命周期内，一条任务只处置一次（探测器一拍可能对同一任务重复直投 ——
  //   timeout / stalled 互不排斥；防重表让第二次起全部 skipped，不重复写终态面）。
  const handled = new Set<string>();

  return {
    handle(event: LostContactEvent): { action: 'failed' | 'skipped'; reason?: string } {
      try {
        // 只认 timeout 判据：stalled / session_vanished 的处置语义不在本单范围
        //   （stalled 是「疑似慢」，session_vanished 的收口归 orphan-task-reconcile）。
        if (event.type !== 'timeout') {
          return { action: 'skipped', reason: `事件类型 ${event.type} 不在 timeout 处置范围` };
        }
        // 事件不带 missionId（探测器形状如此）⇒ 必须 getState 查任务行再取，查不到就跳过。
        const task = (options.getState().tasks ?? []).find((item) => item.id === event.task_id);
        if (!task) {
          return { action: 'skipped', reason: '任务不在世界态（已收口或换代）' };
        }
        if (isTerminalTaskStatus(task.status)) {
          return { action: 'skipped', reason: `任务已是终态（${task.status}）` };
        }
        // —— 执行体活性复核（@since task_1798465934725_7 · 长静默命令失联误杀修复）——
        //   落锤前最后一道闸：执行体**仍在跑** + 执行层有同一把 idle 尺 ⇒ 这次 timeout
        //   判定站不住（worker 正在跑一条无输出的长命令 ⇒ 事件流静默 ≠ 失联）⇒
        //   不落 failed，活动锚刷到判定时刻（idle 从新锚起算），并留痕写明顺延理由。
        //   护栏只在**有活证据**时顺延（`absent` / `unknown` ⇒ 照旧判死，放宽面为零）；
        //   任务没带 idle 尺（没人替我们收尸）或刷不了锚 ⇒ 照旧判死（判死权不外流）。
        //   顺延**不**占幂等防重表（`handled`）⇒ 真失联时同一条任务仍能被后续事件处置。
        const liveness = readExecutionLiveness(options.readExecutionLiveness, event.task_id);
        const canRefreshAnchor = typeof options.refreshActivityAnchor === 'function';
        if (
          canRefreshAnchor &&
          verdictDefersForLiveExecution(liveness, hasExecutionIdleRuler(task))
        ) {
          const anchorAt = event.detected_at;
          try {
            options.refreshActivityAnchor?.(event.task_id, anchorAt);
          } catch (error) {
            logger(
              `[probe-disposition] 活动锚刷新失败（任务=${event.task_id}）：` +
                `${error instanceof Error ? error.message : String(error)}`
            );
          }
          const deferNote =
            `失联处置复核（timeout）：任务 ${event.task_id} 的执行体仍在运行` +
            `（判定时刻=${event.detected_at}）⇒ 判死不成立（长静默命令在跑，事件流静默 ≠ 失联；` +
            `执行层持同一把 idle 尺 ⇒ 判死交执行层裁决）` +
            `⇒ 顺延：活动锚已刷新到判定时刻（idle 从新锚起算），不落 failed`;
          if (task.missionId && options.checkpoint) {
            try {
              options.checkpoint(task.missionId, deferNote);
            } catch (error) {
              logger(
                `[probe-disposition] 顺延留痕失败（mission=${task.missionId}，任务=${event.task_id}）：` +
                  `${error instanceof Error ? error.message : String(error)}`
              );
            }
          }
          logger(`[probe-disposition] 失联处置复核：任务 ${event.task_id} 执行体仍在 ⇒ 顺延不判死`);
          return {
            action: 'skipped',
            reason: '执行体仍在（长静默命令在跑）⇒ 顺延不判死，活动锚已刷新',
          };
        }
        if (handled.has(event.task_id)) {
          return { action: 'skipped', reason: '同节点已处置过该任务（幂等防重）' };
        }
        handled.add(event.task_id);

        // ⓿ 判死**前**取交付事实（@since task_1798409510735_1）：工作区里已经攒下了什么
        //   （提交 + 未提交改动）。事实随失败原因带下去 ⇒ 编组相位的判据拿得到交付事实
        //   ⇒ 失联判死路径上 P3-R2 的 hold 档（idle_timeout + 非空 WIP ⇒ 不连坐）可达。
        //   读不出来（null）⇒ 不带事实 ⇒ 判据落回既有口径（逐字不变，绝不猜成零交付）。
        const envelope = readDeliveryEnvelopeSafely(options, task, event.task_id, logger);

        // ⓪ 判死**落锤当刻**现查泵侧最后输出活动（@since task_1798450459820_7）：
        //   信号源与判据时刻已在事件里（判定拍钉的）；泵侧对照是此刻的账面读数
        //   —— 事后补查会对不上「落锤那一拍看见什么」，现查才有复盘价值。
        //   现查口缺席 = 既有装配（不传新口）⇒ trace 不算、两段不追加（逐字现状）。
        const trace =
          readPumpLastOutputAt === null ? null : lastActivityTraceOf(event, readPumpLastOutputAt);

        // ① 先留痕（判定证据：stalled/timeout 时间戳随检查点落编组账），再落失败。
        const note = dispositionCheckpointNote(
          event,
          policy,
          trace === null ? '' : pumpContrastSegment(trace)
        );
        if (task.missionId && options.checkpoint) {
          try {
            options.checkpoint(task.missionId, note);
          } catch (error) {
            logger(
              `[probe-disposition] 检查点留痕失败（mission=${task.missionId}，任务=${event.task_id}）：` +
                `${error instanceof Error ? error.message : String(error)}`
            );
          }
        }

        // ② 落 failed：前缀 `空闲超时：` ⇒ 引擎反推出 idle_timeout 分类码 ⇒
        //    task.failed 事件沿总线进既有处置链（留痕 / 改道裁决）。
        const reason = timeoutFailureReason(prefix, event, policy, envelope, trace);
        const settled = options.failTask(event.task_id, reason);
        if (settled instanceof Promise) {
          // 宿主给了异步写口：只盯失败面（成功与否由宿主写口自己负责），不挡调用方。
          void settled.catch((error: unknown) => {
            logger(
              `[probe-disposition] 异步落失败失败（任务=${event.task_id}）：` +
                `${error instanceof Error ? error.message : String(error)}`
            );
          });
        }
        logger(
          `[probe-disposition] 失联处置：任务 ${event.task_id} 已按 timeout 判据落 failed` +
            `${task.missionId ? `（编组=${task.missionId}，已留痕）` : ''}`
        );
        return { action: 'failed' };
      } catch (error) {
        // 处置抛错只 warn 不上抛：本节点跑在 deliver 直投路径上，抛错会被探测器的
        //   重试 / 死信面当成「投递失败」—— 处置失败不污染必达通知的判定。
        logger(
          `[probe-disposition] 处置异常（任务=${event.task_id}）：` +
            `${error instanceof Error ? error.message : String(error)}`
        );
        return { action: 'skipped', reason: '处置抛错（已记日志，不上抛）' };
      }
    },
  };
}

// ============================================================================
// 工作区交付事实读口（@since task_1798409510735_1）
// ============================================================================

/**
 * 工作区交付事实读口的装配选项。
 *
 * why 在本文件（gateway service 层）而不是 core/mission：判据（core/mission）是**纯函数**，
 *   零 IO；读工作区 git 是 IO，落在 service 层（与 `delivery-merge-node.ts` 同款纪律：
 *   spawnSync + 超时 + 有界缓冲 + 失败即「判不了」）。
 */
export interface WorkspaceDeliveryEnvelopeOptions {
  /** 数据根目录（工作区落点 `<dataDir>/task-workspaces/<taskId>/worktree`）。 */
  readonly dataDir: string;
  /** git 调用口（测试注入；缺省 child_process.spawnSync）。 */
  readonly runner?: typeof spawnSync;
  /** 单次 git 调用超时（毫秒；缺省 3000 —— 判死路径不许被一个慢 git 拖住）。 */
  readonly timeoutMs?: number;
}

/** 单次 git 调用的上限（状态清单可能不小；超了即「判不了」，不无限吃内存）。 */
const GIT_MAX_BUFFER = 8 * 1024 * 1024;

/**
 * 工作区事实：分支的创建基点（reflog 的 `Created from <sha>`）。
 *
 * why 用 reflog 而不是 merge-base：分支的 reflog 记着它**被创建时的那个提交**
 *   （`branch: Created from <sha>`）—— 那就是工作区的登记基点，一字不差；
 *   merge-base 会随 master 推进而漂（分支被并回 master 后 merge-base 就成了 head，
 *   「基点 ≠ head」这条判据会假阴性）。
 * why 解析不出就退 merge-base：reflog 可能被 gc 剪掉 ⇒ 退一步也认 fork point；
 *   两步都拿不到 ⇒ 基点判不了（null）⇒ 交付状态判不了（**不猜**）。
 *
 * why merge-base 退路的结果**等于 head 时按「判不了」处理**：`baseRef` 缺省是 `HEAD`
 *   （工作区合同面没写基点引用时的缺省），`merge-base HEAD HEAD` 恒等于 head ——
 *   拿这个当基点会把「基点没查出来」说成「零交付」（head == base ⇒ `state: 'none'`），
 *   那是**猜**不是事实。基点判不了就老实判不了（`unknown`）⇒ 判据落回既有口径。
 */
function readWorkspaceBaseCommit(
  git: (args: readonly string[]) => string | null,
  branch: string | null,
  baseRef: string | null,
  head: string
): string | null {
  if (branch) {
    const reflog = git(['reflog', 'show', '--format=%gs', branch]);
    if (reflog) {
      const created = /Created from ([0-9a-f]{7,40})/.exec(reflog);
      if (created) return created[1];
    }
  }
  const mergeBase = git(['merge-base', 'HEAD', baseRef && baseRef.length > 0 ? baseRef : 'HEAD']);
  const trimmed = mergeBase?.trim() ?? '';
  if (trimmed.length === 0) return null;
  // merge-base 落回 head ⇒ 没查出来（不是「基点就是 head」）⇒ 判不了。
  return trimmed === head.trim() ? null : trimmed;
}

/**
 * 建一个**工作区交付事实读口**：判死前读工作区的提交与未提交改动。
 *
 * what：读三样（全部有界、失败即「判不了」）：
 *   - head 提交（`git rev-parse HEAD`）；
 *   - 登记基点（分支 reflog 的 `Created from`，退 merge-base）；
 *   - 未提交改动计数（`git status --porcelain -z`：脏文件 + 未跟踪文件）。
 * then：合成交付状态（**判据单源**：`failedDeliveryState`）⇒ 事实信封（只搬事实，不判）。
 *
 * why 不读登记处 `registry.json`：那份登记处是**全量任务**的账（本机实测 85MB），
 *   判死路径上整份读进来会把内存与事件循环一起拖垮；工作区本身（git）才是那一刻的真相。
 */
export function createWorkspaceDeliveryEnvelopeReader(
  options: WorkspaceDeliveryEnvelopeOptions
): DeliveryEnvelopeReader {
  const runner = options.runner ?? spawnSync;
  const timeoutMs = options.timeoutMs ?? 3000;
  return (taskId, branch, baseRef): FailedDeliveryEnvelope | null => {
    const directory = path.join(options.dataDir, 'task-workspaces', taskId, 'worktree');
    const git = (args: readonly string[]): string | null => {
      let result: ReturnType<typeof spawnSync>;
      try {
        result = runner('git', ['-C', directory, ...args], {
          encoding: 'utf8',
          timeout: timeoutMs,
          windowsHide: true,
          maxBuffer: GIT_MAX_BUFFER,
        });
      } catch {
        return null;
      }
      if (result.error || result.status !== 0) return null;
      const text = typeof result.stdout === 'string' ? result.stdout : '';
      return text.length > 0 ? text : null;
    };
    const head = git(['rev-parse', 'HEAD']);
    if (!head) return null;
    const base = readWorkspaceBaseCommit(git, branch, baseRef, head.trim());
    const status = git(['status', '--porcelain', '-z']);
    // 状态清单读不出来（超时 / 缓冲超限）⇒ 改动数判不了（按 0 记 ⇒ 只保留提交级那条尺）。
    const dirtyPaths = status === null ? 0 : status.split('\0').filter((entry) => entry.length > 0).length;
    return {
      state: failedDeliveryState({ headCommit: head.trim(), baseCommit: base }),
      headCommit: head.trim(),
      baseCommit: base,
      dirtyPaths,
    };
  };
}

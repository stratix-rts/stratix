/**
 * 运行中任务的「输出活动」台账（进程内、有界）—— 让派单方读面看得见「输出冻结」。
 *
 * ============ 为什么需要它（@since task_1797857393388_25 · mission_1797857356161_36）============
 * m33-R2（task_1797846176599_14）实证：CC 上游慢调用期间**不产生输出事件**，转写里只写下
 *   `api-request`（请求已发出）⇒ ②级探活判「活」⇒ 看门狗顺延 ⇒ 15 分钟的 idle 硬顶**从未生效**，
 *   最后靠 45 分钟墙钟判死。当时派单方**只能肉眼盯 envelope tail** —— 机器读不到
 *   「这条任务多久没产出」。本台账把「最近一次被观测到还在产出」的时刻显式化 ⇒ 读面能算冻结时长。
 *
 * ============ 观测点（单一事实源 · 与接线一致）============
 * 观测点是 **gateway 组合根包住存储件写口的那一层**：`ServiceStorage.persistTask`
 *   （src/stratix-gateway/index.ts —— `baseStorage.persistTask` 外面套一层观测再转发）。
 *   why 是这一个点：它是 service 进程内**任务快照落库的唯一写口** ——
 *   执行环（app 层 task-service 的 `persistTask` 依赖注入）、goal 服务、program 服务、
 *   评审服务、路径授权服务**五条写路径全部经它**（见 stratix-service.ts:596 与 index.ts 的落库接线）。
 *   上游最常见的来源是 app 层的「运行中产出快照落库」（`persistRunningOutputSnapshot`，
 *   节流拍 `OUTPUT_ACTIVITY_EVENT_INTERVAL_MS` = 60s）—— 但本台账的口径是
 *   **写口收到的快照形状**，不是那个函数本身（后者在 app 层，本单的写范围够不着，
 *   也不该为了观测去改 app 层的判死口径）。
 *
 * ============ 口径（记什么 / 不记什么）============
 *   - **只记 running + 非空 output**：运行中才有「还在产出」这回事；
 *     终态快照落的是失败原因 / 全文（不是产出的证据）⇒ 不记；
 *     运行中但 output 为空（首轮还没吐字 / 产出被清空）⇒ 不是输出活动 ⇒ 不记。
 *   - **只记有信息量的 output**（@since task_1798406627999_3）：剥掉空白 / 纯标点与进度符
 *     （`.` / `…` / 进度条）后为空 ⇒ 那不是「在产出」，只是进度噪声 ⇒ 不记
 *     （判据单源：`app/services/cli-transport/output-informative`）。
 *     事故形态（task_1798396193931_7 · dsh 车道）：98 分钟只吐 348 字符的进度点、零文件写入 ——
 *     按旧口径那 348 字符会把「这条任务多久没产出」读成「刚出过声」⇒ 读面骗人。
 *   - 其余相位（queued / awaiting_approval / completed / failed …）一律不记。
 *
 * ============ 已知偏差（写在这儿，别让人误读）============
 *   - 精度：上游产出快照的节流拍是 60s ⇒ 记下的时刻**不晚于**真实最后一次产出、
 *     且**不早于**它 60s 以上（落库拍发生在产出之后）⇒ 冻结时长**偏保守**（宁报长不报短）。
 *   - 盲区：产出全部落在**开轮后 60s 内**且此后不再产出 ⇒ 一次快照都不落 ⇒ 读面回 null（未知）。
 *   - 进程内：服务重启即清空（读口回 null = 未知，**不假装对过账**）。
 *   - 有界：条目数上限 {@link TASK_OUTPUT_ACTIVITY_LEDGER_MAX_ENTRIES}，超限丢最久没观测到的
 *     （perf 硬约束：数据不许无限增长）。
 */

import { hasInformativeOutput } from '../../app/services/cli-transport/output-informative';

/** 台账条目上限（条）—— 任务数受契约上限钉死，此值是双保险。 */
export const TASK_OUTPUT_ACTIVITY_LEDGER_MAX_ENTRIES = 512;

/** 一条任务的输出活动读数。 */
export interface TaskOutputActivityReading {
  /** 任务 id。 */
  readonly taskId: string;
  /** 最近一次**被观测到还在产出**的时刻（ms 时间戳）。 */
  readonly lastOutputAt: number;
}

/** 落库记录里本台账要看的窄投影（只读 id / 相位 / 产出）。 */
export interface TaskOutputActivityObservation {
  readonly id: string;
  readonly status: string;
  readonly output?: string | null;
}

export interface TaskOutputActivityLedger {
  /** 观测一次落库记录（运行中 + 有产出 ⇒ 记一笔输出活动）。 */
  observe: (record: TaskOutputActivityObservation) => void;
  /** 读一条任务的输出活动读数（没观测过 ⇒ null = 未知）。 */
  read: (taskId: string) => TaskOutputActivityReading | null;
  /**
   * **工作区进展喂食口**（@since task_1798415958456_27 · R2 返修 · 需求①）——
   *   由失联探测的标记泵在「工作区探针判定有真进展」时调用：
   *   把该时刻记进本台账（与输出活动同一台账、同一读面）。
   *
   * ============ 与输出活动的关系（单一台账，两种喂食点）============
   *   - 喂食点 A（既有）：gateway 组合根的落库观测点 —— 「执行体吐了字」；
   *   - 喂食点 B（本单新增）：boot 标记泵 × cli-transport/workspace-progress.ts ——
   *     「工具调用阶段」的 HEAD 前移 / 脏状态变化 / 活子进程。
   *   why 同一台账：MCP 读面（`stratix_task_status` 的 `output_activity`）只有一个
   *   读口，判死口径吃的就是它 —— 分台账会让读面漏掉 B 路喂的饭；
   *   why 观测点仍是单一事实源：本函数只是把「工作区证据」换算成同一张表里的时刻。
   *
   * 口径：taskId 空串不记（键缺失）；其余不判内容 —— 「有没有进展」由探针裁决，
   *   本函数只管落时刻（与 observe 不判 git 事实对偶：各喂食点自证资格）。
   */
  markWorkspaceProgress: (taskId: string, at?: number) => void;
}

/**
 * 造一台输出活动台账。
 *
 * @param options.now 时钟注入口（缺省 Date.now）；单测注入可控时钟。
 * @param options.maxEntries 条目上限（缺省 {@link TASK_OUTPUT_ACTIVITY_LEDGER_MAX_ENTRIES}）。
 */
export function createTaskOutputActivityLedger(options?: {
  readonly now?: () => number;
  readonly maxEntries?: number;
}): TaskOutputActivityLedger {
  const now = options?.now ?? Date.now;
  const maxEntries = Math.max(1, options?.maxEntries ?? TASK_OUTPUT_ACTIVITY_LEDGER_MAX_ENTRIES);
  // taskId → 最近一次被观测到还在产出的时刻；插入序 = 观测序（淘汰丢最久没观测到的）。
  const lastActivityByTask = new Map<string, number>();

  return {
    observe: (record: TaskOutputActivityObservation): void => {
      // 没有 id ⇒ 记不下来（键缺失）⇒ 不记。
      if (typeof record?.id !== 'string' || record.id.length === 0) return;
      // 终态不是「还在产出」的证据（终态落的是失败原因 / 全文）。
      if (record.status !== 'running') return;
      // 运行中但没有产出 ⇒ 没有输出活动（首轮还没吐字 / 产出被清空）。
      if ((record.output ?? '').length === 0) return;
      // —— 只有进度点 / 纯标点的产出**不是**输出活动（@since task_1798406627999_3）——
      //   判据单源：app/services/cli-transport/output-informative（剥掉标点后为空 ⇒ 零信息量）。
      if (!hasInformativeOutput(record.output)) return;
      // 重插一次 ⇒ 插入序即观测序（LRU 淘汰）。
      lastActivityByTask.delete(record.id);
      lastActivityByTask.set(record.id, now());
      while (lastActivityByTask.size > maxEntries) {
        const oldest = lastActivityByTask.keys().next();
        if (oldest.done === true) break;
        lastActivityByTask.delete(oldest.value);
      }
    },
    read: (taskId: string): TaskOutputActivityReading | null => {
      const lastOutputAt = lastActivityByTask.get(taskId);
      if (lastOutputAt === undefined) return null;
      return { taskId, lastOutputAt };
    },
    markWorkspaceProgress: (taskId: string, at?: number): void => {
      // 键缺失不记（与 observe 同口径）；时刻缺省 = 此刻。
      if (typeof taskId !== 'string' || taskId.length === 0) return;
      lastActivityByTask.delete(taskId);
      lastActivityByTask.set(taskId, at ?? now());
      while (lastActivityByTask.size > maxEntries) {
        const oldest = lastActivityByTask.keys().next();
        if (oldest.done === true) break;
        lastActivityByTask.delete(oldest.value);
      }
    },
  };
}

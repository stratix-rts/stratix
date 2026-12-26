/**
 * 文件职责：**执行体能力枚举**（六执行体 × 三能力）+ **标准问进度的分派口径**——
 *   「问进度」这一个动作按执行体能力分派到不同支路（活体投喂 / 只读尾 / 验尸 / 兜底）。
 *   依据：reports/design/executor-capability-matrix.md §2.1（能力枚举）与 §2.3（分派伪码）。
 * 输入：执行体标识（agentKind 词表内的 kind）+ 任务相位。
 * 输出：能力判定（ExecutorCapabilities）与分派计划（AskProgressBranch）。
 * 禁止事项：
 *   1. 在这里做 IO —— 本模块是**纯静态表**（core 零 IO 铁律 LAW-2）：env 解析在 app/gateway 层；
 *   2. 把能力判定散进各工具 —— **单源模块**：工具只读这份表，不另抄一份（抄两份必然漂移）；
 *   3. 改写矩阵里的判定 —— 表值照抄 §2.1，改判据要回设计文档改口径，不在代码里私自放宽；
 *   4. 认 task / mission —— 本模块只认「执行体能力」与「相位词」，不认识 stratix 的实体。
 *
 * ============ 六执行体 × 三能力（抄 reports/design/executor-capability-matrix.md §2.1）============
 *   | 执行体      | canSteer | canReadSession | canProbe |
 *   |-------------|----------|----------------|----------|
 *   | kimi        | yes      | yes            | yes      |
 *   | openclaw    | yes      | yes            | partial  |
 *   | claude-code | no       | yes            | yes      |
 *   | minimax     | partial  | yes            | yes      |
 *   | dsh         | no       | yes            | yes      |
 *   | opencode    | yes      | yes            | yes      |
 *
 * canSteer 的含义：**活体旁支提问**（不中断主轮地问一句「报告当前进度」）。
 *   - yes：执行体有注入口（openclaw pending_inputs / opencode session_inbox / kimi btw）；
 *   - no：通道级没有（claude-code / dsh —— 中止+续轮是另一回事，不算「不中断」）；
 *   - partial：存储面有、通道面没有（minimax sidechats —— 存得下不等于投得进去）。
 *
 * ============ 探针判定词表 ProbeVerdict：单一事实源（2026-12-26 更新，task_1798265281809_66）============
 *   本文件是 ProbeVerdict 的**唯一**定义处。app 层声明表
 *   src/app/services/cli-transport/executor-capabilities.ts 只 `export type { ProbeVerdict } from` 本文件
 *   （转发不算第二处定义 —— LAW-5 口径）。更新缘由：此前那份自己另写了一份同形类型 ⇒ 架构铁律
 *   LAW-5 红；改为转发后转绿，类型形状一字未变。
 *   运行时可枚举的三值词表 PROBE_VERDICTS 只有 app 层那一份 —— 本文件不另抄（core 侧没有消费方），
 *   其取值由类型注解钉到本文件的 ProbeVerdict 上。
 */

/**
 * 探针判定档位（三档：yes / partial / no —— 与设计文档 §2.1 同形）。
 * 唯一定义处（LAW-5 契约单一事实源）；app 层 cli-transport/executor-capabilities.ts 只转发，不另写。
 */
export type ProbeVerdict = 'yes' | 'partial' | 'no';

/** 一个执行体的三项能力判定。 */
export interface ExecutorCapabilities {
  /** 活体旁支提问（不中断主轮）。 */
  readonly canSteer: ProbeVerdict;
  /** 会话读取（含死后验尸）。 */
  readonly canReadSession: ProbeVerdict;
  /** 产出证据之外的探活信号。 */
  readonly canProbe: ProbeVerdict;
}

/** 能力矩阵覆盖的执行体（六个；词表照抄设计文档 §2.1，不多不少）。 */
export const EXECUTOR_CAPABILITY_KINDS = [
  'kimi',
  'openclaw',
  'claude-code',
  'minimax',
  'dsh',
  'opencode',
] as const;

/** 能力矩阵覆盖的执行体标识。 */
export type ExecutorCapabilityKind = (typeof EXECUTOR_CAPABILITY_KINDS)[number];

/**
 * 能力表（**单一事实源**）。
 *
 * why 冻结成静态表而不是运行时探测：探测要真机跑一遍执行体（探针协议 §2.4 的 T1–T5），
 *   问进度是**父会话的高频动作**，不能每次都去戳一遍磁盘；判定有变时回设计文档改口径。
 */
export const EXECUTOR_CAPABILITIES: Readonly<Record<ExecutorCapabilityKind, ExecutorCapabilities>> =
  Object.freeze({
    kimi: { canSteer: 'yes', canReadSession: 'yes', canProbe: 'yes' },
    openclaw: { canSteer: 'yes', canReadSession: 'yes', canProbe: 'partial' },
    'claude-code': { canSteer: 'no', canReadSession: 'yes', canProbe: 'yes' },
    minimax: { canSteer: 'partial', canReadSession: 'yes', canProbe: 'yes' },
    dsh: { canSteer: 'no', canReadSession: 'yes', canProbe: 'yes' },
    opencode: { canSteer: 'yes', canReadSession: 'yes', canProbe: 'yes' },
  });

/**
 * 未知执行体的能力判定（**兜底**：一律按「什么都不行」算）。
 *
 * why 不是「按能读会话算」：能力表是**六执行体的实测结论**，词表外的东西（含 codex 这类
 *   本矩阵未覆盖的执行体、自定义 agent）没有实测过 —— 按「大概率能」处理 = 拿没验证的假设
 *   去打扰一个活着的任务。兜底走 output_tail（stdout 尾部）永远安全。
 */
export const UNKNOWN_EXECUTOR_CAPABILITIES: ExecutorCapabilities = Object.freeze({
  canSteer: 'no',
  canReadSession: 'no',
  canProbe: 'no',
});

/** 能力解析结果（执行体标识 + 是否在矩阵内 + 判定）。 */
export interface ExecutorCapabilityResolution {
  /** 执行体标识（认不得时为 null —— null 与「认得但判定为 no」是两件事）。 */
  readonly executor: string | null;
  /** 是不是矩阵覆盖的执行体。 */
  readonly known: boolean;
  /** 判定结果（认不得时 = UNKNOWN_EXECUTOR_CAPABILITIES）。 */
  readonly capabilities: ExecutorCapabilities;
}

/**
 * 查执行体能力（认不得 ⇒ 兜底判定 + known=false）。
 *
 * @param executor 执行体标识（agentKind 词表内的 kind；空 / 未知一律兜底）。
 */
export function resolveExecutorCapabilities(
  executor: string | null | undefined
): ExecutorCapabilityResolution {
  const kind = typeof executor === 'string' ? executor.trim() : '';
  if (kind.length === 0) {
    return { executor: null, known: false, capabilities: UNKNOWN_EXECUTOR_CAPABILITIES };
  }
  const table = EXECUTOR_CAPABILITIES as Readonly<Record<string, ExecutorCapabilities | undefined>>;
  const capabilities = table[kind];
  if (!capabilities) {
    return { executor: kind, known: false, capabilities: UNKNOWN_EXECUTOR_CAPABILITIES };
  }
  return { executor: kind, known: true, capabilities };
}

/** 问进度的分派支路（四条，与设计文档 §2.3 的分派表一一对应）。 */
export type AskProgressBranch =
  /** 活体 + canSteer=yes：投喂「报告当前进度」（不中断主轮）。 */
  | 'steer'
  /** 活体 + 不打扰：只读尾部 20 条。 */
  | 'read_tail'
  /** 死体：验尸读尾。 */
  | 'autopsy'
  /** 兜底：既没有可读的执行体会话，也不是活体/死体可问 —— 走既有 output_tail。 */
  | 'fallback';

/** 终态任务词表（死体 = 验尸读尾的对象）。 */
export const ASK_PROGRESS_DEAD_STATUSES: readonly string[] = ['completed', 'failed', 'cancelled'];

/**
 * 分派计划（**纯函数**：给定相位与能力，判定走哪条支路）。
 *
 * why 分派口径住在 core 而不是工具里：这是「问进度」这件事的**规则**，
 *   工具只负责执行（投喂 / 读库 / 回执）。规则与执行分家 ⇒ 规则能被单测钉住，
 *   工具换实现时规则不动。
 *
 * 口径（抄设计文档 §2.3 的分派表）：
 *   - 活体 + canSteer=yes ⇒ steer（投喂，不中断主轮）；
 *   - 活体 + 其余（含 partial / no）⇒ read_tail（只读尾 20 条，**不打扰**）；
 *   - 死体 ⇒ autopsy（验尸读尾 —— 与活体同一 schema）；
 *   - 其余相位（queued / awaiting_approval：还没开跑，没什么可问）⇒ fallback。
 *
 * @param status 任务相位（task 域的相位词）。
 * @param capabilities 执行体能力判定。
 */
export function planAskProgress(
  status: string,
  capabilities: ExecutorCapabilities
): AskProgressBranch {
  if (status === 'running') {
    return capabilities.canSteer === 'yes' ? 'steer' : 'read_tail';
  }
  if (ASK_PROGRESS_DEAD_STATUSES.includes(status)) {
    return 'autopsy';
  }
  return 'fallback';
}

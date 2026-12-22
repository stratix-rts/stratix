/**
 * 文件职责：**模型切换事实的纯模型**（@since task_1797910368377_15）—— 四件事：
 *   ① `resolveModelSwitch`：从「名义模型 / 实跑模型 / 触发源」判定**是不是一次模型切换**，
 *      是则产出一条 `ModelSwitchEvent`（**不可静默**），不是则回 null（没切换就别刷事件）；
 *   ② `mergeModelFact` / `noteActualModel`：把事件（或一次「实跑模型已回报」的更新）并进
 *      **任务的模型事实**（双字段：名义 + 实跑）；
 *   ③ `projectModelFact`：**面板读数的唯一投影口径**（面板不许自己拼字段、不许自持第二份状态）；
 *   ④ `isSameModel`：名义 / 实跑的**同一性判定**（provider 前缀差异不算换模型）。
 * 输入：事件素材（任务 id / 时刻 / 触发源 / 两个模型名）。
 * 输出：模型切换事件 / 任务模型事实 / 面板读数投影。
 * 禁止事项：
 *   1. **任何 import** —— 本文件是 core 纯模块（LAW-2 零 IO），与 usage-extract.ts 同一条纪律；
 *   2. 在这里做 IO / 摸时钟 / 生成随机数 —— `at` 由调用方给，这里只消费；
 *   3. 编造模型名 —— 读不到就是 null（**「实跑未回报」不等于「实跑是默认模型」**）；
 *   4. 在这里判定「有没有切换」的**业务口径**之外的东西 —— 熔断 / 适配器语义归各自模块，
 *      本模块只做「两个模型名 + 触发源 ⇒ 要不要出一条事件」的纯裁决。
 *
 * 背景（为什么有这一层）：codex#69875 的现场是**官方面板互斥** —— 用户自选 A，
 *   Messages 面板显示实跑 B，Usage 面板却 100% A 且不列 B ⇒ 「静默路由」成了大众话题。
 *   Stratix 对齐的做法是：**名义（请求的）与实跑（usage 回执自报的）同时记账**，
 *   两者不一致时**必产一条切换事件**（不许静默），面板只从这一份台账投影读数。
 */

/** 触发源词表 —— 「哪一路把这次执行改道了」。 */
export const MODEL_SWITCH_SOURCES = [
  /** usage 回执自报的**实跑模型**与**名义模型**不一致（静默路由 / 换模型跑）。 */
  'usage_receipt',
  /** 角色绑定了模型，但这家 CLI **不支持指定模型** ⇒ 绑定没兑现（实跑 = CLI 默认）。 */
  'binding_unsupported',
  /** CLI 通道适配器**降级 / fallback**（自报走了别的模型或别的路由）。 */
  'channel_fallback',
  /** **熔断改道**：熔断器把这一轮放到探活 / 试通路径上（通道降级后的改道那一拍）。 */
  'breaker_reroute',
] as const;

/** 触发源（见 {@link MODEL_SWITCH_SOURCES}）。 */
export type ModelSwitchSource = (typeof MODEL_SWITCH_SOURCES)[number];

/**
 * 触发源的人话标签（会话埋点 / 日志 / 面板共用**同一份**）。
 *
 * why 集中在这里：标签散落各面就会漂移（面板说「降级」、日志说「fallback」）——
 *   同一个词两套说法，值班的人对不上账。
 */
export const MODEL_SWITCH_SOURCE_LABELS: Readonly<Record<ModelSwitchSource, string>> = {
  usage_receipt: 'usage 回执',
  binding_unsupported: '模型绑定未生效',
  channel_fallback: '通道降级',
  breaker_reroute: '熔断改道',
};

/**
 * 一条**模型切换事件** —— 「这一次执行，名义与实跑（或路由）出了变化」的留证。
 *
 * 双字段是硬口径：**名义模型**（请求的）与**实跑模型**（usage 回执自报的）**同时**在场：
 *   - 只有名义 ⇒ 绑定没兑现 / 路由变了但实跑还没回报；
 *   - 只有实跑 ⇒ 名义没记录（不该发生，但不许编一个名义出来）；
 *   - 两个都有且不等 ⇒ 静默路由（本仓要根治的那一类）。
 */
export interface ModelSwitchEvent {
  readonly taskId: string;
  /** 事件时刻（ms 时间戳；由调用方给 —— 本模块不摸时钟）。 */
  readonly at: number;
  /** 触发源（见 {@link MODEL_SWITCH_SOURCES}）。 */
  readonly source: ModelSwitchSource;
  /** 名义模型（**请求的**那个）；没有 ⇒ null（不编）。 */
  readonly nominalModel: string | null;
  /** 实跑模型（**usage 回执自报的**那个）；CLI 没回报 ⇒ null（不拿默认模型冒充）。 */
  readonly actualModel: string | null;
  /** agent 种类（触发那一拍的通道种类；缺省 = 不带这个键）。 */
  readonly kind?: string;
  /** 那一轮的 runId（与传输层 run 上下文同源；缺省 = 不带这个键）。 */
  readonly runId?: string;
  /** 人话补充（为什么改道）；缺省 = 不带这个键。 */
  readonly detail?: string;
}

/** 判定素材（{@link ModelSwitchEvent} 的宽松输入：两个模型都可缺席）。 */
export interface ModelSwitchInput {
  readonly taskId: string;
  readonly at: number;
  readonly source: ModelSwitchSource;
  readonly nominalModel?: string | null;
  readonly actualModel?: string | null;
  readonly kind?: string;
  readonly runId?: string;
  readonly detail?: string;
}

/** 模型名归一（trim + 小写）；空串 ⇒ null（空不是模型名）。 */
function normalizeModel(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed.toLowerCase();
}

/**
 * 两个模型名**是不是同一个**（provider 前缀差异不算换模型）。
 *
 * why 要这一层：`provider/model` 形态（openclaw / minimax / kimi 的模型 id）是仓内既有形态，
 *   名义写 `glm-5.4`、回执写 `newapi/glm-5.4` 时**并没有换模型** —— 按字符串不等判成切换
 *   会刷一堆假事件（那正是「不可静默」的反面：噪声淹没真信号）。
 *
 * 口径：去空白 + 小写后逐字相等 ⇒ 同一个；一侧是 `provider/model`、另一侧是它的 `model` 段
 *   ⇒ 同一个；否则 ⇒ 不同（**不猜** provider 是不是同一家）。
 */
export function isSameModel(left: string | null | undefined, right: string | null | undefined): boolean {
  const a = normalizeModel(left);
  const b = normalizeModel(right);
  if (a === null || b === null) return false;
  if (a === b) return true;
  const tail = (value: string): string => {
    const slash = value.lastIndexOf('/');
    return slash >= 0 ? value.slice(slash + 1) : value;
  };
  return tail(a) === tail(b);
}

/**
 * 判定「这一次执行是不是一次模型切换」—— **纯函数**；是 ⇒ 产出一条事件，不是 ⇒ null。
 *
 * 逐源判据（why 这么判）：
 *   - `usage_receipt`：**名义与实跑都在场且不是同一个模型** ⇒ 切换（静默路由）。
 *     名义缺席 ⇒ 判不了（回 null，**不拿实跑冒充名义**）；实跑缺席 ⇒ 没有回执可比（null）。
 *     两者同一个模型 ⇒ 没切换（null —— 没切换就别刷事件）。
 *   - `binding_unsupported`：**名义在场** ⇒ 必产（绑定没兑现也是「模型没按请求跑」，
 *     实跑未知就写 null —— 不知道就是不知道，不拿 CLI 默认模型冒充）。
 *   - `channel_fallback`：**必产**（适配器自报降级 / fallback 本身就是改道）。
 *   - `breaker_reroute`：**必产**（熔断把这一轮改道到探活路径 —— 路由变了，得说出来）。
 */
export function resolveModelSwitch(input: ModelSwitchInput): ModelSwitchEvent | null {
  const nominalModel = normalizeModel(input.nominalModel) === null ? null : input.nominalModel!.trim();
  const actualModel = normalizeModel(input.actualModel) === null ? null : input.actualModel!.trim();
  const switched =
    input.source === 'usage_receipt'
      ? nominalModel !== null && actualModel !== null && !isSameModel(nominalModel, actualModel)
      : input.source === 'binding_unsupported'
        ? nominalModel !== null
        : true;
  if (!switched) return null;
  return {
    taskId: input.taskId,
    at: input.at,
    source: input.source,
    nominalModel,
    actualModel,
    ...(input.kind !== undefined ? { kind: input.kind } : {}),
    ...(input.runId !== undefined ? { runId: input.runId } : {}),
    ...(input.detail !== undefined ? { detail: input.detail } : {}),
  };
}

/**
 * **任务的模型事实**（台账一行 / 面板读数的来源）—— 双字段 + 切换痕迹。
 *
 * why 是「事实」不是「事件」：一条任务可能有多次切换 ⇒ 事件是流水，事实是**当前读数**
 *   （名义是谁、实跑是谁、切换过几次、最后一次因为什么）。
 */
export interface ModelFact {
  readonly taskId: string;
  /** 名义模型（请求的）；没绑 ⇒ null。 */
  readonly nominalModel: string | null;
  /** 实跑模型（usage 回执自报的）；CLI 没回报 ⇒ null。 */
  readonly actualModel: string | null;
  /** 实跑与名义**是不是不一样**（两个都在场且不等 ⇒ true；否则 false）。 */
  readonly switched: boolean;
  /** 累计切换事件条数（不是切换次数的精确值 —— 同一源可能重复触发，计数只增）。 */
  readonly switchCount: number;
  /** 最后一次切换事件的触发源；没发生过 ⇒ null。 */
  readonly lastSource: ModelSwitchSource | null;
  /** 最后一次切换事件的人话补充；没有 ⇒ 不带这个键。 */
  readonly lastDetail?: string;
  /** 事实的更新时间（ms 时间戳）。 */
  readonly updatedAt: number;
}

/** 空事实（该任务还没有任何模型事实）。 */
export function emptyModelFact(taskId: string, at: number): ModelFact {
  return {
    taskId,
    nominalModel: null,
    actualModel: null,
    switched: false,
    switchCount: 0,
    lastSource: null,
    updatedAt: at,
  };
}

/**
 * 把一条**切换事件**并进任务模型事实（纯函数；返回新对象 —— 不改传入的那份）。
 *
 * 口径：
 *   - 名义：事件带了 ⇒ 覆盖（事件是更近的一拍）；事件没带 ⇒ 保留旧值（**不拿 null 抹掉已知事实**）；
 *   - 实跑：同上；
 *   - `switched`：**按当前两个字段重算**（不是「粘住 true」）—— 名义 / 实跑都到位时才谈得上切换；
 *   - `switchCount` +1（每次事件 +1；只增不减）。
 */
export function mergeModelFact(previous: ModelFact | null, event: ModelSwitchEvent): ModelFact {
  const base = previous ?? emptyModelFact(event.taskId, event.at);
  const nominalModel = event.nominalModel ?? base.nominalModel;
  const actualModel = event.actualModel ?? base.actualModel;
  return {
    taskId: base.taskId,
    nominalModel,
    actualModel,
    switched:
      nominalModel !== null && actualModel !== null && !isSameModel(nominalModel, actualModel),
    switchCount: base.switchCount + 1,
    lastSource: event.source,
    ...(event.detail !== undefined ? { lastDetail: event.detail } : base.lastDetail !== undefined ? { lastDetail: base.lastDetail } : {}),
    updatedAt: event.at,
  };
}

/**
 * 只更新「实跑模型」这一格（**不产事件**）—— 用在「回执到了但没构成切换」的那一拍
 *   （实跑与名义同一个模型 ⇒ 不是切换，但实跑这个读数本身要知道）。
 *
 * why 单独一个口：台账的「实跑」格子要能被回执**独立**填上，不能因为「没切换」就永远空着。
 *
 * @param input.nominalModel 名义模型（这一轮请求的）；给了就一并记下（首次回执时事实才完整），
 *   没给 ⇒ 保留已有值（**不拿 null 抹掉已知事实**）。
 */
export function noteActualModel(
  previous: ModelFact | null,
  input: {
    readonly taskId: string;
    readonly at: number;
    readonly actualModel: string | null;
    readonly nominalModel?: string | null;
  },
): ModelFact {
  const base = previous ?? emptyModelFact(input.taskId, input.at);
  const actualModel = input.actualModel ?? base.actualModel;
  const nominalModel = input.nominalModel ?? base.nominalModel;
  return {
    ...base,
    nominalModel,
    actualModel,
    switched:
      nominalModel !== null && actualModel !== null && !isSameModel(nominalModel, actualModel),
    updatedAt: input.at,
  };
}

/**
 * **面板读数投影** —— 面板显示「名义 / 实跑 / 有没有换过」的**唯一口径**。
 *
 * why 是投影而不是面板自己拼：面板各拼各的就会出现「Usage 面板 100% A、Messages 面板 B」
 *   那种互斥（codex#69875 的现场）。投影是纯函数、只吃台账事实 ⇒ 面板读数必然同源。
 *
 * 缺省（没有事实）⇒ 一份「未记录」读数（不是空对象 —— 面板可以直接显示「未记录」）。
 */
export interface ModelFactView {
  readonly taskId: string;
  readonly nominalModel: string | null;
  readonly actualModel: string | null;
  readonly switched: boolean;
  readonly switchCount: number;
  /** 面板文案（单一口径；面板不许自己拼）。 */
  readonly label: string;
}

/** 面板读数的缺省文案（没有事实时）。 */
export const MODEL_FACT_UNRECORDED_LABEL = '未记录';

/**
 * 投影一条模型事实成面板读数（**纯函数**；事实为 null ⇒ 「未记录」读数）。
 */
export function projectModelFact(fact: ModelFact | null | undefined): ModelFactView {
  if (fact === null || fact === undefined) {
    return {
      taskId: '',
      nominalModel: null,
      actualModel: null,
      switched: false,
      switchCount: 0,
      label: MODEL_FACT_UNRECORDED_LABEL,
    };
  }
  const nominal = fact.nominalModel;
  const actual = fact.actualModel;
  let label: string;
  if (actual !== null && nominal !== null) {
    label = fact.switched ? `${actual}（名义 ${nominal}）` : actual;
  } else if (actual !== null) {
    label = actual;
  } else if (nominal !== null) {
    label = `${nominal}（实跑未回报）`;
  } else {
    label = MODEL_FACT_UNRECORDED_LABEL;
  }
  return {
    taskId: fact.taskId,
    nominalModel: nominal,
    actualModel: actual,
    switched: fact.switched,
    switchCount: fact.switchCount,
    label,
  };
}

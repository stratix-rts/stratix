/**
 * 文件职责：集火「加一轮尝试」的**角色自身冷却**（HUD 侧纯逻辑，零 DOM、零 IO、零 core 依赖）。
 *
 * ============ 口径来源 ============
 * owner 2026-12-14 20:28 定案（reports/design/task-214/concepts/OWNER-REVIEW-2026-12-14.md §九-⑤
 * 与 §六-第 5 条；同口径见 reports/design/task-214/concepts/SYNTHESIS.md §10-5）：
 *
 *   「集火加一轮 = 消耗角色自身冷却（无全局数值）」——
 *     ① **按角色各自计**（一人一表）：A 的冷却不影响 B；
 *     ② **不设全局资源、不设次数上限**：本模块只有「冷却期」一个闸，没有配额池、没有计数器、
 *        没有「今日还能集火几次」；
 *     ③ **经验不是成长数值**（同条定案）：本模块不碰经验、不碰等级、不碰任何数值膨胀。
 *
 * why 冷却期长这样就够（且**不再加第二个闸**）：owner 评审 §二-8 指出的风险是
 * 「加一轮尝试本质是一种重试资源，必须定义成本、次数上限、冷却或失败约束，否则会变成无限重试
 * 或隐性数值」——§九-⑤ 的答案就是**用冷却当成本**（而不是用次数上限或全局资源）。
 * 下面这条冷却期就是这个成本的**唯一**参数；再加次数上限就成了 §九-⑤ 明令不要的东西。
 *
 * ============ why 收在 HUD 侧（本单不动 core 契约） ============
 * · core 契约（src/core/types.ts）既有字段与端口语义**不改**：不改 runtime.ts 的 taskRetry
 *   端口、不新增任务相位取值、不改 world 层；
 * · 冷却是**玩法层的临时闸**（刷新即失效），属 HUD 侧纯函数模块，可单测、可整体丢弃 ——
 *   这与 SYNTHESIS §10-6「第 0/1 步划界：临时态（可丢弃）/ 需最小 core 支撑」同口径。
 *
 * ============ 任务 → 角色的对应只从 WorldState 读 ============
 * 冷却按 **characterId** 计，任务的角色归属从 WorldState 的 task.characterId 读（core 真相），
 * **不由 UI 猜**（不按单位名、不按选中单位反推、不按任务 prompt 猜）。
 * 兜底只允许一条：core 事件（task.retry.requested）自带的 CharacterTask.characterId ——
 * 那也是 core 给的真值，不是 UI 猜的。
 *
 * 禁止事项：
 *   1. 触碰 DOM —— 呈现由 battlefield-task-dialog 负责，本模块只出判定与命令；
 *   2. 直接调 core/bus —— 本模块只**构造**命令，派发由调用方经 adapter 完成（同 agent-catalog 纪律）；
 *   3. 在本模块里塞 core 侧状态 —— 冷却状态是 HUD 侧的临时态，不进 WorldState、不落库。
 */

import type { CharacterTask, HudCommand, WorldState } from '../../core/types';

import { buildTaskRetryCommand } from './agent-catalog';

/**
 * 角色自身冷却时长（毫秒）—— **单条常量**，全局只此一处，改这里即改全局。
 *
 * why 是 60_000（整分钟）而不是别的数：owner 只定了「消耗角色自身冷却、无全局数值」
 * （§九-⑤），**没有指定具体时长**（2026-12-14 评审全文核对过）——所以这个数是实现口径选择，
 * 不是 owner 给的数，取整分钟是为了「可预期」：
 *   · 短于一轮真实追加尝试的耗时 ⇒ 连点没有信息量（上一轮还没出结果，点第二下只是重复排队）；
 *   · 长于此 ⇒ 失败任务被锁死过久，战场节奏垮掉。
 * 60 秒既盖住「等上一轮出结果」这条真实节奏，又不至于把失败任务按死。
 * 若 owner 后续要别的时长，**只改这一行**，闸门逻辑与测试不受影响。
 */
export const FOCUS_FIRE_COOLDOWN_MS = 60_000;

/** 冷却状态：characterId → 冷却到期时刻（ms 时间戳）。一人一表，无全局计数器。 */
export interface FocusFireCooldownState {
  readonly untilByCharacterId: Readonly<Record<string, number>>;
}

/** 单个角色的冷却读数（可观测：剩余毫秒 + 到期时刻）。 */
export interface FocusFireCooldownStatus {
  readonly characterId: string;
  /** 是否处于冷却期（true = 闸门关闭）。 */
  readonly cooling: boolean;
  /** 剩余冷却毫秒（0 = 不在冷却期）。 */
  readonly remainingMs: number;
  /** 冷却到期时刻（null = 该角色没有冷却记录）。 */
  readonly until: number | null;
}

/** 空冷却状态（初始态）。 */
export function createFocusFireCooldownState(): FocusFireCooldownState {
  return { untilByCharacterId: {} };
}

/**
 * 读一个角色的冷却状态（纯函数，不改状态）。
 *
 * why 过期即视为不在冷却：状态表只存到期时刻，读的时候顺手判过期，
 * 省掉一个「清理任务」（HUD 侧没有后台定时器，也不需要 —— 过期条目读时自消）。
 */
export function readFocusFireCooldown(
  state: FocusFireCooldownState,
  characterId: string | null | undefined,
  now: number,
): FocusFireCooldownStatus {
  if (!characterId) return { characterId: '', cooling: false, remainingMs: 0, until: null };
  const until = state.untilByCharacterId[characterId] ?? null;
  if (until === null || until <= now) {
    return { characterId, cooling: false, remainingMs: 0, until: null };
  }
  return { characterId, cooling: true, remainingMs: until - now, until };
}

/**
 * 记一次冷却（纯函数，返回新状态，不改入参）。
 *
 * why 入参 durationMs 可覆盖：默认走单条常量 FOCUS_FIRE_COOLDOWN_MS，
 * 测试要短窗口时不必改全局常量（常量本身仍是唯一的默认口径）。
 */
export function startFocusFireCooldown(
  state: FocusFireCooldownState,
  characterId: string | null | undefined,
  now: number,
  durationMs: number = FOCUS_FIRE_COOLDOWN_MS,
): FocusFireCooldownState {
  if (!characterId) return state;
  const kept = pruneFocusFireCooldown(state, now).untilByCharacterId;
  return { untilByCharacterId: { ...kept, [characterId]: now + durationMs } };
}

/** 丢掉已过期的条目（纯函数）—— 状态表不随时间无限膨胀。 */
export function pruneFocusFireCooldown(
  state: FocusFireCooldownState,
  now: number,
): FocusFireCooldownState {
  const kept: Record<string, number> = {};
  for (const [id, until] of Object.entries(state.untilByCharacterId)) {
    if (until > now) kept[id] = until;
  }
  return { untilByCharacterId: kept };
}

/**
 * 任务的角色归属：**只从 WorldState 读**（core 广播的真相）。
 *
 * why 不让 UI 猜：单位名 / 选中集 / prompt 都不是角色归属的真相，猜出来的归属会让冷却算错人
 * （A 的冷却误算到 B 头上，或反之）。WorldState 里没有这条任务 = 真相不在手上，如实返回 null。
 */
export function resolveTaskCharacterId(
  state: WorldState | null | undefined,
  taskId: string | null | undefined,
): string | null {
  if (!state || !taskId) return null;
  const task = (state.tasks ?? []).find((item) => item.id === taskId);
  return task?.characterId ?? null;
}

/** 冷却闸门的拒绝理由（可观测，不静默吞）。 */
export type FocusFireRejectionCode =
  /** 冷却期内 —— 角色自身的冷却闸关闭。 */
  | 'cooldown_active'
  /** 没有可追加轮次的任务（空 taskId / 命令构造不出）。 */
  | 'no_task';

/** 放行时的结论。 */
export interface FocusFireAllowedOutcome {
  readonly allowed: true;
  /** 构造好的 HudCommand（task.steer + additionalAttempts:1）。 */
  readonly command: HudCommand;
  /** 冷却归属的角色（null = 归属未解析，见下方说明）。 */
  readonly characterId: string | null;
  readonly cooling: false;
  readonly remainingMs: 0;
}

/** 拒绝时的结论（理由必须带给人看 —— 静默吞掉等于骗玩家）。 */
export interface FocusFireRejectedOutcome {
  readonly allowed: false;
  readonly code: FocusFireRejectionCode;
  /** 人话理由（直接显示在确认卡上）。 */
  readonly reason: string;
  readonly characterId: string | null;
  readonly cooling: boolean;
  /** 剩余冷却毫秒（cooldown_active 时 > 0）。 */
  readonly remainingMs: number;
}

export type FocusFireCommandOutcome = FocusFireAllowedOutcome | FocusFireRejectedOutcome;

/** 闸门输入（纯函数的全部输入 —— 没有隐式全局状态，便于单测）。 */
export interface FocusFireCommandInput {
  /** 要追加轮次的任务 id。 */
  readonly taskId: string | null | undefined;
  /** 角色归属的真相源（WorldState）。 */
  readonly worldState: WorldState | null | undefined;
  /** 兜底：core 事件自带的任务（同样来自 core，不是 UI 猜的）。 */
  readonly fallbackTask?: Pick<CharacterTask, 'characterId'> | null;
  /** 当前时刻（ms）—— 注入时钟，测试不必真等。 */
  readonly now: number;
  /** 冷却状态表。 */
  readonly cooldownState: FocusFireCooldownState;
}

/**
 * 集火「加一轮」的闸门：冷却期内拒绝，期外放行并给出命令。
 *
 * why 角色归属解析不出来时**放行**（fail-open）：归属读不到是「真相没到手」，不是「冷却已生效」；
 * 把读不到当拒绝会让远端/滞后的状态把玩家 legit 的集火按死。放行时 characterId 为 null，
 * 调用方能观测到「这次没算上冷却」。
 */
export function evaluateFocusFireCommand(input: FocusFireCommandInput): FocusFireCommandOutcome {
  const { taskId, worldState, fallbackTask, now, cooldownState } = input;
  if (!taskId) {
    return {
      allowed: false,
      code: 'no_task',
      reason: '没有可追加轮次的任务。',
      characterId: null,
      cooling: false,
      remainingMs: 0,
    };
  }
  const characterId = resolveTaskCharacterId(worldState, taskId) ?? fallbackTask?.characterId ?? null;
  const status = readFocusFireCooldown(cooldownState, characterId, now);
  if (status.cooling) {
    const seconds = Math.ceil(status.remainingMs / 1000);
    return {
      allowed: false,
      code: 'cooldown_active',
      reason: `该角色集火冷却中（剩余 ${seconds} 秒），本轮集火已被拒绝。`,
      characterId,
      cooling: true,
      remainingMs: status.remainingMs,
    };
  }
  const command = buildTaskRetryCommand(taskId);
  if (!command) {
    return {
      allowed: false,
      code: 'no_task',
      reason: '没有可追加轮次的任务。',
      characterId,
      cooling: false,
      remainingMs: 0,
    };
  }
  return { allowed: true, command, characterId, cooling: false, remainingMs: 0 };
}

/**
 * 冷却登记表：HUD 侧持有冷却状态的唯一容器（确认卡与命令构造链共用同一份）。
 *
 * why 是类不是散落的全局变量：①时钟可注入 ⇒ 测试不靠真等；②状态集中在一处 ⇒
 * 确认卡的读数与命令构造的判定**必然是同一份状态**（不会出现「卡上写着冷却中、命令却发出去了」）。
 */
export class FocusFireCooldownRegistry {
  private _state: FocusFireCooldownState = createFocusFireCooldownState();

  constructor(private readonly _now: () => number = () => Date.now()) {}

  /** 当前时钟读数（测试可注入假时钟）。 */
  now(): number {
    return this._now();
  }

  /** 当前冷却状态表（只读快照）。 */
  get state(): FocusFireCooldownState {
    return this._state;
  }

  /** 读一个角色的冷却状态。 */
  status(characterId: string | null | undefined): FocusFireCooldownStatus {
    return readFocusFireCooldown(this._state, characterId, this._now());
  }

  /** 记一次冷却（确认提交后调用），返回记完后的状态。 */
  start(characterId: string | null | undefined, durationMs?: number): FocusFireCooldownStatus {
    this._state = startFocusFireCooldown(this._state, characterId, this._now(), durationMs);
    return this.status(characterId);
  }

  /** 清空（测试与「重新开局」用）。 */
  reset(): void {
    this._state = createFocusFireCooldownState();
  }
}

/**
 * 默认冷却登记表（单例）：确认卡与命令构造链共用它。
 *
 * why 是模块级单例而不是每个组件各建一份：冷却是**跨组件的状态**（谁来点集火都该看到同一份冷却），
 * 各建一份 = 各自为政 = 冷却形同虚设。真要换时钟/换实例，调用方可自建 registry 注入。
 */
export const focusFireCooldownRegistry = new FocusFireCooldownRegistry();

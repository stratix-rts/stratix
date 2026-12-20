/**
 * 文件职责：**气泡话术的触发链**（@since v3.3，task_219 / IX-06）——
 *   决定「谁、在什么时候、说什么」：把 agent 的持续状态（思考中 / 工作中 / LLM 吞吐中）
 *   翻译成一句话，以及在全场静默时按克制的节奏抛一条闲置彩蛋。
 *   本文件**只做裁决**，不画气泡、不发总线事件（画的是 objects/speech-bubble-layer.ts，
 *   发事件的是 world/bridge/bus-adapter.ts）。
 *   ★ 本文件同时是**任务生命周期气泡的唯一判断口径**（@since mission_1796617749529_82）：
 *     事件路（core 的 task.* 事件）与快照路（相邻快照的 taskPhase 跳变）归一到同一个
 *     「任务生命周期信号」，再由**同一份**映射（taskSpeechActionFor）决定说什么 ——
 *     两条路不许各写一份判断（抄两份 ⇒ 口径迟早漂移）。
 * 输入：单位在场清单 + 每单位的状态信号（说话中 / 在忙 / 在思考）+ 时钟 + 随机源（都可注入）。
 * 输出：每次 tick 返回一组 SpeechTriggerEvent（unitId + text + 来源 + 状态键）。
 * 禁止事项：
 *   1. import phaser —— 本文件零渲染引擎依赖（node 单测直接 import，与 speech-bubble.ts 同纪律）；
 *   2. import hud / app —— 铁律：world 只认识 core；
 *   3. 持有业务真相（任务表 / 会话表）—— 它只认「某单位此刻在什么状态」这三个信号；
 *   4. 自己挑文案 —— 文案池在 core/theme/bubble-copy.ts（唯一事实源），本文件只管时机；
 *   5. 写死文案字面量 —— 改文案只改 core/theme/bubble-copy.ts。
 *
 * ★ 为什么触发链在 world 而不是 core：
 *   「什么时候冒泡」是**表现层的时机**（同屏 ≤3 / 同单位 5s 冷却都在 world/objects/speech-bubble.ts
 *   的板子上裁决），而「说什么」是**文案事实**（在 core/theme）。把两件事分开放：
 *   core 不知道屏幕上已经有几枚气泡，world 不该知道文案池长什么样。
 *
 * @since v3.3（task_219 / IX-06）。
 */

import {
  SPEECH_COPY_METRICS,
  createSpeechCopyPicker,
  type SpeechCopyMetrics,
  type SpeechCopyPicker,
  type SpeechEventKey,
  type SpeechKey,
  type SpeechStateKey,
} from '../../core/theme/bubble-copy';
import type { TaskPhaseTransition } from '../appearance/task-animation';
import type { UnitTaskPhase } from '../appearance/unit-animation';

/** 一次触发的来源。 */
export type SpeechTriggerSource =
  /** 状态气泡：agent 的持续状态进入时说一句。 */
  | 'state'
  /** 闲置彩蛋：全场静默时的一句技巧 / 世界观闲话。 */
  | 'idle';

/** 一次触发：让某个单位说一句话。 */
export interface SpeechTriggerEvent {
  /** 说话单位 id。 */
  readonly unitId: string;
  /** 说出的那句话（已从 core/theme/bubble-copy.ts 的池子里抽好）。 */
  readonly text: string;
  /** 来源。 */
  readonly source: SpeechTriggerSource;
  /** 状态键（闲置彩蛋为 null —— 它不对应任何 agent 状态）。 */
  readonly state: SpeechStateKey | null;
}

/** 触发器的构造参数。 */
export interface SpeechTriggerOptions {
  /** 时钟注入（默认 Date.now）：单测确定性推进。 */
  readonly now?: () => number;
  /** 随机源注入（默认 Math.random）：单测确定性选单位 / 抽间隔。 */
  readonly random?: () => number;
  /** 抽取器注入（默认自建一份）：同屏共用一份 ⇒ 跨池也不重样。 */
  readonly picker?: SpeechCopyPicker;
  /** 节奏度量注入（默认 SPEECH_COPY_METRICS）。 */
  readonly metrics?: SpeechCopyMetrics;
}

/** 单个单位在触发器里的状态。 */
interface TriggerUnit {
  /** 在场（由 syncUnits 维护）。 */
  present: boolean;
  /** 正在说话（LLM 吞吐中）。 */
  speaking: boolean;
  /** 在忙（任务在跑）。 */
  busy: boolean;
  /** 接了活还没开工（思考中）。 */
  thinking: boolean;
  /** 上一次落地的状态键（null = 之前不在任何状态里）。 */
  lastState: SpeechStateKey | null;
  /** 待说的状态键（还在沉降期里 —— 还没到说话时刻）。 */
  pendingState: SpeechStateKey | null;
  /** 待说状态的起始时刻（ms）—— 沉降期从此刻起算。 */
  pendingSinceMs: number | null;
  /**
   * 每个状态键上一次开口的时刻（ms）—— 同状态节流**按状态键分别记**。
   * why 分开记：「思考 → 工作 → 思考」时，第二句「思考中」距第一句只有几秒 ⇒ 该压掉；
   *   若只记「上一句是什么状态」，中间那句「工作」会把思考的计时冲掉，压不住。
   */
  readonly spokenAt: Map<SpeechStateKey, number>;
}

/**
 * 气泡触发链（纯逻辑，零 Phaser）。
 *
 * ★ 四条触发规则（缺一不可）：
 *   ① **状态迁移才说话**：agent 进入某个状态（thinking / working / streaming）时说一句；
 *      状态没变就不重复（不然「正在吐字…」会没完没了）。
 *   ② **沉降期**：状态要稳住 metrics.stateSettleMs 才说话；期内状态变了 ⇒ 前一句作废
 *      （「接了活」→「开工了」只说后一句，不让两句互相打脸）。
 *   ③ **同状态节流**：同一单位的**同一个**状态气泡，最小间隔 metrics.stateMinIntervalMs ——
 *      换状态不节流（「接单了」→「开工了」是两句不同的话，不该被压掉）。
 *   ④ **闲置才彩蛋**：全场静默 metrics.idleGraceMs 之后，才按 metrics.idleMinIntervalMs ~
 *      idleMaxIntervalMs 的随机间隔抛一条闲置彩蛋，且只挂在**真的闲着**的单位头上。
 */
export class SpeechTrigger {
  private readonly nowFn: () => number;
  private readonly randomFn: () => number;
  private readonly picker: SpeechCopyPicker;
  private readonly metrics: SpeechCopyMetrics;
  private readonly units = new Map<string, TriggerUnit>();

  /** 上一次**任何**气泡的时刻（ms）—— 闲置彩蛋的静默门槛看它。 */
  private lastActivityAtMs: number;
  /** 上一次闲置彩蛋的时刻（ms）。 */
  private lastIdleAtMs: number;
  /** 距下一条闲置彩蛋还要等多久（ms）—— 每发一条重抽。 */
  private nextIdleDelayMs: number;

  constructor(options: SpeechTriggerOptions = {}) {
    this.nowFn = options.now ?? ((): number => Date.now());
    this.randomFn = options.random ?? Math.random;
    this.picker = options.picker ?? createSpeechCopyPicker({ random: this.randomFn });
    this.metrics = options.metrics ?? SPEECH_COPY_METRICS;
    const now = this.nowFn();
    this.lastActivityAtMs = now;
    this.lastIdleAtMs = now;
    this.nextIdleDelayMs = this.rollIdleDelay();
  }

  /**
   * 同步在场单位清单（场景在 state 同步时调一次 —— 不在每帧调，避免每帧建数组）。
   *
   * @param unitIds 当前在场的单位 id
   */
  syncUnits(unitIds: readonly string[]): void {
    const alive = new Set(unitIds);
    for (const id of alive) {
      const record = this.units.get(id);
      if (record) {
        record.present = true;
        continue;
      }
      this.units.set(id, {
        present: true,
        speaking: false,
        busy: false,
        thinking: false,
        lastState: null,
        pendingState: null,
        pendingSinceMs: null,
        spokenAt: new Map(),
      });
    }
    // 离场的单位：从清单里摘掉（它的状态不该再驱动气泡）。
    for (const [id, record] of this.units) {
      if (!alive.has(id)) record.present = false;
    }
  }

  /** 单位离场（清掉它的触发状态 —— 表现不许悬在已不存在的单位头顶）。 */
  removeUnit(unitId: string): void {
    this.units.delete(unitId);
  }

  /** 说话状态变化（unit.speaking 事件驱动）—— true = LLM 正在吐字。 */
  setSpeaking(unitId: string, speaking: boolean): void {
    const record = this.ensure(unitId);
    record.speaking = speaking;
  }

  /** 忙闲变化（单位 status='busy' 驱动 —— 有 running 任务就是忙）。 */
  setBusy(unitId: string, busy: boolean): void {
    const record = this.ensure(unitId);
    record.busy = busy;
  }

  /** 「接了活还没开工」变化（任务入队驱动）。 */
  setThinking(unitId: string, thinking: boolean): void {
    const record = this.ensure(unitId);
    record.thinking = thinking;
  }

  /**
   * 记一次「外部气泡」（移动指令 / 选中 / 任务完成等事件气泡）—— 闲置彩蛋的静默门槛看它。
   *
   * why 需要：刚派完活就冒「小技巧」，像是在说「你刚才那单不算数」。
   */
  noteActivity(nowMs?: number): void {
    this.lastActivityAtMs = nowMs ?? this.nowFn();
  }

  /**
   * 推进触发链，产出本轮该说的话。
   *
   * @param nowMs 当前时刻（ms）
   * @returns 本轮要冒的泡（空数组 = 本轮不说话）
   */
  tick(nowMs?: number): readonly SpeechTriggerEvent[] {
    const now = nowMs ?? this.nowFn();
    const events: SpeechTriggerEvent[] = [];

    for (const [unitId, record] of this.units) {
      if (!record.present) continue;
      const next = resolveState(record);

      // ① 状态迁移 ⇒ 重新武装「待说」窗口（旧的待说句作废 —— 状态都变了，那句话已经不对了）。
      if (next !== record.lastState) {
        record.lastState = next;
        record.pendingState = next;
        record.pendingSinceMs = next === null ? null : now;
      }

      // ② 没有待说的状态 / 已经说过（pending 清空）→ 本轮不说话。
      const pending = record.pendingState;
      if (pending === null || pending !== next) continue;
      if (record.pendingSinceMs === null) continue;

      // ③ 沉降期未到 —— 再等等（此刻状态又变了，上面会把 pending 换掉）。
      if (now - record.pendingSinceMs < this.metrics.stateSettleMs) continue;

      // 沉降期到了 ⇒ 这一句落地（此后不再重复，除非状态再变一次）。
      record.pendingState = null;
      record.pendingSinceMs = null;

      // ④ 同状态节流：刚说过同一个状态 → 压掉。
      if (!this.maySpeakState(record, pending, now)) continue;

      record.spokenAt.set(pending, now);
      events.push({
        unitId,
        text: this.picker.pick(pending),
        source: 'state',
        state: pending,
      });
    }

    const idle = this.pickIdleEvent(now);
    if (idle) events.push(idle);

    if (events.length > 0) this.lastActivityAtMs = now;
    return events;
  }

  /** 当前是否处在「全场静默」窗口（闲置彩蛋的门槛）。 */
  isQuiet(nowMs?: number): boolean {
    const now = nowMs ?? this.nowFn();
    return now - this.lastActivityAtMs >= this.metrics.idleGraceMs;
  }

  /**
   * 状态气泡是否放行：**同一个状态键**距上次开口不足最小间隔 → 压掉。
   *
   * why 按状态键分别记（而不是只记「上一句是什么」）：思考 → 工作 → 思考，
   *   第二句「思考中」距第一句只有几秒 ⇒ 该压掉；只记上一句的话，
   *   中间那句「工作」会把思考的计时冲掉 ⇒ 压不住（同一状态连着刷屏）。
   */
  private maySpeakState(record: TriggerUnit, state: SpeechStateKey, now: number): boolean {
    const last = record.spokenAt.get(state);
    if (last === undefined) return true;
    return now - last >= this.metrics.stateMinIntervalMs;
  }

  /**
   * 闲置彩蛋的裁决：静默够久 + 间隔到了 + 有真闲着的单位 → 抛一条。
   *
   * why 要「真闲着」：正在说话 / 在忙 / 刚接活的单位都不该冒技巧 —— 那不是闲置。
   */
  private pickIdleEvent(now: number): SpeechTriggerEvent | null {
    if (now - this.lastActivityAtMs < this.metrics.idleGraceMs) return null;
    if (now - this.lastIdleAtMs < this.nextIdleDelayMs) return null;
    const candidates: string[] = [];
    for (const [unitId, record] of this.units) {
      if (!record.present) continue;
      if (record.speaking || record.busy || record.thinking) continue;
      candidates.push(unitId);
    }
    if (candidates.length === 0) return null;
    const index = Math.min(candidates.length - 1, Math.max(0, Math.floor(this.randomFn() * candidates.length)));
    const unitId = candidates[index] ?? '';
    if (!unitId) return null;
    this.lastIdleAtMs = now;
    this.nextIdleDelayMs = this.rollIdleDelay();
    return { unitId, text: this.picker.pickIdle(), source: 'idle', state: null };
  }

  /** 抽下一条闲置彩蛋的间隔（落在 [min, max] 区间内）。 */
  private rollIdleDelay(): number {
    const { idleMinIntervalMs, idleMaxIntervalMs } = this.metrics;
    const span = Math.max(0, idleMaxIntervalMs - idleMinIntervalMs);
    return idleMinIntervalMs + Math.floor(this.randomFn() * (span + 1));
  }

  /** 取（必要时建）单位的状态记录。 */
  private ensure(unitId: string): TriggerUnit {
    const existing = this.units.get(unitId);
    if (existing) return existing;
    const created: TriggerUnit = {
      present: false,
      speaking: false,
      busy: false,
      thinking: false,
      lastState: null,
      pendingState: null,
      pendingSinceMs: null,
      spokenAt: new Map(),
    };
    this.units.set(unitId, created);
    return created;
  }
}

/**
 * 一个单位此刻处在哪个状态（优先级：说话 > 忙 > 思考）。
 *
 * why 说话优先：正在吐字时冒「开工了」是噪音 —— 此刻最该说的是「正在吐字…」。
 */
function resolveState(record: TriggerUnit): SpeechStateKey | null {
  if (record.speaking) return 'streaming';
  if (record.busy) return 'working';
  if (record.thinking) return 'thinking';
  return null;
}

// ============================================================================
// 任务生命周期 → 气泡（事件路 / 快照路共用这一份判断）
// ============================================================================

/**
 * 任务生命周期信号（**事件路与快照路共用同一份语义**）。
 *
 * why 需要这一层归一：两条路拿到的原始事实形状不同 ——
 *   事件路拿到的是「core 发了 task.started / completed / failed 事件」
 *   （src/world/bridge/bus-adapter.ts 的 world 通道分支），
 *   快照路拿到的是「相邻两份快照派生出的 taskPhase 变了」
 *   （src/world/scenes/BattlefieldScene.ts 的 syncUnitTaskPhases）。
 *   但两边**要说的那句话、走的那块频率板、落的那句文案**必须完全一致
 *   ⇒ 先把两边归一到同一个信号词，再由**同一个判断**决定「谁、说什么、什么时候说」。
 *
 * why 不能各写一份：抄两份 ⇒ 两条路的口径迟早漂移
 *   （口头禅只在事件路接、远程模式下永远不出现 —— 就是这么漏的）。
 */
export type TaskSpeechSignal =
  /** 派活：任务落到人手上（agent 接了活还没开工）。 */
  | 'queued'
  /** 开工：任务在跑。 */
  | 'started'
  /** 完成：任务收工。 */
  | 'completed'
  /** 报错：任务卡住 / 失败。 */
  | 'failed';

/**
 * 一次任务生命周期信号对应的「说什么」动作。
 *
 * - 'state'：状态键（thinking / working）—— 喂触发链，**由它裁决时机**
 *   （沉降期 + 同状态节流 + 闲置彩蛋门槛都在触发链里）。
 * - 'event'：事件键（complete / error）—— 瞬时事件，直接冒一句
 *   （节流交给气泡板：同屏 ≤3 / 同单位 5s 冷却）。
 */
export type TaskSpeechAction =
  | { readonly type: 'state'; readonly state: SpeechStateKey }
  | { readonly type: 'event'; readonly key: SpeechEventKey };

/** 任务生命周期信号 → 说什么（**唯一的映射口径**，两条路共用）。 */
const TASK_SPEECH_ACTIONS: Readonly<Record<TaskSpeechSignal, TaskSpeechAction>> = Object.freeze({
  queued: { type: 'state', state: 'thinking' },
  started: { type: 'state', state: 'working' },
  completed: { type: 'event', key: 'complete' },
  failed: { type: 'event', key: 'error' },
});

/** 事件路的话语键 → 任务生命周期信号（非任务生命周期的键 → null）。 */
const TASK_SPEECH_SIGNALS_BY_KEY: Readonly<Partial<Record<SpeechKey, TaskSpeechSignal>>> =
  Object.freeze({
    thinking: 'queued',
    working: 'started',
    complete: 'completed',
    error: 'failed',
  });

/**
 * 事件路：话语键 → 任务生命周期信号。
 *
 * @param kind 事件路带来的话语键（'thinking' / 'working' / 'complete' / 'error'）
 * @returns 对应的生命周期信号；不是任务生命周期键（'move' / 'select' / 'support'）→ null
 */
export function taskSpeechSignalForKey(kind: SpeechKey): TaskSpeechSignal | null {
  return TASK_SPEECH_SIGNALS_BY_KEY[kind] ?? null;
}

/**
 * 任务生命周期信号 → 说什么（**唯一的映射口径**，两条路共用）。
 *
 * @param signal 任务生命周期信号
 * @returns 该信号对应的气泡动作（状态键喂触发链 / 事件键直接冒）
 */
export function taskSpeechActionFor(signal: TaskSpeechSignal): TaskSpeechAction {
  return TASK_SPEECH_ACTIONS[signal];
}

/**
 * 快照路：任务相位跳变 → 任务生命周期信号（null = 本次不播报）。
 *
 * ★ 这一段是快照路的**唯一**判断口径（与事件路共用同一份「说什么」——
 *   差别只在**怎么知道有事发生**：事件路有事件时刻，快照路只有「相位跳变 + 基线是否已建立」）。
 *
 * 判定：
 *   - 'entered-queued' / 'entered-running' / 'entered-completed' / 'entered-failed'
 *     ⇒ 相位真的跳变了（客户端在场时发生的）⇒ 对应信号；
 *   - 'seeded'（此前没有相位记录）+ seenBefore = true
 *     ⇒ 该单位此前**已被快照路同步过** ⇒ 这次冒出来的相位是客户端在场时接的活 ⇒ 播报；
 *   - 'seeded' + seenBefore = false
 *     ⇒ 这是客户端看到的**第一份**快照 ⇒ **不补说**（存量任务状态不当新事件播报）；
 *   - 'unchanged' / 'cleared' ⇒ 没有新事件 ⇒ 不播报；
 *   - 'entered-awaiting_approval' / 'entered-cancelled'
 *     ⇒ 没有对应的通用句池 ⇒ 不播报（等裁决 / 被取消不是一句话的事）。
 *
 * why 与 snapshotGestureCueFor 同一把钥匙（task_210_03_02 / R2 立的基线）：
 *   两条路对「客户端在场时发生的跳变」的认定口径必须一致 ——
 *   否则会出现「手势演了但没说话」或「说话了但没手势」的半截表现。
 *
 * @param phase 本次落板后的单位相位
 * @param transition 相位迁移结果（TaskPhaseBoard.apply 的返回值）
 * @param seenBefore 该单位此前是否已被快照路同步过至少一次
 * @returns 该播报的生命周期信号；不该播报 → null
 */
export function snapshotTaskSpeechSignal(
  phase: UnitTaskPhase,
  transition: TaskPhaseTransition,
  seenBefore: boolean,
): TaskSpeechSignal | null {
  switch (transition) {
    case 'entered-queued':
      return 'queued';
    case 'entered-running':
      return 'started';
    case 'entered-completed':
      return 'completed';
    case 'entered-failed':
      return 'failed';
    case 'seeded': {
      // 首帧不补说：客户端的第一份快照里冒出来的相位是**存量状态**，不是新事件。
      if (!seenBefore) return null;
      if (phase === 'queued') return 'queued';
      if (phase === 'running') return 'started';
      if (phase === 'failed') return 'failed';
      // 'completed' 不在名单里：快照路对「无前相位」的完成态本来就落 'none'（不补演庆祝）。
      return null;
    }
    default:
      return null;
  }
}

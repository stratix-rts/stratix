/**
 * 文件职责：游戏存档协调器（task_033）—— 渲染侧的持久化编排：
 *   ① 启动恢复：loadSnapshot（IPC → 主进程 DAO）→ 构造「注入 core store 的角色/单位 + 交给战场的站位种子」；
 *   ② 档案落库：订阅 core 广播，characters 数组实质变化时把**变化的档案**存回主进程；
 *   ③ 站位落库（@since mission_1796651148231_9 改口径）：**只落用户手动摆位**。
 *      ★ 投影出来的站位**不再自动落库** —— 位置是**算出来的**（world/objects/pose-projection），
 *        落库就是第二份状态（库里说他在哪、战场说他在哪，两份会漂）。
 *      ★ 手动摆位的判据 = world 通道的 unit.move（右击移动 = 用户显式指定站位）；
 *        落库时带 pinned=1 ⇒ 投影仲裁时**手动压过投影**（见 pose-projection 的仲裁口径）。
 *      ★ 落库时**带上副本归属**（@since v3.3，task_210 / M2-11）：站位是按副本归属的事实，
 *        不带归属的行会被 COALESCE 归回默认沙盒 ⇒ 非沙盒副本读站位读不到。
 * 输入：GameSaveApi（preload 暴露的 IPC 面）、core/bus、core/store。
 * 输出：注入用的 RestoreInjection；两条 IPC 写通道的调用。
 * 禁止事项：
 *   1. import fs / sqlite / electron 主进程模块 —— 渲染层没有 Node 能力，持久化一律经 IPC；
 *   2. 自己解释存档以外的业务（等级、命名）—— 那是 core/character 的职责；
 *      「记录 ↔ CharacterView」的纯翻译已独立成 character-record.ts（两侧共用同一份）；
 *   3. 高频刷库 —— 位置事件必须防抖合并（拖拽/移动每帧都在发，2-5s 批量落一次）；
 *   4. 读档失败时阻塞启动 —— 存档坏了应该降级成"空世界 + 警告"，绝不能让游戏起不来。
 *
 * why 协调器放 app 层而不是 core：落库是 IO，core 零 IO 是分层铁律；
 *   组合根（main-entry）只负责把它接进总线和 store，翻译与防抖细节住在这里。
 *
 * why 走 onState/onWorldEvent 而不是让 core/character 直接调 DAO：
 *   core 不知道存储的存在（依赖方向：app → core，不能反过来）；
 *   「状态变了 → 持久化」本来就是组合根侧的关注点（与 agentDetection 快照并入 store 同一模式）。
 *
 * @since v3.12，task_033；v3.43（task_080 / service-split A4）把纯翻译拆到 character-record.ts，
 *        本文件保留再导出（向后兼容）。
 * @since mission_1796651148231_9：站位落库口径改为「只落手动摆位 + pinned=1」（自动站位不落库）。
 */

import { onState, onWorldEvent, type Unsubscribe } from '../../../core/bus';
import { scopeOf } from '../../../core/project/entity-scope';
import { worldStore, type CoreStore } from '../../../core/store';
import { type CharacterView } from '../../../core/types';
import { computeFormationSlots } from '../../../core/unit/formation';

import {
  buildRestoreInjection,
  characterIdFromUnitId,
  characterViewToRecord,
  type RestoreInjection,
} from './character-record';
import type { GameSaveSnapshot, PersistedCharacterRecord, PersistedUnitPosition } from './game-save-dao';
import { writeSideInstanceId } from './instance-scope';

// ============================================================================
// IPC 面（与 src/electron/preload.ts 的 gameSave 段保持同构 —— 那边是实现，这边是形状）
// ============================================================================

/** 快照读取结果（IPC 往返载荷）。ok=false 时 characters/unitPositions 缺省。 */
export interface GameSaveSnapshotResult extends GameSaveSnapshot {
  readonly ok: boolean;
  readonly error?: string;
}

export interface GameSaveWriteResult {
  readonly ok: boolean;
  readonly error?: string;
}

/** preload 暴露的存档 API（main-entry 只认这个形状，不 import electron）。 */
export interface GameSaveApi {
  /** 读完整快照（角色档案 + 全部站位）。 */
  loadSnapshot(): Promise<GameSaveSnapshotResult>;
  /** 批量 upsert 角色档案。 */
  saveCharacters(records: readonly PersistedCharacterRecord[]): Promise<GameSaveWriteResult>;
  /**
   * 批量 upsert 单位站位。
   *
   * ★ 条目可带 `instanceId`（@since v3.3，task_210 / M2-11）：副本归属随条目一起落库
   *   （主进程那层拿不到副本归属 —— 归属由渲染侧在**事件到达时**盖上，见 start 里的说明）。
   *   不带 = 未归属 ⇒ 行落 NULL（步 N2 的 COALESCE 口径归默认沙盒）。
   * ★ 这条通道**只走手动摆位**（@since mission_1796651148231_9）：投影出来的站位不落库，
   *   所以走这条通道的行一律是用户手动摆的位 ⇒ 主进程把落库的行标成 pinned=1
   *   （手动摆位压过投影，仲裁口径见 world/objects/pose-projection）。
   */
  saveUnitPositions(entries: readonly PersistedUnitPosition[]): Promise<GameSaveWriteResult>;
}

/** 从 window.electronAPI 取存档 API；非 Electron 环境（纯 vite dev）返回 null。 */
export function gameSaveApi(): GameSaveApi | null {
  const api = (window as unknown as { electronAPI?: { gameSave?: GameSaveApi } }).electronAPI;
  return api?.gameSave ?? null;
}

// ============================================================================
// 记录 ↔ CharacterView 翻译（纯函数，恢复与落库共用同一对映射，不许两侧各写一份）
// ============================================================================

/**
 * 翻译层已独立成模块（@since v3.43，task_080 / service-split A4）：
 *   「记录 ↔ CharacterView」的映射与「快照 → 恢复注入」的组装是**纯函数**，
 *   渲染侧的协调器与 service 进程（gateway 恢复世界态）共用同一份。
 *   本文件仍按原路径再导出（向后兼容既有调用方），新代码请直接引 character-record。
 */
export {
  buildRestoreInjection,
  characterIdFromUnitId,
  characterViewToRecord,
  parseAppearanceJson,
  recordToCharacterView,
  type RestoreInjection,
} from './character-record';

// ============================================================================
// 协调器
// ============================================================================

export interface GameSaveCoordinatorOptions {
  /** 存档 IPC 面（gameSaveApi() 的产物；单测注入 fake）。 */
  readonly api: GameSaveApi;
  /** 状态持有者；默认 worldStore 单例（单测用 createStore() 隔离）。 */
  readonly store?: CoreStore;
  /** 站位落库防抖窗口（ms）；默认 3000（任务规格 2-5s）。 */
  readonly debounceMs?: number;
}

export interface GameSaveCoordinator {
  /**
   * 启动恢复：读快照 → 构造注入包。失败**不抛**：返回空注入 + 打警告（降级为空世界，
   * 启动不能被存档问题卡死）。组合根拿返回值写 store / 塞 registry。
   */
  restore(): Promise<RestoreInjection>;
  /**
   * 接上两条订阅（档案 diff 落库 + 手动站位防抖落库）。必须在 restore 注入**之后**调：
   * 先订阅后注入的话，注入那批档案会被 diff 当成"新变化"整批回写一遍（无害但白费 IPC）。
   * 返回 stop；重复 start 是 no-op。
   */
  start(): () => void;
  /** 退订 + 立即冲刷未落盘的站位缓冲（尽力而为，失败只警告）。 */
  stop(): void;
  /** 仅供单测观测：当前缓冲里待落库的**手动摆位**条数。 */
  readonly pendingPositionCount: number;
}

export function createGameSaveCoordinator(options: GameSaveCoordinatorOptions): GameSaveCoordinator {
  const api = options.api;
  const store = options.store ?? worldStore;
  const debounceMs = options.debounceMs ?? 3000;

  // 已入库档案的引用台账：CharacterView 是不可变对象，字段变了就是新引用 ——
  // 按「同 id 比引用」diff，只把真变了的那几条送去 IPC（全量回写既慢也会把 created_at 语义搅浑）。
  const knownCharacters = new Map<string, CharacterView>();
  let lastCharactersRef: readonly CharacterView[] = [];
  /**
   * 待落库的**手动摆位**（characterId → 条目）。
   * 只有被 unit.move（右击移动 = 用户显式指定站位）认领过的坐标才进这里
   * ⇒ 走这条通道的行全是用户摆的位（主进程据此把 pinned 列落成 1），
   *   投影算出来的站位一律不落库。
   */
  const positionBuffer = new Map<string, PersistedUnitPosition>();
  let flushTimer: ReturnType<typeof setTimeout> | null = null;
  let running = false;
  let stops: Unsubscribe[] = [];

  const warn = (message: string, error: unknown): void => {
    console.warn(`[GameSave] ${message}`, error);
  };

  const flushPositions = (): void => {
    flushTimer = null;
    if (positionBuffer.size === 0) return;
    const entries = Array.from(positionBuffer.values());
    positionBuffer.clear();
    api
      .saveUnitPositions(entries)
      .then((result) => {
        if (!result.ok) warn('站位落库被拒', result.error ?? 'unknown');
      })
      .catch((error) => warn('站位落库失败', error));
  };

  const scheduleFlush = (): void => {
    if (flushTimer !== null) return;
    flushTimer = setTimeout(flushPositions, debounceMs);
  };

  const restore = async (): Promise<RestoreInjection> => {
    try {
      const result = await api.loadSnapshot();
      if (!result.ok) {
        warn(`读档被拒，降级为空世界：${result.error ?? 'unknown'}`, '');
        return { characters: [], units: [], positionsByUnitId: new Map() };
      }
      return buildRestoreInjection(result);
    } catch (error) {
      // IPC 通道本身不通（非 Electron / 主进程异常）：同样降级，不阻塞启动。
      warn('读档失败，降级为空世界', error);
      return { characters: [], units: [], positionsByUnitId: new Map() };
    }
  };

  const start = (): (() => void) => {
    if (running) return stop;
    running = true;

    // 台账初始化为当前状态：注入过的档案不算"新变化"（见 start 的 JSDoc 时序要求）。
    lastCharactersRef = store.getState().characters;
    knownCharacters.clear();
    for (const character of lastCharactersRef) knownCharacters.set(character.id, character);

    const offState = onState((state) => {
      if (state.characters === lastCharactersRef) return;
      lastCharactersRef = state.characters;

      // 按 id 比引用找变化项（新增 + 字段被改写的）。core 的不可变更新保证：没变的还是旧引用。
      const changed: PersistedCharacterRecord[] = [];
      for (const character of state.characters) {
        if (knownCharacters.get(character.id) === character) continue;
        knownCharacters.set(character.id, character);
        changed.push(characterViewToRecord(character, Date.now()));
      }
      // 台账收缩（角色被删）目前契约里没有命令路径，不处理 —— 真出现时 Known 台账会留旧项，
      // 影响仅是"同 id 重建角色时少一次回写"，无害。
      if (changed.length === 0) return;

      api
        .saveCharacters(changed)
        .then((result) => {
          if (!result.ok) warn('档案落库被拒', result.error ?? 'unknown');
        })
        .catch((error) => warn('档案落库失败', error));
    });

    const offWorld = onWorldEvent((event) => {
      // 站位落库的唯一入口 = **用户手动摆位**（world 通道的 unit.move = 右击移动）。
      // why 不再订阅 unit.position 自动落库（@since mission_1796651148231_9）：
      //   unit.position 既是投影/编队落位的结果，也是手动移动的结果 —— 自动落库 = 第二份状态
      //   （库里说他在哪、战场说他在哪，两份会漂）。位置改成**算出来的**（world/objects/pose-projection），
      //   库里只留用户手动摆的位（pinned=1），仲裁时手动压过投影。
      if (event.type !== 'unit.move') return;
      // 落位口径与 runtime 的 applyUnitMove 完全一致（同一个纯函数 computeFormationSlots）
      //   ⇒ 存下来的就是屏幕上看到的终值（不另写一份布局口径）。
      const known = new Set(store.getState().units.map((unit) => unit.id));
      const ordered = event.unitIds.filter((unitId) => known.has(unitId));
      for (const slot of computeFormationSlots(ordered, { x: event.x, y: event.y })) {
        const characterId = characterIdFromUnitId(slot.unitId);
        // 非角色单位（无前缀）或台账外单位不入库：unit_positions 的键必须是真实角色。
        if (characterId === null || !knownCharacters.has(characterId)) continue;
        // 副本归属（@since v3.3，task_210 / M2-11）：站位是**按副本归属的事实** ⇒ 落库要带归属，
        //   否则该行会被 COALESCE 归回默认沙盒 ⇒ 非沙盒副本读站位读不到。
        //   why 在**事件到达时**取归属（不是落库时）：防抖窗口（默认 3s）里可能切副本
        //   ⇒ 落库那一刻再取会把上一副本的坐标盖上下一副本的归属。
        //   why 归属源 = 当前活跃副本（store.activeInstanceId）：与 M1 桥接层的过滤同源
        //   （world/bridge/bus-adapter.ts 的 currentScope = scopeOf(state.activeInstanceId)）。
        const instanceId = writeSideInstanceId(scopeOf(store.getState().activeInstanceId));
        positionBuffer.set(characterId, {
          characterId,
          x: slot.x,
          y: slot.y,
          // 默认沙盒 ⇒ 不带这个键（行保持 NULL ⇒ 沙盒路径与写侧补齐前逐字节一致）。
          ...(instanceId ? { instanceId } : {}),
        });
      }
      if (positionBuffer.size > 0) scheduleFlush();
    });

    stops = [
      () => {
        offState();
        offWorld();
      },
    ];
    return stop;
  };

  const stop = (): void => {
    if (!running) return;
    running = false;
    stops.forEach((off) => off());
    stops = [];
    // 页面卸载前把缓冲里的站位冲出去（尽力而为；IPC 不通就认了，下轮启动会有 3s 内的站位回退）。
    if (flushTimer !== null) {
      clearTimeout(flushTimer);
      flushPositions();
    }
    knownCharacters.clear();
  };

  return {
    restore,
    start,
    stop,
    get pendingPositionCount() {
      return positionBuffer.size;
    },
  };
}

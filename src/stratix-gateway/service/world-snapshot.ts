/**
 * 文件职责：**service 进程的世界态快照**（missions + characters）—— 序列化 / 反序列化 / 恢复翻译。
 *   快照 = 一份「重启后要把世界态恢复成什么样」的完整事实：编组任务（含正文与检查点）
 *   与角色名册。落盘由 world-persist.ts 负责（IO + 防抖），本模块只做**纯翻译**。
 * 输入：WorldState（活的状态）/ 快照 JSON 原文（untrusted）。
 * 输出：可序列化的快照对象 / 恢复进 store 的世界态。
 * 禁止事项：
 *   1. 在这里做 IO（读文件 / 写文件）—— 那是 world-persist.ts 的活；
 *   2. 自己抄一份「角色 ↔ 记录」的映射 —— 翻译只有一份，在
 *      app/services/persistence/character-record.ts（渲染侧与 service 侧共用）；
 *   3. 认识 MCP / HTTP —— 本模块必须能被纯 node 进程 import；
 *   4. 解析失败就抛出去打断启动 —— 坏档降级成空世界 + 一行警告（与 world-restore.ts 同一口径）。
 *
 * why 快照是**一份文件**而不是散落几张表：missions 与 characters 同属「世界态」，
 *   一起存一起读，恢复出来才不会自相矛盾（任务指向的单位与名册对不上号）。
 *   文件落在 gateway 的 dataDir 下（与 SQLite 同级）—— 纯文本、可人工检查、可手工写坏做降级演练。
 *
 * @since v3.7（task_133）missions + characters 持久化落盘（重启可恢复）。
 * @since task_201_02 快照保留拆解关系：parentId / decomposition / instanceId 随 missions
 *   一并序列化与恢复（依赖 dependsOn 原有口径不变）—— 重启后父任务聚合验收门仍按
 *   原子任务关系工作、跨副本拆解不串 scope。坏形状的 decomposition 整条丢弃（不截断、
 *   不修补成"合法"审计），不让启动崩溃。
 * @since task_210_06 角色归属随档：character 的 instanceId 一并序列化与恢复（可选键，
 *   老档零变化）—— 专用服务拓扑里这份文件是角色跨重启的唯一事实源，丢了归属
 *   重启后别副本的角色会被缺省口径归进沙盒（跨副本串入）。
 * @since schema v18（mission_1796737326195_6 S2）模型绑定随档：character 的 model 一并序列化与恢复
 *   （可选键，老档缺键 = 未绑定，零变化；纯加键，不升 WORLD_SNAPSHOT_VERSION）。
 *   why 带上：角色级模型绑定要跨重启还在，而 boot 按快照优先恢复、再把快照角色回写 SQLite ——
 *   快照不带 model ⇒ 重启后运行态是「未绑定」，回写还会把库里的 model 清成 NULL。与 instanceId
 *   同一句：专用服务拓扑里这份文件是角色跨重启的事实源。
 */

import { MISSION_PHASES as MISSION_PHASES_FROM_ENGINE } from '@stratix/task-engine';

// @since task_1798220727984_47：有序管线随档（类型与上限常量单源 = core/mission/mission-pipeline.ts）。
// @since task_1798252230126_6：段 repo 随档解析（词表 / 缺省单源 = core 的再导出）。
import {
  DEFAULT_MISSION_PIPELINE_REPO,
  MAX_PIPELINES,
  MAX_PIPELINE_SEGMENTS,
  MISSION_PIPELINE_REPO_IDS,
  type MissionPipeline,
  type MissionPipelineRepo,
  type MissionPipelineSegmentStatus,
} from '../../core/mission';
import {
  recordToCharacterView,
  type RestoreInjection,
} from '../../app/services/persistence/character-record';
import type { PersistedCharacterRecord } from '../../app/services/persistence/game-save-dao';
import { toCharacterUnit } from '../../core/character';
import {
  normalizeBrief,
  syncUnitMissions,
  type MissionDecompositionChildRecord,
  type MissionDecompositionRecord,
} from '../../core/mission';
import type { CoreStore } from '../../core/store';
import {
  MAX_DECOMPOSITION_CHILDREN,
  MAX_MISSIONS,
  MAX_MISSION_CHECKPOINTS,
  MAX_MISSION_DEPENDENCIES,
  MISSION_PRIORITIES,
  type MissionCheckpoint,
  type MissionPhase,
  type MissionPriority,
  type MissionView,
  type WorldState,
} from '../../core/types';

/** 快照格式版本（将来改结构时靠它识别旧档）。 */
export const WORLD_SNAPSHOT_VERSION = 1;

/** 合法的任务相位词表（快照里出现别的值 = 脏数据，跳过）。
 *  取自 @stratix/task-engine 的唯一出处（@since task_1797009318241_10 增 awaiting_review）
 *  —— 快照恢复与相位机同一份词表：待复核的任务重启后不会因为"词表里没有"被当成脏数据丢掉。 */
const MISSION_PHASES: readonly MissionPhase[] = MISSION_PHASES_FROM_ENGINE;

/** 一份世界态快照（落盘后的文件内容就是这个对象的 JSON）。 */
export interface WorldSnapshot {
  readonly version: number;
  /** 落盘时刻（epoch ms）—— 给人看的，不参与业务判定。 */
  readonly savedAt: number;
  /** 编组任务（含正文 / 检查点 / 依赖）。 */
  readonly missions: readonly MissionView[];
  /** 角色名册（形状 = 既有 SQLite 角色记录，本文件不另立一套）。 */
  readonly characters: readonly PersistedCharacterRecord[];
  /**
   * **有序任务管线**（可选段，@since task_1798220727984_47）—— 管线是编排层，
   *   不进 WorldState（广播面零变化），但计划本身要跨重启还在：
   *   老档缺键 = 没排过管线，行为与过去一致（纯加键，不升 WORLD_SNAPSHOT_VERSION，
   *   与 schema v18 角色模型绑定随档同一先例）。
   */
  readonly pipelines?: readonly MissionPipeline[];
}

/** 恢复结果（供启动日志与测试断言用）。 */
export interface WorldSnapshotRestoreResult {
  /** 恢复进 store 的角色数。 */
  readonly characters: number;
  /** 恢复进 store 的战场单位数（角色单位，与建档时同一投影）。 */
  readonly units: number;
  /** 恢复进 store 的编组任务数。 */
  readonly missions: number;
  /** 被判脏而丢弃的条目数（角色 + 任务合计）。 */
  readonly skipped: number;
}

// ============================================================================
// 状态 → 快照（纯函数）
// ============================================================================

/** 建快照所需的外部输入（时间与角色建档时刻由调用方给 —— 本模块不读时钟）。 */
export interface BuildWorldSnapshotInput {
  readonly state: WorldState;
  /** 落盘时刻。 */
  readonly now: number;
  /**
   * 角色的建档时刻（epoch ms）。
   * why 由调用方给：CharacterView 里**没有** createdAt 字段（契约如此），
   *   而角色记录的 created_at 决定恢复后的名册顺序（loadCharacters 按它升序）——
   *   这个值只能由**持有者**（落盘方）一路带着，不能每次现编。
   */
  readonly characterCreatedAt: (characterId: string) => number;
  /**
   * **有序任务管线**（可选，@since task_1798220727984_47）—— 由调用方（落盘件）经
   *   manager 的窄口取（管线集合不在 WorldState 里，本模块不认识 manager）。
   * 缺省 / 空数组：快照不带 pipelines 键（老档零变化）。
   */
  readonly pipelines?: readonly MissionPipeline[];
}

/** 活的状态 → 快照（纯函数）。 */
export function buildWorldSnapshot(input: BuildWorldSnapshotInput): WorldSnapshot {
  return {
    version: WORLD_SNAPSHOT_VERSION,
    savedAt: input.now,
    missions: input.state.missions.map(toMissionRecord),
    // 管线随档（@since task_1798220727984_47）：纯浅拷贝（免得 JSON 里出现共享引用被
    //   后续写入者误改）；空集合不写键 —— 老档形状零变化。
    ...(input.pipelines && input.pipelines.length > 0
      ? {
          pipelines: input.pipelines.map((pipeline) => ({
            ...pipeline,
            segments: pipeline.segments.map((segment) => ({ ...segment })),
          })),
        }
      : {}),
    characters: input.state.characters.map((character) => ({
      id: character.id,
      name: character.name,
      agentKind: character.agentKind ?? null,
      persona: character.persona,
      level: character.level,
      exp: character.experience,
      appearanceJson: character.appearance ? JSON.stringify(character.appearance) : null,
      bodyType: character.appearance?.bodyType ?? null,
      skinId: character.skinId ?? null,
      externalSessionId: character.externalSessionId ?? null,
      contextEnabled: character.contextEnabled ?? true,
      createdAt: input.characterCreatedAt(character.id),
      // 归属随档（@since task_210_06）：characters 表在专用服务拓扑里没有写入点，
      //   这份文件是角色跨重启的唯一事实源 —— 丢了归属，重启后别的副本的角色会被
      //   按「缺省 = 默认沙盒」口径归进沙盒（跨副本串入）。missions 早在 task_201_02
      //   就带 instanceId 入档，characters 补齐同一口径。缺省（未归属）不写键，老档零变化。
      ...(character.instanceId ? { instanceId: character.instanceId } : {}),
      // 模型绑定随档（@since schema v18 / mission_1796737326195_6 S2）：绑定要跨重启还在，而这份文件
      //   是专用服务拓扑里角色跨重启的事实源（boot 按它优先恢复，再拿它回写 SQLite）—— 不带 model
      //   ⇒ 重启后是「未绑定」，库里的绑定也被回写清成 NULL。缺省（未绑定 / 显式 null）不写键，
      //   老档零变化。
      ...(character.model ? { model: character.model } : {}),
    })),
  };
}

/**
 * MissionView → 快照条目（纯拷贝：去掉 undefined 的可选字段，免得 JSON 里出现 undefined）。
 *
 * @since task_201_02 拆解关系一并入档：`parentId` / `decomposition` / `instanceId` 都要
 *   原样落盘 —— 父子关系与拆解审计是**重启后父任务聚合验收门仍能工作**的前提，
 *   instanceId 丢了则跨副本拆解恢复后会串 scope（children 与 parent 落进同一副本）。
 */
function toMissionRecord(mission: MissionView): MissionView {
  return {
    id: mission.id,
    title: mission.title,
    phase: mission.phase,
    unitIds: [...mission.unitIds],
    createdAt: mission.createdAt,
    ...(mission.priority ? { priority: mission.priority } : {}),
    ...(mission.brief ? { brief: mission.brief } : {}),
    ...(mission.checkpoints ? { checkpoints: mission.checkpoints.map((c) => ({ ...c })) } : {}),
    ...(mission.dependsOn ? { dependsOn: [...mission.dependsOn] } : {}),
    ...(mission.instanceId !== undefined && mission.instanceId !== null
      ? { instanceId: mission.instanceId }
      : {}),
    ...(mission.parentId !== undefined && mission.parentId !== null
      ? { parentId: mission.parentId }
      : {}),
    ...(mission.decomposition
      ? {
          decomposition: {
            at: mission.decomposition.at,
            children: mission.decomposition.children.map((child) => ({ ...child })),
          },
        }
      : {}),
  };
}

// ============================================================================
// 快照原文 → 快照（宽容解析：坏档降级，不抛）
// ============================================================================

/**
 * 解析快照原文（untrusted）。
 *
 * 返回 null = **整个档不可用**（不是对象 / 版本不认识 / 字段形状不对）→ 调用方降级成空世界。
 * 单条脏数据（某个任务字段不对、某个角色没名字）只丢那一条，不拖垮整档。
 */
export function parseWorldSnapshot(raw: unknown): WorldSnapshot | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;

  const version = Number(obj.version ?? 0);
  if (!Number.isFinite(version) || version < 1 || version > WORLD_SNAPSHOT_VERSION) return null;

  const missions = Array.isArray(obj.missions) ? obj.missions : [];
  const characters = Array.isArray(obj.characters) ? obj.characters : [];

  return {
    version,
    savedAt: Number(obj.savedAt ?? 0) || 0,
    missions: missions.map(parseMissionRecord).filter((m): m is MissionView => m !== null),
    characters: characters
      .map(parseCharacterRecord)
      .filter((c): c is PersistedCharacterRecord => c !== null),
    // 管线随档（宽容解析）：缺键 / 不是数组 = 没有管线段（老档零变化）；
    //   单条脏（id 空 / 段形状不对）整条丢，不拖垮整档。
    ...(Array.isArray(obj.pipelines)
      ? { pipelines: obj.pipelines.map(parsePipelineRecord).filter((p): p is MissionPipeline => p !== null) }
      : {}),
  };
}

/**
 * 解析单条管线记录（@since task_1798220727984_47，脏 → null 整条丢弃）。
 *
 * 宽容口径（与 parseMissionRecord 同一纪律）：id 必须非空字符串；段必须是
 *   { missionId: 非空字符串, status: 三值词表之一 }；时间戳缺省 0（老档 / 倒档不因它废整条）；
 *   段数截到 MAX_PIPELINE_SEGMENTS、条数截到 MAX_PIPELINES（有界纪律：坏档不许撑爆内存）。
 */
function parsePipelineRecord(raw: unknown): MissionPipeline | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const id = typeof obj.id === 'string' ? obj.id.trim() : '';
  if (id.length === 0) return null;
  if (!Array.isArray(obj.segments)) return null;
  const statuses: readonly MissionPipelineSegmentStatus[] = ['pending', 'active', 'done'];
  const segments = obj.segments
    .map((entry): { missionId: string; repo?: MissionPipelineRepo; status: MissionPipelineSegmentStatus } | null => {
      if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) return null;
      const seg = entry as Record<string, unknown>;
      const missionId = typeof seg.missionId === 'string' ? seg.missionId.trim() : '';
      const status = statuses.includes(seg.status as MissionPipelineSegmentStatus)
        ? (seg.status as MissionPipelineSegmentStatus)
        : null;
      if (missionId.length === 0 || !status) return null;
      // 段的目标仓（@since task_1798252230126_6）：键缺席 / 旧档无键 = 主仓缺省（词表
      //   外的值不整条丢弃 —— 落档宽进，按主仓落，读侧 segmentRepo 归一兜底）。
      const repo =
        typeof seg.repo === 'string' && MISSION_PIPELINE_REPO_IDS.includes(seg.repo as MissionPipelineRepo)
          ? (seg.repo as MissionPipelineRepo)
          : DEFAULT_MISSION_PIPELINE_REPO;
      return {
        missionId,
        // 主仓段不落 repo 键：与建档侧同款（老档形状零变化）。
        ...(repo !== DEFAULT_MISSION_PIPELINE_REPO ? { repo } : {}),
        status,
      };
    })
    .filter(
      (s): s is { missionId: string; repo?: MissionPipelineRepo; status: MissionPipelineSegmentStatus } =>
        s !== null
    )
    .slice(0, MAX_PIPELINE_SEGMENTS);
  if (segments.length === 0) return null;
  return {
    id,
    ...(typeof obj.title === 'string' && obj.title.length > 0 ? { title: obj.title } : {}),
    segments,
    createdAt: Number(obj.createdAt ?? 0) || 0,
    updatedAt: Number(obj.updatedAt ?? 0) || 0,
  };
}

/** 解析单条任务（脏 → null）。 */
function parseMissionRecord(raw: unknown): MissionView | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const obj = raw as Record<string, unknown>;
  const id = typeof obj.id === 'string' ? obj.id : '';
  const title = typeof obj.title === 'string' ? obj.title : '';
  if (!id || !title) return null;
  const phase = MISSION_PHASES.includes(obj.phase as MissionPhase) ? (obj.phase as MissionPhase) : null;
  if (!phase) return null;

  const unitIds = Array.isArray(obj.unitIds)
    ? obj.unitIds.filter((v): v is string => typeof v === 'string')
    : [];
  const checkpoints: MissionCheckpoint[] = Array.isArray(obj.checkpoints)
    ? obj.checkpoints
        .filter((c): c is Record<string, unknown> => typeof c === 'object' && c !== null)
        .map((c) => ({ at: Number(c.at ?? 0) || 0, note: typeof c.note === 'string' ? c.note : '' }))
        .slice(-MAX_MISSION_CHECKPOINTS)
    : [];
  const dependsOn = Array.isArray(obj.dependsOn)
    ? obj.dependsOn.filter((v): v is string => typeof v === 'string').slice(0, MAX_MISSION_DEPENDENCIES)
    : [];
  const priority = MISSION_PRIORITIES.includes(obj.priority as MissionPriority)
    ? obj.priority as MissionPriority
    : undefined;

  const briefRaw = (typeof obj.brief === 'object' && obj.brief !== null
    ? obj.brief
    : undefined) as Record<string, unknown> | undefined;
  const brief = normalizeBrief({
    ...(typeof briefRaw?.requirements === 'string' ? { requirements: briefRaw.requirements } : {}),
    ...(typeof briefRaw?.acceptance === 'string' ? { acceptance: briefRaw.acceptance } : {}),
    ...(typeof briefRaw?.deliverables === 'string' ? { deliverables: briefRaw.deliverables } : {}),
    ...(typeof briefRaw?.constraints === 'string' ? { constraints: briefRaw.constraints } : {}),
  });

  // @since task_201_02 拆解关系与副本归属：缺省（老档）→ 字段不出现，行为与过去一致。
  const instanceId =
    typeof obj.instanceId === 'string' && obj.instanceId.length > 0 ? obj.instanceId : undefined;
  const parentId =
    typeof obj.parentId === 'string' && obj.parentId.length > 0 ? obj.parentId : undefined;
  const decomposition = parseDecompositionRecord(obj.decomposition);

  return {
    id,
    title,
    phase,
    unitIds,
    createdAt: Number(obj.createdAt ?? 0) || 0,
    ...(priority ? { priority } : {}),
    ...(brief ? { brief } : {}),
    ...(checkpoints.length > 0 ? { checkpoints } : {}),
    ...(dependsOn.length > 0 ? { dependsOn } : {}),
    ...(instanceId !== undefined ? { instanceId } : {}),
    ...(parentId !== undefined ? { parentId } : {}),
    ...(decomposition ? { decomposition } : {}),
  };
}

/**
 * 解析一条拆解审计记录（@since task_201_02，坏 → undefined 整条丢弃）。
 *
 * 审计记录是父任务聚合验收门的**权威依据**，所以坏形状的处理口径比其它字段更保守：
 * **整条丢弃，绝不截断/修补成一份看起来合法的审计** —— 截断一份"声明 4 个子任务但
 * 只有 3 条合法"的记录，等于替坏档伪造了一个"少一个孩子的合法拆解"，父门会放行
 * 本该阻塞的任务。合法物化产物的形状（包合同）：2..MAX 个子任务、key/missionId
 * trim 后非空、key 与 missionId 各自全程唯一。对不上任何一条 = 坏档。
 */
function parseDecompositionRecord(raw: unknown): MissionDecompositionRecord | undefined {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  const at = Number(obj.at);
  if (!Number.isFinite(at)) return undefined;
  if (!Array.isArray(obj.children) || obj.children.length === 0) return undefined;
  // 超出包合同上限的记录不可能是合法物化产物 → 整条丢弃（截断 = 伪造审计）。
  if (obj.children.length > MAX_DECOMPOSITION_CHILDREN) return undefined;
  const children: MissionDecompositionChildRecord[] = [];
  for (const entry of obj.children) {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) return undefined;
    const child = entry as Record<string, unknown>;
    const key = typeof child.key === 'string' ? child.key.trim() : '';
    const missionId = typeof child.missionId === 'string' ? child.missionId.trim() : '';
    if (key.length === 0 || missionId.length === 0) return undefined;
    children.push({ key, missionId });
  }
  const keys = new Set(children.map((child) => child.key));
  const missionIds = new Set(children.map((child) => child.missionId));
  if (keys.size !== children.length || missionIds.size !== children.length) return undefined;
  return { at, children };
}

/** 解析单条角色记录（脏 → null）。 */
function parseCharacterRecord(raw: unknown): PersistedCharacterRecord | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const obj = raw as Record<string, unknown>;
  const id = typeof obj.id === 'string' ? obj.id : '';
  const name = typeof obj.name === 'string' ? obj.name : '';
  if (!id || !name) return null;
  const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);
  return {
    id,
    name,
    agentKind: str(obj.agentKind),
    persona: typeof obj.persona === 'string' ? obj.persona : '',
    level: Number(obj.level ?? 1) || 1,
    exp: Number(obj.exp ?? 0) || 0,
    appearanceJson: str(obj.appearanceJson),
    bodyType: str(obj.bodyType),
    skinId: str(obj.skinId),
    externalSessionId: str(obj.externalSessionId),
    contextEnabled: obj.contextEnabled !== false,
    createdAt: Number(obj.createdAt ?? 0) || 0,
    // 归属随档（@since task_210_06）：缺省（老档无此键）→ 不带 instanceId ——
    //   行为与过去一致（按 COALESCE 口径归默认沙盒），零数据改写。
    ...(typeof obj.instanceId === 'string' && obj.instanceId.length > 0
      ? { instanceId: obj.instanceId }
      : {}),
    // 模型绑定随档（@since schema v18 / mission_1796737326195_6 S2）：缺省（老档无此键）/ null /
    //   空串 / 非字符串 → 不带 model 键 = 未绑定（不编默认模型），与 instanceId 同一守卫口径。
    ...(typeof obj.model === 'string' && obj.model.length > 0 ? { model: obj.model } : {}),
  };
}

// ============================================================================
// 快照 → 世界态（纯函数 + store 写入）
// ============================================================================

/**
 * 把快照恢复进 store（角色 + 单位 + 编组任务）。
 *
 * 幂等：id 已在 store 里就跳过（不重复投影单位）。
 * 不抛：坏数据已由 parseWorldSnapshot 过滤掉，这一步只做写入。
 */
export function restoreWorldFromSnapshot(
  store: CoreStore,
  snapshot: WorldSnapshot
): WorldSnapshotRestoreResult {
  const restored = buildSnapshotInjection(snapshot);
  const missions = snapshot.missions.slice(0, MAX_MISSIONS);

  let characters = 0;
  let units = 0;
  let restoredMissions = 0;
  let skipped = 0;

  store.setState((current) => {
    const knownCharacterIds = new Set(current.characters.map((character) => character.id));
    const knownUnitIds = new Set(current.units.map((unit) => unit.id));
    const knownMissionIds = new Set(current.missions.map((mission) => mission.id));

    const nextCharacters = restored.characters.filter(
      (character) => !knownCharacterIds.has(character.id)
    );
    const nextUnits = restored.units.filter((unit) => !knownUnitIds.has(unit.id));
    const nextMissions = missions.filter((mission) => !knownMissionIds.has(mission.id));

    characters = nextCharacters.length;
    units = nextUnits.length;
    restoredMissions = nextMissions.length;

    if (nextCharacters.length === 0 && nextUnits.length === 0 && nextMissions.length === 0) {
      return current;
    }

    // 单位占用：恢复出来的任务要重新占住它的单位（与建档 / 指派时同一投影口径 syncUnitMissions）。
    // 终态任务不占单位 —— 与 core 的语义一致（syncUnitMissions 自己判终态）。
    let mergedUnits = [...current.units, ...nextUnits];
    for (const mission of nextMissions) {
      mergedUnits = syncUnitMissions(mergedUnits, mission);
    }

    return {
      ...current,
      characters: [...current.characters, ...nextCharacters],
      units: mergedUnits,
      missions: [...current.missions, ...nextMissions],
    };
  });

  skipped = Math.max(0, snapshot.characters.length - characters) + Math.max(0, snapshot.missions.length - restoredMissions);

  return { characters, units, missions: restoredMissions, skipped };
}

/**
 * 快照 → 恢复注入包（角色 + 单位投影）。
 *
 * why 复用 character-record 的注入包：角色的「单位投影」只有这一份口径
 *   （buildRestoreInjection → toCharacterUnit），抄一份必然与建档时的单位 id / 字段漂移。
 */
export function buildSnapshotInjection(snapshot: WorldSnapshot): RestoreInjection {
  const characters = snapshot.characters
    .map((record) => recordToCharacterView(record))
    .filter((view): view is NonNullable<typeof view> => view !== null);

  // 单位 id 由角色 id 派生（与建档时同一函数）—— 这里复用 core 的投影。
  return {
    characters,
    units: characters.map((character) => toCharacterUnit(character)),
    positionsByUnitId: new Map(),
  };
}

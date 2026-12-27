/**
 * 文件职责：**方案双轨**的领域口径（纯逻辑 + 双轨记录登记处）——
 *   一份方案需求同时派给 ≥2 个**不同 agentKind** 的角色独立解题（每条解法线 = 一条**轨道**），
 *   副驾事后对比两份交付做语义合成，把「采纳了谁的 / 没采纳谁的 / 为什么」逐条留痕、可回放。
 *
 * 产品语义（术语按 docs/UBIQUITOUS-LANGUAGE.md 的口径）：
 *   编组任务 = mission；轨道 = 一条独立解题线；合成记录 = 两条轨道的对比结论；
 *   审计账本 = append-only 的合成调用流水。
 *
 * 分层（why 这么切 —— 每层只做自己那一件事，规则没有第二份）：
 *   - 本模块：**只判**「能不能双轨」与「合成的前提满不满」（纯函数，零 IO、不写状态）；
 *   - 落库（原子创建 N 条子任务 + 单位占用投影）→ manager.ts 的 dualTrackMission（core 写入面）；
 *   - 落盘与审计（合成记录 / 审计账本）→ MCP 工具层（那里才有 dataDir；core 零 IO 铁律）。
 *
 * ★ 为什么双轨元数据不挂在 MissionView 上：MissionView 的契约在 `@stratix-rts/task-engine`（packages/），
 *   本单的文件范围不含 packages/ —— 扩字段就是越界。因此双轨记录走**本模块的登记处**
 *   （与 lineage.ts 的守门登记处同一范式：模块级、单一真相、进程内共享）。
 *   登记处的另一份**持久副本**由 MCP 层落盘到 `<dataDir>/dualtrack/<missionId>/`（跨重启可回看）。
 *
 * 禁止事项：
 *   1. 在这里做 IO —— 落盘是 MCP 层的事（core 零 IO）；
 *   2. 在这里做语义合成 —— 合成是**模型活**；本模块与工具只做确定性的事（校验 / 落盘 / 留痕）；
 *   3. 抄一份「终态」的判定 —— 终态只有 `@stratix-rts/task-engine` 那一份（isTerminalPhase）。
 */

import type { MissionBrief, MissionView } from '../types';

import { isTerminalPhase } from './machine';

/** 轨道条数下限（SPEC：2–3 条）。 */
export const DUALTRACK_MIN_TRACKS = 2;
/** 轨道条数上限（SPEC：2–3 条）。 */
export const DUALTRACK_MAX_TRACKS = 3;
/** 轨道标签上限（码点）—— 标签要进子任务标题与合成记录，短一点人读得懂。 */
export const DUALTRACK_LABEL_MAX_CODE_POINTS = 32;
/** 角色 id 上限（码点）。 */
export const DUALTRACK_CHARACTER_ID_MAX_CODE_POINTS = 64;

/** 轨道标注前缀（写进子任务 brief 的 requirements 头部）。 */
export const DUALTRACK_TRACK_TAG_PREFIX = '【双轨·';
/** 轨道标注后缀。 */
export const DUALTRACK_TRACK_TAG_SUFFIX = '】';
/**
 * 独立解题铁条（写进子任务 brief 的 constraints 尾部）。
 *
 * why 必须逐字写进每条轨道的合同：双轨的全部价值在于**两份真正独立的解法** ——
 *   一条轨道读了另一条轨道的分支 / 工作区 / 结果，合成就只剩「确认」而不是「对比」，
 *   双轨退化成单轨 + 陪跑，机制白做。铁条进合同 = 它随任务派下去，worker 看得见。
 */
export const DUALTRACK_INDEPENDENCE_RULE = '独立解题：禁止读取另一轨道的分支/工作区/结果';

/** brief 四段合同（与拆解同一份口径）。 */
export const DUALTRACK_BRIEF_FIELDS = [
  'requirements',
  'acceptance',
  'deliverables',
  'constraints',
] as const;

/** 一条轨道的入参（派单方给：谁去解 + 这条轨道叫什么）。 */
export interface DualTrackTrackSpec {
  /** 承接轨道的角色 id（必须有 agentKind —— 双轨要求不同模型族）。 */
  readonly characterId: string;
  /** 轨道标签（本次派生内唯一；进子任务标题、brief 标注与合成记录）。 */
  readonly label: string;
}

/** 一条轨道（解析后：角色、模型族与它要占的单位都定了）。 */
export interface DualTrackResolvedTrack {
  readonly label: string;
  readonly characterId: string;
  readonly characterName: string;
  /** 角色绑定的 agent 种类（模型族）—— 双轨的互异性就判它。 */
  readonly agentKind: string;
  /** 这条轨道占用的战场单位（该角色名下的单位；没有 = 轨道停在 draft 待指派）。 */
  readonly unitIds: readonly string[];
}

/** 双轨记录里的一条轨道（落库后：带上子任务 id）。 */
export interface DualTrackTrack extends DualTrackResolvedTrack {
  /** 这条轨道派出去的那条子任务（编组任务）id。 */
  readonly taskId: string;
}

/** 双轨元数据（挂在一条编组任务名下）。 */
export interface MissionDualTrackRecord {
  /** 父编组任务 id。 */
  readonly missionId: string;
  /** 轨道（按输入顺序）。 */
  readonly tracks: readonly DualTrackTrack[];
  /** 互为 twin 的子任务 id 对（两条轨道 = 1 对；三条轨道 = 3 对）。 */
  readonly twins: readonly (readonly [string, string])[];
  /** 派生时间（毫秒时间戳）。 */
  readonly createdAt: number;
}

/** 双轨结构化拒绝码（形状照 decompose-rejected 的 issue 列表）。 */
export type DualTrackIssueCode =
  /** 轨道条数不在 [2, 3]。 */
  | 'tracks-count'
  /** 轨道标签 trim 后为空。 */
  | 'missing-label'
  /** 轨道标签在本次派生内重复。 */
  | 'duplicate-label'
  /** 角色 id trim 后为空。 */
  | 'missing-character'
  /** 角色不在名册里。 */
  | 'unknown-character'
  /** 角色没绑定 agent 种类（无从判模型族互异）。 */
  | 'unknown-agent-kind'
  /** 两条轨道的 agentKind 相同（双轨的硬要求：不同模型族）。 */
  | 'duplicate-agent-kind'
  /** 共享方案 brief 四段不全。 */
  | 'incomplete-brief'
  /** 父任务已收尾（终态不改写历史）。 */
  | 'parent-terminal'
  /** 父任务已经是双轨（不重复派生）。 */
  | 'parent-already-dualtracked'
  /** 生成的子任务 id 与既有任务撞车。 */
  | 'duplicate-mission-id';

/** 一条结构化拒绝事实。 */
export interface DualTrackIssue {
  readonly code: DualTrackIssueCode;
  /** 违规轨道标签；计划级 / 父任务级问题为 null。 */
  readonly label: string | null;
  readonly detail: string;
}

/** 角色信息（判双轨只需要这三样）。 */
export interface DualTrackCharacterInfo {
  readonly id: string;
  readonly name: string;
  /** 绑定的 agent 种类；null = 未绑定（双轨无从判互异）。 */
  readonly agentKind: string | null;
}

/** 单位信息（找角色名下的战场单位）。 */
export interface DualTrackUnitInfo {
  readonly id: string;
  /** 关联角色 id；null = 无关联单位。 */
  readonly characterId: string | null;
}

/** 双轨入参的校验结论。 */
export type DualTrackValidation =
  | { readonly ok: true; readonly tracks: readonly DualTrackResolvedTrack[] }
  | { readonly ok: false; readonly issues: readonly DualTrackIssue[] };

/** 合成前提的判定结论。 */
export type DualTrackSynthesisCheck =
  | {
      readonly ok: true;
      readonly record: MissionDualTrackRecord;
      readonly trackStates: readonly DualTrackTrackState[];
    }
  | {
      readonly ok: false;
      /** not-dualtrack = 这条编组任务不是双轨；tracks-not-terminal = 轨道还没跑完。 */
      readonly code: 'not-dualtrack' | 'tracks-not-terminal';
      readonly detail: string;
      /** 没跑完的轨道（tracks-not-terminal 时非空）。 */
      readonly pending?: readonly DualTrackTrackState[];
    };

/** 一条轨道在合成那一刻的状态。 */
export interface DualTrackTrackState {
  readonly label: string;
  readonly taskId: string;
  /** 子任务相位；任务不在世界态里时为 'missing'。 */
  readonly phase: string;
  /** 是否已进终态（done / cancelled）。 */
  readonly terminal: boolean;
}

/**
 * 校验一次双轨派生的轨道清单（纯函数）。
 *
 * 规则（一次性聚合成 issues 返回，不悄悄丢弃 —— 与拆解同一口径）：
 *   1. 轨道条数在 [2, 3]；
 *   2. 标签非空且本次派生内唯一；
 *   3. 角色 id 非空、角色在名册里、角色已绑定 agent 种类；
 *   4. **agentKind 两两互异** —— 双轨的硬要求（同模型族不算双轨）。
 *
 * @param specs 入参轨道清单。
 * @param characters 名册里的角色（判 agentKind 与名字）。
 * @param units 战场单位（找角色名下的单位 —— 轨道要有活干的对象）。
 */
export function validateDualTrackTracks(
  specs: readonly DualTrackTrackSpec[],
  characters: readonly DualTrackCharacterInfo[],
  units: readonly DualTrackUnitInfo[]
): DualTrackValidation {
  const issues: DualTrackIssue[] = [];

  if (!Array.isArray(specs) || specs.length < DUALTRACK_MIN_TRACKS || specs.length > DUALTRACK_MAX_TRACKS) {
    issues.push({
      code: 'tracks-count',
      label: null,
      detail: `轨道条数须在 ${DUALTRACK_MIN_TRACKS}..${DUALTRACK_MAX_TRACKS} 之间，实际 ${Array.isArray(specs) ? specs.length : 0}`,
    });
    return { ok: false, issues };
  }

  const characterById = new Map(characters.map((character) => [character.id, character]));
  const unitsByCharacter = new Map<string, string[]>();
  for (const unit of units) {
    if (!unit.characterId) continue;
    const bucket = unitsByCharacter.get(unit.characterId);
    if (bucket) bucket.push(unit.id);
    else unitsByCharacter.set(unit.characterId, [unit.id]);
  }

  const seenLabels = new Set<string>();
  const kindByLabel = new Map<string, string>();
  const resolved: DualTrackResolvedTrack[] = [];

  for (const raw of specs) {
    const label = (raw?.label ?? '').trim();
    const characterId = (raw?.characterId ?? '').trim();
    if (label.length === 0) {
      issues.push({ code: 'missing-label', label: null, detail: '轨道标签不能为空' });
      continue;
    }
    if (label.length > DUALTRACK_LABEL_MAX_CODE_POINTS) {
      issues.push({
        code: 'missing-label',
        label,
        detail: `轨道标签超过 ${DUALTRACK_LABEL_MAX_CODE_POINTS} 码点（实际 ${label.length}）`,
      });
      continue;
    }
    if (seenLabels.has(label)) {
      issues.push({ code: 'duplicate-label', label, detail: `轨道标签「${label}」在本次派生内重复` });
      continue;
    }
    seenLabels.add(label);

    if (characterId.length === 0) {
      issues.push({ code: 'missing-character', label, detail: '轨道缺少角色 id' });
      continue;
    }
    if (characterId.length > DUALTRACK_CHARACTER_ID_MAX_CODE_POINTS) {
      issues.push({
        code: 'unknown-character',
        label,
        detail: `角色 id 超过 ${DUALTRACK_CHARACTER_ID_MAX_CODE_POINTS} 码点`,
      });
      continue;
    }
    const character = characterById.get(characterId);
    if (!character) {
      issues.push({ code: 'unknown-character', label, detail: `角色「${characterId}」不在名册里` });
      continue;
    }
    const agentKind = character.agentKind?.trim() ?? '';
    if (agentKind.length === 0) {
      issues.push({
        code: 'unknown-agent-kind',
        label,
        detail: `角色「${character.name || characterId}」没绑定 agent 种类，无从判双轨的模型族互异`,
      });
      continue;
    }
    const sameKind = kindByLabel.get(agentKind);
    if (sameKind !== undefined) {
      issues.push({
        code: 'duplicate-agent-kind',
        label,
        detail: `轨道「${label}」与轨道「${sameKind}」的 agentKind 相同（${agentKind}）—— 双轨要求不同模型族`,
      });
      continue;
    }
    kindByLabel.set(agentKind, label);

    resolved.push({
      label,
      characterId,
      characterName: character.name,
      agentKind,
      unitIds: [...(unitsByCharacter.get(characterId) ?? [])],
    });
  }

  if (issues.length > 0) return { ok: false, issues };
  return { ok: true, tracks: resolved };
}

/**
 * 共享方案 brief 的四段完整性（纯函数）。
 *
 * why 要独立判：双轨的**共享**是「同一份方案需求」—— 四段不全的 brief 派下去，
 *   两条轨道解的其实不是同一件事，合成就没有可比性。
 *
 * @returns null = 四段齐全；否则给一条 issue。
 */
export function validateDualTrackBrief(brief: MissionBrief | undefined): DualTrackIssue | null {
  const missing = DUALTRACK_BRIEF_FIELDS.filter((field) => (brief?.[field] ?? '').trim().length === 0);
  if (missing.length === 0) return null;
  return {
    code: 'incomplete-brief',
    label: null,
    detail: `共享方案 brief 四段不全，缺：${missing.join('、')}`,
  };
}

/**
 * 给一条轨道造 brief：requirements 头部加轨道标注，constraints 尾部加独立解题铁条。
 *
 * why 标注加在 requirements **头部**而不是别处：worker 读合同先读「要做什么」——
 *   标注在第一行，「你在哪条轨道上」就不会被漏读。
 */
export function buildDualTrackBrief(base: MissionBrief, label: string): MissionBrief {
  const requirements = (base.requirements ?? '').trim();
  const acceptance = (base.acceptance ?? '').trim();
  const deliverables = (base.deliverables ?? '').trim();
  const constraints = (base.constraints ?? '').trim();
  return {
    requirements: `${DUALTRACK_TRACK_TAG_PREFIX}${label}${DUALTRACK_TRACK_TAG_SUFFIX}${requirements}`,
    acceptance,
    deliverables,
    constraints:
      constraints.length > 0
        ? `${constraints}\n${DUALTRACK_INDEPENDENCE_RULE}`
        : DUALTRACK_INDEPENDENCE_RULE,
  };
}

/**
 * 互为 twin 的子任务 id 对（两两配对）。
 *
 * why 两两配对而不是只给一个「主副」：三轨时每一对都是可比对的（副驾可以逐对说「A 与 B 一致、
 *   A 与 C 分歧」），单列「主副」会把其中一轨降级成陪跑。
 */
export function pairTwinTaskIds(taskIds: readonly string[]): readonly (readonly [string, string])[] {
  const pairs: (readonly [string, string])[] = [];
  for (let left = 0; left < taskIds.length; left += 1) {
    for (let right = left + 1; right < taskIds.length; right += 1) {
      pairs.push([taskIds[left], taskIds[right]]);
    }
  }
  return pairs;
}

/* ── 双轨记录登记处（进程内单一真相）──────────────────────────────────────────
 *
 * why 是模块级而不是构造参数：编组任务写入面在两个组合根里构造（main-entry / gateway），
 *   而双轨的读口（MCP 的合成工具）与写口（双轨派生工具）**不在同一条构造链上** ——
 *   硬塞进构造参数就得改两个组合根（本次范围内不允许改）。
 *   登记处与 lineage.ts 的守门登记处同一范式：单一真相、进程内共享、缺省即「没有」。
 */
const dualTrackRecords = new Map<string, MissionDualTrackRecord>();

/** 登记一条双轨记录（覆盖同 id 的旧记录 —— 重复派生在写入侧已被拒）。 */
export function registerDualTrackRecord(record: MissionDualTrackRecord): void {
  dualTrackRecords.set(record.missionId, record);
}

/** 取一条双轨记录（没有 = 这条编组任务不是双轨）。 */
export function getDualTrackRecord(missionId: string): MissionDualTrackRecord | undefined {
  return dualTrackRecords.get(missionId);
}

/** 清空登记处（单测隔离用 —— 生产代码不许调）。 */
export function clearDualTrackRecords(): void {
  dualTrackRecords.clear();
}

/**
 * 合成前提判定（纯函数）：这条编组任务是双轨吗？两条轨道都跑完了吗？
 *
 * why 判据放在 core：合成工具与任何别的读口都必须对「能不能合成」有**同一份**答案 ——
 *   合成是模型活，但「前提满不满」是确定性的事实，不该有两个口径。
 *
 * @param missions 世界态里的编组任务（读轨道子任务的相位）。
 * @param record 这条编组任务的双轨记录（没有 = 不是双轨）。
 */
export function checkDualTrackSynthesisReady(
  missions: readonly MissionView[],
  record: MissionDualTrackRecord | undefined
): DualTrackSynthesisCheck {
  if (!record) {
    return {
      ok: false,
      code: 'not-dualtrack',
      detail: '这条编组任务不是双轨派生的（没有双轨元数据）',
    };
  }
  const missionById = new Map(missions.map((mission) => [mission.id, mission]));
  const trackStates: DualTrackTrackState[] = record.tracks.map((track) => {
    const mission = missionById.get(track.taskId);
    const phase = mission?.phase ?? 'missing';
    return {
      label: track.label,
      taskId: track.taskId,
      phase,
      terminal: mission ? isTerminalPhase(mission.phase) : false,
    };
  });
  const pending = trackStates.filter((state) => !state.terminal);
  if (pending.length > 0) {
    return {
      ok: false,
      code: 'tracks-not-terminal',
      detail: `还有 ${pending.length} 条轨道没收尾：${pending
        .map((state) => `${state.label}（${state.taskId}，${state.phase}）`)
        .join('、')}`,
      pending,
    };
  }
  return { ok: true, record, trackStates };
}

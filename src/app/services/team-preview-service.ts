/**
 * 文件职责：一句话建队③（M2 · mission_1797440650507_23，试锋）—— 团队预览服务。
 * 匹配成功 → 生成团队预览（§2 队形 + §3 护栏全带）；**确认前零写**：预览是纯值，
 * `confirmed: true` 后才按 plannedCommands 逐字执行真实写面（character.create /
 * mission.create，全是既有 core 通道）。
 * 合同：预写守门抛错（TeamPreviewError），写后失败如实回执（不回滚、不编造 id）。
 * 护栏数值全部引用既有常量（eval-optimize-loop / task-engine / core/types），不另造数。
 */

import {
  DEFAULT_MISSION_PRIORITY,
  DEFAULT_MISSION_WIP_LIMIT,
  type MissionBrief,
  type MissionPriority,
} from '@stratix/task-engine';

import { scopeOf } from '../../core/project/entity-scope';
import { MAX_CHARACTERS_PER_INSTANCE } from '../../core/capacity';
import {
  DEFAULT_TASK_MAX_OUTPUT_EVENTS,
  isBindableAgentKind,
  type AgentKind,
  type CharacterView,
} from '../../core/types';
import { validateCharacterName } from '../../core/character/name';
import { CHARACTER_UNIT_ID_PREFIX } from '../../core/character/unit-projection';
import { SKIN_IDS } from '../../core/theme/skin-registry';

import {
  DEFAULT_EVAL_OPTIMIZE_MAX_ATTEMPTS,
  DEFAULT_EVAL_OPTIMIZE_TIMEOUT_MS,
} from './eval-optimize-loop';
import { MAX_TEAM_PLAN_BRIEF_FIELD_CODEPOINTS } from './team-plan';
import { matchTeamIntent, type TeamTemplateId } from './team-intent-matcher';

// ============================ 常量 ============================

/** §2 最小完整队形：1 编排者 + 2 工人 + 1 复核者 = 4 个新角色名额。 */
export const TEAM_SIZE = 4;
/** 工人数 N=2（§2「编排者 + N 工人 + 复核者」的最小完整取值）。 */
export const TEAM_WORKER_COUNT = 2;
/** 目标上限（码点）——「一句话」口径，与 TEAM_REQUEST_MAX_CODEPOINTS 同级。 */
export const MAX_PREVIEW_GOAL_CODEPOINTS = 200;
/** 进程内有界预览 store：满员拒新建（预览是合同不是缓存），不淘汰。 */
export const MAX_PENDING_PREVIEWS = 64;
/** 中文序号（工人命名用）。 */
const ORDINALS = ['一', '二', '三', '四', '五', '六', '七', '八', '九', '十'] as const;

// ============================ 拒绝 ============================

export type TeamPreviewErrorCode =
  // 意图匹配兜底（matchTeamIntent 原样透传）
  | 'empty-request' | 'request-too-long' | 'no-template-match' | 'ambiguous-intent'
  // 预览阶段守门
  | 'no-orchestrator'   // 名册空：没有可派生拟名的既有角色
  | 'roster-full'       // 名册 + TEAM_SIZE 超上限
  | 'no-driver'         // 名册有角色但无活跃 driver（确认者缺位）
  | 'bad-goal'          // 拟名过不了 core 命名裁决面（禁词/版本号/超长）
  | 'preview-store-full' // 待确认预览满 64 张
  // 确认阶段预写守门（全部在第一处真实写之前）
  | 'not-found' | 'bad-confirmation' | 'instance-mismatch' | 'preview-not-draft' | 'driver-mismatch' | 'name-conflict';

export class TeamPreviewError extends Error {
  readonly suggestion: string | null;
  constructor(readonly code: TeamPreviewErrorCode, message: string, suggestion?: string) {
    super(message);
    this.name = 'TeamPreviewError';
    this.suggestion = suggestion ?? null;
  }
}

// ============================ 预览形状 ============================

/** 预览成员位：字段即 character.create 载荷的形状（逐字一致守卫的口径）。 */
export interface TeamPreviewMember {
  readonly role: 'orchestrator' | 'worker' | 'reviewer';
  readonly roleLabel: string;
  readonly name: string;
  readonly agentKind: AgentKind;
  readonly skinId: string;
  readonly persona: string;
}

export interface TeamPreview {
  readonly version: 1;
  readonly previewId: string;
  /** draft = 待确认（零写）；confirmed = 已落库（重复确认拒）。 */
  readonly status: 'draft' | 'confirmed';
  readonly goal: string;
  readonly template: TeamTemplateId;
  readonly templateLabel: string;
  readonly instanceId: string;
  readonly createdAt: number;
  readonly orchestrator: TeamPreviewMember;
  readonly workers: readonly TeamPreviewMember[];
  readonly reviewer: TeamPreviewMember;
  /** §3 护栏（全带；数值引用既有常量）。 */
  readonly guardrails: {
    readonly verificationStopCondition: string;
    readonly maxReworkRounds: number;
    readonly timeoutMs: number;
    readonly maxOutputEvents: number;
    readonly wipLimit: number;
    readonly singleDriver: true;
    readonly confirmedBy: string;
    readonly haltEndpoint: string;
  };
  /** 确认后将派发的真实命令（逐字载荷；unitIds 未创建不可编造 ⇒ mission 一条以 null 占位）。 */
  readonly plannedCommands: readonly {
    readonly key: string;
    readonly command: 'character.create' | 'mission.create';
    readonly payload: Record<string, unknown>;
  }[];
}

export interface TeamPreviewConfirmResult {
  readonly previewId: string;
  readonly instanceId: string;
  readonly idempotencyKey: string;
  readonly status: 'succeeded' | 'failed';
  readonly steps: readonly {
    readonly key: string;
    readonly command: 'character.create' | 'mission.create';
    readonly executed: boolean;
    readonly ref: { readonly kind: 'character' | 'mission'; readonly id: string } | null;
  }[];
  /** 建档成功的角色 id（按预览成员序；半失败时只含已成功的，如实）。 */
  readonly characterIds: readonly string[];
  /** 立任务 id（未立为 null，不编造）。 */
  readonly missionId: string | null;
  readonly failedKey: string | null;
  readonly error: string | null;
}

export interface TeamPreviewContext {
  readonly characters: readonly CharacterView[];
  readonly activeDriver: string | null;
}

export interface TeamPreviewServiceOptions {
  /** 唯一建档通道（core CharacterManager.createCharacter 的收窄视图）。 */
  readonly characters: {
    createCharacter(input: {
      readonly name: string;
      readonly agentKind: AgentKind;
      readonly skinId: string;
      readonly persona?: string;
    }): { readonly ok: true; readonly character: { readonly id: string; readonly name: string } }
      | { readonly ok: false; readonly code: string };
  };
  /** 唯一立任务通道（core MissionManager.createMission 的收窄视图；指派名单非空 ⇒ pending）。 */
  readonly missions: {
    createMission(input: {
      readonly title: string;
      readonly unitIds: readonly string[];
      readonly brief?: MissionBrief;
      readonly priority?: MissionPriority;
    }): { readonly id: string } | null;
  };
  /** 名册与活跃 driver 读口（全量 store；服务内按 scopeOf 过滤到本副本）。 */
  readonly getContext: (instanceId: string) => TeamPreviewContext;
}

export interface TeamPreviewService {
  preview(goal: string, instanceId: string): TeamPreview;
  confirm(previewId: string, input: {
    readonly confirmed: true;
    readonly instanceId: string;
    readonly driverId: string;
    readonly idempotencyKey: string;
  }): Promise<TeamPreviewConfirmResult>;
  get(previewId: string): TeamPreview | null;
  pendingCount(): number;
}

// ============================ 小工具 ============================

const codePoints = (value: string): number => Array.from(value).length;

/** 按名额序从 SKIN_IDS 确定性选皮肤（相对名册现状偏移，不随机）。 */
const pickSkin = (seatIndex: number): string => SKIN_IDS[seatIndex % SKIN_IDS.length];

/**
 * 拟建档名唯一化：与名册大小写不敏感冲突时加中文序号后缀（≤10 次仍撞 ⇒ 返回 null）。
 * why 预览期就算：确认执行才撞名会半途失败；预览给的名 = 确认后落库的名。
 */
function dedupeName(candidate: string, taken: ReadonlySet<string>): string | null {
  let name = candidate;
  for (let i = 0; i <= ORDINALS.length; i += 1) {
    if (!taken.has(name.toLowerCase())) return name;
    if (i === ORDINALS.length) return null;
    name = `${candidate}${ORDINALS[i]}`;
  }
  return null;
}

/** 目标 → 名字词根：取前 8 码点、去掉命名裁决面拒收的收尾标点。 */
function goalRoot(goal: string): string {
  const root = Array.from(goal.trim()).slice(0, 8).join('');
  return root.replace(/[。.,，、!！?？:：;；\s]+$/u, '') || '建队';
}

// ============================ 工厂 ============================

export function createTeamPreviewService(options: TeamPreviewServiceOptions): TeamPreviewService {
  let seq = 0;
  /** 进程内有界 store（预览 id → 预览值）。 */
  const previews = new Map<string, TeamPreview>();
  /** 已消耗幂等键（同键重复确认拒，防重放）。 */
  const usedIdempotencyKeys = new Set<string>();

  const countInstance = (instanceId: string): number => {
    const scope = scopeOf(instanceId);
    let n = 0;
    for (const p of previews.values()) if (scopeOf(p.instanceId) === scope) n += 1;
    return n;
  };

  const service: TeamPreviewService = {
    pendingCount: () => previews.size,

    get: (previewId) => previews.get(previewId) ?? null,

    preview(goalRaw, instanceId) {
      // ① 意图匹配（兜底原样透传，零写）
      const intent = matchTeamIntent(goalRaw);
      if (!intent.ok) {
        throw new TeamPreviewError(intent.code, intent.message, intent.suggestion);
      }

      // ② 名册读口 + scopeOf 过滤到本副本
      const roster = options.getContext(instanceId).characters
        .filter((c) => scopeOf(c.instanceId) === scopeOf(instanceId));
      if (roster.length === 0) {
        throw new TeamPreviewError('no-orchestrator', '当前项目名册为空，没有可派生拟名的既有角色 · 请先建档一个角色');
      }
      if (roster.length + TEAM_SIZE > MAX_CHARACTERS_PER_INSTANCE) {
        throw new TeamPreviewError('roster-full', `名册 ${roster.length} + 本队 ${TEAM_SIZE} 超上限 ${MAX_CHARACTERS_PER_INSTANCE}，建不下这个队`);
      }

      // ③ 活跃 driver（确认者缺位拒；§3 单 driver 护栏的预览侧）
      const driver = (options.getContext(instanceId).activeDriver ?? '').trim();
      if (!driver) {
        throw new TeamPreviewError('no-driver', '当前项目没有活跃 driver（确认者缺位）· 请先接管 driver 再生成预览');
      }

      // ④ 有界 store 满员拒新建
      if (previews.size >= MAX_PENDING_PREVIEWS) {
        throw new TeamPreviewError('preview-store-full', `待确认预览已满 ${MAX_PENDING_PREVIEWS} 张（预览是合同不是缓存）`);
      }
      if (countInstance(instanceId) >= MAX_PENDING_PREVIEWS) {
        throw new TeamPreviewError('preview-store-full', `本项目待确认预览已满 ${MAX_PENDING_PREVIEWS} 张`);
      }

      // ⑤ 拟名：词根 = 目标前 8 码点；与名册查重 + 后缀化；四名全过 core 命名裁决面
      const goal = goalRaw.trim();
      const root = goalRoot(goal);
      const taken = new Set(roster.map((c) => c.name.toLowerCase()));
      const label: Record<TeamTemplateId, string> = {
        'step-by-step': '按步骤来（顺序链）',
        'parallel': '几件事一起干（并行）',
        'orchestrator-workers': '你看着分工（编排者-工人）',
        'evaluator-optimizer': '做完自己改到通过（评估-优化自循环）',
      };
      const planned: { role: TeamPreviewMember['role']; label: string; name: string }[] = [
        { role: 'orchestrator', label: '编排者', name: dedupeName(`${root}编排者`, taken) ?? '' },
        { role: 'worker', label: '工人', name: dedupeName(`${root}工人一`, taken) ?? '' },
        { role: 'worker', label: '工人', name: dedupeName(`${root}工人二`, taken) ?? '' },
        { role: 'reviewer', label: '复核者', name: dedupeName(`${root}复核者`, taken) ?? '' },
      ];
      for (const m of planned) {
        if (!m.name) {
          throw new TeamPreviewError('bad-goal', `目标词根「${root}」的拟名后缀空间耗尽（10 个候选全撞名）· 请换一个说法`);
        }
        const verdict = validateCharacterName(m.name);
        if (!verdict.ok) {
          throw new TeamPreviewError('bad-goal', `拟名「${m.name}」过不了建档命名规则（${verdict.code}）· 请换一个目标说法`, '换不含禁词/版本号的目标说法');
        }
      }

      // ⑥ agentKind：从活跃 driver 对应名册角色读 kind，认不得回落 'claude-code'
      const driverChar = roster.find((c) => c.name === driver);
      const driverKind = driverChar?.agentKind;
      const agentKind: AgentKind = driverKind !== null && driverKind !== undefined && isBindableAgentKind(driverKind) ? driverKind : 'claude-code';

      // ⑦ 组装成员（皮肤按名册现状 + 名额序确定性轮转）
      const members: TeamPreviewMember[] = planned.map((m, i) => ({
        role: m.role,
        roleLabel: m.label,
        name: m.name,
        agentKind,
        skinId: pickSkin(roster.length + i),
        persona: `【${m.label}】围绕目标「${goal}」按「${label[intent.match.template]}」模板协作：${m.role === 'orchestrator' ? '负责拆解目标、派工与汇总' : m.role === 'worker' ? '负责执行分配的子工作' : '负责按验收标准复核产出'}。`,
      }));
      const [orchestrator, workerA, workerB, reviewer] = members;

      // ⑧ §3 护栏（数值全部引用既有常量）
      const guardrails = {
        verificationStopCondition: '真实验证作停止条件：验收命令全部 exit 0 才算完成，不得以任何成员自述完成代替真实验证。',
        maxReworkRounds: DEFAULT_EVAL_OPTIMIZE_MAX_ATTEMPTS,
        timeoutMs: DEFAULT_EVAL_OPTIMIZE_TIMEOUT_MS,
        maxOutputEvents: DEFAULT_TASK_MAX_OUTPUT_EVENTS,
        wipLimit: DEFAULT_MISSION_WIP_LIMIT,
        singleDriver: true as const,
        confirmedBy: driver,
        haltEndpoint: 'POST /api/tasks/:taskId/evaluation/halt',
      };

      // ⑨ plannedCommands：4 条 character.create（逐字载荷）+ 1 条 mission.create（unitIds 未创建不可编造 ⇒ null 占位）
      const plannedCommands = [
        ...members.map((m, i) => ({
          key: `character.create#${i + 1}`,
          command: 'character.create' as const,
          payload: { name: m.name, agentKind: m.agentKind, skinId: m.skinId, persona: m.persona } as Record<string, unknown>,
        })),
        {
          key: 'mission.create',
          command: 'mission.create' as const,
          payload: {
            title: `一句话建队 · ${label[intent.match.template]}`,
            // 预览时新角色还不存在，单位 id 不可编造 —— null 占位，确认执行时填真实单位 id。
            unitIds: null,
            brief: {
              requirements: `围绕目标「${goal}」按「${label[intent.match.template]}」模板完成实现。`,
              acceptance: guardrails.verificationStopCondition,
              deliverables: `四个新角色档案（${members.map((m) => m.name).join('、')}）+ 一条指派给全队的父任务。`,
              constraints: `确认前零写；确认由活跃 driver ${driver} 执行；返修 ≤${guardrails.maxReworkRounds} 轮；超时 ${guardrails.timeoutMs}ms 与输出事件 ≤${guardrails.maxOutputEvents} 跨轮共享；在制品 ≤${guardrails.wipLimit}；可经 ${guardrails.haltEndpoint} 一键停止。`,
            } satisfies MissionBrief,
            priority: DEFAULT_MISSION_PRIORITY,
          } as Record<string, unknown>,
        },
      ];

      const value: TeamPreview = {
        version: 1,
        previewId: `tprev_${(seq += 1)}_${Date.now()}`,
        status: 'draft',
        goal,
        template: intent.match.template,
        templateLabel: label[intent.match.template],
        instanceId,
        createdAt: Date.now(),
        orchestrator,
        workers: [workerA, workerB],
        reviewer,
        guardrails,
        plannedCommands,
      };
      previews.set(value.previewId, value);
      return value;
    },

    async confirm(previewId, input) {
      // ===== 预写守门（全部在第一处真实写之前；任一不过即抛，零写）=====
      const p = previews.get(previewId);
      if (!p) throw new TeamPreviewError('not-found', `预览 ${previewId} 不存在`);
      if (input.confirmed !== true) {
        throw new TeamPreviewError('bad-confirmation', '确认必须显式 confirmed: true（预览是合同，不默认执行）');
      }
      if (scopeOf(input.instanceId) !== scopeOf(p.instanceId)) {
        throw new TeamPreviewError('instance-mismatch', '确认所在项目与预览生成项目不一致');
      }
      if (p.status !== 'draft') {
        throw new TeamPreviewError('preview-not-draft', '预览已确认过，不可重复确认');
      }
      if (usedIdempotencyKeys.has(input.idempotencyKey)) {
        throw new TeamPreviewError('preview-not-draft', '幂等键已消耗，疑似重复确认');
      }
      // 单 driver 双读核对：请求 driverId = 预览时快照 = 执行时现读（TOCTOU）
      const fresh = options.getContext(p.instanceId);
      if (input.driverId !== p.guardrails.confirmedBy || (fresh.activeDriver ?? '').trim() !== input.driverId) {
        throw new TeamPreviewError('driver-mismatch', `确认者必须是当前活跃 driver（预览时为 ${p.guardrails.confirmedBy}）`);
      }
      // 名册复核：容量 + 拟名仍不与名册冲突（TOCTOU）
      const roster = fresh.characters.filter((c) => scopeOf(c.instanceId) === scopeOf(p.instanceId));
      if (roster.length + TEAM_SIZE > MAX_CHARACTERS_PER_INSTANCE) {
        throw new TeamPreviewError('roster-full', `名册 ${roster.length} + 本队 ${TEAM_SIZE} 超上限 ${MAX_CHARACTERS_PER_INSTANCE}`);
      }
      const takenNow = new Set(roster.map((c) => c.name.toLowerCase()));
      const members = [p.orchestrator, ...p.workers, p.reviewer];
      for (const m of members) {
        if (takenNow.has(m.name.toLowerCase())) {
          throw new TeamPreviewError('name-conflict', `拟名「${m.name}」已被名册占用（确认窗口内他人建档）· 请重新生成预览`);
        }
      }

      // ===== 按预览成员序派发真实写面（顺序执行；写后失败如实回执，不回滚不编造）=====
      const steps: { key: string; command: 'character.create' | 'mission.create'; executed: boolean; ref: { kind: 'character' | 'mission'; id: string } | null }[] = [];
      const characterIds: string[] = [];
      for (let i = 0; i < members.length; i += 1) {
        const m = members[i];
        const key = `character.create#${i + 1}`;
        const result = options.characters.createCharacter({
          name: m.name,
          agentKind: m.agentKind,
          skinId: m.skinId,
          persona: m.persona,
        });
        if (!result.ok) {
          return {
            previewId, instanceId: p.instanceId, idempotencyKey: input.idempotencyKey,
            status: 'failed',
            steps: [...steps, { key, command: 'character.create', executed: false, ref: null }],
            characterIds,
            missionId: null,
            failedKey: key,
            error: `建档「${m.name}」被 core 拒绝（${result.code}）· 已建档 ${characterIds.length} 个角色真实存在，任务未立`,
          };
        }
        steps.push({ key, command: 'character.create', executed: true, ref: { kind: 'character', id: result.character.id } });
        characterIds.push(result.character.id);
      }

      // mission.create：unitIds 用真实单位 id（`unit_<characterId>`，形状唯一真相 = unit-projection）
      const missionKey = 'mission.create';
      const mission: { readonly id: string } | null = (() => {
        const mc = p.plannedCommands.find((c) => c.command === 'mission.create');
        const payload = (mc?.payload ?? {}) as {
          title?: string;
          brief?: MissionBrief;
        };
        return options.missions.createMission({
          title: payload.title ?? `一句话建队 · ${p.templateLabel}`,
          unitIds: characterIds.map((id) => `${CHARACTER_UNIT_ID_PREFIX}${id}`),
          brief: payload.brief,
          priority: DEFAULT_MISSION_PRIORITY,
        });
      })();
      if (!mission) {
        return {
          previewId, instanceId: p.instanceId, idempotencyKey: input.idempotencyKey,
          status: 'failed',
          steps: [...steps, { key: missionKey, command: 'mission.create', executed: false, ref: null }],
          characterIds,
          missionId: null,
          failedKey: missionKey,
          error: '立任务被 core 拒绝 · 已建档四角色真实存在，任务未立',
        };
      }
      steps.push({ key: missionKey, command: 'mission.create', executed: true, ref: { kind: 'mission', id: mission.id } });

      // ===== 全部成功：标记 + 记幂等键 =====
      previews.set(previewId, { ...p, status: 'confirmed' });
      usedIdempotencyKeys.add(input.idempotencyKey);
      return {
        previewId, instanceId: p.instanceId, idempotencyKey: input.idempotencyKey,
        status: 'succeeded', steps, characterIds, missionId: mission.id,
        failedKey: null, error: null,
      };
    },
  };
  return service;
}

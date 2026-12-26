/**
 * 文件职责：**有序任务管线（MissionPipeline）的域对象** —— 一等管线对象的类型、
 *   纯判据（推进归约）与模块级登记处（容量上限的跨实例读口，与 wip-gate 同款）。
 *
 * 背景（mission_1798216997307_33 / task_1798220727984_47）：「有序任务队列」此前只能靠
 *   depends_on（ DAG 前置语义，解锁只播报不自动确认）或者父会话人肉盯梢排队 ——
 *   「这一串做完自动接下一串」没有编排层。本文件把它做成**一等管线**：
 *   管线 id + 有序段列表，每段挂一个 missionId + 段状态；前一段的编组任务进 done，
 *   下一段自动走**正常 confirm 路径**（decideMission(accept)）激活 —— WIP 闸、依赖门、
 *   超预算停显确认等既有守门**一道不少**（管线是编排层，不是旁路）。
 *
 * 分层纪律（core 零 IO，与 reevaluation.ts 同款）：
 *   - 本文件只有**类型 + 纯函数**（判据表）——不碰 store、不碰 fs、不跑时钟；
 *   - 推进判据（哪段该 done、哪段该激活、哪段幂等补齐）只有这里一份实现，
 *     manager.ts 只取事实（各 mission 的相位）跑动作（decideMission / 写回管线）；
 *   - 段状态词表三值：pending（还没轮到）→ active（轮到它了）→ done（段收尾）。
 *     **无失败态**：段挂的编组任务被叫停（cancelled）时段如实卡在 active，
 *     管线不自动跳段也不自动报失败 —— 处置权在人（query 里看得见，advance 不再推进）。
 *
 * 为什么管线状态不进 WorldState：WorldState 契约在 packages/contracts（本单合同外），
 *   而管线的读取方只有管线三件工具与落盘件（都经 manager 实例窄口拿）——
 *   实例内集合 + 快照可选段（world-snapshot）已经覆盖「跨重启还在」，
 *   不必为它破广播契约（广播面零变化是本单红线之一）。
 *
 * 禁止事项：
 *   1. 在这里写相位 —— 相位真相只在 mission 上；本文件只**读**相位做归约；
 *   2. 让管线无限增长 —— 条数与段数都有上限常量（MAX_PIPELINES / MAX_PIPELINE_SEGMENTS）；
 *   3. 绕过 confirm 直改相位 —— 激活动作的唯一执行点是 manager.decideMission(accept)；
 *   4. 在这里发 Notice / 上报拒绝 —— 那是 manager 的出口，判据表只回事实。
 *
 * @since task_1798220727984_47（mission_1798216997307_33 · 有序任务管线）
 */

import {
  DEFAULT_PIPELINE_REPO_ID,
  PIPELINE_REPO_IDS as ENGINE_PIPELINE_REPO_IDS,
  PIPELINE_REPO_INSTANCE_MAP,
  type PipelineRepoId,
} from '@stratix/task-engine';

import type { MissionView } from '../types';

import type { MissionWipLimitReader } from './wip-gate';

/* ── 模块级登记处（wip-gate / settlement 同款：跨实例读口的单一事实源） ────────── */

/**
 * **管线容量上限的模块级登记处**（@since task_1798220727984_47）。
 *
 * why 模块级：构造 manager 的组合根有两条（main-entry / gateway stratix-service），
 *   上限配置的实现在服务侧（调度策略），不在同一条构造链上 —— 与 wip-gate 的
 *   setMissionWipLimitReader 同款问题同款解。构造参数优先，缺省问这里。
 * 生命周期纪律：afterEach 必撤（setPipelineWipLimitReader(null)）—— 测试隔离铁律。
 */
let registeredPipelineWipLimitReader: MissionWipLimitReader | null = null;

/** 登记管线容量上限读口（传 null = 撤销登记，闸休眠）。 */
export function setPipelineWipLimitReader(reader: MissionWipLimitReader | null): void {
  registeredPipelineWipLimitReader = reader;
}

/** 取当前登记的管线容量上限读口（没登记 = null，闸休眠）。 */
export function getPipelineWipLimitReader(): MissionWipLimitReader | null {
  return registeredPipelineWipLimitReader;
}

/**
 * **管线变更信号的模块级登记处**（@since task_1798220727984_47）。
 *
 * why 模块级：管线注册表在 manager 实例里，而落盘件（world-persist）在 boot 里
 *   **晚于** createStratixService 构造 —— 变更回调没法走构造参数穿进去
 *   （stratix-service.ts 不在本单合同内）；与 settlement 台账写口同一款问题同款解。
 *   manager 每次实质变更管线集合后调 `getPipelineChangeListener()?.()`，
 *   boot 在落盘件建好后登记「戳落盘件」的回调（notifyExternalChange）。
 * 生命周期纪律：boot stop 时撤登记（传 null）；测试 afterEach 必撤。
 */
let registeredPipelineChangeListener: (() => void) | null = null;

/** 登记管线变更回调（传 null = 撤销登记）。 */
export function setPipelineChangeListener(listener: (() => void) | null): void {
  registeredPipelineChangeListener = listener;
}

/** 取当前登记的管线变更回调（没登记 = null，静默）。 */
export function getPipelineChangeListener(): (() => void) | null {
  return registeredPipelineChangeListener;
}


/* ── 类型 ─────────────────────────────────────────────────────────────── */

/** 段状态词表（三值，无失败态 —— 文件头有说明）。 */
export type MissionPipelineSegmentStatus = 'pending' | 'active' | 'done';

/**
 * 管线段的目标仓词表 —— **不另立词表**，原样再导出 task-engine 的 `PipelineRepoId`
 * （`stratix` = 主仓 / `world` = world 仓；@since mission_1798216997307_34 跨仓长链 R1）。
 * why 再导出而不是散抄：段仓归属的校验、路由与失败提示全走 task-engine 单源
 * （`PIPELINE_REPO_IDS` / `resolvePipelineStepInstanceId`），core 侧只借用不改写。
 */
type MissionPipelineRepo = PipelineRepoId;
export type { MissionPipelineRepo };

/** 未声明 repo 的段按主仓裁决（与 task-engine 缺省词同一处单源，不抄字面量）。 */
export const DEFAULT_MISSION_PIPELINE_REPO: MissionPipelineRepo = DEFAULT_PIPELINE_REPO_ID;

/** 段仓词表的运行时可枚举一份（快照侧随档解析与失败提示共用；不抄字面量清单）。 */
export const MISSION_PIPELINE_REPO_IDS: readonly MissionPipelineRepo[] = ENGINE_PIPELINE_REPO_IDS;

/** 管线的一段：一个编组任务 + 它在管线里的位置状态。 */
export interface MissionPipelineSegment {
  /** 这一段挂的编组任务 id（真单，不是占位 —— 建管线时逐条校验在册）。 */
  readonly missionId: string;
  /**
   * 这一段的目标仓（@since task_1798252230126_6）—— `'stratix'` 主仓 / `'world'` world 仓。
   * 缺省 = 主仓（老档 / 旧调用零迁移，读侧一律 `segmentRepo` 归一）。
   */
  readonly repo?: MissionPipelineRepo;
  readonly status: MissionPipelineSegmentStatus;
}

/**
 * 段仓归属归一（读侧单点）：缺省即主仓，非法值 fail-closed 也落主仓
 * （落盘宽进纪律 —— 世界态的段不再二次拒绝，派发路由由 task-engine 单源兜住）。
 */
export function segmentRepo(segment: Pick<MissionPipelineSegment, 'repo'>): MissionPipelineRepo {
  return segment.repo ?? DEFAULT_MISSION_PIPELINE_REPO;
}

/**
 * 段仓 → 派发实例 id（路由单源 = task-engine 的 `PIPELINE_REPO_INSTANCE_MAP`：
 *   主仓段 → `wsp_sandbox`，world 段 → `wsp_world`）。mission 管线与 task 流水线
 *   共用同一份映射，WIP 预读与派发不各说各话。
 */
export function missionPipelineSegmentInstanceId(
  segment: Pick<MissionPipelineSegment, 'repo'>
): string {
  return PIPELINE_REPO_INSTANCE_MAP[segmentRepo(segment)];
}

/** 一条有序任务管线：管线 id + 有序段列表。 */
export interface MissionPipeline {
  readonly id: string;
  /** 给人看的名字（建管线时的 title，可选）。 */
  readonly title?: string;
  /** 有序段（顺序即执行顺序；至少 1 段，至多 MAX_PIPELINE_SEGMENTS 段）。 */
  readonly segments: readonly MissionPipelineSegment[];
  readonly createdAt: number;
  readonly updatedAt: number;
}

/**
 * 建管线的入参（manager.createPipeline 的形状 —— 序列 missionId 列表 + 可选标题 + 逐段仓）。
 * why 入参是 id 列表而不是段列表：段的 status 是管线自己的事实（一律从 pending 起步），
 *   调用方不该（也不能）指定。
 */
export interface MissionPipelineCreateInput {
  readonly title?: string;
  /** 有序 missionId 列表（顺序即执行顺序；逐条必须真在册，缺一即整体拒绝）。 */
  readonly missionIds: readonly string[];
  /**
   * 逐段目标仓（@since task_1798252230126_6）：与 missionIds 按下标对齐，
   *   未声明 / null / undefined 的下标按主仓裁决。长度超 missionIds 的尾项忽略
   *   （对齐以 missionIds 为准），词表外的仓值整体拒绝（fail-closed，零部分推进）。
   */
  readonly repos?: readonly (MissionPipelineRepo | null | undefined)[];
}

/**
 * 建管线的裁决（判别联合）：ok=false 时带结构化原因（照 decompose-rejected 的
 *   「多原因逐条说清」先例 —— null + 一句话在这里信息量不够）。
 */
export type MissionPipelineCreateDecision =
  | { readonly ok: true; readonly segments: readonly MissionPipelineSegment[] }
  | {
      readonly ok: false;
      readonly code:
        | 'pipeline-empty'
        | 'pipeline-too-long'
        | 'pipeline-mission-not-found'
        | 'pipeline-repo-invalid';
      /** 逐条结构化事实（仅拒绝时非空）：越界的下标 / 不在册的 missionId / 仓值越界的下标。 */
      readonly issues: readonly string[];
    };

/**
 * 建管线的**对外裁决**（manager.createPipeline 的返回形状 —— MCP 面要结构化失败，
 *   照 DualTrackMissionOutcome 的「失败带结构化 issue」先例；null + 一句话在这里
 *   信息量不够：调用方要能逐条说清「哪一段、因为什么」被拒）。
 */
export type MissionPipelineCreateOutcome =
  | { readonly ok: true; readonly pipeline: MissionPipeline }
  | {
      readonly ok: false;
      /** 结构化拒绝事实（逐条给人话与机器码 —— issues 的形状照 decompose-rejected）。 */
      readonly issues: readonly string[];
      /** 机器可读拒绝码（pipeline-rejected / pipeline-limit-reached）。 */
      readonly code: 'pipeline-rejected' | 'pipeline-limit-reached';
    };

/** 推进归约需要的事实：各编组任务当前相位（manager 从世界态取，判据表不碰 store）。 */
export type MissionPhaseReader = (missionId: string) => MissionView['phase'] | undefined;

/**
 * 一次推进归约的结论（纯函数输出 —— manager 照它执行，本文件不写任何状态）。
 *
 * - `pipeline`：归约后的新管线（引用必新 —— 段有变化时；无可变化时原样带回）。
 * - `toActivate`：本轮要激活的 missionId（**按序**，通常 0 或 1 条；级联补齐时可能多条）。
 *   manager 对每条跑 decideMission(accept)；**被拒（WIP 满）不改归约结果** ——
 *   段已在归约里置 active（「轮到它了」），重试由下一次 advance 自然完成。
 * - `notes`：幂等补齐的留痕（如「第 3 段的编组任务已确认，段直接对齐 active，不重复 confirm」）。
 * - `stalled`：无可推进的事实（全 done / active 段等前段收尾 / 卡在 cancelled）——
 *   幂等重入的调用（反复 advance）靠它分辨「没事做」与「坏了」。
 */
export type MissionPipelineAdvanceOutcome =
  | {
      readonly ok: true;
      readonly pipeline: MissionPipeline;
      readonly toActivate: readonly string[];
      readonly notes: readonly string[];
      readonly stalled: boolean;
    }
  | { readonly ok: false; readonly code: 'pipeline-not-found' };

/* ── 容量上限（有界纪律：perf 铁律「广播/集合数据必须有界」） ───────────────── */

/** 一条管线的段数上限。 */
export const MAX_PIPELINE_SEGMENTS = 16;

/** 一个进程里管线总条数上限（实例内集合有界，超出按最旧淘汰？—— 不：超出直接拒建，
 *  管线是人手工排的稀缺计划，静默挤掉旧计划比明确拒绝更伤）。 */
export const MAX_PIPELINES = 32;

/* ── 纯判据 ───────────────────────────────────────────────────────────── */

/**
 * 建（或重建）管线的段列表：id 列表 → 全 pending 的段。
 *
 * 校验（fail-closed，零部分推进）：
 *   - 空列表 ⇒ pipeline-empty（排一条空管线没有意义）；
 *   - 超过 MAX_PIPELINE_SEGMENTS ⇒ pipeline-too-long；
 *   - 任一 missionId 不在册（knownMissionIds 里没有）⇒ pipeline-mission-not-found；
 *   - 任一段仓值不在词表（PIPELINE_REPO_IDS）⇒ pipeline-repo-invalid（@since task_1798252230126_6）。
 *
 * why 整体拒绝：管线是「一段断全链断」的计划 —— 半条管线比没有更误导。
 */
export function missionPipelineCreateDecision(input: {
  readonly missionIds: readonly string[];
  /** 在册 missionId 集合（manager 从世界态取；判据表不做查找）。 */
  readonly knownMissionIds: ReadonlySet<string>;
  /** 逐段目标仓（与 missionIds 按下标对齐；缺项 = 主仓，词表外整体拒绝）。 */
  readonly repos?: readonly (MissionPipelineRepo | null | undefined)[];
}): MissionPipelineCreateDecision {
  const issues: string[] = [];
  const missionIds = input.missionIds;
  if (missionIds.length === 0) {
    return { ok: false, code: 'pipeline-empty', issues: ['mission_ids 为空：至少要有 1 段'] };
  }
  if (missionIds.length > MAX_PIPELINE_SEGMENTS) {
    return {
      ok: false,
      code: 'pipeline-too-long',
      issues: [
        `mission_ids 共 ${missionIds.length} 条，超过单管线上限 ${MAX_PIPELINE_SEGMENTS} 段`,
      ],
    };
  }
  const missing = missionIds.filter((id) => !input.knownMissionIds.has(id));
  if (missing.length > 0) {
    for (const id of missing) {
      issues.push(`mission ${id} 不在编组任务名册里（先建单再排管线）`);
    }
    return { ok: false, code: 'pipeline-mission-not-found', issues };
  }
  // 逐段仓校验（@since task_1798252230126_6）：词表封闭（PIPELINE_REPO_IDS 单源），
  //   越界值逐条点名下标，整体拒绝（管线是「一段断全链断」的计划，零部分推进）。
  //   对齐以 missionIds 为准：超长尾项忽略；null / undefined = 主仓缺省。
  const declaredRepos = input.repos ?? [];
  const repoIssues: string[] = [];
  const normalizedRepos: MissionPipelineRepo[] = [];
  for (let index = 0; index < missionIds.length; index += 1) {
    const requested = declaredRepos[index];
    if (requested === undefined || requested === null) {
      normalizedRepos.push(DEFAULT_MISSION_PIPELINE_REPO);
      continue;
    }
    if (!(ENGINE_PIPELINE_REPO_IDS as readonly string[]).includes(requested)) {
      repoIssues.push(
        `第 ${index + 1} 段的仓「${String(requested)}」不在词表里（可选：${ENGINE_PIPELINE_REPO_IDS.join(' / ')}）`
      );
      continue;
    }
    normalizedRepos.push(requested);
  }
  if (repoIssues.length > 0) {
    return { ok: false, code: 'pipeline-repo-invalid', issues: repoIssues };
  }
  const segments: MissionPipelineSegment[] = missionIds.map((missionId, index) => ({
    missionId,
    // 主仓段不写 repo 键：老档 / 主仓管线形状零变化（读侧 segmentRepo 归一）。
    ...(normalizedRepos[index] !== DEFAULT_MISSION_PIPELINE_REPO
      ? { repo: normalizedRepos[index] }
      : {}),
    status: 'pending',
  }));
  return { ok: true, segments };
}

/** 段挂的编组任务已收尾（done）—— 段随之 done 的唯一判据。cancelled 不算（如实卡住）。 */
export function isPipelineSegmentDone(phase: MissionView['phase'] | undefined): boolean {
  return phase === 'done';
}

/**
 * 段挂的编组任务**已经过了确认点**（confirmed / running / awaiting_review）——
 * 段直接对齐 active、**不再重复 confirm** 的幂等判据。
 *
 * why 认 awaiting_review：它已经跑完在等复核，管线对它没有任何可做的动作
 * （复核归 stratix_mission_complete）；把它当「没激活」再发一次 accept 是非法迁移。
 */
export function isPipelineSegmentActivated(phase: MissionView['phase'] | undefined): boolean {
  return phase === 'confirmed' || phase === 'running' || phase === 'awaiting_review';
}

/**
 * 推进归约（纯函数，判据单源）：给定一条管线与各段 mission 的相位事实，
 * 裁决「哪些段该置 done、哪一段该激活、哪些段幂等补齐」。
 *
 * 归约规则（按段序扫描，**至多一个 active 段** —— 严格有序，不并行放段）：
 *   1. 段 mission 相位 done ⇒ 段 status = done，继续看下一段（级联）；
 *   2. 段已 active 且 mission 相位 done ⇒ 同上（done 覆盖 active）；
 *   3. 扫到第一个未 done 的段：
 *      - mission 相位已过确认点（confirmed / running / awaiting_review）⇒
 *        段对齐 active（幂等补齐），**不**进 toActivate（不重复 confirm），停止扫描；
 *      - mission 相位 pending / draft（还没确认）⇒ 段置 active + 进 toActivate，停止扫描；
 *      - mission 相位 cancelled ⇒ 段原样保留（active 或 pending 不动），记一条 note
 *        （「段挂的编组任务已被叫停，管线停在此段」），停止扫描 —— 处置权在人；
 *      - mission 不在册（被挤出名册）⇒ 同 cancelled 口径：卡住 + note（不假装它能推进）。
 *
 * why 返回新管线而不是就地改：管线集合是不可变纪律的一部分（引用比较是落盘脏检查的依据）。
 * why 无变化时也返回新引用（updatedAt 不动）：manager 端以「段集合是否实质变化」决定写不写，
 *   归约端保持纯函数（同一输入同一输出），不为省一次拷贝引入条件返回。
 */
export function missionPipelineAdvance(
  pipeline: MissionPipeline,
  readPhase: MissionPhaseReader
): MissionPipelineAdvanceOutcome {
  const notes: string[] = [];
  const toActivate: string[] = [];
  let changed = false;
  const segments: MissionPipelineSegment[] = [];

  for (let index = 0; index < pipeline.segments.length; index += 1) {
    const segment = pipeline.segments[index];
    const ordinal = index + 1;
    const phase = readPhase(segment.missionId);

    // ① / ② 段收尾（done 覆盖一切旧状态）——收尾后继续级联下一段。
    // why 整段浅拷贝不重建：段带 repo（@since task_1798252230126_6），重建只给
    //   missionId+status 会把 world 段的仓抹掉 —— 推进一轮路由就失忆（钉 ⑦ 抓的回归）。
    if (isPipelineSegmentDone(phase)) {
      if (segment.status !== 'done') changed = true;
      segments.push({ ...segment, status: 'done' });
      continue;
    }

    // ③ 第一个未 done 的段：按相位分派（本段之后原样保留 —— 还没轮到，不改不评）。
    if (segment.status === 'pending') {
      if (isPipelineSegmentActivated(phase)) {
        notes.push(
          `第 ${ordinal} 段（${segment.missionId}）的编组任务已在确认后相位（${phase}），段直接对齐 active，不重复确认`
        );
        segments.push({ ...segment, status: 'active' });
        changed = true;
      } else if (phase === 'cancelled' || phase === undefined) {
        notes.push(
          phase === 'cancelled'
            ? `第 ${ordinal} 段（${segment.missionId}）的编组任务已被叫停（cancelled），管线停在此段`
            : `第 ${ordinal} 段（${segment.missionId}）的编组任务已不在名册（被挤出），管线停在此段`
        );
        // 原样保留：它还没被激活过，谈不上「卡在 active」。段集合实质未变（status 没动）
        //   ⇒ 不标 changed —— note 是派生事实不是存储事实，重复 advance 零写入（幂等铁律）。
        segments.push(segment);
      } else {
        // pending / draft：轮到它了 —— 激活。
        segments.push({ ...segment, status: 'active' });
        toActivate.push(segment.missionId);
        changed = true;
      }
      break;
    }

    // active 段（严格有序 ⇒ 至多一个；其余段在 break 后原样拷贝）。
    if (isPipelineSegmentActivated(phase)) {
      // 已激活、还在跑：保持 active 等收尾（幂等重入的无事可做）。
      segments.push(segment);
    } else if (phase === 'pending' || phase === 'draft') {
      // 上一轮激活被拒（WIP 满等）：段保持 active，任务回到待确认 —— 重试同一动作。
      // why 不回 pending：「轮到它了」是管线自己的事实，被拒是受理侧的暂时状态；
      //   保持 active 让「下一次 advance 重试同一段」语义单一（测试钉 ③ 钉的就是这个）。
      toActivate.push(segment.missionId);
      segments.push(segment);
    } else if (phase === 'cancelled' || phase === undefined) {
      notes.push(
        phase === 'cancelled'
          ? `第 ${ordinal} 段（${segment.missionId}）的编组任务已被叫停（cancelled），管线停在此段`
          : `第 ${ordinal} 段（${segment.missionId}）的编组任务已不在名册（被挤出），管线停在此段`
      );
      segments.push(segment);
      // 同上：段集合实质未变 ⇒ 不标 changed（重复 advance 零写入）。
    } else {
      segments.push(segment);
    }
    break;
  }

  // 断点之后的段原样保留（管线是可恢复的：断点收尾后下一轮从它们继续）。
  for (let index = segments.length; index < pipeline.segments.length; index += 1) {
    segments.push(pipeline.segments[index]);
  }

  // 全段 done 且没有新激活 ⇒ 管线整体收尾（幂等：重复 advance 到这里 stalled=true）。
  const allDone = segments.length > 0 && segments.every((segment) => segment.status === 'done');
  // stalled = 本轮无事可做（没有要激活的段、段集合也没有实质变化）——
  //   覆盖三种口径：全段收尾 / active 段等前段收尾（还在跑）/ 卡在 cancelled（处置权在人）。
  const stalled = toActivate.length === 0 && !changed;
  const next: MissionPipeline = changed
    ? { ...pipeline, segments }
    : pipeline;
  return {
    ok: true,
    // updatedAt 由 manager 盖（写回那一刻的时钟）—— 归约不碰时钟。
    pipeline: next,
    toActivate,
    notes,
    stalled,
  };
}

/** 管线的只读投影（MCP 回执形状 —— snake_case 面向客户端，在 tools/pipeline.ts 摊平）。 */
export interface MissionPipelineSummary {
  readonly id: string;
  readonly title?: string;
  readonly segments: readonly MissionPipelineSegment[];
  readonly createdAt: number;
  readonly updatedAt: number;
}

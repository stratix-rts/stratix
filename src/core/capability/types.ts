/**
 * 文件职责：能力登记表（调度代码化 A0）的类型契约 —— 能力档、任务族、模态、证据、一条记录、整张登记表。
 * 输入：无（纯类型文件 + 几个运行期词表常量，零依赖、零 IO）。
 * 输出：core/capability 其余模块与 app / gateway 共用的类型定义。
 * 禁止事项：
 *   1. 在本文件放运行期逻辑 —— 判档在 tier.ts、模态判定在 modality.ts、能不能领在 match.ts；
 *   2. 把能力档并成一个全局标量 —— 档位**按任务族分开记**（同一个模型写文档可能是「难」档，
 *      写代码只是「中等」档，DESIGN.md §4.1）；
 *   3. 把「声明具备」与「此刻可用」混成一个布尔 —— 可用 = 具备 ∧ 它依赖的通道此刻可用（§4.2）。
 *
 * 设计背景：research/designs-2026-12-09/sac/DESIGN.md §4。
 */

/**
 * 能力档：这个 worker 能完成多难的任务。
 * `unknown` = 没评测过，或模型 / 工具授权变了之后没重测 —— 只能领简单任务，且必须过评审。
 */
export type CompetenceTier = 'simple' | 'medium' | 'hard' | 'unknown';

/** 能力档词表（运行期可枚举：落盘校验与工具入参校验用）。 */
export const COMPETENCE_TIERS: readonly CompetenceTier[] = ['simple', 'medium', 'hard', 'unknown'];

/**
 * 任务族：能力档按它分开记（起始四类，可在词表里加 —— 加之前先动这里与落盘版本）。
 * 顺序同时是落盘与回执里 `competence` 的键序。
 */
export const TASK_FAMILIES = ['code', 'docs', 'ui', 'analysis'] as const;

export type TaskFamily = (typeof TASK_FAMILIES)[number];

/** 任务难度（三档；与能力档的前三个取值同名，但语义是「这条任务有多难」而不是「这个 worker 有多强」）。 */
export type TaskDifficulty = 'simple' | 'medium' | 'hard';

export const TASK_DIFFICULTIES: readonly TaskDifficulty[] = ['simple', 'medium', 'hard'];

/**
 * 模态能力（起始六项，可加）：看图 / 画图 / 出视频 / 出声 / 操作浏览器 / 操作桌面。
 * 顺序同时是落盘与回执里 `modalities` 的键序。
 */
export const MODALITIES = [
  'vision',
  'image_gen',
  'video_gen',
  'audio_gen',
  'browser',
  'computer_use',
] as const;

export type Modality = (typeof MODALITIES)[number];

/**
 * 一项模态的声明（三态：原生支持 / 经工具授权支持 / 不支持）。
 * - 原生：`native: true`；
 * - 经工具：`native: false` + `viaTool`（工具名）+ `granted: true` —— 只声明了工具但没授权 = 不具备；
 * - 不支持：不声明这一项。
 * `probe` 是探针证据（如看图：发一张左红右蓝的小图，答对才算）—— 声明要有证据。
 */
export interface ModalitySupport {
  readonly native: boolean;
  readonly viaTool?: string | null;
  readonly granted?: boolean;
  readonly probe?: string | null;
}

/** 先验评测里某一档基准任务的首过率（0..1）。 */
export interface PriorFirstPass {
  readonly simple: number;
  readonly medium: number;
  readonly hard: number;
}

/**
 * 先验评测：固定基准集上测出来的首过率与越界率（按任务族各一份）。
 * `bench` / `at` 只做留痕（哪套基准、什么时候测的），不参与判档。
 */
export interface PriorEvidence {
  readonly firstPass: PriorFirstPass;
  /** 越界率（0..1）。 */
  readonly outOfScope: number;
  readonly bench?: string;
  /** 评测时刻（epoch 毫秒）。 */
  readonly at?: number;
}

/** 一单真实任务的结果（后验档案的一条）。 */
export interface TaskOutcome {
  readonly difficulty: TaskDifficulty;
  /** 是否首过。 */
  readonly passed: boolean;
  /** 收尾时刻（epoch 毫秒）。 */
  readonly at: number;
}

/**
 * 后验档案：某个任务族最近若干单的结果（旧 → 新，追加在末尾）。
 * 存多少条由写入方（评测 / 收尾切片）裁；判档只看最近 N 单（`TierThresholds.windowSize`）。
 */
export interface TrackRecord {
  readonly outcomes: readonly TaskOutcome[];
}

/** 能力档的两个来源 + 新鲜度。工具只改声明的部分，证据由评测写入。 */
export interface CapabilityEvidence {
  /** 先验评测，按任务族。 */
  readonly prior?: Readonly<Partial<Record<TaskFamily, PriorEvidence>>>;
  /** 后验档案，按任务族。 */
  readonly record?: Readonly<Partial<Record<TaskFamily, TrackRecord>>>;
  /** 最近一次评测时刻（epoch 毫秒）。 */
  readonly evaluatedAt?: number;
  /** 模型 / 工具授权变了、或连续失败之后没重测 ⇒ true（需要重测）。 */
  readonly stale?: boolean;
}

/** 提示词模板：章程（边界、交付协议、报告格式）+ 剧本（每种任务标签一份：步骤、自检、常见坑）。 */
export interface CapabilityTemplates {
  readonly charter?: string;
  /** 键是任务标签（如 `kind:tests`），值是剧本正文。 */
  readonly playbooks?: Readonly<Record<string, string>>;
}

/**
 * 能力登记表的一条记录：一个「通道 + 模型」能做什么。
 * 角色引用某个模型就继承这份记录 —— 换模型不用重新画像（DESIGN.md §4）。
 */
export interface CapabilityRecord {
  /** `<通道>+<模型>`（如 `openclaw+newapi/qwen4-35b-a3b`），全局唯一；解析见 registry.ts。 */
  readonly key: string;
  readonly runtime: string;
  readonly model: string;
  /** 能力档，按任务族。 */
  readonly competence: Readonly<Record<TaskFamily, CompetenceTier>>;
  readonly evidence: CapabilityEvidence;
  /** 具备的模态及其声明（没声明的 = 不支持）。 */
  readonly modalities: Readonly<Partial<Record<Modality, ModalitySupport>>>;
  /** 擅长哪类活：取自受控词表的标签（`kind:*` / `lang:*` / `domain:*` / `skill:*`）。 */
  readonly labels: readonly string[];
  /** 这个 worker 所在的池。 */
  readonly pool?: string;
  /** 这个 worker 最多同时接几条任务。 */
  readonly concurrency?: number;
  readonly templates?: CapabilityTemplates;
}

/** 整张能力登记表（记录按 key 码位序；同一份表两次读到的顺序必须一致）。 */
export interface CapabilityRegistry {
  readonly records: readonly CapabilityRecord[];
}

/** 四个任务族都是 `unknown` 的能力档（没评测过的起点）。 */
export function unknownCompetence(): Record<TaskFamily, CompetenceTier> {
  return { code: 'unknown', docs: 'unknown', ui: 'unknown', analysis: 'unknown' };
}

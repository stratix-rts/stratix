/**
 * 文件职责：能力登记表的键与整条记录（调度代码化 A0）—— 键的解析 / 成形、体积上限、
 *   「未知 JSON → 一条合法记录」的落盘校验、登记表的查找与排序。纯函数、零 IO。
 * 输入：键字符串、落盘读回的未知 JSON、一组记录。
 * 输出：`{ runtime, model }`、归一后的记录、按 key 排好的记录清单。
 * 禁止事项：
 *   1. IO —— 落盘在 app 层（`src/app/services/persistence/capability-store.ts`），这里只认数据；
 *   2. 半条记录放行 —— 任一**认识的字段**形状不合法即整条判损坏返回 null（不半恢复：
 *      一条字段错位的记录会被泵当成真能力读，比没有这条记录更糟）；
 *   3. 把认识之外的**枚举键**（多出来的任务族 / 模态）判成损坏 —— 跳过即可：新版本多加一项模态，
 *      不该让旧版本把整张表读丢（与限流熔断快照「不认识的通道键跳过」同一口径）。
 *
 * 键的形式是 `<通道>+<模型>`（DESIGN.md §4.4：`key: openclaw + newapi/qwen4-35b-a3b`）。
 */

import { isLabel } from '../labels';
import { parseModalitySupport } from './modality';
import {
  COMPETENCE_TIERS,
  MODALITIES,
  TASK_DIFFICULTIES,
  TASK_FAMILIES,
  unknownCompetence,
  type CapabilityEvidence,
  type CapabilityRecord,
  type CapabilityRegistry,
  type CapabilityTemplates,
  type CompetenceTier,
  type Modality,
  type ModalitySupport,
  type PriorEvidence,
  type TaskFamily,
  type TaskOutcome,
  type TrackRecord,
} from './types';

// ── 体积上限（能力登记表是一个 JSON 文件、每次工具调用整份读回，体积必须有界）──

/** 登记表最多多少条记录（一个「通道 + 模型」一条）。 */
export const MAX_CAPABILITY_RECORDS = 64;
/** 一条记录最多带多少个标签。 */
export const MAX_LABELS_PER_RECORD = 64;
/** 一条记录最多带多少份剧本。 */
export const MAX_PLAYBOOKS_PER_RECORD = 16;
/** 章程正文的码点上限。 */
export const MAX_CHARTER_CODE_POINTS = 6000;
/** 单份剧本正文的码点上限。 */
export const MAX_PLAYBOOK_CODE_POINTS = 3000;
/** 池名的长度上限。 */
export const MAX_POOL_LENGTH = 64;
/** 并发位的上限。 */
export const MAX_CONCURRENCY = 64;
/** 每个任务族的后验档案最多存多少单（判档只看最近 N 单，存更多只是留痕）。 */
export const MAX_TRACK_OUTCOMES_PER_FAMILY = 256;
/** 键的长度上限。 */
export const CAPABILITY_KEY_MAX_LENGTH = 200;
/** 模型名的长度上限。 */
export const MAX_MODEL_LENGTH = 128;

/** 通道名的形状：小写字母 / 数字开头，后接小写字母、数字、`._:-`（与 agent 种类的写法同一口径）。 */
const RUNTIME_PATTERN = /^[a-z0-9][a-z0-9._:-]{0,63}$/;
/** 池名的形状：小写字母 / 数字开头，后接小写字母、数字、`._-`。 */
const POOL_PATTERN = /^[a-z0-9][a-z0-9._-]*$/;

function isPlainObject(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 一个合法的比率：有限且落在 [0, 1]。 */
function isRate(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1;
}

/** 一个合法的时刻：有限且不为负的 epoch 毫秒。 */
function isTimestamp(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

/** 码点数（长度上限一律按码点算）。 */
export function countCodePoints(text: string): number {
  return [...text].length;
}

/** 模板正文：非空白、不超码点上限的字符串（不 trim —— 提示词的缩进与换行是作者的事）。 */
function isTemplateText(value: unknown, maxCodePoints: number): value is string {
  return (
    typeof value === 'string' && value.trim().length > 0 && countCodePoints(value) <= maxCodePoints
  );
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** 键拆出来的两半。 */
export interface CapabilityKeyParts {
  readonly runtime: string;
  readonly model: string;
}

/**
 * 解析键：`<通道>+<模型>`，在第一个 `+` 处切（模型名里可以再有 `+`）。
 * 不合法返回 null：不是字符串 / 超长 / 没有 `+` / 通道名形状不对 / 模型名为空、超长或含空白。
 */
export function parseCapabilityKey(key: string): CapabilityKeyParts | null {
  if (typeof key !== 'string' || key.length === 0 || key.length > CAPABILITY_KEY_MAX_LENGTH) return null;
  const separator = key.indexOf('+');
  if (separator <= 0) return null;
  const runtime = key.slice(0, separator);
  const model = key.slice(separator + 1);
  if (!RUNTIME_PATTERN.test(runtime)) return null;
  if (model.length === 0 || model.length > MAX_MODEL_LENGTH || /\s/.test(model)) return null;
  return { runtime, model };
}

/** 由通道与模型拼出键；两半有一个形状不合法 ⇒ null（不拼出一个解析不回来的键）。 */
export function formatCapabilityKey(runtime: string, model: string): string | null {
  const key = `${runtime}+${model}`;
  return parseCapabilityKey(key) === null ? null : key;
}

/** 空登记表。 */
export function emptyCapabilityRegistry(): CapabilityRegistry {
  return { records: [] };
}

/** 按 key 码位序排（稳定输出；不用 localeCompare）。 */
export function sortCapabilityRecords(records: readonly CapabilityRecord[]): CapabilityRecord[] {
  return [...records].sort((a, b) => compareStrings(a.key, b.key));
}

/** 按 key 查一条记录；没有返回 undefined（不编造）。 */
export function findCapability(
  registry: CapabilityRegistry,
  key: string
): CapabilityRecord | undefined {
  return registry.records.find((record) => record.key === key);
}

function parsePriorEvidence(raw: unknown): PriorEvidence | null {
  if (!isPlainObject(raw) || !isPlainObject(raw.firstPass)) return null;
  const { simple, medium, hard } = raw.firstPass;
  if (!isRate(simple) || !isRate(medium) || !isRate(hard) || !isRate(raw.outOfScope)) return null;
  if (raw.bench !== undefined && (typeof raw.bench !== 'string' || raw.bench.length === 0)) return null;
  if (raw.at !== undefined && !isTimestamp(raw.at)) return null;
  return {
    firstPass: { simple, medium, hard },
    outOfScope: raw.outOfScope,
    ...(raw.bench !== undefined ? { bench: raw.bench } : {}),
    ...(raw.at !== undefined ? { at: raw.at } : {}),
  };
}

function parseTrackRecord(raw: unknown): TrackRecord | null {
  if (!isPlainObject(raw) || !Array.isArray(raw.outcomes)) return null;
  if (raw.outcomes.length > MAX_TRACK_OUTCOMES_PER_FAMILY) return null;
  const outcomes: TaskOutcome[] = [];
  for (const item of raw.outcomes) {
    if (!isPlainObject(item)) return null;
    if (!(TASK_DIFFICULTIES as readonly string[]).includes(item.difficulty as TaskOutcome['difficulty'])) {
      return null;
    }
    if (typeof item.passed !== 'boolean' || !isTimestamp(item.at)) return null;
    outcomes.push({
      difficulty: item.difficulty as TaskOutcome['difficulty'],
      passed: item.passed,
      at: item.at,
    });
  }
  // 旧 → 新（时刻相同的保持原序：Array.prototype.sort 是稳定排序）。
  outcomes.sort((a, b) => a.at - b.at);
  return { outcomes };
}

function parseEvidence(raw: unknown): CapabilityEvidence | null {
  if (!isPlainObject(raw)) return null;
  const evidence: {
    prior?: Readonly<Partial<Record<TaskFamily, PriorEvidence>>>;
    record?: Readonly<Partial<Record<TaskFamily, TrackRecord>>>;
    evaluatedAt?: number;
    stale?: boolean;
  } = {};

  if (raw.prior !== undefined) {
    if (!isPlainObject(raw.prior)) return null;
    const prior: Partial<Record<TaskFamily, PriorEvidence>> = {};
    for (const [family, value] of Object.entries(raw.prior)) {
      if (!(TASK_FAMILIES as readonly string[]).includes(family)) continue;
      const parsed = parsePriorEvidence(value);
      if (parsed === null) return null;
      prior[family as TaskFamily] = parsed;
    }
    evidence.prior = prior;
  }

  if (raw.record !== undefined) {
    if (!isPlainObject(raw.record)) return null;
    const record: Partial<Record<TaskFamily, TrackRecord>> = {};
    for (const [family, value] of Object.entries(raw.record)) {
      if (!(TASK_FAMILIES as readonly string[]).includes(family)) continue;
      const parsed = parseTrackRecord(value);
      if (parsed === null) return null;
      record[family as TaskFamily] = parsed;
    }
    evidence.record = record;
  }

  if (raw.evaluatedAt !== undefined) {
    if (!isTimestamp(raw.evaluatedAt)) return null;
    evidence.evaluatedAt = raw.evaluatedAt;
  }
  if (raw.stale !== undefined) {
    if (typeof raw.stale !== 'boolean') return null;
    evidence.stale = raw.stale;
  }
  return evidence;
}

function parseTemplates(raw: unknown): CapabilityTemplates | null {
  if (!isPlainObject(raw)) return null;
  const templates: { charter?: string; playbooks?: Readonly<Record<string, string>> } = {};
  if (raw.charter !== undefined) {
    if (!isTemplateText(raw.charter, MAX_CHARTER_CODE_POINTS)) return null;
    templates.charter = raw.charter;
  }
  if (raw.playbooks !== undefined) {
    if (!isPlainObject(raw.playbooks)) return null;
    const entries = Object.entries(raw.playbooks);
    if (entries.length > MAX_PLAYBOOKS_PER_RECORD) return null;
    const playbooks: Record<string, string> = {};
    for (const [label, text] of entries) {
      if (!isLabel(label) || !isTemplateText(text, MAX_PLAYBOOK_CODE_POINTS)) return null;
      playbooks[label] = text;
    }
    templates.playbooks = Object.fromEntries(
      Object.entries(playbooks).sort(([a], [b]) => compareStrings(a, b))
    );
  }
  return templates;
}

/**
 * 把未知 JSON 校验成一条能力记录（落盘读回用；纯函数）。
 *
 * 任一**认识的字段**形状不合法即返回 null（不半恢复）：
 *   不是对象 / `key` 缺失或不是 `<通道>+<模型>` / `runtime` `model` 与 `key` 对不上 /
 *   `competence` 不是对象或某个族的档不在词表里 / 证据里的比率、时刻、单数不合法 /
 *   模态声明形状不对 / `labels` 不是标签数组 / `pool` `concurrency` 越界 / 模板正文空白或超长 /
 *   标签、剧本、后验档案的条数超上限。
 * 认识之外的枚举键（多出来的任务族 / 模态）**跳过**；认识之外的多余字段不致命（版本号才是形状演进的闸）。
 * 缺席的任务族按 `unknown`（没评测过 —— 失败方向是「少派活」，不是「多派活」）。
 * 返回的是归一后的新对象：`competence` 四族齐全、`labels` 去重排序、模态按键序、档案按时间排好。
 */
export function parseCapabilityRecord(raw: unknown): CapabilityRecord | null {
  if (!isPlainObject(raw) || typeof raw.key !== 'string') return null;
  const parts = parseCapabilityKey(raw.key);
  if (parts === null) return null;
  if (raw.runtime !== parts.runtime || raw.model !== parts.model) return null;

  const competence = unknownCompetence();
  if (raw.competence !== undefined) {
    if (!isPlainObject(raw.competence)) return null;
    for (const [family, tier] of Object.entries(raw.competence)) {
      if (!(TASK_FAMILIES as readonly string[]).includes(family)) continue;
      if (!COMPETENCE_TIERS.includes(tier as CompetenceTier)) return null;
      competence[family as TaskFamily] = tier as CompetenceTier;
    }
  }

  let evidence: CapabilityEvidence = {};
  if (raw.evidence !== undefined) {
    const parsedEvidence = parseEvidence(raw.evidence);
    if (parsedEvidence === null) return null;
    evidence = parsedEvidence;
  }

  const modalities: Partial<Record<Modality, ModalitySupport>> = {};
  if (raw.modalities !== undefined) {
    if (!isPlainObject(raw.modalities)) return null;
    for (const [name, support] of Object.entries(raw.modalities)) {
      if (!(MODALITIES as readonly string[]).includes(name)) continue;
      const parsed = parseModalitySupport(support);
      if (parsed === null) return null;
      modalities[name as Modality] = parsed;
    }
  }

  const labels: string[] = [];
  if (raw.labels !== undefined) {
    if (!Array.isArray(raw.labels) || raw.labels.length > MAX_LABELS_PER_RECORD) return null;
    for (const label of raw.labels) {
      if (!isLabel(label)) return null;
      if (!labels.includes(label)) labels.push(label);
    }
    labels.sort(compareStrings);
  }

  let pool: string | undefined;
  if (raw.pool !== undefined) {
    if (typeof raw.pool !== 'string' || raw.pool.length > MAX_POOL_LENGTH || !POOL_PATTERN.test(raw.pool)) {
      return null;
    }
    pool = raw.pool;
  }

  let concurrency: number | undefined;
  if (raw.concurrency !== undefined) {
    if (
      typeof raw.concurrency !== 'number' ||
      !Number.isInteger(raw.concurrency) ||
      raw.concurrency < 1 ||
      raw.concurrency > MAX_CONCURRENCY
    ) {
      return null;
    }
    concurrency = raw.concurrency;
  }

  let templates: CapabilityTemplates | undefined;
  if (raw.templates !== undefined) {
    const parsed = parseTemplates(raw.templates);
    if (parsed === null) return null;
    templates = parsed;
  }

  return {
    key: raw.key,
    runtime: parts.runtime,
    model: parts.model,
    competence,
    evidence,
    modalities,
    labels,
    ...(pool !== undefined ? { pool } : {}),
    ...(concurrency !== undefined ? { concurrency } : {}),
    ...(templates !== undefined ? { templates } : {}),
  };
}

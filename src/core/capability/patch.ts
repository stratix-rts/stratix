/**
 * 文件职责：能力记录的**声明部分**怎么改（调度代码化 A0）—— 把一次 patch 合到登记表的一条记录上
 *   （记录不在就新建）。纯函数、零 IO。
 * 输入：登记表、键、patch（能力档 / 模态 / 标签 / 池 / 并发 / 模板）、「标签在不在词表里」的判据。
 * 输出：新登记表 + 改后的记录（不改入参），或一条可直接展示的拒绝。
 * 禁止事项：
 *   1. 改证据 —— 证据（先验评测 / 后验档案 / 评测时刻 / stale）只由评测写入，patch 里没有它的入口；
 *   2. 收词表外的标签 —— 画像上的标签必须取自受控词表（DESIGN.md §4.3），词表由调用方经
 *      `isKnownLabel` 给（本模块不读盘、不认识词表存储）；
 *   3. 信任入参的类型 —— patch 来自 MCP 调用方，类型只表达意图，运行期逐字段再判一次
 *      （schema 门是第一道，这里是第二道；两道都过才落盘）；
 *   4. 静默忽略不认识 / 没意义的 patch —— 空对象、不认识的键一律拒，不回一个「什么都没改」的成功。
 *
 * patch 的语义（一句话：**给了的字段才动，映射逐键合并，null 清除**）：
 *   `competence`   逐族合并；某个族给 null ⇒ 这个族回到 unknown（没评测过）。
 *   `modalities`   逐项合并；某一项给 null ⇒ 撤掉这项声明（= 不支持）。
 *   `labels`       整体替换（去重、码位序）。
 *   `pool` / `concurrency`  给 null ⇒ 清掉。`pool` 给了非 null 的值 ⇒ 它必须是调度策略里已有的池名
 *                      （判据 `isKnownPool`，对不上报 `unknown_pool`；池的唯一权威是策略，这里只是标注）。
 *   `templates.charter`     给 null ⇒ 清掉章程。
 *   `templates.playbooks`   逐标签合并；某个标签给 null ⇒ 删掉这份剧本。
 */

import { isLabel } from '../labels';

import { parseModalitySupport } from './modality';
import {
  CAPABILITY_KEY_MAX_LENGTH,
  MAX_CAPABILITY_RECORDS,
  MAX_CHARTER_CODE_POINTS,
  MAX_CONCURRENCY,
  MAX_LABELS_PER_RECORD,
  MAX_PLAYBOOK_CODE_POINTS,
  MAX_PLAYBOOKS_PER_RECORD,
  MAX_POOL_LENGTH,
  findCapability,
  parseCapabilityKey,
  sortCapabilityRecords,
} from './registry';
import { isTemplateText } from './text';
import {
  COMPETENCE_TIERS,
  MODALITIES,
  TASK_FAMILIES,
  unknownCompetence,
  type CapabilityRecord,
  type CapabilityRegistry,
  type CompetenceTier,
  type Modality,
  type ModalitySupport,
  type TaskFamily,
} from './types';

/** patch 能动的六个字段（也是回执 `changed` 的取值）。 */
export const CAPABILITY_PATCH_FIELDS = [
  'competence',
  'modalities',
  'labels',
  'pool',
  'concurrency',
  'templates',
] as const;

export type CapabilityPatchField = (typeof CAPABILITY_PATCH_FIELDS)[number];

/** 一次 patch 的意图。null 的含义见文件头；值在运行期逐字段再判一次（不信任类型）。 */
export interface CapabilityPatchInput {
  readonly competence?: Readonly<Partial<Record<TaskFamily, CompetenceTier | null>>>;
  readonly modalities?: Readonly<Partial<Record<Modality, ModalitySupport | null>>>;
  readonly labels?: readonly string[];
  readonly pool?: string | null;
  readonly concurrency?: number | null;
  readonly templates?: {
    readonly charter?: string | null;
    readonly playbooks?: Readonly<Record<string, string | null>>;
  };
}

export interface ApplyCapabilityPatchOptions {
  /** 这个标签在不在受控词表里（词表存储归调用方，本模块只认判据）。 */
  readonly isKnownLabel: (label: string) => boolean;
  /**
   * 这个池名在不在调度策略的 pools 里（策略归调用方，本模块只认判据；wave-a 评审收修 A2-4）。
   * 画像上的 `pool` 只是「这个 worker 属于哪个池」的标注，池的**唯一权威**是调度策略（core/dispatch-policy）
   * —— 对不上策略里的池名就是写错了，报 `unknown_pool`。
   * 没给 = 不查（只有不认识策略的纯逻辑调用方会这样）；生产入口（MCP 工具层）必须给。
   */
  readonly isKnownPool?: (pool: string) => boolean;
}

export type CapabilityPatchResult =
  | {
      readonly ok: true;
      readonly registry: CapabilityRegistry;
      /** 改后的那条记录（新建的就是它本身）。 */
      readonly record: CapabilityRecord;
      /** 这个键原先不在登记表里（新建），还是已有记录（修改）。 */
      readonly created: boolean;
      /** patch 里真正改变了取值的字段（值没变的不列 —— 回显「改了什么」而不是「传了什么」）。 */
      readonly changed: readonly CapabilityPatchField[];
    }
  | {
      readonly ok: false;
      readonly code: 'invalid_key' | 'invalid_patch' | 'registry_full';
      /** 面向人的一句话（可直接转述）。 */
      readonly message: string;
    }
  | {
      readonly ok: false;
      readonly code: 'unknown_label';
      readonly message: string;
      /** 不在词表里的标签（保持 patch 里的顺序，已去重）。 */
      readonly unknown: readonly string[];
    }
  | {
      readonly ok: false;
      readonly code: 'unknown_pool';
      readonly message: string;
      /** 在调度策略里对不上的那个池名。 */
      readonly pool: string;
    };

/** 校验通过、形状归一后的 patch（`touched` = patch 里出现的顶层字段）。构建时可写，出口只读。 */
interface NormalizedPatch {
  competence?: Partial<Record<TaskFamily, CompetenceTier | null>>;
  modalities?: Partial<Record<Modality, ModalitySupport | null>>;
  labels?: readonly string[];
  pool?: string | null;
  concurrency?: number | null;
  charter?: string | null;
  playbooks?: Readonly<Record<string, string | null>>;
  readonly touched: readonly CapabilityPatchField[];
}

type Normalized =
  | { readonly ok: true; readonly patch: NormalizedPatch }
  | { readonly ok: false; readonly message: string };

const POOL_PATTERN = /^[a-z0-9][a-z0-9._-]*$/;

function isPlainObject(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function invalid(message: string): Normalized {
  return { ok: false, message };
}

/** 形状校验（不看词表）：逐字段判类型与边界，归一成可直接合并的形状。 */
function normalizePatch(input: unknown): Normalized {
  if (!isPlainObject(input)) return invalid('patch 必须是对象');
  const patch: Readonly<Record<string, unknown>> = input;

  const touched = CAPABILITY_PATCH_FIELDS.filter((field) => patch[field] !== undefined);
  if (touched.length === 0) {
    return invalid(`patch 是空的：至少带一个字段（${CAPABILITY_PATCH_FIELDS.join(' / ')}）`);
  }
  const unknownKeys = Object.keys(patch).filter(
    (key) => !(CAPABILITY_PATCH_FIELDS as readonly string[]).includes(key)
  );
  if (unknownKeys.length > 0) {
    return invalid(
      `patch 里有不认识的字段：${unknownKeys.join(' / ')}（只接受 ${CAPABILITY_PATCH_FIELDS.join(' / ')}）`
    );
  }

  const normalized: NormalizedPatch = { touched };

  if (patch.competence !== undefined) {
    if (!isPlainObject(patch.competence)) return invalid('patch.competence 必须是对象');
    const competence: Partial<Record<TaskFamily, CompetenceTier | null>> = {};
    for (const [family, tier] of Object.entries(patch.competence)) {
      if (!(TASK_FAMILIES as readonly string[]).includes(family)) {
        return invalid(
          `patch.competence 里有不认识的任务族「${family}」（只能是 ${TASK_FAMILIES.join(' / ')}）`
        );
      }
      if (tier !== null && !COMPETENCE_TIERS.includes(tier as CompetenceTier)) {
        return invalid(`patch.competence.${family} 只能是：${COMPETENCE_TIERS.join(' / ')} 或 null`);
      }
      competence[family as TaskFamily] = tier as CompetenceTier | null;
    }
    if (Object.keys(competence).length === 0) return invalid('patch.competence 不能是空对象');
    normalized.competence = competence;
  }

  if (patch.modalities !== undefined) {
    if (!isPlainObject(patch.modalities)) return invalid('patch.modalities 必须是对象');
    const modalities: Partial<Record<Modality, ModalitySupport | null>> = {};
    for (const [name, support] of Object.entries(patch.modalities)) {
      if (!(MODALITIES as readonly string[]).includes(name)) {
        return invalid(`patch.modalities 里有不认识的模态「${name}」（只能是 ${MODALITIES.join(' / ')}）`);
      }
      if (support === null) {
        modalities[name as Modality] = null;
        continue;
      }
      const parsed = parseModalitySupport(support);
      if (parsed === null) {
        return invalid(
          `patch.modalities.${name} 形状不对：必须是 { native: 布尔值, viaTool?: 工具名, granted?: 布尔值, probe?: 证据 }`
        );
      }
      modalities[name as Modality] = parsed;
    }
    if (Object.keys(modalities).length === 0) return invalid('patch.modalities 不能是空对象');
    normalized.modalities = modalities;
  }

  if (patch.labels !== undefined) {
    if (!Array.isArray(patch.labels)) return invalid('patch.labels 必须是字符串数组');
    if (patch.labels.length > MAX_LABELS_PER_RECORD) {
      return invalid(`patch.labels 最多 ${MAX_LABELS_PER_RECORD} 个（本次 ${patch.labels.length} 个）`);
    }
    const labels: string[] = [];
    for (const label of patch.labels as readonly unknown[]) {
      if (!isLabel(label as string)) {
        return invalid(
          `patch.labels 里的「${String(label)}」不是合法标签：形式必须是 <命名空间>:<名字>，` +
            '命名空间只能是 kind / lang / domain / skill，名字只能是小写字母、数字、连字符'
        );
      }
      if (!labels.includes(label as string)) labels.push(label as string);
    }
    normalized.labels = labels.sort(compareStrings);
  }

  if (patch.pool !== undefined) {
    const pool = patch.pool;
    if (
      pool !== null &&
      (typeof pool !== 'string' || pool.length === 0 || pool.length > MAX_POOL_LENGTH || !POOL_PATTERN.test(pool))
    ) {
      return invalid(
        `patch.pool 必须是池名（小写字母、数字、._-，以字母或数字开头，最长 ${MAX_POOL_LENGTH} 位）或 null`
      );
    }
    normalized.pool = pool as string | null;
  }

  if (patch.concurrency !== undefined) {
    const concurrency = patch.concurrency;
    if (
      concurrency !== null &&
      (typeof concurrency !== 'number' || !Number.isInteger(concurrency) || concurrency < 1 || concurrency > MAX_CONCURRENCY)
    ) {
      return invalid(`patch.concurrency 必须是 1..${MAX_CONCURRENCY} 的整数或 null`);
    }
    normalized.concurrency = concurrency as number | null;
  }

  if (patch.templates !== undefined) {
    if (!isPlainObject(patch.templates)) return invalid('patch.templates 必须是对象');
    const templateKeys = Object.keys(patch.templates);
    if (templateKeys.some((key) => key !== 'charter' && key !== 'playbooks')) {
      return invalid('patch.templates 里只接受 charter / playbooks');
    }
    if (templateKeys.length === 0) return invalid('patch.templates 不能是空对象');
    const charter = patch.templates.charter;
    if (charter !== undefined) {
      if (charter !== null && !isTemplateText(charter, MAX_CHARTER_CODE_POINTS)) {
        return invalid(`patch.templates.charter 必须是非空正文（不超过 ${MAX_CHARTER_CODE_POINTS} 码点）或 null`);
      }
      normalized.charter = charter as string | null;
    }
    const rawPlaybooks = patch.templates.playbooks;
    if (rawPlaybooks !== undefined) {
      if (!isPlainObject(rawPlaybooks)) return invalid('patch.templates.playbooks 必须是对象（标签 → 剧本正文）');
      const playbooks: Record<string, string | null> = {};
      for (const [label, text] of Object.entries(rawPlaybooks)) {
        if (!isLabel(label)) {
          return invalid(
            `patch.templates.playbooks 的键「${label}」不是合法标签（剧本按任务标签一份，键形如 kind:tests）`
          );
        }
        if (text !== null && !isTemplateText(text, MAX_PLAYBOOK_CODE_POINTS)) {
          return invalid(
            `patch.templates.playbooks 的「${label}」必须是非空正文（不超过 ${MAX_PLAYBOOK_CODE_POINTS} 码点）或 null`
          );
        }
        playbooks[label] = text as string | null;
      }
      if (Object.keys(playbooks).length === 0) return invalid('patch.templates.playbooks 不能是空对象');
      normalized.playbooks = playbooks;
    }
  }

  return { ok: true, patch: normalized };
}

function byFamilyOrder(competence: Partial<Record<TaskFamily, CompetenceTier>>): Record<TaskFamily, CompetenceTier> {
  const ordered = unknownCompetence();
  for (const family of TASK_FAMILIES) {
    if (competence[family] !== undefined) ordered[family] = competence[family] as CompetenceTier;
  }
  return ordered;
}

function byModalityOrder(
  modalities: Partial<Record<Modality, ModalitySupport>>
): Partial<Record<Modality, ModalitySupport>> {
  const ordered: Partial<Record<Modality, ModalitySupport>> = {};
  for (const modality of MODALITIES) {
    if (modalities[modality] !== undefined) ordered[modality] = modalities[modality] as ModalitySupport;
  }
  return ordered;
}

function sortedPlaybooks(playbooks: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(playbooks).sort(([a], [b]) => compareStrings(a, b)));
}

/** 合并过程中的可写形状（出口的记录类型是只读的，构建时用这个）。 */
type MutableTemplates = { charter?: string; playbooks?: Record<string, string> };

/** 把归一后的 patch 合到一条记录上（不改入参）。 */
function mergeRecord(before: CapabilityRecord, patch: NormalizedPatch): CapabilityRecord {
  let competence: Record<TaskFamily, CompetenceTier> = { ...before.competence };
  if (patch.competence !== undefined) {
    for (const [family, tier] of Object.entries(patch.competence)) {
      competence[family as TaskFamily] = tier ?? 'unknown';
    }
    competence = byFamilyOrder(competence);
  }

  let modalities: Partial<Record<Modality, ModalitySupport>> = { ...before.modalities };
  if (patch.modalities !== undefined) {
    for (const [name, support] of Object.entries(patch.modalities)) {
      if (support === null) delete modalities[name as Modality];
      else modalities[name as Modality] = support;
    }
    modalities = byModalityOrder(modalities);
  }

  const templates: MutableTemplates = { ...(before.templates ?? {}) };
  if (patch.charter === null) delete templates.charter;
  else if (patch.charter !== undefined) templates.charter = patch.charter;
  if (patch.playbooks !== undefined) {
    const playbooks: Record<string, string> = { ...(templates.playbooks ?? {}) };
    for (const [label, text] of Object.entries(patch.playbooks)) {
      if (text === null) delete playbooks[label];
      else playbooks[label] = text;
    }
    if (Object.keys(playbooks).length === 0) delete templates.playbooks;
    else templates.playbooks = sortedPlaybooks(playbooks);
  }

  const pool = patch.pool === undefined ? before.pool : patch.pool;
  const concurrency =
    patch.concurrency === undefined ? before.concurrency : patch.concurrency;

  return {
    key: before.key,
    runtime: before.runtime,
    model: before.model,
    competence,
    evidence: before.evidence,
    modalities,
    labels: patch.labels !== undefined ? [...patch.labels] : [...before.labels],
    ...(pool !== undefined && pool !== null ? { pool } : {}),
    ...(concurrency !== undefined && concurrency !== null ? { concurrency } : {}),
    ...(Object.keys(templates).length > 0 ? { templates } : {}),
  };
}

/** 两个字段取值是否相同（键序已归一，按序列化结果比）。 */
function sameValue(a: unknown, b: unknown): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

/**
 * 把一次 patch 合到登记表：键在 ⇒ 改那条记录；键不在 ⇒ 新建一条（能力档全是 unknown）。
 * 任何一步被拒都返回 `ok: false`，入参的登记表一个字不动（调用方不落盘即可）。
 */
export function applyCapabilityPatch(
  registry: CapabilityRegistry,
  key: string,
  patch: CapabilityPatchInput,
  options: ApplyCapabilityPatchOptions
): CapabilityPatchResult {
  const parts = parseCapabilityKey(key);
  if (parts === null) {
    return {
      ok: false,
      code: 'invalid_key',
      message:
        `key「${key}」不合法：形式必须是 <通道>+<模型>（如 openclaw+newapi/qwen4-35b-a3b）—— ` +
        `通道是小写字母、数字、._:-（以字母或数字开头），模型非空且不含空白，整个 key 不超过 ${CAPABILITY_KEY_MAX_LENGTH} 位`,
    };
  }

  const normalized = normalizePatch(patch);
  if (!normalized.ok) return { ok: false, code: 'invalid_patch', message: normalized.message };

  if (normalized.patch.labels !== undefined) {
    const unknown = normalized.patch.labels.filter((label) => !options.isKnownLabel(label));
    if (unknown.length > 0) {
      return {
        ok: false,
        code: 'unknown_label',
        message: `标签不在受控词表里：${unknown.join('、')}`,
        unknown,
      };
    }
  }

  // 池名必须命中调度策略（给了判据才查；null = 清掉，不用查）。
  if (normalized.patch.pool !== undefined && normalized.patch.pool !== null && options.isKnownPool) {
    const pool = normalized.patch.pool;
    if (!options.isKnownPool(pool)) {
      return {
        ok: false,
        code: 'unknown_pool',
        message: `池「${pool}」不在调度策略里：画像的 pool 必须是策略里已定义的池名`,
        pool,
      };
    }
  }

  const existing = findCapability(registry, key);
  const created = existing === undefined;
  if (created && registry.records.length >= MAX_CAPABILITY_RECORDS) {
    return {
      ok: false,
      code: 'registry_full',
      message: `能力登记表已有 ${registry.records.length} 条记录，到了上限（${MAX_CAPABILITY_RECORDS}）`,
    };
  }

  const blank: CapabilityRecord = {
    key,
    runtime: parts.runtime,
    model: parts.model,
    competence: unknownCompetence(),
    evidence: {},
    modalities: {},
    labels: [],
  };
  const before = existing ?? blank;
  const record = mergeRecord(before, normalized.patch);

  const playbookCount = Object.keys(record.templates?.playbooks ?? {}).length;
  if (playbookCount > MAX_PLAYBOOKS_PER_RECORD) {
    return {
      ok: false,
      code: 'invalid_patch',
      message: `合并后这条记录会有 ${playbookCount} 份剧本，超过上限 ${MAX_PLAYBOOKS_PER_RECORD}（先删掉不用的剧本再加）`,
    };
  }

  const changed = CAPABILITY_PATCH_FIELDS.filter((field) =>
    !sameValue(before[field], record[field])
  );

  const records = created
    ? sortCapabilityRecords([...registry.records, record])
    : registry.records.map((item) => (item.key === key ? record : item));

  return { ok: true, registry: { records }, record, created, changed };
}

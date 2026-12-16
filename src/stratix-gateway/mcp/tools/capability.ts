/**
 * 文件职责：能力登记表的 MCP 工具面（调度代码化 A0）—— `stratix_capability_get`（读）与
 *   `stratix_worker_profile_set`（改画像的声明部分）。
 * 输入：工具入参（key / patch）+ McpHost 的 capabilityStore 端口（set 还要 labelStore：标签必须 在词表内）。
 * 输出：画像摘要 / 全文信封，或一次修改的受理回执。
 * 禁止事项：
 *   1. 在这里判档 / 合并 patch —— 那是 core/capability 的纯函数，本文件只做「读盘 → 算 → 落盘」
 *      与线上格式（snake_case）↔ 领域格式（camelCase）的翻译；
 *   2. 在这里写落盘逻辑 —— 一律走 host.capabilityStore（落盘在 app/services/persistence/capability-store.ts）；
 *   3. 改证据 —— 证据只由评测写入，patch 里没有它的入口（core 侧同样不认）；
 *   4. 把端口未接说成「登记表是空的」—— 没接存储如实报 internal_error，不回一个空列表冒充读到了。
 *
 * 鉴权（@since task_1797399499333_14 改）：**stratix_worker_profile_set 补上活跃 driver 守门**
 * —— 与 stratix_dispatch_policy_get / _set 同一把尺：身份取「driver 入参 → 端点缺省」，
 * 非活跃身份 driver_not_active（不可重试），画像一个字都不改。
 *   why 之前没有：文件头原先自认「不做 per-tool 的 driver 守门」（只认端口在不在）——
 *   但「谁能改 worker 画像」与「谁能改调度策略」是同一类问题（两份都是整个部署共用的登记表），
 *   策略面已守（P3，task_1797397222440_6），画像面没守 ⇒ 守门口径两套。
 *   之前观察到的真实卡点（unknown_pool：策略 pools 为空 ⇒ 任何池名都对不上）是**策略面被拒的
 *   下游后果**，不是画像面自己的守门 —— 两件事要分开看，别把下游现象当成本面的理由。
 *   **stratix_capability_get 仍不设 driver 守门**（只读面；与 stratix_driver_status 同一口径）。
 *
 * unknown_pool 的 hint 自解释（@since task_1797401552356_26）：错误码 / message / details / retryable
 *   逐字不变，只按 pools 配置形态把 hint 说全 —— pools 未配置（缺省策略里一个池都没有，多为
 *   dispatch-policy.json 还没落盘）⇒ hint 指向「先在 dispatch-policy.json 配 pools 再设画像」；
 *   有 pools 但键不命中 ⇒ hint 列出码位序的现有键名（超过 300 码点截断，尾部指向
 *   stratix_dispatch_policy_get 看全量）。hint 是文案层，信封形状与守卫行为零变化。
 */

import type { CapabilityStore } from '../../../app/services/persistence/capability-store';
import type { LabelStore } from '../../../app/services/persistence/label-store';
import {
  CAPABILITY_KEY_MAX_LENGTH,
  COMPETENCE_TIERS,
  MAX_CHARTER_CODE_POINTS,
  MAX_CONCURRENCY,
  MAX_LABELS_PER_RECORD,
  MAX_PLAYBOOK_CODE_POINTS,
  MAX_PLAYBOOKS_PER_RECORD,
  MAX_POOL_LENGTH,
  MAX_PROBE_LENGTH,
  MAX_VIA_TOOL_LENGTH,
  MODALITIES,
  applyCapabilityPatch,
  findCapability,
  supportedModalities,
  type CapabilityEvidence,
  type CapabilityPatchInput,
  type CapabilityPatchResult,
  type CapabilityRecord,
  type CapabilityRegistry,
  type CapabilityTemplates,
  type CompetenceTier,
  type ModalitySupport,
  type TaskFamily,
} from '../../../core/capability';
import { hasLabel } from '../../../core/labels';
import { countCodePoints, optionalObject, optionalString, requireString } from '../args';
import { McpToolError, toToolResult } from '../envelope';
import type { JsonSchemaProperty, McpHost, ToolSpec } from '../types';

// 活跃 driver 判定（@since task_1797399499333_14）：判法只此一份（pull.ts 导出）。
import { CALLER_DRIVER_ARG_PROPERTY, resolveCallerDriver } from './driver-identity';
import { authorizeDriver, SCOPE_TOKEN_ARG_PROPERTY } from './pull';
// 调用方身份取法（@since task_1797399499333_14）：「driver 入参 → 端点缺省」共用同一份实现
//   （tools/driver-identity.ts；stratix_dispatch_policy_* 两件也用它 —— 判法只此一份）。

const TIER_DESCRIPTION = `能力档：${COMPETENCE_TIERS.join(' / ')}；unknown = 没评测过（只能领简单任务且必须过评审）；null = 这个族回到 unknown。`;

/** 线上格式 ↔ 领域格式的三处差异：via_tool / first_pass / out_of_scope / evaluated_at（其余键同名）。 */
const MODALITY_SUPPORT_SCHEMA: JsonSchemaProperty = {
  type: ['object', 'null'],
  properties: {
    native: { type: 'boolean', description: '是否原生支持。' },
    via_tool: {
      type: ['string', 'null'],
      maxLength: MAX_VIA_TOOL_LENGTH,
      description: '经哪个工具支持（工具名）；原生支持时省略或给 null。',
    },
    granted: { type: 'boolean', description: '这个工具当前是否已授权；经工具支持必须为 true 才算具备。' },
    probe: {
      type: ['string', 'null'],
      maxLength: MAX_PROBE_LENGTH,
      description: '探针证据（如「probe-48 @ 2026-12-09 通过」）；声明要有证据。',
    },
  },
  required: ['native'],
  additionalProperties: false,
};

const MODALITY_SUPPORT_DESCRIPTION =
  '模态声明：native 原生支持；或 { native: false, via_tool: 工具名, granted: true } 经工具授权支持；null = 撤掉这项声明。';

function capabilityStore(host: McpHost): CapabilityStore {
  if (!host.capabilityStore) {
    throw new McpToolError('internal_error', '本进程没有能力登记表存储（未接 dataDir 的宿主）', {
      hint: '改走与 service 同进程的 HTTP /mcp 端点；这不是「登记表是空的」',
    });
  }
  return host.capabilityStore;
}

function labelStore(host: McpHost): LabelStore {
  if (!host.labelStore) {
    throw new McpToolError('internal_error', '本进程没有标签词表存储（未接 dataDir 的宿主）', {
      hint: '改走与 service 同进程的 HTTP /mcp 端点；这不是「词表是空的」',
    });
  }
  return host.labelStore;
}

function isPlainObject(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** hint 里现有池名清单的长度上限（码点）：超了就截断，尾部指向 stratix_dispatch_policy_get 看全量。 */
const POOL_KEYS_HINT_MAX_CODE_POINTS = 300;
const POOL_KEYS_HINT_OMITTED = '……（还有更多，用 stratix_dispatch_policy_get 看全量）';

/**
 * 调度策略 pools 的现有键名（unknown_pool hint 自解释用，@since task_1797401552356_26）。
 * 没挂调度策略端口（stdio 等宿主）⇒ 无从核对，如实报 internal_error（这不是「策略里没有这个池」）。
 */
function poolKeysOf(host: McpHost): readonly string[] {
  if (!host.dispatchPolicy) {
    throw new McpToolError('internal_error', '本进程没有调度策略，无法核对 patch.pool 是不是策略里已有的池', {
      hint: '改走与 service 同进程的 HTTP /mcp 端点；这不是「策略里没有这个池」—— 本次修改没有落盘',
    });
  }
  return Object.keys(host.dispatchPolicy.get().policy.pools);
}

/**
 * 「这个池名在不在调度策略里」的判据（wave-a 评审收修 A2-4）：池的唯一权威是策略里的 pools 键名，
 * 画像上的 pool 只是标注 —— 必须命中其中一个键；策略里一个池都没定义 ⇒ 任何池名都对不上。
 * 键名清单的取法只此一份（poolKeysOf），画像核对与 unknown_pool 的 hint 共用。
 */
function poolPredicate(host: McpHost): (pool: string) => boolean {
  const poolNames = new Set(poolKeysOf(host));
  return (pool: string): boolean => poolNames.has(pool);
}

/**
 * 现有池名清单（码位序，一行一个）：超过 POOL_KEYS_HINT_MAX_CODE_POINTS 码点就截断，
 * 尾部补一句指向 stratix_dispatch_policy_get；至少放得下第一个名字。
 */
function poolKeysHintList(poolKeys: readonly string[]): string {
  const sorted = [...poolKeys].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const lines: string[] = [];
  let total = 0;
  for (let index = 0; index < sorted.length; index += 1) {
    const line = `- ${sorted[index]}`;
    const next = total + countCodePoints(line);
    if (index > 0 && next > POOL_KEYS_HINT_MAX_CODE_POINTS) {
      return `${lines.join('\n')}\n${POOL_KEYS_HINT_OMITTED}`;
    }
    lines.push(line);
    total = next;
  }
  return lines.join('\n');
}

function requireObject(args: Readonly<Record<string, unknown>>, key: string): Readonly<Record<string, unknown>> {
  const value = optionalObject(args, key);
  if (value === undefined) {
    throw new McpToolError('invalid_arguments', `参数 ${key} 缺失`, { hint: `补齐必填参数 ${key} 后重试` });
  }
  return value;
}

// ── 领域格式 → 线上格式（snake_case；缺席的可选项回 null，不出 undefined）──

function modalityToWire(support: ModalitySupport) {
  return {
    native: support.native,
    via_tool: support.viaTool ?? null,
    granted: support.granted ?? null,
    probe: support.probe ?? null,
  };
}

function evidenceToWire(evidence: CapabilityEvidence) {
  const prior: Record<string, unknown> = {};
  for (const [family, value] of Object.entries(evidence.prior ?? {})) {
    prior[family] = {
      first_pass: value.firstPass,
      out_of_scope: value.outOfScope,
      bench: value.bench ?? null,
      at: value.at ?? null,
    };
  }
  const record: Record<string, unknown> = {};
  for (const [family, value] of Object.entries(evidence.record ?? {})) {
    record[family] = {
      outcomes: value.outcomes.map((outcome) => ({
        difficulty: outcome.difficulty,
        passed: outcome.passed,
        at: outcome.at,
      })),
    };
  }
  return {
    evaluated_at: evidence.evaluatedAt ?? null,
    stale: evidence.stale ?? false,
    prior,
    record,
  };
}

function templatesToWire(templates: CapabilityTemplates | undefined) {
  if (templates === undefined) return null;
  return {
    charter: templates.charter ?? null,
    playbooks: { ...(templates.playbooks ?? {}) },
  };
}

function competenceToWire(competence: Readonly<Record<TaskFamily, CompetenceTier>>) {
  return { code: competence.code, docs: competence.docs, ui: competence.ui, analysis: competence.analysis };
}

/** 一条记录的全文（带 key 读时回）。 */
function recordToWire(record: CapabilityRecord) {
  const modalities: Record<string, unknown> = {};
  for (const modality of MODALITIES) {
    const support = record.modalities[modality];
    if (support !== undefined) modalities[modality] = modalityToWire(support);
  }
  return {
    key: record.key,
    runtime: record.runtime,
    model: record.model,
    competence: competenceToWire(record.competence),
    evidence: evidenceToWire(record.evidence),
    modalities,
    modalities_supported: supportedModalities(record),
    labels: [...record.labels],
    pool: record.pool ?? null,
    concurrency: record.concurrency ?? null,
    templates: templatesToWire(record.templates),
  };
}

/** 一条记录的摘要（列全部时回：不带章程 / 剧本 / 证据明细）。 */
function recordSummary(record: CapabilityRecord) {
  return {
    key: record.key,
    runtime: record.runtime,
    model: record.model,
    competence: competenceToWire(record.competence),
    modalities_supported: supportedModalities(record),
    labels: [...record.labels],
    pool: record.pool ?? null,
    concurrency: record.concurrency ?? null,
    evidence: {
      evaluated_at: record.evidence.evaluatedAt ?? null,
      stale: record.evidence.stale ?? false,
    },
    templates: {
      charter: record.templates?.charter !== undefined,
      playbook_count: Object.keys(record.templates?.playbooks ?? {}).length,
    },
  };
}

// ── 线上格式 → 领域格式 ──

function modalityFromWire(raw: unknown): unknown {
  if (!isPlainObject(raw)) return raw;
  const { via_tool, ...rest } = raw;
  return via_tool === undefined ? rest : { ...rest, viaTool: via_tool };
}

/** 线上格式 → 领域格式（只翻译键名；值不在这里判，core 侧逐字段再判一次）。 */
function patchFromWire(raw: Readonly<Record<string, unknown>>): CapabilityPatchInput {
  const patch: {
    competence?: CapabilityPatchInput['competence'];
    modalities?: CapabilityPatchInput['modalities'];
    labels?: readonly string[];
    pool?: string | null;
    concurrency?: number | null;
    templates?: CapabilityPatchInput['templates'];
  } = {};
  if (raw.competence !== undefined) {
    patch.competence = raw.competence as CapabilityPatchInput['competence'];
  }
  if (raw.modalities !== undefined) {
    // 不是对象的值原样透传：让 core 侧以「必须是对象」拒掉，不在这里悄悄吞成「没给」。
    patch.modalities = isPlainObject(raw.modalities)
      ? (Object.fromEntries(
          Object.entries(raw.modalities).map(([name, support]) => [name, modalityFromWire(support)])
        ) as CapabilityPatchInput['modalities'])
      : (raw.modalities as CapabilityPatchInput['modalities']);
  }
  if (raw.labels !== undefined) patch.labels = raw.labels as readonly string[];
  if (raw.pool !== undefined) patch.pool = raw.pool as string | null;
  if (raw.concurrency !== undefined) patch.concurrency = raw.concurrency as number | null;
  if (raw.templates !== undefined) {
    if (!isPlainObject(raw.templates)) {
      patch.templates = raw.templates as CapabilityPatchInput['templates'];
    } else {
      patch.templates = {
        ...(raw.templates.charter !== undefined
          ? { charter: raw.templates.charter as string | null }
          : {}),
        ...(raw.templates.playbooks !== undefined
          ? { playbooks: raw.templates.playbooks as Record<string, string | null> }
          : {}),
      };
    }
  }
  return patch;
}

/**
 * core 的拒绝 → MCP 错误码（`unknown_label` / `unknown_pool` 同名直传并列出是哪个；其余落 invalid_arguments）。
 * poolKeys 是**惰性**取的（只有真落到 unknown_pool 分支才问策略）：其余拒绝码不能被端口缺失的
 * internal_error 抢掉 —— 拒绝原因不能换码。
 */
function patchError(
  result: Extract<CapabilityPatchResult, { ok: false }>,
  poolKeys: () => readonly string[]
): McpToolError {
  if (result.code === 'unknown_label') {
    return new McpToolError('unknown_label', result.message, {
      details: { unknown: [...result.unknown] },
    });
  }
  if (result.code === 'unknown_pool') {
    // hint 自解释（@since task_1797401552356_26）：码 / message / details / retryable 逐字不变，
    //   只按 pools 配置形态把「下一步该干什么」说全 —— 没配 pools 指路 dispatch-policy.json，
    //   有 pools 但键不中列出现有键名。
    const keys = poolKeys();
    return new McpToolError('unknown_pool', result.message, {
      details: { pool: result.pool },
      hint: keys.length === 0
        ? '调度策略 pools 未配置（dispatch-policy.json 还没落盘，或落了盘但没有任何池；用 stratix_dispatch_policy_get 可确认 source 与空 pools）：先在 dispatch-policy.json 配 pools（或经 stratix_dispatch_policy_set 落盘一份带 pools 的策略）再设画像，配好后重发同一个 patch'
        : `调度策略 pools 里没有这个池名：对照下面的现有池名改 patch.pool，或先用 stratix_dispatch_policy_set 定义新池；全量清单用 stratix_dispatch_policy_get 看。现有的池名（码位序，超 ${POOL_KEYS_HINT_MAX_CODE_POINTS} 码点截断）：\n${poolKeysHintList(keys)}`,
    });
  }
  if (result.code === 'registry_full') {
    return new McpToolError('invalid_arguments', result.message, {
      hint: '登记表没有删除工具：确认真的用满了，手动整理 dataDir 下的 capability-registry.json',
    });
  }
  return new McpToolError('invalid_arguments', result.message, {
    // core 按领域格式说话（viaTool）；线上的键名是 via_tool —— 一并给出调用方看得见的写法，
    // 免得它照着话里的 viaTool 再发一次、被 schema 门当成未知字段拒掉。
    hint: result.message.includes('viaTool')
      ? '模态声明在线上写 { native, via_tool, granted, probe }（工具名的键是 via_tool，不是 viaTool）；对照 tools/list 广播的 patch 结构改参数后重试'
      : '对照 tools/list 广播的 key 与 patch 结构改参数后重试',
  });
}

function saveRegistry(store: CapabilityStore, registry: CapabilityRegistry): void {
  try {
    store.save(registry);
  } catch (error) {
    throw new McpToolError('internal_error', error instanceof Error ? error.message : String(error), {
      hint: '查 service 进程日志确认 dataDir 是否可写；本次修改没有落盘，画像还是改动前的样子',
    });
  }
}

export const capabilityGetTool: ToolSpec = {
  name: 'stratix_capability_get',
  domain: 'capability',
  verb: 'get',
  order: 29.4,
  description: [
    '读能力登记表：不带 key 列出全部 worker 画像的摘要；带 key 读一条的全文（模态声明、证据、提示词模板）。',
    '何时用：派活前看哪个 worker 擅长什么（能力档、模态、标签、池、并发）；拿到 capability_not_found 后确认 key 的写法；改画像前先读回现状。',
    '何时不用：改画像用 stratix_worker_profile_set；查有哪些标签可用用 stratix_label_define（action=list）。',
    '边界：只读。记录按 key 码位序稳定排序；key 的形式是 <通道>+<模型>（如 openclaw+newapi/qwen4-35b-a3b）。列表只回摘要，章程与剧本正文要带 key 才读。',
    '能力档按任务族分开记（code / docs / ui / analysis），unknown 表示没评测过（只能领简单任务且必须过评审）。',
    '错误：invalid_arguments / capability_not_found（登记表里没有这个 key）/ internal_error（本进程没有能力登记表存储）。',
  ].join('\n'),
  inputSchema: {
    type: 'object',
    properties: {
      key: {
        type: 'string',
        minLength: 1,
        maxLength: CAPABILITY_KEY_MAX_LENGTH,
        description: '能力记录的键：<通道>+<模型>；缺省列出全部记录的摘要。',
      },
      // scope_token 入参载体（SAC FIX5 · R3-03 半边）：带作用域令牌的 worker 读能力表不再撞 schema 门。
      scope_token: SCOPE_TOKEN_ARG_PROPERTY,
    },
    additionalProperties: false,
  },
  errors: ['invalid_arguments', 'capability_not_found', 'internal_error'],
  readOnly: true,
  handler: (args, host) => {
    const store = capabilityStore(host);
    const key = optionalString(args, 'key');
    const registry = store.load();
    if (key === undefined) {
      const records = registry.records.map(recordSummary);
      return toToolResult({
        ok: true,
        data: {
          records,
          returned: records.length,
          total: records.length,
          truncated: false,
          file: 'capability-registry.json',
        },
      });
    }
    const record = findCapability(registry, key);
    if (record === undefined) {
      throw new McpToolError('capability_not_found', `能力登记表里没有「${key}」这条记录`, {
        details: { key },
      });
    }
    return toToolResult({ ok: true, data: { record: recordToWire(record) } });
  },
};

const COMPETENCE_SCHEMA: JsonSchemaProperty = {
  type: 'object',
  properties: {
    code: { type: ['string', 'null'], enum: [...COMPETENCE_TIERS, null], description: `${TIER_DESCRIPTION}（code 族）` },
    docs: { type: ['string', 'null'], enum: [...COMPETENCE_TIERS, null], description: `${TIER_DESCRIPTION}（docs 族）` },
    ui: { type: ['string', 'null'], enum: [...COMPETENCE_TIERS, null], description: `${TIER_DESCRIPTION}（ui 族）` },
    analysis: { type: ['string', 'null'], enum: [...COMPETENCE_TIERS, null], description: `${TIER_DESCRIPTION}（analysis 族）` },
  },
  additionalProperties: false,
};

const MODALITIES_SCHEMA: JsonSchemaProperty = {
  type: 'object',
  properties: Object.fromEntries(
    MODALITIES.map((modality) => [modality, { ...MODALITY_SUPPORT_SCHEMA, description: MODALITY_SUPPORT_DESCRIPTION }])
  ),
  additionalProperties: false,
};

export const workerProfileSetTool: ToolSpec = {
  name: 'stratix_worker_profile_set',
  domain: 'worker',
  verb: 'set',
  order: 29.5,
  description: [
    '改一个 worker 画像的声明部分：能力档、模态、标签、池、并发、提示词模板。key 在登记表里就改，不在就新建（新建的记录四个任务族都是 unknown）。',
    '何时用：新通道 / 新模型接进来时登记它能做什么；评测评出结果后把某个任务族的档位写上；授予或撤掉一项模态（如看图）；调整它所在的池与并发；挂上章程与剧本。',
    '何时不用：只看画像用 stratix_capability_get；加标签用 stratix_label_define（这里的 labels 必须已在词表里）。证据（先验评测 / 后验档案）不在这里改，它只由评测写入。',
    `边界：key 的形式是 <通道>+<模型>。patch 里给了的字段才动：competence / modalities 逐键合并，某个键给 null 即清除（族回到 unknown、模态撤掉声明）；`,
    'labels 整体替换；pool / concurrency / templates.charter 给 null 即清掉；templates.playbooks 逐标签合并，给 null 删那一份。空 patch 被拒。',
    `labels 最多 ${MAX_LABELS_PER_RECORD} 个且必须在词表内；章程不超过 ${MAX_CHARTER_CODE_POINTS} 码点，单份剧本不超过 ${MAX_PLAYBOOK_CODE_POINTS} 码点，一条记录最多 ${MAX_PLAYBOOKS_PER_RECORD} 份剧本。`,
    'pool 必须是调度策略里已定义的池名（池的唯一权威是 stratix_dispatch_policy_get 看到的 pools；画像上的 pool 只是「这个 worker 属于哪个池」的标注）；池名以小写字母开头，其后小写字母 / 数字 / -，最长 40 位。',
    '回执的 changed 列出真正改变了取值的字段（值没变的不列）；重复发同一个 patch 不会产生第二条记录。',
    '鉴权：与 stratix_dispatch_policy_set 同一把尺 —— 行使身份必须是本项目的活跃 driver，否则 driver_not_active（不可重试；身份取「driver 入参 → 端点的缺省 driver」，都没给按公共端点 external:mcp 算）。画像是整个部署共用的登记表，「谁能改它」与「谁能改调度策略」是同一类问题。',
    '错误：driver_not_active（当前端点不是本项目的活跃 driver，不可重试）/ invalid_arguments（key 或 patch 形状不对、越界、空 patch、登记表已满）/ unknown_label（labels 里有不在词表里的标签，details.unknown 列出是哪些）/ unknown_pool（pool 不在调度策略里，details.pool 是那个池名；不可重试；pools 未配置 ⇒ hint 指路「先在 dispatch-policy.json 配 pools 再设画像」，有 pools 但键不命中 ⇒ hint 列出现有池名）/ internal_error（本进程没有存储或调度策略，或写文件失败）。',
  ].join('\n'),
  inputSchema: {
    type: 'object',
    properties: {
      key: {
        type: 'string',
        minLength: 1,
        maxLength: CAPABILITY_KEY_MAX_LENGTH,
        description: '能力记录的键：<通道>+<模型>（如 openclaw+newapi/qwen4-35b-a3b）；不在登记表里就新建。',
      },
      patch: {
        type: 'object',
        properties: {
          competence: { ...COMPETENCE_SCHEMA, description: '按任务族写能力档；没给的族不动。' },
          modalities: { ...MODALITIES_SCHEMA, description: '模态声明，逐项合并；某一项给 null 即撤掉这项声明。' },
          labels: {
            type: 'array',
            items: { type: 'string', minLength: 1, maxLength: 100, description: '一个词表内的标签：<命名空间>:<名字>。' },
            maxItems: MAX_LABELS_PER_RECORD,
            description: '这个 worker 擅长哪类活（整体替换）；必须都在词表内。',
          },
          pool: {
            type: ['string', 'null'],
            minLength: 1,
            maxLength: MAX_POOL_LENGTH,
            description: '所在的池：必须是调度策略里已定义的池名（小写字母开头，其后小写字母 / 数字 / -，最长 40 位；对不上 ⇒ unknown_pool）；null = 清掉。',
          },
          concurrency: {
            type: ['integer', 'null'],
            minimum: 1,
            maximum: MAX_CONCURRENCY,
            description: `最多同时接几条任务（1..${MAX_CONCURRENCY}）；null = 清掉。`,
          },
          templates: {
            type: 'object',
            properties: {
              charter: {
                type: ['string', 'null'],
                maxLength: MAX_CHARTER_CODE_POINTS,
                description: `章程正文（边界、交付协议、报告格式；不超过 ${MAX_CHARTER_CODE_POINTS} 码点）；null = 清掉。`,
              },
              playbooks: {
                type: 'object',
                additionalProperties: true,
                description: '剧本：{ "<任务标签>": 正文 }，逐标签合并；某个标签给 null 即删掉这份剧本。',
              },
            },
            additionalProperties: false,
          },
        },
        additionalProperties: false,
      },
      // driver 入参（@since task_1797399499333_14）：身份取「driver 入参 → 端点缺省」——
      //   端点缺省身份是**端点属性**，不是调用方属性（公共端点 external:mcp 被外部 agent 复用时，
      //   它不是项目的活跃 driver ⇒ 真实调用方被挡死）。
      driver: CALLER_DRIVER_ARG_PROPERTY,
    },
    required: ['key', 'patch'],
    additionalProperties: false,
  },
  errors: ['invalid_arguments', 'driver_not_active', 'unknown_label', 'unknown_pool', 'internal_error'],
  readOnly: false,
  handler: (args, host) => {
    // 先鉴权、后干活（@since task_1797399499333_14，与 stratix_dispatch_policy_set 同一把尺）：
    //   零副作用的先拒 —— 身份取「driver 入参 → 端点缺省」，形状不合规当场 invalid_arguments
    //   （不静默回落成端点身份），非活跃身份 driver_not_active（不可重试，画像一个字都不改）。
    const driver = resolveCallerDriver(args, host);
    authorizeDriver(host, driver);

    const store = capabilityStore(host);
    const labels = labelStore(host);
    const key = requireString(args, 'key');
    const patch = patchFromWire(requireObject(args, 'patch'));

    // 读-算-写之间没有 await：单进程里这一段是原子的。任何一步被拒都不落盘 ⇒ 文件一个字不改。
    const vocabulary = labels.load();
    const result = applyCapabilityPatch(store.load(), key, patch, {
      isKnownLabel: (label) => hasLabel(vocabulary, label),
      // pool 给了非 null 的值才核对策略（null = 清掉，不用核对）。判据**用到才造**：形状不对的池名在 core 的
      // 形状校验那一步就按 invalid_arguments 拒了，轮不到问策略（没挂调度策略端口的宿主也先报形状错）。
      ...(patch.pool !== undefined && patch.pool !== null
        ? { isKnownPool: (pool: string): boolean => poolPredicate(host)(pool) }
        : {}),
    });
    if (!result.ok) throw patchError(result, () => poolKeysOf(host));
    saveRegistry(store, result.registry);

    return toToolResult({
      ok: true,
      data: {
        key,
        created: result.created,
        changed: [...result.changed],
        record: recordSummary(result.record),
        poll: { tool: 'stratix_capability_get', args: { key } },
      },
    });
  },
};

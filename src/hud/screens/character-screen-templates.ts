/**
 * 角色屏各区域的纯 HTML 模板与卡片排序对位。
 *
 * 函数只读取显式入参，不访问元素私有状态、DOM 或适配器；命令与异步数据仍由组件层负责。
 */
import {
  appearancePartVariant,
  type CharacterAppearance,
  type CharacterView,
  type WorldState,
} from '../../core/types';
import { EMPTY_STATE_TAG } from '../components/empty-state/empty-state';
import { GROWTH_CHART_TAG } from '../components/growth-chart/growth-chart';
import { escapeHtml, STRAT_BUTTON_TAG } from '../widgets/strat-button';

import type {
  AgentCapabilityClaim,
  AgentCapabilityEvidenceStatus,
  AgentManifestView,
} from './agent-manifest-port';
import type { AppearancePreviewPort } from './appearance-preview-port';
import { lockedCategoryBadge } from './appearance-unlock-catalog';
import {
  MAX_CHARACTER_LINKS,
  personaSectionSummary,
  type CharacterCardModel,
  type CharacterLinkModel,
  type CharacterScreenModel,
} from './character-catalog';
import {
  buildGrowthTimeline,
  buildHeatmap,
  formatRelative,
  GROWTH_RANK_MODES,
  rankCharacters,
  successRate,
  type GrowthExpEvent,
  type GrowthOverviewRow,
  type GrowthRankMode,
  type GrowthTaskInput,
} from './growth-catalog';
import { presetsForKind } from './persona-presets';

export type CharacterEditorTab = 'profile' | 'persona' | 'appearance' | 'growth' | 'capabilities';

/** tab 定义（渲染序即声明序：档案 / 人设 / 形象 / 成长 / 能力）。 */
export const CHARACTER_EDITOR_TABS: readonly {
  readonly id: CharacterEditorTab;
  readonly label: string;
}[] = [
  { id: 'profile', label: '档案' },
  { id: 'persona', label: '人设' },
  { id: 'appearance', label: '形象' },
  { id: 'growth', label: '成长' },
  // 「能力」tab（@since task_217_03_02）：Adapter Manifest 的人读能力表。
  { id: 'capabilities', label: '能力' },
];

export interface CharacterGrowthDetail {
  readonly events: readonly GrowthExpEvent[];
  readonly tasks: readonly GrowthTaskInput[];
}

/** 编辑中心外框；各 tab 的具体 body 由组件按当前状态选择。 */
export function renderCharacterEditorCenter(
  focus: CharacterView,
  editorTab: CharacterEditorTab,
  personaDirty: boolean,
  body: string,
): string {
  const tabs = CHARACTER_EDITOR_TABS.map(({ id, label }) => {
    const active = id === editorTab;
    return `<button type="button" class="editor-tab" data-role="editor-tab" data-tab="${id}" data-active="${active}" data-dirty="${id === 'persona' && personaDirty ? 'true' : 'false'}" aria-selected="${active}">${label}</button>`;
  }).join('');
  return `
        <div class="group" data-group="character-editor">
          <div class="group-name">角色编辑 · ${escapeHtml(focus.name)}</div>
          <div class="editor-tabs" role="tablist">${tabs}</div>
          ${body}
        </div>
      `;
}

/** 档案 tab：改名。 */
export function renderCharacterProfileTab(draft: string, error: string | null): string {
  return `
        <div class="editor-tab-body" data-tab-body="profile">
          <label class="name-field">
            <span class="appearance-field-name">名字</span>
            <input type="text" class="name-input" data-role="name-input" value="${escapeHtml(draft)}">
          </label>
          <div class="appearance-actions">
            <${STRAT_BUTTON_TAG} label="改名" variant="primary" data-action="rename-character"></${STRAT_BUTTON_TAG}>
          </div>
          <div class="appearance-error" data-role="name-error" ${error ? '' : 'hidden'}>${escapeHtml(error ?? '')}</div>
          <div class="summary">改名立即生效：档案与战场单位同步刷新。上下文注入开关在战场角色卡（agent 面板）上，本处不重复。</div>
        </div>
      `;
}

export interface CharacterPersonaTemplateInput {
  readonly focus: CharacterView;
  readonly draft: string;
  readonly warn: string | null;
  readonly savedHint: string | null;
}

/** 人设 tab：分节概览 + 全文编辑 + 预设 + 保存/放弃。 */
export function renderCharacterPersonaTab(input: CharacterPersonaTemplateInput): string {
  const { focus, draft, warn, savedHint } = input;
  const sections = personaSectionSummary(focus.persona);
  const sectionStrip =
    sections.length > 0
      ? `<div class="persona-sections" data-role="persona-sections">分节：${sections.map(escapeHtml).join(' · ')}</div>`
      : '<div class="persona-sections muted" data-role="persona-sections">自由文本（无分节结构）</div>';
  const presets = presetsForKind(focus.agentKind ?? '');
  const chips = presets
    .map(
      (entry) =>
        `<button type="button" class="preset-chip${entry.recommended ? ' recommended' : ''}" data-action="apply-persona-preset" data-preset-id="${escapeHtml(entry.preset.id)}">${escapeHtml(entry.preset.name)}${entry.recommended ? '（推荐）' : ''}</button>`
    )
    .join('');
  const warnHtml = warn
    ? `<div class="appearance-error" data-role="persona-warn">${escapeHtml(warn)}</div>`
    : '';
  const hint = savedHint
    ? `<div class="saved-hint" data-role="persona-saved-hint">${escapeHtml(savedHint)}</div>`
    : '';
  return `
        <div class="editor-tab-body" data-tab-body="persona">
          ${sectionStrip}
          <textarea class="persona-textarea" data-role="persona-textarea" rows="14" spellcheck="false">${escapeHtml(draft)}</textarea>
          <div class="preset-row"><span class="preset-label">重套预设：</span>${chips}</div>
          ${warnHtml}${hint}
          <div class="appearance-actions">
            <${STRAT_BUTTON_TAG} label="保存人设" variant="primary" data-action="save-persona"></${STRAT_BUTTON_TAG}>
            <${STRAT_BUTTON_TAG} label="放弃修改" variant="default" data-action="discard-persona"></${STRAT_BUTTON_TAG}>
          </div>
          <div class="summary">保存后下次对话生效（进行中的对话仍用旧人设）。</div>
        </div>
      `;
}

export interface CharacterGrowthTemplateInput {
  readonly characterId: string;
  readonly nowMs: number;
  readonly detail: CharacterGrowthDetail | null;
  readonly row: GrowthOverviewRow | null;
}

/** 成长 tab 的曲线、任务分布、热力与履历四个区块。 */
export function renderCharacterGrowthTab(input: CharacterGrowthTemplateInput): string {
  const { nowMs, detail, row } = input;
  const events = detail?.events ?? [];
  const tasks = detail?.tasks ?? [];
  const counts = row?.taskCounts ?? null;
  const taskTotal = counts
    ? counts.queued + counts.running + counts.awaiting + counts.completed + counts.failed + counts.cancelled
    : 0;

  const curveSection =
    events.length === 0
      ? `<${EMPTY_STATE_TAG} data-role="growth-curve-empty">还没有成长记录：完成任务或对话拿到经验后，这里会长出曲线</${EMPTY_STATE_TAG}>`
      : `<${GROWTH_CHART_TAG} data-role="growth-chart"></${GROWTH_CHART_TAG}>`;

  const distSection =
    !counts || taskTotal === 0
      ? `<${EMPTY_STATE_TAG} data-role="growth-tasks-empty">还没有任务记录，派一个试试</${EMPTY_STATE_TAG}>`
      : `<div class="task-dist" data-role="growth-task-dist">${([
          ['queued', '排队', counts.queued],
          ['running', '执行', counts.running],
          ['awaiting', '待批', counts.awaiting],
          ['completed', '完成', counts.completed],
          ['failed', '失败', counts.failed],
          ['cancelled', '取消', counts.cancelled],
        ] as const)
          .filter(([, , n]) => n > 0)
          .map(([key, label, n]) => `<span class="task-seg" data-seg="${key}">${label} ${n}</span>`)
          .join('')}</div>`;

  const heat = buildHeatmap(events, nowMs);
  const heatMax = Math.max(0, ...heat.map((cell) => cell.count));
  const heatSection =
    heatMax === 0
      ? `<${EMPTY_STATE_TAG} data-role="growth-heat-empty">近 7 天暂无活动：派任务或聊一轮就会点亮</${EMPTY_STATE_TAG}>`
      : `<div class="heat-row" data-role="growth-heat">${heat
          .map((cell) => {
            const level = Math.max(1, Math.ceil((cell.count / heatMax) * 4));
            return `<span class="heat-cell" data-count="${cell.count}" data-heat="${level}" title="${cell.count} 次活动"></span>`;
          })
          .join('')}</div>`;

  const timeline = buildGrowthTimeline(row?.createdAt ?? null, events, tasks);
  const timelineSection =
    timeline.length === 0
      ? `<${EMPTY_STATE_TAG} data-role="growth-timeline-empty">暂无履历：完成第一个任务，这里会记下每一步</${EMPTY_STATE_TAG}>`
      : `<div class="growth-timeline" data-role="growth-timeline">${timeline
          .map(
            (entry) =>
              `<div class="tl-entry" data-kind="${entry.kind}"><span class="tl-when">${escapeHtml(formatRelative(entry.atMs, nowMs))}</span><span class="tl-what" title="${escapeHtml(entry.label)}">${escapeHtml(entry.label)}</span></div>`
          )
          .join('')}</div>`;

  return `
        <div class="editor-tab-body" data-tab-body="growth">
          <div class="growth-section">
            <div class="growth-section-name">经验曲线（近 30 天 · 升级标记）</div>
            ${curveSection}
          </div>
          <div class="growth-section">
            <div class="growth-section-name">任务状态分布</div>
            ${distSection}
          </div>
          <div class="growth-section">
            <div class="growth-section-name">近 7 天活动</div>
            ${heatSection}
          </div>
          <div class="growth-section">
            <div class="growth-section-name">履历时间线</div>
            ${timelineSection}
          </div>
        </div>
      `;
}

/* ============================================================================
 * 能力 tab（@since task_217_03_02）：Adapter Manifest → 人读能力表
 * ========================================================================== */

/** 证据状态 → 中文标签（五值词表；unknown 显式说「未记录」，不许留白或编值）。 */
export const CAPABILITY_EVIDENCE_LABELS: Readonly<Record<AgentCapabilityEvidenceStatus, string>> = {
  verified: '实测',
  documented: '仅文档',
  unknown: '未记录',
  unsupported: '不支持',
  blocked: '已阻塞',
};

/** 证据状态 → 中文标签（词表外的值按「未记录」兜底 —— 展示层不许崩）。 */
export function capabilityEvidenceLabel(status: AgentCapabilityEvidenceStatus): string {
  return CAPABILITY_EVIDENCE_LABELS[status] ?? CAPABILITY_EVIDENCE_LABELS.unknown;
}

/** 可指挥性结论短语（按证据状态说话，不按模型名说话）。 */
function drivabilityVerdict(status: AgentCapabilityEvidenceStatus): string {
  switch (status) {
    case 'verified': return '可指挥（实测）';
    case 'documented': return '可指挥（仅文档）';
    case 'unsupported': return '不可指挥';
    case 'blocked': return '受阻（已知阻塞）';
    case 'unknown':
    default: return '未记录';
  }
}

/** 最终结构化输出结论短语。 */
function structuredOutputVerdict(status: AgentCapabilityEvidenceStatus): string {
  switch (status) {
    case 'verified': return '实测有终局结构化输出';
    case 'documented': return '仅文档描述';
    case 'unsupported': return '明确没有';
    case 'blocked': return '已知阻塞';
    case 'unknown':
    default: return '未记录';
  }
}

/** 视觉结论短语。 */
function visionVerdict(status: AgentCapabilityEvidenceStatus): string {
  switch (status) {
    case 'verified': return '支持视觉输入（实测）';
    case 'documented': return '仅文档提及';
    case 'unsupported': return '不支持视觉输入';
    case 'blocked': return '已知阻塞';
    case 'unknown':
    default: return '未记录';
  }
}

/** 设计评审资格裁决结果。 */
export interface DesignReviewEligibility {
  /** 能不能承担视觉 / 设计评审（**只**由 vision 的证据状态决定）。 */
  readonly eligible: boolean;
  /** 人读结论。 */
  readonly label: string;
  /** 为什么（资格成立 / 不成立都要说理由）。 */
  readonly reason: string;
}

/**
 * 设计评审资格的**纯函数**裁决（@since task_217_03_02）。
 *
 * 依据**只有一条**：`capabilities.vision.status === 'verified'`。
 *   - verified → 可承担视觉评审；
 *   - documented / unknown / unsupported / blocked → 一律「不可承担视觉评审」+ 具体原因。
 *
 * why 不看模型名：模型名不是证据（某个弱模型恰好叫得上名字也不构成视觉能力），
 *   按名字开白名单等于把「模型排行榜」偷偷塞进能力表 —— 一旦模型换名或加名就漂。
 *   也不看 drivability：**可指挥 ≠ 有视觉**（能跑 headless 与能看图是两件事）。
 */
export function designReviewEligibility(vision: AgentCapabilityClaim): DesignReviewEligibility {
  switch (vision.status) {
    case 'verified':
      return { eligible: true, label: '可承担视觉评审', reason: '视觉能力有实测证据（verified）' };
    case 'documented':
      return { eligible: false, label: '不可承担视觉评审', reason: '视觉能力只有文档声明（documented），没有实测证据' };
    case 'unsupported':
      return { eligible: false, label: '不可承担视觉评审', reason: '视觉能力明确不支持（unsupported）' };
    case 'blocked':
      return { eligible: false, label: '不可承担视觉评审', reason: '视觉能力已知阻塞（blocked）' };
    case 'unknown':
    default:
      return { eligible: false, label: '不可承担视觉评审', reason: '视觉能力未记录（unknown），没有实测证据' };
  }
}

/** 能力表一行的形状。 */
interface CapabilityRow {
  /** 行标识（测试与样式钩子）。 */
  readonly key: string;
  /** 能力项名。 */
  readonly label: string;
  /** 结论短语（人读）。 */
  readonly content: string;
  /** 该行的证据状态。 */
  readonly status: AgentCapabilityEvidenceStatus;
  /** 详情行（口径说明 / 证据引用；收进可展开详情，不撑破表格）。 */
  readonly details: readonly string[];
}

/** 渲染一行能力（详情收进 <details>，长文本换行不撑破）。 */
function renderCapabilityRow(row: CapabilityRow): string {
  const details = row.details.length === 0
    ? '<span class="cap-none">无</span>'
    : row.details.map((line) => `<div class="cap-detail-line">${escapeHtml(line)}</div>`).join('');
  return `
            <tr data-cap-row="${escapeHtml(row.key)}">
              <td class="cap-label">${escapeHtml(row.label)}</td>
              <td class="cap-value">${escapeHtml(row.content)}</td>
              <td class="cap-status" data-status="${escapeHtml(row.status)}">${escapeHtml(capabilityEvidenceLabel(row.status))}</td>
              <td class="cap-detail-cell">
                <details class="cap-details" data-role="cap-details" data-cap="${escapeHtml(row.key)}">
                  <summary>说明</summary>
                  <div class="cap-detail-body">${details}</div>
                </details>
              </td>
            </tr>
          `;
}

/** 证据引用列表（收进详情里的单行一条）。 */
function evidenceLines(claim: AgentCapabilityClaim): string[] {
  return (claim.evidence ?? []).map((ref) => `证据：${ref}`);
}

/** 能力表的输入（组件层给数据，模板层只渲染）。 */
export interface CharacterCapabilitiesTemplateInput {
  /** 当前选中角色的 agent 种类（null = 该角色没绑 agent 类型）。 */
  readonly agentKind: string | null;
  /** 按 agentKind 命中的 Manifest（null = 没命中）。 */
  readonly manifest: AgentManifestView | null;
  /** 端口是否接上（false = 能力区降级成「能力信息未接上」）。 */
  readonly portAvailable: boolean;
  /** 读取中（还没拿到快照）。 */
  readonly loading: boolean;
  /** 真实读取失败原因（null = 没失败）。 */
  readonly error: string | null;
  /**
   * 当前角色的模型绑定（@since task_254_01，角色档案的 `model`）：string = 绑定的模型标识；
   * null = 未绑定（用该 CLI 的默认模型）。
   * ⚠️ 可选是为了不破既有调用点的编译（契约增补的惯例）；`undefined` = 调用方**没接这根线**，
   * 此时如实显示「模型：未接入」—— **不冒充「默认」**（冒充会让绑了模型的角色看上去像没绑）。
   * 它是档案里的事实，与能力端口 / Manifest 无关（端口没接、读取失败时照样显示）。
   */
  readonly model?: string | null;
}

/**
 * 角色级模型绑定的只读一行（@since task_254_01）：绑定了 ⇒「模型：<model>」；没绑定 ⇒「模型：默认」。
 * why 是只读文本而不是编辑入口：本单只做「能力屏能读」；改绑定走 MCP 的 stratix_character_edit。
 * 复用既有的 `.summary` 只读样式（不改布局 / 样式）；模型标识是外部输入，必须转义。
 */
function renderCharacterModelLine(model: string | null | undefined): string {
  const text = model === undefined ? '未接入' : (model ?? '默认');
  return `<div class="summary" data-role="capabilities-model">模型：${escapeHtml(text)}</div>`;
}

/**
 * 能力 tab 整块：人读能力表（Harness / 版本 / 可指挥性 / 最终结构化输出 / 视觉 / 设计评审资格）。
 *
 * 诚实口径（UI-LENSES 第 8 条「诚实镜头」）：
 *   - 端口缺席 → 「能力信息未接上」（不是「无能力」）；
 *   - 读取失败 → 真实错误 + 重试入口（不是空表）；
 *   - 证据状态逐项显式（unknown = 「未记录」）；
 *   - 角色没绑 agent 类型 → 说「没绑」，不说「没能力」。
 */
export function renderCharacterCapabilitiesTab(input: CharacterCapabilitiesTemplateInput): string {
  const { agentKind, manifest, portAvailable, loading, error, model } = input;

  // 模型绑定是档案事实，不依赖能力端口：放在 tab body 顶部、**每个状态都恰好显示一次**
  // （不新增第二处显示）。
  const wrap = (body: string): string => `
        <div class="editor-tab-body" data-tab-body="capabilities">
          ${renderCharacterModelLine(model)}
          ${body}
        </div>
      `;

  if (!portAvailable) {
    return wrap('<div class="empty" data-role="capabilities-unavailable">能力信息未接上：能力表需要 agent 能力服务</div>');
  }
  if (error !== null) {
    return wrap(`
          <div class="appearance-error" data-role="capabilities-error">读取失败：${escapeHtml(error)}</div>
          <div class="appearance-actions">
            <${STRAT_BUTTON_TAG} label="重试" variant="primary" data-action="retry-capabilities"></${STRAT_BUTTON_TAG}>
          </div>
        `);
  }
  // 角色没绑 agent 类型：这一条与读取无关，先说清楚（别让用户对着「读取中」等一个空答案）。
  if (agentKind === null || agentKind.length === 0) {
    return wrap('<div class="empty" data-role="capabilities-no-kind">该角色未绑定 agent 类型，没有能力记录</div>');
  }
  if (loading) {
    return wrap('<div class="empty" data-role="capabilities-loading">能力读取中…</div>');
  }
  if (manifest === null) {
    return wrap(
      `<div class="empty" data-role="capabilities-missing">没有 ${escapeHtml(agentKind)} 的能力记录：该 agent 类型不在内置能力清单内</div>`
    );
  }

  const caps = manifest.capabilities;
  const eligibility = designReviewEligibility(caps.vision);
  const rows: readonly CapabilityRow[] = [
    {
      key: 'harness',
      label: 'Harness',
      content: `${manifest.binary}（stdout: ${manifest.outputMode}）`,
      status: manifest.launchPath.status,
      details: [
        `启动路径：${manifest.launchPath.value ?? '未记录'}`,
        `安装来源：${manifest.installSource.value ?? '未记录'}（${capabilityEvidenceLabel(manifest.installSource.status)}）`,
        `认证方式：${manifest.auth.value ?? '未记录'}（${capabilityEvidenceLabel(manifest.auth.status)}）`,
        ...(manifest.launchPath.note ? [`口径：${manifest.launchPath.note}`] : []),
      ],
    },
    {
      key: 'version',
      label: '版本',
      content: manifest.version.value ?? '未记录',
      status: manifest.version.status,
      details: [
        ...(manifest.version.note ? [`口径：${manifest.version.note}`] : []),
        ...evidenceLines(manifest.version),
      ],
    },
    {
      key: 'drivability',
      label: '可指挥性',
      content: drivabilityVerdict(caps.drivability.status),
      status: caps.drivability.status,
      details: [
        ...(caps.drivability.note ? [`口径：${caps.drivability.note}`] : []),
        ...evidenceLines(caps.drivability),
      ],
    },
    {
      key: 'final-output',
      label: '最终结构化输出',
      content: structuredOutputVerdict(caps.finalStructuredOutput.status),
      status: caps.finalStructuredOutput.status,
      details: [
        ...(caps.finalStructuredOutput.note ? [`口径：${caps.finalStructuredOutput.note}`] : []),
        ...evidenceLines(caps.finalStructuredOutput),
      ],
    },
    {
      key: 'vision',
      label: '视觉',
      content: visionVerdict(caps.vision.status),
      status: caps.vision.status,
      details: [
        ...(caps.vision.note ? [`口径：${caps.vision.note}`] : []),
        ...evidenceLines(caps.vision),
      ],
    },
    {
      key: 'design-review',
      label: '设计评审资格',
      content: eligibility.label,
      status: caps.vision.status,
      details: [
        `依据：${eligibility.reason}`,
        ...(caps.vision.note ? [`口径：${caps.vision.note}`] : []),
        ...evidenceLines(caps.vision),
      ],
    },
  ];

  const diagnostics = manifest.probeDiagnostics.length === 0
    ? ''
    : `
          <details class="cap-details" data-role="capabilities-diagnostics">
            <summary>探测诊断（${manifest.probeDiagnostics.length} 条）</summary>
            <div class="cap-detail-body">${manifest.probeDiagnostics
              .map((line) => `<div class="cap-detail-line">${escapeHtml(line)}</div>`)
              .join('')}</div>
          </details>
        `;

  return wrap(`
          <div class="cap-table-wrap">
            <table class="cap-table">
              <thead>
                <tr><th>能力项</th><th>结论</th><th>证据状态</th><th>详情</th></tr>
              </thead>
              <tbody>${rows.map(renderCapabilityRow).join('')}</tbody>
            </table>
          </div>
          ${diagnostics}
          <div class="summary">能力事实来自本机 CLI 探测的 Adapter Manifest；证据状态以「实测 / 仅文档 / 未记录」为准。</div>
        `);
}

export interface CharacterAppearanceTemplateInput {
  readonly focus: CharacterView;
  readonly port: AppearancePreviewPort | null;
  readonly draft: CharacterAppearance | null;
  readonly error: string | null;
}

/** 形象编辑面板；端口与草稿的缺失各自保留原有降级文案。 */
export function renderCharacterAppearanceEditor(input: CharacterAppearanceTemplateInput): string {
  const { focus, port, draft, error } = input;
  if (!port) {
    return `
          <div class="group" data-group="appearance-edit">
            <div class="group-name">形象编辑</div>
            <div class="empty" data-role="appearance-unavailable">形象预览没接上：编辑形象需要形象服务</div>
          </div>
        `;
  }
  if (!draft) {
    return `
          <div class="group" data-group="appearance-edit">
            <div class="group-name">形象编辑</div>
            <div class="empty" data-role="appearance-loading">素材还没加载出来，稍候会自动补上（重进本屏也可）</div>
          </div>
        `;
  }
  return `
        <div class="group" data-group="appearance-edit">
          <div class="group-name">形象编辑 · Lv.${focus.level}</div>
          <div class="appearance-layout">
            <div class="appearance-canvas-slot" data-role="appearance-canvas-slot"></div>
            <div class="appearance-controls">
              <div class="appearance-fields" data-role="appearance-fields">${renderCharacterAppearanceControls(draft, focus.level, port)}</div>
              <div class="appearance-actions">
                <${STRAT_BUTTON_TAG} label="重随机" variant="default" data-action="randomize-appearance"></${STRAT_BUTTON_TAG}>
                <${STRAT_BUTTON_TAG} label="保存形象" variant="primary" data-action="save-appearance"></${STRAT_BUTTON_TAG}>
              </div>
              <div class="appearance-error" data-role="appearance-error" ${error ? '' : 'hidden'}>${escapeHtml(error ?? '')}</div>
            </div>
          </div>
        </div>
      `;
}

/** 形象选择器：体型 + 全量类别，未解锁类别灰显并带角标。 */
export function renderCharacterAppearanceControls(
  draft: CharacterAppearance,
  level: number,
  port: AppearancePreviewPort,
): string {
  const categories = port.listAllCategories?.(draft.bodyType) ?? port.listCategories(draft.bodyType);

  const bodyTypeOptions = port.bodyTypes
    .map((type) => `<option value="${escapeHtml(type)}"${type === draft.bodyType ? ' selected' : ''}>${escapeHtml(type)}</option>`)
    .join('');
  const bodyTypeField = `
        <label class="appearance-field" data-locked="false">
          <span class="appearance-field-name">体型</span>
          <select data-field="body-type" data-role="body-type">${bodyTypeOptions}</select>
        </label>
      `;

  const partFields = categories
    .map((info) => {
      const badge = lockedCategoryBadge(info.category, level);
      const locked = badge !== null;
      const value = appearancePartVariant(draft.parts[info.category] ?? '');
      const options = [
        ...(value && !info.variants.includes(value) ? [value] : []),
        ...info.variants,
      ]
        .map(
          (variant) =>
            `<option value="${escapeHtml(variant)}"${variant === value ? ' selected' : ''}>${escapeHtml(variant || '（无）')}</option>`
        )
        .join('');
      return `
            <label class="appearance-field" data-category="${escapeHtml(info.category)}" data-locked="${locked}">
              <span class="appearance-field-name">${escapeHtml(info.name)}${badge ? ` <span class="lock-badge" data-role="lock-badge">${escapeHtml(badge)}</span>` : ''}</span>
              <select data-field="appearance-part" data-category="${escapeHtml(info.category)}"${locked ? ' disabled' : ''}>${options}</select>
            </label>
          `;
    })
    .join('');

  return bodyTypeField + partFields;
}

/** 选中角色摘要。statsHtml 延迟到确认卡片存在后再求值。 */
export function renderCharacterFocus(
  model: CharacterScreenModel,
  focus: CharacterView | null,
  statsHtml: (cardId: string) => string,
): string {
  if (!focus) return '';
  const card = model.cards.find((entry) => entry.id === focus.id) ??
    (model.focus?.id === focus.id ? model.focus : null);
  if (!card) return '';
  const growth = card.growth;
  const expText = growth.maxed
    ? `累计经验 ${growth.experience} · 已满级`
    : `累计经验 ${growth.experience} · 距下一级 ${growth.toNext ?? 0}`;
  return `
        <section class="group detail-panel" id="character-detail" data-group="focus" data-character-id="${escapeHtml(focus.id)}">
          <div class="detail-heading">
            <div>
              <div class="group-name">角色档案</div>
              <div class="detail-title"><span class="card-name">${escapeHtml(focus.name)}</span><span class="level">Lv.${growth.level}</span></div>
            </div>
            <${STRAT_BUTTON_TAG} label="收起档案" variant="default" data-action="close-details"></${STRAT_BUTTON_TAG}>
          </div>
          <div class="detail-metrics"><span>本级进度 ${growth.percent}%</span><span data-role="exp">${escapeHtml(expText)}</span></div>
          <div class="bar" data-role="exp-bar" data-pulse="false" role="progressbar" aria-label="本级经验进度" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${growth.percent}">
            <div class="bar-fill" style="width: ${growth.percent}%"></div>
          </div>
          ${statsHtml(card.id)}
          <div class="persona persona-preview" data-role="persona">${escapeHtml(card.persona)}</div>
        </section>
      `;
}

export interface CharacterLinksTemplateInput {
  readonly model: CharacterScreenModel;
  readonly focus: CharacterView | null;
  readonly inspectedCharacterId: string | null;
  readonly units: WorldState['units'];
}

/** 编组关联区；角色卡片选择态与战场单选态沿用各自的链接投影。 */
export function renderCharacterLinks(input: CharacterLinksTemplateInput): string {
  const { model, focus, inspectedCharacterId, units } = input;
  const showingCharacterLinks = focus !== null && inspectedCharacterId !== null;
  const characterLinks: readonly CharacterLinkModel[] = focus && inspectedCharacterId
    ? units
      .filter((unit) => unit.characterId === focus.id)
      .slice(0, MAX_CHARACTER_LINKS)
      .map((unit) => ({
        unitId: unit.id,
        unitName: unit.name,
        characterId: focus.id,
        characterName: focus.name,
        level: focus.level,
      }))
    : [];
  const links = showingCharacterLinks ? characterLinks : model.links;
  if (!focus && links.length === 0) return '';
  const rows = links.map((link) => renderCharacterLink(link)).join('');
  const unbound =
    !showingCharacterLinks && model.unboundUnits > 0
      ? `<div class="hint" data-role="unbound-hint">编组内有 ${model.unboundUnits} 个单位尚未关联角色</div>`
      : '';
  const overflow =
    !showingCharacterLinks && model.linkOverflow > 0
      ? `<div class="summary" data-role="link-overflow">还有 ${model.linkOverflow} 个单位未显示</div>`
      : '';
  const empty = links.length === 0
    ? '<div class="summary" data-role="links-empty">该角色尚未关联单位</div>'
    : '';
  return `
        <section class="group" data-group="links">
          <div class="group-name">编组关联</div>
          <div class="links">${rows}</div>
          ${empty}
          ${unbound}
          ${overflow}
        </section>
      `;
}

function renderCharacterLink(link: CharacterLinkModel): string {
  const bound = link.characterId !== null;
  const who = bound ? `${escapeHtml(link.characterName ?? '')} · Lv.${link.level ?? 1}` : '未关联角色';
  return `
        <div class="link" data-unit-id="${escapeHtml(link.unitId)}" data-bound="${bound}">
          <span class="link-unit">${escapeHtml(link.unitName)}</span>
          <span class="link-level">${who}</span>
        </div>
      `;
}

/** 排行真相源在 growth-catalog；这里只把排序结果对位回卡片视图模型。 */
export function rankCharacterCards(
  model: CharacterScreenModel,
  characters: WorldState['characters'],
  rows: readonly GrowthOverviewRow[] | null,
  rankMode: GrowthRankMode,
): readonly CharacterCardModel[] {
  const ranked = rankCharacters(characters, rows, rankMode);
  const byId = new Map(model.cards.map((card) => [card.id, card] as const));
  const ordered: CharacterCardModel[] = [];
  for (const entry of ranked) {
    const card = byId.get(entry.character.id);
    if (card) ordered.push(card);
  }
  return ordered;
}

export interface CharacterCardsTemplateInput {
  readonly model: CharacterScreenModel;
  readonly rankMode: GrowthRankMode;
  readonly rankedCards: readonly CharacterCardModel[];
  readonly activeCharacterId: string | null;
}

/** 全场角色卡片与排行控制。 */
export function renderCharacterCards(input: CharacterCardsTemplateInput): string {
  const { model, rankMode, rankedCards, activeCharacterId } = input;
  const overflow =
    model.cardOverflow > 0
      ? `<div class="summary" data-role="card-overflow">还有 ${model.cardOverflow} 个角色未显示</div>`
      : '';
  if (model.cards.length === 0) {
    return `
          <section class="group" data-group="cards">
            <div class="group-name">全场总览</div>
            <div class="cards-empty" data-role="cards-empty">
              <span class="cards-empty-text">还没有角色档案，新建一个角色开始吧。</span>
              <${STRAT_BUTTON_TAG} icon="plus" label="新建角色" variant="primary" data-role="create-character-empty"></${STRAT_BUTTON_TAG}>
            </div>
          </section>
        `;
  }
  const chips = GROWTH_RANK_MODES.map(
    ({ id, label }) =>
      `<button type="button" class="rank-chip" data-action="growth-rank" data-mode="${id}" data-active="${id === rankMode}" aria-pressed="${id === rankMode}">${label}</button>`
  ).join('');
  return `
        <section class="group cards-panel" data-group="cards">
          <div class="cards-heading">
            <div class="group-name">全场总览 · 排行</div>
            <span class="summary">${model.cards.length + model.cardOverflow} 个角色</span>
          </div>
          <div class="rank-row" data-role="rank-modes" aria-label="角色排行方式">${chips}</div>
          <div class="cards">${rankedCards.map((card) => renderCharacterCard(card, activeCharacterId === card.id)).join('')}</div>
          ${overflow}
        </section>
      `;
}

export interface CharacterCardStatsTemplateInput {
  readonly cardId: string;
  readonly portAvailable: boolean;
  readonly unavailable: boolean;
  readonly rows: readonly GrowthOverviewRow[] | null;
}

/** 选中摘要的成长统计行及三档降级。 */
export function renderCharacterCardStats(input: CharacterCardStatsTemplateInput): string {
  const { cardId, portAvailable, unavailable, rows } = input;
  if (!portAvailable || unavailable) {
    return '<span class="card-stats muted" data-role="card-stats">成长统计未接上</span>';
  }
  if (rows === null) {
    return '<span class="card-stats muted" data-role="card-stats">统计读取中…</span>';
  }
  const row = rows.find((r) => r.characterId === cardId) ?? null;
  if (!row) {
    return '<span class="card-stats muted" data-role="card-stats">暂无统计</span>';
  }
  const rate = successRate(row.taskCounts);
  const rateText = rate === null ? '完成率 —' : `完成率 ${Math.round(rate * 100)}%`;
  const activeText = row.lastActiveAt === null ? '未见活动' : `活跃 ${formatRelative(row.lastActiveAt, Date.now())}`;
  return `<span class="card-stats" data-role="card-stats">对话 ${row.chatCount} · 任务 ${row.taskCount} · ${rateText} · ${activeText}</span>`;
}

function renderCharacterCard(card: CharacterCardModel, active: boolean): string {
  const growth = card.growth;
  const linked = card.linkedUnits.length === 0 ? '无关联单位' : `${card.linkedUnits.length} 个关联单位`;
  return `
        <button type="button" class="card" data-role="card" data-action="inspect-character"
                data-character-id="${escapeHtml(card.id)}" data-focused="${active}" data-maxed="${growth.maxed}"
                aria-controls="character-detail" aria-expanded="${active}" aria-label="查看 ${escapeHtml(card.name)} 的角色档案">
          <span class="card-top"><span class="card-name">${escapeHtml(card.name)}</span><span class="level">Lv.${growth.level}</span></span>
          <span class="bar" data-role="exp-bar" data-pulse="false" role="progressbar" aria-label="本级经验进度" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${growth.percent}">
            <span class="bar-fill" style="width: ${growth.percent}%"></span>
          </span>
          <span class="card-meta"><span>本级 ${growth.percent}%</span><span>${linked}</span></span>
          <span class="card-open">查看档案</span>
        </button>
      `;
}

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

export type CharacterEditorTab = 'profile' | 'persona' | 'appearance' | 'growth';

/** tab 定义（渲染序即声明序：档案 / 人设 / 形象 / 成长）。 */
export const CHARACTER_EDITOR_TABS: readonly {
  readonly id: CharacterEditorTab;
  readonly label: string;
}[] = [
  { id: 'profile', label: '档案' },
  { id: 'persona', label: '人设' },
  { id: 'appearance', label: '形象' },
  { id: 'growth', label: '成长' },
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

/**
 * 角色屏 Shadow DOM 的静态 chrome 与皮肤样式。
 *
 * 纯字符串模块：不在 import 时访问 document，也不持有角色状态。
 */
import { MOTION_REDUCED_CSS } from '../theme/motion-tokens';
import { STRAT_BUTTON_TAG } from '../widgets/strat-button';

export const CHARACTER_SCREEN_CHROME = `
        <style>
          :host { all: initial; display: block; height: 100%; }
          .screen {
            display: grid;
            grid-template-rows: auto 1fr;
            height: 100%;
            min-height: 0;
            background: var(--srf-bg);
            color: var(--srf-text);
            font-family: var(--srf-font-ui);
            font-size: var(--srf-font-size-md);
            line-height: var(--srf-line-height);
          }
          .topbar {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: var(--srf-spacing-sm);
            padding: var(--srf-spacing-sm) var(--srf-spacing-lg);
            background: var(--srf-panel);
            border-bottom: var(--srf-border-width) solid var(--srf-border);
          }
          .title { font-size: var(--srf-font-size-lg); font-weight: var(--srf-font-weight-semibold); }
          .topbar-actions { display: flex; gap: var(--srf-spacing-sm); }
          .body {
            display: grid;
            gap: var(--srf-spacing-lg);
            align-content: start;
            max-width: 960px;
            width: 100%;
            box-sizing: border-box;
            margin: 0 auto;
            padding: var(--srf-spacing-lg);
            overflow: auto;
            scrollbar-width: thin;
            scrollbar-color: var(--srf-border-strong) transparent;
          }
          .body::-webkit-scrollbar { width: var(--srf-spacing-sm); }
          .body::-webkit-scrollbar-thumb { background: var(--srf-border-strong); border-radius: var(--srf-radius-pill); }
          .group {
            display: grid;
            gap: var(--srf-spacing-sm);
            padding: var(--srf-spacing-lg);
            background: var(--srf-panel);
            border: var(--srf-border-width) solid var(--srf-border);
            border-radius: var(--srf-radius);
          }
          .group-name, .growth-section-name { color: var(--srf-text-muted); font-size: var(--srf-font-size-xs); font-weight: var(--srf-font-weight-semibold); letter-spacing: 0.04em; }
          .group[data-group="focus"] { border-color: var(--srf-accent); }
          .summary { color: var(--srf-text-muted); font-size: var(--srf-font-size-sm); }
          /*
           * 能力屏「模型：」行（@since task_254_01 R4）：模型标识是**外部输入**、最长 120 码点
           * （core 的 MAX_CHARACTER_MODEL_LEN），且可以一个空格都没有。
           * why 要单独给这一行加长词折行：默认换行规则遇到这种无空格长词不折 —— 单行一路顶到面板
           * 右边缘被**硬切**，被切掉的是一份事实（模型名被藏起来了）。折行 = 完整可见。
           * why 不用 text-overflow: ellipsis：截断同样是把模型名藏起来，本单要的是「完整可见」，不是「看起来整齐」。
           * why 两条都写（overflow-wrap + word-break）：老内核不认识 overflow-wrap: anywhere 时，
           * word-break: break-word 兜底。
           * 影响面：.summary 这条样式在角色屏有 8 处使用处（编辑提示 / 空态说明 / 关联单位 / 角色卡…），
           * 所以折行规则**只**限定 data-role="capabilities-model"，.summary 既有那行一字不改。
           */
          [data-role="capabilities-model"] { overflow-wrap: anywhere; word-break: break-word; }
          .cards { display: grid; gap: var(--srf-spacing-md); grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); }
          .cards-heading, .detail-heading, .card-top, .detail-metrics {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: var(--srf-spacing-sm);
          }
          .detail-title { display: flex; align-items: baseline; gap: var(--srf-spacing-sm); margin-top: var(--srf-spacing-xs); }
          .detail-title .card-name { font-size: var(--srf-font-size-lg); }
          .detail-metrics { justify-content: flex-start; flex-wrap: wrap; color: var(--srf-text-muted); font-size: var(--srf-font-size-sm); }
          .card {
            display: grid;
            gap: var(--srf-spacing-sm);
            width: 100%;
            padding: var(--srf-spacing-md);
            color: var(--srf-text);
            font-family: inherit;
            text-align: left;
            background: var(--srf-panel-elevated);
            border: var(--srf-border-width) solid var(--srf-border);
            border-radius: var(--srf-radius);
            cursor: pointer;
            transition: border-color var(--srf-motion-hover), box-shadow var(--srf-motion-hover);
          }
          .card:hover { border-color: var(--srf-border-strong); }
          .card:focus-visible { outline: var(--srf-border-width) solid var(--srf-accent); outline-offset: var(--srf-spacing-xxs); }
          .card[data-focused="true"] { border-color: var(--srf-accent); box-shadow: var(--srf-shadow); }
          .card-name { font-weight: var(--srf-font-weight-semibold); overflow-wrap: anywhere; }
          .card-meta { display: flex; justify-content: space-between; gap: var(--srf-spacing-sm); flex-wrap: wrap; color: var(--srf-text-muted); font-size: var(--srf-font-size-xs); }
          .card-open { color: var(--srf-accent); font-size: var(--srf-font-size-xs); font-weight: var(--srf-font-weight-semibold); }
          .level { color: var(--srf-accent); font-size: var(--srf-font-size-sm); font-weight: var(--srf-font-weight-semibold); white-space: nowrap; }
          .bar { display: block; height: var(--srf-spacing-sm); background: var(--srf-panel); border: var(--srf-border-width) solid var(--srf-border); border-radius: var(--srf-radius-pill); overflow: hidden; box-sizing: border-box; }
          .bar-fill { display: block; height: 100%; background: var(--srf-accent); transition: background var(--srf-motion-panel); }
          .card[data-maxed="true"] .bar-fill, .bar[data-pulse="true"] .bar-fill { background: var(--srf-success); }
          .persona { color: var(--srf-text); font-size: var(--srf-font-size-sm); white-space: pre-wrap; overflow-wrap: anywhere; }
          .persona:empty { display: none; }
          .persona-preview { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; }
          .links { display: grid; gap: var(--srf-spacing-xs); }
          .link {
            display: grid;
            grid-template-columns: minmax(0, 1fr) auto;
            gap: var(--srf-spacing-sm);
            padding: var(--srf-spacing-xs) var(--srf-spacing-sm);
            background: var(--srf-panel-elevated);
            border: var(--srf-border-width) solid var(--srf-border);
            border-radius: var(--srf-radius);
            font-size: var(--srf-font-size-sm);
          }
          .link[data-bound="false"] { color: var(--srf-text-muted); }
          .link-level { color: var(--srf-accent); }
          .empty { color: var(--srf-text-muted); font-size: var(--srf-font-size-sm); padding: var(--srf-spacing-lg); text-align: center; border: var(--srf-border-width) dashed var(--srf-border); border-radius: var(--srf-radius); }
          /* 无角色是轻量引导，不与「尚未选择」混为大型空态。 */
          .cards-empty { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: var(--srf-spacing-sm); padding: var(--srf-spacing-sm) 0; }
          .cards-empty-text { color: var(--srf-text-muted); font-size: var(--srf-font-size-sm); }
          .hint, .appearance-error { font-size: var(--srf-font-size-sm); }
          .hint { color: var(--srf-warn); }
          .appearance-layout { display: grid; grid-template-columns: 160px minmax(0, 1fr); gap: var(--srf-spacing-lg); }
          .appearance-canvas-slot { display: flex; justify-content: center; padding: var(--srf-spacing-sm); }
          .appearance-canvas { width: 128px; height: 128px; border: var(--srf-border-width) solid var(--srf-border); border-radius: var(--srf-radius); background: var(--srf-panel-elevated); overflow: hidden; }
          .appearance-controls { display: grid; gap: var(--srf-spacing-sm); align-content: start; }
          .appearance-fields { display: grid; grid-template-columns: repeat(auto-fit, minmax(160px, 1fr)); gap: var(--srf-spacing-sm); }
          .appearance-field { display: grid; gap: var(--srf-spacing-xs); font-size: var(--srf-font-size-sm); }
          .appearance-field-name { display: flex; align-items: baseline; gap: var(--srf-spacing-xs); color: var(--srf-text-muted); }
          .appearance-field select, .persona-textarea, .name-input {
            font-family: inherit;
            font-size: var(--srf-font-size-sm);
            color: var(--srf-text);
            background: var(--srf-panel);
            border: var(--srf-border-width) solid var(--srf-border);
            border-radius: var(--srf-radius);
            padding: var(--srf-spacing-xs) var(--srf-spacing-sm);
            transition: border-color var(--srf-motion-hover), box-shadow var(--srf-motion-hover);
          }
          .appearance-field select:hover, .persona-textarea:hover, .name-input:hover { border-color: var(--srf-border-strong); }
          .appearance-field select:focus-visible, .persona-textarea:focus-visible, .name-input:focus-visible { outline: var(--srf-border-width) solid var(--srf-accent); outline-offset: var(--srf-spacing-xxs); }
          .appearance-field[data-locked="true"] select { opacity: 0.45; cursor: not-allowed; }
          .lock-badge { color: var(--srf-warn); }
          .appearance-actions { display: flex; gap: var(--srf-spacing-sm); flex-wrap: wrap; }
          .appearance-error { color: var(--srf-danger); }
          .editor-tabs { display: flex; gap: var(--srf-spacing-xs); flex-wrap: wrap; }
          .editor-tab, .preset-chip, .rank-chip {
            padding: var(--srf-spacing-xs) var(--srf-spacing-sm);
            font-family: inherit;
            font-size: var(--srf-font-size-sm);
            color: var(--srf-text-muted);
            background: var(--srf-panel);
            border: var(--srf-border-width) solid var(--srf-border);
            border-radius: var(--srf-radius);
            cursor: pointer;
            transition: color var(--srf-motion-hover), background var(--srf-motion-hover), border-color var(--srf-motion-hover);
          }
          .editor-tab:hover, .preset-chip:hover, .rank-chip:hover { color: var(--srf-text); border-color: var(--srf-border-strong); }
          .editor-tab:active, .preset-chip:active, .rank-chip:active { background: var(--srf-panel-elevated); }
          .editor-tab:focus-visible, .preset-chip:focus-visible, .rank-chip:focus-visible { outline: var(--srf-border-width) solid var(--srf-accent); outline-offset: var(--srf-spacing-xxs); }
          .editor-tab[data-active="true"] { color: var(--srf-accent); border-color: var(--srf-accent); font-weight: var(--srf-font-weight-semibold); }
          .editor-tab[data-dirty="true"]::after { content: " •"; color: var(--srf-warn); }
          .editor-tab-body { display: grid; gap: var(--srf-spacing-sm); }
          .persona-sections { color: var(--srf-text-muted); font-size: var(--srf-font-size-sm); }
          .persona-sections.muted { opacity: 0.8; }
          .persona-textarea { width: 100%; min-height: 220px; resize: vertical; box-sizing: border-box; background: var(--srf-panel-elevated); line-height: var(--srf-line-height); }
          .preset-row { display: flex; gap: var(--srf-spacing-xs); flex-wrap: wrap; align-items: center; }
          .preset-label { color: var(--srf-text-muted); font-size: var(--srf-font-size-xs); }
          .preset-chip.recommended { border-color: var(--srf-accent); }
          .saved-hint { color: var(--srf-success); font-size: var(--srf-font-size-sm); }
          .growth-section { display: grid; gap: var(--srf-spacing-sm); }
          .rank-row { display: flex; gap: var(--srf-spacing-xs); flex-wrap: wrap; }
          .rank-chip { background: var(--srf-panel-elevated); padding-block: var(--srf-spacing-xxs); }
          .rank-chip[data-active="true"] { color: var(--srf-text); border-color: var(--srf-accent); background: var(--srf-panel); }
          .card-stats { color: var(--srf-text-muted); font-size: var(--srf-font-size-sm); overflow-wrap: anywhere; }
          .card-stats.muted { opacity: 0.8; }
          .task-dist { display: flex; gap: var(--srf-spacing-xs); flex-wrap: wrap; }
          .task-seg { font-size: var(--srf-font-size-xs); padding: var(--srf-spacing-xxs) var(--srf-spacing-xs); border-radius: var(--srf-radius-pill); border: var(--srf-border-width) solid var(--srf-border); }
          .task-seg[data-seg="queued"], .task-seg[data-seg="cancelled"] { color: var(--srf-text-muted); }
          .task-seg[data-seg="running"] { color: var(--srf-accent); border-color: var(--srf-accent); }
          .task-seg[data-seg="awaiting"] { color: var(--srf-warn); border-color: var(--srf-warn); }
          .task-seg[data-seg="completed"] { color: var(--srf-success); border-color: var(--srf-success); }
          .task-seg[data-seg="failed"] { color: var(--srf-danger); border-color: var(--srf-danger); }
          .heat-row { display: flex; gap: var(--srf-spacing-xs); }
          .heat-cell { width: 26px; height: 26px; border-radius: var(--srf-radius); border: var(--srf-border-width) solid var(--srf-border); background: var(--srf-panel-elevated); }
          .heat-cell[data-heat="1"] { background: color-mix(in srgb, var(--srf-accent) 25%, var(--srf-panel-elevated)); }
          .heat-cell[data-heat="2"] { background: color-mix(in srgb, var(--srf-accent) 50%, var(--srf-panel-elevated)); }
          .heat-cell[data-heat="3"] { background: color-mix(in srgb, var(--srf-accent) 75%, var(--srf-panel-elevated)); }
          .heat-cell[data-heat="4"] { background: var(--srf-accent); }
          .growth-timeline { display: grid; gap: var(--srf-spacing-xs); }
          .tl-entry {
            display: grid;
            grid-template-columns: 110px minmax(0, 1fr);
            gap: var(--srf-spacing-sm);
            padding: var(--srf-spacing-xs) var(--srf-spacing-sm);
            background: var(--srf-panel-elevated);
            border-radius: var(--srf-radius);
            border-left: var(--srf-spacing-xxs) solid var(--srf-border);
            font-size: var(--srf-font-size-sm);
          }
          .tl-entry[data-kind="created"] { border-left-color: var(--srf-accent); }
          .tl-entry[data-kind="levelUp"] { border-left-color: var(--srf-warn); }
          .tl-entry[data-kind="task"] { border-left-color: var(--srf-success); }
          .tl-when { color: var(--srf-text-muted); font-family: var(--srf-font-mono); font-size: var(--srf-font-size-xs); white-space: nowrap; }
          .tl-what { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
          .name-field { display: grid; gap: var(--srf-spacing-xs); font-size: var(--srf-font-size-sm); max-width: 320px; }
          .name-input { background: var(--srf-panel-elevated); }
          /* 能力表（@since task_217_03_02）：窄屏横滚 + 长文本换行，绝不横向撑破。 */
          .cap-table-wrap { max-width: 100%; overflow-x: auto; }
          .cap-table { width: 100%; border-collapse: collapse; font-size: var(--srf-font-size-sm); }
          .cap-table th, .cap-table td { padding: var(--srf-spacing-xs) var(--srf-spacing-sm); text-align: left; vertical-align: top; border-bottom: var(--srf-border-width) solid var(--srf-border); overflow-wrap: anywhere; word-break: break-word; }
          .cap-table th { color: var(--srf-text-muted); font-weight: var(--srf-font-weight-semibold); }
          .cap-label { color: var(--srf-text); white-space: nowrap; }
          .cap-value { color: var(--srf-text); }
          .cap-status { color: var(--srf-text-muted); white-space: nowrap; }
          .cap-status[data-status="verified"] { color: var(--srf-success); }
          .cap-status[data-status="documented"] { color: var(--srf-warn); }
          .cap-status[data-status="blocked"], .cap-status[data-status="unsupported"] { color: var(--srf-danger); }
          .cap-detail-cell { min-width: 0; }
          .cap-details summary { cursor: pointer; color: var(--srf-accent); font-size: var(--srf-font-size-xs); }
          .cap-details summary:focus-visible { outline: var(--srf-border-width) solid var(--srf-accent); outline-offset: var(--srf-spacing-xxs); }
          .cap-detail-body { display: grid; gap: var(--srf-spacing-xxs); padding-top: var(--srf-spacing-xs); color: var(--srf-text-muted); font-size: var(--srf-font-size-xs); white-space: pre-wrap; overflow-wrap: anywhere; }
          .cap-detail-line { overflow-wrap: anywhere; }
          .cap-none { color: var(--srf-text-muted); }
        ${MOTION_REDUCED_CSS}
        </style>
        <div class="screen" part="screen">
          <div class="topbar">
            <span class="title">角色</span>
            <div class="topbar-actions">
              <${STRAT_BUTTON_TAG} icon="plus" label="新建角色" variant="default" data-role="create-character"></${STRAT_BUTTON_TAG}>
              <${STRAT_BUTTON_TAG} label="打开聊天" variant="default" data-role="chat"></${STRAT_BUTTON_TAG}>
              <${STRAT_BUTTON_TAG} label="返回主屏" variant="primary" data-role="back"></${STRAT_BUTTON_TAG}>
            </div>
          </div>
          <div class="body" data-role="body"></div>
        </div>
      `;

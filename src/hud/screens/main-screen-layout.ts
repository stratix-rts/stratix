/**
 * HUD 主屏静态布局模板。
 *
 * 只生成 HTML，不查询或修改 DOM；动态回显与事件绑定分别在 controls 模块和装配入口完成。
 */
import { INFO_LAYERS } from '../../core/info-layer';
import type { WorldState } from '../../core/types';
import { renderRtsFocusSearch } from '../components/rts-focus-search/rts-focus-search';
import { INFO_LAYER_LABELS } from '../layers/info-layer';
import { escapeHtml, STRAT_BUTTON_TAG } from '../widgets/strat-button';

export interface MainScreenLayoutModel {
  readonly initialTask: string;
  readonly soundVolume: number;
  readonly soundVolumeLabel: string;
  readonly themeLabel: string;
  readonly themeId: 'default' | 'pixel';
  readonly infoLayer: WorldState['infoLayer'];
  readonly focusSearch?: boolean;
}

/** 生成主屏顶栏、左右栏、控制岛及各面板槽位。 */
export function renderMainScreenLayout(model: MainScreenLayoutModel): string {
  const {
    initialTask,
    soundVolume,
    soundVolumeLabel,
    themeLabel,
    themeId,
    infoLayer,
    focusSearch = false,
  } = model;
  return `
        <header class="hud-topbar" data-role="topbar">
          <button class="hud-brand" type="button" data-topbar-item="brand" data-role="return-atlas"
                  data-return-state="battlefield" aria-pressed="false" aria-label="返回全局总览" title="返回全局总览" disabled>
            Stratix<span class="hud-return-label" data-role="return-atlas-label" hidden> / 返回全局</span>
          </button>
          <div class="hud-task" data-topbar-item="task" data-role="current-task">
            <span class="hud-task-kicker">当前任务</span>
            <span class="hud-task-title truncate" data-role="current-task-title" title="${escapeHtml(initialTask)}">${escapeHtml(initialTask)}</span>
          </div>
          ${focusSearch ? renderRtsFocusSearch() : ''}
          <div class="hud-capsule" data-topbar-item="capsule" data-role="status-capsule" title="会话">
            <span class="hud-capsule-item"><b class="hud-capsule-value" data-role="link-count">0</b> 会话</span>
            <span class="hud-notice-badge" data-role="notice-badge" hidden title="待处理通知">0</span>
          </div>
          <div class="hud-actions">
            <${STRAT_BUTTON_TAG} icon="layers" variant="default" title="项目管理" aria-label="项目管理" data-topbar-item="projects" data-role="project-drawer-toggle" aria-expanded="false"></${STRAT_BUTTON_TAG}>
            <${STRAT_BUTTON_TAG} icon="plus" label="角色" variant="default" title="新建角色" aria-label="新建角色" data-topbar-item="create-character" data-role="create-character"></${STRAT_BUTTON_TAG}>
            <${STRAT_BUTTON_TAG} icon="more" variant="default" title="更多" aria-label="更多" data-topbar-item="overflow" data-role="overflow"></${STRAT_BUTTON_TAG}>
            <div class="hud-popover hud-menu" data-role="overflow-menu" hidden>
              <div class="hud-sound-slot" data-role="sound-slot">
                <${STRAT_BUTTON_TAG} icon="sound" label="声音" variant="default" stretch title="声音开关" aria-label="声音开关" data-role="sound" data-menu-item="sound"></${STRAT_BUTTON_TAG}>
                <button class="hud-sound-level" type="button" data-role="sound-volume-open"
                        title="音量 ${soundVolumeLabel}（点击切换档位）" aria-label="音量 ${soundVolumeLabel}">
                  <span class="hud-sound-level-fill" data-role="sound-level-fill"></span>
                </button>
                <div class="hud-popover hud-sound-popover" data-role="sound-popover" hidden>
                  <input class="hud-volume" type="range" min="0" max="100" step="5"
                         value="${soundVolume}" data-role="sound-volume"
                         aria-label="音效音量" title="音量 ${soundVolumeLabel}">
                  <span class="hud-popover-value" data-role="sound-volume-value">${soundVolumeLabel}</span>
                </div>
              </div>
              <${STRAT_BUTTON_TAG} icon="director" label="导演镜头" variant="default" stretch title="导演镜头" aria-label="导演镜头" data-role="director" data-menu-item="director"></${STRAT_BUTTON_TAG}>
              <${STRAT_BUTTON_TAG} icon="demo" label="演示模式" variant="default" stretch title="演示模式" aria-label="演示模式" data-role="demo" data-menu-item="demo"></${STRAT_BUTTON_TAG}>
              <div class="hud-menu-layers" data-role="layer-controls">
                <span class="hud-menu-layers-label">信息层级</span>
                <div class="hud-menu-layers-row">
                  ${INFO_LAYERS.map((layer) => `
                    <button class="hud-layer-option" type="button" data-role="layer-option" data-info-layer="${layer}"
                            aria-pressed="${(infoLayer ?? 'L1') === layer ? 'true' : 'false'}"
                      >${INFO_LAYER_LABELS[layer]}</button>`).join('')}
                </div>
              </div>
              <div class="hud-menu-divider"></div>
              <${STRAT_BUTTON_TAG} icon="chat" label="打开聊天" variant="default" stretch data-role="chat" data-menu-item="chat"></${STRAT_BUTTON_TAG}>
              <${STRAT_BUTTON_TAG} icon="sessions" label="会话面板" variant="default" stretch data-role="sessions" data-menu-item="sessions"></${STRAT_BUTTON_TAG}>
              <${STRAT_BUTTON_TAG} icon="character" label="看角色" variant="default" stretch data-role="character" data-menu-item="character"></${STRAT_BUTTON_TAG}>
              <${STRAT_BUTTON_TAG} icon="settings" label="去设置" variant="default" stretch data-role="settings" data-menu-item="settings"></${STRAT_BUTTON_TAG}>
              <${STRAT_BUTTON_TAG} icon="palette" label="像素风 · ${themeLabel}" variant="default" stretch title="切换像素风" aria-label="切换像素风" aria-pressed="${themeId === 'pixel' ? 'true' : 'false'}" data-role="theme" data-menu-item="theme"></${STRAT_BUTTON_TAG}>
            </div>
          </div>
          <div class="hud-sr-only" data-role="view-announce" role="status" aria-live="polite"></div>
        </header>
        <div class="hud-rail-left">
          <div class="hud-rail-left-agent hud-surface" data-role="agent-panel"></div>
          <div class="hud-mission-slot hud-surface" data-role="mission-confirm"></div>
        </div>
        <div class="hud-rail-right">
          <div class="hud-disclosure-bar">
            <div class="hud-needs-you-entry" data-role="needs-you-chip"></div>
            <div class="hud-status-entry">
              <${STRAT_BUTTON_TAG} icon="info" label="态势" variant="default" title="展开态势总览" aria-label="展开态势总览" aria-expanded="false" data-role="status-toggle"></${STRAT_BUTTON_TAG}>
              <span class="hud-notice-badge" data-role="status-badge" hidden>0</span>
            </div>
          </div>
          <!-- 审批门清单（@since task_1797266284879_67 · mission_74）：战场级的**常驻**待批入口。
               why 放右栏披露条之下：右栏是「要你处理的事」那一列（需要你 / 态势 / 会话 / 日志）——
               待批任务正是这一列的内容；且它与左栏 agent-panel 里那张**单角色**审批卡
               （只对选中角色生效）互补，不是同一件事的两个入口。
               why 常驻（不藏在折叠里）：审批门是不限时的等待（core/types.ts:429-431），
               玩家不该靠"先选中那个角色"才看得见有活等着裁决。 -->
          <div class="hud-approval-slot hud-surface" data-role="approval-tray"></div>
          <div class="hud-needs-you-slot hud-surface" data-role="needs-you-inbox" hidden></div>
          <div class="hud-status-slot hud-surface" data-role="status-screen" hidden></div>
          <div class="hud-session-slot hud-surface" data-role="session-panel"></div>
          <div class="hud-drawer-slot hud-surface" data-role="log-drawer" data-engineering="true"></div>
        </div>
        <div class="hud-bottom-bar" data-role="bottom-bar">
          <!-- 岛身（底色 / 边框 / 圆角画在这里）：它按**内容**长（回放条 + 命令条），
               岛框只管定位、宽度与高度封顶。
               why 拆成两层（mission_1796679059484_7 / ②）：内容比 100px 的高度预算高时，
               flex 列（justify-content: flex-end）会从**顶部**溢出岛框 —— 回放条（带
               「今日回放 / 今天还没有任务记录」那行字）被推到岛框之外，画在裸画布上，
               战场里的单位精灵直接透上来压住那行字。底色跟着内容走 ⇒ 画布永远透不到
               岛的文字后面。岛占用的屏高本来就已经是内容高（拆层只改「底色包不包住」，
               不改占位），相机让位仍读 100px 的唯一事实源。 -->
          <div class="hud-bottom-bar-body">
            <div class="hud-replay-slot" data-role="replay"></div>
            <div class="hud-surface" data-role="command-panel"></div>
          </div>
        </div>
    `;
}

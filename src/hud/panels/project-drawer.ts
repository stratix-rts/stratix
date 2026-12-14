/**
 * 文件职责：项目抽屉 Web Component（`<strat-project-drawer>`）—— Atlas 页下线后承载它独有的管理动作
 *   （添加项目 / 刷新 / 设置 / 显示已归档 / 归档与取消归档 / 进入项目 / 待分配 Agent / 外部驱动徽标）。
 *   订阅 WorldState、经注入端口读 AtlasProjection，把 project-drawer-catalog 派生的行模型画成 Shadow DOM。
 *   依据：design-m4-atlas-to-canvas.md §1.1 / §1.3 / §1.4 / §1.5 / §1.6（mission_1796686831242_3 S6-1）。
 *   顶栏「项目」按钮在主屏（S6-2a）；挂载、位置量测与空态自动展开在组合根 main-entry（S6-2b）。
 * 输入：注入的 HudBusAdapter（dispatch + subscribe）与 ProjectDrawerPort（read / addProject /
 *   setArchived / moveAgent / readDrivers）；Agent 移动经 requestAtlasAgentMove 走组合根常驻绑定。
 * 输出：Shadow DOM 抽屉；HudCommand 只有两条（project.enter / ui.navigate settings）；进入项目后另发
 *   ATLAS_FOCUS_EVENT（镜头推进到该项目的当前任务，组合根接）；
 *   开合经 PROJECT_DRAWER_OPEN_EVENT 广播给顶栏按钮同步 aria-expanded。
 * 禁止事项：
 *   1. import world/、phaser、vue、@/stratix-rts、任何 UI 库 —— 铁律；
 *   2. 直接 import core/bus —— HUD 一律经注入的 adapter 收发；项目视图模型在同目录 atlas-catalog.ts
 *      （原 Atlas 页的页面实现已于 task_226 删除，见 docs/DEPRECATION-atlas.md）；
 *   3. 读写 activeInstanceId —— 组件只派 project.enter，当前项目由 core 回报后才改变；
 *   4. 硬编码颜色 / 字体 / 边框 / 圆角 / z-index —— 视觉一律引用 --srf-* token 与 zVar()；
 *   5. 广播触发 read() —— 状态广播只重画本地派生，端口读取只在打开 / 手动刷新 / 30s 低频刷新；
 *   6. 泄漏监听器 / 定时器 —— disconnectedCallback 必须退订、摘掉 document 监听、清定时器；
 *   7. 把读取失败画成「0 个项目」—— 没有成功读到过投影之前，空态提示不出现，状态行写真实原因。
 */

import type { AtlasProjection, AtlasUnitSummary } from '../../core/project/atlas-projection';
import type { ProjectDriverState } from '../../core/task';
import { TOPBAR_METRICS } from '../../core/theme/visual-spec';
import type { WorldState } from '../../core/types';
import type { HudBusAdapter } from '../bridge/bus-adapter';
import { ATLAS_FOCUS_EVENT, type AtlasFocusDetail } from '../lib/atlas-focus-event';
import { requestAtlasAgentMove, type AtlasMovePort } from '../lib/atlas-move-command';
import { zVar } from '../theme/layer-tokens';

import {
  buildProjectDrawerModel,
  findAddedInstanceId,
  type ProjectDrawerModel,
  type ProjectDrawerRow,
  PROJECT_DRAWER_REFRESH_MS,
  projectRowAriaLabel,
} from './project-drawer-catalog';

export const PROJECT_DRAWER_TAG = 'strat-project-drawer';
/**
 * 抽屉宿主的元素 id（@since task_1797214550031_62 · 项目抽屉打磨）。
 * why 要它：设计规格 §3.2 要求顶栏「项目」按钮带 `aria-controls`（指向它控制的浮层）。
 *   id 只在这一处定义，组合根与主屏都引它 ⇒ 两边不会各写一个字符串而对不上。
 */
export const PROJECT_DRAWER_ELEMENT_ID = 'strat-project-drawer';
/** open 变化时派发（bubbles + composed），detail = { open: boolean }；顶栏按钮靠它同步 aria-expanded。 */
export const PROJECT_DRAWER_OPEN_EVENT = 'stratix:project-drawer-open';

export interface ProjectDrawerOpenDetail {
  readonly open: boolean;
}

/**
 * 添加 / 归档的结果形状。与组合根既有 Atlas 端口 addProject / setArchived 的返回类型逐字段一致
 * （结构相同 ⇒ 既有端口对象可以原样当 ProjectDrawerPort 注入，不需要适配层）。
 */
export type ProjectDrawerActionResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly canceled?: boolean; readonly error?: string };

/** 组合根实现的窄端口；HUD 不认识 HTTP、Electron 或文件系统。 */
export interface ProjectDrawerPort extends AtlasMovePort {
  readonly canAddProject: boolean;
  read(): Promise<AtlasProjection>;
  /** 选择本机目录并注册；用户取消返回 canceled，不算错误。 */
  addProject(): Promise<ProjectDrawerActionResult>;
  setArchived(instanceId: string, archived: boolean): Promise<ProjectDrawerActionResult>;
  readDrivers?(): Promise<readonly ProjectDriverState[]>;
}

export type ProjectDrawerDeps = Pick<HudBusAdapter, 'dispatch' | 'subscribe'> & {
  readonly port: ProjectDrawerPort | null;
};

/** 自定义元素的对外形状（测试与挂载方按它断言）。 */
export interface StratProjectDrawerElement extends HTMLElement {
  deps: ProjectDrawerDeps | null;
  readonly open: boolean;
  readonly showArchived: boolean;
  /**
   * Esc 关闭后把焦点还给它（顶栏「项目」按钮）；null = 不还。
   * 可以给元素，也可以给「返回元素或 null 的函数」—— 主屏每次重绘都会换掉按钮元素，函数在 Esc 那一刻才取。
   */
  returnFocusTo: HTMLElement | (() => HTMLElement | null) | null;
  /**
   * 「点外部关闭」的豁免选择器：pointerdown 落在匹配 `closest(选择器)` 的元素上时不关（如顶栏「项目」按钮 ——
   * 它的 click 会自己切换开合，若先被外部点击关掉就会被再次打开）；null = 不豁免。
   */
  dismissExemptSelector: string | null;
  setOpen(open: boolean): void;
  toggle(): void;
  refresh(): Promise<void>;
}

const PROJECT_DRAWER_STYLE = `
  :host {
    all: initial;
    /* 宿主只占抽屉自己的盒子（上沿由组合根按顶栏实测高写 --project-drawer-top；兜底 = 顶栏规格高 + 8px，
       模式状态条的高度由 --srf-mode-strip-h 让位）；盒子之外一律穿透，不挡顶栏与画布。 */
    position: absolute;
    top: calc(var(--project-drawer-top, ${TOPBAR_METRICS.heightPx + 8}px) + var(--srf-mode-strip-h, 0px));
    /* 规格 §1.4 的那道固定缝（抽屉上沿 = 顶栏实测高 + 8px；--project-drawer-top 里已含这道缝）。
       why 收成一个变量：遮罩要从**顶栏下沿**开始（见 .scrim），两边减的是同一道缝 ⇒ 只写一次。 */
    --project-drawer-gap: 8px;
    z-index: ${zVar('overlay')};
    display: block;
    pointer-events: none;
    box-sizing: border-box;
    color: var(--srf-text);
    font-family: var(--srf-font-ui);
    font-size: var(--srf-font-size-md);
    line-height: var(--srf-line-height);
  }
  :host([hidden]) { display: none; }
  *, *::before, *::after { box-sizing: border-box; }
  button, input, select { font: inherit; }
  .drawer {
    position: relative;
    /* 面板内顶层（@since task_1797214550031_62）：抽屉面板必须压住遮罩（localBase）。
       why 要显式给层位：遮罩与面板都在本组件的 shadow root 里，两者是同一个层叠上下文内的兄弟，
       只靠 DOM 先后也能排开，但显式登记更稳（且符合刻度表纪律：层位只有一份）。 */
    z-index: ${zVar('localMid')};
    width: min(360px, calc(100vw - 32px));
    max-height: calc(100vh - var(--project-drawer-top, ${TOPBAR_METRICS.heightPx + 8}px) - var(--srf-mode-strip-h, 0px) - 16px);
    margin-left: 16px;
    pointer-events: auto;
    /* 打开时程序化把焦点移进抽屉（对话框惯例）：容器自己不画焦点环，环留给里面的控件。 */
    outline: none;
    overflow: auto;
    padding: var(--srf-spacing-md);
    border: var(--srf-border-width) solid var(--srf-border);
    border-radius: var(--srf-radius);
    background: var(--srf-panel);
    /* 投影（@since task_1797214550031_62）：原先 --srf-shadow（0 1px 2px）只够当描边用 ——
       层级读不出来（强模型看图 [可选] 6「投影弱」）。改用既有的 --srf-shadow-lg（0 8px 24px）：
       层级靠**投影 + 遮罩**两层表达，不新造视觉语言（token 已有，不写裸阴影值）。 */
    box-shadow: var(--srf-shadow-lg);
  }
  /* 遮罩（@since task_1797214550031_62 · 项目抽屉打磨）—— 抽屉打开时压暗顶栏以下的整屏。
     why 需要它（一次解决两件事）：
       ① 残字 —— 左栏被面板切断的文案，从 16px 缝隙与面板右缘露出半句残字
          （640 窄屏面板占屏宽 56%，露出的是整行的后半句，更明显）；
       ② 投影 —— 面板原先只有 1px 描边，层级读不出来；有了遮罩这层底，投影才有落点。
     why 只用既有 token 与既有层位：底色 --srf-backdrop（与聊天抽屉的对侧压暗、弹窗壳遮罩同一个），
       层位 zVar('localBase')（刻度表里那一档的注释原文就是「抽屉的对侧压暗层」）。
     why 顶边 = **顶栏下沿**（--project-drawer-top 减去规格里那道 8px 的缝）：
       遮罩**不盖顶栏**（规格：遮罩在顶栏之下、不挡顶栏）⇒ 品牌位与「项目」按钮照常可点；
       同时也**不留裸带** —— 顶栏下沿与抽屉上沿之间那道 8px 若不盖，左栏第一行的上半截
       （窄屏下它正落在那道缝里）照样露出半句残字。
     why 固定定位：宿主盒只占抽屉自己那一条（absolute + 收缩宽度），遮罩要铺满视口 ⇒ fixed（视口基准）。
     why pointer-events: auto：点遮罩 = 关抽屉（与既有「点外部关闭」同义）；
       遮罩在抽屉宿主**内部**，document 上的「点外部关闭」判不出它（事件目标会被重定向到宿主）
       ⇒ 关闭由组件自己处理（onClick 里第一件事就是它）。 */
  .scrim {
    position: fixed;
    left: 0;
    right: 0;
    bottom: 0;
    top: calc(var(--project-drawer-top, ${TOPBAR_METRICS.heightPx + 8}px) - var(--project-drawer-gap) + var(--srf-mode-strip-h, 0px));
    background: var(--srf-backdrop);
    z-index: ${zVar('localBase')};
    pointer-events: auto;
  }
  .head, .foot { display: flex; align-items: center; gap: var(--srf-spacing-sm); }
  .head .title { flex: 1 1 auto; margin: 0; font-size: var(--srf-font-size-lg); }
  .foot { justify-content: flex-end; margin-top: var(--srf-spacing-md); }
  .status { min-height: 1.5em; margin: 0 0 var(--srf-spacing-md); color: var(--srf-text-muted); font-size: var(--srf-font-size-sm); }
  .status[data-tone="error"] { color: var(--srf-danger); }
  .empty { padding: var(--srf-spacing-xl); border: var(--srf-border-width) dashed var(--srf-border-strong); border-radius: var(--srf-radius); text-align: center; color: var(--srf-text-muted); }
  .btn {
    min-height: 32px;
    padding: var(--srf-spacing-xs) var(--srf-spacing-md);
    border: var(--srf-border-width) solid var(--srf-border-strong);
    border-radius: var(--srf-radius);
    color: var(--srf-text);
    background: var(--srf-panel);
    cursor: pointer;
  }
  .btn:hover:not(:disabled), .btn:focus-visible { border-color: var(--srf-accent); color: var(--srf-accent); }
  .btn.primary { color: var(--srf-bg); background: var(--srf-accent); border-color: var(--srf-accent); }
  .btn:disabled { opacity: .5; cursor: not-allowed; }
  /* 禁用态的主按钮不留实心强调色（task_226 / S10 强模型看图应修 1）：半透明蓝底 + 深色字读起来像「低对比的可点主按钮」，
     禁用语义反过来（旁边描边的「刷新」更像能点）。禁用 ⇒ 退回面板底 + 弱描边 + 禁用字色，靠字色说明不可点；
     可点时才是实心强调色，两者填充强度一眼可辨。 */
  .btn.primary:disabled { opacity: 1; color: var(--srf-text-disabled); background: var(--srf-panel); border-color: var(--srf-border-strong); }
  .btn.compact { min-height: 0; padding: 0 var(--srf-spacing-sm); font-size: var(--srf-font-size-xs); }
  .archive-toggle { display: inline-flex; align-items: center; gap: var(--srf-spacing-xs); color: var(--srf-text-muted); font-size: var(--srf-font-size-sm); cursor: pointer; }
  .archive-toggle input { accent-color: var(--srf-accent); }
  .list + .archive-toggle { margin-top: var(--srf-spacing-sm); }
  .row { display: flex; align-items: flex-start; gap: var(--srf-spacing-sm); padding: var(--srf-spacing-sm) 0; }
  .row + .row { border-top: var(--srf-border-width) solid var(--srf-border); }
  .row[data-highlight="true"] { outline: 2px solid var(--srf-accent); outline-offset: 2px; }
  .status-dot { flex: 0 0 auto; width: 9px; height: 9px; margin-top: .45em; border-radius: 50%; background: var(--srf-text-disabled); }
  .status-dot[data-status-color="green"] { background: var(--srf-success); }
  .status-dot[data-status-color="red"] { background: var(--srf-danger); }
  .status-dot[data-status-color="blue"] { background: var(--srf-accent); }
  .identity { flex: 1 1 auto; min-width: 0; }
  .name { display: block; font-weight: var(--srf-font-weight-semibold); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .meta { display: block; color: var(--srf-text-muted); font-size: var(--srf-font-size-xs); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .actions { display: flex; flex-direction: column; gap: var(--srf-spacing-xs); flex: 0 0 auto; }
  .badges { display: flex; flex-wrap: wrap; gap: var(--srf-spacing-xs); margin-top: var(--srf-spacing-xs); }
  .badge { display: inline-flex; align-items: center; gap: var(--srf-spacing-xxs); padding: 1px var(--srf-spacing-sm); border: var(--srf-border-width) solid var(--srf-border); border-radius: var(--srf-radius-pill); color: var(--srf-text-muted); font-size: var(--srf-font-size-xs); font-variant-numeric: tabular-nums; }
  .badge[data-kind="active"] { color: var(--srf-success); border-color: var(--srf-success); }
  .badge[data-kind="unread"] { color: var(--srf-accent); border-color: var(--srf-accent); }
  .badge[data-kind="anomaly"], .badge[data-kind="missing"] { color: var(--srf-danger); border-color: var(--srf-danger); }
  .row-units { margin-top: var(--srf-spacing-xs); }
  .row-units summary { cursor: pointer; color: var(--srf-text-muted); font-size: var(--srf-font-size-xs); }
  .section { margin-top: var(--srf-spacing-md); }
  .section-title { margin: 0; font-size: var(--srf-font-size-lg); }
  .section-sub { color: var(--srf-text-muted); font-size: var(--srf-font-size-sm); }
  .section > summary { cursor: pointer; font-weight: var(--srf-font-weight-semibold); }
  .unassigned { margin-top: var(--srf-spacing-sm); padding: var(--srf-spacing-md); border: var(--srf-border-width) dashed var(--srf-border-strong); border-radius: var(--srf-radius); background: var(--srf-panel); }
  .unit-row { display: flex; align-items: center; gap: var(--srf-spacing-sm); padding: var(--srf-spacing-xxs) 0; }
  .unit-row .status-dot { margin-top: 0; }
  .unit-label { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--srf-text-muted); font-size: var(--srf-font-size-xs); }
  .unit-row .btn.compact, .unit-row .unit-move { flex: 0 0 auto; }
  .hint { color: var(--srf-text-muted); font-size: var(--srf-font-size-xs); }
  .unit-move {
    max-width: 12em;
    padding: var(--srf-spacing-xs);
    border: var(--srf-border-width) solid var(--srf-border-strong);
    border-radius: var(--srf-radius);
    color: var(--srf-text);
    background: var(--srf-panel-elevated);
  }
  .empty-units { margin: 0; color: var(--srf-text-disabled); font-size: var(--srf-font-size-sm); }
  .empty[hidden], [hidden] { display: none !important; }
`;

const PROJECT_DRAWER_TEMPLATE = `
  <div class="scrim" data-role="project-drawer-scrim" aria-hidden="true"></div>
  <div class="drawer" role="dialog" aria-modal="false" aria-label="项目管理" tabindex="-1">
    <div class="head">
      <h2 class="title">项目</h2>
      <button class="btn primary" type="button" data-role="project-add" data-action="add">添加项目</button>
      <button class="btn" type="button" data-role="project-refresh" data-action="refresh">刷新</button>
    </div>
    <p class="status" data-role="project-status" aria-live="polite" data-tone="info"></p>
    <p class="empty" data-role="project-empty" hidden>还没有项目。点击「添加项目」选择一个本机目录。</p>
    <div class="list" data-role="project-list" role="list" aria-label="项目"></div>
    <label class="archive-toggle"><input type="checkbox" data-role="project-show-archived">显示已归档</label>
    <section class="section" data-role="project-archived-section" hidden>
      <h3 class="section-title">已归档</h3>
      <div class="list" data-role="project-archived-list" role="list" aria-label="已归档项目"></div>
    </section>
    <details class="section" data-role="project-unassigned">
      <summary>待分配 <span class="section-sub" data-role="project-unassigned-count"></span></summary>
      <div class="unassigned" data-role="project-unassigned-list"></div>
    </details>
    <div class="foot"><button class="btn" type="button" data-role="project-settings" data-action="settings" title="模型与副驾在设置屏配置">设置</button></div>
  </div>`;

/** 单位状态的人话标签（沿用原 Atlas 页的映射；页面已删除，映射搬到这里）。 */
const UNIT_STATUS_LABEL: Readonly<Record<AtlasUnitSummary['status'], string>> = {
  idle: '空闲',
  executing: '执行中',
  failed: '失败',
  completed: '完成',
  offline: '离线',
};

type UnitControl =
  | { readonly kind: 'unassign' }
  | { readonly kind: 'move'; readonly targets: ProjectDrawerModel['moveTargets'] };

function element<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}

/** 徽标规则同 Atlas 卡片：有语义类别时 data-kind 与 data-role 一起标，供测试与皮肤选择器辨认。 */
function badge(label: string, value: string | number, kind?: string): HTMLElement {
  const el = element('span', 'badge', label ? `${label} ${value}` : String(value));
  el.dataset.role = kind ? `${kind}-badge` : 'badge';
  if (kind) el.dataset.kind = kind;
  return el;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** 单位行：项目内（右侧「移出」）与待分配区（右侧「移入」下拉）共用同一行骨架。 */
function buildUnitLine(unit: AtlasUnitSummary, control: UnitControl): HTMLElement {
  const label = `${unit.name} · ${UNIT_STATUS_LABEL[unit.status]}`;
  const line = element('div', 'unit-row');
  line.dataset.role = 'unit';
  line.dataset.unitId = unit.id;
  line.dataset.status = unit.status;
  line.dataset.statusColor = unit.statusColor;
  line.setAttribute('aria-label', label);
  const dot = element('span', 'status-dot');
  dot.dataset.statusColor = unit.statusColor;
  line.append(dot, element('span', 'unit-label', label));
  if (control.kind === 'unassign') {
    const remove = element('button', 'btn compact', '移出');
    remove.type = 'button';
    remove.dataset.action = 'unassign';
    remove.dataset.unitId = unit.id;
    line.appendChild(remove);
    return line;
  }
  if (control.targets.length === 0) {
    line.appendChild(element('span', 'hint', '没有可进入的项目'));
    return line;
  }
  const select = document.createElement('select');
  select.className = 'unit-move';
  select.dataset.action = 'move';
  select.dataset.role = 'unit-move';
  select.dataset.unitId = unit.id;
  select.setAttribute('aria-label', `把 ${unit.name} 移入项目`);
  const placeholder = element('option', undefined, '移入项目…');
  placeholder.value = '';
  select.appendChild(placeholder);
  for (const target of control.targets) {
    const option = element('option', undefined, target.projectName);
    option.value = target.instanceId;
    select.appendChild(option);
  }
  line.appendChild(select);
  return line;
}

function buildProjectRow(row: ProjectDrawerRow, highlight: boolean, busy: boolean): HTMLElement {
  const card = row.card;
  const el = element('div', 'row');
  el.setAttribute('role', 'listitem');
  el.setAttribute('aria-label', projectRowAriaLabel(row));
  el.dataset.role = 'project-row';
  el.dataset.instanceId = card.instanceId;
  el.dataset.active = String(card.active);
  el.dataset.highlight = String(highlight);

  const status = element('span', 'status-dot');
  status.dataset.statusColor = row.statusColor;
  status.title = row.statusTitle;
  el.appendChild(status);

  const identity = element('div', 'identity');
  const name = element('span', 'name', card.projectName);
  name.dataset.role = 'project-name';
  name.title = card.projectName;
  const branch = element('span', 'meta', card.branch);
  branch.dataset.role = 'branch';
  const path = element('span', 'meta', card.pathLabel);
  path.dataset.role = 'path';
  path.title = card.path;
  const badges = element('div', 'badges');
  badges.append(
    badge('Agent', card.units.length),
    badge('活跃任务', card.activeTaskCount, card.activeTaskCount > 0 ? 'active' : undefined),
    badge('未读', card.unreadNotificationCount, card.unreadNotificationCount > 0 ? 'unread' : undefined),
  );
  if (card.sandbox) badges.appendChild(badge('', '默认沙盒'));
  if (row.externalDriver !== null) {
    const external = badge('外部驱动', row.externalDriver, 'anomaly');
    external.dataset.role = 'external-driver-badge';
    badges.appendChild(external);
  }
  for (const label of card.anomalyLabels) {
    badges.appendChild(badge('', label, label === '目录丢失' ? 'missing' : 'anomaly'));
  }
  identity.append(name, branch, path, badges);
  if (card.units.length > 0) {
    const details = element('details', 'row-units');
    details.dataset.role = 'project-units';
    const units = element('div', 'units');
    units.dataset.role = 'project-unit-list';
    for (const unit of card.units) units.appendChild(buildUnitLine(unit, { kind: 'unassign' }));
    details.append(element('summary', undefined, `${card.units.length} 个 Agent`), units);
    identity.appendChild(details);
  }
  el.appendChild(identity);

  const actions = element('div', 'actions');
  const enter = element('button', 'btn', row.enterLabel);
  enter.type = 'button';
  enter.dataset.action = 'enter';
  enter.dataset.role = 'project-enter';
  enter.dataset.instanceId = card.instanceId;
  enter.disabled = row.enterDisabled || busy;
  enter.title = card.enterHint;
  actions.appendChild(enter);
  if (row.canArchive) {
    const archive = element('button', 'btn', card.archived ? '取消归档' : '归档');
    archive.type = 'button';
    archive.dataset.action = card.archived ? 'unarchive' : 'archive';
    archive.dataset.role = 'project-archive';
    archive.dataset.instanceId = card.instanceId;
    actions.appendChild(archive);
  }
  el.appendChild(actions);
  return el;
}

export function defineProjectDrawer(): typeof HTMLElement {
  const existing = customElements.get(PROJECT_DRAWER_TAG);
  if (existing) return existing as unknown as typeof HTMLElement;

  class ProjectDrawer extends HTMLElement implements StratProjectDrawerElement {
    private _deps: ProjectDrawerDeps | null = null;
    private _state: WorldState | null = null;
    private _projection: AtlasProjection | null = null;
    private _drivers: readonly ProjectDriverState[] = [];
    private _unsubscribe: (() => void) | null = null;
    private _open = false;
    private _showArchived = false;
    private _requestVersion = 0;
    private _busy = false;
    private _connected = false;
    /** 添加项目后高亮的那一行；null = 没有要高亮的行。 */
    private _highlightInstanceId: string | null = null;
    /** 成功读到过一次投影之前，空态提示不出现（读取失败不等于 0 个项目）。 */
    private _loaded = false;
    private _refreshTimer: ReturnType<typeof setInterval> | null = null;
    private _docListening = false;
    private _statusText = '';
    private _statusError = false;
    /** 读取类状态（读取中 / 读取失败 / 端口未连接）：下一次成功读取即清；动作反馈不清。 */
    private _statusClearsOnRead = false;
    returnFocusTo: HTMLElement | (() => HTMLElement | null) | null = null;
    dismissExemptSelector: string | null = null;

    get deps(): ProjectDrawerDeps | null { return this._deps; }
    set deps(value: ProjectDrawerDeps | null) {
      this._deps = value;
      if (!this._connected) return;
      this.bindAdapter();
      void this.refresh();
    }
    get open(): boolean { return this._open; }
    get showArchived(): boolean { return this._showArchived; }

    connectedCallback(): void {
      this._connected = true;
      if (!this.shadowRoot) this.attachShadow({ mode: 'open' });
      const root = this.shadowRoot;
      if (!root) return;
      root.innerHTML = `<style>${PROJECT_DRAWER_STYLE}</style>${PROJECT_DRAWER_TEMPLATE}`;
      root.addEventListener('click', this.onClick);
      root.addEventListener('keydown', this.onKeydown);
      root.addEventListener('change', this.onChange);
      this.hidden = !this._open;
      this.syncOpenListeners();
      this.bindAdapter();
      void this.refresh();
    }

    disconnectedCallback(): void {
      this._connected = false;
      // 在途读取一律作废：即使稍后重新挂上，旧端口的结果也不能覆盖新一轮读取。
      this._requestVersion += 1;
      this.stopRefreshTimer();
      this.syncOpenListeners();
      this._unsubscribe?.();
      this._unsubscribe = null;
      const root = this.shadowRoot;
      root?.removeEventListener('click', this.onClick);
      root?.removeEventListener('keydown', this.onKeydown);
      root?.removeEventListener('change', this.onChange);
    }

    async refresh(): Promise<void> {
      const port = this._deps?.port;
      const version = ++this._requestVersion;
      if (!port) {
        this._projection = null;
        this._drivers = [];
        this._loaded = false;
        this.setStatus('项目数据端口未连接', true, true);
        this.render();
        return;
      }
      if (!this._loaded) this.setStatus('正在读取项目…', false, true);
      try {
        const [projection, drivers] = await Promise.all([port.read(), port.readDrivers?.() ?? []]);
        if (!this._connected || version !== this._requestVersion) return;
        this._projection = projection;
        this._drivers = drivers;
        this._loaded = true;
        if (this._statusClearsOnRead) this.setStatus('');
      } catch (error) {
        if (!this._connected || version !== this._requestVersion) return;
        this.setStatus(errorText(error), true, true);
      }
      this.render();
    }

    setOpen(open: boolean): void {
      this._open = open;
      this.hidden = !open;
      this.syncOpenListeners();
      const detail: ProjectDrawerOpenDetail = { open };
      this.dispatchEvent(new CustomEvent<ProjectDrawerOpenDetail>(PROJECT_DRAWER_OPEN_EVENT, {
        bubbles: true,
        composed: true,
        detail,
      }));
      if (open) {
        this.focusPanel();
        void this.refresh();
      } else {
        this.stopRefreshTimer();
      }
    }

    toggle(): void {
      this.setOpen(!this._open);
    }

    private bindAdapter(): void {
      this._unsubscribe?.();
      this._unsubscribe = null;
      const deps = this._deps;
      if (!deps || !this._connected) return;
      this._unsubscribe = deps.subscribe((state) => {
        const shouldRender = !this._state
          || this._state.units !== state.units
          || this._state.tasks !== state.tasks
          || this._state.projectInstances !== state.projectInstances
          || this._state.activeInstanceId !== state.activeInstanceId;
        this._state = state;
        if (shouldRender) this.render();
      });
    }

    private query<T extends HTMLElement>(role: string): T | null {
      return this.shadowRoot?.querySelector<T>(`[data-role="${role}"]`) ?? null;
    }

    private setStatus(text: string, error = false, clearsOnRead = false): void {
      this._statusText = text;
      this._statusError = error;
      this._statusClearsOnRead = clearsOnRead;
      const status = this._connected ? this.query('project-status') : null;
      if (!status) return;
      status.textContent = text;
      status.dataset.tone = error ? 'error' : 'info';
    }

    private currentModel(): ProjectDrawerModel {
      return buildProjectDrawerModel(this._projection, this._state, this._drivers, this._showArchived);
    }

    private render(): void {
      if (!this.shadowRoot || !this._connected) return;
      const port = this._deps?.port;
      const model = this.currentModel();

      const empty = this.query('project-empty');
      if (empty) empty.hidden = !(this._loaded && model.view.empty);
      this.query('project-list')?.replaceChildren(
        ...model.rows.map((row) => this.buildRowNode(row)),
      );
      const archivedSection = this.query('project-archived-section');
      if (archivedSection) archivedSection.hidden = !this._showArchived || model.archivedRows.length === 0;
      this.query('project-archived-list')?.replaceChildren(
        ...model.archivedRows.map((row) => this.buildRowNode(row)),
      );

      const toggle = this.query<HTMLInputElement>('project-show-archived');
      if (toggle) {
        toggle.checked = this._showArchived;
        toggle.disabled = model.view.archivedCount === 0;
      }
      const add = this.query<HTMLButtonElement>('project-add');
      if (add) {
        add.disabled = this._busy || port?.canAddProject !== true;
        add.title = port?.canAddProject === true ? '选择本机目录并注册为 Instance' : '当前环境没有本机目录选择器';
      }
      const refresh = this.query<HTMLButtonElement>('project-refresh');
      if (refresh) refresh.disabled = this._busy || !port;

      this.query('project-unassigned-list')?.replaceChildren(
        ...(model.view.unassignedUnits.length === 0
          ? [element('p', 'empty-units', '没有未归属 Agent')]
          : model.view.unassignedUnits.map((unit) => buildUnitLine(unit, { kind: 'move', targets: model.moveTargets }))),
      );
      const count = this.query('project-unassigned-count');
      if (count) count.textContent = `${model.view.unassignedUnits.length} 个未归属 Agent`;

      this.syncRefreshTimer();
    }

    private buildRowNode(row: ProjectDrawerRow): HTMLElement {
      return buildProjectRow(row, this._highlightInstanceId === row.card.instanceId, this._busy);
    }

    /** 低频刷新：已连接 + 已打开 + 有端口 + 存在非活跃项目（归档与否都算）。 */
    private syncRefreshTimer(): void {
      const needsRefresh = this._connected
        && this._open
        && this._deps?.port != null
        && (this._projection?.instances ?? []).some((summary) => !summary.active);
      if (!needsRefresh) {
        this.stopRefreshTimer();
        return;
      }
      if (this._refreshTimer !== null) return;
      this._refreshTimer = setInterval(() => {
        if (!this._connected || !this._open || !this._deps?.port) return;
        void this.refresh();
      }, PROJECT_DRAWER_REFRESH_MS);
    }

    private stopRefreshTimer(): void {
      if (this._refreshTimer !== null) clearInterval(this._refreshTimer);
      this._refreshTimer = null;
    }

    /** document 上的「点外部关闭」只在打开且已连接期间挂着。 */
    private syncOpenListeners(): void {
      const shouldListen = this._open && this._connected;
      if (shouldListen === this._docListening) return;
      this._docListening = shouldListen;
      if (shouldListen) {
        document.addEventListener('pointerdown', this.onDocPointerDown, true);
        document.addEventListener('keydown', this.onKeydown);
      } else {
        document.removeEventListener('pointerdown', this.onDocPointerDown, true);
        document.removeEventListener('keydown', this.onKeydown);
      }
    }

    /**
     * 打开时把焦点移进抽屉（对话框惯例，设计规格 §3.2）：Esc 与 Tab 都从抽屉里开始；
     * 延一个微任务等 hidden 撤掉后再聚焦，期间被关掉或断开就不聚。
     */
    private focusPanel(): void {
      const panel = this.shadowRoot?.querySelector<HTMLElement>('.drawer');
      if (!panel) return;
      queueMicrotask(() => {
        if (this._open && this._connected) panel.focus({ preventScroll: true });
      });
    }

    private enter(instanceId: string): void {
      if (this._busy) return;
      if (this._state?.activeInstanceId === instanceId) return;
      const model = this.currentModel();
      const card = [...model.view.cards, ...model.view.archivedCards]
        .find((item) => item.instanceId === instanceId);
      if (!card?.enterable) return;
      this._deps?.dispatch({ type: 'project.enter', instanceId });
      // 镜头推进（原 Atlas 卡片双击的那条事件）：项目有当前任务才推，组合根等实例到位后落镜头。
      if (card.currentTaskId) {
        const detail: AtlasFocusDetail = { instanceId, taskId: card.currentTaskId };
        this.dispatchEvent(new CustomEvent<AtlasFocusDetail>(ATLAS_FOCUS_EVENT, {
          bubbles: true,
          composed: true,
          detail,
        }));
      }
      this.setOpen(false);
    }

    /** busy 互斥、进行中有提示、成功后重读；onSuccess 在重读之后跑。 */
    private async mutate(
      action: () => Promise<ProjectDrawerActionResult>,
      onSuccess?: () => void,
    ): Promise<void> {
      if (this._busy) return;
      this._busy = true;
      this.setStatus('正在更新项目…', false, true);
      this.render();
      try {
        const result = await action();
        if (!this._connected) return;
        if (!result.ok) {
          this.setStatus(result.canceled ? '' : result.error ?? '操作失败', !result.canceled);
          return;
        }
        await this.refresh();
        if (!this._connected) return;
        onSuccess?.();
      } catch (error) {
        if (this._connected) this.setStatus(errorText(error), true);
      } finally {
        this._busy = false;
        if (this._connected) this.render();
      }
    }

    private async addProject(port: ProjectDrawerPort): Promise<void> {
      const instanceIds = (): string[] => (this._projection?.instances ?? []).map((item) => item.instanceId);
      const beforeIds = instanceIds();
      await this.mutate(() => port.addProject(), () => {
        const addedId = findAddedInstanceId(beforeIds, instanceIds());
        const addedName = this._projection?.instances.find((item) => item.instanceId === addedId)?.projectName;
        this._highlightInstanceId = addedId;
        this.setStatus(addedId !== null && addedName ? `已添加 ${addedName}` : '已添加项目');
      });
    }

    private async moveAgent(unitId: string, targetInstanceId: string | null): Promise<void> {
      if (this._busy) return;
      this._busy = true;
      this.setStatus('正在移动 Agent…');
      this.render();
      try {
        const result = await requestAtlasAgentMove(this, { unitId, targetInstanceId });
        if (!this._connected) return;
        if (result.ok) {
          this.setStatus(targetInstanceId === null ? 'Agent 已移回待分配区' : 'Agent 已加入目标项目');
          await this.refresh();
        } else {
          this.setStatus(result.error ?? '移动失败', result.canceled !== true);
        }
      } catch (error) {
        if (this._connected) this.setStatus(errorText(error), true);
      } finally {
        this._busy = false;
        if (this._connected) this.render();
      }
    }

    private onDocPointerDown = (event: Event): void => {
      if (!this._open) return;
      // 合成事件跨出 Shadow DOM 后 target 被重定向为宿主 ⇒ this.contains(this) 为真 ⇒ 抽屉内不关。
      if (event.target instanceof Node && this.contains(event.target)) return;
      // 豁免元素（顶栏「项目」按钮）：它的 click 自己切换开合，这里不抢着关。
      const exempt = this.dismissExemptSelector;
      if (exempt && event.target instanceof Element && event.target.closest(exempt)) return;
      this.setOpen(false);
    };

    /**
     * Esc 关闭并归还焦点。挂两处：Shadow DOM 内（焦点在抽屉里）与 document（焦点在抽屉外，例如刚点完顶栏按钮
     * 还停在那儿）。真浏览器实测：只挂 Shadow DOM 时，点按钮打开后按 Esc 没反应。
     * 已经被别的处理器处理过的 Esc（defaultPrevented）不再抢。
     */
    private onKeydown = (event: Event): void => {
      if ((event as KeyboardEvent).key !== 'Escape' || !this._open || event.defaultPrevented) return;
      event.preventDefault();
      event.stopPropagation();
      this.setOpen(false);
      const target = typeof this.returnFocusTo === 'function' ? this.returnFocusTo() : this.returnFocusTo;
      target?.focus();
    };

    private onClick = (event: Event): void => {
      const target = event.target as HTMLElement | null;
      // 点遮罩 = 关抽屉（@since task_1797214550031_62）：遮罩在抽屉宿主内部，
      //   document 上的「点外部关闭」看不见它（合成事件的目标会被重定向到宿主 ⇒ 判成「点在内部」）
      //   ⇒ 关闭由组件自己收口，与既有「点外部关闭」同义。
      if (target?.closest?.('[data-role="project-drawer-scrim"]')) {
        this.setOpen(false);
        return;
      }
      const action = target?.closest<HTMLElement>('[data-action]');
      if (!action) return;
      const kind = action.dataset.action;
      const port = this._deps?.port;
      if (kind === 'refresh') { void this.refresh(); return; }
      if (kind === 'settings') {
        this._deps?.dispatch({ type: 'ui.navigate', screen: 'settings' });
        return;
      }
      if (kind === 'add') {
        if (port) void this.addProject(port);
        return;
      }
      const unitId = action.dataset.unitId;
      if (kind === 'unassign' && unitId) {
        void this.moveAgent(unitId, null);
        return;
      }
      const instanceId = action.dataset.instanceId;
      if (!instanceId) return;
      if (kind === 'enter') { this.enter(instanceId); return; }
      if (kind === 'archive' || kind === 'unarchive') {
        if (port) void this.mutate(() => port.setArchived(instanceId, kind === 'archive'));
      }
    };

    private onChange = (event: Event): void => {
      const target = event.target as HTMLElement | null;
      if (!target) return;
      if (target.matches('[data-role="project-show-archived"]')) {
        this._showArchived = (target as HTMLInputElement).checked;
        this.render();
        return;
      }
      if (target.matches('select[data-action="move"]')) {
        const select = target as HTMLSelectElement;
        const unitId = select.dataset.unitId;
        if (!unitId || select.value === '') return;
        const targetInstanceId = select.value;
        void this.moveAgent(unitId, targetInstanceId).then(() => {
          select.value = '';
        });
      }
    };
  }

  customElements.define(PROJECT_DRAWER_TAG, ProjectDrawer);
  return ProjectDrawer as unknown as typeof HTMLElement;
}

/** 挂载工厂：建元素、注入 deps、挂进容器，返回 unmount 闭包（与其它 HUD 组件的挂载工厂同一口径）。 */
export function mountProjectDrawer(
  deps: ProjectDrawerDeps,
  host: HTMLElement,
): { readonly element: StratProjectDrawerElement; readonly unmount: () => void } {
  defineProjectDrawer();
  const drawer = document.createElement(PROJECT_DRAWER_TAG) as StratProjectDrawerElement;
  // 元素 id（§3.2 的 aria-controls 指向它；id 的唯一定义处见 PROJECT_DRAWER_ELEMENT_ID）。
  drawer.id = PROJECT_DRAWER_ELEMENT_ID;
  drawer.deps = deps;
  host.appendChild(drawer);
  return {
    element: drawer,
    unmount: () => {
      drawer.deps = null;
      drawer.remove();
    },
  };
}

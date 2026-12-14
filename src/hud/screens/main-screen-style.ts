/**
 * HUD 主屏与子屏宿主的样式表。
 *
 * 独立成模块让屏位装配只负责生命周期；样式仍由 main-screen 挂到自有子树，
 * 不在模块加载时触碰 document。
 */
import {
  CONTROL_ISLAND_METRICS,
  CONTROL_ISLAND_SIDE_INSET_PX,
  HUD_OVERLAY_BAND_METRICS,
  TOPBAR_METRICS,
} from '../../core/theme/visual-spec';
import {
  BATTLE_RESERVE_VIEWPORT_FRACTION,
  BATTLE_UNIT_SPRITE_HALF_H_PX,
} from '../layout/battle-reserve';
import { zVar } from '../theme/layer-tokens';
import { MOTION_REDUCED_CSS } from '../theme/motion-tokens';
import { TRUNCATE_CSS } from '../theme/type-scale';

/**
 * 网关横幅的保底实高（px）—— 横幅**不在场 / 还没排版**时量不到它时的兜底值。
 *
 * 口径（与 hud/components/gateway-banner 的横幅逐项对齐；真机实测 31.4px）：
 *   横幅的实高由它最高的那个子件决定 ——「重试」按钮：
 *   文字 11px（--srf-font-size-xs）× 行高 1.4（--srf-line-height）+ 上下内边距 2×2
 *   + 边框 2×1 = 21.4；再加热横幅自己的内边距 2×4（--srf-spacing-xs）+ 边框 2×1
 *   （--srf-border-width）= 31.4 → 取 32。
 * why 是「保底」不是「事实」：横幅亮出时优先用**实测**高（见 main-screen-controls 的
 *   reservedBannerHeightPx）—— 横幅哪天换行 / 变高，状态条跟着让位，不会叠回去。
 */
export const GATEWAY_BANNER_HEIGHT_FALLBACK_PX = 32;

export const MAIN_SCREEN_STYLE = `
  .hud-root {
    position: relative;
    width: 100%;
    height: 100%;
    overflow: auto;
    pointer-events: none;
    container-type: size;
    --hud-topbar-h: ${TOPBAR_METRICS.heightPx}px;
    --hud-gap: var(--srf-spacing-md);
    /* 控制岛（Z4）度量 —— 唯一事实源在 core/theme/visual-spec.ts（CONTROL_ISLAND_METRICS）。
       why 不再是 --hud-bottom-h: min(34cqh, 300px)：那是写死视口比例的底栏，
       720p 下吃掉 34% 视口高，中轴只剩 66%（proposal §1.9 P1）。
       岛改成贴底居中、内容自适应、高度封顶 --hud-island-max-h。 */
    --hud-island-w: ${Math.round(CONTROL_ISLAND_METRICS.widthRatio * 100)}%;
    --hud-island-max-h: ${CONTROL_ISLAND_METRICS.maxHeightPx}px;
    /* 单侧留边 = 角件留边 + 角件宽 + 最小间距（事件轨侧更宽，取它为约束方）。
       岛宽超过「屏宽 − 两侧留边」就会压到左下事件轨上 —— 这一条是宽度公式的上限。 */
    --hud-island-inset: ${CONTROL_ISLAND_SIDE_INSET_PX}px;
    /* 右下角件（小地图）占高 —— 右竖栏的下边界按它让开。 */
    --hud-corner-stack-h: ${CONTROL_ISLAND_METRICS.cornerStackHeightPx}px;
    /* 战场最小可见区（mission_1796617749565_88；R2 重算：mission_1797235389754_46）：
       窄屏下中央带留给战场 —— 相机中心单位 + 头顶名字 / 等级 / 气泡都要读得到，
       任何面板都不得盖住这一段。
       单位是 cqh（容器查询高单位）：取值基准 = 最近的大小容器（.hud-root 自己，
       container-type: size）⇒ 真的是「视口高的百分之几」，不是「宽的百分之几」
       （margin 百分比按宽度解析，用百分比会算错 —— 这里用 margin-top 所以必须 cqh）。
       ★ R2 重算（公式与刻度在 src/hud/layout/battle-reserve.ts，测试按同一公式复算）：
         预留带 = 视口中点（容器高的 50%）+ 单位精灵半高（51.2px = 64 × 1 ÷ 2 × 相机最大缩放 1.6）。
         why R1 的 40cqh 不够：640×900 真机实测顶栏实高 79px + 360px 空带 = 439px
         < 视口中点 450px ⇒ 面板顶缘压住中点 11px，跟随单位**本体**躲在面板后
         （名牌 / 等级 / 气泡可见、本体不可见）。R2 把中点那一段整体让出来。
         why 单位半高取「相机最大缩放」档：滚轮可以放到 1.6x，那时单位在屏幕上最大 ——
         按 1x 算会漏算最坏档，面板又会压回单位身上。
         刻度定义在基态（只是刻度），**用法只在窄屏容器查询里** ⇒ 宽屏逐项不变。 */
    --hud-battle-sprite-half-h: ${BATTLE_UNIT_SPRITE_HALF_H_PX}px;
    --hud-battle-min-h: calc(${BATTLE_RESERVE_VIEWPORT_FRACTION * 100}cqh + var(--hud-battle-sprite-half-h));
    /* 左下事件轨带高：信息层级开关已收进 ⋯，只为事件轨保留让位，
       不再为 hidden 的旧开关带预留 92px。仍沿用 task_146 的唯一事实源，避免左栏压事件轨。 */
    --hud-corner-band-h: ${HUD_OVERLAY_BAND_METRICS.cornerBandPx - HUD_OVERLAY_BAND_METRICS.layerSwitchBandPx}px;
    /* 顶中横幅带的让位高（px）—— 网关横幅亮出时由 main-screen-controls 写入
       （实测横幅实高；量不到就写 GATEWAY_BANNER_HEIGHT_FALLBACK_PX）。
       world-sync 状态条按它整体下移 —— 两条顶中提示因此**不同位**：
       不叠字、不遮横幅的「重试」按钮（task_237 R2 的真机叠字回归）。
       why 是让位变量而不是再写死一个 top 像素值：横幅的实高只有横幅组件自己知道，
       跟着它变才不会叠回去 —— 与模式状态条（--srf-mode-strip-h）同一套口径。 */
    --hud-banner-h: 0px;
    /* 角标探出量（px）—— 角标挂在入口的右上角、故意探出这么多。
       why 是变量：探出量与入口的让位量必须**成对**（角标探出多少，入口就让多少），
       改一个忘了另一个 ⇒ 角标又被屏幕右缘切掉。 */
    --hud-badge-overlap: 8px;
    color: var(--srf-text);
    font-family: var(--srf-font-ui);
    font-size: var(--srf-font-size-md);
    scrollbar-width: thin;
    scrollbar-color: var(--srf-border-strong) transparent;
  }
  .hud-root::-webkit-scrollbar { width: var(--srf-spacing-sm); height: var(--srf-spacing-sm); }
  .hud-root::-webkit-scrollbar-thumb { background: var(--srf-border-strong); border-radius: var(--srf-radius-pill); }
  .hud-surface {
    --srf-panel: var(--srf-panel-overlay);
    --srf-panel-elevated: var(--srf-panel-elevated-overlay);
    pointer-events: auto;
  }
  .hud-topbar {
    position: absolute;
    top: 0;
    left: 0;
    right: 0;
    min-height: var(--hud-topbar-h);
    z-index: ${zVar('raised')};
    box-sizing: border-box;
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: var(--srf-space-room);
    padding: var(--srf-space-tight) var(--srf-space-room);
    background: var(--srf-panel-overlay);
    border-bottom: var(--srf-border-width) solid var(--srf-border);
    box-shadow: var(--srf-shadow);
    pointer-events: auto;
  }
  /* 品牌（@since v3.8，task_137）：降为**辅助级** —— 顶栏的视觉主角是「当前任务一句话」，
     品牌退到第二梯队（辅助字号 + 弱化色），信息层级才立得住。 */
  .hud-brand {
    padding: 0;
    border: 0;
    background: transparent;
    color: var(--srf-text-muted);
    font-family: inherit;
    font-size: var(--srf-font-size-caption);
    font-weight: var(--srf-font-weight-semibold);
    letter-spacing: 0.08em;
    text-align: left;
    white-space: nowrap;
    cursor: pointer;
  }
  .hud-brand:disabled { cursor: default; }
  /* 总览态的品牌位（@since task_224 / S2b）：此刻它是「返回战场」的主出口 —— 不能再是辅助级的弱化色
     （强视觉模型看图点名：偏灰的品牌位不像可点入口）。战场态保持弱化色；没有活动副本时控制器把
     data-return-state 置回 battlefield ⇒ 禁用态不亮强调色。 */
  .hud-brand[data-return-state='overview'] { color: var(--srf-accent); }
  .hud-brand[data-return-state='overview'] .hud-return-label { color: inherit; }
  /* 视觉隐藏（@since task_224 / S2b）：读屏播报区专用 —— 读屏读得到、眼睛看不到、不占版面
     （绝对定位 ⇒ 不参与顶栏的 flex 排版，加进顶栏不挤动任何元素位）。 */
  .hud-sr-only {
    position: absolute;
    width: 1px;
    height: 1px;
    padding: 0;
    margin: -1px;
    overflow: hidden;
    clip: rect(0 0 0 0);
    white-space: nowrap;
    border: 0;
  }
  /* 当前任务一句话（@since v3.8，task_137）：顶栏的**视觉主角** —— 标题级字号 + 单行截断。
     why 放在品牌之后、态势之前：一眼看到的是「现在在干什么」，而不是「这是哪个产品 /
     有几个单位」—— 那是评估 r1-r3 反复点的「顶栏信息密度偏高」的正解。 */
  .hud-task {
    display: flex;
    align-items: baseline;
    gap: var(--srf-space-tight);
    /* 收缩钳制（task_1797109632166_35）：flex-basis 必须是 0%，不能是 auto ——
       why 断行发生在收缩之前：flex 容器先按各件**基准尺寸**做断行打包，装不下才轮到收缩。
         auto 基准下任务块按内容宽参与打包预算（长文案早被 max-width:48% 封顶 ≈ 599px@1280），
         预算只差 ~19px 时恰好把最后一件（按钮簇）挤到第 2 行 —— 真机 overview 态实测复现
         （品牌位亮「/ 返回全局」+64.7px，行2 只有按钮簇），且换不换行**与文案长度无关**。
         基准 0% 后任务块不再推动断行：宽度 = 行内剩余空间（grow:1 分配），仍被
         max-width:48% 封顶 —— 既有上限语义原样保留；行内剩余的零头由 .hud-capsule 的
         margin-left:auto 吸收（胶囊右锚契约不变）。
       min-width: 0 给标题的 .truncate 单行 ellipsis 留收缩通道（两行必须成对出现）。 */
    flex: 1 1 0%;
    max-width: 48%;
    min-width: 0;
  }
  .hud-task-kicker {
    color: var(--srf-text-disabled);
    font-size: var(--srf-font-size-caption);
    letter-spacing: 0.06em;
    white-space: nowrap;
  }
  .hud-task-title {
    color: var(--srf-text);
    font-size: var(--srf-font-size-title);
    line-height: var(--srf-line-height-title);
    font-weight: var(--srf-font-weight-semibold);
    min-width: 0;
  }
  .hud-focus-search {
    position: relative;
    flex: 0 1 280px;
    min-width: 160px;
    pointer-events: auto;
  }
  .hud-focus-search-input {
    width: 100%;
    min-width: 0;
    box-sizing: border-box;
    padding: var(--srf-spacing-xs) var(--srf-spacing-sm);
    border: var(--srf-border-width) solid var(--srf-border);
    border-radius: var(--srf-radius-pill);
    background: var(--srf-panel);
    color: var(--srf-text);
    font-family: var(--srf-font-ui);
    font-size: var(--srf-font-size-caption);
    line-height: var(--srf-line-height);
  }
  .hud-focus-search-input::placeholder { color: var(--srf-text-disabled); }
  .hud-focus-search-input:focus { border-color: var(--srf-accent); outline: var(--srf-border-width) solid var(--srf-accent); outline-offset: 1px; }
  .hud-focus-search-popover {
    position: absolute;
    top: calc(100% + var(--srf-spacing-xs));
    right: 0;
    z-index: ${zVar('sticky')};
    display: flex;
    flex-direction: column;
    width: min(420px, calc(100vw - 2 * var(--srf-spacing-md)));
    max-height: min(60vh, 420px);
    box-sizing: border-box;
    padding: var(--srf-spacing-xs);
    border: var(--srf-border-width) solid var(--srf-border-strong);
    border-radius: var(--srf-radius);
    background: var(--srf-panel-elevated);
    box-shadow: var(--srf-shadow);
  }
  .hud-focus-search-popover[hidden] { display: none; }
  .hud-focus-search-hint {
    flex: 0 0 auto;
    padding: var(--srf-spacing-xs);
    color: var(--srf-text-muted);
    font-size: var(--srf-font-size-xs);
  }
  .hud-focus-search-results { min-height: 0; overflow-y: auto; overscroll-behavior: contain; }
  .hud-focus-search-option {
    display: flex;
    align-items: flex-start;
    gap: var(--srf-spacing-xs);
    padding: var(--srf-spacing-xs);
    border-radius: var(--srf-radius);
    cursor: pointer;
  }
  .hud-focus-search-option.is-active { background: var(--srf-panel); box-shadow: inset 2px 0 var(--srf-accent); color: var(--srf-text); }
  .hud-focus-search-option.is-disabled { color: var(--srf-text-disabled); cursor: not-allowed; }
  .hud-focus-search-option-kind { flex: 0 0 auto; color: var(--srf-accent); font-size: var(--srf-font-size-xs); }
  .hud-focus-search-option-copy { display: flex; flex: 1 1 auto; min-width: 0; flex-direction: column; }
  .hud-focus-search-option-label,
  .hud-focus-search-option-meta { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .hud-focus-search-option-meta { color: var(--srf-text-muted); font-size: var(--srf-font-size-xs); }
  .hud-focus-search-empty { padding: var(--srf-spacing-md); color: var(--srf-text-muted); text-align: center; }
  .hud-focus-search-status { flex: 0 0 auto; padding: var(--srf-spacing-xs); color: var(--srf-accent); font-size: var(--srf-font-size-xs); }
  .hud-focus-search-status[data-tone="error"] { color: var(--srf-danger); }
  /* 态势胶囊（@since v3.4）：单位 / 任务 / 会话三值合一 —— Z1 只占一个元素位。 */
  .hud-capsule {
    display: flex;
    align-items: center;
    gap: var(--srf-spacing-xs);
    padding: var(--srf-spacing-xxs) var(--srf-spacing-sm);
    border-radius: var(--srf-radius-pill);
    border: var(--srf-border-width) solid var(--srf-border);
    background: var(--srf-panel);
    color: var(--srf-text-muted);
    font-size: var(--srf-font-size-caption);
    white-space: nowrap;
    /* 右锚吸到操作簇（@since task_1797104160370_10 / S8a）：auto margin 从 .hud-actions
       挪到胶囊上。S8a 把胶囊缩成「N 会话 + 徽标」后，旧布局（actions margin-left:auto）
       把自由空间全部堆在「胶囊 ↔ 按钮」之间 —— 胶囊越短缝越宽（M4 batchB 复审扣分项：
       「空隙全部堆在右侧 … 顶栏视觉重心左偏」）。现在自由空间全被推到胶囊**左侧**
       （任务文案与胶囊之间），胶囊右缘 → .hud-actions 首个按钮（项目抽屉开关）左缘的距离
       恒等于顶栏自身的 gap —— var(--srf-space-room)，即**一个间距 token**；
       无论 .hud-task 吃没吃到 max-width:48% 的上限，这段距离都不随胶囊宽度漂移。 */
    margin-left: auto;
  }
  .hud-capsule-item { display: inline-flex; align-items: baseline; gap: var(--srf-spacing-xxs); }
  .hud-capsule-value {
    color: var(--srf-text);
    font-size: var(--srf-font-size-body);
    font-weight: var(--srf-font-weight-semibold);
    font-variant-numeric: tabular-nums;
  }
  .hud-actions {
    position: relative;
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: var(--srf-spacing-sm);
    /* 右锚改由 .hud-capsule 承担（@since task_1797104160370_10 / S8a）：胶囊 margin-left:auto
       把自由空间收进「文案 ↔ 胶囊」之间，这里不再另推 —— 胶囊与按钮簇之间只剩顶栏 gap
       （一个间距 token）。见 .hud-capsule 注释。 */
  }
  .hud-notice-badge {
    min-width: 18px;
    height: 18px;
    padding: 0 var(--srf-spacing-xs);
    box-sizing: border-box;
    border-radius: var(--srf-radius-pill);
    background: var(--srf-danger);
    color: var(--srf-bg);
    font-size: var(--srf-font-size-caption);
    font-weight: var(--srf-font-weight-semibold);
    line-height: 18px;
    text-align: center;
  }
  .hud-notice-badge[hidden] { display: none; }
  /* 弹出层（@since v3.4）：音量层 + ⋯ 溢出菜单共用一套外观；默认 hidden（不占顶栏宽度）。 */
  .hud-popover {
    position: absolute;
    top: calc(100% + var(--srf-spacing-xs));
    z-index: ${zVar('sticky')};
    display: flex;
    align-items: center;
    gap: var(--srf-spacing-xs);
    padding: var(--srf-spacing-xs) var(--srf-spacing-sm);
    border-radius: var(--srf-radius);
    border: var(--srf-border-width) solid var(--srf-border-strong);
    background: var(--srf-panel-elevated);
    box-shadow: var(--srf-shadow);
    pointer-events: auto;
    /* 出入场过渡（@since v3.6）：200ms 淡入淡出（--srf-motion-panel）+ 轻微上浮。
       why 用 allow-discrete + @starting-style：hidden 属性的 display:none 会**掐断**过渡，
       改成"display 离散过渡"后收起时能播完淡出、展开时能播淡入（纯 CSS，无 JS 计时器）。 */
    opacity: 1;
    transform: translateY(0);
    transition: opacity var(--srf-motion-panel), transform var(--srf-motion-panel), display var(--srf-motion-panel) allow-discrete;
  }
  .hud-popover[hidden] { display: none; opacity: 0; transform: translateY(-6px); }
  @starting-style {
    .hud-popover { opacity: 0; transform: translateY(-6px); }
  }
  .hud-menu { right: 0; flex-direction: column; align-items: stretch; min-width: 200px; }
  /* 菜单分组隔断（@since v3.8，task_137）：收纳项按「开关 / 导航」两段分组。 */
  .hud-menu-divider { height: 1px; background: var(--srf-border); margin: var(--srf-space-xxs) 0; }
  /* 信息层级作为 ⋯ 里的复合控制组：三档可达，但不新增顶栏常驻位。 */
  .hud-menu-layers { display: grid; gap: var(--srf-spacing-xxs); padding: var(--srf-spacing-xxs) 0; }
  .hud-menu-layers-label { color: var(--srf-text-muted); font-size: var(--srf-font-size-caption); padding: 0 var(--srf-spacing-xs); }
  .hud-menu-layers-row { display: flex; gap: var(--srf-spacing-xxs); }
  .hud-layer-option {
    flex: 1 1 0;
    padding: var(--srf-spacing-xxs) var(--srf-spacing-xs);
    border: var(--srf-border-width) solid var(--srf-border);
    border-radius: var(--srf-radius-pill);
    background: transparent;
    color: var(--srf-text-muted);
    font-family: var(--srf-font-ui);
    font-size: var(--srf-font-size-caption);
    cursor: pointer;
  }
  .hud-layer-option[aria-pressed="true"] { color: var(--srf-bg); background: var(--srf-accent); border-color: var(--srf-accent); }
  .hud-layer-option:focus-visible { outline: var(--srf-border-width) solid var(--srf-accent); outline-offset: 1px; }
  /* 声音段（@since v3.8，task_137）：音量滑条从「顶栏浮层」改成「菜单内行内展开」——
     声音件已经收进 ⋯ 菜单，浮层再浮一层就是两层套娃。 */
  .hud-menu .hud-sound-slot { width: 100%; }
  .hud-menu .hud-sound-popover {
    position: static;
    padding: 0;
    border: none;
    background: transparent;
    box-shadow: none;
  }
  .hud-popover-value { color: var(--srf-text-muted); font-size: var(--srf-font-size-xs); font-variant-numeric: tabular-nums; }
  /* 声音件（@since v3.4）：🔊 开关 + 音量计（音量层的入口，见 §4 A7/A8）。 */
  .hud-sound-slot { position: relative; display: flex; align-items: center; gap: var(--srf-spacing-xxs); }
  .hud-sound-popover { left: 0; }
  .hud-sound-level {
    /* @since v3.6：20×6px 的小条看不出是音量、也不知道能点 ——
       放大到 28×8px（顶栏高度不变，仍在一行内），并把 fill 做成可读的档位指示。 */
    width: 28px;
    height: 8px;
    padding: 0;
    border-radius: var(--srf-radius-pill);
    border: var(--srf-border-width) solid var(--srf-border);
    background: var(--srf-panel);
    cursor: pointer;
    overflow: hidden;
  }
  .hud-sound-level-fill { display: block; height: 100%; width: 0%; background: var(--srf-accent); }
  /* 音量滑条（@since v3.3，@since v3.4 收进 🔊 弹出层）：0-100。 */
  .hud-volume {
    width: 84px;
    accent-color: var(--srf-accent);
    cursor: pointer;
  }
  .hud-volume:disabled { opacity: 0.4; cursor: not-allowed; }
  .hud-rail-left {
    position: absolute;
    left: var(--hud-gap);
    /* 模式状态条（@since v3.6）：细条亮出时下方版面整体下移一条 ——
       让位量由 mode-strip 组件写在 <html> 上的 --srf-mode-strip-h 给（没亮 = 0）。 */
    top: calc(var(--hud-topbar-h) + var(--srf-mode-strip-h, 0px) + var(--hud-gap));
    /* 下边界避开控制岛与左下事件轨。信息层级开关不再常驻，
       但 task_146 的事件轨让位仍保留，不能把旧重叠问题换一个方向请回来。 */
    bottom: var(--hud-corner-band-h);
    width: min(320px, 28vw);
    z-index: ${zVar('panel')};
    overflow: auto;
    /* 左栏竖向两段：
       ① Agent 侧栏（选中单位的业务态，高度随内容）；
       ② task_185 任务看板（原任务确认槽位，四列结果信封只读视图）。
          why 放左栏：左栏本来就是「人 / 事」两根竖条，看板归在下面不抢战场视线；
          两段都在同一条栏里顺序排列，不叠、不压角件。 */
    display: flex;
    flex-direction: column;
    gap: var(--srf-gap);
  }
  .hud-rail-left-agent { flex: 0 0 auto; }
  .hud-mission-slot { flex: 1 1 auto; min-height: 0; overflow: auto; }
  /* 审批门清单槽位（@since task_1797266284879_67 · mission_74）：战场级**常驻**待批入口（挂在右栏）。
     why 藏起时用 :has() 判空：.hud-rail-right 是 flex 列且有 gap —— 一个空槽位照样吃一条缝，
     会在"没有待批任务"时凭空多出一道空隙。组件自己带 hidden（0 条 ⇒ 整块不画）。
     why 高度封顶 + 自己滚：待批条数上界是 core 的 MAX_TASKS(=100)，不封顶会把右栏挤没
     （右栏下边界还要给小地图让位，见 .hud-rail-right 的 bottom）。 */
  .hud-approval-slot {
    flex: 0 0 auto;
    max-height: 30vh;
    overflow: auto;
  }
  .hud-approval-slot:not(:has(> :not([hidden]))) { display: none; }
  .hud-rail-right {
    position: absolute;
    right: var(--hud-gap);
    /* 同 .hud-rail-left：模式状态条亮出时让位一条（--srf-mode-strip-h）。 */
    top: calc(var(--hud-topbar-h) + var(--srf-mode-strip-h, 0px) + var(--hud-gap));
    /* 右下角是小地图（200×120 + 标题栏）—— 右栏的下边界按它的高度让开。 */
    bottom: calc(var(--hud-corner-stack-h) + var(--hud-gap));
    width: min(360px, 30vw);
    /* 栏级层位不写在基态（task_1797229384787_24）：z-index 只对宽屏的 absolute 布局有意义，
       挪进下面的宽屏容器块（见「宽屏右栏层位」注释）—— 窄屏 static 流内若保留 panel 档，
       栏会自成 stacking context，把会话历史抽屉（overlay 45）困在 z=20 局部上下文里。 */
    display: flex;
    flex-direction: column;
    gap: var(--hud-gap);
    pointer-events: none;
  }
  .hud-status-slot { flex: 1 1 auto; min-height: 0; overflow: auto; }
  .hud-status-slot[hidden] { display: none; }
  .hud-status-slot[data-connection-alert] { outline: var(--srf-border-width) solid var(--srf-danger); outline-offset: var(--srf-spacing-xxs); }
  /* world-sync 状态条（@since task_237）：顶栏下方居中的一条 ——
     「还没收到第一份快照 / 断线重连中 / service 不可用」三态共用这一条，
     颜色随态变（accent / warn / danger）。可信（live）时整条隐藏 —— 那时真相就在画布上。
     why 居中而不是角上：它说的是**整块画布**的可信度，角件会被误读成局部告警。
     @since task_237 R2：这条与**网关横幅**都在顶栏正下方居中 —— R1 的状态条与横幅同位，
     真机叠字（状态条穿过横幅文字与「重试」按钮）。改法是**让位**（见下面的 [data-banner="on"]）。
     @since task_237 R4：档位从 panel 提到 **banner** —— 状态条与网关横幅同属「顶中横幅带」
     （同一条带上的两段提示，横向要压得住左/右栏的顶行；R4 把状态条挂到顶栏后面 ——
     DOM 顺序前移，若仍留在 panel 档就会被后挂的左/右栏面板盖住尾巴）。
     同档位时**后挂的网关横幅仍压状态条**（#hud-side 里横幅在 #hud-root 之后）⇒
     状态条**永远遮不到横幅的「重试」按钮**。 */
  .hud-worldsync-strip {
    position: absolute;
    left: 50%;
    transform: translateX(-50%);
    /* 顶位 = 顶栏下沿 + 模式状态条让位 + 8px 缝。
       why 缝是 8px：网关横幅自己的顶距也是「顶栏下沿 + 8px」（TOPBAR_METRICS.heightPx + 8）——
       两条提示的基准线一致，叠不叠只取决于让位量。横幅不在时这就是 R1 的位置（版面不动）。 */
    top: calc(var(--hud-topbar-h) + var(--srf-mode-strip-h, 0px) + var(--srf-spacing-sm));
    z-index: ${zVar('banner')};
    display: flex;
    align-items: center;
    gap: var(--srf-spacing-sm);
    max-width: min(560px, 80vw);
    box-sizing: border-box;
    padding: var(--srf-spacing-xs) var(--srf-spacing-md);
    border: var(--srf-border-width) solid var(--srf-border-strong);
    border-radius: var(--srf-radius-pill);
    background: var(--srf-panel-overlay);
    box-shadow: var(--srf-shadow);
    color: var(--srf-text);
    font-family: var(--srf-font-ui);
    font-size: var(--srf-font-size-caption);
    pointer-events: none;
  }
  /* 组合态（@since task_237 R2）：网关横幅亮出（降级 / 离线）时，状态条整体下移
     「横幅实高 + 8px 缝」—— 两条提示不再同位：各自文案完整可读，横幅的「重试」按钮不被遮。
     why 条件化：横幅不在时状态条仍停在原来的位置（R1 的版面不动）。
     why 让位量是变量（--hud-banner-h，实测横幅实高）而不是写死的第二个 top 值：
     横幅哪天变高 / 换行，状态条跟着让位，不会叠回去。 */
  .hud-worldsync-strip[data-banner="on"] {
    top: calc(
      var(--hud-topbar-h)
      + var(--srf-mode-strip-h, 0px)
      + var(--srf-spacing-sm)
      + var(--hud-banner-h, 0px)
      + var(--srf-spacing-sm)
    );
  }
  .hud-worldsync-strip[hidden] { display: none; }
  .hud-worldsync-strip[data-status="stale"] { border-color: var(--srf-warn); }
  .hud-worldsync-strip[data-status="unavailable"] { border-color: var(--srf-danger); }
  /* 长文案策略（@since task_237 R2）：标题与说明都**单行截断**（ellipsis），
     min-width:0 是关键 —— flex 项默认 min-width:auto，不置 0 就不会截断而是把整条撑宽
     （窄屏横向溢出）。完整文本由状态条自身的 title 属性兜底（悬停可读）。 */
  .hud-worldsync-label {
    flex: 0 1 auto;
    min-width: 0;
    font-weight: var(--srf-font-weight-semibold);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .hud-worldsync-detail {
    flex: 1 1 auto;
    min-width: 0;
    color: var(--srf-text-muted);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .hud-disclosure-bar { display: flex; justify-content: flex-end; pointer-events: auto; }
  /* ① 态势角标不被屏幕右缘切掉（mission_1796679059484_7 / ①）：角标探出
     --hud-badge-overlap，入口就把**同样的量**让出来 —— 角标的右缘因此永远落在披露条内，
     而披露条的右缘 ≤ 视口右缘 ⇒ 宽屏（栏有 --hud-gap 余量）与窄屏（≤700px 容器：
     栏贴视口边、角标整只探出去 8px 被切掉一半）都不再被切。
     why 让位放在入口而不是改角标偏移：角标的「探出感」是设计的一部分（浮在按钮角上），
     让位只挪按钮，不改角标的形状与相对位置。 */
  .hud-status-entry { position: relative; display: inline-flex; margin-right: var(--hud-badge-overlap); }
  .hud-status-entry .hud-notice-badge {
    position: absolute;
    top: calc(-1 * var(--hud-badge-overlap));
    right: calc(-1 * var(--hud-badge-overlap));
    pointer-events: none;
  }
  /* 「需要你」收件箱（S3b-2，task_1796782912289_3）：披露条里「态势」左边的第二个入口 + 它正下方的一块槽位。
     why 槽位在流里（flex 列里占位、排在态势槽位之上）而不是浮层：跟态势总览同一口径 —— 打开时把下面的
       会话面板 / 日志抽屉往下挤，不盖住它们；收起时 [hidden] 整块不占位。
     why max-height 封顶：右栏是 flex 列，槽位 flex: 1 1 auto 会吃掉剩余高度 —— 封顶后长列表在槽位内滚动，
       会话面板仍保有它那一段。S3b-3 把封顶从 60vh 收成 45%（与会话 / 日志槽位同口径）：真浏览器里
       「态势 + 收件箱」同时展开时右栏放不下（收件箱只剩 151px），45% 给三块各留一段。
     收件箱打开时态势总览让位见下面 :has() 那条；flex / min-height / overflow 未动 —— 放不下时它能缩，
       不把会话 / 日志槽位顶出右栏。≤700px 的容器查询块不动（窄屏也在流里，同样适用）。
     S3b-4（task_1796789930666_13）：槽位加 box-sizing: border-box —— 封顶的 max-height 是运行时内联进来的
       （把小地图让位算出来的那一档），content-box 下它只管内容盒，槽位实高比封顶值多出上下内边距与边框
       共 10px（640×1200 真浏览器实测：槽位高 318 vs 封顶 308，底边 1043.4 比小地图上沿 1042 还低 1.4px）。
       border-box 让封顶值把内边距与边框一起算进去 —— 内联 max-height 是给小地图让位的，不能溢出到它头上。 */
  .hud-needs-you-entry { position: relative; display: inline-flex; margin-right: var(--srf-spacing-xs); }
  .hud-needs-you-slot {
    flex: 1 1 auto;
    min-height: 0;
    max-height: min(420px, 45%);
    overflow: auto;
    padding: var(--srf-spacing-xs);
    border: var(--srf-border-width) solid var(--srf-border);
    border-radius: var(--srf-radius);
    background: var(--srf-panel-elevated);
    /* S3b-4：内联 max-height 是给小地图让位的 —— 连内边距与边框一起算，别溢出到小地图上沿。 */
    box-sizing: border-box;
  }
  .hud-needs-you-slot[hidden] { display: none; }
  /* S3b-3（task_1796786282032_10）：右栏放不下「态势 + 收件箱」同时展开 —— 收件箱打开时态势总览让位
     （display: none），关掉就回来。why 用 CSS 而不是改开关逻辑：态势自己的开关状态与 [hidden] 语义不动
       （main-screen-controls 一行不用改）；:has() 的参数只在收件箱槽位不 hidden 时成立，收起即失效。
     why specificity 压得住：:has() 取参数里最specific的一条 —— 本选择器 (0,4,0) 高于
       .hud-status-slot[hidden] 的 (0,2,0) 与 .hud-status-slot 自己的 display。 */
  .hud-rail-right:has(.hud-needs-you-slot:not([hidden])) .hud-status-slot { display: none; }
  .hud-drawer-slot { flex: 0 0 auto; max-height: 45%; overflow: auto; }
  /* ③ 会话槽位：面板装得下时**不产生**外层滚动条（面板自己把可见高度收到整行边界上，
     见 session-panel 的 fitRowsToWholeRows）—— 外层滚动条是原生亮色细条，画在面板右缘、
     紧贴屏幕边，看着像误画的一条竖线。万一真溢出（视口极矮），外层滚动条也走 token 口径
     （细、暗），不抢面板内容的注意力。 */
  .hud-session-slot {
    flex: 0 0 auto;
    max-height: 45%;
    overflow: auto;
    scrollbar-width: thin;
    scrollbar-color: var(--srf-border-strong) transparent;
  }
  /* 控制岛（Z4；@since v3.4）：贴底居中一块，内容自适应、高度封顶。
     why 不再是「通栏底栏」：通栏底栏在 720p 下高 245px（34% 视口高），中轴只剩 66%；
     岛收成 56% 屏宽、约 60-90px 高之后，中轴在 720p 下回到 85% 以上。
     ②（mission_1796679059484_7）：岛框只管定位 / 宽度 / 高度封顶，**底色画在岛身**
     （.hud-bottom-bar-body）上 —— 岛身按内容长，内容比 100px 封顶高时向上溢出岛框，
     底色跟着一起长 ⇒ 画布（战场单位精灵）永远透不到岛的文字后面。 */
  .hud-bottom-bar {
    position: absolute;
    left: 50%;
    bottom: 0;
    /* 贴底居中：用 translate 而不是 left/right 各半 —— 宽度是 min() 的结果，两侧留白自动均分。 */
    transform: translateX(-50%);
    /* 宽度 = 56% 屏宽，但不得越过「屏宽 − 两侧角件留边」——
       留边 = 角件留边 + 角件宽 + ≥40px 间距（CONTROL_ISLAND_SIDE_INSET_PX）。 */
    width: min(var(--hud-island-w), calc(100% - 2 * var(--hud-island-inset)));
    max-height: var(--hud-island-max-h);
    z-index: ${zVar('island')};
    box-sizing: border-box;
    display: flex;
    /* 岛身贴底：内容比封顶高时向上长（不向下溢出视口）。 */
    align-items: flex-end;
    pointer-events: auto;
  }
  /* 岛身：底色 / 边框 / 圆角 + 竖排（回放条在上、命令面板在下）。 */
  .hud-bottom-bar-body {
    width: 100%;
    box-sizing: border-box;
    display: flex;
    flex-direction: column;
    align-items: stretch;
    justify-content: flex-end;
    gap: 3px;
    padding: 4px 6px;
    background: var(--srf-panel-overlay);
    border: var(--srf-border-width) solid var(--srf-border);
    border-radius: var(--srf-radius);
    box-shadow: var(--srf-shadow);
  }
  /* 命令面板槽位：整行铺满岛的宽度（面板本体在 strip 形态里自己排成 1 行）。 */
  .hud-bottom-bar-body > .hud-surface { width: 100%; flex: 0 0 auto; min-height: 0; }
  /* 回放条槽位：自己接指针事件（岛内其余部分让位给画布）。
     底色 / 边框由岛统一提供 —— 槽位只管排版。
     why 热力条变矮：岛的高度预算是 100px（硬验收），且 720p 下中轴可用高度要 ≥85% ——
       留 14px 给热力条（96 根柱子仍是缩略图口径），剩下的留给命令行。 */
  .hud-replay-slot {
    width: 100%;
    flex: 0 0 auto;
    pointer-events: auto;
    background: transparent;
    border: none;
    border-radius: 0;
    --replay-strip-h: 14px;
    --replay-pad-y: 1px;
    --replay-pad-x: 0px;
  }
  .hud-sub-screen {
    position: absolute;
    inset: 0;
    z-index: ${zVar('modal')};
    pointer-events: auto;
    /* 透明：这层只是**弹窗宿主** —— 底色由弹窗壳的遮罩（--srf-backdrop）给。
       why 不是不透明：全屏弹窗开着时，四角常驻件要在遮罩**之下**可见并降对比
       （v3.5 遮挡规则 R1）—— 铺一层不透明底色会把它们整个盖掉，降对比就白做了。 */
    background: transparent;
  }
  @container (max-width: 700px) {
    .hud-topbar { position: static; }
    /* 窄屏（≤700px）：搜索框整行独占 —— 排到顶栏**最后一行**（order:10，task_1797109632166_35）。
       why：它插在 DOM 中间（task ↔ capsule 之间），100% 占满一条 flex line 后把胶囊和
         按钮簇挤到第三行（行1 brand+task、行2 搜索框、行3 capsule+actions）—— 真机 640×1200
         实测 capsule/actions 中线掉到 98.7px 就是它，且与文案长短无关。
       why order 而不是挪 DOM：DOM 顺序冻结（键盘焦点序 / 读屏序不变）；搜索框本就独占一行，
         排到最后一行只改打包位，不改它的宽度与弹层定位（弹层相对它绝对定位，跟随不动）。 */
    .hud-focus-search { flex: 1 1 100%; min-width: 0; order: 10; }
    .hud-focus-search-popover { left: 0; right: 0; width: auto; max-height: 55vh; }
    .hud-rail-left,
    .hud-rail-right,
    .hud-bottom-bar {
      position: static;
      width: auto;
      height: auto;
      max-height: none;
    }
    /* 窄屏（≤700px）右栏不设栏级层位（task_1797229384787_24）：上面组规则把栏退成
       static 流内，若保留宽屏的 panel 档 z-index，栏的父容器（.hud-root）是布局容器，
       子元素的 z 不受 static 限制照常生效 ⇒ 栏自成 stacking context，把会话历史抽屉
       （session-panel .drawer，overlay 档 45）困在 z=20 的局部上下文里，抽屉展开时
       整体压不过 fixed 的角件小地图（sticky 档 40），消息右缘被盖住
       （取证 reports/ui-ab/2026-12-14/minimap-drawer/capture/）。
       why 不是把整条右栏抬到 overlay 档：栏内面板有不透明底，整栏抬 45 会把小地图
       整个盖掉 = 变相卸载角件。基态本就不写栏级 z（见 .hud-rail-right 基态注释），
       宽屏由下方宽屏容器块恢复。 */
    /* narrow-rail 修复（mission_1796754020384_1）：上面那条把左栏一起「放平」了
       （max-height: none）—— 「派任务」表单比视口高时，栏跟着内容长出视口，
       全屏又没有滚动容器（document overflow hidden）⇒「派发 / 取消」与看板首行够不着
       （640×1200 真机存证 reports/ui-ab/2026-12-14/narrow-rail/capture/）。
       这里只给左栏补回高度约束（单选器写在组规则之后 ⇒ 同特异性后者胜）：
         max-height = 容器高 − 顶栏下限 − 模式状态条让位 − 140px；
         140px = 状态条缝 8 + 状态条实高 ~32 + 控制岛封顶 100（CONTROL_ISLAND_METRICS
         .maxHeightPx，岛的 max-height 由 --hud-island-max-h 钉住，窄屏同样生效）——
       栏的可用高度恒 ≤ 视口可用高；内容超高时**栏自己滚动**（overflow-y: auto），
       与宽屏 .hud-rail-left 的口径一致（宽屏是 absolute + bottom + overflow: auto，
       同一个「栏自己滚」语义；窄屏顶栏会换行、absolute 的 top 算不准顶栏下沿，
       所以留在流里只补高度）。栏保持流内：岛跟在栏后正常排在视口内，不被挤出去。 */
    .hud-rail-left {
      max-height: calc(100% - var(--hud-topbar-h) - var(--srf-mode-strip-h, 0px) - 140px);
      overflow-y: auto;
    }
    /* 窄屏（R4）：状态条回到**真实流的顶部** —— 顶栏正下方的一块，**不是流的末尾**。
       why 不用绝对定位：窄屏顶栏会**换行**（--hud-topbar-h=40 只是下限，不是实高），
         绝对定位的顶位会压到顶栏第二行；跟着顶栏在流里 ⇒ 顶位永远在顶栏下沿之下。
       why 不是「流末尾」（R3 被父会话真看图打回的原因）：R2 把状态条退成流的**最后**一块
         （跟在底栏之后）⇒ 640px 窄屏首屏只剩网关横幅，状态条被排到可视区之外 ——
         DOM 上 hidden=false，但用户看不见（异常提示等于没有）。
         R4 把它挂到顶栏后面（main-screen-controls 的挂载位）⇒ 窄屏时它在真实流的顶部，首屏可见。
       max-width:100% + min-width:0（见上）⇒ 长文案截断而不是横向溢出。 */
    .hud-worldsync-strip {
      position: static;
      transform: none;
      margin: var(--srf-spacing-sm) auto 0;
      /* fit-content：块级元素默认撑满整行（640px 一条通栏药丸，不像「提示」）；
         fit-content 让它贴着文案宽度，超长时由 max-width:100% 收口（再靠 ellipsis 截断）。 */
      width: fit-content;
      max-width: 100%;
      min-width: 0;
      box-sizing: border-box;
    }
    /* 窄屏 + 横幅亮出：状态条让到**横幅下沿之下**（让位量 = 横幅实高 --hud-banner-h）。
       why 两条 8px 缝：一条补「横幅顶距（顶栏高 + 8px）超出顶栏下沿」的那 8px，
         一条是两条提示之间的可视缝 ⇒ 窄屏下两条提示**上下分离**，不叠字、不遮「重试」。
       why 加模式状态条让位（--srf-mode-strip-h）：横幅的顶距里含它（横幅顶 = 模式条 + 顶栏 + 8px），
         状态条要压到横幅下沿之下就必须把这一项算进去。
       why 用 margin-top（不是 top）：状态条在流里，margin 才真正占位（相对偏移不挤动流）。 */
    .hud-worldsync-strip[data-banner="on"] {
      margin-top: calc(
        var(--hud-banner-h, 0px)
        + var(--srf-spacing-sm)
        + var(--srf-spacing-sm)
        + var(--srf-mode-strip-h, 0px)
      );
    }
    /* 窄屏（容器宽 ≤700px）：岛退化成文档流里的一块（不再居中浮起，也不再 translate）。 */
    .hud-bottom-bar { display: block; transform: none; }
    .hud-bottom-bar-body { width: auto; padding: var(--hud-gap); }
    .hud-bottom-bar-body > .hud-surface { width: auto; height: auto; overflow: visible; }
    /* 战场最小可见区（mission_1796617749565_88；R2 重算：mission_1797235389754_46）：
       窄屏下在两栏之前留出一段**固定空带** —— 相机中心单位 + 头顶名牌落在这一段里，面板盖不到它。
       why 预留带而不是给面板封顶：面板高度随内容变（角色详情会长、看板卡片会变多），
       封顶只能保证「面板不把战场挤没」，预留带才能保证「中心那一段恒定是空的」。
       why 加在左栏（流内第一块面板）而不是两栏各加：两栏是兄弟块，加一次即整段留白，
       两栏各自加会把空带变成两段、中间反而漏出面板。
       why 这个高度：预留带 = 视口中点（容器高的 50%）+ 单位精灵半高（--hud-battle-sprite-half-h）
       ⇒ 面板顶缘 = 顶栏实高 + 预留带 ≥ 顶栏 + 视口中点 + 单位本体半高
       —— 相机把跟随单位放在视口中点（world 侧无 HUD 让位口），本体从中点向下展开半高，
       面板顶缘必须落在本体下沿之下。公式见 src/hud/layout/battle-reserve.ts。 */
    .hud-rail-left { margin-top: var(--hud-battle-min-h); }
  }
  /* 宽屏右栏层位（task_1797229384787_24）：宽屏的右栏是 absolute 浮层（叠在战场之上），
     栏级层位在这里才有意义 —— panel 档（20）。只对「宽屏」生效：精确补集写成
     not (max-width: 700px)，与上面窄屏块互斥、无断档；窄屏 static 流内不设栏级 z，
     会话历史抽屉（overlay 档 45）不被困在栏级局部上下文里（见窄屏块内注释）。
     why 放容器块而不留基态：基态一旦带 z，窄屏退 static 后它照常生效（栏父级是
     布局容器）—— 正是抽屉被困的根因。 */
  @container not (max-width: 700px) {
    .hud-rail-right {
      z-index: ${zVar('panel')};
    }
  }
  /* task_239_02_01 R4：仅在真实全景的窄屏收起工作覆盖件；相机离开后原 DOM 自动恢复。
     顶栏、gateway/world-sync、战场空态、toast 与错误光晕均不在隐藏清单内。 */
  @media (max-width: 720px) {
    html[data-rts-overview="true"] .hud-rail-left,
    html[data-rts-overview="true"] .hud-rail-right,
    html[data-rts-overview="true"] .hud-bottom-bar,
    html[data-rts-overview="true"] strat-minimap,
    html[data-rts-overview="true"] strat-marquee,
    html[data-rts-overview="true"] strat-character-chat-drawer {
      display: none;
    }
  }
  /* 统一截断规则（@since v3.8，task_137）：单行 ellipsis，完整文本由 title 属性兜底。 */
${TRUNCATE_CSS}
${MOTION_REDUCED_CSS}
`;

/**
 * 文件职责：命令面板 Web Component（`<strat-command-panel>`）—— HUD 的**唯一命令入口**，
 *   合并旧 CommandPanel（选中单位后的操作）与 CommandPalette（全局命令 + 搜索）的功能语义。
 *   命令清单与命令构造全在 command-catalog.ts（纯逻辑），本文件只负责：把 WorldState 画成列表、
 *   把点击变成 HudCommand 经注入的 adapter 派发。
 *   来源：docs/REFACTOR_PLAN_V3.md §2 panels/ 层级；语义提取自 src/components/CommandPanel.vue
 *   与 src/composables/useCommandPalette.ts（只读参考，未复制任何实现）。
 * 输入：注入的 HudBusAdapter（dispatch / subscribe 两个能力就够）；用户输入（搜索词、任务标题草稿）。
 * 输出：Shadow DOM 面板；点击 → HudCommand → adapter.dispatch。
 * 禁止事项：
 *   1. import world/、phaser、vue、任何 UI 库 —— 铁律；
 *   2. 直接 import core/bus —— HUD 一律经注入的 adapter 发命令与订阅状态；
 *   3. 硬编码颜色 / 字体 / 边框 / 圆角 —— 视觉一律引用 --srf-* token；
 *   4. 在本地维护选择集 / 任务相位 —— 可用性一律现算自 WorldState，判断权在 core；
 *   5. 泄漏监听器 —— disconnectedCallback 必须退订，否则元素反复挂卸会累积订阅（perf 硬约束）。
 *
 * 渲染策略（perf）：core 每次状态变更都全量广播，面板不能跟着无脑重建 DOM。
 *   用 renderSignature（选择集 revision + 单位数 + 任务相位 + 前 N 条通知）判重，
 *   签名不变就跳过重渲染；输入框所在的"外壳"只在挂载时建一次，输入时光标不丢。
 *
 * 外部样式钩子（@since v3.7，task_020）：命令分组根节点带 `part="group"`，
 *   供 hud/screens/main-screen.ts 把分组内的命令按钮排成横排（底栏"命令横条"用）。
 *   why 用 part 而不是改内部样式：面板内部布局不动（见文件头禁止事项），
 *   挂载方按 part 适配即可；本组件不因外部样式改变行为。
 *
 * 紧凑条形态（@since v3.4，task_090）：`variant="strip"` —— 控制岛（Z4）里的 1 行命令条。
 *   形态差异只有**排版**：抬头 / 通知列表 / 两个输入框压成行内窄控件，命令按钮去掉副标题
 *   （副标题改为按钮的 title 悬停提示），两个 scope 分组的按钮汇进同一条横向滚动行。
 *   why 归本组件而不是外部样式：`::part()` 只能改样式、不能改 DOM 顺序，
 *   而「1 行 6 条 + 其余横向滚动」要求把两个分组摊平成一条流 —— 那是结构，不是皮肤。
 *   ★ 命令一条不减：12 条命令仍在（滚动可达），搜索框与任务标题草稿框仍在（压成行内窄控件）。
 *   ★ 行为零差异：判定 / 构造 / 派发全走同一份 command-catalog，本形态只改排版。
 *
 * 「新建任务」的去向（@since v3.6，task_112）：global 组的「新建任务」**不再直发** mission.create ——
 *   它派发 DOM 事件 NEW_TASK_OPEN_EVENT，由组合根打开新建任务对话框（单任务 / 流水线 / 派发 / 取消）。
 *   why：发起方式有四种，命令条只能给一个按钮 —— 走对话框才让用户选；
 *   why 走 DOM 事件而不是总线命令：开对话框是纯 UI 动作，core 不该为它加一条命令
 *   （与「打开聊天」stratix:chat-open 同一口径）。命令的**构造**仍出自 command-catalog
 *   （对话框拿同一份构造器用），判定口径一字未改。
 *   副产物：对话框建完任务会派发 NEW_TASK_SUBMITTED_EVENT → 本面板清掉标题草稿
 *   （否则再点一次「新建任务」会用同一句话再建一条）。
 *
 * 命令行注册表（@since v3.6，task_113）：搜索框**同时是命令行** —— 回车即执行。
 *   此前它是死的：输入框只做模糊搜索、Enter 毫无反应，提示词承诺的
 *   「mission / 主题 / 设置」全都不认（死功能报告第 2 条）。
 *   why 词表独立在 command-registry.ts（纯逻辑）：命令清单只有一份，
 *     「help 列出来的」与「真能敲的」必然同源（两份清单迟早对不上 = 又一个假入口）。
 *   why 回执落在面板自己的输出区（data-role="output"）而不是 toast：
 *     命令行就在眼前，回执贴着输入框才像终端；toast 是跨面板的顶层反馈面，
 *     用在这里反而把结果甩到屏幕角落。
 *   why mission 复用 NEW_TASK_OPEN_EVENT（task_112 的通路）而不是自己派单：
 *     发起方式有四种，对话框才是选方式的地方；命令行只负责"把标题带过去"。
 *   why theme 的降级判定看**皮肤有没有真的换掉**：命令只管发 theme.set，
 *     皮肤没换（handler 没接上）就说「皮肤系统接入中，请到设置页操作」——
 *     不假装切成功，也不空口说"接入中"。
 *   why replay 走注入的控制器：回放控制器在组合根建（它要 app 层的读取口），
 *     面板只认一个控制器接口；网关不可用时给的是**人话 + 重试指引**，不是错误码。
 *
 * 提示词 composer（@since v3.9，task_144）：输入面**重造** —— 单行 <input> → 多行 <textarea>。
 *   用户原话：「命令输入的文本框是最基础的人和应用交互点……肉眼难辨的小区域如何让用户输入大段提示词」。
 *   why 值得重造：产品本质是 agent 指挥台，**prompt 就是产品**；一行 96px 的窄框装不下提示词。
 *   形态：Enter 提交 / Shift+Enter 换行 / ⌘Enter 必交 / IME 合成中 Enter 不提交（中文用户命门）/
 *     ↑↓ 翻历史（首/末行才接管，中部光标不抢键）/ Esc 清空再失焦 / 粘贴长文自动长高（≤10 行后内滚）。
 *   键位 / IME / 历史 / 长高全在 prompt-composer.ts（纯 DOM 组件，可单测）；本面板只接「原文」。
 *   why 紧凑条形态改成两行（composer 独占第 1 行）：命令按钮行保持 1 行 6 条的可达性不变，
 *     composer 铺满整行宽度 —— 输入面终于是个「一眼看得见」的面。
 *   why 多行 / 长自由文本回车走**任务通路**（不是新造命令）：面板能落地的出口只有既有契约，
 *     大段提示词先当任务标题带进新建任务对话框，由用户选发起方式。
 *
 * 双框合一（@since v3.10，task_154）：底部**只剩一个输入框**（composer）。
 *   用户原话：「底部 hud 两个文本框作用似乎不同？」—— 常驻的「任务标题」小单行框与
 *   「命令 / 提示词」大编辑区并排，两个框抢同一个注意力、谁也说不清自己管什么。
 *   改法（破坏式授权，限本文件）：删掉常驻标题框；composer 一块打天下 ——
 *     · 短输入 = 命令模式（回车执行既有命令，行为零回归）；
 *     · 长文本 / 多行 = 提示词模式 → composer 下方**浮现**一条紧凑任务条：
 *         「将发起为任务 · 标题：[首行截断·行内可编辑] · [发起] [取消]」
 *       标题自动取首行（≤30 字），行内 chip 可改 —— 第二个框被**行内 chip**取代，不是搬家。
 *   why 任务条是「浮现」而不是「常驻」：常驻的第二个框就是本次要消灭的东西；
 *     只有当输入被判定为大段提示词时它才有意义 —— 那时才出现，用完即收。
 *   why 标题取首行：任务标题要短（一行标题栏），提示词正文留到对话框里选发起方式时再带走。
 *   draft-store 语义保持：任务条上的标题就是那份共享草稿（⌘K 面板读的是同一句），
 *     两块面说的仍然是同一句话 —— 合一的是**输入面**，不是事实源。
 *   ★ 本段的任务条**形态**已被 @since v3.11（task_155）接管：提示词模式整套删除
 *     （不再按「长度 / 换行」判模式），任务条不再是「发起前确认」，改为**只读的在办任务条**。
 *
 * 输入语义定稿（@since v3.11，task_155）：**单框 · 默认发消息 · `/` 触发命令**。
 *   task_154 的启发式判定（>80 字 / 含换行 = 提示词）整套删除 ——
 *     那套判据把"用户敲的短句"和"用户粘的长文"分成两种模式，
 *     代价是**同一个输入面有两套语义**（敲一句和粘一段走的路不一样），
 *     而且"标题要先自己起"这个前置环节把人拦在了一步之外。
 *   现在的口径（与 Claude / ChatGPT / Cursor 的聊天框同一惯例）：
 *     · 非 `/` 开头 = **用户提示词**：回车**直接发起任务**（无标题输入、无确认弹窗）；
 *       任务标题由 Agent 在第一轮工作回报里生成并回写（core/mission 的标题回写，
 *       发起时先占位「生成中…」—— 见 core/types.ts 的 MISSION_TITLE_PENDING）。
 *     · `/` 开头 = **命令**：去掉 `/` 后走既有命令行通路（词表与行为一字未改）。
 *   why 任务条还在但不再有标题 chip：发起后它变成**只读的在办任务条**
 *     （显示当前任务单的标题：先是占位「生成中…」，Agent 首轮回报后变成生成值）——
 *     标题是**看得见**的，但不再需要用户动手写。
 *
 * 副驾工具栏（@since task_222）：底栏并入副驾入口 —— 主画布底部工具栏成为**唯一常驻副驾入口**。
 *   用户原话的痛点：副驾（Atlas 那块大面板）住在别处，底栏这个天天用的入口却只会「直接派活」。
 *   改法（**只在注入了副驾端口时生效**，`data-copilot="on"`）：
 *     · 行 1：composer 外壳里长出「收件人徽标」（副驾 / 外部 / 直派 / 离线，`/` 开头临时变「命令」）
 *       与「发送」按钮；主屏仍**只有一个输入框**，不新增第二个 textarea。
 *     · 行 2：原「在办任务」任务条让位给「driver 徽标 + 摘要 + 动作 chip」—— 优先级抢占：
 *       忙碌 > 「待确认 n」chip > 最近一条回执摘要 > 任务条（兜底，行为不变）。
 *     · 回执浮层：浮在面板上方（当日回放时间轴上沿之上），任何时刻最多一个；不进战场中央。
 *   why 文案与判定全在 copilot-toolbar-model.ts（纯函数）：口径只写一份，能在 node 里直接单测。
 *   why 端口是窄契约（CopilotToolbarPort）：HUD 不认识 HTTP，组合根用 atlasPort / gatewayLink /
 *     copilotAgents 拼出来；**不注入 ⇒ 一切逐字不变**（DOM / 占位文案 / 提交语义 / 样式）。
 *   ★ 交互序号防串台（照原 Atlas 页 _copilotInteraction 的做法）：取消之后原请求的回执到达 ⇒ 对不上号 ⇒ 丢弃。
 *
 * 一句话建队（@since task_1797429771733_1 · M2；G4 三入口收敛 @since task_1797523673479_7）：
 *   输入面**多一个分支** —— 句子里是建队意图 ⇒ 走建队通路。
 *   why 要这一支：双框合一后非 `/` 开头一律是「用户提示词 → 直接发起任务」，
 *   不认建队意图的话，建队请求会被派成一条任务（队建不出来）。
 *
 *   ★ G4 收敛后（本单）：建队通路**不再手写** —— 队形 / 护栏 / 建档与立任务语义只有一份，
 *     即后端「预览 → 确认」链（app/services/team-preview-service.ts 的队形规格）。
 *     本面板只留**触发方式**（自己的输入面）与**展示差异**（自己的回执文案）：
 *       一句话 ⇒ 生成预览（零写）⇒ 回「确认建队」⇒ 确认后才建档 + 立任务。
 *     why 不再自己造 `character.create`：HUD 侧那份人数/职责口径与后端那份模板口径
 *     各说各话（就是 G4 缺口），留两份就等于把漂移写进代码。
 *   触发判定与展示文案在 lib/team-builder.ts（纯函数）；模板口径的事实源在
 *     app/services/team-intent-matcher.ts（后端与 HUD 共用同一份，不是两份）。
 *   ⌘K 的「一句话建队」派 DOM 事件过来 ⇒ 本面板进入**一次性**建队模式（下一句按建队解析）。
 */

// 相位判定（@since v3.11，task_155）：在办任务条只认「非终态且已开工」的任务单 ——
//   终态守卫复用 core/mission；core 尚无「已开工」守卫时按 core 相位主线显式收敛。
import { isTerminalPhase } from '../../core/mission';
import type { AtlasCopilotSubmitResult } from '../../core/project/atlas-copilot';
import { scopeOf } from '../../core/project/entity-scope';
import type { ProjectDriverState } from '../../core/task/driver';
import type { HudCommand, MissionView, WorldState } from '../../core/types';
import type { HudBusAdapter } from '../bridge/bus-adapter';
import { createTeamPreviewClient } from '../bridge/team-preview-client';
import {
  NEW_TASK_OPEN_EVENT,
  NEW_TASK_SUBMITTED_EVENT,
} from '../components/new-task-dialog/new-task-dialog';
import type { ReplayController } from '../components/replay/replay-controller';
// 一句话建队的**写面端口**（G4 收敛 · task_1797523673479_7）：
//   与看板向导同一个契约（team-wizard-port.ts）—— 同一套「预览 → 确认」端点，
//   于是两条入口的队形 / 护栏 / 建档与立任务语义逐字相同（都来自后端那一份）。
import { buildTeamWizardIdempotencyKey } from '../components/team-wizard/team-wizard';
import type { TeamWizardPort, TeamWizardPreview } from '../components/team-wizard/team-wizard-port';
// 宿主动作登记口 + 草稿共享面（@since v3.9，task_150）：
//   ⌘K 面板与底栏 composer 共用**一份事实源** —— 命令定义在 hud/lib/command-registry.ts，
//   草稿（用户正在敲的任务标题）经 draft-store 共享（两块面说的必须是同一句话）。
import { registerAppAction } from '../lib/app-actions';
import { parseAtlasMoveArguments, requestAtlasAgentMove } from '../lib/atlas-move-command';
import { TEAM_BUILDER_OPEN_EVENT } from '../lib/command-registry';
import { setDraftTitle as publishDraftTitle } from '../lib/draft-store';
// markdown 管线（@since v3.9，task_145）：回执区按 markdown 渲染（marked → DOMPurify → DOM）。
import { enhanceMarkdown, MARKDOWN_CLASS, MARKDOWN_CSS, renderMarkdown } from '../lib/markdown';
// 一句话建队（M2 · task_1797429771733_1 / G4 收敛 task_1797523673479_7）：
//   触发判定 + 展示文案（纯函数）；队形与护栏的事实源在后端，不在 HUD 侧。
import {
  formatTeamBuildError,
  formatTeamConfirmSummary,
  formatTeamPreviewSummary,
  isTeamBuildConfirmPhrase,
  looksLikeTeamBuildRequest,
} from '../lib/team-builder';
// 浮层刻度（@since v3.9，task_146）：z-index 一律走刻度表，不写死数字。
import { zVar } from '../theme/layer-tokens';
// 动效层（@since v3.8，task_138）：面板入场（位移 + 淡入）/ 列表项 hover 光标过渡 /
//   命令行提交时输入行微脉冲 —— 全部走共享动效工具类，时长缓动取 --srf-motion-* token。
import { MOTION_CLASS, MOTION_COMPONENT_CSS, installMotionTokens } from '../theme/motion-tokens';

// 提示词直发的命令构造（@since v3.11，task_155）：一条提示词 = 一条任务。
import { buildLaunchTaskCommand } from './agent-catalog';
import type {
  CommandContext,
  CommandScope,
  PanelCommandId,
  ResolvedCommand,
} from './command-catalog';
import {
  buildCommand,
  describeSelection,
  filterCommands,
  findCommandSpec,
  groupByScope,
  MAX_VISIBLE_NOTICES,
  renderSignature,
  resolveCommands,
} from './command-catalog';
import type { CliCommandSpec } from './command-registry';
import {
  cliHelpText,
  cliUnknownText,
  cliUsageHint,
  cliUsageList,
  parseCliInput,
} from './command-registry';
// 副驾工具栏模型（@since task_222）：driver 四态 / 四态文案 / 回执投影 / 行 2 摘要 —— 纯函数，口径只此一份。
import {
  COPILOT_ERROR_MAX_LENGTH,
  RECEIPT_AUTO_COLLAPSE_MS,
  clampCopilotText,
  copilotBadgeText,
  copilotBadgeTitle,
  copilotMissionSummaryText,
  copilotPlaceholder,
  copilotRecipientLabel,
  copilotSummaryText,
  degradedReasonFromResult,
  receiptFromError,
  receiptFromResult,
  resolveCopilotDriverState,
  routesToCopilot,
} from './copilot-toolbar-model';
import type {
  CopilotDriverInput,
  CopilotDriverState,
  CopilotReceipt,
  CopilotToolbarPort,
} from './copilot-toolbar-model';
// 相位中文标签（@since v3.11，task_155）：在办任务条上的相位徽标 —— 与任务面板同一份词表。
import { PHASE_LABELS } from './mission-confirm';
// 提示词 composer（@since v3.9，task_144）：输入面的键位 / IME / 历史 / 自动长高全在那边，
//   本面板只负责「拿到原文 → 走命令注册表 / 任务通路」。
import { PromptComposer } from './prompt-composer';

export const COMMAND_PANEL_TAG = 'strat-command-panel';

/** 面板需要的最小能力面：只要"发命令"与"订阅状态"，与 hello-loop-panel 同一约定。 */
export type CommandPanelDeps = Pick<HudBusAdapter, 'dispatch' | 'subscribe'>;

/** 自定义元素的对外形状（测试与挂载方按它断言）。 */
export interface StratCommandPanelElement extends HTMLElement {
  /** 注入的适配器；在 connected 之前或之后设置都生效。 */
  adapter: CommandPanelDeps | null;
  /**
   * 当日回放控制器（@since v3.6，task_113）—— 命令行 `replay` 的落地面。
   * 缺省 = null → 该命令如实说"没接线"，不假装能放。
   */
  replay: ReplayController | null;
  /**
   * 副驾工具栏端口（@since task_222）—— 有值 = 底栏是副驾入口（元素带 `data-copilot="on"`）。
   * 缺省 = null ⇒ 非副驾模式：DOM / 占位文案 / 提交语义 / 样式与 task_222 之前逐字相同。
   * 与 replay 同样的注入方式：入 DOM 之前赋值（mountCommandPanel 的 options.copilot）；
   * 入 DOM 之后才切换模式时外壳会按新模式重建（非常规路径，输入内容回填）。
   */
  copilot: CopilotToolbarPort | null;
  /**
   * 一句话建队的写面端口（G4 收敛 · task_1797523673479_7）——
   *   与看板向导**同一个契约**（团队预览 → 确认建队）。
   *   缺省 = null ⇒ 本面板如实说「建队服务未接入」，不假装能建。
   */
  teamPreview: TeamWizardPort | null;
  /** 搜索词（面板瞬时态）。 */
  query: string;
  /** 「发起任务」的标题草稿（面板瞬时态，不是业务状态）。 */
  draftTitle: string;
  /** 命令行回执（最后一次执行的结果 / 引导文案；空串 = 没话要说）。 */
  readonly output: string;
  /** 强制重算重渲染（改了瞬时态或注入新 state 后可手动调用）。 */
  refresh(): void;
  /** 当前可见的命令 id（按渲染顺序），供测试断言"该显示的显示了"。 */
  readonly visibleCommandIds: readonly PanelCommandId[];
  /** 最近一次收到的 WorldState。 */
  readonly lastState: WorldState | null;
}

const SECTION_LABELS: Record<'selection' | 'global', string> = {
  selection: '选中单位',
  global: '全局命令',
};

/**
 * 任务标题自动截断长度（@since v3.10，task_154）：输入首行再长，标题也只取 ≤30 字。
 * why 要截：标题栏只有一行，30 字以上必然被裁；与其让 UI 裁，不如口径先裁（两边一致）。
 */
const TASK_TITLE_MAX_LENGTH = 30;

// core/mission 的 isActivePhase 只排除终态，没有「已开工」守卫；按 core 相位主线，
// confirmed 已接单，running / awaiting_review 是开工后相位，draft / pending 仍在排队。
const STARTED_MISSION_PHASES: readonly MissionView['phase'][] = [
  'confirmed',
  'running',
  'awaiting_review',
];

// —— 副驾工具栏（@since task_222）的模块级常量 ——
/** driver 徽标的 id（textarea 的 aria-describedby 指向它；shadow DOM 内 id 作用域 = 本面板）。 */
const COPILOT_BADGE_ID = 'copilot-driver-badge';
/** 确认浮层里问题文本的 id（候选按钮组 role="group" 的 aria-labelledby 指向它）。 */
const COPILOT_QUESTION_ID = 'copilot-confirmation-question';
/** 忙碌满这么久后发送按钮变「取消」并恢复可点。 */
const COPILOT_CANCEL_OFFER_MS = 3_000;
/** 忙碌秒数的刷新间隔。 */
const COPILOT_BUSY_TICK_MS = 1_000;
/** 派单回执里直接列出的段数（第 4 段起折叠成「还有 n 段」）。 */
const COPILOT_VISIBLE_SEGMENTS = 3;

/** 建一个带类名（可带文本）的元素 —— 回执浮层全用 DOM API 拼，外部文本一律 textContent（不走 innerHTML）。 */
function makeEl<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
  text?: string
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/** 读口容错：reject（含同步抛）⇒ null —— 读不到就按「不知道」走，不拆输入面。 */
function settleOrNull<T>(read: () => Promise<T>): Promise<T | null> {
  try {
    return read().then(
      (value) => value,
      () => null
    );
  } catch {
    return Promise.resolve(null);
  }
}

/**
 * 从输入里取**标题**（@since v3.11，task_155 沿用 task_154 的口径）：**首行**，截断到 ≤30 字。
 *
 * why 还要它：标题草稿（draft-store）仍然是「用户正在起草的那条任务的标题」——
 *   composer 里敲的字实时派生出这份草稿，「新建任务 / 发起任务」按钮与 ⌘K 面板读的是同一句。
 *   （任务**发起**本身不再要标题 —— 那是 Agent 首轮回报生成的，见 core/types 的 MISSION_TITLE_PENDING。）
 */
function deriveTaskTitle(raw: string): string {
  const first = (raw.split('\n')[0] ?? '').trim();
  if (first.length <= TASK_TITLE_MAX_LENGTH) return first;
  return `${first.slice(0, TASK_TITLE_MAX_LENGTH - 1)}…`;
}

/**
 * 这段输入是不是**命令**（@since v3.11，task_155）。
 *
 * 口径只有一条：**以 `/` 开头**。
 * why 不再按长度 / 换行猜：那种启发式把「敲一句」和「粘一段」分成两种模式，
 *   代价是同一个输入面有两套语义；主流 Agent 聊天框（Claude / ChatGPT / Cursor）
 *   的惯例是**单框 + 默认发消息 + `/` 触发命令** —— 本模块照此定稿。
 */
function isCommandInput(raw: string): boolean {
  return raw.trim().startsWith('/');
}

/** HTML 文本转义。hint / 通知文本含用户输入（任务标题、单位名），必须转义后才进 innerHTML。 */
function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[c] as string);
}

/**
 * 读当前激活的皮肤 id（'default' | 'pixel' | null = 读不到）。
 * why 从 DOM 读而不是从适配器读：皮肤的真源是主题控制器（token 样式表 + localStorage 记忆），
 *   而控制器住在组合根手里、面板这一层拿不到；DOM 上「哪张 token 样式表没被 disable」
 *   就是控制器 current 的镜像（theme-controller 的 apply 就是这么切的，见 hud/theme/theme-controller.ts）。
 * 读不到（没注入 token —— 单测 / 极简装配）→ null，调用方据此**不判定降级**
 *   （没皮肤系统 ≠ 皮肤系统坏了，两回事）。
 *
 * why 读 `disabled` **属性**而不是 CSS 选择器 `style[data-srf-theme]:not([disabled])`：
 *   theme-controller 切皮肤走的是 `node.disabled = true`（IDL 属性），
 *   而在 Chromium 上这个赋值**不反射成同名 content attribute**（实测 hasAttribute('disabled') 仍为 false）——
 *   于是 `:not([disabled])` 会把两张表都算成"启用"，永远读到第一张（切了也像没切）。
 *   读 IDL 属性才是控制器真正写的那一位。
 *   why 用 `!node.disabled` 而不是 `node.disabled === false`：jsdom 根本没实现
 *   HTMLStyleElement.disabled（读出来是 undefined），严格比较会把"启用"误判成"没有可读的表"。
 */
function readActiveThemeId(): 'default' | 'pixel' | null {
  const nodes = Array.from(document.querySelectorAll<HTMLStyleElement>('style[data-srf-theme]'));
  const active = nodes.find((node) => !node.disabled);
  const id = active?.getAttribute('data-srf-theme');
  if (id === 'pixel') return 'pixel';
  if (id === 'default') return 'default';
  return null;
}

/**
 * 工厂：注册 `<strat-command-panel>`。
 * 幂等（与 defineStratButton 同约定）：重复 register 返回已注册构造器，不抛错。
 */
export function defineCommandPanel(): typeof HTMLElement {
  if (customElements.get(COMMAND_PANEL_TAG)) {
    return customElements.get(COMMAND_PANEL_TAG) as unknown as typeof HTMLElement;
  }

  class CommandPanel extends HTMLElement implements StratCommandPanelElement {
    private _adapter: CommandPanelDeps | null = null;
    private _replay: ReplayController | null = null;
    private _query = '';
    private _draftTitle = '';
    /** 命令行回执（最后一次执行的结果 / 引导文案）。 */
    private _output = '';
    private _state: WorldState | null = null;
    private _lastSignature: string | null = null;
    private _unsubscribe: (() => void) | null = null;
    private _listenersBound = false;
    /** 提示词 composer（@since v3.9，task_144）：输入面的键位 / IME / 历史 / 长高都在那边。 */
    private _composer: PromptComposer | null = null;
    /** 宿主动作注销闭包（@since v3.9，task_150：⌘K 的「清空任务草稿」）。 */
    private _unregisterDraftAction: (() => void) | null = null;
    /**
     * 建队模式（@since task_1797429771733_1 · M2）：⌘K 的「一句话建队」点了之后，
     *   **下一句**输入按建队解析（不必再带「建 / 组队」这类词）。
     *   一次性：提交一次就复位（免得后面所有输入都被当成建队）。
     */
    private _teamMode = false;
    /**
     * 一句话建队的写面端口（G4 收敛 · task_1797523673479_7）：与看板向导同一个契约。
     * 缺省 = null ⇒ 如实说「建队服务未接入」，不假装能建。
     */
    private _teamPreview: TeamWizardPort | null = null;
    /**
     * 待确认的团队预览（G4 收敛）：预览是合同（确认前零写），
     *   所以预览与确认分两步；这张预览就是确认时要用的那一张。
     */
    private _teamPendingPreview: TeamWizardPreview | null = null;

    // —— 副驾工具栏瞬时态（@since task_222；端口为 null 时这些字段永远停在初值）——
    private _copilot: CopilotToolbarPort | null = null;
    /** driver 四态；初值 = 「在线、种类未知」，挂载后异步读数刷新（不闪一下「离线」）。 */
    private _driverState: CopilotDriverState = { kind: 'ready', agent: null };
    /** 最近一次读到的 driver 清单 / 副驾 CLI 种类（null = 读不到）。 */
    private _knownDrivers: readonly ProjectDriverState[] | null = null;
    private _knownAgentKind: string | null = null;
    /** 最近一次结果里的降级原因（下一次 mode==='session' 的结果清掉）。 */
    private _degradedReason: string | null = null;
    /** 读 driver 的在途标志 + 「读完后还要再读一次」标志（广播连发时合并成最多一对在途请求）。 */
    private _driverFetchInFlight = false;
    private _driverFetchDirty = false;
    /** 读取轮次号：断开 / 重新挂载 / 更新一轮读取 ⇒ 旧一轮的回读对不上号 ⇒ 丢弃。 */
    private _driverFetchSeq = 0;
    /** 交互序号：每次提交 / 取消 +1；回执到达时对不上号 ⇒ 丢弃（防串台）。 */
    private _copilotInteraction = 0;
    private _copilotBusy = false;
    private _copilotBusySince: number | null = null;
    /** 忙碌满 3 秒后发送按钮变「取消」。 */
    private _copilotCancelOffered = false;
    private _busyTickTimer: ReturnType<typeof setInterval> | null = null;
    private _cancelOfferTimer: ReturnType<typeof setTimeout> | null = null;
    /** 最近一条回执（收起后摘要仍留在行 2）+ 它的浮层是否展开 + 自动收起定时器。 */
    private _receipt: CopilotReceipt | null = null;
    private _receiptOpen = false;
    private _receiptTimer: ReturnType<typeof setTimeout> | null = null;
    /** 待确认队列：点「都不是」/ Esc 只是折叠成 chip，确认请求本身保留到被处理。 */
    private _pendingConfirmations: Array<{ readonly prompt: string; readonly receipt: Extract<CopilotReceipt, { kind: 'confirmation' }> }> = [];
    private _reclaimInFlight = false;

    // —— 属性面 ——
    get adapter(): CommandPanelDeps | null { return this._adapter; }
    set adapter(value: CommandPanelDeps | null) {
      this._adapter = value;
      this.bindAdapter();
      this.refresh();
    }

    get replay(): ReplayController | null { return this._replay; }
    set replay(value: ReplayController | null) { this._replay = value; }

    get teamPreview(): TeamWizardPort | null { return this._teamPreview; }
    set teamPreview(value: TeamWizardPort | null) { this._teamPreview = value; }

    get copilot(): CopilotToolbarPort | null { return this._copilot; }
    set copilot(value: CopilotToolbarPort | null) {
      const modeChanged = (value !== null) !== (this._copilot !== null);
      this._copilot = value;
      // 属性是样式开关：全部新样式都挂在 :host([data-copilot="on"]) 之下。
      if (value) this.setAttribute('data-copilot', 'on');
      else this.removeAttribute('data-copilot');
      if (!this.isConnected || !modeChanged) return;
      // 入 DOM 之后才切模式（非常规路径）：外壳按新模式重建，输入内容回填，再刷一遍副驾态。
      this.renderChrome();
      this._composer?.setValue(this._query);
      this._lastSignature = null;
      this.refresh();
      if (value) this.refreshCopilotState();
      else this.releaseCopilot();
    }

    get output(): string { return this._output; }

    get query(): string { return this._query; }
    set query(value: string) {
      this._query = value;
      // 外部回填（测试 / 组合根）也要同步到编辑区 —— 面板瞬时态与 DOM 只有一份真相。
      this._composer?.setValue(value);
      this.refresh();
    }

    get draftTitle(): string { return this._draftTitle; }
    set draftTitle(value: string) {
      this._draftTitle = value;
      // 草稿是**跨面共享**的事实（@since v3.9，task_150）：⌘K 面板的「派发任务」要拿到同一句。
      publishDraftTitle(value);
      this.refresh();
    }

    get lastState(): WorldState | null { return this._state; }

    get visibleCommandIds(): readonly PanelCommandId[] {
      return this.contextualCommands().map((c) => c.spec.id);
    }

    connectedCallback(): void {
      // 幂等：hot-reload / 反复挂卸会重复进入，必须能安全重建。
      if (!this.shadowRoot) this.attachShadow({ mode: 'open' });
      // 动效 token 注入文档根（幂等）——面板用的 --srf-motion-* 与其他组件同源同速。
      installMotionTokens();
      this.renderChrome();
      // 清签名强制首绘：挂载前 adapter setter 里那次 refresh 已经把签名记下了，
      // 而那时还没有 shadowRoot、列表根本没画 —— 不清掉的话这次 refresh 会被判重跳过，列表就空了。
      this._lastSignature = null;
      // 「已提交任务」事件（@since v3.6，task_112）：对话框建完任务后清标题草稿。
      // 挂在 document 上 —— 对话框与本面板是兄弟组件（互不持有引用，事件是唯一通道）。
      document.addEventListener(NEW_TASK_SUBMITTED_EVENT, this.onNewTaskSubmitted);
      // 「一句话建队」输入面（@since task_1797429771733_1 · M2）：⌘K 面板点了那一条 ⇒
      //   派 DOM 事件过来（纯 UI 动作，不落总线）—— 本面板接管下一句输入。
      document.addEventListener(TEAM_BUILDER_OPEN_EVENT, this.onTeamBuilderOpen);
      // 宿主动作（@since v3.9，task_150）：⌘K 面板的「清空任务草稿」走这条 ——
      //   草稿住在本面板里，别的面板只能**请求**清空，不能直接改本面板的私有态。
      this._unregisterDraftAction?.();
      this._unregisterDraftAction = registerAppAction('clear-draft', () => {
        this.setDraftTitle('');
      });
      this.bindAdapter();
      this.refresh();
      // 副驾工具栏（@since task_222）：挂载后先按同步读数（网关态）刷一遍，再异步取 driver / CLI 种类。
      if (this._copilot) this.refreshCopilotState();
    }

    disconnectedCallback(): void {
      // 资源必须可清理：不退订的话，反复挂卸会把订阅堆成 O(n)，且组件已不在文档里仍在收广播。
      this.releaseAdapter();
      document.removeEventListener(NEW_TASK_SUBMITTED_EVENT, this.onNewTaskSubmitted);
      document.removeEventListener(TEAM_BUILDER_OPEN_EVENT, this.onTeamBuilderOpen);
      // 宿主动作注销（动作表是全局单例 —— 不注销会留下一个「永远可用但点了没反应」的幽灵）。
      this._unregisterDraftAction?.();
      this._unregisterDraftAction = null;
      // composer 的监听同样必须摘（perf 硬约束：反复挂卸不累积监听器）。
      this._composer?.destroy();
      this._composer = null;
      // 副驾瞬时态一并清（在途请求的回执靠交互序号作废；定时器一个不留）。
      if (this._copilot) this.releaseCopilot();
      this._lastSignature = null;
    }

    refresh(): void {
      const signature = renderSignature(this._state, this._draftTitle, this._query);
      if (signature === this._lastSignature) return;
      this._lastSignature = signature;
      this.renderSections();
      this.renderOutput();
      // 任务条（@since v3.10，task_154）：可见性跟 composer 的内容走 —— 签名里带着 query，
      //   所以「输入变了 → 任务条该出现/该收起」这件事必然被这一行看到。
      this.renderTaskBar();
      // 行 2 的副驾状态行（@since task_222）：非副驾模式下是空操作（DOM 里没有那一行）。
      this.renderCopilotRow();
    }

    // —— 订阅生命周期 ——
    private bindAdapter(): void {
      if (!this.isConnected || !this._adapter || this._unsubscribe) return;
      this._unsubscribe = this._adapter.subscribe((state) => {
        this._state = state;
        this.refresh();
        // 副驾态随 WorldState 现算（@since task_222）：副本 / 探测结果不在渲染签名里，
        //   所以不走 refresh，单独刷 —— 非副驾模式下是空操作。
        if (this._copilot) this.refreshCopilotState();
      });
    }

    private releaseAdapter(): void {
      if (!this._unsubscribe) return;
      this._unsubscribe();
      this._unsubscribe = null;
    }

    // —— 命令派生（纯逻辑都在 catalog 里，这里只组装上下文）——
    private context(): CommandContext {
      return { state: this._state, draftTitle: this._draftTitle };
    }

    private contextualCommands(): ResolvedCommand[] {
      // 只有**命令模式**（`/` 开头）才拿输入筛命令；提示词模式（其余全部）**清单保持完整**。
      // why：输入框现在是「发消息」的框（@since v3.11，task_155）—— 一段几百字的提示词
      //   去模糊匹配命令名，结果一定是「一条都不剩」，命令条当场消失，用户连「发起任务」
      //   都点不到（154 的教训）。命令模式里筛是另一回事：用户正在找命令，筛它正是他要的。
      const filter = isCommandInput(this._query) ? this._query.trim().slice(1) : '';
      const commands = filterCommands(resolveCommands(this.context()), filter);
      // 主屏控制岛只放高频命令：皮肤切换收进顶栏 ⋯ / ⌘K / `/theme`，不再用两枚
      // 常驻按钮占版面。只过滤 strip 呈现，catalog 与默认面板仍保留完整功能。
      if (this.getAttribute('variant') !== 'strip') return commands;
      return commands.filter((command) =>
        command.spec.id !== 'theme.default' && command.spec.id !== 'theme.pixel');
    }

    /**
     * 输入面下方的引导语（@since v3.11，task_155）。
     *
     * 两种口径（对应两种输入语义）：
     *   · 命令模式（`/` 开头）→ 说清回车会发生什么（命中 / 缺参 / 非法参 / 没匹配）；
     *   · 提示词模式（其余全部）→ 说清「回车直接发起任务，标题由 Agent 生成」。
     *
     * why 提示词模式也给引导语：这块地儿原本是「搜索框搜不到东西」时的空态，
     *   现在输入框不再搜命令 —— 没有这句引导，用户会以为回车没反应。
     */
    private composerHintText(): string {
      const raw = this._query.trim();
      if (!isCommandInput(raw)) {
        return '回车直接发起任务 · 标题由 Agent 首轮回报生成';
      }
      const parsed = parseCliInput(raw.slice(1));
      switch (parsed.kind) {
        case 'matched': {
          const arg = parsed.arg.length > 0 ? ` ${parsed.arg}` : '';
          return `回车执行：${parsed.spec.name}${arg}`;
        }
        case 'missing-arg':
          return `回车执行前请补全参数：${parsed.spec.usage}`;
        case 'invalid-arg':
          return `「${parsed.arg}」不是 ${parsed.spec.name} 的合法参数。可选：${(parsed.spec.allowedArgs ?? []).join(' / ')}`;
        case 'unknown':
          return `没有匹配的命令「${parsed.input}」· 回车看可用命令清单`;
        case 'empty':
          return '以 / 开头走命令（如 /help）';
      }
    }

    /**
     * 点某条命令 → HudCommand → adapter.dispatch。
     * scope 一并传进来：同一个 id 在两个分组下入参不同（发起任务带指派对象 / 新建任务是草稿），
     * 用点击时携带的 scope 定位目录项，保证"点到的"与"构造出的"严格一致。
     * 构造不出来就什么都不发 —— 不发半截命令给 core。
     *
     * 例外（@since v3.6，task_112）：global 组的「新建任务」**不发命令**，改为打开新建任务对话框
     * （单任务 / 流水线 / 派发 / 取消 四选一）。selection 组的「发起任务」照旧直发 mission.create。
     */
    private runCommand(id: PanelCommandId, scope: CommandScope): void {
      if (!this._adapter) return;
      if (id === 'mission.create' && scope === 'global') {
        this.requestNewTaskDialog();
        return;
      }
      const spec = findCommandSpec(id, scope);
      if (!spec) return;
      const command: HudCommand | null = buildCommand(spec, this.context());
      if (!command) return;
      this._adapter.dispatch(command);
    }

    /**
     * 请求打开新建任务对话框（@since v3.6，task_112）。
     * 事件带标题（组合根据此预填对话框）；标题为空时什么都不做
     * —— 按钮此刻是禁用态，走不到这里；这里再挡一道是防「事件被外部伪造」。
     *
     * @since v3.6（task_113）显式标题：命令行 `mission <标题>` 把标题带过来，
     *   不经过草稿框（草稿框是"点按钮"那条路的入口，命令行不必先填它）。
     */
    private requestNewTaskDialog(explicitTitle?: string): void {
      const title = (explicitTitle ?? this._draftTitle).trim();
      if (title.length === 0) return;
      this.dispatchEvent(
        new CustomEvent(NEW_TASK_OPEN_EVENT, {
          bubbles: true,
          composed: true,
          detail: { title },
        })
      );
    }

    // —— 命令行（@since v3.6，task_113）——

    /**
     * 回车执行一行命令行。
     * 分支口径与注册表一致：命中 → 执行；参数缺失 / 非法 → 给用法提示；未命中 → 给可用命令清单。
     * why 未命中要给清单而不是一句拒绝：死功能报告里最刺眼的正是「没有匹配的命令」——
     *   用户照着提示词敲了一串，得到的只有一堵墙。给得出清单，才叫引导。
     *
     * @since v3.11（task_155）：这里**只管命令**。多行 / 长文本不再是「提示词」——
     *   提示词在提交那一刻就分流走了（onComposerSubmit → launchTask），不会进到这里。
     */
    private async runCli(raw: string): Promise<void> {
      const parsed = parseCliInput(raw);
      switch (parsed.kind) {
        case 'empty':
          this.setOutput(`请输入命令。\n可用命令：${cliUsageList()}`);
          return;
        case 'unknown':
          this.setOutput(cliUnknownText(parsed.input));
          return;
        case 'missing-arg':
          this.setOutput(cliUsageHint(parsed.spec));
          return;
        case 'invalid-arg':
          this.setOutput(
            `「${parsed.arg}」不是 ${parsed.spec.name} 的合法参数。可选：${(parsed.spec.allowedArgs ?? []).join(' / ')}`
          );
          return;
        case 'matched':
          await this.executeCli(parsed.spec, parsed.arg);
      }
    }

    /** 执行一条命中的命令。每条命令都必须**当场看得见效果**（看得见才算接上）。 */
    private async executeCli(spec: CliCommandSpec, arg: string): Promise<void> {
      switch (spec.id) {
        case 'mission': {
          const title = arg.trim();
          if (title.length === 0) {
            this.setOutput(cliUsageHint(spec));
            return;
          }
          // 草稿框同步成同一句：之后点「发起任务」也是这个标题（面板内不出现两份真相）。
          this.setDraftTitle(title);
          // 复用 task_112 的通路：派 DOM 事件，由组合根打开对话框（不重复实现派单逻辑）。
          this.requestNewTaskDialog(title);
          this.setOutput(`已打开新建任务对话框，标题已预填「${title}」`);
          this.clearQuery();
          return;
        }
        case 'move': {
          const request = parseAtlasMoveArguments(arg);
          if (!request) {
            this.setOutput(cliUsageHint(spec));
            return;
          }
          this.setOutput('正在移动 Agent…');
          const result = await requestAtlasAgentMove(this, request);
          if (result.ok) {
            this.setOutput(request.targetInstanceId === null
              ? `已把 ${request.unitId} 移回待分配区`
              : `已把 ${request.unitId} 加入 ${request.targetInstanceId}`);
            this.clearQuery();
          } else {
            this.setOutput(result.error ?? 'Agent 移动失败');
          }
          return;
        }
        case 'theme': {
          this.runThemeCommand(arg);
          return;
        }
        case 'settings': {
          if (!this._adapter) return;
          this._adapter.dispatch({ type: 'ui.navigate', screen: 'settings' });
          this.setOutput('已打开设置页');
          this.clearQuery();
          return;
        }
        case 'replay': {
          await this.runReplayCommand();
          return;
        }
        case 'help': {
          this.setOutput(cliHelpText());
          this.clearQuery();
          return;
        }
      }
    }

    /**
     * 提示词直发 → 发起任务（@since v3.11，task_155）。
     *
     * 口径：**回车即发起**。没有标题输入、没有确认弹窗、没有「再点一次发起」。
     *   标题由 Agent 在第一轮工作回报里生成并回写（任务单先占位「生成中…」——
     *   见 core/types.ts 的 MISSION_TITLE_PENDING 与 core/runtime 的立单逻辑）。
     *
     * why 直接派发而不是再开一次对话框：对话框是「四种发起方式」的选择器（单任务 / 流水线 /
     *   派发 / 取消），而提示词直发要的就是最直接的那一种 —— 派给一个人开始干活。
     *   再插一道确认，等于把用户已经说清楚的话再问一遍（主流 Agent 聊天框都不这么做）。
     *
     * 构造不出来（没有可承接的角色）→ 如实说清并**不派发半截命令**。
     */
    private launchTask(prompt: string): void {
      const command = buildLaunchTaskCommand(prompt, this._state);
      if (!command) {
        this.setOutput('当前没有可承接的角色 · 先新建一个角色再派活');
        return;
      }
      if (!this._adapter) {
        this.setOutput('命令通道没接上 · 这次没有派发出去');
        return;
      }
      this._adapter.dispatch(command);
      this.setOutput('已派发任务 · 标题待 Agent 首轮回报生成');
      this.clearQuery();
    }

    /**
     * `theme`：发 theme.set，切皮肤。
     * 降级判定看**皮肤有没有真的换掉**：命令只管发命令，皮肤没换就是 handler 没接上，
     * 那就说「皮肤系统接入中，请到设置页操作」—— 不假装切成功。
     */
    private runThemeCommand(arg: string): void {
      if (!this._adapter) return;
      const before = readActiveThemeId();
      // 不带参数 = 在两套之间切（当前是像素风就切回现代风，否则切像素风）。
      // 白名单只有 default/pixel（注册表已校验过参数），这里再收一次窄口径给契约。
      const target: 'default' | 'pixel' =
        arg.length > 0
          ? arg === 'pixel'
            ? 'pixel'
            : 'default'
          : before === 'pixel'
            ? 'default'
            : 'pixel';
      this._adapter.dispatch({ type: 'theme.set', themeId: target });
      const after = readActiveThemeId();
      if (before !== null && after !== target) {
        this.setOutput('皮肤系统接入中，请到设置页操作');
        return;
      }
      this.setOutput(
        `已切换到${target === 'pixel' ? '像素风' : '现代风'}（再敲一次 theme 切回去）`
      );
      this.clearQuery();
    }

    /**
     * `replay`：放今天的回放。
     * 网关不可用 / 今天没活儿 / 控制器没接上 —— 三种情况都给人话 + 重试指引，
     * 不给错误码也不给空白（回放读不到就是读不到，不编数据）。
     */
    private async runReplayCommand(): Promise<void> {
      const controller = this._replay;
      if (!controller) {
        this.setOutput('回放没接线：当前没有回放控制器（底栏回放条没挂上）。');
        return;
      }
      let state = controller.state;
      if (!state.loaded) {
        this.setOutput('正在读取今天的记录…');
        await controller.load();
        state = controller.state;
      }
      if (state.failed) {
        this.setOutput(
          '回放失败：回放服务没连上 —— 确认它已启动（npm run dev），再敲一次「replay」重试。'
        );
        return;
      }
      if (state.entries.length === 0) {
        this.setOutput('今天还没有任务记录 · 跑一条任务就有回放了（再敲一次「replay」重试）。');
        return;
      }
      controller.play();
      this.setOutput(`正在回放今天（${state.entries.length} 条记录）`);
      this.clearQuery();
    }

    /** 写回执（面板瞬时态；不进渲染签名 —— 它自己触发重绘）。 */
    private setOutput(text: string): void {
      this._output = text;
      this.renderOutput();
    }

    /** 命令执行成功后清空输入框：命令行跑完就该回到"待输入"状态（回执留在输出区）。 */
    private clearQuery(): void {
      this._query = '';
      // 走 composer（不是直接改 DOM）：编辑区的历史游标 / 高度状态得一起复位。
      this._composer?.clear();
      const input = this.shadowRoot?.querySelector('[data-role="query"]') as HTMLTextAreaElement | null;
      if (input) input.value = '';
      this.refresh();
    }

    /** 标题草稿同步（面板瞬时态 + draft-store 共享面是同一份，不留两份真相）。 */
    private setDraftTitle(title: string): void {
      this._draftTitle = title;
      // 共享面（@since v3.9，task_150）：⌘K 面板读到的是同一句草稿。
      publishDraftTitle(title);
      this.refresh();
    }

    /**
     * 对话框建完任务后的回调（@since v3.6，task_112）：清掉标题草稿。
     * 只在草稿**还是**刚提交的那句时才清 —— 用户若已经改写了标题，别把他的新字抹掉。
     * why 是箭头函数字段：它要当 document 的事件监听用（普通方法被摘下来当监听时 this 会指向 document）。
     */
    private readonly onNewTaskSubmitted = (event: Event): void => {
      const title = (event as CustomEvent<{ title?: string }>).detail?.title ?? '';
      if (title.length === 0 || title !== this._draftTitle.trim()) return;
      // 草稿与 composer 一起清（@since v3.11，task_155）。
      // why 一起清：标题草稿是 composer 首行的派生值 —— 只清草稿会让「按钮解禁依据」
      //   与「框里还着的字」分家（框里的字还在，草稿却没了 → 按钮又灰回去）。
      this._draftTitle = '';
      publishDraftTitle('');
      this._query = '';
      this._composer?.clear();
      const input = this.shadowRoot?.querySelector('[data-role="query"]') as HTMLTextAreaElement | null;
      if (input) input.value = '';
      this.refresh();
    };

    /**
     * ⌘K 的「一句话建队」点了（@since task_1797429771733_1 · M2）：进入**建队模式** ——
     *   下一句输入按建队解析（不必再带「建 / 组队」字样），并把焦点送回输入面。
     * why 是一次性：建完（或提交一次）就复位 —— 否则后面随口一句也会被当成建队请求。
     */
    private readonly onTeamBuilderOpen = (): void => {
      this._teamMode = true;
      this._composer?.focus();
      this.setOutput(
        '一句话建队：请写一句话，例如「帮我建一个三人开发队，负责前端」'
          + '\n（解析不出人数 / 职责时会如实回提示，不会瞎建）',
      );
    };

    // —— 渲染 ——
    private renderChrome(): void {
      const root = this.shadowRoot;
      if (!root) return;

      // 副驾工具栏（@since task_222）：**只在注入了端口时**才往外壳里加节点 / 属性。
      // 非副驾模式下这五个插值全是空串 ⇒ 模板产出与 task_222 之前逐字节相同（不变量：DOM 不变）。
      const copilot = this._copilot !== null;
      const copilotRecipient = copilot
        ? '<span class="copilot-recipient" data-role="copilot-recipient"></span>'
        : '';
      const copilotAttrs = copilot
        ? ` aria-label="对副驾说话" aria-describedby="${COPILOT_BADGE_ID}"`
        : '';
      const copilotSend = copilot
        ? '<button type="button" data-role="copilot-send" data-mode="send" aria-label="发送">发送</button>'
        : '';
      const copilotStatus = copilot
        ? `<div class="copilot-status" data-role="copilot-status" hidden>
            <span class="copilot-badge" data-role="driver-badge" data-state="ready" id="${COPILOT_BADGE_ID}"><span class="copilot-badge-text" data-role="driver-badge-text"></span></span>
            <span class="copilot-summary" data-role="copilot-summary"></span>
            <button type="button" class="copilot-chip" data-role="copilot-action" data-action="pending" hidden>待确认</button>
            <button type="button" class="copilot-chip" data-role="copilot-action" data-action="reclaim" hidden>收回</button>
          </div>`
        : '';

      root.innerHTML = `
        <style>
          ${MOTION_COMPONENT_CSS}
          :host { all: initial; }
          .panel {
            display: grid;
            gap: var(--srf-spacing-sm);
            padding: var(--srf-spacing-md);
            background: var(--srf-panel);
            /* 外圈宽度走 var（@since v3.8，task_135）：像素皮 = 1px 外实 + 1px 内衬线（双线），
               总厚度不变、**外框尺寸与现代皮一致**（布局骨架零变化）；
               现代皮拿不到本变量 → 兜底 var(--srf-border-width) = 原样零变化。 */
            border: var(--srf-outer-border-width, var(--srf-border-width)) solid var(--srf-border);
            border-radius: var(--srf-radius);
            /* 像素细节（@since v3.8，task_135）：双线边框（外实 + 内侧亮线）+ 四角角块
               （background 定位的 2×2 方块 = 直角缺角感）。
               why 都是「不占位」的绘制：inset 阴影画在边框内侧、background 不参与布局 ——
               外框尺寸一分不变。现代皮拿不到变量 → 什么都不画。 */
            box-shadow: var(--srf-double-shadow, var(--srf-shadow));
            background-image:
              linear-gradient(var(--srf-notch-color, transparent), var(--srf-notch-color, transparent)),
              linear-gradient(var(--srf-notch-color, transparent), var(--srf-notch-color, transparent)),
              linear-gradient(var(--srf-notch-color, transparent), var(--srf-notch-color, transparent)),
              linear-gradient(var(--srf-notch-color, transparent), var(--srf-notch-color, transparent));
            background-size: var(--srf-notch-size, 0px) var(--srf-notch-size, 0px);
            background-position: left top, right top, left bottom, right bottom;
            background-repeat: no-repeat;
            color: var(--srf-text);
            font-family: var(--srf-font-ui);
            font-size: var(--srf-font-size-md);
            line-height: var(--srf-line-height);
          }
          .head { display: flex; align-items: baseline; justify-content: space-between; gap: var(--srf-spacing-sm); }
          .title { font-size: var(--srf-font-size-lg); font-weight: var(--srf-font-weight-semibold); }
          .selection, .field-name, .group-name, .empty { color: var(--srf-text-muted); font-size: var(--srf-font-size-xs); }
          .notices, .sections, .group { display: grid; gap: var(--srf-spacing-xs); }
          .notice {
            padding: var(--srf-spacing-xs) var(--srf-spacing-sm);
            border-left: var(--srf-spacing-xxs) solid var(--srf-border-strong);
            border-radius: var(--srf-radius);
            background: var(--srf-panel-elevated);
            color: var(--srf-text-muted);
            font-size: var(--srf-font-size-sm);
          }
          .notice[data-level="warn"] { color: var(--srf-warn); border-left-color: var(--srf-warn); }
          .notice[data-level="error"] { color: var(--srf-danger); border-left-color: var(--srf-danger); }
          label.field { display: grid; gap: var(--srf-spacing-xs); }
          input {
            width: 100%;
            box-sizing: border-box;
            padding: var(--srf-spacing-sm);
            background: var(--srf-field);
            color: var(--srf-text);
            border: var(--srf-border-width) solid var(--srf-border);
            border-radius: var(--srf-radius);
            font-family: var(--srf-font-ui);
            font-size: var(--srf-font-size-sm);
            transition: border-color var(--srf-motion-hover), box-shadow var(--srf-motion-hover);
          }
          input:hover { border-color: var(--srf-border-strong); }
          input:focus-visible { outline: var(--srf-border-width) solid var(--srf-ring); outline-offset: var(--srf-spacing-xxs); }
          /* —— 任务条（@since v3.11，task_155：只读的在办任务条）——
             发起流程里不再有标题编辑环节 —— 标题是 **Agent 生成的**，用户只管看。
             所以这条从「发起前确认条」变成「在办任务条」：显示当前在办任务单的
             标题（先是占位「生成中…」，Agent 首轮回报后变成生成值）+ 相位。
             why 还留着它：标题是**看得见**的（占位 → 生成值的变化要有人看得见），
               而任务列表在别处 —— 这一条是「输入面旁边的即时回显」。 */
          .task-bar {
            display: flex;
            align-items: center;
            gap: var(--srf-spacing-xs);
            padding: var(--srf-spacing-xs) var(--srf-spacing-sm);
            /* border-box：紧凑形态里任务条是 flex-basis 100% 的一整行 —— content-box 会
               把内边距 + 边框算到 100% 之外（实测底栏横向溢出 11px）。 */
            box-sizing: border-box;
            background: var(--srf-panel-elevated);
            border: var(--srf-border-width) solid var(--srf-border-strong);
            border-radius: var(--srf-radius);
            color: var(--srf-text-muted);
            font-size: var(--srf-font-size-xs);
          }
          .task-bar[hidden] { display: none; }
          .task-bar-label { white-space: nowrap; }
          .task-bar-title {
            flex: 0 1 auto;
            min-width: 0;
            overflow: hidden;
            text-overflow: ellipsis;
            white-space: nowrap;
            color: var(--srf-text);
          }
          .task-bar-phase { color: var(--srf-text-muted); white-space: nowrap; }
          /* —— 提示词 composer（@since v3.9，task_144）——
             输入面重造：单行 <input> → 多行 <textarea>。
             ① 字号升到 md（14px）：提示词是产品本体，输入面不能比回执还小；
             ② 聚焦态描边 + 微光晕：用户原话「肉眼难辨」——聚焦时必须一眼看见它在哪；
             ③ resize:none + overflow 由 JS 控：高度只跟内容走，拖不动 = 布局不会失控；
             ④ pre-wrap + break-word：粘贴的长中文不撑出横向滚动条。 */
          textarea.composer {
            width: 100%;
            box-sizing: border-box;
            /* 纵向内边距压到 xs(4px)：控制岛的高度预算是 100px（硬验收），
               收起态这一行必须只占一行的高度（21+8+2 = 31px）。 */
            padding: var(--srf-spacing-xs) var(--srf-spacing-sm);
            background: var(--srf-field);
            color: var(--srf-text);
            border: var(--srf-border-width) solid var(--srf-border);
            border-radius: var(--srf-radius);
            font-family: var(--srf-font-ui);
            font-size: var(--srf-font-size-md);
            line-height: 1.5;
            resize: none;
            overflow-y: hidden;
            white-space: pre-wrap;
            word-break: break-word;
            overflow-wrap: anywhere;
            transition: border-color var(--srf-motion-hover), box-shadow var(--srf-motion-hover);
          }
          textarea.composer:hover { border-color: var(--srf-border-strong); }
          textarea.composer::placeholder { color: var(--srf-text-muted); }
          textarea.composer:focus {
            border-color: var(--srf-accent);
            outline: var(--srf-border-width) solid var(--srf-ring);
            outline-offset: var(--srf-spacing-xxs);
            box-shadow: 0 0 16px color-mix(in srgb, var(--srf-ring) 30%, transparent);
          }
          /* 降级动效：系统要「少动」时，composer 不做过渡（只留静态描边）。 */
          @media (prefers-reduced-motion: reduce) {
            textarea.composer { transition: none; }
          }
          .group-name { font-weight: var(--srf-font-weight-semibold); letter-spacing: 0.04em; }
          .empty { padding: var(--srf-spacing-md); text-align: center; border: var(--srf-border-width) dashed var(--srf-border); border-radius: var(--srf-radius); }
          /* 命令行回执区（@since v3.6）：贴着输入框的一行"终端输出"。
             why 不进 toast：命令就在眼前，回执也得在眼前。
             @since v3.9（task_144）：字号从 xs(11px) 升 sm(12px) —— 回执是命令的**结果**，
               11px 在深色底上几乎读不出来；长回执内部滚动，不把面板撑开。 */
          .output {
            padding: var(--srf-spacing-xs);
            color: var(--srf-text-muted);
            font-size: var(--srf-font-size-sm);
            line-height: var(--srf-line-height);
            border-left: var(--srf-spacing-xxs) solid var(--srf-border-strong);
            /* @since v3.9（task_145）：回执按 markdown 渲染 —— 容器不再自己 pre-wrap
               （markdown 是块级结构，块间换行会变成多余空行），段内换行由 .md-content p 负责。 */
            white-space: normal;
            max-height: 220px;
            overflow-y: auto;
          }
          .empty-hint { color: var(--srf-text-muted); font-size: var(--srf-font-size-xs); }
          button.command {
            display: grid;
            gap: var(--srf-spacing-xxs);
            width: 100%;
            text-align: left;
            padding: var(--srf-spacing-sm);
            background: var(--srf-panel-elevated);
            color: var(--srf-text);
            border: var(--srf-border-width) solid var(--srf-border);
            border-radius: var(--srf-radius);
            font-family: var(--srf-font-ui);
            font-size: var(--srf-font-size-sm);
            cursor: pointer;
            transition: background var(--srf-motion-hover), border-color var(--srf-motion-hover), color var(--srf-motion-hover),
              /* 列表项 hover 光标过渡（@since v3.8，task_138）：整行朝光标方向挪 2px ——
                 why 挪而不是只变色：变色只改颜色，挪动才「指向」那一行（长列表里眼睛更容易跟上）。 */
              transform var(--srf-motion-hover);
          }
          button.command:hover:not(:disabled) {
            border-color: var(--srf-border-strong);
            background: var(--srf-hover);
            transform: translateX(2px);
          }
          button.command:active:not(:disabled) {
            border-color: var(--srf-accent);
            background: var(--srf-hover-strong);
          }
          button.command:focus-visible { outline: var(--srf-border-width) solid var(--srf-ring); outline-offset: var(--srf-spacing-xxs); }
          button.command[data-primary="true"]:not(:disabled) { border-color: var(--srf-accent); color: var(--srf-accent); }
          button.command[data-selected="true"]:not(:disabled) {
            background: var(--srf-selected);
            border-color: var(--srf-accent);
            color: var(--srf-text);
          }
          button.command[data-selected="true"]:hover:not(:disabled),
          button.command[data-selected="true"]:active:not(:disabled) {
            background: var(--srf-selected);
            border-color: var(--srf-accent-hover);
            transform: none;
          }
          button.command[data-selected="true"] .cmd-hint,
          button.command:active:not(:disabled) .cmd-hint {
            color: var(--srf-text-muted-state, var(--srf-text-muted));
          }
          button.command:disabled { color: var(--srf-text-disabled); cursor: not-allowed; opacity: 0.65; }
          .cmd-label { font-weight: var(--srf-font-weight-semibold); }
          .cmd-hint { color: var(--srf-text-muted); font-size: var(--srf-font-size-xs); }
          button.command:disabled .cmd-hint { color: var(--srf-text-disabled); }
          /* —— 紧凑条形态（@since v3.4）：控制岛内的命令条 ——
             排版差异全部收在这里；命令清单、可用性判定与派发与完整形态完全一致。
             why 抬头与通知列表在紧凑形态下沉：控制岛的高度预算是 100px（硬验收），
             抬头 / 通知 / 两个输入框一行摆不下 —— 通知的「计数」仍由顶栏徽标承担。
             @since v3.9（task_144）：命令条改成**两行**（flex-wrap 换行，DOM 顺序不动）：
               第 1 行 = 提示词 composer（flex-basis 100% → 独占一行）；
               第 2 行 = 任务标题草稿 + 命令按钮横排 + 回执（沿用原口径）。
             why composer 单独占一行：它现在是「大段提示词」的入口，
               挤在横排里就只能是个几十像素的小缝（用户原话：肉眼难辨的小区域）。
             why 用 flex-wrap 而不是 grid-template-areas：
               **绝对定位的子元素在 grid 里以「网格区域」为包含块** ——
               多行回执浮层（left/right: 0 要铺满整行）会被关进那列几十像素宽的格子里，
               清单被压成一列一个字（实测 clientWidth=8px）。
               flex 容器没有这条规则：脱流浮层的包含块就是面板本身 → 铺满整行。 */
          :host([variant="strip"]) .panel {
            display: flex;
            flex-flow: row wrap;
            align-items: center;
            gap: var(--srf-spacing-xs) var(--srf-spacing-sm);
            padding: 0;
            background: transparent;
            border: none;
            border-radius: 0;
            overflow: visible;
            /* 定位上下文：多行回执 / 展开态 composer 浮在命令条上方时要相对本面板定位（不依赖宿主）。 */
            position: relative;
          }
          :host([variant="strip"]) .head,
          :host([variant="strip"]) .notices { display: none; }
          /* 单框合一后（@since v3.10，task_154）：紧凑形态里也只剩 composer 一个输入面 ——
             「任务标题」框已删（它的位置由任务条上的行内 chip 接替）。 */
          :host([variant="strip"]) label.field {
            display: flex;
            align-items: center;
            gap: var(--srf-spacing-xxs);
            flex: 0 0 auto;
            min-width: 0;
          }
          :host([variant="strip"]) .field-name { display: none; }
          /* 任务条：独占一行（basis 100%），紧跟在 composer 下面 ——
             控制岛高度预算 100px：composer 32px + 任务条 ~26px + 命令行 ~24px = 82px（够）。 */
          :host([variant="strip"]) .task-bar {
            flex: 0 0 100%;
            order: 0;
          }
          :host([variant="strip"]) .task-bar-title {
            max-width: 60%;
            font-size: var(--srf-font-size-xs);
          }
          /* composer：独占第 1 行（basis 100% → 后面的兄弟自动换行）。
             why 选择器写 label.field-composer：上面的 label.field 规则
             （display:flex / flex:0 0 auto）选择器更具体，不对齐就会被它压回去
             —— 实测 composer 被压成 0 宽，整条输入面消失。 */
          :host([variant="strip"]) label.field-composer {
            /* order:-1 → composer 排到最前，独占第 1 行（DOM 顺序不动，只改排版顺序）。
               why 不靠 basis 断行：草稿框在前会先占住第 1 行，composer 被挤到第 2 行、
               按钮被挤到第 3 行 —— 控制岛直接顶到 100px 上限（实测）。 */
            order: -1;
            flex: 0 0 100%;
            display: grid;
            position: static;
            /* 展开态（编辑区脱流浮起）时这一格不能塌 —— 否则控制岛会缩一下再弹回来。
               32px = 1 行（21px）+ 上下内边距（4+4）+ 边框（2）+ 余量。 */
            min-height: 32px;
          }
          /* 命令流：两个 scope 分组的按钮摊平成一条横排（group-name 在紧凑形态下沉）。 */
          :host([variant="strip"]) .sections {
            flex: 1 1 auto;
            display: flex;
            align-items: center;
            gap: var(--srf-spacing-xs);
            min-width: 0;
            overflow-x: auto;
            overflow-y: hidden;
            scrollbar-width: thin;
          }
          :host([variant="strip"]) .group { display: contents; }
          :host([variant="strip"]) .group-name { display: none; }
          :host([variant="strip"]) button.command {
            display: inline-flex;
            align-items: center;
            width: auto;
            flex: 0 0 auto;
            padding: 2px var(--srf-spacing-sm);
            font-size: var(--srf-font-size-xs);
            white-space: nowrap;
          }
          /* 副标题（作用对象 / 禁用原因）改挂按钮 title —— 悬停可见，不占行高。 */
          :host([variant="strip"]) .cmd-hint { display: none; }
          :host([variant="strip"]) .empty {
            padding: var(--srf-spacing-xs);
            font-size: var(--srf-font-size-xs);
          }
          /* 展开态 composer（@since v3.9，task_144）：脱流浮到命令条上方。
             why 不就地长高：控制岛的高度预算是 100px（硬验收），
               就地长高会把岛顶出屏幕（岛的 flex 是底对齐，溢出会往屏幕下跑）。
             why 浮起时铺满整行：提示词要能铺开写，缩在一条缝里等于没升级。 */
          :host([variant="strip"]) textarea.composer[data-expanded="true"] {
            position: absolute;
            left: 0;
            right: 0;
            bottom: calc(100% + 4px);
            z-index: ${zVar('localTop')};
            background: var(--srf-panel);
            border-color: var(--srf-border-strong);
            box-shadow: var(--srf-shadow);
          }
          /* 回执区在紧凑形态下压成行内窄条（不撑高控制岛：1 行 + 横向滚动）。
             why 不换行：控制岛的高度预算是 100px（硬验收），回执再高就把时间轴挤没了。 */
          :host([variant="strip"]) .output {
            flex: 0 1 auto;
            max-width: 300px;
            padding: 0 var(--srf-spacing-xs);
            border-left: none;
            white-space: nowrap;
            overflow-x: auto;
            overflow-y: hidden;
            max-height: none;
          }
          /* 多行回执（help 清单 / 未匹配清单）：浮到命令条上方、完整可读。
             why 浮层而不是就地换行：就地换行会把控制岛撑高（岛高 100px 是硬验收），
               剩下的行照样被裁成一行 —— 裁掉等于没反馈（复测 P2「help 零反馈」的真正成因：
               清单在 DOM 里，但用户眼前只有第一行的一截）。
             why 只对多行回执浮层：单行回执（已切换到像素风…）仍是行内窄条，观感不动。 */
          :host([variant="strip"]) .output[data-multiline="true"] {
            position: absolute;
            left: 0;
            right: 0;
            bottom: calc(100% + 4px);
            max-width: none;
            max-height: 160px;
            padding: var(--srf-spacing-xs);
            white-space: normal;
            overflow-x: hidden;
            overflow-y: auto;
            background: var(--srf-panel);
            border: var(--srf-border-width) solid var(--srf-border);
            border-radius: var(--srf-radius);
            z-index: ${zVar('localMid')};
          }
          :host([variant="strip"]) .empty-hint { white-space: nowrap; }
          /* —— 副驾工具栏（@since task_222）：底栏并入副驾入口 ——
             全部挂在 :host([data-copilot="on"]) 之下：没注入副驾端口 ⇒ 这些规则一条都匹配不到，
             非副驾模式的 DOM / 文案 / 样式与 task_222 之前逐字相同（不变量）。
             高度纪律：行 1 仍是 31（外壳 = 原 textarea 一行的高度，用令牌算）、行 2 仍是 22、行距仍是 6。
             颜色只用现有语义令牌（accent / success / danger / text / muted / border / panel），不新造。 */
          /* 行 1 外壳：边框 / 背景 / 圆角从 textarea 挪到 label 上（令牌原样搬过来）。 */
          :host([data-copilot="on"]) label.field-composer {
            display: flex;
            align-items: center;
            gap: var(--srf-spacing-xs);
            box-sizing: border-box;
            /* 高度**不在这儿写**（@since task_222 R2）：外壳就是 label.field-composer，
               行高由既有规则 :host([variant="strip"]) label.field-composer { min-height: 32px } 决定。
               why 曾经在这儿写过一个更小的最小高度（31px）：它把命令面板压矮 1px（86.4 vs 87.4），
               当日回放时间轴随之整体下移 1px —— 副驾模式不该让底栏动。 */
            padding: 0 0 0 var(--srf-spacing-sm);
            background: var(--srf-bg);
            border: var(--srf-border-width) solid var(--srf-border);
            border-radius: var(--srf-radius);
            transition: border-color var(--srf-motion-hover), box-shadow var(--srf-motion-hover);
          }
          :host([data-copilot="on"]) label.field-composer:hover { border-color: var(--srf-border-strong); }
          /* 聚焦态描边 + 微光晕也搬到外壳上（textarea 自己的描边已透明）。 */
          :host([data-copilot="on"]) label.field-composer:focus-within {
            border-color: var(--srf-accent);
            box-shadow:
              0 0 0 2px color-mix(in srgb, var(--srf-accent) 45%, transparent),
              0 0 16px color-mix(in srgb, var(--srf-accent) 30%, transparent);
          }
          @media (prefers-reduced-motion: reduce) {
            :host([data-copilot="on"]) label.field-composer { transition: none; }
          }
          /* 原来的「命令 / 提示词」字段名让位给收件人徽标（读屏靠 textarea 的 aria-label）。 */
          :host([data-copilot="on"]) label.field-composer .field-name { display: none; }
          /* 编辑区：自身去边框去背景（外壳画框），flex 铺满收件人与发送按钮之间。
             纵向内边距让出边框的宽度（边框透明但仍占位）⇒ 一行的高度仍是 21+8+2 = 31 不变。 */
          :host([data-copilot="on"]) textarea.composer {
            flex: 1 1 auto;
            min-width: 0;
            padding: calc(var(--srf-spacing-xs) - var(--srf-border-width)) var(--srf-spacing-xxs);
            border-color: transparent;
            background: transparent;
            box-shadow: none;
          }
          /* 浮起的编辑区（多行展开态）自己带框：横向内边距还原成非副驾模式的值。 */
          :host([data-copilot="on"])[variant="strip"] textarea.composer[data-expanded="true"] {
            padding-left: var(--srf-spacing-sm);
            padding-right: var(--srf-spacing-sm);
          }
          /* 收件人徽标：高 20、min-width 40、不可点、只有 title。 */
          :host([data-copilot="on"]) [data-role="copilot-recipient"] {
            flex: 0 0 auto;
            box-sizing: border-box;
            min-width: 40px;
            height: 20px;
            display: inline-flex;
            align-items: center;
            justify-content: center;
            padding: 0 var(--srf-spacing-xs);
            border: var(--srf-border-width) solid var(--srf-border);
            border-radius: var(--srf-radius);
            background: var(--srf-panel-elevated);
            color: var(--srf-text-muted);
            font-size: var(--srf-font-size-xs);
            white-space: nowrap;
            user-select: none;
          }
          /* 发送 / 发送中 / 取消：宽 56，与外壳共用上下两条边（负外边距 = 外壳边框宽度）⇒ 满行高、贴右壁。 */
          :host([data-copilot="on"]) [data-role="copilot-send"] {
            flex: 0 0 56px;
            align-self: stretch;
            box-sizing: border-box;
            width: 56px;
            margin: calc(-1 * var(--srf-border-width)) 0;
            padding: 0;
            border: var(--srf-border-width) solid var(--srf-accent);
            border-radius: 0 var(--srf-radius) var(--srf-radius) 0;
            background: transparent;
            color: var(--srf-accent);
            font-family: var(--srf-font-ui);
            font-size: var(--srf-font-size-sm);
            cursor: pointer;
            white-space: nowrap;
            transition: background var(--srf-motion-hover), border-color var(--srf-motion-hover), color var(--srf-motion-hover);
          }
          :host([data-copilot="on"]) [data-role="copilot-send"]:hover:not(:disabled) { background: var(--srf-panel-elevated); }
          :host([data-copilot="on"]) [data-role="copilot-send"]:focus-visible {
            outline: var(--srf-border-width) solid var(--srf-accent);
            outline-offset: calc(-2 * var(--srf-border-width));
          }
          /* 忙碌（禁用）= 灰；3 秒后变「取消」= 可点，描边加强。 */
          :host([data-copilot="on"]) [data-role="copilot-send"][data-mode="busy"],
          :host([data-copilot="on"]) [data-role="copilot-send"]:disabled {
            border-color: var(--srf-border);
            color: var(--srf-text-muted);
            cursor: not-allowed;
          }
          :host([data-copilot="on"]) [data-role="copilot-send"][data-mode="cancel"] {
            border-color: var(--srf-border-strong);
            color: var(--srf-text);
          }
          /* —— 行 2：副驾状态行（常驻；与任务条同一行位，二者不同时出现）——
             @since task_222 R2：状态行**恒显示**（driver 徽标是输入框的署名，四态常驻），
             「在办任务」的内容进摘要位 ⇒ 任务条在副驾模式下恒隐藏。 */
          :host([data-copilot="on"]) .copilot-status {
            flex: 0 0 100%;
            order: 0;
            display: flex;
            align-items: center;
            gap: var(--srf-spacing-xs);
            min-width: 0;
            box-sizing: border-box;
            /* 行高 = 任务条那一行的行高（@since task_222 R2）。
               why：副驾模式下行 2 的**内容**换了（任务条 → 状态行），但这一行的**高度**不能变 ——
               变一点点，整个命令面板就差那一点点，当日回放时间轴也跟着上下挪（底栏不能动）。
               算式与 .task-bar 同一套：文字行高(11×1.4=15.4) + 上下内边距(4+4) + 描边(1+1) = 25.4
               （1440 实测：任务条 25.4、命令面板 87.4 = 32 + 4 + 25.4 + 4 + 22）。 */
            height: calc(
              var(--srf-font-size-xs) * var(--srf-line-height, 1.4)
              + 2 * var(--srf-spacing-xs)
              + 2 * var(--srf-border-width)
            );
            /* why（@since task_222 R5）：R2 换掉任务条时漏了它的不透明底 —— M4 评审看到 RTS 画布的文字从第二行透出来贴住 chip，
               下面四条照 .task-bar 逐字抄回（底 / 描边 / 内边距同一套；徽标 / 摘要 22px 居中落在上下 4px 内边距之内，不压描边）。 */
            padding: var(--srf-spacing-xs) var(--srf-spacing-sm);
            background: var(--srf-panel-elevated);
            border: var(--srf-border-width) solid var(--srf-border-strong);
            border-radius: var(--srf-radius);
          }
          :host([data-copilot="on"]) .copilot-status[hidden] { display: none; }
          /* driver 徽标：高 22、max-width 136、药丸圆角、单行省略、不可点（只有 title）、左侧 6px 状态点。 */
          :host([data-copilot="on"]) .copilot-badge {
            flex: 0 0 auto;
            box-sizing: border-box;
            display: inline-flex;
            align-items: center;
            gap: var(--srf-spacing-xs);
            max-width: 136px;
            height: 22px;
            padding: 0 var(--srf-spacing-sm);
            border: var(--srf-border-width) solid var(--srf-border);
            border-radius: var(--srf-radius-pill);
            color: var(--srf-text);
            font-size: var(--srf-font-size-xs);
            white-space: nowrap;
          }
          :host([data-copilot="on"]) .copilot-badge::before {
            content: '';
            flex: 0 0 6px;
            width: 6px;
            height: 6px;
            box-sizing: border-box;
            border-radius: var(--srf-radius-pill);
            background: var(--srf-success);
          }
          :host([data-copilot="on"]) .copilot-badge-text { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
          /* 外部驱动 = 实心点 accent + 同色描边。 */
          :host([data-copilot="on"]) .copilot-badge[data-state="external"] { border-color: var(--srf-accent); }
          :host([data-copilot="on"]) .copilot-badge[data-state="external"]::before { background: var(--srf-accent); }
          /* 降级 = 空心点 + 虚线描边（muted）。 */
          :host([data-copilot="on"]) .copilot-badge[data-state="degraded"] {
            border-style: dashed;
            border-color: var(--srf-text-muted);
            color: var(--srf-text-muted);
          }
          :host([data-copilot="on"]) .copilot-badge[data-state="degraded"]::before {
            background: transparent;
            border: var(--srf-border-width) solid var(--srf-text-muted);
          }
          /* 离线 = 实心点 danger + 同色描边同色文字。 */
          :host([data-copilot="on"]) .copilot-badge[data-state="disconnected"] { border-color: var(--srf-danger); color: var(--srf-danger); }
          :host([data-copilot="on"]) .copilot-badge[data-state="disconnected"]::before { background: var(--srf-danger); }
          /* 摘要位：吃掉剩余宽度，单行省略（@since task_222 R2：固定单行高 22 —— 文本垂直居中，
             省略号由 CSS 出，不再被硬切；完整文本在 title 属性里）。 */
          :host([data-copilot="on"]) .copilot-summary {
            flex: 1 1 auto;
            min-width: 0;
            height: 22px;
            line-height: 22px;
            overflow: hidden;
            text-overflow: ellipsis;
            white-space: nowrap;
            color: var(--srf-text-muted);
            font-size: var(--srf-font-size-xs);
          }
          /* 动作 chip（收回 / 待确认 n）：高 22、max-width 64，仅在需要时出现。 */
          :host([data-copilot="on"]) .copilot-chip {
            flex: 0 0 auto;
            box-sizing: border-box;
            max-width: 64px;
            height: 22px;
            padding: 0 var(--srf-spacing-sm);
            overflow: hidden;
            text-overflow: ellipsis;
            white-space: nowrap;
            border: var(--srf-border-width) solid var(--srf-border-strong);
            border-radius: var(--srf-radius-pill);
            background: transparent;
            color: var(--srf-text);
            font-family: var(--srf-font-ui);
            font-size: var(--srf-font-size-xs);
            cursor: pointer;
          }
          :host([data-copilot="on"]) .copilot-chip[data-action="reclaim"] { border-color: var(--srf-accent); color: var(--srf-accent); }
          :host([data-copilot="on"]) .copilot-chip:hover:not(:disabled) { background: var(--srf-panel-elevated); }
          :host([data-copilot="on"]) .copilot-chip:focus-visible {
            outline: var(--srf-border-width) solid var(--srf-accent);
            outline-offset: var(--srf-spacing-xxs);
          }
          :host([data-copilot="on"]) .copilot-chip:disabled { color: var(--srf-text-muted); cursor: not-allowed; }
          /* —— 回执浮层：背景 panel-elevated、1px border、圆角 radius、max-height 124 + 内部滚动 —— */
          :host([data-copilot="on"]) [data-role="copilot-receipt"] {
            box-sizing: border-box;
            max-height: 124px;
            padding: var(--srf-spacing-xxs) var(--srf-spacing-sm);
            overflow-x: hidden;
            overflow-y: auto;
            background: var(--srf-panel-elevated);
            border: var(--srf-border-width) solid var(--srf-border);
            border-radius: var(--srf-radius);
            color: var(--srf-text);
            font-size: var(--srf-font-size-sm);
            line-height: var(--srf-line-height);
          }
          /* 定位照 .output[data-multiline="true"]（浮在面板上方），只把 bottom 改成 +35px：
             底边落在当日回放时间轴的上沿之上（设计稿 C1 的 y=773）；left/right 6px ⇒ 宽 = 面板宽 − 12。 */
          :host([data-copilot="on"])[variant="strip"] [data-role="copilot-receipt"] {
            position: absolute;
            left: 6px;
            right: 6px;
            bottom: calc(100% + 35px);
            z-index: ${zVar('localMid')};
          }
          @media (max-width: 720px) {
            :host([data-copilot="on"]) [data-role="copilot-receipt"] { max-height: 96px; }
            /* 窄屏让位（设计稿 E / G7 / G9）：发送按钮 56 → 48，徽标 max-width 136 → 116；输入框永不让位。 */
            :host([data-copilot="on"]) [data-role="copilot-send"] { flex-basis: 48px; width: 48px; }
            :host([data-copilot="on"]) .copilot-badge { max-width: 116px; }
            /* —— 窄屏把「发送」挪到输入框左边（@since task_222 R2）——
               why：640 宽时右下角小地图（x=422 起）盖住底栏右段，发送按钮放右端会被**完全遮住**
               （副驾的主操作在窄屏丢失）。挪到收件人徽标右边 ⇒ 落点 x≈65..113，稳稳在小地图左边。
               顺序用 order 排（DOM 顺序不动，只改排版顺序）：收件人(1) → 发送(2) → 输入框(3)。
               why 发送按钮改矮：它不再是贴着外壳右壁的「满行高」按钮，按钮改成 22px 的小药丸，
               贴着外壳上下居中（align-self: center）。 */
            :host([data-copilot="on"]) [data-role="copilot-recipient"] { order: 1; }
            :host([data-copilot="on"]) [data-role="copilot-send"] {
              order: 2;
              align-self: center;
              height: 22px;
              margin: 0;
              border-radius: var(--srf-radius);
            }
            :host([data-copilot="on"]) textarea.composer { order: 3; }
            /* —— 窄屏把状态行的两个动作 chip 挪到 driver 徽标右边（@since task_222 R4）——
               why：640 宽时右下角小地图（x=422 起）盖住底栏右段，chip 排在行尾（摘要位之后）
               会被**完全遮住**（外部驱动时「待确认 n」「收回」在窄屏点不到）。挪到徽标右边
               ⇒ chip 落点 x≈121 起，在小地图左边；摘要位吃剩余宽度，仍在自己的盒子里单行省略。
               顺序用 order 排（DOM 顺序不动，只改排版顺序）：徽标(1) → chip(2) → 摘要位(3)，
               两个 chip 同 order 按 DOM 顺序排（pending 在前、reclaim 在后）；1440 下无此规则，顺序不变。 */
            :host([data-copilot="on"]) [data-role="driver-badge"] { order: 1; }
            /* chip 不能放在会被小地图盖住的行尾位置：挪到徽标右边（小地图盖住底栏右段，动作必须落在可见段）。 */
            :host([data-copilot="on"]) [data-role="copilot-action"] { order: 2; }
            /* 摘要位垫底吃剩余宽度：chip 占徽标右边的可见段，摘要文本可省略（信息可截断，动作不可被遮）。 */
            :host([data-copilot="on"]) [data-role="copilot-summary"] { order: 3; }
          }
          /* 拒绝 = danger 描边。 */
          :host([data-copilot="on"]) [data-role="copilot-receipt"][data-kind="rejected"] { border-color: var(--srf-danger); }
          :host([data-copilot="on"]) .copilot-receipt-head { display: flex; align-items: center; justify-content: space-between; gap: var(--srf-spacing-sm); }
          :host([data-copilot="on"]) .copilot-receipt-title {
            flex: 1 1 auto;
            min-width: 0;
            overflow: hidden;
            text-overflow: ellipsis;
            white-space: nowrap;
            font-weight: var(--srf-font-weight-semibold);
          }
          :host([data-copilot="on"]) .copilot-receipt-close {
            flex: 0 0 auto;
            box-sizing: border-box;
            width: 22px;
            height: 22px;
            padding: 0;
            border: var(--srf-border-width) solid var(--srf-border);
            border-radius: var(--srf-radius);
            background: transparent;
            color: var(--srf-text-muted);
            font-family: var(--srf-font-ui);
            font-size: var(--srf-font-size-sm);
            line-height: 1;
            cursor: pointer;
          }
          :host([data-copilot="on"]) .copilot-receipt-close:hover { border-color: var(--srf-border-strong); color: var(--srf-text); }
          /* 直答正文：纯文本，最多 4 行；展开态解除行数限制（改由浮层的 max-height 滚动兜底）。 */
          :host([data-copilot="on"]) .copilot-receipt-body {
            margin-top: var(--srf-spacing-xxs);
            white-space: pre-wrap;
            word-break: break-word;
            overflow-wrap: anywhere;
            display: -webkit-box;
            -webkit-box-orient: vertical;
            -webkit-line-clamp: 4;
            overflow: hidden;
          }
          :host([data-copilot="on"]) .copilot-receipt-body[data-expanded="true"] {
            display: block;
            -webkit-line-clamp: none;
            overflow: visible;
          }
          :host([data-copilot="on"]) .copilot-receipt-toggle {
            margin-top: var(--srf-spacing-xxs);
            padding: 0;
            border: none;
            background: transparent;
            color: var(--srf-accent);
            font-family: var(--srf-font-ui);
            font-size: var(--srf-font-size-sm);
            cursor: pointer;
          }
          /* 已派单：每段一行 = 段标题（省略）+ 状态 chip。 */
          :host([data-copilot="on"]) .copilot-segments { display: grid; gap: var(--srf-spacing-xxs); margin-top: var(--srf-spacing-xxs); }
          :host([data-copilot="on"]) .copilot-segment { display: flex; align-items: center; gap: var(--srf-spacing-sm); height: 22px; }
          :host([data-copilot="on"]) .copilot-segment-title {
            flex: 1 1 auto;
            min-width: 0;
            overflow: hidden;
            text-overflow: ellipsis;
            white-space: nowrap;
            color: var(--srf-text-muted);
          }
          :host([data-copilot="on"]) .copilot-segment-status {
            flex: 0 0 auto;
            padding: 0 var(--srf-spacing-xs);
            border: var(--srf-border-width) solid var(--srf-border);
            border-radius: var(--srf-radius-pill);
            color: var(--srf-text);
            font-size: var(--srf-font-size-xs);
            line-height: var(--srf-line-height);
          }
          :host([data-copilot="on"]) .copilot-segment-more { color: var(--srf-text-muted); font-size: var(--srf-font-size-xs); }
          /* 需要你确认：问题文本 + 候选按钮（≥44×28）+ 末尾次要按钮「都不是」。 */
          :host([data-copilot="on"]) .copilot-receipt-question {
            margin-top: var(--srf-spacing-xxs);
            white-space: pre-wrap;
            word-break: break-word;
          }
          :host([data-copilot="on"]) .copilot-candidates { display: flex; flex-wrap: wrap; gap: var(--srf-spacing-xs); margin-top: var(--srf-spacing-xs); }
          :host([data-copilot="on"]) [data-role="copilot-candidate"],
          :host([data-copilot="on"]) [data-role="copilot-dismiss"] {
            box-sizing: border-box;
            min-width: 44px;
            height: 28px;
            padding: 0 var(--srf-spacing-sm);
            border: var(--srf-border-width) solid var(--srf-border-strong);
            border-radius: var(--srf-radius);
            background: var(--srf-panel);
            color: var(--srf-text);
            font-family: var(--srf-font-ui);
            font-size: var(--srf-font-size-sm);
            cursor: pointer;
          }
          :host([data-copilot="on"]) [data-role="copilot-candidate"] { border-color: var(--srf-accent); color: var(--srf-accent); }
          :host([data-copilot="on"]) [data-role="copilot-candidate"]:hover:not(:disabled),
          :host([data-copilot="on"]) [data-role="copilot-dismiss"]:hover:not(:disabled) { background: var(--srf-panel-elevated); }
          :host([data-copilot="on"]) [data-role="copilot-candidate"]:disabled,
          :host([data-copilot="on"]) [data-role="copilot-dismiss"]:disabled { color: var(--srf-text-muted); cursor: not-allowed; }
          /* 单行回执（拒绝 / 一句话回执）：单行省略，全文在 title。 */
          :host([data-copilot="on"]) .copilot-receipt-line { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
          ${MARKDOWN_CSS}
        </style>
        <div class="panel ${MOTION_CLASS.enter}" part="panel">
          <div class="head">
            <span class="title">命令</span>
            <span class="selection" data-role="selection">未选中单位</span>
          </div>
          <div class="notices" data-role="notices"></div>
          <label class="field field-composer">
            <span class="field-name">命令 / 提示词</span>${copilotRecipient}
            <textarea
              class="composer"
              data-role="query"
              rows="1"
              spellcheck="false"
              title="Enter 提交 · Shift+Enter 换行 · ⌘Enter 总是提交 · ↑↓ 翻历史"
              placeholder="${copilot ? escapeHtml(copilotPlaceholder(this._driverState)) : '写点什么，回车直接派活（/ 开头走命令）…'}"${copilotAttrs}
            ></textarea>${copilotSend}
          </label>
          <div class="task-bar" data-role="task-bar" hidden>
            <span class="task-bar-label">在办任务</span>
            <span class="task-bar-title" data-role="task-bar-title"></span>
            <span class="task-bar-phase" data-role="task-bar-phase"></span>
          </div>${copilotStatus}
          <div class="sections" data-role="sections"></div>
          <div class="output ${MARKDOWN_CLASS}" data-role="output" hidden></div>
        </div>
      `;

      if (!this._listenersBound) {
        this._listenersBound = true;

        // 输入事件：只改瞬时态 + 重画列表。外壳（含编辑区）不重建，光标不丢。
        root.addEventListener('input', (ev: Event) => {
          const target = ev.target as HTMLInputElement | HTMLTextAreaElement | null;
          if (!target) return;
          if (target.dataset.role !== 'query') return;
          this._query = target.value;
          // 标题草稿（@since v3.11，task_155）：**提示词模式**下 composer 里敲的字实时派生出标题草稿 ——
          //   「新建任务 / 发起任务」按钮与 ⌘K 面板读的是同一句（draft-store 是唯一那份）。
          //   口径：首行、≤30 字（task_154 的 deriveTaskTitle）。
          // why 命令模式不派生：命令模式下用户敲的是**命令**不是标题；而且草稿会把输入原文
          //   塞进命令的副标题（hint），子序列匹配就永远自匹配 —— 命令清单会「怎么筛都剩一条」。
          this._draftTitle = isCommandInput(target.value) ? '' : deriveTaskTitle(target.value);
          publishDraftTitle(this._draftTitle);
          // 收件人徽标跟着输入翻（@since task_222）：`/` 开头临时变「命令」；非副驾模式下是空操作。
          this.renderCopilotRecipient();
          this.refresh();
        });

        // 命令点击：data-command / data-scope 上的目录项坐标 → HudCommand。
        root.addEventListener('click', (ev: Event) => {
          const target = ev.target as HTMLElement | null;
          const host = target?.closest?.('[data-command]') as HTMLElement | null;
          const id = host?.getAttribute('data-command');
          const scope = host?.getAttribute('data-scope');
          if (!id || !scope) return;
          this.runCommand(id as PanelCommandId, scope as CommandScope);
        });

        // 副驾工具栏的点击面（@since task_222）：发送 / 候选 / 都不是 / 收回 / 待确认 / 关闭 / 展开。
        // 监听器只绑一次（挂在 shadowRoot 上，外壳重建不用重绑）；非副驾模式下回调开头就返回。
        root.addEventListener('click', this.onCopilotClick);
        // Esc 先收浮层：**捕获阶段**在 shadowRoot 上拦下 ⇒ composer（目标阶段）的「Esc 清空」这一下不触发。
        root.addEventListener('keydown', this.onCopilotKeydown, true);
        // Esc 清空 / ↑↓ 翻历史改了编辑区的值却不发 input 事件：keyup 后把收件人徽标翻回来。
        root.addEventListener('keyup', this.onCopilotKeyup);
      }

      // 提示词 composer（@since v3.9，task_144）：键位（Enter / Shift+Enter / ⌘Enter / Esc）、
      //   IME 合成保护、↑↓ 历史导航、自动长高 —— 全在 prompt-composer 里。
      //   面板这一侧只接「原文」：拿去做命令解析 / 任务通路。
      // why 重建前先 destroy：反复挂卸时旧实例的监听还挂在旧节点上（内存 + 事件双泄漏）。
      this._composer?.destroy();
      this._composer = null;
      const composerEl = root.querySelector<HTMLTextAreaElement>('[data-role="query"]');
      if (composerEl) {
        this._composer = new PromptComposer(composerEl, {
          onSubmit: (raw) => { this.onComposerSubmit(raw); },
          // 提交闸只在副驾模式下注入（忙碌时不重复提交）；非副驾模式连选项都不传 = 既有行为逐字不变。
          ...(copilot ? { isEnabled: () => !this._copilotBusy } : {}),
        });
      }

      this.renderNotices();
      // 外壳重建后把副驾态（占位文案 / 徽标 / 收件人 / 按钮态）贴回去；非副驾模式下是空操作。
      this.renderCopilotChrome();
    }

    /**
     * composer 提交（@since v3.11，task_155 定稿）：**两种输入语义，就此分家**。
     *
     *   · `/` 开头 = **命令** → 去掉 `/` 走既有命令行通路（词表与行为一字未改）；
     *   · 其余一律 = **用户提示词** → 回车**直接发起任务**（无标题输入、无确认环节）。
     *
     * why 读编辑区当下的值而不是 this._query：输入事件与提交之间可能夹着粘贴等路径，
     *   以编辑区当下的值为准，别拿可能滞后的镜像。
     *
     * @since task_1797429771733_1（M2 · 一句话建队）：提示词语义**多一个分支** ——
     *   句子里是**建队意图**（「帮我建一个三人开发队，负责前端」）⇒ 走建队通路，
     *   不派任务。why 要这一支：指挥台只有一个输入框，非 `/` 的话默认语义是提示词；
     *   不认建队意图的话，一句建队请求会被当成提示词派成任务（队建不出来）。
     *   意图判定在 lib/team-builder.ts（动词短语白名单）；建队模式（⌘K 那条）也走这里。
     */
    private onComposerSubmit(raw: string): void {
      this._query = raw;
      const el = this.shadowRoot?.querySelector('[data-role="query"]');
      // 输入行微脉冲（@since v3.8，task_138）：提交那一下行轻轻弹一下 ——
      //   why 需要：回执可能延迟出现，先给一个「收到了」的即时反馈（120ms，不阻塞）。
      if (el) this.pulseInput(el as HTMLElement);
      const trimmed = raw.trim();
      if (trimmed.length === 0) {
        this.setOutput('写一句话就派活（/ 开头走命令，如 /help）');
        return;
      }
      if (isCommandInput(trimmed)) {
        void this.runCli(trimmed.slice(1));
        return;
      }
      // 一句话建队（M2）：建队模式（⌘K 点进来的）或句子里本来就是建队意图 ⇒ 走建队。
      //   建队模式**一次性**：提交一句就复位（免得后面随口一句也被当建队）。
      //   G4 收敛：待确认的预览 + 一句确认 ⇒ 走确认；否则生成新预览。
      if (this._teamPendingPreview && isTeamBuildConfirmPhrase(trimmed)) {
        void this.confirmTeamBuild();
        return;
      }
      if (this._teamMode || looksLikeTeamBuildRequest(trimmed)) {
        this._teamMode = false;
        this.runTeamBuild(trimmed);
        return;
      }
      // 副驾路由（@since task_222）：注入了端口且当前状态交给副驾 ⇒ 走副驾；
      // 否则（非副驾模式 / 离线）照旧 launchTask —— 既有直派行为一字不变。
      if (this._copilot && routesToCopilot(this._driverState)) {
        this.submitToCopilot(trimmed, { clearInput: true });
        return;
      }
      this.launchTask(trimmed);
    }

    /**
     * 一句话建队（M2 · task_1797429771733_1；G4 收敛 task_1797523673479_7）：
     * 一句话 ⇒ **团队预览（零写）** ⇒ 等用户显式确认 ⇒ 才建档 + 立任务。
     *
     * 落地面：**后端预览链**（与看板向导同一个端口 / 同一套端点）。
     *   队形 / 护栏 / 建档与立任务语义全部由后端那一份算（app/services/team-preview-service.ts），
     *   本面板**不造** character.create、**不造**护栏、**不造**队形
     *   —— G4 收敛前这里曾自己解析人数与职责并派 character.create（与向导各说一套）。
     *
     * 预览失败 ⇒ 原样透出后端的 message / suggestion，**什么都不写**（不瞎建）。
     */
    private runTeamBuild(request: string): void {
      const port = this._teamPreview;
      if (!port) {
        this.setOutput('建队服务未接入 · 这次没有建队');
        return;
      }
      const instanceId = scopeOf(this._state?.activeInstanceId ?? null);
      this.setOutput('正在生成团队预览…');
      void port.preview(request, instanceId).then((preview) => {
        this._teamPendingPreview = preview;
        this.setOutput(formatTeamPreviewSummary(preview));
        this.clearQuery();
      }).catch((error: unknown) => {
        this._teamPendingPreview = null;
        this.setOutput(formatTeamBuildError(error));
      });
    }

    /**
     * 确认建队（G4 收敛）：把刚才那张**预览**拿去确认 ⇒ 后端按 plannedCommands 逐字执行。
     *
     * why 确认者取预览里的 confirmedBy：后端要求三处一致
     *   （预览快照 / 请求里的 driverId / 执行时现读的活跃 driver），
     *   自己另找一个 driver 会被真拒（预览期快照 ≠ 现读）。
     */
    private async confirmTeamBuild(): Promise<void> {
      const port = this._teamPreview;
      const preview = this._teamPendingPreview;
      if (!port || !preview) {
        this.setOutput('没有待确认的团队预览 · 先写一句建队请求');
        return;
      }
      this._teamPendingPreview = null;
      this.setOutput('正在确认建队…');
      try {
        const result = await port.confirm(preview.previewId, {
          instanceId: preview.instanceId,
          driverId: preview.guardrails.confirmedBy,
          idempotencyKey: buildTeamWizardIdempotencyKey(preview.previewId, Date.now()),
        });
        this.setOutput(formatTeamConfirmSummary(result));
      } catch (error: unknown) {
        this.setOutput(formatTeamBuildError(error));
      }
    }

    /**
     * 输入行微脉冲（@since v3.8，task_138）：提交命令时给输入行一次 120ms 的轻弹。
     * why 要「摘类 → 强制回流 → 挂类」：同一元素重复挂同一个类不会重放动画，
     *   强制回流（读 offsetWidth）让浏览器重算样式，动画才会重新起跑。
     */
    private pulseInput(el: HTMLElement): void {
      el.classList.remove(MOTION_CLASS.pulse);
      void el.offsetWidth;
      el.classList.add(MOTION_CLASS.pulse);
      // 播完摘掉类：否则脉冲类会一直挂在元素上（fill: both 的终态是原样，不影响视觉，但要保持干净）。
      el.addEventListener(
        'animationend',
        () => {
          el.classList.remove(MOTION_CLASS.pulse);
        },
        { once: true },
      );
    }

    // —— 副驾工具栏（@since task_222）：以下全部只在注入了端口时才有事可做 ——


    /** 挂载后与每次 WorldState 广播后：按同步读数先刷一遍，再异步取 driver / CLI 种类。 */
    private refreshCopilotState(): void {
      this.applyDriverState();
      this.scheduleDriverRefresh();
    }

    /** 断开 / 切出副驾模式：在途请求作废、定时器清空、瞬时态复位（不许在断开后还改 DOM）。 */
    private releaseCopilot(): void {
      this._copilotInteraction += 1;
      this._driverFetchSeq += 1;
      this._copilotBusy = false;
      this._copilotBusySince = null;
      this._copilotCancelOffered = false;
      this._reclaimInFlight = false;
      this._driverFetchInFlight = false;
      this._driverFetchDirty = false;
      this._receiptOpen = false;
      this.stopBusyTimers();
      this.clearReceiptTimer();
    }

    /**
     * 拼 resolveCopilotDriverState 的输入：端口同步读网关态；instanceId / 探测行来自 WorldState。
     * why CLI「未安装」只认确认：探测行 status=not-installed ⇒ false；installed=true ⇒ true；
     *   超时 / 失败 / 找不到 ⇒ null（core 的口径：未知 ≠ 没装，不谎报）。
     */
    private resolveDriverInput(): CopilotDriverInput {
      const agentKind = this._knownAgentKind;
      const detected = agentKind === null
        ? undefined
        : this._state?.detectedAgents?.find((agent) => agent.kind === agentKind);
      let gateway: CopilotDriverInput['gateway'] = null;
      try {
        gateway = this._copilot?.gatewayState() ?? null;
      } catch {
        // 端口同步读抛了（组合根的实现坏了）：当「没接探测」走，不把异常带进广播链路拆掉别的面板
        gateway = null;
      }
      return {
        gateway,
        drivers: this._knownDrivers,
        instanceId: this._state?.activeInstanceId ?? null,
        copilotAgentKind: agentKind,
        copilotAgentInstalled: detected === undefined
          ? null
          : detected.status === 'not-installed' ? false : detected.installed ? true : null,
        degradedReason: this._degradedReason,
      };
    }

    /**
     * 重算 driver 四态并贴回 DOM：输入行（占位文案 / 徽标 / 收件人 / 输入框可用性 / 发送按钮）
     * 与行 2（「收回」chip 跟着 driver 态出现 / 消失）都要刷。
     */
    private applyDriverState(): void {
      if (!this._copilot) return;
      this._driverState = resolveCopilotDriverState(this.resolveDriverInput());
      this.renderCopilotChrome();
      this.renderCopilotRow();
    }

    /**
     * 安排一次 driver / CLI 种类读取。广播连发时合并：在途 ⇒ 只记一笔「读完再读一次」，
     * 任一时刻最多一对在途请求（core 每次状态变更都全量广播，不合并就是每次广播两个 HTTP）。
     */
    private scheduleDriverRefresh(): void {
      if (!this._copilot) return;
      // 网关离线时读口必然失败（状态已是 disconnected）⇒ 不白发请求；恢复在线后的下一次广播会补读。
      let offline = false;
      try {
        offline = this._copilot.gatewayState() === 'offline';
      } catch {
        offline = false;
      }
      if (offline) return;
      if (this._driverFetchInFlight) {
        this._driverFetchDirty = true;
        return;
      }
      void this.fetchDriverState();
    }

    /** 读 driver 清单与 CLI 种类（任一 reject ⇒ 当 null）；读回来时已断开 / 已被新一轮取代 ⇒ 丢弃。 */
    private async fetchDriverState(): Promise<void> {
      const port = this._copilot;
      if (!port) return;
      const seq = ++this._driverFetchSeq;
      this._driverFetchInFlight = true;
      this._driverFetchDirty = false;
      const [drivers, agentKind] = await Promise.all([
        settleOrNull(() => port.drivers()),
        settleOrNull(() => port.agentKind()),
      ]);
      if (seq !== this._driverFetchSeq) return;
      this._driverFetchInFlight = false;
      if (!this.isConnected || this._copilot !== port) return;
      this._knownDrivers = drivers;
      this._knownAgentKind = agentKind;
      this.applyDriverState();
      if (this._driverFetchDirty) {
        this._driverFetchDirty = false;
        void this.fetchDriverState();
      }
    }

    /** 把 driver 态贴到输入行：占位文案 / 输入框可用性（仅离线禁用）/ 收件人 / 徽标 / 发送按钮。 */
    private renderCopilotChrome(): void {
      const root = this.shadowRoot;
      if (!root || !this._copilot) return;
      const state = this._driverState;
      const input = root.querySelector<HTMLTextAreaElement>('[data-role="query"]');
      if (input) {
        input.placeholder = copilotPlaceholder(state);
        input.disabled = state.kind === 'disconnected';
        // 忙碌：readOnly 而不是 disabled（保留选中 / 复制 / 焦点，读屏不困惑）
        input.readOnly = this._copilotBusy;
        input.setAttribute('aria-busy', this._copilotBusy ? 'true' : 'false');
      }
      this.renderCopilotRecipient();
      const badge = root.querySelector<HTMLElement>('[data-role="driver-badge"]');
      if (badge) {
        badge.dataset.state = state.kind;
        badge.title = copilotBadgeTitle(state);
      }
      const badgeText = root.querySelector<HTMLElement>('[data-role="driver-badge-text"]');
      if (badgeText) badgeText.textContent = copilotBadgeText(state);
      this.renderCopilotSend();
    }

    /** 收件人徽标：`/` 开头临时变「命令」，否则按 driver 态。 */
    private renderCopilotRecipient(): void {
      const root = this.shadowRoot;
      if (!root || !this._copilot) return;
      const recipient = root.querySelector<HTMLElement>('[data-role="copilot-recipient"]');
      if (!recipient) return;
      // 读编辑区**当下**的值（不只是 _query 镜像）：命令跑完清空 / Esc 清空 / ↑↓ 翻历史都不经 input 事件，
      // 只看镜像的话徽标会停在「命令」不翻回来。
      const live = root.querySelector<HTMLTextAreaElement>('[data-role="query"]')?.value ?? this._query;
      recipient.textContent = isCommandInput(live) ? '命令' : copilotRecipientLabel(this._driverState);
    }

    /** 发送按钮三态：发送（离线时禁用）/ 发送中…（禁用）/ 取消（3 秒后可点）。 */
    private renderCopilotSend(): void {
      if (!this._copilot) return;
      const button = this.shadowRoot?.querySelector<HTMLButtonElement>('[data-role="copilot-send"]');
      if (!button) return;
      const mode = !this._copilotBusy ? 'send' : this._copilotCancelOffered ? 'cancel' : 'busy';
      const label = mode === 'send' ? '发送' : mode === 'busy' ? '发送中…' : '取消';
      button.dataset.mode = mode;
      button.textContent = label;
      button.setAttribute('aria-label', label);
      button.disabled = mode === 'busy' || (mode === 'send' && this._driverState.kind === 'disconnected');
    }

    /**
     * 行 2 的内容（@since task_222 R2：**状态行常驻**）。
     *
     * R1 是「任务条与状态行互斥」：有在办任务时状态行整行隐藏 ⇒ driver 徽标（输入框的署名，
     * 设计稿 D 表要求四态常驻）跟着消失 —— 有在办任务时用户看不到副驾是谁。
     * R2 把两者的内容并进**摘要位**（同一份数据源 currentMission()）：状态行恒显示，
     * 任务条在副驾模式下恒隐藏（它的内容已经在摘要位，不必再占一行）。
     * 优先级（设计稿「谁让位」）：忙碌 > 待确认 > 最近一条回执摘要 > 在办任务摘要 > 空。
     */
    private renderCopilotRow(): void {
      const root = this.shadowRoot;
      if (!root || !this._copilot) return;
      const row = root.querySelector<HTMLElement>('[data-role="copilot-status"]');
      if (!row) return;
      // 任务条先重算（副驾模式下它恒隐藏）。
      this.renderTaskBar();
      row.hidden = false;
      this.renderCopilotRecipient();
      this.renderCopilotSummary();
      const pendingChip = root.querySelector<HTMLButtonElement>(
        '[data-role="copilot-action"][data-action="pending"]'
      );
      if (pendingChip) {
        const label = `待确认 ${this._pendingConfirmations.length}`;
        pendingChip.hidden = this._pendingConfirmations.length === 0;
        pendingChip.textContent = label;
        pendingChip.setAttribute('aria-label', `${label}：重新展开副驾的确认请求`);
      }
      const reclaimChip = root.querySelector<HTMLButtonElement>(
        '[data-role="copilot-action"][data-action="reclaim"]'
      );
      if (reclaimChip) {
        reclaimChip.hidden = this._driverState.kind !== 'external';
        reclaimChip.disabled = this._reclaimInFlight;
      }
      // 忙碌时候选按钮不可点（点了也会被「忙碌不重复提交」挡掉，不如直接灰掉）。
      root
        .querySelectorAll<HTMLButtonElement>('[data-role="copilot-candidate"], [data-role="copilot-dismiss"]')
        .forEach((button) => { button.disabled = this._copilotBusy; });
    }

    /**
     * 摘要位文字（忙碌时带秒数，每秒由 ticker 单独刷这一格）。
     * @since task_222 R2：兜底链补上「待确认」与「在办任务摘要」——状态行常驻之后，
     *   摘要位是行 2 唯一会说话的地方（在办任务的内容从这里出）。
     */
    private renderCopilotSummary(): void {
      const summary = this.shadowRoot?.querySelector<HTMLElement>('[data-role="copilot-summary"]');
      if (!summary) return;
      const busySeconds = this._copilotBusy && this._copilotBusySince !== null
        ? Math.max(0, Math.floor((Date.now() - this._copilotBusySince) / COPILOT_BUSY_TICK_MS))
        : null;
      const mission = this.currentMission();
      const missionText = mission
        ? copilotMissionSummaryText({
          title: mission.title,
          phaseLabel: PHASE_LABELS[mission.phase] ?? mission.phase,
        })
        : null;
      const text = copilotSummaryText(this._receipt, busySeconds, {
        pendingCount: this._pendingConfirmations.length,
        mission: missionText,
      });
      summary.textContent = text;
      summary.title = text;
    }

    // —— 提交 / 忙碌 / 取消 ——

    /**
     * 走副驾：清空输入（新发一句话时）⇒ 忙碌态 ⇒ port.submit ⇒ 回执浮层 ⇒ 忙碌结束。
     * 交互序号防串台（照原 Atlas 页 _copilotInteraction 的做法）：取消 / 断开 / 新一轮都会让旧序号作废，
     * 旧请求的回执到达时对不上号 ⇒ 丢弃（请求本身不中止 —— 端口没有中止口）。
     */
    private submitToCopilot(
      text: string,
      options: { readonly confirmationId?: string; readonly clearInput: boolean }
    ): void {
      const port = this._copilot;
      if (!port || this._copilotBusy) return;
      const interaction = ++this._copilotInteraction;
      this._copilotBusy = true;
      this._copilotBusySince = Date.now();
      this._copilotCancelOffered = false;
      // 新一轮提交：旧浮层立即收掉（摘要位先让给忙碌态；「最近一条回执」留着，取消时它还在行 2）。
      this.dismissReceiptOverlay();
      if (options.clearInput) this.clearQuery();
      this.startBusyTimers(interaction);
      this.renderCopilotChrome();
      this.renderCopilotRow();
      void this.awaitCopilotSubmit(port, text, options.confirmationId, interaction);
    }

    private async awaitCopilotSubmit(
      port: CopilotToolbarPort,
      text: string,
      confirmationId: string | undefined,
      interaction: number
    ): Promise<void> {
      let outcome: AtlasCopilotSubmitResult;
      try {
        outcome = await port.submit(text, confirmationId);
      } catch (error) {
        if (!this.isConnected || interaction !== this._copilotInteraction) return;
        this.showReceipt(receiptFromError(error), text);
        this.endBusy(interaction);
        return;
      }
      if (!this.isConnected || interaction !== this._copilotInteraction) return;
      this.applyResultMetadata(outcome);
      this.showReceipt(receiptFromResult(outcome), text);
      this.endBusy(interaction);
    }

    /** 结果元数据 → 降级态：degraded=true 记下原因；下一次 mode==='session' 的结果清掉。 */
    private applyResultMetadata(result: AtlasCopilotSubmitResult): void {
      if (result.mode === 'session') this._degradedReason = null;
      else if (result.degraded === true) this._degradedReason = degradedReasonFromResult(result);
      this.applyDriverState();
    }

    private endBusy(interaction: number): void {
      if (interaction !== this._copilotInteraction) return;
      this._copilotBusy = false;
      this._copilotBusySince = null;
      this._copilotCancelOffered = false;
      this.stopBusyTimers();
      this.renderCopilotChrome();
      this.renderCopilotRow();
    }

    /** 取消：交互序号 +1 ⇒ 原请求的回执到达时对不上号 ⇒ 不覆盖浮层；浮层换成 notice「已取消」。 */
    private cancelCopilot(): void {
      if (!this._copilotBusy || !this._copilotCancelOffered) return;
      this._copilotInteraction += 1;
      this._copilotBusy = false;
      this._copilotBusySince = null;
      this._copilotCancelOffered = false;
      this.stopBusyTimers();
      this.showReceipt({ kind: 'notice', text: '已取消' });
      this.renderCopilotChrome();
    }

    private startBusyTimers(interaction: number): void {
      this.stopBusyTimers();
      this._busyTickTimer = setInterval(() => {
        if (!this._copilotBusy || interaction !== this._copilotInteraction) return;
        this.renderCopilotSummary();
      }, COPILOT_BUSY_TICK_MS);
      this._cancelOfferTimer = setTimeout(() => {
        this._cancelOfferTimer = null;
        if (!this.isConnected || !this._copilotBusy || interaction !== this._copilotInteraction) return;
        this._copilotCancelOffered = true;
        this.renderCopilotSend();
      }, COPILOT_CANCEL_OFFER_MS);
    }

    private stopBusyTimers(): void {
      if (this._busyTickTimer !== null) clearInterval(this._busyTickTimer);
      if (this._cancelOfferTimer !== null) clearTimeout(this._cancelOfferTimer);
      this._busyTickTimer = null;
      this._cancelOfferTimer = null;
    }

    /** 「发送」按钮：空闲 = 与回车同一条路（经 composer.submit：历史 / 闸门不另抄一份）；忙碌满 3 秒 = 取消。 */
    private onCopilotSendClick(): void {
      if (this._copilotBusy) {
        this.cancelCopilot();
        return;
      }
      if (this._driverState.kind === 'disconnected') return;
      this._composer?.submit();
    }

    // —— 回执浮层（任何时刻最多一个）——

    private showReceipt(receipt: CopilotReceipt, prompt = ''): void {
      this.clearReceiptTimer();
      this._receipt = receipt;
      if (receipt.kind === 'confirmation') this._pendingConfirmations.push({ prompt, receipt });
      this._receiptOpen = true;
      this.renderReceipt();
      if (receipt.kind === 'responded') this.syncReceiptToggle();
      this.renderCopilotRow();
      const ttl = RECEIPT_AUTO_COLLAPSE_MS[receipt.kind];
      if (ttl === null) return; // 待确认：不自动消失
      this._receiptTimer = setTimeout(() => {
        this._receiptTimer = null;
        this.collapseReceipt();
      }, ttl);
    }

    /** 收起 = 浮层移除、摘要进行 2（待确认的 chip 留在行 2，Esc 不能取消待确认）。 */
    private collapseReceipt(): void {
      if (!this._copilot) return;
      this.dismissReceiptOverlay();
      this.renderCopilotRow();
    }

    private dismissReceiptOverlay(): void {
      this.clearReceiptTimer();
      this._receiptOpen = false;
      this.renderReceipt();
    }

    private clearReceiptTimer(): void {
      if (this._receiptTimer !== null) clearTimeout(this._receiptTimer);
      this._receiptTimer = null;
    }

    /** 「待确认 n」chip：重新展开最近一条被折叠的确认浮层。 */
    private openPendingConfirmation(): void {
      const latest = this._pendingConfirmations[this._pendingConfirmations.length - 1];
      if (!latest) return;
      this.clearReceiptTimer();
      this._receipt = latest.receipt;
      this._receiptOpen = true;
      this.renderReceipt();
      this.renderCopilotRow();
    }

    /** 点候选：把刚才那句原文带上 requestId 再提交一次 ⇒ 新结果替换浮层（新一轮忙碌）。不清输入框。 */
    private onCopilotCandidateClick(receipt: Extract<CopilotReceipt, { kind: 'confirmation' }>): void {
      // 忙碌中不接新提交 —— 先判再出队，免得确认请求被白白丢掉（按钮此时也是灰的，这里再兜一道）
      if (this._copilotBusy) return;
      const index = this._pendingConfirmations.findIndex(
        (pending) => pending.receipt.requestId === receipt.requestId
      );
      if (index === -1) return;
      const [pending] = this._pendingConfirmations.splice(index, 1);
      if (!pending) return;
      this.submitToCopilot(pending.prompt, { confirmationId: receipt.requestId, clearInput: false });
    }

    /** 浮层：展开 = 建一个新节点挂在 .panel 末尾；收起 = 移除（live region 随节点一起走）。 */
    private renderReceipt(): void {
      const root = this.shadowRoot;
      if (!root || !this._copilot) return;
      root.querySelector('[data-role="copilot-receipt"]')?.remove();
      const receipt = this._receipt;
      const panel = root.querySelector<HTMLElement>('[part="panel"]');
      if (!receipt || !this._receiptOpen || !panel) return;
      panel.appendChild(this.buildReceipt(receipt));
    }

    private buildReceipt(receipt: CopilotReceipt): HTMLElement {
      const box = document.createElement('div');
      box.dataset.role = 'copilot-receipt';
      box.dataset.kind = receipt.kind;
      const alert = receipt.kind === 'rejected';
      box.setAttribute('role', alert ? 'alert' : 'status');
      box.setAttribute('aria-live', alert ? 'assertive' : 'polite');
      // 只播报新增内容，不整块重读（设计稿 F4）
      box.setAttribute('aria-atomic', 'false');
      switch (receipt.kind) {
        case 'responded': {
          box.appendChild(this.buildReceiptHead('副驾 · 直答', true));
          const body = makeEl('div', 'copilot-receipt-body');
          body.dataset.role = 'copilot-receipt-text';
          body.textContent = receipt.text;
          box.appendChild(body);
          const toggle = makeEl('button', 'copilot-receipt-toggle', '展开');
          toggle.type = 'button';
          toggle.dataset.role = 'copilot-receipt-toggle';
          toggle.setAttribute('aria-expanded', 'false');
          toggle.hidden = true;
          box.appendChild(toggle);
          return box;
        }
        case 'dispatched': {
          box.appendChild(this.buildReceiptHead(`副驾 · 已派单 ${receipt.count} 段`, true));
          const list = makeEl('div', 'copilot-segments');
          for (const segment of receipt.segments.slice(0, COPILOT_VISIBLE_SEGMENTS)) {
            const title = makeEl('span', 'copilot-segment-title', segment.title);
            title.title = segment.title;
            const row = makeEl('div', 'copilot-segment');
            row.append(title, makeEl('span', 'copilot-segment-status', segment.status));
            list.appendChild(row);
          }
          if (receipt.count > COPILOT_VISIBLE_SEGMENTS) {
            list.appendChild(
              makeEl('div', 'copilot-segment-more', `还有 ${receipt.count - COPILOT_VISIBLE_SEGMENTS} 段`)
            );
          }
          box.appendChild(list);
          return box;
        }
        case 'confirmation': {
          box.appendChild(this.buildReceiptHead('副驾 · 需要你确认', false));
          const question = makeEl('div', 'copilot-receipt-question', receipt.question);
          question.id = COPILOT_QUESTION_ID;
          const group = makeEl('div', 'copilot-candidates');
          group.setAttribute('role', 'group');
          group.setAttribute('aria-labelledby', COPILOT_QUESTION_ID);
          for (const candidate of receipt.candidates) {
            const button = makeEl('button', '', candidate.label);
            button.type = 'button';
            button.dataset.role = 'copilot-candidate';
            button.dataset.index = String(candidate.index);
            group.appendChild(button);
          }
          const dismiss = makeEl('button', '', '都不是');
          dismiss.type = 'button';
          dismiss.dataset.role = 'copilot-dismiss';
          group.appendChild(dismiss);
          box.append(question, group);
          return box;
        }
        case 'rejected': {
          const text = `✕ 副驾拒绝：${receipt.reason}`;
          const line = makeEl('span', 'copilot-receipt-line', text);
          line.title = text;
          box.appendChild(line);
          return box;
        }
        case 'notice':
          box.appendChild(makeEl('span', 'copilot-receipt-line', receipt.text));
          return box;
      }
    }

    private buildReceiptHead(title: string, closable: boolean): HTMLElement {
      const head = makeEl('div', 'copilot-receipt-head');
      head.appendChild(makeEl('span', 'copilot-receipt-title', title));
      if (closable) {
        const close = makeEl('button', 'copilot-receipt-close', '×');
        close.type = 'button';
        close.dataset.role = 'copilot-receipt-close';
        close.setAttribute('aria-label', '收起回执');
        head.appendChild(close);
      }
      return head;
    }

    /** 「展开 / 收起」只在 4 行 clamp 之后确实还有溢出时出现（入 DOM 后才量；jsdom 量不出布局 ⇒ 保持隐藏）。 */
    private syncReceiptToggle(): void {
      const root = this.shadowRoot;
      const body = root?.querySelector<HTMLElement>('[data-role="copilot-receipt-text"]');
      const toggle = root?.querySelector<HTMLButtonElement>('[data-role="copilot-receipt-toggle"]');
      if (!body || !toggle) return;
      const expanded = body.dataset.expanded === 'true';
      const overflow = body.scrollHeight > body.clientHeight + 1;
      toggle.hidden = !overflow && !expanded;
      toggle.textContent = expanded ? '收起' : '展开';
      toggle.setAttribute('aria-expanded', expanded ? 'true' : 'false');
    }

    private toggleReceiptExpand(): void {
      const body = this.shadowRoot?.querySelector<HTMLElement>('[data-role="copilot-receipt-text"]');
      if (!body) return;
      body.dataset.expanded = body.dataset.expanded === 'true' ? 'false' : 'true';
      this.syncReceiptToggle();
    }

    // —— 收回外部驱动 ——

    /** 「收回」：port.reclaim(instanceId) ⇒ 成功后立刻重读 driver（徽标翻回就绪靠真实读数）+ notice 回执。 */
    private async reclaimDriver(): Promise<void> {
      const port = this._copilot;
      const instanceId = this._state?.activeInstanceId;
      if (!port || instanceId === null || instanceId === undefined || this._reclaimInFlight) return;
      this._reclaimInFlight = true;
      this.renderCopilotRow();
      try {
        await port.reclaim(instanceId);
      } catch (error) {
        if (!this.isConnected || this._copilot !== port) return;
        const message = error instanceof Error ? error.message : String(error);
        this.showReceipt({ kind: 'notice', text: `收回失败：${clampCopilotText(message, COPILOT_ERROR_MAX_LENGTH)}` });
        return;
      } finally {
        this._reclaimInFlight = false;
        if (this.isConnected && this._copilot === port) this.renderCopilotRow();
      }
      if (!this.isConnected || this._copilot !== port) return;
      this.scheduleDriverRefresh();
      this.showReceipt({ kind: 'notice', text: '已收回副驾控制权' });
    }

    // —— 事件面（监听器挂在 shadowRoot 上，只绑一次；非副驾模式下一进来就返回）——

    private readonly onCopilotClick = (ev: Event): void => {
      if (this._copilot === null) return;
      const hit = (ev.target as HTMLElement | null)?.closest?.<HTMLElement>('[data-role]') ?? null;
      const role = hit?.dataset.role;
      if (role === 'copilot-send') this.onCopilotSendClick();
      else if (role === 'copilot-receipt-close') this.collapseReceipt();
      else if (role === 'copilot-receipt-toggle') this.toggleReceiptExpand();
      else if (role === 'copilot-dismiss') this.collapseReceipt();
      else if (role === 'copilot-candidate' && this._receipt?.kind === 'confirmation') {
        this.onCopilotCandidateClick(this._receipt);
      } else if (role === 'copilot-action' && hit !== null) {
        if (hit.dataset.action === 'reclaim') void this.reclaimDriver();
        else if (hit.dataset.action === 'pending') this.openPendingConfirmation();
      }
    };

    /** Esc 先收浮层：捕获阶段在 shadowRoot 上拦下 ⇒ composer（目标阶段）的「Esc 清空」这一下不触发。 */
    private readonly onCopilotKeydown = (ev: Event): void => {
      if (this._copilot === null || !this._receiptOpen) return;
      if ((ev as KeyboardEvent).key !== 'Escape') return;
      ev.preventDefault();
      ev.stopPropagation();
      this.collapseReceipt();
    };

    private readonly onCopilotKeyup = (): void => {
      if (this._copilot !== null) this.renderCopilotRecipient();
    };

    /**
     * 在办任务条渲染（@since v3.11，task_155）：**只读**的回显条。
     *
     * 显示当前在办任务单（最近一条非终态且已开工）的标题与相位：
     *   标题先是占位「生成中…」，Agent 首轮回报后变成生成的标题 —— 这一条就是那个变化的可见处。
     *
     * why 从 WorldState 现算而不是本地存：任务单真相在 core（铁律④：判断权在 core）。
     * 没有在办任务 → 整条收起（不留一条空条占位）。
     *
     * @since task_222：副驾模式下它是行 2 的**兜底** —— 忙碌 / 待确认 / 最近一条回执任一存在时
     *   让位给副驾状态行（优先级抢占）；非副驾模式下行为不变。
     * @since task_222 R2：副驾模式下**恒隐藏** —— 状态行常驻了，「在办任务」的内容进了摘要位，
     *   两处同时显示是同一句话说两遍；非副驾模式一行都不改（任务条照旧显示 / 无任务时收起）。
     */
    private renderTaskBar(): void {
      const root = this.shadowRoot;
      if (!root) return;
      const bar = root.querySelector<HTMLElement>('[data-role="task-bar"]');
      if (!bar) return;
      const mission = this.currentMission();
      bar.hidden = this._copilot !== null || mission === null;
      if (!mission) return;
      const title = root.querySelector<HTMLElement>('[data-role="task-bar-title"]');
      if (title) {
        title.textContent = mission.title;
        title.title = mission.title;
      }
      const phase = root.querySelector<HTMLElement>('[data-role="task-bar-phase"]');
      if (phase) phase.textContent = PHASE_LABELS[mission.phase] ?? mission.phase;
    }

    /**
     * 当前在办任务单（@since v3.11，task_155）：最近一条**非终态且已开工**的任务单。
     * 倒序找（后创建的更可能是用户刚发的那条 —— 与 command-catalog 的 findMissionFor 同一口径）。
     * @since mission_1796646958234_2：draft / pending 是排队，不能抢在真正的在办任务前面。
     */
    private currentMission(): MissionView | null {
      const missions = this._state?.missions ?? [];
      for (let i = missions.length - 1; i >= 0; i -= 1) {
        const mission = missions[i];
        if (
          !isTerminalPhase(mission.phase)
          && STARTED_MISSION_PHASES.includes(mission.phase)
        ) return mission;
      }
      return null;
    }

    private renderNotices(): void {
      const box = this.shadowRoot?.querySelector('[data-role="notices"]');
      if (!box) return;
      const notices = (this._state?.notices ?? []).slice(0, MAX_VISIBLE_NOTICES);
      box.innerHTML = notices
        .map(
          (n) =>
            `<div class="notice" data-level="${escapeHtml(n.level)}">${escapeHtml(n.text)}</div>`
        )
        .join('');
    }

    /**
     * 回执区（@since v3.6，task_113；@since v3.9 task_145 改走 markdown 管线）：
     * 回执含用户输入，走 marked → DOMPurify → innerHTML —— 已消毒，可整块赋值。
     */
    private renderOutput(): void {
      const box = this.shadowRoot?.querySelector<HTMLElement>('[data-role="output"]');
      if (!box) return;
      box.innerHTML = renderMarkdown(this._output);
      enhanceMarkdown(box);
      box.hidden = this._output.length === 0;
      // 多行回执（help 清单 / 未匹配清单）打个标记：紧凑形态据此把回执浮到命令条上方，
      // 而不是压成一行被裁掉 —— 裁掉 = 用户看不见 = 等于没反馈（复测 P2：help 静默）。
      box.setAttribute('data-multiline', this._output.includes('\n') ? 'true' : 'false');
    }

    private renderSections(): void {
      const root = this.shadowRoot;
      const box = root?.querySelector('[data-role="sections"]');
      if (!root || !box) return;

      const selectionLabel = root.querySelector('[data-role="selection"]');
      if (selectionLabel) selectionLabel.textContent = describeSelection(this._state);
      this.renderNotices();

      const { selection, global } = groupByScope(this.contextualCommands());

      const groups: Array<{ scope: CommandScope; items: ResolvedCommand[] }> = [
        { scope: 'selection', items: selection },
        { scope: 'global', items: global },
      ];

      // 命令清单 + 一行引导语（@since v3.11，task_155）。
      // why 引导语常驻（不再是「搜不到时的空态」）：输入框现在是发消息的框 ——
      //   「回车会发生什么」这句话必须一直看得见（提示词模式：回车直接派活；
      //   命令模式：回车执行哪条命令 / 缺什么参数）。
      // @since task_222：副驾模式下自由文本**不附**那句「回车直接发起任务 · 标题由 Agent 首轮回报生成」——
      //   它承诺的是直派，与副驾语义冲突（设计稿 B4.3），还占着按钮行尾部把命令按钮挤出首屏（G4）；
      //   这句话的信息量已由收件人徽标 + 占位文案承担。命令模式的引导照旧；非副驾模式两句都照旧。
      const copilotFreeText = this._copilot !== null && !isCommandInput(this._query.trim());
      const hintMarkup = copilotFreeText
        ? ''
        : `<div class="empty-hint" data-role="composer-hint">${escapeHtml(this.composerHintText())}</div>`;
      box.innerHTML =
        groups
          .filter((g) => g.items.length > 0)
          .map((g) => this.renderGroup(g.scope, g.items))
          .join('') + hintMarkup;
    }

    private renderGroup(scope: CommandScope, items: ResolvedCommand[]): string {
      const buttons = items.map((c) => this.renderCommand(c)).join('');
      return `
        <div class="group" part="group" data-scope="${scope}">
          <div class="group-name">${SECTION_LABELS[scope]}</div>
          ${buttons}
        </div>
      `;
    }

    private renderCommand(c: ResolvedCommand): string {
      const detail = c.enabled ? (c.hint ?? '') : (c.reason ?? '');
      const primary = c.spec.primary === true ? 'true' : 'false';
      return `
        <button
          type="button"
          class="command"
          data-command="${escapeHtml(c.spec.id)}"
          data-scope="${escapeHtml(c.spec.scope)}"
          data-primary="${primary}"
          data-enabled="${c.enabled ? 'true' : 'false'}"
          title="${escapeHtml(detail)}"
          ${c.enabled ? '' : 'disabled'}
        >
          <span class="cmd-label">${escapeHtml(c.spec.label)}</span>
          <span class="cmd-hint">${escapeHtml(detail)}</span>
        </button>
      `;
    }
  }

  customElements.define(COMMAND_PANEL_TAG, CommandPanel);
  return CommandPanel as unknown as typeof HTMLElement;
}

/**
 * 挂载工厂：本仓库面板的统一装配口径（与 main-screen / hello-loop-panel 一致）——
 *   建元素、注入 adapter、挂进容器，返回 unmount 闭包。
 * 选它而不是让调用方自己 createElement，是为了把"注册 + 注入 + 退订"三件事收在一处，
 *   调用方不必知道 custom element 的存在细节。
 *
 * @since v3.4（task_090）新增 options.variant：'strip' = 控制岛内的 1 行命令条（见文件头）。
 * @since v3.6（task_113）新增 options.replay：当日回放控制器 —— 命令行 `replay` 的落地面。
 *   缺省 = null → 该命令如实说"没接线"（不假装能放）。
 * @since task_222 新增 options.copilot：副驾工具栏端口 —— 有值时底栏成为副驾入口
 *   （入 DOM 前赋给元素并落 data-copilot="on"）；缺省 = null ⇒ 非副驾模式，行为逐字不变。
 * @since task_1797523673479_7（G4 收敛）新增 options.teamPreview：一句话建队的写面端口 ——
 *   与看板向导**同一个契约**（团队预览 → 确认建队）。
 *   缺省 = undefined ⇒ 用 HUD 边界层的 HTTP 适配器（bridge/team-preview-client.ts，
 *   与看板向导的缺省口径同源）；显式传 null ⇒ 本面板如实说「建队服务未接入」。
 */
export function mountCommandPanel(
  deps: CommandPanelDeps,
  host: HTMLElement,
  options: {
    readonly variant?: 'default' | 'strip';
    readonly replay?: ReplayController | null;
    readonly copilot?: CopilotToolbarPort | null;
    readonly teamPreview?: TeamWizardPort | null;
  } = {}
): () => void {
  defineCommandPanel();
  const element = document.createElement(COMMAND_PANEL_TAG) as StratCommandPanelElement;
  // 形态属性必须在入 DOM 前落定 —— connectedCallback 里的首绘要按形态建外壳。
  element.setAttribute('variant', options.variant ?? 'default');
  element.replay = options.replay ?? null;
  // 副驾端口同样在入 DOM 前注入：setter 落 data-copilot 属性，首绘就按副驾外壳建。
  element.copilot = options.copilot ?? null;
  // 建队写面端口：缺省走 HUD 边界层的 HTTP 适配器（与看板向导同一条链 ⇒ 两条入口同源）。
  element.teamPreview = options.teamPreview === undefined
    ? createTeamPreviewClient()
    : options.teamPreview;
  element.adapter = deps;
  host.appendChild(element);
  // 移除元素会触发 disconnectedCallback → 退订，订阅随之释放。
  return () => { element.remove(); };
}
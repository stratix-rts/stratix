/**
 * 主屏各面板的挂载与卸载。
 *
 * 这里只负责把 slot 与依赖接到既有面板工厂；顶栏事件和屏位路由留在各自模块。
 */
import type { WorldState } from '../../core/types';
import type { HudBusAdapter } from '../bridge/bus-adapter';
import type { GatewayLinkPort } from '../bridge/gateway-link-port';
import { createTeamPreviewClient } from '../bridge/team-preview-client';
import { mountBattlefieldApprovalTray } from '../components/battlefield-approval-tray/battlefield-approval-tray';
// 候选列举口的构造（@since task_1797434528762_10）：读口形状与 payload 上限收在一处。
import { createDemoCandidateLister } from '../components/demo-mode/demo-candidates';
// 演示态登记处（@since task_1797429806506_3）：候选任务的历史读口登记。
import {
  registerDemoCandidateLister,
} from '../components/demo-mode/demo-registry';
import { mountDayReplay } from '../components/replay/day-replay';
import type { ReplayController } from '../components/replay/replay-controller';
import type { TeamWizardPort } from '../components/team-wizard/team-wizard-port';
import { mountAgentPanel, type AgentPanelDeps } from '../panels/agent-panel';
import { mountCommandPanel } from '../panels/command-panel';
import type { CopilotToolbarPort } from '../panels/copilot-toolbar-model';
import { mountLogDrawer, LOG_DRAWER_TAG, type StratLogDrawerElement } from '../panels/log-drawer';
import type { NeedsYouReadPort } from '../panels/needs-you-catalog';
import { mountNeedsYouInbox } from '../panels/needs-you-inbox';
import type { PipelineFeedInput } from '../panels/pipeline-catalog';
import type { SessionHistoryPort } from '../panels/session-catalog';
import {
  mountSessionPanel,
  SESSION_PANEL_TAG,
  type StratSessionPanelElement,
} from '../panels/session-panel';
import type { TaskStatsProvider } from '../panels/task-assign-catalog';
import { mountTaskBoard } from '../panels/task-board';
import type { TaskBoardReadPort } from '../panels/task-board-catalog';
import { demoMode } from '../theme/demo-mode';

import { mountStatusScreen } from './status-screen';

export interface MainScreenPanelOptions {
  readonly taskStats?: TaskStatsProvider;
  readonly pipelines?: PipelineFeedInput;
  readonly sessionHistory?: SessionHistoryPort;
  readonly replayController: ReplayController | null;
  readonly gateway?: GatewayLinkPort | null;
  readonly taskBoard?: TaskBoardReadPort | null;
  /**
   * 一句话建队的写面端口（@since mission_1797444818877_8）。
   *
   * why 可注入：向导屏只认端口，不认识 HTTP —— 组合根若想换成自己的实现
   *   （或显式传 null 让向导如实说「服务未接入」），在这里注入即可，组件零改动。
   * 缺省（undefined）⇒ 用 HUD 边界层的 HTTP 适配器（bridge/team-preview-client.ts）。
   */
  readonly teamWizard?: TeamWizardPort | null;
  /** 副驾工具栏端口（@since task_222）：有值 ⇒ 底栏成为副驾入口；缺省 / null ⇒ 不是副驾入口。 */
  readonly copilot?: CopilotToolbarPort | null;
  /** 「需要你」收件箱读口（S3b-2，task_1796782912289_3）：有值 ⇒ 右栏披露条挂入口 + 槽位；缺省 / null ⇒ 不挂。 */
  readonly needsYou?: NeedsYouReadPort | null;
}

export interface MainScreenPanelMounts {
  readonly sessionPanelEl: StratSessionPanelElement | null;
  readonly drawerEl: StratLogDrawerElement | null;
  readonly unmount: () => void;
}

function currentAgentPanelState(state: WorldState): WorldState {
  if (!state.tasks) return state;
  return {
    ...state,
    tasks: state.tasks.filter((task) =>
      task.status === 'queued' || task.status === 'running' || task.status === 'awaiting_approval'),
  };
}

/** 挂载主屏常驻面板；返回公开元素句柄与一个幂等装配入口使用的统一卸载闭包。 */
export function mountMainScreenPanels(
  adapter: HudBusAdapter,
  rootEl: HTMLElement,
  options: MainScreenPanelOptions,
): MainScreenPanelMounts {
      // 演示态的候选任务读口（@since task_1797429806506_3 · R2 task_1797434528762_10 修形）：
      //   把任务看板那条「已完成 / 异常阻断」批量视图读口登记给演示面板 —— 演示要演的是**历史**
      //   终态任务，而 WorldState.tasks 只是在办队列（开机时里面一条终态任务都没有）。
      //   读口形状与 payload 上限（limit=5，实测 290KB/视图）收在 demo-candidates 里。
      //   读口失败不抛：拿不到历史就退回在办队列，实在没有就如实说「没有可演的」。
      const unregisterDemoCandidates = registerDemoCandidateLister(
        createDemoCandidateLister(options.taskBoard ?? null),
      );
      const statusHost = rootEl.querySelector<HTMLElement>('[data-role="status-screen"]');
      // 命令面板：唯一命令入口。注入同一个 adapter —— 与顶栏按钮共用一条派发通道，
      // 不给面板另开总线口子。必须在 rootEl.innerHTML 之后挂（容器节点得先存在）。
      // variant='strip'（@since v3.4，task_090）：控制岛形态 —— 1 行命令条，
      //   两个 scope 分组的按钮摊平成一条横向滚动行（其余命令滚动可达，一条不减）。
      // replay（@since v3.6，task_113）：当日回放控制器 —— 命令行 `replay` 的落地面；
      //   与回放条（mountDayReplay）共用**同一个**控制器实例（两处读数必须是同一份）。
      // copilot（@since task_222）：副驾工具栏端口 —— 有值时底栏成为副驾入口；不传 = 逐字不变。
      const panelHost = rootEl.querySelector<HTMLElement>('[data-role="command-panel"]');
      const unmountPanel = panelHost
        ? mountCommandPanel(adapter, panelHost, {
            variant: 'strip',
            replay: options.replayController,
            ...(options.copilot ? { copilot: options.copilot } : {}),
          })
        : null;

      // 当日回放条（@since v3.3，task_082）：底栏上沿的时间轴 scrubber。
      // 组件只被控制器驱动（它自己不读数据）；控制器由组合根注入（它才有读取口）。
      const replayHost = rootEl.querySelector<HTMLElement>('[data-role="replay"]');
      const unmountReplay = replayHost
        ? mountDayReplay(replayHost, { controller: options.replayController })
        : null;

      // 审批门清单（@since task_1797266284879_67 · mission_74）：战场级**常驻**待批入口。
      // 与 Agent 侧栏共用同一个 adapter（dispatch + subscribe 两条能力都是既有的）——
      // 命令走 core 既有 task.approve / task.reject，协议零新增。
      // 为什么不放进 agent-panel：那块只对**选中角色**生效（单角色、只一张卡），
      //   而战场级的待批清单要一屏看全 —— 两者互补，不是同一件事的两个入口。
      const approvalHost = rootEl.querySelector<HTMLElement>('[data-role="approval-tray"]');
      const unmountApprovalTray = approvalHost
        ? mountBattlefieldApprovalTray(
            {
              dispatch: (command) => adapter.dispatch(command),
              subscribe: (handler) => adapter.subscribe(handler),
            },
            approvalHost,
          )
        : null;

      // Agent 侧栏：选中单位的当前业务态。§十要求终态历史只进回放或右侧账本/面板，
      // 因此只在主屏装配边界过滤单位卡输入；core 快照与历史读取口不改。
      const agentHost = rootEl.querySelector<HTMLElement>('[data-role="agent-panel"]');
      const agentDeps: AgentPanelDeps = {
        dispatch: (command) => adapter.dispatch(command),
        subscribe: (handler) => adapter.subscribe((state) => handler(currentAgentPanelState(state))),
        ...(options.taskStats ? { taskStats: options.taskStats } : {}),
        ...(options.pipelines ? { pipelines: options.pipelines } : {}),
      };
      const unmountAgentPanel = agentHost ? mountAgentPanel(agentDeps, agentHost) : null;

      // task_185：原任务确认区升级为结果信封驱动的四列看板。core 写动作仍与
      // Agent 侧栏共用同一个 adapter；自循环 halt 走 port 的专用 API，不改 core 相位。
      const missionHost = rootEl.querySelector<HTMLElement>('[data-role="mission-confirm"]');
      const unmountTaskBoard = missionHost
        ? mountTaskBoard({
            dispatch: (command) => adapter.dispatch(command),
            subscribe: (handler) => adapter.subscribe(handler),
            port: options.taskBoard ?? null,
            // 建队写面端口：组合根显式给了就用给的（null = 明确不接入 ⇒ 向导如实说未接入）；
            // 没给（undefined）⇒ 用 HUD 边界层的 HTTP 适配器（后端三条 team-previews 端点）。
            teamWizard: options.teamWizard !== undefined
              ? options.teamWizard
              : createTeamPreviewClient(),
          }, missionHost)
        : null;

      // 日志抽屉：纯展示，不发命令 —— 只把同一个 adapter 的 subscribe 能力给它。
      // 演示模式（@since v3.3，task_110）：日志抽屉是工程件（时间戳 / 来源 / 级别四列），
      //   演示时不挂载 —— 既不占画面也不订阅总线（省一份无谓的订阅）。
      const drawerHost = rootEl.querySelector<HTMLElement>('[data-role="log-drawer"]');
      const unmountDrawer = drawerHost && !demoMode.enabled
        ? mountLogDrawer(adapter, drawerHost, { collapsed: true })
        : null;

      // 会话面板（@since v3.43，task_095）：多会话管理的入口 —— 列表 / kind 筛选 / 状态徽标 /
      //   中断钮（发 session.interrupt）+ 历史抽屉。历史读取口可选（缺省 = 面板说"未附着"）。
      const sessionHost = rootEl.querySelector<HTMLElement>('[data-role="session-panel"]');
      const unmountSession = sessionHost
        ? mountSessionPanel(
            {
              adapter,
              ...(options.sessionHistory ? { history: options.sessionHistory } : {}),
            },
            sessionHost,
            { collapsed: false },
          )
        : null;
      const sessionPanelEl = sessionHost?.querySelector(SESSION_PANEL_TAG) as StratSessionPanelElement | null;
      // 态势屏：默认收在「态势」入口后；挂载保持，避免每次开合重建订阅。
      // 复用同一个 adapter —— 它唯一的出口是导航 ui.navigate，不发任何业务命令。
      const unmountStatus = statusHost
        ? mountStatusScreen(adapter, statusHost, options.gateway ?? null)
        : null;

      // 「需要你」收件箱（S3b-2，task_1796782912289_3）：右栏披露条里「态势」左边的第二个入口 +
      //   态势槽位之上的一块槽位（在流里占位，不是浮层）。只读 —— 不发任何命令，只借同一个 adapter
      //   的订阅判断该不该重读。两个宿主都找得到**且**接了读口才挂；没接读口 ⇒ 不挂（入口空、
      //   槽位保持 hidden，不占位）—— 不编一个「没有事等你」的假收件箱出来。
      const needsYouChipHost = rootEl.querySelector<HTMLElement>('[data-role="needs-you-chip"]');
      const needsYouPanelHost = rootEl.querySelector<HTMLElement>('[data-role="needs-you-inbox"]');
      const unmountNeedsYou =
        needsYouChipHost && needsYouPanelHost && options.needsYou
          ? mountNeedsYouInbox(
              {
                read: options.needsYou,
                subscribe: (handler) => adapter.subscribe(handler),
              },
              { chip: needsYouChipHost, panel: needsYouPanelHost },
            )
          : null;


      return {
        sessionPanelEl,
        drawerEl: unmountDrawer
          ? drawerHost?.querySelector(LOG_DRAWER_TAG) as StratLogDrawerElement | null
          : null,
        unmount: () => {
          unmountSession?.();
          unmountDrawer?.();
          unmountStatus?.();
          // 演示态登记处退订（@since task_1797429806506_3）：屏位切换不留旧读口。
          unregisterDemoCandidates();
          // 组件回的是句柄（unmount + refresh），与回放条同一口径。
          unmountNeedsYou?.unmount();
          unmountApprovalTray?.unmount();
          unmountAgentPanel?.();
          unmountTaskBoard?.();
          unmountPanel?.();
          unmountReplay?.unmount();
        },
      };
}

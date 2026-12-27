/**
 * 文件职责：**headless 组合根**（前后端分离 A1 / task_077，A2 / task_078 扩展）——
 *   在**没有渲染进程**的进程里装配 core runtime（命令 → 状态机 → store → 广播），
 *   让 service 进程自己持有世界态；A2 起还可以在**本进程**跑任务执行环（直接 spawn CLI）。
 *   装配内容照抄渲染侧组合根（src/app/main/main-entry.ts 的 core 段），顺序也照抄：
 *     ① 四个写入面（character / mission / task / session manager）—— 同一份 store；
 *     ② core runtime —— 命令分发的唯一裁决点（runtime 后起）；
 *     ③ 养成回路（progression-service）—— exp.gained → 角色成长 + 升级广播；
 *     ④ 任务执行环（A2，可选接入）—— task.queued → FIFO 出队 → 并发 1 → spawn CLI → 相位回报；
 *     ⑤ 调度泵（SAC B05，可选接入）—— 定时一拍：匹配排队中的拉取式任务 → 签唤醒票 → 叫 worker。
 * 输入：可选注入端口（store / pipeline / persistExpEvent / persistSession / taskExecution /
 *   onUnhandled / logger）—— 缺省即缺省范式。
 * 输出：一个可独立 boot 的 StratixService：
 *   { store, runtime, character, mission, task, session, taskService, stop }。
 * 禁止事项：
 *   1. import 渲染层 / 宿主层的东西（DOM、ipc、preload、浏览器全局）—— 本模块必须能在纯 node 里跑；
 *   2. 直接改 store —— 写操作一律走 HudCommand，由 core 状态机裁决（铁律：裁决在 core）；
 *   3. 在这里做业务判断（等级曲线 / 任务相位 / 合法性）—— 那些真相在 core，本模块只接线；
 *   4. 复制 app/services/progression-service 的逻辑 —— 复用它，只注入它的可选落库端口；
 *   5. 复制 task-service 的执行环 —— 复用它（见 service/task-execution.ts），本模块只接线；
 *   6. 把视图件（对话抽屉 / 轻提示 / 进程内 IPC 面）硬接进来 —— 视图件一律是**可选注入端口**，
 *      端口缺席时服务照常工作（缺省范式见 persistExpEvent：非渲染环境端口缺席、服务照常）。
 *
 * why 单独成模块（而不是让渲染进程继续独占 core runtime）：
 *   前后端分离的拓扑是「service 常驻持有大脑，宿主进程退化为可选视图壳」
 *   （docs/SERVICE-SPLIT-PLAN.md §2）。core runtime 住在渲染进程里时，关掉窗口 = 大脑停机。
 *   本模块把同一套装配抽成零渲染依赖的组合根，让 service 进程能独立持有世界态；
 *   渲染侧组合根本单**不改**（C2 才做双模式收敛）。
 *
 * ============ A2：任务执行环在本进程跑（task_078）============
 * 渲染进程的任务执行环是「渲染进程 → cliChat IPC → Electron main spawn」；
 *   service 进程里这条链去掉中间两跳 —— service 直接 spawn 子进程（cli-transport 的
 *   node-process 工厂），渲染进程关掉不影响任务执行。
 * 执行环本体**复用** app/services/task-service.ts（渲染侧同一份实现，两边只是 transport
 *   来源不同）—— 本模块只做接线：给注入的 getState（store.getState）与 taskManager（①里的实例）。
 * 渲染进程模式维持现状：main-entry.ts 的装配**本单不动**（C2 才标记退役）。
 *
 * 视图件清单（A1 全部不接，将来一律走可选注入端口）：
 *   - 对话抽屉 / 视图口：属 app 层 chat 服务，本模块零引用；
 *   - 轻提示（toast）：属 UI 反馈面，本模块零引用；
 *   - 进程内 IPC 面（对话 / 任务传输）：service 侧直接 spawn，**不经 IPC**（本模块零引用）。
 *
 * ============ A3：存储归一（task_079）============
 * 三个落库点（任务全文 / chat / exp_events）原先散在渲染进程，经 IPC 落到 Electron main 的 DAO
 *   —— 于是「谁开库」变成多进程开同一个文件。A3 起 SQLite 由 service 进程独占写
 *   （storage.ts 是 service 侧的唯一 owner），其余进程经 API 读（铁律 6）。
 * 本模块只做接线：storage 端口给出即接管两个落库口（任务全文 / 经验事件）；
 *   chat 的落库口由调用方拿 storage.persistChatMessage 自行包一层（话题缓存语义见
 *   app/services/stratix-context.ts 的 createTopicCachePersister）。
 *
 * ============ A4 收尾：chat 落库口接线（task_158）============
 * A3 把「写归 service」这条规矩立了，却**只立了规矩没接线**：storage.persistChatMessage
 *   写好了、组合根没给它留口 ⇒ service 进程侧一条消息都不落库；
 *   而渲染侧那条旧路（Electron main 的 game:saveChatMessage）在 A3 就已退役
 *   ⇒ 壳里的对话消息**两头落空**（真实的数据丢失，见 electron.log 的
 *   「No handler registered for 'game:saveChatMessage'」）。
 * 本单把那一口接上：
 *   ① chat 的落库口进组合根（缺省范式与 exp_events 同源：显式给了用显式的；
 *      存储件在 → 用存储件接管；两者都缺 = 不落库，不假装落库成功）；
 *   ② 任务报告回流（任务终态 → 报告消息）也走这个口 —— 远程模式下**任务是在
 *      service 进程里跑的**（真相唯一，铁律 1），渲染侧那份 task-service 不再执行任务
 *      ⇒ 没人接线的话报告永远只在渲染侧内存里，库里一条都没有（重启即失）；
 *   ③ 渲染侧经 service 的写 API 把消息交给 service 落（见 service/storage-write-routes.ts
 *      与 app/services/persistence/chat-service-client.ts）—— 写者仍只有一个。
 *
 * ============ v3.2a S3：会话域接线（task_093）============
 * 组合根多挂一个写入面：**会话域 manager**（core/session）—— 与前三个 manager 同一口径
 *   （纯构造、绑同一份 store、无 IO、无订阅）。它有两个去处，必须是**同一个实例**：
 *   ① core runtime 的 `session.interrupt` 命令落点（runtime 直调 manager，同 mission / task 口径）；
 *   ② 业务侧记账（task-service 的 LITE 接线）—— 两处写的是同一份 WorldState.sessions。
 * 持久化口（SessionPersistPort）缺省口径与 exp_events 同范式：**存储件在 → 自动接管**
 *   （会话摘要与事件随写随落 sessions / session_events 两张表）；显式给了以显式为准；
 *   两者都缺 = 不落库（会话只活在 WorldState 里 —— 不假装落库成功）。
 *
 * @since v3.40（task_077 / service-split A1）；v3.41（task_078 / service-split A2）追加执行环接线；
 *        v3.42（task_079 / service-split A3）追加存储端口接线；
 *        v3.43（task_093 / v3.2a S3）追加会话域写入面 + 持久化口接线；
 *        mission_1796617749310_16 R2 追加需求门接线（任务收尾解析裁定 + 关单守门端口）；
 *        mission_1796737326195_6 S2 追加改绑 / 解绑（updateModel）写穿（角色级模型绑定改完即落库）。
 */

import type { TaskResultEnvelope } from '@stratix/contracts';

import {
  createDispatchPumpService,
  type DispatchPumpService,
  type DispatchPumpSettings,
} from '../../app/services/dispatch-pump-service';
import { readLatestGoalTrailLine } from '../../app/services/goal-service';
import { characterViewToRecord } from '../../app/services/persistence/character-record';
import type { ChatPersistInput } from '../../app/services/persistence/chat-history';
import { createSessionPersister } from '../../app/services/persistence/session-persister';
import { toSessionEventView } from '../../app/services/persistence/session-reader';
import { createProgressionService } from '../../app/services/progression-service';
import type { RequirementGateLedger } from '../../app/services/requirement-gate';
import { sessionCompressThresholdFromEnv } from '../../app/services/session-compress-config';
import type { TaskDriverService } from '../../app/services/task-driver';
import { createTaskReportHandler } from '../../app/services/task-report';
// M1-a：契约类型改从 @stratix/contracts 读。
import { taskEventToRecord, type TaskService, type TaskTransportFactory } from '../../app/services/task-service';
import { createWorkerRecordService } from '../../app/services/worker-record-service';
import { createNodeWorkerRecordStore } from '../../app/services/worker-record-store-node';
import { onWorldEvent } from '../../core/bus';
import { createCharacterManager, type CharacterManager } from '../../core/character';
import type { CommandRejectionPort } from '../../core/command-rejection';
import {
  createMissionManager,
  type MissionCompletionGuard,
  type MissionManager,
} from '../../core/mission';
import { createCoreRuntime, type CoreRuntime, type TaskRetryPort, type UnhandledChannel } from '../../core/runtime';
import { createSessionManager, type SessionManager, type SessionPersistPort } from '../../core/session';
import { worldStore, type CoreStore } from '../../core/store';
import {
  createTaskManager,
  type PipelineRunnerPort,
  type TaskFanoutLimitsProvider,
  type TaskManager,
} from '../../core/task';
import {
  NOTICE_TTL_MS,
  type CharacterView,
  type HudCommand,
  type InstanceLoaderPort,
  type ProjectArchivePort,
  type WorldEvent,
} from '../../core/types';

import { holdMissionForInfrastructureFailure, settleMissionFromTaskReport } from './mission-report';
import type { ServiceStorage } from './storage';
import { createServiceTaskExecution, type ServiceTaskExecutionPorts } from './task-execution';

/**
 * 经验事件落库口（可选）—— 形状与 app/services/progression-service 的 persistExpEvent 一致。
 * 缺省 = 不落库（养成照常，只少一条审计流）：渲染进程里那一份由持久化注入件提供，
 * service 进程里的那一份归 A3（存储归一）单负责。
 */
export interface StratixExpEventInsert {
  readonly characterId: string;
  readonly delta: number;
  readonly reason: 'task_completed' | 'task_failed' | 'chat_round' | 'level_up';
  readonly level: number | null;
  readonly createdAt: number;
}

/** 经验事件落库口（可选注入端口）。 */
export type StratixPersistExpEventPort = (insert: StratixExpEventInsert) => void;

/**
 * 对话消息落库口（可选注入端口，@since task_158）—— 形状 = ChatPersistInput
 *   （app/services/persistence/chat-history.ts；与渲染侧的 chat persister 注入件**逐条同构**：
 *   换注入件即接管，业务代码零改动）。
 * 缺省 = 不落库（对话照常，只少一条审计流）—— 与 persistExpEvent 同一范式。
 */
export type StratixPersistChatMessagePort = (message: ChatPersistInput) => void;

/**
 * 任务执行环的可选注入端口（service 进程内直接 spawn CLI，A2 / task_078）。
 * 形状 = task-service 的可选端口全集 + 可选的 transport 工厂
 *   （缺省 = cli-transport 的 node-process 工厂，直接在本进程 spawn 子进程）。
 */
export type StratixTaskExecutionOptions = ServiceTaskExecutionPorts & {
  /**
   * transport 工厂（可选）。缺省 = 直接 spawn 子进程（service 模式的生产口径）；
   * 单测注入 fake adapter（echo 型测试替身）。
   */
  readonly createTransport?: TaskTransportFactory;
  /** 失败现场的数据目录；gateway 启动时传与 SQLite 相同的 dataDir。 */
  readonly dataDir?: string;
};

export interface StratixWorkerRecordOptions {
  readonly dataDir: string;
  readonly getTaskResult: (taskId: string) => Promise<TaskResultEnvelope | null>;
}

/** 组合根的可选注入端口（全部可缺席，缺席即降级，不报错）。 */
export interface StratixServiceOptions {
  /**
   * 世界态持有者。缺省 = core/store 的 worldStore 单例（与 core runtime、MCP 数据面同一份世界态）。
   * 单测用 createStore() 隔离。
   */
  readonly store?: CoreStore;
  /**
   * 流水线编排器端口（可选）—— runtime 只把 pipeline.start 转发给它（core 不执行编排）。
   * 未注入时 pipeline.start 按「未落地」处理（与 agent-link 命令同一口径，走 onUnhandled）。
   */
  readonly pipeline?: PipelineRunnerPort;
  /** 战场集火 confirmation 端口；生产由 boot 接真实评估服务。 */
  readonly taskRetry?: TaskRetryPort;
  /**
   * 经验事件落库口（可选）—— 见 StratixPersistExpEventPort。缺省 = 不落库。
   */
  readonly persistExpEvent?: StratixPersistExpEventPort;
  /**
   * 存储（可选，A3 / task_079）—— service 进程内的 SQLite owner（service/storage.ts）。
   * 给出即：两个落库口（任务全文 / 经验事件）默认改由 service 侧存储件落
   * （显式传入的 persistExpEvent / taskExecution.persistTask 优先 —— 显式覆盖缺省）。
   *
   * why 缺省是「不落库」而不是「自己开库」：组合根不碰 SQLite 连接（开库归存储件的工厂），
   *   单测与缺省场景不想落库时，端口缺席即不落（养成照常，只少一条审计流）。
   */
  readonly storage?: ServiceStorage;
  /** 项目级单活跃驱动者；缺省不守门，供独立 core 测试与旧嵌入式装配使用。 */
  readonly drivers?: TaskDriverService;
  /**
   * 扇出闸的生效上限读口（SAC W1）—— 注进任务管理器：带 parent 的入队（enqueuePullTask）在
   * core 入队分支按它给的上限复审（MCP 工具层先拒只是同一算法的提前一拍，真正的闸在 core）。
   * 生产实现 = 组合根的 `(poolHint) => resolveFanoutLimits(dispatchPolicy.get().policy, poolHint)`
   * （逐池覆盖读 A2 的策略文件）；缺省 = 不注：任务管理器**不设闸**（行为与此前逐字一致 ——
   * 独立 core 测试与旧嵌入式装配零负担）。
   */
  readonly fanoutLimitsFor?: TaskFanoutLimitsProvider;
  /**
   * 对话消息落库口（可选，@since task_158 / service-split A4 收尾）——
   *   形状 = ChatPersistInput（见 StratixPersistChatMessagePort）。
   *
   * 缺省口径（与 exp_events 同一范式）：**存储件在 → 组合根自动接管**
   *   （消息随写随落 character_chat_messages）；显式给了就以显式为准；
   *   两者都缺 = **不落库**（消息只活在内存里 —— 缺省即缺省，不假装落库成功）。
   */
  readonly persistChatMessage?: StratixPersistChatMessagePort;
  /**
   * 任务执行环接线（可选，A2）—— 给出即在**本进程**跑执行环（直接 spawn CLI，不再经
   * 渲染进程 / Electron main 的 IPC 链）。缺省 = 不接：任务只落 queued，没人执行
   *   （此时本模块会就每条 task.queued 记一行警告 —— 如实说清没人干活，不假装成功）。
   */
  readonly taskExecution?: StratixTaskExecutionOptions;
  /** WorkerRecord 后评估；给出 dataDir 与结果读口即启用，样本只落独立 JSON，不进 WorldState。 */
  readonly workerRecords?: StratixWorkerRecordOptions;
  /**
   * 调度泵接线（SAC B05；SAC FIX2 · F-06 起**缺省开**）—— 在**本进程**跑调度泵：定时一拍（缺省 10 秒）读队列与
   * 在办 → 匹配 → 签唤醒票 → 经 `wake` 端口叫 worker。
   *   - 省略：接了 `taskExecution` 且有数据目录（`taskExecution.dataDir`）⇒ 起泵（缺省节拍与 tuning）；
   *   - `false`：显式关 —— 不起、不告警；
   *   - 对象：显式设置（`intervalMs` / `wake` / `tuning` …），在此基础上起。
   * 环境变量开关 `STRATIX_DISPATCH_PUMP`（`0` / `false` / `off` / `no` 关；见 `dispatchPumpSwitchEnabled`）是运行方的
   * 总闸，压过以上三种。只有接了 `taskExecution` 才起（泵签的票要在执行环的同一个票台里才认）。
   * `dataDir`：leader 租约文件落在哪里（缺省用 `taskExecution.dataDir` —— gateway 启动时它与策略、
   * 能力登记表是同一个数据目录）；显式接了泵而两处都没给就不起泵（如实告警，不假装）。
   */
  readonly dispatchPump?: (DispatchPumpSettings & { readonly dataDir?: string }) | false;
  /** Atlas 全局副驾使用的名册只读口；core 与执行环共用同一解析结果。 */
  readonly resolveCharacter?: (characterId: string) => CharacterView | undefined;
  /**
   * 未落地的命令 / 事件出口（可选）。缺省 = 记一行警告（不打断服务）。
   */
  readonly onUnhandled?: (channel: UnhandledChannel, payload: HudCommand | WorldEvent) => void;
  /**
   * 界面命令被 core 拒绝时的上报口（mission_1796653799589_22 K3）—— 注进 mission / task 两个管理器。
   * 缺省 = 不上报。
   */
  readonly onCommandRejected?: CommandRejectionPort;
  /**
   * 需求门账本（可选，mission_1796617749310_16 R2）—— 任务收尾时解析需求守门角色裁定的记账口。
   * 缺省 = 不接：任务 completed 照旧落待复核（awaiting_review），不解析裁定。
   * @since task_1797009318241_10：completed 不再直接关单 —— 关单只认复核后的显式关闭。
   */
  readonly requirementGates?: RequirementGateLedger;
  /**
   * 关单守门端口（可选，mission_1796617749310_16 R2）—— 注进 mission 管理器
   * （`completeMission` 在相位守门之前先问它，生产实现查需求门账本）。
   * 缺省 = 不设守门，关单行为与此前完全一致。
   */
  readonly missionCompletionGuard?: MissionCompletionGuard;
  /**
   * 会话持久化口（可选，@since v3.43，task_093 / v3.2a S3）—— 形状 = core/session 的
   * SessionPersistPort（app 层 session-persister 的 SessionPersister 与之**结构同形**，
   * 可直接注入，无需适配器）。
   *
   * 缺省口径（与 exp_events 同一范式）：**存储件在 → 组合根自动接管**（会话摘要与事件
   * 随写随落 sessions / session_events 两张表）；显式给了就以显式为准；
   * 两者都缺 = **不落库**（会话只活在 WorldState 里 —— 缺省即缺省，不假装落库成功）。
   */
  readonly persistSession?: SessionPersistPort;
  /**
   * 日志口（可选）。缺省 = console.warn —— 用于「未接任务执行环」那条提示；
   * 给了还会**透传给 task-service**（@since task_264）——
   *   熔断的「结算 / 快速失败」观测行要走同一个口子出得来；
   *   没给 = task-service 保持缺省静默（不往 console 乱喷）。
   * 其余端口缺席即静默，与 app 层各服务的缺省口径一致。
   */
  readonly logger?: (line: string) => void;
  /**
   * 副本装载端口（可选，@since v3.3，task_181 / M1-07）—— `project.enter` 的 IO 出口。
   *
   * 给出即：runtime 能裁决 `project.enter`（inspect → load → 写 activeInstanceId → 广播）。
   * 缺省 = 不接：`project.enter` 按「未落地」处理（走 onUnhandled，**不假装成功**）。
   *
   * why 由组合根注入而不是本模块自己造：端口实现要读库（IO 归 app 侧唯一那层），
   *   而本组合根**不碰 SQLite 连接**（开库归存储件工厂）—— 与 persistExpEvent 的缺省范式同源。
   */
  readonly instanceLoader?: InstanceLoaderPort;
  /**
   * 副本归档端口（可选，@since v3.3，task_181 / M1-07）—— `project.exit` 的落盘出口。
   *
   * 给出即：退出副本时先归档再卸载（不可归档的 mission 落 `.stratix/history/*.jsonl`）。
   * 缺省 = 不接：`project.exit` 按「未落地」处理（core 的退出裁决要求两个端口都在）。
   */
  readonly projectArchive?: ProjectArchivePort;
}

/**
 * 关单守门端口的生产实现（mission_1796617749310_16 R2）：查需求门账本 ——
 * 没登记门、或最近一次裁定是 passed ⇒ 放行；否则连同给人看的 detail 一起拒绝（任务完成 ≠ 门通过）。
 * why 独立成函数而不是写在组合根 index.ts 的字面量闭包里：守门的每条分支都要能脱离 gateway 启动来测
 *   （组合根那一层只有真机才跑得到）；组合根只负责把账本拼进来。
 */
export function createRequirementGateCompletionGuard(
  requirementGates: RequirementGateLedger
): MissionCompletionGuard {
  return (mission) => {
    const gate = requirementGates.get(mission.id);
    if (!gate || gate.status === 'passed') return { ok: true };
    return {
      ok: false,
      code: 'requirement-gate-not-passed',
      detail: gate.status === 'awaiting_answers'
        ? `需求澄清还有 ${gate.questions.length} 个问题待答`
        : gate.status === 'rejected'
          ? `需求对照被打回：${gate.gaps[0] ?? '未写明差距'}`
          : '需求门还没有通过的裁定',
    };
  };
}

/** 组合根产物：service 进程持有的 core 装配。 */
export interface StratixService {
  /** 世界态持有者（真相源）。 */
  readonly store: CoreStore;
  /** core runtime（命令分发的唯一裁决点）。 */
  readonly runtime: CoreRuntime;
  /** 角色域写入面（建档 / 提示词 / 经验累加）。 */
  readonly character: CharacterManager;
  /** 任务域写入面（mission.create / assign / confirm / cancel / checkpoint）。 */
  readonly mission: MissionManager;
  /** 角色任务写入面（task.assign / cancel / approve / reject）。 */
  readonly task: TaskManager;
  /**
   * 会话域写入面（@since v3.43，task_093 / v3.2a S3）—— 建会话 / 追加事件 / 中断 / 收尾。
   * 同一实例既接 runtime 的 `session.interrupt` 命令落点，也接业务侧的记账
   * （chat / task / agent-link 的 LITE 接线）—— 两处写的是同一份 WorldState.sessions。
   */
  readonly session: SessionManager;
  /**
   * 任务执行环（A2；未接执行环时为 null）。观察口：isBusy / queueLength。
   * 存在即代表**本进程**会跑任务（直接 spawn CLI，不经渲染进程 / IPC）。
   */
  readonly taskService: TaskService | null;
  /**
   * 调度泵（SAC B05；没接执行环 / 没有数据目录 / `dispatchPump: false` / 开关 `STRATIX_DISPATCH_PUMP` 关时为 null）。
   * 读口 `GET /api/dispatch/pump` 的数据面在它的 `snapshot()`（路由挂载留给集成者，见 docs/SAC-PUMP.md）。
   */
  readonly dispatchPump: DispatchPumpService | null;
  /**
   * 对话消息落库口（@since task_158）—— 组合根接好的那一个
   *   （存储件在 → 就是存储件的 persistChatMessage；显式给了 → 就是显式的那个）。
   * 缺省 = null（不落库）。
   */
  readonly chatPersister: StratixPersistChatMessagePort | null;
  /**
   * 收干净：停 WorkerRecord 订阅与 stale 定时器 → 停调度泵 → 退执行环订阅 → 退养成回路订阅
   * → 退 runtime 订阅（资源必须可清理）。幂等。
   */
  stop(): void;
}

/** 调度泵总闸的环境变量名（SAC FIX2 · F-06）。 */
export const DISPATCH_PUMP_SWITCH_ENV = 'STRATIX_DISPATCH_PUMP';

/**
 * 调度泵开不开（SAC FIX2 · F-06）：读环境变量 `STRATIX_DISPATCH_PUMP`，**缺省开**。
 * 只有明确的「关」才关：`0` / `false` / `off` / `no`（大小写不敏感、首尾空白不计）；
 * 没设、空串、别的值一律按开 —— 写歪了的开关不该让泵悄悄停摆（宁可照常跑，由日志与读口说话）。
 * 纯函数：取值由调用方从环境里读出来交进来（缺省那一句读 `process.env`）。
 */
export function dispatchPumpSwitchEnabled(raw: string | undefined): boolean {
  const value = raw?.trim().toLowerCase();
  return value !== '0' && value !== 'false' && value !== 'off' && value !== 'no';
}

/**
 * 装配 headless core runtime。
 *
 * 装配顺序（与渲染侧组合根同一口径，见 main-entry.ts「core 侧」段）：
 *   ① 三 manager 先建 —— 它们只绑 store，纯构造、无 IO、无订阅、无副作用；
 *   ② runtime 后起 —— runtime.start() 接上 store 订阅 + 总线两个通道；
 *   ③ 养成回路最后起 —— 它订阅总线上的 exp.gained，写入面用的是①里的 character manager；
 *   ④ 任务执行环（A2，可选）—— 它订阅总线上的 task.*，**启动**晚于 runtime（否则漏事件）；
 *      构造前移到 ② 之前（mission_1797017966689_24 · R1：taskSteer 端口要在 runtime 构造时就拿到它）。
 *
 * why ②③ 分开而不是合并：runtime 的启动让命令开始落地，养成回路的启动让经验事件开始结算，
 *   两者互不依赖先后，但养成回路必须在 runtime 之后启动 —— 否则启动瞬间到达的 exp.gained
 *   会落在还没接上总线的窗口里（丢事件）。
 */
export function createStratixService(options: StratixServiceOptions = {}): StratixService {
  const store = options.store ?? worldStore;
  /** 缺省提示出口（只用于「未接执行环」那条警告；其余缺省范式 = 静默）。 */
  const warn = options.logger ?? ((line: string): void => console.warn(line));

  // ===== ① 四个写入面（同一份 store；两处写的是同一件事）=====
  // 存储件（事件读口的来源；抽出局部量好让下面的闭包不用再判空）。
  const storage = options.storage;
  const characterBase = createCharacterManager({ store });
  // 角色删除 ⇒ 落库侧**从属行随行清理**（@since v3.3，task_205 / M2-08）：
  //   `exp_events` / `unit_positions` 没有独立池 —— 它们的存在意义依附于角色
  //   ⇒ 角色删了，成长史与站位跟着删（否则这两张表照样无界增长）。
  // why 在组合根包一层（不改 core）：core 是纯逻辑层，不该认存储；
  //   而「删成功 ⇒ 通知落库侧」是**接线**问题，正是组合根的活。
  //
  // ===== 角色写穿（@since mission_228 S2）=====
  // 运行期角色写命令原先只进 store（manager 八个写方法全是 setState，无 IO）⇒ 切副本
  //   （instance-loader 整份替换）/ 重启（快照防抖窗口）就把建档 / 改名 / 人设 / 外观 / 开关丢了。
  // 本层给五条写命令各接一次**同步**写穿：调 base → core 裁决通过（result.ok）→ 把那**一个**
  //   角色翻译成记录 → storage.upsertCharacters([record])。命令返回时库已落，不依赖防抖窗口。
  // 第六条：`updateModel`（改绑 / 解绑，@since schema v18 / mission_1796737326195_6 S2）——
  //   专用服务拓扑里 characters 表没有别的写入点，不写穿 ⇒ 改完一重启就回到旧绑定。
  //
  // ★ 多副本不串写的关键：**每次只 upsert 那一个角色 id**，绝不做全量回写
  //   （别的副本的行碰不到；库侧 `instance_id` 冲突走 COALESCE 不清原值）。
  // ★ 只有 core **裁决通过**的写入才落库 —— 被拒的写命令一行都不许落（被拒 = 状态没变；
  //   把「没变的状态」写进库 = 假装成功）。
  // ★ 失败只警告、不抛进 core（照 `writeBackRestoredCharacters` 的口径）：命令回路的可用性
  //   优先于历史完整性。
  // ★ storage 缺席（Electron 拓扑 / 老存储件）⇒ 整层退回 `characterBase`，行为与今天逐字相同。
  /** 包装层自己的「首见时刻」（CharacterView 没有 createdAt；DAO 冲突又不改 created_at）。 */
  const characterFirstSeenAt = new Map<string, number>();
  const writeThroughCharacter = (
    result: { readonly ok: boolean; readonly character?: CharacterView },
    characterId?: string
  ): void => {
    if (!storage?.upsertCharacters) return;
    // ★ 裁决通过才落库（唯一的门 —— 被拒的写命令在这里就返回）。
    if (!result.ok) return;
    // 结果面带档案就用它（与 store 里那一份同引用）；`updateContextEnabled` 的结果面只有
    // `enabled` ⇒ 退到 store 按 id 取。
    const id = result.character?.id ?? characterId;
    const view =
      result.character ??
      (id ? store.getState().characters.find((character) => character.id === id) : undefined);
    if (!view) {
      warn(`[service] 角色写穿跳过（${id ?? 'unknown'}）：结果面与 store 里都取不到它的档案`);
      return;
    }
    try {
      const createdAt = characterFirstSeenAt.get(view.id) ?? Date.now();
      characterFirstSeenAt.set(view.id, createdAt);
      const written = storage.upsertCharacters([characterViewToRecord(view, createdAt)]);
      if (written === 0) {
        warn(`[service] 角色 ${view.id} 写穿未落库（被存储件拒入：坏形状或超容量）`);
      }
    } catch (error: unknown) {
      warn(
        `[service] 角色 ${view.id} 写穿失败（不影响命令回路）：${
          error instanceof Error ? error.message : String(error)
        }`
      );
    }
  };
  const character: CharacterManager = storage?.deleteCharacter || storage?.upsertCharacters
    ? {
        ...characterBase,
        createCharacter: (input) => {
          const result = characterBase.createCharacter(input);
          writeThroughCharacter(result);
          return result;
        },
        updateName: (characterId, name) => {
          const result = characterBase.updateName(characterId, name);
          writeThroughCharacter(result, characterId);
          return result;
        },
        updatePersona: (characterId, prompt) => {
          const result = characterBase.updatePersona(characterId, prompt);
          writeThroughCharacter(result, characterId);
          return result;
        },
        updateAppearance: (characterId, appearance) => {
          const result = characterBase.updateAppearance(characterId, appearance);
          writeThroughCharacter(result, characterId);
          return result;
        },
        updateContextEnabled: (characterId, enabled) => {
          const result = characterBase.updateContextEnabled(characterId, enabled);
          writeThroughCharacter(result, characterId);
          return result;
        },
        // 改绑 / 解绑（@since schema v18 / mission_1796737326195_6 S2）：与上面五条同一口径 ——
        //   core 裁决通过（result.ok）才落库；被拒（角色不在档 / 标识形状非法）时 result.ok 为 false，
        //   writeThroughCharacter 一行都不落。解绑：视图 model 为显式 null ⇒ 记录不带 model 键 ⇒ 行落 NULL。
        updateModel: (characterId, model) => {
          const result = characterBase.updateModel(characterId, model);
          writeThroughCharacter(result, characterId);
          return result;
        },
        deleteCharacter: (characterId: string) => {
          const result = characterBase.deleteCharacter(characterId);
          // 只有**真删掉了**才清落库（被占用拒绝时角色还在，清了就是误伤）。
          if (result.ok) storage.deleteCharacter?.(characterId);
          return result;
        },
      }
    : characterBase;
  const mission = createMissionManager(
    {
      store,
      ...(options.onCommandRejected ? { onRejection: options.onCommandRejected } : {}),
      ...(options.missionCompletionGuard ? { completionGuard: options.missionCompletionGuard } : {}),
    }
  );
  const task = createTaskManager({
    store,
    ...(options.onCommandRejected ? { onRejection: options.onCommandRejected } : {}),
    ...(options.resolveCharacter ? { resolveCharacter: options.resolveCharacter } : {}),
    ...(options.drivers ? { authorizeDriver: options.drivers.authorize } : {}),
    // 扇出闸（SAC W1）：没给就不挂这个键 —— 任务管理器不设闸，入队行为与此前逐字一致。
    ...(options.fanoutLimitsFor ? { fanoutLimitsFor: options.fanoutLimitsFor } : {}),
  });
  // 会话域写入面（@since v3.43，task_093）：纯构造、无 IO、无订阅 —— 与前三个同口径。
  // 持久化口缺省口径（与 exp_events 同一范式）：显式给了用显式的；没给而存储件在 → 用存储件接管；
  // 两者都缺 = 不落库（会话只活在 WorldState 里，不假装落库成功）。
  // chat 的落库口（A4 收尾 / task_158）：显式给了用显式的；没给而存储件在 → 用存储件接管
  //   （service 进程是 SQLite 的唯一写者，铁律 6）；两者都缺 = 不落库。
  //   why 现在才接上：A3 只把存储件做出来，组合根没给 chat 留口 ⇒ service 侧一条不落；
  //   渲染侧的旧写通道又已退役 ⇒ 消息两头落空（真实的数据丢失）。
  const chatPersister: StratixPersistChatMessagePort | null =
    options.persistChatMessage ?? options.storage?.persistChatMessage ?? null;
  // 任务报告回流处理器（@since task_158）：任务终态 → 报告消息 → character_chat_messages。
  //   复用渲染侧同一份报告文案（app/services/task-report.ts）—— 不另造一套格式。
  //   service 侧没有视图口 / toast 口（那是渲染侧的活）⇒ 这里只落库。
  const taskReportHandler = createTaskReportHandler({
    getState: () => store.getState(),
    ...(chatPersister ? { persistMessage: chatPersister } : {}),
    logger: warn,
  });
  const sessionPersister: SessionPersistPort | null =
    options.persistSession ??
    (storage
      ? createSessionPersister(
          {
            upsertSession: storage.persistSession,
            appendSessionEvent: storage.persistSessionEvent,
          },
          options.logger
        )
      : null);
  const session = createSessionManager({
    store,
    ...(sessionPersister ? { persist: sessionPersister } : {}),
    // 长会话压缩阈值（@since v3.48 / task_106 / v3.2b-B7）：事件条数超过它就折叠老段。
    //   缺省 200，可用 env `SX_SESSION_COMPRESS_THRESHOLD` 调（解析见 app/services/session-compress-config.ts）。
    compressThreshold: sessionCompressThresholdFromEnv(),
    // 事件读口（@since v3.47，task_101）：resume 的回灌要有事件源 ——
    //   存储件在 → 用它读（库里 sessions / session_events 两张表就是事件流，
    //   口径与 app 侧 session-reader.ts 同一份 DAO）；存储件不在 → 不接
    //   （回灌不出上文，core 会**如实拒绝**，绝不空转成"已恢复"）。
    ...(storage
      ? {
          read: {
            readSessionEvents: (
              sessionId: string,
              query: { readonly beforeSeq?: number; readonly limit: number }
            ) =>
              storage
                .readSessionEvents(sessionId, {
                  ...(query.beforeSeq === undefined ? {} : { beforeSeq: query.beforeSeq }),
                  limit: query.limit,
                })
                .map(toSessionEventView),
            // 向前读（@since v3.48 / task_106）：长会话压缩取"要折的那一段"用 ——
            //   窗口口径得从最新往回翻页穿过整段历史（读量随会话长度增长）。
            readSessionEventsAfter: (
              sessionId: string,
              afterSeq: number,
              limit: number
            ) => storage.readSessionEventsAfter(sessionId, afterSeq, limit).map(toSessionEventView),
          },
        }
      : {}),
  });

  // ===== ④前 任务执行环**构造**（A2，可选接入；@since mission_1797017966689_24 · R1 前移）=====
  // why 构造挪到 ② 之前：core runtime 的 `taskSteer` 端口（HUD / world-sync `task.steer` 命令的落点）
  //   要委托这**同一个**执行环的 steerTask —— 原装配顺序里执行环在 ④（runtime 之后）才构造，
  //   ② 构造 runtime 时端口无处可取（端口缺席的根因；真机证据见 mission_18_release_acceptance §5.5）。
  //   构造只是接线（无订阅、无副作用）；**启动**仍留在 ④、晚于 runtime.start()（否则漏事件）。
  // 接上 = 本进程直接 spawn CLI（不再经渲染进程 → cliChat IPC → Electron main）。
  // 不接 = 任务只落 queued，没人执行 —— 明确记一行警告（如实说清没人干活，不假装成功）；
  //   `taskSteer` 端口也**不挂** —— runtime 对 `task.steer` 走 onUnhandled（不假装追加成功）。
  let taskService: TaskService | null = null;
  if (options.taskExecution) {
    taskService = createServiceTaskExecution({
      ...options.taskExecution,
      // 任务全文的落库口（A3）：显式给了就用显式的；没给而存储件在 → 落 service 侧库
      // （铁律 6：SQLite 由 service 进程独占写）。
      persistTask: options.taskExecution.persistTask ?? options.storage?.persistTask,
      // 任务时间线（task-214 契约增补④）：append-only 的事件流。与 persistTask 同一来源 ——
      //   service 进程持有 core runtime（真相唯一），写归 service（铁律 6）。
      //   缺省口径：显式给了用显式的；没给而存储件在 → 走存储件的 persistTimeline。
      ...(options.taskExecution.persistTimeline ?? options.storage?.persistTimeline
        ? {
            persistTimeline:
              options.taskExecution.persistTimeline ?? options.storage?.persistTimeline,
          }
        : {}),
      // 严格落库口（@since SAC A1）：认领同步落盘用；与上一行同一来源（存储件有就接）。
      ...(options.taskExecution.persistTaskStrict ?? options.storage?.persistTaskStrict
        ? { persistTaskStrict: options.taskExecution.persistTaskStrict ?? options.storage?.persistTaskStrict }
        : {}),
      // 编组任务收尾（task_076 语义，与渲染侧组合根 main-entry.ts 同一口径）：
      //   任务 completed → mission awaiting_review（待复核）；任务 failed → mission cancelled（中止语义）。
      //   @since task_1797268131392_88：受信崩溃标注（`cli_crash_but_gates_green`）+ 绿验尸 +
      //   非空交付是唯一的 failed → awaiting_review 例外；其余 failed 连坐语义不动。
      //   @since task_1797009318241_10：completed 不再直接关单（done 只认复核后的显式关闭）。
      // why 组合根兜底接线（而不是留给调用方）：service 进程持有 core runtime（真相唯一），
      //   没人接线的话 —— 任务在 service 里跑完了，mission 却永远停在 running。
      //   那正是「壳关了 agent 照常干活」这条主张要消解的场景（C1 剧本的验收点）。
      // 任务报告回流落库（A4 收尾 / task_158）：任务终态 → 报告消息 → character_chat_messages。
      //   why 在 service 侧接（而不是留给渲染侧）：远程模式下**任务是在 service 进程里跑的**
      //   （真相唯一，铁律 1）—— 渲染侧那份 task-service 不再执行任务 ⇒ 没人接线的话，
      //   报告永远只在渲染侧的内存里，库里一条都没有（重启即失）。
      //   缺省口径：显式给了 onTaskSettled 就用显式的；没给而 chat 落库口在 → 走报告落库；
      //   两者都缺 = 不落库（报告只在内存里，不假装落库成功）。
      onTaskSettled:
        options.taskExecution.onTaskSettled ??
        (chatPersister
          ? (record) => {
              taskReportHandler(record);
            }
          : undefined),
      onMissionSettled:
        options.taskExecution.onMissionSettled ??
        ((record) => {
          // 回报落点 + 兜底（@since v3.8 / task_143）：编组任务已被撤掉 / 删除时，
          //   回报无处可落 —— 由 settleMissionFromTaskReport 留痕（warn 日志 + Notice），
          //   不再"静默蒸发"（评估报告 r4 P1：任务跑完了，编组那边一声不响）。
          settleMissionFromTaskReport(
            {
              store,
              mission,
              logger: warn,
              // 需求门账本（mission_1796617749310_16 R2）：没给就不带这个键（任务收尾照旧不解析裁定）。
              ...(options.requirementGates ? { requirementGates: options.requirementGates } : {}),
            },
            {
              taskId: record.id,
              status: record.status,
              missionId: record.missionId ?? null,
              // 输出全文：需求门裁定（围栏代码块）写在交付里，任务收尾据此解析。
              output: record.output,
              // @since task_1797268131392_88：崩溃改判的受信标注透传（没有就不带这个键）。
              //   标注是执行环内部算出来的，外部文本伪造不了 —— 类型收窄到受信字面量。
              ...(record.failureReviewReason
                ? { failureReviewReason: record.failureReviewReason }
                : {}),
              // @since task_1797854573942_16：**交付事实**透传（这次失败留下了什么交付物）——
              //   编组相位判据的交付状态维输入（零交付 ⇒ 回 pending 可重派；快照已成形 ⇒ 落待复核，
              //   不连坐 cancelled）。没有就不带这个键（判据落回既有口径）。
              ...(record.failedDelivery ? { failedDelivery: record.failedDelivery } : {}),
            }
          );
        }),
      // 可重派失败的编组留痕（@since task_1797096446632_29）：
      //   工作区创建失败（workspace_unavailable）/ 零改动交付（zero_change）⇒ 任务如实 failed，
      //   但**不**把编组任务打成 cancelled（留在原相位，可重派）。
      //   why 单开一个口：onMissionSettled 的语义是「任务终态 ⇒ 编组任务落相位」，
      //   而这一档**不落任何相位** —— 判据（哪些失败码属于基础设施相位）由 @stratix-rts/task-engine
      //   的 missionDispositionForTaskFailure 一份给出，task-service 负责分流。
      //   留痕 = 编组任务上的**检查点** + Notice（绝不静默）。
      onMissionInfrastructureFailure:
        options.taskExecution.onMissionInfrastructureFailure ??
        ((record) => {
          holdMissionForInfrastructureFailure(
            {
              store,
              mission,
              logger: warn,
              ...(options.requirementGates ? { requirementGates: options.requirementGates } : {}),
            },
            {
              taskId: record.id,
              status: record.status,
              missionId: record.missionId ?? null,
              output: record.output,
            }
          );
        }),
      // 编组任务存在性读口（@since v3.8 / task_143）：任务收尾时给 mission_run 会话
      //   标出"回报落空"（编组已被删）—— 这条会话是 MCP 侧唯一查得到的回报去向痕迹。
      missionExists:
        options.taskExecution.missionExists ??
        ((missionId: string) =>
          (store.getState().missions ?? []).some((missionItem) => missionItem.id === missionId)),
      // 标题回写（@since v3.11，task_155）：worker 首轮回报给出标题 → 写回任务单
      //   （占位「生成中…」→ 生成值）。读口判"是不是标题待生成"，写口落进 core/mission。
      //   why service 侧也接：远程模式下**任务是在 service 进程里跑的**（真相唯一）——
      //   渲染进程不跑任务，标题自然得在跑任务的那一侧回写。
      missionTitle:
        options.taskExecution.missionTitle ??
        ((missionId: string) =>
          (store.getState().missions ?? []).find((item) => item.id === missionId)?.title ?? null),
      onMissionTitle:
        options.taskExecution.onMissionTitle ??
        ((missionId: string, title: string) => {
          mission.applyGeneratedTitle(missionId, title);
        }),
      // 通道病自动改道「真换道」（@since task_1797474456779_50）：编组域窄口 ——
      //   派单 / 取活入口扫到「待复核且等改道」的编组时，把编组拉回 running（既有 reopen 路径）
      //   并留一条审计检查点。写权仍只有 core 的 mission manager 一处。
      missionReassign: mission,
      store,
      taskManager: task,
      // 日志口（@since task_264）：把 service 的**真实** logger 交给 task-service ——
      //   缺了这一条，task-service 的 `[task-service]` 观测行（包括熔断的
      //   「结算」「快速失败」两行）在 service 进程里**一条都出不来**
      //   （没人接 ⇒ 缺省静默 ⇒ 熔断现场永远看不见）。
      // 口径：显式给了 taskExecution.logger 就用显式的；没给才用 service 自己的 logger；
      //   两者都缺 = 不给 ⇒ task-service 保持缺省静默（不往 console 乱喷）。
      logger: options.taskExecution.logger ?? options.logger,
      resolveCharacter: options.taskExecution.resolveCharacter ?? options.resolveCharacter,
      // 会话域写入面（@since v3.43，task_093）：任务收尾时记 task_run / mission_run 会话
      // （LITE 两事件，见 app/services/task-service.ts 文件头）。
      sessions: session,
    });
  }

  // taskSteer 端口（mission_1797017966689_24 · R1）：HUD / world-sync `task.steer` 命令的落点。
  // 与 MCP 侧组合根（src/stratix-gateway/index.ts 的 steerTask 闭包）同纪律：委托**同一个**执行环的
  //   steerTask —— 相位裁决 / 中止当前轮 / 续轮全接执行环那一份语义，不另写一套判定。
  // TaskSteerPort 返回 void ⇒ 闭包内部必须把 Promise 收尾：ok:true 静默（续轮本身就是反馈）；
  //   ok:false ⇒ logger warn 一行（带 code+message）+ 落一条 Notice（不许吞成无声失败）；
  //   steerTask 契约是「失败面装进 code 不抛」，reject 分支只是兜底（意外抛错不变成无人接的 rejection）。
  const steerTarget = taskService; // 非空别名：TS 的收窄穿不进闭包。
  const taskSteerPort = steerTarget
    ? (taskId: string, instruction: string, by: string): void => {
        void steerTarget.steerTask(taskId, instruction, by).then(
          (outcome) => {
            if (outcome.ok) return; // ok:true 静默：续轮本身就是反馈（追加指令已进续轮 prompt）。
            warn(`[Stratix][service] task.steer 未受理（${outcome.code}）：${outcome.message}`);
            const at = Date.now();
            store.pushNotice({
              id: `notice_task_steer_${taskId}_${at}`,
              level: 'warn',
              text: `追加指令未受理（${outcome.code}）：${outcome.message}（任务 ${taskId}）`,
              createdAt: at,
              expiresAt: at + NOTICE_TTL_MS,
              source: 'service/stratix-service',
            });
          },
          (error: unknown) => {
            warn(
              `[Stratix][service] task.steer 收尾异常（任务=${taskId}）：${
                error instanceof Error ? error.message : String(error)
              }`
            );
          }
        );
      }
    : undefined;

  // ===== ② core runtime（命令 → 状态机 → store → 广播）=====
  const runtime = createCoreRuntime({
    store,
    character,
    mission,
    task,
    // 会话域写入面（@since v3.43，task_093）：`session.interrupt` 命令的落点 ——
    // 与上面三个 manager 同一个实例（命令落点与业务侧记账写的是同一份 WorldState.sessions）。
    session,
    // task_101：`session.resume` 命令的落点 —— **core 级**恢复（翻状态位 interrupted → active
    //   + 记一条 resumed 事件 + 建回灌快照；core/session 的 manager.resume 裁决）。
    //   why 这里只做 core 级：互聊**引擎**（回灌上文后重启轮转）住在渲染进程，
    //   service 进程不跑互聊 —— 它能改的是"本进程的状态与事件流"这一层真相。
    //   准入不满足（会话不在 / 非互聊 / 不是被中断的 / 没有事件源）时 manager 如实拒绝，
    //   状态纹丝不动 —— MCP 侧据此如实报错，不假装恢复成功。
    sessionResume: (sessionId: string): void => {
      session.resume(sessionId);
    },
    // 流水线编排器端口：未注入时 pipeline.start 走 onUnhandled（未落地口径，不假装成功）。
    pipeline: options.pipeline,
    ...(options.taskRetry ? { taskRetry: options.taskRetry } : {}),
    // taskSteer 端口（mission_1797017966689_24 · R1）：`task.steer` 命令的落点（执行环 steerTask）。
    //   未接执行环的宿主 ⇒ 不挂这个键 ⇒ runtime 走 onUnhandled（与 session.resume / pipeline.start
    //   同一口径，不假装追加成功）。
    ...(taskSteerPort ? { taskSteer: taskSteerPort } : {}),
    // 副本装载 / 归档端口（@since v3.3，task_181 / M1-07）：`project.enter` / `project.exit`
    //   的 IO 出口 —— 由组合根注入 app 侧实现（core 不碰 IO，铁律）。
    //   缺省 = 不接：两条命令按「未落地」处理（走 onUnhandled，不假装切换成功）。
    ...(options.instanceLoader ? { instanceLoader: options.instanceLoader } : {}),
    ...(options.projectArchive ? { projectArchive: options.projectArchive } : {}),
    onUnhandled:
      options.onUnhandled ??
      ((channel, payload) => {
        console.warn(`[Stratix][service] 未处理 ${channel}: ${payload.type}`);
      }),
  });
  const stopRuntime = runtime.start();

  // ===== ③ 养成回路（exp.gained → 角色成长 + 升级广播）=====
  // 落库口缺省 = 不落库（养成照常，只少一条审计流）—— 与渲染侧的 persistExpEvent 同一范式。
  const stopProgression = createProgressionService({
    characterManager: character,
    logger: options.logger,
    persistExpEvent: options.persistExpEvent ?? options.storage?.persistExpEvent,
  }).start();

  const workerRecordOptions = options.workerRecords;
  // 同一 service 组合根只创建这一份订阅与 stale 定时器，因此同一 dataDir 没有第二个实例并发标记。
  const workerRecords = workerRecordOptions
    ? createWorkerRecordService({
        recordStore: createNodeWorkerRecordStore({
          dataDir: workerRecordOptions.dataDir,
          logger: options.logger,
        }),
        getTaskResult: workerRecordOptions.getTaskResult,
        getState: () => store.getState(),
        logger: options.logger,
      })
    : null;

  // ===== ④ 任务执行环**启动**（构造前移到 ② 之前，见「④前」段；mission_1797017966689_24 · R1）=====
  // start / 开机交还 / 调度泵的时序**不变**：执行环订阅总线上的 task.*，仍晚于 runtime.start() 起
  //   （否则漏事件）—— 前移的只是构造（纯接线：无订阅、无副作用；订阅与开机交还都在 start() 里）。
  let stopTaskExecution: (() => void) | null = null;
  let dispatchPump: DispatchPumpService | null = null;
  let stopDispatchPump: (() => void) | null = null;
  if (taskService) {
    const stopExecutionLoop = taskService.start();
    // 回调里的控制流收窄会失效（taskService 是外层可空变量）⇒ 钉一个非空别名给订阅回调用。
    const executionLoop = taskService;
    /**
     * 世界态恢复之后再交还一次（@since task_1796767995938_7）。
     *
     * why 光有下面「开机交还」那一行不够：service 开机是**大厅态**，任务不进内存态（boot.ts 只恢复
     *   角色 / 单位，快照也不带任务）；库里的 queued 行要到 `project.enter` 装载（整份替换 store）
     *   才进 WorldState，而装载**不发 task.queued** ⇒ 没有执行环认领 ⇒ 永久停在 queued。
     *   `project.changed` 是 core 在「装载完成 + 写完 activeInstanceId」之后广播的权威信号
     *   （见 core/runtime.ts 的 project.enter 四拍）⇒ 此刻 WorldState 里的 queued 任务就是待交还的全部。
     * why 可以反复调：`requeueOnBoot` 幂等（已在内存队列里的不重复入，非 queued 的不碰）
     *   ⇒ 切走再切回不会重复执行；退出副本（instanceId = null）不是世界态恢复，不触发。
     */
    const stopRequeueOnRestore = onWorldEvent((event) => {
      if (event.type !== 'project.changed' || event.instanceId === null) return;
      executionLoop.requeueOnBoot();
    });
    stopTaskExecution = (): void => {
      stopExecutionLoop();
      stopRequeueOnRestore();
    };
    // 开机交还（@since task_1796767995938_7）：执行环已订阅总线、挂单已水合之后再交还队列。
    taskService.requeueOnBoot();

    // ⑤ 调度泵（SAC B05；SAC FIX2 · F-06 起**缺省开**）：签票与熔断器读口都走上面这同一个执行环实例。
    //   此前要调用方显式传 `dispatchPump` 才起，而组合根（boot.ts）从没传过 ⇒ 泵在产品里一次都没起过。
    //   现在缺省 = 起：接了执行环、有数据目录，泵就在本进程跑；`dispatchPump: false` 显式关；
    //   环境变量 STRATIX_DISPATCH_PUMP 是运行方的总闸，压过以上两种。wake 端口仍是日志实现（B05b 接真适配器）。
    if (options.dispatchPump !== false) {
      if (!dispatchPumpSwitchEnabled(process.env[DISPATCH_PUMP_SWITCH_ENV])) {
        warn('[Stratix][service] 调度泵被 STRATIX_DISPATCH_PUMP 关闭：本进程不起泵');
      } else {
        const pumpSettings = options.dispatchPump ?? {};
        // taskService 非空 ⇔ options.taskExecution 给了（两者同生同死，见「④前」段）——
        //   收窄穿不进这个 if（它判的是 taskService），故用 `?.` 读，语义与原来逐字相同。
        const pumpDataDir = pumpSettings.dataDir ?? options.taskExecution?.dataDir;
        if (pumpDataDir === undefined) {
          if (options.dispatchPump !== undefined) {
            warn('[Stratix][service] 接了调度泵但没给数据目录：泵没有启动（leader 租约文件要有地方落）');
          }
        } else {
          // 链落库口（SAC E16）：与 task-service 的 persistTask 同一来源（铁律 6：service 进程独占写）。
          // 提到闭包外：TS 的控制流收窄穿不进回调，闭包里读 options.taskExecution 会误报 undefined。
          const persistLinkTask = options.taskExecution?.persistTask ?? options.storage?.persistTask;
          const pump = createDispatchPumpService({
            ...pumpSettings,
            dataDir: pumpDataDir,
            logger: pumpSettings.logger ?? options.logger,
            warn: pumpSettings.warn ?? warn,
            ports: {
              getState: () => store.getState(),
              issueWakeTicket: (input) => executionLoop.issueWakeTicket(input),
              rateLimitSnapshot: () => executionLoop.rateLimitSnapshot(),
              // worker 进程退出有人管（SAC FIX4b · R3-02）：无显式结局 ⇒ failed + worker_exited_without_result。
              endPullTaskRound: (request) => executionLoop.endPullTaskRound(request),
              // 退出上报的票据召回（SAC FIX5 · R4-03）：泵按票 secret 召回认领 epoch，收尾必带 fencing。
              recallConsumedWakeTicket: (secret) => executionLoop.recallConsumedWakeTicket(secret),
              // 工作链三口（SAC E16 · 会话衔接）：读 store 世界态里任务的 link 字段 / 函数式写回 +
              // 落库（与 task-service 的 persistTask 同一来源 —— 快照全量 upsert，链随任务走）/
              // goal 轨迹最新一行（分数信号；判据 1 的输入）。
              // why 接在组合根而不是留给调用方：链记账写的是 store 世界态（真相唯一，铁律 1），
              //   没人接线的话链只活在 adapter 内存里，重启即失、投影永远漂移。
              getTaskLink: (taskId) =>
                store.getState().tasks?.find((task) => task.id === taskId)?.link,
              setTaskLink: (taskId, link) => {
                const next = store.setState((state) => ({
                  ...state,
                  tasks: state.tasks
                    ? state.tasks.map((item) => (item.id === taskId ? { ...item, link } : item))
                    : state.tasks,
                }));
                const updated = next.tasks?.find((item) => item.id === taskId);
                if (updated === undefined || persistLinkTask === undefined) return;
                try {
                  persistLinkTask(taskEventToRecord(updated));
                } catch (error) {
                  warn(
                    `[Stratix][service] 工作链落库失败（任务=${taskId}）：${
                      error instanceof Error ? error.message : String(error)
                    }`
                  );
                }
              },
              readTaskScore: (taskId) => {
                const task = store.getState().tasks?.find((item) => item.id === taskId);
                return task === undefined ? null : readLatestGoalTrailLine(pumpDataDir, task);
              },
              // 合同修订回路（@since task_1797742123403_1）：泵把工作区里的提问文件抬成一条真提问。
              //   走 worker 协议里**同一条**记账路径（askPullTaskQuestion）⇒ 父会话在「需要你」里
              //   看得到，与 worker 直接调 stratix_task_question 的可见面逐字同款。
              askPullTaskQuestion: (request) => executionLoop.askPullTaskQuestion(request),
              // 派单式任务没有认领概念 ⇒ 合同提问直接挂到 pipeline（与 worker 协议那条路同一份纯函数）。
              //   写 store 世界态（真相唯一，铁律 1）+ 落库（与 task-service 的 persistTask 同来源）。
              patchTaskPipeline: (taskId, pipeline) => {
                const next = store.setState((state) => ({
                  ...state,
                  tasks: state.tasks
                    ? state.tasks.map((item) => (item.id === taskId ? { ...item, pipeline } : item))
                    : state.tasks,
                }));
                const updated = next.tasks?.find((item) => item.id === taskId);
                if (updated === undefined || persistLinkTask === undefined) return;
                try {
                  persistLinkTask(taskEventToRecord(updated));
                } catch (error) {
                  warn(
                    `[Stratix][service] 合同提问落库失败（任务=${taskId}）：${
                      error instanceof Error ? error.message : String(error)
                    }`,
                  );
                }
              },
            },
          });
          dispatchPump = pump;
          pump.start();
          stopDispatchPump = (): void => pump.stop();
        }
      }
    }
  } else {
    if (options.dispatchPump) {
      warn('[Stratix][service] 接了调度泵但没接任务执行环：泵没有启动（它签的票要在执行环的票台里才认）');
    }
    stopTaskExecution = onWorldEvent((event) => {
      if (event.type !== 'task.queued') return;
      warn('[Stratix][service] 未接任务执行环：任务只落 queued，不会被执行（接入 taskExecution 端口即可）');
    });
  }

  // 晚于执行环订阅，且处理只进 Promise 队列：完成路径先在当前调用栈落全文，随后才异步读结果信封。
  const stopWorkerRecords = workerRecords?.start() ?? null;

  let stopped = false;
  const stop = (): void => {
    if (stopped) return;
    stopped = true;
    // 逆序收：先停 WorkerRecord 旁路，再停调度泵与执行环，最后退养成回路和 runtime。
    stopWorkerRecords?.();
    stopDispatchPump?.();
    stopTaskExecution?.();
    stopProgression();
    stopRuntime();
  };

  return { store, runtime, character, mission, task, session, taskService, dispatchPump, chatPersister, stop };
}

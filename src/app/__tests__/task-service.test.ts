/**
 * 集成测试：角色任务执行服务（app/services/task-service.ts，task_037）。
 * transport 全打桩（脚本化事件序列 / 可挂起的受控脚本），core 侧用真 store + 真 task manager，
 * 覆盖任务规格的六个面：
 *   1. 出队守门：agent 未检出 / 未绑 kind / 角色不在档 → 任务直接 failed（不进 transport）；
 *   2. 每角色 FIFO + 并发 1：排队按序执行，同一时刻一个角色只有一轮在跑；
 *   3. 会话隔离：spawn 恒不带 sessionId（不复用聊天会话）、session 事件不回写角色档案也不透传
 *      （steer S1 起：worker 会话 id 记进任务行的 session_id 列，见文末「worker 会话 id 记账」）；
 *   4. persona 内嵌：每轮任务指令都拼角色设定（任务无续发，每轮都是首发）；
 *   5. 相位回报与落库：queued/running 快照随事件落，completed 落全文（状态里只有摘要）；
 *   6. 失败不自动重试：error 事件 / transport 抛异常 → failed 即终态，队列继续走下一条。
 *
 * 总线隔离靠 resetBus()（service 直连 core/bus 单例，与 game-save-coordinator 同一手法）。
 */

import { emitState, emitWorldEvent, onWorldEvent, resetBus } from '../../core/bus';
import { createMissionManager } from '../../core/mission';
import { buildNeedsYouSummary } from '../../core/needs-you/needs-you-summary';
import { createSessionManager } from '../../core/session';
import type { SessionEvent } from '../../core/session/types';
import {
  createQueuedTask,
  createTaskManager,
  DEFAULT_QUESTION_TIMEOUT_MS,
  DEFAULT_WAKE_TICKET_TTL_MS,
  WAKE_TICKET_HOLD_MS,
} from '../../core/task';
import type { CoreStore } from '../../core/store';
import { createStore } from '../../core/store';
import {
  createMemoryTaskClaimCredentialStore,
  createTaskClaimCredentialService,
  type TaskClaimCredentialVerification,
} from '../services/task-claim-credential';
import type {
  AgentKind,
  CharacterTask,
  CharacterView,
  DetectedAgent,
  ExpSource,
  TaskDeliveryContract,
  WorldEvent,
  WorldState,
} from '../../core/types';
import {
  DEFAULT_CLAIM_LEASE_MS,
  MISSION_TITLE_PENDING,
  PULL_TASK_UNASSIGNED_CHARACTER_ID,
} from '../../core/types';
import { mkdtemp, rm, writeFile } from 'fs/promises';
import os from 'os';
import path from 'path';
import type { SpawnOptions, TransportEvent, TransportUsage } from '../services/cli-transport/transport';
import { buildContractQuestionPromptBlock } from '../services/dispatch-contract-question';
import { DEFAULT_EXP_WEIGHTS } from '../services/exp-config';
import { createNodeTaskContinuationStore } from '../services/persistence/task-continuation-store-node';
import {
  buildResumedTaskPrompt,
  buildTaskPrompt,
  buildTaskWorkspaceBlock,
  createTaskService,
  DEFAULT_TASK_TIMEOUT_MS,
  extractGeneratedTaskTitle,
  extractPlanDraft,
  MAX_GENERATED_TASK_TITLE,
  ORPHAN_STEER_REDELIVERY_MAX_ATTEMPTS,
  guardTaskCharacter,
  PULL_LEASE_SWEEP_INTERVAL_MS,
  PULL_SCOPE_TOKEN_LEASE_GRACE_MS,
  TASK_APPROVAL_RESUME_PROMPT,
  TASK_MSG_NOT_INSTALLED,
  TASK_MSG_NO_PROFILE,
  TASK_MSG_RESUME_LOST,
  TASK_MSG_UNBOUND,
  TASK_PLAN_INSTRUCTION,
  TEAM_PLAN_EVALUATION_TASK_PREFIX,
  taskErrorText,
  taskOfflineReason,
  type PullClaimOutcome,
  type TaskServiceDeps,
  type PullClaimSuccess,
  type TaskPersistRecord,
  type TaskService,
  type TaskTransportFactory,
} from '../services/task-service';
import type {
  TaskContinuationEntry,
  TaskContinuationRecord,
  TaskContinuationStore,
} from '../services/task-continuation-store';
import type { TaskSteerAuditEntry } from '../services/task-service';
import { parseTaskArtifactsJson } from '../services/task-artifacts';
import { taskFailureCode } from '../services/task-result';
import { createProjectContextProvider } from '../services/project-context';
import type {
  TaskWorkspaceDeliveryReview,
  TaskWorkspaceLease,
  TaskWorkspaceLeaseRef,
  TaskWorkspaceLifecycle,
  TaskWorkspacePrepareInput,
  TaskWorkspaceSettleInput,
} from '../services/task-workspace-lifecycle';

// ============================================================================
// 夹具
// ============================================================================

const character: CharacterView = {
  id: 'ch-1',
  name: '阿尔法',
  persona: '冷静的战术分析师。',
  level: 1,
  experience: 0,
  agentKind: 'claude-code',
  skinId: null,
  externalSessionId: 'chat-sess-1', // 故意带聊天会话 id：任务绝不能透传它（会话隔离断言点）
};

/** plan-first 人设（task_049 路径①：手写标记 —— personaPlanFirst 判定的词）。 */
const planFirstCharacter: CharacterView = {
  ...character,
  id: 'ch-3',
  name: '参谋长',
  persona: '严谨的参谋长。\n# 行为规则 RULES\n- 先出计划，经批准后再执行',
};

const otherCharacter: CharacterView = { ...character, id: 'ch-2', name: '贝塔' };

const detectedClaude: DetectedAgent = {
  kind: 'claude-code',
  tier: 'T1',
  installed: true,
  status: 'installed',
  version: '2.1.0',
  path: '/usr/local/bin/claude',
};

/**
 * 探测器**已就这一条出过结论**、且结论是「没装」（@since task_1798035212011_3）。
 *
 * why 要显式区分这一档：探测快照里**没有**这一条 ≠「没装」——
 *   那只是探测器**还没轮到它**（探测逐条到达，首轮未落地时快照是空的/不完整的）。
 *   判死要的是「探测器报过且明确没装」这一份证据（判死前置双确认的第一确认）。
 */
const detectedClaudeMissing: DetectedAgent = {
  kind: 'claude-code',
  tier: 'T1',
  installed: false,
  status: 'not-installed',
  version: null,
  path: null,
};

/** 一次 spawn 的记账。 */
interface SpawnRecord {
  readonly prompt: string;
  readonly options: SpawnOptions | undefined;
  /** 这一轮用的是哪个 agent 种类（续段必须与重启前一致 ⇒ 断言点）。 */
  readonly kind: AgentKind;
}

type Script = (record: SpawnRecord) => AsyncGenerator<TransportEvent>;
function scripted(...events: TransportEvent[]): Script {
  return async function* script(): AsyncGenerator<TransportEvent> {
    for (const event of events) yield event;
  };
}

/** 挂起脚本：先吐 events，等外部 release 再吐尾部（把执行「卡在半路」验并发纪律）。 */
function gated(events: TransportEvent[], tail: TransportEvent[] = []): {
  script: Script;
  release(): void;
} {
  let resolveRelease: () => void = () => { /* 占位，start 后替换 */ };
  const released = new Promise<void>((resolve) => {
    resolveRelease = resolve;
  });
  const script: Script = async function* script(): AsyncGenerator<TransportEvent> {
    for (const event of events) yield event;
    await released;
    for (const event of tail) yield event;
  };
  return { script, release: () => resolveRelease() };
}

/**
 * 打桩 transport 工厂：按调用次序消耗脚本（脚本用尽后复用最后一个）。
 *
 * `stampRunIds`：真实传输层在派单侧注了 `SpawnOptions.runId` 时，会给本轮每条事件盖
 *   `runId` + `seq`（流内从 1 递增）—— run 回执观测（beginRun.observe）**只认带本轮
 *   runId 的事件**，不盖就没有回执落台账（孤儿判死闸永远打不开）。缺省不盖 ⇒ 既有用例零影响。
 */
function makeFactory(
  scripts: Script[],
  stampRunIds = false,
): { factory: TaskTransportFactory; calls: SpawnRecord[] } {
  const calls: SpawnRecord[] = [];
  let index = 0;
  const factory: TaskTransportFactory = (kind: AgentKind) => ({
    spawn: (prompt: string, options?: SpawnOptions): AsyncIterable<TransportEvent> => {
      const record: SpawnRecord = { prompt, options, kind };
      calls.push(record);
      const script = scripts[Math.min(index, scripts.length - 1)];
      index += 1;
      const source = script(record);
      const runId = options?.runId;
      if (!stampRunIds || runId === undefined) return source;
      return (async function* stamped(): AsyncGenerator<TransportEvent> {
        let seq = 0;
        for await (const event of source) {
          seq += 1;
          yield { ...event, runId, seq } as TransportEvent;
        }
      })();
    },
  });
  return { factory, calls };
}

interface HarnessOptions {
  readonly characters?: readonly CharacterView[];
  readonly detected?: readonly DetectedAgent[] | undefined;
  /** 在线位夹具（@since v3.30，task_054）：离线拦截用；缺省无单位 = 全员在线。 */
  readonly units?: readonly import('../../core/types').UnitView[];
  readonly scripts?: Script[];
  readonly timeoutMs?: number;
  readonly transientOverloadRetry?: TaskServiceDeps['transientOverloadRetry'];
  /** 阻塞提问超时（SAC FIX2 · F-03）；不传 = 服务的缺省 4 小时。 */
  readonly questionTimeoutMs?: number;
  readonly maxTasks?: number;
  /** 经验权重注入（task_039）；缺省走 exp-config 的临时常量（完成 50 / 失败 10 / 轮 5）。 */
  readonly expWeight?: (source: ExpSource) => number;
  /** 流式转发端口注入（task_046）；缺省不接（生产接 hud 任务输出面板）。 */
  readonly onTaskChunk?: (characterId: string, chunk: string) => void;
  /** context-source 注入件（task_053）；缺省不注入。 */
  readonly provideContext?: (characterId: string) => import('../services/stratix-context').StratixContextInput | null;
  /**
   * 项目契约供给口（@since v3.3，task_170 / §8 M0-06）；缺省不注入。
   * 形状 = `ProjectContextSource`（provider 端口）：拿快照（纯数据），块文本由服务侧渲染。
   */
  readonly provideProjectContext?: () => import('../services/project-context').ProjectContextInput | null;
  /** @会话引用解析服务（task_107）；缺省 = 会话域不可用（任务指令里的 @session_ 解析不出来）。 */
  readonly references?: import('../services/session-reference').SessionReferenceService;
  /** transport 异常上报口（@since v3.30，task_054）。 */
  readonly onTransportError?: (kind: AgentKind, code: import('../services/cli-transport/transport').TransportErrorCode) => void;
  /** 入口拦截轻提示口（@since v3.30，task_054）。 */
  readonly notify?: (text: string) => void;
  /**
   * 任务单标题读取口（@since v3.11，task_155）：worker 侧据此判断「标题还待生成」。
   * 缺省 = 没有任务单（标题回写整条通路不启用）。
   */
  readonly missionTitle?: (missionId: string) => string | null;
  /** 标题回写口（@since v3.11，task_155）：把 worker 生成的标题写回任务单。 */
  readonly onMissionTitle?: (missionId: string, title: string) => void;
  /**
   * 审批续段的持久记录 store（@since task_249）；缺省 = 不注入
   * （⇒ 旧降级：挂单只进内存，重启即丢）。
   */
  readonly continuationStore?: TaskContinuationStore;
  /** worktree 租约托管器（@since task_249 恢复接缝用）；缺省 = 无隔离工作区。 */
  readonly workspaceLifecycle?: TaskWorkspaceLifecycle;
  /** 派发 cwd 供给口（声明了 workspace 的任务必须有项目根）。 */
  readonly cwdProvider?: (characterId?: string) => string | undefined;
  /**
   * 会话域注入（@since task_254_02）：钉「模型绑定未生效」那条 step 埋点用。
   * 缺省 = 不注入（不记会话）—— 既有用例的会话面零变化。
   */
  readonly withSessions?: boolean;
  /** 追加指令审计口（steer S2）；缺省不注入。 */
  readonly onTaskSteer?: (entry: TaskSteerAuditEntry) => void;
  /**
   * 可拨时钟（SAC A1 拉取式夹具）：任务域、编组任务域与服务的拉取式簿记共用一个 now。
   * 缺省恒 1234（既有用例的行为不变）。
   */
  readonly now?: () => number;
  /** 严格落库口（SAC A1 认领用）；缺省不注入 ⇒ 认领退回尽力落一次。 */
  readonly persistTaskStrict?: (record: TaskPersistRecord) => void;
  /** transport 回合 token 用量上报口（pull 与直接派单共用兼容端口）。 */
  readonly onPullRoundUsage?: (event: import('../../core/usage/usage-extract').UsageEvent) => void;
  /** 唤醒票 secret 随机源（SAC A1；缺省用 Web Crypto，测试里换成确定性的）。 */
  readonly wakeTicketSecret?: () => string;
  /** 服务日志口（SAC FIX5 · R4-03：过期轮上报归档的轨迹断言用）；缺省静默。 */
  readonly logger?: (line: string) => void;
  /** 作用域凭据口（SAC A3 × A1 接线）；缺省不注入 ⇒ 回执的 scope_token 为 null（既有行为）。 */
  readonly taskClaimCredentials?: TaskServiceDeps['taskClaimCredentials'];
  /**
   * 孤儿收尾巡检周期毫秒（@since task_1798197000441_16）；缺省 = 常量缺省 30s（既有行为）。
   * 单测注入小周期（如 10ms）把「宽限过了没」的等待压进 jest 预算。
   */
  readonly orphanReaperSweepIntervalMs?: number;
  /** 孤儿结算宽限毫秒；缺省 = `ORPHAN_SETTLE_GRACE_MS`（15min）。单测注入 0 = 死亡当拍即到期。 */
  readonly orphanSettleGraceMs?: number;
  /**
   * 给本轮事件盖 runId + seq（@since task_1798203737727_44；缺省 = 不盖 ⇒ 既有用例零影响）。
   * 与真实传输层同款：run 回执观测只认带本轮 runId 的事件 ⇒ 不盖就没有回执台账。
   */
  readonly stampRunIds?: boolean;
}

interface Harness {
  readonly service: ReturnType<typeof createTaskService>;
  readonly manager: ReturnType<typeof createTaskManager>;
  readonly missionManager: ReturnType<typeof createMissionManager>;
  readonly store: CoreStore;
  readonly calls: SpawnRecord[];
  readonly persisted: TaskPersistRecord[];
  /** onTaskSettled 回调收到的终态记录（task_039；完成带全文 / 失败带原因）。 */
  readonly settled: TaskPersistRecord[];
  /** onTaskChunk 端口收到的 (characterId, chunk) 依次记录（task_046）。 */
  readonly chunks: Array<{ characterId: string; chunk: string }>;
  /** onPullRoundUsage 兼容端口收到的 transport 回合用量上报。 */
  readonly roundUsage: import('../../core/usage/usage-extract').UsageEvent[];
  /**
   * 会话事件（@since task_254_02：读「模型绑定未生效」那条 step 埋点）。
   * 没注入会话域时恒空数组（既有夹具行为不变）。
   */
  readonly sessionEvents: () => SessionEvent[];
  setState(patch: Partial<Pick<WorldState, 'characters' | 'detectedAgents' | 'units' | 'missions'>>): void;
}

function makeHarness(options: HarnessOptions = {}): Harness {
  resetBus();
  const store = createStore();
  const detected: readonly DetectedAgent[] | undefined =
    'detected' in options ? options.detected : [detectedClaude];
  store.setState((state) => ({
    ...state,
    characters: [...(options.characters ?? [character, otherCharacter])],
    detectedAgents: detected ? [...detected] : undefined,
    units: [...(options.units ?? [])],
  }));
  const clock = options.now ?? ((): number => 1234);
  const manager = createTaskManager({
    store,
    now: clock,
    createId: (prefix) => `${prefix}_${++idSeq}`,
    maxTasks: options.maxTasks,
  });
  const missionManager = createMissionManager({
    store,
    now: clock,
    createId: (prefix) => `${prefix}_${++idSeq}`,
  });
  const { factory, calls } = makeFactory(options.scripts ?? [scripted()], options.stampRunIds === true);
  const persisted: TaskPersistRecord[] = [];
  const settled: TaskPersistRecord[] = [];
  const chunks: Array<{ characterId: string; chunk: string }> = [];
  // 会话域（@since task_254_02）：真 store + 真 manager + 事件收集器 —— 埋点断言读它。
  //   缺省不注入 ⇒ 既有夹具的会话面零变化（不记会话）。
  const sessionEvents: SessionEvent[] = [];
  const sessionManager = options.withSessions
    ? createSessionManager({
        store,
        persist: {
          persistSession: () => undefined,
          persistEvent: (event) => {
            sessionEvents.push(event);
          },
        },
      })
    : null;
  const roundUsageEvents: import('../../core/usage/usage-extract').UsageEvent[] = [];
  const service = createTaskService({
    getState: () => store.getState(),
    createTransport: factory,
    taskManager: manager,
    persistTask: (record) => persisted.push(record),
    onTaskSettled: (record) => settled.push(record),
    onMissionSettled: (record) => {
      if (!record.missionId) return;
      // completed 落待复核；failed 记检查点并保持 running（mission_1796617843257_126）。
      if (record.status === 'completed') missionManager.settleMission(record.missionId);
      else if (record.status === 'failed') {
        missionManager.noteTaskFailure(record.missionId, record.id, record.output);
      }
    },
    // 编组域写口（@since mission_1797729295653_32）：与真实宿主同款 ——
    //   main-entry.ts:2578 / stratix-service.ts:705 都把整个 core mission manager 当窄口传进来，
    //   于是「运营死因 ⇒ 编组回 pending」这条新语义在夹具里也真跑得到（不接 ⇒ 退留痕档）。
    missionReassign: missionManager,
    pushNotice: (notice) => store.pushNotice(notice),
    onTaskChunk: options.onTaskChunk ?? ((characterId, chunk) => chunks.push({ characterId, chunk })),
    expWeight: options.expWeight,
    provideContext: options.provideContext,
    provideProjectContext: options.provideProjectContext,
    references: options.references,
    timeoutMs: options.timeoutMs,
    transientOverloadRetry: options.transientOverloadRetry,
    onTransportError: options.onTransportError,
    ...(options.questionTimeoutMs !== undefined ? { questionTimeoutMs: options.questionTimeoutMs } : {}),
    notify: options.notify,
    missionTitle: options.missionTitle,
    onMissionTitle: options.onMissionTitle,
    continuationStore: options.continuationStore,
    workspaceLifecycle: options.workspaceLifecycle,
    cwdProvider: options.cwdProvider,
    ...(sessionManager ? { sessions: sessionManager } : {}),
    ...(options.onTaskSteer ? { onTaskSteer: options.onTaskSteer } : {}),
    ...(options.now ? { now: options.now } : {}),
    ...(options.persistTaskStrict ? { persistTaskStrict: options.persistTaskStrict } : {}),
    ...(options.wakeTicketSecret ? { wakeTicketSecret: options.wakeTicketSecret } : {}),
    ...(options.logger ? { logger: options.logger } : {}),
    ...(options.taskClaimCredentials ? { taskClaimCredentials: options.taskClaimCredentials } : {}),
    ...(options.orphanReaperSweepIntervalMs !== undefined
      ? { orphanReaperSweepIntervalMs: options.orphanReaperSweepIntervalMs }
      : {}),
    ...(options.orphanSettleGraceMs !== undefined
      ? { orphanSettleGraceMs: options.orphanSettleGraceMs }
      : {}),
    // 回合用量记录器恒接（默认只记数组；额外给了观察口就再转发一次 —— 抛错由服务侧兜底）。
    onPullRoundUsage: (event: import('../../core/usage/usage-extract').UsageEvent) => {
      options.onPullRoundUsage?.(event);
      roundUsageEvents.push(event);
    },
  });
  const stop = service.start();
  harnessStops.push(stop);
  return {
    service,
    manager,
    missionManager,
    store,
    calls,
    persisted,
    settled,
    roundUsage: roundUsageEvents,
    chunks,
    sessionEvents: (): SessionEvent[] => [...sessionEvents],
    setState: (patch) => store.setState((state) => ({ ...state, ...patch })),
  };
}

let idSeq = 0;
const harnessStops: Array<() => void> = [];
const tempDirs: string[] = [];

/** 临时数据目录（Node 落盘 store 用）。 */
async function tempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

/**
 * 内存版续段记录 store（@since task_249）：**跨 TaskService 实例共享** ⇒ 能模拟重启。
 *
 * why 要能塞"损坏记录"：`invalid` 槽直接给出 taskId + 原因，
 *   用来验"损坏记录 ⇒ 诚实 failed、零 spawn"，不必每次都去改磁盘文件。
 */
interface MemoryContinuationStore extends TaskContinuationStore {
  readonly records: Map<string, TaskContinuationRecord>;
  readonly invalid: Map<string, string>;
}

function makeMemoryContinuationStore(): MemoryContinuationStore {
  const records = new Map<string, TaskContinuationRecord>();
  const invalid = new Map<string, string>();
  return {
    records,
    invalid,
    save(record: TaskContinuationRecord): void {
      records.set(record.taskId, record);
    },
    remove(taskId: string): void {
      records.delete(taskId);
      invalid.delete(taskId);
    },
    get(taskId: string): TaskContinuationEntry | null {
      const reason = invalid.get(taskId);
      if (reason !== undefined) return { status: 'invalid', taskId, reason };
      const record = records.get(taskId);
      return record ? { status: 'ok', taskId, record } : null;
    },
    list(): readonly TaskContinuationEntry[] {
      const broken = [...invalid.entries()].map(([taskId, reason]) =>
        ({ status: 'invalid' as const, taskId, reason })
      );
      const valid = [...records.values()].map((record) =>
        ({ status: 'ok' as const, taskId: record.taskId, record })
      );
      return [...broken, ...valid];
    },
  };
}

/** worktree 托管器打桩（@since task_249 恢复接缝用）：记录 prepare / restore / settle。 */
interface FakeWorkspaceLifecycle extends TaskWorkspaceLifecycle {
  readonly prepared: TaskWorkspacePrepareInput[];
  readonly restored: TaskWorkspaceLeaseRef[];
  readonly settled: TaskWorkspaceSettleInput[];
  /** restore 的行为：ok = 找回同一条租约；null = 登记处找不到；throw = 读登记处炸了。 */
  restoreMode: 'ok' | 'null' | 'throw';
}

function makeFakeWorkspaceLifecycle(): FakeWorkspaceLifecycle {
  const prepared: TaskWorkspacePrepareInput[] = [];
  const restored: TaskWorkspaceLeaseRef[] = [];
  const settled: TaskWorkspaceSettleInput[] = [];
  const base = {
    cwd: '/tmp/fake-worktree',
    branch: 'stratix/fake-task',
    baseCommit: 'base-commit-1',
    executionEnvironment: { dataDir: '/tmp/fake-exec/data', logDir: '/tmp/fake-exec/logs' },
  };
  const fake: FakeWorkspaceLifecycle = {
    prepared,
    restored,
    settled,
    restoreMode: 'ok',
    prepare: async (input: TaskWorkspacePrepareInput): Promise<TaskWorkspaceLease> => {
      prepared.push(input);
      return {
        ...base,
        reviewDelivery: async () => null,
        settle: async (settleInput: TaskWorkspaceSettleInput) => {
          settled.push(settleInput);
          return {
            directory: base.cwd,
            branch: base.branch,
            headCommit: 'head-commit-1',
            retained: true,
            artifactDirectory: '/tmp/fake-artifacts',
          };
        },
      };
    },
    restore: async (ref: TaskWorkspaceLeaseRef): Promise<TaskWorkspaceLease | null> => {
      restored.push(ref);
      if (fake.restoreMode === 'null') return null;
      if (fake.restoreMode === 'throw') throw new Error('登记处读不出来');
      return {
        cwd: ref.directory,
        branch: ref.branch,
        baseCommit: ref.baseCommit,
        executionEnvironment: ref.executionEnvironment,
        reviewDelivery: async () => null,
        settle: async (settleInput: TaskWorkspaceSettleInput) => {
          settled.push(settleInput);
          return {
            directory: ref.directory,
            branch: ref.branch,
            headCommit: 'head-commit-1',
            retained: true,
            artifactDirectory: '/tmp/fake-artifacts',
          };
        },
      };
    },
  };
  return fake;
}

beforeEach(() => {
  idSeq = 0;
  resetBus();
  harnessStops.length = 0;
});

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

afterEach(() => {
  harnessStops.forEach((stop) => stop());
});

/** 等微任务跑几拍（fire-and-forget 的 runTask 只能靠微任务推进：每个事件约 2 跳，给足裕量）。 */
async function flush(times = 24): Promise<void> {
  for (let i = 0; i < times; i += 1) await Promise.resolve();
}

/** 用 manager 造一条真任务（守门过 → 直接入队执行），返回任务 id。 */
function assign(h: Harness, prompt: string, characterId = 'ch-1'): CharacterTask {
  const task = h.manager.assignTask({ characterId, prompt });
  // assignTask 同步发 task.queued → service 的订阅是同步回调 → 已入队（可能已 pump）。
  expect(task).not.toBeNull();
  return task as CharacterTask;
}

// ============================================================================
// 纯函数
// ============================================================================

describe('guardTaskCharacter：出队守门', () => {
  const state = { characters: [character], detectedAgents: [detectedClaude], units: [] };

  test('三条全过 → ok（返回角色与 kind）', () => {
    const guard = guardTaskCharacter(state, 'ch-1');
    expect(guard.ok).toBe(true);
    if (guard.ok) expect(guard.kind).toBe('claude-code');
  });

  test('角色不在档 / 未绑 kind / 未检出 / 快照缺失 → 拒（与 chat-service 同三条，文案独立）', () => {
    expect(guardTaskCharacter(state, 'ghost')).toEqual({ ok: false, reason: TASK_MSG_NO_PROFILE });
    expect(guardTaskCharacter({ ...state, characters: [{ ...character, agentKind: null }] }, 'ch-1')).toEqual({
      ok: false,
      reason: TASK_MSG_UNBOUND,
    });
    expect(guardTaskCharacter({ ...state, detectedAgents: [] }, 'ch-1')).toEqual({
      ok: false,
      reason: TASK_MSG_NOT_INSTALLED,
    });
    expect(guardTaskCharacter({ characters: [character], detectedAgents: undefined, units: [] }, 'ch-1')).toEqual({
      ok: false,
      reason: TASK_MSG_NOT_INSTALLED,
    });
  });
});

describe('buildTaskPrompt：persona 内嵌（任务语境）', () => {
  test('引导语 + 角色设定 + 任务指令；设定在前指令在后；persona 空则只发原文', () => {
    const prompt = buildTaskPrompt(character, '侦察北门');
    expect(prompt).toContain('阿尔法');
    expect(prompt).toContain('冷静的战术分析师');
    expect(prompt).toContain('侦察北门');
    expect(prompt.indexOf('角色设定')).toBeLessThan(prompt.indexOf('任务指令'));

    expect(buildTaskPrompt({ ...character, persona: '   ' }, '干活')).toBe('干活');
  });
});

describe('taskErrorText：错误码 → 人话原因', () => {
  test('带码带消息', () => {
    expect(taskErrorText('timeout', '等了 600 秒')).toBe('执行超时：等了 600 秒');
    expect(taskErrorText('idle_timeout', '连续 180000ms 无输出')).toBe('空闲超时：连续 180000ms 无输出');
    expect(taskErrorText('output_budget_exceeded', '超过 10000 条')).toBe('输出预算耗尽：超过 10000 条');
    expect(taskErrorText('spawn_failed', 'no such file')).toBe('CLI 拉起失败：no such file');
  });
});

// ============================================================================
// 出队与执行编排
// ============================================================================

describe('单任务执行：相位回报 + 全文落库 + 超时透传', () => {
  test('queued → running → completed；spawn 带 persona 且不带 sessionId；库里有全文', async () => {
    const h = makeHarness({
      scripts: [
        scripted(
          { type: 'session', sessionId: 'task-sess-9' }, // worker 会话 id：steer S1 起所有任务都记下并落库
          { type: 'message', text: '北门无敌情。' },
          { type: 'message', text: '一切正常。' },
          { type: 'done', exitCode: 0, text: '北门无敌情。一切正常。', sessionId: 'task-sess-9' }
        ),
      ],
    });
    const task = assign(h, '侦察北门');
    await flush();

    expect(h.calls).toHaveLength(1);
    // persona 内嵌；整条信封 = 拼装函数同源（任务没声明 workspace ⇒ 工作区段写「无独立工作区」）
    expect(h.calls[0].prompt).toBe(
      buildTaskPrompt(character, '侦察北门', undefined, undefined, {
        workspaceBlock: buildTaskWorkspaceBlock({ taskId: task.id, cwd: null, branch: null }),
      })
    );
    expect(h.calls[0].options?.sessionId ?? null).toBeNull(); // 会话隔离：不复用聊天 sessionRef
    expect(h.calls[0].options?.timeoutMs).toBe(DEFAULT_TASK_TIMEOUT_MS); // 10min 档
    expect(h.calls[0].options?.executionEnvironment).toEqual({});
    expect(h.calls[0].options).not.toHaveProperty('idleTimeoutMs');
    expect(h.calls[0].options).not.toHaveProperty('maxOutputEvents');

    const stored = h.store.getState().tasks![0];
    expect(stored).toMatchObject({ status: 'completed', startedAt: 1234, endedAt: 1234 });
    expect(stored.output).toBe('北门无敌情。一切正常。'); // 短输出摘要=全文

    // 落库四段：queued 快照 → running 快照 → running 快照（记下 worker 会话 id 的同一拍，steer S1）→ completed 全文
    expect(h.persisted.map((r) => r.status)).toEqual(['queued', 'running', 'running', 'completed']);
    const final = h.persisted.at(-1)!;
    expect(final.output).toBe('北门无敌情。一切正常。'); // 全文（= 状态摘要，短文场景）
    // steer S1（mission_1796770596115_10）：常规任务也记 worker 会话 id，终态快照带着它落库
    expect(final.sessionId).toBe('task-sess-9');
    expect(h.persisted[2]).toMatchObject({ status: 'running', sessionId: 'task-sess-9' });
    // 角色档案的聊天会话 id 没被动过（任务不写档案）
    expect(h.store.getState().characters[0].externalSessionId).toBe('chat-sess-1');
  });

  test('任务 timeoutMs=1800000 覆盖服务默认值，首轮 spawn 收到 1800000 且快照落库', async () => {
    const h = makeHarness({
      timeoutMs: 120_000,
      scripts: [scripted({ type: 'done', exitCode: 0, text: '长任务完成', sessionId: null })],
    });
    const task = h.manager.assignTask({ characterId: 'ch-1', prompt: '长代码修复', timeoutMs: 1_800_000 });
    expect(task).not.toBeNull();
    await flush();

    expect(h.calls).toHaveLength(1);
    expect(h.calls[0].options?.timeoutMs).toBe(1_800_000);
    expect(h.persisted.filter((record) => record.id === task!.id)).toHaveLength(3);
    expect(
      h.persisted.filter((record) => record.id === task!.id).every((record) => record.timeoutMs === 1_800_000)
    ).toBe(true);
  });

  test('任务级 idle 阈值与输出事件预算透传首轮，且随每份快照落库', async () => {
    const h = makeHarness({
      scripts: [scripted({ type: 'done', exitCode: 0, text: '完成', sessionId: null })],
    });
    const task = h.manager.assignTask({
      characterId: 'ch-1',
      prompt: '带执行护栏的任务',
      idleTimeoutMs: 45_000,
      maxOutputEvents: 321,
    });
    expect(task).not.toBeNull();
    await flush();

    expect(h.calls[0].options).toMatchObject({ idleTimeoutMs: 45_000, maxOutputEvents: 321 });
    const snapshots = h.persisted.filter((record) => record.id === task!.id);
    expect(snapshots).toHaveLength(3);
    expect(snapshots.every((record) => record.idleTimeoutMs === 45_000)).toBe(true);
    expect(snapshots.every((record) => record.maxOutputEvents === 321)).toBe(true);
  });

  test('超长输出：状态里是截断摘要，库里是全文', async () => {
    const full = 'x'.repeat(5000);
    const h = makeHarness({
      scripts: [scripted({ type: 'message', text: full }, { type: 'done', exitCode: 0, text: full, sessionId: null })],
    });
    assign(h, '写一篇长报告');
    await flush();

    const stored = h.store.getState().tasks![0];
    expect(stored.output.length).toBe(2001); // MAX_TASK_SUMMARY_LEN + 省略号
    expect(stored.output.endsWith('…')).toBe(true);
    expect(h.persisted.at(-1)!.output).toBe(full); // 库里全文
  });

  test('空输出 → 占位文案（completed 不静默）', async () => {
    const h = makeHarness({
      scripts: [scripted({ type: 'tool_use', tool: 'Bash', input: {}, id: 't1' }, { type: 'done', exitCode: 0, text: '', sessionId: null })],
    });
    assign(h, '跑个脚本');
    await flush();
    expect(h.store.getState().tasks![0].output).toBe('（任务完成，无文本输出）');
    expect(h.service.isBusy('ch-1')).toBe(false);
  });
});

describe('直接派单 transport 回合实耗上报', () => {
  test('首发 done：input/output/cached/model 原值进入既有观察口，每轮恰好一条', async () => {
    const h = makeHarness({
      scripts: [scripted(
        { type: 'message', text: '直接任务完成' },
        {
          type: 'done',
          exitCode: 0,
          text: '直接任务完成',
          sessionId: null,
          usage: { input: 120, output: 40, total: 160, cached: 80 },
          model: 'openclaw/qwen3-coder-plus',
        },
      )],
    });
    const task = assign(h, '直接派单实耗');
    await flush();

    expect(h.store.getState().tasks?.find((item) => item.id === task.id)?.status).toBe('completed');
    expect(h.roundUsage).toEqual([{
      taskId: task.id,
      round: 0,
      inputTokens: 120,
      cachedTokens: 80,
      outputTokens: 40,
      model: 'openclaw/qwen3-coder-plus',
      at: expect.any(Number),
    }]);
  });

  test('首发 nonzero_exit 携最后用量也入账；无 model 不补写，无 usage 不写事件', async () => {
    const errored = makeHarness({
      scripts: [scripted(
        { type: 'message', text: '已实际运行' },
        {
          type: 'error',
          code: 'nonzero_exit',
          message: 'exit 1',
          usage: { input: 71, output: 9, total: 80, cached: 6 },
          model: 'openclaw/qwen3-coder-plus',
        },
      )],
    });
    const failedTask = assign(errored, '失败后保留实耗');
    await flush();
    expect(errored.store.getState().tasks?.find((item) => item.id === failedTask.id)?.status).toBe('failed');
    expect(errored.roundUsage).toEqual([{
      taskId: failedTask.id,
      round: 0,
      inputTokens: 71,
      cachedTokens: 6,
      outputTokens: 9,
      model: 'openclaw/qwen3-coder-plus',
      at: expect.any(Number),
    }]);

    const noModel = makeHarness({
      scripts: [scripted({
        type: 'done', exitCode: 0, text: '完成', sessionId: null,
        usage: { input: 5, output: 2, total: 7 },
      })],
    });
    const noModelTask = assign(noModel, '模型未自报');
    await flush();
    expect(noModel.roundUsage).toEqual([{
      taskId: noModelTask.id,
      round: 0,
      inputTokens: 5,
      outputTokens: 2,
      at: expect.any(Number),
    }]);
    expect(noModel.roundUsage[0]).not.toHaveProperty('model');

    const noUsage = makeHarness({
      scripts: [scripted({
        type: 'done', exitCode: 0, text: '完成', sessionId: null,
        model: 'openclaw/qwen3-coder-plus',
      })],
    });
    assign(noUsage, '用量未自报');
    await flush();
    expect(noUsage.roundUsage).toEqual([]);
  });

  test('瞬时过载：退避吞掉的真实 error 与耗尽后上送的合成 error 都不记', async () => {
    const exhausted = makeHarness({
      now: () => Date.now(),
      transientOverloadRetry: {
        baseMs: 1,
        maxWaitMs: 1,
        random: () => 0,
        sleep: async () => true,
      },
      scripts: [scripted({
        type: 'error', code: 'rate_limited', rateLimitKind: 'transient', message: '503',
        usage: { input: 90, output: 1, total: 91 }, model: 'openclaw/qwen-transient',
      })],
    });
    assign(exhausted, '瞬时过载退避耗尽');
    await flush(160);

    expect(exhausted.calls).toHaveLength(1);
    expect(exhausted.store.getState().tasks?.[0]).toMatchObject({
      status: 'failed',
      output: expect.stringContaining('瞬时503退避耗尽（次数上限）'),
    });
    expect(exhausted.roundUsage).toEqual([]);
  });

  test('steer：被中止的首轮与续轮各自只报一次，续轮 cached/model 原值保留', async () => {
    const stuck = gated(
      [{ type: 'session', sessionId: 'sess-usage-steer' }],
      [{
        type: 'error', code: 'aborted', message: 'steer',
        usage: { input: 11, output: 2, total: 13 }, model: 'openclaw/qwen-first',
      }],
    );
    const h = makeHarness({
      scripts: [
        stuck.script,
        scripted({
          type: 'done', exitCode: 0, text: '续轮完成', sessionId: 'sess-usage-steer',
          usage: { input: 31, output: 7, total: 38, cached: 4 }, model: 'openclaw/qwen-steer',
        }),
      ],
    });
    const task = assign(h, '首发后追加指令');
    await flush();
    expect(await h.service.steerTask(task.id, '接着做', 'operator')).toMatchObject({ ok: true });
    stuck.release();
    await flush();

    expect(h.roundUsage).toEqual([
      {
        taskId: task.id, round: 0, inputTokens: 11, outputTokens: 2,
        model: 'openclaw/qwen-first', at: expect.any(Number),
      },
      {
        taskId: task.id, round: 0, inputTokens: 31, cachedTokens: 4, outputTokens: 7,
        model: 'openclaw/qwen-steer', at: expect.any(Number),
      },
    ]);
  });

  test('审批 continuation：计划轮无 usage 不记，续段 done 的实耗完整入账', async () => {
    const h = makeHarness({
      characters: [planFirstCharacter],
      scripts: [
        planRoundScript(),
        scripted({
          type: 'done', exitCode: 0, text: '续段完成', sessionId: 'plan-sess-7',
          usage: { input: 53, output: 13, total: 66, cached: 8 }, model: 'openclaw/qwen-continuation',
        }),
      ],
    });
    const task = assign(h, '先计划再执行', 'ch-3');
    await flush();
    expect(h.roundUsage).toEqual([]);

    h.manager.approveTask(task.id);
    await flush();
    expect(h.store.getState().tasks?.find((item) => item.id === task.id)?.status).toBe('completed');
    expect(h.roundUsage).toEqual([{
      taskId: task.id,
      round: 0,
      inputTokens: 53,
      cachedTokens: 8,
      outputTokens: 13,
      model: 'openclaw/qwen-continuation',
      at: expect.any(Number),
    }]);
  });
});

describe('mission 终态回报（task_076）', () => {
  test('completed → 落待复核（awaiting_review，不直接关单）；missionId 随每份快照落库；Notice 带来源与关联 id', async () => {
    const h = makeHarness({
      scripts: [scripted({ type: 'message', text: '完成' }, { type: 'done', exitCode: 0, text: '完成', sessionId: null })],
    });
    h.setState({
      missions: [{ id: 'mission-1', title: '收复北门', phase: 'running', unitIds: [], createdAt: 1 }],
    });

    h.manager.assignTask({ characterId: 'ch-1', prompt: '侦察北门', missionId: 'mission-1' });
    await flush();

    // 任务完成 ≠ 关单：编组任务落待复核，done 只认复核后的显式关闭。
    expect(h.store.getState().missions[0].phase).toBe('awaiting_review');
    expect(h.persisted.map((record) => record.status)).toEqual(['queued', 'running', 'completed']);
    expect(h.persisted.every((record) => record.missionId === 'mission-1')).toBe(true);
    expect(h.store.getState().notices).toEqual(expect.arrayContaining([
      expect.objectContaining({ source: 'app/task-service', missionId: 'mission-1', level: 'info' }),
    ]));
  });

  test('failed（内容类）→ 保持 running + 检查点含任务 id 与原因（mission_1796617843257_126），Notice 关联 mission', async () => {
    const h = makeHarness({
      // 内容类失败（CLI 报错）⇒ 既有连坐语义：一个字不改（mission_1796617843257_126）。
      //   why 不用 timeout：timeout 自 mission_1797729295653_32 起是**运营死因** ⇒ 走改道档
      //   （下面那条用例钉它），本用例继续钉「内容类失败 ⇒ 保持 running + 检查点」这条既有口径。
      scripts: [scripted({ type: 'error', message: '干砸了', code: 'cli_error' })],
    });
    h.setState({
      missions: [{ id: 'mission-2', title: '守住西门', phase: 'running', unitIds: [], createdAt: 1 }],
    });

    const task = h.manager.assignTask({ characterId: 'ch-1', prompt: '增援西门', missionId: 'mission-2' });
    await flush();

    const mission = h.store.getState().missions[0];
    expect(h.store.getState().tasks![0].status).toBe('failed');
    expect(mission.phase).toBe('running');
    expect(mission.checkpoints).toHaveLength(1);
    expect(mission.checkpoints?.[0].note).toContain(task!.id);
    expect(mission.checkpoints?.[0].note).toContain('干砸了');
    expect(h.store.getState().notices).toEqual(expect.arrayContaining([
      expect.objectContaining({
        source: 'app/task-service',
        missionId: 'mission-2',
        level: 'warn',
        text: expect.stringContaining('保持 running'),
      }),
    ]));
  });

  test('failed（运营死因 timeout）→ 编组**不连坐**：相位回 pending + 留痕含 mission_deferred（mission_1797729295653_32）', async () => {
    const h = makeHarness({
      scripts: [scripted({ type: 'error', message: '等了 3600 秒', code: 'timeout' })],
    });
    h.setState({
      missions: [{ id: 'mission-2', title: '守住西门', phase: 'running', unitIds: [], createdAt: 1 }],
    });

    const task = h.manager.assignTask({ characterId: 'ch-1', prompt: '增援西门', missionId: 'mission-2' });
    await flush();

    const mission = h.store.getState().missions[0];
    expect(h.store.getState().tasks![0].status).toBe('failed');
    // 墙钟截断归因在时序、不在「这单做砸了」⇒ 编组**不连坐 cancelled**：相位回 pending（可再次 confirm 重派）。
    expect(mission.phase).toBe('pending');
    expect(mission.checkpoints).toHaveLength(1);
    expect(mission.checkpoints?.[0].note).toContain('mission_deferred');
    expect(mission.checkpoints?.[0].note).toContain(task!.id);
    expect(h.store.getState().notices).toEqual(expect.arrayContaining([
      expect.objectContaining({
        source: 'app/task-service',
        missionId: 'mission-2',
        level: 'warn',
        text: expect.stringContaining('mission_deferred'),
      }),
    ]));
  });

  test('无 missionId 的普通任务保持原行为：快照无关联键，不发 mission Notice', async () => {
    const h = makeHarness({
      scripts: [scripted({ type: 'done', exitCode: 0, text: '完成', sessionId: null })],
    });
    assign(h, '普通任务');
    await flush();

    expect(h.store.getState().tasks![0].status).toBe('completed');
    expect(h.persisted.every((record) => record.missionId === undefined)).toBe(true);
    expect(h.store.getState().notices.some((notice) => notice.source === 'app/task-service')).toBe(false);
  });
});

describe('守门拦截：不进 transport，直接 failed', () => {
  test('agent 未检出（探测器已出结论：明确未装）→ 任务 failed 且原因可读；状态里看得见；transport 零调用', async () => {
    // 夹具给的是「探测器报过这一条且结论是没装」—— 判死证据齐 ⇒ 照旧判死（@since task_1798035212011_3）。
    const h = makeHarness({ detected: [detectedClaudeMissing], scripts: [scripted()] });
    assign(h, '干活');
    await flush();

    const task = h.store.getState().tasks![0];
    expect(task).toMatchObject({ status: 'failed' });
    expect(task.output).toBe(TASK_MSG_NOT_INSTALLED);
    expect(task.startedAt).toBeNull(); // 没开过工（queued 直达 failed）
    expect(h.calls).toHaveLength(0);
    expect(h.persisted.map((r) => r.status)).toEqual(['queued', 'failed']);
  });

  test('未绑 kind 同口径；队列不被死任务堵死（第二条正常执行）', async () => {
    const h = makeHarness({ scripts: [scripted({ type: 'message', text: 'ok' }, { type: 'done', exitCode: 0, text: 'ok', sessionId: null })] });
    h.setState({ characters: [character, { ...otherCharacter, agentKind: null }] }); // ch-2 在档但未绑 kind
    assign(h, '第一条（未绑定）', 'ch-2');
    assign(h, '第二条', 'ch-1');
    await flush();

    const tasks = h.store.getState().tasks!;
    expect(tasks[0]).toMatchObject({ status: 'failed', characterId: 'ch-2' });
    expect(tasks[1]).toMatchObject({ status: 'completed', characterId: 'ch-1' });
    expect(h.calls).toHaveLength(1);
  });
});

// ============================================================================
// 判死前置双确认（@since task_1798035212011_3 · mission_1797931348321_4）
// ============================================================================

describe('启动对账判死竞态：detector 首轮未落地不得判死', () => {
  test('① detector 未就这一条出结论 ⇒ 任务不判死、留在队列；探测器落地后正常跑', async () => {
    // 首轮未落地的快照：探测是**逐条**到达的，这一刻快照里还没有 claude-code 这一条
    //   （「没有这一条」≠「没装」—— 那只是还没轮到它）。
    const h = makeHarness({
      detected: [],
      scripts: [scripted({ type: 'done', exitCode: 0, text: '完成', sessionId: null })],
    });
    assign(h, '干活');
    await flush();

    const task = h.store.getState().tasks![0];
    expect(task).toMatchObject({ status: 'queued' }); // 没被判死
    expect(task.output).toBe(''); // 没写失败原因
    expect(task.startedAt).toBeNull(); // 没开过工
    expect(h.service.queueLength('ch-1')).toBe(1); // 还在队列里等
    expect(h.calls).toHaveLength(0); // 没进 transport
    expect(h.settled).toHaveLength(0); // 没进终态回调

    // 探测器落地（模拟 core runtime 的 state 广播：core/runtime.ts 的 store.subscribe(emitState)
    //   —— 生产上探测器写 store 即触发这一拍；单测没有 runtime，故手工补这一拍）。
    h.setState({ detectedAgents: [detectedClaude] });
    emitState(h.store.getState());
    await flush();

    expect(h.store.getState().tasks![0]).toMatchObject({ status: 'completed' });
    expect(h.calls).toHaveLength(1);
    expect(h.service.queueLength('ch-1')).toBe(0);
  });

  test('② detector 已出结论且明确未装 ⇒ 照旧 failed，原因不变', async () => {
    const h = makeHarness({ detected: [detectedClaudeMissing], scripts: [scripted()] });
    assign(h, '干活');
    await flush();

    const task = h.store.getState().tasks![0];
    expect(task).toMatchObject({ status: 'failed' });
    expect(task.output).toBe(TASK_MSG_NOT_INSTALLED); // 原因逐字不变
    expect(h.calls).toHaveLength(0);
    expect(h.settled.map((record) => record.output)).toEqual([TASK_MSG_NOT_INSTALLED]);
  });

  test('③ 探测快照只报了别的 kind ⇒ 同样不判死（这一条还没轮到）', async () => {
    // 快照非空、但没有 claude-code 这一条 ⇒ 同样没有「没装」的证据。
    const h = makeHarness({
      detected: [{ ...detectedClaude, kind: 'codex' }],
      scripts: [scripted({ type: 'done', exitCode: 0, text: '完成', sessionId: null })],
    });
    assign(h, '干活');
    await flush();

    expect(h.store.getState().tasks![0]).toMatchObject({ status: 'queued' });
    expect(h.service.queueLength('ch-1')).toBe(1);
    expect(h.calls).toHaveLength(0);

    // 这一条落地（装了）⇒ 正常跑。
    h.setState({ detectedAgents: [{ ...detectedClaude, kind: 'codex' }, detectedClaude] });
    emitState(h.store.getState());
    await flush();

    expect(h.store.getState().tasks![0]).toMatchObject({ status: 'completed' });
    expect(h.calls).toHaveLength(1);
  });
});

describe('FIFO 与并发 1', () => {
  test('同一角色排两条：第一条跑完（release 之前）第二条不动；收尾后立刻接上', async () => {
    const gate1 = gated([{ type: 'message', text: 'A 在跑' }], [
      { type: 'done', exitCode: 0, text: 'A done', sessionId: null },
    ]);
    const h = makeHarness({ scripts: [gate1.script, scripted({ type: 'done', exitCode: 0, text: 'B done', sessionId: null })] });

    assign(h, '任务 A');
    assign(h, '任务 B');
    await flush();

    // A 在半路：只有 A 在跑，B 排队（并发 1）
    expect(h.service.isBusy('ch-1')).toBe(true);
    expect(h.calls).toHaveLength(1);
    expect(h.calls[0].prompt).toContain('任务 A');
    expect(h.store.getState().tasks!.map((t) => t.status)).toEqual(['running', 'queued']);
    expect(h.service.queueLength('ch-1')).toBe(1); // B 还在队列里

    gate1.release();
    await flush();

    expect(h.calls).toHaveLength(2);
    expect(h.calls[1].prompt).toContain('任务 B');
    expect(h.store.getState().tasks!.map((t) => t.status)).toEqual(['completed', 'completed']);
    expect(h.service.isBusy('ch-1')).toBe(false);
  });

  test('不同角色互不阻塞：两角色各一条，同时各跑各的', async () => {
    const gate1 = gated([{ type: 'message', text: 'A' }], [{ type: 'done', exitCode: 0, text: 'A', sessionId: null }]);
    const gate2 = gated([{ type: 'message', text: 'B' }], [{ type: 'done', exitCode: 0, text: 'B', sessionId: null }]);
    const h = makeHarness({ scripts: [gate1.script, gate2.script] });

    assign(h, '任务 A', 'ch-1');
    assign(h, '任务 B', 'ch-2');
    await flush();

    expect(h.calls).toHaveLength(2); // 并发 1 是**每角色**的纪律，不是全局串行
    gate1.release();
    gate2.release();
    await flush();
    expect(h.store.getState().tasks!.every((t) => t.status === 'completed')).toBe(true);
  });

  test('失败不自动重试：error 事件 → failed 终态，下一条照常执行', async () => {
    const h = makeHarness({
      scripts: [
        scripted({ type: 'error', message: '等了 600 秒', code: 'timeout' }),
        scripted({ type: 'done', exitCode: 0, text: 'B ok', sessionId: null }),
      ],
    });
    assign(h, '会失败的任务');
    assign(h, '接力任务');
    await flush();

    const tasks = h.store.getState().tasks!;
    expect(tasks[0]).toMatchObject({ status: 'failed' });
    expect(tasks[0].output).toBe('执行超时：等了 600 秒');
    expect(tasks[1]).toMatchObject({ status: 'completed' });
    expect(h.calls).toHaveLength(2); // 只跑了各一轮，没有重试轮
  });

  test('transport 抛异常 → failed 收尾（任务不会被吊死在 running）', async () => {
    const boom: Script = async function* script(): AsyncGenerator<TransportEvent> {
      yield { type: 'message', text: '半截' };
      throw new Error('适配器炸了');
    };
    const h = makeHarness({ scripts: [boom] });
    assign(h, '危险任务');
    await flush();

    const task = h.store.getState().tasks![0];
    expect(task.status).toBe('failed');
    expect(task.output).toBe('CLI 报错：适配器炸了');
  });

  test('流自然结束无 done → 防御性 failed（runtime 契约上不该发生，发生了也不吊死）', async () => {
    const streamEnd: Script = async function* script(): AsyncGenerator<TransportEvent> {
      yield { type: 'message', text: '话说到一半' };
    };
    const h = makeHarness({ scripts: [streamEnd] });
    assign(h, '怪任务');
    await flush();
    expect(h.store.getState().tasks![0].status).toBe('failed');
  });
});

// ============================================================================
// 取消的队列纪律（@since v3.23，task_047）
// ============================================================================

describe('取消的队列纪律（task_047）', () => {
  test('排队任务被取消：不进 transport（零 spawn）+ cancelled 快照落库 + 队列继续走下一条', async () => {
    const gate = gated([{ type: 'message', text: 'A 在跑' }], [
      { type: 'done', exitCode: 0, text: 'A done', sessionId: null },
    ]);
    const h = makeHarness({
      scripts: [gate.script, scripted({ type: 'done', exitCode: 0, text: 'B done', sessionId: null })],
    });

    assign(h, '任务 A');
    assign(h, '任务 B');
    const tasks = h.store.getState().tasks!;
    const taskB = tasks[tasks.length - 1];
    expect(taskB.status).toBe('queued'); // A 占着执行位，B 在排队

    // B 在排队（A 占着执行位）：取消 B → cancelled，队列剔除；release 后直接泵空，B 零 spawn。
    const outcome = h.manager.cancelTask(taskB.id);
    expect(outcome.ok).toBe(true);
    gate.release();
    await flush();

    expect(h.calls).toHaveLength(1); // 只有 A 进过 transport：cancelled 不进
    expect(h.calls[0].prompt).toContain('任务 A');
    const final = h.store.getState().tasks!;
    expect(final.find((t) => t.id === taskB.id)?.status).toBe('cancelled');
    expect(h.service.isBusy('ch-1')).toBe(false);
    expect(h.persisted.some((r) => r.id === taskB.id && r.status === 'cancelled')).toBe(true); // 审计可见
    expect(h.settled.some((r) => r.id === taskB.id)).toBe(false); // 没跑过：不回流报告
  });

  test('外部直发的 task.cancelled 事件同样剔除队列（取消相位真相源在总线，同帧竞态面）', async () => {
    const gate = gated([{ type: 'message', text: 'A' }], [{ type: 'done', exitCode: 0, text: 'A', sessionId: null }]);
    const h = makeHarness({ scripts: [gate.script] });

    assign(h, '任务 A');
    const queued = assign(h, '要被取消的任务');
    await flush();
    expect(h.service.queueLength('ch-1')).toBe(1);

    // 模拟另一路径（如未来总线直发）发出的取消事件：队列剔除必须生效，不依赖 manager 调用方。
    const cancelled: CharacterTask = { ...queued, status: 'cancelled', endedAt: 9999, output: '任务在排队时被取消' };
    emitWorldEvent({ type: 'task.cancelled', task: cancelled });
    expect(h.service.queueLength('ch-1')).toBe(0);

    gate.release();
    await flush();
    expect(h.calls).toHaveLength(1); // 只有 A 被执行
  });

  test('出队防御：队列里残留的非 queued 任务被跳过（不进 transport），后续任务照常', async () => {
    const gate = gated([{ type: 'message', text: 'A' }], [{ type: 'done', exitCode: 0, text: 'A', sessionId: null }]);
    const h = makeHarness({
      scripts: [gate.script, scripted({ type: 'done', exitCode: 0, text: 'C', sessionId: null })],
    });

    assign(h, '任务 A');
    const stale = assign(h, '僵尸任务（已被外部收尾）');
    assign(h, '任务 C');
    await flush();

    // 绕开 manager（模拟外部直改状态的同帧竞态）：把队列里那条任务直接改成 completed ——
    // task.cancelled 事件不会发（不是取消路径），出队防御必须自己拦住。
    h.store.setState((state) => ({
      ...state,
      tasks: (state.tasks ?? []).map((t) => (t.id === stale.id ? { ...t, status: 'completed' as const, endedAt: 1, output: 'x' } : t)),
    }));
    gate.release();
    await flush();

    expect(h.calls).toHaveLength(2); // A + C 各一轮；僵尸任务零 spawn
    expect(h.calls[0].prompt).toContain('任务 A');
    expect(h.calls[1].prompt).toContain('任务 C');
    expect(h.store.getState().tasks!.every((t) => t.status !== 'running')).toBe(true);
  });

  test('重派：failed 任务的 prompt 派新任务 → 新任务入库并照常执行（新 id，不复用旧任务）', async () => {
    const h = makeHarness({
      scripts: [
        scripted({ type: 'error', message: 'no such file', code: 'spawn_failed' }),
        scripted(
          { type: 'message', text: '重派后干完了' },
          { type: 'done', exitCode: 0, text: '', sessionId: null }
        ),
      ],
    });

    const failed = assign(h, '重派测试任务');
    await flush();
    expect(h.store.getState().tasks![0].status).toBe('failed');

    // 重派 = UI 用原 prompt 构造 task.assign（同 buildTaskAssignCommand），新任务进队执行。
    const fresh = h.manager.assignTask({ characterId: 'ch-1', prompt: failed.prompt });
    expect(fresh?.id).not.toBe(failed.id); // 新任务：失败不自动重试，重派是显式动作
    await flush();

    const tasks = h.store.getState().tasks!;
    expect(tasks.find((t) => t.id === failed.id)?.status).toBe('failed'); // 历史不被改写
    expect(tasks.find((t) => t.id === fresh!.id)).toMatchObject({ status: 'completed', output: '重派后干完了' });
    expect(h.calls).toHaveLength(2); // 两轮各一次：失败轮 + 重派轮
  });
});

describe('单位忙闲派生（经 service 全链路）', () => {
  test('running → 单位 busy；收尾 → idle；战场零改动即可读到（规格⑦）', async () => {
    const gate = gated([{ type: 'message', text: '干活中' }], [
      { type: 'done', exitCode: 0, text: '干完了', sessionId: null },
    ]);
    const h = makeHarness({ scripts: [gate.script] });
    const store = h.store;
    store.setState((state) => ({
      ...state,
      units: [
        { id: 'unit_ch-1', name: '阿尔法', status: 'idle', missionId: null, power: 0, characterId: 'ch-1', skinId: null, appearance: null },
      ],
    }));

    assign(h, '长活');
    await flush();
    expect(store.getState().units[0].status).toBe('busy'); // working 派生 → UnitView 的 busy

    gate.release();
    await flush();
    expect(store.getState().units[0].status).toBe('idle');
  });
});

describe('start/stop 与重复订阅', () => {
  test('stop 后不再消费新任务（订阅退订生效）；重复 start 只订一次', async () => {
    resetBus();
    const store = createStore();
    store.setState((state) => ({
      ...state,
      characters: [character],
      detectedAgents: [detectedClaude],
    }));
    let idSeq = 0;
    const manager = createTaskManager({ store, now: () => 1, createId: (p) => `${p}_${++idSeq}` });
    const { factory, calls } = makeFactory([scripted({ type: 'done', exitCode: 0, text: 'ok', sessionId: null })]);
    const service = createTaskService({
      getState: () => store.getState(),
      createTransport: factory,
      taskManager: manager,
    });

    const stop = service.start();
    manager.assignTask({ characterId: 'ch-1', prompt: '跑一条' });
    await flush();
    expect(calls).toHaveLength(1);

    stop();
    manager.assignTask({ characterId: 'ch-1', prompt: '停服后的任务' });
    await flush();
    expect(calls).toHaveLength(1); // 没再执行
    expect(store.getState().tasks![1].status).toBe('queued'); // 留在队列里，没被消费

    // 重复 start no-op：stop 后再 start 恢复消费，且不双订阅
    const stop2 = service.start();
    manager.assignTask({ characterId: 'ch-1', prompt: '恢复后的任务' });
    await flush();
    // 停服窗口里的派发：task.queued 事件没有订阅者 → service 从未见过它，留在 queued（文档化行为：
    // start 的 JSDoc —— 晚订阅只漏事件不回放）。恢复后新派的任务正常执行。
    expect(calls).toHaveLength(2);
    expect(store.getState().tasks!.map((t) => t.status)).toEqual(['completed', 'queued', 'completed']);
    stop2();
  });
});

describe('事件转发面：非 queued 生命周期事件也走落库', () => {
  test('外部（测试直发）的 task.started / task.failed 快照照样落库', async () => {
    const h = makeHarness({ scripts: [scripted()] });
    const probe: WorldEvent[] = [];
    const off = onWorldEvent((event) => probe.push(event));

    const task: CharacterTask = {
      id: 'task_ext',
      characterId: 'ch-1',
      prompt: '外部任务',
      status: 'queued',
      createdAt: 1,
      startedAt: null,
      endedAt: null,
      output: '',
    };
    emitWorldEvent({ type: 'task.started', task: { ...task, status: 'running', startedAt: 2 } });
    emitWorldEvent({ type: 'task.failed', task: { ...task, status: 'failed', endedAt: 3, output: '外部原因' } });
    await flush();

    expect(h.persisted.map((r) => [r.id, r.status])).toEqual([
      ['task_ext', 'running'],
      ['task_ext', 'failed'],
    ]);
    expect(h.calls).toHaveLength(0); // started/failed 不触发执行
    off();
  });
});

// ============================================================================
// 终态副作用：结果回流回调 + exp.gained（task_039）
// ============================================================================

describe('终态副作用：onTaskSettled 回调 + exp.gained 发射（task_039）', () => {
  /** 订阅总线收集 exp 事件（结束后退订 —— 别把监听漏到后续用例）。 */
  function collectExp(): { events: WorldEvent[]; stop: () => void } {
    const events: WorldEvent[] = [];
    const off = onWorldEvent((event) => {
      if (event.type === 'exp.gained') events.push(event);
    });
    return { events, stop: off };
  }

  test('completed → 回调恰好一次且带全文（不是摘要）+ exp.gained(task_completed, 默认 50)', async () => {
    const full = '北门无敌情。'.repeat(600); // 3000 码点：状态里存摘要，回调必须拿全文
    const h = makeHarness({
      scripts: [scripted({ type: 'message', text: full }, { type: 'done', exitCode: 0, text: full, sessionId: null })],
    });
    const exp = collectExp();
    assign(h, '写一份详尽侦察报告');
    await flush();
    exp.stop();

    expect(h.settled).toHaveLength(1);
    expect(h.settled[0]).toMatchObject({ id: 'task_1', characterId: 'ch-1', status: 'completed' });
    expect(h.settled[0].output).toBe(full); // 全文（与落库口径一致），状态里只是摘要
    expect(exp.events).toEqual([
      { type: 'exp.gained', characterId: 'ch-1', source: 'task_completed', amount: DEFAULT_EXP_WEIGHTS.task_completed },
    ]);
  });

  test('transport 报错 → failed 终态也回调 + 发 exp.gained(task_failed, 默认 10)；恰好各一次不双发', async () => {
    const h = makeHarness({
      scripts: [scripted({ type: 'error', message: '等了 600 秒', code: 'timeout' })],
    });
    const exp = collectExp();
    assign(h, '会失败的任务');
    await flush();
    exp.stop();

    expect(h.settled).toHaveLength(1);
    expect(h.settled[0]).toMatchObject({ status: 'failed' });
    expect(h.settled[0].output).toBe('执行超时：等了 600 秒'); // 失败回调带原因
    expect(exp.events).toEqual([
      { type: 'exp.gained', characterId: 'ch-1', source: 'task_failed', amount: DEFAULT_EXP_WEIGHTS.task_failed },
    ]);
  });

  test('守门拦截（agent 未检出，探测器已出结论：明确未装；没进 transport）→ 同样回调 + 发事件（做过就有收获）', async () => {
    // 判死证据齐（探测器报过这一条且结论是没装）⇒ 照旧 failed（@since task_1798035212011_3）。
    const h = makeHarness({ detected: [detectedClaudeMissing], scripts: [scripted()] });
    const exp = collectExp();
    assign(h, '干活');
    await flush();
    exp.stop();

    expect(h.settled).toHaveLength(1);
    expect(h.settled[0]).toMatchObject({ status: 'failed', output: TASK_MSG_NOT_INSTALLED });
    expect(exp.events).toEqual([
      { type: 'exp.gained', characterId: 'ch-1', source: 'task_failed', amount: DEFAULT_EXP_WEIGHTS.task_failed },
    ]);
  });

  test('注入 expWeight 换算 amount（task_040 接管口）；权重 0 → 该来源整类不发', async () => {
    const h = makeHarness({
      scripts: [scripted({ type: 'done', exitCode: 0, text: 'ok', sessionId: null })],
      expWeight: (source: ExpSource) => (source === 'task_completed' ? 77 : 0),
    });
    const exp = collectExp();
    assign(h, '自定义权重');
    await flush();
    exp.stop();

    expect(h.settled).toHaveLength(1); // 回调照常（权重只影响事件，不影响回流）
    expect(exp.events).toEqual([
      { type: 'exp.gained', characterId: 'ch-1', source: 'task_completed', amount: 77 },
    ]);

    // 权重 0 的失败来源：不发事件，但回流回调不受影响
    const h2 = makeHarness({
      scripts: [scripted({ type: 'error', message: 'boom', code: 'cli_error' })],
      expWeight: () => 0,
    });
    const exp2 = collectExp();
    assign(h2, '会被关掉经验的失败');
    await flush();
    exp2.stop();
    expect(h2.settled).toHaveLength(1);
    expect(exp2.events).toHaveLength(0);
  });

  test('回调抛错不绑架执行回路：任务照常收尾、队列继续、exp 照发', async () => {
    resetBus();
    const store = createStore();
    store.setState((state) => ({
      ...state,
      characters: [character],
      detectedAgents: [detectedClaude],
    }));
    let seq = 0;
    const manager = createTaskManager({ store, now: () => 1, createId: (p) => `${p}_${++seq}` });
    const { factory, calls } = makeFactory([
      scripted({ type: 'done', exitCode: 0, text: 'A ok', sessionId: null }),
      scripted({ type: 'done', exitCode: 0, text: 'B ok', sessionId: null }),
    ]);
    const service = createTaskService({
      getState: () => store.getState(),
      createTransport: factory,
      taskManager: manager,
      onTaskSettled: (): void => {
        throw new Error('回流接线炸了');
      },
      logger: (): void => {
        /* 缺省静默即可（本用例只验证不向外抛） */
      },
    });
    const stop = service.start();
    const exp = collectExp();
    manager.assignTask({ characterId: 'ch-1', prompt: '第一条' });
    manager.assignTask({ characterId: 'ch-1', prompt: '第二条' });
    await flush();
    exp.stop();
    stop();

    expect(store.getState().tasks!.map((t) => t.status)).toEqual(['completed', 'completed']); // 执行没被打断
    expect(calls).toHaveLength(2); // 队列继续走
    expect(exp.events).toHaveLength(2); // exp 照发（回调炸不炸它无感）
  });

  test('外部直发的 task.failed 事件也触发回调与事件（失败相位真相源在总线，不只在 runTask）', async () => {
    const h = makeHarness({ scripts: [scripted()] });
    const exp = collectExp();
    const task: CharacterTask = {
      id: 'task_ext_fail',
      characterId: 'ch-1',
      prompt: '外部任务',
      status: 'running',
      createdAt: 1,
      startedAt: 2,
      endedAt: null,
      output: '',
    };
    emitWorldEvent({ type: 'task.failed', task: { ...task, status: 'failed', endedAt: 3, output: '外部原因' } });
    await flush();
    exp.stop();

    expect(h.settled).toHaveLength(1);
    expect(h.settled[0]).toMatchObject({ id: 'task_ext_fail', status: 'failed', output: '外部原因' });
    expect(exp.events).toEqual([
      { type: 'exp.gained', characterId: 'ch-1', source: 'task_failed', amount: DEFAULT_EXP_WEIGHTS.task_failed },
    ]);
  });
});

// ============================================================================
// 流式输出转发端口：onTaskChunk（task_046 —— hud 任务输出面板的实时 tail 视图）
// ============================================================================

describe('流式转发：onTaskChunk 端口（task_046）', () => {
  test('message 事件的 chunk 按到达顺序转发（与 output 拼接同一顺序）', async () => {
    const h = makeHarness({
      scripts: [
        scripted(
          { type: 'session', sessionId: 'one-shot' },
          { type: 'message', text: '第一段' },
          { type: 'message', text: '第二段' },
          { type: 'done', exitCode: 0, text: '第一段第二段', sessionId: null }
        ),
      ],
    });
    assign(h, '流式任务');
    await flush();

    expect(h.chunks).toEqual([
      { characterId: 'ch-1', chunk: '第一段' },
      { characterId: 'ch-1', chunk: '第二段' },
    ]);
    // 终态全文 = 转发 chunk 的拼接（同一份数据，两条出口）
    expect(h.settled[0]?.output).toBe(h.chunks.map((c) => c.chunk).join(''));
  });

  test('session / tool_use / tool_result 不转发（任务结果只收 message 文本）', async () => {
    const h = makeHarness({
      scripts: [
        scripted(
          { type: 'session', sessionId: 'one-shot' },
          { type: 'tool_use', tool: 'Bash', input: {}, id: 't1' },
          { type: 'tool_result', tool: 'Bash', text: '工具回执', id: 't1' },
          { type: 'message', text: '结论' },
          { type: 'done', exitCode: 0, text: '结论', sessionId: null }
        ),
      ],
    });
    assign(h, '带工具调用的任务');
    await flush();

    expect(h.chunks).toEqual([{ characterId: 'ch-1', chunk: '结论' }]);
  });

  test('多角色并行：chunk 各归各的 characterId（互不串台）', async () => {
    const h = makeHarness({
      scripts: [
        async function* script() {
          yield { type: 'message', text: '甲的流' } as TransportEvent;
          await new Promise((r) => setTimeout(r, 5)); // 微压栈，让两条执行交错
          yield { type: 'done', exitCode: 0, text: '甲的流', sessionId: null } as TransportEvent;
        },
        async function* script() {
          yield { type: 'message', text: '乙的流' } as TransportEvent;
          yield { type: 'done', exitCode: 0, text: '乙的流', sessionId: null } as TransportEvent;
        },
      ],
    });
    assign(h, '甲的任务', 'ch-1');
    assign(h, '乙的任务', 'ch-2');
    await flush();

    const byCharacter = new Map(h.chunks.map((c) => [c.characterId, c.chunk]));
    expect(byCharacter.get('ch-1')).toBe('甲的流');
    expect(byCharacter.get('ch-2')).toBe('乙的流');
  });

  test('回调抛错不绑架执行回路：任务照常 completed，后续 chunk 照常转发', async () => {
    const received: string[] = [];
    let calls = 0;
    const h = makeHarness({
      scripts: [
        scripted(
          { type: 'message', text: '第一段' },
          { type: 'message', text: '第二段' },
          { type: 'done', exitCode: 0, text: '第一段第二段', sessionId: null }
        ),
      ],
      onTaskChunk: (characterId, chunk) => {
        calls += 1;
        if (calls === 1) throw new Error('观察口炸了');
        received.push(chunk);
      },
    });
    assign(h, '抛错也要跑完');
    await flush();

    expect(calls).toBe(2); // 第一次抛了，第二次照转（fire-and-forget）
    expect(received).toEqual(['第二段']);
    expect(h.settled[0]).toMatchObject({ status: 'completed', output: '第一段第二段' });
  });

  test('守门拦截的任务（从未进 transport）零转发', async () => {
    // 探测器已就这一条出过结论、结论是「没装」⇒ 判死证据齐 ⇒ 出队即 failed（@since task_1798035212011_3）。
    const h = makeHarness({ detected: [detectedClaudeMissing] });
    assign(h, '注定跑不起来的任务');
    await flush();

    expect(h.chunks).toEqual([]);
    expect(h.settled[0]).toMatchObject({ status: 'failed' });
  });
});

// ============================================================================
// 成果物解析落列（task_048）
// ============================================================================

describe('成果物解析落列：completed 才携带 artifacts（task_048）', () => {
  const DIFF_OUTPUT = [
    '我来处理这个任务。',
    '',
    'diff --git a/src/a.ts b/src/a.ts',
    '@@ -1,2 +1,3 @@',
    '-old line',
    '+new line',
    '+extra line',
    '',
    '已完成修改，测试通过。',
  ].join('\n');

  test('done 全文可解析 → completed 落库记录与 settled 回调都带 artifacts JSON', async () => {
    const h = makeHarness({
      scripts: [scripted({ type: 'message', text: DIFF_OUTPUT }, { type: 'done', exitCode: 0, text: DIFF_OUTPUT, sessionId: null })],
    });
    assign(h, '改两个文件');
    await flush();

    const final = h.persisted.at(-1)!;
    expect(final.status).toBe('completed');
    const artifacts = parseTaskArtifactsJson(final.artifacts);
    expect(artifacts?.files).toEqual([{ path: 'src/a.ts', added: 2, removed: 1 }]);
    expect(artifacts?.summary).toBe('已完成修改，测试通过。');
    // settled 回调携带同一份序列化串（消费方 task-report / 面板各自反序列化）
    expect(h.settled[0].artifacts).toBe(final.artifacts);
  });

  test('前置快照（queued / running）不解析不带字段 —— 成果物只在 completed 有意义', async () => {
    // 挂起脚本：吐一段 message 后卡住（执行停在 running），此刻已落 queued + running 两段快照。
    const stuck = gated(
      [{ type: 'message', text: 'working' }],
      [{ type: 'done', exitCode: 0, text: '干完了', sessionId: null }]
    );
    const h = makeHarness({ scripts: [stuck.script] });
    assign(h, '干活');
    await flush();
    const statuses = h.persisted.map((r) => r.status);
    expect(statuses).toEqual(expect.arrayContaining(['queued', 'running']));
    for (const record of h.persisted) {
      if (record.status !== 'completed') expect(record.artifacts).toBeUndefined();
    }
  });

  test('纯叙述输出（解析不出文件）→ artifacts 缺省（空串不占字段，报告格式不变）', async () => {
    const h = makeHarness({
      scripts: [scripted({ type: 'done', exitCode: 0, text: '北门无敌情，一切正常。', sessionId: null })],
    });
    assign(h, '侦察北门');
    await flush();
    expect(h.persisted.at(-1)!.status).toBe('completed');
    expect(h.persisted.at(-1)!.artifacts).toBeUndefined();
  });

  test('failed 不带 artifacts（没产出，不是产出不明）', async () => {
    // 判死证据齐（探测器报过这一条且结论是没装）⇒ 照旧 failed（@since task_1798035212011_3）。
    const h = makeHarness({ detected: [detectedClaudeMissing], scripts: [scripted()] });
    assign(h, '干活');
    await flush();
    expect(h.persisted.at(-1)!.status).toBe('failed');
    expect(h.persisted.at(-1)!.artifacts).toBeUndefined();
  });
});


// ============================================================================
// 审批门（task_049）：plan-first 挂起 / 批准续发 / 驳回落位
// ============================================================================

describe('buildTaskPrompt：plan-first 追加计划指令', () => {
  test('plan-first 人设 → 尾部追加【工作方式】节（含标记词与「单独一行」约束）', () => {
    const prompt = buildTaskPrompt(planFirstCharacter, '重构登录模块');
    expect(prompt).toContain('【任务指令】');
    expect(prompt.indexOf('【任务指令】')).toBeLessThan(prompt.indexOf('【工作方式】'));
    expect(prompt.endsWith(TASK_PLAN_INSTRUCTION)).toBe(true);
    expect(TASK_PLAN_INSTRUCTION).toContain('PLAN_WAIT');
    expect(TASK_PLAN_INSTRUCTION).toContain('单独一行');
  });

  test('普通人设不追加（没声明就不走门 —— 指令是协议义务，不能强加）', () => {
    const prompt = buildTaskPrompt(character, '干活');
    expect(prompt).not.toContain('PLAN_WAIT');
    expect(prompt).not.toContain('【工作方式】');
  });

  test('persona 空的 plan-first 退化为纯指令（空 persona 无从判定，也不内嵌）', () => {
    expect(buildTaskPrompt({ ...planFirstCharacter, persona: '   ' }, '干活')).toBe('干活');
  });
});

describe('extractPlanDraft：挂起检测与标记剥离（纯函数）', () => {
  test('独占一行的标记命中（容忍前后空白 / CRLF）；返回剥离后 trim 的计划草稿', () => {
    const output = '一、摸底\r\n二、动手\r\n  PLAN_WAIT  \r\n';
    expect(extractPlanDraft(output)).toBe('一、摸底\n二、动手');
  });

  test('多个标记行全部剥离；标记在中间也命中（后面的文本留在草稿里）', () => {
    expect(extractPlanDraft('PLAN_WAIT\n计划\nPLAN_WAIT')).toBe('计划');
    expect(extractPlanDraft('前半\nPLAN_WAIT\n后半')).toBe('前半\n后半');
  });

  test('空计划也挂起（空串草稿 —— 空卡自然会被驳回，检测不越权裁决）', () => {
    expect(extractPlanDraft('PLAN_WAIT\n')).toBe('');
  });

  test('没标记行 → null（普通收尾）；写进句子里的不算（必须是独占一行）', () => {
    expect(extractPlanDraft('计划如下：先 PLAN_WAIT 再继续')).toBeNull();
    expect(extractPlanDraft('正常输出，没有标记')).toBeNull();
    expect(extractPlanDraft('')).toBeNull();
  });
});

/** plan-first 标准计划轮脚本：session 事件 + 计划正文 + 标记行 + done（带 sessionId）。 */
function planRoundScript(): Script {
  return scripted(
    { type: 'session', sessionId: 'plan-sess-7' },
    { type: 'message', text: '一、摸底。\n二、动手。\nPLAN_WAIT\n' },
    { type: 'done', exitCode: 0, text: '一、摸底。\n二、动手。\nPLAN_WAIT\n', sessionId: 'plan-sess-7' }
  );
}

describe('审批门全链（plan-first：挂起 → 批准 → 同 session 续发 → 完成）', () => {
  test('计划轮结束 → awaiting_approval：plan 剥离标记存档、事件面、占位（队列不前进）', async () => {
    const h = makeHarness({ characters: [planFirstCharacter], scripts: [planRoundScript()] });
    const events: string[] = [];
    const off = onWorldEvent((event) => {
      if (event.type.startsWith('task.')) events.push(event.type);
    });

    const task = assign(h, '重构登录模块', 'ch-3');
    await flush();

    // 状态：awaiting_approval，plan 已剥离标记行
    const stored = h.store.getState().tasks![0];
    expect(stored).toMatchObject({ status: 'awaiting_approval' });
    expect(stored.plan).toBe('一、摸底。\n二、动手。');
    expect(stored.plan).not.toContain('PLAN_WAIT');
    expect(stored.output).toBe(''); // 挂起相位无摘要（计划全文在 plan 字段）

    // 事件面：三条生命周期事件齐发，没有 completed / failed（挂起不是终态）。
    // 顺序不锁：task.queued 的订阅回调里 pump 同步 startTask —— started 可能先于 queued
    // 落到本订阅者（总线是同步广播，订阅顺序决定次序；锁顺序等于锁实现细节）。
    expect(events).toEqual(expect.arrayContaining(['task.queued', 'task.started', 'task.awaiting_approval']));
    expect(events).not.toContain('task.completed');
    expect(events).not.toContain('task.failed');

    // 落库：queued → running → running（记下会话 id 的同一拍，steer S1）→ awaiting（output=计划全文，plan 列同存）
    expect(h.persisted.map((r) => r.status)).toEqual(['queued', 'running', 'running', 'awaiting_approval']);
    const awaitingRecord = h.persisted.at(-1)!;
    expect(awaitingRecord.sessionId).toBe('plan-sess-7'); // steer S1：会话 id 随挂起快照落库
    expect(awaitingRecord.output).toBe('一、摸底。\n二、动手。');
    expect(awaitingRecord.plan).toBe('一、摸底。\n二、动手。');

    // 不 settle（挂起不是终态：无回流、无 exp）
    expect(h.settled).toHaveLength(0);

    // 占位：再派一条 → 排队不动（审批门占着执行位，busy 不释放）
    const second = h.manager.assignTask({ characterId: 'ch-3', prompt: '下一件事' });
    expect(second).not.toBeNull();
    await flush();
    expect(h.calls).toHaveLength(1); // 只有计划轮一次 spawn
    expect(h.store.getState().tasks!.find((t) => t.id === second!.id)?.status).toBe('queued');
    off();
  });

  test('批准 → 同 session 续发短指令（不重嵌 persona）→ 完成收尾 + 队列续泵', async () => {
    const h = makeHarness({
      characters: [planFirstCharacter],
      scripts: [
        planRoundScript(),
        scripted(
          { type: 'session', sessionId: 'plan-sess-7' },
          { type: 'message', text: '按计划做完了。' },
          { type: 'done', exitCode: 0, text: '按计划做完了。', sessionId: 'plan-sess-7' }
        ),
        scripted({ type: 'done', exitCode: 0, text: '下一件事完成。', sessionId: null }),
      ],
    });
    const task = assign(h, '重构登录模块', 'ch-3');
    await flush();

    // 批准走命令同款落点（runtime 的 task.approve 就是调 manager.approveTask）
    h.manager.approveTask(task.id);
    await flush();

    // 续发：同 session + 短指令（persona / 计划都在会话上下文里，不重述）
    expect(h.calls).toHaveLength(2);
    expect(h.calls[1].options?.sessionId).toBe('plan-sess-7');
    expect(h.calls[1].prompt).toBe(TASK_APPROVAL_RESUME_PROMPT);
    expect(h.calls[1].prompt).not.toContain('角色设定');

    // 完成：状态摘要 + 全文落库 + plan 溯源存档 + settle 一次
    const stored = h.store.getState().tasks!.find((t) => t.id === task.id);
    expect(stored).toMatchObject({ status: 'completed', output: '按计划做完了。' });
    const finalRecord = h.persisted.filter((r) => r.id === task.id).at(-1)!;
    expect(finalRecord.status).toBe('completed');
    expect(finalRecord.output).toBe('按计划做完了。');
    expect(finalRecord.plan).toBe('一、摸底。\n二、动手。'); // 这单是按哪份计划做完的
    expect(h.settled).toHaveLength(1);
    expect(h.settled[0]).toMatchObject({ id: task.id, status: 'completed' });

    // 队列续泵：占位期间排队的下一条已开跑
    const second = h.manager.assignTask({ characterId: 'ch-3', prompt: '下一件事' });
    await flush();
    expect(h.calls).toHaveLength(3);
    expect(second).not.toBeNull();
  });

  test('任务 timeout / idle / 输出预算在批准后的续段仍生效', async () => {
    const h = makeHarness({
      characters: [planFirstCharacter],
      scripts: [
        planRoundScript(),
        scripted({ type: 'done', exitCode: 0, text: '续段完成', sessionId: 'plan-sess-7' }),
      ],
    });
    const task = h.manager.assignTask({
      characterId: 'ch-3',
      prompt: '长代码修复',
      timeoutMs: 1_800_000,
      idleTimeoutMs: 180_000,
      maxOutputEvents: 10_000,
    });
    expect(task).not.toBeNull();
    await flush();
    expect(h.store.getState().tasks![0].status).toBe('awaiting_approval');

    h.manager.approveTask(task!.id);
    await flush();

    expect(h.calls).toHaveLength(2);
    expect(h.calls.map((call) => call.options?.timeoutMs)).toEqual([1_800_000, 1_800_000]);
    expect(h.calls.map((call) => call.options?.idleTimeoutMs)).toEqual([180_000, 180_000]);
    expect(h.calls.map((call) => call.options?.maxOutputEvents)).toEqual([10_000, 10_000]);
  });

  test('驳回 → 保持待批并写 rejectedAt：占位与续段记录保留、不结算不续泵', async () => {
    const h = makeHarness({
      characters: [planFirstCharacter],
      scripts: [planRoundScript(), scripted({ type: 'done', exitCode: 0, text: '下一件事完成。', sessionId: null })],
    });
    const task = assign(h, '重构登录模块', 'ch-3');
    await flush();
    expect(h.store.getState().tasks![0].status).toBe('awaiting_approval');

    const second = h.manager.assignTask({ characterId: 'ch-3', prompt: '下一件事' });
    h.manager.rejectTask(task.id);
    await flush();

    const stored = h.store.getState().tasks!.find((t) => t.id === task.id)!;
    expect(stored).toMatchObject({ status: 'awaiting_approval', rejectedAt: expect.any(Number) });
    expect(stored.plan).toBe('一、摸底。\n二、动手。');
    const rejectedRecord = h.persisted.filter((r) => r.id === task.id).at(-1)!;
    expect(rejectedRecord).toMatchObject({
      status: 'awaiting_approval',
      output: '一、摸底。\n二、动手。',
      rejectedAt: expect.any(Number),
    });
    expect(rejectedRecord.plan).toBe('一、摸底。\n二、动手。');

    expect(h.settled.filter((r) => r.id === task.id)).toHaveLength(0);
    expect(h.calls).toHaveLength(1);
    expect(second).not.toBeNull();
  });

  test('session 丢失（CLI 未回 / 无 session 事件）→ 续发退回首发拼装（persona + 计划全文重述）', async () => {
    const h = makeHarness({
      characters: [planFirstCharacter],
      scripts: [
        scripted(
          { type: 'message', text: '计划A\nPLAN_WAIT\n' },
          { type: 'done', exitCode: 0, text: '计划A\nPLAN_WAIT\n', sessionId: null }
        ),
        scripted({ type: 'done', exitCode: 0, text: '干完了。', sessionId: null }),
      ],
    });
    const task = assign(h, '干活', 'ch-3');
    await flush();
    expect(h.store.getState().tasks![0].status).toBe('awaiting_approval');

    h.manager.approveTask(task.id);
    await flush();

    expect(h.calls).toHaveLength(2);
    expect(h.calls[1].options?.sessionId ?? null).toBeNull(); // 无会话可复用
    const stored = h.store.getState().tasks![0];
    // 退回首发语义：persona 内嵌 + 计划全文重述（与 035 会话延续的 fallback 同口径）
    expect(h.calls[1].prompt).toBe(
      buildResumedTaskPrompt(planFirstCharacter, stored, '计划A', undefined, undefined, {
        workspaceBlock: buildTaskWorkspaceBlock({ taskId: task.id, cwd: null, branch: null }),
      })
    );
    expect(h.calls[1].prompt).toContain('参谋长');
    expect(h.calls[1].prompt).toContain('计划A');
    expect(h.store.getState().tasks![0].status).toBe('completed');
  });

  test('普通人设碰巧输出标记行 → 不走门（没指令就没有协议义务），普通完成收尾', async () => {
    const h = makeHarness({
      scripts: [
        scripted(
          { type: 'message', text: '报告里提到了 PLAN_WAIT\n' },
          { type: 'done', exitCode: 0, text: '报告里提到了 PLAN_WAIT\n', sessionId: null }
        ),
      ],
    });
    assign(h, '写报告');
    await flush();
    expect(h.store.getState().tasks![0].status).toBe('completed');
    expect(h.store.getState().tasks![0].plan).toBeUndefined();
    expect(h.persisted.filter((r) => r.status === 'awaiting_approval')).toHaveLength(0);
  });

  test('未接持久 store 的宿主（渲染侧降级，行为不变）：重启后批准 → failed 兑底，不留无人驾驶的 running', async () => {
    const h = makeHarness({ characters: [planFirstCharacter], scripts: [planRoundScript()] });
    const task = assign(h, '重构登录模块', 'ch-3');
    await flush();
    expect(h.store.getState().tasks![0].status).toBe('awaiting_approval');

    // 模拟重启：停掉服务（挂单表随之消失，挂起快照已在库里），再起一个新服务实例
    harnessStops.splice(0).forEach((stop) => stop());
    const factory = makeFactory([scripted()]);
    const persisted: TaskPersistRecord[] = [];
    const settled: TaskPersistRecord[] = [];
    const restarted: TaskService = createTaskService({
      getState: () => h.store.getState(),
      createTransport: factory.factory,
      taskManager: h.manager,
      persistTask: (record) => persisted.push(record),
      onTaskSettled: (record) => settled.push(record),
      timeoutMs: DEFAULT_TASK_TIMEOUT_MS,
    });
    harnessStops.push(restarted.start());

    h.manager.approveTask(task.id);
    await flush();

    // 找不到挂单 → failTask 兑底（诚实报错比挂着假装在跑好）
    const stored = h.store.getState().tasks!.find((t) => t.id === task.id);
    expect(stored).toMatchObject({ status: 'failed', output: TASK_MSG_RESUME_LOST });
    expect(settled).toHaveLength(1);
    expect(factory.calls).toHaveLength(0); // 没有人真的续发
  });
});

// ============================================================================
// 审批续段跨重启恢复（task_249 / AGENT-AUTOLOOP P0-1）
// ============================================================================

/** 假的 @会话引用解析服务（引用块固定，便于断言"重讲时带上引用"）。 */
const fakeReferences: import('../services/session-reference').SessionReferenceService = {
  resolve: () => ({
    ok: true,
    block: '<引用会话 昨天那场>\n要点：登录页\n</引用会话>',
    targetIds: ['sess-ref-1'],
    invalid: [],
  }),
};

describe('审批续段跨重启恢复（task_249）：挂单不再随进程一起消失', () => {
  test('完整 TaskService 重建：批准只续发一次，kind/cwd/branch/baseCommit/session/引用/进程环境与重启前一致', async () => {
    const dataDir = await tempDir('stratix-continuation-');
    const store = createNodeTaskContinuationStore({ dataDir });
    const lifecycle = makeFakeWorkspaceLifecycle();
    const h = makeHarness({
      characters: [planFirstCharacter],
      scripts: [planRoundScript()],
      continuationStore: store,
      workspaceLifecycle: lifecycle,
      cwdProvider: () => '/tmp/project-root',
      references: fakeReferences,
    });
    const task = h.manager.assignTask({
      characterId: 'ch-3',
      prompt: '重构登录模块',
      workspace: { branch: 'stratix/fake-task', retain: true },
    });
    expect(task).not.toBeNull();
    await flush();
    expect(h.store.getState().tasks![0].status).toBe('awaiting_approval');

    // 挂起形成的同一拍：续段上下文已落盘（版本化记录）
    const persisted = store.get(task!.id);
    expect(persisted?.status).toBe('ok');
    if (persisted?.status !== 'ok') throw new Error('续段记录未落盘');
    expect(persisted.record).toMatchObject({
      taskId: task!.id,
      characterId: 'ch-3',
      kind: 'claude-code',
      sessionId: 'plan-sess-7',
      referenceBlock: '<引用会话 昨天那场>\n要点：登录页\n</引用会话>',
      prompt: '重构登录模块',
      plan: '一、摸底。\n二、动手。',
      state: 'awaiting_approval',
    });
    expect(persisted.record.workspaceLeaseRef).toMatchObject({
      taskId: task!.id,
      directory: '/tmp/fake-worktree',
      branch: 'stratix/fake-task',
      baseCommit: 'base-commit-1',
      executionEnvironment: { dataDir: '/tmp/fake-exec/data', logDir: '/tmp/fake-exec/logs' },
    });

    // 模拟重启：停掉服务 A，新起一个 TaskService（同一持久 store + 同一 core 状态）
    harnessStops.splice(0).forEach((stop) => stop());
    const factory = makeFactory([
      scripted(
        { type: 'message', text: '续段完成' },
        { type: 'done', exitCode: 0, text: '续段完成', sessionId: 'plan-sess-7' }
      ),
    ]);
    const restarted: TaskService = createTaskService({
      getState: () => h.store.getState(),
      createTransport: factory.factory,
      taskManager: h.manager,
      continuationStore: store,
      workspaceLifecycle: lifecycle,
      cwdProvider: () => '/tmp/project-root',
      references: fakeReferences,
      timeoutMs: DEFAULT_TASK_TIMEOUT_MS,
    });
    harnessStops.push(restarted.start());

    // 重启后角色仍被审批占位（恢复出来的挂单）
    expect(restarted.isBusy('ch-3')).toBe(true);

    h.manager.approveTask(task!.id);
    await flush();

    // 只续发一次，且上下文与重启前一致
    expect(factory.calls).toHaveLength(1);
    const call = factory.calls[0];
    expect(call.kind).toBe('claude-code');                    // kind 一致（不重新推导）
    expect(call.prompt).toBe(TASK_APPROVAL_RESUME_PROMPT);   // 有 session → 只发短续段
    expect(call.options?.sessionId).toBe('plan-sess-7');     // session 一致
    expect(call.options?.cwd).toBe('/tmp/fake-worktree');    // cwd = 同一个 worktree
    expect(call.options?.executionEnvironment).toEqual({
      dataDir: '/tmp/fake-exec/data',
      logDir: '/tmp/fake-exec/logs',
    });

    // 租约从登记处找回**同一个 active 租约**（不是新建第二套 worktree 管理）
    expect(lifecycle.restored).toHaveLength(1);
    expect(lifecycle.restored[0]).toMatchObject({
      taskId: task!.id,
      directory: '/tmp/fake-worktree',
      branch: 'stratix/fake-task',
      baseCommit: 'base-commit-1',
    });

    // 记录被消费（批准开始续段 ⇒ 凭据消失 ⇒ 中途崩溃由孤儿对账收尾，不二次续发）
    expect(store.get(task!.id)).toBeNull();

    // 终态：completed + 计划溯源
    const stored = h.store.getState().tasks!.find((t) => t.id === task!.id);
    expect(stored?.status).toBe('completed');
    expect(stored?.output).toContain('续段完成');
  });

  test('恢复后没有可用 session → 用持久原 prompt + plan + 引用块重讲（不丢任务目标）', async () => {
    const store = makeMemoryContinuationStore();
    const h = makeHarness({
      characters: [planFirstCharacter],
      scripts: [
        scripted(
          { type: 'message', text: '计划A\nPLAN_WAIT\n' },
          { type: 'done', exitCode: 0, text: '计划A\nPLAN_WAIT\n', sessionId: null }
        ),
      ],
      continuationStore: store,
      references: fakeReferences,
    });
    const task = assign(h, '重构登录模块', 'ch-3');
    await flush();
    expect(h.store.getState().tasks![0].status).toBe('awaiting_approval');

    // 重启
    harnessStops.splice(0).forEach((stop) => stop());
    const factory = makeFactory([scripted({ type: 'done', exitCode: 0, text: '干完了。', sessionId: null })]);
    const restarted: TaskService = createTaskService({
      getState: () => h.store.getState(),
      createTransport: factory.factory,
      taskManager: h.manager,
      continuationStore: store,
      references: fakeReferences,
      timeoutMs: DEFAULT_TASK_TIMEOUT_MS,
    });
    harnessStops.push(restarted.start());

    h.manager.approveTask(task.id);
    await flush();

    expect(factory.calls).toHaveLength(1);
    const prompt = factory.calls[0].prompt;
    expect(factory.calls[0].options?.sessionId ?? null).toBeNull();
    expect(prompt).toContain('参谋长');        // persona 重讲
    expect(prompt).toContain('重构登录模块');  // 持久原 prompt
    expect(prompt).toContain('计划A');         // 持久 plan
    expect(prompt).toContain('要点：登录页');   // 持久 referenceBlock
    expect(h.store.getState().tasks![0].status).toBe('completed');
  });

  test('恢复后同角色的新任务仍排队，续段到终态后才出队（不越过还等着批准的挂单）', async () => {
    const store = makeMemoryContinuationStore();
    const h = makeHarness({
      characters: [planFirstCharacter],
      scripts: [planRoundScript()],
      continuationStore: store,
    });
    const task = assign(h, '重构登录模块', 'ch-3');
    await flush();
    expect(h.store.getState().tasks![0].status).toBe('awaiting_approval');

    // 重启
    harnessStops.splice(0).forEach((stop) => stop());
    const factory = makeFactory([
      scripted({ type: 'done', exitCode: 0, text: '续段完成', sessionId: 'plan-sess-7' }),
      scripted({ type: 'done', exitCode: 0, text: '下一件事完成', sessionId: null }),
    ]);
    const restarted: TaskService = createTaskService({
      getState: () => h.store.getState(),
      createTransport: factory.factory,
      taskManager: h.manager,
      continuationStore: store,
      timeoutMs: DEFAULT_TASK_TIMEOUT_MS,
    });
    harnessStops.push(restarted.start());

    // 重启后新派一条同角色任务 ⇒ 不得越过还等着批准的挂单
    const queued = h.manager.assignTask({ characterId: 'ch-3', prompt: '下一件事' });
    await flush();
    expect(factory.calls).toHaveLength(0);
    expect(h.store.getState().tasks!.find((t) => t.id === queued!.id)?.status).toBe('queued');

    // 批准 → 续段 → 终态后排队的下一条才出队
    h.manager.approveTask(task.id);
    await flush();
    expect(factory.calls).toHaveLength(2);
    expect(factory.calls[0].prompt).toBe(TASK_APPROVAL_RESUME_PROMPT);
    expect(factory.calls[1].prompt).toContain('下一件事');
    expect(h.store.getState().tasks!.find((t) => t.id === queued!.id)?.status).toBe('completed');
  });

  test('重复 / 并发批准只续发一次（续发闸 + 记录消费）', async () => {
    const store = makeMemoryContinuationStore();
    const h = makeHarness({
      characters: [planFirstCharacter],
      scripts: [planRoundScript(), scripted({ type: 'done', exitCode: 0, text: '续段完成', sessionId: 'plan-sess-7' })],
      continuationStore: store,
    });
    const task = assign(h, '重构登录模块', 'ch-3');
    await flush();

    h.manager.approveTask(task.id);
    // 外部驱动重放批准事件（重复 / 并发批准）：只续发一次
    const running = h.store.getState().tasks!.find((t) => t.id === task.id)!;
    emitWorldEvent({ type: 'task.approved', task: running });
    emitWorldEvent({ type: 'task.approved', task: running });
    await flush();

    // 计划轮 + 一次续段（没有第二路）
    expect(h.calls).toHaveLength(2);
    expect(h.calls[1].prompt).toBe(TASK_APPROVAL_RESUME_PROMPT);
    // 终态只落一次
    expect(h.settled.filter((r) => r.id === task.id)).toHaveLength(1);
    expect(h.store.getState().tasks!.find((t) => t.id === task.id)?.status).toBe('completed');
  });

  test('驳回：续段记录与占位保留，不结算；后续任务不抢跑', async () => {
    const store = makeMemoryContinuationStore();
    const h = makeHarness({
      characters: [planFirstCharacter],
      scripts: [planRoundScript(), scripted({ type: 'done', exitCode: 0, text: '下一件事完成', sessionId: null })],
      continuationStore: store,
    });
    const task = assign(h, '重构登录模块', 'ch-3');
    await flush();
    expect(store.records.has(task.id)).toBe(true);

    const queued = h.manager.assignTask({ characterId: 'ch-3', prompt: '下一件事' });
    await flush();
    expect(h.calls).toHaveLength(1);

    h.manager.rejectTask(task.id);
    await flush();

    expect(store.records.has(task.id)).toBe(true);
    expect(h.settled.filter((r) => r.id === task.id)).toHaveLength(0);
    expect(h.calls).toHaveLength(1);
    expect(h.store.getState().tasks!.find((t) => t.id === task.id)).toMatchObject({
      status: 'awaiting_approval',
      rejectedAt: expect.any(Number),
    });
    expect(h.store.getState().tasks!.find((t) => t.id === queued!.id)?.status).toBe('queued');
  });

  test('归属移动强制停止挂起任务：只收尾一次、记录随之消失', async () => {
    const store = makeMemoryContinuationStore();
    const h = makeHarness({
      characters: [planFirstCharacter],
      scripts: [planRoundScript()],
      continuationStore: store,
    });
    const task = assign(h, '重构登录模块', 'ch-3');
    await flush();

    const stop = await h.service.stopForAssignmentMove('ch-3');
    expect(stop.taskId).toBe(task.id);
    stop.release();
    await flush();

    expect(store.records.has(task.id)).toBe(false);
    expect(h.settled.filter((r) => r.id === task.id)).toHaveLength(1);
    expect(h.store.getState().tasks!.find((t) => t.id === task.id)?.status).toBe('failed');
  });

  test('续段记录损坏（坏 JSON）：零 transport spawn，任务诚实 failed 且原因可读', async () => {
    const dataDir = await tempDir('stratix-continuation-broken-');
    const store = createNodeTaskContinuationStore({ dataDir });
    const h = makeHarness({
      characters: [planFirstCharacter],
      scripts: [planRoundScript()],
      continuationStore: store,
    });
    const task = assign(h, '重构登录模块', 'ch-3');
    await flush();
    expect(h.store.getState().tasks![0].status).toBe('awaiting_approval');

    // 破坏落盘文件（模拟外部损坏 / 半截写入）
    await writeFile(
      path.join(dataDir, 'task-continuations', `${task.id}.json`),
      '{ 这不是 JSON',
      'utf8'
    );

    // 重启
    harnessStops.splice(0).forEach((stop) => stop());
    const factory = makeFactory([scripted({ type: 'done', exitCode: 0, text: '不该发生', sessionId: null })]);
    const restarted: TaskService = createTaskService({
      getState: () => h.store.getState(),
      createTransport: factory.factory,
      taskManager: h.manager,
      continuationStore: store,
      timeoutMs: DEFAULT_TASK_TIMEOUT_MS,
    });
    harnessStops.push(restarted.start());
    await flush();

    const stored = h.store.getState().tasks!.find((t) => t.id === task.id)!;
    expect(stored.status).toBe('failed');
    expect(stored.output).toContain('审批续段记录不可用');
    expect(stored.output).toContain('JSON');
    expect(factory.calls).toHaveLength(0); // 零 spawn：损坏记录绝不自动续发
  });

  test('续段记录不可用（未知版本）：零 transport spawn，任务诚实 failed 且原因可读', async () => {
    const store = makeMemoryContinuationStore();
    const h = makeHarness({
      characters: [planFirstCharacter],
      scripts: [planRoundScript()],
      continuationStore: store,
    });
    const task = assign(h, '重构登录模块', 'ch-3');
    await flush();

    // 把落盘的记录换成"不可用"的一份（未知版本 / 缺字段都长这样）
    store.records.delete(task.id);
    store.invalid.set(task.id, '未知版本：99');

    // 重启
    harnessStops.splice(0).forEach((stop) => stop());
    const factory = makeFactory([scripted({ type: 'done', exitCode: 0, text: '不该发生', sessionId: null })]);
    const restarted: TaskService = createTaskService({
      getState: () => h.store.getState(),
      createTransport: factory.factory,
      taskManager: h.manager,
      continuationStore: store,
      timeoutMs: DEFAULT_TASK_TIMEOUT_MS,
    });
    harnessStops.push(restarted.start());
    await flush();

    const stored = h.store.getState().tasks!.find((t) => t.id === task.id)!;
    expect(stored.status).toBe('failed');
    expect(stored.output).toContain('审批续段记录不可用');
    expect(stored.output).toContain('未知版本');
    expect(factory.calls).toHaveLength(0);
  });

  test('worktree 租约恢复不了（登记处不一致）：零 transport spawn，任务诚实 failed 且原因可读', async () => {
    const store = makeMemoryContinuationStore();
    const lifecycle = makeFakeWorkspaceLifecycle();
    const h = makeHarness({
      characters: [planFirstCharacter],
      scripts: [planRoundScript()],
      continuationStore: store,
      workspaceLifecycle: lifecycle,
      cwdProvider: () => '/tmp/project-root',
    });
    const task = h.manager.assignTask({
      characterId: 'ch-3',
      prompt: '重构登录模块',
      workspace: { branch: 'stratix/fake-task', retain: true },
    });
    await flush();
    expect(h.store.getState().tasks![0].status).toBe('awaiting_approval');

    // 重启后登记处找不到那条 active 租约（被回收 / 登记不一致）
    harnessStops.splice(0).forEach((stop) => stop());
    lifecycle.restoreMode = 'null';
    const factory = makeFactory([scripted({ type: 'done', exitCode: 0, text: '不该发生', sessionId: null })]);
    const restarted: TaskService = createTaskService({
      getState: () => h.store.getState(),
      createTransport: factory.factory,
      taskManager: h.manager,
      continuationStore: store,
      workspaceLifecycle: lifecycle,
      cwdProvider: () => '/tmp/project-root',
      timeoutMs: DEFAULT_TASK_TIMEOUT_MS,
    });
    harnessStops.push(restarted.start());

    h.manager.approveTask(task!.id);
    await flush();

    const stored = h.store.getState().tasks!.find((t) => t.id === task!.id)!;
    expect(stored.status).toBe('failed');
    expect(stored.output).toContain('审批续段无法恢复');
    expect(factory.calls).toHaveLength(0); // 换目录跑不是等价续段 ⇒ 宁可不跑
  });

  test('开机顺序：service.start 时 core 还是空的，之后世界才恢复 —— 首个入口前会水合，不丢挂单', async () => {
    const store = makeMemoryContinuationStore();
    const h = makeHarness({
      characters: [planFirstCharacter],
      scripts: [planRoundScript()],
      continuationStore: store,
    });
    const task = assign(h, '重构登录模块', 'ch-3');
    await flush();
    expect(h.store.getState().tasks![0].status).toBe('awaiting_approval');
    const awaitingSnapshot = h.store.getState().tasks![0];

    // 模拟重启：core 先是空的（service 执行环先于 world snapshot / database restore 启动）
    harnessStops.splice(0).forEach((stop) => stop());
    h.store.setState((state) => ({ ...state, tasks: [] }));
    const factory = makeFactory([
      scripted({ type: 'done', exitCode: 0, text: '续段完成', sessionId: 'plan-sess-7' }),
    ]);
    const restarted: TaskService = createTaskService({
      getState: () => h.store.getState(),
      createTransport: factory.factory,
      taskManager: h.manager,
      continuationStore: store,
      timeoutMs: DEFAULT_TASK_TIMEOUT_MS,
    });
    harnessStops.push(restarted.start());

    // start() 时 core 里还没有那条 awaiting 任务 ⇒ 还没恢复，但**不误判损坏**（任务没被误杀）
    expect(restarted.isBusy('ch-3')).toBe(false);
    expect(h.store.getState().tasks).toEqual([]);

    // 世界恢复：awaiting 任务回到 core
    h.store.setState((state) => ({ ...state, tasks: [awaitingSnapshot] }));
    // 首个入口（isBusy）触发水合 ⇒ 占位回来了
    expect(restarted.isBusy('ch-3')).toBe(true);

    // 批准 ⇒ 续发一次（不因 start 过早而丢挂单）
    h.manager.approveTask(task.id);
    await flush();
    expect(factory.calls).toHaveLength(1);
    expect(factory.calls[0].prompt).toBe(TASK_APPROVAL_RESUME_PROMPT);
    expect(h.store.getState().tasks!.find((t) => t.id === task.id)?.status).toBe('completed');
  });
});

// ============================================================================
// 上下文注入（task_053）
// ============================================================================

describe('上下文注入（task_053）：每条任务 prompt 附带 <stratix-context>', () => {
  const snapshot = (): import('../services/stratix-context').StratixContextInput => ({
    characterId: 'ch-1',
    characterName: '阿尔法',
    profileSummary: 'Lv.1 · EXP 0 · claude-code',
    peers: [{ id: 'ch-2', name: '贝塔', kind: 'codex', level: 2 }],
    recentTasks: [{ summary: '修复登录页', status: 'completed', at: 1_700_000_000_000 }],
    lastTopic: { text: '最近聊了部署', at: 1_700_000_000_000 },
  });

  test('runTask：persona 之后、任务指令之前插入块（任务一次性会话 = 每次都是首发）', async () => {
    const h = makeHarness({
      scripts: [scripted({ type: 'message', text: '收到' }, { type: 'done', exitCode: 0, text: '', sessionId: null })],
      provideContext: () => snapshot(),
    });
    h.manager.assignTask({ characterId: 'ch-1', prompt: '侦察北门' });
    await flush();
    const prompt = h.calls[0]?.prompt ?? '';
    expect(prompt).toContain('<stratix-context>');
    expect(prompt).toContain('# 同场角色');
    expect(prompt).toContain('# 近期任务');
    expect(prompt).toContain('# 最近对话');
    expect(prompt.indexOf('角色设定')).toBeLessThan(prompt.indexOf('<stratix-context>'));
    expect(prompt.indexOf('<stratix-context>')).toBeLessThan(prompt.indexOf('【任务指令】'));
    // 会话隔离口径不破：spawn 恒不带 sessionId
    expect(h.calls[0]?.options?.sessionId ?? null).toBeNull();
  });

  test('注入件 null / 缺省 / 抛错 → prompt 走原路径，任务照常完成', async () => {
    for (const provideContext of [
      undefined,
      (): null => null,
      (): import('../services/stratix-context').StratixContextInput => {
        throw new Error('boom');
      },
    ]) {
      const h = makeHarness({
        scripts: [scripted({ type: 'done', exitCode: 0, text: '', sessionId: null })],
        provideContext,
      });
      h.manager.assignTask({ characterId: 'ch-1', prompt: '干活' });
      await flush();
      expect(h.calls[0]?.prompt).not.toContain('<stratix-context>');
      expect(h.store.getState().tasks?.[0]).toMatchObject({ status: 'completed' });
    }
  });

  test('buildTaskPrompt 纯函数：块与 plan-first 尾部指令共存（【工作方式】恒在最后）', () => {
    const prompt = buildTaskPrompt(planFirstCharacter, '重构登录模块', '<stratix-context>块</stratix-context>');
    expect(prompt.indexOf('<stratix-context>')).toBeLessThan(prompt.indexOf('【任务指令】'));
    expect(prompt.indexOf('【任务指令】')).toBeLessThan(prompt.indexOf('【工作方式】'));
    // persona 空但块存在 → 保留拼装结构（不裸拼）
    const bare = buildTaskPrompt({ ...character, persona: '   ' }, '干活', '<stratix-context>块</stratix-context>');
    expect(bare).toContain('你将扮演');
    expect(bare).toContain('【任务指令】');
    expect(buildTaskPrompt({ ...character, persona: '   ' }, '干活', '')).toBe('干活');
  });

  test('buildResumedTaskPrompt：session 丢失重讲路径同样带块（首发语义重建）', () => {
    const task: CharacterTask = {
      id: 'task_1', characterId: 'ch-1', prompt: '原指令', status: 'awaiting_approval',
      createdAt: 1, startedAt: null, endedAt: null, output: '', plan: '计划全文',
    };
    const resumed = buildResumedTaskPrompt(character, task, '计划全文', '<stratix-context>块</stratix-context>');
    expect(resumed).toContain('<stratix-context>块</stratix-context>');
    expect(resumed.indexOf('<stratix-context>')).toBeLessThan(resumed.indexOf('【计划审批】'));
    // 不传块 → 与老行为一致
    expect(buildResumedTaskPrompt(character, task, '计划全文')).not.toContain('<stratix-context>');
  });
});

// ============================================================================
// 项目契约块注入（@since v3.3，task_170 / DESIGN-workspace §8 M0-06）
// ============================================================================

describe('项目契约块注入（task_170 / M0-06）：首发注 <stratix-project>，续发不重注', () => {
  /** 项目契约快照夹具（纯数据；渲染由服务侧的三段式负责）。 */
  const projectInput = (): import('../services/project-context').ProjectContextInput => ({
    projectId: 'demo',
    projectName: '示例项目',
    projectDescription: '用于验证注入点位置的项目',
    roles: [{ id: 'scout', name: '斥候', agentKind: 'claude-code' }],
  });

  /** @会话引用解析服务打桩：给一块非空引用块（用来定项目块与引用块的先后）。 */
  const referenceStub = (): import('../services/session-reference').SessionReferenceService => ({
    resolve: (): import('../services/session-reference').SessionReferenceResolution => ({
      ok: true,
      block: '【引用会话 侦察(s-1) 摘要】北门有动静',
      targetIds: ['s-1'],
      invalid: [],
    }),
  });

  test('首发：prompt 含 <stratix-project> 块，位置在角色设定之后、引用会话之前', async () => {
    const h = makeHarness({
      scripts: [scripted({ type: 'message', text: '收到' }, { type: 'done', exitCode: 0, text: '', sessionId: null })],
      provideProjectContext: projectInput,
      references: referenceStub(),
    });
    assign(h, '侦察北门');
    await flush();
    const prompt = h.calls[0]?.prompt ?? '';
    expect(prompt).toContain('<stratix-project>');
    expect(prompt).toContain('</stratix-project>');
    expect(prompt).toContain('示例项目'); // 契约内容真的进了 prompt
    expect(prompt.indexOf('【角色设定】')).toBeLessThan(prompt.indexOf('<stratix-project>'));
    expect(prompt.indexOf('<stratix-project>')).toBeLessThan(prompt.indexOf('【引用会话'));
    expect(prompt.indexOf('【引用会话')).toBeLessThan(prompt.indexOf('【任务指令】'));
  });

  test('独立标签：项目块不在 <stratix-context> 内部（两块互不嵌套）', async () => {
    const h = makeHarness({
      scripts: [scripted({ type: 'done', exitCode: 0, text: '', sessionId: null })],
      provideContext: (): import('../services/stratix-context').StratixContextInput => ({
        characterId: 'ch-1',
        characterName: '阿尔法',
        profileSummary: 'Lv.1 · EXP 0 · claude-code',
        peers: [],
        recentTasks: [],
        lastTopic: null,
      }),
      provideProjectContext: projectInput,
    });
    assign(h, '干活');
    await flush();
    const prompt = h.calls[0]?.prompt ?? '';
    expect(prompt).toContain('<stratix-context>');
    expect(prompt).toContain('<stratix-project>');
    // 战场现状块内部没有项目块（项目块是独立标签，不是 stratix-context 的子节点）
    const ctxSection = prompt.slice(
      prompt.indexOf('<stratix-context>'),
      prompt.indexOf('</stratix-context>') + '</stratix-context>'.length
    );
    expect(ctxSection).not.toContain('<stratix-project>');
    // 反向也成立：项目块内部没有战场现状块
    const projectSection = prompt.slice(
      prompt.indexOf('<stratix-project>'),
      prompt.indexOf('</stratix-project>') + '</stratix-project>'.length
    );
    expect(projectSection).not.toContain('<stratix-context>');
  });

  test('续发不重注：session 丢失重讲路径的 prompt 不含项目块', async () => {
    const h = makeHarness({
      characters: [planFirstCharacter],
      scripts: [
        scripted(
          { type: 'message', text: '计划A\nPLAN_WAIT\n' },
          { type: 'done', exitCode: 0, text: '计划A\nPLAN_WAIT\n', sessionId: null }
        ),
        scripted({ type: 'done', exitCode: 0, text: '干完了。', sessionId: null }),
      ],
      provideProjectContext: projectInput,
    });
    const task = assign(h, '干活', 'ch-3');
    await flush();
    expect(h.store.getState().tasks![0].status).toBe('awaiting_approval');
    // 首发那条**有**项目块
    expect(h.calls[0]?.prompt ?? '').toContain('<stratix-project>');

    h.manager.approveTask(task.id);
    await flush();

    expect(h.calls).toHaveLength(2);
    expect(h.calls[1]?.options?.sessionId ?? null).toBeNull(); // 无会话可复用 → 走重讲路径
    const resumed = h.calls[1]?.prompt ?? '';
    expect(resumed).toContain('计划A'); // 重讲语义照旧（persona + 计划全文）
    expect(resumed).not.toContain('<stratix-project>'); // 但项目块不重注
  });

  test('供给口 null / 缺省 / 抛错 → prompt 不含项目块，任务照常完成', async () => {
    for (const provideProjectContext of [
      undefined,
      (): null => null,
      (): import('../services/project-context').ProjectContextInput => {
        throw new Error('boom');
      },
    ]) {
      const h = makeHarness({
        scripts: [scripted({ type: 'done', exitCode: 0, text: '', sessionId: null })],
        provideProjectContext,
      });
      assign(h, '干活');
      await flush();
      expect(h.calls[0]?.prompt).not.toContain('<stratix-project>');
      expect(h.store.getState().tasks?.[0]).toMatchObject({ status: 'completed' });
    }
  });

  test('buildTaskPrompt 纯函数：项目块在角色设定之后、任务指令之前；续发纯函数不带块', () => {
    const prompt = buildTaskPrompt(character, '干活', undefined, undefined, {
      projectBlock: '<stratix-project>契约</stratix-project>',
    });
    expect(prompt).toContain('<stratix-project>契约</stratix-project>');
    expect(prompt.indexOf('【角色设定】')).toBeLessThan(prompt.indexOf('<stratix-project>'));
    expect(prompt.indexOf('<stratix-project>')).toBeLessThan(prompt.indexOf('【任务指令】'));

    const task: CharacterTask = {
      id: 'task_1', characterId: 'ch-1', prompt: '原指令', status: 'awaiting_approval',
      createdAt: 1, startedAt: null, endedAt: null, output: '', plan: '计划全文',
    };
    expect(buildResumedTaskPrompt(character, task, '计划全文')).not.toContain('<stratix-project>');
  });
});

// ============================================================================
// 项目契约块独立开关（@since v3.3，task_171 / DESIGN-workspace §8 M0-07）
// 验收②：关掉后 prompt 里没有项目块，但任务照跑。
// ============================================================================

describe('项目契约块开关（task_171 / M0-07）：关掉 ⇒ 无项目块、任务照跑', () => {
  /** 项目契约快照夹具（纯数据）。 */
  const projectInput = (): import('../services/project-context').ProjectContextInput => ({
    projectId: 'demo',
    projectName: '示例项目',
    roles: [{ id: 'scout', name: '斥候', agentKind: 'claude-code' }],
  });

  test('开关关 ⇒ prompt 不含 <stratix-project>，任务照常完成', async () => {
    const h = makeHarness({
      scripts: [scripted({ type: 'done', exitCode: 0, text: '', sessionId: null })],
      // 组合根形态：provider 工厂 + 开关裁决口（本地设置层读值）
      provideProjectContext: createProjectContextProvider({
        load: () => projectInput(),
        isEnabled: () => false,
      }),
    });
    assign(h, '干活');
    await flush();

    expect(h.calls[0]?.prompt).not.toContain('<stratix-project>');
    // 任务照跑（照常完成，任务单落 completed）
    expect(h.store.getState().tasks?.[0]).toMatchObject({ status: 'completed' });
  });

  test('开关开（缺省）⇒ prompt 仍含 <stratix-project>（既有行为不变）', async () => {
    const h = makeHarness({
      scripts: [scripted({ type: 'done', exitCode: 0, text: '', sessionId: null })],
      provideProjectContext: createProjectContextProvider({ load: () => projectInput() }),
    });
    assign(h, '干活');
    await flush();

    expect(h.calls[0]?.prompt).toContain('<stratix-project>');
    expect(h.calls[0]?.prompt).toContain('示例项目');
  });
});

// ============================================================================
// 任务工作区块（task_1796751133278_9）：派单信封带任务号 + 绝对路径 + 分支名（各通道同一份）
// ============================================================================

describe('任务工作区块（task_1796751133278_9）：派单信封带任务号 + 绝对路径 + 分支名', () => {
  const fake = { cwd: '/tmp/fake-worktree', branch: 'stratix/fake-task' };
  /** 整条块 = 标题行 + 逐行正文（拼装函数的输出形态）。 */
  const block = (...body: string[]): string => ['【任务工作区】', ...body].join('\n');
  /** 只认「以 prefix 开头的整行」（不拿子串凑：正文别的行里也可能提到「分支」两个字）。 */
  const hasLine = (text: string, prefix: string): boolean =>
    text.split('\n').some((line) => line.startsWith(prefix));
  /**
   * 工作区块 + 【合同修订回路】块（@since task_1797742123403_1）—— 与服务侧同一份拼装
   * （task-service.ts 的 workspacePromptBlockOf：两块之间空一行）。
   */
  const workspaceBlockWithContractLoop = (taskId: string, cwd: string, branch: string): string =>
    [
      buildTaskWorkspaceBlock({ taskId, cwd, branch }),
      buildContractQuestionPromptBlock({ taskId, cwd }),
    ].join('\n\n');

  describe('buildTaskWorkspaceBlock：纯函数', () => {
    test('有工作区 → 标题 + 任务号 + 绝对路径 + 分支 +「先 cd」+ git rev-parse --abbrev-ref HEAD', () => {
      const text = buildTaskWorkspaceBlock({ taskId: 'task_ws_1', cwd: fake.cwd, branch: fake.branch });
      expect(text).toBe(
        block(
          '任务号：task_ws_1',
          '工作区绝对路径：/tmp/fake-worktree',
          '分支：stratix/fake-task',
          '本任务的全部改动只落在这个目录里。进程的初始目录不一定是它：每条命令都先 cd 进上面这个路径再执行。',
          '报告开头贴出你开工时在这个目录里执行 pwd 与 git rev-parse --abbrev-ref HEAD 的输出（实际工作目录与分支）。'
        )
      );
      expect(text).toContain('【任务工作区】');
      expect(text).toContain('task_ws_1');
      expect(text).toContain('/tmp/fake-worktree');
      expect(text).toContain('stratix/fake-task');
      expect(text).toContain('先 cd');
      expect(text).toContain('git rev-parse --abbrev-ref HEAD');
      expect(text).not.toContain('无独立工作区');
    });

    test('没有独立工作区（cwd: null）→ 写明「无独立工作区」、只要 pwd；不出路径行 / 分支行 / git 指令', () => {
      const text = buildTaskWorkspaceBlock({ taskId: 'task_ws_2', cwd: null, branch: null });
      expect(text).toBe(
        block(
          '任务号：task_ws_2',
          '无独立工作区（本次任务不建独立 worktree）。',
          '报告开头贴出你开工时执行 pwd 的输出（实际工作目录）。'
        )
      );
      expect(text).toContain('无独立工作区');
      expect(text).toContain('task_ws_2');
      expect(text).not.toContain('工作区绝对路径');
      expect(text).not.toContain('分支：');
      expect(text).not.toContain('git rev-parse');
      // 有路径才算有工作区：cwd 为 null 时即便给了分支名也不写分支行
      const strayBranch = buildTaskWorkspaceBlock({ taskId: 'task_ws_2', cwd: null, branch: fake.branch });
      expect(strayBranch).toBe(text);
    });

    test('cwd 非空而 branch 为 null → 分支行省略，其余照旧（不抛错）', () => {
      const text = buildTaskWorkspaceBlock({ taskId: 'task_ws_3', cwd: fake.cwd, branch: null });
      expect(hasLine(text, '分支：')).toBe(false);
      expect(text).toContain('任务号：task_ws_3');
      expect(text).toContain('工作区绝对路径：/tmp/fake-worktree');
      expect(text).toContain('先 cd');
      expect(text).toContain('git rev-parse --abbrev-ref HEAD');
      expect(text).not.toContain('无独立工作区');
    });

    test('「非空」才算有：空串 / undefined 的 cwd 按无独立工作区，空串的分支按无分支', () => {
      for (const cwd of ['', undefined as unknown as null]) {
        const text = buildTaskWorkspaceBlock({ taskId: 'task_ws_4', cwd, branch: fake.branch });
        expect(text).toContain('无独立工作区');
        expect(text).not.toContain('工作区绝对路径');
        expect(hasLine(text, '分支：')).toBe(false);
      }
      const emptyBranch = buildTaskWorkspaceBlock({ taskId: 'task_ws_5', cwd: fake.cwd, branch: '' });
      expect(hasLine(emptyBranch, '分支：')).toBe(false);
      expect(emptyBranch).toContain('工作区绝对路径：/tmp/fake-worktree');
      const undefinedBranch = buildTaskWorkspaceBlock({
        taskId: 'task_ws_5',
        cwd: fake.cwd,
        branch: undefined as unknown as null,
      });
      expect(undefinedBranch).toBe(emptyBranch);
    });
  });

  describe('buildTaskPrompt：workspaceBlock 的位置与缺省不变', () => {
    const workspaceBlock = buildTaskWorkspaceBlock({ taskId: 'task_ws_10', cwd: fake.cwd, branch: fake.branch });

    test('块在【角色设定】之后、【任务指令】之前；具体在项目契约块之后、引用会话之前', () => {
      const prompt = buildTaskPrompt(
        character,
        '干活',
        '<stratix-context>块</stratix-context>',
        '<引用会话>块</引用会话>',
        { projectBlock: '<stratix-project>契约</stratix-project>', workspaceBlock }
      );
      const order = ['【角色设定】', '<stratix-project>', '【任务工作区】', '<引用会话>', '<stratix-context>', '【任务指令】'].map(
        (marker) => prompt.indexOf(marker)
      );
      order.forEach((index) => expect(index).toBeGreaterThan(-1));
      expect(order).toEqual([...order].sort((a, b) => a - b));
    });

    test('plan-first 人设：【工作方式】仍在最后', () => {
      const prompt = buildTaskPrompt(planFirstCharacter, '重构登录模块', undefined, undefined, { workspaceBlock });
      expect(prompt.indexOf('【角色设定】')).toBeLessThan(prompt.indexOf('【任务工作区】'));
      expect(prompt.indexOf('【任务工作区】')).toBeLessThan(prompt.indexOf('【任务指令】'));
      expect(prompt.indexOf('【任务指令】')).toBeLessThan(prompt.indexOf('【工作方式】'));
      expect(prompt.endsWith(TASK_PLAN_INSTRUCTION)).toBe(true);
    });

    test('不传 workspaceBlock → 与既有输出逐字相同（同一个 character / prompt 对比）', () => {
      // 逐字钉住改动前的首发拼装：引导语 + 角色设定 + 任务指令
      const legacy =
        '你将扮演「阿尔法」这个角色执行任务，请全程保持角色设定一致。\n\n【角色设定】\n冷静的战术分析师。\n\n【任务指令】\n侦察北门';
      expect(buildTaskPrompt(character, '侦察北门')).toBe(legacy);
      expect(buildTaskPrompt(character, '侦察北门', undefined, undefined, {})).toBe(legacy);
      expect(buildTaskPrompt(character, '侦察北门', undefined, undefined, { workspaceBlock: undefined })).toBe(legacy);
      expect(buildTaskPrompt(character, '侦察北门', undefined, undefined, { workspaceBlock: '' })).toBe(legacy);
      // 带项目契约块时同理：多一个空的 workspaceBlock 不改变输出
      const projectBlock = '<stratix-project>契约</stratix-project>';
      expect(
        buildTaskPrompt(character, '侦察北门', undefined, undefined, { projectBlock, workspaceBlock: undefined })
      ).toBe(buildTaskPrompt(character, '侦察北门', undefined, undefined, { projectBlock }));
    });

    test('早返回只多一项条件：全空且无标题要求、无工作区块 → 原样返回；只有工作区块 → 保留拼装结构', () => {
      const bare = { ...character, persona: '   ' };
      expect(buildTaskPrompt(bare, '干活')).toBe('干活');
      expect(buildTaskPrompt(bare, '干活', undefined, undefined, {})).toBe('干活');
      const prompt = buildTaskPrompt(bare, '干活', undefined, undefined, { workspaceBlock });
      expect(prompt).toContain('你将扮演');
      expect(prompt.indexOf('【任务工作区】')).toBeLessThan(prompt.indexOf('【任务指令】'));
      expect(prompt.endsWith('【任务指令】\n干活')).toBe(true);
    });
  });

  describe('执行路径：工作区段来自租约（不是项目根、不是任务单上声明的分支名）', () => {
    const done = scripted(
      { type: 'message', text: '干完了。' },
      { type: 'done', exitCode: 0, text: '干完了。', sessionId: null }
    );
    const declareWorkspace = (h: Harness, prompt: string, branch = fake.branch): CharacterTask => {
      const task = h.manager.assignTask({ characterId: 'ch-1', prompt, workspace: { branch, retain: true } });
      expect(task).not.toBeNull();
      return task as CharacterTask;
    };

    test('git 活性信号源：租约的工作区段（path/branch/baseCommit）原样进 spawn options；没挂载工作区则不带', async () => {
      const lifecycle = makeFakeWorkspaceLifecycle();
      const h = makeHarness({
        scripts: [done],
        workspaceLifecycle: lifecycle,
        cwdProvider: () => '/tmp/project-root',
      });
      declareWorkspace(h, '带工作区干活');
      await flush();

      // 租约三件套（cwd / branch / baseCommit）原样带下去 —— 路径与基点**同源**，配不错。
      expect(h.calls[0].options?.workspace).toEqual({
        path: '/tmp/fake-worktree',
        branch: 'stratix/fake-task',
        baseCommit: 'base-commit-1',
      });

      // 没声明工作区 ⇒ 没有租约 ⇒ 不带工作区段（看门狗不读 git，零行为变更）。
      const h2 = makeHarness({ scripts: [done] });
      assign(h2, '普通聊天');
      await flush();
      expect(h2.calls[0].options?.workspace ?? null).toBeNull();
    });

    test('dsh 实际派单明示仅快照交付且 settle 收到同一份 allowedPaths', async () => {
      const lifecycle = makeFakeWorkspaceLifecycle();
      const dshCharacter: CharacterView = { ...character, id: 'ch-dsh', agentKind: 'dsh' };
      const h = makeHarness({
        characters: [dshCharacter],
        detected: [{ ...detectedClaude, kind: 'dsh' }],
        scripts: [done],
        workspaceLifecycle: lifecycle,
        cwdProvider: () => '/tmp/project-root',
      });
      const allowedPaths = ['src/app/services', 'reports/weak-model'] as const;
      const task = h.manager.assignTask({
        characterId: dshCharacter.id,
        prompt: '只改文件',
        workspace: {
          branch: fake.branch,
          retain: true,
          delivery: { allowedPaths, forbiddenPaths: [], verificationCommands: ['true'] },
        },
      })!;
      await flush();

      expect(h.calls[0]?.prompt).toContain('本通道仅快照交付：不要执行 git commit');
      expect(h.calls[0]?.prompt).toContain('不要生成 bundle、HANDOFF 或临时 GIT_DIR');
      expect(h.calls[0]?.prompt).not.toContain('必须 git commit');
      expect(lifecycle.settled).toEqual([
        expect.objectContaining({ outcome: 'completed', allowedPaths }),
      ]);
      expect(lifecycle.settled[0]?.allowedPaths).toBe(allowedPaths);
      expect(task.workspace?.delivery?.allowedPaths).toBe(allowedPaths);
    });

    test('合同修订回路块（@since task_1797742123403_1）：有工作区 ⇒ 信封带提问/回执文件路径；没工作区 ⇒ 不出这一段', async () => {
      const lifecycle = makeFakeWorkspaceLifecycle();
      const h = makeHarness({
        scripts: [done],
        workspaceLifecycle: lifecycle,
        cwdProvider: () => '/tmp/project-root',
      });
      declareWorkspace(h, '带工作区干活');
      await flush();

      // 逃生口在 worker 侧的真实落地：路径与工作区同源（同一份租约）⇒ 不会拼错。
      const prompt = h.calls[0]?.prompt ?? '';
      expect(prompt).toContain('【合同修订回路】');
      expect(prompt).toContain(path.join('/tmp/fake-worktree', '.stratix-scratch', 'contract-question.json'));
      expect(prompt).toContain(path.join('/tmp/fake-worktree', '.stratix-scratch', 'contract-answer.json'));
      expect(prompt).toContain('不要硬写');
      expect(prompt).toContain('stratix_task_question');
      // 回路块紧跟工作区块（同一层：都是「怎么在这个工作区里干活」）。
      expect(prompt.indexOf('【任务工作区】')).toBeLessThan(prompt.indexOf('【合同修订回路】'));
      expect(prompt.indexOf('【合同修订回路】')).toBeLessThan(prompt.indexOf('【任务指令】'));

      // 没有独立工作区 ⇒ 没有落盘通道 ⇒ 不出这一段（不编路径、不给一条走不通的通道）。
      const h2 = makeHarness({ scripts: [done] });
      assign(h2, '普通聊天');
      await flush();
      expect(h2.calls[0]?.prompt ?? '').not.toContain('【合同修订回路】');
    });

    test('任务声明了 workspace → 首发信封带租约的绝对路径、分支与任务号（= 同一份拼装）', async () => {
      const lifecycle = makeFakeWorkspaceLifecycle();
      const h = makeHarness({
        scripts: [done],
        workspaceLifecycle: lifecycle,
        cwdProvider: () => '/tmp/project-root',
      });
      const task = declareWorkspace(h, '侦察北门');
      await flush();

      expect(h.calls).toHaveLength(1);
      const prompt = h.calls[0]?.prompt ?? '';
      expect(prompt).toContain('/tmp/fake-worktree');
      expect(prompt).toContain('stratix/fake-task');
      expect(prompt).toContain(`任务号：${task.id}`);
      expect(prompt).not.toContain('无独立工作区');
      // 上下文 / 项目块缺省不注入 ⇒ 两个位置参数是 undefined；整条信封 = 拼装函数同源
      expect(h.calls[0]?.prompt).toBe(
        buildTaskPrompt(character, '侦察北门', undefined, undefined, {
          workspaceBlock: workspaceBlockWithContractLoop(task.id, fake.cwd, fake.branch),
        })
      );
      // 信封里的路径 = 这次 spawn 实际使用的 cwd（声明与事实一致）
      expect(h.calls[0]?.options?.cwd).toBe(fake.cwd);
      expect(lifecycle.prepared.map((input) => input.taskId)).toEqual([task.id]);
      expect(h.store.getState().tasks?.[0]).toMatchObject({ status: 'completed' });
    });

    test('租约给的路径 / 分支与任务单声明的不同 → 信封写租约那份（worker 要去的是实际 worktree）', async () => {
      const lifecycle = makeFakeWorkspaceLifecycle();
      const prepareLease = lifecycle.prepare.bind(lifecycle);
      lifecycle.prepare = async (input) => ({
        ...(await prepareLease(input)),
        cwd: '/tmp/lease-specific-worktree',
        branch: 'stratix/lease-specific-branch',
      });
      const h = makeHarness({
        scripts: [done],
        workspaceLifecycle: lifecycle,
        cwdProvider: () => '/tmp/project-root',
      });
      declareWorkspace(h, '干活', 'stratix/declared-on-task');
      await flush();

      const prompt = h.calls[0]?.prompt ?? '';
      expect(prompt).toContain('工作区绝对路径：/tmp/lease-specific-worktree');
      expect(prompt).toContain('分支：stratix/lease-specific-branch');
      expect(prompt).not.toContain('stratix/declared-on-task');
      expect(prompt).not.toContain('/tmp/project-root');
      expect(prompt).not.toContain(fake.cwd);
    });

    test('任务没有 workspace → 信封写明「无独立工作区」与任务号', async () => {
      const h = makeHarness({ scripts: [done] });
      const task = assign(h, '干活');
      await flush();

      const prompt = h.calls[0]?.prompt ?? '';
      expect(prompt).toContain('【任务工作区】');
      expect(prompt).toContain('无独立工作区（本次任务不建独立 worktree）。');
      expect(prompt).toContain(`任务号：${task.id}`);
      expect(prompt).not.toContain('工作区绝对路径');
      expect(prompt).not.toContain('git rev-parse');
    });

    test('有项目根但任务没声明 workspace → 仍是「无独立工作区」（不拿项目根冒充工作区）', async () => {
      const h = makeHarness({ scripts: [done], cwdProvider: () => '/tmp/project-root' });
      assign(h, '干活');
      await flush();

      const prompt = h.calls[0]?.prompt ?? '';
      expect(prompt).toContain('无独立工作区');
      expect(prompt).not.toContain('/tmp/project-root');
      // 派发 cwd 口径不变：没有租约就是项目根
      expect(h.calls[0]?.options?.cwd).toBe('/tmp/project-root');
    });

    test('声明了 workspace：战场现状 / 项目契约快照各只取一次（拼装挪到租约之后，不取两遍）', async () => {
      let contextCalls = 0;
      let projectCalls = 0;
      const h = makeHarness({
        scripts: [done],
        workspaceLifecycle: makeFakeWorkspaceLifecycle(),
        cwdProvider: () => '/tmp/project-root',
        provideContext: (): null => {
          contextCalls += 1;
          return null;
        },
        provideProjectContext: (): null => {
          projectCalls += 1;
          return null;
        },
      });
      declareWorkspace(h, '干活');
      await flush();

      expect(h.store.getState().tasks?.[0]).toMatchObject({ status: 'completed' });
      expect(contextCalls).toBe(1);
      expect(projectCalls).toBe(1);
    });

    test('租约准备失败 → 照旧 failTask、不进 transport、不拼信封（快照也不取）', async () => {
      const lifecycle = makeFakeWorkspaceLifecycle();
      lifecycle.prepare = async () => {
        throw new Error('worktree 建不出来');
      };
      let contextCalls = 0;
      const h = makeHarness({
        scripts: [done],
        workspaceLifecycle: lifecycle,
        cwdProvider: () => '/tmp/project-root',
        provideContext: (): null => {
          contextCalls += 1;
          return null;
        },
      });
      declareWorkspace(h, '干活');
      await flush();

      expect(h.calls).toHaveLength(0);
      expect(h.store.getState().tasks?.[0]).toMatchObject({ status: 'failed' });
      expect(contextCalls).toBe(0);
    });
  });

  describe('续段路径：session 丢失重讲', () => {
    /** 计划轮不回 session id ⇒ 批准后无从续接 ⇒ 走首发语义重讲（与既有「session 丢失」用例同一脚本）。 */
    const lostSessionScripts = (): Script[] => [
      scripted(
        { type: 'message', text: '计划A\nPLAN_WAIT\n' },
        { type: 'done', exitCode: 0, text: '计划A\nPLAN_WAIT\n', sessionId: null }
      ),
      scripted({ type: 'done', exitCode: 0, text: '干完了。', sessionId: null }),
    ];

    test('无租约的重讲 → 续段信封带【任务工作区】（无独立工作区 + 任务号），排在计划全文之前', async () => {
      const h = makeHarness({ characters: [planFirstCharacter], scripts: lostSessionScripts() });
      const task = assign(h, '干活', 'ch-3');
      await flush();
      expect(h.store.getState().tasks![0].status).toBe('awaiting_approval');

      h.manager.approveTask(task.id);
      await flush();

      expect(h.calls).toHaveLength(2);
      const resumed = h.calls[1]?.prompt ?? '';
      expect(resumed).toContain('【任务工作区】');
      expect(resumed).toContain(`任务号：${task.id}`);
      expect(resumed).toContain('无独立工作区');
      expect(resumed.indexOf('【角色设定】')).toBeLessThan(resumed.indexOf('【任务工作区】'));
      expect(resumed.indexOf('【任务工作区】')).toBeLessThan(resumed.indexOf('【计划审批】'));
      // 首发与重讲写的是同一份块
      expect(hasLine(h.calls[0]?.prompt ?? '', '【任务工作区】')).toBe(true);
    });

    test('有租约的重讲 → 写的是续段实际要用的那份租约的路径与分支（= 同一份拼装）', async () => {
      const lifecycle = makeFakeWorkspaceLifecycle();
      const h = makeHarness({
        characters: [planFirstCharacter],
        scripts: lostSessionScripts(),
        workspaceLifecycle: lifecycle,
        cwdProvider: () => '/tmp/project-root',
      });
      const task = h.manager.assignTask({
        characterId: 'ch-3',
        prompt: '重构登录模块',
        workspace: { branch: fake.branch, retain: true },
      });
      expect(task).not.toBeNull();
      await flush();
      expect(h.store.getState().tasks![0].status).toBe('awaiting_approval');

      h.manager.approveTask(task!.id);
      await flush();

      expect(h.calls).toHaveLength(2);
      const stored = h.store.getState().tasks![0];
      expect(h.calls[1]?.prompt).toBe(
        buildResumedTaskPrompt(planFirstCharacter, stored, '计划A', undefined, undefined, {
          workspaceBlock: workspaceBlockWithContractLoop(task!.id, fake.cwd, fake.branch),
        })
      );
      expect(h.calls[1]?.prompt).toContain('工作区绝对路径：/tmp/fake-worktree');
      expect(h.calls[1]?.prompt).toContain('分支：stratix/fake-task');
      expect(h.calls[1]?.prompt).not.toContain('无独立工作区');
      // 信封里的路径 = 续段 spawn 实际使用的 cwd
      expect(h.calls[1]?.options?.cwd).toBe(fake.cwd);
      expect(h.store.getState().tasks![0].status).toBe('completed');
    });
  });
});

// ============================================================================
// agent 健康监测对接面（@since v3.30，task_054）：离线守门（035 的「在档」守门升级为
// 「在档且在线」）+ transport exit 异常旁路上报。规格⑤「灰显与拦截」的服务侧断言。
// ============================================================================

describe('离线守门：units.online === false → 任务直接 failed + 轻提示（task_054）', () => {
  const offlineUnit = {
    id: 'unit-1',
    name: '阿尔法',
    status: 'idle',
    missionId: null,
    power: 3,
    characterId: 'ch-1',
    online: false,
  } as const;

  test('守门第四条：离线角色任务 failed（不进 transport），原因带角色名', async () => {
    const h = makeHarness({ units: [offlineUnit], scripts: [scripted()] });
    assign(h, '干活');
    await flush();

    expect(h.calls).toHaveLength(0); // 拦在入口，没碰 transport
    const task = h.store.getState().tasks?.find((t) => t.characterId === 'ch-1');
    expect(task?.status).toBe('failed');
    expect(task?.output).toBe(taskOfflineReason('阿尔法'));
  });
  test('轻提示去重：队列里 N 条任务只提示一次（恢复即重置）', async () => {
    const toasts: string[] = [];
    const h = makeHarness({ units: [offlineUnit], scripts: [scripted()], notify: (text) => toasts.push(text) });
    assign(h, '第一件');
    assign(h, '第二件');
    await flush();

    expect(toasts).toEqual(['「阿尔法」当前离线']);
    expect(h.store.getState().tasks?.filter((t) => t.status === 'failed')).toHaveLength(2); // 任务各自都 failed

    // 恢复在线：下一条任务照常进 transport（去重位随守门通过重置，不再拦截）。
    h.setState({ units: [{ ...offlineUnit, online: true }] });
    assign(h, '恢复后');
    await flush();
    expect(h.calls).toHaveLength(1);
    expect(toasts).toHaveLength(1); // 不再有新提示
  });

  test('守门纯函数：在档 / 已检出但离线 → 拒；单位不带 online（老档）→ 不拦', () => {
    const onlineUnit: import('../../core/types').UnitView = { ...offlineUnit, online: undefined };
    const state = { characters: [character], detectedAgents: [detectedClaude], units: [offlineUnit] };
    expect(guardTaskCharacter(state, 'ch-1')).toEqual({
      ok: false,
      reason: taskOfflineReason('阿尔法'),
      offline: '阿尔法',
    });
    // online 缺省 = 在线（UnitView 契约：不写入即在档在线 —— 老档 / 未探测不误伤）。
    expect(guardTaskCharacter({ ...state, units: [{ ...offlineUnit, online: true }] }, 'ch-1').ok).toBe(true);
    expect(guardTaskCharacter({ ...state, units: [{ ...onlineUnit }] }, 'ch-1').ok).toBe(true);
    // 别人的单位掉线不拦 ch-1（characterId 不匹配）。
    expect(
      guardTaskCharacter({ ...state, units: [{ ...offlineUnit, characterId: 'ch-2' }] }, 'ch-1').ok
    ).toBe(true);
  });
});

describe('transport 异常上报：error 事件旁路上报健康监测（task_054）', () => {
  test('error 事件回调 (kind, code)；aborted 也透传（健康监测那边裁决）', async () => {
    const reported: Array<[AgentKind, string]> = [];
    const h = makeHarness({
      scripts: [scripted({ type: 'error', code: 'nonzero_exit', message: 'exit 137' } as TransportEvent)],
      onTransportError: (kind, code) => reported.push([kind, code]),
    });
    assign(h, '干活');
    await flush();

    expect(reported).toEqual([['claude-code', 'nonzero_exit']]);
    expect(h.store.getState().tasks?.find((t) => t.characterId === 'ch-1')?.status).toBe('failed'); // 主路照旧
  });

  test('回调抛错不绑架任务回路（failed 照落）', async () => {
    const h = makeHarness({
      scripts: [scripted({ type: 'error', code: 'spawn_failed', message: 'spawn 炸了' } as TransportEvent)],
      onTransportError: () => { throw new Error('审计口炸了'); },
    });
    assign(h, '干活');
    await flush();
    expect(h.store.getState().tasks?.find((t) => t.characterId === 'ch-1')?.status).toBe('failed');
  });
});

// ============================================================================
// 标题回写（@since v3.11，task_155）—— 标题不再由用户提供，由 worker 首轮回报生成
// ============================================================================

describe('extractGeneratedTaskTitle：首行口径', () => {
  test('带「标题：」标记 → 取标记后的内容', () => {
    expect(extractGeneratedTaskTitle('标题：重构总线\n正文…')).toBe('重构总线');
    expect(extractGeneratedTaskTitle('任务标题: 侦察北门')).toBe('侦察北门');
  });

  test('没标记 → 首行整行就是标题（兜底口径）', () => {
    expect(extractGeneratedTaskTitle('重构总线\n正文…')).toBe('重构总线');
  });

  test('markdown 前缀被剥掉（worker 常给标题加 # 或 -）', () => {
    expect(extractGeneratedTaskTitle('## 重构总线')).toBe('重构总线');
    expect(extractGeneratedTaskTitle('- 重构总线')).toBe('重构总线');
  });

  test('空输出 → null（没有标题就不写回）', () => {
    expect(extractGeneratedTaskTitle('')).toBeNull();
    expect(extractGeneratedTaskTitle('   \n  \n')).toBeNull();
  });

  test('超长截断到上限（末尾补省略号）', () => {
    const long = '标'.repeat(50);
    const title = extractGeneratedTaskTitle(long);
    expect(title).not.toBeNull();
    expect((title as string).length).toBe(MAX_GENERATED_TASK_TITLE);
    expect(title?.endsWith('…')).toBe(true);
  });
});

describe('标题回写：worker 首轮回报 → 任务单标题（@since v3.11，task_155）', () => {
  /** 一个带单位的夹具（任务单要有单位才能进 running 相位）。 */
  const withUnit = [{ id: 'u-1', name: '阿尔法', status: 'idle' as const, missionId: null, power: 3, characterId: 'ch-1' }];

  test('标题待生成 → 向 worker 要标题，首轮回报的标题写回任务单', async () => {
    let h!: Harness;
    h = makeHarness({
      units: withUnit,
      scripts: [
        scripted(
          { type: 'message', text: '标题：重构总线\n正在动手…' },
          { type: 'done', exitCode: 0, text: '标题：重构总线\n干完了', sessionId: 's-1' },
        ),
      ],
      missionTitle: (id) => h.store.getState().missions.find((m) => m.id === id)?.title ?? null,
      onMissionTitle: (id, title) => { h.missionManager.applyGeneratedTitle(id, title); },
    });

    // 立一条占位标题的任务单（标题由 Agent 生成）。
    const mission = h.missionManager.createMission({ title: MISSION_TITLE_PENDING, unitIds: ['u-1'] });
    expect(mission).not.toBeNull();
    h.missionManager.decideMission((mission as { id: string }).id, 'accept');

    h.manager.assignTask({ characterId: 'ch-1', prompt: '重构总线', missionId: (mission as { id: string }).id });
    await flush();

    // ① 发给 worker 的 prompt 里带「要标题」的指令。
    expect(h.calls[0]?.prompt).toContain('标题');
    // ② 任务单标题从占位变成生成的标题。
    const mission2 = h.store.getState().missions.find((m) => m.id === (mission as { id: string }).id);
    expect(mission2?.title).toBe('重构总线');
  });

  test('标题不是占位 → 不向 worker 要标题，也不覆盖别人的标题', async () => {
    let h!: Harness;
    const written: string[] = [];
    h = makeHarness({
      units: withUnit,
      scripts: [
        scripted(
          { type: 'message', text: '标题：worker 给的\n正文…' },
          { type: 'done', exitCode: 0, text: '标题：worker 给的\n正文…', sessionId: 's-1' },
        ),
      ],
      missionTitle: (id) => h.store.getState().missions.find((m) => m.id === id)?.title ?? null,
      onMissionTitle: (id, title) => { written.push(title); h.missionManager.applyGeneratedTitle(id, title); },
    });

    const mission = h.missionManager.createMission({ title: '人工起的标题', unitIds: ['u-1'] });
    h.missionManager.decideMission((mission as { id: string }).id, 'accept');

    h.manager.assignTask({ characterId: 'ch-1', prompt: '干活', missionId: (mission as { id: string }).id });
    await flush();

    expect(written).toEqual([]);
    const mission2 = h.store.getState().missions.find((m) => m.id === (mission as { id: string }).id);
    expect(mission2?.title).toBe('人工起的标题');
  });
});

// ============================================================================
// 受控停止在跑 / 待批准的任务（task_252）
// ============================================================================

/**
 * 挂起脚本：吐一条 message 后**等 AbortSignal**，被中止时按 transport 的既有口径收尾
 * （error{aborted}）—— 复刻 cli-transport 的终止路径（真实实现里是 killTree 杀进程树）。
 */
function abortableScript(message = '开工了'): Script {
  return async function* script(record): AsyncGenerator<TransportEvent> {
    yield { type: 'message', text: message };
    const signal = record.options?.signal;
    if (!signal) return;
    await new Promise<void>((resolve) => {
      if (signal.aborted) {
        resolve();
        return;
      }
      signal.addEventListener('abort', () => resolve(), { once: true });
    });
    yield { type: 'error', message: '调用被取消，已终止进程', code: 'aborted' };
  };
}

describe('受控停止在跑 / 待批准的任务（task_252）', () => {
  test('running：停止 → AbortSignal 触发 → 执行收尾 → 终态 failed（既有 aborted 语义）+ 队列下一条继续跑', async () => {
    const h = makeHarness({
      scripts: [abortableScript(), scripted({ type: 'done', exitCode: 0, text: '下一件事完成。', sessionId: null })],
    });
    const task = assign(h, '跑很久的活');
    await flush();
    expect(h.store.getState().tasks!.find((t) => t.id === task.id)?.status).toBe('running');

    // 排队一条：停止后它必须接着跑（角色占位释放 → 队列续泵）
    const second = assign(h, '下一件事');
    await flush();
    expect(h.store.getState().tasks!.find((t) => t.id === second.id)?.status).toBe('queued');

    const outcome = await h.service.stopTask(task.id, '任务已被 driver「external:mcp」请求停止');
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) throw new Error('应当停止成功');
    expect(outcome.previousStatus).toBe('running');
    expect(outcome.idempotent).toBe(false);
    expect(outcome.reason).toBe('任务已被 driver「external:mcp」请求停止');

    await flush();

    // 终态：既有六态里的 failed（不新增第七态）；失败原因以「已中断：」开头 ⇒
    // 结果信封的 failureCode 仍是**既有**的 aborted（@stratix-rts/task-engine 的口径）。
    const stored = h.store.getState().tasks!.find((t) => t.id === task.id);
    expect(stored?.status).toBe('failed');
    expect(stored?.output).toContain('已中断：');
    expect(stored?.output).toContain('任务已被 driver「external:mcp」请求停止');
    expect(taskFailureCode({ status: 'failed', output: stored!.output })).toBe('aborted');

    // 落库 / 回流各一次（不双 settle）
    expect(h.persisted.filter((r) => r.id === task.id && r.status === 'failed')).toHaveLength(1);
    expect(h.settled.filter((r) => r.id === task.id)).toHaveLength(1);

    // 角色占位释放 → 同角色队列的下一条接着跑
    expect(h.service.isBusy('ch-1')).toBe(false);
    expect(h.calls).toHaveLength(2);
    expect(h.store.getState().tasks!.find((t) => t.id === second.id)?.status).toBe('completed');
  });

  test('重复停止幂等：第二次不再二次收尾（只有一条 failed 落库 / 一次回流 / 一次 settle）', async () => {
    const h = makeHarness({ scripts: [abortableScript()] });
    const task = assign(h, '跑很久的活');
    await flush();

    const first = await h.service.stopTask(task.id, '停');
    expect(first.ok).toBe(true);
    const second = await h.service.stopTask(task.id, '停');
    expect(second.ok).toBe(true);
    if (!second.ok) throw new Error('应当停止成功');
    expect(second.idempotent).toBe(true);

    await flush();

    // 收尾后再停一次仍然是幂等成功（不是错误），且**不**产生第二次收尾
    const third = await h.service.stopTask(task.id, '停');
    expect(third.ok).toBe(true);
    if (!third.ok) throw new Error('应当幂等成功');
    expect(third.idempotent).toBe(true);
    await flush();

    expect(h.settled.filter((r) => r.id === task.id)).toHaveLength(1);
    expect(h.persisted.filter((r) => r.id === task.id && r.status === 'failed')).toHaveLength(1);
  });

  test('awaiting_approval：无 CLI 在跑 → 释放审批占位、消费续段记录、worktree 只 settle 一次', async () => {
    const lifecycle = makeFakeWorkspaceLifecycle();
    const store = makeMemoryContinuationStore();
    const h = makeHarness({
      characters: [planFirstCharacter],
      scripts: [planRoundScript(), scripted({ type: 'done', exitCode: 0, text: '下一件事完成。', sessionId: null })],
      continuationStore: store,
      workspaceLifecycle: lifecycle,
      cwdProvider: () => '/tmp/project-root',
    });
    const task = h.manager.assignTask({
      characterId: 'ch-3',
      prompt: '重构登录模块',
      workspace: { branch: 'stratix/fake-task', retain: true },
    });
    expect(task).not.toBeNull();
    await flush();
    expect(h.store.getState().tasks![0].status).toBe('awaiting_approval');
    expect(h.service.isBusy('ch-3')).toBe(true);

    const outcome = await h.service.stopTask(task!.id, '任务已被 driver「external:mcp」请求停止');
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) throw new Error('应当停止成功');
    expect(outcome.previousStatus).toBe('awaiting_approval');
    await flush();

    // 终态 failed（既有六态之一）
    const stored = h.store.getState().tasks![0];
    expect(stored.status).toBe('failed');
    expect(stored.output).toContain('已中断：');
    expect(taskFailureCode({ status: 'failed', output: stored.output })).toBe('aborted');
    // 续段记录被消费（不会再被批准续发）
    expect(store.get(task!.id)).toBeNull();
    // worktree 现场只 settle 一次
    expect(lifecycle.settled.filter((s) => s.outcome === 'failed')).toHaveLength(1);
    // 审批占位释放 → 角色不再 busy
    expect(h.service.isBusy('ch-3')).toBe(false);
  });

  test('排队中的任务：stopTask 拒（not-running）—— 排队取消仍走既有 task.cancel 命令', async () => {
    const h = makeHarness({ scripts: [abortableScript()] });
    const first = assign(h, '跑很久的活');
    await flush();
    const queued = assign(h, '排队的活');
    await flush();
    expect(h.store.getState().tasks!.find((t) => t.id === queued.id)?.status).toBe('queued');

    const outcome = await h.service.stopTask(queued.id, '停');
    expect(outcome.ok).toBe(false);
    if (outcome.ok) throw new Error('应当拒绝');
    expect(outcome.code).toBe('not-running');
    expect(outcome.status).toBe('queued');
    // 排队的那条**没被**停掉（排队取消是 core 的 task.cancel 的事）
    expect(h.store.getState().tasks!.find((t) => t.id === queued.id)?.status).toBe('queued');

    // 收尾干净：把在跑的那条停掉，避免测试留下悬挂执行
    await h.service.stopTask(first.id, '收尾');
    await flush();
  });

  test('状态说在跑但本进程没有执行现场 → 如实拒绝（不假停止：状态不许被改写）', async () => {
    const h = makeHarness({ scripts: [] });
    const orphan = createQueuedTask({
      id: 'task_orphan',
      characterId: 'ch-1',
      prompt: '执行在别处的活',
      createdAt: 1,
    });
    h.store.setState((state) => ({
      ...state,
      tasks: [...(state.tasks ?? []), { ...orphan, status: 'running', startedAt: 2 }],
    }));

    const outcome = await h.service.stopTask('task_orphan', '停');
    expect(outcome.ok).toBe(false);
    if (outcome.ok) throw new Error('应当拒绝');
    expect(outcome.code).toBe('no-active-run');
    expect(outcome.status).toBe('running');
    // 状态纹丝不动（假停止会留下一条死任务 + 还在跑的进程）
    expect(h.store.getState().tasks!.find((t) => t.id === 'task_orphan')?.status).toBe('running');
  });

  test('不存在的任务 → not-found（如实说清，不编造）', async () => {
    const h = makeHarness({ scripts: [] });
    const outcome = await h.service.stopTask('task_ghost', '停');
    expect(outcome.ok).toBe(false);
    if (outcome.ok) throw new Error('应当拒绝');
    expect(outcome.code).toBe('not-found');
  });
});

describe('TeamPlan evaluation lane 生命周期', () => {
  test('并发 prepare/start 复用同一租约，重复失败 settle 只迁移和保存一次', async () => {
    const lifecycle = makeFakeWorkspaceLifecycle();
    const h = makeHarness({
      scripts: [],
      workspaceLifecycle: lifecycle,
      cwdProvider: () => '/tmp/project-root',
    });
    const task = h.manager.assignTask({
      characterId: 'ch-1',
      prompt: 'evaluation lane',
      idempotencyKey: `${TEAM_PLAN_EVALUATION_TASK_PREFIX}plan:request`,
      workspace: {
        branch: 'stratix/evaluation-lane',
        retain: true,
        delivery: {
          allowedPaths: ['src/app'],
          forbiddenPaths: ['.long-run-agent', 'package-lock.json'],
          verificationCommands: ['git diff --check'],
        },
      },
    })!;
    expect(task.status).toBe('queued');
    expect(h.calls).toHaveLength(0);

    const [left, right] = await Promise.all([
      h.service.prepareEvaluationWorkspace(task.id),
      h.service.prepareEvaluationWorkspace(task.id),
    ]);
    expect(left).toBe(right);
    await Promise.all([
      h.service.startEvaluationTask(task.id),
      h.service.startEvaluationTask(task.id),
    ]);
    expect(lifecycle.prepared).toHaveLength(1);
    expect(h.store.getState().tasks?.[0]?.status).toBe('running');
    expect(h.calls).toHaveLength(0);

    await Promise.all([
      h.service.settleEvaluationTask(task.id, 'failed', 'needs_human：保留现场'),
      h.service.settleEvaluationTask(task.id, 'failed', 'duplicate terminal'),
    ]);
    await flush();
    expect(h.store.getState().tasks?.[0]).toMatchObject({
      status: 'failed', output: expect.stringContaining('needs_human：保留现场'),
    });
    expect(lifecycle.settled).toEqual([
      { outcome: 'failed', sessionLog: '', allowedPaths: ['src/app'] },
    ]);
    expect(h.settled).toEqual([expect.objectContaining({ id: task.id, status: 'failed' })]);
    expect(h.persisted.filter((record) => record.id === task.id && record.status === 'failed')).toHaveLength(1);
    expect(h.calls).toHaveLength(0);
  });
});

// ============================================================================
// referenceFiles S2：任务记录 → SpawnOptions（首发、审批续段与工作区准备）
// ============================================================================

describe('referenceFiles S2：任务记录透传到 transport', () => {
  const files = ['/data/task-artifacts/task_1/a.png', '/data/textures/b.webp'] as const;
  const minimaxCharacter: CharacterView = { ...character, agentKind: 'minimax' };
  const detectedMinimax: DetectedAgent = {
    kind: 'minimax', tier: 'T1', installed: true, status: 'installed', version: '0.8.3', path: '/fake/mcode',
  };

  test('首发 spawn 收到任务记录原清单，工作区 prepare 收到同一份清单', async () => {
    const lifecycle = makeFakeWorkspaceLifecycle();
    const h = makeHarness({
      characters: [minimaxCharacter], detected: [detectedMinimax],
      workspaceLifecycle: lifecycle, cwdProvider: () => '/repo',
      scripts: [scripted({ type: 'done', exitCode: 0, text: '看完图了', sessionId: null })],
    });
    const task = h.manager.assignTask({
      characterId: 'ch-1', prompt: '看图评审', referenceFiles: files,
      workspace: { branch: 'stratix/reference-files', retain: true },
    });
    expect(task).not.toBeNull();
    await flush();

    expect(h.calls).toHaveLength(1);
    expect(h.calls[0].options?.referenceFiles).toEqual(files);
    expect(lifecycle.prepared).toHaveLength(1);
    expect(lifecycle.prepared[0].referenceFiles).toEqual(files);
  });

  test('计划批准后的续段仍带同一任务记录的 referenceFiles', async () => {
    const h = makeHarness({
      characters: [{ ...planFirstCharacter, agentKind: 'minimax' }], detected: [detectedMinimax],
      scripts: [
        planRoundScript(),
        scripted({ type: 'done', exitCode: 0, text: '续段看完图了', sessionId: 'plan-sess-7' }),
      ],
    });
    const task = h.manager.assignTask({
      characterId: 'ch-3', prompt: '先看图出计划', referenceFiles: files,
    });
    expect(task).not.toBeNull();
    await flush();
    expect(h.calls[0].options?.referenceFiles).toEqual(files);

    h.manager.approveTask(task!.id);
    await flush();

    expect(h.calls).toHaveLength(2);
    expect(h.calls[1].options?.referenceFiles).toEqual(files);
  });
});

// ============================================================================
// 角色级模型绑定（task_254_02）：承接角色的 model → transport 的 spawn 入参
// ============================================================================

/** 绑了角色级模型的角色（@since task_254_02）。 */
const modelBoundCharacter: CharacterView = { ...character, model: 'glm-5.4' };

/** openclaw 角色：在 MODEL_FLAG_KINDS 白名单里 ⇒ 这家 CLI 支持指定模型（adapter 映射成 --model <model>）。 */
const openclawModelCharacter: CharacterView = {
  ...character,
  id: 'ch-oc',
  name: '章鱼',
  agentKind: 'openclaw',
  model: 'glm-5.4',
};

const detectedOpenclaw: DetectedAgent = {
  kind: 'openclaw',
  tier: 'T1',
  installed: true,
  status: 'installed',
  version: '2026.4.2',
  path: '/usr/local/bin/openclaw',
};

/** dsh 角色：不在 MODEL_FLAG_KINDS 白名单里 ⇒ 这家 CLI 不支持指定模型（白名单外种类的样本）。 */
const dshModelCharacter: CharacterView = {
  ...character,
  id: 'ch-dsh',
  name: '蜗牛',
  agentKind: 'dsh',
  model: 'glm-5.4',
};

const detectedDsh: DetectedAgent = {
  kind: 'dsh',
  tier: 'T2',
  installed: true,
  status: 'installed',
  version: '0.1.0',
  path: '/usr/local/bin/dsh',
};

/** 会话里那条「模型绑定未生效」step 埋点（一条也没有 ⇒ 空数组）。 */
function modelBindingSteps(events: readonly SessionEvent[]): Array<{ readonly label: string; readonly detail?: string }> {
  return events
    .filter((event) => event.type === 'step')
    .map((event) => event.payload)
    .filter((payload) => payload.label === '模型绑定未生效');
}

describe('角色级模型绑定（task_254_02）：承接角色的 model 透传给 transport', () => {
  test('绑了模型 ⇒ spawn 入参带 model（白名单内的 claude-code）', async () => {
    const h = makeHarness({
      characters: [modelBoundCharacter],
      scripts: [scripted({ type: 'done', exitCode: 0, text: '干完了。', sessionId: null })],
    });
    assign(h, '侦察北门');
    await flush();

    expect(h.calls).toHaveLength(1);
    expect(h.calls[0].options?.model).toBe('glm-5.4');
  });

  test('没绑模型 ⇒ spawn 入参带 model: null（缺省 = 不指定，CLI 用自己的默认模型）', async () => {
    const h = makeHarness({
      characters: [character], // 老档案形状：字段缺省 = 未绑定
      scripts: [scripted({ type: 'done', exitCode: 0, text: '干完了。', sessionId: null })],
    });
    assign(h, '侦察北门');
    await flush();

    expect(h.calls).toHaveLength(1);
    expect(h.calls[0].options?.model).toBeNull();
  });

  test('续段执行（批准后）同样带同一个 model（同一条任务从头到尾一个模型）', async () => {
    const h = makeHarness({
      characters: [{ ...planFirstCharacter, model: 'glm-5.4' }],
      scripts: [
        planRoundScript(),
        scripted(
          { type: 'session', sessionId: 'plan-sess-7' },
          { type: 'message', text: '按计划做完了。' },
          { type: 'done', exitCode: 0, text: '按计划做完了。', sessionId: 'plan-sess-7' }
        ),
      ],
    });
    const task = assign(h, '重构登录模块', 'ch-3');
    await flush();
    expect(h.calls[0].options?.model).toBe('glm-5.4');

    h.manager.approveTask(task.id);
    await flush();

    expect(h.calls).toHaveLength(2);
    expect(h.calls[1].options?.model).toBe('glm-5.4');
  });

  test('白名单内的种类（openclaw）：绑了模型 ⇒ spawn 入参带 model + 没有「模型绑定未生效」埋点', async () => {
    const h = makeHarness({
      characters: [openclawModelCharacter],
      detected: [detectedOpenclaw],
      withSessions: true,
      scripts: [scripted({ type: 'done', exitCode: 0, text: '干完了。', sessionId: null })],
    });
    assign(h, '侦察北门', 'ch-oc');
    await flush();

    expect(h.calls).toHaveLength(1);
    expect(h.store.getState().tasks![0]).toMatchObject({ status: 'completed' });
    // 入参带 model（传输层不解释、不校验；映射成 --model 旗标是 adapter 的事，见 cli-transport-adapters 用例）。
    expect(h.calls[0].options?.model).toBe('glm-5.4');
    // openclaw 在 MODEL_FLAG_KINDS 白名单里 ⇒ 绑定生效，不记「模型绑定未生效」。
    expect(modelBindingSteps(h.sessionEvents())).toHaveLength(0);
  });

  test('白名单外的种类（dsh）：绑了模型 ⇒ 任务照常跑 + 恰好一条「模型绑定未生效」埋点', async () => {
    const h = makeHarness({
      characters: [dshModelCharacter],
      detected: [detectedDsh],
      withSessions: true,
      scripts: [scripted({ type: 'done', exitCode: 0, text: '干完了。', sessionId: null })],
    });
    assign(h, '侦察北门', 'ch-dsh');
    await flush();

    // 照常执行（不因「绑定没生效」而失败）。
    expect(h.calls).toHaveLength(1);
    expect(h.store.getState().tasks![0]).toMatchObject({ status: 'completed' });
    // 入参照带（传输层不解释、不校验）。
    expect(h.calls[0].options?.model).toBe('glm-5.4');

    const steps = modelBindingSteps(h.sessionEvents());
    expect(steps).toHaveLength(1);
    expect(steps[0].detail).toBe(
      '已绑定模型 glm-5.4，但 dsh 的 CLI 不支持指定模型，按默认模型执行'
    );
  });

  test('不支持指定模型的种类：没绑模型 ⇒ 没有「模型绑定未生效」埋点', async () => {
    const h = makeHarness({
      characters: [{ ...openclawModelCharacter, model: null }],
      detected: [detectedOpenclaw],
      withSessions: true,
      scripts: [scripted({ type: 'done', exitCode: 0, text: '干完了。', sessionId: null })],
    });
    assign(h, '侦察北门', 'ch-oc');
    await flush();

    expect(h.calls[0].options?.model).toBeNull();
    expect(modelBindingSteps(h.sessionEvents())).toHaveLength(0);
  });

  test('白名单内的种类（claude-code）绑了模型 ⇒ 没有「模型绑定未生效」埋点', async () => {
    const h = makeHarness({
      characters: [modelBoundCharacter],
      withSessions: true,
      scripts: [scripted({ type: 'done', exitCode: 0, text: '干完了。', sessionId: null })],
    });
    assign(h, '侦察北门');
    await flush();

    expect(h.calls[0].options?.model).toBe('glm-5.4');
    expect(modelBindingSteps(h.sessionEvents())).toHaveLength(0);
  });
});

// ============================================================================
// worker 会话 id 记账（steer S1，mission_1796770596115_10）：所有任务都记下并随快照落库
// ============================================================================

describe('worker 会话 id 记账（steer S1）：所有任务都记下并随快照落库', () => {
  test('session 事件没来过、done 带会话 id：以 done 为准，终态快照带着它', async () => {
    const h = makeHarness({
      scripts: [
        scripted(
          { type: 'message', text: '完成' },
          { type: 'done', exitCode: 0, text: '完成', sessionId: 'done-sess-2' }
        ),
      ],
    });
    assign(h, '常规任务');
    await flush();

    // 落库四段：queued → running → running（done 记下会话 id 的同一拍）→ completed
    expect(h.persisted.map((r) => r.status)).toEqual(['queued', 'running', 'running', 'completed']);
    expect(h.persisted.at(-1)?.sessionId).toBe('done-sess-2');
    // 首轮 spawn 仍不带会话 id（会话隔离不变）
    expect(h.calls[0].options?.sessionId ?? null).toBeNull();
  });

  test('done 没带会话 id ⇒ 保留 session 事件记下的那个，不再多落快照', async () => {
    const h = makeHarness({
      scripts: [
        scripted(
          { type: 'session', sessionId: 'first-sess-1' },
          { type: 'message', text: '完成' },
          { type: 'done', exitCode: 0, text: '完成', sessionId: null }
        ),
      ],
    });
    assign(h, '常规任务');
    await flush();

    expect(h.persisted.map((r) => r.status)).toEqual(['queued', 'running', 'running', 'completed']);
    expect(h.persisted[1]).not.toHaveProperty('sessionId'); // task.started 那次还没记下
    expect(h.persisted[2]).toMatchObject({ status: 'running', sessionId: 'first-sess-1' });
    expect(h.persisted.at(-1)?.sessionId).toBe('first-sess-1');
  });

  test('没回报会话 id 的任务：快照序列与内容都不变（不带 sessionId 键）', async () => {
    const h = makeHarness({
      scripts: [scripted({ type: 'done', exitCode: 0, text: '完成', sessionId: null })],
    });
    assign(h, '无会话任务');
    await flush();

    expect(h.persisted.map((r) => r.status)).toEqual(['queued', 'running', 'completed']);
    for (const record of h.persisted) expect(record).not.toHaveProperty('sessionId');
  });

  test('自定义 agent（kind = custom:<id>）回报了会话 id 也不记：快照永远不带 sessionId', async () => {
    const customCharacter: CharacterView = { ...character, id: 'ch-cx', agentKind: 'custom:mycli' };
    const h = makeHarness({
      characters: [customCharacter],
      detected: [
        {
          kind: 'custom:mycli',
          tier: 'T1',
          installed: true,
          status: 'installed',
          version: '1.0.0',
          path: '/usr/local/bin/mycli',
        },
      ],
      scripts: [
        scripted(
          { type: 'session', sessionId: 'cx-sess-5' },
          { type: 'done', exitCode: 0, text: '完成', sessionId: 'cx-sess-5' }
        ),
      ],
    });
    assign(h, '自定义活', 'ch-cx');
    await flush();

    expect(h.store.getState().tasks![0]).toMatchObject({ status: 'completed' });
    expect(h.persisted.map((r) => r.status)).toEqual(['queued', 'running', 'completed']); // 不多落快照
    for (const record of h.persisted) expect(record).not.toHaveProperty('sessionId');
  });

  test('审批续段：首轮记下的会话 id 进终态快照；续段换了会话 id 以续段为准', async () => {
    const h = makeHarness({
      characters: [planFirstCharacter],
      scripts: [
        scripted(
          { type: 'session', sessionId: 'plan-sess-7' },
          { type: 'message', text: 'PLAN_WAIT\n一、摸底。' },
          { type: 'done', exitCode: 0, text: 'PLAN_WAIT\n一、摸底。', sessionId: 'plan-sess-7' }
        ),
        scripted(
          { type: 'session', sessionId: 'cont-sess-8' },
          { type: 'message', text: '干完了' },
          { type: 'done', exitCode: 0, text: '干完了', sessionId: 'cont-sess-8' }
        ),
      ],
    });
    assign(h, '先出计划', 'ch-3');
    await flush();
    expect(h.store.getState().tasks![0]).toMatchObject({ status: 'awaiting_approval' });

    h.manager.approveTask(h.store.getState().tasks![0].id);
    await flush();

    const final = h.persisted.at(-1)!;
    expect(final).toMatchObject({ status: 'completed', sessionId: 'cont-sess-8' });
    // running 快照依次：首轮开工（还没记下）→ 首轮记下会话 id → 批准落回 running（带首轮的 id）
    //                  → 续段回报新会话 id（同一个 id 不重复落快照）
    expect(h.persisted.filter((r) => r.status === 'running').map((r) => r.sessionId)).toEqual([
      undefined,
      'plan-sess-7',
      'plan-sess-7',
      'cont-sess-8',
    ]);
  });
});
// ============================================================================
// steer（mission_1796770596115_10 S2）：运行中追加指令
// ============================================================================

describe('steer（S2）：运行中追加指令，中止当前轮后续一轮', () => {
  test('续轮换新进程：重 spawn 后按轮重走（执行开始留痕 + 同 session 续一轮）', async () => {
    const stuck = gated(
      [{ type: 'session', sessionId: 'sess-a' }, { type: 'message', text: '第一轮做到一半' }],
      [{ type: 'error', code: 'aborted', message: 'aborted' }]
    );
    const h = makeHarness({
      withSessions: true,
      scripts: [
        stuck.script,
        scripted(
          { type: 'message', text: '按追加指令做完了' },
          { type: 'done', exitCode: 0, text: '按追加指令做完了', sessionId: 'sess-a' }
        ),
      ],
    });
    const task = assign(h, '原始任务');
    await flush();
    expect(h.store.getState().tasks![0]).toMatchObject({ status: 'running' });

    const outcome = await h.service.steerTask(task.id, '改成往东', 'xunji');
    expect(outcome).toEqual({ ok: true, taskId: task.id, status: 'running', mode: 'resume' });
    stuck.release();
    await flush();

    // 续轮是**新的 spawn**（换新进程写事件）：idle / wall-clock 按轮计时随本轮重新武装。
    expect(h.calls).toHaveLength(2);
    expect(h.calls[1].options?.sessionId).toBe('sess-a');
    // 换轮留痕：连续两条「执行开始」step（首轮 + 续轮各一条），续轮 detail 标明续轮身份。
    const starts = h
      .sessionEvents()
      .filter((event) => event.type === 'step')
      .map((event) => event.payload)
      .filter((payload) => payload.label === '执行开始');
    expect(starts).toHaveLength(2);
    expect(starts[1]!.detail).toContain('追加指令续轮');
    expect(starts[1]!.detail).toContain('mode=resume');
    // 全程不 failed。
    expect(h.store.getState().tasks![0]).toMatchObject({ status: 'completed', output: '按追加指令做完了' });
  });

  test('有会话 id ⇒ resume：同 session 续一轮、只发追加指令、全程不 failed', async () => {
    const stuck = gated(
      [{ type: 'session', sessionId: 'sess-a' }, { type: 'message', text: '第一轮做到一半' }],
      [{ type: 'error', code: 'aborted', message: 'aborted' }]
    );
    const audits: TaskSteerAuditEntry[] = [];
    const h = makeHarness({
      scripts: [
        stuck.script,
        scripted(
          { type: 'message', text: '按追加指令做完了' },
          { type: 'done', exitCode: 0, text: '按追加指令做完了', sessionId: 'sess-a' }
        ),
      ],
      onTaskSteer: (entry) => audits.push(entry),
    });
    const task = assign(h, '原始任务');
    await flush();
    expect(h.store.getState().tasks![0]).toMatchObject({ status: 'running' });

    const outcome = await h.service.steerTask(task.id, '改成往东', 'xunji');
    expect(outcome).toEqual({ ok: true, taskId: task.id, status: 'running', mode: 'resume' });
    stuck.release();
    await flush();

    expect(h.calls).toHaveLength(2);
    expect(h.calls[1].options?.sessionId).toBe('sess-a');
    expect(h.calls[1].prompt).toContain('改成往东');
    expect(h.calls[1].prompt).not.toContain('原始任务'); // resume 不重发原合同
    expect(h.store.getState().tasks![0]).toMatchObject({ status: 'completed', output: '按追加指令做完了' });
    expect(h.persisted.map((r) => r.status)).not.toContain('failed');
    expect(h.settled).toHaveLength(1);
    expect(audits).toEqual([
      expect.objectContaining({ taskId: task.id, characterId: 'ch-1', who: 'xunji', instruction: '改成往东', mode: 'resume' }),
    ]);
    // 任务收尾后执行位释放：下一条能接着跑
    const next = assign(h, '下一条');
    await flush();
    expect(h.store.getState().tasks!.find((item) => item.id === next.id)).toMatchObject({ status: 'completed' });
  });

  test('没有会话 id ⇒ restart：重发原合同 + 追加指令 + 半成品尾部，新会话', async () => {
    const stuck = gated(
      [{ type: 'message', text: '半成品输出' }],
      [{ type: 'error', code: 'aborted', message: 'aborted' }]
    );
    const h = makeHarness({
      scripts: [
        stuck.script,
        scripted({ type: 'message', text: '重做完了' }, { type: 'done', exitCode: 0, text: '重做完了', sessionId: null }),
      ],
    });
    const task = assign(h, '原始任务');
    await flush();

    const outcome = await h.service.steerTask(task.id, '改成往西', 'xunji');
    expect(outcome).toMatchObject({ ok: true, mode: 'restart' });
    stuck.release();
    await flush();

    expect(h.calls[1].options?.sessionId ?? null).toBeNull();
    expect(h.calls[1].prompt).toContain('原始任务');
    expect(h.calls[1].prompt).toContain('改成往西');
    expect(h.calls[1].prompt).toContain('半成品输出');
    expect(h.store.getState().tasks![0]).toMatchObject({ status: 'completed', output: '重做完了' });
  });

  test('拒收面：终态 / 不存在 / 空指令；受理后未接手时再追加 ⇒ already-steering', async () => {
    const stuck = gated([{ type: 'message', text: '做着' }], [{ type: 'error', code: 'aborted', message: 'aborted' }]);
    const h = makeHarness({
      scripts: [stuck.script, scripted({ type: 'done', exitCode: 0, text: '续轮完成', sessionId: null })],
    });
    const task = assign(h, '原始任务');
    await flush();

    expect(await h.service.steerTask('task_nope', 'x', 'xunji')).toMatchObject({ ok: false, code: 'not-found' });
    expect(await h.service.steerTask(task.id, '   ', 'xunji')).toMatchObject({ ok: false, code: 'invalid-instruction' });
    expect(await h.service.steerTask(task.id, 'x'.repeat(8001), 'xunji')).toMatchObject({ ok: false, code: 'invalid-instruction' });

    expect(await h.service.steerTask(task.id, '第一条', 'xunji')).toMatchObject({ ok: true });
    expect(await h.service.steerTask(task.id, '第二条', 'xunji')).toMatchObject({ ok: false, code: 'already-steering' });
    stuck.release();
    await flush();
    expect(h.store.getState().tasks![0]).toMatchObject({ status: 'completed' });
    expect(await h.service.steerTask(task.id, '再追加', 'xunji')).toMatchObject({ ok: false, code: 'not-running' });
  });

  test('停止优先：先受理追加指令再受理停止 ⇒ 按停止收尾、不续轮；反过来追加指令被拒', async () => {
    const stuck = gated([{ type: 'message', text: '做着' }], [{ type: 'error', code: 'aborted', message: 'aborted' }]);
    const h = makeHarness({
      scripts: [stuck.script, scripted({ type: 'done', exitCode: 0, text: '不该跑到这里', sessionId: null })],
    });
    const task = assign(h, '原始任务');
    await flush();

    expect(await h.service.steerTask(task.id, '第一条', 'xunji')).toMatchObject({ ok: true, mode: 'restart' });
    expect(await h.service.stopTask(task.id, '人叫停')).toMatchObject({ ok: true, previousStatus: 'running' });
    stuck.release();
    await flush();

    expect(h.calls).toHaveLength(1); // 没有续轮
    expect(h.store.getState().tasks![0]).toMatchObject({ status: 'failed' });
    expect(h.store.getState().tasks![0]!.output).toContain('人叫停');

    // 反过来：已受理停止的任务再追加指令 ⇒ stopping
    const other = gated([{ type: 'message', text: '做着' }], [{ type: 'error', code: 'aborted', message: 'aborted' }]);
    const h2 = makeHarness({ scripts: [other.script] });
    const task2 = assign(h2, '另一条');
    await flush();
    expect(await h2.service.stopTask(task2.id, '人叫停')).toMatchObject({ ok: true });
    expect(await h2.service.steerTask(task2.id, '第一条', 'xunji')).toMatchObject({ ok: false, code: 'stopping' });
    other.release();
    await flush();
  });

  test('续轮里再追加 ⇒ 再续一轮，每条都留审计，全程不 failed', async () => {
    const first = gated([{ type: 'session', sessionId: 'sess-1' }], [{ type: 'error', code: 'aborted', message: 'aborted' }]);
    const second = gated([], [{ type: 'error', code: 'aborted', message: 'aborted' }]);
    const audits: TaskSteerAuditEntry[] = [];
    const h = makeHarness({
      scripts: [
        first.script,
        second.script,
        scripted(
          { type: 'message', text: '第三轮完成' },
          { type: 'done', exitCode: 0, text: '第三轮完成', sessionId: 'sess-1' }
        ),
      ],
      onTaskSteer: (entry) => audits.push(entry),
    });
    const task = assign(h, '原始任务');
    await flush();

    expect(await h.service.steerTask(task.id, '第一次', 'xunji')).toMatchObject({ ok: true, mode: 'resume' });
    first.release();
    await flush();
    expect(h.calls).toHaveLength(2);

    expect(await h.service.steerTask(task.id, '第二次', 'xunji')).toMatchObject({ ok: true, mode: 'resume' });
    expect(await h.service.steerTask(task.id, '第三次', 'xunji')).toMatchObject({ ok: false, code: 'already-steering' });
    second.release();
    await flush();

    expect(h.calls).toHaveLength(3);
    expect(h.calls[2].options?.sessionId).toBe('sess-1');
    expect(h.calls[2].prompt).toContain('第二次');
    expect(h.store.getState().tasks![0]).toMatchObject({ status: 'completed', output: '第三轮完成' });
    expect(h.persisted.map((r) => r.status)).not.toContain('failed');
    expect(audits.map((entry) => entry.instruction)).toEqual(['第一次', '第二次']);
  });

  test('restart 模式的半成品尾部超过 2000 字 ⇒ 只带最后 2000 字', async () => {
    const stuck = gated(
      [{ type: 'message', text: `${'a'.repeat(500)}${'b'.repeat(2000)}` }],
      [{ type: 'error', code: 'aborted', message: 'aborted' }]
    );
    const h = makeHarness({
      scripts: [stuck.script, scripted({ type: 'message', text: '完成' }, { type: 'done', exitCode: 0, text: '完成', sessionId: null })],
    });
    const task = assign(h, '原始任务');
    await flush();
    await h.service.steerTask(task.id, '继续', 'xunji');
    stuck.release();
    await flush();

    expect(h.calls[1].prompt).toContain('b'.repeat(2000));
    expect(h.calls[1].prompt).not.toContain('a'.repeat(500));
  });

  // ==========================================================================
  // 投递层排队语义（steer-race-queue R4，事故 task_1797355588435_1）：
  //   busy 拒绝 ⇒ 有界退避后同一作用域重投同一条指令，不判死；
  //   窗口耗尽 ⇒ 指令退回受理表、任务保持 running；等待中被 stop 叫醒 ⇒ 照旧收尾。
  // ==========================================================================

  test('busy 拒绝 ⇒ 命中排队重投：同 session 再投一次后完成，全程不 failed', async () => {
    jest.useFakeTimers({ now: 1234, doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
    try {
      const stuck = gated(
        [{ type: 'session', sessionId: 'sess-a' }, { type: 'message', text: '第一轮做到一半' }],
        [{ type: 'error', code: 'aborted', message: 'aborted' }]
      );
      const h = makeHarness({
        withSessions: true,
        scripts: [
          stuck.script,
          // 续轮首投被 CLI 以 busy 指纹拒（事故现场：mcode exec resume 撞上活跃 Turn）。
          scripted({ type: 'error', code: 'nonzero_exit', message: 'Session already has an active Turn. Use queue send to deliver the message after it.' }),
          // 重投成功（等待窗口内活跃 Turn 结算完毕）。
          scripted(
            { type: 'message', text: '按追加指令做完了' },
            { type: 'done', exitCode: 0, text: '按追加指令做完了', sessionId: 'sess-a' }
          ),
        ],
      });
      const task = assign(h, '原始任务');
      await flush();
      const outcome = await h.service.steerTask(task.id, '改成往东', 'xunji');
      expect(outcome).toMatchObject({ ok: true, mode: 'resume' });
      stuck.release();
      await flush(100);
      // 首次退避 1s 用假定时器推进 ⇒ 重投（活跃 Turn 已结算）⇒ 正常完成。
      jest.advanceTimersByTime(1_000);
      await flush(100);

      // ① 恰好一次重投（calls[1]=首投被拒，calls[2]=重投成功）；同一 session 语义不漂移。
      expect(h.calls).toHaveLength(3);
      expect(h.calls[2].options?.sessionId).toBe('sess-a');
      expect(h.calls[2].prompt).toBe(h.calls[1].prompt);
      // ② 全程不 failed：任务走到 completed，落库链没有 failed 记录。
      expect(h.store.getState().tasks![0]).toMatchObject({ status: 'completed', output: '按追加指令做完了' });
      expect(h.persisted.map((r) => r.status)).not.toContain('failed');
      // ③ 排队留证埋点恰好一条：进入等待队列（recorder.step 落的 step 事件）。
      const queued = h
        .sessionEvents()
        .filter((event) => event.type === 'step' && event.payload.label === '追加指令进入等待队列');
      expect(queued).toHaveLength(1);
    } finally {
      jest.useRealTimers();
      await flush(50);
    }
  });

  test('busy 重投窗口耗尽 ⇒ 指令退回受理表，任务保持 running、不进 failed 收尾', async () => {
    jest.useFakeTimers({ now: 1234, doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
    try {
      const stuck = gated(
        [{ type: 'session', sessionId: 'sess-a' }, { type: 'message', text: '第一轮做到一半' }],
        [{ type: 'error', code: 'aborted', message: 'aborted' }]
      );
      const h = makeHarness({
        scripts: [
          stuck.script,
          // 工厂脚本用尽后复用最后一个 ⇒ 每次重投都再被 busy 拒 ⇒ 12 次窗口全部耗尽。
          scripted({ type: 'error', code: 'nonzero_exit', message: 'Session already has an active Turn. Use queue send to deliver the message after it.' }),
        ],
      });
      const task = assign(h, '原始任务');
      await flush();
      await h.service.steerTask(task.id, '改成往东', 'xunji');
      stuck.release();
      // 12 次退避（1s→8s 封顶）小步推进：每步 2s + 微任务轮转 ⇒ 每个重试定时器
      //   注册后才被下一步推到（一次推 77s 会跳过尚未注册的后续定时器）。
      //   总推进 80s ≥ 77s 窗口；600s 硬超时兜底远未触达。
      for (let step = 0; step < 42; step += 1) {
        jest.advanceTimersByTime(2_000);
        await flush(50);
      }

      // ① 不判死：任务保持 running，落库链无 failed。
      expect(h.store.getState().tasks![0]).toMatchObject({ status: 'running' });
      expect(h.persisted.map((r) => r.status)).not.toContain('failed');
      // ② spawn 数有界（防无界时钟）：首投 + 12 次重投 = 13 次。
      expect(h.calls).toHaveLength(13);
      // ③ 受理表回填（行为面）：再追加被「already-steering」拒 —— 退回的指令占着受理表。
      expect(await h.service.steerTask(task.id, '再追加', 'xunji')).toMatchObject({ ok: false, code: 'already-steering' });
    } finally {
      jest.useRealTimers();
      await flush(50);
    }
  });

  test('busy 等待中被停止叫醒 ⇒ 放弃排队、按既有 aborted 链收尾（不重投）', async () => {
    jest.useFakeTimers({ now: 1234, doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
    try {
      const stuck = gated(
        [{ type: 'session', sessionId: 'sess-a' }, { type: 'message', text: '第一轮做到一半' }],
        [{ type: 'error', code: 'aborted', message: 'aborted' }]
      );
      const h = makeHarness({
        scripts: [
          stuck.script,
          scripted({ type: 'error', code: 'nonzero_exit', message: 'Session already has an active Turn. Use queue send to deliver the message after it.' }),
          // 排队被叫醒后不该再有任何 spawn —— 这个脚本若被消耗，断言 ① 就会爆。
          scripted({ type: 'done', exitCode: 0, text: '不该跑到这里', sessionId: 'sess-a' }),
        ],
      });
      const task = assign(h, '原始任务');
      await flush();
      await h.service.steerTask(task.id, '改成往东', 'xunji');
      stuck.release();
      await flush(100);
      // 假定时器推进 0.5s < 1s 首次退避 ⇒ 进程停在 abortableSleep 里，此刻受理停止。
      jest.advanceTimersByTime(500);
      await flush(100);
      expect(await h.service.stopTask(task.id, '人叫停')).toMatchObject({ ok: true, previousStatus: 'running' });
      await flush(200);
      jest.advanceTimersByTime(600);
      await flush(200);

      // ① 重投从未发生：calls 恒为 2（首轮 + 被拒首投），「不该跑到这里」未消耗。
      expect(h.calls).toHaveLength(2);
      // ② 既有 aborted 链收尾：失败文案带停止原因（既有口径逐字），落库形状不变。
      expect(h.store.getState().tasks![0]).toMatchObject({ status: 'failed' });
      expect(h.store.getState().tasks![0]!.output).toContain('人叫停');
      // 落库链有 steer 受理时的 running 快照（既有行为），只钉没有漏 failed、恰好一条 failed。
      expect(h.persisted.map((r) => r.status)).not.toContain('completed');
      expect(h.persisted.filter((r) => r.status === 'failed')).toHaveLength(1);
    } finally {
      jest.useRealTimers();
      await flush(50);
    }
  });

  // ==========================================================================
  // 投递结局读口（task_1797364262794_1）：受理登记 → 续轮投递现场三档落账 → 读口消费。
  //   delivered = CLI 真接了（message / session 证据）；queued = busy 被拒进等待队列；
  //   bounced = 重投窗口耗尽退回受理表；null = 无结局可报（不造默认值）。
  // ==========================================================================

  test('投递结局 delivered：续轮 CLI 真接了（吐文本）⇒ 读口回 delivered、消费一次即 null', async () => {
    jest.useFakeTimers({ now: 1234, doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
    try {
      const stuck = gated(
        [{ type: 'session', sessionId: 'sess-a' }, { type: 'message', text: '第一轮做到一半' }],
        [{ type: 'error', code: 'aborted', message: 'aborted' }]
      );
      const h = makeHarness({
        withSessions: true,
        scripts: [
          stuck.script,
          // 续轮首投被 busy 拒（进等待队列）→ 退避后重投成功（CLI 真接了）。
          scripted({ type: 'error', code: 'nonzero_exit', message: 'Session already has an active Turn. Use queue send to deliver the message after it.' }),
          scripted(
            { type: 'message', text: '按追加指令做完了' },
            { type: 'done', exitCode: 0, text: '按追加指令做完了', sessionId: 'sess-a' }
          ),
        ],
      });
      const task = assign(h, '原始任务');
      await flush();
      await h.service.steerTask(task.id, '改成往东', 'xunji');
      stuck.release();
      await flush(100);
      jest.advanceTimersByTime(1_000);
      await flush(100);

      // ① 读口回 delivered（读即消费：再读 = null，同一结局只报一次）。
      await expect(h.service.steerDeliveryOutcome(task.id)).resolves.toBe('delivered');
      await expect(h.service.steerDeliveryOutcome(task.id)).resolves.toBeNull();
      // ② 与投递现场一致：calls[2] = 退避后的重投，任务最终 completed。
      expect(h.calls).toHaveLength(3);
      expect(h.store.getState().tasks![0]).toMatchObject({ status: 'completed' });
    } finally {
      jest.useRealTimers();
      await flush(50);
    }
  });

  test('投递结局 queued：首投被 busy 拒进等待队列 ⇒ 读口回 queued、与排队 step 留痕一致', async () => {
    jest.useFakeTimers({ now: 1234, doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
    try {
      const stuck = gated(
        [{ type: 'session', sessionId: 'sess-a' }, { type: 'message', text: '第一轮做到一半' }],
        [{ type: 'error', code: 'aborted', message: 'aborted' }]
      );
      const h = makeHarness({
        withSessions: true,
        scripts: [
          stuck.script,
          scripted({ type: 'error', code: 'nonzero_exit', message: 'Session already has an active Turn. Use queue send to deliver the message after it.' }),
        ],
      });
      const task = assign(h, '原始任务');
      await flush();
      await h.service.steerTask(task.id, '改成往东', 'xunji');
      stuck.release();
      await flush(100);

      // ① busy 拒绝当场落账：读口回 queued，且排队 step 留痕恰好一条（两处同一现场）；
      //    读即消费 ⇒ 再读 = null。
      await expect(h.service.steerDeliveryOutcome(task.id)).resolves.toBe('queued');
      const queuedSteps = h
        .sessionEvents()
        .filter((event) => event.type === 'step')
        .map((event) => event.payload)
        .filter((payload) => payload.label === '追加指令进入等待队列');
      expect(queuedSteps).toHaveLength(1);
      // ② 读走即清账：再读 = null。
      await expect(h.service.steerDeliveryOutcome(task.id)).resolves.toBeNull();
    } finally {
      jest.useRealTimers();
      await flush(50);
    }
  });

  test('投递结局 bounced：重投窗口耗尽退回受理表 ⇒ 读口回 bounced、与退回 step 留痕一致', async () => {
    jest.useFakeTimers({ now: 1234, doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
    try {
      const stuck = gated(
        [{ type: 'session', sessionId: 'sess-a' }, { type: 'message', text: '第一轮做到一半' }],
        [{ type: 'error', code: 'aborted', message: 'aborted' }]
      );
      const h = makeHarness({
        withSessions: true,
        scripts: [
          stuck.script,
          scripted({ type: 'error', code: 'nonzero_exit', message: 'Session already has an active Turn. Use queue send to deliver the message after it.' }),
        ],
      });
      const task = assign(h, '原始任务');
      await flush();
      await h.service.steerTask(task.id, '改成往东', 'xunji');
      stuck.release();
      // 12 次退避小步推进（与 R4 同手法：2s × 42 ≥ 77s 窗口，不跳未注册定时器）。
      for (let step = 0; step < 42; step += 1) {
        jest.advanceTimersByTime(2_000);
        await flush(50);
      }

      // ① 读口回 bounced，退回 step 留痕恰好一条（两处同一现场）；任务保持 running；
      //    读即消费 ⇒ 再读 = null。
      await expect(h.service.steerDeliveryOutcome(task.id)).resolves.toBe('bounced');
      const giveUpSteps = h
        .sessionEvents()
        .filter((event) => event.type === 'step')
        .map((event) => event.payload)
        .filter((payload) => payload.label === '追加指令重投窗口耗尽');
      expect(giveUpSteps).toHaveLength(1);
      expect(h.store.getState().tasks![0]).toMatchObject({ status: 'running' });
      // ② 读走即清账；受理表里退回的指令占位（already-steering，R4 既有行为钉）。
      await expect(h.service.steerDeliveryOutcome(task.id)).resolves.toBeNull();
      expect(await h.service.steerTask(task.id, '再追加', 'xunji')).toMatchObject({ ok: false, code: 'already-steering' });
    } finally {
      jest.useRealTimers();
      await flush(50);
    }
  });

  test('投递结局 null：没受理过 / 受理了但没走到投递裁决 / 续轮无三档证据点 ⇒ 都如实 null', async () => {
    const first = gated([], [{ type: 'error', code: 'aborted', message: 'aborted' }]);
    const h = makeHarness({
      scripts: [
        first.script,
        // 续轮直接 done（无 message / session / busy）⇒ 没有三档证据点 ⇒ 无结局可报。
        scripted({ type: 'done', exitCode: 0, text: '直接完成', sessionId: null }),
      ],
    });
    const task = assign(h, '原始任务');
    await flush();
    // ① 没受理过追加指令 ⇒ 无登记，null。
    await expect(h.service.steerDeliveryOutcome(task.id)).resolves.toBeNull();
    // ② 受理了但投递还没走到裁决（登记已挂、结局未定）⇒ null，且不消费登记。
    expect(await h.service.steerTask(task.id, '改成往东', 'xunji')).toMatchObject({ ok: true });
    // ② 受理了但投递还没走到裁决（结局未定）⇒ 非阻塞快照如实 null、不挂起。
    await expect(h.service.steerDeliveryOutcome(task.id)).resolves.toBeNull();
    first.release();
    await flush();
    // ③ 续轮直接完成（无三档证据点）⇒ 仍无结局可报；任务 completed、落库链无 failed。
    await expect(h.service.steerDeliveryOutcome(task.id)).resolves.toBeNull();
    expect(h.store.getState().tasks![0]).toMatchObject({ status: 'completed' });
    expect(h.persisted.map((r) => r.status)).not.toContain('failed');
  });
});

// ============================================================================
// 拉取式任务（SAC A1）：泵跳过 / 原子认领 / 软预留 / 租约
//   设计：docs/STRATIX_WORKBENCH_DESIGN.md 同源的 SAC DESIGN §9（认领 / 唤醒票 / 互斥 / 租约）。
//   夹具与上面的派单式夹具共用（makeHarness），只多三样：可拨时钟、待领池占位角色、确定性的票 secret。
// ============================================================================

/** 可拨时钟：任务域与服务的拉取式簿记共用（租约到期、票的有效期、软预留都读它）。起点取真实量级。 */
function pullClock(start = 1_700_000_000_000): { now: () => number; at: () => number; tick: (ms: number) => void } {
  let at = start;
  return {
    now: () => at,
    at: () => at,
    tick: (ms) => {
      at += ms;
    },
  };
}

/**
 * 待领池占位角色：id 就是占位值 —— 角色在档、agent 已检出，**守门拦不住它**。
 * 夹具里故意放这个角色：泵要是想跑 pull 任务，这里不会因「角色不存在」而侥幸失败（钉的是泵跳过本身）。
 */
const poolCharacter: CharacterView = {
  ...character,
  id: PULL_TASK_UNASSIGNED_CHARACTER_ID,
  name: '待领池',
};

interface PullHarness extends Harness {
  readonly time: ReturnType<typeof pullClock>;
  /** 服务的 stop（makeHarness 已把它登记进 harnessStops；这里再留一份给「stop 清定时器」的断言用）。 */
  readonly stopService: () => void;
  /** 服务订阅之后挂上的 task.* 事件流水（按发生次序）。 */
  readonly taskEvents: string[];
}

function makePullHarness(options: HarnessOptions = {}): PullHarness {
  const time = pullClock();
  let secretSeq = 0;
  const h = makeHarness({
    characters: [poolCharacter, character, otherCharacter],
    scripts: [scripted()],
    now: time.now,
    wakeTicketSecret: () => `secret-${++secretSeq}`,
    ...options,
  });
  const stopService = harnessStops[harnessStops.length - 1];
  const taskEvents: string[] = [];
  harnessStops.push(
    onWorldEvent((event) => {
      if (event.type.startsWith('task.')) taskEvents.push(event.type);
    })
  );
  return { ...h, time, stopService, taskEvents };
}

type PullAssignInput = Parameters<Harness['manager']['assignTask']>[0];
let pullSeq = 0;

/** 入队一条拉取式任务（夹具前置：入队必须成功）。 */
function enqueuePull(h: PullHarness, patch: Partial<PullAssignInput> = {}): CharacterTask {
  const task = h.manager.assignTask({
    characterId: PULL_TASK_UNASSIGNED_CHARACTER_ID,
    prompt: `# 拉取式任务 ${++pullSeq}\n\n正文`,
    source: 'pull',
    labels: { kind: 'code' },
    ...patch,
  });
  if (!task) throw new Error('夹具前置不成立：入队被拒');
  return task;
}

/** 一份写范围合同（验证命令固定一条）。 */
function scope(allowedPaths: readonly string[]): TaskDeliveryContract {
  return { allowedPaths, forbiddenPaths: [], verificationCommands: ['npm test'] };
}

function successOf(outcome: PullClaimOutcome): PullClaimSuccess {
  if (!outcome.ok) throw new Error(`夹具前置不成立：认领失败 ${outcome.code} —— ${outcome.message}`);
  return outcome;
}

beforeEach(() => {
  pullSeq = 0;
});

describe('拉取式任务：泵不碰它（SAC A1）', () => {
  test('入队发 task.enqueued（不是 task.queued）：落进待领池，占位角色守门能过也绝不 spawn、不进 FIFO', async () => {
    const h = makePullHarness();

    const task = enqueuePull(h);
    await flush();

    expect(task).toMatchObject({ status: 'queued', source: 'pull', characterId: PULL_TASK_UNASSIGNED_CHARACTER_ID });
    expect(h.taskEvents).toEqual(['task.enqueued']);
    expect(h.calls).toHaveLength(0);
    expect(h.service.queueLength(PULL_TASK_UNASSIGNED_CHARACTER_ID)).toBe(0);
    expect(h.service.isBusy(PULL_TASK_UNASSIGNED_CHARACTER_ID)).toBe(false);
    // 入队快照照常落库（审计可见）
    expect(h.persisted.map((record) => [record.id, record.status, record.source])).toEqual([[task.id, 'queued', 'pull']]);
  });

  test('防御：pull 任务即便走 task.queued 事件进来，也只落快照、不进角色 FIFO', async () => {
    const h = makePullHarness();
    const task = enqueuePull(h);

    emitWorldEvent({ type: 'task.queued', task });
    await flush();

    expect(h.calls).toHaveLength(0);
    expect(h.service.queueLength(PULL_TASK_UNASSIGNED_CHARACTER_ID)).toBe(0);
    expect(h.persisted.map((record) => record.status)).toEqual(['queued', 'queued']);
  });

  test('requeueOnBoot 不把 pull 任务交给旧泵：只交还派单式的；pull 任务原样留在待领池', async () => {
    const h = makePullHarness();
    const pull = enqueuePull(h);
    const pushed = h.manager.assignTask({ characterId: 'ch-2', prompt: '派单式' });
    await flush();
    h.calls.length = 0;
    // 模拟开机时的库内状态：派单式那条也是 queued
    h.store.setState((state) => ({
      ...state,
      tasks: state.tasks!.map((task) => (task.id === pushed?.id ? { ...task, status: 'queued' } : task)),
    }));

    expect(h.service.requeueOnBoot()).toEqual({ requeuedTaskIds: [pushed?.id] });
    await flush();

    expect(h.calls).toHaveLength(1); // 只有派单式那条被泵走
    expect(h.store.getState().tasks!.find((task) => task.id === pull.id)?.status).toBe('queued');
  });
});

describe('拉取式认领：claim:false 只看候选', () => {
  test('按（priority P0→P3，没给按 P2；createdAt）排；limit 截断；不认领', async () => {
    const h = makePullHarness();
    enqueuePull(h, { priority: 'P3' });
    const mid = enqueuePull(h);
    h.time.tick(1000);
    const urgent = enqueuePull(h, { priority: 'P0' });
    const another = enqueuePull(h);

    const peek = successOf(await h.service.claimPullTask({ workerId: 'worker-a', claim: false, limit: 2 }));

    expect(peek.receipt).toBeNull();
    expect(peek.candidates).toEqual([
      { task_id: urgent.id, title: '拉取式任务 3', kind: 'code', priority: 'P0', waitingMs: 0 },
      { task_id: mid.id, title: '拉取式任务 2', kind: 'code', priority: 'P2', waitingMs: 1000 },
    ]);
    expect(peek.excluded).toEqual([]);
    // 截断之前的候选总数照实给（MCP 候选清单的 total / truncated 由它来）：4 条都可领，只回了 2 条。
    expect(peek.candidateTotal).toBe(4);
    expect(h.store.getState().tasks!.map((task) => task.status)).toEqual(['queued', 'queued', 'queued', 'queued']);
    expect(another.status).toBe('queued');
    expect(h.taskEvents.filter((type) => type === 'task.claimed')).toHaveLength(0);
  });

  test('带票：票面的任务排最前（次序照票面），其余按排名接在后面', async () => {
    const h = makePullHarness();
    const first = enqueuePull(h, { priority: 'P0' });
    const second = enqueuePull(h);
    const ticket = h.service.issueWakeTicket({ workerId: 'worker-a', taskHints: [second.id] });

    const peek = successOf(await h.service.claimPullTask({ wakeTicket: ticket.secret, claim: false, limit: 3 }));

    expect(peek.candidates.map((candidate) => candidate.task_id)).toEqual([second.id, first.id]);
  });
});

describe('拉取式认领：claim:true 一步完成', () => {
  test('不带票：queued → running，写认领记录；发一条 task.claimed；回执带 SPEC / epoch / 租约；认领不 spawn', async () => {
    const h = makePullHarness();
    const task = enqueuePull(h, { priority: 'P1', spec: { text: '合同正文', version: 2 } });

    const outcome = await h.service.claimPullTask({ workerId: 'worker-a' });

    expect(outcome).toEqual({
      ok: true,
      receipt: {
        task_id: task.id,
        identity: 'driver-fallback',
        worker_id: 'worker-a',
        workspace: null,
        spec: { text: '合同正文', version: 2 },
        delivery: null,
        verification_commands: [],
        scope_token: null,
        claim_epoch: 1,
        lease_until: h.time.at() + DEFAULT_CLAIM_LEASE_MS,
      },
      candidates: [],
      excluded: [],
    });
    expect(h.store.getState().tasks![0]).toMatchObject({
      id: task.id,
      status: 'running',
      pipeline: { stage: 'implementing', attempts: 1 },
      claim: { workerId: 'worker-a', epoch: 1, claimedAt: h.time.at(), leaseUntil: h.time.at() + DEFAULT_CLAIM_LEASE_MS },
    });
    expect(h.store.getState().tasks![0]?.claim?.wakeTicketId).toBeUndefined();
    expect(h.taskEvents).toEqual(['task.enqueued', 'task.claimed']);
    expect(h.calls).toHaveLength(0);
    // 认领快照落库（没有严格口 ⇒ 尽力落一次）
    expect(h.persisted.map((record) => [record.status, record.claim?.epoch])).toEqual([['queued', undefined], ['running', 1]]);
  });

  test('同一事件循环里 Promise.all 发 50 次 claim:true 认领同一任务 ⇒ 恰好 1 次成功，其余 no_claimable_task', async () => {
    const h = makePullHarness();
    const task = enqueuePull(h);

    const outcomes = await Promise.all(
      Array.from({ length: 50 }, (_, index) => h.service.claimPullTask({ workerId: `worker-${index}` }))
    );

    const winners = outcomes.filter((outcome): outcome is PullClaimOutcome & { ok: true } => outcome.ok);
    expect(winners).toHaveLength(1);
    const loserCount = outcomes.length - winners.length;
    expect(outcomes.filter((outcome) => !outcome.ok)).toEqual(
      Array.from({ length: loserCount }, () =>
        expect.objectContaining({ ok: false, code: 'no_claimable_task', reason: 'no_candidates', next_candidate: null })
      )
    );
    expect(loserCount).toBe(49);
    expect(h.taskEvents).toEqual(['task.enqueued', 'task.claimed']);
    expect(h.store.getState().tasks).toHaveLength(1);
    const winner = successOf(winners[0]).receipt;
    expect(h.store.getState().tasks![0]).toMatchObject({
      id: task.id,
      status: 'running',
      claim: { workerId: winner?.worker_id, epoch: 1 },
    });
  });

  test('同一张票并发认领 50 次 ⇒ 同一份结果、task.claimed 只发一条；之后拿这张票再来仍回同一结果', async () => {
    const h = makePullHarness();
    const task = enqueuePull(h);
    const ticket = h.service.issueWakeTicket({ workerId: 'worker-a', taskHints: [task.id] });

    const outcomes = await Promise.all(
      Array.from({ length: 50 }, () => h.service.claimPullTask({ wakeTicket: ticket.secret }))
    );

    expect(new Set(outcomes).size).toBe(1);
    expect(outcomes[0]).toMatchObject({
      ok: true,
      receipt: { task_id: task.id, identity: 'wake_ticket', worker_id: 'worker-a', claim_epoch: 1 },
      candidates: [],
      excluded: [],
    });
    expect(h.taskEvents).toEqual(['task.enqueued', 'task.claimed']);
    expect(h.store.getState().tasks![0].claim).toMatchObject({ workerId: 'worker-a', wakeTicketId: ticket.id, epoch: 1 });
    expect(await h.service.claimPullTask({ wakeTicket: ticket.secret })).toBe(outcomes[0]);
  });

  test('同一 worker 已有在办的拉取式任务 ⇒ 直接回那条（带不带票都一样）；别的任务不动、票不消费', async () => {
    const h = makePullHarness();
    const held = enqueuePull(h);
    const other = enqueuePull(h);
    const first = await h.service.claimPullTask({ workerId: 'worker-a' });
    const ticket = h.service.issueWakeTicket({ workerId: 'worker-a', taskHints: [other.id] });

    expect(await h.service.claimPullTask({ workerId: 'worker-a' })).toBe(first);
    expect(await h.service.claimPullTask({ wakeTicket: ticket.secret })).toBe(first);
    expect(h.store.getState().tasks!.find((task) => task.id === other.id)?.status).toBe('queued');
    expect(h.taskEvents.filter((type) => type === 'task.claimed')).toHaveLength(1);

    // 在办那条收尾后，这张票还能领票面上的任务 ⇒ 刚才没被消费
    h.manager.failTask(held.id, 'worker 自己收尾');
    expect(await h.service.claimPullTask({ wakeTicket: ticket.secret })).toMatchObject({
      ok: true,
      receipt: { task_id: other.id, identity: 'wake_ticket' },
    });
  });

  test('票面首选 → 备选：首选领不了就领备选（同一张票）', async () => {
    const h = makePullHarness();
    // 首选挂一个依赖未满足的编组任务
    h.setState({
      missions: [
        { id: 'mission-gate', title: '前置', phase: 'running', unitIds: [], createdAt: 1 },
        {
          id: 'mission-missing-dep',
          title: '等前置',
          phase: 'running',
          unitIds: [],
          createdAt: 2,
          dependsOn: ['mission-gate'],
        },
      ],
    });
    const first = enqueuePull(h, { missionId: 'mission-missing-dep' });
    const backup = enqueuePull(h);
    const ticket = h.service.issueWakeTicket({ workerId: 'worker-a', taskHints: [first.id, backup.id] });

    expect(await h.service.claimPullTask({ wakeTicket: ticket.secret })).toMatchObject({
      ok: true,
      receipt: { task_id: backup.id, identity: 'wake_ticket', worker_id: 'worker-a' },
    });
    expect(h.store.getState().tasks!.find((task) => task.id === first.id)?.status).toBe('queued');
  });

  test('票无效：不存在 / 已过期 / 与自报的 worker_id 不是同一个 worker ⇒ wake_ticket_invalid；既没票也没 worker_id ⇒ invalid_request', async () => {
    const h = makePullHarness();
    enqueuePull(h);
    const ticket = h.service.issueWakeTicket({ workerId: 'worker-a', taskHints: [], ttlMs: 5_000 });

    expect(await h.service.claimPullTask({ wakeTicket: 'nonsense' })).toEqual({
      ok: false,
      code: 'wake_ticket_invalid',
      message: '唤醒票无效：不存在、已过期，或与 worker_id 不是同一个 worker',
    });
    expect(await h.service.claimPullTask({ wakeTicket: ticket.secret, workerId: 'worker-b' })).toMatchObject({
      ok: false,
      code: 'wake_ticket_invalid',
    });
    h.time.tick(5_000);
    expect(await h.service.claimPullTask({ wakeTicket: ticket.secret })).toMatchObject({
      ok: false,
      code: 'wake_ticket_invalid',
    });
    expect(await h.service.claimPullTask({})).toMatchObject({ ok: false, code: 'invalid_request' });
    expect(h.taskEvents).toEqual(['task.enqueued']); // 任务没被动
  });

  test('唤醒票：{ id, secret, expiresAt }，缺省 10 分钟，可覆写', () => {
    const h = makePullHarness();

    const ticket = h.service.issueWakeTicket({ workerId: 'worker-a', taskHints: ['a', ' b'] });
    const short = h.service.issueWakeTicket({ workerId: 'worker-b', taskHints: [], ttlMs: 1_000 });

    expect(ticket).toEqual({ id: `wt_${h.time.at()}_1`, secret: 'secret-1', expiresAt: h.time.at() + DEFAULT_WAKE_TICKET_TTL_MS });
    expect(short.expiresAt).toBe(h.time.at() + 1_000);
  });
});

describe('拉取式认领：回执唯一绑定（SAC FIX5 · R4-01）', () => {
  test('等副驾（needs_copilot）在办不再占位：泵叫醒的票要能领到新任务 —— 旧任务的回执顶不掉它', async () => {
    const h = makePullHarness();
    const held = enqueuePull(h);
    const first = await h.service.claimPullTask({ workerId: 'worker-a' });
    if (!first.ok || first.receipt === null) throw new Error('夹具前置不成立：第一次认领失败');
    // worker 卡在阻塞提问：任务停在 needs_copilot（仍 running、认领还在）—— 泵为它腾了槽位（R3-10 同款口径）
    h.service.askPullTaskQuestion({ claimEpoch: 1, taskId: held.id, workerId: 'worker-a', question: '？', blocking: true });
    expect(h.service.endPullTaskRound({ taskId: held.id, outputTail: '问了一个问题', claimEpoch: 1 })).toMatchObject({
      ok: true,
      action: 'kept',
      reason: 'question_pending',
    });
    // 泵按新任务签票叫醒同一个 worker：票绑定新任务（bindTaskId）
    const next = enqueuePull(h);
    const ticket = h.service.issueWakeTicket({ workerId: 'worker-a', taskHints: [next.id], bindTaskId: next.id });

    const claim = await h.service.claimPullTask({ wakeTicket: ticket.secret });

    expect(claim).toMatchObject({ ok: true, receipt: { task_id: next.id, identity: 'wake_ticket' } });
    // 旧任务原样：仍在 needs_copilot 等回答，认领没被动过
    expect(h.store.getState().tasks!.find((task) => task.id === held.id)).toMatchObject({
      status: 'running',
      pipeline: { stage: 'needs_copilot' },
    });
    expect(h.taskEvents.filter((type) => type === 'task.claimed')).toHaveLength(2);
  });

  test('绑定票与在办错配 ⇒ wake_receipt_mismatch：回执作废、票不消费 —— 旧租约过期后同一张票还能领到绑定任务', async () => {
    const h = makePullHarness();
    const held = enqueuePull(h);
    await h.service.claimPullTask({ workerId: 'worker-a' });
    const next = enqueuePull(h);
    // 泵不该在 worker 有在办时叫人（这条是防御位）：真发生了，票面绑定的是新任务
    const ticket = h.service.issueWakeTicket({
      workerId: 'worker-a',
      taskHints: [next.id],
      bindTaskId: next.id,
      ttlMs: 20 * 60_000,
    });

    expect(await h.service.claimPullTask({ wakeTicket: ticket.secret })).toMatchObject({
      ok: false,
      code: 'wake_receipt_mismatch',
    });
    // 什么都没动：旧任务还在办（租约内）、新任务还在排队、没有第二次 task.claimed
    expect(h.store.getState().tasks!.find((task) => task.id === held.id)).toMatchObject({ status: 'running' });
    expect(h.store.getState().tasks!.find((task) => task.id === next.id)?.status).toBe('queued');
    expect(h.taskEvents.filter((type) => type === 'task.claimed')).toHaveLength(1);
    // worker 不受罚 —— 票没被消费：旧任务租约过期（15 分钟）不再占位后，同一张票还能领到绑定任务
    h.time.tick(16 * 60_000);
    expect(await h.service.claimPullTask({ wakeTicket: ticket.secret })).toMatchObject({
      ok: true,
      receipt: { task_id: next.id, identity: 'wake_ticket' },
    });
  });
});

describe('拉取式认领：同步落库失败 ⇒ 回执失败、任务仍是 queued', () => {
  test('严格口抛错 ⇒ persist_failed：没有认领记录、不发 task.claimed；票不消费，修好后同一张票能领', async () => {
    let broken = true;
    const strict: TaskPersistRecord[] = [];
    const h = makePullHarness({
      persistTaskStrict: (record) => {
        strict.push(record);
        if (broken) throw new Error('database is locked');
      },
    });
    const task = enqueuePull(h);
    const ticket = h.service.issueWakeTicket({ workerId: 'worker-a', taskHints: [task.id] });

    const failed = await h.service.claimPullTask({ wakeTicket: ticket.secret });

    expect(failed).toEqual({
      ok: false,
      code: 'persist_failed',
      message: '认领落库失败，任务仍在队列里：database is locked',
    });
    expect(h.store.getState().tasks![0]).toMatchObject({ id: task.id, status: 'queued' });
    expect(h.store.getState().tasks![0]?.claim).toBeUndefined();
    expect(h.taskEvents).toEqual(['task.enqueued']);
    // 严格口被叫了一次，看到的是认领后的快照；尽力口没被叫
    expect(strict.map((record) => [record.status, record.claim?.epoch])).toEqual([['running', 1]]);
    expect(h.persisted.map((record) => record.status)).toEqual(['queued']);

    broken = false;
    expect(await h.service.claimPullTask({ wakeTicket: ticket.secret })).toMatchObject({
      ok: true,
      receipt: { task_id: task.id, identity: 'wake_ticket', claim_epoch: 1 }, // 没落上的那次不计数
    });
    expect(strict).toHaveLength(2);
    expect(h.taskEvents).toEqual(['task.enqueued', 'task.claimed']);
  });
});

describe('拉取式认领：候选过滤（依赖 / 写范围互斥 / 软预留）', () => {
  test('依赖未满足：挂的编组任务有未完成的前置 ⇒ 不进候选（dependency_unmet）；前置完成后可领', async () => {
    const h = makePullHarness();
    const locked = enqueuePull(h, { missionId: 'mission-locked' });
    h.setState({
      missions: [
        { id: 'mission-gate', title: '前置', phase: 'running', unitIds: [], createdAt: 1 },
        { id: 'mission-locked', title: '等前置', phase: 'running', unitIds: [], createdAt: 2, dependsOn: ['mission-gate'] },
      ],
    });

    expect(await h.service.claimPullTask({ workerId: 'worker-a', claim: false })).toEqual({
      ok: true,
      receipt: null,
      candidates: [],
      candidateTotal: 0,
      excluded: [{ taskId: locked.id, reason: 'dependency_unmet' }],
    });
    expect(await h.service.claimPullTask({ workerId: 'worker-a' })).toMatchObject({
      ok: false,
      code: 'no_claimable_task',
      reason: 'all_excluded',
      excluded: [{ taskId: locked.id, reason: 'dependency_unmet' }],
      next_candidate: null,
    });
    // 票面的任务正是它 ⇒ task_not_claimable（没被人拿走），没有别的候选
    const ticket = h.service.issueWakeTicket({ workerId: 'worker-a', taskHints: [locked.id] });
    expect(await h.service.claimPullTask({ wakeTicket: ticket.secret })).toEqual({
      ok: false,
      code: 'task_not_claimable',
      message: '票面上的任务都领不了（依赖未满足 / 写范围与在办任务互斥 / 已不在排队）',
      tasks: [{ task_id: locked.id, reason: 'dependency_unmet' }],
      next_candidate: null,
    });

    h.setState({
      missions: [
        { id: 'mission-gate', title: '前置', phase: 'done', unitIds: [], createdAt: 1 },
        { id: 'mission-locked', title: '等前置', phase: 'running', unitIds: [], createdAt: 2, dependsOn: ['mission-gate'] },
      ],
    });
    expect(await h.service.claimPullTask({ wakeTicket: ticket.secret })).toMatchObject({
      ok: true,
      receipt: { task_id: locked.id, identity: 'wake_ticket' },
    });
  });

  test('写范围前缀重叠：与任何在办任务的 allowedPaths 重叠 ⇒ 不进候选（scope_conflict）；不重叠的照常可领', async () => {
    const h = makePullHarness({
      workspaceLifecycle: makeFakeWorkspaceLifecycle(),
      cwdProvider: () => '/repo',
    });
    const first = enqueuePull(h, { workspace: { baseRef: 'origin/master', delivery: scope(['src/app/services']) } });
    const overlap = enqueuePull(h, {
      workspace: { baseRef: 'origin/master', delivery: scope(['src/app/services/task-service.ts']) },
    });
    const disjoint = enqueuePull(h, { workspace: { baseRef: 'origin/master', delivery: scope(['docs/']) } });

    expect(await h.service.claimPullTask({ workerId: 'worker-b', claim: false, limit: 3 })).toMatchObject({
      ok: true,
      candidates: [{ task_id: first.id }, { task_id: overlap.id }, { task_id: disjoint.id }],
      excluded: [],
    });
    await h.service.claimPullTask({ workerId: 'worker-a' });

    expect(await h.service.claimPullTask({ workerId: 'worker-b', claim: false })).toEqual({
      ok: true,
      receipt: null,
      candidates: [expect.objectContaining({ task_id: disjoint.id })],
      candidateTotal: 1,
      excluded: [{ taskId: overlap.id, reason: 'scope_conflict' }],
    });
    // 互斥的那条硬拦：直接认领也是 no_claimable_task（全被互斥）
    const ticket = h.service.issueWakeTicket({ workerId: 'worker-b', taskHints: [overlap.id] });
    expect(await h.service.claimPullTask({ wakeTicket: ticket.secret })).toMatchObject({
      ok: false,
      code: 'task_not_claimable',
      tasks: [{ task_id: overlap.id, reason: 'scope_conflict' }],
      next_candidate: expect.objectContaining({ task_id: disjoint.id }),
    });
  });

  test('软预留：票面首选 90 秒内别的 worker 领不了（held_for_other），持票人不受限；到点失效', async () => {
    const h = makePullHarness();
    const held = enqueuePull(h);
    const ticket = h.service.issueWakeTicket({ workerId: 'worker-a', taskHints: [held.id] });

    expect(await h.service.claimPullTask({ workerId: 'worker-b', claim: false })).toEqual({
      ok: true,
      receipt: null,
      candidates: [],
      candidateTotal: 0,
      excluded: [{ taskId: held.id, reason: 'held_for_other' }],
    });
    expect(await h.service.claimPullTask({ workerId: 'worker-b' })).toMatchObject({
      ok: false,
      code: 'no_claimable_task',
      reason: 'all_excluded',
    });
    expect(await h.service.claimPullTask({ wakeTicket: ticket.secret, claim: false })).toMatchObject({
      ok: true,
      candidates: [{ task_id: held.id }],
      excluded: [],
    });

    h.time.tick(WAKE_TICKET_HOLD_MS - 1);
    expect(await h.service.claimPullTask({ workerId: 'worker-b' })).toMatchObject({ ok: false, code: 'no_claimable_task' });
    h.time.tick(1);
    expect(await h.service.claimPullTask({ workerId: 'worker-b' })).toMatchObject({
      ok: true,
      receipt: { task_id: held.id, worker_id: 'worker-b', identity: 'driver-fallback' },
    });
  });
});

describe('拉取式认领：被抢走与下一条候选（DESIGN §9.5）', () => {
  test('票面的任务已被别的 worker 领走 ⇒ claim_conflict + 票面任务去向 + 下一条候选；票不消费', async () => {
    const h = makePullHarness();
    const stolen = enqueuePull(h);
    const next = enqueuePull(h);
    const ticket = h.service.issueWakeTicket({ workerId: 'worker-a', taskHints: [stolen.id] });
    // 软预留到点，别的 worker 把首选领走
    h.time.tick(WAKE_TICKET_HOLD_MS);
    await h.service.claimPullTask({ workerId: 'worker-b' });

    const conflict = await h.service.claimPullTask({ wakeTicket: ticket.secret });

    expect(conflict).toEqual({
      ok: false,
      code: 'claim_conflict',
      message: '票面上的任务已被别的 worker 领走或占住',
      tasks: [{ task_id: stolen.id, reason: 'claimed_by_other' }],
      next_candidate: { task_id: next.id, title: '拉取式任务 2', kind: 'code', priority: 'P2', waitingMs: WAKE_TICKET_HOLD_MS },
    });
    // 「下一条候选」要 worker 显式再认领（不带票、自报 worker_id）
    expect(await h.service.claimPullTask({ workerId: 'worker-a' })).toMatchObject({
      ok: true,
      receipt: { task_id: next.id, identity: 'driver-fallback', worker_id: 'worker-a' },
    });
    expect(h.store.getState().tasks!.find((task) => task.id === stolen.id)?.claim?.workerId).toBe('worker-b');
  });

  test('票面的任务被别人的票占住（软预留）⇒ 同样是 claim_conflict（占住）', async () => {
    const h = makePullHarness();
    const held = enqueuePull(h);
    const ticket = h.service.issueWakeTicket({ workerId: 'worker-a', taskHints: [held.id] });
    const rival = h.service.issueWakeTicket({ workerId: 'worker-b', taskHints: [held.id] });

    expect(await h.service.claimPullTask({ wakeTicket: rival.secret })).toEqual({
      ok: false,
      code: 'claim_conflict',
      message: '票面上的任务已被别的 worker 领走或占住',
      tasks: [{ task_id: held.id, reason: 'held_for_other' }],
      next_candidate: null,
    });
    // 先签发的那张票说了算
    expect(await h.service.claimPullTask({ wakeTicket: ticket.secret })).toMatchObject({
      ok: true,
      receipt: { task_id: held.id, worker_id: 'worker-a' },
    });
  });
});

describe('拉取式认领：工作区', () => {
  test('落库与认领在先、备 worktree 在后（提交之后唯一的 await）；回执带工作区与验证命令', async () => {
    const fake = makeFakeWorkspaceLifecycle();
    const order: string[] = [];
    const h = makePullHarness({
      workspaceLifecycle: {
        prepare: (input) => {
          order.push('prepare');
          return fake.prepare(input);
        },
      },
      cwdProvider: () => '/repo',
      persistTaskStrict: (record) => {
        order.push(`persist:${record.status}`);
      },
    });
    const delivery = {
      allowedPaths: ['src/app'],
      forbiddenPaths: ['src/app/secret'],
      verificationCommands: ['npm run typecheck', 'npm test -- src/app'],
    };
    const task = enqueuePull(h, { workspace: { baseRef: 'origin/master', delivery } });

    const pending = h.service.claimPullTask({ workerId: 'worker-a' });

    // 同步段结束的这一刻：已落库、状态已是 running；worktree 刚开始备（还没备好）
    expect(order).toEqual(['persist:running', 'prepare']);
    expect(h.store.getState().tasks![0].status).toBe('running');

    expect(await pending).toMatchObject({
      ok: true,
      receipt: {
        task_id: task.id,
        identity: 'driver-fallback',
        workspace: { path: '/tmp/fake-worktree', branch: 'stratix/fake-task', baseCommit: 'base-commit-1' },
        spec: { text: task.prompt, version: 1 },
        delivery,
        verification_commands: ['npm run typecheck', 'npm test -- src/app'],
        scope_token: null,
        claim_epoch: 1,
      },
    });
    expect(fake.prepared).toEqual([{ taskId: task.id, sourceCwd: '/repo', workspace: { baseRef: 'origin/master', delivery } }]);
  });

  test('执行环缺件（没有 worktree 托管器 / 没有项目根）：声明了工作区的任务不认领，如实回 workspace_unavailable', async () => {
    const noLifecycle = makePullHarness();
    const task = enqueuePull(noLifecycle, { workspace: { baseRef: 'origin/master', delivery: scope(['src/app']) } });

    expect(await noLifecycle.service.claimPullTask({ workerId: 'worker-a' })).toEqual({
      ok: false,
      code: 'workspace_unavailable',
      message: '任务声明了隔离工作区，但当前执行环没有项目根或 worktree 托管器',
      next_candidate: null,
    });
    expect(noLifecycle.store.getState().tasks![0]).toMatchObject({ id: task.id, status: 'queued' });
    expect(noLifecycle.taskEvents).toEqual(['task.enqueued']);

    const noCwd = makePullHarness({ workspaceLifecycle: makeFakeWorkspaceLifecycle() });
    enqueuePull(noCwd, { workspace: { baseRef: 'origin/master', delivery: scope(['src/app']) } });
    expect(await noCwd.service.claimPullTask({ workerId: 'worker-a' })).toMatchObject({ ok: false, code: 'workspace_unavailable' });
    expect(noCwd.store.getState().tasks![0].status).toBe('queued');
  });

  test('worktree 备不出来：认领已落地 ⇒ 任务如实 failed、回执 workspace_unavailable；票不退（一票至多一次认领）', async () => {
    const h = makePullHarness({
      workspaceLifecycle: {
        prepare: async () => {
          throw new Error('git worktree add 失败');
        },
      },
      cwdProvider: () => '/repo',
    });
    const task = enqueuePull(h, { workspace: { baseRef: 'origin/master', delivery: scope(['src/app']) } });
    const ticket = h.service.issueWakeTicket({ workerId: 'worker-a', taskHints: [task.id] });
    const exp: WorldEvent[] = [];
    harnessStops.push(
      onWorldEvent((event) => {
        if (event.type === 'exp.gained') exp.push(event);
      })
    );

    const outcome = await h.service.claimPullTask({ wakeTicket: ticket.secret });

    expect(outcome).toEqual({
      ok: false,
      code: 'workspace_unavailable',
      message: '隔离工作区创建失败：git worktree add 失败',
      // 与「执行环缺件」那种区分开：这次认领已提交（入口层据此不给「任务仍在队列里」的下一步）。
      claimed: true,
    });
    expect(h.store.getState().tasks![0]).toMatchObject({
      id: task.id,
      status: 'failed',
      output: '隔离工作区创建失败：git worktree add 失败',
    });
    expect(h.taskEvents).toEqual(['task.enqueued', 'task.claimed', 'task.failed']);
    expect(h.persisted.map((record) => record.status)).toEqual(['queued', 'running', 'failed']);
    // 终态副作用本切片不接：不回流、不发 exp
    expect(h.settled).toEqual([]);
    expect(exp).toEqual([]);
    // 同一张票再来 ⇒ 回的是那一次的结果（票已换成这条任务）
    expect(await h.service.claimPullTask({ wakeTicket: ticket.secret })).toBe(outcome);
  });
});

describe('拉取式租约：心跳与过期', () => {
  test('心跳续租：leaseUntil = now + 缺省 15 分钟，epoch 不变；续租快照落库', async () => {
    const h = makePullHarness();
    const task = enqueuePull(h);
    await h.service.claimPullTask({ workerId: 'worker-a' });
    h.time.tick(10 * 60_000);

    expect(h.service.heartbeatPullTask(task.id)).toEqual({
      ok: true,
      task_id: task.id,
      claim_epoch: 1,
      lease_until: h.time.at() + DEFAULT_CLAIM_LEASE_MS,
    });
    expect(h.store.getState().tasks![0].claim).toMatchObject({
      epoch: 1,
      claimedAt: h.time.at() - 10 * 60_000,
      leaseUntil: h.time.at() + DEFAULT_CLAIM_LEASE_MS,
    });
    expect(h.persisted.at(-1)).toMatchObject({
      id: task.id,
      status: 'running',
      claim: { epoch: 1, leaseUntil: h.time.at() + DEFAULT_CLAIM_LEASE_MS },
    });
    // 没到点的租约，心跳前顺带扫一遍也不标过期
    expect(h.store.getState().tasks![0].claim?.expiredAt).toBeUndefined();
  });

  test('租约到期只做「标过期并递增 epoch」：相位仍是 running、不重排；过期后心跳被拒；同一 worker 可以领别的', async () => {
    const h = makePullHarness();
    const expiring = enqueuePull(h);
    const other = enqueuePull(h);
    const claimedAt = h.time.at();
    await h.service.claimPullTask({ workerId: 'worker-a', leaseMs: 60_000 });
    h.time.tick(60_000);

    expect(h.service.heartbeatPullTask(expiring.id)).toEqual({
      ok: false,
      code: 'not-claimable',
      message: `任务 ${expiring.id} 不在认领持有中（当前相位 running，租约已过期），无法续租`,
    });
    expect(h.store.getState().tasks![0]).toMatchObject({
      id: expiring.id,
      status: 'running',
      endedAt: null,
      claim: { workerId: 'worker-a', epoch: 2, claimedAt, expiredAt: h.time.at() },
      pipeline: { stage: 'lease_expired', attempts: 1 },
    });
    expect(h.persisted.at(-1)).toMatchObject({
      id: expiring.id,
      status: 'running',
      claim: { epoch: 2, expiredAt: h.time.at() },
    });
    expect(h.taskEvents).toEqual(['task.enqueued', 'task.enqueued', 'task.claimed']); // 过期没有新的生命周期事件

    // 已过期的那条不再算这个 worker 的在办 ⇒ 能领别的；过期的那条不会被二次认领（A1：过期不回队列）
    expect(await h.service.claimPullTask({ workerId: 'worker-a' })).toMatchObject({
      ok: true,
      receipt: { task_id: other.id, claim_epoch: 1 },
    });
    expect(h.store.getState().tasks!.find((task) => task.id === expiring.id)?.status).toBe('running');
  });

  test('心跳只认认领持有中的任务：不存在 / 排队中 / 派单式 ⇒ 拒', async () => {
    const h = makePullHarness();
    const queued = enqueuePull(h);
    const pushed = h.manager.assignTask({ characterId: 'ch-2', prompt: '派单式' });
    await flush();

    expect(h.service.heartbeatPullTask('task_missing')).toEqual({ ok: false, code: 'not-found', message: '任务 task_missing 不存在' });
    expect(h.service.heartbeatPullTask(queued.id)).toMatchObject({ ok: false, code: 'not-claimable', message: expect.stringContaining('当前相位 queued') });
    if (pushed) expect(h.service.heartbeatPullTask(pushed.id)).toMatchObject({ ok: false, code: 'not-claimable' });
    expect(h.taskEvents.filter((type) => type === 'task.claimed')).toHaveLength(0);
  });

  test('巡检器：start() 起定时器（不吊住进程），每分钟扫一趟到期的租约；stop() 清掉', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
    try {
      const h = makePullHarness();
      enqueuePull(h);
      await h.service.claimPullTask({ workerId: 'worker-a', leaseMs: 60_000 });
      // task_1798191876454_1：新增孤儿收尾巡检器（常挂、不随现场起停）⇒ start() 后多一个定时器。
      expect(jest.getTimerCount()).toBe(2);

      h.time.tick(60_000);
      jest.advanceTimersByTime(PULL_LEASE_SWEEP_INTERVAL_MS - 1);
      expect(h.store.getState().tasks![0].claim?.expiredAt).toBeUndefined();
      jest.advanceTimersByTime(1);
      expect(h.store.getState().tasks![0].claim).toMatchObject({ epoch: 2, expiredAt: h.time.at() });

      h.stopService();
      expect(jest.getTimerCount()).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  });
});

// ============================================================================
// SAC B04：worker 协议 —— 显式 complete / fail / question，回合结束不算交付
// ============================================================================

/** 认领一条 pull 任务（夹具前置：认领必须成功），返回它与认领回执。 */
async function claimedPull(
  h: PullHarness,
  options: { readonly workerId?: string; readonly leaseMs?: number } = {},
): Promise<CharacterTask> {
  const task = enqueuePull(h);
  const outcome = await h.service.claimPullTask({
    workerId: options.workerId ?? 'worker-a',
    ...(options.leaseMs !== undefined ? { leaseMs: options.leaseMs } : {}),
  });
  successOf(outcome);
  return task;
}

describe('拉取式结局：显式 complete（SAC B04）', () => {
  test('持有中的 pull 任务：收尾成 completed、output = summary、pipeline.stage = delivered、提交号记进任务现场', async () => {
    const h = makePullHarness();
    const task = await claimedPull(h);

    expect(await h.service.completePullTask({  claimEpoch: 1,taskId: task.id, workerId: 'worker-a', summary: '改完了，测试全绿', commit: 'abc1234' })).toEqual({
      ok: true,
      task_id: task.id,
      status: 'completed',
      stage: 'delivered',
      commit: 'abc1234',
      claim_epoch: 1,
      identity: 'driver-fallback',
    });
    expect(h.store.getState().tasks![0]).toMatchObject({
      id: task.id,
      status: 'completed',
      output: '改完了，测试全绿',
      pipeline: { stage: 'delivered', attempts: 1, commit: 'abc1234' },
    });
    expect(h.taskEvents).toEqual(['task.enqueued', 'task.claimed', 'task.completed']);
    expect(h.persisted.at(-1)).toMatchObject({
      id: task.id,
      status: 'completed',
      output: '改完了，测试全绿',
      pipeline: { stage: 'delivered', attempts: 1, commit: 'abc1234' },
    });
    // 与 pull 任务的 failed 分支同一口径：终态副作用（回流）不接
    expect(h.settled).toEqual([]);
  });

  test('没给 commit ⇒ 回执 commit = null，pipeline 不落 commit 键', async () => {
    const h = makePullHarness();
    const task = await claimedPull(h);
    expect(await h.service.completePullTask({  claimEpoch: 1,taskId: task.id, workerId: 'worker-a', summary: '做完了' })).toMatchObject({
      ok: true,
      commit: null,
    });
    expect(h.store.getState().tasks![0].pipeline).toEqual({ stage: 'delivered', attempts: 1 });
  });

  test('工作区按完成收：显式交付后租约 settle 一次（outcome = completed）', async () => {
    const fake = makeFakeWorkspaceLifecycle();
    const h = makePullHarness({ workspaceLifecycle: fake, cwdProvider: () => '/repo', withSessions: true });
    const scoped = enqueuePull(h, { workspace: { baseRef: 'origin/master', delivery: scope(['src/app']) } });
    const claimed = await h.service.claimPullTask({ workerId: 'worker-b' });
    successOf(claimed);

    expect(await h.service.completePullTask({  claimEpoch: 1,taskId: scoped.id, workerId: 'worker-b', summary: '交付', commit: 'deadbeef' })).toMatchObject({ ok: true });
    await flush();
    expect(fake.settled).toHaveLength(1);
    expect(fake.settled[0].outcome).toBe('completed');
    expect(fake.settled[0].sessionLog).toContain('task_complete');
    expect(fake.settled[0].sessionLog).toContain('deadbeef');
  });
});

describe('拉取式结局：持有校验（只对调用方持有的在办 pull 任务生效）', () => {
  test('任务不存在 ⇒ task_not_found', async () => {
    const h = makePullHarness();
    expect(await h.service.completePullTask({  claimEpoch: 1,taskId: 'task_missing', workerId: 'worker-a', summary: 'x' })).toEqual({
      ok: false,
      code: 'task_not_found',
      message: '任务 task_missing 不存在',
      status: null,
    });
    expect(h.service.failPullTask({  claimEpoch: 1,taskId: 'task_missing', workerId: 'worker-a', reasonCode: 'other', detail: '' })).toMatchObject({
      ok: false,
      code: 'task_not_found',
      status: null,
    });
    expect(h.service.askPullTaskQuestion({  claimEpoch: 1,taskId: 'task_missing', workerId: 'worker-a', question: '？', blocking: true })).toMatchObject({
      ok: false,
      code: 'task_not_found',
    });
  });

  test('非本人任务 ⇒ task_not_held / other_worker，任务原样不动', async () => {
    const h = makePullHarness();
    const task = await claimedPull(h);
    const rejection = { ok: false, code: 'task_not_held', reason: 'other_worker', status: 'running' };

    expect(await h.service.completePullTask({  claimEpoch: 1,taskId: task.id, workerId: 'worker-b', summary: 'x' })).toMatchObject(rejection);
    expect(h.service.failPullTask({  claimEpoch: 1,taskId: task.id, workerId: 'worker-b', reasonCode: 'other', detail: 'x' })).toMatchObject(rejection);
    expect(h.service.askPullTaskQuestion({  claimEpoch: 1,taskId: task.id, workerId: 'worker-b', question: '？', blocking: true })).toMatchObject(rejection);
    expect(h.store.getState().tasks![0]).toMatchObject({ status: 'running', pipeline: { stage: 'implementing', attempts: 1 } });
    expect(h.taskEvents).toEqual(['task.enqueued', 'task.claimed']);
  });

  test('非在办（排队中 / 已收尾）⇒ task_not_held / not_running', async () => {
    const h = makePullHarness();
    const queued = enqueuePull(h);
    expect(await h.service.completePullTask({  claimEpoch: 1,taskId: queued.id, workerId: 'worker-a', summary: 'x' })).toMatchObject({
      ok: false,
      code: 'task_not_held',
      reason: 'not_running',
      status: 'queued',
    });

    // 另起一副夹具：上面那条还在排队，会是被认领的候选
    const done = makePullHarness();
    const held = await claimedPull(done);
    expect(await done.service.completePullTask({  claimEpoch: 1,taskId: held.id, workerId: 'worker-a', summary: 'x' })).toMatchObject({ ok: true });
    // 终态不改写历史：再报一次失败 / 交付都被拒
    expect(done.service.failPullTask({  claimEpoch: 1,taskId: held.id, workerId: 'worker-a', reasonCode: 'other', detail: 'x' })).toMatchObject({
      ok: false,
      code: 'task_not_held',
      reason: 'not_running',
      status: 'completed',
    });
    expect(await done.service.completePullTask({  claimEpoch: 1,taskId: held.id, workerId: 'worker-a', summary: '再来一次' })).toMatchObject({
      ok: false,
      code: 'task_not_held',
    });
    expect(done.store.getState().tasks!.find((entry) => entry.id === held.id)).toMatchObject({ status: 'completed', output: 'x' });
  });

  test('非 pull 任务 ⇒ task_not_held / not_pull（派单式任务不归 worker 协议管）', async () => {
    const h = makePullHarness();
    const pushed = h.manager.assignTask({ characterId: 'ch-2', prompt: '派单式' });
    if (!pushed) throw new Error('夹具前置不成立：派单被拒');
    const statusOf = (): CharacterTask['status'] | undefined =>
      h.store.getState().tasks!.find((entry) => entry.id === pushed.id)?.status;
    const before = statusOf();

    expect(await h.service.completePullTask({  claimEpoch: 1,taskId: pushed.id, workerId: 'worker-a', summary: 'x' })).toMatchObject({
      ok: false,
      code: 'task_not_held',
      reason: 'not_pull',
    });
    expect(h.service.failPullTask({  claimEpoch: 1,taskId: pushed.id, workerId: 'worker-a', reasonCode: 'other', detail: '' })).toMatchObject({
      ok: false,
      code: 'task_not_held',
      reason: 'not_pull',
    });
    expect(h.service.askPullTaskQuestion({  claimEpoch: 1,taskId: pushed.id, workerId: 'worker-a', question: '？', blocking: true })).toMatchObject({
      ok: false,
      code: 'task_not_held',
      reason: 'not_pull',
    });
    // 三次调用都是同步的：相位只可能被它们改 —— 没改
    expect(statusOf()).toBe(before);
    expect(h.store.getState().tasks!.find((entry) => entry.id === pushed.id)?.pipeline).toBeUndefined();
  });

  test('租约已过期 / epoch 对不上 ⇒ claim_epoch_mismatch（旧 epoch 的结局一律作废）', async () => {
    const h = makePullHarness();
    const task = await claimedPull(h, { leaseMs: 60_000 });
    expect(await h.service.completePullTask({ taskId: task.id, workerId: 'worker-a', summary: 'x', claimEpoch: 2 })).toMatchObject({
      ok: false,
      code: 'claim_epoch_mismatch',
      status: 'running',
    });
    expect(h.store.getState().tasks![0].status).toBe('running');

    h.time.tick(60_000);
    h.service.heartbeatPullTask(task.id); // 顺带扫租约：标过期并递增 epoch
    expect(await h.service.completePullTask({  claimEpoch: 1,taskId: task.id, workerId: 'worker-a', summary: 'x' })).toMatchObject({
      ok: false,
      code: 'claim_epoch_mismatch',
    });
    expect(h.service.failPullTask({  claimEpoch: 1,taskId: task.id, workerId: 'worker-a', reasonCode: 'other', detail: '' })).toMatchObject({
      ok: false,
      code: 'claim_epoch_mismatch',
    });
    expect(h.service.askPullTaskQuestion({  claimEpoch: 1,taskId: task.id, workerId: 'worker-a', question: '？', blocking: true })).toMatchObject({
      ok: false,
      code: 'claim_epoch_mismatch',
    });
    expect(h.store.getState().tasks![0]).toMatchObject({ status: 'running', pipeline: { stage: 'lease_expired', attempts: 1 } });
    expect(h.taskEvents).toEqual(['task.enqueued', 'task.claimed']);
  });

  test('同一个 worker 过期后重新认领（epoch 1 → 3）：带旧 epoch 的结局 ⇒ claim_epoch_mismatch，新认领的在办任务不动', async () => {
    const h = makePullHarness();
    const task = await claimedPull(h, { leaseMs: 60_000 });
    h.time.tick(60_000);
    h.service.heartbeatPullTask(task.id); // 顺带扫租约：标过期、epoch 1 → 2
    // 「回队列后再认领」现在还没有入口（返修轮由后续切片接）：直接把认领记录换成同一个 worker 重新认领的那一条（epoch 3）。
    h.store.setState((state) => ({
      ...state,
      tasks: state.tasks!.map((entry) =>
        entry.id === task.id
          ? { ...entry, claim: { workerId: 'worker-a', epoch: 3, claimedAt: h.time.at(), leaseUntil: h.time.at() + 60_000 } }
          : entry,
      ),
    }));

    // 旧回合还活着、自报同一个 worker_id：只比 worker_id 挡不住，靠认领回执里的 epoch 挡（MCP 入参 claim_epoch）。
    for (const outcome of [
      await h.service.completePullTask({ taskId: task.id, workerId: 'worker-a', summary: '旧进程说做完了', claimEpoch: 1 }),
      h.service.failPullTask({ taskId: task.id, workerId: 'worker-a', reasonCode: 'other', detail: '', claimEpoch: 1 }),
      h.service.askPullTaskQuestion({ taskId: task.id, workerId: 'worker-a', question: '？', blocking: true, claimEpoch: 1 }),
    ]) {
      expect(outcome).toMatchObject({ ok: false, code: 'claim_epoch_mismatch', status: 'running' });
    }
    expect(h.store.getState().tasks![0]).toMatchObject({
      status: 'running',
      claim: { workerId: 'worker-a', epoch: 3 },
      pipeline: { stage: 'lease_expired', attempts: 1 },
    });
    expect(h.taskEvents).toEqual(['task.enqueued', 'task.claimed']);
    // 新回合带着自己那份回执的 epoch ⇒ 通过。
    expect(await h.service.completePullTask({ taskId: task.id, workerId: 'worker-a', summary: '做完了', claimEpoch: 3 })).toMatchObject({
      ok: true,
      status: 'completed',
      claim_epoch: 3,
      identity: 'driver-fallback',
    });
  });

  test('阻塞提问挂起的任务不计租约：回合结束、没人心跳，租约到点很久也不标过期，提问一直在「需要你」里；拿到回答后原认领接着用', async () => {
    const h = makePullHarness();
    const task = await claimedPull(h, { leaseMs: 60_000 });
    const other = enqueuePull(h);
    h.service.askPullTaskQuestion({  claimEpoch: 1,taskId: task.id, workerId: 'worker-a', question: '合并前要不要先跑全量测试？', blocking: true });
    h.time.tick(2 * DEFAULT_CLAIM_LEASE_MS);
    // 这一轮结束（不算交付：停在 needs_copilot 等回答），之后没有心跳。
    expect(h.service.endPullTaskRound({ taskId: task.id, outputTail: '问了一个问题', claimEpoch: 1 })).toMatchObject({ ok: true, status: 'running', action: 'kept', reason: 'question_pending' });

    // 触发一次巡检（别的 worker 来认领会顺带扫租约）：到点的租约照常处理，但等回答的这条不动。
    expect(await h.service.claimPullTask({ workerId: 'worker-b' })).toMatchObject({ ok: true, receipt: { task_id: other.id } });
    const blocked = h.store.getState().tasks!.find((entry) => entry.id === task.id)!;
    expect(blocked).toMatchObject({
      status: 'running',
      claim: { workerId: 'worker-a', epoch: 1 },
      pipeline: { stage: 'needs_copilot', question: { text: '合并前要不要先跑全量测试？' } },
    });
    expect(blocked.claim).not.toHaveProperty('expiredAt');
    expect(buildNeedsYouSummary({ tasks: h.store.getState().tasks }).counts.task_question).toBe(1);

    // 认领还有效 ⇒ 这个 worker 仍然持有它（A1：同一 worker 至多一条在办的拉取式任务 ⇒ 直接回这条）。
    expect(await h.service.claimPullTask({ workerId: 'worker-a' })).toMatchObject({ ok: true, receipt: { task_id: task.id, claim_epoch: 1 } });
    // 拿到回答后接着做：一心跳就续上租，结局带原来的 epoch 照常通过。
    expect(h.service.heartbeatPullTask(task.id)).toMatchObject({ ok: true, claim_epoch: 1 });
    expect(await h.service.completePullTask({ taskId: task.id, workerId: 'worker-a', summary: '拿到回答，做完了', claimEpoch: 1 })).toMatchObject({
      ok: true,
      status: 'completed',
      claim_epoch: 1,
    });
  });

  test('不计租约只认 needs_copilot 这个阶段：阶段挪出去了（回答了提问）而租约早已到点、没人续 ⇒ 下一次巡检照常标过期', async () => {
    const h = makePullHarness();
    const task = await claimedPull(h, { leaseMs: 60_000 });
    h.service.askPullTaskQuestion({  claimEpoch: 1,taskId: task.id, workerId: 'worker-a', question: '用哪个基点分支？', blocking: true });
    h.time.tick(2 * DEFAULT_CLAIM_LEASE_MS);
    expect(h.service.endPullTaskRound({ taskId: task.id, outputTail: '问了一个问题', claimEpoch: 1 })).toMatchObject({ ok: true, status: 'running', action: 'kept', reason: 'question_pending' });
    // 回答提问（steer）现在还没有入口：直接把阶段挪回在做的样子（回答的切片要把阶段挪出 needs_copilot，并顺手续一次租）。
    h.store.setState((state) => ({
      ...state,
      tasks: state.tasks!.map((entry) => (entry.id === task.id ? { ...entry, pipeline: { ...entry.pipeline!, stage: 'implementing' } } : entry)),
    }));

    expect(h.service.heartbeatPullTask(task.id)).toMatchObject({ ok: false, code: 'not-claimable', message: expect.stringContaining('租约已过期') });
    expect(h.store.getState().tasks!.find((entry) => entry.id === task.id)).toMatchObject({
      status: 'running',
      claim: { workerId: 'worker-a', epoch: 2, expiredAt: h.time.at() },
      pipeline: { stage: 'lease_expired', attempts: 1 },
    });
  });

  // ---- SAC FIX2 · F-03：阻塞提问超时 ----

  /** 触发一次巡检但不认领（claim: false 只看候选；巡检顺带跑）。 */
  async function sweepOnly(h: PullHarness, workerId = 'worker-b'): Promise<void> {
    const outcome = await h.service.claimPullTask({ workerId, claim: false });
    if (!outcome.ok) throw new Error(`夹具前置不成立：巡检入口被拒（${outcome.code}）`);
  }

  test('F-03 阻塞提问超时（缺省 4 小时）：到点 ⇒ 任务 failed（question_timeout）、attempts + 1、worker 位释放、「需要你」里那一项关闭', async () => {
    const h = makePullHarness();
    const task = await claimedPull(h);
    const other = enqueuePull(h);
    h.service.askPullTaskQuestion({ taskId: task.id, workerId: 'worker-a', question: '合并前要不要先跑全量测试？', blocking: true, claimEpoch: 1 });
    expect(buildNeedsYouSummary({ tasks: h.store.getState().tasks }).counts.task_question).toBe(1);
    const of = (id: string): CharacterTask => h.store.getState().tasks!.find((entry) => entry.id === id)!;

    // 差一毫秒到点：不动（不计租约，提问还在「需要你」里；位子还占着 —— 同一个 worker 来认领仍回这条）。
    h.time.tick(DEFAULT_QUESTION_TIMEOUT_MS - 1);
    await sweepOnly(h);
    // （认领时 attempts 已是 1。）
    expect(of(task.id)).toMatchObject({ status: 'running', pipeline: { stage: 'needs_copilot', attempts: 1 } });
    expect(buildNeedsYouSummary({ tasks: h.store.getState().tasks }).counts.task_question).toBe(1);
    expect(await h.service.claimPullTask({ workerId: 'worker-a' })).toMatchObject({ ok: true, receipt: { task_id: task.id, claim_epoch: 1 } });

    // 恰好到点：下一次巡检按失败收。
    h.time.tick(1);
    await sweepOnly(h);
    const timedOut = of(task.id);
    expect(timedOut.status).toBe('failed');
    expect(timedOut.output.startsWith('question_timeout：阻塞提问等了')).toBe(true);
    expect(timedOut.pipeline).toEqual({
      stage: 'needs_copilot',
      attempts: 2,
      lastError: 'question_timeout',
      question: { text: '合并前要不要先跑全量测试？', askedAt: expect.any(Number) },
    });
    // 「需要你」里那一项关闭（只读在办任务）。
    expect(buildNeedsYouSummary({ tasks: h.store.getState().tasks }).counts.task_question).toBe(0);
    // 终态收尾走的是既有的那条路：快照落库、task.failed 事件。
    expect(h.persisted.some((record) => record.id === task.id && record.status === 'failed')).toBe(true);
    expect(h.taskEvents).toContain('task.failed');
    // worker 位释放：同一个 worker 现在领得到别的活；旧任务的续租与结局一律不再受理。
    expect(await h.service.claimPullTask({ workerId: 'worker-a' })).toMatchObject({ ok: true, receipt: { task_id: other.id } });
    expect(h.service.heartbeatPullTask(task.id)).toMatchObject({ ok: false, code: 'not-claimable' });
    expect(await h.service.completePullTask({ taskId: task.id, workerId: 'worker-a', summary: '晚了', claimEpoch: 1 })).toMatchObject({
      ok: false,
      code: 'task_not_held',
      reason: 'not_running',
    });
    // 幂等：再巡检不重复收尾。
    h.time.tick(DEFAULT_QUESTION_TIMEOUT_MS);
    await sweepOnly(h, 'worker-c');
    expect(of(task.id)).toEqual(timedOut);
  });

  test('F-03 超时可配：questionTimeoutMs = 5 分钟 ⇒ 5 分钟到点就收；别的任务与非阻塞提问不受影响', async () => {
    const h = makePullHarness({ questionTimeoutMs: 5 * 60_000 });
    const blocked = await claimedPull(h);
    const plain = enqueuePull(h);
    await h.service.claimPullTask({ workerId: 'worker-b' });
    const of = (id: string): CharacterTask => h.store.getState().tasks!.find((entry) => entry.id === id)!;
    expect(of(plain.id).status).toBe('running');
    h.service.askPullTaskQuestion({ taskId: blocked.id, workerId: 'worker-a', question: '用哪个基点分支？', blocking: true, claimEpoch: 1 });
    // 非阻塞提问：阶段不动，照常计租约，不走超时。
    h.service.askPullTaskQuestion({ taskId: plain.id, workerId: 'worker-b', question: '日志放哪？', blocking: false, claimEpoch: 1 });

    h.time.tick(5 * 60_000 - 1);
    await sweepOnly(h, 'worker-c');
    expect(of(blocked.id).status).toBe('running');
    h.time.tick(1);
    await sweepOnly(h, 'worker-c');
    expect(of(blocked.id)).toMatchObject({ status: 'failed', pipeline: { attempts: 2, lastError: 'question_timeout' } });
    // plain 这条没到点：租约 15 分钟还没到，照常在办。
    expect(of(plain.id)).toMatchObject({ status: 'running', pipeline: { stage: 'implementing', attempts: 1 } });
  });

  test('F-03 配歪了（0 / 负数 / NaN）⇒ 回落缺省 4 小时，不会一提问就判失败', async () => {
    for (const bad of [0, -1, Number.NaN]) {
      const h = makePullHarness({ questionTimeoutMs: bad });
      const task = await claimedPull(h);
      h.service.askPullTaskQuestion({ taskId: task.id, workerId: 'worker-a', question: '？', blocking: true, claimEpoch: 1 });
      h.time.tick(DEFAULT_QUESTION_TIMEOUT_MS - 1);
      await sweepOnly(h);
      expect(h.store.getState().tasks!.find((entry) => entry.id === task.id)?.status).toBe('running');
      h.time.tick(1);
      await sweepOnly(h);
      expect(h.store.getState().tasks!.find((entry) => entry.id === task.id)?.status).toBe('failed');
    }
  });

  test('没带票也没带 worker_id ⇒ invalid_request（入口层本该先拦）', async () => {
    const h = makePullHarness();
    const task = await claimedPull(h);
    expect(await h.service.completePullTask({  claimEpoch: 1,taskId: task.id, summary: 'x' })).toMatchObject({ ok: false, code: 'invalid_request' });
  });
});

describe('拉取式结局：带票时 task_id 必须等于票绑定的任务（与 claim 同一把尺）', () => {
  test('票换来的那条任务 ⇒ 身份来自票（identity = wake_ticket）；别的任务 ⇒ wake_ticket_invalid', async () => {
    const h = makePullHarness();
    const own = enqueuePull(h);
    const other = enqueuePull(h);
    const ticket = h.service.issueWakeTicket({ workerId: 'worker-a', taskHints: [own.id] });
    await h.service.claimPullTask({ wakeTicket: ticket.secret });

    expect(await h.service.completePullTask({  claimEpoch: 1,taskId: own.id, wakeTicket: ticket.secret, summary: 'x' })).toMatchObject({
      ok: true,
      task_id: own.id,
      identity: 'wake_ticket',
    });
    // 票没换成 other：不能拿它给别的任务报结局（other 还在排队，本来就领不了）
    expect(await h.service.completePullTask({  claimEpoch: 1,taskId: other.id, wakeTicket: ticket.secret, summary: 'x' })).toMatchObject({
      ok: false,
      code: 'wake_ticket_invalid',
    });
    expect(h.store.getState().tasks!.find((entry) => entry.id === other.id)?.status).toBe('queued');
  });

  test('票未知 / 与 worker_id 不是同一个 worker ⇒ wake_ticket_invalid', async () => {
    const h = makePullHarness();
    const task = await claimedPull(h);
    const ticket = h.service.issueWakeTicket({ workerId: 'worker-b', taskHints: [] });

    expect(h.service.failPullTask({  claimEpoch: 1,taskId: task.id, wakeTicket: 'nope', reasonCode: 'other', detail: '' })).toMatchObject({
      ok: false,
      code: 'wake_ticket_invalid',
    });
    // 票是 worker-b 的、却自报 worker-a ⇒ 当票无效（不泄露票的归属）
    expect(h.service.failPullTask({  claimEpoch: 1,taskId: task.id, wakeTicket: ticket.secret, workerId: 'worker-a', reasonCode: 'other', detail: '' })).toMatchObject({
      ok: false,
      code: 'wake_ticket_invalid',
    });
    expect(h.store.getState().tasks![0].status).toBe('running');
  });
});

describe('拉取式结局：显式 fail（SAC B04）', () => {
  test.each(['spec_unclear', 'cannot_reproduce', 'out_of_scope_blocked', 'environment', 'other'] as const)(
    '原因 %s：收尾成 failed，output 与 pipeline.lastError 同步',
    async (reasonCode) => {
      const h = makePullHarness();
      const task = await claimedPull(h);

      expect(h.service.failPullTask({  claimEpoch: 1,taskId: task.id, workerId: 'worker-a', reasonCode, detail: '  复现不了  ' })).toEqual({
        ok: true,
        task_id: task.id,
        status: 'failed',
        reason_code: reasonCode,
        claim_epoch: 1,
        identity: 'driver-fallback',
      });
      expect(h.store.getState().tasks![0]).toMatchObject({
        status: 'failed',
        output: `${reasonCode}：复现不了`,
        pipeline: { stage: 'implementing', attempts: 1, lastError: `${reasonCode}：复现不了` },
      });
      expect(h.taskEvents).toEqual(['task.enqueued', 'task.claimed', 'task.failed']);
      expect(h.persisted.at(-1)).toMatchObject({ id: task.id, status: 'failed', output: `${reasonCode}：复现不了` });
      expect(h.settled).toEqual([]);
    },
  );

  test('没写说明 ⇒ output 与 lastError 只有原因码', async () => {
    const h = makePullHarness();
    const task = await claimedPull(h);
    h.service.failPullTask({  claimEpoch: 1,taskId: task.id, workerId: 'worker-a', reasonCode: 'environment', detail: '' });
    expect(h.store.getState().tasks![0]).toMatchObject({ output: 'environment', pipeline: { lastError: 'environment' } });
  });

  test('工作区按失败收：租约 settle 一次（outcome = failed），会话日志带 task_fail', async () => {
    const fake = makeFakeWorkspaceLifecycle();
    const h = makePullHarness({ workspaceLifecycle: fake, cwdProvider: () => '/repo', withSessions: true });
    const task = enqueuePull(h, { workspace: { baseRef: 'origin/master', delivery: scope(['src/app']) } });
    successOf(await h.service.claimPullTask({ workerId: 'worker-a' }));

    expect(h.service.failPullTask({  claimEpoch: 1,taskId: task.id, workerId: 'worker-a', reasonCode: 'out_of_scope_blocked', detail: '要动 core' })).toMatchObject({ ok: true });
    await flush();
    expect(fake.settled).toHaveLength(1);
    expect(fake.settled[0].outcome).toBe('failed');
    expect(fake.settled[0].sessionLog).toContain('task_fail');
  });
});

describe('拉取式结局：提问（SAC B04）', () => {
  test('阻塞提问：记 task.question_asked，相位不动，pipeline.stage = needs_copilot；回合结束不判失败', async () => {
    const h = makePullHarness();
    const task = await claimedPull(h);
    h.time.tick(1_000);

    expect(h.service.askPullTaskQuestion({  claimEpoch: 1,taskId: task.id, workerId: 'worker-a', question: '合并前要不要先跑全量测试？', blocking: true, assumption: '先只跑定向' })).toEqual({
      ok: true,
      task_id: task.id,
      status: 'running',
      stage: 'needs_copilot',
      blocking: true,
      claim_epoch: 1,
      identity: 'driver-fallback',
    });
    expect(h.store.getState().tasks![0]).toMatchObject({
      status: 'running',
      endedAt: null,
      pipeline: {
        stage: 'needs_copilot',
        attempts: 1,
        question: { text: '合并前要不要先跑全量测试？', assumption: '先只跑定向', askedAt: h.time.at() },
      },
    });
    // 提问不是生命周期事件：相位没动
    expect(h.taskEvents).toEqual(['task.enqueued', 'task.claimed']);
    // worker 在等回答：这时回合结束是正常的，不算「没交付」
    expect(h.service.endPullTaskRound({ taskId: task.id, outputTail: '', claimEpoch: 1 })).toEqual({
      ok: true,
      task_id: task.id,
      status: 'running',
      action: 'kept',
      reason: 'question_pending',
    });
    expect(h.store.getState().tasks![0].status).toBe('running');
  });

  test('非阻塞提问：只记事件，pipeline.stage 不动（worker 继续干）；之后照常可以交付', async () => {
    const h = makePullHarness();
    const task = await claimedPull(h);

    expect(h.service.askPullTaskQuestion({  claimEpoch: 1,taskId: task.id, workerId: 'worker-a', question: '日志放哪？', blocking: false })).toMatchObject({
      ok: true,
      status: 'running',
      stage: 'implementing',
      blocking: false,
    });
    expect(h.store.getState().tasks![0]).toMatchObject({
      status: 'running',
      pipeline: { stage: 'implementing', attempts: 1, question: { text: '日志放哪？', askedAt: h.time.at() } },
    });
    expect(h.taskEvents).toEqual(['task.enqueued', 'task.claimed']);
    // 非阻塞提问挂着 ≠ 在等人：回合结束没有结局照样按失败收
    expect(h.service.endPullTaskRound({ taskId: task.id, outputTail: '尾巴', claimEpoch: 1 })).toMatchObject({ ok: true, action: 'failed' });
  });

  test('task.question_asked 记进任务会话（任务 id / 问题原文 / 是否阻塞 / 假设），终态时会话收尾', async () => {
    const h = makePullHarness({ withSessions: true });
    const task = await claimedPull(h);
    h.service.askPullTaskQuestion({  claimEpoch: 1,taskId: task.id, workerId: 'worker-a', question: '用哪个基点分支？', blocking: true, assumption: 'origin/master' });
    h.service.failPullTask({  claimEpoch: 1,taskId: task.id, workerId: 'worker-a', reasonCode: 'spec_unclear', detail: '基点没说' });

    const types = h.sessionEvents().map((event) => event.type);
    expect(types).toContain('task_started');
    expect(types).toContain('failed');
    expect(types.at(-1)).toBe('closed');
    const stepDetail = (label: string): unknown => {
      const event = h
        .sessionEvents()
        .find((entry) => entry.type === 'step' && (entry.payload as { label?: string }).label === label);
      return JSON.parse((event?.payload as { detail?: string }).detail ?? 'null') as unknown;
    };
    // 一条 task.question_asked：任务 id / 问题原文 / 是否阻塞 / 假设
    expect(stepDetail('task.question_asked')).toEqual({
      task_id: task.id,
      question: '用哪个基点分支？',
      blocking: true,
      assumption: 'origin/master',
    });
  });
});

describe('回合结束不算交付（SAC B04）', () => {
  test('在办的 pull 任务回合结束、没有显式 complete / fail ⇒ failed + worker_exited_without_result，attempts + 1', async () => {
    const h = makePullHarness();
    const task = await claimedPull(h);
    const tail = `做了一半${'输出'.repeat(3_000)}最后的尾巴`;

    expect(h.service.endPullTaskRound({ taskId: task.id, outputTail: tail, claimEpoch: 1 })).toEqual({
      ok: true,
      task_id: task.id,
      status: 'failed',
      action: 'failed',
      reason: 'worker_exited_without_result',
      attempts: 2,
    });
    const settledTask = h.store.getState().tasks![0];
    expect(settledTask.status).toBe('failed');
    expect(settledTask.output.startsWith('worker_exited_without_result')).toBe(true);
    expect(settledTask.output.endsWith('最后的尾巴')).toBe(true);
    // output 连说明行不超过 core 摘要上限：尾部不被摘要截掉
    expect(Array.from(settledTask.output).length).toBeLessThanOrEqual(2_000);
    expect(settledTask.pipeline).toEqual({ stage: 'implementing', attempts: 2, lastError: 'worker_exited_without_result' });
    expect(h.taskEvents).toEqual(['task.enqueued', 'task.claimed', 'task.failed']);
    expect(h.persisted.at(-1)).toMatchObject({ id: task.id, status: 'failed' });
    expect(h.settled).toEqual([]);
    // 收尾之后回合再结束一次 ⇒ 不动（终态不改写历史）
    expect(h.service.endPullTaskRound({ taskId: task.id, outputTail: '', claimEpoch: 1 })).toMatchObject({ action: 'kept', reason: 'already_settled' });
    expect(h.store.getState().tasks![0].pipeline?.attempts).toBe(2);
  });

  test('显式交付之后回合才结束 ⇒ 不动，交付不被改写', async () => {
    const h = makePullHarness();
    const task = await claimedPull(h);
    await h.service.completePullTask({  claimEpoch: 1,taskId: task.id, workerId: 'worker-a', summary: '交付了', commit: 'abc1234' });

    expect(h.service.endPullTaskRound({ taskId: task.id, outputTail: '尾巴', claimEpoch: 1 })).toEqual({
      ok: true,
      task_id: task.id,
      status: 'completed',
      action: 'kept',
      reason: 'already_settled',
    });
    expect(h.store.getState().tasks![0]).toMatchObject({ status: 'completed', output: '交付了', pipeline: { stage: 'delivered', attempts: 1 } });
  });

  test('租约已过期的在办任务：回合结束同样按失败收（不留一条永远 running 的死任务）', async () => {
    const h = makePullHarness();
    const task = await claimedPull(h, { leaseMs: 60_000 });
    h.time.tick(60_000);
    h.service.heartbeatPullTask(task.id);

    expect(h.service.endPullTaskRound({ taskId: task.id, outputTail: '', claimEpoch: 1 })).toMatchObject({ ok: true, action: 'failed', attempts: 2 });
    expect(h.store.getState().tasks![0]).toMatchObject({
      status: 'failed',
      pipeline: { stage: 'lease_expired', attempts: 2, lastError: 'worker_exited_without_result' },
    });
  });

  test('带了这一轮的认领 epoch、租约到点了但还没人重新认领 ⇒ 同样按失败收（fencing 不拦这一轮自己的收尾）', async () => {
    const h = makePullHarness();
    const task = await claimedPull(h, { leaseMs: 60_000 });
    h.time.tick(60_000);
    h.service.heartbeatPullTask(task.id); // 顺带扫租约：标过期、epoch 1 → 2

    expect(h.service.endPullTaskRound({ taskId: task.id, outputTail: '', claimEpoch: 1 })).toMatchObject({
      ok: true,
      action: 'failed',
      attempts: 2,
    });
  });

  test('任务已被重新认领：旧回合（claimEpoch = 旧认领的 epoch）结束 ⇒ kept / stale_round，新 worker 的在办任务不动', async () => {
    const logs: string[] = [];
    const h = makePullHarness({ logger: (line) => logs.push(line) });
    const task = await claimedPull(h);
    // 「回队列后再被别人认领」现在还没有入口（返修轮由后续切片接）：直接把认领记录换成新 worker 的那一条（epoch 已递增）。
    h.store.setState((state) => ({
      ...state,
      tasks: state.tasks!.map((entry) =>
        entry.id === task.id
          ? {
              ...entry,
              claim: { workerId: 'worker-b', epoch: 3, claimedAt: h.time.at(), leaseUntil: h.time.at() + 60_000 },
            }
          : entry,
      ),
    }));

    expect(h.service.endPullTaskRound({ taskId: task.id, outputTail: '旧 worker 的尾巴', claimEpoch: 1 })).toEqual({
      ok: true,
      task_id: task.id,
      status: 'running',
      action: 'kept',
      reason: 'stale_round',
    });
    expect(h.store.getState().tasks![0]).toMatchObject({
      status: 'running',
      claim: { workerId: 'worker-b', epoch: 3 },
      pipeline: { stage: 'implementing', attempts: 1 },
    });
    expect(h.taskEvents).toEqual(['task.enqueued', 'task.claimed']); // 旧回合的结束不产生任何收尾事件
    // 过期轮上报要留轨迹（SAC FIX5 · R4-03）：记一笔归档日志，任务状态不动。
    expect(logs.some((line) => line.includes('过期轮上报归档') && line.includes(task.id) && line.includes('epoch=1'))).toBe(true);
    // 对照（SAC FIX5 · R4-03）：epoch 对不上的上报（比如更旧一轮晚到的）同样按过期轮归档，不改任务状态
    expect(h.service.endPullTaskRound({ taskId: task.id, outputTail: '旧 worker 的尾巴', claimEpoch: 99 })).toMatchObject({
      ok: true,
      action: 'kept',
      reason: 'stale_round',
    });
    expect(h.store.getState().tasks![0]).toMatchObject({ status: 'running', claim: { workerId: 'worker-b', epoch: 3 } });
  });

  test('任务不存在 ⇒ kept / task_not_found（status = null），不抛', () => {
    const h = makePullHarness();
    expect(h.service.endPullTaskRound({ taskId: 'task_missing', outputTail: '', claimEpoch: 1 })).toEqual({
      ok: true,
      task_id: 'task_missing',
      status: null,
      action: 'kept',
      reason: 'task_not_found',
    });
  });

  test('push 任务不受影响：回合收尾入口对它不作为；照常跑完仍是 completed', async () => {
    const h = makePullHarness({
      scripts: [scripted({ type: 'message', text: '做完了' }, { type: 'done', exitCode: 0, text: '做完了', sessionId: null })],
    });
    const pushed = assign(h, '派单式的活');
    await flush();

    expect(h.service.endPullTaskRound({ taskId: pushed.id, outputTail: '尾巴', claimEpoch: 1 })).toEqual({
      ok: true,
      task_id: pushed.id,
      status: 'completed',
      action: 'kept',
      reason: 'not_pull',
    });
    // push 任务：transport 的 done 就是交付（既有口径不变）
    expect(h.store.getState().tasks!.find((entry) => entry.id === pushed.id)).toMatchObject({ status: 'completed' });
    expect(h.persisted.filter((record) => record.id === pushed.id).at(-1)?.status).toBe('completed');
  });
});

describe('拉取式结局：终态收进程（SAC B04）', () => {
  test('认领持有中的 pull 任务没有本进程的执行现场：stopTask 如实拒绝（no-active-run），不假装停掉', async () => {
    const h = makePullHarness();
    const task = await claimedPull(h);

    expect(await h.service.stopTask(task.id, '停')).toEqual({
      ok: false,
      code: 'no-active-run',
      status: 'running',
      message: `任务「${task.id}」在本进程没有执行现场，无法受控停止（不能只改状态而让进程继续跑）`,
    });
    expect(h.store.getState().tasks![0].status).toBe('running');
    // 显式结局才是 pull 任务的受控收尾：收尾后认领簿记清掉、再停 ⇒ not-running
    h.service.failPullTask({  claimEpoch: 1,taskId: task.id, workerId: 'worker-a', reasonCode: 'other', detail: '不做了' });
    expect(await h.service.stopTask(task.id, '停')).toMatchObject({ ok: false, code: 'not-running', status: 'failed' });
  });
});

// ============================================================================
// 作用域令牌（SAC A3 × A1 接线 · wave-a 评审 A3-1）
// ============================================================================

describe('拉取式认领：作用域令牌（认领成功处签发）', () => {
  /** 接了真凭据服务（内存登记表）的夹具；凭据服务的时钟与任务域是同一个。 */
  function scoped(options: HarnessOptions = {}): PullHarness & {
    /** 凭据登记表：断言「签了几条」直接数它。 */
    readonly registry: ReturnType<typeof createMemoryTaskClaimCredentialStore>;
    /** 凭据校验口：断言令牌绑定了什么。 */
    readonly credentials: { verifyTaskClaimCredential(token: string): TaskClaimCredentialVerification };
  } {
    const registry = createMemoryTaskClaimCredentialStore();
    let service: ReturnType<typeof makePullHarness>;
    const credentials = createTaskClaimCredentialService({ store: registry, now: () => service.time.now() });
    service = makePullHarness({ ...options, taskClaimCredentials: credentials });
    return { ...service, registry, credentials };
  }

  test('接了凭据口：认领成功 ⇒ scope_token 是真令牌 —— 绑定任务 / worker / epoch，有效期 = 这份租约 + 5 分钟余量；登记表只有一条且只有哈希', async () => {
    const h = scoped();
    const task = enqueuePull(h);

    const claimed = successOf(await h.service.claimPullTask({ workerId: 'worker-a', leaseMs: 7 * 60_000 }));
    if (!claimed.receipt) throw new Error('期望认领成功带回执');
    const receipt = claimed.receipt;

    const token = receipt.scope_token;
    expect(token).toMatch(/^st_[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/u);
    expect(receipt).toMatchObject({ task_id: task.id, worker_id: 'worker-a', claim_epoch: 1 });
    expect(h.credentials.verifyTaskClaimCredential(token as string)).toEqual({
      ok: true,
      scope: {
        taskId: task.id,
        workerId: 'worker-a',
        characterId: PULL_TASK_UNASSIGNED_CHARACTER_ID,
        epoch: 1,
        credentialId: expect.any(String),
        // 令牌比租约多活 5 分钟（SAC FIX2 · F-02）。
        expiresAt: h.time.at() + 7 * 60_000 + PULL_SCOPE_TOKEN_LEASE_GRACE_MS,
      },
    });
    const records = h.registry.load();
    expect(records).toHaveLength(1);
    expect(JSON.stringify(records)).not.toContain(String(token).slice('st_'.length));
  });

  test('同一张票重放、同一 worker 再来 ⇒ 同一枚令牌（不另签）；登记表里自始至终只有一条', async () => {
    const h = scoped();
    const task = enqueuePull(h);
    const ticket = h.service.issueWakeTicket({ workerId: 'worker-a', taskHints: [task.id] });

    const first = successOf(await h.service.claimPullTask({ wakeTicket: ticket.secret }));
    expect(successOf(await h.service.claimPullTask({ wakeTicket: ticket.secret }))).toBe(first);
    expect(successOf(await h.service.claimPullTask({ workerId: 'worker-a' }))).toBe(first);
    expect(h.registry.load()).toHaveLength(1);
  });

  test('签发口抛错 ⇒ 认领按失败收尾：任务 failed、回 workspace_unavailable（claimed:true）、不出回执；票重放回同一份失败', async () => {
    const h = makePullHarness({
      taskClaimCredentials: {
        issueTaskClaimCredential: (): never => {
          throw new Error('登记表写不进去');
        },
      },
    });
    const task = enqueuePull(h);
    const ticket = h.service.issueWakeTicket({ workerId: 'worker-a', taskHints: [task.id] });

    const outcome = await h.service.claimPullTask({ wakeTicket: ticket.secret });

    expect(outcome).toEqual({
      ok: false,
      code: 'workspace_unavailable',
      message: '作用域令牌签发失败：登记表写不进去',
      claimed: true,
    });
    expect(h.store.getState().tasks![0]).toMatchObject({
      id: task.id,
      status: 'failed',
      claim: expect.objectContaining({ workerId: 'worker-a', epoch: 1 }),
    });
    // 一票至多一次认领：同一张票再来回的是同一份失败，不会绕过去再认领一次。
    expect(await h.service.claimPullTask({ wakeTicket: ticket.secret })).toBe(outcome);
    expect(h.taskEvents.filter((type) => type === 'task.claimed')).toHaveLength(1);
  });

  test('工作区备不出来（认领已提交）⇒ 不签发；票无效 / 没有可领的 ⇒ 不签发', async () => {
    const broken = scoped({
      workspaceLifecycle: { prepare: async () => {
        throw new Error('git worktree add 失败');
      } },
      cwdProvider: () => '/repo',
    });
    const withWorkspace = enqueuePull(broken, { workspace: { baseRef: 'origin/master', delivery: scope(['src/app']) } });
    const ticket = broken.service.issueWakeTicket({ workerId: 'worker-a', taskHints: [withWorkspace.id] });
    expect(await broken.service.claimPullTask({ wakeTicket: ticket.secret })).toMatchObject({
      ok: false,
      code: 'workspace_unavailable',
      claimed: true,
    });
    expect(broken.registry.load()).toEqual([]);

    const empty = scoped();
    expect(await empty.service.claimPullTask({ workerId: 'worker-a' })).toMatchObject({ ok: false, code: 'no_claimable_task' });
    expect(await empty.service.claimPullTask({ wakeTicket: 'no-such-ticket' })).toMatchObject({
      ok: false,
      code: 'wake_ticket_invalid',
    });
    expect(empty.registry.load()).toEqual([]);
  });
});

// ============================================================================

describe('寿命同寿：令牌跟着租约续、票过期不挡结局（SAC FIX2 · F-02 / F-23）', () => {
  /** 接了真凭据服务（内存登记表）的夹具；凭据服务的时钟与任务域是同一个。 */
  function scoped(): PullHarness & {
    readonly registry: ReturnType<typeof createMemoryTaskClaimCredentialStore>;
    readonly credentials: { verifyTaskClaimCredential(token: string): TaskClaimCredentialVerification };
  } {
    const registry = createMemoryTaskClaimCredentialStore();
    let service: ReturnType<typeof makePullHarness>;
    const credentials = createTaskClaimCredentialService({ store: registry, now: () => service.time.now() });
    service = makePullHarness({ taskClaimCredentials: credentials });
    return { ...service, registry, credentials };
  }

  /** 认领成功的回执（夹具前置：认领必须成功且带回执）。 */
  function receiptOf(outcome: PullClaimOutcome): NonNullable<PullClaimSuccess['receipt']> {
    const receipt = successOf(outcome).receipt;
    if (!receipt) throw new Error('夹具前置不成立：认领成功却没带回执');
    return receipt;
  }

  test('F-02：认领签发的令牌比这份租约多活 5 分钟 —— 租约到点之后余量之内仍校验得过，再往后才过期', async () => {
    const h = scoped();
    const task = enqueuePull(h);
    const claimedAt = h.time.at();
    const receipt = receiptOf(await h.service.claimPullTask({ workerId: 'worker-a', leaseMs: 7 * 60_000 }));
    const token = receipt.scope_token as string;
    expect(PULL_SCOPE_TOKEN_LEASE_GRACE_MS).toBe(5 * 60_000);
    expect(receipt.lease_until).toBe(claimedAt + 7 * 60_000);

    h.time.tick(7 * 60_000 + 4 * 60_000);
    expect(h.credentials.verifyTaskClaimCredential(token)).toMatchObject({
      ok: true,
      scope: { taskId: task.id, workerId: 'worker-a', epoch: 1, expiresAt: claimedAt + 7 * 60_000 + 5 * 60_000 },
    });
    h.time.tick(60_000);
    expect(h.credentials.verifyTaskClaimCredential(token)).toMatchObject({ ok: false, reason: 'expired' });
  });

  test('F-02：心跳续租同步续令牌 —— 令牌活到「续租后的租约 + 5 分钟」，仍是同一枚（不重签，登记表不新增）', async () => {
    const h = scoped();
    const task = enqueuePull(h);
    const token = receiptOf(await h.service.claimPullTask({ workerId: 'worker-a' })).scope_token as string;
    const claimedAt = h.time.at();
    const credentialId = h.registry.load()[0].id;

    // 走到第 12 分钟才心跳：原令牌到第 20 分钟就要过期（比原租约多 5 分钟），续租后的租约到第 27 分钟。
    h.time.tick(12 * 60_000);
    expect(h.credentials.verifyTaskClaimCredential(token)).toMatchObject({
      ok: true,
      scope: { expiresAt: claimedAt + DEFAULT_CLAIM_LEASE_MS + 5 * 60_000 },
    });
    expect(h.service.heartbeatPullTask(task.id)).toEqual({
      ok: true,
      task_id: task.id,
      claim_epoch: 1,
      lease_until: h.time.at() + DEFAULT_CLAIM_LEASE_MS,
    });
    expect(h.credentials.verifyTaskClaimCredential(token)).toEqual({
      ok: true,
      scope: {
        taskId: task.id,
        workerId: 'worker-a',
        characterId: PULL_TASK_UNASSIGNED_CHARACTER_ID,
        epoch: 1,
        credentialId,
        expiresAt: h.time.at() + DEFAULT_CLAIM_LEASE_MS + 5 * 60_000,
      },
    });
    expect(h.registry.load()).toHaveLength(1);

    // 再走 14 分钟（第 26 分钟：原令牌在第 20 分钟早已过期，租约还剩 1 分钟）：又一次心跳 ⇒ 令牌跟着续，始终校验得过。
    h.time.tick(14 * 60_000);
    expect(h.service.heartbeatPullTask(task.id)).toMatchObject({ ok: true });
    expect(h.credentials.verifyTaskClaimCredential(token)).toMatchObject({
      ok: true,
      scope: { expiresAt: h.time.at() + DEFAULT_CLAIM_LEASE_MS + 5 * 60_000 },
    });
    expect(h.registry.load()).toHaveLength(1);
  });

  test('F-02：只续不缩（新租约比令牌现有的有效期短 ⇒ 令牌不动）；续期口抛错 / 没接续期口 ⇒ 心跳照常成功', async () => {
    // ① 只续不缩：认领时租约 1 小时（令牌到 1 小时 + 5 分钟），随后按缺省 15 分钟续租 ⇒ 令牌原有的有效期更长，不动。
    const long = scoped();
    const longTask = enqueuePull(long);
    const claimedAt = long.time.at();
    successOf(await long.service.claimPullTask({ workerId: 'worker-a', leaseMs: 60 * 60_000 }));
    long.time.tick(60_000);
    expect(long.service.heartbeatPullTask(longTask.id)).toMatchObject({
      ok: true,
      lease_until: long.time.at() + DEFAULT_CLAIM_LEASE_MS,
    });
    expect(long.registry.load()[0].expiresAt).toBe(claimedAt + 65 * 60_000);

    // ② 续期口抛错：租约照常续上并落库，心跳回 ok（失败只留日志）。
    const extendCalls: unknown[] = [];
    const throwing = makePullHarness({
      taskClaimCredentials: {
        issueTaskClaimCredential: (input) => ({
          token: `st_${input.taskId}.secret`,
          credentialId: 'cred-1',
          taskId: input.taskId,
          workerId: input.workerId,
          characterId: input.characterId ?? null,
          epoch: input.epoch,
          issuedAt: 0,
          expiresAt: input.ttlMs,
        }),
        extendTaskClaimCredential: (input) => {
          extendCalls.push(input);
          throw new Error('登记表写不进去');
        },
      },
    });
    const throwingTask = enqueuePull(throwing);
    successOf(await throwing.service.claimPullTask({ workerId: 'worker-a' }));
    throwing.time.tick(1_000);
    expect(throwing.service.heartbeatPullTask(throwingTask.id)).toMatchObject({ ok: true, claim_epoch: 1 });
    expect(extendCalls).toEqual([{ taskId: throwingTask.id, epoch: 1, ttlMs: DEFAULT_CLAIM_LEASE_MS + 5 * 60_000 }]);
    expect(throwing.store.getState().tasks![0].claim?.leaseUntil).toBe(throwing.time.at() + DEFAULT_CLAIM_LEASE_MS);

    // ③ 只接了签发口（没有续期口）：心跳与此前一致，照常成功。
    const issueOnly = makePullHarness({
      taskClaimCredentials: {
        issueTaskClaimCredential: (input) => ({
          token: `st_${input.taskId}.secret`,
          credentialId: 'cred-1',
          taskId: input.taskId,
          workerId: input.workerId,
          characterId: input.characterId ?? null,
          epoch: input.epoch,
          issuedAt: 0,
          expiresAt: input.ttlMs,
        }),
      },
    });
    const issueOnlyTask = enqueuePull(issueOnly);
    successOf(await issueOnly.service.claimPullTask({ workerId: 'worker-a' }));
    expect(issueOnly.service.heartbeatPullTask(issueOnlyTask.id)).toMatchObject({ ok: true });
  });

  test('F-23（REVIEW2 实测场景）：+11 分钟票已过期、租约还活着 ⇒ 带票报结局照常受理，不再 wake_ticket_invalid', async () => {
    const h = makePullHarness();
    const task = enqueuePull(h);
    const ticket = h.service.issueWakeTicket({ workerId: 'worker-a', taskHints: [task.id] });
    expect(receiptOf(await h.service.claimPullTask({ wakeTicket: ticket.secret }))).toMatchObject({
      task_id: task.id,
      claim_epoch: 1,
      identity: 'wake_ticket',
    });

    h.time.tick(11 * 60_000);
    // 票确实死了：拿它再认领（幂等窗口）⇒ wake_ticket_invalid。
    expect(await h.service.claimPullTask({ wakeTicket: ticket.secret })).toMatchObject({
      ok: false,
      code: 'wake_ticket_invalid',
    });
    // 租约还活着：心跳续得上，epoch 没动。
    expect(h.service.heartbeatPullTask(task.id)).toMatchObject({ ok: true, claim_epoch: 1 });

    expect(await h.service.completePullTask({ taskId: task.id, wakeTicket: ticket.secret, summary: '做完了' })).toMatchObject({
      ok: true,
      task_id: task.id,
      status: 'completed',
      claim_epoch: 1,
      identity: 'wake_ticket',
    });
    expect(h.store.getState().tasks![0]).toMatchObject({ id: task.id, status: 'completed', pipeline: { stage: 'delivered' } });
  });

  test('F-23：过期票留档仍要「换成的是这条任务」且「epoch 对得上」—— 换成别的任务 / 没消费过的过期票 ⇒ wake_ticket_invalid；租约过期 ⇒ claim_epoch_mismatch', async () => {
    const h = makePullHarness();
    const own = enqueuePull(h);
    const other = enqueuePull(h);
    const ticket = h.service.issueWakeTicket({ workerId: 'worker-a', taskHints: [own.id] });
    const neverUsed = h.service.issueWakeTicket({ workerId: 'worker-b', taskHints: [other.id] });
    successOf(await h.service.claimPullTask({ wakeTicket: ticket.secret }));
    h.time.tick(11 * 60_000);

    // 票换成的是 own：拿它给 other 报结局 ⇒ 无效。
    expect(await h.service.completePullTask({ taskId: other.id, wakeTicket: ticket.secret, summary: 'x' })).toMatchObject({
      ok: false,
      code: 'wake_ticket_invalid',
    });
    // 没消费过的票过期即丢：拿它报结局 ⇒ 无效。
    expect(h.service.failPullTask({ taskId: own.id, wakeTicket: neverUsed.secret, reasonCode: 'other', detail: '' })).toMatchObject({
      ok: false,
      code: 'wake_ticket_invalid',
    });
    // 与票不是同一个 worker ⇒ 无效。
    expect(h.service.failPullTask({ taskId: own.id, wakeTicket: ticket.secret, workerId: 'worker-b', reasonCode: 'other', detail: '' })).toMatchObject({
      ok: false,
      code: 'wake_ticket_invalid',
    });

    // 租约过期（epoch 1 → 2）后：票留档里的 epoch 是 1 ⇒ 对不上，拒（fencing 由票面 epoch 兜住，调用方没给 claim_epoch 也一样）。
    h.time.tick(5 * 60_000);
    expect(h.service.heartbeatPullTask(own.id)).toMatchObject({ ok: false });
    expect(h.service.failPullTask({ taskId: own.id, wakeTicket: ticket.secret, reasonCode: 'other', detail: '' })).toMatchObject({
      ok: false,
      code: 'claim_epoch_mismatch',
      status: 'running',
    });
    expect(h.store.getState().tasks!.find((entry) => entry.id === own.id)).toMatchObject({
      status: 'running',
      claim: { epoch: 2 },
    });
  });
});

describe('fencing 必选：报结局必须带对的认领 epoch（SAC FIX2 · F-04）', () => {
  /** 不带 epoch 的调用（driver 兜底身份：只自报 worker_id）。 */
  const bare = (taskId: string) => ({ taskId, workerId: 'worker-a' });

  test('不带 epoch 的旧回合被拒：worker 对、租约活着，三件结局一律 claim_epoch_mismatch，任务不动', async () => {
    const h = makePullHarness();
    const task = await claimedPull(h);

    expect(await h.service.completePullTask({ ...bare(task.id), summary: '做完了' })).toMatchObject({
      ok: false,
      code: 'claim_epoch_mismatch',
      status: 'running',
      message: expect.stringContaining('调用没带 claim_epoch'),
    });
    expect(h.service.failPullTask({ ...bare(task.id), reasonCode: 'other', detail: '' })).toMatchObject({
      ok: false,
      code: 'claim_epoch_mismatch',
    });
    expect(h.service.askPullTaskQuestion({ ...bare(task.id), question: '用哪个分支？', blocking: true })).toMatchObject({
      ok: false,
      code: 'claim_epoch_mismatch',
    });
    expect(h.store.getState().tasks![0]).toMatchObject({ id: task.id, status: 'running', pipeline: { stage: 'implementing' } });
    expect(h.taskEvents).toEqual(['task.enqueued', 'task.claimed']);

    // 带上认领回执里的 epoch ⇒ 照常受理。
    expect(await h.service.completePullTask({ ...bare(task.id), claimEpoch: 1, summary: '做完了' })).toMatchObject({
      ok: true,
      status: 'completed',
      claim_epoch: 1,
    });
  });

  test('旧 epoch 晚到的结局被拒：同一个 worker 的旧回合，带旧 epoch / 不带 epoch / 带旧票，都动不了现在这份认领', async () => {
    const h = makePullHarness();
    const task = await claimedPull(h);
    // 「过期 → 重新认领」现在没有入口：直接把认领记录换成新一份（epoch 已递增），等价于同一个 worker 重新认领。
    h.store.setState((state) => ({
      ...state,
      tasks: state.tasks!.map((entry) =>
        entry.id === task.id ? { ...entry, claim: { ...entry.claim!, epoch: 3 } } : entry,
      ),
    }));

    expect(await h.service.completePullTask({ ...bare(task.id), claimEpoch: 1, summary: '旧回合晚到的交付' })).toMatchObject({
      ok: false,
      code: 'claim_epoch_mismatch',
      message: expect.stringContaining('认领 epoch 是 3，调用给的是 1'),
    });
    expect(await h.service.completePullTask({ ...bare(task.id), summary: '旧回合、不带 epoch' })).toMatchObject({
      ok: false,
      code: 'claim_epoch_mismatch',
    });
    expect(h.store.getState().tasks![0]).toMatchObject({ id: task.id, status: 'running', claim: { epoch: 3 } });
    expect(await h.service.completePullTask({ ...bare(task.id), claimEpoch: 3, summary: '新回合的交付' })).toMatchObject({ ok: true });
  });
});

// ============================================================================
// SAC FIX2 · F-05：拉取式回合执行环 —— transport 一结束就调回合收尾（回合结束不算交付）
//   端到端走假 transport：认领 → runPullTaskRound（真的 spawn）→ transport 结束 → endPullTaskRound → 任务终态。
// ============================================================================

describe('拉取式回合：transport 一结束就收尾（SAC FIX2 · F-05）', () => {
  const message = (text: string): TransportEvent => ({ type: 'message', text });
  const done = (
    text: string,
    usage?: TransportUsage,
  ): TransportEvent => ({ type: 'done', exitCode: 0, text, sessionId: null, ...(usage !== undefined ? { usage } : {}) });
  const taskOf = (h: PullHarness, taskId: string): CharacterTask => h.store.getState().tasks!.find((entry) => entry.id === taskId)!;

  test('worker 静默退出（只吐了文本、没报结局）⇒ 任务 failed + worker_exited_without_result + attempts + 1', async () => {
    const h = makePullHarness({ scripts: [scripted(message('做了一半'))] });
    const task = await claimedPull(h);

    expect(await h.service.runPullTaskRound({ taskId: task.id })).toEqual({
      ok: true,
      task_id: task.id,
      round: {
        ok: true,
        task_id: task.id,
        status: 'failed',
        action: 'failed',
        reason: 'worker_exited_without_result',
        attempts: 2,
      },
    });
    const settled = taskOf(h, task.id);
    expect(settled.status).toBe('failed');
    expect(settled.output.startsWith('worker_exited_without_result')).toBe(true);
    expect(settled.output.endsWith('做了一半')).toBe(true);
    expect(settled.pipeline).toEqual({ stage: 'implementing', attempts: 2, lastError: 'worker_exited_without_result' });
    expect(h.taskEvents).toEqual(['task.enqueued', 'task.claimed', 'task.failed']);
    expect(h.persisted.at(-1)).toMatchObject({ id: task.id, status: 'failed' });
    // 真的跑了一轮 worker：派单信封带任务指令与【任务工作区】块；会话一次性（不复用聊天会话）。
    expect(h.calls).toHaveLength(1);
    expect(h.calls[0].kind).toBe('claude-code');
    expect(h.calls[0].options).toMatchObject({ sessionId: null });
    expect(h.calls[0].prompt).toContain(task.prompt);
    expect(h.calls[0].prompt).toContain('【任务工作区】');
  });

  test('transport 正常吐 done（回合走完）但 worker 没调 complete ⇒ 同样按失败收：回合结束不是交付', async () => {
    const h = makePullHarness({ scripts: [scripted(message('我觉得做完了'), done('我觉得做完了'))] });
    const task = await claimedPull(h);

    expect(await h.service.runPullTaskRound({ taskId: task.id })).toMatchObject({
      ok: true,
      round: { action: 'failed', reason: 'worker_exited_without_result', attempts: 2 },
    });
    expect(taskOf(h, task.id)).toMatchObject({ status: 'failed', pipeline: { stage: 'implementing', attempts: 2 } });
  });

  test('transport 出错退出 / 事件流抛错 ⇒ 两条结束路径都收尾成 failed（不留一直 running 的任务）', async () => {
    const crashed = makePullHarness({ scripts: [scripted({ type: 'error', message: '进程非 0 退出', code: 'nonzero_exit' })] });
    const crashedTask = await claimedPull(crashed);
    expect(await crashed.service.runPullTaskRound({ taskId: crashedTask.id })).toMatchObject({
      ok: true,
      round: { action: 'failed', reason: 'worker_exited_without_result', attempts: 2 },
    });
    expect(taskOf(crashed, crashedTask.id).status).toBe('failed');

    const throwing = makePullHarness({
      scripts: [
        async function* () {
          yield message('开头');
          throw new Error('事件流炸了');
        },
      ],
    });
    const thrownTask = await claimedPull(throwing);
    expect(await throwing.service.runPullTaskRound({ taskId: thrownTask.id })).toMatchObject({
      ok: true,
      round: { action: 'failed', reason: 'worker_exited_without_result', attempts: 2 },
    });
    expect(taskOf(throwing, thrownTask.id).status).toBe('failed');
  });

  test('回合里已经显式 complete 过 ⇒ 回合结束不动它：任务仍是 completed，attempts 不加', async () => {
    let h!: PullHarness;
    let taskId!: string;
    const completing: Script = async function* () {
      yield message('干完了');
      // worker 在回合里调了 stratix_task_complete（同一进程内的服务入口）。
      await h.service.completePullTask({ taskId, workerId: 'worker-a', claimEpoch: 1, summary: '登录页做完，42 条用例全过', commit: 'abc1234' });
      yield done('干完了');
    };
    h = makePullHarness({ scripts: [completing] });
    taskId = (await claimedPull(h)).id;

    expect(await h.service.runPullTaskRound({ taskId })).toEqual({
      ok: true,
      task_id: taskId,
      round: { ok: true, task_id: taskId, status: 'completed', action: 'kept', reason: 'already_settled' },
    });
    expect(taskOf(h, taskId)).toMatchObject({
      status: 'completed',
      output: '登录页做完，42 条用例全过',
      pipeline: { stage: 'delivered', attempts: 1, commit: 'abc1234' },
    });
    expect(h.taskEvents).toEqual(['task.enqueued', 'task.claimed', 'task.completed']);
    expect(h.persisted.at(-1)).toMatchObject({ id: taskId, status: 'completed' });
  });

  test('阻塞提问挂着 ⇒ 回合结束不判失败（kept / question_pending），任务还认领着；在途记录已清，下一轮起得来', async () => {
    let h!: PullHarness;
    let taskId!: string;
    const asking: Script = async function* () {
      yield message('有个问题得先问');
      h.service.askPullTaskQuestion({ taskId, workerId: 'worker-a', claimEpoch: 1, question: '登录用哪种鉴权？', blocking: true });
    };
    h = makePullHarness({ scripts: [asking] });
    taskId = (await claimedPull(h)).id;

    expect(await h.service.runPullTaskRound({ taskId })).toMatchObject({
      ok: true,
      round: { status: 'running', action: 'kept', reason: 'question_pending' },
    });
    expect(taskOf(h, taskId)).toMatchObject({ status: 'running', pipeline: { stage: 'needs_copilot', attempts: 1 } });
    expect(h.taskEvents).toEqual(['task.enqueued', 'task.claimed']);
    // 第二轮：不再是 round_in_flight（上一轮结束即清）；提问还挂着 ⇒ 仍不判失败。
    expect(await h.service.runPullTaskRound({ taskId })).toMatchObject({ ok: true, round: { action: 'kept', reason: 'question_pending' } });
    expect(h.calls).toHaveLength(2);
  });

  test('回合上报 token 用量：done 带 usage ⇒ onPullRoundUsage 收到（taskId / round=认领次数 / tokens / at）', async () => {
    const h = makePullHarness({
      scripts: [
        scripted(
          message('干着'),
          {
            type: 'done',
            exitCode: 0,
            text: '干完了',
            sessionId: null,
            usage: { input: 120, output: 40, total: 160 },
            model: 'provider/actual-done',
          },
        ),
      ],
    });
    const task = await claimedPull(h);
    // 认领即计一次 attempts（task-machine 的 claim 语义）：回合上报的 round = 回合起跑前的 attempts
    //   （上报发生在回合收尾裁决之前，收尾再 +1 —— 所以必须在起跑前捕获）。
    const attemptsAtClaim = taskOf(h, task.id).pipeline?.attempts ?? 0;

    expect(await h.service.runPullTaskRound({ taskId: task.id })).toMatchObject({
      ok: true,
      round: { action: 'failed', reason: 'worker_exited_without_result' },
    });
    // 上报口径与 wake-adapter 的 round 同源：回合起跑时点的认领次数（attempts 快照）。
    expect(h.roundUsage).toEqual([
      {
        taskId: task.id,
        round: attemptsAtClaim,
        inputTokens: 120,
        outputTokens: 40,
        model: 'provider/actual-done',
        at: expect.any(Number),
      },
    ]);
    // 不碰成本：上报里没有 costUsd（token-only 红线）。
    expect(h.roundUsage[0]).not.toHaveProperty('costUsd');
  });

  test('回合上报 token 用量：error 事件同样上报；没带 usage ⇒ 不调上报口；上报口抛错 ⇒ 回合照常收尾', async () => {
    // error 分支：带 usage 也收。
    const errored = makePullHarness({
      scripts: [scripted(
        { type: 'error', message: '上游炸了', code: 'timeout', usage: { input: 7, output: 3, total: 10 }, model: 'provider/actual-error' },
        { type: 'error', message: 'exit 1', code: 'nonzero_exit', usage: { input: 7, output: 3, total: 10 }, model: 'provider/actual-error' },
      )],
    });
    const erroredTask = await claimedPull(errored);
    const erroredAttemptsBeforeRound = taskOf(errored, erroredTask.id).pipeline?.attempts ?? 0;
    expect(await errored.service.runPullTaskRound({ taskId: erroredTask.id })).toMatchObject({
      ok: true,
      round: { action: 'failed' },
    });
    expect(errored.roundUsage).toEqual([
      { taskId: erroredTask.id, round: erroredAttemptsBeforeRound, inputTokens: 7, outputTokens: 3, model: 'provider/actual-error', at: expect.any(Number) },
    ]);

    // done 不带 usage（CLI 没给）⇒ 即使有实跑 model 也不调上报口，不制造 0 账。
    const bare = makePullHarness({
      scripts: [scripted(message('做'), {
        type: 'done', exitCode: 0, text: '做完', sessionId: null, model: 'provider/actual-without-usage',
      })],
    });
    const bareTask = await claimedPull(bare);
    expect(await bare.service.runPullTaskRound({ taskId: bareTask.id })).toMatchObject({ ok: true });
    expect(bare.roundUsage).toEqual([]);

    // 上报口抛错只记日志：回合收尾（终态落库）不受影响。
    const throwing = makePullHarness({
      scripts: [scripted(done('交付文本', { input: 5, output: 5, total: 10 }))],
      onPullRoundUsage: () => {
        throw new Error('落账口炸了');
      },
    });
    const thrownTask = await claimedPull(throwing);
    expect(await throwing.service.runPullTaskRound({ taskId: thrownTask.id })).toMatchObject({
      ok: true,
      round: { action: 'failed', reason: 'worker_exited_without_result' },
    });
    expect(taskOf(throwing, thrownTask.id).status).toBe('failed');
  });

  test('回合上报 token 用量：usage 带 cached ⇒ 上报事件带同值 cachedTokens（done 与 error 两分支同口径）', async () => {
    // done 分支：cached=80 ⇒ 上报事件 cachedTokens=80（键在、值同）。
    const doneH = makePullHarness({
      scripts: [
        scripted(
          message('干着'),
          {
            type: 'done',
            exitCode: 0,
            text: '干完了',
            sessionId: null,
            usage: { input: 120, output: 40, total: 160, cached: 80 },
            model: 'provider/actual-cached-done',
          },
        ),
      ],
    });
    const doneTask = await claimedPull(doneH);
    // 上报发生在回合收尾裁决之前：round 必须在起跑前捕获（与上面既有用例同一口径）。
    const doneAttemptsBeforeRound = taskOf(doneH, doneTask.id).pipeline?.attempts ?? 0;
    expect(await doneH.service.runPullTaskRound({ taskId: doneTask.id })).toMatchObject({ ok: true });
    expect(doneH.roundUsage).toEqual([
      {
        taskId: doneTask.id,
        round: doneAttemptsBeforeRound,
        inputTokens: 120,
        cachedTokens: 80,
        outputTokens: 40,
        model: 'provider/actual-cached-done',
        at: expect.any(Number),
      },
    ]);

    // error 分支：同口径 —— 带 cached 就带 cachedTokens。
    const errH = makePullHarness({
      scripts: [
        scripted({
          type: 'error',
          message: '上游炸了',
          code: 'timeout',
          usage: { input: 7, output: 3, total: 10, cached: 2 },
          model: 'provider/actual-cached-error',
        }),
      ],
    });
    const errTask = await claimedPull(errH);
    const errAttemptsBeforeRound = taskOf(errH, errTask.id).pipeline?.attempts ?? 0;
    expect(await errH.service.runPullTaskRound({ taskId: errTask.id })).toMatchObject({
      ok: true,
      round: { action: 'failed' },
    });
    expect(errH.roundUsage).toEqual([
      {
        taskId: errTask.id,
        round: errAttemptsBeforeRound,
        inputTokens: 7,
        cachedTokens: 2,
        outputTokens: 3,
        model: 'provider/actual-cached-error',
        at: expect.any(Number),
      },
    ]);
  });

  test('回合上报 token 用量：usage 没带 cached ⇒ 上报事件无 cachedTokens 键（不默认写 0，上报行为不变）', async () => {
    const h = makePullHarness({
      scripts: [scripted(message('干着'), done('干完了', { input: 120, output: 40, total: 160 }))],
    });
    const task = await claimedPull(h);
    const attemptsBeforeRound = taskOf(h, task.id).pipeline?.attempts ?? 0;
    expect(await h.service.runPullTaskRound({ taskId: task.id })).toMatchObject({ ok: true });
    expect(h.roundUsage).toHaveLength(1);
    // 键集与改动前逐字相同：cachedTokens 键**不存在**（不是「存在但为 0/undefined」）。
    expect(Object.keys(h.roundUsage[0])).not.toContain('cachedTokens');
    expect(h.roundUsage[0]).toEqual({
      taskId: task.id,
      round: attemptsBeforeRound,
      inputTokens: 120,
      outputTokens: 40,
      at: expect.any(Number),
    });
  });

  test('同一条任务在本进程至多一轮在途：第二轮被拒且不重复 spawn；首轮结束后在途记录清掉', async () => {
    const gate = gated([message('开头')], [done('开头')]);
    const h = makePullHarness({ scripts: [gate.script] });
    const task = await claimedPull(h);

    const first = h.service.runPullTaskRound({ taskId: task.id });
    await flush();
    expect(h.calls).toHaveLength(1);
    await expect(h.service.runPullTaskRound({ taskId: task.id })).resolves.toMatchObject({ ok: false, code: 'round_in_flight' });
    expect(h.calls).toHaveLength(1);

    gate.release();
    await expect(first).resolves.toMatchObject({ ok: true, round: { action: 'failed', attempts: 2 } });
    // 在途记录已清：再起一轮报的是「不在办」，不是「在途」。
    await expect(h.service.runPullTaskRound({ taskId: task.id })).resolves.toMatchObject({ ok: false, code: 'not_claimed' });
    expect(h.calls).toHaveLength(1);
  });

  test('起不了回合的四种：任务不存在 / 还没认领 / 带的是旧 epoch / 所挂角色没绑 kind —— 一次都不 spawn', async () => {
    const queuedHarness = makePullHarness();
    const queued = enqueuePull(queuedHarness);
    await expect(queuedHarness.service.runPullTaskRound({ taskId: 'task_nope' })).resolves.toMatchObject({ ok: false, code: 'task_not_found' });
    await expect(queuedHarness.service.runPullTaskRound({ taskId: queued.id })).resolves.toMatchObject({ ok: false, code: 'not_claimed' });
    expect(queuedHarness.calls).toHaveLength(0);

    const h = makePullHarness();
    const claimed = await claimedPull(h);
    await expect(h.service.runPullTaskRound({ taskId: claimed.id, claimEpoch: 2 })).resolves.toMatchObject({
      ok: false,
      code: 'stale_round',
      message: expect.stringContaining('认领 epoch 是 1，这一轮带的是 2'),
    });
    h.setState({ characters: [{ ...poolCharacter, agentKind: null }] });
    await expect(h.service.runPullTaskRound({ taskId: claimed.id })).resolves.toMatchObject({ ok: false, code: 'no_runtime' });
    expect(h.calls).toHaveLength(0);
    expect(taskOf(h, claimed.id)).toMatchObject({ status: 'running', claim: { epoch: 1 } });
    // 调用方给了 agentKind 就不靠角色档案：起得来，照常跑完一轮并收尾。
    await expect(h.service.runPullTaskRound({ taskId: claimed.id, agentKind: 'claude-code' })).resolves.toMatchObject({
      ok: true,
      round: { action: 'failed', attempts: 2 },
    });
    expect(h.calls).toHaveLength(1);
  });

  test('回合跑到一半任务被重新认领 ⇒ 旧回合的结束不动新认领（kept / stale_round）', async () => {
    let h!: PullHarness;
    let taskId!: string;
    const reClaimedMidway: Script = async function* () {
      yield message('旧回合还在跑');
      // 「过期 → 重新认领」现在没有入口：直接把认领记录换成新一份（epoch 已递增），等价于别的 worker 重新认领。
      h.store.setState((state) => ({
        ...state,
        tasks: state.tasks!.map((entry) =>
          entry.id === taskId ? { ...entry, claim: { ...entry.claim!, epoch: 3 } } : entry,
        ),
      }));
      yield done('旧回合还在跑');
    };
    h = makePullHarness({ scripts: [reClaimedMidway] });
    taskId = (await claimedPull(h)).id;

    expect(await h.service.runPullTaskRound({ taskId })).toMatchObject({
      ok: true,
      round: { status: 'running', action: 'kept', reason: 'stale_round' },
    });
    expect(taskOf(h, taskId)).toMatchObject({ status: 'running', claim: { epoch: 3 }, pipeline: { attempts: 1 } });
  });

  test('回合里租约到点了、还没人重新认领 ⇒ 这一轮自己收尾（起跑时的 epoch 随回合结束交出去）', async () => {
    let h!: PullHarness;
    let taskId!: string;
    const outlivesLease: Script = async function* () {
      yield message('干得慢');
      h.time.tick(60_000);
      h.service.heartbeatPullTask(taskId); // 顺带扫租约：标过期、epoch 1 → 2
      yield message('还没做完');
    };
    h = makePullHarness({ scripts: [outlivesLease] });
    const claimed = await claimedPull(h, { leaseMs: 60_000 });
    taskId = claimed.id;

    expect(await h.service.runPullTaskRound({ taskId })).toMatchObject({
      ok: true,
      round: { action: 'failed', reason: 'worker_exited_without_result', attempts: 2 },
    });
    expect(taskOf(h, taskId)).toMatchObject({ status: 'failed', pipeline: { stage: 'lease_expired', attempts: 2 } });
  });
});

// ============================================================================
// steer（S2b / mission_1796770596115_10）：竞态与托管工作区
// ============================================================================

describe('steer（S2b）：竞态与托管工作区', () => {
  test('归属已移动（assignmentHolds 期间那轮被中止）⇒ 追加指令拒收，且不写审计', async () => {
    const stuck = gated(
      [{ type: 'message', text: '做着' }],
      [{ type: 'error', code: 'aborted', message: 'aborted' }],
    );
    const audits: TaskSteerAuditEntry[] = [];
    const h = makeHarness({
      scripts: [stuck.script],
      onTaskSteer: (entry) => audits.push(entry),
    });
    const task = assign(h, '原始任务');
    await flush();

    // 归属移动：角色被锁住（assignmentHolds 成立），当前那一轮被中止 ⇒ 任务落到 failed。
    const moving = h.service.stopForAssignmentMove('ch-1');
    await flush();
    stuck.release();
    await flush();
    const moved = await moving;
    expect(moved.taskId).toBe(task.id);
    expect(h.store.getState().tasks![0]).toMatchObject({ status: 'failed' });

    // 归属已经不在这个角色身上了 ⇒ 追加指令拒收（不受理 ⇒ 没有审计、也没有续轮）。
    const outcome = await h.service.steerTask(task.id, '改成往东', 'xunji');
    expect(outcome).toMatchObject({ ok: false, code: 'not-running' });
    expect(audits).toHaveLength(0);
    expect(h.calls).toHaveLength(1);
  });

  test('同一任务的追加指令在途期间再追加 ⇒ already-steering，被拒的那条不留审计', async () => {
    const stuck = gated(
      [{ type: 'message', text: '做着' }],
      [{ type: 'error', code: 'aborted', message: 'aborted' }],
    );
    const audits: TaskSteerAuditEntry[] = [];
    const h = makeHarness({
      scripts: [stuck.script, scripted({ type: 'done', exitCode: 0, text: '续轮完成', sessionId: null })],
      onTaskSteer: (entry) => audits.push(entry),
    });
    const task = assign(h, '原始任务');
    await flush();

    expect(await h.service.steerTask(task.id, '第一条', 'xunji')).toMatchObject({ ok: true });
    expect(await h.service.steerTask(task.id, '第二条', 'xunji')).toMatchObject({ ok: false, code: 'already-steering' });
    // 审计只记**受理**的那一条（被拒的不留痕）。
    expect(audits.map((entry) => entry.instruction)).toEqual(['第一条']);

    stuck.release();
    await flush();
    expect(h.calls).toHaveLength(2);
    expect(h.store.getState().tasks![0]).toMatchObject({ status: 'completed' });
  });

  test('托管工作区续轮：首轮被中止不 settle、不走验尸门禁；续轮 completed 才 settle', async () => {
    const first = gated(
      [{ type: 'message', text: '第一轮做到一半' }],
      [{ type: 'error', code: 'aborted', message: 'aborted' }],
    );
    const second = gated(
      [{ type: 'message', text: '续轮做完了' }],
      [{ type: 'done', exitCode: 0, text: '续轮做完了', sessionId: null }],
    );
    const reviewCalls: number[] = [];
    const postMortemCalls: number[] = [];
    const settleInputs: TaskWorkspaceSettleInput[] = [];
    const prepared: TaskWorkspacePrepareInput[] = [];
    const lifecycle: TaskWorkspaceLifecycle = {
      prepare: async (input: TaskWorkspacePrepareInput): Promise<TaskWorkspaceLease> => {
        prepared.push(input);
        return {
          cwd: '/tmp/fake-worktree',
          branch: 'stratix/fake-task',
          baseCommit: 'base-commit-1',
          executionEnvironment: { dataDir: '/tmp/fake-exec/data', logDir: '/tmp/fake-exec/logs' },
          // 交付物审门（reviewDelivery）：只在**成功收尾**时走一次。
          reviewDelivery: async () => {
            reviewCalls.push(reviewCalls.length);
            return null;
          },
          // 验尸门禁（postMortem）：失败现场的后验，追加指令中止不算失败 ⇒ 不该被调用。
          postMortem: async () => {
            postMortemCalls.push(postMortemCalls.length);
            return null;
          },
          settle: async (settleInput: TaskWorkspaceSettleInput) => {
            settleInputs.push(settleInput);
            return {
              directory: '/tmp/fake-worktree',
              branch: 'stratix/fake-task',
              headCommit: 'head-commit-1',
              retained: true,
              artifactDirectory: '/tmp/fake-artifacts',
            };
          },
        };
      },
    };
    const audits: TaskSteerAuditEntry[] = [];
    const h = makeHarness({
      scripts: [first.script, second.script],
      workspaceLifecycle: lifecycle,
      cwdProvider: () => '/tmp/project-root',
      onTaskSteer: (entry) => audits.push(entry),
    });
    const task = h.manager.assignTask({
      characterId: 'ch-1',
      prompt: '重构登录模块',
      workspace: { branch: 'stratix/fake-task', retain: true },
    });
    await flush();
    expect(task).not.toBeNull();
    expect(h.store.getState().tasks![0]).toMatchObject({ status: 'running' });
    expect(prepared).toHaveLength(1);

    expect(await h.service.steerTask(task!.id, '改成往东', 'xunji')).toMatchObject({ ok: true, mode: 'restart' });
    first.release();
    await flush();

    // 首轮被追加指令中止：不 settle、不走交付物审门、任务仍是 running，续轮已起。
    expect(settleInputs).toHaveLength(0);
    expect(reviewCalls).toHaveLength(0);
    expect(postMortemCalls).toHaveLength(0);
    expect(h.store.getState().tasks![0]).toMatchObject({ status: 'running' });
    expect(h.calls).toHaveLength(2);

    second.release();
    await flush();

    // 续轮跑完 ⇒ 审门一次、settle 一次（completed），任务落到终态。
    expect(reviewCalls).toHaveLength(1);
    expect(settleInputs).toHaveLength(1);
    expect(settleInputs[0]).toMatchObject({ outcome: 'completed' });
    expect(postMortemCalls).toHaveLength(0);
    expect(h.store.getState().tasks![0]).toMatchObject({ status: 'completed' });
    expect(audits).toHaveLength(1);
  });
});

// ============================================================================
// 收尾证据完整性：内置检查与类型耦合扫追加记录（task_1797118332506_1 回归）
// ============================================================================

describe('托管工作区收尾：交付证据完整性对内置与耦合扫追加记录的判定', () => {
  const verificationCommands = ['npm run typecheck', 'npx jest src/stratix-gateway --silent', 'git diff --check'];
  const auditPath = '/tmp/fake-artifacts/task_1/gates/delivery.json';
  const verificationRecord = (command: string, exitCode = 0) => ({
    command,
    cwd: '/tmp/fake-worktree',
    exitCode,
    timedOut: false,
    durationMs: 1,
    stdout: '',
    stderr: '',
  });

  function makeReview(options: { contractRecords?: number; sweepExitCode?: number } = {}): TaskWorkspaceDeliveryReview {
    const failed = (options.sweepExitCode ?? 0) !== 0;
    const contractRecords = verificationCommands
      .slice(0, options.contractRecords ?? verificationCommands.length)
      .map((command) => verificationRecord(command));
    const whitespaceRecord = {
      ...verificationRecord('git diff --check base-commit-1..HEAD'),
      kind: 'builtin-whitespace',
    };
    const sweepRecord = {
      ...verificationRecord('npx jest src/stratix-gateway --silent', options.sweepExitCode ?? 0),
      kind: 'type-coupling-sweep',
    };
    return {
      status: failed ? 'failed' : 'passed',
      failureCode: failed ? 'verification_failed' : null,
      auditPath,
      audit: {
        version: 1,
        taskId: 'task_1',
        status: failed ? 'failed' : 'passed',
        failureCode: failed ? 'verification_failed' : null,
        baseCommit: 'base-commit-1',
        headCommit: 'head-commit-1',
        changes: ['src/app/__tests__/task-service.test.ts'],
        verificationCommands,
        verification: [...contractRecords, whitespaceRecord, sweepRecord],
        writeScope: {
          status: 'passed',
          allowedPaths: ['src/app/__tests__/task-service.test.ts'],
          forbiddenPaths: [],
          violations: [],
        },
        auditPath,
        startedAt: '2026-12-13T00:00:00.000Z',
        endedAt: '2026-12-13T00:00:01.000Z',
      },
    };
  }

  async function runWithReview(review: TaskWorkspaceDeliveryReview) {
    const settleInputs: TaskWorkspaceSettleInput[] = [];
    const lifecycle: TaskWorkspaceLifecycle = {
      prepare: async () => ({
        cwd: '/tmp/fake-worktree',
        branch: 'stratix/fake-task',
        baseCommit: 'base-commit-1',
        executionEnvironment: { dataDir: '/tmp/fake-exec/data', logDir: '/tmp/fake-exec/logs' },
        reviewDelivery: async () => review,
        settle: async (input: TaskWorkspaceSettleInput) => {
          settleInputs.push(input);
          return {
            directory: '/tmp/fake-worktree',
            branch: 'stratix/fake-task',
            headCommit: 'head-commit-1',
            retained: true,
            artifactDirectory: '/tmp/fake-artifacts/task_1',
          };
        },
      }),
    };
    const h = makeHarness({
      scripts: [scripted({ type: 'done', exitCode: 0, text: '完成', sessionId: null })],
      workspaceLifecycle: lifecycle,
      cwdProvider: () => '/tmp/project-root',
    });
    const assigned = h.manager.assignTask({
      characterId: 'ch-1',
      prompt: '补回归钉子',
      workspace: { branch: 'stratix/fake-task', retain: true },
    })!;
    await flush();
    const task = h.store.getState().tasks!.find((entry) => entry.id === assigned.id)!;
    return { task, settleInputs };
  }

  test('三条合同命令全绿 + 内置空白与耦合扫追加记录 ⇒ completed，不误判交付证据不完整', async () => {
    const { task, settleInputs } = await runWithReview(makeReview());

    expect(task.status).toBe('completed');
    expect(task.output).not.toContain('交付证据不完整');
    expect(settleInputs).toEqual([expect.objectContaining({ outcome: 'completed' })]);
  });

  test('耦合扫追加记录失败且 review 已 failed ⇒ 沿原失败救援路径收尾', async () => {
    const { task, settleInputs } = await runWithReview(makeReview({ sweepExitCode: 1 }));

    expect(task.status).toBe('failed');
    expect(task.output).toContain('交付验证失败');
    expect(task.output).toContain('exit=1');
    expect(settleInputs).toEqual([expect.objectContaining({ outcome: 'failed' })]);
  });

  test('三条合同命令只回两条非 sweep 记录 ⇒ 追加记录不能补足漏跑，仍判交付证据不完整', async () => {
    const { task } = await runWithReview(makeReview({ contractRecords: 2 }));

    expect(task.status).toBe('failed');
    expect(task.output).toContain('交付证据不完整');
  });
});

// ============================================================================
// steer(resume) 的 idle 门禁（@since task_1797232279463_33）
// ============================================================================

/**
 * 背景（真机事故 2026-12-14 14:38–15:05，task_1797229384787_24）：
 *   steer(resume) 拉起的续轮零输出 27 分钟不被 idle 看门狗收尸，任务一直 running。
 *   读源码 + journal 取证结论：
 *   ① resume 续轮**与首发轮同源**受 idle 门禁管 —— 两者都经 `executionOptionsFor(task)`
 *      （src/app/services/task-service.ts:2862）拿到同一个 `idleTimeoutMs`（本块钉住）；
 *   ② 看门狗失效的真因在**传输层的豁免判据**（沙箱形态假阳性），已由
 *      src/app/services/cli-transport/proc-activity.ts 修掉（NSpid 末位 = 1 认命名空间 init）。
 *   本块钉住服务层的终局契约：续轮判死 ⇒ 任务 failed（failureCode=idle_timeout）、
 *   车道释放、工作区保留供打捞；续轮正常输出 ⇒ 不误杀。
 * ============================================================================
 */
describe('steer(resume)：续轮与首发同等受 idle 门禁管（task_1797232279463_33）', () => {
  test('① 续轮零输出被判 idle_timeout：任务 failed（failureCode=idle_timeout）+ 车道释放', async () => {
    const stuck = gated(
      [{ type: 'session', sessionId: 'sess-idle' }, { type: 'message', text: '第一轮在做' }],
      [{ type: 'error', code: 'aborted', message: 'aborted' }]
    );
    const h = makeHarness({
      scripts: [
        stuck.script,
        scripted({ type: 'error', code: 'idle_timeout', message: '连续 180000ms 无输出，已终止进程' }),
      ],
    });
    const task = h.manager.assignTask({
      characterId: 'ch-1',
      prompt: '原始任务',
      idleTimeoutMs: 180_000,
    });
    expect(task).not.toBeNull();
    await flush();
    expect(h.store.getState().tasks![0]).toMatchObject({ status: 'running' });

    const outcome = await h.service.steerTask(task!.id, '节奏提醒', 'xunji');
    expect(outcome).toMatchObject({ ok: true, mode: 'resume' });
    stuck.release();
    await flush();

    // 续轮与首发轮拿到**同一个** idle 窗口（resume 不是豁免面）。
    expect(h.calls).toHaveLength(2);
    expect(h.calls[0].options?.idleTimeoutMs).toBe(180_000);
    expect(h.calls[1].options?.idleTimeoutMs).toBe(180_000);

    // 终局：任务判失败，死因是 idle_timeout（不是 cli_error / aborted）。
    const failed = h.store.getState().tasks![0];
    expect(failed.status).toBe('failed');
    expect(failed.output).toContain('空闲超时');
    expect(h.persisted.some((record) => record.status === 'failed')).toBe(true);

    // 车道释放：下一条能接着开跑（续轮判死不占死位）。
    const before = h.calls.length;
    assign(h, '下一条');
    await flush();
    expect(h.calls.length).toBeGreaterThan(before);
  });

  test('② 续轮正常输出不被误杀：任务 completed，全程无 failed 落库', async () => {
    const stuck = gated(
      [{ type: 'session', sessionId: 'sess-ok' }, { type: 'message', text: '第一轮在做' }],
      [{ type: 'error', code: 'aborted', message: 'aborted' }]
    );
    const h = makeHarness({
      scripts: [
        stuck.script,
        scripted(
          { type: 'message', text: '续轮做完了' },
          { type: 'done', exitCode: 0, text: '续轮做完了', sessionId: 'sess-ok' }
        ),
      ],
    });
    const task = h.manager.assignTask({
      characterId: 'ch-1',
      prompt: '原始任务',
      idleTimeoutMs: 180_000,
    });
    expect(task).not.toBeNull();
    await flush();

    await h.service.steerTask(task!.id, '改成往东', 'xunji');
    stuck.release();
    await flush();

    expect(h.calls[1].options?.idleTimeoutMs).toBe(180_000);
    expect(h.store.getState().tasks![0]).toMatchObject({ status: 'completed', output: '续轮做完了' });
    expect(h.persisted.map((record) => record.status)).not.toContain('failed');
  });
});

// ============================================================================
// 静默期可观测（@since task_1797232279463_33）
// ============================================================================

/**
 * 背景（真机事故 2026-12-14 14:38–15:05，task_1797229384787_24）：
 *   resume 续轮 27 分钟**零会话事件** ⇒ 运维在会话面分不清「worker 在干活」与「worker 挂死」，
 *   判成挂死后又补了一轮 steer（真机两次续轮，第二次 12 分钟后正常完成）。
 * 修法（服务层 + 传输层）：
 *   ① worker 有输出 ⇒ 会话面记一条「输出活动」step（节流 60s，见 OUTPUT_ACTIVITY_EVENT_INTERVAL_MS）；
 *   ② 空闲看门狗每次到点 ⇒ 会话面记一条「空闲看门狗检查」step（静默时长 / 主进程死活 /
 *      活跃子进程数 / 裁决）。
 * 本块钉住这两条在**首发轮与续轮**都落会话事件（resume 不是观测盲区）。
 */
describe('静默期可观测：输出活动 + 空闲看门狗检查落会话事件（task_1797232279463_33）', () => {
  /** 取会话面里的 step 埋点（label + detail）。 */
  const steps = (
    events: readonly SessionEvent[],
    label: string
  ): Array<{ readonly label: string; readonly detail?: string }> =>
    events.filter((event) => event.type === 'step').map((event) => event.payload).filter(
      (payload) => payload.label === label
    );

  /** 在 spawn 期间回调看门狗回执钩子（模拟传输层到点裁决）。 */
  const withIdleCheck = (
    action: 'exempt' | 'kill',
    silenceMs: number
  ): Script =>
    async function* script(record: SpawnRecord): AsyncGenerator<TransportEvent> {
      record.options?.onIdleCheck?.({
        pid: 4242,
        silenceMs,
        rootAlive: true,
        activeChildren: action === 'exempt' ? 1 : 0,
        action,
      });
      yield { type: 'message', text: 'worker 在推进' };
      yield { type: 'done', exitCode: 0, text: '干完了', sessionId: null };
    };

  test('① 短任务：会话事件序列与改动前逐字一致（既有钉子不被本改动打破）', async () => {
    const h = makeHarness({
      withSessions: true,
      scripts: [withIdleCheck('kill', 180_000)],
    });
    assign(h, '干一条活');
    await flush();

    // 「输出活动」埋点只服务于**长跑**任务（起步窗口 60s 内不记）⇒ 短任务的事件序列不变。
    expect(steps(h.sessionEvents(), '输出活动')).toHaveLength(0);
    // 看门狗回执仍然落（它只在看门狗真到点时才发生）。
    expect(steps(h.sessionEvents(), '空闲看门狗检查')).toHaveLength(1);
  });

  test('② 长跑任务：worker 持续有输出 ⇒ 会话面有「输出活动」（带累计字数）', async () => {
    const base = Date.now();
    const clock = jest.spyOn(Date, 'now').mockReturnValue(base);
    let release: () => void = () => { /* 占位 */ };
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const script: Script = async function* script(): AsyncGenerator<TransportEvent> {
      yield { type: 'message', text: 'worker 在推进' };
      await gate;
      clock.mockReturnValue(base + 120_000); // 假装又跑了两分钟
      yield { type: 'message', text: '还在推进' };
      yield { type: 'done', exitCode: 0, text: '干完了', sessionId: null };
    };
    const h = makeHarness({ withSessions: true, scripts: [script] });
    assign(h, '干一条长活');
    await flush();
    release();
    await flush();
    clock.mockRestore();

    const activity = steps(h.sessionEvents(), '输出活动');
    expect(activity.length).toBeGreaterThan(0);
    expect(activity[0]!.detail).toContain('累计输出');
  });

  test('③ 看门狗到点 ⇒ 会话面有「空闲看门狗检查」（静默时长 + 裁决）', async () => {
    const h = makeHarness({
      withSessions: true,
      scripts: [withIdleCheck('kill', 180_000)],
    });
    assign(h, '干一条活');
    await flush();

    const events = h.sessionEvents();
    const idle = steps(events, '空闲看门狗检查');
    expect(idle).toHaveLength(1);
    expect(idle[0]!.detail).toContain('静默 180000ms');
    expect(idle[0]!.detail).toContain('判死 idle_timeout');

    // 观测事件排在终态之前（会话面能看出「先有活动、后收尾」）。
    const types = events.map((event) => event.type);
    expect(types.indexOf('step')).toBeLessThan(types.lastIndexOf('completed'));
  });

  test('④ 豁免顺延的裁决也如实记（不夸大也不漏记）', async () => {
    const h = makeHarness({
      withSessions: true,
      scripts: [withIdleCheck('exempt', 120_000)],
    });
    assign(h, '干一条活');
    await flush();

    const idle = steps(h.sessionEvents(), '空闲看门狗检查');
    expect(idle).toHaveLength(1);
    expect(idle[0]!.detail).toContain('豁免顺延');
    expect(idle[0]!.detail).toContain('活跃子进程 1');
  });

  test('⑤ 续轮（resume）同样接上看门狗回执：resume 不是观测盲区', async () => {
    const stuck = gated(
      [{ type: 'session', sessionId: 'sess-obs' }, { type: 'message', text: '第一轮在做' }],
      [{ type: 'error', code: 'aborted', message: 'aborted' }]
    );
    const h = makeHarness({
      withSessions: true,
      scripts: [stuck.script, withIdleCheck('kill', 180_000)],
    });
    const task = h.manager.assignTask({
      characterId: 'ch-1',
      prompt: '原始任务',
      idleTimeoutMs: 180_000,
    });
    expect(task).not.toBeNull();
    await flush();

    await h.service.steerTask(task!.id, '节奏提醒', 'xunji');
    stuck.release();
    await flush();

    // 续轮那一轮也带了看门狗回执钩子（传输层到点时能上报）。
    expect(typeof h.calls[1].options?.onIdleCheck).toBe('function');
    expect(steps(h.sessionEvents(), '空闲看门狗检查').length).toBeGreaterThanOrEqual(1);
  });
});

/**
 * 空闲看门狗的**零产出账**（@since task_1798130490415_29 · 事故 task_1798062788683_1）。
 *
 * ============ 事故形态（2026-12-24 实证）============
 *   openclaw 型 worker 从执行起 **36 分钟零输出事件、工作区零变更**；看门狗每 240s 一拍，
 *   连续 8 拍「主进程仍活；活跃子进程 1；裁决 豁免顺延」，第 9 拍才判死 idle_timeout。
 *   ⇒ 「子进程还活着」被当成了「有人在产出」⇒ 卡死 worker 白占车道与 WIP 名额 36 分钟
 *   （违反 owner 从严令「不要让弱模型硬等到硬超时才失败」）。
 *
 * ============ 本块钉住两条 ============
 *   ① **零产出 + 活子进程 ⇒ 必判死**：连续零产出豁免连坐到顶（上限
 *      {@link IDLE_ZERO_PRODUCTION_MAX_EXEMPTIONS} = 2）后的下一次零产出豁免
 *      ⇒ 强制收尸（走既有停止链：abort ⇒ 杀整棵进程树 ⇒ exit 143），
 *      失败原因与失败码都按「空闲超时」记（既有分类码能识别 idle_timeout）；
 *   ② **有产出 ⇒ 不误伤**：豁免之间只要有产出（输出事件 / 工作区提交 / 会话事件流推进）
 *      ⇒ 连续计数归零 ⇒ 不收尸，任务照旧跑完（completed）。
 */
describe('空闲看门狗零产出账：零产出豁免连坐到顶 ⇒ 判死 idle_timeout（有产出不误伤）', () => {
  /**
   * 造一个「一直活着、只在看门狗回执里出现」的脚本。
   *
   * why 回执里带探活段（`aliveBy: 'process-tree'`）：那正是事故形态 ——
   *   探活判活来自**进程树**（子进程还活着），不是会话事件流（会话面没在长）。
   */
  const idleExemptScript = (options: {
    /** 连着报几次「豁免顺延」回执。 */
    readonly exemptions: number;
    /** 在第几次豁免**之前**吐一条产出（message）—— 有产出 ⇒ 连续计数归零。 */
    readonly produceBefore?: number;
    /** 收尾口径：'abort' = 等服务侧强制收尸；'done' = 正常跑完。 */
    readonly finish: 'abort' | 'done';
  }): Script =>
    async function* script(record: SpawnRecord): AsyncGenerator<TransportEvent> {
      const signal = record.options?.signal;
      for (let i = 0; i < options.exemptions; i++) {
        if (options.produceBefore === i) {
          yield { type: 'message', text: 'worker 在推进' };
        }
        record.options?.onIdleCheck?.({
          pid: 4242,
          silenceMs: 240_000,
          rootAlive: true,
          activeChildren: 1,
          action: 'exempt',
          liveness: {
            verdict: 'alive',
            aliveBy: 'process-tree',
            tiers: [
              {
                tier: 'process-tree',
                verdict: 'alive',
                detail: '主进程活着，名下有 1 个产出型子进程',
              },
            ],
          },
        });
      }
      if (options.finish === 'done') {
        yield { type: 'done', exitCode: 0, text: '干完了', sessionId: null };
        return;
      }
      // 等服务侧零产出账强制收尸（abort）⇒ 照既有口径吐 error{aborted}。
      await new Promise<void>((resolve) => {
        if (signal?.aborted === true) {
          resolve();
          return;
        }
        signal?.addEventListener('abort', () => resolve(), { once: true });
      });
      yield { type: 'error', code: 'aborted', message: 'aborted' };
    };

  test('① 零产出 + 活子进程：连续零产出豁免连坐到顶 ⇒ 判死（失败码 idle_timeout）', async () => {
    const h = makeHarness({
      withSessions: true,
      // 三拍零产出豁免：第 3 拍越过连坐上限（2）⇒ 强制收尸。
      scripts: [idleExemptScript({ exemptions: 3, finish: 'abort' })],
    });
    assign(h, '零产出的活子进程');
    await flush();

    expect(h.settled).toHaveLength(1);
    expect(h.settled[0]).toMatchObject({ status: 'failed' });
    // 失败码按「空闲超时」记（与看门狗自己的判死口径同名 ⇒ 既有分类码识别得到）。
    expect(h.settled[0].output).toContain('空闲超时');
    expect(taskFailureCode({ status: 'failed', output: h.settled[0].output })).toBe('idle_timeout');
    // 留证：会话面有一条「空闲看门狗强制收尸」。
    const forced = h
      .sessionEvents()
      .filter((event) => event.type === 'step')
      .map((event) => event.payload)
      .filter((payload) => payload.label === '空闲看门狗强制收尸');
    expect(forced).toHaveLength(1);
  });

  test('② 有产出的豁免不误伤：产出把连续计数归零 ⇒ 不收尸，任务照旧跑完', async () => {
    const h = makeHarness({
      withSessions: true,
      // 第 2 拍豁免之前先吐一条产出 ⇒ 连续计数归零 ⇒ 三拍都不到连坐上限。
      scripts: [idleExemptScript({ exemptions: 3, produceBefore: 1, finish: 'done' })],
    });
    assign(h, '有产出的豁免');
    await flush();

    expect(h.settled).toHaveLength(1);
    expect(h.settled[0]).toMatchObject({ status: 'completed' });
    // 没有强制收尸的留证。
    const forced = h
      .sessionEvents()
      .filter((event) => event.type === 'step')
      .map((event) => event.payload)
      .filter((payload) => payload.label === '空闲看门狗强制收尸');
    expect(forced).toHaveLength(0);
  });
});
// ============================================================================
// 孤儿收尾巡检（task_1798191876454_1 · R2 契约钉；task_1798197000441_16 补测试；
//   task_1798203737727_44 修夹具前提）：
//   - 相位读 **store 快照**（assign 返回的是派单那一刻的 queued 快照，不是开工后的 running 快照）；
//   - **回执闸要真的打开**：run 回执只认带本轮 runId 的事件 ⇒ 夹具给事件盖 runId + seq
//     （stampRunIds；与真实传输层同款，否则回执台账恒空、判死闸永远打不开）；
//   - 「孤儿态」靠**收尾炸**造（巡检那段注释里的原场景：failTask 抛错 ⇒ 派单式任务留在 running、
//     现场被 runTask 的 finally 撤下、error 回执坐实）；光喂一个 error 事件不够 ——
//     收尾成功的话任务当场翻 failed，那就不是孤儿；
//   - steer 死信面要的是「指令留在受理表、且没走到投递裁决」（结局未定）—— busy 被拒（queued）/
//     退回受理表（bounced）都是投递层**已裁决**，不属死信面。
//   夹具惯例（boot-requeue / busy 排队同款）：假定时器只拨巡检进度，微任务三件套不假化，
//   每拍 advance 后 flush 排空 fire-and-forget 协程。
// ============================================================================

/** 孤儿块统一的小巡检周期：把「宽限过了没」的等待压进 jest 预算（宽限缺省 0 = 死亡当拍即到期）。 */
const ORPHAN_SWEEP_MS = 10;

/** 孤儿结算的失败原因前缀（task-engine 契约前缀 ⇒ failureCode 反推 execution_body_lost）。 */
const ORPHAN_FAILURE_PREFIX = '执行体失联';

function makeOrphanHarness(scripts: Script[], extra: HarnessOptions = {}): Harness {
  return makeHarness({
    withSessions: true,
    scripts,
    // 回执闸（判死前提）：事件盖 runId + seq ⇒ run 回执真落台账（state=error + settledAt）。
    stampRunIds: true,
    orphanReaperSweepIntervalMs: ORPHAN_SWEEP_MS,
    orphanSettleGraceMs: 0,
    ...extra,
  });
}

/**
 * 造「孤儿态」的老桩：自然收尾炸 ⇒ 任务留 running（巡检那段注释里的原场景）。
 *
 * 分流口径：**按失败原因前缀**分 —— 巡检结算那一拍带「执行体失联」前缀（收口动作），
 * 自然收尾那一拍是 transport 失败文案（造孤儿态 ⇒ 炸）。
 */
function spyFailTask(
  h: Harness,
  options: {
    readonly settleThrows?: boolean;
    /** 前 N 次收尾抛错（第 N+1 次起放行）⇒ 造「首次收尾炸、下一拍重试成功」。 */
    readonly settleThrowsTimes?: number;
    readonly onSettle?: (reason: string) => void;
  } = {},
): { readonly settleCalls: () => number; readonly restore: () => void } {
  const original = h.manager.failTask.bind(h.manager);
  let settleCalls = 0;
  const spy = jest
    .spyOn(h.manager, 'failTask')
    .mockImplementation((taskId: string, reason: string) => {
      if (!reason.startsWith(ORPHAN_FAILURE_PREFIX)) {
        throw new Error('自然收尾炸（造孤儿态）');
      }
      settleCalls += 1;
      options.onSettle?.(reason);
      const throwsNow =
        options.settleThrows === true ||
        (options.settleThrowsTimes !== undefined && settleCalls <= options.settleThrowsTimes);
      if (throwsNow) throw new Error('巡检结算炸（下一拍重试）');
      return original(taskId, reason);
    });
  return { settleCalls: () => settleCalls, restore: () => spy.mockRestore() };
}

/** run 回执读口（service 面是可选口 ⇒ 先自证它在，再取值）。 */
function runReceiptOf(h: Harness, taskId: string): unknown {
  const read = h.service.runReceipt;
  expect(typeof read).toBe('function');
  return (read as (id: string) => unknown)(taskId);
}

/**
 * 等这一轮真的收完（现场撤下）：巡检的「本进程无现场」闸读的是 activeRuns ——
 * 收尾链（回执落账 → 收尾抛错 → runTask 的 finally 撤现场）是 fire-and-forget 的微任务链，
 * 跳数不够时巡检那拍还看得见现场 ⇒ 误判「有现场」而不收（这就是前序用例收不掉的根因）。
 * 探针用 service 的只读口 taskExecutionSite（纯读：不改状态、不发事件、不杀进程）。
 */
async function awaitRunTeardown(h: Harness, taskId: string, rounds = 400): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await flush(4);
    const task = h.store.getState().tasks!.find((entry) => entry.id === taskId);
    if (task === undefined || task.status !== 'running') return; // 任务已终态 ⇒ 现场随之没了
    if (h.service.taskExecutionSite?.(taskId) === 'gone') return; // 派单式 + 本进程无现场
  }
  // 收尾没到位 ⇒ 夹具没造出孤儿态（宁可红也不假装）。
  expect(h.service.taskExecutionSite?.(taskId)).toBe('gone');
}

/** 死信留痕读口（会话 step）：label 固定「追加指令死信」。 */
function deadLetterSteps(h: Harness) {
  return h
    .sessionEvents()
    .filter((event) => event.type === 'step')
    .map((event) => event.payload)
    .filter((payload) => payload.label === '追加指令死信');
}

/** 全链造法的前置自证：任务已翻 failed，且落库记录里 run 回执坐实 error（beginRun 观测留证）。 */
function expectOrphanSettled(h: Harness, task: CharacterTask): void {
  const failed = h.persisted.filter((record) => record.id === task.id && record.status === 'failed');
  expect(failed.length).toBeGreaterThanOrEqual(1);
  expect(failed.at(-1)?.runReceipt).toMatchObject({ state: 'error' });
}

/**
 * 钉死「巡检在但不误收」的公共断言：任务仍 running、落库链无 failed。
 * （结局读口的 null 断言只在 ⑤ 补：③/④/⑥ 的现场还在受理台账上，读它反而悬起一次裁决。）
 */
function expectNotReaped(h: Harness, task: CharacterTask): void {
  expect(h.store.getState().tasks![0]).toMatchObject({ id: task.id, status: 'running' });
  expect(h.persisted.some((record) => record.id === task.id && record.status === 'failed')).toBe(false);
}

describe('孤儿收尾巡检（回执判死 + steer 死信 + 同拍序）', () => {
  test('① 孤儿结算全链：error 回执过宽限 ⇒ failed + execution_body_lost + 回执留证', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
    try {
      // 脚本立刻吐 error 事件 ⇒ run 回执坐实死亡（state=error + settledAt）。
      const h = makeOrphanHarness([scripted({ type: 'error', code: 'nonzero_exit', message: 'CLI 崩了' })]);
      const task = assign(h, '孤儿全链');
      const fail = spyFailTask(h); // 自然收尾炸 ⇒ 造孤儿态
      await flush();
      await awaitRunTeardown(h, task.id);

      // 孤儿态自证：任务留 running（收尾炸）、现场已撤（runTask 的 finally）、回执坐实 error。
      expect(h.store.getState().tasks![0]).toMatchObject({ id: task.id, status: 'running' });
      expect(h.service.taskExecutionSite?.(task.id)).toBe('gone');
      expect(runReceiptOf(h, task.id)).toMatchObject({ state: 'error' });
      expect(fail.settleCalls()).toBe(0);

      jest.advanceTimersByTime(ORPHAN_SWEEP_MS + 5);
      await flush();

      // 巡检结算：走既有收尾链 ⇒ 任务翻 failed + 前缀落 execution_body_lost。
      expect(fail.settleCalls()).toBe(1);
      expectOrphanSettled(h, task);
      expect(h.settled).toHaveLength(1);
      expect(h.settled[0]).toMatchObject({ id: task.id, status: 'failed' });
      const failedTask = h.store.getState().tasks![0];
      expect(failedTask.output.startsWith(ORPHAN_FAILURE_PREFIX)).toBe(true);
      expect(taskFailureCode({ status: failedTask.status, output: failedTask.output })).toBe('execution_body_lost');
    } finally {
      jest.useRealTimers();
      await flush(50);
    }
  });

  test('② 宽限未过不结算：宽限 1h，巡检空转 50 拍任务仍 running、落库链无 failed', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
    try {
      const h = makeOrphanHarness([scripted({ type: 'error', code: 'nonzero_exit', message: 'CLI 崩了' })], {
        orphanSettleGraceMs: 3_600_000,
      });
      const task = assign(h, '宽限未过');
      const fail = spyFailTask(h);
      await flush();
      await awaitRunTeardown(h, task.id);
      expect(h.store.getState().tasks![0]).toMatchObject({ id: task.id, status: 'running' });
      expect(runReceiptOf(h, task.id)).toMatchObject({ state: 'error' });

      for (let i = 0; i < 50; i += 1) {
        jest.advanceTimersByTime(ORPHAN_SWEEP_MS);
        await flush();
      }

      expect(fail.settleCalls()).toBe(0); // 宽限没过 ⇒ 一次都不结算
      expectNotReaped(h, task);
      expect(h.settled).toHaveLength(0);
    } finally {
      jest.useRealTimers();
      await flush(50);
    }
  });

  test('③ 有执行现场的不误收：现场挂着、回执只到 accepted，巡检 50 拍照旧不收', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
    let stuck: ReturnType<typeof gated> | null = null;
    try {
      stuck = gated([{ type: 'message', text: '做着' }], [{ type: 'error', code: 'nonzero_exit', message: 'CLI 崩了' }]);
      const h = makeOrphanHarness([stuck.script]);
      const task = assign(h, '现场健在');
      await flush();
      // 现场还活着 ⇒ 回执只到 accepted（没坐实死亡）⇒ 判死闸不成立。
      expect(runReceiptOf(h, task.id)).toMatchObject({ state: 'accepted' });

      for (let i = 0; i < 50; i += 1) {
        jest.advanceTimersByTime(ORPHAN_SWEEP_MS);
        await flush();
      }

      expectNotReaped(h, task);
      expect(h.settled).toHaveLength(0);
    } finally {
      jest.useRealTimers();
      stuck?.release();
      await flush(50);
    }
  });

  test('④ 重启续跑标记豁免：running + restartResume 标记 + error 回执过宽限 ⇒ 不收', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
    try {
      const h = makeOrphanHarness([scripted({ type: 'error', code: 'nonzero_exit', message: 'CLI 崩了' })]);
      const task = assign(h, '重启续跑');
      const fail = spyFailTask(h);
      await flush();
      await awaitRunTeardown(h, task.id);
      // 孤儿态已成立（回执坐实 error），再补开机对账的「重启续跑」标记 ——
      //   标记读的是 store 那份快照（assign 返回的是派单时的旧对象，改它不生效）。
      expect(runReceiptOf(h, task.id)).toMatchObject({ state: 'error' });
      h.store.setState((state) => ({
        ...state,
        tasks: state.tasks!.map((entry) =>
          entry.id === task.id
            ? ({ ...entry, restartResume: { sessionId: 'sess-orphan', interruptedAt: Date.now() } } as CharacterTask)
            : entry,
        ),
      }));

      jest.advanceTimersByTime(ORPHAN_SWEEP_MS + 5);
      await flush();

      expect(fail.settleCalls()).toBe(0); // 重启续跑 ⇒ 不归本巡检收
      expectNotReaped(h, task);
      expect(h.settled).toHaveLength(0);
    } finally {
      jest.useRealTimers();
      await flush(50);
    }
  });

  test('⑤ pull 任务不误收：queued 占位角色不在判死候选里，巡检不收、结局读口照实 null', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
    try {
      const h = makePullHarness({ orphanReaperSweepIntervalMs: ORPHAN_SWEEP_MS, orphanSettleGraceMs: 0 });
      enqueuePull(h);
      await flush(50);
      expect(h.calls).toHaveLength(0); // 前置自证：泵没碰 pull 任务

      jest.advanceTimersByTime(ORPHAN_SWEEP_MS + 5);
      await flush(50);

      expect(h.settled).toHaveLength(0);
      expect(h.persisted.every((record) => record.status !== 'failed')).toBe(true);
      expect(h.store.getState().tasks![0]).toMatchObject({ status: 'queued', source: 'pull' });
      await expect(h.service.steerDeliveryOutcome(PULL_TASK_UNASSIGNED_CHARACTER_ID)).resolves.toBeNull();
    } finally {
      jest.useRealTimers();
      await flush(50);
    }
  });

  test('⑥ 停止请求在途不误收：stopTask 后无现场 + error 回执过宽限 ⇒ 留给停止链收尾', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
    let stuck: ReturnType<typeof gated> | null = null;
    try {
      stuck = gated([{ type: 'message', text: '做着' }], [{ type: 'error', code: 'aborted', message: 'aborted' }]);
      const h = makeOrphanHarness([stuck.script]);
      const task = assign(h, '停止在途');
      const fail = spyFailTask(h);
      await flush();
      // 停止受理（现场还在 ⇒ stopTask 受理成功）⇒ 停止请求在途。
      const stop = await h.service.stopTask(task.id, '巡检别越界');
      expect(stop).toMatchObject({ ok: true });
      // 放行这一轮 ⇒ 现场撤下、error 回执坐实、自然收尾炸 ⇒ 孤儿态 + 停止在途。
      stuck.release();
      await flush(100);
      await awaitRunTeardown(h, task.id);
      expect(h.store.getState().tasks![0]).toMatchObject({ id: task.id, status: 'running' });
      expect(runReceiptOf(h, task.id)).toMatchObject({ state: 'error' });

      jest.advanceTimersByTime(ORPHAN_SWEEP_MS + 5);
      await flush();

      expect(fail.settleCalls()).toBe(0); // 停止链在途 ⇒ 本巡检不越界收
      expectNotReaped(h, task);
      expect(h.settled).toHaveLength(0);
    } finally {
      jest.useRealTimers();
      stuck?.release();
      await flush(50);
    }
  });

  test('⑦ 结算炸 ⇒ 本拍留 running，下一拍重试翻 failed（fire-and-forget 的 .catch 语义）', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
    try {
      const h = makeOrphanHarness([scripted({ type: 'error', code: 'nonzero_exit', message: 'CLI 崩了' })]);
      const task = assign(h, '结算炸了');
      // settleThrows = 巡检结算这一拍也炸（自然收尾炸是造孤儿态的前提，本来就该炸）。
      const fail = spyFailTask(h, { settleThrows: true });
      await flush();
      await awaitRunTeardown(h, task.id);
      expect(h.store.getState().tasks![0]).toMatchObject({ id: task.id, status: 'running' });

      jest.advanceTimersByTime(ORPHAN_SWEEP_MS + 5);
      await flush();

      expect(fail.settleCalls()).toBe(1); // 这一拍确实试了结算
      expectNotReaped(h, task); // 炸 ⇒ 留 running
      expect(h.settled).toHaveLength(0);

      // 下一拍（桩撤掉）重试成功：孤儿候选在，判死重走一遍。
      fail.restore();
      jest.advanceTimersByTime(ORPHAN_SWEEP_MS + 5);
      await flush();
      expectOrphanSettled(h, task);
      expect(h.settled).toHaveLength(1);
      expect(h.settled[0]).toMatchObject({ status: 'failed' });
    } finally {
      jest.useRealTimers();
      await flush(50);
    }
  });

  test('⑧ steer 死信：受理表里的追加指令连 3 拍无现场 ⇒ 死信落定 + 任务落既有终态 failed（execution_body_lost）', async () => {
    jest.useFakeTimers({ now: 1234, doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
    let stuck: ReturnType<typeof gated> | null = null;
    try {
      // 这一轮以「非 aborted 的失败」收尾 ⇒ 追加指令不会被接手（留在受理表、结局未定）——
      //   这才是死信面要的局面（busy 被拒 / 退回受理表都是投递层已裁决，不属死信面）。
      stuck = gated(
        [{ type: 'session', sessionId: 'sess-a' }, { type: 'message', text: '第一轮做到一半' }],
        [{ type: 'error', code: 'nonzero_exit', message: 'CLI 崩了' }],
      );
      // 宽限 1h ⇒ 回执结算闸关着，这一拍只考死信面（回执结算单独在 ①/⑦ 钉）。
      const h = makeOrphanHarness([stuck.script], { orphanSettleGraceMs: 3_600_000 });
      const task = assign(h, '死信全链');
      const fail = spyFailTask(h);
      await flush();
      expect(await h.service.steerTask(task.id, '改成往东', 'xunji')).toMatchObject({ ok: true, mode: 'resume' });
      // 悬账自证：受理表里占着一条（再追加被 already-steering 拒）+ 结局尚未裁决（null）。
      expect(await h.service.steerTask(task.id, '再追加', 'xunji')).toMatchObject({ ok: false, code: 'already-steering' });
      await expect(h.service.steerDeliveryOutcome(task.id)).resolves.toBeNull();

      stuck.release();
      await flush(100);
      await awaitRunTeardown(h, task.id);
      // 孤儿态自证：任务留 running（收尾炸）、现场已撤、error 回执坐实。
      expect(h.store.getState().tasks![0]).toMatchObject({ id: task.id, status: 'running' });
      expect(runReceiptOf(h, task.id)).toMatchObject({ state: 'error' });

      // 连 3 拍无现场可投：逐拍推进（每拍都 flush，排队重投的退避定时器绝不积累）。
      for (let i = 0; i < ORPHAN_STEER_REDELIVERY_MAX_ATTEMPTS; i += 1) {
        jest.advanceTimersByTime(ORPHAN_SWEEP_MS);
        await flush();
      }

      const deadSteps = deadLetterSteps(h);
      expect(deadSteps).toHaveLength(1);
      expect(deadSteps[0].detail).toContain('指令来自 xunji');
      expect(deadSteps[0].detail).toContain('连续 3 拍');
      expect(deadSteps[0].detail).toContain('无执行现场可投递');
      // 死信即受理表清账 + 读口收口：不再悬账、也不再受理（无现场可投）。
      await expect(h.service.steerDeliveryOutcome(task.id)).resolves.toBeNull();
      // 死信 ⇒ 任务落**既有**终态（mission_43 R2）：不再停在 running 当僵尸
      //   （没有执行体、也没有管理出口 ⇒ 父会话撤不掉、编组挂载闸永远挡着）。
      const failedTask = h.store.getState().tasks![0];
      expect(failedTask.status).toBe('failed');
      expect(failedTask.output.startsWith(ORPHAN_FAILURE_PREFIX)).toBe(true);
      expect(taskFailureCode({ status: failedTask.status, output: failedTask.output })).toBe(
        'execution_body_lost',
      );
      // 收尾走既有失败收尾链（failTaskWithRescue ⇒ manager.failTask）：恰好一次。
      expect(fail.settleCalls()).toBe(1);
      // 终态 ⇒ 追加指令按既有清理面作废（不再是 already-steering / no-active-run）。
      expect(await h.service.steerTask(task.id, '再追加', 'xunji')).toMatchObject({
        ok: false,
        code: 'not-running',
      });
      // 死信面绝不重投指令（只 spawn 过首轮）。
      expect(h.calls).toHaveLength(1);
    } finally {
      jest.useRealTimers();
      stuck?.release();
      await flush(50);
    }
  });

  test('⑨ 同拍序：结算候选与死信同拍 ⇒ 先死信落定，再结算（failTask 桩内读证词）', async () => {
    jest.useFakeTimers({ now: 1234, doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
    let stuck: ReturnType<typeof gated> | null = null;
    try {
      stuck = gated(
        [{ type: 'session', sessionId: 'sess-a' }, { type: 'message', text: '第一轮做到一半' }],
        [{ type: 'error', code: 'nonzero_exit', message: 'CLI 崩了' }],
      );
      // 宽限 25ms：回执年龄在第 3 拍（30ms）才过宽限 ⇒ 结算候选与死信候选**同拍**
      //   （结算看「死亡时刻 + 宽限」，死信看「无现场可投」；宽限 0 会让结算落在第 1 拍 ⇒ 撞不上）。
      const h = makeOrphanHarness([stuck.script], { orphanSettleGraceMs: 25 });
      const task = assign(h, '同拍序');
      const witness: number[] = [];
      const fail = spyFailTask(h, { onSettle: () => witness.push(deadLetterSteps(h).length) });
      await flush();
      expect(await h.service.steerTask(task.id, '改成往东', 'xunji')).toMatchObject({ ok: true, mode: 'resume' });
      stuck.release();
      await flush(100);
      await awaitRunTeardown(h, task.id);
      expect(h.store.getState().tasks![0]).toMatchObject({ id: task.id, status: 'running' });
      expect(runReceiptOf(h, task.id)).toMatchObject({ state: 'error' });

      // 连 3 拍：第 3 拍同时到点（死信连 3 拍无现场 + 回执年龄过宽限）。
      for (let i = 0; i < ORPHAN_STEER_REDELIVERY_MAX_ATTEMPTS; i += 1) {
        jest.advanceTimersByTime(ORPHAN_SWEEP_MS);
        await flush();
      }

      // 证词：结算（failTask）被调时，死信 step 已在案 —— 否则即「先结算后死信」违约。
      expect(witness).toEqual([1]);
      expect(deadLetterSteps(h)).toHaveLength(1);
      expect(fail.settleCalls()).toBe(1);
      expectOrphanSettled(h, task);
      expect(h.settled).toHaveLength(1);
      expect(h.settled[0]).toMatchObject({ status: 'failed' });
    } finally {
      jest.useRealTimers();
      stuck?.release();
      await flush(50);
    }
  });

  test('⑩ timer 面：孤儿巡检常挂 1 个（叠加租约巡检基线 2）；stop 后归 0', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
    try {
      makeOrphanHarness([scripted()]);
      const stopService = harnessStops[harnessStops.length - 1]; // 与 makePullHarness 同一手取法
      // 基线 1（租约巡检常挂）+ 本巡检 1 = 2；心跳未排期（健康态不占定时器）。
      expect(jest.getTimerCount()).toBe(2);
      stopService();
      expect(jest.getTimerCount()).toBe(0);
    } finally {
      jest.useRealTimers();
      await flush(50);
    }
  });

  test('⑪ steer 台账不欠账（现场活着）：不在孤儿观察面 ⇒ 连拍也不死信、指令仍占受理表', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
    let stuck: ReturnType<typeof gated> | null = null;
    try {
      stuck = gated([{ type: 'session', sessionId: 'sess-a' }], []);
      const h = makeOrphanHarness([stuck.script], { orphanSettleGraceMs: 3_600_000 });
      const task = assign(h, '现场活着');
      await flush();
      expect(await h.service.steerTask(task.id, '改成往东', 'xunji')).toMatchObject({ ok: true });

      for (let i = 0; i < 5; i += 1) {
        jest.advanceTimersByTime(ORPHAN_SWEEP_MS);
        await flush();
      }

      expect(deadLetterSteps(h)).toHaveLength(0);
      // 指令还在受理表里（没被接手）⇒ 再追加仍被 already-steering 拒（没死信、没清账）。
      expect(await h.service.steerTask(task.id, '再追加', 'xunji')).toMatchObject({
        ok: false,
        code: 'already-steering',
      });
    } finally {
      jest.useRealTimers();
      stuck?.release();
      await flush(50);
    }
  });

  test('⑫ steer 台账不欠账（已终态）：任务终态 ⇒ 追加指令按既有清理面作废、不死信', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
    let stuck: ReturnType<typeof gated> | null = null;
    try {
      stuck = gated(
        [{ type: 'session', sessionId: 'sess-b' }],
        [{ type: 'error', code: 'nonzero_exit', message: 'CLI 崩了' }],
      );
      const h = makeOrphanHarness([stuck.script]);
      const task = assign(h, '已终态');
      await flush();
      expect(await h.service.steerTask(task.id, '改成往东', 'xunji')).toMatchObject({ ok: true });

      stuck.release();
      await flush(100);
      await awaitRunTeardown(h, task.id);
      expect(h.store.getState().tasks![0]).toMatchObject({ status: 'failed' });
      // 终态 ⇒ 受理表里的追加指令作废（既有清理面）⇒ 再追加不是 already-steering。
      expect(await h.service.steerTask(task.id, '再追加', 'xunji')).toMatchObject({
        ok: false,
        code: 'not-running',
      });

      for (let i = 0; i < 5; i += 1) {
        jest.advanceTimersByTime(ORPHAN_SWEEP_MS);
        await flush();
      }
      expect(deadLetterSteps(h)).toHaveLength(0);
    } finally {
      jest.useRealTimers();
      stuck?.release();
      await flush(50);
    }
  });

  // ==========================================================================
  // mission_43 R2（task_1798300589217_37）：死信 ⇒ 任务落既有终态。
  //   事故（task_1798292976774_8）：busy 重投 12 次耗尽 ⇒ 指令退回受理表 ⇒ 执行环随轮
  //   消失 ⇒ 死信 ⇒ **任务长期 running**（既没执行体、也没管理出口 ⇒ 僵尸）。
  //   本块钉死：死信那一刻任务必须落 failed（execution_body_lost），且不重复收尾。
  // ==========================================================================

  test('⑬ 事故全链：busy 重投耗尽 → 指令退回受理表 → 执行环消失 → 死信 → 任务落 failed（execution_body_lost）', async () => {
    jest.useFakeTimers({ now: 1234, doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
    let stuck: ReturnType<typeof gated> | null = null;
    try {
      stuck = gated(
        [{ type: 'session', sessionId: 'sess-a' }, { type: 'message', text: '第一轮做到一半' }],
        [{ type: 'error', code: 'aborted', message: 'aborted' }],
      );
      // 巡检周期放大到 60s：让「投递窗口耗尽」与「死信落定」两拍分开看
      //   （窗口耗尽本身绝不判死 —— 既有口径；死信才是收尾的那一拍）。
      const h = makeOrphanHarness(
        [
          stuck.script,
          // 工厂脚本用尽后复用最后一个 ⇒ 每次重投都再被 busy 拒 ⇒ 12 次窗口全部耗尽。
          scripted({
            type: 'error',
            code: 'nonzero_exit',
            message: 'Session already has an active Turn. Use queue send to deliver the message after it.',
          }),
        ],
        { orphanReaperSweepIntervalMs: 60_000, orphanSettleGraceMs: 3_600_000 },
      );
      const task = assign(h, 'busy 耗尽');
      await flush();
      expect(await h.service.steerTask(task.id, '改成往东', 'xunji')).toMatchObject({
        ok: true,
        mode: 'resume',
      });
      stuck.release();
      await flush(100);
      // 12 次退避（1s→8s 封顶）小步推进：每步 2s + 微任务轮转 ⇒ 每个重试定时器
      //   注册后才被下一步推到（一次推 77s 会跳过尚未注册的后续定时器）。
      for (let step = 0; step < 42; step += 1) {
        jest.advanceTimersByTime(2_000);
        await flush(50);
      }

      // ① 投递层窗口耗尽留证（既有口径：重投窗口绝不判死 ⇒ 指令退回受理表等下一拍）。
      const gaveUp = h
        .sessionEvents()
        .filter(
          (event) => event.type === 'step' && event.payload.label === '追加指令重投窗口耗尽',
        );
      expect(gaveUp.length).toBeGreaterThanOrEqual(1);
      // ② 窗口耗尽这一刻任务仍在 running（还不算死信 ⇒ 绝不判死），指令占着受理表。
      expect(h.store.getState().tasks![0]).toMatchObject({ id: task.id, status: 'running' });
      expect(await h.service.steerTask(task.id, '再追加', 'xunji')).toMatchObject({
        ok: false,
        code: 'already-steering',
      });
      expect(deadLetterSteps(h)).toHaveLength(0);

      // ③ 执行环随轮消失 ⇒ 连 3 拍无现场可投 ⇒ 死信 ⇒ 任务落既有终态 failed。
      for (let i = 0; i < ORPHAN_STEER_REDELIVERY_MAX_ATTEMPTS; i += 1) {
        jest.advanceTimersByTime(60_000);
        await flush(50);
      }
      const failedTask = h.store.getState().tasks![0];
      expect(failedTask.status).toBe('failed');
      expect(failedTask.output.startsWith(ORPHAN_FAILURE_PREFIX)).toBe(true);
      expect(taskFailureCode({ status: failedTask.status, output: failedTask.output })).toBe(
        'execution_body_lost',
      );
      expect(deadLetterSteps(h)).toHaveLength(1);
      // ④ 落库链有 failed（既有落库面 ⇒ 父会话 / 编组看得见终态，不再是 running 僵尸）。
      expect(h.persisted.some((record) => record.id === task.id && record.status === 'failed')).toBe(
        true,
      );
    } finally {
      jest.useRealTimers();
      stuck?.release();
      await flush(50);
    }
  });

  test('⑭ 已终态不重复收尾：死信收过尾 ⇒ 后续巡检不再二次收尾（终态一律拒）', async () => {
    jest.useFakeTimers({ now: 1234, doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
    let stuck: ReturnType<typeof gated> | null = null;
    try {
      stuck = gated(
        [{ type: 'session', sessionId: 'sess-a' }, { type: 'message', text: '第一轮做到一半' }],
        [{ type: 'error', code: 'nonzero_exit', message: 'CLI 崩了' }],
      );
      const h = makeOrphanHarness([stuck.script], { orphanSettleGraceMs: 3_600_000 });
      const task = assign(h, '不重复收尾');
      const fail = spyFailTask(h);
      await flush();
      expect(await h.service.steerTask(task.id, '改成往东', 'xunji')).toMatchObject({ ok: true });
      stuck.release();
      await flush(100);
      await awaitRunTeardown(h, task.id);

      // 死信那一拍收尾一次。
      for (let i = 0; i < ORPHAN_STEER_REDELIVERY_MAX_ATTEMPTS; i += 1) {
        jest.advanceTimersByTime(ORPHAN_SWEEP_MS);
        await flush();
      }
      expect(fail.settleCalls()).toBe(1);
      expect(h.store.getState().tasks![0]).toMatchObject({ id: task.id, status: 'failed' });

      // 再巡检 10 拍：已终态 ⇒ 不再死信、不再收尾（终态一律拒 ⇒ 幂等）。
      for (let i = 0; i < 10; i += 1) {
        jest.advanceTimersByTime(ORPHAN_SWEEP_MS);
        await flush();
      }
      expect(fail.settleCalls()).toBe(1);
      expect(deadLetterSteps(h)).toHaveLength(1);
      expect(h.store.getState().tasks![0]).toMatchObject({ id: task.id, status: 'failed' });
    } finally {
      jest.useRealTimers();
      stuck?.release();
      await flush(50);
    }
  });

  // ==========================================================================
  // mission_61 R3（task_1798304567922_52）：死信收尾失败不许吞掉事实。
  //   根因（R2 遗留）：死信那一拍就把受理表 / 投递结局 / 连拍台账清干净了，再去**异步**
  //   调收尾链；收尾抛错时 catch 只写一行「下一拍重试」—— 可下一拍已经没有死信事实可重试
  //   ⇒ 任务永远停在 running（僵尸：没有执行体，也没有管理出口）。
  //   父会话探针实证：/tmp/task-37-review-dead-letter-retry.log（1 failed / 259 skipped）
  //   —— 首次收尾抛错后，下一拍期望 failed、实际仍 running。
  //   本块钉死：⑮ 事实保留 + 下一拍重试收尾；⑯ 在途防重入。
  // ==========================================================================

  test('⑮ 死信收尾炸 ⇒ 事实保留 ⇒ 下一拍重试收尾 ⇒ failed / execution_body_lost（step 恰好一条、不重复落库）', async () => {
    jest.useFakeTimers({ now: 1234, doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
    let stuck: ReturnType<typeof gated> | null = null;
    try {
      stuck = gated(
        [{ type: 'session', sessionId: 'sess-a' }, { type: 'message', text: '第一轮做到一半' }],
        [{ type: 'error', code: 'nonzero_exit', message: 'CLI 崩了' }],
      );
      // 宽限 1h ⇒ 这一拍只考死信面（回执结算单独在 ①/⑦ 钉）。
      const h = makeOrphanHarness([stuck.script], { orphanSettleGraceMs: 3_600_000 });
      const task = assign(h, '死信收尾炸');
      // settleThrowsTimes=1 ⇒ 第一次收尾抛错（造「收尾炸」），第二次起放行（下一拍重试成功）。
      const fail = spyFailTask(h, { settleThrowsTimes: 1 });
      await flush();
      expect(await h.service.steerTask(task.id, '改成往东', 'xunji')).toMatchObject({ ok: true, mode: 'resume' });
      stuck.release();
      await flush(100);
      await awaitRunTeardown(h, task.id);
      expect(h.store.getState().tasks![0]).toMatchObject({ id: task.id, status: 'running' });

      // 连 3 拍无现场可投 ⇒ 第 3 拍死信落定 ⇒ 收尾发起（这一下炸了）。
      for (let i = 0; i < ORPHAN_STEER_REDELIVERY_MAX_ATTEMPTS; i += 1) {
        jest.advanceTimersByTime(ORPHAN_SWEEP_MS);
        await flush();
      }

      // ① 这一拍确实试了收尾（炸 ⇒ 任务留 running，不是终态）。
      expect(fail.settleCalls()).toBe(1);
      expect(h.store.getState().tasks![0]).toMatchObject({ id: task.id, status: 'running' });
      // ② 死信留证恰好一条（收尾失败不重复写死信留痕）。
      expect(deadLetterSteps(h)).toHaveLength(1);
      // ③ **事实保留**：追加指令仍在受理表（再追加被 already-steering 拒）⇒ 下一拍有事实可重试。
      expect(await h.service.steerTask(task.id, '再追加', 'xunji')).toMatchObject({
        ok: false,
        code: 'already-steering',
      });
      // ④ 收尾失败 ⇒ 没有终态、没有落库（不重复落库）。
      expect(h.settled).toHaveLength(0);
      expect(h.persisted.some((record) => record.id === task.id && record.status === 'failed')).toBe(false);

      // ⑤ 下一拍重试收尾 ⇒ 成功 ⇒ 任务落既有终态 failed（execution_body_lost）。
      jest.advanceTimersByTime(ORPHAN_SWEEP_MS);
      await flush();

      expect(fail.settleCalls()).toBe(2); // 炸过一次 + 重试成功一次
      const failedTask = h.store.getState().tasks![0];
      expect(failedTask.status).toBe('failed');
      expect(failedTask.output.startsWith(ORPHAN_FAILURE_PREFIX)).toBe(true);
      expect(taskFailureCode({ status: failedTask.status, output: failedTask.output })).toBe(
        'execution_body_lost',
      );
      // ⑥ 死信 step 仍恰好一条（重试不重复留证）。
      expect(deadLetterSteps(h)).toHaveLength(1);
      // ⑦ 落库 / 终态回报各一次（不重复落库）。
      expect(h.settled).toHaveLength(1);
      expect(h.settled[0]).toMatchObject({ id: task.id, status: 'failed' });
      expect(
        h.persisted.filter((record) => record.id === task.id && record.status === 'failed'),
      ).toHaveLength(1);
      // ⑧ 收尾成功后死信事实才清账（受理表清空 ⇒ 追加指令按终态口径作废）。
      expect(await h.service.steerTask(task.id, '再追加', 'xunji')).toMatchObject({
        ok: false,
        code: 'not-running',
      });
    } finally {
      jest.useRealTimers();
      stuck?.release();
      await flush(50);
    }
  });

  test('⑯ 在途防重入：同一收尾 Promise 未 settle 时再推进多拍 ⇒ 不多调 failTask、不重复 step', async () => {
    jest.useFakeTimers({ now: 1234, doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
    let stuck: ReturnType<typeof gated> | null = null;
    try {
      stuck = gated(
        [{ type: 'session', sessionId: 'sess-a' }, { type: 'message', text: '第一轮做到一半' }],
        [{ type: 'error', code: 'nonzero_exit', message: 'CLI 崩了' }],
      );
      const h = makeOrphanHarness([stuck.script], { orphanSettleGraceMs: 3_600_000 });
      const task = assign(h, '在途防重入');
      // 第一次收尾抛错（造在途窗口）；第二次起放行 ⇒ 下一拍重试能成功。
      const fail = spyFailTask(h, { settleThrowsTimes: 1 });
      await flush();
      expect(await h.service.steerTask(task.id, '改成往东', 'xunji')).toMatchObject({ ok: true, mode: 'resume' });
      stuck.release();
      await flush(100);
      await awaitRunTeardown(h, task.id);

      // 前两拍只累计连拍数（第 3 拍才死信落定）。
      for (let i = 0; i < ORPHAN_STEER_REDELIVERY_MAX_ATTEMPTS - 1; i += 1) {
        jest.advanceTimersByTime(ORPHAN_SWEEP_MS);
        await flush();
      }
      expect(deadLetterSteps(h)).toHaveLength(0);
      expect(fail.settleCalls()).toBe(0);

      // 第 3 拍：死信落定 ⇒ 收尾发起（炸）。**故意不 flush** ⇒ 收尾 Promise 还没 settle。
      jest.advanceTimersByTime(ORPHAN_SWEEP_MS);
      expect(fail.settleCalls()).toBe(1);
      expect(deadLetterSteps(h)).toHaveLength(1);

      // 收尾 Promise 未 settle 的窗口里再推进 3 拍 ⇒ 不多调 failTask、不重复 step。
      for (let i = 0; i < 3; i += 1) jest.advanceTimersByTime(ORPHAN_SWEEP_MS);
      expect(fail.settleCalls()).toBe(1);
      expect(deadLetterSteps(h)).toHaveLength(1);

      // 排空微任务 ⇒ 收尾失败回执落地（事实保留：任务仍 running、事实仍在受理表）。
      await flush();
      expect(h.store.getState().tasks![0]).toMatchObject({ id: task.id, status: 'running' });
      expect(fail.settleCalls()).toBe(1);
      expect(deadLetterSteps(h)).toHaveLength(1);
      expect(await h.service.steerTask(task.id, '再追加', 'xunji')).toMatchObject({
        ok: false,
        code: 'already-steering',
      });

      // 下一拍重试收尾（第二次起放行）⇒ 任务落终态，且只多调一次 failTask。
      jest.advanceTimersByTime(ORPHAN_SWEEP_MS);
      await flush();

      expect(fail.settleCalls()).toBe(2);
      expect(h.store.getState().tasks![0]).toMatchObject({ id: task.id, status: 'failed' });
      expect(taskFailureCode({
        status: h.store.getState().tasks![0].status,
        output: h.store.getState().tasks![0].output,
      })).toBe('execution_body_lost');
      expect(deadLetterSteps(h)).toHaveLength(1);
      expect(h.settled).toHaveLength(1);
    } finally {
      jest.useRealTimers();
      stuck?.release();
      await flush(50);
    }
  });
});

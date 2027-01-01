import {
  DELIVERY_SIZE_FAILURE_PREFIX,
  MISSION_REPORT_MISSING_FAILURE_CODE,
  MISSION_REPORT_MISSING_FAILURE_PREFIX,
  UNTRACKED_NOT_COMMITTED_FAILURE_CODE,
  UNTRACKED_NOT_COMMITTED_FAILURE_PREFIX,
  VERIFICATION_ENVIRONMENT_UNAVAILABLE_FAILURE_CODE,
  VERIFICATION_ENVIRONMENT_UNAVAILABLE_FAILURE_PREFIX,
} from './delivery-gates';
import {
  BOOT_CRASH_FAILURE_CODE,
  BOOT_CRASH_FAILURE_PREFIX,
} from './boot-crash';
import {
  PROXY_REJECTED_FAILURE_CODE,
  PROXY_REJECTED_FAILURE_PREFIX,
} from './worker-result';
import type {
  TaskDeliveryFailureCode,
  TaskDeliveryVerificationRecord,
} from './delivery-gates';
import type { TaskStatus } from './types';

export interface TaskResultWorkspace {
  readonly path: string;
  readonly branch: string;
  readonly baseCommit: string;
  readonly headCommit: string | null;
  readonly wipCommit: string | null;
}

export interface TaskResultFile {
  readonly path: string;
  readonly added: number | null;
  readonly removed: number | null;
}

export interface TaskResultChanges {
  readonly files: readonly TaskResultFile[];
  readonly untracked: readonly string[];
}

export interface TaskResultVerification {
  readonly command: string | null;
  readonly exitCode: number | null;
  readonly passed: number | null;
  readonly failed: number | null;
  readonly skipped: number | null;
  readonly logPath: string | null;
}

export interface TaskResultTiming {
  readonly queuedAt: number | null;
  readonly startedAt: number | null;
  readonly completedAt: number | null;
  readonly durationMs: number | null;
}

function trustedTimestamp(value: number | null | undefined, now: number): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= now
    ? value
    : null;
}

/** 只投影 Stratix 任务记录的时间；worker 输出不是输入，也不能覆盖这些字段。 */
export function taskResultTiming(record: {
  readonly createdAt?: number | null;
  readonly startedAt?: number | null;
  readonly endedAt?: number | null;
}, now = Date.now()): TaskResultTiming {
  const referenceNow = Number.isSafeInteger(now) && now >= 0 ? now : 0;
  const queuedAt = trustedTimestamp(record.createdAt, referenceNow);
  const startedAt = trustedTimestamp(record.startedAt, referenceNow);
  const completedAt = trustedTimestamp(record.endedAt, referenceNow);
  return {
    queuedAt,
    startedAt,
    completedAt,
    durationMs: startedAt !== null && completedAt !== null && completedAt >= startedAt
      ? completedAt - startedAt
      : null,
  };
}

export interface TaskResultArtifacts {
  readonly reportPath: string | null;
  readonly rescueDir: string | null;
  readonly diffPath: string | null;
  readonly sessionLogPath: string | null;
}

export interface TaskResultWriteScope {
  readonly status: 'passed' | 'failed';
  readonly allowedPaths: readonly string[];
  readonly forbiddenPaths: readonly string[];
  readonly violations: readonly string[];
  readonly auditPath: string;
}

export interface TaskResultG2 {
  readonly status: 'passed' | 'failed';
  readonly failureCode: TaskDeliveryFailureCode | null;
  readonly baseCommit: string;
  readonly headCommit: string;
  readonly changes: readonly string[];
  readonly verification: readonly TaskDeliveryVerificationRecord[];
  readonly auditPath: string;
}

export interface TaskResultSegment {
  readonly source: 'atlas_dispatch' | 'joint_debug';
  readonly requestId: string;
  readonly segmentId: string;
  readonly instanceId: string | null;
  readonly characterId: string | null;
  readonly taskId: string | null;
  readonly status: string;
  readonly summary: string;
  readonly dependsOnTaskId: string | null;
}

export interface TaskBlockedBy {
  readonly taskId: string;
  readonly status: TaskStatus;
  readonly summary: string;
}

/**
 * 信封的外链回填（@since task_1798285067365_129 · 演示 M1-C）。
 *
 * why 单独一个对象而不是拍平在信封上：外链是一类可继续扩充的字段（pr 之后还可能有
 *   issue / review），对象能整键缺席 —— 旧信封（无 links 键）的解析与序列化形状
 *   **逐字段不变**（本单硬要求），拍平字段做不到「整键缺席」。
 */
export interface TaskResultLinks {
  /** PR URL（http/https，写入入口 `stratix_task_attach_link` 保证合法）；读口见 {@link taskResultPrUrl}。 */
  readonly pr?: string;
}

export interface TaskResultEnvelope<TEvaluation = unknown> {
  readonly taskId: string;
  readonly characterId: string;
  readonly instanceId: string | null;
  readonly driver: string | null;
  readonly status: TaskStatus;
  readonly failureCode: string | null;
  /** 失败死因摘要；Node 结果投影恒带，手工信封夹具可缺省。 */
  readonly reason?: string | null;
  readonly changedFileCount?: number;
  readonly allowEmptyDelivery?: boolean;
  /** 可信任务时间；Node 结果投影恒带，手工信封夹具可缺省。 */
  readonly timing?: TaskResultTiming;
  readonly workspace: TaskResultWorkspace | null;
  readonly changes: TaskResultChanges;
  readonly verification: TaskResultVerification;
  readonly writeScope?: TaskResultWriteScope | null;
  readonly g2?: TaskResultG2 | null;
  /**
   * 外链回填（@since task_1798285067365_129 · 演示 M1-C）：交付回填的外部链接（见
   *   {@link TaskResultLinks}，至少 `pr`）。
   *
   * why 可选且缺省缺位：旧信封（无 links）解析逐字段不变是**硬要求** —— 不读该键的
   *   既有消费方行为零变化；只有 `stratix_task_attach_link` 回填过的任务才带这一键。
   */
  readonly links?: TaskResultLinks | null;
  readonly artifacts: TaskResultArtifacts;
  /**
   * 写域外**未跟踪**文件单列（@since task_1797829760952_20；@since task_1798636931699_8
   *   升级为「悬空实现」事实面）。
   *
   * 语义：收尾那一刻**没进任何提交**的合同外文件（只躺在任务工作区里 ⇒ 交付头里没有
   *   它们 ⇒ 那部分实现**从未并回基线**）。
   *
   * why 提到**信封基型**（此前只在 app 侧的扩展型上）：未并回交付清单（gateway 侧）
   *   也要读它 —— 只看「交付头在不在血统上」会把这类交付整条判成「已并回」⇒ 清单漏掉
   *   实际未并回的实现（真机实证 unmerged=0，而实现全在工作区没进提交）。
   *
   * 形状不变纪律：**仅非空时**带这个键（老信封 / 无悬空实现的交付都不带 ⇒ 消费方逐字段
   *   兼容断言零回归）。
   */
  readonly outOfScopeUntracked?: readonly string[];
  /** 合同允许但未进提交的文件；来自既有 G2 审计，仅在非空时携带。 */
  readonly untrackedNotCommitted?: readonly string[];
  readonly dependsOn: readonly string[];
  readonly blockedBy: TaskBlockedBy | null;
  readonly segments: readonly TaskResultSegment[];
  readonly evaluation?: TEvaluation | null;
  /**
   * 目标标题（@since task_267）：服务端从库行的需求全文按 deriveGoalTitle 推导；读不到为 null。
   *
   * why 带上它：任务看板此前只能读 WorldState 里的任务元数据，而那是有界快照 ——
   *   超出范围的已完成任务在看板上标题退化成 taskId、时间显示「未记录」。
   */
  readonly goalTitle?: string | null;
  /** 起止时间（ms 时间戳，@since task_267）：来自库行；读不到如实为 null。 */
  readonly createdAt?: number | null;
  readonly startedAt?: number | null;
  readonly endedAt?: number | null;
  /**
   * 需求全文（@since task_267）：**只有单条读口带**，批量视图不带（列表体积不膨胀）。
   *
   * why 单独一口：需求全文可能很长，批量视图逐条带上会让列表体积无谓膨胀；
   *   真正要读全文的地方（卡片详情）走单条读口。
   */
  readonly goalPrompt?: string | null;
}

/**
 * 工作区创建失败（**基础设施相位**）的分类码（@since task_1797096446632_29）。
 *
 * why 单列一个常量：这条码被三处读 —— ① result.ts 的前缀表（人话 → 码）；
 *   ② mission-machine.ts 的编组处置判定（hold = 不连带 cancel）；
 *   ③ app 侧 task-service 的收尾分流。三处共用同一份定义，不各写一个字面量。
 */
export const WORKSPACE_UNAVAILABLE_FAILURE_CODE = 'workspace_unavailable';

/**
 * CLI 拉起失败（**基础设施相位**）的分类码（@since task_1797691693486_44）。
 *
 * why 单列一个常量：这条码被两处读 —— ① result.ts 的前缀表（人话 → 码）；
 *   ② mission-machine.ts 的编组处置判定（hold = 不连带 cancel）。两处共用同一份定义，
 *   不各写一个字面量。
 *
 * what 归基础设施相位：CLI **压根没起来**（binary 缺失 / 无权限 / 车道环境起不来 /
 *   native-preflight 在拉起前拦下）⇒ worker 一步没跑 ⇒ 归因不是「这单做砸了」，
 *   是**车道**起不来 ⇒ 编组任务**不连带 cancel**（判据见 mission-machine.ts 的
 *   `missionDispositionForTaskFailure`），可对同一编组任务重派。
 */
export const SPAWN_FAILED_FAILURE_CODE = 'spawn_failed';

/** 挂单任务相对基线没有非空合并 diff 时的失败分类码。 */
export const ZERO_CHANGE_FAILURE_CODE = 'zero_change';
export const ZERO_CHANGE_FAILURE_PREFIX = '零改动交付';

/** worker 正常结束回合，但只有自动 WIP、没有 worker 提交与报告时的任务级失败分类码。 */
export const TURN_ENDED_WITHOUT_DELIVERY_FAILURE_CODE = 'turn_ended_without_delivery';
export const TURN_ENDED_WITHOUT_DELIVERY_FAILURE_PREFIX = '回合提前结束';

/** 开机对账确认任务无法续接或交还队列时的任务级失败分类码。 */
export const RESTART_RECONCILED_FAILURE_CODE = 'reconciled_after_restart';
export const RESTART_RECONCILED_FAILURE_PREFIX = '重启对账判死';

/**
 * 孤儿收尾（执行体没了）的任务级失败分类码（@since task_1797792082052_2）。
 *
 * what：worker 进程死亡后任务由对账 / 受控取消落 failed 时的分类码。
 * why 单列一码：它既不是「这单做砸了」（`task_failed`），也不是「车道压根没起来」
 *   （`spawn_failed`）—— 是「活儿干到一半，执行体没了」⇒ 归因是执行体，
 *   编组任务**不连带烧掉**（留在原相位，可重派；判据见 mission-machine.ts 的
 *   `missionDispositionForTaskFailure`）。
 * where：前缀常量与本码同处 result.ts（失败码词表的唯一出处；前缀表靠首句前缀反推码）——
 *   orphan-execution.ts（收尾语义）反过来 import 本文件 ⇒ 包内无环
 *   （orphan-execution → result → delivery-gates/worker-result，result 不回头 import 它）。
 */
export const ORPHAN_EXECUTION_FAILURE_CODE = 'execution_body_lost';

/**
 * 孤儿收尾的失败原因前缀（**契约**：首句前缀 ⇒ `taskFailureCode` 反推出上面的码）。
 *
 * why 前缀不与既有前缀互为前缀（「执行体失联」vs「执行超时」：第三个字就分岔）——
 *   `taskFailureCode` 的前缀表按串首匹配，前缀互扰会判错死因。
 */
export const ORPHAN_EXECUTION_FAILURE_PREFIX = '执行体失联';

/**
 * 合同墙钟到点的失败分类码（@since task_1797796927240_3）。
 *
 * what：**driver 自己的墙钟**到点把任务截断（SpawnOptions.timeoutMs / timeoutDeadlineAt，
 *   含 adapter 看门狗取严后的那一拍）⇒ 失败原因前缀「墙钟超时：」⇒ 落本码。
 * why 与既有 `timeout` 分开：transport 词表（TaskTransportErrorCode）是引擎包与 app 传输实现
 *   的**镜像契约**（成员逐字相同 + 穷举映射 + 词表钉死断言），往里加成员会跨层传导
 *   （R1 教训先例，见 cli-transport-response-schema-p0.test.ts 文件头）——
 *   而「合同墙钟到点」与「CLI 上游调用超时」是两个不同的死因：
 *   前者是**预算用完**（配置 3600s 就活了 3600s），后者是**上游不干活**（120s 无输出）。
 *   ⇒ 走 marker-field 设计（先例：ADAPTER_CAPABILITY_UNSUPPORTED_CODE / PROXY_REJECTED）：
 *   前缀 ⇒ 码判据照旧（taskFailureCode 靠 output 首句前缀反推），运行码面一个字不改。
 */
export const WALL_CLOCK_TIMEOUT_FAILURE_CODE = 'wall_clock_timeout';

/** {@link WALL_CLOCK_TIMEOUT_FAILURE_CODE} 的人话前缀（**契约**：首句前缀 ⇒ 上面的码）。 */
export const WALL_CLOCK_TIMEOUT_FAILURE_PREFIX = '墙钟超时';

/**
 * 失败任务 → 失败分类码（**分类码**，不是任务相位；相位词表不变）。
 *
 * why 靠 output 的人话前缀判定：失败原因文本是各写入方的人话，前缀表把「人话」映射成
 *   机器可辨的码（下游分流用）。**前缀即判据** —— 写入方只要在 output 头部放对前缀，
 *   分类码就自动对；没放对 ⇒ 落成泛化的 task_failed。
 * why 顺序安全：匹配锚定在串首（startsWith），且表内任一前缀都不是另一个的前缀
 *   ⇒ 表内次序不影响判定结果；新前缀只与既有前缀**互不为前缀**即可安全加入。
 */
export function taskFailureCode(record: {
  readonly status: TaskStatus;
  readonly output: string;
}): string | null {
  if (record.status === 'cancelled') return 'cancelled';
  if (record.status !== 'failed') return null;
  const output = record.output;
  const prefixes: readonly [string, string][] = [
    [ZERO_CHANGE_FAILURE_PREFIX, ZERO_CHANGE_FAILURE_CODE],
    [TURN_ENDED_WITHOUT_DELIVERY_FAILURE_PREFIX, TURN_ENDED_WITHOUT_DELIVERY_FAILURE_CODE],
    [RESTART_RECONCILED_FAILURE_PREFIX, RESTART_RECONCILED_FAILURE_CODE],
    // 「执行体失联」= worker 进程死亡后的孤儿收尾（@since task_1797792082052_2）：
    //   执行体（那一轮执行）没了，任务不再永 running —— 归因是「执行体没了」，
    //   不是「这单做砸了」，也不是「车道压根没起来」（那是 spawn_failed）。
    //   前缀由 orphan-execution.ts 的 ORPHAN_EXECUTION_FAILURE_PREFIX 统一给出；
    //   与表内其余前缀互不为前缀（「执行体失联」vs「执行超时」第三个字就分岔）⇒ 顺序不影响判定。
    [ORPHAN_EXECUTION_FAILURE_PREFIX, ORPHAN_EXECUTION_FAILURE_CODE],
    // 「父会话拒收」= 代位拒收（@since task_1797772843838_10 · 拒收路径落地）：
    //   交付网关验证跑完、任务已 completed，父会话（非活跃 driver 的外部会话身份）
    //   经 stratix_task_reject 拒收这条交付 —— 门禁与验证本身没红，红的是复核意见
    //   ⇒ 单开一码，不混进 verification_failed（那是门禁自己红的口径）。
    //   前缀由 worker-result.ts 的 PROXY_REJECTED_FAILURE_PREFIX 统一给出。
    [PROXY_REJECTED_FAILURE_PREFIX, PROXY_REJECTED_FAILURE_CODE],
    ['写范围越界', 'write_scope_violation'],
    // 「交付体积超限」= G2 体积守卫拒收（@since task_1797390045006_1 · 事故 GH001）：
    //   前缀由 DELIVERY_SIZE_FAILURE_PREFIX 统一给出（delivery-gates.ts）。
    [DELIVERY_SIZE_FAILURE_PREFIX, 'size_limit_exceeded'],
    ['交付验证失败', 'verification_failed'],
    // 「验收环境不齐」= G2 交付门禁的**验收现场没备齐**（@since task_1798239073346_14 · 单 A）：
    //   world 路径探不到 + dev 回退物化补不上 ⇒ 门禁判不了 ⇒ **不**落 verification_failed
    //   （环境缺口不是 worker 的错 ⇒ 落红就是误杀健康交付；真机 S3：任务 worktree 天生没有
    //   dev 回退物化的 World 面 ⇒ 裸 `npx jest tests/asset-pipeline` 三套件 11 例红）。
    //   前缀由 delivery-gates.ts 的 VERIFICATION_ENVIRONMENT_UNAVAILABLE_FAILURE_PREFIX 统一给出。
    //   顺序安全：匹配锚定在串首且带「：」，本前缀与表内其余前缀**互不为前缀**
    //   （既有没有以「验」开头的前缀，本前缀也不是任何既有前缀的前缀）⇒ 表内次序不影响判定。
    [VERIFICATION_ENVIRONMENT_UNAVAILABLE_FAILURE_PREFIX, VERIFICATION_ENVIRONMENT_UNAVAILABLE_FAILURE_CODE],
    // 「缺战报」= 编组合同 deliverables 声明了战报（reports/weak-model/task_<本任务id>.md 形态）
    //   而 G2 交付审计的改动清单里没有它（@since task_1798366969699_57 · 交付门禁治本）：
    //   判定本体在 delivery-gates.ts 的 missingDeclaredMissionReport，任务收尾层只负责在
    //   失败原因串首放对前缀（前缀即判据）。顺序安全：匹配锚定在串首且带「：」，
    //   本前缀与表内其余前缀**互不为前缀**（既有没有以「缺」开头的前缀，本前缀也不是
    //   任何既有前缀的前缀）⇒ 表内次序不影响判定。
    [MISSION_REPORT_MISSING_FAILURE_PREFIX, MISSION_REPORT_MISSING_FAILURE_CODE],
    // 「交付存在未提交实现」= 交付工作区里还有没进任何提交的**合同内**文件
    //   （@since task_1798636931699_8 · 事故 task_1798591671078_5）：写范围没破，
    //   破的是「交付必须真把货带进提交」—— 不带 ⇒ completed 空壳（登记的 head 里没有实现）。
    //   前缀由 delivery-gates.ts 的 UNTRACKED_NOT_COMMITTED_FAILURE_PREFIX 统一给出。
    //   顺序安全：匹配锚定在串首且带「：」，本前缀与表内其余前缀**互不为前缀**
    //   （既有没有以「交付存在」开头的前缀，本前缀也不是任何既有前缀的前缀）⇒ 次序不影响判定。
    [UNTRACKED_NOT_COMMITTED_FAILURE_PREFIX, UNTRACKED_NOT_COMMITTED_FAILURE_CODE],
    ['交付证据不完整', 'delivery_evidence_incomplete'],
    ['空闲超时', 'idle_timeout'],
    ['输出预算耗尽', 'output_budget_exceeded'],
    // 「CLI 拉起失败」前缀 = **基础设施相位**失败（@since task_1797691693486_44）：
    //   CLI 压根没起来 ⇒ worker 一步没跑 ⇒ 车道/环境问题，不是这单做砸了
    //   ⇒ 编组任务**不连带 cancel**（判据见 mission-machine.ts 的 missionDispositionForTaskFailure）。
    //   判定结果与既有逐字一致（仍是 spawn_failed）；只是码的字面量改引常量，不再散落两份。
    ['CLI 拉起失败', SPAWN_FAILED_FAILURE_CODE],
    // 「CLI 启动崩溃」= **启动期崩溃**（@since task_1797981097760_21）：
    //   进程起来了、但在首个输出事件前自己死了（非限流、无外部信号）—— 与「CLI 拉起失败」
    //   （spawn_failed：压根没起来）人话对照：拉起失败 = 车道没把进程生出来，
    //   启动崩溃 = 进程生出来又自己死了。重试/改道发生在置 failed **之前**（app 侧执行环），
    //   这里只负责把耗尽后的终态失败原因判成 boot_crash 码。
    //   顺序安全：与表内其余「CLI …」前缀第五个字即分岔（启/拉/异/报/触），互不为前缀。
    [BOOT_CRASH_FAILURE_PREFIX, BOOT_CRASH_FAILURE_CODE],
    // 「隔离工作区创建失败」前缀 = **基础设施相位**失败（@since task_1797096446632_29）：
    //   工作区（git worktree）建不出来 —— 分支已被占用 / 基点不可达 / 目录不可写。
    //   why 单列一档：那不是 worker 干砸了，是干活的地方没腾出来 ⇒ 编组任务**不连带 cancel**
    //   （判据见 mission-machine.ts 的 missionDispositionForTaskFailure）。
    //   顺序安全：匹配锚定在串首且带「：」，本前缀与表内其余前缀**互不为前缀**
    //   （「隔离工作区创建失败」既不是别的前缀、别的也不是它的前缀）⇒ 表内次序不影响判定。
    ['隔离工作区创建失败', WORKSPACE_UNAVAILABLE_FAILURE_CODE],
    ['执行超时', 'timeout'],
    // 「墙钟超时：」= **合同墙钟到点**（@since task_1797796927240_3）——
    //   既有「执行超时」前缀收窄为「CLI 上游调用超时」（上游自报，码仍 timeout）；
    //   driver 自己的墙钟预算用完改落新码 wall_clock_timeout（前缀由本文件统一给出）。
    //   顺序安全：与「执行超时」第三个字就分岔（执/墙），互不为前缀 ⇒ 判定不受次序影响。
    [WALL_CLOCK_TIMEOUT_FAILURE_PREFIX, WALL_CLOCK_TIMEOUT_FAILURE_CODE],
    ['CLI 异常退出', 'nonzero_exit'],
    ['CLI 报错', 'cli_error'],
    ['CLI 触发上游限流', 'rate_limited'],
    // 「重启中断：」前缀 = 开机对账把 running 行落成 failed 时的中断原因（@since task_1797093090600_11 · S1）。
    // why 挨着「已中断」放：两者都是「人话可辨的中断码」——「已中断」= 人工停止（既有 aborted 口径不动），
    //   「重启中断」= 网关重启打断（新增分类码）；相邻放便于对照，且顺序**不影响**判定
    //   （匹配锚定串首 + 两个前缀互不为前缀）。
    ['重启中断', 'restart_interrupted'],
    ['已中断', 'aborted'],
  ];
  for (const [label, code] of prefixes) {
    if (output.startsWith(`${label}：`)) return code;
  }
  if (output.includes('未绑定 CLI agent')) return 'character_unbound';
  if (output.includes('CLI 未安装')) return 'agent_not_installed';
  if (output.includes('未找到该角色的档案')) return 'unknown_character';
  if (output.includes('当前离线')) return 'character_offline';
  if (output === '计划被驳回') return 'rejected';
  return 'task_failed';
}

function total(matches: Iterable<RegExpMatchArray>, index = 1): number | null {
  let found = false;
  let sum = 0;
  for (const match of matches) {
    const value = Number(match[index]);
    if (!Number.isSafeInteger(value)) continue;
    found = true;
    sum += value;
  }
  return found ? sum : null;
}

const JEST_TESTS_SUMMARY_LINE = /^[^\S\n]*Tests:[^\n]*$/gm;
const JEST_SUMMARY_HAS_COUNTS = /\b\d+\s+(?:passed|failed|skipped|pending)\b/i;

export function taskVerificationCounts(
  text: string,
): Pick<TaskResultVerification, 'passed' | 'failed' | 'skipped'> {
  const matchesIn = (source: string, word: string): RegExpMatchArray[] => [
    ...source.matchAll(new RegExp(`\\b(\\d+)\\s+${word}\\b`, 'gi')),
  ];
  // 同一条 Jest 日志里 `Test Suites:` 与 `Tests:` 都含 "N passed"，把套件数无差别求和会把
  // 套件数混进用例数（真实事故：59+833=892）。只要出现带计数的 Jest `Tests:` 汇总行，
  // passed/failed/skipped 就只从该行投影；多条汇总行（多次运行拼接的日志）取最后一条。
  const summaryLine = [...text.matchAll(JEST_TESTS_SUMMARY_LINE)]
    .map((match) => match[0])
    .filter((line) => JEST_SUMMARY_HAS_COUNTS.test(line))
    .pop();
  const source = summaryLine ?? text;
  return {
    passed: total(matchesIn(source, 'passed')),
    failed: total(matchesIn(source, 'failed')),
    skipped: total(matchesIn(source, '(?:skipped|pending)')),
  };
}

export const EMPTY_TASK_RESULT_CHANGES: TaskResultChanges = { files: [], untracked: [] };

/**
 * 回填 URL 的合法性判定（@since task_1798285067365_129 · 演示 M1-C，纯函数）。
 *
 * why 判据放引擎：MCP 工具（stratix_task_attach_link）与读侧（战报卡等）要认**同一份**
 *   「什么算合法外链」；引擎是两边的共同依赖，判定写这里就只有一份。
 * 口径：trim 后非空、可被 `new URL` 解析、协议恰为 http/https（ftp / file / javascript
 *   等一律不收）。通过 ⇒ 返回 trim 后的原串（不改写）；不合法 ⇒ null（调用方据此拒收）。
 */
export function normalizeTaskLinkUrl(raw: string): string | null {
  const candidate = raw.trim();
  if (candidate === '') return null;
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  return candidate;
}

/**
 * 信封里回填的 PR URL 读口（@since task_1798285067365_129 · 演示 M1-C）。
 *
 * why 独立读口而不是消费方各自开袋：合法性由写入入口（stratix_task_attach_link）保证，
 *   读口只做「有就原样给、没有就 null」的如实投影 —— 旧信封（无 links）、links 为 null、
 *   空对象、pr 空串 / 纯空白都按「没有」处理（返回 null），**不编造回落值**（不回落分支号）。
 */
export function taskResultPrUrl(envelope: Pick<TaskResultEnvelope, 'links'>): string | null {
  const pr = envelope.links?.pr;
  return normalizeTaskLinkUrl(pr ?? '') ?? null;
}

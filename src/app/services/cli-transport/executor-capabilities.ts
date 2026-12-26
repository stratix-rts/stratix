/**
 * 文件职责：**执行体探针能力声明**（@since task_1798259250707_30）——
 *   逐家声明三格探针判定（活体旁支提问 canSteer / 死后会话读取 canReadSession /
 *   产出证据之外的探活信号 canProbe）与会话读口形状（sessionRef + sessionTail.format）。
 *
 * ============ 形状来源 ============
 *   接入协议草案：reports/design/executor-capability-matrix.md §2.1（三格枚举 + 六执行体实测表）
 *   与 §2.4（标准化接入协议草案 T2「能力声明」/ T3「adapter 配置」两段）。
 *   本文件把那张**已公布**的实测表钉进代码：逐格抄成常量，不另造口径。
 *
 * ============ 为什么是「另起一份声明」而不是往 AdapterManifest.capabilities 里塞 ============
 *   草案 §2.4 T3 写的是「在现有 manifest 里加 capabilities 字段」；但仓内
 *   {@link AdapterManifest}.capabilities **已经占了这个名字**，且语义不同：
 *   - 仓内那份 = 能力证据六维（machineEvents / finalStructuredOutput / session / …），
 *     证据状态词表五值：verified / documented / unknown / unsupported / blocked；
 *   - 草案这份 = 探针三格判定，词表三值：yes / partial / no。
 *   两套词表同名不同义 ⇒ 硬塞进同一个字段会把两套语义搅成一锅（读的人分不清
 *   「canProbe=yes」与「machineEvents=verified」是不是一件事）。
 *   ⇒ 本单按草案的**形状**另起声明文件，**不改 AdapterManifest 形状**
 *   （仓内 manifest 形状有固定键断言：src/app/__tests__/cli-transport-manifest.test.ts）。
 *   投影入口（把本声明并进 manifest）留给后续单 —— 本单只交付「声明 + 守卫」。
 *
 * ============ 与草案原文的关系（不漂移）============
 *   1. 本文件的每格判定 = 草案 §2.1 实测表的逐格抄写（**实测结论**，不是期望）；
 *   2. 契约测试 src/app/services/cli-transport/__tests__/executor-capability-contract.test.ts
 *      **逐格对照草案原文** ⇒ 草案改了代码没改 / 代码改了草案没改，都红；
 *   3. 草案 §2.1 只盖六执行体 ⇒ 本仓探测器支持的其他 kind 走**具名排除名单**
 *      （EXECUTOR_PROBE_CAPABILITY_EXCLUSIONS），每条都有理由 —— 不许沉默缺席。
 *
 * ============ 探针判定词表 ProbeVerdict：转发，不在本文件定义（2026-12-26 更新，task_1798265281809_66）============
 *   单一事实源 = core 层 src/core/session/executor-capabilities.ts（core 先于 app：那份 11:08 落地，
 *   本文件 12:47 才写）。本文件对它只做两件事：`import type` 供本文件的声明表使用；
 *   `export type { ProbeVerdict } from` 原样转发 —— 消费方继续从本模块取名，import 面零改动。
 *   更新缘由：此前本文件自己另写了一份同形类型 ⇒ 架构铁律 LAW-5 红
 *   （src/architecture/__tests__/architecture-laws.test.ts：契约名第二处独立定义）；改转发后转绿，
 *   豁免账本 src/architecture/law-waivers.ts 一字未动 —— 这是修复，不是豁免。
 *   why 事实源放 core 而不是这里：分派规则（planAskProgress）住在 core，本文件的声明表是它的下游；
 *     反过来让 core 去 import app 是层级倒挂。
 *
 * 禁止事项：
 *   1. 在这里写「期望」—— 三格只描述**已实测**结论；
 *   2. 在这里做 IO —— 本文件纯常量 + 纯类型；
 *   3. 引用不存在的仓内路径 —— evidence 路径由契约测试逐条校验存在。
 */

import type { ProbeVerdict } from '../../../core/session/executor-capabilities';
import type { DetectableAgentKind } from '../../../core/types';

/**
 * 探针判定词表（三值，语义互斥；草案 §2.1 的原词表）—— **转发，不是第二处定义**。
 * 单一事实源：src/core/session/executor-capabilities.ts（LAW-5）。
 *
 * why 上面还要另有一行 import type：`export … from` 只转发出名，不把名字带进本文件作用域；
 *   而本文件的声明表（ExecutorProbeCapabilities / PROBE_VERDICTS）要用到它。
 */
export type { ProbeVerdict } from '../../../core/session/executor-capabilities';

/**
 * 三值词表（运行时可枚举 —— 契约测试据此断言词表齐全）。
 *
 * 全仓只有这一份运行时词表（core 那边只有类型、没有可枚举常量）。它与 core 的 ProbeVerdict
 *   是同一组三值，由类型注解钉住：元素必须属于 ProbeVerdict（多写一个别的词 ⇒ typecheck 红）；
 *   「不多不少」由契约测试断言
 *   （src/app/services/cli-transport/__tests__/executor-capability-contract.test.ts「判定词表只有 yes / partial / no」）。
 *   词表取值以 core 的类型为准，这里不另立口径。
 */
export const PROBE_VERDICTS: readonly ProbeVerdict[] = ['yes', 'partial', 'no'];

/** 会话读口格式（草案 §2.4 T3 的 sessionTail.format）。 */
export type SessionTailFormat = 'jsonl' | 'sqlite' | 'zstd-jsonl' | 'sqlite-zstd-blob';

/** 会话读口格式词表（运行时可枚举）。 */
export const SESSION_TAIL_FORMATS: readonly SessionTailFormat[] = [
  'jsonl',
  'sqlite',
  'zstd-jsonl',
  'sqlite-zstd-blob',
];

/** 会话读口定位（路径 + 读法）。 */
export interface ExecutorSessionTail {
  /** 读口路径模板（含 <占位符>；home 相对）。 */
  readonly path: string;
  /** 读法（怎么从那个路径读出事件）。 */
  readonly format: SessionTailFormat;
}

/** 一家执行体的探针能力声明（草案 §2.1 的一行 + §2.4 T2 的读口字段）。 */
export interface ExecutorProbeCapabilities {
  /** 活体旁支提问（不中断主轮）。 */
  readonly canSteer: ProbeVerdict;
  /** 死后（含活体）会话读取。 */
  readonly canReadSession: ProbeVerdict;
  /** 产出证据之外的探活信号。 */
  readonly canProbe: ProbeVerdict;
  /** 会话引用模板（home 相对；草案 §2.4 T2 的 sessionRef）。 */
  readonly sessionRef?: string;
  /** 会话读口（路径 + 读法）。 */
  readonly sessionTail?: ExecutorSessionTail;
  /** 证据（仓内相对路径，可带 # 片段；契约测试逐条校验路径存在）。 */
  readonly evidence: readonly string[];
  /** 口径说明（这句话到底断言了什么 / 没断言什么）。 */
  readonly notes: readonly string[];
}

/** 草案 §2.1 实测表的出处（仓内相对路径）。 */
export const EXECUTOR_CAPABILITY_MATRIX_REPORT = 'reports/design/executor-capability-matrix.md';

/**
 * 六执行体的三格探针判定（**抄自草案 §2.1 实测表**，不另造口径）。
 *
 * why 抄表而不是引表：草案是 markdown，改表不改码 ⇒ 契约测试红（本文件的守卫逐格对照
 *   草案原文）；抄成常量后读代码的人不必翻文档也知道每家判了什么。
 */
export const EXECUTOR_PROBE_CAPABILITIES: Readonly<
  Partial<Record<DetectableAgentKind, ExecutorProbeCapabilities>>
> = {
  kimi: {
    canSteer: 'yes',
    canReadSession: 'yes',
    canProbe: 'yes',
    sessionRef: '~/.kimi-code/sessions/<wd>/session_<id>/agents/main/wire.jsonl',
    sessionTail: {
      path: '~/.kimi-code/sessions/<wd>/session_<id>/agents/main/wire.jsonl',
      format: 'jsonl',
    },
    evidence: [
      `${EXECUTOR_CAPABILITY_MATRIX_REPORT}#2.1`,
      `${EXECUTOR_CAPABILITY_MATRIX_REPORT}#2.4`,
    ],
    notes: [
      'canSteer=yes 指的是进程内能力；headless 接不到 ⇒ 通道接入走 notify_user 或等旗标',
      'canProbe=yes：presence/*.json（pid + startedAt）随会话落盘',
    ],
  },
  openclaw: {
    canSteer: 'yes',
    canReadSession: 'yes',
    canProbe: 'partial',
    sessionRef: '~/.openclaw/agents/<agent>/agent/openclaw-agent.sqlite#transcript_events',
    sessionTail: {
      path: '~/.openclaw/agents/<agent>/agent/openclaw-agent.sqlite#transcript_events',
      format: 'sqlite',
    },
    evidence: [
      `${EXECUTOR_CAPABILITY_MATRIX_REPORT}#2.1`,
      `${EXECUTOR_CAPABILITY_MATRIX_REPORT}#2.4`,
    ],
    notes: [
      'canSteer=yes 指的是存储面（pending_inputs / inbox / sidechats）；通道面 0 流量',
      'canProbe=partial：无心跳文件；session_nodes.status + updated_at 顶上',
    ],
  },
  'claude-code': {
    canSteer: 'no',
    canReadSession: 'yes',
    canProbe: 'yes',
    sessionRef: '~/.claude/projects/<slug>/<sessionId>.jsonl',
    sessionTail: {
      path: '~/.claude/projects/<slug>/<sessionId>.jsonl',
      format: 'jsonl',
    },
    evidence: [
      `${EXECUTOR_CAPABILITY_MATRIX_REPORT}#2.1`,
      `${EXECUTOR_CAPABILITY_MATRIX_REPORT}#2.4`,
    ],
    notes: [
      'canSteer=no 是**通道级**结论（CLI 无 steer/inject/ask 旗标）；问进度回落「中止 + 续轮」',
      'canProbe=yes：会话文件 mtime 增长 + 运行期进程树',
    ],
  },
  minimax: {
    canSteer: 'partial',
    canReadSession: 'yes',
    canProbe: 'yes',
    sessionRef: '~/.minimax/v2/sessions/YYYY/MM/DD/…-session_*/messages.jsonl',
    sessionTail: {
      path: '~/.minimax/v2/sessions/YYYY/MM/DD/…-session_*/messages.jsonl',
      format: 'jsonl',
    },
    evidence: [
      `${EXECUTOR_CAPABILITY_MATRIX_REPORT}#2.1`,
      `${EXECUTOR_CAPABILITY_MATRIX_REPORT}#2.4`,
    ],
    notes: [
      'canSteer=partial：存储面有 sidechats，通道面无入口',
      'canProbe=yes：runtime-owner-leases/*.owner（租约）+ messages.jsonl',
    ],
  },
  dsh: {
    canSteer: 'no',
    canReadSession: 'yes',
    canProbe: 'yes',
    sessionRef: '~/.dsh/sessions/<cwd-bucket>/session-<uuid>/session.v4.jsonl.zstd',
    sessionTail: {
      path: '~/.dsh/sessions/<cwd-bucket>/session-<uuid>/session.v4.jsonl.zstd',
      format: 'zstd-jsonl',
    },
    evidence: [
      `${EXECUTOR_CAPABILITY_MATRIX_REPORT}#2.1`,
      `${EXECUTOR_CAPABILITY_MATRIX_REPORT}#2.4`,
    ],
    notes: [
      'canSteer=no 是通道级结论；contract-question 回路方向相反（不是把指令注回执行体）',
      'canProbe=yes：session.v4.jsonl.zstd 的 mtime 增长',
    ],
  },
  opencode: {
    canSteer: 'yes',
    canReadSession: 'yes',
    canProbe: 'yes',
    sessionRef: '~/.local/share/opencode/opencode.db#session_message',
    sessionTail: {
      path: '~/.local/share/opencode/opencode.db#session_message',
      format: 'sqlite',
    },
    evidence: [
      `${EXECUTOR_CAPABILITY_MATRIX_REPORT}#2.1`,
      `${EXECUTOR_CAPABILITY_MATRIX_REPORT}#2.4`,
    ],
    notes: [
      'canSteer=yes 指的是存储面（session_inbox）；通道面 0 流量',
      'canProbe=yes：opencode.db 的 mtime 增长 + serve 端口面',
    ],
  },
};

/**
 * 具名排除名单（草案 §2.1 只盖六执行体；本仓探测器支持的其他 kind 在此逐个说明为何不声明）。
 *
 * why 必须显式排除而不是沉默缺席：契约测试断言「探测器名单里的每个 kind，
 *   要么有声明、要么在排除名单里有理由」⇒ 新增执行体时不会悄悄漏掉能力声明。
 */
export const EXECUTOR_PROBE_CAPABILITY_EXCLUSIONS: Readonly<
  Partial<Record<DetectableAgentKind, string>>
> = {
  codex:
    '草案 §2.1 的实测矩阵只盖六执行体；codex 未进那轮实测（T1 已接 adapter，但探针三格未实测）⇒ 判 yes/no 都属编造，显式排除',
  gemini: 'T2 只探测注册、无 adapter；草案 §2.1 未实测 ⇒ 显式排除',
  qwen: 'T2 只探测注册、无 adapter；草案 §2.1 未实测 ⇒ 显式排除',
  crush: 'T2 只探测注册、无 adapter；草案 §2.1 未实测 ⇒ 显式排除',
  goose: 'T2 只探测注册、无 adapter；草案 §2.1 未实测 ⇒ 显式排除',
  aider: 'T3 只探测注册；按 AGENT-COMPAT §8 P1-3 才接 generic text/edit adapter ⇒ 显式排除',
  copilot: 'T3 只探测注册、无 adapter；草案 §2.1 未实测 ⇒ 显式排除',
};

/** 取某 kind 的探针能力声明；未声明（且未排除）⇒ null（不编造）。 */
export function executorProbeCapabilities(
  kind: DetectableAgentKind
): ExecutorProbeCapabilities | null {
  return EXECUTOR_PROBE_CAPABILITIES[kind] ?? null;
}

/** 取某 kind 的排除理由；不在排除名单 ⇒ null。 */
export function findExecutorProbeExclusion(kind: DetectableAgentKind): string | null {
  return EXECUTOR_PROBE_CAPABILITY_EXCLUSIONS[kind] ?? null;
}

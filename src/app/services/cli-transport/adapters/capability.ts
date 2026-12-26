/**
 * 文件职责：**Adapter 能力声明的词汇与形状**（@since task_1797400632662_18，mission_1797400544189_18 R1）——
 *   七家内置 CLI adapter 的能力等级（流式 / schema / resume / cancel / steer）逐家写清，
 *   **来源是代码事实不是愿望**。
 *
 * ============ 为什么要有这张表 ============
 *   散在各处的口头描述（AGENT-MATRIX.md 的表格、各 adapter 的文件头注释）会漂移：
 *   改了 adapter 的 argv 却没改文档、或反过来，两边都能「看起来对」——
 *   因为没有任何东西把它们**钉在一起**。
 *   本模块提供那张表 + 一套**可从代码反推**的判定口径（见 capability-registry.ts）：
 *   改码不改表 → 契约测试红；改表不改码 → 契约测试红。
 *
 * ============ 等级词表的语义（互斥、逐级）============
 *   - 流式 streaming：
 *       `line-events`   逐行机器事件（JSONL / NDJSON）—— runtime 按行切、adapter 逐行翻译；
 *       `whole-document`整篇 JSON 文档（一次性收下再解析）；
 *       `plain-text`    纯文本（整段收下，无事件粒度）。
 *   - 结构化输出 schema：
 *       `wired`                  CLI 支持 JSON Schema 且 **adapter 已接线**（会传旗标）；
 *       `cli-supported-not-wired`CLI 支持，但 adapter **未接线**（不传旗标）——
 *                                能力在 CLI 侧存在，Stratix 侧没接（不许吹成「支持」）；
 *       `unsupported`            CLI 侧就没有这个旗标（help 实读无此面）。
 *   - 会话恢复 resume：
 *       `session-id-flag`  adapter 把 sessionId **原样透传**给 CLI 的恢复旗标；
 *       `server-persistent`恢复由 server 侧会话库承担（CLI 无显式恢复旗标）；
 *       `none`             不支持恢复（续接不了上一轮）。
 *   - 取消 cancel：
 *       `local-kill-plus-remote-stop` 本地杀进程树 **且** 额外发一条命令收掉远端执行体；
 *       `local-kill`                     只靠本地杀进程树（runtime 通用能力）；
 *       `none`                          不支持取消。
 *   - 转向 steer（运行中往同一轮注入新指令）：
 *       `supported`  adapter 暴露了 steer 钩子；
 *       `none`       没有这个能力（当前七家皆如此 —— 声明成 supported 必须有钩子为证）。
 *
 * 禁止事项：
 *   1. 在这里写「期望」—— 等级只描述**现状**（CLI 面 + adapter 面）；
 *   2. 把「CLI 支持但没接线」写成 `wired` —— 那是撒谎；
 *   3. 在这里做 IO —— 本文件纯类型 + 词表；实例事实由 capability-registry.ts 从 adapter 取。
 */

import type { BuiltinAgentKind } from '../../../../core/types';

/**
 * 本单（task_1797400632662_18）采集的**真实版本样例**目录（仓内相对路径）。
 *
 * 这些样例是**本机实测**的产物（`--version` / `--help` 的真实输出，2026-12-16 采集），
 * 一律原样入仓、不改一个字；契约测试逐条校验它们存在、并用它们反推能力等级。
 */
export const COMPAT_FIXTURE_DIR = 'src/app/services/cli-transport/adapters/__fixtures__/task-1797400632662_18/';

/** 本单采集的样例引用（仓内相对路径）。 */
export function compatFixture(name: string): string {
  return `${COMPAT_FIXTURE_DIR}${name}`;
}

/** 既有真实样例目录（task_217_01 / task_219 归档的真机输出）。 */
export const LEGACY_FIXTURE_DIR = 'src/app/services/cli-transport/adapters/__fixtures__/task-217-01/';

/**
 * task_1798259250707_30 采集的**探测器探针轨迹**目录（仓内相对路径）。
 *
 * why 单独开目录：既有目录装的是「执行体机器事件样例」（JSONL 回合 / help / version 文本），
 *   本目录装的是**探测器看得见的那几步**（which 命中什么路径 + 版本命令回什么字节）——
 *   误识别事故（#224：把 npx 运行器误识别为 dsh 通道）的根因面就在这几步 ⇒ 逐字节留档才谈得上复现。
 */
export const DETECTOR_PROBE_FIXTURE_DIR =
  'src/app/services/cli-transport/adapters/__fixtures__/task_1798259250707_30/';

/** task_1798259250707_30 的探测器探针轨迹引用（仓内相对路径）。 */
export function detectorProbeFixture(name: string): string {
  return `${DETECTOR_PROBE_FIXTURE_DIR}${name}`;
}

/** task_219 的 dsh 端点夹具目录。 */
export const DSH_FIXTURE_DIR = 'src/app/services/cli-transport/adapters/__fixtures__/task-219/';

/**
 * task_1797632946535_6 采集的 **opencode 真机样例**目录（仓内相对路径）。
 *
 * why 单开一个目录：既有 `task-1797400632662_18` 目录钉的是 **2.5.1** 时代的样例，
 *   而本机 opencode 已升到 **2.6.4**（实测）⇒ 事件信封、错误信封、serve 端口都换了形。
 *   两代样例并存（旧的**不删** —— 那是历史证据），声明只认当前版本这一份。
 */
export const OPENCODE_E2E_FIXTURE_DIR =
  'src/app/services/cli-transport/adapters/__fixtures__/task-1797632946535_6/';

/** task_1797632946535_6 的 opencode 真机样例引用（仓内相对路径）。 */
export function opencodeE2eFixture(name: string): string {
  return `${OPENCODE_E2E_FIXTURE_DIR}${name}`;
}

/** 既有真实样例引用（仓内相对路径）。 */
export function legacyFixture(name: string): string {
  return `${LEGACY_FIXTURE_DIR}${name}`;
}

/** task_219 dsh 端点样例引用（仓内相对路径）。 */
export function dshFixture(name: string): string {
  return `${DSH_FIXTURE_DIR}${name}`;
}

/** 流式等级。 */
export type AdapterStreamingLevel = 'line-events' | 'whole-document' | 'plain-text';

/** 结构化输出（schema）等级。 */
export type AdapterSchemaLevel = 'wired' | 'cli-supported-not-wired' | 'unsupported';

/** 会话恢复等级。 */
export type AdapterResumeLevel = 'session-id-flag' | 'server-persistent' | 'none';

/** 取消等级。 */
export type AdapterCancelLevel = 'local-kill-plus-remote-stop' | 'local-kill' | 'none';

/** 转向等级。 */
export type AdapterSteerLevel = 'supported' | 'none';

/** 各等级词表（运行时可枚举 —— 单测据此断言词表齐全）。 */
export const ADAPTER_STREAMING_LEVELS: readonly AdapterStreamingLevel[] = [
  'line-events',
  'whole-document',
  'plain-text',
];
export const ADAPTER_SCHEMA_LEVELS: readonly AdapterSchemaLevel[] = [
  'wired',
  'cli-supported-not-wired',
  'unsupported',
];
export const ADAPTER_RESUME_LEVELS: readonly AdapterResumeLevel[] = [
  'session-id-flag',
  'server-persistent',
  'none',
];
export const ADAPTER_CANCEL_LEVELS: readonly AdapterCancelLevel[] = [
  'local-kill-plus-remote-stop',
  'local-kill',
  'none',
];
export const ADAPTER_STEER_LEVELS: readonly AdapterSteerLevel[] = ['supported', 'none'];

/**
 * 一家 adapter 的能力声明（**静态表**，由各家 adapter 文件各自导出，注册表汇总）。
 *
 * 每条都带**证据**（evidence）与**口径**（notes）：
 *   - evidence：仓内相对路径（固定版本样例 / help 样例 / 已有测试）——
 *     契约测试逐条校验文件真实存在 ⇒ 引用不会变成「查无此事」的死链；
 *   - notes：这句话到底断言了什么（人读口径，也是评审时的争议入口）。
 */
export interface AdapterCapabilityDeclaration {
  /** 种类（内置七家词表内）。 */
  readonly kind: BuiltinAgentKind;
  /** 二进制文件名（与 adapter 实例逐字一致 —— 契约测试会核对）。 */
  readonly binary: string;
  /** 流式等级。 */
  readonly streaming: AdapterStreamingLevel;
  /** 结构化输出等级。 */
  readonly schema: AdapterSchemaLevel;
  /** 会话恢复等级。 */
  readonly resume: AdapterResumeLevel;
  /**
   * **恢复旗标**（argv 里紧挨着 sessionId 的那个 token；resume='none' 时为 null）。
   *
   * why 要钉到旗标而不只是钉到等级：等级只说「会透传会话 id」，
   *   而**用哪个旗标**才是真正会被执行的东西 —— 旗标被改名（`--resume` → 别的）时，
   *   能力没变、但 CLI 侧可能已经不认了。钉住旗标 ⇒ 改码不改表必红。
   */
  readonly resumeFlag: string | null;
  /** 取消等级。 */
  readonly cancel: AdapterCancelLevel;
  /** 转向等级。 */
  readonly steer: AdapterSteerLevel;
  /**
   * 本机实测到的 **CLI 版本**（与固定版本样例的版本号一致 —— 契约测试核对）。
   * why 记 CLI 版本而不是 adapter 版本：adapter 没有自己的版本，
   *   能力面是「某个版本的 CLI + 当前这版 adapter」的组合。
   */
  readonly cliVersion: string;
  /** 证据（仓内相对路径；逐条校验存在）。 */
  readonly evidence: readonly string[];
  /** 口径说明（逐家写清这一串等级断言了什么 / 没断言什么）。 */
  readonly notes: readonly string[];
  /**
   * 文档口径锚点（docs/AGENT-MATRIX.md 里这一家所在行的锚文本）。
   * why 要锚：文档侧能力表口径与代码侧要**对齐**；
   *   锚点被改名 / 那行被删 ⇒ 契约测试红（提示同步文档）。
   */
  readonly docAnchor: string;
}

/**
 * 自定义 agent（`custom:<id>`）的能力声明。
 *
 * why 另起一个形状：自定义段的 kind 是**动态**的（注册表里的 id），
 *   不在 BuiltinAgentKind 词表内 ⇒ 不能塞进那张静态表。
 *   但它同样要有能力口径（不然看板/报告里自定义项就是一片空白）。
 *   口径由**注册行本身**推导（见 custom.ts 的 describeCustomAdapterCapability）。
 */
export interface CustomAdapterCapability {
  readonly kind: string;
  readonly binary: string;
  readonly streaming: AdapterStreamingLevel;
  readonly schema: AdapterSchemaLevel;
  readonly resume: AdapterResumeLevel;
  readonly cancel: AdapterCancelLevel;
  readonly steer: AdapterSteerLevel;
  readonly notes: readonly string[];
  /**
   * P1-4 三个可选能力声明（@since task_1797536868062_19；**未声明 = 字段缺席**，
   * 不改五个既有等级词表 —— 既有消费面与旧逐字口径零影响）：
   *   - stdinPayload：prompt 是否声明走 stdin（true = argv 不含 prompt）；
   *   - responseSchemaDeclared：注册行是否声明了 responseSchema（schema 等级随之 wired
   *     —— 注意这是**注册行本地校验**，**不是** SpawnOptions.responseSchema 的 CLI 旗标能力）；
   *   - watchdogTimeoutMs：clamp 后的看门狗生效毫秒（默认 5000、上限 60000）。
   */
  readonly stdinPayload?: boolean;
  readonly responseSchemaDeclared?: boolean;
  readonly watchdogTimeoutMs?: number;
}

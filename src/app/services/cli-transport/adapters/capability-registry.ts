/**
 * 文件职责：**Adapter 能力声明注册表 + 代码事实反推**（@since task_1797400632662_18，
 *   mission_1797400544189_18 R1）——
 *   把七家内置 adapter 各自声明的能力（各家 adapter 文件里导出）汇成一张表，
 *   并提供**从代码反推**同一批等级的手段：声明与代码对不上 ⇒ 契约测试红。
 *
 * ============ 反推口径（为什么这样推）============
 *   - 流式：由 `adapter.outputMode` 推（jsonl=逐行事件 / json=整篇文档 / text=纯文本）
 *     —— runtime 怎么切行、adapter 怎么翻译，全由这一项决定；
 *   - resume：给 buildArgs 喂一个**探针会话 id**，看 argv 里有没有出现它
 *     —— 「有没有把 sessionId 透传给 CLI」是**可执行的事实**，不是注释里的承诺；
 *   - cancel：看 adapter 有没有 `buildStopArgs`（远端中止命令）；
 *   - steer：看 adapter 有没有 steer 钩子（当前 CliAdapter 契约里没有 ⇒ 只能是 none）；
 *   - schema：看 adapter 有没有接线声明（{@link CliAdapter.responseSchemaSupport} ——
 *     字段存在 = buildArgs 真会在调用方给了 schema 时产出旗标；探针 argv 不带 schema 入参，
 *     所以「旗标进 argv」只能由声明 + 契约测试反推共同钉住）——
 *     claude/codex 已接线（task_1797456457006_1 · Agent 兼容 P0-3），其余五家仍未接线。
 *
 * 禁止事项：
 *   1. 在这里改代码 —— 本文件只**读**adapter 实例、只**比**声明；
 *   2. 把「反推不出来」当成「支持」—— 反推不出就是最低档（none / unsupported）；
 *   3. 让注册表与各 adapter 文件各写一份声明 —— 声明只许在 adapter 文件里写一份。
 */

import type { BuiltinAgentKind } from '../../../../core/types';
import {
  EXECUTOR_PROBE_CAPABILITIES,
  EXECUTOR_PROBE_CAPABILITY_EXCLUSIONS,
  PROBE_VERDICTS,
  SESSION_TAIL_FORMATS,
  type ExecutorSessionTail,
  type ProbeVerdict,
} from '../executor-capabilities';
import { adapterResponseSchemaSupport, type CliAdapter, type CliOutputMode } from '../transport';

import {
  AIDER_ADAPTER_CAPABILITY,
} from './aider';
import {
  type AdapterCancelLevel,
  type AdapterCapabilityDeclaration,
  type AdapterResumeLevel,
  type AdapterSchemaLevel,
  type AdapterSteerLevel,
  type AdapterStreamingLevel,
} from './capability';
import {
  CLAUDE_ADAPTER_CAPABILITY,
} from './claude';
import {
  CODEX_ADAPTER_CAPABILITY,
} from './codex';
import {
  assertCustomPermissionDeclared,
  assertCustomSchemaDeclared,
  assertCustomSessionDeclared,
  assertCustomStdinDeclared,
  customCapabilityFacesDeclared,
  type CustomAgentAdapterSpec,
} from './custom';
import {
  DSH_ADAPTER_CAPABILITY,
} from './dsh';
import {
  KIMI_ADAPTER_CAPABILITY,
} from './kimi';
import {
  MINIMAX_ADAPTER_CAPABILITY,
} from './minimax';
import {
  OPENCLAW_ADAPTER_CAPABILITY,
} from './openclaw';
import {
  OPENCODE_ADAPTER_CAPABILITY,
} from './opencode';

/**
 * 七家内置 adapter 的能力声明注册表（key 与 BuiltinAgentKind 一一对应）。
 * why 在这里汇总而不是每处 import 各家文件：调用方要的是「一张表」，
 *   汇总点唯一 ⇒ 「漏了一家」在类型层面就不可能（Record 的 key 是穷举的）。
 */
export const ADAPTER_CAPABILITY_DECLARATIONS: Readonly<
  Record<BuiltinAgentKind, AdapterCapabilityDeclaration>
> = {
  'claude-code': CLAUDE_ADAPTER_CAPABILITY,
  codex: CODEX_ADAPTER_CAPABILITY,
  opencode: OPENCODE_ADAPTER_CAPABILITY,
  kimi: KIMI_ADAPTER_CAPABILITY,
  openclaw: OPENCLAW_ADAPTER_CAPABILITY,
  dsh: DSH_ADAPTER_CAPABILITY,
  minimax: MINIMAX_ADAPTER_CAPABILITY,
};

/**
 * 一条**具名排除**：某个 adapter 明明有自己的能力声明，却**不进**上面那张七家静态表。
 *
 * why 需要这个形状：{@link AdapterCapabilityDeclaration} 的 key 词表是 BuiltinAgentKind
 *   （七家），而 adapter 工厂却有九种形态 —— aider（T3 显式接线工厂）与
 *   `custom:<id>`（动态注册段）都**不在**七家词表内 ⇒ 静态表在类型层面就装不下它们。
 *   以前这两家在「registry ↔ manifest」守卫里**没有任何落点**（守卫只比七家）⇒
 *   「漏了一家」既不红、也不可见 —— 这就是本单要堵的沉默缺席。
 */
export interface ExcludedAdapterCapability {
  /** adapter 种类（aider 是字面量；custom 段是模板形态 `custom:<id>`）。 */
  readonly kind: string;
  /** manifest 合同里有没有它的投影面（false = 不进七家静态证据表）。 */
  readonly manifestProjected: boolean;
  /** 排除理由（为什么它不进七家静态表；空理由即违规 —— 守卫会红）。 */
  readonly reason: string;
  /**
   * 它自己的能力声明（aider 有自己的常量；custom 段为 null ——
   *   它的能力口径由**注册行**在运行时推导，见 custom.ts 的 describeCustomAdapterCapability）。
   */
  readonly declaration: AdapterCapabilityDeclaration | null;
}

/**
 * 具名排除名单（@since task_1797897779014_23 · S2）——
 *   「不是内置七家」的 adapter 能力口径**去哪了**：这里逐条点名 + 说清为什么排除。
 *
 * 纪律：
 *   1. **不许沉默缺席** —— 任何有 adapter 工厂的形态都必须在「七家注册表 ∪ 本名单」里出现；
 *      契约测试（src/app/__tests__/cli-transport-compat-contract-p0.test.ts）按
 *      「adapters 目录下每个导出 *_ADAPTER_CAPABILITY 的文件」做穷举扫描，漏一条即红；
 *   2. 每条都要有**机器可读**的能力声明或明确的 null（custom 段）——
 *      「排除」不等于「没有口径」，口径在别处也要能被查到；
 *   3. manifest 侧的投影面用 {@link ExcludedAdapterCapability.manifestProjected} 记账：
 *      false = 不进七家静态证据表（projectAdapterManifest 对它抛错，与七家同口径）。
 */
export const ADAPTER_CAPABILITY_EXCLUSIONS: readonly ExcludedAdapterCapability[] = [
  {
    kind: 'aider',
    manifestProjected: false,
    reason:
      'aider 在 DETECTABLE_AGENT_KINDS（T3 探测词表）内，不在 BuiltinAgentKind 七家词表内 ⇒ ' +
      '静态表在类型层面装不下它。能力面上它**无 schema / resume 探测面**：' +
      '0.86.2 help 实读无任何 JSON Schema 旗标（schema=unsupported）；' +
      '会话只是 chat-history 文件，没有可透传的会话 id 旗标（resume=none，buildArgs 忽略 sessionId）' +
      '⇒ 进 manifest 证据表也只能落 unknown/unsupported 噪音，不构成可公布的证据行。' +
      '它自己的能力口径由 adapters/aider.ts 的 AIDER_ADAPTER_CAPABILITY 单独声明（有真机样例），' +
      '公布面见 docs/agent-compat-matrix.md §6 附录。',
    declaration: AIDER_ADAPTER_CAPABILITY,
  },
  {
    kind: 'custom:<id>',
    manifestProjected: false,
    reason:
      '自定义段的 kind 是**动态**的（注册行里的 id），静态表穷举不下；' +
      '它的能力口径由注册行本身推导（adapters/custom.ts 的 describeCustomAdapterCapability / ' +
      'deriveCustomCapabilityFacts），manifest 侧另有 projectCustomManifestCapabilities 投影，' +
      '与七家静态证据表不混。',
    declaration: null,
  },
];

/** 按 kind 查排除名单（查不到即 undefined —— 守卫据此判定「沉默缺席」）。 */
export function findCapabilityExclusion(kind: string): ExcludedAdapterCapability | undefined {
  return ADAPTER_CAPABILITY_EXCLUSIONS.find((entry) => entry.kind === kind);
}

/** 从代码反推出的能力事实（与声明同形，逐项可比）。 */
export interface AdapterCapabilityFacts {
  readonly streaming: AdapterStreamingLevel;
  readonly resume: AdapterResumeLevel;
  /** 恢复旗标（argv 里紧挨着探针 sessionId 的那个 token）。 */
  readonly resumeFlag: string | null;
  readonly cancel: AdapterCancelLevel;
  readonly steer: AdapterSteerLevel;
  /**
   * schema 是否真的接线（@since task_1797456457006_1 · P0-3）——
   *   探针 argv 出现 schema 旗标 **或** adapter 声明了 {@link CliAdapter.responseSchemaSupport}。
   * why 声明即事实：探针 SpawnOptions 不带 schema 入参 ⇒ 正常 adapter 的 argv 里不该有旗标
   *   （缺省时多加旗标会改所有既有调用的 argv）；「声明了却不真接线」由契约测试的
   *   buildArgs 逐字断言钉死（声明有、调用方给了 schema 时 argv 无旗标 ⇒ 红）。
   */
  readonly schemaWired: boolean;
}

/** 探针会话 id（反推 resume 用；只是个不可能与真实 id 撞上的字面量）。 */
export const CAPABILITY_SESSION_PROBE = '__stratix_capability_probe_session__';

/** schema 旗标（CLI 侧事实）：各家拼写不同，但都带 "schema"。 */
const SCHEMA_FLAG_MARKERS: readonly string[] = ['--output-schema', '--json-schema'];

/** outputMode → 流式等级。 */
export function streamingLevelOf(outputMode: CliOutputMode): AdapterStreamingLevel {
  switch (outputMode) {
    case 'jsonl':
      return 'line-events';
    case 'json':
      return 'whole-document';
    default:
      return 'plain-text';
  }
}

/**
 * 从一个 adapter 实例反推能力事实（纯函数 —— 只调 buildArgs，不 spawn、不 IO）。
 *
 * why 用「喂探针会话 id 看 argv」而不是读源码/注释：argv 是**真会被执行的东西**，
 *   注释与实现漂移时，argv 不会说谎。
 */
export function deriveAdapterCapabilityFacts(adapter: CliAdapter): AdapterCapabilityFacts {
  const argsWithSession = adapter.buildArgs('capability-probe', { sessionId: CAPABILITY_SESSION_PROBE });
  const sessionIndex = argsWithSession.indexOf(CAPABILITY_SESSION_PROBE);
  const sessionForwarded = sessionIndex >= 0;
  // 恢复旗标 = argv 里紧挨着 sessionId 的那个 token（CLI 的恢复语义就在这个旗标上）。
  const resumeFlag = sessionIndex > 0 ? (argsWithSession[sessionIndex - 1] ?? null) : null;
  const schemaWired =
    argsWithSession.some((arg) => SCHEMA_FLAG_MARKERS.includes(arg))
    || adapterResponseSchemaSupport(adapter) !== null;
  const steerHook = (adapter as unknown as { steer?: unknown }).steer;
  return {
    streaming: streamingLevelOf(adapter.outputMode),
    resume: sessionForwarded ? 'session-id-flag' : 'none',
    resumeFlag: sessionForwarded ? resumeFlag : null,
    cancel: typeof adapter.buildStopArgs === 'function' ? 'local-kill-plus-remote-stop' : 'local-kill',
    steer: typeof steerHook === 'function' ? 'supported' : 'none',
    schemaWired,
  };
}

/**
 * 四面声明齐备性（@since task_1797729270906_42 · P1 第 4 条「四面开放」）。
 * 语义由 custom.ts 的 {@link customCapabilityFacesDeclared} 单一真相实现，此处仅类型投影。
 */
export interface CustomCapabilityFacesDeclared {
  readonly session: boolean;
  readonly stdin: boolean;
  readonly schema: boolean;
  readonly permission: boolean;
}

/**
 * 自定义段能力反推：**声明 + 可执行事实** 两条腿，互为印证（纯函数 —— 不 spawn、不 IO）。
 * why 不进 ADAPTER_CAPABILITY_DECLARATIONS：custom 的 kind 是动态的（`custom:<id>`），
 *   Record<BuiltinAgentKind, …> 的 key 穷举装不下它（文件头第 3 条：声明只许在 adapter 文件
 *   写一份 —— 这里只反推，不另立声明表）。
 *
 * 两条腿的口径（谁说了算）：
 *   - 声明腿：四个 {@link assertCustomXxxDeclared} 门禁的齐备性 —— 「注册行说了什么」；
 *   - 事实腿：{@link deriveAdapterCapabilityFacts} 的可执行探针 —— 「argv 真会是什么」。
 *     探针 argv 就是**真的执行输入**：session-id-flag ⇒ 探针 sessionId 真进了 argv；
 *     未声明 ⇒ 探针 sessionId 不进 argv（基线逐字）。schemaWired 的口径与七家同源
 *     （旗标进 argv ∨ responseSchemaSupport 声明）—— custom 永远是 false（parseLine 本地校验，
 *     不认旗标），如实反推不粉饰。
 */
export function deriveCustomCapabilityFacts(
  adapter: CliAdapter,
  spec: CustomAgentAdapterSpec
): AdapterCapabilityFacts & { readonly facesDeclared: CustomCapabilityFacesDeclared } {
  return {
    ...deriveAdapterCapabilityFacts(adapter),
    facesDeclared: customCapabilityFacesDeclared(spec),
  };
}

/**
 * 自定义段声明 ↔ 代码一致性核对（四面开放版；纯函数 —— 不 spawn、不 IO）。
 * 与七家的 {@link verifyAdapterCapabilityConsistency} 同族但**不共用循环**
 *   （那是 Record<BuiltinAgentKind, …> 的静态表；这里是动态 spec）。
 * 核对项（声明错了 ⇒ problems 非空）：
 *   - resume：声明 session-id-flag ⇒ 事实必须是；声明 none（未声明 session）⇒ 探针 sessionId
 *     不许进 argv（基线逐字「buildArgs 忽略 sessionId」的机器化核对）；
 *   - resumeFlag：声明了 ⇒ 事实旗标逐字一致；未声明 ⇒ 事实必须是 null；
 *   - schema：本地校验声明（responseSchemaDeclared）⇒ 事实 schemaWired 必须是 false
 *     （R4 铁律：本地校验 ≠ CLI 旗标能力，custom 永不声明 responseSchemaSupport）；
 *   - 四面齐备性：声明面数 = 门禁放行面数（门禁是唯一实现，这里只核对一致性出口）。
 */
export function verifyCustomCapabilityConsistency(
  adapter: CliAdapter,
  spec: CustomAgentAdapterSpec
): AdapterCapabilityConsistency {
  const problems: string[] = [];
  const facts = deriveCustomCapabilityFacts(adapter, spec);
  const declared = facts.facesDeclared;
  if (declared.session) {
    if (facts.resume !== 'session-id-flag') {
      problems.push(
        `custom:${spec.id}：session 声明 resume-flag，但探针 sessionId 未进 argv（代码事实 ${facts.resume}）`
      );
    }
    if (spec.session !== undefined && facts.resumeFlag !== spec.session.flag) {
      problems.push(
        `custom:${spec.id}：resumeFlag 声明 ${spec.session.flag}，探针实得 ${String(facts.resumeFlag)}`
      );
    }
  } else {
    if (facts.resume !== 'none' || facts.resumeFlag !== null) {
      problems.push(
        `custom:${spec.id}：未声明 session，但探针 sessionId 进了 argv（代码事实 ${facts.resume}）—— 违反基线「buildArgs 忽略 sessionId」`
      );
    }
  }
  if (declared.schema && facts.schemaWired) {
    problems.push(
      `custom:${spec.id}：schema 声明是注册行本地校验，但探针判出 CLI 旗标接线 —— 本地校验与旗标能力不许混用（R4）`
    );
  }
  const gates: Array<[keyof CustomCapabilityFacesDeclared, boolean]> = [
    ['session', assertCustomSessionDeclared(spec).ok],
    ['stdin', assertCustomStdinDeclared(spec).ok],
    ['schema', assertCustomSchemaDeclared(spec).ok],
    ['permission', assertCustomPermissionDeclared(spec).ok],
  ];
  for (const [face, gateOk] of gates) {
    if (gateOk !== declared[face]) {
      problems.push(`custom:${spec.id}：${face} 面门禁出口与齐备性投影不一致（门禁 ${String(gateOk)}）`);
    }
  }
  return { ok: problems.length === 0, problems };
}

/**
 * 一致性核对的结果（ok=false 时 problems 非空）。
 * problems 逐条写清「哪一家的哪一项，声明说什么、代码是什么」。
 */
export interface AdapterCapabilityConsistency {
  readonly ok: boolean;
  readonly problems: readonly string[];
}

/**
 * 核对「声明 ↔ 代码」。
 * 覆盖五项：binary、streaming、resume、cancel、steer、schema-wired。
 *
 * why 这五项都要核：**每一项都能从代码里客观判出来** —— 判不出来的（比如「schema 到底支不支持」）
 *   属 CLI 侧事实，由契约测试拿固定版本样例（help 实读）去核，不在这里混。
 */
export function verifyAdapterCapabilityConsistency(
  adapters: Readonly<Record<BuiltinAgentKind, CliAdapter>>
): AdapterCapabilityConsistency {
  const problems: string[] = [];
  for (const kind of Object.keys(ADAPTER_CAPABILITY_DECLARATIONS) as BuiltinAgentKind[]) {
    const declaration = ADAPTER_CAPABILITY_DECLARATIONS[kind];
    const adapter = adapters[kind];
    if (!adapter) {
      problems.push(`${kind}：没有对应的 adapter 实例`);
      continue;
    }
    if (declaration.binary !== adapter.binary) {
      problems.push(`${kind}：binary 声明 ${declaration.binary}，实现是 ${adapter.binary}`);
    }
    const facts = deriveAdapterCapabilityFacts(adapter);
    if (declaration.streaming !== facts.streaming) {
      problems.push(`${kind}：streaming 声明 ${declaration.streaming}，代码推出 ${facts.streaming}`);
    }
    if (declaration.resume !== facts.resume) {
      problems.push(`${kind}：resume 声明 ${declaration.resume}，代码推出 ${facts.resume}`);
    }
    if (declaration.resumeFlag !== facts.resumeFlag) {
      problems.push(
        `${kind}：resumeFlag 声明 ${String(declaration.resumeFlag)}，代码推出 ${String(facts.resumeFlag)}`
      );
    }
    if (declaration.cancel !== facts.cancel) {
      problems.push(`${kind}：cancel 声明 ${declaration.cancel}，代码推出 ${facts.cancel}`);
    }
    if (declaration.steer !== facts.steer) {
      problems.push(`${kind}：steer 声明 ${declaration.steer}，代码推出 ${facts.steer}`);
    }
    if (declaration.schema === 'wired' && !facts.schemaWired) {
      problems.push(`${kind}：schema 声明 wired，但 argv 里没有 schema 旗标`);
    }
  }
  return { ok: problems.length === 0, problems };
}

// ============================================================================
// 探针三维度（canSteer / canReadSession / canProbe）+ 会话读口形状
// @since task_1798344639199_1 —— 标准化接入协议（能力矩阵草案 §2.4）落成产品能力
//
// ============ 为什么这三格住在这张注册表里 ============
//   能力矩阵草案 §2.4 的 T2 段要求「能力声明进 adapter 配置」，T3 段要求
//   「manifest 同列只加元数据、不改执行逻辑」⇒ 能力级声明（**判定等级**）与
//   证据态投影（**证据状态**）必须成对存在：前者住本文件，后者住 manifest.ts，
//   契约测试（src/app/__tests__/cli-transport-compat-contract-p0.test.ts）
//   逐维度**双向**断言（registry ⇒ manifest 与 manifest ⇒ registry 各一份矩阵）。
//
// ============ 单一事实源纪律（不许另造第二个注册表） ============
//   三格判定的**实测结论**只有一份：src/app/services/cli-transport/executor-capabilities.ts
//   （EXECUTOR_PROBE_CAPABILITIES，抄自草案 §2.1 实测表；其契约测试逐格对照草案原文）。
//   本文件**不重抄一份**，只把那份投影到「内置七家 adapter」键空间：
//   - codex 未进实测矩阵 ⇒ 走**黑盒降级默认**（三格全 no、读口缺席、measured=false）；
//   - 判定词表与读口格式词表也只**转发**（转发 / 再导出不算独立定义 —— LAW-5 口径）。
// ============================================================================

/**
 * 探针判定词表（能力级侧）：yes / partial / no。
 *
 * why 转发而不另立：判定词表的事实源在 core/session/executor-capabilities.ts（ProbeVerdict 类型），
 *   运行时可枚举的一份在 app/cli-transport/executor-capabilities.ts（PROBE_VERDICTS）。
 *   本文件只做转发 —— 造第三份同形词表 = 三处口径，三处漂移。
 */
export { PROBE_VERDICTS, SESSION_TAIL_FORMATS };

/**
 * 一家内置 adapter 的**探针能力声明**（能力级侧；三格判定 + 会话读口形状）。
 *
 * 与 {@link AdapterCapabilityDeclaration}（五项 CLI 侧等级）**同族不同轴**：
 *   那五项讲「adapter 怎么调这个 CLI」（argv / 输出形态 / 会话旗标），
 *   这三格讲「副驾能不能从**执行体自己的存储**里读会话、能不能旁投、能不能探活」——
 *   是**执行体侧**的事实，不是 adapter 侧的事实。
 */
export interface AdapterProbeDeclaration {
  /** 内置 adapter 种类（七家词表内）。 */
  readonly kind: BuiltinAgentKind;
  /** 活体旁支提问（不中断主轮）。 */
  readonly canSteer: ProbeVerdict;
  /** 会话读取（含死后验尸）。 */
  readonly canReadSession: ProbeVerdict;
  /** 产出证据之外的探活信号。 */
  readonly canProbe: ProbeVerdict;
  /** 会话读口（路径模板 + 读法）；未实测家缺席（不是「有但空」）。 */
  readonly sessionTail?: ExecutorSessionTail;
  /**
   * 是否进过实测矩阵（false ⇒ 未实测 ⇒ 走黑盒降级默认）。
   *
   * why 单列这一位：能力级词表只有 yes/partial/no 三值，**没有 unknown** ——
   *   「没证据」在能力级的最保守表达就是「三格全 no」；
   *   而「未观测」这层语义由 manifest 侧的证据状态词表（unknown）承担。两侧不混，
   *   这一位就是两侧之间的**对账键**（契约测试据此断言 manifest 不许把 unknown 写成 verified）。
   */
  readonly measured: boolean;
  /** 证据（仓内相对路径，可带 # 片段）。 */
  readonly evidence: readonly string[];
  /** 口径说明（这句话到底断言了什么 / 没断言什么）。 */
  readonly notes: readonly string[];
}

/**
 * 派生一家 adapter 的探针能力声明（**投影**，纯函数 —— 不 IO、不探测）。
 *
 * why 是投影而不是第二份手抄表：草案 §2.1 的实测结论只有一份（EXECUTOR_PROBE_CAPABILITIES），
 *   手抄一份 = 两个事实源 = 迟早漂移。这里只做两件事：
 *   1. 把六家实测结论搬进「内置七家 adapter」键空间；
 *   2. 未实测的那家（codex）落**黑盒降级默认**（三格全 no、读口缺席、measured=false）。
 */
function deriveAdapterProbeDeclaration(kind: BuiltinAgentKind): AdapterProbeDeclaration {
  const measured = EXECUTOR_PROBE_CAPABILITIES[kind];
  if (measured !== undefined) {
    return {
      kind,
      canSteer: measured.canSteer,
      canReadSession: measured.canReadSession,
      canProbe: measured.canProbe,
      ...(measured.sessionTail !== undefined ? { sessionTail: measured.sessionTail } : {}),
      measured: true,
      evidence: measured.evidence,
      notes: measured.notes,
    };
  }
  const exclusion = EXECUTOR_PROBE_CAPABILITY_EXCLUSIONS[kind] ?? '未进实测矩阵且未登记排除理由';
  return {
    kind,
    canSteer: 'no',
    canReadSession: 'no',
    canProbe: 'no',
    measured: false,
    evidence: [],
    notes: [
      `未进实测矩阵（${exclusion}）⇒ **黑盒降级默认**：三格全 no、读口缺席。`,
      '证据不足时能力级只落最保守档；「未观测」由 manifest 侧证据状态（unknown）承担，两侧不混。',
    ],
  };
}

/**
 * 内置七家的探针能力声明（能力级侧）。
 *
 * key 与 BuiltinAgentKind 一一对应 —— 少一家在类型层面就装不下（与
 * {@link ADAPTER_CAPABILITY_DECLARATIONS} 同一套「穷举即保证」手法）。
 */
export const ADAPTER_PROBE_DECLARATIONS: Readonly<
  Record<BuiltinAgentKind, AdapterProbeDeclaration>
> = Object.freeze({
  'claude-code': deriveAdapterProbeDeclaration('claude-code'),
  codex: deriveAdapterProbeDeclaration('codex'),
  opencode: deriveAdapterProbeDeclaration('opencode'),
  kimi: deriveAdapterProbeDeclaration('kimi'),
  openclaw: deriveAdapterProbeDeclaration('openclaw'),
  dsh: deriveAdapterProbeDeclaration('dsh'),
  minimax: deriveAdapterProbeDeclaration('minimax'),
});

/** 取某家的探针能力声明（七家词表内；键不存在即程序错误 —— 类型已挡住）。 */
export function adapterProbeDeclaration(kind: BuiltinAgentKind): AdapterProbeDeclaration {
  return ADAPTER_PROBE_DECLARATIONS[kind];
}

/**
 * 探针词表自检（纯函数 —— 不 IO）：派生出来的每一格都必须落在词表内。
 *
 * why 要有这一关：判定词表只有三值、读法只有四值 —— 派生逻辑哪天手滑写出
 *   「probably」这种第四个词，这里立刻红（类型层只能挡字面量，挡不住 as 断言）。
 */
export function verifyAdapterProbeVocabulary(): AdapterCapabilityConsistency {
  const problems: string[] = [];
  for (const kind of Object.keys(ADAPTER_PROBE_DECLARATIONS) as BuiltinAgentKind[]) {
    const declaration = ADAPTER_PROBE_DECLARATIONS[kind];
    for (const field of ['canSteer', 'canReadSession', 'canProbe'] as const) {
      if (!PROBE_VERDICTS.includes(declaration[field])) {
        problems.push(
          `${kind}.${field}：判定词 ${declaration[field]} 不在词表 ${PROBE_VERDICTS.join('/')} 内`
        );
      }
    }
    if (
      declaration.sessionTail !== undefined &&
      !SESSION_TAIL_FORMATS.includes(declaration.sessionTail.format)
    ) {
      problems.push(
        `${kind}.sessionTail：读法 ${declaration.sessionTail.format} 不在词表 ${SESSION_TAIL_FORMATS.join('/')} 内`
      );
    }
    // 黑盒降级默认：未实测家不许带读口、不许带证据（没观测就没有出处）。
    if (!declaration.measured) {
      if (declaration.sessionTail !== undefined) {
        problems.push(`${kind}：未实测却带会话读口（黑盒降级默认下读口必须缺席）`);
      }
      if (declaration.evidence.length > 0) {
        problems.push(`${kind}：未实测却带证据引用（没观测就没有出处）`);
      }
      for (const field of ['canSteer', 'canReadSession', 'canProbe'] as const) {
        if (declaration[field] !== 'no') {
          problems.push(`${kind}.${field}=${declaration[field]}：未实测 ⇒ 黑盒降级默认必须是 no`);
        }
      }
    }
  }
  return { ok: problems.length === 0, problems };
}

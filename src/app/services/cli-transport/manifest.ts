/**
 * 文件职责：**Adapter Manifest 能力合同（读侧）** —— 七家内置 CLI adapter 的能力元数据
 *   投影成**同一形状**，每项能力显式携带证据状态与证据引用/诊断说明。
 *   证据权威来源：reports/agent-compat/task-217-01/probe.json（真实探测归档）+
 *   src/app/services/cli-transport/adapters/__fixtures__/task-217-01/（固定真实样例）。
 * 输入：一个内置 adapter（或种类）+ 可选的探测读回（agent-detector 的 AgentProbeReadback）。
 * 输出：AdapterManifest（launch path / 安装来源 / 版本 / auth / 诊断 / 可指挥性 / 机器事件 /
 *   最终结构化输出 / session / 视觉 / 模型 / 提交与交付模式 —— 每项都带证据状态）。
 * 禁止事项：
 *   1. 在这里做 IO —— 本文件纯 TS（类型 + 纯函数 + 静态证据表），探测读回由调用方注入；
 *   2. 把 help / 文档声明写成 verified —— 证据状态词表五值语义见下，绝不混淆；
 *   3. 把未探测写成 unsupported —— 没证据就 unknown；unsupported 只给「明确没有」的能力；
 *   4. 读取 / 输出 / 持久化任何 token / key / cookie —— 认证面**只查存在性**
 *      （指示文件在不在 / 环境变量名在不在，绝不读凭据内容）；观测未到位时 auth 保持
 *      unknown，观测值的口径见 {@link withAuthObservation}（不许被「猜」成 verified）；
 *   5. 认识自定义 agent —— 自定义段（`custom:<id>`）不属于七家内置合同，进来就抛。
 *
 * 证据状态词表（五值，固定；语义互斥）：
 *   - verified   ：代码行为 + 固定真实 fixture / 本任务可重放测试支持（实测）；
 *   - documented ：只有文档或 help（拼写/能力有出处，但无真实样例进仓）；
 *   - unknown    ：尚未探测或证据不足；
 *   - unsupported：明确没有该能力（有明确负向证据）；
 *   - blocked    ：已知阻塞（例：MiniMax 探测的认证阻塞 —— 见 probe.json vendors.minimax；
 *                  MiniMax 自 task_217_02_02 起是内置七家之一，auth 按实测为 blocked）。
 *
 * @since task_217_02_01（Agent 兼容②a）
 */

import type { BuiltinAgentKind } from '../../../core/types';
import type { AgentProbeReadback, AuthObservation, InstallSourceKind } from '../agent-detector';

import { CLI_ADAPTER_FACTORIES, type CliAdapterOptions } from './adapters';
import { opencodeE2eFixture } from './adapters/capability';
import {
  CUSTOM_PERMISSION_MODES,
  isCustomPermissionMode,
  type CustomAgentAdapterSpec,
  type CustomPermissionMode,
} from './adapters/custom';
import type { SessionTailFormat } from './executor-capabilities';
import type { CliAdapter, CliOutputMode } from './transport';

// ============================================================================
// 证据状态词表
// ============================================================================

/** 五值证据状态词表（运行时可枚举的一份 —— 单测据此断言词表齐全且互斥）。 */
export const CAPABILITY_EVIDENCE_STATUSES = [
  'verified',
  'documented',
  'unknown',
  'unsupported',
  'blocked',
] as const;

export type CapabilityEvidenceStatus = (typeof CAPABILITY_EVIDENCE_STATUSES)[number];

/** 状态守卫：词表外的值（含形近词）一律不认。 */
export function isCapabilityEvidenceStatus(value: unknown): value is CapabilityEvidenceStatus {
  return (CAPABILITY_EVIDENCE_STATUSES as readonly unknown[]).includes(value);
}

/** 一条能力的证据声明：状态必填，出处/口径说明可选（有界文本，无秘密）。 */
export interface CapabilityClaim {
  readonly status: CapabilityEvidenceStatus;
  /** 口径说明：这个状态到底断言了什么（例如「实测无 result 信封」）。 */
  readonly note?: string;
  /** 证据引用：fixture 路径 / probe.json 锚点 / 文档或测试出处（repo 相对路径[#片段]）。 */
  readonly evidence?: readonly string[];
}

/** 带值的能力字段（本机事实：launch path / installSource / version / auth）。 */
export interface ManifestValueField<T> extends CapabilityClaim {
  /** 事实值；status ≠ verified 时允许为 null（不编值）。 */
  readonly value: T | null;
}

// ============================================================================
// 自定义段（custom:<id>）能力投影（@since task_1797729270906_42 · P1 四面开放）
// ============================================================================

/** 自定义段 capability 投影的五面（四面开放 + 权限记账面）。 */
export interface CustomManifestCapabilities {
  /** 面① session：声明 resume-flag ⇒ verified（探针 argv 可实测）；未声明 ⇒ unsupported。 */
  readonly session: CapabilityClaim;
  /** 面② stdin：声明 stdinPayload ⇒ verified（runtime 接线 + 真管道证据）；未声明 ⇒ unsupported。 */
  readonly stdin: CapabilityClaim;
  /** 面③ schema：声明 responseSchema ⇒ documented（本地校验已接线，非 CLI 旗标能力）；未声明 ⇒ unsupported。 */
  readonly schema: CapabilityClaim;
  /** 面④ permission：声明词表内 mode ⇒ documented（记账面，权限执行归 CLI 本体）；未声明 ⇒ unsupported。 */
  readonly permission: CapabilityClaim;
}

/**
 * 把一个自定义注册行投影成**五值证据状态**的 capability 声明组（纯函数 —— 不 IO、不探测）。
 * why 不进七家的 ADAPTER_MANIFEST_EVIDENCE：custom 的 kind 动态（`custom:<id>`），
 *   七家表是静态证据表（文件头禁令：认识自定义 agent 就抛 —— 本函数**另起一份**，
 *   不触碰那张表）。证据状态词表与 {@link CAPABILITY_EVIDENCE_STATUSES} 同一份（单一真相）。
 *
 * 状态口径（不冒充、不粉饰 —— 文件头第 2/3 条禁令）：
 *   - verified 只给「代码行为 + 本任务可重放测试支持」的两面：session（探针 argv 实测）、
 *     stdin（P1-4 既有真管道接线 + renderCustomRunArgv 移除 prompt 可实测）；
 *   - schema / permission 是**声明 + 代码自守卫**面（无 CLI 旗标事实）⇒ documented；
 *   - 未声明面一律 unsupported（明确没有 —— 有明确负向证据：门禁拒 + 探针 sessionId 不进 argv）。
 */
export function projectCustomManifestCapabilities(
  spec: CustomAgentAdapterSpec
): CustomManifestCapabilities {
  const testEvidence: readonly string[] = [
    'src/app/services/cli-transport/adapters/__tests__/custom-p1-four-faces.test.ts',
  ];
  const sessionDeclared = spec.session !== undefined;
  const stdinDeclared = spec.stdinPayload === true;
  const schemaDeclared = spec.responseSchema !== undefined;
  const permissionDeclared = spec.permission !== undefined;
  return {
    session: sessionDeclared
      ? {
          status: 'verified',
          note: `声明 <${String(spec.session?.flag)}> <sessionId> 成对进 argv（探针 sessionId 实测进 argv；未声明时基线「buildArgs 忽略 sessionId」逐字保持）。`,
          evidence: testEvidence,
        }
      : {
          status: 'unsupported',
          note: '未声明 session：buildArgs 忽略 sessionId（自定义段无会话语义）—— 探针 sessionId 不进 argv。',
        },
    stdin: stdinDeclared
      ? {
          status: 'verified',
          note: '声明 stdinPayload：prompt 不进 argv，runtime 作为 stdin 载荷交进程工厂（真 stdin 管道，P1-4 已接线并有真 spawn 证据）。',
          evidence: [
            'src/app/services/cli-transport/__tests__/custom-p1-4-wiring.test.ts',
            ...testEvidence,
          ],
        }
      : {
          status: 'unsupported',
          note: '未声明 stdinPayload：prompt 走 argv，stdin 保持 ignore（载荷无消费者）。',
        },
    schema: schemaDeclared
      ? {
          status: 'documented',
          note: '声明 responseSchema：整段输出先过 adapter 本地 schema 校验（失败 → error 事件）再走既有解析；不是 SpawnOptions.responseSchema 的 CLI 旗标能力（custom 不声明 responseSchemaSupport —— 调用方另传 schema 仍按 capability_unsupported 快速失败）。',
          evidence: testEvidence,
        }
      : {
          status: 'unsupported',
          note: '未声明 responseSchema：模板由注册方自定义，仓内不认任何 schema 旗标。',
        },
    permission: permissionDeclared && isCustomPermissionMode(spec.permission?.mode)
      ? {
          status: 'documented',
          note: `声明 permission=${String(spec.permission?.mode)}（${CUSTOM_PERMISSION_MODES.join('/')} 词表内）：口径为注册方对 CLI 的承诺，本仓不代注入权限旗标 —— custom 权限面是「如实记账」面，权限执行归 CLI 本体。`,
          evidence: testEvidence,
        }
      : {
          status: 'unsupported',
          note: `未声明 permission（词表 ${CUSTOM_PERMISSION_MODES.join('/')}）：自定义段无权限面，本仓不注入权限旗标。`,
        },
  };
}

// ============================================================================
// Manifest 形状（七家同形）
// ============================================================================

export type AdapterDeliveryMode = 'worker-commit-and-snapshot' | 'snapshot-only';

/**
 * ============ 逐能力维度合同（@since task_1797897779014_23 · S2）============
 *
 * why 要写在这里：本文件是 manifest 侧的**证据状态**投影，能力声明注册表
 *   （adapters/capability-registry.ts）是**能力等级**声明 —— 两侧各说一半，
 *   过去只靠「key 集合 + streaming」两项守卫搭着，中间五六个维度没人管。
 *   这里把两侧的对照关系**写在数据旁边**，契约测试
 *   （src/app/__tests__/cli-transport-compat-contract-p0.test.ts）逐维度双向断言。
 *
 * 四个维度（registry 侧词表 ⇒ manifest 侧词表）：
 *
 * | 维度 | registry 侧（能力等级） | manifest 侧（证据状态） | 语义同一件事吗 |
 * |------|------------------------|------------------------|----------------|
 * | ① 机器事件 | `streaming`（line-events / whole-document / plain-text） | `capabilities.machineEvents.status` | **同一件**：stdout 有没有机器可读事件流。line-events/whole-document ⇒ 有；plain-text ⇒ 没有。 |
 * | ② 结构化输出 | `schema`（wired / cli-supported-not-wired / unsupported） | `capabilities.finalStructuredOutput.status` | **不同件但有蕴含**：schema 讲「JSON Schema 终局校验旗标」，finalStructuredOutput 讲「终局输出的形状」⇒ 前者 wired ⇒ 后者必须有输出证据；但后者 verified 不代表前者被用过。 |
 * | ③ 会话 | `resume`（session-id-flag / server-persistent / none） | `capabilities.session.status` | **同一件**：会话 id 能否拿到并续接。 |
 * | ④ 安装来源 | `binary`（执行体） | `installSource`（来源分类） | **同一件**：执行体是谁 ⇒ 来源是什么（binary=npx ⇒ npx-runner；binary=mise ⇒ mise）。 |
 *
 * 口径纪律：
 *   1. 本文件只写**现状**（证据状态），不写期望；
 *   2. 「反向」不是「transpose」—— 两侧词表不同源，反向断言必须**逐条另立**（见契约测试的矩阵）；
 *   3. 证据状态五值（verified / documented / unknown / unsupported / blocked）的语义见文件头，
 *      本表不复制那套分级。
 */
/**
 * 会话读口定位（路径模板 + 读法）—— 探针 T1 的落点、读口链路的唯一形状。
 *
 * why 单独一个形状而不塞进 CapabilityClaim：CapabilityClaim 讲「证据状态」，
 *   这里讲「**读哪个路径、按哪种格式读**」⇒ 是带值字段（ManifestValueField），
 *   不是无值声明。未实测的执行体**整块缺席**（value=null + status=unknown），不是「有但空」。
 */
export interface SessionTailDescriptor {
  /** 读口路径模板（home 相对；含 <占位符>）。 */
  readonly path: string;
  /** 读法（怎么从那个路径读出事件）。 */
  readonly format: SessionTailFormat;
}

/** 能力声明组：可指挥性 / 机器事件 / 最终结构化输出 / session / 视觉 / 模型 / 交付。 */
export interface AdapterCapabilities {
  /** 可指挥性：headless 非交互能否真跑通（exit 0 级别的实测/文档）。 */
  readonly drivability: CapabilityClaim;
  /** 机器事件：stdout 是否有机器可读事件流（JSONL / NDJSON / JSON 文档）。 */
  readonly machineEvents: CapabilityClaim;
  /** 最终结构化输出：终局输出的准确口径（result 信封 / 纯文本 / final 事件）。 */
  readonly finalStructuredOutput: CapabilityClaim;
  /** session：外部会话 id 能否拿到并续接。 */
  readonly session: CapabilityClaim;
  /** 视觉（图片输入等）：当前全部未探测 —— unknown，不冒充其它状态。 */
  readonly vision: CapabilityClaim;
  /** 模型证据：模型归属能否从机器输出/证据链确立。 */
  readonly model: CapabilityClaim;
  /** 当前交付合同是否允许 worker 在通道内执行 git commit。 */
  readonly canCommit: ManifestValueField<boolean>;
  /** worker 自提交 + 收尾快照，或仅由宿主生成收尾快照。 */
  readonly deliveryMode: ManifestValueField<AdapterDeliveryMode>;
  /**
   * 活体旁支提问（探针 T3 判据的**证据态投影**；@since task_1798344639199_1）。
   *
   * why 与 {@link AdapterCapabilities.steer} 分开：steer 讲的是「adapter 有没有 steer 钩子」
   *   （CLI 侧），这里讲的是「**执行体自己的存储**里有没有注入口」（执行体侧）——
   *   两者是不同轴的事实，合成一个字段会把「CLI 没旗标」与「存储没注入口」混成一件事。
   */
  readonly canSteer: CapabilityClaim;
  /** 会话可读（探针 T2 判据的证据态投影；@since task_1798344639199_1）。 */
  readonly canReadSession: CapabilityClaim;
  /** 可探针（探针 T4 判据的证据态投影；@since task_1798344639199_1）。 */
  readonly canProbe: CapabilityClaim;
  /** 会话读口定位（探针 T1 判据的证据态投影；@since task_1798344639199_1）。 */
  readonly sessionTail: ManifestValueField<SessionTailDescriptor>;
}

/** 七家内置 adapter 的统一 Manifest 形状。 */
export interface AdapterManifest {
  /** 种类（内置七家词表内；custom 段不在本合同）。 */
  readonly kind: BuiltinAgentKind;
  /** 二进制文件名（与 adapter 实例逐字节一致 —— 形状不与实现漂移）。 */
  readonly binary: string;
  /** 缺省 stdout 形态（与 adapter 实例一致；kimi 缺省 text，streamJson 是显式选项）。 */
  readonly outputMode: CliOutputMode;
  /** 实际 launch path（本机事实：探测读回填充；缺省 unknown/null）。 */
  readonly launchPath: ManifestValueField<string>;
  /** 安装来源（本机事实：classifyInstallSource 分类；缺省 unknown/null）。 */
  readonly installSource: ManifestValueField<InstallSourceKind>;
  /** 版本（本机事实：版本命令实测解析；缺省 unknown/null）。 */
  readonly version: ManifestValueField<string>;
  /**
   * 认证方式：**未观测到时恒 unknown**（@since task_1797894913622_12 更正口径 ——
   * 探测器**确实**做认证观测（只查存在性），当时缺的是投影层丢字段，不是「探测器不探」；
   * 本单已把观测接进生产消费面，见 {@link withAuthObservation}）。
   * 观察到的认证线索（枚举名 / 自报方式）只进 note，不存任何凭据值。
   */
  readonly auth: ManifestValueField<string>;
  /** 探测诊断摘要（有界 + 脱敏；干净成功 = 空数组）。 */
  readonly probeDiagnostics: readonly string[];
  /** 本部署执行该通道前必须存在且非空的环境变量名；只声明名字，不读取或输出凭据值。 */
  readonly requiredEnv: readonly string[];
  /** 能力声明组。 */
  readonly capabilities: AdapterCapabilities;
}

// ============================================================================
// 证据引用出处（repo 相对路径；单测会逐条验证引用真实存在）
// ============================================================================

const FIXTURE_DIR = 'src/app/services/cli-transport/adapters/__fixtures__/task-217-01/';
/** task_219 的 dsh 端点夹具目录（自声明路由 + 桩上游实测；@since task_219）。 */
const DSH_ENDPOINT_FIXTURE_DIR = 'src/app/services/cli-transport/adapters/__fixtures__/task-219/';
const PROBE_REPORT = 'reports/agent-compat/task-217-01/probe.json';
const AGENT_MATRIX = 'docs/AGENT-MATRIX.md';
const ADAPTERS_TEST = 'src/app/__tests__/cli-transport-adapters.test.ts';
const DSH_TEST = 'src/app/__tests__/cli-transport-dsh.test.ts';
const TASK_SERVICE_TEST = 'src/app/__tests__/task-service.test.ts';
const WORKSPACE_LIFECYCLE = 'src/app/services/task-workspace-lifecycle-node.ts';
const DSH_SANDBOX_INCIDENT = 'reports/weak-model/task_222.md';

/** probe.json 锚点引用（#片段在单测里验证真实存在，防止引用造假）。 */
const probe = (fragment: string): string => `${PROBE_REPORT}#${fragment}`;
/** 固定真实 fixture 引用。 */
const fixture = (name: string): string => `${FIXTURE_DIR}${name}`;
/** task_219 的 dsh 端点 fixture 引用（@since task_219）。 */
const dshEndpointFixture = (name: string): string => `${DSH_ENDPOINT_FIXTURE_DIR}${name}`;
/** S3 codex 侧真机样例目录（codex 0.179.0 · `--output-schema <FILE>` 成功回合；@since task_1797916649390_17 入仓）。 */
const S3_CODEX_FIXTURE_DIR = 'src/app/services/cli-transport/adapters/__fixtures__/task-1797916649390_17/';
/** 重放 S3 codex 真机回合的守卫测试（第⑲例：终局 JSON 上送成 message，严格 JSON 校验面可用）。 */
const RESPONSE_SCHEMA_TEST = 'src/app/__tests__/cli-transport-response-schema-p0.test.ts';
/** 逐行重放 S3 codex 真机回合的契约测试（事件链形状 + adapter 逐行映射；@since task_1798356266188_11 · codex machineEvents 升档评估）。 */
const COMPAT_CONTRACT_TEST = 'src/app/__tests__/cli-transport-compat-contract-p0.test.ts';

/** S3 codex 侧真机样例引用（@since task_1798355196938_8 · codex finalStructuredOutput 升 verified；@since task_1798356266188_11 · machineEvents 升档评估 + drivability 文案归位）。 */
const s3CodexFixture = (name: string): string => `${S3_CODEX_FIXTURE_DIR}${name}`;

// ============================================================================
// 静态证据表（每家一份；本机事实字段缺省 unknown，由探测读回填充）
// ============================================================================

/** 本机事实模板字段：探测读回之前的缺省口径（unknown，不编值）。 */
const PENDING_LOCAL_FACT_NOTE = '本机事实：由探测读回填充（withProbeFacts），探测前为 unknown';

/** 每家 adapter 的静态证据行（认证/安装来源模板 + 六项能力声明）。 */
interface AdapterCapabilityEvidence {
  readonly auth: ManifestValueField<string>;
  readonly installSource: ManifestValueField<InstallSourceKind>;
  readonly requiredEnv: readonly string[];
  readonly capabilities: AdapterCapabilities;
}

/**
 * 未观测到时的 auth 口径（@since task_1797894913622_12 更正）。
 *
 * why 更正：旧文案写「现有探测器不执行认证探测 ⇒ auth 恒 unknown」—— **与代码事实矛盾**
 *   （探测器确实做认证观测，见 agent-detector.ts 的 observeAuthStatus；当时缺的是**投影层丢字段**，
 *   不是「探测器不探」）。现在的口径：认证面**只做存在性观测**（不读凭据内容、不跑真实认证调用）；
 *   观测未到位 ⇒ unknown；观测到位 ⇒ 由 {@link withAuthObservation} 按词表映射。
 */
const AUTH_UNPROBED_NOTE =
  '认证面只做存在性观测（只查指示文件 / 环境变量名在不在，不读凭据内容）；观测未到位时 auth 保持 unknown，线索只进 note，不存凭据值';

const WORKER_COMMIT_DELIVERY_CAPABILITIES = {
  canCommit: {
    status: 'unknown',
    value: null,
    note: '本清单未逐通道实测 worker 提交；交付提示不禁止自行 commit，宿主仍统一生成收尾快照。',
  },
  deliveryMode: {
    status: 'documented',
    value: 'worker-commit-and-snapshot',
    note: 'worker 可保留已有提交，Stratix settle() 统一生成 WIP 收尾快照。',
    evidence: [WORKSPACE_LIFECYCLE],
  },
} satisfies Pick<AdapterCapabilities, 'canCommit' | 'deliveryMode'>;

/**
 * 静态证据表（内置七家，key 与 BuiltinAgentKind 一一对应 —— 少一家会在单测暴露）。
 * 证据分级纪律：
 *   - 只有「固定真实 fixture / 归档真实探测 / 内嵌真实样例的可重放测试」支持 ⇒ verified；
 *   - 只有文档 / help / 代码注释级出处 ⇒ documented（evidence 必须给出处）；
 *   - 没证据 ⇒ unknown（不冒充 unsupported）；
 *   - verified / documented 的 evidence 必须非空（单测强制：无引用的状态不许可）。
 */
/**
 * 探针三格的证据出处（@since task_1798344639199_1）。
 *
 * - PROBE_MATRIX_EVIDENCE：能力矩阵草案 §2.1 的**公布实测表** —— 三格判定的出处；
 * - PROBE_VERIFY_REPORT：接入协议落地后的**实跑报告**（探针 T1–T5 真机留证）；
 * - PROBE_TOOL：探针工具落点（T1–T5 判据纯函数所在处）。
 *
 * why 两侧各写一份（registry 侧写判定等级、manifest 侧写证据状态）再由契约测试钉住：
 *   合成一份 = 投影自动一致 = 守卫形同虚设（改表不改码不会红）。
 */
const PROBE_MATRIX_EVIDENCE = 'reports/design/executor-capability-matrix.md#2.1';
const PROBE_VERIFY_REPORT = 'reports/executor-onboard/2026-12-27-verify.md';
const PROBE_TOOL = 'src/stratix-gateway/mcp/tools/executor-probe.ts';

/** 探针四字段的形状（供七家分组 satisfies 用）。 */
type ProbeCapabilityGroup = Pick<AdapterCapabilities, 'canSteer' | 'canReadSession' | 'canProbe' | 'sessionTail'>;

/**
 * 未实测执行体的**黑盒降级默认**投影（codex：草案 §2.1 未覆盖）。
 *
 * why 三格全 unknown 而不是 unsupported：unsupported 是「**明确没有**」（有明确负向证据），
 *   codex 是「**没测过**」⇒ 按文件头第 3 条禁令保持 unknown，不冒充 unsupported；
 *   能力级那侧落最保守档（三格全 no），证据态这侧落 unknown —— 两侧不混，各说各的真话。
 */
const UNMEASURED_PROBE_CAPABILITIES = {
  canSteer: {
    status: 'unknown',
    note: '未进实测矩阵（草案 §2.1 只盖六执行体）⇒ 黑盒降级默认：能力级三格全 no，本侧保持 unknown（没观测 ≠ 明确没有）。',
  },
  canReadSession: {
    status: 'unknown',
    note: '未实测 ⇒ 黑盒降级默认：能力级 canReadSession=no（读口不可信），本侧 unknown（没探测过，不编 unsupported）。',
  },
  canProbe: {
    status: 'unknown',
    note: '未实测 ⇒ 黑盒降级默认：能力级 canProbe=no（探活信号不可信），本侧 unknown。',
  },
  sessionTail: {
    status: 'unknown',
    value: null,
    note: '未实测 ⇒ 无读口定位（黑盒降级默认下整块缺席，不是「有但空」）。',
  },
} satisfies ProbeCapabilityGroup;

/** claude-code 的探针三格（矩阵 §2.1：steer=no / read=yes / probe=yes）。 */
const CLAUDE_PROBE_CAPABILITIES = {
  canSteer: {
    status: 'unsupported',
    note: '通道级实测无注入口：CLI 无 steer/inject/ask 旗标（矩阵 §2.1 判 no）⇒ 问进度回落「中止 + 续轮」或只读尾 20 条。',
    evidence: [PROBE_MATRIX_EVIDENCE, PROBE_TOOL],
  },
  canReadSession: {
    status: 'verified',
    note: '会话转写是 JSONL 追加流：实测读口能读出并解析最后 20 条事件（探针 T2 通过；实跑报告留证）。',
    evidence: [PROBE_MATRIX_EVIDENCE, PROBE_VERIFY_REPORT, PROBE_TOOL],
  },
  canProbe: {
    status: 'verified',
    note: '产出证据之外的探活信号存在：会话文件 mtime 增长 + 运行期进程树（探针 T4 通过；实跑报告留证）。',
    evidence: [PROBE_MATRIX_EVIDENCE, PROBE_VERIFY_REPORT, PROBE_TOOL],
  },
  sessionTail: {
    status: 'verified',
    value: { path: '~/.claude/projects/<slug>/<sessionId>.jsonl', format: 'jsonl' },
    note: '读口定位：Claude Code 转写文件（JSONL 追加流）；路径模板与读法同矩阵 §2.1 实测表逐字一致。',
    evidence: [PROBE_MATRIX_EVIDENCE, PROBE_VERIFY_REPORT],
  },
} satisfies ProbeCapabilityGroup;

/** kimi 的探针三格（矩阵 §2.1：steer=yes / read=yes / probe=yes）。 */
const KIMI_PROBE_CAPABILITIES = {
  canSteer: {
    status: 'verified',
    note: '存储面有旁支提问位（进程内能力；headless 通道接不到 ⇒ 通道接入走 notify_user 或等旗标）——矩阵 §2.1 判 yes。',
    evidence: [PROBE_MATRIX_EVIDENCE, PROBE_VERIFY_REPORT, PROBE_TOOL],
  },
  canReadSession: {
    status: 'verified',
    note: 'wire.jsonl 是 JSONL 追加流：实测读口能读出并解析最后 20 条事件（探针 T2 通过；实跑报告留证）。',
    evidence: [PROBE_MATRIX_EVIDENCE, PROBE_VERIFY_REPORT, PROBE_TOOL],
  },
  canProbe: {
    status: 'verified',
    note: '非产出证据的探活信号存在：presence/*.json（pid + startedAt）随会话落盘（探针 T4 通过；实跑报告留证）。',
    evidence: [PROBE_MATRIX_EVIDENCE, PROBE_VERIFY_REPORT, PROBE_TOOL],
  },
  sessionTail: {
    status: 'verified',
    value: { path: '~/.kimi-code/sessions/<wd>/session_<id>/agents/main/wire.jsonl', format: 'jsonl' },
    note: '读口定位：kimi 主代理 wire.jsonl（JSONL 追加流）；路径模板与读法同矩阵 §2.1 实测表逐字一致。',
    evidence: [PROBE_MATRIX_EVIDENCE, PROBE_VERIFY_REPORT],
  },
} satisfies ProbeCapabilityGroup;

/** codex 的探针三格（未实测 ⇒ 黑盒降级默认）。 */
const CODEX_PROBE_CAPABILITIES = UNMEASURED_PROBE_CAPABILITIES;

/** opencode 的探针三格（矩阵 §2.1：steer=yes / read=yes / probe=yes）。 */
const OPENCODE_PROBE_CAPABILITIES = {
  canSteer: {
    status: 'verified',
    note: '存储面有注入口：opencode.db 的 session_inbox 表（通道面 0 流量）——矩阵 §2.1 判 yes。',
    evidence: [PROBE_MATRIX_EVIDENCE, PROBE_TOOL],
  },
  canReadSession: {
    status: 'verified',
    note: 'opencode.db 的 session_message 表是事件流：读口能按 seq 取最后 20 条（探针 T2 通过；sqlite 一律 immutable=1 只读）。',
    evidence: [PROBE_MATRIX_EVIDENCE, PROBE_TOOL],
  },
  canProbe: {
    status: 'verified',
    note: '非产出证据的探活信号存在：opencode.db 的 mtime 增长 + serve 端口面（矩阵 §2.1 判 yes）。',
    evidence: [PROBE_MATRIX_EVIDENCE, PROBE_TOOL],
  },
  sessionTail: {
    status: 'verified',
    value: { path: '~/.local/share/opencode/opencode.db#session_message', format: 'sqlite' },
    note: '读口定位：opencode 状态库（sqlite；一律 immutable=1 只读打开）；路径与读法同矩阵 §2.1 实测表逐字一致。',
    evidence: [PROBE_MATRIX_EVIDENCE],
  },
} satisfies ProbeCapabilityGroup;

/** openclaw 的探针三格（矩阵 §2.1：steer=yes / read=yes / probe=partial）。 */
const OPENCLAW_PROBE_CAPABILITIES = {
  canSteer: {
    status: 'verified',
    note: '存储面有注入口：openclaw-agent.sqlite 的 session_pending_inputs 表（通道面 0 流量）——矩阵 §2.1 判 yes。',
    evidence: [PROBE_MATRIX_EVIDENCE, PROBE_TOOL],
  },
  canReadSession: {
    status: 'verified',
    note: 'openclaw-agent.sqlite 的 transcript_events 是事件流：读口能按 seq 取最后 20 条（sqlite 一律 immutable=1 只读）。',
    evidence: [PROBE_MATRIX_EVIDENCE, PROBE_TOOL],
  },
  canProbe: {
    status: 'documented',
    note: '**受限能力**：无心跳文件，靠 session_nodes.status + updated_at 顶上（矩阵 §2.1 判 partial）⇒ 落 documented（实测到部分面，不冒充完整能力）。',
    evidence: [PROBE_MATRIX_EVIDENCE, PROBE_TOOL],
  },
  sessionTail: {
    status: 'verified',
    value: { path: '~/.openclaw/agents/<agent>/agent/openclaw-agent.sqlite#transcript_events', format: 'sqlite' },
    note: '读口定位：openclaw 代理库（sqlite；一律 immutable=1 只读打开）；路径与读法同矩阵 §2.1 实测表逐字一致。',
    evidence: [PROBE_MATRIX_EVIDENCE],
  },
} satisfies ProbeCapabilityGroup;

/** dsh 的探针三格（矩阵 §2.1：steer=no / read=yes / probe=yes）。 */
const DSH_PROBE_CAPABILITIES = {
  canSteer: {
    status: 'unsupported',
    note: '通道级实测无注入口：CLI 无 steer/inject/ask 旗标（矩阵 §2.1 判 no）—— contract-question 回路方向相反（不是把指令注回执行体）。',
    evidence: [PROBE_MATRIX_EVIDENCE, PROBE_TOOL],
  },
  canReadSession: {
    status: 'verified',
    note: 'session.v4.jsonl.zstd 解压后是 JSONL 事件流：读口能取最后 20 条（探针 T2 通过；解压只读不改文件）。',
    evidence: [PROBE_MATRIX_EVIDENCE, PROBE_TOOL],
  },
  canProbe: {
    status: 'verified',
    note: '非产出证据的探活信号存在：session.v4.jsonl.zstd 的 mtime 增长（矩阵 §2.1 判 yes）。',
    evidence: [PROBE_MATRIX_EVIDENCE, PROBE_TOOL],
  },
  sessionTail: {
    status: 'verified',
    value: { path: '~/.dsh/sessions/<cwd-bucket>/session-<uuid>/session.v4.jsonl.zstd', format: 'zstd-jsonl' },
    note: '读口定位：dsh 会话文件（zstd 压缩 JSONL）；路径与读法同矩阵 §2.1 实测表逐字一致。',
    evidence: [PROBE_MATRIX_EVIDENCE],
  },
} satisfies ProbeCapabilityGroup;

/** minimax 的探针三格（矩阵 §2.1：steer=partial / read=yes / probe=yes）。 */
const MINIMAX_PROBE_CAPABILITIES = {
  canSteer: {
    status: 'documented',
    note: '**受限能力**：存储面有 sidechats，通道面无入口（矩阵 §2.1 判 partial）⇒ 落 documented（实测到部分面，不冒充完整能力）。',
    evidence: [PROBE_MATRIX_EVIDENCE, PROBE_TOOL],
  },
  canReadSession: {
    status: 'verified',
    note: 'messages.jsonl 是 JSONL 事件流：读口能读出并解析最后 20 条事件（探针 T2 通过；实跑报告留证）。',
    evidence: [PROBE_MATRIX_EVIDENCE, PROBE_VERIFY_REPORT, PROBE_TOOL],
  },
  canProbe: {
    status: 'verified',
    note: '非产出证据的探活信号存在：runtime-owner-leases/*.owner（租约）+ messages.jsonl（矩阵 §2.1 判 yes）。',
    evidence: [PROBE_MATRIX_EVIDENCE, PROBE_TOOL],
  },
  sessionTail: {
    status: 'verified',
    value: { path: '~/.minimax/v2/sessions/YYYY/MM/DD/…-session_*/messages.jsonl', format: 'jsonl' },
    note: '读口定位：mcode 会话消息流（JSONL）；路径与读法同矩阵 §2.1 实测表逐字一致。',
    evidence: [PROBE_MATRIX_EVIDENCE],
  },
} satisfies ProbeCapabilityGroup;


export const ADAPTER_MANIFEST_EVIDENCE: Readonly<Record<BuiltinAgentKind, AdapterCapabilityEvidence>> = {
  'claude-code': {
    auth: {
      status: 'unknown',
      value: null,
      note: `${AUTH_UNPROBED_NOTE}。task_217_01 样例 init 事件自报 apiKeySource=ANTHROPIC_API_KEY（枚举名，无密钥值）——fixture 证据，不外推为所有机器事实。本机事实：claude CLI 认证由 ~/.claude/settings.json 的 env 提供 ANTHROPIC_API_KEY/ANTHROPIC_BASE_URL，服务进程 env 非必要；2026-12-13 08:04 观澜 task_1797120258220_3 completed 为证。`,
      evidence: [fixture('claude-stream-json-2.1.337-glm-5.3-flash.jsonl')],
    },
    installSource: { status: 'unknown', value: null, note: PENDING_LOCAL_FACT_NOTE },
    requiredEnv: [],
    capabilities: {
      ...WORKER_COMMIT_DELIVERY_CAPABILITIES,
      ...CLAUDE_PROBE_CAPABILITIES,
      drivability: {
        status: 'verified',
        note: '`claude -p` + `--output-format stream-json --verbose` 实测可指挥（G1/G2b/G3 exit 0）；无 --verbose 时 stream-json 直接 exit 1（G2a 反证）；stderr 每轮 unrecognized_model 提示不影响调用。',
        evidence: [
          probe('vendors.glm_on_claude_code.calls.G1_headless_json'),
          probe('vendors.glm_on_claude_code.calls.G2b_stream_verbose'),
          probe('vendors.glm_on_claude_code.calls.G2a_stream_no_verbose'),
          ADAPTERS_TEST,
        ],
      },
      machineEvents: {
        status: 'verified',
        note: 'stream-json 机器事件实测：system/init（session_id/版本/模型）→ thinking_tokens 心跳 → assistant → result；fixture 全量可重放。',
        evidence: [fixture('claude-stream-json-2.1.337-glm-5.3-flash.jsonl')],
      },
      finalStructuredOutput: {
        status: 'verified',
        note: 'result 信封实测（result=PONG-217-GLM、subtype=success、is_error=false）收尾；result 文本不重复上送成 message（assistant 已带同段文本）。`--json-schema` 已接线（task_1797456457006_1 · P0-3）：SpawnOptions.responseSchema ⇒ buildArgs 装配旗标（装配有单测证实），真实运行样例仍缺，不升档。',
        evidence: [fixture('claude-result-json-2.1.337-glm-5.3-flash.json'), probe('vendors.glm_on_claude_code.capabilities')],
      },
      session: {
        status: 'verified',
        note: 'init/result 事件携带 session_id；`--resume` 同 id 命中（G3 与 G1 同 session_id）；adapter 原样透传。',
        evidence: [
          fixture('claude-stream-json-2.1.337-glm-5.3-flash.jsonl'),
          fixture('claude-result-json-2.1.337-glm-5.3-flash.json'),
          probe('vendors.glm_on_claude_code.calls.G3_resume'),
        ],
      },
      vision: { status: 'unknown', note: '未探测（task_217_01 记录 vision=unknown），不冒充其它状态。' },
      model: {
        status: 'verified',
        note: '模型身份由机器输出自证：assistant.message.model 与 result.modelUsage["glm-5.3-flash"].canonicalModel = glm-5.3-flash（provider=firstParty）。',
        evidence: [
          fixture('claude-stream-json-2.1.337-glm-5.3-flash.jsonl'),
          fixture('claude-result-json-2.1.337-glm-5.3-flash.json'),
        ],
      },
    },
  },
  kimi: {
    auth: {
      status: 'unknown',
      value: null,
      note: `${AUTH_UNPROBED_NOTE}。task_217_01 记录 \`kimi provider list\` 自报 OAuth（managed:kimi-code / source=oauth；未读取凭据值）——归档证据，非本仓库探测器实测。`,
      evidence: [probe('vendors.kimi.auth_mode')],
    },
    installSource: { status: 'unknown', value: null, note: PENDING_LOCAL_FACT_NOTE },
    requiredEnv: [],
    capabilities: {
      ...WORKER_COMMIT_DELIVERY_CAPABILITIES,
      ...KIMI_PROBE_CAPABILITIES,
      drivability: {
        status: 'verified',
        note: '`kimi --prompt … --output-format stream-json` 实测可指挥（K2/K3 exit 0）；**普通 worker 缺省即该形态**（task_217_02_02 起 adapter 默认 stream-json，不再是整段纯文本）；`--prompt` 不可与 `--yolo` 同用（2.x 实测，adapter 也不传 --yolo）。',
        evidence: [
          probe('vendors.kimi.calls.K2_stream_json'),
          probe('vendors.kimi.calls.K3_resume'),
          fixture('kimi-stream-json-2.9.0.jsonl'),
          ADAPTERS_TEST,
        ],
      },
      machineEvents: {
        status: 'verified',
        note: '普通 worker 缺省走 `--output-format stream-json`（jsonl 逐行解析），实测 3 事件：system.version / assistant / session.resume_hint（fixture 可重放）；旧 text 兼容面（streamJson=false）仍在，但不再是默认执行面。',
        evidence: [fixture('kimi-stream-json-2.9.0.jsonl'), probe('vendors.kimi.calls.K2_stream_json')],
      },
      finalStructuredOutput: {
        status: 'verified',
        note: '终局输出实测为纯文本 assistant 消息，**无 result 信封**（最终 assistant 文本不是 result envelope；结构化仅到事件粒度）。kimi 无 JSON Schema 终局校验能力，不得谎称已支持。',
        evidence: [fixture('kimi-stream-json-2.9.0.jsonl'), probe('vendors.kimi.capabilities')],
      },
      session: {
        status: 'verified',
        note: 'stream-json 模式会话 id 在 session.resume_hint.session_id（id 原样透传）；text 兼容面仍在 stderr 尾行（To resume this session: kimi -r <id>）；`--session` 续接命中同 id（K3 跨轮记忆命中）。',
        evidence: [
          fixture('kimi-stream-json-2.9.0.jsonl'),
          fixture('kimi-text-stderr-2.9.0.txt'),
          probe('vendors.kimi.calls.K3_resume'),
        ],
      },
      vision: { status: 'unknown', note: '未探测（task_217_01 记录 vision=unknown），不冒充其它状态。' },
      model: {
        status: 'verified',
        note: '模型归属证据链（task_217_01）：非法别名启动期 exit 1（K4 负向对照，fixture 可重放）+ `provider list` 默认 kimi-code/k3.1-pro + 调用 exit 0。注意：stream-json 事件不含 model 字段，事件级模型自证不存在（适配器需知悉）。',
        evidence: [fixture('kimi-error-invalid-model-2.9.0.txt'), probe('vendors.kimi.model_selected')],
      },
    },
  },
  codex: {
    auth: { status: 'unknown', value: null, note: `${AUTH_UNPROBED_NOTE}。task_217_01 未覆盖 codex，无认证线索。` },
    installSource: { status: 'unknown', value: null, note: PENDING_LOCAL_FACT_NOTE },
    requiredEnv: ['NEWAPI_API_KEY'],
    capabilities: {
      ...WORKER_COMMIT_DELIVERY_CAPABILITIES,
      ...CODEX_PROBE_CAPABILITIES,
      drivability: {
        status: 'documented',
        note: 'headless 语义 `codex exec`（exec 即非交互模式）出自 docs/AGENT-MATRIX，另有真机 help 实读佐证（codex 0.179.0 `codex exec --help` 首行「Run Codex non-interactively」）；真机成功回合样例已入仓（__fixtures__/task-1797916649390_17/ · `turn.completed` 带 usage）。**维持 documented 不升 verified**（task_1798356266188_11 裁决）：exit 0 只有该目录 README 的口径（采集者标注），仓内**无机器可读的退出码产物**（无 probe.json 调用锚点、无 exit code 落盘文件）—— 对照 claude / kimi 的 verified 靠的是 probe.json 里逐次调用的 exit code。',
        evidence: [
          AGENT_MATRIX,
          s3CodexFixture('codex-0.179.0-exec-help.txt'),
          s3CodexFixture('codex-0.179.0-output-schema-turn.jsonl'),
          s3CodexFixture('README.md'),
        ],
      },
      machineEvents: {
        status: 'verified',
        note: '真机成功回合样例已入仓（__fixtures__/task-1797916649390_17/codex-0.179.0-output-schema-turn.jsonl · codex 0.179.0 · `codex exec --json` 的 stdout 逐字 · 6 行 JSONL）：完整事件链 `thread.started`（thread_id ⇒ session）→ `item.completed`（`agent_message` ⇒ message）→ `turn.completed`（带 usage），adapter 逐行重放成立（契约测试重放同一份样例）。**verified 的射程 = 新代 rollout v2 `type/item.*`**；不在射程内的两处如实点名：①旧代 `msg.*` 信封无真机样例，只有合成样例重放（task-1797444860067_17 · synthesized）；②本样例是无工具调用的单轮 ⇒ 工具事件（`command_execution` → tool_use / tool_result）同样只有合成样例重放。样例里 adapter 刻意不上送的四类：item 级 `error`（本样例为 severity=warning 的模型元数据告警 —— item 级形状不是事件级 error）、`reasoning`、`turn.started`、`turn.completed`。',
        evidence: [
          s3CodexFixture('codex-0.179.0-output-schema-turn.jsonl'),
          COMPAT_CONTRACT_TEST,
          RESPONSE_SCHEMA_TEST,
          ADAPTERS_TEST,
          AGENT_MATRIX,
        ],
      },
      finalStructuredOutput: {
        status: 'verified',
        note: '真机成功回合样例已入仓（__fixtures__/task-1797916649390_17/ · codex 0.179.0 · `--output-schema <FILE>` · exit 0 · turn.completed）：终局结构化结果在 `item.completed` → `agent_message` 的 **text 正文**（一串符合 schema 的 JSON），**无 result 信封、无 structured_output 旁字段**（与 claude 不同形）⇒ adapter 解析层原样上送成 message，严格 JSON 校验面直接可用（守卫测试第⑲例重放同一份样例）。`--output-schema` 吃文件路径、调用方落盘（task_1797456457006_1 · P0-3 接线）；本条只证「终局输出的形状」，不证 schema 旗标在生产路径被**真机**用过（本样例采自跑批脚本，argv 见同目录 argv.txt；reviewer 对 codex 自 mission_1798353012567_32 起走 **schema 面**——调用方层把 schema 落成临时文件传 responseSchemaPath，见 cli-transport/schema-file.ts；生产路径只有假工厂测试、无真机留证）。',
        evidence: [
          s3CodexFixture('codex-0.179.0-output-schema-turn.jsonl'),
          s3CodexFixture('codex-0.179.0-output-schema-argv.txt'),
          RESPONSE_SCHEMA_TEST,
          AGENT_MATRIX,
        ],
      },
      session: {
        status: 'documented',
        note: '`codex exec resume <id>` 拼写与 --help/文档一致（本机未装 codex，未实测续接，不臆改）。',
        evidence: [AGENT_MATRIX, ADAPTERS_TEST],
      },
      vision: { status: 'unknown', note: '未探测，无文档线索。' },
      model: { status: 'unknown', note: 'adapter 不带模型旗标，无模型归属证据。' },
    },
  },
  opencode: {
    auth: { status: 'unknown', value: null, note: `${AUTH_UNPROBED_NOTE}。task_217_01 未覆盖 opencode，无认证线索。` },
    installSource: { status: 'unknown', value: null, note: PENDING_LOCAL_FACT_NOTE },
    requiredEnv: [],
    capabilities: {
      ...WORKER_COMMIT_DELIVERY_CAPABILITIES,
      ...OPENCODE_PROBE_CAPABILITIES,
      drivability: {
        status: 'documented',
        note: '`opencode run` headless + serve 端口优先 / `--attach` 降级策略（AGENT-MATRIX 集成要点第 3 条）；降级路径有测试，真实调用样例不在本任务证据内。',
        evidence: [AGENT_MATRIX, ADAPTERS_TEST],
      },
      machineEvents: {
        status: 'documented',
        note: '2.6.4 **真机信封已入仓**（__fixtures__/task-1797632946535_6/）：事件行 = {type,timestamp,sessionID,载荷}，载荷在**顶层 part**，错误帧载荷是 error（401 provider.auth；429 provider.free-limit 另带 retryAfterMs）。**旧文案「仓内无固定真实 fixture」已失效**（task_1797897779014_23 · S2 修正 —— 能力声明早就引用了这些真机样例，是本投影面没跟上）。维持 documented 不升 verified：真机样例只到**信封层**，**成功回合**（text / tool_use 载荷）仍无真机样例。',
        evidence: [opencodeE2eFixture('opencode-2.6.4-run-exec-turn.jsonl'), ADAPTERS_TEST],
      },
      finalStructuredOutput: {
        status: 'documented',
        note: '`run --format json`；2.6.4 真机样例只到信封层（step_start + error 信封），**成功回合的终局输出仍无真机样例** ⇒ 维持 documented（task_1797897779014_23 · S2 更正旧文案「无真实样例 fixture」）。',
        evidence: [AGENT_MATRIX, opencodeE2eFixture('opencode-2.6.4-run-exec-turn.jsonl')],
      },
      session: {
        status: 'documented',
        note: 'session 由 server 天然持久（AGENT-MATRIX）；adapter `--session <id>` 与 --help 一致，未实测续接。',
        evidence: [AGENT_MATRIX, ADAPTERS_TEST],
      },
      vision: { status: 'unknown', note: '未探测，无文档线索。' },
      model: {
        status: 'documented',
        note: '`--model provider/model` 旗标存在（adapter + AGENT-MATRIX 调用形态）；无实测模型归属证据。',
        evidence: [AGENT_MATRIX, ADAPTERS_TEST],
      },
    },
  },
  openclaw: {
    auth: { status: 'unknown', value: null, note: `${AUTH_UNPROBED_NOTE}。task_217_01 仅经 OpenClaw 查 minimax-portal provider 元数据，未涉及 openclaw 自身认证探测。` },
    installSource: { status: 'unknown', value: null, note: PENDING_LOCAL_FACT_NOTE },
    requiredEnv: [],
    capabilities: {
      ...WORKER_COMMIT_DELIVERY_CAPABILITIES,
      ...OPENCLAW_PROBE_CAPABILITIES,
      drivability: {
        status: 'verified',
        note: '`openclaw agent --message --json` 经本机 gateway 真机两轮验证（task_055，2026-10-25，openclaw 2026.4.2）；真实信封样例内嵌于既有测试可重放。`--local` 路径未实测。',
        evidence: [ADAPTERS_TEST, AGENT_MATRIX],
      },
      machineEvents: {
        status: 'verified',
        note: '输出为 pretty-print JSON 单文档（`--json`，json 模式而非 jsonl）；gateway 实测信封（runId/status/result.payloads/meta.agentMeta）回放测试覆盖。',
        evidence: [ADAPTERS_TEST],
      },
      finalStructuredOutput: {
        status: 'verified',
        note: '文本在 result.payloads[].text、会话 id 在 result.meta.agentMeta.sessionId（task_055 实证形状，测试回放）。',
        evidence: [ADAPTERS_TEST],
      },
      session: {
        status: 'verified',
        note: '`--session-id` 自选 id 建同名会话且续发命中（task_055 两轮暗号记忆命中）；无 sessionId/agentId 时 prepare 种 uuid，避免落 gateway 主会话。',
        evidence: [ADAPTERS_TEST],
      },
      vision: { status: 'unknown', note: '未探测，无文档线索。' },
      model: {
        status: 'verified',
        note: '真实信封 result.meta.agentMeta 携带 provider/model 归属（task_055 样例内嵌于测试；TransportEvent 公共词表自 task_1797910368377_15 起带可选 model 键（实跑模型），但**网关路径**的解析器不填它 —— 只有 exec 信封顶层那个 model 会进事件流）。',
        evidence: [ADAPTERS_TEST],
      },
    },
  },
  dsh: {
    auth: {
      status: 'unknown',
      value: null,
      note: `${AUTH_UNPROBED_NOTE}。task_088 实测缺 key 时 turn_end reason=error（MISSING_CREDENTIAL）——负向证据；正常认证链路未探测。task_219：自声明路由下凭据按 apiKeyEnv 环境变量名解析，桩上游实测 Bearer 与变量值一致。`,
      evidence: [DSH_TEST],
    },
    installSource: {
      status: 'documented',
      value: 'npx-runner',
      note: 'dsh 无本地安装：探测口径即运行器 npx + 包可解析（AGENT_DETECTION_TARGETS 探 npx / `npx --no-install @deepseek-ai/dsh --version`，缺包报未安装）；真实 launch 路径仍以探测读回为准。',
      evidence: [AGENT_MATRIX, DSH_TEST],
    },
    requiredEnv: ['DEEPSEEK_API_KEY'],
    capabilities: {
      canCommit: {
        status: 'blocked',
        value: false,
        note: '当前交付合同不支持 dsh worker 自行 git commit：历史沙箱曾拒绝共享 gitdir 写入；即使共享白名单后来补了 gitdir 写洞，专用 dsh 真机复验完成前也只承诺仅快照交付。',
        evidence: [DSH_SANDBOX_INCIDENT, TASK_SERVICE_TEST],
      },
      deliveryMode: {
        status: 'verified',
        value: 'snapshot-only',
        note: 'dsh 只改工作区文件，不执行 git commit、不造 bundle 或临时 GIT_DIR；交付由 Stratix settle() 的 WIP 收尾快照完成。',
        evidence: [TASK_SERVICE_TEST, WORKSPACE_LIFECYCLE],
      },
      ...DSH_PROBE_CAPABILITIES,
      drivability: {
        status: 'verified',
        note: 'task_088 真机实测：新建 DSH_HOME 首次 `npx -y @deepseek-ai/dsh --profile headless --json` 跑通（profile 自动铺设）。',
        evidence: [AGENT_MATRIX, DSH_TEST],
      },
      machineEvents: {
        status: 'verified',
        note: 'NDJSON 运行事件：session/status 实测 + text/thinking/tool_call/tool_result 形状经 dsh-headless@0.2.1-rc.5 源码 projectJsonRun 双向印证；样例回放测试覆盖。真机 NDJSON 证据 = task-219 桩上游实测夹具（task_1797897779014_23 · S2 补进证据列：能力声明早就引用它，本投影面没跟上）。',
        evidence: [DSH_TEST, AGENT_MATRIX, dshEndpointFixture('dsh-0.2.2-rc.5-openai-gateway.jsonl')],
      },
      finalStructuredOutput: {
        status: 'verified',
        note: '`final` 事件携带最终答案（实测 + 源码双向印证）；adapter 不把 final 重复上送成 message（与 claude result 同口径）。',
        evidence: [DSH_TEST],
      },
      session: {
        status: 'verified',
        note: 'session 事件携带 sessionId（实测）；`--session-id` 未知 id 时 dsh 写顶层 error 事件并 exit 1（负向实测）；正向续接按 dsh 源码/文档口径。',
        evidence: [DSH_TEST, AGENT_MATRIX],
      },
      vision: { status: 'unknown', note: '未探测，无文档线索。' },
      model: {
        status: 'verified',
        note: '自声明路由下模型归属由配置确立：桩上游收到的请求体 model 与配置一致（task_219 夹具）。',
        evidence: [
          dshEndpointFixture('dsh-0.2.2-rc.5-openai-gateway.jsonl'),
          dshEndpointFixture('dsh-0.2.2-rc.5-openai-gateway-requests.json'),
        ],
      },
    },
  },
  minimax: {
    auth: {
      status: 'blocked',
      value: null,
      note: '官方 mcode CLI **自身无登录态**（MCODE5 exit 3：Sign in to MiniMax … Run `mcode login`）—— 这是「已知阻塞」，不是「明确没有该能力」（blocked ≠ unsupported）。凭据值全程未读取 / 未复制。',
      evidence: [probe('vendors.minimax.status'), fixture('mcode-exec-nocredentials-0.8.3.txt')],
    },
    installSource: {
      status: 'documented',
      value: 'mise',
      note: 'mcode 无本地安装：运行链 = mise（挑 node 版本）+ npx（按需拉包）。探测口径 = which 定位启动器（mise），版本命令跑 mcode 本身（0.8.3）。真实 launch 路径仍以探测读回为准。',
      evidence: [probe('vendors.minimax.official_cli_discovery.mcode'), ADAPTERS_TEST],
    },
    requiredEnv: [],
    capabilities: {
      ...WORKER_COMMIT_DELIVERY_CAPABILITIES,
      ...MINIMAX_PROBE_CAPABILITIES,
      drivability: {
        status: 'blocked',
        note: '**对真实模型执行**是 blocked：`mcode exec` 真实调用被凭据挡住（MCODE5 exit 3）。但安装/版本/help 面已实测可用（node26 下 `--version` → 0.8.3、`--help` / `exec --help` exit 0；node23 下静默失败，故默认走 mise exec node@26.14.0）。版本与帮助面按证据为 verified，真实执行为 blocked。',
        evidence: [
          probe('vendors.minimax.calls.MCODE2_node26_version'),
          probe('vendors.minimax.calls.MCODE4_exec_help'),
          probe('vendors.minimax.calls.MCODE5_exec_noauth'),
          fixture('mcode-exec-nocredentials-0.8.3.txt'),
        ],
      },
      machineEvents: {
        status: 'documented',
        note: '`mcode exec --output-format stream-json` 的旗标面出自 help 实读（MCODE4）；**真实事件样例缺失**（无登录态没跑成）⇒ 只 documented，不升 verified。adapter 按合同保守归一：system/session→只产 session、assistant 文本→message、tool_use/tool_result→工具事件、result.is_error=true→cli_error、未知形状→跳过。',
        evidence: [probe('vendors.minimax.calls.MCODE4_exec_help'), ADAPTERS_TEST],
      },
      finalStructuredOutput: {
        status: 'documented',
        note: 'help 实读存在 `--output-schema <schema>`（JSON Schema 文件路径或内联对象）与 `--output-format json|stream-json`；**本轮无成功样例** ⇒ documented（既不升 verified，也不谎称已真实生效）。',
        evidence: [probe('vendors.minimax.official_cli_discovery.mcode'), ADAPTERS_TEST],
      },
      session: {
        status: 'documented',
        note: 'help 实读存在 `exec --session <id>` / `--continue`（adapter 原样透传 id）；无登录态未实测续接 ⇒ documented。',
        evidence: [probe('vendors.minimax.calls.MCODE4_exec_help'), ADAPTERS_TEST],
      },
      vision: {
        status: 'documented',
        note: 'help 实读存在 `exec --file <path>`（附件，可重复）⇒ documented；本轮无成功样例，不升 verified。',
        evidence: [probe('vendors.minimax.calls.MCODE4_exec_help')],
      },
      model: {
        status: 'unknown',
        note: '无成功执行样例 ⇒ 无模型归属证据（help 里的 `--model provider/model` 只是旗标存在，不构成「本次调用用的哪个模型」的证据）。',
      },
    },
  },
};

// ============================================================================
// 投影入口
// ============================================================================

/** 可投影的 adapter 来源面（真实 CliAdapter 的子集形状）。 */
export type AdapterManifestSource = Pick<CliAdapter, 'kind' | 'binary' | 'outputMode'>;

/**
 * 把一个内置 adapter 投影成 Manifest（七家同形）。
 * binary / outputMode 取自 adapter 实例本身（形状不与实现漂移）；
 * 证据行来自静态证据表（kind 索引）—— custom 段不在表内，进来就抛（与 createAdapter 同口径）。
 */
export function projectAdapterManifest(adapter: AdapterManifestSource): AdapterManifest {
  const evidence = (ADAPTER_MANIFEST_EVIDENCE as Readonly<Partial<Record<string, AdapterCapabilityEvidence>>>)[
    adapter.kind
  ];
  if (!evidence) {
    throw new Error(
      `没有 ${String(adapter.kind)} 的 Adapter Manifest（静态证据表只盖内置七家；自定义段不属于本合同）`
    );
  }
  return {
    kind: adapter.kind as BuiltinAgentKind,
    binary: adapter.binary,
    outputMode: adapter.outputMode,
    launchPath: { status: 'unknown', value: null, note: PENDING_LOCAL_FACT_NOTE },
    installSource: evidence.installSource,
    version: { status: 'unknown', value: null, note: PENDING_LOCAL_FACT_NOTE },
    auth: evidence.auth,
    probeDiagnostics: [],
    requiredEnv: evidence.requiredEnv,
    capabilities: evidence.capabilities,
  };
}

/**
 * 按种类投影（经既有 adapter 注册表取真实实例 ⇒ binary/outputMode 与实现零漂移）。
 * options 走各 adapter 缺省（kimi 缺省 text 模式 —— 普通 worker 口径）。
 */
export function manifestForKind(
  kind: BuiltinAgentKind,
  options: CliAdapterOptions = {}
): AdapterManifest {
  return projectAdapterManifest(CLI_ADAPTER_FACTORIES[kind](options));
}

/**
 * 把一次探测读回（agent-detector.detectAgentReadback）并进 Manifest：
 * 填 launch path / installSource / version / 诊断。规则：
 *   - 路径/版本来自 which 与版本命令的**实测** ⇒ verified；
 *   - not-installed（which 明确没找到）⇒ unsupported（明确没有，不是 unknown）；
 *   - timeout / failed / 版本读不出 ⇒ unknown（未确认 ≠ 没装，绝不自动升 verified）；
 *   - installSource 分类为 other ⇒ unknown（路径真实但来源模式未定）；
 *   - auth 与六项能力声明**原样保留**（本函数**不改 auth**，也不改能力证据；认证观测走
 *     **另一条面** —— {@link withAuthObservation}，由生产接线在拿到记录面之后单独并入，
 *     这样既有三字段读回面的调用方一个字都不用改）。
 */
export function withProbeFacts(manifest: AdapterManifest, readback: AgentProbeReadback): AdapterManifest {
  if (readback.detection.kind !== manifest.kind) {
    throw new Error(`探测读回与 Manifest 种类不一致：${String(readback.detection.kind)} ≠ ${manifest.kind}`);
  }
  const { status, path, version } = readback.detection;
  const classification = readback.installSource;

  const launchPath: ManifestValueField<string> = path
    ? { status: 'verified', value: path, note: 'which 实测定位（探测读回）' }
    : status === 'not-installed'
      ? { status: 'unsupported', value: null, note: '本机未安装（which 明确无二进制）' }
      : {
          status: 'unknown',
          value: null,
          note:
            status === 'timeout'
              ? '探测超时，安装状态未确认（未知 ≠ 没装）'
              : status === 'failed'
                ? '探测执行失败，状态未确认'
                : PENDING_LOCAL_FACT_NOTE,
        };

  const sourceKnown = classification.kind !== null && classification.kind !== 'other';
  const installSource: ManifestValueField<InstallSourceKind> = sourceKnown
    ? { status: 'verified', value: classification.kind, note: classification.note ?? undefined }
    : {
        status: path ? 'unknown' : launchPath.status,
        value: null,
        note: path
          ? (classification.note ?? '路径不属于已知来源模式')
          : '无启动路径可分类（见 launchPath 状态）',
      };

  const versionField: ManifestValueField<string> = version
    ? { status: 'verified', value: version, note: '版本命令实测解析（parseVersion）' }
    : {
        status: 'unknown',
        value: null,
        note: status === 'timeout' ? '版本命令超时（安装已确认时路径仍可信）' : '版本未知（未探测到或读不出）',
      };

  return {
    ...manifest,
    launchPath,
    installSource,
    version: versionField,
    probeDiagnostics: readback.diagnostics,
  };
}

/**
 * 把一次**认证观测**并进 Manifest 的 auth 字段（@since task_1797894913622_12）。
 *
 * why 另起一个函数、而不是塞进 {@link withProbeFacts}：既有三字段读回面必须**逐字节不变**
 *   （零回退 —— gateway 的 onReadback 接线一个字都不用改），而认证观测随**记录面**
 *   （AgentProbeRecord：launchPath / auth / stages / 耗时）抵达 —— 两面分开走。
 *
 * 映射表（观测结论 → 五值证据状态词表；语义互斥）：
 *   - indicator-present ⇒ **verified**：实测到指示面在位（值 = 'indicator-present'）；
 *   - indicator-absent  ⇒ **unknown**：负向观测只覆盖**已登记的候选面**，证据不足以断言
 *     「该 CLI 不支持认证」⇒ 按 unknown 记（不冒充 unsupported —— 文件头第 3 条禁令）；
 *   - no-indicator      ⇒ **unknown**：该 CLI 未登记可观察面（T2/T3 只探测注册）⇒ 不猜、不编；
 *   - not-installed     ⇒ **unsupported**：本机未安装该 CLI ⇒ 认证面不适用（与 launchPath 同口径）。
 *
 * 两条红线（不可放宽）：
 *   1. **观测不得覆盖更强的静态事实**：静态 auth 为 'blocked'（minimax 实测 mcode exec 仍要求
 *      登录）时维持 blocked，只在 note 里补观测摘要 —— 指示面在位 ≠ 已登录。
 *   2. **未观测到 ⇒ 保持 unknown**：本函数不被调用时 auth 仍是静态 unknown，
 *      不许因为「装了」就把它猜成 verified。
 *
 * @param observation 探测器的一次认证观测（只含状态 + 文件名 / 变量**名**；绝不含凭据值）。
 */
export function withAuthObservation(manifest: AdapterManifest, observation: AuthObservation): AdapterManifest {
  // 红线 1：blocked 是更强的实测事实（mcode exec 仍要求登录）—— 观测只补 note，不改状态。
  if (manifest.auth.status === 'blocked') {
    return {
      ...manifest,
      auth: {
        ...manifest.auth,
        note:
          `${manifest.auth.note ?? ''} 观测补充（${observation.status}）：指示面在位 ≠ 已登录 —— 维持 blocked。`,
      },
    };
  }
  switch (observation.status) {
    case 'indicator-present':
      return {
        ...manifest,
        auth: {
          status: 'verified',
          value: observation.status,
          note: '探测观测：认证指示面在位（指示文件存在 / 环境变量名在位）；**未读取任何凭据内容** —— 存在 ≠ 凭据有效 ≠ 已登录。',
          evidence: [
            'src/app/services/agent-detector-auth.ts',
            'src/app/services/agent-detector.ts',
          ],
        },
      };
    case 'indicator-absent':
      return {
        ...manifest,
        auth: {
          status: 'unknown',
          value: null,
          note: '探测观测：已登记的候选指示文件与环境变量名都不在位（本机看起来没留下登录态）；**不据此断言该 CLI 不支持认证** —— 证据不足，仍按 unknown 记。',
        },
      };
    case 'no-indicator':
      return {
        ...manifest,
        auth: {
          status: 'unknown',
          value: null,
          note: '探测观测：该 CLI 未登记可观察的认证指示面（T2/T3 只探测注册）⇒ 不猜、不编。',
        },
      };
    case 'not-installed':
      return {
        ...manifest,
        auth: {
          status: 'unsupported',
          value: null,
          note: '本机未安装该 CLI（或安装状态未确认）⇒ 认证面不适用（与 launchPath 的 not-installed 同口径）。',
        },
      };
    default:
      // 词表外的观测结论：不猜、不编 —— 保持原样。
      return manifest;
  }
}

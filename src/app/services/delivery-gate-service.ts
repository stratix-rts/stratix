/**
 * 文件职责：**交付门禁执行服务的 Node 实现**（SAC C07，DESIGN §8.2 G1 / §8.5）—— pull 任务显式交付且相位落到
 *   completed 之后，由代码（不是 worker）按门禁表跑验证命令、落证据、做裁决：
 *   required 全过 ⇒ 放行（pipeline.stage = gates_passed）；没过且轮次未用尽 ⇒ 返修（spec 追加附注、
 *   任务重置回 queued、旧租约作废、上一轮工作区归档保留不销毁）；轮次用尽 ⇒ 转副驾（needs_copilot + 「需要你」条目）。
 *   改动清单碰保护路径 ⇒ 风险升档（task.risk 与 pipeline.risk 双写 + riskEscalated）。
 * 输入：完成的任务快照、core store 写面、按快照落库口、dataDir（缺省按运行时路径解析）、
 *   可注入的命令执行口 / git 口 / 时钟 / 日志 / kind 词表。
 * 输出：结构化裁决（skipped / workspace_missing / gates_passed / rework / needs_copilot）；
 *   证据落 `<dataDir>/task-artifacts/<taskId>/gates/r<attempt>-<n>.log` + `gates.json`。
 * 禁止事项：
 *   1. 在这里判「交付好不好」以外的内容 —— 门禁只跑配置与 delivery 合同里的命令；
 *   2. 把 worker 可控的文本拼进命令行 —— 命令字符串只来自 pipeline-config.json 与
 *      `task.workspace.delivery.verificationCommands`；worker 改动的文件清单经
 *      `SAC_CHANGED_FILES_FILE` 环境变量指向的清单文件交给命令（`xargs -0` 进 argv，
 *      不经 shell 展开；SAC_BASE_COMMIT / SAC_TASK_ID 同法注入）—— 防注入边界，docs/SAC-GATES.md；
 *   3. 新增任务相位 —— 返修回 queued / 转副驾挂 running 都是对既有相位的合法改写
 *      （状态机没有 completed → queued 入口且 task-machine 不在本切片写范围，故经 store 直写，
 *      与 patchPullTaskPipeline 同一先例；claim.epoch 同步 +1 作废旧 worker 的后续调用）；
 *   4. 挡交付 —— 工作区缺席 / 登记无条目 / 无门禁表等一切前置不满足都按「放行」收场，
 *      只记 skipped 与原因，绝不把任务卡死在 completed 里不动。
 *
 * ============ 门禁命令的沙箱（SAC B06b · REVIEW3 R3-04）============
 *   门禁跑的是 **worker 写的代码**：以前它在沙箱外跑，还带着网关进程的**完整环境变量**
 *   （凭据、令牌、内部地址全在里头）。Linux 上每条命令都经 **同一 bwrap 构造器**
 *   （cli-transport/pid-namespace-command.ts）进沙箱：只读根 + 最小可写集
 *   （工作区 + `<dataDir>/tmp` + `/tmp` + 工作区的 git 目录），env 收敛到白名单
 *   （PATH / HOME / LANG / TMPDIR + 命令自带的 SAC_* 注入）。
 *   非 Linux 没有 bwrap/PID namespace，记录可见降级说明后直接执行；证据中的 wrapper 如实记 unavailable。
 *   开关：`STRATIX_SANDBOX_RO=1` 缺省开；`=0` 回退旧形态（沙箱外 + 全量 env）。
 *
 * ============ 门禁 env 的 world 路径自持（STRATIX_WORLD_PATH）============
 *   门禁跑的是 worker 写的代码，而 worker 的工作区（task-workspaces/<id>/worktree）与
 *   **检出根**（sourceRoot）是兄弟目录 ⇒ sync-dev-fallback 的回退链（env → <仓>/stratix-world
 *   → <仓父目录>/stratix-world）在任务工区里常常三层全空 ⇒ 门禁的 typecheck 前置必红、
 *   任务被冤死（实测 task_1797781201079_33）。合同只能逐条内联 `STRATIX_WORLD_PATH=`，
 *   内联最容易漏 ⇒ 改成**门禁执行口自持**：buildGateEnv 解析 world 路径并注入 requestEnv
 *   （键名与现行内联口径一致）。显式配置（<dataDir>/gate-world.json）优先、可覆盖也可关闭；
 *   否则按 env → <仓>/stratix-world → <仓父目录>/stratix-world 探测，命中才注入。
 *   **不命中就不注入** —— 门禁 env 与今天逐字一致，不掩盖真红。
 *
 * ============ 门禁内存预算（A / B / C · @since task_1798080294260_21）============
 *   根因（reports/ops/2026-12-23-worker-gate-node-oom.md）：Node 按**整机内存**自估 V8 堆上限
 *   （≈4.3 GiB），而 worker 侧有 3 GiB 的 cgroup 硬限 ⇒ 门禁命令（tsc / eslint / jest）在堆里
 *   撞墙 ⇒ V8 `FatalProcessOutOfMemory` ⇒ SIGABRT + coredump（不是干净的失败）。
 *   本文件按报告 §5 A/B/C + §6 跨平台专节落地：
 *   A. **堆预算注入**：`NODE_OPTIONS=--max-old-space-size=<MB>` 是三平台一致的主抓手（不依赖
 *      cgroup / Job Object）⇒ 撞的是 V8 的软墙（可控失败），不是内核的硬墙（coredump）。
 *      注入点在**门禁命令 spawn 的 env 组装处**（buildGateEnv / 缺省执行口）。
 *   B. **门禁分类 × 内存档**：重门禁（typecheck / 全量 test）与轻门禁（lint / 格式）给不同的堆预算；
 *      预算再按已知硬限封顶（硬限 - 非堆预留）。
 *   C. **OOM 分类 + 退避**：逐条门禁按文本特征 + 退出码事实分类（heap_oom / cgroup_oom / timeout …），
 *      资源性失败**不做原样立即重试**：预算还能升 ⇒ 下一轮换更大的预算（升档依据 = 上一轮的
 *      OOM 证据，同一份事实不另立状态）；预算已到顶 ⇒ 标「需更大内存档」交调度层（转副驾）。
 *   跨平台：堆预算**显式化**（`<dataDir>/gate-memory.json` / 环境变量）+ **平台能力探测优雅降级**
 *      （Linux cgroup v2 有硬限；Windows Job Object 本仓未实现、macOS 无机制 ⇒ 只注入堆预算，
 *      并把降级写进证据与日志，不静默）。
 *   诊断（E）：退出码 / 超时 / 分类码 / 逐条堆预算 / 门禁所在 cgroup 的 memory.events 落进
 *      `gates.json`（既有证据面，不新造文件）。
 *
 * @since SAC C07（门禁执行器、保护路径、返修轮）；沙箱形态：@since SAC B06b；
 *   内存预算 / OOM 分类：@since task_1798080294260_21。
 */

import { execFile, spawn } from 'child_process';
import { existsSync, promises as fs, statSync } from 'fs';
import path from 'path';

import { normalizeRepoRelativePath } from '@stratix/task-engine';
import type { CharacterTask } from '@stratix/task-engine';

import {
  gateFailureSummary,
  runGates,
  type GateCommandRunner,
  type GateRunRecord,
} from '../../core/pipeline/gate-executor';
import {
  defaultGateTableConfig,
  findProtectedPathHits,
  gatesForKind,
  gatesFromDeliveryContract,
  raiseRiskToHigh,
  validateGateTableConfig,
  type GateTableConfig,
} from '../../core/pipeline/gate-table';
import { isPullTask } from '../../core/task';
import {
  gateReworkVerdict,
  pipelineAfterGateRework,
  pipelineAfterGatesExhausted,
  pipelineAfterGatesPassed,
} from '../../core/task/worker-result';

import {
  CGROUP_ROOT_DEFAULT,
  readSelfCgroupPath,
  readWorkerCgroupEvidence,
  resolveWorkerMemoryLimitConfig,
  WORKER_CGROUP_LIMIT_CONFIG_FILE,
} from './cli-transport/cgroup-limit';
import { killTree } from './cli-transport/node-process';
import {
  buildPidNamespaceInvocation,
  defaultSandboxWritableDirs,
  parseSandboxRoSwitch,
  readHostPidNamespace,
  SANDBOX_RO_ENV_VAR,
} from './cli-transport/pid-namespace-command';
import {
  detectSandboxAvailability,
  sandboxDegradationMessage,
} from './cli-transport/sandbox-availability';
import type {
  DeliveryGateOutcome,
  DeliveryGatePipelineInput,
  GateGitRunner,
} from './delivery-gate';
import { enqueueReviewTask } from './review-service';
import { resolveRuntimePaths } from './runtime-paths';
import { readTaskWorkspaceRegistry, type TaskWorkspaceRegistryEntry } from './task-workspace-lifecycle-node';
import { ledgerWorkspaceArchived } from './workspace-lifecycle-ledger-node';

/** 门禁命令原始输出的字节上限（证据 .log 落全量封顶，gates.json 只进 ≤4000 码点的尾部）。 */
const GATE_OUTPUT_MAX_BYTES = 1024 * 1024;
/** git 口的单次超时（与工作区登记处同量级）。 */
const GATE_GIT_TIMEOUT_MS = 10_000;
/** 等 settle 落登记的缺省窗口与轮询拍子（settle 是 completePullTask 事件回路里异步 kicked 的）。 */
const DEFAULT_WORKSPACE_WAIT_MS = 15_000;
const DEFAULT_WORKSPACE_POLL_MS = 250;
/** 失败摘要进 spec 附注 / 提问正文的码点预算（附注短、提问长 —— 提问是给副驾看的正文）。 */
const FAILURE_NOTE_MAX_CODE_POINTS = 600;
const FAILURE_QUESTION_MAX_CODE_POINTS = 2000;
/** taskId 的路径安全形状（登记处 safeTaskId 同一把尺；门禁目录名只用它拼）。 */
const SAFE_TASK_ID = /^[A-Za-z0-9_-]+$/;

export type { DeliveryGateOutcome, DeliveryGatePipelineInput, GateGitRunner } from './delivery-gate';

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** 临时文件 + rename 的原子写（JSON；与登记处 writeRegistry 同一手法）。 */
async function writeJsonAtomic(filePath: string, value: unknown): Promise<void> {
  const temporary = `${filePath}.tmp`;
  await fs.writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  await fs.rename(temporary, filePath);
}

/** 按码点截尾（复用执行器的预算切法，不切坏代理对）。 */
function clampCodePoints(text: string, budget: number): string {
  const points = Array.from(text);
  return points.length <= budget ? text : points.slice(0, budget).join('');
}

/** 读 `<dataDir>/pipeline-config.json`；缺席按缺省；坏文件 / 校验不过降级缺省 + 一次性告警。 */
async function loadGateTableConfig(
  dataDir: string,
  knownKinds: readonly string[] | undefined,
  logger: (line: string) => void,
): Promise<GateTableConfig> {
  const configPath = path.join(dataDir, 'pipeline-config.json');
  let raw: string;
  try {
    raw = await fs.readFile(configPath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return defaultGateTableConfig();
    logger(`[delivery-gate] pipeline-config.json 读取失败，降级为缺省门禁表：${describe(error)}`);
    return defaultGateTableConfig();
  }
  try {
    const verdict = validateGateTableConfig(JSON.parse(raw), knownKinds ? { knownKinds } : undefined);
    if (verdict.ok) return verdict.config;
    logger(`[delivery-gate] pipeline-config.json 不合法，降级为缺省门禁表：${verdict.problems.join('；')}`);
  } catch (error) {
    logger(`[delivery-gate] pipeline-config.json 不是合法 JSON，降级为缺省门禁表：${describe(error)}`);
  }
  return defaultGateTableConfig();
}

/**
 * 读 `<dataDir>/gate-world.json`（运行时显式配置面）：`{"worldPath": "<绝对路径>"}` = 覆盖、
 *   `{"worldPath": false}` = 关闭（即便回退链命中也不注入）；缺席 / 坏文件 = 未配置（走回退链）。
 * why 独立一个文件、不塞进 pipeline-config.json：那份是**门禁表**配置，
 *   缺 `gates` 键会按空表处理（所有 kind 落到 delivery 合同）⇒ 只想改 world 路径却顺手
 *   把门禁表清空是事故。world 路径与门禁表两件事、两处配置。
 */
async function loadWorldConfig(
  dataDir: string,
  logger: (line: string) => void,
): Promise<string | null | undefined> {
  const configPath = path.join(dataDir, WORLD_CONFIG_FILE);
  let raw: string;
  try {
    raw = await fs.readFile(configPath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return undefined;
    logger(`[delivery-gate] ${WORLD_CONFIG_FILE} 读取失败，按未配置处理：${describe(error)}`);
    return undefined;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    logger(`[delivery-gate] ${WORLD_CONFIG_FILE} 不是合法 JSON，按未配置处理：${describe(error)}`);
    return undefined;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    logger(`[delivery-gate] ${WORLD_CONFIG_FILE} 不是对象，按未配置处理`);
    return undefined;
  }
  const value = (parsed as { worldPath?: unknown }).worldPath;
  if (value === undefined) return undefined;
  if (value === false || value === null) return null; // 关闭
  if (typeof value === 'string') return value === '' ? null : value; // 空串 = 关闭
  logger(`[delivery-gate] ${WORLD_CONFIG_FILE} 的 worldPath 不是字符串/布尔，按未配置处理`);
  return undefined;
}

/**
 * 门禁命令的 env 白名单（SAC B06b · REVIEW3 R3-04）：门禁跑的是 **worker 写的代码**，
 *   以前带着网关进程的**完整环境变量**在沙箱外跑（凭据、令牌、内部地址全在里头）。
 *   沙箱形态下只给这五个：PATH（找 npm/npx）、HOME（npm 缓存与配置）、LANG（字符集）、
 *   TMPDIR（临时文件；缺省钉 `<dataDir>/tmp`，那也在可写白名单里）、
 *   NODE_OPTIONS（**堆预算旗标**；@since task_1798080294260_21 —— 值由本模块算出来，
 *   不继承宿主的，见 buildGateEnv 的说明）。
 *   另加命令自带的 `SAC_*` 注入（基点提交号 / 任务 id / 改动清单文件路径）。
 */
export const GATE_ENV_WHITELIST: readonly string[] = Object.freeze([
  'PATH',
  'HOME',
  'LANG',
  'TMPDIR',
  'NODE_OPTIONS',
]);

// ============================================================================
// 门禁内存预算（A / B / C 的同一条链；@since task_1798080294260_21）
// ---------------------------------------------------------------------------
// 根因（reports/ops/2026-12-23-worker-gate-node-oom.md）：Node 按**整机内存**自估 V8 堆上限
//   （≈4.3 GiB），而 worker 侧有 3 GiB 的 cgroup 硬限 ⇒ 门禁命令（tsc / eslint / jest）
//   在堆里撞墙 ⇒ V8 `FatalProcessOutOfMemory` ⇒ SIGABRT + coredump（不是干净的失败）。
// 修法（报告 §5 A/B/C + §6 跨平台专节）：
//   A. **堆预算注入**：`NODE_OPTIONS=--max-old-space-size=<MB>` 是**三平台一致**的主抓手
//      （不依赖 cgroup / Job Object）⇒ 堆超限时 V8 在堆内提前 GC 或报 JS 堆 OOM，
//      失败形态从「SIGABRT coredump」变成可控的命令失败。
//   B. **门禁分类 × 内存档**：重门禁（typecheck / 全量 test）要得多、轻门禁（lint / 格式）要得少；
//      预算再按**已知硬限**封顶（硬限 - 非堆预留）⇒ 预算永远小于硬限，撞的是 V8 的软墙不是内核的硬墙。
//   C. **OOM 分类 + 退避**：识别 V8 堆 OOM / cgroup OOM ⇒ 标资源性失败；
//      资源性失败**不做原样立即重试**（预算能升 ⇒ 下一轮换更大的预算；已到顶 ⇒ 标「需更大内存档」交调度层）。
// 跨平台（§6）：堆预算**显式配置 + 平台能力探测优雅降级** —— Linux 有 cgroup v2 硬限；
//   Windows 的 Job Object **本仓未实现**（⇒ 只注入堆预算，靠调度并发控制）；
//   macOS 无 per-process 硬内存限（⇒ 同上）。降级**必须留痕**，不许静默。
// ============================================================================

/** 门禁命令的负载分类（B：门禁分类内存档）。 */
export type GateWorkloadClass = 'heavy' | 'light' | 'generic';

/** 内存档（三档同名同义于 docs/design/worker-memory-budget-scheduling.md 的 ample/constrained/paused）。 */
export type GateMemoryTier = 'ample' | 'constrained' | 'tight';

/** 平台的进程内存硬限能力（跨平台探测）。 */
export type MemoryHardLimitCapability = 'cgroup-v2' | 'job-object' | 'none';

/** 门禁失败的分类码（C：OOM 失败分类）。 */
export type GateFailureClass =
  | 'heap_oom'
  | 'cgroup_oom'
  | 'timeout'
  | 'killed'
  | 'spawn_failed'
  | 'nonzero_exit'
  | 'none';

/** 显式堆预算的环境变量名（运维侧覆盖；单位 MB）。 */
export const GATE_HEAP_BUDGET_ENV_VAR = 'STRATIX_GATE_HEAP_BUDGET_MB';

/** 显式内存档的环境变量名（ample / constrained / tight）。 */
export const GATE_MEMORY_TIER_ENV_VAR = 'STRATIX_GATE_MEMORY_TIER';

/** 显式堆预算 / 内存档的运行时配置文件名（落在 `<dataDir>`，不进 git；免重启调预算的唯一入口）。 */
export const GATE_MEMORY_CONFIG_FILE = 'gate-memory.json';

/** V8 堆上限旗标（NODE_OPTIONS 里给的那一个）。 */
export const MAX_OLD_SPACE_SIZE_FLAG = '--max-old-space-size';

/** 非堆开销预留（字节）：堆之外还有原生内存 / 线程栈 / 代码段 ⇒ 堆预算不能顶到硬限。 */
export const GATE_NON_HEAP_RESERVE_BYTES = 512 * 1024 * 1024;

/** 各内存档 × 各负载类的缺省堆预算（MB）。 */
export const GATE_HEAP_BUDGET_MB_BY_TIER: Readonly<
  Record<GateMemoryTier, Readonly<Record<GateWorkloadClass, number>>>
> = Object.freeze({
  ample: Object.freeze({ heavy: 3072, light: 1536, generic: 2048 }),
  constrained: Object.freeze({ heavy: 2048, light: 1024, generic: 1536 }),
  tight: Object.freeze({ heavy: 1536, light: 768, generic: 1024 }),
});

/** 重门禁的识别词（typecheck / 全量 test / 构建 —— 吃内存的大头）。 */
const HEAVY_GATE_MARKERS: readonly string[] = [
  'jest',
  'vitest',
  'mocha',
  'tsc',
  'typecheck',
  'type-check',
  'tsc --noemit',
  'build',
];

/** 轻门禁的识别词（lint / 格式 / 文档链接 —— 吃内存的小头）。 */
const LIGHT_GATE_MARKERS: readonly string[] = [
  'eslint',
  'lint',
  'prettier',
  'format',
  'markdown',
  'md-link',
  'diff --check',
  'knip',
];

/** V8 堆耗尽的文本特征（Node / V8 的原始措辞；分类靠它，不靠猜）。 */
const HEAP_OOM_PATTERN =
  /javascript heap out of memory|reached heap limit|allocation failed|fatalprocessoutofmemory|heap out of memory|out of memory.*heap/i;

/** 内核 / cgroup 杀进程的文本特征（MEMCG 超限 ⇒ SIGKILL；措辞随内核版本变）。 */
const CGROUP_OOM_PATTERN =
  /memory cgroup out of memory|out of memory: killed process|oom-kill|oom_kill/i;

/**
 * 门禁命令的负载分类（B）。
 * why 需要分类：同一轮门禁里 `tsc` 与 `eslint` 的内存需求差一个量级 ⇒ 一个预算给两者
 *   必然有一边撞墙（重门禁被压死）或另一边浪费（轻门禁占着硬限）。
 */
export function classifyGateWorkload(command: string): GateWorkloadClass {
  const text = command.toLowerCase();
  let heavy = 0;
  let light = 0;
  for (const marker of HEAVY_GATE_MARKERS) if (text.includes(marker)) heavy += 1;
  for (const marker of LIGHT_GATE_MARKERS) if (text.includes(marker)) light += 1;
  if (heavy === 0 && light === 0) return 'generic';
  if (light === 0) return 'heavy';
  if (heavy === 0) return 'light';
  return heavy >= light ? 'heavy' : 'light';
}

/**
 * 平台能力探测（跨平台专节 §6.1）：这个平台能不能给进程设**内存硬限**。
 * - Linux：cgroup v2（memory.max）—— 本仓已实现（见 cli-transport/cgroup-limit.ts）。
 * - Windows：Job Object —— **本仓未实现** ⇒ 记成有名字但无实现（调用方据此降级）。
 * - macOS / 其它：无 per-process 硬内存限的通用机制 ⇒ 无。
 */
export function detectMemoryHardLimitCapability(platform: NodeJS.Platform): MemoryHardLimitCapability {
  if (platform === 'linux') return 'cgroup-v2';
  if (platform === 'win32') return 'job-object';
  return 'none';
}

/**
 * 把堆预算旗标并进 NODE_OPTIONS（**替换**既有的 `--max-old-space-size`，保留别的旗标）。
 * why 替换而不是叠加：叠加两个 `--max-old-space-size` 时 V8 取最后一个 ⇒ 结果不可预期；
 *   预算必须唯一（门禁的堆预算是**安全闸**，不许被命令自带的旗标顶掉）。
 */
export function mergeNodeOptions(existing: string | undefined, heapBudgetMb: number): string {
  const flags = (existing ?? '')
    .split(/\s+/)
    .filter((flag) => flag.length > 0 && !flag.startsWith(MAX_OLD_SPACE_SIZE_FLAG));
  flags.push(`${MAX_OLD_SPACE_SIZE_FLAG}=${heapBudgetMb}`);
  return flags.join(' ');
}

/**
 * 门禁失败的分类（C：OOM 失败分类码）。
 * 口径：**只认文本特征 + 退出码/信号事实**，不猜。
 * @returns 分类码 + 是否资源性失败（资源性失败不做原样立即重试）。
 */
export function classifyGateFailure(input: {
  readonly exit: number | null;
  readonly timedOut: boolean;
  readonly output: string;
}): { readonly code: GateFailureClass; readonly resourceExhausted: boolean } {
  const output = input.output ?? '';
  if (input.timedOut) return { code: 'timeout', resourceExhausted: false };
  if (HEAP_OOM_PATTERN.test(output)) return { code: 'heap_oom', resourceExhausted: true };
  if (CGROUP_OOM_PATTERN.test(output)) return { code: 'cgroup_oom', resourceExhausted: true };
  if (output.includes('进程启动失败')) return { code: 'spawn_failed', resourceExhausted: false };
  if (input.exit === null) {
    // 被信号杀死：退出码是 null。shell 的措辞是 `Killed` ⇒ 多半是内核 OOM 杀的（MEMCG 超限）。
    if (/killed/i.test(output)) return { code: 'cgroup_oom', resourceExhausted: true };
    return { code: 'killed', resourceExhausted: false };
  }
  if (input.exit !== 0) return { code: 'nonzero_exit', resourceExhausted: false };
  return { code: 'none', resourceExhausted: false };
}

/** 内存预算方案（本轮门禁用的堆预算与它的来源）。 */
export interface GateMemoryPlan {
  /** 内存档。 */
  readonly tier: GateMemoryTier;
  /** 档位来源（显式配置 / 环境变量 / 上一轮 OOM 升档 / worker 预算推导 / 缺省）。 */
  readonly source: 'explicit-config' | 'env' | 'prior-round-oom' | 'worker-budget' | 'default';
  /** 平台硬限能力。 */
  readonly capability: MemoryHardLimitCapability;
  /** 已知硬限（字节；null = 这个平台没有硬限或读不到）。 */
  readonly hardLimitBytes: number | null;
  /** 非堆预留（字节）。 */
  readonly nonHeapReserveBytes: number;
  /** 各负载类的堆预算（MB）。 */
  readonly budgets: Readonly<Record<GateWorkloadClass, number>>;
  /** 降级说明（平台无硬限 / 硬限读不到时如实写；不许静默）。 */
  readonly degradation: string | null;
  /** 上一轮是否撞过 OOM（本轮预算因此升档）。 */
  readonly priorRoundOom: boolean;
}

/** 内存预算方案的解析输入（各来源都可注入 ⇒ 单测不必碰真宿主）。 */
export interface GateMemoryPlanInput {
  /** 显式内存档（配置 / 环境变量给的值；给了就不被推导覆盖）。 */
  readonly tier?: GateMemoryTier;
  /** 显式堆预算（MB；给了就压过档位表）。 */
  readonly heapBudgetMb?: number;
  /** worker 侧硬限（字节；来自 worker 内存预算配置）。null/undefined = 不知道。 */
  readonly workerMemoryMaxBytes?: number | null;
  /** 平台（缺省当前进程平台）。 */
  readonly platform?: NodeJS.Platform;
  /** 上一轮是否撞过 OOM（撞过 ⇒ 档位升一级，换更大的预算重来）。 */
  readonly priorRoundOom?: boolean;
}

/** 档位升一级（tight → constrained → ample；到顶就不再升）。 */
function escalateTier(tier: GateMemoryTier): GateMemoryTier {
  if (tier === 'tight') return 'constrained';
  if (tier === 'constrained') return 'ample';
  return 'ample';
}

/** 由 worker 硬限推档（≥4 GiB ⇒ ample；≥2 GiB ⇒ constrained；更低 ⇒ tight）。 */
function tierFromWorkerLimit(limitBytes: number | null | undefined): GateMemoryTier {
  if (limitBytes === null || limitBytes === undefined || !Number.isFinite(limitBytes)) {
    return 'constrained'; // 读不到 ⇒ 保守档（不许拿「猜内存充足」当口径）。
  }
  if (limitBytes >= 4 * 1024 * 1024 * 1024) return 'ample';
  if (limitBytes >= 2 * 1024 * 1024 * 1024) return 'constrained';
  return 'tight';
}

/**
 * 解析本轮门禁的内存预算方案（**同一条链**：显式配置 → 环境变量 → worker 预算推导 → 缺省）。
 *
 * 口径：
 *   - 显式值（配置 / 环境变量）压过推导值 —— 运维要能钉死预算（跨平台专节 §6.3「堆预算显式化」）。
 *   - 上一轮撞过 OOM ⇒ 档位升一级（**退避**的一种：换更大的预算重来，不原样再撞）。
 *   - 已知硬限 ⇒ 堆预算封顶在「硬限 - 非堆预留」之下 ⇒ V8 撞软墙、内核不撞硬墙。
 *   - 平台没有硬限能力（Windows 未接 Job Object / macOS 无机制）⇒ **优雅降级**为「只注入堆预算」，
 *     并写下 degradation（留痕，不静默）。
 */
export function resolveGateMemoryPlan(input: GateMemoryPlanInput = {}): GateMemoryPlan {
  const platform = input.platform ?? process.platform;
  const capability = detectMemoryHardLimitCapability(platform);
  const explicitTier = input.tier;
  const explicitBudget =
    input.heapBudgetMb !== undefined &&
    Number.isFinite(input.heapBudgetMb) &&
    input.heapBudgetMb > 0
      ? Math.floor(input.heapBudgetMb)
      : undefined;

  let tier: GateMemoryTier;
  let source: GateMemoryPlan['source'];
  if (explicitTier !== undefined) {
    tier = explicitTier;
    source = 'explicit-config';
  } else if (input.priorRoundOom === true) {
    tier = escalateTier(tierFromWorkerLimit(input.workerMemoryMaxBytes));
    source = 'prior-round-oom';
  } else {
    tier = tierFromWorkerLimit(input.workerMemoryMaxBytes);
    source = input.workerMemoryMaxBytes === null || input.workerMemoryMaxBytes === undefined
      ? 'default'
      : 'worker-budget';
  }

  // 硬限：只有 Linux 的 cgroup 路径在本仓有实现；其它平台读不到 ⇒ null（降级）。
  const hardLimitBytes =
    capability === 'cgroup-v2' &&
    input.workerMemoryMaxBytes !== null &&
    input.workerMemoryMaxBytes !== undefined &&
    Number.isFinite(input.workerMemoryMaxBytes) &&
    input.workerMemoryMaxBytes > 0
      ? input.workerMemoryMaxBytes
      : null;

  const tierBudgets = GATE_HEAP_BUDGET_MB_BY_TIER[tier];
  let budgets: Record<GateWorkloadClass, number> = {
    heavy: tierBudgets.heavy,
    light: tierBudgets.light,
    generic: tierBudgets.generic,
  };
  if (explicitBudget !== undefined) {
    budgets = { heavy: explicitBudget, light: explicitBudget, generic: explicitBudget };
    source = 'explicit-config';
  } else if (hardLimitBytes !== null) {
    // 堆预算必须小于硬限（留出非堆开销）⇒ 撞的是 V8 的软墙，不是内核的硬墙。
    const capMb = Math.floor((hardLimitBytes - GATE_NON_HEAP_RESERVE_BYTES) / (1024 * 1024));
    if (capMb > 0) {
      budgets = {
        heavy: Math.min(budgets.heavy, capMb),
        light: Math.min(budgets.light, capMb),
        generic: Math.min(budgets.generic, capMb),
      };
    }
  }

  const degradation =
    capability === 'cgroup-v2'
      ? hardLimitBytes === null
        ? '当前平台支持 cgroup v2 硬限，但 worker 侧硬限未知（未读到）⇒ 只注入堆预算，靠调度并发控制'
        : null
      : capability === 'job-object'
        ? '当前平台 win32 的进程内存硬限（Job Object）本仓未实现 ⇒ 只注入堆预算，靠调度并发控制'
        : '当前平台无 per-process 内存硬限机制 ⇒ 只注入堆预算，靠调度并发控制';

  return {
    tier,
    source,
    capability,
    hardLimitBytes,
    nonHeapReserveBytes: GATE_NON_HEAP_RESERVE_BYTES,
    budgets,
    degradation,
    priorRoundOom: input.priorRoundOom === true,
  };
}

/** 显式配置的形状（`<dataDir>/gate-memory.json`）。 */
interface GateMemoryConfig {
  readonly heapBudgetMb?: number;
  readonly tier?: GateMemoryTier;
}

/**
 * 读 `<dataDir>/gate-memory.json`（显式堆预算 / 内存档）：`{"heapBudgetMb": 2048}`、
 *   `{"tier": "ample"}`；缺席 = 未配置（走推导链）；坏文件 = 未配置 + 告警（不猜）。
 * why 独立一个文件、不塞进 pipeline-config.json：那份是**门禁表**配置，
 *   缺键会按空表处理 ⇒ 只想调预算却顺手把门禁表清空是事故。
 */
async function loadGateMemoryConfig(
  dataDir: string,
  logger: (line: string) => void,
): Promise<GateMemoryConfig | undefined> {
  const configPath = path.join(dataDir, GATE_MEMORY_CONFIG_FILE);
  let raw: string;
  try {
    raw = await fs.readFile(configPath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return undefined;
    logger(`[delivery-gate] ${GATE_MEMORY_CONFIG_FILE} 读取失败，按未配置处理：${describe(error)}`);
    return undefined;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    logger(`[delivery-gate] ${GATE_MEMORY_CONFIG_FILE} 不是合法 JSON，按未配置处理：${describe(error)}`);
    return undefined;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    logger(`[delivery-gate] ${GATE_MEMORY_CONFIG_FILE} 不是对象，按未配置处理`);
    return undefined;
  }
  const record = parsed as { heapBudgetMb?: unknown; tier?: unknown };
  const config: { heapBudgetMb?: number; tier?: GateMemoryTier } = {};
  if (
    typeof record.heapBudgetMb === 'number' &&
    Number.isFinite(record.heapBudgetMb) &&
    record.heapBudgetMb > 0
  ) {
    config.heapBudgetMb = Math.floor(record.heapBudgetMb);
  }
  if (record.tier === 'ample' || record.tier === 'constrained' || record.tier === 'tight') {
    config.tier = record.tier;
  }
  return config;
}

/**
 * 上一轮是否撞过 OOM（**跨轮的退避依据**）：读同一任务上一轮的逐条门禁日志（`r<attempt-1>-*.log`），
 *   命中堆耗尽 / 内核 OOM 的文本特征 ⇒ 判 true。
 * why 读日志而不是加状态字段：门禁的证据文件本来就按轮次落盘（`r<attempt>-<n>.log`），
 *   那是**同一份事实**；另立状态字段等于把同一件事记两遍（真相源分裂）。
 */
async function detectPriorRoundResourceFailure(
  gatesDirectory: string,
  attempt: number,
): Promise<boolean> {
  if (attempt <= 1) return false;
  const prefix = `r${attempt - 1}-`;
  let names: string[];
  try {
    names = await fs.readdir(gatesDirectory);
  } catch {
    return false; // 目录读不到 ⇒ 没有证据（不猜）。
  }
  for (const name of names) {
    if (!name.startsWith(prefix) || !name.endsWith('.log')) continue;
    try {
      const raw = await fs.readFile(path.join(gatesDirectory, name), 'utf8');
      if (HEAP_OOM_PATTERN.test(raw) || CGROUP_OOM_PATTERN.test(raw)) return true;
    } catch {
      /* 单条读不到就跳过（不假装读到了）。 */
    }
  }
  return false;
}

/**
 * world 仓路径的环境变量键名（**键名与现行内联口径一致**）：合同里手写的
 *   `STRATIX_WORLD_PATH=<对端仓>`、scripts/sync-dev-fallback.mjs 读的是同一个键，
 *   门禁注入的就是它 ⇒ 门禁命令与合同内联拿到的是同一份口径。
 */
export const WORLD_PATH_ENV_VAR = 'STRATIX_WORLD_PATH';

/**
 * world 仓的**判定标记**（目录里得有这一层才算数）。
 * why 不用「目录存在」当判据：本仓里 `stratix-world` 是一个**未初始化的 gitlink**
 *   （mode 160000、仓内没有 .gitmodules 映射）⇒ 检出后它在工作树里是个**空目录**。
 *   只判「目录存在」会把那个空壳当命中 ⇒ 注入进去的路径没有 World 面 ⇒
 *   sync-dev-fallback 照样报「找不到 stratix-world 仓」⇒ 门禁照红（等于没修）。
 *   同一把尺：scripts/sync-dev-fallback.mjs 的 resolveWorldRoot 也是判 `src/hud` 在不在。
 */
const WORLD_MARKER_DIR = path.join('src', 'hud');

/**
 * 运行时显式配置文件名（落在 `<dataDir>`，不进 git）：
 *   `{"worldPath": "<绝对路径>"}` = 覆盖（不探测）；`{"worldPath": false}` = 关闭（不注入）。
 * 缺席 = 未配置 ⇒ 走回退链探测。
 */
const WORLD_CONFIG_FILE = 'gate-world.json';

/** world 路径的解析输入（显式配置 + env 取值来源 + 回退链的仓根候选）。 */
export interface GateWorldPathOptions {
  /** env 取值来源（缺省 `process.env`）。 */
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** 显式配置：非空字符串 = 覆盖（不探测）；null / 空串 = 关闭（不注入）；缺省 = 走回退链探测。 */
  readonly worldPath?: string | null;
  /** 回退链的「仓根」候选（按序）：每个仓根探 `<root>/stratix-world` → `<root>/../stratix-world`。 */
  readonly repoRoots?: readonly string[];
}

/** 这个候选是不是一个 world 仓（目录存在 + 标记层在；见 WORLD_MARKER_DIR 的 why）。 */
function isWorldRepo(candidate: string): boolean {
  try {
    if (!existsSync(path.join(candidate, WORLD_MARKER_DIR))) return false;
    return statSync(candidate).isDirectory();
  } catch {
    return false;
  }
}

/**
 * 解析门禁要注入的 world 仓路径（**门禁 env 自持**：门禁命令自己带 STRATIX_WORLD_PATH，
 *   不再靠合同逐条内联 —— 内联最容易漏，漏一次就冤死一单）。
 *   ① 显式配置优先：给了路径就覆盖（**不探测、也不校验存在** —— 路径写错时门禁照实红，
 *      不拿别的仓顶替）；给了 null / 空串就**关闭**（即便回退链命中也不注入）；
 *   ② 否则按 env → `<仓>/stratix-world` → `<仓父目录>/stratix-world` 顺序探测，
 *      命中（是 world 仓，见 isWorldRepo）即注入。
 * 探测不中 ⇒ 返回 null ⇒ 门禁 env 与今天逐字一致（不掩盖真红）。
 */
export function resolveGateWorldPath(options: GateWorldPathOptions): string | null {
  const explicit = options.worldPath;
  if (explicit !== undefined) {
    const trimmed = explicit === null ? '' : explicit.trim();
    if (trimmed === '') return null;
    return path.resolve(trimmed);
  }
  const source = options.env ?? process.env;
  const candidates: string[] = [];
  const fromEnv = source[WORLD_PATH_ENV_VAR];
  if (typeof fromEnv === 'string' && fromEnv.trim() !== '') candidates.push(fromEnv.trim());
  for (const root of options.repoRoots ?? []) {
    if (typeof root !== 'string' || root.trim() === '') continue;
    candidates.push(path.join(root, 'stratix-world'));
    candidates.push(path.join(path.dirname(root), 'stratix-world'));
  }
  for (const candidate of candidates) {
    if (isWorldRepo(candidate)) return path.resolve(candidate);
  }
  return null;
}

/** world 路径的注入项（命中才有；显式关闭时是空对象）。 */
function worldPathEnv(options: GateWorldPathOptions): Record<string, string> {
  const resolved = resolveGateWorldPath(options);
  return resolved === null ? {} : { [WORLD_PATH_ENV_VAR]: resolved };
}

/** 命令执行口的装配选项。 */
export interface GateCommandRunnerOptions {
  /** 数据目录（`<dataDir>/tmp` 是 TMPDIR 的缺省落点，也是白名单的一处）。 */
  readonly dataDir: string;
  /** 沙箱收紧（只读根 + 最小可写集）；缺省按 `STRATIX_SANDBOX_RO` 解析（缺省开）。 */
  readonly sandbox?: boolean;
  /** env 取值来源（缺省 `process.env`）。 */
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** 日志口（只记开关裁决，不回显环境变量的值）。 */
  readonly logger?: (line: string) => void;
  /** 平台覆盖（测试用；缺省取当前进程平台）。 */
  readonly platform?: NodeJS.Platform;
  /** world 仓路径的显式配置（覆盖 / 关闭）；缺省按回退链探测（见 resolveGateWorldPath）。 */
  readonly worldPath?: string | null;
  /** 回退链探测用的仓根候选（任务工作区目录 / 检出根）；缺省没有仓根 ⇒ 只探 env。 */
  readonly repoRoots?: readonly string[];
  /**
   * 内存预算方案（A/B 的注入值来源）；缺省 = 保守缺省档（heavy 2048MB / light 1024MB）。
   * why 缺省也有值：堆预算**必须显式**（跨平台专节 §6.3）——「让 Node 按整机内存自估」
   *   正是根因本身，不给值等于没修。
   */
  readonly memory?: GateMemoryPlan;
}

/**
 * 门禁命令的环境变量（白名单 + 命令自带注入；沙箱形态下**不再**继承网关的全量 env）。
 * @param nodeOptions 本轮的堆预算旗标（**算出来的**，不是继承宿主的）。
 *   why 不继承宿主的 NODE_OPTIONS：它是 V8 的旗标串（含 `--require` ⇒ 等于可执行代码），
 *   门禁跑的是 worker 写的代码 ⇒ 宿主旗标不许进沙箱；本模块只放**自己算的**堆预算。
 */
function buildGateEnv(
  options: GateCommandRunnerOptions,
  requestEnv: Readonly<Record<string, string>> | undefined,
  nodeOptions: string
): Record<string, string> {
  const source = options.env ?? process.env;
  const env: Record<string, string> = {};
  for (const key of GATE_ENV_WHITELIST) {
    if (key === 'TMPDIR') continue; // TMPDIR 单独钉（见下），不跟宿主的一起走。
    if (key === 'NODE_OPTIONS') continue; // 堆预算自己算（见上），不继承宿主。
    const value = source[key];
    if (value !== undefined && value !== '') env[key] = value;
  }
  // TMPDIR 钉 `<dataDir>/tmp`：它必定在可写白名单里（白名单缺省就含它），
  //   跟宿主那个不一定在白名单里的 TMPDIR 走 ⇒ 命令写临时文件会撞只读根。
  env.TMPDIR = path.join(options.dataDir, 'tmp');
  // world 路径自持：命中才注入（不命中 ⇒ env 与今天逐字一致，不掩盖真红）；
  //   命令自带的 requestEnv 后写 ⇒ 逐命令显式给的 STRATIX_WORLD_PATH 更优先。
  Object.assign(env, worldPathEnv(options));
  for (const [key, value] of Object.entries(requestEnv ?? {})) env[key] = value;
  // 堆预算最后写 ⇒ 命令自带的 NODE_OPTIONS 顶不掉预算（旗标由 mergeNodeOptions 合并过）。
  env.NODE_OPTIONS = nodeOptions;
  return env;
}

/**
 * 缺省命令执行口：`bash -lc` spawn，输出双向合并封顶 1MB，到点 SIGKILL（timedOut = true）。
 * 沙箱形态（SAC B06b）：整条命令经 **同一 bwrap 构造器** 进沙箱（只读根 + 最小可写集），
 *   env 收敛到白名单 —— 门禁跑的是 worker 写的代码，不该带着网关的全量环境变量在沙箱外跑。
 * @since SAC B06b 增加了沙箱形态与 env 白名单。
 */
export function createGateCommandRunner(options: GateCommandRunnerOptions): GateCommandRunner {
  const logger = options.logger ?? ((): void => undefined);
  const source = options.env ?? process.env;
  const parsed = parseSandboxRoSwitch(source[SANDBOX_RO_ENV_VAR]);
  if (options.sandbox === undefined && parsed.error !== undefined) {
    logger(`[delivery-gate] ${parsed.error}`);
  }
  const sandboxOn = options.sandbox ?? parsed.enabled;
  const sandboxAvailability = sandboxOn
    ? detectSandboxAvailability({ platform: options.platform })
    : null;
  if (sandboxAvailability?.available === false && sandboxAvailability.platform !== 'linux') {
    logger(`[delivery-gate] ${sandboxDegradationMessage(sandboxAvailability)}`);
  }
  // A/B：堆预算方案（缺省 = 保守缺省档；显式配置 / worker 预算推导由调用方给）。
  const memory = options.memory ?? resolveGateMemoryPlan({ platform: options.platform });
  if (memory.degradation !== null) {
    logger(`[delivery-gate] 内存预算降级：${memory.degradation}`);
  }
  return async (request) => {
    let spawnCommand = 'bash';
    let spawnArgs: readonly string[] = ['-lc', request.command];
    // 门禁分类（B）→ 本条命令的堆预算（A）。
    const workload = classifyGateWorkload(request.command);
    const heapBudgetMb = memory.budgets[workload];
    if (sandboxOn && sandboxAvailability?.available === false && sandboxAvailability.platform === 'linux') {
      return {
        exit: null,
        timedOut: false,
        output: `沙箱建立失败（fail closed，不回退宿主直跑）：${sandboxAvailability.reason ?? 'bwrap 不可用'}`,
      };
    }
    if (sandboxAvailability?.available) {
      // TMPDIR 的落点必须在白名单里，而白名单只给**已存在**的目录 ⇒ 先把它建出来。
      await fs.mkdir(path.join(options.dataDir, 'tmp'), { recursive: true });
      // 白名单：任务工作区（门禁的 cwd）+ `<dataDir>/tmp` + `/tmp` + 工作区的 git 目录。
      // Linux 上读不到宿主 ns 仍 fail closed；非 Linux 已在上方选择可见降级。
      try {
        const invocation = buildPidNamespaceInvocation(spawnCommand, spawnArgs, readHostPidNamespace(), {
          roRoot: true,
          writableDirs: defaultSandboxWritableDirs({
            worktreePath: request.cwd,
            dataDir: options.dataDir,
          }),
        });
        spawnCommand = invocation.command;
        spawnArgs = invocation.args;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return {
          exit: null,
          timedOut: false,
          output: `沙箱建立失败（fail closed，不回退宿主直跑）：${message}`,
        };
      }
    }
    const env = sandboxOn
      ? buildGateEnv(options, request.env, mergeNodeOptions(request.env?.NODE_OPTIONS, heapBudgetMb))
      : {
          ...source,
          ...worldPathEnv(options),
          ...(request.env ?? {}),
          NODE_OPTIONS: mergeNodeOptions(
            request.env?.NODE_OPTIONS ?? source.NODE_OPTIONS,
            heapBudgetMb,
          ),
        };
    return await new Promise((resolve) => {
      const child = spawn(spawnCommand, [...spawnArgs], {
        cwd: request.cwd,
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
        detached: process.platform !== 'win32',
      });
      let output = '';
      let truncated = false;
      let timedOut = false;
      const append = (chunk: Buffer): void => {
        if (output.length >= GATE_OUTPUT_MAX_BYTES) {
          truncated = true;
          return;
        }
        output += chunk.toString('utf8');
        if (output.length > GATE_OUTPUT_MAX_BYTES) {
          output = output.slice(0, GATE_OUTPUT_MAX_BYTES);
          truncated = true;
        }
      };
      child.stdout?.on('data', append);
      child.stderr?.on('data', append);
      const timer = setTimeout(() => {
        timedOut = true;
        // 杀整棵进程组（bwrap + bash + 孙进程），不是只杀直接子进程（R3-06）。
        killTree(child, 'SIGKILL');
      }, request.timeoutMs);
      child.on('error', (error) => {
        clearTimeout(timer);
        resolve({ exit: null, timedOut: false, output: `进程启动失败：${describe(error)}` });
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        if (truncated) output += `\n[stratix] 输出截断：超过 ${GATE_OUTPUT_MAX_BYTES} 字节`;
        resolve({ exit: code, timedOut, output });
      });
    });
  };
}

/** 缺省 git 口：execFile + 超时 + 16MB stdout（导出给 review-service 的裁决返修回收用同一把尺）。 */
export const execGateGit: GateGitRunner = (cwd, args) => {
  return new Promise<string>((resolve, reject) => {
    execFile(
      'git',
      args,
      { cwd, timeout: GATE_GIT_TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024, windowsHide: true },
      (error, stdout) => {
        if (error) reject(error);
        else resolve(stdout);
      }
    );
  });
};

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * 等 settle 把登记条目挪出 active（settle 在 completePullTask 的事件回路里异步 kicked；
 * 门禁要在它的 WIP commit 之后跑，否则 diff 漏最后一个提交）。
 * 条目**不存在 ⇒ 立即返回**（登记条目在认领时由 prepare 创建、settle 只改状态 —— 交付时该存在
 * 的条目不存在就是不存在，不会晚到）；条目还在 active 才轮询等 settle，等满窗口按现状继续。
 */
async function waitForSettledWorkspace(
  dataDir: string,
  taskId: string,
  waitMs: number,
  pollMs: number,
  now: () => number,
): Promise<{ entry: TaskWorkspaceRegistryEntry | null; waitTimedOut: boolean }> {
  const readEntry = async (): Promise<TaskWorkspaceRegistryEntry | null> => {
    const tasks = await readTaskWorkspaceRegistry(dataDir).catch((): readonly TaskWorkspaceRegistryEntry[] => []);
    return tasks.find((item) => item.taskId === taskId) ?? null;
  };
  let entry = await readEntry();
  if (!entry || entry.state !== 'active') return { entry, waitTimedOut: false };
  const deadline = now() + waitMs;
  while (now() < deadline) {
    await sleep(pollMs);
    entry = await readEntry();
    if (entry && entry.state !== 'active') return { entry, waitTimedOut: false };
  }
  return { entry, waitTimedOut: true };
}

/**
 * 返修前把上一轮的交付现场**挪开归档**，不销毁任何东西（R3-07）：
 *   `git worktree move` 把上一轮的 worktree 目录挪到 `-r<attempt>`（git 登记跟着走，内容
 *   一个字节不动），分支**原样保留**（上一轮的提交全在分支上）；worktree 清理只发生在任务
 *   终态，返修路径上没有 remove / prune / branch -D。
 * why 必须挪：认领侧 prepare 每次都硬跑 `worktree add -b <branch> <同一目录>`，分支已存在、
 *   目录已存在都会 fatal（实测）—— 路径必须腾出来，下一轮工作区才能在**同一路径**重建。
 * 下一轮怎么「接着干」：返修裁决把任务的 workspace 合同改写为 `branch = <branch>-r<round>`、
 *   `baseRef = 上一轮 HEAD`，prepare 在原路径新建 worktree 时基点就是上一轮的提交 ⇒ 新
 *   worker 打开工作区看到的是上一轮做完的样子（提交都在祖先链上），接着改，不是从零重做。
 * 挪不动（git 太老 / 目录被占）只记问题、按未归档处理：返修照常裁决，下一轮认领失败是
 * 可诊断的普通失败，不绑架返修。
 */
export async function archiveReworkWorkspace(
  dataDir: string,
  entry: TaskWorkspaceRegistryEntry,
  attempt: number,
  runGit: GateGitRunner,
  now: () => number,
  logger: (line: string) => void,
): Promise<{ readonly directory: string; readonly branch: string } | null> {
  if (entry.state !== 'retained') return null;
  const archivedDirectory = `${entry.directory}-r${attempt}`;
  const nextBranch = `${entry.branch}-r${attempt + 1}`;
  try {
    await runGit(entry.sourceRoot, ['worktree', 'move', entry.directory, archivedDirectory]);
  } catch (error) {
    logger(`[delivery-gate] 返修归档失败，上一轮工作区留在原位（${entry.taskId}）：${describe(error)}`);
    return null;
  }
  // 登记条目跟着挪（本地读-改-写，写整份文件；分支字段不动 —— 归档工作区仍在它上面）。
  try {
    const tasks = await readTaskWorkspaceRegistry(dataDir);
    const next = tasks.map((item) =>
      item.taskId === entry.taskId && item.state === 'retained'
        ? { ...item, directory: archivedDirectory, endedAt: new Date(now()).toISOString() }
        : item
    );
    await writeJsonAtomic(path.join(dataDir, 'task-workspaces', 'registry.json'), { version: 1, tasks: next });
  } catch (error) {
    logger(`[delivery-gate] 返修归档后登记处更新失败（${entry.taskId}）：${describe(error)}`);
  }
  // SAC W2 交付二：归档成功 ⇒ 落账 archived（门禁与评审两个调用点共用本函数，钩子挂一处盖两边）。
  // 记账是旁路：no-throw 纪律 + 本地再兜一层 —— 迁移落账的任何异常都不得改写归档的返回语义。
  try {
    await ledgerWorkspaceArchived(
      dataDir,
      {
        taskId: entry.taskId,
        path: archivedDirectory,
        branch: entry.branch,
        baseCommit: entry.baseCommit,
      },
      logger,
    );
  } catch (error) {
    logger(`[delivery-gate] 返修归档落账异常（${entry.taskId}）：${describe(error)}`);
  }
  return { directory: archivedDirectory, branch: nextBranch };
}

/** 计算这一轮证据的流水号：扫 `r<attempt>-<n>.log`，同 attempt 取最大 n + 1。 */
async function nextGateRunIndex(gatesDirectory: string, attempt: number): Promise<number> {
  try {
    const names = await fs.readdir(gatesDirectory);
    let max = 0;
    for (const name of names) {
      const match = /^r(\d+)-(\d+)\.log$/.exec(name);
      if (match && Number(match[1]) === attempt) max = Math.max(max, Number(match[2]));
    }
    return max + 1;
  } catch {
    return 1;
  }
}

/**
 * 交付门禁管线（completePullTask 成功收尾处 fire-and-forget 调用）。
 * 前置不满足一律 skipped（零写）；工作区缺席写一份「诚实降级」的 gates.json；
 * 其余按 跑门禁 → 落证据 → 升档 → 裁决 三步走。
 */
export async function runDeliveryGatePipeline(
  input: DeliveryGatePipelineInput
): Promise<DeliveryGateOutcome> {
  const { task } = input;
  const logger = input.logger ?? ((): void => undefined);
  const now = input.now ?? ((): number => Date.now());

  // ---- 守卫（全部零写）：非 pull / 无工作区配置的任务不在本切片门禁范围，交付照旧放行。 ----
  if (!isPullTask(task)) return { action: 'skipped', reason: 'not_pull' };
  if (task.workspace === undefined) return { action: 'skipped', reason: 'no_workspace' };
  if (!SAFE_TASK_ID.test(task.id)) return { action: 'skipped', reason: 'bad_task_id' };

  const dataDir = input.dataDir ?? resolveRuntimePaths().dataDir;
  const runGit = input.runGit ?? execGateGit;

  // ---- 等 settle 落登记（超时按现状继续，证据里如实记）。 ----
  const { entry, waitTimedOut } = await waitForSettledWorkspace(
    dataDir,
    task.id,
    input.workspaceWaitMs ?? DEFAULT_WORKSPACE_WAIT_MS,
    input.workspacePollMs ?? DEFAULT_WORKSPACE_POLL_MS,
    now
  );
  if (!entry) return { action: 'skipped', reason: 'no_workspace_entry' };

  // ---- 门禁清单：kind 表 → delivery 合同 → 都没有就放行。 ----
  const config = await loadGateTableConfig(dataDir, input.knownKinds, logger);
  const kind = task.labels?.kind ?? null;
  const contract = task.workspace.delivery;
  const fromTable = gatesForKind(config, kind);
  const gates = fromTable ?? (contract ? gatesFromDeliveryContract(contract) : null);
  if (gates === null) return { action: 'skipped', reason: 'no_gates' };

  const attempt = task.pipeline?.attempts ?? 1;
  const gatesDirectory = path.join(dataDir, 'task-artifacts', task.id, 'gates');
  await fs.mkdir(gatesDirectory, { recursive: true });
  const runIndex = await nextGateRunIndex(gatesDirectory, attempt);
  const gatesJsonPath = path.join(gatesDirectory, 'gates.json');

  // ---- 工作区缺席（回收过 / 外部删了）：写一份诚实降级的证据，放行不挡交付。 ----
  if (!(await pathExists(entry.directory))) {
    await writeJsonAtomic(gatesJsonPath, {
      version: 1,
      taskId: task.id,
      attempt,
      run: runIndex,
      kind,
      gateSource: fromTable ? 'table' : 'delivery',
      workspace: null,
      skipped: 'workspace_missing',
      gates: [],
      passed: true,
      score: 1,
    });
    logger(`[delivery-gate] ${task.id} 的工作区目录已不在（${entry.directory}），门禁跳过、交付放行`);
    return { action: 'workspace_missing', evidencePath: gatesJsonPath };
  }

  // ---- 改动清单（相对基点；quotePath=off 保 UTF-8 文件名原样）→ 保护路径命中。 ----
  let changedFiles: string[] = [];
  try {
    const raw = await runGit(entry.directory, [
      '-c', 'core.quotePath=off', 'diff', '--name-only', `${entry.baseCommit}..HEAD`,
    ]);
    changedFiles = raw
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.length > 0)
      .flatMap((line) => {
        try {
          const normalized = normalizeChangedPath(line);
          return normalized ? [normalized] : [];
        } catch (error) {
          logger(`[delivery-gate] 改动路径不合法，跳过：${line}（${describe(error)}）`);
          return [];
        }
      });
  } catch (error) {
    logger(`[delivery-gate] ${task.id} 的改动清单取不到（git diff 失败），按空清单继续：${describe(error)}`);
  }
  changedFiles = [...new Set(changedFiles)].sort();
  const protectedHits = findProtectedPathHits(changedFiles, config.protectedPaths);
  const escalated = protectedHits.length > 0;
  const risk = escalated ? raiseRiskToHigh(task.risk) : undefined;
  // 升档的落库形状：task.risk 与 pipeline.risk 双写 + riskEscalated（risk 必有 —— escalated 蕴含 risk 非空）。
  const taskEscalation = escalated && risk ? { risk } : {};
  const pipelineEscalation = escalated && risk ? { risk, riskEscalated: true as const } : {};

  // ---- 跑门禁（命令来自配置 / delivery 合同；worker 只经清单文件参与）----
  // 沙箱里 TMPDIR 钉到 <dataDir>/tmp，先保证目录在（jest / tsc 等会往临时目录写）。
  const gateTmpDir = path.join(dataDir, 'tmp');
  await fs.mkdir(gateTmpDir, { recursive: true });
  const changedFilesPath = path.join(gatesDirectory, `changed-files-r${attempt}-${runIndex}.txt`);
  await fs.writeFile(changedFilesPath, `${changedFiles.join('\n')}\n`, 'utf8');
  // ---- world 路径自持（门禁 env 自己带 STRATIX_WORLD_PATH，不靠合同逐条内联）----
  //   显式配置（<dataDir>/gate-world.json）优先；否则按 env → <仓>/stratix-world →
  //   <仓父目录>/stratix-world 探测。仓根候选 = 任务工作区目录 + 检出根（sourceRoot）：
  //   任务工作区是检出根的**兄弟**（task-workspaces/<id>/worktree），world 仓通常挨着
  //   **检出根**（<检出根父目录>/stratix-world）⇒ 两组仓根都要探，否则在任务工区里永远探不到。
  const worldConfig = await loadWorldConfig(dataDir, logger);
  const worldOptions: GateWorldPathOptions = {
    ...(input.env !== undefined ? { env: input.env } : {}),
    ...(worldConfig !== undefined ? { worldPath: worldConfig } : {}),
    repoRoots: [entry.directory, entry.sourceRoot],
  };
  const resolvedWorldPath = resolveGateWorldPath(worldOptions);

  // ---- 内存预算方案（A/B 的注入值来源；C 的跨轮退避依据）----
  //   显式配置（<dataDir>/gate-memory.json）> 环境变量 > worker 内存预算推导 > 缺省保守档；
  //   上一轮撞过 OOM ⇒ 档位升一级（换更大的预算重来，不原样再撞）。
  const memoryConfig = await loadGateMemoryConfig(dataDir, logger);
  const memoryEnv = input.env ?? process.env;
  const envTierRaw = memoryEnv[GATE_MEMORY_TIER_ENV_VAR];
  const envTier =
    envTierRaw === 'ample' || envTierRaw === 'constrained' || envTierRaw === 'tight'
      ? envTierRaw
      : undefined;
  const envBudgetRaw = memoryEnv[GATE_HEAP_BUDGET_ENV_VAR];
  const envBudget =
    envBudgetRaw !== undefined && envBudgetRaw.trim() !== '' && Number.isFinite(Number(envBudgetRaw))
      ? Number(envBudgetRaw)
      : undefined;
  const workerBudget = resolveWorkerMemoryLimitConfig({
    env: memoryEnv,
    configPath: path.join(dataDir, WORKER_CGROUP_LIMIT_CONFIG_FILE),
  });
  const priorRoundOom = await detectPriorRoundResourceFailure(gatesDirectory, attempt);
  const memoryPlan = resolveGateMemoryPlan({
    ...(memoryConfig?.tier !== undefined ? { tier: memoryConfig.tier } : {}),
    ...(envTier !== undefined && memoryConfig?.tier === undefined ? { tier: envTier } : {}),
    ...(memoryConfig?.heapBudgetMb !== undefined ? { heapBudgetMb: memoryConfig.heapBudgetMb } : {}),
    ...(envBudget !== undefined && memoryConfig?.heapBudgetMb === undefined
      ? { heapBudgetMb: envBudget }
      : {}),
    workerMemoryMaxBytes: workerBudget.enabled ? workerBudget.memoryMaxBytes : null,
    platform: process.platform,
    priorRoundOom,
  });
  logger(
    `[delivery-gate] ${task.id} 内存预算 tier=${memoryPlan.tier} source=${memoryPlan.source} hardLimit=${memoryPlan.hardLimitBytes ?? 'unknown'} capability=${memoryPlan.capability} priorRoundOom=${memoryPlan.priorRoundOom ? 'yes' : 'no'}`
  );

  const summary = await runGates({
    gates,
    cwd: entry.directory,
    run:
      input.runGateCommand ??
      createGateCommandRunner({
        dataDir,
        ...(input.env !== undefined ? { env: input.env } : {}),
        ...(input.logger ? { logger: input.logger } : {}),
        ...(worldConfig !== undefined ? { worldPath: worldConfig } : {}),
        repoRoots: worldOptions.repoRoots,
        memory: memoryPlan,
      }),
    env: {
      SAC_BASE_COMMIT: entry.baseCommit,
      SAC_TASK_ID: task.id,
      SAC_CHANGED_FILES_FILE: changedFilesPath,
    },
    now,
  });

  // ---- 证据：每条门禁一个 r<attempt>-<n>.log（全量封顶输出），汇总进 gates.json。 ----
  // C：逐条失败分类（OOM 分类码 + 资源性失败标记）。
  const gateClassifications = summary.gates.map((gate) => {
    const classified = classifyGateFailure({
      exit: gate.exit,
      timedOut: gate.timedOut,
      output: gate.logTail,
    });
    return {
      gate: gate.name,
      exit: gate.exit,
      timedOut: gate.timedOut,
      class: classified.code,
      resourceExhausted: classified.resourceExhausted,
    };
  });
  const resourceFailures = gateClassifications.filter((item) => item.resourceExhausted);
  const resourceExhausted = resourceFailures.length > 0;
  // D（通知聚合）：资源性失败**聚合成一行**（不一条门禁一行）⇒ 连续 OOM 不刷屏。
  if (resourceExhausted) {
    logger(
      `[delivery-gate] ${task.id} 门禁资源性失败 ×${resourceFailures.length}（${resourceFailures
        .map((item) => `${item.gate}:${item.class}`)
        .join('、')}；本轮堆预算 tier=${memoryPlan.tier}）`
    );
  }
  const startedAt = new Date(now()).toISOString();
  const logFiles: readonly { name: string; file: string }[] = await Promise.all(
    summary.gates.map(async (gate, index) => {
      const file = path.join(gatesDirectory, `r${attempt}-${runIndex + index}.log`);
      await fs.writeFile(file, gateLogFileBody(gate), 'utf8');
      return { name: gate.name, file };
    })
  );
  const sandboxEvidence = detectSandboxAvailability();
  const evidence = {
    version: 1,
    taskId: task.id,
    attempt,
    run: runIndex,
    kind,
    gateSource: fromTable ? ('table' as const) : ('delivery' as const),
    workspace: { directory: entry.directory, branch: entry.branch, baseCommit: entry.baseCommit },
    ...(waitTimedOut ? { workspaceWaitTimedOut: true } : {}),
    baseCommit: entry.baseCommit,
    changedFilesPath,
    changedFiles,
    protectedPathHits: protectedHits,
    env: {
      SAC_BASE_COMMIT: entry.baseCommit,
      SAC_TASK_ID: task.id,
      SAC_CHANGED_FILES_FILE: changedFilesPath,
    },
    // world 路径注入结果（null = 没命中，门禁 env 与今天逐字一致）。
    worldPath: resolvedWorldPath,
    // 内存预算与失败分类（A/B/C 的可核查面；诊断增强 E 的落点之一）。
    memory: {
      tier: memoryPlan.tier,
      source: memoryPlan.source,
      capability: memoryPlan.capability,
      hardLimitBytes: memoryPlan.hardLimitBytes,
      nonHeapReserveBytes: memoryPlan.nonHeapReserveBytes,
      priorRoundOom: memoryPlan.priorRoundOom,
      degradation: memoryPlan.degradation,
      budgets: { ...memoryPlan.budgets },
      perGate: gates.map((gate) => {
        const workload = classifyGateWorkload(gate.command);
        return { gate: gate.name, workload, heapBudgetMb: memoryPlan.budgets[workload] };
      }),
    },
    // 逐条失败分类（含退出码 / 超时 / 分类码 / 是否资源性失败）。
    failures: gateClassifications,
    // 本轮是否资源性失败（true ⇒ 不做原样立即重试，见下方裁决）。
    resourceExhausted,
    // 门禁命令所在 cgroup 的计数（E：memory.events 落证据；非 Linux / 读不到 ⇒ null）。
    cgroup: readGateCgroupEvidence(),
    sandbox: {
      wrapper: sandboxEvidence.available ? 'bwrap-pid-namespace' : 'unavailable',
      ...(sandboxEvidence.available
        ? {}
        : { degradation: sandboxDegradationMessage(sandboxEvidence) }),
      tmpDir: gateTmpDir,
      envWhitelist: [...GATE_ENV_WHITELIST],
    },
    startedAt,
    finishedAt: new Date(now()).toISOString(),
    passed: summary.passed,
    score: summary.score,
    gates: summary.gates,
    logFiles,
  };
  await writeJsonAtomic(gatesJsonPath, evidence);

  // ---- 裁决（core 纯函数）→ 写任务 → 落库。 ----
  const failureSummary = clampCodePoints(gateFailureSummary(summary.gates), FAILURE_QUESTION_MAX_CODE_POINTS);
  // C（退避 / 不连撞）：资源性失败且**预算已到顶**（档位 ample，再升也没有更大的档）⇒
  //   原样再跑一遍只会同样撞死 ⇒ 不做立即原样重试，改标「需更大内存档」交调度层
  //   （转副驾：既有相位，不新造任务状态）。
  //   预算还能升（档位未到顶）⇒ 走返修：下一轮按上一轮的 OOM 证据升档 ⇒ 换更大的预算重来。
  const resourceNeedsLargerTier = resourceExhausted && memoryPlan.tier === 'ample';
  const resourceNote = resourceExhausted
    ? `门禁资源性失败（${resourceFailures.map((item) => `${item.gate}:${item.class}`).join('、')}）：本轮堆预算 tier=${memoryPlan.tier}（heavy=${memoryPlan.budgets.heavy}MB / light=${memoryPlan.budgets.light}MB）`
    : '';
  const writeTask = (mutate: (current: CharacterTask) => CharacterTask): CharacterTask | null => {
    const next = input.manager.store.setState((state) => ({
      ...state,
      tasks: state.tasks ? state.tasks.map((item) => (item.id === task.id ? mutate(item) : item)) : state.tasks,
    }));
    const updated = next.tasks?.find((item) => item.id === task.id) ?? null;
    if (updated) {
      try {
        input.persistTask(updated);
      } catch (error) {
        logger(`[delivery-gate] ${task.id} 落库回调抛错：${describe(error)}`);
      }
    }
    return updated;
  };

  if (summary.passed) {
    const gated = writeTask((current) => ({
      ...current,
      ...taskEscalation,
      pipeline: pipelineAfterGatesPassed(current.pipeline, { lastGateRun: gatesJsonPath, ...pipelineEscalation }),
    }));
    // SAC C08：过门禁的交付接一次跨模型评审 —— 评审任务入队 fire-and-forget（失败只记日志，不挡交付回执）。
    void enqueueReviewTask({
      reviewedTask: gated ?? task,
      manager: input.manager,
      persistTask: input.persistTask,
      gatesEvidencePath: gatesJsonPath,
      dataDir,
      logger,
    }).catch((error: unknown) => logger(`[delivery-gate] ${task.id} 评审任务入队失败：${describe(error)}`));
    return {
      action: 'gates_passed',
      lastGateRun: gatesJsonPath,
      score: summary.score,
      riskEscalated: escalated,
    };
  }

  if (gateReworkVerdict(task.pipeline).action === 'rework' && !resourceNeedsLargerTier) {
    // 上一轮现场挪开归档（不销毁：worktree move + 分支原样保留），下一轮从上一轮 HEAD 接着干。
    const archived = await archiveReworkWorkspace(dataDir, entry, attempt, runGit, now, logger);
    const roundOneHead = entry.headCommit ?? entry.baseCommit;
    // 附注进 spec（无 spec 的任务按 prompt 造 v1），version 随之一并递增；
    // 附注末尾带上上一轮交付的去向与证据位置（R3-07：新 worker 要找得到上一轮做了什么）。
    const note = clampCodePoints(
      [
        gateFailureSummary(summary.gates),
        ...(resourceNote !== '' ? [resourceNote] : []),
        archived
          ? `上一轮交付已保留：分支 ${entry.branch}（HEAD ${roundOneHead.slice(0, 12)}、目录 ${archived.directory}），下一轮在同一工作区路径从该提交接着改；证据 ${gatesJsonPath}`
          : `上一轮工作区未归档成功（见服务日志），下一轮认领可能失败`,
      ].join('；'),
      FAILURE_NOTE_MAX_CODE_POINTS
    );
    const spec = task.spec
      ? { ...task.spec, version: task.spec.version + 1, notes: [...(task.spec.notes ?? []), note] }
      : { text: task.prompt, version: 1, notes: [note] };
    const pipeline = pipelineAfterGateRework(task.pipeline, failureSummary);
    const claim = task.claim;
    writeTask((current) => ({
      ...current,
      spec,
      // 相位回 queued：状态机没有 completed → queued 入口（task-machine 不在本切片写范围），
      // 直写与 patchPullTaskPipeline 同一先例；claim.epoch +1 + expiredAt 作废旧 worker 的后续调用
      //（下一次认领机器再 +1，互不依赖）。startedAt/endedAt 清零 = 一轮新的开始。
      status: 'queued',
      startedAt: null,
      endedAt: null,
      ...(claim ? { claim: { ...claim, epoch: claim.epoch + 1, expiredAt: now() } } : {}),
      // workspace 合同改写（R3-07）：下一轮 prepare 用新分支名 + 上一轮 HEAD 当基点，
      // 在原路径重建 worktree ⇒ 新 worker 从上一轮的落点接着干。
      ...(archived && current.workspace
        ? { workspace: { ...current.workspace, baseRef: roundOneHead, branch: archived.branch } }
        : {}),
      ...taskEscalation,
      pipeline: { ...pipeline, ...pipelineEscalation },
    }));
    return { action: 'rework', round: attempt + 1, evidencePath: gatesJsonPath };
  }

  // 轮次用尽：转副驾。相位拉回 running + needs_copilot + 挂起提问（B04 task_question 通道落点：
  // 租约巡检豁免 needs_copilot、F-03 四小时提问超时兜底）。
  const pipeline = pipelineAfterGatesExhausted(task.pipeline, failureSummary, {
    text: resourceExhausted
      ? clampCodePoints(
          `${resourceNote}；需要更大内存档（堆预算已到顶，不再原样重试）：${failureSummary}`,
          FAILURE_QUESTION_MAX_CODE_POINTS,
        )
      : failureSummary,
    askedAt: now(),
  });
  writeTask((current) => ({
    ...current,
    status: 'running',
    endedAt: null,
    ...taskEscalation,
    pipeline: { ...pipeline, ...pipelineEscalation },
  }));
  logger(
    resourceNeedsLargerTier
      ? `[delivery-gate] ${task.id} 门禁资源性失败且堆预算已到顶，转副驾（needs_copilot，需更大内存档）`
      : `[delivery-gate] ${task.id} 门禁两轮未过，转副驾（needs_copilot）`,
  );
  return { action: 'needs_copilot', lastGateRun: gatesJsonPath, riskEscalated: escalated };
}

/**
 * 门禁命令所在 cgroup 的内存计数（E：memory.events 落证据）。
 * why 记它：门禁失败（尤其 OOM）要能自证「是不是撞了 cgroup 硬限」——
 *   只有计数（memory.events / memory.peak）能说清，退出码说不清。
 * 非 Linux / 读不到 ⇒ null（**没有证据 ≠ 没有 OOM**，文案里分开说）。
 */
function readGateCgroupEvidence(): {
  readonly path: string;
  readonly memoryMax: string | null;
  readonly memoryHigh: string | null;
  readonly memoryCurrent: number | null;
  readonly memoryPeak: number | null;
  readonly events: {
    readonly low: number;
    readonly high: number;
    readonly max: number;
    readonly oom: number;
    readonly oomKill: number;
  };
  readonly triggered: string;
} | null {
  if (process.platform !== 'linux') return null;
  const selfPath = readSelfCgroupPath();
  if (selfPath === null) return null;
  const evidence = readWorkerCgroupEvidence(path.join(CGROUP_ROOT_DEFAULT, selfPath));
  if (evidence === null) return null;
  return {
    path: selfPath,
    memoryMax: evidence.memoryMax,
    memoryHigh: evidence.memoryHigh,
    memoryCurrent: evidence.memoryCurrent,
    memoryPeak: evidence.memoryPeak,
    events: evidence.events,
    triggered: evidence.triggered,
  };
}

/** 改动路径归一化（仓库相对 POSIX；对绝对路径 / .. / .git 拒收）。 */
function normalizeChangedPath(line: string): string {
  return normalizeRepoRelativePath(line);
}

/** 单条门禁的 .log 证据正文（头部元信息 + 全量封顶输出）。 */
function gateLogFileBody(gate: GateRunRecord): string {
  const header = [
    `gate: ${gate.name}`,
    `command: ${gate.command}`,
    `required: ${gate.required}`,
    `exit: ${gate.exit === null ? 'signal/null' : String(gate.exit)}`,
    `timed_out: ${gate.timedOut}`,
    `duration_ms: ${gate.durationMs}`,
    '',
  ].join('\n');
  return `${header}${gate.logTail}\n`;
}

async function pathExists(target: string): Promise<boolean> {
  try {
    await fs.stat(target);
    return true;
  } catch {
    return false;
  }
}

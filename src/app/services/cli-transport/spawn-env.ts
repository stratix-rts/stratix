/**
 * 文件职责：CLI 子进程的 **spawn env 组装**（@since v3.44，task_090）——
 *   把「这一轮 CLI 该拿到哪些环境变量」收成一个**纯函数**，在 runtime 的 spawn options
 *   组装处调用一次（见 runtime.ts「env 组装」段）。各 adapter 零改动。
 * 输入：三个来源（调用方逐次 env / 主进程 env / STRATIX_CLI_ENV 的 JSON 串）。
 * 输出：拼好的 env（注入给子进程的那部分）+ 可读的告警（配置写错时告诉用户，而不是静默吞掉）。
 * 禁止事项：
 *   1. **不做全量展开** —— 绝不 `{ ...process.env }`：把主进程整个环境灌进 CLI 会污染
 *      CLI 自身的配置（内部开关 / 凭据 / 路径），也是本单的验收项（grep 验证）；
 *      自动透传只走白名单里的**代理类**变量；
 *   2. 在这里 import child_process —— 本文件是纯逻辑，进程生命周期归 runtime；
 *   3. 引入新依赖 —— 只用 JSON.parse;
 *   4. 读业务配置 —— 这里只管 env 拼装，不管「这个 agent 要不要代理」；
 *   5. 在这里做 fs 探测 —— 可写性探针归 mise-tracked-configs.ts
 *      （本文件只**拼** env；探针结论由那个模块给，见 resolveSpawnEnv）。
 *
 * ============ 为什么需要这一层（task_090 的根因）============
 * 互聊拉起的 claude CLI 拿不到代理 env → 它的 WebFetch / curl 撞外网黑洞 →
 * agent 空转重试零输出 → 120s 看门狗杀进程（用户侧表现为「调用超时:120000ms 无输出」）。
 * 修法 = 给 CLI 进程一个**显式**的 env 注入口：用户配一次（STRATIX_CLI_ENV），
 * 所有 CLI（claude / codex / kimi / opencode / openclaw / dsh）自动带上。
 *
 * ============ 优先级（高 → 低）============
 *   0. **mise tracked-configs 免跟踪注入**（@since task_1797267467672_83）—— 见
 *      mise-tracked-configs.ts：它是**正确性闸**不是偏好 ⇒ 赢过下面所有来源
 *      （否则「用户显式配了一个只读的 MISE_STATE_DIR」会把 EROFS 原样带回来）；
 *   1. 调用方逐次显式 env（SpawnOptions.env）—— 最具体的一级，是 API 契约面；
 *   2. STRATIX_CLI_ENV（JSON 串，如 {"https_proxy":"http://127.0.0.1:7890"}）——
 *      用户显式指定的全局配置，键不限（用户自己负责不污染 CLI 配置）；
 *   3. 主进程 env 的**代理类**变量透传（https_proxy / http_proxy / all_proxy 三个白名单键）——
 *      兜底：主进程自己带着代理，就让 CLI 也带着；
 *   4. 都不命中 → 本函数不产出任何注入（= 现状：node-process.ts 照旧继承主进程 env）。
 *
 * ============ 与「现状继承」的关系 ============
 * node-process.ts 里 `{ ...process.env, ...spawnOptions.env }`（子进程继承主进程环境）
 * 是**既有行为**，本模块不动它 —— CLI 需要 PATH / HOME / 自己的 API key 才能起来。
 * 本模块只负责「额外注入」这一层，且注入内容受白名单约束（代理类）——
 * 用户显式给的 JSON 除外（那是用户自己的决定）。
 *
 * @since v3.44（task_090）
 */

import { mergeNodeOptions } from './heap-budget';
import {
  preflightMiseTrackedConfigs,
  resolveMiseSandboxCacheDir,
  resolveMiseSandboxStateDir,
  type MiseSandboxFacts,
} from './mise-tracked-configs';
import type {
  NativePreflightCommand,
  NativePreflightProbe,
  NativePreflightProbeResult,
} from './native-preflight';

/** STRATIX_CLI_ENV：用户配置 CLI 附加环境变量的环境变量名（值 = JSON 对象串）。 */
export const CLI_ENV_JSON_VAR = 'STRATIX_CLI_ENV';

/**
 * 自动透传的代理类变量白名单（**只有这三个**）。
 * why 只有三个：自动透传必须最小化 —— 主进程环境里还有一堆与 CLI 无关的东西
 *   （内部开关、凭据、路径），全量灌进去会污染 CLI 自身的配置解析。
 * why 都是小写：curl / git / pip 等 Unix 工具以小写为准（curl 同时认大写作为 CGI 例外）。
 *   大写变体（HTTP_PROXY / HTTPS_PROXY）不自动透传 —— 需要时写进 STRATIX_CLI_ENV 即可。
 */
export const PROXY_ENV_KEYS = ['https_proxy', 'http_proxy', 'all_proxy'] as const;

/** env 组装的来源（三处来源都可注入 —— 单测不必改 process.env）。 */
export interface SpawnEnvSources {
  /** 调用方逐次显式给的 env（SpawnOptions.env）；最高优先。 */
  readonly extra?: Readonly<Record<string, string>> | undefined;
  /** 主进程 env（缺省 process.env）；**只从中取代理类白名单键**。 */
  readonly hostEnv?: Readonly<Record<string, string | undefined>> | undefined;
  /** STRATIX_CLI_ENV 的原始串（缺省取主进程 env 里的同名变量）。 */
  readonly jsonEnv?: string | undefined;
  /**
   * **V8 堆预算（MB）**（@since task_1798080294260_21）——
   *   给了就把 `--max-old-space-size=<MB>` 并进 `NODE_OPTIONS`（预算唯一、别的旗标保留）。
   *
   * why 要在这里注入（worker 侧）：Node 按**整机内存**自估堆上限，而 worker 被关进
   *   3 GiB 的 cgroup（./cgroup-limit.ts）⇒ 堆比硬限还大 ⇒ CLI 自己派生的
   *   npm / jest / tsc 子进程在堆里撞墙 ⇒ V8 `FatalProcessOutOfMemory` ⇒ **SIGABRT + coredump**
   *   （真机 2026-12-23：约 55 次 node coredump 全是这个形态，见
   *   reports/ops/2026-12-23-worker-gate-node-oom.md）。注入堆预算 ⇒ 撞 V8 的**软墙**
   *   （可控的命令失败），不是内核的**硬墙**（coredump + 桌面崩溃通知 + 原样重试连撞）。
   *   预算值由调用方从**同一份** worker 内存预算事实推导（./heap-budget.ts）——
   *   本模块只负责拼 env，不自己算预算（不发明第二份事实源）。
   */
  readonly heapBudgetMb?: number | undefined;
  /**
   * **mise tracked-configs 免跟踪注入项**（@since task_1797267467672_83）——
   *   键名与值由 mise-tracked-configs.ts 的预检结论给出（当前只有 `MISE_STATE_DIR`）。
   *   这是**第 0 级**（最高）：它是正确性闸 —— 目标目录不可写时必须赢过任何用户配置，
   *   否则 EROFS 会被原样带回来。
   */
  readonly miseRemediation?: Readonly<Record<string, string>> | undefined;
}

/** env 组装结果：注入用的 env + 配置告警。 */
export interface SpawnEnvAssembly {
  /** 拼好的 env（注入给子进程的那部分；空对象 = 不注入）。 */
  readonly env: Readonly<Record<string, string>>;
  /** 配置写错时的告警（调用方负责转成日志 —— 本模块不碰 logger）。 */
  readonly warnings: readonly string[];
  /**
   * **开工预检的快速失败结论**（@since task_1797267467672_83）——
   *   存在 = mise 的 tracked-configs 目标目录不可写**且**没有可写备选 ⇒
   *   调用方必须在 spawn **之前**带这个可读原因快速失败（不吞成一般错误）。
   *   不存在 = 预检放行（要么本来就可写，要么已注入免跟踪配置）。
   */
  readonly blocked?: { readonly reason: string } | undefined;
  /**
   * **native 预检的 node 对照报告**（@since task_1797770011520_7）——
   *   探测面（探针实测的那颗 node）⇄ 真实 exec 路径（CLI 进程实际会用的那颗 node）：
   *   **双方路径与版本**。
   *
   * why 单列一个字段而不是塞进 warnings：`ok` 的既有口径是**零注入、零告警**
   *   （warnings 必须为空）⇒ 报告不能冒充告警；但「探测用哪颗 node / 实跑用哪颗 node」
   *   必须看得见（探针一致性回归时第一眼要看的就是这两行）。
   */
  readonly report?: string | undefined;
}

/**
 * 组装 spawn env（纯函数）。
 *
 * 口径见文件头「优先级」：mise 免跟踪（第 0 级，正确性闸）> extra > STRATIX_CLI_ENV
 *   > 主进程代理透传 > 不注入。
 * @param sources 三处来源（都可注入，便于单测）
 */
export function assembleSpawnEnv(sources: SpawnEnvSources = {}): SpawnEnvAssembly {
  const warnings: string[] = [];
  const env: Record<string, string> = {};

  // —— 第 3 级：主进程代理类变量（白名单三个键）——
  const hostEnv = sources.hostEnv ?? {};
  for (const key of PROXY_ENV_KEYS) {
    const value = hostEnv[key];
    if (typeof value === 'string' && value.trim().length > 0) env[key] = value;
  }

  // —— 第 2 级：STRATIX_CLI_ENV 的 JSON（覆盖第 3 级）——
  const raw = sources.jsonEnv;
  if (typeof raw === 'string' && raw.trim().length > 0) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (error) {
      warnings.push(
        `${CLI_ENV_JSON_VAR} 不是合法 JSON，已忽略（${error instanceof Error ? error.message : String(error)}）`
      );
      parsed = undefined;
    }
    if (parsed !== undefined) {
      if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
        for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
          if (typeof value !== 'string') {
            warnings.push(`${CLI_ENV_JSON_VAR} 的「${key}」不是字符串，已忽略`);
            continue;
          }
          if (value.length === 0) {
            warnings.push(`${CLI_ENV_JSON_VAR} 的「${key}」是空串，已忽略`);
            continue;
          }
          env[key] = value;
        }
      } else {
        warnings.push(`${CLI_ENV_JSON_VAR} 必须是一个 JSON 对象，已忽略`);
      }
    }
  }

  // —— 第 1 级：调用方逐次显式 env（最具体，赢过第 2/3 级）——
  for (const [key, value] of Object.entries(sources.extra ?? {})) {
    if (typeof value !== 'string') continue;
    env[key] = value;
  }

  // —— 第 0 级：mise tracked-configs 免跟踪注入（正确性闸，**赢过上面所有来源**）——
  //   why 必须**最后**落笔：本文件的优先级口径是「数字小 = 赢」⇒ 第 0 级要压过第 1 级。
  //   若把它写在前面，就会被第 1 级（调用方逐次 env）覆盖 ⇒ 「用户显式配了一个只读的
  //   MISE_STATE_DIR」会把 EROFS 原样带回来 —— 正是本单要堵的洞。
  //   影响面只有本级自带的键（当前只有 MISE_STATE_DIR）⇒ 其它键的优先级逐字不变。
  for (const [key, value] of Object.entries(sources.miseRemediation ?? {})) {
    if (typeof value !== 'string' || value.length === 0) continue;
    env[key] = value;
  }

  // —— 第 0 级：V8 堆预算（@since task_1798080294260_21）——
  //   与 mise 免跟踪同级（正确性闸，赢过上面的来源）：堆预算是**安全闸**（撞软墙不撞硬墙），
  //   不许被顺带顶掉；但用户 NODE_OPTIONS 里的**其它**旗标保留（意图不丢）。
  if (
    typeof sources.heapBudgetMb === 'number' &&
    Number.isFinite(sources.heapBudgetMb) &&
    sources.heapBudgetMb > 0
  ) {
    env.NODE_OPTIONS = mergeNodeOptions(env.NODE_OPTIONS, Math.floor(sources.heapBudgetMb));
  }

  return { env, warnings };
}

/** 生产路径（resolveSpawnEnv）的额外口径。 */
export interface ResolveSpawnEnvOptions {
  /** 可写的**备选** mise 状态目录候选（按优先级；为空 ⇒ 不可写即 blocked）。 */
  readonly fallbackDirs?: readonly string[] | undefined;
  /** 主目录覆盖（测试用；缺省 os.homedir()）。 */
  readonly homeDir?: string | undefined;
  /**
   * 是否启用 **mise tracked-configs 开工预检**（@since task_1797268523202_91）。
   *
   * 缺省 = **不启用**（纯 env 组装，行为与 task_090 逐字一致）。
   *
   * why 缺省不启用：预检在「目标目录不可写」时会**注入 MISE_STATE_DIR**（改子进程环境）
   *   —— 这是**任务执行环境**才该做的强动作，口径与 runtime 既有的
   *   「任务执行（带 executionEnvironment）vs 普通聊天」分界一致（见 runtime.ts 的
   *   resolveCwd 段与 executionEnvironment 字段）：
   *   只读 HOME 是 **worker / 任务**环境的特征，普通聊天跑在用户自己的 HOME 下，不需要。
   *   缺省就开 ⇒ 普通聊天也会被塞进一个额外 env 键 ⇒ 破坏既有「子进程 env 逐字一致」
   *   的契约（openclaw 通道的 env 合并用例即如此）。
   *   ⇒ 生产路径由 runtime 显式开启（见 runtime.ts 的 resolveSpawnEnv 调用处）。
   */
  readonly preflight?: boolean | undefined;
  /**
   * **native 依赖可加载性预检**（@since task_1797326082335_28）—— 派发**前**探一次
   * 「这次 spawn 实际用的 node 运行时，能不能加载这个 CLI 包根里的原生模块」。
   *
   * 缺省 = **不启用**（行为与本单之前逐字一致）。
   *
   * why 缺省不启用：预检会**拉起一次 node 进程**去 `require()` 原生模块（那是 IO），
   *   且结论会**拦下派单** —— 属任务执行环境的强动作，口径与 runtime 既有的
   *   「任务执行（带 executionEnvironment）vs 普通聊天」分界一致（与上面那个
   *   `preflight` 开关同一个闸：只在 `preflight === true` 时才做）。
   *   生产装配在 runtime 调用处（见 runtime.ts：注入真实探测器 + 这条命令行）。
   */
  readonly nativePreflight?: NativePreflightRequest | undefined;
  /**
   * **V8 堆预算（MB）**（@since task_1798080294260_21）——
   *   给了就把 `--max-old-space-size=<MB>` 并进 `NODE_OPTIONS`（预算唯一、别的旗标保留）。
   *
   * why 在这一层：CLI 进程自己派生的 npm / jest / tsc 子进程**继承**它的 env ⇒
   *   预算一次注入 ⇒ CLI 跑的门禁命令全部拿到（worker 侧 coredump 的根因面）。
   *   缺省不给（undefined）⇒ env 逐字不变（既有调用方零影响）。
   *   预算值由调用方从同一份 worker 内存预算事实推导（./heap-budget.ts）。
   */
  readonly heapBudgetMb?: number | undefined;
}

/**
 * native 依赖预检的请求（**依赖注入口**）。
 *
 * 为什么要注入：单测不能依赖真机 npx 缓存状态与真 node ⇒ 测试注入**假探针**
 *   （见 {@link ./native-preflight.ts} 的 `NativePreflightProbe`）。
 */
export interface NativePreflightRequest {
  /** 探测器（生产实现 = `createNativePreflightProbe()`；单测注入假探针）。 */
  readonly probe: NativePreflightProbe;
  /** 这次 spawn 实际要执行的命令行（binary + argv）。 */
  readonly command: NativePreflightCommand;
}

/**
 * 按**当前进程**的真实环境组装 spawn env（生产路径用这个）。
 *
 * @param extra 调用方逐次显式给的 env（最高优先）
 * @param options 生产路径的额外口径（预检备选目录 / 主目录覆盖）
 */
export function resolveSpawnEnv(
  extra?: Readonly<Record<string, string>>,
  options: ResolveSpawnEnvOptions = {}
): SpawnEnvAssembly {
  // why 防御式读 process.env：渲染层 bundle 里 process.env 被 vite define 替换成空对象
  //   （见 vite.config.ts），本函数在那里的结果就是「不注入」——不崩、不假装有代理。
  const processEnv: Record<string, string | undefined> =
    typeof process !== 'undefined' && process.env ? process.env : {};
  const sources: SpawnEnvSources = {
    extra,
    hostEnv: processEnv,
    jsonEnv: processEnv[CLI_ENV_JSON_VAR],
    // 堆预算进**组装源**（不是后面补写）⇒ 早退路径（preflight 未开）与
    //   mise 免跟踪重组装路径都带着它（口径一致，不分叉）。
    ...(options.heapBudgetMb !== undefined ? { heapBudgetMb: options.heapBudgetMb } : {}),
  };
  const base = assembleSpawnEnv(sources);

  // —— 开工预检：**缺省不启用**（@since task_1797268523202_91）——
  //   口径见 ResolveSpawnEnvOptions.preflight：预检会改子进程 env（注入 MISE_STATE_DIR），
  //   属任务执行环境的强动作 ⇒ 只在调用方显式开启时才做。
  if (options.preflight !== true) return base;

  // —— 开工预检 + 免跟踪注入（@since task_1797267467672_83）——
  //   mise 每次加载 .mise.toml 都要在**状态目录**里建一条 tracked-configs 软链；
  //   目标目录不可写（只读 HOME）⇒ 这条链必然建不出来 ⇒ worker CLI 撞 EROFS。
  //   口径：可写 ⇒ 零开销通过（**不注入**，缺省行为逐字不变）；
  //        不可写 + 有可写备选 ⇒ 注入 MISE_STATE_DIR=<备选>（免跟踪）；
  //        不可写 + 无备选 ⇒ blocked（调用方在 spawn **前**快速失败，带可读原因）。
  //   why 用「组装后的 env」探：状态目录可能来自调用方 env / STRATIX_CLI_ENV ⇒ 探错地方等于没探。
  const preflight = preflightMiseTrackedConfigs({
    env: { ...processEnv, ...base.env },
    homeDir: options.homeDir,
    fallbackDirs: options.fallbackDirs ?? [],
  });
  if (preflight.kind === 'blocked') {
    return {
      env: base.env,
      warnings: [...base.warnings, preflight.reason],
      blocked: { reason: preflight.reason },
    };
  }
  // —— mise 预检放行（ok）或免跟踪注入（relocated）⇒ 接着走 **native 依赖预检** ——
  //   口径见 {@link NativePreflightRequest.nativePreflight}：同一道闸（`preflight === true`）、
  //   同一套三态（ok / blocked / unknown）、同一个 blocked 出口。
  //   why 排在 mise 之后：mise 那道闸更便宜（零 IO 的 access 探针），先过它；
  //   且 mise 的结论会改 env（注入 MISE_STATE_DIR）⇒ 让 native 探测看到**最终** env。
  const assembled =
    preflight.kind === 'relocated'
      ? assembleSpawnEnv({ ...sources, miseRemediation: preflight.env })
      : base;
  const warnings =
    preflight.kind === 'relocated' ? [...base.warnings, preflight.reason] : base.warnings;
  return applyNativePreflight(
    { env: assembled.env, warnings },
    options.nativePreflight,
    { ...processEnv, ...assembled.env },
  );
}

/**
 * 跑 **native 依赖预检**并把结论并进组装结果（spawn-env 预检链的第二道闸）。
 *
 * 三态口径（与 mise 预检同一套说法）：
 *   - `ok` ⇒ **零注入、零告警**（组装结果逐字不变）；
 *   - `blocked` ⇒ 带可读原因快速失败（调用方在 spawn **前**失败，不拉起子进程）；
 *   - `unknown` ⇒ fail-open 放行 + **一行** warning（「未知池放行、不猜不拦」）。
 *
 * why 探测器自己抛错也按 `unknown` 处置：**探不了 ≠ 坏了** ——
 *   探测器基础设施出错不该连坐派单；但**确证**失配（blocked）必须拦。
 */
function applyNativePreflight(
  assembly: SpawnEnvAssembly,
  request: NativePreflightRequest | undefined,
  env: Readonly<Record<string, string | undefined>>
): SpawnEnvAssembly {
  if (request === undefined) return assembly;
  let result: NativePreflightProbeResult;
  try {
    result = request.probe({ command: request.command, env });
  } catch (error) {
    const reason =
      'native 依赖预检未完成（放行）：探测器自身出错（' +
      `${error instanceof Error ? error.message : String(error)}）`;
    return { ...assembly, warnings: [...assembly.warnings, reason] };
  }
  // node 对照报告随结论走（ok / unknown / blocked 都带）⇒ 调用方打印时一眼看到双方路径与版本。
  const withReport = (base: SpawnEnvAssembly): SpawnEnvAssembly =>
    result.report === undefined ? base : { ...base, report: result.report };
  if (result.kind === 'ok') return withReport(assembly);
  if (result.kind === 'unknown') {
    return withReport({ ...assembly, warnings: [...assembly.warnings, result.reason] });
  }
  return withReport({
    env: assembly.env,
    warnings: [...assembly.warnings, result.reason],
    blocked: { reason: result.reason },
  });
}

/**
 * **沙箱事实**（只读根 + 可写洞清单）—— 由 runtime 传入。
 *
 * why 这一层单独存在（而不是并进 {@link resolveSpawnEnv}）：resolveSpawnEnv 跑在
 *   **spawn 之前**，那时沙箱白名单还没算出来（白名单要 cwd，而 cwd 要在预检之后才解析）
 *   ⇒ 宿主预检只能回答「宿主可写吗」。本函数跑在**白名单算出来之后** ⇒ 能回答
 *   「**沙箱里**可写吗」—— 那才是决定 EROFS 的那把尺（真机根因见
 *   {@link ./mise-tracked-configs.ts} 的 MiseSandboxFacts 段）。
 */
export interface MiseSandboxRemediationOptions {
  /** 子进程视角的 env（用于解析当前状态目录；缺省 process.env）。 */
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  /** 主目录覆盖（测试用；缺省 os.homedir()）。 */
  readonly homeDir?: string | undefined;
  /** 本轮沙箱事实（缺省 ⇒ 非沙箱 ⇒ 维持现状，行为逐字不变）。 */
  readonly sandbox?: MiseSandboxFacts | undefined;
  /** 可写的备选状态目录候选（按优先级；要求候选落在沙箱可写洞内）。 */
  readonly fallbackDirs?: readonly string[] | undefined;
  /** 可写的备选缓存目录候选（与状态目录分列，互不混用）。 */
  readonly cacheFallbackDirs?: readonly string[] | undefined;
}

/**
 * 按**沙箱事实**再判一次 mise 状态与缓存目录（只读根沙箱下的重定向）。
 *
 * 口径：
 *   - 不需要重定向 ⇒ 组装结果**逐字不变**（env 不变；只可能多一行提醒告警）；
 *   - 需要重定向 ⇒ 分别注入 `MISE_STATE_DIR` / `MISE_CACHE_DIR=<沙箱可写落点>`（**第 0 级**：
 *     赢过调用方逐次显式 env 与 STRATIX_CLI_ENV —— 否则显式配置的只读目录会把 EROFS 带回来）。
 *
 * why 放在这一层（而不是 runtime.ts 里直接拼 env）：runtime.ts → spawn-env.ts →
 *   mise-tracked-configs.ts 是**六通道共用**的既有链 ⇒ 六通道同一边界，
 *   各 adapter 零改动（不改 MiniMax 单点）。
 */
export function applyMiseSandboxRemediation(
  assembly: SpawnEnvAssembly,
  options: MiseSandboxRemediationOptions = {}
): SpawnEnvAssembly {
  const resolution = resolveMiseSandboxStateDir({
    ...(options.env !== undefined ? { env: options.env } : {}),
    ...(options.homeDir !== undefined ? { homeDir: options.homeDir } : {}),
    ...(options.sandbox !== undefined ? { sandbox: options.sandbox } : {}),
    ...(options.fallbackDirs !== undefined ? { fallbackDirs: options.fallbackDirs } : {}),
  });
  const withState = resolution.relocated
    ? {
        ...assembly,
        env: { ...assembly.env, ...resolution.env },
        warnings: [...assembly.warnings, resolution.reason],
      }
    : resolution.reason === ''
      ? assembly
      : { ...assembly, warnings: [...assembly.warnings, resolution.reason] };
  const cacheResolution = resolveMiseSandboxCacheDir({
    ...(options.env !== undefined ? { env: options.env } : {}),
    ...(options.homeDir !== undefined ? { homeDir: options.homeDir } : {}),
    ...(options.sandbox !== undefined ? { sandbox: options.sandbox } : {}),
    ...(options.cacheFallbackDirs !== undefined
      ? { fallbackDirs: options.cacheFallbackDirs }
      : {}),
  });
  if (!cacheResolution.relocated) {
    return cacheResolution.reason === ''
      ? withState
      : { ...withState, warnings: [...withState.warnings, cacheResolution.reason] };
  }
  return {
    ...withState,
    env: { ...withState.env, ...cacheResolution.env },
    warnings: [...withState.warnings, cacheResolution.reason],
  };
}

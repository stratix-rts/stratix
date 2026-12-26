/**
 * 文件职责：**DeepSeek Harness（dsh）** 的 CLI adapter —— 把
 *   `npx -y --package @deepseek-ai/dsh dsh --profile headless --json "<task>"` 的 NDJSON 运行事件流
 *   翻译成公共 TransportEvent。
 *   契约依据：docs/DSH-INTEGRATION-PLAN.md §1（桥 A）+ 本机实测记录
 *   （.long-run-agent/tasks/task_088.md「契约实测记录」）。
 * 输入：一行 NDJSON（runtime 切好行）。
 * 输出：TransportEvent[]（可能是空数组 —— 这一行没有值得上送的内容）。
 * 禁止事项：
 *   1. 在这里 spawn 进程 —— 本文件是**纯函数**（拼参数 + 解析一行），进程生命周期归 runtime.ts；
 *   2. 把 dsh 私有字段名漏进公共事件类型 —— 只上送 message / tool_use / tool_result / session / error；
 *   3. 在 adapter 里记状态 —— 解析是纯函数，状态在 runtime。
 *
 * ============ dsh headless 契约（实测，2026-11-02）============
 *   - 启动：`npx -y --package @deepseek-ai/dsh dsh --profile headless --json "<task>"`（profile 缺省会被 dsh
 *     自动从内置模板铺出来，DSH_HOME 下没有 profiles/headless 也能跑 —— 实测新建 DSH_HOME 首次跑通）；
 *   - `--json` = stdout 吐**换行分隔的运行事件**；不带 `--json` 时 stdout 只有最终答案、诊断走 stderr；
 *   - 事件形状（实测 + dsh-headless@0.2.1-rc.5 源码 projectJsonRun 双向印证）：
 *       {"type":"session","sessionId":"session-<uuid>","cwd":"<dir>"}
 *       {"type":"status","phase":"turn_start","turn":1}
 *       {"type":"status","phase":"step_start","turn":1,"step":1}
 *       {"type":"status","phase":"step_end","turn":1,"step":1,"usage":{...}}
 *       {"type":"status","phase":"turn_end","turn":1,"reason":{"kind":"completed"|"error"|...,...}}
 *       {"type":"thinking","text":"..."}                      （推理块 —— 不是「agent 说的话」）
 *       {"type":"text","text":"..."}                          （回答文本）
 *       {"type":"tool_call","callId":"c1","tool":"<名字>","input":{...}}
 *       {"type":"tool_result","callId":"c1","status":"completed"|"error","result":"..."}
 *       {"type":"final","text":"<最终答案>"}                  （终局事件，text 与 text 事件同一段回答）
 *       {"type":"error","message":"<致命错误>"}              （顶层错误事件；dsh 随后 exit 1）
 *   - 会话恢复：`--session-id <id>` 认领已持久化的 Session（会话 id 原样透传，不解释不改写）；
 *   - 退出码：成功 0；失败（如缺 API key）1，且 stderr 有一行 `dsh: <CODE>: <原因>`。
 *
 * ============ 运行器形态：npx 形态的 --package 硬化（@since task_1798056818932_30）============
 *   - 事实：npm exec 把**首个位置参数**当**要跑的命令** ⇒ `npx -y @deepseek-ai/dsh …` 会退化成
 *     `sh -c "@deepseek-ai/dsh …"` ⇒ exit 127、零事件零字节（R2 战报 §2.1 实测）。
 *   - 结论：npx 形态**必须**把包名放进 `--package`、把 CLI 本体名 `dsh` 放在 command 位 ——
 *     `npx -y --package @deepseek-ai/dsh dsh --profile headless --json "<task>"`
 *     （真机对照：这一形态 npm 抓取 packument 并完整吐事件流；local 运行器 `dsh --profile …`
 *     exit 0 完整事件流 —— 两者均见 R2 战报 §2.1）。
 *   - 范围（R3 §4.2 收编）：线上 `STRATIX_DSH_RUNNER=local` 本来就设置着 ⇒ npx 形态退化**不是**
 *     线上秒死的机制；但它是**已实证的潜在缺陷**（形态一旦被启用必死）⇒ 本单只硬化该形态，零语义扩张。
 *   - **观察方式（怎么确认形态真的硬化到位）**：本 adapter 只拼 argv ⇒ 形态对不对只能靠实机观察。
 *     观察口 = R3 补的 spawn 留痕（runtime.ts 的 formatSpawnTrace；零事件终局那一档才打，R3 §3.3）：
 *       journalctl --user -u stratix-autopilot.service | grep spawn_trace
 *     一行 spawn_trace 里带本轮**实际**那份 argv ⇒ 形态当场可查：
 *       硬化后：argv=npx -y --package @deepseek-ai/dsh dsh --profile headless --json <prompt 正文省略>
 *       退化指纹：argv=npx -y @deepseek-ai/dsh --profile headless --json <prompt 正文省略>
 *         （包名裸奔在位置参数里 ⇒ npm exec 把它当命令 ⇒ exit 127、零事件零字节）。
 *
 * ============ 模型端点覆盖层与凭据（@since task_219，dsh 0.2.2-rc.5 实测）============
 *   - `--patch <path>`（可重复）：在 profile 层之后**叠加一层 YAML** ⇒ 可声明一条 pi-ai 不认识的
 *     「自声明路由」（`providers.<路由名>` 给 apiKeyEnv / api / baseURL / models），
 *     再用 `agent-default-model` 的 `provider` 把**默认模型**切到那条路由
 *     （用法：`dsh --profile headless --patch ./x.yml --json "<task>"` —— 启动器旗标在前，任务文本最后）；
 *   - **凭据只写环境变量名**：`apiKeyEnv` 的值是**变量名**，dsh 运行时从进程环境解析它的值
 *     （headless profile 里 credentials 插件是 disabled 的 ⇒ 环境变量就是全部凭据面）；
 *     变量没设 ⇒ `turn_end reason.kind=error` + stderr 一行 `dsh: MISSING_CREDENTIAL: …`，exit 1；
 *   - 本 adapter 的 `--patch` 覆盖层由 dsh-endpoint.ts 渲染、dsh-endpoint-patch-node.ts 落盘
 *     （**本文件只做纯拼参** —— 文件 IO 在 prepare 钩子里走那个单独的 IO 模块）。
 *
 * ============ dsh 第二层沙箱的接线（@since task_1797964724440_7，dsh 0.3.0-rc.4 真机事故）============
 *   - 事故：extra_rw 合同单（task_1797962440376_1）worker 在附加仓 stratix-docs 里建目录撞 EROFS，
 *     write 工具重试 workspace-write → dsh 策略层 `FS_SANDBOX_DENIED`，danger-full-access 无应答方失败；
 *     与历史成功单的 session 头部事件逐字同构、dsh 版本同为 0.3.0-rc.4 ⇒ 配置与版本都无漂移。
 *   - 根因：Stratix 这边的沙箱层（node-process → bwrap）拿 `SpawnOptions.extraWritableDirs` 开了洞，
 *     但 dsh **自带第二层文件沙箱**（dsh-sandbox-local → dsh-util-bwrap + sandbox-policy）按自己的
 *     policy 独立收口 —— `additionalWritableRoots` 里没有 stratix-docs ⇒ 就在第二层 fence 里被拒。
 *     bwrap 层的洞只对第一层负责；两层都要开口，任务才写得进。
 *   - 接线：dsh headless 有启动器旗标 `--add-dir <path>`（可重复，help 原文「allow an additional
 *     physical absolute directory under workspace-write」）—— 它经 dsh-headless 的 startup 服务
 *     解析进 `additionalWritableRoots`，bwrap 层对白名单内路径逐个 `--bind root root`（rw）。
 *     本 adapter 把 `SpawnOptions.extraWritableDirs` 渲染成 N 对 `--add-dir <dir>`：位置在 patch 层
 *     之后、`--json` 之前（与其它启动器旗标同区，任务文本仍是最后一个位置参数）。
 *   - 过滤在 **prepare**（IO 口子）不在 buildArgs（纯函数契约）：逐条过
 *     `checkExtraWritablePath`（与派单面/白名单面同一把尺，纵深防御）+ statSync.isDirectory()
 *     —— 不存在 / 非目录的路径 dsh bwrap 会抛 SandboxInvalidRootError **整单起不来**，按白名单
 *     「宁少给洞」的既有口径剔掉，不加旗标。**不带该字段 ⇒ argv 与本单之前逐字相同（零回归）**。
 *
 * ============ 凭据来源：SecretRef（@since task_1797532214727_9 · AGENT-COMPAT §8 P1-2）============
 *   端点的 `apiKeyEnv` 现在可以是 SecretRef（`env` / `file` / `exec` / `store`）：
 *     - `env` 形状与旧字符串形状**逐字等价**（值由 dsh 自己从继承的环境读 ⇒ 本文件零改动）；
 *     - `file` / `exec` / `store` 三类：值不在进程环境里 ⇒ **prepare 钩子**里解析出来，
 *       再**只**注入子进程环境（通道名 = 端点的 `apiKeyEnv`）。
 *   why 注入只走环境：dsh 的凭据面只有环境变量这一条；值进 argv 会进 ps / 审计日志 ⇒ 硬红线不许。
 *   why 失败就抛：抛 ⇒ runtime 报 error{code:'spawn_failed'}（准备阶段失败）——
 *     **能力缺失（store 后端没注册）也要说出来**，不许静默降级成「没有凭据就裸跑」。
 *
 * ============ 上游限流（@since mission_1796622577507_9，2026-12-07 13:46 真机事故）============
 *   - 事故：端点 = OpenAI 兼容网关 → MiniMax Token Plan，额度耗尽时 dsh 0.2.2-rc.5 报
 *       `turn_end reason.kind=error`，`reason.error.message` =
 *       `429: {"message":"已达到 Token Plan 用量上限：… (2056)","type":"rate_limit_error","param":"","code":null}`
 *       （`reason.error.code` 是 dsh 自己的 `RATE_LIMIT`），stderr 一行 `dsh: RATE_LIMIT: 429: {…}`，exit 1；
 *   - 以前这句只落 `error{code:'cli_error'}` ⇒ **不进熔断** ⇒ 额度没了还「换个任务再撞一轮」；
 *   - 现在 `parseTopLevelError` / `parseStatus(kind=error)` / stderr 钩子三处都经 `dshErrorEvent` 归一：
 *       限流语境 ⇒ `error{code:'rate_limited', rateLimitKind, evidence}`；
 *       分类**只用** rate-limit-breaker.ts 的 `classifyRateLimitKind`（唯一分类器，不另写正则）——
 *       配额耗尽（2056 / 配额文案）走长窗口熔断，裸 429 只是 transient；
 *   - adapter 只管归一：stdout 里出现 `error{rate_limited}` 之后的**杀树与熔断归 runtime**（本文件不做）。
 *
 * ============ 瞬时过载（503）语境（@since task_1797546021157_1，2026-12-18 事故）============
 *   - 事故：上游瞬时过载回 `The AI service is temporarily overloaded | 503` / `system_cpu_overloaded`
 *     —— 两句都**不是**限流（没有 429、没有 rate limit / too many requests 字样）⇒ 此前一律落
 *     `error{code:'cli_error'}` ⇒ 任务**立即 failed**、编组被连坐 cancelled，且**没有任何退避**；
 *   - 现在：限流语境判定（{@link isDshRateLimitMessage}）把「过载语义」并进来（口径见该函数注释），
 *     归一产物仍是 `error{code:'rate_limited', rateLimitKind, evidence}`，
 *     分类**仍只**交给 `classifyRateLimitKind`（过载文案没有配额语义 ⇒ 落 `transient`）；
 *   - 裸 `503`（无过载语义）**不算**限流语境 —— 宁窄勿宽：认错会让熔断器凭空封通道，
 *     认漏只是维持今天的 `cli_error`（不会更坏）。
 *
 * ============ 降级语义（task_088 需求④）============
 *   - 本机没有 npx → 子进程拉不起来 → runtime 出 error{code:'spawn_failed'}（runtime 兜底，不假成功）；
 *   - npx 在但拉不到 @deepseek-ai/dsh（断网 / 源不可达）→ npx 非 0 退出 → runtime 出
 *     error{code:'nonzero_exit'}（同样是真失败，绝不假装成功）。
 *
 * ============ 绕 mise shim 直启（@since task_1798133227938_40）============
 *   - 事故形态（2026-12-24 真机实证）：任务 worktree 仓根 `.mise.toml` 钉 node=23.11.1
 *     ⇒ mise 的 **lazy shim 按 cwd 自解析 node**（`~/.local/share/mise/shims/dsh` → `/usr/bin/mise`；
 *     omarchy-tools.toml 里 `"npm:@deepseek-ai/dsh" = { …, lazy_bins = ["dsh"] }`）
 *     ⇒ 它把 cwd 钉版那颗 node 注进执行 env ⇒ **我们垫进 PATH 的候选（26.14.0）被架空**
 *     ⇒ dsh 的入口（`lib/bin.js` 用 `import.meta.main` 当入口判据，node < 24 下恒 undefined）
 *     整段跳过 ⇒ `dsh --version` **exit 0 且零输出** ⇒ 真跑那一轮秒死、零事件、零 message；
 *   - 对策：**候选解析升级为「绕 shim 直启」** —— 不再用 PATH 找 dsh，而是解析出 dsh 的
 *     **真实入口**（`lib/bin.js`，见 ../dsh-entry.ts），再用**候选 node 的绝对路径**直接 exec 它：
 *       - node 是绝对路径 ⇒ **不经 PATH 解析** ⇒ cwd 钉版 node 架空不到我们；
 *       - dsh 侧的 argv 语义**一个字节都不变**（入口是「跑哪个文件」，不是给 dsh 的参数）；
 *   - 自愈是**两阶段**：阶段一（既有）垫 PATH 重探 —— PATH 上那颗 dsh **认**我们垫的 PATH 时胜出；
 *     阶段二（本单）绕 shim 直启 —— 阶段一全败时（shim 按 cwd 架空的那种）胜出；
 *   - 留痕：spawn_trace 增记解析方式（`launchMode` = shim / direct）与**最终** node 路径（`nodePath`）
 *     —— 直启形态下 `nodeBin` 必须报**那颗** node 的目录（报 PATH 上第一颗就是撒谎：那颗是 cwd 钉版的）。
 *
 * @since v3.33（task_088）
 */

import { spawn } from 'child_process';
import { existsSync, realpathSync, statSync } from 'fs';
import os from 'os';
import path from 'path';

import {
  resolveSecretRefNode,
  type SecretRef,
  type SecretRefResolution,
} from '../../secretref';
import {
  DSH_ENDPOINT_PATCH_FILE,
  type DshModelEndpoint,
  type DshRunner,
} from '../dsh-endpoint';
import { ensureDshEndpointPatch } from '../dsh-endpoint-patch-node';
import {
  resolveDshEntry,
  resolveMiseDataDir,
  type DshEntryResolution,
} from '../dsh-entry';
import { ensureDshSandboxPatch, DSH_SANDBOX_PATCH_FILE } from '../dsh-sandbox-patch';
import { type DshMcpClientConfig } from '../dsh-mcp-client';
import { DSH_MCP_CLIENT_PATCH_FILE } from '../dsh-mcp-client';
import { ensureDshMcpClientPatch } from '../dsh-mcp-client-patch-node';
import { resolveDshGlobalNodeBinDir } from '../dsh-node-runtime';
import {
  classifyRateLimitKind,
  extractParenthesizedCodes,
  isTransientOverloadMessage,
  type RateLimitEvidence,
} from '../rate-limit-breaker';
import {
  asRecord,
  asString,
  buildRateLimitEvidence,
  CALL_TIMEOUT_CODE,
  tryParseJson,
  type CliAdapter,
  type SpawnOptions,
  type TransportEvent,
} from '../transport';
import { checkExtraWritablePath, resolveExtraWritableGitDirs } from '../sandbox-whitelist';

import {
  compatFixture,
  dshFixture,
  type AdapterCapabilityDeclaration,
} from './capability';
import {
  DSH_LOCAL_PROBE_BINARY,
  DSH_LOCAL_PROBE_VERSION_ARGS,
  DSH_PACKAGE_NAME,
  DSH_VERSION_PROBE_ARGS,
} from './dsh-probe';

// dsh 的 npm 包名与安装探针参数（#224）现居 dsh-probe.ts（纯常量模块，零 import）——
// why 拆出去：agent-detector（client 可达图）需要探针参数，而本文件拖着 node 侧依赖，
//   静态引入会把 client 图连坐进 node 图（#224 R2：vite build 在 __vite-browser-external 挂）。
//   双方共引 dsh-probe.ts，这里转发导出保持既有公共面不变（cli-transport/index 的再出口照旧）。
export { DSH_PACKAGE_NAME, DSH_VERSION_PROBE_ARGS };

/** dsh 的 headless profile 名（默认）。 */
export const DSH_HEADLESS_PROFILE = 'headless';

/**
 * dsh 的运行器：dsh 不装全局也能跑 —— 走 `npx -y --package <包名> dsh`（npx 命中 PATH 上的 dsh 时
 * 直接跑它，否则按需把包装进 npx 缓存）。故 adapter 的 binary 是 npx，不是 dsh。
 * why 是 `--package` 而不是裸包名（@since task_1798056818932_30）：npm exec 把首个位置参数当**命令**
 *   ⇒ 裸包名会被 `sh -c` 退化 ⇒ exit 127（详见文件头「运行器形态」一节）。
 */
export const DSH_RUNNER_BINARY = 'npx';

/**
 * 本地 dsh 的二进制名（@since task_219）—— 运行器切到 `local` 时用它。
 * why 要这条快路径：本机实测 npx 形态冷启动 **81 秒**（成本在 npm 抓包那一段 ⇒ 与包名怎么传无关），
 *   而 PATH 上已装 dsh（mise 装的 0.2.2-rc.5）时直接跑它是秒级。
 * @since task_1797712743974_1：常量本体迁到 dsh-probe.ts（DSH_LOCAL_PROBE_BINARY），
 *   与探测侧共引同一份叶子 —— 探测与运行不再两张皮（mission_1797708716575_2）。
 *   这里转发导出保持既有公共面（cli-transport/index 的再出口）与运行时行为零改动。
 */
export const DSH_LOCAL_BINARY = DSH_LOCAL_PROBE_BINARY;

/**
 * dsh 的 CLI 本体名（bin 名）—— npx 运行器形态下它是**要跑的 command**（@since task_1798056818932_30）。
 *
 * why 与 {@link DSH_LOCAL_BINARY} 同值却另起一个名：两者指的是同一个可执行文件，
 *   但**位置语义不同** —— local 形态它是 binary（压根不在 argv 里），npx 形态它是 argv 里的 command 段；
 *   混用一个名字会让人误以为 npx 形态跑的是「本地安装的那份」。
 */
const DSH_CLI_COMMAND = DSH_LOCAL_BINARY;

/** 覆盖层的缺省落点目录（@since task_219）：`<tmp>/stratix-dsh`。 */
export const DSH_DEFAULT_PATCH_DIR = 'stratix-dsh';

export interface DshAdapterOptions {
  /** npm 包名；缺省 `@deepseek-ai/dsh`。 */
  readonly packageName?: string;
  /** profile 名；缺省 `headless`（one-shot runner：答一个任务就退出）。 */
  readonly profile?: string;
  /** 追加的环境变量（如代理：https_proxy / http_proxy）。 */
  readonly env?: Readonly<Record<string, string>>;
  /**
   * 运行器（@since task_219）：`'npx'`（缺省）| `'local'`（直接跑 PATH 上的 dsh）。
   * argv 口径（@since task_1798056818932_30）：`'local'` 形态的 argv 与本单之前**逐字不变**；
   *   `'npx'` 形态的 argv 在本单**刻意改形**（包名改走 `--package`、CLI 本体名 `dsh` 做 command）
   *   ⇒ 那一段「argv 与今天逐字节相同」的口径随本单失效，别再拿它当不变量。
   */
  readonly dshRunner?: DshRunner;
  /**
   * 模型端点（@since task_219，**进程级**配置）：配了就经 `--patch` 覆盖层切默认模型；
   * 缺省 = dsh 出厂路由（`deepseek-official:deepseek-flash`，没有 DeepSeek 凭据就 MISSING_CREDENTIAL）。
   *
   * why 是进程级而不是任务级：dsh headless **没有 `--model` 旗标** ——
   *   模型由**进程级端点配置**决定，角色级模型绑定对 dsh 不生效（照旧走「模型绑定未生效」埋点）。
   */
  readonly dshModelEndpoint?: DshModelEndpoint;
  /**
   * MCP client 覆盖层配置（@since task_1797613062251_3，**进程级**配置）：配了就在模型端点层
   * 之后**再推一段 `--patch`**（stratix-mcp-client.patch.yml），给 dsh runner 挂一个 stdio MCP server
   * （工具注册成 `mcp__<serverName>__<tool>`）；缺省/未配 ⇒ 不推这一段（argv 与今天逐字节相同）。
   *
   * why 进程级同端点：同一面 `--patch` 启动器旗标，且 worker 用的工具面本来就该跟通道走
   * （服务端 worker 面的可见集是 WORKER_MCP_TOOL_NAMES，与具体任务无关）。
   */
  readonly dshMcpClient?: DshMcpClientConfig;
  /**
   * 覆盖层文件的落点目录：缺省 `path.join(os.tmpdir(), 'stratix-dsh')`。
   * why 可配：service 侧把它落在 `<dataDir>/dsh`（跟着数据目录走，便于运维查看与清理）。
   */
  readonly dshPatchDir?: string;
  /** mise global node 的 bin 目录解析口；缺省读 installs/node/global，测试可注入固定目录。 */
  readonly resolveGlobalNodeBinDir?: () => string;
  /**
   * **凭据解析口**（@since task_1797532214727_9 · AGENT-COMPAT §8 P1-2）——
   *   把端点里的 SecretRef（`file` / `exec` / `store`）解析成值。
   *
   * 缺省 = 生产实现（secretref/node.ts：读盘 / 跑命令 / 走后端注册表）；
   *   单测注入假实现 —— 测试**不真读用户凭据**。
   *
   * 口径：解析出来的值**只**进子进程环境（通道名 = 端点的 `apiKeyEnv`）——
   *   不进 argv、不进日志、不进回执、不进事件序列化。
   */
  readonly resolveSecret?: (ref: SecretRef) => Promise<SecretRefResolution>;
  /**
   * **版本探针口**（@since task_1798078110915_12）—— spawn 前跑 `dsh --version` 的探针
   * （local 运行器专用；npx 形态压根不跑 PATH 上的 dsh ⇒ 零改动）。
   *
   * 缺省 = 生产实现（{@link runDshVersionProbe}：真跑一次短命进程，有界超时）；
   * 单测注入假探针 —— 单测**不真跑 dsh**（探针面与实跑面必须同源，但单测不碰真机）。
   */
  readonly probeVersion?: DshVersionProbe;
  /**
   * **node 候选目录**（@since task_1798078110915_12）—— 静默自愈时逐个试的候选（按序，
   * 取首个探针通过者）。值 = node 可执行文件 / 含 node 的 bin 目录 / mise 版本目录。
   *
   * 缺省 = {@link resolveNodeCandidateSpecs} 的生产候选序
   * （显式钉 STRATIX_DSH_NODE_BIN → mise installs/node/latest → mise installs/node/global）。
   */
  readonly nodeBinCandidates?: readonly string[];
  /**
   * **显式钉的 node**（@since task_1798078110915_12）—— 值 = node 可执行文件或含 node 的 bin 目录。
   *
   * 缺省 = 读环境变量 {@link DSH_NODE_BIN_ENV_VAR}（部署期开关；adapter 与 service 同进程）。
   */
  readonly dshNodeBin?: string;
  /**
   * **dsh 真实入口的解析口**（@since task_1798133227938_40）—— 绕 shim 直启时要知道「跑哪个文件」。
   *
   * 缺省 = 生产实现（dsh-entry.ts 的 {@link resolveDshEntry}：先读 PATH 上 dsh 的 shim 脚本，
   *   读不出再按 npm 包布局找 `@deepseek-ai/dsh` 的包根 ⇒ 读 package.json 的 bin 字段）；
   *   单测注入假解析器 ⇒ 单测**不依赖本机 mise 布局**。
   */
  readonly resolveDshEntry?: (
    env: Readonly<Record<string, string | undefined>>,
  ) => DshEntryResolution | null;
}

/**
 * dsh 运行时 node 的**显式钉**（环境变量名）—— 值 = node 可执行文件，或含 node 的 bin 目录。
 *
 * why 单独开这个开关：node 运行时解析**取决于部署环境**（PATH 上第一颗 node 是哪一版，
 *   服务单元与开发机可能完全不同）⇒ 运维需要一个「这一条道就用这颗 node」的口子。
 * why 在 adapter 直读环境变量（不经 adapterOptions）：这个钉是**部署期开关**
 *   （systemd 单元 / 启动脚本的 env）⇒ adapter 与 service 同进程，直读即得；
 *   adapterOptions 那条面是「调用方逐次配置」，语义不是同一件事，不混用。
 */
export const DSH_NODE_BIN_ENV_VAR = 'STRATIX_DSH_NODE_BIN';

/** 版本探针的结论三态（口径见 {@link classifyVersionProbe}）。 */
export type DshVersionProbeVerdict =
  /** 探针吐了版本（stdout 非空）⇒ dsh 运行时可用。 */
  | 'ok'
  /** exit 0 且零输出 ⇒ dsh 入口整段跳过（node 运行时解析失效的那一档）。 */
  | 'silent'
  /** 探针失败（非 0 退出 / 超时 / 压根没起来）⇒ 不是「静默」那一档。 */
  | 'broken';

/** 版本探针的入参（**子进程视角**：env 就是这一轮真正会用的那份）。 */
export interface DshVersionProbeInput {
  /** 要探的可执行名（local 运行器 = PATH 上的 dsh）。 */
  readonly binary: string;
  /** 探针参数（`--version`；版本取 dsh 自报）。 */
  readonly args: readonly string[];
  /** 探针进程的环境（PATH 决定它会解析到哪颗 node）。 */
  readonly env: Readonly<Record<string, string>>;
  /** 探针的工作目录（缺省 = 继承本进程）。 */
  readonly cwd?: string | undefined;
}

/** 版本探针的出参。 */
export interface DshVersionProbeResult {
  /** 探针的退出码（null = 被信号杀掉 / 压根没起来）。 */
  readonly exitCode: number | null;
  /** 探针 stdout（**有上限**，见 {@link DSH_VERSION_PROBE_OUTPUT_MAX}）。 */
  readonly stdout: string;
  /** 探针 stderr（有上限）。 */
  readonly stderr: string;
  /** 探针是否超时（超时 ⇒ 结论不可信，不当作通过）。 */
  readonly timedOut: boolean;
  /** 探针压根没起来的错误文案（空 = 起来了）。 */
  readonly launchError?: string | undefined;
}

/**
 * 版本探针端口（依赖注入；单测注入假探针 ⇒ 单测不真跑 dsh）。
 * 生产实现 = {@link runDshVersionProbe}。
 */
export type DshVersionProbe = (input: DshVersionProbeInput) => Promise<DshVersionProbeResult>;

/** 版本探针的超时上限（ms）—— 探针不许挂住一轮对话。 */
export const DSH_VERSION_PROBE_TIMEOUT_MS = 5_000;

/** 版本探针的单流输出捕获上限（字符）—— 内存不许无界。 */
export const DSH_VERSION_PROBE_OUTPUT_MAX = 8_192;

/** node 候选数上限 —— 候选序不许无界。 */
export const DSH_NODE_CANDIDATE_MAX = 8;

/** 错误 → 一行文案（不吞异常、不编造）。 */
function describeProbeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * 版本探针的生产实现（真跑一次 `dsh --version`）。
 *
 * why 自己 spawn 而不借 runtime 的进程工厂：探针发生在 **prepare 阶段**（spawn 之前），
 *   runtime 的工厂那时还没接手 ⇒ 探针是**独立的一次**短命进程。
 *
 * 边界（perf 硬约束）：
 *   - **有界超时**（{@link DSH_VERSION_PROBE_TIMEOUT_MS}）⇒ 到点 SIGKILL，不许挂住一轮对话；
 *   - **输出有上限**（{@link DSH_VERSION_PROBE_OUTPUT_MAX}）⇒ 内存不许无界；
 *   - **定时器清理**（结束即 clearTimeout）⇒ 不留悬挂句柄。
 */
export const runDshVersionProbe: DshVersionProbe = (input) =>
  new Promise<DshVersionProbeResult>((resolve) => {
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let settled = false;
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(input.binary, [...input.args], {
        env: { ...input.env },
        ...(input.cwd !== undefined ? { cwd: input.cwd } : {}),
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });
    } catch (error) {
      resolve({
        exitCode: null,
        stdout: '',
        stderr: '',
        timedOut: false,
        launchError: describeProbeError(error),
      });
      return;
    }
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, DSH_VERSION_PROBE_TIMEOUT_MS);
    timer.unref?.();
    const finish = (result: DshVersionProbeResult): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    const append = (current: string, chunk: unknown): string => {
      if (current.length >= DSH_VERSION_PROBE_OUTPUT_MAX) return current;
      const text = typeof chunk === 'string' ? chunk : String(chunk);
      return current + text.slice(0, DSH_VERSION_PROBE_OUTPUT_MAX - current.length);
    };
    child.stdout?.on('data', (chunk: unknown) => {
      stdout = append(stdout, chunk);
    });
    child.stderr?.on('data', (chunk: unknown) => {
      stderr = append(stderr, chunk);
    });
    child.on('error', (error: unknown) => {
      finish({ exitCode: null, stdout, stderr, timedOut, launchError: describeProbeError(error) });
    });
    child.on('close', (code: number | null) => {
      finish({ exitCode: code, stdout, stderr, timedOut });
    });
  });

/**
 * 版本探针结论的三态判定（纯函数；**宁窄勿宽**）。
 *
 *   - `ok`：stdout 非空（dsh 自报了版本）⇒ 运行时可用；
 *   - `silent`：exit 0 且**双路零输出** ⇒ dsh 入口整段跳过（2026-12-24 真机实证的那一档：
 *     node < 24 下 `import.meta.main` 恒 undefined ⇒ dsh 的入口段整段跳过 ⇒ 秒死零事件）；
 *   - `broken`：其余一切（非 0 退出 / 超时 / 压根没起来 / 只有 stderr）⇒
 *     **不是**「静默」那一档 ⇒ 按实况放行（真 spawn 会给出权威错误文案，探针不许替它编一个）。
 *
 * why 不把 stderr 也算「有输出」：stderr 有输出而 stdout 空 = dsh 自己有话要说
 *   （缺凭据 / 参数非法）⇒ 那是 dsh 的错，不是 node 运行时解析的错 ⇒ 换 node 治不好它。
 */
export function classifyVersionProbe(result: DshVersionProbeResult): DshVersionProbeVerdict {
  if (result.launchError !== undefined) return 'broken';
  if (result.timedOut) return 'broken';
  if (result.stdout.trim().length > 0) return 'ok';
  if (result.exitCode === 0 && result.stderr.trim().length === 0) return 'silent';
  return 'broken';
}

/** node 候选（原始取值 + 人类可读的来源标签）。 */
export interface DshNodeCandidateSpec {
  /** 候选来源标签（进死因文案：显式钉 / mise latest / mise global …）。 */
  readonly label: string;
  /** 原始取值（node 可执行文件 / 含 node 的 bin 目录 / mise 版本目录）。 */
  readonly spec: string;
}

/**
 * dsh 入口的**解析方式**（@since task_1798133227938_40）—— 「这一轮 dsh 是怎么被找到并拉起来的」。
 *
 *   - `shim`：走 PATH 上的 dsh（mise lazy shim / npm `.bin` 包装脚本）⇒ **它按自己的口径挑 node**
 *     （mise shim 按 cwd 的 `.mise.toml` 自解析 ⇒ 任务 worktree 钉版 node 会把我们的候选架空）；
 *   - `direct`：**绕开 shim**，用一颗**绝对路径**的 node 直接 exec dsh 的真实入口
 *     ⇒ cwd 钉版 node 架空不到它（node 不经 PATH 解析）。
 *
 * 口径：进 spawn_trace 留痕（runtime.ts 的 formatSpawnTrace）⇒ 事故复盘当场可查「这一轮走的是哪条腿」。
 */
export type DshLaunchMode = 'shim' | 'direct';

/**
 * 直启计划（@since task_1798133227938_40）—— 一旦定下来，这轮就**不走 PATH 上的 dsh**。
 */
export interface DshDirectLaunch {
  /** node 可执行文件的**绝对路径**（不经 PATH 解析 ⇒ cwd 钉版 node 架空不到它）。 */
  readonly nodeBinary: string;
  /** dsh 真实入口的绝对路径（`lib/bin.js` 之类）。 */
  readonly entry: string;
  /** 入口来源标签（进死因 / 留痕）。 */
  readonly source: string;
}

/** 该目录里有没有 node 可执行文件。 */
function hasNodeBinary(dir: string): boolean {
  return existsSync(path.join(dir, process.platform === 'win32' ? 'node.exe' : 'node'));
}

/**
 * 候选取值 → node 的 bin 目录（解析不出 ⇒ null，**不编造**）。
 *
 * 认三种形态：
 *   - **版本目录**（如 `…/installs/node/26.14.0`）⇒ 取它的 `bin/`；
 *   - **bin 目录**（含 node）⇒ 就是它；
 *   - **可执行文件**（如 `/usr/bin/node`）⇒ 取它所在的目录（PATH 按目录找 node）。
 *
 * why 统一成 bin 目录：自愈的杠杆是**换 PATH 里的 node**（argv 一个字节都不动）⇒
 *   候选必须能落成「PATH 最前那一段」。
 */
export function resolveNodeBinDir(spec: string): string | null {
  const value = spec.trim();
  if (value.length === 0) return null;
  let isDirectory = false;
  try {
    isDirectory = statSync(value).isDirectory();
  } catch {
    return null; // 取值不在位 ⇒ 这个候选不可用（不猜、不编造）
  }
  let binDir: string | null = null;
  if (isDirectory) {
    const nested = path.join(value, 'bin');
    if (hasNodeBinary(nested)) binDir = nested;
    else if (hasNodeBinary(value)) binDir = value;
  } else {
    binDir = path.dirname(value);
  }
  if (binDir === null) return null;
  try {
    return realpathSync(binDir);
  } catch {
    return binDir;
  }
}

/**
 * PATH 上**第一颗** node 所在的目录（PATH 顺序即解析顺序；找不到 ⇒ null）。
 *
 * why 要它：spawn_trace 那一行要记「这轮 dsh 会用哪颗 node」—— 那颗 node 由
 * **PATH 顺序**决定（aube-bin-shim 的 `exec node` 走的就是这条扫描）⇒ 与实跑同源。
 */
export function resolveNodeOnPath(pathEnv: string | null | undefined): string | null {
  if (pathEnv === null || pathEnv === undefined || pathEnv.length === 0) return null;
  for (const dir of pathEnv.split(path.delimiter)) {
    if (dir.length === 0) continue;
    if (!hasNodeBinary(dir)) continue;
    try {
      return realpathSync(dir);
    } catch {
      return dir;
    }
  }
  return null;
}

/**
 * 候选序（生产缺省）：**显式钉 → mise installs/node/latest → mise installs/node/global**。
 *
 * why latest 在 global 前面：本单要的是「**能跑 dsh 的那颗 node**」⇒ 优先最新那版
 *   （本机 latest = 26.14.0 ⇒ `dsh --version` 自报 0.3.0-rc.4）；
 *   global 只是兜底（且 prepare 早先那条垫 PATH 的动作用的就是它）。
 * why 显式钉排第一：运维显式指定 ⇒ 显式优先（钉不动就落到下面两档，并在死因文案里点名）。
 */
export function resolveNodeCandidateSpecs(
  env: Readonly<Record<string, string | undefined>>,
  pinned?: string | undefined,
): readonly DshNodeCandidateSpec[] {
  const specs: DshNodeCandidateSpec[] = [];
  const pin = pinned?.trim();
  if (pin !== undefined && pin.length > 0) {
    specs.push({ label: `显式钉 ${DSH_NODE_BIN_ENV_VAR}`, spec: pin });
  }
  const miseDir = resolveMiseDataDir(env);
  specs.push({ label: 'mise installs/node/latest', spec: path.join(miseDir, 'installs', 'node', 'latest') });
  specs.push({ label: 'mise installs/node/global', spec: path.join(miseDir, 'installs', 'node', 'global') });
  return specs.slice(0, DSH_NODE_CANDIDATE_MAX);
}

/**
 * 探针看到的 env（= 子进程真正会看到的那份：主进程 env 垫底 + 本轮 env 覆盖）。
 *
 * why PATH 要单独按 spawn-env 的优先级再算一遍（调用方 env > STRATIX_CLI_ENV > 主进程 env）：
 *   探针面必须与实跑面**同源** —— native-preflight.ts 记着 12-21 那次真机复发
 *   （观测腿跑错环境 ⇒ 探的是另一颗 node ⇒ 探绿实跑崩）。宁可多算一步，不许两张皮。
 */
function buildProbeEnv(env: Readonly<Record<string, string>>): Record<string, string> {
  const merged: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (typeof value === 'string') merged[key] = value;
  }
  Object.assign(merged, env);
  if (merged.PATH === undefined || merged.PATH.length === 0) {
    const fromCliEnv = readCliEnvPath(process.env.STRATIX_CLI_ENV);
    if (fromCliEnv !== null) merged.PATH = fromCliEnv;
  }
  return merged;
}

/** STRATIX_CLI_ENV 里显式给的 PATH（非法 JSON ⇒ 不取，与 spawn-env 同口径）。 */
function readCliEnvPath(raw: string | undefined): string | null {
  if (raw === undefined || raw.trim().length === 0) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      const value = (parsed as Record<string, unknown>).PATH;
      if (typeof value === 'string' && value.length > 0) return value;
    }
  } catch {
    // 不是合法 JSON ⇒ 与 spawn-env 同一口径：不注入
  }
  return null;
}



/**
 * 解析一行 dsh 运行事件（NDJSON）。
 * why 不认识的事件类型一律跳过：dsh 自我声明 dev preview、必有破坏性变更，
 *   不能因为多出一个新事件类型就让整轮对话崩掉（协议演进留口）。
 */
export function parseDshLine(line: string): readonly TransportEvent[] {
  const event = tryParseJson(line);
  if (!event) return []; // 非 JSON 行（banner / 警告）—— 跳过，不当错误。

  switch (asString(event.type)) {
    case 'session':
      return parseSession(event);
    case 'text':
      return parseText(event);
    case 'thinking':
      return []; // 推理块不是「agent 说的话」—— 不上送成 message（否则聊天记录里全是内心戏）。
    case 'tool_call':
      return parseToolCall(event);
    case 'tool_result':
      return parseToolResult(event);
    case 'status':
      return parseStatus(event);
    case 'error':
      // 顶层 error 事件：dsh-headless 的 fail() 在 --json 模式下把致命错误写成
      // {"type":"error","message":"..."} 再 exit 1（实测：未知 --session-id 就是这条）。
      // 不解析它的话，这句原因只会落进 stderr 尾巴（nonzero_exit），错误码更粗、消息更晚。
      return parseTopLevelError(event);
    case 'final':
      // 终局事件里的 text 与 text 事件是同一段回答（dsh 源码：final 携带默认模式打印的那份答案）。
      // 不再上送成 message —— 重复上送会让同一句话在聊天记录里出现两次
      // （与 adapters/claude.ts 对 result 事件的同一口径）。
      return [];
    default:
      return [];
  }
}

/** session：带 sessionId —— 原样透传给 AgentProfile.externalSessionId。 */
function parseSession(event: Record<string, unknown>): readonly TransportEvent[] {
  const sessionId = asString(event.sessionId);
  return sessionId ? [{ type: 'session', sessionId }] : [];
}

/** text：回答文本 → message。 */
function parseText(event: Record<string, unknown>): readonly TransportEvent[] {
  const text = asString(event.text);
  return text ? [{ type: 'message', text }] : [];
}

/** tool_call：工具名 + 入参 → tool_use（callId 原样当工具调用 id）。 */
function parseToolCall(event: Record<string, unknown>): readonly TransportEvent[] {
  const tool = asString(event.tool);
  if (!tool) return [];
  return [
    {
      type: 'tool_use',
      tool,
      input: event.input,
      id: asString(event.callId) ?? undefined,
    },
  ];
}

/**
 * tool_result：工具回执 → tool_result。
 * why 不把 status='error' 升格成 error 事件：工具报错是**这一次工具调用**失败，
 *   agent 通常会看到回执后重试或换路子；整轮失败由 turn_end 的 reason 决定。
 */
function parseToolResult(event: Record<string, unknown>): readonly TransportEvent[] {
  return [
    {
      type: 'tool_result',
      id: asString(event.callId) ?? undefined,
      text: asString(event.result) ?? undefined,
    },
  ];
}

// ============================================================================
// 上游限流归一（@since mission_1796622577507_9）—— 纯函数，分类只交给 rate-limit-breaker.ts
// ============================================================================

/** 内嵌 JSON 信封最多试前几个 `{`（有界：文案是上游给的，不许它决定这里的开销）。 */
const EMBEDDED_JSON_MAX_ATTEMPTS = 8;

/** dsh 诊断行的前缀（dsh-headless 的 `dsh: <CODE>: <原因>`）。 */
const DSH_STDERR_PREFIX = 'dsh:';

/**
 * dsh 错误文案是不是「上游限流」语境：以 HTTP 状态 429 开头，或含 rate_limit / rate limit /
 * too many requests 字样，**或**是瞬时过载语境（rate-limit-breaker.ts 的
 * {@link isTransientOverloadMessage} —— 两个通道共用**同一份**判据）。
 *
 * 口径（宁窄勿宽）：
 *   - 「开头」= 去掉首尾空白后以 `429` 起头且后面不再是数字（`429: {…}` / `429 Too Many Requests`）；
 *   - 字样不分大小写（`RATE_LIMIT` / `rate_limit_error` / `Too many requests` 都算）；
 *   - 过载语境（@since task_1797546021157_1）：`temporarily overloaded` / `system_cpu_overloaded`
 *     单独在场就算；`503` 要与过载语义**同时**在场才算（裸 503 不算）；
 *   - 其它一切（`MISSING_CREDENTIAL: …` / `unknown session` / 普通句子）⇒ **不是**限流语境。
 *
 * why 这么窄：它只决定「要不要交给限流分类器」—— 认错了会把普通失败记成限流，
 *   让熔断器凭空封通道；认漏了只是维持今天的 cli_error（不会更坏）。
 */
export function isDshRateLimitMessage(message: string): boolean {
  return (
    /^\s*429\b/.test(message) ||
    /rate[_\s]limit|too\s+many\s+requests/i.test(message) ||
    isTransientOverloadMessage(message)
  );
}

/**
 * dsh 错误文案是不是「CLI 上游调用超时」语境（@since task_1797796927240_3）。
 *
 * 真机形状（dsh 的上游调用看门狗，120s 无输出）：`调用超时:120000ms 无输出`。
 * 口径（宁窄勿宽）：「调用超时」起头且带毫秒读数 —— 认错会把普通 CLI 报错记成超时；
 *   认漏只是维持今天的 cli_error 分类（不会更坏）。冒号全角/半角都认。
 */
export function isDshCallTimeoutMessage(message: string): boolean {
  return /^调用超时[:：]\d+ms/.test(message);
}

/**
 * 从文案里刨出内嵌 JSON 对象的 `type` / `code` 字符串值（结构化类型码的载体）。
 *
 * 口径：只认「从某个 `{` 到**最后一个** `}`」能整体解析成对象的那一段（dsh 的文案形状是
 *   `429: {…}`，信封在句尾）；只取顶层的 `type` / `code`，且只收字符串值（数字 / null 不算类型码）；
 *   解析不了 ⇒ 空数组（**不编造**）。
 */
function extractEmbeddedTypeCodes(message: string): readonly string[] {
  const end = message.lastIndexOf('}');
  if (end === -1) return [];

  let start = message.indexOf('{');
  for (let attempts = 0; attempts < EMBEDDED_JSON_MAX_ATTEMPTS; attempts += 1) {
    if (start === -1 || start >= end) break;

    const doc = tryParseJson(message.slice(start, end + 1));
    if (doc) {
      const codes: string[] = [];
      for (const key of ['type', 'code'] as const) {
        const value = asString(doc[key]);
        if (value !== null && !codes.includes(value)) codes.push(value);
      }
      return codes;
    }
    start = message.indexOf('{', start + 1);
  }
  return [];
}

/**
 * 把一条 dsh 错误文案翻成事件：
 *   - 限流语境（{@link isDshRateLimitMessage}）⇒ `error{code:'rate_limited', rateLimitKind, evidence}`；
 *   - 否则 ⇒ `error{code:'cli_error'}`（与归一化之前逐字相同）。
 *
 * 证据（与 minimax 的 parseMinimaxStderrLine 同口径）：
 *   - `numericCodes`：文案里括号内的数字码（`(2056)` / `(429)`）—— `extractParenthesizedCodes`；
 *   - `typeCodes`：文案内嵌 JSON 对象（`429: {"type":"rate_limit_error",…}`）的 `type` / `code` 字符串值
 *     —— 解析不了就是空数组；
 *   - `texts`：整条文案。
 *   分类**只**交给 `classifyRateLimitKind`（唯一分类器）：裸 429 没有配额文案 ⇒ transient，
 *   由分类器裁决，这里不自己判。
 *
 * @param message dsh 的错误文案（`reason.error.message` / 顶层 error 的 message / stderr 诊断行）。
 * @param fallback 文案为**空串**时的兜底文案（与 `asString` 的空判定同口径：两处接线点已经用
 *   `asString(…) ?? fallback` 把缺失折成兜底；纯空白文案照旧原样透出，与改动前逐字相同）。
 */
export function dshErrorEvent(message: string, fallback: string): TransportEvent {
  const text = message.length > 0 ? message : fallback;
  if (!isDshRateLimitMessage(text)) {
    if (isDshCallTimeoutMessage(text)) {
      // CLI 上游调用超时（@since task_1797796927240_3）：code 仍是 timeout（词表逐字不动），
      // callTimeout marker 让上层不解析文案就能把「上游不干活」与「预算用完」分开。
      return { type: 'error', message: text, code: 'timeout', callTimeout: CALL_TIMEOUT_CODE };
    }
    return { type: 'error', message: text, code: 'cli_error' };
  }

  const evidence: RateLimitEvidence = {
    numericCodes: extractParenthesizedCodes(text),
    typeCodes: extractEmbeddedTypeCodes(text),
    texts: [text],
  };
  // 上游原始证据（@since task_268 的口径）：厂商码 / 配额文案就在原文里 ——
  //   归一化文案分不出「配额耗尽」与「普通限流」，原文能分。
  const evidenceText = buildRateLimitEvidence(text);

  return {
    type: 'error',
    message: text,
    code: 'rate_limited',
    rateLimitKind: classifyRateLimitKind(evidence),
    ...(evidenceText !== '' ? { evidence: evidenceText } : {}),
  };
}

/**
 * dsh 的 stderr 行 → 事件（可选钩子；@since mission_1796622577507_9）。
 *
 * 口径（宁窄勿宽）：
 *   - 只认 `dsh:` 起头的**诊断行**，且文案是上游限流语境（{@link isDshRateLimitMessage}）
 *     ⇒ 经 {@link dshErrorEvent} 归一成 `error{rate_limited}`（整行原文进 message / evidence）；
 *   - 其它行一律 `[]` —— stderr 不是对话内容，**不许**产出 message；普通错误照旧只进 stderr 尾巴
 *     （由 runtime 报 nonzero_exit，错误码与今天逐字相同）。
 *   运行时只在**进程非 0 退出的失败语境**采纳这里的限流事件（见 transport.ts 的 parseStderrLine 契约）；
 *   stdout 里已经出了结构化限流时不会被重复采纳。
 *
 * 真机形状（dsh 0.2.2-rc.5，桩上游回 429）：
 *   `dsh: RATE_LIMIT: 429: {"message":"已达到 Token Plan 用量上限：… (2056)","type":"rate_limit_error",…}`
 */
export function parseDshStderrLine(line: string): readonly TransportEvent[] {
  const text = line.trim();
  if (!text.startsWith(DSH_STDERR_PREFIX)) return [];
  if (!isDshRateLimitMessage(text)) return [];
  return [dshErrorEvent(text, 'dsh 执行失败')];
}

/**
 * 顶层 error 事件（dsh-headless 的 fail() 写的 {"type":"error","message":"..."}）。
 * why 单独认：它是**致命错误**的直述（未知 session id / 任务非法等），比 stderr 尾巴更早更准。
 * 上游限流（@since mission_1796622577507_9）：文案是限流语境时经 `dshErrorEvent` 归一成
 *   `error{rate_limited}`，其余仍是 `cli_error`（与归一化之前逐字相同）。
 */
function parseTopLevelError(event: Record<string, unknown>): readonly TransportEvent[] {
  return [dshErrorEvent(asString(event.message) ?? 'dsh 执行失败', 'dsh 执行失败')];
}

/**
 * status：只认 turn_end 的失败语义（其余 phase 只是进度心跳 —— 上送没有价值）。
 * reason.kind 的取值域（dsh-session 的 TurnEndReasonMap）：completed / aborted / blocked /
 *   error / max-tokens / interrupted / forked。其中只有 error 与 blocked 是「这一轮没成」。
 * aborted 交给 runtime 判（我们自己取消时 runtime 会自己出 error{aborted}，不重复报）；
 * max-tokens / interrupted 是「有插件兜住了」，不当失败。
 * 上游限流（@since mission_1796622577507_9）：`kind=error` 的文案是限流语境时经 `dshErrorEvent` 归一成
 *   `error{rate_limited}`（真机事故就是这条路：`reason.error.message` = `429: {… (2056)}`），
 *   其余仍是 `cli_error`；`kind=blocked` 不动。
 */
function parseStatus(event: Record<string, unknown>): readonly TransportEvent[] {
  if (asString(event.phase) !== 'turn_end') return [];
  const reason = asRecord(event.reason);
  const kind = asString(reason?.kind);
  if (kind === 'error') {
    const failure = asRecord(reason?.error);
    return [dshErrorEvent(asString(failure?.message) ?? 'dsh 执行失败', 'dsh 执行失败')];
  }
  if (kind === 'blocked') {
    return [{ type: 'error', message: 'dsh 任务被阻塞（turn_end reason=blocked）', code: 'cli_error' }];
  }
  return [];
}

/**
 * 造 dsh adapter。
 * @param options 包名 / profile / 追加环境变量 / 运行器 / 模型端点 / 覆盖层落点
 */
export function createDshAdapter(options: DshAdapterOptions = {}): CliAdapter {
  const packageName = options.packageName ?? DSH_PACKAGE_NAME;
  const profile = options.profile ?? DSH_HEADLESS_PROFILE;
  const runner: DshRunner = options.dshRunner ?? 'npx';
  const patchDir = options.dshPatchDir ?? path.join(os.tmpdir(), DSH_DEFAULT_PATCH_DIR);
  /**
   * dsh 第二层沙箱的附加可写根（@since task_1797964724440_7）—— prepare 里过滤好的那份。
   *
   * why 在 prepare 过滤而不是 buildArgs：adapter 契约是 buildArgs 纯函数（拼参不许碰文件系统），
   *   而过滤要做 `statSync`（判 isDirectory，剔掉 dsh bwrap 会抛 SandboxInvalidRootError 的
   *   不存在/非目录路径）—— IO 只能落在 prepare 这个唯一的 IO 口子里。
   * 缺省 = spawnOptions 不带 `extraWritableDirs` ⇒ 列表恒空 ⇒ argv 与本单之前**逐字相同**（零回归）。
   */
  let extraDirsForArgs: readonly string[] = [];
  /**
   * 本轮**真正会用的 PATH**（@since task_1798078110915_12）—— spawn_trace 的 nodeBin 取数口。
   * 缺省 null = 还没 prepare（没起过这一轮）⇒ describeSpawn 不给补充事实 ⇒ 留痕行逐字不变。
   */
  let effectivePath: string | null = null;
  /**
   * 直启计划（@since task_1798133227938_40）—— null = 这一轮仍走 PATH 上的 dsh（shim 形态）。
   *
   * why 是闭包状态而不是 adapterOptions：直启是**本轮**解析出来的结果（取决于 cwd 与候选序），
   *   不是调用方逐次配的入参 ⇒ 两件事不混用（同 {@link DSH_NODE_BIN_ENV_VAR} 的口径）。
   */
  let directLaunch: DshDirectLaunch | null = null;
  /**
   * 本轮的入口解析方式（留痕用）—— null = 还没解析（npx 形态压根不解析 ⇒ 留痕行逐字不变）。
   */
  let launchMode: DshLaunchMode | null = null;

  return {
    kind: 'dsh',
    /**
     * 本轮**真正**被拉起的可执行文件（@since task_1798133227938_40）。
     *
     *   - 直启形态 = 那颗**绝对路径**的 node（绕开 shim ⇒ cwd 钉版 node 架空不到它）；
     *   - 其余形态 = `dsh`（local）/ `npx`（npx 形态）—— 与本单之前**逐字相同**。
     *
     * why 是 getter：直启是 prepare 阶段解析出来的（runtime 在 prepare **之后**才读 binary）⇒
     *   同一个 adapter 对象先按 `dsh` 备好、再在 prepare 后切到直启形态。
     */
    get binary(): string {
      if (directLaunch !== null) return directLaunch.nodeBinary;
      return runner === 'local' ? DSH_LOCAL_BINARY : DSH_RUNNER_BINARY;
    },
    outputMode: 'jsonl',
    buildArgs(prompt: string, spawnOptions: SpawnOptions = {}): readonly string[] {
      // 该 adapter **不映射 model**（见 MODEL_FLAG_KINDS）——
      //   dsh 的 headless 命令面没有「指定模型」这个旗标。
      //   绑了模型也不静默吞掉：派单侧（task-service）会记一条「模型绑定未生效」埋点把这件事说出来。
      //   （@since task_219：模型由**进程级端点配置**决定，见下面的 `--patch` 覆盖层。）
      const args: string[] = [];
      // —— 直启形态（@since task_1798133227938_40）：入口路径进 argv 头一位 ——
      //   dsh 侧的 argv 语义**逐字不变**（入口是「跑哪个文件」，不是给 dsh 的参数）。
      if (directLaunch !== null) args.push(directLaunch.entry);
      if (runner === 'local') {
        // 本地运行器：直接跑 PATH 上的 dsh ⇒ 去掉 npx 的 `-y --package <包名> dsh` 四段。
        //   **逐字不变**（@since task_1798056818932_30：local 形态零回归）。
        args.push('--profile', profile);
      } else {
        // npx 运行器（@since task_1798056818932_30）：包名走 `--package`、CLI 本体名 `dsh` 做 command。
        //   why 不能是裸包名：npm exec 把**首个位置参数**当**要跑的命令**
        //   ⇒ `npx -y @deepseek-ai/dsh …` 退化成 `sh -c "@deepseek-ai/dsh …"` ⇒ exit 127、零事件零字节
        //   （R2 战报 §2.1 实测；R3 §4.2 收编：线上 runner=local ⇒ 这不是线上秒死的机制，
        //     但形态一旦被启用必死 ⇒ 本单只硬化它，零语义扩张）。详见文件头「运行器形态」一节。
        args.push('-y', '--package', packageName, DSH_CLI_COMMAND, '--profile', profile);
      }
      // 模型端点覆盖层（@since task_219）：紧跟在 `--profile <profile>` 后面 ——
      //   dsh 的启动器旗标在前、app 旗标在后、任务文本是最后一个位置参数。
      //   路径是**静态算出来的**（与 prepare 里落盘的是同一个路径）⇒ 不必回传路径。
      if (options.dshModelEndpoint) {
        args.push('--patch', path.join(patchDir, DSH_ENDPOINT_PATCH_FILE));
      }
      // MCP client 覆盖层（@since task_1797613062251_3）：紧随端点层之后 —— `--patch` 可重复，
      //   顺序固定为「端点在前、MCP 在后」；未配 ⇒ 不推这一段（argv 与今天逐字节相同）。
      if (options.dshMcpClient) {
        args.push('--patch', path.join(patchDir, DSH_MCP_CLIENT_PATCH_FILE));
      }
      // 第二层沙箱 policy 接线覆盖层（@since task_1797973256428_18）：R3 续作 ——
      //   R1 的 `--add-dir` 在生产 profile 链上撞 dsh-headless 0.3.0-rc.4 的硬校验
      //   （lib/index.js:294-297：requested roots ⊆ policy.additionalWritableRoots），
      //   生产 profile 用户层没有把 headlessStartup 接进 policy ⇒ 根进不了 policy ⇒ bwrap 二层只读。
      //   这里按 dsh 官方组合机制（--patch 可叠加、同 id 整体替换前层 config）推一层
      //   **逐字镜像** headless bundle sandbox-policy 行的覆盖层把接线补回 policy ——
      //   不复制 DSH_HOME（dsh 全部用户数据住 DSH_HOME 单根下，复制 = 会话恢复链断），
      //   不碰 ~/.dsh 机器配置。内容为常量（roots 经 ctx 读 --add-dir，不字面量进文件）。
      //   必须与 --add-dir 成对出现：extraDirsForArgs 为空 ⇒ 不落盘、不推旗标（argv 与 R1 前逐字节相同）。
      if (extraDirsForArgs.length > 0) {
        args.push('--patch', path.join(patchDir, DSH_SANDBOX_PATCH_FILE));
      }
      // dsh 第二层沙箱的洞（@since task_1797964724440_7）：`--add-dir <path>` 可重复 ⇒ N 个仓 N 对；
      //   位置在 patch 层之后、`--json` 之前（启动器旗标区，任务文本仍是最后一个位置参数）。
      //   列表为空（字段缺省 / 全被过滤）⇒ 一对都不加，argv 逐字不变。
      for (const dir of extraDirsForArgs) {
        args.push('--add-dir', dir);
      }
      args.push('--json');
      // 会话 id 原样透传：dsh 的语义是「认领这个持久化 Session」（未知 id 是 dsh 自己的错）。
      const sessionId = spawnOptions.sessionId;
      if (sessionId) args.push('--session-id', sessionId);
      // 任务文本作为**单个** argv 元素（不经 shell）—— 多词 / 带引号的 prompt 不会被拆词。
      args.push(prompt);
      return args;
    },
    parseLine: parseDshLine,
    parseStderrLine: parseDshStderrLine,
    /**
     * spawn 留痕的补充事实（@since task_1798078110915_12）—— 「这轮 dsh 会用哪颗 node」。
     *
     * 取数口 = 本轮真正会用的那份 PATH（prepare 定的：静默自愈时是换过 node 的那份）
     * ⇒ 与实跑**同源**（PATH 顺序即 aube-bin-shim 的 `exec node` 解析顺序）。
     * 键缺席（解析不出 node）⇒ runtime 的 spawn_trace 那行**逐字不变**（不追加字段）。
     *
     * ============ 直启形态的留痕（@since task_1798133227938_40）============
     *   `launchMode` = 这一轮走的是哪条腿（`shim` / `direct`）——
     *   `direct` 意味着「PATH 上那颗 dsh 被绕开了，cwd 钉版 node 架空不到我们」；
     *   `nodePath` = **真正**被 exec 的那颗 node 的绝对路径（直启形态下不是 PATH 上第一颗）。
     */
    describeSpawn(): {
      readonly nodeBin?: string;
      readonly launchMode?: DshLaunchMode;
      readonly nodePath?: string;
    } {
      // 直启形态：这轮用的是**那颗绝对路径的 node**（不是 PATH 上第一颗）⇒ 留痕必须说它。
      if (directLaunch !== null) {
        return {
          nodeBin: path.dirname(directLaunch.nodeBinary),
          launchMode: 'direct',
          nodePath: directLaunch.nodeBinary,
        };
      }
      const nodeBin = resolveNodeOnPath(effectivePath);
      if (nodeBin === null) {
        return launchMode !== null ? { launchMode } : {};
      }
      return {
        nodeBin,
        ...(launchMode !== null ? { launchMode } : {}),
        nodePath: path.join(nodeBin, process.platform === 'win32' ? 'node.exe' : 'node'),
      };
    },
    async prepare(spawnOptions: SpawnOptions): Promise<SpawnOptions> {
      // —— dsh 第二层沙箱：把合同点名仓过滤成可安全交给 `--add-dir` 的列表（@since task_1797964724440_7）——
      //   同一把尺两道滤网：`checkExtraWritablePath`（绝对路径 / 禁 .. / 禁 .git / 禁 / / 禁 /proc·/dev）
      //   与白名单构造（sandbox-whitelist.ts）口径一致；`isDirectory()` 再剔掉不存在 / 非目录的路径 ——
      //   dsh 的 bwrap 层对 additionalWritableRoots 里的坏路径抛 SandboxInvalidRootError 是**整单起不来**，
      //   按白名单「宁可少给一个洞，也不让整条沙箱报废」的既有口径只剔不加旗标。IO 落在 prepare
      //   （唯一的 IO 口子），buildArgs 只消费结果 ⇒ 纯函数契约不破。
      extraDirsForArgs = (spawnOptions.extraWritableDirs ?? []).flatMap((dir) => {
        const checked = checkExtraWritablePath(dir);
        if (!checked.ok) return [];
        try {
          return statSync(checked.path).isDirectory() ? [checked.path] : [];
        } catch {
          return [];
        }
      });
      // —— 链接 worktree 的 git 目录也要进 dsh 的可写根（@since task_1798297993019_29）——
      //   点名的附加仓若本身是链接 worktree（`.git` 是文件 ⇒ gitdir 在主检出 `.git/worktrees/<名字>`），
      //   外层 bwrap 放行了 git 目录而 dsh 自带的第二层沙箱没放行 ⇒ commit 仍在这一层撞 EROFS。
      //   派生路径追加在滤网**之后**（那把尺拒 `.git` 段，防的是派单面把 git 目录当仓根点名）；
      //   普通仓 / 主检出 ⇒ 空数组 ⇒ argv 逐字不变（零回归）。
      extraDirsForArgs = [...extraDirsForArgs, ...resolveExtraWritableGitDirs(extraDirsForArgs)];
      // 第二层沙箱接线覆盖层的落盘（@since task_1797973256428_18）：与 buildArgs 的推层条件
      //   同一开关（过滤后列表非空）⇒ IO 只在有附加根时发生；失败 ⇒ runtime 报
      //   error{code:'spawn_failed'}，绝不假成功。写入语义（幂等 / 原子 / 0o644）与端点层同一套。
      if (extraDirsForArgs.length > 0) {
        await ensureDshSandboxPatch({ patchDir });
      }
      // 模型端点覆盖层（@since task_219）与 mise global node 的 IO 都放在 prepare；
      //   纯解析仍留在 dsh-endpoint.ts。失败 ⇒ runtime 报 error{code:'spawn_failed'}，绝不假成功。
      const endpoint = options.dshModelEndpoint;
      if (endpoint) {
        await ensureDshEndpointPatch({ patchDir, endpoint });
      }
      // MCP client 覆盖层（@since task_1797613062251_3）：落盘照端点层同一套语义（幂等 / 原子 / 0o644）；
      //   失败 ⇒ runtime 报 error{code:'spawn_failed'}，绝不假成功。
      const mcpClient = options.dshMcpClient;
      if (mcpClient) {
        await ensureDshMcpClientPatch({ patchDir, config: mcpClient });
      }
      const env = { ...(options.env ?? {}), ...(spawnOptions.env ?? {}) };
      // —— 凭据注入（@since task_1797532214727_9 · AGENT-COMPAT §8 P1-2）——
      //   `file` / `exec` / `store` 三类来源：值不在进程环境里 ⇒ Stratix 必须自己取出来，
      //   再**只**送到子进程环境（通道名 = endpoint.apiKeyEnv）。
      //   why 在 prepare 而不是 buildArgs：buildArgs 的产物是 argv（会进 ps / 审计日志）
      //     ⇒ 凭据值进 argv 就是泄密（硬红线）。
      //   why 失败就抛：抛 ⇒ runtime 报 error{code:'spawn_failed'}（准备阶段失败），
      //     **不假装成功**、**不静默降级**（能力缺失也要说出来）。
      const secretRef = endpoint?.apiKeySecret;
      if (secretRef && endpoint) {
        const resolve = options.resolveSecret ?? resolveSecretRefNode;
        const resolved = await resolve(secretRef);
        if (!resolved.ok) {
          // 文案里只有结构化错误码与规则，**没有凭据值**。
          throw new Error(`凭据解析失败（${resolved.error.code}）：${resolved.error.message}`);
        }
        env[endpoint.apiKeyEnv] = resolved.value;
      }
      if (spawnOptions.executionEnvironment !== undefined) {
        // 任务 worktree 的 .mise.toml 可以钉住另一个 node；dsh 的包装脚本只认 mise global。
        // global bin 必须排在任务 PATH 前面，同时保留原 PATH 供 npx / git 等其余工具解析。
        const nodeBinDir = (options.resolveGlobalNodeBinDir ?? resolveDshGlobalNodeBinDir)();
        const inheritedPath = env.PATH ?? process.env.PATH ?? '';
        env.PATH = inheritedPath.length > 0
          ? `${nodeBinDir}${path.delimiter}${inheritedPath}`
          : nodeBinDir;
      }
      // —— spawn 前版本探针 + node 运行时自愈（@since task_1798078110915_12）——
      //   事故形态（2026-12-24 真机实证；探针 task_1798058897080_1 秒死 exit=0 存活 80ms 零事件）：
      //   node < 24 下 dsh 的入口（lib/bin.js 用 import.meta.main 当入口）**整段跳过**
      //   ⇒ `dsh --version` **exit 0 且零输出** ⇒ 真跑那一轮秒死、零事件、零 message。
      //   why 探针放在 prepare（spawn 之前）：prepare 是 adapter 唯一的 IO 口子；
      //     结论（换哪颗 node）经 env.PATH 落到真正的 spawn 上 —— **argv 一个字节都不动**。
      //   why 只对 local 运行器探：npx 形态压根不跑 PATH 上的 dsh（跑的是 npm 拉下来的包）
      //     ⇒ npx 形态零改动、零回退。
      //   三态口径见 {@link classifyVersionProbe}：ok ⇒ 现行 PATH spawn 不变；
      //     silent ⇒ 按候选序换 node 重探；broken ⇒ 按实况放行（真 spawn 给权威错误文案）。
      if (runner === 'local') {
        const probe = options.probeVersion ?? runDshVersionProbe;
        const probeEnv = buildProbeEnv(env);
        const probeInput = {
          binary: DSH_LOCAL_BINARY,
          args: DSH_LOCAL_PROBE_VERSION_ARGS,
          env: probeEnv,
          cwd: spawnOptions.cwd,
        };
        const first = await probe(probeInput);
        if (classifyVersionProbe(first) === 'silent') {
          // 静默 ⇒ 那就是「node 运行时解析失效」这一档 ⇒ 按候选序换 node 重探。
          const specs =
            options.nodeBinCandidates !== undefined
              ? options.nodeBinCandidates.map((spec) => ({ label: `注入候选 ${spec}`, spec }))
              : resolveNodeCandidateSpecs(
                  process.env,
                  options.dshNodeBin ?? process.env[DSH_NODE_BIN_ENV_VAR],
                );
          const failures: string[] = [];
          let healedBinDir: string | null = null;
          // —— 阶段一：垫 PATH 重探（shim 形态）——
          //   口径：PATH 上那颗 dsh **认**我们垫的 PATH ⇒ 垫上去就能换掉它挑的那颗 node。
          for (const candidate of specs) {
            const binDir = resolveNodeBinDir(candidate.spec);
            if (binDir === null) {
              failures.push(`${candidate.label}=<解析不出可用 node 目录：${candidate.spec}>`);
              continue;
            }
            const candidatePath = `${binDir}${path.delimiter}${probeEnv.PATH ?? ''}`;
            const result = await probe({
              ...probeInput,
              env: { ...probeEnv, PATH: candidatePath },
            });
            const verdict = classifyVersionProbe(result);
            if (verdict === 'ok') {
              // 自愈：把候选 node 的 bin 目录垫到 PATH 最前 —— 真正的 spawn 就用这颗 node。
              healedBinDir = binDir;
              env.PATH = candidatePath;
              break;
            }
            failures.push(
              `${candidate.label}(node=${path.join(binDir, 'node')}，exit=${result.exitCode ?? '无'}，` +
                `${verdict === 'silent' ? '零输出' : '探针失败'})`,
            );
          }
          // —— 阶段二：绕 shim 直启（@since task_1798133227938_40）——
          //   why 需要第二阶段：mise 的 **lazy shim 按 cwd 自解析 node**（仓根 .mise.toml 钉
          //   node=23.11.1 ⇒ 在任务 worktree cwd 下它把 23.11.1 注进执行 env ⇒ 我们垫到 PATH
          //   前面的候选（26.14.0）**被架空**）⇒ 阶段一在这种 shim 下**必然**全败。
          //   直启的口子：**不再用 PATH 找 dsh**，而是解析出 dsh 的**真实入口**（lib/bin.js），
          //   再用**候选 node 的绝对路径**直接 exec 它 ⇒ node 不经 PATH 解析 ⇒ 架空不到我们；
          //   dsh 侧的 argv 语义**一个字节都不变**（入口是「跑哪个文件」，不是给 dsh 的参数）。
          if (healedBinDir === null) {
            const resolution = (options.resolveDshEntry ?? resolveDshEntry)(probeEnv);
            if (resolution === null) {
              failures.push(
                '直启=<入口解析失败：PATH 上的 dsh 不是脚本型 shim，包布局里也找不到 @deepseek-ai/dsh>',
              );
            } else {
              for (const candidate of specs) {
                const binDir = resolveNodeBinDir(candidate.spec);
                if (binDir === null) {
                  failures.push(`${candidate.label}(直启)=<解析不出可用 node 目录：${candidate.spec}>`);
                  continue;
                }
                const nodeBinary = path.join(binDir, 'node');
                const directPath = `${binDir}${path.delimiter}${probeEnv.PATH ?? ''}`;
                const result = await probe({
                  binary: nodeBinary,
                  args: [resolution.entry, ...DSH_LOCAL_PROBE_VERSION_ARGS],
                  env: { ...probeEnv, PATH: directPath },
                  cwd: spawnOptions.cwd,
                });
                const verdict = classifyVersionProbe(result);
                if (verdict === 'ok') {
                  // 直启胜出：这轮绕开 shim，用这颗 node 直接 exec dsh 的真实入口。
                  directLaunch = {
                    nodeBinary,
                    entry: resolution.entry,
                    source: resolution.source,
                  };
                  env.PATH = directPath;
                  break;
                }
                failures.push(
                  `${candidate.label}(直启 node=${nodeBinary}，entry=${resolution.entry}，` +
                    `exit=${result.exitCode ?? '无'}，${verdict === 'silent' ? '零输出' : '探针失败'})`,
                );
              }
            }
          }
          if (healedBinDir === null && directLaunch === null) {
            // 全候选失败 ⇒ **结构化死因**（runtime 把它包成 error{code:'spawn_failed'} + 死亡来源链）
            //   ⇒ 不许静默：这一轮「压根没起来」这件事必须带着「为什么」进事件面。
            throw new Error(
              'dsh 版本探针全败：dsh --version 在当前 PATH 下 exit=0 且零输出' +
                '（node 运行时解析失效 ⇒ dsh 入口整段跳过）；候选逐条：' +
                (failures.length > 0 ? failures.join('；') : '<没有可用候选>'),
            );
          }
        }
        // 入口解析方式（留痕用）：直启形态 = 'direct'；其余 = 'shim'（走 PATH 上的 dsh）。
        launchMode = directLaunch !== null ? 'direct' : 'shim';
        // 本轮真正会用的 PATH（node 运行时留痕的取数口：describeSpawn 从这里解析出那颗 node）。
        effectivePath = env.PATH ?? process.env.PATH ?? null;
      }
      if (Object.keys(env).length === 0) return spawnOptions;
      return { ...spawnOptions, env };
    },
  };
}

/**
 * **能力声明**（@since task_1797400632662_18）—— 本文件这一版 adapter 的能力等级。
 *
 * 口径（逐条对应上面的实现，不是愿望）：
 *   - 流式：outputMode='jsonl' ⇒ 逐行 NDJSON 运行事件（session / text / thinking / tool_call / …）；
 *   - schema：dsh 的 headless 面**没有** JSON Schema 旗标 ⇒ unsupported；
 *   - resume：buildArgs 把 sessionId 透传给 `--session-id <id>`（认领已持久化 Session）；
 *   - cancel：只有本地杀进程树；
 *   - steer：没有这个钩子。
 *
 * why cliVersion 记 0.3.0-rc.2：这是本机实测的 dsh 自身版本（`--version`，2026-12-16 采集）；
 *   事件形状证据（NDJSON 样例）来自 task-219 归档的 0.2.2-rc.5 —— 两者版本不同、各司其职，
 *   引用时不要混。
 *   注意与探测记录里的 version 区分：dsh **没有本地安装**，探测器按运行器口径探 `npx --version`
 *   （那是 npx 的版本，不是 dsh 的版本）—— 两者不许混。
 */
export const DSH_ADAPTER_CAPABILITY: AdapterCapabilityDeclaration = {
  kind: 'dsh',
  binary: 'npx',
  streaming: 'line-events',
  schema: 'unsupported',
  resume: 'session-id-flag',
  resumeFlag: '--session-id',
  cancel: 'local-kill',
  steer: 'none',
  cliVersion: '0.3.0-rc.2',
  evidence: [
    compatFixture('dsh-0.3.0-rc.2-version.txt'),
    compatFixture('dsh-0.3.0-rc.2-headless-help.txt'),
    // `--add-dir` 能力证据（@since task_1797964724440_7）：dsh 0.3.0-rc.4 headless help 实采 ——
    //   第二层沙箱的附加可写根旗标（可重复）。
    'src/app/services/cli-transport/adapters/__fixtures__/task-1797964724440_7/dsh-0.3.0-rc.4-headless-help.txt',
    dshFixture('dsh-0.2.2-rc.5-openai-gateway.jsonl'),
    dshFixture('dsh-0.2.2-rc.5-openai-gateway-requests.json'),
    'src/app/__tests__/cli-transport-dsh.test.ts',
  ],
  notes: [
    '流式=逐行 NDJSON 运行事件（session/status/text/thinking/tool_call/tool_result/final/error）。',
    'schema=unsupported：dsh headless 面无 JSON Schema 旗标。',
    'resume=--session-id <id>（认领已持久化 Session；未知 id 时 dsh 写 error 事件并 exit 1）。',
    'cancel=本地 killTree；dsh 进程即执行体，无远端可收。',
    'steer=无（CliAdapter 契约里没有 steer 钩子）。',
    // （@since task_1797964724440_7）dsh 自带第二层文件沙箱：Stratix 的 bwrap 洞之外，
    //   还要把合同点名仓经 `--add-dir` 递进 dsh 自己的 sandbox-policy（additionalWritableRoots），
    //   否则附加仓写入在 dsh fence 层被拒（FS_SANDBOX_DENIED）—— 两层都要开口。
    'dsh 第二层沙箱：SpawnOptions.extraWritableDirs 逐条渲染成可重复的 `--add-dir <dir>`'
      + '（过滤在 prepare：checkExtraWritablePath + isDirectory；缺省不带 ⇒ argv 逐字不变）。',
    'dsh 无本地安装：探测器探的是运行器 npx 的版本，不是 dsh 的版本（别混）。',
  ],
  docAnchor: 'DeepSeek Harness (dsh)',
};

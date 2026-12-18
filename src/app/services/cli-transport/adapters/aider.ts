/**
 * 文件职责：**Aider** 的 generic text/edit adapter ——
 *   `aider --message "<prompt>" [files...] --exit` 的**整段纯文本**输出翻译成公共 TransportEvent。
 *
 * ============ 能力口径（AGENT-COMPAT §8 P1-3：generic text/edit，不抬升等级）============
 *   Aider **没有** JSONL 事件流、没有最终答案 JSON Schema、没有机器可读的会话恢复旗标
 *   （help 实读 0.86.2：--message / --message-file / --exit / --apply，见 fixtures）——
 *   所以本 adapter 走与 kimi text 档、custom 段同一族的**最保守**实现：
 *   - outputMode = 'text'（runtime 整段收下，解析不出事件时整段当一条 message 兜底）；
 *   - resume = none（aider 的「会话」是 --chat-history-file 文件 / --restore-chat-history，
 *     不是可透传的会话 id 旗标 ⇒ buildArgs **忽略** sessionId，绝不臆造恢复）；
 *   - schema = unsupported（help 实读无任何 schema / --json 旗标）；
 *   - cancel = local-kill（aider 进程即执行体；无 buildStopArgs —— 没有「远端执行体」可收）；
 *   - steer = none（CliAdapter 契约里没有 steer 钩子）。
 *
 * ============ headless 安全面（AGENT-COMPAT「非交互不等于只读」红线）============
 *   aider 默认行为里有三条与「受控 worker」冲突的自动动作，本 adapter 一律显式关掉（不改入参面）：
 *   - `--no-auto-commits`（默认 True ⇒ 会替 LLM 改动自动 git commit —— Stratix 的 worktree 提交
 *     权在 Stratix 收尾流程手里，不许 CLI 抢）；
 *   - `--no-dirty-commits`（默认 True ⇒ 会替脏工作区自动 commit）；
 *   - `--yes-always`（headless 无 TTY 可确认；`--message` 单发后退出本来就不进确认循环，
 *     带上它是把「未来字段面扩了之后」的确认行为也钉死成自动 yes，避免悬挂等待）。
 *   `--no-stream` / `--no-pretty` / `--no-fancy-input` 是**输出形状**旗标：关闭流式与着色，
 *   让 stdout 尽量接近「纯回答文本」；不改变能力声明（text 就是 text，不因旗标吹成结构化）。
 *   --message / --exit 组合本身就只处理一条消息后退出（disables chat mode，help 实读）；
 *   --exit 是显式收尾兜底（幂等：带不带行为一致）。
 *
 * ============ 实测事实（0.86.2，2026-12-18 采集；fixtures 存原样）============
 *   - `--message` + 无 API key：**exit 0**，错误诊断在 **stdout**：
 *       `litellm.AuthenticationError: AuthenticationError: OpenAIException - The api_key client
 *        option must be set either by passing api_key to the client or by setting the
 *        OPENAI_API_KEY environment variable`
 *       （--message 单发模式吞掉了非零退出码 ⇒ runtime 的 nonzero_exit 兜底在这条路上**不会**触发；
 *        adapter 必须自己认 —— 认漏了就是「假成功」）。
 *   - stderr 只含环境噪声（`Failed to connect to user scope bus…`），不是对话内容，不产事件。
 *   - 会话文件（.aider.chat.history.md / .aider.input.history）落在 cwd —— 不追、不解析、不当事件。
 *
 * 输入：runtime 在 text 模式下整段收下的 stdout 文本。
 * 输出：TransportEvent[]（可能是空数组 —— runtime 的 text 兜底会把整段当一条 message）。
 * 禁止事项：
 *   1. 在这里 spawn 进程 —— 纯函数（拼参数 + 解析整段文本），进程生命周期归 runtime.ts；
 *   2. 把「没认出的错误」当成功 —— 认错宁可多报 error（fail loud），也不许静默翻成 message；
 *   3. 在 adapter 里记状态 —— 解析是纯函数，状态在 runtime。
 *
 * @since task_1797536908460_23（AGENT-COMPAT §8 P1-3 · Aider generic text/edit Adapter R3）。
 */

import {
  asString,
  tryParseJson,
  type CliAdapter,
  type SpawnOptions,
  type TransportEvent,
} from '../transport';

import { type AdapterCapabilityDeclaration } from './capability';

/** aider 的二进制名（本机安装于 /home/hotjp/.local/bin/aider，PATH 可见）。 */
export const AIDER_BINARY_NAME = 'aider';

/** aider 的 headless 旗标（全部是 0.86.2 --help 实读的真实拼写；不许臆造）。 */
export const AIDER_HEADLESS_FLAGS = {
  /** 单发一条消息后退出（disables chat mode —— help 实读）。 */
  message: '--message',
  /** 显式「处理完就退」（--message 已隐含；带上是显式兜底）。 */
  exit: '--exit',
  /** 不自动 commit LLM 改动（默认 True —— git 提交权不归 CLI）。 */
  noAutoCommits: '--no-auto-commits',
  /** 不为脏工作区自动 commit（默认 True）。 */
  noDirtyCommits: '--no-dirty-commits',
  /** 所有确认一律 yes（headless 无 TTY，不许悬挂等待确认）。 */
  yesAlways: '--yes-always',
  /** 关闭流式输出（整段返回，配合 text 模式）。 */
  noStream: '--no-stream',
  /** 关闭着色 / 修饰输出。 */
  noPretty: '--no-pretty',
  /** 关闭 fancy input（无 TTY 下它自己也会禁用，显式关掉是钉死输出形状）。 */
  noFancyInput: '--no-fancy-input',
} as const;

/**
 * 认错时的**短文案**（客观、可判、不带堆栈 —— 堆栈原样留在 message 里给上层看证据）。
 * why 要一个统一前缀：聊天里用户看到的错误应该一眼知道是哪家的什么问题。
 */
const AUTH_ERROR_PREFIX = 'aider 缺少可用的模型凭据：';

/**
 * litellm 认证失败的标准形状（0.86.2 实测；子串判 —— 实测文案里有换行折行）。
 */
const AUTH_ERROR_MARKERS: readonly string[] = [
  'litellm.AuthenticationError',
  'The API provider is not able to authenticate you',
] as const;

/**
 * 判一段 aider 输出是不是「模型凭据缺失 / 认证失败」（宁窄勿宽）：
 *   - 只认 litellm.AuthenticationError 这个**异常类型名**（aider 直接把 litellm 异常打到 stdout）；
 *   - 或它的收尾判词 `The API provider is not able to authenticate you`。
 *   其它任何文本都不算 —— 认漏了顶多维持 text 兜底（不更坏），认错了会把正常回答吞成 error。
 */
export function isAiderAuthFailure(stdoutText: string): boolean {
  return AUTH_ERROR_MARKERS.some((marker) => stdoutText.includes(marker));
}

/**
 * 解析 aider 的**整段** stdout（runtime text 模式整段收下后调用一次）。
 *
 * 口径：
 *   - 认证失败形状（{@link isAiderAuthFailure}）⇒ 一条 `error{code:'cli_error'}`，
 *     message = 前缀 + 从 AuthenticationError 行起到末尾的原文（折行原样保留 —— 证据优先）；
 *   - 其它内容 ⇒ `[]` —— runtime 的 text 兜底会把整段当一条 message（与 kimi text / custom 段
 *     同一族口径）。正常回答不在这里重复上送（重复上送 = 聊天记录里同一句话出现两次）；
 *   - **受控折返（JSON 能力文本）**：aider 的 chat-history 天然支持用户级 `/ask` 指令 ——
 *     受控面允许派单方经 prompt 请求结构化应答（JSON 载荷），输出是纯文本里**恰好只有**
 *     一个 JSON 对象、且其 `text` / `content` / `output` 首个非空字符串可用 ⇒ 上送一条 message
 *     （取 `text` 字段，与 custom 段 json 解析器同族口径）；解析不出（非 JSON / 字段全空）⇒
 *     返 [] 降级 plain —— 容错降级，不报错。字段名与 custom.ts 的 JSON_TEXT_FIELDS 同名单
 *     （这是**形状巧合的同族口径**，不是共享实现 —— 两边都只认这三个最常见的命名）。
 *     why 用首字段 text 而不是整段原样：调用方要的就是解出来的应答；这**不抬高** adapter 的
 *     能力声明（plain-text 整段收下的路径原样保留，JSON 折返只是调用方与 worker 之间的约定，
 *     不是 aider 自己的输出契约）。
 *
 * why 不在这里做更多「聪明」的解析：aider 没有输出契约，任何更细的解析都是臆造 ——
 *   generic text/edit 的保守口径就是「整段就是回答」。
 */
export function parseAiderOutput(stdoutText: string): readonly TransportEvent[] {
  const text = stdoutText.trim();
  if (text.length === 0) return [];
  if (isAiderAuthFailure(text)) {
    // 从异常类型名行起到末尾都是证据（警告区不带进 message —— 那些是配置噪音，不是错误本体）。
    const markerIndex = AUTH_ERROR_MARKERS
      .map((marker) => text.indexOf(marker))
      .filter((index) => index >= 0)
      .sort((a, b) => a - b)[0];
    const detail = markerIndex >= 0 ? text.slice(markerIndex) : text;
    return [{ type: 'error', message: `${AUTH_ERROR_PREFIX}${detail}`, code: 'cli_error' }];
  }
  // —— 受控折返（JSON 能力文本）：只有一个 JSON 对象、text 字段可用时解出来上送 ——
  const doc = tryParseJson(text);
  if (doc) {
    const value = asString(doc.text);
    if (value && value.trim().length > 0) return [{ type: 'message', text: value }];
  }
  return [];
}

/** aider adapter 的可选参数。 */
export interface AiderAdapterOptions {
  /** 追加的环境变量（如代理 / API key 变量名 → 值的注入由调用方经 SpawnOptions.env 完成）。 */
  readonly env?: Readonly<Record<string, string>>;
}

/**
 * 造一个 aider 的 generic text/edit adapter。
 *
 * 安装探测口径（如实、不猜、不静默降级）：本 adapter **没有** prepare 端口探测这类花活 ——
 *   aider 在不在 PATH 上，binary='aider' 拉不起来时 runtime 报 `error{code:'spawn_failed'}`，
 *   与 custom 段 / dsh 的「拉不起来就是 spawn_failed」同一族口径；agent-detector（T3 探测行
 *   `{ kind: 'aider', binary: 'aider', versionArgs: ['--version'] }`）负责把「装没装」如实报在
 *   健康面上。能力缺失必须说出来，不许静默降级。
 */
export function createAiderAdapter(options: AiderAdapterOptions = {}): CliAdapter {
  const kind = 'aider' as CliAdapter['kind'];
  return {
    kind,
    binary: AIDER_BINARY_NAME,
    outputMode: 'text',
    buildArgs(prompt: string, spawnOptions: SpawnOptions = {}): readonly string[] {
      // 该 adapter **不映射 model**（不在 MODEL_FLAG_KINDS 白名单）——
      //   aider 的模型由它自己的配置面决定（AIDER_MODEL / .aider.conf.yml 的 model:），
      //   本仓不替它猜「模型旗标叫什么」。绑了模型也不静默吞掉：派单侧（task-service）会记
      //   一条「模型绑定未生效」埋点把这件事说出来。
      // buildArgs 消费 env 不经 argv（aider 的凭据面是环境变量：OPENAI_API_KEY 等 litellm 标准变量），
      //   这里读一下只为把 options 收进闭包语义说清 —— 真正的 env 注入走 runtime 的 SpawnOptions.env。
      void options;
      void spawnOptions; // sessionId / model / responseSchema 一律不消费（generic text 口径，见文件头）
      const args: string[] = [];
      args.push(AIDER_HEADLESS_FLAGS.message, prompt);
      args.push(
        AIDER_HEADLESS_FLAGS.exit,
        AIDER_HEADLESS_FLAGS.noAutoCommits,
        AIDER_HEADLESS_FLAGS.noDirtyCommits,
        AIDER_HEADLESS_FLAGS.yesAlways,
        AIDER_HEADLESS_FLAGS.noStream,
        AIDER_HEADLESS_FLAGS.noPretty,
        AIDER_HEADLESS_FLAGS.noFancyInput
      );
      return args;
    },
    parseLine: parseAiderOutput,
  };
}

/**
 * **能力声明**（表 ↔ 码一致的契约见 adapter-capability-contract.test.ts；
 *   注意：aider **不是**内置七家 —— 不进那张静态表，本声明只供本文件的守卫测试与报告引用）。
 *
 * 口径（逐条对应上面的实现，不是愿望）：
 *   - 流式：outputMode='text' ⇒ plain-text（整段收下，无事件粒度）；
 *   - schema：0.86.2 help 实读无任何 schema / JSON 输出旗标 ⇒ unsupported；
 *   - resume：会话恢复只有 --chat-history-file / --restore-chat-history（文件级），
 *     没有「透传会话 id」的旗标 ⇒ none（buildArgs 忽略 sessionId —— 代码事实）;
 *   - cancel：只有本地杀进程树（aider 进程即执行体）⇒ local-kill；
 *   - steer：没有这个钩子 ⇒ none。
 */
export const AIDER_ADAPTER_CAPABILITY: AdapterCapabilityDeclaration = {
  kind: 'aider' as never, // aider 在 DETECTABLE_AGENT_KINDS（T3），不在 BuiltinAgentKind 七家词表内
  binary: AIDER_BINARY_NAME,
  streaming: 'plain-text',
  schema: 'unsupported',
  resume: 'none',
  resumeFlag: null,
  cancel: 'local-kill',
  steer: 'none',
  cliVersion: '0.86.2',
  // 证据一律写**完整仓内相对路径**，不经 compatFixture()：
  //   compatFixture() 绑定 capability.ts 的 COMPAT_FIXTURE_DIR
  //   （.../__fixtures__/task-1797400632662_18/，那是 task_1797400632662_18 的采集目录）；
  //   aider 样例是 task_1797536908460_23 采集的，落在 __fixtures__/task-1797536908460_23/。
  //   此前 compatFixture('task-1797536908460_23/...') 拼接出双重目录死链
  //   （compat-matrix-check 4 条 WARN，docs/agent-compat-matrix.md §6 曾如实记录），
  //   现改为真实存在的路径字面量，脚本存在性校验逐条通过（task_1797558052570_45 修正）。
  evidence: [
    'src/app/services/cli-transport/adapters/__fixtures__/task-1797536908460_23/aider-0.86.2-version.txt',
    'src/app/services/cli-transport/adapters/__fixtures__/task-1797536908460_23/aider-0.86.2-help.txt',
    'src/app/services/cli-transport/adapters/__fixtures__/task-1797536908460_23/aider-0.86.2-message-nokey-stdout.txt',
    'src/app/services/cli-transport/adapters/__fixtures__/task-1797536908460_23/aider-0.86.2-message-nokey-exitcode.txt',
  ],
  notes: [
    'generic text/edit 口径（AGENT-COMPAT §8 P1-3：不抬升等级）：整段纯文本收下（plain-text）。',
    'schema=unsupported：0.86.2 help 实读无任何 schema / JSON 输出旗标。',
    'resume=none：aider 的「会话」是 chat-history 文件，没有可透传的会话 id 旗标；buildArgs 忽略 sessionId。',
    'cancel=本地 killTree；aider 进程即执行体，无远端执行体可收。',
    'steer=无（CliAdapter 契约里没有 steer 钩子）。',
    'headless 安全面：显式 --no-auto-commits / --no-dirty-commits（git 提交权不归 CLI）+ --yes-always（无 TTY 不悬挂）。',
    '已知坑（实测）：--message 单发模式吞非零退出码 —— 缺 key 时 exit 0 且诊断在 stdout，adapter 自己认（认漏 = 假成功）。',
  ],
  docAnchor: 'Aider',
};

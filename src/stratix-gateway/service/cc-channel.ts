/**
 * 文件职责：**claude-code（CC）通道的「模型映射表」与「通道级失败归类」** —— 两个纯函数模块，零 IO。
 * 输入：角色绑定的模型标识（SpawnOptions.model）+ 子进程环境；失败原因文本（任务失败原因 / 传输层错误消息）。
 * 输出：① 轻量/后台调用该打哪个模型的环境变量补丁；② 失败归类（通道级 transient / 任务级）。
 *
 * ============ 为什么这两个东西住在网关 ============
 * worker 任务在 **service 进程**里跑（前后端分离 A2 / task_078）⇒ 拉起 CLI 的那一层在网关。
 * 渲染侧（Electron main）那条路是另一套接线，不在本单范围内。
 *
 * ============ 真机证据（本机 CC 2.1.346，2026-12-12，见报告 reports/weak-model/cc-unrecognized-model-20261212.md）============
 *   P1 `--model MiniMax-M3.1-Flash` ⇒ exit 0，stderr 一行
 *      `[claude-code:unrecognized_model] {"model":"MiniMax-M3.1-Flash","query_source":"sdk"}`，
 *      回执 `modelUsage.canonicalModel = minimax-m3.1-flash`（provider=firstParty）⇒ **调用成功**；
 *      ⇒ 这行提示是**警告级**的（模型 id 不在 CC 自己的词表里），不是失败原因。
 *   P2 `--model sonnet`（别名）⇒ 提示**照旧**（报的是解析后的 id）⇒ 别名不消除提示。
 *   P3 `ANTHROPIC_DEFAULT_HAIKU_MODEL=bogus-model-xyz` ⇒ 提示仍报 MiniMax-M3.1-Flash
 *      ⇒ 提示跟的是**主模型**，不是轻量模型。
 *   P4 `--model bogus-main-model-xyz` ⇒ exit **1**，提示报 bogus id，result.is_error=true
 *      ⇒ 提示里的 id 就是 CC 真正发出去的那个；端点不认 ⇒ 非 0 退出。
 *   P5 `ANTHROPIC_MODEL=probe-global-model`（进程环境）⇒ CC 仍用 settings.json 里的 MiniMax-M3.1-Flash
 *      ⇒ **settings.json 的 env 优先于进程环境**（`~/.claude/settings.json` 里的 env 块）。
 *
 * ============ 由此得出的两条口径 ============
 *   ① **轻量/后台调用的模型标识**：CC 用 `ANTHROPIC_DEFAULT_HAIKU_MODEL` / `ANTHROPIC_SMALL_FAST_MODEL` /
 *      `CLAUDE_CODE_SUBAGENT_MODEL` 决定「标题生成 / 上下文压缩 / 子代理」这些**后台调用**打哪个模型。
 *      部署若不配它们，CC 会拿自己的内置 id（claude-haiku-*）去打 —— 第三方端点不认这个 id
 *      ⇒ 后台调用（尤其**压缩**）失败 ⇒ 长任务在压缩点即死（短任务侥幸）。
 *      修法见 {@link resolveCcLightweightModelEnv}（**随主模型**）。
 *   ② **归类**：失败原因里只剩这条框架提示（`nonzero_exit` 的消息就是 stderr 尾巴，见
 *      src/app/services/cli-transport/runtime.ts 的 nonzero_exit 分支）⇒ **归因不足**：
 *      这不是「任务做砸了」，是**通道级**的一次抖动 ⇒ 归通道级 transient（可重试、保会话续接）。
 *
 * 禁止事项：
 *   1. 在这里 spawn 进程 / 读文件 —— 本模块是纯函数；
 *   2. 把「模型 id 换成 CC 别名」当成修法 —— P2/P5 已经证明别名在第三方端点下不解决问题（见下）；
 *   3. 判「失败」只凭子串 —— 归类要**排除其它证据**（见 {@link classifyCcChannelFailure}）。
 *
 * @since task_1797084849002_14（CC 适配器 unrecognized_model：轻模型映射修复 + 归类通道级 transient）。
 */

/** claude-code 通道的 agent 种类（与 core 的词表同名）。 */
export const CC_AGENT_KIND = 'claude-code';

/**
 * **轻量/后台调用**用的模型环境变量（CC 2.1.346 实测存在，见二进制字符串表）。
 *
 * why 这三个：它们决定 CC 内部那些**非主循环**的调用（标题生成 / 上下文压缩 / 子代理）打哪个模型；
 *   主循环的模型是 `--model` 旗标（Stratix 已经按角色绑定传），与这三个无关。
 *   - `ANTHROPIC_DEFAULT_HAIKU_MODEL`：CC 的 haiku 档（压缩 / 摘要这类轻活）；
 *   - `ANTHROPIC_SMALL_FAST_MODEL`：CC 的「小快模型」口；
 *   - `CLAUDE_CODE_SUBAGENT_MODEL`：子代理（Task 工具拉起来的那些 worker）用的模型。
 */
export const CC_LIGHTWEIGHT_MODEL_ENV_KEYS = [
  'ANTHROPIC_DEFAULT_HAIKU_MODEL',
  'ANTHROPIC_SMALL_FAST_MODEL',
  'CLAUDE_CODE_SUBAGENT_MODEL',
] as const;

/** 轻量模型环境变量的键名类型。 */
export type CcLightweightModelEnvKey = (typeof CC_LIGHTWEIGHT_MODEL_ENV_KEYS)[number];

/**
 * CC **自认**的模型别名（词表来自 CC 自己的 `ANTHROPIC_DEFAULT_{SONNET,OPUS,HAIKU,FABLE}_MODEL` 四档）。
 *
 * why 列出它：报告里要能说清「为什么不用别名方案」—— 别名在这条路上**不解决问题**（P2：
 *   `--model sonnet` 的提示照旧，因为提示跟的是解析后的 id）；而把别名当真模型发给第三方端点，
 *   端点会直接拒（400）。所以别名只在「端点就是 Anthropic 本家」时成立。
 */
export const CC_RECOGNIZED_MODEL_ALIASES = ['sonnet', 'opus', 'haiku', 'fable'] as const;

/**
 * 轻量/后台模型的环境变量补丁。
 *
 * `env` = 要注入子进程的环境（**只含本次要加的键**）；
 * `applied` = 实际写进去的键；`skipped` = 没写的键 + 原因。
 */
export interface CcLightweightModelEnvResolution {
  /** 要注入的环境变量（空对象 = 不注入）。 */
  readonly env: Readonly<Record<string, string>>;
  /** 实际生效的键。 */
  readonly applied: readonly CcLightweightModelEnvKey[];
  /** 没生效的键与原因（为什么不写）。 */
  readonly skipped: readonly { readonly key: CcLightweightModelEnvKey; readonly reason: CcLightweightModelSkipReason }[];
}

/** 某个轻量模型环境变量没被写入的原因。 */
export type CcLightweightModelSkipReason =
  /** 调用方/用户**已经显式设过**这个键 ⇒ 不覆盖（显式优先）。 */
  | 'already_set'
  /** 不知道主模型是谁 ⇒ 不编（宁可不动，也不猜一个 id 打过去）。 */
  | 'no_main_model';

/** {@link resolveCcLightweightModelEnv} 的输入。 */
export interface CcLightweightModelEnvSources {
  /**
   * **主模型标识**（角色绑定的模型，`SpawnOptions.model`；null/缺省 = 没绑定）。
   * 轻量/后台调用**随主模型** ⇒ 这里给什么，它们就打什么。
   */
  readonly mainModel?: string | null;
  /**
   * 本次 spawn 已有的环境（子进程实际会拿到的那些）。
   * 已在里面的键**不覆盖** —— 显式优先。
   */
  readonly env?: Readonly<Record<string, string | undefined>>;
}

/**
 * 轻量/后台调用的模型映射：**随主模型**（SPEC 的两个选项里取这个）。
 *
 * why 随主模型而不是「映射到 CC 认可的别名」：
 *   - **别名方案在第三方端点下是负收益**：别名（sonnet/haiku/…）在 CC 里会解析成 Anthropic 内置模型 id，
 *     那个 id 第三方端点不认 ⇒ 后台调用直接 400；而且 P2 已证明别名**并不消除**那条提示
 *     （提示跟的是解析后的 id，不是你写的别名）。
 *   - **随主模型打的是端点已经验证过的那个 id**（P1：主模型 MiniMax-M3.1-Flash 回执 canonicalModel
 *     = minimax-m3.1-flash、provider=firstParty ⇒ 端点认它）⇒ 后台调用（压缩 / 标题 / 子代理）
 *     与主循环打同一个可用 id ⇒ 堵掉「长任务在压缩点死」这一类。
 *   - 知道主模型没绑（null）时**不写**：不猜。
 *
 * ⚠️ 已知边界（P5）：`~/.claude/settings.json` 的 `env` 块**优先于进程环境** ⇒ 部署若在 settings 里
 *   钉死了这三个键，本函数写的值会被 CC 忽略（此时只有 `ANTHROPIC_SMALL_FAST_MODEL` 这类
 *   settings 没覆盖的键会生效）。要彻底生效得由部署侧改 settings —— 不在本单范围，报告里已写明。
 *
 * @param sources 主模型与既有环境（都可注入 ⇒ 单测不必碰真实 process.env）。
 */
export function resolveCcLightweightModelEnv(
  sources: CcLightweightModelEnvSources = {},
): CcLightweightModelEnvResolution {
  const raw = sources.mainModel;
  const mainModel = typeof raw === 'string' ? raw.trim() : '';
  const existing = sources.env ?? {};

  const applied: CcLightweightModelEnvKey[] = [];
  const skipped: { key: CcLightweightModelEnvKey; reason: CcLightweightModelSkipReason }[] = [];
  const env: Record<string, string> = {};

  for (const key of CC_LIGHTWEIGHT_MODEL_ENV_KEYS) {
    const current = existing[key];
    if (typeof current === 'string' && current.trim().length > 0) {
      skipped.push({ key, reason: 'already_set' });
      continue;
    }
    if (mainModel.length === 0) {
      skipped.push({ key, reason: 'no_main_model' });
      continue;
    }
    env[key] = mainModel;
    applied.push(key);
  }

  return { env, applied, skipped };
}

/**
 * CC 的「模型不被认识」提示码（提示文本里的码段）。
 *
 * 形状（真机实测，CC 2.1.346）：`[claude-code:unrecognized_model] {"model":"<id>","query_source":"sdk"}`。
 */
export const CC_UNRECOGNIZED_MODEL_CODE = 'unrecognized_model';

/** 提示行的匹配（整行吃掉；`query_source` / `model` 两段都在这一行里）。 */
const CC_UNRECOGNIZED_MODEL_NOTICE = /\[claude-code:unrecognized_model\][^\n]*/g;

/** 失败原因前缀（`CLI 异常退出：` / `CLI 报错：` 那一档 —— 见 app/services/task-service.ts 的 ERROR_LABELS）。 */
const FAILURE_LABEL_PREFIX = /^[^：\n]{2,24}：/;

/** 失败归类的结果。 */
export type CcChannelFailureClassification =
  /**
   * **通道级瞬态**：失败原因里只剩 CC 的框架提示 ⇒ 归因不足 ⇒ 不是任务做砸了，
   * 是通道抖了一下 ⇒ 可重试（保会话续接）、不把编组任务打成 cancelled。
   */
  | { readonly kind: 'channel_transient'; readonly code: typeof CC_UNRECOGNIZED_MODEL_CODE }
  /** 任务级失败：既有口径（失败原因里有别的证据，或压根不是这条提示）。 */
  | { readonly kind: 'task_level' };

/**
 * 失败归类：**只剩框架提示 ⇒ 通道级 transient；带其它证据 ⇒ 任务级**。
 *
 * why 要「排除其它证据」而不是见提示就判：
 *   这条提示在**每一次** CC 运行都会出现（真机 P1）⇒ 它在 stderr 里是常态噪声。
 *   若「含提示就判通道级」，那真正的失败（端点 400 / 配额耗尽 …）会被降级成瞬态 ⇒ 掩盖真问题。
 *   所以口径是：**把提示行去掉之后，剩下的东西为空** ⇒ 归因不足 ⇒ 通道级；否则按既有口径失败。
 *
 * @param message 失败原因文本（任务失败原因 `output`，或传输层 error 事件的消息 —— 两者形态一致）。
 */
export function classifyCcChannelFailure(message: string | null | undefined): CcChannelFailureClassification {
  if (typeof message !== 'string' || message.length === 0) return { kind: 'task_level' };
  // 提示行必须**真的出现过**（否则空文本也会被判成通道级）。
  if (!message.includes(CC_UNRECOGNIZED_MODEL_CODE)) return { kind: 'task_level' };
  // 去掉提示行 ⇒ 若什么都不剩，归因不足 ⇒ 通道级；剩别的证据 ⇒ 任务级（既有口径）。
  const rest = message.replace(new RegExp(CC_UNRECOGNIZED_MODEL_NOTICE.source, 'g'), '').replace(FAILURE_LABEL_PREFIX, '').trim();
  if (rest.length > 0) return { kind: 'task_level' };
  return { kind: 'channel_transient', code: CC_UNRECOGNIZED_MODEL_CODE };
}

/**
 * 文件职责：**OpenClaw** 的 adapter —— `openclaw agent --message "<prompt>" --json` 的输出翻译。
 *   契约依据：docs/AGENT-MATRIX.md T1 行（headless 走「sessions API（本机 gateway）」，
 *   本实现落在 CLI 侧：openclaw 的 CLI 会打到同一个 gateway，会话体系原生）。
 * 输入：openclaw 的 stdout（**一个 pretty-print 的 JSON 文档**，runtime 整段收下）。
 * 输出：TransportEvent[]。
 * 禁止事项：
 *   1. 在这里 spawn 进程 —— 纯函数，进程生命周期归 runtime.ts；
 *   2. 把输出当 JSONL 逐行解 —— openclaw 的 `--json` 是 **pretty-print**（缩进换行），
 *      逐行解会每行都解析失败（这是 openclaw 独有的坑，故它是 json 模式而不是 jsonl）。
 *
 * 输出信封（两代形状都认）：
 *   ① gateway 实测形状（2026-10-25，openclaw 2026.4.2 真机两轮验证）：
 *      {"runId":"...","status":"ok","summary":"completed",
 *       "result":{"payloads":[{"text":"..."}],"meta":{"durationMs":...,
 *       "agentMeta":{"sessionId":"...","provider":"...","model":"..."},"aborted":false}}}
 *      —— 文本在 result.payloads[].text，会话 id 在 result.meta.agentMeta.sessionId；
 *      实跑 usage / costUsd / model 也在 result.meta.agentMeta，复用 exec 的校验规则搬到事件上。
 *      （task_035 时只认顶层扁平信封，两处都解析不到 —— 实证 bug，task_055 修。）
 *   ② 扁平简形（历史兼容）：{"payloads":[{"text":"..."}],"meta":{...},"delivery":{...}}
 *      与 {"result":"...","sessionId":"..."}。
 *
 * 会话策略（task_055 真机实测）：`--session-id <id>` 支持调用方自选 id ——
 *   首发生成 uuid 传入即建立同名 session，续发同 id 命中同一会话且上下文保留
 *   （实测两轮同 id + 暗号记忆命中）；并且自选 id 避免「无路由参数时落到 gateway
 *   主会话」的副作用。故 prepare 在「无 sessionId 且无 agentId」时生成 uuid。
 *
 * @since v3.8（task_023）；v3.31（task_055）result 信封解析 + uuid 会话种子。
 * @since mission_openclaw_model_passthrough 角色级模型绑定：本通道**支持指定模型**（在 MODEL_FLAG_KINDS
 *   白名单里）—— buildArgs 把 spawnOptions.model 原样映射成 `--model <model>`，
 *   模型 id 形如 `newapi/qwen4-35b-a3b`（provider/model）。
 *
 * ============ 上游限流（@since task_1796765158931_4，2026-12-09 真机取证）============
 *   - 以前上游 429 的终局错误信封只落 `error{code:'cli_error'}` ⇒ 任务落「CLI 报错」、**不进熔断**
 *     ⇒ 额度没了还「换个任务再撞一轮」；
 *   - 现在 `doc.error` / `result.error` 两处都经 `openclawErrorEvent` 归一（口径照 adapters/dsh.ts 的
 *     `dshErrorEvent`）：限流语境 ⇒ `error{code:'rate_limited', rateLimitKind, evidence}`；
 *     分类**只用** rate-limit-breaker.ts 的 `classifyRateLimitKind`（唯一分类器，不另写正则）——
 *     配额耗尽（2056 / 配额文案）走长窗口熔断，裸 429 只是 transient；
 *   - 真机原文（任务归档 session.log）：
 *       All models failed (4): newapi/glm-5.4: 429: {"error":{"message":"…","type":"1310"},"type":"error"} (rate_limit) | kimi/k3.1-pro: 429: {…
 *       API Error: Request rejected (429) · 已达到 Token Plan 用量上限：请升级 Token Plan 套餐或购买积分补充用量。 (2056)
 *   - 证据采集与 dsh 有一处不同：dsh 只认「第一个 `{` 到最后一个 `}` 能整体解析」的那一段，而 openclaw 的
 *     `All models failed (N): … | …` 一行里嵌着**多个** JSON 对象、整段解析不了 ⇒ 这里直接用正则把文案里
 *     所有 `"type":"<字符串>"` 的值刨出来当类型码（见 extractOpenclawTypeCodes）。
 *
 * ============ 瞬时过载（503）语境（@since task_1797546021157_1，2026-12-18 事故）============
 *   - 事故：上游瞬时过载回 `The AI service is temporarily overloaded | 503` / `system_cpu_overloaded`
 *     —— 两句都**不是**限流（没有 429、没有 rate limit 字样）⇒ 此前一律落 `error{code:'cli_error'}`
 *     ⇒ 任务**立即 failed**、编组被连坐 cancelled，且**没有任何退避**；
 *   - 现在：限流语境判定（`isOpenclawRateLimitMessage`）把「过载语义」并进来，
 *     判据**只有一份**（rate-limit-breaker.ts 的 `isTransientOverloadMessage`）——
 *     dsh 与 openclaw 两个通道共用它 ⇒ 「同口径、同宽严」由构造保证；
 *   - 归一产物仍是 `error{code:'rate_limited', rateLimitKind, evidence}`，
 *     分类**仍只**交给 `classifyRateLimitKind`（过载文案没有配额语义 ⇒ 落 `transient`）；
 *   - 裸 `503`（无过载语义）**不算**限流语境 —— 宁窄勿宽：认错会让熔断器凭空封通道。
 *
 * ============ 本地进程只是网关的客户端（@since task_1796765158931_4）============
 *   - `openclaw agent --session-id <uuid> --message … --json` 跑的**本地进程只是网关的客户端**：
 *     真正干活的是网关侧的 agent run（工具调用、往 worktree 写文件、提交都在那边）；
 *   - 所以取消 / 超时后 killTree 只杀得掉这个客户端，**必须显式中止网关侧 run**：
 *       `openclaw gateway call chat.abort --params '{"sessionKey":"agent:<agentId>:explicit:<uuid>"}' --json --timeout 6000`
 *     真机实测（2026-12-09）：判死后 worker 起的进程在判死后 +3 / +10 / +20 秒都还在，执行上面这条
 *     3 秒内消失，会话 status=killed；
 *   - 会话键的事实：`--session-id <uuid>`（不带 `--agent`）落在 `agent:main:explicit:<uuid>`；
 *     `--agent <id>` 模式落的是那个 agent 的**主会话**、不是本任务独占的 ⇒ **不能去中止它**
 *     （runtime 在没有独占会话 id 时不执行任何命令，只在结果里如实标注）；
 *   - 两个钩子都是纯函数（拼 argv / 翻回执），进程只在 runtime.ts 里起。
 *
 * ============ 嵌入式 exec 形态（@since B06a · SAC，缺省关）============
 *   开关 `STRATIX_OPENCLAW_EXEC=1`（解析在 stratix-gateway/service/task-execution.ts）⇒ 本 adapter 改走
 *   `openclaw agent exec --cwd <任务 worktree> --model <角色模型> --config <环境配置> --config-override '<json>' --json -- <prompt>`：
 *   - 启动前给每轮一个独立 `OPENCLAW_STATE_DIR`，并把它与原配置路径写进环境；CLI 仍从原配置 / SecretRef
 *     解析凭据，不读值、不复制，也不关闭网关锁或所有权校验；
 *   - agent 循环跑在**这个 CLI 进程里**（不是网关侧的 run）⇒ 它和它起的 shell 都是引擎（service 进程）
 *     的后代、都落在 Stratix 给这次 spawn 建的 bwrap PID namespace 里 —— killTree 之后不需要再去中止谁；
 *   - **一轮一会话**：exec 没有 `--session-id`，临时状态目录跑完即删 ⇒ 不种 uuid、不上送 session 事件
 *     （上层拿不到会话 id 就不会试着续接 —— 续接必然落空）、**不挂中止钩子**（复用「不挂 stop 钩子」那条分支）；
 *   - 工具面按次收窄：`--config-override` 的内容是导出的常量函数 {@link openclawExecConfigOverride}；
 *   - prompt 是 exec 的**位置参数**（上游没有 `--message` 旗标，`--message-file -` 又要 stdin，
 *     而 node-process.ts 的 stdin 是 ignore）⇒ 仍走 argv；`--` 把 prompt 与旗标隔开，
 *     以 `-` 开头的合同不会被当成未知旗标。大合同的 argv 长度风险见 reports/sac/B06a-openclaw-exec.md；
 *   - 信封是扁平形状：文本在顶层 `final`，用量在顶层 `usage` / `costUsd`（进 TransportEvent 的可选字段），
 *     失败在 `error: {message, kind}`；退出码 2 = 超时（{@link openclawExecExitEvent}）。
 *   真机门禁由 scripts/sac-openclaw-exec-gate.sh 交父会话跑；本实现不自称真机已通过。
 */

import { randomUUID } from 'crypto';
import { mkdir } from 'fs/promises';
import * as os from 'os';
import * as path from 'path';

import {
  classifyRateLimitKind,
  extractParenthesizedCodes,
  isTransientOverloadMessage,
  type RateLimitEvidence,
} from '../rate-limit-breaker';
import {
  asArray,
  asRecord,
  asString,
  buildRateLimitEvidence,
  CALL_TIMEOUT_CODE,
  tryParseJson,
  type CliAdapter,
  type RemoteStopEvidence,
  type SpawnOptions,
  type TransportEvent,
  type TransportUsageFields,
} from '../transport';

import {
  compatFixture,
  type AdapterCapabilityDeclaration,
} from './capability';

// ============================================================================
// 上游限流归一（@since task_1796765158931_4）—— 纯函数，分类只交给 rate-limit-breaker.ts
// ============================================================================

/** 文案里最多刨出几个类型码（有界：文案是上游给的，不许它决定这里的开销）。 */
const TYPE_CODE_MAX = 20;

/** 没有信息量的类型码（外层信封的 `"type":"error"` 人人都有，区分不了限流类别）。 */
const UNINFORMATIVE_TYPE_CODES: readonly string[] = ['error'];

/**
 * openclaw 错误文案是不是「上游限流」语境（宁窄勿宽）：
 *   - 以 HTTP 状态 429 **起头**（`429: {…}` / `429 Too Many Requests`）；
 *   - 含 `rate_limit` / `rate limit` / `too many requests` 字样（不分大小写）；
 *   - 含 `All models failed` **且带** `429`（终局汇总行：多个模型逐个 429）；
 *   - 带**括号码** `(429)`（终局错误 `API Error: Request rejected (429) · …` 的载体 —— 与分类器读厂商码用的是
 *     同一个采集器 `extractParenthesizedCodes`，2026-12-09 真机原文 2 就是这个形状）。
 * 其它一切（缺凭据 / 模型不存在 / 普通句子 / 光有裸数字 `4290`）⇒ **不是**限流语境。
 *
 * why 这么窄：它只决定「要不要交给限流分类器」—— 认错了会把普通失败记成限流、让熔断器凭空封通道；
 * 认漏了只是维持今天的 cli_error（不会更坏）。
 */
export function isOpenclawRateLimitMessage(message: string): boolean {
  return (
    /^\s*429\b/.test(message) ||
    /rate[_\s]limit|too\s+many\s+requests/i.test(message) ||
    (/all\s+models\s+failed/i.test(message) && /\b429\b/.test(message)) ||
    extractParenthesizedCodes(message).includes(429) ||
    isTransientOverloadMessage(message)
  );
}

/**
 * 从文案里刨出所有 `"type":"<字符串>"` 的值当结构化类型码（去重；丢掉 `error` 这种没有信息量的）。
 *
 * why 不用 dsh 的 extractEmbeddedTypeCodes：openclaw 的 `All models failed (N): … | …` 一行里嵌着**多个**
 *   JSON 对象，整段解析不了 ⇒ 那套只能得到空数组。这里按字面刨（允许 `:` 两侧有空白），
 *   解析不出 ⇒ 空数组（**不编造**）。
 */
export function extractOpenclawTypeCodes(message: string): readonly string[] {
  const codes: string[] = [];
  for (const match of message.matchAll(/"type"\s*:\s*"([^"]+)"/g)) {
    const value = match[1];
    if (UNINFORMATIVE_TYPE_CODES.includes(value) || codes.includes(value)) continue;
    codes.push(value);
    if (codes.length >= TYPE_CODE_MAX) break;
  }
  return codes;
}

/**
 * 把一条 openclaw 错误文案翻成事件（口径照 dsh 的 `dshErrorEvent`）：
 *   - 限流语境（{@link isOpenclawRateLimitMessage}）⇒ `error{code:'rate_limited', rateLimitKind, evidence}`；
 *   - 否则 ⇒ `error{code:'cli_error'}`（与归一化之前逐字相同）。
 *
 * 证据：`numericCodes` = 括号内的数字码（`(2056)` / `(429)`）；`typeCodes` = 文案里所有 `"type":"…"}` 的值；
 * `texts` = [整条文案]。分类**只**交给 `classifyRateLimitKind`（唯一分类器）。
 *
 * @param message 错误信封里的文案（`error.data.message` / `error.message`；兜底文案由调用方先折好再传进来）。
 */
export function openclawErrorEvent(message: string): TransportEvent {
  if (!isOpenclawRateLimitMessage(message)) {
    return { type: 'error', message, code: 'cli_error' };
  }

  const evidence: RateLimitEvidence = {
    numericCodes: extractParenthesizedCodes(message),
    typeCodes: extractOpenclawTypeCodes(message),
    texts: [message],
  };
  // 上游原始证据（@since task_268 的口径）：厂商码 / 配额文案就在原文里 —— 归一化文案分不出
  // 「配额耗尽」与「普通限流」，原文能分。
  const evidenceText = buildRateLimitEvidence(message);

  return {
    type: 'error',
    message,
    code: 'rate_limited',
    rateLimitKind: classifyRateLimitKind(evidence),
    ...(evidenceText !== '' ? { evidence: evidenceText } : {}),
  };
}

/** 解析 openclaw 的 JSON 输出（两代信封形状，见文件头）。 */
export function parseOpenclawOutput(text: string): readonly TransportEvent[] {
  const doc = tryParseJson(text);
  if (!doc) return [];

  const events: TransportEvent[] = [];

  // —— gateway 实测形状：文本与会话 id 都包在 result 里（task_055）——
  const result = asRecord(doc.result);
  const resultMeta = asRecord(result?.meta);
  const agentMeta = asRecord(resultMeta?.agentMeta);

  // gateway 的实跑事实与 exec 扁平信封同键，复用同一份校验与字段规则。
  const usageFields = parseOpenclawExecUsage(agentMeta ?? {});

  // —— 会话 id：信封各处都可能出现，都认一遍（哪处有就用哪处；新旧两代全覆盖）——
  const meta = asRecord(doc.meta);
  const delivery = asRecord(doc.delivery);
  const sessionId =
    asString(agentMeta?.sessionId) ??
    asString(agentMeta?.session_id) ??
    asString(doc.sessionId) ??
    asString(doc.session_id) ??
    asString(result?.sessionId) ??
    asString(meta?.sessionId) ??
    asString(meta?.session_id) ??
    asString(meta?.sessionKey) ??
    asString(delivery?.sessionId) ??
    asString(delivery?.sessionKey);
  if (sessionId) events.push({ type: 'session', sessionId });

  // —— 回答文本 ——
  let text2: string | null = null;
  for (const raw of asArray(result?.payloads)) {
    const payload = asRecord(raw);
    if (!payload) continue;
    const value = asString(payload.text) ?? asString(payload.body) ?? asString(payload.message);
    if (value) {
      text2 = text2 ? `${text2}\n${value}` : value;
    }
  }
  if (!text2) {
    for (const raw of asArray(doc.payloads)) {
      const payload = asRecord(raw);
      if (!payload) continue;
      const value = asString(payload.text) ?? asString(payload.body) ?? asString(payload.message);
      if (value) {
        text2 = text2 ? `${text2}\n${value}` : value;
      }
    }
  }
  if (!text2) {
    text2 = asString(doc.result) ?? asString(doc.text) ?? asString(doc.reply) ?? asString(doc.output);
  }
  if (!text2) {
    for (const raw of asArray(doc.messages)) {
      const item = asRecord(raw);
      if (!item) continue;
      const value = asString(item.text) ?? asString(item.content);
      if (value) text2 = text2 ? `${text2}\n${value}` : value;
    }
  }
  if (text2) events.push({ type: 'message', text: text2, ...usageFields });

  // —— 失败：aborted / 错误信封（两代形状的 aborted 都认）——
  if (meta?.aborted === true || resultMeta?.aborted === true) {
    events.push({ type: 'error', message: 'openclaw 运行被中止', code: 'cli_error', ...usageFields });
    return events;
  }
  const error = asRecord(doc.error) ?? asRecord(result?.error);
  if (error) {
    const data = asRecord(error.data);
    const message = asString(data?.message) ?? asString(error.message) ?? 'openclaw 报错';
    // 上游 429 也走这条路（openclawErrorEvent：限流语境 ⇒ rate_limited，否则照旧 cli_error）。
    events.push({ ...openclawErrorEvent(message), ...usageFields });
  }

  return events;
}

// ============================================================================
// 嵌入式 exec 形态（@since B06a）—— 一轮一会话；全是纯函数，进程只在 runtime.ts 里起
// ============================================================================

/**
 * exec 形态每次都禁掉的工具（`tools.deny`）。`group:` 前缀是上游的工具组；分组注释只是便于阅读。
 * 两段来源，次序固定（单测逐项对照，别顺手重排）：
 *
 *   - 前 19 项：合同顺序 —— S00 证据 §6 实施清单第 2 条的 18 项，加第 3 条建议禁掉的 `process`；
 *   - 其后 23 项：wave-a 评审收修 B06a-1。合同的 19 项禁完后，`coding` 档（上游 v2026.12.1 共 58 件）仍留给
 *     worker 41 件，其中读密钥 / 对外发布 / 出网检索 / 读别的会话 / 读跨会话记忆 / 改 agent 级状态都还开着
 *     （exec 的身份是环境 owner、凭据是 owner 的）。名字逐项对照上游工具表取的
 *     （`dist/tool-catalog-*.mjs` 的 `resolveCoreToolProfilePolicy("coding")` 与组表），每一项都在 `coding` 档里，
 *     没有写错的死条目。禁完之后 worker 还拿得到 14 件：文件 5（ls / read / write / edit / apply_patch）+ exec
 *     + 模态生成 4（view_image / image_generate / music_generate / video_generate）+ 技能只读 3
 *     （skills_read / skills_search / skill_library）+ decision_evaluate。单测把这 41 → 14 钉住了。
 *
 * **这份清单要整份给出**：落到 `--config-override` 的数组是替换语义（见 `openclawExecConfigOverride` 的注释），
 * 部署侧在全局 `tools.deny` 里追加的条目在 exec 形态下不生效 —— 要多禁一件，加在这里。
 */
export const OPENCLAW_EXEC_DENIED_TOOLS: readonly string[] = Object.freeze([
  // 对外发消息 / 跨会话与子代理（worker 不许自己拉帮结派、不许给自己续命）
  'message',
  'group:messaging',
  'sessions_send',
  'conversations_send',
  'sessions_spawn',
  'sessions_yield',
  'subagents',
  'sessions_list',
  'sessions_history',
  'sessions_search',
  // 管理面 / 插件 / 定时与后台任务 / 设备编排
  'gateway',
  'openclaw',
  'plugins',
  'cron',
  'automations',
  'nodes',
  'computer',
  'group:ui',
  // 常驻进程会话（worker 一次性跑完即走，不留可交互的终端）
  'process',
  // —— 以下 23 项：wave-a 评审收修 B06a-1（合同 19 项之外仍开着的面）——
  // 密钥 / 以 owner 身份对外行动 / 多出来的执行面与挂载面
  'secrets',
  'github_publish',
  'github_identity_status',
  'bundle-mcp',
  'code_execution',
  // 跨会话与 agent 间协作剩下的面（与上面「发消息 / 子会话」同一意图：不读别的会话、不给自己续命）
  'sessions',
  'sessions_create',
  'session_project',
  'session_status',
  'conversations_list',
  'conversations_turn',
  'presence',
  'agents_wait',
  // 跨会话记忆与个人指令（一次性 run：不留、也不读跨任务记忆）= memory_search / memory_get / personal_instructions
  'group:memory',
  // 与人交互 / 改 agent 级状态（worker 一次性跑完即走，另一头没有人；任务由引擎给）
  'ask_user',
  'suggest_task',
  'dismiss_task',
  'create_goal',
  'update_goal',
  'get_goal',
  'progress_card',
  'skill_workshop',
  // 出网检索 = web_search / web_fetch / x_search
  'group:web',
]);

/**
 * `openclaw agent exec --config-override '<json>'` 的内容（**导出的常量函数**，SAC B06a）——
 * 工具面**按次**收窄：只作用于这一次 exec（上游在内存里合并，不写盘）。
 *
 *   - `tools.profile = "coding"`：编码工具集（文件 / shell / web / memory …）；
 *   - `tools.deny`：在 profile 之上再禁一批（清单见 `OPENCLAW_EXEC_DENIED_TOOLS`）。
 *     **数组是替换语义，不是并入**：上游把 `--config-override` 的每一层 `mergeDeep` 到生效配置上，
 *     数组整体替换（`dist/agent-exec-*.mjs` 的 `applyExecConfigOverrides` → `dist/deep-merge-*.mjs`）⇒
 *     这里的 `tools.deny` **顶掉**上游用户配置里全局的那一份 `tools.deny`（不在这份清单上的条目在 exec 形态下
 *     不生效），所以清单必须整份给出 —— 要多禁一件就加进 `OPENCLAW_EXEC_DENIED_TOOLS`，别指望部署侧的
 *     全局 deny 还在（wave-a 评审收修 B06a-7）。被禁掉的工具没有哪一层能放回来（deny 恒赢）；
 *     每 agent 配置 `agents.entries.<id>.tools.deny` 是另一条路径，这份 override 不碰它；
 *   - `tools.elevated.enabled = false`：不申请提权执行；
 *   - `agents.defaults.skills = []`：不带技能包（空数组 = 不装任何 skill）。
 *
 * why 是函数而不是共享常量对象：每次调用给一份新对象（调用方改了不会串到下一次拼参）。
 * 注意（不归本函数管，报告里记了）：profile / skills 是**缺省值**，上游用户配置里若给某个 agent
 * 单独设了 `agents.entries.<id>.tools.profile` / `.skills`，那一层优先（档位可能比 coding 更宽，
 * 这份 deny 仍然生效）。deny 这边要留意的是上面那条：数组替换，全局 deny 里不在清单上的会被顶掉。
 */
export function openclawExecConfigOverride(): {
  readonly tools: {
    readonly profile: 'coding';
    readonly deny: readonly string[];
    readonly elevated: { readonly enabled: false };
  };
  readonly agents: { readonly defaults: { readonly skills: readonly [] } };
} {
  return {
    tools: {
      profile: 'coding',
      deny: [...OPENCLAW_EXEC_DENIED_TOOLS],
      elevated: { enabled: false },
    },
    agents: { defaults: { skills: [] } },
  };
}

/** exec 的配置路径：逐次显式值优先；缺省从当前用户 home 解析，不固定任何机器上的用户目录。 */
function resolveOpenclawExecConfigPath(
  spawnOptions: SpawnOptions,
  options: Pick<OpenclawAdapterOptions, 'env'>
): string {
  return (
    spawnOptions.env?.OPENCLAW_CONFIG_PATH ??
    options.env?.OPENCLAW_CONFIG_PATH ??
    process.env.OPENCLAW_CONFIG_PATH ??
    path.join(os.homedir(), '.openclaw', 'openclaw.json')
  );
}

/**
 * `openclaw agent exec` 的 argv（**纯函数**；exec 形态的**唯一**拼法，门禁脚本拿它对照真机进程的 cmdline）。
 *
 * 顺序即合同：`--cwd`（与派单 cwd 同源）→ `--model`（角色绑定了才带）→ `--config`（与 prepare 同源）
 * → `--config-override` → `--json` → `--` → prompt（位置参数）。
 * 不带 `--local` / `--agent` / `--session-id` / `--state-dir`：exec 本来就是本地内嵌、一轮一会话。
 */
export function buildOpenclawExecArgs(
  prompt: string,
  spawnOptions: SpawnOptions = {},
  options: Pick<OpenclawAdapterOptions, 'env'> = {}
): readonly string[] {
  const args: string[] = ['agent', 'exec'];
  // --cwd 与派单 cwd 同源：runtime 把「子进程实际拿到的工作目录」回填进 spawnOptions.cwd
  // （node-process.ts 给 bwrap 的是同一个值）⇒ agent 的工作区就是任务 worktree，不会一处一个样。
  if (spawnOptions.cwd) args.push('--cwd', spawnOptions.cwd);
  // 角色级模型绑定：原样透传、不解释、不校验（与下面网关路径同一口径）。
  const model = spawnOptions.model;
  if (model) args.push('--model', model);
  args.push('--config', resolveOpenclawExecConfigPath(spawnOptions, options));
  args.push('--config-override', JSON.stringify(openclawExecConfigOverride()), '--json');
  // `--` 之后全是位置参数（上游 commander 的字面量分隔符）：以 `-` 开头的合同不会被当成未知旗标。
  args.push('--', prompt);
  return args;
}

/** 用量 / 费用只收**非负的有限数**：负数 / NaN / Infinity / 字符串数字一律当「没给」（不猜、不换算）。 */
function asNonNegativeNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

/**
 * 从 exec 扁平信封或 gateway 的 agentMeta 里取用量字段（两种形状在这里同键）。
 *   - `usage` 的三个计数**齐全**才带 `usage`（缺一个就整个不带 —— 不拿两个数冒充一份用量）；
 *   - `cached`（缓存命中，@since task_1798833566736_16）在三个计数齐全时**额外**读 `usage.cacheRead`：
 *     非法（负 / NaN / Infinity / 非数）或缺席 ⇒ 只省略 cached，**不拖丢整份合法 usage**；
 *     `cacheWrite`（缓存写入）不参与 —— 写入不算命中（core/usage/usage-extract.ts 禁止事项 4 同口径）；
 *   - `costUsd` 独立判断（0 是合法值：本地模型 / 免费额度）；
 *   - `model` 是**实跑模型**（@since task_1797910368377_15）：信封顶层那个模型 id
 *     （上游 exec 信封的键序在 `usage → costUsd → … → model → provider` 一带，
 *     见 `src/core/usage/usage-envelope-scan.ts` 的同款现场记录）。
 *     只搬运**上游自报的**那个 —— 没报就没有这个键（**绝不拿请求的模型冒充实跑**）。
 * 三者都没有 ⇒ `{}`（展开进事件后，事件形状与不带用量时逐字相同）。
 */
export function parseOpenclawExecUsage(doc: Record<string, unknown>): TransportUsageFields {
  const raw = asRecord(doc.usage);
  const input = asNonNegativeNumber(raw?.input);
  const output = asNonNegativeNumber(raw?.output);
  const total = asNonNegativeNumber(raw?.total);
  // 缓存命中只收 cacheRead 一族（cacheWrite 是写入、不算命中，不读）：
  // 非法或缺席 ⇒ cached 键不存在，不拖丢整份合法 usage。
  const cached = asNonNegativeNumber(raw?.cacheRead);
  const costUsd = asNonNegativeNumber(doc.costUsd);
  const model = asString(doc.model);
  return {
    ...(input !== null && output !== null && total !== null
      ? { usage: { input, output, total, ...(cached !== null ? { cached } : {}) } }
      : {}),
    ...(costUsd !== null ? { costUsd } : {}),
    ...(model !== null ? { model } : {}),
  };
}

/** 信封里 `final` 缺席时的兜底：照上游的拼法把 payload 里的可见文本拼起来（推理 / 旁白 / 出错的 payload 不算）。 */
function execVisibleText(doc: Record<string, unknown>): string | null {
  const parts: string[] = [];
  for (const raw of asArray(doc.payloads)) {
    const payload = asRecord(raw);
    if (!payload || payload.isError === true || payload.isReasoning === true) continue;
    if (payload.isCommentary === true) continue;
    const value = asString(payload.text);
    if (value) parts.push(value);
  }
  return parts.length > 0 ? parts.join('\n') : null;
}

/**
 * 解析 `openclaw agent exec --json` 的输出信封（扁平形状，见文件头「嵌入式 exec 形态」）。
 *
 * | 信封字段 | 事件 |
 * |---|---|
 * | `final`（可见回复）| `message` |
 * | `usage` / `costUsd` | 挂在上面那条 message（失败时挂 error）上的可选字段 |
 * | `error: {message, kind}` | `error`（经 {@link openclawErrorEvent}：限流语境照旧 `rate_limited`） |
 * | `kind === 'timeout'` / `status === 'timeout'` | 那条 error 的码改成 `timeout` 并带 callTimeout 标记（上层按超时归类） |
 *
 * **不上送 session 事件**：exec 一轮一会话，信封里的 `sessionId` 活不过这一轮 —— 报出去只会诱导上层续接。
 */
export function parseOpenclawExecOutput(text: string): readonly TransportEvent[] {
  const doc = tryParseJson(text);
  if (!doc) return [];

  const events: TransportEvent[] = [];
  const usageFields = parseOpenclawExecUsage(doc);

  const final = asString(doc.final) ?? execVisibleText(doc);
  if (final) events.push({ type: 'message', text: final, ...usageFields });

  const error = asRecord(doc.error);
  if (error) {
    const message = asString(error.message) ?? 'openclaw 报错';
    // openclawErrorEvent 只会交回 error 事件（类型上沿用的是事件全集 ⇒ 这里收窄一下）。
    const event = openclawErrorEvent(message);
    if (event.type === 'error') {
      // 超时归类只改「普通 CLI 报错」那一档：限流（rate_limited）比超时更具体，不动。
      // callTimeout 标记（@since task_1797796927240_3）：这是**上游自报**的调用超时，
      // 不是 driver 墙钟到点 —— 上层分类据此把两个死因分开（词表零改动）。
      const timedOut = error.kind === 'timeout' || doc.status === 'timeout';
      events.push({
        ...(timedOut && event.code === 'cli_error'
          ? { ...event, code: 'timeout' as const, callTimeout: CALL_TIMEOUT_CODE }
          : event),
        ...usageFields,
      });
    }
  }

  return events;
}

/** `openclaw agent exec` 的退出码约定：0 = 成功；2 = 超时；其余非 0 = 一般失败。 */
export const OPENCLAW_EXEC_EXIT_TIMEOUT = 2;

/** 退出码 2 而 stderr 一个字都没有时的文案（**不编造**超时时长）。 */
export const OPENCLAW_EXEC_TIMEOUT_MESSAGE = 'openclaw agent exec 运行超时（退出码 2）';

/** 取一段文本里最后一行非空内容（没有 ⇒ null）。 */
function lastNonEmptyLine(text: string): string | null {
  const lines = text.split('\n').filter((line) => line.trim().length > 0);
  return lines.length > 0 ? lines[lines.length - 1].trim() : null;
}

/**
 * `openclaw agent exec` 的**退出码 → 事件**（**纯函数**；写法照 agent-detector.ts 的 `customOutcomeStatus`：
 * 逐个退出码一行判断，认不出的交回 null，让调用方走既有口径）。
 * 只在 runtime 的「进程非 0 退出、且没有更具体的判定」语境被调用（{@link CliAdapter.parseExitCode}）。
 *
 * @param exitCode 进程退出码。
 * @param stderrTailText stderr 尾巴（runtime 已截断；可能为空）—— 上游把失败信封的文案同时写到 stderr。
 */
export function openclawExecExitEvent(exitCode: number, stderrTailText: string): TransportEvent | null {
  // 其余退出码（0 / 1 / 信号）不是这里要翻译的：一般失败交给既有的 nonzero_exit。
  if (exitCode !== OPENCLAW_EXEC_EXIT_TIMEOUT) return null;
  // 2 = 超时（上游约定：信封 status === 'timeout' ⇒ 退出码 2）。文案优先用 stderr 的最后一行。
  // callTimeout 标记（@since task_1797796927240_3）：退出码 2 = 上游自报超时（非 driver 墙钟）。
  return {
    type: 'error',
    message: lastNonEmptyLine(stderrTailText) ?? OPENCLAW_EXEC_TIMEOUT_MESSAGE,
    code: 'timeout',
    callTimeout: CALL_TIMEOUT_CODE,
  };
}

/**
 * exec 形态的 spawn 前准备（见文件头「嵌入式 exec 形态」）—— 本文件里唯一的一处文件系统动作：
 * 每轮建一个独立 bootstrap 目录（**不是 spawn**）。它通过启动前的 `OPENCLAW_STATE_DIR` 隔离 ambient state，
 * 避免 CLI 在 bwrap PID namespace 里误拿网关锁；`OPENCLAW_CONFIG_PATH` 与 argv 的 `--config` 共用同一解析，
 * 只传原配置路径，不读取或复制其中的凭据。目录建不出来 ⇒ 抛出去（runtime 报 `spawn_failed`）。
 *
 * env 口径：`TMPDIR` **钉死**为配置给的那一个（赢过逐次 env / STRATIX_CLI_ENV / 宿主的 TMPDIR）——
 * 「worker 的临时文件落在哪」是通道级配置，不许被单次派单悄悄改掉。`TSX_DISABLE_CACHE` 同样钉死为 `1`：
 * 一次性 exec 禁止 tsx 磁盘缓存落进 cwd/.openclaw/tmp，逐次 env 显式给 `0` 也不重开。
 * 没配 `tmpDir` ⇒ 不碰 TMPDIR，
 * bootstrap 改落系统临时目录。
 */
async function prepareOpenclawExec(
  spawnOptions: SpawnOptions,
  options: OpenclawAdapterOptions
): Promise<SpawnOptions> {
  const sessionId = spawnOptions.sessionId;
  if (typeof sessionId === 'string' && sessionId.length > 0) {
    // 续接不了却照跑 = 拿一句「继续」当完整合同跑（上文全丢）⇒ 如实失败，不静默换成一轮新会话。
    throw new Error(
      'openclaw exec 形态一轮一会话，续接不了已有会话（上游没有 --session-id）；请去掉 sessionId，或关闭 STRATIX_OPENCLAW_EXEC'
    );
  }
  const configPath = resolveOpenclawExecConfigPath(spawnOptions, options);
  const bootstrapDir = path.join(
    options.tmpDir ?? os.tmpdir(),
    `openclaw-exec-bootstrap-${randomUUID()}`
  );
  await mkdir(bootstrapDir, { recursive: true });
  return {
    ...spawnOptions,
    // 会话 id 归一成 null（调用方给的是 undefined / null / 空串都一样）：runtime 的 `done.sessionId`
    // 取的就是 prepare 之后的这个值 ⇒ 收尾事件**恒**不带会话 id（空串会被上层当成「有会话」记下来）。
    sessionId: null,
    env: {
      ...options.env,
      ...(spawnOptions.env ?? {}),
      OPENCLAW_STATE_DIR: bootstrapDir,
      OPENCLAW_CONFIG_PATH: configPath,
      // 一次性 exec 禁止 tsx 磁盘缓存：缓存会落到 cwd/.openclaw/tmp，污染任务 worktree；显式传 0 也不重开。
      TSX_DISABLE_CACHE: '1',
      ...(options.tmpDir !== undefined ? { TMPDIR: options.tmpDir } : {}),
    },
  };
}

// ============================================================================
// 终止后中止网关侧 run（@since task_1796765158931_4）—— 纯函数，进程只在 runtime.ts 里起
// ============================================================================

/** 中止命令给网关调用的 `--timeout`（ms）：必须短于 runtime 的有界等待（8000），留出回执落地的余量。 */
export const OPENCLAW_STOP_CALL_TIMEOUT_MS = 6000;

/** 网关默认 agent id —— `--session-id <uuid>`（不带 `--agent`）的会话就落在这个 agent 的 `explicit` 段下。 */
const DEFAULT_STOP_AGENT_ID = 'main';

/** 中止命令的回执 / 错误文案进 detail 时的封顶（字符）—— 终局 error 会落进任务 output，必须有界。 */
const STOP_DETAIL_MAX_CHARS = 200;

/** 拼中止远端 run 用的会话键：`agent:<agentId>:explicit:<sessionId>`。 */
function sessionKeyOf(agentId: string, sessionId: string): string {
  return `agent:${agentId}:explicit:${sessionId}`;
}

/** 文案尾巴封顶（超出保留末尾）。 */
function clipDetail(text: string): string {
  const trimmed = text.trim();
  if (trimmed.length <= STOP_DETAIL_MAX_CHARS) return trimmed;
  return `…${trimmed.slice(trimmed.length - STOP_DETAIL_MAX_CHARS)}`;
}

/** 退出码的人话（null = 没有退出码可报）。 */
function describeExitCode(exitCode: number | null): string {
  return exitCode === null ? 'null' : String(exitCode);
}

/** 取 stdout 里的 JSON 文档：先认整段，再认「第一个 `{` 到最后一个 `}`」（前后混了提示行时兜一下）。 */
function parseStopDocument(stdout: string): Record<string, unknown> | null {
  const whole = tryParseJson(stdout);
  if (whole) return whole;
  const end = stdout.lastIndexOf('}');
  const start = stdout.indexOf('{');
  if (start === -1 || end <= start) return null;
  return tryParseJson(stdout.slice(start, end + 1));
}

/**
 * 把中止命令的回执翻成证据（**纯函数**）：
 *   - `{"ok":true,"aborted":true,"runIds":[…]}` 且退出码 0 ⇒ `confirmed: true`，
 *     detail `网关侧执行体已确认中止（run N 个）`（runIds 不是数组就不报个数 —— 不编造数字）；
 *   - `{"ok":true,"aborted":false,…}` ⇒ 未确认「中止命令没有命中在跑的 run」；
 *   - `ok:false` 且带 `error.message` ⇒ 未确认，detail 带上那条错误文案；
 *   - 解析不出 JSON / 退出码非 0（含 null）⇒ 未确认，detail 带退出码与 stderr 尾巴（封顶 200 字符）。
 *
 * why 退出码非 0 一律不采信「已中止」：命令自己都没正常结束，回执可能是半截的（宁窄勿宽）。
 */
export function parseOpenclawStopOutput(
  stdout: string,
  stderr: string,
  exitCode: number | null
): RemoteStopEvidence {
  const doc = parseStopDocument(stdout);
  const tail = clipDetail(stderr);
  // 退出码 0 以外（含 null = 没有退出码可报）都要在 detail 里说出来；stderr 尾巴非空才带。
  const exitNote = exitCode === 0 ? '' : `；退出码 ${describeExitCode(exitCode)}`;
  const tailNote = tail === '' ? '' : `；stderr：${tail}`;

  if (doc?.ok === false) {
    const message = asString(asRecord(doc.error)?.message);
    if (message) return { confirmed: false, detail: `中止命令报错：${clipDetail(message)}${exitNote}` };
  }
  if (doc?.ok === true && doc.aborted === false) {
    return {
      confirmed: false,
      detail: `中止命令没有命中在跑的 run（aborted=false：可能已自行结束，也可能没找对会话）${exitNote}${tailNote}`,
    };
  }
  if (doc?.ok === true && doc.aborted === true) {
    if (exitCode === 0) {
      // runIds 不是数组就不报个数（**不编造**数字）：回执只说了「已中止」。
      const runIds = doc.runIds;
      const count = Array.isArray(runIds) ? runIds.length : null;
      return {
        confirmed: true,
        detail: count === null ? '网关侧执行体已确认中止' : `网关侧执行体已确认中止（run ${count} 个）`,
      };
    }
    return {
      confirmed: false,
      detail: `中止命令回执说已中止，但退出码是 ${describeExitCode(exitCode)}，不采信${tailNote}`,
    };
  }
  return {
    confirmed: false,
    detail: `中止命令没有给出可解析的结果（退出码 ${describeExitCode(exitCode)}）${tailNote}`,
  };
}

export interface OpenclawAdapterOptions {
  /**
   * agent id。
   * why 需要它：openclaw CLI 要求「会话选择三选一」—— --to <E.164> / --session-id / --agent。
   *   首发时若没给 agentId，adapter 会自生成 uuid 传 --session-id（task_055，见文件头
   *   「会话策略」）—— agentId 是调用方的显式路由选择，给了就尊重（不种 uuid）。
   */
  readonly agentId?: string;
  /** 走本地内嵌 agent（--local）而不是 gateway；缺省 false（走 gateway，与矩阵一致）。 */
  readonly local?: boolean;
  /**
   * 中止网关侧 run 时拼会话键用的**网关默认 agent id**（@since task_1796765158931_4）；缺省 `main`。
   *
   * 与 `--session-id` 那条路径配套：会话键是 `agent:<stopAgentId>:explicit:<--session-id 的 uuid>`
   * （真机事实：不带 `--agent` 的 `--session-id <uuid>` 落在 `agent:main:explicit:<uuid>`）。
   * why 与 `agentId` 分开：`agentId` 是「用 `--agent` 选会话」的路由选择（那种模式没有独占会话，不中止）；
   * 这里的 id 只是网关侧的命名空间前缀。网关的默认 agent 不叫 main 时才需要配它。
   */
  readonly stopAgentId?: string;
  /** 追加的环境变量。 */
  readonly env?: Readonly<Record<string, string>>;
  /**
   * 走**嵌入式 exec 形态**（`openclaw agent exec`，@since B06a）；缺省 false（走网关路径，行为不变）。
   * 来源是 service 进程环境里的开关 `STRATIX_OPENCLAW_EXEC=1`（解析见 task-execution.ts）。
   * 打开后 `agentId` / `stopAgentId` / `local` 都不起作用（exec 没有 `--agent`，也没有网关侧 run 可中止）。
   */
  readonly exec?: boolean;
  /**
   * exec 形态下钉给子进程的 `TMPDIR`（@since B06a）—— 应为 `<Stratix 数据目录>/tmp`。
   * why 显式钉：worker 的临时状态目录（上游每次 `mkdtemp`）落在数据目录下，运维看得到、清得掉，
   *   不混进宿主的 `/tmp`。prepare 会先把目录建出来（上游要求它存在）；没给 ⇒ 不碰 TMPDIR。
   */
  readonly tmpDir?: string;
}

/** 造 OpenClaw adapter。 */
export function createOpenclawAdapter(options: OpenclawAdapterOptions = {}): CliAdapter {
  return {
    kind: 'openclaw',
    binary: 'openclaw',
    outputMode: 'json',
    buildArgs(prompt: string, spawnOptions: SpawnOptions = {}): readonly string[] {
      // 嵌入式 exec 形态：另一套 argv（见文件头「嵌入式 exec 形态」）；开关关着时下面一行都不走。
      if (options.exec) return buildOpenclawExecArgs(prompt, spawnOptions, options);
      const args: string[] = ['agent'];
      if (options.local) args.push('--local');
      // 角色级模型绑定（见文件头 @since）：openclaw 的模型旗标是 `--model <id>`
      //（CLI 自述：Model override for this run (provider/model or model id)）。
      // **原样透传、不解释、不校验** —— 与 claude adapter 的写法一致；位置在 --message 之前。
      // 没有绑定（null / 缺省）⇒ **一个旗标都不加**，argv 与绑定落地前逐字相同。
      const model = spawnOptions.model;
      if (model) args.push('--model', model);
      // 会话 id 原样透传：openclaw 的语义就是「用这个 session id 接着聊」
      //（首发时 prepare 已种入 uuid，见文件头「会话策略」）。
      const sessionId = spawnOptions.sessionId;
      if (sessionId) {
        args.push('--session-id', sessionId);
      } else if (options.agentId) {
        // 调用方显式给了 agentId：尊重具体路由（不生成 uuid，会话由 agent 路由决定）。
        args.push('--agent', options.agentId);
      }
      args.push('--message', prompt, '--json');
      return args;
    },
    parseLine: options.exec ? parseOpenclawExecOutput : parseOpenclawOutput,
    async prepare(spawnOptions: SpawnOptions): Promise<SpawnOptions> {
      // 嵌入式 exec 形态：不种会话 id、钉 TMPDIR（见 prepareOpenclawExec）。
      if (options.exec) return prepareOpenclawExec(spawnOptions, options);
      // task_055：无 sessionId 且无 agentId 时生成 uuid 作为会话 id ——
      // ①避免裸 agent 命令落到 gateway 主会话（副作用隔离）；②下一轮同 id 续接。
      // 放 prepare 而不是 buildArgs：runtime 会用 prepare 后的 options 种入内存 sessionId，
      // 即使输出信封解析失败，done.sessionId 也能兜底带回生成的 id。
      // （实测依据：gateway 路径两轮验证命中；--local 路径未实测，旗标被 CLI 接受，
      //  最坏情况是被内嵌 agent 忽略 —— 退化为每轮新会话，不劣于现状。）
      if (!spawnOptions.sessionId && !options.agentId) {
        return { ...spawnOptions, sessionId: randomUUID() };
      }
      if (!options.env) return spawnOptions;
      return { ...spawnOptions, env: { ...options.env, ...(spawnOptions.env ?? {}) } };
    },
    // —— 终止后收掉网关侧 run（@since task_1796765158931_4，见文件头）——
    // `--local` 模式跑的是 CLI 内嵌 agent、没有网关侧 run ⇒ 不提供钩子（终止文案保持原样，
    // 也不去打一条注定没命中的中止命令）。两个钩子都是纯函数：这里只拼 argv、只翻回执，进程在 runtime 起。
    // exec 形态（@since B06a）同理：agent 循环就在被 killTree 的那棵树里 ⇒ 复用这条「不挂」分支，
    // 终止时**不调用** `chat.abort`。
    ...(options.local || options.exec
      ? {}
      : {
          buildStopArgs(sessionId: string): readonly string[] {
            const agentId = options.stopAgentId ?? DEFAULT_STOP_AGENT_ID;
            return [
              'gateway',
              'call',
              'chat.abort',
              '--params',
              JSON.stringify({ sessionKey: sessionKeyOf(agentId, sessionId) }),
              '--json',
              '--timeout',
              String(OPENCLAW_STOP_CALL_TIMEOUT_MS),
            ];
          },
          parseStopOutput: parseOpenclawStopOutput,
        }),
    // —— 退出码翻译（@since B06a）—— 只在 exec 形态挂（2 = 超时）；网关路径不翻译退出码，行为不变。
    ...(options.exec ? { parseExitCode: openclawExecExitEvent } : {}),
  };
}

/**
 * **能力声明**（@since task_1797400632662_18）—— 本文件这一版 adapter 的能力等级。
 *
 * 口径（逐条对应上面的实现，不是愿望）：
 *   - 流式：outputMode='json' ⇒ **整篇** JSON 文档（pretty-print，不是逐行 JSONL）；
 *   - schema：openclaw 的 agent 面**没有** JSON Schema 旗标 ⇒ unsupported；
 *   - resume：网关形态把 sessionId 透传给 `--session-id <id>`；
 *   - cancel：网关形态**多一步**——进程被杀后再发一条 `gateway call chat.abort` 收掉远端 run
 *     ⇒ local-kill-plus-remote-stop；`--local` 与 exec 形态没有远端 run ⇒ 只剩 local-kill；
 *   - steer：没有这个钩子。
 *
 * ⚠️ 形态差异（**已由契约测试钉住**）：exec 形态（`STRATIX_OPENCLAW_EXEC=1`）**一轮一会话**
 *   —— argv 里没有任何会话旗标，续接不了上一轮（详见本文件头的「嵌入式 exec 形态」）。
 */
export const OPENCLAW_ADAPTER_CAPABILITY: AdapterCapabilityDeclaration = {
  kind: 'openclaw',
  binary: 'openclaw',
  streaming: 'whole-document',
  schema: 'unsupported',
  resume: 'session-id-flag',
  resumeFlag: '--session-id',
  cancel: 'local-kill-plus-remote-stop',
  steer: 'none',
  cliVersion: '2026.12.1',
  evidence: [
    compatFixture('openclaw-2026.12.1-version.txt'),
    compatFixture('openclaw-2026.12.1-agent-help.txt'),
    'src/app/__tests__/cli-transport-adapters.test.ts',
    'src/app/__tests__/cli-transport-openclaw-stop.test.ts',
  ],
  notes: [
    '流式=整篇 JSON 文档（--json pretty-print；不是逐行 JSONL）。',
    'schema=unsupported：openclaw agent --help 无 JSON Schema 旗标（help 实读）。',
    'resume=--session-id <id>（网关形态；exec 形态一轮一会话、续接不了）。',
    'cancel=本地 killTree + gateway call chat.abort（--local / exec 形态无远端 run，只剩本地杀）。',
    'steer=无（CliAdapter 契约里没有 steer 钩子）。',
  ],
  docAnchor: 'OpenClaw',
};

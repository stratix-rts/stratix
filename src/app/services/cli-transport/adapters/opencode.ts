/**
 * 文件职责：**OpenCode** 的 adapter —— `opencode run --format json` 的事件翻译 + serve 端口探测。
 *   契约依据：docs/AGENT-MATRIX.md T1 行与「集成要点」第 3 条
 *   （"OpenCode 特例：优先走 opencode serve HTTP API，检测 serve 端口失败再降级 run spawn"）。
 * 输入：一行 JSON 文本（runtime 切好行）。
 * 输出：TransportEvent[]。
 * 禁止事项：
 *   1. 在这里 spawn 进程 —— 纯函数（+ 一个**可注入**的端口探测）；进程生命周期归 runtime.ts；
 *   2. 把「探测失败」当成致命错误 —— 探测失败正是**降级**信号（改走 run spawn），不是失败；
 *   3. 端口探测用固定 sleep —— 必须是真连接探测（TCP connect），否则每次调用都要白等。
 *
 * 降级策略（本机实现）：
 *   - 探测到本地 opencode serve 在跑 → `opencode run --server <url>`（复用 server 的会话库，
 *     会话由 server 持久化 —— AGENT-MATRIX 说这是「最佳路径」）；
 *   - 探测不到 → 直接 `opencode run`（spawn 一个一次性会话）。
 *   两条路径的命令形态一致，差别只在 --server，故降级对上层完全透明。
 *
 * ⚠️ 历史漂移（已修复，task_1797422322017_17）：本机 opencode 2.5.1 的 `run` 子命令
 *   **没有 `--attach`**（A-R2 task_1797401755288_30 实测，fixture 钉真机 help），
 *   attach 到 server 的实测旗标是 `--server <url>`（run --help 的 GLOBAL FLAGS 实读）；
 *   adapter 一度拼 `--attach <url>` ⇒ 该路径在 2.5.1 上必失败，现已按实测旗标修正。
 *
 * 事件形状（opencode 的事件信封，两个家族都认 —— 家族 A 是本机实测到的扁平形状，
 * 家族 B 是 SDK 事件总线形状 `properties.part`）：
 *   A: {"type":"error","timestamp":...,"sessionID":"ses_x","error":{"name":"APIError","data":{"message":"..."}}}
 *   B: {"type":"message.part.updated","properties":{"part":{"type":"text","text":"..."}}}
 *
 * ============ 2.6.4 真机实测（task_1797632946535_6，样例见 __fixtures__/task-1797632946535_6/）============
 *   `run --format json` 的一行 = `{"type":<事件名>,"timestamp":<epoch 毫秒数字>,"sessionID":"ses_…",…载荷}`：
 *     - 载荷在**顶层 `part`**：`{"type":"text","part":{…}}` / `{"type":"tool_use","part":{…}}`
 *       —— 2.6.4 的 `run` 事件面**不是** `properties.part`（那是旧 SDK 总线形状）；
 *     - 事件名实测有：step_start / step_finish / text / reasoning / tool_use / retry /
 *       background_wait / error（其中 step_start、step_finish、retry、background_wait
 *       无正文，解析时跳过即可）；
 *     - 错误信封 2.6.4 换了形：`{"type":"provider.auth"|"provider.free-limit"|"unknown",
 *       "message":"…","status":401|429,"response":{"body":"…"}}`，限流帧另带 `retryAfterMs`。
 *   ⚠️ 2.6.4 的**受管服务端口是 49374**（`opencode service set port` 可改），不是 2.5.x 时代的 4096
 *     ⇒ 下面的 DEFAULT_SERVE_URL 常态探测不到 ⇒ 恒走降级 `opencode run`（2.6.4 的 run 会自动
 *     连受管服务，语义等价）。另：走 `--server <url>` 需 `OPENCODE_PASSWORD`（实测缺它直接
 *     error{unknown}），受管服务的自动连接不需要 —— 故 attach 路径**不是无条件可用**。
 *
 * @since v3.8（task_023）
 */

import { connect } from 'net';

import { classifyRateLimitKind } from '../rate-limit-breaker';
import {
  asRecord,
  asString,
  buildRateLimitEvidence,
  tryParseJson,
  type CliAdapter,
  type SpawnOptions,
  type TransportEvent,
} from '../transport';

import {
  opencodeE2eFixture,
  type AdapterCapabilityDeclaration,
} from './capability';

/** serve 探测结果。 */
export interface ServeProbeResult {
  readonly ok: boolean;
  readonly url: string | null;
}

/** 探测函数（可注入 —— 单测里注入假探测，不真连端口）。 */
export type ServeProbe = () => Promise<ServeProbeResult>;

/** opencode serve 的默认地址（本机 opencode server 的约定端口）。 */
export const DEFAULT_SERVE_URL = 'http://127.0.0.1:4096';

/**
 * 默认探测：TCP 连一下 serve 端口，通就是通。
 * why 用 TCP 而不是 HTTP：探测只关心「端口有没有人听」，发 HTTP 请求反而依赖对方的路由；
 * 超时短（300ms）—— 探测不该拖慢每一轮对话。
 */
export function createTcpServeProbe(
  url: string = DEFAULT_SERVE_URL,
  timeoutMs = 300
): ServeProbe {
  const target = new URL(url);
  const port = Number(target.port || (target.protocol === 'https:' ? 443 : 80));
  const host = target.hostname || '127.0.0.1';
  return () =>
    new Promise<ServeProbeResult>((resolve) => {
      const socket = connect({ host, port });
      let settled = false;
      const finish = (ok: boolean): void => {
        if (settled) return;
        settled = true;
        socket.destroy();
        resolve({ ok, url: ok ? url : null });
      };
      socket.setTimeout(timeoutMs, () => finish(false));
      socket.once('connect', () => finish(true));
      socket.once('error', () => finish(false));
    });
}

/**
 * 解析一行 opencode 事件。
 * why 写得这么"宽"：opencode 的事件信封有两代形状（见文件头），
 *   认死一个形状的代价是「另一代全是静默跳过」—— 表现为对话没有输出，很难排查。
 */
export function parseOpencodeLine(line: string): readonly TransportEvent[] {
  const event = tryParseJson(line);
  if (!event) return [];

  const events: TransportEvent[] = [];

  // —— 会话 id（两种形状都放在顶层）——
  const sessionId = asString(event.sessionID) ?? asString(event.sessionId);
  if (sessionId) events.push({ type: 'session', sessionId });

  // —— 错误（扁平形状的 type=error）——
  if (asString(event.type) === 'error') {
    const message = extractErrorMessage(event);
    const error = asRecord(event.error);
    // 上游限流（429）单独成码：opencode 2.6.4 的错误信封**带结构化 status 与 retryAfterMs**
    // （真机帧：`{"type":"provider.free-limit","status":429,"retryAfterMs":3668000}`）——
    // 不取出来就只剩一句人话，熔断器既判不出「限流」也用不上上游给的等待时长。
    // 分类仍只走既有的 classifyRateLimitKind（不另写一套正则）。
    if (asNumber(error?.status) === 429) {
      const kind = classifyRateLimitKind({
        numericCodes: [429],
        typeCodes: [asString(error?.type)].filter((code): code is string => code !== null),
        texts: [message],
      });
      const retryAfterMs = asNumber(error?.retryAfterMs);
      events.push({
        type: 'error',
        message,
        code: 'rate_limited',
        rateLimitKind: kind,
        ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
        evidence: buildRateLimitEvidence(error),
      });
      return events;
    }
    events.push({ type: 'error', message, code: 'cli_error' });
    return events;
  }

  // —— 载荷：SDK 形状在 properties.part，扁平形状在顶层 ——
  const properties = asRecord(event.properties);
  const payload = asRecord(properties?.part) ?? asRecord(event.part) ?? event;

  const payloadType = asString(payload.type);

  if (payloadType === 'text') {
    const text = asString(payload.text);
    if (text) events.push({ type: 'message', text });
    return events;
  }

  if (payloadType === 'tool') {
    const tool = asString(payload.tool) ?? 'tool';
    const state = asRecord(payload.state);
    const input = state?.input ?? payload.input;
    events.push({ type: 'tool_use', tool, input, id: asString(payload.id) ?? undefined });
    const status = asString(state?.status);
    if (status === 'completed' || status === 'error') {
      const output = asString(state?.output) ?? asString(state?.title) ?? undefined;
      events.push({ type: 'tool_result', tool, text: output, id: asString(payload.id) ?? undefined });
    }
    return events;
  }

  // 扁平形状的纯文本事件：{"type":"text","text":"..."}
  if (asString(event.type) === 'text') {
    const text = asString(event.text);
    if (text) events.push({ type: 'message', text });
  }

  return events;
}

/** 取数字字段（非有限数不算）。 */
function asNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/**
 * 从错误事件里挖出人话消息。
 *
 * why 两处都读：2.6.4 真机帧的人话在 `error.message`（`{"type":"provider.auth","message":"…"}`），
 *   2.5.x 时代的信封把文案塞在 `error.data.message` —— 两代都认，少认一代就是「报错变哑巴」。
 */
function extractErrorMessage(event: Record<string, unknown>): string {
  const error = asRecord(event.error);
  const data = asRecord(error?.data);
  return (
    asString(data?.message) ??
    asString(error?.message) ??
    asString(event.message) ??
    'opencode 报错'
  );
}

export interface OpencodeAdapterOptions {
  /** 探测函数；缺省走 TCP 探测（DEFAULT_SERVE_URL）。 */
  readonly probeServe?: ServeProbe;
  /** serve 地址；缺省 DEFAULT_SERVE_URL。 */
  readonly serveUrl?: string;
  /** 模型（provider/model）；缺省用 opencode 自己的默认模型。 */
  readonly model?: string;
}

/** 造 OpenCode adapter。 */
export function createOpencodeAdapter(options: OpencodeAdapterOptions = {}): CliAdapter {
  const serveUrl = options.serveUrl ?? DEFAULT_SERVE_URL;
  const probe = options.probeServe ?? createTcpServeProbe(serveUrl);

  return {
    kind: 'opencode',
    binary: 'opencode',
    outputMode: 'jsonl',
    buildArgs(prompt: string, spawnOptions: SpawnOptions = {}): readonly string[] {
      const args: string[] = ['run', '--format', 'json'];
      // 模型（@since task_254_02）：**每次 spawn 的入参优先，adapter 工厂配置兜底**。
      //   角色级绑定是随任务走的（角色档案随时可改），工厂配置是进程级的 —— 入参优先，
      //   没传才回落到工厂配置（**既有行为不变**：没传 spawn 入参时仍用工厂配置那份）。
      const model = spawnOptions.model ?? options.model;
      if (model) args.push('--model', model);
      // 探测到 serve 才带 --server（2.5.1 的 run 没有 --attach，attach 正确旗标是
      //   --server <url> —— run --help 实读；降级路径不带，命令形态对上层透明）。
      const attachUrl = spawnOptions.attachUrl;
      if (attachUrl) args.push('--server', attachUrl);
      const sessionId = spawnOptions.sessionId;
      if (sessionId) args.push('--session', sessionId);
      args.push(prompt);
      return args;
    },
    parseLine: parseOpencodeLine,
    async prepare(spawnOptions: SpawnOptions): Promise<SpawnOptions> {
      // 调用方显式给了 attachUrl 就不探测（尊重调用方）。
      if (spawnOptions.attachUrl !== undefined) return spawnOptions;
      const probed = await probe();
      // 探测失败 = 降级信号，不是错误：返回 attachUrl=null 走 run spawn。
      return { ...spawnOptions, attachUrl: probed.ok ? probed.url : null };
    },
  };
}

/**
 * **能力声明**（@since task_1797400632662_18；**2.6.4 真机对齐 @since task_1797632946535_6**）
 *   —— 本文件这一版 adapter 的能力等级。
 *
 * 口径（逐条对应上面的实现，不是愿望）：
 *   - 流式：outputMode='jsonl' ⇒ 逐行机器事件（`run --format json` 的事件行）；
 *   - schema：opencode **2.6.4** 的 `run --help` **没有**任何 JSON Schema 旗标 ⇒ unsupported；
 *   - resume：buildArgs 把 sessionId 透传给 `--session <id>`（会话由 server 侧持久化）；
 *   - attach：探测到 serve 时拼 `--server <url>`（2.6.4 实测旗标，见 buildArgs）；
 *   - cancel：只有本地杀进程树；
 *   - steer：没有这个钩子。
 *
 * attach 漂移已修复（task_1797422322017_17）：`--attach` → `--server <url>`，
 *   声明与实现都以本机实测为准（2.6.4 的 run --help 仍是 `--server`，仍无 `--attach`）；
 *   降级语义零变化（探测失败 → attachUrl=null → 一次性 `opencode run`）。
 *
 * 2.6.4 真机对齐（task_1797632946535_6，样例见 __fixtures__/task-1797632946535_6/）：
 *   - cliVersion 由 2.5.1 升到 **2.6.4**（本机实测 `opencode --version`）；
 *   - **attach 降级为「实测受限」**：2.6.4 的受管服务默认端口是 **49374**（不是 4096）
 *     ⇒ DEFAULT_SERVE_URL 常态探测不到 ⇒ 恒走降级 `opencode run`（2.6.4 的 run 会自动连
 *     受管服务，语义等价）；另实测走 `--server <url>` 需 `OPENCODE_PASSWORD`，
 *     缺它直接 error{unknown} ⇒ attach 路径**不是无条件可用**（无凭据 ⇒ 只能降级）。
 *   - 错误信封 2.6.4 带结构化 `status` / `retryAfterMs` ⇒ 429 归一为
 *     error{code:'rate_limited'}（分类走既有 classifyRateLimitKind，不另写正则）。
 */
export const OPENCODE_ADAPTER_CAPABILITY: AdapterCapabilityDeclaration = {
  kind: 'opencode',
  binary: 'opencode',
  streaming: 'line-events',
  schema: 'unsupported',
  resume: 'session-id-flag',
  resumeFlag: '--session',
  cancel: 'local-kill',
  steer: 'none',
  cliVersion: '2.6.4',
  evidence: [
    opencodeE2eFixture('opencode-2.6.4-version.txt'),
    opencodeE2eFixture('opencode-2.6.4-run-help.txt'),
    opencodeE2eFixture('opencode-2.6.4-run-exec-turn.jsonl'),
    opencodeE2eFixture('opencode-2.6.4-run-free-model-exec-turn.jsonl'),
    opencodeE2eFixture('opencode-2.6.4-auth-list.txt'),
    'src/app/services/cli-transport/adapters/__tests__/opencode-e2e-fixtures.test.ts',
    'src/app/services/cli-transport/__tests__/opencode-attach-drift.test.ts',
    'src/app/__tests__/cli-transport-adapters.test.ts',
  ],
  notes: [
    '流式=逐行 JSONL（2.6.4 真机：事件行 = {type,timestamp,sessionID,载荷}；载荷在顶层 part，错误帧的载荷是 error。两家族都认：2.6.4 顶层 part 与旧 SDK properties.part）。',
    'schema=unsupported：opencode 2.6.4 的 run --help 里没有 JSON Schema 旗标（help 实读）。',
    'resume=--session <id>（会话由 server 侧持久化；adapter 不改写 id）。',
    'attach=--server <url>（2.6.4 的 run 仍无 --attach；探测失败仍降级一次性 run）。**实测受限**：2.6.4 受管服务默认端口 49374（≠ adapter 常量 4096）⇒ 常态探测失败走降级；且 --server 需 OPENCODE_PASSWORD，缺它直接 error{unknown} ⇒ attach 非无条件可用。',
    'cancel=本地 killTree；无远端执行体可收。',
    'steer=无（CliAdapter 契约里没有 steer 钩子）。',
    '错误信封=2.6.4 实测 {type,message,status,response.body}（限流帧另带 retryAfterMs）⇒ 429 归一为 error{rate_limited}，其余仍 error{cli_error}。',
  ],
  docAnchor: 'OpenCode',
};

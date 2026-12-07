/**
 * 文件职责：**Kimi CLI** 的 adapter —— `kimi --prompt "<prompt>" --output-format stream-json`
 *   的输出翻译。
 *   契约依据：docs/AGENT-MATRIX.md T1 行（headless: `kimi --prompt` / 会话恢复 `--session <id>`）。
 * 输入：kimi 的 stdout（**逐行 JSONL**，runtime 切好行）；stderr 的收尾提示行（会话 id，见下）。
 * 输出：TransportEvent[]。
 * 禁止事项：
 *   1. 在这里 spawn 进程 —— 纯函数，进程生命周期归 runtime.ts；
 *   2. 把纯文本硬说成「结构化输出」—— text 兼容面只吐文本，那是显式降级路径。
 *
 * ============ Kimi Code 2.9.0 真机调研（task_063 / task_217_01，2026-10-26 / 2026-12-05）============
 *   - `--yolo` 与 `--prompt` 互斥；prompt 模式自带工具执行，不再传 `--yolo`；
 *   - `--work-dir` 已废弃；runtime 将 `SpawnOptions.cwd` 传给进程 spawn，无需额外旗标；
 *   - stderr 尾行仍是 `To resume this session: kimi -r <id>`，id 为 `session_<uuid>`；
 *   - `--session <id>` resume 正常，id 原样透传。
 *
 * ============ 2.9.0 stream-json 契约（task_217_01 K2 实测，固定 fixture）============
 *   stdout 三行（真实形状，见 __fixtures__/task-217-01/kimi-stream-json-2.9.0.jsonl）：
 *     {"role":"meta","type":"system.version","version":"2.9.0"}
 *     {"role":"assistant","content":"<回答文本>"}
 *     {"role":"meta","type":"session.resume_hint","session_id":"session_<uuid>",
 *      "command":"kimi -r session_<uuid>","content":"To resume this session: kimi -r session_<uuid>"}
 *   归一口径（**按实测形状，不按 claude 事件猜**）：
 *     - `role=meta,type=system.version` → 忽略（只作版本诊断；不伪造 message / session）；
 *     - `role=assistant,content=<字符串>` → 一条 message；
 *     - `role=meta,type=session.resume_hint,session_id=<id>` → 一条 session（id 原样透传）；
 *     - 非 JSON 行 / 未知形状 → 静默跳过（协议演进留口）。
 *   why 特别小心 resume_hint 行：它**自带 content 字段**（"To resume this session: …"），
 *     那是续接提示、不是 agent 说的话 —— 把它当对话文本上送就是撒谎（也会重复上送）。
 *
 * ============ 1.52 时代考古：会话 id 从哪里拿（task_055，2026-10-25，kimi 1.48.0）============
 *   当时 stream-json 不带会话 id，会话 id 只在 stderr 收尾提示行里；
 *   2.9.0 起会话 id 也进了 stdout 事件（session.resume_hint.session_id）。
 *   故：stderr 收尾提示行的解析**保留**（text 兼容面与旧版本仍靠它），
 *   stdout 侧另认 2.9.0 的 resume_hint 事件。
 *
 * ============ 普通 worker 的默认档位（task_217_02_02）============
 *   普通 `createKimiAdapter()` **默认**走真实 2.9.0 的 `--output-format stream-json`
 *   （此前是整段纯文本）：文本模式只能拿最终一段文字，机器事件/会话 id 都在 stream-json 里。
 *   旧 text 兼容面（`parseKimiOutput` + `streamJson: false`）保留，
 *   但**默认执行面必须 jsonl** —— 兼容函数留着，不当默认。
 *
 * @since v3.8（task_023）；v3.31（task_055）stderr 收割会话 id；
 * task_217_02_02 普通 worker 默认升级为 stream-json。
 */

import {
  asArray,
  asRecord,
  asString,
  tryParseJson,
  type CliAdapter,
  type SpawnOptions,
  type TransportEvent,
} from '../transport';

/**
 * 解析 kimi 的**旧 text / 整段 JSON** 输出（兼容面；默认执行面已不用它）。
 * why 还认 JSON：kimi 在某些配置下会吐 JSON（结构化弱但不是没有）——
 *   认得就按 JSON 解，解不出就交回 runtime 的「整段当文本」兜底。
 */
export function parseKimiOutput(text: string): readonly TransportEvent[] {
  const doc = tryParseJson(text);
  if (!doc) return [];

  const events: TransportEvent[] = [];

  // 会话 id（各版本字段名不一样，都认一遍）。
  const sessionId =
    asString(doc.session_id) ?? asString(doc.sessionId) ?? asString(doc.session) ?? null;
  if (sessionId) events.push({ type: 'session', sessionId });

  // 文本：常见的几种字段名。
  const direct =
    asString(doc.text) ??
    asString(doc.output) ??
    asString(doc.response) ??
    asString(doc.result) ??
    asString(doc.message);
  if (direct) {
    events.push({ type: 'message', text: direct });
    return events;
  }

  // 消息数组形态。
  for (const raw of asArray(doc.messages)) {
    const item = asRecord(raw);
    if (!item) continue;
    const itemText = asString(item.text) ?? asString(item.content);
    if (itemText) events.push({ type: 'message', text: itemText });
  }

  return events;
}

/** kimi stderr 收尾提示行的会话 id（2.x 带 session_ 前缀，1.52 时代为裸 uuid）。 */
const KIMI_RESUME_HINT_RE =
  /To resume this session:\s*kimi\s+\S+\s+((?:session_)?[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})/;

/**
 * 解析 kimi 的 stderr 行：只认收尾提示行里的会话 id，其余（日志噪声）静默跳过。
 * 契约：只产出 session 事件（stderr 不是对话内容，runtime 也只收 session —— 双保险）。
 */
export function parseKimiStderrLine(line: string): readonly TransportEvent[] {
  const match = KIMI_RESUME_HINT_RE.exec(line);
  return match ? [{ type: 'session', sessionId: match[1] }] : [];
}

/**
 * 解析一行 kimi stream-json（2.9.0 实测形状 + 旧版 Atlas 副驾的 content block 形态）。
 *
 * 口径（逐条对应真实 fixture）：
 *   - 会话 id：`session_id` / `sessionId` 原样透传（2.9.0 在 meta/session.resume_hint 里给）；
 *   - `role=assistant` 的字符串 content → 一条 message；
 *   - `role=assistant` 的 content 数组 → text 块产 message，工具块产 tool_use / tool_result；
 *   - 顶层 `type=tool_call|tool_use|tool_result` 的事件 → 按实际字段归一（不仿造别家私有字段）；
 *   - `role=meta`（system.version / session.resume_hint 等）→ **只**可能产出 session，
 *     绝不把它的 content（续接提示文本）当对话文本上送；
 *   - 非 JSON 行 / 未知形状 → 静默跳过。
 */
export function parseKimiStreamJsonLine(line: string): readonly TransportEvent[] {
  const doc = tryParseJson(line);
  if (!doc) return [];
  const events: TransportEvent[] = [];

  // 会话 id 原样透传（不解释、不改写 —— 各家 session id 语义不同，传输层不归一）。
  const sessionId = asString(doc.session_id) ?? asString(doc.sessionId) ?? null;
  if (sessionId) events.push({ type: 'session', sessionId });

  const role = asString(doc.role);
  const type = asString(doc.type) ?? '';

  // 顶层工具事件（2.9.0 与旧版 Atlas 副驾都可能出现）。
  events.push(...parseKimiToolEvent(doc, type));

  // 对话正文：只有 assistant 角色才产出 message。
  // why 严格按 role 判：meta 行的 content 是「续接提示」这类元信息，不是 agent 说的话。
  const content = doc.content;
  if (role === 'assistant') {
    if (typeof content === 'string') {
      if (content.length > 0) events.push({ type: 'message', text: content });
    } else {
      for (const raw of asArray(content)) {
        const item = asRecord(raw);
        if (!item) continue;
        const itemType = asString(item.type) ?? '';
        if (itemType === 'text') {
          const text = asString(item.text);
          if (text) events.push({ type: 'message', text });
        } else {
          events.push(...parseKimiToolEvent(item, itemType));
        }
      }
    }
  } else if (role === null) {
    // role 缺失（旧版容错）：沿用旧口径 —— 字符串 content 不上送，数组块照旧归一。
    for (const raw of asArray(content)) {
      const item = asRecord(raw);
      if (!item) continue;
      const itemType = asString(item.type) ?? '';
      if (itemType === 'text') {
        const text = asString(item.text);
        if (text) events.push({ type: 'message', text });
      } else {
        events.push(...parseKimiToolEvent(item, itemType));
      }
    }
  }

  return events;
}

/**
 * 把一条（顶层或 content 块）事件归一成工具事件。
 * why 认两种输出：content block 形态与顶层 `tool_*` 形态，统一进公共 TransportEvent 词表。
 */
function parseKimiToolEvent(item: Record<string, unknown>, fallbackType: string): readonly TransportEvent[] {
  const events: TransportEvent[] = [];
  const itemType = asString(item.type) ?? fallbackType;
  const name = asString(item.tool_name) ?? asString(item.toolName) ?? asString(item.tool) ?? asString(item.name);
  const id = asString(item.tool_call_id) ?? asString(item.toolUseId) ?? asString(item.id) ?? undefined;
  if (name && /tool[_-]?(?:call|use)/i.test(itemType)) {
    events.push({ type: 'tool_use', tool: name, input: item.arguments ?? item.input, ...(id ? { id } : {}) });
    return events;
  }
  if (/tool[_-]?result/i.test(itemType) || asString(item.role) === 'tool') {
    const text = asString(item.text) ?? asString(item.content)
      ?? (item.content === undefined ? undefined : JSON.stringify(item.content));
    events.push({ type: 'tool_result', ...(name ? { tool: name } : {}), ...(text ? { text } : {}), ...(id ? { id } : {}) });
  }
  return events;
}

export interface KimiAdapterOptions {
  /** 旧配置兼容：2.x prompt 模式不可与 --yolo 同用，adapter 忽略此值。 */
  readonly yolo?: boolean;
  /** 旧配置兼容：工作目录由 SpawnOptions.cwd 传递，此值不再生成 CLI 参数。 */
  readonly workDir?: string;
  /** 追加的环境变量。 */
  readonly env?: Readonly<Record<string, string>>;
  /** Atlas 副驾首发使用工具白名单 agent；续发时 CLI 会话已保存该 profile。 */
  readonly agentFile?: string;
  /**
   * 输出档位（@since task_217_02_02）：
   *   - 缺省 / true → 真实 2.9.0 stream-json（`--output-format stream-json`，jsonl 逐行解析）；
   *   - 显式 false   → 旧 text 兼容面（整段纯文本，jsonl 解析不适用）。
   */
  readonly streamJson?: boolean;
}

/** 造 Kimi adapter。 */
export function createKimiAdapter(options: KimiAdapterOptions = {}): CliAdapter {
  // 缺省即 stream-json（task_217_02_02：普通 worker 已升级为真实 2.9.0 机器事件面）。
  const useStreamJson = options.streamJson !== false;
  return {
    kind: 'kimi',
    binary: 'kimi',
    outputMode: useStreamJson ? 'jsonl' : 'text',
    buildArgs(prompt: string, spawnOptions: SpawnOptions = {}): readonly string[] {
      const args: string[] = [];
      // 角色级模型绑定（@since task_254_02）：kimi 的模型旗标是 `--model <model>`（短旗标 `-m`）。
      // 位置：**旗标先于位置参数**（prompt / session 参数之前）—— 与各家既有参数顺序一致。
      // 没有绑定（null / 缺省）⇒ **一个旗标都不加**，argv 与绑定功能落地前逐字相同。
      const model = spawnOptions.model;
      if (model) args.push('--model', model);
      // 会话 id 原样透传：kimi 的语义是「resume 那个 session」。
      const sessionId = spawnOptions.sessionId;
      if (sessionId) args.push('--session', sessionId);
      else if (options.agentFile) args.push('--agent-file', options.agentFile);
      if (useStreamJson) args.push('--output-format', 'stream-json');
      args.push('--prompt', prompt);
      return args;
    },
    parseLine: useStreamJson ? parseKimiStreamJsonLine : parseKimiOutput,
    parseStderrLine: parseKimiStderrLine,
    async prepare(spawnOptions: SpawnOptions): Promise<SpawnOptions> {
      if (!options.env) return spawnOptions;
      return { ...spawnOptions, env: { ...options.env, ...(spawnOptions.env ?? {}) } };
    },
  };
}

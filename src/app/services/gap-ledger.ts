/**
 * 文件职责：缺口账本（gap ledger）的纯逻辑 —— 把一次「被拒的 MCP / 界面命令」脱敏成可落盘的事件，
 *   以及把事件流聚合成 Top N。依据：Every《Agent-native Architectures》——「别猜需求，看 agent 在哪失败」。
 * 输入：调用方给的被拒事实（哪一面 / 哪件工具或命令 / 错误码 / 入参 / 时间）；落盘后读回的事件行。
 * 输出：只含元数据的事件（GapEvent）；聚合结果（GapLedgerEntry / GapLedgerSummary）。
 * 禁止事项：
 *   1. 记正文 —— prompt / message / brief / persona / 密钥一类字段永远不进账本（只记「有这个字段」）；
 *   2. 碰 fs —— 落盘在 persistence/gap-ledger-node.ts；
 *   3. 读失败回空结果 —— 坏行必须抛错（由读口如实报不可用）；
 *   4. 猜实例归属 —— 入参没给 instance_id 就记 null。
 */

export type GapSurface = 'mcp' | 'hud';

/** 每个键保留的最近样例数。 */
export const GAP_LEDGER_SAMPLES_PER_KEY = 3;
/** summary 缺省返回条数。 */
export const GAP_LEDGER_DEFAULT_LIMIT = 10;
/** summary 返回条数上限。 */
export const GAP_LEDGER_MAX_LIMIT = 50;

const IDENT_MAX_CODE_POINTS = 64;
const VALUE_MAX_CODE_POINTS = 80;
const KEY_MAX_CODE_POINTS = 40;
const SHAPE_MAX_CODE_POINTS = 200;
const IDENT_PATTERN = /[^A-Za-z0-9_.:-]/g;
const KEY_PATTERN = /[^A-Za-z0-9_.]/g;
const INSTANCE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
/** 值可以原样进账本的入参名（都是标识 / 枚举 / 小整数一类，不是正文）；其余字段只进「形状」。 */
const VALUE_ALLOWLIST: ReadonlySet<string> = new Set([
  'character_id',
  'target_character_id',
  'mission_id',
  'parent_id',
  'task_id',
  'session_id',
  'instance_id',
  'driver',
  'origin',
  'decision',
  'priority',
  'kind',
  'action',
  'mode',
  'wip_limit',
  'limit',
  'timeout_ms',
  'idle_timeout_ms',
  'wait_timeout_sec',
  // 驼峰那一份：MCP 对外参数方言已统一为 camelCase（mcp-interface-layering-r1）——
  //   账本要认得「入参原样进账」的那些键，否则拒收事实里最有用的一格（是哪个 id 被拒）会退化成形状。
  'characterId',
  'targetCharacterId',
  'missionId',
  'parentId',
  'taskId',
  'sessionId',
  'instanceId',
  'wipLimit',
  'timeoutMs',
  'idleTimeoutMs',
]);

export type GapArgValue = string | number | boolean | null;

/** 调用方给的一次被拒事实（未脱敏 —— args 里可能有正文，必须先过 sanitizeGapRejection）。 */
export interface GapRejectionInput {
  readonly surface: GapSurface;
  /** MCP：工具名（未知工具 = 请求里写的名字）；HUD：命令类型（如 mission.confirm）。 */
  readonly tool: string;
  /** 错误码：MCP 附录 A 的码 / 未知工具 unknown_tool / core 的拒绝码。 */
  readonly code: string;
  /** 发生时间（epoch 毫秒）；缺省由落盘层补。 */
  readonly at?: number;
  /** 入参（原样给，脱敏在这里做）。 */
  readonly args?: Readonly<Record<string, unknown>>;
  /** 显式给出的实例 id；没给就 null（不猜）。 */
  readonly instanceId?: string | null;
}

/** 脱敏后的事件（= 账本文件的一行）。 */
export interface GapEvent {
  readonly at: number;
  readonly surface: GapSurface;
  readonly tool: string;
  readonly code: string;
  readonly instance_id: string | null;
  /** 关键参数形状：入参名排序列表（只有名字，没有值）。 */
  readonly shape: string;
  /** 白名单字段的值（非白名单字段不出现）。 */
  readonly args: Readonly<Record<string, GapArgValue>>;
}

export interface GapSample {
  readonly at: number;
  readonly instance_id: string | null;
  readonly args: Readonly<Record<string, GapArgValue>>;
}

export interface GapLedgerEntry {
  /** surface|tool|code|shape */
  readonly key: string;
  readonly surface: GapSurface;
  readonly tool: string;
  readonly code: string;
  readonly shape: string;
  readonly count: number;
  readonly first_seen_at: number;
  readonly last_seen_at: number;
  readonly samples: readonly GapSample[];
}

export interface GapLedgerFileFacts {
  readonly events: number;
  readonly bytes: number;
  /** 文件最后一行没有换行收尾（进程在写入中途被杀）—— 读口跳过它并如实标出。 */
  readonly truncated_tail: boolean;
}

export interface GapLedgerSummary {
  readonly generated_at: number;
  readonly file: GapLedgerFileFacts;
  readonly total_keys: number;
  readonly entries: readonly GapLedgerEntry[];
  /** 最近一次写失败的原因（进程生命周期内；null = 没有写失败过）。 */
  readonly last_write_error: string | null;
}

export interface GapRecordResult {
  readonly ok: boolean;
  readonly error: string | null;
}

/** 聚合结果（= 副驾摘要里的 gap_ledger 段；写失败事实由落盘层补）。 */
export type GapLedgerAggregate = Omit<GapLedgerSummary, 'last_write_error'>;

export interface GapSummaryOptions {
  /** 文件事实（事件总数 / 字节 / 末行是否被截断）；由读口给出，聚合层不自算。 */
  readonly file?: GapLedgerFileFacts;
  readonly limit?: number;
  /** 只看这个实例的（instance_id 为 null 的事件两侧都算）；缺省 = 不按实例过滤。 */
  readonly instanceId?: string | null;
  readonly now?: number;
}

export interface GapLedger {
  /** 记一次被拒；**不抛错**（写失败如实返回，并留在 summary().last_write_error）。 */
  record(rejection: GapRejectionInput): GapRecordResult;
  /** 聚合 Top N；读失败抛 GapLedgerReadError（绝不吞成「没有缺口」）。 */
  summary(options?: GapSummaryOptions): GapLedgerSummary;
}

export class GapLedgerReadError extends Error {
  /** 坏行的行号（1 起；0 = 整个文件读不了）。 */
  readonly line: number;

  constructor(message: string, line: number) {
    super(message);
    this.name = 'GapLedgerReadError';
    this.line = line;
  }
}

export function gapCodePointLength(text: string): number {
  return [...text].length;
}

function clip(text: string, maxCodePoints: number): string {
  const chars = [...text];
  return chars.length > maxCodePoints ? chars.slice(0, maxCodePoints).join('') : text;
}

function sanitizeIdent(raw: string, fallback: string): string {
  const trimmed = String(raw ?? '')
    .trim()
    .slice(0, IDENT_MAX_CODE_POINTS * 4)
    .replace(IDENT_PATTERN, '_')
    .trim();
  return trimmed.length === 0 ? fallback : clip(trimmed, IDENT_MAX_CODE_POINTS);
}

function sanitizeInstanceId(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return INSTANCE_ID_PATTERN.test(trimmed) ? trimmed : null;
}

function sanitizeArgs(
  args: Readonly<Record<string, unknown>> | undefined
): Pick<GapEvent, 'args' | 'shape'> {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return { args: {}, shape: '' };
  const keys = Object.keys(args).sort();
  const argsOut: Record<string, GapArgValue> = {};
  for (const key of keys) {
    if (!VALUE_ALLOWLIST.has(key)) continue;
    const value = args[key];
    if (value === null) {
      argsOut[key] = null;
    } else if (typeof value === 'number' && Number.isFinite(value)) {
      argsOut[key] = value;
    } else if (typeof value === 'boolean') {
      argsOut[key] = value;
    } else if (typeof value === 'string') {
      const trimmed = value.trim();
      // 像正文的值（带空白 / 控制字符，或超过 80 码点）不记 —— 标识不会长成这样。
      if (trimmed.length === 0 || (gapCodePointLength(trimmed) <= VALUE_MAX_CODE_POINTS && !/[\s\p{C}]/u.test(trimmed))) {
        argsOut[key] = trimmed;
      }
    }
  }
  let shape = keys.map((key) => clip(key.replace(KEY_PATTERN, '_'), KEY_MAX_CODE_POINTS)).join(',');
  if (gapCodePointLength(shape) > SHAPE_MAX_CODE_POINTS) {
    shape = `${clip(shape, SHAPE_MAX_CODE_POINTS - 1)}…`;
  }
  return { args: argsOut, shape };
}

/** 脱敏：调用方的原始入参 → 可落盘事件（白名单之外的字段只留名字）。 */
export function sanitizeGapRejection(input: GapRejectionInput): GapEvent {
  const { args, shape } = sanitizeArgs(input.args);
  const instanceFromArgs = typeof args.instance_id === 'string' ? args.instance_id : null;
  return {
    at: typeof input.at === 'number' && Number.isFinite(input.at) ? input.at : Date.now(),
    surface: input.surface === 'hud' ? 'hud' : 'mcp',
    tool: sanitizeIdent(input.tool, '<unknown>'),
    code: sanitizeIdent(input.code, 'unknown'),
    instance_id: sanitizeInstanceId(input.instanceId ?? instanceFromArgs),
    shape,
    args,
  };
}

export function serializeGapEvent(event: GapEvent): string {
  return `${JSON.stringify(event)}\n`;
}

export interface GapParseResult {
  readonly events: readonly GapEvent[];
  readonly truncatedTail: boolean;
}

function isGapEvent(value: unknown): value is GapEvent {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const candidate = value as Record<string, unknown>;
  return typeof candidate.at === 'number'
    && Number.isFinite(candidate.at)
    && (candidate.surface === 'mcp' || candidate.surface === 'hud')
    && typeof candidate.tool === 'string'
    && typeof candidate.code === 'string'
    && (candidate.instance_id === null || typeof candidate.instance_id === 'string')
    && typeof candidate.shape === 'string'
    && !!candidate.args
    && typeof candidate.args === 'object'
    && !Array.isArray(candidate.args);
}

/**
 * 解析账本全文。末行没有换行收尾 = 写入中途被杀 ⇒ 跳过并标 truncatedTail；
 * 其余任何坏行（空行 / 不是 JSON / 形状不对）一律抛 GapLedgerReadError —— 不吞。
 */
export function parseGapLedgerText(text: string): GapParseResult {
  if (text.length === 0) return { events: [], truncatedTail: false };
  const truncatedTail = !text.endsWith('\n');
  const lines = text.split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  const complete = truncatedTail ? lines.slice(0, -1) : lines;
  const events: GapEvent[] = [];
  complete.forEach((line, index) => {
    if (line.trim().length === 0) {
      throw new GapLedgerReadError(`缺口账本第 ${index + 1} 行是空行（只允许一行一条事件）`, index + 1);
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch (error) {
      throw new GapLedgerReadError(
        `缺口账本第 ${index + 1} 行不是合法 JSON：${error instanceof Error ? error.message : String(error)}`,
        index + 1
      );
    }
    if (!isGapEvent(parsed)) {
      throw new GapLedgerReadError(`缺口账本第 ${index + 1} 行形状不合法`, index + 1);
    }
    events.push(parsed);
  });
  return { events, truncatedTail };
}

export function gapLedgerKey(event: Pick<GapEvent, 'surface' | 'tool' | 'code' | 'shape'>): string {
  return `${event.surface}|${event.tool}|${event.code}|${event.shape}`;
}

/** 聚合：按「面 + 工具/命令 + 错误码 + 关键参数形状」计数，取 Top N（count → last_seen_at → key）。 */
export function aggregateGapEvents(
  events: readonly GapEvent[],
  options: GapSummaryOptions = {}
): GapLedgerAggregate {
  const rawLimit = options.limit ?? GAP_LEDGER_DEFAULT_LIMIT;
  const limit = Number.isInteger(rawLimit) && rawLimit > 0
    ? Math.min(rawLimit, GAP_LEDGER_MAX_LIMIT)
    : GAP_LEDGER_DEFAULT_LIMIT;
  const scoped = options.instanceId === undefined || options.instanceId === null
    ? events
    : events.filter((event) => event.instance_id === null || event.instance_id === options.instanceId);
  const groups = new Map<string, GapEvent[]>();
  for (const event of scoped) {
    const key = gapLedgerKey(event);
    const bucket = groups.get(key);
    if (bucket) bucket.push(event);
    else groups.set(key, [event]);
  }
  const entries: GapLedgerEntry[] = [];
  for (const [key, bucket] of groups) {
    const first = bucket[0];
    const last = bucket[bucket.length - 1];
    entries.push({
      key,
      surface: first.surface,
      tool: first.tool,
      code: first.code,
      shape: first.shape,
      count: bucket.length,
      first_seen_at: first.at,
      last_seen_at: last.at,
      samples: bucket.slice(-GAP_LEDGER_SAMPLES_PER_KEY).map((event) => ({
        at: event.at,
        instance_id: event.instance_id,
        args: event.args,
      })),
    });
  }
  entries.sort((a, b) =>
    b.count - a.count
    || b.last_seen_at - a.last_seen_at
    || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  return {
    generated_at: options.now ?? Date.now(),
    file: options.file ?? { events: events.length, bytes: 0, truncated_tail: false },
    total_keys: entries.length,
    entries: entries.slice(0, limit),
  };
}

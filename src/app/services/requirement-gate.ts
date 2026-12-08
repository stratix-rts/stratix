/**
 * 文件职责：需求门账本（requirement gate ledger）的纯逻辑 —— 两道需求门（G0 需求澄清 / G6 需求对照）
 *   的裁定协议解析与裁决，以及账本事件（登记 / 裁定）的序列化、解析与折叠。
 *   背景（mission_1796617749310_16）：门过没过必须由**机制**记账与把关，不能靠 agent 自觉 ——
 *   问初的判断由 agent 做，「门过没过」由这里裁决、由账本留痕。
 * 输入：问初写在交付里的围栏代码块（```requirement-clarify / ```requirement-match）所在的 resultText；
 *   调用方给的登记 / 裁定事实；落盘后读回的事件行。
 * 输出：解析后的澄清单（RequirementClarifyVerdict）/ 对照单（RequirementMatchVerdict）；
 *   裁决（RequirementGateDecision）；账本现状（RequirementGateState）与账本（RequirementGateLedger）。
 * 禁止事项：
 *   1. 碰 fs —— 落盘在 persistence/requirement-gate-node.ts（append 由调用方注入）；
 *   2. 存原始交付文本 —— 账本只存清洗后的 questions / gaps（每条有码点上限，超长截断）；
 *   3. 写失败外抛 —— append 抛错时内存状态照常更新，失败原因留在 lastWriteError()；
 *   4. 读失败回空结果 —— 坏行由 parseRequirementGateText 如实计数，
 *      整个文件读不了由读口抛 RequirementGateReadError；
 *   5. 把解析不了当通过 —— 交付里没有可解析的块一律 malformed（门只认显式的通过）。
 *
 * @since mission_1796617749310_16 R1
 */

/** 需求门的两种：G0 开工前澄清（requirement-clarify）/ G6 交付后对照（requirement-match）。 */
export type RequirementGateKind = 'requirement-clarify' | 'requirement-match';

/**
 * 门的状态：open（已登记、还没有裁定）/ awaiting_answers（澄清有待答问题）/
 * rejected（对照被打回）/ malformed（交付无法解析）/ passed（通过）。
 */
export type RequirementGateStatus = 'open' | 'awaiting_answers' | 'rejected' | 'malformed' | 'passed';

export const REQUIREMENT_GATE_KINDS: readonly RequirementGateKind[] = ['requirement-clarify', 'requirement-match'];

const REQUIREMENT_GATE_STATUSES: readonly RequirementGateStatus[] = [
  'open',
  'awaiting_answers',
  'rejected',
  'malformed',
  'passed',
];

/** checklist / questions / items 各自的条数上限。 */
export const MAX_REQUIREMENT_GATE_ITEMS = 20;
/** 单条文字的码点上限。 */
export const MAX_REQUIREMENT_GATE_TEXT = 400;
/** 检查点备注的码点上限（与 stratix_mission_checkpoint 同口径）。 */
export const MAX_REQUIREMENT_GATE_NOTE = 500;
/** 裁定代码块的码点上限。 */
export const MAX_REQUIREMENT_GATE_BLOCK = 20_000;

const MISSION_ID_MAX_CODE_POINTS = 128;
const ITEM_ID_PATTERN = /^[A-Za-z0-9_.:-]{1,32}$/;

export interface RequirementClarifyVerdict {
  readonly version: 1;
  readonly gate: 'requirement-clarify';
  readonly restatement: string;
  readonly checklist: readonly { readonly id: string; readonly question: string; readonly evidence: string }[];
  readonly questions: readonly { readonly id: string; readonly ask: string; readonly to: string }[];
}

export interface RequirementMatchVerdict {
  readonly version: 1;
  readonly gate: 'requirement-match';
  readonly items: readonly {
    readonly id: string;
    readonly verdict: 'pass' | 'fail';
    readonly evidence: string;
    readonly expected: string;
    readonly actual: string;
  }[];
  readonly conclusion: 'pass' | 'reject';
  readonly gaps: readonly string[];
}

export type RequirementGateDecision = {
  readonly status: 'passed' | 'awaiting_answers' | 'rejected' | 'malformed';
  readonly questions: readonly string[];
  readonly gaps: readonly string[];
  readonly checkpointNote: string | null;
};

export type RequirementGateEvent =
  | {
      readonly type: 'register';
      readonly at: number;
      readonly missionId: string;
      readonly kind: RequirementGateKind;
      readonly parentMissionId: string | null;
      readonly instanceId: string | null;
    }
  | {
      readonly type: 'verdict';
      readonly at: number;
      readonly missionId: string;
      readonly status: RequirementGateStatus;
      readonly questions: readonly string[];
      readonly gaps: readonly string[];
      readonly taskId: string | null;
    };

export interface RequirementGateState {
  readonly missionId: string;
  readonly kind: RequirementGateKind;
  readonly parentMissionId: string | null;
  readonly instanceId: string | null;
  readonly status: RequirementGateStatus;
  readonly questions: readonly string[];
  readonly gaps: readonly string[];
  readonly verdictCount: number;
  readonly lastTaskId: string | null;
  readonly registeredAt: number;
  readonly updatedAt: number | null;
}

export interface RequirementGateRegistration {
  readonly missionId: string;
  readonly kind: RequirementGateKind;
  readonly parentMissionId?: string | null;
  readonly instanceId?: string | null;
}

export interface RequirementGateVerdictInput {
  readonly missionId: string;
  readonly taskId: string | null;
  readonly resultText: string;
}

export interface RequirementGateLedger {
  /** 同 id 已登记且 kind / parent 一致 ⇒ 幂等返回现状；不一致 ⇒ 返回 null（冲突）。 */
  register(input: RequirementGateRegistration): RequirementGateState | null;
  get(missionId: string): RequirementGateState | null;
  /** status 不是 passed 的门，按 registeredAt 升序。 */
  listOpen(): readonly RequirementGateState[];
  /** 未登记的 mission ⇒ null；已登记 ⇒ 记一条裁定事件并返回新状态（最近一次裁定为准）。 */
  recordVerdict(input: RequirementGateVerdictInput): RequirementGateState | null;
  lastWriteError(): string | null;
}

export interface RequirementGateParseResult {
  readonly events: readonly RequirementGateEvent[];
  readonly malformedLines: number;
}

export class RequirementGateReadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RequirementGateReadError';
  }
}

export function isRequirementGateKind(value: unknown): value is RequirementGateKind {
  return (REQUIREMENT_GATE_KINDS as readonly unknown[]).includes(value);
}

function isRequirementGateStatus(value: unknown): value is RequirementGateStatus {
  return (REQUIREMENT_GATE_STATUSES as readonly unknown[]).includes(value);
}

/** 码点数（不是 UTF-16 单元数 —— emoji 一类增补平面字符算 1 个）。 */
function requirementGateCodePointLength(text: string): number {
  return [...text].length;
}

function clipCodePoints(text: string, maxCodePoints: number): string {
  const chars = [...text];
  return chars.length > maxCodePoints ? chars.slice(0, maxCodePoints).join('') : text;
}

function asObject(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** 去掉首尾的空行（只含空白的行也算空行）。 */
function stripBlankLines(block: string): string {
  return block.replace(/^(?:[ \t]*\n)+/, '').replace(/(?:\n[ \t]*)+$/, '');
}

/**
 * 在 resultText 里找围栏代码块：起始行（行首允许 ≤3 个空格）三个及以上反引号 + 恰好等于 gate 的
 * info string（去首尾空白、转小写后比较）；结束行是同样数量或更多反引号的行。取**最后一个**这样的块。
 * 找不到这样的块、或块正文超过 MAX_REQUIREMENT_GATE_BLOCK 码点 ⇒ null。
 */
export function parseRequirementGateBlock(text: string, gate: RequirementGateKind): string | null {
  const lines = text.split(/\r?\n/);
  const openPattern = new RegExp(`^ {0,3}(\`{3,})[ \\t]*${escapeRegExp(gate)}[ \\t]*$`, 'i');
  // undefined = 一个这样的块都没有；null = 最后一个块超长。
  let last: string | null | undefined;
  for (let index = 0; index < lines.length; index += 1) {
    const open = openPattern.exec(lines[index]);
    if (!open) continue;
    const closePattern = new RegExp(`^ {0,3}\`{${open[1].length},}[ \\t]*$`);
    let end = index + 1;
    while (end < lines.length && !closePattern.test(lines[end])) end += 1;
    // 没有结束行 = 这个围栏一直开到文末：仍是「最后一个块」（正文多半是残的，后面解析会判 malformed），
    // 不退回前一个完整的块 —— 交付被截断时拿旧的裁定放行，正是这道门要防的事。
    const body = stripBlankLines(lines.slice(index + 1, end).join('\n'));
    last = requirementGateCodePointLength(body) > MAX_REQUIREMENT_GATE_BLOCK ? null : body;
    index = end;
  }
  return last === undefined ? null : last;
}

/**
 * 文字清洗：必须是字符串，trim 后按码点截到 max；结果为空 ⇒ 缺省（undefined）。
 */
function cleanGateText(value: unknown, max: number = MAX_REQUIREMENT_GATE_TEXT): string | undefined {
  if (typeof value !== 'string') return undefined;
  const clipped = clipCodePoints(value.trim(), max);
  return clipped.length === 0 ? undefined : clipped;
}

/** 可空字符串：非字符串 / 空白串一律 null，其余 trim 后保留。 */
function optionalString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

/**
 * 解析一列条目的 id：符合 ^[A-Za-z0-9_.:-]{1,32}$ 且不重复的原样保留；其余按序号（在数组里的位置，1 起）
 * 重生成 q1、q2…，避开已被占用的 id —— id 是人回答问题时引用的键，撞了就分不清答的是哪一条。
 */
function resolveItemIds(rawItems: readonly unknown[]): string[] {
  const reserved = new Set<string>();
  const explicit: (string | null)[] = rawItems.map((raw) => {
    const item = asObject(raw);
    const id = item && typeof item.id === 'string' && ITEM_ID_PATTERN.test(item.id) ? item.id : null;
    if (id === null || reserved.has(id)) return null;
    reserved.add(id);
    return id;
  });
  return explicit.map((id, index) => {
    if (id !== null) return id;
    let serial = index + 1;
    while (reserved.has(`q${serial}`)) serial += 1;
    const generated = `q${serial}`;
    reserved.add(generated);
    return generated;
  });
}

/** 块正文 → JSON 对象：解析失败 / 顶层不是对象 / version 不是 1 / gate 对不上 ⇒ null。 */
function parseGateBody(text: string, gate: RequirementGateKind): Record<string, unknown> | null {
  const block = parseRequirementGateBlock(text, gate);
  if (block === null) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(block);
  } catch {
    return null;
  }
  const body = asObject(parsed);
  if (!body) return null;
  // version 缺省按 1；gate 缺省可 —— 出现了就必须对得上。
  if (body.version !== undefined && body.version !== 1) return null;
  if (body.gate !== undefined && body.gate !== gate) return null;
  return body;
}

/** 澄清单：restatement 必须非空；checklist 必须是数组且至少 1 条有效项（question 非空）。 */
export function parseRequirementClarifyVerdict(text: string): RequirementClarifyVerdict | null {
  const body = parseGateBody(text, 'requirement-clarify');
  if (!body) return null;
  const restatement = cleanGateText(body.restatement);
  if (restatement === undefined) return null;
  if (!Array.isArray(body.checklist)) return null;

  const rawChecklist = body.checklist as readonly unknown[];
  const checklistIds = resolveItemIds(rawChecklist);
  const checklist: { id: string; question: string; evidence: string }[] = [];
  rawChecklist.forEach((raw, index) => {
    if (checklist.length >= MAX_REQUIREMENT_GATE_ITEMS) return;
    const item = asObject(raw);
    if (!item) return;
    const question = cleanGateText(item.question);
    if (question === undefined) return;
    checklist.push({ id: checklistIds[index], question, evidence: cleanGateText(item.evidence) ?? '' });
  });
  if (checklist.length === 0) return null;

  const rawQuestions = Array.isArray(body.questions) ? (body.questions as readonly unknown[]) : [];
  const questionIds = resolveItemIds(rawQuestions);
  const questions: { id: string; ask: string; to: string }[] = [];
  rawQuestions.forEach((raw, index) => {
    if (questions.length >= MAX_REQUIREMENT_GATE_ITEMS) return;
    const item = asObject(raw);
    if (!item) return;
    const ask = cleanGateText(item.ask);
    if (ask === undefined) return;
    questions.push({ id: questionIds[index], ask, to: cleanGateText(item.to) ?? 'owner' });
  });

  return { version: 1, gate: 'requirement-clarify', restatement, checklist, questions };
}

/** 对照单：items 必须是数组且至少 1 条有效项（verdict 是 pass / fail）；conclusion 必须是 pass / reject。 */
export function parseRequirementMatchVerdict(text: string): RequirementMatchVerdict | null {
  const body = parseGateBody(text, 'requirement-match');
  if (!body) return null;
  if (body.conclusion !== 'pass' && body.conclusion !== 'reject') return null;
  if (!Array.isArray(body.items)) return null;

  const rawItems = body.items as readonly unknown[];
  const itemIds = resolveItemIds(rawItems);
  const items: { id: string; verdict: 'pass' | 'fail'; evidence: string; expected: string; actual: string }[] = [];
  rawItems.forEach((raw, index) => {
    if (items.length >= MAX_REQUIREMENT_GATE_ITEMS) return;
    const item = asObject(raw);
    if (!item) return;
    if (item.verdict !== 'pass' && item.verdict !== 'fail') return;
    items.push({
      id: itemIds[index],
      verdict: item.verdict,
      evidence: cleanGateText(item.evidence) ?? '',
      expected: cleanGateText(item.expected) ?? '',
      actual: cleanGateText(item.actual) ?? '',
    });
  });
  if (items.length === 0) return null;

  const gaps: string[] = [];
  if (Array.isArray(body.gaps)) {
    for (const raw of body.gaps as readonly unknown[]) {
      const gap = cleanGateText(raw);
      if (gap !== undefined && gaps.length < MAX_REQUIREMENT_GATE_ITEMS) gaps.push(gap);
    }
  }

  return { version: 1, gate: 'requirement-match', items, conclusion: body.conclusion, gaps };
}

/** 一条 fail 项的差距文案。 */
function matchItemGap(item: RequirementMatchVerdict['items'][number]): string {
  if (item.expected === '' && item.actual === '') {
    // 期望 / 实际都没写：退而用证据，仍没有就说「未写明差距」（不编）。
    return `[${item.id}] ${item.evidence === '' ? '未写明差距' : item.evidence}`;
  }
  const evidence = item.evidence === '' ? '' : `（证据：${item.evidence}）`;
  return `[${item.id}] 期望「${item.expected}」实际「${item.actual}」${evidence}`;
}

function clipNote(note: string): string {
  return clipCodePoints(note, MAX_REQUIREMENT_GATE_NOTE);
}

function dedupe(values: readonly string[]): string[] {
  return values.filter((value, index) => values.indexOf(value) === index);
}

const CLARIFY_MALFORMED_NOTE =
  '[需求门·G0 需求澄清] 交付里没有可解析的需求澄清单（需要 ```requirement-clarify 代码块）';
const MATCH_MALFORMED_NOTE =
  '[需求门·G6 需求对照] 交付里没有可解析的需求对照单（需要 ```requirement-match 代码块）';
const PASS_WITH_FAIL_GAP = '结论写 pass，但有条目判 fail，按打回处理';
const REJECT_WITHOUT_GAP = '打回但未写明差距';

/**
 * 裁决：把问初的交付文本变成门过没过。
 * - requirement-clarify：没有可解析的澄清单 ⇒ malformed；有问题 ⇒ awaiting_answers；没问题 ⇒ passed。
 * - requirement-match：没有可解析的对照单 ⇒ malformed；conclusion pass 且无 fail 项 ⇒ passed；其余 ⇒ rejected。
 * checkpointNote 最后按码点截到 MAX_REQUIREMENT_GATE_NOTE；gaps 最多保留前 MAX_REQUIREMENT_GATE_ITEMS 条。
 */
export function decideRequirementGate(kind: RequirementGateKind, resultText: string): RequirementGateDecision {
  if (kind === 'requirement-clarify') {
    const verdict = parseRequirementClarifyVerdict(resultText);
    if (!verdict) {
      return { status: 'malformed', questions: [], gaps: [], checkpointNote: clipNote(CLARIFY_MALFORMED_NOTE) };
    }
    if (verdict.questions.length === 0) {
      return { status: 'passed', questions: [], gaps: [], checkpointNote: null };
    }
    const questions = verdict.questions.map((question) => `「${question.id}：${question.ask}（问 ${question.to}）」`);
    return {
      status: 'awaiting_answers',
      questions,
      gaps: [],
      checkpointNote: clipNote(`[需求门·G0 待答] ${questions.join('；')}`),
    };
  }

  if (kind === 'requirement-match') {
    const verdict = parseRequirementMatchVerdict(resultText);
    if (!verdict) {
      return { status: 'malformed', questions: [], gaps: [], checkpointNote: clipNote(MATCH_MALFORMED_NOTE) };
    }
    const itemGaps = verdict.items.filter((item) => item.verdict === 'fail').map(matchItemGap);
    if (verdict.conclusion === 'pass' && itemGaps.length === 0) {
      return { status: 'passed', questions: [], gaps: [], checkpointNote: null };
    }
    let gaps: string[];
    if (verdict.conclusion === 'pass') {
      // 嘴上说 pass、条目却判了 fail：按打回处理，不替问初圆场。
      gaps = [...itemGaps, PASS_WITH_FAIL_GAP];
    } else {
      gaps = dedupe([...itemGaps, ...verdict.gaps]);
      if (gaps.length === 0) gaps = [REJECT_WITHOUT_GAP];
    }
    gaps = gaps.slice(0, MAX_REQUIREMENT_GATE_ITEMS);
    return {
      status: 'rejected',
      questions: [],
      gaps,
      checkpointNote: clipNote(`[需求门·G6 打回] ${gaps.join('；')}`),
    };
  }

  return { status: 'malformed', questions: [], gaps: [], checkpointNote: clipNote(`[需求门] 未知的需求门类型：${String(kind)}`) };
}

export function serializeRequirementGateEvent(event: RequirementGateEvent): string {
  return `${JSON.stringify(event)}\n`;
}

function isFiniteTime(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === 'string';
}

function isStringArray(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

/** 一行 JSON → 事件；形状不合法 ⇒ null（算坏行）。 */
function parseRequirementGateEvent(value: unknown): RequirementGateEvent | null {
  const candidate = asObject(value);
  if (!candidate) return null;
  if (!isFiniteTime(candidate.at)) return null;
  if (typeof candidate.missionId !== 'string' || candidate.missionId.trim().length === 0) return null;
  if (candidate.type === 'register') {
    if (!isRequirementGateKind(candidate.kind)) return null;
    if (!isNullableString(candidate.parentMissionId) || !isNullableString(candidate.instanceId)) return null;
    return {
      type: 'register',
      at: candidate.at,
      missionId: candidate.missionId,
      kind: candidate.kind,
      parentMissionId: candidate.parentMissionId,
      instanceId: candidate.instanceId,
    };
  }
  if (candidate.type === 'verdict') {
    if (!isRequirementGateStatus(candidate.status)) return null;
    if (!isStringArray(candidate.questions) || !isStringArray(candidate.gaps)) return null;
    if (!isNullableString(candidate.taskId)) return null;
    return {
      type: 'verdict',
      at: candidate.at,
      missionId: candidate.missionId,
      status: candidate.status,
      questions: [...candidate.questions],
      gaps: [...candidate.gaps],
      taskId: candidate.taskId,
    };
  }
  return null;
}

/**
 * 解析账本全文：逐行解析，空行跳过，坏行（不是 JSON / 事件形状不合法）跳过并计入 malformedLines。
 * 与缺口账本不同：这里不抛错 —— 需求门账本里一条坏行不该让整个进程起不来，
 * 坏了多少行如实报给调用方。
 */
export function parseRequirementGateText(text: string): RequirementGateParseResult {
  const events: RequirementGateEvent[] = [];
  let malformedLines = 0;
  if (text.length === 0) return { events, malformedLines };
  const lines = text.split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  for (const line of lines) {
    if (line.trim().length === 0) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      malformedLines += 1;
      continue;
    }
    const event = parseRequirementGateEvent(parsed);
    if (!event) {
      malformedLines += 1;
      continue;
    }
    events.push(event);
  }
  return { events, malformedLines };
}

/**
 * 折叠：register 建状态（status: open）；verdict 只作用于已登记的 id（未登记的孤儿事件忽略），
 * 覆盖 status / questions / gaps / lastTaskId / updatedAt，verdictCount +1 —— 最近一次裁定为准。
 */
export function foldRequirementGateEvents(
  events: readonly RequirementGateEvent[]
): ReadonlyMap<string, RequirementGateState> {
  const states = new Map<string, RequirementGateState>();
  for (const event of events) {
    if (event.type === 'register') {
      // 同 id 的第二条登记不重置现状（账本的 register 是幂等的，文件里出现两条只可能是外部写入）。
      if (states.has(event.missionId)) continue;
      states.set(event.missionId, {
        missionId: event.missionId,
        kind: event.kind,
        parentMissionId: event.parentMissionId,
        instanceId: event.instanceId,
        status: 'open',
        questions: [],
        gaps: [],
        verdictCount: 0,
        lastTaskId: null,
        registeredAt: event.at,
        updatedAt: null,
      });
      continue;
    }
    const current = states.get(event.missionId);
    if (!current) continue;
    states.set(event.missionId, {
      ...current,
      status: event.status,
      questions: [...event.questions],
      gaps: [...event.gaps],
      verdictCount: current.verdictCount + 1,
      lastTaskId: event.taskId,
      updatedAt: event.at,
    });
  }
  return states;
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * 账本（纯逻辑）：append 由调用方注入；append 抛错不向外抛 —— 内存状态照常更新，
 * lastWriteError() 返回错误信息（下次写成功后清空）。账本里不存原始交付文本。
 */
export function createRequirementGateLedger(options: {
  readonly now?: () => number;
  readonly append: (line: string) => void;
  readonly initialEvents?: readonly RequirementGateEvent[];
}): RequirementGateLedger {
  const now = options.now ?? ((): number => Date.now());
  const states = new Map(foldRequirementGateEvents(options.initialEvents ?? []));
  let lastWriteError: string | null = null;

  const append = (event: RequirementGateEvent): void => {
    try {
      options.append(serializeRequirementGateEvent(event));
      lastWriteError = null;
    } catch (error) {
      lastWriteError = describeError(error);
    }
  };

  return {
    register(input: RequirementGateRegistration): RequirementGateState | null {
      const missionId = typeof input.missionId === 'string' ? input.missionId.trim() : '';
      if (missionId.length === 0 || requirementGateCodePointLength(missionId) > MISSION_ID_MAX_CODE_POINTS) return null;
      if (!isRequirementGateKind(input.kind)) return null;
      const parentMissionId = optionalString(input.parentMissionId);
      const instanceId = optionalString(input.instanceId);
      const existing = states.get(missionId);
      if (existing) {
        return existing.kind === input.kind && existing.parentMissionId === parentMissionId ? existing : null;
      }
      const at = now();
      const state: RequirementGateState = {
        missionId,
        kind: input.kind,
        parentMissionId,
        instanceId,
        status: 'open',
        questions: [],
        gaps: [],
        verdictCount: 0,
        lastTaskId: null,
        registeredAt: at,
        updatedAt: null,
      };
      append({ type: 'register', at, missionId, kind: input.kind, parentMissionId, instanceId });
      states.set(missionId, state);
      return state;
    },

    get(missionId: string): RequirementGateState | null {
      return states.get(missionId) ?? null;
    },

    listOpen(): readonly RequirementGateState[] {
      return [...states.values()]
        .filter((state) => state.status !== 'passed')
        .sort((a, b) => a.registeredAt - b.registeredAt);
    },

    recordVerdict(input: RequirementGateVerdictInput): RequirementGateState | null {
      const current = states.get(input.missionId);
      if (!current) return null;
      const decision = decideRequirementGate(current.kind, input.resultText);
      const at = now();
      const taskId = optionalString(input.taskId);
      append({
        type: 'verdict',
        at,
        missionId: current.missionId,
        status: decision.status,
        questions: [...decision.questions],
        gaps: [...decision.gaps],
        taskId,
      });
      const next: RequirementGateState = {
        ...current,
        status: decision.status,
        questions: [...decision.questions],
        gaps: [...decision.gaps],
        verdictCount: current.verdictCount + 1,
        lastTaskId: taskId,
        updatedAt: at,
      };
      states.set(current.missionId, next);
      return next;
    },

    lastWriteError(): string | null {
      return lastWriteError;
    },
  };
}

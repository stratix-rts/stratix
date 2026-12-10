/**
 * 文件职责：**任务账本投影的纯模型**（SAC 域一 L1，PLATFORM-DESIGN §2）—— 三件事：
 *   ① `renderLedgerTask`：一条任务行 → 一个 md 文件的全文（固定段落、机器可切、grep 友好；
 *      纯函数：同输入同输出、零 IO）；
 *   ② `ledgerTaskRowFromRecord`：现有 character_tasks 持久化行（结构子集）→ 投影输入行
 *      （LedgerTaskRow）的映射 —— 引擎接线（storage）与救场 CLI 共用同一份，哈希比对才同源；
 *   ③ md 契约的纯操作件：`## notes` 段的提取 / 追加、成品文件合成（正文 + notes）、
 *      投影文件名安全化 —— rebuild 保 notes / note 追加 / verify 比对三方都认它。
 * 输入：LedgerTaskRow（渲染）/ 结构化任务行记录（映射）/ md 文本（notes 操作）。
 * 输出：md 全文字符串 / 投影输入行 / 变换后的 md 文本。
 * 禁止事项：
 *   1. **任何 import** —— 本文件是 core 纯模块（LAW-2 零 IO），同时也是救场 CLI
 *      （scripts/stratix-ledger.mjs）经 node 类型剥离直接加载的唯一渲染真相：
 *      加一条相对 import（无扩展名）CLI 就挂，加一条 node 内置依赖 CLI 就不再是纯映射；
 *   2. 在这里做 IO / 摸时钟 / 生成随机数 —— updatedAt 由调用方给，notes 的时刻戳由 CLI 盖；
 *   3. 改 md 段落顺序或字段名 —— 固定段落是「机器可切」的合同：第一行标题带 taskId
 *      （`grep -l <taskId> ledger/tasks/` 一发命中），`- phase:` 等 key: value 行是 list 的解析面；
 *   4. 编造缺字段 —— 字段不存在渲染 `—`（对 schema v20 的 goal 列 / v21 的 link 列
 *      tolerant 的同一纪律）。
 *
 * ============ 为什么 trail 从任务行自身派生（而不是读会话事件）============
 * session_events 有按副本容量滚动归档的清理（session-event-archive 会删行）——拿它当 trail
 * 来源，sync 当时渲染与 rebuild 当时渲染就会因「行已被归档」而漂移，verify 永远不收敛。
 * 任务行自带的 claim / pipeline / 终态是**权威库自己的轨迹字段**（SAC A1/B04 落库口径），
 * 不被归档、rebuild 只读库就能逐字节复现 —— 账本的「漂移可校验」优先于轨迹的「丰富」。
 *
 * @since SAC L1（域一：SQLite 权威 + md 投影 + CLI 救场口；合同
 *        designs-2026-12-09/sac/specs/L1-ledger-projection.md）。
 */

// ============================================================================
// 常量（导出供单测断言，别在测试里抄一遍数值）
// ============================================================================

/** 标题 / goalText 单行渲染的码点上限（超出截断加省略号 —— md 行不折行，机器可切的前提）。 */
export const LEDGER_LINE_TEXT_MAX_LEN = 80;

/** trail 摘要行数上限（合同：最近 3 轮 —— 超出时保留**最新** 3 条，`recent trail` 的语义）。 */
export const LEDGER_TRAIL_MAX_LINES = 3;

/** trail 单行的码点上限（err 摘要来源是自由文本，必须掐头）。 */
export const LEDGER_TRAIL_LINE_MAX_LEN = 120;

/** notes 段标题行（人工救场备注；rebuild 保留已存在文件的这一段）。 */
export const LEDGER_NOTES_HEADING = '## notes';

/** 重建哨兵文件名（rebuild 开始时落、成功收尾时撤；中断可重跑）。 */
export const LEDGER_REBUILD_SENTINEL = '.rebuilding';

/** 缺字段占位（合同：字段不存在就渲染 —）。 */
const MISSING_PLACEHOLDER = '—';

/** 空标题占位（prompt 理论上非空 —— 落库守卫保证；防御性兜底不编造）。 */
const MISSING_TITLE = '（无标题）';

// ============================================================================
// 渲染输入行（合同面）
// ============================================================================

/**
 * 投影输入行（合同 §交付一）：只读，从现有任务行映射而来。
 * 可选字段缺省 = 该项渲染 `—`（E15 的 goal 列在 v20 之前本就不存在，tolerant 是常态不是例外）。
 */
export interface LedgerTaskRow {
  readonly id: string;
  readonly title: string;
  /** 现有任务相位（character_tasks.status 词表），原样渲染、不改词表。 */
  readonly phase: string;
  readonly pool?: string;
  /**
   * 合同原文写 `number`；现场词表（MissionPriority）是 `P0`–`P3` 字符串（TEXT 列）。
   * 渲染只认「调用方给什么渲染什么」——放宽成 `number | string` 原样出，不做数值换算
   * （P1 → 1 是编造第二套口径）。真实来源见 ledgerTaskRowFromRecord。
   */
  readonly priority?: number | string;
  readonly dependsOn?: readonly string[];
  readonly specPath?: string;
  readonly reportPath?: string;
  readonly goalText?: string;
  readonly goalPhase?: string;
  /** 轨迹摘要行（最新 LEDGER_TRAIL_MAX_LINES 条；映射层从任务行自身派生，见文件头）。 */
  readonly trail?: readonly string[];
  /** 最后更新时刻（epoch ms）→ 渲染成 ISO。 */
  readonly updatedAt: number;
}

/**
 * 映射的输入：character_tasks 持久化行的**结构子集**（PersistedTaskRecord 的形状子集 +
 * 拉取式任务字段）。
 *
 * why 是结构子集而不是 import PersistedTaskRecord：本文件零 import（见文件头禁止事项 1），
 *   结构兼容即可注入 —— DAO 行、CLI 的裸 SQL 行 coerced 结果都天然满足。
 */
export interface LedgerTaskSourceRecord {
  readonly id: string;
  readonly prompt: string;
  readonly status: string;
  readonly createdAt: number;
  readonly startedAt?: number | null;
  readonly endedAt?: number | null;
  readonly priority?: number | string;
  /** 池提示（SAC A1）：多池逗号连接成一个 pool 值渲染。 */
  readonly poolHint?: readonly string[];
  /** 认领记录（SAC A1）：trail 的认领行来源。 */
  readonly claim?: {
    readonly workerId: string;
    readonly epoch: number;
    readonly expiredAt?: number;
  };
  /** 流水线细分阶段（SAC A1/B04）：trail 的阶段行来源。 */
  readonly pipeline?: {
    readonly stage: string;
    readonly attempts: number;
    readonly lastError?: string;
    readonly commit?: string;
  };
  /** E15 的目标字段（v20 之前不存在）：给了就渲染，缺省 `—`。 */
  readonly goalText?: string;
  readonly goalPhase?: string;
  /**
   * E16 的工作链记录（v21 之前不存在）：给了就派生 trail 的链行，缺省无行。
   * 形状是 TaskLinkRecord 的结构子集（本文件零 import，见文件头禁止事项 1）。
   */
  readonly link?: {
    readonly linkId: string;
    readonly state: string;
    readonly rounds: number;
    readonly sessionId?: string;
  };
}

// ============================================================================
// 文本工具（单行化 / 截断 —— 全部纯函数）
// ============================================================================

/** 折叠空白成单行（标题 / goalText / trail 行的 md 行纪律：一行就是一行）。 */
/** 掐首行（行内文本纪律：标题 / err= 只认第一行，堆栈与详情不挤进单行输出）。 */
function firstLineOf(text: string): string {
  return text.split(/\r?\n/, 1)[0] ?? '';
}

function toSingleLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/** 单行截断（码点上限；超出加省略号）。空串原样返回。 */
function truncateLine(text: string, maxLen: number): string {
  if (text.length <= maxLen) return text;
  return `${text.slice(0, maxLen)}…`;
}

/** 渲染用的单行规整：先单行化再截断。 */
function fitLine(text: string, maxLen: number = LEDGER_LINE_TEXT_MAX_LEN): string {
  return truncateLine(toSingleLine(text), maxLen);
}

/** 缺省占位：空值 / 空串都算缺（空串字段与不存在字段同渲染，比对口径才稳定）。 */
function orMissing(value: string | number | undefined | null): string {
  if (value === undefined || value === null) return MISSING_PLACEHOLDER;
  const text = String(value);
  return text.length > 0 ? text : MISSING_PLACEHOLDER;
}

/** epoch ms → ISO 8601；非法时刻兜底原值字符串（不抛 —— 投影渲染绝不炸主路径）。 */
function toIso(epochMs: number): string {
  const date = new Date(epochMs);
  return Number.isNaN(date.getTime()) ? String(epochMs) : date.toISOString();
}

// ============================================================================
// 渲染（交付一）
// ============================================================================

/**
 * 一条任务行 → md 全文（纯函数，固定段落，结尾恒一个换行）。
 *
 * 段落合同（机器可切）：
 *   第 1 行   `# <taskId> <title>`   —— grep 命中面
 *   第 2 行   `- phase: <phase>`
 *   第 3 行   `- pool: <pool|—>  priority: <n|—>`   （两个字段一行，两空格分隔）
 *   第 4 行   `- depends_on: <逗号分隔|—>`
 *   第 5 行   `- spec: <路径|—>  report: <路径|—>`
 *   第 6 行   `- goal: <goalPhase|—> <goalText 首行|—>`
 *   第 7 行   `- updated_at: <ISO>`
 *   第 8 行   `## recent trail`
 *   随后      最新 ≤3 条 `- …` 摘要行；没有轨迹时一条 `- （无）`（合同：没有写「（无）」）
 */
export function renderLedgerTask(row: LedgerTaskRow): string {
  const title = row.title.trim().length > 0 ? fitLine(row.title) : MISSING_TITLE;
  const pool = orMissing(row.pool);
  const priority = orMissing(row.priority);
  const dependsOn =
    row.dependsOn && row.dependsOn.length > 0
      ? row.dependsOn.map((dep) => toSingleLine(dep)).filter((dep) => dep.length > 0).join(', ')
      : '';
  const goalPhase = orMissing(row.goalPhase);
  const goalText = row.goalText === undefined ? '' : fitLine(row.goalText);
  const lines: string[] = [
    `# ${row.id} ${title}`,
    `- phase: ${orMissing(row.phase)}`,
    `- pool: ${pool}  priority: ${priority}`,
    `- depends_on: ${dependsOn || MISSING_PLACEHOLDER}`,
    `- spec: ${orMissing(row.specPath)}  report: ${orMissing(row.reportPath)}`,
    `- goal: ${goalPhase} ${goalText || MISSING_PLACEHOLDER}`,
    `- updated_at: ${toIso(row.updatedAt)}`,
    '## recent trail',
  ];
  // 「recent」语义：超过上限时保留**最新**的 3 条（派生序即时间序，见 ledgerTaskRowFromRecord）
  // —— E16 起每任务可有 4 类轨迹行（认领/阶段/链/结局），掐头的应是「最旧」。
  const trail = (row.trail ?? [])
    .map((line) => toSingleLine(line))
    .filter((line) => line.length > 0)
    .slice(-LEDGER_TRAIL_MAX_LINES);
  if (trail.length === 0) {
    lines.push('- （无）');
  } else {
    for (const line of trail) lines.push(`- ${truncateLine(line, LEDGER_TRAIL_LINE_MAX_LEN)}`);
  }
  return `${lines.join('\n')}\n`;
}

// ============================================================================
// 映射（现有任务行 → 投影输入行；引擎接线与 CLI 共用）
// ============================================================================

/** 终态词表（与 character_tasks 的 CHECK 六态一致；DAO 是权威，这里只判「要不要 outcome 行」）。 */
const TERMINAL_STATUSES: ReadonlySet<string> = new Set(['completed', 'failed', 'cancelled']);

/** 标题：指令**首行** + 截断（任务的「人读名」现场没有独立列 —— 指令首行就是标题；整段不进标题，`list` 的单行输出靠它）。 */
function titleOf(record: LedgerTaskSourceRecord): string {
  const firstLine = firstLineOf(record.prompt);
  const title = fitLine(firstLine);
  return title.length > 0 ? title : MISSING_TITLE;
}

/** 最后触达时刻链：收尾 > 开工 > 创建（都是权威行自带的时间戳，不摸时钟）。 */
function updatedAtOf(record: LedgerTaskSourceRecord): number {
  if (record.endedAt != null) return record.endedAt;
  if (record.startedAt != null) return record.startedAt;
  return record.createdAt;
}

/** trail 的认领行（认领记录且字段可用才有 —— DAO 对 meta 只做形状粗筛，行内字段可能残缺）。 */
function trailClaimLine(claim: NonNullable<LedgerTaskSourceRecord['claim']>): string | null {
  const worker = typeof claim.workerId === 'string' ? toSingleLine(claim.workerId) : '';
  if (worker.length === 0) return null;
  const epoch = typeof claim.epoch === 'number' && Number.isFinite(claim.epoch) ? claim.epoch : '?';
  const expired = claim.expiredAt !== undefined ? ' expired' : '';
  return `claim worker=${worker} epoch=${epoch}${expired}`;
}

/** trail 的阶段行（流水线记录且 stage 可用才有；lastError 掐首行）。 */
function trailPipelineLine(pipeline: NonNullable<LedgerTaskSourceRecord['pipeline']>): string | null {
  const stage = typeof pipeline.stage === 'string' ? toSingleLine(pipeline.stage) : '';
  if (stage.length === 0) return null;
  const attempts =
    typeof pipeline.attempts === 'number' && Number.isFinite(pipeline.attempts) ? pipeline.attempts : '?';
  let line = `stage=${stage} attempts=${attempts}`;
  if (pipeline.commit !== undefined && pipeline.commit.length > 0) line += ` commit=${pipeline.commit}`;
  if (pipeline.lastError !== undefined && pipeline.lastError.length > 0) {
    line += ` err=${toSingleLine(firstLineOf(pipeline.lastError))}`;
  }
  return line;
}

/** trail 的链行（SAC E16）：链在档才有；linkId / state 都可用才渲染（DAO 形状粗筛纪律同上）。 */
function trailLinkLine(link: NonNullable<LedgerTaskSourceRecord['link']>): string | null {
  const linkId = typeof link.linkId === 'string' ? toSingleLine(link.linkId) : '';
  const state = typeof link.state === 'string' ? toSingleLine(link.state) : '';
  if (linkId.length === 0 || state.length === 0) return null;
  const rounds =
    typeof link.rounds === 'number' && Number.isFinite(link.rounds) ? link.rounds : '?';
  let line = `link ${linkId} state=${state} rounds=${rounds}`;
  if (link.sessionId !== undefined && link.sessionId.length > 0) {
    line += ` session=${toSingleLine(link.sessionId)}`;
  }
  return line;
}

/** trail 的结局行（终态才有；时刻用收尾时间戳）。 */
function trailOutcomeLine(record: LedgerTaskSourceRecord): string | null {
  if (!TERMINAL_STATUSES.has(record.status)) return null;
  const at = record.endedAt != null ? toIso(record.endedAt) : 'unknown-time';
  return `outcome ${record.status} at=${at}`;
}

/**
 * 现有任务行 → 投影输入行（纯函数）。trail 从行自带的 claim / pipeline / link / 终态派生
 * （按认领 → 阶段 → 链 → 结局的时间语义排；理由见文件头「为什么 trail 从任务行自身派生」）。
 * specPath / reportPath / dependsOn 现场没有对应列（spec 全文在 task_meta、报告在消息表），
 * 恒缺省 → 渲染 `—`；等后续域真有了来源再补映射，不提前编路径。
 */
export function ledgerTaskRowFromRecord(record: LedgerTaskSourceRecord): LedgerTaskRow {
  const trail: string[] = [];
  const claimLine = record.claim ? trailClaimLine(record.claim) : null;
  if (claimLine) trail.push(claimLine);
  const stageLine = record.pipeline ? trailPipelineLine(record.pipeline) : null;
  if (stageLine) trail.push(stageLine);
  const linkLine = record.link ? trailLinkLine(record.link) : null;
  if (linkLine) trail.push(linkLine);
  const outcome = trailOutcomeLine(record);
  if (outcome) trail.push(outcome);
  return {
    id: record.id,
    title: titleOf(record),
    phase: record.status,
    ...(record.poolHint && record.poolHint.length > 0 ? { pool: record.poolHint.join(', ') } : {}),
    ...(record.priority !== undefined ? { priority: record.priority } : {}),
    ...(record.goalText !== undefined ? { goalText: record.goalText } : {}),
    ...(record.goalPhase !== undefined ? { goalPhase: record.goalPhase } : {}),
    ...(trail.length > 0 ? { trail } : {}),
    updatedAt: updatedAtOf(record),
  };
}

// ============================================================================
// 文件名与 md 契约操作件（service / CLI 共用）
// ============================================================================

/**
 * 投影文件名：`<taskId>.md`，taskId 里文件系统不安全的字符替换成 `_`。
 * 内容第一行标题仍带原 taskId —— grep 命中不靠文件名，安全化只为落盘不炸。
 */
export function ledgerTaskFileName(taskId: string): string {
  return `${taskId.replace(/[^A-Za-z0-9._-]/g, '_')}.md`;
}

/** 投影在 ledger 目录下的相对路径（`tasks/<file>`）。 */
export function ledgerTaskRelPath(taskId: string): string {
  return `tasks/${ledgerTaskFileName(taskId)}`;
}

/**
 * `## notes` 标题行的**行首锚定**定位（SAC FIX6 · L1-M4）：返回第一次以整行出现的标题的
 * 下标（允许行尾空白；允许前面有缩进空白的行**不算** —— 渲染正文里任何自由文本字段
 * （标题首行 / trail 的 err=）都可能含 `## notes` 字面量，只有「行首 + 整行」才是段标题）；
 * 没有该段返回 -1。extract / append 共用这一个判定，双向不漂移。
 */
export function findLedgerNotesHeading(content: string): number {
  const re = /^[ \t]*## notes[ \t]*$/gm;
  const matched = re.exec(content);
  return matched === null ? -1 : matched.index;
}

/**
 * 从 md 全文提取 `## notes` 段（含标题行、去掉尾部换行）；没有该段返回 null。
 * notes 按契约是文件的**最后一段**（note 追加即 EOF 追加），提取 = 从标题行到文件尾。
 * 标题必须行首锚定（findLedgerNotesHeading）：正文里含 `## notes` 字面量（标题 / err
 * 的自由文本）不冒充段标题 —— 否则每次重渲染都会把正文当成 notes 段越拼越大，
 * verify 永久漂移（SAC FIX6 · L1-M4 的往返不变式）。
 */
export function extractLedgerNotes(content: string): string | null {
  const marker = findLedgerNotesHeading(content);
  if (marker < 0) return null;
  return content.slice(marker).replace(/\n+$/, '');
}

/**
 * 成品文件合成：渲染正文 + 已有 notes 段（有的话）。
 * sync 重渲染与 rebuild 都走它 —— 人工备注是投影层资产，任何一次重渲染都不许丢。
 * 不变式：`composeLedgerFile(row, extractLedgerNotes(现有文件)) === 现有文件的正文部分不变`
 * —— verify 的期望值也由它造，三方同源。
 */
export function composeLedgerFile(row: LedgerTaskRow, notes: string | null): string {
  const body = renderLedgerTask(row);
  return notes ? `${body}${notes}\n` : body;
}

/**
 * 往 md 全文追加一条人工备注（纯变换）：有 notes 段 → 追加到段尾（EOF）；
 * 没有 → 先补 `## notes` 标题行。备注行先单行化（多行文本压成一行 —— notes 也是机器可切面）。
 * 「有没有段」与 extract 用同一个行首锚定判定（findLedgerNotesHeading）：正文里含
 * `## notes` 字面量时不得把正文当段（否则备注会接在正文后面、标题行永远补不上）。
 */
export function appendLedgerNote(content: string, noteLine: string): string {
  const line = fitLine(noteLine, LEDGER_TRAIL_LINE_MAX_LEN);
  const base = `${content.replace(/\n+$/, '')}\n`;
  const hasNotes = findLedgerNotesHeading(content) >= 0;
  return hasNotes ? `${base}- ${line}\n` : `${base}${LEDGER_NOTES_HEADING}\n- ${line}\n`;
}

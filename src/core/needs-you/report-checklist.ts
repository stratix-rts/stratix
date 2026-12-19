/**
 * 文件职责：**「无运行中任务」汇报的强制查证清单**（@since task_1797645452082_19）——
 *   「无运行中任务」这句话不许凭空说：汇报的生成层必须同时拿到两份**机器查证**清单 ——
 *   ① agent list 快照（本机在跑的 agent 进程清单）；
 *   ② 子进程枚举（Stratix 侧执行进程的清单，**排除 `pgrep -f` 自匹配**）。
 *   缺任一清单 ⇒ **拒绝产出该汇报**（只回拒绝回执 + 补救命令，不给正文）。
 *   查证清单**命令化**：一条命令一次产出两份清单（分段标记），跑完把 stdout 喂回来即可。
 *
 * 证据（为什么做）：listening/2026-12-19.md §2.1（对 #118565）—— 主会话未查 agent list、
 *   也未查子进程就报「nothing is running」；运行态失联（名册说没人跑、机器上进程还活着）
 *   只能靠机器查证发现，说法不算数。
 *
 * 分层（与 needs-you 同层：纯函数、零 IO）：
 *   - 本模块**只判定与拼装**：解析查证输出、排除自匹配、决定放行还是拒绝、拼出汇报正文；
 *   - **跑命令**不在本模块（core 铁律：零 IO，见 docs/ARCH-LAWS-STATIC-SCAN.md LAW-2）——
 *     命令以**字符串常量**的形式交出去（{@link buildReportChecklistCommand}），由调用方在
 *     宿主里执行，再把 stdout 喂回 {@link parseReportChecklist}；
 *   - 「agent list 快照」这一份的口径 = 本机在跑的 agent CLI 进程；「子进程枚举」这一份的口径
 *     = 本机在跑的 Stratix 侧执行进程。模式可由调用方覆盖（{@link ReportChecklistCommandOptions}），
 *     但**两份清单都必须有**这条闸不变。
 *
 * 「查过了」与「没有」是两件事（为什么单列 checked）：
 *   清单里 0 条 = 查过、确实没有；清单这一节压根不在 = 没查。两者混同 ⇒ 「没查」会被读成
 *   「没有」⇒ 正是本单要堵的那句谎报。故每节带 `checked`：`false` ⇒ 缺这份清单 ⇒ 拒绝产出汇报。
 *   同理，枚举工具不可用（pgrep 不在）算 `checked=false` —— 查不了就是查不了，不冒充「没有」。
 *
 * `pgrep -f` 自匹配（为什么要专门排除）：
 *   `pgrep -af <模式>` 按**命令行全文**匹配模式串；发起枚举的那个 shell 的命令行里带着模式串
 *   （命令正文就在命令行里）⇒ shell 自己命中自己 ⇒ 清单里凭空多出「有东西在跑」。
 *   排除口径只有一份（本文件 {@link excludePgrepSelfMatches}）：命令行含枚举命令自身字面片段的行、
 *   以及 pid 等于发起方 pid 的行，一律丢掉。命令本身**不做**过滤（why：口径单一事实源在本文件；
 *   命令是交给人贴的原料，解析层才是判据），报告里嵌的永远是解析后的清单。
 *
 * 禁止事项：
 *   1. 在本模块里 spawn / 读文件 / 跑命令 —— core 零 IO；
 *   2. 缺清单时**照样给正文**（哪怕正文写「大概没有」）—— 缺任一清单 ⇒ 拒绝产出；
 *   3. 把「查过且 0 条」说成「没查」或反过来（checked 是唯一判据）；
 *   4. 编造条目 —— 条目只能是查证输出里的原文行（去掉空行 / 空清单标记 / 自匹配行）。
 *
 * @since task_1797645452082_19
 */

/* ------------------------------------------------------------------ *
 * 常量：口径
 * ------------------------------------------------------------------ */

/** 两份查证清单的键。 */
export type ReportChecklistKey = 'agent_list' | 'subprocesses';

/** 两份查证清单的键（穷举）。 */
export const REPORT_CHECKLIST_KEYS: readonly ReportChecklistKey[] = Object.freeze([
  'agent_list',
  'subprocesses',
]);

/**
 * 分段标记（查证输出里靠它切两段）—— 缺一节 = 缺一份清单 ⇒ 拒绝产出汇报。
 *
 * why 用固定字面量而不是分隔符：贴回来的是**给人看**的原文，标记要一眼认得出是哪一份清单。
 */
export const REPORT_CHECKLIST_MARKERS: Readonly<Record<ReportChecklistKey, string>> = Object.freeze({
  agent_list: '=== agent list ===',
  subprocesses: '=== subprocesses ===',
});

/** 「这一节查过、且一条都没有」的占位行（命令在枚举为空时打印它）。 */
export const REPORT_CHECKLIST_EMPTY_MARKER = '(none)';

/** 「枚举工具不可用（pgrep 不在 / 起不来）」的占位行 —— 查不了，按缺清单算。 */
export const REPORT_CHECKLIST_UNAVAILABLE_MARKER = '(pgrep unavailable)';

/**
 * 枚举命令自身在命令行里的字面片段（`pgrep -af`）—— 自匹配的判据。
 *
 * why 是这一段字面量：发起枚举的 shell 的命令行里带着命令正文 ⇒ 正文里的 `pgrep -af`
 * 就在它的命令行里 ⇒ 它必然命中自己。命中这个片段的行一律丢掉。
 */
export const REPORT_CHECKLIST_PGREP_INVOCATION = 'pgrep -af';

/**
 * ① agent list 快照的缺省模式（pgrep -f 的 ERE）：本机在跑的 agent CLI 进程。
 *
 * 口径 = 「命令行里出现这些 CLI 名的进程」—— 谁还在跑，机器说了算，不采信模型自述。
 */
export const REPORT_CHECKLIST_AGENT_PATTERN = 'claude|codex|dsh|openclaw|qwen-code|gemini|aider|copilot|kimi';

/**
 * ② 子进程枚举的缺省模式（pgrep -f 的 ERE）：本机在跑的 Stratix 侧执行进程。
 *
 * 口径 = 主会话这一侧的子进程那一族（service / worker / 任务执行体）。
 */
export const REPORT_CHECKLIST_SUBPROCESS_PATTERN = 'stratix|task-engine';

/* ------------------------------------------------------------------ *
 * 形状
 * ------------------------------------------------------------------ */

/** 一份查证清单里的一节（① agent list 快照 或 ② 子进程枚举）。 */
export interface ReportChecklistSection {
  /**
   * 这一节**查过了没有**：
   *   - true = 查过了（哪怕 0 条 —— 「查过且没有」是事实）；
   *   - false = 没查 / 查不了（输出里没有这一节，或枚举工具不可用）⇒ 缺这份清单。
   */
  readonly checked: boolean;
  /**
   * 条目原文（`<pid> <命令行>` 逐行；已排除空行、空清单标记与 `pgrep -f` 自匹配行）。
   * `checked=false` 时恒为空数组。
   */
  readonly entries: readonly string[];
}

/** 两份查证清单（汇报的强制附件）。 */
export interface ReportChecklist {
  /** ① agent list 快照。 */
  readonly agentList: ReportChecklistSection;
  /** ② 子进程枚举。 */
  readonly subprocesses: ReportChecklistSection;
}

/** 自匹配排除的判据。 */
export interface PgrepSelfMatchOptions {
  /** 发起枚举的那个 shell 的 pid（`$$`）；命令行首列等于它的行是自匹配，丢掉。 */
  readonly selfPid?: number | null;
  /** 枚举命令自身的字面片段（缺省 {@link REPORT_CHECKLIST_PGREP_INVOCATION}）；含它的行丢掉。 */
  readonly invocation?: string | null;
}

/** 查证输出的解析选项。 */
export interface ReportChecklistParseOptions {
  /** 分段标记覆盖（缺省用 {@link REPORT_CHECKLIST_MARKERS}）。 */
  readonly markers?: Partial<Record<ReportChecklistKey, string>> | null;
  /** 自匹配排除的判据（缺省：invocation 用缺省值、不看 selfPid）。 */
  readonly selfMatch?: PgrepSelfMatchOptions | null;
}

/** 查证命令的拼装选项。 */
export interface ReportChecklistCommandOptions {
  /** ① agent list 快照的模式（pgrep -f 的 ERE）；缺省 {@link REPORT_CHECKLIST_AGENT_PATTERN}。 */
  readonly agentPattern?: string | null;
  /** ② 子进程枚举的模式；缺省 {@link REPORT_CHECKLIST_SUBPROCESS_PATTERN}。 */
  readonly subprocessPattern?: string | null;
}

/** 汇报生成的入参。 */
export interface NoRunningTasksReportInput {
  /** 查证命令的 stdout（原始文本）—— 与 `checklist` 二选一；两者都给时以 `checklist` 为准。 */
  readonly checklistOutput?: string | null;
  /** 已解析好的两份清单（调用方自己跑命令、自己解析过）。 */
  readonly checklist?: ReportChecklist | null;
  /** 可选时钟（毫秒时间戳）；缺省 Date.now()（与 buildNeedsYouSummary 同一口径）。 */
  readonly now?: number | null;
}

/** 一份产出的汇报。 */
export interface NoRunningTasksReport {
  /**
   * 汇报的结论：
   *   - `no_running_tasks` = 两份清单都查过且都为空 —— 这才是「无运行中任务」；
   *   - `running_detected` = 清单里查出了还在跑的进程 —— **不报**「无运行中任务」（正文写明）。
   */
  readonly claim: 'no_running_tasks' | 'running_detected';
  /** 两份查证清单（汇报的强制附件，已排除自匹配行）。 */
  readonly checklist: ReportChecklist;
  /** 人读正文（两份清单内嵌其中）。 */
  readonly text: string;
  /** 产出时刻（= 入参 now，缺省 Date.now()）。 */
  readonly generatedAt: number;
}

/** 放行：两份清单齐备，汇报已产出。 */
export interface NoRunningTasksReportAccepted {
  readonly ok: true;
  readonly report: NoRunningTasksReport;
}

/** 拒绝：缺任一清单 ⇒ 不产出汇报。 */
export interface NoRunningTasksReportRejected {
  readonly ok: false;
  readonly reason: 'checklist_incomplete';
  /** 缺哪几份清单（按 {@link REPORT_CHECKLIST_KEYS} 的次序）。 */
  readonly missing: readonly ReportChecklistKey[];
  /** 补救动作：把这条命令跑一遍，把 stdout 喂回来（齐了才产出汇报）。 */
  readonly command: string;
}

export type NoRunningTasksReportOutcome = NoRunningTasksReportAccepted | NoRunningTasksReportRejected;

/* ------------------------------------------------------------------ *
 * 小工具
 * ------------------------------------------------------------------ */

/** 非空串 ⇒ 原串（不 trim 内容）；其余 ⇒ null。 */
function textOrNull(value: string | null | undefined): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

/** 有限数 ⇒ 截断取整后的字符串；其余 ⇒ null。 */
function pidKeyOf(value: number | null | undefined): string | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  return String(Math.trunc(value));
}

/** 行的首列（pid 那一列）；空行 ⇒ 空串。 */
function firstTokenOf(line: string): string {
  const trimmed = line.trim();
  if (trimmed === '') return '';
  const space = trimmed.search(/\s/);
  return space === -1 ? trimmed : trimmed.slice(0, space);
}

/** 单引号转义（模式串要进 shell 的单引号里）。 */
function shellSingleQuote(value: string): string {
  return value.replace(/'/g, "'\\''");
}

/* ------------------------------------------------------------------ *
 * 查证命令（命令化：一条命令产出两份清单）
 * ------------------------------------------------------------------ */

/**
 * 拼一条产出两份清单的命令（一条命令 ⇒ 两份清单 ⇒ 一次贴回）。
 *
 * 产出格式（分段标记固定，便于 {@link parseReportChecklist} 切段）：
 * ```
 * === agent list ===
 * 1234 /usr/bin/claude --resume
 * === subprocesses ===
 * (none)
 * ```
 * 枚举为空 ⇒ 打印 `(none)`；枚举工具不可用 ⇒ 打印 `(pgrep unavailable)`（解析层按「查不了」算，
 * 即缺这份清单 ⇒ 拒绝产出汇报）。
 *
 * why 命令**自己不过滤**自匹配：排除口径只有一份（{@link excludePgrepSelfMatches}，解析层）；
 * 命令是交给人贴回来的原料，解析层才是判据 —— 两处各写一遍口径必然漂移。
 */
export function buildReportChecklistCommand(options: ReportChecklistCommandOptions = {}): string {
  const agentPattern = textOrNull(options.agentPattern) ?? REPORT_CHECKLIST_AGENT_PATTERN;
  const subprocessPattern = textOrNull(options.subprocessPattern) ?? REPORT_CHECKLIST_SUBPROCESS_PATTERN;
  return [
    '{',
    `  printf '%s\\n' '${REPORT_CHECKLIST_MARKERS.agent_list}'`,
    '  _stratix_report_enum() {',
    '    _stratix_report_out=$(pgrep -af "$1" 2>/dev/null); _stratix_report_st=$?',
    "    if [ \"$_stratix_report_st\" -eq 0 ]; then printf '%s\\n' \"$_stratix_report_out\"",
    `    elif [ "$_stratix_report_st" -eq 1 ]; then printf '%s\\n' '${REPORT_CHECKLIST_EMPTY_MARKER}'`,
    `    else printf '%s\\n' '${REPORT_CHECKLIST_UNAVAILABLE_MARKER}'; fi`,
    '  }',
    `  _stratix_report_enum '${shellSingleQuote(agentPattern)}'`,
    `  printf '%s\\n' '${REPORT_CHECKLIST_MARKERS.subprocesses}'`,
    `  _stratix_report_enum '${shellSingleQuote(subprocessPattern)}'`,
    '}',
  ].join('\n');
}

/* ------------------------------------------------------------------ *
 * 自匹配排除
 * ------------------------------------------------------------------ */

/**
 * 排除 `pgrep -f` 的自匹配行（纯函数）。
 *
 * 两条判据（任一命中即丢）：
 *   1. 行里含枚举命令自身的字面片段（缺省 `pgrep -af`）—— 发起枚举的 shell 的命令行带着命令
 *      正文，正文里有这段字面量 ⇒ 它必然命中自己；
 *   2. 行的首列（pid）等于发起方给的 pid（`$$`）—— 同一件事的精确判据。
 *
 * why 要专门做这一步：`pgrep -af` 按命令行全文匹配模式串，不排除发起方 ⇒ 清单里会凭空多出
 * 「有东西在跑」—— 那正是本单要防的谎报，只是换了个方向。
 */
export function excludePgrepSelfMatches(
  lines: readonly string[],
  options: PgrepSelfMatchOptions = {},
): readonly string[] {
  const invocation = textOrNull(options.invocation) ?? REPORT_CHECKLIST_PGREP_INVOCATION;
  const selfPid = pidKeyOf(options.selfPid);
  const kept: string[] = [];
  for (const line of lines) {
    if (line.includes(invocation)) continue;
    if (selfPid !== null && firstTokenOf(line) === selfPid) continue;
    kept.push(line);
  }
  return kept;
}

/* ------------------------------------------------------------------ *
 * 解析：查证输出 ⇒ 两份清单
 * ------------------------------------------------------------------ */

/**
 * 解析查证命令的 stdout ⇒ 两份清单（纯函数、零 IO）。
 *
 * 口径：
 *   - 靠分段标记切两节；**标记之前的内容一律不认**（不猜哪段是哪段）；
 *   - 标记在 ⇒ 该节 `checked = true`（哪怕 0 条）；标记不在 ⇒ `checked = false`（缺清单）；
 *   - 节内出现 `(pgrep unavailable)` ⇒ `checked = false`（查不了 ≠ 没有）；
 *   - 空行 / `(none)` 不算条目；其余每一行都是条目原文；
 *   - 条目一律过一遍 {@link excludePgrepSelfMatches}（去掉 `pgrep -f` 自匹配行）。
 */
export function parseReportChecklist(
  raw: string,
  options: ReportChecklistParseOptions = {},
): ReportChecklist {
  const markers: Record<ReportChecklistKey, string> = {
    agent_list: options.markers?.agent_list ?? REPORT_CHECKLIST_MARKERS.agent_list,
    subprocesses: options.markers?.subprocesses ?? REPORT_CHECKLIST_MARKERS.subprocesses,
  };
  const markerToKey = new Map<string, ReportChecklistKey>();
  for (const key of REPORT_CHECKLIST_KEYS) {
    const marker = textOrNull(markers[key]);
    if (marker !== null) markerToKey.set(marker, key);
  }

  const seen: Record<ReportChecklistKey, boolean> = { agent_list: false, subprocesses: false };
  const bodies: Record<ReportChecklistKey, string[]> = { agent_list: [], subprocesses: [] };
  let current: ReportChecklistKey | null = null;
  for (const line of String(raw ?? '').split(/\r?\n/)) {
    const key = markerToKey.get(line.trim());
    if (key !== undefined) {
      current = key;
      seen[key] = true;
      continue;
    }
    if (current === null) continue;
    bodies[current].push(line);
  }

  const build = (key: ReportChecklistKey): ReportChecklistSection => {
    if (!seen[key]) return { checked: false, entries: [] };
    const body = bodies[key];
    if (body.some((line) => line.trim() === REPORT_CHECKLIST_UNAVAILABLE_MARKER)) {
      return { checked: false, entries: [] };
    }
    const kept = body.filter((line) => {
      const trimmed = line.trim();
      return trimmed !== '' && trimmed !== REPORT_CHECKLIST_EMPTY_MARKER;
    });
    return { checked: true, entries: excludePgrepSelfMatches(kept, options.selfMatch ?? {}) };
  };

  return { agentList: build('agent_list'), subprocesses: build('subprocesses') };
}

/* ------------------------------------------------------------------ *
 * 汇报生成层
 * ------------------------------------------------------------------ */

/** 两份清单的人读标题。 */
const SECTION_TITLES: Readonly<Record<ReportChecklistKey, string>> = Object.freeze({
  agent_list: 'agent list 快照',
  subprocesses: '子进程枚举',
});

/**
 * 把两份清单渲染成人读正文（汇报的强制附件就嵌在这里）。
 *
 * 格式：`—— <标题>（N 条）——` + 逐条条目；空清单写「（无条目）」。
 */
export function renderReportChecklist(checklist: ReportChecklist): string {
  const section = (key: ReportChecklistKey): string => {
    const part = key === 'agent_list' ? checklist.agentList : checklist.subprocesses;
    const title = SECTION_TITLES[key];
    const head = `—— ${title}（${part.entries.length} 条）——`;
    if (part.entries.length === 0) return `${head}\n（无条目）`;
    return `${head}\n${part.entries.join('\n')}`;
  };
  return [section('agent_list'), section('subprocesses')].join('\n');
}

/**
 * 产出「无运行中任务」汇报 —— **缺任一清单就拒绝产出**（生成层的强制闸）。
 *
 * 规则：
 *   - 清单来源：入参 `checklist`（已解析）优先，否则拿 `checklistOutput` 现场解析；
 *     两者都没有 ⇒ 缺两份清单 ⇒ 拒绝。
 *   - 缺哪份（`checked=false` 或压根没有）⇒ 拒绝：回 `ok=false` + `missing` + 补救命令，
 *     **不给正文** —— 没查过不许说「无」。
 *   - 两份齐备 ⇒ 产出：清单嵌进正文；清单为空 ⇒ `claim='no_running_tasks'`；
 *     清单查出了进程 ⇒ `claim='running_detected'`，正文明写「不报『无运行中任务』」
 *     （查出了东西还说「无」，与本单要防的谎报同罪）。
 *
 * @param input 入参（清单 / 查证输出 / 可选时钟）。
 * @returns 放行（带汇报）或拒绝（带缺哪几份 + 补救命令）。
 */
export function buildNoRunningTasksReport(
  input: NoRunningTasksReportInput = {},
): NoRunningTasksReportOutcome {
  const now = typeof input.now === 'number' && Number.isFinite(input.now) ? input.now : Date.now();
  const checklist: ReportChecklist | null =
    input.checklist ??
    (typeof input.checklistOutput === 'string' ? parseReportChecklist(input.checklistOutput) : null);

  const missing: ReportChecklistKey[] = [];
  if (checklist === null) {
    return {
      ok: false,
      reason: 'checklist_incomplete',
      missing: [...REPORT_CHECKLIST_KEYS],
      command: buildReportChecklistCommand(),
    };
  }
  if (!checklist.agentList.checked) missing.push('agent_list');
  if (!checklist.subprocesses.checked) missing.push('subprocesses');
  if (missing.length > 0) {
    return {
      ok: false,
      reason: 'checklist_incomplete',
      missing,
      command: buildReportChecklistCommand(),
    };
  }

  const agentCount = checklist.agentList.entries.length;
  const subprocessCount = checklist.subprocesses.entries.length;
  const runningDetected = agentCount > 0 || subprocessCount > 0;
  const headline = runningDetected
    ? `查证发现仍在跑的进程（agent list 快照 ${agentCount} 条、子进程枚举 ${subprocessCount} 条）—— 这一轮不报「无运行中任务」`
    : `无运行中任务（机器查证：agent list 快照 ${agentCount} 条、子进程枚举 ${subprocessCount} 条）`;
  const text = [headline, renderReportChecklist(checklist)].join('\n');

  return {
    ok: true,
    report: {
      claim: runningDetected ? 'running_detected' : 'no_running_tasks',
      checklist,
      text,
      generatedAt: now,
    },
  };
}

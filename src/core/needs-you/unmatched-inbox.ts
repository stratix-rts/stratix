/**
 * 文件职责：**派单失配（unmatched）清单的进程内收件箱**（@since task_1797204510300_27）——
 *   把调度泵（`src/app/services/dispatch-pump-service.ts`）算出来的「等太久仍无人可领」清单
 *   存成一份**当前清单**，供 core/needs-you 的「需要你」投影读出、画成收件箱条目。
 *   一条 = 一个任务 + 失配原因（core/dispatch 的 UnmatchedReason 七取一）+ 挡住它的门（blocks）
 *   + 人话说明（detail）+ 排队时长（queuedMs）+ 排队起始时刻（since = 任务 createdAt，泵给的事实）。
 *
 * 分工（为什么写入方在泵侧、读取方在投影侧）：
 *   - **写入方在泵**：泵每拍跑完 decide 之后，把这一拍的 unmatched 清单**整份**写进来
 *     （replace 口径：清单就是「当前」的事实，不是历史流水）。core 这边不写、不发命令、不改状态机。
 *   - **读取方在投影**：needs-you-summary 的 buildNeedsYouSummary 缺省读进程内这份清单
 *     （装配层 gateway 不在本单写范围，见 needs-you-summary.ts 的「入队路径」段）。
 *   - 本模块只是**进程内的存放与读出**：零 IO、零落盘、零全局副作用。
 *
 * 禁止事项：
 *   1. 在 core 里写盘 / 发命令 / 改任务状态 —— 本模块只是存放与读出（写入方在泵侧）；
 *   2. 无上限地攒 —— 清单按当前拍整份替换，且条数有上限（UNMATCHED_INBOX_MAX）；
 *   3. 编造时间 —— since 只收泵给的事实（任务 createdAt）；给不了就不给（投影那边按 ageUnknown 画）；
 *   4. 同一任务号堆多条 —— 一个任务在清单里最多一条（先到的为准，与 needs-you 投影的
 *      「重复 id 只留一条」同一口径）。
 */

/* ------------------------------------------------------------------ *
 * 形状
 * ------------------------------------------------------------------ */

/**
 * 清单里的一条（= needs-you 投影 unmatched 一路的入参，同一份形状）。
 * 可选字段缺省时**不出现键**（仓库惯例：缺省 = 无键，不是 undefined）。
 */
export interface UnmatchedInboxEntry {
  /** 任务 id（= 任务号）；id 与 action 参数都指向它。 */
  readonly id: string;
  /** 失配原因粗词（core/dispatch 的 UnmatchedReason 七取一：tier / modality / label / pool / busy / mutex / family）。 */
  readonly reason: string;
  /** 展示用的标题（通常是任务标题）；缺省由投影给「任务 <id>」。 */
  readonly title?: string | null;
  /** 所属编组任务 id（没有就不传 —— 不编造）。 */
  readonly missionId?: string | null;
  /** 这一拍挡住它的全部规则（MatchBlock 词表）；缺省不传（不编造）。 */
  readonly blocks?: readonly string[];
  /** 人话说明（泵给的「哪一条不满足」）；缺省不传。 */
  readonly detail?: string | null;
  /** 已经等了多久（毫秒；泵给的排队时长）。 */
  readonly queuedMs?: number | null;
  /** 排队起始时刻（= 任务的 createdAt，实体上已有的时间戳）；没有就不传（⇒ ageUnknown）。 */
  readonly since?: number | null;
}

/** 清单的存放口（写入方 = 泵；读方 = needs-you 投影）。 */
export interface UnmatchedInbox {
  /** 整份替换：把这一拍的 unmatched 清单写进来（= 当前清单，不是历史流水）。 */
  publish(entries: readonly UnmatchedInboxEntry[], at: number): void;
  /** 当前清单（按写入次序；泵那边已按等得最久在前排好）。 */
  list(): readonly UnmatchedInboxEntry[];
  /** 最近一次 publish 的时刻；从没 publish 过 = null。 */
  publishedAt(): number | null;
  /** 清空（泵停机 / 单测复位）。 */
  clear(): void;
}

/* ------------------------------------------------------------------ *
 * 常量：口径
 * ------------------------------------------------------------------ */

/** 清单的条数上限（兜底：世界态再大，进程内这份清单也不超过这么多条）。 */
export const UNMATCHED_INBOX_MAX = 1000;

/* ------------------------------------------------------------------ *
 * 实现
 * ------------------------------------------------------------------ */

/** 一条入参的清洗：空 id 的不入列（id 与 action 参数都无从指向）；其余原样带出。 */
function normalizeEntry(entry: UnmatchedInboxEntry): UnmatchedInboxEntry | null {
  const id = typeof entry.id === 'string' ? entry.id.trim() : '';
  if (id === '') return null;
  const reason = typeof entry.reason === 'string' && entry.reason.trim() !== '' ? entry.reason.trim() : 'unknown';
  const title = typeof entry.title === 'string' && entry.title.trim() !== '' ? entry.title.trim() : undefined;
  const missionId = typeof entry.missionId === 'string' && entry.missionId.trim() !== '' ? entry.missionId.trim() : undefined;
  const detail = typeof entry.detail === 'string' && entry.detail.trim() !== '' ? entry.detail.trim() : undefined;
  const blocks = Array.isArray(entry.blocks)
    ? entry.blocks.filter((block): block is string => typeof block === 'string' && block.trim() !== '')
    : undefined;
  const queuedMs = typeof entry.queuedMs === 'number' && Number.isFinite(entry.queuedMs) ? entry.queuedMs : undefined;
  const since = typeof entry.since === 'number' && Number.isFinite(entry.since) ? entry.since : undefined;
  return {
    id,
    reason,
    ...(title === undefined ? {} : { title }),
    ...(missionId === undefined ? {} : { missionId }),
    ...(blocks === undefined ? {} : { blocks: [...blocks] }),
    ...(detail === undefined ? {} : { detail }),
    ...(queuedMs === undefined ? {} : { queuedMs }),
    ...(since === undefined ? {} : { since }),
  };
}

/** 新建一份清单（单测与多实例场景各自持有；产品里用 {@link processUnmatchedInbox}）。 */
export function createUnmatchedInbox(): UnmatchedInbox {
  let entries: readonly UnmatchedInboxEntry[] = [];
  let published: number | null = null;
  return {
    publish(next: readonly UnmatchedInboxEntry[], at: number): void {
      const seen = new Set<string>();
      const kept: UnmatchedInboxEntry[] = [];
      for (const raw of next) {
        const entry = normalizeEntry(raw);
        if (entry === null) continue;
        // 同一任务号只留一条（先到的为准）：重复产出不堆叠（与 needs-you 投影的去重口径一致）。
        if (seen.has(entry.id)) continue;
        seen.add(entry.id);
        kept.push(entry);
      }
      entries = kept.length > UNMATCHED_INBOX_MAX ? kept.slice(0, UNMATCHED_INBOX_MAX) : kept;
      published = typeof at === 'number' && Number.isFinite(at) ? at : Date.now();
    },
    list(): readonly UnmatchedInboxEntry[] {
      return entries;
    },
    publishedAt(): number | null {
      return published;
    },
    clear(): void {
      entries = [];
      published = null;
    },
  };
}

/**
 * 进程内那一份（产品路径：泵写、投影读）。
 *
 * why 是进程内的单例：泵与 gateway 在同一进程（组合根 `src/stratix-gateway/service/stratix-service.ts`
 * 两者都在本进程），装配层（gateway 的 needs_you 拼装）不在本单写范围 ⇒ 投影只能从这份进程内清单读。
 * 多副本部署时清单只在 leader 进程可见 —— 跨进程要落文件或走总线，是后续单的活（不在本单）。
 */
let processInbox: UnmatchedInbox | null = null;

export function processUnmatchedInbox(): UnmatchedInbox {
  if (processInbox === null) processInbox = createUnmatchedInbox();
  return processInbox;
}

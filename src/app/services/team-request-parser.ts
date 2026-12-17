/**
 * 文件职责：一句话建队②（M2 · task_1797429771733_1）—— 把一句人话
 *   （例：「帮我建一个三人开发队，负责前端」）解析成**可执行的建队意图**：
 *   目标 / 人数 / 职责分工。
 *
 * ============ 边界（合同）============
 * - **纯函数、零 IO、零 dispatch**：本文件只算「这句话要建什么队」，不建任何东西。
 *   建队落地（角色档案 + 战场单位）由既有 core 通道承担（`character.create` 命令 ⇒
 *   core/character/manager 建档 + 同一次 setState 投影出战场单位）—— **不新增第二份状态源**。
 * - **不编造**：解析不出人数就说解析不出（`no-headcount`），职责比人数多就报冲突
 *   （`role-headcount-conflict`）而不是硬凑一个队。人没说的职责才用兜底的通用成员，
 *   且在解析结果里**如实标记** `generic: true`（调用方要说给人听，不能装作是用户指定的）。
 * - **有界**：输入长度、人数、职责词表都钉上限（下面几个常量），防一句长文把内存/广播撑爆。
 * - 与 M1 的 `team-plan.ts` 同域但**不是同一件事**：team-plan 生成的是「队伍怎么干活」的
 *   执行计划（子任务 DAG / 护栏 / 验证命令）；本文件只回答「要建几个人、各是什么职责」。
 *   两者的口径不重叠：team-plan 的成员只从**已存在的名册**里选，本文件负责把名册**建出来**。
 *
 * 输入：一行用户原话（trim 后非空、≤ TEAM_REQUEST_MAX_CODEPOINTS 码点）。
 * 输出：TeamRequestParseResult（可判别联合：ok → 意图；不 ok → 结构化拒绝码 + 人话说明
 *   **+ 已经认出来的事实**（人数 / 职责）—— 拒不等于「什么都没认出来」，
 *   上层要据此钳制人数、留住职责）。
 * 消费方（@since task_1797526561036_18）：team-preview-service 的队形生成
 *   （人数伸缩工人位 / 职责进角色 persona / 回执标注来源）—— 此前本文件**没有消费方**，
 *   用户说「三人队」「负责前端」零生效（G5 缺口）。
 * 禁止事项：
 *   1. import core/bus 或任何 IO 模块 —— 纯解析，node 环境可直测；
 *   2. 自己写状态 / 缓存 —— 解析结果是一次性的值，不是状态；
 *   3. 猜人数 / 猜职责 —— 猜了就等于编造（见上面的「不编造」三条）。
 */

/** 输入长度上限（码点）——「一句话」目标，不收长文。 */
export const TEAM_REQUEST_MAX_CODEPOINTS = 200;
/** 队伍人数上限 —— 一次建队最多几个人（超过就是「这不是一句话能说清的事」，如实拒）。 */
export const MAX_TEAM_MEMBERS = 8;
/** 职责词表命中数上限（与人数上限同量级，避免一句话里塞十个职责词把队撑爆）。 */
export const MAX_TEAM_ROLES = MAX_TEAM_MEMBERS;

// ============================================================================
// 结构化拒绝
// ============================================================================

export type TeamRequestErrorCode =
  /** 输入是空的 / 只有空白。 */
  | 'empty-request'
  /** 输入超长（> TEAM_REQUEST_MAX_CODEPOINTS 码点）。 */
  | 'request-too-long'
  /** 认不出人数（句子里既没有「N 人 / 三人」，也没有任何职责词可反推人数）。 */
  | 'no-headcount'
  /** 人数超过上限（> MAX_TEAM_MEMBERS）。 */
  | 'too-many-members'
  /** 认出的职责数比人数多（句子自相矛盾 ⇒ 不硬凑，如实问一句）。 */
  | 'role-headcount-conflict'
  /** 剥掉人数 / 职责 / 建队动词之后什么都不剩（连目标都没有 ⇒ 无从建队）。 */
  | 'no-goal';

// ============================================================================
// 解析结果形状
// ============================================================================

/** 队伍里的一个成员位。 */
export interface TeamRequestMember {
  /** 职责标签（前端 / 后端 / 成员 …）。 */
  readonly role: string;
  /** true = 用户没点名这个职责，是按人数兜底补的通用成员（如实标记，不装作是用户说的）。 */
  readonly generic: boolean;
}

/**
 * 人数的**依据**：用户明说 / 从用户点名的职责数反推。
 *
 * why 要标依据：预览回执要区分「用户指定」vs「模板默认」——
 *   「三人队」是明说（explicit），「负责前端和后端」是反推（derived-from-duties），
 *   两者都**不是**模板默认，但说法不同（「这个人数是你说的，还是我按职责数推的」）。
 */
export type TeamHeadcountBasis = 'explicit' | 'derived-from-duties';

/** 解析出的建队意图。 */
export interface TeamRequest {
  /** 目标（做什么）—— 从「负责 X」这类从句里取的原文，剥不到就用清理后的句子。 */
  readonly goal: string;
  /** 人数（> 0，≤ MAX_TEAM_MEMBERS）。 */
  readonly headcount: number;
  /** 人数依据（明说 / 从职责数反推）—— 回执要能说清「这个人数哪来的」。 */
  readonly headcountBasis: TeamHeadcountBasis;
  /** 成员位（长度 = headcount，顺序即职责出现顺序）。 */
  readonly members: readonly TeamRequestMember[];
  /** 句子里提到的项目 / 仓库名（**仅提示**，不代劳建项目 —— 见下方「项目不在这条链上」）。 */
  readonly projectHint: string | null;
}

/**
 * 结构化拒绝（**带着已经认出来的事实**）。
 *
 * why 拒绝也要带人数与职责：拒了不等于「什么都没认出来」——
 *   「二十人队，负责前端」是拒（超上限），但「二十人」和「前端」都认出来了；
 *   上层要据此**钳制人数**并**留住职责**（不编造、不丢掉用户已经说清的东西）。
 *   认不出来的字段一律 null（不猜）。
 */
export interface TeamRequestRejection {
  readonly ok: false;
  readonly code: TeamRequestErrorCode;
  readonly message: string;
  /** 认得出的人数（认不出 = null）。 */
  readonly requested: number | null;
  /** 认得出的人数依据（认不出 = null）。 */
  readonly headcountBasis: TeamHeadcountBasis | null;
  /** 认得出的职责位（**有界**：最多 MAX_TEAM_MEMBERS 条；认不出 = null）。 */
  readonly members: readonly TeamRequestMember[] | null;
}

export type TeamRequestParseResult =
  | { readonly ok: true; readonly request: TeamRequest }
  | TeamRequestRejection;

// ============================================================================
// 词表
// ============================================================================

/**
 * 职责词表：关键词 → 规范职责标签。
 *
 * why 只认词表不认「任意名词」：职责是人话里的**固定几个工种**，认不出来的就不认
 * （宁可少认、如实说「只认出 X」，也不把「负责前端」拆成「前端 / 前 / 端」三条）。
 *
 * 关键词一律小写；中文按子串匹配，英文按子串匹配但**长度 ≥ 2**（避免 'a' 之类误命中）。
 */
const ROLE_VOCABULARY: readonly { readonly role: string; readonly keywords: readonly string[] }[] = Object.freeze([
  { role: '前端', keywords: ['前端', 'web', 'html', 'css'] },
  { role: '后端', keywords: ['后端', '服务端', 'backend', 'api'] },
  { role: '测试', keywords: ['测试', '质量', 'qa'] },
  { role: '产品', keywords: ['产品', 'product'] },
  { role: '设计', keywords: ['设计', '交互', 'ui', 'ux'] },
  { role: '运维', keywords: ['运维', 'sre', '部署', 'devops'] },
  { role: '数据', keywords: ['数据', '数仓', 'bi'] },
  { role: '算法', keywords: ['算法', '机器学习'] },
  { role: '移动端', keywords: ['移动端', '客户端', 'android', 'ios'] },
  { role: '全栈', keywords: ['全栈', 'fullstack'] },
  { role: '文档', keywords: ['文档', '技术写作'] },
  { role: '安全', keywords: ['安全', '渗透'] },
]);

/** 通用成员标签（用户没点名职责时用；如实标 generic）。 */
export const GENERIC_TEAM_ROLE = '成员';

/** 人数量词（数字 / 中文数字都跟它）。 */
const COUNT_UNITS = '个|名|人|位|支|条';

/** 职责从句的引导词（谁负责什么 —— 目标的最强信号）。 */
const GOAL_LEADERS = ['负责', '主攻', '专攻', '聚焦', '担当', '做', '搞', '完成', '交付', '实现'];

// ============================================================================
// 小工具
// ============================================================================

function codePoints(value: string): number {
  return Array.from(value).length;
}

/** 中文数字 → 阿拉伯数字（本链只用到 1–10）。 */
const CHINESE_NUMERALS: Readonly<Record<string, number>> = Object.freeze({
  一: 1, 两: 2, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10,
});

/**
 * 抓句子里所有「N + 量词」的候选人数。
 *
 * 口径：数字与中文数字都收；**取最大值**。
 * why 取最大：「建一个三人开发队」里既有「一个」也有「三人」——「一个」修饰的是「队」，
 *   「三人」才是人数。取最大恰好落到 3；「两人小队」→ 2；「十人队」→ 10（随后按上限拒）。
 */
function extractHeadcounts(text: string): number[] {
  const candidates: number[] = [];
  const digitPattern = new RegExp(`(\\d+)\\s*(?:${COUNT_UNITS})`, 'g');
  for (const match of text.matchAll(digitPattern)) {
    const value = Number(match[1]);
    if (Number.isSafeInteger(value) && value > 0) candidates.push(value);
  }
  const chinesePattern = new RegExp(`([一二两三四五六七八九十])\\s*(?:${COUNT_UNITS})`, 'g');
  for (const match of text.matchAll(chinesePattern)) {
    const value = CHINESE_NUMERALS[match[1]];
    if (value !== undefined) candidates.push(value);
  }
  return candidates;
}

/**
 * 认职责：命中的词按**首次出现位置**排序（句子里先说的职责排前面）。
 *
 * why 按出现顺序而不是词表顺序：「建一个后端和前端队」⇒ 队长是后端 —— 顺序带信息。
 */
function extractRoles(text: string): { role: string; at: number }[] {
  const lower = text.toLowerCase();
  const found: { role: string; at: number }[] = [];
  for (const entry of ROLE_VOCABULARY) {
    let best = -1;
    for (const keyword of entry.keywords) {
      if (keyword.length < 2 && /^[a-z]+$/.test(keyword)) continue; // 太短的英文词不单独成依据
      const at = lower.indexOf(keyword);
      if (at >= 0 && (best < 0 || at < best)) best = at;
    }
    if (best >= 0) found.push({ role: entry.role, at: best });
  }
  return found.sort((a, b) => (a.at === b.at ? a.role.localeCompare(b.role) : a.at - b.at));
}

/** 剥掉「人数短语」「职责词」「建队动词」「队 / 团队」等壳，剩下的就是目标。 */
function cleanGoal(text: string): string {
  let rest = text;
  // 建队动词（长的先剥，否则「帮我建」会先被「建」吃掉半截）。
  rest = rest.replace(/帮我|替我|给我|麻烦|请/g, '');
  rest = rest.replace(/组建|组建|建个|建一支|建一个|建立|组建|组个|组一支|拉个|拉一支|来一个|来个|搭个|凑个|建|组|拉|凑/g, '');
  // 人数短语。
  rest = rest.replace(new RegExp(`\\d+\\s*(?:${COUNT_UNITS})`, 'g'), '');
  rest = rest.replace(new RegExp(`[一二两三四五六七八九十]\\s*(?:${COUNT_UNITS})`, 'g'), '');
  // 职责词（先剥长的，避免「前端开发」被「前端」切碎后剩下「开发」当噪声）。
  const keywords = ROLE_VOCABULARY
    .flatMap((entry) => entry.keywords)
    .sort((a, b) => b.length - a.length);
  for (const keyword of keywords) {
    rest = rest.replace(new RegExp(keyword.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), '');
  }
  // 队 / 团队等量词壳。
  rest = rest.replace(/一支|一个|一支队|团队|小队|支队|班组|队伍|队/g, '');
  // 标点与空白。
  rest = rest.replace(/[，,。.、；;：:！!？?~～\s]+/g, '');
  return rest.trim();
}

/** 取「负责 X」这类从句里的 X（剥不到就 null）。 */
function extractGoalClause(text: string): string | null {
  for (const leader of GOAL_LEADERS) {
    const at = text.indexOf(leader);
    if (at < 0) continue;
    let tail = text.slice(at + leader.length).replace(/^[的地把给为\s]+/, '').trim();
    // 剥掉从句开头的人数短语（「做一个三人开发队」⇒ 「开发队」）。
    tail = tail
      .replace(new RegExp(`^(?:\\d+|[一二两三四五六七八九十])\\s*(?:${COUNT_UNITS})\\s*`, 'g'), '')
      .trim();
    // 「建一个前端开发队」里的「开发」后面只剩「队」⇒ 不是目标，跳过（继续找别的引导词）。
    if (tail.length === 0) continue;
    if (/^[队团队小组]/.test(tail)) continue;
    // 剥掉从句结尾的队 / 团队（目标说的是「做什么」，不是「成什么队」）。
    tail = tail.replace(/(?:一支队|团队|小队|支队|班组|队伍|队)$/, '').trim();
    if (tail.length === 0) continue;
    return tail.replace(/[。.！!？?]+$/, '').trim();
  }
  return null;
}

/** 句子里提到的项目 / 仓库名（只作提示；建项目不在本链上 —— 见文件头）。 */
function extractProjectHint(text: string): string | null {
  const at = text.search(/项目|仓库/);
  if (at < 0) return null;
  const head = text.slice(0, at);
  let cleaned = head
    .replace(/帮我|替我|给我|麻烦|请|为|给|帮|替/g, '')
    .replace(new RegExp(`\\d+\\s*(?:${COUNT_UNITS})`, 'g'), '')
    .replace(new RegExp(`[一二两三四五六七八九十]\\s*(?:${COUNT_UNITS})`, 'g'), '')
    .replace(/[，,。.、；;：:！!？?\s]+/g, '');
  // 项目名一般在建队动词之后（「建一个三人支付项目」⇒ 支付）：剥掉开头的动词。
  cleaned = cleaned.replace(
    /^(?:组建|组织|建个|建一|建|组个|组一|组队|拉个|拉一|拉|搭个|搭|凑个|凑|来个|来一|来)+/,
    '',
  );
  if (cleaned.length === 0 || codePoints(cleaned) > 12) return null;
  return cleaned;
}

// ============================================================================
// 对外：解析
// ============================================================================

/**
 * 造成员位：用户点名的职责在前（按出现顺序），剩下的位补通用成员（**如实标 generic**）。
 *
 * why 有 limit（条数上限）：人数上限之外也要给上层一份**有界**的职责位
 *   （「二十人队」不能造两万条成员位 —— 那正是本文件「有界」纪律要防的）。
 */
function buildMembers(
  roles: readonly { readonly role: string }[],
  headcount: number,
  limit: number,
): TeamRequestMember[] {
  const members: TeamRequestMember[] = [];
  for (const role of roles) {
    if (members.length >= limit) break;
    members.push({ role: role.role, generic: false });
  }
  while (members.length < Math.min(headcount, limit)) {
    members.push({ role: GENERIC_TEAM_ROLE, generic: true });
  }
  return members;
}

/** 拒绝（带着已经认出来的事实；认不出的字段一律 null）。 */
function reject(
  code: TeamRequestErrorCode,
  message: string,
  facts?: {
    readonly requested?: number | null;
    readonly headcountBasis?: TeamHeadcountBasis | null;
    readonly members?: readonly TeamRequestMember[] | null;
  },
): TeamRequestRejection {
  return {
    ok: false,
    code,
    message,
    requested: facts?.requested ?? null,
    headcountBasis: facts?.headcountBasis ?? null,
    members: facts?.members ?? null,
  };
}

/**
 * 解析一句人话成建队意图。
 *
 * 口径（顺序即优先级）：
 *   1. 人数：句子里「N 人 / 三人」这类显式人数优先；没有就按认出的职责数反推；
 *      两者都没有 ⇒ `no-headcount`（如实说「没看出要几个人」）。
 *   2. 职责：认出的职责数 > 人数 ⇒ `role-headcount-conflict`（句子自相矛盾，如实问）。
 *      职责数 < 人数 ⇒ 剩下的位用通用成员补，并在结果里标 `generic: true`。
 *   3. 目标：优先「负责 X」这类从句；剥不到就用清理后的句子；再剥不到 ⇒ `no-goal`。
 *
 * 拒绝时**仍然带着已经认出来的事实**（人数 / 职责）—— 拒不等于「什么都没认出来」，
 * 上层要据此钳制人数、留住职责（见 TeamRequestRejection）。
 */
export function parseTeamRequest(raw: string): TeamRequestParseResult {
  const text = typeof raw === 'string' ? raw.trim() : '';
  if (text.length === 0) {
    return reject('empty-request', '请先写一句话，例如「帮我建一个三人开发队，负责前端」');
  }
  if (codePoints(text) > TEAM_REQUEST_MAX_CODEPOINTS) {
    return reject(
      'request-too-long',
      `这句话太长了（上限 ${TEAM_REQUEST_MAX_CODEPOINTS} 字）· 请写短一点，例如「三人队，负责前端」`,
    );
  }

  const roles = extractRoles(text);
  if (roles.length > MAX_TEAM_ROLES) {
    return reject('too-many-members', '职责列得太多了 · 一句话最多建一个 8 人的队');
  }

  const explicitCounts = extractHeadcounts(text);
  const explicitHeadcount = explicitCounts.length > 0 ? Math.max(...explicitCounts) : null;

  let headcount: number;
  let headcountBasis: TeamHeadcountBasis;
  if (explicitHeadcount !== null) {
    headcount = explicitHeadcount;
    headcountBasis = 'explicit';
  } else if (roles.length > 0) {
    headcount = roles.length;
    headcountBasis = 'derived-from-duties';
  } else {
    return reject('no-headcount', '没看出要建几个人 · 例如「帮我建一个三人开发队，负责前端」');
  }

  if (headcount > MAX_TEAM_MEMBERS) {
    // 人数超上限：拒，但**带着原数与职责**（上层据此钳制并留住职责）。
    return reject(
      'too-many-members',
      `人数 ${headcount} 超过单次上限 ${MAX_TEAM_MEMBERS} · 请分批建队`,
      {
        requested: headcount,
        headcountBasis,
        members: buildMembers(roles, headcount, MAX_TEAM_MEMBERS),
      },
    );
  }
  if (roles.length > headcount) {
    return reject(
      'role-headcount-conflict',
      `认出 ${roles.length} 个职责（${roles.map((r) => r.role).join(' / ')}）但只说了 ${headcount} 个人 · 请把人数说清楚`,
      {
        requested: headcount,
        headcountBasis,
        members: buildMembers(roles, headcount, MAX_TEAM_MEMBERS),
      },
    );
  }

  const members = buildMembers(roles, headcount, headcount);
  const goal = extractGoalClause(text) ?? cleanGoal(text);
  if (goal.length === 0) {
    return reject('no-goal', '没看出这个队要做什么 · 例如「帮我建一个三人开发队，负责前端」', {
      requested: headcount,
      headcountBasis,
      members,
    });
  }

  return {
    ok: true,
    request: {
      goal,
      headcount,
      headcountBasis,
      members,
      projectHint: extractProjectHint(text),
    },
  };
}

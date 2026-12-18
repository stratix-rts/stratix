#!/usr/bin/env node
/**
 * weak-model 指标周汇总生成器（reports/weak-model 台账）
 *
 * 用法：
 *   node scripts/weak-model-weekly.mjs                 # 扫描 + 写 reports/weak-model/WEEKLY-summary.md
 *   node scripts/weak-model-weekly.mjs --stdout        # 额外把周报全文打到 stdout
 *   node scripts/weak-model-weekly.mjs --explain <文件> # 打印单份报告的字段抽取明细
 *   node scripts/weak-model-weekly.mjs --dir <目录>    # 换扫描目录
 *   node scripts/weak-model-weekly.mjs --out <文件>    # 换输出文件
 *   node scripts/weak-model-weekly.mjs --since YYYY-MM-DD  # 只统计报告日期 >= 该日的记录
 *   node scripts/weak-model-weekly.mjs --selftest         # 用合成夹具自检抽取口径（只写临时目录）
 *   node scripts/weak-model-weekly.mjs --help
 *
 * ── 口径（单一真相源，改口径先改这里）────────────────────────────────────────
 * 1. 记录单位：**一份被扫描的报告文件 = 一条记录**。不把报告正文里提到的别任务
 *    拆成多条（那属于台账汇总件，见 §2 排除规则 E2）。
 * 2. 扫描范围：`reports/weak-model/**.md`（含子目录，如 evidence/）。只读，不写任何既有文件。
 * 3. 排除规则（命中即排除，并在输出的「排除清单」里逐条列出，便于复核）：
 *    E1 输出文件自身（WEEKLY-summary.md）——自指排除，保证重复执行幂等。
 *    E2 台账/汇总件：文件名形如 weekly-/metrics-/daily-/summary- 前缀；或文中存在一张
 *       ≥3 列、表头命中 ≥2 个台账列名（任务/通道/车道/一次通过/返修/写范围越界/真实测试/
 *       自报/worker）、数据行 ≥3 且行里能认出 ≥2 个不同任务号的表——这类是「一行一任务」
 *       的指标台账，与单任务报告同时计入会重复计数。
 *    E3 空文件（0 字节）。
 * 4. 字段抽取：**只认显式标注的字段**，两种载体——
 *    ① 两列表格的数据行（`| 标签 | 值 |`，表头行与分隔行跳过）；
 *    ② 行内写法（`- 标签：值` / `- 标签=值` / `**标签**：值`）。
 *    标签命中即取该字段的值；标签缺失 ⇒ 该字段计「未记录」。
 *    同一字段在多处（表格 + 行内）取值不一致 ⇒ 未记录（不替它挑一个）。
 *    **不做任何推断**：不从散文里猜、不从「R2/R3」这类文件名反推返修轮数、
 *    不从 worker 名字反推通道、不从别的文件交叉取证、不拿正文里随便一个日期当报告日期。
 * 5. 字段来源优先级：
 *    - 日期：报告内标注的日期字段 → 文件名里的 ISO 日期（YYYY-MM-DD / YYYYMMDD）→ 未记录。
 *    - 任务号：标注的「任务/任务号」字段 → 文件名里的任务号 → 正文里出现次数最多的
 *      任务号字面量 → 未记录。
 *    - 通道：标注的通道/执行者字段里命中通道词表 → 自报模型字段里命中通道词 → 标题行里
 *      命中唯一一个通道词 → 未记录。
 *    - 自报模型：标注的「自报模型/模型」字段原值（截断到 80 字符）。
 * 6. 数值字段（一次通过 / 返修轮数 / 越界次数 / 测试数）：
 *    - 只从「该字段自己的值」里取数，不跨字段取数。
 *    - 值里出现「待复核 / 待定 / 排队 / 收编中」等未决措辞 ⇒ 未记录。
 *    - 值里出现多个互相冲突的数字 ⇒ 未记录（记「多值歧义」），不替它挑一个。
 *    - 测试数取报告自报的**最大**条数（通常是全量口径）；跨任务**不求和**（各条记的是
 *      各自那次的全量规模，求和没有意义），周表里只给「已记录份数」。
 * 7. ISO 周：ISO-8601 周（周一为一周之始，含 1 月 4 日的那周为第 1 周）。
 *    缺日期的记录无法定周，计入「未解析文件清单」，不进任何周的统计。
 * 8. 输出**不含生成时间戳**：同一份输入重复执行必须得到逐字节相同的输出（幂等）。
 *
 * 退出码：0 = 正常（扫描到文件并写出周报）；1 = 用法错误 / 目录不存在 / 扫描到 0 个文件。
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import process from 'node:process';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SCRIPT_PATH = fileURLToPath(import.meta.url);
const REPO_ROOT = path.resolve(path.dirname(SCRIPT_PATH), '..');
const DEFAULT_DIR = path.join(REPO_ROOT, 'reports', 'weak-model');
const DEFAULT_OUT = path.join(DEFAULT_DIR, 'WEEKLY-summary.md');

/** 通道词表（命中即判定通道；顺序即展示顺序）。 */
const CHANNELS = ['dsh', 'kimi', 'claude-code', 'minimax', 'openclaw', 'codex'];
/** 通道词的匹配式；CC 只在「标注字段」里认（缩写表），标题行不认。 */
const CHANNEL_PATTERNS = [
  ['dsh', /\bdsh\b/i],
  ['kimi', /\bkimi\b/i],
  ['claude-code', /\bclaude[\s-]?code\b/i],
  ['minimax', /\bminimax\b/i],
  ['openclaw', /\bopenclaw\b/i],
  ['codex', /\bcodex\b/i],
];
/** 标注字段里额外认的缩写。 */
const CHANNEL_ABBR = [['claude-code', /\bcc\b/i]];

/** 字段标签词典（精确匹配，标签两端的 markdown 记号与空白先剥掉）。 */
const LABELS = {
  task: ['任务号', '任务 id', '任务id', '任务', '任务标识'],
  date: ['日期', '报告日期', '交付日期', '开工日期', '执行日期', '交付时间', '执行时间', '提交日期'],
  channel: ['通道', '通道 / 模型', '角色 / 通道', '工具通道', '执行通道', '车道', '执行者', '执行人', 'worker', '执行'],
  model: ['自报模型', '自报模型标识', '模型标识', '模型', '实际模型 / harness', '实际模型', 'harness'],
  first: ['一次通过', '一次通过率', '是否一次通过', '一次通过与否', '一次通过情况', '代码一次通过'],
  rework: ['返修', '返修轮数', '质量返修轮数', '平均返修轮数', '父返修轮数', '返修次数', '返修轮次'],
  viol: [
    '越界', '越界次数', '越界文件数', '越界改动', '写范围越界', '写范围外改动文件数',
    '越界（写范围外）改动文件数', '越界（写范围外）改动',
    '越界（allowed 之外）改动文件数', '越界（写范围之外）改动文件数',
  ],
  test: ['真实测试', '真实测试通过', '测试通过数', '测试数', '新增测试用例数', '测试用例数'],
};

/** 未决措辞：命中即视为该字段「未记录」。 */
const PENDING_RE = /待复核|待父|待定|待审|待评|排队|收编中|未评审|未判定|未记录|回填位|未经评审|待填/;

const NOT_RECORDED = '未记录';

/* ────────────────────────────── 参数解析 ────────────────────────────── */

function parseArgs(argv) {
  const opts = {
    dir: DEFAULT_DIR,
    out: DEFAULT_OUT,
    since: null,
    stdout: false,
    explain: null,
    selftest: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = () => {
      const v = argv[i + 1];
      if (v === undefined) throw new Error(`${arg} 缺少参数`);
      i += 1;
      return v;
    };
    switch (arg) {
      case '--help':
      case '-h':
        opts.help = true;
        break;
      case '--dir':
        opts.dir = path.resolve(next());
        break;
      case '--out':
        opts.out = path.resolve(next());
        break;
      case '--since':
        opts.since = next();
        break;
      case '--stdout':
        opts.stdout = true;
        break;
      case '--explain':
        opts.explain = next();
        break;
      case '--selftest':
        opts.selftest = true;
        break;
      default:
        throw new Error(`未知参数：${arg}`);
    }
  }
  if (opts.since && !/^\d{4}-\d{2}-\d{2}$/.test(opts.since)) {
    throw new Error(`--since 需要 YYYY-MM-DD，收到：${opts.since}`);
  }
  return opts;
}

function usage() {
  return [
    'weak-model 指标周汇总生成器',
    '',
    '  node scripts/weak-model-weekly.mjs                 扫描并写 reports/weak-model/WEEKLY-summary.md',
    '  node scripts/weak-model-weekly.mjs --stdout        同时把周报全文打到 stdout',
    '  node scripts/weak-model-weekly.mjs --explain <文件> 打印单份报告的字段抽取明细',
    '  node scripts/weak-model-weekly.mjs --dir <目录>    换扫描目录',
    '  node scripts/weak-model-weekly.mjs --out <文件>    换输出文件',
    '  node scripts/weak-model-weekly.mjs --since YYYY-MM-DD  只统计报告日期 >= 该日的记录',
    '  node scripts/weak-model-weekly.mjs --selftest         用合成夹具自检抽取口径（只写临时目录）',
    '  node scripts/weak-model-weekly.mjs --help',
    '',
    '口径要点（详见脚本头注释）：只认显式标注字段；缺失记「未记录」；不推断、不猜。',
  ].join('\n');
}

/* ────────────────────────────── 小工具 ────────────────────────────── */

/** 剥掉标签两端的 markdown 记号与空白。 */
function normalizeLabel(s) {
  return s.replace(/[`*]/g, '').replace(/\s+/g, ' ').trim();
}

/** 标签归一化后比较用的 key（去空格、小写）。 */
function labelKey(s) {
  return normalizeLabel(s).toLowerCase().replace(/\s+/g, '');
}

const LABEL_LOOKUP = (() => {
  const map = new Map();
  for (const [field, labels] of Object.entries(LABELS)) {
    for (const l of labels) map.set(labelKey(l), field);
  }
  return map;
})();

/** 轮次前缀（R1 / R2b / 第 2 轮）——标签带轮次限定时与不带限定的取值分开算。 */
const ROUND_PREFIX_RE = /^(?:R\d+[a-z]?|第\s*\d+\s*轮)\s*/i;

/**
 * 标签查表：返回字段名与作用域（轮次限定）。
 * 「R1 一次通过」与「一次通过」是同一字段但作用域不同，分别取值、分别记账。
 */
function lookupField(label) {
  const raw = labelKey(label);
  const m = raw.match(ROUND_PREFIX_RE);
  if (!m) {
    const field = LABEL_LOOKUP.get(raw);
    return field ? { field, scope: '' } : null;
  }
  const rest = raw.slice(m[0].length);
  const field = LABEL_LOOKUP.get(rest);
  if (!field) return null;
  return { field, scope: m[0].trim().toLowerCase() };
}

function isSeparatorRow(cells) {
  return cells.length > 0 && cells.every((c) => /^:?-{2,}:?$/.test(c.replace(/\s+/g, '')));
}

/** 把 markdown 连续表格行切成若干表（每表 = 行数组，cells 已切好）。 */
function splitTables(text) {
  const tables = [];
  let cur = null;
  for (const line of text.split('\n')) {
    const t = line.trim();
    if (t.startsWith('|') && t.endsWith('|') && t.length > 1) {
      const cells = t.slice(1, -1).split('|').map((c) => c.trim());
      if (!cur) {
        cur = [];
        tables.push(cur);
      }
      cur.push(cells);
    } else {
      cur = null;
    }
  }
  return tables;
}

/** 从表格里取两列式（标签 → 值）的字段。 */
function collectTableFields(text) {
  /** @type {Map<string, Array<{value: string, scope: string}>>} */
  const found = new Map();
  for (const table of splitTables(text)) {
    if (table.length === 0) continue;
    const hasSeparator = table.length > 1 && isSeparatorRow(table[1]);
    const dataRows = hasSeparator ? table.slice(2) : table;
    for (const row of dataRows) {
      if (row.length !== 2) continue;
      if (isSeparatorRow(row)) continue;
      const hit = lookupField(row[0]);
      if (!hit) continue;
      if (!found.has(hit.field)) found.set(hit.field, []);
      found.get(hit.field).push({ value: row[1], scope: hit.scope });
    }
  }
  return found;
}

/** 从行内写法（`- 标签：值` / `- 标签=值`）取字段。 */
function collectInlineFields(text) {
  /** @type {Map<string, Array<{value: string, scope: string}>>} */
  const found = new Map();
  for (const line of text.split('\n')) {
    const m = line.match(/^\s*(?:[-*+]\s+)?\**([^:：|=]{1,24}?)\**\s*[:：=＝]\s*(.+?)\s*$/);
    if (!m) continue;
    const hit = lookupField(m[1]);
    if (!hit) continue;
    if (!found.has(hit.field)) found.set(hit.field, []);
    found.get(hit.field).push({ value: m[2].trim(), scope: hit.scope });
  }
  return found;
}

/** 合并两处来源的字段取值。 */
function mergeFields(tableFields, inlineFields) {
  const merged = new Map();
  for (const source of [tableFields, inlineFields]) {
    for (const [field, values] of source) {
      if (!merged.has(field)) merged.set(field, []);
      merged.get(field).push(...values);
    }
  }
  return merged;
}

/* ────────────────────────────── 字段取值 ────────────────────────────── */

/** 一次通过：只认明确的肯定 / 否定。 */
function parseFirstPass(raw) {
  if (raw === undefined) return { value: NOT_RECORDED, note: '无标注字段' };
  const text = raw.trim();
  if (PENDING_RE.test(text)) return { value: NOT_RECORDED, note: '值为未决措辞' };
  const head = text.replace(/^[\s*`（(]*/, '').trim();
  const token = head.split(/[\s（(，,。；;、:：]/)[0].replace(/[*`]/g, '').toLowerCase();
  if (['✅', '是', 'yes', 'y', 'true', '成立', '通过'].includes(token)) {
    if (/\bR[2-9]\b/i.test(text)) return { value: NOT_RECORDED, note: '值含返修轮次标记，语义不明' };
    return { value: '是', note: '' };
  }
  if (['❌', '否', 'no', 'n', 'false', '不成立', '不通过', '未通过'].includes(token)) return { value: '否', note: '' };
  const ratio = text.match(/(\d+)\s*\/\s*(\d+)/);
  if (ratio) {
    const num = Number(ratio[1]);
    const den = Number(ratio[2]);
    if (den > 0) return { value: num === den ? '是' : '否', note: '' };
  }
  const percent = text.match(/(\d+(?:\.\d+)?)\s*%/);
  if (percent) {
    const v = Number(percent[1]);
    if (v === 100) return { value: '是', note: '' };
    if (v === 0) return { value: '否', note: '' };
    return { value: NOT_RECORDED, note: '值为部分比例，语义不明' };
  }
  const bare = text.match(/^\**\s*([01])(?![\d.])/);
  if (bare) return { value: bare[1] === '1' ? '是' : '否', note: '' };
  if (/首轮/.test(text) && /(通过|成立|绿)/.test(text)) return { value: '是', note: '' };
  return { value: NOT_RECORDED, note: '值无法判读' };
}

/** 数值字段：优先取「声明值」（值开头的那个数），取不到再按模式找。 */
function parseCount(raw, kind) {
  if (raw === undefined) return { value: NOT_RECORDED, note: '无标注字段' };
  const text = raw.trim();
  if (PENDING_RE.test(text)) return { value: NOT_RECORDED, note: '值为未决措辞' };
  // 声明值：值开头的整数（后面不接小数点、不接「套/个文件」这类量词）。
  const declared = text.match(/^\**\s*(\d+)(?![\d.])\s*(?!\s*(?:suite|套|个测试|个文件|spec|个用例|文件))/i);
  if (declared) return { value: Number(declared[1]), note: '' };
  const cands = new Set();
  const add = (n) => {
    const v = Number(n);
    if (Number.isFinite(v)) cands.add(v);
  };
  if (kind === 'rework') {
    for (const m of text.matchAll(/(?:返修|rework)[^0-9]{0,6}(\d+)\s*(?:轮|次)/g)) add(m[1]);
    for (const m of text.matchAll(/第\s*(\d+)\s*次/g)) add(m[1]);
  } else if (kind === 'viol') {
    for (const m of text.matchAll(/(\d+)\s*(?:个|次|文件|处)/g)) add(m[1]);
  } else if (kind === 'test') {
    for (const m of text.matchAll(/(\d+)\s*(?:条|tests?\b|个用例|passed)/gi)) add(m[1]);
  }
  if (cands.size === 0) return { value: NOT_RECORDED, note: '值内无计数字样' };
  if (cands.size > 1) {
    const sorted = [...cands].sort((a, b) => a - b);
    // 测试数取报告自报的最大条数（通常是全量口径）；其余计数字段一律记歧义。
    if (kind === 'test') return { value: sorted[sorted.length - 1], note: `取最大值（${sorted.join(' / ')}）` };
    return { value: NOT_RECORDED, note: `多值歧义（${sorted.join(' / ')}）` };
  }
  return { value: [...cands][0], note: '' };
}

/** 通道：从标注值里命中通道词表。 */
function parseChannel(raw) {
  if (raw === undefined) return { value: NOT_RECORDED, note: '无标注字段' };
  const hits = new Set();
  for (const [name, re] of CHANNEL_PATTERNS) if (re.test(raw)) hits.add(name);
  if (hits.size === 0) {
    for (const [name, re] of CHANNEL_ABBR) if (re.test(raw)) hits.add(name);
  }
  if (hits.size === 1) return { value: [...hits][0], note: '' };
  if (hits.size > 1) return { value: NOT_RECORDED, note: '值内命中多个通道词' };
  return { value: NOT_RECORDED, note: '值内无通道词' };
}

/** 标题行里唯一命中的通道词。 */
function channelFromTitle(title) {
  const hits = new Set();
  for (const [name, re] of CHANNEL_PATTERNS) if (re.test(title)) hits.add(name);
  if (hits.size === 1) return [...hits][0];
  return NOT_RECORDED;
}

/** 自报模型：标注值原样（截断）。 */
function parseModel(raw) {
  if (raw === undefined) return { value: NOT_RECORDED, note: '无标注字段' };
  const text = raw.trim().replace(/^`+/, '').replace(/`+$/, '').replace(/^\*+/, '').replace(/\*+$/, '').trim();
  if (!text) return { value: NOT_RECORDED, note: '值为空' };
  return { value: text.length > 80 ? `${text.slice(0, 77)}…` : text, note: '' };
}

/** 文件名里的 ISO 日期。 */
function dateFromFileName(base) {
  let m = base.match(/^(\d{4})-(\d{2})-(\d{2})(?!\d)/);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = base.match(/(?:^|[^0-9])(\d{4})-(\d{2})-(\d{2})(?!\d)/);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = base.match(/(?:^|[^0-9])(\d{4})(\d{2})(\d{2})(?!\d)/);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  return null;
}

/** 任务号字面量。 */
function idTokens(text) {
  const out = [];
  for (const m of text.matchAll(/\b(?:task|mission)_[A-Za-z0-9]+_\d+\b/g)) out.push(m[0]);
  return out;
}

function pickTaskId(values) {
  const counts = new Map();
  for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1);
  if (counts.size === 0) return null;
  let best = null;
  let bestCount = -1;
  for (const [id, n] of [...counts].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    if (n > bestCount) {
      best = id;
      bestCount = n;
    }
  }
  return best;
}

/* ────────────────────────────── ISO 周 ────────────────────────────── */

const DAY_MS = 86400000;

function isoWeekOf(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  const dayIdx = (dt.getUTCDay() + 6) % 7; // 周一 = 0
  dt.setUTCDate(dt.getUTCDate() - dayIdx + 3); // 本周周四
  const isoYear = dt.getUTCFullYear();
  const jan4 = new Date(Date.UTC(isoYear, 0, 4));
  const jan4Idx = (jan4.getUTCDay() + 6) % 7;
  const firstThursday = new Date(jan4);
  firstThursday.setUTCDate(jan4.getUTCDate() - jan4Idx + 3);
  const week = 1 + Math.round((dt.getTime() - firstThursday.getTime()) / (7 * DAY_MS));
  const monday = new Date(dt.getTime() - 3 * DAY_MS);
  const sunday = new Date(dt.getTime() + 3 * DAY_MS);
  return {
    key: `${isoYear}-W${String(week).padStart(2, '0')}`,
    week,
    isoYear,
    monday: monday.toISOString().slice(0, 10),
    sunday: sunday.toISOString().slice(0, 10),
  };
}

/* ────────────────────────────── 扫描与抽取 ────────────────────────────── */

function walkMarkdown(dir) {
  const out = [];
  const walk = (current) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile() && entry.name.endsWith('.md')) out.push(full);
    }
  };
  walk(dir);
  return out.sort();
}

/** 台账列名提示：表头命中 ≥2 个即认为是台账表。 */
const LEDGER_HEADER_HINTS = [
  (c) => /一次通过|返修|真实测试|自报|通道|车道/.test(c),
  (c) => c === '任务' || /^任务\s*(id|ID|号)$/.test(c),
  // 「越界」只在写范围语义下算台账列（「越界栋数」这类业务字段不算）
  (c) => /越界/.test(c) && /写范围|allowed|次数|文件数|改动文件/.test(c),
  (c) => c.trim().toLowerCase() === 'worker',
];

/** 表头单元格长得像路径的（`src/...`、`core/task/x.ts`）不参与命中判定。 */
function isPathLike(cell) {
  return /[/\\]|\.(ts|tsx|js|mjs|md|json)\b/i.test(cell);
}

/**
 * 台账件（汇总件）判定，两条：
 *  (a) 文件名形如 weekly- / metrics- / daily- / summary- 前缀（含 "weekly-metrics"）；
 *  (b) 结构性判定：文中存在一张 ≥3 列的表，表头命中 ≥2 个台账列名、数据行 ≥3，
 *      且数据行里能认出 ≥2 个不同的任务号（即「一行一任务」的指标台账）。
 * 这类文件与单任务报告同时计入会重复计数，故排除；判定依据全部写在输出里，可复核。
 */
function isLedgerDoc(base, text) {
  if (/^(weekly|metrics|daily|summary)[-_.]/i.test(base)) return true;
  if (/weekly[-_.]metrics/i.test(base)) return true;
  for (const table of splitTables(text)) {
    if (table.length < 4) continue;
    const header = table[0];
    if (header.length < 3) continue;
    const hits = header.filter((c) => !isPathLike(c) && LEDGER_HEADER_HINTS.some((h) => h(c))).length;
    if (hits < 2) continue;
    const dataRows = isSeparatorRow(table[1]) ? table.slice(2) : table.slice(1);
    if (dataRows.length < 3) continue;
    const ids = new Set();
    for (const row of dataRows) for (const id of idTokens(row.join(' '))) ids.add(id);
    if (ids.size >= 2) return true;
  }
  return false;
}

function firstTitleLine(text) {
  for (const line of text.split('\n')) {
    const t = line.trim();
    if (t.startsWith('#')) return t.replace(/^#+\s*/, '').trim();
    if (t !== '') continue;
  }
  return '';
}

/**
 * 同一字段在多处（表格 + 行内）被标注时：把每处都解析一遍。
 * 同一作用域内取值不一致 ⇒ 未记录（不替它挑一个）；
 * 标签带轮次限定（如「R1 一次通过」）与不带限定的分开记账，不互相覆盖。
 */
function parseAcrossSources(entries, parser) {
  if (!entries || entries.length === 0) return { value: NOT_RECORDED, note: '无标注字段' };
  const parsed = entries.map((e) => parser(e.value));
  const byScope = new Map();
  parsed.forEach((p, i) => {
    const scope = entries[i].scope || '';
    if (!byScope.has(scope)) byScope.set(scope, []);
    byScope.get(scope).push(p);
  });
  const resolve = (scope, list) => {
    const good = list.filter((p) => p.value !== NOT_RECORDED);
    const distinct = [...new Set(good.map((p) => p.value))];
    if (distinct.length === 1) {
      const note = good[0].note || list.map((p) => p.note).filter(Boolean).join('；');
      const scopeNote = scope ? `取自 ${scope} 标注` : '';
      return { value: good[0].value, note: [note, scopeNote].filter(Boolean).join('；') };
    }
    if (distinct.length > 1) return { value: NOT_RECORDED, note: `多处取值冲突（${distinct.join(' / ')}）` };
    return { value: NOT_RECORDED, note: list.map((p) => p.note).filter(Boolean).join('；') || '无标注字段' };
  };
  if (byScope.has('')) return resolve('', byScope.get(''));
  const scopes = [...byScope.keys()].sort();
  const resolved = scopes.map((s) => resolve(s, byScope.get(s)));
  const usable = resolved.filter((r) => r.value !== NOT_RECORDED);
  if (usable.length === 1) return usable[0];
  if (usable.length > 1 && new Set(usable.map((r) => r.value)).size === 1) return usable[0];
  return {
    value: NOT_RECORDED,
    note: `轮次间取值不一致（${scopes.map((s, i) => `${s}=${resolved[i].value}`).join(' / ')}）`,
  };
}

/** 抽取单份报告的记录。 */
function extractRecord(relativePath, text, outRelPath) {
  const base = path.basename(relativePath, '.md');
  const title = firstTitleLine(text);
  const tableFields = collectTableFields(text);
  const inlineFields = collectInlineFields(text);
  const fields = mergeFields(tableFields, inlineFields);

  const notes = [];
  const firstValues = fields.get('first');
  const reworkValues = fields.get('rework');
  const violValues = fields.get('viol');
  const testValues = fields.get('test');
  const channelValues = fields.get('channel');
  const modelValues = fields.get('model');
  const dateValues = fields.get('date');
  const taskValues = fields.get('task');

  const first = parseAcrossSources(firstValues, parseFirstPass);
  const rework = parseAcrossSources(reworkValues, (v) => parseCount(v, 'rework'));
  const viol = parseAcrossSources(violValues, (v) => parseCount(v, 'viol'));
  const test = parseAcrossSources(testValues, (v) => parseCount(v, 'test'));

  let channel = parseAcrossSources(channelValues, parseChannel);
  if (channel.value === NOT_RECORDED) {
    // 通道词有时写在「自报模型」字段里（例如 `glm-5.3-flash（上游通道：dsh）`）。
    const fromModel = parseAcrossSources(modelValues, parseChannel);
    if (fromModel.value !== NOT_RECORDED) {
      channel = { value: fromModel.value, note: '自报模型字段内命中' };
    } else if (channel.note === '无标注字段') {
      const fromTitle = channelFromTitle(title);
      if (fromTitle !== NOT_RECORDED) channel = { value: fromTitle, note: '标题行命中' };
    }
  }
  const model = parseModel(modelValues ? modelValues[0].value : undefined);

  // 日期
  let date = null;
  let dateSource = '未记录';
  if (dateValues && dateValues.length) {
    const dates = [...new Set(dateValues
      .map((e) => e.value.match(/(\d{4})-(\d{2})-(\d{2})/))
      .filter(Boolean)
      .map((m) => `${m[1]}-${m[2]}-${m[3]}`))];
    if (dates.length === 1) {
      date = dates[0];
      dateSource = '报告内标注';
    } else if (dates.length > 1) {
      notes.push(`日期：多处取值冲突（${dates.join(' / ')}）`);
    }
  }
  if (!date) {
    const fromName = dateFromFileName(base);
    if (fromName) {
      date = fromName;
      dateSource = '文件名';
    }
  }
  if (!date) dateSource = '未记录';

  // 任务号
  let taskId = null;
  let taskSource = '未记录';
  if (taskValues && taskValues.length) {
    const ids = idTokens(taskValues.map((e) => e.value).join(' '));
    if (ids.length) {
      taskId = ids[0];
      taskSource = '报告内标注';
    }
  }
  if (!taskId) {
    const ids = idTokens(base);
    if (ids.length) {
      taskId = ids[0];
      taskSource = '文件名';
    }
  }
  if (!taskId) {
    const ids = idTokens(text);
    if (ids.length) {
      taskId = pickTaskId(ids);
      taskSource = '正文出现次数最多';
    }
  }

  for (const [name, res] of [['一次通过', first], ['返修轮数', rework], ['越界次数', viol], ['测试数', test]]) {
    if (res.note) notes.push(`${name}：${res.note}`);
  }
  if (channel.note) notes.push(`通道：${channel.note}`);

  return {
    path: relativePath,
    title,
    taskId,
    taskSource,
    date,
    dateSource,
    channel: channel.value,
    model: model.value,
    firstPass: first.value,
    rework: rework.value,
    viol: viol.value,
    test: test.value,
    notes,
    isOutput: outRelPath !== null && relativePath === outRelPath,
  };
}

function scan(dir, outPath) {
  const outRel = path.resolve(outPath).startsWith(path.resolve(dir) + path.sep)
    ? path.relative(path.resolve(dir), path.resolve(outPath))
    : null;
  const files = walkMarkdown(dir);
  const records = [];
  const excluded = [];
  for (const file of files) {
    const relative = path.relative(dir, file);
    const stat = fs.statSync(file);
    if (stat.size === 0) {
      excluded.push({ path: relative, rule: 'E3 空文件' });
      continue;
    }
    const text = fs.readFileSync(file, 'utf8');
    const base = path.basename(relative, '.md');
    if (outRel && relative === outRel) {
      excluded.push({ path: relative, rule: 'E1 输出文件自身（保证幂等）' });
      continue;
    }
    if (isLedgerDoc(base, text)) {
      excluded.push({ path: relative, rule: 'E2 台账/汇总件' });
      continue;
    }
    records.push(extractRecord(relative, text, outRel));
  }
  // 输出文件即使还不存在，也照样登记进排除清单 —— 这样第一次运行的输出就与后续一致（幂等）。
  if (outRel && !excluded.some((e) => e.path === outRel)) {
    excluded.push({ path: outRel, rule: 'E1 输出文件自身（保证幂等）' });
  }
  return { records, excluded };
}

/* ────────────────────────────── 聚合 ────────────────────────────── */

function numOrNull(v) {
  if (v === NOT_RECORDED || v === undefined || v === null) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function aggregate(records, since) {
  const weeks = new Map();
  const undated = [];
  for (const rec of records) {
    if (since && rec.date && rec.date < since) continue;
    if (!rec.date) {
      undated.push(rec);
      continue;
    }
    const iso = isoWeekOf(rec.date);
    if (!weeks.has(iso.key)) weeks.set(iso.key, { iso, records: [] });
    weeks.get(iso.key).records.push(rec);
  }
  const weekList = [...weeks.values()].sort((a, b) => (a.iso.key < b.iso.key ? -1 : 1));

  const channelTotals = new Map();
  const bump = (map, key, rec) => {
    if (!map.has(key)) {
      map.set(key, { channel: key, count: 0, firstYes: 0, rework: 0, viol: 0, test: 0, reworkUnknown: 0, violUnknown: 0, firstUnknown: 0 });
    }
    const row = map.get(key);
    row.count += 1;
    if (rec.firstPass === '是') row.firstYes += 1;
    else row.firstUnknown += 1;
    const r = numOrNull(rec.rework);
    if (r === null) row.reworkUnknown += 1;
    else row.rework += r;
    const v = numOrNull(rec.viol);
    if (v === null) row.violUnknown += 1;
    else row.viol += v;
    const t = numOrNull(rec.test);
    if (t !== null) row.test += t;
  };

  const weekStats = weekList.map((w) => {
    const stats = {
      iso: w.iso,
      records: w.records,
      count: w.records.length,
      withTaskId: w.records.filter((r) => r.taskId).length,
      firstYes: 0,
      firstNo: 0,
      firstUnknown: 0,
      rework: 0,
      reworkUnknown: 0,
      viol: 0,
      violUnknown: 0,
      test: 0,
      testUnknown: 0,
      channels: new Map(),
    };
    for (const rec of w.records) {
      if (rec.firstPass === '是') stats.firstYes += 1;
      else if (rec.firstPass === '否') stats.firstNo += 1;
      else stats.firstUnknown += 1;
      const r = numOrNull(rec.rework);
      if (r === null) stats.reworkUnknown += 1;
      else stats.rework += r;
      const v = numOrNull(rec.viol);
      if (v === null) stats.violUnknown += 1;
      else stats.viol += v;
      const t = numOrNull(rec.test);
      if (t === null) stats.testUnknown += 1;
      else stats.test += t;
      bump(stats.channels, rec.channel, rec);
      bump(channelTotals, rec.channel, rec);
    }
    return stats;
  });

  const allRecords = [...weekList.flatMap((w) => w.records), ...undated];
  const dateSources = new Map();
  for (const rec of allRecords) {
    dateSources.set(rec.dateSource, (dateSources.get(rec.dateSource) ?? 0) + 1);
  }
  return { weekStats, undated, undatedStats: summarizeRecords(undated), channelTotals, dateSources };
}

/** 一组记录的汇总（供「未定周」分组复用）。 */
function summarizeRecords(list) {
  const s = {
    count: list.length,
    withTaskId: list.filter((r) => r.taskId).length,
    firstYes: 0,
    firstNo: 0,
    firstUnknown: 0,
    rework: 0,
    reworkUnknown: 0,
    viol: 0,
    violUnknown: 0,
    testRecorded: 0,
  };
  for (const rec of list) {
    if (rec.firstPass === '是') s.firstYes += 1;
    else if (rec.firstPass === '否') s.firstNo += 1;
    else s.firstUnknown += 1;
    const r = numOrNull(rec.rework);
    if (r === null) s.reworkUnknown += 1;
    else s.rework += r;
    const v = numOrNull(rec.viol);
    if (v === null) s.violUnknown += 1;
    else s.viol += v;
    if (numOrNull(rec.test) !== null) s.testRecorded += 1;
  }
  return s;
}

/* ────────────────────────────── 渲染 ────────────────────────────── */

function mdEscape(s) {
  return String(s).replace(/\|/g, '\\|');
}

function renderSummary({ dir, outPath, records, excluded, agg, since }) {
  const lines = [];
  const rel = (p) => path.relative(REPO_ROOT, p) || p;

  lines.push('# weak-model 指标周汇总');
  lines.push('');
  lines.push('> 本文件由 `scripts/weak-model-weekly.mjs` 自动生成，**只读扫描 `reports/weak-model/` 后覆盖写出**。');
  lines.push('> 文件内不含生成时间戳：同一份输入重复执行得到逐字节相同的输出（幂等）。');
  lines.push('');
  lines.push('## 一、口径速览');
  lines.push('');
  lines.push('- **记录单位**：一份被扫描的报告文件 = 一条记录（不把报告里提到的别的任务拆成多条）。');
  lines.push('- **扫描范围**：`' + mdEscape(rel(dir)) + '/**.md`（含子目录），共 ' + `${records.length}` + ' 份进入统计，' + `${excluded.length}` + ' 份按规则排除（见第五节）。');
  lines.push('- **字段抽取**：只认显式标注（两列表格行 / 行内 `标签：值`），**缺失记「未记录」**，不做任何推断。');
  lines.push('- **日期来源**：报告内标注的日期 → 文件名里的 ISO 日期；都不在则该记录无法定周，列入第四节未解析清单。');
  lines.push('  日期来源分布：' + [...agg.dateSources.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([k, v]) => `${k} ${v}`).join(' · ') + '。');
  lines.push('- **ISO 周**：ISO-8601（周一起始，含 1 月 4 日的周为第 1 周）。');
  if (since) lines.push('- **本次过滤**：`--since ' + since + '`（只统计报告日期 ≥ 该日的记录）。');
  lines.push('');

  lines.push('## 二、按 ISO 周统计');
  lines.push('');
  lines.push('| ISO 周 | 区间（周一–周日） | 任务数 | 含任务号 | 一次通过是 | 一次通过否 | 返修轮数合计 | 越界次数合计 | 一次通过未记录 | 返修未记录 | 越界未记录 | 测试数已记录 |');
  lines.push('|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|');
  for (const w of agg.weekStats) {
    lines.push([
      '',
      w.iso.key,
      `${w.iso.monday} .. ${w.iso.sunday}`,
      w.count,
      w.withTaskId,
      w.firstYes,
      w.firstNo,
      w.rework,
      w.viol,
      w.firstUnknown,
      w.reworkUnknown,
      w.violUnknown,
      w.count - w.testUnknown,
      '',
    ].join(' | ').trim());
  }
  const total = agg.weekStats.reduce(
    (acc, w) => {
      acc.count += w.count;
      acc.withTaskId += w.withTaskId;
      acc.firstYes += w.firstYes;
      acc.firstNo += w.firstNo;
      acc.firstUnknown += w.firstUnknown;
      acc.rework += w.rework;
      acc.reworkUnknown += w.reworkUnknown;
      acc.viol += w.viol;
      acc.violUnknown += w.violUnknown;
      acc.testUnknown += w.testUnknown;
      return acc;
    },
    { count: 0, withTaskId: 0, firstYes: 0, firstNo: 0, firstUnknown: 0, rework: 0, reworkUnknown: 0, viol: 0, violUnknown: 0, testUnknown: 0 },
  );
  lines.push([
    '',
    '**合计**',
    `${agg.weekStats.length} 周`,
    total.count,
    total.withTaskId,
    total.firstYes,
    total.firstNo,
    total.rework,
    total.viol,
    total.firstUnknown,
    total.reworkUnknown,
    total.violUnknown,
    total.count - total.testUnknown,
    '',
  ].join(' | ').trim());
  lines.push('');
  lines.push(`> 合计行只累加**已定周**的记录（${total.count} 条）；未定周的 ${agg.undated.length} 条见第四节。`);
  lines.push('> 「一次通过未记录 / 返修未记录 / 越界未记录」= 该周里这些字段没有显式标注、如实计未记录的份数（**不当 0 计入**）。');
  lines.push('> 「返修轮数合计 / 越界次数合计」只累加**有数字**的记录；「测试数已记录」是**记下了测试条数的份数**（测试条数不跨任务求和——各条记的是各自那次的全量规模，求和没有意义）。');
  lines.push('');

  lines.push('## 三、通道分布');
  lines.push('');
  lines.push('### 3.1 按 ISO 周 × 通道');
  lines.push('');
  lines.push('| ISO 周 | 通道 | 任务数 | 一次通过是 | 返修轮数合计 | 越界次数合计 |');
  lines.push('|---|---|---:|---:|---:|---:|');
  for (const w of agg.weekStats) {
    const rows = [...w.channels.values()].sort((a, b) => (a.channel < b.channel ? -1 : 1));
    if (rows.length === 0) continue;
    for (const row of rows) {
      lines.push(`| ${w.iso.key} | ${mdEscape(row.channel)} | ${row.count} | ${row.firstYes} | ${row.rework} | ${row.viol} |`);
    }
  }
  lines.push('');
  lines.push('### 3.2 全期合计（按通道）');
  lines.push('');
  lines.push('| 通道 | 任务数 | 一次通过是 | 返修轮数合计 | 越界次数合计 | 一次通过未记录 |');
  lines.push('|---|---:|---:|---:|---:|---:|');
  for (const row of [...agg.channelTotals.values()].sort((a, b) => (a.channel < b.channel ? -1 : 1))) {
    lines.push(`| ${mdEscape(row.channel)} | ${row.count} | ${row.firstYes} | ${row.rework} | ${row.viol} | ${row.firstUnknown} |`);
  }
  lines.push('');

  lines.push('## 四、未解析文件清单');
  lines.push('');
  lines.push(`共 ${agg.undated.length} 份文件无法定周（报告日期未记录），故不计入第二节的周统计。它们仍被扫描、仍列在此处，避免静默消失。`);
  lines.push('');
  lines.push(`未定周这批的字段合计：任务数 ${agg.undatedStats.count} · 一次通过是 ${agg.undatedStats.firstYes} · 否 ${agg.undatedStats.firstNo} · 未记录 ${agg.undatedStats.firstUnknown} · 返修轮数合计 ${agg.undatedStats.rework}（未记录 ${agg.undatedStats.reworkUnknown}）· 越界次数合计 ${agg.undatedStats.viol}（未记录 ${agg.undatedStats.violUnknown}）· 测试数已记录 ${agg.undatedStats.testRecorded}`);
  lines.push('');
  if (agg.undated.length === 0) {
    lines.push('（无）');
  } else {
    lines.push('| 文件 | 任务号 | 通道 | 一次通过 | 返修轮数 | 越界次数 | 测试数 | 备注 |');
    lines.push('|---|---|---|---|---|---:|---:|---|');
    for (const rec of [...agg.undated].sort((a, b) => (a.path < b.path ? -1 : 1))) {
      lines.push([
        '',
        `\`${mdEscape(rec.path)}\``,
        rec.taskId ?? NOT_RECORDED,
        mdEscape(rec.channel),
        mdEscape(rec.firstPass),
        mdEscape(rec.rework),
        mdEscape(rec.viol),
        mdEscape(rec.test),
        mdEscape(rec.notes.join('；') || '—'),
        '',
      ].join(' | ').trim());
    }
  }
  lines.push('');

  lines.push('## 五、排除清单');
  lines.push('');
  lines.push('| 文件 | 排除规则 |');
  lines.push('|---|---|');
  for (const item of [...excluded].sort((a, b) => (a.path < b.path ? -1 : 1))) {
    lines.push(`| \`${mdEscape(item.path)}\` | ${mdEscape(item.rule)} |`);
  }
  lines.push('');
  lines.push('> E2 台账/汇总件：文件名形如 `weekly-*` / `metrics-*` / `daily-*` / `summary-*`，或文中存在一张 ≥3 列、');
  lines.push('> 表头命中 ≥2 个台账列名（任务 / 通道 / 车道 / 一次通过 / 返修 / 真实测试 / 自报 / 写范围越界 / worker）、');
  lines.push('> 数据行 ≥3 且行里能认出 ≥2 个不同任务号的表——这类是「一行一任务」的指标台账，');
  lines.push('> 与单任务报告同时计入会重复计数，故排除。');
  lines.push('> 需要那些台账的口径时直接看文件本身（本汇总不替代它们，只是不重复计数）。');
  lines.push('');

  lines.push('## 六、逐单明细');
  lines.push('');
  lines.push('| 文件 | 任务号 | 日期 | 日期来源 | 通道 | 自报模型 | 一次通过 | 返修轮数 | 越界次数 | 测试数 | 备注 |');
  lines.push('|---|---|---|---|---|---|---|---|---:|---:|---|');
  const all = [...agg.weekStats.flatMap((w) => w.records), ...agg.undated].sort((a, b) => {
    if (a.date && b.date && a.date !== b.date) return a.date < b.date ? -1 : 1;
    if (a.date && !b.date) return -1;
    if (!a.date && b.date) return 1;
    return a.path < b.path ? -1 : 1;
  });
  for (const rec of all) {
    lines.push([
      '',
      `\`${mdEscape(rec.path)}\``,
      rec.taskId ?? NOT_RECORDED,
      rec.date ?? NOT_RECORDED,
      rec.dateSource,
      mdEscape(rec.channel),
      mdEscape(rec.model),
      mdEscape(rec.firstPass),
      mdEscape(rec.rework),
      mdEscape(rec.viol),
      mdEscape(rec.test),
      mdEscape(rec.notes.join('；') || '—'),
      '',
    ].join(' | ').trim());
  }
  // 末尾不留多余空行：git diff --check 会把「EOF 空行」判红（new blank line at EOF）。
  // 正文内部的空行照旧，只把尾部连续换行收敛成一个结尾换行。
  return `${lines.join('\n').replace(/\n+$/, '')}\n`;
}

/* ────────────────────────────── 主流程 ────────────────────────────── */

function explainRecord(dir, target) {
  const files = walkMarkdown(dir);
  const abs = path.isAbsolute(target) ? target : path.resolve(dir, target);
  const hit = files.filter((f) => f === abs || path.relative(dir, f) === path.relative(dir, abs) || path.basename(f) === target);
  if (hit.length === 0) {
    console.error(`找不到文件：${target}（在 ${dir} 下没找到同名 Markdown）`);
    return 1;
  }
  const file = hit[0];
  const text = fs.readFileSync(file, 'utf8');
  const rec = extractRecord(path.relative(dir, file), text, null);
  console.log(JSON.stringify(rec, null, 2));
  return 0;
}

/**
 * 自检：用合成夹具跑一遍真实进程，验抽取口径（只写临时目录，不碰仓内任何文件）。
 * 覆盖：显式标注字段 / 缺失记未记录 / 未决措辞 / 无日期不定周 / 台账件排除 /
 *       ISO 周边界 / 输出文件自排除 / 重复执行幂等。
 */
function runSelftest() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'weak-model-weekly-selftest-'));
  const scanDir = path.join(root, 'weak-model');
  fs.mkdirSync(scanDir, { recursive: true });
  const write = (name, body) => fs.writeFileSync(path.join(scanDir, name), body, 'utf8');

  write('2026-12-14-full.md', [
    '# 合成夹具 · 字段齐全',
    '',
    '| 项 | 值 |',
    '|---|---|',
    '| 任务号 | task_9000000000001_1 |',
    '| 日期 | 2026-12-14 |',
    '| 通道 | dsh |',
    '| 自报模型 | glm-5.3-flash（上游通道：dsh） |',
    '| 一次通过 | 是 |',
    '| 返修轮数 | 1 |',
    '| 越界次数 | 0 |',
    '| 测试数 | 42 |',
    '',
  ].join('\n'));

  write('2026-12-15-missing.md', [
    '# 合成夹具 · 只标了任务号与日期',
    '',
    '- 任务号：task_9000000000002_2',
    '- 日期：2026-12-15',
    '',
  ].join('\n'));

  write('2026-12-15-pending.md', [
    '# 合成夹具 · 未决措辞',
    '',
    '- 日期：2026-12-15',
    '- 一次通过：待父会话复核',
    '- 返修轮数：待 R2（收编排队中）',
    '',
  ].join('\n'));

  write('no-date-mixed.md', [
    '# 合成夹具 · 没有日期',
    '',
    '- 任务号：task_9000000000003_3',
    '- 一次通过：否',
    '- 返修轮数：2',
    '',
  ].join('\n'));

  write('2026-12-13-boundary.md', [
    '# 合成夹具 · ISO 周边界（周日）',
    '',
    '- 日期：2026-12-13',
    '- 任务号：task_9000000000007_7',
    '',
  ].join('\n'));

  const ledgerTable = [
    '| 任务 | 通道 / 模型 | 一次通过 | 返修轮数 | 越界次数 |',
    '|---|---|---|---|---|',
    '| task_9000000000004_4 | dsh / glm | 是 | 0 | 0 |',
    '| task_9000000000005_5 | kimi / glm | 否 | 1 | 0 |',
    '| task_9000000000006_6 | openclaw / glm | 是 | 0 | 1 |',
    '',
  ].join('\n');
  write('weekly-2026-12-14.md', `# 合成台账 · 文件名规则\n\n${ledgerTable}`);
  write('ledger-structural.md', `# 合成台账 · 结构规则\n\n${ledgerTable}`);

  const outFile = path.join(scanDir, 'WEEKLY-summary.md');
  const run = () => spawnSync(process.execPath, [SCRIPT_PATH, '--dir', scanDir, '--out', outFile], { encoding: 'utf8' });
  const first = run();
  const firstText = fs.readFileSync(outFile, 'utf8');
  const second = run();
  const secondText = fs.readFileSync(outFile, 'utf8');

  const checks = [];
  const check = (name, ok, detail = '') => checks.push({ name, ok: Boolean(ok), detail });

  check('退出码 0', first.status === 0, `status=${first.status} ${first.stderr || ''}`);
  check('第二次退出码 0', second.status === 0, `status=${second.status} ${second.stderr || ''}`);
  check('输出文件非空', firstText.length > 0, `${firstText.length} 字节`);
  check('重复执行逐字节一致', firstText === secondText, '两次输出 diff');
  check('输出文件自身被自排除', secondText.includes('E1 输出文件自身'), 'E1 未命中');
  check('输出末尾无多余空行', firstText.endsWith('\n') && !/\n\n$/.test(firstText), `末尾字节=${JSON.stringify(firstText.slice(-4))}`);

  const w50 = firstText.split('\n').find((l) => l.startsWith('| 2026-W50 |')) || '';
  const w51 = firstText.split('\n').find((l) => l.startsWith('| 2026-W51 |')) || '';
  check('2026-12-13 落在 2026-W50', w50.includes('| 2026-W50 |'), w50.slice(0, 120));
  check('2026-12-14/15 落在 2026-W51', w51.includes('| 2026-W51 |'), w51.slice(0, 120));

  const fullRow = firstText.split('\n').find((l) => l.includes('`2026-12-14-full.md`') && l.startsWith('|')) || '';
  check('字段齐全的报告全部抽到', fullRow.includes('| 是 |') && fullRow.includes('| 1 |') && fullRow.includes('| 42 |'), fullRow.slice(0, 200));
  check('字段齐全的报告通道抽到', fullRow.includes('| dsh |'), fullRow.slice(0, 200));

  const missingRow = firstText.split('\n').find((l) => l.includes('`2026-12-15-missing.md`') && l.startsWith('|')) || '';
  check('缺失字段记「未记录」', missingRow.includes('| 未记录 |'), missingRow.slice(0, 200));

  const pendingRow = firstText.split('\n').find((l) => l.includes('`2026-12-15-pending.md`') && l.startsWith('|')) || '';
  check('未决措辞记「未记录」', pendingRow.includes('| 未记录 |'), pendingRow.slice(0, 200));

  check('无日期的文件进未解析清单', firstText.includes('`no-date-mixed.md`'), '未解析清单缺该文件');
  check('台账件（文件名规则）被排除', firstText.includes('`weekly-2026-12-14.md` | E2'), '排除清单缺该文件');
  check('台账件（结构规则）被排除', firstText.includes('`ledger-structural.md` | E2'), '排除清单缺该文件');
  check('台账件的行没被当成任务计入', !firstText.includes('task_9000000000004_4'), '台账行泄漏进明细');

  fs.rmSync(root, { recursive: true, force: true });

  let failed = 0;
  for (const c of checks) {
    if (!c.ok) failed += 1;
    console.log(`${c.ok ? '✅' : '❌'} ${c.name}${c.ok || !c.detail ? '' : ` —— ${c.detail}`}`);
  }
  console.log(`自检：${checks.length - failed}/${checks.length} 通过`);
  return failed === 0 ? 0 : 1;
}

function main(argv) {
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (err) {
    console.error(`参数错误：${err.message}`);
    console.error(usage());
    return 1;
  }
  if (opts.help) {
    console.log(usage());
    return 0;
  }
  if (opts.selftest) {
    return runSelftest();
  }
  if (opts.explain) {
    return explainRecord(opts.dir, opts.explain);
  }
  if (!fs.existsSync(opts.dir) || !fs.statSync(opts.dir).isDirectory()) {
    console.error(`扫描目录不存在：${opts.dir}`);
    return 1;
  }

  const { records, excluded } = scan(opts.dir, opts.out);
  if (records.length === 0) {
    console.error(`扫描目录里没有可统计的 Markdown 报告：${opts.dir}`);
    return 1;
  }
  const agg = aggregate(records, opts.since);
  const text = renderSummary({ dir: opts.dir, outPath: opts.out, records, excluded, agg, since: opts.since });

  fs.mkdirSync(path.dirname(opts.out), { recursive: true });
  fs.writeFileSync(opts.out, text, 'utf8');

  const totalWeeks = agg.weekStats.length;
  const totalRecords = agg.weekStats.reduce((n, w) => n + w.count, 0);
  console.log(`扫描目录：${opts.dir}`);
  console.log(`纳入统计：${records.length} 份 · 排除：${excluded.length} 份 · 已定周 ${totalRecords} 条（${totalWeeks} 个 ISO 周）· 未定周 ${agg.undated.length} 条`);
  console.log(`周报已写出：${opts.out}`);
  if (opts.stdout) console.log(text);
  return 0;
}

process.exit(main(process.argv.slice(2)));

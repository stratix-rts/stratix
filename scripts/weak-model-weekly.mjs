#!/usr/bin/env node
/**
 * weak-model 周报指标统计脚本（机器初稿）
 * =============================================================================
 * 用途
 *   扫描 `reports/weak-model/*.md`（根目录单层），逐份抓取 worker 自报指标，
 *   聚合出「表 A · 按 worker」「表 B · 按池」「存疑清单」三节 markdown 初稿，
 *   输出到 stdout。父会话在此初稿上做严格判定修正（一次通过证据、池归属）。
 *
 * 依赖
 *   仅 node 内建（node:fs / node:path / node:process / node:url），零 npm 依赖。
 *   运行：node scripts/weak-model-weekly.mjs（仓库根）；node >= 20。
 *
 * -----------------------------------------------------------------------------
 * 统计口径（与 reports/weak-model/weekly-2026-12-12.md 的「聚合口径」对齐）
 * -----------------------------------------------------------------------------
 * 1. 统计单位
 *    根目录一份独立按单报告记一个执行单。子目录（evidence/ screenshots/ …）不参与
 *    扫描。同一文件追加 R2/R3/... 时取文件末尾的最终口径，不取 R1 初值；跨文件的
 *    R1/R2 报告各自保留（文件名里的 R2 不等于「本文件内返修 1 轮」）。
 *
 * 2. 一次通过（严格确认数，不是「剩下的都算失败」）
 *    判定为「一次通过」需同时满足：
 *      a. 报告里有一次通过的正向声明（「一次通过 / 首轮通过 / 一次成立」且没有被
 *         待定/否定措辞覆盖）；
 *      b. 该声明属于首轮（轮次标记为空或恰好 R1；R1b / R1c / R2 及以后不算首轮）；
 *      c. 返修轮数 = 0、越界次数 = 0、配额/熔断致死 = 0；
 *      d. 报告内有父会话合并证据（「已合并 master」「已并入 master」「已推远端」…）。
 *    缺 (d) 而 (a)(b)(c) 成立 ⇒ 归入存疑清单 A 组（**疑似**一次通过，缺合并证据）。
 *    出现明确未通过证据（verification failed / aborted / 未全绿 / 超时 / 0-1 等）
 *    ⇒ **明确未通过**，不进存疑清单。
 *    ⚠ 结构性限制：父会话的合并证据有一部分来自「同日结的 PR/master 记录或后续发版
 *    报告」，跨报告的交叉核对单脚本做不到。因此严格列会比人工周报偏小，
 *    差额集中在存疑清单 A 组，等父会话按外部证据提升。
 *
 * 3. 返修轮数
 *    优先取报告里显式写的数字（`返修轮数：2`、`返修 0 轮`、`质量返修 = 1`…），
 *    取文件中最后一次出现的值为最终口径；worker 同一轮施工里的自纠不计。
 *    没有显式数字时，只在**正文里**同时出现「返修」与轮次标记（R2/R3…）时推算
 *    （n-1 轮）；文件名里的 R2/R3 是「这是第几轮的独立报告」，不当作本文件内返修。
 *
 * 4. 越界次数
 *    只认**写范围**语境的越界：`越界次数` / `越界文件数` / `越界（写范围外）…` /
 *    `G2 越界` / `写范围外` / `越界（allowed 之外）…` 这类复合写法，以及裸「越界」
 *    但同一行出现写范围线索（写范围 / allowed / G2 / 文件数 / 改动文件）的情况。
 *    UI 溢出、像素越界（`usedRows 越界 → 实测越界 96px`）不算写范围越界。
 *    优先「越界次数」显式值，其次「越界文件数」（按文件数计）。事后补授权不抹掉原越界。
 *
 * 5. 配额/熔断致死（单列，不计入质量失败）
 *    只认**执行被打断**的证据：同一行里同时出现配额/限流词（429、quota_exhausted、
 *    Token Plan、额度耗尽、配额耗尽、熔断…）与中断词（打断、中断、失败、超时、
 *    被杀、快速失败、零改动…）。同一行按行内轮次标记分次计数，R1 / R2 / R2b 各记
 *    一次；报告标题本身就是限流熔断实现单（修复 / 实现 / 治理 / 持久化…）时记 0。
 *    功能实现报告里的限流测试、分类探针不计。
 *
 * 6. 模型 / Harness / 池
 *    池归属按报告内「自报模型 / Harness / 通道」判定，不从目录名或文件名猜测。
 *    投票权重：标题命中 5 分、自报段命中 3 分、模型前缀命中 3 分、全文出现 1 分；
 *    同分时按 dsh > kimi > claude-code > minimax > openclaw 的固定优先级。
 *    报告内完全没有模型 / Harness / 通道线索时，退回「worker → 池」的观测映射
 *    （从本目录报告多数派统计得出，与 weekly-2026-12-12.md 一致），并在附录里
 *    单列这些文件供父会话复核；仍判不出来写 `unknown`（worker 名记「未具名」）。
 *
 * 7. 存疑处理
 *    证据不足只影响「一次通过」这一项，不猜成通过，也不直接判质量失败：
 *      A 组 = 自称首轮一次通过、零返修/零越界/零配额，但缺父会话合并证据；
 *      B 组 = 无返修/无越界/无配额事故，但也拿不出一次通过的肯定声明。
 *    两者都已计入任务数，**未**计入一次通过数；**都不是失败**。
 *
 * 8. 排除
 *    - `weekly-*`（周报自身）、本单自己的报告（正文含本脚本名或 --self-task 任务号）；
 *    - 文件名形如 `weekly- / metrics- / night- / summary- / daily-` 开头、
 *      `YYYY-MM-DD.md`、含 `-roundN.md` 的汇总件；
 *    - 标题含 日结 / 周报 / 日报 / 战报 / 综述 / 合记 / 总览 / 复盘 的汇总件；
 *    - 含「≥2 行数据行」指标汇总表的文件（一张表多单 ⇒ 不是单按单报告）；
 *    - 去掉空行后不足 2 行的空壳文件；
 *    - `--exclude <glob>` 指定的文件。
 *    排除清单会打进输出末尾的附录，父会话可用 `--include` / `--exclude` 覆盖。
 *
 * 用法
 *   node scripts/weak-model-weekly.mjs [--since YYYY-MM-DD] [--dir <目录>]
 *                                   [--out <文件>] [--exclude <glob>] [--include <glob>]
 *                                   [--self-task <任务号>] [--explain <文件>]
 *                                   [--help]
 * =============================================================================
 */

import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const SCRIPT_NAME = 'weak-model-weekly.mjs';
const SCRIPT_PATH = fileURLToPath(import.meta.url);
const REPO_ROOT = path.resolve(path.dirname(SCRIPT_PATH), '..');
const DEFAULT_REPORT_DIR = path.join(REPO_ROOT, 'reports', 'weak-model');

/** worker 名册（父会话「寻迹」不在册，它是复核方不是执行方）。 */
const WORKER_ROSTER = [
  '负暄', '观澜', '绘岚', '衡镜', '衡宇', '砚青', '砌墨', '拾薪',
  '试锋', '试墨', '织素', '垒青', '验潮', '织云', '执矩', '筑衡',
];

/**
 * worker → 池 的观测映射（兜底用）。
 * 来源：本目录 653 份报告里按「自报模型 / Harness / 通道」投票的多数派，
 * 与 weekly-2026-12-12.md 的表 A / 表 B 配对一致；仅在报告内毫无池线索时启用，
 * 命中的文件会在附录里单列，供父会话复核。
 */
const WORKER_POOL_HINT = {
  负暄: 'openclaw',
  观澜: 'claude-code',
  绘岚: 'kimi',
  衡镜: 'kimi',
  衡宇: 'claude-code',
  砚青: 'claude-code',
  砌墨: 'openclaw',
  拾薪: 'claude-code',
  试锋: 'dsh',
  试墨: 'minimax',
  垒青: 'kimi',
  验潮: 'openclaw',
  织云: 'claude-code',
  执矩: 'claude-code',
  筑衡: 'openclaw',
};

/** 池的固定顺序（同时用作同分优先级）。 */
const POOL_ORDER = ['dsh', 'kimi', 'claude-code', 'minimax', 'openclaw', 'unknown'];

/** 池未具名时的展示名，对齐周报表 A 的写法。 */
const POOL_UNTITLED_LABEL = {
  dsh: '未具名（DSH）',
  kimi: '未具名（kimi）',
  'claude-code': '未具名（Claude Code）',
  minimax: '未具名（minimax）',
  openclaw: '未具名（OpenClaw）',
  unknown: '未具名',
};

/** 池标记词。dsh 收紧，避免命中 dsh-endpoint-smoke 这类脚本名。 */
const POOL_MARKERS = [
  { pool: 'dsh', re: /\bDSH\b|\bdsh\s*(?:通道|池)|(?<![A-Za-z0-9-])dsh\s*[（(·,/]/ },
  { pool: 'kimi', re: /kimi[- ]?code|\bkimi\b/i },
  { pool: 'claude-code', re: /claude[- ]?code|\bCC\s*(?:通道|池|worker)/i },
  { pool: 'minimax', re: /\bmcode\b/i },
  { pool: 'openclaw', re: /openclaw|current model identity|当前模型标识|运行时上下文|minimax-portal/i },
];

/** 模型标识前缀 ⇒ 池。 */
const MODEL_PREFIX_POOL = [
  { re: /^newapi\//, pool: 'openclaw' },
  { re: /^minimax-portal\//, pool: 'openclaw' },
  { re: /^kimi-code\//, pool: 'kimi' },
  { re: /^kimi\//, pool: 'kimi' },
  { re: /^claude-code\//, pool: 'claude-code' },
];

/** 裸模型名 ⇒ 池（只收周报里已确认过的两种）。 */
const BARE_MODEL_POOL = [
  { re: /^glm-5\.3-flash$/, pool: 'dsh' },
  { re: /^glm-5\.4$/, pool: 'openclaw' },
];

/**
 * 模型标识识别。刻意收紧：带前缀的整体吃下（newapi/glm-5.4），裸模型名后面不许再
 * 跟 `-`/`.`/字母数字，避免把 `qwen4-t1-bugfix.md`、`glm-5.3-flash.json`、
 * `qwen4_t1_typecheck.log` 这类文件名/日志名当模型。
 */
const MODEL_TOKEN_RE =
  /(?:(?:newapi|minimax-portal|kimi-code|claude-code|dsh)\/[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?)|(?:glm-[0-9](?:\.[0-9]+)?(?:-[a-z0-9]+)?(?![-.\w]))|(?:qwen4(?:-35b-a3b)?(?![-.\w]))|(?:MiniMax-M[0-9](?:\.[0-9]+)?(?:-[A-Za-z0-9]+)?(?![-.\w]))|(?:k3\.1-pro(?![-.\w]))|(?:kimi-k[0-9][0-9A-Za-z.]*(?![-.\w]))/g;

/** 一次通过声明的关键词。 */
const FIRST_PASS_KEYWORDS = /一次通过|首轮通过|一次成立/;
/** 一次通过声明里的待定措辞（优先于正负判定）。 */
const FP_PENDING = /待父|待复|待审|待定|未判定|未评审|未复核|不预写|不确定|未知/;
/** 一次通过声明里的否定措辞。 */
const FP_NEGATIVE = /否|0\s*\/\s*1|未通过|不通过|不是|并非|未全绿|未过|aborted|verification[_ ]failed|超时|失败|✗|❌/;

/** 配额 / 限流词。 */
const QUOTA_TOKEN = /429|quota[_ -]?exhausted|Token\s*Plan|token\s*plan|额度耗尽|配额耗尽|配额用尽|配额窗口|额度窗口|限流|熔断|rate[\s_-]?limit/i;
/** 执行被打断的中断词。 */
const QUOTA_DEATH_CTX = /打断|中断|失败|超时|被杀|快速失败|撞\s*429|中止|终止|零改动|零交付|未交付|死/;
/** 实现语境（限流熔断的实现/测试/设计不算执行被打断）。 */
const QUOTA_IMPLEMENTATION = /rate-limit-breaker|breaker\.ts|__tests__|\.test\.ts|jest|单测|单元测试|探针|分类|断言|用例|回归|设计|契约|白名单|词表|埋点|重试|退避|冷却|持久化|恢复|熔断器|限流结算/;
/** 标题本身就是限流熔断实现单。 */
const QUOTA_SUBJECT_IMPL = /(熔断|限流|quota|rate[\s-]?limit|breaker)/i;
/** 标题里表示「这是实现单」的另一半。 */
const QUOTA_SUBJECT_IMPL2 = /(修复|实现|持久化|half-open|恢复|治理|语义|可观测|状态机|跨服务)/i;

/**
 * 返修轮数显式数值。
 * 关键：数字必须是一个独立 token，且「返修」与数字之间只允许结构性字符
 * （空白 / * / 冒号 / 等号 / 竖线 / 轮数 / 次数 / 记录 / 第 / 为 / 共）。
 * 否则「返修（`task_1797401755288_30`）」「返修后复跑退出码 0」「返修，R1 中断原因为基建 42」
 * 这类文本会把任务号、退出码、行号当成轮数。
 */
const REWORK_NUM_RE =
  /返修[\s\*：:=＝|轮数次记录第为共]*?(?<!\w)(\d{1,2})(?!\w)/g;

/**
 * 越界：只认写范围语境的复合写法。
 * 复合写法自带「次数 / 文件数 / 写范围外 / allowed 之外 / G2 越界 / write_scope_violation」
 * 等限定词；裸「越界」另走一条路（同一行必须出现写范围线索）。
 */
const SCOPE_COMPOUND_RE =
  /(越界次数|越界文件数|越界改动|越界修改|越界\s*[（(][^）)]{0,24}[）)]|G2\s*越界|写范围外|allowed\s*之外)/g;
/**
 * `write_scope_violation` 只在带「个 / 文件」计数单位时才算越界次数。
 * 单独出现时（尤其是「failureCode 分布直方图」这种表）不是本单的越界计数。
 */
const SCOPE_VIOLATION_CODE_RE = /write_scope_violation/g;
/** 裸「越界」：只有同一行出现写范围线索才算。 */
const SCOPE_BARE_RE = /越界/g;
/** 写范围线索。 */
const SCOPE_CONTEXT_RE = /写范围|合同外|allowed|G2|文件|次数|范围外|paths\b/i;
/** 复合写法后紧跟的结构化尾巴。 */
const SCOPE_TAIL_RE =
  /^\s*(?:\([^)）]{0,14}\))?(?:\s*(?:文件数|次数|改动|修改))*?\s*(?:\s*\|)?\s*(?:[：:=＝]\s*)?\**\s*(?<!\w)(\d{1,3})\b/;
/** 复合写法后允许一小段散文（不跨句号 / 分号 / 破折号），数字后面必须带计数单位。 */
const SCOPE_LOOSE_RE = /^\s*(?:\([^)）]{0,14}\))?[^。\n；;—–]{0,20}?(?<!\w)(\d{1,3})\s*(?:个|次|文件|处)/;
/** 同上，但单位只认「个 / 文件」。 */
const SCOPE_LOOSE_FILES_RE = /^\s*(?:\([^)）]{0,14}\))?[^。\n；;—–]{0,20}?(?<!\w)(\d{1,3})\s*(?:个|文件)/;
/** 「N 个写范围外 / 合同外 文件」——数字在关键词**前面**。 */
const SCOPE_PREFIX_RE =
  /(?<!\w)(\d{1,3})\s*个?\s*(?:写范围外|合同外|allowed\s*之外)[^。\n；;]{0,12}(?:文件|改动|文件数)?/;
/** 「实为 6 个……」这类**更正**写法——数字前面带更正词，优先级最高。 */
const SCOPE_CORRECTED_RE = /(?:实为|更正为|修正为|实际为|应为|实际是)\s*\**\s*(?<!\w)(\d{1,3})\s*(?:个|次|文件|处)?/;

/**
 * 文件级「明确未通过」证据（保守）。
 * 只收**交付层面**的说法；“aborted / verification_failed” 这类 failureCode 名字在实现类
 * 报告里大量出现（谈的是失败语义本身，不是本单被中止），故不采用。
 */
const FILE_NEGATIVE_RE =
  /未达到合同全绿|不算[「“]?全绿交付|未全绿交付|交付不算全绿|verification[_ ]failed|超时被杀|被执行超时|执行超时被杀/;

/** 轮次标记（R1 / R2 / R2b / R1c）。 */
const ROUND_RE = /\bR(\d)([a-z])?\b/g;

/** 同一行里并列的轮次写法（R1 / R1b、R1 + R2）——它们共享同一个中断语境。 */
const ROUND_LIST_RE = /\bR(\d)([a-z])?\s*[/＋+]\s*R(\d)([a-z])?\b/g;

/** 父复核 / 父验 / 复核结论 段标题。 */
const PARENT_REVIEW_HEADING = /^#{1,6}\s*[^\n]*(父会话复核|父复核|父验|父会话验收|复核结论|父验记录)\s*$/;

/**
 * 合并证据（父会话把交付并回基线）。
 * 「合并进」必须跟 master，否则会误抓「合并进既有 import 行」这种用法。
 */
const MERGE_EVIDENCE_RE =
  /已合并\s*(?:进|到|入)?\s*`?master|已并入\s*`?master|合入\s*`?master|合并进\s*`?master|并回\s*`?master|已合\s*`?master|merged\s+into\s+master|已推远端|已推送|已\s*push\b|血统[^\n]{0,12}merged/i;

/** 汇总件文件名。 */
const SUMMARY_BASENAME_RE = /^(weekly|metrics|night|summary|daily)-|^\d{4}-\d{2}-\d{2}\.md$|-round\d*\.md$/i;
/** 汇总件标题。 */
const SUMMARY_TITLE_RE = /日结|周报|日报|战报|综述|合记|总览|复盘/;

/* ------------------------------------------------------------------ 工具函数 */

function parseArgs(argv) {
  const opts = {
    help: false,
    since: null,
    dir: DEFAULT_REPORT_DIR,
    out: null,
    exclude: [],
    include: [],
    explain: null,
    selfTask: process.env.STRATIX_TASK_ID || null,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    const next = () => {
      const v = argv[i + 1];
      if (v === undefined) throw new Error(`选项 ${a} 缺少参数`);
      i += 1;
      return v;
    };
    switch (a) {
      case '-h':
      case '--help':
        opts.help = true;
        break;
      case '--since':
        opts.since = next();
        break;
      case '--dir':
        opts.dir = path.resolve(next());
        break;
      case '--out':
        opts.out = path.resolve(next());
        break;
      case '--exclude':
        opts.exclude.push(next());
        break;
      case '--include':
        opts.include.push(next());
        break;
      case '--explain':
        opts.explain = next();
        break;
      case '--self-task':
        opts.selfTask = next();
        break;
      default:
        throw new Error(`未知参数：${a}（--help 看用法）`);
    }
  }
  if (opts.since && !/^\d{4}-\d{2}-\d{2}$/.test(opts.since)) {
    throw new Error(`--since 需要 YYYY-MM-DD，收到：${opts.since}`);
  }
  return opts;
}

function usage() {
  return `weak-model 周报指标统计脚本（机器初稿）

用法
  node scripts/weak-model-weekly.mjs [选项]

选项
  --since YYYY-MM-DD   只统计文件 mtime 在该日期（含）之后的报告
  --dir <目录>         报告目录（默认 reports/weak-model）
  --out <文件>         把 markdown 写到文件（默认写 stdout）
  --exclude <glob>     额外排除匹配的文件名 glob（可重复）
  --include <glob>     强制纳入匹配的文件名 glob（可重复，优先于排除规则）
  --self-task <任务号>  本单任务号；正文含该任务号的报告视为「本单自己的报告」并跳过
  --explain <文件>     打印单份报告的抓取明细与证据行（抽样核对用）
  -h, --help           打印本帮助

口径摘要
  统计单位  根目录一份独立按单报告 = 一个执行单；子目录不扫；同文件 R2/R3 取末尾最终口径。
  一次通过  首轮（G1/G2 即过）+ 零返修/零越界/零配额致死 + 报告内有父会话合并证据，
            四者同时成立才算。缺合并证据 ⇒ 存疑 A 组（疑似），不猜成通过；
            有明确未通过证据 ⇒ 明确未通过，不进存疑。
  返修轮数  取显式数字的末次出现值；无数字则只在正文里「返修 + 轮次标记」共现时推算，
            文件名里的 R2/R3 是独立轮次报告，不当作本文件内返修。
  越界次数  只认写范围语境（越界次数 / 越界文件数 / 写范围外 / allowed 之外 / G2 越界）；
            UI 像素越界不算。优先「越界次数」，其次「越界文件数」（按文件数计）。
  配额致死  只认「配额/限流词 + 中断词」同现的执行被打断证据，按轮次分次计；
            限流熔断实现单 / 限流测试 / 分类探针不计。此列不计入质量失败。
  池归属    按报告内自报模型 / Harness / 通道判定，不从文件名猜；报告内无线索时退回
            worker→池 的观测映射并在附录单列；仍读不到记 unknown。
  排除      weekly-*、本单自己的报告、汇总件（日报/周报/round/多单指标表）、空壳文件。
  全口径与脚本头注释一致。
`;
}

function toPosix(p) {
  return p.split(path.sep).join('/');
}

function globToRegExp(glob) {
  const escaped = glob.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.');
  return new RegExp(`^${escaped}$`);
}

/** markdown 表格行拆单元格。 */
function splitRow(line) {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|')) s = s.slice(0, -1);
  return s.split('|').map((c) => c.trim());
}

function isSeparatorRow(line) {
  return /^\|[\s:\-|]+\|?$/.test(line.trim());
}

/**
 * 找「指标汇总表」：表头同时含 一次通过 / 返修 / 越界，且列数 ≥ 5。
 */
function findMetricTables(lines) {
  const tables = [];
  let i = 0;
  while (i < lines.length) {
    if (!lines[i].trim().startsWith('|')) {
      i += 1;
      continue;
    }
    let j = i;
    while (j < lines.length && lines[j].trim().startsWith('|')) j += 1;
    const block = lines.slice(i, j);
    if (block.length >= 2 && isSeparatorRow(block[1])) {
      const header = splitRow(block[0]);
      const joined = header.join(' ');
      const looksLikeHeader =
        header.length >= 5 &&
        joined.includes('一次通过') &&
        joined.includes('返修') &&
        joined.includes('越界') &&
        !header.some((c) => c.includes('。') || c.includes('；'));
      if (looksLikeHeader) {
        tables.push({ header, rows: block.slice(2).filter((r) => !isSeparatorRow(r)).map(splitRow) });
      }
    }
    i = j;
  }
  return tables;
}

/** 取文件第一行 H1。 */
function firstHeading(lines) {
  return lines.find((l) => l.startsWith('# ')) || '';
}

/** 截断并压平单行，供摘要表使用。 */
function clip(text, max = 180) {
  const flat = String(text).replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

/* ------------------------------------------------------------- 单份报告抓取 */

function extractWorker(ctx) {
  const { text, title } = ctx;
  let best = null;
  for (const name of WORKER_ROSTER) {
    let from = 0;
    for (;;) {
      const idx = text.indexOf(name, from);
      if (idx < 0) break;
      from = idx + name.length;
      const before = text.slice(Math.max(0, idx - 40), idx);
      const after = text.slice(idx + name.length, idx + name.length + 30);
      let score = 0;
      if (/(角色|执行者|作者|身份|执行|worker|Worker|通道内)/.test(before)) score += 3;
      // 「（dsh / 试锋）」「（kimi-code / k3.1-pro · 衡镜）」这类名单写法。
      if (/(dsh|kimi|claude|openclaw|minimax|mcode|通道|池|harness)/i.test(before)) score += 3;
      if (title.includes(name)) score += 2;
      if (/^\s*[（(]/.test(after) && /(通道|openclaw|claude|kimi|dsh|minimax|worker|Worker)/i.test(after)) {
        score += 2;
      }
      // 名单里的名字：前面是 / · | （ 等分隔符。
      if (/[/·|,、（(]\s*$/.test(before)) score += 2;
      if (score > 0) {
        if (!best || score > best.score || (score === best.score && idx < best.index)) {
          best = { name, score, index: idx };
        }
      }
    }
  }
  return best
    ? { worker: best.name, evidence: clip(text.slice(Math.max(0, best.index - 24), best.index + 24)) }
    : null;
}

/**
 * 模型标识：优先只取「自报段」（含 模型 / model / Harness / 通道 / 角色 / 身份 的行），
 * 全篇扫的结果权重低一档；并且只保留像模型不像文件名/日志名的 token。
 */
function extractModels(ctx) {
  const selfReportLineRe = /(模型|model|Harness|harness|通道|角色|身份|执行者|worker)/i;
  const counts = new Map();
  for (const line of ctx.lines) {
    const weight = selfReportLineRe.test(line) ? 2 : 1;
    for (const m of line.match(MODEL_TOKEN_RE) || []) {
      const key = m.replace(/[.,;:)\]}]+$/, '');
      if (!key) continue;
      counts.set(key, (counts.get(key) || 0) + weight);
    }
  }
  const ranked = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  return { models: ranked.map(([m]) => m), ranked };
}

function poolFromModelPrefix(model) {
  for (const rule of MODEL_PREFIX_POOL) if (rule.re.test(model)) return rule.pool;
  for (const rule of BARE_MODEL_POOL) if (rule.re.test(model)) return rule.pool;
  return null;
}

/**
 * 池判定。返回 { pool, source, score }：
 *   source = 'self-report'（报告内有模型 / Harness / 通道线索）
 *          | 'worker-hint'（报告内无线索，退回 worker→池 观测映射）
 *          | 'unknown'
 */
function detectPool(ctx, models, worker) {
  const { title, lines, text } = ctx;
  const selfReportLineRe = /(模型|model|Harness|harness|通道|角色|身份|执行者|worker|池)/i;
  const scores = new Map(POOL_ORDER.map((p) => [p, 0]));
  const bump = (pool, n) => {
    if (scores.has(pool)) scores.set(pool, scores.get(pool) + n);
  };

  for (const marker of POOL_MARKERS) if (marker.re.test(title)) bump(marker.pool, 5);
  for (const line of lines) {
    if (!selfReportLineRe.test(line)) continue;
    for (const marker of POOL_MARKERS) if (marker.re.test(line)) bump(marker.pool, 3);
  }
  for (const model of models) {
    const pool = poolFromModelPrefix(model);
    if (pool) bump(pool, 3);
  }
  for (const marker of POOL_MARKERS) if (marker.re.test(text)) bump(marker.pool, 1);

  let bestPool = 'unknown';
  let bestScore = 0;
  for (const pool of POOL_ORDER) {
    const s = scores.get(pool) || 0;
    if (s > bestScore) {
      bestScore = s;
      bestPool = pool;
    }
  }
  if (bestPool !== 'unknown') return { pool: bestPool, source: 'self-report', score: bestScore };

  const hint = worker ? WORKER_POOL_HINT[worker] : null;
  if (hint) return { pool: hint, source: 'worker-hint', score: 0 };
  return { pool: 'unknown', source: 'unknown', score: 0 };
}

/**
 * 一次通过声明分类。在关键词前后取一个窗口判定，避免整行里的无关措辞干扰。
 * 返回 'yes' / 'no' / 'pending' / null（该行没有声明）。
 */
function classifyFirstPass(line) {
  const working = line.replace(/与否/g, '');
  const kw = working.match(FIRST_PASS_KEYWORDS);
  if (!kw) return null;
  const pos = kw.index;
  const window = working.slice(Math.max(0, pos - 45), Math.min(working.length, pos + 75));
  if (FP_PENDING.test(window)) return 'pending';
  if (FP_NEGATIVE.test(window)) return 'no';
  return 'yes';
}

function extractFirstPass(ctx) {
  const hits = [];
  ctx.lines.forEach((line, idx) => {
    const kind = classifyFirstPass(line);
    if (!kind) return;
    const working = line.replace(/与否/g, '');
    const kw = working.match(FIRST_PASS_KEYWORDS);
    const around = working.slice(Math.max(0, kw.index - 40), Math.min(working.length, kw.index + 80));
    const rounds = [...around.matchAll(ROUND_RE)].map((m) => `${m[1]}${m[2] || ''}`);
    hits.push({ lineNo: idx + 1, kind, rounds, text: clip(line, 200) });
  });
  if (!hits.length) {
    return { state: 'unknown', firstRound: false, reason: '报告内没有一次通过声明', evidence: null, hits };
  }
  const positive = hits.filter((h) => h.kind === 'yes');
  const negative = hits.filter((h) => h.kind === 'no');
  const positiveHit = positive.length ? positive[positive.length - 1] : null;
  // 首轮：窗口里没有轮次标记，或只有裸 R1（R1b / R1c / R2 都不算首轮）。
  const firstRound = positiveHit
    ? positiveHit.rounds.length === 0 || positiveHit.rounds.every((r) => r === '1')
    : false;
  return {
    state: negative.length ? 'no' : positiveHit ? 'yes' : 'unknown',
    firstRound,
    reason: negative.length
      ? '报告内有明确未通过表述'
      : positiveHit
        ? '有肯定的一次通过声明'
        : '一次通过声明均为待定',
    evidence: positiveHit ? positiveHit.text : hits[hits.length - 1].text,
    hits,
  };
}

/** 返修轮数：显式数字优先；无数字时只在正文里「返修 + 轮次标记」共现时推算。 */
function extractRework(ctx) {
  const { text } = ctx;
  const matches = [];
  REWORK_NUM_RE.lastIndex = 0;
  let m;
  while ((m = REWORK_NUM_RE.exec(text)) !== null) {
    const span = m[0];
    if (/[不未无]/.test(span.slice(0, span.indexOf(m[1])))) continue;
    matches.push({ value: Number(m[1]), text: clip(span, 120) });
  }
  if (matches.length) {
    const last = matches[matches.length - 1];
    return { rounds: last.value, source: '显式数值', evidence: last.text };
  }
  // 正文里「返修」与轮次标记共现 ⇒ 该轮是返修轮（「R2，无返修」这类否定式不算）。
  let maxR = 1;
  const patterns = [/返修[^。\n；;]{0,14}?\bR(\d)([a-z])?\b/g, /\bR(\d)([a-z])?\b[^。\n；;]{0,10}?返修/g];
  for (const re of patterns) {
    for (const mm of text.matchAll(re)) {
      if (/[不未无]/.test(mm[0])) continue;
      const n = Number(mm[1]);
      if (n > maxR) maxR = n;
    }
  }
  return {
    rounds: Math.max(0, maxR - 1),
    source: '正文返修轮次推算',
    evidence: maxR > 1 ? `正文出现「返修 … R${maxR}」⇒ ${maxR - 1} 轮` : '无返修证据 ⇒ 0 轮',
  };
}

/** 越界次数：只认写范围语境。 */
function extractScope(ctx) {
  const found = [];
  const push = (keyword, tail, unit, lineText) => {
    const between = tail.slice(0, tail.indexOf(unit));
    if (/[不未无]/.test(between)) return;
    const after = tail.slice(tail.indexOf(unit) + unit.length, tail.indexOf(unit) + unit.length + 12);
    let kind = '其它';
    if (/次数/.test(between)) kind = '次数';
    else if (/文件数/.test(between) || /文件/.test(after)) kind = '文件数';
    else if (/次/.test(after)) kind = '次数';
    found.push({ value: Number(unit), kind, evidence: clip(`${keyword}${between}${unit}`, 120) });
  };

  ctx.lines.forEach((line) => {
    // 「实为 6 个写范围外文件」这类更正写法——优先级最高。
    // 只在行内确实出现越界/写范围关键词时才算，避免抓到无关的「实际是 582 行」。
    if (/越界|写范围外|合同外|allowed\s*之外|write_scope_violation/.test(line)) {
      const corr = line.match(SCOPE_CORRECTED_RE);
      if (corr) {
        found.push({ value: Number(corr[1]), kind: '更正', evidence: clip(corr[0], 120) });
      }
      // 「N 个写范围外 / 合同外 文件」——数字在关键词前面。
      const pre = line.match(SCOPE_PREFIX_RE);
      if (pre) {
        found.push({ value: Number(pre[1]), kind: '文件数', evidence: clip(pre[0], 120) });
      }
    }
    SCOPE_COMPOUND_RE.lastIndex = 0;
    let m;
    while ((m = SCOPE_COMPOUND_RE.exec(line)) !== null) {
      const after = line.slice(m.index + m[0].length);
      const strict = after.match(SCOPE_TAIL_RE);
      if (strict) {
        push(m[0], after, strict[1], line);
        continue;
      }
      const loose = after.match(SCOPE_LOOSE_RE);
      if (loose) push(m[0], after, loose[1], line);
    }
    SCOPE_VIOLATION_CODE_RE.lastIndex = 0;
    let v;
    while ((v = SCOPE_VIOLATION_CODE_RE.exec(line)) !== null) {
      const after = line.slice(v.index + v[0].length);
      const loose = after.match(SCOPE_LOOSE_FILES_RE);
      if (loose) push(v[0], after, loose[1], line);
    }
    if (!SCOPE_CONTEXT_RE.test(line)) return;
    SCOPE_BARE_RE.lastIndex = 0;
    let b;
    while ((b = SCOPE_BARE_RE.exec(line)) !== null) {
      if (SCOPE_COMPOUND_RE.test(b[0])) continue;
      const after = line.slice(b.index + b[0].length);
      const strict = after.match(SCOPE_TAIL_RE);
      if (strict) {
        push(b[0], after, strict[1], line);
        continue;
      }
      const loose = after.match(SCOPE_LOOSE_RE);
      if (loose) push(b[0], after, loose[1], line);
    }
  });

  if (!found.length) return { count: null, kind: null, evidence: null };
  for (const kind of ['更正', '次数', '文件数', '其它']) {
    const group = found.filter((f) => f.kind === kind);
    if (!group.length) continue;
    const max = group.reduce((a, b) => (b.value > a.value ? b : a));
    return { count: max.value, kind, evidence: max.evidence };
  }
  return { count: null, kind: null, evidence: null };
}

/** 配额 / 熔断致死：执行被打断的证据，按轮次分次。 */
function extractQuotaDeaths(ctx) {
  const { lines, title } = ctx;
  const subjectIsImpl = QUOTA_SUBJECT_IMPL.test(title) && QUOTA_SUBJECT_IMPL2.test(title);

  // 全文轮次标记（带位置），用于就近归属。
  const markers = [];
  lines.forEach((line, lineIdx) => {
    for (const m of line.matchAll(ROUND_RE)) {
      markers.push({ lineIdx, charIdx: m.index, round: `R${m[1]}${m[2] || ''}` });
    }
  });

  const episodes = new Map();
  const evidence = [];
  lines.forEach((line, lineIdx) => {
    if (!QUOTA_TOKEN.test(line)) return;
    if (QUOTA_IMPLEMENTATION.test(line)) return;
    // 逐个「中断语境」找就近的轮次标记：同一行里多个中断语境可能属于不同轮次。
    const deathCtx = [];
    for (const m of line.matchAll(new RegExp(QUOTA_DEATH_CTX.source, 'g'))) deathCtx.push(m.index);
    if (!deathCtx.length) return;

    for (const ctxIdx of deathCtx) {
      // 同一行里并列的轮次写法（R1 / R1b、R1 + R2）共享一个中断语境 ⇒ 全部归属。
      const listHit = [...line.matchAll(ROUND_LIST_RE)].find(
        (lm) => ctxIdx >= lm.index + lm[0].length && ctxIdx - (lm.index + lm[0].length) <= 70,
      );
      if (listHit) {
        const rounds = [`${listHit[1]}${listHit[2] || ''}`, `${listHit[3]}${listHit[4] || ''}`];
        for (const r of rounds) {
          episodes.set(`R${r}`, { round: `R${r}`, lineNo: lineIdx + 1, text: clip(line, 160) });
        }
        continue;
      }
      // 同一行内、往前 60 字符内的最近轮次标记。
      let key = null;
      for (const mk of markers) {
        if (mk.lineIdx !== lineIdx) continue;
        if (mk.charIdx < ctxIdx && ctxIdx - mk.charIdx <= 60) key = mk.round;
      }
      // 本行没有就近标记 ⇒ 回溯上文最近的轮次标记（最多 4000 字符）。
      if (!key) {
        for (let i = markers.length - 1; i >= 0; i -= 1) {
          const mk = markers[i];
          if (mk.lineIdx > lineIdx) continue;
          if (mk.lineIdx === lineIdx) continue;
          const back = lines[mk.lineIdx].length - mk.charIdx + (lineIdx - mk.lineIdx) * 120;
          if (back > 4000) break;
          key = mk.round;
          break;
        }
      }
      if (!key) key = 'file';
      if (!episodes.has(key)) episodes.set(key, { round: key, lineNo: lineIdx + 1, text: clip(line, 160) });
    }
    evidence.push({ lineNo: lineIdx + 1, text: clip(line, 160) });
  });

  if (subjectIsImpl && episodes.size > 0) {
    return { count: 0, episodes: [], evidence: [], note: '标题表明是限流/熔断实现单，按实现语境不计执行致死' };
  }
  return {
    count: episodes.size,
    episodes: [...episodes.values()],
    evidence: evidence.slice(0, 4),
  };
}

/** 父复核段摘录 + 合并证据。 */
function extractParentReview(ctx) {
  const { lines } = ctx;
  let headingIdx = -1;
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    if (PARENT_REVIEW_HEADING.test(lines[i].trim())) {
      headingIdx = i;
      break;
    }
  }
  const excerpt = [];
  if (headingIdx >= 0) {
    for (let i = headingIdx + 1; i < lines.length && excerpt.length < 3; i += 1) {
      const raw = lines[i].trim();
      if (!raw || isSeparatorRow(raw)) continue;
      if (raw.startsWith('#')) break;
      excerpt.push(clip(raw, 200));
    }
  }
  if (!excerpt.length) {
    for (const line of lines) {
      if (/父复核|父会话复核|父验/.test(line) && !/^#{1,6}\s/.test(line.trim())) {
        excerpt.push(clip(line, 200));
        if (excerpt.length >= 3) break;
      }
    }
  }
  const mergeLine = lines.find((l) => MERGE_EVIDENCE_RE.test(l)) || null;
  return {
    hasSection: headingIdx >= 0,
    heading: headingIdx >= 0 ? clip(lines[headingIdx].trim(), 120) : null,
    excerpt,
    mergeEvidence: mergeLine ? clip(mergeLine, 200) : null,
  };
}

function extractReport(file, opts) {
  const full = path.join(opts.dir, file);
  const stat = fs.statSync(full);
  const text = fs.readFileSync(full, 'utf8');
  const lines = text.split('\n');
  const title = firstHeading(lines);
  const ctx = { file, text, lines, title };

  const workerHit = extractWorker(ctx);
  const { models } = extractModels(ctx);
  const workerName = workerHit ? workerHit.worker : null;
  const poolHit = detectPool(ctx, models, workerName);
  const firstPass = extractFirstPass(ctx);
  const rework = extractRework(ctx);
  const scope = extractScope(ctx);
  const quota = extractQuotaDeaths(ctx);
  const parent = extractParentReview(ctx);

  const pool = poolHit.pool;
  const worker = workerName || POOL_UNTITLED_LABEL[pool] || '未具名';
  const model = models.length ? models[0] : null;

  const reworkZero = (rework.rounds ?? 0) === 0;
  const scopeZero = (scope.count ?? 0) === 0;
  const quotaZero = quota.count === 0;
  // 文件级「明确未通过」证据（未达到合同全绿 / verification failed / aborted / 超时被杀）。
  const negHit = text.match(FILE_NEGATIVE_RE);

  let firstPassState;
  let firstPassNote;
  if (negHit) {
    firstPassState = 'no';
    firstPassNote = `明确未通过：${clip(negHit[0], 60)}`;
  } else if (firstPass.state === 'no') {
    firstPassState = 'no';
    firstPassNote = '明确未通过';
  } else if (firstPass.state === 'yes' && !firstPass.firstRound) {
    firstPassState = 'no';
    firstPassNote = '一次通过声明不属于首轮';
  } else if (firstPass.state === 'yes' && reworkZero && scopeZero && quotaZero && parent.mergeEvidence) {
    firstPassState = 'yes';
    firstPassNote = '首轮 + 零返修/零越界/零配额 + 有父会话合并证据';
  } else if (firstPass.state === 'yes' && reworkZero && scopeZero && quotaZero) {
    firstPassState = 'unknown';
    firstPassNote = '疑似一次通过（缺父会话合并证据）';
  } else {
    firstPassState = 'unknown';
    firstPassNote = reworkZero && scopeZero && quotaZero
      ? '证据不足（无一次通过的肯定声明）'
      : '存在返修/越界/配额事故，不是一次通过';
  }

  return {
    file,
    mtime: stat.mtime,
    worker,
    workerEvidence: workerHit ? workerHit.evidence : null,
    model,
    models,
    pool,
    poolSource: poolHit.source,
    poolScore: poolHit.score,
    firstPass: firstPassState,
    firstPassNote,
    firstPassEvidence: firstPass.evidence,
    reworkRounds: rework.rounds ?? 0,
    reworkSource: rework.source,
    reworkEvidence: rework.evidence,
    scopeCount: scope.count ?? 0,
    scopeKind: scope.kind,
    scopeEvidence: scope.evidence,
    quotaDeaths: quota.count,
    quotaEvidence: quota.evidence,
    quotaNote: quota.note,
    parentReview: parent,
    title: clip(title, 160),
  };
}

/* --------------------------------------------------------------- 扫描与排除 */

function scanReports(opts) {
  if (!fs.existsSync(opts.dir)) throw new Error(`报告目录不存在：${opts.dir}`);
  const entries = fs.readdirSync(opts.dir, { withFileTypes: true });
  const files = entries
    .filter((e) => e.isFile() && e.name.endsWith('.md'))
    .map((e) => e.name)
    .sort();

  const excluded = [];
  const included = [];
  const includeRes = opts.include.map(globToRegExp);

  for (const file of files) {
    const full = path.join(opts.dir, file);
    const stat = fs.statSync(full);
    if (opts.since) {
      const d = stat.mtime.toISOString().slice(0, 10);
      if (d < opts.since) {
        excluded.push({ file, reason: `mtime ${d} 早于 --since ${opts.since}` });
        continue;
      }
    }
    if (includeRes.some((re) => re.test(file))) {
      included.push(file);
      continue;
    }
    if (opts.exclude.some((g) => globToRegExp(g).test(file))) {
      excluded.push({ file, reason: '--exclude 命中' });
      continue;
    }
    if (/^weekly-/.test(file)) {
      excluded.push({ file, reason: '周报自身' });
      continue;
    }
    const text = fs.readFileSync(full, 'utf8');
    if (text.includes(SCRIPT_NAME) || (opts.selfTask && text.includes(opts.selfTask))) {
      excluded.push({ file, reason: '本单自己的报告' });
      continue;
    }
    const lines = text.split('\n');
    if (lines.filter((l) => l.trim().length > 0).length < 2) {
      excluded.push({ file, reason: '空壳文件' });
      continue;
    }
    if (SUMMARY_BASENAME_RE.test(file)) {
      excluded.push({ file, reason: '文件名形似汇总件' });
      continue;
    }
    const title = firstHeading(lines);
    if (SUMMARY_TITLE_RE.test(title)) {
      excluded.push({ file, reason: '标题形似汇总件' });
      continue;
    }
    if (findMetricTables(lines).some((t) => t.rows.length >= 2)) {
      excluded.push({ file, reason: '含多单指标汇总表' });
      continue;
    }
    included.push(file);
  }
  return { included, excluded };
}

/* ------------------------------------------------------------------- 聚合 */

function buildGroup(rows) {
  return {
    tasks: rows.length,
    firstPass: rows.reduce((a, r) => a + (r.firstPass === 'yes' ? 1 : 0), 0),
    rework: rows.reduce((a, r) => a + (r.reworkRounds || 0), 0),
    scope: rows.reduce((a, r) => a + (r.scopeCount || 0), 0),
    quota: rows.reduce((a, r) => a + (r.quotaDeaths || 0), 0),
  };
}

function fileCell(rows) {
  return rows
    .map((r) => `\`${r.file}\``)
    .sort((a, b) => a.localeCompare(b, 'zh-Hans-CN'))
    .join('<br>');
}

function modelCell(rows) {
  const counts = new Map();
  for (const r of rows) for (const m of r.models) counts.set(m, (counts.get(m) || 0) + 1);
  const ranked = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  if (!ranked.length) return '报告未给出可归属的模型 / Harness';
  const top = ranked.slice(0, 8).map(([m, n]) => `\`${m}\`（${n} 份）`).join('、');
  return ranked.length > 8 ? `${top} 等 ${ranked.length} 种` : top;
}

/* ------------------------------------------------------------------- 渲染 */

function render(opts, reports, excluded) {
  const byWorker = new Map();
  const byPool = new Map();
  for (const r of reports) {
    if (!byWorker.has(r.worker)) byWorker.set(r.worker, []);
    byWorker.get(r.worker).push(r);
    if (!byPool.has(r.pool)) byPool.set(r.pool, []);
    byPool.get(r.pool).push(r);
  }

  const out = [];
  const now = new Date().toISOString();
  const workerRows = [...byWorker.entries()]
    .map(([worker, rows]) => ({ worker, rows, agg: buildGroup(rows) }))
    .sort((a, b) => a.worker.localeCompare(b.worker, 'zh-Hans-CN'));
  const poolRows = [...byPool.entries()]
    .map(([pool, rows]) => ({ pool, rows, agg: buildGroup(rows) }))
    .sort((a, b) => b.agg.tasks - a.agg.tasks || a.pool.localeCompare(b.pool));
  const sumAgg = (rows) =>
    rows.reduce(
      (acc, r) => ({
        tasks: acc.tasks + r.agg.tasks,
        firstPass: acc.firstPass + r.agg.firstPass,
        rework: acc.rework + r.agg.rework,
        scope: acc.scope + r.agg.scope,
        quota: acc.quota + r.agg.quota,
      }),
      { tasks: 0, firstPass: 0, rework: 0, scope: 0, quota: 0 },
    );
  const totalA = sumAgg(workerRows);
  const totalB = sumAgg(poolRows);

  out.push('# weak-model 指标聚合初稿（机器抓取）');
  out.push('');
  out.push(`> 生成时间：${now} · 脚本 \`scripts/${SCRIPT_NAME}\``);
  out.push(`> 扫描目录：\`${toPosix(opts.dir)}\` · 纳入 ${reports.length} 份 · 排除 ${excluded.length} 份`);
  out.push('> 本稿是机器初稿：**一次通过**与**池归属**留待父会话按严格证据判定修正；口径见脚本头注释。');
  out.push('');

  out.push('## 表 A · 按 worker');
  out.push('');
  out.push('| Worker | 任务数 | 一次通过 | 返修轮数 | 越界次数 | 配额/熔断致死（单列） | 源报告 |');
  out.push('|---|---:|---:|---:|---:|---:|---|');
  for (const w of workerRows) {
    out.push(
      `| ${w.worker} | ${w.agg.tasks} | ${w.agg.firstPass} | ${w.agg.rework} | ${w.agg.scope} | ${w.agg.quota} | ${fileCell(w.rows)} |`,
    );
  }
  out.push(
    `| **合计** | **${totalA.tasks}** | **${totalA.firstPass}** | **${totalA.rework}** | **${totalA.scope}** | **${totalA.quota}** | 见上 |`,
  );
  out.push('');

  out.push('## 表 B · 按池');
  out.push('');
  out.push('| 池 | 报告中的自报模型 / Harness | 任务数 | 一次通过 | 返修轮数 | 越界次数 | 配额/熔断致死（单列） | 源报告 |');
  out.push('|---|---|---:|---:|---:|---:|---:|---|');
  for (const p of poolRows) {
    out.push(
      `| ${p.pool} | ${modelCell(p.rows)} | ${p.agg.tasks} | ${p.agg.firstPass} | ${p.agg.rework} | ${p.agg.scope} | ${p.agg.quota} | ${fileCell(p.rows)} |`,
    );
  }
  out.push(
    `| **合计** | — | **${totalB.tasks}** | **${totalB.firstPass}** | **${totalB.rework}** | **${totalB.scope}** | **${totalB.quota}** | 见上 |`,
  );
  out.push('');

  // 存疑清单
  const suspectA = reports.filter((r) => r.firstPassNote.startsWith('疑似'));
  const suspectB = reports.filter((r) => r.firstPass === 'unknown' && !r.firstPassNote.startsWith('疑似'));
  const explicitNo = reports.filter((r) => r.firstPass === 'no');

  out.push(`## 存疑清单（一次通过证据不足，${suspectA.length + suspectB.length} 份）`);
  out.push('');
  out.push('这些报告**没有返修 / 越界 / 配额事故指标**，但拿不出「首轮 G1/G2 + 父会话合并」的完整文本证据。');
  out.push('它们已计入任务数，**未**计入一次通过数；**不是失败**。');
  out.push('');
  out.push(`### A 组 · 自称首轮一次通过，缺父会话合并证据（${suspectA.length} 份）`);
  out.push('');
  out.push('这组只要补上合并证据即可提升为一次通过，是父会话最省力的提升面。');
  out.push('');
  const groupBy = (rows) => {
    const map = new Map();
    for (const r of rows) {
      if (!map.has(r.worker)) map.set(r.worker, []);
      map.get(r.worker).push(r);
    }
    return [...map.entries()].sort((a, b) => a[0].localeCompare(b[0], 'zh-Hans-CN'));
  };
  for (const [worker, rows] of groupBy(suspectA)) {
    out.push(
      `- **${worker}（${rows.length}）**：${rows
        .map((r) => `\`${r.file}\``)
        .sort((a, b) => a.localeCompare(b, 'zh-Hans-CN'))
        .join(', ')}`,
    );
  }
  if (!suspectA.length) out.push('（无）');
  out.push('');
  out.push(`### B 组 · 无一次通过的肯定声明（${suspectB.length} 份）`);
  out.push('');
  for (const [worker, rows] of groupBy(suspectB)) {
    out.push(
      `- **${worker}（${rows.length}）**：${rows
        .map((r) => `\`${r.file}\``)
        .sort((a, b) => a.localeCompare(b, 'zh-Hans-CN'))
        .join(', ')}`,
    );
  }
  if (!suspectB.length) out.push('（无）');
  out.push('');

  // 附录
  out.push('## 附 · 配额/熔断致死明细（单列，不计入质量失败）');
  out.push('');
  const quotaReports = reports.filter((r) => r.quotaDeaths > 0).sort((a, b) => b.quotaDeaths - a.quotaDeaths);
  if (!quotaReports.length) {
    out.push('（无）');
  } else {
    for (const r of quotaReports) {
      out.push(
        `- ${r.quotaDeaths} 次：\`${r.file}\`（${r.quotaEvidence.map((e) => e.text).join(' / ') || '—'}）`,
      );
    }
  }
  out.push('');

  out.push('## 附 · 逐单父复核摘录（辅助严格判定）');
  out.push('');
  const withReview = reports.filter((r) => r.parentReview.excerpt.length || r.parentReview.mergeEvidence);
  if (!withReview.length) {
    out.push('（无）');
  } else {
    for (const r of withReview) {
      const head = `- \`${r.file}\`（${r.worker} / ${r.pool}${r.model ? ` / \`${r.model}\`` : ''}）`;
      const bits = [];
      if (r.parentReview.heading) bits.push(`段：${r.parentReview.heading}`);
      if (r.parentReview.excerpt.length) bits.push(`摘录：${r.parentReview.excerpt.join(' ｜ ')}`);
      else if (r.parentReview.mergeEvidence) bits.push(`摘录：${r.parentReview.mergeEvidence}`);
      out.push(`${head} — ${bits.join('；')}`);
    }
  }
  out.push('');

  const hinted = reports.filter((r) => r.poolSource === 'worker-hint');
  out.push(`## 附 · 池来源为「worker → 池」观测映射的文件（${hinted.length} 份，待父会话核）`);
  out.push('');
  if (!hinted.length) {
    out.push('（无）');
  } else {
    out.push('这些报告内没有任何模型 / Harness / 通道线索，池归属是按 worker 的历史多数派回填的。');
    out.push('');
    for (const [worker, rows] of groupBy(hinted)) {
      out.push(
        `- **${worker} ⇒ ${WORKER_POOL_HINT[worker]}（${rows.length}）**：${rows
          .map((r) => `\`${r.file}\``)
          .sort((a, b) => a.localeCompare(b, 'zh-Hans-CN'))
          .join(', ')}`,
      );
    }
  }
  out.push('');

  out.push('## 附 · 排除清单');
  out.push('');
  if (!excluded.length) {
    out.push('（无）');
  } else {
    for (const e of excluded.sort((a, b) => a.file.localeCompare(b.file))) {
      out.push(`- \`${e.file}\` — ${e.reason}`);
    }
  }
  out.push('');

  out.push('## 附 · 自洽检查');
  out.push('');
  const checks = [
    { name: '表 A 合计 = 纳入报告数', ok: totalA.tasks === reports.length, detail: `${totalA.tasks} vs ${reports.length}` },
    { name: '表 B 合计 = 纳入报告数', ok: totalB.tasks === reports.length, detail: `${totalB.tasks} vs ${reports.length}` },
    {
      name: '表 A 与表 B 的五项指标逐项相等',
      ok:
        totalA.firstPass === totalB.firstPass &&
        totalA.rework === totalB.rework &&
        totalA.scope === totalB.scope &&
        totalA.quota === totalB.quota,
      detail: `一次通过 ${totalA.firstPass}/${totalB.firstPass} · 返修 ${totalA.rework}/${totalB.rework} · 越界 ${totalA.scope}/${totalB.scope} · 配额 ${totalA.quota}/${totalB.quota}`,
    },
    {
      name: '一次通过 + 存疑(A/B) + 明确未通过 = 纳入报告数',
      ok: totalA.firstPass + suspectA.length + suspectB.length + explicitNo.length === reports.length,
      detail: `一次通过 ${totalA.firstPass} · 存疑A ${suspectA.length} · 存疑B ${suspectB.length} · 明确未通过 ${explicitNo.length}`,
    },
  ];
  for (const c of checks) out.push(`- ${c.ok ? '✅' : '❌'} ${c.name}：${c.detail}`);
  out.push('');

  return { markdown: out.join('\n'), checks };
}

/* --------------------------------------------------------------------- main */

function explainOne(file, opts) {
  const full = path.join(opts.dir, file);
  const r = extractReport(file, opts);
  const lines = [
    `文件            ${r.file}`,
    `标题            ${r.title}`,
    `worker          ${r.worker}${r.workerEvidence ? `  ← ${r.workerEvidence}` : ''}`,
    `池              ${r.pool}（来源：${r.poolSource}，得分 ${r.poolScore}）`,
    `自报模型        ${r.models.length ? r.models.join('、') : '（报告未给出）'}`,
    `一次通过        ${r.firstPass} — ${r.firstPassNote}`,
    `  证据          ${r.firstPassEvidence || '（无）'}`,
    `返修轮数        ${r.reworkRounds}（${r.reworkSource}） ← ${r.reworkEvidence}`,
    `越界次数        ${r.scopeCount}${r.scopeKind ? `（${r.scopeKind}）` : ''} ← ${r.scopeEvidence || '（无）'}`,
    `配额/熔断致死   ${r.quotaDeaths}${r.quotaNote ? ` — ${r.quotaNote}` : ''}`,
  ];
  for (const e of r.quotaEvidence) lines.push(`  证据          L${e.lineNo}: ${e.text}`);
  lines.push(`父复核段        ${r.parentReview.heading || '（无独立段）'}`);
  for (const e of r.parentReview.excerpt) lines.push(`  摘录          ${e}`);
  lines.push(`合并证据        ${r.parentReview.mergeEvidence || '（无）'}`);
  lines.push(`源文件          ${full}`);
  return lines.join('\n');
}

function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (err) {
    process.stderr.write(`${err.message}\n\n${usage()}`);
    process.exit(2);
  }
  if (opts.help) {
    process.stdout.write(usage());
    process.exit(0);
  }

  try {
    if (opts.explain) {
      const file = opts.explain.endsWith('.md') ? opts.explain : `${opts.explain}.md`;
      if (!fs.existsSync(path.join(opts.dir, file))) {
        process.stderr.write(`找不到报告：${path.join(opts.dir, file)}\n`);
        process.exit(1);
      }
      process.stdout.write(`${explainOne(file, opts)}\n`);
      process.exit(0);
    }

    const scan = scanReports(opts);
    const reports = scan.included.map((f) => extractReport(f, opts));
    const { markdown, checks } = render(opts, reports, scan.excluded);

    if (opts.out) {
      fs.writeFileSync(opts.out, `${markdown}\n`, 'utf8');
      process.stderr.write(`已写出：${opts.out}（纳入 ${reports.length} 份 / 排除 ${scan.excluded.length} 份）\n`);
    } else {
      process.stdout.write(`${markdown}\n`);
    }
    const failed = checks.filter((c) => !c.ok);
    if (failed.length) {
      process.stderr.write(`自洽检查未通过：${failed.map((f) => f.name).join('、')}\n`);
      process.exit(1);
    }
  } catch (err) {
    process.stderr.write(`统计失败：${err.message}\n`);
    process.exit(1);
  }
}

main();

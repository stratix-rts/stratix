#!/usr/bin/env node
/**
 * SAC D12 · 能力画像报告（数据驱动，不跑人工基准）
 * ---------------------------------------------------------------------------
 * 数据源两路（零模型调用，同 L1/L2 红线 —— 本脚本只读本地文件与库快照）：
 *   ① L2 的 usage jsonl（<dataDir>/usage/YYYY-MM-DD.jsonl）—— 按 model 聚合 token 与
 *      cachedRatio（聚合复用 core 的 summarizeUsage / cachedRatioOf，不抄第二份）；
 *   ② 任务库（SQLite 快照，只读）的任务结局 —— 按 model 聚合任务数 / 成功率 / 平均返修轮
 *      （task_meta.pipeline.attempts）/ 平均耗时（ended_at - started_at）。
 *
 * 模型归属链（一条任务算到哪个模型头上，逐级回落）：
 *   ① usage 事件的 model（按 taskId 关联；该任务最近一次班次的真实模型，最准）；
 *   ② characters.model（角色级模型绑定，schema v18；任务行经 character_id 关联）;
 *   ③ 「(未判出)」—— 前两级都拿不到，如实归桶，不编。
 *
 * 输出 <out>（缺省 reports/capability/<日期>.md）：每模型一段（任务数 / 成功率 / 平均返修轮 /
 *   平均耗时 / token 效率），末尾「分级建议」段：哪档模型在哪类任务（kind / family）的成功率
 *   明显掉队 ⇒ 建议降级 / 升级。**只建议，不自动改策略文件**（合同边界）。
 *
 * 用法：node scripts/sac-capability-report.mjs [--data-dir <目录>] [--out <报告路径>]
 * 退出码：0 成功；2 用法 / 数据源缺失（库文件不存在等）。
 *
 * 纯函数全部 export（成功率 / 返修轮 / 零除边界等用例直测；jest 不收 .mjs，
 * 用例经 `node --input-type=module -e` 注入调用 —— 与 tests/sac-release.test.ts 同一手法）。
 */

import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

import { TASK_FAMILIES } from '../src/core/capability/types.ts';
import { cachedRatioOf, coerceUsageEvent, summarizeUsage } from '../src/core/usage/usage-extract.ts';
import { openReadonlyDb, toIso } from './lib/sac-db.mjs';

const USAGE = `用法：
  node scripts/sac-capability-report.mjs [--data-dir <目录>] [--out <报告路径>]

  --data-dir  引擎数据目录（含 stratix.db.sqlite 与 usage/）；缺省 = resolveRuntimePaths 的 dataDir
  --out       报告输出路径；缺省 reports/capability/<今天本地日期>.md
  -h/--help   打印本用法

退出码：0 成功；2 用法错误 / 权威库不存在。
`;

/** 模型归属三级回落里的「判不出」桶名（报告与聚合共用同一个名字，不两把尺）。 */
export const UNKNOWN_MODEL_KEY = '(未判出)';

// ---------------------------------------------------------------------------
// 纯函数（用例直测的部分）
// ---------------------------------------------------------------------------

/**
 * 解析 usage jsonl 全文 → 合法事件数组（坏行 / 非对象行跳过不抛 —— 与 L2 的 coerce 同口径）。
 */
export function parseUsageJsonl(text) {
  const events = [];
  for (const line of String(text ?? '').split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let parsed;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      continue;
    }
    const event = coerceUsageEvent(parsed);
    if (event !== null) events.push(event);
  }
  return events;
}

/**
 * usage 事件 → taskId → model 映射（同一任务多次班次：取 at 最晚的一条；at 相同取后到的行）。
 * model 缺省的事件不进门（给不了归属就别占位，别把别的来源顶掉）。
 */
export function usageModelByTask(events) {
  const byTask = new Map();
  for (const event of events) {
    if (typeof event?.model !== 'string' || event.model.length === 0) continue;
    const current = byTask.get(event.taskId);
    if (current === undefined || event.at >= current.at) {
      byTask.set(event.taskId, { model: event.model, at: event.at });
    }
  }
  return byTask;
}

/**
 * 一条任务行的模型归属（逐级回落）：usage 关联的 model → 角色绑定 model → (未判出)。
 * 任务行形状（capability-report 的查询出参）：{ id, model }，usageModelByTask 的 map。
 */
export function attributeModel(taskRow, byTask) {
  const usageHit = byTask.get(taskRow.id);
  if (usageHit !== undefined) return usageHit.model;
  if (typeof taskRow.model === 'string' && taskRow.model.length > 0) return taskRow.model;
  return UNKNOWN_MODEL_KEY;
}

/** 成功率 = completed / (completed + failed)；分母 0 ⇒ null（没有结局就没有成功率，不编 0/1）。 */
export function successRateOf(completed, failed) {
  const denominator = completed + failed;
  return denominator === 0 ? null : completed / denominator;
}

/** 平均值；空集 ⇒ null（零除边界：不产 NaN）。 */
export function avgOf(values) {
  if (values.length === 0) return null;
  const total = values.reduce((sum, value) => sum + value, 0);
  return total / values.length;
}

/**
 * 把一条 sqlite 任务行 coerce 成聚合输入（tolerant：缺字段如实给 null，不编）。
 * 返回 { id, status, model, family, kind, attempts, durationMs }：
 *   · model 由调用方先算好传入（attributeModel 的结果）—— 本函数不碰 usage map；
 *   · family ← task_meta.family（与 task-record-dao 的读口同口径：要在 TASK_FAMILIES 词表内，
 *     词表外的值按脏形状丢弃）；kind ← task_meta.labels.kind；
 *   · attempts ← task_meta.pipeline.attempts（起跑过的轮次，含返修；没有该字段 ⇒ null）；
 *   · durationMs ← ended_at - started_at（两端齐才有时长；负值按坏数据丢弃 ⇒ null）。
 */
export function coerceTaskRow(row) {
  const meta = parseTaskMeta(row?.task_meta);
  const pipeline = meta !== null && typeof meta.pipeline === 'object' && meta.pipeline !== null
    ? meta.pipeline
    : {};
  const attempts = Number.isFinite(pipeline.attempts) && pipeline.attempts >= 0
    ? pipeline.attempts
    : null;
  const labels = meta !== null && typeof meta.labels === 'object' && meta.labels !== null
    ? meta.labels
    : {};
  const family = typeof meta?.family === 'string' && TASK_FAMILIES.includes(meta.family)
    ? meta.family
    : null;
  const startedAt = Number.isFinite(row?.started_at) ? row.started_at : null;
  const endedAt = Number.isFinite(row?.ended_at) ? row.ended_at : null;
  const durationMs = startedAt !== null && endedAt !== null && endedAt >= startedAt
    ? endedAt - startedAt
    : null;
  return {
    id: typeof row?.id === 'string' ? row.id : '',
    status: typeof row?.status === 'string' ? row.status : '',
    model: typeof row?.model === 'string' && row.model.length > 0 ? row.model : UNKNOWN_MODEL_KEY,
    family,
    kind: typeof labels.kind === 'string' && labels.kind.length > 0 ? labels.kind : null,
    attempts,
    durationMs,
  };
}

/** task_meta 列 → JSON 对象（空串 / 坏 JSON ⇒ null）。 */
function parseTaskMeta(raw) {
  if (typeof raw !== 'string' || raw.length === 0) return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed !== null && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

const TERMINAL_STATUSES = ['completed', 'failed', 'cancelled'];
const IN_FLIGHT_STATUSES = ['queued', 'running', 'awaiting_approval'];

/**
 * 按 model 聚合任务结局。
 * 输入：coerceTaskRow 的输出数组。输出：model → 统计段（键序固定，渲染可快照）：
 *   { taskCount, completed, failed, cancelled, inFlight, successRate, avgRounds,
 *     roundsSampled, avgDurationMs, durationSampled }
 *   · successRate 只看 completed/failed 两态（cancelled 不算成功也不算失败）；
 *   · avgRounds / avgDurationMs 只对有样本的任务求均值，空样本 ⇒ null；
 *   · 键序：model 码位升序（同输入同输出，快照可断言）。
 */
export function summarizeTaskOutcomes(tasks) {
  const groups = new Map();
  for (const task of tasks) {
    const group = groups.get(task.model) ?? {
      taskCount: 0,
      completed: 0,
      failed: 0,
      cancelled: 0,
      inFlight: 0,
      rounds: [],
      durations: [],
    };
    group.taskCount += 1;
    if (task.status === 'completed') group.completed += 1;
    else if (task.status === 'failed') group.failed += 1;
    else if (task.status === 'cancelled') group.cancelled += 1;
    else if (IN_FLIGHT_STATUSES.includes(task.status)) group.inFlight += 1;
    if (task.attempts !== null) group.rounds.push(task.attempts);
    if (task.durationMs !== null) group.durations.push(task.durationMs);
    groups.set(task.model, group);
  }
  const result = {};
  for (const model of [...groups.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))) {
    const group = groups.get(model);
    result[model] = {
      taskCount: group.taskCount,
      completed: group.completed,
      failed: group.failed,
      cancelled: group.cancelled,
      inFlight: group.inFlight,
      successRate: successRateOf(group.completed, group.failed),
      avgRounds: avgOf(group.rounds),
      roundsSampled: group.rounds.length,
      avgDurationMs: avgOf(group.durations),
      durationSampled: group.durations.length,
    };
  }
  return result;
}

/**
 * 分级建议的判据（纯函数）：在 kind / family 两个维度上，找「成功率明显掉队」的模型。
 * 掉队 = 同维度里存在其它模型，且两者都有 ≥ minTasks 条有结局的任务，成功率差 ≥ lagGap
 * （绝对差，0..1）。数据太薄（没有同维度可比对）⇒ 不建议 —— 评测只建议，且不对薄数据瞎说。
 * 返回 [{ dimension: 'kind'|'family', key, model, rate, bestModel, bestRate, suggestion }]。
 */
export function buildTierSuggestions(tasks, { minTasks = 2, lagGap = 0.2 } = {}) {
  const suggestions = [];
  for (const dimension of ['kind', 'family']) {
    /** dimensionKey → model → { completed, failed } */
    const cells = new Map();
    for (const task of tasks) {
      const key = task[dimension];
      if (key === null) continue;
      if (!TERMINAL_STATUSES.includes(task.status)) continue;
      const bucket = (cells.get(key) ?? new Map());
      const model = bucket.get(task.model) ?? { completed: 0, failed: 0 };
      if (task.status === 'completed') model.completed += 1;
      else if (task.status === 'failed') model.failed += 1;
      bucket.set(task.model, model);
      cells.set(key, bucket);
    }
    for (const key of [...cells.keys()].sort()) {
      const bucket = cells.get(key);
      for (const model of [...bucket.keys()].sort()) {
        const rate = successRateOf(bucket.get(model).completed, bucket.get(model).failed);
        if (rate === null) continue;
        const outcomeCount = bucket.get(model).completed + bucket.get(model).failed;
        if (outcomeCount < minTasks) continue;
        let bestModel = null;
        let bestRate = -1;
        for (const other of bucket.keys()) {
          if (other === model) continue;
          const otherStats = bucket.get(other);
          const otherCount = otherStats.completed + otherStats.failed;
          if (otherCount < minTasks) continue;
          const otherRate = successRateOf(otherStats.completed, otherStats.failed);
          if (otherRate === null) continue;
          if (otherRate > bestRate) {
            bestRate = otherRate;
            bestModel = other;
          }
        }
        if (bestModel !== null && bestRate - rate >= lagGap) {
          suggestions.push({
            dimension,
            key,
            model,
            rate,
            bestModel,
            bestRate,
            suggestion:
              `模型 ${model} 在 ${dimension}=${key} 上成功率 ${(rate * 100).toFixed(1)}%，` +
              `明显落后于 ${bestModel}（${(bestRate * 100).toFixed(1)}%）—— ` +
              `建议评估把 ${dimension}=${key} 类任务调度到更强的模型档（只建议，策略不变更）`,
          });
        }
      }
    }
  }
  return suggestions;
}

/**
 * usage 事件按 model 聚合 token（复用 core summarizeUsage 的 byModel 口径）。
 * core 的 groups 是扁平数组（每项 {kind, key, count, totalInput, totalCached, totalOutput,
 * cachedRatio}）—— 这里顺手折成 model → 组 的 map，渲染层不再自己筛。
 */
export function summarizeTokensByModel(events) {
  const summary = summarizeUsage(events, { byModel: true });
  const byModel = {};
  for (const group of summary.groups) {
    if (group.kind === 'model') byModel[group.key] = group;
  }
  return { ...summary, byModel };
}

/** 毫秒 → 人读时长（<1000ms 原样；秒 / 分钟进位，小时以上进位到小时）。 */
export function formatDuration(ms) {
  if (!Number.isFinite(ms) || ms < 0) return '—';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const seconds = ms / 1000;
  if (seconds < 60) return `${seconds.toFixed(1)}s`;
  const minutes = seconds / 60;
  if (minutes < 60) return `${minutes.toFixed(1)}min`;
  return `${(minutes / 60).toFixed(1)}h`;
}

/** 百分比格式：null ⇒ '—'（没有结局就画横线，不画 0%）。 */
export function formatRate(rate) {
  return rate === null ? '—' : `${(rate * 100).toFixed(1)}%`;
}

/**
 * 渲染 markdown 报告。段落结构（每模型一段 + 末尾分级建议段）按合同：
 * 任务数 / 成功率 / 平均返修轮 / 平均耗时 / token 效率（cachedRatio）。
 */
export function renderCapabilityReport({
  dateStr,
  generatedAtIso,
  dataDir,
  taskStats,
  tokenSummary,
  suggestions,
  usageEventCount,
  snapshotMtimeIso,
}) {
  const lines = [];
  lines.push(`# 能力画像报告（${dateStr}）`);
  lines.push('');
  lines.push(`> 生成于 ${generatedAtIso}｜数据目录 \`${dataDir}\`｜库快照 mtime ${snapshotMtimeIso ?? '—'}（结论以快照为界：引擎运行中时内存库可能领先于磁盘）`);
  lines.push('>');
  lines.push('> 数据源：任务库（character_tasks 只读快照）+ L2 usage jsonl。零模型调用（同 L1/L2 红线）：本报告只读本地数据，不跑任何人工基准。');
  lines.push('>');
  lines.push('> 模型归属链：usage 事件（按 taskId 关联，最准）→ characters.model（角色级绑定）→ (未判出)。前两级都拿不到的任务如实归入 (未判出)，不编。');
  lines.push('');
  lines.push('## 每模型画像');
  lines.push('');
  const models = Object.keys(taskStats);
  if (models.length === 0) {
    lines.push('（任务库里没有任何任务行 —— 无画像可画。）');
    lines.push('');
  }
  for (const model of models) {
    const stats = taskStats[model];
    lines.push(`### ${model}`);
    lines.push('');
    lines.push(`- 任务数：${stats.taskCount}（completed ${stats.completed} / failed ${stats.failed} / cancelled ${stats.cancelled} / 在办 ${stats.inFlight}）`);
    lines.push(`- 成功率：${formatRate(stats.successRate)}（只看 completed/failed 两态；cancelled 不计）`);
    lines.push(`- 平均返修轮（pipeline.attempts）：${stats.avgRounds === null ? '—' : stats.avgRounds.toFixed(2)}（样本 ${stats.roundsSampled} 条）`);
    lines.push(`- 平均耗时：${stats.avgDurationMs === null ? '—' : formatDuration(stats.avgDurationMs)}（样本 ${stats.durationSampled} 条）`);
    const tokenGroup = tokenSummary?.byModel?.[model] ?? null;
    if (tokenGroup === null) {
      lines.push('- token 效率（cachedRatio）：—（usage 账里没有该模型的班次）');
    } else {
      lines.push(`- token 效率（cachedRatio）：${(tokenGroup.cachedRatio * 100).toFixed(1)}%（input ${tokenGroup.totalInput} / cached ${tokenGroup.totalCached} / output ${tokenGroup.totalOutput}，班次 ${tokenGroup.count} 次）`);
    }
    lines.push('');
  }
  lines.push('## token 总量（L2 usage jsonl）');
  lines.push('');
  if (usageEventCount === 0) {
    lines.push(`（usage 账 ${usageEventCount} 条事件 —— L2 落账还没有数据；token 列画横线不是 0。）`);
  } else {
    const totals = tokenSummary;
    lines.push(`- 事件 ${totals.count} 条｜input ${totals.totalInput}｜cached ${totals.totalCached}｜output ${totals.totalOutput}｜总 cachedRatio ${(cachedRatioOf(totals.totalInput, totals.totalCached) * 100).toFixed(1)}%`);
  }
  lines.push('');
  lines.push('## 分级建议（只建议，不自动改策略）');
  lines.push('');
  if (suggestions.length === 0) {
    lines.push('当前数据里没有「同维度可比且成功率差 ≥ 20 个百分点」的掉队模型 —— 不给建议（数据太薄时不瞎说）。');
    lines.push('');
    lines.push('> 判据：某模型在某 kind/family 上有 ≥ 2 条有结局的任务，同维度存在其它同样 ≥ 2 条的模型，成功率绝对差 ≥ 0.2。满足才建议；策略文件的变更永远走人工。');
  } else {
    lines.push('| 维度 | 类别 | 模型 | 成功率 | 对比 | 建议 |');
    lines.push('|---|---|---|---|---|---|');
    for (const item of suggestions) {
      lines.push(
        `| ${item.dimension} | ${item.key} | ${item.model} | ${formatRate(item.rate)} | ` +
        `${item.bestModel} ${formatRate(item.bestRate)} | 评估降级/升级 |`
      );
    }
    lines.push('');
    for (const item of suggestions) {
      lines.push(`- ${item.suggestion}`);
    }
    lines.push('');
  }
  lines.push('> 以上全部是读数结论：评测不写 dispatch-policy.json / capability-registry.json（合同边界「不自动改策略」）。');
  lines.push('');
  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// 数据读取（IO 层：只读库快照 + usage 目录）
// ---------------------------------------------------------------------------

/** 任务行 + 角色模型绑定，一条 SQL 拿全（JOIN characters 拿 v18 的 model 列）。 */
function queryTaskRows(db) {
  return db.all(
    `SELECT t.id, t.status, t.started_at, t.ended_at, t.task_meta, c.model AS model
     FROM character_tasks t
     LEFT JOIN characters c ON c.id = t.character_id
     ORDER BY t.created_at, t.id`
  );
}

/** 读 usage 目录全部天文件（一天一个 YYYY-MM-DD.jsonl；目录不在 ⇒ 空数组，不算错误）。 */
function readUsageEvents(dataDir) {
  const usageDir = path.join(dataDir, 'usage');
  let entries = [];
  try {
    entries = fs.readdirSync(usageDir).filter((name) => name.endsWith('.jsonl')).sort();
  } catch {
    return [];
  }
  const events = [];
  for (const name of entries) {
    try {
      events.push(...parseUsageJsonl(fs.readFileSync(path.join(usageDir, name), 'utf8')));
    } catch {
      // 单个天文件读不了跳过（tolerant：坏文件不挡整份报告）
    }
  }
  return events;
}

/** 本地日期 YYYY-MM-DD（报告文件名与标题共用同一份）。 */
export function localDateStr(at = Date.now()) {
  const date = new Date(at);
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${month}-${day}`;
}

// ---------------------------------------------------------------------------
// 编排
// ---------------------------------------------------------------------------

function fail(message, code = 2) {
  process.stderr.write(`${message}\n\n${USAGE}`);
  process.exit(code);
}

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') args.help = true;
    else if (arg === '--data-dir') args.dataDir = argv[++i];
    else if (arg === '--out') args.out = argv[++i];
    else args._.push(arg);
  }
  return args;
}

async function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  if (args.help) {
    process.stdout.write(USAGE);
    return 0;
  }

  let dataDir = args.dataDir;
  if (!dataDir) {
    // 缺省 = 引擎同一份（resolveRuntimePaths，env / 平台约定；零依赖 leaf 可直载）
    const { resolveRuntimePaths } = await import('../src/app/services/runtime-paths.ts');
    dataDir = resolveRuntimePaths().dataDir;
  }

  const db = await openReadonlyDb(dataDir); // 库不存在 ⇒ TypeError → 统一 fail
  try {
    const rawRows = queryTaskRows(db);
    const events = readUsageEvents(dataDir);
    const byTask = usageModelByTask(events);

    const tasks = rawRows.map((row) => coerceTaskRow({ ...row, model: attributeModel(row, byTask) }));
    const taskStats = summarizeTaskOutcomes(tasks);
    const tokenSummary = summarizeTokensByModel(events);
    const suggestions = buildTierSuggestions(tasks);

    const now = Date.now();
    const dateStr = localDateStr(now);
    const out = args.out ?? path.join('reports', 'capability', `${dateStr}.md`);
    const markdown = renderCapabilityReport({
      dateStr,
      generatedAtIso: toIso(now),
      dataDir,
      taskStats,
      tokenSummary,
      suggestions,
      usageEventCount: events.length,
      snapshotMtimeIso: toIso(db.snapshotMtimeMs),
    });
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, markdown, 'utf8');
    const modelCount = Object.keys(taskStats).length;
    process.stdout.write(
      `能力画像报告已写出：${out}（模型 ${modelCount} 档 / 任务 ${tasks.length} 条 / usage 事件 ${events.length} 条 / 建议 ${suggestions.length} 条）\n`
    );
    return 0;
  } finally {
    db.close();
  }
}

const invokedDirectly = process.argv[1] !== undefined
  && path.resolve(process.argv[1]) === path.resolve(import.meta.url.replace('file://', ''));
if (invokedDirectly) {
  main().catch((error) => fail(error instanceof Error ? error.message : String(error)));
}

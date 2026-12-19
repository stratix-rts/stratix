#!/usr/bin/env node
/**
 * AGENT-COMPAT §9 真机证据留证第一刀：按通道聚合既有运行样本（task_1797628049338_3）
 *
 * 只读脚本：从 Stratix 既有任务运行底账（任务账本 sqlite / 每任务 session.log 工件 /
 * 死亡证据链事件）按 agent_kind 聚合真机样本，产出逐通道 evidence 报告 + 汇总索引。
 *
 * 红线（写死在实现里）：
 *   - 只读：sqlite 以 `mode=ro` 打开；只读文件与目录枚举；零进程派生、零网络、零派单。
 *   - 幂等：每次运行整目录重建 reports/agentcompat-e2e/，重复执行结果一致。
 *   - 不编造：无底账样本的通道如实写「无底账样本」；样例原文缺失时如实标注。
 *
 * 运行：node scripts/agentcompat-e2e-evidence.mjs [--out reports/agentcompat-e2e]
 * 退出码：0 = 成功（无论各通道有无样本）；非 0 = 底账不可读等环境性失败。
 */

import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

// ---------------------------------------------------------------------------
// 常量与 CLI
// ---------------------------------------------------------------------------

/** 本机 Stratix 运行底账根（任务账本 / 任务工件都在这里）。 */
const DATA_ROOT = process.env.STRATIX_DATA_ROOT
  ?? path.join(process.env.HOME ?? '', 'Work', 'stratix-autopilot-data');
const DB_PATH = path.join(DATA_ROOT, 'stratix.db.sqlite');
const ARTIFACTS_ROOT = path.join(DATA_ROOT, 'task-artifacts');

/** 仓库根（本脚本假定位于 scripts/ 下）。 */
const REPO_ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');

/** 输出目录。 */
const args = process.argv.slice(2);
const outIdx = args.indexOf('--out');
const OUT_DIR = outIdx >= 0
  ? path.resolve(args[outIdx + 1])
  : path.join(REPO_ROOT, 'reports', 'agentcompat-e2e');

/** 汇总索引之外的固定通道清单：agent_kind 词表（内置七家）+ 本单点名的 qwen / opencode。 */
const CHANNEL_ORDER = [
  'claude-code',
  'codex',
  'dsh',
  'kimi',
  'minimax',
  'openclaw',
  'opencode',
  'qwen',
];

/**
 * 历史角色 id → agent_kind 别名表。
 *
 * 背景：底账 `characters` 表只留现役角色（2026-12-08 之后的名册），早期角色的
 * `character_id`（LRA 桥接期 + 建档期）既不在 `characters`，也不在 `character_id_map`
 * 镜像里 ⇒ 底账里这些任务的承接人解析不出通道（首刀实测 117 条）。
 *
 * 口径（写死在实现里）：
 *   - 每条都必须有**可回放的一手证据**：任务工件 `session.log` 里的
 *     「执行开始 agent=<kind>」step（该 detail 由 src/app/services/task-service.ts
 *     的 `recorder.step(task.id, '执行开始', \`agent=${kind}\`)` 在**准入通过、进程真拉起**
 *     那一刻写出），并与任务 prompt 的角色自述互证。
 *   - 证据不足的一律不进本表：留在 `LEGACY_UNRESOLVED_NOTES` 的 legacy-unresolved 桶，
 *     如实计数，不硬归（宁缺勿编）。
 *   - 本表只在 `characters` / `character_id_map` 都解析不出时兜底（解析顺序见
 *     `loadCharacterKinds`），不改写任何现役角色的归属。
 *
 * 每条的 evidence 字符串逐条指向证据文件（仓内报告路径，或底账工件相对路径 + 行号）。
 */
const LEGACY_CHARACTER_ALIASES = {
  'character_1796382571296_1': {
    kind: 'kimi',
    evidence: [
      '底账工件 task-artifacts/task_1796382571303_1/session.log 第 3 行：「执行开始 agent=kimi」（该角色 53/53 条任务的工件标记一致，无一条异号）',
      '仓内互证 reports/weak-model/task-198.md 第 5 行：同一角色承接的 task_1796438219473_4「worker：`kimi` CLI；弱模型：`glm-5.3-flash`」',
      '仓内互证 reports/weak-model/task-198-live.md 第 5-6 行：同角色承接的 task_1796439310506_1「worker：`kimi` CLI」',
      '冲突如实记：本角色 53 条里 5 条（task_1796450779848_4 等 task_192 族）prompt 自称「你是 Claude Code worker（弱模型 glm-5.3-flash）」，但运行期工件记的仍是 agent=kimi；按运行期事实归 kimi，冲突不掩盖',
    ],
  },
  'character_1796456213738_1': {
    kind: 'claude-code',
    evidence: [
      '底账工件 task-artifacts/task_1796456220992_4/session.log 第 3 行：「执行开始 agent=claude-code」（该角色 10/10 有工件的任务标记一致；余 1 条 task_1796459705288_3 排队即取消、无工件）',
      'prompt 自述互证：task_1796456220992_4 第 1 行「你是 Claude Code worker（当前弱模型 `glm-5.3-flash`）」（该角色 11 条中 9 条同句式）',
    ],
  },
  'character_1796459779751_1': {
    kind: 'claude-code',
    evidence: [
      '底账工件 task-artifacts/task_1796459787385_6/session.log 第 3 行：「执行开始 agent=claude-code」（该角色 11/11 条任务的工件标记一致）',
      'prompt 自述互证：task_1796459787385_6 第 1 行「你是 Claude Code worker（弱模型 `glm-5.3-flash`）」（该角色 11 条中 7 条同句式）',
    ],
  },
  'character_1796469332648_1': {
    kind: 'claude-code',
    evidence: [
      '底账工件 task-artifacts/task_1796469345661_22/session.log 第 3 行：「执行开始 agent=claude-code」（该角色 6/6 条任务的工件标记一致）',
      'prompt 自述互证：该角色 6/6 条任务首句均为「你是 Stratix 的 Claude Code worker（弱模型 glm-5.3-flash 工程托底验证）」',
    ],
  },
  'character_1796469517300_2': {
    kind: 'claude-code',
    evidence: [
      '底账工件 task-artifacts/task_1796469531163_24/session.log 第 3 行：「执行开始 agent=claude-code」（该角色 5/5 条任务的工件标记一致）',
      'prompt 自述互证：task_1796469531163_24 第 1 行「你是 Stratix 的 Claude Code worker（glm-5.3-flash 弱模型工程托底验证）」',
    ],
  },
  'character_1796472210176_3': {
    kind: 'kimi',
    evidence: [
      '底账工件 task-artifacts/task_1796472256963_36/session.log 第 3 行：「执行开始 agent=kimi」（该角色 1/1 条任务的工件标记）',
      '仓内互证（角色自述）：~/.openclaw/workspace/memory/2026-12-05.md 第 13 行「评审角色「明镜」（kimi）已建档（character_1796472210176_3）」',
      'prompt 自述互证：task_1796472256963_36 第 1 行「你是「明镜」，Stratix 独立代码评审」',
    ],
  },
  'character_1796477638529_1': {
    kind: 'claude-code',
    evidence: [
      '底账工件 task-artifacts/task_1796477654589_4/session.log 第 3 行：「执行开始 agent=claude-code」（该角色 2/2 条任务的工件标记一致）',
      '任务性质互证：两条都是「发布验收探针 R2」（prompt 首行「# 发布验收探针 R2 … 只回复：`RELEASE_OK`」），同族发布验收探针在 claude-code 通道下运行',
    ],
  },
  'character_1796477815145_1': {
    kind: 'claude-code',
    evidence: [
      '底账工件 task-artifacts/task_1796477829602_1/session.log 第 3 行：「执行开始 agent=claude-code」（该角色 1/1 条任务的工件标记）',
      '任务性质互证：prompt 首行「# 发布验收探针 R2 … 只回复：`RELEASE_OK`」，与 character_1796477638529_1 同族',
    ],
  },
  'character_1796503996160_1': {
    kind: 'kimi',
    evidence: [
      '底账工件 task-artifacts/task_1796504010368_4/session.log 第 3 行：「执行开始 agent=kimi」（该角色 5/5 有工件的任务标记一致；余 1 条 task_1796504056563_6 排队即取消、无工件）',
      'prompt 自述互证：task_1796504010368_4 第 1 行「你是 Stratix 的 Kimi worker（替代 Harness 验收）」；task_1796504402129_13 第 1 行「你是 Stratix 的 Kimi Code…」',
      'driver 旁证：task_1796504056563_6 的 driver 记作 external:kimi-hengjing（同角色其余 5 条为 external:xunji）',
    ],
  },
  'character_1796613535045_1': {
    kind: 'openclaw',
    evidence: [
      '底账工件 task-artifacts/task_1796613543031_1/session.log 第 3 行：「执行开始 agent=openclaw」（该角色 1/1 条任务的工件标记）',
      'prompt 自述互证：task_1796613543031_1 首行「# 发版后验收：模型绑定未生效埋点（openclaw，task_254_02）」',
      '同工件内旁证：第 4 行 step「模型绑定未生效」detail 原文「已绑定模型 minimax/MiniMax-M4，但 openclaw 的 CLI 不支持指定模型」',
    ],
  },
  'character_1796613560589_2': {
    kind: 'claude-code',
    evidence: [
      '底账工件 task-artifacts/task_1796613560662_4/session.log 第 3 行：「执行开始 agent=claude-code」（该角色 1/1 条任务的工件标记）',
      'prompt 自述互证：task_1796613560662_4 首行「# 发版后验收：模型旗标负向对照（claude-code，task_254_02）」',
    ],
  },
  'character_1796617664545_1': {
    kind: 'kimi',
    evidence: [
      '底账工件 task-artifacts/task_1796617670371_1/session.log 第 3 行：「执行开始 agent=kimi」（该角色 2/2 条任务的工件标记一致）',
      'prompt 自述互证：task_1796617670371_1 首行「# 真机探针：Kimi 通道只回一行字（task_253 live 1）」',
    ],
  },
  'character_1796622645062_1': {
    kind: 'dsh',
    evidence: [
      '底账工件 task-artifacts/task_1796622659771_1/session.log 第 3 行：「执行开始 agent=dsh」（该角色 1/1 条任务的工件标记）',
      'prompt 自述互证：task_1796622659771_1 首行「# 发版验收：DSH 真实任务（master 1d5b5390）」、正文「你是 Stratix 的 DSH worker」',
    ],
  },
};

/**
 * 刻意**不归通道**的历史角色 id（含理由）。
 *
 * 红线：证据不足就整桶留白 —— 这些 id 不进 `LEGACY_CHARACTER_ALIASES`，
 * 生成器把它们计入 legacy-unresolved 桶并在 README 如实报数。
 */
const LEGACY_UNRESOLVED_NOTES = {
  'pool:unclaimed': [
    '拉取式（source=pull）占位承接人，账内常量 packages/task-engine/src/types.ts:452 PULL_TASK_UNASSIGNED_CHARACTER_ID',
    '14 条任务全部由 external:xunji 驱动，承接 worker 是 sac-doctor / sac-smoke-full / test-worker-r3-09 等 MCP 脚本，不是七家 CLI 通道里的任何一家',
    'prompt 自述即写明「实现者 worker=…（模型族 未判出，池 未判出）」—— 模型族在账内从未判出',
    '工件 session.log 里没有任何「执行开始 agent=…」（MCP 认领路径不落该 step）',
    '结论：无法考据归属 ⇒ 整桶留白，不硬归',
  ],
  'char_task_198_live': [
    'reports/weak-model/task-198-live.md 描述的 HTTP 读口验证脚本写入的 A/B 夹具角色（脚本硬编码 characterId="char_task_198_live"）',
    '两条任务 task_198_live_a / task_198_live_b 的 output 原文：「排队任务对账：角色已不存在，任务未派发即作废（角色 char_task_198_live）」—— 从未派发，无任何 harness 执行',
    '工件目录不存在（task-artifacts/task_198_live_a|b 无 session.log），运行期标记无从取证',
    '结论：无可归的执行事实 ⇒ 不进别名表，不归通道',
  ],
};

/** 每通道取样上限（≥3 的验收下限之上再留一点余量，报告保持可读）。 */
const SAMPLES_PER_CHANNEL = 6;

/** 流式事件形状样例的原始行数上限（合同：≤20 行）。 */
const MAX_RAW_LINES = 20;

/** 单条原始样例行的截断宽度（防超长行撑爆报告）。 */
const RAW_LINE_CLIP = 300;

// ---------------------------------------------------------------------------
// 底账读取（全部只读）
// ---------------------------------------------------------------------------

/** @returns {DatabaseSync} */
function openLedger() {
  if (!fs.existsSync(DB_PATH)) {
    fail(`任务账本不存在：${DB_PATH}`);
  }
  // mode=ro：SQLite 驱动层拒绝任何写；连接级只读，不依赖文件系统权限。
  return new DatabaseSync(`file:${DB_PATH}?mode=ro`, { readOnly: true });
}

function fail(message) {
  console.error(`[agentcompat-e2e-evidence] ${message}`);
  process.exit(1);
}

/**
 * character_id → agent_kind 解析表。
 *
 * 解析顺序（合同钉死）：characters → character_id_map → 别名表（LEGACY_CHARACTER_ALIASES）→ 不归。
 * 前两级是现役底账事实；第三级是历史角色 id 的考据兜底（每条带证据引用，见
 * `LEGACY_CHARACTER_ALIASES` 的注释）；四级都解析不出的一律不归 —— 宁缺勿编。
 */
function loadCharacterKinds(db) {
  const map = new Map();
  for (const row of db.prepare('SELECT id, kind FROM characters').all()) {
    if (row.kind) map.set(row.id, row.kind);
  }
  for (const row of db
    .prepare(
      `SELECT m.old_id AS old_id, c.kind AS kind
       FROM character_id_map m JOIN characters c ON c.id = m.new_id`
    )
    .all()) {
    if (row.kind && !map.has(row.old_id)) map.set(row.old_id, row.kind);
  }
  // 第三级：历史角色 id 别名表（只兜底，不覆盖前两级）。
  for (const [oldId, entry] of Object.entries(LEGACY_CHARACTER_ALIASES)) {
    if (!map.has(oldId) && entry.kind) map.set(oldId, entry.kind);
  }
  return map;
}

/**
 * 解析来源逐 id 统计（供考据报告与 README 如实报数）。
 * @returns {{resolvedBy: Map<string, string>, unresolved: Map<string, number>}}
 *   resolvedBy: character_id → 'characters' | 'character_id_map' | 'alias'
 *   unresolved: character_id → 该 id 名下的任务条数
 */
function loadResolutionSources(db, kinds) {
  const resolvedBy = new Map();
  for (const row of db.prepare('SELECT id, kind FROM characters').all()) {
    if (row.kind) resolvedBy.set(row.id, 'characters');
  }
  for (const row of db
    .prepare(
      `SELECT m.old_id AS old_id, c.kind AS kind
       FROM character_id_map m JOIN characters c ON c.id = m.new_id`
    )
    .all()) {
    if (row.kind && !resolvedBy.has(row.old_id)) resolvedBy.set(row.old_id, 'character_id_map');
  }
  for (const oldId of Object.keys(LEGACY_CHARACTER_ALIASES)) {
    if (!resolvedBy.has(oldId)) resolvedBy.set(oldId, 'alias');
  }
  const unresolved = new Map();
  for (const row of db.prepare('SELECT character_id FROM character_tasks').all()) {
    if (kinds.has(row.character_id)) continue;
    unresolved.set(row.character_id, (unresolved.get(row.character_id) ?? 0) + 1);
  }
  return { resolvedBy, unresolved };
}

/** @returns {Array<{taskId:string, kind:string, status:string, createdAt:number, endedAt:number|null}>} */
function loadTasks(db, kinds) {
  const rows = db
    .prepare('SELECT id, character_id, status, created_at, ended_at FROM character_tasks ORDER BY created_at')
    .all();
  const perKind = new Map();
  for (const r of rows) {
    const kind = kinds.get(r.character_id) ?? null;
    if (!kind) continue; // 解析不出通道的行不硬归——宁缺毋滥
    const list = perKind.get(kind) ?? [];
    list.push({
      taskId: r.id,
      kind,
      status: r.status,
      createdAt: r.created_at,
      endedAt: r.ended_at ?? null,
      timeoutMs: null,
      idleTimeoutMs: null,
    });
    perKind.set(kind, list);
  }
  // 补超时预算字段（单独查询避免主查询宽表）
  const budget = db
    .prepare('SELECT id, timeout_ms, idle_timeout_ms FROM character_tasks')
    .all();
  const byId = new Map(budget.map((b) => [b.id, b]));
  for (const list of perKind.values()) {
    for (const t of list) {
      t.timeoutMs = byId.get(t.taskId)?.timeout_ms ?? null;
      t.idleTimeoutMs = byId.get(t.taskId)?.idle_timeout_ms ?? null;
    }
  }
  return perKind;
}

/** 会话事件（task_run 镜像面）：ref_id = 任务号。 */
function loadSessionIndex(db) {
  const byTask = new Map();
  const sessions = db
    .prepare(`SELECT id, ref_id, status FROM sessions WHERE kind = 'task_run'`)
    .all();
  for (const s of sessions) {
    if (!s.ref_id) continue;
    byTask.set(s.ref_id, { sessionId: s.id, status: s.status, events: [] });
  }
  const evStmt = db.prepare(
    'SELECT seq, type, payload, created_at FROM session_events WHERE session_id = ? ORDER BY seq'
  );
  for (const s of sessions) {
    if (!s.ref_id) continue;
    const entry = byTask.get(s.ref_id);
    entry.events = evStmt.all(s.id).map((row) => {
      let payload = row.payload;
      // payload 列是 TEXT 存的 JSON；解析失败保留原文，不吞不编
      if (typeof payload === 'string') {
        try {
          payload = JSON.parse(payload);
        } catch {
          payload = { raw: payload.slice(0, RAW_LINE_CLIP) };
        }
      }
      return { seq: row.seq, type: row.type, payload, created_at: row.created_at };
    });
  }
  return byTask;
}

/** 读取一个任务的原始 session.log 工件（逐行 JSON）；不存在/为空返回 null。 */
function readSessionLog(taskId) {
  const p = path.join(ARTIFACTS_ROOT, taskId, 'session.log');
  if (!fs.existsSync(p)) return null;
  const stat = fs.statSync(p);
  if (stat.size === 0) return null;
  const lines = fs.readFileSync(p, 'utf8').split('\n').filter((l) => l.trim().length > 0);
  const events = [];
  for (const line of lines) {
    try {
      events.push(JSON.parse(line));
    } catch {
      // 工件里混入非 JSON 行：原样保留为 unknown 事件，不吞不编
      events.push({ type: '<unparseable>', raw: line.slice(0, RAW_LINE_CLIP) });
    }
  }
  return { path: p, events };
}

/** 读取 delivery.json 工件（校验/交付面证据）；不存在返回 null。 */
function readDelivery(taskId) {
  const p = path.join(ARTIFACTS_ROOT, taskId, 'delivery.json');
  if (!fs.existsSync(p)) return null;
  try {
    return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// 归一化：底账事件 → §9 需要的四类证据
// ---------------------------------------------------------------------------

/** 从一个任务的事件集合里提取 adapter 侧通道名（执行开始 detail=agent=<kind>）。 */
function extractAgentMarker(events) {
  for (const e of events) {
    if (e.type === 'step' && e.payload?.label === '执行开始') {
      const m = /^agent=(.+)$/.exec(String(e.payload.detail ?? ''));
      if (m) return m[1];
    }
  }
  return null;
}

/** 死亡证据链（「死亡来源链」step 的 detail JSON）。 */
function extractDeathChain(events) {
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const e = events[i];
    if (e.type === 'step' && e.payload?.label === '死亡来源链') {
      try {
        return JSON.parse(String(e.payload.detail));
      } catch {
        return { raw: String(e.payload.detail).slice(0, RAW_LINE_CLIP) };
      }
    }
  }
  return null;
}

/** 上游错误帧（上游限流 step）。 */
function extractRateLimit(events) {
  for (const e of events) {
    if (e.type === 'step' && e.payload?.label === '上游限流') {
      try {
        return JSON.parse(String(e.payload.detail));
      } catch {
        return { raw: String(e.payload.detail).slice(0, RAW_LINE_CLIP) };
      }
    }
  }
  return null;
}

/** 终局原因（failed / completed 事件 payload）。 */
function extractTerminal(events) {
  let failed = null;
  let completed = null;
  for (const e of events) {
    if (e.type === 'failed' && !failed) failed = e.payload ?? {};
    if (e.type === 'completed' && !completed) completed = e.payload ?? {};
  }
  return { failed, completed };
}

/** 失败证据事件（failed 事件 + 死亡来源链 + 上游限流），保持 seq 顺序。 */
function extractFailureSteps(events) {
  return events.filter(
    (e) =>
      e.type === 'failed'
      || (e.type === 'step' && (e.payload?.label === '死亡来源链' || e.payload?.label === '上游限流')),
  );
}

/** 读取工件 session.log 的最后 count 行（终局帧的兜底证据源）。 */
function readLogTail(taskId, count = 3) {
  const p = path.join(ARTIFACTS_ROOT, taskId, 'session.log');
  if (!fs.existsSync(p)) return null;
  if (fs.statSync(p).size === 0) return null;
  const lines = fs.readFileSync(p, 'utf8').split('\n').filter((l) => l.trim().length > 0);
  if (lines.length === 0) return null;
  return { path: p, lines: lines.slice(-count) };
}

/** 真实取消/超时证据：死亡链裁决 cat，或终局帧里的超时/中断原文。 */
function hasCancelEvidence(s) {
  if (s.deathChain?.cat) return true;
  const reason = String(s.terminal.failed?.reason ?? '');
  return /(超时|中断|已终止进程)/.test(reason);
}

/** 输出活动尾样（output_tail 事件原文，做流式事件形状的底账侧代理样例）。 */
function extractOutputTails(events, limit) {
  return events
    .filter((e) => e.type === 'output_tail')
    .slice(0, limit)
    .map((e) => e.payload ?? {});
}

/** 外部会话锚（character_tasks.session_id；adapter resume 面的落账证据）。 */
function loadExternalSessions(db) {
  const map = new Map();
  for (const r of db
    .prepare(`SELECT id, session_id, session_id IS NOT NULL AND session_id <> '' AS has_sid FROM character_tasks WHERE session_id IS NOT NULL AND session_id <> ''`)
    .all()) {
    map.set(r.id, r.session_id);
  }
  return map;
}

/**
 * 真实续发证据：steer 投递以 mode=resume 落进同一上游会话的「已追加指令 /
 * 追加指令后续一轮」step（task-service.ts:8352 / :7254 的留证口径）。
 * 扫全量 task_run 镜像一次，按任务归集，再由调用方按通道分桶。
 */
function loadResumeHits(db) {
  const hits = new Map(); // taskId -> Array<{ label, mode }>
  const rows = db
    .prepare(
      `SELECT s.ref_id AS task_id, json_extract(e.payload, '$.label') AS label,
              json_extract(e.payload, '$.detail') AS detail
       FROM session_events e JOIN sessions s ON s.id = e.session_id
       WHERE s.kind = 'task_run'
         AND json_extract(e.payload, '$.label') IN ('已追加指令', '追加指令后续一轮')`
    )
    .all();
  for (const r of rows) {
    if (!r.task_id) continue;
    const mode = /mode=([^;\s]+)/.exec(String(r.detail ?? ''))?.[1] ?? 'unknown';
    const list = hits.get(r.task_id) ?? [];
    list.push({ label: r.label, mode });
    hits.set(r.task_id, list);
  }
  return hits;
}

// ---------------------------------------------------------------------------
// 通道静态面（adapter 版本证据锚点，只引用仓内事实，不重跑探测）
// ---------------------------------------------------------------------------

/** 每通道的 adapter 静态事实（版本/事件形态），出处全部是仓内既有产物。 */
const ADAPTER_FACTS = {
  'claude-code': {
    binary: 'claude',
    adapter: 'src/app/services/cli-transport/adapters 下 claude-code adapter',
    versionEvidence: [
      'reports/agent-compat/task-217-01/probe.json（claude CLI 2.1.337 真机探测，glm-5.3-flash 后端）',
      'reports/agent-compat/task-217-01/evidence/claude-01-result-json.json',
    ],
    streamShape: 'stream-json（NDJSON）：system/init → thinking_tokens 心跳 → assistant → result 信封',
    manifestCapability: 'drivability/machineEvents/finalStructuredOutput/session = verified（ADAPTER_MANIFEST_EVIDENCE）',
  },
  codex: {
    binary: 'codex',
    adapter: 'codex adapter（exec --json 双代事件兼容）',
    versionEvidence: [
      'docs/AGENT-COMPAT.md §4.2（codex 0.174.0 已装；MCP Server 未确认）',
    ],
    streamShape: '`codex exec --json` JSONL（rollout v2 `type/item.*` 与 legacy `msg.*` 两代信封）',
    manifestCapability: 'drivability/machineEvents = documented（本机真实调用样例缺）',
  },
  dsh: {
    binary: 'npx -y @deepseek-ai/dsh',
    adapter: 'dsh adapter（DSH_ENDPOINT 自声明模型路由）',
    versionEvidence: [
      'src/app/services/cli-transport/manifest.ts dsh 段（headless@0.2.x；task_088 真机跑通）',
      'src/app/services/cli-transport/adapters/__fixtures__/task-219/（0.2.2-rc.5 桩上游抓包）',
    ],
    streamShape: 'NDJSON 运行事件：session/status/text/thinking/tool_call/tool_result/final',
    manifestCapability: 'drivability/machineEvents/finalStructuredOutput/session = verified；canCommit = blocked（snapshot-only 交付）',
  },
  kimi: {
    binary: 'kimi',
    adapter: 'kimi adapter（缺省 stream-json；text 兼容面保留）',
    versionEvidence: [
      'reports/agent-compat/task-217-01/probe.json（kimi-code 2.9.0 真机探测）',
      'docs/AGENT-COMPAT.md §4.2（PATH 首选 2.8.1-1）',
    ],
    streamShape: 'stream-json：{role:meta,type:system.version} / assistant / session.resume_hint',
    manifestCapability: 'drivability/machineEvents/finalStructuredOutput/session = verified（K2/K3 实测）',
  },
  minimax: {
    binary: 'mcode（经 mise exec node@26 + npx）',
    adapter: 'minimax adapter（mcode exec 归一）',
    versionEvidence: [
      'reports/agent-compat/task-217-01/probe.json（mcode 0.8.3 版本/help 实测）',
      'src/app/services/cli-transport/adapters/__fixtures__/task-217-01/mcode-exec-nocredentials-0.8.3.txt',
    ],
    streamShape: '`mcode exec --output-format stream-json`（旗标面 help 实读；真实事件样例缺）',
    manifestCapability: 'auth = blocked（无登录态）；machineEvents = documented；版本/help 面 verified',
  },
  openclaw: {
    binary: 'openclaw',
    adapter: 'openclaw adapter（agent --message --json 经本机 gateway）',
    versionEvidence: [
      'src/app/services/cli-transport/manifest.ts openclaw 段（task_055 真机两轮，openclaw 2026.4.2）',
    ],
    streamShape: 'pretty-print JSON 单文档信封（runId/status/result.payloads/meta.agentMeta），非 jsonl',
    manifestCapability: 'drivability/machineEvents/finalStructuredOutput/session/model = verified（task_055）',
  },
  opencode: {
    binary: 'opencode',
    adapter: 'opencode adapter（run 优先 / serve 端口 / --attach 降级）',
    versionEvidence: [
      'docs/AGENT-COMPAT.md §4.2（opencode 已装；探测未覆盖认证）',
    ],
    streamShape: '`opencode run --format json` NDJSON（两家族事件信封：A 扁平 / B SDK properties.part）',
    manifestCapability: 'drivability/machineEvents = documented（降级路径有测试，真实样例不在册）',
  },
  qwen: {
    binary: 'qwen',
    adapter: '探测目标在册（AGENT_DETECTION_TARGETS tier T2），无内置 CliAdapter',
    versionEvidence: [
      'src/app/services/agent-detector.ts（{ kind: qwen, tier: T2 } 探测登记）',
      'docs/AGENT-COMPAT.md §9（Gemini CLI、Aider 未装未验证；qwen 不在内置七家词表）',
    ],
    streamShape: '无（无内置 adapter，无底账运行）',
    manifestCapability: '无 ADAPTER_MANIFEST_EVIDENCE 条目（内置七家之外）',
  },
};

// ---------------------------------------------------------------------------
// 报告生成
// ---------------------------------------------------------------------------

const clip = (s, n = RAW_LINE_CLIP) => {
  const str = String(s ?? '');
  return str.length > n ? `${str.slice(0, n)}…` : str;
};

const fmtTs = (ms) => (typeof ms === 'number' ? new Date(ms).toISOString() : 'unknown');

/** 原始样例块：逐行裁剪，硬上限 MAX_RAW_LINES 行。 */
function rawBlock(lines) {
  const picked = lines.slice(0, MAX_RAW_LINES).map((l) => clip(l));
  const more = lines.length > MAX_RAW_LINES ? `\n…（另有 ${lines.length - MAX_RAW_LINES} 行略）` : '';
  return picked.join('\n') + more;
}

function buildChannelReport(kind, facts, samples, stat) {
  const lines = [];
  const noSamples = samples.length === 0;

  lines.push(`# agentcompat-e2e 通道证据：${kind}`);
  lines.push('');
  lines.push(`> 生成：${fmtTs(Date.now())} · 生成器：scripts/agentcompat-e2e-evidence.mjs（只读聚合，未派单/未拉进程/未写库）`);
  lines.push(`> 底账：stratix.db.sqlite（mode=ro）+ task-artifacts/*/session.log（只读文件）`);
  lines.push(`> 字段口径对齐 docs/AGENT-COMPAT.md §4.2 能力矩阵与 src/app/services/cli-transport/manifest.ts 的 ADAPTER_MANIFEST_EVIDENCE。`);
  lines.push('');

  // —— adapter 版本
  lines.push('## adapter 版本');
  lines.push('');
  lines.push(`- 二进制/运行链：${facts.binary}`);
  lines.push(`- adapter 落点：${facts.adapter}`);
  lines.push(`- 事件形态：${facts.streamShape}`);
  lines.push(`- Manifest 能力位：${facts.manifestCapability}`);
  lines.push('- 版本证据锚点：');
  for (const ev of facts.versionEvidence) lines.push(`  - ${ev}`);
  lines.push('');

  // —— 样本总览
  lines.push('## 底账样本总览');
  lines.push('');
  if (noSamples) {
    lines.push('**无底账样本** —— 任务账本（character_tasks × characters.kind / character_id_map / 别名表）里没有该通道的任何真实任务运行记录。本报告不编造样例。');
    lines.push('');
    lines.push('## 流式事件形状样例');
    lines.push('');
    lines.push('无（无底账样本）。');
    lines.push('');
    lines.push('## 错误帧 / 死因样例');
    lines.push('');
    lines.push('无（无底账样本）。');
    lines.push('');
    lines.push('## 取消 / 超时样例');
    lines.push('');
    lines.push('无（无底账样本）。');
    lines.push('');
    lines.push('## 会话恢复证据');
    lines.push('');
    lines.push('无（无底账样本）。');
    lines.push('');
    return lines.join('\n');
  }

  const byStatus = {};
  for (const s of samples) byStatus[s.status] = (byStatus[s.status] ?? 0) + 1;
  lines.push(`- 底账任务总数（该通道）：${stat.total}`);
  lines.push(`- 本报告取样：${samples.length} 条（取样规则：终端态优先、带真实证据（死亡链 / 工件日志）优先、新旧兼顾）`);
  lines.push(`- 样本状态分布：${Object.entries(byStatus).map(([k, v]) => `${k}=${v}`).join(' / ')}`);
  lines.push(`- 每任务工件 session.log 覆盖：${stat.withLog}/${stat.total}`);
  lines.push('');

  // —— 逐样本表
  lines.push('## 样本清单（可回放核对）');
  lines.push('');
  lines.push('| 任务号 | 状态 | 创建时间 (UTC) | 工件 session.log | 事件镜像 |');
  lines.push('|---|---|---|---|---|');
  for (const s of samples) {
    lines.push(
      `| ${s.taskId} | ${s.status} | ${fmtTs(s.createdAt)} | ${s.hasLog ? '有' : '无'} | ${s.hasSessionMirror ? '有' : '无'} |`
    );
  }
  lines.push('');
  lines.push('回放方式：`sqlite3 -readonly ~/Work/stratix-autopilot-data/stratix.db.sqlite` 按 `sessions.ref_id = <任务号>` 取事件；或直接读 `~/Work/stratix-autopilot-data/task-artifacts/<任务号>/session.log`。');
  lines.push('');

  // —— 流式事件形状样例
  lines.push('## 流式事件形状样例');
  lines.push('');
  lines.push('> 底账是 Stratix 侧归一后的事件镜像；上游 CLI 的原始流式事件形状以 task-217-01 探测 fixture 为准（见上「版本证据锚点」）。本节给出底账侧样例原文（≤20 行）。');
  lines.push('');
  const stream = samples.find((s) => s.rawLogLines.length > 0);
  if (stream) {
    lines.push(`样例来源：${stream.taskId}（${stream.status}），session.log 前 ${Math.min(stream.rawLogLines.length, MAX_RAW_LINES)} 行：`);
    lines.push('');
    lines.push('```');
    lines.push(rawBlock(stream.rawLogLines));
    lines.push('```');
  } else {
    lines.push('该通道取样里没有非空 session.log 工件 —— 原始行级样例缺，如实不附。');
  }
  lines.push('');

  // —— 错误帧 / 死因
  lines.push('## 错误帧 / 死因样例');
  lines.push('');
  const errorSamples = samples.filter((s) => s.terminal.failed || s.deathChain || s.rateLimit);
  if (errorSamples.length === 0) {
    lines.push('取样里没有失败/死亡样本（该通道取样偏 completed；失败样本见底账 status=failed 的行）。');
  } else {
    for (const s of errorSamples.slice(0, 3)) {
      lines.push(`### ${s.taskId}（${s.status}）`);
      lines.push('');
      if (s.terminal.failed?.reason) {
        lines.push(`- 终局原因（failed.reason 原文）：`);
        lines.push('');
        lines.push('```');
        lines.push(clip(s.terminal.failed.reason, 600));
        lines.push('```');
      }
      if (s.deathChain) {
        lines.push(`- 死亡来源链：\`${JSON.stringify(s.deathChain)}\``);
      }
      if (s.rateLimit) {
        lines.push(`- 上游限流帧：kind=${s.rateLimit.kind ?? 'unknown'}，message=${clip(s.rateLimit.message, 200)}`);
      }
      if (s.delivery?.failureCode) {
        lines.push(`- delivery.failureCode：${s.delivery.failureCode}`);
      }
      // 兜底：账本镜像没有终局帧时（早期任务 / 纯交付失败），退回工件日志尾行。
      if (!s.terminal.failed?.reason && !s.deathChain && !s.rateLimit && s.failureSteps.length === 0) {
        const tail = readLogTail(s.taskId, 3);
        if (tail) {
          lines.push(`- 账本镜像没有终局帧；工件 session.log 最后 ${tail.lines.length} 行：`);
          lines.push('');
          lines.push('```');
          lines.push(rawBlock(tail.lines));
          lines.push('```');
        } else {
          lines.push('- 账本镜像与工件都没有终局帧原文 —— 证据缺口，如实留白。');
        }
      }
      lines.push('');
    }
  }
  lines.push('');

  // —— 取消 / 超时
  lines.push('## 取消 / 超时样例');
  lines.push('');
  const cancelSamples = samples.filter(hasCancelEvidence);
  if (cancelSamples.length === 0) {
    lines.push('取样里没有带真实取消/超时证据的样本（账本 status=cancelled 的行以「样本清单」为准）。');
  } else {
    for (const s of cancelSamples.slice(0, 3)) {
      const bits = [`任务 ${s.taskId}`];
      bits.push(`status=${s.status}`);
      if (s.deathChain) bits.push(`死因 cat=${s.deathChain.cat ?? 'unknown'}（exit=${s.deathChain.exit ?? '?'}，timers=${s.deathChain.timers ?? '?'}` + '）');
      if (!s.deathChain && s.terminal.failed?.reason) bits.push(`终局帧：${clip(s.terminal.failed.reason, 80)}`);
      if (s.timeoutEvidence) bits.push(`timeout_ms=${s.timeoutEvidence.timeoutMs ?? '未单独设定'} / idle_timeout_ms=${s.timeoutEvidence.idleTimeoutMs ?? '未单独设定'}`);
      lines.push(`- ${bits.join('；')}`);
    }
    lines.push('');
    lines.push('> 取消/超时的裁决链在「死亡来源链」事件的 cat 字段：timeout / idle_timeout / cancelled / crash_exit。');
  }
  lines.push('');

  // —— 会话恢复
  lines.push('## 会话恢复证据');
  lines.push('');
  const resumeHits = stat.resumeHits ?? [];
  if (stat.withExternalSession > 0) {
    lines.push(`- 底账为该通道 ${stat.withExternalSession}/${stat.total} 个任务落了外部会话锚（character_tasks.session_id，即 adapter 续接所用的上游 session id）。`);
    const withSid = samples.filter((s) => s.externalSessionId);
    for (const s of withSid.slice(0, 3)) {
      lines.push(`  - ${s.taskId} → session_id \`${clip(s.externalSessionId, 48)}\``);
    }
    const resumeMode = resumeHits.filter((h) => h.mode === 'resume');
    const reseedMode = resumeHits.filter((h) => h.mode !== 'resume');
    if (resumeMode.length > 0) {
      lines.push(`- 真实续发样本（steer 投递 mode=resume，追加指令在同一上游会话内续发）：${resumeMode.length} 条。`);
      for (const h of resumeMode.slice(0, 3)) {
        lines.push(`  - ${h.taskId}（step「${h.label}」）→ 上游会话锚 \`${clip(h.anchor ?? '未落锚', 48)}\``);
      }
    } else {
      lines.push('- 该通道底账里没有 mode=resume 的续发 step —— 只有锚落账，无续发留证。');
    }
    if (reseedMode.length > 0) {
      lines.push(`- 另有 ${reseedMode.length} 条 steer 重发走 mode=${[...new Set(reseedMode.map((h) => h.mode))].join('/')}（新会话重发，不属于同会话恢复，一并如实列出）：`);
      for (const h of reseedMode.slice(0, 2)) {
        lines.push(`  - ${h.taskId}（step「${h.label}」）→ 会话锚 \`${clip(h.anchor ?? '未落锚', 48)}\``);
      }
    }
    lines.push('- 口径说明：底账只证明「会话锚落账、续接面存在」；一次真实的跨轮续接命中（同 id 续发且记忆生效）需要在线复验，底账本身不构成该证据 —— 如实标注，不冒充。');
  } else {
    lines.push('无 —— 底账没有该通道的外部会话锚记录（character_tasks.session_id 全空）。');
  }
  lines.push('');

  // —— 与能力表对齐的缺口
  lines.push('## 与 §4.2 能力表的缺口（如实）');
  lines.push('');
  const gaps = [];
  if (noSamples) gaps.push('整通道无底账运行样本。');
  if (stat.withLog === 0) gaps.push('无每任务原始 session.log 工件，流式事件只能给归一镜像面。');
  if (!samples.some((s) => s.terminal.completed)) gaps.push('取样里无 completed 样本，成功路径的事件序列未覆盖。');
  if (!samples.some((s) => s.terminal.failed || s.deathChain)) gaps.push('取样里无失败/死因样本。');
  if (!samples.some((s) => s.status === 'cancelled' || s.timeoutEvidence)) gaps.push('取样里无取消/超时样本。');
  if (stat.withExternalSession === 0) gaps.push('无外部会话锚落账。');
  if (gaps.length === 0) gaps.push('（本刀取样范围内未见结构性缺口；上游原始流样例仍以探测 fixture 为准。）');
  for (const g of gaps) lines.push(`- ${g}`);
  lines.push('');
  return lines.join('\n');
}

/**
 * 逐 id 归道考据报告（attribution-census.md）。
 *
 * 每个历史角色 id 一行：结论（kind 或不归）、任务条数、解析来源、证据链。
 * 数字全部来自底账实时查询（sqlite 只读），可复现。
 */
function buildCensus(db, kinds, resolvedBy, unresolved) {
  const lines = [];
  const counts = db
    .prepare(
      `SELECT character_id, COUNT(*) AS n FROM character_tasks
       GROUP BY character_id ORDER BY n DESC, character_id`
    )
    .all();
  const totalTasks = counts.reduce((s, r) => s + r.n, 0);
  const aliasIds = Object.keys(LEGACY_CHARACTER_ALIASES);
  const aliasTaskCount = aliasIds.reduce(
    (s, id) => s + (counts.find((c) => c.character_id === id)?.n ?? 0),
    0
  );
  const unresolvedTaskCount = [...unresolved.values()].reduce((s, n) => s + n, 0);

  lines.push('# agentcompat-e2e 归道考据（逐 id）');
  lines.push('');
  lines.push(`> 生成：${fmtTs(Date.now())} · 生成器：scripts/agentcompat-e2e-evidence.mjs（只读聚合，未派单/未拉进程/未写库）`);
  lines.push('> 底账：`stratix.db.sqlite`（sqlite `mode=ro` 只读连接）+ `task-artifacts/<任务号>/session.log`（只读文件）');
  lines.push('');
  lines.push('## 一、口径');
  lines.push('');
  lines.push('- **解析顺序（合同钉死）**：`characters.kind` → `character_id_map`（旧 id → 新角色 kind 镜像）→ `LEGACY_CHARACTER_ALIASES`（历史角色 id 考据别名表，脚本内显式常量，每条带证据引用）→ **不归**。');
  lines.push('- **宁缺勿编**：四级都解析不出的一律不归通道，进入下方「legacy-unresolved」桶，如实计数；别名表里没有的 id 不许进表。');
  lines.push('- **证据优先级**：任务工件 `session.log` 的「执行开始 agent=<kind>」step（运行期事实，由 `src/app/services/task-service.ts` 在准入通过、进程真拉起那一刻写出）＞ 任务 prompt 的角色自述 ＞ 仓内报告的 worker 自报。');
  lines.push('- **数字可复现**：本报告每个数字都出自底账只读查询；复现命令见文末。');
  lines.push('');

  lines.push('## 二、汇总');
  lines.push('');
  lines.push(`- 底账 \`character_tasks\` 总条数：**${totalTasks}**（按 character_id 聚合 ${counts.length} 个 id）`);
  lines.push(`- 别名表条目：**${aliasIds.length}** 条历史角色 id，覆盖 **${aliasTaskCount}** 条任务`);
  lines.push(`- legacy-unresolved（刻意不归）：**${unresolved.size}** 个 id，共 **${unresolvedTaskCount}** 条任务`);
  lines.push(`- 归道后仍不归的任务条数：**${unresolvedTaskCount}**（其余 ${totalTasks - unresolvedTaskCount} 条已归到具体通道）`);
  lines.push('');

  lines.push('## 三、别名表逐 id 考据');
  lines.push('');
  lines.push('| 角色 id | 结论（kind） | 任务条数 | 解析来源 | 证据链 |');
  lines.push('|---|---|---|---|---|');
  for (const id of aliasIds) {
    const entry = LEGACY_CHARACTER_ALIASES[id];
    const n = counts.find((c) => c.character_id === id)?.n ?? 0;
    const source = resolvedBy.get(id) ?? 'alias';
    const chain = entry.evidence.map((e) => `· ${e}`).join('<br>');
    lines.push(`| \`${id}\` | **${entry.kind}** | ${n} | ${source} | ${chain} |`);
  }
  lines.push('');
  lines.push('> 「解析来源」列如实显示该 id 在本刀实际命中的层级：绝大多数为 `alias`（别名表兜底）；若某 id 已被前两级解析到，则如实显示 `characters` / `character_id_map`。');
  lines.push('');

  lines.push('## 四、legacy-unresolved（刻意不归，如实计数）');
  lines.push('');
  lines.push('| 角色 id | 任务条数 | 不归理由 |');
  lines.push('|---|---|---|');
  for (const [id, n] of [...unresolved.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))) {
    const notes = LEGACY_UNRESOLVED_NOTES[id];
    const reason = notes
      ? notes.map((r) => `· ${r}`).join('<br>')
      : '· 未在本刀考据中找到足以定 channel 的一手证据 —— 不硬归（宁缺勿编）';
    lines.push(`| \`${id}\` | ${n} | ${reason} |`);
  }
  lines.push('');
  lines.push('> `pool:unclaimed` 是拉取式（source=pull）的占位承接人，不是真角色；它名下 14 条任务全部由 MCP 认领路径产生，认领方是 sac-doctor / sac-smoke-full 等脚本，账内自述「模型族 未判出」—— 归不了七家通道里的任何一家，故整桶留白。');
  lines.push('> `char_task_198_live` 是读口验证脚本的夹具角色，两条任务「角色已不存在，任务未派发即作废」，从未拉起任何 harness —— 无执行事实可归。');
  lines.push('');

  lines.push('## 五、数字复现命令');
  lines.push('');
  lines.push('```bash');
  lines.push('# 底账逐 id 计数（本报告「任务条数」列的来源）');
  lines.push("sqlite3 -readonly ~/Work/stratix-autopilot-data/stratix.db.sqlite \\");
  lines.push("  \"SELECT character_id, COUNT(*) FROM character_tasks GROUP BY character_id ORDER BY 2 DESC;\"");
  lines.push('');
  lines.push('# 单条 id 的工件「执行开始」标记（别名校验的来源）');
  lines.push("grep -o '\"label\":\"执行开始\",\"detail\":\"[^\"]*\"' \\");
  lines.push("  ~/Work/stratix-autopilot-data/task-artifacts/<任务号>/session.log");
  lines.push('```');
  lines.push('');
  return lines.join('\n');
}

function buildReadme(channelStats, unknownChannelTasks, unresolvedIds, aliasCount) {
  const lines = [];
  lines.push('# agentcompat-e2e 汇总索引');
  lines.push('');
  lines.push(`> 生成：${fmtTs(Date.now())} · 生成器：scripts/agentcompat-e2e-evidence.mjs（只读，幂等覆盖）`);
  lines.push('');
  lines.push('AGENT-COMPAT §9「真实模型端到端运行、流式事件、错误帧和会话恢复」的第一刀：**不派任何真实任务**，只从既有任务运行底账按通道聚合真机样本。');
  lines.push('');
  lines.push('| 通道 | 底账任务数 | 取样数 | 工件 session.log | 外部会话锚 | 报告 | 主要缺口 |');
  lines.push('|---|---|---|---|---|---|---|');
  for (const kind of CHANNEL_ORDER) {
    const st = channelStats.get(kind);
    const file = `${kind}.md`;
    if (!st) {
      lines.push(`| ${kind} | 0 | 0 | - | - | [${file}](${file}) | 无底账样本 |`);
      continue;
    }
    const gaps = [];
    if (st.total === 0) gaps.push('无底账样本');
    if (st.withLog === 0 && st.total > 0) gaps.push('无原始行级工件');
    if (st.withExternalSession === 0) gaps.push('无会话锚');
    if (gaps.length === 0) gaps.push('见通道报告');
    lines.push(`| ${kind} | ${st.total} | ${st.samples} | ${st.withLog} | ${st.withExternalSession} | [${file}](${file}) | ${gaps.join('；')} |`);
  }
  lines.push('');
  lines.push(`逐 id 归道考据（含每个历史角色 id 的证据链）：[attribution-census.md](attribution-census.md)。`);
  lines.push('');
  lines.push(`另有 ${unknownChannelTasks} 条任务的角色 id 在 \`characters\` / \`character_id_map\` / 别名表三处都解析不出 kind，**不硬归通道**，不在上表：${unresolvedIds.map((id) => `\`${id}\``).join('、')}（逐条理由见 attribution-census.md §四）。`);
  lines.push('');
  lines.push('## 口径与红线');
  lines.push('');
  lines.push('- 底账：`stratix.db.sqlite`（sqlite `mode=ro` 只读连接）+ `task-artifacts/<任务号>/session.log`（只读文件）。');
  lines.push(`- 通道归属（解析顺序）：\`character_tasks.character_id → characters.kind\` → \`character_id_map\`（旧 id 镜像）→ **\`LEGACY_CHARACTER_ALIASES\` 别名表**（历史角色 id 的考据兜底，本刀新增，共 ${aliasCount} 条，每条在脚本内带证据引用注释）→ **不归**。`);
  lines.push('- 别名表的存在与条数如实写明：见上一行与 `attribution-census.md` §三；每条别名的证据文件都能在考据报告里指到。');
  lines.push('- 解析不出的 id 一律不归（宁缺勿编），进 legacy-unresolved 桶如实计数。');
  lines.push('- 本刀不派真实任务、不做嵌套派单、不写库、不拉起任何进程；重复执行幂等覆盖同目录。');
  lines.push('- 上游 CLI 原始流式事件的真机形状仍以 `reports/agent-compat/task-217-01/`（claude / kimi / mcode / openclaw 探测）与 `src/app/services/cli-transport/adapters/__fixtures__/` 为准；底账侧是 Stratix 归一后的事件镜像，报告里两者分开标注。');
  lines.push('- 无样本的通道如实写「无底账样本」，不编造。');
  lines.push('');
  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// 主流程
// ---------------------------------------------------------------------------

function main() {
  const db = openLedger();
  const kinds = loadCharacterKinds(db);
  const perKind = loadTasks(db, kinds);
  const sessionIndex = loadSessionIndex(db);
  const externalSessions = loadExternalSessions(db);
  const resumeHitsByTask = loadResumeHits(db);

  /** 全库无法解析 kind 的任务数（README 里如实报）。 */
  let unknownChannelTasks = 0;
  {
    const all = db.prepare('SELECT character_id FROM character_tasks').all();
    for (const r of all) if (!kinds.has(r.character_id)) unknownChannelTasks += 1;
  }
  /** 逐 id 解析来源与仍不归的 id（考据报告 + README 用）。 */
  const { resolvedBy, unresolved } = loadResolutionSources(db, kinds);

  // 输出目录重建（幂等）
  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  fs.mkdirSync(OUT_DIR, { recursive: true });

  const channelStats = new Map();

  for (const kind of CHANNEL_ORDER) {
    const tasks = perKind.get(kind) ?? [];
    const facts = ADAPTER_FACTS[kind];
    // 该通道里带 mode=resume 续发 step 的任务（附上游会话锚）
    const channelResumeHits = tasks
      .filter((t) => resumeHitsByTask.has(t.taskId))
      .map((t) => ({
        taskId: t.taskId,
        anchor: externalSessions.get(t.taskId) ?? null,
        ...resumeHitsByTask.get(t.taskId)[0],
      }));

    if (tasks.length === 0) {
      fs.writeFileSync(path.join(OUT_DIR, `${kind}.md`), buildChannelReport(kind, facts, [], {
        total: 0, withLog: 0, withExternalSession: 0, samples: 0, resumeHits: [],
      }));
      channelStats.set(kind, { total: 0, samples: 0, withLog: 0, withExternalSession: 0 });
      continue;
    }

    // 取样：终端态优先（failed/cancelled 有证据价值）、带真实证据优先、新旧兼顾。
    const hasLog = (taskId) => {
      const p = path.join(ARTIFACTS_ROOT, taskId, 'session.log');
      try {
        return fs.existsSync(p) && fs.statSync(p).size > 0;
      } catch {
        return false;
      }
    };
    const score = (t) => {
      let v = 0;
      if (t.status === 'failed') v += 4;
      if (t.status === 'cancelled') v += 3;
      if (t.status === 'completed') v += 2;
      const mirror = sessionIndex.get(t.taskId);
      const hasDeath = mirror?.events.some((e) => e.type === 'step' && e.payload?.label === '死亡来源链');
      if (hasDeath) v += 3;
      if (externalSessions.has(t.taskId)) v += 1;
      if (hasLog(t.taskId)) v += 2;
      return v;
    };
    // 状态分桶取样：failed / completed / cancelled 各取 2 条（不足则由其余状态补足），
    // 桶内按 score 排序（证据密度优先），保证报告里三类证据面都有机会出现。
    const pickedSet = new Set();
    const picked = [];
    const take = (list, n) => {
      for (const t of list) {
        if (picked.length >= SAMPLES_PER_CHANNEL) break;
        if (pickedSet.has(t.taskId)) continue;
        pickedSet.add(t.taskId);
        picked.push(t);
        if (picked.length >= n) break;
      }
    };
    const sorted = [...tasks].sort((a, b) => score(b) - score(a) || b.createdAt - a.createdAt);
    const bucket = (status) => sorted.filter((t) => t.status === status);
    take(bucket('failed'), 2);
    take(bucket('completed'), 2);
    take(bucket('cancelled'), 2);
    take(sorted, SAMPLES_PER_CHANNEL);

    const samples = picked.map((t) => {
      const mirror = sessionIndex.get(t.taskId);
      const events = mirror?.events ?? [];
      const log = readSessionLog(t.taskId);
      const logEvents = log?.events ?? [];
      const allEvents = [...events, ...logEvents];
      return {
        taskId: t.taskId,
        status: t.status,
        createdAt: t.createdAt,
        hasLog: Boolean(log),
        hasSessionMirror: Boolean(mirror),
        rawLogLines: logEvents.map((e) => JSON.stringify(e)),
        terminal: extractTerminal(allEvents),
        failureSteps: extractFailureSteps(allEvents),
        deathChain: extractDeathChain(allEvents),
        rateLimit: extractRateLimit(allEvents),
        externalSessionId: externalSessions.get(t.taskId) ?? null,
        timeoutEvidence: t.timeoutMs != null || t.idleTimeoutMs != null
          ? { timeoutMs: t.timeoutMs, idleTimeoutMs: t.idleTimeoutMs }
          : null,
        delivery: readDelivery(t.taskId),
        agentMarker: extractAgentMarker(allEvents),
      };
    });

    const withLog = tasks.filter((t) => {
      const p = path.join(ARTIFACTS_ROOT, t.taskId, 'session.log');
      return fs.existsSync(p) && fs.statSync(p).size > 0;
    }).length;
    const withExternalSession = tasks.filter((t) => externalSessions.has(t.taskId)).length;

    const stat = { total: tasks.length, samples: samples.length, withLog, withExternalSession, resumeHits: channelResumeHits };
    channelStats.set(kind, stat);

    fs.writeFileSync(
      path.join(OUT_DIR, `${kind}.md`),
      buildChannelReport(kind, facts, samples, stat),
    );

    // 通道一致性自检：执行开始 detail=agent=<kind> 与账本归属应一致（不一致如实记 stderr）
    for (const s of samples) {
      if (s.agentMarker && s.agentMarker !== kind) {
        console.error(`[warn] ${s.taskId}: 账本 kind=${kind} 但执行开始 detail=${s.agentMarker}（保留账本归属，差异如实）`);
      }
    }
  }

  fs.writeFileSync(
    path.join(OUT_DIR, 'attribution-census.md'),
    buildCensus(db, kinds, resolvedBy, unresolved)
  );
  fs.writeFileSync(
    path.join(OUT_DIR, 'README.md'),
    buildReadme(
      channelStats,
      unknownChannelTasks,
      [...unresolved.keys()].sort(),
      Object.keys(LEGACY_CHARACTER_ALIASES).length
    )
  );

  // 摘要
  let totalSamples = 0;
  const nonEmpty = [];
  for (const [kind, st] of channelStats) {
    if (st.samples > 0) {
      totalSamples += st.samples;
      nonEmpty.push(`${kind}=${st.samples}`);
    }
  }
  console.log(`[agentcompat-e2e-evidence] 输出目录：${OUT_DIR}`);
  console.log(`[agentcompat-e2e-evidence] 非空通道（${nonEmpty.length}）：${nonEmpty.join(', ')}`);
  console.log(`[agentcompat-e2e-evidence] 样本总数：${totalSamples}`);
  db.close();
}

main();

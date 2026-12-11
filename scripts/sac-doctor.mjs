#!/usr/bin/env node
/**
 * SAC D12 · doctor 式自检（七项，逐项 ✅/❌ + 汇总行）
 * ---------------------------------------------------------------------------
 * 七项检查（合同 designs-2026-12-09/sac/specs/D12-capability-doctor.md）：
 *   1. 库 schema 版本 = 当前（TARGET_SCHEMA_VERSION 与库快照 MAX(schema_version) 比对）
 *   2. 池配置完整性（策略文件的池都有模型映射与 worker 组；缺 ⇒ ❌ 带定位）
 *   3. 账本投影一致性（复用 L1 的 verify 入口：spawn scripts/stratix-ledger.mjs verify）
 *   4. worker 通道连通（R3-09 四项的自动化精简版：tools/list ≥ 40 + 入队/认领/取消回环，
 *      用测试任务做，跑完即清）
 *   5. MCP 工具面计数（≥ 40 且含 worker 四拍 + goal 三工具）
 *   6. 发版一致性（部署检出 HEAD == origin/master，且 D10 的 smoke PASS —— 复用
 *      scripts/sac-release.mjs smoke）
 *   7. L2 usage 落账近 24h 有数据（无 ⇒ ⚠️，不算 ❌）
 *
 * 退出码：有 ❌ ⇒ 1；只有 ✅/⚠️ ⇒ 0。可被发版冒烟（D10）复用为深度冒烟。
 *
 * 零模型调用红线：本脚本的全部动作是本地读数 + 本机 HTTP MCP 工具调用 + 一次真机回环。
 * 回环只动「入队 → 看候选 → 排队取消」这些引擎既有工具，不 spawn 任何 worker transport、
 * 不签发唤醒票（runPullTaskRound 只由唤醒票路径触发），引擎侧不会起任何模型调用。
 *
 * 回环拍式（真机三跑换来的设计，如实记录）：
 *   A：入队(P0) → 认领拍（claim:false 只看候选，**不取租约**）→ 排队取消（终态 cancelled）
 *   B：入队 → 排队取消（终态 cancelled）
 * 两条都收进终态 = 「跑完即清」。为什么认领拍不做真认领（claim:true）、也不做显式交付：
 *   · claim:true 原子抓走池首候选 —— 池里有真实任务在排（真机三跑就抓走了引擎为上一轮
 *     测试交付自动生成的评审任务）时，这是在抢别人的活，回环不该带租约回家；
 *   · stratix_task_complete 会触发引擎给交付自动生成跨模型评审拉任务（真机二跑实测），
 *     评审由引擎的评审 worker 用真模型跑 —— 间接破零模型调用红线；
 *   · 认领持有中的 pull 任务按设计不可被 stratix_task_cancel 停（stopTask 如实拒绝
 *     no-active-run，task-service.test.ts:5022 钉着）—— 真认领+不交付的任务只能等租约
 *     到期，违背「跑完即清」。
 * 所以认领拍退到 claim:false：同一工具、同一鉴权闸、同一候选管线，读得到自己的 P0 测试
 * 任务就算通道连通；租约与交付链路由 R3-09 的真唤醒链路门禁覆盖（不在本片重复）。
 * A 的候选断言只要求「候选列表里看得见 A」（池首可能被更早排队的真实 P0 占着，不比排序）。
 *
 * driver 身份（如实记录）：入队 / 取消要过活跃 driver 闸；本脚本**不接管** driver
 * （stratix_driver_claim 会把真实编排方挤下去，脚本中途崩了就没人还位）。做法：从
 * <dataDir>/drivers.json 读当前活跃 driver 的标识原样带上 —— 该闸只是字符串比对，借道
 * 不改任何 driver 状态；测试任务在 prompt 与 title 里自报家门（sac-doctor），审计可辨。
 *
 * 注：判定函数（judge*）全部纯函数、依赖全靠入参注入 —— 用例构造输入直测 ✅/❌ 两路
 * （jest 不收 .mjs，经 `node --input-type=module -e` 注入，与 tests/sac-release.test.ts 同手法）。
 *
 * 用法：node scripts/sac-doctor.mjs [--data-dir <目录>] [--mcp-url <URL>] [--skip-loop]
 *   --skip-loop  跳过第 4 项的真机回环（只跑只读检查；第 4 项报 ⚠️ 跳过 —— 不算 ❌）
 * 退出码：0 全绿（允许 ⚠️）；1 有 ❌；2 用法错误 / 权威库不存在。
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

import { DISPATCH_POLICY_VERSION } from '../src/core/dispatch-policy/types.ts';
import { DEFAULT_TASK_DRIVER } from '../src/core/task/driver.ts';
import { TARGET_SCHEMA_VERSION } from '../src/stratix-database/schema-version.ts';
import { openReadonlyDb, toIso } from './lib/sac-db.mjs';
import { parseUsageJsonl } from './sac-capability-report.mjs';

const USAGE = `用法：
  node scripts/sac-doctor.mjs [--data-dir <目录>] [--mcp-url <URL>] [--skip-loop]

  --data-dir   引擎数据目录；缺省 = resolveRuntimePaths 的 dataDir
  --mcp-url    MCP HTTP 端点；缺省 http://127.0.0.1:7724/mcp（autopilot 实例 PORT=7724）
  --skip-loop  跳过第 4 项真机回环（第 4 项报 ⚠️ 跳过，不算 ❌）
  -h/--help    打印本用法

退出码：0 全绿（允许 ⚠️）；1 有 ❌；2 用法错误 / 权威库不存在。
`;

// ---------------------------------------------------------------------------
// 常量（合同值，只此一份）
// ---------------------------------------------------------------------------

/** 第 5 项：工具面件数下限（合同「≥ 40」）。 */
export const MIN_TOOL_COUNT = 40;
/** 第 5 项：worker 四拍（合同点名）。 */
export const WORKER_FOUR_BEAT = [
  'stratix_task_enqueue',
  'stratix_task_claim',
  'stratix_task_heartbeat',
  'stratix_task_complete',
];
/** 第 5 项：goal 三工具（E15）。 */
export const GOAL_THREE_TOOLS = ['stratix_goal_get', 'stratix_goal_propose', 'stratix_goal_advance'];
/** 第 7 项：usage 落账的新鲜窗口（24h）。 */
export const USAGE_FRESH_WINDOW_MS = 24 * 60 * 60 * 1000;
/** 回环测试任务的 worker 身份（自报，driver-fallback 鉴权路径 —— R3-09 实测可行）。 */
export const TEST_WORKER_ID = 'sac-doctor-loop';
/** 测试任务 title 前缀（跑完即清的对账键：凭它扫有没有没收尾的测试任务）。 */
export const TEST_TASK_TITLE_PREFIX = '[sac-doctor] 通道连通测试';
/** 默认沙盒副本（drivers.json 的检索键；与 core 的 DEFAULT_INSTANCE_ID 同值）。 */
export const DEFAULT_SANDBOX_INSTANCE = 'wsp_sandbox';

// ---------------------------------------------------------------------------
// 纯判定函数（依赖全注入，用例直测）
// ---------------------------------------------------------------------------

/** 检查 1：库 schema 版本 = 当前。 */
export function judgeSchemaVersion({ dbVersion, expectedVersion = TARGET_SCHEMA_VERSION }) {
  const ok = dbVersion === expectedVersion;
  return {
    key: 'schema-version',
    label: '库 schema 版本 = 当前',
    ok,
    detail: ok
      ? `库版本 = ${dbVersion}，代码目标版本 = ${expectedVersion}`
      : `库版本 = ${dbVersion ?? '（读不到）'}，代码目标版本 = ${expectedVersion} —— 引擎没跑到最新迁移（先启动引擎完成迁移，或核对部署检出是否最新）`,
  };
}

/**
 * 检查 2：池配置完整性。输入（全部注入）：
 *   policy: null（文件不在）/ {source:'degraded', problem} / {version, pools, priority, reserve, weights, budgets, ...}
 *   records: capability-registry 的记录数组（文件不在 ⇒ []）
 * 检查三件事：策略文件没坏（坏了 ⇒ ❌ 带文件与原因）；每个池有模型映射（modelFamilies 非空）
 * 与 worker 组（capability-registry 里 pool=<名> 的记录 ≥ 1）；引用字段不悬空（priority /
 * reserve / weights / budgets 里出现的池名都在 pools 里，缺 ⇒ ❌ 带字段路径）。
 */
export function judgePoolConfig({ policy, records, policyPath, registryPath }) {
  const checks = [];
  if (policy === null) {
    // 文件不在 = 引擎按缺省空池策略跑：没有池就没有「池缺配置」，判定通过、如实注明。
    checks.push({
      key: 'pool-config',
      label: '池配置完整性',
      ok: true,
      detail: `策略文件不在（${policyPath}）—— 引擎按缺省空池策略运行，无池即无缺配；要接入 worker 先写策略与能力登记表`,
    });
    return checks;
  }
  if (policy.degraded === true) {
    checks.push({
      key: 'pool-config',
      label: '池配置完整性',
      ok: false,
      detail: `策略文件不合法，引擎已降级为默认空池：${policy.problem} @ ${policyPath}`,
    });
    return checks;
  }
  const pools = policy.pools ?? {};
  const poolNames = Object.keys(pools);
  const registryRecords = Array.isArray(records) ? records : [];
  // ① 每个池：模型映射（modelFamilies 非空）+ worker 组（registry 有 pool=<名> 的记录）
  for (const name of poolNames) {
    const pool = pools[name];
    const families = Array.isArray(pool?.modelFamilies) ? pool.modelFamilies : [];
    if (families.length === 0) {
      checks.push({
        key: 'pool-config',
        label: '池配置完整性',
        ok: false,
        detail: `池「${name}」的 modelFamilies 为空（模型映射缺失）@ ${policyPath}`,
      });
    }
    const workers = registryRecords.filter((record) => record?.pool === name);
    if (workers.length === 0) {
      checks.push({
        key: 'pool-config',
        label: '池配置完整性',
        ok: false,
        detail: `池「${name}」没有 worker 组：capability-registry 里没有任何 pool=${name} 的记录 @ ${registryPath}`,
      });
    }
  }
  // ② 引用完整性：引用字段里出现的池名必须存在于 pools（悬空 ⇒ ❌ 带字段路径）
  const referenceFields = [];
  for (const name of policy.priority?.default ?? []) referenceFields.push(['priority.default', name]);
  for (const [kind, names] of Object.entries(policy.priority?.byKind ?? {})) {
    for (const name of names) referenceFields.push([`priority.byKind.${kind}`, name]);
  }
  for (const [name] of Object.entries(policy.reserve ?? {})) referenceFields.push(['reserve', name]);
  for (const [name] of Object.entries(policy.weights ?? {})) referenceFields.push(['weights', name]);
  for (const [name] of Object.entries(policy.budgets ?? {})) referenceFields.push(['budgets', name]);
  for (const [field, name] of referenceFields) {
    if (!(name in pools)) {
      checks.push({
        key: 'pool-config',
        label: '池配置完整性',
        ok: false,
        detail: `字段 ${field} 引用了不存在的池「${name}」@ ${policyPath}`,
      });
    }
  }
  if (checks.length === 0) {
    checks.push({
      key: 'pool-config',
      label: '池配置完整性',
      ok: true,
      detail: `策略 ${poolNames.length} 个池（${poolNames.join('、') || '无'}），worker 记录 ${registryRecords.length} 条；模型映射 / worker 组 / 引用完整`,
    });
  }
  return checks;
}

/**
 * 检查 3：账本投影一致性 —— 判定 L1 verify 入口的退出码与输出（spawn 在 IO 层）。
 * L1 约定：0 = 一致；1 = 有漂移（stdout 有 `DRIFT <kind>\\t<taskId>` 行）；其它 = 命令本身失败。
 */
export function judgeLedgerVerify({ rc, stdout = '' }) {
  const driftLines = String(stdout).split('\n').filter((line) => line.startsWith('DRIFT '));
  if (rc === 0) {
    const summary = String(stdout).split('\n').filter((line) => line.includes('ledger verify')).pop();
    return {
      key: 'ledger-projection',
      label: '账本投影一致性（L1 verify）',
      ok: true,
      detail: (summary ?? 'ledger verify：ok').trim(),
    };
  }
  if (rc === 1) {
    return {
      key: 'ledger-projection',
      label: '账本投影一致性（L1 verify）',
      ok: false,
      detail: `L1 verify 报 ${driftLines.length} 条漂移：${driftLines.slice(0, 5).join('；')}${driftLines.length > 5 ? ` 等 ${driftLines.length} 条` : ''}`,
    };
  }
  return {
    key: 'ledger-projection',
    label: '账本投影一致性（L1 verify）',
    ok: false,
    detail: `L1 verify 命令本身失败（rc=${rc}）—— 先看 stratix-ledger.mjs 自己的报错`,
  };
}

/**
 * 检查 5：MCP 工具面计数 —— ≥ MIN_TOOL_COUNT 且含 worker 四拍 + goal 三工具。
 */
export function judgeToolSurface({ names }) {
  const list = Array.isArray(names) ? names : [];
  const missing = [...WORKER_FOUR_BEAT, ...GOAL_THREE_TOOLS].filter((name) => !list.includes(name));
  const countOk = list.length >= MIN_TOOL_COUNT;
  return {
    key: 'mcp-tool-surface',
    label: `MCP 工具面计数（≥ ${MIN_TOOL_COUNT} + 四拍 + goal 三工具）`,
    ok: countOk && missing.length === 0,
    detail: countOk
      ? missing.length === 0
        ? `tools/list ${list.length} 件 ≥ ${MIN_TOOL_COUNT}；worker 四拍与 goal 三工具全部在线`
        : `tools/list ${list.length} 件，但缺：${missing.join('、')}`
      : `tools/list 只有 ${list.length} 件（< ${MIN_TOOL_COUNT}）${missing.length > 0 ? `；缺：${missing.join('、')}` : ''}`,
  };
}

/**
 * 检查 4：worker 通道连通 —— tools/list 件数 + 回环四步 + 清理判定（全部注入）。
 * steps: [{name:'enqueue-deliver', ok, detail}, {name:'claim', ...}, {name:'complete', ...},
 *         {name:'enqueue-cancel', ...}, {name:'cancel', ...}]
 * cleanup: {ok, detail, nonTerminal: [taskId...]} —— 两条测试任务都收进终态（跑完即清）。
 */
export function judgeWorkerChannel({ toolCount, steps, cleanup, skipped = false, skipReason = null }) {
  if (skipped) {
    return {
      key: 'worker-channel',
      label: 'worker 通道连通（回环）',
      ok: 'warn',
      detail: `真机回环被跳过（${skipReason ?? '--skip-loop'}）—— 只读检查照跑，通道连通性本次未验证`,
    };
  }
  const failedSteps = (steps ?? []).filter((step) => !step.ok);
  const details = [];
  if ((toolCount ?? 0) < MIN_TOOL_COUNT) {
    details.push(`tools/list 只有 ${toolCount ?? 0} 件（< ${MIN_TOOL_COUNT}）`);
  }
  for (const step of failedSteps) details.push(`${step.name}：${step.detail}`);
  if (cleanup && !cleanup.ok) details.push(`清理不干净：${cleanup.detail}`);
  const ok = (toolCount ?? 0) >= MIN_TOOL_COUNT && failedSteps.length === 0 && (!cleanup || cleanup.ok);
  return {
    key: 'worker-channel',
    label: 'worker 通道连通（回环）',
    ok,
    detail: ok
      ? `tools/list ${toolCount} 件；入队→认领拍（claim:false 候选可见）→排队取消 与 入队→排队取消 两条测试任务全通，双终态跑完即清（无未收尾测试任务）`
      : details.join('；') || '回环未通过（无明细）',
  };
}

/** 检查 6：发版一致性 —— 部署检出 HEAD == origin/master，且 D10 smoke PASS。 */
export function judgeRelease({ deployHead, originMasterHead, smokeRc, deployPath }) {
  const headsEqual = deployHead !== null && deployHead === originMasterHead;
  const smokeOk = smokeRc === 0;
  return {
    key: 'release-consistency',
    label: '发版一致性（部署 HEAD == origin/master + D10 smoke）',
    ok: headsEqual && smokeOk,
    detail: headsEqual
      ? smokeOk
        ? `部署 HEAD = origin/master = ${deployHead?.slice(0, 12)} @ ${deployPath}；D10 smoke PASS`
        : `部署 HEAD 与 origin/master 一致（${deployHead?.slice(0, 12)}），但 D10 smoke 失败（rc=${smokeRc}）—— 看 sac-release smoke 的输出`
      : `部署 HEAD ${deployHead?.slice(0, 12) ?? '（读不到）'} ≠ origin/master ${originMasterHead?.slice(0, 12) ?? '（读不到）'} @ ${deployPath}${smokeOk ? '；D10 smoke PASS' : `；D10 smoke 也失败（rc=${smokeRc}）`}`,
  };
}

/** 检查 7：L2 usage 落账近 24h 有数据 —— 有 ⇒ ✅；无 ⇒ ⚠️（不算 ❌）。 */
export function judgeUsageFresh({ latestAt, eventCount, now = Date.now(), windowMs = USAGE_FRESH_WINDOW_MS }) {
  if (latestAt !== null && Number.isFinite(latestAt) && now - latestAt <= windowMs) {
    return {
      key: 'usage-fresh',
      label: 'L2 usage 落账近 24h 有数据',
      ok: true,
      detail: `最近一条班次账目在 ${toIso(latestAt)}（${eventCount} 条事件在窗口内）`,
    };
  }
  return {
    key: 'usage-fresh',
    label: 'L2 usage 落账近 24h 有数据',
    ok: 'warn',
    detail: latestAt === null
      ? `usage 账没有可读事件（<dataDir>/usage/ 不在或为空）—— L2 落账还没有班次数据，不算故障`
      : `最近一条账目是 ${toIso(latestAt)}（超过 24h 窗口）—— 近一天没有班次 usage 落账，不算故障`,
  };
}

/** 汇总：任一 ok === false ⇒ 退出码 1；⚠️ 不算失败。 */
export function judgeOverall(checks) {
  const failed = checks.filter((check) => check.ok === false);
  const warned = checks.filter((check) => check.ok === 'warn');
  const passed = checks.length - failed.length - warned.length;
  return {
    exitCode: failed.length > 0 ? 1 : 0,
    failedCount: failed.length,
    warnedCount: warned.length,
    summaryLine: `doctor 汇总：${checks.length} 项 —— ✅ ${passed} / ⚠️ ${warned.length} / ❌ ${failed.length}${failed.length > 0 ? '（有 ❌，退出码 1）' : '（退出码 0）'}`,
  };
}

/** 渲染输出（逐项一行 + 汇总行）。 */
export function renderDoctorOutput(checks, overall) {
  const lines = [];
  for (const check of checks) {
    const mark = check.ok === true ? '✅' : check.ok === 'warn' ? '⚠️ ' : '❌';
    lines.push(`${mark} ${check.label} —— ${check.detail}`);
  }
  lines.push(overall.summaryLine);
  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// IO 层（main 专用：文件 / 子进程 / HTTP）
// ---------------------------------------------------------------------------

/** git rev-parse（不经 shell）。 */
function gitRevParse(repo, ref) {
  const res = spawnSync('git', ['-C', repo, 'rev-parse', ref], {
    encoding: 'utf8',
    timeout: 30000,
  });
  return res.status === 0 ? String(res.stdout).trim() : null;
}

/**
 * 读策略文件现状（镜像引擎口径：文件不在 = absent；JSON 坏 / 版本不对 = degraded。
 * 深校验在引擎的 validatePolicy —— 本读口只判「引擎会不会降级」的同级条件，判定里如实注明）。
 */
function readPolicySnapshot(dataDir) {
  const policyPath = path.join(dataDir, 'dispatch-policy.json');
  let raw;
  try {
    raw = fs.readFileSync(policyPath, 'utf8');
  } catch (error) {
    if (error?.code === 'ENOENT') return { snapshot: null, policyPath };
    return { snapshot: { degraded: true, problem: `读文件失败：${error.message}` }, policyPath };
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    return { snapshot: { degraded: true, problem: `不是合法 JSON：${error.message}` }, policyPath };
  }
  if (parsed === null || typeof parsed !== 'object' || parsed.version !== DISPATCH_POLICY_VERSION) {
    return {
      snapshot: { degraded: true, problem: `version 不是 ${DISPATCH_POLICY_VERSION}（引擎会按坏文件降级）` },
      policyPath,
    };
  }
  return { snapshot: parsed, policyPath };
}

/** 读 capability-registry（文件不在 ⇒ 空记录数组 —— store 的缺省起点）。 */
function readCapabilityRecords(dataDir) {
  const registryPath = path.join(dataDir, 'capability-registry.json');
  try {
    const parsed = JSON.parse(fs.readFileSync(registryPath, 'utf8'));
    return { records: Array.isArray(parsed?.records) ? parsed.records : [], registryPath };
  } catch {
    return { records: [], registryPath };
  }
}

/**
 * 读活跃 driver（借道的依据）：<dataDir>/drivers.json 里默认沙盒副本的活跃 driver 标识。
 * 文件不在 / 没有该副本的条目 ⇒ null（调用方回落 DEFAULT_TASK_DRIVER —— 未注册副本的
 * 活跃 driver 就是它，与 task-driver-service 的 get() 同一口径）。
 */
function readActiveDriver(dataDir, instanceId = DEFAULT_SANDBOX_INSTANCE) {
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(dataDir, 'drivers.json'), 'utf8'));
    const hit = (Array.isArray(parsed?.drivers) ? parsed.drivers : [])
      .find((entry) => entry?.instanceId === instanceId && typeof entry.driver === 'string' && entry.driver.length > 0);
    return hit ? hit.driver : null;
  } catch {
    return null;
  }
}

/** MCP HTTP 一次调用（JSON-RPC 帧；返回 {result} 或 {protocolError}）。 */
async function mcpCall(url, method, params, timeoutMs = 20000) {
  let response;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    return { protocolError: `HTTP 请求失败：${error.message}` };
  }
  if (!response.ok) {
    return { protocolError: `HTTP ${response.status}` };
  }
  let frame;
  try {
    frame = await response.json();
  } catch (error) {
    return { protocolError: `响应不是 JSON：${error.message}` };
  }
  if (frame?.error) {
    return { protocolError: `JSON-RPC error ${frame.error.code}: ${frame.error.message ?? ''}` };
  }
  return { result: frame?.result ?? null };
}

/** tools/call 一步：回业务信封（{ok, data, error}）或 {stepError}。 */
async function mcpTool(url, name, args) {
  const { result, protocolError } = await mcpCall(url, 'tools/call', { name, arguments: args });
  if (protocolError !== undefined) return { stepError: `${name}：${protocolError}` };
  const envelope = result?.structuredContent;
  if (envelope === undefined || envelope === null || typeof envelope !== 'object') {
    return { stepError: `${name}：回执没有 structuredContent 信封` };
  }
  if (envelope.ok !== true) {
    const code = envelope.error?.code ?? '?';
    const message = envelope.error?.message ?? JSON.stringify(envelope.error ?? {});
    return { stepError: `${name}：${code} ${message}`, envelope };
  }
  return { envelope };
}

/** L1 verify 入口（子进程跑 scripts/stratix-ledger.mjs verify —— 复用，不抄第二份）。 */
function runLedgerVerify(repoRoot, dataDir) {
  const node = process.execPath;
  const script = path.join(repoRoot, 'scripts', 'stratix-ledger.mjs');
  const res = spawnSync(node, [script, 'verify', '--data-dir', dataDir], {
    encoding: 'utf8',
    timeout: 120000,
    maxBuffer: 16 * 1024 * 1024,
  });
  return { rc: res.status === null ? 1 : res.status, stdout: res.stdout ?? '', stderr: res.stderr ?? '' };
}

/** D10 smoke（子进程跑 scripts/sac-release.mjs smoke —— 复用，不抄第二份）。 */
function runReleaseSmoke(repoRoot) {
  const node = process.execPath;
  const script = path.join(repoRoot, 'scripts', 'sac-release.mjs');
  const res = spawnSync(node, [script, 'smoke'], {
    encoding: 'utf8',
    timeout: 180000,
    maxBuffer: 16 * 1024 * 1024,
    env: { ...process.env },
  });
  return { rc: res.status === null ? 1 : res.status, stdout: res.stdout ?? '', stderr: res.stderr ?? '' };
}

/** usage 账全量事件（复用 capability-report 的 tolerant 解析）。 */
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
      // 单天文件读不了跳过
    }
  }
  return events;
}

/** 回环的测试任务入参（A 交付拍 / B 取消拍共用一份正文，title 自报家门）。 */
function loopTaskArgs(flavor, driver) {
  return {
    title: `${TEST_TASK_TITLE_PREFIX} · ${flavor}`,
    prompt:
      'sac-doctor 的 worker 通道连通回环测试任务（D12 检查 4，自动化真机回环）。这不是真实工作：' +
      '本任务入队后数秒内会被 sac-doctor 自动取消（跑完即清）。万一你认领了它（取消前的竞态窗口），' +
      '请立即用 stratix_task_fail 报结局「sac-doctor 回环测试任务被误领，未做任何工作」——' +
      '不要读文件、不要跑命令、不要用 stratix_task_complete（交付会触发引擎生成真模型评审任务）。',
    kind: 'docs',
    family: 'docs',
    difficulty: 'simple',
    risk: 'low',
    priority: 'P0',
    timeout_ms: 120000,
    delivery: {
      allowedPaths: ['reports/sac'],
      verificationCommands: ['echo sac-doctor-channel-loop'],
    },
    driver,
  };
}

/** 真机回环（IO 层）：两条测试任务全通 ⇒ steps 全 ok + cleanup ok。任何异常尽力清场。 */
async function runWorkerLoop(url, driver) {
  const steps = [];
  /** 跑完即清的对账：taskId → 期望终态。 */
  const expectedTerminal = new Map();

  // ── 任务 A：入队 → 认领拍（claim:false 只看候选）→ 排队取消 ──
  let taskA = null;
  const enqA = await mcpTool(url, 'stratix_task_enqueue', loopTaskArgs('交付拍', driver));
  steps.push({ name: 'enqueue(交付拍)', ok: enqA.stepError === undefined, detail: enqA.stepError ?? `task_id=${enqA.envelope?.data?.task_id} status=${enqA.envelope?.data?.status}` });
  if (enqA.stepError === undefined) {
    taskA = enqA.envelope.data.task_id;
    expectedTerminal.set(taskA, 'cancelled');
    // 认领拍：claim:false 同一工具同一鉴权闸（resolveDriver 的 driver 缺省闸 + worker 自报），
    // 只读候选不取租约 —— 池首可能被更早排队的真实 P0 占着，只断言候选里看得见自己的 A。
    const look = await mcpTool(url, 'stratix_task_claim', {
      worker_id: TEST_WORKER_ID,
      driver,
      claim: false,
      limit: 3,
    });
    const candidates = Array.isArray(look.envelope?.data?.candidates) ? look.envelope.data.candidates : [];
    const candidateIds = candidates.map((candidate) => candidate?.task_id ?? candidate?.id).filter((id) => typeof id === 'string');
    const visible = candidateIds.includes(taskA);
    steps.push({
      name: 'claim(只看候选)',
      ok: look.stepError === undefined && visible,
      detail: look.stepError
        ?? (visible
          ? `候选 ${candidateIds.join('、')} 里看得见测试任务 ${taskA}（identity=${look.envelope?.data?.claim ?? 'look'}）—— 认领闸与候选管线通`
          : `候选 [${candidateIds.join('、')}] 里没有测试任务 ${taskA} —— 池候选对不上（identity=driver-fallback）`),
    });
    const cancelA = await mcpTool(url, 'stratix_task_cancel', {
      task_id: taskA, driver, reason: 'sac-doctor 回环清场：任务 A 看完候选即取消（跑完即清）',
    });
    steps.push({
      name: 'cancel(A)',
      ok: cancelA.stepError === undefined,
      detail: cancelA.stepError ?? `status=${cancelA.envelope?.data?.status} previous=${cancelA.envelope?.data?.previous_status}`,
    });
  }

  // ── 任务 B：入队 → 排队取消 ──
  let taskB = null;
  const enqB = await mcpTool(url, 'stratix_task_enqueue', loopTaskArgs('取消拍', driver));
  steps.push({ name: 'enqueue(取消拍)', ok: enqB.stepError === undefined, detail: enqB.stepError ?? `task_id=${enqB.envelope?.data?.task_id} status=${enqB.envelope?.data?.status}` });
  if (enqB.stepError === undefined) {
    taskB = enqB.envelope.data.task_id;
    const cancel = await mcpTool(url, 'stratix_task_cancel', {
      task_id: taskB, driver, reason: 'sac-doctor 通道连通回环 · 取消拍（跑完即清）',
    });
    steps.push({
      name: 'cancel(B)',
      ok: cancel.stepError === undefined,
      detail: cancel.stepError ?? `status=${cancel.envelope?.data?.status} previous=${cancel.envelope?.data?.previous_status}`,
    });
  }

  // ── 清理判定：读回两条测试任务的终态（回执说了不算，状态读口说了算）──
  const cleanup = { ok: true, detail: '', nonTerminal: [] };
  if (expectedTerminal.size === 0) {
    cleanup.ok = false;
    cleanup.detail = '一条测试任务都没建成（回环没有可对账的终态）';
  }
  for (const [taskId, expected] of expectedTerminal) {
    const status = await mcpTool(url, 'stratix_task_status', { task_id: taskId });
    const actual = status.envelope?.data?.status ?? null;
    if (status.stepError !== undefined) {
      cleanup.ok = false;
      cleanup.detail += `状态读回失败（${taskId}）：${status.stepError}；`;
    } else if (actual !== expected) {
      cleanup.ok = false;
      cleanup.nonTerminal.push(taskId);
      cleanup.detail += `${taskId} 期望 ${expected} 实际 ${actual ?? '（读不到）'}；`;
    }
  }
  if (cleanup.ok) cleanup.detail = `测试任务 ${[...expectedTerminal.keys()].join('、')} 全部收进终态（${[...expectedTerminal.values()].join('/')}），无未收尾测试任务`;
  return { steps, cleanup };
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
    else if (arg === '--mcp-url') args.mcpUrl = argv[++i];
    else if (arg === '--skip-loop') args.skipLoop = true;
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
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

  let dataDir = args.dataDir;
  if (!dataDir) {
    const { resolveRuntimePaths } = await import('../src/app/services/runtime-paths.ts');
    dataDir = resolveRuntimePaths().dataDir;
  }
  const mcpUrl = args.mcpUrl ?? 'http://127.0.0.1:7724/mcp';
  const deployPath = process.env.SAC_RELEASE_DEPLOY ?? '/home/hotjp/Work/stratix-autopilot';

  const checks = [];

  // ── ① schema 版本（只读库快照）──
  const db = await openReadonlyDb(dataDir);
  try {
    const dbVersionRaw = db.scalar('SELECT MAX(version) as version FROM schema_version');
    const dbVersion = Number.isFinite(Number(dbVersionRaw)) && dbVersionRaw !== null ? Number(dbVersionRaw) : null;
    checks.push(judgeSchemaVersion({ dbVersion, expectedVersion: TARGET_SCHEMA_VERSION }));
  } finally {
    db.close();
  }

  // ── ② 池配置完整性 ──
  const { snapshot: policySnapshot, policyPath } = readPolicySnapshot(dataDir);
  const { records: registryRecords, registryPath } = readCapabilityRecords(dataDir);
  checks.push(...judgePoolConfig({
    policy: policySnapshot,
    records: registryRecords,
    policyPath,
    registryPath,
  }));

  // ── ③ 账本投影一致性（复用 L1 verify 入口）──
  const ledger = runLedgerVerify(repoRoot, dataDir);
  checks.push(judgeLedgerVerify({ rc: ledger.rc, stdout: ledger.stdout }));

  // ── ④⑤ worker 通道 + 工具面（同一份 tools/list；回环只在端点活着时跑）──
  const tools = await mcpCall(mcpUrl, 'tools/list', {});
  const toolNames = (tools.result?.tools ?? []).map((tool) => tool?.name).filter((name) => typeof name === 'string');
  checks.push(judgeToolSurface({ names: toolNames }));

  if (args.skipLoop) {
    checks.push(judgeWorkerChannel({ toolCount: toolNames.length, steps: [], cleanup: null, skipped: true, skipReason: '--skip-loop' }));
  } else if (tools.protocolError !== undefined) {
    checks.push(judgeWorkerChannel({
      toolCount: toolNames.length, steps: [{ name: 'tools/list', ok: false, detail: tools.protocolError }], cleanup: { ok: true, detail: '', nonTerminal: [] },
    }));
  } else {
    const activeDriver = readActiveDriver(dataDir) ?? DEFAULT_TASK_DRIVER;
    const loop = await runWorkerLoop(mcpUrl, activeDriver);
    checks.push(judgeWorkerChannel({ toolCount: toolNames.length, steps: loop.steps, cleanup: loop.cleanup }));
  }

  // ── ⑥ 发版一致性（部署 HEAD == origin/master + D10 smoke）──
  const deployHead = gitRevParse(deployPath, 'HEAD');
  const originMasterHead = gitRevParse(repoRoot, 'origin/master');
  const smoke = runReleaseSmoke(repoRoot);
  checks.push(judgeRelease({ deployHead, originMasterHead, smokeRc: smoke.rc, deployPath }));

  // ── ⑦ usage 近 24h ──
  const usageEvents = readUsageEvents(dataDir);
  const latestAt = usageEvents.reduce((latest, event) => (event.at > latest ? event.at : latest), 0);
  const nowMs = Date.now();
  const inWindowCount = usageEvents.filter((event) => nowMs - event.at <= USAGE_FRESH_WINDOW_MS).length;
  checks.push(judgeUsageFresh({
    latestAt: usageEvents.length > 0 ? latestAt : null,
    eventCount: usageEvents.length > 0 ? inWindowCount : 0,
    now: nowMs,
  }));

  const overall = judgeOverall(checks);
  process.stdout.write(renderDoctorOutput(checks, overall) + '\n');
  return overall.exitCode;
}

const invokedDirectly = process.argv[1] !== undefined
  && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (invokedDirectly) {
  // 退出码要真传播：main() 的返回值不接住就被 node 当 0 收掉（真机首跑踩过：
  // 汇总行明明报「退出码 1」，进程却 0 退出 —— CI/发版冒烟拿不到真实判定的信号）。
  main()
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error) => fail(error instanceof Error ? error.message : String(error)));
}

#!/usr/bin/env node
/**
 * SAC 真机四项冒烟（W8 · --full 档）
 * ---------------------------------------------------------------------------
 * 把 R3-09 的真机四项实测（reports/sac/R3-09-real-machine.md）做成可重复脚本：
 * 对真实 MCP 端点依次跑
 *   a. tools/list 计数 ≥ 40 且含 worker 四拍 + goal 三工具
 *   b. 入队测试任务（轻量 docs，验收命令 echo）
 *   c. claim（driver-fallback 自报 worker_id）→ 断言 scope_token / claim_epoch / worktree 签发
 *   d. complete 带令牌 → 断言 completed/delivered，随后取消冒烟派生的评审任务、回读终态清场
 * 由 scripts/sac-release.mjs 的 `--full` 档接线调用（任一项红 ⇒ 发版失败）。
 *
 * 用法：
 *   node scripts/sac-smoke-full.mjs [--mcp-url <URL>] [--driver <ID>] [--worker-id <ID>]
 *                                   [--out <报告路径>] [--timeout-ms <N>] [--review-wait-ms <N>]
 *   node scripts/sac-smoke-full.mjs -h
 *
 * 安全设计（与 scripts/sac-doctor.mjs 回环同一纪律）：
 *   · 认领前先 claim:false 看池首 —— 池首不是本冒烟任务就**拒绝认领**（绝不消费真实任务），
 *     取消自己的测试任务并报红；
 *   · 认领回执 task_id 与测试任务对不上（竞态误领）⇒ 立即 stratix_task_fail 归还并报红；
 *   · complete 会触发引擎给交付派生一条 kind=review 的跨模型评审任务（fire-and-forget），
 *     脚本负责轮询到它并取消（跑完即清）；窗口内没出现则如实注明（不算红，没有可清的遗留）。
 *
 * 设计约束（承 scripts/sac-release.mjs 同款纪律）：
 *   · 只用 node 内置模块，无第三方依赖；纯函数从本文件 export 供用例直测；
 *   · 门禁真实可失败：四项任一红或清理红 ⇒ 报告 failure 并 exit 非 0；
 *   · MCP 调用不握手直接 tools/call（与 sac-doctor 同款，真机端点实证可用）。
 *
 * 环境变量：
 *   STRATIX_MCP_URL             MCP HTTP 端点（--mcp-url 优先），缺省 http://127.0.0.1:7724/mcp
 *   SAC_SMOKE_FULL_TIMEOUT      单次 MCP 调用超时毫秒（--timeout-ms 优先），缺省 60000
 */

import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const USAGE = `用法：
  node scripts/sac-smoke-full.mjs [参数]

参数：
  --mcp-url <URL>       MCP HTTP 端点；缺省 STRATIX_MCP_URL，再缺省 http://127.0.0.1:7724/mcp
  --driver <ID>         项目活跃驱动者标识；缺省用 stratix_driver_status 检测（检测不到回落 external:mcp）
  --worker-id <ID>      冒烟 worker 的自报身份；缺省 sac-smoke-full
  --out <路径>          markdown 报告输出路径；缺省 reports/sac/runs/smoke-full-<时间戳>.md
  --timeout-ms <N>      单次 MCP 调用超时毫秒；缺省 60000（认领建 worktree / 交付过门禁要数十秒）
  --review-wait-ms <N>  交付后等评审任务出现的总窗口毫秒；缺省 30000
  -h/--help             打印本用法

退出码：
  0  四项全绿且清理干净
  1  有项目红 / 清理不干净 / 连不上端点（报告里有明细）
  2  用法错误
`

// ---------------------------------------------------------------------------
// 合同常量（与 scripts/sac-doctor.mjs 第 5 项同一份合同值；那边不能被 import
// —— 它顶层 import 了 src 的 .ts 模块。两处都注释指向对方，改一处必改另一处。）
// ---------------------------------------------------------------------------

/** 第 a 项：工具面件数下限（合同「≥ 40」）。 */
export const MIN_TOOL_COUNT = 40
/** 第 a 项：worker 四拍。 */
export const WORKER_FOUR_BEAT = [
  'stratix_task_enqueue',
  'stratix_task_claim',
  'stratix_task_heartbeat',
  'stratix_task_complete',
]
/** 第 a 项：goal 三工具（E15）。 */
export const GOAL_THREE_TOOLS = ['stratix_goal_get', 'stratix_goal_propose', 'stratix_goal_advance']

/** 冒烟 worker 的自报身份（driver-fallback 鉴权路径，R3-09 实测可行）。 */
export const TEST_WORKER_ID = 'sac-smoke-full'
/** 测试任务的写范围：独占 scratch 前缀，不与任何真实写面重叠（合同「allowedPaths 空」的落地，
 * 见偏差说明：入队校验拒绝空数组，取唯一 scratch 前缀等价实现「不占真实写面、零真实文件」）。 */
export const TEST_ALLOWED_PATHS = ['docs/sac-smoke-full-scratch']
/** 测试任务的验收命令（echo：非实质验证，docs 族交付时按既有语义跳过真实执行）。 */
export const TEST_VERIFICATION = ['echo sac-smoke-full-delivery-check']
/** driver 检测不到时的回落值（公共端点的缺省身份，core DEFAULT_TASK_DRIVER 同值）。 */
export const FALLBACK_DRIVER = 'external:mcp'
/** 评审任务轮询的缺省窗口与步长（R3-09 实测评审任务在交付后 ~18s 入池）。 */
export const REVIEW_WAIT_MS = 30000
export const REVIEW_POLL_INTERVAL_MS = 2500
/** 评审任务的标题指纹（buildReviewTaskPrompt 的首行标题，deriveGoalTitle 剥掉一级井号）。 */
export function reviewTitleFingerprint(testTaskId) {
  return `评审：对任务 ${testTaskId}`
}

// ---------------------------------------------------------------------------
// 基础工具
// ---------------------------------------------------------------------------

function fail(message, code = 2) {
  process.stderr.write(`${message}\n\n${USAGE}`)
  process.exit(code)
}

function sleepSync(ms) {
  const shared = new Int32Array(new SharedArrayBuffer(4))
  Atomics.wait(shared, 0, 0, ms)
}

function tail(text, lines) {
  const all = String(text ?? '').replace(/\s+$/, '').split('\n')
  return all.slice(Math.max(0, all.length - lines)).join('\n')
}

function nowStr() {
  return new Date().toISOString().replace('T', ' ').slice(0, 19)
}

/** 作用域令牌脱敏：头 6 尾 4（同 stratix-cli 的 maskToken，本地一份免 import）。 */
export function maskToken(token) {
  if (typeof token !== 'string' || token.length === 0) return String(token)
  if (token.length <= 12) return `${token.slice(0, 4)}…`
  return `${token.slice(0, 6)}…${token.slice(-4)}`
}

// ---------------------------------------------------------------------------
// 纯函数（用例直测的部分）
// ---------------------------------------------------------------------------

/**
 * 第 a 项判定：tools/list 计数 ≥ MIN_TOOL_COUNT 且 worker 四拍 + goal 三工具全部在线。
 */
export function judgeToolSurface({ names }) {
  const list = Array.isArray(names) ? names : []
  const missing = [...WORKER_FOUR_BEAT, ...GOAL_THREE_TOOLS].filter((name) => !list.includes(name))
  const countOk = list.length >= MIN_TOOL_COUNT
  const ok = countOk && missing.length === 0
  const detail = !countOk
    ? `tools/list 只有 ${list.length} 件（< ${MIN_TOOL_COUNT}）${missing.length > 0 ? `；缺：${missing.join('、')}` : ''}`
    : missing.length === 0
      ? `tools/list ${list.length} 件 ≥ ${MIN_TOOL_COUNT}；worker 四拍与 goal 三工具全部在线`
      : `tools/list ${list.length} 件，但缺：${missing.join('、')}`
  return { ok, detail, count: list.length, missing }
}

/** 测试任务的入队入参（b 项请求形状的唯一事实源，用例逐字段核对）。 */
export function buildEnqueueArgs({ driver, stamp }) {
  return {
    title: `[sac-smoke-full] 真机四项冒烟 ${stamp}`,
    prompt:
      'sac-smoke-full 的真机四项冒烟任务（R3-09 四项实测的例行化）。这不是真实工作：' +
      '入队后数秒内冒烟脚本会自己把它认领并立即交付（changes 恒空，评审任务会被冒烟脚本随即取消）。' +
      '万一你在冒烟脚本之前认领了它：请立即用 stratix_task_fail（reason=other）报结局' +
      '「sac-smoke-full 测试任务被误领，未做任何工作」——不要读文件、不要跑命令、不要 stratix_task_complete。',
    kind: 'docs',
    family: 'docs',
    difficulty: 'simple',
    risk: 'low',
    priority: 'P0',
    timeout_ms: 120000,
    delivery: {
      allowedPaths: [...TEST_ALLOWED_PATHS],
      verificationCommands: [...TEST_VERIFICATION],
    },
    driver,
  }
}

/** claim 的入参：peek（claim:false 看池首）与真认领（claim:true）共用一份身份。 */
export function buildClaimArgs({ driver, workerId = TEST_WORKER_ID, claim = false, limit = 3 }) {
  const args = { worker_id: workerId, driver, claim }
  if (!claim) args.limit = limit
  return args
}

/** complete 的入参（d 项）：身份四件 —— driver + worker_id + claim_epoch + scope_token 第二载体（R3-09 同款）。
 * driver 必须显式带：缺省用端点身份，活机由别的 driver（如巡检）编排时 ⇒ driver_not_active（W8 真机实测踩过）。 */
export function buildCompleteArgs({ taskId, driver, workerId = TEST_WORKER_ID, claimEpoch, scopeToken }) {
  return {
    task_id: taskId,
    driver,
    summary:
      'sac-smoke-full 真机四项冒烟的交付回执：本任务是冒烟工件（docs scratch 写面，changes 恒空），' +
      '评审任务由冒烟脚本负责取消，无需人工跟进。',
    worker_id: workerId,
    claim_epoch: claimEpoch,
    scope_token: scopeToken,
  }
}

/** cancel 的入参（清场：排队取消 / 在办受控停止）。 */
export function buildCancelArgs({ taskId, driver, reason }) {
  return { task_id: taskId, driver, reason }
}

/**
 * 第 c 项判定：认领回执必须 ——
 *   identity=driver-fallback（自报路径）、task_id 对上、scope_token 是 st_ 前缀凭据、
 *   claim_epoch ≥ 1、隔离 worktree 三件（path/branch/baseCommit）齐且分支带任务 id、租约在未来。
 */
export function judgeClaimReceipt({ receipt, expectedTaskId, nowMs = Date.now() }) {
  const checks = []
  const push = (key, ok, detail) => checks.push({ key, ok, detail })

  push('identity', receipt?.identity === 'driver-fallback', `identity=${receipt?.identity ?? '（缺）'}（期望 driver-fallback：自报 worker_id 路径）`)
  push('task_id', receipt?.task_id === expectedTaskId, `task_id=${receipt?.task_id ?? '（缺）'}（期望 ${expectedTaskId}）`)
  const token = receipt?.scope_token
  push(
    'scope_token',
    typeof token === 'string' && token.startsWith('st_') && token.length > 6,
    token ? `scope_token=${maskToken(token)}${typeof token === 'string' && token.startsWith('st_') ? '' : '（不是 st_ 前缀凭据）'}` : 'scope_token 缺失（本进程没接凭据口？）',
  )
  const epoch = receipt?.claim_epoch
  push('claim_epoch', Number.isInteger(epoch) && epoch >= 1, `claim_epoch=${epoch ?? '（缺）'}`)
  const ws = receipt?.workspace
  const wsOk =
    ws !== null && typeof ws === 'object'
    && typeof ws.path === 'string' && ws.path.length > 0
    && typeof ws.branch === 'string' && ws.branch.length > 0
    && typeof ws.baseCommit === 'string' && ws.baseCommit.length > 0
  push(
    'worktree',
    wsOk,
    wsOk
      ? `worktree ${ws.branch}（基点 ${String(ws.baseCommit).slice(0, 12)}）${ws.branch.includes(expectedTaskId) ? '' : `（分支名不带任务 id：${expectedTaskId}）`}`
      : `workspace=${JSON.stringify(ws ?? null)}（隔离 worktree 三件 path/branch/baseCommit 没签齐）`,
  )
  const lease = receipt?.lease_until
  push('lease', Number.isFinite(lease) && lease > nowMs, `lease_until=${lease ?? '（缺）'}`)
  if (wsOk && !ws.branch.includes(expectedTaskId)) {
    push('branch-name', false, `分支 ${ws.branch} 不含任务 id（隔离分支按 stratix/<task_id> 命名）`)
  }
  return { ok: checks.every((check) => check.ok), checks }
}

/** 第 d 项判定：交付回执必须 completed + delivered（R3-09 同款终态）。 */
export function judgeCompleteReceipt({ data }) {
  const status = data?.status
  const stage = data?.stage
  const ok = status === 'completed' && stage === 'delivered'
  return {
    ok,
    detail: ok
      ? `status=completed，stage=delivered${data?.claim_epoch !== undefined ? `，epoch=${data.claim_epoch}` : ''}`
      : `status=${status ?? '（缺）'}，stage=${stage ?? '（缺）'}（期望 completed/delivered）`,
  }
}

/** 从 task_list 页里找本冒烟派生的评审任务（标题指纹 + id 不等于测试任务本身）。 */
export function findReviewTask(tasks, testTaskId) {
  const fingerprint = reviewTitleFingerprint(testTaskId)
  const hit = (Array.isArray(tasks) ? tasks : []).find(
    (task) =>
      task?.taskId !== testTaskId
      && typeof task?.goalTitle === 'string'
      && task.goalTitle.includes(fingerprint),
  )
  return hit ? { taskId: hit.taskId, goalTitle: hit.goalTitle } : null
}

/** 任务列表页扫描：跟着 next_cursor 翻页（最多 maxPages 页）找评审任务。 */
export function scanPagesForReview(pages, testTaskId) {
  for (const page of pages) {
    const hit = findReviewTask(page?.tasks, testTaskId)
    if (hit) return hit
  }
  return null
}

/**
 * 清理判定：测试任务收进终态（回执说了不算，状态读口说了算）+ 评审任务取消到位。
 *   testTaskStatus: 终态（completed/failed/cancelled）才算清干净；
 *   review: { found, taskId, cancelOk, statusAfter } —— found 且取消/回读任一不到位 ⇒ 红；
 *     窗口内没出现（found=false）⇒ 不红（没有可清的遗留），如实注明。
 */
export function judgeCleanup({ testTaskId, testTaskStatus, review, reviewWaitMs = REVIEW_WAIT_MS }) {
  const lines = []
  const problems = []
  const terminal = ['completed', 'failed', 'cancelled']
  if (terminal.includes(testTaskStatus)) {
    lines.push(`测试任务 ${testTaskId} 终态回读：${testTaskStatus} ✅`)
  } else {
    const why = `不是终态（status=${testTaskStatus ?? '（读不到）'}）—— 有未收尾的冒烟工件`
    problems.push(`测试任务 ${testTaskId} ${why}`)
    lines.push(`测试任务 ${testTaskId} 终态回读：${testTaskStatus ?? '（读不到）'} ❌（${why}）`)
  }
  if (review?.found) {
    if (review.cancelOk && review.statusAfter === 'cancelled') {
      lines.push(`评审任务 ${review.taskId} 已取消（交付派生的工件跑完即清）✅`)
    } else {
      const why =
        `没取消到位（cancelOk=${review.cancelOk}，回读 status=${review.statusAfter ?? '（读不到）'}）` +
        ' —— 会滞留待领池消费真模型评审，需要人工 stratix_task_cancel'
      problems.push(`评审任务 ${review.taskId} ${why}`)
      lines.push(`评审任务 ${review.taskId} 取消回读：${review.statusAfter ?? '（读不到）'} ❌（${why}）`)
    }
  } else {
    lines.push(`评审任务：${Math.round(reviewWaitMs / 1000)}s 窗口内未出现（交付派生的入队是 fire-and-forget，可能被容量/幂等扫描拒了）—— 没有可清的遗留，不算红；不放心可查服务日志 [review] 行`)
  }
  return { ok: problems.length === 0, lines, problems }
}

/** 汇总判定：四项任一红或清理红 ⇒ exit 1。 */
export function judgeOverall({ items, cleanup }) {
  const failed = items.filter((item) => !item.ok)
  const cleanupOk = cleanup?.ok === true
  const ok = failed.length === 0 && cleanupOk
  return {
    ok,
    exitCode: ok ? 0 : 1,
    summary:
      `真机四项：${items.length - failed.length}/${items.length} 绿` +
      `｜清理：${cleanupOk ? '干净' : '不干净'}｜判定：${ok ? 'PASS' : 'FAIL'}`,
  }
}

// ---------------------------------------------------------------------------
// 报告渲染（纯字符串拼接，用例可断言内容）
// ---------------------------------------------------------------------------

const ITEM_LABEL = {
  a: 'tools/list 计数 ≥ 40 且含四拍 + goal 三工具',
  b: '入队测试任务（轻量 docs + echo 验收）',
  c: 'claim（driver-fallback）签发断言',
  d: 'complete 带令牌 → completed/delivered',
}

export function renderReport(run) {
  const lines = []
  const push = (...ls) => lines.push(...ls)

  push(`# SAC 真机四项冒烟报告（smoke-full）`)
  push()
  push(`> 端点：\`${run.mcpUrl}\`｜driver：\`${run.driver}\`（${run.driverSource}）｜worker：\`${run.workerId}\``)
  push(`> 开始：${run.startedAt}｜结束：${run.finishedAt}｜退出码：${run.exitCode}`)
  push()

  push('## 0. 结论')
  push()
  push(`- ${run.verdict}`)
  push()

  push('## 1. 四项明细')
  push()
  push('| # | 项目 | 结果 | 明细 |')
  push('|---|---|---|---|')
  for (const item of run.items) {
    const detail = String(item.detail ?? '').replace(/\|/g, '\\|').replace(/\n/g, '<br>')
    push(`| ${item.key} | ${ITEM_LABEL[item.key] ?? item.key} | ${item.ok ? '✅' : '❌'} | ${detail} |`)
  }
  push()

  push('## 2. 清理')
  push()
  for (const line of run.cleanupLines) push(`- ${line}`)
  push()

  push('## 3. 步骤时间线')
  push()
  push('| 步骤 | 工具 | 耗时 | 结果 |')
  push('|---|---|---|---|')
  for (const step of run.steps) {
    const detail = String(step.detail ?? '').replace(/\|/g, '\\|').replace(/\n/g, '<br>')
    push(`| ${step.label} | \`${step.tool}\` | ${step.durationMs ?? '—'} ms | ${step.ok ? '✅' : '❌'} ${detail} |`)
  }
  push()

  push('## 4. 口径与说明')
  push()
  push(...FOOTNOTES)
  push()
  return lines.join('\n')
}

export const FOOTNOTES = [
  '- 四项合同来自 reports/sac/R3-09-real-machine.md（真机四项实测）与 W8 切片 SPEC；门槛值（≥40 / 四拍 / goal 三工具）与 scripts/sac-doctor.mjs 第 5 项同源。',
  '- 认领安全阀：认领前 claim:false 看池首，池首不是冒烟任务就拒绝认领（绝不消费真实任务），取消自己的测试任务并报红。',
  '- complete 会触发引擎给交付派生一条 kind=review 的跨模型评审任务（fire-and-forget）；本脚本轮询到它即取消（跑完即清），窗口内没出现不算红、如实注明。',
  '- 测试任务的写范围是独占 scratch 前缀（docs/sac-smoke-full-scratch）：入队校验拒绝空 allowedPaths，用唯一 scratch 前缀等价实现合同「allowedPaths 空、不占真实写面」的意图。',
  '- 认领建出的隔离 worktree 归引擎的交付门禁管（交付后按既有 retain/归档语义收尾），本脚本不删引擎托管的工作区。',
  '- 本脚本不握手直接 tools/call（与 sac-doctor 同款）；不 push、不动部署检出、不碰任何真实任务。',
]

// ---------------------------------------------------------------------------
// IO 层（main 专用：HTTP）
// ---------------------------------------------------------------------------

/** MCP HTTP 一次调用（JSON-RPC 帧；返回 {result} 或 {protocolError}）。 */
async function mcpCall(url, method, params, timeoutMs) {
  let response
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      signal: AbortSignal.timeout(timeoutMs),
    })
  } catch (error) {
    const cause = error?.cause?.code ?? error?.cause?.errors?.find((e) => e?.code)?.code ?? error?.code ?? ''
    return { protocolError: `${error?.name === 'TimeoutError' || error?.name === 'AbortError' ? `请求超时（${timeoutMs}ms）` : `HTTP 请求失败${cause ? `（${cause}）` : ''}：${error.message ?? error}`}` }
  }
  if (!response.ok) {
    return { protocolError: `HTTP ${response.status}` }
  }
  let frame
  try {
    frame = await response.json()
  } catch (error) {
    return { protocolError: `响应不是 JSON：${error.message}` }
  }
  if (frame?.error) {
    return { protocolError: `JSON-RPC error ${frame.error.code}: ${frame.error.message ?? ''}` }
  }
  return { result: frame?.result ?? null }
}

/** tools/call 一步：回业务信封（{ok,data}）或 {stepError}（失败信封原文留在 envelope）。 */
async function mcpTool(url, name, args, timeoutMs) {
  const started = Date.now()
  const { result, protocolError } = await mcpCall(url, 'tools/call', { name, arguments: args }, timeoutMs)
  const durationMs = Date.now() - started
  if (protocolError !== undefined) return { stepError: `${name}：${protocolError}`, durationMs }
  const envelope = result?.structuredContent
  if (envelope === undefined || envelope === null || typeof envelope !== 'object' || !('ok' in envelope)) {
    return { stepError: `${name}：回执没有 structuredContent 统一信封`, durationMs }
  }
  if (envelope.ok !== true) {
    const code = envelope.error?.code ?? '?'
    const message = envelope.error?.message ?? JSON.stringify(envelope.error ?? {})
    return { stepError: `${name}：${code} ${message}`, envelope, durationMs }
  }
  return { envelope, durationMs }
}

/** 活跃 driver 检测：stratix_driver_status 第一行非空 driver；失败回落 FALLBACK_DRIVER。 */
async function detectDriver(url, timeoutMs) {
  const res = await mcpTool(url, 'stratix_driver_status', {}, timeoutMs)
  const row = (Array.isArray(res.envelope?.data) ? res.envelope.data : []).find(
    (entry) => typeof entry?.driver === 'string' && entry.driver.length > 0,
  )
  if (!row) return { driver: FALLBACK_DRIVER, source: `回落缺省（${res.stepError ?? 'driver_status 没有可用的行'}）` }
  return { driver: row.driver, source: `stratix_driver_status 检测（实例 ${row.instance_id ?? '?'})` }
}

// ---------------------------------------------------------------------------
// 编排
// ---------------------------------------------------------------------------

function parseArgs(argv) {
  const args = { mcpUrl: '', driver: '', workerId: '', out: '', timeoutMs: NaN, reviewWaitMs: NaN, help: false }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    const value = (name) => {
      const next = argv[i + 1]
      if (next === undefined) fail(`参数 ${arg} 缺少取值`)
      i += 1
      return next
    }
    const int = (name, fallback) => {
      const n = Number.parseInt(value(name), 10)
      if (!Number.isFinite(n) || n <= 0) fail(`参数 ${arg} 要正整数`)
      return n
    }
    switch (arg) {
      case '--mcp-url': args.mcpUrl = value(arg); break
      case '--driver': args.driver = value(arg); break
      case '--worker-id': args.workerId = value(arg); break
      case '--out': args.out = value(arg); break
      case '--timeout-ms': args.timeoutMs = int(arg); break
      case '--review-wait-ms': args.reviewWaitMs = int(arg); break
      case '-h': case '--help': args.help = true; break
      default: fail(`未知参数：${arg}`)
    }
  }
  return args
}

/** 一次 task_list 读取（带翻页，最多 maxPages 页）。 */
async function listActiveTasks(url, timeoutMs, maxPages = 5) {
  const pages = []
  let cursor = ''
  for (let page = 0; page < maxPages; page += 1) {
    const args = { view: 'active', limit: 100 }
    if (cursor) args.cursor = cursor
    const res = await mcpTool(url, 'stratix_task_list', args, timeoutMs)
    if (res.stepError !== undefined) return { stepError: res.stepError, pages }
    pages.push(res.envelope.data)
    cursor = res.envelope.data?.next_cursor ?? ''
    if (!cursor) break
  }
  return { pages }
}

async function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv)
  if (args.help) {
    process.stdout.write(USAGE)
    return 0
  }
  const mcpUrl = args.mcpUrl || process.env.STRATIX_MCP_URL || 'http://127.0.0.1:7724/mcp'
  const timeoutMs = Number.isFinite(args.timeoutMs)
    ? args.timeoutMs
    : Number.parseInt(process.env.SAC_SMOKE_FULL_TIMEOUT ?? '60000', 10) || 60000
  const reviewWaitMs = Number.isFinite(args.reviewWaitMs) ? args.reviewWaitMs : REVIEW_WAIT_MS
  const workerId = args.workerId || TEST_WORKER_ID

  const run = {
    mcpUrl,
    driver: '',
    driverSource: '',
    workerId,
    startedAt: nowStr(),
    items: [],
    steps: [],
    cleanupLines: [],
    verdict: '',
    exitCode: 1,
  }
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..*/, '').replace('T', '-')
  let testTaskId = null
  let claimEpoch = null
  let scopeToken = null

  /** 记一步时间线。 */
  const step = (label, tool, ok, detail, durationMs) => {
    run.steps.push({ label, tool, ok, detail: String(detail ?? ''), durationMs })
  }

  // ── 第 a 项：tools/list 工具面 ──
  const listStarted = Date.now()
  const tools = await mcpCall(mcpUrl, 'tools/list', {}, timeoutMs)
  const listMs = Date.now() - listStarted
  if (tools.protocolError !== undefined) {
    const detail = `连不上端点或协议错：${tools.protocolError}`
    run.items.push({ key: 'a', ok: false, detail })
    step('tools/list', 'tools/list', false, tools.protocolError, listMs)
    return finish(run, { cleanup: null }, args, mcpUrl)
  }
  const toolNames = (tools.result?.tools ?? []).map((tool) => tool?.name).filter((name) => typeof name === 'string')
  const surface = judgeToolSurface({ names: toolNames })
  run.items.push({ key: 'a', ok: surface.ok, detail: surface.detail })
  step('a 工具面', 'tools/list', surface.ok, surface.detail, listMs)
  if (!surface.ok) {
    return finish(run, { cleanup: null }, args, mcpUrl)
  }

  // ── driver 检测（不是合同项；检测不到回落缺省并注明）──
  if (args.driver) {
    run.driver = args.driver
    run.driverSource = '--driver 显式指定'
  } else {
    const detected = await detectDriver(mcpUrl, timeoutMs)
    run.driver = detected.driver
    run.driverSource = detected.source
  }

  /** 尽力取消一条任务（清场路径不许因取消失败而中断后续清场步骤）。 */
  const tryCancel = async (taskId, reason) => {
    const res = await mcpTool(mcpUrl, 'stratix_task_cancel', buildCancelArgs({ taskId, driver: run.driver, reason }), timeoutMs)
    return { ok: res.stepError === undefined, detail: res.stepError ?? `status=${res.envelope?.data?.status}`, durationMs: res.durationMs }
  }
  /** 状态回读。 */
  const readStatus = async (taskId) => {
    const res = await mcpTool(mcpUrl, 'stratix_task_status', { task_id: taskId }, timeoutMs)
    return { status: res.envelope?.data?.status ?? null, error: res.stepError }
  }
  /** 取消 + 状态回读（清场口径：回执说了不算，状态读口说了算 —— 同 sac-doctor 回环）。 */
  const cancelAndConfirm = async (taskId, reason) => {
    const cancelled = await tryCancel(taskId, reason)
    const after = await readStatus(taskId)
    return { ...cancelled, status: after.status ?? (cancelled.ok ? 'cancelled' : null) }
  }
  /**
   * 在办任务清场：stratix_task_cancel 只认 queued（在办任务没有执行现场 ⇒ task_not_cancellable，
   * W8 真机实测踩过），认领后的受控停止必须走 stratix_task_fail 原路报败。身份与 complete 同四件。
   */
  const failAbandon = async (taskId, why) => {
    const res = await mcpTool(mcpUrl, 'stratix_task_fail', {
      task_id: taskId,
      reason_code: 'other',
      detail: why,
      driver: run.driver,
      worker_id: workerId,
      ...(claimEpoch !== null ? { claim_epoch: claimEpoch } : {}),
      ...(scopeToken ? { scope_token: scopeToken } : {}),
    }, timeoutMs)
    const after = await readStatus(taskId)
    return {
      ok: res.stepError === undefined,
      detail: res.stepError ?? `已报失败，回读 status=${after.status ?? '（读不到）'}`,
      status: after.status,
      durationMs: res.durationMs,
    }
  }

  // ── 第 b 项：入队测试任务 ──
  const enq = await mcpTool(mcpUrl, 'stratix_task_enqueue', buildEnqueueArgs({ driver: run.driver, stamp }), timeoutMs)
  if (enq.stepError !== undefined) {
    const detail = `入队被拒：${enq.stepError}`
    run.items.push({ key: 'b', ok: false, detail })
    step('b 入队', 'stratix_task_enqueue', false, enq.stepError, enq.durationMs)
    return finish(run, { cleanup: null }, args, mcpUrl)
  }
  testTaskId = enq.envelope.data?.task_id ?? null
  const enqDetail = `task_id=${testTaskId ?? '（回执缺 task_id）'} status=${enq.envelope.data?.status ?? '?'}`
  const bOk = typeof testTaskId === 'string' && testTaskId.length > 0
  run.items.push({ key: 'b', ok: bOk, detail: bOk ? enqDetail : `入队回执缺 task_id：${enqDetail}` })
  step('b 入队', 'stratix_task_enqueue', bOk, enqDetail, enq.durationMs)
  if (!bOk) {
    return finish(run, { cleanup: null }, args, mcpUrl)
  }

  // ── 第 c 项前置安全阀：池首必须是冒烟任务（绝不消费真实任务）──
  const peek = await mcpTool(mcpUrl, 'stratix_task_claim', buildClaimArgs({ driver: run.driver, workerId, claim: false }), timeoutMs)
  if (peek.stepError !== undefined) {
    await tryCancel(testTaskId, 'sac-smoke-full 清场：认领前看池失败，测试任务原路取消（跑完即清）')
    const detail = `认领前看池失败：${peek.stepError}`
    run.items.push({ key: 'c', ok: false, detail })
    step('c 看池', 'stratix_task_claim(claim:false)', false, peek.stepError, peek.durationMs)
    return finish(run, { cleanup: null }, args, mcpUrl)
  }
  const candidates = Array.isArray(peek.envelope.data?.candidates) ? peek.envelope.data.candidates : []
  const headId = candidates[0]?.task_id ?? candidates[0]?.id ?? null
  step('c 看池', 'stratix_task_claim(claim:false)', headId === testTaskId, `池首=${headId ?? '（空）'}，候选 ${candidates.length} 条`, peek.durationMs)
  if (headId !== testTaskId) {
    const cancelled = await cancelAndConfirm(testTaskId, 'sac-smoke-full 清场：池首是别的任务，冒烟拒绝认领真实任务（测试任务原路取消）')
    step('清场 取消测试任务', 'stratix_task_cancel', cancelled.ok, cancelled.detail, cancelled.durationMs)
    const detail = `池首是 ${headId ?? '（空池）'}，不是冒烟任务 ${testTaskId} —— 认领会消费真实任务，冒烟拒绝；测试任务已取消。请在池子空闲时再跑 --full`
    run.items.push({ key: 'c', ok: false, detail })
    return finish(run, {
      cleanup: judgeCleanup({
        testTaskId,
        testTaskStatus: cancelled.status,
        review: { found: false },
      }),
    }, args, mcpUrl)
  }

  // ── 第 c 项：真认领 + 签发断言 ──
  const claim = await mcpTool(mcpUrl, 'stratix_task_claim', buildClaimArgs({ driver: run.driver, workerId, claim: true }), timeoutMs)
  if (claim.stepError !== undefined) {
    step('c 认领', 'stratix_task_claim', false, claim.stepError, claim.durationMs)
    const cancelled = await cancelAndConfirm(testTaskId, 'sac-smoke-full 清场：认领失败，测试任务原路取消（跑完即清）')
    step('清场 取消测试任务', 'stratix_task_cancel', cancelled.ok, cancelled.detail, cancelled.durationMs)
    run.items.push({ key: 'c', ok: false, detail: `认领被拒：${claim.stepError}` })
    return finish(run, {
      cleanup: judgeCleanup({
        testTaskId,
        testTaskStatus: cancelled.status,
        review: { found: false },
      }),
    }, args, mcpUrl)
  }
  const receipt = claim.envelope.data ?? {}
  if (receipt.task_id !== testTaskId) {
    // 竞态误领：冒烟任务在 peek 与 claim 之间被别人抢走，本进程领到了别人的任务。
    const failed = await mcpTool(mcpUrl, 'stratix_task_fail', {
      task_id: receipt.task_id,
      reason_code: 'other',
      detail: `sac-smoke-full 竞态误领归还：冒烟任务 ${testTaskId} 被抢先，本进程未做任何工作，立即原路报失败`,
      driver: run.driver,
      worker_id: workerId,
      claim_epoch: receipt.claim_epoch,
      ...(receipt.scope_token ? { scope_token: receipt.scope_token } : {}),
    }, timeoutMs)
    step('清场 误领归还', 'stratix_task_fail', failed.stepError === undefined, failed.stepError ?? `已对 ${receipt.task_id} 报失败`, failed.durationMs)
    const cancelled = await cancelAndConfirm(testTaskId, 'sac-smoke-full 清场：冒烟任务被抢先认领，取消残余排队单（跑完即清）')
    step('清场 取消测试任务', 'stratix_task_cancel', cancelled.ok, cancelled.detail, cancelled.durationMs)
    run.items.push({
      key: 'c',
      ok: false,
      detail: `竞态误领：回执 task_id=${receipt.task_id ?? '?'} 不是冒烟任务 ${testTaskId} —— 已对误领任务原路 stratix_task_fail 归还、冒烟任务取消；本轮作废`,
    })
    return finish(run, {
      cleanup: judgeCleanup({
        testTaskId,
        testTaskStatus: cancelled.status,
        review: { found: false },
      }),
    }, args, mcpUrl)
  }
  const cJudge = judgeClaimReceipt({ receipt, expectedTaskId: testTaskId })
  claimEpoch = receipt.claim_epoch
  scopeToken = receipt.scope_token
  const cDetail = cJudge.checks.map((check) => `${check.key}:${check.ok ? '✓' : '✗'}`).join(' ')
    + `（${cJudge.checks.find((check) => !check.ok)?.detail ?? `token ${maskToken(scopeToken)}，worktree 已建`}）`
  run.items.push({ key: 'c', ok: cJudge.ok, detail: cJudge.ok ? cDetail : cJudge.checks.filter((check) => !check.ok).map((check) => check.detail).join('；') })
  step('c 认领', 'stratix_task_claim', cJudge.ok, cDetail, claim.durationMs)
  if (!cJudge.ok) {
    // 签发不齐：任务已在本进程名下（在办），受控停止走 stratix_task_fail（cancel 只认 queued）。
    const abandoned = await failAbandon(testTaskId, 'sac-smoke-full 清场：认领签发断言不过，在办测试任务原路报失败（冒烟工件，跑完即清）')
    step('清场 在办报失败', 'stratix_task_fail', abandoned.ok, abandoned.detail, abandoned.durationMs)
    return finish(run, {
      cleanup: judgeCleanup({
        testTaskId,
        testTaskStatus: abandoned.status,
        review: { found: false },
      }),
    }, args, mcpUrl)
  }

  // ── 第 d 项：complete 带令牌 ──
  const done = await mcpTool(mcpUrl, 'stratix_task_complete', buildCompleteArgs({ taskId: testTaskId, driver: run.driver, workerId, claimEpoch, scopeToken }), timeoutMs)
  if (done.stepError !== undefined) {
    step('d 交付', 'stratix_task_complete', false, done.stepError, done.durationMs)
    const abandoned = await failAbandon(testTaskId, 'sac-smoke-full 清场：交付被拒，在办测试任务原路报失败（冒烟工件，跑完即清）')
    step('清场 在办报失败', 'stratix_task_fail', abandoned.ok, abandoned.detail, abandoned.durationMs)
    run.items.push({ key: 'd', ok: false, detail: `交付被拒：${done.stepError}` })
    return finish(run, {
      cleanup: judgeCleanup({
        testTaskId,
        testTaskStatus: abandoned.status,
        review: { found: false },
      }),
    }, args, mcpUrl)
  }
  const dJudge = judgeCompleteReceipt({ data: done.envelope.data })
  run.items.push({ key: 'd', ok: dJudge.ok, detail: dJudge.detail })
  step('d 交付', 'stratix_task_complete', dJudge.ok, dJudge.detail, done.durationMs)

  // ── 清理：等评审任务出现 → 取消 → 双任务终态回读 ──
  const reviewDeadline = Date.now() + reviewWaitMs
  let review = { found: false }
  let pages = []
  for (;;) {
    const listed = await listActiveTasks(mcpUrl, timeoutMs)
    pages = listed.pages
    if (listed.stepError === undefined) {
      const hit = scanPagesForReview(pages, testTaskId)
      if (hit) {
        review = { found: true, taskId: hit.taskId }
        break
      }
    }
    if (Date.now() >= reviewDeadline) break
    sleepSync(REVIEW_POLL_INTERVAL_MS)
  }
  if (review.found) {
    const cancelled = await tryCancel(review.taskId, `sac-smoke-full 清场：交付派生的评审任务跑完即清（被评审的是冒烟工件 ${testTaskId}）`)
    step('清场 取消评审任务', 'stratix_task_cancel', cancelled.ok, cancelled.detail, cancelled.durationMs)
    const after = await readStatus(review.taskId)
    review = { ...review, cancelOk: cancelled.ok, statusAfter: after.status }
  }
  const testAfter = await readStatus(testTaskId)
  step('清场 终态回读', 'stratix_task_status', true, `测试任务=${testAfter.status ?? '（读不到）'}${review.found ? `，评审任务=${review.statusAfter ?? '（读不到）'}` : ''}`, 0)
  const cleanup = judgeCleanup({ testTaskId, testTaskStatus: testAfter.status, review, reviewWaitMs })
  run.cleanupLines = cleanup.lines

  return finish(run, { cleanup }, args, mcpUrl)
}

/** 收尾：判定 + 报告落盘 + 控制台摘要。返回退出码。 */
function finish(run, { cleanup }, args, mcpUrl) {
  const overall = judgeOverall({ items: run.items, cleanup })
  run.cleanupLines = run.cleanupLines.length > 0
    ? run.cleanupLines
    : (cleanup ? cleanup.lines : ['（没跑到清理：前面的项目就红了）'])
  run.exitCode = overall.exitCode
  run.finishedAt = nowStr()
  run.verdict = overall.ok
    ? `真机四项全绿且清理干净（${run.items.map((item) => item.key).join('/')}）—— 端点 ${mcpUrl} 的 worker 拉取链路可用。`
    : `冒烟红了：${overall.summary}（明细见 §1/§2）。`
  const report = renderReport(run)
  const outPath = path.resolve(args.out || `reports/sac/runs/smoke-full-${Date.now()}.md`)
  mkdirSync(path.dirname(outPath), { recursive: true })
  writeFileSync(outPath, report, 'utf8')
  for (const item of run.items) {
    process.stdout.write(`[sac-smoke-full] ${item.key} ${item.ok ? '✅' : '❌'} ${item.detail}\n`)
  }
  for (const line of run.cleanupLines) {
    process.stdout.write(`[sac-smoke-full] 清理 ${line}\n`)
  }
  process.stdout.write(`[sac-smoke-full] 报告已写到 ${outPath}\n`)
  process.stdout.write(`[sac-smoke-full] ${overall.summary}（退出码 ${run.exitCode}）\n`)
  return run.exitCode
}

// 只在直接执行时跑 CLI：用例会 import 本文件的纯函数，import 不能触发 main()。
const invokedAsScript =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (invokedAsScript) {
  main()
    .then((code) => {
      process.exitCode = code
    })
    .catch((error) => fail(error instanceof Error ? error.message : String(error)))
}

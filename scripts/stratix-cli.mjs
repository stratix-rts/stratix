#!/usr/bin/env node
/**
 * Stratix 薄 CLI（bin 名 stratix）—— E13 收敛版：10 命令，HTTP MCP 唯一后端。
 * ---------------------------------------------------------------------------
 * 合同：E13-thin-cli.md（owner 2026-12-11 批准的收敛方案，不照搬 LRA 42 命令）。
 *
 *   worker 四拍   ready → claim → heartbeat → complete / fail
 *   救场三件     task list / task show / task reset
 *   运维两件     status；merge-train / doctor 转发既有脚本
 *
 * 设计约束：
 *   · 零模型调用：每个命令 = 一次（status 三次）HTTP MCP tools/call 的薄封装 +
 *     人性化打印。端点 POST <STRATIX_MCP_URL | http://127.0.0.1:7724>/mcp，
 *     JSON-RPC（MCP streamable HTTP；响应体 JSON 与 SSE data 行都认）。
 *   · 不做 MCP 没有的新功能：工具名 / 参数按 tools/list 实测写死映射
 *     （2026-12-11 实测 46 工具；claim / heartbeat / complete / fail / list /
 *     status / cancel / driver_status 的 schema 逐一对过）。
 *   · 只用 node 内置模块，无第三方依赖（同 sac-merge-train / sac-release 口径）。
 *   · 认领回执存 <cwd>/.stratix/session.json（0600），后续拍自动带 scope_token /
 *     claim_epoch / 唤醒票（R3-09 实证的第二载体路径）；complete / fail 成功后清会话。
 *   · 错误处理：连接拒绝 / 请求超时 / HTTP 401 / MCP isError / JSON-RPC 错误 /
 *     缺参 → 人话报错 + exit 1。
 *   · 不新增引擎侧任何东西；不碰 goal/link/usage/ledger 域。
 *
 * 用法：
 *   node scripts/stratix-cli.mjs <命令> […]
 *   脚本带执行位，可 `ln -s <repo>/scripts/stratix-cli.mjs ~/bin/stratix` 后直接
 *   `stratix <命令> …`。bin 不在 package.json 登记 —— E13 边界只许动 scripts/ + tests/。
 *
 * 环境：
 *   STRATIX_MCP_URL          MCP 端点（缺省 http://127.0.0.1:7724/mcp）
 *   STRATIX_SESSION_FILE     会话文件路径（缺省 <cwd>/.stratix/session.json）
 *   STRATIX_MCP_TIMEOUT_MS   单次 HTTP 请求超时毫秒（缺省 30000）
 */

import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url))
const DEFAULT_MCP_URL = 'http://127.0.0.1:7724/mcp'
const PROTOCOL_VERSION = '2024-11-05'
const DEFAULT_TIMEOUT_MS = 30_000
/** claim 工具的 limit 上限（tools/list 实测：1–3，只在 claim:false 生效）。 */
const MAX_READY_LIMIT = 3
/** 没有 --worker-id 时的自报身份（claim 工具要求票或 worker_id 二选一）。 */
const DEFAULT_WORKER_ID = 'stratix-cli'
/** stratix_task_fail 的 reason_code 枚举（tools/list 实测）。 */
const FAIL_REASON_CODES = ['spec_unclear', 'cannot_reproduce', 'out_of_scope_blocked', 'environment', 'other']

class CliError extends Error {}

function die(message) {
  throw new CliError(message)
}

function mcpUrl() {
  return process.env.STRATIX_MCP_URL || DEFAULT_MCP_URL
}

function sessionFile() {
  return process.env.STRATIX_SESSION_FILE || path.join(process.cwd(), '.stratix', 'session.json')
}

function timeoutMs() {
  const raw = Number(process.env.STRATIX_MCP_TIMEOUT_MS)
  return Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_TIMEOUT_MS
}

/* ------------------------------------------------------------------ *
 * 纯函数（export 供用例直测；同 sac-release 口径，jest 经子进程调真模块）
 * ------------------------------------------------------------------ */

/**
 * 解析命令行参数：`--flag 值` / `--flag=值` / bool 开关；其余进 positionals。
 * spec.flags 声明每个长旗标的值类型（'string' | 'int' | 'bool'），未声明的一律报错。
 */
export function parseCliArgs(argv, spec) {
  const flags = {}
  const positionals = []
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i]
    if (!token.startsWith('--')) {
      positionals.push(token)
      continue
    }
    let name = token.slice(2)
    let inlineValue
    const eq = name.indexOf('=')
    if (eq >= 0) {
      inlineValue = name.slice(eq + 1)
      name = name.slice(0, eq)
    }
    const kind = spec.flags ? spec.flags[name] : undefined
    if (!kind) {
      const known = spec.flags ? Object.keys(spec.flags).map((k) => `--${k}`).join(' ') : ''
      die(`未知参数 --${name}${known ? `（本命令的参数：${known}）` : ''}`)
    }
    if (kind === 'bool') {
      flags[name] = inlineValue === undefined ? true : inlineValue !== 'false'
      continue
    }
    let value = inlineValue
    if (value === undefined) {
      i += 1
      value = argv[i]
      if (value === undefined) die(`参数 --${name} 需要一个值`)
    }
    if (kind === 'int') {
      const n = Number(value)
      if (!Number.isInteger(n)) die(`参数 --${name} 要整数，收到「${value}」`)
      if (spec.flagRanges?.[name]) {
        const [min, max] = spec.flagRanges[name]
        if (n < min || n > max) die(`参数 --${name} 超出范围 ${min}–${max}：${n}`)
      }
      flags[name] = n
    } else {
      flags[name] = value
    }
  }
  return { flags, positionals }
}

/** task list 的 --phase → stratix_task_list 的 view（工具 schema 枚举 active|done|failed）。 */
export function phaseToView(phase) {
  if (phase === undefined) return 'active'
  const v = phase.toLowerCase()
  if (v === 'active' || v === 'done' || v === 'failed') return v
  die(`--phase 只能是 active / done / failed（stratix_task_list 的 view 枚举），收到「${phase}」`)
}

/** 校验 fail 的 reason_code（stratix_task_fail 的 enum，客户端先拒给出可选项）。 */
export function failReasonCode(code) {
  if (code === undefined) die(`缺 --reason <码>。可选：${FAIL_REASON_CODES.join(' / ')}`)
  if (!FAIL_REASON_CODES.includes(code)) {
    die(`--reason 不认识「${code}」。可选：${FAIL_REASON_CODES.join(' / ')}`)
  }
  return code
}

/**
 * task reset 的目标状态映射（MCP 写口只有这两条收尾流转，见命令清单）：
 *   cancelled → stratix_task_cancel；failed → 有会话且任务对上走 stratix_task_fail，
 *   否则也走 stratix_task_cancel（在跑的受控停止按既有语义收尾为 failed）。
 * 返回 { target: 'cancelled' | 'failed' }；其余一律拒（不做 MCP 没有的新功能）。
 */
export function resetTarget(state) {
  const v = String(state).toLowerCase()
  if (v === 'cancelled' || v === 'canceled') return { target: 'cancelled' }
  if (v === 'failed' || v === 'fail') return { target: 'failed' }
  die(`task reset 的目标状态只能是 cancelled / failed（MCP 写口没有别的状态流转），收到「${state}」`)
}

/** 作用域令牌脱敏：st_ 开头只露头 6 尾 4（--raw 才透出全量）。 */
export function maskToken(token) {
  if (typeof token !== 'string' || token.length === 0) return String(token)
  if (token.length <= 12) return `${token.slice(0, 4)}…`
  return `${token.slice(0, 6)}…${token.slice(-4)}`
}

/** ms 时间戳 → 本地可读时间（sv-SE 区域是「2026-12-11 16:24:33」式的稳定排序格式）。 */
export function formatLeaseUntil(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return '未知'
  return new Date(ms).toLocaleString('sv-SE')
}

/** 认领回执 → 会话对象（只存后续拍要复用的字段；scope_token 是凭据，文件 0600）。 */
export function buildSessionFromReceipt(receipt, opts) {
  return {
    version: 1,
    task_id: receipt.task_id,
    identity: receipt.identity ?? null,
    worker_id: receipt.worker_id ?? null,
    ...(opts.wakeTicket ? { wake_ticket: opts.wakeTicket } : {}),
    scope_token: receipt.scope_token ?? null,
    claim_epoch: receipt.claim_epoch ?? null,
    workspace: receipt.workspace ?? null,
    lease_until: receipt.lease_until ?? null,
    claimed_at: opts.claimedAt,
  }
}

/**
 * 结局信封（complete / fail 回执）→ 人话。字段名以回执为准，缺的不打。
 */
export function renderOutcome(data, verb) {
  const parts = [`已${verb} ${data.task_id}`]
  if (data.status !== undefined) parts.push(`status=${data.status}`)
  if (data.stage !== undefined) parts.push(`stage=${data.stage}`)
  if (data.commit) parts.push(`commit=${data.commit}`)
  if (data.claim_epoch !== undefined) parts.push(`epoch=${data.claim_epoch}`)
  if (data.identity !== undefined) parts.push(`identity=${data.identity}`)
  return parts.join('，')
}

/** MCP 失败信封 → 人话（码 + 文案 + 下一步 + 可选结构化补充）。 */
export function renderErrorEnvelope(tool, envelope) {
  const err = envelope.error ?? {}
  const lines = [`MCP 工具 ${tool} 报错（${err.code ?? 'unknown'}${err.retryable ? '，可重试' : '，不可重试'}）：${err.message ?? '无信息'}`]
  if (err.hint) lines.push(`  下一步：${err.hint}`)
  if (envelope.details && Object.keys(envelope.details).length > 0) {
    lines.push(`  details：${JSON.stringify(envelope.details)}`)
  }
  return lines.join('\n')
}

/** SSE（`data: …` 行）或纯 JSON 响应体 → 首个 JSON-RPC 响应对象。 */
export function parseRpcBody(text) {
  const trimmed = text.trim()
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    const obj = JSON.parse(trimmed)
    return Array.isArray(obj) ? obj[0] : obj
  }
  for (const line of trimmed.split('\n')) {
    const l = line.trim()
    if (!l.startsWith('data:')) continue
    const payload = l.slice(5).trim()
    if (payload && payload !== '[DONE]') return JSON.parse(payload)
  }
  die('MCP 端点返回了无法解析的响应体（既不是 JSON 也没有 SSE data 行）')
}

/* ------------------------------------------------------------------ *
 * MCP 客户端（JSON-RPC over HTTP；先 initialize 再 tools/call）
 * ------------------------------------------------------------------ */

let rpcSeq = 0
let clientSessionId
let initialized = false

function rpcErrorMessage(method, rpcError) {
  return `MCP 协议错误（${rpcError.code ?? '?'}）于 ${method}：${rpcError.message ?? '无信息'}`
}

async function rpc(method, params) {
  const headers = {
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
  }
  if (clientSessionId) headers['mcp-session-id'] = clientSessionId
  rpcSeq += 1
  let res
  try {
    res = await fetch(mcpUrl(), {
      method: 'POST',
      headers,
      body: JSON.stringify({ jsonrpc: '2.0', id: rpcSeq, method, params }),
      signal: AbortSignal.timeout(timeoutMs()),
    })
  } catch (err) {
    // undici 的连接失败裹在 cause 里；多地址（happy-eyeballs）时是 AggregateError，
    // 真正的 errno 在 cause.errors[].code —— 取第一个能说明白的。
    const cause = err?.cause?.code
      ?? err?.cause?.errors?.find((e) => e?.code)?.code
      ?? err?.cause?.message
      ?? err?.code
      ?? ''
    if (err?.name === 'TimeoutError' || err?.name === 'AbortError') {
      die(`MCP 请求超时（${timeoutMs()}ms）：${mcpUrl()} —— 服务卡住了？稍后重试或查服务端日志`)
    }
    die(`连不上 MCP 端点 ${mcpUrl()}（${cause || '连接失败'}）：服务没起来？先起引擎（npm run electron:dev，或 systemd 的 stratix-autopilot），或用 STRATIX_MCP_URL 指到正确端点`)
  }
  if (res.status === 401) {
    die(`MCP 端点鉴权失败（HTTP 401）：${mcpUrl()} 拒绝了这次调用 —— 检查端点的鉴权配置与凭据`)
  }
  if (!res.ok) {
    die(`MCP 端点返回 HTTP ${res.status}：${mcpUrl()}（404/405 多半是端点地址不对）`)
  }
  const sid = res.headers.get('mcp-session-id')
  if (sid) clientSessionId = sid
  const text = await res.text()
  return parseRpcBody(text)
}

async function ensureInitialized() {
  if (initialized) return
  const res = await rpc('initialize', {
    protocolVersion: PROTOCOL_VERSION,
    capabilities: {},
    clientInfo: { name: 'stratix-cli', version: '1.0.0' },
  })
  if (res.error) die(rpcErrorMessage('initialize', res.error))
  initialized = true
}

/**
 * 一次 MCP tools/call。返回统一信封（{ok:true,data} | {ok:false,error,…}）；
 * 失败信封在这里就被人话拒掉（exit 1）—— 调用方只拿成功面。
 */
export async function callTool(name, args) {
  await ensureInitialized()
  const res = await rpc('tools/call', { name, arguments: args })
  if (res.error) die(rpcErrorMessage(`tools/call(${name})`, res.error))
  const result = res.result
  if (!result) die(`MCP 工具 ${name} 的响应缺 result`)
  const envelope = result.structuredContent
  if (!envelope || typeof envelope !== 'object' || !('ok' in envelope)) {
    die(`MCP 工具 ${name} 的结果没有统一信封（ok 字段缺失）——端点不是 stratix？`)
  }
  if (!envelope.ok) die(renderErrorEnvelope(name, envelope))
  return envelope
}

/* ------------------------------------------------------------------ *
 * 会话（.stratix/session.json）读 写 清
 * ------------------------------------------------------------------ */

function readSession() {
  const file = sessionFile()
  if (!existsSync(file)) {
    die(`没有在办会话：${file} 不存在 —— 先跑 stratix claim（认领回执会写进这里）`)
  }
  let session
  try {
    session = JSON.parse(readFileSync(file, 'utf8'))
  } catch (err) {
    die(`会话文件读不了（${file}）：${err.message} —— 删掉它重新 claim`)
  }
  if (!session || typeof session.task_id !== 'string' || session.task_id.length === 0) {
    die(`会话文件内容不对（${file} 缺 task_id）—— 删掉它重新 claim`)
  }
  return session
}

/** 只看不报错的会话读（task reset 救场用：没有会话不挡路）。 */
function peekSession() {
  const file = sessionFile()
  if (!existsSync(file)) return null
  try {
    const session = JSON.parse(readFileSync(file, 'utf8'))
    return session && typeof session.task_id === 'string' ? session : null
  } catch {
    return null
  }
}

function writeSession(session) {
  const file = sessionFile()
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  writeFileSync(file, `${JSON.stringify(session, null, 2)}\n`, { mode: 0o600 })
  return file
}

function clearSession() {
  const file = sessionFile()
  if (existsSync(file)) rmSync(file)
}

/** 结局调用的身份入参（认领时凭的凭据原样带上；带票不带 worker_id —— 票就是身份）。 */
function identityArgs(session) {
  const args = {}
  if (session.wake_ticket) args.wake_ticket = session.wake_ticket
  else if (session.worker_id) args.worker_id = session.worker_id
  if (Number.isFinite(session.claim_epoch) && session.claim_epoch > 0) {
    args.claim_epoch = session.claim_epoch
  }
  if (session.scope_token) args.scope_token = session.scope_token
  return args
}

/* ------------------------------------------------------------------ *
 * 人性化渲染
 * ------------------------------------------------------------------ */

function print(text) {
  process.stdout.write(`${text}\n`)
}

function printRawEnvelope(envelope) {
  print(JSON.stringify(envelope, null, 2))
}

function humanWaiting(ms) {
  if (!Number.isFinite(ms) || ms < 0) return ''
  if (ms < 60_000) return `${Math.round(ms / 1000)}s`
  return `${(ms / 60_000).toFixed(1)}min`
}

/** claim:false 候选列表 → 人话。 */
export function renderCandidates(data) {
  const lines = []
  const total = data.total ?? data.returned ?? data.candidates?.length ?? 0
  const returned = data.returned ?? data.candidates?.length ?? 0
  lines.push(`待领候选 ${returned} 条（池里共 ${total}${data.truncated ? '，只显示前几条' : ''}）：`)
  for (const [i, c] of (data.candidates ?? []).entries()) {
    const kind = c.kind ? ` [${c.kind}${c.priority ? `/${c.priority}` : ''}]` : ''
    const wait = humanWaiting(c.waitingMs)
    lines.push(`  ${i + 1}. ${c.task_id}${kind} ${c.title ?? ''}${wait ? `（排队 ${wait}）` : ''}`)
  }
  if ((data.excluded ?? []).length > 0) {
    lines.push(`被排除 ${data.excluded.length} 条：${data.excluded.map((e) => `${e.task_id}（${e.reason}）`).join('、')}`)
  }
  if (returned === 0) lines.push('池子里没有能领的活 —— 下一步：等入队，或用 task list 看全库')
  else lines.push('下一步：stratix claim 认领（带 --ticket 用泵签的票，或自报 --worker-id）')
  return lines.join('\n')
}

/** 认领回执 → 人话（SPEC 全文打出来，worker 拿着就能开工；令牌脱敏）。 */
export function renderReceipt(data, sessionPath) {
  const lines = []
  lines.push(`已认领 ${data.task_id}（identity=${data.identity ?? '?'}，worker=${data.worker_id ?? '?'}，epoch=${data.claim_epoch ?? '?'}）`)
  if (data.workspace) {
    lines.push(`工作区：${data.workspace.path}（分支 ${data.workspace.branch}，基点 ${data.workspace.baseCommit}）`)
  } else {
    lines.push('工作区：无（这条任务没声明工作区合同）')
  }
  lines.push(`租约至：${formatLeaseUntil(data.lease_until)} —— 到期前跑 stratix heartbeat 续租`)
  if (data.scope_token) {
    lines.push(`令牌：${maskToken(data.scope_token)}（全文已存 ${sessionPath}，后续拍自动带上）`)
  } else {
    lines.push('令牌：无（本进程没接凭据口）')
  }
  if ((data.verification_commands ?? []).length > 0) {
    lines.push(`验收命令：${data.verification_commands.join(' && ')}`)
  }
  const specText = data.spec?.text
  if (specText) {
    lines.push('----- SPEC -----')
    lines.push(specText)
  }
  return lines.join('\n')
}

/** 心跳回执 → 人话（续租不改 epoch）。 */
export function renderHeartbeat(data) {
  return `已续租 ${data.task_id}：租约至 ${formatLeaseUntil(data.lease_until)}（epoch 不变 = ${data.claim_epoch ?? '?'}）`
}

/** task list 页 → 人话（线上字段是 camelCase：taskId / goalTitle / failureCode）。 */
export function renderTaskList(data, view) {
  const tasks = data.tasks ?? []
  const lines = [`任务（view=${view}）${tasks.length} 条${data.next_cursor ? '（还有下一页，--raw 取 next_cursor）' : ''}：`]
  for (const t of tasks) {
    const id = t.taskId ?? t.task_id ?? '?'
    const title = t.goalTitle ?? t.title ?? ''
    const fail = t.failureCode ?? t.failure_code
    lines.push(`  - ${id} [${t.status ?? '?'}] ${title}${fail ? `（失败码 ${fail}）` : ''}`)
  }
  if (tasks.length === 0) lines.push('  （没有任务）')
  return lines.join('\n')
}

/** task show → 人话：挑要紧的字段逐行打；其余 --raw 看。 */
export function renderTaskShow(data) {
  const lines = []
  const id = data.taskId ?? data.task_id ?? data.id
  if (id) lines.push(`任务 ${id}`)
  if (data.status !== undefined) lines.push(`状态：${data.status}`)
  const stage = data.stage ?? data.pipeline?.stage
  if (stage !== undefined) lines.push(`阶段：${stage}`)
  if (data.failureCode ?? data.failure_code) lines.push(`失败码：${data.failureCode ?? data.failure_code}`)
  if (data.title ?? data.goalTitle) lines.push(`标题：${data.title ?? data.goalTitle}`)
  const ws = data.workspace
  if (ws?.path) lines.push(`工作区：${ws.path}（分支 ${ws.branch ?? '?'}，基点 ${ws.baseCommit ?? '?'}）`)
  const v = data.verification
  if (v && (v.command || v.exitCode !== undefined)) {
    lines.push(`验证：${v.command ?? '—'}（exit=${v.exitCode ?? '—'}）`)
  }
  const claim = data.claim
  if (claim) {
    lines.push(`在办：worker=${claim.workerId ?? '?'} epoch=${claim.epoch ?? '?'} 租约至 ${formatLeaseUntil(claim.leaseUntil)}`)
  }
  if (data.output !== undefined && data.output !== null) {
    lines.push('----- 结果摘要 -----')
    lines.push(String(data.output))
  }
  if (data.plan) {
    lines.push('----- 计划草稿（awaiting_approval，待用户裁决）-----')
    lines.push(typeof data.plan === 'string' ? data.plan : JSON.stringify(data.plan, null, 2))
  }
  if (lines.length === 0) lines.push('（没有可读字段 —— --raw 看全量）')
  return lines.join('\n')
}

/** driver_status 数据（记录数组）→ 人话行。 */
export function renderDrivers(rows) {
  if (!Array.isArray(rows) || rows.length === 0) return '活跃驱动者：（无显式记录，缺省 ui-copilot）'
  return rows
    .map((r) => `活跃驱动者：${r.instance_id} → ${r.driver}${r.external ? '（外部编排）' : ''}`)
    .join('\n')
}

/* ------------------------------------------------------------------ *
 * 命令实现（十命令）
 * ------------------------------------------------------------------ */

const RAW_FLAG = { raw: 'bool' }

async function cmdReady(argv) {
  const { flags } = parseCliArgs(argv, {
    flags: { ...RAW_FLAG, limit: 'int', 'worker-id': 'string', ticket: 'string', driver: 'string' },
    flagRanges: { limit: [1, MAX_READY_LIMIT] },
  })
  /** @type {Record<string, unknown>} */
  const args = { claim: false }
  if (flags.ticket) args.wake_ticket = flags.ticket
  else args.worker_id = flags['worker-id'] ?? DEFAULT_WORKER_ID
  if (flags.limit !== undefined) args.limit = flags.limit
  // driver 是 claim 工具的一等参数（只在没有票时用于鉴权；缺省 = 端点身份）。
  // 透传它，让 CLI 也能在外部编排的项目副本上按活跃 driver 的授权看候选 / 认领。
  if (flags.driver) args.driver = flags.driver
  const envelope = await callTool('stratix_task_claim', args)
  if (flags.raw) return printRawEnvelope(envelope)
  print(renderCandidates(envelope.data))
}

async function cmdClaim(argv) {
  const { flags } = parseCliArgs(argv, {
    flags: { ...RAW_FLAG, 'worker-id': 'string', ticket: 'string', driver: 'string' },
  })
  /** @type {Record<string, unknown>} */
  const args = { claim: true }
  let wakeTicket
  if (flags.ticket) {
    args.wake_ticket = flags.ticket
    wakeTicket = flags.ticket
  } else {
    args.worker_id = flags['worker-id'] ?? DEFAULT_WORKER_ID
  }
  if (flags.driver) args.driver = flags.driver
  const envelope = await callTool('stratix_task_claim', args)
  const session = buildSessionFromReceipt(envelope.data, { wakeTicket, claimedAt: new Date().toISOString() })
  const file = writeSession(session)
  if (flags.raw) return printRawEnvelope(envelope)
  print(renderReceipt(envelope.data, file))
}

async function cmdHeartbeat(argv) {
  const { flags } = parseCliArgs(argv, { flags: { ...RAW_FLAG } })
  const session = readSession()
  /** @type {Record<string, unknown>} */
  const args = { task_id: session.task_id }
  if (session.scope_token) args.scope_token = session.scope_token
  const envelope = await callTool('stratix_task_heartbeat', args)
  // 续租不改相位与 epoch，但租约时刻变了 —— 会话里的 lease_until 跟着刷新。
  if (Number.isFinite(envelope.data?.lease_until)) {
    writeSession({ ...session, lease_until: envelope.data.lease_until })
  }
  if (flags.raw) return printRawEnvelope(envelope)
  print(renderHeartbeat(envelope.data))
}

async function cmdComplete(argv) {
  const { flags } = parseCliArgs(argv, { flags: { ...RAW_FLAG, summary: 'string', commit: 'string' } })
  if (flags.summary === undefined) {
    die('complete 需要 --summary <文本>（做了什么、怎么验证的，最长 2000 字，会成为任务的 output）')
  }
  const session = readSession()
  /** @type {Record<string, unknown>} */
  const args = { task_id: session.task_id, summary: flags.summary, ...identityArgs(session) }
  if (flags.commit !== undefined) args.commit = flags.commit
  const envelope = await callTool('stratix_task_complete', args)
  clearSession()
  if (flags.raw) return printRawEnvelope(envelope)
  print(renderOutcome(envelope.data, '交付'))
  print('会话已关闭（session.json 已清理）')
}

async function cmdFail(argv) {
  const { flags } = parseCliArgs(argv, { flags: { ...RAW_FLAG, reason: 'string', detail: 'string' } })
  const reasonCode = failReasonCode(flags.reason)
  if (flags.detail === undefined) {
    die('fail 需要 --detail <文本>（把现场说清楚：卡在哪、试过什么）')
  }
  const session = readSession()
  /** @type {Record<string, unknown>} */
  const args = {
    task_id: session.task_id,
    reason_code: reasonCode,
    detail: flags.detail,
    ...identityArgs(session),
  }
  const envelope = await callTool('stratix_task_fail', args)
  clearSession()
  if (flags.raw) return printRawEnvelope(envelope)
  print(renderOutcome(envelope.data, '报失败'))
  print('会话已关闭（session.json 已清理）')
}

async function cmdTaskList(argv) {
  const { flags } = parseCliArgs(argv, { flags: { ...RAW_FLAG, phase: 'string' } })
  const view = phaseToView(flags.phase)
  const envelope = await callTool('stratix_task_list', { view })
  if (flags.raw) return printRawEnvelope(envelope)
  print(renderTaskList(envelope.data, view))
}

async function cmdTaskShow(argv) {
  const { flags, positionals } = parseCliArgs(argv, { flags: { ...RAW_FLAG } })
  const taskId = positionals[0]
  if (!taskId) die('task show 需要 <task_id>：stratix task show task_xxx [--raw]')
  const envelope = await callTool('stratix_task_status', { task_id: taskId })
  if (flags.raw) return printRawEnvelope(envelope)
  print(renderTaskShow(envelope.data))
}

async function cmdTaskReset(argv) {
  const { flags, positionals } = parseCliArgs(argv, { flags: { ...RAW_FLAG, reason: 'string', detail: 'string' } })
  const [taskId, targetRaw] = positionals
  if (!taskId || !targetRaw) {
    die('task reset 需要 <task_id> <目标状态>：stratix task reset task_xxx cancelled|failed [--reason <码>] [--detail <文本>]')
  }
  const { target } = resetTarget(targetRaw)
  /** @type {Record<string, unknown>} */
  let args
  if (target === 'failed') {
    const session = peekSession()
    if (session && session.task_id === taskId) {
      // 自己手里的在办任务：显式报失败（原因码按实情选，缺省 other）。
      args = {
        task_id: taskId,
        reason_code: failReasonCode(flags.reason ?? 'other'),
        detail: flags.detail ?? `stratix task reset 救场收尾（${flags.reason ?? 'other'}）`,
        ...identityArgs(session),
      }
      const envelope = await callTool('stratix_task_fail', args)
      clearSession()
      if (flags.raw) return printRawEnvelope(envelope)
      print(renderOutcome(envelope.data, '报失败'))
      return print('会话已关闭（session.json 已清理）')
    }
    // 不是自己手里的：走受控停止（在跑的停掉后按既有语义收尾为 failed；排队的直接撤掉）。
    args = { task_id: taskId, reason: flags.detail ?? 'stratix task reset 救场：收尾为 failed' }
  } else {
    args = { task_id: taskId, reason: flags.detail ?? 'stratix task reset 救场：取消' }
  }
  const envelope = await callTool('stratix_task_cancel', args)
  if (flags.raw) return printRawEnvelope(envelope)
  print(renderOutcome(envelope.data, target === 'failed' ? '收尾' : '取消'))
}

async function cmdStatus(argv) {
  const { flags } = parseCliArgs(argv, { flags: { ...RAW_FLAG } })
  const driverEnvelope = await callTool('stratix_driver_status', {})
  const activeEnvelope = await callTool('stratix_task_list', { view: 'active', limit: 100 })
  const failedEnvelope = await callTool('stratix_task_list', { view: 'failed', limit: 5 })
  if (flags.raw) {
    return printRawEnvelope({
      ok: true,
      data: { driver: driverEnvelope.data, active: activeEnvelope.data, failed: failedEnvelope.data },
    })
  }
  const activeTasks = activeEnvelope.data?.tasks ?? []
  const failedTasks = failedEnvelope.data?.tasks ?? []
  const lines = []
  lines.push(`服务：在线（${mcpUrl()}）`)
  lines.push(renderDrivers(driverEnvelope.data))
  lines.push(`在办任务（view=active）：${activeTasks.length} 条`)
  for (const t of activeTasks.slice(0, 5)) {
    lines.push(`  - ${t.taskId ?? t.task_id ?? '?'} [${t.status ?? '?'}] ${t.goalTitle ?? t.title ?? ''}`)
  }
  lines.push(`最近失败（近 5 条）：${failedTasks.length} 条`)
  for (const t of failedTasks.slice(0, 5)) {
    const fail = t.failureCode ?? t.failure_code
    lines.push(`  - ${t.taskId ?? t.task_id ?? '?'}${fail ? `（失败码 ${fail}）` : ''}`)
  }
  print(lines.join('\n'))
}

/* ------------------------------------------------------------------ *
 * 转发（merge-train / doctor）与用法
 * ------------------------------------------------------------------ */

export function resolveForwardTarget(fileName) {
  return path.join(SCRIPT_DIR, fileName)
}

function forward(fileName, args, missingHint) {
  const target = resolveForwardTarget(fileName)
  if (!existsSync(target)) {
    die(`转发目标不存在：${target}\n${missingHint}`)
  }
  const child = spawnSync(process.execPath, [target, ...args], { stdio: 'inherit' })
  process.exit(child.status ?? 1)
}

const USAGE = `stratix —— 薄 CLI（10 命令，HTTP MCP 唯一后端，零模型调用）

worker 四拍（无头 agent 干活）：
  ready [--limit 1-3] [--worker-id <id>] [--ticket <票>] [--driver <id>] [--raw]
        待领候选列表（claim:false；没给身份时自报 worker_id=stratix-cli）
  claim [--ticket <票>] [--worker-id <id>] [--driver <id>] [--raw]
        认领一步到位：回执存 .stratix/session.json（scope_token / claim_epoch /
        worktree / 唤醒票），后续拍自动带上
  heartbeat [--raw]
        续租（读会话里的 task_id + scope_token，刷新租约）
  complete --summary <文本> [--commit <sha>] [--raw]
        交付（成功后关闭会话）
  fail --reason <spec_unclear|cannot_reproduce|out_of_scope_blocked|environment|other>
       --detail <文本> [--raw]
        报失败（成功后关闭会话）

救场三件：
  task list [--phase active|done|failed] [--raw]
  task show <task_id> [--raw]
  task reset <task_id> <cancelled|failed> [--reason <码>] [--detail <文本>] [--raw]
        状态流转救场：cancelled 走 stratix_task_cancel；failed 优先走
        stratix_task_fail（会话里正是这条任务时），否则受控停止收尾

运维两件：
  status [--raw]      一屏：服务在线 + 活跃驱动者 + 在办数 + 最近失败
  merge-train […]     转发 scripts/sac-merge-train.mjs（参数透传）
  doctor […]          转发 scripts/sac-doctor.mjs（D12 未合并时明确报错）

环境：
  STRATIX_MCP_URL          MCP 端点（缺省 http://127.0.0.1:7724/mcp）
  STRATIX_SESSION_FILE     会话文件路径（缺省 <cwd>/.stratix/session.json）
  STRATIX_MCP_TIMEOUT_MS   单次请求超时毫秒（缺省 30000）

任何失败（连接拒绝 / HTTP 401 / MCP isError / 缺参）都打人话并 exit 1。`

async function main(argv) {
  const [cmd, ...rest] = argv
  if (!cmd || cmd === '--help' || cmd === '-h' || cmd === 'help') {
    print(USAGE)
    return
  }
  switch (cmd) {
    case 'ready': return cmdReady(rest)
    case 'claim': return cmdClaim(rest)
    case 'heartbeat': return cmdHeartbeat(rest)
    case 'complete': return cmdComplete(rest)
    case 'fail': return cmdFail(rest)
    case 'task': {
      const [sub, ...subRest] = rest
      if (sub === 'list') return cmdTaskList(subRest)
      if (sub === 'show') return cmdTaskShow(subRest)
      if (sub === 'reset') return cmdTaskReset(subRest)
      die(`task 子命令只能是 list / show / reset，收到「${sub ?? '（空）'}」`)
      break
    }
    case 'status': return cmdStatus(rest)
    case 'merge-train':
      return forward('sac-merge-train.mjs', rest, '（合并列车脚本应与 CLI 同在 scripts/ 下）')
    case 'doctor':
      return forward(
        'sac-doctor.mjs',
        rest,
        '（doctor 七项自检由 D12 切片交付 scripts/sac-doctor.mjs；当前检出还没合入 —— 先合并 sac/d12-capability-doctor）',
      )
    default:
      die(`未知命令：${cmd}\n\n${USAGE}`)
  }
}

// 只在直接执行时跑 CLI：用例会 import 本文件的纯函数，import 不能触发 main()
//（同 sac-release 的口径；realpath 一层是给 `ln -s` 出来的 bin 名 stratix 用的——
//  符号链接路径 resolve 后仍不等于模块真实路径，得按真实路径比对）。
function invokedAsScript() {
  try {
    if (!process.argv[1]) return false
    return realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)
  } catch {
    return false
  }
}
if (invokedAsScript()) {
  main(process.argv.slice(2)).catch((err) => {
    const text = err instanceof CliError ? err.message : (err?.stack ?? String(err))
    process.stderr.write(`stratix: ${text}\n`)
    process.exit(1)
  })
}

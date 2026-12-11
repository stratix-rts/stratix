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
 *   · W7（2026-12-11）：status 升级为一屏完整版 —— MCP 仍是三调用（driver_status +
 *     task_list active/failed），其余数据全走本地文件与子进程（零模型调用红线不变）：
 *       - systemd 属性与部署 tag 复用 D10 的 describe 口径（sac-release 的
 *         parseServiceProps 原样 import + git describe --tags --exact-match）；
 *       - 池位 / 泵租约读 <dataDir> 的 dispatch-policy.json / capability-registry.json /
 *         dispatch-pump-leader.json（策略文件口径与 doctor 同：absent / degraded / ok）；
 *       - L2 usage 近 24h 读 <dataDir>/usage/*.jsonl，聚合复用 core 的 summarizeUsage
 *         （只读窗口起点之后的账目文件 —— 读口有界，不随天数无界增长）；
 *       - 自检速览 spawn scripts/sac-doctor.mjs --skip-loop（只读七项，不入队不签票；
 *         smoke 重试压到 1 次 —— status 的三调用已证明端点活着，别为一口冒烟干等 60s）；
 *       - 在途班次 / 队列深度派生自 task_list(active) 页（running+awaiting_approval /
 *         queued，与引擎 claim 持有口径一致 —— awaiting_approval 仍持有认领）。
 *     --json 是 --raw 的机器可读别名（同一份合并信封，新增本地段字段）。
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
 *   STRATIX_DATA_DIR         引擎数据目录（status 本地读数与引擎同源；runtime-paths 解析）
 *   STRATIX_STATUS_SYSTEMCTL systemctl 可执行文件（缺省回落 SAC_RELEASE_SYSTEMCTL / systemctl）
 *   STRATIX_STATUS_DEPLOY    部署检出（缺省回落 SAC_RELEASE_DEPLOY / /home/hotjp/Work/stratix-autopilot）
 *   STRATIX_STATUS_DOCTOR    自检脚本路径（缺省 scripts/sac-doctor.mjs）
 */

import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

// node 23.11 类型剥离直载的零依赖 TS leaf（同 stratix-usage / sac-doctor 的进口口径；
// 全是零相对依赖的叶子，不引引擎 service / DAO 链）。
import { resolveRuntimePaths } from '../src/app/services/runtime-paths.ts'
import { DISPATCH_POLICY_VERSION } from '../src/core/dispatch-policy/types.ts'
import { coerceUsageEvent, summarizeUsage, usageDayKey } from '../src/core/usage/usage-extract.ts'
// D10 的 describe 判定（systemctl Key=Value 按名解析，列序无关）原样复用，不抄第二份。
import { parseServiceProps } from './sac-release.mjs'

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
 * W7 · status 一屏（MCP 三调用之外，全部本地读数；纯函数 export 供用例直测）
 * ------------------------------------------------------------------ */

/** status 的 usage 汇总窗口（合同「近 24h」）。 */
export const STATUS_USAGE_WINDOW_MS = 24 * 60 * 60 * 1000
/** status 的最近失败展示条数上限（合同「最近 3 条告警/失败」）。 */
export const STATUS_ALERT_ROWS = 3
/** doctor 自检 spawn 的超时上限（doctor 内部预算之上兜底，超了就杀掉如实报）。 */
const STATUS_DOCTOR_TIMEOUT_MS = 120_000
/** 部署 tag 的发版前缀（D10 同款：把仓里既有的 v3.2 之类排除在外）。 */
const STATUS_TAG_PREFIX = process.env.SAC_RELEASE_PREFIX || 'v-'

/** doctor 七项标签 → 速览短名（按标签前缀对号；doctor 改了文案的新项落到截断兜底）。 */
export const DOCTOR_LABEL_SHORT = [
  ['库 schema 版本', '库版本'],
  ['池配置完整性', '池配置'],
  ['账本投影一致性', '账本投影'],
  ['worker 通道连通', '通道'],
  ['MCP 工具面计数', '工具面'],
  ['发版一致性', '发版'],
  ['L2 usage', 'usage'],
]

function shortLabelOf(label) {
  for (const [prefix, short] of DOCTOR_LABEL_SHORT) {
    if (label.startsWith(prefix)) return short
  }
  return label.slice(0, 6)
}

/**
 * doctor 渲染输出（renderDoctorOutput 形状：`✅ 标签 —— 明细`，⚠️ 后带空格）→ 检查项清单。
 * 只认打头的 ✅/⚠️/❌ 行（汇总行与其它输出忽略）；条数以实际行数为准，不假设 7。
 */
export function parseDoctorOutput(stdout) {
  const items = []
  for (const rawLine of String(stdout ?? '').split('\n')) {
    const line = rawLine.trim()
    const m = /^(✅|⚠️|❌)\s*(.+)$/.exec(line)
    if (!m) continue
    const label = m[2].split(' —— ')[0].trim()
    items.push({ mark: m[1], label, short: shortLabelOf(label) })
  }
  return {
    items,
    counts: {
      pass: items.filter((i) => i.mark === '✅').length,
      warn: items.filter((i) => i.mark === '⚠️').length,
      fail: items.filter((i) => i.mark === '❌').length,
    },
  }
}

/**
 * 在办页（view=active）→ { total, running, awaitingApproval, queued }。
 * 在途班次 = running + awaiting_approval（引擎口径：awaiting_approval 仍持有认领，
 * core/task/claim.ts 的 isHoldingClaim 同一句判法）；队列深度 = queued。
 */
export function shiftCountsOf(tasks) {
  const list = Array.isArray(tasks) ? tasks : []
  const counts = { total: list.length, running: 0, awaitingApproval: 0, queued: 0 }
  for (const t of list) {
    const status = String(t?.status ?? '')
    if (status === 'running') counts.running += 1
    else if (status === 'awaiting_approval') counts.awaitingApproval += 1
    else if (status === 'queued') counts.queued += 1
  }
  return counts
}

/**
 * usage 事件 → 24h 窗口聚合（复用 core summarizeUsage，与引擎读口同一份口径）。
 * 窗口 = at ∈ (now-windowMs, now]（未来的账不进窗口）；latestAt 取全部事件的最新一条
 * （窗口外也如实报 ——「最近一条是 X」比「不知道」有用）。
 */
export function usageInWindow(events, { now = Date.now(), windowMs = STATUS_USAGE_WINDOW_MS } = {}) {
  const list = Array.isArray(events) ? events : []
  const windowEvents = list.filter((e) => Number.isFinite(e?.at) && e.at <= now && now - e.at <= windowMs)
  return {
    windowEvents,
    summary: summarizeUsage(windowEvents),
    total: list.length,
    latestAt: list.reduce((acc, e) => (Number.isFinite(e?.at) && e.at > acc ? e.at : acc), 0),
  }
}

/** 策略 + 能力登记表 → 池位行（按池名码点序；concurrency 非数字按 0 计，不炸）。 */
export function poolRowsOf(policy, records) {
  if (!policy || typeof policy !== 'object' || policy.degraded === true) return []
  const pools = policy.pools ?? {}
  const registry = Array.isArray(records) ? records : []
  return Object.keys(pools)
    .sort()
    .map((name) => ({
      name,
      concurrency: Number(pools[name]?.concurrency) || 0,
      workers: registry.filter((r) => r?.pool === name).length,
    }))
}

/** git describe 输出 → 部署 tag（D10 口径：describe 失败 / 不在前缀内都算「不在 tag 上」）。 */
export function tagFromDescribe({ rc, stdout }, prefix = STATUS_TAG_PREFIX) {
  if (rc !== 0) return null
  const name = String(stdout ?? '').trim()
  return name && name.startsWith(prefix) ? name : null
}

/** 服务段：首行「服务：在线」语义不动（既有用例钉住），systemd / 部署两行是其本地补充。 */
export function renderServiceSection({ url, props, systemdError, serviceName, tag, deployPath, deployMissing }) {
  const lines = [`服务：在线（${url}）`]
  if (props) {
    const state = `${props.activeState}${props.subState ? ` (${props.subState})` : ''}`
    lines.push(`  systemd：${state}，NRestarts=${props.nRestarts}，pid=${props.mainPid || '—'}（${serviceName}）`)
  } else {
    lines.push(`  systemd：读不到（${systemdError ?? 'systemctl --user show 无输出'}）`)
  }
  if (deployMissing) lines.push(`  部署：部署检出不存在（${deployPath}）`)
  else lines.push(tag ? `  部署：${tag} @ ${deployPath}` : `  部署：HEAD 不在 ${STATUS_TAG_PREFIX} tag 上 @ ${deployPath}`)
  return lines
}

/** 在办段：班次/队列拆解 + 前 5 条任务行（行形与简版一致）。 */
export function renderShiftsSection(data) {
  const tasks = data?.tasks ?? []
  const counts = shiftCountsOf(tasks)
  const inFlight = counts.running + counts.awaitingApproval
  const lines = [
    `在办任务（view=active）：${counts.total} 条 —— 在途班次 ${inFlight}（running ${counts.running}、awaiting_approval ${counts.awaitingApproval}）｜队列深度 ${counts.queued}（queued）${data?.next_cursor ? '（还有下一页，深度按已取页计）' : ''}`,
  ]
  for (const t of tasks.slice(0, 5)) {
    lines.push(`  - ${t.taskId ?? t.task_id ?? '?'} [${t.status ?? '?'}] ${t.goalTitle ?? t.title ?? ''}`)
  }
  return lines
}

/**
 * 池位段（数据源 = 策略文件，合同「经 MCP 或策略文件读」）：
 * 每池给并发位与 worker 记录数；在办占用是全局读数（任务信封不带池归属，
 * 逐池占用引擎没暴露 —— 不编数，注释留痕）。
 */
export function renderPoolSection({ policy, policyPath, records, inFlight }) {
  if (policy === null) {
    return [`池位：策略文件不在（${policyPath}）—— 引擎按缺省空池策略运行`]
  }
  if (policy.degraded === true) {
    return [`池位：策略文件不合法（${policy.problem}）—— 引擎按默认空池跑（${policyPath}）`]
  }
  const rows = poolRowsOf(policy, records)
  if (rows.length === 0) return [`池位：策略 0 池 —— 缺省空池（${policyPath}）`]
  const totalSlots = rows.reduce((acc, r) => acc + r.concurrency, 0)
  const lines = [`池位（策略 ${rows.length} 池，合计 ${totalSlots} 位）—— 在办占用 ${inFlight}（running+awaiting_approval）：`]
  const width = Math.max(...rows.map((r) => r.name.length))
  for (const r of rows) {
    lines.push(`  ${r.name.padEnd(width)}  ${String(r.concurrency).padStart(3)} 位 · worker ${r.workers}`)
  }
  return lines
}

/** 泵段：leader 租约文件读数（泵运行态唯一落盘件）。 */
export function renderPumpLine({ lease, leasePath, now = Date.now() }) {
  if (!lease || lease.state === 'absent') return `泵：无租约文件 —— 泵没在跑或未启用（${leasePath}）`
  if (lease.state === 'corrupt') return `泵：租约文件读不出来 —— 泵状态未知（${leasePath}）`
  const tail = lease.expiresAt > now ? `（剩 ${humanWaiting(lease.expiresAt - now)}）` : '（已过期 —— 泵可能停摆）'
  return `泵：leader 在位 —— holder=${lease.holderId}，租约至 ${formatLeaseUntil(lease.expiresAt)}${tail}`
}

/** usage 段：24h 汇总一行（input / cached / output；cached 占比按 cachedRatioOf 口径）。 */
export function renderUsageSection({ usage, usageDir }) {
  if (usage.total === 0) return [`L2 usage 近 24h：无落账（${usageDir} 不在或为空）`]
  if (usage.windowEvents.length === 0) {
    return [`L2 usage 近 24h：窗口内 0 条（最近一条 ${formatLeaseUntil(usage.latestAt)}）`]
  }
  const s = usage.summary
  const pct = `${(s.cachedRatio * 100).toFixed(1)}%`
  return [`L2 usage 近 24h：${s.count} 条 —— input ${s.totalInput} / cached ${s.totalCached}（${pct}）/ output ${s.totalOutput}`]
}

/** 失败段：最近失败（取 failed 视图页，展示上限 3 条 —— 合同「最近 3 条告警/失败」）。 */
export function renderAlertsSection(data, { max = STATUS_ALERT_ROWS } = {}) {
  const tasks = data?.tasks ?? []
  const lines = [`最近失败（近 5 条）：${tasks.length} 条`]
  for (const t of tasks.slice(0, max)) {
    const id = t.taskId ?? t.task_id ?? '?'
    const fail = t.failureCode ?? t.failure_code
    lines.push(`  - ${id}${fail ? `（失败码 ${fail}）` : `（${t.status ?? '?'}）`}`)
  }
  if (tasks.length > max) lines.push(`  （更早 ${tasks.length - max} 条略 —— task list --phase failed 看全）`)
  return lines
}

/** 自检段：doctor 七项速览（mark + 短名，不展开明细 —— 展开跑 stratix doctor）。 */
export function renderSelfcheckSection({ rc, stdout, error }) {
  if (error) return [`自检速览：❌（${error}）`]
  const parsed = parseDoctorOutput(stdout)
  if (parsed.items.length === 0) return [`自检速览：❌（doctor 没吐出检查行，退出码 ${rc ?? '?'}）`]
  const head = parsed.items.map((i) => `${i.mark}${i.short}`).join(' ')
  const c = parsed.counts
  return [`自检速览（doctor 七项 --skip-loop）：${head} —— ✅ ${c.pass} / ⚠️ ${c.warn} / ❌ ${c.fail}（详情：stratix doctor）`]
}

/* ---- W7 status 的本地 IO（cmdStatus 专用；注入点全部走环境变量，测试可换桩） ---- */

function statusServiceName() {
  return process.env.SAC_RELEASE_SERVICE || 'stratix-autopilot.service'
}

function statusSystemctlExe() {
  return process.env.STRATIX_STATUS_SYSTEMCTL || process.env.SAC_RELEASE_SYSTEMCTL || 'systemctl'
}

function statusDeployPath() {
  return process.env.STRATIX_STATUS_DEPLOY || process.env.SAC_RELEASE_DEPLOY || '/home/hotjp/Work/stratix-autopilot'
}

function statusDoctorScript() {
  return process.env.STRATIX_STATUS_DOCTOR || resolveForwardTarget('sac-doctor.mjs')
}

/** 一条只读探针（systemctl / git 及注入的桩；超时与失败都给可读 error，不抛）。 */
function runProbe(exe, args, timeoutMs = 10_000) {
  let res
  try {
    res = spawnSync(exe, args, { encoding: 'utf8', timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 })
  } catch (err) {
    return { rc: -1, stdout: '', error: `${exe} 起不来：${err?.message ?? err}` }
  }
  if (res.error) {
    const code = res.error.code ?? res.error.message ?? 'unknown'
    return { rc: -1, stdout: '', error: `${exe} 起不来（${code}）` }
  }
  if (res.status !== 0) {
    const detail = res.stderr?.trim().slice(0, 120)
    return { rc: res.status ?? -1, stdout: res.stdout ?? '', error: `${exe} 退出码 ${res.status ?? `信号 ${res.signal}`}${detail ? `：${detail}` : ''}` }
  }
  return { rc: 0, stdout: res.stdout ?? '', error: null }
}

/** systemd 属性 + 部署 tag（D10 的 describe 逻辑：同一组 -p 属性、同一句 git describe）。 */
function readServiceDescribe() {
  const serviceName = statusServiceName()
  const probe = runProbe(statusSystemctlExe(), [
    '--user',
    'show',
    serviceName,
    '-p',
    'ActiveState',
    '-p',
    'SubState',
    '-p',
    'NRestarts',
    '-p',
    'MainPID',
  ])
  const props = probe.rc === 0 ? parseServiceProps(probe.stdout) : null
  const systemdError = props ? null : probe.rc === 0 ? `${serviceName}：读不到 ActiveState（单元不存在？）` : probe.error
  const deployPath = statusDeployPath()
  const deployMissing = !existsSync(deployPath)
  const tag = deployMissing ? null : tagFromDescribe(runProbe('git', ['-C', deployPath, 'describe', '--tags', '--exact-match', 'HEAD']))
  return { serviceName, props, systemdError, deployPath, deployMissing, tag }
}

/** 策略文件快照（与 doctor 同口径：文件不在 = absent；JSON 坏 / 版本不对 = degraded）。 */
function readPolicySnapshot(dataDir) {
  const policyPath = path.join(dataDir, 'dispatch-policy.json')
  let raw
  try {
    raw = readFileSync(policyPath, 'utf8')
  } catch (error) {
    if (error?.code === 'ENOENT') return { snapshot: null, policyPath }
    return { snapshot: { degraded: true, problem: `读文件失败：${error.message}` }, policyPath }
  }
  let parsed
  try {
    parsed = JSON.parse(raw)
  } catch (error) {
    return { snapshot: { degraded: true, problem: `不是合法 JSON：${error.message}` }, policyPath }
  }
  if (parsed === null || typeof parsed !== 'object' || parsed.version !== DISPATCH_POLICY_VERSION) {
    return { snapshot: { degraded: true, problem: `version 不是 ${DISPATCH_POLICY_VERSION}（引擎会按坏文件降级）` }, policyPath }
  }
  return { snapshot: parsed, policyPath }
}

function readRegistryRecords(dataDir) {
  try {
    const parsed = JSON.parse(readFileSync(path.join(dataDir, 'capability-registry.json'), 'utf8'))
    return Array.isArray(parsed?.records) ? parsed.records : []
  } catch {
    return []
  }
}

/**
 * 泵 leader 租约文件读数（held 判定做最小形状核：holderId 字符串 + expiresAt 数字；
 * 深校验是引擎 parseLeaderLease 的事，这里只服务展示）。
 */
function readLeaseSnapshot(dataDir) {
  const leasePath = path.join(dataDir, 'dispatch-pump-leader.json')
  let raw
  try {
    raw = readFileSync(leasePath, 'utf8')
  } catch (error) {
    return { lease: { state: error?.code === 'ENOENT' ? 'absent' : 'corrupt' }, leasePath }
  }
  try {
    const parsed = JSON.parse(raw)
    if (parsed && typeof parsed.holderId === 'string' && Number.isFinite(parsed.expiresAt)) {
      return { lease: { state: 'held', holderId: parsed.holderId, expiresAt: parsed.expiresAt }, leasePath }
    }
  } catch {
    // 落 corrupt
  }
  return { lease: { state: 'corrupt' }, leasePath }
}

/**
 * usage 账读口（只读窗口起点当天及之后的账目文件 —— 读口有界：文件按天一份数量线性涨，
 * 更早的日期字符串直接跳过，不随部署时长无界增长）。坏行跳过（与引擎同一份 coerce）。
 */
function readUsageEventsSince(dataDir, sinceMs) {
  const usageDir = path.join(dataDir, 'usage')
  let names
  try {
    names = readdirSync(usageDir)
  } catch {
    return { events: [], usageDir }
  }
  const startDay = usageDayKey(sinceMs)
  const days = names
    .map((name) => /^(\d{4}-\d{2}-\d{2})\.jsonl$/.exec(name)?.[1] ?? null)
    .filter((day) => day !== null && day >= startDay)
    .sort()
  const events = []
  for (const day of days) {
    let body
    try {
      body = readFileSync(path.join(usageDir, `${day}.jsonl`), 'utf8')
    } catch {
      continue
    }
    for (const line of body.split('\n')) {
      const trimmed = line.trim()
      if (trimmed === '') continue
      try {
        const event = coerceUsageEvent(JSON.parse(trimmed))
        if (event !== null) events.push(event)
      } catch {
        // 坏行跳过（读口不炸）
      }
    }
  }
  return { events, usageDir }
}

/**
 * 自检速览：spawn sac-doctor --skip-loop（只读七项；不入队不签票，零模型调用红线同 doctor）。
 * 不传 --mcp-url：doctor 的七项是「标准部署」级检查（库 / 部署检出 / 冒烟口都在它的缺省
 * 解析里），让它用自己的缺省端点 —— status 若被 STRATIX_MCP_URL 指去别的实例，自检仍然
 * 查标准部署，两段口径各自一致。smoke 重试压到 1 次（SAC_RELEASE_SMOKE_TRIES，用户显式
 * 设过则尊重）：status 能走到这里说明 MCP 三拍都通了，别为一口冒烟的 30×2s 重试干等一分钟。
 */
function runDoctorSelfcheck() {
  const script = statusDoctorScript()
  if (!existsSync(script)) return { rc: null, stdout: '', error: `doctor 跑不了：脚本不在 ${script}` }
  let res
  try {
    res = spawnSync(process.execPath, [script, '--skip-loop'], {
      encoding: 'utf8',
      timeout: STATUS_DOCTOR_TIMEOUT_MS,
      maxBuffer: 16 * 1024 * 1024,
      env: { ...process.env, SAC_RELEASE_SMOKE_TRIES: process.env.SAC_RELEASE_SMOKE_TRIES || '1' },
    })
  } catch (err) {
    return { rc: null, stdout: '', error: `doctor 跑不了：${err?.message ?? err}` }
  }
  if (res.error) {
    return { rc: null, stdout: res.stdout ?? '', error: `doctor 跑不了：进程起不来（${res.error.code ?? res.error.message}）` }
  }
  const stdout = res.stdout ?? ''
  if (res.status === null) {
    return { rc: -1, stdout, error: `doctor 超时被杀（> ${STATUS_DOCTOR_TIMEOUT_MS}ms）` }
  }
  if (parseDoctorOutput(stdout).items.length === 0) {
    const stderr = (res.stderr ?? '').trim().slice(0, 120)
    return { rc: res.status, stdout, error: `doctor 没吐出检查行（退出码 ${res.status}）${stderr ? `：${stderr}` : ''}` }
  }
  return { rc: res.status, stdout, error: null }
}

/** status 本地段的总编排（MCP 三拍全绿后才调 —— 连不上时保持既有错误路径）。 */
function readStatusLocalSources(now = Date.now()) {
  let dataDir = null
  let dataDirError = null
  try {
    dataDir = resolveRuntimePaths().dataDir
  } catch (err) {
    dataDirError = err?.message ?? String(err)
  }
  if (!dataDir) {
    const pathNote = `数据目录解析失败：${dataDirError}`
    return {
      dataDir,
      dataDirError,
      policy: null,
      policyPath: pathNote,
      records: [],
      lease: { state: 'absent' },
      leasePath: pathNote,
      usage: usageInWindow([], { now }),
      usageDir: pathNote,
    }
  }
  const { snapshot: policy, policyPath } = readPolicySnapshot(dataDir)
  const records = readRegistryRecords(dataDir)
  const { lease, leasePath } = readLeaseSnapshot(dataDir)
  const { events, usageDir } = readUsageEventsSince(dataDir, now - STATUS_USAGE_WINDOW_MS)
  return { dataDir, dataDirError, policy, policyPath, records, lease, leasePath, usage: usageInWindow(events, { now }), usageDir }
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

/**
 * status（W7 一屏完整版）：MCP 三调用与简版完全一致（driver_status + task_list
 * active/failed，顺序与形状不变 —— 既有用例钉死），其后追加本地段：systemd/部署 tag
 * （D10 describe 口径）、池位/泵租约（<dataDir> 文件）、L2 usage 近 24h（账目文件）、
 * 自检速览（spawn doctor --skip-loop）。连接拒绝等错误路径发生在 MCP 拍，行为不变。
 */
async function cmdStatus(argv) {
  const { flags } = parseCliArgs(argv, { flags: { ...RAW_FLAG, json: 'bool' } })
  const driverEnvelope = await callTool('stratix_driver_status', {})
  const activeEnvelope = await callTool('stratix_task_list', { view: 'active', limit: 100 })
  const failedEnvelope = await callTool('stratix_task_list', { view: 'failed', limit: 5 })

  // 本地段（只读；任何一段读不到都降级为人话行，不挡一屏 —— 自检 ❌ 不改变 exit 0 语义）
  const now = Date.now()
  const local = readStatusLocalSources(now)
  const describe = readServiceDescribe()
  const selfcheck = runDoctorSelfcheck()
  const shifts = shiftCountsOf(activeEnvelope.data?.tasks ?? [])
  const poolRows = poolRowsOf(local.policy, local.records)
  const doc = {
    driver: driverEnvelope.data,
    active: activeEnvelope.data,
    failed: failedEnvelope.data,
    service: {
      url: mcpUrl(),
      props: describe.props,
      systemdError: describe.systemdError,
      serviceName: describe.serviceName,
      tag: describe.tag,
      deployPath: describe.deployPath,
      deployMissing: describe.deployMissing,
    },
    dataDir: local.dataDir,
    ...(local.dataDirError ? { dataDirError: local.dataDirError } : {}),
    shifts: { ...shifts, truncated: Boolean(activeEnvelope.data?.next_cursor) },
    pools: {
      state: local.policy === null ? 'absent' : local.policy.degraded === true ? 'degraded' : 'ok',
      policyPath: local.policyPath,
      pools: poolRows,
      totalSlots: poolRows.reduce((acc, r) => acc + r.concurrency, 0),
    },
    pump: { ...local.lease, leasePath: local.leasePath },
    usage: {
      windowMs: STATUS_USAGE_WINDOW_MS,
      usageDir: local.usageDir,
      total: local.usage.total,
      latestAt: local.usage.latestAt,
      count: local.usage.summary.count,
      totalInput: local.usage.summary.totalInput,
      totalCached: local.usage.summary.totalCached,
      totalOutput: local.usage.summary.totalOutput,
      cachedRatio: local.usage.summary.cachedRatio,
    },
    selfcheck: { rc: selfcheck.rc, error: selfcheck.error, ...parseDoctorOutput(selfcheck.stdout) },
  }
  if (flags.raw || flags.json) {
    return printRawEnvelope({ ok: true, data: doc })
  }
  const lines = [
    ...renderServiceSection(doc.service),
    renderDrivers(doc.driver),
    ...renderShiftsSection(doc.active),
    ...renderPoolSection({ policy: local.policy, policyPath: local.policyPath, records: local.records, inFlight: shifts.running + shifts.awaitingApproval }),
    renderPumpLine({ lease: local.lease, leasePath: local.leasePath, now }),
    ...renderUsageSection({ usage: local.usage, usageDir: local.usageDir }),
    ...renderAlertsSection(doc.failed),
    ...renderSelfcheckSection({ rc: selfcheck.rc, stdout: selfcheck.stdout, error: selfcheck.error }),
  ]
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
  status [--raw] [--json]
        一屏：服务在线（systemd 属性 / 部署 tag，D10 describe 口径）+ 活跃驱动者 +
        在途班次 / 队列深度 + 池位 / 泵租约（<dataDir> 策略与租约文件）+
        L2 usage 近 24h + 最近失败 3 条 + doctor 七项自检速览（--skip-loop，只读不入队）。
        MCP 三调用之外全走本地文件，零模型调用；--json 同 --raw（机器可读合并信封）
  merge-train […]     转发 scripts/sac-merge-train.mjs（参数透传）
  doctor […]          转发 scripts/sac-doctor.mjs（D12 未合并时明确报错）

环境：
  STRATIX_MCP_URL          MCP 端点（缺省 http://127.0.0.1:7724/mcp）
  STRATIX_SESSION_FILE     会话文件路径（缺省 <cwd>/.stratix/session.json）
  STRATIX_MCP_TIMEOUT_MS   单次请求超时毫秒（缺省 30000）
  STRATIX_DATA_DIR         引擎数据目录（status 本地读数同源）
  STRATIX_STATUS_SYSTEMCTL systemctl 可执行文件（status；回落 SAC_RELEASE_SYSTEMCTL）
  STRATIX_STATUS_DEPLOY    部署检出（status；回落 SAC_RELEASE_DEPLOY）
  STRATIX_STATUS_DOCTOR    status 自检脚本路径（缺省 scripts/sac-doctor.mjs）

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

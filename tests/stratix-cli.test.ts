/**
 * Stratix 薄 CLI（scripts/stratix-cli.mjs，E13）用例。
 *
 * 跑法：起本地 mock MCP 端点（node:http），CLI 经 STRATIX_MCP_URL 指过去，
 * 逐命令断言：
 *   · 请求形状 —— initialize 握手 + tools/call 的工具名与入参逐字段核对；
 *   · session.json 往返 —— claim 存（0600），heartbeat / complete / fail 带出，成功后清；
 *   · 输出渲染 —— 人话与 --raw 两路；
 *   · 错误路径三连 —— 连接拒绝 / MCP isError / 缺参，另加 HTTP 401、JSON-RPC 错误、超时；
 *   · 转发 —— merge-train 参数透传、doctor 目标缺失的人话报错。
 * 不连真实引擎；不删既有用例、不 skip。
 */
import { spawn, spawnSync } from 'node:child_process'
import * as http from 'node:http'
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

const SCRIPT = path.resolve(__dirname, '..', 'scripts', 'stratix-cli.mjs')
const NODE = process.execPath

interface RunResult {
  rc: number
  stdout: string
  stderr: string
}

interface RpcBody {
  id?: number | null
  method?: string
  params?: { name?: string; arguments?: Record<string, unknown> }
}

interface RecordedRequest {
  url: string
  headers: http.IncomingHttpHeaders
  body: RpcBody
}

interface MockResponderResult {
  status?: number
  headers?: Record<string, string>
  body: unknown
}

type MockResponder = (req: { url: string; headers: http.IncomingHttpHeaders; body: RpcBody }) => MockResponderResult

interface MockMcp {
  url: string
  requests: RecordedRequest[]
  close: () => Promise<void>
}

function startMockMcp(responder: MockResponder): Promise<MockMcp> {
  const requests: RecordedRequest[] = []
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (c: Buffer) => chunks.push(c))
    req.on('end', () => {
      let body: RpcBody = {}
      try {
        body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as RpcBody
      } catch {
        body = {}
      }
      const record = { url: req.url ?? '', headers: req.headers, body }
      requests.push(record)
      const out = responder({ url: req.url ?? '', headers: req.headers, body })
      res.writeHead(out.status ?? 200, {
        'content-type': typeof out.body === 'string' ? 'text/event-stream' : 'application/json',
        ...(out.headers ?? {}),
      })
      res.end(typeof out.body === 'string' ? out.body : JSON.stringify(out.body))
    })
  })
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address()
      const port = typeof addr === 'object' && addr !== null ? addr.port : 0
      resolve({
        url: `http://127.0.0.1:${port}/mcp`,
        requests,
        close: () => new Promise<void>((done) => server.close(() => done())),
      })
    })
  })
}

// ---------------------------------------------------------------------------
// mock 信封工具（与引擎 envelope.ts 同形）
// ---------------------------------------------------------------------------

function okEnvelope(data: unknown): Record<string, unknown> {
  return { ok: true, data }
}

function errEnvelope(code: string, message: string, hint = '按工具描述改参数'): Record<string, unknown> {
  return { ok: false, error: { code, message, retryable: false, hint } }
}

function rpcResult(id: number | null | undefined, result: unknown): Record<string, unknown> {
  return { jsonrpc: '2.0', id: id ?? null, result }
}

function rpcError(id: number | null | undefined, code: number, message: string): Record<string, unknown> {
  return { jsonrpc: '2.0', id: id ?? null, error: { code, message } }
}

function sse(obj: unknown): string {
  return `event: message\ndata: ${JSON.stringify(obj)}\n\n`
}

type ToolResponse =
  | Record<string, unknown>
  | Array<Record<string, unknown>>
  | ((args: Record<string, unknown>) => Record<string, unknown>)

/**
 * 夹具即数据：没带 ok 字段的裸 data 自动包成成功信封（引擎 envelope.ts 的 {ok,data} 同形）；
 * 已是信封的（errEnvelope 等）原样透出。
 */
function asEnvelope(v: Record<string, unknown> | Array<Record<string, unknown>>): Record<string, unknown> {
  if (!Array.isArray(v) && typeof v === 'object' && v !== null && typeof (v as Record<string, unknown>).ok === 'boolean') {
    return v
  }
  return okEnvelope(v)
}

/** 缺省 mock：initialize 回握手 + 会话头；tools/call 按工具名查表回信封。 */
function defaultResponder(tools: Record<string, ToolResponse>): MockResponder {
  return ({ body }) => {
    if (body.method === 'initialize') {
      return {
        headers: { 'mcp-session-id': 'mock-session-1' },
        body: rpcResult(body.id, {
          protocolVersion: '2024-11-05',
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: 'mock-stratix', version: '0.1.0' },
        }),
      }
    }
    if (body.method === 'tools/call') {
      const tool = body.params?.name ?? ''
      const make = tools[tool]
      if (make === undefined) {
        return {
          body: rpcResult(body.id, {
            content: [{ type: 'text', text: JSON.stringify(errEnvelope('invalid_arguments', `mock 未配置工具 ${tool}`)) }],
            isError: true,
            structuredContent: errEnvelope('invalid_arguments', `mock 未配置工具 ${tool}`),
          }),
        }
      }
      const envelope = asEnvelope(typeof make === 'function' ? make(body.params?.arguments ?? {}) : make)
      return {
        body: rpcResult(body.id, {
          content: [{ type: 'text', text: JSON.stringify(envelope) }],
          structuredContent: envelope,
        }),
      }
    }
    return { status: 404, body: 'not found' }
  }
}

// ---------------------------------------------------------------------------
// 认领回执夹具（与 PullClaimReceipt 同形：snake_case 线上名）
// ---------------------------------------------------------------------------

const RECEIPT: Record<string, unknown> = {
  task_id: 'task_e13_test_1',
  identity: 'driver-fallback',
  worker_id: 'stratix-cli',
  workspace: { path: '/tmp/e13-worktree', branch: 'stratix/task_e13_test_1', baseCommit: 'abc1234def5678' },
  spec: { text: 'E13 测试合同：十命令薄 CLI，HTTP MCP 唯一后端。', version: 1 },
  delivery: { allowedPaths: ['reports/'], verificationCommands: ['echo ok'] },
  verification_commands: ['echo ok'],
  scope_token: 'st_e13token_abcd1234567890xyzq',
  claim_epoch: 1,
  lease_until: Date.now() + 900_000,
}

const CANDIDATES: Record<string, unknown> = {
  claim: false,
  candidates: [
    { task_id: 'task_e13_c1', title: '写薄 CLI 报告', kind: 'docs', priority: 'P1', waitingMs: 65_000 },
  ],
  excluded: [{ task_id: 'task_e13_x1', reason: 'dependency_unmet' }],
  returned: 1,
  total: 2,
  truncated: true,
}

const HEARTBEAT_RESULT: Record<string, unknown> = {
  task_id: RECEIPT.task_id,
  status: 'running',
  claim_epoch: 1,
  lease_until: Date.now() + 1_800_000,
  lease_ms: 900_000,
}

const COMPLETE_RESULT: Record<string, unknown> = {
  task_id: RECEIPT.task_id,
  status: 'completed',
  stage: 'delivered',
  commit: 'deadbee',
  claim_epoch: 1,
  identity: 'driver-fallback',
}

const FAIL_RESULT: Record<string, unknown> = {
  task_id: RECEIPT.task_id,
  status: 'failed',
  stage: 'failed',
  claim_epoch: 1,
  identity: 'driver-fallback',
}

const TASK_PAGE: Record<string, unknown> = {
  tasks: [
    {
      taskId: 'task_e13_c1',
      characterId: 'pool:unclaimed',
      instanceId: 'wsp_sandbox',
      driver: 'external:xunji',
      status: 'queued',
      failureCode: null,
      goalTitle: '写薄 CLI 报告',
    },
  ],
  next_cursor: null,
}

const DRIVER_ROWS: Array<Record<string, unknown>> = [
  { instance_id: 'wsp_sandbox', driver: 'external:xunji', updated_at: 1796504337400, external: true },
]

// ---------------------------------------------------------------------------
// CLI 执行助手
// ---------------------------------------------------------------------------

let workDir = ''

function sessionPath(): string {
  return path.join(workDir, 'session.json')
}

function readSessionFile(): Record<string, unknown> {
  return JSON.parse(readFileSync(sessionPath(), 'utf8')) as Record<string, unknown>
}

/**
 * 跑一次 CLI。为什么用异步 spawn 而不是 spawnSync：mock MCP 端点就跑在 jest
 * 同一个进程里 —— spawnSync 会阻塞事件循环，mock 的请求处理器永远轮不到执行，
 * CLI 只能干等 30s 超时（第一批用例全红的根因，见 2026-12-11 E13 报告 §偏差）。
 */
function runCli(args: string[], opts: { cwd?: string; env?: Record<string, string> } = {}): Promise<RunResult> {
  return new Promise((resolve) => {
    const child = spawn(NODE, [SCRIPT, ...args], {
      cwd: opts.cwd ?? workDir,
      env: {
        ...process.env,
        STRATIX_SESSION_FILE: sessionPath(),
        ...(opts.env ?? {}),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    child.stdout?.on('data', (c: Buffer) => {
      stdout += c.toString('utf8')
    })
    child.stderr?.on('data', (c: Buffer) => {
      stderr += c.toString('utf8')
    })
    const killer = setTimeout(() => child.kill('SIGKILL'), 15000)
    child.on('close', (code) => {
      clearTimeout(killer)
      resolve({ rc: code ?? 1, stdout, stderr })
    })
  })
}

/** 经 node ESM 子进程调真模块的纯函数（jest CJS 不能直接 import .mjs，同 sac-release 口径）。 */
function callPure(fn: string, args: unknown[]): { ok: boolean; value?: unknown; error?: string } {
  const script = `
import * as mod from ${JSON.stringify(SCRIPT)};
const args = JSON.parse(process.argv[1]);
try {
  process.stdout.write(JSON.stringify({ ok: true, value: mod[${JSON.stringify(fn)}](...args) }));
} catch (e) {
  process.stdout.write(JSON.stringify({ ok: false, error: String((e && e.message) || e) }));
}
`
  const res = spawnSync(NODE, ['--input-type=module', '-e', script, JSON.stringify(args)], {
    cwd: __dirname,
    encoding: 'utf8',
  })
  expect(res.status).toBe(0)
  return JSON.parse(res.stdout ?? '{}') as { ok: boolean; value?: unknown; error?: string }
}

beforeEach(() => {
  workDir = mkdtempSync(path.join(tmpdir(), 'stratix-cli-e13-'))
})

afterEach(() => {
  rmSync(workDir, { recursive: true, force: true })
})

// ---------------------------------------------------------------------------
// worker 四拍：请求形状 + session 往返
// ---------------------------------------------------------------------------

describe('ready（候选列表）', () => {
  test('默认：initialize 握手在前，tools/call 形状 = claim:false + 自报 worker_id，候选人性化打印', async () => {
    const mock = await startMockMcp(defaultResponder({ stratix_task_claim: CANDIDATES }))
    try {
      const res = await runCli(['ready', '--raw'], { env: { STRATIX_MCP_URL: mock.url } })
      expect(res.rc).toBe(0)
      expect(mock.requests).toHaveLength(2)
      const [init, call] = mock.requests
      expect(init.body.method).toBe('initialize')
      expect((init.body.params as Record<string, unknown>).protocolVersion).toBe('2024-11-05')
      expect(((init.body.params as Record<string, unknown>).clientInfo as Record<string, unknown>).name).toBe('stratix-cli')
      expect(call.body.method).toBe('tools/call')
      expect(call.body.params?.name).toBe('stratix_task_claim')
      expect(call.body.params?.arguments).toEqual({ claim: false, worker_id: 'stratix-cli' })
      // 握手拿到的会话头要带到后续调用上
      expect(call.headers['mcp-session-id']).toBe('mock-session-1')
      // --raw 原样透出统一信封
      expect(JSON.parse(res.stdout)).toEqual({ ok: true, data: CANDIDATES })
    } finally {
      await mock.close()
    }
  })

  test('人性化输出：候选行 + 排除原因 + 下一步', async () => {
    const mock = await startMockMcp(defaultResponder({ stratix_task_claim: CANDIDATES }))
    try {
      const res = await runCli(['ready'], { env: { STRATIX_MCP_URL: mock.url } })
      expect(res.rc).toBe(0)
      expect(res.stdout).toContain('待领候选 1 条')
      expect(res.stdout).toContain('task_e13_c1 [docs/P1] 写薄 CLI 报告')
      expect(res.stdout).toContain('task_e13_x1（dependency_unmet）')
      expect(res.stdout).toContain('stratix claim')
    } finally {
      await mock.close()
    }
  })

  test('--limit 与 --worker-id / --ticket 透传；--limit 出界客户端先拒', async () => {
    const mock = await startMockMcp(
      defaultResponder({ stratix_task_claim: () => CANDIDATES }),
    )
    try {
      let res = await runCli(['ready', '--limit', '2', '--worker-id', 'w1'], { env: { STRATIX_MCP_URL: mock.url } })
      expect(res.rc).toBe(0)
      // 每次进程调用都有握手：第 n 次 CLI 调用的 tools/call 落在 requests[2n-1]
      expect(mock.requests[1].body.params?.arguments).toEqual({ claim: false, worker_id: 'w1', limit: 2 })

      res = await runCli(['ready', '--ticket', 'tk1'], { env: { STRATIX_MCP_URL: mock.url } })
      expect(res.rc).toBe(0)
      expect(mock.requests[3].body.params?.arguments).toEqual({ claim: false, wake_ticket: 'tk1' })

      res = await runCli(['ready', '--limit=0'], { env: { STRATIX_MCP_URL: mock.url } })
      expect(res.rc).toBe(1)
      expect(res.stderr).toContain('1–3')
      // 出界在客户端就死了：没有第三次 HTTP 调用
      expect(mock.requests).toHaveLength(4)
    } finally {
      await mock.close()
    }
  })
})

describe('claim（认领 → session.json）', () => {
  test('请求形状 + 回执落盘（关键字段 / 0600 权限）+ SPEC 全文与脱敏令牌打印', async () => {
    const mock = await startMockMcp(defaultResponder({ stratix_task_claim: RECEIPT }))
    try {
      const res = await runCli(['claim', '--worker-id', 'w1'], { env: { STRATIX_MCP_URL: mock.url } })
      expect(res.rc).toBe(0)
      expect(mock.requests[1].body.params?.name).toBe('stratix_task_claim')
      expect(mock.requests[1].body.params?.arguments).toEqual({ claim: true, worker_id: 'w1' })

      expect(existsSync(sessionPath())).toBe(true)
      const session = readSessionFile()
      expect(session.task_id).toBe(RECEIPT.task_id)
      expect(session.scope_token).toBe(RECEIPT.scope_token)
      expect(session.claim_epoch).toBe(1)
      // worker_id 存的是回执里的（服务端认定的身份），不是 CLI 入参
      expect(session.worker_id).toBe(RECEIPT.worker_id)
      expect(session.workspace).toEqual(RECEIPT.workspace)
      expect(session.lease_until).toBe(RECEIPT.lease_until)
      expect(typeof session.claimed_at).toBe('string')
      expect((statSync(sessionPath()).mode & 0o777)).toBe(0o600)

      expect(res.stdout).toContain('已认领 task_e13_test_1')
      expect(res.stdout).toContain('E13 测试合同：十命令薄 CLI')
      expect(res.stdout).not.toContain(RECEIPT.scope_token as string)
      expect(res.stdout).toContain('…')
    } finally {
      await mock.close()
    }
  })

  test('带票认领：arguments 用 wake_ticket 且不带 worker_id，票进会话', async () => {
    const mock = await startMockMcp(defaultResponder({ stratix_task_claim: RECEIPT }))
    try {
      const res = await runCli(['claim', '--ticket', 'wt_e13'], { env: { STRATIX_MCP_URL: mock.url } })
      expect(res.rc).toBe(0)
      expect(mock.requests[1].body.params?.arguments).toEqual({ claim: true, wake_ticket: 'wt_e13' })
      expect(readSessionFile().wake_ticket).toBe('wt_e13')
    } finally {
      await mock.close()
    }
  })

  test('claim 被拒（no_claimable_task）：exit 1 + 人话，不写会话', async () => {
    const mock = await startMockMcp(
      defaultResponder({
        stratix_task_claim: errEnvelope('no_claimable_task', '当前没有排队的拉取式任务', '等入队后再认领'),
      }),
    )
    try {
      const res = await runCli(['claim'], { env: { STRATIX_MCP_URL: mock.url } })
      expect(res.rc).toBe(1)
      expect(res.stderr).toContain('no_claimable_task')
      expect(res.stderr).toContain('等入队后再认领')
      expect(existsSync(sessionPath())).toBe(false)
    } finally {
      await mock.close()
    }
  })
})

describe('heartbeat / complete / fail（读会话带出令牌）', () => {
  test('heartbeat：带 task_id + scope_token，成功后刷新会话里的租约', async () => {
    const mock = await startMockMcp(defaultResponder({ stratix_task_claim: RECEIPT, stratix_task_heartbeat: HEARTBEAT_RESULT }))
    try {
      expect((await runCli(['claim'], { env: { STRATIX_MCP_URL: mock.url } })).rc).toBe(0)
      const res = await runCli(['heartbeat'], { env: { STRATIX_MCP_URL: mock.url } })
      expect(res.rc).toBe(0)
      expect(mock.requests[3].body.params?.name).toBe('stratix_task_heartbeat')
      expect(mock.requests[3].body.params?.arguments).toEqual({ task_id: RECEIPT.task_id, scope_token: RECEIPT.scope_token })
      expect(readSessionFile().lease_until).toBe(HEARTBEAT_RESULT.lease_until)
      expect(res.stdout).toContain('已续租 task_e13_test_1')
    } finally {
      await mock.close()
    }
  })

  test('heartbeat：无会话 → exit 1 人话指路', async () => {
    const mock = await startMockMcp(defaultResponder({}))
    try {
      const res = await runCli(['heartbeat'], { env: { STRATIX_MCP_URL: mock.url } })
      expect(res.rc).toBe(1)
      expect(res.stderr).toContain('没有在办会话')
      expect(res.stderr).toContain('stratix claim')
    } finally {
      await mock.close()
    }
  })

  test('complete：带 summary + 会话身份四件，成功后清会话', async () => {
    const mock = await startMockMcp(defaultResponder({ stratix_task_claim: RECEIPT, stratix_task_complete: COMPLETE_RESULT }))
    try {
      expect((await runCli(['claim'], { env: { STRATIX_MCP_URL: mock.url } })).rc).toBe(0)
      const res = await runCli(['complete', '--summary', '十命令落地，mock 全绿'], { env: { STRATIX_MCP_URL: mock.url } })
      expect(res.rc).toBe(0)
      expect(mock.requests[3].body.params?.name).toBe('stratix_task_complete')
      expect(mock.requests[3].body.params?.arguments).toEqual({
        task_id: RECEIPT.task_id,
        summary: '十命令落地，mock 全绿',
        worker_id: RECEIPT.worker_id,
        claim_epoch: 1,
        scope_token: RECEIPT.scope_token,
      })
      expect(existsSync(sessionPath())).toBe(false)
      expect(res.stdout).toContain('已交付 task_e13_test_1，status=completed，stage=delivered，commit=deadbee')
      expect(res.stdout).toContain('会话已关闭')
    } finally {
      await mock.close()
    }
  })

  test('complete：带票会话用 wake_ticket 鉴权（不带 worker_id），--commit 透传', async () => {
    const mock = await startMockMcp(defaultResponder({ stratix_task_complete: COMPLETE_RESULT }))
    try {
      writeFileSync(
        sessionPath(),
        JSON.stringify({
          version: 1,
          task_id: 'task_e13_tk',
          wake_ticket: 'wt_9',
          worker_id: 'pump-worker',
          scope_token: null,
          claim_epoch: 2,
          workspace: null,
          lease_until: 0,
          claimed_at: '2026-12-11T00:00:00.000Z',
        }),
      )
      const res = await runCli(['complete', '--summary', 's', '--commit', 'abc123'], { env: { STRATIX_MCP_URL: mock.url } })
      expect(res.rc).toBe(0)
      expect(mock.requests[1].body.params?.arguments).toEqual({
        task_id: 'task_e13_tk',
        summary: 's',
        wake_ticket: 'wt_9',
        claim_epoch: 2,
        commit: 'abc123',
      })
    } finally {
      await mock.close()
    }
  })

  test('complete：缺 --summary → exit 1 用法提示；无 scope_token 的会话只带 task_id 心跳', async () => {
    const mock = await startMockMcp(
      defaultResponder({
        stratix_task_heartbeat: { task_id: 'task_ns', status: 'running', claim_epoch: 1, lease_until: 1797000000000, lease_ms: 900_000 },
      }),
    )
    try {
      let res = await runCli(['complete'], { env: { STRATIX_MCP_URL: mock.url } })
      expect(res.rc).toBe(1)
      expect(res.stderr).toContain('--summary')

      writeFileSync(
        sessionPath(),
        JSON.stringify({ version: 1, task_id: 'task_ns', scope_token: null, claim_epoch: null, worker_id: null, wake_ticket: null, workspace: null, lease_until: 0, claimed_at: '' }),
      )
      res = await runCli(['heartbeat'], { env: { STRATIX_MCP_URL: mock.url } })
      expect(res.rc).toBe(0)
      expect(mock.requests[1].body.params?.arguments).toEqual({ task_id: 'task_ns' })
    } finally {
      await mock.close()
    }
  })

  test('fail：reason_code 枚举校验 + detail 透传 + 成功后清会话', async () => {
    const mock = await startMockMcp(defaultResponder({ stratix_task_claim: RECEIPT, stratix_task_fail: FAIL_RESULT }))
    try {
      expect((await runCli(['claim'], { env: { STRATIX_MCP_URL: mock.url } })).rc).toBe(0)
      const res = await runCli(['fail', '--reason', 'environment', '--detail', 'bwrap 起不来'], { env: { STRATIX_MCP_URL: mock.url } })
      expect(res.rc).toBe(0)
      expect(mock.requests[3].body.params?.arguments).toEqual({
        task_id: RECEIPT.task_id,
        reason_code: 'environment',
        detail: 'bwrap 起不来',
        worker_id: RECEIPT.worker_id,
        claim_epoch: 1,
        scope_token: RECEIPT.scope_token,
      })
      expect(existsSync(sessionPath())).toBe(false)
      expect(res.stdout).toContain('已报失败 task_e13_test_1')
    } finally {
      await mock.close()
    }
  })

  test('fail：缺 --reason / --detail / 码不在枚举 → exit 1 且报可选码', async () => {
    const mock = await startMockMcp(defaultResponder({}))
    try {
      writeFileSync(
        sessionPath(),
        JSON.stringify({ version: 1, task_id: 'task_f', scope_token: null, claim_epoch: null, worker_id: 'w', wake_ticket: null, workspace: null, lease_until: 0, claimed_at: '' }),
      )
      let res = await runCli(['fail', '--detail', 'd'], { env: { STRATIX_MCP_URL: mock.url } })
      expect(res.rc).toBe(1)
      expect(res.stderr).toContain('--reason')
      expect(res.stderr).toContain('spec_unclear')

      res = await runCli(['fail', '--reason', 'nonsense', '--detail', 'd'], { env: { STRATIX_MCP_URL: mock.url } })
      expect(res.rc).toBe(1)
      expect(res.stderr).toContain('out_of_scope_blocked')

      res = await runCli(['fail', '--reason', 'other'], { env: { STRATIX_MCP_URL: mock.url } })
      expect(res.rc).toBe(1)
      expect(res.stderr).toContain('--detail')
    } finally {
      await mock.close()
    }
  })
})

// ---------------------------------------------------------------------------
// 救场三件
// ---------------------------------------------------------------------------

describe('task list / show / reset', () => {
  test('task list：--phase 映射到 view，人性化行读 camelCase 字段，--raw 出信封', async () => {
    const mock = await startMockMcp(defaultResponder({ stratix_task_list: TASK_PAGE }))
    try {
      let res = await runCli(['task', 'list'], { env: { STRATIX_MCP_URL: mock.url } })
      expect(res.rc).toBe(0)
      expect(mock.requests[1].body.params?.arguments).toEqual({ view: 'active' })
      expect(res.stdout).toContain('task_e13_c1 [queued] 写薄 CLI 报告')

      res = await runCli(['task', 'list', '--phase', 'done', '--raw'], { env: { STRATIX_MCP_URL: mock.url } })
      expect(res.rc).toBe(0)
      expect(mock.requests[3].body.params?.arguments).toEqual({ view: 'done' })
      expect(JSON.parse(res.stdout)).toEqual({ ok: true, data: TASK_PAGE })

      res = await runCli(['task', 'list', '--phase', 'bogus'], { env: { STRATIX_MCP_URL: mock.url } })
      expect(res.rc).toBe(1)
      expect(res.stderr).toContain('active / done / failed')
    } finally {
      await mock.close()
    }
  })

  test('task show：<task_id> 直传 stratix_task_status；缺 id → exit 1', async () => {
    const mock = await startMockMcp(
      defaultResponder({
        stratix_task_status: {
          taskId: 'task_e13_c1',
          status: 'queued',
          output: '排队中',
        },
      }),
    )
    try {
      let res = await runCli(['task', 'show', 'task_e13_c1'], { env: { STRATIX_MCP_URL: mock.url } })
      expect(res.rc).toBe(0)
      expect(mock.requests[1].body.params?.arguments).toEqual({ task_id: 'task_e13_c1' })
      expect(res.stdout).toContain('任务 task_e13_c1')
      expect(res.stdout).toContain('状态：queued')
      expect(res.stdout).toContain('排队中')

      res = await runCli(['task', 'show'], { env: { STRATIX_MCP_URL: mock.url } })
      expect(res.rc).toBe(1)
      expect(res.stderr).toContain('task show')
    } finally {
      await mock.close()
    }
  })

  test('task reset cancelled：走 stratix_task_cancel', async () => {
    const mock = await startMockMcp(
      defaultResponder({
        stratix_task_cancel: { task_id: 'task_e13_c1', status: 'cancelled', idempotent: false },
      }),
    )
    try {
      const res = await runCli(['task', 'reset', 'task_e13_c1', 'cancelled', '--detail', '派错了'], { env: { STRATIX_MCP_URL: mock.url } })
      expect(res.rc).toBe(0)
      expect(mock.requests[1].body.params?.name).toBe('stratix_task_cancel')
      expect(mock.requests[1].body.params?.arguments).toEqual({ task_id: 'task_e13_c1', reason: '派错了' })
      expect(res.stdout).toContain('已取消 task_e13_c1')
    } finally {
      await mock.close()
    }
  })

  test('task reset failed：无会话 → 受控停止（cancel）；会话对上 → stratix_task_fail（缺省 other）+ 清会话', async () => {
    const mock = await startMockMcp(
      defaultResponder({
        stratix_task_cancel: { task_id: 'task_other', status: 'failed', idempotent: false },
        stratix_task_fail: FAIL_RESULT,
      }),
    )
    try {
      let res = await runCli(['task', 'reset', 'task_other', 'failed'], { env: { STRATIX_MCP_URL: mock.url } })
      expect(res.rc).toBe(0)
      expect(mock.requests[1].body.params?.name).toBe('stratix_task_cancel')
      expect(mock.requests[1].body.params?.arguments).toEqual({ task_id: 'task_other', reason: expect.stringContaining('stratix task reset') })

      writeFileSync(
        sessionPath(),
        JSON.stringify({ version: 1, task_id: 'task_mine', scope_token: 'st_x', claim_epoch: 1, worker_id: 'w', wake_ticket: null, workspace: null, lease_until: 0, claimed_at: '' }),
      )
      res = await runCli(['task', 'reset', 'task_mine', 'failed'], { env: { STRATIX_MCP_URL: mock.url } })
      expect(res.rc).toBe(0)
      expect(mock.requests[3].body.params?.name).toBe('stratix_task_fail')
      expect(mock.requests[3].body.params?.arguments).toEqual({
        task_id: 'task_mine',
        reason_code: 'other',
        detail: expect.stringContaining('救场收尾'),
        worker_id: 'w',
        claim_epoch: 1,
        scope_token: 'st_x',
      })
      expect(existsSync(sessionPath())).toBe(false)

      res = await runCli(['task', 'reset', 'task_mine', 'queued'], { env: { STRATIX_MCP_URL: mock.url } })
      expect(res.rc).toBe(1)
      expect(res.stderr).toContain('cancelled / failed')
    } finally {
      await mock.close()
    }
  })

  test('task 子命令名错误 → exit 1', async () => {
    const mock = await startMockMcp(defaultResponder({}))
    try {
      const res = await runCli(['task', 'purge'], { env: { STRATIX_MCP_URL: mock.url } })
      expect(res.rc).toBe(1)
      expect(res.stderr).toContain('list / show / reset')
    } finally {
      await mock.close()
    }
  })
})

// ---------------------------------------------------------------------------
// status（一屏三调用）
// ---------------------------------------------------------------------------

describe('status（运维一屏）', () => {
  test('三调用：driver_status + task_list(active) + task_list(failed)，输出含在线/驱动者/条数', async () => {
    const mock = await startMockMcp(
      defaultResponder({
        stratix_driver_status: DRIVER_ROWS,
        stratix_task_list: TASK_PAGE,
      }),
    )
    try {
      const res = await runCli(['status'], { env: { STRATIX_MCP_URL: mock.url } })
      expect(res.rc).toBe(0)
      const calls = mock.requests.slice(1).map((r) => [r.body.params?.name, (r.body.params?.arguments as Record<string, unknown>)?.view])
      expect(calls).toEqual([
        ['stratix_driver_status', undefined],
        ['stratix_task_list', 'active'],
        ['stratix_task_list', 'failed'],
      ])
      expect(res.stdout).toContain(`服务：在线（${mock.url}）`)
      expect(res.stdout).toContain('wsp_sandbox → external:xunji（外部编排）')
      expect(res.stdout).toContain('在办任务（view=active）：1 条')
      expect(res.stdout).toContain('最近失败（近 5 条）：1 条')
    } finally {
      await mock.close()
    }
  })

  test('status --raw：三份 data 合成一个 JSON', async () => {
    const mock = await startMockMcp(
      defaultResponder({ stratix_driver_status: DRIVER_ROWS, stratix_task_list: TASK_PAGE }),
    )
    try {
      const res = await runCli(['status', '--raw'], { env: { STRATIX_MCP_URL: mock.url } })
      expect(res.rc).toBe(0)
      const parsed = JSON.parse(res.stdout) as { ok: boolean; data: Record<string, unknown> }
      expect(parsed.ok).toBe(true)
      expect(parsed.data.driver).toEqual(DRIVER_ROWS)
      expect(parsed.data.active).toEqual(TASK_PAGE)
      expect(parsed.data.failed).toEqual(TASK_PAGE)
    } finally {
      await mock.close()
    }
  })
})

// ---------------------------------------------------------------------------
// 错误路径（连接拒绝 / 401 / isError / JSON-RPC 错误 / 超时 / SSE 兼容）
// ---------------------------------------------------------------------------

describe('错误路径', () => {
  test('连接拒绝 → exit 1 人话指路（带真实 errno）', async () => {
    // 先开再关一个端口：保证这是个真的没有监听、connect 必吃 RST 的端口
    const victim = http.createServer()
    await new Promise<void>((resolve) => victim.listen(0, '127.0.0.1', resolve))
    const addr = victim.address()
    const port = typeof addr === 'object' && addr !== null ? addr.port : 0
    await new Promise<void>((resolve) => victim.close(() => resolve()))
    const res = await runCli(['status'], { env: { STRATIX_MCP_URL: `http://127.0.0.1:${port}/mcp` } })
    expect(res.rc).toBe(1)
    expect(res.stderr).toContain('连不上 MCP 端点')
    expect(res.stderr).toContain('ECONNREFUSED')
    expect(res.stderr).toContain('STRATIX_MCP_URL')
  })

  test('HTTP 401 → exit 1 鉴权人话', async () => {
    const mock = await startMockMcp(() => ({ status: 401, body: 'unauthorized' }))
    try {
      const res = await runCli(['ready'], { env: { STRATIX_MCP_URL: mock.url } })
      expect(res.rc).toBe(1)
      expect(res.stderr).toContain('HTTP 401')
      expect(res.stderr).toContain('鉴权')
    } finally {
      await mock.close()
    }
  })

  test('HTTP 500 → exit 1', async () => {
    const mock = await startMockMcp(() => ({ status: 500, body: 'boom' }))
    try {
      const res = await runCli(['ready'], { env: { STRATIX_MCP_URL: mock.url } })
      expect(res.rc).toBe(1)
      expect(res.stderr).toContain('HTTP 500')
    } finally {
      await mock.close()
    }
  })

  test('MCP isError 信封 → exit 1，码 + 文案 + 下一步都在', async () => {
    const mock = await startMockMcp(
      defaultResponder({
        stratix_task_claim: errEnvelope('claim_conflict', '票面的任务已被别人领走', '改用 details.next_candidate 重新认领'),
      }),
    )
    try {
      const res = await runCli(['claim'], { env: { STRATIX_MCP_URL: mock.url } })
      expect(res.rc).toBe(1)
      expect(res.stderr).toContain('claim_conflict')
      expect(res.stderr).toContain('已被别人领走')
      expect(res.stderr).toContain('下一步')
    } finally {
      await mock.close()
    }
  })

  test('JSON-RPC 协议错误 → exit 1', async () => {
    const mock = await startMockMcp(({ body }) => ({ body: rpcError(body.id, -32601, 'method not found') }))
    try {
      const res = await runCli(['ready'], { env: { STRATIX_MCP_URL: mock.url } })
      expect(res.rc).toBe(1)
      expect(res.stderr).toContain('MCP 协议错误')
      expect(res.stderr).toContain('-32601')
    } finally {
      await mock.close()
    }
  })

  test('SSE 响应体（data: 行）与 JSON 一样能解析', async () => {
    const mock = await startMockMcp((req) => {
      if (req.body.method === 'initialize') {
        return { body: sse(rpcResult(req.body.id, { protocolVersion: '2024-11-05', capabilities: {}, serverInfo: { name: 's', version: '0' } })) }
      }
      return { body: sse(rpcResult(req.body.id, { content: [], structuredContent: okEnvelope(CANDIDATES) })) }
    })
    try {
      const res = await runCli(['ready'], { env: { STRATIX_MCP_URL: mock.url } })
      expect(res.rc).toBe(0)
      expect(res.stdout).toContain('task_e13_c1')
    } finally {
      await mock.close()
    }
  })

  test('请求超时 → exit 1 人话（STRATIX_MCP_TIMEOUT_MS 生效）', async () => {
    const server = http.createServer(() => {
      /* 故意不响应 */
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const addr = server.address()
    const port = typeof addr === 'object' && addr !== null ? addr.port : 0
    try {
      const res = await runCli(['ready'], {
        env: { STRATIX_MCP_URL: `http://127.0.0.1:${port}/mcp`, STRATIX_MCP_TIMEOUT_MS: '300' },
      })
      expect(res.rc).toBe(1)
      expect(res.stderr).toContain('超时')
    } finally {
      server.close()
    }
  })
})

// ---------------------------------------------------------------------------
// 转发（merge-train / doctor）
// ---------------------------------------------------------------------------

describe('转发', () => {
  test('merge-train：参数透传到 scripts/sac-merge-train.mjs（缺必填参数回它自己的 rc=2 用法）', async () => {
    const res = await runCli(['merge-train'])
    expect(res.rc).toBe(2)
    expect(res.stderr).toContain('缺 --repo')
    expect(res.stderr).toContain('用法')
  })

  test('merge-train：未知参数也原样到达目标脚本', async () => {
    const res = await runCli(['merge-train', '--e13-bogus'])
    expect(res.stderr + res.stdout).toContain('--e13-bogus')
  })

  test('doctor：转发目标存在（D12 已合入）；forward 的缺失分支条件成立', () => {
    // D12 合入后 sac-doctor.mjs 在场 ⇒ doctor 转发目标存在（不再走「缺失 → die」分支）。
    expect(existsSync(callPure('resolveForwardTarget', ['sac-doctor.mjs']) as unknown as string)).toBe(true)
    // forward 的分支条件（existsSync）对不存在的目标返回 false——die 分支的条件语义保持。
    expect(existsSync(callPure('resolveForwardTarget', ['sac-no-such-doctor.mjs']) as unknown as string)).toBe(false)
  })

  test('resolveForwardTarget 解析到 scripts/ 目录', () => {
    const res = callPure('resolveForwardTarget', ['sac-merge-train.mjs']) as { ok: boolean; value: string }
    expect(res.ok).toBe(true)
    expect(res.value).toBe(path.resolve(__dirname, '..', 'scripts', 'sac-merge-train.mjs'))
  })
})

// ---------------------------------------------------------------------------
// 纯函数
// ---------------------------------------------------------------------------

describe('纯函数', () => {
  test('parseCliArgs：--flag 值 / --flag=值 / bool / bool=false / positionals', () => {
    const spec = { flags: { raw: 'bool', limit: 'int', summary: 'string' }, flagRanges: { limit: [1, 3] } } as const
    const res = callPure('parseCliArgs', [['--raw', '--limit=2', '--summary', 'hello world', 'task_1', 'done'], spec]) as {
      ok: boolean
      value?: { flags: Record<string, unknown>; positionals: string[] }
    }
    expect(res.ok).toBe(true)
    expect(res.value?.flags).toEqual({ raw: true, limit: 2, summary: 'hello world' })
    expect(res.value?.positionals).toEqual(['task_1', 'done'])
  })

  test('parseCliArgs：未知 flag / 缺值 / 非整数 / 越界都拒', () => {
    const spec = { flags: { limit: 'int', summary: 'string' }, flagRanges: { limit: [1, 3] } } as const
    const unknown = callPure('parseCliArgs', [['--bogus'], spec]) as { ok: boolean; error?: string }
    expect(unknown.ok).toBe(false)
    expect(unknown.error).toContain('--bogus')

    const missing = callPure('parseCliArgs', [['--summary'], spec]) as { ok: boolean; error?: string }
    expect(missing.ok).toBe(false)
    expect(missing.error).toContain('需要一个值')

    const notInt = callPure('parseCliArgs', [['--limit', '1.5'], spec]) as { ok: boolean; error?: string }
    expect(notInt.ok).toBe(false)
    expect(notInt.error).toContain('整数')

    const outOfRange = callPure('parseCliArgs', [['--limit', '9'], spec]) as { ok: boolean; error?: string }
    expect(outOfRange.ok).toBe(false)
    expect(outOfRange.error).toContain('1–3')
  })

  test('maskToken：露头 6 尾 4；短串与空值不炸', () => {
    const mask = callPure('maskToken', ['st_e13token_abcd1234567890xyzq']) as { ok: boolean; value: string }
    expect(mask.value).toBe('st_e13…xyzq')
    const short = callPure('maskToken', ['st_short']) as { ok: boolean; value: string }
    expect(short.value).not.toBe('st_short')
    expect(short.value).toContain('st_s')
    const empty = callPure('maskToken', ['']) as { ok: boolean; value: string }
    expect(empty.value).toBe('')
  })

  test('formatLeaseUntil：毫秒 → 本地可读时间；非法值给「未知」', () => {
    const ok = callPure('formatLeaseUntil', [1797000000000]) as { ok: boolean; value: string }
    expect(ok.ok).toBe(true)
    expect(ok.value).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/)
    const bad = callPure('formatLeaseUntil', [0]) as { ok: boolean; value: string }
    expect(bad.value).toBe('未知')
  })

  test('buildSessionFromReceipt：带票 / 不带票两形，凭据字段原样', () => {
    const withTicket = callPure('buildSessionFromReceipt', [
      { task_id: 't1', scope_token: 'st_x', claim_epoch: 3, workspace: null, lease_until: 5, identity: 'wake_ticket', worker_id: 'w' },
      { wakeTicket: 'wt1', claimedAt: '2026-12-11T00:00:00.000Z' },
    ]) as { ok: boolean; value: Record<string, unknown> }
    expect(withTicket.value).toEqual({
      version: 1,
      task_id: 't1',
      identity: 'wake_ticket',
      worker_id: 'w',
      wake_ticket: 'wt1',
      scope_token: 'st_x',
      claim_epoch: 3,
      workspace: null,
      lease_until: 5,
      claimed_at: '2026-12-11T00:00:00.000Z',
    })

    const noTicket = callPure('buildSessionFromReceipt', [
      { task_id: 't1', scope_token: null, claim_epoch: 1, workspace: { path: '/p', branch: 'b', baseCommit: 'c' }, lease_until: 5 },
      { claimedAt: 'x' },
    ]) as { ok: boolean; value: Record<string, unknown> }
    expect(noTicket.value).toEqual({
      version: 1,
      task_id: 't1',
      identity: null,
      worker_id: null,
      scope_token: null,
      claim_epoch: 1,
      workspace: { path: '/p', branch: 'b', baseCommit: 'c' },
      lease_until: 5,
      claimed_at: 'x',
    })
    expect('wake_ticket' in noTicket.value).toBe(false)
  })

  test('renderOutcome / renderErrorEnvelope / phaseToView / resetTarget / parseRpcBody', () => {
    const outcome = callPure('renderOutcome', [
      { task_id: 't1', status: 'completed', stage: 'delivered', commit: 'abc', claim_epoch: 1, identity: 'driver-fallback' },
      '交付',
    ]) as { ok: boolean; value: string }
    expect(outcome.value).toContain('已交付 t1')
    expect(outcome.value).toContain('status=completed')
    expect(outcome.value).toContain('commit=abc')

    const err = callPure('renderErrorEnvelope', [
      'stratix_task_claim',
      { ok: false, error: { code: 'claim_conflict', message: '被抢', retryable: true, hint: '换一条' }, details: { task_id: 't1' } },
    ]) as { ok: boolean; value: string }
    expect(err.value).toContain('claim_conflict')
    expect(err.value).toContain('可重试')
    expect(err.value).toContain('换一条')
    expect(err.value).toContain('"task_id":"t1"')

    const view = callPure('phaseToView', ['DONE']) as { ok: boolean; value: string }
    expect(view.value).toBe('done')
    const badView = callPure('phaseToView', ['archive']) as { ok: boolean; error?: string }
    expect(badView.ok).toBe(false)
    expect(badView.error).toContain('active / done / failed')

    const canceled = callPure('resetTarget', ['Canceled']) as { ok: boolean; value: { target: string } }
    expect(canceled.value.target).toBe('cancelled')
    const failed = callPure('resetTarget', ['failed']) as { ok: boolean; value: { target: string } }
    expect(failed.value.target).toBe('failed')
    const badTarget = callPure('resetTarget', ['queued']) as { ok: boolean; error?: string }
    expect(badTarget.ok).toBe(false)

    const sseParsed = callPure('parseRpcBody', ['event: message\ndata: {"jsonrpc":"2.0","id":1,"result":{}}\n\n']) as {
      ok: boolean
      value: Record<string, unknown>
    }
    expect(sseParsed.value.result).toEqual({})
    const garbage = callPure('parseRpcBody', ['totally not json']) as { ok: boolean; error?: string }
    expect(garbage.ok).toBe(false)
    expect(garbage.error).toContain('无法解析')
  })
})

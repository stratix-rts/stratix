import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
require('tsx/cjs')
const { apiVersionSatisfies } = require('../../src/stratix-gateway/cli/version.ts')

const ROOT = fileURLToPath(new URL('../..', import.meta.url))
const CLI = path.join(ROOT, 'bin', 'stratix.js')

function run(args, env = {}, cwd = ROOT) {
  return spawnSync(process.execPath, [CLI, ...args], { cwd, env: { ...process.env, ...env }, encoding: 'utf8', timeout: 10000 })
}

function runAsync(args, env = {}, cwd = ROOT) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [CLI, ...args], { cwd, env: { ...process.env, ...env } })
    let stdout = ''
    let stderr = ''
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (chunk) => { stdout += chunk })
    child.stderr.on('data', (chunk) => { stderr += chunk })
    child.on('close', (status) => resolve({ status, stdout, stderr }))
  })
}

async function fixture() {
  const calls = []
  let apiVersion = '1.0.0'
  const server = http.createServer(async (req, res) => {
    if (req.url === '/') {
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify({ service: 'stratix', protocols: { mcp: { copilot: '/mcp/copilot' } } }))
      return
    }
    if (req.method !== 'POST') { res.statusCode = 404; res.end(); return }
    let text = ''
    for await (const chunk of req) text += chunk
    const frame = JSON.parse(text)
    calls.push(frame)
    let result
    if (frame.method === 'initialize') result = {
      protocolVersion: '2024-11-05', serverInfo: { name: 'stratix', version: '0.1.5' }, apiVersion,
      instructions: '■ 一、模型\n模型\n\n■ 二、起步\n起步\n\n■ 三、约定\n约定\n\n■ 四、边界\n边界',
    }
    if (frame.method === 'tools/list') result = { tools: [{
      name: 'stratix_task', domain: 'task', description: 'task domain',
      inputSchema: { type: 'object', properties: {
        action: { type: 'string', enum: ['list', 'status', 'enqueue'], description: 'list 列表\nstatus 状态\nenqueue 入队' },
        view: { type: 'string', description: '用于 action：list。可选：list。' },
        task_id: { type: 'string', description: '用于 action：status。可选：status。' },
        title: { type: 'string', description: '用于 action：enqueue。必填：enqueue。' },
        idempotency_key: { type: 'string', description: '用于 action：enqueue。可选：enqueue。' },
      }, required: ['action'] },
    }] }
    if (frame.method === 'tools/call') {
      const action = frame.params.arguments.action
      result = action === 'status'
        ? { isError: true, structuredContent: { ok: false, error: { code: 'not_found', message: '任务不存在', retryable: false } } }
        : { structuredContent: { ok: true, data: action === 'enqueue' ? { task_id: 'task_cli', state: 'queued', idempotency_key: frame.params.arguments.idempotency_key } : { tasks: [] } } }
    }
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify({ jsonrpc: '2.0', id: frame.id, result }))
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const url = `http://127.0.0.1:${server.address().port}`
  return { url, calls, setApiVersion: (value) => { apiVersion = value }, close: () => new Promise((resolve) => server.close(resolve)) }
}

test('apiVersion 独立 semver range', () => {
  assert.equal(apiVersionSatisfies('1.0.0', '^1.0.0'), true)
  assert.equal(apiVersionSatisfies('1.9.2', '^1.0.0'), true)
  assert.equal(apiVersionSatisfies('2.0.0', '^1.0.0'), false)
  assert.equal(apiVersionSatisfies('0.9.0', '^1.0.0'), false)
  assert.equal(apiVersionSatisfies('1.2.3', '>=1.0.0 <2.0.0'), true)
})

test('运维 help 首段是 Quick Start 四步；worker help 恰好五动词+version', () => {
  const ops = run(['--help'])
  assert.equal(ops.status, 0)
  assert.ok(ops.stdout.startsWith('Quick Start（四步）'))
  for (const step of ['serve start', 'roster_create', 'mission create + task enqueue', 'connect']) assert.ok(ops.stdout.includes(step))
  const worker = run(['--help'], { STRATIX_CLI_FACE: 'worker' })
  assert.equal(worker.status, 0)
  for (const command of ['pull', 'progress', 'ask', 'done', 'fail', 'version']) assert.match(worker.stdout, new RegExp(`^  ${command}\\s`, 'm'))
  for (const forbidden of ['serve', 'doctor', 'board', 'mission', 'task']) assert.doesNotMatch(worker.stdout, new RegExp(`^  ${forbidden}\\s`, 'm'))
  const denied = run(['doctor'], { STRATIX_CLI_FACE: 'worker' })
  assert.equal(denied.status, 2)
})

test('version 双形态、离线 JSON exit 0、worker 不兼容 fail-fast', async () => {
  for (const flag of ['--version', '-v']) {
    const result = run([flag])
    assert.equal(result.status, 0)
    assert.match(result.stdout, /^stratix 0\.1\.5 \(ops face\)/)
  }
  const offline = run(['version', '--json'], { STRATIX_SERVICE_URL: 'http://127.0.0.1:1', STRATIX_CLI_TIMEOUT_MS: '200' })
  assert.equal(offline.status, 0)
  assert.equal(JSON.parse(offline.stdout).offline, true)
  const service = await fixture()
  try {
    service.setApiVersion('2.0.0')
    const rejected = await runAsync(['version', '--json'], { STRATIX_SERVICE_URL: service.url, STRATIX_CLI_FACE: 'worker' })
    assert.equal(rejected.status, 2)
    assert.equal(JSON.parse(rejected.stdout).compatible, false)
  } finally { await service.close() }
})

test('脚本层真实 HTTP 钉：0=成功、2=业务拒绝、3=不可达，action 与幂等键走 schema', async () => {
  const service = await fixture()
  try {
    const env = { STRATIX_SERVICE_URL: service.url }
    const ok = await runAsync(['task', 'list', '--json'], env)
    assert.equal(ok.status, 0)
    assert.deepEqual(JSON.parse(ok.stdout), { tasks: [] })
    assert.equal(ok.stderr, '')
    const rejected = await runAsync(['task', 'status', 'missing', '--json'], env)
    assert.equal(rejected.status, 2)
    assert.equal(JSON.parse(rejected.stdout).error.code, 'not_found')
    const enqueued = await runAsync(['task', 'enqueue', '标题', '--idempotency-key', 'retry-1', '--json'], env)
    assert.equal(enqueued.status, 0)
    assert.equal(JSON.parse(enqueued.stdout).idempotency_key, 'retry-1')
    assert.equal(service.calls.filter((call) => call.method === 'tools/list').length > 0, true)
    assert.equal(service.calls.some((call) => call.params?.arguments?.idempotency_key === 'retry-1'), true)
    assert.equal(service.calls.some((call) => call.params?.arguments?.action === 'status' && call.params?.arguments?.task_id === 'missing'), true)
  } finally { await service.close() }
  const unreachable = run(['task', 'list', '--json'], { STRATIX_SERVICE_URL: 'http://127.0.0.1:1', STRATIX_CLI_TIMEOUT_MS: '200' })
  assert.equal(unreachable.status, 3)
  assert.equal(unreachable.stdout, '')
})

test('connect 保留其它 server，写 copilot URL+apiVersion，并能取四段 instructions', async () => {
  const service = await fixture()
  const directory = mkdtempSync(path.join(os.tmpdir(), 'stratix-connect-'))
  try {
    const connected = await runAsync(['connect', '--json'], { STRATIX_SERVICE_URL: service.url }, directory)
    assert.equal(connected.status, 0, connected.stderr)
    const config = JSON.parse(readFileSync(path.join(directory, '.mcp.json'), 'utf8'))
    assert.equal(config.mcpServers.stratix.type, 'http')
    assert.equal(config.mcpServers.stratix.url, `${service.url}/mcp/copilot`)
    assert.equal(config.mcpServers.stratix.apiVersion, '1.0.0')
    const output = JSON.parse(connected.stdout)
    for (const section of ['一、模型', '二、起步', '三、约定', '四、边界']) assert.ok(output.instructions.includes(section))
  } finally { await service.close(); rmSync(directory, { recursive: true, force: true }) }
})

test('worker 全局 --json 透传；结局优先使用认领作用域令牌', async () => {
  const calls = []
  const server = http.createServer(async (req, res) => {
    let text = ''
    for await (const chunk of req) text += chunk
    const body = text ? JSON.parse(text) : {}
    calls.push({ url: req.url, body })
    res.setHeader('content-type', 'application/json')
    if (req.url === '/api/work/claim') {
      res.end(JSON.stringify({ ok: true, data: { task_id: 'task_worker', worker_id: 'worker', claim_epoch: 1, scopeToken: 'st_test', spec: { text: 'SPEC' } } }))
      return
    }
    res.end(JSON.stringify({ ok: true, data: { task_id: 'task_worker', status: 'failed' } }))
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const directory = mkdtempSync(path.join(os.tmpdir(), 'stratix-worker-'))
  const env = {
    STRATIX_CLI_FACE: 'worker', STRATIX_SERVICE_URL: `http://127.0.0.1:${server.address().port}`,
    STRATIX_CHARACTER_ID: 'worker', STRATIX_WORKTREE: directory,
  }
  try {
    const pulled = await runAsync(['pull', '--json'], env)
    assert.equal(pulled.status, 0, pulled.stderr)
    assert.equal(JSON.parse(pulled.stdout).task_id, 'task_worker')
    const failed = await runAsync(['fail', '终态探针', '--json'], env)
    assert.equal(failed.status, 0, failed.stderr)
    const terminal = calls.find((call) => call.url === '/api/work/fail')
    assert.equal(terminal.body.scope_token, 'st_test')
    assert.equal(terminal.body.worker_id, undefined)
  } finally { await new Promise((resolve) => server.close(resolve)); rmSync(directory, { recursive: true, force: true }) }
})

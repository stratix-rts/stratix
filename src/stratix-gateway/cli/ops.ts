// @ts-nocheck
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { CliError, McpClient, requestJson, serviceBase } from './http'
import { writeData } from './surface'

const ROOT = path.resolve(__dirname, '../../..')

export function resolveDataDir(env = process.env) {
  if (env.STRATIX_DATA_DIR) {
    if (!path.isAbsolute(env.STRATIX_DATA_DIR)) throw new CliError('STRATIX_DATA_DIR 必须是绝对路径', 2)
    return path.resolve(env.STRATIX_DATA_DIR)
  }
  if (env.DATA_DIR) return path.resolve(process.cwd(), env.DATA_DIR)
  const legacy = path.resolve(process.cwd(), 'stratix-data')
  if (fs.existsSync(legacy)) return legacy
  const home = os.homedir()
  const dataHome = env.XDG_DATA_HOME || (process.platform === 'darwin' ? path.join(home, 'Library', 'Application Support') : path.join(home, '.local', 'share'))
  return path.join(dataHome, 'stratix')
}

function livePid(file) {
  try {
    const pid = Number(fs.readFileSync(file, 'utf8').trim())
    if (!Number.isInteger(pid) || pid <= 0) return null
    process.kill(pid, 0)
    return pid
  } catch { return null }
}

function gatewayEntry() {
  const built = path.join(ROOT, 'dist', 'stratix-gateway', 'index.js')
  const source = path.join(ROOT, 'src', 'stratix-gateway', 'index.ts')
  if (fs.existsSync(built)) return { command: process.execPath, args: [built] }
  if (fs.existsSync(source)) return { command: process.execPath, args: ['--import', 'tsx', source] }
  throw new CliError('找不到 gateway 入口；请先 npm run build:backend', 1)
}

async function waitHealth(url, timeout = 15000) {
  const deadline = Date.now() + timeout
  let last
  while (Date.now() < deadline) {
    try {
      const { body } = await requestJson(`${url}/api/health`, { timeoutMs: 1000 })
      if (body.booted === true) return body
      last = new Error('服务仍在启动')
    } catch (error) { last = error }
    await new Promise((resolve) => setTimeout(resolve, 150))
  }
  throw last || new CliError('服务启动超时', 3)
}

async function start(argv, options) {
  const foreground = argv.includes('--foreground')
  const dataDir = resolveDataDir()
  const pidFile = path.join(dataDir, 'gateway.pid')
  const existing = livePid(pidFile)
  if (existing) throw new CliError(`服务已在运行：pid ${existing}（${pidFile}）`, 2)
  fs.mkdirSync(path.join(dataDir, 'logs'), { recursive: true })
  const base = serviceBase()
  const port = Number(new URL(base).port || (new URL(base).protocol === 'https:' ? 443 : 80))
  const env = { ...process.env, STANDALONE_MODE: 'true', STRATIX_DATA_DIR: dataDir, PORT: String(port), WS_PORT: process.env.WS_PORT || String(port + 1) }
  const entry = gatewayEntry()
  if (foreground) {
    const child = spawn(entry.command, entry.args, { stdio: 'inherit', cwd: process.cwd(), env })
    for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => { try { child.kill(signal) } catch { /* exited */ } })
    return await new Promise((resolve) => child.on('exit', (code, signal) => resolve(signal ? 0 : code ?? 1)))
  }
  const logFile = path.join(dataDir, 'logs', 'gateway-detach.log')
  const output = fs.openSync(logFile, 'a')
  const child = spawn(entry.command, entry.args, { detached: true, stdio: ['ignore', output, output], cwd: process.cwd(), env })
  child.unref()
  fs.closeSync(output)
  if (!child.pid) throw new CliError('服务进程拉起失败', 1)
  fs.writeFileSync(pidFile, `${child.pid}\n`)
  try {
    await waitHealth(base)
  } catch (error) {
    throw new CliError(`服务 pid ${child.pid} 未就绪：${error.message}；日志 ${logFile}`, 3)
  }
  const report = { pid: child.pid, serviceUrl: base, dataDir, logFile, state: 'running' }
  fs.writeFileSync(path.join(dataDir, 'connection.json'), `${JSON.stringify({ serviceUrl: base, mcpUrl: `${base}/mcp`, copilotMcpUrl: `${base}/mcp/copilot`, pid: child.pid }, null, 2)}\n`)
  if (options.json || options.quiet) writeData(report, options)
  else {
    process.stdout.write(`Stratix 已启动：pid ${child.pid}，${base}\n日志：${logFile}\n`)
    if (!fs.existsSync(path.join(process.cwd(), '.mcp.json'))) process.stdout.write('提示：尚未 connect；执行 stratix connect 可让 Agent 接入（可选）。\n')
  }
  return 0
}

async function ownedServicePid() {
  const dataDir = resolveDataDir()
  const pidFile = path.join(dataDir, 'gateway.pid')
  const pid = livePid(pidFile)
  if (!pid) return { dataDir, pidFile, pid: null }
  try {
    const { body } = await requestJson(`${serviceBase()}/`)
    if (body.service !== 'stratix' || body.instance?.pid !== pid) throw new CliError(`拒绝操作非本 serve 命令拥有的服务：pid 文件=${pid}，服务=${body.instance?.pid}`, 2)
  } catch (error) {
    if (error instanceof CliError && error.exitCode === 2) throw error
    if (process.env.STRATIX_SERVE_ALLOW_UNVERIFIED !== '1') throw new CliError(`无法核对服务归属：${error.message}`, 3)
  }
  return { dataDir, pidFile, pid }
}

async function stop(argv, options) {
  const force = argv.includes('--force')
  const owned = await ownedServicePid()
  if (!owned.pid) { writeData({ state: 'stopped' }, options); return 0 }
  if (!force) {
    const { body: drained } = await requestJson(`${serviceBase()}/api/operator/drain`, { method: 'POST', body: '{}' })
    if (!drained?.ok) throw new CliError('drain 被服务拒绝', 2, drained)
  }
  const { body } = await requestJson(`${serviceBase()}/api/operator/stop`, { method: 'POST', body: JSON.stringify({ force }), timeoutMs: 5000 })
  if (!body?.ok) throw new CliError(body?.error?.message || 'stop 被服务拒绝', 2, body)
  const deadline = Date.now() + 15000
  while (livePid(owned.pidFile) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 100))
  if (livePid(owned.pidFile)) throw new CliError(`服务 pid ${owned.pid} 未在 15s 内退出`, 2)
  fs.rmSync(owned.pidFile, { force: true })
  writeData({ ...body.data, state: 'stopped' }, options)
  return 0
}

async function status(options) {
  const owned = await ownedServicePid()
  if (!owned.pid) { writeData({ state: 'stopped', service: null, workers: [] }, options); return 0 }
  const { body } = await requestJson(`${serviceBase()}/api/operator/status`)
  if (!body?.ok) throw new CliError('状态读取失败', 2, body)
  writeData({ state: 'running', ...body.data }, options)
  return 0
}

function logs(argv, options) {
  const file = path.join(resolveDataDir(), 'logs', 'gateway-detach.log')
  const countIndex = argv.indexOf('--lines')
  const count = countIndex < 0 ? 80 : Number(argv[countIndex + 1])
  const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''
  const lines = text.split('\n').slice(-Math.max(1, count))
  if (options.json) writeData({ file, lines }, options)
  else process.stdout.write(lines.join('\n') + (lines.length ? '\n' : ''))
  return 0
}

export async function runServe(argv, options = {}) {
  const action = argv[0] || 'status'
  if (action === 'start') return start(argv.slice(1), options)
  if (action === 'stop') return stop(argv.slice(1), options)
  if (action === 'status') return status(options)
  if (action === 'logs') return logs(argv.slice(1), options)
  throw new CliError(`serve 未知动作 ${action}；可用 start / stop / status / logs`, 2)
}

function configPath(global) {
  return global ? process.env.STRATIX_GLOBAL_MCP_CONFIG || path.join(os.homedir(), '.claude.json') : path.join(process.cwd(), '.mcp.json')
}

export async function runConnect(argv, options = {}) {
  const global = argv.includes('--global')
  const base = serviceBase()
  const { body: discovery } = await requestJson(`${base}/`)
  if (discovery.service !== 'stratix') throw new CliError('目标服务不是 stratix', 2)
  const copilotPath = discovery.protocols?.mcp?.copilot || '/mcp/copilot'
  const url = `${base}${copilotPath}`
  const initialized = await new McpClient({ url }).initialize()
  const file = configPath(global)
  let config = {}
  try { config = JSON.parse(fs.readFileSync(file, 'utf8')) } catch (error) { if (error.code !== 'ENOENT') throw new CliError(`现有 MCP 配置不可读：${error.message}`, 2) }
  const mcpServers = { ...(config.mcpServers || {}) }
  mcpServers.stratix = {
    type: 'http', url, apiVersion: initialized.apiVersion,
    ...(process.env.STRATIX_MCP_TOKEN ? { headers: { Authorization: 'Bearer ${STRATIX_MCP_TOKEN}' } } : {}),
  }
  const next = { ...config, mcpServers }
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const temporary = `${file}.${process.pid}.tmp`
  fs.writeFileSync(temporary, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 })
  fs.renameSync(temporary, file)
  writeData({ file, url, apiVersion: initialized.apiVersion, serverVersion: initialized.serverInfo?.version, instructions: initialized.instructions }, options)
  return 0
}

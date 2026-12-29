// @ts-nocheck
import { readFileSync } from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(__dirname, '../../..')
export const PROTOCOL_VERSION = '2024-11-05'
export const CLI_API_RANGE = '^1.0.0'
export const CLI_VERSION = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version || '0.0.0'

export class CliError extends Error {
  constructor(message, exitCode = 1, payload = null) {
    super(message)
    this.name = 'CliError'
    this.exitCode = exitCode
    this.payload = payload
  }
}

export function serviceBase(env = process.env) {
  const explicit = env.STRATIX_SERVICE_URL || env.STRATIX_MCP_URL
  const raw = explicit || `http://127.0.0.1:${env.PORT || '7524'}`
  let url
  try {
    url = new URL(raw)
  } catch {
    throw new CliError(`STRATIX_SERVICE_URL 不是合法 URL：${raw}`, 2)
  }
  url.pathname = url.pathname.replace(/\/(?:mcp|api\/health|health)\/?$/, '').replace(/\/$/, '')
  return url.toString().replace(/\/$/, '')
}

export function mcpUrl(env = process.env) {
  const base = serviceBase(env)
  return `${base}/mcp`
}

export function timeoutMs(env = process.env) {
  const value = Number(env.STRATIX_CLI_TIMEOUT_MS || env.STRATIX_MCP_TIMEOUT_MS || 3000)
  return Number.isFinite(value) && value > 0 ? value : 3000
}

function networkMessage(error, url) {
  const cause = error?.cause?.code || error?.cause?.errors?.find((item) => item?.code)?.code || error?.code
  if (error?.name === 'TimeoutError' || error?.name === 'AbortError') return `服务请求超时：${url}`
  return `服务不可达：${url}${cause ? `（${cause}）` : ''}`
}

export async function requestJson(url, options = {}) {
  let response
  try {
    response = await fetch(url, {
      ...options,
      headers: { accept: 'application/json', ...(options.body ? { 'content-type': 'application/json' } : {}), ...options.headers },
      signal: AbortSignal.timeout(options.timeoutMs || timeoutMs()),
    })
  } catch (error) {
    throw new CliError(networkMessage(error, url), 3)
  }
  const text = await response.text()
  let body = null
  if (text) {
    try { body = JSON.parse(text) } catch { body = { ok: false, code: 'invalid_response', message: text } }
  }
  if (!response.ok) {
    const code = response.status >= 500 || response.status === 404 ? 3 : 2
    throw new CliError(body?.error?.message || body?.message || `服务返回 HTTP ${response.status}`, code, body)
  }
  return { body, headers: response.headers }
}

function parseRpcBody(text) {
  const trimmed = text.trim()
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    const parsed = JSON.parse(trimmed)
    return Array.isArray(parsed) ? parsed[0] : parsed
  }
  for (const line of trimmed.split('\n')) {
    if (!line.trim().startsWith('data:')) continue
    const value = line.trim().slice(5).trim()
    if (value && value !== '[DONE]') return JSON.parse(value)
  }
  throw new CliError('MCP 响应不是 JSON 或 SSE data 帧', 3)
}

export class McpClient {
  constructor({ url = mcpUrl(), token = process.env.STRATIX_MCP_TOKEN, timeout = timeoutMs() } = {}) {
    this.url = url
    this.token = token
    this.timeout = timeout
    this.sequence = 0
    this.sessionId = null
    this.initialized = null
  }

  async rpc(method, params) {
    const headers = { accept: 'application/json, text/event-stream', 'content-type': 'application/json' }
    if (this.sessionId) headers['mcp-session-id'] = this.sessionId
    if (this.token) headers.authorization = `Bearer ${this.token}`
    let response
    try {
      response = await fetch(this.url, {
        method: 'POST', headers,
        body: JSON.stringify({ jsonrpc: '2.0', id: ++this.sequence, method, params }),
        signal: AbortSignal.timeout(this.timeout),
      })
    } catch (error) {
      throw new CliError(networkMessage(error, this.url), 3)
    }
    const sessionId = response.headers.get('mcp-session-id')
    if (sessionId) this.sessionId = sessionId
    if (!response.ok) throw new CliError(`MCP 端点返回 HTTP ${response.status}`, response.status >= 500 ? 3 : 2)
    const frame = parseRpcBody(await response.text())
    if (frame?.error) {
      throw new CliError(`MCP ${method}：${frame.error.message || '协议错误'}`, 2, frame.error)
    }
    return frame?.result
  }

  async initialize() {
    if (!this.initialized) {
      this.initialized = await this.rpc('initialize', {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: 'stratix-cli', version: CLI_VERSION },
      })
    }
    return this.initialized
  }

  async listTools() {
    await this.initialize()
    const result = await this.rpc('tools/list', {})
    if (!Array.isArray(result?.tools)) throw new CliError('tools/list 响应缺 tools 数组', 3)
    return result.tools
  }

  async call(name, args) {
    await this.initialize()
    const result = await this.rpc('tools/call', { name, arguments: args })
    const envelope = result?.structuredContent
    if (!envelope || typeof envelope !== 'object' || !('ok' in envelope)) {
      const text = result?.content?.find((item) => item.type === 'text')?.text
      try { return JSON.parse(text) } catch { throw new CliError(`工具 ${name} 响应缺统一信封`, 3) }
    }
    return envelope
  }

  async callDomain(domain, action, args = {}) {
    const envelope = await this.call(`stratix_${domain}`, { action, ...args })
    if (!envelope?.ok) throw new CliError(envelope?.error?.message || envelope?.message || `${domain}.${action} 被服务拒绝`, 2, envelope)
    return envelope
  }
}

export async function workCall(action, args = {}, env = process.env) {
  const { body } = await requestJson(`${serviceBase(env)}/api/work/${action}`, {
    method: 'POST', body: JSON.stringify(args),
    headers: env.STRATIX_MCP_TOKEN ? { authorization: `Bearer ${env.STRATIX_MCP_TOKEN}` } : {},
  })
  if (!body?.ok) throw new CliError(body?.error?.message || body?.message || `work.${action} 被服务拒绝`, 2, body)
  return body.data === undefined ? body : body.data
}

export function envelopeData(envelope) {
  return envelope?.data === undefined ? envelope : envelope.data
}

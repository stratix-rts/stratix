// @ts-nocheck
import { CliError, envelopeData } from './http'

export const WORKER_COMMANDS = ['pull', 'progress', 'ask', 'done', 'fail']
export const OPS_DOMAINS = [
  'mission', 'task', 'pipeline', 'goal', 'session', 'driver', 'delivery', 'governance',
  'release', 'executor', 'dispatch', 'program', 'team', 'context', 'field', 'ledger', 'vision', 'label',
]

export function workerHelp() {
  return `stratix — worker 自举面（help 即能力边界）

用法：stratix <命令> [--json]

命令：
  pull       认领任务，打印任务全文与工作区路径（零参数）
  progress   心跳并记录一句话进度
  ask        提出阻塞问题并等待回答
  done       显式交付任务
  fail       显式报告失败
  version    本地版本；--json 同时执行服务 API 版本门

选项：
  -h, --help       显示帮助
  -v, --version    显示版本
      --json       输出机器可读数据
      --quiet      只输出主键

能力边界：以上输出就是你的全部能力；未列出的命令不属于 worker，即使可执行也勿调用。`
}

export function opsHelp() {
  return `Quick Start（四步）
  1. stratix serve start                 启动本地服务
  2. stratix team roster_create          建角色并入名册（按 schema 提示填参数）
  3. stratix mission create + task enqueue  建编组并入队任务
  4. stratix connect                     写入 .mcp.json，让 Agent 接入

stratix — 本地多 Agent 工作台

三段命令树：
  自举层：pull | progress | ask | done | fail
  脚本层：${OPS_DOMAINS.join(' | ')}
          wait | board | events | health | dump | tail | gc | whoami
  运维层：doctor | serve start|stop|status|logs | connect

兼容入口：start | demo | pipeline（旧参数形式保持可用）
通用选项：--json  数据输出；--quiet  只回 id；--idempotency-key <key>  写操作幂等键
帮助与版本：help / -h / --help；version / -v / --version
退出码：0=成功，2=业务拒绝，3=服务不可达（version --json 离线仍退出 0）
看板：stratix board；排障：stratix doctor（不要求服务在线）
域参数帮助：stratix <域> --help（从服务 MCP schema 同源派生）`
}

function normalizeKey(key) {
  return key.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase()).toLowerCase().replace(/[_-]/g, '')
}

function propertyFor(schema, flag) {
  const properties = schema?.properties || {}
  const wanted = normalizeKey(flag)
  return Object.keys(properties).find((key) => normalizeKey(key) === wanted)
}

function coerce(value, property, flag) {
  const type = Array.isArray(property?.type) ? property.type.find((item) => item !== 'null') : property?.type
  if (type === 'boolean') {
    if (value === undefined || value === '') return true
    if (value === true || value === false) return value
    if (value === 'true' || value === '1') return true
    if (value === 'false' || value === '0') return false
    throw new CliError(`--${flag} 需要布尔值 true/false`, 2)
  }
  if (value === undefined) throw new CliError(`--${flag} 需要一个值`, 2)
  if (type === 'integer' || type === 'number') {
    const number = Number(value)
    if (!Number.isFinite(number) || (type === 'integer' && !Number.isInteger(number))) throw new CliError(`--${flag} 需要${type === 'integer' ? '整数' : '数字'}`, 2)
    return number
  }
  if (type === 'object' || type === 'array') {
    try { return JSON.parse(value) } catch {
      if (type === 'array') return String(value).split(',').map((item) => item.trim()).filter(Boolean)
      throw new CliError(`--${flag} 需要 JSON ${type}`, 2)
    }
  }
  return String(value)
}

function propertyActions(property) {
  const description = String(property?.description || '')
  const used = /用于 action：([^。]+)。/.exec(description)?.[1]
  const required = /必填：([^。]+)。/.exec(description)?.[1]
  return {
    applies: used ? used.split('、').map((item) => item.trim()) : null,
    required: required ? required.split('、').map((item) => item.trim()) : [],
  }
}

export function argsFromSchema(argv, schema, { idempotencyKey, action } = {}) {
  const properties = schema?.properties || {}
  const positionals = []
  const args = {}
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index]
    if (!token.startsWith('--') || token === '--') {
      positionals.push(token)
      continue
    }
    const equal = token.indexOf('=')
    const flag = token.slice(2, equal < 0 ? undefined : equal)
    const key = propertyFor(schema, flag)
    if (!key || key === 'action') throw new CliError(`未知参数 --${flag}；用 stratix <域> --help 查看 schema 派生参数`, 2)
    const property = properties[key]
    const inline = equal < 0 ? undefined : token.slice(equal + 1)
    const boolean = property?.type === 'boolean' || (Array.isArray(property?.type) && property.type.includes('boolean'))
    const nextIsValue = index + 1 < argv.length && (!argv[index + 1].startsWith('--') || boolean && ['true', 'false', '1', '0'].includes(argv[index + 1]))
    const value = inline !== undefined ? inline : boolean && !nextIsValue ? undefined : argv[++index]
    args[key] = coerce(value, property, flag)
  }
  const eligible = Object.keys(properties).filter((key) => {
    if (key === 'action' || args[key] !== undefined) return false
    const actions = propertyActions(properties[key]).applies
    return !action || !actions || actions.includes(action)
  })
  const required = eligible.filter((key) => action && propertyActions(properties[key]).required.includes(action))
  const positionalKeys = [...required, ...eligible.filter((key) => !required.includes(key))]
  for (let index = 0; index < positionals.length; index += 1) {
    const key = positionalKeys[index]
    if (!key) throw new CliError(`多余的位置参数：${positionals[index]}`, 2)
    args[key] = coerce(positionals[index], properties[key], key)
  }
  if (idempotencyKey) {
    const key = propertyFor(schema, 'idempotency-key') || propertyFor(schema, 'idempotencyKey')
    if (!key) throw new CliError('这个 action 的 MCP schema 不接收 idempotencyKey，CLI 不静默丢弃', 2)
    args[key] = idempotencyKey
  }
  return args
}

export function domainTool(tools, domain) {
  const tool = tools.find((item) => item.name === `stratix_${domain}`)
  if (!tool) throw new CliError(`服务 schema 未公布域 stratix_${domain}`, 2)
  const actions = tool.inputSchema?.properties?.action?.enum
  if (!Array.isArray(actions)) throw new CliError(`stratix_${domain} schema 缺 action 枚举`, 3)
  return { tool, actions }
}

export function domainHelp(tool) {
  const properties = tool.inputSchema?.properties || {}
  const action = properties.action
  const lines = [`stratix ${tool.domain || tool.name.replace(/^stratix_/, '')} — schema 同源帮助`, '', '用法：stratix <域> <action> [位置参数 | --参数 <值>]', '', `actions（${action?.enum?.length || 0}）：`]
  const descriptions = String(action?.description || '').split('\n')
  lines.push(...descriptions.map((line) => `  ${line}`))
  lines.push('', '参数（逐 action 必填规则以服务端 schema 门为准）：')
  for (const [key, property] of Object.entries(properties)) {
    if (key === 'action') continue
    const type = Array.isArray(property.type) ? property.type.join('|') : property.type || 'any'
    lines.push(`  --${key.replace(/_/g, '-')} <${type}>`)
    const description = String(property.description || '').split('\n')[0]
    if (description) lines.push(`      ${description}`)
  }
  lines.push('', '通用：--json / --quiet / --idempotency-key <key>')
  return lines.join('\n')
}

export function actionHelp(tool, action) {
  const description = String(tool.description || '').split('\n').filter((line) => line.includes(`${action}`) || line.includes(`action=${action}`))
  return [`stratix ${tool.domain} ${action}`, '', ...description, '', `完整参数：stratix ${tool.domain} --help`].join('\n')
}

export function primaryId(value) {
  const data = envelopeData(value)
  if (!data || typeof data !== 'object') return data
  for (const key of ['taskId', 'task_id', 'missionId', 'mission_id', 'pipelineId', 'pipeline_id', 'goalId', 'goal_id', 'sessionId', 'session_id', 'driverName', 'driver_name', 'deliveryId', 'delivery_id', 'escalateId', 'escalate_id', 'id']) {
    if (typeof data[key] === 'string' || typeof data[key] === 'number') return data[key]
  }
  return JSON.stringify(data)
}

export function writeData(value, { json = false, quiet = false } = {}) {
  const data = envelopeData(value)
  if (quiet) process.stdout.write(`${primaryId(data)}\n`)
  else process.stdout.write(`${json ? JSON.stringify(data) : JSON.stringify(data, null, 2)}\n`)
}

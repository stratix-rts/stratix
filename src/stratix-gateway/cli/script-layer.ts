// @ts-nocheck
import { CliError, envelopeData, McpClient, requestJson, serviceBase } from './http'
import { argsFromSchema, domainHelp, domainTool, writeData } from './surface'

const TASK_LABELS = { queued: '排队中', running: '进行中', awaiting_approval: '已暂停', completed: '已完成', failed: '失败', cancelled: '已取消' }
const MISSION_LABELS = { draft: '草稿', pending: '待确认', confirmed: '已确认', running: '进行中', halted: '已停机', awaiting_review: '待复核', done: '已完成', cancelled: '已取消' }

function dataOf(envelope) { return envelopeData(envelope) }
function sleep(ms) { return new Promise((resolve) => setTimeout(resolve, ms)) }

export async function runDomain(domain, action, argv, options = {}) {
  const client = options.client || new McpClient()
  const tools = await client.listTools()
  const { tool, actions } = domainTool(tools, domain)
  if (!action || action === 'help') {
    process.stdout.write(`${domainHelp(tool)}\n`)
    return 0
  }
  if (!actions.includes(action)) throw new CliError(`${domain} 没有 action「${action}」；schema 公布：${actions.join(' / ')}`, 2)
  const args = argsFromSchema(argv, tool.inputSchema, { ...options, action })
  const envelope = await client.callDomain(domain, action, args)
  writeData(envelope, options)
  return 0
}

async function dump(client) {
  const [active, done, failed, missions, drivers, sessions, queues] = await Promise.all([
    client.callDomain('task', 'list', { view: 'active', limit: 100 }),
    client.callDomain('task', 'list', { view: 'done', limit: 100 }),
    client.callDomain('task', 'list', { view: 'failed', limit: 100 }),
    client.callDomain('mission', 'status', {}),
    client.callDomain('driver', 'status', {}),
    client.callDomain('session', 'list', {}),
    client.callDomain('field', 'queue_status', {}),
  ])
  return {
    tasks: { active: dataOf(active), done: dataOf(done), failed: dataOf(failed) },
    missions: dataOf(missions), drivers: dataOf(drivers), sessions: dataOf(sessions), queues: dataOf(queues),
  }
}

function flattenTasks(value) {
  if (Array.isArray(value)) return value
  if (Array.isArray(value?.tasks)) return value.tasks
  if (Array.isArray(value?.items)) return value.items
  return []
}

export async function runUtility(command, argv, options = {}) {
  const client = options.client || new McpClient()
  if (command === 'health') {
    const { body } = await requestJson(`${serviceBase()}/api/health`)
    writeData(body, options)
    return body.booted === false ? 2 : 0
  }
  if (command === 'whoami') {
    const initialized = await client.initialize()
    writeData({
      face: options.face || 'ops', serviceUrl: serviceBase(),
      characterId: process.env.STRATIX_CHARACTER_ID || null,
      taskId: process.env.STRATIX_TASK_ID || null,
      worktree: process.env.STRATIX_WORKTREE || null,
      serverVersion: initialized.serverInfo?.version, apiVersion: initialized.apiVersion,
    }, options)
    return 0
  }
  if (command === 'dump') {
    const value = await dump(client)
    writeData(value, options)
    return 0
  }
  if (command === 'board') {
    const value = await dump(client)
    if (options.json || options.quiet) { writeData(value, options); return 0 }
    const lines = ['Stratix 看板', '', '任务：']
    for (const [group, label] of [['active', '在办'], ['done', '完成'], ['failed', '失败']]) {
      for (const task of flattenTasks(value.tasks[group])) {
        const state = task.status || task.state || 'unknown'
        lines.push(`  [${label}/${TASK_LABELS[state] || state}] ${task.taskId || task.task_id || task.id || '?'} ${task.goalTitle || task.title || ''}`)
      }
    }
    lines.push('', `编组：${JSON.stringify(value.missions)}`, `车道：${JSON.stringify(value.drivers)}`)
    process.stdout.write(`${lines.join('\n')}\n`)
    if (argv.includes('--watch')) {
      await sleep(Number(process.env.STRATIX_BOARD_INTERVAL_MS || 2000))
      return runUtility(command, argv.filter((arg) => arg !== '--watch'), options)
    }
    return 0
  }
  if (command === 'events') {
    const args = {}
    const sinceIndex = argv.findIndex((arg) => arg === '--since')
    if (sinceIndex >= 0) args.since = Number(argv[sinceIndex + 1])
    const [tasks, missions] = await Promise.all([
      client.callDomain('task', 'events', args.since !== undefined ? { cursor: String(args.since) } : {}),
      client.callDomain('mission', 'events', args.since !== undefined ? { since: args.since } : {}),
    ])
    const events = [
      ...flattenTasks(dataOf(tasks)?.events).map((event) => ({ domain: 'task', ...event })),
      ...flattenTasks(dataOf(missions)?.events).map((event) => ({ domain: 'mission', ...event })),
    ].sort((left, right) => Number(left.at || left.ended_at || 0) - Number(right.at || right.ended_at || 0))
    writeData({ events, next_cursor: dataOf(missions)?.next_since ?? dataOf(tasks)?.next_cursor ?? null }, options)
    return 0
  }
  if (command === 'wait') {
    const id = argv.find((arg) => !arg.startsWith('--') && argv[argv.indexOf(arg) - 1] !== '--until' && argv[argv.indexOf(arg) - 1] !== '--timeout')
    if (!id) throw new CliError('wait 需要 taskId 或 missionId', 2)
    const flag = (name, fallback) => { const index = argv.indexOf(`--${name}`); return index < 0 ? fallback : argv[index + 1] }
    const until = flag('until', null)
    const timeoutSec = Number(flag('timeout', '30'))
    const deadline = Date.now() + timeoutSec * 1000
    const mission = id.startsWith('mission_')
    while (Date.now() <= deadline) {
      let value
      if (mission) value = dataOf(await client.callDomain('mission', 'status', { mission_id: id }))
      else value = dataOf(await client.callDomain('task', 'wait', { task_id: id, timeout: Math.min(1000, Math.max(0, deadline - Date.now())) }))
      const state = value.state || value.status || value.mission?.state || value.mission?.status
      const terminal = mission ? ['done', 'cancelled'].includes(state) : ['completed', 'failed', 'cancelled'].includes(state)
      if ((until && state === until) || (!until && terminal)) { writeData(value, options); return 0 }
      if (mission) await sleep(500)
      if (Date.now() > deadline) { writeData({ ...value, timed_out: true }, options); return 2 }
    }
    throw new CliError(`等待 ${id} 超时`, 2)
  }
  if (command === 'tail') {
    const id = argv.find((arg) => !arg.startsWith('--') && !/^\d+$/.test(arg))
    if (!id) throw new CliError('tail 需要 taskId 或 sessionId', 2)
    const follow = argv.includes('--follow')
    let since
    do {
      const value = id.startsWith('session_')
        ? dataOf(await client.callDomain('session', 'get', { session_id: id }))
        : dataOf(await client.callDomain('task', 'log', { task_id: id, ...(since !== undefined ? { since } : {}) }))
      if (options.json || options.quiet) writeData(value, options)
      else for (const entry of value.entries || value.events || []) process.stdout.write(`${entry.at || entry.createdAt || ''} ${entry.kind || entry.type || ''} ${entry.text || JSON.stringify(entry.payload || entry)}\n`)
      since = value.next_since ?? since
      if (follow) await sleep(1000)
    } while (follow)
    return 0
  }
  if (command === 'gc') {
    const apply = argv.includes('--apply')
    if (apply && argv.includes('--dry-run')) throw new CliError('gc 的 --dry-run 与 --apply 不可同时使用', 2)
    const dryRun = argv.includes('--dry-run') || !apply
    if (!dryRun && !apply) throw new CliError('gc 必须明确 --dry-run 或 --apply', 2)
    const { body } = await requestJson(`${serviceBase()}/api/operator/gc`, { method: 'POST', body: JSON.stringify({ dryRun }) })
    if (!body?.ok) throw new CliError(body?.error?.message || 'gc 被服务拒绝', 2, body)
    writeData(body.data, options)
    return 0
  }
  throw new CliError(`未知脚本命令 ${command}`, 2)
}

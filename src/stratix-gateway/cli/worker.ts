// @ts-nocheck
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { CliError, requestJson, serviceBase, workCall } from './http'
import { writeData } from './surface'

function sessionFile(env = process.env) {
  return env.STRATIX_SESSION_FILE || path.join(env.STRATIX_WORKTREE || process.cwd(), '.stratix', 'session.json')
}

function readSession(env = process.env) {
  const file = sessionFile(env)
  if (!existsSync(file)) {
    if (env.STRATIX_TASK_ID) return { task_id: env.STRATIX_TASK_ID, worker_id: env.STRATIX_WORKER_ID || env.STRATIX_CHARACTER_ID }
    throw new CliError(`没有在办会话：${file}；先执行 stratix pull`, 2)
  }
  try { return JSON.parse(readFileSync(file, 'utf8')) } catch (error) { throw new CliError(`会话文件不可读：${error.message}`, 2) }
}

function saveSession(receipt, env = process.env) {
  const file = sessionFile(env)
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  const session = {
    task_id: receipt.task_id || receipt.taskId,
    worker_id: receipt.worker_id || receipt.workerId || env.STRATIX_WORKER_ID || env.STRATIX_CHARACTER_ID,
    wake_ticket: env.STRATIX_WAKE_TICKET,
    claim_epoch: receipt.claim_epoch || receipt.claimEpoch,
    scope_token: receipt.scope_token || receipt.scopeToken,
    workspace: receipt.workspace || null,
    driver: env.STRATIX_DRIVER_NAME,
    claimed_at: new Date().toISOString(),
  }
  writeFileSync(file, `${JSON.stringify(session, null, 2)}\n`, { mode: 0o600 })
  return file
}

function identity(session, env = process.env) {
  if (session.scope_token) {
    return {
      task_id: session.task_id, scope_token: session.scope_token,
      ...(session.claim_epoch ? { claim_epoch: session.claim_epoch } : {}),
    }
  }
  return {
    task_id: session.task_id,
    ...(session.wake_ticket ? { wake_ticket: session.wake_ticket } : {}),
    ...(session.worker_id ? { worker_id: session.worker_id } : {}),
    ...(session.claim_epoch ? { claim_epoch: session.claim_epoch } : {}),
    ...(session.driver || env.STRATIX_DRIVER_NAME ? { driver: session.driver || env.STRATIX_DRIVER_NAME } : {}),
  }
}

function parseWorkerFlags(argv) {
  const flags = {}
  const positionals = []
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index]
    if (!token.startsWith('--')) { positionals.push(token); continue }
    const equal = token.indexOf('=')
    const key = token.slice(2, equal < 0 ? undefined : equal)
    if (['json', 'quiet', 'blocked'].includes(key)) { flags[key] = equal < 0 ? true : token.slice(equal + 1) !== 'false'; continue }
    const value = equal < 0 ? argv[++index] : token.slice(equal + 1)
    if (value === undefined) throw new CliError(`--${key} 需要一个值`, 2)
    flags[key] = value
  }
  return { flags, positionals }
}

function renderPull(receipt) {
  const lines = [`已认领 ${receipt.task_id || receipt.taskId}`]
  if (receipt.workspace?.path) lines.push(`工作区：${receipt.workspace.path}`, `分支：${receipt.workspace.branch || 'unknown'}`)
  if (receipt.title) lines.push(`标题：${receipt.title}`)
  const spec = receipt.spec?.text || receipt.prompt || receipt.brief
  if (spec) lines.push('----- 任务全文 -----', spec)
  if (receipt.verification_commands?.length) lines.push(`验收：${receipt.verification_commands.join(' && ')}`)
  return lines.join('\n')
}

async function questionStatus(taskId, askedAt, env) {
  const query = new URLSearchParams({ task_id: taskId, after: String(askedAt) })
  const { body } = await requestJson(`${serviceBase(env)}/api/work/question?${query}`, { headers: env.STRATIX_MCP_TOKEN ? { authorization: `Bearer ${env.STRATIX_MCP_TOKEN}` } : {} })
  if (!body?.ok) throw new CliError(body?.error?.message || '读取提问回答失败', 2, body)
  return body.data
}

export async function runWorker(command, argv, { env = process.env } = {}) {
  const { flags, positionals } = parseWorkerFlags(argv)
  const output = { json: Boolean(flags.json), quiet: Boolean(flags.quiet) }
  if (command === 'pull') {
    const workerId = env.STRATIX_WORKER_ID || env.STRATIX_CHARACTER_ID
    if (!workerId && !env.STRATIX_WAKE_TICKET) throw new CliError('pull 需要注入 STRATIX_CHARACTER_ID（或 STRATIX_WAKE_TICKET）', 2)
    const receipt = await workCall('claim', {
      ...(env.STRATIX_WAKE_TICKET ? { wake_ticket: env.STRATIX_WAKE_TICKET } : {}),
      ...(workerId ? { worker_id: workerId } : {}),
      ...(env.STRATIX_DRIVER_NAME ? { driver: env.STRATIX_DRIVER_NAME } : {}),
    }, env)
    saveSession(receipt, env)
    if (output.json || output.quiet) writeData(receipt, output)
    else process.stdout.write(`${renderPull(receipt)}\n`)
    return 0
  }
  const session = readSession(env)
  if (command === 'progress') {
    const text = positionals.join(' ').trim()
    if (!text) throw new CliError('progress 需要一句话进度', 2)
    try {
      const receipt = await workCall('progress', {
        ...identity(session), text,
        ...(flags.percent !== undefined ? { percent: Number(flags.percent) } : {}),
        ...(flags['wip-commit'] ? { wip_commit: flags['wip-commit'] } : {}),
        ...(flags.blocked ? { blocked: true } : {}),
      }, env)
      writeData(receipt, output)
    } catch (error) {
      process.stderr.write(`stratix progress：${error.message}（进度失败不阻塞当前工作）\n`)
    }
    return 0
  }
  if (command === 'ask') {
    const question = positionals.join(' ').trim()
    if (!question) throw new CliError('ask 需要问题原文', 2)
    const askedAt = Date.now()
    const receipt = await workCall('question', {
      ...identity(session), question, blocking: true,
      ...(flags.assumption ? { assumption: flags.assumption } : {}),
      asked_at: askedAt,
    }, env)
    process.stderr.write(`已提问 ${receipt.ask_id || receipt.askId}；等待回答……\n`)
    const timeout = Number(env.STRATIX_ASK_TIMEOUT_MS || 1_800_000)
    const deadline = Date.now() + timeout
    while (Date.now() <= deadline) {
      const status = await questionStatus(session.task_id, askedAt, env)
      if (status.answer !== null && status.answer !== undefined) {
        writeData({ ask_id: receipt.ask_id || receipt.askId, task_id: session.task_id, answer: status.answer, answered_at: status.answered_at }, output)
        return 0
      }
      await new Promise((resolve) => setTimeout(resolve, Number(env.STRATIX_ASK_POLL_MS || 1000)))
    }
    throw new CliError(`等待回答超时（${timeout}ms）；askId=${receipt.ask_id || receipt.askId}`, 2)
  }
  if (command === 'done') {
    const summary = flags.summary || positionals.join(' ').trim() || '完成；详见交付提交与验收记录。'
    const receipt = await workCall('complete', {
      ...identity(session), summary,
      ...(flags.commit ? { commit: flags.commit } : {}),
    }, env)
    rmSync(sessionFile(env), { force: true })
    writeData(receipt, output)
    return 0
  }
  if (command === 'fail') {
    const detail = positionals.join(' ').trim() || flags.detail
    if (!detail) throw new CliError('fail 需要失败原因', 2)
    const receipt = await workCall('fail', { ...identity(session), reason_code: flags['reason-code'] || 'other', detail }, env)
    rmSync(sessionFile(env), { force: true })
    writeData(receipt, output)
    return 0
  }
  throw new CliError(`worker 面没有命令 ${command}`, 2)
}

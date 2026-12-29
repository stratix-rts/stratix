#!/usr/bin/env node
// @ts-nocheck
import { CliError } from './http'
import { runConnect, runServe } from './ops'
import { runDomain, runUtility } from './script-layer'
import { OPS_DOMAINS, opsHelp, workerHelp, WORKER_COMMANDS } from './surface'
import { faceOf, versionReport } from './version'
import { runWorker } from './worker'

function globals(argv) {
  const rest = []
  const options = { json: false, quiet: false }
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index]
    if (token === '--json') { options.json = true; continue }
    if (token === '--quiet') { options.quiet = true; continue }
    if (token === '--idempotency-key' || token.startsWith('--idempotency-key=')) {
      options.idempotencyKey = token.includes('=') ? token.slice(token.indexOf('=') + 1) : argv[++index]
      if (!options.idempotencyKey) throw new CliError('--idempotency-key 需要一个值', 2)
      continue
    }
    rest.push(token)
  }
  return { rest, options }
}

export async function main(argv = process.argv.slice(2), env = process.env) {
  const face = faceOf(env)
  const { rest, options } = globals(argv)
  options.face = face
  const first = rest[0]
  if (!first || first === '--help' || first === '-h' || first === 'help' && !rest[1]) {
    process.stdout.write(`${face === 'worker' ? workerHelp() : opsHelp()}\n`)
    return 0
  }
  if (first === '--version' || first === '-v' || first === '-V' || first === 'version') {
    const result = await versionReport({ json: options.json, env })
    if (result.text) process.stdout.write(`${result.text}\n`)
    else process.stdout.write(`${JSON.stringify(result.report, null, options.json ? 2 : 0)}\n`)
    if (result.exitCode !== 0) process.stderr.write(`API 版本门拒绝：CLI range ${result.report.apiRange} 不覆盖服务 apiVersion ${result.report.apiVersion}\n`)
    return result.exitCode
  }
  if (face === 'worker' && !WORKER_COMMANDS.includes(first)) {
    process.stderr.write(`stratix：worker 面没有命令「${first}」；用 stratix --help 查看全部能力\n`)
    return 2
  }
  if (WORKER_COMMANDS.includes(first)) {
    const workerArgv = [...rest.slice(1), ...(options.json ? ['--json'] : []), ...(options.quiet ? ['--quiet'] : [])];
    return runWorker(first, workerArgv, { env });
  }
  if (face === 'worker') return 2
  if (first === 'help') {
    const domain = rest[1]
    if (OPS_DOMAINS.includes(domain)) return runDomain(domain, null, [], options)
    process.stdout.write(`${opsHelp()}\n`)
    return 0
  }
  if (OPS_DOMAINS.includes(first)) {
    const action = rest[1] === '--help' || rest[1] === '-h' ? null : rest[1]
    return runDomain(first, action, action ? rest.slice(2) : rest.slice(1), options)
  }
  if (['wait', 'board', 'events', 'health', 'dump', 'tail', 'gc', 'whoami'].includes(first)) return runUtility(first, rest.slice(1), options)
  if (first === 'serve') return runServe(rest.slice(1), options)
  if (first === 'connect') return runConnect(rest.slice(1), options)
  throw new CliError(`未知命令「${first}」；用 stratix --help 查看命令树`, 1)
}

if (require.main === module) {
  main().then((code) => { process.exitCode = code }).catch((error) => {
    const exitCode = error instanceof CliError ? error.exitCode : 1
    if (process.argv.includes('--json') && error.payload) process.stdout.write(`${JSON.stringify(error.payload)}\n`)
    process.stderr.write(`stratix：${error.message || error}\n`)
    if (error.payload && process.env.STRATIX_CLI_DEBUG === '1') process.stderr.write(`${JSON.stringify(error.payload, null, 2)}\n`)
    process.exitCode = exitCode
  })
}

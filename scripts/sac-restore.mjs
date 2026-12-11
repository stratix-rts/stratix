#!/usr/bin/env node
/**
 * SAC 引擎库恢复与校验（C36）
 * ---------------------------------------------------------------------------
 * 从 sac-backup.mjs 产出的备份恢复 SQLite 库，配套 verify 子命令做完整性检查
 * 与行数对比——恢复演练（合同硬验收）两步都用本脚本跑：
 *
 * 用法：
 *   node scripts/sac-restore.mjs restore --from <备份文件> [--to <目标库路径>]
 *        [--dry-run] [--yes] [--no-service] [--service <unit>] [--no-safety-copy] [--json]
 *   node scripts/sac-restore.mjs verify --db <库路径> [--against <参照库>] [--json]
 *   node scripts/sac-restore.mjs help
 *
 * restore 行为：
 *   · 先验后动：备份文件先过 PRAGMA integrity_check（fail closed，坏备份拒绝恢复）。
 *   · --dry-run 只探测现场并打印计划（服务在不在跑 / 安全副本会放哪 / 要删哪些
 *     sidecar），零写入。给真机演练出「计划证据」用。
 *   · 服务编排（恢复生产库的正确姿势：先停引擎再换文件再拉起）：
 *       - 显式 --service <unit>：强制编排（自定义部署用）；
 *       - 否则当目标 == 默认生产库路径 且 stratix-autopilot.service 在跑：自动编排；
 *       - --no-service：永不编排（恢复到临时目录/离线副本用这个）。
 *     编排 = systemctl --user stop → 等非 active → 换文件 → start → 轮询 active
 *     （默认 30 次 × 2s，sac-release 同款轮询）。停之前服务不在跑的，恢复完不拉起。
 *   · 安全副本（--no-safety-copy 关掉）：恢复前把现有目标库复制到
 *     dataDir/backups/pre-restore-<时间戳>/（对齐既有 pre-restart-* 惯例）；
 *     非生产目标则放在目标旁边的 <目标>.pre-restore-<时间戳>.sqlite。
 *   · 换文件原子化：备份先拷成目标旁边的临时文件（fsync），rename 覆盖目标；
 *     目标的 -journal / -wal / -shm sidecar 在替换前记录并删除（它们属于旧库，
 *     留着会让新库被错误回滚）。
 *   · 确认门槛：目标已存在且非空 ⇒ 必须显式 --yes（或 TTY 交互确认；非 TTY 且无
 *     --yes 直接拒绝）。目标不存在（全新恢复，如演练的临时目录）不需要 --yes。
 *   · 恢复完自动跑 integrity_check；--against <参照库> 再加一轮全表行数对比，
 *     行数不一致退出码 1（恢复演练用它对账）。
 *
 * verify 行为：
 *   integrity_check + page/page_size + 全表行数；--against 出两张库的全表行数 diff。
 *   演练「关键表行数对比」不挑表——43 张全比，比抽几张更强。
 *
 * 设计约束（承 scripts/sac-release.mjs 同款纪律）：
 *   · 纯函数（计划构造 / 服务编排判定 / 行数对比）从本文件 export，用例直接测；
 *   · systemctl / better-sqlite3 / sqlite3 CLI 全部环境变量可注入：
 *       SAC_RESTORE_DB             默认生产库路径，缺省 /home/hotjp/Work/stratix-autopilot-data/stratix.db.sqlite
 *                                  （SAC_BACKUP_DATA_DIR 同款解析：<dataDir>/stratix.db.sqlite）
 *       SAC_RESTORE_SERVICE        生产服务单元名，缺省 stratix-autopilot.service
 *       SAC_RESTORE_SYSTEMCTL      systemctl 可执行文件（测试注入假 stub）
 *       SAC_RESTART_START_TRIES    start 后轮询次数，缺省 30
 *       SAC_RESTART_START_INTERVAL_MS 轮询间隔毫秒，缺省 2000
 *       SAC_RESTORE_ENGINE_DIR / SAC_RESTORE_BETTER_SQLITE3 / SAC_RESTORE_SQLITE3
 *                                  同 sac-backup 的解析口径（引擎检出 → 本仓检出 → CLI）
 *   · 门禁真实可失败：备份坏 / 行数对不上 / start 后服务不 active ⇒ 退出码 1。
 */
import { execFile } from 'node:child_process'
import { createRequire } from 'node:module'
import {
  copyFileSync, existsSync, mkdirSync, openSync, closeSync, fdatasyncSync,
  renameSync, rmSync, statSync, chmodSync,
} from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'
import path from 'node:path'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

const SIDECHARS = ['-journal', '-wal', '-shm']

/* ------------------------------------------------------------------ 纯函数 */

/** 目标库的三个 sidecar 路径。 */
export function sidecarPaths(dbPath) {
  return SIDECHARS.map((s) => `${dbPath}${s}`)
}

/**
 * 服务编排判定。explicitService 显式要求必编排；否则只在
 * 「目标是默认生产库 && 服务在跑 && 没有 --no-service」时自动编排。
 */
export function shouldManageService({ explicitService, noService, target, defaultDb, serviceActive }) {
  if (noService) return { manage: false, reason: '--no-service 显式关闭' }
  if (explicitService) return { manage: true, reason: `--service ${explicitService} 显式要求` }
  if (target !== defaultDb) {
    return { manage: false, reason: '目标不是默认生产库（离线副本恢复，无需动服务）' }
  }
  if (!serviceActive) return { manage: false, reason: '生产服务当前不在跑（恢复完也不拉起）' }
  return { manage: true, reason: '目标是默认生产库且服务在跑（先停再换再拉起）' }
}

/**
 * 恢复计划。probes 由主流程真实探测后传入（dry-run 与真恢复共用同一构造，
 * 保证打印的计划就是执行的计划）。
 */
export function buildRestorePlan({
  from, target, wasActive, manage, manageReason, service, safetyCopy, sidecars, targetExisted, targetEmpty,
}) {
  const steps = []
  steps.push({ step: 'verify-backup', detail: `PRAGMA integrity_check(${from}) 必须为 ok，否则拒绝恢复` })
  if (manage) steps.push({ step: 'stop-service', detail: `systemctl --user stop ${service}` })
  if (safetyCopy) {
    steps.push({ step: 'safety-copy', detail: `现有目标库 → ${safetyCopy}` })
  }
  if (sidecars.length > 0) {
    steps.push({ step: 'remove-sidecars', detail: sidecars.join(', ') })
  }
  steps.push({ step: 'replace-db', detail: `备份 → 临时文件 fsync → rename 覆盖 ${target}` })
  if (manage) steps.push({ step: 'start-service', detail: `systemctl --user start ${service}，轮询 active` })
  steps.push({ step: 'verify-target', detail: '恢复后 PRAGMA integrity_check' })
  return { target, service, wasActive, manage, manageReason, targetExisted, targetEmpty, steps }
}

export function renderPlan(plan) {
  const lines = []
  lines.push(`目标库：${plan.target}（${plan.targetExisted ? (plan.targetEmpty ? '存在且为空' : '存在且非空，将被覆盖') : '不存在，全新恢复'}）`)
  lines.push(`服务编排：${plan.manage ? `${plan.service}（stop → 换文件 → start；${plan.manageReason ?? ''}）` : `不编排（${plan.manageReason ?? ''}）`}`)
  for (const s of plan.steps) lines.push(`  · ${s.step}：${s.detail}`)
  return lines
}

/** 两库全表行数对比；缺表/多表/行数差都算不一致。 */
export function compareRowCounts(base, restored) {
  const names = [...new Set([...Object.keys(base), ...Object.keys(restored)])].sort()
  const rows = []
  for (const name of names) {
    const a = base[name]
    const b = restored[name]
    rows.push({ table: name, base: a ?? null, restored: b ?? null, equal: a != null && b != null && a === b })
  }
  return { comparedAt: new Date().toISOString(), tables: rows, allEqual: rows.every((r) => r.equal) }
}

export function renderRowComparison(cmp) {
  const lines = []
  for (const r of cmp.tables) {
    const mark = r.equal ? '✓' : '✗'
    const a = r.base ?? '（缺）'
    const b = r.restored ?? '（缺）'
    lines.push(`  ${mark} ${r.table}: 参照=${a} 恢复=${b}`)
  }
  return lines
}

/* ------------------------------------------------- 库访问（driver → CLI 兜底） */

export function resolveDatabase(candidates) {
  for (const c of candidates) {
    try {
      const req = createRequire(path.join(c.dir, 'package.json'))
      const Database = req(c.module)
      const db = new Database(':memory:')
      db.prepare('select 1 as x').get()
      db.close()
      return { Database, from: c.dir }
    } catch {
      // 换下一个候选（ABI 不合 / 模块缺失都走这里）
    }
  }
  return null
}

function repoRoot() {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
}

async function sqlite3CliAvailable(bin) {
  try {
    await execFileAsync(bin, ['--version'])
    return true
  } catch {
    return false
  }
}

/** 库快照：integrity + page + 全表行数。driver 可用走一次连接，CLI 兜底逐表查。 */
async function snapshotDb({ Database, cliBin, dbPath, readonly = true }) {
  if (Database) {
    const db = new Database(dbPath, { readonly, fileMustExist: true })
    try {
      const integrity = String(db.pragma('integrity_check', { simple: true }))
      const pageCount = db.pragma('page_count', { simple: true })
      const pageSize = db.pragma('page_size', { simple: true })
      const tables = db
        .prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name`)
        .all()
        .map((r) => r.name)
      const counts = {}
      for (const t of tables) {
        counts[t] = db.prepare(`SELECT COUNT(*) AS n FROM "${t.replaceAll('"', '""')}"`).get().n
      }
      return { integrity, pageCount, pageSize, tables: counts }
    } finally {
      db.close()
    }
  }
  // CLI 兜底
  const run = (sql) => execFileAsync(cliBin, [dbPath, sql]).then((r) => r.stdout.trim())
  const integrity = (await run('PRAGMA integrity_check;')).split('\n')[0]
  const pageCount = parseInt(await run('PRAGMA page_count;'), 10) || null
  const pageSize = parseInt(await run('PRAGMA page_size;'), 10) || null
  const { stdout } = await execFileAsync(cliBin, [
    dbPath,
    `SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name;`,
  ])
  const names = stdout.trim().split('\n').filter(Boolean)
  const counts = {}
  for (const t of names) {
    counts[t] = parseInt(await run(`SELECT COUNT(*) FROM "${t.replaceAll('"', '""')}"`), 10)
  }
  return { integrity, pageCount, pageSize, tables: counts }
}

/* ---------------------------------------------------------------- 配置与参数 */

export function parseRestoreArgs(argv) {
  const args = { _: [] }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--from') args.from = argv[++i]
    else if (a === '--to') args.to = argv[++i]
    else if (a === '--db') args.db = argv[++i]
    else if (a === '--against') args.against = argv[++i]
    else if (a === '--dry-run') args.dryRun = true
    else if (a === '--yes') args.yes = true
    else if (a === '--no-service') args.noService = true
    else if (a === '--service') args.service = argv[++i]
    else if (a === '--no-safety-copy') args.noSafetyCopy = true
    else if (a === '--json') args.json = true
    else if (a === '--help' || a === '-h') args.help = true
    else args._.push(a)
  }
  return args
}

export function resolveRestoreConfig(args, env = process.env) {
  const dataDir = env.SAC_BACKUP_DATA_DIR ?? '/home/hotjp/Work/stratix-autopilot-data'
  const defaultDb = args.db ?? env.SAC_RESTORE_DB ?? path.join(dataDir, 'stratix.db.sqlite')
  return {
    defaultDb,
    service: args.service ?? env.SAC_RESTORE_SERVICE ?? 'stratix-autopilot.service',
    systemctl: env.SAC_RESTORE_SYSTEMCTL ?? 'systemctl',
    startTries: env.SAC_RESTART_START_TRIES ? parseInt(env.SAC_RESTART_START_TRIES, 10) : 30,
    startIntervalMs: env.SAC_RESTART_START_INTERVAL_MS ? parseInt(env.SAC_RESTART_START_INTERVAL_MS, 10) : 2000,
    engineDir: env.SAC_RESTORE_ENGINE_DIR ?? env.SAC_BACKUP_ENGINE_DIR ?? '/home/hotjp/Work/stratix-autopilot',
    betterSqlite3Module: env.SAC_RESTORE_BETTER_SQLITE3 ?? 'better-sqlite3',
    cliBin: env.SAC_RESTORE_SQLITE3 ?? 'sqlite3',
  }
}

/* ---------------------------------------------------------------- systemctl */

async function serviceActive(systemctl, service) {
  try {
    const { stdout } = await execFileAsync(systemctl, ['--user', 'is-active', service])
    return stdout.trim() === 'active'
  } catch {
    // is-active 对非 active 状态退出码非 0
    return false
  }
}

async function waitServiceActive(systemctl, service, tries, intervalMs) {
  for (let i = 0; i < tries; i++) {
    if (await serviceActive(systemctl, service)) return true
    await new Promise((r) => setTimeout(r, intervalMs))
  }
  return false
}

/* ------------------------------------------------------------------- 主流程 */

function fsyncFile(p) {
  const fd = openSync(p, 'r')
  try {
    fdatasyncSync(fd)
  } finally {
    closeSync(fd)
  }
}

function fsyncDir(p) {
  // 目录 fsync 让 rename 落盘；个别文件系统不支持，失败忽略
  try {
    const fd = openSync(p, 'r')
    try { fdatasyncSync(fd) } finally { closeSync(fd) }
  } catch { /* ignore */ }
}

/** 恢复前的安全副本路径：生产库按 pre-restart-* 惯例进 backups/，其他放目标旁。 */
export function safetyCopyPath(target, dataDir) {
  const ts = new Date().toISOString().replaceAll(/[:.]/g, '-').slice(0, 19)
  if (dataDir && path.dirname(target) === dataDir) {
    return path.join(dataDir, 'backups', `pre-restore-${ts}`, path.basename(target))
  }
  return `${target}.pre-restore-${ts}`
}

async function confirm(question) {
  if (!process.stdin.isTTY) {
    throw new Error('目标库已存在且非空（覆盖是破坏性操作）：非 TTY 环境必须显式 --yes 才能继续')
  }
  process.stdout.write(`${question} [y/N] `)
  const buf = Buffer.alloc(16)
  const n = await new Promise((resolve) => {
    let k = 0
    const onData = (d) => {
      d.copy(buf, k)
      k += d.length
      if (d.includes(10)) {
        process.stdin.removeListener('data', onData)
        resolve(k)
      }
    }
    process.stdin.on('data', onData)
    setTimeout(() => resolve(k), 10000)
  })
  const ans = buf.subarray(0, n).toString().trim().toLowerCase()
  return ans === 'y' || ans === 'yes'
}

async function runRestore(args, log) {
  const cfg = resolveRestoreConfig(args)
  if (!args.from) throw new Error('restore 需要 --from <备份文件>')
  if (!existsSync(args.from)) throw new Error(`备份文件不存在：${args.from}`)
  const target = args.to ?? cfg.defaultDb

  // 探测（dry-run 与真恢复共用，保证打印的计划就是执行的计划）
  const resolved = resolveDatabase([
    { dir: cfg.engineDir, module: cfg.betterSqlite3Module },
    { dir: repoRoot(), module: cfg.betterSqlite3Module },
  ])
  const Database = resolved?.Database ?? null
  if (!Database && !(await sqlite3CliAvailable(cfg.cliBin))) {
    throw new Error('better-sqlite3 与 sqlite3 CLI 都不可用，无法校验备份')
  }

  const backupSnap = await snapshotDb({ Database, cliBin: cfg.cliBin, dbPath: args.from })
  if (backupSnap.integrity !== 'ok') {
    throw new Error(`备份完整性不 ok（integrity_check=${backupSnap.integrity}），拒绝恢复：${args.from}`)
  }

  const targetExisted = existsSync(target)
  const targetEmpty = targetExisted && statSync(target).size === 0
  const wasActive = await serviceActive(cfg.systemctl, cfg.service)
  const manageDecision = shouldManageService({
    explicitService: args.service ?? null,
    noService: args.noService,
    target,
    defaultDb: cfg.defaultDb,
    serviceActive: wasActive,
  })
  const manage = manageDecision.manage
  const sidecars = sidecarPaths(target).filter((p) => existsSync(p))
  const safetyCopy = targetExisted && !args.noSafetyCopy
    ? safetyCopyPath(target, env_dataDir())
    : null

  const plan = buildRestorePlan({
    from: args.from,
    target,
    wasActive,
    manage,
    manageReason: manageDecision.reason,
    service: manage ? cfg.service : null,
    safetyCopy,
    sidecars,
    targetExisted,
    targetEmpty,
  })

  for (const line of renderPlan(plan)) log(`[sac-restore] ${line}`)

  if (args.dryRun) {
    log('[sac-restore] dry-run：以上为计划，未做任何写入')
    if (args.json) console.log(JSON.stringify({ mode: 'dry-run', plan }, null, 2))
    return { plan }
  }

  if (targetExisted && !targetEmpty && !args.yes) {
    const ok = await confirm(`将覆盖现有库 ${target}，继续？`)
    if (!ok) throw new Error('未确认，取消恢复')
  }

  // 1) 安全副本
  if (safetyCopy) {
    mkdirSync(path.dirname(safetyCopy), { recursive: true })
    copyFileSync(target, safetyCopy)
    chmodSync(safetyCopy, statSync(target).mode)
    fsyncFile(safetyCopy)
    log(`[sac-restore] 安全副本 ${safetyCopy}（${statSync(safetyCopy).size} 字节）`)
  }

  // 2) 停服务
  if (manage) {
    log(`[sac-restore] 停服务 ${cfg.service}`)
    await execFileAsync(cfg.systemctl, ['--user', 'stop', cfg.service])
    if (await serviceActive(cfg.systemctl, cfg.service)) {
      throw new Error(`${cfg.service} stop 后仍 active，中止恢复（不换文件）`)
    }
  }

  try {
    // 3) 删 sidecar（属于旧库，留着会把新库错误回滚）
    for (const p of sidecars) {
      rmSync(p, { force: false })
      log(`[sac-restore] 删除 sidecar ${p}`)
    }

    // 4) 原子替换：备份 → 目标旁临时文件（fsync）→ rename
    const tmp = `${target}.restore-tmp-${process.pid}`
    copyFileSync(args.from, tmp)
    chmodSync(tmp, statSync(args.from).mode)
    fsyncFile(tmp)
    renameSync(tmp, target)
    fsyncDir(path.dirname(target))
    log(`[sac-restore] 已替换 ${target}（${statSync(target).size} 字节，来自 ${path.basename(args.from)}）`)

    // 5) 拉起服务
    if (manage) {
      log(`[sac-restore] 拉起服务 ${cfg.service}（轮询 ${cfg.startTries}×${cfg.startIntervalMs}ms）`)
      await execFileAsync(cfg.systemctl, ['--user', 'start', cfg.service])
      const up = await waitServiceActive(cfg.systemctl, cfg.service, cfg.startTries, cfg.startIntervalMs)
      if (!up) throw new Error(`${cfg.service} start 后 ${cfg.startTries} 次轮询内未 active——恢复已换文件但服务未就绪，人工介入`)
      log(`[sac-restore] 服务已 active`)
    }
  } catch (err) {
    if (manage) {
      log(`[sac-restore] 出错：${err.message}；尝试把服务拉回原状态`)
      try { await execFileAsync(cfg.systemctl, ['--user', 'start', cfg.service]) } catch { /* 尽力而为 */ }
    }
    throw err
  }

  // 6) 恢复后校验
  const restoredSnap = await snapshotDb({ Database, cliBin: cfg.cliBin, dbPath: target })
  if (restoredSnap.integrity !== 'ok') {
    throw new Error(`恢复后 integrity_check=${restoredSnap.integrity}——目标库可疑，安全副本在 ${safetyCopy ?? '（未创建）'}`)
  }
  log(`[sac-restore] 恢复后 integrity=ok（pages=${restoredSnap.pageCount}，tables=${Object.keys(restoredSnap.tables).length}）`)

  let cmp = null
  const against = args.against
  if (against) {
    const refSnap = await snapshotDb({ Database, cliBin: cfg.cliBin, dbPath: against })
    if (refSnap.integrity !== 'ok') throw new Error(`参照库 ${against} integrity=${refSnap.integrity}，无法对账`)
    cmp = compareRowCounts(refSnap.tables, restoredSnap.tables)
    if (!cmp.allEqual) {
      for (const line of renderRowComparison(cmp)) log(`[sac-restore] ${line}`)
      throw new Error(`行数对比不一致（${cmp.tables.filter((r) => !r.equal).length} 张表）`)
    }
    log(`[sac-restore] 行数对比一致（${cmp.tables.length} 张表全等）`)
  }

  if (args.json) console.log(JSON.stringify({ mode: 'restore', plan, restored: restoredSnap, comparison: cmp }, null, 2))
  return { plan, restoredSnap, cmp }
}

function env_dataDir() {
  return process.env.SAC_BACKUP_DATA_DIR ?? '/home/hotjp/Work/stratix-autopilot-data'
}

async function runVerify(args, log) {
  const cfg = resolveRestoreConfig(args)
  const dbPath = args.db ?? cfg.defaultDb
  if (!existsSync(dbPath)) throw new Error(`库不存在：${dbPath}`)

  const resolved = resolveDatabase([
    { dir: cfg.engineDir, module: cfg.betterSqlite3Module },
    { dir: repoRoot(), module: cfg.betterSqlite3Module },
  ])
  const Database = resolved?.Database ?? null
  if (!Database && !(await sqlite3CliAvailable(cfg.cliBin))) {
    throw new Error('better-sqlite3 与 sqlite3 CLI 都不可用')
  }

  const snap = await snapshotDb({ Database, cliBin: cfg.cliBin, dbPath })
  log(`[sac-verify] ${dbPath}`)
  log(`[sac-verify] integrity=${snap.integrity} pages=${snap.pageCount} pageSize=${snap.pageSize} tables=${Object.keys(snap.tables).length}`)

  let cmp = null
  if (args.against) {
    const refSnap = await snapshotDb({ Database, cliBin: cfg.cliBin, dbPath: args.against })
    if (refSnap.integrity !== 'ok') throw new Error(`参照库 ${args.against} integrity=${refSnap.integrity}`)
    log(`[sac-verify] 对账参照：${args.against}（integrity=${refSnap.integrity}）`)
    cmp = compareRowCounts(refSnap.tables, snap.tables)
    for (const line of renderRowComparison(cmp)) log(`[sac-verify] ${line}`)
    if (!cmp.allEqual) {
      const bad = cmp.tables.filter((r) => !r.equal).map((r) => r.table)
      throw new Error(`行数对比不一致：${bad.join(', ')}`)
    }
    log(`[sac-verify] 全表行数一致（${cmp.tables.length} 张）`)
  } else {
    for (const [t, n] of Object.entries(snap.tables).sort()) log(`  ${t}: ${n}`)
  }

  if (args.json) console.log(JSON.stringify({ db: dbPath, snapshot: snap, comparison: cmp }, null, 2))
  if (snap.integrity !== 'ok') return 1
  return 0
}

const HELP_TEXT = `\
用法：
  node scripts/sac-restore.mjs restore --from <备份文件> [--to <目标库路径>] [--dry-run]
                                       [--yes] [--no-service] [--service <unit>]
                                       [--no-safety-copy] [--against <参照库>] [--json]
  node scripts/sac-restore.mjs verify --db <库路径> [--against <参照库>] [--json]
  node scripts/sac-restore.mjs help

restore：先验后动（坏备份拒绝），生产库自动 stop→换文件→start（--no-service 关闭），
  安全副本 + 原子替换 + sidecar 清理 + 恢复后 integrity_check + --against 行数对账。
verify：integrity_check + 全表行数；--against 出两库行数 diff。
详看 docs/SAC-BACKUP.md 与本文件头注释。
`

export async function main(argv, log = (s) => console.log(s)) {
  const args = parseRestoreArgs(argv)
  const cmd = args.help ? 'help' : (args._[0] ?? 'help')
  if (cmd === 'help') {
    log(HELP_TEXT)
    return 0
  }
  if (cmd === 'restore') {
    await runRestore(args, log)
    return 0
  }
  if (cmd === 'verify') {
    return runVerify(args, log)
  }
  throw new Error(`未知子命令 ${cmd}（可用：restore / verify / help）`)
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main(process.argv.slice(2)).then(
    (rc) => process.exitCode = rc,
    (err) => {
      console.error(`[sac-restore] 失败：${err.message}`)
      process.exitCode = 1
    },
  )
}

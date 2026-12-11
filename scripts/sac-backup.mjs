#!/usr/bin/env node
/**
 * SAC 引擎库定时备份（C36）
 * ---------------------------------------------------------------------------
 * 给 stratix-autopilot 引擎的 SQLite 库（dataDir/stratix.db.sqlite）做定时备份：
 * 保留最近 N=24 份，落清单 manifest.json，备份后自验完整性。
 *
 * 用法：
 *   node scripts/sac-backup.mjs backup [--data-dir <dir>] [--db <path>] [--out-dir <dir>]
 *                                      [--keep <N>] [--json]
 *   node scripts/sac-backup.mjs install-units [--node <路径>]
 *   node scripts/sac-backup.mjs help
 *   （子命令缺省 = backup，systemd 单元的 ExecStart 即 `... sac-backup.mjs backup`）
 *
 * 备份方法（按可用性自动选择，三档）：
 *   1. better-sqlite3 `db.backup()` —— 引擎同款驱动（stratix-autopilot 用的是
 *      better-sqlite3，非 sql.js），走 SQLite Online Backup API：备份期间源库可持续
 *      写入，API 自动重拷被并发写入弄脏的页，副本一致性由 SQLite 保证。首选。
 *      模块按两个候选目录依序探测：SAC_BACKUP_ENGINE_DIR（缺省引擎检出）→ 本仓检出
 *      （scripts/ 的上级目录）。注意绑定是懒加载的，require 成功不算数，必须以
 *      `new Database(':memory:')` 真建连为准——引擎检出绑定按引擎 node ABI 编译
 *      （node 24），本仓绑定按工具链 node ABI 编译（23.11.1），谁跟当前 node 合拍谁赢。
 *   2. sqlite3 CLI `.backup` —— 同样走 Online Backup API（要求 /usr/bin/sqlite3 存在）。
 *      两处绑定都不可用时的兜底。
 *   3. 文件级 copy —— 最后兜底，仅当库里没有未并入主库的 WAL 内容时才允许
 *      （见下「WAL 注意事项」）；副本必须通过 integrity_check，不通过即删件报错。
 *
 * WAL 注意事项（两档说明，写进 docs/SAC-BACKUP.md）：
 *   · 生产库实测 journal_mode=delete（2026-12-11 只读查询确认），平时没有 -wal 文件。
 *   · 若引擎未来切到 WAL：backup API / sqlite3 CLI 两档会自动把 -wal 内容并入副本，
 *     无需额外动作；唯独「文件级 copy」必须先做 `PRAGMA wal_checkpoint(TRUNCATE)`
 *     （或把 -wal/-shm 与主库一起拷走且写者停手），否则副本缺最新事务。
 *     本脚本对 file-copy 档检测到非空 -wal 文件时直接拒绝，宁可失败不出坏备份。
 *
 * 保留策略：
 *   只认本脚本自己产出的 `stratix-hourly-YYYYMMDD-HHMMSS.sqlite` 命名；其余文件
 *   （既有迁移备份 stratix-pre-*、pre-restart-* 目录等）一律不碰。按创建序保留
 *   最新 N=24 份（--keep 可调），其余删除；manifest.json 同步收口。
 *
 * 清单（manifest.json，原子写）：
 *   { updatedAt, sourceDb, outDir, keep, backups: [{ file, createdAt, sizeBytes,
 *     method, integrity, pageCount, pageSize, tableCount, durationMs }] }
 *   只列当前仍存在的备份文件；stdout 人读清单，--json 出整份 manifest。
 *
 * 并发保护：out-dir 下 .lock 目录锁（mkdir 原子），陈锁（>10 分钟）接管；
 *   文件名带秒级时间戳，同秒重跑自动加毫秒后缀，不互踩。
 *
 * 设计约束（承 scripts/sac-release.mjs 同款纪律）：
 *   · 纯函数（保留策略 / 方法选择 / 清单渲染）从本文件 export，用例直接测；
 *   · 环境变量注入外部依赖（给端到端用例与特殊现场用）：
 *       SAC_BACKUP_DATA_DIR      dataDir，缺省 /home/hotjp/Work/stratix-autopilot-data
 *                                （stratix-autopilot.service 的 STRATIX_DATA_DIR）
 *       SAC_BACKUP_DB            库路径，缺省 <dataDir>/stratix.db.sqlite
 *       SAC_BACKUP_OUT_DIR       备份目录，缺省 <dataDir>/backups/hourly
 *       SAC_BACKUP_KEEP          保留份数，缺省 24
 *       SAC_BACKUP_ENGINE_DIR    better-sqlite3 解析基准目录，缺省 /home/hotjp/Work/stratix-autopilot
 *       SAC_BACKUP_BETTER_SQLITE3 模块名，缺省 better-sqlite3
 *       SAC_BACKUP_SQLITE3       sqlite3 CLI 可执行文件，缺省 sqlite3
 *   · 门禁真实可失败：备份方法三档全不可用 / 副本 integrity 不 ok / 源库不存在
 *     ⇒ 退出码 1，且坏副本不留地。
 */
import { createRequire } from 'node:module'
import { execFile } from 'node:child_process'
import {
  copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync,
  statSync, unlinkSync, chmodSync, renameSync, writeSync,
  openSync, closeSync, fdatasyncSync,
} from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

const BACKUP_NAME_RE = /^stratix-hourly-\d{8}-\d{6}(?:-\d{3})?\.sqlite$/
const LOCK_STALE_MS = 10 * 60 * 1000

/* ------------------------------------------------------------------ 纯函数 */

/** 按创建序保留最新 keep 份；只认本脚本命名，其余文件不动。 */
export function pickExpired(names, keep) {
  const ours = names.filter((n) => BACKUP_NAME_RE.test(n))
  ours.sort()
  const kept = ours.slice(-keep)
  const expired = ours.slice(0, Math.max(0, ours.length - keep))
  return { kept, expired }
}

/** 备份方法三选一：驱动可用性优先于 CLI，CLI 优先于文件拷贝。 */
export function chooseBackupMethod({ betterSqlite3, sqlite3Cli, walDirty }) {
  if (betterSqlite3) return 'better-sqlite3'
  if (sqlite3Cli) return 'sqlite3-cli'
  if (walDirty) {
    throw new Error(
      'WAL 有未并入内容（-wal 非空）：文件级 copy 会出缺事务的坏副本，拒绝备份；' +
      '装 better-sqlite3 或 sqlite3 CLI 后重试',
    )
  }
  return 'file-copy'
}

/** 目标文件名：秒级时间戳，同秒已存在则加毫秒后缀防互踩。 */
export function backupFileName(nowMs, existingNames = []) {
  const d = new Date(nowMs)
  const p = (n, w = 2) => String(n).padStart(w, '0')
  const base =
    `stratix-hourly-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}` +
    `-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
  if (!existingNames.includes(`${base}.sqlite`)) return `${base}.sqlite`
  let ms = d.getMilliseconds()
  let name = `${base}-${p(ms, 3)}.sqlite`
  while (existingNames.includes(name)) {
    ms = (ms + 1) % 1000
    name = `${base}-${p(ms, 3)}.sqlite`
  }
  return name
}

/** 人读清单（stdout 用）：一文件一行，最老在上。 */
export function renderBackupList(entries) {
  if (entries.length === 0) return ['（还没有备份）']
  const lines = []
  for (const e of entries) {
    const age = e.createdAt ? ageLabel(Date.now() - e.createdAt) : '?'
    lines.push(
      `${e.file}  ${fmtSize(e.sizeBytes)}  ${age}  ${e.method}  integrity=${e.integrity}`,
    )
  }
  return lines
}

function ageLabel(ms) {
  const min = Math.floor(ms / 60000)
  if (min < 1) return '刚刚'
  if (min < 60) return `${min} 分钟前`
  const h = Math.floor(min / 60)
  if (h < 48) return `${h} 小时前`
  return `${Math.floor(h / 24)} 天前`
}

function fmtSize(n) {
  if (n == null) return '?'
  if (n < 1024) return `${n}B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)}K`
  return `${(n / 1024 / 1024).toFixed(1)}M`
}

/* -------------------------------------------------- 外部依赖探测（可注入） */

/**
 * better-sqlite3 绑定按安装时的 node ABI 编译且懒加载，require 成功不代表可用，
 * 必须真建一次 :memory: 连接才算。candidates = [{dir, module}]，按序探测。
 */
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
  return path.resolve(path.dirname(fileURLToSelf()), '..')
}

async function sqlite3CliAvailable(bin) {
  try {
    await execFileAsync(bin, ['--version'])
    return true
  } catch {
    return false
  }
}

/** WAL 是否有未并入主库的内容：-wal 文件存在且非空即算脏。 */
function walDirty(dbPath) {
  const wal = `${dbPath}-wal`
  try {
    return statSync(wal).size > 0
  } catch {
    return false
  }
}

/* ------------------------------------------------------- 三档备份实现 */

async function backupViaBetterSqlite3({ Database, src, dest }) {
  const db = new Database(src, { readonly: true, fileMustExist: true })
  try {
    await db.backup(dest) // Online Backup API：写者可并发，自动重拷脏页
  } finally {
    db.close()
  }
}

async function backupViaSqlite3Cli({ bin, src, dest }) {
  // dot-command 的参数自带引号解析，路径统一单引号包裹并转义内部单引号
  const destArg = `'${dest.replaceAll("'", `'\\''`)}'`
  await execFileAsync(bin, [src, `.backup ${destArg}`])
}

function backupViaFileCopy({ src, dest }) {
  copyFileSync(src, dest)
  chmodSync(dest, statSync(src).mode)
}

/* ------------------------------------------------------------ 完整性自验 */

async function verifyBackupCopy({ Database, bin, dest }) {
  if (Database) return verifyWithBetterSqlite3(Database, dest)
  return verifyWithCli(bin, dest)
}

async function verifyWithBetterSqlite3(Database, dest) {
  const db = new Database(dest, { readonly: true, fileMustExist: true })
  try {
    const integrity = db.pragma('integrity_check', { simple: true })
    const pageCount = db.pragma('page_count', { simple: true })
    const pageSize = db.pragma('page_size', { simple: true })
    const tableCount = db
      .prepare(`SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table'`)
      .get().n
    return { integrity: String(integrity), pageCount, pageSize, tableCount }
  } finally {
    db.close()
  }
}

async function verifyWithCli(bin, dest) {
  const { stdout } = await execFileAsync(bin, [dest, 'PRAGMA integrity_check;'])
  const integrity = stdout.trim().split('\n')[0]
  const { stdout: pages } = await execFileAsync(bin, [
    dest,
    'PRAGMA page_count; PRAGMA page_size;',
  ])
  const [pageCount, pageSize] = pages
    .trim()
    .split('\n')
    .map((s) => parseInt(s.trim(), 10))
  const { stdout: tables } = await execFileAsync(bin, [
    dest,
    `SELECT COUNT(*) FROM sqlite_master WHERE type='table';`,
  ])
  return {
    integrity,
    pageCount: pageCount || null,
    pageSize: pageSize || null,
    tableCount: parseInt(tables.trim(), 10) || null,
  }
}

/* ------------------------------------------------------------------ 目录锁 */

function acquireLock(outDir) {
  const lockDir = path.join(outDir, '.lock')
  try {
    mkdirSync(lockDir)
    return lockDir
  } catch (err) {
    if (err.code !== 'EEXIST') throw err
    const age = Date.now() - statSync(lockDir).mtimeMs
    if (age > LOCK_STALE_MS) {
      // 陈锁接管：上一个持锁进程多半已经死了
      rmSync(lockDir, { recursive: true, force: true })
      mkdirSync(lockDir)
      return lockDir
    }
    throw new Error(`另一个备份进程正持有锁 ${lockDir}（${Math.round(age / 1000)}s 前取得）`)
  }
}

/* ------------------------------------------------------------- 主流程 */

export function parseArgs(argv) {
  const args = { _: [] }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--json') args.json = true
    else if (a === '--data-dir') args.dataDir = argv[++i]
    else if (a === '--db') args.db = argv[++i]
    else if (a === '--out-dir') args.outDir = argv[++i]
    else if (a === '--keep') args.keep = parseInt(argv[++i], 10)
    else if (a === '--node') args.node = argv[++i]
    else if (a === '--help' || a === '-h') args.help = true
    else args._.push(a)
  }
  return args
}

export function resolveConfig(args, env = process.env) {
  const dataDir = args.dataDir ?? env.SAC_BACKUP_DATA_DIR ?? '/home/hotjp/Work/stratix-autopilot-data'
  const db = args.db ?? env.SAC_BACKUP_DB ?? path.join(dataDir, 'stratix.db.sqlite')
  const outDir = args.outDir ?? env.SAC_BACKUP_OUT_DIR ?? path.join(dataDir, 'backups', 'hourly')
  const keep = args.keep ?? (env.SAC_BACKUP_KEEP ? parseInt(env.SAC_BACKUP_KEEP, 10) : 24)
  if (!Number.isInteger(keep) || keep < 1) {
    throw new Error(`--keep 必须是正整数，得到 ${args.keep ?? env.SAC_BACKUP_KEEP}`)
  }
  return {
    db,
    outDir,
    keep,
    engineDir: env.SAC_BACKUP_ENGINE_DIR ?? '/home/hotjp/Work/stratix-autopilot',
    betterSqlite3Module: env.SAC_BACKUP_BETTER_SQLITE3 ?? 'better-sqlite3',
    sqlite3Bin: env.SAC_BACKUP_SQLITE3 ?? 'sqlite3',
  }
}

async function runBackup(args, log) {
  const cfg = resolveConfig(args)
  if (!existsSync(cfg.db)) {
    throw new Error(`源库不存在：${cfg.db}（确认 dataDir 与服务环境一致）`)
  }

  mkdirSync(cfg.outDir, { recursive: true })
  const lockDir = acquireLock(cfg.outDir)

  try {
    const resolved = resolveDatabase([
      { dir: cfg.engineDir, module: cfg.betterSqlite3Module },
      { dir: repoRoot(), module: cfg.betterSqlite3Module },
    ])
    const Database = resolved?.Database ?? null
    const hasCli = await sqlite3CliAvailable(cfg.sqlite3Bin)
    const method = chooseBackupMethod({
      betterSqlite3: Database != null,
      sqlite3Cli: hasCli,
      walDirty: walDirty(cfg.db),
    })

    const existing = readdirSync(cfg.outDir)
    const dest = path.join(cfg.outDir, backupFileName(Date.now(), existing))
    const startedAt = Date.now()

    if (method === 'better-sqlite3') {
      await backupViaBetterSqlite3({ Database, src: cfg.db, dest })
    } else if (method === 'sqlite3-cli') {
      await backupViaSqlite3Cli({ bin: cfg.sqlite3Bin, src: cfg.db, dest })
    } else {
      log(`[sac-backup] 警告：降级为文件级 copy（库静默才安全，副本将过完整性自验）`)
      backupViaFileCopy({ src: cfg.db, dest })
    }

    const verify = await verifyBackupCopy({
      Database,
      bin: cfg.sqlite3Bin,
      dest,
    })
    if (verify.integrity !== 'ok') {
      unlinkSync(dest) // 坏副本不留地
      throw new Error(`备份副本 integrity_check=${verify.integrity}，已删除坏副本：${dest}`)
    }

    // 保留策略收口 + manifest 原子更新
    const { expired } = pickExpired(readdirSync(cfg.outDir), cfg.keep)
    const pruned = []
    for (const name of expired) {
      unlinkSync(path.join(cfg.outDir, name))
      pruned.push(name)
    }

    const manifest = writeManifest({
      outDir: cfg.outDir,
      sourceDb: cfg.db,
      keep: cfg.keep,
      entry: {
        file: path.basename(dest),
        createdAt: startedAt,
        sizeBytes: statSync(dest).size,
        method,
        integrity: verify.integrity,
        pageCount: verify.pageCount,
        pageSize: verify.pageSize,
        tableCount: verify.tableCount,
        durationMs: Date.now() - startedAt,
      },
      pruned,
    })

    log(`[sac-backup] method=${method}${resolved ? `（binding from ${resolved.from}）` : ''} src=${cfg.db}`)
    log(`[sac-backup] 备份完成 ${dest}（${fmtSize(statSync(dest).size)}，${manifest.current.durationMs}ms）`)
    log(`[sac-backup] integrity=${verify.integrity} pages=${verify.pageCount} tables=${verify.tableCount}`)
    if (pruned.length > 0) log(`[sac-backup] 清理过期 ${pruned.length} 份：${pruned.join(', ')}`)
    log(`[sac-backup] 保留 ${manifest.backups.length}/${cfg.keep} 份，清单 ${path.join(cfg.outDir, 'manifest.json')}`)
    if (args.json) console.log(JSON.stringify(manifest, null, 2))
    return manifest
  } finally {
    rmSync(lockDir, { recursive: true, force: true })
  }
}

function readManifest(outDir) {
  const p = path.join(outDir, 'manifest.json')
  if (!existsSync(p)) return null
  try {
    return JSON.parse(readFileSync(p, 'utf8'))
  } catch {
    return null
  }
}

function writeManifest({ outDir, sourceDb, keep, entry, pruned }) {
  const prev = readManifest(outDir)
  const byFile = new Map((prev?.backups ?? []).map((b) => [b.file, b]))
  byFile.set(entry.file, entry)
  for (const name of pruned) byFile.delete(name)
  // 只列仍存在的文件，最老在前
  const backups = [...byFile.values()]
    .filter((b) => existsSync(path.join(outDir, b.file)))
    .sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0))
  const manifest = {
    version: 1,
    updatedAt: new Date().toISOString(),
    sourceDb,
    outDir,
    keep,
    backups,
    current: entry,
  }
  const tmp = path.join(outDir, `manifest.json.tmp-${process.pid}`)
  writeFileSyncFsync(tmp, JSON.stringify(manifest, null, 2))
  renameSync(tmp, path.join(outDir, 'manifest.json'))
  return manifest
}

function writeFileSyncFsync(p, text) {
  const fd = openSync(p, 'w')
  try {
    writeSync(fd, text)
    fdatasyncSync(fd)
  } finally {
    closeSync(fd)
  }
}

/* ------------------------------------------------------- systemd 单元安装 */

const UNIT_SERVICE = (node, script) => `\
[Unit]
Description=Stratix 引擎库定时备份（每小时，保留 24 份）
Documentation=file:///home/hotjp/Work/stratix-sac-c36/docs/SAC-BACKUP.md

[Service]
Type=oneshot
ExecStart=${node} ${script} backup
SyslogIdentifier=stratix-backup
TimeoutStartSec=300
`

const UNIT_TIMER = `\
[Unit]
Description=Stratix 引擎库每小时备份（stratix-backup.service）
Documentation=file:///home/hotjp/Work/stratix-sac-c36/docs/SAC-BACKUP.md

[Timer]
OnCalendar=hourly
Persistent=true
AccuracySec=1min
Unit=stratix-backup.service

[Install]
WantedBy=timers.target
`

async function runInstallUnits(args, log) {
  const configHome = process.env.XDG_CONFIG_HOME ?? path.join(os.homedir(), '.config')
  const dataHome = process.env.XDG_DATA_HOME ?? path.join(os.homedir(), '.local', 'share')
  const dataHomeDir = path.join(dataHome, 'stratix-backup')
  const unitDir = path.join(configHome, 'systemd', 'user')
  const self = fileURLToSelf()
  const node = args.node ?? process.execPath

  mkdirSync(dataHomeDir, { recursive: true })
  mkdirSync(unitDir, { recursive: true })

  // 脚本装到稳定路径（git worktree 会被清理，单元文件必须不依赖检出）
  const installedScript = path.join(dataHomeDir, 'sac-backup.mjs')
  copyFileSync(self, installedScript)
  chmodSync(installedScript, 0o755)

  const servicePath = path.join(unitDir, 'stratix-backup.service')
  const timerPath = path.join(unitDir, 'stratix-backup.timer')
  writeFileSyncFsync(servicePath, UNIT_SERVICE(node, installedScript))
  writeFileSyncFsync(timerPath, UNIT_TIMER)

  log(`[sac-backup] 脚本已安装 ${installedScript}（node=${node}）`)
  log(`[sac-backup] 单元已写入 ${servicePath} / ${timerPath}`)

  const systemctl = process.env.SAC_BACKUP_SYSTEMCTL ?? 'systemctl'
  await execFileAsync(systemctl, ['--user', 'daemon-reload'])
  await execFileAsync(systemctl, ['--user', 'enable', '--now', 'stratix-backup.timer'])
  log(`[sac-backup] stratix-backup.timer 已 enable --now`)
  return { installedScript, servicePath, timerPath }
}

function fileURLToSelf() {
  return fileURLToPath(import.meta.url)
}

/* ------------------------------------------------------------------ 入口 */

const HELP_TEXT = `\
用法：
  node scripts/sac-backup.mjs backup [--data-dir <dir>] [--db <path>] [--out-dir <dir>]
                                     [--keep <N>] [--json]
  node scripts/sac-backup.mjs install-units [--node <路径>]
  node scripts/sac-backup.mjs help

子命令：
  backup         备份引擎 SQLite 库（保留最近 N=24 份，落 manifest.json，备份后自验完整性）
  install-units  把本脚本装到 ~/.local/share/stratix-backup/ 并写入
                 ~/.config/systemd/user/stratix-backup.{service,timer}，enable --now
  help           本说明

备份方法三档自动选择：better-sqlite3 db.backup()（引擎同款驱动，Online Backup API）
  > sqlite3 CLI .backup（同 API）> 文件级 copy（WAL 脏时拒绝；副本必须过 integrity_check）。
详看 docs/SAC-BACKUP.md 与本文件头注释。
`

export async function main(argv, log = (s) => console.log(s)) {
  const args = parseArgs(argv)
  const cmd = args.help ? 'help' : (args._[0] ?? 'backup')
  if (cmd === 'help') {
    log(HELP_TEXT)
    return 0
  }
  if (cmd === 'backup') {
    await runBackup(args, log)
    return 0
  }
  if (cmd === 'install-units') {
    await runInstallUnits(args, log)
    return 0
  }
  throw new Error(`未知子命令 ${cmd}（可用：backup / install-units / help）`)
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main(process.argv.slice(2)).then(
    (rc) => process.exitCode = rc,
    (err) => {
      console.error(`[sac-backup] 失败：${err.message}`)
      process.exitCode = 1
    },
  )
}

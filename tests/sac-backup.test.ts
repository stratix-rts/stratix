/**
 * SAC 备份/恢复（scripts/sac-backup.mjs + scripts/sac-restore.mjs，C36）用例。
 *
 * 两块（jest 是 CJS、不收 .mjs，同 sac-smoke-full 口径）：
 *   · 纯函数（保留策略 / 方法选择 / 文件名 / 编排判定 / 计划构造与渲染 / 行数对比 /
 *     安全副本路径 / 配置解析）—— 经 `node --input-type=module -e` 注入真实模块断言；
 *   · 编排（备份 + 保留收口 / 恢复 + 对账 / 坏备份拒收 / dry-run 零写入 / systemctl
 *     stub 服务编排 / 覆盖确认门槛）—— 子进程跑真脚本，夹具库在临时目录，全程
 *     不碰生产 dataDir（生产默认值不参与，路径全部显式传入）。
 *
 * 不连真实引擎、不停生产服务（真机演练由 C36 报告的一次实跑闭环）；不 skip。
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, chmodSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

const BACKUP_SCRIPT = path.resolve(__dirname, '..', 'scripts', 'sac-backup.mjs')
const RESTORE_SCRIPT = path.resolve(__dirname, '..', 'scripts', 'sac-restore.mjs')
const NODE = process.execPath

interface RunResult {
  rc: number | null
  stdout: string
  stderr: string
}

function run(cmd: string, args: string[], env: Record<string, string> = {}): Promise<RunResult> {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, {
      env: { ...process.env, ...env },
      cwd: path.dirname(BACKUP_SCRIPT),
    })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (d) => (stdout += d))
    child.stderr.on('data', (d) => (stderr += d))
    child.on('close', (rc) => resolve({ rc, stdout, stderr }))
  })
}

/** 经 node ESM 子进程调真模块的纯函数（jest CJS 不能直接 import .mjs，同 sac-smoke-full 口径）。 */
async function runPure(expr: string): Promise<unknown> {
  const code =
    `import * as backup from ${JSON.stringify(BACKUP_SCRIPT)};\n` +
    `import * as restore from ${JSON.stringify(RESTORE_SCRIPT)};\n` +
    `${expr}\n`
  const r = await run(NODE, ['--input-type=module', '-e', code])
  expect(r.stderr).toBe('')
  return JSON.parse(r.stdout)
}

/** 建一个两表夹具库（t1=3 行 / t2=2 行），父目录不存在则先建。 */
function makeFixtureDb(dbPath: string): void {
  mkdirSync(path.dirname(dbPath), { recursive: true })
  const args = [
    dbPath,
    'CREATE TABLE t1(id INTEGER PRIMARY KEY, v TEXT);' +
      "INSERT INTO t1(v) VALUES ('a'),('b'),('c');" +
      'CREATE TABLE t2(id INTEGER);' +
      'INSERT INTO t2 VALUES (1),(2);',
  ]
  const { spawnSync } = require('node:child_process') as typeof import('node:child_process')
  const r = spawnSync('sqlite3', args)
  expect(r.status).toBe(0)
}

let workdir: string

beforeEach(() => {
  workdir = mkdtempSync(path.join(tmpdir(), 'c36-'))
})

afterEach(() => {
  rmSync(workdir, { recursive: true, force: true })
})

/* ------------------------------------------------------------ 纯函数 */

describe('sac-backup 纯函数', () => {
  test('pickExpired 只认本脚本命名、按名序保留最新 keep 份', async () => {
    const out = (await runPure(`
      const names = [
        'stratix-hourly-20261210-100000.sqlite',
        'stratix-hourly-20261210-090000.sqlite',
        'stratix-hourly-20261210-110000.sqlite',
        'manifest.json', 'pre-restart-x.sqlite', 'stratix-pre-v18.sqlite',
      ];
      console.log(JSON.stringify(backup.pickExpired(names, 2)));
    `)) as { kept: string[]; expired: string[] }
    expect(out.kept).toEqual(['stratix-hourly-20261210-100000.sqlite', 'stratix-hourly-20261210-110000.sqlite'])
    expect(out.expired).toEqual(['stratix-hourly-20261210-090000.sqlite'])
    // 非本脚本命名的文件既不保留也不清理
    expect(out.kept.join()).not.toContain('stratix-pre-v18')
  })

  test('chooseBackupMethod：驱动 > CLI > 文件拷贝；WAL 脏且无驱动/CLI 拒绝', async () => {
    const out = (await runPure(`
      const r = [
        backup.chooseBackupMethod({ betterSqlite3: true, sqlite3Cli: true, walDirty: false }),
        backup.chooseBackupMethod({ betterSqlite3: false, sqlite3Cli: true, walDirty: true }),
        backup.chooseBackupMethod({ betterSqlite3: false, sqlite3Cli: false, walDirty: false }),
      ];
      const threw = (() => { try {
        backup.chooseBackupMethod({ betterSqlite3: false, sqlite3Cli: false, walDirty: true });
        return false; } catch { return true; } })();
      console.log(JSON.stringify({ r, threw }));
    `)) as { r: string[]; threw: boolean }
    expect(out.r).toEqual(['better-sqlite3', 'sqlite3-cli', 'file-copy'])
    expect(out.threw).toBe(true)
  })

  test('backupFileName：秒级命名；同秒重跑加毫秒后缀不互踩', async () => {
    const out = (await runPure(`
      const t = Date.parse('2026-12-11T22:49:23') + 500; // 本地时区断言只看数字形状
      const names = ['stratix-hourly-20261210-100000.sqlite'];
      console.log(JSON.stringify([
        backup.backupFileName(Date.parse('2026-12-11T22:49:23'), []),
        backup.backupFileName(Date.parse('2026-12-11T22:49:23'), ['stratix-hourly-20261211-224923.sqlite']),
        backup.backupFileName(Date.parse('2026-12-11T22:49:23'), ['stratix-hourly-20261211-224923.sqlite', 'stratix-hourly-20261211-224923-000.sqlite']),
      ]));
    `)) as string[]
    expect(out[0]).toMatch(/^stratix-hourly-\d{8}-\d{6}\.sqlite$/)
    expect(out[0]).toBe('stratix-hourly-20261211-224923.sqlite')
    expect(out[1]).toMatch(/^stratix-hourly-20261211-224923-\d{3}\.sqlite$/)
    expect(out[1]).not.toBe(out[2])
  })

  test('resolveConfig：默认值对齐生产现场，--keep 非法拒绝', async () => {
    const out = (await runPure(`
      let threw = false;
      try { backup.resolveConfig({ keep: 0 }); } catch { threw = true; }
      console.log(JSON.stringify({
        keep: backup.resolveConfig({}, { SAC_BACKUP_DATA_DIR: '/d' }).keep,
        db: backup.resolveConfig({}, { SAC_BACKUP_DATA_DIR: '/d' }).db,
        outDir: backup.resolveConfig({}, { SAC_BACKUP_DATA_DIR: '/d' }).outDir,
        threw,
      }));
    `)) as { keep: number; db: string; outDir: string; threw: boolean }
    expect(out.keep).toBe(24)
    expect(out.db).toBe('/d/stratix.db.sqlite')
    expect(out.outDir).toBe('/d/backups/hourly')
    expect(out.threw).toBe(true)
  })
})

describe('sac-restore 纯函数', () => {
  test('shouldManageService 四分支', async () => {
    const out = (await runPure(`
      const base = { target: '/d/stratix.db.sqlite', defaultDb: '/d/stratix.db.sqlite', serviceActive: true };
      console.log(JSON.stringify([
        restore.shouldManageService({ ...base, explicitService: null, noService: false }).manage,
        restore.shouldManageService({ ...base, explicitService: null, noService: true }).manage,
        restore.shouldManageService({ ...base, explicitService: 'u.service', noService: false }).manage,
        restore.shouldManageService({ ...base, explicitService: null, noService: false, target: '/tmp/x.sqlite' }).manage,
      ]));
    `)) as boolean[]
    expect(out).toEqual([true, false, true, false])
  })

  test('buildRestorePlan：编排步序 = stop → safety → 删 sidecar → 换件 → start → 校验', async () => {
    const out = (await runPure(`
      const plan = restore.buildRestorePlan({
        from: '/b.sqlite', target: '/d/stratix.db.sqlite', wasActive: true, manage: true,
        manageReason: 'r', service: 'stratix-autopilot.service',
        safetyCopy: '/s.sqlite', sidecars: ['/d/stratix.db.sqlite-wal'],
        targetExisted: true, targetEmpty: false,
      });
      console.log(JSON.stringify({
        steps: plan.steps.map((s) => s.step),
        hasManage: plan.manage === true,
        rendered: restore.renderPlan(plan).length,
      }));
    `)) as { steps: string[]; hasManage: boolean; rendered: number }
    expect(out.steps).toEqual([
      'verify-backup', 'stop-service', 'safety-copy', 'remove-sidecars', 'replace-db', 'start-service', 'verify-target',
    ])
    expect(out.hasManage).toBe(true)
    // 2 行头（目标库 / 服务编排）+ 7 个步骤行
    expect(out.rendered).toBe(9)
  })

  test('compareRowCounts：行数差 / 缺表都算不一致', async () => {
    const out = (await runPure(`
      const same = restore.compareRowCounts({ t1: 3, t2: 2 }, { t1: 3, t2: 2 });
      const diff = restore.compareRowCounts({ t1: 3, t2: 2 }, { t1: 4, t2: 2 });
      const missing = restore.compareRowCounts({ t1: 3, t2: 2 }, { t1: 3 });
      console.log(JSON.stringify({
        sameAll: same.allEqual, diffAll: diff.allEqual, missAll: missing.allEqual,
        diffTable: diff.tables.find((r) => r.table === 't1'),
      }));
    `)) as { sameAll: boolean; diffAll: boolean; missAll: boolean; diffTable: { base: number; restored: number; equal: boolean } }
    expect(out.sameAll).toBe(true)
    expect(out.diffAll).toBe(false)
    expect(out.missAll).toBe(false)
    expect(out.diffTable).toEqual({ table: 't1', base: 3, restored: 4, equal: false })
  })

  test('safetyCopyPath：生产 dataDir 进 backups/pre-restore-*，其他放目标旁', async () => {
    const out = (await runPure(`
      console.log(JSON.stringify([
        restore.safetyCopyPath('/d/stratix.db.sqlite', '/d').includes('backups/pre-restore-'),
        restore.safetyCopyPath('/tmp/x.sqlite', '/d'),
      ]));
    `)) as [boolean, string]
    expect(out[0]).toBe(true)
    expect(out[1]).toMatch(/^\/tmp\/x\.sqlite\.pre-restore-/)
  })

  test('sidecarPaths 覆盖 journal/wal/shm 三件', async () => {
    const out = (await runPure(`console.log(JSON.stringify(restore.sidecarPaths('/d/x.sqlite')))`)) as string[]
    expect(out).toEqual(['/d/x.sqlite-journal', '/d/x.sqlite-wal', '/d/x.sqlite-shm'])
  })
})

/* ------------------------------------------------------------ 编排（子进程） */

function backupArgs(dir: string): string[] {
  return ['backup', '--data-dir', path.join(dir, 'data'), '--out-dir', path.join(dir, 'out')]
}

describe('sac-backup 编排', () => {
  test('备份产出 + manifest + 保留收口（超 keep 的旧份被清理）', async () => {
    mkdirSync(path.join(workdir, 'out'), { recursive: true })
    makeFixtureDb(path.join(workdir, 'data', 'stratix.db.sqlite'))
    // 预放 24 份假的（合法命名：22:00:00..22:23:00，全匹配 6 位 HHMMSS），新一轮备份后总数应收敛到 24
    for (let i = 0; i < 24; i++) {
      const name = `stratix-hourly-20261211-22${String(i).padStart(2, '0')}00.sqlite`
      writeFileSync(path.join(workdir, 'out', name), 'fake-not-a-db-but-counts-for-retention')
    }
    const r = await run(NODE, [BACKUP_SCRIPT, ...backupArgs(workdir)])
    expect(r.rc).toBe(0)
    expect(r.stdout).toContain('[sac-backup]')
    expect(r.stdout).toContain('integrity=ok')

    const manifest = JSON.parse(readFileSync(path.join(workdir, 'out', 'manifest.json'), 'utf8')) as {
      keep: number
      backups: Array<{ file: string; integrity: string; tableCount: number; method: string }>
      current: { file: string; integrity: string; tableCount: number; method: string }
    }
    expect(manifest.keep).toBe(24)
    // manifest 只列脚本产出并验证过的备份：假份不进清单，但保留策略在文件层把它们收口
    expect(manifest.backups).toHaveLength(1)
    expect(manifest.current.integrity).toBe('ok')
    expect(manifest.current.tableCount).toBe(2)
    // 三档自动选择（better-sqlite3 → sqlite3-cli → file-copy 拒非空 wal）：断言合法档位而非具体档——
    // 测试环境不保证 better-sqlite3 可解析（引擎目录绑定缺失时正确降级 sqlite3-cli）。
    expect(['better-sqlite3', 'sqlite3-cli']).toContain(manifest.current.method)
    // 被清理的是最老的假份（24 假 + 1 新 - keep 24 = 清 1）
    expect(existsSync(path.join(workdir, 'out', 'stratix-hourly-20261211-220000.sqlite'))).toBe(false)
    expect(manifest.backups.some((b) => b.file === manifest.current.file)).toBe(true)
  })

  test('源库不存在 → exit 1 不产出', async () => {
    mkdirSync(path.join(workdir, 'out'), { recursive: true })
    const r = await run(NODE, [BACKUP_SCRIPT, ...backupArgs(workdir)])
    expect(r.rc).toBe(1)
    expect(r.stderr).toContain('源库不存在')
    expect(existsSync(path.join(workdir, 'out', 'manifest.json'))).toBe(false)
  })
})

describe('sac-restore 编排', () => {
  test('全新目标恢复 + --against 全表行数对账一致', async () => {
    makeFixtureDb(path.join(workdir, 'data', 'stratix.db.sqlite'))
    const b = await run(NODE, [BACKUP_SCRIPT, ...backupArgs(workdir)])
    expect(b.rc).toBe(0)
    const manifest = JSON.parse(readFileSync(path.join(workdir, 'out', 'manifest.json'), 'utf8')) as { current: { file: string } }
    const backupFile = path.join(workdir, 'out', manifest.current.file)

    const r = await run(NODE, [
      RESTORE_SCRIPT, 'restore', '--from', backupFile,
      '--to', path.join(workdir, 'restored.sqlite'),
      '--no-service', '--yes', '--against', path.join(workdir, 'data', 'stratix.db.sqlite'),
    ])
    expect(r.rc).toBe(0)
    expect(r.stdout).toContain('行数对比一致')
    expect(r.stdout).toContain('恢复后 integrity=ok')
    expect(existsSync(path.join(workdir, 'restored.sqlite'))).toBe(true)
  })

  test('坏备份 fail closed：拒恢复、目标不产出', async () => {
    writeFileSync(path.join(workdir, 'corrupt.sqlite'), 'this is not a sqlite database at all, just padding bytes here')
    const r = await run(NODE, [
      RESTORE_SCRIPT, 'restore', '--from', path.join(workdir, 'corrupt.sqlite'),
      '--to', path.join(workdir, 'restored.sqlite'), '--no-service', '--yes',
    ])
    expect(r.rc).toBe(1)
    expect(existsSync(path.join(workdir, 'restored.sqlite'))).toBe(false)
  })

  test('dry-run 零写入：目标不产出，计划含编排判定', async () => {
    makeFixtureDb(path.join(workdir, 'data', 'stratix.db.sqlite'))
    const b = await run(NODE, [BACKUP_SCRIPT, ...backupArgs(workdir)])
    expect(b.rc).toBe(0)
    const manifest = JSON.parse(readFileSync(path.join(workdir, 'out', 'manifest.json'), 'utf8')) as { current: { file: string } }
    const r = await run(NODE, [
      RESTORE_SCRIPT, 'restore', '--from', path.join(workdir, 'out', manifest.current.file),
      '--to', path.join(workdir, 'restored.sqlite'), '--dry-run',
    ], { SAC_RESTORE_DB: path.join(workdir, 'data', 'stratix.db.sqlite') })
    expect(r.rc).toBe(0)
    expect(r.stdout).toContain('dry-run')
    expect(r.stdout).toContain('不编排')
    expect(existsSync(path.join(workdir, 'restored.sqlite'))).toBe(false)
    expect(r.stdout).toContain('verify-backup')
    expect(r.stdout).toContain('replace-db')
  })

  test('systemctl stub：--service 强制编排走 stop → 换件 → start，sidecar 被清理', async () => {
    makeFixtureDb(path.join(workdir, 'data', 'stratix.db.sqlite'))
    const b = await run(NODE, [BACKUP_SCRIPT, ...backupArgs(workdir)])
    expect(b.rc).toBe(0)
    const manifest = JSON.parse(readFileSync(path.join(workdir, 'out', 'manifest.json'), 'utf8')) as { current: { file: string } }
    const backupFile = path.join(workdir, 'out', manifest.current.file)
    const target = path.join(workdir, 'restored.sqlite')
    writeFileSync(target, 'old-db-content-to-be-replaced-and-must-be-gone-after-restore')
    writeFileSync(`${target}-journal`, 'stale journal')

    const stub = path.join(workdir, 'stub-systemctl.sh')
    writeFileSync(stub, [
      '#!/usr/bin/env bash',
      'echo "$@" >> "$STUB_LOG"',
      'case "$2" in',
      '  is-active) cat "$STUB_STATE";;',
      '  stop) echo inactive > "$STUB_STATE";;',
      '  start) echo active > "$STUB_STATE";;',
      'esac',
    ].join('\n'))
    chmodSync(stub, 0o755)

    const r = await run(NODE, [
      RESTORE_SCRIPT, 'restore', '--from', backupFile, '--to', target,
      '--service', 'test-unit.service', '--yes', '--no-safety-copy',
    ], {
      SAC_RESTORE_SYSTEMCTL: stub,
      STUB_LOG: path.join(workdir, 'systemctl.log'),
      STUB_STATE: path.join(workdir, 'state'),
      SAC_RESTART_START_INTERVAL_MS: '10',
    })
    expect(r.rc).toBe(0)
    expect(r.stdout).toContain('test-unit.service')
    expect(r.stdout).toContain('服务已 active')
    expect(r.stdout).toContain('删除 sidecar')
    expect(existsSync(`${target}-journal`)).toBe(false)
    expect(readFileSync(target).length).not.toBe('old-db-content-to-be-replaced-and-must-be-gone-after-restore'.length)

    const calls = readFileSync(path.join(workdir, 'systemctl.log'), 'utf8')
      .split('\n')
      .filter((l) => l && !l.includes('is-active'))
    expect(calls[0]).toContain('stop test-unit.service')
    expect(calls[calls.length - 1]).toContain('start test-unit.service')
    expect(calls).toHaveLength(2)
  })

  test('非 TTY 覆盖已存在非空目标且无 --yes → 拒绝', async () => {
    makeFixtureDb(path.join(workdir, 'data', 'stratix.db.sqlite'))
    const b = await run(NODE, [BACKUP_SCRIPT, ...backupArgs(workdir)])
    expect(b.rc).toBe(0)
    const manifest = JSON.parse(readFileSync(path.join(workdir, 'out', 'manifest.json'), 'utf8')) as { current: { file: string } }
    const target = path.join(workdir, 'restored.sqlite')
    writeFileSync(target, 'existing real db content, must not be touched without --yes')
    const r = await run(NODE, [
      RESTORE_SCRIPT, 'restore', '--from', path.join(workdir, 'out', manifest.current.file),
      '--to', target, '--no-service',
    ])
    expect(r.rc).toBe(1)
    expect(r.stderr).toContain('--yes')
    expect(readFileSync(target, 'utf8')).toBe('existing real db content, must not be touched without --yes')
  })

  test('verify --against：行数漂移可判红', async () => {
    makeFixtureDb(path.join(workdir, 'data', 'stratix.db.sqlite'))
    const b = await run(NODE, [BACKUP_SCRIPT, ...backupArgs(workdir)])
    expect(b.rc).toBe(0)
    const manifest = JSON.parse(readFileSync(path.join(workdir, 'out', 'manifest.json'), 'utf8')) as { current: { file: string } }
    const restored = path.join(workdir, 'restored.sqlite')
    const r = await run(NODE, [
      RESTORE_SCRIPT, 'restore', '--from', path.join(workdir, 'out', manifest.current.file),
      '--to', restored, '--no-service', '--yes',
    ])
    expect(r.rc).toBe(0)
    // 恢复副本里加一行 → 与参照库对账必须红
    const { spawnSync } = require('node:child_process') as typeof import('node:child_process')
    expect(spawnSync('sqlite3', [restored, "INSERT INTO t1(v) VALUES ('drift');"]).status).toBe(0)
    const v = await run(NODE, [
      RESTORE_SCRIPT, 'verify', '--db', restored,
      '--against', path.join(workdir, 'data', 'stratix.db.sqlite'),
    ])
    expect(v.rc).toBe(1)
    expect(v.stdout).toContain('✗ t1')
    expect(v.stdout).toContain('参照=3 恢复=4')
  })
})

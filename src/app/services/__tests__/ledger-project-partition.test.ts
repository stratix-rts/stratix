/**
 * 测试：**账本按项目分域的迁移与隔离**（@since task_1797345040499_19 · project-register-r1）。
 *
 * 覆盖（交付清单第 6 项的「分域隔离」）：
 *   ① 旧 wsp 前缀分域 → `ledger/projects/<projectId>/` 的**一次性迁移**（幂等）；
 *   ② 迁移撞名 ⇒ 旧副本隔离进 `ledger/orphaned/`，**不删任何数据**；
 *   ③ 两个项目的账本**互不串**（A 域的文件不进 B 域，反之亦然）；
 *   ④ 域间漂移不混在一锅（verify 按域点名）。
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { Database } from '@/stratix-database/sqlite-adapter';

import { ledgerTaskRowFromRecord } from '../../../core/ledger/ledger-projection';
import {
  ensureCharacterTasksTable,
  upsertTask,
  type PersistedTaskRecord,
} from '../persistence/task-record-dao';
import {
  createLedgerProjectionService,
  ledgerDomainTasksDir,
  migrateLegacyLedgerDomains,
  type LedgerProjectionService,
} from '../ledger-projection-service';
import {
  projectArtifactsDir,
  projectDataDir,
  projectLedgerDir,
  projectWorkspacesDir,
} from '../project-data-paths';

function makeLedgerDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-ledger-partition-'));
}

/** 一条投影行（映射只认 core 的 ledgerTaskRowFromRecord —— 同一份真相）。 */
function row(id: string): ReturnType<typeof ledgerTaskRowFromRecord> {
  return ledgerTaskRowFromRecord({
    id,
    prompt: `${id} 的活`,
    status: 'running',
    createdAt: 1_700_000_000_000,
    startedAt: 1_700_000_000_100,
    endedAt: null,
  });
}

describe('账本按项目分域：旧前缀迁移', () => {
  it('旧 wsp_sandbox 分域整体搬进 projects/stratix（一次性、幂等）', () => {
    const ledgerDir = makeLedgerDir();
    const legacyDir = path.join(ledgerDir, 'wsp_sandbox', 'tasks');
    fs.mkdirSync(legacyDir, { recursive: true });
    fs.writeFileSync(path.join(legacyDir, 'task_legacy.md'), '# task_legacy 旧分域\n');

    const warns: string[] = [];
    migrateLegacyLedgerDomains(ledgerDir, (line) => warns.push(line));

    const moved = path.join(ledgerDir, 'projects', 'stratix', 'tasks', 'task_legacy.md');
    expect(fs.existsSync(moved)).toBe(true);
    expect(fs.readFileSync(moved, 'utf8')).toContain('task_legacy 旧分域');
    expect(fs.existsSync(path.join(ledgerDir, 'wsp_sandbox'))).toBe(false);
    expect(warns.some((line) => line.includes('旧分域已迁移'))).toBe(true);

    // 幂等：再跑一次不动（没有第二次迁移告警）。
    const warns2: string[] = [];
    migrateLegacyLedgerDomains(ledgerDir, (line) => warns2.push(line));
    expect(fs.readFileSync(moved, 'utf8')).toContain('task_legacy 旧分域');
    expect(warns2.some((line) => line.includes('旧分域已迁移'))).toBe(false);
    fs.rmSync(ledgerDir, { recursive: true, force: true });
  });

  it('旧 default 分域也归到项目 stratix（与 wsp_sandbox 同一物）', () => {
    const ledgerDir = makeLedgerDir();
    fs.mkdirSync(path.join(ledgerDir, 'default', 'tasks'), { recursive: true });
    fs.writeFileSync(path.join(ledgerDir, 'default', 'tasks', 'task_d.md'), '# task_d 旧缺省域\n');
    migrateLegacyLedgerDomains(ledgerDir, () => {});
    expect(
      fs.existsSync(path.join(ledgerDir, 'projects', 'stratix', 'tasks', 'task_d.md'))
    ).toBe(true);
    fs.rmSync(ledgerDir, { recursive: true, force: true });
  });

  it('迁移撞名 ⇒ 旧副本隔离进 orphaned/，不删任何数据', () => {
    const ledgerDir = makeLedgerDir();
    fs.mkdirSync(path.join(ledgerDir, 'wsp_sandbox', 'tasks'), { recursive: true });
    fs.writeFileSync(path.join(ledgerDir, 'wsp_sandbox', 'tasks', 'task_dup.md'), '# task_dup 旧副本\n');
    // 目标域已有同名投影（新写路径的产物 = 权威）。
    const target = path.join(ledgerDir, 'projects', 'stratix', 'tasks');
    fs.mkdirSync(target, { recursive: true });
    fs.writeFileSync(path.join(target, 'task_dup.md'), '# task_dup 新域权威\n');

    migrateLegacyLedgerDomains(ledgerDir, () => {});
    expect(fs.readFileSync(path.join(target, 'task_dup.md'), 'utf8')).toContain('新域权威');
    expect(fs.readFileSync(path.join(ledgerDir, 'orphaned', 'task_dup.md'), 'utf8')).toContain('旧副本');
    fs.rmSync(ledgerDir, { recursive: true, force: true });
  });

  it('账本根下的 projects/ 与 orphaned/ 不当旧分域扫（幂等的前提）', () => {
    const ledgerDir = makeLedgerDir();
    fs.mkdirSync(path.join(ledgerDir, 'projects', 'stratix', 'tasks'), { recursive: true });
    fs.mkdirSync(path.join(ledgerDir, 'orphaned'), { recursive: true });
    fs.writeFileSync(path.join(ledgerDir, 'orphaned', 'kept.md'), '隔离区不动\n');
    migrateLegacyLedgerDomains(ledgerDir, () => {});
    expect(fs.existsSync(path.join(ledgerDir, 'orphaned', 'kept.md'))).toBe(true);
    expect(fs.existsSync(path.join(ledgerDir, 'projects', 'stratix', 'tasks'))).toBe(true);
    fs.rmSync(ledgerDir, { recursive: true, force: true });
  });
});

describe('账本按项目分域：域间隔离', () => {
  let ledgerDir: string;
  let service: LedgerProjectionService;

  beforeEach(() => {
    ledgerDir = makeLedgerDir();
    service = createLedgerProjectionService({ ledgerDir, logger: () => {} });
  });

  afterEach(() => {
    fs.rmSync(ledgerDir, { recursive: true, force: true });
  });

  it('两个项目的投影互不串（写 A 域不进 B 域）', () => {
    service.syncTask(row('task-a'), 'alpha');
    service.syncTask(row('task-b'), 'beta');
    expect(fs.existsSync(path.join(ledgerDomainTasksDir(ledgerDir, 'alpha'), 'task-a.md'))).toBe(true);
    expect(fs.existsSync(path.join(ledgerDomainTasksDir(ledgerDir, 'beta'), 'task-b.md'))).toBe(true);
    expect(fs.existsSync(path.join(ledgerDomainTasksDir(ledgerDir, 'alpha'), 'task-b.md'))).toBe(false);
    expect(fs.existsSync(path.join(ledgerDomainTasksDir(ledgerDir, 'beta'), 'task-a.md'))).toBe(false);
  });

  it('verify 按域点名漂移（A 域的漂移不混进 B 域）', async () => {
    // verify 比的是**库里的行** ⇒ 这一条要真库（真 SQLite 适配器，与生产同款）。
    const db = new Database(path.join(ledgerDir, 'stratix.db.sqlite'));
    await db.initialize();
    ensureCharacterTasksTable(db as never);
    upsertTask(db as never, {
      id: 'task-a',
      characterId: 'ch-a',
      prompt: '甲项目的活',
      status: 'running',
      output: '',
      createdAt: 1_700_000_000_000,
      startedAt: null,
      endedAt: null,
      instanceId: 'alpha',
    } as unknown as PersistedTaskRecord);
    const withDb = createLedgerProjectionService({ ledgerDir, db: db as never, logger: () => {} });
    await withDb.rebuildAll();

    // 篡改 A 域的投影 ⇒ A 域报 mismatch，B 域照常 ok。
    const file = path.join(ledgerDomainTasksDir(ledgerDir, 'alpha'), 'task-a.md');
    fs.writeFileSync(file, `人为漂移行\n${fs.readFileSync(file, 'utf8')}`);
    const scoped = await withDb.verifyAll({ project: 'alpha' });
    expect(scoped.ok).toBe(false);
    expect(scoped.drift).toHaveLength(1);
    expect(scoped.drift[0].project).toBe(path.join('projects', 'alpha'));
    const other = await withDb.verifyAll({ project: 'beta' });
    expect(other.ok).toBe(true);
    db.close(true);
  });
});

describe('项目数据根（工作区 / 产物）与账本分域', () => {
  it('两个项目的数据根互不嵌套，账本分域与项目数据根对齐', () => {
    const dataDir = '/data/root';
    expect(projectLedgerDir(dataDir, 'alpha')).toBe(path.join(dataDir, 'ledger', 'projects', 'alpha'));
    expect(projectDataDir(dataDir, 'alpha')).toBe(path.join(dataDir, 'projects', 'alpha'));
    expect(projectWorkspacesDir(dataDir, 'alpha')).not.toBe(projectWorkspacesDir(dataDir, 'beta'));
    expect(projectArtifactsDir(dataDir, 'alpha')).not.toBe(projectArtifactsDir(dataDir, 'beta'));
    // 工作区根的父目录名是 task-workspaces（禁改目录的推导口径逐字成立）。
    expect(path.basename(projectWorkspacesDir(dataDir, 'alpha'))).toBe('task-workspaces');
    expect(path.basename(path.dirname(projectWorkspacesDir(dataDir, 'alpha')))).toBe('alpha');
  });
});

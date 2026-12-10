/**
 * 单测：任务账本投影服务（app/services/ledger-projection-service.ts，SAC 域一 L1 交付二）。
 * 覆盖（合同「测试」节）：
 *   - syncTask 原子写（tmp+rename，无残留）+ notes 保留；
 *   - syncTask 失败不影响主路径（不可写的投影目录 → 只告警、不抛，调用方事务照常成功）；
 *   - rebuild 幂等（两次 rebuild 逐字节同）+ 中断重跑（哨兵残留照常重建）+ 孤儿清除；
 *   - verify 检出人为漂移（mismatch / missing / orphan 三类，ok=false）；
 *   - 哨兵期间 syncTask 跳过（重建窗口不写会被覆盖的旧快照）。
 * 驱动与既有 DAO 测试一致：真实 sql.js 适配器 + 临时文件库，不 mock SQL。
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { Database } from '@/stratix-database/sqlite-adapter';

import {
  LEDGER_REBUILD_SENTINEL,
  appendLedgerNote,
  composeLedgerFile,
  ledgerTaskRowFromRecord,
  type LedgerTaskRow,
} from '../../core/ledger/ledger-projection';
import {
  createLedgerProjectionService,
  type LedgerProjectionService,
} from '../services/ledger-projection-service';
import {
  ensureCharacterTasksTable,
  upsertTask,
  type PersistedTaskRecord,
} from '../services/persistence/task-record-dao';

// ============================================================================
// 夹具：临时 dataDir + 真实 SQLite（adapter 内存库 + 显式落盘）+ 投影服务
// ============================================================================

function makeRecord(id: string, patch: Partial<PersistedTaskRecord> = {}): PersistedTaskRecord {
  return {
    id,
    characterId: 'ch_demo',
    prompt: `任务 ${id}：账本投影自测`,
    status: 'queued',
    output: '',
    createdAt: 1_700_000_000_000,
    startedAt: null,
    endedAt: null,
    ...patch,
  };
}

interface Fixture {
  readonly dataDir: string;
  readonly ledgerDir: string;
  readonly db: Database;
  /** 落盘句柄：内存库改完后显式 save（生产由 adapter 的防抖保存兜着，测试显式盖戳）。 */
  readonly flush: () => void;
  readonly warns: string[];
  readonly service: LedgerProjectionService;
}

async function makeFixture(): Promise<Fixture> {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'l1-ledger-'));
  const ledgerDir = path.join(dataDir, 'ledger');
  const db = new Database(path.join(dataDir, 'stratix.db.sqlite'));
  await db.initialize();
  ensureCharacterTasksTable(db as never);
  const warns: string[] = [];
  const flush = (): void => {
    db.save();
  };
  const service = createLedgerProjectionService({
    ledgerDir,
    db: db as never,
    logger: (line: string) => warns.push(line),
  });
  return { dataDir, ledgerDir, db, flush, warns, service };
}

function taskRow(id: string, patch: Partial<LedgerTaskRow> = {}): LedgerTaskRow {
  return {
    ...ledgerTaskRowFromRecord(makeRecord(id)),
    ...patch,
  };
}

// ============================================================================
// 用例
// ============================================================================

describe('ledger-projection-service（交付二：薄服务）', () => {
  let fx: Fixture;

  beforeEach(async () => {
    fx = await makeFixture();
  });

  afterEach(() => {
    fx.db.close(true);
    fs.rmSync(fx.dataDir, { recursive: true, force: true });
  });

  describe('syncTask', () => {
    it('原子写：文件落位、无 tmp 残留', () => {
      const { service, ledgerDir, warns } = fx;
      service.syncTask(taskRow('task_s1', { phase: 'running' }));
      const file = path.join(ledgerDir, 'tasks', 'task_s1.md');
      expect(fs.existsSync(file)).toBe(true);
      expect(fs.readFileSync(file, 'utf8')).toBe(composeLedgerFile(taskRow('task_s1', { phase: 'running' }), null));
      expect(fs.readdirSync(path.join(ledgerDir, 'tasks')).filter((n) => n.includes('.tmp-'))).toEqual([]);
      expect(warns).toEqual([]);
    });

    it('notes 保留：人工备注在重渲染后原样存续', () => {
      const { service, ledgerDir } = fx;
      const file = path.join(ledgerDir, 'tasks', 'task_s2.md');
      service.syncTask(taskRow('task_s2'));
      fs.writeFileSync(file, appendLedgerNote(fs.readFileSync(file, 'utf8'), '人工救场记录'));
      // 相位变化后重同步 —— notes 必须还在。
      service.syncTask(taskRow('task_s2', { phase: 'completed' }));
      const content = fs.readFileSync(file, 'utf8');
      expect(content).toContain('- phase: completed');
      expect(content).toContain('## notes');
      expect(content).toContain('人工救场记录');
    });

    it('失败不影响主路径：目录不可写 → 只告警、绝不抛', () => {
      // 独立夹具：ledgerDir 抢占成文件，mkdir 必失败 —— 模拟投影层坏掉的极端现场。
      const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'l1-ledger-bad-'));
      const ledgerDir = path.join(dataDir, 'ledger');
      fs.writeFileSync(ledgerDir, '挡路文件'); // 目录位被文件占住
      const warns: string[] = [];
      const service = createLedgerProjectionService({
        ledgerDir,
        logger: (line: string) => warns.push(line),
      });
      expect(() => service.syncTask(taskRow('task_bad'))).not.toThrow();
      expect(warns.some((line) => line.includes('task_bad'))).toBe(true);
      fs.rmSync(dataDir, { recursive: true, force: true });
    });

    it('重同步幂等：同输入两次写，文件逐字节同', () => {
      const { service, ledgerDir } = fx;
      const file = path.join(ledgerDir, 'tasks', 'task_s3.md');
      service.syncTask(taskRow('task_s3'));
      const first = fs.readFileSync(file, 'utf8');
      service.syncTask(taskRow('task_s3'));
      expect(fs.readFileSync(file, 'utf8')).toBe(first);
    });
  });

  describe('rebuildAll', () => {
    it('全量重建：库里的行全部落成 md；哨兵收尾撤除', async () => {
      const { service, ledgerDir, db, flush } = fx;
      upsertTask(db as never, makeRecord('task_r1', { status: 'completed', endedAt: 1_700_000_200_000 }));
      upsertTask(db as never, makeRecord('task_r2', { status: 'running', startedAt: 1_700_000_100_000 }));
      flush();
      const report = await service.rebuildAll();
      expect(report.written).toBe(2);
      expect(report.removedOrphans).toBe(0);
      expect(fs.existsSync(path.join(ledgerDir, LEDGER_REBUILD_SENTINEL))).toBe(false);
      expect(fs.existsSync(path.join(ledgerDir, 'tasks', 'task_r1.md'))).toBe(true);
      expect(fs.existsSync(path.join(ledgerDir, 'tasks', 'task_r2.md'))).toBe(true);
    });

    it('幂等：两次 rebuild 逐字节同（含 notes 保留）', async () => {
      const { service, ledgerDir, db, flush } = fx;
      upsertTask(db as never, makeRecord('task_r3'));
      flush();
      await service.rebuildAll();
      const file = path.join(ledgerDir, 'tasks', 'task_r3.md');
      fs.writeFileSync(file, appendLedgerNote(fs.readFileSync(file, 'utf8'), '备注一'));
      await service.rebuildAll();
      const snapshotA = fs.readdirSync(path.join(ledgerDir, 'tasks')).sort().map((name) => ({
        name,
        content: fs.readFileSync(path.join(ledgerDir, 'tasks', name), 'utf8'),
      }));
      await service.rebuildAll();
      const snapshotB = fs.readdirSync(path.join(ledgerDir, 'tasks')).sort().map((name) => ({
        name,
        content: fs.readFileSync(path.join(ledgerDir, 'tasks', name), 'utf8'),
      }));
      expect(snapshotB).toEqual(snapshotA);
      expect(snapshotA[0].content).toContain('备注一');
    });

    it('中断重跑：哨兵残留时 rebuild 照常完成并撤哨兵', async () => {
      const { service, ledgerDir, db, flush } = fx;
      upsertTask(db as never, makeRecord('task_r4'));
      flush();
      // 模拟上次中断：哨兵留着。
      fs.mkdirSync(path.join(ledgerDir, 'tasks'), { recursive: true });
      fs.writeFileSync(path.join(ledgerDir, LEDGER_REBUILD_SENTINEL), '上次没跑完');
      const report = await service.rebuildAll();
      expect(report.written).toBe(1);
      expect(fs.existsSync(path.join(ledgerDir, LEDGER_REBUILD_SENTINEL))).toBe(false);
    });

    it('孤儿清除：库里消失的任务投影被删并记录', async () => {
      const { service, ledgerDir, db, flush, warns } = fx;
      upsertTask(db as never, makeRecord('task_r5'));
      flush();
      await service.rebuildAll();
      // 造一个孤儿：投影目录里塞一个库里没有的 id。
      fs.writeFileSync(path.join(ledgerDir, 'tasks', 'task_gone.md'), '# task_gone 幽灵\n');
      const report = await service.rebuildAll();
      expect(report.removedOrphans).toBe(1);
      expect(fs.existsSync(path.join(ledgerDir, 'tasks', 'task_gone.md'))).toBe(false);
      expect(warns.some((line) => line.includes('task_gone'))).toBe(true);
    });

    it('重建窗口内 syncTask 跳过（哨兵期间不写会被覆盖的旧快照）', async () => {
      const { service, ledgerDir, db, flush, warns } = fx;
      upsertTask(db as never, makeRecord('task_r6'));
      flush();
      // 手动落哨兵模拟重建进行中。
      fs.mkdirSync(path.join(ledgerDir, 'tasks'), { recursive: true });
      fs.writeFileSync(path.join(ledgerDir, LEDGER_REBUILD_SENTINEL), '重建中');
      service.syncTask(taskRow('task_r7', { phase: 'running' }));
      expect(fs.existsSync(path.join(ledgerDir, 'tasks', 'task_r7.md'))).toBe(false);
      expect(warns.some((line) => line.includes('task_r7'))).toBe(true);
      // 重建收尾后恢复同步。
      await service.rebuildAll();
      service.syncTask(taskRow('task_r7', { phase: 'running' }));
      expect(fs.existsSync(path.join(ledgerDir, 'tasks', 'task_r7.md'))).toBe(true);
    });
  });

  describe('verifyAll', () => {
    it('一致 → ok=true 零漂移', async () => {
      const { service, db, flush } = fx;
      upsertTask(db as never, makeRecord('task_v1', { status: 'failed', endedAt: 1_700_000_500_000 }));
      flush();
      await service.rebuildAll();
      const report = await service.verifyAll();
      expect(report.ok).toBe(true);
      expect(report.checked).toBe(1);
      expect(report.drift).toEqual([]);
    });

    it('人为漂移 → mismatch；notes 追加不算漂移', async () => {
      const { service, ledgerDir, db, flush } = fx;
      upsertTask(db as never, makeRecord('task_v2'));
      flush();
      await service.rebuildAll();
      const file = path.join(ledgerDir, 'tasks', 'task_v2.md');
      // notes 追加不算漂移（投影层资产在期望值里）。
      fs.writeFileSync(file, appendLedgerNote(fs.readFileSync(file, 'utf8'), '手写备注'));
      expect((await service.verifyAll()).ok).toBe(true);
      // 正文篡改 → mismatch（正文行插在 notes 段**之前** —— 尾部 append 会被 notes 段吃掉）。
      fs.writeFileSync(file, `人为漂移行\n${fs.readFileSync(file, 'utf8')}`);
      const report = await service.verifyAll();
      expect(report.ok).toBe(false);
      expect(report.drift).toEqual([{ taskId: 'task_v2', kind: 'mismatch' }]);
    });

    it('missing 与 orphan 都进漂移清单', async () => {
      const { service, ledgerDir, db, flush } = fx;
      upsertTask(db as never, makeRecord('task_v3'));
      flush();
      await service.rebuildAll();
      // missing：删掉库里有任务的投影。
      fs.unlinkSync(path.join(ledgerDir, 'tasks', 'task_v3.md'));
      // orphan：塞一个库里没有的。
      fs.writeFileSync(path.join(ledgerDir, 'tasks', 'task_v4.md'), '# task_v4 幽灵\n- phase: queued\n');
      const report = await service.verifyAll();
      expect(report.ok).toBe(false);
      expect(report.drift).toContainEqual({ taskId: 'task_v3', kind: 'missing' });
      expect(report.drift).toContainEqual({ taskId: 'task_v4', kind: 'orphan' });
    });
  });

  it('没接库句柄：rebuild / verify 明确拒绝（没有真相源可重建）', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'l1-ledger-nodb-'));
    const warns: string[] = [];
    const service = createLedgerProjectionService({
      ledgerDir: path.join(dataDir, 'ledger'),
      logger: (line: string) => warns.push(line),
    });
    service.syncTask(taskRow('task_nodb')); // syncTask 不依赖库，照常可用
    expect(fs.existsSync(path.join(dataDir, 'ledger', 'tasks', 'task_nodb.md'))).toBe(true);
    await expect(service.rebuildAll()).rejects.toThrow('库句柄');
    await expect(service.verifyAll()).rejects.toThrow('库句柄');
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
});

import fs from 'fs';
import os from 'os';
import path from 'path';

import { GapLedgerReadError, type GapEvent } from '../../services/gap-ledger';
import {
  GAP_LEDGER_FILE_NAME,
  createNodeGapLedger,
} from '../../services/persistence/gap-ledger-node';

const NOW = 1_700_000_000_000;

const VALID_EVENT: GapEvent = {
  at: NOW,
  surface: 'mcp',
  tool: 'mission_start',
  code: 'unknown_character',
  instance_id: null,
  shape: 'mission_id',
  args: { mission_id: 'mission_1' },
};

function makeDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

describe('缺口账本 Node 落盘', () => {
  it('文件不存在时是「零条」这个事实，不是错误', () => {
    const dir = makeDir('gap-ledger-node-');
    try {
      const ledger = createNodeGapLedger({ dataDir: dir });
      const summary = ledger.summary();

      expect(summary.entries).toEqual([]);
      expect(summary.file.events).toBe(0);
      expect(summary.file.bytes).toBe(0);
      expect(summary.file.truncated_tail).toBe(false);
      expect(summary.last_write_error).toBeNull();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('记 4 条（3 同键 + 1 异键）后聚合出 Top 1，磁盘上是 4 行', () => {
    const dir = makeDir('gap-ledger-node-');
    const file = path.join(dir, GAP_LEDGER_FILE_NAME);
    try {
      const ledger = createNodeGapLedger({ dataDir: dir, now: () => NOW });
      const results = [
        ledger.record({ surface: 'mcp', tool: 'mission_start', code: 'unknown_character', args: { mission_id: 'mission_1' } }),
        ledger.record({ surface: 'mcp', tool: 'mission_start', code: 'unknown_character', args: { mission_id: 'mission_1' } }),
        ledger.record({ surface: 'mcp', tool: 'mission_start', code: 'unknown_character', args: { mission_id: 'mission_1' } }),
        ledger.record({ surface: 'mcp', tool: 'mission_start', code: 'mission_not_found', args: { mission_id: 'mission_1' } }),
      ];
      expect(results.every((result) => result.ok)).toBe(true);

      const summary = ledger.summary();
      expect(summary.entries[0].count).toBe(3);
      expect(summary.entries[0].samples).toHaveLength(3);
      expect(summary.entries).toHaveLength(2);
      expect(summary.file.events).toBe(4);

      const raw = fs.readFileSync(file, 'utf8');
      expect(raw.split('\n').filter((line) => line.length > 0)).toHaveLength(4);

      const lines = raw.split('\n').filter((line) => line.length > 0);
      for (const line of lines) {
        expect((JSON.parse(line) as GapEvent).at).toBe(NOW);
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('重启后仍在：同一个 dataDir 再建一个实例，聚合结果逐字段相同', () => {
    const dir = makeDir('gap-ledger-node-');
    try {
      const first = createNodeGapLedger({ dataDir: dir, now: () => NOW });
      first.record({ surface: 'mcp', tool: 'mission_start', code: 'unknown_character', args: { mission_id: 'mission_1' } });
      first.record({ surface: 'hud', tool: 'mission.confirm', code: 'illegal_transition' });

      const before = first.summary().entries;

      const restarted = createNodeGapLedger({ dataDir: dir, now: () => NOW + 1 });
      const after = restarted.summary().entries;

      expect(after).toEqual(before);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('只追加：末尾接半行时不抛错、条数不变、文件全文没被改写', () => {
    const dir = makeDir('gap-ledger-node-');
    const file = path.join(dir, GAP_LEDGER_FILE_NAME);
    try {
      const ledger = createNodeGapLedger({ dataDir: dir, now: () => NOW });
      ledger.record({ surface: 'mcp', tool: 'mission_start', code: 'unknown_character', args: { mission_id: 'mission_1' } });
      ledger.record({ surface: 'hud', tool: 'mission.confirm', code: 'illegal_transition' });

      const before = fs.readFileSync(file, 'utf8');
      const half = '{"at":1,"surface":"mcp"';
      fs.appendFileSync(file, half, 'utf8');

      const summary = ledger.summary();
      expect(summary.entries).toHaveLength(2);
      expect(summary.file.truncated_tail).toBe(true);
      expect(fs.readFileSync(file, 'utf8')).toBe(`${before}${half}`);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('读失败不吞：坏行抛 GapLedgerReadError 并带行号，文件不被改写', () => {
    const dir = makeDir('gap-ledger-node-');
    const file = path.join(dir, GAP_LEDGER_FILE_NAME);
    try {
      fs.writeFileSync(file, 'not json\n', 'utf8');
      const before = fs.readFileSync(file, 'utf8');
      const ledger = createNodeGapLedger({ dataDir: dir });

      expect(() => ledger.summary()).toThrow(GapLedgerReadError);
      try {
        ledger.summary();
      } catch (error) {
        expect(error).toBeInstanceOf(GapLedgerReadError);
        expect((error as GapLedgerReadError).line).toBe(1);
      }
      expect(fs.readFileSync(file, 'utf8')).toBe(before);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('写失败不抛：返回 ok=false、留下 last_write_error，摘要仍可读', () => {
    const dir = makeDir('gap-ledger-node-');
    const file = path.join(dir, GAP_LEDGER_FILE_NAME);
    try {
      fs.writeFileSync(file, `${JSON.stringify(VALID_EVENT)}\n`, 'utf8');
      fs.chmodSync(file, 0o444);
      if (process.getuid?.() === 0) {
        // root 不受文件权限限制，这条断言在 root 下无意义 —— 如实跳过。
        return;
      }

      const warnings: string[] = [];
      const ledger = createNodeGapLedger({ dataDir: dir, warn: (message) => warnings.push(message) });
      const result = ledger.record({ surface: 'mcp', tool: 'mission_start', code: 'unknown_character' });

      expect(result.ok).toBe(false);
      expect(result.error).toContain(file);
      expect(warnings).toHaveLength(1);

      const summary = ledger.summary();
      expect(summary.last_write_error).not.toBeNull();
      expect(summary.entries).toHaveLength(1);
    } finally {
      fs.chmodSync(file, 0o644);
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

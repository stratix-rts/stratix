/**
 * 单测：编组任务收尾台账（纯逻辑 + Node 落盘）（@since task_1797631872009_1）。
 *
 * 钉住的行为：
 *   ① 文件不存在 = 「零条」这个事实，不是错误；坏行逐行丢弃并计数，不拖垮整档；
 *   ② record 只追加（磁盘逐行验证）；重启再读回合并视图一致；同一键不重复追加（幂等）；
 *   ③ 写失败不抛（lastWriteError 留痕）—— 台账是旁路，绝不打断终态迁移；
 *   ④ seed 回填幂等：快照旧终态只补台账缺的键，重启不重复追加；
 *   ⑤ 合并语义：同一 (missionId, phase) 取最早 settledAt；超上限丢最旧。
 */

import fs from 'fs';
import os from 'os';
import path from 'path';

import {
  MISSION_SETTLEMENT_FILE_NAME,
  mergeMissionSettlements,
  parseMissionSettlementText,
} from '../../services/mission-settlement-ledger';
import {
  createNodeMissionSettlementLedger,
} from '../../services/persistence/mission-settlement-ledger-node';

const NOW = 1_700_000_000_000;

function makeDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

describe('收尾台账 · 纯逻辑（@since task_1797631872009_1）', () => {
  it('宽容解析：坏行逐行丢弃并计数；空行忽略；尾行缺换行的半行也吃（补闭合重试）', () => {
    const text = [
      JSON.stringify({ v: 1, missionId: 'm1', phase: 'done', settledAt: 100 }),
      '', // 空行
      'not-json', // 坏行
      JSON.stringify({ v: 1, missionId: 'm2', phase: 'cancelled', settledAt: 200 }),
      JSON.stringify({ v: 1 }), // 缺字段
      '{"v":1,"missionId":"m3","phase":"done","settledAt":300', // 半行（进程被硬杀，无终止换行）
    ].join('\n');
    const parsed = parseMissionSettlementText(text);
    expect(parsed.records.map((record) => record.missionId)).toEqual(['m1', 'm2', 'm3']);
    // 坏行 = not-json + 缺字段两条；半行被救回，不计坏行。
    expect(parsed.droppedLines).toBe(2);
  });

  it('非法事实归一为 null：空 id / 词表外相位', () => {
    const { normalizeMissionSettlement } =
      require('../../services/mission-settlement-ledger') as typeof import('../../services/mission-settlement-ledger');
    expect(normalizeMissionSettlement({ missionId: '  ', phase: 'done' })).toBeNull();
    expect(
      normalizeMissionSettlement({ missionId: 'm1', phase: 'running' as never })
    ).toBeNull();
    expect(normalizeMissionSettlement({ missionId: 'm1', phase: 'done', settledAt: NaN })).toEqual({
      missionId: 'm1',
      phase: 'done',
      settledAt: 0,
    });
  });

  it('合并语义：同键取最早 settledAt；超上限丢最旧', () => {
    const merged = mergeMissionSettlements(
      [{ missionId: 'm1', phase: 'done', settledAt: 200 }],
      [{ missionId: 'm1', phase: 'done', settledAt: 100 }]
    );
    expect(merged).toEqual([{ missionId: 'm1', phase: 'done', settledAt: 100 }]);
    // 同 id 不同 phase 共存（叫停后重开再关单的合法履历）。
    const both = mergeMissionSettlements(
      [{ missionId: 'm1', phase: 'cancelled', settledAt: 50 }],
      [{ missionId: 'm1', phase: 'done', settledAt: 100 }]
    );
    expect(both.map((record) => record.phase).sort()).toEqual(['cancelled', 'done']);
  });
});

describe('收尾台账 · Node 落盘（@since task_1797631872009_1）', () => {
  it('① 文件不存在 = 零条事实，不是错误；read 空返回 null', () => {
    const dir = makeDir('mission-settlement-node-');
    try {
      const ledger = createNodeMissionSettlementLedger({ dataDir: dir });
      expect(ledger.readAll()).toEqual([]);
      expect(ledger.read('m1')).toBeNull();
      expect(ledger.lastWriteError()).toBeNull();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('② record 落一行；重启再读合并视图一致；done 与 cancelled 各算各的', () => {
    const dir = makeDir('mission-settlement-node-');
    const file = path.join(dir, MISSION_SETTLEMENT_FILE_NAME);
    try {
      const first = createNodeMissionSettlementLedger({ dataDir: dir, now: () => NOW });
      first.record({ missionId: 'm1', phase: 'done', settledAt: NOW });
      first.record({ missionId: 'm2', phase: 'cancelled', settledAt: NOW });
      const lines = fs.readFileSync(file, 'utf8').trimEnd().split('\n');
      expect(lines.length).toBe(2);
      expect(JSON.parse(lines[0]!)).toEqual({
        v: 1,
        missionId: 'm1',
        phase: 'done',
        settledAt: NOW,
      });

      // 重启：新实例读回同一档。
      const second = createNodeMissionSettlementLedger({ dataDir: dir, now: () => NOW + 1 });
      expect(second.read('m1')).toEqual({ missionId: 'm1', phase: 'done', settledAt: NOW });
      expect(second.read('m2')?.phase).toBe('cancelled');
      expect(second.read('m3')).toBeNull();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('③ 写失败不抛：lastWriteError 留痕，内存视图照常更新', () => {
    const dir = makeDir('mission-settlement-node-');
    try {
      // 把 dataDir 指到一个**文件**上 ⇒ mkdir/append 必失败。
      const blocker = path.join(dir, 'blocker');
      fs.writeFileSync(blocker, 'not a dir', 'utf8');
      const warnings: string[] = [];
      const ledger = createNodeMissionSettlementLedger({
        dataDir: blocker,
        now: () => NOW,
        warn: (message) => warnings.push(message),
      });
      expect(() => ledger.record({ missionId: 'm1', phase: 'done', settledAt: NOW })).not.toThrow();
      expect(ledger.lastWriteError()).not.toBeNull();
      // 两条 warn：mkdir 失败一条 + append 失败一条（失败路径各自留痕，都不抛）。
      expect(warnings.length).toBe(2);
      // 读侧吃内存：事实没丢（只是没落盘）。
      expect(ledger.read('m1')?.phase).toBe('done');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('④ seed 回填幂等：只补台账缺的键；重启不重复追加；已有键不动 settledAt', () => {
    const dir = makeDir('mission-settlement-node-');
    const file = path.join(dir, MISSION_SETTLEMENT_FILE_NAME);
    try {
      const first = createNodeMissionSettlementLedger({
        dataDir: dir,
        now: () => NOW,
        seed: [
          { missionId: 'old-1', phase: 'done' },
          { missionId: 'old-2', phase: 'cancelled' },
        ],
      });
      expect(first.readAll().length).toBe(2);
      const linesAfterFirstBoot = fs.readFileSync(file, 'utf8').trimEnd().split('\n').length;
      expect(linesAfterFirstBoot).toBe(2);

      // 重启：同样的 seed（快照每次启动都一样）⇒ 不重复追加。
      const second = createNodeMissionSettlementLedger({
        dataDir: dir,
        now: () => NOW + 1,
        seed: [
          { missionId: 'old-1', phase: 'done' },
          { missionId: 'old-2', phase: 'cancelled' },
          { missionId: 'old-3', phase: 'done', settledAt: NOW - 5 },
        ],
      });
      const lines = fs.readFileSync(file, 'utf8').trimEnd().split('\n');
      expect(lines.length).toBe(3);
      expect(second.read('old-3')?.settledAt).toBe(NOW - 5);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('⑤ reseed 迟到补种幂等：空起步不落文件；补种只补缺键，与构造期 seed 同一份口径', () => {
    const dir = makeDir('mission-settlement-node-');
    const file = path.join(dir, MISSION_SETTLEMENT_FILE_NAME);
    try {
      // R3（task_1797639092291_1）：构造期 state 未载入 ⇒ 不传 seed ⇒ 不落文件（不编造证据）。
      const ledger = createNodeMissionSettlementLedger({ dataDir: dir, now: () => NOW });
      expect(fs.existsSync(file)).toBe(false);

      // state 载入后补种：文件才出现，恰好一行。
      ledger.reseed([
        { missionId: 'late-1', phase: 'done' },
        { missionId: 'late-2', phase: 'cancelled', settledAt: NOW - 100 },
      ]);
      expect(fs.readFileSync(file, 'utf8').trimEnd().split('\n').length).toBe(2);
      expect(ledger.read('late-2')?.settledAt).toBe(NOW - 100);

      // 重复补种（同清单 + 多一条新键）：已有的键不重复追加，只有新键落行。
      ledger.reseed([
        { missionId: 'late-1', phase: 'done' },
        { missionId: 'late-2', phase: 'cancelled', settledAt: NOW - 100 },
        { missionId: 'late-3', phase: 'done', settledAt: NOW - 50 },
      ]);
      const lines = fs.readFileSync(file, 'utf8').trimEnd().split('\n');
      expect(lines.length).toBe(3);
      const ids = lines.map((line) => JSON.parse(line).missionId).sort();
      expect(ids).toEqual(['late-1', 'late-2', 'late-3']);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

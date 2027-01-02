/**
 * 文件职责：一句话建队**幂等账 Node 落盘实现**的单测（@since task_1798860272026_1 · mission_1798860184562_1）。
 *
 * 输入：`src/app/services/team-idempotency-store.ts`（真落盘、真文件、真原子替换）。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 不打桩文件系统 —— 「原子写」「损坏 fail-closed」「宿主重建读得回」这三件
 *      恰恰只在真文件上才验得出来；
 *   2. 不写进生产 dataDir —— 一律 mkdtemp 临时目录，跑完即清。
 *
 * 覆盖的六件（与派单的验收清单一一对应）：
 *   ① 原子读写 ② 损坏 JSON fail-closed ③ pending 不淘汰
 *   ④ 实例隔离 ⑤ 32 条完成记录 FIFO ⑥ 宿主重建读回。
 */

import fs from 'fs';
import os from 'os';
import path from 'path';

import { TEAM_IDEMPOTENCY_MAX_RECORDS } from '../../../core/team/idempotency';
import {
  TEAM_IDEMPOTENCY_FILENAME,
  createNodeTeamIdempotencyStore,
  parseTeamIdempotencyFile,
} from '../team-idempotency-store';

const INSTANCE_A = 'wsp_sandbox';
const INSTANCE_B = 'wsp_other';

let dataDir = '';
let logs: string[] = [];

beforeEach(() => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-team-idempotency-'));
  logs = [];
});

afterEach(() => {
  fs.rmSync(dataDir, { recursive: true, force: true });
});

/** 造一份账（固定时钟，日志收集到本地数组）。 */
function makeStore() {
  let tick = 1_000;
  return createNodeTeamIdempotencyStore({
    dataDir,
    logger: (line) => logs.push(line),
    now: () => {
      tick += 1;
      return tick;
    },
  });
}

function ledgerPath(): string {
  return path.join(dataDir, TEAM_IDEMPOTENCY_FILENAME);
}

describe('建队幂等账 · Node 落盘', () => {
  // ==========================================================================
  // ① 原子读写
  // ==========================================================================

  it('原子写：begin + finalize 之后账本文件在位、读回来逐字段一致（不留临时文件）', () => {
    const store = makeStore();
    store.begin({ instanceId: INSTANCE_A, idempotencyKey: 'k1' }, { tool: 'stratix_team_bootstrap', goal: '做点事' });
    store.finalize({ instanceId: INSTANCE_A, idempotencyKey: 'k1' }, {
      mission_id: 'mission_1',
      program: { id: 'program_1', round: 0 },
    });

    expect(fs.existsSync(ledgerPath())).toBe(true);
    const raw = JSON.parse(fs.readFileSync(ledgerPath(), 'utf8')) as unknown;
    const file = parseTeamIdempotencyFile(raw);
    expect(file).not.toBeNull();
    expect(file?.records).toHaveLength(1);
    expect(file?.records[0]?.state).toBe('completed');
    expect(file?.records[0]?.data).toEqual({ mission_id: 'mission_1', program: { id: 'program_1', round: 0 } });

    // 临时文件不留在目录里（原子替换 = 写完即改名，不留半截）。
    expect(fs.readdirSync(dataDir)).toEqual([TEAM_IDEMPOTENCY_FILENAME]);
  });

  it('原子写：pending 记录落盘后读回来是 pending（data 为 null）', () => {
    const store = makeStore();
    store.begin({ instanceId: INSTANCE_A, idempotencyKey: 'k1' }, { tool: 'stratix_team_wizard', goal: '做点事' });
    const raw = JSON.parse(fs.readFileSync(ledgerPath(), 'utf8')) as unknown;
    const file = parseTeamIdempotencyFile(raw);
    expect(file?.records[0]?.state).toBe('pending');
    expect(file?.records[0]?.data).toBeNull();
    expect(file?.records[0]?.intent.tool).toBe('stratix_team_wizard');
  });

  it('账本文件不存在 ⇒ 读回 null（不是故障，不打日志）', () => {
    const store = makeStore();
    expect(store.read({ instanceId: INSTANCE_A, idempotencyKey: 'k1' })).toBeNull();
    expect(logs).toHaveLength(0);
  });

  // ==========================================================================
  // ② 损坏 JSON fail-closed
  // ==========================================================================

  it('损坏 JSON ⇒ read 抛错（不放行建队），不是降级成空账本', () => {
    fs.writeFileSync(ledgerPath(), '{ 这不是 JSON', 'utf8');
    const store = makeStore();
    expect(() => store.read({ instanceId: INSTANCE_A, idempotencyKey: 'k1' })).toThrow(/不是合法 JSON/);
    expect(logs.length).toBeGreaterThan(0);
  });

  it('形状不对（版本号不认识）⇒ read 抛错', () => {
    fs.writeFileSync(ledgerPath(), JSON.stringify({ version: 99, updatedAt: 1, records: [] }), 'utf8');
    const store = makeStore();
    expect(() => store.read({ instanceId: INSTANCE_A, idempotencyKey: 'k1' })).toThrow(/校验不过/);
  });

  it('记录字段不对 ⇒ read 抛错（不是「这条记录没有」而是「账本坏了」）', () => {
    fs.writeFileSync(
      ledgerPath(),
      JSON.stringify({
        version: 1,
        updatedAt: 1,
        records: [{ instanceId: INSTANCE_A, idempotencyKey: 'k1', state: 'weird' }],
      }),
      'utf8',
    );
    const store = makeStore();
    expect(() => store.read({ instanceId: INSTANCE_A, idempotencyKey: 'k1' })).toThrow(/校验不过/);
  });

  it('损坏 JSON ⇒ begin / finalize 也抛（写面不得绕过坏账本）', () => {
    fs.writeFileSync(ledgerPath(), 'not json at all', 'utf8');
    const store = makeStore();
    expect(() => store.begin({ instanceId: INSTANCE_A, idempotencyKey: 'k1' }, { tool: 'x', goal: 'y' }))
      .toThrow(/不是合法 JSON/);
    expect(() => store.finalize({ instanceId: INSTANCE_A, idempotencyKey: 'k1' }, { ok: true }))
      .toThrow(/不是合法 JSON/);
  });

  // ==========================================================================
  // ③ pending 不淘汰
  // ==========================================================================

  it('pending 不淘汰：40 条未决记录全部还在（丢一条 = 放行第二次建队）', () => {
    const store = makeStore();
    for (let index = 0; index < 40; index += 1) {
      store.begin(
        { instanceId: INSTANCE_A, idempotencyKey: `k${index}` },
        { tool: 'stratix_team_bootstrap', goal: `目标 ${index}` },
      );
    }
    const raw = JSON.parse(fs.readFileSync(ledgerPath(), 'utf8')) as unknown;
    const file = parseTeamIdempotencyFile(raw);
    expect(file?.records).toHaveLength(40);
    for (let index = 0; index < 40; index += 1) {
      expect(store.read({ instanceId: INSTANCE_A, idempotencyKey: `k${index}` })).not.toBeNull();
    }
  });

  it('pending 不淘汰：未决记录不被已完成记录挤掉', () => {
    const store = makeStore();
    store.begin({ instanceId: INSTANCE_A, idempotencyKey: 'pending-key' }, { tool: 'x', goal: 'y' });
    for (let index = 0; index < TEAM_IDEMPOTENCY_MAX_RECORDS + 5; index += 1) {
      const scope = { instanceId: INSTANCE_A, idempotencyKey: `done-${index}` };
      store.begin(scope, { tool: 'x', goal: 'y' });
      store.finalize(scope, { index });
    }
    expect(store.read({ instanceId: INSTANCE_A, idempotencyKey: 'pending-key' })).not.toBeNull();
  });

  // ==========================================================================
  // ④ 实例隔离
  // ==========================================================================

  it('实例隔离：同一个键在两个实例上是两条互不相干的记录', () => {
    const store = makeStore();
    const a = { instanceId: INSTANCE_A, idempotencyKey: 'shared-key' };
    const b = { instanceId: INSTANCE_B, idempotencyKey: 'shared-key' };
    store.begin(a, { tool: 'stratix_team_bootstrap', goal: 'A 的目标' });
    store.finalize(a, { mission_id: 'mission_a' });
    store.begin(b, { tool: 'stratix_team_bootstrap', goal: 'B 的目标' });
    store.finalize(b, { mission_id: 'mission_b' });

    expect(store.read(a)?.data).toEqual({ mission_id: 'mission_a' });
    expect(store.read(b)?.data).toEqual({ mission_id: 'mission_b' });
  });

  // ==========================================================================
  // ⑤ 32 条完成记录 FIFO
  // ==========================================================================

  it('FIFO：40 条完成记录 ⇒ 只留最新 32 条，最老的被淘汰', () => {
    const store = makeStore();
    for (let index = 0; index < 40; index += 1) {
      const scope = { instanceId: INSTANCE_A, idempotencyKey: `k${index}` };
      store.begin(scope, { tool: 'stratix_team_bootstrap', goal: `目标 ${index}` });
      store.finalize(scope, { index });
    }
    const raw = JSON.parse(fs.readFileSync(ledgerPath(), 'utf8')) as unknown;
    const file = parseTeamIdempotencyFile(raw);
    expect(file?.records).toHaveLength(TEAM_IDEMPOTENCY_MAX_RECORDS);
    // 最老的 8 条被淘汰，最新的还在。
    expect(store.read({ instanceId: INSTANCE_A, idempotencyKey: 'k0' })).toBeNull();
    expect(store.read({ instanceId: INSTANCE_A, idempotencyKey: 'k7' })).toBeNull();
    expect(store.read({ instanceId: INSTANCE_A, idempotencyKey: 'k8' })).not.toBeNull();
    expect(store.read({ instanceId: INSTANCE_A, idempotencyKey: 'k39' })).not.toBeNull();
  });

  // ==========================================================================
  // ⑥ 宿主重建读回
  // ==========================================================================

  it('宿主重建：换一个 store 实例（同一份 dataDir）⇒ 终回执读得回来', () => {
    const first = makeStore();
    first.begin({ instanceId: INSTANCE_A, idempotencyKey: 'k1' }, { tool: 'stratix_team_bootstrap', goal: '做点事' });
    first.finalize({ instanceId: INSTANCE_A, idempotencyKey: 'k1' }, {
      mission_id: 'mission_1',
      characters: [{ id: 'char_a', name: '甲', unit_id: 'unit_char_a' }],
      program: { id: 'program_1' },
    });

    // 重建 = 新建一个 store 实例（进程重启的等价物：内存里啥都没了，账在盘上）。
    const rebuilt = makeStore();
    const record = rebuilt.read({ instanceId: INSTANCE_A, idempotencyKey: 'k1' });
    expect(record?.state).toBe('completed');
    expect(record?.data).toEqual({
      mission_id: 'mission_1',
      characters: [{ id: 'char_a', name: '甲', unit_id: 'unit_char_a' }],
      program: { id: 'program_1' },
    });
  });

  it('宿主重建：未决记录也读得回来（fail-closed 的依据）', () => {
    const first = makeStore();
    first.begin({ instanceId: INSTANCE_A, idempotencyKey: 'k1' }, { tool: 'stratix_team_bootstrap', goal: '做点事' });
    const rebuilt = makeStore();
    expect(rebuilt.read({ instanceId: INSTANCE_A, idempotencyKey: 'k1' })?.state).toBe('pending');
  });

  // ==========================================================================
  // 写失败 ⇒ 抛（不假装记上了）
  // ==========================================================================

  it('落盘目录不可写 ⇒ begin 抛错（调用方据此零副作用拒收）', () => {
    const blocked = path.join(dataDir, 'blocked');
    fs.mkdirSync(blocked, { recursive: true });
    fs.chmodSync(blocked, 0o500);
    try {
      const store = createNodeTeamIdempotencyStore({ dataDir: blocked, logger: (line) => logs.push(line) });
      expect(() => store.begin({ instanceId: INSTANCE_A, idempotencyKey: 'k1' }, { tool: 'x', goal: 'y' }))
        .toThrow(/写幂等账文件失败/);
    } finally {
      fs.chmodSync(blocked, 0o700);
    }
  });
});

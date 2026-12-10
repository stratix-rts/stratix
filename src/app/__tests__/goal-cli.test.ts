/**
 * 单测：goal 内置命令的逻辑体（app/services/goal-cli.ts，SAC E15）。
 * 驱动：真实 sql.js 适配器 + StratixDatabase（v20 建库即带 goal 列）—— set/abort 走的是
 * 「读-改-写落库」的真实链路，mock 连接会把被测对象一起 mock 掉（与 schema 系测试同一口径）。
 * 覆盖：
 *   1. set：挂 goal（version=1 / phase=climbing / round=0 / maxRounds 归一）+ 落库往返；
 *      已有 climbing goal ⇒ goal_already_climbing（不偷偷覆盖）；文本空白 ⇒ goal_text_invalid；
 *      终态 goal（stalled）允许重新挂（新一轮爬山）。
 *   2. show：没 goal ⇒ goal_missing；快照 + 轨迹尾部（真实文件注入 deps.dataDir 的缺省路径）。
 *   3. abort：climbing ⇒ aborted 落库；再 abort 幂等 ok；goal.phase 改了但任务 status 不动。
 *   4. task_not_found。
 */

import { mkdirSync, promises as fs, readFileSync, writeFileSync } from 'fs';
import os from 'os';
import path from 'path';

import { StratixDatabase } from '../../stratix-database/StratixDatabase';
import { emitGoalAbortedEvent, goalDefaultTrailPath, runGoalCli } from '../services/goal-cli';
import type { PersistedTaskRecord } from '../services/persistence/task-record-dao';
import { ensureCharacterTasksTable, loadTaskById, upsertTask } from '../services/persistence/task-record-dao';

let dataDir = '';
let db: StratixDatabase;

beforeEach(async () => {
  dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'stratix-goal-cli-'));
  db = new StratixDatabase({ dataDir, filename: 'game' });
  await db.init();
  db.initialize();
  ensureCharacterTasksTable(db.getDatabase());
});

afterEach(async () => {
  db.close();
  await fs.rm(dataDir, { recursive: true, force: true });
});

/** 一条最小合法的任务记录（running：泵进行时的形状）。 */
function seedRecord(taskId: string): PersistedTaskRecord {
  return {
    id: taskId,
    characterId: 'pool:unclaimed',
    prompt: '把门禁跑绿',
    status: 'running',
    output: '',
    createdAt: 1000,
    startedAt: 2000,
    endedAt: null,
  };
}

function rawDb() {
  return db.getDatabase();
}

describe('goal-cli · set', () => {
  it('挂 goal（version=1 / climbing / round=0 / maxRounds 缺省 5）并落库', () => {
    upsertTask(rawDb(), seedRecord('task_a'));
    const outcome = runGoalCli(rawDb(), { command: 'set', taskId: 'task_a', text: '  让门禁变绿  ' });
    expect(outcome).toMatchObject({
      ok: true,
      goal: { text: '让门禁变绿', version: 1, phase: 'climbing', maxRounds: 5, round: 0, bestScore: null },
    });
    // 落库往返：重新 load 后 goal 还在（serializeGoal → JSON 列 → parseGoal）。
    const reloaded = loadTaskById(rawDb(), 'task_a');
    expect(reloaded?.goal).toMatchObject({ text: '让门禁变绿', version: 1, phase: 'climbing' });
  });

  it('--max-rounds 走归一口（非正整数回落 5、上限 50）', () => {
    upsertTask(rawDb(), seedRecord('task_b'));
    const outcome = runGoalCli(rawDb(), { command: 'set', taskId: 'task_b', text: 'x', maxRounds: 2 });
    expect(outcome.ok && outcome.goal.maxRounds).toBe(2);
    // 已在爬 ⇒ 再 set 会拒；abort 回终态后允许重新挂（新一轮爬山的起点）。
    runGoalCli(rawDb(), { command: 'abort', taskId: 'task_b' });
    const capped = runGoalCli(rawDb(), { command: 'set', taskId: 'task_b', text: 'x', maxRounds: 999 });
    expect(capped.ok && capped.goal.maxRounds).toBe(50);
  });

  it('已有 climbing goal ⇒ goal_already_climbing（不偷偷覆盖）', () => {
    upsertTask(rawDb(), seedRecord('task_c'));
    expect(runGoalCli(rawDb(), { command: 'set', taskId: 'task_c', text: '第一版' }).ok).toBe(true);
    const outcome = runGoalCli(rawDb(), { command: 'set', taskId: 'task_c', text: '第二版' });
    expect(outcome).toMatchObject({ ok: false, code: 'goal_already_climbing' });
    expect(loadTaskById(rawDb(), 'task_c')?.goal?.text).toBe('第一版');
  });

  it('终态 goal（stalled）允许重新挂（新一轮爬山的起点）', () => {
    upsertTask(rawDb(), seedRecord('task_d'));
    upsertTask(rawDb(), {
      ...seedRecord('task_d'),
      goal: {
        text: '上一轮触顶的目标',
        version: 3,
        phase: 'stalled',
        maxRounds: 2,
        round: 2,
        bestScore: 48,
      },
    });
    const outcome = runGoalCli(rawDb(), { command: 'set', taskId: 'task_d', text: '重新出发' });
    expect(outcome).toMatchObject({
      ok: true,
      goal: { text: '重新出发', version: 1, phase: 'climbing', round: 0, bestScore: null },
    });
  });

  it('文本空白 ⇒ goal_text_invalid；任务不存在 ⇒ task_not_found', () => {
    upsertTask(rawDb(), seedRecord('task_e'));
    expect(runGoalCli(rawDb(), { command: 'set', taskId: 'task_e', text: '   ' })).toMatchObject({
      ok: false,
      code: 'goal_text_invalid',
    });
    expect(runGoalCli(rawDb(), { command: 'set', taskId: 'task_ghost', text: 'x' })).toMatchObject({
      ok: false,
      code: 'task_not_found',
    });
  });
});

describe('goal-cli · show', () => {
  it('没 goal ⇒ goal_missing', () => {
    upsertTask(rawDb(), seedRecord('task_f'));
    expect(runGoalCli(rawDb(), { command: 'show', taskId: 'task_f' })).toMatchObject({
      ok: false,
      code: 'goal_missing',
    });
  });

  it('goal 快照 + 轨迹尾部（deps.dataDir 的缺省路径真实文件）', async () => {
    upsertTask(rawDb(), seedRecord('task_g'));
    expect(runGoalCli(rawDb(), { command: 'set', taskId: 'task_g', text: '目标' }).ok).toBe(true);
    const trail = goalDefaultTrailPath(dataDir, 'task_g');
    mkdirSync(path.dirname(trail), { recursive: true });
    writeFileSync(
      trail,
      [
        JSON.stringify({ round: 1, goalVersion: 1, score: 0, verdict: null, accepted: false, at: 1 }),
        JSON.stringify({ round: 2, goalVersion: 1, score: 60, verdict: null, accepted: false, at: 2 }),
      ].join('\n'),
      'utf8'
    );
    const outcome = runGoalCli(rawDb(), { command: 'show', taskId: 'task_g' }, { dataDir });
    expect(outcome).toMatchObject({ ok: true, goal: { phase: 'climbing', round: 0 } });
    expect(outcome.ok && outcome.trailLines).toEqual([
      JSON.stringify({ round: 1, goalVersion: 1, score: 0, verdict: null, accepted: false, at: 1 }),
      JSON.stringify({ round: 2, goalVersion: 1, score: 60, verdict: null, accepted: false, at: 2 }),
    ]);
  });

  it('goal.trailFile 显式路径优先于缺省路径', () => {
    const explicit = path.join(dataDir, 'elsewhere', 'trail.jsonl');
    mkdirSync(path.dirname(explicit), { recursive: true });
    writeFileSync(explicit, JSON.stringify({ round: 9, goalVersion: 4, score: 100, verdict: 'approve', accepted: false, at: 9 }), 'utf8');
    upsertTask(rawDb(), {
      ...seedRecord('task_h'),
      goal: { text: '目标', version: 4, phase: 'converged', maxRounds: 5, round: 3, bestScore: 100, trailFile: explicit },
    });
    const outcome = runGoalCli(rawDb(), { command: 'show', taskId: 'task_h' }, { dataDir });
    expect(outcome.ok && outcome.trailLines).toHaveLength(1);
    expect(outcome.ok && outcome.goal.trailFile).toBe(explicit);
  });
});

describe('goal-cli · abort', () => {
  it('climbing ⇒ aborted（落库）；再 abort 幂等 ok（transitioned=false 不重复发事件）', () => {
    upsertTask(rawDb(), seedRecord('task_i'));
    runGoalCli(rawDb(), { command: 'set', taskId: 'task_i', text: '目标' });
    const first = runGoalCli(rawDb(), { command: 'abort', taskId: 'task_i' });
    expect(first).toMatchObject({ ok: true, goal: { phase: 'aborted' }, transitioned: true });
    expect(loadTaskById(rawDb(), 'task_i')?.goal?.phase).toBe('aborted');
    const again = runGoalCli(rawDb(), { command: 'abort', taskId: 'task_i' });
    expect(again).toMatchObject({ ok: true, goal: { phase: 'aborted' }, transitioned: false });
  });

  it('goal.phase 独立字段：abort 不动任务 status', () => {
    upsertTask(rawDb(), seedRecord('task_j'));
    runGoalCli(rawDb(), { command: 'set', taskId: 'task_j', text: '目标' });
    runGoalCli(rawDb(), { command: 'abort', taskId: 'task_j' });
    expect(loadTaskById(rawDb(), 'task_j')?.status).toBe('running');
  });

  it('没 goal ⇒ goal_missing；任务不存在 ⇒ task_not_found', () => {
    upsertTask(rawDb(), seedRecord('task_k'));
    expect(runGoalCli(rawDb(), { command: 'abort', taskId: 'task_k' })).toMatchObject({
      ok: false,
      code: 'goal_missing',
    });
    expect(runGoalCli(rawDb(), { command: 'abort', taskId: 'task_ghost' })).toMatchObject({
      ok: false,
      code: 'task_not_found',
    });
  });
});

describe('goal-cli · emitGoalAbortedEvent（D11 衔接：goal_aborted 进共享档案）', () => {
  it('abort 真迁移 ⇒ <dataDir>/copilot-events.jsonl 追加一条 goal_aborted（goalVersion 带、score/round 不带）', async () => {
    upsertTask(rawDb(), seedRecord('task_l'));
    runGoalCli(rawDb(), { command: 'set', taskId: 'task_l', text: '目标' });
    const outcome = runGoalCli(rawDb(), { command: 'abort', taskId: 'task_l' });
    if (!outcome.ok) throw new Error('abort 应成功');
    const emitted = await emitGoalAbortedEvent({
      dataDir,
      taskId: 'task_l',
      goal: outcome.goal,
      now: 1_765_000_000_000,
    });
    expect(emitted).toBe(true);
    const raw = readFileSync(path.join(dataDir, 'copilot-events.jsonl'), 'utf8');
    const packets = raw
      .split('\n')
      .filter((line) => line.trim() !== '')
      .map((line) => JSON.parse(line) as { kind: string; taskId?: string; context: Record<string, unknown> });
    expect(packets).toHaveLength(1);
    expect(packets[0]).toMatchObject({
      kind: 'goal_aborted',
      taskId: 'task_l',
      context: { goalVersion: 1 },
    });
    // 半轮取消：分数与轮次事实不存在 ⇒ 对应键不出现（不冒充 0）。
    expect(packets[0].context).not.toHaveProperty('goalScore');
    expect(packets[0].context).not.toHaveProperty('goalRound');
  });
});

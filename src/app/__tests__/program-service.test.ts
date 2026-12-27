/**
 * 单测：program 级 goal 编组的服务层（app/services/program-service.ts，SAC W4）。
 * 覆盖：
 *   ① createProgram：建档（climbing / round 0 / goalVersion 1 / 人审未过）+ 落库；
 *      空 / 纯空白文本 ⇒ program_text_invalid（fail-closed，绝不建空目标档）。
 *   ② attachTask：store 写 programId + 落库回调；幂等（同 program 直过）；已挂别家 ⇒
 *      program_task_conflict（带回 attachedTo）；任务 / program 不存在 ⇒ program_not_found。
 *   ③ advanceProgram：聚合裁决 → 盖 updatedAt → 落库 + 轨迹一行；
 *      叶子分数**只读**叶子的 goal 轨迹（真实 fs 落 goal-trail.jsonl 验信号通路）；
 *      人审证据 passed=true 翻节点（at 取证据值，缺省取时钟）⇒ 全收敛轮即 converged；
 *      passed=false 只如实记录（节点不动）；证据读不了 ⇒ program_evidence_unreadable（ref 带回）；
 *      终态 program ⇒ program_not_climbing（phase 带回）。
 *   ④ 泵钩子：叶子结局上报（task.completed / failed / cancelled）自动聚合推进；
 *      没挂 program 的结局不推进；stop() 退订后不再推进。
 *   ⑤ 纪律钉子：泵推进只动 program（叶子的 status / goal 原样 —— E15 task 级 goal 零改动）。
 * 假盘注入：program 轨迹读/写走注入（内存 map）；叶子分数信号走真实 fs（readLatestGoalTrailLine
 *   的 readFileSync 口径不可注入 —— 信号通路用真文件验）。
 * 夹具注意：program id 是建档时按时钟生成的（program_<stamp>_<seq>），叶子必须**建档后**再
 *   store.patch 挂上真 id —— 预写死 id 的叶子永远对不上号（第一版测试就栽在这）。
 */

import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';

import type { CharacterTask, TaskGoal, TaskStatus } from '@stratix-rts/task-engine';

import { emitWorldEvent } from '../../core/bus';
import { encodeGoalTrailLine } from '../../core/goal';
import type { TaskManager } from '../../core/task';
import { createStore } from '../../core/store';
import { createProgramService, type ProgramService } from '../services/program-service';
import { Database } from '../../stratix-database/sqlite-adapter';

let dataDir = '';

beforeEach(async () => {
  dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'stratix-program-service-'));
});

afterEach(async () => {
  await fs.rm(dataDir, { recursive: true, force: true });
});

/** program 轨迹的内存盘（appendTrail / readTrail 注入的假盘）。 */
type TrailDisk = Map<string, string[]>;

/** 叶子任务夹具：带 E15 goal（分数信号走 goal 轨迹）；programId 由各测试建档后指定。 */
function leafTask(id: string, status: string, overrides: Partial<CharacterTask> = {}): CharacterTask {
  return {
    id,
    characterId: 'pool:unclaimed',
    prompt: '把门禁跑绿',
    status,
    createdAt: 1000,
    output: '',
    source: 'pull',
    priority: 'P2',
    goal: {
      text: '把这条叶子跑绿',
      version: 1,
      phase: 'climbing',
      maxRounds: 5,
      round: 0,
      bestScore: null,
    } satisfies TaskGoal,
    ...overrides,
  } as CharacterTask;
}

/** 服务夹具：真实 store + 真实 sql.js 库 + program 轨迹假盘 + 固定时钟。 */
async function harness(options: { tasks?: readonly CharacterTask[] } = {}) {
  const db = new Database(path.join(dataDir, 'game.sqlite'));
  await db.initialize();
  const store = createStore();
  if (options.tasks) store.patch({ tasks: [...options.tasks] });
  const persisted: CharacterTask[] = [];
  const disk: TrailDisk = new Map();
  let tick = 1_700_000_000_000;
  const service: ProgramService = createProgramService({
    manager: { store } satisfies Pick<TaskManager, 'store'>,
    persistTask: (task) => persisted.push(task),
    db,
    dataDir,
    now: () => (tick += 1),
    readTrail: async (file) => {
      const lines = disk.get(file);
      if (lines === undefined) throw new Error(`ENOENT: ${file}`);
      return lines.join('\n');
    },
    appendTrail: async (file, line) => {
      const lines = disk.get(file) ?? [];
      lines.push(line);
      disk.set(file, lines);
    },
  });
  const storedTask = (id: string): CharacterTask | undefined =>
    store.getState().tasks?.find((item) => item.id === id);
  // 收尾先退订再关库：总线是进程级的（mitt 全局），不退订的服务会把上一条用例的
  // 处理器（库已关）留给下一条用例的 emit —— 泵测试第一版就栽在这。
  const close = (): void => {
    service.stop();
    db.close(true);
  };
  return { store, service, persisted, disk, storedTask, close };
}

/** 建档 + 挂叶子（真 id —— id 由建档时钟生成，叶子要建档后再挂）。 */
async function createWithLeaves(
  service: ProgramService,
  store: ReturnType<typeof createStore>,
  leaves: readonly CharacterTask[],
  maxRounds?: number | null,
): Promise<string> {
  const created = await service.createProgram('把 W4 的目标治理 v2 落地', maxRounds);
  if (!created.ok) throw new Error('unreachable：夹具建档不该失败');
  store.patch({ tasks: leaves.map((leaf) => ({ ...leaf, programId: created.program.id })) });
  return created.program.id;
}

/** 叶子分数信号：真实落一份 goal-trail.jsonl（readLatestGoalTrailLine 走 readFileSync 读它）。 */
async function writeGoalTrail(taskId: string, scores: readonly number[]): Promise<void> {
  const file = path.join(dataDir, 'task-artifacts', taskId, 'goal-trail.jsonl');
  await fs.mkdir(path.dirname(file), { recursive: true });
  const lines = scores.map((score, index) =>
    encodeGoalTrailLine({ round: index + 1, goalVersion: 1, score, verdict: null, accepted: false, at: 1000 + index })
  );
  await fs.writeFile(file, lines.join('\n'), 'utf8');
}

describe('program-service · createProgram', () => {
  it('建档：climbing / round 0 / goalVersion 1 / 人审未过；maxRounds 缺省 5、显式 3 生效；落库可读回', async () => {
    const { service, close } = await harness();
    try {
      const outcome = await service.createProgram('把 W4 的目标治理 v2 落地');
      expect(outcome).toMatchObject({
        ok: true,
        program: {
          goalText: '把 W4 的目标治理 v2 落地',
          goalVersion: 1,
          goalPhase: 'climbing',
          maxRounds: 5,
          round: 0,
          scoreHistory: [],
          humanReview: { passed: false },
        },
      });
      if (!outcome.ok) throw new Error('unreachable');
      // 落库验证走 describeProgram 读回（与 advance / pump 同一读口）。
      const described = await service.describeProgram(outcome.program.id);
      expect(described).toMatchObject({ ok: true, program: { round: 0, goalPhase: 'climbing' } });

      const capped = await service.createProgram('三轮收工', 3);
      expect(capped).toMatchObject({ ok: true, program: { maxRounds: 3 } });
    } finally {
      close();
    }
  });

  it('空 / 纯空白文本 ⇒ program_text_invalid（不建档）', async () => {
    const { service, close } = await harness();
    try {
      expect(await service.createProgram('   ')).toMatchObject({ ok: false, code: 'program_text_invalid' });
      expect(await service.createProgram('')).toMatchObject({ ok: false, code: 'program_text_invalid' });
    } finally {
      close();
    }
  });
});

describe('program-service · attachTask（编组入口缝）', () => {
  it('挂叶子：store 写 programId + 落库回调；重复挂同一条幂等直过', async () => {
    const { service, store, persisted, storedTask, close } = await harness();
    try {
      const created = await service.createProgram('把 W4 的目标治理 v2 落地');
      if (!created.ok) throw new Error('unreachable');
      const programId = created.program.id;
      store.patch({ tasks: [leafTask('task_l1', 'queued')] });
      const outcome = await service.attachTask(programId, 'task_l1');
      expect(outcome).toMatchObject({ ok: true, programId, taskId: 'task_l1' });
      expect(storedTask('task_l1')?.programId).toBe(programId);
      expect(persisted).toHaveLength(1);
      expect(persisted[0]?.programId).toBe(programId);
      // 幂等：再挂一次直过，store 不再变、不再落库。
      const again = await service.attachTask(programId, 'task_l1');
      expect(again).toMatchObject({ ok: true });
      expect(persisted).toHaveLength(1);
    } finally {
      close();
    }
  });

  it('已挂别家 ⇒ program_task_conflict（attachedTo 带回；一棵树只归一个 program）', async () => {
    const task = leafTask('task_l1', 'queued', { programId: 'program_other' });
    const { service, persisted, storedTask, close } = await harness({ tasks: [task] });
    try {
      const created = await service.createProgram('把 W4 的目标治理 v2 落地');
      if (!created.ok) throw new Error('unreachable');
      const outcome = await service.attachTask(created.program.id, 'task_l1');
      expect(outcome).toMatchObject({
        ok: false,
        code: 'program_task_conflict',
        attachedTo: 'program_other',
      });
      // store 不动：冲突路径不改归属（还挂在别家）。
      expect(storedTask('task_l1')?.programId).toBe('program_other');
      expect(persisted).toHaveLength(0);
    } finally {
      close();
    }
  });

  it('任务不存在 / program 不存在 ⇒ program_not_found', async () => {
    const { service, close } = await harness();
    try {
      const created = await service.createProgram('把 W4 的目标治理 v2 落地');
      if (!created.ok) throw new Error('unreachable');
      expect(await service.attachTask(created.program.id, 'task_missing')).toMatchObject({
        ok: false,
        code: 'program_not_found',
      });
      expect(await service.attachTask('program_missing', 'task_missing')).toMatchObject({
        ok: false,
        code: 'program_not_found',
      });
    } finally {
      close();
    }
  });
});

describe('program-service · advanceProgram（聚合裁决）', () => {
  it('advance：有叶在爬 —— round+1、聚合分进 scoreHistory、轨迹一行、updatedAt 盖时钟', async () => {
    await writeGoalTrail('task_a', [60]);
    await writeGoalTrail('task_b', [80]);
    const { service, store, disk, close } = await harness();
    try {
      const programId = await createWithLeaves(service, store, [
        leafTask('task_a', 'running'),
        leafTask('task_b', 'completed'),
      ]);
      const outcome = await service.advanceProgram(programId);
      expect(outcome).toMatchObject({
        ok: true,
        action: 'advance',
        score: 70, // (60 + 80) / 2
        program: { round: 1, goalPhase: 'climbing', scoreHistory: [70] },
        leafSummary: { total: 2, converged: 1, climbing: 1 },
      });
      // 轨迹一行（假盘）。
      const trailLines = disk.get(path.join(dataDir, 'program-artifacts', programId, 'program-trail.jsonl'));
      expect(trailLines).toHaveLength(1);
      const parsed = JSON.parse(String(trailLines?.[0])) as Record<string, unknown>;
      expect(parsed).toMatchObject({ round: 1, score: 70, action: 'advance', leaves: 2, converged: 1 });
    } finally {
      close();
    }
  });

  it('全叶子 completed 且人审未过 ⇒ blocked-human-review（phase 保持 climbing，等人审）', async () => {
    const { service, store, close } = await harness();
    try {
      const programId = await createWithLeaves(service, store, [
        leafTask('task_a', 'completed'),
        leafTask('task_b', 'completed'),
      ]);
      const outcome = await service.advanceProgram(programId);
      expect(outcome).toMatchObject({
        ok: true,
        action: 'blocked-human-review',
        program: { goalPhase: 'climbing', humanReview: { passed: false } },
        leafSummary: { total: 2, converged: 2, climbing: 0 },
      });
    } finally {
      close();
    }
  });

  it('人审证据 passed=true + 全叶子 completed ⇒ converged；证据带 at 就用证据的', async () => {
    await fs.mkdir(path.join(dataDir, 'review'), { recursive: true });
    const ref = path.join(dataDir, 'review', 'signoff.json');
    await fs.writeFile(ref, JSON.stringify({ passed: true, at: 5_000 }), 'utf8');
    const { service, store, close } = await harness();
    try {
      const programId = await createWithLeaves(service, store, [
        leafTask('task_a', 'completed'),
        leafTask('task_b', 'completed'),
      ]);
      const outcome = await service.advanceProgram(programId, ref);
      expect(outcome).toMatchObject({
        ok: true,
        action: 'converged',
        program: { goalPhase: 'converged', humanReview: { passed: true, at: 5_000 } },
      });
    } finally {
      close();
    }
  });

  it('证据没带 at ⇒ at 取服务时钟；passed=false 只如实记录（节点不动，照样 blocked）', async () => {
    await fs.mkdir(path.join(dataDir, 'review'), { recursive: true });
    const bare = path.join(dataDir, 'review', 'bare.json');
    await fs.writeFile(bare, JSON.stringify({ passed: true }), 'utf8');
    const rejected = path.join(dataDir, 'review', 'rejected.json');
    await fs.writeFile(rejected, JSON.stringify({ passed: false }), 'utf8');
    const { service, store, close } = await harness();
    try {
      const programId = await createWithLeaves(service, store, [leafTask('task_a', 'completed')]);
      // passed=false：审过但没过 —— 节点保持未过，聚合照样 blocked-human-review。
      const rejectedOutcome = await service.advanceProgram(programId, rejected);
      expect(rejectedOutcome).toMatchObject({
        ok: true,
        action: 'blocked-human-review',
        program: { humanReview: { passed: false } },
      });
      // 补一次无 at 的通过证据：at = 注入时钟（tick 递增 ⇒ 是毫秒级的当下，不是 0）。
      const passedOutcome = await service.advanceProgram(programId, bare);
      expect(passedOutcome).toMatchObject({ ok: true, action: 'converged' });
      if (!passedOutcome.ok) throw new Error('unreachable');
      expect(passedOutcome.program.humanReview.passed).toBe(true);
      expect(passedOutcome.program.humanReview.at).toBeGreaterThan(1_000_000_000_000);
    } finally {
      close();
    }
  });

  it('证据读不了 / 形状不对 ⇒ program_evidence_unreadable（ref 带回），绝不猜人审', async () => {
    const { service, store, close } = await harness();
    try {
      const programId = await createWithLeaves(service, store, [leafTask('task_a', 'completed')]);
      const missing = await service.advanceProgram(programId, path.join(dataDir, 'nope.json'));
      expect(missing).toMatchObject({ ok: false, code: 'program_evidence_unreadable', ref: path.join(dataDir, 'nope.json') });
      // 形状不对（passed 缺失）也算读不了。
      await fs.mkdir(path.join(dataDir, 'review'), { recursive: true });
      const bad = path.join(dataDir, 'review', 'bad.json');
      await fs.writeFile(bad, JSON.stringify({ verdict: 'looks fine' }), 'utf8');
      expect(await service.advanceProgram(programId, bad)).toMatchObject({
        ok: false,
        code: 'program_evidence_unreadable',
      });
      // 失败路径不落轨迹（没聚合就没轮）。
      const described = await service.describeProgram(programId);
      if (!described.ok) throw new Error('unreachable');
      expect(described.trailTail).toEqual([]);
    } finally {
      close();
    }
  });

  it('终态 program：advance ⇒ program_not_climbing（phase 带回）；describe 照常可读', async () => {
    await writeGoalTrail('task_r', [30]);
    const { service, store, close } = await harness();
    try {
      const programId = await createWithLeaves(service, store, [leafTask('task_r', 'running')], 1);
      // maxRounds=1、叶子还在爬：第一轮直接触顶 ⇒ stalled（终态）。
      const first = await service.advanceProgram(programId);
      expect(first).toMatchObject({ ok: true, action: 'stalled', program: { goalPhase: 'stalled' } });
      // 终态之后再 advance：拒绝推进（phase 带回，谁也别把终态改写成推进中）。
      const second = await service.advanceProgram(programId);
      expect(second).toMatchObject({ ok: false, code: 'program_not_climbing', phase: 'stalled' });
      // get 是只读面：终态 program 照常可读（含已积累的轨迹）。
      const described = await service.describeProgram(programId);
      expect(described).toMatchObject({ ok: true, program: { goalPhase: 'stalled', round: 1 } });
      if (!described.ok) throw new Error('unreachable');
      expect(described.trailTail).toHaveLength(1);
    } finally {
      close();
    }
  });
});

describe('program-service · 泵钩子（叶子结局上报自动聚合）', () => {
  it('task.completed 带 programId ⇒ program 自动聚合推进（round+1、落库）', async () => {
    await writeGoalTrail('task_p', [55]);
    const { service, store, storedTask, close } = await harness();
    try {
      const programId = await createWithLeaves(service, store, [
        leafTask('task_p', 'running'),
        leafTask('task_q', 'running'),
      ]);
      emitWorldEvent({ type: 'task.completed', task: leafTask('task_p', 'completed', { programId }) });
      const described = await service.describeProgram(programId);
      expect(described).toMatchObject({
        ok: true,
        program: { id: programId, round: 1, goalPhase: 'climbing', scoreHistory: [55] },
      });
      // 泵只动 program：叶子任务的 status / goal 原样（E15 task 级 goal 零改动）。
      expect(storedTask('task_q')?.status).toBe('running');
      expect(storedTask('task_q')?.goal?.round).toBe(0);
    } finally {
      close();
    }
  });

  it('task.failed / task.cancelled 也触发；没挂 program 的结局不触发', async () => {
    await writeGoalTrail('task_p', [10]);
    const { service, store, close } = await harness();
    try {
      const programId = await createWithLeaves(service, store, [
        leafTask('task_p', 'failed'),
        leafTask('task_q', 'running'), // 还有一条在爬 ⇒ failed 不把 program 直接打进 stalled
      ]);
      // 现实顺序：任务收尾先改 store 里的相位，再发结局事件（这里照做，泵读的是 store 的事实）。
      const setStatus = (id: string, status: TaskStatus): void => {
        store.patch({
          tasks: (store.getState().tasks ?? []).map((item) => (item.id === id ? { ...item, status } : item)),
        });
      };
      emitWorldEvent({ type: 'task.failed', task: leafTask('task_p', 'failed', { programId }) });
      expect(await service.describeProgram(programId)).toMatchObject({
        ok: true,
        program: { round: 1, scoreHistory: [10], goalPhase: 'climbing' },
      });
      setStatus('task_q', 'cancelled');
      emitWorldEvent({ type: 'task.cancelled', task: leafTask('task_q', 'cancelled', { programId }) });
      // 最后一条在爬的叶子也收场（且没收敛）⇒ 无叶可爬如实 stalled。
      expect(await service.describeProgram(programId)).toMatchObject({
        ok: true,
        program: { round: 2, goalPhase: 'stalled' },
      });
      // 没挂 program 的结局：不聚合（round 不动）。
      emitWorldEvent({ type: 'task.completed', task: leafTask('task_free', 'completed') });
      expect(await service.describeProgram(programId)).toMatchObject({
        ok: true,
        program: { round: 2 },
      });
    } finally {
      close();
    }
  });

  it('stop() 退订后，结局上报不再推进', async () => {
    const { service, store, close } = await harness();
    try {
      const programId = await createWithLeaves(service, store, [leafTask('task_p', 'running')]);
      service.stop();
      emitWorldEvent({ type: 'task.completed', task: leafTask('task_p', 'completed', { programId }) });
      expect(await service.describeProgram(programId)).toMatchObject({
        ok: true,
        program: { round: 0 }, // 退订后泵不再聚合
      });
    } finally {
      close();
    }
  });
});

describe('program-service · describeProgram（program_get 的服务面）', () => {
  it('不存在 ⇒ program_not_found；存在 ⇒ 快照 + 叶子列表（programId 过滤）+ 轨迹尾部', async () => {
    await writeGoalTrail('task_a', [42]);
    const { service, store, close } = await harness();
    try {
      expect(await service.describeProgram('program_missing')).toMatchObject({
        ok: false,
        code: 'program_not_found',
      });
      const created = await service.createProgram('把 W4 的目标治理 v2 落地');
      if (!created.ok) throw new Error('unreachable');
      const programId = created.program.id;
      // task_b 挂在别家（真·别家 id，不经 createWithLeaves 的统一改写）。
      store.patch({
        tasks: [
          { ...leafTask('task_a', 'completed'), programId },
          leafTask('task_b', 'running', { programId: 'program_other' }),
        ],
      });
      const described = await service.describeProgram(programId);
      expect(described).toMatchObject({
        ok: true,
        programId,
        trailFile: path.join(dataDir, 'program-artifacts', programId, 'program-trail.jsonl'),
      });
      if (!described.ok) throw new Error('unreachable');
      // 叶子按 programId 过滤：只看 task_a（task_b 挂别家）；分数来自它的 goal 轨迹最新一行。
      expect(described.leaves).toEqual([{ id: 'task_a', state: 'completed', score: 42 }]);
      expect(described.trailTail).toEqual([]); // 还没聚合过 ⇒ 空尾部
      // 聚合一次后再读：轨迹尾部有一行（假盘内容可解码）。叶子已 completed ⇒
      // 人审未过 ⇒ 首轮是 blocked-human-review（分数照记 —— 聚合分与裁决是两回事）。
      await service.advanceProgram(programId);
      const after = await service.describeProgram(programId);
      if (!after.ok) throw new Error('unreachable');
      expect(after.trailTail).toHaveLength(1);
      expect(after.trailTail[0]).toMatchObject({ round: 1, score: 42, action: 'blocked-human-review' });
    } finally {
      close();
    }
  });
});

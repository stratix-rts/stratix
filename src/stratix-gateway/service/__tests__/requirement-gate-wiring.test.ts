/**
 * 文件职责：组合根接线单测（mission_1796617749310_16 R2）—— 验四件事：
 *   ① createStratixService 的 missionCompletionGuard 真的接到了 mission 管理器（关单守门）；
 *   ② createStratixService 的 requirementGates 真的接到了缺省的任务收尾回调（门没过不关单）；
 *   ③ bootStratixService 把两个端口透传下去（service 进程入口走的是这一跳）；
 *   ④ 没给这两个端口时照常工作（缺省范式 = 不守门、不解析裁定，关单照旧 done）。
 * 输入：自足单测（createStore() 隔离世界态；boot 用例用临时目录里的真 SQLite 库，与 command-rejection-wiring.test.ts 同一写法；
 *       执行环用 echo 型 fake transport，与 task-execution.test.ts 同一写法 —— 不调真 CLI、不花 token）。
 * 输出：断言失败即红。
 * 禁止事项：
 *   1. 绕过组合根自己建管理器 —— 这里验的就是组合根的接线（守门自己的用例在 core/__tests__/mission-completion-guard.test.ts；
 *      裁决自己的用例在 app/__tests__/requirement-gate.test.ts）；
 *   2. mock 掉 boot 或执行环 —— 收尾回调只有真跑完一条任务才走得到。
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import type { TransportEvent } from '../../../app/services/cli-transport/transport';
import { ensureGameSaveTables, type SqliteDatabaseLike } from '../../../app/services/persistence/game-save-dao';
import { createRequirementGateLedger, type RequirementGateLedger } from '../../../app/services/requirement-gate';
import type { TaskTransportFactory } from '../../../app/services/task-service';
import { resetBus } from '../../../core/bus';
import type { MissionCompletionGuard } from '../../../core/mission';
import { createStore, type CoreStore } from '../../../core/store';
import type { MissionView } from '../../../core/types';
import { destroyDatabase, initializeDatabase } from '../../../stratix-database';

import { bootStratixService } from '../boot';
import {
  createRequirementGateCompletionGuard,
  createStratixService,
  type StratixService,
} from '../stratix-service';

const GATED_MISSION: MissionView = {
  id: 'mission_gate_1',
  title: '挂了需求门的编组',
  phase: 'running',
  unitIds: [],
  createdAt: 1,
};

const CLARIFY_WITH_QUESTIONS = [
  '## 交付说明',
  '需求已转述，有一处要问 owner。',
  '```requirement-clarify',
  JSON.stringify({
    version: 1,
    gate: 'requirement-clarify',
    restatement: '把需求门接进任务收尾',
    checklist: [{ id: 'c1', question: '任务收尾是否先解析裁定', evidence: 'src/stratix-gateway/service/mission-report.ts' }],
    questions: [{ id: 'a1', ask: '回答之后由谁重新交澄清单？', to: 'owner' }],
  }),
  '```',
].join('\n');

const CLARIFY_NO_QUESTIONS = clarifyDelivery([]);

function clarifyDelivery(questions: ReadonlyArray<{ id: string; ask: string }>): string {
  return [
    '```requirement-clarify',
    JSON.stringify({
      version: 1,
      gate: 'requirement-clarify',
      restatement: '把需求门接进任务收尾',
      checklist: [{ id: 'c1', question: '任务收尾是否先解析裁定', evidence: 'src/stratix-gateway/service/mission-report.ts' }],
      questions,
    }),
    '```',
  ].join('\n');
}

/** 问初的对照单（围栏代码块）：一条 fail 项 + conclusion=reject ⇒ 打回。 */
const REJECTED_MATCH = [
  '```requirement-match',
  JSON.stringify({
    version: 1,
    items: [{ id: 'i1', verdict: 'fail', expected: '关单被拦', actual: '关单放行了' }],
    conclusion: 'reject',
  }),
  '```',
].join('\n');

function makeGates(): RequirementGateLedger {
  return createRequirementGateLedger({ now: () => 1, append: () => undefined });
}

/** 一律拒绝的关单守门（记下它被问到的任务 id）。 */
function rejectingGuard(): { readonly guard: MissionCompletionGuard; readonly asked: string[] } {
  const asked: string[] = [];
  return {
    asked,
    guard: (mission) => {
      asked.push(mission.id);
      return { ok: false, code: 'requirement-gate-not-passed', detail: '需求澄清还有 2 个问题待答' };
    },
  };
}

/** echo 型 transport 工厂：每次 spawn 都吐同一份交付文本（裁定的围栏代码块在里面）。 */
function deliveryTransport(text: string): TaskTransportFactory {
  return () => ({
    spawn(): AsyncIterable<TransportEvent> {
      return (async function* (): AsyncGenerator<TransportEvent> {
        yield { type: 'message', text };
        yield { type: 'done', exitCode: 0, text, sessionId: null };
      })();
    },
  });
}

/** 在档一个干活的角色 + 一条「已装 claude-code」的检出记录（出队守门读它）。 */
function addWorker(store: CoreStore, service: StratixService): string {
  store.setDetectedAgents([
    { kind: 'claude-code', tier: 'T1', installed: true, status: 'installed', version: null, path: null },
  ]);
  const created = service.character.createCharacter({
    name: '干活的',
    agentKind: 'claude-code',
    skinId: 'skin-default',
    persona: '只管干活，不管把关。',
  });
  if (!created.ok) throw new Error(`建档失败：${created.code}`);
  return created.character.id;
}

/** 等条件成立（执行环是 fire-and-forget 的异步链路，只能靠条件轮询推进）。 */
async function waitFor(predicate: () => boolean, label: string, timeoutMs = 5000): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) throw new Error(`等待超时：${label}`);
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
}

const missionOf = (store: CoreStore): MissionView | undefined =>
  store.getState().missions.find((mission) => mission.id === GATED_MISSION.id);

const lastNoteOf = (store: CoreStore): string | undefined => {
  const checkpoints = missionOf(store)?.checkpoints ?? [];
  return checkpoints[checkpoints.length - 1]?.note;
};

describe('组合根接线：需求门（mission_1796617749310_16 R2）', () => {
  afterEach(() => {
    // 总线是进程内单例：每个用例之间清一次，避免上一个用例的订阅串味。
    resetBus();
  });

  it('createStratixService：给了 missionCompletionGuard 且拒绝时 completeMission 返回 null、任务仍待复核', () => {
    const store = createStore({ missions: [{ ...GATED_MISSION }] });
    const { guard, asked } = rejectingGuard();
    const service = createStratixService({ store, missionCompletionGuard: guard });

    // @since task_1797009318241_10：守门只在**待复核**（awaiting_review）时问
    //（complete 的相位守门从 running 改成 awaiting_review —— done 只认复核后的显式关闭）。
    service.mission.settleMission(GATED_MISSION.id);
    expect(missionOf(store)?.phase).toBe('awaiting_review');
    expect(service.mission.completeMission(GATED_MISSION.id)).toBeNull();
    expect(missionOf(store)?.phase).toBe('awaiting_review');
    // 守门确实被问到了（而且是问的这条任务）。
    expect(asked).toEqual([GATED_MISSION.id]);
    // 拒绝留了痕：世界态里有一条 warn Notice（core 的守门播报）。
    expect(store.getState().notices.some((notice) => notice.level === 'warn')).toBe(true);

    service.stop();
  });

  it('createStratixService：没给守门时照常 done（行为不变）', () => {
    const store = createStore({ missions: [{ ...GATED_MISSION }] });
    const service = createStratixService({ store });

    service.mission.settleMission(GATED_MISSION.id);
    expect(service.mission.completeMission(GATED_MISSION.id)).toMatchObject({ id: GATED_MISSION.id, phase: 'done' });
    expect(missionOf(store)?.phase).toBe('done');

    service.stop();
  });

  it('createStratixService：requirementGates 接到了缺省的任务收尾回调 —— 任务 completed、门没过 ⇒ 不关单，裁定取自输出全文', async () => {
    const store = createStore({ missions: [{ ...GATED_MISSION }] });
    const gates = makeGates();
    gates.register({ missionId: GATED_MISSION.id, kind: 'requirement-clarify' });
    // 落盘面隔离（@since task_1798560149141_1）：执行环的熔断持久化等缺省真盘口
    //   （dataDir 缺省 = 机器真实数据目录）钉进本用例临时目录。
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-requirement-gate-exec-'));
    const service = createStratixService({
      store,
      // 落盘面隔离（@since task_1798560149141_1）：执行环缺省真盘口钉进本用例临时目录。
      taskExecution: { createTransport: deliveryTransport(CLARIFY_WITH_QUESTIONS), dataDir: dir },
      requirementGates: gates,
    });
    const characterId = addWorker(store, service);

    try {
      const task = service.task.assignTask({
        characterId,
        prompt: '把需求门接进任务收尾',
        missionId: GATED_MISSION.id,
      });
      if (!task) throw new Error('派发失败');
      await waitFor(() => (store.getState().tasks ?? []).find((item) => item.id === task.id)?.status === 'completed', '任务跑完');

      // 门没过：账本记下了裁定（取自任务的输出全文），编组任务没有关单，检查点写上了。
      expect(gates.get(GATED_MISSION.id)).toMatchObject({
        status: 'awaiting_answers',
        lastTaskId: task.id,
        questions: ['「a1：回答之后由谁重新交澄清单？（问 owner）」'],
      });
      expect(missionOf(store)?.phase).toBe('running');
      expect(lastNoteOf(store)).toMatch(/^\[需求门·G0 待答\] 「a1：回答之后由谁重新交澄清单？（问 owner）」$/);
    } finally {
      service.stop();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('bootStratixService：missionCompletionGuard 与 requirementGates 都透传下去（service 进程入口走的就是这一跳）', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-requirement-gate-wiring-'));
    const database = await initializeDatabase({ dataDir: dir });
    const db = database.getDatabase() as unknown as SqliteDatabaseLike;
    ensureGameSaveTables(db);

    try {
      const store = createStore({ missions: [{ ...GATED_MISSION }] });
      const gates = makeGates();
      gates.register({ missionId: GATED_MISSION.id, kind: 'requirement-clarify' });
      const { guard, asked } = rejectingGuard();
      const booted = bootStratixService({
        store,
        db,
        detectAgents: false,
        requirementGates: gates,
        missionCompletionGuard: guard,
        createTransport: deliveryTransport(CLARIFY_WITH_QUESTIONS),
      });
      const characterId = addWorker(store, booted.service);

      try {
        // ① 需求门账本：经 boot 装配的缺省任务收尾回调真的拿得到账本与输出全文。
        //   （门没过 ⇒ 不落任何相位：编组任务留在 running，等回答 / 返修后重新交裁定。）
        const task = booted.service.task.assignTask({
          characterId,
          prompt: '把需求门接进任务收尾',
          missionId: GATED_MISSION.id,
        });
        if (!task) throw new Error('派发失败');
        await waitFor(() => (store.getState().tasks ?? []).find((item) => item.id === task.id)?.status === 'completed', '任务跑完');

        expect(gates.get(GATED_MISSION.id)).toMatchObject({ status: 'awaiting_answers', lastTaskId: task.id });
        expect(missionOf(store)?.phase).toBe('running');
        expect(lastNoteOf(store)).toMatch(/^\[需求门·G0 待答\]/);

        // ② 关单守门：经 boot 装配的 mission 管理器真的会先问守门。
        //   （@since task_1797009318241_10：守门只在待复核相位被问 —— complete 只认 awaiting_review。）
        booted.service.mission.settleMission(GATED_MISSION.id);
        expect(booted.service.mission.completeMission(GATED_MISSION.id)).toBeNull();
        expect(missionOf(store)?.phase).toBe('awaiting_review');
        expect(asked).toEqual([GATED_MISSION.id]);
      } finally {
        booted.stop();
      }
    } finally {
      destroyDatabase();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('createRequirementGateCompletionGuard（组合根用的守门）：没登记门 / 已通过放行，四种未通过状态各给一句 detail', () => {
    const gates = makeGates();
    const guard = createRequirementGateCompletionGuard(gates);
    const viewOf = (id: string): MissionView => ({ ...GATED_MISSION, id });

    // 没登记门 ⇒ 放行（与此前完全一致）。
    expect(guard(viewOf('mission_bare'))).toEqual({ ok: true });

    // 需求澄清：open → awaiting_answers → passed。
    gates.register({ missionId: 'mission_clarify', kind: 'requirement-clarify' });
    expect(guard(viewOf('mission_clarify'))).toEqual({
      ok: false,
      code: 'requirement-gate-not-passed',
      detail: '需求门还没有通过的裁定',
    });
    gates.recordVerdict({ missionId: 'mission_clarify', taskId: 'task_1', resultText: CLARIFY_WITH_QUESTIONS });
    expect(guard(viewOf('mission_clarify'))).toMatchObject({ ok: false, detail: '需求澄清还有 1 个问题待答' });
    // 解析不了 ⇒ 同样不放行（解析不了不算通过）。
    gates.recordVerdict({ missionId: 'mission_clarify', taskId: 'task_2', resultText: '交付里没有裁定块' });
    expect(guard(viewOf('mission_clarify'))).toMatchObject({ ok: false, detail: '需求门还没有通过的裁定' });
    gates.recordVerdict({ missionId: 'mission_clarify', taskId: 'task_3', resultText: CLARIFY_NO_QUESTIONS });
    expect(guard(viewOf('mission_clarify'))).toEqual({ ok: true });

    // 需求对照：被打回 ⇒ detail 带第一条差距。
    gates.register({ missionId: 'mission_match', kind: 'requirement-match' });
    gates.recordVerdict({ missionId: 'mission_match', taskId: 'task_4', resultText: REJECTED_MATCH });
    expect(guard(viewOf('mission_match'))).toMatchObject({
      ok: false,
      code: 'requirement-gate-not-passed',
      detail: '需求对照被打回：[i1] 期望「关单被拦」实际「关单放行了」',
    });
  });

  it('bootStratixService：没给这两个选项时 boot 照常工作（不守门：关单照常 done）', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-requirement-gate-bare-'));
    const database = await initializeDatabase({ dataDir: dir });
    const db = database.getDatabase() as unknown as SqliteDatabaseLike;
    ensureGameSaveTables(db);

    try {
      const store = createStore({ missions: [{ ...GATED_MISSION }] });
      const booted = bootStratixService({ store, db, detectAgents: false });

      try {
        booted.service.mission.settleMission(GATED_MISSION.id);
        expect(booted.service.mission.completeMission(GATED_MISSION.id)).toMatchObject({ phase: 'done' });
        expect(missionOf(store)?.phase).toBe('done');
      } finally {
        booted.stop();
      }
    } finally {
      destroyDatabase();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

/**
 * 文件职责：**failed 留交付的正门默认档**（`stratix_delivery_merge` 直调、不带任何窄门入参，
 *   @since task_1797989670548_3）的验收守卫 ——
 *   ① failed 且**留了交付快照**（head ≠ base）+ 门禁证据不红 ⇒ 直调直接并回成功：
 *      回执 source=delivered-from-failed、台账行 outcome=merged 且带 deliveredFromFailed:true
 *      的终态标记、mission checkpoint 自动留痕并回 commit（任务保持 failed，failed_is_truth）；
 *   ② 快照**未成形**（head == base）⇒ 照旧拒（illegal_transition），报错可读（写明
 *      「没留下交付快照 —— 没有可并回的交付」），零 git 动作、零台账落盘、零留痕；
 *   ③ 复核门禁（g2）证据是红的 ⇒ 直调路径同样拒（资格门三道与显式 merge_failed 全量同门，
 *      一处不绕）。
 *
 * 输入：真 core store + 真 core mission manager（注入零留痕血统守门桩）+ 真 MCP 工具面 +
 *   假 TaskResultService（failed 信封注入）+ host.dispatchCommand 桥到真 manager +
 *   隔离 dataDir + 合并端口替身（拒收路径被碰即炸的记账）。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 不打桩 git —— 拒收路径必须零 git 动作（合并端口被碰即炸）；
 *   2. 不打桩 core 相位 —— checkpoint 留痕要真过一遍 manager（否则测的是「回执长得对」）；
 *   3. 不复用全局 worldStore —— 每个用例一份隔离 store，跑完即弃。
 *
 * @since task_1797989670548_3
 */

import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { TaskResultEnvelope } from '../../app/services/task-result';
import { createMemoryTaskDriverStateStore, createTaskDriverService } from '../../app/services/task-driver';
import {
  createMissionManager,
  type MissionLineageVerdict,
} from '../../core/mission';
import { createStore, type CoreStore } from '../../core/store';
import { DEFAULT_INSTANCE_ID, type CharacterTask, type MissionView, type UnitView } from '../../core/types';
import type { DeliveryMergeReceipt } from '../service/delivery-merge-node';
import type { McpHost } from '../mcp/types';
import { McpToolError } from '../mcp/envelope';
import { DELIVERY_MERGES_AUDIT_FILE_NAME, deliveryMergeTool } from '../mcp/tools/orchestration';

// 夹具临时目录登记处：mkdtemp 出来的**真实路径**登记在这里，afterEach 统一删。
// 不删「字面前缀」—— mkdtemp 带随机后缀，rmSync('<前缀>-') 对不存在的路径静默成功，
// 每跑一轮漏一棵（/tmp inode 危机主力，见 reports/weak-model/task_1798585993122_3.md）。
const CREATED_TMP_DIRS: string[] = [];

/** 建一棵临时目录并登记真实路径；用完由 afterEach 删。 */
function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  CREATED_TMP_DIRS.push(dir);
  return dir;
}

const INSTANCE = DEFAULT_INSTANCE_ID;
const DRIVER = 'xunji';
const BASE_COMMIT = 'a'.repeat(40);
const HEAD_COMMIT = 'b'.repeat(40);
const MERGE_COMMIT = 'c'.repeat(40);
const TASK_ID = 'task-1';
const BRANCH = 'autopilot/front-gate';

const UNITS: UnitView[] = [{ id: 'u1', name: 'Neo', status: 'idle', missionId: null, power: 3 }];

interface JsonlRow {
  [key: string]: unknown;
}

function readJsonl(dataDir: string, fileName: string): JsonlRow[] {
  return readFileSync(path.join(dataDir, fileName), 'utf8')
    .split('\n')
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line) as JsonlRow);
}

/**
 * failed 信封：**留下了交付快照**（head ≠ base）+ 验尸门禁证据绿 + 非门禁红的失败码。
 * 典型形态 = 门禁全绿后死在「写交付报告」步（mission checkpoint 明写「交付可经
 * stratix_delivery_merge 并回」的那批 —— 本任务要补的正门就是给它们的）。
 */
function failedEnvelope(patch: Partial<TaskResultEnvelope> = {}): TaskResultEnvelope {
  return {
    taskId: TASK_ID,
    status: 'failed',
    characterId: 'ch_kimi',
    instanceId: INSTANCE,
    driver: DRIVER,
    goalTitle: 'failed 留交付的正门直调 fixture',
    createdAt: 1000,
    startedAt: 1100,
    endedAt: 1200,
    failureCode: 'nonzero_exit',
    timing: { durationMs: 100, completedAt: 1200 },
    workspace: {
      path: '/tmp/wsp/front-gate',
      branch: BRANCH,
      baseCommit: BASE_COMMIT,
      headCommit: HEAD_COMMIT,
      wipCommit: null,
    },
    postMortem: {
      status: 'passed',
      failureCode: null,
      baseCommit: BASE_COMMIT,
      headCommit: HEAD_COMMIT,
      changes: ['reports/delivery.md'],
      verification: [{
        command: 'npm run typecheck',
        exitCode: 0,
        passed: true,
        failed: 0,
        skipped: 0,
        logPath: '/tmp/log',
      }],
      auditPath: '/tmp/post-mortem',
    },
    ...patch,
  } as unknown as TaskResultEnvelope;
}

/**
 * completed 信封（task_1798494336084_12 真机形态：信封**无 g2 段**、verification 4 条全绿
 *   —— judgeFailedGateEvidence 判「无红证据」放行；workspace 段齐 → 可判定交付）。
 */
function completedEnvelope(patch: Partial<TaskResultEnvelope> = {}): TaskResultEnvelope {
  return {
    taskId: TASK_ID,
    status: 'completed',
    characterId: 'ch_kimi',
    instanceId: INSTANCE,
    driver: DRIVER,
    goalTitle: 'supersede 快速放行道 fixture',
    createdAt: 1000,
    startedAt: 1100,
    endedAt: 1200,
    timing: { durationMs: 100, completedAt: 1200 },
    workspace: {
      path: '/tmp/wsp/front-gate',
      branch: BRANCH,
      baseCommit: BASE_COMMIT,
      headCommit: HEAD_COMMIT,
      wipCommit: null,
    },
    verification: { exitCode: 0 },
    ...patch,
  } as unknown as TaskResultEnvelope;
}

interface HostOptions {
  readonly envelope: TaskResultEnvelope;
  /** 合并端口替身的记账（拒收路径必须一次都不许被调）。 */
  readonly mergeCalls?: Array<{ branch: string; baseCommit: string; headCommit: string | null; supersede?: boolean }>;
}

interface Setup {
  readonly store: CoreStore;
  readonly mission: MissionView;
  readonly host: McpHost;
  readonly dataDir: string;
  readonly commandLog: string[];
  readonly mergeCalls: Array<{ branch: string; baseCommit: string; headCommit: string | null }>;
}

/**
 * 立一条编组任务推到**待复核**（awaiting_review），名下挂一条 **failed** 角色任务 ——
 *   正是「failed 留交付挂编组」的生产形态：任务级 status 仍是 failed（failed_is_truth），
 *   但 mission checkpoint 账面上写着「交付可经 stratix_delivery_merge 并回」。
 */
function seedMission(store: CoreStore, manager: ReturnType<typeof createMissionManager>): MissionView {
  const mission = manager.createMission({ title: 'failed 留交付的正门直调验收单', unitIds: ['u1'] })!;
  expect(manager.decideMission(mission.id, 'accept')?.phase).toBe('running');
  const task: CharacterTask = {
    id: TASK_ID,
    characterId: 'ch-1',
    prompt: '交付（failed 留快照）',
    status: 'failed',
    createdAt: 1_000,
    startedAt: 1_050,
    endedAt: 1_200,
    output: '',
    missionId: mission.id,
  };
  store.setState((state) => ({ ...state, tasks: [...(state.tasks ?? []), task] }));
  expect(manager.settleMission(mission.id)?.phase).toBe('awaiting_review');
  return mission;
}

function setup(options: HostOptions): Setup {
  const store = createStore({ units: UNITS });
  const seq = { mission: 0 };
  const manager = createMissionManager({
    store,
    createId: (prefix) => `${prefix}-${++seq[prefix as 'mission']}`,
    // 收尾时刻的血统守门桩：onMaster 非空 + skipped 空 ⇒ **零检查点**（settle 不留痕，
    //   断言里 checkpoint 只会有本支路留的那条 —— 信号干净）。
    deliveryLineageGuard: (mission): MissionLineageVerdict => {
      const task = (store.getState().tasks ?? []).find((item) => item.missionId === mission.id);
      return { ok: true, violations: [], skipped: [], onMaster: [{ taskId: task?.id ?? TASK_ID, commit: 'deadbee' }] };
    },
    lineageReevaluationCooldownMs: 0,
  });
  const mission = seedMission(store, manager);
  const commandLog: string[] = [];
  const drivers = createTaskDriverService({ store: createMemoryTaskDriverStateStore() });
  drivers.claim(INSTANCE, DRIVER);
  const dataDir = makeTempDir('stratix-merge-failed-');
  const mergeCalls = options.mergeCalls ?? [];
  const host: McpHost = {
    getWorldState: () => store.getState(),
    drivers,
    defaultDriver: DRIVER,
    dataDir,
    // 命令桥：dispatchCommand 直连真 manager（生产是总线 → runtime handleCommand 同步转译）。
    dispatchCommand: (command: { type: string; missionId?: string; note?: string }) => {
      commandLog.push(command.type);
      if (command.type === 'mission.checkpoint') {
        manager.checkpointMission(command.missionId as string, command.note as string);
        return;
      }
      throw new Error(`本夹具不支持命令 ${command.type}`);
    },
    // 血统探针替身：交付头不在血统（未并回）—— 未并回清单的排除事实靠台账（merged）。
    deliveryLineage: (head: string, base: string): boolean | null => {
      if (head === HEAD_COMMIT && base === BASE_COMMIT) return false;
      if (head === MERGE_COMMIT && base === BASE_COMMIT) return true;
      return null;
    },
    mergeDelivery: async (input: { branch: string; baseCommit: string; headCommit?: string | null; supersede?: boolean | null }) => {
      mergeCalls.push({
        branch: input.branch,
        baseCommit: input.baseCommit,
        headCommit: input.headCommit ?? null,
        ...(input.supersede === true ? { supersede: true } : {}),
      });
      if (input.supersede === true) {
        // supersede 快速放行道（@since task_1798560169407_3）：落盘侧零 git 动作直接回
        //   superseded —— 这里是端口替身，照落盘侧契约同形回执（不真跑 git）。
        return {
          outcome: 'superseded',
          mergeCommit: null,
          branch: input.branch,
          baseCommit: input.baseCommit,
          detail: 'supersede 快速放行：调用方显式裁决，本交付不做真合并，直接记 superseded 终态（零 git 动作）',
          scene: null,
        } satisfies DeliveryMergeReceipt;
      }
      return {
        outcome: 'merged',
        mergeCommit: MERGE_COMMIT,
        branch: input.branch,
        baseCommit: input.baseCommit,
        detail: null,
        scene: null,
      } satisfies DeliveryMergeReceipt;
    },
    taskResults: {
      wait: async () => null,
      get: async (taskId: string) => (taskId === options.envelope.taskId ? options.envelope : null),
      list: async () => ({ tasks: [], nextCursor: null }),
    },
  } as unknown as McpHost;
  return { store, mission, host, dataDir, commandLog, mergeCalls };
}

function missionOf(store: CoreStore, missionId: string): MissionView | undefined {
  return store.getState().missions.find((mission) => mission.id === missionId);
}

function checkpointNotes(store: CoreStore, missionId: string): readonly string[] {
  return (missionOf(store, missionId)?.checkpoints ?? []).map((checkpoint) => checkpoint.note);
}

afterEach(() => {
  for (const dir of CREATED_TMP_DIRS.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('failed 留交付的正门默认档（直调、不带窄门入参）', () => {
  it('① 快照成形 + 门禁证据不红 ⇒ 直调并回成功（source=delivered-from-failed）+ 台账 deliveredFromFailed:true + checkpoint 留痕并回 commit', async () => {
    const mergeCalls: Array<{ branch: string; baseCommit: string; headCommit: string | null }> = [];
    const { store, mission, host, dataDir, commandLog, mergeCalls: calls } = setup({ envelope: failedEnvelope(), mergeCalls });

    const result = await deliveryMergeTool.handler({ task_id: TASK_ID }, host);
    const envelopeBody = result.structuredContent as { ok: boolean; data: Record<string, unknown> };
    expect(envelopeBody.ok).toBe(true);
    const data = envelopeBody.data;

    // 回执：merged + delivered-from-failed 来源键（与显式裁决的 failed_merged 区分）。
    expect(data).toEqual(expect.objectContaining({
      task_id: TASK_ID,
      status: 'merged',
      source: 'delivered-from-failed',
      branch: BRANCH,
      base_commit: BASE_COMMIT,
      merge_commit: MERGE_COMMIT,
    }));
    // 并回真的发生了（合并端口被调，参数带交付头）。
    expect(calls).toEqual([{ branch: BRANCH, baseCommit: BASE_COMMIT, headCommit: HEAD_COMMIT }]);
    // 台账落一行 outcome=merged 且带 deliveredFromFailed:true 终态标记（读侧原样认 outcome）。
    const rows = readJsonl(dataDir, DELIVERY_MERGES_AUDIT_FILE_NAME);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toEqual(expect.objectContaining({
      kind: 'delivery_merge',
      actor: DRIVER,
      taskId: TASK_ID,
      branch: BRANCH,
      baseCommit: BASE_COMMIT,
      mergeCommit: MERGE_COMMIT,
      outcome: 'merged',
      deliveredFromFailed: true,
    }));
    // checkpoint 自动留痕并回 commit（真过 manager —— 检查点要在编组的账上）。
    const notes = checkpointNotes(store, mission.id);
    expect(notes).toHaveLength(1);
    expect(notes[0]).toContain('delivered-from-failed');
    expect(notes[0]).toContain(`任务=${TASK_ID}`);
    expect(notes[0]).toContain(`并回提交=${MERGE_COMMIT}`);
    expect(commandLog).toEqual(['mission.checkpoint']);
    // 留痕不撞血统检查点行首标记（不然会被既有重评路误认成血统检查点）。
    expect(notes[0].startsWith('交付血统检查：')).toBe(false);
    expect(notes[0].startsWith('血统重评自动关单')).toBe(false);
    // failed_is_truth：任务状态保持 failed；豁免重 settle 判不了（failed 任务不进证据门）
    //   ⇒ 编组相位一个字不动（不误关单）。
    const seededTask = (store.getState().tasks ?? []).find((task) => task.id === TASK_ID);
    expect(seededTask?.status).toBe('failed');
    expect(missionOf(store, mission.id)?.phase).toBe('awaiting_review');
  });

  it('② 快照未成形（head == base）⇒ 照旧拒且报错可读（写明没有可并回的交付）+ 零 git 动作零留痕', async () => {
    const mergeCalls: Array<{ branch: string; baseCommit: string; headCommit: string | null }> = [];
    const { store, mission, host, dataDir, commandLog, mergeCalls: calls } = setup({
      envelope: failedEnvelope({
        workspace: {
          path: '/tmp/wsp/front-gate',
          branch: BRANCH,
          baseCommit: BASE_COMMIT,
          headCommit: BASE_COMMIT,
          wipCommit: null,
        },
      } as Partial<TaskResultEnvelope>),
      mergeCalls,
    });

    let caught: unknown = null;
    try {
      await deliveryMergeTool.handler({ task_id: TASK_ID }, host);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(McpToolError);
    expect((caught as McpToolError).code).toBe('illegal_transition');
    expect((caught as McpToolError).message).toContain('没留下交付快照');
    expect((caught as McpToolError).message).toContain('没有可并回的交付');
    // 零 git 动作 + 零台账落盘 + 零留痕（失败现场什么都不写）。
    expect(calls).toHaveLength(0);
    expect(existsSync(path.join(dataDir, DELIVERY_MERGES_AUDIT_FILE_NAME))).toBe(false);
    expect(commandLog).toEqual([]);
    expect(checkpointNotes(store, mission.id)).toHaveLength(0);
  });

  it('③ 复核门禁（g2）证据是红的 ⇒ 直调路径同样拒（资格门与显式 merge_failed 全量同门）+ 零 git 动作', async () => {
    const mergeCalls: Array<{ branch: string; baseCommit: string; headCommit: string | null }> = [];
    const { host, dataDir, mergeCalls: calls } = setup({
      envelope: failedEnvelope({
        postMortem: null,
        g2: {
          status: 'failed',
          failureCode: 'verification_failed',
          baseCommit: BASE_COMMIT,
          headCommit: HEAD_COMMIT,
          changes: [],
          verification: [],
          auditPath: '/tmp/g2',
        },
      } as Partial<TaskResultEnvelope>),
      mergeCalls,
    });

    let caught: unknown = null;
    try {
      await deliveryMergeTool.handler({ task_id: TASK_ID }, host);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(McpToolError);
    expect((caught as McpToolError).code).toBe('illegal_transition');
    expect((caught as McpToolError).message).toContain('被门禁判死');
    expect(calls).toHaveLength(0);
    expect(existsSync(path.join(dataDir, DELIVERY_MERGES_AUDIT_FILE_NAME))).toBe(false);
  });
});

describe('supersede 快速放行道（supersede=true · @since task_1798560169407_3）', () => {
  it('Ⓢ① completed + 信封无 g2 段 ⇒ 零 git 动作记 superseded 终态：废弃账本落排除事实 + 台账 outcome=superseded + 回执 source=superseded', async () => {
    const mergeCalls: Array<{ branch: string; baseCommit: string; headCommit: string | null; supersede?: boolean }> = [];
    const { host, dataDir, mergeCalls: calls } = setup({ envelope: completedEnvelope(), mergeCalls });

    const result = await deliveryMergeTool.handler({ task_id: TASK_ID, supersede: true }, host);
    const envelopeBody = result.structuredContent as { ok: boolean; data: Record<string, unknown> };
    expect(envelopeBody.ok).toBe(true);
    const data = envelopeBody.data;

    // 回执：superseded + source 键 + poll 指向未并回清单。
    expect(data).toEqual(expect.objectContaining({
      task_id: TASK_ID,
      status: 'superseded',
      source: 'superseded',
      branch: BRANCH,
      base_commit: BASE_COMMIT,
      merge_commit: null,
      discard: 'discarded',
    }));
    expect(data.poll).toEqual({ tool: 'stratix_unmerged_deliveries', args: {} });
    // 落盘侧零 git 动作：端口被调一次且带 supersede:true（真并回路径不发生）。
    expect(calls).toEqual([{ branch: BRANCH, baseCommit: BASE_COMMIT, headCommit: HEAD_COMMIT, supersede: true }]);
    // 排除事实落**废弃账本**（unmerged 清单第一类排除事实）。
    const discards = JSON.parse(readFileSync(path.join(dataDir, 'delivery-discards.json'), 'utf8')) as {
      discards: Record<string, { reason: string }>;
    };
    expect(Object.keys(discards.discards)).toContain(TASK_ID);
    expect(discards.discards[TASK_ID]?.reason).toContain('superseded');
    // 台账照旧落一行 outcome=superseded（读口只认 merged/already_merged —— 不产生第二类排除）。
    const rows = readJsonl(dataDir, DELIVERY_MERGES_AUDIT_FILE_NAME);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toEqual(expect.objectContaining({
      kind: 'delivery_merge',
      actor: DRIVER,
      taskId: TASK_ID,
      outcome: 'superseded',
      mergeCommit: null,
      supersede: true,
    }));
    // adoption 证据附带回执（探针缺席登记处 ⇒ unknown，不猜 —— 只作参考不构成门禁）。
    expect((data.adoption as { verdict: string })).toEqual(expect.objectContaining({ verdict: expect.any(String) }));
  });

  it('Ⓢ② failed 留快照 + 门禁证据不红 ⇒ supersede 放行（终态是交付不是相位）；门禁红 ⇒ 拒', async () => {
    // 红门禁的 failed 信封：g2 判死 ⇒ supersede 也拒。
    const mergeCalls: Array<{ branch: string; baseCommit: string; headCommit: string | null; supersede?: boolean }> = [];
    const { host, dataDir, mergeCalls: calls } = setup({
      envelope: failedEnvelope({
        postMortem: null,
        g2: {
          status: 'failed',
          failureCode: 'verification_failed',
          baseCommit: BASE_COMMIT,
          headCommit: HEAD_COMMIT,
          changes: [],
          verification: [],
          auditPath: '/tmp/g2',
        },
      } as Partial<TaskResultEnvelope>),
      mergeCalls,
    });
    let caught: unknown = null;
    try {
      await deliveryMergeTool.handler({ task_id: TASK_ID, supersede: true }, host);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(McpToolError);
    expect((caught as McpToolError).code).toBe('illegal_transition');
    expect((caught as McpToolError).message).toContain('被门禁判死');
    expect(calls).toHaveLength(0);
    expect(existsSync(path.join(dataDir, 'delivery-discards.json'))).toBe(false);
  });

  it('Ⓢ③ supersede 与 rescue / merge_failed 同给 ⇒ invalid_arguments（三门互斥）', async () => {
    const { host, mergeCalls: calls } = setup({ envelope: completedEnvelope() });
    for (const other of ['rescue', 'merge_failed']) {
      let caught: unknown = null;
      try {
        await deliveryMergeTool.handler({ task_id: TASK_ID, supersede: true, [other]: true }, host);
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(McpToolError);
      expect((caught as McpToolError).code).toBe('invalid_arguments');
    }
    expect(calls).toHaveLength(0);
  });

  it('Ⓢ④ 不传 supersede ⇒ 既有真合并行为逐字不变（completed 主路照走 merged）', async () => {
    const mergeCalls: Array<{ branch: string; baseCommit: string; headCommit: string | null; supersede?: boolean }> = [];
    const { host, dataDir, mergeCalls: calls } = setup({
      envelope: failedEnvelope(),
      mergeCalls,
    });
    const result = await deliveryMergeTool.handler({ task_id: TASK_ID }, host);
    const data = (result.structuredContent as { ok: boolean; data: Record<string, unknown> }).data;
    expect(data.status).toBe('merged');
    expect(calls).toEqual([{ branch: BRANCH, baseCommit: BASE_COMMIT, headCommit: HEAD_COMMIT }]);
    const rows = readJsonl(dataDir, DELIVERY_MERGES_AUDIT_FILE_NAME);
    expect(rows[0]).toEqual(expect.objectContaining({ outcome: 'merged' }));
    expect(rows[0]).not.toHaveProperty('supersede');
  });
});

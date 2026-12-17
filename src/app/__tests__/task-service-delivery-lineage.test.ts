/**
 * 单测：交付血统守门的**服务侧接线**（app/services/task-service.ts + core/mission/lineage.ts）。
 *
 * 钉的是「证据从哪来、探针问谁」这两件事：
 *   ① 角色任务完成时把交付审计里的 commit + 改动清单记进台账（编组任务维度）；
 *   ② 关单那一刻守门按台账判「在不在 master 血统上」，越线 ⇒ 关单被拒、错误点名任务 id 与 commit。
 *
 * 判据本身（豁免规则）的单测在 core/mission/__tests__/lineage.test.ts；
 * 守门接线的单测在 core/mission/__tests__/mission-delivery-lineage.test.ts。
 * 本文件不造真仓库：探针是注入的假探针（deps.deliveryLineageProbe），git 一次都不跑。
 *
 * 夹具照 zero-change-close.test.ts 的 harness：假租约 + 真 task-service 全链路。
 */

import { resetBus } from '../../core/bus';
import {
  createMissionManager,
  type MissionLineageProbeResult,
} from '../../core/mission';
import { createStore, type CoreStore } from '../../core/store';
import { createTaskManager } from '../../core/task';
import type { CharacterView, DetectedAgent, WorldState } from '../../core/types';
import type { TaskDeliveryReview } from '../services/task-delivery';
import {
  createTaskService,
  type TaskPersistRecord,
  type TaskServiceDeps,
  type TaskTransportFactory,
} from '../services/task-service';
import type {
  TaskWorkspaceLease,
  TaskWorkspaceLifecycle,
  TaskWorkspacePrepareInput,
} from '../services/task-workspace-lifecycle';

const CHARACTER: CharacterView = {
  id: 'ch-lineage',
  name: '观澜',
  persona: '按交付合同验收。',
  level: 1,
  experience: 0,
  agentKind: 'claude-code',
  skinId: null,
  externalSessionId: null,
};

const DETECTED: readonly DetectedAgent[] = [
  { kind: 'claude-code', tier: 'T1', installed: true, status: 'installed', version: '1.0.0', path: '/usr/bin/claude' },
];

const MISSION_ID = 'mission_delivery_lineage';
const BASE_COMMIT = 'base-commit';
const AUDIT_PATH = '/tmp/fake-artifacts/delivery.json';

async function flush(): Promise<void> {
  for (let index = 0; index < 24; index += 1) await Promise.resolve();
}

interface HarnessOptions {
  /** 本次交付的 commit（进台账，血统判定的事实源）。 */
  readonly headCommit: string;
  /** 本次交付改动的文件。 */
  readonly changes: readonly string[];
  /** 探针结论：off-master = 不在 master 血统；ancestor = 已合并。 */
  readonly probe: 'off-master' | 'ancestor';
  /**
   * 收尾（settle）落的 WIP commit（缺省 = 与复核快照同一个头）。
   *
   * why 分开：交付复核（reviewDelivery）跑在收尾**之前** —— worker 没在工作区里自行提交时，
   *   复核快照里的 head 还是基点（已并回 master）；真正的交付头是收尾落的那笔 WIP commit。
   *   血统台账记哪个头，决定了血统门对着哪个 commit 判（@since task_1797530939138_3）。
   */
  readonly settledHeadCommit?: string;
  /** 逐 commit 的探针结论（缺省 = 全部按 probe 判）。 */
  readonly probeByCommit?: Record<string, MissionLineageProbeResult>;
}

function makeHarness(options: HarnessOptions) {
  resetBus();
  const store = createStore();
  store.setState((state) => ({
    ...state,
    characters: [CHARACTER],
    detectedAgents: [...DETECTED],
    missions: [{
      id: MISSION_ID,
      title: '合并链完整性守卫',
      phase: 'running',
      unitIds: [],
      createdAt: 1,
    }],
  }));
  const manager = createTaskManager({ store, now: () => 1000 });
  // mission manager 用真实时钟：Notice 按真实时钟修剪（假时钟会让通知一落地就被剔掉）。
  const missionManager = createMissionManager({ store });
  const missionReports: TaskPersistRecord[] = [];
  const createTransport: TaskTransportFactory = () => ({
    spawn: async function* spawn() {
      yield { type: 'message' as const, text: '执行完毕' };
      yield { type: 'done' as const, exitCode: 0, text: '执行完毕', sessionId: null };
    },
  });
  const workspaceLifecycle: TaskWorkspaceLifecycle = {
    prepare: async (input: TaskWorkspacePrepareInput): Promise<TaskWorkspaceLease> => ({
      cwd: '/tmp/fake-worktree',
      branch: input.workspace.branch ?? 'stratix/lineage',
      baseCommit: BASE_COMMIT,
      executionEnvironment: { dataDir: '/tmp/fake-exec/data', logDir: '/tmp/fake-exec/logs' },
      reviewDelivery: async (): Promise<TaskDeliveryReview> => ({
        status: 'passed',
        failureCode: null,
        auditPath: AUDIT_PATH,
        audit: {
          version: 1,
          taskId: input.taskId,
          status: 'passed',
          failureCode: null,
          baseCommit: BASE_COMMIT,
          headCommit: options.headCommit,
          changes: options.changes,
          verificationCommands: ['npm test'],
          verification: [{
            command: 'npm test',
            cwd: '/tmp/fake-worktree',
            exitCode: 0,
            timedOut: false,
            durationMs: 1,
            stdout: '1 passed',
            stderr: '',
          }],
          writeScope: {
            status: 'passed',
            allowedPaths: ['reports'],
            forbiddenPaths: [],
            violations: [],
          },
          auditPath: AUDIT_PATH,
          startedAt: '2026-12-13T00:00:00.000Z',
          endedAt: '2026-12-13T00:00:00.001Z',
        },
      }),
      settle: async () => ({
        directory: '/tmp/fake-worktree',
        branch: 'stratix/lineage',
        headCommit: options.settledHeadCommit ?? options.headCommit,
        retained: true,
        artifactDirectory: '/tmp/fake-artifacts',
      }),
    }),
  };
  const deps: TaskServiceDeps = {
    getState: (): WorldState => store.getState(),
    createTransport,
    taskManager: manager,
    persistTask: () => undefined,
    onMissionSettled: (record) => {
      missionReports.push(record);
      if (!record.missionId) return;
      if (record.status === 'completed') missionManager.settleMission(record.missionId);
      else if (record.status === 'failed') missionManager.noteTaskFailure(record.missionId, record.id, record.output);
    },
    workspaceLifecycle,
    cwdProvider: () => '/tmp/project-root',
    // 血统探针：假探针（不跑 git）—— 'off-master' = 不在 master 血统上。
    deliveryLineageProbe: (commit: string) =>
      options.probeByCommit?.[commit] ?? options.probe,
  };
  const service = createTaskService(deps);
  const stop = service.start();
  return { store, manager, missionManager, missionReports, stop };
}

/** 派一条挂编组、带工作区交付合同的任务。 */
function assignWorkspaceTask(manager: ReturnType<typeof createTaskManager>) {
  const task = manager.assignTask({
    characterId: CHARACTER.id,
    prompt: '交付一份报告',
    missionId: MISSION_ID,
    workspace: {
      branch: 'stratix/lineage',
      retain: true,
      delivery: {
        allowedPaths: ['reports'],
        forbiddenPaths: [],
        verificationCommands: ['npm test'],
      },
    },
  });
  expect(task).not.toBeNull();
  return task!;
}

/** 编组任务上的检查点文本。 */
function checkpointNotes(store: CoreStore): string {
  return (store.getState().missions[0]?.checkpoints ?? []).map((item) => item.note).join('\n');
}

afterEach(() => resetBus());

describe('交付血统守门 · 服务侧接线', () => {
  it('代码交付不在 master 血统 ⇒ 自动收尾留痕点名，显式关单被拒（错误里有任务 id 与 commit）', async () => {
    const h = makeHarness({ headCommit: 'off-master-commit', changes: ['src/core/foo.ts'], probe: 'off-master' });
    try {
      const task = assignWorkspaceTask(h.manager);
      await flush();

      // 任务完成、编组任务落到待复核
      expect(h.store.getState().tasks?.find((item) => item.id === task.id)?.status).toBe('completed');
      expect(h.store.getState().missions[0]?.phase).toBe('awaiting_review');
      // 自动收尾路径留痕：点名哪条任务的哪个 commit 不在血统上
      const notes = checkpointNotes(h.store);
      expect(notes).toContain(task.id);
      expect(notes).toContain('off-master-commit');

      // 显式关单被拒：任务不动，报错点名任务 id 与 commit
      expect(h.missionManager.completeMission(MISSION_ID)).toBeNull();
      expect(h.store.getState().missions[0]?.phase).toBe('awaiting_review');
      const warnText = h.store
        .getState()
        .notices.filter((notice) => notice.level === 'warn')
        .map((notice) => notice.text)
        .join('\n');
      expect(warnText).toContain(task.id);
      expect(warnText).toContain('off-master-commit');
    } finally {
      h.stop();
    }
  });

  it('纯报告交付不在 master 血统 ⇒ 豁免，显式关单照常通过', async () => {
    const h = makeHarness({ headCommit: 'report-commit', changes: ['reports/delivery.md'], probe: 'off-master' });
    try {
      const task = assignWorkspaceTask(h.manager);
      await flush();

      expect(h.store.getState().tasks?.find((item) => item.id === task.id)?.status).toBe('completed');
      expect(h.store.getState().missions[0]?.phase).toBe('awaiting_review');
      expect(h.missionManager.completeMission(MISSION_ID)?.phase).toBe('done');
      expect(h.store.getState().missions[0]?.phase).toBe('done');
    } finally {
      h.stop();
    }
  });

  it('合并后（commit 已是 master 祖先）⇒ 显式关单照常通过', async () => {
    const h = makeHarness({ headCommit: 'merged-commit', changes: ['src/core/foo.ts'], probe: 'ancestor' });
    try {
      const task = assignWorkspaceTask(h.manager);
      await flush();

      expect(h.store.getState().tasks?.find((item) => item.id === task.id)?.status).toBe('completed');
      expect(h.missionManager.completeMission(MISSION_ID)?.phase).toBe('done');
      expect(h.store.getState().missions[0]?.phase).toBe('done');
    } finally {
      h.stop();
    }
  });

  /**
   * @since task_1797530939138_3：worker **没在工作区里自行提交**（复核快照里的头还是基点）
   *   ⇒ 血统台账必须记**收尾落的那笔 WIP commit**（真正的交付头）。
   *
   * why 钉这条：真机事故 2026-12-18 01:47 / 01:58（mission_1797528823832_9 /
   *   mission_1797528701889_5）—— 台账记的是基点（已并回 master）⇒ 血统门对着基点判
   *   「在血统上」⇒ 越线交付被静默放过 ⇒ 无血统检查点 ⇒ 编组滞留待复核。
   */
  it('worker 未自行提交 ⇒ 血统证据取收尾 WIP commit（不是基点）⇒ 越线照常留痕点名', async () => {
    const h = makeHarness({
      headCommit: BASE_COMMIT, // 复核快照：worker 没提交 ⇒ HEAD 还是基点（已并回 master）
      settledHeadCommit: 'wip-delivery-commit', // 收尾落的真交付头
      changes: ['src/core/foo.ts'],
      probe: 'ancestor', // 基点确实在 master 血统上
      probeByCommit: { 'wip-delivery-commit': 'off-master' }, // 真交付头不在 master 血统上
    });
    try {
      const task = assignWorkspaceTask(h.manager);
      await flush();

      expect(h.store.getState().tasks?.find((item) => item.id === task.id)?.status).toBe('completed');
      const notes = checkpointNotes(h.store);
      // 留痕点名的必须是**收尾那笔**（不是基点）。
      expect(notes).toContain('wip-delivery-commit');
      expect(notes).not.toContain(BASE_COMMIT);
    } finally {
      h.stop();
    }
  });
});

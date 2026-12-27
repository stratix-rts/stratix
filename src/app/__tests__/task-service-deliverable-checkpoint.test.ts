/**
 * 单测：交付点验信号（@since task_1798251146645_4）—— completed 收尾时把合同
 *   deliverables 的**写语义**交付物逐条对着工作树核对，缺失 ⇒ 留**点验信号**
 *   （编组检查点 + 日志），只留痕不改完成判定。
 *
 * 钉三类（SPEC 原文）：
 *   ① 声明路径全在位 ⇒ 无信号（零检查点零日志）；
 *   ② 缺 ⇒ 信号点名缺失路径（检查点 note 含缺失清单，日志可见，声明原文保留）；
 *   ③ deliverables 空 / 无可识别写路径 ⇒ 零信号零开销（不写检查点）。
 *
 * 不钉判定语义：completed 判定本身（G2 门禁 / 零改动门 / 证据完整性门）零改动，
 *   既有 completed/failed 判定测试零改动 —— 本文件只钉「信号写不写、点名点得准不准」。
 *   （@since task_1798366969699_57 起有一条例外：编组战报**硬门禁**会在战报缺失时把
 *   completed 改判 failed —— 那是另一道门（判定面 = G2 审计改动清单），与本旁路信号
 *   （判定面 = 工作树探测探针）正交 ⇒ 本夹具的审计改动清单带上战报（判完成），
 *   探针照旧按「工作树里没有」给信号，两机制各测各的。）
 *
 * 判定本体（inspectDeliverableCheckpoints）另钉：同源口径（写语义摞）、占位 / glob 归口、
 *   fail-open（探测抛错 / 窄口未接 ⇒ 不报缺失）、无文本 ⇒ null。
 *
 * 夹具照 task-service-delivery-lineage.test.ts 的 harness：真 taskManager + 假租约 +
 *   真 task-service 全链路；存在性探测是注入的假探针（deps.deliverableExistenceProbe），
 *   磁盘一次都不碰。
 */

import { resetBus } from '../../core/bus';
import { createMissionManager } from '../../core/mission';
import { createStore, type CoreStore } from '../../core/store';
import { createTaskManager } from '../../core/task';
import type { CharacterView, DetectedAgent, WorldState } from '../../core/types';
import type { TaskDeliveryReview } from '../services/task-delivery';
import {
  createTaskService,
  inspectDeliverableCheckpoints,
  type DeliverableExistenceProbe,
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
  id: 'ch-delivery-checkpoint',
  name: '点验',
  persona: '按交付合同点验交付物。',
  level: 1,
  experience: 0,
  agentKind: 'claude-code',
  skinId: null,
  externalSessionId: null,
};

const DETECTED: readonly DetectedAgent[] = [
  { kind: 'claude-code', tier: 'T1', installed: true, status: 'installed', version: '1.0.0', path: '/usr/bin/claude' },
];

const MISSION_ID = 'mission_deliverable_checkpoint';
const BASE_COMMIT = 'base-commit';
const AUDIT_PATH = '/tmp/fake-artifacts/delivery.json';

/**
 * 合同 deliverables 文本（三类钉共用一份）：
 *   两条写语义声明（实现文件 + 占位形态战报）+ 一条读语义参考（不点验）。
 */
const DELIVERABLES_TEXT =
  '交付物：\n' +
  '- src/stratix-gateway/service/task-execution.ts（实现）\n' +
  '- reports/weak-model/task_<id>.md（战报，占位形态）\n' +
  '参考 docs/NOT-A-DELIVERABLE.md（读语义路径，不点验）';

async function flush(): Promise<void> {
  for (let index = 0; index < 24; index += 1) await Promise.resolve();
}

/** 编组 brief。 */
function missionBrief(deliverables: string | undefined) {
  return {
    id: MISSION_ID,
    title: '交付点验信号',
    phase: 'running' as const,
    unitIds: [] as string[],
    createdAt: 1,
    ...(deliverables === undefined ? {} : { brief: { deliverables } }),
  };
}

interface HarnessOptions {
  /** 假探针的「工作树里有什么」（工作树根下的相对路径集合）。 */
  readonly present: readonly string[];
  /** 编组 brief.deliverables（undefined = 编组没带 brief）。 */
  readonly deliverables?: string;
  /** 是否注入探测窄口（缺省 = 注入；false 钉「缺省不接 ⇒ 判不了 ⇒ 零信号」）。 */
  readonly withProbe?: boolean;
}

function makeHarness(options: HarnessOptions) {
  resetBus();
  const store = createStore();
  store.setState((state) => ({
    ...state,
    characters: [CHARACTER],
    detectedAgents: [...DETECTED],
    missions: [missionBrief(options.deliverables)],
  }));
  const manager = createTaskManager({ store, now: () => 1000 });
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
      branch: input.workspace.branch ?? 'stratix/checkpoint',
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
          headCommit: 'delivery-commit',
          // 战报在改动清单里（硬门禁的判定面）⇒ completed 照落；信号语义由探针（工作树
          //   存在性）单独驱动 —— 两条判定面正交，见文件头例外说明。
          changes: ['src/stratix-gateway/service/task-execution.ts', `reports/weak-model/${input.taskId}.md`],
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
            allowedPaths: ['src'],
            forbiddenPaths: [],
            violations: [],
          },
          auditPath: AUDIT_PATH,
          startedAt: '2026-12-26T00:00:00.000Z',
          endedAt: '2026-12-26T00:00:00.001Z',
        },
      }),
      settle: async () => ({
        directory: '/tmp/fake-worktree',
        branch: 'stratix/checkpoint',
        headCommit: 'delivery-commit',
        retained: true,
        artifactDirectory: '/tmp/fake-artifacts',
      }),
    }),
  };
  /** 假探针：present 集合 + 「目录前缀非空即命中」两条规则（照探测壳口径，不碰真盘）。 */
  const probe: DeliverableExistenceProbe = {
    exists: (workspaceCwd, relPath) => {
      void workspaceCwd;
      if (options.present.includes(relPath)) return true;
      return options.present.some((entry) => entry.startsWith(`${relPath}/`));
    },
  };
  const logLines: string[] = [];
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
    // 编组域窄口照生产接线（stratix-service.ts：missionReassign: mission）——
    //   点验信号走 checkpointMission 落检查点，这里传的就是 core manager 本尊。
    missionReassign: missionManager,
    logger: (line) => {
      logLines.push(line);
    },
    ...(options.withProbe === false ? {} : { deliverableExistenceProbe: probe }),
  };
  const service = createTaskService(deps);
  const stop = service.start();
  const h = { store, manager, missionManager, missionReports, stop, logLines };
  return h;
}

/** 派一条挂编组、带工作区交付合同的任务。 */
function assignWorkspaceTask(manager: ReturnType<typeof createTaskManager>) {
  const task = manager.assignTask({
    characterId: CHARACTER.id,
    prompt: '交付实现与战报',
    missionId: MISSION_ID,
    workspace: {
      branch: 'stratix/checkpoint',
      retain: true,
      delivery: {
        allowedPaths: ['src'],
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

describe('交付点验信号 · completed 收尾接线（task_1798251146645_4）', () => {
  it('声明交付物全在位 ⇒ 无信号（检查点与日志都干净）', async () => {
    const h = makeHarness({
      deliverables: DELIVERABLES_TEXT,
      // 实现文件存在 + 占位战报的目录前缀有东西（目录非空即命中，探测壳口径）。
      present: ['src/stratix-gateway/service/task-execution.ts', 'reports/weak-model/task_x.md'],
    });
    try {
      const task = assignWorkspaceTask(h.manager);
      await flush();

      expect(h.store.getState().tasks?.find((item) => item.id === task.id)?.status).toBe('completed');
      expect(checkpointNotes(h.store)).not.toContain('交付点验');
      expect(h.logLines.filter((line) => line.includes('交付点验信号'))).toHaveLength(0);
    } finally {
      h.stop();
    }
  });

  it('缺一类交付物 ⇒ 检查点信号点名缺失清单，日志同拍留痕（完成判定不受影响）', async () => {
    const h = makeHarness({
      deliverables: DELIVERABLES_TEXT,
      // 实现文件在位；reports/ 整个目录不存在 ⇒ 占位战报判缺失。
      present: ['src/stratix-gateway/service/task-execution.ts'],
    });
    try {
      const task = assignWorkspaceTask(h.manager);
      await flush();

      // 完成判定零改动：信号是旁路，任务照常 completed。
      expect(h.store.getState().tasks?.find((item) => item.id === task.id)?.status).toBe('completed');
      const notes = checkpointNotes(h.store);
      expect(notes).toContain('交付点验');
      expect(notes).toContain(task.id);
      expect(notes).toContain('缺 1/2 项交付物');
      // 点名的是声明原文（占位形态不折成前缀报）。
      expect(notes).toContain('reports/weak-model/task_<id>.md');
      // 读语义参考路径不点验（不在声明摞里）。
      expect(notes).not.toContain('docs/NOT-A-DELIVERABLE.md');
      // 日志同拍留痕（父会话 / 运维一眼可见）。
      expect(h.logLines.filter((line) => line.includes('交付点验信号')).join('\n')).toContain(
        'reports/weak-model/task_<id>.md',
      );
    } finally {
      h.stop();
    }
  });

  it('deliverables 为空 / 编组没带 brief ⇒ 零信号零开销（不写检查点）', async () => {
    const h = makeHarness({ deliverables: undefined, present: [] });
    try {
      const task = assignWorkspaceTask(h.manager);
      await flush();

      expect(h.store.getState().tasks?.find((item) => item.id === task.id)?.status).toBe('completed');
      expect(checkpointNotes(h.store)).not.toContain('交付点验');
      expect(h.logLines.filter((line) => line.includes('交付点验信号'))).toHaveLength(0);
    } finally {
      h.stop();
    }
  });

  it('探测窄口缺省不接 ⇒ 判不了 ⇒ 零信号（fail-open 不猜）', async () => {
    const h = makeHarness({ deliverables: DELIVERABLES_TEXT, present: [], withProbe: false });
    try {
      const task = assignWorkspaceTask(h.manager);
      await flush();

      expect(h.store.getState().tasks?.find((item) => item.id === task.id)?.status).toBe('completed');
      expect(checkpointNotes(h.store)).not.toContain('交付点验');
      expect(h.logLines.filter((line) => line.includes('交付点验信号'))).toHaveLength(0);
    } finally {
      h.stop();
    }
  });
});

describe('交付点验 · 判定本体（inspectDeliverableCheckpoints，纯函数）', () => {
  const probeOf = (present: readonly string[]): DeliverableExistenceProbe => ({
    exists: (_cwd, relPath) =>
      present.includes(relPath) || present.some((entry) => entry.startsWith(`${relPath}/`)),
  });

  it('写语义摞才点验：读语义参考路径不进声明清单', () => {
    const report = inspectDeliverableCheckpoints(
      '交付 src/a.ts；参考 docs/guide.md 先读',
      '/tmp/ws',
      probeOf([]),
    );
    expect(report?.declared).toEqual(['src/a.ts']);
    expect(report?.missing).toEqual(['src/a.ts']);
  });

  it('目录条目（尾斜杠形态）按「目录非空」命中', () => {
    const present = inspectDeliverableCheckpoints('交付 reports/perf/', '/tmp/ws', probeOf(['reports/perf/x.md']));
    expect(present).toBeNull(); // 全部在位 ⇒ 无报告
    const empty = inspectDeliverableCheckpoints('交付 reports/perf/', '/tmp/ws', probeOf([]));
    expect(empty?.missing).toEqual(['reports/perf/']);
  });

  it('占位路径按已知目录前缀探测，报告仍报声明原文', () => {
    const report = inspectDeliverableCheckpoints(
      '战报：reports/weak-model/task_<id>.md',
      '/tmp/ws',
      probeOf(['reports/weak-model']),
    );
    expect(report).toBeNull(); // 前缀命中 ⇒ 在位
    const missing = inspectDeliverableCheckpoints(
      '战报：reports/weak-model/task_<id>.md',
      '/tmp/ws',
      probeOf([]),
    );
    expect(missing?.missing).toEqual(['reports/weak-model/task_<id>.md']);
  });

  it('fail-open：探测抛错按在位处理；窄口未接 ⇒ 不判（null）', () => {
    const throwing: DeliverableExistenceProbe = {
      exists: () => {
        throw new Error('fs exploded');
      },
    };
    expect(inspectDeliverableCheckpoints('交付 src/a.ts', '/tmp/ws', throwing)).toBeNull();
    expect(inspectDeliverableCheckpoints('交付 src/a.ts', '/tmp/ws', undefined)).toBeNull();
    expect(inspectDeliverableCheckpoints(undefined, '/tmp/ws', probeOf([]))).toBeNull();
    expect(inspectDeliverableCheckpoints('没有路径形态的散文', '/tmp/ws', probeOf([]))).toBeNull();
    expect(inspectDeliverableCheckpoints('交付 src/a.ts', undefined, probeOf([]))).toBeNull();
  });

  it('note 有界纪律不写进报告层 —— 缺失清单保序全文（截断在发射器）', () => {
    const text = `交付 ${Array.from({ length: 40 }, (_, index) => `src/mod${index}.ts`).join('、')}`;
    const report = inspectDeliverableCheckpoints(text, '/tmp/ws', probeOf([]));
    expect(report?.declared).toHaveLength(40);
    expect(report?.missing).toHaveLength(40);
  });
});

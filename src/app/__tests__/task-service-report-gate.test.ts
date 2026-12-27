/**
 * 单测：编组战报硬门禁（@since task_1798366969699_57 · 交付门禁治本）—— completed 收尾时
 *   编组合同 deliverables 声明了战报（reports/weak-model/ 前缀 + task_<本任务id>.md 形态，
 *   占位或实例化都算）而 G2 审计改动清单里没有它 ⇒ **拦 complete**：不落 completed，
 *   按「缺战报：」前缀落 failed ⇒ 分类码 mission_report_missing ⇒ 编组 hold 档
 *   （不连坐 cancelled，补交战报后可重派）。
 *
 * 钉五案（SPEC 原文）：
 *   ① 战报在位 ⇒ completed（门禁零痕迹，收尾链逐字走既有路）；
 *   ② 缺失 ⇒ failed + 失败原因首前缀「缺战报：」+ 编组检查点 hold 留痕（不连坐）；
 *   ③ 路径走样（reports/ 根形态 / 文件名对不上本任务 id）⇒ 同拦；
 *   ④ 无声明（无 brief / deliverables 无路径形态）⇒ completed（零影响）；
 *   ⑤ 纯报告单豁免（改动全在 reports/ 下）⇒ completed 不拦；豁免剔除后的原始清单
 *      （preExemptionChanges）才是判定面 —— 战报被豁免登记误吞时照样判得出「写没写」。
 *
 * 夹具照 task-service-deliverable-checkpoint.test.ts 的 harness：真 taskManager + 假租约 +
 *   真 task-service 全链路；G2 审计是假租约里构造的（磁盘一次都不碰，门禁不走探测探针）。
 *
 * hold 档断言通道：失败分流的 hold 档**不过** onMissionSettled（组合根的 failed 分支会把
 *   编组打成 cancelled，hold 档语义是不连坐 ⇒ 生产不回调它）⇒ 断言走
 *   onMissionInfrastructureFailure（hold 档专用口）+ 编组检查点（noteTaskFailure 落账）。
 */

import { resetBus } from '../../core/bus';
import { createMissionManager } from '../../core/mission';
import { createStore } from '../../core/store';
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
  id: 'ch-report-gate',
  name: '战报门',
  persona: '编组战报没写出来就不放 complete。',
  level: 1,
  experience: 0,
  agentKind: 'claude-code',
  skinId: null,
  externalSessionId: null,
};

const DETECTED: readonly DetectedAgent[] = [
  { kind: 'claude-code', tier: 'T1', installed: true, status: 'installed', version: '1.0.0', path: '/usr/bin/claude' },
];

const MISSION_ID = 'mission_report_gate';
const BASE_COMMIT = 'base-commit';
const AUDIT_PATH = '/tmp/fake-artifacts/delivery.json';
const IMPLEMENTATION_PATH = 'src/stratix-gateway/service/task-execution.ts';

/** 合同 deliverables：一条写语义实现声明 + 一条占位形态战报声明。 */
const DELIVERABLES_TEXT =
  '交付物：\n' +
  `- ${IMPLEMENTATION_PATH}（实现）\n` +
  '- reports/weak-model/task_<id>.md（战报，占位形态）';

/** 改动清单：静态集合，或按任务 id 实例化（战报在位案要用真 id 拼路径）。 */
type ChangesSpec = readonly string[] | ((taskId: string) => readonly string[]);
const changesOf = (spec: ChangesSpec | undefined, taskId: string): readonly string[] =>
  spec === undefined ? [IMPLEMENTATION_PATH] : typeof spec === 'function' ? spec(taskId) : spec;

async function flush(): Promise<void> {
  for (let index = 0; index < 24; index += 1) await Promise.resolve();
}

/** 编组 brief。 */
function missionBrief(deliverables: string | undefined) {
  return {
    id: MISSION_ID,
    title: '编组战报硬门禁',
    phase: 'running' as const,
    unitIds: [] as string[],
    createdAt: 1,
    ...(deliverables === undefined ? {} : { brief: { deliverables } }),
  };
}

interface HarnessOptions {
  /** 编组 brief.deliverables（undefined = 编组没带 brief）。 */
  readonly deliverables?: string;
  /** G2 审计的豁免剔除后清单（缺省 = 实现在位）。 */
  readonly changes?: ChangesSpec;
  /** G2 审计的豁免剔除前原始清单（缺省 = 不带该字段）。 */
  readonly preExemptionChanges?: ChangesSpec;
}

/** 失败留痕记录（hold 档经 onMissionInfrastructureFailure，completed 经 onMissionSettled）。 */
type SettleRecord = TaskPersistRecord;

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
      branch: input.workspace.branch ?? 'stratix/report-gate',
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
          changes: [...changesOf(options.changes, input.taskId)],
          ...(options.preExemptionChanges === undefined ? {} : {
            preExemptionChanges: [...changesOf(options.preExemptionChanges, input.taskId)],
          }),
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
            allowedPaths: ['src', 'reports'],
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
        branch: 'stratix/report-gate',
        headCommit: 'delivery-commit',
        retained: true,
        artifactDirectory: '/tmp/fake-artifacts',
      }),
    }),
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
      // 夹具只复刻 completed 支路：failed 走的是失败分流专用口（见下）——
      //   hold 档的编组留痕不过 onMissionSettled（组合根的 failed 分支会把编组打成
      //   cancelled，hold 档语义是不连坐 ⇒ 生产不回调它）。
      if (record.status === 'completed') missionManager.settleMission(record.missionId);
    },
    // 失败分流 hold 档的专用口（组合根接线语义：infra 失败留痕 + 记检查点）。
    onMissionInfrastructureFailure: (record) => {
      missionReports.push(record);
      if (record.missionId) missionManager.noteTaskFailure(record.missionId, record.id, record.output);
    },
    workspaceLifecycle,
    cwdProvider: () => '/tmp/project-root',
    missionReassign: missionManager,
    logger: (line) => {
      logLines.push(line);
    },
  };
  const service = createTaskService(deps);
  const stop = service.start();
  return { store, manager, missionManager, missionReports, stop, logLines };
}

/** 派一条挂编组、带工作区交付合同的任务。 */
function assignWorkspaceTask(manager: ReturnType<typeof createTaskManager>) {
  const task = manager.assignTask({
    characterId: CHARACTER.id,
    prompt: '交付实现与战报',
    missionId: MISSION_ID,
    workspace: {
      branch: 'stratix/report-gate',
      retain: true,
      delivery: {
        allowedPaths: ['src', 'reports'],
        forbiddenPaths: [],
        verificationCommands: ['npm test'],
      },
    },
  });
  expect(task).not.toBeNull();
  return task!;
}

/** 编组任务上的检查点文本。 */
function checkpointNotes(store: ReturnType<typeof createStore>): string {
  return (store.getState().missions[0]?.checkpoints ?? []).map((item) => item.note).join('\n');
}

function taskStatus(store: ReturnType<typeof createStore>, taskId: string): string | undefined {
  return store.getState().tasks?.find((item) => item.id === taskId)?.status;
}

afterEach(() => resetBus());

describe('编组战报硬门禁 · completed 收尾接线（task_1798366969699_57）', () => {
  it('① 战报在位 ⇒ completed（门禁零痕迹，不落检查点不落失败）', async () => {
    const h = makeHarness({
      deliverables: DELIVERABLES_TEXT,
      // 占位声明 <id> + 实例化改动路径（按真任务 id 拼战报路径）。
      changes: (taskId) => [IMPLEMENTATION_PATH, `reports/weak-model/${taskId}.md`],
    });
    try {
      const task = assignWorkspaceTask(h.manager);
      await flush();

      expect(taskStatus(h.store, task.id)).toBe('completed');
      expect(h.missionReports[0]?.status).toBe('completed');
      expect(checkpointNotes(h.store)).not.toContain('缺战报');
    } finally {
      h.stop();
    }
  });

  it('② 缺失 ⇒ failed（原因首前缀「缺战报：」）+ 编组 hold 留痕不连坐', async () => {
    const h = makeHarness({
      deliverables: DELIVERABLES_TEXT,
      changes: [IMPLEMENTATION_PATH],
    });
    try {
      const task = assignWorkspaceTask(h.manager);
      await flush();

      expect(taskStatus(h.store, task.id)).toBe('failed');
      const record: SettleRecord | undefined = h.missionReports[0];
      expect(record?.status).toBe('failed');
      // 串首前缀 ⇒ 分类码 mission_report_missing（契约：前缀即判据）。
      expect(record?.output.startsWith('缺战报：')).toBe(true);
      expect(record?.output).toContain('reports/weak-model/task_<id>.md');
      expect(record?.output).toContain(`审计：${AUDIT_PATH}`);
      // 编组 hold 档：检查点留痕（角色任务失败 + 原因串，编组保持 running 可返修重派）；
      //   hold 专档文案（点名码 mission_report_missing + 「不连带中止」）走日志面
      //   （missionHoldNote 一处改三面：任务侧日志 / gateway 回报共用这一份）。
      const notes = checkpointNotes(h.store);
      expect(notes).toContain(task.id);
      expect(notes).toContain('缺战报：');
      expect(notes).toContain('保持 running');
      expect(h.store.getState().missions[0]?.phase).toBe('running');
      expect(h.logLines.join('\n')).toContain('mission_report_missing');
      expect(h.logLines.join('\n')).toContain('不连带中止');
    } finally {
      h.stop();
    }
  });

  it('③ 路径走样 ⇒ 同拦：战报写在 reports/ 根 / 写成别单的 id 都不放行', async () => {
    const h = makeHarness({
      deliverables: DELIVERABLES_TEXT,
      changes: (taskId) => [`reports/${taskId}.md`, 'reports/weak-model/task_别单.md', IMPLEMENTATION_PATH],
    });
    try {
      const task = assignWorkspaceTask(h.manager);
      await flush();

      expect(taskStatus(h.store, task.id)).toBe('failed');
      expect(h.missionReports[0]?.output.startsWith('缺战报：')).toBe(true);
    } finally {
      h.stop();
    }
  });

  it('④ 无声明 ⇒ completed（无 brief / deliverables 无路径形态，零影响）', async () => {
    const withoutBrief = makeHarness({ deliverables: undefined, changes: [IMPLEMENTATION_PATH] });
    try {
      const task = assignWorkspaceTask(withoutBrief.manager);
      await flush();
      expect(taskStatus(withoutBrief.store, task.id)).toBe('completed');
    } finally {
      withoutBrief.stop();
    }

    const withoutPaths = makeHarness({ deliverables: '交付物见口头汇报', changes: [IMPLEMENTATION_PATH] });
    try {
      const task = assignWorkspaceTask(withoutPaths.manager);
      await flush();
      expect(taskStatus(withoutPaths.store, task.id)).toBe('completed');
      expect(checkpointNotes(withoutPaths.store)).not.toContain('缺战报');
    } finally {
      withoutPaths.stop();
    }
  });

  it('⑤ 纯报告单豁免：改动全在 reports/ 下 ⇒ 不拦；豁免误吞战报时按原始清单判', async () => {
    // 纯报告单（有别的报告没战报）⇒ 豁免优先，completed。
    const pureReport = makeHarness({
      deliverables: DELIVERABLES_TEXT,
      changes: ['reports/weak-model/别的单.md'],
    });
    try {
      const task = assignWorkspaceTask(pureReport.manager);
      await flush();
      expect(taskStatus(pureReport.store, task.id)).toBe('completed');
    } finally {
      pureReport.stop();
    }

    // 豁免剔除后清单丢了战报（误登记进 sideEffectExemptPaths 的合同），
    //   判定吃剔除前原始清单（preExemptionChanges）⇒ 战报在位 ⇒ completed。
    const exemptedReport = makeHarness({
      deliverables: DELIVERABLES_TEXT,
      changes: [IMPLEMENTATION_PATH],
      preExemptionChanges: (taskId) => [IMPLEMENTATION_PATH, `reports/weak-model/${taskId}.md`],
    });
    try {
      const task = assignWorkspaceTask(exemptedReport.manager);
      await flush();
      expect(taskStatus(exemptedReport.store, task.id)).toBe('completed');
    } finally {
      exemptedReport.stop();
    }

    // 反向钉：原始清单里也没有 ⇒ 照拦（preExemptionChanges 不是「多救一手」的旁路）。
    const rawAlsoMissing = makeHarness({
      deliverables: DELIVERABLES_TEXT,
      changes: [IMPLEMENTATION_PATH],
      preExemptionChanges: [IMPLEMENTATION_PATH],
    });
    try {
      const task = assignWorkspaceTask(rawAlsoMissing.manager);
      await flush();
      expect(taskStatus(rawAlsoMissing.store, task.id)).toBe('failed');
      expect(rawAlsoMissing.missionReports[0]?.output.startsWith('缺战报：')).toBe(true);
    } finally {
      rawAlsoMissing.stop();
    }
  });
});

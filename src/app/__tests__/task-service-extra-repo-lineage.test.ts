/**
 * 单测：**附加仓交付进入统一交付血统事实**的服务侧接线 + 读面复现
 *   （@since task_1798317732446_1 · mission_1798297965352_38）。
 *
 * 钉的是 mission_38 那条事故链的三个形状（判据单测在 packages/task-engine/tests/extra-repo-lineage.test.ts）：
 *   ① **复现**：主仓纯报告（主仓探针判 off-master ⇒ 既有豁免）+ 附加仓有未并回的新 commit
 *      ⇒ 结算落待复核并留「交付血统检查：」检查点点名附加仓 commit；**读面豁免重评不再自动关单**
 *      （settleExemptDeliveriesOnStatusRead ⇒ closed=false，相位仍 awaiting_review）；显式关单同样被拒。
 *      —— 修前：守门只看主仓快照 ⇒ 豁免重评 23:41:51 把 mission_38 推成 done，world 的 0f9eac3 逃过门禁。
 *   ② **并回后重评 ⇒ done**：附加仓探针翻 ancestor ⇒ 同一条读面路自动关单（不用人工推）。
 *   ③ **真零代码报告单 ⇒ 仍豁免**：审计里没有附加仓交付 ⇒ 结算留「交付血统未判」、读面照常关单（回归钉）。
 *   ④ 附加仓有新 commit 但**已并回** ⇒ 结算零噪声（不落血统检查点）、读面照常关单。
 *   ⑤ 主仓代码交付已并回 + 附加仓未并回 ⇒ 显式关单被拒，错误点名附加仓 commit（代码型路同口径）。
 *
 * 夹具照 task-service-delivery-lineage.test.ts 的 harness：假租约 + 真 task-service 全链路 + 真 mission
 *   manager（不注入守门 ⇒ 走 task-service 登记的那一份）；读面用真 settleExemptDeliveriesOnStatusRead +
 *   最小 McpHost（dispatchCommand 桥到真 manager）。探针全是注入的假件，git 一次都不跑。
 */

import { execFileSync } from 'child_process';
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';

import { resetBus } from '../../core/bus';
import {
  createMissionManager,
  setMissionDeliveryLineageGuard,
  type MissionLineageProbeResult,
} from '../../core/mission';
import { createStore, type CoreStore } from '../../core/store';
import { createTaskManager } from '../../core/task';
import type { CharacterView, DetectedAgent, WorldState } from '../../core/types';
import type { ExtraRepoLineageProbeResult } from '@stratix/task-engine';
import type { TaskDeliveryExtraRwChange } from '../services/task-delivery';
import type { TaskResultEnvelope, TaskResultService } from '../services/task-result';
import {
  createGitExtraRepoDeliveryLineageProbe,
  createTaskService,
  type DeliveryLineageGitResult,
  type TaskPersistRecord,
  type TaskServiceDeps,
  type TaskTransportFactory,
} from '../services/task-service';
import type {
  TaskWorkspaceDeliveryReview,
  TaskWorkspaceLease,
  TaskWorkspaceLifecycle,
  TaskWorkspacePrepareInput,
} from '../services/task-workspace-lifecycle';
import { createCoreMcpHost } from '../../stratix-gateway/mcp/context';
import { settleExemptDeliveriesOnStatusRead } from '../../stratix-gateway/mcp/tools/mission-exempt-settle';
import type { McpHost } from '../../stratix-gateway/mcp/types';

const CHARACTER: CharacterView = {
  id: 'ch-extra-repo',
  name: '照野',
  persona: '先量再画。',
  level: 3,
  experience: 470,
  agentKind: 'claude-code',
  skinId: null,
  externalSessionId: null,
};

const DETECTED: readonly DetectedAgent[] = [
  { kind: 'claude-code', tier: 'T1', installed: true, status: 'installed', version: '1.0.0', path: '/usr/bin/claude' },
];

const MISSION_ID = 'mission_extra_repo_lineage';
const BASE_COMMIT = 'base-commit';
const AUDIT_PATH = '/tmp/fake-artifacts/delivery.json';

/** mission_38 的真机形状：world 附加仓，基点 0a46fe1c → 交付头 0f9eac3（当时不在 world master）。 */
const WORLD_REPO = '/home/hotjp/Work/stratix-world';
const WORLD_BASE = '0a46fe1cd8fd4f4f95c8d44a7c670a2e35103768';
const WORLD_DELIVERED = '0f9eac3bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';

async function flush(): Promise<void> {
  for (let index = 0; index < 24; index += 1) await Promise.resolve();
}

interface HarnessOptions {
  /** 主仓本次交付的 commit（进台账）。 */
  readonly headCommit: string;
  /** 主仓本次交付改动的文件。 */
  readonly changes: readonly string[];
  /** 主仓探针结论。 */
  readonly mainProbe: MissionLineageProbeResult;
  /** 审计里的附加仓差量条目（缺省 = 审计里没有这个键 ⇒ 真零代码 / 合同没声明附加仓）。 */
  readonly extraRwChanges?: readonly TaskDeliveryExtraRwChange[];
  /** 合同验收命令（缺省 'npm test'；mission_38 形态里它 cd 进 world 的 linked worktree）。 */
  readonly verificationCommands?: readonly string[];
  /** 附加仓探针覆盖（缺省 = 可翻面的假探针；真 git 用例传真探针）。 */
  readonly extraProbe?: (repo: string, commit: string) => ExtraRepoLineageProbeResult;
}

/** 可翻面的附加仓假探针：mission_38 的「并回后」= 把结论改成 ancestor。 */
function makeExtraProbe(initial: ExtraRepoLineageProbeResult) {
  const state = { result: initial };
  const calls: { repo: string; commit: string }[] = [];
  const probe = (repo: string, commit: string): ExtraRepoLineageProbeResult => {
    calls.push({ repo, commit });
    return state.result;
  };
  return { probe, calls, state };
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
      title: '附加仓血统收口',
      phase: 'running',
      unitIds: [],
      createdAt: 1,
    }],
  }));
  const manager = createTaskManager({ store, now: () => 1000 });
  // 真 mission manager，**不注入**守门 ⇒ 走 task-service 创建时登记的那一份（与生产组合根同一接线）。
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
      branch: input.workspace.branch ?? 'stratix/extra-repo',
      baseCommit: BASE_COMMIT,
      executionEnvironment: { dataDir: '/tmp/fake-exec/data', logDir: '/tmp/fake-exec/logs' },
      reviewDelivery: async (): Promise<TaskWorkspaceDeliveryReview> => ({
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
          ...(options.extraRwChanges ? { extraRwChanges: options.extraRwChanges } : {}),
          auditPath: AUDIT_PATH,
          startedAt: '2026-12-26T00:00:00.000Z',
          endedAt: '2026-12-26T00:00:00.001Z',
        },
      }),
      settle: async () => ({
        directory: '/tmp/fake-worktree',
        branch: 'stratix/extra-repo',
        headCommit: options.headCommit,
        retained: true,
        artifactDirectory: '/tmp/fake-artifacts',
      }),
    }),
  };
  const extraProbe = makeExtraProbe('off-master');
  const verificationCommands = options.verificationCommands ?? ['npm test'];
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
    deliveryLineageProbe: () => options.mainProbe,
    extraRepoDeliveryLineageProbe: options.extraProbe ?? extraProbe.probe,
  };
  const service = createTaskService(deps);
  const stop = service.start();

  // 读面豁免重评要的最小 McpHost：真 core host（读世界态）+ 命令桥到真 manager + 假信封读口。
  const baseHost = createCoreMcpHost({ store });
  const host: McpHost = {
    ...baseHost,
    dispatchCommand: (command) => {
      if (command.type === 'mission.complete') {
        missionManager.completeMission(command.missionId);
        return;
      }
      if (command.type === 'mission.checkpoint') {
        missionManager.checkpointMission(command.missionId, command.note);
        return;
      }
      throw new Error(`本夹具不支持命令 ${command.type}`);
    },
    taskResults: fakeTaskResults(() => envelopeOf(options)),
    // 豁免重评对纯报告交付不问主仓探针（按「已并回」判）；代码型交付会问 —— 这里如实给主仓探针结论。
    deliveryLineage: () => options.mainProbe === 'ancestor',
  };
  return { store, manager, missionManager, missionReports, stop, host, extraProbe };
}

/** 假 TaskResultService：只实现 get（其余按契约抛错 —— 豁免重评只读 get）。 */
function fakeTaskResults(envelope: () => TaskResultEnvelope | null): TaskResultService {
  return {
    get: async () => envelope(),
    list: async () => {
      throw new Error('本夹具不支持 list');
    },
    wait: async () => {
      throw new Error('本夹具不支持 wait');
    },
  };
}

/** 与 harness 同一份事实的信封（豁免重评读的是信封的 changes.files 与 workspace.headCommit）。 */
function envelopeOf(options: HarnessOptions): TaskResultEnvelope {
  return {
    taskId: 'ignored-by-fixture',
    status: 'completed',
    createdAt: 1_000,
    startedAt: 1_100,
    endedAt: 1_200,
    workspace: {
      path: '/tmp/fake-worktree',
      branch: 'stratix/extra-repo',
      baseCommit: BASE_COMMIT,
      headCommit: options.headCommit,
      wipCommit: null,
    },
    changes: {
      files: options.changes.map((filePath) => ({ path: filePath, added: 1, removed: 0 })),
      untracked: [],
    },
  } as unknown as TaskResultEnvelope;
}

/** 派一条挂编组、带工作区交付合同的任务。 */
function assignWorkspaceTask(
  manager: ReturnType<typeof createTaskManager>,
  verificationCommands: readonly string[] = ['npm test'],
) {
  const task = manager.assignTask({
    characterId: CHARACTER.id,
    prompt: '交付一份报告（附加仓里有代码改动）',
    missionId: MISSION_ID,
    workspace: {
      branch: 'stratix/extra-repo',
      retain: true,
      delivery: {
        allowedPaths: ['reports'],
        forbiddenPaths: [],
        verificationCommands: [...verificationCommands],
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

function phaseOf(store: CoreStore): string | undefined {
  return store.getState().missions[0]?.phase;
}

/** mission_38 的附加仓差量条目（known / attributable 皆真：基线在、现场读得出）。 */
function worldDelivery(): TaskDeliveryExtraRwChange {
  return {
    repo: WORLD_REPO,
    headCommitFrom: WORLD_BASE,
    headCommitTo: WORLD_DELIVERED,
    committedPaths: ['package.json', 'package-lock.json'],
    dirtyPaths: [],
    known: true,
    attributable: true,
  };
}

const REPORT_ONLY = ['reports/weak-model/task_1798298000718_31.md'] as const;

afterEach(() => {
  // 守门登记处是模块级的：用例结束清掉，不漏给别的用例。
  setMissionDeliveryLineageGuard(null);
  resetBus();
});

describe('附加仓交付血统 · 服务侧接线 + 读面复现（mission_38）', () => {
  it('① 复现：主仓纯报告 + 附加仓未并回 ⇒ 结算留血统检查点点名附加仓 commit；读面豁免重评不自动关单；显式关单被拒', async () => {
    const h = makeHarness({
      headCommit: 'report-commit',
      changes: [...REPORT_ONLY],
      mainProbe: 'off-master',
      extraRwChanges: [worldDelivery()],
    });
    try {
      const task = assignWorkspaceTask(h.manager);
      await flush();

      // 结算：任务 completed、编组落待复核；守门在结算那一刻就把附加仓越线点名（不是等关单才发现）。
      expect(h.store.getState().tasks?.find((item) => item.id === task.id)?.status).toBe('completed');
      expect(phaseOf(h.store)).toBe('awaiting_review');
      const settled = checkpointNotes(h.store);
      expect(settled).toContain('交付血统检查：');
      expect(settled).toContain(WORLD_DELIVERED);
      expect(settled).toContain(WORLD_REPO);
      expect(settled).toContain(WORLD_BASE);
      // 这条检查点只渲染越线清单（core 既有口径）：主仓纯报告那一半在 skipped 里，不进这条文案。
      expect(settled).toContain('改动 附加仓 ' + WORLD_REPO);
      // 探针问的是 world 仓（不是主仓）——主仓探针对附加仓提交天然判不出，这正是本单补的那一维。
      expect(h.extraProbe.calls).toEqual([{ repo: WORLD_REPO, commit: WORLD_DELIVERED }]);

      // 读面豁免重评（mission_38 当初就是这条路把编组推成 done 的）：现在关不了。
      const outcomes = await settleExemptDeliveriesOnStatusRead(h.host, h.store.getState().missions, MISSION_ID);
      expect(outcomes).toHaveLength(1);
      expect(outcomes[0].closed).toBe(false);
      expect(outcomes[0].detail).toContain('awaiting_review');
      expect(phaseOf(h.store)).toBe('awaiting_review');
      // core 守门拒绝时落的越线留痕也在：点名附加仓 commit。
      const afterRead = checkpointNotes(h.store);
      expect(afterRead).toContain('交付血统越线，关单被拒');
      expect(afterRead).toContain(WORLD_DELIVERED);

      // 显式关单同样被拒（不因为换了入口就放宽）。
      expect(h.missionManager.completeMission(MISSION_ID)).toBeNull();
      expect(phaseOf(h.store)).toBe('awaiting_review');
      const warnText = h.store
        .getState()
        .notices.filter((notice) => notice.level === 'warn')
        .map((notice) => notice.text)
        .join('\n');
      expect(warnText).toContain(WORLD_DELIVERED);
      expect(warnText).toContain(WORLD_REPO);
    } finally {
      h.stop();
    }
  });

  it('② 附加仓并回后（探针翻 ancestor）⇒ 同一条读面路自动重评关单（不用人工推）', async () => {
    const h = makeHarness({
      headCommit: 'report-commit',
      changes: [...REPORT_ONLY],
      mainProbe: 'off-master',
      extraRwChanges: [worldDelivery()],
    });
    try {
      assignWorkspaceTask(h.manager);
      await flush();
      expect(phaseOf(h.store)).toBe('awaiting_review');
      const blocked = await settleExemptDeliveriesOnStatusRead(h.host, h.store.getState().missions, MISSION_ID);
      expect(blocked[0].closed).toBe(false);

      // 父会话把 world 的交付并回该仓 master（mission_38 里是 029af48）：探针结论翻绿。
      h.extraProbe.state.result = 'ancestor';
      const merged = await settleExemptDeliveriesOnStatusRead(h.host, h.store.getState().missions, MISSION_ID);
      expect(merged).toHaveLength(1);
      expect(merged[0].closed).toBe(true);
      expect(phaseOf(h.store)).toBe('done');
      // 探针每次都重问（「不是祖先」不缓存 ⇒ 并回之后下一次读面就能翻）。
      expect(h.extraProbe.calls.length).toBeGreaterThanOrEqual(2);
    } finally {
      h.stop();
    }
  });

  it('③ 真零代码报告单（审计里没有附加仓交付）⇒ 结算留「未判」、读面照常豁免关单（回归钉）', async () => {
    const h = makeHarness({
      headCommit: 'report-commit',
      changes: [...REPORT_ONLY],
      mainProbe: 'off-master',
    });
    try {
      assignWorkspaceTask(h.manager);
      await flush();
      expect(phaseOf(h.store)).toBe('awaiting_review');
      const notes = checkpointNotes(h.store);
      expect(notes).toContain('交付血统未判：');
      expect(notes).not.toContain('交付血统检查：');
      // 附加仓探针一次都不该被问（没有要判的附加仓交付）。
      expect(h.extraProbe.calls).toEqual([]);

      const outcomes = await settleExemptDeliveriesOnStatusRead(h.host, h.store.getState().missions, MISSION_ID);
      expect(outcomes[0].closed).toBe(true);
      expect(phaseOf(h.store)).toBe('done');
    } finally {
      h.stop();
    }
  });

  it('④ 附加仓有新 commit 但已并回 ⇒ 结算零噪声（不落血统检查点）、读面照常关单', async () => {
    const h = makeHarness({
      headCommit: 'report-commit',
      changes: [...REPORT_ONLY],
      mainProbe: 'off-master',
      extraRwChanges: [worldDelivery()],
    });
    h.extraProbe.state.result = 'ancestor';
    try {
      assignWorkspaceTask(h.manager);
      await flush();
      const notes = checkpointNotes(h.store);
      expect(notes).not.toContain('交付血统检查：');
      expect(notes).not.toContain('交付血统越线');
      expect(phaseOf(h.store)).toBe('awaiting_review');
      const outcomes = await settleExemptDeliveriesOnStatusRead(h.host, h.store.getState().missions, MISSION_ID);
      expect(outcomes[0].closed).toBe(true);
      expect(phaseOf(h.store)).toBe('done');
    } finally {
      h.stop();
    }
  });

  it('⑤ 主仓代码交付已并回 + 附加仓未并回 ⇒ 显式关单被拒（代码型路同一口径）', async () => {
    const h = makeHarness({
      headCommit: 'code-commit',
      changes: ['src/core/foo.ts'],
      mainProbe: 'ancestor',
      extraRwChanges: [worldDelivery()],
    });
    try {
      assignWorkspaceTask(h.manager);
      await flush();
      expect(phaseOf(h.store)).toBe('awaiting_review');
      // 主仓那一半已并回 ⇒ 不点名主仓 commit；附加仓那一半越线 ⇒ 点名附加仓 commit。
      const notes = checkpointNotes(h.store);
      expect(notes).toContain('交付血统检查：');
      expect(notes).toContain(WORLD_DELIVERED);
      expect(notes).not.toContain('code-commit');
      expect(h.missionManager.completeMission(MISSION_ID)).toBeNull();
      expect(phaseOf(h.store)).toBe('awaiting_review');

      h.extraProbe.state.result = 'ancestor';
      expect(h.missionManager.completeMission(MISSION_ID)?.phase).toBe('done');
    } finally {
      h.stop();
    }
  });

  /** 真 git（mission_38 的精确形状专用）：服务侧的 spawnSync 是异步预热的，先让几个宏任务过去。 */
  async function warmUp(): Promise<void> {
    for (let index = 0; index < 4; index += 1) await new Promise((resolve) => setImmediate(resolve));
  }

  function realGit(args: readonly string[], cwd: string): DeliveryLineageGitResult {
    try {
      const stdout = execFileSync('git', [...args], { cwd, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
      return { status: 0, stderr: '', stdout };
    } catch (error) {
      const failure = error as { status?: number; stderr?: string };
      return { status: failure.status ?? null, stderr: failure.stderr ?? '' };
    }
  }

  /**
   * ⑥ **mission_38 的精确形状（真 git）**：worker 在 world 的 linked worktree 里提交，world 主检出 HEAD 不动
   *    ⇒ 附加仓审计失明（extraRwChanges 记成基点 → 基点）。只吃审计的守门在这里会是空的 ——
   *    必须按合同验收命令 cd 进去的那个工作位把交付找出来。结算 → 守门留痕点名 world 提交 → 读面不关单；
   *    父会话并回 world 后读面自动关单（真探针）。
   */
  it('⑥ mission_38 真实形状：world 主检出不动、linked worktree 提交 ⇒ 审计失明但守门仍拦；并回后自动关单（真 git）', async () => {
    const worldDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mission38-world-'));
    let harness: ReturnType<typeof makeHarness> | undefined;
    try {
      await realGit(['init', '-q', '-b', 'master'], worldDir);
      await realGit(['config', 'user.name', 'Stratix'], worldDir);
      await realGit(['config', 'user.email', 'stratix@localhost'], worldDir);
      await fs.writeFile(path.join(worldDir, 'package.json'), '{}\n', 'utf8');
      await realGit(['add', '-A'], worldDir);
      await realGit(['commit', '-q', '-m', 'baseline'], worldDir);
      const baseline = (await realGit(['rev-parse', 'HEAD'], worldDir)).stdout?.trim() ?? '';
      // worker：从基点建分支 + linked worktree，在里面提交（与 0a46fe1c → 0f9eac3 同形）。
      const worktree = path.join(worldDir, 'worktrees', 'r2-types-baseline');
      await realGit(['worktree', 'add', '-q', '-b', 'stratix/r2-types-baseline', worktree], worldDir);
      await realGit(['config', 'user.name', 'Stratix'], worktree);
      await realGit(['config', 'user.email', 'stratix@localhost'], worktree);
      await fs.writeFile(path.join(worktree, 'package-lock.json'), '{"lockfileVersion":3}\n', 'utf8');
      await realGit(['add', '-A'], worktree);
      await realGit(['commit', '-q', '-m', 'chore(world): lock sql.js and ws type declarations'], worktree);
      const delivered = (await realGit(['rev-parse', 'HEAD'], worktree)).stdout?.trim() ?? '';
      expect((await realGit(['rev-parse', 'HEAD'], worldDir)).stdout?.trim()).toBe(baseline); // 主检出没动

      harness = makeHarness({
        headCommit: 'report-commit',
        changes: [...REPORT_ONLY],
        mainProbe: 'off-master',
        // 审计如实复刻真机 delivery.json：基点 → 基点（失明）。
        extraRwChanges: [{
          repo: worldDir,
          headCommitFrom: baseline,
          headCommitTo: baseline,
          committedPaths: [],
          dirtyPaths: [],
          known: true,
          attributable: true,
        }],
        // 合同验收命令 cd 进 worktree（父会话写进合同的工作位）。
        verificationCommands: [`bash -lc "set -o pipefail; cd ${worktree} && npx jest --silent"`],
        extraProbe: createGitExtraRepoDeliveryLineageProbe({ runGit: realGit }),
      });
      await warmUp();
      assignWorkspaceTask(harness.manager, [`bash -lc "set -o pipefail; cd ${worktree} && npx jest --silent"`]);
      await flush();

      // 结算：守门点名 world 的提交（审计那条失明的没点名，点的是按合同工作位发现的那条）。
      expect(phaseOf(harness.store)).toBe('awaiting_review');
      const notes = checkpointNotes(harness.store);
      expect(notes).toContain('交付血统检查：');
      expect(notes).toContain(delivered);
      expect(notes).toContain(`来源：合同验收命令声明的工作位 ${worktree}`);

      // 读面豁免重评：关不了（mission_38 修前在这一步推成 done）。
      const blocked = await settleExemptDeliveriesOnStatusRead(harness.host, harness.store.getState().missions, MISSION_ID);
      expect(blocked[0].closed).toBe(false);
      expect(phaseOf(harness.store)).toBe('awaiting_review');

      // 父会话并回 world（029af48 那一步）⇒ 读面自动关单。
      await realGit(['merge', '-q', '--no-ff', 'stratix/r2-types-baseline', '-m', "Merge branch 'stratix/r2-types-baseline' (mission_38)"], worldDir);
      const merged = await settleExemptDeliveriesOnStatusRead(harness.host, harness.store.getState().missions, MISSION_ID);
      expect(merged[0].closed).toBe(true);
      expect(phaseOf(harness.store)).toBe('done');
    } finally {
      harness?.stop();
      await fs.rm(worldDir, { recursive: true, force: true });
    }
  });
});

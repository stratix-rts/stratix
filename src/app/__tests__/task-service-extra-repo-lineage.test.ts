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
import {
  extraRepoDeliveryOf,
  type ExtraRepoLineageProbeResult,
  type MissionExtraRepoDelivery,
} from '@stratix-rts/task-engine';
import type { TaskDeliveryExtraRwChange } from '../services/task-delivery';
import type { TaskResultEnvelope, TaskResultService } from '../services/task-result';
import {
  assembleExtraRepoDeliveryFacts,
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
  /** 持久恢复端口（@since task_1798324582331_4；缺省不注入 —— 单测缺省不依赖恢复路）。 */
  readonly extraRepoDeliveryFacts?: () => ReadonlyMap<string, readonly MissionExtraRepoDelivery[]> | null;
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
    ...(options.extraRepoDeliveryFacts ? { extraRepoDeliveryFacts: options.extraRepoDeliveryFacts } : {}),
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
      //   关单裁决收敛（@since task_1798364400389_41，R2 task_1798366405069_47 落地；本段断言由 R3
      //   task_1798368295601_60 对齐）：读面先量 core 那道门，有未并回 ⇒ **不提交**注定被拒的 complete，
      //   只落一条去重的「未关单」留痕点名未并回清单（任务 id ↔ commit）。
      const outcomes = await settleExemptDeliveriesOnStatusRead(h.host, h.store.getState().missions, MISSION_ID);
      expect(outcomes).toHaveLength(1);
      expect(outcomes[0].closed).toBe(false);
      expect(outcomes[0].detail).toContain('awaiting_review');
      expect(phaseOf(h.store)).toBe('awaiting_review');
      // 读面留痕 = 去重的「纯报告豁免交付并回重评未关单」检查点：点名未并回的附加仓 commit 与仓路径。
      const afterRead = checkpointNotes(h.store);
      expect(afterRead).toContain('纯报告豁免交付并回重评未关单');
      expect(afterRead).toContain(WORLD_DELIVERED);
      expect(afterRead).toContain(WORLD_REPO);
      // 读面不再向 core 提交注定被拒的关单尝试 ⇒ 「关单被拒」这条痕此刻还没落（它改由显式关单被拒时写）。
      expect(afterRead).not.toContain('交付血统越线，关单被拒');

      // 显式关单同样被拒（不因为换了入口就放宽）—— core 拒判路径留的越线痕在这里落：点名附加仓 commit。
      expect(h.missionManager.completeMission(MISSION_ID)).toBeNull();
      expect(phaseOf(h.store)).toBe('awaiting_review');
      const afterRejectedClose = checkpointNotes(h.store);
      expect(afterRejectedClose).toContain('交付血统越线，关单被拒');
      expect(afterRejectedClose).toContain(WORLD_DELIVERED);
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

// 重启恢复夹具同时供注入端口与真实 registry 读口两组用例使用。
/** 注入恢复端口的第二实例（重启模拟）：不注入 ⇒ 缺省读口会去读真盘，单测绝不走那条。 */
function makeRestoredHarness(options: {
  readonly facts?: ReadonlyMap<string, readonly MissionExtraRepoDelivery[]>;
  /** 信封的改动面（缺省 = mission_38 的纯报告交付 ⇒ 读面豁免重评会试图自动关单）。 */
  readonly changes?: readonly string[];
  readonly additionalTaskIds?: readonly string[];
  readonly omitDefaultTask?: boolean;
  readonly onRecoveredFacts?: (
    facts: ReadonlyMap<string, readonly MissionExtraRepoDelivery[]> | null,
  ) => void;
}) {
  resetBus();
  const store = createStore();
  store.setState((state) => ({
    ...state,
    characters: [CHARACTER],
    detectedAgents: [...DETECTED],
    missions: [{
      id: MISSION_ID,
      title: '附加仓血统收口',
      phase: 'awaiting_review',
      unitIds: [],
      checkpoints: [{
        at: 2,
        note: `交付血统检查：改动 附加仓 ${WORLD_REPO}（基点 ${WORLD_BASE} → ${WORLD_DELIVERED}）`,
      }],
      createdAt: 1,
    }],
    tasks: options.omitDefaultTask ? [] : [{
      id: 'task-restored-1',
      characterId: CHARACTER.id,
      prompt: '交付一份报告（附加仓里有代码改动）',
      status: 'completed',
      createdAt: 900,
      startedAt: 910,
      endedAt: 920,
      output: '执行完毕',
      missionId: MISSION_ID,
      workspace: {
        branch: 'stratix/extra-repo',
        retain: true,
        delivery: {
          allowedPaths: ['reports'],
          forbiddenPaths: [],
          verificationCommands: ['npm test'],
        },
      },
    }],
  }));
  for (const id of options.additionalTaskIds ?? []) {
    store.setState((state) => ({
      ...state,
      tasks: [...(state.tasks ?? []), {
        id,
        characterId: CHARACTER.id,
        prompt: '阻止目标集合提前完成的附加名册任务',
        status: 'completed',
        createdAt: 900,
        startedAt: 910,
        endedAt: 920,
        output: '执行完毕',
        missionId: MISSION_ID,
      }],
    }));
  }
  const manager = createTaskManager({ store, now: () => 2000 });
  const missionManager = createMissionManager({ store });
  const extraProbe = makeExtraProbe('off-master');
  const deps: TaskServiceDeps = {
    getState: (): WorldState => store.getState(),
    createTransport: () => {
      throw new Error('重启后的实例不派新任务');
    },
    taskManager: manager,
    persistTask: () => undefined,
    cwdProvider: () => '/tmp/project-root',
    deliveryLineageProbe: () => 'off-master',
    extraRepoDeliveryLineageProbe: extraProbe.probe,
    ...(options.facts ? { extraRepoDeliveryFacts: () => options.facts ?? null } : {}),
    ...(options.onRecoveredFacts ? { onExtraRepoDeliveryFactsRecovered: options.onRecoveredFacts } : {}),
  };
  const service = createTaskService(deps);
  const stop = service.start();
  const host: McpHost = {
    ...createCoreMcpHost({ store }),
    dispatchCommand: (command) => {
      if (command.type === 'mission.complete') {
        missionManager.completeMission(command.missionId);
        return;
      }
      if (command.type === 'mission.checkpoint') {
        // 豁免重评关单前先落证据留痕（与主夹具同一条桥）—— 抛了会被读面的 catch 吞掉。
        missionManager.checkpointMission(command.missionId, command.note);
        return;
      }
      throw new Error(`本夹具不支持命令 ${command.type}`);
    },
    // 信封读面：改动面缺省 = mission_38 的纯报告交付 ⇒ 豁免重评会按「已并回」判并试图关单
    //   （关单那一步被恢复的守门拒住 —— 正是要钉的形状）。
    taskResults: fakeTaskResults(() => envelopeOf({
      headCommit: 'report-commit',
      changes: options.changes ?? [...REPORT_ONLY],
      mainProbe: 'off-master',
    })),
    deliveryLineage: () => false,
  };
  return { store, missionManager, extraProbe, stop, host };
}

describe('附加仓交付血统 · 重启后持久恢复（registry 的 deliveryAudit.extraRwChanges）', () => {
  it('① 重启模拟：新实例从恢复端口拿到差量 ⇒ 显式关单被拒 + 读面豁免重评不自动关单', async () => {
    const facts = new Map([[MISSION_ID, [extraRepoDeliveryOf('task-restored-1', worldDelivery())]]]);
    const h = makeRestoredHarness({ facts });
    try {
      // 显式关单：恢复的差量照内存台账同一条判据重评 ⇒ 越线名单点 world 的交付头。
      expect(h.missionManager.completeMission(MISSION_ID)).toBeNull();
      expect(phaseOf(h.store)).toBe('awaiting_review');
      const warnText = h.store
        .getState()
        .notices.filter((notice) => notice.level === 'warn')
        .map((notice) => notice.text)
        .join('\n');
      expect(warnText).toContain(WORLD_DELIVERED);
      expect(warnText).toContain(WORLD_REPO);
      // 探针问的是 world 仓（恢复条目 → 同一条 evaluator 路）。
      expect(h.extraProbe.calls).toEqual([{ repo: WORLD_REPO, commit: WORLD_DELIVERED }]);

      // 读面豁免重评（修前重启后这条路会把编组推成 done）：现在关不了。
      const outcomes = await settleExemptDeliveriesOnStatusRead(h.host, h.store.getState().missions, MISSION_ID);
      expect(outcomes).toHaveLength(1);
      expect(outcomes[0].closed).toBe(false);
      expect(outcomes[0].detail).toContain('awaiting_review');
      expect(phaseOf(h.store)).toBe('awaiting_review');
      // 越线留痕落检查点，点名 world 的交付头。
      const notes = checkpointNotes(h.store);
      expect(notes).toContain('交付血统越线，关单被拒');
      expect(notes).toContain(WORLD_DELIVERED);
    } finally {
      h.stop();
    }
  });

  it('② 台账优先，不倒挂：先走内存台账结一次，再「重启」并注入同一份持久事实 ⇒ 行为逐字不变', async () => {
    const facts = new Map([[MISSION_ID, [extraRepoDeliveryOf('task-restored-1', worldDelivery())]]]);
    // 第一段：内存台账路（原夹具，不注入端口）——结算留检查点、关单被拒（既有基线形状）。
    let extraCalls = 0;
    {
      const h = makeHarness({
        headCommit: 'report-commit',
        changes: [REPORT_ONLY[0]!],
        mainProbe: 'off-master',
        extraRwChanges: [worldDelivery()],
        extraProbe: () => {
          extraCalls += 1;
          return 'off-master';
        },
      });
      try {
        assignWorkspaceTask(h.manager);
        await flush();
        expect(phaseOf(h.store)).toBe('awaiting_review');
        expect(checkpointNotes(h.store)).toContain('交付血统检查：');
        expect(h.missionManager.completeMission(MISSION_ID)).toBeNull();
        expect(extraCalls).toBeGreaterThanOrEqual(1);
      } finally {
        h.stop();
      }
    }
    // 第二段：重启模拟 —— 注入同一份持久事实（ledger 已清零），守门恢复附加仓维度的裁决。
    {
      const h = makeRestoredHarness({ facts });
      try {
        expect(h.missionManager.completeMission(MISSION_ID)).toBeNull();
        expect(phaseOf(h.store)).toBe('awaiting_review');
        expect(h.extraProbe.calls).toEqual([{ repo: WORLD_REPO, commit: WORLD_DELIVERED }]);
      } finally {
        h.stop();
      }
    }
  });

  it('③ 零噪声：恢复条目判得出（headTo===headFrom / known=false）或端口给空 ⇒ 现状逐字不变', async () => {
    // a) 端口给空表：不恢复，关单照常通过（现状：守门只看主仓 ⇒ 纯报告豁免放行）。
    {
      const h = makeRestoredHarness({ facts: new Map() });
      try {
        expect(h.missionManager.completeMission(MISSION_ID)).not.toBeNull();
        expect(phaseOf(h.store)).toBe('done');
        expect(h.extraProbe.calls).toEqual([]);
      } finally {
        h.stop();
      }
    }
    // b) 端口给「判不出」的条目：headTo===headFrom / known=false 都进不了 evaluator 的越线清单，
    //    也不得给 skipped 添噪声 —— 关单照常通过。
    {
      const h = makeRestoredHarness({
        facts: new Map([
          [MISSION_ID, [
            extraRepoDeliveryOf('task-restored-1', {
              ...worldDelivery(),
              headCommitFrom: WORLD_DELIVERED,
              headCommitTo: WORLD_DELIVERED,
            }),
            extraRepoDeliveryOf('task-restored-1', { ...worldDelivery(), known: false }),
          ]],
        ]),
      });
      try {
        expect(h.missionManager.completeMission(MISSION_ID)).not.toBeNull();
        expect(phaseOf(h.store)).toBe('done');
        expect(h.extraProbe.calls).toEqual([]);
      } finally {
        h.stop();
      }
    }
  });

  it('④ 纯组装 helper：预筛 + 分桶 + 名册映射（恢复口径单测，不借真盘）', () => {
    const entries = [
      {
        taskId: 'task-a',
        deliveryAudit: { extraRwChanges: [worldDelivery()] },
      },
      {
        taskId: 'task-b',
        deliveryAudit: { extraRwChanges: [{ ...worldDelivery(), known: false }] },
      },
      {
        taskId: 'task-c',
        deliveryAudit: { extraRwChanges: [] },
      },
      {
        taskId: 'task-d',
      },
    ];
    const roster = new Map([
      ['task-a', MISSION_ID],
      ['task-b', MISSION_ID],
    ]);
    const facts = assembleExtraRepoDeliveryFacts(entries, roster);
    expect(facts.size).toBe(1);
    const bucket = facts.get(MISSION_ID);
    expect(bucket).toHaveLength(1);
    expect(bucket?.[0]).toMatchObject({
      taskId: 'task-a',
      repo: WORLD_REPO,
      headCommitTo: WORLD_DELIVERED,
      headCommitFrom: WORLD_BASE,
    });
    // 已在越线名单里的任务不重复（台账覆盖回写走 overwriteHeadCommit ⇒ 恢复侧幂等）。
    const again = assembleExtraRepoDeliveryFacts([...entries, ...entries], roster);
    expect(again.get(MISSION_ID)).toHaveLength(1);
    // 名册里没有的任务（task-a 不给映射）⇒ 整桶缺席，不进恢复集。
    const orphan = assembleExtraRepoDeliveryFacts([entries[0]!], new Map());
    expect(orphan.size).toBe(0);
  });
});


describe('附加仓交付血统 · registry 有界扫描与完整校验', () => {
  interface RegistryReadMetrics {
    readonly bytesRead: () => number;
    readonly openCount: () => number;
    readonly jsonParseSizes: readonly number[];
    readonly recoveredFacts: () => ReadonlyMap<string, readonly MissionExtraRepoDelivery[]> | null | undefined;
    readonly nonRosterEntryPushes: () => number;
  }

  async function withRegistry(
    raw: string | null,
    additionalTaskIds: readonly string[],
    run: (harness: ReturnType<typeof makeRestoredHarness>, metrics: RegistryReadMetrics) => Promise<void>,
    options: { readonly emptyRoster?: boolean; readonly trackNonRosterEntries?: boolean } = {},
  ): Promise<void> {
    const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'registry-scan-'));
    const previousDataDir = process.env.STRATIX_DATA_DIR;
    process.env.STRATIX_DATA_DIR = dataDir;
    let bytesRead = 0;
    let openCount = 0;
    let recoveredFacts: ReadonlyMap<string, readonly MissionExtraRepoDelivery[]> | null | undefined;
    let nonRosterEntryPushes = 0;
    const originalArrayPush = Array.prototype.push;
    const arrayPushSpy = options.trackNonRosterEntries
      ? jest.spyOn(Array.prototype, 'push').mockImplementation(function (this: unknown[], ...values: unknown[]): number {
        for (const value of values) {
          if (!value || typeof value !== 'object') continue;
          const entry = value as { readonly taskId?: unknown; readonly deliveryAudit?: unknown };
          if (
            typeof entry.taskId === 'string' &&
            entry.taskId.startsWith('outside-') &&
            entry.deliveryAudit !== undefined
          ) {
            nonRosterEntryPushes += 1;
          }
        }
        return originalArrayPush.apply(this, values);
      })
      : undefined;
    let notifyReadDone: () => void = () => undefined;
    const readDone = new Promise<void>((resolve) => { notifyReadDone = resolve; });
    // 零 IO 早退路径不碰 open ⇒ readDone 永不触发；观测口回调必达 ⇒ 用 race 兜住两种形态。
    let notifyRecovered: () => void = () => undefined;
    const recoveredDone = new Promise<void>((resolve) => { notifyRecovered = resolve; });
    const jsonParseSizes: number[] = [];
    const originalParse = JSON.parse;
    const parseSpy = jest.spyOn(JSON, 'parse').mockImplementation((text: string) => {
      jsonParseSizes.push(text.length);
      return originalParse(text);
    });
    const originalReadFile = fs.readFile;
    const readFileSpy = jest.spyOn(fs, 'readFile').mockImplementation(async (filePath, options) => {
      try {
        const result = await originalReadFile(filePath, options);
        bytesRead += typeof result === 'string' ? Buffer.byteLength(result) : result.byteLength;
        return result;
      } finally {
        notifyReadDone();
      }
    });
    const originalOpen = fs.open;
    const openSpy = jest.spyOn(fs, 'open').mockImplementation(async (filePath, flags) => {
      openCount += 1;
      try {
        const handle = await originalOpen(filePath, flags);
        const read = handle.read.bind(handle);
        handle.read = (async (buffer: Buffer, offset: number, length: number, position: number | null) => {
          const result = await read(buffer, offset, length, position);
          bytesRead += result.bytesRead;
          return result;
        }) as typeof handle.read;
        const close = handle.close.bind(handle);
        handle.close = async () => {
          try {
            return await close();
          } finally {
            notifyReadDone();
          }
        };
        return handle;
      } catch (error) {
        notifyReadDone();
        throw error;
      }
    });
    if (raw !== null) {
      await fs.mkdir(path.join(dataDir, 'task-workspaces'), { recursive: true });
      await fs.writeFile(path.join(dataDir, 'task-workspaces', 'registry.json'), raw, 'utf8');
    }
    // 夹具写盘完成后清零计数 ⇒ 只统计恢复读口自己的 open/read。
    bytesRead = 0;
    openCount = 0;
    const h = makeRestoredHarness({
      additionalTaskIds,
      omitDefaultTask: options.emptyRoster,
      onRecoveredFacts: (facts) => { recoveredFacts = facts; notifyRecovered(); },
    });
    try {
      await Promise.race([readDone, recoveredDone]);
      await flush();
      await run(h, {
        bytesRead: () => bytesRead,
        openCount: () => openCount,
        jsonParseSizes,
        recoveredFacts: () => recoveredFacts,
        nonRosterEntryPushes: () => nonRosterEntryPushes,
      });
    } finally {
      h.stop();
      arrayPushSpy?.mockRestore();
      parseSpy.mockRestore();
      readFileSpy.mockRestore();
      openSpy.mockRestore();
      if (previousDataDir === undefined) delete process.env.STRATIX_DATA_DIR;
      else process.env.STRATIX_DATA_DIR = previousDataDir;
      await fs.rm(dataDir, { recursive: true, force: true });
    }
  }

  it('大 registry 不整档 JSON.parse；跨块 extraRwChanges 与转义内容仍完整恢复', async () => {
    const target = JSON.stringify({
      taskId: 'task-restored-1',
      deliveryAudit: {
        extraRwChanges: [{
          ...worldDelivery(),
          committedPaths: ['src/雪".ts', 'src/line\nbreak.ts'],
          ignored: '引号 "、反斜杠 \\ 与 Unicode \u96ea',
        }],
      },
    }, null, 2);
    const head = '{"tasks":[{"taskId":"outside","payload":"';
    const tail = '"},\n' + target + '\n]}';
    const padding = 256 * 1024 - head.length - tail.indexOf('"extraRwChanges"') - 7;
    const raw = head + 'x'.repeat(padding) + tail;
    expect(raw.indexOf('"extraRwChanges"')).toBeLessThan(256 * 1024);
    expect(raw.indexOf('"extraRwChanges"')).toBeGreaterThan(256 * 1024 - 32);

    await withRegistry(raw, [], async (h, metrics) => {
      expect(h.missionManager.completeMission(MISSION_ID)).toBeNull();
      expect(h.extraProbe.calls).toEqual([{ repo: WORLD_REPO, commit: WORLD_DELIVERED }]);
      expect(metrics.bytesRead()).toBe(Buffer.byteLength(raw));
      expect(Math.max(...metrics.jsonParseSizes)).toBeLessThan(raw.length);
    });
  });

  it('目标读完后仍校验到文件尾，保留分块读取但不提前返回', async () => {
    const target = JSON.stringify({ taskId: 'task-restored-1', deliveryAudit: { extraRwChanges: [worldDelivery()] } });
    const raw = `{"tasks":[${target},{"taskId":"outside","payload":"${'x'.repeat(700_000)}"}]}`;
    await withRegistry(raw, [], async (h, metrics) => {
      expect(h.missionManager.completeMission(MISSION_ID)).toBeNull();
      expect(metrics.bytesRead()).toBe(Buffer.byteLength(raw));
      expect(h.extraProbe.calls).toEqual([{ repo: WORLD_REPO, commit: WORLD_DELIVERED }]);
    });
  });

  it('大量名册外有效交付只做瞬时校验，不进入扫描器保留集', async () => {
    const nonRosterCount = 2_000;
    const target = JSON.stringify({
      taskId: 'task-restored-1',
      deliveryAudit: { extraRwChanges: [worldDelivery()] },
    });
    const outside = Array.from({ length: nonRosterCount }, (_, index) => JSON.stringify({
      taskId: `outside-${index}`,
      deliveryAudit: {
        extraRwChanges: [{
          ...worldDelivery(),
          headCommitTo: (index + 1).toString(16).padStart(40, '0'),
          committedPaths: Array.from({ length: 16 }, (__, pathIndex) => `src/${index}/${pathIndex}/${'x'.repeat(64)}.ts`),
        }],
      },
    }));
    const raw = `{"tasks":[${target},${outside.join(',')}]}`;

    await withRegistry(raw, [], async (h, metrics) => {
      expect(metrics.nonRosterEntryPushes()).toBe(0);
      expect(metrics.bytesRead()).toBe(Buffer.byteLength(raw));
      expect(metrics.recoveredFacts()?.get(MISSION_ID)).toHaveLength(1);
      expect(h.missionManager.completeMission(MISSION_ID)).toBeNull();
      expect(h.extraProbe.calls).toEqual([{ repo: WORLD_REPO, commit: WORLD_DELIVERED }]);
    }, { trackNonRosterEntries: true });
  });

  it('损坏 JSON 返回 null，不把先扫到的半截事实交给守门', async () => {
    const target = JSON.stringify({ taskId: 'task-restored-1', deliveryAudit: { extraRwChanges: [worldDelivery()] } });
    const raw = `{"tasks":[${target},{"taskId":`;
    await withRegistry(raw, ['task-not-in-registry'], async (h) => {
      expect(h.missionManager.completeMission(MISSION_ID)).not.toBeNull();
      expect(phaseOf(h.store)).toBe('done');
      expect(h.extraProbe.calls).toEqual([]);
    });
  });

  it('读取失败同样 no-throw 降级，不恢复事实', async () => {
    const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'registry-read-failure-'));
    const previousDataDir = process.env.STRATIX_DATA_DIR;
    process.env.STRATIX_DATA_DIR = dataDir;
    let notifyAttempted: () => void = () => undefined;
    const attempted = new Promise<void>((resolve) => { notifyAttempted = resolve; });
    const openSpy = jest.spyOn(fs, 'open').mockImplementation(async () => {
      notifyAttempted();
      throw new Error('模拟 EIO');
    });
    const h = makeRestoredHarness({});
    try {
      await attempted;
      await flush();
      expect(h.missionManager.completeMission(MISSION_ID)).not.toBeNull();
      expect(phaseOf(h.store)).toBe('done');
      expect(h.extraProbe.calls).toEqual([]);
    } finally {
      h.stop();
      openSpy.mockRestore();
      if (previousDataDir === undefined) delete process.env.STRATIX_DATA_DIR;
      else process.env.STRATIX_DATA_DIR = previousDataDir;
      await fs.rm(dataDir, { recursive: true, force: true });
    }
  });

  it('缺失文件与名册外任务都保持无恢复事实的旧行为', async () => {
    await withRegistry(null, [], async (h) => {
      expect(h.missionManager.completeMission(MISSION_ID)).not.toBeNull();
      expect(phaseOf(h.store)).toBe('done');
      expect(h.extraProbe.calls).toEqual([]);
    });
    const unrelated = JSON.stringify({
      tasks: [{ taskId: 'outside', deliveryAudit: { extraRwChanges: [worldDelivery()] } }],
    });
    await withRegistry(unrelated, [], async (h) => {
      expect(h.missionManager.completeMission(MISSION_ID)).not.toBeNull();
      expect(phaseOf(h.store)).toBe('done');
      expect(h.extraProbe.calls).toEqual([]);
    });
  });


describe('附加仓交付血统 · registry 确定性差分（真实恢复读口）', () => {
  interface RegistryReferenceEntry {
    readonly taskId: string;
    readonly deliveryAudit?: { readonly extraRwChanges?: readonly TaskDeliveryExtraRwChange[] };
  }

  function referenceFacts(
    raw: string,
    additionalTaskIds: readonly string[] = [],
    emptyRoster = false,
  ): ReadonlyMap<string, readonly MissionExtraRepoDelivery[]> | null {
    try {
      const registry = JSON.parse(raw) as { readonly tasks?: unknown };
      const tasks = Array.isArray(registry.tasks) ? registry.tasks : [];
      const entries = tasks.flatMap((item): RegistryReferenceEntry[] => {
        if (!item || typeof item !== 'object') return [];
        const entry = item as {
          readonly taskId?: unknown;
          readonly deliveryAudit?: { readonly extraRwChanges?: readonly TaskDeliveryExtraRwChange[] };
        };
        return typeof entry.taskId === 'string'
          ? [{ taskId: entry.taskId, deliveryAudit: entry.deliveryAudit }]
          : [];
      });
      const roster = new Map<string, string>();
      if (!emptyRoster) roster.set('task-restored-1', MISSION_ID);
      for (const taskId of additionalTaskIds) roster.set(taskId, MISSION_ID);
      return assembleExtraRepoDeliveryFacts(entries, roster);
    } catch {
      return null;
    }
  }

  function serializeFacts(
    facts: ReadonlyMap<string, readonly MissionExtraRepoDelivery[]> | null | undefined,
  ): string {
    return JSON.stringify(facts === undefined ? '<恢复读口未回报>' : facts === null ? null : [...facts]);
  }

  async function expectReferenceMatch(raw: string, additionalTaskIds: readonly string[] = []): Promise<void> {
    const expected = referenceFacts(raw, additionalTaskIds);
    await withRegistry(raw, additionalTaskIds, async (_h, metrics) => {
      expect(serializeFacts(metrics.recoveredFacts())).toBe(serializeFacts(expected));
    });
  }

  const deliveredAgain = {
    ...worldDelivery(),
    headCommitTo: '1f9eac3bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
    committedPaths: ['src/second.ts'],
  };
  const invalid = { ...worldDelivery(), known: false };
  const target = (change: TaskDeliveryExtraRwChange = worldDelivery()): string => JSON.stringify({
    taskId: 'task-restored-1',
    deliveryAudit: { extraRwChanges: [change] },
  });
  const validRaw = `{"tasks":[${target()}]}`;

  it.each([
    {
      name: '重复 taskId：有效 → 有效，后一个有效 deliveries 覆盖',
      raw: `{"tasks":[${target()},${target(deliveredAgain)}]}`,
    },
    {
      name: '重复 taskId：无效 → 有效，不得被首个条目触发早停',
      raw: `{"tasks":[${target(invalid)},${target(deliveredAgain)}]}`,
    },
    {
      name: '重复 taskId：有效 → 无效，保留前一个有效 deliveries',
      raw: `{"tasks":[${target()},${target(invalid)}]}`,
    },
    {
      name: 'registry taskId 首尾空白先 trim 再查名册',
      raw: `{"tasks":[${JSON.stringify({ taskId: ' \ttask-restored-1\n ', deliveryAudit: { extraRwChanges: [worldDelivery()] } })}]}`,
    },
    {
      name: '重复 deliveryAudit：后一个空对象覆盖前一个 extraRwChanges',
      raw: `{"tasks":[{"taskId":"task-restored-1","deliveryAudit":${JSON.stringify({ extraRwChanges: [worldDelivery()] })},"deliveryAudit":{}}]}`,
    },
    {
      name: '重复根 tasks：后一个键决定最终任务数组',
      raw: `{"tasks":[${target()}],"tasks":[]}`,
    },
    {
      name: '重复根 tasks 覆盖前的名册外 null 差量不影响后键',
      raw: '{"tasks":[{"taskId":"outside","deliveryAudit":{"extraRwChanges":[null]}}],"tasks":[]}',
    },
    {
      name: 'extraRwChanges 在 taskId 前：与旧 JSON.parse 顺序无关语义一致',
      raw: `{"tasks":[{"deliveryAudit":${JSON.stringify({ extraRwChanges: [worldDelivery()] })},"taskId":"task-restored-1"}]}`,
    },
    {
      name: '重复 taskId 后置为目标：前置 extraRwChanges 仍需保留',
      raw: `{"tasks":[{"taskId":"outside","deliveryAudit":${JSON.stringify({ extraRwChanges: [worldDelivery()] })},"taskId":"task-restored-1"}]}`,
    },
    {
      name: '目标之后 JSON 损坏：不得返回已扫描的半截事实',
      raw: `{"tasks":[${target()}],"broken":`,
    },
    {
      name: '缺失 tasks：空恢复表',
      raw: '{"other":[]}',
    },
    {
      name: '非数组 tasks：空恢复表',
      raw: '{"tasks":{}}',
    },
    {
      name: '缺失目标任务：空恢复表',
      raw: '{"tasks":[{"taskId":"outside"}]}',
    },
    {
      name: '合法目标：参考与新读口相同的控制案例',
      raw: validRaw,
    },
    {
      name: '名册外任务的 null 差量也保持旧 no-throw 降级',
      raw: '{"tasks":[{"taskId":"outside","deliveryAudit":{"extraRwChanges":[null]}}]}',
    },
  ])('$name', async ({ raw }) => {
    await expectReferenceMatch(raw);
  });

  it('空名册目标直接返回空恢复表：巨大 / 损坏 / 缺失 registry 一律零 open/read', async () => {
    // 空名册 ⇒ 没有任何任务能命中登记处 ⇒ 恢复结果必为空 Map，且在碰盘前就返回
    //   （缺失、损坏或巨大 registry 都应零 open/read —— task_1798819805166_1）。
    const expected = referenceFacts(validRaw, [], true);
    const hugeRaw = `{"tasks":[${target()},{"taskId":"outside","payload":"${'x'.repeat(700_000)}"}]}`;
    const corruptedRaw = `{"tasks":[${target()},{"taskId":`;
    const cases: readonly { readonly name: string; readonly raw: string | null }[] = [
      { name: '巨大 registry', raw: hugeRaw },
      { name: '损坏 registry', raw: corruptedRaw },
      { name: '缺失 registry', raw: null },
    ];
    for (const testCase of cases) {
      await withRegistry(testCase.raw, [], async (h, metrics) => {
        expect(metrics.openCount()).toBe(0);
        expect(metrics.bytesRead()).toBe(0);
        expect(serializeFacts(metrics.recoveredFacts())).toBe(serializeFacts(expected));
        expect(metrics.recoveredFacts()).toEqual(new Map());
        // 空恢复表对守门与旧「读不到」同义：关单照过、探针零询问。
        expect(h.missionManager.completeMission(MISSION_ID)).not.toBeNull();
        expect(phaseOf(h.store)).toBe('done');
        expect(h.extraProbe.calls).toEqual([]);
      }, { emptyRoster: true });
    }
  });

  const DIFFERENTIAL_SEED = 0x51a7e123;
  const DIFFERENTIAL_CASE_COUNT = 480;

  interface DifferentialCase {
    readonly raw: string;
    readonly additionalTaskIds: readonly string[];
    readonly emptyRoster: boolean;
  }

  function randomSource(seed: number): () => number {
    let state = seed >>> 0;
    return () => {
      state = (state + 0x6d2b79f5) >>> 0;
      let value = state;
      value = Math.imul(value ^ (value >>> 15), value | 1);
      value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
      return ((value ^ (value >>> 14)) >>> 0) / 0x1_0000_0000;
    };
  }

  function escapedKey(key: string, random: () => number): string {
    if (random() < 0.55) return JSON.stringify(key);
    const index = Math.floor(random() * key.length);
    const escape = `\\u${key.charCodeAt(index).toString(16).padStart(4, '0')}`;
    return `"${key.slice(0, index)}${escape}${key.slice(index + 1)}"`;
  }

  function fillerRaw(random: () => number): string {
    const values = [
      JSON.stringify({
        text: '雪 😀 引号 " 反斜杠 \\ 换行\n',
        nested: [true, null, -12.5e3, { tasks: 'nested-not-root', deliveryAudit: [] }],
      }),
      JSON.stringify(['跨层', { extraRwChanges: 'nested-not-task' }, 0.125, false]),
      JSON.stringify(null),
      JSON.stringify(-0.000125e10),
    ];
    return values[Math.floor(random() * values.length)]!;
  }

  function changeRaw(caseIndex: number, entryIndex: number, random: () => number): string {
    if (random() < 0.04) return 'null';
    const headCommitTo = (caseIndex * 16 + entryIndex + 1).toString(16).padStart(40, '0');
    const change: Record<string, unknown> = {
      ...worldDelivery(),
      repo: random() < 0.25 ? '/tmp/雪😀/"\\repo' : WORLD_REPO,
      headCommitTo,
      committedPaths: random() < 0.3 ? ['src/雪😀".ts', 'src/line\nbreak.ts'] : [`src/${caseIndex}-${entryIndex}.ts`],
      filler: '可忽略字段',
    };
    const invalidKind = Math.floor(random() * 8);
    if (invalidKind === 0) change.known = false;
    else if (invalidKind === 1) change.attributable = false;
    else if (invalidKind === 2) change.headCommitFrom = headCommitTo;
    else if (invalidKind === 3) change.headCommitTo = 'not-a-commit';
    else if (invalidKind === 4) delete change.headCommitFrom;
    return JSON.stringify(change);
  }

  function extraChangesRaw(caseIndex: number, random: () => number): string {
    const nonArray = random();
    if (nonArray < 0.05) return 'null';
    if (nonArray < 0.09) return '{}';
    if (nonArray < 0.12) return '"not-an-array"';
    const count = Math.floor(random() * 4);
    return `[${Array.from({ length: count }, (_, index) => changeRaw(caseIndex, index, random)).join(',')}]`;
  }

  function auditRaw(caseIndex: number, random: () => number): string {
    if (random() < 0.08) return random() < 0.5 ? 'null' : '[]';
    const properties = [`${escapedKey('extraRwChanges', random)}:${extraChangesRaw(caseIndex, random)}`];
    if (random() < 0.16) properties.push(`${escapedKey('extraRwChanges', random)}:${extraChangesRaw(caseIndex, random)}`);
    if (random() < 0.45) properties.push(`"filler":${fillerRaw(random)}`);
    return `{${properties.join(',')}}`;
  }

  function taskRaw(caseIndex: number, random: () => number): string {
    if (random() < 0.06) return random() < 0.5 ? 'null' : '[]';
    const taskIds: unknown[] = [
      'task-restored-1',
      'task-not-in-registry',
      ' \ttask-restored-1\n ',
      'outside',
      '',
      null,
      42,
    ];
    const finalTaskId = taskIds[Math.floor(random() * taskIds.length)];
    const idProperty = `${escapedKey('taskId', random)}:${JSON.stringify(finalTaskId)}`;
    const auditProperty = `${escapedKey('deliveryAudit', random)}:${auditRaw(caseIndex, random)}`;
    const properties = random() < 0.5 ? [idProperty, auditProperty] : [auditProperty, idProperty];
    if (random() < 0.28) properties.unshift(`${escapedKey('taskId', random)}:${JSON.stringify(random() < 0.5 ? 'outside' : ' task-not-in-registry ')}`);
    if (random() < 0.25) properties.push(`${escapedKey('deliveryAudit', random)}:${random() < 0.45 ? '{}' : auditRaw(caseIndex, random)}`);
    if (random() < 0.55) properties.push(`"filler":${fillerRaw(random)}`);
    return `{${properties.join(',')}}`;
  }

  function alignMarkerAtChunk(raw: string, marker: string, offset: number): string {
    const markerIndex = raw.indexOf(marker);
    expect(markerIndex).toBeGreaterThanOrEqual(0);
    const markerBytes = Buffer.byteLength(raw.slice(0, markerIndex));
    const overhead = Buffer.byteLength('{"pad":"') + Buffer.byteLength('",');
    const padding = 256 * 1024 + offset - markerBytes - overhead;
    expect(padding).toBeGreaterThan(0);
    return `{"pad":"${'x'.repeat(padding)}",${raw.slice(1)}`;
  }

  function corruptRaw(raw: string, random: () => number): string {
    const kind = Math.floor(random() * 5);
    if (kind === 0) return raw.slice(0, 1 + Math.floor(random() * (raw.length - 1)));
    if (kind === 1) return `${raw} trailing`;
    if (kind === 2) return `${raw.slice(0, Math.floor(raw.length / 2))}\u0001${raw.slice(Math.floor(raw.length / 2))}`;
    if (kind === 3) return raw.replace(':', '::');
    return raw.replace('"taskId"', '"taskId');
  }

  function makeDifferentialCase(caseIndex: number, random: () => number): DifferentialCase {
    let raw: string;
    if (caseIndex < 24) {
      const unicodeTarget = {
        ...worldDelivery(),
        committedPaths: ['src/😀.ts'],
      };
      raw = `{"tasks":[${caseIndex % 3 === 0
        ? `{"deliveryAudit":{"extraRwChanges":[${JSON.stringify(unicodeTarget)}]},"taskId":"task-restored-1"}`
        : target(unicodeTarget)}]}`;
      raw = alignMarkerAtChunk(raw, caseIndex % 2 === 0 ? '"extraRwChanges"' : '😀', caseIndex % 9 - 4);
    } else {
      const rootKind = random();
      if (rootKind < 0.025) raw = 'null';
      else if (rootKind < 0.05) raw = '[]';
      else if (rootKind < 0.07) raw = '42';
      else {
        const properties = [`"filler":${fillerRaw(random)}`];
        const tasks = Array.from({ length: Math.floor(random() * 5) }, () => taskRaw(caseIndex, random));
        const tasksProperty = `${escapedKey('tasks', random)}:[${tasks.join(',')}]`;
        if (rootKind > 0.12) properties.push(tasksProperty);
        if (random() < 0.12) properties.push(`${escapedKey('tasks', random)}:${random() < 0.5 ? 'null' : '{}'}`, tasksProperty);
        if (random() < 0.2) properties.push(`${escapedKey('tasks', random)}:${random() < 0.4 ? '[]' : `[${taskRaw(caseIndex, random)}]`}`);
        if (random() < 0.35) properties.push(`"tail":${fillerRaw(random)}`);
        raw = `{${properties.join(',')}}`;
      }
      if (random() < 0.24) raw = corruptRaw(raw, random);
    }
    return {
      raw,
      additionalTaskIds: ['task-not-in-registry'],
      emptyRoster: caseIndex % 97 === 0,
    };
  }

  it(`固定 seed=${DIFFERENTIAL_SEED} 的 ${DIFFERENTIAL_CASE_COUNT} 例与旧 JSON.parse 恢复口径一致`, async () => {
    const random = randomSource(DIFFERENTIAL_SEED);
    for (let caseIndex = 0; caseIndex < DIFFERENTIAL_CASE_COUNT; caseIndex += 1) {
      const testCase = makeDifferentialCase(caseIndex, random);
      const expected = referenceFacts(testCase.raw, testCase.additionalTaskIds, testCase.emptyRoster);
      try {
        await withRegistry(testCase.raw, testCase.additionalTaskIds, async (_h, metrics) => {
          expect(serializeFacts(metrics.recoveredFacts())).toBe(serializeFacts(expected));
          if (testCase.raw.length > 1024) {
            expect(Math.max(...metrics.jsonParseSizes)).toBeLessThan(testCase.raw.length);
          }
        }, { emptyRoster: testCase.emptyRoster });
      } catch (error) {
        const raw = testCase.raw.length <= 4096
          ? testCase.raw
          : `${testCase.raw.slice(0, 256)}…[总长 ${testCase.raw.length}，按 seed/case 重建]…${testCase.raw.slice(-256)}`;
        throw new Error(
          `差分失败 seed=${DIFFERENTIAL_SEED} case=${caseIndex}\nraw=${raw}\n` +
          `expected=${serializeFacts(expected)}\n${error instanceof Error ? error.stack : String(error)}`,
        );
      }
    }
  }, 120_000);
});
});

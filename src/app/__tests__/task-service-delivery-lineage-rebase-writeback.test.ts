/**
 * 单测：**rebase 重写链的血统证据覆盖回写**（mission_1798120739837_122）。
 *
 * 复演的真机事故（2026-12-24 两案：mission_97 / mission_34 R4）：
 *   父会话收割的常规流程是「worker 分支先 rebase 到最新 master，再 `stratix_delivery_merge` 并回」。
 *   并回 master 的是 **rebase 后的重写链**（657b3259 → 036391ba），而血统证据台账记下的仍是
 *   **rebase 前**的 settle commit ⇒ 关单探针 `git merge-base --is-ancestor <settle commit> origin/master`
 *   判「不在 master 血统」⇒ `stratix_mission_complete` 误拒 ⇒ 父会话被迫 `git merge -s ours`
 *   手工补谱（4a7e69bc / a2041445）。
 *
 * 本套件钉三件事：
 *   ① **并回前**：台账里那条 rebase 前的 commit ⇒ 关单被拒（复演误拒本身）；
 *   ② **并回后**：`stratix_delivery_merge` 真跑 git merge ⇒ 台账那条证据按**实际并入的末端提交**
 *      （rebase 后的新 sha）覆盖回写 ⇒ 关单不再被拒（钉住修法本身）；
 *   ③ **没并回就不回写**（working tree 脏 ⇒ outcome=dirty_tree）⇒ 台账原值不动、关单照拒
 *      （守门不被放松：回写只认「并回成功」这个事实）。
 *
 * 外加一条台账纪律用例：覆盖回写**只改同一条证据**，有界淘汰（64 编组 × 64 任务）逐字不受影响。
 *
 * 夹具：**真 git 仓库**（真 rebase + 真 `git merge --no-ff`）—— 只有 git 拓扑能复演「重写链」；
 *   血统探针是注入的假探针（临时仓没有 origin/master，探针只回答「这个 sha 在不在 master 血统上」）。
 */

import { execFileSync } from 'child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';

import { createMemoryTaskDriverStateStore, createTaskDriverService } from '../services/task-driver';
import {
  createTaskService,
  MissionDeliveryLineageLedger,
  type TaskPersistRecord,
  type TaskServiceDeps,
  type TaskTransportFactory,
} from '../services/task-service';
import type { TaskDeliveryReview } from '../services/task-delivery';
import type {
  TaskWorkspaceLease,
  TaskWorkspaceLifecycle,
  TaskWorkspacePrepareInput,
} from '../services/task-workspace-lifecycle';
import { resetBus } from '../../core/bus';
import { createMissionManager, type MissionLineageProbeResult } from '../../core/mission';
import { createStore, type CoreStore } from '../../core/store';
import { createTaskManager } from '../../core/task';
import { DEFAULT_INSTANCE_ID, type CharacterView, type DetectedAgent, type WorldState } from '../../core/types';
import type { TaskResultEnvelope } from '../services/task-result';
import { deliveryMergeTool } from '../../stratix-gateway/mcp/tools/orchestration';
import { createDeliveryMergeNode } from '../../stratix-gateway/service/delivery-merge-node';
import type { McpHost } from '../../stratix-gateway/mcp/types';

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

const MISSION_ID = 'mission_lineage_rebase_writeback';
const BRANCH = 'stratix/worker-delivery';
const DRIVER = 'xunji';
const INSTANCE = DEFAULT_INSTANCE_ID;
const AUDIT_PATH = '/tmp/fake-artifacts/delivery.json';

async function flush(): Promise<void> {
  for (let index = 0; index < 24; index += 1) await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
}

function git(cwd: string, args: readonly string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
}

/** rebase 重写链的夹具：真仓 + 真 rebase（并回交给被测的 delivery_merge 工具真跑）。 */
interface RebaseFixture {
  readonly root: string;
  /** 交付分支的基点（并回时信封里的 baseCommit）。 */
  readonly baseCommit: string;
  /** rebase **前**的 settle commit（台账里的旧值 ⇒ 误拒的来源）。 */
  readonly preRebaseCommit: string;
  /** rebase **后**的重写链末端（实际并入 master 的 tip）。 */
  readonly rebasedTip: string;
}

function makeRebaseFixture(): RebaseFixture {
  const root = mkdtempSync(path.join(tmpdir(), 'stratix-lineage-writeback-'));
  git(root, ['init', '-b', 'master']);
  git(root, ['config', 'user.email', 'stratix@example.invalid']);
  git(root, ['config', 'user.name', 'Stratix Test']);
  // master 的第一个提交 = 交付分支的基点。
  writeFileSync(path.join(root, 'README.md'), '# base\n', 'utf8');
  git(root, ['add', '-A']);
  git(root, ['commit', '-m', 'base']);
  const baseCommit = git(root, ['rev-parse', 'HEAD']);
  // 交付分支：一条提交（= 交付 settle commit）。
  git(root, ['checkout', '-b', BRANCH]);
  mkdirSync(path.join(root, 'src', 'core'), { recursive: true });
  writeFileSync(path.join(root, 'src', 'core', 'foo.ts'), 'export const FOO = 1;\n', 'utf8');
  git(root, ['add', '-A']);
  git(root, ['commit', '-m', 'delivery']);
  const preRebaseCommit = git(root, ['rev-parse', 'HEAD']);
  // master 往前走一笔 ⇒ rebase 会重写交付分支那条链（sha 变）。
  git(root, ['checkout', 'master']);
  writeFileSync(path.join(root, 'README.md'), '# base + upstream\n', 'utf8');
  git(root, ['add', '-A']);
  git(root, ['commit', '-m', 'upstream']);
  git(root, ['checkout', BRANCH]);
  git(root, ['rebase', 'master']);
  const rebasedTip = git(root, ['rev-parse', 'HEAD']);
  git(root, ['checkout', 'master']);
  return { root, baseCommit, preRebaseCommit, rebasedTip };
}

interface HarnessOptions {
  /** 台账里那条交付证据的 head（rebase 前 / 后由用例决定）。 */
  readonly settledHeadCommit: string;
  /** 逐 commit 的探针结论。 */
  readonly probeByCommit: Record<string, MissionLineageProbeResult>;
  /** 交付改动清单（代码改动 ⇒ 越线即拒关）。 */
  readonly changes: readonly string[];
  /** 派发 cwd（= 真仓根；覆盖回写的 git 解析在这儿跑）。 */
  readonly cwd: string;
}

interface Harness {
  readonly store: CoreStore;
  readonly manager: ReturnType<typeof createTaskManager>;
  readonly missionManager: ReturnType<typeof createMissionManager>;
  readonly missionReports: TaskPersistRecord[];
  /** 探针被问过的 commit（观察台账里那条证据到底指向谁）。 */
  readonly probedCommits: string[];
  readonly stop: () => void;
}

function makeHarness(options: HarnessOptions): Harness {
  resetBus();
  const store = createStore();
  store.setState((state) => ({
    ...state,
    activeInstanceId: INSTANCE,
    characters: [CHARACTER],
    detectedAgents: [...DETECTED],
    missions: [{
      id: MISSION_ID,
      title: 'rebase 重写链的血统回写',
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
      cwd: options.cwd,
      branch: BRANCH,
      baseCommit: 'base-commit',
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
          baseCommit: 'base-commit',
          headCommit: options.settledHeadCommit,
          changes: options.changes,
          verificationCommands: ['npm test'],
          verification: [{
            command: 'npm test',
            cwd: options.cwd,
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
          startedAt: '2026-12-24T00:00:00.000Z',
          endedAt: '2026-12-24T00:00:00.001Z',
        },
      }),
      settle: async () => ({
        directory: options.cwd,
        branch: BRANCH,
        headCommit: options.settledHeadCommit,
        retained: true,
        artifactDirectory: '/tmp/fake-artifacts',
      }),
    }),
  };
  const probedCommits: string[] = [];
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
    cwdProvider: () => options.cwd,
    // 血统探针：假探针（临时仓没有 origin/master）——「这个 sha 在不在 master 血统上」由用例给。
    deliveryLineageProbe: (commit: string) => {
      probedCommits.push(commit);
      return options.probeByCommit[commit] ?? 'off-master';
    },
  };
  const service = createTaskService(deps);
  const stop = service.start();
  return { store, manager, missionManager, missionReports, probedCommits, stop };
}

/** 派一条挂编组、带工作区交付合同的任务。 */
function assignWorkspaceTask(manager: ReturnType<typeof createTaskManager>) {
  const task = manager.assignTask({
    characterId: CHARACTER.id,
    prompt: '交付一份代码改动',
    missionId: MISSION_ID,
    workspace: {
      branch: BRANCH,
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

/** 并回工具的 fake host：真合并端口（真跑 git）+ 真探针替身。 */
function makeMergeHost(options: {
  readonly envelope: TaskResultEnvelope;
  readonly repoRoot: string;
  readonly store: CoreStore;
  readonly dataDir: string;
}): McpHost {
  const drivers = createTaskDriverService({ store: createMemoryTaskDriverStateStore() });
  drivers.claim(INSTANCE, DRIVER);
  const mergeNode = createDeliveryMergeNode({ cwd: options.repoRoot });
  return {
    getWorldState: () => options.store.getState(),
    drivers,
    defaultDriver: DRIVER,
    dataDir: options.dataDir,
    mergeDelivery: (input: { readonly branch: string; readonly baseCommit: string; readonly headCommit?: string | null }) => mergeNode.merge({
      branch: input.branch,
      baseCommit: input.baseCommit,
      headCommit: input.headCommit,
    }),
    taskResults: {
      get: async (taskId: string) => (taskId === options.envelope.taskId ? options.envelope : null),
    } as unknown as McpHost['taskResults'],
    // 登记头 ↔ 分支 tip 一致性只读探针（@since task_1798621012056_77 · R3）—— 挂上**真实**落盘侧
    //   探针（组合根的生产接线就是这个形状）⇒ dry_run 预检与真合并**同一把尺子**真跑一遍，
    //   不打桩 git：rebase 重写链的窄豁免（逐提交 patch 等价 ⇒ 不引入新内容）由此生效。
    deliveryHeadTip: (input: { branch: string; baseCommit: string; headCommit: string | null }) =>
      mergeNode.checkHeadTip(input),
    // 网关侧血统探针：信封里的 head 是 rebase 前的旧 sha ⇒ 判「不在血统上」⇒ 豁免重 settle 不动相位。
    deliveryLineage: () => false,
    // 关单命令口：豁免重 settle 判不了 ⇒ 走不到这里；真被调到就是意外（用例里断言它没被调）。
    dispatchCommand: () => undefined,
  } as unknown as McpHost;
}

/** 一条 completed 交付信封（绿门禁证据 + 工作区段）。 */
function completedEnvelope(options: {
  readonly taskId: string;
  readonly branch: string;
  readonly baseCommit: string;
  readonly headCommit: string;
}): TaskResultEnvelope {
  return {
    taskId: options.taskId,
    status: 'completed',
    characterId: CHARACTER.id,
    instanceId: INSTANCE,
    driver: DRIVER,
    goalTitle: 'rebase 重写链的血统回写 fixture',
    createdAt: 1000,
    startedAt: 1100,
    endedAt: 1200,
    timing: { durationMs: 100, completedAt: 1200 },
    workspace: {
      path: '/tmp/wsp/rebase-writeback',
      branch: options.branch,
      baseCommit: options.baseCommit,
      headCommit: options.headCommit,
      wipCommit: null,
    },
    changes: { files: [{ path: 'src/core/foo.ts' }] },
    g2: { status: 'passed', verification: [{ command: 'npm test', exitCode: 0 }] },
  } as unknown as TaskResultEnvelope;
}

afterEach(() => resetBus());

describe('交付血统 · rebase 重写链的证据覆盖回写（mission_1798120739837_122）', () => {
  it('并回前：台账里那条 rebase 前的 commit ⇒ 关单被拒（复演真机误拒）', async () => {
    const fixture = makeRebaseFixture();
    const h = makeHarness({
      settledHeadCommit: fixture.preRebaseCommit,
      probeByCommit: { [fixture.rebasedTip]: 'ancestor' },
      changes: ['src/core/foo.ts'],
      cwd: fixture.root,
    });
    try {
      const task = assignWorkspaceTask(h.manager);
      await flush();

      expect(h.store.getState().tasks?.find((item) => item.id === task.id)?.status).toBe('completed');
      expect(h.store.getState().missions[0]?.phase).toBe('awaiting_review');
      // 留痕点名的是台账里那条**旧** commit（rebase 前）。
      expect(checkpointNotes(h.store)).toContain(fixture.preRebaseCommit);
      // 关单被拒（真机事故形态）。
      expect(h.missionManager.completeMission(MISSION_ID)).toBeNull();
      expect(h.store.getState().missions[0]?.phase).toBe('awaiting_review');
    } finally {
      h.stop();
      rmSync(fixture.root, { recursive: true, force: true });
    }
  });

  it('并回后：delivery_merge 真并回 ⇒ 证据按实际并入的末端提交覆盖回写 ⇒ 关单不再拒收', async () => {
    const fixture = makeRebaseFixture();
    const h = makeHarness({
      settledHeadCommit: fixture.preRebaseCommit,
      probeByCommit: { [fixture.rebasedTip]: 'ancestor' },
      changes: ['src/core/foo.ts'],
      cwd: fixture.root,
    });
    try {
      const task = assignWorkspaceTask(h.manager);
      await flush();
      expect(h.missionManager.completeMission(MISSION_ID)).toBeNull();

      // 并回：真 git merge --no-ff（工具真跑）—— 重写链的末端被并进 master。
      const dataDir = mkdtempSync(path.join(tmpdir(), 'stratix-lineage-writeback-audit-'));
      const envelope = completedEnvelope({
        taskId: task.id,
        branch: BRANCH,
        baseCommit: fixture.baseCommit,
        headCommit: fixture.preRebaseCommit,
      });
      const host = makeMergeHost({ envelope, repoRoot: fixture.root, store: h.store, dataDir });
      const result = await deliveryMergeTool.handler({ task_id: task.id, driver: DRIVER }, host);
      const receipt = result.structuredContent as { ok: boolean; data?: { status?: string; merge_commit?: string | null } };
      expect(receipt.ok).toBe(true);
      expect(receipt.data?.status).toBe('merged');
      const mergeCommit = receipt.data?.merge_commit ?? '';
      // 并回的是 **rebase 后的重写链**：合并提交的第二父 = 那条链的末端。
      expect(git(fixture.root, ['rev-parse', `${mergeCommit}^2`])).toBe(fixture.rebasedTip);

      // 覆盖回写：关单那一刻探针问的是**新末端**，不是旧 sha。
      h.probedCommits.length = 0;
      expect(h.missionManager.completeMission(MISSION_ID)?.phase).toBe('done');
      expect(h.store.getState().missions[0]?.phase).toBe('done');
      expect(h.probedCommits).toContain(fixture.rebasedTip);
      expect(h.probedCommits).not.toContain(fixture.preRebaseCommit);

      rmSync(dataDir, { recursive: true, force: true });
    } finally {
      h.stop();
      rmSync(fixture.root, { recursive: true, force: true });
    }
  });

  it('⑥ patch 等价正例（R3 · @since task_1798621012056_77）：dry_run 不拒 ⇒ 真并回 ⇒ 血统证据覆盖回写 rebasedTip ⇒ 关单通过', async () => {
    // 正例的完整链路：**同一份交付经 rebase 重写**（登记头 = rebase 前 sha，分支 tip = rebase 后
    //   sha，逐提交 patch 等价）⇒ 并回**不引入新内容** ⇒ 登记头一致性闸**不拒**（dry_run 与真合并
    //   同一把尺子）⇒ 并回成功 ⇒ 血统证据按**实际并入的末端提交**（rebasedTip）覆盖回写 ⇒ 关单通过。
    const fixture = makeRebaseFixture();
    const h = makeHarness({
      settledHeadCommit: fixture.preRebaseCommit,
      probeByCommit: { [fixture.rebasedTip]: 'ancestor' },
      changes: ['src/core/foo.ts'],
      cwd: fixture.root,
    });
    try {
      const task = assignWorkspaceTask(h.manager);
      await flush();
      // 并回前：台账里那条 rebase 前的 commit ⇒ 关单被拒（复演真机误拒）。
      expect(h.missionManager.completeMission(MISSION_ID)).toBeNull();

      const dataDir = mkdtempSync(path.join(tmpdir(), 'stratix-lineage-writeback-audit-'));
      const envelope = completedEnvelope({
        taskId: task.id,
        branch: BRANCH,
        baseCommit: fixture.baseCommit,
        headCommit: fixture.preRebaseCommit,
      });
      const host = makeMergeHost({ envelope, repoRoot: fixture.root, store: h.store, dataDir });
      const headBefore = git(fixture.root, ['rev-parse', 'HEAD']);
      // ① dry_run 预检：**不拒** —— 登记头 ≠ tip（分叉事实照旧如实透出），但窄豁免成立
      //   （逐提交 patch 等价、tip 侧无额外提交）⇒ 并回不引入新内容 ⇒ 不阻断。
      const dry = (await deliveryMergeTool.handler(
        { task_id: task.id, driver: DRIVER, dry_run: true },
        host,
      )).structuredContent as {
        ok: boolean;
        data?: {
          mergeable?: boolean;
          checks?: readonly { check: string; ok: boolean }[];
          head_tip?: { status?: string; blocking?: boolean; rebased_chain?: { equivalent?: boolean } | null };
        };
      };
      expect(dry.ok).toBe(true);
      expect(dry.data?.mergeable).toBe(true);
      expect(dry.data?.checks).toEqual(expect.arrayContaining([
        expect.objectContaining({ check: 'head_tip_consistency', ok: true }),
      ]));
      expect(dry.data?.head_tip).toEqual(expect.objectContaining({
        status: 'diverged',
        blocking: false,
        rebased_chain: expect.objectContaining({ equivalent: true }),
      }));
      // dry_run 零 git 动作：并回还没发生（master 还停在 rebase 前的那笔 upstream 上）。
      expect(git(fixture.root, ['rev-parse', 'HEAD'])).toBe(headBefore);

      // ② 真合并：不拒、并得上 —— 并回的正是 **rebase 后的重写链**（合并提交的第二父 = rebasedTip）。
      const result = await deliveryMergeTool.handler({ task_id: task.id, driver: DRIVER }, host);
      const receipt = result.structuredContent as { ok: boolean; data?: { status?: string; merge_commit?: string | null } };
      expect(receipt.ok).toBe(true);
      expect(receipt.data?.status).toBe('merged');
      const mergeCommit = receipt.data?.merge_commit ?? '';
      expect(git(fixture.root, ['rev-parse', `${mergeCommit}^2`])).toBe(fixture.rebasedTip);

      // ③ 血统证据**覆盖回写**：关单那一刻探针问的是**新末端**（rebasedTip），不是旧 sha。
      h.probedCommits.length = 0;
      expect(h.missionManager.completeMission(MISSION_ID)?.phase).toBe('done');
      expect(h.store.getState().missions[0]?.phase).toBe('done');
      expect(h.probedCommits).toContain(fixture.rebasedTip);
      expect(h.probedCommits).not.toContain(fixture.preRebaseCommit);

      rmSync(dataDir, { recursive: true, force: true });
    } finally {
      h.stop();
      rmSync(fixture.root, { recursive: true, force: true });
    }
  });

  it('没并回（working tree 脏 ⇒ dirty_tree）⇒ 不回写：关单照拒（守门不被放松）', async () => {
    const fixture = makeRebaseFixture();
    const h = makeHarness({
      settledHeadCommit: fixture.preRebaseCommit,
      probeByCommit: { [fixture.rebasedTip]: 'ancestor' },
      changes: ['src/core/foo.ts'],
      cwd: fixture.root,
    });
    try {
      const task = assignWorkspaceTask(h.manager);
      await flush();

      // working tree 有 tracked 改动 ⇒ 合并停手（dirty_tree），并回**没发生**。
      writeFileSync(path.join(fixture.root, 'README.md'), '# dirty\n', 'utf8');
      const dataDir = mkdtempSync(path.join(tmpdir(), 'stratix-lineage-writeback-audit-'));
      const envelope = completedEnvelope({
        taskId: task.id,
        branch: BRANCH,
        baseCommit: fixture.baseCommit,
        headCommit: fixture.preRebaseCommit,
      });
      const host = makeMergeHost({ envelope, repoRoot: fixture.root, store: h.store, dataDir });
      const result = await deliveryMergeTool.handler({ task_id: task.id, driver: DRIVER }, host);
      const receipt = result.structuredContent as { ok: boolean; data?: { status?: string } };
      expect(receipt.ok).toBe(true);
      expect(receipt.data?.status).toBe('dirty_tree');

      // 台账原值不动 ⇒ 关单照拒。
      expect(h.missionManager.completeMission(MISSION_ID)).toBeNull();
      expect(h.store.getState().missions[0]?.phase).toBe('awaiting_review');

      rmSync(dataDir, { recursive: true, force: true });
    } finally {
      h.stop();
      rmSync(fixture.root, { recursive: true, force: true });
    }
  });
});

describe('交付血统台账 · 覆盖回写不破坏有界淘汰纪律', () => {
  it('覆盖回写只改同一条证据：64/64 淘汰序不动、被覆盖那条不被挤掉', () => {
    const ledger = new MissionDeliveryLineageLedger(2, 2);
    ledger.record('m1', { taskId: 't1', headCommit: 'old-1', changedFiles: ['src/a.ts'] });
    ledger.record('m1', { taskId: 't2', headCommit: 'old-2', changedFiles: ['src/b.ts'] });
    ledger.record('m2', { taskId: 't3', headCommit: 'old-3', changedFiles: ['src/c.ts'] });

    // 覆盖回写：只改 headCommit，别的不动。
    expect(ledger.overwriteHeadCommit('t1', 'new-1')).toBe(true);
    expect(ledger.forMission('m1')).toEqual([
      { taskId: 't1', headCommit: 'new-1', changedFiles: ['src/a.ts'] },
      { taskId: 't2', headCommit: 'old-2', changedFiles: ['src/b.ts'] },
    ]);
    // 台账里没有这条任务 ⇒ 不凭空造一条（没记入 / 已被淘汰 ⇒ 那次关单本来就判不到它）。
    expect(ledger.overwriteHeadCommit('t-unknown', 'new-x')).toBe(false);
    expect(ledger.forMission('m-unknown')).toEqual([]);

    // 淘汰纪律：m3 挤掉最旧的 m1；m2 里再加一条挤掉最旧的那条（t3）。
    ledger.record('m3', { taskId: 't4', headCommit: 'old-4', changedFiles: ['src/d.ts'] });
    expect(ledger.forMission('m1')).toEqual([]);
    expect(ledger.forMission('m3')).toHaveLength(1);
    ledger.record('m2', { taskId: 't5', headCommit: 'old-5', changedFiles: ['src/e.ts'] });
    expect(ledger.forMission('m2').map((item) => item.taskId)).toEqual(['t3', 't5']);
    ledger.record('m2', { taskId: 't6', headCommit: 'old-6', changedFiles: ['src/f.ts'] });
    expect(ledger.forMission('m2').map((item) => item.taskId)).toEqual(['t5', 't6']);
  });
});

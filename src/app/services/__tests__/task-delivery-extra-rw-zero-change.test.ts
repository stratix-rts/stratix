/**
 * 文件职责：**task-service 零改动交付判定计入 extra_rw 差量** 的消费侧单测
 *   （@since task_1797950282510_19 · R2 续断点）。
 *
 * R1 断点补齐的判定语义（task-service.ts 的 deliveryZeroChange）：
 *   零改动判定 = 工作区零改动 **且** 所有 known=true 且 attributable=true 的 extra_rw
 *   差量腿也零改动。known=false（提交面判不了 / 现场判不出）与 attributable=false
 *   （无基线）的仓只留痕、**不参与救判定** —— 判定不了 ≠ 用它把 zero_change 救回来
 *   （红线不放宽；G2 失败码词表零改动，仍判 zero_change）。
 *
 * 三态（验收合同点名）：
 *   ① 主仓有改动 ⇒ completed（extra_rw 不掺和）；
 *   ② 仅 extra_rw 仓有改动 ⇒ 不再误判 zero_change（commit 面与脏污面在
 *      task-delivery-extra-rw.test.ts 各至少一例，本文件补判定侧）；
 *   ③ 两者皆无 ⇒ 仍 failed/zero_change。
 * 加 known=false / attributable=false 不参与判定各一例。
 *
 * 装配与 src/app/__tests__/zero-change-close.test.ts 同款（假租约、真判定面）——
 *   不打桩 task-service 本体，判定走的是生产路径 settleCompletedTaskWorkspace。
 */

import { resetBus } from '../../../core/bus';
import { createStore } from '../../../core/store';
import { createTaskManager } from '../../../core/task';
import type { CharacterView, WorldState } from '../../../core/types';
import type { TransportEvent } from '../cli-transport';
import type { TaskDeliveryExtraRwChange } from '../task-delivery';
import {
  createTaskService,
  type TaskPersistRecord,
  type TaskServiceDeps,
  type TaskTransportFactory,
} from '../task-service';
import type {
  TaskWorkspaceLease,
  TaskWorkspaceLifecycle,
  TaskWorkspacePrepareInput,
  TaskWorkspaceSettleInput,
} from '../task-workspace-lifecycle';

const CHARACTER: CharacterView = {
  id: 'ch-extra-rw',
  name: '试锋',
  persona: '只按任务原文做事。',
  level: 10,
  experience: 11070,
  agentKind: 'dsh',
  skinId: null,
  externalSessionId: null,
};

const DETECTED = [{
  kind: 'dsh',
  tier: 'T1',
  installed: true,
  status: 'installed',
  version: '1.0.0',
  path: '/usr/bin/dsh',
}];

const BASE_COMMIT = 'base-commit';
const AUDIT_PATH = '/tmp/fake-artifacts/extra-rw-delivery.json';

async function flush(): Promise<void> {
  for (let index = 0; index < 24; index += 1) await Promise.resolve();
}

const EXTRA_REPO = '/opt/stratix-world';

/** 造一条差量腿（形状与 task-delivery-node 的审计键逐字段一致）。 */
function extraRwEntry(overrides: Partial<TaskDeliveryExtraRwChange>): TaskDeliveryExtraRwChange {
  return {
    repo: EXTRA_REPO,
    headCommitFrom: 'a'.repeat(40),
    headCommitTo: 'b'.repeat(40),
    committedPaths: [],
    dirtyPaths: [],
    known: true,
    attributable: true,
    ...overrides,
  };
}

interface HarnessOptions {
  readonly headCommit: string;
  readonly changes: readonly string[];
  readonly extraRwChanges?: readonly TaskDeliveryExtraRwChange[];
}

function makeHarness(options: HarnessOptions) {
  resetBus();
  const store = createStore();
  store.setState((state): WorldState => ({
    ...state,
    characters: [CHARACTER],
    // deno-lint-ignore no-explicit-any
    detectedAgents: DETECTED as any,
  }));
  const manager = createTaskManager({ store, now: () => 1000 });
  const settled: TaskPersistRecord[] = [];
  const workspaceSettlements: TaskWorkspaceSettleInput[] = [];
  const createTransport: TaskTransportFactory = () => ({
    spawn: async function* spawn(): AsyncGenerator<TransportEvent> {
      yield { type: 'message', text: '执行完毕' } as TransportEvent;
      yield { type: 'done', exitCode: 0, text: '执行完毕', sessionId: null } as TransportEvent;
    },
  });
  const workspaceLifecycle: TaskWorkspaceLifecycle = {
    prepare: async (input: TaskWorkspacePrepareInput): Promise<TaskWorkspaceLease> => ({
      cwd: '/tmp/fake-worktree',
      branch: input.workspace.branch ?? 'stratix/extra-rw',
      baseCommit: BASE_COMMIT,
      executionEnvironment: { dataDir: '/tmp/fake-exec/data', logDir: '/tmp/fake-exec/logs' },
      reviewDelivery: async () => ({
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
          writeScope: { status: 'passed', allowedPaths: ['reports'], forbiddenPaths: [], violations: [] },
          auditPath: AUDIT_PATH,
          startedAt: '2026-12-22T00:00:00.000Z',
          endedAt: '2026-12-22T00:00:00.001Z',
          ...(options.extraRwChanges !== undefined ? { extraRwChanges: options.extraRwChanges } : {}),
        },
      }),
      settle: async (settleInput: TaskWorkspaceSettleInput) => {
        workspaceSettlements.push(settleInput);
        return {
          directory: '/tmp/fake-worktree',
          branch: 'stratix/extra-rw',
          headCommit: options.headCommit,
          retained: true,
          artifactDirectory: '/tmp/fake-artifacts',
        };
      },
    }),
  };
  const deps: TaskServiceDeps = {
    getState: (): WorldState => store.getState(),
    createTransport,
    taskManager: manager,
    persistTask: () => undefined,
    onTaskSettled: (record) => settled.push(record),
    workspaceLifecycle,
    cwdProvider: () => '/tmp/project-root',
  };
  const service = createTaskService(deps);
  const stop = service.start();
  return { store, manager, settled, workspaceSettlements, stop };
}

function assignWorkspaceTask(manager: ReturnType<typeof createTaskManager>) {
  const task = manager.assignTask({
    characterId: CHARACTER.id,
    prompt: '交付一份报告',
    workspace: {
      branch: 'stratix/extra-rw',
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

afterEach(() => resetBus());

describe('零改动交付判定计入 extra_rw 差量（task-service 消费侧）', () => {
  it('① 主仓有改动 ⇒ completed（既有行为，extra_rw 不掺和）', async () => {
    const h = makeHarness({ headCommit: 'delivery-commit', changes: ['reports/delivery.md'] });
    try {
      const task = assignWorkspaceTask(h.manager);
      await flush();
      expect(h.store.getState().tasks?.find((item) => item.id === task.id)?.status).toBe('completed');
      expect(h.workspaceSettlements.map((input) => input.outcome)).toEqual(['completed']);
    } finally {
      h.stop();
    }
  });

  it('② 仅 extra_rw 仓有改动（commit 面腿）⇒ 不再误判 zero_change，completed', async () => {
    const h = makeHarness({
      headCommit: BASE_COMMIT,
      changes: [],
      extraRwChanges: [extraRwEntry({ committedPaths: ['assets/material.png'] })],
    });
    try {
      const task = assignWorkspaceTask(h.manager);
      await flush();
      const stored = h.store.getState().tasks?.find((item) => item.id === task.id);
      expect(stored?.status).toBe('completed');
      // 走的是完成路径：零改动失败文案不出现（救判定成功 ⇒ 不进 failTaskWithRescue）。
      expect(stored?.output ?? '').not.toContain('零改动交付');
      expect(h.workspaceSettlements.map((input) => input.outcome)).toEqual(['completed']);
      expect(h.settled.at(-1)).toMatchObject({ id: task.id, status: 'completed' });
    } finally {
      h.stop();
    }
  });

  it('②b 仅 extra_rw 仓有改动（脏污面腿）⇒ 同样救判定，completed', async () => {
    const h = makeHarness({
      headCommit: BASE_COMMIT,
      changes: [],
      extraRwChanges: [extraRwEntry({ dirtyPaths: ['assets/new-dirty.txt'] })],
    });
    try {
      const task = assignWorkspaceTask(h.manager);
      await flush();
      expect(h.store.getState().tasks?.find((item) => item.id === task.id)?.status).toBe('completed');
    } finally {
      h.stop();
    }
  });

  it('③ 两者皆无（腿 known=true 但双空）⇒ 仍 failed/zero_change（红线不放宽）', async () => {
    const h = makeHarness({
      headCommit: BASE_COMMIT,
      changes: [],
      extraRwChanges: [extraRwEntry({})],
    });
    try {
      const task = assignWorkspaceTask(h.manager);
      await flush();
      const stored = h.store.getState().tasks?.find((item) => item.id === task.id);
      expect(stored?.status).toBe('failed');
      expect(stored?.output).toContain('零改动交付：相对基线没有非空合并 diff');
      // 前缀逐字、后缀不加（无判不出的腿 ⇒ 无区分句）。
      expect(stored?.output).not.toContain('附加可写仓差量');
      expect(h.workspaceSettlements.map((input) => input.outcome)).toEqual(['failed']);
      expect(h.settled.at(-1)).toMatchObject({ id: task.id, status: 'failed' });
    } finally {
      h.stop();
    }
  });

  it('④a known=false（提交面判不了）⇒ 只留痕不救判定，failed/zero_change', async () => {
    const h = makeHarness({
      headCommit: BASE_COMMIT,
      changes: [],
      extraRwChanges: [extraRwEntry({
        known: false,
        headCommitTo: null,
        detail: '提交面判不了（git diff 失败）',
      })],
    });
    try {
      const task = assignWorkspaceTask(h.manager);
      await flush();
      const stored = h.store.getState().tasks?.find((item) => item.id === task.id);
      expect(stored?.status).toBe('failed');
      expect(stored?.output).toContain('零改动交付');
      // 判不出的腿只留痕 ⇒ 区分句点名「判不了」这一半（known=false 不参与判定）。
      expect(stored?.output).toContain('只留痕不参与判定');
    } finally {
      h.stop();
    }
  });

  it('④b attributable=false（无基线）⇒ 不参与判定，failed/zero_change', async () => {
    const h = makeHarness({
      headCommit: BASE_COMMIT,
      changes: [],
      extraRwChanges: [extraRwEntry({
        known: false,
        attributable: false,
        headCommitFrom: null,
        headCommitTo: null,
        detail: '派单时没有这条附加仓的基线快照 ⇒ 改动无法归属',
      })],
    });
    try {
      const task = assignWorkspaceTask(h.manager);
      await flush();
      const stored = h.store.getState().tasks?.find((item) => item.id === task.id);
      expect(stored?.status).toBe('failed');
      expect(stored?.output).toContain('零改动交付');
      expect(stored?.output).toContain('只留痕不参与判定');
    } finally {
      h.stop();
    }
  });

  it('⑤ 多腿混合：一腿有改动 + 一腿判不了 ⇒ 有改动的那腿救判定，completed（判不了不拖后腿）', async () => {
    const h = makeHarness({
      headCommit: BASE_COMMIT,
      changes: [],
      extraRwChanges: [
        extraRwEntry({ repo: '/opt/world-a', committedPaths: ['assets/a.png'] }),
        extraRwEntry({ repo: '/opt/world-b', known: false, headCommitTo: null, detail: '提交面判不了' }),
      ],
    });
    try {
      const task = assignWorkspaceTask(h.manager);
      await flush();
      expect(h.store.getState().tasks?.find((item) => item.id === task.id)?.status).toBe('completed');
    } finally {
      h.stop();
    }
  });
});

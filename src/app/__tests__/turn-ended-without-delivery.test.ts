import { resetBus } from '../../core/bus';
import { createStore, type CoreStore } from '../../core/store';
import { createTaskManager } from '../../core/task';
import type { CharacterView, DetectedAgent, WorldState } from '../../core/types';
import type { TaskDeliveryFailureCode, TaskDeliveryReview } from '../services/task-delivery';
import { taskFailureCode } from '../services/task-result';
import {
  createTaskService,
  type TaskPersistRecord,
  type TaskTransportFactory,
} from '../services/task-service';
import type {
  TaskWorkspaceLease,
  TaskWorkspaceLifecycle,
  TaskWorkspaceSettleInput,
} from '../services/task-workspace-lifecycle';

const CHARACTER: CharacterView = {
  id: 'ch-turn-end',
  name: '砌墨',
  persona: '按交付合同验收。',
  level: 1,
  experience: 0,
  agentKind: 'openclaw',
  skinId: null,
  externalSessionId: null,
};

const DETECTED: readonly DetectedAgent[] = [
  { kind: 'openclaw', tier: 'T1', installed: true, status: 'installed', version: '1.0.0', path: '/usr/bin/openclaw' },
];

const BASE_COMMIT = 'base-commit';
const AUDIT_PATH = '/tmp/fake-artifacts/delivery.json';

async function flush(): Promise<void> {
  for (let index = 0; index < 24; index += 1) await Promise.resolve();
}

interface HarnessOptions {
  readonly status?: 'passed' | 'failed';
  readonly failureCode?: TaskDeliveryFailureCode | null;
  readonly reviewHeadCommit?: string;
  readonly settledHeadCommit?: string;
  readonly changes: readonly string[];
}

function makeHarness(options: HarnessOptions) {
  resetBus();
  const store: CoreStore = createStore();
  store.setState((state) => ({
    ...state,
    characters: [CHARACTER],
    detectedAgents: [...DETECTED],
  }));
  const manager = createTaskManager({ store, now: () => 1000 });
  const settled: TaskPersistRecord[] = [];
  const settlements: TaskWorkspaceSettleInput[] = [];
  const reviews: TaskDeliveryReview[] = [];
  const createTransport: TaskTransportFactory = () => ({
    spawn: async function* spawn() {
      yield { type: 'message' as const, text: '等它退出后我再收尾' };
      yield { type: 'done' as const, exitCode: 0, text: '等它退出后我再收尾', sessionId: 'session-1' };
    },
  });
  const status = options.status ?? 'failed';
  const failureCode = options.failureCode === undefined ? 'verification_failed' : options.failureCode;
  const reviewHeadCommit = options.reviewHeadCommit ?? BASE_COMMIT;
  const workspaceLifecycle: TaskWorkspaceLifecycle = {
    prepare: async (input): Promise<TaskWorkspaceLease> => ({
      cwd: '/tmp/fake-worktree',
      branch: input.workspace.branch ?? 'stratix/turn-end',
      baseCommit: BASE_COMMIT,
      executionEnvironment: { dataDir: '/tmp/fake-exec/data', logDir: '/tmp/fake-exec/logs' },
      reviewDelivery: async (): Promise<TaskDeliveryReview> => {
        const review: TaskDeliveryReview = {
          status,
          failureCode,
          auditPath: AUDIT_PATH,
          audit: {
            version: 1,
            taskId: input.taskId,
            status,
            failureCode,
            baseCommit: BASE_COMMIT,
            headCommit: reviewHeadCommit,
            changes: options.changes,
            verificationCommands: ['npm test'],
            verification: [{
              command: 'npm test',
              cwd: '/tmp/fake-worktree',
              exitCode: failureCode === 'verification_failed' ? 1 : 0,
              timedOut: false,
              durationMs: 1,
              stdout: '',
              stderr: failureCode === 'verification_failed' ? '1 failed' : '',
            }],
            writeScope: {
              status: failureCode === 'write_scope_violation' ? 'failed' : 'passed',
              allowedPaths: ['src', 'reports'],
              forbiddenPaths: [],
              violations: failureCode === 'write_scope_violation' ? ['src/app/result.ts'] : [],
            },
            auditPath: AUDIT_PATH,
            startedAt: '2026-12-13T00:00:00.000Z',
            endedAt: '2026-12-13T00:00:00.001Z',
          },
        };
        reviews.push(review);
        return review;
      },
      settle: async (settleInput: TaskWorkspaceSettleInput) => {
        settlements.push(settleInput);
        return {
          directory: '/tmp/fake-worktree',
          branch: 'stratix/turn-end',
          headCommit: options.settledHeadCommit ?? 'wip-commit',
          retained: true,
          artifactDirectory: '/tmp/fake-artifacts',
        };
      },
    }),
  };
  const service = createTaskService({
    getState: (): WorldState => store.getState(),
    createTransport,
    taskManager: manager,
    persistTask: () => undefined,
    onTaskSettled: (record) => settled.push(record),
    workspaceLifecycle,
    cwdProvider: () => '/tmp/project-root',
  });
  const stop = service.start();
  const task = manager.assignTask({
    characterId: CHARACTER.id,
    prompt: '完成实现并交报告',
    workspace: {
      branch: 'stratix/turn-end',
      retain: true,
      delivery: {
        allowedPaths: ['src', 'reports'],
        forbiddenPaths: [],
        verificationCommands: ['npm test'],
      },
    },
  });
  expect(task).not.toBeNull();
  return { store, task: task!, settled, settlements, reviews, stop };
}

afterEach(() => resetBus());

describe('回合提前结束的任务级分类', () => {
  it('无 worker 提交、只有自动 WIP、无报告且 G2 verification_failed ⇒ turn_ended_without_delivery', async () => {
    const h = makeHarness({ changes: ['src/app/result.ts', 'src/app/service.ts'] });
    try {
      await flush();
      const stored = h.store.getState().tasks?.find((item) => item.id === h.task.id);
      expect(stored?.status).toBe('failed');
      expect(stored?.output).toMatch(/^回合提前结束：worker 无提交无报告，CLI 正常回执；/);
      expect(stored?.output).toContain('headCommit=wipCommit=wip-commit');
      expect(stored?.output).toContain('\n交付验证失败：');
      expect(taskFailureCode({ status: 'failed', output: stored?.output ?? '' }))
        .toBe('turn_ended_without_delivery');
      expect(h.reviews[0]?.failureCode).toBe('verification_failed');
      expect(h.settlements.map((input) => input.outcome)).toEqual(['failed']);
      expect(h.settled.at(-1)?.output).toBe(stored?.output);
    } finally {
      h.stop();
    }
  });

  it.each([{
    scenario: '有 worker 提交，即使最终还有自动 WIP',
    options: {
      changes: ['src/app/result.ts'],
      reviewHeadCommit: 'worker-commit',
      settledHeadCommit: 'wip-after-worker-commit',
    },
    expectedCode: 'verification_failed',
    expectedPrefix: '交付验证失败：',
  }, {
    scenario: '有 reports/ 报告文件',
    options: { changes: ['src/app/result.ts', 'reports/weak-model/delivery.md'] },
    expectedCode: 'verification_failed',
    expectedPrefix: '交付验证失败：',
  }, {
    scenario: 'settle 没有落自动 WIP',
    options: { changes: ['src/app/result.ts'], settledHeadCommit: BASE_COMMIT },
    expectedCode: 'verification_failed',
    expectedPrefix: '交付验证失败：',
  }, {
    scenario: '审计是 write_scope_violation',
    options: { changes: ['src/app/result.ts'], failureCode: 'write_scope_violation' as const },
    expectedCode: 'write_scope_violation',
    expectedPrefix: '写范围越界：',
  }])('$scenario ⇒ 既有分类不变', async ({ options, expectedCode, expectedPrefix }) => {
    const h = makeHarness(options);
    try {
      await flush();
      const stored = h.store.getState().tasks?.find((item) => item.id === h.task.id);
      expect(stored?.status).toBe('failed');
      expect(stored?.output).toMatch(new RegExp(`^${expectedPrefix}`));
      expect(stored?.output).not.toContain('回合提前结束：');
      expect(taskFailureCode({ status: 'failed', output: stored?.output ?? '' })).toBe(expectedCode);
    } finally {
      h.stop();
    }
  });

  it('既有全绿交付仍 completed，不进入提前结束检测', async () => {
    const h = makeHarness({
      status: 'passed',
      failureCode: null,
      changes: ['src/app/result.ts', 'reports/weak-model/delivery.md'],
      reviewHeadCommit: 'worker-commit',
      settledHeadCommit: 'worker-commit',
    });
    try {
      await flush();
      const stored = h.store.getState().tasks?.find((item) => item.id === h.task.id);
      expect(stored?.status).toBe('completed');
      expect(stored?.output).not.toContain('回合提前结束：');
      expect(taskFailureCode({ status: 'completed', output: stored?.output ?? '' })).toBeNull();
      expect(h.settlements.map((input) => input.outcome)).toEqual(['completed']);
    } finally {
      h.stop();
    }
  });
});

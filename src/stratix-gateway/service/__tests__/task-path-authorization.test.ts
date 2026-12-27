import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

import type { TaskDeliveryContract } from '@stratix-rts/task-engine';

import { createNodeTaskDeliveryReviewer } from '../../../app/services/task-delivery-node';
import { readTaskWorkspaceRegistry } from '../../../app/services/task-workspace-lifecycle-node';
import { createStore, type CoreStore } from '../../../core/store';
import type { CharacterTask, TaskStatus } from '../../../core/types';
import { createTaskPathAuthorizationService } from '../task-path-authorization';

const TASK_ID = 'task_g2_authorize';
const DRIVER = 'external:mcp';
const AUTHORIZED_AT = 1_765_500_000_000;

function git(cwd: string, args: readonly string[]): string {
  return execFileSync('git', [...args], { cwd, encoding: 'utf8' }).trim();
}

function contractVerification<T>(records: readonly T[]): T[] {
  return records.filter((record) => {
    const kind = (record as { kind?: string }).kind;
    return kind === undefined || kind === 'contract';
  });
}

function expectBuiltinWhitespace(records: readonly unknown[]): void {
  expect(records.filter((record) => (record as { kind?: string }).kind === 'builtin-whitespace')).toEqual([
    expect.objectContaining({ kind: 'builtin-whitespace', locations: expect.any(Array) }),
  ]);
}

interface AuthorizationHarness {
  readonly dataDir: string;
  readonly workspace: string;
  readonly baseCommit: string;
  readonly store: CoreStore;
  readonly persisted: CharacterTask[];
  readonly authorize: ReturnType<typeof createTaskPathAuthorizationService>['authorize'];
}

async function makeHarness(
  roots: string[],
  changedFiles: readonly string[],
  status: TaskStatus = 'failed',
  withAudit = true,
): Promise<AuthorizationHarness> {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-path-authorization-'));
  const workspace = path.join(dataDir, 'worktree');
  fs.mkdirSync(workspace, { recursive: true });
  git(workspace, ['init', '-b', 'main']);
  git(workspace, ['config', 'user.email', 'stratix@example.invalid']);
  git(workspace, ['config', 'user.name', 'Stratix Test']);
  fs.writeFileSync(path.join(workspace, 'README.md'), 'base\n');
  git(workspace, ['add', 'README.md']);
  git(workspace, ['commit', '-m', 'base']);
  const baseCommit = git(workspace, ['rev-parse', 'HEAD']);
  for (const file of changedFiles) {
    const target = path.join(workspace, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, `export const ${path.basename(file, '.ts')} = true;\n`);
  }
  // R5（task_1797839936052_37）：「违例」夹具必须走 committed 腿 —— changedFiles 写完即
  // git add + commit（照上方 README 提交同款）。快照交付 R2 修面后，合同外 untracked 文件
  // 单列 observed_untracked 放行、不再判 write_scope_violation；不提交则补授权流的
  // 「原违例」前提塌掉（previousG2 拿不到失败码）。断言逐字不动。
  if (changedFiles.length > 0) {
    git(workspace, ['add', ...changedFiles]);
    git(workspace, ['commit', '-m', 'fixture: 补授权前置违例（committed 腿）']);
  }

  const contract: TaskDeliveryContract = {
    allowedPaths: roots,
    forbiddenPaths: ['src/app/__tests__/helpers/blocked.ts'],
    verificationCommands: ['node -e "process.exit(0)"'],
  };
  const reviewDelivery = createNodeTaskDeliveryReviewer();
  const initialAuditPath = path.join(dataDir, 'task-artifacts', TASK_ID, 'gates', 'delivery.json');
  const initialReview = withAudit
    ? await reviewDelivery({
        taskId: TASK_ID,
        cwd: workspace,
        baseCommit,
        contract,
        auditPath: initialAuditPath,
        executionEnvironment: {},
      })
    : null;
  const task: CharacterTask = {
    id: TASK_ID,
    characterId: 'ch_kimi',
    prompt: '补授权复验',
    status,
    createdAt: 1,
    startedAt: 2,
    endedAt: status === 'failed' ? 3 : null,
    output: '',
    driver: DRIVER,
    workspace: { baseRef: 'HEAD', branch: 'stratix/task_g2_authorize', retain: true, delivery: contract },
  };
  const store = createStore({ tasks: [task] });
  const registryDirectory = path.join(dataDir, 'task-workspaces');
  fs.mkdirSync(registryDirectory, { recursive: true });
  fs.writeFileSync(path.join(registryDirectory, 'registry.json'), `${JSON.stringify({
    version: 1,
    tasks: [{
      taskId: TASK_ID,
      sourceRoot: workspace,
      directory: workspace,
      branch: 'stratix/task_g2_authorize',
      baseRef: 'HEAD',
      baseCommit,
      retainRequested: true,
      state: 'retained',
      createdAt: '2026-12-12T00:00:00.000Z',
      ...(status === 'failed' ? { outcome: 'failed' } : {}),
      headCommit: baseCommit,
      delivery: contract,
      ...(initialReview ? { deliveryAudit: initialReview.audit } : {}),
    }],
  }, null, 2)}\n`);
  const persisted: CharacterTask[] = [];
  const service = createTaskPathAuthorizationService({
    dataDir,
    store,
    persistTask: (snapshot) => persisted.push(snapshot),
    reviewDelivery,
    now: () => AUTHORIZED_AT,
  });
  return { dataDir, workspace, baseCommit, store, persisted, authorize: service.authorize };
}

function removeHarness(harness: AuthorizationHarness): void {
  fs.rmSync(harness.dataDir, { recursive: true, force: true });
}

function readAuthorizationAudit(dataDir: string) {
  const file = path.join(dataDir, 'task-artifacts', TASK_ID, 'path-authorizations.jsonl');
  return fs.readFileSync(file, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
}

describe('G2 补授权复验通道', () => {
  it('增补覆盖原违例后，在同一工作区复跑全部验证并让 G2 转 passed，审计留痕', async () => {
    const changed = 'src/app/__tests__/helpers/fixture.ts';
    const harness = await makeHarness(['src/app/services'], [changed]);
    try {
      const outcome = await harness.authorize({
        taskId: TASK_ID,
        allowedPaths: [' src/app/__tests__/helpers/ '],
        reason: 'SPEC 漏授权共享测试夹具',
        by: DRIVER,
      });

      expect(outcome).toMatchObject({
        ok: true,
        taskId: TASK_ID,
        taskStatus: 'failed',
        addedPaths: ['src/app/__tests__/helpers'],
        allowedPaths: ['src/app/services', 'src/app/__tests__/helpers'],
        forbiddenPaths: ['src/app/__tests__/helpers/blocked.ts'],
        at: AUTHORIZED_AT,
        workspace: {
          path: harness.workspace,
          branch: 'stratix/task_g2_authorize',
          baseCommit: harness.baseCommit,
        },
        g2: { status: 'passed', failureCode: null, violations: [] },
      });
      expect(harness.store.getState().tasks?.[0]).toMatchObject({
        status: 'failed',
        workspace: {
          delivery: {
            allowedPaths: ['src/app/services', 'src/app/__tests__/helpers'],
            forbiddenPaths: ['src/app/__tests__/helpers/blocked.ts'],
          },
        },
      });
      expect(harness.persisted).toHaveLength(1);
      const registry = await readTaskWorkspaceRegistry(harness.dataDir);
      expect(registry[0].deliveryAudit).toMatchObject({
        status: 'passed',
        failureCode: null,
        changes: [changed],
        writeScope: { status: 'passed', violations: [] },
      });
      const verification = registry[0].deliveryAudit?.verification ?? [];
      expect(contractVerification(verification)).toMatchObject([
        { command: 'node -e "process.exit(0)"', exitCode: 0, timedOut: false },
      ]);
      expectBuiltinWhitespace(verification);
      expect(readAuthorizationAudit(harness.dataDir)).toEqual([expect.objectContaining({
        version: 1,
        taskId: TASK_ID,
        at: AUTHORIZED_AT,
        by: DRIVER,
        reason: 'SPEC 漏授权共享测试夹具',
        addedPaths: ['src/app/__tests__/helpers'],
        previousG2: expect.objectContaining({ status: 'failed', failureCode: 'write_scope_violation' }),
        g2: expect.objectContaining({ status: 'passed', failureCode: null, violations: [] }),
      })]);
    } finally {
      removeHarness(harness);
    }
  });

  it('增补清单外的违例仍 failed，任务相位与 forbiddenPaths 不变', async () => {
    const covered = 'src/app/__tests__/helpers/fixture.ts';
    const outside = 'src/stratix-gateway/boot.ts';
    const harness = await makeHarness(['src/app/services'], [covered, outside]);
    try {
      const outcome = await harness.authorize({
        taskId: TASK_ID,
        allowedPaths: ['src/app/__tests__/helpers'],
        reason: '只补共享夹具，不放宽其它路径',
        by: DRIVER,
      });

      expect(outcome).toMatchObject({
        ok: true,
        taskStatus: 'failed',
        g2: {
          status: 'failed',
          failureCode: 'write_scope_violation',
          violations: [outside],
        },
      });
      const registry = await readTaskWorkspaceRegistry(harness.dataDir);
      expect(registry[0].deliveryAudit).toMatchObject({
        status: 'failed',
        failureCode: 'write_scope_violation',
        changes: [covered, outside],
        writeScope: { status: 'failed', violations: [outside] },
      });
      expect(harness.store.getState().tasks?.[0].status).toBe('failed');
      expect(harness.store.getState().tasks?.[0].workspace?.delivery?.forbiddenPaths)
        .toEqual(['src/app/__tests__/helpers/blocked.ts']);
      expect(readAuthorizationAudit(harness.dataDir)[0].g2)
        .toMatchObject({ status: 'failed', violations: [outside] });
    } finally {
      removeHarness(harness);
    }
  });

  it('running 任务只增量更新合同；尚无交付审计时不伪造 G2 结果', async () => {
    const harness = await makeHarness(['src/app'], [], 'running', false);
    try {
      const outcome = await harness.authorize({
        taskId: TASK_ID,
        allowedPaths: ['src/app/__tests__/helpers', 'src/app'],
        reason: '运行中补齐后续允许路径',
        by: DRIVER,
      });
      expect(outcome).toMatchObject({
        ok: true,
        taskStatus: 'running',
        addedPaths: ['src/app/__tests__/helpers'],
        allowedPaths: ['src/app', 'src/app/__tests__/helpers'],
        g2: null,
      });
      expect(readAuthorizationAudit(harness.dataDir)[0])
        .toMatchObject({ previousG2: null, g2: null });
    } finally {
      removeHarness(harness);
    }
  });
});

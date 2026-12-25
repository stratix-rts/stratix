/**
 * 文件职责：交付审计对「合同外路径」的**显式判定**落地面单测
 * （src/app/services/task-delivery-node.ts · mission_1798204962797_43 R1）。
 *
 * 钉住四条验收口径（端到端走 G2 交付审计，不只测纯函数）：
 *   ① 合同外路径显式判越界（对照案例 task_1798201245503_33 的 `scripts/tests/…` 形态）：
 *      既有拒收行为逐字保持，且回执里带一条**带理由的判定**；
 *   ② 合同外路径显式放行留痕（task_1798201285815_37 的 `task-execution.ts` 形态）：
 *      此前这一格是「无声混过」⇒ 现在回执里有结论 + 放行理由；
 *   ③ 合同内路径零变化：干净树不写判定键（审计形状不变）；
 *   ④ 回执（含落盘的审计 JSON）含判定结果键。
 *
 * 夹具说明：生效 allowedPaths 里那几条「组合根接线缺省白名单」条目是**派单面自动并进来**的
 * （src/stratix-gateway/mcp/tools/task.ts · pull.ts 调 deriveDefaultWiringScopePaths）——
 * 本测试直接把这层并入效果写进夹具，复刻 task_1798201285815_37 的真实生效合同形态。
 */

import { execFileSync } from 'child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'fs/promises';
import os from 'os';
import path from 'path';

import { createNodeTaskArtifactRescue } from '../services/task-artifact-rescue-node';
import { createNodeTaskWorkspaceLifecycle } from '../services/task-workspace-lifecycle-node';
import type { TaskWorkspaceLease } from '../services/task-workspace-lifecycle';

const temps: string[] = [];

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' }).trim();
}

function nodeCommand(code: string): string {
  return `${JSON.stringify(process.execPath)} -e ${JSON.stringify(code)}`;
}

const PASSING_COMMANDS = [
  nodeCommand("console.log('clean first')"),
  nodeCommand("console.log('clean last')"),
];

async function temp(prefix: string): Promise<string> {
  const directory = await mkdtemp(path.join(os.tmpdir(), prefix));
  temps.push(directory);
  return directory;
}

interface Fixture {
  readonly taskId: string;
  readonly lease: TaskWorkspaceLease;
}

async function makeFixture(
  taskId: string,
  allowedPaths: readonly string[],
): Promise<Fixture> {
  const repo = await temp('stratix-scope-decision-repo-');
  const dataDir = await temp('stratix-scope-decision-data-');
  git(repo, 'init', '-b', 'main');
  git(repo, 'config', 'user.email', 'scope-decision@example.invalid');
  git(repo, 'config', 'user.name', 'Scope Decision Test');
  await writeFile(path.join(repo, 'allowed.txt'), 'base\n', 'utf8');
  git(repo, 'add', 'allowed.txt');
  git(repo, 'commit', '-m', 'base');
  const lifecycle = createNodeTaskWorkspaceLifecycle({
    dataDir,
    rescueTaskArtifacts: createNodeTaskArtifactRescue({ dataDir }),
  });
  const lease = await lifecycle.prepare({
    taskId,
    sourceCwd: repo,
    workspace: {
      branch: `stratix/${taskId}`,
      retain: true,
      delivery: {
        allowedPaths: [...allowedPaths],
        forbiddenPaths: [],
        verificationCommands: PASSING_COMMANDS,
      },
    },
  });
  return { taskId, lease };
}

afterEach(async () => {
  await Promise.all(temps.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

test('① 合同外路径显式判越界：既有拒收行为逐字保持，回执另给一条带理由的判定', async () => {
  // 对照案例形态（task_1798201245503_33）：worker 写了合同外的 scripts/tests/…（已提交腿）。
  const fixture = await makeFixture('task_scope_decision_violation', ['allowed.txt']);
  await writeFile(path.join(fixture.lease.cwd, 'allowed.txt'), 'allowed change\n', 'utf8');
  await mkdir(path.join(fixture.lease.cwd, 'scripts', 'tests'), { recursive: true });
  await writeFile(
    path.join(fixture.lease.cwd, 'scripts', 'tests', 'test_negative_prohibition.py'),
    'out of scope\n',
    'utf8',
  );
  git(fixture.lease.cwd, 'add', '-A');
  git(fixture.lease.cwd, 'commit', '-m', 'worker delivery');

  const review = await fixture.lease.reviewDelivery();
  // 既有拒收口径逐字不变（不改完成判定语义、不新增拦截面）。
  expect(review).toMatchObject({
    status: 'failed',
    failureCode: 'write_scope_violation',
    audit: {
      writeScope: { status: 'failed', violations: ['scripts/tests/test_negative_prohibition.py'] },
    },
  });
  // 显式判定：灰区路径有结论 + 依据 + 理由（此前只有 violations 一处结论）。
  expect(review!.audit).toMatchObject({
    writeScopeDecisions: [
      {
        path: 'scripts/tests/test_negative_prohibition.py',
        verdict: 'rejected',
        basis: 'out_of_contract',
        reason: expect.stringContaining('合同外路径'),
      },
    ],
  });
  // 归因键仍按 _26 R2 先例（确有越界才写键，纯留痕）。
  expect(review!.audit).toMatchObject({
    writeScopeAttribution: {
      violations: ['scripts/tests/test_negative_prohibition.py'],
      relatedVerificationCommands: PASSING_COMMANDS,
    },
  });
});

test('② 合同外路径显式放行留痕：缺省接线白名单覆盖的路径在回执里有结论（不再无声混过）', async () => {
  // task_1798201285815_37 形态：task-execution.ts 由派单面自动并进生效 allowedPaths
  // （组合根接线缺省白名单）⇒ 此前审计「静默通过」、回执里查不到任何结论。
  const fixture = await makeFixture('task_scope_decision_allowed', [
    'allowed.txt',
    'src/stratix-gateway/service/task-execution.ts',
  ]);
  await writeFile(path.join(fixture.lease.cwd, 'allowed.txt'), 'allowed change\n', 'utf8');
  await mkdir(path.join(fixture.lease.cwd, 'src', 'stratix-gateway', 'service'), { recursive: true });
  await writeFile(
    path.join(fixture.lease.cwd, 'src', 'stratix-gateway', 'service', 'task-execution.ts'),
    '// wiring\n',
    'utf8',
  );
  git(fixture.lease.cwd, 'add', '-A');
  git(fixture.lease.cwd, 'commit', '-m', 'worker delivery');

  const review = await fixture.lease.reviewDelivery();
  // 放行行为逐字不变（既有效力照旧放行，不新增拦截面）。
  expect(review).toMatchObject({ status: 'passed', failureCode: null });
  // 但现在有结论：显式放行 + 放行理由（静默 ⇒ 有结论）。
  expect(review!.audit).toMatchObject({
    writeScopeDecisions: [
      {
        path: 'src/stratix-gateway/service/task-execution.ts',
        verdict: 'allowed',
        basis: 'default_wiring_scope',
        reason: expect.stringContaining('组合根接线缺省白名单'),
      },
    ],
  });
  // 干净交付仍不写越界归因键（形状不变纪律，_26 R2 先例）。
  expect(review!.audit).not.toHaveProperty('writeScopeAttribution');
});

test('③ 合同内路径零变化：干净树不写判定键（审计形状不变）', async () => {
  const fixture = await makeFixture('task_scope_decision_clean', ['allowed.txt']);
  await writeFile(path.join(fixture.lease.cwd, 'allowed.txt'), 'clean compliant change\n', 'utf8');
  git(fixture.lease.cwd, 'add', 'allowed.txt');
  git(fixture.lease.cwd, 'commit', '-m', 'compliant delivery');

  const review = await fixture.lease.reviewDelivery();
  expect(review).toMatchObject({ status: 'passed', failureCode: null });
  expect(review!.audit).not.toHaveProperty('writeScopeDecisions');
  // 审计键清单逐字不变（干净树形状不变纪律）。
  expect(Object.keys(review!.audit)).toEqual([
    'version', 'taskId', 'status', 'failureCode', 'baseCommit', 'headCommit', 'changes',
    'verificationCommands', 'verification', 'writeScope', 'auditPath', 'startedAt', 'endedAt',
  ]);
});

test('④ 回执含判定结果键：落盘的审计 JSON 里带着结论与理由', async () => {
  const fixture = await makeFixture('task_scope_decision_receipt', ['allowed.txt']);
  await writeFile(path.join(fixture.lease.cwd, 'allowed.txt'), 'allowed change\n', 'utf8');
  await mkdir(path.join(fixture.lease.cwd, 'scripts', 'tests'), { recursive: true });
  await writeFile(path.join(fixture.lease.cwd, 'scripts', 'tests', 'probe.py'), 'probe\n', 'utf8');
  git(fixture.lease.cwd, 'add', '-A');
  git(fixture.lease.cwd, 'commit', '-m', 'worker delivery');

  const review = await fixture.lease.reviewDelivery();
  const persisted = JSON.parse(await readFile(review!.auditPath, 'utf8')) as {
    writeScopeDecisions?: readonly { path: string; verdict: string; basis: string; reason: string }[];
  };
  expect(persisted.writeScopeDecisions).toEqual([
    {
      path: 'scripts/tests/probe.py',
      verdict: 'rejected',
      basis: 'out_of_contract',
      reason: expect.stringContaining('合同外路径'),
    },
  ]);
});

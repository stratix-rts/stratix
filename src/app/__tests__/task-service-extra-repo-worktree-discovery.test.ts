/**
 * 单测：**按合同声明的验收工作位发现附加仓 linked worktree 交付**（@since task_1798317732446_1）。
 *
 * 为什么有这个函数（mission_1798297965352_38 真机取证）：worker 按任务要求在 world 仓里新建 linked worktree
 *   `worktrees/r2-types-baseline` 提交 0f9eac3；world **主检出** HEAD 纹丝不动（一直在基点 0a46fe1c）
 *   ⇒ 附加仓审计 scanExtraRwRepo 只看主检出 `rev-parse HEAD` ⇒ 交付审计 `extraRwChanges` 记成
 *   「基点 → 基点，无提交」⇒ 守门装好了也没有事实可拦。合同 verificationCommands 里的 `cd <worktree>` 是
 *   父会话自己写进合同的工作位 ⇒ 按它去找不是猜。
 *
 * 两层：
 *   A. 假 runGit（钉口径的每个分叉）：发现 / 非仓 / 同主检出 / 基点不是祖先 / 判不了 / 无新提交 / 审计已记 / cd 抠取规则；
 *   B. **真 git**（复现 mission_38 的精确形状）：主检出停在基点 + linked worktree 上提交 ⇒ 发现；
 *      审计那条是失明的（基点 → 基点）；并回前判据越线、并回后 ok（真探针）。
 */

import { execFileSync } from 'child_process';
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';

import {
  evaluateMissionExtraRepoLineage,
  extraRepoDeliveryOf,
  type ExtraRepoLineageProbeResult,
} from '@stratix-rts/task-engine';
import type { TaskDeliveryExtraRwChange } from '../services/task-delivery';
import {
  createGitExtraRepoDeliveryLineageProbe,
  discoverContractDeclaredExtraRepoDeliveries,
  extractContractCdTargets,
  type DeliveryLineageGitResult,
} from '../services/task-service';

const BASE = '0a46fe1cd8fd4f4f95c8d44a7c670a2e35103768';
const DELIVERED = '0f9eac3bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const WORLD = '/home/hotjp/Work/stratix-world';
const WORKTREE = `${WORLD}/worktrees/r2-types-baseline`;

/** mission_38 审计里那条**失明的**差量条目：主检出 HEAD 没动 ⇒ 基点 → 基点。 */
function blindAuditEntry(): TaskDeliveryExtraRwChange {
  return {
    repo: WORLD,
    headCommitFrom: BASE,
    headCommitTo: BASE,
    committedPaths: [],
    dirtyPaths: [],
    known: true,
    attributable: true,
  };
}

/** mission_38 合同里的验收命令（逐字形状：bash -lc "…; cd <worktree> && …"）。 */
const CONTRACT_COMMAND =
  'bash -lc "set -o pipefail; cd /home/hotjp/Work/stratix-world/worktrees/r2-types-baseline && env PATH=\\"$(mise where node@23.11.1)/bin:$PATH\\" npx jest src/hud/__tests__/task-board-real-data.test.ts --silent 2>&1 | tail -5"';

type GitKey = string;
const key = (cwd: string, args: readonly string[]): GitKey => `${cwd}|${args.join(' ')}`;

/** 假 runGit：按 (cwd|args) 查表；查不到 = 128（git 不认）。 */
function fakeGit(table: Readonly<Record<GitKey, DeliveryLineageGitResult>>) {
  const calls: { cwd: string; args: readonly string[] }[] = [];
  const runGit = (args: readonly string[], cwd: string): DeliveryLineageGitResult => {
    calls.push({ cwd, args });
    return table[key(cwd, args)] ?? { status: 128, stderr: 'fatal: not a git repository' };
  };
  return { runGit, calls };
}

function worldTable(overrides: Readonly<Record<GitKey, DeliveryLineageGitResult>> = {}): Record<GitKey, DeliveryLineageGitResult> {
  return {
    [key(WORKTREE, ['rev-parse', '--show-toplevel'])]: { status: 0, stderr: '', stdout: `${WORKTREE}\n` },
    // linked worktree 的 git-common-dir 是绝对路径；主检出的是相对的 `.git` —— 两种形态都要归一到同一个仓。
    [key(WORKTREE, ['rev-parse', '--git-common-dir'])]: { status: 0, stderr: '', stdout: `${WORLD}/.git\n` },
    [key(WORLD, ['rev-parse', '--git-common-dir'])]: { status: 0, stderr: '', stdout: '.git\n' },
    [key(WORLD, ['rev-parse', '--show-toplevel'])]: { status: 0, stderr: '', stdout: `${WORLD}\n` },
    [key(WORKTREE, ['rev-parse', 'HEAD'])]: { status: 0, stderr: '', stdout: `${DELIVERED}\n` },
    [key(WORKTREE, ['merge-base', '--is-ancestor', BASE, DELIVERED])]: { status: 0, stderr: '' },
    [key(WORKTREE, ['diff', '--name-only', '--no-renames', `${BASE}..${DELIVERED}`])]: {
      status: 0,
      stderr: '',
      stdout: 'package-lock.json\npackage.json\n',
    },
    ...overrides,
  };
}

function discover(
  table: Record<GitKey, DeliveryLineageGitResult>,
  extraRwChanges: readonly TaskDeliveryExtraRwChange[] = [blindAuditEntry()],
  commands: readonly string[] = [CONTRACT_COMMAND],
) {
  const git = fakeGit(table);
  const result = discoverContractDeclaredExtraRepoDeliveries({
    taskId: 'task_1798298000718_31',
    verificationCommands: commands,
    extraRwChanges,
    runGit: git.runGit,
  });
  return { ...result, calls: git.calls };
}

describe('extractContractCdTargets · 抠合同里的 cd 目标', () => {
  it('mission_38 的验收命令逐字形状 ⇒ 抠出 world worktree 路径（外层 bash -lc 引号与内层转义不干扰）', () => {
    expect(extractContractCdTargets([CONTRACT_COMMAND])).toEqual([WORKTREE]);
  });

  it('单双引号 / 多条命令 / 去重 / 尾斜杠归一', () => {
    expect(extractContractCdTargets([
      `cd "${WORKTREE}/" && true`,
      "cd '/opt/x y/wt' ; true",
      `cd ${WORKTREE} && true`,
    ])).toEqual([WORKTREE, '/opt/x y/wt']);
  });

  it('不展开 $VAR / ~ / 相对路径（抠不出来 = 没声明，不猜）', () => {
    expect(extractContractCdTargets([
      'cd $HOME/work/x && true',
      'cd ~/work/x && true',
      'cd ../world && true',
      'echo cd /not/a/cd',
    ])).toEqual([]);
  });

  // @since task_1798324586347_6：多行 / 复合形态（旧正则无 `m` 标志、不认 `then` ⇒ 少授权 = worker 合法 cd 被判合同外）。
  it('多行验收命令：cd 在第二行及以后（裸换行 / 缩进）⇒ 抠出', () => {
    expect(extractContractCdTargets([
      `set -o pipefail\ncd ${WORKTREE} && npm run typecheck`,
      `set -e\nnpm ci\n  cd ${WORLD}/worktrees/wt2\nnpx jest --silent`,
    ])).toEqual([WORKTREE, `${WORLD}/worktrees/wt2`]);
  });

  it('复合形态：then cd / do cd（保留字在命令位）⇒ 抠出', () => {
    expect(extractContractCdTargets([
      `if [ -d src ]; then cd ${WORKTREE}; fi`,
      `for f in a b; do cd ${WORLD}/worktrees/wt2; done`,
    ])).toEqual([WORKTREE, `${WORLD}/worktrees/wt2`]);
  });

  it('复合形态：&& cd / ; cd 既有已认 ⇒ 钉死（单行形状提取结果不变）', () => {
    expect(extractContractCdTargets([`true && cd ${WORKTREE}`])).toEqual([WORKTREE]);
    expect(extractContractCdTargets([`true; cd ${WORKTREE}`])).toEqual([WORKTREE]);
  });

  it('不误报：续行里的 echo cd / 注释行 / 引号里的 then cd 都不是命令位 ⇒ 不抠', () => {
    expect(extractContractCdTargets([
      `echo ok\n  echo cd /not/a/cd`,
      `# cd /commented/out\ntrue`,
      `echo "then cd /x/in/string"`,
    ])).toEqual([]);
  });
});

describe('discoverContractDeclaredExtraRepoDeliveries · 假 runGit 钉口径', () => {
  it('主检出失明 + 合同工作位上有新提交 ⇒ 发现一条（基点 / 交付头 / 提交面 / 来源逐字段）', () => {
    const found = discover(worldTable());
    expect(found.skipped).toEqual([]);
    expect(found.deliveries).toEqual([{
      taskId: 'task_1798298000718_31',
      repo: WORLD,
      headCommitFrom: BASE,
      headCommitTo: DELIVERED,
      committedPaths: ['package-lock.json', 'package.json'],
      known: true,
      attributable: true,
      detail: `合同验收命令声明的工作位 ${WORKTREE}`,
    }]);
  });

  it('审计没有附加仓条目（合同没声明附加仓）⇒ 不发现、不跑 git', () => {
    const found = discover(worldTable(), []);
    expect(found.deliveries).toEqual([]);
    expect(found.calls).toEqual([]);
  });

  it('验收命令里没有 cd 目标 ⇒ 不发现、不跑 git', () => {
    const found = discover(worldTable(), [blindAuditEntry()], ['npm test']);
    expect(found.deliveries).toEqual([]);
    expect(found.calls).toEqual([]);
  });

  it('cd 目标不是 git 仓 ⇒ 留痕跳过，不发现', () => {
    const found = discover({});
    expect(found.deliveries).toEqual([]);
    expect(found.skipped).toHaveLength(1);
    expect(found.skipped[0]).toContain('不是 git 仓');
  });

  it('cd 目标就是附加仓主检出自己（审计已覆盖）⇒ 不重复记', () => {
    const table: Record<GitKey, DeliveryLineageGitResult> = {
      [key(WORLD, ['rev-parse', '--show-toplevel'])]: { status: 0, stderr: '', stdout: `${WORLD}\n` },
      [key(WORLD, ['rev-parse', '--git-common-dir'])]: { status: 0, stderr: '', stdout: '.git\n' },
    };
    const found = discover(table, [blindAuditEntry()], [`cd ${WORLD} && npm test`]);
    expect(found.deliveries).toEqual([]);
    expect(found.skipped).toEqual([]);
  });

  it('cd 目标属于别的仓（git-common-dir 不同）⇒ 与本附加仓无关，不记', () => {
    const OTHER = '/home/hotjp/Work/stratix-sprites';
    const table: Record<GitKey, DeliveryLineageGitResult> = {
      [key(OTHER, ['rev-parse', '--show-toplevel'])]: { status: 0, stderr: '', stdout: `${OTHER}\n` },
      [key(OTHER, ['rev-parse', '--git-common-dir'])]: { status: 0, stderr: '', stdout: `${OTHER}/.git\n` },
      [key(WORLD, ['rev-parse', '--git-common-dir'])]: { status: 0, stderr: '', stdout: '.git\n' },
      [key(WORLD, ['rev-parse', '--show-toplevel'])]: { status: 0, stderr: '', stdout: `${WORLD}\n` },
    };
    const found = discover(table, [blindAuditEntry()], [`cd ${OTHER} && npm test`]);
    expect(found.deliveries).toEqual([]);
    expect(found.skipped).toEqual([]);
  });

  it('worktree 分支不从登记基点长出来（无关旧分支）⇒ 不归属本单，留痕不记', () => {
    const found = discover(worldTable({
      [key(WORKTREE, ['merge-base', '--is-ancestor', BASE, DELIVERED])]: { status: 1, stderr: '' },
    }));
    expect(found.deliveries).toEqual([]);
    expect(found.skipped[0]).toContain('不从登记基点');
  });

  it('血统判不了（git 128）⇒ 留痕不记（不猜）', () => {
    const found = discover(worldTable({
      [key(WORKTREE, ['merge-base', '--is-ancestor', BASE, DELIVERED])]: { status: 128, stderr: 'fatal: bad object' },
    }));
    expect(found.deliveries).toEqual([]);
    expect(found.skipped[0]).toContain('判不了');
  });

  it('worktree HEAD 没动（== 基点）⇒ 没有新提交，不是一条附加仓交付', () => {
    const found = discover(worldTable({
      [key(WORKTREE, ['rev-parse', 'HEAD'])]: { status: 0, stderr: '', stdout: `${BASE}\n` },
    }));
    expect(found.deliveries).toEqual([]);
    expect(found.skipped).toEqual([]);
  });

  it('审计已记下同一个 HEAD ⇒ 不重复（审计那条已够）', () => {
    const seen: TaskDeliveryExtraRwChange = { ...blindAuditEntry(), headCommitTo: DELIVERED, committedPaths: ['package.json'] };
    const found = discover(worldTable(), [seen]);
    expect(found.deliveries).toEqual([]);
    expect(found.skipped).toEqual([]);
  });

  it('runGit 抛错 ⇒ 当判不了处理，函数不炸', () => {
    const result = discoverContractDeclaredExtraRepoDeliveries({
      taskId: 'task_x',
      verificationCommands: [CONTRACT_COMMAND],
      extraRwChanges: [blindAuditEntry()],
      runGit: () => {
        throw new Error('child_process 不可用（渲染层）');
      },
    });
    expect(result.deliveries).toEqual([]);
    expect(result.skipped[0]).toContain('不是 git 仓');
  });
});

// ── B. 真 git：复现 mission_38 的精确形状 ────────────────────────────────────────────

function realGit(args: readonly string[], cwd: string): DeliveryLineageGitResult {
  try {
    const stdout = execFileSync('git', [...args], { cwd, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    return { status: 0, stderr: '', stdout };
  } catch (error) {
    const failure = error as { status?: number; stderr?: string };
    return { status: failure.status ?? null, stderr: failure.stderr ?? '' };
  }
}

async function makeWorldRepo(): Promise<{ dir: string; baseline: string }> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'extra-repo-world-'));
  await realGit(['init', '-q', '-b', 'master'], dir);
  await realGit(['config', 'user.name', 'Stratix'], dir);
  await realGit(['config', 'user.email', 'stratix@localhost'], dir);
  await fs.writeFile(path.join(dir, 'package.json'), '{}\n', 'utf8');
  await realGit(['add', '-A'], dir);
  await realGit(['commit', '-q', '-m', 'baseline'], dir);
  const baseline = (await realGit(['rev-parse', 'HEAD'], dir)).stdout?.trim() ?? '';
  return { dir, baseline };
}

describe('discoverContractDeclaredExtraRepoDeliveries · 真 git 复现 mission_38', () => {
  it('主检出停在基点 + linked worktree 上提交 ⇒ 审计失明、合同工作位发现；并回前越线、并回后 ok（真探针）', async () => {
    const world = await makeWorldRepo();
    try {
      // worker 按任务要求从基点建分支 + linked worktree，在里面提交（主检出 HEAD 不动）。
      const worktree = path.join(world.dir, 'worktrees', 'r2-types-baseline');
      await realGit(['worktree', 'add', '-q', '-b', 'stratix/r2-types-baseline', worktree], world.dir);
      await realGit(['config', 'user.name', 'Stratix'], worktree);
      await realGit(['config', 'user.email', 'stratix@localhost'], worktree);
      await fs.writeFile(path.join(worktree, 'package-lock.json'), '{"lockfileVersion":3}\n', 'utf8');
      await realGit(['add', '-A'], worktree);
      await realGit(['commit', '-q', '-m', 'chore(world): lock sql.js and ws type declarations'], worktree);
      const delivered = (await realGit(['rev-parse', 'HEAD'], worktree)).stdout?.trim() ?? '';
      expect(delivered).not.toBe(world.baseline);
      // 审计口径（主检出 rev-parse HEAD）此时就是失明的：
      expect((await realGit(['rev-parse', 'HEAD'], world.dir)).stdout?.trim()).toBe(world.baseline);

      // ① 发现：审计条目 = 基点 → 基点（失明）；合同验收命令 cd 进 worktree。
      const found = discoverContractDeclaredExtraRepoDeliveries({
        taskId: 'task_1798298000718_31',
        verificationCommands: [`bash -lc "set -o pipefail; cd ${worktree} && npx jest --silent"`],
        extraRwChanges: [{
          repo: world.dir,
          headCommitFrom: world.baseline,
          headCommitTo: world.baseline,
          committedPaths: [],
          dirtyPaths: [],
          known: true,
          attributable: true,
        }],
        runGit: realGit,
      });
      expect(found.skipped).toEqual([]);
      expect(found.deliveries).toHaveLength(1);
      expect(found.deliveries[0].headCommitTo).toBe(delivered);
      expect(found.deliveries[0].headCommitFrom).toBe(world.baseline);
      expect(found.deliveries[0].committedPaths).toEqual(['package-lock.json']);

      // ② 守门：审计那条（无新提交）+ 发现那条 ⇒ 并回前越线，越线点名 world 的提交。
      const probe = createGitExtraRepoDeliveryLineageProbe({ runGit: realGit });
      const deliveries = [
        extraRepoDeliveryOf('task_1798298000718_31', {
          repo: world.dir,
          headCommitFrom: world.baseline,
          headCommitTo: world.baseline,
          committedPaths: [],
          dirtyPaths: [],
          known: true,
          attributable: true,
        }),
        ...found.deliveries,
      ];
      const before = evaluateMissionExtraRepoLineage(deliveries, probe);
      expect(before.ok).toBe(false);
      expect(before.violations.map((item) => item.commit)).toEqual([delivered]);
      expect(before.violations[0].detail).toContain(worktree);

      // ③ 父会话并回（mission_38 里是 029af48）⇒ 同一份证据、同一个探针翻绿。
      await realGit(['merge', '-q', '--no-ff', 'stratix/r2-types-baseline', '-m', `Merge branch 'stratix/r2-types-baseline' (mission_38)`], world.dir);
      const after = evaluateMissionExtraRepoLineage(deliveries, probe);
      expect(after.ok).toBe(true);
      expect(after.violations).toEqual([]);
      expect(after.onMaster.map((item) => item.commit)).toEqual([delivered]);
    } finally {
      await fs.rm(world.dir, { recursive: true, force: true });
    }
  });

  it('主链口径：有 origin/master 认远端（本地 master 领先不算并回），没有远端主链退本地 master', async () => {
    const world = await makeWorldRepo();
    try {
      const worktree = path.join(world.dir, 'worktrees', 'wt');
      await realGit(['worktree', 'add', '-q', '-b', 'stratix/task_x', worktree], world.dir);
      await realGit(['config', 'user.name', 'Stratix'], worktree);
      await realGit(['config', 'user.email', 'stratix@localhost'], worktree);
      await fs.writeFile(path.join(worktree, 'a.txt'), 'a\n', 'utf8');
      await realGit(['add', '-A'], worktree);
      await realGit(['commit', '-q', '-m', 'wip'], worktree);
      const delivered = (await realGit(['rev-parse', 'HEAD'], worktree)).stdout?.trim() ?? '';
      // 本地 master 并回、但没有 origin/master ⇒ 退本地 master ⇒ 判已并回。
      await realGit(['merge', '-q', '--no-ff', 'stratix/task_x'], world.dir);
      expect(createGitExtraRepoDeliveryLineageProbe({ runGit: realGit })(world.dir, delivered)).toBe('ancestor');

      // 造一个 origin/master 指在**并回之前**的提交上：本地 master 已并回、远端还没推 ⇒ 与主仓纪律同宽，不算并回。
      const preMerge = (await realGit(['rev-parse', 'stratix/task_x^'], world.dir)).stdout?.trim() ?? '';
      await realGit(['update-ref', 'refs/remotes/origin/master', preMerge], world.dir);
      expect(createGitExtraRepoDeliveryLineageProbe({ runGit: realGit })(world.dir, delivered)).toBe('off-master');
      // 推上远端（origin/master 追平）⇒ 翻绿。
      await realGit(['update-ref', 'refs/remotes/origin/master', 'master'], world.dir);
      expect(createGitExtraRepoDeliveryLineageProbe({ runGit: realGit })(world.dir, delivered)).toBe('ancestor');
      // 该仓主链引用一个都没有（极端形态）⇒ 判不了（不误杀）。
      await realGit(['update-ref', '-d', 'refs/remotes/origin/master'], world.dir);
      await realGit(['branch', '-m', 'master', 'main'], world.dir);
      const result: ExtraRepoLineageProbeResult = createGitExtraRepoDeliveryLineageProbe({ runGit: realGit })(world.dir, delivered);
      expect(result).toBe('unknown');
      // 不存在的仓 ⇒ 判不了。
      expect(createGitExtraRepoDeliveryLineageProbe({ runGit: realGit })('/nonexistent/repo', delivered)).toBe('unknown');
    } finally {
      await fs.rm(world.dir, { recursive: true, force: true });
    }
  });
});

/**
 * 文件职责：**保留工作区回收配置接线**（`retainedWorkspaceReclaim` → boot 参数）的单测 ——
 *   钉住 `task_1797613105450_7`（回收停摆修复②）的两条契约：
 *     ① **真链路钉**：配置 `honorExplicitRetain: false` ⇒ 判据真的收到 false
 *        （显式 retain 的工作区**被回收** —— 配置不再是真机死代码）；
 *     ② **零变化钉**：缺省（不配置）⇒ boot 一个键都不收 ⇒ 行为与现状逐字一致
 *        （显式 retain 的工作区**不被回收**，跳过原因 = `retain_explicit`）。
 *
 * @since task_1797643767869_3 增补（删支闸配置面 · 既有用例零改动）：`branchSweep.deleteBranches`
 *   + 环境变量 `STRATIX_RECLAIM_BRANCH_SWEEP_DELETE` 的纯函数层钉 —— env 四态 / 显式入参 /
 *   显式赢过 env / 缺省钉（无 branchSweep 键；全无键 ⇒ undefined）。
 *
 * 输入：真 git 仓库 + 真 worktree（临时目录）+ 真登记处 + 真证据目录 —— 不 mock 判据、
 *   不 mock boot、不 mock 登记处：接线钉要盯的是「配置真的送到了判据」这条链路。
 * 输出：断言失败即红。
 */

import { execFile } from 'child_process';
import { promises as fs, readFileSync } from 'fs';
import os from 'os';
import path from 'path';

import ts from 'typescript';

import { ledgerWorkspaceClaimed } from '../../../app/services/workspace-lifecycle-ledger-node';
import {
  readTaskWorkspaceRegistry,
  type TaskWorkspaceRegistryEntry,
} from '../../../app/services/task-workspace-lifecycle-node';
import { createStore } from '../../../core/store';

import { bootStratixService } from '../boot';
import {
  BRANCH_SWEEP_DELETE_ENV_KEY,
  HONOR_EXPLICIT_RETAIN_ENV_KEY,
  parseBooleanEnv,
  resolveRetainedWorkspaceReclaimConfig,
} from '../retained-workspace-reclaim-config';

const NOW = Date.parse('2026-12-16T00:00:00.000Z');
const temps: string[] = [];
let dataDir: string;
let repo: string;

async function tempDir(prefix: string): Promise<string> {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  temps.push(directory);
  return directory;
}

function git(cwd: string, args: readonly string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile('git', [...args], { cwd, encoding: 'utf8' }, (error, stdout) => {
      if (error) reject(error);
      else resolve(stdout.trim());
    });
  });
}

async function makeRepo(): Promise<string> {
  const directory = await tempDir('stratix-reclaim-cfg-repo-');
  await git(directory, ['init', '-q']);
  await git(directory, ['config', 'user.name', 'Reclaim Cfg Test']);
  await git(directory, ['config', 'user.email', 'reclaim-cfg@example.invalid']);
  await fs.writeFile(path.join(directory, 'tracked.txt'), 'base\n', 'utf8');
  await git(directory, ['add', 'tracked.txt']);
  await git(directory, ['commit', '-q', '-m', 'base']);
  return directory;
}

/**
 * 在登记处里放一条**显式保留**（`retainExplicit: true`）的保留态条目（目录已建好：真 worktree）。
 *
 * why 必须是「显式保留」：只有显式保留的条目才会被 `honorExplicitRetain` 这道判据拦住 ——
 *   缺省保留的条目两种口径下都会被回收，钉不出这个开关。
 */
async function seedExplicitRetainedWorkspace(
  taskId: string
): Promise<TaskWorkspaceRegistryEntry> {
  const directory = path.join(dataDir, 'task-workspaces', taskId, 'worktree');
  const branch = `autopilot/${taskId}`;
  await git(repo, ['worktree', 'add', '-q', '-b', branch, directory]);
  const baseCommit = await git(repo, ['rev-parse', 'HEAD']);
  const entry: TaskWorkspaceRegistryEntry = {
    taskId,
    sourceRoot: repo,
    directory,
    branch,
    baseRef: 'HEAD',
    baseCommit,
    retainRequested: true,
    retainExplicit: true,
    state: 'retained',
    createdAt: new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString(),
    endedAt: new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString(),
    outcome: 'completed',
    artifactDirectory: path.join(dataDir, 'task-artifacts', taskId),
  };
  const registry = await readTaskWorkspaceRegistry(dataDir);
  await fs.mkdir(path.join(dataDir, 'task-workspaces'), { recursive: true });
  await fs.writeFile(
    path.join(dataDir, 'task-workspaces', 'registry.json'),
    `${JSON.stringify({ version: 1, tasks: [...registry, entry] }, null, 2)}\n`,
    'utf8',
  );
  await ledgerWorkspaceClaimed(
    dataDir,
    { taskId, path: directory, branch, baseCommit },
    () => undefined,
  );
  return entry;
}

/** 证据落盘（`task-artifacts/<taskId>/` 下有文件）—— 判据认的「先留证后清理」前提。 */
async function seedEvidence(taskId: string, name = 'workspace.diff'): Promise<void> {
  const directory = path.join(dataDir, 'task-artifacts', taskId);
  await fs.mkdir(directory, { recursive: true });
  await fs.writeFile(path.join(directory, name), 'diff --git a/x b/x\n', 'utf8');
}

/** 一个终态任务的 store（boot 的任务事实读口从运行期世界态 + 账本两侧并集读）。 */
function storeWithCompletedTask(taskId: string): ReturnType<typeof createStore> {
  return createStore({
    tasks: [{
      id: taskId,
      characterId: 'ch_cfg',
      prompt: '干活',
      status: 'completed',
      createdAt: NOW - 10_000,
      startedAt: NOW - 9_000,
      endedAt: NOW - 8_000,
      output: '',
    }],
  });
}

beforeEach(async () => {
  dataDir = await tempDir('stratix-reclaim-cfg-data-');
  repo = await makeRepo();
});

afterEach(async () => {
  await Promise.all(
    temps.splice(0).map((directory) => fs.rm(directory, { recursive: true, force: true }))
  );
});

describe('保留工作区回收 · 配置接线（纯函数层）', () => {
  it('缺省（不配置）⇒ 解析结果 undefined ⇒ 组合根一个键都不传（缺省零变化的前半段）', () => {
    expect(resolveRetainedWorkspaceReclaimConfig({ config: undefined, env: {} })).toBeUndefined();
    expect(
      resolveRetainedWorkspaceReclaimConfig({ config: {}, env: {} })
    ).toBeUndefined();
  });

  it('配置 honorExplicitRetain=false ⇒ 解析出 false（显式入参这一路）', () => {
    expect(
      resolveRetainedWorkspaceReclaimConfig({
        config: { honorExplicitRetain: false },
        env: {},
      })
    ).toEqual({ honorExplicitRetain: false });
  });

  it('环境变量后备：STRATIX_RECLAIM_HONOR_EXPLICIT_RETAIN=false ⇒ 解析出 false', () => {
    expect(
      resolveRetainedWorkspaceReclaimConfig({
        config: undefined,
        env: { [HONOR_EXPLICIT_RETAIN_ENV_KEY]: 'false' },
      })
    ).toEqual({ honorExplicitRetain: false });
  });

  it('显式入参优先于环境变量（显式 true + 环境变量 false ⇒ true）', () => {
    expect(
      resolveRetainedWorkspaceReclaimConfig({
        config: { honorExplicitRetain: true },
        env: { [HONOR_EXPLICIT_RETAIN_ENV_KEY]: 'false' },
      })
    ).toEqual({ honorExplicitRetain: true });
  });

  it('认不出来的环境变量值 ⇒ 按「没配置」处理并留一条告警（不猜、不改生产口径）', () => {
    const lines: string[] = [];
    const resolved = resolveRetainedWorkspaceReclaimConfig({
      config: undefined,
      env: { [HONOR_EXPLICIT_RETAIN_ENV_KEY]: 'maybe' },
      logger: (line) => lines.push(line),
    });
    expect(resolved).toBeUndefined();
    expect(lines.join('\n')).toContain(HONOR_EXPLICIT_RETAIN_ENV_KEY);
  });

  it('布尔环境变量解析口径：认得的值给布尔，认不出的 / 空的给 undefined', () => {
    expect(parseBooleanEnv('1')).toBe(true);
    expect(parseBooleanEnv('TRUE')).toBe(true);
    expect(parseBooleanEnv(' off ')).toBe(false);
    expect(parseBooleanEnv('0')).toBe(false);
    expect(parseBooleanEnv('')).toBeUndefined();
    expect(parseBooleanEnv('nope')).toBeUndefined();
    expect(parseBooleanEnv(undefined)).toBeUndefined();
  });

  it('其它子键也照原样带过去（enabled / intervalMs / graceMs / limit / dryRun）', () => {
    expect(
      resolveRetainedWorkspaceReclaimConfig({
        config: {
          enabled: false,
          intervalMs: 0,
          graceMs: 1000,
          limit: 5,
          dryRun: true,
          honorExplicitRetain: false,
        },
        env: {},
      })
    ).toEqual({
      enabled: false,
      intervalMs: 0,
      graceMs: 1000,
      limit: 5,
      dryRun: true,
      honorExplicitRetain: false,
    });
  });
});

describe('保留工作区回收 · 删支闸配置接线（branchSweep.deleteBranches · 纯函数层）', () => {
  it('环境变量四态之一：STRATIX_RECLAIM_BRANCH_SWEEP_DELETE=true ⇒ resolved.branchSweep.deleteBranches === true', () => {
    expect(
      resolveRetainedWorkspaceReclaimConfig({
        config: undefined,
        env: { [BRANCH_SWEEP_DELETE_ENV_KEY]: 'true' },
      })
    ).toEqual({ branchSweep: { deleteBranches: true } });
  });

  it('环境变量四态之二：=false ⇒ resolved.branchSweep.deleteBranches === false（显式关也是配置）', () => {
    expect(
      resolveRetainedWorkspaceReclaimConfig({
        config: undefined,
        env: { [BRANCH_SWEEP_DELETE_ENV_KEY]: 'false' },
      })
    ).toEqual({ branchSweep: { deleteBranches: false } });
  });

  it('环境变量四态之三：= 非法值 ⇒ 无 branchSweep 键（= 没配置）且留一条 [reclaim-config] 告警（不猜）', () => {
    const lines: string[] = [];
    const resolved = resolveRetainedWorkspaceReclaimConfig({
      config: undefined,
      env: { [BRANCH_SWEEP_DELETE_ENV_KEY]: 'maybe' },
      logger: (line) => lines.push(line),
    });
    expect(resolved).toBeUndefined();
    expect(lines.join('\n')).toContain(BRANCH_SWEEP_DELETE_ENV_KEY);
    expect(lines.join('\n')).toContain('[reclaim-config]');
  });

  it('环境变量四态之四：未设 ⇒ 无 branchSweep 键（删支闸缺省关 = 只出清单不删）', () => {
    expect(
      resolveRetainedWorkspaceReclaimConfig({
        config: { honorExplicitRetain: false },
        env: {},
      })
    ).toEqual({ honorExplicitRetain: false });
  });

  it('显式入参 config.branchSweep.deleteBranches=true ⇒ resolved 真收到 true', () => {
    expect(
      resolveRetainedWorkspaceReclaimConfig({
        config: { branchSweep: { deleteBranches: true } },
        env: {},
      })
    ).toEqual({ branchSweep: { deleteBranches: true } });
  });

  it('显式入参 config.branchSweep.deleteBranches=false ⇒ resolved 真收到 false（显式关也是配置）', () => {
    expect(
      resolveRetainedWorkspaceReclaimConfig({
        config: { branchSweep: { deleteBranches: false } },
        env: {},
      })
    ).toEqual({ branchSweep: { deleteBranches: false } });
  });

  it('显式入参与环境变量同时给 ⇒ 显式赢（双向都钉）', () => {
    expect(
      resolveRetainedWorkspaceReclaimConfig({
        config: { branchSweep: { deleteBranches: false } },
        env: { [BRANCH_SWEEP_DELETE_ENV_KEY]: 'true' },
      })
    ).toEqual({ branchSweep: { deleteBranches: false } });
    expect(
      resolveRetainedWorkspaceReclaimConfig({
        config: { branchSweep: { deleteBranches: true } },
        env: { [BRANCH_SWEEP_DELETE_ENV_KEY]: 'false' },
      })
    ).toEqual({ branchSweep: { deleteBranches: true } });
  });

  it('缺省钉：config 与 env 全不设 branchSweep ⇒ 无 branchSweep 键、其余键照旧；全无键 ⇒ undefined（与现状逐字一致）', () => {
    expect(
      resolveRetainedWorkspaceReclaimConfig({
        config: { enabled: false, limit: 5 },
        env: { [HONOR_EXPLICIT_RETAIN_ENV_KEY]: 'false' },
      })
    ).toEqual({ enabled: false, limit: 5, honorExplicitRetain: false });
    expect(
      resolveRetainedWorkspaceReclaimConfig({ config: {}, env: {} })
    ).toBeUndefined();
  });
});

describe('保留工作区回收 · 配置接线（真链路：配置 → boot → 判据 → 回收动作）', () => {
  it('配置 honorExplicitRetain=false ⇒ 判据收到 false ⇒ 显式保留的工作区被回收（接线真的通了）', async () => {
    const taskId = 'task_explicit_kept';
    const entry = await seedExplicitRetainedWorkspace(taskId);
    await seedEvidence(taskId);

    // 配置面 → boot 参数块（这就是组合根接线时走的那条路）。
    const resolved = resolveRetainedWorkspaceReclaimConfig({
      config: { honorExplicitRetain: false },
      env: {},
    });
    expect(resolved).toEqual({ honorExplicitRetain: false });

    const booted = bootStratixService({
      dataDir,
      store: storeWithCompletedTask(taskId),
      detectAgents: false,
      logger: () => undefined,
      // 测试专用覆盖：开机那一轮立即跑（intervalMs: 0）+ 跳过静默期（graceMs: 0）——
      //   产品口径的缺省静默期是 30 分钟，跟本单无关。
      retainedWorkspaceReclaim: { ...(resolved ?? {}), intervalMs: 0, graceMs: 0 },
    });
    try {
      const report = await booted.workspaceReclaim;
      expect(report?.reclaimed).toEqual([expect.objectContaining({ taskId })]);
      // 目录真被删了（判据放行 ⇒ 动作发生）。
      await expect(fs.stat(entry.directory)).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      booted.stop();
    }
  });

  it('缺省（不配置）⇒ boot 走既有缺省 ⇒ 显式保留的工作区不被回收（零变化钉）', async () => {
    const taskId = 'task_explicit_default';
    const entry = await seedExplicitRetainedWorkspace(taskId);
    await seedEvidence(taskId);

    // 缺省：解析结果 undefined ⇒ 组合根**不传** retainedWorkspaceReclaim 这个键。
    const resolved = resolveRetainedWorkspaceReclaimConfig({ config: undefined, env: {} });
    expect(resolved).toBeUndefined();

    const booted = bootStratixService({
      dataDir,
      store: storeWithCompletedTask(taskId),
      detectAgents: false,
      logger: () => undefined,
      // **刻意不传** retainedWorkspaceReclaim ⇒ 与现状逐字一致（真机线上跑的就是这个）。
    });
    try {
      const report = await booted.workspaceReclaim;
      expect(report?.reclaimed).toHaveLength(0);
      expect(report?.skippedByReason.retain_explicit).toBe(1);
      // 目录还在（判据拦住 ⇒ 动作没发生）。
      await expect(fs.stat(entry.directory)).resolves.toBeTruthy();
    } finally {
      booted.stop();
    }
  });
});

describe('保留工作区回收 · 配置接线（组合根接线钉 · 源码级）', () => {
  it('index.ts 组装 boot 参数时真的把 retainedWorkspaceReclaim 传下去了', () => {
    const file = path.join(__dirname, '..', '..', 'index.ts');
    const text = readFileSync(file, 'utf8');
    const source = ts.createSourceFile('index.ts', text, ts.ScriptTarget.Latest, true);

    const bootCallArgs: string[] = [];
    let resolverCalls = 0;
    const visit = (node: ts.Node): void => {
      if (
        ts.isCallExpression(node) &&
        ts.isIdentifier(node.expression) &&
        node.expression.text === 'bootStratixService'
      ) {
        const arg = node.arguments[0];
        if (arg && ts.isObjectLiteralExpression(arg)) {
          for (const prop of arg.properties) {
            if (ts.isPropertyAssignment(prop) || ts.isShorthandPropertyAssignment(prop)) {
              bootCallArgs.push(prop.name.getText(source));
            } else if (ts.isSpreadAssignment(prop)) {
              bootCallArgs.push(prop.expression.getText(source));
            }
          }
        }
      }
      if (
        ts.isCallExpression(node) &&
        ts.isIdentifier(node.expression) &&
        node.expression.text === 'resolveRetainedWorkspaceReclaimConfig'
      ) {
        resolverCalls += 1;
      }
      ts.forEachChild(node, visit);
    };
    visit(source);

    expect(resolverCalls).toBeGreaterThan(0);
    expect(
      bootCallArgs.some((entry) => entry.includes('retainedWorkspaceReclaim'))
    ).toBe(true);
  });

  it('GatewayServiceOptions 暴露了 retainedWorkspaceReclaim 配置键（schema 面）', () => {
    const file = path.join(__dirname, '..', '..', 'index.ts');
    const text = readFileSync(file, 'utf8');
    expect(text).toContain('retainedWorkspaceReclaim?: RetainedWorkspaceReclaimConfig;');
  });
});

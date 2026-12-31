/**
 * 文件职责：**交付读面（未并回清单）与 rescue 血统判定**的 world 线真集成套件
 *   （@since task_1798751677513_7 · R3 续 `_4` WIP）。
 *
 * 钉住三件事（全部**真 git 双仓**，血统探针用生产实现 `createGitDeliveryLineageProbeNode`，
 * 不打桩 git —— 「这个提交在它自己那条线的基线上吗」这件事本身必须真跑一遍）：
 *
 *   1. **未并回清单按每条交付自己的仓根问血统**（`collectUnmergedDeliveries` 的首次判定）：
 *      world 交付的提交在 world 仓里 —— 拿 server 仓问 merge-base ⇒ 提交不可达 ⇒ 探针返 null
 *      ⇒ verdict 先落 unknown ⇒ 清单里**既不算未并回也不算已并回**（只进 unknown 计数）
 *      ⇒ **看板为零的假闭环**（真机形态：World PR#12 已真实合并，两本副本都没列它）。
 *      本用例钉住：world 交付且真未并回 ⇒ 清单**列出来**（verdict=unmerged），unknown 计数为 0。
 *   2. **已在 world 并回的交付不进清单**（同一把尺，判 merged ⇒ 排除）：world 基线已含交付头 ⇒
 *      清单不列它，unknown 计数仍为 0（判得出来，不是判不出来）。
 *   3. **rescue 血统判定按这条交付自己的仓根问**（`judgeFailedRescue`）：failed 交付的交付头
 *      已在 world 基线血统上 ⇒ rescue 打得开（补录已发生的并回）；拿 server 仓问 ⇒ 恒判不出 ⇒
 *      **rescue 永远打不开**（真机形态：World 已真实合并，rescue 仍报「证不出并回」）。
 *
 * why 用真探针 + 真双仓：这三条判据的**要害**就是「血统事实要在哪个仓里问」——
 *   替身探针证明不了「问错仓会怎样」（它对任何仓都给同一个答案）。
 *
 * 夹具纪律：全部在 mkdtemp 临时仓里造，跑完即 `rm -rf`；不碰本仓、不碰真机 world 检出。
 *
 * ── R4 修订（@since task_1798754279188_10）─────────────────────────────
 * 本文件原有两条**直调 handler** 的调用传的是 `{ instance: WORLD_INSTANCE_ID }` ——
 * 那是**派单写面**（stratix_task_assign）的键；**未并回读面**（stratix_unmerged_deliveries）
 * 的 schema 键是 `instance_id`（读面解析 `readScopeInstanceId` ⇒ 只认 `instance_id`，
 * 缺省固定 `wsp_sandbox`）。
 *
 * why 之前是绿的、现在红了（逐字核对过两版代码）：
 *   漂移前读面 `readInstanceId(args, state)` = `instance_id ?? state.activeInstanceId ?? 缺省`
 *     ⇒ `instance` 键**本来就不被认**，但回落项命中了夹具的 `createStore({ activeInstanceId:
 *     WORLD_INSTANCE_ID })` ⇒ 解析成 `wsp_world` ⇒ **借活 store 意外绿**（潜伏缺陷）；
 *   漂移后 master `9594fdfc`（真机事故修复）**有意删掉**读面的 `activeInstanceId` 回落
 *     ⇒ 潜伏缺陷变显性：读面落到缺省沙盒 ⇒ world 交付被副本作用域滤掉 ⇒ 清单空、
 *       unknown 也空（**假零**：既没列出来，也没判不出来）—— 父会话 2027-01-01 那条红。
 *
 * R4 的处置：**只改测试、不碰生产源码**（生产 schema 本来就是 `instance_id`）——
 *   两条调用改成 `{ instance_id: WORLD_INSTANCE_ID }`（**新旧两版读面都认**这个键）；
 *   并**补一条用例**把两把尺的差别钉死（误传写面的 `instance` ⇒ 读面落到缺省沙盒 ⇒
 *   同样的假零；用读面自己的键 ⇒ 同一条交付列得出来）。生产源码零改动 ⇒ 读面行为逐字不变。
 */

import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

import { createGitDeliveryLineageProbeNode } from '../../../../app/services/delivery-lineage-node';
import type { TaskResultEnvelope, TaskResultListFilter, TaskResultService } from '../../../../app/services/task-result';
import { createStore, type CoreStore } from '../../../../core/store';
import { DEFAULT_INSTANCE_ID } from '../../../../core/types';
import type { McpHost, ToolSpec } from '../../types';
import { judgeFailedRescue } from '../orchestration';
import { unmergedDeliveriesTool } from '../governance';

/** world 线的承接副本 id。 */
const WORLD_INSTANCE_ID = 'wsp_world';
/** 交付分支名（两仓**同名** —— 用来钉「同名分支在 server 存在也不许误选」）。 */
const DELIVERY_BRANCH = 'stratix/task_world_1';
/** 这条 world 交付的任务号。 */
const TASK_ID = 'task_world_1';

function git(cwd: string, args: readonly string[]): string {
  return execFileSync('git', [...args], { cwd, encoding: 'utf8' }).trim();
}

/** 造一个真 git 仓（本地配好提交身份）。 */
function initRepo(dir: string): void {
  execFileSync('git', ['init', '-q', '-b', 'master', '.'], { cwd: dir, encoding: 'utf8' });
  git(dir, ['config', 'user.name', 'Stratix Fixture']);
  git(dir, ['config', 'user.email', 'fixture@example.invalid']);
  git(dir, ['config', 'commit.gpgsign', 'false']);
}

interface Fixture {
  readonly root: string;
  readonly server: string;
  readonly world: string;
  readonly dataDir: string;
  /** world 的基点提交（world master 的起点）。 */
  readonly worldBase: string;
  /** world 交付分支的头（交付头提交）。 */
  readonly worldHead: string;
  /** world 的当前基线（`refs/remotes/origin/master`）—— 决定交付算不算已并回。 */
  readonly worldBaseline: string;
}

/**
 * 造双仓 + 登记处：
 *   - server 仓：master 与 world 基点**同 sha**（同内容 / 同作者 / 同日期），且**不含**交付头
 *     ⇒ 拿 server 仓问交付头的血统 ⇒ 提交不可达 ⇒ 探针返 null（判不了）；
 *   - world 仓：master = 基点，交付分支 = 交付头；`refs/remotes/origin/master` 指向
 *     `worldBaseline`（= 基点 ⇒ 真未并回；= 交付头 ⇒ 已并回）。
 */
function makeFixture(options: { readonly worldAlreadyMerged: boolean }): Fixture {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-world-lineage-'));
  const server = path.join(root, 'server');
  const world = path.join(root, 'world');
  const dataDir = path.join(root, 'data');
  fs.mkdirSync(server);
  fs.mkdirSync(world);
  fs.mkdirSync(path.join(dataDir, 'task-workspaces'), { recursive: true });
  initRepo(server);
  initRepo(world);

  const fixed = {
    GIT_AUTHOR_NAME: 'Stratix Fixture',
    GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
    GIT_AUTHOR_DATE: '2026-12-31T00:00:00+00:00',
    GIT_COMMITTER_NAME: 'Stratix Fixture',
    GIT_COMMITTER_EMAIL: 'fixture@example.invalid',
    GIT_COMMITTER_DATE: '2026-12-31T00:00:00+00:00',
  };
  const commit = (repo: string, parent: string | null, file: string, content: string, message: string): string => {
    const index = path.join(repo, '.git', `lineage-idx-${Math.random().toString(36).slice(2)}`);
    const withIndex = (args: readonly string[]): string =>
      execFileSync('git', [...args], {
        cwd: repo,
        encoding: 'utf8',
        env: { ...process.env, ...fixed, GIT_INDEX_FILE: index },
      }).trim();
    try {
      if (parent === null) withIndex(['read-tree', '--empty']);
      else withIndex(['read-tree', parent]);
      const blob = execFileSync('git', ['hash-object', '-w', '--stdin'], {
        cwd: repo,
        encoding: 'utf8',
        input: content,
      }).trim();
      withIndex(['update-index', '--add', '--cacheinfo', '100644', blob, file]);
      const tree = withIndex(['write-tree']);
      return execFileSync(
        'git',
        ['commit-tree', tree, ...(parent === null ? [] : ['-p', parent]), '-m', message],
        { cwd: repo, encoding: 'utf8', env: { ...process.env, ...fixed } },
      ).trim();
    } finally {
      fs.rmSync(index, { force: true });
    }
  };

  // world 的基点与交付头。
  const worldBase = commit(world, null, 'shared.txt', 'shared base\n', 'base');
  const worldHead = commit(world, worldBase, 'shared.txt', 'world delivered\n', 'deliver');
  git(world, ['branch', DELIVERY_BRANCH, worldHead]);
  git(world, ['update-ref', 'refs/heads/master', worldBase]);
  git(world, ['update-ref', 'refs/remotes/origin/master', options.worldAlreadyMerged ? worldHead : worldBase]);
  git(world, ['checkout', '-q', 'master']);

  // server：master = 与 worldBase **同 sha** 的提交（不含交付头 ⇒ 问它判不出）。
  const serverBase = commit(server, null, 'shared.txt', 'shared base\n', 'base');
  if (serverBase !== worldBase) {
    throw new Error(`夹具前提不成立：server 与 world 基点应同 sha（${serverBase} vs ${worldBase}）`);
  }
  git(server, ['update-ref', 'refs/heads/master', serverBase]);
  git(server, ['update-ref', 'refs/remotes/origin/master', serverBase]);
  git(server, ['checkout', '-q', 'master']);

  // 工作区登记处：这条交付的工作区**物化在 world 检出**（sourceRoot = world 仓根）。
  fs.writeFileSync(
    path.join(dataDir, 'task-workspaces', 'registry.json'),
    JSON.stringify([
      {
        taskId: TASK_ID,
        sourceRoot: world,
        directory: path.join(root, 'worktree'),
        branch: DELIVERY_BRANCH,
        baseRef: 'master',
        baseCommit: worldBase,
      },
    ]),
    'utf8',
  );

  return {
    root,
    server,
    world,
    dataDir,
    worldBase,
    worldHead,
    worldBaseline: options.worldAlreadyMerged ? worldHead : worldBase,
  };
}

function delivered(fixture: Fixture, patch: Partial<TaskResultEnvelope> = {}): TaskResultEnvelope {
  return {
    taskId: TASK_ID,
    characterId: 'character-world',
    instanceId: WORLD_INSTANCE_ID,
    driver: null,
    status: 'completed',
    failureCode: null,
    workspace: {
      path: path.join(fixture.root, 'worktree'),
      branch: DELIVERY_BRANCH,
      baseCommit: fixture.worldBase,
      headCommit: fixture.worldHead,
      wipCommit: null,
    },
    changes: { files: [], untracked: [] },
    verification: { command: null, exitCode: null, passed: null, failed: null, skipped: null, logPath: null },
    artifacts: { reportPath: null, rescueDir: null, diffPath: null, sessionLogPath: null },
    dependsOn: [],
    blockedBy: null,
    segments: [],
    timing: { queuedAt: 0, startedAt: 0, completedAt: 1_700_000_000_000, durationMs: 0 },
    goalTitle: 'world 交付',
    ...patch,
  };
}

/**
 * 宿主接线（**与组合根同款**）：血统探针按**仓根**分桶 ——
 *   没给仓根 ⇒ 缺省口径（活跃实例的项目根 = server）；给了 ⇒ 在那份检出里问。
 */
function hostWith(fixture: Fixture, results: readonly TaskResultEnvelope[]): McpHost {
  const store: CoreStore = createStore({ activeInstanceId: WORLD_INSTANCE_ID });
  const taskResults: TaskResultService = {
    get: async (taskId) => results.find((item) => item.taskId === taskId) ?? null,
    list: async (filter: TaskResultListFilter) => {
      const view = filter.view === 'done' ? 'completed' : filter.view === 'failed' ? 'failed' : null;
      const tasks = view
        ? results.filter((item) => item.status === view).slice(0, filter.limit ?? 100)
        : [];
      return { tasks, nextCursor: null };
    },
    wait: async () => null,
  };
  const defaultProbe = createGitDeliveryLineageProbeNode({ cwd: () => fixture.server });
  const probes = new Map<string, (head: string, base: string) => boolean | null>();
  const deliveryLineage = (head: string, base: string, repoRoot?: string | null): boolean | null => {
    const root = typeof repoRoot === 'string' ? repoRoot.trim() : '';
    if (root.length === 0) return defaultProbe(head, base);
    let probe = probes.get(root);
    if (!probe) {
      probe = createGitDeliveryLineageProbeNode({ cwd: () => root });
      probes.set(root, probe);
    }
    return probe(head, base);
  };
  return {
    getWorldState: () => store.getState(),
    dispatchCommand: () => {},
    taskResults,
    deliveryLineage,
    dataDir: fixture.dataDir,
  } as McpHost;
}

interface UnmergedData {
  /** 读面**解析到的副本**（回执回显）—— 缺省沙盒 / 显式 instance_id 两态靠它区分。 */
  readonly instance_id: string;
  readonly items: ReadonlyArray<{ readonly task_id: string; readonly verdict: string }>;
  readonly unmerged_count: number;
  readonly unknown_count: number;
  readonly scanned_count: number;
}

async function callUnmerged(host: McpHost, args: Record<string, unknown>): Promise<UnmergedData> {
  const result = await unmergedDeliveriesTool.handler(args, host);
  const envelope = result.structuredContent as { ok: boolean; data: UnmergedData };
  expect(envelope.ok).toBe(true);
  return envelope.data;
}

describe('交付读面与 rescue · world 线（真双仓集成）', () => {
  let fixture: Fixture;

  afterEach(() => {
    if (fixture) fs.rmSync(fixture.root, { recursive: true, force: true });
  });

  it('world 交付真未并回 ⇒ 清单列出来（verdict=unmerged、unknown 计数为 0）', async () => {
    fixture = makeFixture({ worldAlreadyMerged: false });
    const host = hostWith(fixture, [delivered(fixture)]);
    // 副本键 = 读面 schema 的 `instance_id`（@since task_1798754279188_10 · R4）——
    //   写面（task_assign）用 `instance`，**读面**用 `instance_id`：两把尺不是一把。
    //   误传 `instance` ⇒ 读面按缺省沙盒解析 ⇒ world 交付被副本作用域滤掉 ⇒
    //   清单空、unknown 也空（**假零**：既没列出来、也没判不出来）—— 父会话 2027-01-01 那条红。
    const data = await callUnmerged(host, { instance_id: WORLD_INSTANCE_ID });
    // 读面确实读的是 world 副本（不是缺省沙盒）—— 这条断言专杀「误传 instance 键」那个变异。
    expect(data.instance_id).toBe(WORLD_INSTANCE_ID);
    // 扫到 1 条 ⇒ 列出 1 条 ⇒ 账目自洽（没有条目被静默吞掉：假零的形态是「扫到却不列也不计」）。
    expect(data.scanned_count).toBe(1);
    expect(data.items.map((item) => item.task_id)).toContain(TASK_ID);
    expect(data.unmerged_count).toBe(1);
    // 判得出来 ⇒ 不许落 unknown（落 unknown = 看板为零的假闭环）。
    expect(data.unknown_count).toBe(0);
  });

  it('world 交付已在 world 基线并回 ⇒ 不进清单（判 merged ⇒ 排除），unknown 计数仍为 0', async () => {
    fixture = makeFixture({ worldAlreadyMerged: true });
    const host = hostWith(fixture, [delivered(fixture)]);
    const data = await callUnmerged(host, { instance_id: WORLD_INSTANCE_ID });
    // 「不列它」的理由必须是**判成 merged**，不是**被副本作用域滤掉**——后者会顺带把
    //   unknown 计数也压成 0（同一条假零）。读面回显的副本 id 钉住这一点。
    expect(data.instance_id).toBe(WORLD_INSTANCE_ID);
    // 扫到 1 条、判成 merged、排除出清单 ⇒ 账目自洽（这条被排除是有理由的排除，不是被滤掉）。
    expect(data.scanned_count).toBe(1);
    expect(data.items.map((item) => item.task_id)).not.toContain(TASK_ID);
    expect(data.unmerged_count).toBe(0);
    expect(data.unknown_count).toBe(0);
  });

  it('读面的副本键是 instance_id，不是写面的 instance ⇒ 误传 instance 落到缺省沙盒（假零的成因）', async () => {
    fixture = makeFixture({ worldAlreadyMerged: false });
    const host = hostWith(fixture, [delivered(fixture)]);
    // 派单**写面**（stratix_task_assign）认 `instance`；未并回**读面**
    //   （stratix_unmerged_deliveries）认 `instance_id` —— 两把尺不是一把。
    //   读面 schema 是 `additionalProperties: false` ⇒ 真走 MCP 通道时 `instance` 会被
    //   schema 守门拒（invalid_arguments）；**直调 handler 绕过了那道门** ⇒ 误传的键被
    //   静默忽略、读面按缺省沙盒解析 —— 这正是父会话 2027-01-01 复现的那条红的成因。
    const defaulted = await callUnmerged(host, { instance: WORLD_INSTANCE_ID });
    expect(defaulted.instance_id).toBe(DEFAULT_INSTANCE_ID);
    // ⇒ world 交付被副本作用域滤掉：清单空、unknown 也空（**假零**：没列出来，也没判不出来）。
    //   注意 scanned_count 仍是 1 —— 交付**读到了**，只是落在读不到的那本副本上。
    expect(defaulted.scanned_count).toBe(1);
    expect(defaulted.items.map((item) => item.task_id)).not.toContain(TASK_ID);
    expect(defaulted.unmerged_count).toBe(0);
    expect(defaulted.unknown_count).toBe(0);
    // 对照：同一条交付用**读面自己的键**点名 world 副本 ⇒ 列得出来（同一份夹具、同一把尺）。
    const scoped = await callUnmerged(host, { instance_id: WORLD_INSTANCE_ID });
    expect(scoped.instance_id).toBe(WORLD_INSTANCE_ID);
    expect(scoped.scanned_count).toBe(1);
    expect(scoped.items.map((item) => item.task_id)).toContain(TASK_ID);
    expect(scoped.unmerged_count).toBe(1);
    expect(scoped.unknown_count).toBe(0);
  });

  it('failed 交付的交付头已在 world 基线 ⇒ rescue 打得开（补录已发生的并回）', async () => {
    fixture = makeFixture({ worldAlreadyMerged: true });
    const envelope = delivered(fixture, { status: 'failed', failureCode: 'internal_error' });
    const host = hostWith(fixture, [envelope]);
    const judged = await judgeFailedRescue(host, envelope, TASK_ID);
    expect(judged).not.toBeNull();
    expect(judged?.mergeCommit).toBe(fixture.worldHead);
  });

  it('failed 交付的交付头真未并回 ⇒ rescue 打不开（不补账）', async () => {
    fixture = makeFixture({ worldAlreadyMerged: false });
    const envelope = delivered(fixture, { status: 'failed', failureCode: 'internal_error' });
    const host = hostWith(fixture, [envelope]);
    const judged = await judgeFailedRescue(host, envelope, TASK_ID);
    expect(judged).toBeNull();
  });
});

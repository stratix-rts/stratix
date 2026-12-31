/**
 * 文件职责：`stratix_delivery_merge` 落盘侧 **world 线交付路由** 的真集成套件
 *   （@since task_1798751677513_7 · R3 续 `_4` WIP）。
 *
 * 钉住四件事（全部**真 git 仓**，不打桩 git —— 判据必须真跑一遍）：
 *   1. **普通 merge 落在 world 检出**：world 交付 ⇒ 并回 world 检出，world 的 master 前进；
 *      server 那本**一字不动**（分支 / master / 提交数逐项核对）。
 *   2. **同名分支 + 同 sha 都不许误选**（本套件的核心钉子）：server 仓里**同名**交付分支
 *      指向**另一个**提交，且 server 的 master 含一条与 world 基点**同 sha** 的提交
 *      （两仓各造一遍，固定作者/日期 ⇒ 提交号逐字相同）——
 *      ⇒ 若实现拿 server 集成根并，幂等门会把「同 sha 的基点」判成「已并回」
 *      （回执 already_merged、什么也不并）；正确实现必须真在 world 检出里并出提交。
 *      这就是原 SPEC §5「server 的 deliveryMergeDevCheckout 只对 server 生效，绝不抢 World 路由」
 *      与 §2「不得用另一个仓同 sha 凑过」的可执行形态。
 *   3. **world 检出判不出 ⇒ 结构化拒收**（不回退 server 集成根）：钩子返 null ⇒ failed，
 *      detail 点名「不回退 server 集成根」，且 server 那本**零 git 副作用**。
 *   4. **already_merged 幂等**：真并过一次之后再并一次 ⇒ already_merged、**不产新提交**
 *      （world master 的提交数不变）。
 *
 * 夹具纪律（与 delivery-merge-line-routing.test.ts 同款）：全部在 mkdtemp 临时仓里造，
 *   每个用例跑完即 `rm -rf`；不碰本仓、不碰真机 world 检出、不碰运行实例。
 */

import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

import { createDeliveryMergeNode } from '../delivery-merge-node';

/** 交付分支名（server 与 world 两仓**同名** —— 用来钉「同名分支不许误选」）。 */
const DELIVERY_BRANCH = 'stratix/task_world_1';
/** world 线的承接副本 id（组合根经项目注册表反推目标仓与登记检出时用它）。 */
const WORLD_INSTANCE_ID = 'wsp_world';
/** 固定作者/日期 —— 两仓造出**同一个 sha** 的前提。 */
const FIXED_DATE = '2026-12-31T00:00:00+00:00';

function git(cwd: string, args: readonly string[], env?: Record<string, string>): string {
  return execFileSync('git', [...args], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, ...(env ?? {}) },
  }).trim();
}

/** 在 parent 上造一个提交（临时索引 + hash-object + commit-tree，不动工作区）。 */
function makeCommit(
  repo: string,
  parent: string | null,
  file: string,
  content: string,
  message: string,
): string {
  const index = path.join(repo, '.git', `world-idx-${Math.random().toString(36).slice(2)}`);
  const withIndex = (args: readonly string[]): string =>
    execFileSync('git', [...args], {
      cwd: repo,
      encoding: 'utf8',
      env: { ...process.env, GIT_INDEX_FILE: index },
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
    return execFileSync('git', ['commit-tree', tree, ...(parent === null ? [] : ['-p', parent]), '-m', message], {
      cwd: repo,
      encoding: 'utf8',
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: 'Stratix Fixture',
        GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
        GIT_AUTHOR_DATE: FIXED_DATE,
        GIT_COMMITTER_NAME: 'Stratix Fixture',
        GIT_COMMITTER_EMAIL: 'fixture@example.invalid',
        GIT_COMMITTER_DATE: FIXED_DATE,
      },
    }).trim();
  } finally {
    fs.rmSync(index, { force: true });
  }
}

/** 造一个真 git 仓（本地配好提交身份 —— 合并节点跑的是裸 `git merge`，不许靠全局身份）。 */
function initRepo(dir: string): void {
  execFileSync('git', ['init', '-q', '-b', 'master', '.'], { cwd: dir, encoding: 'utf8' });
  git(dir, ['config', 'user.name', 'Stratix Fixture']);
  git(dir, ['config', 'user.email', 'fixture@example.invalid']);
  git(dir, ['config', 'commit.gpgsign', 'false']);
}

interface Fixture {
  readonly server: string;
  readonly world: string;
  /** world 的基点提交（world master 的起点）。 */
  readonly worldBase: string;
  /** world 交付分支的头（= 交付头提交）。 */
  readonly worldHead: string;
  /** server master 的头（= 与 worldBase **同 sha** 的那条提交）。 */
  readonly serverBase: string;
  /** server 里**同名**交付分支的头（内容不同 —— 误选它就会并错东西）。 */
  readonly serverImpostor: string;
  /** world 仓里一条**不在 master 血统上**的提交（内容也不同）——
   *  用来给「登记头 ↔ 分支 tip 不一致」那条用例当登记头（它既不同树、又不同 tip）。 */
  readonly worldOther: string;
}

function makeFixture(): Fixture {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-world-line-'));
  const server = path.join(base, 'server');
  const world = path.join(base, 'world');
  fs.mkdirSync(server);
  fs.mkdirSync(world);
  initRepo(server);
  initRepo(world);

  // world 的基点（root commit）。
  const worldBase = makeCommit(world, null, 'shared.txt', 'shared base\n', 'base');
  // server 的 master 头：**与 worldBase 同 sha**（同样内容 / 同样作者 / 同样日期 ⇒ 同提交号）。
  const serverBase = makeCommit(server, null, 'shared.txt', 'shared base\n', 'base');
  if (serverBase !== worldBase) {
    throw new Error(`夹具前提不成立：两仓基点应同 sha（server=${serverBase} world=${worldBase}）`);
  }

  // world 的交付分支（内容 = world 那份）。
  const worldHead = makeCommit(world, worldBase, 'shared.txt', 'world delivered\n', 'deliver');
  git(world, ['branch', DELIVERY_BRANCH, worldHead]);
  // server 里的**同名**分支（内容 = server 那份 —— 误选它就会把错东西并进主线）。
  const serverImpostor = makeCommit(server, serverBase, 'shared.txt', 'server impostor\n', 'deliver');
  git(server, ['branch', DELIVERY_BRANCH, serverImpostor]);
  // world 里一条**不在 master 血统上**的旁支提交（内容也不同）。
  const worldOther = makeCommit(world, worldBase, 'other.txt', 'other\n', 'other');
  git(server, ['update-ref', 'refs/heads/master', serverBase]);
  git(world, ['update-ref', 'refs/heads/master', worldBase]);
  git(world, ['checkout', '-q', 'master']);
  git(server, ['checkout', '-q', 'master']);

  return { server, world, worldBase, worldHead, serverBase, serverImpostor, worldOther };
}

function cleanup(fixture: Fixture): void {
  fs.rmSync(path.dirname(fixture.server), { recursive: true, force: true });
}

/** 仓的提交数（判「有没有多产提交」）。 */
function commitCount(repo: string): number {
  return Number(git(repo, ['rev-list', '--count', 'HEAD']));
}

/** 仓 master 的头提交。 */
function headOf(repo: string): string {
  return git(repo, ['rev-parse', 'HEAD']);
}

describe('stratix_delivery_merge 落盘侧 · world 线交付路由（真双仓集成）', () => {
  let fixture: Fixture;

  beforeEach(() => {
    fixture = makeFixture();
  });

  afterEach(() => {
    cleanup(fixture);
  });

  const worldNode = () =>
    createDeliveryMergeNode({
      // 组合根口径：server 集成根 = 主仓；world 检出 = 承接 instance 经注册表反推的那份。
      cwd: fixture.server,
      worldCwdFor: (input) => (input.instanceId === WORLD_INSTANCE_ID ? fixture.world : null),
      declaredTargetRepo: (input) => (input.instanceId === WORLD_INSTANCE_ID ? 'world' : null),
    });

  it('world 交付 ⇒ 并回 world 检出；server 那本一字不动（同名分支 / 同 sha 都不许误选）', async () => {
    const serverHeadBefore = headOf(fixture.server);
    const serverCommitsBefore = commitCount(fixture.server);
    const serverBranchBefore = git(fixture.server, ['rev-parse', DELIVERY_BRANCH]);
    const worldCommitsBefore = commitCount(fixture.world);

    const receipt = await worldNode().merge({
      branch: DELIVERY_BRANCH,
      baseCommit: fixture.worldBase,
      headCommit: fixture.worldHead,
      instanceId: WORLD_INSTANCE_ID,
    });

    expect(receipt.outcome).toBe('merged');
    expect(receipt.mergeCommit).toBeTruthy();
    // 并回落点 = world 检出（回执 scene 点名真实仓路径）。
    expect(receipt.scene).toBe(fixture.world);

    // world 的 master 真前进（多了一条 no-ff 合并提交）。
    expect(commitCount(fixture.world)).toBe(worldCommitsBefore + 2);
    expect(git(fixture.world, ['show', 'HEAD:shared.txt'])).toBe('world delivered');

    // server 那本：一字不动（master / 提交数 / 同名分支的头全都没变）。
    expect(headOf(fixture.server)).toBe(serverHeadBefore);
    expect(commitCount(fixture.server)).toBe(serverCommitsBefore);
    expect(git(fixture.server, ['rev-parse', DELIVERY_BRANCH])).toBe(serverBranchBefore);
    expect(git(fixture.server, ['show', `HEAD:shared.txt`])).toBe('shared base');
  });

  it('world 检出判不出 ⇒ 结构化拒收，不回退 server 集成根（server 仓零 git 副作用）', async () => {
    const node = createDeliveryMergeNode({
      cwd: fixture.server,
      // 承接实例未登记 / 检出不可用 ⇒ 判不出 world 检出。
      worldCwdFor: () => null,
      declaredTargetRepo: (input) => (input.instanceId === WORLD_INSTANCE_ID ? 'world' : null),
    });
    const serverHeadBefore = headOf(fixture.server);
    const serverCommitsBefore = commitCount(fixture.server);
    const worldCommitsBefore = commitCount(fixture.world);

    const receipt = await node.merge({
      branch: DELIVERY_BRANCH,
      baseCommit: fixture.worldBase,
      headCommit: fixture.worldHead,
      instanceId: WORLD_INSTANCE_ID,
    });

    expect(receipt.outcome).toBe('failed');
    expect(receipt.mergeCommit).toBeNull();
    expect(receipt.detail ?? '').toContain('不并回 server 集成根');
    // 两本仓都没动。
    expect(headOf(fixture.server)).toBe(serverHeadBefore);
    expect(commitCount(fixture.server)).toBe(serverCommitsBefore);
    expect(commitCount(fixture.world)).toBe(worldCommitsBefore);
  });

  it('world 交付并过一次之后再并 ⇒ already_merged 幂等（不产新提交）', async () => {
    const first = await worldNode().merge({
      branch: DELIVERY_BRANCH,
      baseCommit: fixture.worldBase,
      headCommit: fixture.worldHead,
      instanceId: WORLD_INSTANCE_ID,
    });
    expect(first.outcome).toBe('merged');
    const worldHeadAfterFirst = headOf(fixture.world);
    const worldCommitsAfterFirst = commitCount(fixture.world);

    const second = await worldNode().merge({
      branch: DELIVERY_BRANCH,
      baseCommit: fixture.worldBase,
      headCommit: fixture.worldHead,
      instanceId: WORLD_INSTANCE_ID,
    });

    expect(second.outcome).toBe('already_merged');
    expect(second.mergeCommit).toBeNull();
    expect(headOf(fixture.world)).toBe(worldHeadAfterFirst);
    expect(commitCount(fixture.world)).toBe(worldCommitsAfterFirst);
  });

  it('world 交付 + 登记头 ↔ 分支 tip 不一致 ⇒ 零副作用拒收（既有 head-tip 闸不放宽）', async () => {
    const worldCommitsBefore = commitCount(fixture.world);
    const receipt = await worldNode().merge({
      branch: DELIVERY_BRANCH,
      baseCommit: fixture.worldBase,
      // 登记头给成 world 里另一条提交（既不同树、又 ≠ 分支 tip）⇒ head-tip 闸判死。
      headCommit: fixture.worldOther,
      instanceId: WORLD_INSTANCE_ID,
    });
    expect(receipt.outcome).toBe('failed');
    expect(receipt.mergeCommit).toBeNull();
    expect(receipt.detail ?? '').toContain('登记头');
    expect(commitCount(fixture.world)).toBe(worldCommitsBefore);
  });
});

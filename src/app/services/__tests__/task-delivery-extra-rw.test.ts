/**
 * 文件职责：**零改动交付判定计入 extra_rw 仓差量** 的三态单测（@since task_1797950282510_19 · R2 续）。
 *
 * 断点背景（R1 = task_1797950282510_19，交付快照编译不过 TS2305）：
 *   R1 已把审计键 `extraRwChanges`（TaskDeliveryExtraRwChange）落到 delivery-gates.ts 与
 *   task-delivery-node.ts，但 task-service 消费侧的零改动判定只落了第一个 hunk ——
 *   completed 门禁仍只看 `audit.changes.length === 0`，附加仓里的提交面 / 脏污面救不了
 *   zero_change（合法素材任务被误判零改动交付）。本单补齐消费侧并钉住：
 *
 *   ① 主仓有改动 ⇒ completed（既有行为，extra_rw 不掺和）；
 *   ② 仅 extra_rw 仓有改动 ⇒ 不再误判 zero_change：
 *      - commit 面（worker 在附加仓提交 ⇒ 工作树干净 ⇒ 只有提交面看得见）；
 *      - 脏污面（worker 改了没提交 ⇒ 新脏路径 − 基线脏路径）各至少一例；
 *   ③ 两者皆无 ⇒ 仍判 zero_change（红线不放宽：extra_rw 没有改动就不救判定）；
 *   ④ known=false（提交面判不了 / 现场判不出 / 无基线不可归属）⇒ 只留痕、不参与判定
 *      —— 判定不了 ≠ 用它把 zero_change 救回来。
 *
 * 禁止事项：不打桩 git —— 差量口径（基线 → 现场、提交面 + 脏污面）必须真跑一遍；
 *   只在临时仓里造数据，不碰本仓。审计键形状（TaskDeliveryExtraRwChange）逐字段断言。
 */

import { execFile } from 'child_process';
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';

import type { TaskDeliveryExtraRwChange } from '../task-delivery';
import { createNodeTaskDeliveryReviewer } from '../task-delivery-node';
import type { ExtraRepoBaseline } from '../../../core/dispatch/extra-repo-audit';

function git(cwd: string, args: readonly string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile('git', [...args], { cwd, windowsHide: true, encoding: 'utf8' }, (error, stdout) => {
      if (error) reject(error);
      else resolve(stdout);
    });
  });
}

/** 真跑 git 但只取退出码（known=false 造数用：问一句判不了的问题）。 */
function gitOk(cwd: string, args: readonly string[]): Promise<boolean> {
  return new Promise((resolve) => {
    execFile('git', [...args], { cwd, windowsHide: true, encoding: 'utf8' }, (error) => resolve(!error));
  });
}

/** 造一个最小 git 仓：一次基线提交，返回 HEAD。 */
async function makeRepo(): Promise<{ dir: string; head: string }> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'extra-rw-repo-'));
  await git(dir, ['init', '-q', '-b', 'master']);
  await git(dir, ['config', 'user.name', 'Stratix']);
  await git(dir, ['config', 'user.email', 'stratix@localhost']);
  await fs.writeFile(path.join(dir, 'seed.txt'), 'seed\n', 'utf8');
  await git(dir, ['add', '-A']);
  await git(dir, ['commit', '-q', '-m', 'seed']);
  const head = (await git(dir, ['rev-parse', 'HEAD'])).trim();
  return { dir, head };
}

/** 造一个最小任务工作区（独立 git 仓 + 基线提交，顶住交付审计的 base/head 采集）。 */
async function makeWorkspace(): Promise<{ dir: string; baseCommit: string }> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'extra-rw-workspace-'));
  await git(dir, ['init', '-q', '-b', 'master']);
  await git(dir, ['config', 'user.name', 'Stratix']);
  await git(dir, ['config', 'user.email', 'stratix@localhost']);
  await fs.writeFile(path.join(dir, 'base.txt'), 'base\n', 'utf8');
  await git(dir, ['add', '-A']);
  await git(dir, ['commit', '-q', '-m', 'base']);
  const baseCommit = (await git(dir, ['rev-parse', 'HEAD'])).trim();
  return { dir, baseCommit };
}

const CONTRACT = {
  allowedPaths: ['reports'],
  forbiddenPaths: [],
  // normalizeTaskDeliveryContract 要求验收命令**非空**（空数组 ⇒ 整场 review 按
  // delivery_evidence_incomplete 短路）—— 用最便宜的真命令占位。
  verificationCommands: ['true'],
} as const;

const AUDIT_PATH = path.join(os.tmpdir(), 'extra-rw-audit-does-not-matter.json');

interface ReviewOutcome {
  readonly changes: readonly string[];
  readonly extraRwChanges: readonly TaskDeliveryExtraRwChange[] | undefined;
}

/** 跑一遍真 G2 reviewer：主仓 + 附加仓基线 → 审计里的 changes 与 extraRwChanges。 */
async function reviewWithBaselines(options: {
  readonly workspaceDir: string;
  readonly baseCommit: string;
  readonly baselines: readonly ExtraRepoBaseline[];
}): Promise<ReviewOutcome> {
  const reviewer = createNodeTaskDeliveryReviewer({});
  const review = await reviewer({
    taskId: 'task_extra_rw_test',
    cwd: options.workspaceDir,
    baseCommit: options.baseCommit,
    contract: CONTRACT,
    auditPath: AUDIT_PATH,
    ...(options.baselines.length > 0 ? { extraRwBaselines: options.baselines } : {}),
  });
  return { changes: review.audit.changes, extraRwChanges: review.audit.extraRwChanges };
}

const temps: string[] = [];

afterEach(async () => {
  for (const dir of temps.splice(0)) {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

describe('G2 审计：extra_rw 差量键（extraRwChanges）三态 + known=false 不参与判定', () => {
  it('① 主仓有改动、附加仓干净：changes 非空，extraRwChanges 照实记零（形状逐字段）', async () => {
    const workspace = await makeWorkspace();
    const extra = await makeRepo();
    temps.push(workspace.dir, extra.dir);

    await fs.mkdir(path.join(workspace.dir, 'reports'), { recursive: true });
    await fs.writeFile(path.join(workspace.dir, 'reports', 'delivery.md'), '货\n', 'utf8');
    // reports/ 未跟踪 ⇒ 进 changes。

    const outcome = await reviewWithBaselines({
      workspaceDir: workspace.dir,
      baseCommit: workspace.baseCommit,
      baselines: [{ repo: extra.dir, headCommit: extra.head, dirtyPaths: [] }],
    });

    expect(outcome.changes).toContain('reports/delivery.md');
    // 声明过附加仓 ⇒ 键在（零改动也如实记）；形状逐字段钉住。
    expect(outcome.extraRwChanges).toHaveLength(1);
    const entry = outcome.extraRwChanges![0]!;
    expect(entry.repo).toBe(extra.dir);
    expect(entry.headCommitFrom).toBe(extra.head);
    expect(entry.headCommitTo).toBe(extra.head);
    expect(entry.committedPaths).toEqual([]);
    expect(entry.dirtyPaths).toEqual([]);
    expect(entry.known).toBe(true);
    expect(entry.attributable).toBe(true);
    expect(entry.detail).toBeUndefined();
  });

  it('②a 仅附加仓有改动（commit 面）：工作区零改动，提交面路径进 extraRwChanges（救判定的那批）', async () => {
    const workspace = await makeWorkspace();
    const extra = await makeRepo();
    temps.push(workspace.dir, extra.dir);

    // worker 在附加仓里提交 ⇒ 交付时附加仓工作树干净 ⇒ 只有提交面看得见（m119 用法）。
    await fs.writeFile(path.join(extra.dir, 'committed.txt'), '货\n', 'utf8');
    await git(extra.dir, ['add', '-A']);
    await git(extra.dir, ['commit', '-q', '-m', 'worker 交付素材']);

    const outcome = await reviewWithBaselines({
      workspaceDir: workspace.dir,
      baseCommit: workspace.baseCommit,
      baselines: [{ repo: extra.dir, headCommit: extra.head, dirtyPaths: [] }],
    });

    // 主仓零改动（旧判定就在这里误判 zero_change —— 本单修的就是它）。
    expect(outcome.changes).toEqual([]);
    expect(outcome.extraRwChanges).toHaveLength(1);
    const entry = outcome.extraRwChanges![0]!;
    expect(entry.known).toBe(true);
    expect(entry.attributable).toBe(true);
    expect(entry.headCommitTo).not.toBe(extra.head);
    expect(entry.committedPaths).toEqual(['committed.txt']);
    expect(entry.dirtyPaths).toEqual([]);
  });

  it('②b 仅附加仓有改动（脏污面）：新脏路径计入，存量脏路径不算本单的', async () => {
    const workspace = await makeWorkspace();
    const extra = await makeRepo();
    temps.push(workspace.dir, extra.dir);

    // 存量脏文件（派单时就在）—— 差量不得把它记到本单头上。
    await fs.writeFile(path.join(extra.dir, 'preexisting.txt'), '存量\n', 'utf8');

    const outcome = await reviewWithBaselines({
      workspaceDir: workspace.dir,
      baseCommit: workspace.baseCommit,
      baselines: [{ repo: extra.dir, headCommit: extra.head, dirtyPaths: ['preexisting.txt'] }],
    });

    expect(outcome.changes).toEqual([]);
    const entry = outcome.extraRwChanges![0]!;
    expect(entry.known).toBe(true);
    expect(entry.attributable).toBe(true);
    // 存量脏路径不在差量里（基线脏单减掉了）；本单也没新增脏路径 ⇒ 双空。
    expect(entry.dirtyPaths).toEqual([]);
    expect(entry.committedPaths).toEqual([]);
  });

  it('②b2 仅附加仓有改动（脏污面正例）：worker 新弄脏的路径进 dirtyPaths', async () => {
    const workspace = await makeWorkspace();
    const extra = await makeRepo();
    temps.push(workspace.dir, extra.dir);

    await fs.writeFile(path.join(extra.dir, 'material.txt'), '素材\n', 'utf8');

    const outcome = await reviewWithBaselines({
      workspaceDir: workspace.dir,
      baseCommit: workspace.baseCommit,
      baselines: [{ repo: extra.dir, headCommit: extra.head, dirtyPaths: [] }],
    });

    expect(outcome.changes).toEqual([]);
    const entry = outcome.extraRwChanges![0]!;
    expect(entry.known).toBe(true);
    expect(entry.attributable).toBe(true);
    expect(entry.dirtyPaths).toEqual(['material.txt']);
    expect(entry.committedPaths).toEqual([]);
  });

  it('③ 两者皆无：extraRwChanges 双空、known=true —— 不救判定（判定侧据此仍判零改动）', async () => {
    const workspace = await makeWorkspace();
    const extra = await makeRepo();
    temps.push(workspace.dir, extra.dir);

    const outcome = await reviewWithBaselines({
      workspaceDir: workspace.dir,
      baseCommit: workspace.baseCommit,
      baselines: [{ repo: extra.dir, headCommit: extra.head, dirtyPaths: [] }],
    });

    expect(outcome.changes).toEqual([]);
    const entry = outcome.extraRwChanges![0]!;
    expect(entry.known).toBe(true);
    expect(entry.attributable).toBe(true);
    expect(entry.committedPaths).toEqual([]);
    expect(entry.dirtyPaths).toEqual([]);
  });

  it('④a 提交面判不了（git diff 失败）：known=false 只留痕，脏污面照旧可归属', async () => {
    const workspace = await makeWorkspace();
    const extra = await makeRepo();
    temps.push(workspace.dir, extra.dir);

    // 基线 HEAD 指向不存在的提交 ⇒ 基线..当前 的 diff 必然失败（提交面判不了），
    //   而 rev-parse / status 都正常（现场判得出来）—— 正是 R1 注释里那条半边判不了形态。
    const bogusBaseline: ExtraRepoBaseline = {
      repo: extra.dir,
      headCommit: '5'.repeat(40),
      dirtyPaths: [],
    };
    await fs.writeFile(path.join(extra.dir, 'dirty-now.txt'), '脏\n', 'utf8');

    const outcome = await reviewWithBaselines({
      workspaceDir: workspace.dir,
      baseCommit: workspace.baseCommit,
      baselines: [bogusBaseline],
    });

    expect(outcome.changes).toEqual([]);
    const entry = outcome.extraRwChanges![0]!;
    expect(entry.known).toBe(false);
    expect(entry.attributable).toBe(true);
    expect(entry.headCommitTo).toBeNull();
    expect(entry.committedPaths).toEqual([]);
    expect(entry.dirtyPaths).toEqual(['dirty-now.txt']);
    expect(entry.detail).toContain('提交面判不了');
  });

  it('④b 现场判不出（派单后附加仓目录被清走）：attributable=false，留痕不判任何东西', async () => {
    const workspace = await makeWorkspace();
    const extra = await makeRepo();
    temps.push(workspace.dir);
    // 真实链形态：派单时采到了基线，交付时仓没了（外部清理 / 挂载点消失）
    //   ⇒ rev-parse 失败 ⇒ state='unavailable' ⇒ known=false 且 attributable=false。
    await fs.rm(extra.dir, { recursive: true, force: true });
    const outcome = await reviewWithBaselines({
      workspaceDir: workspace.dir,
      baseCommit: workspace.baseCommit,
      baselines: [{ repo: extra.dir, headCommit: extra.head, dirtyPaths: [] }],
    });

    expect(outcome.changes).toEqual([]);
    expect(outcome.extraRwChanges).toHaveLength(1);
    const entry = outcome.extraRwChanges![0]!;
    expect(entry.known).toBe(false);
    expect(entry.attributable).toBe(false);
    expect(entry.committedPaths).toEqual([]);
    expect(entry.dirtyPaths).toEqual([]);
    expect(entry.detail).toContain('读不出');
  });

  it('⑤ 合同没点名附加仓 ⇒ 不写键（形状不变纪律）', async () => {
    const workspace = await makeWorkspace();
    temps.push(workspace.dir);
    const outcome = await reviewWithBaselines({
      workspaceDir: workspace.dir,
      baseCommit: workspace.baseCommit,
      baselines: [],
    });
    expect(outcome.changes).toEqual([]);
    expect(outcome.extraRwChanges).toBeUndefined();
  });

  it('（造数自证）基线 HEAD 不存在时 git diff 确实失败 —— ④a 的判不了不是打桩出来的', async () => {
    const extra = await makeRepo();
    temps.push(extra.dir);
    const ok = await gitOk(extra.dir, ['diff', '--name-only', '--no-renames', '-z', `${'5'.repeat(40)}..HEAD`]);
    expect(ok).toBe(false);
  });
});

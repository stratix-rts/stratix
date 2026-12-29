/**
 * 文件职责：`stratix_delivery_merge` 落盘侧（service/delivery-merge-node.ts）的 **reviewOverride
 *   留痕上下文**守卫套件（@since task_1798567595020_35）。
 * 钉住四件事：
 *   1. **守卫不因 override 放宽** —— 带 reviewOverride 的合并与不带时走同一套守卫：working tree
 *      有 tracked 未提交改动 ⇒ 照旧 dirty_tree 停手（零合并、零日志）；已并回 ⇒ already_merged；
 *   2. **合并动作与提交说明一字不变** —— 真并上时仍是 `git merge --no-ff --no-edit`，合并提交的
 *      标题仍是 git 缺省（"Merge branch '…'"），override 证据**不写进**提交说明；
 *   3. **只在真跑 git merge 的那一刻留一行进程日志** —— 带 reviewOverride 且真并上 ⇒ console.warn
 *      恰一次、行里带复核人 / 抽查范围 / 理由；dirty / already_merged（没动手）与不带 override
 *      ⇒ 零日志；
 *   4. **既有调用零回归** —— 不带 reviewOverride 的回执形状与守卫结论逐字不变。
 * 禁止事项：不打桩 git —— 判据必须真跑一遍；fixture 全在 mkdtemp 临时仓里造，不碰本仓。
 */

import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

import { createDeliveryMergeNode } from '../delivery-merge-node';

function git(cwd: string, args: readonly string[]): string {
  return execFileSync('git', [...args], { cwd, encoding: 'utf8' }).trim();
}

interface RepoFixture {
  readonly dir: string;
  readonly base: string;
  readonly deliveryHead: string;
}

/** 临时仓：master（A）+ autopilot/task_1（B · base 树 + delivered.txt，临时索引造，不 checkout）。 */
function makeRepo(): RepoFixture {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-merge-override-'));
  git(dir, ['init', '-q', '-b', 'master']);
  git(dir, ['config', 'user.email', 'stratix@example.invalid']);
  git(dir, ['config', 'user.name', 'Stratix Test']);
  fs.writeFileSync(path.join(dir, 'README.md'), 'base\n', 'utf8');
  git(dir, ['add', 'README.md']);
  git(dir, ['commit', '-q', '-m', 'base']);
  const base = git(dir, ['rev-parse', 'HEAD']);
  const blob = execFileSync('git', ['hash-object', '-w', '--stdin'], {
    cwd: dir,
    encoding: 'utf8',
    input: 'delivered\n',
  }).trim();
  const fixtureIndex = path.join(dir, '.git', 'fixture-index');
  const withIndex = (args: readonly string[]): string =>
    execFileSync('git', [...args], {
      cwd: dir,
      encoding: 'utf8',
      env: { ...process.env, GIT_INDEX_FILE: fixtureIndex },
    }).trim();
  withIndex(['read-tree', base]);
  withIndex(['update-index', '--add', '--cacheinfo', '100644', blob, 'delivered.txt']);
  const tree = withIndex(['write-tree']);
  const deliveryHead = git(dir, ['commit-tree', tree, '-p', base, '-m', 'delivery']);
  git(dir, ['update-ref', 'refs/heads/autopilot/task_1', deliveryHead]);
  return { dir, base, deliveryHead };
}

const EVIDENCE = {
  reviewer: '寻迹（父会话）',
  sampledScope: 'docs/MCP-SPEC.md 增量',
  reason: '验收命令提交后恒空，红的是命令不是交付',
} as const;

const dirs: string[] = [];
const makeNode = (cwd: string) => createDeliveryMergeNode({ cwd, timeoutMs: 15_000 });

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('落盘侧的 reviewOverride 留痕上下文（守卫不放宽、动作不变、只在真跑 merge 时留一行日志）', () => {
  it('带 reviewOverride 真并上 ⇒ merged、合并提交标题仍是 git 缺省、console.warn 恰一次带证据', async () => {
    const repo = makeRepo();
    dirs.push(repo.dir);
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const receipt = await makeNode(repo.dir).merge({
        branch: 'autopilot/task_1',
        baseCommit: repo.base,
        headCommit: repo.deliveryHead,
        reviewOverride: EVIDENCE,
      });
      expect(receipt.outcome).toBe('merged');
      expect(receipt.mergeCommit).toBe(git(repo.dir, ['rev-parse', 'HEAD']));
      // 合并动作与提交说明一字不变：仍是 no-ff 的缺省标题，证据不写进提交说明。
      expect(git(repo.dir, ['log', '-1', '--format=%P', 'HEAD']).split(' ').length).toBe(2);
      expect(git(repo.dir, ['log', '-1', '--format=%s', 'HEAD'])).toBe("Merge branch 'autopilot/task_1'");
      expect(git(repo.dir, ['log', '-1', '--format=%b', 'HEAD'])).not.toContain(EVIDENCE.reviewer);
      expect(fs.existsSync(path.join(repo.dir, 'delivered.txt'))).toBe(true);
      // 只在真跑 git merge 的那一刻留一行进程日志。
      expect(warn).toHaveBeenCalledTimes(1);
      const line = String(warn.mock.calls[0][0]);
      expect(line).toContain('review_override 并回');
      expect(line).toContain(`复核人=${EVIDENCE.reviewer}`);
      expect(line).toContain(`抽查范围=${EVIDENCE.sampledScope}`);
      expect(line).toContain(`理由=${EVIDENCE.reason}`);
      expect(line).toContain('守卫不因它放宽');
    } finally {
      warn.mockRestore();
    }
  });

  it('守卫不因 override 放宽：tracked 未提交改动 ⇒ 照旧 dirty_tree 停手（零合并、零日志）', async () => {
    const repo = makeRepo();
    dirs.push(repo.dir);
    fs.writeFileSync(path.join(repo.dir, 'README.md'), 'dirty\n', 'utf8');
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const receipt = await makeNode(repo.dir).merge({
        branch: 'autopilot/task_1',
        baseCommit: repo.base,
        headCommit: repo.deliveryHead,
        reviewOverride: EVIDENCE,
      });
      expect(receipt.outcome).toBe('dirty_tree');
      expect(receipt.mergeCommit).toBeNull();
      expect(git(repo.dir, ['rev-parse', 'HEAD'])).toBe(repo.base);
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  it('已并回（幂等）⇒ already_merged、零日志（留痕只记真的动手了的事实）', async () => {
    const repo = makeRepo();
    dirs.push(repo.dir);
    // 先把交付 fast-forward 进 master（模拟已并回）。
    git(repo.dir, ['merge', '-q', '--ff-only', 'autopilot/task_1']);
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const receipt = await makeNode(repo.dir).merge({
        branch: 'autopilot/task_1',
        baseCommit: repo.base,
        headCommit: repo.deliveryHead,
        reviewOverride: EVIDENCE,
      });
      expect(receipt.outcome).toBe('already_merged');
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  it('不带 reviewOverride（既有调用）⇒ 合并照旧、零日志', async () => {
    const repo = makeRepo();
    dirs.push(repo.dir);
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const receipt = await makeNode(repo.dir).merge({
        branch: 'autopilot/task_1',
        baseCommit: repo.base,
        headCommit: repo.deliveryHead,
      });
      expect(receipt.outcome).toBe('merged');
      expect(Object.keys(receipt).sort()).toEqual(['baseCommit', 'branch', 'detail', 'mergeCommit', 'outcome', 'scene']);
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });
});

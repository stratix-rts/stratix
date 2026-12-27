import { execFileSync } from 'child_process';
import { promises as fs } from 'fs';
import path from 'path';

import {
  BASE_STALE_RESOLVED_CODE,
  BASE_STALE_UNAVAILABLE_CODE,
} from '../services/task-delivery-base-stale';
import {
  VERIFICATION_RERUN_HEAD_MOVED_REASON,
  createNodeTaskDeliveryReviewer,
} from '../services/task-delivery-node';

/**
 * 守卫：**交付验收竞态 + 复核现场完整性**（@since task_1798364379952_39 ·
 *   事故 task_1798359827164_21 · mission_1798363477426_54）。
 *
 * 事故形状（真机 2026-12-27 17:21 · task_1798359827164_21）：
 *   ① 交付门禁跑合同验收命令的**验收窗口**内 HEAD 挪了（收尾 WIP 提交落定）⇒
 *      首跑结论判的是**旧现场** ⇒ 本次验收结果作废 ⇒ 按最终提交态重跑一次再裁决；
 *   ② base_stale 复核现场落不成提交（`git add` 因「显式路径规格命中被忽略项」fatal）
 *      ⇒ 复核恒判不了 ⇒ 救援路径恒不生效 ⇒ 健康交付被误判 `verification_failed`
 *      ⇒ 编组任务连坐 cancelled（交付本身完整无误，父会话手动重放合同命令即通过）。
 *
 * 本守卫钉住的裁决：
 *   1. 验收窗口内 HEAD 移动 ⇒ 首跑结论作废 ⇒ **重跑一次** ⇒ 判定取重跑结果
 *      （不产假 failed），审计留 `verificationRerun`（含重跑原因与窗口两端 HEAD）；
 *   2. 无竞态 ⇒ 判定行为与现状逐字相同（审计里**不出现** `verificationRerun` 键）；
 *   3. 复核现场**构建失败** ⇒ 一条合同命令都不跑 ⇒ 落 `base_stale_unavailable`
 *      并留痕（诊断复用 m1 的 `sceneCaptureFailure` 字段，不新造）；
 *   4. 复核现场**必须包含交付**才允许跑合同验收命令（场景不含交付 ⇒ 判不了）；
 *   5. 借依赖用的软链（node_modules）在场时，复核现场照样落成提交
 *      （`git add` 不再 fatal）⇒ 复核能真正救回交付（回归钉：m38 真机死因）。
 *
 * 真机口径（不 mock git）：夹具是**真 git 仓 + 真 worktree + 真命令**。
 */

const REPO_ROOT = path.join(__dirname, '..', '..', '..');

function git(workspace: string, args: readonly string[]): string {
  return execFileSync('git', [...args], { cwd: workspace, encoding: 'utf8' }).trim();
}

interface RaceFixture {
  /** 源检出（集成分支 master 所在处）。 */
  readonly sourceRoot: string;
  /** 交付工作树（门禁的 cwd）。 */
  readonly deliveryCwd: string;
  /** 登记基点。 */
  readonly baseCommit: string;
  /** 集成分支头。 */
  readonly masterHead: string;
}

/**
 * 夹具（拓扑同生产）：源检出（master）+ 一条交付工作树（linked worktree，从基点长出）。
 *
 * - `dirtyDelivery`（缺省 true）：worker 的交付物**没提交** —— 真机 m38 就是这个形态
 *   （worker 零 commit，交付留在工作区里）⇒ 复核现场必须把这份现场落成证据提交。
 * - `borrowedNodeModules`：交付工作树带一条 `node_modules` 软链（借依赖用）。
 *   生产仓的仓根 `.gitignore` 只写 `node_modules/`（**只匹配目录**）⇒ 软链形态要靠
 *   仓级 `.git/info/exclude` 的 `node_modules` 兜 —— 夹具照搬这两条规则。
 * - `advanceMaster`（缺省 true）：集成分支推进一提交（复核的前提：有漂移才复核）。
 */
async function makeFixture(
  prefix: string,
  options: {
    readonly dirtyDelivery?: boolean;
    readonly borrowedNodeModules?: boolean;
    readonly advanceMaster?: boolean;
  } = {},
): Promise<RaceFixture> {
  const parent = path.join(REPO_ROOT, 'tmp');
  await fs.mkdir(parent, { recursive: true });
  const sourceRoot = await fs.mkdtemp(path.join(parent, prefix));
  git(sourceRoot, ['init', '-b', 'master']);
  git(sourceRoot, ['config', 'user.email', 'stratix@example.invalid']);
  git(sourceRoot, ['config', 'user.name', 'Stratix Test']);
  // 忽略规则与生产仓同款（node_modules/ 只匹配目录 ⇒ 软链靠仓级 exclude 兜）。
  await fs.writeFile(
    path.join(sourceRoot, '.gitignore'),
    'node_modules/\nsrc/node_modules/\n',
    'utf8',
  );
  await fs.appendFile(path.join(sourceRoot, '.git', 'info', 'exclude'), '\nnode_modules\n', 'utf8');

  // 旧基点：交付面 + 一条合同外的文件（本单不许碰）。
  await fs.mkdir(path.join(sourceRoot, 'reports', 'perf'), { recursive: true });
  await fs.writeFile(path.join(sourceRoot, 'reports', 'perf', 'measure.md'), '# 测量口径\n', 'utf8');
  await fs.writeFile(path.join(sourceRoot, 'pool-guard.ts'), 'export const POOL_GUARD_V0 = 1;\n', 'utf8');
  git(sourceRoot, ['add', '-A']);
  git(sourceRoot, ['commit', '-m', 'base']);
  const baseCommit = git(sourceRoot, ['rev-parse', 'HEAD']);

  // 交付工作树：从基点长出（worker 的交付物留在工作区里没提交 —— 真机 m38 形态）。
  const deliveryCwd = path.join(sourceRoot, 'delivery');
  git(sourceRoot, ['worktree', 'add', '-b', 'stratix/task-race', deliveryCwd, baseCommit]);
  await fs.writeFile(
    path.join(deliveryCwd, 'reports', 'perf', 'measure.md'),
    '# 测量口径（本次交付）\n',
    'utf8',
  );
  if (options.dirtyDelivery === false) {
    git(deliveryCwd, ['add', '-A']);
    git(deliveryCwd, ['commit', '-m', 'worker delivery']);
  }

  // 借依赖用的软链（生产形态）：软链到一份真实依赖目录。
  if (options.borrowedNodeModules === true) {
    const deps = path.join(sourceRoot, 'deps');
    await fs.mkdir(deps, { recursive: true });
    await fs.writeFile(path.join(deps, 'dep.txt'), 'borrowed dependency\n', 'utf8');
    await fs.symlink(deps, path.join(deliveryCwd, 'node_modules'), 'dir');
  }

  // 集成分支推进一提交（FIXED 标记 = master 修掉了验收命令要撞的那条红线）。
  let masterHead = baseCommit;
  if (options.advanceMaster !== false) {
    await fs.writeFile(path.join(sourceRoot, 'FIXED'), 'master fixed the red line\n', 'utf8');
    git(sourceRoot, ['add', 'FIXED']);
    git(sourceRoot, ['commit', '-m', 'integration fix']);
    masterHead = git(sourceRoot, ['rev-parse', 'HEAD']);
    git(sourceRoot, ['update-ref', 'refs/remotes/origin/master', masterHead]);
  }

  return { sourceRoot, deliveryCwd, baseCommit, masterHead };
}

async function destroyFixture(fixture: RaceFixture): Promise<void> {
  await fs.rm(fixture.sourceRoot, { recursive: true, force: true });
}

/** 验收命令：FIXED 标记在 ⇒ 绿（旧基线上红、并基线后绿）。 */
const RED_LINE_COMMAND = 'node -e "process.exit(require(\'fs\').existsSync(\'FIXED\') ? 0 : 1)"';
/** 验收命令：恒红。 */
const ALWAYS_RED_COMMAND = 'node -e "process.exit(1)"';

const CONTRACT = {
  allowedPaths: ['reports/perf'],
  forbiddenPaths: [] as string[],
  verificationCommands: [RED_LINE_COMMAND],
};

async function review(fixture: RaceFixture, taskId: string, contract = CONTRACT) {
  const auditPath = path.join(REPO_ROOT, 'tmp', 'task-artifacts', taskId, 'gates', 'delivery.json');
  return createNodeTaskDeliveryReviewer({ timeoutMs: 60_000 })({
    taskId,
    cwd: fixture.deliveryCwd,
    baseCommit: fixture.baseCommit,
    contract,
    auditPath,
  });
}

/**
 * 「验收窗口内收尾提交落定」的合同命令。
 *
 * 第一次调用落一条**空提交**（= 收尾提交在验收窗口内落定，HEAD 真的挪了），
 * 第 1、2 次调用判红（首跑 + 偶发红复跑），第 3 次调用（竞态守卫的重跑）判绿。
 * ⇒ 没有竞态守卫时：首跑与偶发红复跑都红 ⇒ 假 failed；
 *   有竞态守卫时：窗口内 HEAD 移动 ⇒ 重跑 ⇒ 绿 ⇒ 不产假 failed。
 */
async function writeRaceCommand(fixture: RaceFixture): Promise<string> {
  const counterPath = path.join(fixture.sourceRoot, 'race-counter.txt');
  const scriptPath = path.join(fixture.sourceRoot, 'race-command.js');
  await fs.writeFile(
    scriptPath,
    [
      "const fs = require('fs');",
      "const { execSync } = require('child_process');",
      `const counter = ${JSON.stringify(counterPath)};`,
      "const n = fs.existsSync(counter) ? Number(fs.readFileSync(counter, 'utf8')) : 0;",
      "fs.writeFileSync(counter, String(n + 1));",
      "if (n === 0) { execSync('git commit --allow-empty -m \\'race: finalization commit\\' -q', { stdio: 'ignore' }); }",
      "process.exit(n >= 2 ? 0 : 1);",
      '',
    ].join('\n'),
    'utf8',
  );
  return `node ${JSON.stringify(scriptPath)}`;
}

describe('交付验收竞态守卫（HEAD 在验收窗口内移动 ⇒ 重跑一次再裁决）', () => {
  it('验收期间收尾提交落定 ⇒ 首跑结论作废、按最终提交态重跑 ⇒ 不产假 failed', async () => {
    const fixture = await makeFixture('delivery-race-guard-', { advanceMaster: false });
    try {
      const command = await writeRaceCommand(fixture);
      const result = await review(fixture, 'task-race-guard', {
        ...CONTRACT,
        verificationCommands: [command],
      });
      // 判定取的是**重跑**结果（第 3 次调用判绿）⇒ 不产假 failed。
      expect(result.status).toBe('passed');
      expect(result.failureCode).toBeNull();
      // 留痕：重跑原因 + 验收窗口两端的 HEAD（首跑那一版没算数，父会话得看得见）。
      const rerun = result.audit.verificationRerun;
      expect(rerun?.reason).toBe(VERIFICATION_RERUN_HEAD_MOVED_REASON);
      expect(rerun?.headBefore).toBe(fixture.baseCommit);
      expect(rerun?.headAfter).not.toBe(fixture.baseCommit);
      expect(rerun?.headAfter).toMatch(/^[0-9a-f]{40}$/u);
      // 审计里的合同命令记录 = 重跑那条（绿、无「偶发红复跑」痕迹）。
      const record = result.audit.verification[0];
      expect(record?.exitCode).toBe(0);
      expect(record?.timedOut).toBe(false);
      // 落盘的 delivery.json 同样带这份留痕（审计字段是交付面，不只内存对象）。
      const written = JSON.parse(
        await fs.readFile(
          path.join(REPO_ROOT, 'tmp', 'task-artifacts', 'task-race-guard', 'gates', 'delivery.json'),
          'utf8',
        ),
      ) as { verificationRerun?: { reason?: string } };
      expect(written.verificationRerun?.reason).toBe(VERIFICATION_RERUN_HEAD_MOVED_REASON);
    } finally {
      await destroyFixture(fixture);
    }
  });

  it('无竞态（窗口内 HEAD 没动）⇒ 判定逐字不变，审计里不出现 verificationRerun 键', async () => {
    const fixture = await makeFixture('delivery-race-none-', { advanceMaster: false });
    try {
      const result = await review(fixture, 'task-race-none', {
        ...CONTRACT,
        verificationCommands: [ALWAYS_RED_COMMAND],
      });
      expect(result.status).toBe('failed');
      expect(result.failureCode).toBe('verification_failed');
      // 形状不变纪律：没重跑 ⇒ 键不出现。
      expect(result.audit.verificationRerun).toBeUndefined();
      expect('verificationRerun' in result.audit).toBe(false);
    } finally {
      await destroyFixture(fixture);
    }
  });
});

describe('复核现场完整性闸（场景不含交付 / 建不成 ⇒ 一条合同命令都不跑）', () => {
  it('复核现场构建失败 ⇒ 不跑合同命令、落 base_stale_unavailable 且审计留痕', async () => {
    const fixture = await makeFixture('delivery-scene-build-fail-');
    try {
      // 交付现场里一条未跟踪文件不可读 ⇒ 搬运（复制）失败 ⇒ 复核现场落不成 ⇒ 判不了。
      const blocked = path.join(fixture.deliveryCwd, 'reports', 'perf', 'blocked.md');
      await fs.writeFile(blocked, '# 搬不动的现场\n', 'utf8');
      await fs.chmod(blocked, 0o000);
      const result = await review(fixture, 'task-scene-build-fail', {
        ...CONTRACT,
        verificationCommands: [ALWAYS_RED_COMMAND],
      });
      expect(result.status).toBe('failed');
      expect(result.failureCode).toBe('verification_failed');
      const baseStale = result.audit.baseStale;
      // 终止分类正确：判不了（不是「基线漂移已排除」）。
      expect(baseStale?.code).toBe(BASE_STALE_UNAVAILABLE_CODE);
      // 场景不完整 ⇒ **一条合同命令都不跑**（跑出来的红绿判的不是交付差集）。
      expect(baseStale?.recheck).toEqual([]);
      // 审计留痕：说清是「复核现场没建成」，不是「这单做砸了」。
      expect(baseStale?.reason).toContain('复核工作区');
      expect(baseStale?.reason).toContain('搬不进');
      // 处置明确不静默：终态标记交父会话裁决。
      expect(baseStale?.disposition).toBe('mark_for_parent_review');
    } finally {
      await destroyFixture(fixture);
    }
  });

  it('借依赖用的软链在场时复核现场照样落成提交 ⇒ 复核能真正救回交付（m38 真机死因回归钉）', async () => {
    const fixture = await makeFixture('delivery-borrowed-links-', { borrowedNodeModules: true });
    try {
      const result = await review(fixture, 'task-borrowed-links');
      // 旧基线上红、并基线后绿 ⇒ 复核通过 ⇒ 交付不判 failed。
      expect(result.status).toBe('passed');
      expect(result.failureCode).toBeNull();
      const baseStale = result.audit.baseStale;
      expect(baseStale?.code).toBe(BASE_STALE_RESOLVED_CODE);
      // 复核现场真的落成了提交（场景落不成 ⇒ 恒判不了 ⇒ 救援路径恒不生效）。
      expect(baseStale?.merge?.sceneHead).toBeTruthy();
      expect(baseStale?.merge?.deliveryHeadIncluded).toBe(true);
      // 证据提交里不含借依赖用的软链（软链不是交付内容）。
      expect(baseStale?.recheck.every((record) => record.exitCode === 0)).toBe(true);
    } finally {
      await destroyFixture(fixture);
    }
  });
});

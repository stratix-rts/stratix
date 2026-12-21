import { execFileSync } from 'child_process';
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';

import {
  BASE_STALE_EXCLUDED_CODE,
  BASE_STALE_RESOLVED_CODE,
  baseStaleNotice,
} from '../services/task-delivery-base-stale';
import { BASE_STALE_DISK_SHORT_CODE } from '../services/task-delivery-base-stale-disk';
import { resolveBaseStaleEvidence } from '../services/task-delivery-base-stale-node';
import { createNodeTaskDeliveryReviewer } from '../services/task-delivery-node';

/**
 * 守卫：**交付门禁的基线漂移复核路径**（@since task_1797688376238_38 ·
 *   事故 task_1797678972802_5 / mission_1797670114688_1）。
 *
 * 事故形状（复演于本文件的夹具）：
 *   ① 任务基线 A 派出，交付工作树从 A 长出；
 *   ② 在途期间集成分支（master）落地修复 B —— B 修掉的正是验收命令要撞的那条红线；
 *   ③ worker 在 A 上提交了合同内交付物（改动与红线零交集）；
 *   ④ 交付门禁按**旧基线 A** 跑验收命令 ⇒ 撞上 B 已修的红线 ⇒ failed(verification_failed)
 *      ⇒ 编组 mission 连坐 cancelled —— **健康交付被误判为失败**。
 *
 * 本守卫钉住的裁决：
 *   1. 红灯 ⇒ 绿：并基线复跑通过 ⇒ 交付**不判 failed**（status=passed、failureCode=null），
 *      审计落分类码 base_stale_resolved（附 baseCommit / master head / 漂移提交清单）；
 *   2. 仍红 ⇒ 维持 failed（failureCode 仍是 verification_failed，词表不动），
 *      但审计落 base_stale_excluded —— 失败原因要能区分「基线漂移已排除」；
 *   3. 没有漂移 ⇒ 复核**不发生**（审计里**不出现** baseStale 键 —— 形状不变纪律：空则不写）；
 *   4. 既有判定不放宽：写范围越界不因漂移而改判（复核只管验证类失败）；
 *   5. 复核判不了（合不上 / 现场不可复现）⇒ 不下结论，维持原判定。
 *
 * 真机口径（不 mock git）：夹具是**真 git 仓 + 真 worktree + 真命令**——
 *   验收命令用「FIXED 标记文件在不在」判红绿，等价于「master 修掉了那条红线」。
 */

const REPO_ROOT = path.join(__dirname, '..', '..', '..');

function git(workspace: string, args: readonly string[]): string {
  return execFileSync('git', [...args], { cwd: workspace, encoding: 'utf8' }).trim();
}

interface StaleFixture {
  /** 源检出（集成分支 master 所在处）。 */
  readonly sourceRoot: string;
  /** 交付工作树（门禁的 cwd）。 */
  readonly deliveryCwd: string;
  /** 登记基点（旧基线）。 */
  readonly baseCommit: string;
  /** 集成分支头（master 上的修复提交）。 */
  readonly masterHead: string;
}

/**
 * 夹具（拓扑同生产）：源检出（master）+ 一条交付工作树（linked worktree，从旧基线长出）。
 * master 上的修复提交 = 写下 `FIXED` 标记文件（验收命令据此判红绿）。
 */
async function makeFixture(prefix: string): Promise<StaleFixture> {
  const parent = path.join(REPO_ROOT, 'tmp');
  await fs.mkdir(parent, { recursive: true });
  const sourceRoot = await fs.mkdtemp(path.join(parent, prefix));
  git(sourceRoot, ['init', '-b', 'master']);
  git(sourceRoot, ['config', 'user.email', 'stratix@example.invalid']);
  git(sourceRoot, ['config', 'user.name', 'Stratix Test']);

  // 旧基线 A：交付面 + 一条合同外的文件（本单不许碰）。
  await fs.mkdir(path.join(sourceRoot, 'reports', 'perf'), { recursive: true });
  await fs.writeFile(path.join(sourceRoot, 'reports', 'perf', 'measure.md'), '# 测量口径\n', 'utf8');
  await fs.writeFile(path.join(sourceRoot, 'pool-guard.ts'), 'export const POOL_GUARD_V0 = 1;\n', 'utf8');
  git(sourceRoot, ['add', '-A']);
  git(sourceRoot, ['commit', '-m', 'base']);
  const baseCommit = git(sourceRoot, ['rev-parse', 'HEAD']);

  // 交付工作树：从旧基线长出（worker 在这条分支上提交合同内交付物）。
  const deliveryCwd = path.join(sourceRoot, 'delivery');
  git(sourceRoot, ['worktree', 'add', '-b', 'stratix/task-stale', deliveryCwd, baseCommit]);
  await fs.writeFile(
    path.join(deliveryCwd, 'reports', 'perf', 'measure.md'),
    '# 测量口径（本次交付）\n',
    'utf8',
  );
  git(deliveryCwd, ['add', '-A']);
  git(deliveryCwd, ['commit', '-m', 'worker delivery']);

  // 集成分支推进 B：写下 FIXED 标记（= master 修掉了验收命令要撞的那条红线）。
  await fs.writeFile(path.join(sourceRoot, 'FIXED'), 'master fixed the red line\n', 'utf8');
  // 逐路径 add（不用 -A）：交付工作树就落在源检出里，`-A` 会把那条内嵌仓当 gitlink 收进去。
  git(sourceRoot, ['add', 'FIXED']);
  git(sourceRoot, ['commit', '-m', 'integration fix']);
  const masterHead = git(sourceRoot, ['rev-parse', 'HEAD']);
  // 生产形态：origin/master 追踪引用也在（门禁优先认它）。
  git(sourceRoot, ['update-ref', 'refs/remotes/origin/master', masterHead]);

  return { sourceRoot, deliveryCwd, baseCommit, masterHead };
}

async function destroyFixture(fixture: StaleFixture): Promise<void> {
  await fs.rm(fixture.sourceRoot, { recursive: true, force: true });
}

/** 验收命令：FIXED 标记在 ⇒ 绿（旧基线上红、并基线后绿）。 */
const RED_LINE_COMMAND = 'node -e "process.exit(require(\'fs\').existsSync(\'FIXED\') ? 0 : 1)"';
/** 验收命令：恒红（并基线也救不回来）。 */
const ALWAYS_RED_COMMAND = 'node -e "process.exit(1)"';

/** 合同：只允许 reports/perf；其余路径（pool-guard.ts 等）一律合同外。 */
const CONTRACT = {
  allowedPaths: ['reports/perf'],
  forbiddenPaths: [] as string[],
  verificationCommands: [RED_LINE_COMMAND],
};

async function review(fixture: StaleFixture, taskId: string, contract = CONTRACT) {
  const auditPath = path.join(REPO_ROOT, 'tmp', 'task-artifacts', taskId, 'gates', 'delivery.json');
  return createNodeTaskDeliveryReviewer({ timeoutMs: 60_000 })({
    taskId,
    cwd: fixture.deliveryCwd,
    baseCommit: fixture.baseCommit,
    contract,
    auditPath,
  });
}

describe('交付门禁的基线漂移复核', () => {
  it('并基线复跑通过 ⇒ 不判 failed，落 base_stale_resolved 与漂移证据', async () => {
    const fixture = await makeFixture('base-stale-resolved-');
    try {
      const result = await review(fixture, 'task-stale-resolved');
      expect(result.status).toBe('passed');
      expect(result.failureCode).toBeNull();
      const baseStale = result.audit.baseStale;
      expect(baseStale?.code).toBe(BASE_STALE_RESOLVED_CODE);
      expect(baseStale?.baseCommit).toBe(fixture.baseCommit);
      expect(baseStale?.masterHead).toBe(fixture.masterHead);
      expect(baseStale?.driftedCommitCount).toBe(1);
      expect(baseStale?.driftedCommits).toContain(fixture.masterHead);
      expect(baseStale?.mergedHead).toBeTruthy();
      // 复核确实重跑了验收命令（不是「推断一下应该会过」）。
      expect(baseStale?.recheck.map((record) => record.command)).toContain(RED_LINE_COMMAND);
      expect(baseStale?.recheck.every((record) => record.exitCode === 0)).toBe(true);
      // 审计文件里也有同一份证据。
      const written = JSON.parse(
        await fs.readFile(
          path.join(REPO_ROOT, 'tmp', 'task-artifacts', 'task-stale-resolved', 'gates', 'delivery.json'),
          'utf8',
        ),
      ) as { baseStale?: { code?: string } };
      expect(written.baseStale?.code).toBe(BASE_STALE_RESOLVED_CODE);
    } finally {
      await destroyFixture(fixture);
    }
  });

  it('并基线复跑仍红 ⇒ 维持 failed（词表不动），但落 base_stale_excluded', async () => {
    const fixture = await makeFixture('base-stale-excluded-');
    try {
      const result = await review(fixture, 'task-stale-excluded', {
        ...CONTRACT,
        verificationCommands: [ALWAYS_RED_COMMAND],
      });
      expect(result.status).toBe('failed');
      expect(result.failureCode).toBe('verification_failed');
      expect(result.audit.baseStale?.code).toBe(BASE_STALE_EXCLUDED_CODE);
      expect(result.audit.baseStale?.mergedHead).toBeTruthy();
      // 失败原因要能区分「基线漂移已排除」。
      expect(baseStaleNotice(result.audit.baseStale)).toContain('基线漂移已排除');
    } finally {
      await destroyFixture(fixture);
    }
  });

  it('集成分支没前进 ⇒ 复核不发生（审计里不出现 baseStale 键）', async () => {
    const fixture = await makeFixture('base-stale-none-');
    try {
      // 把集成分支头拨回登记基点 ⇒ 没有漂移可复核。
      git(fixture.sourceRoot, ['update-ref', 'refs/remotes/origin/master', fixture.baseCommit]);
      git(fixture.sourceRoot, ['update-ref', 'refs/heads/master', fixture.baseCommit]);
      const result = await review(fixture, 'task-stale-none');
      expect(result.status).toBe('failed');
      expect(result.failureCode).toBe('verification_failed');
      expect(result.audit.baseStale).toBeUndefined();
      expect('baseStale' in result.audit).toBe(false);
    } finally {
      await destroyFixture(fixture);
    }
  });

  it('写范围越界不因基线漂移而改判（复核只管验证类失败）', async () => {
    const fixture = await makeFixture('base-stale-scope-');
    try {
      // 交付物落在合同外 ⇒ 写范围越界（与基线漂移无关，不复核）。
      await fs.writeFile(path.join(fixture.deliveryCwd, 'pool-guard.ts'), 'export const POOL_GUARD_V1 = 2;\n', 'utf8');
      const result = await review(fixture, 'task-stale-scope');
      expect(result.status).toBe('failed');
      expect(result.failureCode).toBe('write_scope_violation');
      expect(result.audit.baseStale).toBeUndefined();
    } finally {
      await destroyFixture(fixture);
    }
  });

  it('复核判不了（并基线合不上）⇒ 不下结论，维持原判定', async () => {
    const fixture = await makeFixture('base-stale-conflict-');
    try {
      // master 与 worker 改同一文件同一处 ⇒ 并基线必冲突。
      await fs.writeFile(
        path.join(fixture.sourceRoot, 'reports', 'perf', 'measure.md'),
        '# 测量口径（master 侧改的）\n',
        'utf8',
      );
      git(fixture.sourceRoot, ['add', 'reports/perf/measure.md']);
      git(fixture.sourceRoot, ['commit', '-m', 'conflicting integration change']);
      const masterHead = git(fixture.sourceRoot, ['rev-parse', 'HEAD']);
      git(fixture.sourceRoot, ['update-ref', 'refs/remotes/origin/master', masterHead]);
      const result = await review(fixture, 'task-stale-conflict');
      expect(result.status).toBe('failed');
      expect(result.failureCode).toBe('verification_failed');
      // 判不了 ⇒ 落 unavailable（不下「漂移已排除」的结论）。
      expect(result.audit.baseStale?.code).toBe('base_stale_unavailable');
      expect(baseStaleNotice(result.audit.baseStale)).toContain('判不了');
    } finally {
      await destroyFixture(fixture);
    }
  });

  it('disk_short 证据的人话出口：复述磁盘满 reason，分类码是 disk_short，不错挂成判不了', () => {
    const evidence = {
      code: BASE_STALE_DISK_SHORT_CODE,
      baseCommit: 'a'.repeat(40),
      masterRef: 'refs/remotes/origin/master',
      masterHead: 'b'.repeat(40),
      driftedCommits: ['c'.repeat(40)],
      driftedCommitCount: 1,
      driftedCommitsTruncated: false,
      mergedHead: null,
      recheck: [],
      reason: '复核工作区落点磁盘满（ENOSPC）：git worktree add 写不进去。建议清理对象：…',
    } as const;
    const notice = baseStaleNotice(evidence);
    expect(notice).toContain(`（${BASE_STALE_DISK_SHORT_CODE}）`);
    expect(notice).toContain('磁盘满');
    expect(notice).toContain('建议清理对象');
    // 错挂回归钉：磁盘满是「判得出、拒绝做」，不许落进判不了（unavailable）分支。
    expect(notice).not.toContain('base_stale_unavailable');
  });
});

/**
 * 集成层守卫：**磁盘预检与 ENOSPC 归类接进复核主流程**（@since task_1797859118148_32 ·
 *   事故 task_1797854261305_14）。
 *
 * 钉住的裁决（真复核入口 `resolveBaseStaleEvidence` + 注入面，不真塞盘）：
 *   ① 预检通过路径：落点装得下 ⇒ worktree 真建在缺省落点下（历史行为不变）；
 *   ② 换盘路径：缺省落点装不下、持久盘装得下 ⇒ worktree 真建到持久盘、用完即清；
 *   ③ 拒绝路径：所有落点都装不下 ⇒ disk_short（不下结论、明确拒绝 + 清理线索）；
 *   ④ 归类路径：worktree add 真失败且 stderr 命中 ENOSPC ⇒ code=disk_short + 人话 reason
 *      （PATH 垫片伪造 git 失败形态，不真塞盘）。
 */
describe('基线漂移复核的磁盘预检与失败归类', () => {
  /** 复核最小入参（fixture 与既有用例同源；runCommand 打桩 —— 预检/建树阶段就分岔，跑不到验证命令）。 */
  async function recheck(
    fixture: StaleFixture,
    options: {
      diskRoots?: string[];
      statFreeKb?: (root: string) => Promise<number | null>;
      worktreeCommandEnv?: Record<string, string>;
    },
  ): Promise<{ code: string; reason?: string; mergedHead: string | null } | null> {
    return resolveBaseStaleEvidence({
      cwd: fixture.deliveryCwd,
      baseCommit: fixture.baseCommit,
      headCommit: git(fixture.deliveryCwd, ['rev-parse', 'HEAD']),
      contractCommands: [RED_LINE_COMMAND],
      sweepCommand: null,
      env: {},
      timeoutMs: 60_000,
      maxBuffer: 1024 * 1024,
      maxOutputChars: 4000,
      runCommand: async () => ({ exitCode: 0, timedOut: false, durationMs: 1 }),
      ...options,
    });
  }

  it('预检通过路径：落点装得下 ⇒ 复核正常走通（worktree 落在缺省落点）', async () => {
    const fixture = await makeFixture('base-stale-disk-default-');
    try {
      const evidence = await recheck(fixture, {
        statFreeKb: async () => 10 * 1024 * 1024, // 10GB ≥ 仓估算 × 1.5 ⇒ 装得下
      });
      expect(evidence?.code).toBe(BASE_STALE_RESOLVED_CODE);
      expect(evidence?.mergedHead).toBeTruthy();
    } finally {
      await destroyFixture(fixture);
    }
  });

  it('换盘路径：缺省落点装不下、持久盘装得下 ⇒ worktree 真建到持久盘、用完即清', async () => {
    const fixture = await makeFixture('base-stale-disk-fallback-');
    try {
      const fallback = await fs.mkdtemp(path.join(REPO_ROOT, 'tmp', 'base-stale-fallback-'));
      try {
        const evidence = await recheck(fixture, {
          diskRoots: [os.tmpdir(), fallback],
          statFreeKb: async (root) => (root === os.tmpdir() ? 1 : 10 * 1024 * 1000),
        });
        expect(evidence?.code).toBe(BASE_STALE_RESOLVED_CODE);
        // 残留为 0：临时根建在换盘落点下，也要清干净。
        expect(await fs.readdir(fallback)).toEqual([]);
      } finally {
        await fs.rm(fallback, { recursive: true, force: true });
      }
    } finally {
      await destroyFixture(fixture);
    }
  });

  it('拒绝路径：所有落点都装不下 ⇒ disk_short（不下结论、给清理线索）', async () => {
    const fixture = await makeFixture('base-stale-disk-reject-');
    try {
      const evidence = await recheck(fixture, {
        diskRoots: [os.tmpdir(), '/mnt/persist'],
        // 读数全 0：任何 requiredKb ≥ 1 都判不足 ⇒ 必走 reject（不依赖仓体积估算的具体值）。
        statFreeKb: async () => 0,
      });
      expect(evidence?.code).toBe(BASE_STALE_DISK_SHORT_CODE);
      expect(evidence?.reason).toContain('磁盘满');
      expect(evidence?.reason).toContain('建议清理对象');
      expect(evidence?.reason).toContain('/mnt/persist 可用 0KB');
      expect(evidence?.mergedHead).toBeNull();
    } finally {
      await destroyFixture(fixture);
    }
  });

  it('归类路径：worktree add 真失败且 stderr 命中 ENOSPC ⇒ disk_short + 人话（垫片伪造，不真塞盘）', async () => {
    const fixture = await makeFixture('base-stale-disk-enospc-');
    try {
      const shim = await fs.mkdtemp(path.join(REPO_ROOT, 'tmp', 'base-stale-shim-'));
      try {
        // 真 git 的绝对路径（垫片放行时 exec 它 —— PATH 里垫片在前也不能自唤）。
        const realGit = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
        // 垫片 git：`worktree add` 就吐事故现场同形态的 ENOSPC stderr（部分写入失败）并退出非零；
        //   其余子命令全部放行给真 git（预检的 ls-tree、集成分支解析等都要真跑）。
        await fs.writeFile(
          path.join(shim, 'git'),
          '#!/bin/sh\n' +
            `echo "git \$*" >> ${shim}/calls.log\n` +
            'if [ "$1" = "worktree" ] && [ "$2" = "add" ]; then\n' +
            '  echo "fatal: unable to write file scripts/foo.ts: No space left on device" >&2\n' +
            '  echo "fatal: unable to write file vendor/pixelfx/foo: No space left on device" >&2\n' +
            '  echo "fatal: 无法重置索引文件至版本 HEAD" >&2\n' +
            '  exit 128\n' +
            'fi\n' +
            `exec '${realGit}' "$@"\n`,
          'utf8',
        );
        await fs.chmod(path.join(shim, 'git'), 0o755);
        // 经 `worktreeCommandEnv` 注入垫片 PATH（只影响 `git worktree add` 这一条调用 ——
        // jest worker 的进程级 PATH 改动不保证传导到库内 spawn，垫片必须走显式注入面）。
        const evidence = await recheck(fixture, {
          statFreeKb: async () => 10 * 1024 * 1024, // 预检放行 ⇒ 失败发生在建树阶段
          worktreeCommandEnv: { PATH: `${shim}:${process.env.PATH ?? ''}` },
        });
        expect(evidence?.code).toBe(BASE_STALE_DISK_SHORT_CODE);
        expect(evidence?.mergedHead).toBeNull();
        expect(evidence?.reason).toContain('磁盘满');
        expect(evidence?.reason).toContain('可用');
        expect(evidence?.reason).toContain('建议清理对象');
        // 不再是裸报错串：事故现场的原始行不该原样透传成 reason。
        expect(evidence?.reason).not.toContain('无法重置索引文件至版本 HEAD');
      } finally {
        await fs.rm(shim, { recursive: true, force: true });
      }
    } finally {
      await destroyFixture(fixture);
    }
  });
});

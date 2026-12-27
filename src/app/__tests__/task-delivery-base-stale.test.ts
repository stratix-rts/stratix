import { execFileSync } from 'child_process';
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';

import {
  BASE_STALE_EXCLUDED_CODE,
  BASE_STALE_RESOLVED_CODE,
  baseStaleExclusionIsEvidenced,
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
 *
 * `dirtyDelivery` = 复演**事故 task_1798265281839_67 的交付形态**：worker 的交付物**没提交**
 *   （门禁跑的时候交付还在工作区里 ⇒ 复核并基线后必须把这份现场一并落成证据，
 *   否则审计里记的树哈希指向的是 master 的树、不是复跑实际跑的那棵树）。
 */
async function makeFixture(
  prefix: string,
  options: { readonly dirtyDelivery?: boolean } = {},
): Promise<StaleFixture> {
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
  if (!options.dirtyDelivery) {
    git(deliveryCwd, ['add', '-A']);
    git(deliveryCwd, ['commit', '-m', 'worker delivery']);
  }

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

/**
 * 集成层守卫：**并基线的 git 证据**（@since task_1798278306812_102 · 事故 task_1798265281839_67）。
 *
 * 事故形状：复核在**临时 worktree** 里并基线、复跑，结束时把临时 worktree 删了 ⇒
 *   仓库里**一点痕迹都没留下**；审计里只剩一串 `mergedHead`，而快进合并时它与 `masterHead`
 *   同一个 sha ⇒ 从审计上根本分不清「并基线真发生了」与「没并过 / 快进到集成分支头」。
 *   于是「基线漂移已排除（base_stale_excluded）」可以是**零 git 证据**的断言 —— 审计失真。
 *
 * 钉住的裁决：
 *   ① 复跑仍红 ⇒ 落 base_stale_excluded，**且**带可复核的 git 证据（合并提交 + 树哈希 +
 *      父提交 + 留在仓里的证据引用）；
 *   ② 交付**未提交**（事故形态）⇒ 证据里的树哈希指向**复跑实际跑的那棵树**（含未提交现场）；
 *   ③ 证据落不下来 ⇒ 死因保持基线相关分类（unavailable），**不得**断言「已排除」；
 *   ④ 纯契约面：没有证据的 excluded ⇒ 人话出口不许说「已排除」。
 *
 * 真机口径（不 mock git）：夹具仍是**真 git 仓 + 真 worktree + 真命令**；证据的每个字段
 *   都拿 `git rev-parse` / `git show` 当场复核过。
 */
describe('并基线复跑的 git 证据（base_stale_excluded 必须有证据）', () => {
  it('复跑仍红 ⇒ 落 base_stale_excluded，且带可复核的 git 证据（合并提交 + 树哈希 + 证据引用）', async () => {
    const fixture = await makeFixture('base-stale-evidence-');
    try {
      const result = await review(fixture, 'task-stale-evidence', {
        ...CONTRACT,
        verificationCommands: [ALWAYS_RED_COMMAND],
      });
      expect(result.status).toBe('failed');
      expect(result.failureCode).toBe('verification_failed');
      const baseStale = result.audit.baseStale;
      expect(baseStale?.code).toBe(BASE_STALE_EXCLUDED_CODE);
      const merge = baseStale?.merge;
      expect(merge).toBeTruthy();
      // 合并提交与树哈希都在（不是空串）。
      expect(merge?.mergedHead).toMatch(/^[0-9a-f]{40}$/);
      expect(merge?.mergedTree).toMatch(/^[0-9a-f]{40}$/);
      // **真合并提交**：两个父（交付头 + 集成分支头）⇒ 不再与 masterHead 同 sha
      //   （旧口径下快进合并的 mergedHead === masterHead ⇒ 分不清并没并过）。
      expect(merge?.mergedParents.length).toBe(2);
      expect(merge?.mergedParents).toContain(fixture.masterHead);
      expect(merge?.mergedParents).toContain(git(fixture.deliveryCwd, ['rev-parse', 'HEAD']));
      expect(merge?.mergedHead).not.toBe(fixture.masterHead);
      // 两侧血统都在复核现场里（合并真把两边合到一起了）。
      expect(merge?.deliveryHeadIncluded).toBe(true);
      expect(merge?.integrationHeadIncluded).toBe(true);
      // 证据引用**留在仓里**：临时 worktree 用完即删，证据仍追得回（git rev-parse 得到同一个 sha）。
      expect(merge?.evidenceRef).toBeTruthy();
      expect(git(fixture.sourceRoot, ['rev-parse', merge!.evidenceRef!])).toBe(merge?.evidenceCommit);
      // 树哈希对得上 git 事实。
      expect(git(fixture.sourceRoot, ['rev-parse', `${merge!.mergedHead}^{tree}`])).toBe(merge?.mergedTree);
      // 人话出口带着 git 指针（失败原因里能一眼看到复核现场是哪棵树）。
      const notice = baseStaleNotice(baseStale);
      expect(notice).toContain('基线漂移已排除');
      expect(notice).toContain(merge!.mergedHead.slice(0, 8));
      // 既有语义不动：复跑仍红 ⇒ failed，且**复跑留档**（首跑红 + 复跑红都在档）。
      expect(baseStale?.recheck.every((record) => record.reran)).toBe(true);
      const written = JSON.parse(
        await fs.readFile(
          path.join(REPO_ROOT, 'tmp', 'task-artifacts', 'task-stale-evidence', 'gates', 'delivery.json'),
          'utf8',
        ),
      ) as { verification?: readonly { rerun?: { exitCode: number } }[] };
      expect(written.verification?.some((record) => record.rerun !== undefined)).toBe(true);
    } finally {
      await destroyFixture(fixture);
    }
  });

  it('交付未提交（事故形态）⇒ 证据里的树哈希指向复跑实际跑的那棵树（含未提交现场）', async () => {
    const fixture = await makeFixture('base-stale-evidence-dirty-', { dirtyDelivery: true });
    try {
      const result = await review(fixture, 'task-stale-evidence-dirty', {
        ...CONTRACT,
        verificationCommands: [ALWAYS_RED_COMMAND],
      });
      expect(result.audit.baseStale?.code).toBe(BASE_STALE_EXCLUDED_CODE);
      const merge = result.audit.baseStale?.merge;
      // 现场是脏的 ⇒ 复核现场落成了提交（sceneHead/sceneTree 都在）。
      expect(merge?.sceneHead).toBeTruthy();
      expect(merge?.sceneTree).toMatch(/^[0-9a-f]{40}$/);
      expect(git(fixture.sourceRoot, ['rev-parse', `${merge!.sceneHead!}^{tree}`])).toBe(merge?.sceneTree);
      // 那棵树确实带着交付的未提交内容（= 复跑命令实际跑的那棵树）。
      expect(git(fixture.sourceRoot, ['show', `${merge!.sceneHead}:reports/perf/measure.md`]))
        .toContain('本次交付');
      // 并基线提交的树 ≠ 复跑现场的树 —— 旧口径记的正是**前者**（master 的树），不是复跑的那棵。
      expect(merge?.sceneTree).not.toBe(merge?.mergedTree);
      // 证据引用可复核。
      expect(git(fixture.sourceRoot, ['rev-parse', merge!.evidenceRef!])).toBe(merge?.evidenceCommit);
    } finally {
      await destroyFixture(fixture);
    }
  });

  it('证据落不进仓库 ⇒ 死因保持基线相关分类，不得断言「已排除」', async () => {
    const fixture = await makeFixture('base-stale-evidence-missing-');
    const refsDir = path.join(fixture.sourceRoot, '.git', 'refs');
    try {
      // 让证据引用写不进去（refs 目录只读）⇒ 复核拿不到可追溯的 git 证据。
      await fs.chmod(refsDir, 0o500);
      const result = await review(fixture, 'task-stale-evidence-missing', {
        ...CONTRACT,
        verificationCommands: [ALWAYS_RED_COMMAND],
      });
      expect(result.status).toBe('failed');
      expect(result.failureCode).toBe('verification_failed');
      const baseStale = result.audit.baseStale;
      // 不得断言「已排除」：死因保持基线相关分类。
      expect(baseStale?.code).not.toBe(BASE_STALE_EXCLUDED_CODE);
      expect(baseStale?.code).toBe('base_stale_unavailable');
      const notice = baseStaleNotice(baseStale);
      expect(notice).toContain('判不了');
      expect(notice).not.toContain('已排除');
      // 合并过了 ⇒ 合并事实仍留痕（证据缺哪一环写进 reason）。
      expect(baseStale?.merge?.mergedHead).toBeTruthy();
      expect(baseStale?.merge?.evidenceCommit).toBeNull();
    } finally {
      await fs.chmod(refsDir, 0o700).catch(() => undefined);
      await destroyFixture(fixture);
    }
  });

  it('证据留不进仓库但复跑通过 ⇒ 仍判 passed（救回健康交付不因留痕手段失效被卡住）', async () => {
    const fixture = await makeFixture('base-stale-evidence-rescue-');
    const refsDir = path.join(fixture.sourceRoot, '.git', 'refs');
    try {
      await fs.chmod(refsDir, 0o500);
      const result = await review(fixture, 'task-stale-evidence-rescue');
      // 复跑在忠实合并后的现场上跑绿了 ⇒ 本单不判 failed（既有语义逐字不变）。
      expect(result.status).toBe('passed');
      expect(result.failureCode).toBeNull();
      expect(result.audit.baseStale?.code).toBe(BASE_STALE_RESOLVED_CODE);
    } finally {
      await fs.chmod(refsDir, 0o700).catch(() => undefined);
      await destroyFixture(fixture);
    }
  });
});

/**
 * 纯契约面守卫：**「已排除」这句断言必须自带 git 证据**（@since task_1798278306812_102）。
 *
 * why 单独立一条：产出侧（复核本体）已经保证「excluded 只在证据成立时落」，但人话出口
 *   （失败原因 / 任务回执）是**给人看的那一句** —— 它必须自己对得上证据，
 *   任何别的产出者把码写成 excluded 而没带证据时，这句话不许跟着说「已排除」。
 */
describe('基线漂移「已排除」的证据闸（纯契约面）', () => {
  const evidenceBase = {
    baseCommit: 'a'.repeat(40),
    masterRef: 'refs/remotes/origin/master',
    masterHead: 'b'.repeat(40),
    driftedCommits: ['c'.repeat(40)],
    driftedCommitCount: 1,
    driftedCommitsTruncated: false,
    mergedHead: 'b'.repeat(40),
    recheck: [],
  } as const;

  it('没有 git 证据的 excluded ⇒ 不算有证据，人话出口不许说「已排除」', () => {
    const evidence = { ...evidenceBase, code: BASE_STALE_EXCLUDED_CODE } as const;
    expect(baseStaleExclusionIsEvidenced(evidence)).toBe(false);
    const notice = baseStaleNotice(evidence);
    expect(notice).not.toContain('已排除');
    expect(notice).toContain('判不了');
  });

  it('证据齐了 ⇒ 断言成立，人话出口带着 git 指针', () => {
    const evidence = {
      ...evidenceBase,
      code: BASE_STALE_EXCLUDED_CODE,
      merge: {
        mergedHead: 'd'.repeat(40),
        mergedTree: 'e'.repeat(40),
        mergedParents: ['f'.repeat(40), 'c'.repeat(40)],
        sceneHead: null,
        sceneTree: 'e'.repeat(40),
        deliveryHeadIncluded: true,
        integrationHeadIncluded: true,
        evidenceRef: 'refs/stratix/base-stale-recheck/deadbeefcafe',
        evidenceCommit: 'd'.repeat(40),
      },
    } as const;
    expect(baseStaleExclusionIsEvidenced(evidence)).toBe(true);
    const notice = baseStaleNotice(evidence);
    expect(notice).toContain('基线漂移已排除');
    expect(notice).toContain('dddddddd');
  });

  it('证据缺一侧血统（合并没真把两边合到一起）⇒ 不算有证据', () => {
    const evidence = {
      ...evidenceBase,
      code: BASE_STALE_EXCLUDED_CODE,
      merge: {
        mergedHead: 'd'.repeat(40),
        mergedTree: 'e'.repeat(40),
        mergedParents: ['f'.repeat(40)],
        sceneHead: null,
        sceneTree: 'e'.repeat(40),
        deliveryHeadIncluded: false,
        integrationHeadIncluded: true,
        evidenceRef: null,
        evidenceCommit: null,
      },
    } as const;
    expect(baseStaleExclusionIsEvidenced(evidence)).toBe(false);
    expect(baseStaleNotice(evidence)).not.toContain('已排除');
  });
});

/**
 * 集成层守卫：**base_stale 可诊断 + 处置明确**（@since task_1798355116812_6 ·
 *   mission_1798354259091_1 · 实证 task_1798348111844_15）。
 *
 * 事故形状：任务运行期间 origin/master 推进（同日两次 merge），交付复核走并基线路径时
 *   报 `base_stale_unavailable`：「复核现场落不成提交（git add 失败）」—— 审计里**没有**
 *   git add 失败的路径与 git stderr 原文，复核静默判不了，父会话无从诊断。
 *
 * 钉住的裁决：
 *   ① git add 失败 ⇒ 审计 `baseStale.sceneCaptureFailure` 带失败命令 + stderr 原文 +
 *      退出码 + 失败当场索引区路径清单（落盘的 delivery.json 同样可见）；
 *   ② git commit 失败（add 已把路径排进索引区）⇒ 同上，且 `stagedPaths` 非空 ——
 *      「排进去了哪些、排不进去的看 stderr」两半诊断都拿得到；
 *   ③ 判不了 ⇒ 处置明确不静默：`disposition=mark_for_parent_review`（终态交父会话裁决），
 *      人话出口点名处置与诊断键；
 *   ④ 并基线复跑通过 ⇒ `disposition=rebase_and_rerun`（重基准重验的实质已落地），
 *      成功路径语义零改动（status=passed、failureCode=null、无诊断键）。
 *
 * 真机口径（不 mock git、不垫 PATH）：两种失败形态都用**真 git 机制**静态前置——
 *   ① add 失败：`core.attributesFile` 给交付现场一条**未跟踪**文件（reports/perf/probe-dirty.md，
 *      合同内路径 ⇒ 不碰写范围门禁）挂 clean 过滤器（required=true、clean=false）⇒
 *      只有 `git add` 撞上它（搬运阶段 diff/apply/复制不跑过滤器，status 也不跑）⇒
 *      git 自拒（exit=128），索引区原子清空 ⇒ stagedPaths=[]；
 *      配置挂在夹具共享仓配置上 ⇒ merged worktree 同样吃到（共享 gitdir）。
 *   ② commit 失败：夹具落完之后才装的 `core.hooksPath` + `prepare-commit-msg` 钩子，
 *      **只拦**消息带 `base-stale recheck scene` 标记的那一条提交（= 复核证据提交）——
 *      `--no-verify` 不跳过 prepare-commit-msg；复核 merge 提交（--no-edit 默认消息）
 *      与夹具普通提交不带标记 ⇒ 全部放行。钩子退出码被 git 钳到 1（实测 2.56）。
 */
describe('base_stale 可诊断与处置明确（git 落证失败留痕 + 终局处置）', () => {
  it('git add 失败 ⇒ 审计带失败命令/stderr 原文/退出码/索引区清单，处置=交父会话', async () => {
    const fixture = await makeFixture('base-stale-diagnose-add-', { dirtyDelivery: true });
    const sceneDir = await fs.mkdtemp(path.join(REPO_ROOT, 'tmp', 'base-stale-add-scene-'));
    try {
      // 真实机制：交付现场一条未跟踪文件挂「必败 clean 过滤器」（场景配置，不进仓）⇒
      //   captureScene 的 git add 被 git 自己拒掉（stderr 原文可断言）。
      await fs.writeFile(path.join(sceneDir, 'attributes'), 'reports/perf/probe-dirty.md filter=stale_probe\n', 'utf8');
      await fs.writeFile(
        path.join(fixture.deliveryCwd, 'reports', 'perf', 'probe-dirty.md'),
        '# 未跟踪的交付现场\n',
        'utf8',
      );
      git(fixture.sourceRoot, ['config', 'filter.stale_probe.clean', 'false']);
      git(fixture.sourceRoot, ['config', 'filter.stale_probe.required', 'true']);
      git(fixture.sourceRoot, ['config', 'core.attributesFile', path.join(sceneDir, 'attributes')]);
      const result = await review(fixture, 'task-stale-diagnose-add', {
        ...CONTRACT,
        verificationCommands: [ALWAYS_RED_COMMAND],
      });
      expect(result.status).toBe('failed');
      expect(result.failureCode).toBe('verification_failed');
      const baseStale = result.audit.baseStale;
      expect(baseStale?.code).toBe('base_stale_unavailable');
      // 处置明确：判不了 ⇒ 终态标记交父会话裁决（不静默）。
      expect(baseStale?.disposition).toBe('mark_for_parent_review');
      // 场景完整性闸（@since task_1798364379952_39）：现场落不成 ⇒ **一条合同命令都不跑**
      //   （跑出来的红绿判的是场景态差集、不是交付差集 ⇒ 不算数）。
      expect(baseStale?.recheck).toEqual([]);
      // 可诊断：失败命令 + git stderr 原文 + 退出码都在审计里。
      const failure = baseStale?.sceneCaptureFailure;
      expect(failure?.command).toBe('add');
      expect(failure?.stderr).toContain('stale_probe');
      expect(failure?.stderr).toContain('probe-dirty.md');
      expect(failure?.exitCode).toBe(128);
      // add 被锁当场拒掉 ⇒ 没有路径排进索引区（清单空、且读清单本身没失败）。
      expect(failure?.stagedPaths).toEqual([]);
      expect(failure?.stagedPathsError).toBeUndefined();
      // reason 人话带 stderr 首行（第一眼可诊断，不用翻 JSON）；过滤器名落在 stderr 全文里。
      expect(baseStale?.reason).toContain('git add 失败');
      expect(baseStale?.reason).toContain('过滤器');
      // 人话出口点名处置与诊断键。
      const notice = baseStaleNotice(baseStale);
      expect(notice).toContain('处置=mark_for_parent_review');
      expect(notice).toContain('sceneCaptureFailure');
      // 落盘的 delivery.json 同样带这份证据（审计字段是交付面，不只内存对象）。
      const written = JSON.parse(
        await fs.readFile(
          path.join(REPO_ROOT, 'tmp', 'task-artifacts', 'task-stale-diagnose-add', 'gates', 'delivery.json'),
          'utf8',
        ),
      ) as { baseStale?: { sceneCaptureFailure?: { stderr?: string; command?: string } } };
      expect(written.baseStale?.sceneCaptureFailure?.command).toBe('add');
      expect(written.baseStale?.sceneCaptureFailure?.stderr).toContain('stale_probe');
    } finally {
      await fs.rm(sceneDir, { recursive: true, force: true });
      await destroyFixture(fixture);
    }
  });

  it('git commit 失败 ⇒ 审计带 stderr，stagedPaths 列出 add 已排进的路径清单', async () => {
    const fixture = await makeFixture('base-stale-diagnose-commit-', { dirtyDelivery: true });
    // 真实机制：prepare-commit-msg 钩子只拦证据提交（消息带标记的那一条）；装在夹具之后
    //   ⇒ 夹具自己的提交已落完；复核 merge（--no-edit 默认消息不带标记）不受影响。
    const hooksDir = await fs.mkdtemp(path.join(REPO_ROOT, 'tmp', 'base-stale-commit-scene-'));
    try {
      await fs.writeFile(
        path.join(hooksDir, 'prepare-commit-msg'),
        '#!/bin/sh\n' +
          'if grep -q "base-stale recheck scene" "$1" 2>/dev/null; then\n' +
          '  echo "prepare-commit-msg hook rejected (base-stale scene)" >&2\n' +
          '  exit 1\n' +
          'fi\n' +
          'exit 0\n',
        'utf8',
      );
      await fs.chmod(path.join(hooksDir, 'prepare-commit-msg'), 0o755);
      git(fixture.sourceRoot, ['config', 'core.hooksPath', hooksDir]);
      const result = await review(fixture, 'task-stale-diagnose-commit', {
        ...CONTRACT,
        verificationCommands: [ALWAYS_RED_COMMAND],
      });
      expect(result.status).toBe('failed');
      expect(result.failureCode).toBe('verification_failed');
      const baseStale = result.audit.baseStale;
      expect(baseStale?.code).toBe('base_stale_unavailable');
      expect(baseStale?.disposition).toBe('mark_for_parent_review');
      const failure = baseStale?.sceneCaptureFailure;
      expect(failure?.command).toBe('commit');
      expect(failure?.stderr).toContain('prepare-commit-msg hook rejected');
      // 钩子退出码被 git 钳到 1（实测 2.56）⇒ 审计里记的就是 git 报的真实退出码。
      expect(failure?.exitCode).toBe(1);
      // add 在 commit 之前成功 ⇒ 交付现场那条路径已排进索引区（清单本身就是诊断）。
      expect(failure?.stagedPaths).toEqual(['reports/perf/measure.md']);
      const notice = baseStaleNotice(baseStale);
      expect(notice).toContain('处置=mark_for_parent_review');
      // 落盘的 delivery.json 同样带这份证据（审计字段是交付面，不只内存对象）。
      const written = JSON.parse(
        await fs.readFile(
          path.join(REPO_ROOT, 'tmp', 'task-artifacts', 'task-stale-diagnose-commit', 'gates', 'delivery.json'),
          'utf8',
        ),
      ) as { baseStale?: { sceneCaptureFailure?: { stderr?: string; command?: string } } };
      expect(written.baseStale?.sceneCaptureFailure?.command).toBe('commit');
      expect(written.baseStale?.sceneCaptureFailure?.stderr).toContain('prepare-commit-msg hook rejected');
    } finally {
      await fs.rm(hooksDir, { recursive: true, force: true });
      await destroyFixture(fixture);
    }
  });

  it('并基线复跑通过 ⇒ 处置=rebase_and_rerun，成功路径语义零改动（无诊断键）', async () => {
    const fixture = await makeFixture('base-stale-disposition-resolved-');
    try {
      const result = await review(fixture, 'task-stale-disposition-resolved');
      // 成功路径语义不变（既有裁决逐字不动的锚）。
      expect(result.status).toBe('passed');
      expect(result.failureCode).toBeNull();
      const baseStale = result.audit.baseStale;
      expect(baseStale?.code).toBe(BASE_STALE_RESOLVED_CODE);
      // 处置明确：复跑通过 ⇒ 重基准重验的实质已落地（并基线复跑本身就是在新基线上真跑验收）。
      expect(baseStale?.disposition).toBe('rebase_and_rerun');
      // 成功路径没有落证失败 ⇒ 诊断键不出现（形状不变纪律：空则不写）。
      expect(baseStale?.sceneCaptureFailure).toBeUndefined();
      // resolved 的人话出口不加处置后缀（成功路径零改动）。
      const notice = baseStaleNotice(baseStale);
      expect(notice).toContain('base_stale_resolved');
      expect(notice).not.toContain('处置=');
    } finally {
      await destroyFixture(fixture);
    }
  });
});

/**
 * 文件职责：**附加可写仓改动审计**的纯语义契约守卫（@since task_1797886639168_12 · m4）。
 *
 * 钉住四件事（每条都是一次真实踩坑的防线）：
 *   ① **差量归属**：附加仓是共享检出（world 仓本来就挂着老脏文件）⇒ 派单时的基线
 *      是归属的分界线：存量脏文件**不算**本单的改动；
 *   ② **提交面可见**：worker 把改动**提交**进附加仓时（m119 的正常用法）交付时工作树
 *      是干净的 ⇒ 不看「基线 HEAD..当前 HEAD」的提交面就一个字都看不见（交付失明）；
 *   ③ **合同对齐**：声明了仓内允许子路径 ⇒ 落在声明之外判越界；没声明 ⇒ 整仓合法
 *      （只留痕，不误伤 m119 的既有用法）；
 *   ④ **判不了 ≠ 判没了**：探针坏掉 / 基线缺失 ⇒ 不判越界，只留痕 + 记原因；
 *      基线缺失更是**既不说零也不说改动**（存量脏账记到本单头上 = 误伤）。
 */

import {
  auditExtraRepo,
  auditExtraRepos,
  describeExtraRepoAudit,
  diffExtraRepoChanges,
  isIgnoredPorcelainEntry,
  isUntrackedPorcelainEntry,
  normalizeExtraRepoScopeDeclaration,
  normalizeExtraRepoScopeDeclarations,
  parseGitPorcelainEntries,
  type ExtraRepoBaseline,
  type ExtraRepoFact,
} from '../extra-repo-audit';

const WORLD = '/home/hotjp/Work/stratix-world';

function baseline(overrides: Partial<ExtraRepoBaseline> = {}): ExtraRepoBaseline {
  return {
    repo: WORLD,
    headCommit: 'base000',
    dirtyPaths: ['src/spike/planet-lod/VERDICT.md'],
    ...overrides,
  };
}

function fact(overrides: Partial<ExtraRepoFact> = {}): ExtraRepoFact {
  return {
    repo: WORLD,
    state: 'scanned',
    headCommit: 'head111',
    dirtyPaths: ['src/spike/planet-lod/VERDICT.md'],
    committedPaths: [],
    ...overrides,
  };
}

describe('附加可写仓改动审计（core 纯语义）', () => {
  describe('porcelain 解析', () => {
    it('分出未跟踪 / 已跟踪 / 已忽略三类', () => {
      const entries = parseGitPorcelainEntries(
        '?? src/a.ts\0 M src/b.ts\0!! dist/c.js\0',
      );
      expect(entries).toHaveLength(3);
      expect(isUntrackedPorcelainEntry(entries[0]!)).toBe(true);
      expect(isUntrackedPorcelainEntry(entries[1]!)).toBe(false);
      expect(isIgnoredPorcelainEntry(entries[2]!)).toBe(true);
      expect(entries[1]!.path).toBe('src/b.ts');
    });

    it('改名条目成对吃掉原路径（只留新路径）', () => {
      const entries = parseGitPorcelainEntries('R  new/path.ts\0old/path.ts\0');
      expect(entries.map((entry) => entry.path)).toEqual(['new/path.ts']);
    });
  });

  describe('差量归属（基线 vs 现场）', () => {
    it('存量脏文件不算本单的改动；新弄脏的算', () => {
      const delta = diffExtraRepoChanges(baseline(), fact({
        dirtyPaths: ['src/spike/planet-lod/VERDICT.md', 'assets/new.png'],
      }));
      expect(delta.dirtyPaths).toEqual(['assets/new.png']);
      expect(delta.known).toBe(true);
    });

    it('提交面：worker 把改动提交进附加仓 ⇒ 工作树干净也看得见', () => {
      const delta = diffExtraRepoChanges(baseline(), fact({
        headCommit: 'commit999',
        committedPaths: ['assets/lpc/banner.png'],
      }));
      expect(delta.committedPaths).toEqual(['assets/lpc/banner.png']);
      expect(delta.known).toBe(true);
    });

    it('基线缺失 ⇒ 改动无法归属（既不说零也不说改动），理由入 detail', () => {
      const delta = diffExtraRepoChanges(undefined, fact({ dirtyPaths: ['assets/new.png'] }));
      expect(delta.known).toBe(false);
      // 不可归属 ⇒ 一条路径都不算本单的改动（存量脏账记到本单头上是误伤）。
      expect(delta.attributable).toBe(false);
      expect(delta.dirtyPaths).toEqual([]);
      expect(delta.committedPaths).toEqual([]);
      expect(delta.detail).toContain('无法归属');
    });

    it('基线在、HEAD 读不出 ⇒ 脏污面可归属（attributable=true），提交面判不了', () => {
      const delta = diffExtraRepoChanges(
        baseline({ headCommit: null }),
        fact({ dirtyPaths: ['src/spike/planet-lod/VERDICT.md', 'assets/new.png'] }),
      );
      expect(delta.known).toBe(false);
      expect(delta.attributable).toBe(true);
      expect(delta.dirtyPaths).toEqual(['assets/new.png']);
    });

    it('现场判不了 ⇒ 差量判不了（不猜）', () => {
      const delta = diffExtraRepoChanges(baseline(), {
        repo: WORLD,
        state: 'unavailable',
        headCommit: null,
        dirtyPaths: [],
        committedPaths: [],
        detail: '仓不在',
      });
      expect(delta.known).toBe(false);
      expect(delta.detail).toBe('仓不在');
    });
  });

  describe('合同对齐（仓内允许子路径）', () => {
    it('声明了子路径 ⇒ 落在声明之外判越界', () => {
      const entry = auditExtraRepo({
        baseline: baseline(),
        fact: fact({ dirtyPaths: ['assets/new.png', 'src/rogue.ts'] }),
        declaration: { repo: WORLD, allowedPaths: ['assets'] },
      });
      expect(entry.scope).toBe('declared');
      expect(entry.violations).toEqual(['src/rogue.ts']);
      // 改动共两条（assets/new.png + src/rogue.ts），其中一条越界。
      expect(entry.changedCount).toBe(2);
    });

    it('声明了子路径 ⇒ 声明之内合法（路径段前缀口径：assets 盖住 assets/a/b，不盖住 assetsx）', () => {
      const entry = auditExtraRepo({
        baseline: baseline(),
        fact: fact({ dirtyPaths: ['assets/lpc/a/b.png', 'assetsx/c.png'] }),
        declaration: { repo: WORLD, allowedPaths: ['assets'] },
      });
      expect(entry.violations).toEqual(['assetsx/c.png']);
    });

    it('没声明 ⇒ 整仓合法（只留痕，不判越界 —— m119 既有用法零误伤）', () => {
      const entry = auditExtraRepo({
        baseline: baseline(),
        fact: fact({ dirtyPaths: ['anything/at/all.ts'] }),
      });
      expect(entry.scope).toBe('repo_wide');
      expect(entry.violations).toEqual([]);
      expect(entry.state).toBe('changed');
      expect(entry.changedCount).toBe(1);
    });

    it('差量判不了 ⇒ 不判越界（判不了 ≠ 判没了），也不说零、不说改动', () => {
      const entry = auditExtraRepo({
        baseline: undefined,
        fact: fact({ dirtyPaths: ['assets/new.png'] }),
        declaration: { repo: WORLD, allowedPaths: ['other'] },
      });
      expect(entry.violations).toEqual([]);
      expect(entry.detail).toBeTruthy();
      // 不可归属 ⇒ 记「判不了」；**不把存量脏文件说成本单的改动**（误伤防线）。
      expect(entry.state).toBe('unavailable');
      expect(entry.changedCount).toBe(0);
      expect(entry.dirtyPaths).toEqual([]);
    });

    it('提交面判不了（HEAD 读不出）⇒ 脏污面照判越界（可归属的那条腿照走）', () => {
      const entry = auditExtraRepo({
        baseline: baseline({ headCommit: null }),
        fact: fact({ dirtyPaths: ['src/spike/planet-lod/VERDICT.md', 'src/rogue.ts'] }),
        declaration: { repo: WORLD, allowedPaths: ['assets'] },
      });
      expect(entry.violations).toEqual(['src/rogue.ts']);
      expect(entry.state).toBe('changed');
      expect(entry.changedCount).toBe(1);
    });

    it('明细封顶：计数照实、明细只留前 N 条，并打上 truncated', () => {
      const many = Array.from({ length: 260 }, (_, index) => `assets/file-${index}.png`);
      const entry = auditExtraRepo({
        baseline: baseline(),
        fact: fact({ dirtyPaths: many }),
      });
      // 计数是真的（260 条），明细封顶（200 条）。
      expect(entry.changedCount).toBe(260);
      expect(entry.dirtyPaths).toHaveLength(200);
      expect(entry.truncated).toBe(true);
    });

    it('零改动 ⇒ 如实记零（state=clean，明细空）', () => {
      const entry = auditExtraRepo({ baseline: baseline(), fact: fact() });
      expect(entry.state).toBe('clean');
      expect(entry.changedCount).toBe(0);
      expect(entry.committedPaths).toEqual([]);
      expect(entry.dirtyPaths).toEqual([]);
    });
  });

  describe('整体结论', () => {
    it('有越界 ⇒ status=failed，越界清单带仓前缀', () => {
      const audit = auditExtraRepos([{
        baseline: baseline(),
        fact: fact({ dirtyPaths: ['src/rogue.ts'] }),
        declaration: { repo: WORLD, allowedPaths: ['assets'] },
      }]);
      expect(audit.status).toBe('failed');
      expect(audit.violations).toEqual([`${WORLD}::src/rogue.ts`]);
      expect(audit.changedRepoCount).toBe(1);
      expect(audit.changedPathCount).toBe(1);
    });

    it('零改动 ⇒ status=passed，计数为零', () => {
      const audit = auditExtraRepos([{ baseline: baseline(), fact: fact() }]);
      expect(audit.status).toBe('passed');
      expect(audit.changedRepoCount).toBe(0);
      expect(audit.changedPathCount).toBe(0);
      expect(audit.violations).toEqual([]);
    });

    it('人话摘要：零改动 / 有改动 / 判不了三档都能读', () => {
      expect(describeExtraRepoAudit(auditExtraRepos([{ baseline: baseline(), fact: fact() }])))
        .toContain('零改动');
      expect(describeExtraRepoAudit(auditExtraRepos([{
        baseline: baseline(),
        fact: fact({ dirtyPaths: ['assets/a.png'] }),
      }]))).toContain('1 个改动');
      expect(describeExtraRepoAudit(auditExtraRepos([{
        baseline: baseline(),
        fact: { repo: WORLD, state: 'unavailable', headCommit: null, dirtyPaths: [], committedPaths: [], detail: '仓不在' },
      }]))).toContain('判不了');
    });
  });

  describe('声明归一', () => {
    it('合法声明：归一后带仓内相对前缀', () => {
      const result = normalizeExtraRepoScopeDeclaration({
        repo: WORLD,
        scope_paths: ['assets', 'src/foo/**'],
      });
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.declaration).toEqual({ repo: WORLD, allowedPaths: ['assets', 'src/foo'] });
    });

    it('非法声明逐条拒：绝对路径 / .. 段 / .git 段 / 中间通配', () => {
      expect(normalizeExtraRepoScopeDeclaration({ repo: 'rel/path', scope_paths: [] }).ok).toBe(false);
      expect(normalizeExtraRepoScopeDeclaration({ repo: WORLD, scope_paths: ['/abs'] }).ok).toBe(false);
      expect(normalizeExtraRepoScopeDeclaration({ repo: WORLD, scope_paths: ['../out'] }).ok).toBe(false);
      expect(normalizeExtraRepoScopeDeclaration({ repo: WORLD, scope_paths: ['a/*.ts'] }).ok).toBe(false);
      expect(normalizeExtraRepoScopeDeclaration({ repo: `${WORLD}/.git/x`, scope_paths: [] }).ok).toBe(false);
      expect(normalizeExtraRepoScopeDeclaration({ repo: WORLD }).ok).toBe(false);
    });

    it('一批声明里任一条不合法 ⇒ 整批不合法（不留半截）', () => {
      const result = normalizeExtraRepoScopeDeclarations([
        { repo: WORLD, scope_paths: ['assets'] },
        { repo: 'relative', scope_paths: [] },
      ]);
      expect(result.ok).toBe(false);
    });
  });
});

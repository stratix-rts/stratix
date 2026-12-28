/**
 * 文件职责：repo-ownership 纯函数单测（@since task_1798354347777_3 · 派单合同 target_repo）。
 *
 * 钉子：清单读取分档（ok / missing / unreadable / invalid + env 覆盖）、归属判定
 * （精确命中 + 前缀覆盖面 + unlisted）、交叉校验（world 单拦纯 server 前缀；
 * server 单拦 world 专属文件；混合前缀与 unlisted 放行；清单判不了 fail-open；
 * docs 单（@since task_1798415991026_31）否定式判据：清单列到的代码面一条不受理、混合也拒、
 * 清单外文档面放行；词表 / 归属表 / 标签表三处都带 docs 键且与 core/dispatch 单源同名）。
 * 全部走注入 reader，不触真仓文件。
 */

import {
  TARGET_REPO_LABELS,
  TARGET_REPO_OWNERSHIP,
  TARGET_REPO_VALUES,
  classifyPaths,
  loadRepoOwnershipManifest,
  validateOwnershipAgainstTarget,
  type RepoOwnershipManifest,
} from '../repo-ownership';

/** 注入清单时统一指路 env（loader 缺省会拼 <repoRoot>/scripts/...，注入 reader 认不出）。 */
const FIXTURE_MANIFEST_PATH = '/repo/scripts/repo-split/manifest.json';
const FIXTURE_ENV = { STRATIX_REPO_SPLIT_MANIFEST: FIXTURE_MANIFEST_PATH };

/** 注入 reader：只认清单文件路径本身（loader 问的就是它），其余一律不存在。 */
const readerOf = (entries: Record<string, string>) => (filePath: string) =>
  filePath === FIXTURE_MANIFEST_PATH
    ? { status: 0 as const, content: JSON.stringify({ files: Object.entries(entries).map(([p, o]) => ({ path: p, ownership: o })) }) }
    : { status: 2 as const, content: null };

describe('repo-ownership 清单读取（loadRepoOwnershipManifest）', () => {
  it('读到合法清单 ⇒ ok + 逐文件映射', () => {
    const manifest = loadRepoOwnershipManifest('/repo', readerOf({ 'src/hud/a.ts': 'stratix-world' }), FIXTURE_ENV);
    expect(manifest).toMatchObject({ kind: 'ok' });
    if (manifest.kind === 'ok') expect(manifest.entries.get('src/hud/a.ts')).toBe('stratix-world');
  });

  it('文件不存在 ⇒ missing；坏 JSON ⇒ unreadable；形状坏 ⇒ invalid（全部不抛）', () => {
    expect(loadRepoOwnershipManifest('/repo', () => ({ status: 2, content: null }), FIXTURE_ENV).kind).toBe('missing');
    expect(
      loadRepoOwnershipManifest('/repo', () => ({ status: 0, content: '{not json' }), FIXTURE_ENV).kind,
    ).toBe('unreadable');
    expect(
      loadRepoOwnershipManifest('/repo', () => ({ status: 0, content: JSON.stringify({ nope: 1 }) }), FIXTURE_ENV).kind,
    ).toBe('invalid');
    expect(
      loadRepoOwnershipManifest(
        '/repo',
        () => ({ status: 0, content: JSON.stringify({ files: [{ path: 'a.ts', ownership: 'galaxy' }] }) }),
        FIXTURE_ENV,
      ).kind,
    ).toBe('invalid');
  });

  it('同一路径双归属 ⇒ invalid（归属事实源必须无歧义）', () => {
    expect(
      loadRepoOwnershipManifest(
        '/repo',
        () => ({
          status: 0,
          content: JSON.stringify({
            files: [
              { path: 'a.ts', ownership: 'server' },
              { path: 'a.ts', ownership: 'stratix-world' },
            ],
          }),
        }),
        FIXTURE_ENV,
      ).kind,
    ).toBe('invalid');
  });

  it('env 覆盖生效：STRATIX_REPO_SPLIT_MANIFEST 指路替代缺省位置', () => {
    const calls: string[] = [];
    const reader = (filePath: string) => {
      calls.push(filePath);
      return { status: 2 as const, content: null };
    };
    loadRepoOwnershipManifest('/repo', reader, { STRATIX_REPO_SPLIT_MANIFEST: '/elsewhere/m.json' });
    expect(calls).toEqual(['/elsewhere/m.json']);
  });
});

describe('repo-ownership 判定与交叉校验（classifyPaths / validateOwnershipAgainstTarget）', () => {
  const manifest = loadRepoOwnershipManifest(
    '/repo',
    readerOf({
      'src/hud/app.ts': 'stratix-world',
      'src/hud/screens/main.ts': 'stratix-world',
      'src/db/store.ts': 'server',
      'src/db/migrate.ts': 'server',
      'src/app/mixed.ts': 'server',
      'src/app/shared.ts': 'stratix-world',
    }),
    FIXTURE_ENV,
  );
  if (manifest.kind !== 'ok') throw new Error('夹具清单必须合法');

  it('classifyPaths：精确命中 + 前缀覆盖面 + unlisted', () => {
    const result = classifyPaths(['src/hud/app.ts', 'src/hud', 'src/app', 'docs/new-thing.md'], manifest);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const byPath = new Map(result.results.map((entry) => [entry.path, entry]));
    expect(byPath.get('src/hud/app.ts')?.exactOwnership).toBe('stratix-world');
    const hudPrefix = byPath.get('src/hud');
    expect(hudPrefix?.exactOwnership).toBeNull();
    expect(hudPrefix?.underCounts['stratix-world']).toBe(2);
    const mixed = byPath.get('src/app');
    expect(mixed?.underCounts['server']).toBe(1);
    expect(mixed?.underCounts['stratix-world']).toBe(1);
    expect(byPath.get('docs/new-thing.md')?.underCounts['server']).toBe(0);
  });

  it('world 单：纯 server 前缀拒（含仓归属与建议）；纯 world / 混合 / unlisted 放行', () => {
    // 纯其它归属的前缀 ⇒ 拒（报错含归属词 + 建议改派 target_repo=server）。
    expect(validateOwnershipAgainstTarget({ targetRepo: 'world', allowedPaths: ['src/db'], manifest })).toMatchObject({
      ok: false,
      ownership: 'server',
    });
    // 纯本仓前缀 / 混合前缀 / 全 unlisted ⇒ 放行（混合前缀判死会卡死存量派单流 —— 定案口径）。
    expect(
      validateOwnershipAgainstTarget({ targetRepo: 'world', allowedPaths: ['src/hud', 'src/app', 'README.md'], manifest }),
    ).toMatchObject({ ok: true, checked: true });
  });

  it('server 单：world 专属文件拒；混合前缀与 server 文件放行', () => {
    // 精确命中 world 专属文件 ⇒ 拒（建议改派 world）。
    expect(
      validateOwnershipAgainstTarget({ targetRepo: 'server', allowedPaths: ['src/hud/app.ts'], manifest }),
    ).toMatchObject({ ok: false, ownership: 'stratix-world' });
    expect(
      validateOwnershipAgainstTarget({ targetRepo: 'server', allowedPaths: ['src/db', 'src/app'], manifest }),
    ).toMatchObject({ ok: true, checked: true });
  });

  it('清单判不了 ⇒ fail-open（checked:false，受理链放行）', () => {
    const missing: RepoOwnershipManifest = { kind: 'missing', filePath: '/x', reason: '文件不存在' };
    expect(validateOwnershipAgainstTarget({ targetRepo: 'world', allowedPaths: ['src/db'], manifest: missing })).toMatchObject({
      ok: true,
      checked: false,
    });
  });

  it('docs 线：词表 / 归属表 / 标签表三处带 docs 键（Record 钉死漏键），与 core/dispatch 单源同名', () => {
    expect(TARGET_REPO_VALUES).toEqual(['server', 'world', 'docs']);
    expect(Object.keys(TARGET_REPO_OWNERSHIP).sort()).toEqual(['docs', 'server', 'world']);
    expect(TARGET_REPO_OWNERSHIP.docs).toBe('docs');
    expect(TARGET_REPO_LABELS.docs).toContain('docs/product-atlas');
  });

  it('docs 单：清单列到的代码面一条不受理（精确命中 / 纯前缀 / 混合前缀都拒，报错含归属与改派建议）', () => {
    // 精确命中：清单里没有 docs 词 ⇒ 命中即违规，归属词 = 那条清单事实。
    const exact = validateOwnershipAgainstTarget({ targetRepo: 'docs', allowedPaths: ['src/db/store.ts'], manifest });
    expect(exact).toMatchObject({ ok: false, checked: true, ownership: 'server', path: 'src/db/store.ts' });
    if (exact.ok) return;
    expect(exact.reason).toContain('target_repo=docs');
    expect(exact.reason).toContain('target_repo=server');
    expect(exact.reason).toContain('docs/**');
    // 纯前缀（world 归属）⇒ 同样拒，建议改派 world。
    expect(validateOwnershipAgainstTarget({ targetRepo: 'docs', allowedPaths: ['src/hud'], manifest })).toMatchObject({
      ok: false,
      ownership: 'stratix-world',
    });
    // 混合前缀（src/app：server + stratix-world）⇒ **也拒** —— world 线的「混合不判死」宽口径不套给文档线。
    expect(validateOwnershipAgainstTarget({ targetRepo: 'docs', allowedPaths: ['src/app'], manifest })).toMatchObject({
      ok: false,
      ownership: 'server',
    });
  });

  it('docs 单：清单外的文档面放行（docs/** 、reports/weak-model 战报、README）', () => {
    expect(
      validateOwnershipAgainstTarget({
        targetRepo: 'docs',
        allowedPaths: ['docs/integration-swimlanes.md', 'docs', 'reports/weak-model', 'README.md'],
        manifest,
      }),
    ).toEqual({ ok: true, checked: true });
    // 文档面与代码面同给 ⇒ 只拦代码那条，文档那条不连坐（报错点名的是代码路径）。
    expect(
      validateOwnershipAgainstTarget({ targetRepo: 'docs', allowedPaths: ['docs/x.md', 'src/db'], manifest }),
    ).toMatchObject({ ok: false, path: 'src/db', ownership: 'server' });
  });

  it('docs 单：清单判不了 ⇒ fail-open（与 server / world 同宽）', () => {
    const missing: RepoOwnershipManifest = { kind: 'missing', filePath: '/x', reason: '文件不存在' };
    expect(validateOwnershipAgainstTarget({ targetRepo: 'docs', allowedPaths: ['src/db'], manifest: missing })).toMatchObject({
      ok: true,
      checked: false,
    });
  });

  it('既有两线的判定不因 docs 键入场而变（回归钉：world 混合放行 / server 混合放行）', () => {
    expect(validateOwnershipAgainstTarget({ targetRepo: 'world', allowedPaths: ['src/app'], manifest })).toEqual({
      ok: true,
      checked: true,
    });
    expect(validateOwnershipAgainstTarget({ targetRepo: 'server', allowedPaths: ['src/app', 'src/db'], manifest })).toEqual({
      ok: true,
      checked: true,
    });
  });
});

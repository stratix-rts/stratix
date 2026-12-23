/**
 * 文件职责：面树自检未知文件**分型判定**单测（★ R5 · mission_1798002913055_2）。
 *
 * 被测对象：scripts/lib/backend-face-classify.ts（零 I/O 纯判定模块）。
 * 钉的是四件事：
 *   1. **物化副本豁免型**：候选命中 dev-fallback 物化目标路径 ⇒ materializedCopies
 *      （2026-12-23 拒启事故的正型：planet-bundle 物化副本不得判死）；
 *   2. **源码漂移判死型**：其余候选 ⇒ unknownDrift（门禁语义不放宽，判死维持）；
 *   3. **防御分支**：候选已在 manifest 收录集合（调用方过滤失效）⇒ 仍按漂移判死
 *      （豁免只认物化清单一条路，宁可误红不漏放）；
 *   4. **清单解析口径**：buildMaterializedTargetMap 对损坏条目（缺 path / 非对象 /
 *      files 非数组 / 非 object 根）逐条跳过 ⇒ 清单损坏时无豁免，不误豁免。
 *
 * why 直接 import 而不走子进程：被测模块是零 I/O 纯函数 .ts（jest/ts-jest 按 import
 *   解析进编译面，同 scripts/lib/fx-pipeline.ts 先例）；I/O 行为（读清单、接线）
 *   由 tests/contract/backend-face-materialized-exempt.test.ts 的临时树真脚本用例兜住。
 */

import {
  buildMaterializedTargetMap,
  buildWorldAllowlistMap,
  classifyUnknownFiles,
  worldArtifactStem,
} from '../../scripts/lib/backend-face-classify';

describe('面树自检未知文件分型（★ R5 · mission_1798002913055_2）', () => {
  const materializedTargets = new Map<string, string>([
    ['src/world/planet-bundle/scene-a.ts', 'src/world/planet-bundle/scene-a.ts'],
    ['src/hud/components/battlefield-task-dialog/battlefield-task-dialog.ts', 'src/hud/components/battlefield-task-dialog/battlefield-task-dialog.ts'],
  ]);

  it('物化副本豁免型：对账命中 ⇒ materializedCopies，不判死', () => {
    const result = classifyUnknownFiles({
      candidatePaths: [
        'src/world/planet-bundle/scene-a.ts',
        'src/hud/components/battlefield-task-dialog/battlefield-task-dialog.ts',
      ],
      manifestPaths: new Set<string>(),
      materializedTargets,
    });
    expect(result.unknownDrift).toEqual([]);
    expect(result.materializedCopies).toEqual([
      'src/hud/components/battlefield-task-dialog/battlefield-task-dialog.ts',
      'src/world/planet-bundle/scene-a.ts',
    ]);
  });

  it('源码漂移判死型：未登记候选 ⇒ unknownDrift（门禁语义不放宽）', () => {
    const result = classifyUnknownFiles({
      candidatePaths: ['src/world/planet-bundle/evil.ts', 'src/hud/mystery.ts'],
      manifestPaths: new Set<string>(),
      materializedTargets,
    });
    expect(result.materializedCopies).toEqual([]);
    expect(result.unknownDrift).toEqual(['src/hud/mystery.ts', 'src/world/planet-bundle/evil.ts']);
  });

  it('两型混合：同批候选各归各型，输出按字典序可复现（豁免清单要进报告）', () => {
    const result = classifyUnknownFiles({
      candidatePaths: [
        'src/world/planet-bundle/evil.ts',
        'src/world/planet-bundle/scene-a.ts',
        'src/world/zz-drift.ts',
      ],
      manifestPaths: new Set<string>(),
      materializedTargets,
    });
    expect(result.materializedCopies).toEqual(['src/world/planet-bundle/scene-a.ts']);
    expect(result.unknownDrift).toEqual(['src/world/planet-bundle/evil.ts', 'src/world/zz-drift.ts']);
  });

  it('防御分支：候选已在 manifest 收录集合（调用方过滤失效）⇒ 仍判死，豁免只认物化清单', () => {
    const result = classifyUnknownFiles({
      candidatePaths: ['src/world/already-in-manifest.ts', 'src/world/planet-bundle/scene-a.ts'],
      manifestPaths: new Set<string>(['src/world/already-in-manifest.ts']),
      materializedTargets,
    });
    expect(result.materializedCopies).toEqual(['src/world/planet-bundle/scene-a.ts']);
    expect(result.unknownDrift).toEqual(['src/world/already-in-manifest.ts']);
  });

  it('空候选 ⇒ 两型皆空（无候选即无判定，不产生噪声）', () => {
    const result = classifyUnknownFiles({
      candidatePaths: [],
      manifestPaths: new Set<string>(),
      materializedTargets,
    });
    expect(result.materializedCopies).toEqual([]);
    expect(result.unknownDrift).toEqual([]);
  });
});

describe('buildMaterializedTargetMap：dev-fallback-manifest 条目 → 目标路径映射', () => {
  it('正常清单形状（path/source/sourceBlob）⇒ 逐条入映射，source 缺失记 null', () => {
    const manifest = {
      schemaVersion: 1,
      worldRoot: 'stratix-world',
      files: [
        { path: 'src/electron/main.ts', source: 'src/electron/main.ts', sourceBlob: 'aa'.repeat(20) },
        { path: 'src/hud/README.md', source: null },
      ],
    };
    const map = buildMaterializedTargetMap(manifest);
    expect(map.size).toBe(2);
    expect(map.get('src/electron/main.ts')).toBe('src/electron/main.ts');
    expect(map.get('src/hud/README.md')).toBeNull();
  });

  it('损坏条目逐条跳过：缺 path / path 非字符串 / 条目非对象，宁可无豁免不误豁免', () => {
    const manifest = {
      files: [
        { source: 'no-path-entry.ts' },
        { path: 42, source: 'numeric-path.ts' },
        null,
        'not-an-object',
        { path: 'src/ok.ts', source: 'src/ok.ts' },
      ],
    };
    const map = buildMaterializedTargetMap(manifest);
    expect(map.size).toBe(1);
    expect(map.has('src/ok.ts')).toBe(true);
  });

  it('结构级损坏：files 非数组 / 根非对象 / null ⇒ 空映射（无豁免 ⇒ 判死口径不放宽）', () => {
    expect(buildMaterializedTargetMap({ files: 'not-an-array' }).size).toBe(0);
    expect(buildMaterializedTargetMap('string-root').size).toBe(0);
    expect(buildMaterializedTargetMap(null).size).toBe(0);
    expect(buildMaterializedTargetMap(undefined).size).toBe(0);
    expect(buildMaterializedTargetMap(42).size).toBe(0);
  });
});

describe('world 显式允许清单解析（★ R6 · task_1798047484380_9）', () => {
  it('产物族归一到模块主干名：.js / .d.ts / .js.map / .d.ts.map 同属一个模块', () => {
    expect(worldArtifactStem('dist/world/legit.js')).toBe('dist/world/legit');
    expect(worldArtifactStem('dist/world/legit.d.ts')).toBe('dist/world/legit');
    expect(worldArtifactStem('dist/world/legit.js.map')).toBe('dist/world/legit');
    expect(worldArtifactStem('dist/world/legit.d.ts.map')).toBe('dist/world/legit');
    // 非产物族后缀原样返回（不误伤）。
    expect(worldArtifactStem('dist/world/legit.json')).toBe('dist/world/legit.json');
  });

  it('点名条目 → 模块主干名 → 理由（可审计）', () => {
    const map = buildWorldAllowlistMap({
      entries: [
        { dist: 'dist/world/legit.js', reason: '入口确实 require 它' },
        { dist: 'dist/app/main/onboarding-host.d.ts' },
      ],
    });
    expect(map.size).toBe(2);
    expect(map.get('dist/world/legit')).toBe('入口确实 require 它');
    // 缺 reason ⇒ 空串（调用方打印「（理由：）」时可分辨「没写理由」）
    expect(map.get('dist/app/main/onboarding-host')).toBe('');
  });

  it('损坏清单 / 损坏条目 ⇒ 零豁免（判死口径不放宽）', () => {
    expect(buildWorldAllowlistMap({ entries: 'not-an-array' }).size).toBe(0);
    expect(buildWorldAllowlistMap('string-root').size).toBe(0);
    expect(buildWorldAllowlistMap(null).size).toBe(0);
    expect(buildWorldAllowlistMap(undefined).size).toBe(0);
    expect(buildWorldAllowlistMap(42).size).toBe(0);
    // 条目级损坏逐条跳过：缺 dist / dist 非字符串 / 条目非对象。
    const map = buildWorldAllowlistMap({
      entries: [{ reason: 'no-dist' }, { dist: 42 }, null, 'not-an-object', { dist: 'dist/ok.js' }],
    });
    expect(map.size).toBe(1);
    expect(map.has('dist/ok')).toBe(true);
  });
});

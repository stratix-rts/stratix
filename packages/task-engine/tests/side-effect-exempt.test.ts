import {
  CLI_CRASH_BUT_GATES_GREEN,
  cliCrashReviewReason,
  excludePresetPaths,
  matchesSideEffectExemptPath,
  normalizeTaskDeliveryContract,
  selectSideEffectExemptPaths,
  type CliCrashPostMortemEvidence,
} from '@stratix-rts/task-engine';

describe('sideEffectExemptPaths 契约归一（@since task_1798322048567_1）', () => {
  it('归一保留 sideEffectExemptPaths 键（去尾斜杠），与既有全形状断言同形', () => {
    expect(normalizeTaskDeliveryContract({
      allowedPaths: ['src/app'],
      forbiddenPaths: [],
      verificationCommands: ['npm test'],
      sideEffectExemptPaths: [' scripts/repo-split/dev-fallback-manifest.json '],
    })).toEqual({
      allowedPaths: ['src/app'],
      forbiddenPaths: [],
      verificationCommands: ['npm test'],
      sideEffectExemptPaths: ['scripts/repo-split/dev-fallback-manifest.json'],
    });
  });

  it('未登记 sideEffectExemptPaths ⇒ 归一产物不出键（形状逐字节不变）', () => {
    const contract = normalizeTaskDeliveryContract({
      allowedPaths: ['src/app'],
      forbiddenPaths: [],
      verificationCommands: ['npm test'],
    });
    expect('sideEffectExemptPaths' in contract).toBe(false);
  });

  it('presetPaths 与 sideEffectExemptPaths 互不干扰（各自条件保留）', () => {
    const contract = normalizeTaskDeliveryContract({
      allowedPaths: ['src/app'],
      forbiddenPaths: [],
      verificationCommands: ['npm test'],
      presetPaths: ['.kling-home'],
      sideEffectExemptPaths: ['scripts/repo-split/dev-fallback-manifest.json'],
    });
    expect(contract.presetPaths).toEqual(['.kling-home']);
    expect(contract.sideEffectExemptPaths).toEqual(['scripts/repo-split/dev-fallback-manifest.json']);
  });
});

describe('matchesSideEffectExemptPath（段前缀语义，与 presetPaths 同一把尺）', () => {
  const exempts = ['scripts/repo-split/dev-fallback-manifest.json', 'reports/tmp'];

  it('文件条目逐字相等命中，深层子路径不误命中文件条目', () => {
    expect(matchesSideEffectExemptPath('scripts/repo-split/dev-fallback-manifest.json', exempts)).toBe(true);
    expect(matchesSideEffectExemptPath('scripts/repo-split/dev-fallback-manifest.json.bak', exempts)).toBe(false);
  });

  it('目录条目命中目录内文件与深层子路径', () => {
    expect(matchesSideEffectExemptPath('reports/tmp', exempts)).toBe(true);
    expect(matchesSideEffectExemptPath('reports/tmp/dump.json', exempts)).toBe(true);
    expect(matchesSideEffectExemptPath('reports/tmp/sub/deep/dump.json', exempts)).toBe(true);
  });

  it('段前缀不误伤同名兄弟路径（reports/tmp2 / reports/tmp-backup）', () => {
    expect(matchesSideEffectExemptPath('reports/tmp2/dump.json', exempts)).toBe(false);
    expect(matchesSideEffectExemptPath('reports/tmp-backup', exempts)).toBe(false);
  });

  it('豁免清单之外的文件不命中', () => {
    expect(matchesSideEffectExemptPath('src/app/index.ts', exempts)).toBe(false);
  });
});

describe('selectSideEffectExemptPaths（收尾恢复面与 G2 枚举点共用的切分件）', () => {
  const files = ['scripts/repo-split/dev-fallback-manifest.json', 'src/app/index.ts', 'reports/tmp/dump.json'];

  it('未登记（undefined / 空数组）⇒ 全部归 others、零命中（零回归腿）', () => {
    expect(selectSideEffectExemptPaths(files, undefined)).toEqual({ hits: [], others: files });
    expect(selectSideEffectExemptPaths(files, [])).toEqual({ hits: [], others: files });
  });

  it('命中切分：hits 顺序与入参一致，others 保留非命中条目', () => {
    const scan = selectSideEffectExemptPaths(files, ['scripts/repo-split/dev-fallback-manifest.json']);
    expect(scan.hits).toEqual(['scripts/repo-split/dev-fallback-manifest.json']);
    expect(scan.others).toEqual(['src/app/index.ts', 'reports/tmp/dump.json']);
  });

  it('与 presetPaths 的 excludePresetPaths 语义同构（各自清单互不影响）', () => {
    const presetScan = excludePresetPaths(files, ['.kling-home']);
    const exemptScan = selectSideEffectExemptPaths(files, ['reports/tmp']);
    // preset 未登记 ⇒ 零排除；豁免命中只吃 reports/tmp，不吞业务文件。
    expect(presetScan.excluded).toEqual([]);
    expect(exemptScan.hits).toEqual(['reports/tmp/dump.json']);
    expect(exemptScan.others).toContain('src/app/index.ts');
  });
});

// ── 崩溃改判的「交付非空」看豁免剔除前原始清单（@since task_1798358468023_17 · 事故 task_1798357579116_14）──
//
// 事故：合同把唯一交付路径误登记进 sideEffectExemptPaths ⇒ G2 枚举点剔除 ⇒ changes=[]；
//   验尸门禁绿却因 changes 见空不给崩溃改判标注（与 completed 零改动门同一族误杀）。
// 口径：判据 ③「交付非空」改看剔除前原始清单（preExemptionChanges）；老审计没有这个键 ⇒
//   退回 changes，既有判定逐字不变。
describe('cliCrashReviewReason · 交付非空看豁免剔除前原始清单', () => {
  function crashPostMortem(preExemptionChanges?: readonly string[]): CliCrashPostMortemEvidence {
    return {
      status: 'passed',
      failureCode: null,
      changes: [],
      // 与真实审计同形：零命中不出键（形状不变纪律）。
      ...(preExemptionChanges !== undefined ? { preExemptionChanges } : {}),
    };
  }

  it('豁免命中 = 唯一交付路径 ⇒ 验尸绿 + 原始清单非空 ⇒ 仍给崩溃改判标注', () => {
    const postMortem = crashPostMortem(['reports/weak-model/task_1798357579116_14.md']);
    expect(cliCrashReviewReason('cli_error', postMortem)).toBe(CLI_CRASH_BUT_GATES_GREEN);
    expect(cliCrashReviewReason('nonzero_exit', postMortem)).toBe(CLI_CRASH_BUT_GATES_GREEN);
  });

  it('剔除前清单也为空 / 无该键（老审计）⇒ 无标注（既有口径逐字不变）', () => {
    expect(cliCrashReviewReason('cli_error', crashPostMortem([]))).toBeNull();
    expect(cliCrashReviewReason('cli_error', crashPostMortem())).toBeNull();
  });
});

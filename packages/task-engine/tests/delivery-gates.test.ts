import {
  auditDeliverySize,
  auditTaskWriteScope,
  auditUntrackedDeliveryFiles,
  normalizeRepoRelativePath,
  normalizeTaskDeliveryContract,
  supplementTaskAllowedPaths,
  taskDeliveryFailureText,
  taskFailureCode,
  UNTRACKED_NOT_COMMITTED_FAILURE_PREFIX,
  type TaskDeliveryAudit,
  type TaskDeliveryAuditWithSizeGuard,
  type TaskDeliveryReview,
} from '@stratix-rts/task-engine';

describe('G1 delivery contract', () => {
  it('normalizes directory slashes and verification commands', () => {
    expect(normalizeTaskDeliveryContract({
      allowedPaths: [' src/app/ '], forbiddenPaths: ['src/app/.gitkeep'],
      verificationCommands: [' npm test '],
    })).toEqual({
      allowedPaths: ['src/app'], forbiddenPaths: ['src/app/.gitkeep'],
      verificationCommands: ['npm test'],
    });
  });

  it('expands trailing directory globs and keeps prefix matching semantics', () => {
    const contract = normalizeTaskDeliveryContract({
      allowedPaths: [' packages/task-engine/tests/**/ '],
      forbiddenPaths: ['packages/task-engine/tests/fixtures/**'],
      verificationCommands: ['npm test'],
    });
    expect(contract).toEqual({
      allowedPaths: ['packages/task-engine/tests'],
      forbiddenPaths: ['packages/task-engine/tests/fixtures'],
      verificationCommands: ['npm test'],
    });
    expect(auditTaskWriteScope([
      'packages/task-engine/tests/delivery-gates.test.ts',
      'packages/task-engine/tests/nested/case.test.ts',
    ], contract)).toMatchObject({ status: 'passed', violations: [] });
    expect(auditTaskWriteScope([
      'packages/task-engine/tests/fixtures/case.ts',
      'packages/task-engine/src/delivery-gates.ts',
    ], contract)).toMatchObject({
      status: 'failed',
      violations: [
        'packages/task-engine/src/delivery-gates.ts',
        'packages/task-engine/tests/fixtures/case.ts',
      ],
    });
  });

  it.each(['dir/*.ts', 'dir/?', 'dir/**/tests', 'dir/**.ts', '**', 'dir/**/**'])(
    'rejects unsupported glob path %s and names the offending entry',
    (candidate) => {
      const normalize = () => normalizeTaskDeliveryContract({
        allowedPaths: ['src', candidate], forbiddenPaths: [], verificationCommands: ['npm test'],
      });
      expect(normalize).toThrow(candidate);
      expect(normalize).toThrow('纯前缀');
    },
  );

  it('defaults empty delivery to rejected and preserves explicit true', () => {
    const legacy = normalizeTaskDeliveryContract({
      allowedPaths: ['src'], forbiddenPaths: [], verificationCommands: ['npm test'],
    });
    expect(legacy.allowEmptyDelivery ?? false).toBe(false);
    expect(normalizeTaskDeliveryContract({ ...legacy, allowEmptyDelivery: false }))
      .toMatchObject({ allowEmptyDelivery: false });
    expect(normalizeTaskDeliveryContract({ ...legacy, allowEmptyDelivery: true }))
      .toMatchObject({ allowEmptyDelivery: true });
  });

  it('rejects empty contracts and commands', () => {
    expect(() => normalizeTaskDeliveryContract({
      allowedPaths: [], forbiddenPaths: [], verificationCommands: ['npm test'],
    })).toThrow('allowedPaths');
    expect(() => normalizeTaskDeliveryContract({
      allowedPaths: ['src'], forbiddenPaths: [], verificationCommands: [],
    })).toThrow('verificationCommands');
    expect(() => normalizeTaskDeliveryContract({
      allowedPaths: ['src'], forbiddenPaths: [], verificationCommands: ['  '],
    })).toThrow('verificationCommands');
  });

  it.each(['', '.', '..', '../escape', 'src/../escape', '/absolute', 'C:/absolute',
    'src\\escape', '.git', 'src/.git/config', 'src//file', 'src/./file'])(
    'rejects invalid repo-relative path %s',
    (candidate) => expect(() => normalizeRepoRelativePath(candidate)).toThrow(),
  );
});

describe('G2 allowedPaths supplement', () => {
  const contract = {
    allowedPaths: ['src/app'],
    forbiddenPaths: ['src/app/blocked.ts'],
    verificationCommands: ['npm test'],
  };

  it('normalizes and incrementally merges paths without removing existing entries', () => {
    expect(supplementTaskAllowedPaths(contract, [' src/shared/ ', 'src/app', 'src/shared']))
      .toEqual({
        contract: {
          allowedPaths: ['src/app', 'src/shared'],
          forbiddenPaths: ['src/app/blocked.ts'],
          verificationCommands: ['npm test'],
        },
        addedPaths: ['src/shared'],
      });
  });

  it('rejects an empty supplement and invalid paths before changing the contract', () => {
    expect(() => supplementTaskAllowedPaths(contract, [])).toThrow('allowed_paths');
    expect(() => supplementTaskAllowedPaths(contract, ['../escape'])).toThrow('路径');
    expect(contract).toEqual({
      allowedPaths: ['src/app'],
      forbiddenPaths: ['src/app/blocked.ts'],
      verificationCommands: ['npm test'],
    });
  });

  it('does not let a supplement override forbidden paths', () => {
    const { contract: supplemented } = supplementTaskAllowedPaths(contract, ['src']);
    expect(auditTaskWriteScope(['src/app/blocked.ts', 'src/shared/new.ts'], supplemented))
      .toMatchObject({ status: 'failed', violations: ['src/app/blocked.ts'] });
  });
});

describe('G2 write scope audit', () => {
  it('allows exact files and descendants but not similar prefixes', () => {
    const contract = { allowedPaths: ['src/app', 'scripts/tool.py'], forbiddenPaths: [] };
    expect(auditTaskWriteScope(['src/app', 'src/app/new.ts', 'scripts/tool.py'], contract))
      .toMatchObject({ status: 'passed', violations: [] });
    expect(auditTaskWriteScope(['src/application/no.ts', 'scripts/tool.py.map'], contract))
      .toMatchObject({ status: 'failed', violations: ['scripts/tool.py.map', 'src/application/no.ts'] });
  });

  it('gives forbidden paths priority over allowed paths', () => {
    expect(auditTaskWriteScope(['src/app/blocked.ts'], {
      allowedPaths: ['src/app'], forbiddenPaths: ['src/app/blocked.ts'],
    })).toMatchObject({ status: 'failed', violations: ['src/app/blocked.ts'] });
  });

  it('sorts and deduplicates every disallowed changed path', () => {
    expect(auditTaskWriteScope(['z.ts', 'a.ts', 'z.ts'], {
      allowedPaths: ['src'], forbiddenPaths: [],
    })).toMatchObject({ status: 'failed', violations: ['a.ts', 'z.ts'] });
  });
});

describe('G2 node_modules failure code', () => {
  it('formats the new failure with the audited real directory path', () => {
    const review: TaskDeliveryReview = {
      status: 'failed',
      failureCode: 'node_modules_real_directory',
      auditPath: '/tmp/delivery.json',
      audit: {
        version: 1,
        taskId: 'task_node_modules',
        status: 'failed',
        failureCode: 'node_modules_real_directory',
        baseCommit: 'base',
        headCommit: 'head',
        changes: [],
        verificationCommands: ['true'],
        verification: [],
        writeScope: { status: 'passed', allowedPaths: ['src'], forbiddenPaths: [], violations: [] },
        nodeModules: {
          status: 'real_directory',
          path: '/tmp/worktree/node_modules',
          exemption: null,
        },
        auditPath: '/tmp/delivery.json',
        startedAt: '2026-12-13T00:00:00.000Z',
        endedAt: '2026-12-13T00:00:00.000Z',
      },
    };

    expect(taskDeliveryFailureText(review)).toContain('依赖实目录未登记豁免：/tmp/worktree/node_modules');
  });
});

// ── G2 交付体积守卫（task_1797390045006_1 · 事故 GH001）────────────────────────────────
describe('G2 delivery size guard', () => {
  it('flags per-file violations sorted by bytes desc then path asc, and sums totalBytes', () => {
    const audit = auditDeliverySize(
      [
        { path: 'b/dump.bin', bytes: 30 },
        { path: 'a/dump.bin', bytes: 30 },
        { path: 'small.txt', bytes: 1 },
      ],
      { fileLimitBytes: 10, totalLimitBytes: 1000 },
    );
    expect(audit.status).toBe('failed');
    expect(audit.violations).toEqual([
      { path: 'a/dump.bin', bytes: 30, limitBytes: 10 },
      { path: 'b/dump.bin', bytes: 30, limitBytes: 10 },
    ]);
    expect(audit.totalBytes).toBe(61);
  });

  it('fails on total size even when every file is under the per-file limit', () => {
    const audit = auditDeliverySize(
      [{ path: 'a.bin', bytes: 6 }, { path: 'b.bin', bytes: 6 }],
      { fileLimitBytes: 10, totalLimitBytes: 10 },
    );
    expect(audit.status).toBe('failed');
    expect(audit.violations).toEqual([]);
    expect(audit.totalBytes).toBe(12);
  });

  it('passes when everything is small', () => {
    expect(auditDeliverySize([{ path: 'ok.txt', bytes: 3 }], {
      fileLimitBytes: 10, totalLimitBytes: 10,
    })).toEqual({
      status: 'passed', fileLimitBytes: 10, totalLimitBytes: 10, totalBytes: 3, violations: [],
    });
  });

  it('normalizes allowLargeFiles round-trip and omits the key when unset', () => {
    expect(normalizeTaskDeliveryContract({
      allowedPaths: ['src'], forbiddenPaths: [], verificationCommands: ['true'],
    })).toEqual({ allowedPaths: ['src'], forbiddenPaths: [], verificationCommands: ['true'] });
    expect(normalizeTaskDeliveryContract({
      allowedPaths: ['src'], forbiddenPaths: [], verificationCommands: ['true'],
      allowLargeFiles: true,
    })).toEqual({
      allowedPaths: ['src'], forbiddenPaths: [], verificationCommands: ['true'],
      allowLargeFiles: true,
    });
  });

  it('maps the 交付体积超限 prefix to size_limit_exceeded and formats the violation list', () => {
    const audit: TaskDeliveryAuditWithSizeGuard = {
        version: 1,
        taskId: 'task_size',
        status: 'failed',
        failureCode: 'size_limit_exceeded',
        baseCommit: 'base',
        headCommit: 'head',
        changes: [],
        verificationCommands: ['true'],
        verification: [],
        writeScope: { status: 'passed', allowedPaths: ['src'], forbiddenPaths: [], violations: [] },
        sizeGuard: {
          status: 'failed',
          fileLimitBytes: 10,
          totalLimitBytes: 100,
          totalBytes: 61,
          violations: [{ path: 'dump.bin', bytes: 61, limitBytes: 10 }],
        },
        auditPath: '/tmp/delivery.json',
        startedAt: '2026-12-16T00:00:00.000Z',
        endedAt: '2026-12-16T00:00:00.000Z',
    };
    const review: TaskDeliveryReview = {
      status: 'failed',
      failureCode: 'size_limit_exceeded',
      auditPath: '/tmp/delivery.json',
      audit,
    };
    expect(taskFailureCode({ status: 'failed', output: taskDeliveryFailureText(review) }))
      .toBe('size_limit_exceeded');
    expect(taskDeliveryFailureText(review))
      .toContain('交付体积超限：dump.bin (61 bytes > 10 bytes 阈值)');
  });
});

/**
 * 未提交文件的两堆判定（@since task_1798636931699_8 · 事故 task_1798591671078_5）。
 *
 * 事故形状：completed 登记的 head 只含文档，15 个 spike 实现仍躺在工作区没进提交，
 *   写范围审计把它们单列成「合同外未跟踪」后放行 ⇒ G2 全绿 ⇒ 空壳交付被当成完成。
 */
describe('未提交文件判定（合同内 / 合同外 / 全部已提交）', () => {
  const contract = { allowedPaths: ['src/app', 'reports/weak-model'], forbiddenPaths: ['src/app/secrets'] };

  it('分堆：合同内未提交 vs 合同外未提交（逐条点名、去重排序）', () => {
    const audit = auditUntrackedDeliveryFiles([
      'reports/weak-model/task_x.md',
      'src/app/impl.ts',
      'src/app/impl.ts',
      'spike/scene.ts',
      'src/app/secrets/key.ts',
    ], contract);
    expect(audit.status).toBe('failed');
    // 合同内（实现没进提交）⇒ 另一档失败码的输入。
    expect(audit.inScope).toEqual(['reports/weak-model/task_x.md', 'src/app/impl.ts']);
    // 合同外 + 命中 forbidden ⇒ 越界未提交（判写范围违规）。
    expect(audit.outOfScope).toEqual(['spike/scene.ts', 'src/app/secrets/key.ts']);
  });

  it('全部已提交（无未跟踪文件）⇒ passed，两堆皆空（既有 completed 语义不变）', () => {
    expect(auditUntrackedDeliveryFiles([], contract)).toEqual({
      status: 'passed', inScope: [], outOfScope: [],
    });
  });

  it('段前缀口径与写范围审计同一把尺：目录条目覆盖其下全部路径', () => {
    const audit = auditUntrackedDeliveryFiles(['src/app/deep/nested/file.ts'], contract);
    expect(audit.inScope).toEqual(['src/app/deep/nested/file.ts']);
    expect(audit.outOfScope).toEqual([]);
  });

  it('失败原因逐文件点名未提交的实现，并指引「提交」或「修正合同」', () => {
    const audit: TaskDeliveryAudit = {
      version: 1,
      taskId: 'task_untracked',
      status: 'failed',
      failureCode: 'untracked_not_committed',
      baseCommit: 'base',
      headCommit: 'head',
      changes: ['src/app/impl.ts'],
      verificationCommands: ['true'],
      verification: [],
      writeScope: { status: 'passed', allowedPaths: ['src/app'], forbiddenPaths: [], violations: [] },
      untrackedNotCommitted: ['src/app/impl.ts', 'src/app/other.ts'],
      auditPath: '/tmp/delivery.json',
      startedAt: '2026-12-30T00:00:00.000Z',
      endedAt: '2026-12-30T00:00:01.000Z',
    };
    const review: TaskDeliveryReview = {
      status: 'failed',
      failureCode: 'untracked_not_committed',
      auditPath: '/tmp/delivery.json',
      audit,
    };
    const text = taskDeliveryFailureText(review);
    expect(text).toContain('交付存在未提交实现');
    expect(text).toContain('src/app/impl.ts、src/app/other.ts');
    expect(text).toContain('提交这些文件');
    // 前缀即判据：分类码必须落 untracked_not_committed（不是泛化的 task_failed）。
    expect(taskFailureCode({ status: 'failed', output: text })).toBe('untracked_not_committed');
  });

  it('前缀互扰自证：新前缀与既有前缀互不为前缀（判定不受表内次序影响）', () => {
    const existing = [
      '零改动交付', '回合提前结束', '重启对账判死', '执行体失联', '写范围越界',
      '交付体积超限', '交付验证失败', '交付证据不完整', '验收环境不齐', '缺战报',
    ];
    for (const prefix of existing) {
      expect(UNTRACKED_NOT_COMMITTED_FAILURE_PREFIX.startsWith(prefix)).toBe(false);
      expect(prefix.startsWith(UNTRACKED_NOT_COMMITTED_FAILURE_PREFIX)).toBe(false);
    }
  });
});

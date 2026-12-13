import {
  auditTaskWriteScope,
  normalizeRepoRelativePath,
  normalizeTaskDeliveryContract,
  supplementTaskAllowedPaths,
  taskDeliveryFailureText,
  type TaskDeliveryReview,
} from '@stratix/task-engine';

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

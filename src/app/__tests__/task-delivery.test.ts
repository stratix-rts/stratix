import {
  auditTaskWriteScope,
  normalizeRepoRelativePath,
  normalizeTaskDeliveryContract,
} from '../services/task-delivery';

describe('G2 写范围纯规则', () => {
  it('精确文件与目录前缀都通过，相似前缀不串目录，untracked 同样按路径集合审计', () => {
    const contract = { allowedPaths: ['src/app', 'scripts/tool.py'], forbiddenPaths: [] };
    expect(auditTaskWriteScope(['src/app', 'src/app/nested/new.ts', 'scripts/tool.py'], contract)).toMatchObject({
      status: 'passed', violations: [],
    });
    expect(auditTaskWriteScope(['src/application/other.ts', 'scripts/tool.py.map'], contract)).toMatchObject({
      status: 'failed', violations: ['scripts/tool.py.map', 'src/application/other.ts'],
    });
  });

  it('forbidden 永远优先，即使同一路径也在 allowed', () => {
    expect(auditTaskWriteScope(['src/app/blocked.ts'], {
      allowedPaths: ['src/app'], forbiddenPaths: ['src/app/blocked.ts'],
    })).toMatchObject({ status: 'failed', violations: ['src/app/blocked.ts'] });
  });

  it.each(['', '.', '..', '../escape', 'src/../escape', '/absolute', 'C:/absolute', 'src\\escape', '.git', 'src/.git/config']) (
    '拒绝非法合同路径 %s',
    (candidate) => {
      expect(() => normalizeRepoRelativePath(candidate)).toThrow();
    },
  );

  it('允许目录尾斜杠但拒绝空 allowed 和空验证命令', () => {
    expect(normalizeTaskDeliveryContract({
      allowedPaths: ['src/app/'], forbiddenPaths: [], verificationCommands: [' npm test '],
    })).toEqual({ allowedPaths: ['src/app'], forbiddenPaths: [], verificationCommands: ['npm test'] });
    expect(() => normalizeTaskDeliveryContract({
      allowedPaths: [], forbiddenPaths: [], verificationCommands: ['npm test'],
    })).toThrow('allowedPaths');
    expect(() => normalizeTaskDeliveryContract({
      allowedPaths: ['src'], forbiddenPaths: [], verificationCommands: [],
    })).toThrow('verificationCommands');
  });
});

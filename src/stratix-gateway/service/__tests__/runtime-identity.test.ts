import { captureRuntimeIdentity, withRuntimeIdentity } from '../runtime-identity';

const COMMIT = 'a'.repeat(40);

describe('runtime identity', () => {
  it('优先使用合法的 STRATIX_GIT_COMMIT，不执行 git', () => {
    const readGitHead = jest.fn();
    const identity = captureRuntimeIdentity({
      env: { STRATIX_GIT_COMMIT: COMMIT.toUpperCase() },
      startedAt: 1234,
      readGitHead,
    });

    expect(identity).toEqual({ commit: COMMIT, startedAt: 1234 });
    expect(readGitHead).not.toHaveBeenCalled();
  });

  it.each(['', 'abc', 'g'.repeat(40), 'a'.repeat(39)])(
    '显式环境值 %j 非法时 commit=null，且不回落 git',
    (value) => {
      const readGitHead = jest.fn();
      const identity = captureRuntimeIdentity({
        env: { STRATIX_GIT_COMMIT: value },
        readGitHead,
      });

      expect(identity.commit).toBeNull();
      expect(readGitHead).not.toHaveBeenCalled();
    }
  );

  it('未提供环境值时只解析一次 git HEAD，读取身份不会重跑命令', () => {
    const readGitHead = jest.fn().mockReturnValue(`${COMMIT}\n`);
    const identity = captureRuntimeIdentity({
      env: {},
      cwd: '/repo/checkout',
      startedAt: 5678,
      readGitHead,
    });

    expect(identity.commit).toBe(COMMIT);
    expect(identity.commit).toBe(COMMIT);
    expect(identity.startedAt).toBe(5678);
    expect(readGitHead).toHaveBeenCalledTimes(1);
    expect(readGitHead).toHaveBeenCalledWith('/repo/checkout');
  });

  it('git 失败时 commit=null', () => {
    const identity = captureRuntimeIdentity({
      env: {},
      readGitHead: () => {
        throw new Error('not a git checkout');
      },
    });

    expect(identity.commit).toBeNull();
    expect(Number.isFinite(identity.startedAt)).toBe(true);
  });

  it('git 输出不是完整 commit 时 commit=null', () => {
    const identity = captureRuntimeIdentity({ env: {}, readGitHead: () => 'HEAD\n' });
    expect(identity.commit).toBeNull();
  });

  it('health 只增量添加身份字段，保留全部旧字段', () => {
    const oldHealth = {
      status: 'ok',
      timestamp: 999,
      mode: 'standalone',
      services: {
        http: 'running',
        websocket: 'running',
        dataStore: 'initialized',
        sqlite: 'initialized',
      },
    };

    expect(withRuntimeIdentity(oldHealth, { commit: COMMIT, startedAt: 1234 })).toEqual({
      ...oldHealth,
      commit: COMMIT,
      startedAt: 1234,
    });
  });
});

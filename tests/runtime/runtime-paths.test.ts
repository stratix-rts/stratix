import path from 'path';

import { resolveRuntimePaths } from '../../src/app/services/runtime-paths';

describe('runtime paths', () => {
  const cwd = path.resolve('/nonexistent/stratix-clone');
  const env = {
    XDG_DATA_HOME: '/xdg/data',
    XDG_CACHE_HOME: '/xdg/cache',
    XDG_STATE_HOME: '/xdg/state',
  } as NodeJS.ProcessEnv;

  it('uses XDG directories for a clean source checkout', () => {
    expect(resolveRuntimePaths(env, cwd, path.join(cwd, 'missing-legacy'))).toEqual({
      dataDir: path.join('/xdg/data', 'stratix'),
      cacheDir: path.join('/xdg/cache', 'stratix'),
      logDir: path.join('/xdg/state', 'stratix', 'logs'),
    });
  });

  it('honors an explicit DATA_DIR and log override', () => {
    const paths = resolveRuntimePaths({ ...env, DATA_DIR: 'local-data', STRATIX_LOG_DIR: '/logs' }, cwd);
    expect(paths.dataDir).toBe(path.join(cwd, 'local-data'));
    expect(paths.logDir).toBe('/logs');
  });
});

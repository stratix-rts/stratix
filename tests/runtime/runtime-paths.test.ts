import fs from 'fs';
import os from 'os';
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

  it('resolves service and Electron to the same absolute directory despite different cwd values', () => {
    const sharedDataDir = path.resolve('/var/lib/stratix');
    const sharedEnv = {
      ...env,
      STRATIX_DATA_DIR: sharedDataDir,
      DATA_DIR: 'legacy-relative-data',
    };
    const serviceCwd = path.resolve('/nonexistent/service-checkout');
    const electronCwd = path.resolve('/nonexistent/electron-install');

    const servicePaths = resolveRuntimePaths(
      sharedEnv,
      serviceCwd,
      path.join(serviceCwd, 'stratix-data')
    );
    const electronPaths = resolveRuntimePaths(
      sharedEnv,
      electronCwd,
      path.join(electronCwd, 'userData', 'data')
    );

    expect(path.isAbsolute(servicePaths.dataDir)).toBe(true);
    expect(servicePaths.dataDir).toBe(sharedDataDir);
    expect(electronPaths.dataDir).toBe(servicePaths.dataDir);
  });

  it('rejects a relative STRATIX_DATA_DIR instead of reintroducing cwd-dependent paths', () => {
    expect(() => resolveRuntimePaths({ ...env, STRATIX_DATA_DIR: 'local-data' }, cwd))
      .toThrow('STRATIX_DATA_DIR must be an absolute path');
  });

  it('honors an explicit DATA_DIR and log override', () => {
    const paths = resolveRuntimePaths({ ...env, DATA_DIR: 'local-data', STRATIX_LOG_DIR: '/logs' }, cwd);
    expect(paths.dataDir).toBe(path.join(cwd, 'local-data'));
    expect(paths.logDir).toBe('/logs');
  });

  it('keeps using an existing repository stratix-data directory in development', () => {
    const checkout = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-runtime-paths-'));
    const legacyDataDir = path.join(checkout, 'stratix-data');
    try {
      fs.mkdirSync(legacyDataDir);
      expect(resolveRuntimePaths(env, checkout).dataDir).toBe(legacyDataDir);
    } finally {
      fs.rmSync(checkout, { recursive: true, force: true });
    }
  });
});

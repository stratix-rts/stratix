import fs from 'fs';
import os from 'os';
import path from 'path';

export interface RuntimePaths {
  readonly dataDir: string;
  readonly cacheDir: string;
  readonly logDir: string;
}

/**
 * Resolve persistent files by platform/XDG convention. STRATIX_DATA_DIR is the shared,
 * cwd-independent override; DATA_DIR retains its legacy cwd-relative behavior. An existing
 * legacy directory wins over the platform default so upgrades keep using the current database.
 */
export function resolveRuntimePaths(
  env: NodeJS.ProcessEnv = process.env,
  cwd: string = process.cwd(),
  legacyDataDir: string = path.resolve(cwd, 'stratix-data')
): RuntimePaths {
  const home = os.homedir();
  const dataHome = env.XDG_DATA_HOME || (process.platform === 'win32'
    ? env.APPDATA || path.join(home, 'AppData', 'Roaming')
    : process.platform === 'darwin'
      ? path.join(home, 'Library', 'Application Support')
      : path.join(home, '.local', 'share'));
  const cacheHome = env.XDG_CACHE_HOME || (process.platform === 'win32'
    ? env.LOCALAPPDATA || path.join(home, 'AppData', 'Local')
    : process.platform === 'darwin'
      ? path.join(home, 'Library', 'Caches')
      : path.join(home, '.cache'));
  const stateHome = env.XDG_STATE_HOME || (process.platform === 'win32'
    ? env.LOCALAPPDATA || path.join(home, 'AppData', 'Local')
    : process.platform === 'darwin'
      ? path.join(home, 'Library', 'Application Support')
      : path.join(home, '.local', 'state'));

  const sharedDataDir = env.STRATIX_DATA_DIR;
  if (sharedDataDir && !path.isAbsolute(sharedDataDir)) {
    throw new Error('STRATIX_DATA_DIR must be an absolute path');
  }

  return {
    dataDir: sharedDataDir
      ? path.resolve(sharedDataDir)
      : env.DATA_DIR
        ? path.resolve(cwd, env.DATA_DIR)
        : fs.existsSync(legacyDataDir) ? legacyDataDir : path.join(dataHome, 'stratix'),
    cacheDir: path.join(cacheHome, 'stratix'),
    logDir: env.STRATIX_LOG_DIR || path.join(stateHome, 'stratix', 'logs'),
  };
}

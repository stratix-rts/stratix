import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

function homeDir(env) {
  return os.homedir() || env.HOME || env.USERPROFILE || process.cwd();
}

export function runtimePaths(env = process.env, cwd = process.cwd()) {
  const home = homeDir(env);
  const platform = process.platform;
  const dataHome = env.XDG_DATA_HOME ||
    (platform === 'win32' ? env.APPDATA || path.join(home, 'AppData', 'Roaming') :
      platform === 'darwin' ? path.join(home, 'Library', 'Application Support') : path.join(home, '.local', 'share'));
  const cacheHome = env.XDG_CACHE_HOME ||
    (platform === 'win32' ? env.LOCALAPPDATA || path.join(home, 'AppData', 'Local') :
      platform === 'darwin' ? path.join(home, 'Library', 'Caches') : path.join(home, '.cache'));
  const stateHome = env.XDG_STATE_HOME ||
    (platform === 'win32' ? env.LOCALAPPDATA || path.join(home, 'AppData', 'Local') :
      platform === 'darwin' ? path.join(home, 'Library', 'Application Support') : path.join(home, '.local', 'state'));
  const legacyDataDir = path.resolve(cwd, 'stratix-data');
  const dataDir = env.DATA_DIR ? path.resolve(cwd, env.DATA_DIR) :
    fs.existsSync(legacyDataDir) ? legacyDataDir : path.join(dataHome, 'stratix');

  return {
    dataDir,
    cacheDir: path.join(cacheHome, 'stratix'),
    stateDir: path.join(stateHome, 'stratix'),
    logDir: env.STRATIX_LOG_DIR ? path.resolve(cwd, env.STRATIX_LOG_DIR) : path.join(stateHome, 'stratix', 'logs'),
  };
}

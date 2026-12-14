import fs from 'fs';
import os from 'os';
import path from 'path';

export interface DshGlobalNodeRuntimeInput {
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly homeDir?: string;
}

function nonEmpty(value: string | undefined): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

/** 解析 mise installs/node/global 指向的版本，不读取任务 .mise.toml 的钉版。 */
export function resolveDshGlobalNodeBinDir(input: DshGlobalNodeRuntimeInput = {}): string {
  const env = input.env ?? process.env;
  const homeDir = input.homeDir ?? os.homedir();
  const explicitDataDir = nonEmpty(env.MISE_DATA_DIR);
  const xdgDataHome = nonEmpty(env.XDG_DATA_HOME);
  const dataDir = explicitDataDir
    ?? (xdgDataHome !== null ? path.join(xdgDataHome, 'mise') : path.join(homeDir, '.local', 'share', 'mise'));
  const globalLink = path.join(dataDir, 'installs', 'node', 'global');

  let installDir: string;
  try {
    installDir = fs.realpathSync(globalLink);
  } catch (error) {
    throw new Error(
      `dsh 无法解析 mise global node（${globalLink}）：${error instanceof Error ? error.message : String(error)}`
    );
  }

  const binDir = path.join(installDir, 'bin');
  const nodeBinary = path.join(binDir, process.platform === 'win32' ? 'node.exe' : 'node');
  try {
    if (!fs.statSync(nodeBinary).isFile()) throw new Error('不是文件');
  } catch (error) {
    throw new Error(
      `dsh 的 mise global node 不可执行（${nodeBinary}）：${error instanceof Error ? error.message : String(error)}`
    );
  }
  return binDir;
}

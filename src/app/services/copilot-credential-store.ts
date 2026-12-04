/**
 * Atlas 自定义 API 凭据存储。
 * Electron 使用 safeStorage；纯 Node/Linux 使用 libsecret，Key 仅经 stdin 交给 secret-tool。
 * 没有安全后端时直接失败，绝不写明文配置或“Key + 密文同目录”的伪加密文件。
 */

import { execFile } from 'child_process';
import { createHash, randomUUID } from 'crypto';
import fs from 'fs';
import path from 'path';

export interface CredentialCommandResult {
  readonly stdout: string;
  readonly stderr: string;
}

export type CredentialCommandRunner = (
  command: string,
  args: readonly string[],
  input?: string,
) => Promise<CredentialCommandResult>;

export interface CopilotCredentialStore {
  save(apiKey: string): Promise<void>;
  load(): Promise<string | null>;
  delete(): Promise<void>;
  has(): Promise<boolean>;
}

export interface NodeCopilotCredentialStoreOptions {
  readonly dataDir: string;
  readonly platform?: NodeJS.Platform;
  readonly runner?: CredentialCommandRunner;
}

const electronModule = 'electron';
function electronSafeStorage(): typeof import('electron').safeStorage | null {
  try {
    const candidate = require(electronModule) as Partial<typeof import('electron')>;
    return candidate.safeStorage?.isEncryptionAvailable() ? candidate.safeStorage : null;
  } catch {
    return null;
  }
}

const defaultRunner: CredentialCommandRunner = (command, args, input) => new Promise((resolve, reject) => {
  const child = execFile(command, [...args], {
    timeout: 5000,
    maxBuffer: 64 * 1024,
    windowsHide: true,
  }, (error, stdout, stderr) => {
    if (error) {
      const detail = String(stderr || error.message).trim().slice(0, 300);
      reject(new Error(detail || '凭据服务命令失败'));
      return;
    }
    resolve({ stdout: String(stdout), stderr: String(stderr) });
  });
  if (input !== undefined) {
    child.stdin?.end(input);
  } else {
    child.stdin?.end();
  }
});

function missingSecret(error: unknown): boolean {
  const message = error instanceof Error ? error.message.toLowerCase() : String(error).toLowerCase();
  return message.includes('no such secret') || message.includes('not found')
    || message.includes('could not find') || message.includes('no secret');
}

function serviceUnavailable(error: unknown): Error {
  const detail = error instanceof Error ? error.message : String(error);
  if (/ENOENT|not found as executable|command not found/i.test(detail)) {
    return new Error('系统凭据服务不可用：请安装 libsecret（secret-tool）并解锁登录密钥环');
  }
  return new Error(`系统凭据服务不可用：${detail.slice(0, 300)}`);
}

export function createNodeCopilotCredentialStore(
  options: NodeCopilotCredentialStoreOptions,
): CopilotCredentialStore {
  const platform = options.platform ?? process.platform;
  const runner = options.runner ?? defaultRunner;
  const filePath = path.join(options.dataDir, 'copilot-api-key.encrypted');
  const account = `atlas-copilot-${createHash('sha256').update(options.dataDir).digest('hex').slice(0, 16)}`;
  const attributes = ['service', 'stratix', 'account', account];

  const saveEncrypted = (apiKey: string): boolean => {
    const safeStorage = electronSafeStorage();
    if (!safeStorage) return false;
    fs.mkdirSync(options.dataDir, { recursive: true });
    const encrypted = safeStorage.encryptString(apiKey).toString('base64');
    const temporary = `${filePath}.${process.pid}.${randomUUID()}.tmp`;
    try {
      fs.writeFileSync(temporary, `${encrypted}\n`, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
      fs.renameSync(temporary, filePath);
    } finally {
      if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
    }
    return true;
  };

  const loadEncrypted = (): string | null | undefined => {
    const safeStorage = electronSafeStorage();
    if (!safeStorage) return undefined;
    if (!fs.existsSync(filePath)) return null;
    try {
      const encrypted = fs.readFileSync(filePath, 'utf8').trim();
      return safeStorage.decryptString(Buffer.from(encrypted, 'base64'));
    } catch {
      throw new Error('桌面凭据读取失败：密文损坏或桌面密钥环已锁定');
    }
  };

  const requireKeyring = (): void => {
    if (platform !== 'linux') {
      throw new Error('当前环境没有桌面凭据服务；请使用 Electron，或安装可用的系统密钥环');
    }
  };

  return {
    async save(apiKey: string): Promise<void> {
      if (typeof apiKey !== 'string' || apiKey.trim().length === 0 || apiKey.length > 8192) {
        throw new Error('API Key 必须是 1..8192 字符');
      }
      if (saveEncrypted(apiKey)) return;
      requireKeyring();
      try {
        // Key 只走 stdin，绝不出现在 argv、URL 或日志中。
        await runner('secret-tool', ['store', '--label=Stratix Atlas Copilot API Key', ...attributes], apiKey);
      } catch (error) {
        throw serviceUnavailable(error);
      }
    },

    async load(): Promise<string | null> {
      const encrypted = loadEncrypted();
      if (encrypted !== undefined) return encrypted;
      requireKeyring();
      try {
        const result = await runner('secret-tool', ['lookup', ...attributes]);
        const value = result.stdout.replace(/\r?\n$/, '');
        return value.length > 0 ? value : null;
      } catch (error) {
        if (missingSecret(error)) return null;
        throw serviceUnavailable(error);
      }
    },

    async delete(): Promise<void> {
      const safeStorage = electronSafeStorage();
      if (safeStorage) {
        if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
        return;
      }
      requireKeyring();
      try {
        await runner('secret-tool', ['clear', ...attributes]);
      } catch (error) {
        if (!missingSecret(error)) throw serviceUnavailable(error);
      }
    },

    async has(): Promise<boolean> {
      return (await this.load()) !== null;
    },
  };
}

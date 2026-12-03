import * as fs from 'fs';
import * as path from 'path';

// Keep the package specifier dynamic: tsc-alias otherwise mistakes the src/electron directory
// for the npm package and emits require('../../electron'), which breaks the standalone backend.
const electronModule = 'electron';
let electronApi: typeof import('electron') | null = null;
try {
  const candidate = require(electronModule) as Partial<typeof import('electron')>;
  // In plain Node, the electron package resolves to a binary path string rather than the main-process API.
  if (candidate.safeStorage && candidate.app) electronApi = candidate as typeof import('electron');
} catch {
  // Standalone/Docker installations intentionally omit Electron; API-key storage is optional there.
}

export interface ApiKeyStore {
  [providerId: string]: string;
}

export function getApiKeysFilePath(): string {
  if (!electronApi) throw new Error('Electron safeStorage is unavailable');
  const userDataPath = electronApi.app.getPath('userData');
  return path.join(userDataPath, 'api-keys.encrypted');
}

export async function saveApiKey(providerId: string, apiKey: string): Promise<{ success: boolean; error?: string }> {
  try {
    if (!electronApi || !electronApi.safeStorage.isEncryptionAvailable()) {
      return { success: false, error: 'Encryption not available' };
    }

    const encrypted = electronApi!.safeStorage.encryptString(apiKey);
    const keysPath = getApiKeysFilePath();

    let keys: ApiKeyStore = {};
    if (fs.existsSync(keysPath)) {
      const existing = fs.readFileSync(keysPath);
      keys = JSON.parse(existing.toString('utf-8'));
    }

    keys[providerId] = encrypted.toString('base64');
    fs.writeFileSync(keysPath, Buffer.from(JSON.stringify(keys)));

    return { success: true };
  } catch (error) {
    console.error('[ApiKeyStore] Failed to save API key:', error);
    return { success: false, error: error instanceof Error ? error.message : 'Failed to save' };
  }
}

export async function loadApiKey(providerId: string): Promise<{ success: boolean; data: string | null; error?: string }> {
  try {
    if (!electronApi || !electronApi.safeStorage.isEncryptionAvailable()) {
      return { success: false, data: null, error: 'Encryption not available' };
    }

    const keysPath = getApiKeysFilePath();
    if (!fs.existsSync(keysPath)) {
      return { success: true, data: null };
    }

    const keys: ApiKeyStore = JSON.parse(fs.readFileSync(keysPath).toString('utf-8'));
    const encrypted = keys[providerId];

    if (!encrypted) {
      return { success: true, data: null };
    }

    const decrypted = electronApi!.safeStorage.decryptString(Buffer.from(encrypted, 'base64'));
    return { success: true, data: decrypted };
  } catch (error) {
    console.error('[ApiKeyStore] Failed to load API key:', error);
    return { success: false, data: null, error: error instanceof Error ? error.message : 'Failed to load' };
  }
}

export async function deleteApiKey(providerId: string): Promise<{ success: boolean; error?: string }> {
  try {
    const keysPath = getApiKeysFilePath();
    if (!fs.existsSync(keysPath)) {
      return { success: true };
    }

    const keys: ApiKeyStore = JSON.parse(fs.readFileSync(keysPath).toString('utf-8'));
    delete keys[providerId];
    fs.writeFileSync(keysPath, Buffer.from(JSON.stringify(keys)));

    return { success: true };
  } catch (error) {
    console.error('[ApiKeyStore] Failed to delete API key:', error);
    return { success: false, error: error instanceof Error ? error.message : 'Failed to delete' };
  }
}

export async function listApiKeys(): Promise<{ success: boolean; data: string[]; error?: string }> {
  try {
    const keysPath = getApiKeysFilePath();
    if (!fs.existsSync(keysPath)) {
      return { success: true, data: [] };
    }

    const keys: ApiKeyStore = JSON.parse(fs.readFileSync(keysPath).toString('utf-8'));
    return { success: true, data: Object.keys(keys) };
  } catch (error) {
    console.error('[ApiKeyStore] Failed to list API keys:', error);
    return { success: false, data: [], error: error instanceof Error ? error.message : 'Failed to list' };
  }
}

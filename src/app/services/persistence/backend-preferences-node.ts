/** backend-preferences.json 的 Node 持久化：原子替换、0600，只写非敏感字段。 */

import { randomUUID } from 'crypto';
import fs from 'fs';
import path from 'path';

import {
  DEFAULT_BACKEND_PREFERENCES,
  isCopilotModelSource,
  type BackendPreferencesState,
  type BackendPreferencesStore,
  type CopilotModelConfig,
} from '../backend-preferences';

function clone(state: BackendPreferencesState): BackendPreferencesState {
  // onboarding 深拷贝到这一层：不许与 DEFAULT_BACKEND_PREFERENCES.onboarding 共享引用，
  // 否则调用方改一份就把缺省值改了。
  return { ...state, model: { ...state.model }, onboarding: { ...state.onboarding } };
}

function readState(filePath: string): BackendPreferencesState {
  if (!fs.existsSync(filePath)) return clone(DEFAULT_BACKEND_PREFERENCES);
  try {
    const value = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Partial<BackendPreferencesState>;
    if (value.version !== 1 || typeof value.contextEnabled !== 'boolean'
      || typeof value.contextInitialized !== 'boolean' || !value.model
      || !isCopilotModelSource(value.model.source)
      || typeof value.model.endpoint !== 'string' || typeof value.model.model !== 'string') {
      throw new Error('配置形状不合法');
    }
    // onboarding 是后加的切片：旧文件没有这个键 ⇒ 按缺省补齐，其它切片原样保留。
    // 但键在、形状不对 ⇒ 与其它切片同口径（整份按缺省降级 + 一行 warn）。
    // 磁盘上的 JSON 不可信 ⇒ 这里按 unknown 读，不信任 TS 的声明形状。
    const rawOnboarding = (value as { readonly onboarding?: unknown }).onboarding;
    if (rawOnboarding !== undefined) {
      const candidate = rawOnboarding as { readonly tourDone?: unknown } | null;
      if (!candidate || typeof candidate !== 'object' || typeof candidate.tourDone !== 'boolean') {
        throw new Error('配置形状不合法');
      }
    }
    return {
      version: 1,
      contextEnabled: value.contextEnabled,
      contextInitialized: value.contextInitialized,
      model: {
        source: value.model.source,
        endpoint: value.model.endpoint,
        model: value.model.model,
      },
      onboarding: {
        tourDone: rawOnboarding === undefined
          ? false
          : (rawOnboarding as { readonly tourDone: boolean }).tourDone,
      },
    };
  } catch (error) {
    console.warn(
      `[preferences] backend-preferences.json 读取失败，按缺省值降级：${
        error instanceof Error ? error.message : String(error)
      }`,
    );
    return clone(DEFAULT_BACKEND_PREFERENCES);
  }
}

function writeState(filePath: string, state: BackendPreferencesState): void {
  const directory = path.dirname(filePath);
  fs.mkdirSync(directory, { recursive: true });
  const temporary = `${filePath}.${process.pid}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temporary, `${JSON.stringify(state, null, 2)}\n`, {
      encoding: 'utf8', flag: 'wx', mode: 0o600,
    });
    fs.renameSync(temporary, filePath);
  } finally {
    if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
  }
}

export function createNodeBackendPreferencesStore(filePath: string): BackendPreferencesStore {
  return {
    load: () => readState(filePath),
    saveContextEnabled(enabled: boolean): BackendPreferencesState {
      const next: BackendPreferencesState = {
        ...readState(filePath), contextEnabled: enabled, contextInitialized: true,
      };
      writeState(filePath, next);
      return clone(next);
    },
    saveModel(model: CopilotModelConfig): BackendPreferencesState {
      const next: BackendPreferencesState = { ...readState(filePath), model: { ...model } };
      writeState(filePath, next);
      return clone(next);
    },
    saveOnboardingTourDone(done: boolean): BackendPreferencesState {
      // 保留其它切片：轻引导标记不许把上下文/模型写丢。
      const next: BackendPreferencesState = {
        ...readState(filePath), onboarding: { tourDone: done },
      };
      writeState(filePath, next);
      return clone(next);
    },
  };
}

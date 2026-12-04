/** HUD 的后端偏好窄端口；实现必须走同一台 gateway，不能用 localStorage 冒充后端。 */

import type {
  ContextPreferenceSnapshot,
  CopilotConnectionCheck,
  CopilotModelInput,
  CopilotModelSnapshot,
} from '../../core/preferences';

export interface BackendPreferencesPort {
  getContext(): Promise<ContextPreferenceSnapshot>;
  setContext(enabled: boolean): Promise<ContextPreferenceSnapshot>;
  getModel(): Promise<CopilotModelSnapshot>;
  saveModel(input: CopilotModelInput): Promise<CopilotModelSnapshot>;
  testModel(): Promise<CopilotConnectionCheck>;
  /** 生产客户端可推送给已打开的设置屏；测试/旧端口可缺席。 */
  subscribeContext?(listener: (enabled: boolean) => void): () => void;
}

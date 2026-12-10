/** HUD 的后端偏好窄端口；实现必须走同一台 gateway，不能用 localStorage 冒充后端。 */

import type {
  ContextPreferenceSnapshot,
  CopilotConnectionCheck,
  CopilotModelInput,
  CopilotModelSnapshot,
  OnboardingPreferenceSnapshot,
} from '../../core/preferences';

export interface BackendPreferencesPort {
  getContext(): Promise<ContextPreferenceSnapshot>;
  setContext(enabled: boolean): Promise<ContextPreferenceSnapshot>;
  getModel(): Promise<CopilotModelSnapshot>;
  saveModel(input: CopilotModelInput): Promise<CopilotModelSnapshot>;
  testModel(): Promise<CopilotConnectionCheck>;
  /**
   * 轻引导（三步）完成标记的读口；truth 在后端偏好，不是 localStorage。
   * 刻意可选（旧端口/测试端口可缺席，同 subscribeContext 的口径）；
   * 生产实现（BackendPreferencesClient）必实现这两个方法。
   */
  getOnboarding?(): Promise<OnboardingPreferenceSnapshot>;
  /** 落盘轻引导完成标记（走过 / 跳过都写 true），回读落盘后的快照。 */
  setOnboardingDone?(done: boolean): Promise<OnboardingPreferenceSnapshot>;
  /** 生产客户端可推送给已打开的设置屏；测试/旧端口可缺席。 */
  subscribeContext?(listener: (enabled: boolean) => void): () => void;
}

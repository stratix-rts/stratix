/**
 * 文件职责：**演示会话的生命周期** —— 装配（进入演示态）与退场（零残留退出）。
 * 输入：实例 id 读口 + 观众导航（进入项目实例）写口。
 * 输出：DemoSessionSnapshot（当前演示会话的可见事实）。
 * 禁止事项：
 *   1. import app / world —— 铁律：hud 只认识 core；
 *   2. 发业务写命令 —— 只用「项目进入」这一条观众导航（演示态允许，见 theme/demo-readonly.ts）；
 *   3. 假装恢复成功 —— 恢复失败/不可用就如实说没恢复。
 *
 * ============ 「零残留」到底指什么 ============
 *   演示态全程只读（不派单、不改档案、不写库）⇒ 真实数据不会被污染；
 *   真正会留在用户身上的只有**一处**：演示会把镜头带进「结果信封所属的项目实例」
 *   （enterInstance → project.enter ⇒ 当前活跃实例变了）。
 *   用户按 Esc 退出后若还留在那个实例里，就等于「演示把人带走了没带回来」——
 *   所以本模块记下**进入演示前你在哪个实例**，退场时把你送回去。
 *   判据要窄：只有当**当前实例仍是演示带你去的那一个**时才恢复；
 *   用户自己在演示期间手动去了别处 ⇒ 不动他（那不是演示留下的残留）。
 *
 * @since task_1797429806506_3（M0 第一刀：一键演示态 + 零残留退出）。
 */

import type { ProjectInstanceId } from '../../../core/types';

export interface DemoSessionSnapshot {
  /** 演示会话是否处于装配态（进过演示、还没退场）。 */
  readonly active: boolean;
  /** 当前演示的任务 id（null = 未装配）。 */
  readonly taskId: string | null;
  /** 进入演示**之前**所在的实例（null = 当时在大厅 / 未知）。 */
  readonly previousInstanceId: ProjectInstanceId | null;
  /** 演示带用户进入的实例（null = 没换实例 / 不知道）。 */
  readonly demoInstanceId: ProjectInstanceId | null;
  /** 退场时实际恢复回的实例（null = 这次退场没有恢复动作）。 */
  readonly restoredInstanceId: ProjectInstanceId | null;
}

export interface DemoSessionDeps {
  /** 读当前活跃实例（null = 在大厅）。 */
  readonly getInstanceId: () => ProjectInstanceId | null;
  /** 观众导航：进入项目实例（缺省不可用 ⇒ 退场不恢复）。 */
  readonly enterInstance?: (instanceId: ProjectInstanceId) => void;
}

export interface DemoSession {
  readonly state: DemoSessionSnapshot;
  subscribe(handler: (state: DemoSessionSnapshot) => void): () => void;
  /** 装配：记下进入演示前的实例，并记下这次要演的任务。 */
  begin(taskId: string): void;
  /** 记下演示实际进入的实例（载入成功后调用）。 */
  noteDemoInstance(instanceId: ProjectInstanceId | null): void;
  /** 退场：必要时把用户送回进入演示前的实例，并清空会话事实。 */
  end(): void;
}

export function createDemoSession(deps: DemoSessionDeps): DemoSession {
  const listeners = new Set<(state: DemoSessionSnapshot) => void>();
  let active = false;
  let taskId: string | null = null;
  let previousInstanceId: ProjectInstanceId | null = null;
  let demoInstanceId: ProjectInstanceId | null = null;
  let restoredInstanceId: ProjectInstanceId | null = null;

  const snapshot = (): DemoSessionSnapshot => ({
    active,
    taskId,
    previousInstanceId,
    demoInstanceId,
    restoredInstanceId,
  });
  const notify = (): void => {
    const state = snapshot();
    for (const listener of Array.from(listeners)) listener(state);
  };

  return {
    get state() { return snapshot(); },

    subscribe(handler) {
      listeners.add(handler);
      handler(snapshot());
      return () => { listeners.delete(handler); };
    },

    begin(nextTaskId: string): void {
      // 只在**第一次**装配时记「进入前你在哪」—— 演示期间换任务不覆盖它。
      if (!active) {
        previousInstanceId = deps.getInstanceId();
        demoInstanceId = null;
        restoredInstanceId = null;
      }
      active = true;
      taskId = nextTaskId;
      notify();
    },

    noteDemoInstance(instanceId: ProjectInstanceId | null): void {
      demoInstanceId = instanceId;
      notify();
    },

    end(): void {
      if (!active) {
        // 没装配过 ⇒ 没有残留可清（但状态可能来自上一次 end 的残留字段 ⇒ 一并归零）。
        taskId = null;
        demoInstanceId = null;
        notify();
        return;
      }
      const current = deps.getInstanceId();
      const shouldRestore = demoInstanceId !== null
        && previousInstanceId !== null
        && demoInstanceId !== previousInstanceId
        && current === demoInstanceId;
      if (shouldRestore && deps.enterInstance && previousInstanceId) {
        deps.enterInstance(previousInstanceId);
        restoredInstanceId = previousInstanceId;
      }
      active = false;
      taskId = null;
      demoInstanceId = null;
      notify();
    },
  };
}

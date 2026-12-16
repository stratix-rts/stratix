/**
 * 文件职责：**演示态的 HUD 内登记处** —— ① 真实世界状态源（WorldState 快照）；
 *   ② 演示播放面板句柄（一键演示的驱动口）。
 * 输入：WorldState（core 契约，由顶栏控件桥接进来）；演示面板自身登记。
 * 输出：getDemoState / subscribeDemoState / registerDemoStateSource /
 *   registerDemoPlayback / getDemoPlayback / getDemoStateSource。
 * 禁止事项：
 *   1. import app / world —— 铁律：hud 只认识 core；
 *   2. 在这里存业务真相 —— 只缓存**最近一次 WorldState 快照**（读口，不是写口）；
 *   3. 模块顶层碰 DOM / localStorage —— 全部延迟到调用时（node 环境导入本模块不炸）。
 *
 * ============ 为什么需要这个登记处 ============
 *   演示播放面板由组合根（src/app/main/main-entry.ts）挂载，而顶栏控件（src/hud/screens/
 *   main-screen-controls.ts）持有 core 的状态适配器 —— 两边在 HUD 内**没有共同祖先**，
 *   而 hud 不许 import app（LAW-1）。于是：
 *     · 状态源登记：顶栏控件把 adapter 的最新 WorldState 快照登记进来，
 *       演示面板据此挑选「真实终态任务」与「演示队伍」（全是真实数据，不造假）；
 *     · 面板登记：面板把自己登记进来，谁想驱动它（一键演示）就来取句柄。
 *   两处都是**读口 + 退订**，不新增任何写通道（演示态只读铁律不变）。
 *
 * @since task_1797429806506_3（M0 第一刀：一键演示态 + 零残留退出）。
 */

import type { ProjectInstanceId, WorldState } from '../../../core/types';

import type { DemoScenarioCandidate } from './demo-scenario';

/**
 * 真实世界状态源（演示态的只读读口）。
 * why 形状与 HudBusAdapter 一致（getState + subscribe）：顶栏控件手里的就是它，
 *   直接原样登记即可，登记处不必再造一层适配。
 */
export interface DemoStateSource {
  /** 最近一次 WorldState 快照（null = 还没收到过）。 */
  readonly getState: () => WorldState | null;
  /** 订阅状态变化；返回退订函数。 */
  readonly subscribe: (handler: (state: WorldState) => void) => () => void;
  /**
   * 观众导航：进入项目实例（只读演示允许项目导航 —— 见 theme/demo-readonly.ts）。
   * 缺省 = 不可用 ⇒ 退场时不恢复实例（不假装恢复成功）。
   */
  readonly enterInstance?: (instanceId: ProjectInstanceId) => void;
}

/** 演示播放面板句柄（一键演示的驱动口）。 */
export interface DemoPlaybackHandle {
  /** 载入并起播一条真实任务（返回是否载入成功）。 */
  load(taskId: string): Promise<boolean>;
}

/**
 * 候选演示任务的列举口（**历史**终态任务）。
 * why 需要它：演示要演的是「已经跑完的真实任务」—— WorldState.tasks 只是**在办队列**，
 *   刚开机时里面一条终态任务都没有 ⇒ 一键演示会永远说「没有可演的」。
 *   真正的历史在任务看板的批量视图读口（GET /api/tasks?view=done|failed），
 *   那条读口由 app 侧实现、已在主屏面板里 ⇒ 这里只登记它的调用口。
 */
export type DemoCandidateLister = () => Promise<readonly DemoScenarioCandidate[]>;

let source: DemoStateSource | null = null;
let latest: WorldState | null = null;
const stateListeners = new Set<(state: WorldState | null) => void>();
let playback: DemoPlaybackHandle | null = null;
let candidateLister: DemoCandidateLister | null = null;
const candidateListeners = new Set<(lister: DemoCandidateLister | null) => void>();

const notifyState = (): void => {
  const snapshot = latest;
  for (const listener of Array.from(stateListeners)) listener(snapshot);
};

const notifyCandidateLister = (): void => {
  for (const listener of Array.from(candidateListeners)) listener(candidateLister);
};

/**
 * 登记真实状态源；返回退订函数。
 * why 退订后仍保留最后一份快照：顶栏控件会随屏位切换反复挂卸，
 *   演示面板不该因为一次屏位切换就「失明」（快照过期时读口会报错，不会假装成功）。
 */
export function registerDemoStateSource(next: DemoStateSource): () => void {
  source = next;
  const unsubscribe = next.subscribe((state) => {
    latest = state;
    notifyState();
  });
  if (next.getState()) {
    latest = next.getState();
    notifyState();
  }
  return () => {
    unsubscribe();
    if (source === next) source = null;
  };
}

/** 当前登记的状态源（null = 还没有登记处接上）。 */
export function getDemoStateSource(): DemoStateSource | null {
  return source;
}

/** 最近一次 WorldState 快照。 */
export function getDemoState(): WorldState | null {
  return latest;
}

/** 订阅状态快照；返回退订函数。 */
export function subscribeDemoState(handler: (state: WorldState | null) => void): () => void {
  stateListeners.add(handler);
  handler(latest);
  return () => { stateListeners.delete(handler); };
}

/** 登记演示播放面板句柄；返回退订函数。 */
export function registerDemoPlayback(handle: DemoPlaybackHandle): () => void {
  playback = handle;
  return () => {
    if (playback === handle) playback = null;
  };
}

/** 当前登记的演示播放面板句柄。 */
export function getDemoPlayback(): DemoPlaybackHandle | null {
  return playback;
}

/**
 * 登记候选任务列举口；返回退订函数。
 * why 登记而不是直接注入：候选读口在 app 侧（HTTP），演示面板在 HUD 侧 ——
 *   两边没有共同祖先，而 hud 不许 import app（LAW-1）⇒ 走登记处。
 *
 * why 登记时**通知**订阅者（@since task_1797434528762_10）：登记处与面板之间没有时序保证
 *   —— 演示面板可能先挂（组合根先挂演示控制条，主屏面板后挂）⇒ 面板第一次读候选时
 *   读口还没登记 ⇒ 候选恒空 ⇒ 面板如实说「本实例没有可回放的终态任务」，
 *   而真相是「还没读到」。登记发生时通知一次 ⇒ 面板补读。
 */
export function registerDemoCandidateLister(lister: DemoCandidateLister | null): () => void {
  candidateLister = lister;
  notifyCandidateLister();
  return () => {
    if (candidateLister === lister) {
      candidateLister = null;
      notifyCandidateLister();
    }
  };
}

/** 当前登记的候选任务列举口（null = 没有历史读口 ⇒ 只能用在办队列里的终态任务）。 */
export function getDemoCandidateLister(): DemoCandidateLister | null {
  return candidateLister;
}

/**
 * 订阅候选读口的登记变化；返回退订函数。
 * why 需要它：登记是**后到**的（见 registerDemoCandidateLister 的说明）——
 *   面板不能只在自己挂载那一刻读一次候选。
 */
export function subscribeDemoCandidateLister(
  handler: (lister: DemoCandidateLister | null) => void,
): () => void {
  candidateListeners.add(handler);
  handler(candidateLister);
  return () => { candidateListeners.delete(handler); };
}

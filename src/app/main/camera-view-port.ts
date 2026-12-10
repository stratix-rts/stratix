/**
 * 文件职责：**相机视图态端口**的实现（@since task_224 / S2b）—— 组合根把 world 通道上的
 *   `camera.viewmode` 翻成一个「订阅即得当前值」的只读端口，喂给 HUD 的顶栏品牌位双态
 *   与读屏播报。契约 `CameraViewPort` 在 HUD 一处（hud/screens/main-screen-view.ts），
 *   app 层只实现、不另写一份 —— 与 world-sync 存活性端口同一纪律。
 *
 *   端口只做三件事：记住最新视图态（初值 battlefield —— 首屏就是战场态，没有事件不猜）；
 *   订阅者注册时立刻推一次当前值；每条 `camera.viewmode` 到达时更新并推给所有订阅者。
 *   facts（副本总数 / 活跃数 / 当前副本名）**在事件到达那一刻**从 WorldState 现算，不缓存。
 *
 * 输入：三个注入件 —— onWorldEvent（core/bus 的世界事件订阅）、getState（读 WorldState）、
 *   overviewItems（总览项口径 = world 的 projectOverviewItems；本模块不另算一份）。
 * 输出：CameraViewPort（mode 同步读口 + subscribe）。
 * 禁止事项：
 *   1. 认 `camera.viewmode` 以外的任何事件（相机位移 camera.moved 不等于视图态翻转）；
 *   2. 缓存 facts —— 世界态随时在变，播报里的数字必须是「事件到达那一刻」的；
 *   3. 在这里读 DOM / 相机 —— 视图态真相只在事件里，端口不猜。
 */
import type { CameraViewMode, WorldEvent, WorldState } from '../../core/types';
import type {
  CameraViewEvent,
  CameraViewFacts,
  CameraViewPort,
} from '../../hud/screens/main-screen-view';
import type { ProjectOverviewItem } from '../../world/bridge/bus-adapter';

export interface CameraViewPortDeps {
  /** 订阅世界事件（组合根把 core/bus 的 onWorldEvent 传进来）；返回退订闭包。 */
  readonly onWorldEvent: (handler: (event: WorldEvent) => void) => () => void;
  /** 读当前世界态。 */
  readonly getState: () => WorldState;
  /** 总览项（组合根传 projectOverviewItems；本模块不另算一份口径）。 */
  readonly overviewItems: (state: WorldState) => readonly ProjectOverviewItem[];
}

/** 建相机视图态端口：只认 `camera.viewmode` 事件；facts 在事件到达那一刻从 WorldState 现算。 */
export function createCameraViewPort(deps: CameraViewPortDeps): CameraViewPort {
  let mode: CameraViewMode = 'battlefield';
  const handlers = new Set<(event: CameraViewEvent) => void>();
  let listening = false;

  /** 此刻的 facts：三个数都现算（不缓存）。 */
  const factsNow = (state: WorldState): CameraViewFacts => {
    const items = deps.overviewItems(state);
    return {
      projectCount: state.projectInstances?.length ?? 0,
      activeCount: items.filter((item) => item.active === true).length,
      currentProjectName: items.find((item) => item.current)?.projectName ?? null,
    };
  };
  /** 推给所有订阅者；没有订阅者就不算 facts（子屏期间 HUD 不在，别白算一遍总览项）。 */
  const push = (): void => {
    if (handlers.size === 0) return;
    const event: CameraViewEvent = { mode, facts: factsNow(deps.getState()) };
    for (const handler of handlers) handler(event);
  };
  /**
   * 接上世界事件（幂等：只接一条，所有订阅者共用）。
   * why 在第一个订阅者到来时才接、而不是建端口时就接：没人用的端口不该在总线上挂监听。
   * why 接上之后**不随退订摘掉**：主屏布局每次进出子屏都是「退订 → 拆掉 → 重建 → 再订阅」，
   *   中间那段（设置屏 / 角色屏开着时）画布照样可能翻转（ESC 归属、进副本仪式收尾、自动导演
   *   取景）。摘掉再接 ⇒ 这段里的翻转永久丢失，重建后的品牌位会停在旧态，直到下一次翻转才对上。
   *   视图态没有同步读口（真相只在事件里），丢了就是丢了 —— 所以监听留着，随页面销毁回收。
   */
  const listen = (): void => {
    if (listening) return;
    listening = true;
    deps.onWorldEvent((event) => {
      if (event.type !== 'camera.viewmode') return;
      mode = event.mode;
      push();
    });
  };

  return {
    get mode(): CameraViewMode {
      return mode;
    },
    subscribe(handler) {
      handlers.add(handler);
      // 先推当前值（注册即有初值），再接世界事件 —— 两步同步执行，中间插不进事件，不漏。
      handler({ mode, facts: factsNow(deps.getState()) });
      listen();
      // 只摘订阅者本身：视图态继续跟着总线走（见 listen 的说明），下一个订阅者拿到的仍是当前态。
      return () => {
        handlers.delete(handler);
      };
    },
  };
}

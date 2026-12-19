/**
 * 文件职责：**兼容 shim**（G2 拆仓下沉，task_1797695801906_4）。
 *   本模块的本体已迁入 `@stratix/contracts`（packages/contracts/src/world/replay-priority.ts，
 *   服务端入口闭包跨到它 —— 见 reports/design/split-m2/build-face.md §3.4 的 G3 裁决）。
 *   这里原样再导出，world 内部（pose-projection / timeline-replay）与 gateway
 *   （service/storage、main-entry）的既有 import 路径零改动。
 * 禁止事项：本体之外不得在此新增任何定义 —— 读侧口径只有 contracts 一份（铁律：不发明第二份）。
 */

export {
  currentTimelineVersion,
  resolveByPriority,
  resolveTimelineVersion,
  TASK_ENGINE_PACKAGE_VERSION,
  timelineVersionAt,
  withTimelineVersionFields,
} from '@stratix/contracts';

export type {
  ReplayPriorityResolution,
  ReplayPrioritySource,
  ReplayVersionSource,
  ResolvedTimelineVersion,
  TimelineVersionAt,
  TimelineVersionFields,
} from '@stratix/contracts';

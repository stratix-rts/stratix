/**
 * @stratix/contracts —— 跨进程/跨模块共享契约面（M1-a 抽离，repo-split PLAN §符号清单）。
 *
 * 边界（合同）：只放「说话用的」类型、常量与纯函数；一切 IO、组合根与实现留在 app 层。
 * 当前为**拷贝语义副本**（快照交付）：消费方切换后，src/core、gateway 侧原文件改 re-export，
 * 本包即唯一事实源。
 */

// ---- 共享核心类型与事件总线（原 src/core/{types,bus}.ts） ----
export * from './core/types';
export * from './core/bus';
// ---- 设施词表（原 src/core/facility-vocabulary.ts；拆仓段三c，task_1798043183987_34，
//      world/objects/task-building 契约提包的依赖面 —— 拷贝语义快照交付） ----
export * from './core/facility-vocabulary';

// ---- HUD↔World 同步协议（原 gateway world-sync/protocol.ts） ----
export * from './world-sync/protocol';

// ---- 回放优先级与建筑合成器版本号（原 src/world/{objects,appearance}/*.ts；G2 下沉，task_1797695801906_4） ----
export * from './world/replay-priority';
export * from './world/building-composer-version';
// ---- 任务 → 地图建筑/区域的纯映射与布局（原 src/world/objects/task-building.ts；拆仓段三c，task_1798043183987_34） ----
export * from './world/task-building';

// ---- REST DTO / 服务接口契约（原 src/app/services/*.ts 契约层） ----
export * from './rest-dto/task-result';
export * from './rest-dto/eval-optimize';
export * from './rest-dto/worker-context';
export * from './rest-dto/team-plan';
export * from './rest-dto/session-history';
export * from './rest-dto/unmerged-deliveries';

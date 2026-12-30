export * from './types';
export * from './task-machine';
// @since task_1798237110467_6：撤单来源 → 收尾相位的判据单源（父会话撤单不连坐）。
export * from './task-cancel';
export * from './mission-machine';
// @since task_1797792082052_2：执行体在场判据与孤儿任务收尾语义（mission_103 SPEC · P1）。
export * from './orphan-execution';
// @since task_1798297787253_25：追加指令死信的终态裁决（mission_22：死信终态化）。
export * from './steer-dead-letter';
// @since mission_1797729295653_32：运营死因改道的判据与留痕文案（编组相位语义）。
export * from './mission-deferral';
export * from './decomposition';
export * from './mission-queue';
export * from './delivery-gates';
// @since task_1798616313701_50：交付登记头与交付分支 tip 的**一致性纯判定件**（并回资格门用）——
//   判定与差异形状只此一份；git 探测留在 gateway 组合根（本包零 IO）。
export * from './delivery-head-tip';
// @since task_1798317732446_1：附加仓交付进入统一交付血统事实的纯判据（mission_38：主仓纯报告豁免
//   不得掩盖附加仓未并回的代码交付）—— 探针 / 台账由服务侧守门闭包注入，本包零 IO。
export * from './extra-repo-lineage';
// @since task_1798177939438_15：预置目录（presetPaths）命中的纯判定件——
//   交付枚举点与集成合并面两层闸门共用的同一把尺（不另造匹配器）。
export * from './preset-paths';
// @since task_1798322048567_1：已知副产物豁免路径（sideEffectExemptPaths）命中的纯判定件——
//   收尾恢复面与交付枚举点共用的同一把尺（与 presetPaths 同一段前缀语义）。
export * from './side-effect-exempt';
export * from './result';
// @since task_1797981097760_21：启动期崩溃的纯判据 + 防风暴决策 + 留痕文案（单源）。
export * from './boot-crash';
export * from './goal-title';
export * from './mission-duplicate';
export * from './workspace-reclaim';
export * from './claim-lock';
export * from './persona-affinity';
export * from './self-authored-task';
// @since task-engine-extract-s1：拉取式判据（core/task/claim.ts 的 isPullTask 原样迁入）。
export * from './pull-task';
// @since task-engine-extract-s1：排队原因的唯一判据（core/task/queue-reason.ts 原样迁入）。
export * from './queue-reason';
// @since task-engine-extract-s1：拉取式任务的结局裁决（core/task/worker-result.ts 原样迁入）。
export * from './worker-result';
// @since task-engine-extract-s2：任务 prompt 拼装与回报文本抽取（app/services/task-service.ts 原样迁入）。
export * from './prompt-shaping';
// @since task-engine-extract-s2：任务失败原因文案（app/services/task-service.ts 原样迁入）。
export * from './task-failure-text';
// @since task-engine-extract-s2：追加指令（steer）两模式的续轮文案（app/services/task-service.ts 原样迁入）。
export * from './steer-prompt';
// @since task-engine-extract-s2：plan-first 人设的判定面（core/character/persona.ts 原样迁入）。
export * from './persona-plan-first';
// @since task-engine-extract-s2：副本归属口径（core/project/entity-scope.ts 原样迁入）。
//   why 显式点名导出（而不是 export *）：scopeOf 由 mission-machine 再导出同一份声明，
//   两处都进索引会变成「同名两处来源」，这里只点名导出其余三个。
export { inInstanceScope, filterInstanceScope, mergeScopedTrim } from './entity-scope';
export type { InstanceScopedEntity } from './entity-scope';
// @since task-engine-extract-s2：唤醒票台（core/task/wake-ticket.ts 原样迁入）。
export * from './wake-ticket';
// @since task-engine-extract-s2：run 工具面推导与票台（core/task/run-policy.ts 原样迁入）。
export * from './run-policy';
// @since task-engine-extract-s2：拉取式任务的认领裁决（core/task/claim.ts 原样迁入）。
export * from './pull-claim';
// @since task-engine-extract-s2：多 agent 流水线的纯模型（core/task/pipeline.ts 原样迁入）。
export * from './pipeline';
// @since task-engine-extract-s2：派单守门的纯判定件（core/task/manager.ts 原样迁入）。
export * from './task-guard';
// @since task-engine-extract-s2：组合根接线缺省写域白名单（core/dispatch/delivery-contract.ts 原样迁入）。
export * from './wiring-scope';

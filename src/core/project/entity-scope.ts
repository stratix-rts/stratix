/**
 * 文件职责：**薄 shim**（@since task-engine-extract-s2）—— 实体层的副本归属（scope）口径。
 *
 *   实现已原样迁入 @stratix-rts/task-engine（packages/task-engine/src/entity-scope.ts）；
 *   本文件只做**再导出**：对外导出面（名字 / 类型 / 取值）逐字不变，
 *   29 处消费方（core/managers、app/services、hud/panels、gateway/mcp）的 import 路径一行未改。
 *
 *   why 下沉：归属口径是任务域与编组任务域共用的**纯判据**（「缺省 / null ⇒ 默认沙盒」）；
 *   此前 core/project/entity-scope.ts 与包内 mission-machine.ts 各有一份 scopeOf ——
 *   同一条规则两处定义，正是本文件头「★ 为什么单独成文件」警告的那种漂移。
 *   现在包内是唯一出处，core 侧只做再导出。
 */

export {
  filterInstanceScope,
  inInstanceScope,
  mergeScopedTrim,
  scopeOf,
} from '@stratix-rts/task-engine';
export type { InstanceScopedEntity } from '@stratix-rts/task-engine';

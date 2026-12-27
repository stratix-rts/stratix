export {
  DEFAULT_DELIVERY_FILE_SIZE_LIMIT_BYTES,
  DEFAULT_DELIVERY_TOTAL_SIZE_LIMIT_BYTES,
  DELIVERY_SIZE_FAILURE_PREFIX,
  auditDeliverySize,
  auditTaskWriteScope,
  normalizeRepoRelativePath,
  normalizeTaskDeliveryContract,
  taskDeliveryFailureText,
} from '@stratix-rts/task-engine';
export type {
  TaskDeliveryAudit,
  TaskDeliveryAuditWithSizeGuard,
  // 附加可写仓差量条目（@since task_1797950282510_19 · R2 补齐）：审计键 `extraRwChanges`
  //   的元素类型 —— task-delivery-node 从 './task-delivery' 拿它，R1 断点（TS2305）即缺这一行。
  TaskDeliveryExtraRwChange,
  TaskDeliveryFailureCode,
  TaskDeliveryReview,
  TaskDeliverySizeAudit,
  TaskDeliverySizeGuardAudit,
  TaskDeliverySizeViolation,
  TaskDeliveryVerificationRecord,
  TaskDeliveryWriteScopeAudit,
} from '@stratix-rts/task-engine';

import type { TaskDeliveryContract } from '../types';

export type TaskDeliveryPathField = 'allowedPaths' | 'forbiddenPaths';

export interface TaskDeliveryPathViolation {
  readonly field: TaskDeliveryPathField;
  readonly index: number;
  readonly entry: string;
  readonly reason: 'whitespace';
}

export function findTaskDeliveryPathViolation(
  delivery: Pick<TaskDeliveryContract, 'allowedPaths' | 'forbiddenPaths'>,
): TaskDeliveryPathViolation | null {
  for (const field of ['allowedPaths', 'forbiddenPaths'] as const) {
    const entries = delivery[field];
    for (let index = 0; index < entries.length; index += 1) {
      const entry = entries[index];
      if (/\s/u.test(entry)) return { field, index, entry, reason: 'whitespace' };
    }
  }
  return null;
}

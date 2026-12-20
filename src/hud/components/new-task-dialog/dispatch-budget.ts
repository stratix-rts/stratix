import {
  DEFAULT_TASK_MAX_OUTPUT_EVENTS,
  DEFAULT_TASK_TIMEOUT_MS,
} from '../../../core/types';

export type DispatchBudgetId = 'light' | 'standard' | 'generous';

export interface DispatchBudgetPreset {
  readonly id: DispatchBudgetId;
  readonly label: string;
  readonly timeoutMs: number;
  readonly maxOutputEvents: number;
}

export const DISPATCH_BUDGET_PRESETS: readonly DispatchBudgetPreset[] = Object.freeze([
  {
    id: 'light',
    label: '轻量 · 5 分钟 / 2,500 事件',
    timeoutMs: DEFAULT_TASK_TIMEOUT_MS / 2,
    maxOutputEvents: DEFAULT_TASK_MAX_OUTPUT_EVENTS / 4,
  },
  {
    id: 'standard',
    label: '标准 · 10 分钟 / 10,000 事件',
    timeoutMs: DEFAULT_TASK_TIMEOUT_MS,
    maxOutputEvents: DEFAULT_TASK_MAX_OUTPUT_EVENTS,
  },
  {
    id: 'generous',
    label: '充裕 · 20 分钟 / 40,000 事件',
    timeoutMs: DEFAULT_TASK_TIMEOUT_MS * 2,
    maxOutputEvents: DEFAULT_TASK_MAX_OUTPUT_EVENTS * 4,
  },
]);

export function dispatchBudgetPreset(id: DispatchBudgetId): DispatchBudgetPreset {
  return DISPATCH_BUDGET_PRESETS.find((preset) => preset.id === id)
    ?? DISPATCH_BUDGET_PRESETS[1]!;
}

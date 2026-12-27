/**
 * 交付门禁端口。task-service 只依赖这份类型合同；fs/child_process/path 实现住在
 * delivery-gate-service.ts，由 Node 侧按需装载，浏览器模块图不包含它。
 */

import type { CharacterTask } from '@stratix-rts/task-engine';

import type { TaskManager } from '../../core/task';

export type DeliveryGateOutcome =
  | { readonly action: 'skipped'; readonly reason: 'not_pull' | 'no_workspace' | 'no_workspace_entry' | 'no_gates' | 'bad_task_id' }
  | { readonly action: 'workspace_missing'; readonly evidencePath: string }
  | { readonly action: 'gates_passed'; readonly lastGateRun: string; readonly score: number; readonly riskEscalated: boolean }
  | { readonly action: 'rework'; readonly round: number; readonly evidencePath: string }
  | { readonly action: 'needs_copilot'; readonly lastGateRun: string; readonly riskEscalated: boolean };

export type GateGitRunner = (cwd: string, args: readonly string[]) => Promise<string>;

export interface DeliveryGatePipelineInput {
  readonly task: CharacterTask;
  readonly manager: Pick<TaskManager, 'store' | 'assignTask'>;
  readonly persistTask: (task: CharacterTask) => void;
  readonly logger?: (line: string) => void;
  readonly now?: () => number;
  readonly dataDir?: string;
  readonly knownKinds?: readonly string[];
  readonly runGateCommand?: import('../../core/pipeline/gate-executor').GateCommandRunner;
  readonly runGit?: GateGitRunner;
  readonly workspaceWaitMs?: number;
  readonly workspacePollMs?: number;
  readonly env?: Readonly<Record<string, string | undefined>>;
}

export type DeliveryGateRunner = (input: DeliveryGatePipelineInput) => Promise<DeliveryGateOutcome>;

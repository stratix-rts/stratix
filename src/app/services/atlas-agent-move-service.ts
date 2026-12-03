/**
 * Atlas Agent 当前归属移动（task_173）的唯一应用命令服务。
 * HTTP `/move` 与 Atlas 拖拽都经 atlas-gateway-port 调到这里；确认只决定是否为执行中
 * Agent 调 stopForAssignmentMove，不存在第二条“跳过停止”的移动路径。
 */

import type { CoreStore } from '../../core/store';
import type { ProjectInstanceId } from '../../core/types';

import type { AgentAssignmentLogRecord, AgentAssignmentStore } from './persistence/agent-assignment-dao';
import { AgentAssignmentPersistenceError } from './persistence/agent-assignment-dao';
import type { InstanceRegistry } from './persistence/instance-loader';
import type { TaskAssignmentMoveStop, TaskService } from './task-service';

export interface AtlasAgentMoveInput {
  readonly unitId: string;
  /** null = 待分配区。 */
  readonly targetInstanceId: ProjectInstanceId | null;
  /** 仅执行中 Agent 需要；true = 用户已确认强制停止。 */
  readonly force?: boolean;
}

export type AtlasAgentMoveErrorCode =
  | 'bad-request'
  | 'not-found'
  | 'missing-path'
  | 'archived'
  | 'confirmation-required'
  | 'stop-failed'
  | 'role-conflict'
  | 'persistence';

export type AtlasAgentMoveResult =
  | {
      readonly ok: true;
      readonly characterId: string;
      readonly unitId: string;
      readonly sourceInstanceId: ProjectInstanceId | null;
      readonly targetInstanceId: ProjectInstanceId | null;
      readonly stoppedTaskId: string | null;
      readonly log: AgentAssignmentLogRecord;
    }
  | {
      readonly ok: false;
      readonly code: AtlasAgentMoveErrorCode;
      readonly error: string;
    };

export interface AtlasAgentMoveServiceOptions {
  readonly store: CoreStore;
  readonly registry: InstanceRegistry;
  readonly assignments: AgentAssignmentStore;
  readonly pathExists: (path: string) => boolean;
  readonly taskService: TaskService | null;
  readonly now?: () => number;
}

export interface AtlasAgentMoveService {
  move(input: AtlasAgentMoveInput): Promise<AtlasAgentMoveResult>;
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function createAtlasAgentMoveService(
  options: AtlasAgentMoveServiceOptions,
): AtlasAgentMoveService {
  return {
    async move(input): Promise<AtlasAgentMoveResult> {
      if (
        typeof input.unitId !== 'string'
        || !/^unit_.+/.test(input.unitId)
        || input.unitId.length > 256
        || (input.targetInstanceId !== null && (
          typeof input.targetInstanceId !== 'string'
          || input.targetInstanceId.length === 0
          || input.targetInstanceId.length > 256
        ))
      ) {
        return { ok: false, code: 'bad-request', error: 'unitId 或目标项目不合法' };
      }
      const characterId = input.unitId.slice('unit_'.length);
      const target = input.targetInstanceId === null
        ? null
        : options.registry.get(input.targetInstanceId);
      if (input.targetInstanceId !== null && !target) {
        return { ok: false, code: 'not-found', error: '目标项目不存在' };
      }
      if (target?.archived) {
        return { ok: false, code: 'archived', error: '目标项目已归档，请先取消归档' };
      }
      if (target) {
        let exists = false;
        try {
          exists = options.pathExists(target.path);
        } catch {
          exists = false;
        }
        if (!exists) {
          return {
            ok: false,
            code: 'missing-path',
            error: `目标项目目录不可达：${target.path}。请先修复项目路径，再移动 Agent`,
          };
        }
      }

      const state = options.store.getState();
      const stateCharacter = state.characters.find((character) => character.id === characterId);
      const persistedCharacter = options.assignments.read(characterId);
      if (!persistedCharacter) return { ok: false, code: 'not-found', error: 'Agent 不存在或档案已损坏' };
      const runningInState = (state.tasks ?? []).some(
        (task) => task.characterId === characterId && (task.status === 'running' || task.status === 'awaiting_approval'),
      );
      const executing = options.taskService?.isBusy(characterId) === true || runningInState;
      const agentName = stateCharacter?.name ?? persistedCharacter.name;
      if (executing && input.force !== true) {
        return {
          ok: false,
          code: 'confirmation-required',
          error: `「${agentName}」正在执行。是否强制停止当前工作？确认后将先保存失败现场，再移动归属。`,
        };
      }

      let stopped: TaskAssignmentMoveStop | null = null;
      try {
        if (executing) {
          if (!options.taskService || options.taskService.isBusy(characterId) !== true) {
            return {
              ok: false,
              code: 'stop-failed',
              error: '执行句柄已丢失，无法保证先保存现场；归属保持不变',
            };
          }
          stopped = await options.taskService.stopForAssignmentMove(characterId);
        }
        const moved = options.assignments.move({
          characterId,
          targetInstanceId: input.targetInstanceId,
          forcedStop: executing,
          stoppedTaskId: stopped?.taskId ?? null,
          now: (options.now ?? Date.now)(),
        });

        // 只投影当前角色/单位；tasks、sessions、exp 等数组保持原引用，历史归属不被改写。
        options.store.setState((current) => ({
          ...current,
          characters: current.characters.map((character) => character.id === characterId
            ? { ...character, instanceId: input.targetInstanceId }
            : character),
          units: current.units.map((unit) => unit.id === input.unitId || unit.characterId === characterId
            ? { ...unit, instanceId: input.targetInstanceId }
            : unit),
        }));
        return {
          ok: true,
          characterId,
          unitId: input.unitId,
          sourceInstanceId: moved.sourceInstanceId,
          targetInstanceId: input.targetInstanceId,
          stoppedTaskId: stopped?.taskId ?? null,
          log: moved.log,
        };
      } catch (error) {
        if (error instanceof AgentAssignmentPersistenceError) {
          return {
            ok: false,
            code: error.code === 'role-conflict' ? 'role-conflict' : 'not-found',
            error: error.message,
          };
        }
        return {
          ok: false,
          code: executing ? 'stop-failed' : 'persistence',
          error: `${executing ? '停止或移动失败，归属保持不变' : '归属保存失败'}：${describe(error)}`,
        };
      } finally {
        stopped?.release();
      }
    },
  };
}

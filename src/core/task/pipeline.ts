/**
 * 文件职责：**薄 shim**（@since task-engine-extract-s2）—— 多 agent 流水线的纯模型。
 *
 *   四个纯函数（模板渲染 / 前序输出截断 / 承接人解析 / 规格校验）已原样迁入
 *   @stratix-rts/task-engine（packages/task-engine/src/pipeline.ts）；本文件只做**再导出**与
 *   两处**薄转发**（类型签名保持上层的具体契约类型）。
 *
 *   why 两处要转发而不是直接再导出：
 *     - 契约**类型**（PipelineSpec / PipelineStepSpec / CharacterView）声明在 @stratix/contracts，
 *       而 @stratix/contracts **依赖** @stratix-rts/task-engine ⇒ 包内不能反向 import（那是环），
 *       包内改用结构化形状（PipelineSpecLike / PipelineCharacterLike）承接；
 *     - core 侧保留原类型签名做转发 ⇒ 对外导出面（名字 / 参数类型 / 返回类型）逐字不变，
 *       消费方（app/services/pipeline-service.ts、hud/panels/pipeline-catalog.ts）零改动。
 *
 *   契约**常量**（PREV_OUTPUT_MAX / MAX_PIPELINE_*）随实现下沉到包内，
 *   @stratix/contracts 侧改为原样再导出 —— 本文件仍从 '../types' 再导出（取值逐字不变）。
 *
 *   端口形状（PipelineRunnerPort）留在 core：它是 runtime → app 编排器的**端口**（装配面），
 *   不是任务域纯逻辑。
 */

import {
  resolvePipelineRepo as resolvePipelineRepoInEngine,
  resolvePipelineStepCharacterForRepo as resolvePipelineStepCharacterForRepoInEngine,
  resolvePipelineStepInstanceId as resolvePipelineStepInstanceIdInEngine,
  resolvePipelineStepCharacter as resolvePipelineStepCharacterInEngine,
  validatePipelineSpec as validatePipelineSpecInEngine,
} from '@stratix-rts/task-engine';

import {
  DEFAULT_PIPELINE_REPO_ID,
  PIPELINE_REPO_IDS,
  WORLD_PIPELINE_REPO_ID,
  type PipelineRepoId,
} from '@stratix-rts/task-engine';

import type { CharacterView, PipelineSpec, PipelineStepSpec } from '../types';

// 契约形状与冻结常量再导出：上层只认 core/task 出口（index.ts 的铁律），不跨层摸 types。
export type { PipelineSpec, PipelineStepSpec } from '../types';
export {
  MAX_PIPELINE_ISSUE_LEN,
  MAX_PIPELINE_NAME_LEN,
  MAX_PIPELINE_STEPS,
  MAX_PIPELINE_TEMPLATE_LEN,
  PREV_OUTPUT_MAX,
} from '../types';

// 纯函数再导出（实现见 @stratix-rts/task-engine）。
export {
  PREV_OUTPUT_TRUNCATION_NOTE,
  isPipelineRepoId,
  renderPipelineStepPrompt,
  truncatePrevOutput,
  validatePipelineIssue,
  validatePipelineRepo,
} from '@stratix-rts/task-engine';

// 仓词表 / 缺省值（@since mission_1798216997307_34）：值域在包内，core 原样再导出
// （上面 import 进来只为类型引用；再导出取同一份符号 —— 单一事实源不变）。
export { DEFAULT_PIPELINE_REPO_ID, PIPELINE_REPO_IDS, WORLD_PIPELINE_REPO_ID };
export type { PipelineRepoId };

/**
 * 规格校验（薄转发）：判定在包内（packages/task-engine/src/pipeline.ts），
 * 本处保留上层的具体契约类型签名（PipelineSpec）—— 判定逻辑逐字未动。
 */
export function validatePipelineSpec(
  spec: PipelineSpec
): { ok: true } | { ok: false; reason: string } {
  return validatePipelineSpecInEngine(spec);
}

/**
 * 解析一站的承接人（薄转发）：判定在包内，本处保留上层的具体契约类型签名
 * （PipelineStepSpec / CharacterView）—— 判定逻辑逐字未动。
 */
export function resolvePipelineStepCharacter(
  step: PipelineStepSpec,
  characters: readonly CharacterView[]
): CharacterView | null {
  return resolvePipelineStepCharacterInEngine(step, characters);
}

/**
 * 读一站的目标仓（薄转发，@since mission_1798216997307_34）：未声明 = 主仓
 * （判定在包内，本处保留上层的具体契约类型签名）。
 */
export function resolvePipelineRepo(step: PipelineStepSpec): PipelineRepoId {
  return resolvePipelineRepoInEngine(step);
}

/**
 * 一站的派发实例路由（薄转发，@since mission_1798216997307_34）：
 * 主仓段 / 未声明段 → 默认沙盒实例；world 段 → world 实例（映射单源在包内）。
 */
export function resolvePipelineStepInstanceId(step: PipelineStepSpec): string {
  return resolvePipelineStepInstanceIdInEngine(step);
}

/**
 * 解析一站的承接人并按仓路由（薄转发，@since mission_1798216997307_34）：
 * 判定在包内，本处保留上层的具体契约类型签名（PipelineStepSpec / CharacterView）。
 */
export function resolvePipelineStepCharacterForRepo(
  step: PipelineStepSpec,
  characters: readonly CharacterView[]
): CharacterView | null {
  return resolvePipelineStepCharacterForRepoInEngine(step, characters);
}

/**
 * runtime → app 编排器的端口形状（task_051）：core 不执行编排（零 IO），只把
 * HudCommand pipeline.start 转交给注入的实现（app 层 pipeline-service）。与 agentLink
 * 同一口径 —— runtime 认得这个口子，才不会把命令当未落地报 onUnhandled。
 * 返回值：流水线 id（发起失败也返回 id —— 坏规格落 failed 流水线，看得见）；
 * null = 端口实现自己都不认（理论不可达，防御性返回）。
 */
export interface PipelineRunnerPort {
  runPipeline(spec: PipelineSpec, issue: string): string | null;
}

/**
 * 文件职责：**派单守门的纯判定件**（task.assign 的前置判定）—— 码点长度口径与幂等命中查找。
 *
 * @since task-engine-extract-s2：自 core/task/manager.ts **原样迁入**本包
 *   （manager 是任务域的**写入面 / 组合根**（绑 core/store、core/bus、Notice 投影），
 *   整体留在主仓；但其中「不碰 store、不碰总线」的纯判定件下沉到本包，
 *   判定逻辑逐字未动 —— 守门的**文案与拒绝上报**仍留在主仓（那是面向人的一面）。
 *
 * 禁止事项：
 *   1. IO / 时钟 / 事件 —— 纯函数；
 *   2. 改口径 —— 长度按**码点**判（与 MCP 侧 countCodePoints、schema 的 maxLength 同一把尺子）。
 */

import type { CharacterTask } from './types';

/**
 * 码点长度（不是 UTF-16 code unit）—— 与 MCP 侧 args.ts 的 countCodePoints 同一把尺子。
 * why 自己有一份而不跨层 import：core 不依赖 gateway（分层：gateway → core），
 *   两处各留一个 3 行纯函数，比引入反向依赖便宜。
 * why 必须按码点：星平面字符（emoji 等）一个占 2 个 UTF-16 单元 —— 按单元判长度时
 *   同一批 prompt 在 core 与工具侧结论相反（task_267_02 R2 观察）。
 */
export function codePointLength(text: string): number {
  return Array.from(text).length;
}

/**
 * 幂等命中查找（纯函数）：按幂等键找已存在的任务。
 *
 * 幂等先于其它守门：重复提交是在取首次回执，不是重新校验并执行一遍 ——
 *   命中即原样返回既有任务（不再发 task.queued，执行环因此不会再次启动同一任务）。
 */
export function findTaskByIdempotencyKey(
  tasks: readonly CharacterTask[],
  idempotencyKey: string,
): CharacterTask | undefined {
  return tasks.find((task) => task.idempotencyKey === idempotencyKey);
}

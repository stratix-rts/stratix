/**
 * 文件职责：调用方身份的**唯一**取法 —— 活跃 driver 守门那一类工具共用这一份（task_1797399499333_14）。
 * 输入：工具入参（可选的 driver）+ McpHost 的端点缺省身份。
 * 输出：一个**形状合规**的 driver 标识（供 authorizeDriver 判定）。
 * 禁止事项：
 *   1. 在这里判「是不是活跃驱动者」—— 那是 authorizeDriver 的事（判定只有一份，见 tools/pull.ts）；
 *   2. 形状不合规时静默回落成端点缺省身份 —— 「我以为我以 xunji 行事、实际记的是 external:mcp」
 *      这类误会必须在第一次调用就暴露（invalid_arguments），不替调用方猜；
 *   3. 各工具各抄一份 —— 这份是端点缺省身份 → 入参优先这条规则的**唯一定义处**
 *      （抄一份就多一处会漂移的地方）。
 *
 * why 要入参（真实事故，2026-12-16 真机）：端点缺省身份是**端点属性**，不是**调用方属性** ——
 *   公共端点 external:mcp 被外部 agent（父会话）复用时，缺省身份 external:mcp 不是项目的活跃 driver
 *   ⇒ 守门把真实调用方挡死（活跃 driver 是 external:xunji 时，父会话连读带写全被 driver_not_active 拒）。
 *   身份因此取「driver 入参 → 端点缺省」，形状与 stratix_task_cancel / stratix_dispatch_policy_* 同一把尺。
 *
 * @since task_1797399499333_14 从 tools/dispatch-policy.ts 的私有实现抽出为共享件 ——
 *   本单给四件「按端点缺省身份鉴权且无 driver 入参」的工具补上可选 driver 入参
 *   （stratix_task_discard_delivery / stratix_delivery_merge / stratix_release_deploy /
 *   stratix_escalate_report），外加 stratix_worker_profile_set 的同款守门；
 *   判法只此一份（原先散在 dispatch-policy.ts 的私有函数里，加到第五件就得抄第五份）。
 */

import {
  DEFAULT_EXTERNAL_TASK_DRIVER,
  MAX_TASK_DRIVER_LENGTH,
  normalizeTaskDriver,
} from '../../../core/task';
import { McpToolError } from '../envelope';
import type { JsonSchemaProperty, McpHost } from '../types';

/**
 * 调用方身份（@since task_1797399499333_14）：**入参 driver 优先**，缺省取当前 MCP 端点的缺省身份
 * （公共端点 external:mcp，副驾端点 ui-copilot）。
 *
 * why 显式给的 driver 形状不合规当场拒（invalid_arguments），不静默回落成别人的身份 ——
 *   「我以为我以 xunji 行事、实际记的是 external:mcp」这类误会必须在第一次调用就暴露。
 * 形状与 core 的 normalizeTaskDriver 同一份（trim 后 1..100 码点、不含空白与控制字符）。
 */
export function resolveCallerDriver(
  args: Readonly<Record<string, unknown>>,
  host: McpHost,
): string {
  const explicit = args.driver;
  const raw = explicit === undefined || explicit === null
    ? (host.defaultDriver ?? DEFAULT_EXTERNAL_TASK_DRIVER)
    : explicit;
  if (typeof raw !== 'string') {
    throw new McpToolError('invalid_arguments', '参数 driver 必须是字符串');
  }
  const driver = normalizeTaskDriver(raw);
  if (!driver) {
    throw new McpToolError('invalid_arguments', 'driver 不能含空白或控制字符，且最长 100 字');
  }
  return driver;
}

/**
 * 可选 driver 入参的 schema 属性（各工具共用同一份形状与文案 —— 抄一份就多一处会漂移的地方）。
 * 形状：字符串、1..100 码点（MAX_TASK_DRIVER_LENGTH，与 core 的 normalizeTaskDriver 同一把尺）。
 * pattern（task_1798504449100_56 · S8 回写）：core 门事实 = 不含空白与 C0/C1 控制字符 ——
 *   `^[^\s\u0000-\u001f\u007f]+$` 与 normalizeTaskDriver 的两条拒收（/\s/u.test、C0/C1 逐码点查）
 *   等价；广播出去后客户端校验器与运行期 schema 门执行同一形状（validation.ts 的 pattern 段）。
 */
export const CALLER_DRIVER_ARG_PROPERTY: JsonSchemaProperty = {
  type: 'string',
  minLength: 1,
  maxLength: MAX_TASK_DRIVER_LENGTH,
  pattern: '^[^\\s\\u0000-\\u001f\\u007f]+$',
  description: '项目活跃驱动者标识；缺省使用当前 MCP 端点身份（公共端点 external:mcp，副驾端点 ui-copilot）。',
};

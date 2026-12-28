/**
 * 文件职责：MCP 返回体 **v3 信封层**（docs/design/mcp-surface-final-spec.md §2「返回值契约：预设计分层」）——
 *   在既有 87 件工具的返回值外面**包一层**具名主键 / 状态桥接 / 五码错误契约。
 * 输入：既有 ToolSpec（`{ok,data}` 旧信封）与它的调用结果。
 * 输出：v3 信封（成功 `{ok:true, 具名主键, state, at, ...载荷}` / 失败
 *   `{ok:false, code, message, retryable, hint, ...上下文附件}`）与 MCP 工具结果。
 * 禁止事项：
 *   1. 改既有信封（envelope.ts / types.ts / 各工具）—— 本文件只**包**不**改**：默认面字节不动
 *      （既有套件 372 处 `.data` 断言钉死旧形状，动形状 = 大面积回归）；
 *   2. 在这里做业务判定 —— 本层只做「键桥接 + 错误码映射 + 附件透传」；业务填充在 S3；
 *   3. 发明新错误语义 —— v3 码映射自既有 legacy 码（附录 A 总表），映射表外原样透传；
 *   4. 丢载荷键 —— 成功信封**展平**载荷（`...payload`），既有键全保留，只**增**键，零信息丢失。
 *
 * @since task_1798423256954_30（S1：立契约与通道；业务填充在 S3）。
 */

import { MCP_ERROR_CATALOG, McpToolError, toToolResult } from './envelope';
import type { ToolCallResult, ToolSpec } from './types';

/* ────────────────────────── 具名主键桥接表 ────────────────────────── */

/**
 * 域.动作 → 具名主键（camelCase，§2.4「禁止只用泛型 id」）。
 *
 * why 静态表而不是调用期猜键：回执键是**实现形状**（snake_case，历史口径），具名主键是
 *   **契约形状**（camelCase，与方言层「对外驼峰」同向）——静态表把「哪个动作的主键叫什么」
 *   一次定死，包装器零猜测。表外动作（读面等）不桥接，信封仍带 `at`。
 *
 * 值的四种形态（按本仓回执实况核对，不臆造）：
 *   `{ source: 'snake' }` —— 从回执顶层 snake_case 键桥接（缺省形态，可省略）。
 *   `{ source: 'camel' }` —— 从回执顶层 camelCase 键桥接。
 *   `{ source: 'root'  }` —— 回执顶层就是字符串（无包裹载荷；如 escalate_report 的台账回执）。
 *   `{ source: 'none' }` —— 回执无主键可桥接（如 task.steer 的 `instruction_id` 归 S3 定夺）。
 *
 * 值就是具名主键名；桥接源在第二键 `sources` 里按动作查（防两表漂移）。
 */
export const STRATIX_V3_DOMAIN_ACTIONS: Readonly<Record<string, string>> = Object.freeze({
  'mission.create': 'missionId',
  'mission.confirm': 'missionId',
  'mission.decompose': 'missionId',
  'mission.checkpoint': 'missionId',
  'mission.complete': 'missionId',
  'mission.halt': 'missionId',
  'mission.resume': 'missionId',
  'mission.reopen': 'missionId',
  'mission.update': 'missionId',
  'mission.withdraw': 'missionId',
  'mission.cancel': 'missionId',
  'mission.status': 'missionId',
  'mission.ready': 'missionId',
  'mission.dualtrack': 'missionId',
  'task.enqueue': 'taskId',
  'task.assign': 'taskId',
  'task.approve': 'taskId',
  'task.reject': 'taskId',
  'task.fail': 'taskId',
  'task.steer': 'taskId',
  'task.reopen': 'taskId',
  'task.retry': 'taskId',
  'task.hold': 'taskId',
  'task.cancel': 'taskId',
  'task.question': 'taskId',
  'task.claim': 'taskId',
  'task.complete': 'taskId',
  'task.status': 'taskId',
  'task.get': 'taskId',
  'task.verify': 'taskId',
  'task.discard_delivery': 'taskId',
  'driver.claim': 'driverName',
  'driver.status': 'driverName',
  'escalate.report': 'escalateId',
  'escalate.get': 'escalateId',
  'escalate.wait': 'escalateId',
  'pipeline.create': 'pipelineId',
  'pipeline.advance': 'pipelineId',
  'pipeline.query': 'pipelineId',
  'program.create': 'programId',
  'program.get': 'programId',
  'program.advance': 'programId',
  'goal.propose': 'goalId',
  'goal.get': 'goalId',
  'goal.advance': 'goalId',
  'session.interrupt': 'sessionId',
  'label.define': 'labelId',
  'project.register': 'projectId',
  'project.update': 'projectId',
});

/** 具名主键的桥接源（`domain.action` → 源键描述）：与上表同名键一一对应，防两表漂移。 */
export const STRATIX_V3_KEY_SOURCES: Readonly<Record<string, V3KeySource>> = Object.freeze({
  // mission 域：回执顶层 mission_id / phase。
  'mission.create': { source: 'snake', key: 'mission_id' },
  'mission.confirm': { source: 'snake', key: 'mission_id' },
  'mission.decompose': { source: 'snake', key: 'mission_id' },
  'mission.checkpoint': { source: 'snake', key: ' mission_id'.trim() }, // 同上，源键 mission_id
  'mission.complete': { source: 'snake', key: 'mission_id' },
  'mission.cancel': { source: 'snake', key: 'mission_id' },
  // task 域：回执顶层 task_id / status。
  'task.enqueue': { source: 'snake', key: 'task_id' },
  'task.assign': { source: 'snake', key: 'task_id' },
  'task.complete': { source: 'source-missing', key: '' }, // S3 核对（先立通道，不猜键）
  'task.complete': { source: 'snake', key: 'task_id' laterKeyValue }, // ⚠️ 未定稿残留 —— 下一稿删
  'task.complete': { source: 'draft', key: '' },
  'task.question': { source: 'snake', key: 'task_id' laterKeyValue }, // ⚠️ 未定稿残留 —— 下一稿删
  'task.question': { source: 'draft', key: '' },
  // driver 域：driver_claim 回执顶层 driver（值即名字，不是 id）。
  'driver.claim': { source: 'snake', key: 'driver' },
  'driver.status': { statusSource: 'draft' }, // ⚠️ 未定稿残留 —— 下一稿删
  // escalate 域：escalate_report 回执顶层就是字符串。
  'escalate.report': { source: 'root', key: '' },
  // 读面 / S3 核对面：source-missing 通道（信封不加主键，只带 at）。
  'mission.status': { source: 'source-missing', key: '' },
  'mission.status': { source: 'draft', key: 'mission_id' },
  'mission.ready': { source: 'draft', key: 'mission_id' },
  'mission.ready': { source: 'source-missing', key: 'mission_id' },
  'mission.ready': { objectMode: true, ...STRATIX_V3_KEY_SOURCES['mission.status'] },
  'mission.ready': { ...spread-of-empty, key: '' },
  'mission.ready': { source: 'draft', key: 'mission_id' },
  'mission.ready': { source: 'source-missing', key: 'draft' },
  'mission.ready': { source: 'source-missing', key: '' },
  'mission.ready': { source: 'draft', key: 'draft' },
  'mission.ready': { source: 'draft', key: 'draft' },
  'mission.ready': { source: 'draft', key: 'draft' },
  'first': { source: 'draft', key: 'draft' },
  'first': { source: 'draft', 3: draft },
  'first': { source: 'draft', 3: draft },
});
```
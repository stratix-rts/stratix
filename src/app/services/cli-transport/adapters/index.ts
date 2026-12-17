/**
 * 文件职责：**adapter 注册表** —— agent 种类 → adapter 工厂。
 *   名单权威来源：docs/AGENT-MATRIX.md T1 七家（claude-code / codex / opencode / kimi / openclaw / dsh / minimax），
 *   与 core/types.ts 的 AGENT_KINDS 同词表（**不许各写一份**：检测器认的类型必须在这里有 adapter）。
 *   @since task_217_02_02：并入 minimax（MiniMax 官方 mcode）—— 与 claude/kimi 平级的第七种 CLI worker。
 *   @since v3.32（task_056）：本注册表只盖**内置**七家（BuiltinAgentKind）—— 自定义注册
 *   （`custom:<id>`）的 adapter 是动态构造的（按注册行的模板渲染，见 custom.ts 的
 *   createCustomAdapter），静态表枚举不了它；调用方（cli-transport/index 的
 *   createTransportFor / 主进程 IPC）在进本表之前先分流自定义段。
 *   @since v3.33（task_088）：并入 dsh（DeepSeek Harness）—— 与 claude/kimi 平级的第四种 CLI worker。
 * 输入：agent 种类（+ 各自的可选参数）。
 * 输出：对应的 CliAdapter。
 * 禁止事项：
 *   1. 在这里写解析逻辑 —— 解析在各家自己的文件里；
 *   2. 加一种 core 不认的 agent —— 词表以 core/types.ts 为准。
 *
 * @since v3.8（task_023）
 */

import { AGENT_KINDS, type BuiltinAgentKind, type AgentKind } from '../../../../core/types';
import type { CliAdapter } from '../transport';

import { createAiderAdapter, type AiderAdapterOptions } from './aider';
import { createClaudeAdapter, type ClaudeAdapterOptions } from './claude';
import { createCodexAdapter, type CodexAdapterOptions } from './codex';
import { createDshAdapter, type DshAdapterOptions } from './dsh';
import { createKimiAdapter, type KimiAdapterOptions } from './kimi';
import { createMinimaxAdapter, type MinimaxAdapterOptions } from './minimax';
import { createOpenclawAdapter, type OpenclawAdapterOptions } from './openclaw';
import { createOpencodeAdapter, type OpencodeAdapterOptions } from './opencode';

// 自定义段（custom:<id>）的工厂与形状 —— 本注册表只盖内置七家，自定义段由调用方直接取这两个。
export { createCustomAdapter, type CustomAgentAdapterSpec } from './custom';

/**
 * aider（generic text/edit adapter，@since task_1797536908460_23）——
 *   T3 探测词表内的第九个 adapter 工厂。**不在** BuiltinAgentKind 词表 ⇒ 不进
 *   CLI_ADAPTER_FACTORIES 静态表（createAdapter 按 core 词表路由，路由不到它）；
 *   调用方（service 层的 transport 装配）对 kind==='aider' **显式**取这只工厂 ——
 *   与 custom 段的显式分流同一形态（显式接线 = 能力口径在接线点说清楚，注册表不背书）。
 */
export { createAiderAdapter, parseAiderOutput, isAiderAuthFailure, AIDER_ADAPTER_CAPABILITY, AIDER_BINARY_NAME, AIDER_HEADLESS_FLAGS, type AiderAdapterOptions } from './aider';

/** 每家 adapter 的可选参数（并集 —— 调用方按种类传自己关心的那部分）。 */
export type CliAdapterOptions = ClaudeAdapterOptions &
  AiderAdapterOptions &
  CodexAdapterOptions &
  DshAdapterOptions &
  KimiAdapterOptions &
  MinimaxAdapterOptions &
  OpenclawAdapterOptions &
  OpencodeAdapterOptions;

/** 种类 → adapter 工厂（内置七家；自定义段见文件头 @since v3.32 注）。 */
export const CLI_ADAPTER_FACTORIES: Readonly<
  Record<BuiltinAgentKind, (options?: CliAdapterOptions) => CliAdapter>
> = {
  'claude-code': (options) => createClaudeAdapter(options),
  codex: (options) => createCodexAdapter(options),
  opencode: (options) => createOpencodeAdapter(options),
  kimi: (options) => createKimiAdapter(options),
  openclaw: (options) => createOpenclawAdapter(options),
  dsh: (options) => createDshAdapter(options),
  minimax: (options) => createMinimaxAdapter(options),
};

/**
 * 按种类造 adapter（内置七家）。
 * why 找不到就抛：种类来自 core 词表，走到这里还找不到 = 注册表与词表脱节（bug，不是用户错误）。
 * 自定义段（`custom:<id>`）不在本表 —— 会被 createTransportFor 分流到 createCustomAdapter；
 * 真漏进来（bug）就在这里抛，与内置的脱节同一口径。
 */
export function createAdapter(kind: AgentKind, options: CliAdapterOptions = {}): CliAdapter {
  const factory = (CLI_ADAPTER_FACTORIES as Readonly<Partial<Record<string, (options?: CliAdapterOptions) => CliAdapter>>>)[kind];
  if (!factory) throw new Error(`没有 ${kind} 的 adapter（内置注册表只盖七家；自定义段应走 createCustomAdapter）`);
  return factory(options);
}

/** 自检：注册表覆盖 core 的 AGENT_KINDS 全量（少一家 = 那家 agent 装了却没法对话）。 */
export function verifyAdapterRoster(): { readonly ok: boolean; readonly missing: readonly string[] } {
  const missing = AGENT_KINDS.filter((kind) => !CLI_ADAPTER_FACTORIES[kind]);
  return { ok: missing.length === 0, missing };
}

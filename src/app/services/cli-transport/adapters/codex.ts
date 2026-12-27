/**
 * 文件职责：**Codex CLI** 的 adapter —— 把 `codex exec --json` 的 JSONL 事件流翻译成公共 TransportEvent。
 *   契约依据：docs/AGENT-MATRIX.md T1 行（`codex exec "<prompt>"` / `codex exec resume <id>` / `--json`）。
 * 输入：一行 JSONL 文本（runtime 切好行）。
 * 输出：TransportEvent[]。
 * 禁止事项：
 *   1. 在这里 spawn 进程 —— 纯函数，进程生命周期归 runtime.ts；
 *   2. 只认一种事件格式 —— codex 有**两代**格式（新 `type/item.*`、旧 `msg.*`），
 *      只认一代会在版本切换时整轮静默无输出（这是最容易被忽略的坑）。
 *
 * 新格式（rollout v2）：
 *   {"type":"thread.started","thread_id":"th_..."}
 *   {"type":"item.started","item":{"id":"i0","type":"command_execution","command":"ls"}}
 *   {"type":"item.completed","item":{"id":"i0","type":"command_execution","aggregated_output":"a\n","exit_code":0}}
 *   {"type":"item.completed","item":{"id":"i1","type":"agent_message","text":"pong"}}
 *   {"type":"turn.completed","usage":{...}}
 * 旧格式（`msg.*` 信封）：
 *   {"id":"0","msg":{"type":"agent_message","message":"pong"}}
 *   {"id":"1","msg":{"type":"exec_command_begin","command":["bash","-lc","ls"],"call_id":"c1"}}
 *   {"id":"2","msg":{"type":"exec_command_end","call_id":"c1","stdout":"a\n","exit_code":0}}
 *   {"id":"3","msg":{"type":"session_configured","session_id":"..."}}
 *
 * @since v3.8（task_023）
 */

import {
  asRecord,
  asString,
  tryParseJson,
  type CliAdapter,
  type SpawnOptions,
  type TransportEvent,
} from '../transport';

import {
  compatFixture,
  type AdapterCapabilityDeclaration,
} from './capability';

/** 会话 id：codex 的语义是 thread id / session id，原样透传。 */
export function parseCodexLine(line: string): readonly TransportEvent[] {
  const event = tryParseJson(line);
  if (!event) return [];

  // —— 旧格式：msg 信封 ——
  const legacy = asRecord(event.msg);
  if (legacy) return parseLegacy(legacy);

  // —— 新格式：type 顶层 ——
  const type = asString(event.type);
  switch (type) {
    case 'thread.started': {
      const threadId = asString(event.thread_id);
      return threadId ? [{ type: 'session', sessionId: threadId }] : [];
    }
    case 'item.started':
      return parseItem(event, 'started');
    case 'item.completed':
      return parseItem(event, 'completed');
    case 'error': {
      const message = asString(event.message) ?? 'codex 报错';
      return [{ type: 'error', message, code: 'cli_error' }];
    }
    default:
      return [];
  }
}

/** 新格式的 item：区分「开始用工具」与「工具回来了 / agent 说话了」。 */
function parseItem(
  event: Record<string, unknown>,
  phase: 'started' | 'completed'
): readonly TransportEvent[] {
  const item = asRecord(event.item);
  if (!item) return [];
  const itemType = asString(item.type);
  const id = asString(item.id) ?? undefined;

  if (itemType === 'agent_message') {
    const text = asString(item.text);
    return text ? [{ type: 'message', text }] : [];
  }
  if (itemType === 'reasoning') return []; // 思考过程不上送（UI 不展示，也免得刷屏）。
  if (itemType === 'command_execution' || itemType === 'mcp_tool_call' || itemType === 'web_search') {
    if (phase === 'started') {
      return [
        {
          type: 'tool_use',
          tool: itemType,
          input: item.command ?? item.args ?? item.query,
          id,
        },
      ];
    }
    const output =
      asString(item.aggregated_output) ?? asString(item.output) ?? asString(item.text) ?? undefined;
    return [{ type: 'tool_result', tool: itemType, text: output, id }];
  }
  if (itemType === 'file_change') {
    return phase === 'started' ? [{ type: 'tool_use', tool: itemType, id }] : [];
  }
  return [];
}

/** 旧格式：msg.type 分派。 */
function parseLegacy(msg: Record<string, unknown>): readonly TransportEvent[] {
  const type = asString(msg.type);
  switch (type) {
    case 'agent_message': {
      const text = asString(msg.message) ?? asString(msg.text);
      return text ? [{ type: 'message', text }] : [];
    }
    case 'agent_reasoning':
      return [];
    case 'exec_command_begin':
    case 'exec_command_begin_patch':
      return [
        {
          type: 'tool_use',
          tool: 'exec_command',
          input: msg.command,
          id: asString(msg.call_id) ?? undefined,
        },
      ];
    case 'exec_command_end':
    case 'exec_command_end_patch':
      return [
        {
          type: 'tool_result',
          tool: 'exec_command',
          text: asString(msg.stdout) ?? asString(msg.stderr) ?? undefined,
          id: asString(msg.call_id) ?? undefined,
        },
      ];
    case 'session_configured': {
      const sessionId = asString(msg.session_id);
      return sessionId ? [{ type: 'session', sessionId }] : [];
    }
    case 'error': {
      const message = asString(msg.message) ?? 'codex 报错';
      return [{ type: 'error', message, code: 'cli_error' }];
    }
    default:
      return [];
  }
}

export interface CodexAdapterOptions {
  /** 追加的环境变量。 */
  readonly env?: Readonly<Record<string, string>>;
  /** codex 的子命令；缺省 'exec'（exec 本身就是 headless 模式）。 */
  readonly subcommand?: string;
}

/** 造 Codex adapter。 */
export function createCodexAdapter(options: CodexAdapterOptions = {}): CliAdapter {
  const subcommand = options.subcommand ?? 'exec';
  return {
    kind: 'codex',
    binary: 'codex',
    outputMode: 'jsonl',
    buildArgs(prompt: string, spawnOptions: SpawnOptions = {}): readonly string[] {
      const args: string[] = [subcommand, '--json'];
      // 角色级模型绑定（@since task_254_02）：codex 的模型旗标是 `--model <MODEL>`（短旗标 `-m`）。
      // 位置：**旗标先于位置参数**（prompt / session 参数之前）—— 与各家既有参数顺序一致
      //   （`exec --json` 是子命令与它的全局旗标，模型旗标跟在同一层，其后才是 `resume` / prompt）。
      // 没有绑定（null / 缺省）⇒ **一个旗标都不加**，argv 与绑定功能落地前逐字相同。
      const model = spawnOptions.model;
      if (model) args.push('--model', model);
      // 会话 id 原样透传：codex 的恢复语义是 `codex exec resume <id>`。
      const sessionId = spawnOptions.sessionId;
      if (sessionId) args.push('resume', sessionId);
      // 最终结果 schema（@since task_1797456457006_1 · Agent 兼容 P0-3）：
      //   调用方给了 `responseSchemaPath` ⇒ push `--output-schema <FILE>`（help 原文吃**文件路径**，
      //   且与 review 模式互斥 —— adapter 只原样拼路径，落盘归调用方，本文件零文件 IO）。
      //   **没给 ⇒ 一个旗标都不加**，argv 与接线前逐字相同（增强缺席 = 零行为变更）。
      //   旗标形态（@since task_1797916649390_17 · S3）：**真机复核**（codex 0.179.0）——
      //   help 实读 `--output-schema <FILE>` =「Path to a JSON Schema file … Not supported with review」；
      //   反证更硬：schema 文件缺席时 codex 自己报「Failed to read output schema file …: No such file
      //   or directory」⇒ 参数**确定是文件路径**（不是内联 JSON 串）。
      //   证据：__fixtures__/task-1797916649390_17/（codex-0.179.0-exec-help.txt /
      //   codex-0.179.0-output-schema-missing-file-stderr.txt）。
      //   ⇒ reviewer 口径（mission_1798353012567_32 起）：file-path 形态由**调用方层**把 schema 落成
      //   临时文件再传 responseSchemaPath（spawn 前写入、收尾后删除；helper 见 ../schema-file.ts），
      //   codex 因此走 **schema 面**；adapter 仍只拼字面量、零文件 IO ——
      //   口径落点见 src/app/services/eval-optimize-agent.ts 的 resolveEvalOptimizeReviewSchemaMode。
      const schemaPath = spawnOptions.responseSchemaPath;
      if (schemaPath) args.push('--output-schema', schemaPath);
      args.push(prompt);
      return args;
    },
    /**
     * 最终结果 schema 接线声明（@since task_1797456457006_1 · P0-3）——
     *   与 buildArgs 里的 `--output-schema` 装配一一对应（声明有、装配无 ⇒ 契约测试红）。
     */
    responseSchemaSupport: { flag: '--output-schema', form: 'file-path' },
    parseLine: parseCodexLine,
    async prepare(spawnOptions: SpawnOptions): Promise<SpawnOptions> {
      if (!options.env) return spawnOptions;
      return { ...spawnOptions, env: { ...options.env, ...(spawnOptions.env ?? {}) } };
    },
  };
}

/**
 * **能力声明**（@since task_1797400632662_18）—— 本文件这一版 adapter 的能力等级。
 *
 * 口径（逐条对应上面的实现，不是愿望）：
 *   - 流式：outputMode='jsonl' ⇒ 逐行机器事件（新 `type/item.*` 与旧 `msg.*` 两代都认）；
 *   - schema：CLI 侧**有** `--output-schema <FILE>`（codex exec --help 0.178.0 实读；吃文件路径、
 *     与 review 模式互斥），本 adapter 已接线（@since task_1797456457006_1 · P0-3）：
 *     SpawnOptions.responseSchemaPath 存在 ⇒ buildArgs push `--output-schema <路径>`；
 *     装配有单测证实；**真机成功回合样例已入仓**（@since task_1797916649390_17 · S3）：
 *     codex 0.179.0 带 `--output-schema <FILE>` 跑成功（exit 0 · turn.completed），
 *     终局消息（`item.completed` → `agent_message`）符合 schema —— 样例见
 *     `__fixtures__/task-1797916649390_17/`（该回合样例已并入下方 evidence 列，manifest 侧
 *     machineEvents / finalStructuredOutput 同引同一份：@since task_1798355196938_8 + task_1798356266188_11）；
 *   - resume：buildArgs 把 sessionId 透传给 `exec resume <id>`；
 *   - cancel：只有本地杀进程树；
 *   - steer：没有这个钩子。
 */
export const CODEX_ADAPTER_CAPABILITY: AdapterCapabilityDeclaration = {
  kind: 'codex',
  binary: 'codex',
  streaming: 'line-events',
  schema: 'wired',
  resume: 'session-id-flag',
  resumeFlag: 'resume',
  cancel: 'local-kill',
  steer: 'none',
  cliVersion: '0.178.0',
  evidence: [
    compatFixture('codex-0.178.0-version.txt'),
    compatFixture('codex-0.178.0-exec-help.txt'),
    // S3（task_1797916649390_17）：codex 侧真机样例 —— 旗标形态（吃文件路径）+ 一条成功回合。
    //   回合样例 .jsonl 自 task_1798356266188_11 起**并入本列**：维度①守卫
    //   （cli-transport-compat-contract-p0.test.ts）要求「声明引用的真机事件流样例」必须**同时**
    //   出现在 manifest 的 machineEvents 证据里（声明与投影同源）—— manifest 侧已同引同一份
    //   （codex machineEvents 升 verified 的唯一事件流证据）⇒ 两侧同列，守卫成立。
    //   射程：这条样例只证**新代 rollout v2 `type/item.*`**（无工具调用的单轮）；旧代 `msg.*` 与
    //   工具事件（command_execution 等）仍只有合成样例重放（task-1797444860067_17 · synthesized）。
    'src/app/services/cli-transport/adapters/__fixtures__/task-1797916649390_17/codex-0.179.0-version.txt',
    'src/app/services/cli-transport/adapters/__fixtures__/task-1797916649390_17/codex-0.179.0-exec-help.txt',
    'src/app/services/cli-transport/adapters/__fixtures__/task-1797916649390_17/codex-0.179.0-output-schema-argv.txt',
    'src/app/services/cli-transport/adapters/__fixtures__/task-1797916649390_17/codex-0.179.0-output-schema-turn.jsonl',
    'src/app/services/cli-transport/adapters/__fixtures__/task-1797916649390_17/codex-0.179.0-output-schema-missing-file-stderr.txt',
    'src/app/__tests__/cli-transport-adapters.test.ts',
  ],
  notes: [
    '流式=逐行 JSONL（rollout v2 的 type/item.* 与旧 msg.* 双代兼容；新代有 codex 0.179.0 真机成功回合样例，旧代与工具事件仅合成样例重放）。',
    'schema=--output-schema <FILE>（help 实读 + 装配单测证实 + 真机成功回合样例：codex 0.179.0 exit 0；吃文件路径——codex 自己报「Failed to read output schema file」——且与 review 模式互斥 ⇒ 调用方落盘，adapter 零 IO；manifest 侧 finalStructuredOutput 已升 verified，task_1798355196938_8）。',
    'reviewer 口径=schema 面（mission_1798353012567_32 起，file-path 形态）：调用方层把 schema 落成临时文件传 responseSchemaPath（spawn 前写入、收尾后删除，helper 见 cli-transport/schema-file.ts）；claude-code 同为 schema 面（内联形态）——判据见 eval-optimize-agent.ts 的 resolveEvalOptimizeReviewSchemaMode。',
    'resume=exec resume <id>（session id 原样透传）。',
    'cancel=本地 killTree；codex 进程即执行体，无远端可收。',
    'steer=无（CliAdapter 契约里没有 steer 钩子）。',
  ],
  docAnchor: 'Codex CLI',
};

/**
 * 单测：**Agent 兼容基线第一刀**（@since task_1797444860067_17）。
 *
 * 覆盖三块：
 *   1. fixture 驱动的契约测试（内置七家每家 ≥1）—— 解析合同用固定版本样例逐行重放：
 *      claude / kimi / dsh 用既有**真机归档** fixture；codex / opencode / openclaw / minimax
 *      用本任务 fixture（真机样例 lift + 双代合成样例，出处见 fixture 目录 README）；
 *      codex 另有一条 S3 **真机成功回合**（task-1797916649390_17 · real-machine）逐行重放
 *      （@since task_1798356266188_11：manifest.machineEvents 升 verified 的重放证据）；
 *   2. registry ↔ manifest 一致性守卫 —— capability-registry 声明的流式等级必须能从
 *      `manifestForKind(kind).outputMode` 推出同一等级（两张表各写一份就会漂移，红测试钉住）；
 *      并抽查 transport 全链（假工厂，不真拉进程）；
 *   3. 探测记录守卫 —— `detectAgentRecord` 的四样新事实（launchPath / installSource /
 *      version / auth）逐项落位；环境变量与凭据文件里的密钥**值**绝不进
 *      record / serialize / persist 任何输出。
 *
 * 注入纪律：不真调外部二进制（假 execFn / 假 ProcessFactory）、不真碰用户家目录
 *   （临时目录 + 注入 existsFn）、不写真实数据目录（dataDir 指向临时目录）。
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import {
  classifyInstallSource,
  detectAgentRecord,
  type AgentDetectionTarget,
  type AgentProbeReadback,
  type AuthObservation,
  type AuthObservationStatus,
  type ExecFn,
  type ExecOutcome,
} from '../services/agent-detector';
import { persistProbeRecord, serializeProbeRecord } from '../services/agent-detector-record';
import {
  ADAPTER_CAPABILITY_DECLARATIONS,
  ADAPTER_CAPABILITY_EXCLUSIONS,
  ADAPTER_PROBE_DECLARATIONS,
  findCapabilityExclusion,
  streamingLevelOf,
  verifyAdapterProbeVocabulary,
} from '../services/cli-transport/adapters/capability-registry';
import {
  PROBE_VERDICTS,
  SESSION_TAIL_FORMATS,
  type ProbeVerdict,
} from '../services/cli-transport/executor-capabilities';
import { createAiderAdapter } from '../services/cli-transport/adapters/aider';
import type {
  AdapterResumeLevel,
  AdapterSchemaLevel,
  AdapterStreamingLevel,
} from '../services/cli-transport/adapters/capability';
import { createClaudeAdapter, parseClaudeLine } from '../services/cli-transport/adapters/claude';
import { parseCodexLine } from '../services/cli-transport/adapters/codex';
import { parseDshLine } from '../services/cli-transport/adapters/dsh';
import { parseKimiStreamJsonLine } from '../services/cli-transport/adapters/kimi';
import { createMinimaxAdapter, parseMinimaxLine, parseMinimaxStderrLine } from '../services/cli-transport/adapters/minimax';
import { createOpenclawAdapter, parseOpenclawOutput } from '../services/cli-transport/adapters/openclaw';
import { parseOpencodeLine } from '../services/cli-transport/adapters/opencode';
import {
  ADAPTER_MANIFEST_EVIDENCE,
  manifestForKind,
  projectAdapterManifest,
  withAuthObservation,
  withProbeFacts,
  type CapabilityEvidenceStatus,
} from '../services/cli-transport/manifest';
import { createCliTransport } from '../services/cli-transport/runtime';
import type { TransportEvent } from '../services/cli-transport/transport';
import { collect, createFakeProcessFactory } from './helpers/fake-process';

// ============================================================================
// 夹具读取
// ============================================================================

/** 本任务 fixture 目录（合成样例 + 真机样例 lift；出处逐个见目录 README 表格）。 */
const FIX_DIR = path.join(
  __dirname,
  '../services/cli-transport/adapters/__fixtures__/task-1797444860067_17'
);
/** task_217_01 既有真机归档 fixture 目录（claude / kimi）。 */
const LEGACY_DIR = path.join(__dirname, '../services/cli-transport/adapters/__fixtures__/task-217-01');
/** task_219 的 dsh 端点夹具目录（桩上游真机样例）。 */
const DSH_DIR = path.join(__dirname, '../services/cli-transport/adapters/__fixtures__/task-219');
/** S3 续作真机样例目录（codex 0.179.0 · `codex exec --json` 成功回合 · real-machine；@since task_1798356266188_11）。 */
const S3_CODEX_DIR = path.join(
  __dirname,
  '../services/cli-transport/adapters/__fixtures__/task-1797916649390_17'
);

/** 读 fixture 文本并按行拆（去空行）。 */
function readLines(relPath: string, baseDir: string = FIX_DIR): string[] {
  return fs
    .readFileSync(path.join(baseDir, relPath), 'utf8')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

/** 读整个 fixture 文本（openclaw 整篇 JSON 文档 / stderr 单行文案用）。 */
function readWhole(relPath: string, baseDir: string = FIX_DIR): string {
  return fs.readFileSync(path.join(baseDir, relPath), 'utf8').trim();
}

/** 逐行重放：parse 函数对 fixture 每行各喂一次，收集全部产出。 */
function replay(
  parse: (line: string) => readonly TransportEvent[],
  lines: readonly string[]
): TransportEvent[] {
  return lines.flatMap((line) => [...parse(line)]);
}

// ============================================================================
// 1. fixture 驱动的契约测试（内置七家每家 ≥1）
// ============================================================================

describe('fixture 驱动的契约测试（七家逐家重放）', () => {
  test('claude：2.1.348 样例（按 2.1.337 真机合同合成）→ session + message，result 不重复上送', () => {
    const events = replay(parseClaudeLine, readLines('claude-code-2.1.348-exec-turn.jsonl'));
    expect(events).toEqual([
      { type: 'session', sessionId: '3f2c1a44-6f0a-4b6e-9a21-6bc46a1e01d7' },
      { type: 'message', text: 'PONG-1797444860067' },
    ]);
  });

  test('claude：既有真机归档（2.1.337）重放同合同仍成立（会话 id 一致、正文一次、result 不重复上送）', () => {
    const events = replay(
      parseClaudeLine,
      readLines('claude-stream-json-2.1.337-glm-5.3-flash.jsonl', LEGACY_DIR)
    );
    // 归档样例的每个事件都自带 session_id ⇒ 直测重放逐条产 session（id 全一致；runtime 闸门负责去重）。
    const sessionIds = new Set(
      events.filter((event) => event.type === 'session').map((event) => event.sessionId)
    );
    expect([...sessionIds]).toEqual(['b5673f1e-23de-42da-9de4-c704e467ac96']);
    expect(events.filter((event) => event.type === 'message' && event.text === 'PING-217-GLMSTREAM')).toHaveLength(1);
  });

  test('codex：0.178.0 新式 rollout v2 → session + 工具事件 + message（turn.completed 无事件）', () => {
    const events = replay(parseCodexLine, readLines('codex-0.178.0-exec-turn.jsonl'));
    expect(events).toEqual([
      { type: 'session', sessionId: 'th_1797444860067_a1' },
      { type: 'tool_use', tool: 'command_execution', input: 'echo PING-1797444860067', id: 'i0' },
      { type: 'tool_result', tool: 'command_execution', text: 'PING-1797444860067\n', id: 'i0' },
      { type: 'message', text: 'PONG-1797444860067' },
    ]);
  });

  test('codex：旧 msg.* 信封（legacy 代）→ session_configured→session + agent_message→message', () => {
    const events = replay(parseCodexLine, readLines('codex-0.178.0-legacy-msg.jsonl'));
    expect(events).toEqual([
      { type: 'session', sessionId: 'legacy-session-1797444860067' },
      { type: 'message', text: 'PONG-LEGACY-1797444860067' },
      { type: 'tool_result', tool: 'exec_command', text: 'PING-LEGACY-1797444860067\n', id: 'c1' },
    ]);
  });

  test('codex：0.179.0 真机成功回合（S3 · real-machine）→ thread.started→session、agent_message→message；item 级 warning error / reasoning / turn.* 不上送', () => {
    // manifest.machineEvents 升 verified 的重放证据（task_1798356266188_11）：同一份真机 stdout 逐行过 adapter。
    const lines = readLines('codex-0.179.0-output-schema-turn.jsonl', S3_CODEX_DIR);
    // 样例形状自检（样例被换掉 ⇒ 这里红）：6 行、新代 type 顶层信封、无 msg.* 旧代信封；
    //   第 2 行是 item 级 error（severity=warning 的模型元数据告警）—— 回合照样成功。
    const raw = lines.map(
      (line) => JSON.parse(line) as { type?: string; msg?: unknown; item?: { type?: string; severity?: string } }
    );
    expect(raw.map((event) => event.type)).toEqual([
      'thread.started',
      'item.completed',
      'turn.started',
      'item.completed',
      'item.completed',
      'turn.completed',
    ]);
    expect(raw.every((event) => event.msg === undefined)).toBe(true);
    expect(raw[1]?.item?.type).toBe('error');
    expect(raw[1]?.item?.severity).toBe('warning');
    // adapter 逐行映射：只有 thread.started 与 agent_message 两条上送，其余四行刻意不上送。
    expect(replay(parseCodexLine, lines)).toEqual([
      { type: 'session', sessionId: '01a29c32-4f6f-7a63-a88d-151f524206b9' },
      { type: 'message', text: '{"decision":"pass","summary":"codex 真机探针","differences":[]}' },
    ]);
  });

  test('opencode：2.5.1 两家族（扁平 sessionID + SDK properties.part）→ session + message + error{cli_error}', () => {
    const events = replay(parseOpencodeLine, readLines('opencode-2.5.1-run-events.jsonl'));
    // 直测重放原样产出（error 行自带 sessionID ⇒ session 重复；runtime 会话闸门会去重，合同在 runtime 侧）。
    expect(events).toEqual([
      { type: 'session', sessionId: 'ses_1797444860067_opencode' },
      { type: 'message', text: 'PONG-1797444860067' },
      { type: 'session', sessionId: 'ses_1797444860067_opencode' },
      { type: 'error', message: 'upstream unavailable (sample)', code: 'cli_error' },
    ]);
  });

  test('kimi：2.10.1 stream-json → system.version 跳过、assistant 正文、resume_hint 落会话', () => {
    const events = replay(parseKimiStreamJsonLine, readLines('kimi-2.10.1-stream-json.jsonl'));
    expect(events).toEqual([
      { type: 'message', text: 'PONG-1797444860067' },
      { type: 'session', sessionId: 'session_5f4e2b81-9a77-4c03-b1a2-72b6d6a90e14' },
    ]);
  });

  test('kimi：既有真机归档（2.9.0）重放同合同仍成立', () => {
    const events = replay(parseKimiStreamJsonLine, readLines('kimi-stream-json-2.9.0.jsonl', LEGACY_DIR));
    expect(events).toEqual([
      { type: 'message', text: 'PING-217-STREAM' },
      { type: 'session', sessionId: 'session_93084590-e576-48ba-80aa-c19b67402ce1' },
    ]);
  });

  test('openclaw：gateway 整篇 JSON（task_055 真机信封 lift）→ session 先、message 后', () => {
    const events = parseOpenclawOutput(readWhole('openclaw-2026.12.1-agent-result.json'));
    expect(events).toEqual([
      { type: 'session', sessionId: 'stratix-task055-1792943657' },
      { type: 'message', text: '蓝鲸号', model: 'glm-5.3' },
    ]);
  });

  test('minimax：0.8.3 exec 事件流 → session + message（turn.completed 的重复正文不上送）', () => {
    const events = replay(parseMinimaxLine, readLines('minimax-mcode-0.8.3-exec-turn.jsonl'));
    expect(events).toEqual([
      { type: 'session', sessionId: 'session_1f8b2d43-0a6c-4f5e-8b90-3c7a51d2e601' },
      { type: 'message', text: 'PONG-1797444860067' },
    ]);
  });

  test('minimax：stderr 配额文案（task_260 真机事故形状）→ error{rate_limited, quota_exhausted}，原文进 evidence', () => {
    const events = parseMinimaxStderrLine(readWhole('minimax-mcode-0.8.3-exec-quota-stderr.txt'));
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      type: 'error',
      code: 'rate_limited',
      rateLimitKind: 'quota_exhausted',
      evidence: expect.stringContaining('(2056)'),
    });
  });

  test('dsh：task_219 桩上游真机夹具 → session 起、text 正文（status/final 防重复口径与 runtime 收尾合同分离）', () => {
    const events = replay(parseDshLine, readLines('dsh-0.2.2-rc.5-openai-gateway.jsonl', DSH_DIR));
    const types = events.map((event) => event.type);
    expect(types[0]).toBe('session');
    expect(events).toContainEqual({ type: 'message', text: 'STUB_TEXT_OK' });
    // turn_end 只认 reason.kind=error/blocked：这份成功样例 ⇒ 无 error；final 不重复上送 message。
    expect(events.some((event) => event.type === 'error')).toBe(false);
    expect(events.filter((event) => event.type === 'message')).toHaveLength(1);
  });
});

// ============================================================================
// 2. registry ↔ manifest 一致性守卫 + transport 全链抽查
// ============================================================================

describe('registry ↔ manifest 一致性守卫', () => {
  test('声明表的 streaming 等级与 manifest 的 outputMode 推出的等级逐家相等（两张表不许漂移）', () => {
    const problems: string[] = [];
    const kinds = Object.keys(ADAPTER_CAPABILITY_DECLARATIONS) as Array<
      keyof typeof ADAPTER_CAPABILITY_DECLARATIONS
    >;
    for (const kind of kinds) {
      const declared = ADAPTER_CAPABILITY_DECLARATIONS[kind].streaming;
      const derived = streamingLevelOf(manifestForKind(kind).outputMode);
      if (declared !== derived) {
        problems.push(`${kind}: 声明 ${declared}，manifest 推出 ${derived}`);
      }
    }
    expect(problems).toEqual([]);
  });

  test('声明表与静态证据表同 key 集、可穷举内置七家（少一家即红）', () => {
    const registryKeys = Object.keys(ADAPTER_CAPABILITY_DECLARATIONS).sort();
    expect(registryKeys).toEqual(Object.keys(ADAPTER_MANIFEST_EVIDENCE).sort());
    expect(registryKeys).toEqual(['claude-code', 'codex', 'dsh', 'kimi', 'minimax', 'openclaw', 'opencode']);
  });
});
// ============================================================================
// 2b. 逐能力维度守卫（registry ↔ manifest 双向一致 · @since task_1797897779014_23 · S2）
//
// 为什么单独一块：旧守卫只有两项（key 集合 + streaming），中间五六个维度没人管 ——
// 两张表各写一份就能漂移而不红。本块把四个维度逐个钉死，且**双向**：
//   正向（registry ⇒ manifest）：声明了什么，投影就不许说相反的话；
//   反向（manifest ⇒ registry）：投影说了什么，声明就不许说相反的话。
// 反向矩阵**另立一份**，不是正向矩阵的转置 —— 两侧词表不同源（能力等级 vs 证据状态），
// 转置会把「没有约束」误写成「禁止」。
// ============================================================================

/** 内置七家的 kind（从注册表取，不另写一份词表）。 */
type BuiltinKind = keyof typeof ADAPTER_CAPABILITY_DECLARATIONS;
const BUILTIN_KINDS = Object.keys(ADAPTER_CAPABILITY_DECLARATIONS) as BuiltinKind[];

// ---------------------------------------------------------------------------
// 维度矩阵
// ---------------------------------------------------------------------------

/**
 * 维度①机器事件：registry.streaming ⇒ manifest.capabilities.machineEvents.status。
 * 语义**同一件事**：stdout 有没有机器可读事件流。
 */
const STREAMING_TO_MACHINE_EVENTS: Record<AdapterStreamingLevel, readonly CapabilityEvidenceStatus[]> = {
  // 逐行机器事件 / 整篇 JSON 文档 ⇒ stdout 必是机器可读 ⇒ 只能落「有据」三值。
  'line-events': ['verified', 'documented', 'blocked'],
  'whole-document': ['verified', 'documented', 'blocked'],
  // 纯文本没有事件粒度 ⇒ 不许声称 verified / documented。
  'plain-text': ['unknown', 'unsupported'],
};

/** 维度①反向：manifest 机器事件状态 ⇒ 允许的 registry 流式等级。 */
const MACHINE_EVENTS_TO_STREAMING: Record<CapabilityEvidenceStatus, readonly AdapterStreamingLevel[]> = {
  verified: ['line-events', 'whole-document'],
  documented: ['line-events', 'whole-document'],
  // blocked = 已知阻塞（**不是**「没有这一面」）⇒ 不约束流式等级。
  blocked: ['line-events', 'whole-document', 'plain-text'],
  unknown: ['line-events', 'whole-document', 'plain-text'],
  // 明确没有机器事件 ⇒ 只能是纯文本。
  unsupported: ['plain-text'],
};

/**
 * 维度②结构化输出：registry.schema ⇒ manifest.capabilities.finalStructuredOutput.status。
 * 语义**不是同一件事**（schema 讲 JSON Schema 终局校验旗标；finalStructuredOutput 讲终局输出的形状），
 * 但有蕴含：声明了 schema 接线 ⇒ 终局输出必是结构化的且有据；反过来「终局输出明确没有结构化」
 * ⇒ CLI 不可能真有 JSON Schema 能力。
 */
const SCHEMA_TO_FINAL_OUTPUT: Record<AdapterSchemaLevel, readonly CapabilityEvidenceStatus[]> = {
  // adapter 装上了 schema 旗标 ⇒ 终局输出必是结构化的 ⇒ 只能落「有据」三值。
  wired: ['verified', 'documented', 'blocked'],
  // CLI 侧有旗标、adapter 没接线 ⇒ 终局输出不能判「明确没有结构化输出」（那与「CLI 有这个能力」打架）。
  'cli-supported-not-wired': ['verified', 'documented', 'blocked', 'unknown'],
  // CLI 侧根本没有这个旗标 ⇒ 终局输出的**形状**不受约束（纯文本 / result 信封都合法）。
  unsupported: ['verified', 'documented', 'blocked', 'unknown', 'unsupported'],
};

/** 维度②反向：manifest 终局输出状态 ⇒ 允许的 registry schema 等级。 */
const FINAL_OUTPUT_TO_SCHEMA: Record<CapabilityEvidenceStatus, readonly AdapterSchemaLevel[]> = {
  // 终局输出明确「没有结构化输出」⇒ CLI 不可能支持 JSON Schema。
  unsupported: ['unsupported'],
  // 终局输出的口径都还没测出来 ⇒ 不许声称 adapter 已接线。
  unknown: ['cli-supported-not-wired', 'unsupported'],
  // 终局输出已实测（形状口径）⇒ 不意味 schema 旗标真被用过（那是另一个事实）。
  verified: ['wired', 'cli-supported-not-wired', 'unsupported'],
  documented: ['wired', 'cli-supported-not-wired', 'unsupported'],
  blocked: ['wired', 'cli-supported-not-wired', 'unsupported'],
};

/**
 * 维度③会话：registry.resume ⇒ manifest.capabilities.session.status。
 * 语义**同一件事**：会话 id 能否拿到并续接。
 */
const RESUME_TO_SESSION: Record<AdapterResumeLevel, readonly CapabilityEvidenceStatus[]> = {
  // adapter 原样透传会话 id ⇒ 会话面必���有据（'unknown' = 连会话 id 都没测到，与「已透传」打架）。
  'session-id-flag': ['verified', 'documented', 'blocked'],
  // 恢复由 server 侧会话库承担 ⇒ 会话存在且有据。
  'server-persistent': ['verified', 'documented'],
  // 不支持恢复 ⇒ 会话面不许声称 verified / documented。
  none: ['unknown', 'unsupported'],
};

/** 维度③反向：manifest 会话状态 ⇒ 允许的 registry resume 等级。 */
const SESSION_TO_RESUME: Record<CapabilityEvidenceStatus, readonly AdapterResumeLevel[]> = {
  // 明确没有会话面 / 会话面未知 ⇒ 不许声明能续接。
  unsupported: ['none'],
  unknown: ['none'],
  verified: ['session-id-flag', 'server-persistent'],
  documented: ['session-id-flag', 'server-persistent'],
  blocked: ['session-id-flag', 'server-persistent', 'none'],
};

describe('逐能力维度守卫（registry ↔ manifest 双向一致）', () => {
  test('维度①机器事件：streaming ↔ machineEvents 正向 + 反向逐家成立', () => {
    const problems: string[] = [];
    for (const kind of BUILTIN_KINDS) {
      const declared = ADAPTER_CAPABILITY_DECLARATIONS[kind].streaming;
      const projected = manifestForKind(kind).capabilities.machineEvents.status;
      if (!STREAMING_TO_MACHINE_EVENTS[declared].includes(projected)) {
        problems.push(
          `${kind}：registry.streaming=${declared} 不允许 manifest.machineEvents=${projected}`
        );
      }
      if (!MACHINE_EVENTS_TO_STREAMING[projected].includes(declared)) {
        problems.push(
          `${kind}：manifest.machineEvents=${projected} 不允许 registry.streaming=${declared}`
        );
      }
    }
    expect(problems).toEqual([]);
  });

  test('维度①可指挥性：drivability=verified ⇒ 必有机器事件证据（实测过才谈得上「可指挥」）', () => {
    const problems: string[] = [];
    for (const kind of BUILTIN_KINDS) {
      const capabilities = manifestForKind(kind).capabilities;
      if (capabilities.drivability.status === 'verified' &&
          !['verified', 'documented'].includes(capabilities.machineEvents.status)) {
        problems.push(
          `${kind}：drivability=verified 但 machineEvents=${capabilities.machineEvents.status}（实测不出机器事件就说「可指挥」是空话）`
        );
      }
      // 反向：机器事件已实测 ⇒ 不许说「明确不能指挥」。
      if (capabilities.machineEvents.status === 'verified' && capabilities.drivability.status === 'unsupported') {
        problems.push(`${kind}：machineEvents=verified 但 drivability=unsupported（自相矛盾）`);
      }
      // registry 侧：有机器事件流 ⇒ 不许投影成「明确不能指挥」。
      const declared = ADAPTER_CAPABILITY_DECLARATIONS[kind].streaming;
      if (declared !== 'plain-text' && capabilities.drivability.status === 'unsupported') {
        problems.push(`${kind}：registry.streaming=${declared} 但 manifest.drivability=unsupported（自相矛盾）`);
      }
    }
    expect(problems).toEqual([]);
  });

  test('维度②结构化输出：schema ↔ finalStructuredOutput 正向 + 反向逐家成立', () => {
    const problems: string[] = [];
    for (const kind of BUILTIN_KINDS) {
      const declared = ADAPTER_CAPABILITY_DECLARATIONS[kind].schema;
      const projected = manifestForKind(kind).capabilities.finalStructuredOutput.status;
      if (!SCHEMA_TO_FINAL_OUTPUT[declared].includes(projected)) {
        problems.push(
          `${kind}：registry.schema=${declared} 不允许 manifest.finalStructuredOutput=${projected}`
        );
      }
      if (!FINAL_OUTPUT_TO_SCHEMA[projected].includes(declared)) {
        problems.push(
          `${kind}：manifest.finalStructuredOutput=${projected} 不允许 registry.schema=${declared}`
        );
      }
    }
    expect(problems).toEqual([]);
  });

  test('维度③会话：resume ↔ session 正向 + 反向逐家成立', () => {
    const problems: string[] = [];
    for (const kind of BUILTIN_KINDS) {
      const declared = ADAPTER_CAPABILITY_DECLARATIONS[kind].resume;
      const projected = manifestForKind(kind).capabilities.session.status;
      if (!RESUME_TO_SESSION[declared].includes(projected)) {
        problems.push(
          `${kind}：registry.resume=${declared} 不允许 manifest.session=${projected}`
        );
      }
      if (!SESSION_TO_RESUME[projected].includes(declared)) {
        problems.push(
          `${kind}：manifest.session=${projected} 不允许 registry.resume=${declared}`
        );
      }
    }
    expect(problems).toEqual([]);
  });

  test('维度④安装来源：registry.binary（执行体）↔ manifest.installSource（来源分类）', () => {
    const problems: string[] = [];
    for (const kind of BUILTIN_KINDS) {
      const binary = ADAPTER_CAPABILITY_DECLARATIONS[kind].binary;
      const installSource = manifestForKind(kind).installSource;
      // 正向：执行体是运行器 ⇒ 来源分类只能是那个运行器（或还没探测出来 = null）。
      const allowedByBinary: Record<string, readonly (string | null)[]> = {
        npx: ['npx-runner', null],
        mise: ['mise', null],
      };
      const allowed = allowedByBinary[binary];
      if (allowed && !allowed.includes(installSource.value)) {
        problems.push(
          `${kind}：registry.binary=${binary} 与 manifest.installSource.value=${String(installSource.value)} 不匹配`
        );
      }
      // 反向：来源分类说自己是某个运行器 ⇒ 执行体必须就是那个运行器。
      if (installSource.value === 'npx-runner' && binary !== 'npx') {
        problems.push(`${kind}：manifest.installSource=npx-runner 但 registry.binary=${binary}`);
      }
      if (installSource.value === 'mise' && binary !== 'mise') {
        problems.push(`${kind}：manifest.installSource=mise 但 registry.binary=${binary}`);
      }
      // 证据纪律：有据（verified / documented）⇒ 必须带出处且带值；无据 ⇒ 不许带值。
      if (['verified', 'documented'].includes(installSource.status)) {
        if ((installSource.evidence ?? []).length === 0) {
          problems.push(`${kind}：manifest.installSource=${installSource.status} 但没有证据引用`);
        }
        if (installSource.value === null) {
          problems.push(`${kind}：manifest.installSource=${installSource.status} 但值为 null`);
        }
      }
      if (['unknown', 'unsupported', 'blocked'].includes(installSource.status) && installSource.value !== null) {
        problems.push(
          `${kind}：manifest.installSource=${installSource.status} 却带着值 ${String(installSource.value)}`
        );
      }
    }
    expect(problems).toEqual([]);
  });

  test('「registry 声明的家 ⊆ manifest 投影的家」：四个维度逐维度的集合包含关系', () => {
    const problems: string[] = [];
    // 维度①：声明有机器事件流的家 ⊆ 投影说「机器事件有据」的家。
    const declaredMachine = BUILTIN_KINDS.filter(
      (kind) => ADAPTER_CAPABILITY_DECLARATIONS[kind].streaming !== 'plain-text'
    );
    const projectedMachine = BUILTIN_KINDS.filter((kind) =>
      ['verified', 'documented'].includes(manifestForKind(kind).capabilities.machineEvents.status)
    );
    // 维度②：声明有 schema 能力的家 ⊆ 投影说「终局输出有据」的家。
    const declaredSchema = BUILTIN_KINDS.filter(
      (kind) => ADAPTER_CAPABILITY_DECLARATIONS[kind].schema !== 'unsupported'
    );
    const projectedOutput = BUILTIN_KINDS.filter((kind) =>
      ['verified', 'documented'].includes(manifestForKind(kind).capabilities.finalStructuredOutput.status)
    );
    // 维度③：声明能续接的家 ⊆ 投影说「会话有据」的家。
    const declaredResume = BUILTIN_KINDS.filter(
      (kind) => ADAPTER_CAPABILITY_DECLARATIONS[kind].resume !== 'none'
    );
    const projectedSession = BUILTIN_KINDS.filter((kind) =>
      ['verified', 'documented'].includes(manifestForKind(kind).capabilities.session.status)
    );
    // 维度④：以运行器为执行体的家 ⊆ 投影说得出「来源分类」的家。
    const declaredRunner = BUILTIN_KINDS.filter((kind) =>
      ['npx', 'mise'].includes(ADAPTER_CAPABILITY_DECLARATIONS[kind].binary)
    );
    const projectedSource = BUILTIN_KINDS.filter(
      (kind) => manifestForKind(kind).installSource.value !== null
    );
    const contains = (subset: readonly string[], superset: readonly string[]): string[] =>
      subset.filter((kind) => !superset.includes(kind)).map((kind) => `${kind} 声明有、投影无`);
    problems.push(...contains(declaredMachine, projectedMachine));
    problems.push(...contains(declaredSchema, projectedOutput));
    problems.push(...contains(declaredResume, projectedSession));
    problems.push(...contains(declaredRunner, projectedSource));
    expect(problems).toEqual([]);
  });

  test('维度①证据面：能力声明引用的真机事件流样例，manifest 的机器事件证据必须引同一份', () => {
    const problems: string[] = [];
    for (const kind of BUILTIN_KINDS) {
      const declaredStreams = ADAPTER_CAPABILITY_DECLARATIONS[kind].evidence.filter((ref) =>
        ref.endsWith('.jsonl')
      );
      if (declaredStreams.length === 0) continue;
      const manifestEvidence = manifestForKind(kind).capabilities.machineEvents.evidence ?? [];
      if (!declaredStreams.some((ref) => manifestEvidence.includes(ref))) {
        problems.push(
          `${kind}：能力声明引用了真机事件流样例（${declaredStreams.join('、')}），manifest 的 machineEvents 证据却没引同一份（声明与投影不同步）`
        );
      }
    }
    expect(problems).toEqual([]);
  });
});

// ============================================================================
// 2c. aider 显式化 + fixture 真实性标注守卫（@since task_1797897779014_23 · S2）
// ============================================================================

/** adapters 目录（扫「谁导出了能力声明」用）。 */
const ADAPTERS_DIR = path.join(__dirname, '../services/cli-transport/adapters');
/** fixture 根目录（扫「每份 fixture 标没标真实性」用）。 */
const FIXTURES_ROOT = path.join(ADAPTERS_DIR, '__fixtures__');
/** fixture 目录里的 README 清单段标题（真实性标注的落点）。 */
const FIXTURE_LIST_HEADING = '## 文件清单';

/**
 * 读某 fixture 目录 README 的「文件清单」表 ⇒ { 文件名 → 真实性 }。
 *
 * why 只认清单段：README 里还有「真实性标注」词表表（第一列是 `real-machine` / `synthesized`）
 *   —— 不限定段落就会把词表行当成文件行（把标签读成来源）。
 */
function readFixtureReality(dir: string): Map<string, string> {
  const map = new Map<string, string>();
  const readme = path.join(FIXTURES_ROOT, dir, 'README.md');
  if (!fs.existsSync(readme)) return map;
  const lines = fs.readFileSync(readme, 'utf8').split('\n');
  let inList = false;
  for (const line of lines) {
    if (line.startsWith('## ')) {
      inList = line.startsWith(FIXTURE_LIST_HEADING);
      continue;
    }
    if (!inList || !line.startsWith('|')) continue;
    const cells = line.split('|').slice(1, -1).map((cell) => cell.trim());
    if (cells.length < 2) continue;
    const name = cells[0].replace(/`/g, '').trim();
    const tag = cells[1].replace(/`/g, '').trim();
    if (name.length === 0 || name === '文件' || /^-+$/.test(name)) continue;
    map.set(name, tag);
  }
  return map;
}

/** 证据引用（仓内相对路径）⇒ 它的真实性标注；不在 fixture 目录里则 null。 */
function realityOfEvidence(ref: string): string | null {
  const rel = ref.split('#')[0];
  const prefix = 'src/app/services/cli-transport/adapters/__fixtures__/';
  if (!rel.startsWith(prefix)) return null;
  const rest = rel.slice(prefix.length);
  const slash = rest.indexOf('/');
  if (slash < 0) return null;
  return readFixtureReality(rest.slice(0, slash)).get(rest.slice(slash + 1)) ?? null;
}


// ============================================================================
// 2c. 探针三维度守卫（registry ↔ manifest 双向一致 · @since task_1798344639199_1）
//
// 为什么单独一块：接入协议（能力矩阵草案 §2.4）新增三个维度 ——
//   可指挥注入口 canSteer / 会话可读 canReadSession / 可探针 canProbe（附 sessionTail 读口形状）。
// 它们与既有的四个维度**不同源**：registry 侧是**判定等级**（yes/partial/no），
//   manifest 侧是**证据状态**（verified/documented/unknown/unsupported/blocked）——
//   两个词表语义不同 ⇒ 正反两个矩阵**各立一份**（不是转置：转置会把「没有约束」误写成「禁止」）。
//
// 两条纪律：
//   1. **双面不许只写一侧**：registry 侧有声明、manifest 侧没有投影（或反过来）⇒ 红；
//   2. **unknown 不许冒充 verified**：探针证据不足时，能力级落最保守档（no），
//      证据态落 unknown —— 两侧都落「最保守」但**语义不同**，不许互相顶替。
// ============================================================================

/**
 * 维度⑤活体旁支提问：registry.canSteer ⇒ manifest.capabilities.canSteer.status。
 */
const PROBE_VERDICT_TO_EVIDENCE: Record<ProbeVerdict, readonly CapabilityEvidenceStatus[]> = {
  // 判 yes ⇒ 证据态必须是「有据」三值（unknown / unsupported 都与「实测能旁投」打架）。
  yes: ['verified', 'documented', 'blocked'],
  // 判 partial ⇒ 实测到部分面：可以 verified / documented（实测）/ unknown（还没探），
  //   但**不许 unsupported**（实测到部分面 ≠ 明确没有）。
  partial: ['verified', 'documented', 'unknown', 'blocked'],
  // 判 no ⇒ 明确没有（unsupported）或压根没探（unknown）；两者都不许说「有据」。
  no: ['unsupported', 'unknown', 'blocked'],
};

/**
 * 维度⑤反向：manifest 证据状态 ⇒ 允许的 registry 判定等级。
 */
const EVIDENCE_TO_PROBE_VERDICT: Record<CapabilityEvidenceStatus, readonly ProbeVerdict[]> = {
  // 证据态说有据 ⇒ 能力级至少得 partial（实测过）；verified 更不许落到 no。
  verified: ['yes', 'partial'],
  documented: ['yes', 'partial'],
  // 证据态说没探 ⇒ 能力级只能是最保守档（no）或受限档（partial）——
  //   **不许 yes**（这正是「unknown 冒充 verified」的守卫点）。
  unknown: ['no', 'partial'],
  // 证据态说明确没有 ⇒ 能力级只能是 no。
  unsupported: ['no'],
  // 已知阻塞 ⇒ 不约束（阻塞不是「没有这一面」）。
  blocked: ['yes', 'partial', 'no'],
};

/** 探针三维度在 manifest 侧的键（逐维度断言用同一份映射 ⇒ 加维度只改一处）。 */
const PROBE_DIMENSIONS = [
  { field: 'canSteer', capability: 'canSteer' },
  { field: 'canReadSession', capability: 'canReadSession' },
  { field: 'canProbe', capability: 'canProbe' },
] as const;

describe('探针三维度守卫（registry ↔ manifest 双向一致）', () => {
  test('维度⑤⑥⑦：canSteer / canReadSession / canProbe 三个维度逐家正向 + 反向成立', () => {
    const problems: string[] = [];
    for (const dimension of PROBE_DIMENSIONS) {
      for (const kind of BUILTIN_KINDS) {
        const declared = ADAPTER_PROBE_DECLARATIONS[kind][dimension.field];
        const projected = manifestForKind(kind).capabilities[dimension.capability].status;
        if (!PROBE_VERDICT_TO_EVIDENCE[declared].includes(projected)) {
          problems.push(
            `${kind}：registry.${dimension.field}=${declared} 不允许 manifest.${dimension.capability}=${projected}`
          );
        }
        if (!EVIDENCE_TO_PROBE_VERDICT[projected].includes(declared)) {
          problems.push(
            `${kind}：manifest.${dimension.capability}=${projected} 不允许 registry.${dimension.field}=${declared}`
          );
        }
      }
    }
    expect(problems).toEqual([]);
  });

  test('维度⑧会话读口：sessionTail 的路径 + 读法两侧逐家一致（未实测家整块缺席）', () => {
    const problems: string[] = [];
    for (const kind of BUILTIN_KINDS) {
      const declared = ADAPTER_PROBE_DECLARATIONS[kind].sessionTail;
      const projected = manifestForKind(kind).capabilities.sessionTail;
      if (declared === undefined) {
        // 未实测家：能力级无读口 ⇒ manifest 侧必须是「无值 + unknown」，不许带值。
        if (projected.status !== 'unknown') {
          problems.push(`${kind}：能力级无会话读口，manifest.sessionTail 却落 ${projected.status}`);
        }
        if (projected.value !== null) {
          problems.push(`${kind}：能力级无会话读口，manifest.sessionTail 却带着值 ${String(projected.value)}`);
        }
        continue;
      }
      if (projected.value === null) {
        problems.push(`${kind}：能力级声明了会话读口，manifest.sessionTail 却是空值`);
        continue;
      }
      if (projected.value.path !== declared.path) {
        problems.push(
          `${kind}：会话读口路径两侧不一致（registry=${declared.path} / manifest=${projected.value.path}）`
        );
      }
      if (projected.value.format !== declared.format) {
        problems.push(
          `${kind}：会话读口读法两侧不一致（registry=${declared.format} / manifest=${projected.value.format}）`
        );
      }
      if (!SESSION_TAIL_FORMATS.includes(projected.value.format)) {
        problems.push(`${kind}：读法 ${projected.value.format} 不在词表 ${SESSION_TAIL_FORMATS.join('/')} 内`);
      }
    }
    expect(problems).toEqual([]);
  });

  test('黑盒降级默认：未实测家三格全 no、manifest 侧三格 unknown（不许冒充 verified）', () => {
    const problems: string[] = [];
    const unmeasured = BUILTIN_KINDS.filter((kind) => !ADAPTER_PROBE_DECLARATIONS[kind].measured);
    expect(unmeasured.length).toBeGreaterThan(0);
    for (const kind of unmeasured) {
      const declaration = ADAPTER_PROBE_DECLARATIONS[kind];
      for (const field of ['canSteer', 'canReadSession', 'canProbe'] as const) {
        if (declaration[field] !== 'no') {
          problems.push(`${kind}.${field}=${declaration[field]}：未实测 ⇒ 黑盒降级默认必须是 no`);
        }
        const status = manifestForKind(kind).capabilities[field].status;
        if (status !== 'unknown') {
          problems.push(
            `${kind}.manifest.${field}=${status}：未实测 ⇒ 证据态必须保持 unknown（unsupported 是「明确没有」，verified 是「有据」，都不许冒充）`
          );
        }
      }
    }
    expect(problems).toEqual([]);
  });

  test('判定词表与读法词表齐全（yes/partial/no + 四种读法），派生声明词表自检通过', () => {
    expect(PROBE_VERDICTS).toEqual(['yes', 'partial', 'no']);
    expect(SESSION_TAIL_FORMATS).toEqual(['jsonl', 'sqlite', 'zstd-jsonl', 'sqlite-zstd-blob']);
    const vocabulary = verifyAdapterProbeVocabulary();
    expect(vocabulary.problems).toEqual([]);
    expect(vocabulary.ok).toBe(true);
    // 七家齐（少一家即红 —— 探针维度不许沉默缺席）。
    expect(Object.keys(ADAPTER_PROBE_DECLARATIONS).sort()).toEqual([...BUILTIN_KINDS].sort());
  });
});

describe('aider 显式化（不许沉默缺席）', () => {
  test('aider 在具名排除名单里，且排除理由与它的能力声明自洽（无 schema / resume 探测面）', () => {
    const exclusion = findCapabilityExclusion('aider');
    expect(exclusion).toBeDefined();
    expect(exclusion?.manifestProjected).toBe(false);
    // 理由不许是空话（空理由 = 又一次沉默缺席）。
    expect(exclusion?.reason ?? '').toMatch(/schema/);
    expect(exclusion?.reason ?? '').toMatch(/resume/);
    expect((exclusion?.reason ?? '').length).toBeGreaterThan(40);
    // 机器可读的自洽：它自己的声明就是「schema 无探测面 + resume 无探测面」。
    expect(exclusion?.declaration).not.toBeNull();
    expect(exclusion?.declaration?.schema).toBe('unsupported');
    expect(exclusion?.declaration?.resume).toBe('none');
    // 且它确实**不在**七家静态表里（排除是显式的，不是漏的）。
    expect(Object.keys(ADAPTER_CAPABILITY_DECLARATIONS)).not.toContain('aider');
  });

  test('custom:<id> 动态段也在具名排除名单里（静态表装不下动态 kind）', () => {
    const exclusion = findCapabilityExclusion('custom:<id>');
    expect(exclusion).toBeDefined();
    expect(exclusion?.manifestProjected).toBe(false);
    expect(exclusion?.declaration).toBeNull();
    expect(exclusion?.reason ?? '').toMatch(/动态/);
  });

  test('排除名单穷举：每个导出能力声明的 adapter 都在「七家注册表 ∪ 排除名单」里（漏登记即红）', () => {
    const registered = new Set<string>(Object.keys(ADAPTER_CAPABILITY_DECLARATIONS));
    const excluded = new Set<string>(ADAPTER_CAPABILITY_EXCLUSIONS.map((entry) => entry.kind));
    const problems: string[] = [];
    const files = fs.readdirSync(ADAPTERS_DIR).filter((file) => file.endsWith('.ts'));
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      const source = fs.readFileSync(path.join(ADAPTERS_DIR, file), 'utf8');
      const declMatch = source.match(/export const (\w+_ADAPTER_CAPABILITY)\b/);
      if (!declMatch) continue;
      // kind 从声明块里取（声明块起点之后第一个 kind: '…'）。
      const blockStart = source.indexOf(declMatch[0]);
      const kindMatch = source.slice(blockStart).match(/kind:\s*'([^']+)'/);
      const kind = kindMatch?.[1] ?? '';
      if (kind.length === 0) {
        problems.push(`${file}：导出了 ${declMatch[1]} 但读不出 kind`);
        continue;
      }
      if (!registered.has(kind) && !excluded.has(kind)) {
        problems.push(`${file}：kind=${kind} 既不在七家注册表、也不在具名排除名单（沉默缺席）`);
      }
    }
    // 反向：排除名单里不许塞一个其实已经进注册表的 kind。
    for (const kind of excluded) {
      if (registered.has(kind)) problems.push(`${kind}：同时在七家注册表和排除名单里（口径打架）`);
    }
    expect(problems).toEqual([]);
  });

  test('manifest 侧与排除名单一致：被排除的 adapter 没有 manifest 投影面（projectAdapterManifest 抛错）', () => {
    expect(() => projectAdapterManifest(createAiderAdapter())).toThrow(/没有 aider 的 Adapter Manifest/);
    // 反过来：七家每一家的 manifest 投影都在（排除名单不许误伤内置七家）。
    for (const kind of BUILTIN_KINDS) {
      expect(() => projectAdapterManifest(manifestForKind(kind))).not.toThrow();
    }
  });
});

describe('fixture 真实性标注（real-machine | synthesized）', () => {
  test('每个 fixture 目录都有清单，逐文件标了 real-machine / synthesized（漏标即红）', () => {
    const dirs = fs
      .readdirSync(FIXTURES_ROOT)
      .filter((dir) => fs.statSync(path.join(FIXTURES_ROOT, dir)).isDirectory());
    expect(dirs.length).toBeGreaterThan(0);
    const problems: string[] = [];
    for (const dir of dirs) {
      const files = fs
        .readdirSync(path.join(FIXTURES_ROOT, dir))
        .filter((file) => file !== 'README.md');
      const reality = readFixtureReality(dir);
      if (reality.size === 0) {
        problems.push(`${dir}：没有 README 的「${FIXTURE_LIST_HEADING}」清单（真实性无处可查）`);
        continue;
      }
      for (const file of files) {
        const tag = reality.get(file);
        if (tag === undefined) {
          problems.push(`${dir}/${file}：清单里没有它（漏标真实性）`);
          continue;
        }
        if (tag !== 'real-machine' && tag !== 'synthesized') {
          problems.push(`${dir}/${file}：真实性列=「${tag}」（只能是 real-machine / synthesized）`);
        }
      }
      // 清单里不许写着不存在的文件（清单与目录要一致）。
      for (const name of reality.keys()) {
        if (!fs.existsSync(path.join(FIXTURES_ROOT, dir, name))) {
          problems.push(`${dir}/${name}：清单里写着但文件不存在`);
        }
      }
    }
    expect(problems).toEqual([]);
  });

  test('能力声明 / manifest 的证据列不许引用 synthesized 样例（合成样例只能进契约测试重放）', () => {
    const problems: string[] = [];
    for (const kind of BUILTIN_KINDS) {
      for (const ref of ADAPTER_CAPABILITY_DECLARATIONS[kind].evidence) {
        if (realityOfEvidence(ref) === 'synthesized') {
          problems.push(`${kind} 能力声明引用了合成样例：${ref}`);
        }
      }
      const manifest = manifestForKind(kind);
      const claims = [
        manifest.auth,
        manifest.installSource,
        ...Object.values(manifest.capabilities),
      ];
      for (const claim of claims) {
        for (const ref of claim.evidence ?? []) {
          if (realityOfEvidence(ref) === 'synthesized') {
            problems.push(`${kind} manifest 证据引用了合成样例：${ref}`);
          }
        }
      }
    }
    expect(problems).toEqual([]);
  });
});


describe('transport 全链抽查（fixture 经假工厂跑完 runtime，不真拉进程）', () => {
  test('claude：jsonl 逐行喂入 → session + message + done，无会话入参时不带 --resume 旗标', async () => {
    const fake = createFakeProcessFactory({
      stdout: readLines('claude-code-2.1.348-exec-turn.jsonl'),
    });
    const transport = createCliTransport(createClaudeAdapter(), { factory: fake.factory });
    const events = await collect(transport.spawn('你好'));

    expect(events.map((event) => event.type)).toEqual(['session', 'message', 'done']);
    expect(events[events.length - 1]).toMatchObject({
      type: 'done',
      exitCode: 0,
      text: 'PONG-1797444860067',
    });
    expect(JSON.stringify(fake.calls[0]?.args ?? [])).not.toContain('--resume');
  });

  test('openclaw：整篇 JSON 逐行喂入 → session + message + done；未传 sessionId 则 argv 不含会话 id', async () => {
    const fake = createFakeProcessFactory({
      // json 模式：runtime 整段收下再解析 —— 逐行推等价于真机 pretty-print 文档。
      stdout: readWhole('openclaw-2026.12.1-agent-result.json').split('\n'),
    });
    const transport = createCliTransport(createOpenclawAdapter(), { factory: fake.factory });
    const events = await collect(transport.spawn('你好'));

    expect(events.map((event) => event.type)).toEqual(['session', 'message', 'done']);
    expect(events[events.length - 1]).toMatchObject({ type: 'done', exitCode: 0, text: '蓝鲸号' });
    expect(JSON.stringify(fake.calls[0]?.args ?? [])).not.toContain('stratix-task055');
  });

  test('minimax：stderr 配额文案 → 事件流带 error{rate_limited}', async () => {
    const fake = createFakeProcessFactory({
      stderr: [readWhole('minimax-mcode-0.8.3-exec-quota-stderr.txt')],
      exitCode: 1,
    });
    const transport = createCliTransport(createMinimaxAdapter(), { factory: fake.factory });
    const events = await collect(transport.spawn('你好'));

    // stderr 的限流在结算时采纳（exit 1 + stderr 命中配额 ⇒ 首条限流事件即终局，带死亡来源链）。
    expect(events[events.length - 1]).toMatchObject({
      type: 'error',
      code: 'rate_limited',
      rateLimitKind: 'quota_exhausted',
      deathChain: expect.any(String),
    });
  });
});

// ============================================================================
// 3. 探测记录守卫（detectAgentRecord 四样事实 + 密钥不泄密）
// ============================================================================

/** 假 execFn：按整条命令给固定回应。 */
function fakeExec(responses: Record<string, ExecOutcome>): ExecFn {
  return (command, args) => {
    const key = `${command} ${args.join(' ')}`;
    return Promise.resolve(responses[key] ?? { code: 1, stdout: '', stderr: 'not found' });
  };
}

/** 假时钟：每次调用 +1ms。 */
function fakeClock(start = 1_000): () => number {
  let value = start;
  return () => {
    value += 1;
    return value;
  };
}

const CLAUDE_TARGET: AgentDetectionTarget = {
  kind: 'claude-code',
  tier: 'T1',
  binary: 'claude',
  versionArgs: ['--version'],
};

/** 唯一贯穿用例的秘密值（只在测试进程内存与临时目录里出现）。 */
const SECRET_VALUE = 'sk-supersecret-1797444860067-VALUE';

describe('探测记录守卫（launchPath / installSource / version / auth）', () => {
  test('已装：launchPath / installSource / version / auth 逐项落位，阶段顺序固定', async () => {
    const record = await detectAgentRecord(CLAUDE_TARGET, {
      execFn: fakeExec({
        'which claude': { code: 0, stdout: '/home/u/.local/share/mise/installs/claude/bin/claude\n', stderr: '' },
        '/home/u/.local/share/mise/installs/claude/bin/claude --version': {
          code: 0,
          stdout: '2.1.348 (Claude Code)\n',
          stderr: '',
        },
      }),
      now: fakeClock(),
      existsFn: () => false,
      env: { ANTHROPIC_API_KEY: SECRET_VALUE },
      homeDir: '/home/u',
    });

    expect(record.launchPath).toBe('/home/u/.local/share/mise/installs/claude/bin/claude');
    expect(record.installSource.kind).toBe('mise');
    expect(record.detection.version).toBe('2.1.348');
    // 认证观测只记「名」：环境变量名在位即 indicator-present，值绝不出现。
    expect(record.auth.status).toBe('indicator-present');
    expect(record.auth.presentEnvVars).toEqual(['ANTHROPIC_API_KEY']);
    expect(record.auth.presentFiles).toEqual([]);
    expect(record.stages.map((stage) => stage.stage)).toEqual(['locate', 'version', 'auth']);
    expect(JSON.stringify(record)).not.toContain(SECRET_VALUE);
  });

  test('安装来源按路径事实分类：omarchy / mise / 系统包 / PATH 兜底 / npx 运行器', () => {
    expect(classifyInstallSource('/usr/share/omarchy/bin/claude').kind).toBe('omarchy');
    expect(classifyInstallSource('/home/u/.local/share/mise/installs/kimi/latest/bin/kimi').kind).toBe('mise');
    expect(classifyInstallSource('/usr/bin/claude').kind).toBe('system-path');
    expect(classifyInstallSource('/opt/tools/bin/kimi').kind).toBe('other');
    expect(classifyInstallSource('/usr/local/bin/npx').kind).toBe('npx-runner');
    expect(classifyInstallSource(null).kind).toBeNull();
  });

  test('密钥不泄密：凭据文件与 env 都注入密钥值后，record / serialize / persist 输出都搜不到值', async () => {
    const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-compat-p0-'));
    const credFile = path.join(homeDir, '.claude', '.credentials.json');
    fs.mkdirSync(path.dirname(credFile), { recursive: true });
    fs.writeFileSync(credFile, JSON.stringify({ accessToken: SECRET_VALUE }), 'utf8');
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-compat-p0-data-'));

    const record = await detectAgentRecord(CLAUDE_TARGET, {
      execFn: fakeExec({
        'which claude': { code: 0, stdout: '/usr/share/omarchy/bin/claude\n', stderr: '' },
        '/usr/share/omarchy/bin/claude --version': { code: 2, stdout: '', stderr: 'boom' },
      }),
      now: fakeClock(2_000),
      existsFn: (candidate) => candidate === credFile,
      env: { ANTHROPIC_API_KEY: SECRET_VALUE },
      homeDir,
    });

    // 认证观测只记「路径 + 变量名」；版本命令失败不影响「已装」结论（降级路径）。
    expect(record.auth.status).toBe('indicator-present');
    expect(record.auth.presentFiles).toEqual(['~/.claude/.credentials.json']);
    expect(record.auth.presentEnvVars).toEqual(['ANTHROPIC_API_KEY']);
    expect(record.launchPath).toBe('/usr/share/omarchy/bin/claude');
    expect(record.installSource.kind).toBe('omarchy');
    expect(record.detection.version).toBeNull();
    expect(record.detection.installed).toBe(true);

    const persistedPath = persistProbeRecord(record, { dataDir });
    const persisted = fs.readFileSync(persistedPath, 'utf8');
    for (const sink of [JSON.stringify(record), serializeProbeRecord(record), persisted]) {
      expect(sink).not.toContain(SECRET_VALUE);
    }
  });

  test('未装：launchPath 为 null，认证观测是 not-installed（env 有名也不猜）', async () => {
    const record = await detectAgentRecord(CLAUDE_TARGET, {
      execFn: fakeExec({}),
      now: fakeClock(),
      existsFn: () => true,
      env: { ANTHROPIC_API_KEY: SECRET_VALUE },
      homeDir: '/home/u',
    });

    expect(record.launchPath).toBeNull();
    expect(record.detection.status).toBe('not-installed');
    expect(record.auth.status).toBe('not-installed');
    expect(record.stages.map((stage) => stage.stage)).toEqual(['locate', 'version', 'auth']);
    expect(record.stages.slice(1).map((stage) => stage.outcome)).toEqual(['skipped', 'skipped']);
    expect(JSON.stringify(record)).not.toContain(SECRET_VALUE);
  });
});

// ============================================================================
// 4. 探测记录的**生产消费面**守卫（@since task_1797894913622_12）
//    auth 观测 → Manifest 的 auth 字段；落盘档案只留「名 + 状态」；
//    既有三字段读回面（withProbeFacts）逐字节不变。
// ============================================================================

/** 一次认证观测（夹具）：status + 文件名 / 变量**名** + 一句话口径（绝不含凭据值）。 */
function authObservation(status: AuthObservationStatus): AuthObservation {
  return {
    status,
    presentFiles: status === 'indicator-present' ? ['~/.kimi-code/credentials'] : [],
    presentEnvVars: status === 'indicator-present' ? ['ANTHROPIC_API_KEY'] : [],
    note: '夹具观测（只含名与状态）',
  };
}

describe('探测记录生产消费面（auth 观测化 + 落盘脱敏 + 零回退）', () => {
  test('auth 面观测化：指示面在位 ⇒ verified；负向观测 ⇒ unknown；未装 ⇒ unsupported', () => {
    const present = withAuthObservation(manifestForKind('kimi'), authObservation('indicator-present'));
    expect(present.auth.status).toBe('verified');
    expect(present.auth.value).toBe('indicator-present');
    // verified 必须带证据引用（仓库纪律：无引用的状态不许可）。
    expect(present.auth.evidence?.length ?? 0).toBeGreaterThan(0);

    // 负向观测只覆盖**已登记的候选面** ⇒ 证据不足以断言「该 CLI 不支持认证」⇒ 仍 unknown。
    const absent = withAuthObservation(manifestForKind('kimi'), authObservation('indicator-absent'));
    expect(absent.auth).toMatchObject({ status: 'unknown', value: null });
    expect(absent.auth.note ?? '').toContain('不据此断言');

    // 未登记可观察面（T2/T3 只探测注册）⇒ 不猜、不编。
    const noIndicator = withAuthObservation(manifestForKind('kimi'), authObservation('no-indicator'));
    expect(noIndicator.auth).toMatchObject({ status: 'unknown', value: null });

    // 本机未装 ⇒ 认证面不适用（与 launchPath 的 not-installed 同口径）。
    const notInstalled = withAuthObservation(manifestForKind('kimi'), authObservation('not-installed'));
    expect(notInstalled.auth).toMatchObject({ status: 'unsupported', value: null });
  });

  test('观测不得覆盖更强的静态事实：minimax 的 blocked 维持 blocked（指示面在位 ≠ 已登录）', () => {
    const blocked = withAuthObservation(manifestForKind('minimax'), authObservation('indicator-present'));
    expect(blocked.auth.status).toBe('blocked');
    expect(blocked.auth.value).toBeNull();
    expect(blocked.auth.note ?? '').toContain('维持 blocked');
  });

  test('未观测到 ⇒ 保持 unknown（不许被「猜」成 verified）：manifestForKind 的静态 auth 原样', () => {
    // 探测之前 / 观测缺席 ⇒ 静态 unknown，一字不动。
    expect(manifestForKind('kimi').auth).toMatchObject({ status: 'unknown', value: null });
    expect(manifestForKind('claude-code').auth).toMatchObject({ status: 'unknown', value: null });
  });

  test('零回退：既有三字段读回面（withProbeFacts）逐字节不变 —— auth 仍是同一个对象', () => {
    const manifest = manifestForKind('kimi');
    const readback: AgentProbeReadback = {
      detection: {
        kind: 'kimi',
        tier: 'T1',
        installed: true,
        status: 'installed',
        version: '2.9.0',
        path: '/usr/local/bin/kimi',
      },
      installSource: { kind: 'mise', note: 'mise 管理的安装' },
      diagnostics: ['which kimi exit 0'],
    };
    const merged = withProbeFacts(manifest, readback);

    // auth 与能力声明**原样保留**（同一引用 ⇒ 一个字都没动）。
    expect(merged.auth).toBe(manifest.auth);
    expect(merged.auth.status).toBe('unknown');
    expect(merged.capabilities).toBe(manifest.capabilities);
    // 本机事实照旧落位（既有语义不变）。
    expect(merged.launchPath).toMatchObject({ status: 'verified', value: '/usr/local/bin/kimi' });
    expect(merged.installSource).toMatchObject({ status: 'verified', value: 'mise' });
    expect(merged.version).toMatchObject({ status: 'verified', value: '2.9.0' });
    expect(merged.probeDiagnostics).toEqual(['which kimi exit 0']);
  });

  test('落盘档案：auth 段只有名与状态，密钥值一律涂掉（redactSecretShapedText）', async () => {
    const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-compat-p0-auth-'));
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-compat-p0-auth-data-'));
    const credFile = path.join(homeDir, '.claude', '.credentials.json');
    fs.mkdirSync(path.dirname(credFile), { recursive: true });
    fs.writeFileSync(credFile, JSON.stringify({ accessToken: SECRET_VALUE }), 'utf8');

    const record = await detectAgentRecord(CLAUDE_TARGET, {
      execFn: fakeExec({
        'which claude': { code: 0, stdout: '/usr/local/bin/claude\n', stderr: '' },
        // 版本命令失败 ⇒ 诊断里带**秘密形状**的一行（落盘前必须被涂掉）。
        '/usr/local/bin/claude --version': {
          code: 2,
          stdout: '',
          stderr: `error: ANTHROPIC_API_KEY=${SECRET_VALUE}\n`,
        },
      }),
      now: fakeClock(),
      existsFn: (candidate) => candidate === credFile,
      env: { ANTHROPIC_API_KEY: SECRET_VALUE },
      homeDir,
    });

    // 认证观测只记「名」：文件路径 + 变量名，**没有任何值**。
    expect(record.auth.status).toBe('indicator-present');
    expect(record.auth.presentFiles).toEqual(['~/.claude/.credentials.json']);
    expect(record.auth.presentEnvVars).toEqual(['ANTHROPIC_API_KEY']);

    const persistedPath = persistProbeRecord(record, { dataDir });
    const persistedRaw = fs.readFileSync(persistedPath, 'utf8');
    const persisted = JSON.parse(persistedRaw) as {
      auth: { status: string; presentFiles: string[]; presentEnvVars: string[]; note: string };
      stages: { stage: string; durationMs: number; outcome: string; reason: string | null; fallback: string | null }[];
    };

    // ① 密钥值在整个档案里搜不到（record / 序列化 / 落盘三层都不许有）。
    expect(persistedRaw).not.toContain(SECRET_VALUE);
    expect(persistedRaw).toContain('[redacted]');
    // ② auth 段只有「状态 + 名」：没有值、没有 key=value 形状。
    expect(Object.keys(persisted.auth).sort()).toEqual(['note', 'presentEnvVars', 'presentFiles', 'status']);
    expect(persisted.auth.presentEnvVars).toEqual(['ANTHROPIC_API_KEY']);
    expect(persisted.auth.presentFiles).toEqual(['~/.claude/.credentials.json']);
    expect(JSON.stringify(persisted.auth)).not.toMatch(/=\s*\S+/);
    expect(JSON.stringify(persisted.auth)).not.toMatch(/sk-[A-Za-z0-9_-]{8,}/);
    // ③ 逐阶段耗时与降级路径也落盘（生产可见的新事实面）。
    expect(persisted.stages.map((stage) => stage.stage)).toEqual(['locate', 'version', 'auth']);
    expect(persisted.stages.every((stage) => typeof stage.durationMs === 'number')).toBe(true);
  });
});

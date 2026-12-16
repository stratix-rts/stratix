/**
 * 文件职责：**Adapter 能力声明注册表 + 代码事实反推**（@since task_1797400632662_18，
 *   mission_1797400544189_18 R1）——
 *   把七家内置 adapter 各自声明的能力（各家 adapter 文件里导出）汇成一张表，
 *   并提供**从代码反推**同一批等级的手段：声明与代码对不上 ⇒ 契约测试红。
 *
 * ============ 反推口径（为什么这样推）============
 *   - 流式：由 `adapter.outputMode` 推（jsonl=逐行事件 / json=整篇文档 / text=纯文本）
 *     —— runtime 怎么切行、adapter 怎么翻译，全由这一项决定；
 *   - resume：给 buildArgs 喂一个**探针会话 id**，看 argv 里有没有出现它
 *     —— 「有没有把 sessionId 透传给 CLI」是**可执行的事实**，不是注释里的承诺；
 *   - cancel：看 adapter 有没有 `buildStopArgs`（远端中止命令）；
 *   - steer：看 adapter 有没有 steer 钩子（当前 CliAdapter 契约里没有 ⇒ 只能是 none）；
 *   - schema：看 adapter 有没有接线声明（{@link CliAdapter.responseSchemaSupport} ——
 *     字段存在 = buildArgs 真会在调用方给了 schema 时产出旗标；探针 argv 不带 schema 入参，
 *     所以「旗标进 argv」只能由声明 + 契约测试反推共同钉住）——
 *     claude/codex 已接线（task_1797456457006_1 · Agent 兼容 P0-3），其余五家仍未接线。
 *
 * 禁止事项：
 *   1. 在这里改代码 —— 本文件只**读**adapter 实例、只**比**声明；
 *   2. 把「反推不出来」当成「支持」—— 反推不出就是最低档（none / unsupported）；
 *   3. 让注册表与各 adapter 文件各写一份声明 —— 声明只许在 adapter 文件里写一份。
 */

import type { BuiltinAgentKind } from '../../../../core/types';
import { adapterResponseSchemaSupport, type CliAdapter, type CliOutputMode } from '../transport';

import {
  type AdapterCancelLevel,
  type AdapterCapabilityDeclaration,
  type AdapterResumeLevel,
  type AdapterSchemaLevel,
  type AdapterSteerLevel,
  type AdapterStreamingLevel,
} from './capability';
import {
  CLAUDE_ADAPTER_CAPABILITY,
} from './claude';
import {
  CODEX_ADAPTER_CAPABILITY,
} from './codex';
import {
  DSH_ADAPTER_CAPABILITY,
} from './dsh';
import {
  KIMI_ADAPTER_CAPABILITY,
} from './kimi';
import {
  MINIMAX_ADAPTER_CAPABILITY,
} from './minimax';
import {
  OPENCLAW_ADAPTER_CAPABILITY,
} from './openclaw';
import {
  OPENCODE_ADAPTER_CAPABILITY,
} from './opencode';

/**
 * 七家内置 adapter 的能力声明注册表（key 与 BuiltinAgentKind 一一对应）。
 * why 在这里汇总而不是每处 import 各家文件：调用方要的是「一张表」，
 *   汇总点唯一 ⇒ 「漏了一家」在类型层面就不可能（Record 的 key 是穷举的）。
 */
export const ADAPTER_CAPABILITY_DECLARATIONS: Readonly<
  Record<BuiltinAgentKind, AdapterCapabilityDeclaration>
> = {
  'claude-code': CLAUDE_ADAPTER_CAPABILITY,
  codex: CODEX_ADAPTER_CAPABILITY,
  opencode: OPENCODE_ADAPTER_CAPABILITY,
  kimi: KIMI_ADAPTER_CAPABILITY,
  openclaw: OPENCLAW_ADAPTER_CAPABILITY,
  dsh: DSH_ADAPTER_CAPABILITY,
  minimax: MINIMAX_ADAPTER_CAPABILITY,
};

/** 从代码反推出的能力事实（与声明同形，逐项可比）。 */
export interface AdapterCapabilityFacts {
  readonly streaming: AdapterStreamingLevel;
  readonly resume: AdapterResumeLevel;
  /** 恢复旗标（argv 里紧挨着探针 sessionId 的那个 token）。 */
  readonly resumeFlag: string | null;
  readonly cancel: AdapterCancelLevel;
  readonly steer: AdapterSteerLevel;
  /**
   * schema 是否真的接线（@since task_1797456457006_1 · P0-3）——
   *   探针 argv 出现 schema 旗标 **或** adapter 声明了 {@link CliAdapter.responseSchemaSupport}。
   * why 声明即事实：探针 SpawnOptions 不带 schema 入参 ⇒ 正常 adapter 的 argv 里不该有旗标
   *   （缺省时多加旗标会改所有既有调用的 argv）；「声明了却不真接线」由契约测试的
   *   buildArgs 逐字断言钉死（声明有、调用方给了 schema 时 argv 无旗标 ⇒ 红）。
   */
  readonly schemaWired: boolean;
}

/** 探针会话 id（反推 resume 用；只是个不可能与真实 id 撞上的字面量）。 */
export const CAPABILITY_SESSION_PROBE = '__stratix_capability_probe_session__';

/** schema 旗标（CLI 侧事实）：各家拼写不同，但都带 "schema"。 */
const SCHEMA_FLAG_MARKERS: readonly string[] = ['--output-schema', '--json-schema'];

/** outputMode → 流式等级。 */
export function streamingLevelOf(outputMode: CliOutputMode): AdapterStreamingLevel {
  switch (outputMode) {
    case 'jsonl':
      return 'line-events';
    case 'json':
      return 'whole-document';
    default:
      return 'plain-text';
  }
}

/**
 * 从一个 adapter 实例反推能力事实（纯函数 —— 只调 buildArgs，不 spawn、不 IO）。
 *
 * why 用「喂探针会话 id 看 argv」而不是读源码/注释：argv 是**真会被执行的东西**，
 *   注释与实现漂移时，argv 不会说谎。
 */
export function deriveAdapterCapabilityFacts(adapter: CliAdapter): AdapterCapabilityFacts {
  const argsWithSession = adapter.buildArgs('capability-probe', { sessionId: CAPABILITY_SESSION_PROBE });
  const sessionIndex = argsWithSession.indexOf(CAPABILITY_SESSION_PROBE);
  const sessionForwarded = sessionIndex >= 0;
  // 恢复旗标 = argv 里紧挨着 sessionId 的那个 token（CLI 的恢复语义就在这个旗标上）。
  const resumeFlag = sessionIndex > 0 ? (argsWithSession[sessionIndex - 1] ?? null) : null;
  const schemaWired =
    argsWithSession.some((arg) => SCHEMA_FLAG_MARKERS.includes(arg))
    || adapterResponseSchemaSupport(adapter) !== null;
  const steerHook = (adapter as unknown as { steer?: unknown }).steer;
  return {
    streaming: streamingLevelOf(adapter.outputMode),
    resume: sessionForwarded ? 'session-id-flag' : 'none',
    resumeFlag: sessionForwarded ? resumeFlag : null,
    cancel: typeof adapter.buildStopArgs === 'function' ? 'local-kill-plus-remote-stop' : 'local-kill',
    steer: typeof steerHook === 'function' ? 'supported' : 'none',
    schemaWired,
  };
}

/**
 * 一致性核对的结果（ok=false 时 problems 非空）。
 * problems 逐条写清「哪一家的哪一项，声明说什么、代码是什么」。
 */
export interface AdapterCapabilityConsistency {
  readonly ok: boolean;
  readonly problems: readonly string[];
}

/**
 * 核对「声明 ↔ 代码」。
 * 覆盖五项：binary、streaming、resume、cancel、steer、schema-wired。
 *
 * why 这五项都要核：**每一项都能从代码里客观判出来** —— 判不出来的（比如「schema 到底支不支持」）
 *   属 CLI 侧事实，由契约测试拿固定版本样例（help 实读）去核，不在这里混。
 */
export function verifyAdapterCapabilityConsistency(
  adapters: Readonly<Record<BuiltinAgentKind, CliAdapter>>
): AdapterCapabilityConsistency {
  const problems: string[] = [];
  for (const kind of Object.keys(ADAPTER_CAPABILITY_DECLARATIONS) as BuiltinAgentKind[]) {
    const declaration = ADAPTER_CAPABILITY_DECLARATIONS[kind];
    const adapter = adapters[kind];
    if (!adapter) {
      problems.push(`${kind}：没有对应的 adapter 实例`);
      continue;
    }
    if (declaration.binary !== adapter.binary) {
      problems.push(`${kind}：binary 声明 ${declaration.binary}，实现是 ${adapter.binary}`);
    }
    const facts = deriveAdapterCapabilityFacts(adapter);
    if (declaration.streaming !== facts.streaming) {
      problems.push(`${kind}：streaming 声明 ${declaration.streaming}，代码推出 ${facts.streaming}`);
    }
    if (declaration.resume !== facts.resume) {
      problems.push(`${kind}：resume 声明 ${declaration.resume}，代码推出 ${facts.resume}`);
    }
    if (declaration.resumeFlag !== facts.resumeFlag) {
      problems.push(
        `${kind}：resumeFlag 声明 ${String(declaration.resumeFlag)}，代码推出 ${String(facts.resumeFlag)}`
      );
    }
    if (declaration.cancel !== facts.cancel) {
      problems.push(`${kind}：cancel 声明 ${declaration.cancel}，代码推出 ${facts.cancel}`);
    }
    if (declaration.steer !== facts.steer) {
      problems.push(`${kind}：steer 声明 ${declaration.steer}，代码推出 ${facts.steer}`);
    }
    if (declaration.schema === 'wired' && !facts.schemaWired) {
      problems.push(`${kind}：schema 声明 wired，但 argv 里没有 schema 旗标`);
    }
  }
  return { ok: problems.length === 0, problems };
}

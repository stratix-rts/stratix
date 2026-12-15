/**
 * 文件职责：项目级上下文文件（context.md）的 MCP 工具面 —— 读全文 / 追加一行 / 压缩替换。
 * 输入：工具入参（instance_id / text / content / source）+ McpHost 的 contextFile 端口。
 * 输出：上下文快照（全文、长度、剩余、行数）信封。
 * 禁止事项：
 *   1. 调模型做自动摘要 —— 压缩由调用方自己读完再压；
 *   2. 在这里写落盘逻辑 —— 一律走 host.contextFile（纯逻辑在 app/services/context-file.ts）；
 *   3. 把读失败吞成空文件 —— io 失败如实报 internal_error；
 *   4. 把任务级检查点混进来 —— 那是 stratix_mission_checkpoint。
 */

import {
  CONTEXT_FILE_COMPACT_HINT_CODE_POINTS,
  CONTEXT_FILE_ENTRY_LIMIT_CODE_POINTS,
  CONTEXT_FILE_LIMIT_CODE_POINTS,
  ContextFileError,
  type ContextFileSnapshot,
  type ContextFileStore,
} from '../../../app/services/context-file';
import { DEFAULT_INSTANCE_ID } from '../../../core/types';
import { optionalString, requireString } from '../args';
import { McpToolError, toToolResult } from '../envelope';
import type { McpHost, ToolSpec } from '../types';

const INSTANCE_ID_DESCRIPTION =
  '项目实例 id；缺省为**默认沙盒**（wsp_sandbox）—— 驾驶面按副本显式取数，界面切副本 / 退大厅不再改这份默认值；' +
  '要读写别的副本就显式传 instance_id。';
const SOURCE_DESCRIPTION = '来源标记：谁写的（如 autopilot / copilot / 角色名）；1–32 位小写字母、数字、_ . : -。';

function contextStore(host: McpHost): ContextFileStore {
  if (!host.contextFile) {
    throw new McpToolError('internal_error', '本进程没有项目上下文存储（未接 dataDir 的宿主）', {
      hint: '改走与 service 同进程的 HTTP /mcp 端点；这不是「上下文是空的」',
    });
  }
  return host.contextFile;
}

/**
 * 这次读写的是**哪本副本**的上下文文件。
 *
 * ★ 路线 B（task_1797315546311_14）：缺省 = **默认沙盒**，不再取界面当前所在的副本 ——
 *   MCP 驾驶面按副本显式取数（docs/COMMAND-PARITY.md 的 project.enter / exit 裁决：
 *   MCP 不持有「当前项目」视图态）。要读写别的副本就显式传 instance_id（入参契约未变）。
 */
function resolveInstanceId(args: Readonly<Record<string, unknown>>): string {
  return optionalString(args, 'instance_id') ?? DEFAULT_INSTANCE_ID;
}

/** 把存储层的分类错误翻译成 MCP 错误码；其它异常原样抛出（崩溃不冒充业务失败）。 */
function runContext<T>(operation: () => T): T {
  try {
    return operation();
  } catch (error) {
    if (!(error instanceof ContextFileError)) throw error;
    if (error.code === 'io') {
      throw new McpToolError('internal_error', error.message, {
        hint: '读 / 写上下文文件失败：查 service 进程日志确认 dataDir 是否可读写；这不是「上下文是空的」',
      });
    }
    if (error.code === 'capacity_exceeded') {
      throw new McpToolError('context_capacity_exceeded', error.message);
    }
    throw new McpToolError('invalid_arguments', error.message);
  }
}

function snapshotData(snapshot: ContextFileSnapshot) {
  return {
    instance_id: snapshot.instanceId,
    exists: snapshot.exists,
    content: snapshot.content,
    length: snapshot.length,
    limit: snapshot.limit,
    remaining: snapshot.remaining,
    line_count: snapshot.lineCount,
    updated_at: snapshot.updatedAt,
    history_file: 'context-history.md',
  };
}

export const contextGetTool: ToolSpec = {
  name: 'stratix_context_get',
  domain: 'context',
  verb: 'get',
  order: 28.1,
  description: [
    '读取一个项目实例的项目级上下文文件（context.md）全文与长度。',
    '何时用：每轮工作开头 —— 先读它再决定做什么；它是跨会话累积的「下一轮要知道」的短结论。',
    '何时不用：查任务级进度用 stratix_mission_status（编组任务检查点是任务级、随任务走）；查项目进度用 stratix_copilot_status。',
    '边界：只读、按 instance_id 隔离；全文上限 2000 码点；文件还没有时 content 为空串、exists=false（这是事实，不是读失败 —— 读失败会报 internal_error）。',
    '写：追加一条用 stratix_context_append；满了先压短再用 stratix_context_compact 替换（旧文归档进 context-history.md，不丢）。',
    '错误：invalid_arguments / internal_error。',
  ].join('\n'),
  inputSchema: {
    type: 'object',
    properties: {
      instance_id: { type: 'string', description: INSTANCE_ID_DESCRIPTION },
    },
    additionalProperties: false,
  },
  errors: ['invalid_arguments', 'internal_error'],
  readOnly: true,
  handler: (args, host) => {
    const store = contextStore(host);
    const instanceId = resolveInstanceId(args);
    const snapshot = runContext(() => store.read(instanceId));
    return toToolResult({ ok: true, data: snapshotData(snapshot) });
  },
};

export const contextAppendTool: ToolSpec = {
  name: 'stratix_context_append',
  domain: 'context',
  verb: 'append',
  order: 28.2,
  description: [
    '给一个项目实例的项目级上下文文件（context.md）追加**一行**结论（带 UTC 时间与来源）。',
    '何时用：一轮工作结束时，只写「下一轮要知道」的结论（在途任务 id、卡点、已拍板的决定、踩过的坑）。',
    '何时不用：任务级的过程记录用 stratix_mission_checkpoint（随编组任务走）；过程性的长文不要写进来 —— 上限只有 2000 码点。',
    '边界：只追加、不改写、不删行；一行一条，单条 ≤ 400 码点；追加后超过 2000 码点即拒绝（context_capacity_exceeded），文件不变。',
    '何时压缩：回执里 remaining 不足 200 码点，或追加被 context_capacity_exceeded 拒绝 —— 先 stratix_context_get 读全文，压成更短的版本，用 stratix_context_compact 替换，再追加。',
    '错误：invalid_arguments（空行 / 多行 / 单条超长 / 来源标记非法）/ context_capacity_exceeded（会超上限）/ internal_error。',
  ].join('\n'),
  inputSchema: {
    type: 'object',
    properties: {
      instance_id: { type: 'string', description: INSTANCE_ID_DESCRIPTION },
      text: {
        type: 'string', minLength: 1, maxLength: CONTEXT_FILE_ENTRY_LIMIT_CODE_POINTS,
        description: '一条结论：单行、非空白、不超过 400 码点。',
      },
      source: { type: 'string', minLength: 1, maxLength: 32, description: SOURCE_DESCRIPTION },
    },
    required: ['text', 'source'],
    additionalProperties: false,
  },
  errors: ['invalid_arguments', 'context_capacity_exceeded', 'internal_error'],
  readOnly: false,
  handler: (args, host) => {
    const store = contextStore(host);
    const text = requireString(args, 'text');
    const source = requireString(args, 'source');
    const instanceId = resolveInstanceId(args);
    const snapshot = runContext(() => store.append(instanceId, { text, source, at: Date.now() }));
    const lines = snapshot.content.split('\n').filter((line) => line.length > 0);
    return toToolResult({
      ok: true,
      data: {
        ...snapshotData(snapshot),
        appended: lines[lines.length - 1],
        warning: snapshot.remaining < CONTEXT_FILE_COMPACT_HINT_CODE_POINTS
          ? `只剩 ${snapshot.remaining} 码点：尽快用 stratix_context_get 读全文、压短后用 stratix_context_compact 替换`
          : null,
      },
    });
  },
};

export const contextCompactTool: ToolSpec = {
  name: 'stratix_context_compact',
  domain: 'context',
  verb: 'compact',
  order: 28.3,
  description: [
    '把一个项目实例的项目级上下文文件（context.md）整体替换成调用方压好的更短正文，旧文归档。',
    '何时用：stratix_context_append 被 context_capacity_exceeded 拒绝，或 stratix_context_get 回执里 remaining 不足 200 码点。',
    '何时不用：只想追加一条结论用 stratix_context_append；压缩要自己读完再压（本工具不调模型、不做自动摘要）。',
    '边界：新正文必须比现在的短且不超过 2000 码点；旧全文原样追加到同目录的 context-history.md（只增不删）；文件为空时拒绝（没有可压的内容）。',
    '错误：invalid_arguments（正文为空 / 超上限 / 不比现在短 / 文件为空）/ internal_error。',
  ].join('\n'),
  inputSchema: {
    type: 'object',
    properties: {
      instance_id: { type: 'string', description: INSTANCE_ID_DESCRIPTION },
      content: {
        type: 'string', minLength: 1, maxLength: CONTEXT_FILE_LIMIT_CODE_POINTS,
        description: '压缩后的新正文（可多行），必须比现在的全文短。',
      },
      source: { type: 'string', minLength: 1, maxLength: 32, description: SOURCE_DESCRIPTION },
    },
    required: ['content', 'source'],
    additionalProperties: false,
  },
  errors: ['invalid_arguments', 'internal_error'],
  readOnly: false,
  handler: (args, host) => {
    const store = contextStore(host);
    const content = requireString(args, 'content');
    const source = requireString(args, 'source');
    const instanceId = resolveInstanceId(args);
    const previous = runContext(() => store.read(instanceId));
    const snapshot = runContext(() => store.compact(instanceId, { text: content, source, at: Date.now() }));
    return toToolResult({
      ok: true,
      data: { ...snapshotData(snapshot), previous_length: previous.length },
    });
  },
};

/**
 * 文件职责：受控标签词表的 MCP 工具面（调度代码化 A0）—— `stratix_label_define`：加标签 / 移除标签 / 列词表。
 * 输入：工具入参（action / labels）+ McpHost 的 labelStore 端口与 countLabelReferences 端口。
 * 输出：改后的词表（或清单）信封。
 * 禁止事项：
 *   1. 在这里做增删裁决 —— 加 / 删 / 查引用是 core/labels 的纯函数，本文件只做「读盘 → 逐个算 → 落盘」；
 *   2. 在这里写落盘逻辑 —— 一律走 host.labelStore（落盘在 app/services/persistence/label-store.ts）；
 *   3. 半批生效 —— 一批标签里任何一个被拒，整批不落盘（先全算完、再写一次盘；读-算-写之间没有 await）；
 *   4. 把端口未接说成「词表是空的」—— 没接存储如实报 internal_error，不回一个起始词表冒充读到了。
 *   5. 把标签洗白 —— labels 原样读入、不 trim：带空白的标签是「形式不合法」，不是另一个标签。
 *
 * 鉴权：与 stratix_driver_status 这类配置工具同一口径 —— 不做 per-tool 的 driver 守门
 * （它们只认端口在不在）。边界在端点：/mcp 只绑 127.0.0.1、入参先过统一 schema 门。
 */

import type { LabelStore } from '../../../app/services/persistence/label-store';
import {
  MAX_LABELS_PER_NAMESPACE,
  addLabel,
  listLabels,
  noLabelReferences,
  removeLabel,
  type LabelEditResult,
  type LabelNamespace,
  type LabelReferenceCounter,
  type LabelVocabulary,
} from '../../../core/labels';
import { optionalEnum } from '../args';
import { McpToolError, toToolResult } from '../envelope';
import type { McpHost, ToolSpec } from '../types';

const LABEL_DEFINE_ACTIONS = ['add', 'remove', 'list'] as const;

/** 一次最多动多少个标签（整批要么全成要么全不成，批次有界）。 */
export const MAX_LABELS_PER_CALL = 64;

function labelStore(host: McpHost): LabelStore {
  if (!host.labelStore) {
    throw new McpToolError('internal_error', '本进程没有标签词表存储（未接 dataDir 的宿主）', {
      hint: '改走与 service 同进程的 HTTP /mcp 端点；这不是「词表是空的」',
    });
  }
  return host.labelStore;
}

/** 引用计数：宿主接了真实计数就用它，没接用恒回 0 的缺省实现（后续切片接上）。 */
function referenceCounter(host: McpHost): LabelReferenceCounter {
  return host.countLabelReferences ?? noLabelReferences;
}

function vocabularyData(vocabulary: LabelVocabulary): Readonly<Record<LabelNamespace, readonly string[]>> {
  return {
    kind: [...vocabulary.kind],
    lang: [...vocabulary.lang],
    domain: [...vocabulary.domain],
    skill: [...vocabulary.skill],
  };
}

function invalid(message: string, hint?: string): McpToolError {
  return new McpToolError('invalid_arguments', message, hint ? { hint } : undefined);
}

/**
 * 读标签清单：每项必须是非空字符串，且**原样返回、不 trim**。
 * why 不用 args.ts 的 optionalStringArray：它把每一项 trim 了 —— 标签形式不悄悄放宽
 *   （core/labels：大小写、空白、多余冒号一律不合法，静默 trim 会把拼错的标签洗成另一个），
 *   带首尾空白的标签要按「形式不合法」拒掉，而不是洗成一个合法标签再加进去（或被判成重复）。
 *   与 stratix_worker_profile_set 的 labels（原样交给 core 校验）同一口径。
 * schema 门是第一道（数组 / 字符串 / 非空 / 条数），这里是第二道：handler 被直接调用时也成立。
 */
function readLabels(args: Readonly<Record<string, unknown>>): string[] | undefined {
  const value = args.labels;
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value)) {
    throw invalid('参数 labels 必须是字符串数组');
  }
  return value.map((item: unknown, index: number) => {
    if (typeof item !== 'string' || item.length === 0) {
      throw invalid(`参数 labels[${index}] 必须是非空字符串`);
    }
    return item;
  });
}

/** core 的拒绝 → MCP 错误码（`unknown_label` 同名直传；其余落 invalid_arguments 并带上事实）。 */
function labelEditError(result: Extract<LabelEditResult, { ok: false }>): McpToolError {
  switch (result.code) {
    case 'unknown_label':
      return new McpToolError('unknown_label', result.message, {
        details: { unknown: [result.label] },
      });
    case 'label_in_use':
      return new McpToolError('invalid_arguments', result.message, {
        hint: '先把用着这个标签的任务 / 画像改掉，再移除；只是暂时不想派这类活，可以不移除',
        details: {
          label: result.label,
          tasks: result.references?.tasks ?? 0,
          profiles: result.references?.profiles ?? 0,
        },
      });
    case 'duplicate_label':
      return invalid(result.message, '标签已经可用，直接用它；要改的是画像上的标签用 stratix_worker_profile_set');
    default:
      return invalid(
        result.message,
        '标签形式是 <命名空间>:<名字>；先 stratix_label_define（action=list）看现有标签的写法'
      );
  }
}

/** 落盘：写失败不冒充成功（store 已清临时文件并记日志，这里只把它翻成错误码）。 */
function saveVocabulary(store: LabelStore, vocabulary: LabelVocabulary): void {
  try {
    store.save(vocabulary);
  } catch (error) {
    throw new McpToolError('internal_error', error instanceof Error ? error.message : String(error), {
      hint: '查 service 进程日志确认 dataDir 是否可写；本次修改没有落盘，词表还是改动前的样子',
    });
  }
}

export const labelDefineTool: ToolSpec = {
  name: 'stratix_label_define',
  domain: 'label',
  verb: 'define',
  order: 29.1,
  description: [
    '维护受控标签词表：加标签、移除标签、列出词表。标签形式是 <命名空间>:<名字>，命名空间四种：kind（活的样子）/ lang（语言）/ domain（模块）/ skill（技能）。',
    '何时用：入队任务或改 worker 画像前先看有哪些标签可用（action=list）；要用的标签不在词表里（拿到 unknown_label）就先加进去（action=add）；一个标签确实没人用了再移除（action=remove）。',
    '何时不用：查某个 worker 擅长什么 —— 用 stratix_capability_get；词表只回答「有哪些标签」，不回答「谁有这个标签」。',
    `边界：action=list 不接受 labels；add / remove 必须带 labels（一次最多 ${MAX_LABELS_PER_CALL} 个），整批要么全成要么全不成（有任何一个被拒，文件一个字不改）；`,
    '已在词表里的标签不能再加（invalid_arguments）；移除前查引用，仍有任务或画像在用的标签不能移除；' +
      `单个命名空间最多 ${MAX_LABELS_PER_NAMESPACE} 个标签。`,
    '词表是调度配置（label-vocabulary.json），不进世界态，改了立即生效、不用重启。',
    '错误：invalid_arguments（标签形式不对 / 已在词表里 / action 与 labels 不匹配 / 仍有引用）/ unknown_label（要移除的标签不在词表里）/ internal_error（本进程没有词表存储，或写文件失败）。',
  ].join('\n'),
  inputSchema: {
    type: 'object',
    properties: {
      action: {
        type: 'string',
        enum: [...LABEL_DEFINE_ACTIONS],
        description: 'add = 把标签加进词表；remove = 从词表移除（先查引用）；list = 列出全部标签。',
      },
      labels: {
        type: 'array',
        items: { type: 'string', minLength: 1, maxLength: 100, description: '一个标签：<命名空间>:<名字>。' },
        maxItems: MAX_LABELS_PER_CALL,
        description: `add / remove 必填：要加或要移除的标签（一次最多 ${MAX_LABELS_PER_CALL} 个）；list 不接受。`,
      },
    },
    required: ['action'],
    additionalProperties: false,
  },
  errors: ['invalid_arguments', 'unknown_label', 'internal_error'],
  readOnly: false,
  handler: (args, host) => {
    const store = labelStore(host);
    const action = optionalEnum(args, 'action', LABEL_DEFINE_ACTIONS);
    if (action === undefined) {
      throw invalid('参数 action 缺失', '补齐必填参数 action（add / remove / list）后重试');
    }
    const labels = readLabels(args);

    if (action === 'list') {
      if (labels !== undefined) {
        throw invalid('action=list 不接受 labels：列词表不带标签清单', '去掉 labels 重试；要加 / 要移除改用 action=add / remove');
      }
      const vocabulary = store.load();
      return toToolResult({
        ok: true,
        data: {
          action: 'list',
          vocabulary: vocabularyData(vocabulary),
          total: listLabels(vocabulary).length,
          file: 'label-vocabulary.json',
        },
      });
    }

    if (labels === undefined || labels.length === 0) {
      throw invalid(`action=${action} 必须带 labels（至少一个标签）`, '补上 labels 后重试；只看词表用 action=list');
    }

    // 读-算-写之间没有 await：单进程里这一段是原子的，并发的两次调用不会互相盖掉对方的修改。
    // 先全算完再落盘：任何一个被拒，next 不写盘 ⇒ 文件一个字不改。
    let next = store.load();
    const touched: string[] = [];
    for (const raw of labels) {
      const result: LabelEditResult =
        action === 'add' ? addLabel(next, raw) : removeLabel(next, raw, referenceCounter(host));
      if (!result.ok) throw labelEditError(result);
      next = result.vocabulary;
      touched.push(raw);
    }
    saveVocabulary(store, next);

    return toToolResult({
      ok: true,
      data: {
        action,
        ...(action === 'add' ? { added: touched } : { removed: touched }),
        vocabulary: vocabularyData(next),
        total: listLabels(next).length,
        file: 'label-vocabulary.json',
        poll: { tool: 'stratix_label_define', args: { action: 'list' } },
      },
    });
  },
};

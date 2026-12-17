/**
 * 文件职责：备忘录（memo）的 MCP 工具面 —— **副驾专用**四件：列 / 读 / 写 / 删。
 *
 * ============ 为什么是副驾专用（可见性矩阵的工具侧）============
 *   ① 系统级备忘录 = 副驾的操作记忆（车道画像 / 池规则 / 红线）⇒ 副驾自己读写，**绝不**进 worker 面；
 *   ② 项目级备忘录按 audience 分流（编排面 copilot / 规范面 worker）；
 *   ③ 任务级备忘录 = 给这条任务的执行面看的。
 *   ⇒ 四件工具注册在**副驾视图**（ATLAS_MCP_TOOLS + ATLAS_COPILOT_MCP_TOOL_NAMES），
 *     **不进 worker 视图**（worker.ts 的白名单一个字没动 —— 那是硬约束）。
 *
 * 输入：工具入参（scope / audience / title / content / updatedBy）+ McpHost 的 memo 端口。
 * 输出：备忘录条目（或条目清单）的信封。
 * 禁止事项：
 *   1. 在这里落盘 —— 一律走 host.memo（纯逻辑在 app/services/persistence/memo-store.ts）；
 *   2. 把读失败吞成「没有备忘录」 —— io 失败如实报 internal_error；
 *   3. 在工具层裁定可见性 —— 可见性矩阵在渲染层（memo-context-block.ts），
 *      工具面只是副驾自己的读写面（副驾**可以**看见全部三层，那是它的权限）；
 *   4. 新增错误码 —— 全用附录 A 既有码（invalid_arguments / internal_error）。
 */

import {
  MEMO_AUDIENCES,
  MEMO_MAX_AUTHOR_CHARS,
  MEMO_MAX_CONTENT_CHARS,
  MEMO_MAX_TITLE_CHARS,
  parseMemoScope,
  type MemoAudience,
  type MemoRecord,
} from '../../../app/services/memo-context-block';
import {
  MEMO_MAX_PER_SCOPE,
  type MemoStore,
} from '../../../app/services/persistence/memo-store';
import { optionalString, requireString } from '../args';
import { McpToolError, toToolResult } from '../envelope';
import type { McpHost, ToolSpec } from '../types';

/** 列全部 scope 时用的伪 scope（不是一条备忘录的 scope —— 只在 list 工具里当「全部」用）。 */
const ALL_SCOPES = 'all';

const SCOPE_DESCRIPTION =
  '归属层：`system`（系统级 / 副驾专用）/ `project:<项目id>`（项目级）/ `task:<任务id>`（任务级）/ ' +
  '`all`（系统级 + 各级项目级；任务级不并入全量清单，按 scope 显式寻址）。';

/** 不接受 `all` 的工具（读写单条）用的 scope 说明 —— `all` 只在 list 工具里成立。 */
const SCOPE_DESCRIPTION_SINGLE =
  '归属层：`system`（系统级 / 副驾专用）/ `project:<项目id>`（项目级）/ `task:<任务id>`（任务级）。';

function memoStore(host: McpHost): MemoStore {
  if (!host.memo) {
    throw new McpToolError('internal_error', '本进程没有备忘录存储（未接 dataDir 的宿主）', {
      hint: '改走与 service 同进程的 HTTP /mcp/copilot 端点；这不是「没有备忘录」',
    });
  }
  return host.memo;
}

/** scope 入参校验（形状不合规 ⇒ invalid_arguments；不猜、不清洗）。 */
function requireScope(raw: string, allowAll = false): string {
  if (allowAll && raw === ALL_SCOPES) return ALL_SCOPES;
  const parsed = parseMemoScope(raw);
  if (!parsed) {
    throw new McpToolError(
      'invalid_arguments',
      `参数 scope 形状不合法：${raw}`,
      { hint: 'scope 只能是 system / project:<项目id> / task:<任务id>（id 只允许字母数字与 _ . -）' },
    );
  }
  return parsed.scope;
}

/** audience 入参校验（缺省 = worker —— 写给 worker 看的规范面是默认用途）。 */
function requireAudience(raw: string | undefined): MemoAudience {
  if (raw === undefined) return 'worker';
  if (!MEMO_AUDIENCES.includes(raw as MemoAudience)) {
    throw new McpToolError('invalid_arguments', `参数 audience 非法：${raw}`, {
      hint: 'audience 只能是 copilot（副驾专用）或 worker（可注入 worker）',
    });
  }
  return raw as MemoAudience;
}

/** 码点长度（上限按码点算）。 */
function codePointLength(text: string): number {
  return Array.from(text).length;
}

/** 标题入参校验（非空 + 单字段上限；超长即拒，不静默截断 —— 截了就是另一条备忘录）。 */
function requireTitle(raw: string): string {
  if (codePointLength(raw) > MEMO_MAX_TITLE_CHARS) {
    throw new McpToolError('invalid_arguments', `参数 title 超长（上限 ${MEMO_MAX_TITLE_CHARS} 码点）`, {
      hint: '把标题压短后再写；正文也有单字段上限',
    });
  }
  return raw;
}

/** 正文入参校验（非空 + 单字段上限）。 */
function requireContent(raw: string): string {
  if (codePointLength(raw) > MEMO_MAX_CONTENT_CHARS) {
    throw new McpToolError('invalid_arguments', `参数 content 超长（上限 ${MEMO_MAX_CONTENT_CHARS} 码点）`, {
      hint: '把正文压短后再写；备忘录是「短结论」，长文请写进任务合同',
    });
  }
  return raw;
}

/** 写入者入参校验（非空 + 单字段上限）。 */
function requireAuthor(raw: string): string {
  if (codePointLength(raw) > MEMO_MAX_AUTHOR_CHARS) {
    throw new McpToolError('invalid_arguments', `参数 updatedBy 超长（上限 ${MEMO_MAX_AUTHOR_CHARS} 码点）`);
  }
  return raw;
}

/** 一条备忘录的回执形状（六字段逐字透出）。 */
function memoData(memo: MemoRecord) {
  return {
    scope: memo.scope,
    audience: memo.audience,
    title: memo.title,
    content: memo.content,
    updated_at: memo.updated_at,
    updated_by: memo.updated_by,
  };
}

/** 列工具（副驾读口）：按 scope 列条目（可按 audience 过滤）。 */
export const memoListTool: ToolSpec = {
  name: 'stratix_memo_list',
  domain: 'memo',
  verb: 'list',
  order: 35,
  description: [
    '列出备忘录（memo）的条目：系统级 / 项目级 / 任务级三层分域。',
    '何时用：写之前先看这个 scope 已有什么（同 scope 同 title 即覆盖，先列能避免误覆盖）；查副驾自己写过的规范面。',
    '何时不用：查项目上下文文件用 stratix_context_get；查编组任务检查点用 stratix_mission_checkpoint。',
    '边界：scope 必填（system / project:<项目id> / task:<任务id> / all）；all = 系统级 + 各级项目级（任务级不进全量清单）；可按 audience 过滤。',
    '错误：invalid_arguments（scope / audience 形状不合法）/ internal_error（本进程没有备忘录存储）。',
  ].join('\n'),
  inputSchema: {
    type: 'object',
    properties: {
      scope: { type: 'string', minLength: 1, description: SCOPE_DESCRIPTION },
      audience: { type: 'string', enum: [...MEMO_AUDIENCES], description: '可选过滤：只看某一类受众的条目。' },
    },
    required: ['scope'],
    additionalProperties: false,
  },
  errors: ['invalid_arguments', 'internal_error'],
  readOnly: true,
  handler: (args, host) => {
    const store = memoStore(host);
    const scope = requireScope(requireString(args, 'scope'), true);
    const audience = args.audience === undefined ? undefined : requireAudience(optionalString(args, 'audience'));
    const memos = scope === ALL_SCOPES ? store.listAll() : store.list(scope);
    const filtered = audience ? memos.filter((memo) => memo.audience === audience) : memos;
    return toToolResult({
      ok: true,
      data: {
        scope,
        count: filtered.length,
        memos: filtered.map((memo) => memoData(memo)),
      },
    });
  },
};

/** 读工具（副驾读口）：读一条（按 scope + title）。 */
export const memoGetTool: ToolSpec = {
  name: 'stratix_memo_get',
  domain: 'memo',
  verb: 'get',
  order: 35.1,
  description: [
    '读一条备忘录（按 scope + title 定位）。',
    '何时用：改一条之前先读原文（确认它现在的内容与写入者）；确认某条规范面到底写了什么。',
    '何时不用：只想看这个 scope 有什么用 stratix_memo_list。',
    '边界：没有这条 ⇒ 回执 found=false（这是事实，不是读失败）；系统级条目副驾可读（它本来就是副驾专用的操作记忆）。',
    '错误：invalid_arguments（scope / title 形状不合法）/ internal_error（本进程没有备忘录存储）。',
  ].join('\n'),
  inputSchema: {
    type: 'object',
    properties: {
      scope: { type: 'string', minLength: 1, description: SCOPE_DESCRIPTION_SINGLE },
      title: { type: 'string', minLength: 1, maxLength: MEMO_MAX_TITLE_CHARS, description: '条目标题（与 scope 一起定位一条）。' },
    },
    required: ['scope', 'title'],
    additionalProperties: false,
  },
  errors: ['invalid_arguments', 'internal_error'],
  readOnly: true,
  handler: (args, host) => {
    const store = memoStore(host);
    const scope = requireScope(requireString(args, 'scope'));
    const title = requireTitle(requireString(args, 'title'));
    const memo = store.list(scope).find((item) => item.title === title);
    return toToolResult({
      ok: true,
      data: memo ? { found: true, memo: memoData(memo) } : { found: false, scope, title },
    });
  },
};

/** 写工具（副驾写口）：写入 / 覆盖一条（同 scope 同 title 即覆盖）。 */
export const memoSetTool: ToolSpec = {
  name: 'stratix_memo_set',
  domain: 'memo',
  verb: 'set',
  order: 35.2,
  description: [
    '写入一条备忘录（同 scope 同 title 即覆盖）。',
    '何时用：把「项目怎么干活」的规范面写进项目级（audience=worker ⇒ 会注入 worker 的派单 prompt）；把这条任务的要求写进任务级。',
    '何时不用：给 worker 下达**这条任务**的指令 —— 那写任务合同（派单 prompt），不进备忘录；写系统级（系统级是副驾自己的操作记忆，**不会**注入 worker）。',
    '边界：单 scope 至多 ' + String(MEMO_MAX_PER_SCOPE) + ' 条；title ≤ ' + String(MEMO_MAX_TITLE_CHARS) + ' 码点、content ≤ ' + String(MEMO_MAX_CONTENT_CHARS) + ' 码点（超长即拒，不截断）；写入即落盘（原子写），写失败报 internal_error（不假装写成功）。',
    '错误：invalid_arguments（scope / audience / title / content 形状不合法）/ internal_error（落盘失败或本进程没有备忘录存储）。',
  ].join('\n'),
  inputSchema: {
    type: 'object',
    properties: {
      scope: { type: 'string', minLength: 1, description: SCOPE_DESCRIPTION_SINGLE },
      audience: { type: 'string', enum: [...MEMO_AUDIENCES], description: '受众：copilot（副驾专用，不注入 worker）/ worker（可注入 worker）。缺省 worker。' },
      title: { type: 'string', minLength: 1, maxLength: MEMO_MAX_TITLE_CHARS, description: '条目标题（同 scope 内作主键 —— 同名即覆盖）。' },
      content: { type: 'string', minLength: 1, maxLength: MEMO_MAX_CONTENT_CHARS, description: '条目正文（自由文本；单字段上限，超长即拒）。' },
      updatedBy: { type: 'string', minLength: 1, maxLength: MEMO_MAX_AUTHOR_CHARS, description: '写入者（副驾 / 角色名等；写进 updated_by 留痕）。' },
    },
    required: ['scope', 'title', 'content', 'updatedBy'],
    additionalProperties: false,
  },
  errors: ['invalid_arguments', 'internal_error'],
  readOnly: false,
  handler: (args, host) => {
    const store = memoStore(host);
    const scope = requireScope(requireString(args, 'scope'));
    const audience = requireAudience(optionalString(args, 'audience'));
    const title = requireTitle(requireString(args, 'title'));
    const content = requireContent(requireString(args, 'content'));
    const updatedBy = requireAuthor(requireString(args, 'updatedBy'));
    const memo: MemoRecord = {
      scope,
      audience,
      title,
      content,
      updated_at: Date.now(),
      updated_by: updatedBy,
    };
    try {
      store.put(memo);
    } catch (error) {
      throw new McpToolError('internal_error', error instanceof Error ? error.message : String(error), {
        hint: '备忘录没落盘（写失败或超出单 scope 条数上限）：查 service 进程日志确认 dataDir 是否可写',
      });
    }
    return toToolResult({ ok: true, data: { written: true, memo: memoData(memo) } });
  },
};

/** 删工具（副驾写口）：删一条（按 scope + title）。 */
export const memoDeleteTool: ToolSpec = {
  name: 'stratix_memo_delete',
  domain: 'memo',
  verb: 'delete',
  order: 35.3,
  description: [
    '删掉一条备忘录（按 scope + title 定位）。',
    '何时用：规范面过期了 / 写错了要撤。',
    '何时不用：只想改内容用 stratix_memo_set 覆盖（同 scope 同 title 即覆盖）。',
    '边界：没有这条 ⇒ 回执 deleted=false（这是事实，不是失败）；删除不可撤销（内容不归档）。',
    '错误：invalid_arguments（scope / title 形状不合法）/ internal_error（落盘失败或本进程没有备忘录存储）。',
  ].join('\n'),
  inputSchema: {
    type: 'object',
    properties: {
      scope: { type: 'string', minLength: 1, description: SCOPE_DESCRIPTION_SINGLE },
      title: { type: 'string', minLength: 1, maxLength: MEMO_MAX_TITLE_CHARS, description: '条目标题（与 scope 一起定位一条）。' },
    },
    required: ['scope', 'title'],
    additionalProperties: false,
  },
  errors: ['invalid_arguments', 'internal_error'],
  readOnly: false,
  handler: (args, host) => {
    const store = memoStore(host);
    const scope = requireScope(requireString(args, 'scope'));
    const title = requireTitle(requireString(args, 'title'));
    try {
      const deleted = store.remove(scope, title);
      return toToolResult({ ok: true, data: { deleted, scope, title } });
    } catch (error) {
      throw new McpToolError('internal_error', error instanceof Error ? error.message : String(error), {
        hint: '备忘录没删成：查 service 进程日志确认 dataDir 是否可写',
      });
    }
  },
};

/** 备忘录四件（副驾专用工具面）。 */
export const MEMO_MCP_TOOLS: readonly ToolSpec[] = [
  memoListTool,
  memoGetTool,
  memoSetTool,
  memoDeleteTool,
];

/** 备忘录四件的工具名（副驾白名单拼装用）。 */
export const MEMO_MCP_TOOL_NAMES: readonly string[] = MEMO_MCP_TOOLS.map((tool) => tool.name);

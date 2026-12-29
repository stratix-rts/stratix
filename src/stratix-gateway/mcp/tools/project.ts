/**
 * 文件职责：**项目注册原语**（@since task_1797345040499_19 · project-register-r1）——
 *   `stratix_project_register` / `stratix_project_list` / `stratix_project_update` /
 *   `stratix_project_archive` 四件。
 *
 * ============ 术语（owner 2026-12-15 21:43 定案，违者返工）============
 *   规范名一律叫「**项目（Project）**」。对外表面（本工具面 / 文档 / 编排话术）
 *   **禁说「实例（instance / wsp）」**；`instance` / `wsp` 只是迁移期的内部兼容别名
 *   （登记在 docs/UBIQUITOUS-LANGUAGE.md）。
 *
 * ============ 为什么要有这四件（owner 2026-12-15 21:21 实测审计）============
 *   ① 纳管第二个仓库没有 MCP 原语（只能靠服务进程 + drivers.json 旁路）；
 *   ② 实例↔仓库绑定是进程级的（派单根回落服务 cwd）⇒ 一个服务管不了两个仓库；
 *   ③ N 项目 = N 服务进程的运维形态。
 *   本组四件把「项目」变成一等概念：注册一次即全局可见，一个服务进程管 N 个项目。
 *
 * ============ 禁止事项 ============
 *   1. 在工具层自己判「是不是 git 仓 / 路径是否重叠」—— 校验口径只有一份，
 *      在 app 层 project-registry.ts（工具层零 fs、零子进程）；
 *   2. 回灌别的项目的检出绝对路径到「全部项目」清单的**默认**视图之外 ——
 *      本工具回的路径都是**本进程自己登记的**（不是用户输入的任意路径）；
 *   3. 把「项目」叫成「实例」—— 措辞是契约的一部分。
 *
 * @since task_1797345040499_19（project-register-r1）
 */

import { aggregateByProject, type ProjectAggregateEntry } from '../../../app/services/project-aggregate';
import { LEGACY_PROJECT_ID_MAP } from '../../../app/services/project-data-paths';
import { optionalBoolean, optionalObject, optionalString, optionalStringArray, requireString } from '../args';
import { McpToolError, toToolResult } from '../envelope';
import type { McpHost, ToolSpec } from '../types';

import { SCOPE_TOKEN_ARG_PROPERTY } from './pull';

/** 注册表端口（MCP 工具层零 fs —— 注册表由宿主注入）。 */
function registryOf(host: McpHost): NonNullable<McpHost['projectRegistry']> {
  const registry = host.projectRegistry;
  if (!registry) {
    throw new McpToolError('internal_error', '本进程没有项目注册表', {
      hint: '项目注册表由服务进程持有；stdio 等无 service 的宿主不支持项目注册原语',
    });
  }
  return registry;
}

/** 失败码 → MCP 错误码（注册表的失败码是稳定机器可读码；语义上多落在 invalid_arguments / internal_error）。 */
function toMcpError(error: string, code: string, hint?: string): McpToolError {
  if (code === 'not_found') {
    return new McpToolError('invalid_arguments', error, hint ? { hint } : undefined);
  }
  if (code === 'conflict' || code === 'not_git_repository') {
    return new McpToolError('invalid_arguments', error, hint ? { hint } : undefined);
  }
  if (code === 'persistence') {
    return new McpToolError('internal_error', error, hint ? { hint } : undefined);
  }
  return new McpToolError('invalid_arguments', error, hint ? { hint } : undefined);
}

/** 车道策略入参（可选对象）。 */
const LANE_POLICY_PROPERTY = {
  type: 'object',
  description:
    '可选：车道策略（项目内并发与标签约束）。{"maxConcurrent": 4, "labels": ["backend","frontend"]} —— ' +
    'maxConcurrent 是项目内同时在办的任务上限（1–100），labels 是该项目允许的标签词表。',
  properties: {
    maxConcurrent: { type: 'integer', description: '项目内同时在办的任务上限（1–100）。' },
    labels: { type: 'array', items: { type: 'string' }, description: '该项目允许的标签词表。' },
  },
  additionalProperties: false,
} as const;

/** 项目登记的回执形状（对外表面用「项目」，字段名带 project 前缀）。 */
function projectView(project: {
  projectId: string;
  name: string;
  checkoutPath: string;
  dataDir?: string;
  lanePolicy?: { maxConcurrent?: number; labels?: readonly string[] };
  typePack?: string;
  defaultRoles?: readonly string[];
  status: string;
  createdAt: string;
  updatedAt: string;
}): Record<string, unknown> {
  return {
    project_id: project.projectId,
    name: project.name,
    checkout_path: project.checkoutPath,
    data_dir: project.dataDir ?? null,
    lane_policy: project.lanePolicy
      ? {
          max_concurrent: project.lanePolicy.maxConcurrent ?? null,
          labels: project.lanePolicy.labels ? [...project.lanePolicy.labels] : null,
        }
      : null,
    type_pack: project.typePack ?? null,
    default_roles: project.defaultRoles ? [...project.defaultRoles] : null,
    status: project.status,
    created_at: project.createdAt,
    updated_at: project.updatedAt,
  };
}

export const projectRegisterTool: ToolSpec = {
  name: 'stratix_project_register',
  domain: 'project',
  verb: 'register',
  order: 1.3,
  description: [
    '注册一个**项目**（Project）：把一个本机 git 检出纳管成受管项目，并绑定它的仓库检出路径。',
    '何时用：想把第二个仓库纳管进来时（此前只有宿主自身的仓库可用）；派单要落在别的仓库时先注册它。',
    '何时不用：改已注册项目的字段 —— 用 stratix_project_update；收起一个项目 —— 用 stratix_project_archive；查有哪些项目 —— 用 stratix_project_list。',
    '边界：一个服务进程可以管 N 个项目，注册一次即全局可见（不再需要「一项目一进程」）。' +
    '注册校验三条：① 检出路径必须是 git 仓（不是就零副作用拒收）；② 检出路径不与其它已注册项目重叠（互为子目录即冲突）；③ 项目 id 形状合法（小写字母/数字/_/-，1–64 位，字母或数字开头）。' +
    '通过校验后写入项目注册表并追加一条审计（append-only）。' +
    '副驾派活只报 project_id —— 路径解析是系统的活，不需要（也不该）由调用方传原始路径。',
    '错误：invalid_arguments（id 形状 / 名字 / 检出不是 git 仓 / 路径重叠 / 项目已存在）/ internal_error（注册表落盘失败）。',
  ].join('\n'),
  inputSchema: {
    type: 'object',
    properties: {
      project_id: { type: 'string', description: '项目 id（规范名）：小写字母 / 数字 / _ / -，字母或数字开头，1–64 位。' },
      name: { type: 'string', description: '项目名（人看的，非空，≤120 字）。' },
      checkout_path: { type: 'string', description: '仓库检出路径（本机绝对路径；必须是 git 仓）。' },
      data_dir: { type: 'string', description: '可选：项目数据目录（缺省 = <dataDir>/projects/<project_id>）。' },
      lane_policy: LANE_POLICY_PROPERTY,
      type_pack: { type: 'string', description: '可选：类型包名（项目自带的任务类型集合）。' },
      default_roles: { type: 'array', items: { type: 'string' }, description: '可选：该项目的默认角色 id 列表。' },
      scope_token: SCOPE_TOKEN_ARG_PROPERTY,
    },
    required: ['project_id', 'name', 'checkout_path'],
    additionalProperties: false,
  },
  errors: ['invalid_arguments', 'internal_error'],
  readOnly: false,
  handler: (args, host) => {
    const registry = registryOf(host);
    const projectId = requireString(args, 'project_id');
    const name = requireString(args, 'name');
    const checkoutPath = requireString(args, 'checkout_path');
    const dataDir = optionalString(args, 'data_dir');
    const typePack = optionalString(args, 'type_pack');
    const defaultRoles = optionalStringArray(args, 'default_roles');
    const lanePolicy = optionalObject(args, 'lane_policy');
    const result = registry.register({
      projectId,
      name,
      checkoutPath,
      ...(dataDir !== undefined ? { dataDir } : {}),
      ...(typePack !== undefined ? { typePack } : {}),
      ...(defaultRoles !== undefined ? { defaultRoles } : {}),
      ...(lanePolicy !== undefined
        ? {
            lanePolicy: lanePolicy as {
              maxConcurrent?: number;
              labels?: readonly string[];
            },
          }
        : {}),
    });
    if (!result.ok) {
      throw toMcpError(result.error, result.code, result.hint);
    }
    return toToolResult({
      ok: true,
      data: {
        project: projectView(result.project),
        registered: true,
      },
    });
  },
};

export const projectListTool: ToolSpec = {
  name: 'stratix_project_list',
  domain: 'project',
  verb: 'list',
  order: 1.4,
  description: [
    '列出**项目**（Project）清单：每个项目的 id、名字、仓库检出路径、状态。',
    '何时用：派单前确认目标项目 id；查某个仓库有没有被纳管；看项目是否被归档。',
    '何时不用：查项目里正在跑哪些任务 —— 用 stratix_task_list（带 project 过滤）；登记新项目 —— 用 stratix_project_register。',
    '边界：只读。缺省列全部项目（含已归档，status 字段区分）；给 project_id 则只列那一个（不存在 = 空数组，不编造）。' +
    '检出路径是本进程自己登记的（不是用户输入的任意路径）。清单按 project_id 字典序稳定排序。' +
    'tasks 段是**聚合读口**（按项目维度的在办 / 就绪 / 终态计数 + 至多若干条在办摘要）：' +
    '一次调用就能看清「每个项目各自在办多少」—— 两个项目同时派活时，副驾靠这一段分辨。' +
    '读不到聚合面（宿主没接任务库读口）时 tasks 段为 null，**不拿空表冒充「都没有在办」**。',
    '错误：invalid_arguments（project_id 形状非法的参数）/ internal_error（注册表读不出来）。',
  ].join('\n'),
  inputSchema: {
    type: 'object',
    properties: {
      project_id: { type: 'string', description: '可选：只看这一个项目；不给 = 全部项目。' },
      scope_token: SCOPE_TOKEN_ARG_PROPERTY,
    },
    additionalProperties: false,
  },
  errors: ['invalid_arguments', 'internal_error'],
  readOnly: true,
  handler: async (args, host) => {
    const registry = registryOf(host);
    const projectId = optionalString(args, 'project_id');
    const all = registry.list();
    const projects = projectId === undefined ? all : all.filter((item) => item.projectId === projectId);
    // 聚合读口：按项目维度的任务面（读不到就是 null —— 不拿空表冒充「都没有在办」）。
    let projectTasks: readonly ProjectAggregateEntry[] | null = null;
    if (host.taskResults?.aggregate) {
      const snapshot = await host.taskResults.aggregate({ limit: 100 });
      projectTasks = aggregateByProject(snapshot.instances);
    }
    return toToolResult({
      ok: true,
      data: {
        projects: projects.map(projectView),
        total: projects.length,
        total_registered: all.length,
        // 聚合读口（按项目分组）：每个项目一段，计数合并它名下所有实例别名。
        projects_tasks: projectTasks
          ? projectTasks.map((item) => ({
              project_id: item.projectId,
              instance_ids: [...item.instanceIds],
              in_flight: item.inFlight,
              ready: item.ready,
              terminal: item.terminal,
              tasks: item.tasks.map((task) => ({
                task_id: task.taskId,
                character_id: task.characterId,
                status: task.status,
                title: task.title,
              })),
            }))
          : null,
        aggregate_readable: projectTasks !== null,
        // 迁移映射读口（@since task_1797345040499_19）：旧 wsp 前缀 → 项目 id 的一次性映射 ——
        //   「老副本 id 现在算哪个项目」有一份可查的答案（不用猜、也不用问人）。
        legacy_id_map: { ...LEGACY_PROJECT_ID_MAP },
        retired_legacy_ids: ['wsp_demo'],
      },
    });
  },
};

export const projectUpdateTool: ToolSpec = {
  name: 'stratix_project_update',
  domain: 'project',
  verb: 'update',
  order: 1.5,
  description: [
    '更新一个已注册**项目**（Project）的字段：名字、检出路径、数据目录、车道策略、类型包、默认角色。',
    '何时用：项目搬了家（改检出路径）；要调项目内并发上限；改名。',
    '何时不用：登记新项目 —— 用 stratix_project_register；收起项目 —— 用 stratix_project_archive。',
    '边界：只改给了的字段（不给 = 不改）。改检出路径时**重跑注册校验**（新路径必须是 git 仓、不能与其它项目重叠）—— 校验不过零副作用拒收。' +
    '变更追加一条审计（append-only，含变更前后）。',
    '目标定位（@since task_1798582816926_20）：project_id **按注册表原样精确命中** —— 注册表里登记过的 id 就是它自己（`wsp_` 开头的 id 也一样：那可能是显式登记过的项目 id，不是旧实例别名）。' +
    '精确命中不到时才走**显式**迁移映射（`wsp_sandbox` / `wsp_demo` → `stratix`）；两处都没有 ⇒ 报「项目未注册」，**不折到别的项目**（零副作用）。',
    '错误：invalid_arguments（项目未注册 / 字段形状非法 / 检出不是 git 仓 / 路径重叠）/ internal_error（注册表落盘失败）。',
  ].join('\n'),
  inputSchema: {
    type: 'object',
    properties: {
      project_id: { type: 'string', description: '要更新的项目 id。' },
      name: { type: 'string', description: '可选：新名字（非空，≤120 字）。' },
      checkout_path: { type: 'string', description: '可选：新的仓库检出路径（必须是 git 仓；重跑重叠校验）。' },
      data_dir: { type: 'string', description: '可选：新的项目数据目录。' },
      lane_policy: LANE_POLICY_PROPERTY,
      type_pack: { type: 'string', description: '可选：新的类型包名。' },
      default_roles: { type: 'array', items: { type: 'string' }, description: '可选：新的默认角色 id 列表。' },
      scope_token: SCOPE_TOKEN_ARG_PROPERTY,
    },
    required: ['project_id'],
    additionalProperties: false,
  },
  errors: ['invalid_arguments', 'internal_error'],
  readOnly: false,
  handler: (args, host) => {
    const registry = registryOf(host);
    const projectId = requireString(args, 'project_id');
    const name = optionalString(args, 'name');
    const checkoutPath = optionalString(args, 'checkout_path');
    const dataDir = optionalString(args, 'data_dir');
    const typePack = optionalString(args, 'type_pack');
    const defaultRoles = optionalStringArray(args, 'default_roles');
    const lanePolicy = optionalObject(args, 'lane_policy');
    const result = registry.update(projectId, {
      ...(name !== undefined ? { name } : {}),
      ...(checkoutPath !== undefined ? { checkoutPath } : {}),
      ...(dataDir !== undefined ? { dataDir } : {}),
      ...(typePack !== undefined ? { typePack } : {}),
      ...(defaultRoles !== undefined ? { defaultRoles } : {}),
      ...(lanePolicy !== undefined
        ? {
            lanePolicy: lanePolicy as {
              maxConcurrent?: number;
              labels?: readonly string[];
            },
          }
        : {}),
    });
    if (!result.ok) {
      throw toMcpError(result.error, result.code, result.hint);
    }
    return toToolResult({
      ok: true,
      data: { project: projectView(result.project), updated: true },
    });
  },
};

export const projectArchiveTool: ToolSpec = {
  name: 'stratix_project_archive',
  domain: 'project',
  verb: 'archive',
  order: 1.6,
  description: [
    '归档 / 取消归档一个**项目**（Project）。',
    '何时用：项目暂时不用了（收起）；之后要用再取消归档。',
    '何时不用：删项目 —— 本工具不删数据（归档只是收起，任务 / 账本 / 工作区都留着）；改项目字段 —— 用 stratix_project_update。',
    '边界：只切换状态（active ⇄ archived），**绝不**删除检出目录、账本、任务或工作区。' +
    '归档不影响已经在跑的任务。变更追加一条审计。',
    '目标定位（@since task_1798582816926_20）：与 stratix_project_update 同一口径 —— project_id 按注册表**原样精确命中**（`wsp_` 开头也按本名），命中不到才走显式迁移映射；都没有 ⇒ 报「项目未注册」，零副作用。',
    '错误：invalid_arguments（项目未注册 / archived 不是布尔）/ internal_error（注册表落盘失败）。',
  ].join('\n'),
  inputSchema: {
    type: 'object',
    properties: {
      project_id: { type: 'string', description: '要归档的项目 id。' },
      archived: { type: 'boolean', default: true, description: 'true = 归档（缺省）；false = 取消归档。' },
      scope_token: SCOPE_TOKEN_ARG_PROPERTY,
    },
    required: ['project_id'],
    additionalProperties: false,
  },
  errors: ['invalid_arguments', 'internal_error'],
  readOnly: false,
  handler: (args, host) => {
    const registry = registryOf(host);
    const projectId = requireString(args, 'project_id');
    const archived = optionalBoolean(args, 'archived', true);
    const result = registry.archive(projectId, archived);
    if (!result.ok) {
      throw toMcpError(result.error, result.code, result.hint);
    }
    return toToolResult({
      ok: true,
      data: { project: projectView(result.project), archived: result.project.status === 'archived' },
    });
  },
};

/** 项目域四件（注册进 DEFAULT_MCP_TOOLS 用）。 */
export const PROJECT_MCP_TOOLS: readonly ToolSpec[] = [
  projectRegisterTool,
  projectListTool,
  projectUpdateTool,
  projectArchiveTool,
];

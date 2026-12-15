/**
 * 文件职责：**项目注册原语**（`stratix_project_register` / `_list` / `_update` / `_archive`）
 *   的单测（@since task_1797345040499_19 · project-register-r1）。
 *
 * 本文件钉住：
 *   ① 四件工具的注册 / 查询 / 更新 / 归档闭环；
 *   ② 对外字段名用「项目」口径（project_id / checkout_path …），不出现「实例」字样；
 *   ③ 校验不过 ⇒ invalid_arguments / internal_error 的错误码口径；
 *   ④ 宿主没挂注册表端口 ⇒ internal_error（不装作有）；
 *   ⑤ 聚合读口：宿主没有任务库读口 ⇒ projects_tasks = null（不拿空表冒充「都没有在办」）。
 *
 * 禁止事项：工具层零 fs —— 校验口径只有一份（在 app 层 project-registry.ts），
 *   本文件只验「工具层把参数与错误码转对了」，不复制一份校验实现。
 */

import { McpToolError } from '../envelope';
import type { McpHost } from '../types';
import {
  PROJECT_MCP_TOOLS,
  projectArchiveTool,
  projectListTool,
  projectRegisterTool,
  projectUpdateTool,
} from '../tools/project';
import {
  createProjectRegistryService,
  type InspectedCheckout,
  type ProjectRegistration,
  type ProjectRegistryAuditEntry,
  type ProjectRegistrySource,
} from '../../../app/services/project-registry';

interface ProjectView {
  readonly project_id: string;
  readonly name: string;
  readonly checkout_path: string;
  readonly data_dir: string | null;
  readonly lane_policy: { readonly max_concurrent: number | null; readonly labels: readonly string[] | null } | null;
  readonly type_pack: string | null;
  readonly default_roles: readonly string[] | null;
  readonly status: string;
  readonly created_at: string;
  readonly updated_at: string;
}

function memorySource(): ProjectRegistrySource & {
  readonly rows: ProjectRegistration[];
  readonly audits: ProjectRegistryAuditEntry[];
} {
  const rows: ProjectRegistration[] = [];
  const audits: ProjectRegistryAuditEntry[] = [];
  return {
    rows,
    audits,
    load: () => rows,
    save: (projects) => {
      rows.splice(0, rows.length, ...projects);
    },
    audit: (entry) => {
      audits.push(entry);
    },
  };
}

function inspector(gitRepos: readonly string[]): (path: string) => InspectedCheckout {
  return (checkoutPath: string) => ({
    checkoutPath: checkoutPath.replace(/\/+$/, ''),
    branch: 'main',
    isGitRepository: gitRepos.includes(checkoutPath.replace(/\/+$/, '')),
  });
}

function makeHost(
  gitRepos: readonly string[] = ['/repos/alpha', '/repos/lra'],
  overrides: Partial<McpHost> = {},
): McpHost & { readonly source: ReturnType<typeof memorySource> } {
  const source = memorySource();
  const projectRegistry = createProjectRegistryService({
    source,
    inspectCheckout: inspector(gitRepos),
  });
  return {
    source,
    getWorldState: () => ({
      characters: [],
      detectedAgents: [],
      units: [],
      missions: [],
      tasks: [],
    }),
    dispatchCommand: () => undefined,
    projectRegistry,
    ...overrides,
  } as unknown as McpHost & { readonly source: ReturnType<typeof memorySource> };
}

async function callTool(
  tool: { handler: (args: Record<string, unknown>, host: McpHost) => unknown },
  args: Record<string, unknown>,
  host: McpHost,
): Promise<Record<string, unknown>> {
  const result = (await tool.handler(args, host)) as {
    readonly structuredContent: { readonly ok: boolean; readonly data: Record<string, unknown> };
  };
  expect(result.structuredContent.ok).toBe(true);
  return result.structuredContent.data;
}

describe('项目注册原语：MCP 四件', () => {
  it('四件工具都在项目域里、名字与只读属性对得上', () => {
    expect(PROJECT_MCP_TOOLS.map((tool) => tool.name)).toEqual([
      'stratix_project_register',
      'stratix_project_list',
      'stratix_project_update',
      'stratix_project_archive',
    ]);
    expect(PROJECT_MCP_TOOLS.map((tool) => tool.domain)).toEqual(['project', 'project', 'project', 'project']);
    expect(projectListTool.readOnly).toBe(true);
    expect(projectRegisterTool.readOnly).toBe(false);
    expect(projectUpdateTool.readOnly).toBe(false);
    expect(projectArchiveTool.readOnly).toBe(false);
  });

  it('注册 ⇒ 清单里出现这个项目（对外字段用「项目」口径）', async () => {
    const host = makeHost();
    const registered = await callTool(
      projectRegisterTool,
      { project_id: 'alpha', name: '甲项目', checkout_path: '/repos/alpha' },
      host,
    );
    expect(registered.registered).toBe(true);
    const project = registered.project as ProjectView;
    expect(project.project_id).toBe('alpha');
    expect(project.name).toBe('甲项目');
    expect(project.checkout_path).toBe('/repos/alpha');
    expect(project.status).toBe('active');

    const listed = await callTool(projectListTool, {}, host);
    const projects = listed.projects as ProjectView[];
    expect(projects).toHaveLength(1);
    expect(projects[0].project_id).toBe('alpha');
    expect(listed.total).toBe(1);
    expect(listed.total_registered).toBe(1);
  });

  it('注册第二个项目 ⇒ 两个项目都在册（一个服务进程管两个仓库）', async () => {
    const host = makeHost();
    await callTool(
      projectRegisterTool,
      { project_id: 'alpha', name: '甲项目', checkout_path: '/repos/alpha' },
      host,
    );
    await callTool(
      projectRegisterTool,
      { project_id: 'lra', name: '乙项目', checkout_path: '/repos/lra' },
      host,
    );
    const listed = await callTool(projectListTool, {}, host);
    expect((listed.projects as ProjectView[]).map((item) => item.project_id)).toEqual(['alpha', 'lra']);
    expect(listed.total).toBe(2);
  });

  it('清单按 project_id 过滤；查不到的项目给空数组（不编造）', async () => {
    const host = makeHost();
    await callTool(
      projectRegisterTool,
      { project_id: 'alpha', name: '甲项目', checkout_path: '/repos/alpha' },
      host,
    );
    const listed = await callTool(projectListTool, { project_id: 'lra' }, host);
    expect(listed.projects).toEqual([]);
    expect(listed.total).toBe(0);
    expect(listed.total_registered).toBe(1);
  });

  it('迁移映射读口在清单里可查（旧副本 id 现在算哪个项目）', async () => {
    const host = makeHost();
    const listed = await callTool(projectListTool, {}, host);
    expect(listed.legacy_instance_map).toEqual({ wsp_sandbox: 'stratix', wsp_demo: 'stratix' });
    expect(listed.retired_instance_ids).toEqual(['wsp_demo']);
  });

  it('检出不是 git 仓 ⇒ invalid_arguments（零副作用：清单仍是空）', async () => {
    const host = makeHost(['/repos/alpha']);
    await expect(async () =>
      projectRegisterTool.handler(
        { project_id: 'alpha', name: '甲项目', checkout_path: '/repos/not-a-repo' },
        host,
      ),
    ).rejects.toBeInstanceOf(McpToolError);
    const listed = await callTool(projectListTool, {}, host);
    expect(listed.projects).toEqual([]);
  });

  it('检出路径与其它项目重叠 ⇒ invalid_arguments（冲突）', async () => {
    const host = makeHost(['/repos/alpha', '/repos/alpha/sub']);
    await callTool(
      projectRegisterTool,
      { project_id: 'alpha', name: '甲项目', checkout_path: '/repos/alpha' },
      host,
    );
    await expect(async () =>
      projectRegisterTool.handler(
        { project_id: 'beta', name: '乙项目', checkout_path: '/repos/alpha/sub' },
        host,
      ),
    ).rejects.toMatchObject({ code: 'invalid_arguments' });
    const listed = await callTool(projectListTool, {}, host);
    expect(listed.total).toBe(1);
  });

  it('项目 id 形状非法 ⇒ invalid_arguments', async () => {
    const host = makeHost();
    await expect(async () =>
      projectRegisterTool.handler(
        { project_id: 'Bad Id', name: '甲项目', checkout_path: '/repos/alpha' },
        host,
      ),
    ).rejects.toMatchObject({ code: 'invalid_arguments' });
  });

  it('必填参数缺失 ⇒ invalid_arguments', async () => {
    const host = makeHost();
    await expect(async () =>
      projectRegisterTool.handler({ name: '甲项目', checkout_path: '/repos/alpha' }, host),
    ).rejects.toMatchObject({ code: 'invalid_arguments' });
  });

  it('注册表落盘失败 ⇒ internal_error', async () => {
    const host = makeHost();
    const source = host.source;
    (source as { save: unknown }).save = () => {
      throw new Error('磁盘满了');
    };
    await expect(async () =>
      projectRegisterTool.handler(
        { project_id: 'alpha', name: '甲项目', checkout_path: '/repos/alpha' },
        host,
      ),
    ).rejects.toMatchObject({ code: 'internal_error' });
  });

  it('更新：只改给了的字段，改完清单同步', async () => {
    const host = makeHost();
    await callTool(
      projectRegisterTool,
      { project_id: 'alpha', name: '甲项目', checkout_path: '/repos/alpha' },
      host,
    );
    const updated = await callTool(
      projectUpdateTool,
      { project_id: 'alpha', name: '甲项目二号', type_pack: 'lra-types' },
      host,
    );
    expect(updated.updated).toBe(true);
    const project = updated.project as ProjectView;
    expect(project.name).toBe('甲项目二号');
    expect(project.type_pack).toBe('lra-types');
    expect(project.checkout_path).toBe('/repos/alpha');
  });

  it('更新未注册的项目 ⇒ invalid_arguments', async () => {
    const host = makeHost();
    await expect(async () =>
      projectUpdateTool.handler({ project_id: 'ghost', name: 'x' }, host),
    ).rejects.toMatchObject({ code: 'invalid_arguments' });
  });

  it('归档：状态切到 archived，数据留着；再取消归档', async () => {
    const host = makeHost();
    await callTool(
      projectRegisterTool,
      { project_id: 'alpha', name: '甲项目', checkout_path: '/repos/alpha' },
      host,
    );
    const archived = await callTool(projectArchiveTool, { project_id: 'alpha' }, host);
    expect(archived.archived).toBe(true);
    expect((archived.project as ProjectView).status).toBe('archived');
    // 归档的项目仍在清单里（只是收起，不删数据）。
    const listed = await callTool(projectListTool, {}, host);
    expect(listed.total).toBe(1);

    const restored = await callTool(
      projectArchiveTool,
      { project_id: 'alpha', archived: false },
      host,
    );
    expect(restored.archived).toBe(false);
    expect((restored.project as ProjectView).status).toBe('active');
  });

  it('宿主没挂注册表端口 ⇒ internal_error（不装作有）', async () => {
    const host = makeHost();
    const bare = { ...host, projectRegistry: undefined } as unknown as McpHost;
    await expect(async () =>
      projectRegisterTool.handler(
        { project_id: 'alpha', name: '甲项目', checkout_path: '/repos/alpha' },
        bare,
      ),
    ).rejects.toMatchObject({ code: 'internal_error' });
    await expect(projectListTool.handler({}, bare)).rejects.toMatchObject({ code: 'internal_error' });
  });

  it('宿主没有任务库读口 ⇒ projects_tasks 为 null、aggregate_readable=false（不拿空表冒充）', async () => {
    const host = makeHost();
    const listed = await callTool(projectListTool, {}, host);
    expect(listed.projects_tasks).toBeNull();
    expect(listed.aggregate_readable).toBe(false);
  });

  it('宿主接了聚合读口 ⇒ 按项目分组给出在办 / 就绪 / 终态计数', async () => {
    const host = makeHost();
    const withAggregate = {
      ...host,
      taskResults: {
        aggregate: async () => ({
          instances: [
            {
              instanceId: 'wsp_sandbox',
              title: '沙盒',
              inFlight: 1,
              ready: 2,
              terminal: 3,
              tasks: [
                {
                  taskId: 't-1',
                  characterId: 'ch-a',
                  status: 'running',
                  missionId: null,
                  title: '在办一条',
                  createdAt: 10,
                  startedAt: 10,
                  endedAt: null,
                },
              ],
            },
            {
              instanceId: 'lra',
              title: '乙项目',
              inFlight: 4,
              ready: 0,
              terminal: 0,
              tasks: [],
            },
          ],
          totals: { instances: 2, inFlight: 5, ready: 2, terminal: 3 },
        }),
      },
    } as unknown as McpHost;
    const listed = await callTool(projectListTool, {}, withAggregate);
    expect(listed.aggregate_readable).toBe(true);
    const grouped = listed.projects_tasks as ReadonlyArray<{
      project_id: string;
      instance_ids: readonly string[];
      in_flight: number;
      ready: number;
      terminal: number;
      tasks: readonly { task_id: string }[];
    }>;
    expect(grouped.map((item) => item.project_id)).toEqual(['lra', 'stratix']);
    const stratix = grouped.find((item) => item.project_id === 'stratix');
    expect(stratix?.instance_ids).toEqual(['wsp_sandbox']);
    expect(stratix?.in_flight).toBe(1);
    expect(stratix?.tasks).toHaveLength(1);
  });
});

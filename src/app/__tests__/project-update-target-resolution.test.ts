/**
 * 测试：**项目注册表的目标定位**（@since task_1798582816926_20 · 断点①）。
 *
 * 事故形态（2026-12-30 06:17）：`stratix_project_update {project_id:"wsp_world"}`
 * 实际改写了宿主项目 `stratix`（name / default_roles 被误写，事后手工回滚）。
 * 根因 = 目标定位把「项目 id」当「旧实例 id」归一（`wsp_` 前缀通配）。
 *
 * 覆盖：
 *   ① 显式登记过的 `wsp_` 项目 ⇒ update / archive **按本名命中它自己**（宿主项目一字不动）；
 *   ② 不存在的 id ⇒ not_found + **零副作用**（不折到宿主项目）；
 *   ③ `LEGACY_PROJECT_ID_MAP` 的**显式**映射口径不变（`wsp_sandbox` / `wsp_demo` → `stratix`）；
 *   ④ **读口**（`get`）刻意保持迁移期口径不变（SPEC：读口行为逐字不变）。
 */

import {
  createProjectRegistryService,
  type InspectedCheckout,
  type ProjectRegistration,
  type ProjectRegistryAuditEntry,
  type ProjectRegistrySource,
} from '../services/project-registry';

import { McpToolError } from '../../stratix-gateway/mcp/envelope';
import { projectArchiveTool, projectUpdateTool } from '../../stratix-gateway/mcp/tools/project';
import type { McpHost } from '../../stratix-gateway/mcp/types';

/** 内存态的注册表源（落盘实现另有 node 版单测）。 */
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
    save: (projects: readonly ProjectRegistration[]) => {
      rows.splice(0, rows.length, ...projects);
    },
    audit: (entry: ProjectRegistryAuditEntry) => {
      audits.push(entry);
    },
  };
}

/** 勘察桩：任何路径都当 git 仓（登记校验不是本单的考题）。 */
const inspector = (checkoutPath: string): InspectedCheckout => ({
  checkoutPath,
  branch: 'main',
  isGitRepository: true,
});

/** 造一份「宿主项目 + 一个显式登记过的 wsp_ 项目」的注册表。 */
function registryWithWorld() {
  const source = memorySource();
  const service = createProjectRegistryService({ source, inspectCheckout: inspector });
  service.register({ projectId: 'stratix', name: 'Stratix 宿主', checkoutPath: '/repos/stratix' });
  service.register({ projectId: 'wsp_world', name: '世界项目', checkoutPath: '/repos/world' });
  return { source, service };
}

/** 造一份注册表，并把「默认角色物化」口换成记录器（钉住物化落在哪个项目名下）。 */
function registryWithMaterializerSpy() {
  const source = memorySource();
  const materialized: Array<{ projectId: string; roles: readonly string[] }> = [];
  const service = createProjectRegistryService({
    source,
    inspectCheckout: inspector,
    materializeRoles: (projectId, roles) => {
      materialized.push({ projectId, roles: [...roles] });
    },
  });
  service.register({ projectId: 'stratix', name: 'Stratix 宿主', checkoutPath: '/repos/stratix' });
  service.register({ projectId: 'wsp_world', name: '世界项目', checkoutPath: '/repos/world' });
  return { source, service, materialized };
}

describe('项目注册表的目标定位（断点①：update 静默错靶）', () => {
  it('update 一个显式登记过的 wsp_ 项目 ⇒ 改的是它自己，宿主项目一字不动', () => {
    const { source, service } = registryWithWorld();

    const result = service.update('wsp_world', { name: '世界项目（改名）' });

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error('不该失败');
    expect(result.project.projectId).toBe('wsp_world');
    expect(result.project.name).toBe('世界项目（改名）');
    // 宿主项目原样（事故形态的核心断言：name / default_roles 一个字节都不许被误写）。
    const host = source.rows.find((item) => item.projectId === 'stratix');
    expect(host?.name).toBe('Stratix 宿主');
    expect(host?.defaultRoles ?? null).toBeNull();
  });

  it('update 一个**没登记过**的 wsp_ id ⇒ not_found + 零副作用（不折到宿主项目）', () => {
    const { source, service } = registryWithWorld();
    const before = JSON.stringify(source.rows);

    const result = service.update('wsp_never_registered', { name: '不该落地的名字' });

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('不该成功');
    expect(result.code).toBe('not_found');
    // 零副作用：注册表一个字节都没变（连宿主项目都没被碰到）。
    expect(JSON.stringify(source.rows)).toBe(before);
  });

  it('update 旧别名 wsp_sandbox ⇒ 仍归宿主项目 stratix（显式迁移映射口径不变）', () => {
    const { source, service } = registryWithWorld();

    const result = service.update('wsp_sandbox', { name: '宿主改名' });

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error('不该失败');
    expect(result.project.projectId).toBe('stratix');
    expect(source.rows.find((item) => item.projectId === 'stratix')?.name).toBe('宿主改名');
    // wsp_world 不受影响（别名只命中显式映射的那一条）。
    expect(source.rows.find((item) => item.projectId === 'wsp_world')?.name).toBe('世界项目');
  });

  it('archive 同样按本名命中（收 wsp_world 不误收宿主项目）', () => {
    const { source, service } = registryWithWorld();

    const result = service.archive('wsp_world', true);

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error('不该失败');
    expect(result.project.projectId).toBe('wsp_world');
    expect(result.project.status).toBe('archived');
    expect(source.rows.find((item) => item.projectId === 'stratix')?.status).toBe('active');
  });

  it('update 改 default_roles ⇒ 角色物化落在**该项目名下**（配套项：闭环真的通了）', () => {
    const { service, materialized } = registryWithMaterializerSpy();

    const result = service.update('wsp_world', { defaultRoles: ['scout'] });

    expect(result.ok).toBe(true);
    // 物化口拿到的 projectId = 命中到的那条自己（不是被通配折走的宿主项目）。
    expect(materialized).toEqual([{ projectId: 'wsp_world', roles: ['scout'] }]);
  });

  it('get 是**读口** ⇒ 迁移期口径逐字不变（未知 wsp_ 仍折到宿主项目）', () => {
    const { service } = registryWithWorld();
    // 读口语义 = 「这个旧实例 id 算哪个项目」⇒ 迁移映射口径（含 wsp_ 前缀通配）不动。
    // 写口（update / archive）已换成两把尺，读口**刻意**保持原样（SPEC：读口行为不变）。
    expect(service.get('wsp_never_registered')?.projectId).toBe('stratix');
    // 旧别名仍走显式映射。
    expect(service.get('wsp_sandbox')?.projectId).toBe('stratix');
    // 显式登记过的项目在读口仍按迁移映射折到宿主项目（读口径不变；写口才是本单的修复面）。
    expect(service.get('wsp_world')?.projectId).toBe('stratix');
  });
});

describe('MCP 工具面：stratix_project_update 的目标定位', () => {
  it('project_id="wsp_world" ⇒ 回执里的 project_id 是 wsp_world（不是 stratix）', async () => {
    const { source, service } = registryWithWorld();
    const host = { projectRegistry: service } as unknown as McpHost;

    const result = await projectUpdateTool.handler(
      { project_id: 'wsp_world', name: '世界项目（工具改的名）' },
      host,
    );
    const envelope = result.structuredContent as {
      ok: boolean;
      data: { project: { project_id: string; name: string }; updated: boolean };
    };

    expect(envelope.ok).toBe(true);
    expect(envelope.data.updated).toBe(true);
    expect(envelope.data.project.project_id).toBe('wsp_world');
    expect(envelope.data.project.name).toBe('世界项目（工具改的名）');
    // 宿主项目原样（事故形态在工具面上的正面断言）。
    expect(source.rows.find((item) => item.projectId === 'stratix')?.name).toBe('Stratix 宿主');
  });

  it('project_id 指向没登记过的 id ⇒ invalid_arguments（零副作用，不改宿主项目）', async () => {
    const { source, service } = registryWithWorld();
    const before = JSON.stringify(source.rows);
    const host = { projectRegistry: service } as unknown as McpHost;

    // 工具 handler 是**同步**函数（抛错发生在求值那一刻，不是返回的 promise 被拒）⇒ 用 thunk 包住。
    let error: unknown;
    try {
      projectUpdateTool.handler({ project_id: 'wsp_never_registered', name: '不该落地的名字' }, host);
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(McpToolError);
    expect(JSON.stringify(source.rows)).toBe(before);
  });

  it('archive 工具面同样按本名命中', async () => {
    const { source, service } = registryWithWorld();
    const host = { projectRegistry: service } as unknown as McpHost;

    const result = await projectArchiveTool.handler({ project_id: 'wsp_world' }, host);
    const envelope = result.structuredContent as {
      ok: boolean;
      data: { project: { project_id: string; status: string } };
    };

    expect(envelope.ok).toBe(true);
    expect(envelope.data.project.project_id).toBe('wsp_world');
    expect(envelope.data.project.status).toBe('archived');
    expect(source.rows.find((item) => item.projectId === 'stratix')?.status).toBe('active');
  });
});

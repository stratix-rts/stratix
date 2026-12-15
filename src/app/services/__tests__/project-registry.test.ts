/**
 * 测试：**项目注册表**（@since task_1797345040499_19 · project-register-r1）。
 *
 * 覆盖：注册校验（检出不是 git 仓 / 路径与其它项目重叠 / id 形状 / 名字）、
 *  零副作用拒收（校验不过不写注册表不写审计）、更新 / 归档的状态迁移、
 *  兼容别名层同步失败时的整体回滚、审计追加。
 */

import {
  createProjectRegistryService,
  type InspectedCheckout,
  type ProjectRegistration,
  type ProjectRegistryAuditEntry,
  type ProjectRegistrySource,
} from '../project-registry';

/** 内存态的注册表源（落盘实现另有 node 版单测）。 */
function memorySource(): ProjectRegistrySource & {
  readonly rows: ProjectRegistration[];
  readonly audits: ProjectRegistryAuditEntry[];
  failSave: boolean;
} {
  const rows: ProjectRegistration[] = [];
  const audits: ProjectRegistryAuditEntry[] = [];
  const state = {
    rows,
    audits,
    failSave: false,
    load: () => rows,
    save: (projects: readonly ProjectRegistration[]) => {
      if (state.failSave) throw new Error('磁盘满了');
      rows.splice(0, rows.length, ...projects);
    },
    audit: (entry: ProjectRegistryAuditEntry) => {
      audits.push(entry);
    },
  };
  return state;
}

/** 勘察桩：把路径映射成「是否 git 仓」。 */
function inspector(gitRepos: readonly string[]): (path: string) => InspectedCheckout {
  return (checkoutPath: string) => ({
    checkoutPath: checkoutPath.replace(/\/+$/, ''),
    branch: 'main',
    isGitRepository: gitRepos.includes(checkoutPath.replace(/\/+$/, '')),
  });
}

describe('项目注册表', () => {
  it('注册一个项目：写进注册表 + 追加一条审计', () => {
    const source = memorySource();
    const service = createProjectRegistryService({
      source,
      inspectCheckout: inspector(['/repos/alpha']),
    });
    const result = service.register({
      projectId: 'alpha',
      name: '甲项目',
      checkoutPath: '/repos/alpha',
    });
    expect(result.ok).toBe(true);
    expect(source.rows).toHaveLength(1);
    expect(source.rows[0]).toMatchObject({ projectId: 'alpha', name: '甲项目', status: 'active' });
    expect(source.audits).toHaveLength(1);
    expect(source.audits[0]).toMatchObject({ action: 'register', projectId: 'alpha' });
  });

  it('检出不是 git 仓 ⇒ 零副作用拒收（不写注册表、不写审计）', () => {
    const source = memorySource();
    const service = createProjectRegistryService({
      source,
      inspectCheckout: inspector([]),
    });
    const result = service.register({
      projectId: 'alpha',
      name: '甲项目',
      checkoutPath: '/repos/not-a-repo',
    });
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('不该成功');
    expect(result.code).toBe('not_git_repository');
    expect(source.rows).toHaveLength(0);
    expect(source.audits).toHaveLength(0);
  });

  it('检出路径与其它项目重叠 ⇒ 冲突拒收（零副作用）', () => {
    const source = memorySource();
    const service = createProjectRegistryService({
      source,
      inspectCheckout: inspector(['/repos/alpha', '/repos/alpha/sub']),
    });
    expect(service.register({ projectId: 'alpha', name: '甲', checkoutPath: '/repos/alpha' }).ok).toBe(true);
    const second = service.register({ projectId: 'beta', name: '乙', checkoutPath: '/repos/alpha/sub' });
    expect(second.ok).toBe(false);
    if (second.ok) throw new Error('不该成功');
    expect(second.code).toBe('conflict');
    expect(source.rows).toHaveLength(1);
  });

  it('字符串前缀不算重叠（/repos/abc 与 /repos/ab 是两棵树）', () => {
    const source = memorySource();
    const service = createProjectRegistryService({
      source,
      inspectCheckout: inspector(['/repos/ab', '/repos/abc']),
    });
    expect(service.register({ projectId: 'ab', name: '甲', checkoutPath: '/repos/ab' }).ok).toBe(true);
    expect(service.register({ projectId: 'abc', name: '乙', checkoutPath: '/repos/abc' }).ok).toBe(true);
    expect(source.rows).toHaveLength(2);
  });

  it('项目 id 形状非法 ⇒ invalid_arguments（零副作用）', () => {
    const source = memorySource();
    const service = createProjectRegistryService({
      source,
      inspectCheckout: inspector(['/repos/alpha']),
    });
    for (const projectId of ['', 'Alpha', '_abc', 'a'.repeat(65), '有中文']) {
      const result = service.register({ projectId, name: '甲', checkoutPath: '/repos/alpha' });
      expect(result.ok).toBe(false);
      if (result.ok) throw new Error('不该成功');
      expect(result.code).toBe('invalid_arguments');
    }
    expect(source.rows).toHaveLength(0);
  });

  it('名字为空 ⇒ 拒收（零副作用）', () => {
    const source = memorySource();
    const service = createProjectRegistryService({
      source,
      inspectCheckout: inspector(['/repos/alpha']),
    });
    const result = service.register({ projectId: 'alpha', name: '   ', checkoutPath: '/repos/alpha' });
    expect(result.ok).toBe(false);
    expect(source.rows).toHaveLength(0);
  });

  it('同一项目 id 重复注册 ⇒ 冲突（不是覆盖）', () => {
    const source = memorySource();
    const service = createProjectRegistryService({
      source,
      inspectCheckout: inspector(['/repos/alpha']),
    });
    service.register({ projectId: 'alpha', name: '甲', checkoutPath: '/repos/alpha' });
    const again = service.register({ projectId: 'alpha', name: '甲二号', checkoutPath: '/repos/alpha' });
    expect(again.ok).toBe(false);
    if (again.ok) throw new Error('不该成功');
    expect(again.code).toBe('conflict');
    expect(source.rows).toHaveLength(1);
  });

  it('更新：只改给了的字段；改检出路径时重跑重叠校验', () => {
    const source = memorySource();
    const service = createProjectRegistryService({
      source,
      inspectCheckout: inspector(['/repos/alpha', '/repos/beta', '/repos/alpha/sub']),
    });
    service.register({ projectId: 'alpha', name: '甲', checkoutPath: '/repos/alpha' });
    service.register({ projectId: 'beta', name: '乙', checkoutPath: '/repos/beta' });

    const renamed = service.update('alpha', { name: '甲二号' });
    expect(renamed.ok).toBe(true);
    if (!renamed.ok) throw new Error('不该失败');
    expect(renamed.project.name).toBe('甲二号');
    expect(renamed.project.checkoutPath).toBe('/repos/alpha');

    const conflict = service.update('alpha', { checkoutPath: '/repos/beta' });
    expect(conflict.ok).toBe(false);
    if (conflict.ok) throw new Error('不该成功');
    expect(conflict.code).toBe('conflict');
    // 拒收后原值不变（零副作用）。
    expect(source.rows.find((row) => row.projectId === 'alpha')?.checkoutPath).toBe('/repos/alpha');
  });

  it('更新不存在的项目 ⇒ not_found', () => {
    const source = memorySource();
    const service = createProjectRegistryService({ source, inspectCheckout: inspector([]) });
    const result = service.update('ghost', { name: 'x' });
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('不该成功');
    expect(result.code).toBe('not_found');
  });

  it('归档 / 取消归档：只切状态，数据不动', () => {
    const source = memorySource();
    const service = createProjectRegistryService({
      source,
      inspectCheckout: inspector(['/repos/alpha']),
    });
    service.register({ projectId: 'alpha', name: '甲', checkoutPath: '/repos/alpha' });
    const archived = service.archive('alpha', true);
    expect(archived.ok).toBe(true);
    if (!archived.ok) throw new Error('不该失败');
    expect(archived.project.status).toBe('archived');
    const restored = service.archive('alpha', false);
    expect(restored.ok).toBe(true);
    if (!restored.ok) throw new Error('不该失败');
    expect(restored.project.status).toBe('active');
    expect(source.rows).toHaveLength(1);
  });

  it('兼容别名层同步失败 ⇒ 整个登记回滚（注册表写回旧内容）', () => {
    const source = memorySource();
    const service = createProjectRegistryService({
      source,
      inspectCheckout: inspector(['/repos/alpha']),
      mirror: {
        syncProject: () => {
          throw new Error('实例清单不可写');
        },
      },
    });
    const result = service.register({ projectId: 'alpha', name: '甲', checkoutPath: '/repos/alpha' });
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('不该成功');
    expect(result.code).toBe('persistence');
    expect(source.rows).toHaveLength(0);
    expect(source.audits).toHaveLength(0);
  });

  it('默认角色物化失败 ⇒ 整个登记回滚', () => {
    const source = memorySource();
    const service = createProjectRegistryService({
      source,
      inspectCheckout: inspector(['/repos/alpha']),
      materializeRoles: () => {
        throw new Error('库不可写');
      },
    });
    const result = service.register({
      projectId: 'alpha',
      name: '甲',
      checkoutPath: '/repos/alpha',
      defaultRoles: ['worker'],
    });
    expect(result.ok).toBe(false);
    expect(source.rows).toHaveLength(0);
  });

  it('默认角色物化成功时被调用一次（拿到项目 id + 角色清单）', () => {
    const source = memorySource();
    const calls: Array<[string, readonly string[]]> = [];
    const service = createProjectRegistryService({
      source,
      inspectCheckout: inspector(['/repos/alpha']),
      materializeRoles: (projectId, roles) => {
        calls.push([projectId, roles]);
      },
    });
    service.register({
      projectId: 'alpha',
      name: '甲',
      checkoutPath: '/repos/alpha',
      defaultRoles: ['worker', 'reviewer'],
    });
    expect(calls).toEqual([['alpha', ['worker', 'reviewer']]]);
  });

  it('读口：get 按规范项目 id 取；list 按 id 字典序稳定排序', () => {
    const source = memorySource();
    const service = createProjectRegistryService({
      source,
      inspectCheckout: inspector(['/repos/a', '/repos/b', '/repos/c']),
    });
    service.register({ projectId: 'c', name: '丙', checkoutPath: '/repos/c' });
    service.register({ projectId: 'a', name: '甲', checkoutPath: '/repos/a' });
    service.register({ projectId: 'b', name: '乙', checkoutPath: '/repos/b' });
    expect(service.list().map((item) => item.projectId)).toEqual(['a', 'b', 'c']);
    expect(service.get('a')?.name).toBe('甲');
    expect(service.get('nope')).toBeUndefined();
  });

  it('注册表落盘失败 ⇒ persistence 错误，内存态不变', () => {
    const source = memorySource();
    const service = createProjectRegistryService({
      source,
      inspectCheckout: inspector(['/repos/alpha']),
    });
    source.failSave = true;
    const result = service.register({ projectId: 'alpha', name: '甲', checkoutPath: '/repos/alpha' });
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('不该成功');
    expect(result.code).toBe('persistence');
    expect(source.rows).toHaveLength(0);
  });
});

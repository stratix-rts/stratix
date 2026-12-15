/**
 * 测试：**项目维度的数据分域路径解析**（@since task_1797345040499_19 · project-register-r1）。
 *
 * 覆盖：旧 wsp 前缀 → 项目 id 的一次性映射（迁移映射读口）、项目 id ⇄ 实例 id
 *  互转（兼容别名层）、各分域路径的落点、以及「路径重叠」的判定口径。
 */

import path from 'path';

import {
  DEFAULT_PROJECT_ID,
  LEGACY_PROJECT_ID_MAP,
  LEGACY_PROJECT_INSTANCE_MAP,
  canonicalInstanceId,
  canonicalProjectId,
  pathsOverlap,
  projectArtifactsDir,
  projectDataDir,
  projectDirName,
  projectIdWasRenamed,
  projectLedgerDir,
  projectRegistryAuditFile,
  projectRegistryFile,
  projectWorkspacesDir,
} from '../project-data-paths';

describe('项目 id 规范化（旧 wsp 前缀迁移映射）', () => {
  it('旧默认沙盒 id 迁到项目 stratix', () => {
    expect(canonicalProjectId('wsp_sandbox')).toBe('stratix');
    expect(canonicalProjectId('wsp_demo')).toBe('stratix');
  });

  it('未登记的 wsp_* 动态副本 id 也归到 stratix（不留独立分域）', () => {
    expect(canonicalProjectId('wsp_9f3a2b')).toBe(DEFAULT_PROJECT_ID);
  });

  it('已是项目 id 的 id 逐字不变（不改名）', () => {
    expect(canonicalProjectId('lra')).toBe('lra');
    expect(canonicalProjectId('alpha-beta')).toBe('alpha-beta');
  });

  it('空 / 缺省 ⇒ 默认项目', () => {
    expect(canonicalProjectId('')).toBe(DEFAULT_PROJECT_ID);
    expect(canonicalProjectId('   ')).toBe(DEFAULT_PROJECT_ID);
    expect(canonicalProjectId(null)).toBe(DEFAULT_PROJECT_ID);
    expect(canonicalProjectId(undefined)).toBe(DEFAULT_PROJECT_ID);
  });

  it('映射表是只读冻结的（防运行时被改）', () => {
    expect(Object.isFrozen(LEGACY_PROJECT_ID_MAP)).toBe(true);
    expect(LEGACY_PROJECT_ID_MAP.wsp_sandbox).toBe('stratix');
    expect(LEGACY_PROJECT_ID_MAP.wsp_demo).toBe('stratix');
  });

  it('改名与否可判（供审计与迁移读口用）', () => {
    expect(projectIdWasRenamed('wsp_sandbox')).toBe(true);
    expect(projectIdWasRenamed('lra')).toBe(false);
    expect(projectIdWasRenamed(null)).toBe(false);
  });
});

describe('项目 id ⇄ 实例 id（兼容别名层）', () => {
  it('迁移期默认项目仍以旧实例 id 归属库里的行', () => {
    expect(canonicalInstanceId('stratix')).toBe('wsp_sandbox');
    expect(LEGACY_PROJECT_INSTANCE_MAP.stratix).toBe('wsp_sandbox');
  });

  it('新登记的项目：项目 id 就是它的实例 id', () => {
    expect(canonicalInstanceId('lra')).toBe('lra');
  });

  it('空 / 缺省 ⇒ 旧默认实例 id', () => {
    expect(canonicalInstanceId('')).toBe('wsp_sandbox');
    expect(canonicalInstanceId(null)).toBe('wsp_sandbox');
  });
});

describe('项目分域路径', () => {
  const dataDir = '/data/root';

  it('项目数据根 / 账本分域 / 工作区 / 产物各落在自己的域里', () => {
    expect(projectDataDir(dataDir, 'lra')).toBe(path.join(dataDir, 'projects', 'lra'));
    expect(projectLedgerDir(dataDir, 'lra')).toBe(path.join(dataDir, 'ledger', 'projects', 'lra'));
    expect(projectWorkspacesDir(dataDir, 'lra')).toBe(path.join(dataDir, 'projects', 'lra', 'task-workspaces'));
    expect(projectArtifactsDir(dataDir, 'lra')).toBe(path.join(dataDir, 'projects', 'lra', 'task-artifacts'));
  });

  it('不同项目的数据根互不嵌套（分域隔离的形状前提）', () => {
    const alpha = projectDataDir(dataDir, 'alpha');
    const beta = projectDataDir(dataDir, 'beta');
    expect(alpha).not.toBe(beta);
    expect(pathsOverlap(alpha, beta)).toBe(false);
    expect(pathsOverlap(alpha, path.join(alpha, 'task-workspaces'))).toBe(true);
  });

  it('工作区路径的父目录名保持 task-workspaces（禁改目录的推导口径）', () => {
    const root = projectWorkspacesDir(dataDir, 'lra');
    expect(path.basename(root)).toBe('task-workspaces');
    expect(path.basename(path.dirname(root))).toBe('lra');
  });

  it('注册表与审计账本在全局数据根（不分域）', () => {
    expect(projectRegistryFile(dataDir)).toBe(path.join(dataDir, 'project-registry.json'));
    expect(projectRegistryAuditFile(dataDir)).toBe(path.join(dataDir, 'project-registry-audit.jsonl'));
  });

  it('目录名消毒：非法字符替掉，`.`/`..` 不许逃逸', () => {
    expect(projectDirName('lra')).toBe('lra');
    expect(projectDirName('..')).toBe('_');
    expect(projectDirName('.')).toBe('_');
    expect(projectDirName('a/b')).toBe('a_b');
    expect(projectDirName('')).toBe(DEFAULT_PROJECT_ID);
  });
});

describe('路径重叠判定', () => {
  it('互为子目录 ⇒ 重叠', () => {
    expect(pathsOverlap('/a/b', '/a/b')).toBe(true);
    expect(pathsOverlap('/a/b', '/a/b/c')).toBe(true);
    expect(pathsOverlap('/a/b/c', '/a/b')).toBe(true);
  });

  it('字符串前缀但不同路径段 ⇒ 不重叠', () => {
    expect(pathsOverlap('/a/b', '/a/bc')).toBe(false);
    expect(pathsOverlap('/repos/alpha', '/repos/alpha2')).toBe(false);
  });

  it('完全不同的两棵树 ⇒ 不重叠', () => {
    expect(pathsOverlap('/a', '/b')).toBe(false);
  });
});

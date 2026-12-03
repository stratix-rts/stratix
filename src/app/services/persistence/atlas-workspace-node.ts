/** Node 侧 Atlas 目录勘察与 workspaces.json 持久化（task_171）。 */

import { execFileSync } from 'child_process';
import { createHash, randomUUID } from 'crypto';
import fs from 'fs';
import path from 'path';

import { MAX_PROJECT_INSTANCES, type ProjectInstanceView, type ProjectStatus } from '../../../core/types';
import type { AtlasInspectedDirectory } from '../atlas-instance-service';

const PROJECT_STATUSES: readonly ProjectStatus[] = ['active', 'idle', 'archived', 'missing'];

function localProjectId(realPath: string): string {
  return `spx_local_${createHash('sha256').update(realPath).digest('hex').slice(0, 16)}`;
}

function gitBranch(cwd: string): string | null {
  try {
    const branch = execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], {
      cwd,
      encoding: 'utf8',
      timeout: 1000,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    return branch && branch !== 'HEAD' ? branch : null;
  } catch {
    return null;
  }
}

/** 任意本机目录都可注册；有 .stratix/project.json 时采用其中的项目身份与名字。 */
export function inspectAtlasDirectory(inputPath: string): AtlasInspectedDirectory {
  const realPath = fs.realpathSync(path.resolve(inputPath));
  if (!fs.statSync(realPath).isDirectory()) throw new Error('所选路径不是目录');
  let projectId = localProjectId(realPath);
  let title = path.basename(realPath) || realPath;
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(realPath, '.stratix', 'project.json'), 'utf8')) as {
      id?: unknown;
      name?: unknown;
    };
    if (typeof raw.id === 'string' && raw.id.trim()) projectId = raw.id.trim();
    if (typeof raw.name === 'string' && raw.name.trim()) title = raw.name.trim();
  } catch {
    // 没有契约或契约不可读时仍允许注册普通目录；身份回落不编造契约内容。
  }
  return { path: realPath, projectId, title, branch: gitBranch(realPath) };
}

export function createAtlasInstanceId(_path: string): string {
  return `wsp_${randomUUID()}`;
}

/** 路由只读项目契约里的描述；缺失/坏档都按空描述，不用路径或分支编造语义。 */
export function readAtlasProjectDescription(instance: ProjectInstanceView): string {
  try {
    const raw = JSON.parse(fs.readFileSync(
      path.join(instance.path, '.stratix', 'project.json'),
      'utf8',
    )) as { description?: unknown };
    return typeof raw.description === 'string' ? raw.description.trim() : '';
  } catch {
    return '';
  }
}

export interface AtlasWorkspaceStore {
  load(): readonly ProjectInstanceView[];
  save(views: readonly ProjectInstanceView[]): void;
}

function isProjectInstanceView(value: unknown): value is ProjectInstanceView {
  if (!value || typeof value !== 'object') return false;
  const view = value as Partial<ProjectInstanceView>;
  return typeof view.instanceId === 'string' && view.instanceId.length > 0
    && typeof view.projectId === 'string' && view.projectId.length > 0
    && typeof view.path === 'string' && path.isAbsolute(view.path)
    && typeof view.title === 'string'
    && typeof view.lastOpenedAt === 'number' && Number.isFinite(view.lastOpenedAt)
    && typeof view.pinned === 'boolean'
    && typeof view.archived === 'boolean'
    && typeof view.status === 'string' && PROJECT_STATUSES.includes(view.status as ProjectStatus);
}

/**
 * 注册表落盘采用临时文件 + rename，避免中途退出留下半份 JSON。保存的仅是注册元数据，
 * 不复制、不删除项目目录或任何业务实体。
 */
export function createNodeAtlasWorkspaceStore(filePath: string): AtlasWorkspaceStore {
  return {
    load(): readonly ProjectInstanceView[] {
      if (!fs.existsSync(filePath)) return [];
      try {
        const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as { instances?: unknown };
        if (!Array.isArray(parsed.instances)) return [];
        return parsed.instances.filter(isProjectInstanceView).slice(0, MAX_PROJECT_INSTANCES);
      } catch (error) {
        console.warn('[Atlas] workspaces.json 读取失败，按空注册表降级', error);
        return [];
      }
    },
    save(views: readonly ProjectInstanceView[]): void {
      const directory = path.dirname(filePath);
      fs.mkdirSync(directory, { recursive: true });
      const temporary = `${filePath}.${process.pid}.${randomUUID()}.tmp`;
      const payload = `${JSON.stringify({ version: 1, instances: views.slice(0, MAX_PROJECT_INSTANCES) }, null, 2)}\n`;
      try {
        fs.writeFileSync(temporary, payload, { encoding: 'utf8', flag: 'wx' });
        fs.renameSync(temporary, filePath);
      } finally {
        if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
      }
    },
  };
}

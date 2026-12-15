/**
 * 文件职责：**项目注册表的 Node 落盘实现**（@since task_1797345040499_19，
 * project-register-r1）—— `project-registry.ts` 的端口实现。
 *
 * 落盘形状：
 *   `<dataDir>/project-registry.json`          注册表（原子写：tmp + rename）
 *   `<dataDir>/project-registry-audit.jsonl`   变更审计（append-only，一行一条）
 *
 * why 注册表放**全局数据根**而不是项目分域里：它是「有哪些项目」的那本账 ——
 *   放分域里就成了「谁管这本账」的循环依赖。
 *
 * why 原子写（tmp + rename）：注册表是服务启动时读的唯一权威 ——
 *   半截 JSON 会让开机直接读不出项目 ⇒ 全盘失联。rename 在同一文件系统内是原子的。
 *
 * why 审计 append-only：变更历史不可改写（同既有审计纪律：只追加，失败只告警）。
 *
 * @since task_1797345040499_19（project-register-r1）
 */

import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';

import {
  projectRegistryAuditFile,
  projectRegistryFile,
} from './project-data-paths';
import type {
  InspectedCheckout,
  ProjectRegistration,
  ProjectRegistryAuditEntry,
  ProjectRegistrySource,
} from './project-registry';

/** 注册表文件的形状版本（升级时按版本迁移，不猜）。 */
export const PROJECT_REGISTRY_FILE_VERSION = 1;

/** git 勘察的超时（秒）—— 挂死的 git 不能拖住 MCP 调用。 */
const GIT_TIMEOUT_SECONDS = 10;

interface ProjectRegistryFileShape {
  version: number;
  projects: ProjectRegistration[];
}

/** 挑出登记里真正要的字段（读回时不做业务判定，只做形状过滤）。 */
function normalizeRegistration(raw: unknown): ProjectRegistration | null {
  if (!raw || typeof raw !== 'object') return null;
  const item = raw as Partial<ProjectRegistration>;
  if (typeof item.projectId !== 'string' || item.projectId.length === 0) return null;
  if (typeof item.checkoutPath !== 'string' || item.checkoutPath.length === 0) return null;
  return {
    projectId: item.projectId,
    name: typeof item.name === 'string' ? item.name : item.projectId,
    checkoutPath: item.checkoutPath,
    ...(typeof item.dataDir === 'string' ? { dataDir: item.dataDir } : {}),
    ...(item.lanePolicy && typeof item.lanePolicy === 'object'
      ? { lanePolicy: item.lanePolicy }
      : {}),
    ...(typeof item.typePack === 'string' ? { typePack: item.typePack } : {}),
    ...(Array.isArray(item.defaultRoles)
      ? { defaultRoles: item.defaultRoles.filter((role): role is string => typeof role === 'string') }
      : {}),
    status: item.status === 'archived' ? 'archived' : 'active',
    createdAt: typeof item.createdAt === 'string' ? item.createdAt : new Date(0).toISOString(),
    updatedAt: typeof item.updatedAt === 'string' ? item.updatedAt : new Date(0).toISOString(),
  };
}

/**
 * 造注册表的 Node 落盘实现。
 *
 * @param dataDir 数据目录（全局）。
 * @param logger 日志口（缺省静默）。
 * @returns 注册表读口（load / save / audit）。
 */
export function createNodeProjectRegistrySource(
  dataDir: string,
  logger: (line: string) => void = (): void => undefined,
): ProjectRegistrySource {
  const file = projectRegistryFile(dataDir);
  const auditFile = projectRegistryAuditFile(dataDir);

  return {
    load(): readonly ProjectRegistration[] {
      let text: string;
      try {
        text = fs.readFileSync(file, 'utf8');
      } catch {
        // 文件不存在 = 空表（首次启动的正常路径，不是错误）。
        return [];
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch (error) {
        // 坏 JSON 不静默吞：注册表读不出来 = 项目路由失联，必须告警。
        logger(
          `[project-registry] 注册表不是合法 JSON（按空表处理）：${error instanceof Error ? error.message : String(error)}`,
        );
        return [];
      }
      const shape = parsed as Partial<ProjectRegistryFileShape>;
      if (!shape || !Array.isArray(shape.projects)) return [];
      const projects: ProjectRegistration[] = [];
      for (const raw of shape.projects) {
        const normalized = normalizeRegistration(raw);
        if (normalized) projects.push(normalized);
      }
      return projects;
    },

    save(projects: readonly ProjectRegistration[]): void {
      const payload: ProjectRegistryFileShape = {
        version: PROJECT_REGISTRY_FILE_VERSION,
        projects: projects.map((project) => ({ ...project })),
      };
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const temporary = `${file}.tmp-${process.pid}`;
      fs.writeFileSync(temporary, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
      try {
        fs.renameSync(temporary, file);
      } catch (error) {
        try {
          fs.unlinkSync(temporary);
        } catch {
          // 清临时文件失败不影响主流程（只是留个孤儿 tmp 文件）。
        }
        throw error;
      }
    },

    audit(entry: ProjectRegistryAuditEntry): void {
      fs.mkdirSync(path.dirname(auditFile), { recursive: true });
      fs.appendFileSync(auditFile, `${JSON.stringify(entry)}\n`, 'utf8');
    },
  };
}

/**
 * 勘察一个检出目录：realpath 规范化 + 是不是 git 仓 + 当前分支。
 *
 * why 用 `git rev-parse --is-inside-work-tree` 而不是「有没有 `.git` 目录」：
 *   worktree 的 `.git` 是**文件**不是目录，且子目录也是合法检出 ——
 *   文件存在性判据会把这两种真检出判成「不是 git 仓」。
 *
 * @param checkoutPath 待勘察目录。
 * @returns 勘察结果。
 */
export function inspectNodeCheckout(checkoutPath: string): InspectedCheckout {
  const absolute = path.resolve(checkoutPath);
  const real = fs.realpathSync(absolute);
  const stat = fs.statSync(real);
  if (!stat.isDirectory()) throw new Error(`不是目录：${real}`);
  const isGitRepository = runGit(real, ['rev-parse', '--is-inside-work-tree']) === 'true';
  const branch = isGitRepository ? runGit(real, ['rev-parse', '--abbrev-ref', 'HEAD']) || null : null;
  return { checkoutPath: real, branch, isGitRepository };
}

/** 跑一条 git 命令并取 stdout（失败 = 空串；不抛 —— 勘察要如实报告「不是 git 仓」）。 */
function runGit(cwd: string, args: readonly string[]): string {
  try {
    return execFileSync('git', ['-C', cwd, ...args], {
      timeout: GIT_TIMEOUT_SECONDS * 1000,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return '';
  }
}

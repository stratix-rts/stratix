/**
 * 文件职责：**项目（Project）维度的数据分域路径解析**（@since task_1797345040499_19，
 * project-register-r1）。
 *
 * 口径：owner 2026-12-15 21:43 定案 —— 概念规范名一律叫「项目（Project）」，
 *   `instance` / `wsp` 是**迁移期内部兼容别名**。本模块是「一个 id 是不是项目 id、
 *   落在哪个分域」的唯一取值点。
 *
 * ============ 分域布局 ============
 *   <dataDir>/                              全局数据根
 *     project-registry.json                 项目注册表（原子写）
 *     project-registry-audit.jsonl          注册表变更审计（append-only）
 *     ledger/
 *       projects/
 *         <projectId>/tasks/<taskId>.md     账本投影分域（按项目）
 *     projects/
 *       <projectId>/                        **项目数据根**（每个项目一块）
 *         task-workspaces/<taskId>/         任务工作区（worktree / execution）
 *         task-artifacts/<taskId>/          任务产物（现场 / 审计 / 门禁）
 *
 *   why 项目数据根挂在 `projects/<id>/` 而不是各自分域平铺：
 *     `src/app/services/persistence/instance-loader-node.ts`（**禁改目录**）用
 *     「worktree 的上上级目录名必须是 `task-workspaces`」反推 dataDir
 *     （`workspaceDataDir()`），再拼 `task-workspaces/<taskId>/execution`。
 *     项目数据根方案下该推导**逐字成立**（推导出的 dataDir = 项目数据根），
 *     而平铺方案 `task-workspaces/<projectId>/<taskId>/` 会让那个推导落空、
 *     孤儿任务对账全量报「工作区登记缺」—— 禁改目录里改不了，只能从布局侧兼容。
 *
 * ============ 旧 wsp 前缀映射（迁移一次性完成）============
 *   `wsp_sandbox`（默认沙盒，core 侧常量 DEFAULT_INSTANCE_ID）→ 项目 `stratix`；
 *   `wsp_demo`（只存在于测试夹具）→ 退役，归项目 `stratix`（不留独立分域）；
 *   其余 `wsp_*`（历史上按目录哈希生成的动态副本 id）→ 项目 `stratix`
 *   （它们本来都是同一个宿主进程管的目录；真要独立成项目，由 operator 显式注册）。
 *
 *   why 映射表是**读口**而不是写口：数据库行里的 `instance_id` 一律不改
 *   （SQLite schema 在 `src/stratix-database` 且本单禁改 packages/core），
 *   迁移只发生在「id → 分域名」这一层，且**幂等**（同一输入永远同一输出）。
 *
 * ============ 读口 / 写口两把尺（@since task_1798582816926_20）============
 *   `canonicalProjectId`（读口）：实例 id → 项目 id 的迁移映射，`wsp_*` 前缀通配**保留**
 *   （账本分域名 / 跨副本聚合分组 / 迁移期兼容别名展示都靠它；收窄它会改这三个读口的行为）。
 *   `canonicalRegisteredProjectId`（写口）：注册表目标定位用，只认**显式**映射 ——
 *   `wsp_world` 这类显式登记过的项目 id 按本名命中，不会被前缀通配吸走
 *   （实证事故 2026-12-30 06:17：`stratix_project_update {project_id:"wsp_world"}`
 *   改写了宿主项目 `stratix`；修法见 project-registry.ts 的 resolveRegistration）。
 *
 * @since task_1797345040499_19（project-register-r1）
 */

import path from 'path';

/** 规范名「项目」下的默认项目 id（= 宿主自身的仓库；旧 `wsp_sandbox` 迁移后的落点）。 */
export const DEFAULT_PROJECT_ID = 'stratix';

/**
 * 旧 wsp 前缀 → 项目 id 的迁移映射表（迁移期一次性对齐；只读不改写）。
 *
 * `wsp_demo` 退役口径：它只出现在测试夹具里，没有生产数据；归到 `stratix`
 * 而不是单列一个空分域，是为了让「退役」在读口上表现为「没有独立分域」。
 */
export const LEGACY_PROJECT_ID_MAP: Readonly<Record<string, string>> = Object.freeze({
  wsp_sandbox: DEFAULT_PROJECT_ID,
  wsp_demo: DEFAULT_PROJECT_ID,
});

/** 项目 id 的合法形状：小写字母 / 数字 / `_` / `-`，字母或数字开头，1–64 位。 */
export const PROJECT_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/;

/**
 * 旧 id → 规范项目 id（**读口口径**：实例 id → 项目 id 的迁移映射）。
 *
 * 规则（顺序即优先级）：
 *   1. 空 / 缺省 ⇒ `default`（调用方通常已 COALESCE 到默认沙盒，这里兜底）；
 *   2. 命中迁移映射表 ⇒ 映射后的项目 id；
 *   3. 以 `wsp_` 开头（未登记的旧动态副本 id）⇒ `stratix`；
 *   4. 其余 ⇒ 原样当项目 id（已是项目 id 的 id 逐字不变 —— **不改名**）。
 *
 * ============ 读口 / 写口两把尺（@since task_1798582816926_20）============
 *   本函数是**读口**（账本分域名 / 跨副本聚合分组 / 迁移期兼容别名展示）：
 *   它回答的是「**这个旧实例 id 算哪个项目**」—— 未登记的旧动态副本 id（`wsp_<hash>`）
 *   本来就是同一个宿主进程管的目录 ⇒ 归 `stratix`，不留独立分域。
 *
 *   它**不能**用在**写口**（注册表的目标定位）：「项目 id」是一等模型字段
 *   （`PROJECT_ID_PATTERN` 明确允许 `_`），`wsp_world` 是**显式登记过的真实项目 id**
 *   —— 前缀通配与显式注册冲突（实证事故 2026-12-30 06:17：
 *   `stratix_project_update {project_id:"wsp_world"}` 改写了宿主项目 `stratix`）。
 *   ⇒ 写口用 `canonicalRegisteredProjectId`（只认**显式**映射），本函数保持读口语义不变。
 *
 * @param rawId 原始 id（可能是项目 id，也可能是旧 instance id）。
 * @returns 规范项目 id。
 */
export function canonicalProjectId(rawId: string | null | undefined): string {
  if (typeof rawId !== 'string') return DEFAULT_PROJECT_ID;
  const trimmed = rawId.trim();
  if (trimmed.length === 0) return DEFAULT_PROJECT_ID;
  const mapped = LEGACY_PROJECT_ID_MAP[trimmed];
  if (mapped) return mapped;
  if (trimmed.startsWith('wsp_')) return DEFAULT_PROJECT_ID;
  return trimmed;
}

/**
 * 旧 id → **注册表里可能存在的**项目 id（**写口口径**）—— @since task_1798582816926_20。
 *
 * why 与 `canonicalProjectId` 分家（读口 / 写口两把尺，见上函数的说明）：
 *   写口只认**显式**迁移映射（`LEGACY_PROJECT_ID_MAP`）：
 *   - 命中 ⇒ 映射后的项目 id（旧别名 `wsp_sandbox` / `wsp_demo` → 宿主项目 `stratix`）；
 *   - 未命中 ⇒ **原样**当项目 id（`wsp_world` 这类**显式登记过**的项目按本名命中 ——
 *     不被前缀通配吸走；这正是断点①的修复点）；
 *   - 空 / 非字符串 ⇒ **null**（**不是**默认项目！）—— 写口把空 id 折成 `stratix`
 *     就是「空参数改写宿主项目」的另一条错靶路径（零副作用拒收才是对的）。
 *
 * @param rawId 原始 id（项目 id 或旧实例 id）。
 * @returns 规范项目 id；解析不出（空 / 非字符串）⇒ null。
 */
export function canonicalRegisteredProjectId(rawId: string | null | undefined): string | null {
  if (typeof rawId !== 'string') return null;
  const trimmed = rawId.trim();
  if (trimmed.length === 0) return null;
  return LEGACY_PROJECT_ID_MAP[trimmed] ?? trimmed;
}

/** 旧 id → 规范项目 id 的映射是否发生了**改名**（用于审计与读口的「迁移映射」展示）。 */
export function projectIdWasRenamed(rawId: string | null | undefined): boolean {
  if (typeof rawId !== 'string') return false;
  const trimmed = rawId.trim();
  if (trimmed.length === 0) return false;
  return canonicalProjectId(trimmed) !== trimmed;
}

/**
 * 规范项目 id → 兼容别名层里的**实例 id**（读库那一侧要用的值）。
 *
 * why 需要这张表：迁移期项目 `stratix` 在库里的归属维度仍是旧实例 id `wsp_sandbox`
 *   （数据库行不改写 —— schema 在 `src/stratix-database`，行归属由既有写路径决定）。
 *   新登记的项目 id **就是**它的实例 id（约定见 project-registry.ts 的 ProjectRegistryMirror），
 *   所以这张表只有迁移期那一条。
 */
export const LEGACY_PROJECT_INSTANCE_MAP: Readonly<Record<string, string>> = Object.freeze({
  [DEFAULT_PROJECT_ID]: 'wsp_sandbox',
});

/** 规范项目 id → 兼容别名层的实例 id（新项目 = 自身）。 */
export function canonicalInstanceId(projectId: string | null | undefined): string {
  if (typeof projectId !== 'string') return LEGACY_PROJECT_INSTANCE_MAP[DEFAULT_PROJECT_ID];
  const trimmed = projectId.trim();
  if (trimmed.length === 0) return LEGACY_PROJECT_INSTANCE_MAP[DEFAULT_PROJECT_ID];
  return LEGACY_PROJECT_INSTANCE_MAP[trimmed] ?? trimmed;
}

/** 项目数据根：`<dataDir>/projects/<projectId>`。 */
export function projectDataDir(dataDir: string, projectId: string): string {
  return path.join(dataDir, 'projects', projectDirName(projectId));
}

/** 项目数据根下的账本分域：`<dataDir>/ledger/projects/<projectId>`。 */
export function projectLedgerDir(dataDir: string, projectId: string): string {
  return path.join(dataDir, 'ledger', 'projects', projectDirName(projectId));
}

/** 项目数据根下的任务工作区根：`<dataDir>/projects/<projectId>/task-workspaces`。 */
export function projectWorkspacesDir(dataDir: string, projectId: string): string {
  return path.join(projectDataDir(dataDir, projectId), 'task-workspaces');
}

/** 项目数据根下的任务产物根：`<dataDir>/projects/<projectId>/task-artifacts`。 */
export function projectArtifactsDir(dataDir: string, projectId: string): string {
  return path.join(projectDataDir(dataDir, projectId), 'task-artifacts');
}

/** 项目注册表文件（全局一份，不分域）。 */
export function projectRegistryFile(dataDir: string): string {
  return path.join(dataDir, 'project-registry.json');
}

/** 项目注册表审计账本（append-only）。 */
export function projectRegistryAuditFile(dataDir: string): string {
  return path.join(dataDir, 'project-registry-audit.jsonl');
}

/**
 * 项目 id → 目录名（安全化 + 逃逸防护）。
 *
 * why 单独一份而不是直接用 id：项目 id 会拼进文件路径 —— 不消毒就是路径穿越
 * （同 `ledgerProjectDirName` 的既有纪律）。
 */
export function projectDirName(projectId: string | null | undefined): string {
  if (typeof projectId !== 'string') return DEFAULT_PROJECT_ID;
  const trimmed = projectId.trim();
  if (trimmed.length === 0) return DEFAULT_PROJECT_ID;
  if (trimmed === '.' || trimmed === '..') return '_';
  const safe = trimmed.replace(/[^A-Za-z0-9._-]/g, '_');
  return safe.length > 0 ? safe : '_';
}

/**
 * 判定两个路径是否**重叠**（任一方是另一方的祖先目录）。
 *
 * why 用「路径段」比而不是字符串前缀：`/a/bc` 不是 `/a/b` 的子目录，
 *   字符串前缀会误判成重叠（进而把不相干的仓库判成冲突）。
 */
export function pathsOverlap(left: string, right: string): boolean {
  const a = path.resolve(left);
  const b = path.resolve(right);
  if (a === b) return true;
  const inside = (parent: string, child: string): boolean =>
    child.startsWith(parent.endsWith(path.sep) ? parent : parent + path.sep);
  return inside(a, b) || inside(b, a);
}

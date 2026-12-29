/**
 * 文件职责：**项目注册表**（@since task_1797345040499_19，project-register-r1）——
 *   「项目」这个一等概念的登记处：项目 id、名字、**仓库检出路径**、数据目录、
 *   车道策略、类型包、默认角色。
 *
 * ============ 为什么是「注册表」而不是「配置文件」============
 *   owner 2026-12-15 21:21 实测审计：纳管第二个仓库时撞墙 —— ①没有纳管用的原语；
 *   ②实例↔仓库绑定是**进程级**（派单根回落服务 cwd）；③N 项目=N 服务进程的运维形态。
 *   三条里 ①③ 由本注册表解掉：注册一次即全局可见（一个服务进程管 N 项目），
 *   ②由「派单根按项目查注册表」解掉（见 `dispatch-cwd.ts` 与 `boot.ts` 的接线）。
 *
 * ============ 分层（本模块零 IO）============
 *   本模块只做**判定与形状**：注册校验（检出必须是 git 仓、路径不与其它项目重叠）、
 *   更新/归档的状态迁移、审计条目的组装。
 *   落盘（注册表文件读写 / 审计追加 / 检出勘察）是**注入的端口**，
 *   Node 实现见 `project-registry-node.ts` —— 与既有 `atlas-instance-service.ts`
 *   的 `inspectDirectory` 同一手法（渲染层零 fs 能力）。
 *
 * ============ 校验口径（注册校验，派单 §二十四.1）============
 *   ① 检出路径必须是 **git 仓**（`git rev-parse --is-inside-work-tree` 为真）；
 *   ② 检出路径**不与其它项目重叠**（任一方是另一方的祖先目录即判冲突；
 *      按路径段比，不是字符串前缀 —— `/a/bc` 不是 `/a/b` 的子目录）；
 *   ③ 项目 id 形状合法（小写字母/数字/`_`/`-`，1–64 位，字母或数字开头）；
 *   ④ 名字非空且 ≤120 字。
 *   ⑤ **零副作用拒收**：校验不过时不写注册表、不写审计（审计只在真变更时追加）。
 *
 * @since task_1797345040499_19（project-register-r1）
 */

import {
  PROJECT_ID_PATTERN,
  canonicalProjectId,
  canonicalRegisteredProjectId,
  pathsOverlap,
} from './project-data-paths';

/**
 * 项目登记状态：`active` 在册；`archived` 归档（不删数据，只收起）。
 *
 * why 不叫 `ProjectStatus`：core 契约里已有同名 `ProjectStatus`（**实例级**状态：
 *   active / idle / archived / missing，见 src/core/types.ts）⇒ 架构铁律 LAW-5
 *   「契约名在仓库内不得有第二处独立定义」会判本单违规（同名 ≠ 同义的两份定义）。
 *   本单这份是**项目登记**的状态（两值），故另起名（登记 = 注册表里的一行）。
 */
export type ProjectRegistrationStatus = 'active' | 'archived';

/** 车道策略（项目内并发与标签的约束；缺省 = 不额外约束）。 */
export interface ProjectLanePolicy {
  /** 项目内同时在办的任务上限（1–100；缺省 = 不限）。 */
  readonly maxConcurrent?: number;
  /** 该项目允许的标签词表（缺省 = 不限）。 */
  readonly labels?: readonly string[];
}

/** 一条项目登记。 */
export interface ProjectRegistration {
  /** 规范项目 id（对外表面用它，禁说「实例」）。 */
  readonly projectId: string;
  /** 项目名（人看的）。 */
  readonly name: string;
  /** 仓库检出路径（规范化后的绝对路径）—— **派单 worktree 的基址**。 */
  readonly checkoutPath: string;
  /** 数据目录（缺省 = `<dataDir>/projects/<projectId>`，见 project-data-paths.ts）。 */
  readonly dataDir?: string;
  /** 车道策略。 */
  readonly lanePolicy?: ProjectLanePolicy;
  /** 类型包名（项目自带的任务类型集合）。 */
  readonly typePack?: string;
  /** 默认角色 id 列表（该项目默认承接的角色）。 */
  readonly defaultRoles?: readonly string[];
  /** 项目状态。 */
  readonly status: ProjectRegistrationStatus;
  /** 创建时刻（ISO）。 */
  readonly createdAt: string;
  /** 最近更新时刻（ISO）。 */
  readonly updatedAt: string;
}

/** 注册 / 更新时的输入（未规范化）。 */
export interface ProjectRegisterInput {
  readonly projectId: string;
  readonly name: string;
  readonly checkoutPath: string;
  readonly dataDir?: string;
  readonly lanePolicy?: ProjectLanePolicy;
  readonly typePack?: string;
  readonly defaultRoles?: readonly string[];
}

/** 更新时的补丁（缺省字段 = 不改）。 */
export interface ProjectUpdateInput {
  readonly name?: string;
  readonly checkoutPath?: string;
  readonly dataDir?: string;
  readonly lanePolicy?: ProjectLanePolicy;
  readonly typePack?: string;
  readonly defaultRoles?: readonly string[];
}

/** 勘察结果：检出目录的客观事实。 */
export interface InspectedCheckout {
  /** 规范化后的绝对路径（realpath 之后）。 */
  readonly checkoutPath: string;
  /** 当前分支（取不到 = null，不猜）。 */
  readonly branch: string | null;
  /** 是否是 git 仓。 */
  readonly isGitRepository: boolean;
}

/** 失败码（对外表面用稳定的机器可读码，便于副驾判分支）。 */
export type ProjectRegistryErrorCode =
  | 'invalid_arguments'
  | 'not_found'
  | 'conflict'
  | 'not_git_repository'
  | 'persistence';

/** 操作结果（成功 / 失败 discriminated union）。 */
export type ProjectRegistryResult =
  | { readonly ok: true; readonly project: ProjectRegistration }
  | { readonly ok: false; readonly code: ProjectRegistryErrorCode; readonly error: string; readonly hint?: string };

/** 注册表读口（组合根注入；生产实现 = 读 `<dataDir>/project-registry.json`）。 */
export interface ProjectRegistrySource {
  /** 读全部登记（文件不存在 = 空表，不报错）。 */
  load(): readonly ProjectRegistration[];
  /** 原子写回全部登记（抛错 ⇒ 内存态与磁盘都不变）。 */
  save(projects: readonly ProjectRegistration[]): void;
  /** 追加一条审计（抛错 = 审计写不下去；**不回滚**已发生的变更，但调用方可据实报错）。 */
  audit(entry: ProjectRegistryAuditEntry): void;
}

/** 审计条目（append-only，一行一条）。 */
export interface ProjectRegistryAuditEntry {
  readonly at: string;
  readonly action: 'register' | 'update' | 'archive';
  readonly projectId: string;
  /** 变更摘要（改了什么；不含凭据）。 */
  readonly detail: string;
  /** 变更前后（可缺省）。 */
  readonly before?: ProjectRegistration;
  readonly after?: ProjectRegistration;
}

/** 端口集合。 */
export interface ProjectRegistryOptions {
  /** 注册表读写 + 审计。 */
  readonly source: ProjectRegistrySource;
  /** 检出目录勘察（realpath / 是不是 git 仓 / 当前分支）。 */
  readonly inspectCheckout: (checkoutPath: string) => InspectedCheckout;
  /**
   * **内部兼容别名层的同步口**（迁移期保留）—— 把项目登记同步到「实例清单」那份旧表。
   *
   * why 需要这一层：`instanceId` 是既有系统里任务 / 角色 / 会话 / 世界态的归属维度
   *   （core 契约在 `src/core/types.ts`，本单禁改）。项目要能被既有维度认出来，
   *   项目 id 必须**同时**是一个实例 id —— 于是约定「**项目 id = 实例 id**」
   *   （新项目占用新 id；旧 `wsp_*` 保留给历史行）。
   *   同步口负责把这个约定落到实例清单上（登记 = 新增一条 id=项目 id 的实例记录）。
   *
   * 抛错 ⇒ 本次登记**整体回滚**（注册表文件回写旧内容）—— 半登记的项目比没登记更糟。
   */
  readonly mirror?: ProjectRegistryMirror;
  /**
   * **默认角色的物化口**（项目模型里的「默认角色」字段）——
   * 把项目的默认角色物化成该项目名下的角色档案（契约 → 运行层，单向）。
   *
   * why 需要：项目登记之后要能**立刻派单** —— 新项目名下还没有任何角色，
   *   而「默认角色」就是项目自带的那批角色（owner 定案的项目模型字段之一）。
   *   物化实现复用既有的 roster 物化器（`materializeRosterCharacters`），
   *   本单只提供「从项目 id + 角色 id 清单」到它的桥。
   *
   * 抛错 ⇒ 本次登记**整体回滚**（同 mirror 的口径：半登记的项目比没登记更难查）。
   * 缺省 = 不挂这个键 ⇒ 默认角色不物化（登记照常成功，只是项目里还没有角色）。
   */
  readonly materializeRoles?: (projectId: string, roles: readonly string[]) => void;
  /** 时钟（缺省 = 真实时钟；测试可注入假时钟）。 */
  readonly now?: () => Date;
  /** 日志口。 */
  readonly logger?: (line: string) => void;
}

/** 内部兼容别名层的同步口。 */
export interface ProjectRegistryMirror {
  /**
   * 把一个项目同步到实例清单（新增 / 更新 / 归档）。
   *
   * @param project 项目登记（同步后的目标态）。
   * @param previous 变更前的登记（新增时 = undefined）。
   */
  syncProject(project: ProjectRegistration, previous: ProjectRegistration | undefined): void;
}

/** 项目注册表服务面。 */
export interface ProjectRegistryService {
  /** 列出全部项目（按 projectId 字典序稳定排序）。 */
  list(): readonly ProjectRegistration[];
  /** 取单个项目（找不到 = undefined）。 */
  get(projectId: string): ProjectRegistration | undefined;
  /** 注册一个项目（幂等口径见下）。 */
  register(input: ProjectRegisterInput): ProjectRegistryResult;
  /** 更新一个项目的字段。 */
  update(projectId: string, patch: ProjectUpdateInput): ProjectRegistryResult;
  /** 归档 / 取消归档一个项目。 */
  archive(projectId: string, archived: boolean): ProjectRegistryResult;
}

const MAX_NAME_LEN = 120;
const MAX_PATH_LEN = 4096;
const MAX_TYPE_PACK_LEN = 64;
const MAX_DEFAULT_ROLES = 50;

/**
 * 项目 id 形状校验。
 *
 * why 不用「允许任意字符串」：项目 id 会拼进目录名与账本分域名，形状收紧才不会
 * 变成路径穿越面（与 `PROJECT_ID_PATTERN` 的口径一致）。
 */
export function isValidProjectId(projectId: unknown): projectId is string {
  return typeof projectId === 'string' && PROJECT_ID_PATTERN.test(projectId);
}

/** 项目 id 形状错误的可读原因（供工具层给 hint）。 */
export function describeProjectIdProblem(projectId: unknown): string {
  if (typeof projectId !== 'string' || projectId.trim().length === 0) {
    return 'project_id 必填，且必须是非空字符串';
  }
  return 'project_id 只能用小写字母 / 数字 / _ / -，字母或数字开头，长度 1–64';
}

/**
 * 校验车道策略形状。
 * @returns 错误文案；合法 = null。
 */
export function describeLanePolicyProblem(lanePolicy: unknown): string | null {
  if (lanePolicy === undefined || lanePolicy === null) return null;
  if (typeof lanePolicy !== 'object' || Array.isArray(lanePolicy)) {
    return 'lane_policy 必须是对象';
  }
  const policy = lanePolicy as ProjectLanePolicy;
  if (policy.maxConcurrent !== undefined) {
    const value = policy.maxConcurrent;
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 100) {
      return 'lane_policy.maxConcurrent 必须是 1–100 的整数';
    }
  }
  if (policy.labels !== undefined) {
    if (!Array.isArray(policy.labels)) return 'lane_policy.labels 必须是字符串数组';
    if (policy.labels.length > MAX_DEFAULT_ROLES) {
      return `lane_policy.labels 最多 ${MAX_DEFAULT_ROLES} 条`;
    }
    if (policy.labels.some((label) => typeof label !== 'string' || label.trim().length === 0)) {
      return 'lane_policy.labels 的每一项都必须是非空字符串';
    }
  }
  return null;
}

/** 校验默认角色列表形状。 */
export function describeDefaultRolesProblem(defaultRoles: unknown): string | null {
  if (defaultRoles === undefined || defaultRoles === null) return null;
  if (!Array.isArray(defaultRoles)) return 'default_roles 必须是字符串数组';
  if (defaultRoles.length > MAX_DEFAULT_ROLES) return `default_roles 最多 ${MAX_DEFAULT_ROLES} 条`;
  if (defaultRoles.some((role) => typeof role !== 'string' || role.trim().length === 0)) {
    return 'default_roles 的每一项都必须是非空字符串';
  }
  return null;
}

/**
 * 造项目注册表服务。
 *
 * @param options 端口集合。
 * @returns 服务面。
 */
export function createProjectRegistryService(options: ProjectRegistryOptions): ProjectRegistryService {
  const now = options.now ?? ((): Date => new Date());
  const logger = options.logger ?? ((): void => undefined);

  const readAll = (): readonly ProjectRegistration[] => {
    const loaded = options.source.load();
    // 读口做一次形状过滤：坏行跳过并告警，不让一条坏记录打挂整张表。
    return loaded.filter((item) => {
      if (!item || !isValidProjectId(item.projectId) || typeof item.checkoutPath !== 'string') {
        logger(`[project-registry] 注册表里有坏行（已跳过）：${JSON.stringify(item).slice(0, 200)}`);
        return false;
      }
      return true;
    });
  };

  const writeAll = (projects: readonly ProjectRegistration[]): ProjectRegistryResult | null => {
    try {
      options.source.save(projects);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return {
        ok: false,
        code: 'persistence',
        error: `项目注册表保存失败，未修改任何项目数据：${message}`,
        hint: '查数据目录是否可读写（磁盘满 / 权限不足）',
      };
    }
    return null;
  };

  /**
   * 提交一次登记变更：写注册表 → 同步兼容别名层 → 写审计。
   *
   * why 同步失败要**回滚注册表**：项目 id 同时是实例 id（见 `ProjectRegistryMirror`），
   *   两层不一致 = 一半项目能路由一半不能 —— 比没登记更难查。回滚 = 把注册表写回旧内容。
   * why 审计失败**不回滚**：变更已经落地（注册表 + 别名层都成了），回滚会撒谎；
   *   审计缺记只告警（既有审计纪律）。
   */
  const commit = (
    previous: readonly ProjectRegistration[],
    next: readonly ProjectRegistration[],
    action: ProjectRegistryAuditEntry['action'],
    projectId: string,
    detail: string,
    before: ProjectRegistration | undefined,
    after: ProjectRegistration,
  ): ProjectRegistryResult => {
    const failure = writeAll(next);
    if (failure) return failure;
    if (options.mirror) {
      try {
        options.mirror.syncProject(after, before);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        try {
          options.source.save(previous);
        } catch (rollbackError) {
          logger(
            `[project-registry] 回滚失败（${action} ${projectId}）：${rollbackError instanceof Error ? rollbackError.message : String(rollbackError)}`,
          );
        }
        return {
          ok: false,
          code: 'persistence',
          error: `项目登记回滚：兼容别名层同步失败（${message}）`,
          hint: '查实例清单（workspaces.json）是否可读写',
        };
      }
    }
    // 默认角色物化（项目模型字段）：项目登记后项目名下就有自己的角色，可直接派单。
    if (options.materializeRoles && after.defaultRoles && after.defaultRoles.length > 0) {
      try {
        options.materializeRoles(after.projectId, after.defaultRoles);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        try {
          options.source.save(previous);
        } catch (rollbackError) {
          logger(
            `[project-registry] 回滚失败（${action} ${projectId}）：${rollbackError instanceof Error ? rollbackError.message : String(rollbackError)}`,
          );
        }
        return {
          ok: false,
          code: 'persistence',
          error: `项目登记回滚：默认角色物化失败（${message}）`,
          hint: '查任务库是否可读写',
        };
      }
    }
    writeAudit(action, projectId, detail, before, after);
    return { ok: true, project: after };
  };

  const writeAudit = (
    action: ProjectRegistryAuditEntry['action'],
    projectId: string,
    detail: string,
    before?: ProjectRegistration,
    after?: ProjectRegistration,
  ): void => {
    try {
      options.source.audit({
        at: now().toISOString(),
        action,
        projectId,
        detail,
        ...(before ? { before } : {}),
        ...(after ? { after } : {}),
      });
    } catch (error) {
      // 审计写不下去**不回滚**已落库的变更（变更已经发生，回滚会撒谎），
      // 但如实告警 —— 审计缺记是要查的事。
      logger(
        `[project-registry] 审计写入失败（${action} ${projectId}）：${error instanceof Error ? error.message : String(error)}`,
      );
    }
  };

  /** 校验检出路径：存在 + 是 git 仓 + 不与其它项目重叠。 */
  const validateCheckout = (
    checkoutPath: string,
    others: readonly ProjectRegistration[],
    excludeProjectId?: string,
  ): { ok: true; inspected: InspectedCheckout } | { ok: false; result: ProjectRegistryResult } => {
    if (typeof checkoutPath !== 'string' || checkoutPath.trim().length === 0) {
      return {
        ok: false,
        result: { ok: false, code: 'invalid_arguments', error: 'checkout_path 必填' },
      };
    }
    if (checkoutPath.length > MAX_PATH_LEN) {
      return {
        ok: false,
        result: { ok: false, code: 'invalid_arguments', error: `checkout_path 过长（上限 ${MAX_PATH_LEN}）` },
      };
    }
    let inspected: InspectedCheckout;
    try {
      inspected = options.inspectCheckout(checkoutPath.trim());
    } catch (error) {
      return {
        ok: false,
        result: {
          ok: false,
          code: 'invalid_arguments',
          error: `检出目录不可用：${error instanceof Error ? error.message : String(error)}`,
          hint: '给一个存在的本机目录',
        },
      };
    }
    if (!inspected.isGitRepository) {
      return {
        ok: false,
        result: {
          ok: false,
          code: 'not_git_repository',
          error: `检出目录不是 git 仓：${inspected.checkoutPath}`,
          hint: '项目必须绑定一个 git 检出（派单 worktree 以它为基址）',
        },
      };
    }
    const conflict = others.find(
      (other) => other.projectId !== excludeProjectId && pathsOverlap(other.checkoutPath, inspected.checkoutPath),
    );
    if (conflict) {
      return {
        ok: false,
        result: {
          ok: false,
          code: 'conflict',
          error: `检出路径与项目「${conflict.projectId}」重叠：${inspected.checkoutPath}`,
          hint: '两个项目的检出不能互为子目录',
        },
      };
    }
    return { ok: true, inspected };
  };

  /**
   * **目标定位**（写口口径）——「这个 id 指的是注册表里的哪一条？」@since task_1798582816926_20。
   *
   * ★ **只给写口用**（`update` / `archive`）。读口（`get`）刻意**不走这里** ——
   *   读口是迁移期兼容语义（见 `get` 的注释）；写口才是本单的修复面。
   *
   * ============ 为什么不能只 canonical 化（断点①的根因）============
   *   `canonicalProjectId`（读口）把**所有** `wsp_*` 前缀通配折到宿主项目 `stratix`
   *   （旧动态副本 id 的迁移映射）。但「项目 id」是一等模型字段（`PROJECT_ID_PATTERN`
   *   明确允许 `_`），`wsp_world` 是**显式登记过的真实项目** ⇒ 前缀通配与显式注册冲突。
   *   实证事故 2026-12-30 06:17：`stratix_project_update {project_id:"wsp_world"}`
   *   实际改写了宿主项目 `stratix`（name / default_roles 被误写，事后手工回滚）。
   *
   * ============ 口径（顺序即优先级）============
   *   ① **原样精确匹配**：注册表里存在同名的条目 ⇒ 命中**它自己**
   *      （`wsp_world` 按本名命中，不再被通配吸走）；
   *   ② **显式迁移映射**（`LEGACY_PROJECT_ID_MAP`）：`wsp_sandbox` / `wsp_demo` ⇒ `stratix`
   *      （旧别名的既有口径，逐字不变）；
   *   ③ 都没有 ⇒ **查不到**（not_found）—— 不折到宿主项目（折过去就是又一次错靶）。
   *
   * why 空 id 也算「查不到」：空参数折成 `stratix` = 「空参数改写宿主项目」，同样是错靶。
   */
  const resolveRegistration = (
    projects: readonly ProjectRegistration[],
    rawId: string,
  ): ProjectRegistration | undefined => {
    if (typeof rawId !== 'string') return undefined;
    const trimmed = rawId.trim();
    if (trimmed.length === 0) return undefined;
    // ① 原样精确命中（注册表里存在的 wsp_ 项目按本名命中）。
    const literal = projects.find((item) => item.projectId === trimmed);
    if (literal) return literal;
    // ② 显式迁移映射（旧别名 `wsp_sandbox` / `wsp_demo` → 宿主项目；逐字不变的既有口径）。
    //    `canonicalRegisteredProjectId` 只认显式映射，`wsp_*` 前缀通配**不参与**（写口口径）。
    const canonical = canonicalRegisteredProjectId(trimmed);
    if (canonical === null) return undefined;
    // ③ 查不到就是查不到（不折到宿主项目 —— 折过去就是错靶）。
    return projects.find((item) => item.projectId === canonical);
  };

  const service: ProjectRegistryService = {
    list(): readonly ProjectRegistration[] {
      return [...readAll()].sort((a, b) => (a.projectId < b.projectId ? -1 : a.projectId > b.projectId ? 1 : 0));
    },

    get(projectId: string): ProjectRegistration | undefined {
      // ★ **读口口径，刻意保持不变**（@since task_1798582816926_20）：
      //   `get` 是**读**口（迁移期兼容别名展示 / 项目级备忘录分域 / 派单根回落都用它），
      //   它的语义是「这个旧 id 算哪个项目」⇒ 仍按 `canonicalProjectId` 的迁移映射口径
      //   （含 `wsp_*` 前缀通配）。
      //
      //   why 不跟着写口一起收窄：写口（update / archive）的错靶会**改错项目的字段**
      //   （2026-12-30 06:17 事故面）；读口的通配是**迁移期兼容的既有语义**
      //   （`wsp_<hash>` 本来就是宿主进程管的目录）⇒ 收窄它会改三个越界读口的行为
      //   （project-aggregate / ledger-projection-service / tools/task.ts），且违反
      //   「读口行为逐字不变」的边界。写口与读口因此**分家**（两把尺）——
      //   写口走 `resolveRegistration`，读口走 `canonicalProjectId`。
      if (typeof projectId !== 'string') return undefined;
      const wanted = canonicalProjectId(projectId);
      return readAll().find((item) => item.projectId === wanted);
    },

    register(input: ProjectRegisterInput): ProjectRegistryResult {
      if (!isValidProjectId(input?.projectId)) {
        return {
          ok: false,
          code: 'invalid_arguments',
          error: describeProjectIdProblem(input?.projectId),
        };
      }
      const name = typeof input.name === 'string' ? input.name.trim() : '';
      if (name.length === 0) {
        return { ok: false, code: 'invalid_arguments', error: 'name 必填（非空字符串）' };
      }
      if (name.length > MAX_NAME_LEN) {
        return { ok: false, code: 'invalid_arguments', error: `name 过长（上限 ${MAX_NAME_LEN}）` };
      }
      const laneProblem = describeLanePolicyProblem(input.lanePolicy);
      if (laneProblem) return { ok: false, code: 'invalid_arguments', error: laneProblem };
      const rolesProblem = describeDefaultRolesProblem(input.defaultRoles);
      if (rolesProblem) return { ok: false, code: 'invalid_arguments', error: rolesProblem };
      if (input.typePack !== undefined) {
        if (typeof input.typePack !== 'string' || input.typePack.trim().length === 0) {
          return { ok: false, code: 'invalid_arguments', error: 'type_pack 必须是非空字符串' };
        }
        if (input.typePack.length > MAX_TYPE_PACK_LEN) {
          return { ok: false, code: 'invalid_arguments', error: `type_pack 过长（上限 ${MAX_TYPE_PACK_LEN}）` };
        }
      }

      const projects = readAll();
      const existing = projects.find((item) => item.projectId === input.projectId);
      if (existing) {
        return {
          ok: false,
          code: 'conflict',
          error: `项目「${input.projectId}」已注册`,
          hint: '改配置用 stratix_project_update',
        };
      }

      const checkout = validateCheckout(input.checkoutPath, projects);
      if (!checkout.ok) return checkout.result;

      const timestamp = now().toISOString();
      const project: ProjectRegistration = {
        projectId: input.projectId,
        name,
        checkoutPath: checkout.inspected.checkoutPath,
        ...(input.dataDir ? { dataDir: input.dataDir } : {}),
        ...(input.lanePolicy ? { lanePolicy: input.lanePolicy } : {}),
        ...(input.typePack ? { typePack: input.typePack.trim() } : {}),
        ...(input.defaultRoles ? { defaultRoles: [...input.defaultRoles] } : {}),
        status: 'active',
        createdAt: timestamp,
        updatedAt: timestamp,
      };
      return commit(
        projects,
        [...projects, project],
        'register',
        project.projectId,
        `注册项目「${name}」，检出 ${project.checkoutPath}`,
        undefined,
        project,
      );
    },

    update(projectId: string, patch: ProjectUpdateInput): ProjectRegistryResult {
      const projects = readAll();
      const existing = resolveRegistration(projects, projectId);
      if (!existing) {
        return { ok: false, code: 'not_found', error: `项目「${projectId}」未注册` };
      }
      // 变更目标 = **命中到的那一条自己**（不用入参再算一遍 —— 算两遍会漂）。
      const wanted = existing.projectId;
      if (patch.name !== undefined) {
        const name = typeof patch.name === 'string' ? patch.name.trim() : '';
        if (name.length === 0) {
          return { ok: false, code: 'invalid_arguments', error: 'name 不能是空串' };
        }
        if (name.length > MAX_NAME_LEN) {
          return { ok: false, code: 'invalid_arguments', error: `name 过长（上限 ${MAX_NAME_LEN}）` };
        }
      }
      const laneProblem = describeLanePolicyProblem(patch.lanePolicy);
      if (laneProblem) return { ok: false, code: 'invalid_arguments', error: laneProblem };
      const rolesProblem = describeDefaultRolesProblem(patch.defaultRoles);
      if (rolesProblem) return { ok: false, code: 'invalid_arguments', error: rolesProblem };

      let checkoutPath = existing.checkoutPath;
      if (patch.checkoutPath !== undefined && patch.checkoutPath !== existing.checkoutPath) {
        const checkout = validateCheckout(patch.checkoutPath, projects, wanted);
        if (!checkout.ok) return checkout.result;
        checkoutPath = checkout.inspected.checkoutPath;
      }

      const next: ProjectRegistration = {
        ...existing,
        ...(patch.name !== undefined ? { name: (patch.name as string).trim() } : {}),
        checkoutPath,
        ...(patch.dataDir !== undefined ? { dataDir: patch.dataDir } : {}),
        ...(patch.lanePolicy !== undefined ? { lanePolicy: patch.lanePolicy } : {}),
        ...(patch.typePack !== undefined ? { typePack: patch.typePack } : {}),
        ...(patch.defaultRoles !== undefined ? { defaultRoles: [...patch.defaultRoles] } : {}),
        updatedAt: now().toISOString(),
      };
      return commit(
        projects,
        projects.map((item) => (item.projectId === wanted ? next : item)),
        'update',
        wanted,
        `更新项目「${next.name}」`,
        existing,
        next,
      );
    },

    archive(projectId: string, archived: boolean): ProjectRegistryResult {
      const projects = readAll();
      const existing = resolveRegistration(projects, projectId);
      if (!existing) {
        return { ok: false, code: 'not_found', error: `项目「${projectId}」未注册` };
      }
      // 变更目标 = 命中到的那一条自己（同 update 的口径）。
      const wanted = existing.projectId;
      if (typeof archived !== 'boolean') {
        return { ok: false, code: 'invalid_arguments', error: 'archived 必须是布尔值' };
      }
      if (existing.status === (archived ? 'archived' : 'active')) {
        return { ok: true, project: existing };
      }
      const next: ProjectRegistration = {
        ...existing,
        status: archived ? 'archived' : 'active',
        updatedAt: now().toISOString(),
      };
      return commit(
        projects,
        projects.map((item) => (item.projectId === wanted ? next : item)),
        'archive',
        wanted,
        archived ? '归档项目' : '取消归档项目',
        existing,
        next,
      );
    },
  };

  return service;
}

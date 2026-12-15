/**
 * 文件职责：**项目类型包（ProjectTypePack）的清单读取链**（读盘半）—— 决定「这个副本用哪个包」。
 *   读取优先级（权威口径见 reports/design/task-214/concepts/INTERACTION-LAYER.md §I.2 :613-627）：
 *     ① **清单文件** `<项目根>/.stratix/pack.json`（随 git 版本化，agent 可读）
 *     ② **实例元数据缓存**（该副本上次解析出来的包；清单读不到时兜底）
 *     ③ **内置 dev 包**（`src/core/dev-pack.ts` 的 `DEV_PROJECT_TYPE_PACK`）
 *   `version` 字段是**配方升级时的缓存失效依据**（§I.2 原文「`version` 用于配方升级时的缓存失效」）。
 *
 * ============ 为什么读盘口单独一个文件（不并入 project-context-loader.ts）============
 *   两个读盘的**风险模型不同**，合在一起会互相拖累：
 *     - `project-context-loader.ts` 读的是**进 agent prompt 的仓库文本** ⇒ 窄白名单
 *       （只取 id / name / agentKind / systemPrompt 建议，其余不读不转述）；
 *     - 本文件读的是**结构化包文档** ⇒ 清单要**整份**过 `validateProjectTypePack`
 *       （词表 / 设施配方 / 成果查看三段都在清单里），白名单 = `ProjectTypePack` 形状本身。
 *   把「整份包文档」塞进「窄白名单」的读盘件里，等于给提示注入面开了个口子；
 *   反过来把「窄白名单」的口径搬过来，包就永远读不全（校验器永远不通过 ⇒ 清单级形同虚设）。
 *   ⇒ 各自独立成文件，注释各自说清自己的白名单。
 *
 * ============ 分层铁律（读盘只在 app 侧）============
 *   core / world / hud **零 IO**（docs/DESIGN-project-map.md §3.3.4 :962-975）⇒ 本文件在 app 侧，
 *   只 import `src/core` 的**形状与纯数据**（`ProjectTypePack` / `validateProjectTypePack` / 内置 dev 包）。
 *   本文件 import `fs` / `path` ⇒ **禁止**被渲染层模块引用
 *   （`src/app/main/main-entry.ts` / `src/hud` / `src/world`）—— 渲染层引它会把 node 内建模块打进浏览器 bundle。
 *   真正的装配点在 Node 侧（Electron main / service 进程 / 组合根），与
 *   `project-context-loader.ts` 的「读盘半」纪律同款。
 *
 * ============ 清单文件的形状裁定 ============
 *   §I.2 的示例 JSON 是早期设想的「指针 + 覆盖」形（`{ "pack": "teaching", "version": "1", "overrides": {...} }`）——
 *   **那个形状过不了 `validateProjectTypePack`**（缺 id / name / kinds / facilities / viewers）⇒
 *   按本单的验收口径（「清单存在且**过校验器** ⇒ 用它」），清单文件内容取
 *   **完整包文档**（`ProjectTypePack` 的 JSON 形状，形状唯一事实源 = `src/core/project-pack.ts`）。
 *   why 不再发明第二种清单形态：多一种形态就多一份解析口径，而「整份过同一个校验器」只有一条路。
 *
 * ============ 白名单纪律（未知字段不读不转述）============
 *   清单文件随 git 传播 ⇒ 内容**不可信**。本文件**只**认 `ProjectTypePack` 形状上的字段：
 *   `validateProjectTypePack` 成功时**新造**一个干净对象（`{ id, name, version, kinds, facilities, viewers }`），
 *   清单里的未知字段（`personaTemplates` / `apiKey` / 任何扩展键）**不读、不转述、不进结果**。
 *
 * ============ 缓存挂点考据（为什么缓存是「端口」而不是新持久层）============
 *   §I.2 把实例元数据缓存列为**备选**方案（「数据库字段 `instances.pack_id`」🟡 备选（做缓存））。
 *   考据仓里现有的**实例元数据存取代码**：
 *     - `src/app/services/persistence/instance-loader.ts:47-58` —— `InstanceRegistry`
 *       （按 `instanceId` 读一条 `ProjectInstanceView` 的注册表读口；写口 = `MutableInstanceRegistry.upsert`）；
 *     - `src/app/services/persistence/atlas-workspace-node.ts:70-125` —— `AtlasWorkspaceStore`
 *       （`<dataDir>/workspaces.json` 的实例注册表落盘：`load()` / `save()`，临时文件 + rename 原子替换）。
 *   两处都**没有**包相关字段：实例元数据的形状 `ProjectInstanceView` 定义在 `src/core/types.ts:1388`，
 *   而 `src/core/types.ts` 是**禁改**文件（契约单一事实源，LAW-5）⇒ **不能**给它加 `pack` 字段。
 *   而 `workspaces.json` 的唯一写口是 `AtlasInstanceService.commit()`（`src/app/services/atlas-instance-service.ts:64-73`），
 *   它按 `ProjectInstanceView` **重造**整条记录 ⇒ 旁路写进去的包字段会被下一次注册表落盘**抹掉**；
 *   再叠一个写者还会与注册表写者**抢同一个文件**（rename 覆盖 ⇒ 丢实例记录）。
 *   ⇒ 仓里**没有**一个既能落包字段、又不会踩契约/竞态的现成持久位。
 *   ⇒ 本单**不发明持久层**（不新表、不新 JSON 文件、不改 `workspaces.json` 结构）：
 *     缓存以**端口**形态暴露（`PackManifestCache`），由调用方注入真实实现，
 *     与 `project-context-loader.ts` 的 `ProjectRootProvider` / `defaultProjectRootProvider` 同款范式
 *     （本条只交付**读数口**，接线是后续单的事）。
 *   缺省实现 = **无缓存**（`noPackManifestCache`）⇒ 行为确定，不留隐形状态。
 *
 * ============ 缓存失效口径（配方升级）============
 *   缓存条目记着「上次解析出来的包的 id + 版本」。清单读得到时，以**清单自称的版本**为准：
 *     - 清单版本 / 包 id 与缓存**不一致** ⇒ 缓存**失效**（不采用），按清单重读并刷新缓存
 *       （配方升级：包升版后，旧缓存里的旧配方不能再被端上来）；
 *     - 清单**读不到**（缺文件 / 读不了 / JSON 坏）⇒ 不知道清单期望的版本 ⇒ 缓存**照用**
 *       （缓存存在的意义就是这一刻）。
 *   内置 dev 包**永不写进缓存**（它是兜底，不是这个副本的配方；写进去会把缓存里的真实包冲掉）。
 *
 * 禁止事项：
 *   1. 在 core 里读 fs（LAW-2 会抓）—— 本文件是 app 侧读盘件；
 *   2. 改 `validateProjectTypePack` 的校验语义（已合并契约，一行不许动）；
 *   3. 造第二个清单文件（只认 `.stratix/pack.json`，不认 `.stratix/pack-manifest.json` 之类）；
 *   4. 新建持久层（新表 / 新 JSON 文件 / 改 `workspaces.json` 结构）；
 *   5. 抛错 —— 对外函数全程不抛（读盘失败一律降级为下一级来源）。
 *
 * @since v3.3（task_1797324633657_23，R3 返修）。依据：INTERACTION-LAYER.md §I.2（清单 > 实例元数据缓存 > 内置默认包；
 * version 用于配方升级时的缓存失效）+ §I.1（形状）+ §I.3 ①（内置 dev 包）；
 * docs/DESIGN-project-map.md §3.3.4（core/world/hud 零 IO 铁律）。
 */

import * as fs from 'fs';
import * as path from 'path';

import { DEV_PROJECT_TYPE_PACK } from '../../core/dev-pack';
import { validateProjectTypePack, type ProjectTypePack } from '../../core/project-pack';

// ============================================================================
// 契约常量
// ============================================================================

/** 清单文件相对项目根的路径（唯一清单文件，§I.2）。 */
export const PACK_MANIFEST_RELATIVE_PATH = '.stratix/pack.json';

/** 清单文件尺寸上限（字节）—— 照抄契约面尺寸预算（`project.json` 同档 64 KiB）。 */
export const PACK_MANIFEST_MAX_BYTES = 64 * 1024;

// ============================================================================
// 形状（纯类型，无 IO）
// ============================================================================

/**
 * 包的来源 —— 命中哪一级。
 * - `manifest`：清单文件（首选）；
 * - `cache`：实例元数据缓存（清单读不到时的第二级）；
 * - `builtin`：内置 dev 包（`DEV_PROJECT_TYPE_PACK`，最后兜底）。
 */
export type PackManifestSource = 'manifest' | 'cache' | 'builtin';

/** 回落原因码（机器可读；人读原因在 {@link PackManifestFallback.detail}）。 */
export type PackManifestReasonCode =
  /** 清单文件不存在（`.stratix/pack.json` 没有）。 */
  | 'manifest_missing'
  /** 清单文件超尺寸上限 ⇒ 拒绝加载（不静默截断半个文件）。 */
  | 'manifest_too_large'
  /** 清单文件读不了（权限 / 竞态删掉等）。 */
  | 'manifest_unreadable'
  /** 清单文件 JSON 坏。 */
  | 'manifest_invalid_json'
  /** 清单文件没通过 `validateProjectTypePack`。 */
  | 'manifest_invalid_pack'
  /** 实例元数据缓存里没有该副本的记录。 */
  | 'cache_missing'
  /** 实例元数据缓存读不了（抛错 / 形状不对）。 */
  | 'cache_unreadable'
  /** 缓存条目里的包本身过不了校验器（缓存是本地态，也要当不可信数据校验）。 */
  | 'cache_invalid_pack'
  /** 缓存版本 ≠ 清单预期版本（配方升级）⇒ 缓存失效。 */
  | 'cache_stale';

/** 一条回落记录。 */
export interface PackManifestFallback {
  /** 原因码。 */
  readonly code: PackManifestReasonCode;
  /** 人读的一句话（可直接进日志）。 */
  readonly detail: string;
}

/**
 * 缓存条目 —— 某个副本**上次解析出来的包**。
 *
 * why 记整份包而不只记包 id：仓里现存的包只有内置 dev 包（`src/core/dev-pack.ts`），
 *   教学 / 漫剧 / 调研三个包还没进仓 ⇒ 只记 id 的话，缓存命中时**解析不出内容**，
 *   缓存就白设了。记整份 ⇒ 清单读不到时缓存自己就能顶上。
 * why 还记 `version`：它是**配方升级时的缓存失效依据**（§I.2）—— 没有版本就分不出
 *   「缓存里的包还是配方升级前的那份」。
 */
export interface PackManifestCacheEntry {
  /** 缓存里那份包的 id（= `pack.id`）。 */
  readonly packId: string;
  /** 缓存里那份包的版本（= `pack.version`）。 */
  readonly version: string;
  /** 缓存里那份包本身。 */
  readonly pack: ProjectTypePack;
}

/**
 * 实例元数据缓存口 —— 读 / 写「某个副本上次用的包」。
 *
 * why 是**端口**而不是现成存储：考据结论见文件头「缓存挂点考据」——
 *   仓里现成的实例元数据存取代码（`InstanceRegistry` / `AtlasWorkspaceStore`）都不带包字段，
 *   而实例元数据的形状在禁改文件 `src/core/types.ts` 里 ⇒ 本单不发明持久层，
 *   真实落点由接线单注入（与 `ProjectRootProvider` 同款范式）。
 * why 键是字符串：与 `InstanceRegistry.get(instanceId)` 同款 —— 调用方给副本 id；
 *   没给副本 id 时读数口用项目根绝对路径兜底（仍是稳定的每副本键）。
 */
export interface PackManifestCache {
  /** 读该副本的缓存条目；没有 / 不适用 ⇒ 返回 null（**不抛**）。 */
  read(key: string): PackManifestCacheEntry | null;
  /** 写回该副本的缓存条目（**不抛**；抛了由读数口降级为「本轮不刷新」）。 */
  write(key: string, entry: PackManifestCacheEntry): void;
}

/** 读数口选项。 */
export interface ReadProjectTypePackOptions {
  /** 副本 id（缓存键）；不给 ⇒ 用项目根绝对路径当键。 */
  readonly instanceId?: string;
  /** 实例元数据缓存口（缺省 = 无缓存）。 */
  readonly cache?: PackManifestCache;
  /** 日志口（缺省静默）。 */
  readonly logger?: (line: string) => void;
}

/** 读数口的结果 —— 包 + 来源 + 回落原因（人读 + 机器可读）。 */
export interface PackManifestResolution {
  /** 最终采用的包。 */
  readonly pack: ProjectTypePack;
  /** 命中哪一级（`manifest` / `cache` / `builtin`）。 */
  readonly source: PackManifestSource;
  /** 清单文件绝对路径（读盘目标，便于日志与排障）。 */
  readonly manifestPath: string;
  /** 逐级回落的原因（按发生顺序；清单命中时为空）。 */
  readonly fallbacks: readonly PackManifestFallback[];
  /** 缓存被判失效（缓存版本 ≠ 清单预期版本）。 */
  readonly cacheStale: boolean;
  /** 缓存被判失效的原因（人读；未失效时缺席）。 */
  readonly cacheStaleDetail?: string;
  /** 本轮是否刷新了缓存（清单有效 ⇒ 写回清单版本）。 */
  readonly cacheRefreshed: boolean;
}

// ============================================================================
// 小工具（纯函数）
// ============================================================================

/** 日志口（缺省静默）。 */
type Logger = (line: string) => void;

const silentLogger: Logger = (): void => {
  /* 缺省静默 */
};

/** 值是不是「普通对象」（排除数组 / null）。 */
function asRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

/** 取非空字符串（去空白）；不是字符串 / 空 ⇒ undefined。 */
function asString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/** 把异常压成一句话（不抛栈）。 */
function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// ============================================================================
// 缓存口（缺省实现 + 进程内实现）
// ============================================================================

/**
 * 缺省缓存口 —— **无缓存**。
 *
 * why 缺省不是「进程内缓存」：留隐形状态会让同一进程里两次读数拿到不同结果（不可复现），
 *   而缓存本该由调用方显式注入（知道自己把缓存落在哪儿）。
 */
export const noPackManifestCache: PackManifestCache = {
  read: (): PackManifestCacheEntry | null => null,
  write: (): void => {
    /* 无缓存可写 */
  },
};

/**
 * 进程内缓存口（**不落盘**）。
 *
 * why 只到「进程内」：本单不发明持久层（文件头「缓存挂点考据」）——
 *   这个实现只保证同一进程内多次读数口径一致；**重启即失**，不能当持久层用。
 */
export function createInMemoryPackManifestCache(): PackManifestCache {
  const store = new Map<string, PackManifestCacheEntry>();
  return {
    read: (key: string): PackManifestCacheEntry | null => store.get(key) ?? null,
    write: (key: string, entry: PackManifestCacheEntry): void => {
      store.set(key, entry);
    },
  };
}

// ============================================================================
// 读盘零件
// ============================================================================

/** 清单文件的读结果。 */
interface ManifestRead {
  /** 解析后的内容（读成功时；读失败时缺席）。 */
  readonly value?: unknown;
  /** 清单自称的版本（读得到且是字符串时）—— 缓存失效的比对依据。 */
  readonly declaredVersion?: string;
  /** 清单自称的包 id（读得到且是字符串时）。 */
  readonly declaredPackId?: string;
  /** 读失败的原因（读成功时缺席）。 */
  readonly failure?: PackManifestFallback;
}

/**
 * 读清单文件（**只读，不抛**）。
 * 缺文件 / 不是普通文件 / 超尺寸 / 读不了 / JSON 坏 ⇒ 记原因，不抛。
 */
function readManifestFile(manifestPath: string): ManifestRead {
  let stat: fs.Stats;
  try {
    stat = fs.statSync(manifestPath);
  } catch {
    return { failure: { code: 'manifest_missing', detail: `清单文件不存在：${manifestPath}` } };
  }
  if (!stat.isFile()) {
    return {
      failure: { code: 'manifest_missing', detail: `清单路径不是普通文件：${manifestPath}` },
    };
  }
  if (stat.size > PACK_MANIFEST_MAX_BYTES) {
    return {
      failure: {
        code: 'manifest_too_large',
        detail: `清单文件超尺寸上限，拒绝加载：${manifestPath}（${stat.size} > ${PACK_MANIFEST_MAX_BYTES} 字节）`,
      },
    };
  }
  let raw: string;
  try {
    raw = fs.readFileSync(manifestPath, 'utf8');
  } catch (error) {
    return {
      failure: {
        code: 'manifest_unreadable',
        detail: `清单文件读不了：${manifestPath}（${describe(error)}）`,
      },
    };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch (error) {
    return {
      failure: {
        code: 'manifest_invalid_json',
        detail: `清单文件 JSON 损坏：${manifestPath}（${describe(error)}）`,
      },
    };
  }
  const record = asRecord(parsed);
  const declaredVersion = record ? asString(record.version) : undefined;
  const declaredPackId = record ? asString(record.id) : undefined;
  return {
    value: parsed,
    ...(declaredVersion !== undefined ? { declaredVersion } : {}),
    ...(declaredPackId !== undefined ? { declaredPackId } : {}),
  };
}

/** 读缓存条目（**不抛**；抛了按「没有缓存」处理并记原因）。 */
function readCacheEntry(
  cache: PackManifestCache,
  key: string,
  fallbacks: PackManifestFallback[],
  logger: Logger,
): PackManifestCacheEntry | null {
  let entry: PackManifestCacheEntry | null;
  try {
    entry = cache.read(key);
  } catch (error) {
    const detail = `实例元数据缓存读不了（按没有缓存处理）：${describe(error)}`;
    fallbacks.push({ code: 'cache_unreadable', detail });
    logger(`[PackManifestLoader] ${detail}`);
    return null;
  }
  if (!entry) return null;
  if (!asRecord(entry) || !asString(entry.packId) || !asString(entry.version) || !entry.pack) {
    const detail = '实例元数据缓存条目形状不对（按没有缓存处理）';
    fallbacks.push({ code: 'cache_unreadable', detail });
    logger(`[PackManifestLoader] ${detail}`);
    return null;
  }
  return entry;
}

/** 写缓存条目（**不抛**；抛了只丢刷新，不影响本轮结果）。 */
function writeCacheEntry(
  cache: PackManifestCache,
  key: string,
  entry: PackManifestCacheEntry,
  logger: Logger,
): boolean {
  try {
    cache.write(key, entry);
    return true;
  } catch (error) {
    logger(
      `[PackManifestLoader] 实例元数据缓存写不进去（本轮不影响结果）：${describe(error)}`,
    );
    return false;
  }
}

// ============================================================================
// 对外：读清单 → 解析出这个副本用的包
// ============================================================================

/**
 * 读 `<项目根>/.stratix/pack.json` ⇒ 这个副本该用的**项目类型包**。
 *
 * 读取链（§I.2）：
 *   ① 清单文件存在且过 `validateProjectTypePack` ⇒ 用它（**不以缓存为来源、不落内置**）；
 *   ② 清单缺失 / 读不了 / JSON 坏 / 过不了校验 ⇒ 回落**实例元数据缓存**；
 *      缓存版本 ≠ 清单预期版本 ⇒ 缓存**失效**（不采用）；
 *   ③ 缓存也没有 ⇒ 回落**内置 dev 包**（`DEV_PROJECT_TYPE_PACK`）。
 *
 * 全程**不抛**：任何一级出问题都降级到下一级，原因写进返回值的 `fallbacks` 与日志。
 * 缓存的写入时机：**只有清单有效时**才写（那是唯一学到包内容的地方）；
 *   内置 dev 包永不写进缓存。
 *
 * @param projectRoot 项目根（绝对路径或相对路径都行，内部会 resolve）。
 * @param options 选项（副本 id / 缓存口 / 日志口）。
 */
export function readProjectTypePack(
  projectRoot: string,
  options: ReadProjectTypePackOptions = {},
): PackManifestResolution {
  const logger = options.logger ?? silentLogger;
  const cache = options.cache ?? noPackManifestCache;
  const root = path.resolve(projectRoot);
  const manifestPath = path.join(root, ...PACK_MANIFEST_RELATIVE_PATH.split('/'));
  const instanceId = asString(options.instanceId);
  const cacheKey = instanceId ?? root;
  const fallbacks: PackManifestFallback[] = [];

  // ── ① 清单文件 ──────────────────────────────────────────────────────────
  const manifest = readManifestFile(manifestPath);
  let manifestPack: ProjectTypePack | undefined;
  if (manifest.failure) {
    fallbacks.push(manifest.failure);
    logger(`[PackManifestLoader] ${manifest.failure.detail}`);
  } else {
    const validation = validateProjectTypePack(manifest.value);
    if (validation.ok && validation.pack) {
      manifestPack = validation.pack;
    } else {
      const detail = `清单没通过校验（${validation.errors.length} 条）：${formatPackErrors(validation.errors)}`;
      fallbacks.push({ code: 'manifest_invalid_pack', detail });
      logger(`[PackManifestLoader] ${detail}`);
    }
  }

  // ── ② 实例元数据缓存 ────────────────────────────────────────────────────
  // 清单命中时，缓存**只作版本维护**（不作来源）；清单不中时，缓存是第二级来源。
  const cached = readCacheEntry(cache, cacheKey, fallbacks, logger);

  if (manifestPack) {
    // 清单有效 ⇒ 来源就是清单；缓存里的内容一律不采用。
    const stale =
      cached !== null &&
      (cached.packId !== manifestPack.id || cached.version !== manifestPack.version);
    let refreshed = false;
    let staleDetail: string | undefined;
    if (stale) {
      staleDetail =
        `缓存版本 ${cached.packId}@${cached.version} ≠ 清单预期 ${manifestPack.id}@${manifestPack.version}` +
        '（配方升级）⇒ 缓存失效，按清单重读并刷新';
      logger(`[PackManifestLoader] ${staleDetail}`);
    }
    if (!cached || stale) {
      refreshed = writeCacheEntry(
        cache,
        cacheKey,
        { packId: manifestPack.id, version: manifestPack.version, pack: manifestPack },
        logger,
      );
    }
    return {
      pack: manifestPack,
      source: 'manifest',
      manifestPath,
      fallbacks,
      cacheStale: stale,
      ...(staleDetail !== undefined ? { cacheStaleDetail: staleDetail } : {}),
      cacheRefreshed: refreshed,
    };
  }

  // ── ② 清单不可用 ⇒ 回落缓存（版本对不上就当缓存失效）────────────────────
  let cacheStale = false;
  let cacheStaleDetail: string | undefined;
  if (cached) {
    const expectedVersion = manifest.declaredVersion;
    const expectedPackId = manifest.declaredPackId;
    const versionMismatch = expectedVersion !== undefined && cached.version !== expectedVersion;
    const packMismatch = expectedPackId !== undefined && cached.packId !== expectedPackId;
    if (versionMismatch || packMismatch) {
      cacheStale = true;
      cacheStaleDetail =
        `缓存版本 ${cached.packId}@${cached.version} ≠ 清单预期 ` +
        `${expectedPackId ?? '(未声明包 id)'}@${expectedVersion ?? '(未声明版本)'}` +
        '（配方升级）⇒ 缓存失效，不采用';
      fallbacks.push({ code: 'cache_stale', detail: cacheStaleDetail });
      logger(`[PackManifestLoader] ${cacheStaleDetail}`);
    } else {
      const validation = validateProjectTypePack(cached.pack);
      if (validation.ok && validation.pack) {
        return {
          pack: validation.pack,
          source: 'cache',
          manifestPath,
          fallbacks,
          cacheStale: false,
          cacheRefreshed: false,
        };
      }
      const detail = `缓存里的包过不了校验器（${validation.errors.length} 条）：${formatPackErrors(validation.errors)}`;
      fallbacks.push({ code: 'cache_invalid_pack', detail });
      logger(`[PackManifestLoader] ${detail}`);
    }
  } else if (!fallbacks.some((item) => item.code === 'cache_unreadable')) {
    fallbacks.push({
      code: 'cache_missing',
      detail: '实例元数据缓存里没有该副本的包记录',
    });
  }

  // ── ③ 两级都拿不到 ⇒ 内置 dev 包 ───────────────────────────────────────
  logger('[PackManifestLoader] 清单与缓存都拿不到 ⇒ 回落内置 dev 包');
  return {
    pack: DEV_PROJECT_TYPE_PACK,
    source: 'builtin',
    manifestPath,
    fallbacks,
    cacheStale,
    ...(cacheStaleDetail !== undefined ? { cacheStaleDetail } : {}),
    cacheRefreshed: false,
  };
}

/** 把校验错误压成一行人读文字（只取前三条 —— 报告要的是「哪条错了」，不是把错误全抄一遍）。 */
function formatPackErrors(
  errors: readonly { readonly path: string; readonly message: string }[],
): string {
  return errors
    .slice(0, 3)
    .map((error) => `${error.path === '' ? '(整包)' : error.path} ${error.message}`)
    .join('；');
}

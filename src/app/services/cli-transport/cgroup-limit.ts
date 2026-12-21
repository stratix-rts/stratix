/**
 * 文件职责：**worker 进程的 cgroup 内存限额**（@since task_1797552253533_23 · task_188 P0 防损）——
 *   把 gateway 派出的 worker（bwrap 沙箱里的 CLI 进程树）关进**独立子 cgroup**，
 *   设 memory.max / memory.high ⇒ 一个 worker 的内存尖峰不再和 gateway 抢同一个 cgroup，
 *   也不会把整机拖进 OOM 域。
 *
 * 依据（本单的唯一出处）：`reports/perf/rss-composition-2026-12-18.md` §2.5 P0 ——
 *   「单元无内存上限（memory.max=max），瞬时 worker 尖峰把 peak 推到 4.35 GiB」；
 *   同轮实测：worker 生命周期内单元 current 由 1.95 GiB 抬到 4.02 GiB（+1.6 GiB 来自 worker）。
 *
 * ============ 为什么是「子 cgroup」而不是单元级限额 ============
 *   单元级限额（给 stratix-autopilot.service 设 memory.max）会把 gateway 本体一起限住：
 *   gateway 自身常驻 ~1.9 GiB（含可回收页缓存），worker 尖峰再叠上去 ⇒ 要么阈值形同虚设，
 *   要么 gateway 自己先被 OOM 打死。**只限 worker** 才是 P0 的本意（隔离 OOM 域，不是限速）。
 *
 * ============ 落点怎么选（读宿主事实，不猜）============
 *   worker 由 gateway 直接 spawn ⇒ 它的 cgroup 继承自 gateway ⇒ 天然落在 gateway 的单元组里
 *   （实测：单元内 `nr_descendants 0` ⇒ gateway 与 worker 同层，这就是尖峰会互相顶的原因）。
 *   要把 worker 挪出去，就得有一个**可写、且已启用 memory 控制器**的父组。
 *   本模块从 `/proc/self/cgroup` 的**自身组**向上找**最近的**满足条件的祖先：
 *     ① 该组的 `cgroup.subtree_control` 已含 `memory`（子组才拿得到 memory.max）；
 *     ② 该组**没有直属进程**（cgroup v2 的「no internal process」约束）；
 *     ③ 该组**可写**（能 mkdir 子组）。
 *   实测本机：gateway 单元组自身 `subtree_control` 为空（单元组有 19 个直属进程 ⇒ 不能再加控制器），
 *   最近的合格祖先是 `app.slice` ⇒ worker 组落成**单元组的兄弟**（`app.slice/stratix-worker-*`），
 *   gateway 与既有服务都**不在**受限组里。
 *
 * ============ 为什么不用 systemd-run ============
 *   `systemd-run --user --unit=…` 会把 worker 变成 systemd 管的**独立服务**：worker 不再是
 *   gateway 的子进程 ⇒ ① stdout/stderr 要靠 `--pipe` 转发（多一层协议），
 *   ② **killTree 打不到它**（它不在 gateway 的进程树里）⇒ 超时/取消时收不干净，
 *   会留下「客户端被杀、服务还在跑」的孤儿 ⇒ 正是任务合同禁止的「无声挂死」。
 *   本机实测 `systemd-run --user --scope` 可用（DBus user bus 可达），但按上面两条**不采用**。
 *   cgroup fs 组装是唯一既保住「worker 仍是 gateway 的子进程」又给得出 memory.max 的路子。
 *
 * ============ 限额怎么落到 worker 头上 ============
 *   gateway 侧：先建组 + 写限额，再把**组目录**经环境变量交给这一轮 spawn。
 *   worker 侧：bwrap 内层守卫脚本（`pid-namespace-command.ts`）读该变量，把**自己**
 *   （ns 内 pid，内核按写者的 pidns 翻译）写进 `cgroup.procs` ⇒ 之后 exec 的命令与它的
 *   整棵子进程树都继承该组 ⇒ 限额只作用于 worker，不碰 gateway。
 *   写不进去 ⇒ **fail closed**（守卫非零退出）：宁可这一轮不跑，也不让 worker 无上限地跑。
 *
 * ============ 触发后怎么结算 ============
 *   **不发明平行状态**：限额触发时 worker 被冻结（memory.high 节流）或被 OOM killer 打死
 *   （memory.max 超限）⇒ 这一轮照既有语义结算（传输层的非零退出 / 既有超时口径）。
 *   本模块只负责**留痕**：把「为什么死的」连同 cgroup 证据（peak / events）写进既有日志口。
 *
 * ============ oomd 压力击杀（不是内核 OOM）============
 *   限额挡得住**内核 MEMCG 超限**，挡不住 **systemd-oomd 的内存压力击杀** ——
 *   后者看 PSI 压力、与 memory.max 无关（真机两单：exit=137，交付全绿却被杀，
 *   见 oomd-exemption.ts 的事故记录）。
 *   ⇒ 建组时**额外**给这个组打上 `user.oomd_omit`（systemd 的
 *   `ManagedOOMPreference=omit`，= 不作为 oomd 的击杀候选）。
 *   口径：豁免**只作用于本组**（不碰 app.slice / user.slice 的全局策略），
 *   豁免失败**不废掉限额**（限额照设、照生效），只留一条痕。
 *
 * 禁止事项：
 *   1. 发明平行的任务状态 / 新的失败码 —— 结算走既有语义；
 *   2. 把 gateway 主进程或既有服务挪进受限组 —— 受限组只装 worker；
 *   3. 沙箱能力不可用时静默降级 —— 必须留一条事件痕迹（不可静默）；
 *   4. 删宿主既有 cgroup —— 只创建/删除自己命名的那一个（`stratix-worker-` 前缀）。
 */

import { accessSync, constants as fsConstants, mkdirSync, readFileSync, rmdirSync, writeFileSync } from 'fs';
import path from 'path';

import { applyOomdKillExemption, type OomdExemptionResult, type OomdXattrPort } from './oomd-exemption';
import type { SpawnOptions, TransportEvent } from './transport';

/**
 * 被包装的 transport 形状（**结构上**等同于 app/services/task-service.ts 的 TaskTransportPort）。
 * why 不直接 import 那个类型：cli-transport 是**下层**（task-service 依赖它），
 *   反向 import 会成环。结构类型 ⇒ 两边自动同步，且下层不依赖上层。
 */
export interface WorkerCgroupLimitTransport {
  spawn(prompt: string, options?: SpawnOptions): AsyncIterable<TransportEvent>;
}

// ============================================================================
// 常量
// ============================================================================

/**
 * 环境变量名：**这一轮 worker 的 cgroup 目录**（gateway 注入 → 守卫脚本读它）。
 * why 走环境变量而不是 argv：argv 是「给 CLI 看的」（各家 CLI 的旗标语义各不相同，
 *   塞一个外来旗标会撞它们的参数解析）；环境变量是进程级的私有通道，且 CLI 侧读不到。
 *   守卫脚本读走后立刻 `unset` ⇒ CLI 看不到这个内部旋钮。
 */
export const WORKER_CGROUP_PATH_ENV_VAR = 'STRATIX_WORKER_CGROUP_PATH';

/** 环境变量名：限额总开关（`0` 关 / `1` 开；缺省开）。 */
export const WORKER_CGROUP_LIMIT_ENV_VAR = 'STRATIX_WORKER_CGROUP_LIMIT';

/** 环境变量名：memory.max（字节；支持 `3G` / `512M` / 纯字节）。 */
export const WORKER_CGROUP_MEMORY_MAX_ENV_VAR = 'STRATIX_WORKER_CGROUP_MEMORY_MAX';

/** 环境变量名：memory.high（字节；支持 `3G` / `512M` / 纯字节）。 */
export const WORKER_CGROUP_MEMORY_HIGH_ENV_VAR = 'STRATIX_WORKER_CGROUP_MEMORY_HIGH';

/** 运行时配置文件名（放在 Stratix 数据目录下；**免重启**改限额的唯一入口）。 */
export const WORKER_CGROUP_LIMIT_CONFIG_FILE = 'worker-cgroup-limit.json';

/** 缺省 memory.max：3 GiB（≈ 实测 worker 尖峰 1.6 GiB 的 1.9 倍 ⇒ 正常 worker 不受影响，跑飞了会被打死）。 */
export const DEFAULT_WORKER_MEMORY_MAX_BYTES = 3 * 1024 * 1024 * 1024;

/** 缺省 memory.high：2 GiB（超过就开始节流回收 ⇒ 早于 max 给出压力信号，不杀进程）。 */
export const DEFAULT_WORKER_MEMORY_HIGH_BYTES = 2 * 1024 * 1024 * 1024;

/** cgroup v2 挂载根（缺省；伪根仅供单测）。 */
export const CGROUP_ROOT_DEFAULT = '/sys/fs/cgroup';

/** worker 组名前缀（只允许删自己带这个前缀的组）。 */
export const WORKER_CGROUP_PREFIX = 'stratix-worker-';

/** 守卫脚本「没能进组」的标记（写到 stderr ⇒ 既有失败语义里能看见，不静默）。 */
export const CGROUP_JOIN_FAILED_MARKER = 'stratix-cgroup-join-failed';

/** 守卫脚本「没能进组」的退出码（与既有守卫的 41/42/43 不撞）。 */
export const CGROUP_JOIN_FAILED_EXIT = 44;

// ============================================================================
// 限额配置
// ============================================================================

/** 限额配置（缺省 = 防尖峰档）。 */
export interface WorkerMemoryLimitConfig {
  /** 是否启用限额（关 ⇒ 不建组、不设限，但**仍留痕**）。 */
  readonly enabled: boolean;
  /** memory.max（字节）。 */
  readonly memoryMaxBytes: number;
  /** memory.high（字节）。 */
  readonly memoryHighBytes: number;
  /** 关掉 / 配错的原因（留痕时写出来；缺省 = 正常启用）。 */
  readonly reason?: string;
}

/**
 * 解析字节数：纯数字 = 字节；`512M` / `2G` / `1.5GiB` = 带单位的值。
 * why 支持单位：运维在配置里写 `3G` 比写 `3221225472` 可读得多。
 * @returns 解析结果；非法 / 非正 ⇒ null（调用方如实回退，不猜）。
 */
export function parseByteSize(raw: string | undefined): number | null {
  if (raw === undefined) return null;
  const text = raw.trim();
  if (text.length === 0) return null;
  const match = /^(\d+(?:\.\d+)?)\s*([kmgt]?)(i?b?)$/i.exec(text);
  if (!match) return null;
  const amount = Number(match[1]);
  if (!Number.isFinite(amount) || amount <= 0) return null;
  const unit = (match[2] ?? '').toLowerCase();
  const scale =
    unit === 'k' ? 1024
    : unit === 'm' ? 1024 ** 2
    : unit === 'g' ? 1024 ** 3
    : unit === 't' ? 1024 ** 4
    : 1;
  const bytes = Math.floor(amount * scale);
  return Number.isSafeInteger(bytes) && bytes > 0 ? bytes : null;
}

/** 配置来源（都可注入 ⇒ 单测不必动 process.env）。 */
export interface WorkerMemoryLimitConfigSources {
  /** 环境变量来源（缺省 process.env）。 */
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** 运行时配置文件路径（给了才读；读不到 / 非法 ⇒ 如实忽略并留原因）。 */
  readonly configPath?: string | undefined;
  /** 文件读取口（单测注入）。 */
  readonly readFile?: (filePath: string) => string | null;
}

/**
 * 解析限额配置（环境变量 → 配置文件覆盖 → 缺省档）。
 *
 * 优先级：**配置文件 > 环境变量 > 缺省**。
 * why 文件优先：环境变量要重启 gateway 才生效，而限额是**防损开关**——
 *   真出事了要能立刻调小/调大，不能靠重启（重启本身就是一次事故现场）。
 *
 * 口径：
 *   - 开关 `STRATIX_WORKER_CGROUP_LIMIT`：缺省开；`0` 关；其它值 ⇒ 按开处理并留原因（不猜用户意图）。
 *   - `memory.high` 缺省 = max 的 2/3（缺省档下 3 GiB ⇒ 2 GiB）；显式给了就按给的来。
 *   - `memory.high` ≥ `memory.max` ⇒ 无意义（high 更宽就永远不节流）⇒ 如实夹到 max 以下。
 */
export function resolveWorkerMemoryLimitConfig(
  sources: WorkerMemoryLimitConfigSources = {}
): WorkerMemoryLimitConfig {
  const env = sources.env ?? process.env;
  const warnings: string[] = [];

  // —— 开关 ——
  const rawSwitch = env[WORKER_CGROUP_LIMIT_ENV_VAR];
  let enabled = true;
  if (rawSwitch !== undefined && rawSwitch.trim().length > 0) {
    const text = rawSwitch.trim();
    if (text === '0') enabled = false;
    else if (text !== '1') warnings.push(`${WORKER_CGROUP_LIMIT_ENV_VAR} 取值非法（只认 0/1），已按开处理`);
  }

  // —— 限额值 ——
  let memoryMaxBytes = DEFAULT_WORKER_MEMORY_MAX_BYTES;
  const rawMax = env[WORKER_CGROUP_MEMORY_MAX_ENV_VAR];
  if (rawMax !== undefined && rawMax.trim().length > 0) {
    const parsed = parseByteSize(rawMax);
    if (parsed === null) warnings.push(`${WORKER_CGROUP_MEMORY_MAX_ENV_VAR} 取值非法，已按缺省 ${DEFAULT_WORKER_MEMORY_MAX_BYTES} 处理`);
    else memoryMaxBytes = parsed;
  }
  let memoryHighBytes = Math.floor((memoryMaxBytes * 2) / 3);
  const rawHigh = env[WORKER_CGROUP_MEMORY_HIGH_ENV_VAR];
  if (rawHigh !== undefined && rawHigh.trim().length > 0) {
    const parsed = parseByteSize(rawHigh);
    if (parsed === null) warnings.push(`${WORKER_CGROUP_MEMORY_HIGH_ENV_VAR} 取值非法，已按缺省处理`);
    else memoryHighBytes = parsed;
  }
  // high 比 max 还宽 ⇒ 永远不会节流（等于没设 high）⇒ 夹到 max 以下。
  if (memoryHighBytes >= memoryMaxBytes) memoryHighBytes = Math.max(1, Math.floor(memoryMaxBytes / 2));

  // —— 配置文件覆盖（免重启调限额）——
  let configPath = sources.configPath;
  if (configPath === undefined) {
    const dataDir = env.STRATIX_DATA_DIR;
    if (dataDir !== undefined && dataDir.trim().length > 0) {
      configPath = path.join(dataDir.trim(), WORKER_CGROUP_LIMIT_CONFIG_FILE);
    }
  }
  if (configPath !== undefined) {
    const readFile = sources.readFile ?? ((filePath: string): string | null => {
      try {
        return readFileSync(filePath, 'utf8');
      } catch {
        return null;
      }
    });
    const raw = readFile(configPath);
    if (raw !== null) {
      try {
        const parsed = JSON.parse(raw) as Record<string, unknown>;
        if (typeof parsed.enabled === 'boolean') enabled = parsed.enabled;
        if (typeof parsed.memoryMaxBytes === 'number' && Number.isFinite(parsed.memoryMaxBytes) && parsed.memoryMaxBytes > 0) {
          memoryMaxBytes = Math.floor(parsed.memoryMaxBytes);
        }
        if (typeof parsed.memoryHighBytes === 'number' && Number.isFinite(parsed.memoryHighBytes) && parsed.memoryHighBytes > 0) {
          memoryHighBytes = Math.floor(parsed.memoryHighBytes);
        }
      } catch (error) {
        warnings.push(`限额配置文件解析失败（已忽略）：${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }

  if (memoryHighBytes >= memoryMaxBytes) memoryHighBytes = Math.max(1, Math.floor(memoryMaxBytes / 2));

  return {
    enabled,
    memoryMaxBytes,
    memoryHighBytes,
    ...(warnings.length > 0 ? { reason: warnings.join('；') } : {}),
  };
}

// ============================================================================
// 宿主 cgroup 事实
// ============================================================================

/** cgroup 限额的可用性结论。 */
export interface CgroupLimitAvailability {
  /** 能不能限（false ⇒ 保持现状不设限，但**必须留痕**）。 */
  readonly available: boolean;
  /** 不可用的原因（available 时为 null）。 */
  readonly reason: string | null;
  /** 采用的组装方式（cgroupfs / systemd-run 二选一；本单只实现 cgroupfs）。 */
  readonly method: 'cgroupfs' | 'systemd-run' | null;
  /** 用来建子组的父组（**统一层级**路径，如 `/user.slice/…/app.slice`）。 */
  readonly parentPath: string | null;
  /** 父组在宿主上的绝对路径（读事实用）。 */
  readonly parentMountPath: string | null;
}

/** 可用性探测的可注入口（单测不必碰真宿主）。 */
export interface CgroupLimitAvailabilityOptions {
  readonly platform?: NodeJS.Platform;
  /** cgroup v2 挂载根（缺省 `/sys/fs/cgroup`）。 */
  readonly cgroupRoot?: string;
  /** 自身 cgroup 路径（缺省读 `/proc/self/cgroup`）。 */
  readonly selfCgroupPath?: string | null;
  /** 目录可写探测（缺省 accessSync）。 */
  readonly canWrite?: (dir: string) => boolean;
}

/** 读自身 cgroup 路径（统一层级；v1 或读不到 ⇒ null）。 */
export function readSelfCgroupPath(procRoot = '/proc/self/cgroup'): string | null {
  let raw: string;
  try {
    raw = readFileSync(procRoot, 'utf8');
  } catch {
    return null;
  }
  for (const line of raw.split('\n')) {
    const text = line.trim();
    if (text.length === 0) continue;
    // v2 形态：`0::/path`；v1 形态：`12:memory:/path`（本单只认 v2）。
    const match = /^0::(\/.*)$/.exec(text);
    if (match) return match[1] as string;
  }
  return null;
}

/** 读一个 cgroup 目录下的文本文件（读不到 ⇒ null）。 */
function readCgroupFile(mountPath: string, file: string): string | null {
  try {
    return readFileSync(path.join(mountPath, file), 'utf8');
  } catch {
    return null;
  }
}

/** 目录是否存在且可写。 */
function isWritableDir(dir: string): boolean {
  try {
    accessSync(dir, fsConstants.W_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * 探测「能不能给 worker 单独限一份内存」。
 *
 * 口径（逐条都是读宿主事实，不猜）：
 *   ① 平台必须是 Linux（cgroup v2 是 Linux 内核接口）；
 *   ② 必须是 **cgroup v2**（`<root>/cgroup.controllers` 存在 ⇒ 统一层级）；
 *   ③ 必须找得到一个**可写、已启用 memory 控制器、无直属进程**的祖先组做父组。
 *      找不到 ⇒ 不可用（保持现状不设限 + 留痕）。
 *
 * why 找**最近的**合格祖先：离 worker 越近 ⇒ 受限组越贴近真实运行位置，
 *   越不会误伤宿主的其它服务（本机会落在 `app.slice` ⇒ worker 组与 gateway 单元组是兄弟）。
 */
export function detectCgroupLimitAvailability(
  options: CgroupLimitAvailabilityOptions = {}
): CgroupLimitAvailability {
  const platform = options.platform ?? process.platform;
  if (platform !== 'linux') {
    return {
      available: false,
      reason: `当前平台 ${platform} 不支持 cgroup v2 限额`,
      method: null,
      parentPath: null,
      parentMountPath: null,
    };
  }
  const cgroupRoot = options.cgroupRoot ?? CGROUP_ROOT_DEFAULT;
  const controllers = readCgroupFile(cgroupRoot, 'cgroup.controllers');
  if (controllers === null) {
    return {
      available: false,
      reason: `未检测到 cgroup v2（${cgroupRoot}/cgroup.controllers 不可读）`,
      method: null,
      parentPath: null,
      parentMountPath: null,
    };
  }
  const selfPath = options.selfCgroupPath !== undefined ? options.selfCgroupPath : readSelfCgroupPath();
  if (selfPath === null) {
    return {
      available: false,
      reason: '读不到自身 cgroup 路径（/proc/self/cgroup）',
      method: null,
      parentPath: null,
      parentMountPath: null,
    };
  }
  const canWrite = options.canWrite ?? isWritableDir;

  // 候选 = 自身组 + 逐级祖先（不含根 cgroup：根组是粗粒度共享层，绝不往里塞 worker 组）。
  const segments = selfPath.split('/').filter((segment) => segment.length > 0);
  const candidates: string[] = [];
  for (let depth = segments.length; depth > 0; depth -= 1) {
    candidates.push(`/${segments.slice(0, depth).join('/')}`);
  }

  for (const candidate of candidates) {
    const mountPath = path.join(cgroupRoot, candidate);
    // ① 已启用 memory 控制器（子组才拿得到 memory.max）。
    const subtree = readCgroupFile(mountPath, 'cgroup.subtree_control');
    if (subtree === null || !subtree.trim().split(/\s+/).includes('memory')) continue;
    // ② 无直属进程（cgroup v2 的「no internal process」约束）。
    const procs = readCgroupFile(mountPath, 'cgroup.procs');
    if (procs === null || procs.trim().length > 0) continue;
    // ③ 可写（能 mkdir 子组）。
    if (!canWrite(mountPath)) continue;
    return {
      available: true,
      reason: null,
      method: 'cgroupfs',
      parentPath: candidate,
      parentMountPath: mountPath,
    };
  }
  return {
    available: false,
    reason:
      '找不到可承载 worker 子组的父 cgroup（需要：已启用 memory 控制器 + 无直属进程 + 可写）',
    method: null,
    parentPath: null,
    parentMountPath: null,
  };
}

// ============================================================================
// 建组 / 证据 / 清理
// ============================================================================

/** 建组结果。 */
export interface WorkerCgroupHandle {
  /** 建组并设限是否成功。 */
  readonly ok: boolean;
  /** 统一层级路径（如 `/user.slice/…/app.slice/stratix-worker-x`）。 */
  readonly cgroupPath: string | null;
  /** 宿主绝对路径（读写事实用）。 */
  readonly mountPath: string | null;
  /** 实际写入的 memory.max（字节）。 */
  readonly memoryMaxBytes: number | null;
  /** 实际写入的 memory.high（字节）。 */
  readonly memoryHighBytes: number | null;
  /** 失败原因（ok 时为 null）。 */
  readonly reason: string | null;
  /**
   * oomd 压力击杀的**豁免**结果（@since task_1797812985830_6）——
   *   没给 ⇒ 这条路径没做豁免（老调用方 / 单测替身）。
   *   豁免失败**不影响**限额（memory.max / high 照设照生效），只是这轮 worker
   *   仍暴露在 systemd-oomd 的压力击杀下（留痕里写明）。
   */
  readonly oomdExemption?: OomdExemptionResult;
}

/** 建组参数。 */
export interface CreateWorkerCgroupOptions {
  /** 父组（统一层级路径；由 {@link detectCgroupLimitAvailability} 给出）。 */
  readonly parentPath: string;
  /** 组名（不含前缀；调用方给任务维度的名字）。 */
  readonly name: string;
  /** memory.max（字节）。 */
  readonly memoryMaxBytes: number;
  /** memory.high（字节）。 */
  readonly memoryHighBytes: number;
  /** cgroup v2 挂载根。 */
  readonly cgroupRoot?: string;
  /**
   * 是否写 `memory.oom.group=1`（缺省 true）。
   * why 要写：memory.max 超限时内核默认只杀组里**一个**进程（可能是 CLI 的子进程）⇒
   *   CLI 本体可能还活着、任务半死不活地耗着；`oom.group=1` ⇒ **整组**被杀 ⇒
   *   这一轮干净地走到既有失败语义（不再有「半死不活」的挂死）。
   */
  readonly oomGroup?: boolean;
  /**
   * 是否给这个组打 **oomd 不作为候选** 的标记（`user.oomd_omit`；缺省 true）。
   * why 默认开：systemd-oomd 的压力击杀与 memory.max 无关（真机两单 exit=137 的根因），
   *   限额挡不住它 ⇒ 限额与豁免**成对**才有意义（限额防跑飞，豁免防被杀）。
   */
  readonly oomdExempt?: boolean;
  /** 扩展属性端口（单测注入假实现；缺省 = 真实实现）。 */
  readonly oomdXattr?: OomdXattrPort;
  /** 日志口（豁免留痕用；缺省静默）。 */
  readonly logger?: (line: string) => void;
}

/**
 * 建 worker 组并设限额。
 * why 分步写 + 每步读回：写进去了不等于生效（伪文件系统 / 权限 / 控制器没到位都会静默失败），
 *   读回确认是唯一能说「限额真的生效了」的方式。
 */
export function createWorkerCgroup(options: CreateWorkerCgroupOptions): WorkerCgroupHandle {
  const cgroupRoot = options.cgroupRoot ?? CGROUP_ROOT_DEFAULT;
  const groupName = options.name.startsWith(WORKER_CGROUP_PREFIX)
    ? options.name
    : `${WORKER_CGROUP_PREFIX}${options.name}`;
  const cgroupPath = `${options.parentPath.replace(/\/$/, '')}/${groupName}`;
  const mountPath = path.join(cgroupRoot, cgroupPath);

  try {
    mkdirSync(mountPath, { recursive: false });
  } catch (error) {
    return {
      ok: false,
      cgroupPath: null,
      mountPath: null,
      memoryMaxBytes: null,
      memoryHighBytes: null,
      reason: `建组失败（${mountPath}）：${error instanceof Error ? error.message : String(error)}`,
    };
  }

  const fail = (reason: string): WorkerCgroupHandle => {
    // 建了一半就失败 ⇒ 把组撤掉（不留空壳骗人），并如实报原因。
    try {
      rmdirSync(mountPath);
    } catch {
      /* 撤不掉就留着（空组不占内存）；不假装撤掉了。 */
    }
    return {
      ok: false,
      cgroupPath: null,
      mountPath: null,
      memoryMaxBytes: null,
      memoryHighBytes: null,
      reason,
    };
  };

  const writes: Array<[string, string]> = [
    ['memory.max', String(options.memoryMaxBytes)],
    ['memory.high', String(options.memoryHighBytes)],
  ];
  if (options.oomGroup !== false) {
    // 没有这个伪文件（老内核）⇒ 跳过，不算失败（max 仍然生效）。
    if (readCgroupFile(mountPath, 'memory.oom.group') !== null) writes.push(['memory.oom.group', '1']);
  }
  for (const [file, value] of writes) {
    try {
      writeFileSync(path.join(mountPath, file), value, 'utf8');
    } catch (error) {
      return fail(`写 ${file} 失败：${error instanceof Error ? error.message : String(error)}`);
    }
  }

  // 读回确认（限额真的生效，而不是「写了个文件就算数」）。
  const readBackMax = readCgroupFile(mountPath, 'memory.max');
  const readBackHigh = readCgroupFile(mountPath, 'memory.high');
  if (readBackMax === null || readBackHigh === null) {
    return fail('限额写入后读不回来（cgroup 事实不可读）');
  }
  if (readBackMax.trim() !== String(options.memoryMaxBytes) || readBackHigh.trim() !== String(options.memoryHighBytes)) {
    return fail(
      `限额读回不一致（max=${readBackMax.trim()} high=${readBackHigh.trim()}，期望 max=${options.memoryMaxBytes} high=${options.memoryHighBytes}）`
    );
  }

  // —— oomd 压力击杀豁免（@since task_1797812985830_6）——
  //   限额只防内核 MEMCG 超限；systemd-oomd 的**压力**击杀与 memory.max 无关
  //   （真机两单：exit=137、交付全绿、限额未触）⇒ 给本组打 `user.oomd_omit`。
  //   fail soft：豁免失败**不废掉限额**（memory.max / high 照设照生效），
  //   但必须留痕（这轮 worker 仍暴露在 oomd 压力击杀下）。
  const oomdExemption =
    options.oomdExempt === false
      ? { applied: false, method: 'skipped', reason: '按调用方要求跳过 oomd 豁免' }
      : applyOomdKillExemption(mountPath, {
          ...(options.oomdXattr !== undefined ? { xattr: options.oomdXattr } : {}),
          ...(options.logger !== undefined ? { logger: options.logger } : {}),
        });

  return {
    ok: true,
    cgroupPath,
    mountPath,
    memoryMaxBytes: options.memoryMaxBytes,
    memoryHighBytes: options.memoryHighBytes,
    reason: null,
    oomdExemption,
  };
}

/** cgroup 内存证据（事后取证）。 */
export interface WorkerCgroupEvidence {
  /** memory.max 的原始值（`max` = 不限）。 */
  readonly memoryMax: string | null;
  /** memory.high 的原始值。 */
  readonly memoryHigh: string | null;
  /** 当前占用（字节）。 */
  readonly memoryCurrent: number | null;
  /** 峰值（字节）。 */
  readonly memoryPeak: number | null;
  /** memory.events 计数。 */
  readonly events: {
    readonly low: number;
    readonly high: number;
    readonly max: number;
    readonly oom: number;
    readonly oomKill: number;
  };
  /** 触发判定（none = 没触发）。 */
  readonly triggered: 'none' | 'high' | 'max' | 'oom' | 'oom_kill';
}

/**
 * 读 cgroup 内存证据（限额有没有被撞到、峰值多少）。
 * @param mountPath 组目录的宿主绝对路径；读不到 ⇒ null（如实「没有证据」，不编）。
 */
export function readWorkerCgroupEvidence(mountPath: string): WorkerCgroupEvidence | null {
  const memoryMax = readCgroupFile(mountPath, 'memory.max');
  const memoryHigh = readCgroupFile(mountPath, 'memory.high');
  if (memoryMax === null && memoryHigh === null) return null;
  const current = readCgroupFile(mountPath, 'memory.current');
  const peak = readCgroupFile(mountPath, 'memory.peak');
  const eventsRaw = readCgroupFile(mountPath, 'memory.events');
  const events = { low: 0, high: 0, max: 0, oom: 0, oomKill: 0 };
  if (eventsRaw !== null) {
    for (const line of eventsRaw.split('\n')) {
      const match = /^(\w+)\s+(\d+)$/.exec(line.trim());
      if (!match) continue;
      const key = match[1] as string;
      const value = Number(match[2]);
      if (key === 'low') events.low = value;
      else if (key === 'high') events.high = value;
      else if (key === 'max') events.max = value;
      else if (key === 'oom') events.oom = value;
      else if (key === 'oom_kill') events.oomKill = value;
    }
  }
  const triggered: WorkerCgroupEvidence['triggered'] =
    events.oomKill > 0 ? 'oom_kill'
    : events.oom > 0 ? 'oom'
    : events.max > 0 ? 'max'
    : events.high > 0 ? 'high'
    : 'none';
  return {
    memoryMax: memoryMax?.trim() ?? null,
    memoryHigh: memoryHigh?.trim() ?? null,
    memoryCurrent: current === null ? null : Number(current.trim()),
    memoryPeak: peak === null ? null : Number(peak.trim()),
    events,
    triggered,
  };
}

/** 清理结果。 */
export interface WorkerCgroupCleanupResult {
  /** 组是否已经撤掉。 */
  readonly removed: boolean;
  /** 没撤掉的原因（如实）。 */
  readonly reason: string | null;
}

/**
 * 撤掉自己建的 worker 组。
 * why 只删自己建的：`rmdir` 只在组**空**时成功（非空 ⇒ 有进程还在组里 ⇒ 撤不掉，这是事实）。
 */
export function cleanupWorkerCgroup(mountPath: string): WorkerCgroupCleanupResult {
  try {
    rmdirSync(mountPath);
    return { removed: true, reason: null };
  } catch (error) {
    return {
      removed: false,
      reason: `撤组失败（${mountPath}）：${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

/**
 * 组名（任务维度）：从任务工作区路径里取任务号，取不到就用进程号 + 计数兜底。
 * why 名字里要带任务号：事后在宿主上 `ls /sys/fs/cgroup/...` 能一眼看出这是哪一轮的组。
 */
export function buildWorkerCgroupName(
  taskId: string | undefined,
  fallbackSeed: string
): string {
  const sanitized = (taskId ?? '').replace(/[^A-Za-z0-9_.-]/g, '');
  if (sanitized.length > 0) return sanitized;
  return fallbackSeed.replace(/[^A-Za-z0-9_.-]/g, '') || 'unnamed';
}

/** 从任务工作区路径里取任务号（`…/task-workspaces/task_123_45/worktree` ⇒ `task_123_45`）。 */
export function taskIdFromWorkspacePath(workspacePath: string | undefined): string | undefined {
  if (workspacePath === undefined) return undefined;
  const segments = workspacePath.split('/').filter((segment) => segment.length > 0);
  for (let index = segments.length - 1; index >= 0; index -= 1) {
    const segment = segments[index] as string;
    if (segment.startsWith('task')) return segment;
  }
  return undefined;
}

// ============================================================================
// 接线：把 transport 包上限额
// ============================================================================

/** 接线参数。 */
export interface WorkerCgroupLimitTransportOptions {
  /** 日志口（留痕用；缺省静默——但调用方（gateway）总会给）。 */
  readonly logger?: (line: string) => void;
  /** 限额配置（缺省 = 从环境变量 + 配置文件解析）。 */
  readonly config?: WorkerMemoryLimitConfig;
  /** Stratix 数据目录（配置文件落点）。 */
  readonly dataDir?: string;
  /** 可用性探测口（单测注入）。 */
  readonly detectAvailability?: (options: CgroupLimitAvailabilityOptions) => CgroupLimitAvailability;
  /** 建组口（单测注入）。 */
  readonly createCgroup?: (options: CreateWorkerCgroupOptions) => WorkerCgroupHandle;
  /** 读证据口（单测注入）。 */
  readonly readEvidence?: (mountPath: string) => WorkerCgroupEvidence | null;
  /** 撤组口（单测注入）。 */
  readonly cleanup?: (mountPath: string) => WorkerCgroupCleanupResult;
  /** 组名种子（缺省 = 进程号 + 单调计数）。 */
  readonly nameSeed?: string;
  /** 平台覆盖（测试用；缺省取当前进程平台）。 */
  readonly platform?: NodeJS.Platform;
  /** cgroup v2 挂载根覆盖（测试用；缺省 `/sys/fs/cgroup`）。 */
  readonly cgroupRoot?: string;
}

/** 留痕前缀（既有日志口上的稳定前缀，便于运维 grep）。 */
export const CGROUP_LIMIT_TRAIL_PREFIX = '[worker-cgroup-limit]';

let cgroupNameCounter = 0;

/**
 * 把一条 transport 包上「worker 内存限额」。
 *
 * 口径（逐条都有理由）：
 *   - **限额不可用**（平台不支持 / 没有可写父组 / 建组失败）⇒ **保持现状不设限**，
 *     但**必须留一条痕迹**（不可静默）：运维要能看见「这轮没限上」，而不是以为限上了。
 *   - 限额可用 ⇒ 建组 + 设限 + 把组目录交给这一轮 spawn（经环境变量 → 守卫脚本进组）。
 *   - 这一轮结束后读 cgroup 证据 ⇒ 撞过限额就留痕（带原因：high 节流 / max 超限 / oom_kill）。
 *   - **不发明平行的任务状态**：worker 被 OOM 打死或被冻结 ⇒ 这一轮照既有语义结算
 *     （传输层的非零退出 / 既有超时口径）；本包装只负责把「为什么死的」写进日志。
 *
 * ============ R2 返修：包装**只换 spawn**，其余成员逐字透传 ============
 * （@since task_1797553535567_29 · 承接 R1 task_1797552253533_23）
 *
 * R1 把整条 transport 换成了 `{ spawn }` ⇒ `CliTransport` 上的 `kind` / `binary` /
 *   `buildArgs` **全丢了** ⇒ 预演口（`buildArgs`）与 argv 合同（task_219 的逐字 argv）
 *   当场破掉：`task-execution-adapter-options.test.ts` 五红
 *   （`transport.buildArgs is not a function`）。
 *
 * 口径：**cgroup 限额只在最终 spawn 组装层介入** ⇒
 *   - 只拦 `spawn`（往 spawn options 里注入这一轮的 cgroup 组目录）；
 *   - 其余成员（`kind` / `binary` / `buildArgs`）**从原对象原样带过去**：
 *     不重建、不改写、不包一层 ⇒ **argv 合同逐字不变**（`buildArgs` 仍是同一个函数的引用）。
 *
 * why 用「同原型 + 拷自有属性」而不是对象展开 `{ ...transport }`：
 *   展开只搬**自有可枚举**属性 ⇒ 若哪天 transport 变成类实例（原型方法），
 *   `buildArgs` 会被静默丢掉 ⇒ 同一个坑再踩一次。保留原型链 ⇒ 方法不丢。
 */
export function wrapTransportWithWorkerCgroupLimit<T extends WorkerCgroupLimitTransport>(
  transport: T,
  options: WorkerCgroupLimitTransportOptions = {}
): Omit<T, 'spawn'> & WorkerCgroupLimitTransport {
  const logger = options.logger ?? ((): void => { /* 缺省静默 */ });
  const detectAvailability = options.detectAvailability ?? detectCgroupLimitAvailability;
  const createCgroup = options.createCgroup ?? createWorkerCgroup;
  const readEvidence = options.readEvidence ?? readWorkerCgroupEvidence;
  const cleanup = options.cleanup ?? cleanupWorkerCgroup;
  let unavailableLogged = false;

  const wrappedSpawn = (
    prompt: string,
    spawnOptions?: SpawnOptions
  ): AsyncIterable<TransportEvent> => ({
    async *[Symbol.asyncIterator](): AsyncIterator<TransportEvent> {
      const config = options.config ?? resolveWorkerMemoryLimitConfig({
        ...(options.dataDir !== undefined
          ? { configPath: path.join(options.dataDir, WORKER_CGROUP_LIMIT_CONFIG_FILE) }
          : {}),
      });
      if (!config.enabled) {
        if (!unavailableLogged) {
          unavailableLogged = true;
          logger(`${CGROUP_LIMIT_TRAIL_PREFIX} disabled 限额未启用（保持现状不设限）：${config.reason ?? '按配置关闭'}`);
        }
        yield* transport.spawn(prompt, spawnOptions);
        return;
      }
      const availability = detectAvailability({
        ...(options.platform !== undefined ? { platform: options.platform } : {}),
        ...(options.cgroupRoot !== undefined ? { cgroupRoot: options.cgroupRoot } : {}),
      });
      if (!availability.available || availability.parentPath === null) {
        if (!unavailableLogged) {
          unavailableLogged = true;
          logger(
            `${CGROUP_LIMIT_TRAIL_PREFIX} unavailable 沙箱能力不可用，保持现状不设限：${availability.reason ?? '未知原因'}`
          );
        }
        yield* transport.spawn(prompt, spawnOptions);
        return;
      }

      cgroupNameCounter += 1;
      const taskId = taskIdFromWorkspacePath(spawnOptions?.workspace?.path);
      const name = buildWorkerCgroupName(
        taskId,
        options.nameSeed ?? `p${process.pid}-${cgroupNameCounter}`
      );
      const handle = createCgroup({
        parentPath: availability.parentPath,
        name,
        memoryMaxBytes: config.memoryMaxBytes,
        memoryHighBytes: config.memoryHighBytes,
        // 豁免的留痕走既有日志口（运维一条 grep 就能看到「这轮豁免上没」）。
        logger,
      });
      if (!handle.ok || handle.mountPath === null) {
        if (!unavailableLogged) {
          unavailableLogged = true;
          logger(`${CGROUP_LIMIT_TRAIL_PREFIX} unavailable 建组失败，保持现状不设限：${handle.reason ?? '未知原因'}`);
        }
        yield* transport.spawn(prompt, spawnOptions);
        return;
      }
      logger(
        `${CGROUP_LIMIT_TRAIL_PREFIX} applied cgroup=${handle.cgroupPath} memory.max=${handle.memoryMaxBytes} memory.high=${handle.memoryHighBytes} oomd-exempt=${handle.oomdExemption?.applied === true ? 'yes' : `no（${handle.oomdExemption?.reason ?? '未知原因'}）`}`
      );

      const env: Record<string, string> = {
        ...(spawnOptions?.env ?? {}),
        [WORKER_CGROUP_PATH_ENV_VAR]: handle.mountPath,
      };
      let joinFailed = false;
      try {
        for await (const event of transport.spawn(prompt, { ...(spawnOptions ?? {}), env })) {
          if (JSON.stringify(event).includes(CGROUP_JOIN_FAILED_MARKER)) joinFailed = true;
          yield event;
        }
      } finally {
        const evidence = readEvidence(handle.mountPath);
        if (joinFailed) {
          logger(
            `${CGROUP_LIMIT_TRAIL_PREFIX} join-failed worker 没能进组（守卫 fail closed）：cgroup=${handle.cgroupPath}`
          );
        }
        if (evidence !== null && evidence.triggered !== 'none') {
          logger(
            `${CGROUP_LIMIT_TRAIL_PREFIX} triggered reason=${evidence.triggered} cgroup=${handle.cgroupPath} peak=${evidence.memoryPeak ?? 'unknown'} events.max=${evidence.events.max} events.oom=${evidence.events.oom} events.oom_kill=${evidence.events.oomKill} events.high=${evidence.events.high}`
          );
        }
        const cleanupResult = cleanup(handle.mountPath);
        if (!cleanupResult.removed) {
          logger(`${CGROUP_LIMIT_TRAIL_PREFIX} cleanup-failed ${cleanupResult.reason ?? '未知原因'}`);
        }
      }
    },
  });

  // —— 只换 spawn；其余成员从原对象原样带过去（R2 返修：argv 合同逐字不变）——
  return Object.assign(
    Object.create(Object.getPrototypeOf(transport) as object) as Record<string, unknown>,
    transport as unknown as Record<string, unknown>,
    { spawn: wrappedSpawn }
  ) as unknown as Omit<T, 'spawn'> & WorkerCgroupLimitTransport;
}

/**
 * 文件职责：**一轮 worker 的 cgroup 隔离作用域**（@since task_1797563324201_20 · #211 覆盖面缺口）——
 *   把 #211（task_1797552253533_23）的「建组 + 设限 + 把组交给这一轮 spawn」这套动作
 *   抽成**可复用的一段**，让**openclaw 通道**也能用同一套限额与同一套留痕。
 *
 * 依据（本单的唯一出处）：reports/capability/2026-12-18-deb9fe9f-release-acceptance.md §1.1/§1.3 ——
 *   openclaw 通道的 worker 进程跑在 `openclaw-gateway.service` 的 cgroup 内（memory.max=max，无限额），
 *   #211 的隔离单元在实机上只看到 CLI 探针在用 ⇒ **openclaw 通道是 #211 的覆盖面缺口**。
 *
 * ============ 为什么是「作用域」而不是又一份包装 ============
 *   #211 的既有实现是 `wrapTransportWithWorkerCgroupLimit`（包住 transport 的 spawn）——
 *   那条路覆盖**执行环**（task-execution → transport 工厂）派出的所有 CLI。
 *   但**真唤醒路径**（app/services/wake-adapter.ts）**不经过 transport**：它自己拼 bwrap argv、
 *   自己经 ProcessFactory 起进程 ⇒ #211 的包装够不着它 ⇒ 那一路的 openclaw worker
 *   （`openclaw agent exec`，agent 循环 + 它起的 shell 都在这一棵树里）**至今没有进过隔离组**。
 *   本模块把「一轮 ⇒ 一个组」这段抽出来，两条路共用同一份限额解析、同一份建组、同一份留痕口径。
 *
 * ============ 限额数值口径（不许放宽）============
 *   走 `resolveWorkerMemoryLimitConfig`（与 CLI 通道**同一份**解析：环境变量 → 运行时配置文件 →
 *   缺省档）⇒ 缺省 memory.max = 3 GiB / memory.high = 2 GiB，与 CLI 通道逐字一致。
 *   本模块**不提供**更宽的档位；「按角色可配」由配置文件里的同一套数值承担（不开新口径）。
 *
 * ============ 三条纪律 ============
 *   1. **不留名不副实**：作用域没建起来 ⇒ 一律**留痕**（logger 明确写「没限上 + 原因」），
 *      绝不静默按「已限上」记账；
 *   2. **守卫进组 fail closed 仍是上游纪律**：守卫脚本（pid-namespace-command.ts）写不进
 *      `cgroup.procs` ⇒ 退出码 44（这一轮不跑）。本模块**不改**那条纪律，只保证组目录在
 *      只读根沙箱里**可写**（否则守卫必然写不进去 ⇒ 每轮都撞 44）；
 *   3. **不发明平行的状态**：限额触发 / 守卫 fail closed 都按**既有**语义结算
 *      （传输层的非零退出 / 既有超时口径），本模块只负责留痕与撤组。
 *
 * 禁止事项：
 *   1. 把 gateway 主进程或既有服务挪进受限组 —— 受限组只装 worker；
 *   2. 删宿主既有 cgroup —— 只创建/删除自己命名的那一个（`stratix-worker-` 前缀）；
 *   3. 换一个更宽松的缺省限额 —— 数值口径归 cgroup-limit.ts 一处说了算。
 */

import { writeFileSync } from 'fs';
import path from 'path';

import {
  buildWorkerCgroupName,
  cleanupWorkerCgroup,
  createWorkerCgroup,
  detectCgroupLimitAvailability,
  readWorkerCgroupEvidence,
  resolveWorkerMemoryLimitConfig,
  WORKER_CGROUP_LIMIT_CONFIG_FILE,
  WORKER_CGROUP_PATH_ENV_VAR,
  type CgroupLimitAvailability,
  type CgroupLimitAvailabilityOptions,
  type CreateWorkerCgroupOptions,
  type WorkerCgroupCleanupResult,
  type WorkerCgroupEvidence,
  type WorkerCgroupHandle,
  type WorkerMemoryLimitConfig,
} from './cgroup-limit';

/** 留痕前缀（与 #211 同一前缀 ⇒ 运维一条 grep 就能看全所有 cgroup 痕迹）。 */
const TRAIL_PREFIX = '[worker-cgroup-limit]';

// ============================================================================
// 作用域
// ============================================================================

/** 作用域的输入（调用方给「这一轮是谁」；其余口径归本模块）。 */
export interface WorkerCgroupScopeInput {
  /** 任务号（进组名 ⇒ 事后在宿主上能一眼看出这是哪一轮的组）。 */
  readonly taskId?: string;
  /** 组名兜底种子（任务号取不到时用）。 */
  readonly nameSeed: string;
  /** Stratix 数据目录（限额运行时配置文件的落点）。 */
  readonly dataDir?: string;
  /** 日志口（留痕用；缺省静默）。 */
  readonly logger?: (line: string) => void;
  /**
   * 是否让**守卫脚本**进组（把组目录经环境变量交给这一轮 spawn）。
   * 缺省 true；关掉 ⇒ 只走父进程侧兜底进组（见 {@link WorkerCgroupScope.join}）。
   * why 会有「关」这一档：守卫进组是 fail closed 的（写不进去 ⇒ 退出码 44 ⇒ 这一轮不跑），
   *   宿主形态上写不进去时（只读根把组目录也封了、且开洞没生效）应当**降级跑**而不是整条通道瘫掉 ——
   *   降级必须留痕（不可静默）。
   */
  readonly useGuardEnv?: boolean;
  /** 限额配置（缺省 = 从环境变量 + 配置文件解析；与 CLI 通道同一份）。 */
  readonly config?: WorkerMemoryLimitConfig;
  /**
   * 环境变量来源（缺省 process.env）—— 限额开关 / 数值都从这里读。
   * why 单列一口：调用方（真唤醒 adapter）手里有**注入过的** env 源（单测钉开关用），
   *   作用域必须跟着同一份读，否则单测钉不住、运维也钉不住。
   */
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** 可用性探测口（单测注入）。 */
  readonly detectAvailability?: (options: CgroupLimitAvailabilityOptions) => CgroupLimitAvailability;
  /** 建组口（单测注入）。 */
  readonly createCgroup?: (options: CreateWorkerCgroupOptions) => WorkerCgroupHandle;
  /** 读证据口（单测注入）。 */
  readonly readEvidence?: (mountPath: string) => WorkerCgroupEvidence | null;
  /** 撤组口（单测注入）。 */
  readonly cleanup?: (mountPath: string) => WorkerCgroupCleanupResult;
  /** 平台覆盖（测试用；缺省取当前进程平台）。 */
  readonly platform?: NodeJS.Platform;
  /** cgroup v2 挂载根覆盖（测试用；缺省 `/sys/fs/cgroup`）。 */
  readonly cgroupRoot?: string;
}

/** 作用域的结论（回执 / 留痕用）。 */
export interface WorkerCgroupScopeIsolation {
  /** 限额有没有真的建起来（false ⇒ 这一轮**没有**内存限额）。 */
  readonly applied: boolean;
  /** 受限组的统一层级路径（applied 时非空）。 */
  readonly cgroupPath: string | null;
  /** 实际写入的 memory.max（字节）。 */
  readonly memoryMaxBytes: number | null;
  /** 没建起来的原因（applied 时为 null）—— 运维看得见「为什么没限上」。 */
  readonly reason: string | null;
  /**
   * **oomd 压力击杀豁免**是否生效（@since task_1797812985830_6）——
   *   限额只防内核 MEMCG 超限；systemd-oomd 的压力击杀另算（真机两单 exit=137 的根因）。
   *   undefined = 这一轮没建组（不可用路径，不谈豁免）。
   */
  readonly oomdExempted?: boolean;
  /** 豁免没生效的原因（生效时为 null）。 */
  readonly oomdExemptionReason?: string | null;
}

/** 一轮 worker 的 cgroup 隔离作用域。 */
export interface WorkerCgroupScope extends WorkerCgroupScopeIsolation {
  /** 交给这一轮 spawn 的 env 补丁（applied 且开了守卫进组 ⇒ 含组目录变量；否则空）。 */
  readonly env: Readonly<Record<string, string>>;
  /**
   * 沙箱里**必须可写**的目录（applied 且开了守卫进组 ⇒ 受限组目录）。
   * why：只读根沙箱（`--ro-bind / /`）下守卫脚本要写 `cgroup.procs` ⇒ 组目录不开洞就写不进去
   *   ⇒ 守卫 fail closed（exit 44）⇒ 每轮都不跑。开洞只给**这一个**组目录（不给整个 cgroup fs）。
   */
  readonly writableDirs: readonly string[];
  /**
   * 父进程侧**兜底**进组：把子进程 pid 写进 `cgroup.procs`。
   * why 需要它：没有守卫脚本的形态（沙箱关闭）下没有别的进组口子；
   *   有守卫时它只是**双保险**（守卫进的是 ns 内的精确进程，父进程侧进的是 bwrap 本身）。
   * @returns 是否真的写进去了（false ⇒ 没进组，如实报）。
   */
  join(pid: number): boolean;
  /** 收尾：读证据 + 留痕 + 撤组（**幂等**：重复调用只生效一次）。 */
  finish(): void;
}

/** 作用域工厂（调用方可注入 ⇒ 单测不必碰真宿主）。 */
export type WorkerCgroupScopeFactory = (input: WorkerCgroupScopeInput) => WorkerCgroupScope;

/**
 * 开一个 worker 隔离作用域（建组 + 设限）。
 *
 * 口径（与 #211 的包装逐条对齐，**只有装配位置不同**）：
 *   - 限额不可用（平台不支持 / 没有可写父组 / 建组失败）⇒ **不设限**，但**留痕**（不可静默）；
 *   - 可用 ⇒ 建组 + 设限（数值与 CLI 通道一致）+ 把组目录交给这一轮 spawn。
 */
export function openWorkerCgroupScope(input: WorkerCgroupScopeInput): WorkerCgroupScope {
  const logger = input.logger ?? ((): void => { /* 缺省静默 */ });
  const detectAvailability = input.detectAvailability ?? detectCgroupLimitAvailability;
  const createCgroup = input.createCgroup ?? createWorkerCgroup;
  const readEvidence = input.readEvidence ?? readWorkerCgroupEvidence;
  const cleanup = input.cleanup ?? cleanupWorkerCgroup;
  const useGuardEnv = input.useGuardEnv !== false;

  const unavailable = (reason: string): WorkerCgroupScope => {
    logger(`${TRAIL_PREFIX} scope unavailable 保持现状不设限：${reason}`);
    return {
      applied: false,
      cgroupPath: null,
      memoryMaxBytes: null,
      reason,
      env: {},
      writableDirs: [],
      join: (): boolean => false,
      finish: (): void => { /* 没建组 ⇒ 无组可撤 */ },
    };
  };

  const config =
    input.config ??
    resolveWorkerMemoryLimitConfig({
      ...(input.env !== undefined ? { env: input.env } : {}),
      ...(input.dataDir !== undefined
        ? {
            configPath: path.join(input.dataDir, WORKER_CGROUP_LIMIT_CONFIG_FILE),
          }
        : {}),
    });
  if (!config.enabled) {
    return unavailable(`限额未启用（${config.reason ?? '按配置关闭'}）`);
  }

  const availability = detectAvailability({
    ...(input.platform !== undefined ? { platform: input.platform } : {}),
    ...(input.cgroupRoot !== undefined ? { cgroupRoot: input.cgroupRoot } : {}),
  });
  if (!availability.available || availability.parentPath === null) {
    return unavailable(availability.reason ?? '沙箱能力不可用');
  }

  const name = buildWorkerCgroupName(input.taskId, input.nameSeed);
  const handle = createCgroup({
    parentPath: availability.parentPath,
    name,
    memoryMaxBytes: config.memoryMaxBytes,
    memoryHighBytes: config.memoryHighBytes,
    // 豁免的留痕走既有日志口（与 CLI 通道同一前缀 ⇒ 运维一条 grep 看全）。
    logger,
  });
  const mountPath = handle.mountPath;
  const cgroupPath = handle.cgroupPath;
  if (!handle.ok || mountPath === null) {
    return unavailable(handle.reason ?? '建组失败');
  }

  logger(
    `${TRAIL_PREFIX} scope applied cgroup=${cgroupPath} memory.max=${handle.memoryMaxBytes} memory.high=${handle.memoryHighBytes} oomd-exempt=${handle.oomdExemption?.applied === true ? 'yes' : `no（${handle.oomdExemption?.reason ?? '未知原因'}）`}`
  );

  const env: Record<string, string> = useGuardEnv
    ? { [WORKER_CGROUP_PATH_ENV_VAR]: mountPath }
    : {};
  const writableDirs: readonly string[] = useGuardEnv ? [mountPath] : [];

  let finished = false;
  return {
    applied: true,
    cgroupPath,
    memoryMaxBytes: handle.memoryMaxBytes,
    reason: null,
    // —— oomd 豁免的结论（回执口径：运维看得见「这轮豁免上没」）——
    oomdExempted: handle.oomdExemption?.applied === true,
    oomdExemptionReason: handle.oomdExemption?.applied === true ? null : handle.oomdExemption?.reason ?? '未知原因',
    env,
    writableDirs,
    join(pid: number): boolean {
      if (!Number.isInteger(pid) || pid <= 0) return false;
      try {
        writeFileSync(`${mountPath}/cgroup.procs`, String(pid), 'utf-8');
        return true;
      } catch (error) {
        logger(
          `${TRAIL_PREFIX} scope join-failed 父进程侧进组失败（pid=${pid}）：${error instanceof Error ? error.message : String(error)}`
        );
        return false;
      }
    },
    finish(): void {
      if (finished) return;
      finished = true;
      const evidence = readEvidence(mountPath);
      if (evidence !== null && evidence.triggered !== 'none') {
        logger(
          `${TRAIL_PREFIX} scope triggered reason=${evidence.triggered} cgroup=${cgroupPath} peak=${evidence.memoryPeak ?? 'unknown'} events.max=${evidence.events.max} events.oom=${evidence.events.oom} events.oom_kill=${evidence.events.oomKill} events.high=${evidence.events.high}`
        );
      }
      // 限额被 worker 自己改写（只读根沙箱里组目录开了洞 ⇒ worker 有能力改自己的 memory.max）
      //   ⇒ 如实留痕（不假装限额还在）。
      const expectedMax = handle.memoryMaxBytes === null ? null : String(handle.memoryMaxBytes);
      if (
        expectedMax !== null &&
        evidence !== null &&
        evidence.memoryMax !== null &&
        evidence.memoryMax.trim() !== expectedMax
      ) {
        logger(
          `${TRAIL_PREFIX} scope tampered cgroup=${cgroupPath} memory.max=${evidence.memoryMax.trim()}（期望 ${expectedMax}）`
        );
      }
      const cleanupResult = cleanup(mountPath);
      if (!cleanupResult.removed) {
        logger(`${TRAIL_PREFIX} scope cleanup-failed ${cleanupResult.reason ?? '未知原因'}`);
      }
    },
  };
}

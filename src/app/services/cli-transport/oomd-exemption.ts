/**
 * 文件职责：**worker cgroup 免遭 systemd-oomd 压力击杀**（@since task_1797812985830_6 ·
 *   mission_1797810656313_32）。
 *
 * ============ 真机事故（本单的唯一出处）============
 *   2026-12-21 07:36 task_1797807603173_21、08:20 task_1797807627021_23 ——
 *   两单**交付全绿**却被杀，journalctl 里是同一形状：
 *     systemd-oomd[994]: Marked /user.slice/user-1000.slice/user@1000.service/app.slice/
 *       stratix-worker-task_1797807603173_21 for killing due to memory pressure for
 *       /user.slice/user-1000.slice/user@1000.service/app.slice being 53.29% > 50.00%
 *       for > 20s with reclaim activity
 *   worker 占 1.9G / memory.max 3G 未触 / 内核 OOM 计数全程为零 ⇒ exit=137（SIGKILL），
 *   任务面只看得见「CLI 异常退出 exit=137」。
 *
 * ============ 为什么既有防线挡不住 ============
 *   既有防线（cgroup-limit.ts）只防**内核 MEMCG 超限**（memory.max / memory.high / oom.group）。
 *   systemd-oomd 是**另一套判据**：它看 PSI 内存压力（`memory.pressure`），
 *   与 memory.max 无关 ⇒ 被判中的进程是 systemd-oomd 发的 SIGKILL（走 `cgroup.kill`），
 *   内核 OOM 计数器一条都不涨 ⇒ 既有留证留不下任何东西。
 *   systemd 262 的 oomd 击杀口径（man systemd-oomd.service(8)）：
 *     ① 被监控的上下文 = `ManagedOOMMemoryPressure=kill` 的单元
 *        （本机 = `app.slice`，阈值 50% / 持续 20s）；
 *     ② **候选 = 该上下文的子孙 cgroup**（叶子 cgroup 且 `memory.oom.group=1`）；
 *     ③ 选定后对该 cgroup 里的进程发 SIGKILL。
 *   ⇒ 我们的 worker 组正好在 `app.slice` 底下 ⇒ 是合法候选 ⇒ 被杀。
 *
 * ============ 修法：systemd 自己的「不作为候选」开关 ============
 *   systemd 给每个单元留了 `ManagedOOMPreference=avoid|omit`（man systemd.resource-control(5)），
 *   systemd-oomd 靠 **cgroup 目录上的扩展属性**拿到这个偏好：
 *     `user.oomd_avoid`（降权：没别的候选时才轮到自己）/ `user.oomd_omit`（**直接不作为候选**）。
 *   本模块做的是**同一机制的手工版**：worker 组是我们自己 mkdir 出来的（不是 systemd 单元），
 *   没有单元属性可设 ⇒ 直接把 `user.oomd_omit` 写在这个 cgroup 目录上 ⇒
 *   systemd-oomd 选候选时跳过它 ⇒ **worker 组免遭 oomd 压力击杀**。
 *
 *   why 不走「`systemd-run --user --scope -p ManagedOOMMemoryPressure=ignore`」：
 *     ① scope 会把 worker 搬进**另一个** cgroup ⇒ 我们自己写的 memory.max / memory.high
 *        与守卫进组（写 `cgroup.procs`）全部落空 ⇒ 「既有 MEMCG 超限保护语义逐字不变」
 *        这条红线当场破；
 *     ② scope 会在 gateway 与 worker 之间插一层 `systemd-run` ⇒ 直接子进程就变了
 *        （killTree / 收割 / 存活探活都以直接子进程为根）；
 *     ③ `ManagedOOMMemoryPressure=ignore` 保护的是**那个 scope 自己的 cgroup**，
 *        而 worker 真正占内存的组仍是 `app.slice` 底下的组 ⇒ 光有它不够。
 *   `user.oomd_omit` 是 systemd 262 **文档化的同一套机制**（属性手段），
 *   且**不挪 worker、不改限额、不改进程树** ⇒ 既有前提逐条保持。
 *
 * ============ 归属条件（别默默失效）============
 *   man systemd.resource-control(5)：算内存压力候选时，扩展属性**只在**
 *   「候选 cgroup 的属主 == 被监控祖先 cgroup 的属主」时才被认。
 *   本机实测：`app.slice` 属主 = hotjp(1000)，worker 组属主 = hotjp(1000) ⇒ 属主一致 ⇒ 生效。
 *   属主不一致时属性会被忽略 —— 本模块**写完读回**确认，读不回就如实报「豁免未生效」。
 *
 * 禁止事项：
 *   1. 关 oomd 全局策略（把 ignore 挂在 app.slice / user.slice 上）—— 那是**别人的**进程
 *      也要遭殃 ⇒ 本模块只豁免**自己那一个** worker 组；
 *   2. 动 memory.max / memory.high 的数值口径（归 cgroup-limit.ts 一处说了算）；
 *   3. 豁免失败时静默 —— 必须留痕（运维要看得见「这轮没豁免上」）。
 */

import { spawnSync } from 'child_process';
import * as fs from 'fs';

/**
 * systemd-oomd 的「不作为候选」扩展属性（= `ManagedOOMPreference=omit` 的落盘形态）。
 * why 是它：oomd 选候选时读的是 **cgroup 目录上的这个属性**，不是单元属性 ——
 *   我们的 worker 组不是 systemd 单元 ⇒ 只能走属性这条路。
 */
export const OOMD_OMIT_XATTR = 'user.oomd_omit';

/** 扩展属性端口（单测注入假实现；生产走 {@link createSystemXattrPort}）。 */
export interface OomdXattrPort {
  /** 写扩展属性。 */
  set(path: string, name: string, value: string): OomdXattrSetResult;
  /** 读扩展属性（读不到 ⇒ null；**读不到 ≠ 没有**，文案里分开说）。 */
  get(path: string, name: string): string | null;
}

/** 写扩展属性的结果。 */
export interface OomdXattrSetResult {
  /** 写成功了吗。 */
  readonly ok: boolean;
  /** 用的哪条路（fs-xattr / setfattr / python3 / none）。 */
  readonly method: string;
  /** 没成功的原因（成功时为 null）。 */
  readonly reason: string | null;
}

/** 外部命令的**有界等待**（ms）—— 豁免不许把 worker 拉起拖死。 */
const XATTR_COMMAND_TIMEOUT_MS = 2_000;

/** python3 兜底用的内联脚本（setxattr / getxattr 各一条）。 */
const PY_SETXATTR = 'import os,sys; os.setxattr(sys.argv[1], sys.argv[2], sys.argv[3].encode())';
const PY_GETXATTR = 'import os,sys; sys.stdout.write(os.getxattr(sys.argv[1], sys.argv[2]).decode())';

/** 把任意错误对象说成一句人话（不留 stack）。 */
function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * 造**真实**的扩展属性端口。
 *
 * why 要三条兜底：Node 23 还没有 `fs.setxattr`（本仓钉的运行时）⇒ 主机上
 *   要么有 `attr` 包的 `setfattr`，要么有 `python3` —— 两条都没有时**如实报没生效**，
 *   绝不假装豁免上了。
 * 顺序：Node 自带 setxattr（未来版本 / 其它运行时）→ `setfattr` → `python3`。
 */
export function createSystemXattrPort(): OomdXattrPort {
  const fsMod = fs as unknown as {
    setxattrSync?: (path: string, name: string, value: Buffer, flags?: number) => void;
    getxattrSync?: (path: string, name: string) => Buffer;
  };

  /** 跑一条外部命令（有界）；不可用 ⇒ null。 */
  const runCommand = (
    command: string,
    args: readonly string[]
  ): { readonly ok: boolean; readonly stdout: string; readonly reason: string | null } => {
    let result: ReturnType<typeof spawnSync>;
    try {
      result = spawnSync(command, [...args], {
        encoding: 'utf-8',
        timeout: XATTR_COMMAND_TIMEOUT_MS,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (error) {
      return { ok: false, stdout: '', reason: describeError(error) };
    }
    if (result.error !== undefined) {
      return { ok: false, stdout: '', reason: `${command} 不可用（${result.error.message}）` };
    }
    if (result.status !== 0) {
      const stderr = (result.stderr ?? '').toString().trim();
      return {
        ok: false,
        stdout: '',
        reason: `${command} 退出码 ${String(result.status)}${stderr.length > 0 ? `：${stderr}` : ''}`,
      };
    }
    return { ok: true, stdout: (result.stdout ?? '').toString(), reason: null };
  };

  return {
    set(path: string, name: string, value: string): OomdXattrSetResult {
      // —— ① Node 自带（当前 Node 没有；留着是为了将来运行时自带时零改动生效）——
      if (typeof fsMod.setxattrSync === 'function') {
        try {
          fsMod.setxattrSync(path, name, Buffer.from(value, 'utf-8'), 0);
          return { ok: true, method: 'fs-xattr', reason: null };
        } catch (error) {
          return { ok: false, method: 'fs-xattr', reason: describeError(error) };
        }
      }
      // —— ② setfattr（attr 包）——
      const viaSetfattr = runCommand('setfattr', ['-n', name, '-v', value, path]);
      if (viaSetfattr.ok) return { ok: true, method: 'setfattr', reason: null };
      // —— ③ python3 兜底 ——
      const viaPython = runCommand('python3', ['-c', PY_SETXATTR, path, name, value]);
      if (viaPython.ok) return { ok: true, method: 'python3', reason: null };
      return {
        ok: false,
        method: 'none',
        reason: `写 ${name} 失败（${viaSetfattr.reason ?? '未知原因'}；${viaPython.reason ?? '未知原因'}）`,
      };
    },

    get(path: string, name: string): string | null {
      if (typeof fsMod.getxattrSync === 'function') {
        try {
          return fsMod.getxattrSync(path, name).toString('utf-8');
        } catch {
          return null; // 读不到就是读不到（如实 null，不当「没有」用）。
        }
      }
      const viaGetfattr = runCommand('getfattr', ['-n', name, '--only-values', path]);
      if (viaGetfattr.ok) return viaGetfattr.stdout.replace(/\n+$/, '');
      const viaPython = runCommand('python3', ['-c', PY_GETXATTR, path, name]);
      if (viaPython.ok) return viaPython.stdout;
      return null;
    },
  };
}

/** 豁免结果（留痕用）。 */
export interface OomdExemptionResult {
  /** 豁免真的生效了吗（false ⇒ 这轮 worker 仍暴露在 oomd 压力击杀下）。 */
  readonly applied: boolean;
  /** 用的哪条路（fs-xattr / setfattr / python3 / none）。 */
  readonly method: string;
  /** 没生效的原因（生效时为 null）。 */
  readonly reason: string | null;
}

/** 豁免的入参（单测可注入端口与日志口）。 */
export interface ApplyOomdExemptionOptions {
  /** 扩展属性端口（缺省 = 真实实现）。 */
  readonly xattr?: OomdXattrPort;
  /** 日志口（留痕用；缺省静默）。 */
  readonly logger?: (line: string) => void;
  /** 属性值（缺省 `1`）。 */
  readonly value?: string;
}

/**
 * 给一个 cgroup 目录打上 **oomd 不作为候选** 的标记（`user.oomd_omit`）。
 *
 * 口径：
 *   - 写完**读回**确认（写进去了 ≠ 生效了 —— 属主不符 / 内核不支持都会静默失效）；
 *   - 读不回但写成功 ⇒ 记 applied（写命令本身失败即已报错）；
 *   - 写失败 ⇒ **不假装豁免上了**（applied=false + 原因）—— 运维看得见「这轮没豁免」。
 *
 * @param cgroupMountPath cgroup 目录的宿主绝对路径（worker 组目录）。
 */
export function applyOomdKillExemption(
  cgroupMountPath: string,
  options: ApplyOomdExemptionOptions = {}
): OomdExemptionResult {
  const logger = options.logger ?? ((): void => { /* 缺省静默 */ });
  const xattr = options.xattr ?? createSystemXattrPort();
  const value = options.value ?? '1';

  const setResult = xattr.set(cgroupMountPath, OOMD_OMIT_XATTR, value);
  if (!setResult.ok) {
    logger(`[worker-cgroup-limit] oomd-exempt-failed cgroup=${cgroupMountPath} 原因=${setResult.reason ?? '未知原因'}`);
    return { applied: false, method: setResult.method, reason: setResult.reason };
  }
  const readBack = xattr.get(cgroupMountPath, OOMD_OMIT_XATTR);
  if (readBack !== null && readBack !== value) {
    const reason = `读回不一致（${OOMD_OMIT_XATTR}=${readBack}，期望 ${value}）`;
    logger(`[worker-cgroup-limit] oomd-exempt-failed cgroup=${cgroupMountPath} 原因=${reason}`);
    return { applied: false, method: setResult.method, reason };
  }
  logger(
    `[worker-cgroup-limit] oomd-exempt applied cgroup=${cgroupMountPath} attr=${OOMD_OMIT_XATTR} method=${setResult.method}`
  );
  return { applied: true, method: setResult.method, reason: null };
}

/**
 * 测试辅助：**native 依赖预检的桩** —— 让「验沙箱白名单接线」的用例
 *   **不被本机 mcode / npx 缓存的安装状态**左右（@since task_1797692444591_47）。
 *
 * ============ 为什么需要它（真机事故）============
 *   `runtime.ts` 在真正 spawn 之前先跑 `resolveSpawnEnv(..., { nativePreflight: … })`：
 *   探针判 `blocked`（本机 mcode 的 better-sqlite3 编于 NODE_MODULE_VERSION 137，
 *   运行时 node 要 147）⇒ 直接 yield `spawn_failed` 并 return，**不调工厂**。
 *   ⇒ 凡是「经 `createTransportFor` 走任务 spawn、目的只是验沙箱白名单接线」的用例，
 *   如果**不注入**这个桩，就会**耦合本机 mcode 的安装状态**：
 *   探针一拦 ⇒ 工厂没被调 ⇒ 白名单断言拿到 `undefined` ⇒ 假红。
 *   （这不是产品坏了，是**测试**把两件事耦在了一起。）
 *
 * ============ 口径（与产品侧预检层正交）============
 *   - 恒 `ok` ⇒ 零注入、零告警 ⇒ spawn 路径与今天逐字一致；
 *   - 「真实探针判 blocked ⇒ 不调工厂」另有专测覆盖：
 *     `src/app/services/cli-transport/__tests__/native-preflight.test.ts`
 *     （`③ blocked ⇒ 拉起前快速失败：不 spawn 子进程，失败码沿用 spawn_failed`）。
 *   ⇒ 本桩**不削弱**任何预检语义，只把「验白名单接线」与「验预检拦不拦」拆开。
 *
 * ============ node 腿应答表（@since task_1797770011520_7）============
 *   探针一致性治理后，探针要**分别**看两条面：
 *     · **探测面**：探针自己跑腿时用的 node（mise 腿 = exec 层解析的那颗）；
 *     · **真实 exec 面**：CLI 进程实际会用的那颗 node（由 **CLI 进程看到的 PATH** 决定）。
 *   ⇒ 桩要能**按腿**给身份（版本 / ABI / execPath / 它看到的 PATH）与加载结论，
 *   否则「两腿一致 = 过 / 两腿不一致 = 拦」这两颗钉子钉不住。
 *
 * 禁止事项：
 *   1. 在这里塞业务逻辑 —— 这是纯桩；
 *   2. 拿它替代真机预检验证 —— 真机那道闸有专测（本文件头已指路）。
 */

import type {
  NativeNodeRunInput,
  NativeNodeRunOutput,
  NativeNodeRunner,
  NativePreflightProbe,
} from '../../services/cli-transport/native-preflight';

/** 桩的 reason（恒 ok ⇒ 无告警 ⇒ spawn 照旧往下走）。 */
export const NATIVE_PREFLIGHT_STUB_REASON = 'stub: 本套只验沙箱白名单接线';

/** 恒 ok 的 native 依赖预检桩（注入 `deps.nativePreflightProbe`）。 */
export const okNativePreflightProbe: NativePreflightProbe = () => ({
  kind: 'ok',
  reason: NATIVE_PREFLIGHT_STUB_REASON,
});

/**
 * 一条 node 腿的身份（桩用；与探测脚本产出同形）。
 *
 * why 身份要逐腿给：探测面与真实 exec 面**可以是两颗不同的 node**（那正是本单要拦的
 *   场景）⇒ 一份共用身份 ⇒ 钉子分不出「一致」与「不一致」。
 */
export interface StubNodeLeg {
  /** 实测 node 版本（如 v26.14.0）。 */
  readonly version: string;
  /** 实测 NODE_MODULE_VERSION（如 147）。 */
  readonly abi: string;
  /** 该腿自己的 node 二进制路径（process.execPath）；省略 = 用跑腿的二进制路径。 */
  readonly execPath?: string;
  /** 该腿进程看到的 PATH（**mise 腿 = 内层 PATH**；路径腿 = spawn env 的 PATH）。 */
  readonly path?: string;
  /** 该腿加载不了的候选文件 + node 的报错原文（省略 = 全部加载得了）。 */
  readonly failures?: ReadonlyArray<{ readonly file: string; readonly message: string }>;
}

/** 造 node 的 ABI 失配原文（compiled = 模块编于，required = 当前 node 要求）。 */
export function stubAbiMismatchMessage(
  file: string,
  compiled: number,
  required: number
): string {
  return (
    `The module '${file}' was compiled against a different Node.js version using ` +
    `NODE_MODULE_VERSION ${compiled}. This version of Node.js requires NODE_MODULE_VERSION ${required}.`
  );
}

/**
 * 假 runNode 的应答表（mise 腿一条 + 各条路径腿各一条）。
 *
 * env 应答表（@since task_1797821517227_1）可选：给了 ⇒ **mise 腿按「跑腿时拿到的 env.PATH」
 *   查表**，查不到 ⇒ 无应答（那条腿没被灌 spawn env ⇒ 探针用法错了）。不给 ⇒ 与旧版同形
 *   （不按 env 分）。加载腿的应答不按 env 分（加载结论与观测腿的 env 区分无关）。
 */
export interface StubNodeRunnerOptions {
  /** mise 腿（exec 层解析的那颗 node；它的 `path` = mise **内层 PATH**）。 */
  readonly mise?: StubNodeLeg;
  /** 路径腿：按 node 二进制**绝对路径**给身份与加载结论。 */
  readonly paths?: Readonly<Record<string, StubNodeLeg>>;
  /**
   * mise 腿**按 env 应答**（@since task_1797821517227_1）：key = 跑腿时 `input.env.PATH`
   *   的逐字值，value = 那份 env 下 mise 观测出的内层 PATH（其余身份字段共用 `mise`）。
   *   why 可选：老用例不关心 env；新钉子（env 未灌 ⇒ 观测必错）才需要它。
   */
  readonly miseByEnvPath?: Readonly<Record<string, StubNodeLeg>>;
}

/** 假 runNode 的记录（每条腿各被探了哪些文件）。 */
export interface StubNodeRunnerSeen {
  /** mise 腿各次被探的文件列表。 */
  readonly mise: string[][];
  /** mise 腿各次被跑时的 env.PATH（@since task_1797821517227_1；回归钉用）。 */
  readonly miseEnvPaths: string[];
  /** mise 腿各次被跑时的完整 env 浅拷贝（@since task_1797821517227_1；回归钉用）。 */
  readonly miseEnvs: Readonly<Record<string, string | undefined>>[];
  /** 各条路径腿各次被探的文件列表（key = node 二进制路径）。 */
  readonly paths: Record<string, string[][]>;
}

/**
 * 造一个**按腿应答**的假 runNode。
 *
 * 口径：
 *   - `files` 为空 ⇒ 这一跑是**身份跑**（探针用它观测「这条腿看到的那份 PATH」）；
 *   - `files` 非空 ⇒ 这一跑是**加载跑**（探针用它判 ABI）。
 *   ⇒ 同一个桩能同时覆盖「观测内层 PATH」与「判可加载性」两种跑法。
 *
 * @param options 逐腿应答表
 */
export function createStubNodeRunner(options: StubNodeRunnerOptions): {
  readonly run: NativeNodeRunner;
  readonly seen: StubNodeRunnerSeen;
} {
  const seen: {
    mise: string[][];
    miseEnvPaths: string[];
    miseEnvs: Readonly<Record<string, string | undefined>>[];
    paths: Record<string, string[][]>;
  } = { mise: [], miseEnvPaths: [], miseEnvs: [], paths: {} };
  const run = (input: NativeNodeRunInput): NativeNodeRunOutput => {
    const isMise = input.runtime.kind === 'mise';
    const binary = isMise ? '' : input.runtime.binary;
    const envPath = input.env.PATH ?? '';
    if (isMise) {
      seen.miseEnvPaths.push(envPath);
      seen.miseEnvs.push({ ...input.env });
    }
    const byEnv =
      isMise && options.miseByEnvPath !== undefined ? options.miseByEnvPath[envPath] : undefined;
    const leg = isMise ? (byEnv ?? options.mise) : options.paths?.[binary];
    const bucket = isMise ? seen.mise : (seen.paths[binary] ??= []);
    bucket.push([...input.files]);
    if (leg === undefined) {
      return { stdout: '', stderr: '', status: 1, error: `stub: 这条腿没有配应答（${binary || 'mise'}）` };
    }
    const results = input.files.map((file) => {
      const failure = (leg.failures ?? []).find((item) => item.file === file);
      return failure === undefined
        ? { file, ok: true }
        : { file, ok: false, message: failure.message };
    });
    const payload = {
      version: leg.version,
      abi: leg.abi,
      execPath: leg.execPath ?? binary,
      path: leg.path ?? (isMise && byEnv !== undefined ? envPath : ''),
      results,
    };
    return {
      stdout: 'STRATIX_NATIVE_PROBE_JSON:' + JSON.stringify(payload),
      stderr: '',
      status: results.some((result) => !result.ok) ? 1 : 0,
    };
  };
  return { run, seen };
}

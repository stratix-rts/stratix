/**
 * 文件职责：**SecretRef 的解析服务**（@since task_1797532214727_9 · AGENT-COMPAT §8 P1-2）——
 *   按 kind 取值：env / file / exec / store。这是**唯一**取凭据值的地方。
 *
 * ============ 口径（逐 kind）============
 *   - `env`   ：读环境变量。**逐字兼容**（不 trim）—— 值就是子进程会读到的那份。
 *               没设 ⇒ `not_found`；只有空白 ⇒ `empty_value`（凭据必须非空）。
 *   - `file`  ：读文件**首行**（trim 后）= 值。
 *               **相对路径的基准 = 解析服务的工作目录**（缺省 `process.cwd()`，可注入 `baseDir` 覆盖）——
 *               基准写死在这里，不随端点配置文件位置或子进程 cwd 漂移（同 parse.ts 的注释）。
 *   - `exec`  ：跑命令取 **stdout**（trim 后）= 值；**有超时**，超时杀掉子进程并报 `exec_timeout`（不悬挂）。
 *   - `store` ：走**可插拔后端**（注册表）；后端不在 ⇒ 报 `capability_unavailable`（不猜、不静默降级）。
 *
 * ============ 依赖注入（为什么全是口）============
 *   文件读盘、命令执行、环境变量、后端注册表**全是注入的口** ——
 *   ⇒ 单测可以用「临时文件 + 假执行器 + 假注册表」驱动，**不真读用户凭据**、不碰系统钥匙串。
 *
 * ============ 红线（本文件的自我约束）============
 *   失败结果里**只有**结构化错误（code + 不含凭据值的文案）；
 *   命令的 stdout / stderr **绝不**进错误文案；解析出的值**只**交给调用方搬到子进程环境。
 *
 * @since task_1797532214727_9
 */

import path from 'path';

import { createNodeSecretExecRunner, readSecretTextFile } from './node-io';
import { defaultSecretStoreRegistry, type SecretStoreRegistry } from './store';
import type {
  SecretRef,
  SecretRefError,
  SecretRefExecRequest,
  SecretRefExecResult,
  SecretRefResolution,
} from './types';

/** 取值命令的缺省超时（ms）。 */
export const DEFAULT_SECRET_EXEC_TIMEOUT_MS = 5000;

/** 取值命令的超时上限（ms）—— 再大也不放行（防「命令挂住 ⇒ 整轮挂住」）。 */
export const MAX_SECRET_EXEC_TIMEOUT_MS = 60000;

/** 解析服务的依赖面（全是可注入的口）。 */
export interface SecretRefResolverDeps {
  /** `env` 形状的环境来源（缺省 = 当前进程环境）。 */
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** `file` 形状的读法（缺省 = node 的 fs；抛错按 ENOENT/其它分流）。 */
  readonly readTextFile?: (filePath: string) => Promise<string>;
  /** `exec` 形状的执行器（缺省 = node 的 child_process；测试注入假执行器）。 */
  readonly execCommand?: (request: SecretRefExecRequest) => Promise<SecretRefExecResult>;
  /** `store` 形状的后端注册表（缺省 = 进程级注册表）。 */
  readonly storeRegistry?: SecretStoreRegistry;
  /** `file` 形状的相对路径基准目录（缺省 = 当前进程工作目录）。 */
  readonly baseDir?: string;
  /** `exec` 形状的缺省超时（ms）。 */
  readonly defaultExecTimeoutMs?: number;
}

/** 造一条失败结果。 */
function fail(code: SecretRefError['code'], message: string): SecretRefResolution {
  return { ok: false, error: { code, message } };
}

/** 当前进程环境（渲染层 bundle 里 process.env 可能被替换成空对象 ⇒ 防御式读）。 */
function currentEnv(): Readonly<Record<string, string | undefined>> {
  return typeof process !== 'undefined' && process.env ? process.env : {};
}

/** 文件路径解析：绝对路径原样用；相对路径按 `baseDir` 解析（基准写死，见文件头）。 */
function resolveFilePath(filePath: string, baseDir: string): string {
  return path.isAbsolute(filePath) ? filePath : path.resolve(baseDir, filePath);
}

/** 取文件首行（trim 后）。 */
function firstLine(content: string): string {
  const index = content.search(/\r?\n/);
  const head = index === -1 ? content : content.slice(0, index);
  return head.trim();
}

/** 判断错误是不是「文件不存在」。 */
function isNotFound(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as NodeJS.ErrnoException).code === 'ENOENT'
  );
}

/**
 * 解析一个 SecretRef，取出凭据值。
 *
 * @param ref 引用（形状由 parse.ts 保证合法）。
 * @param deps 依赖面（全可注入）。
 * @returns 值 或 结构化错误（**错误文案不含凭据值**）。
 */
export async function resolveSecretRef(
  ref: SecretRef,
  deps: SecretRefResolverDeps = {}
): Promise<SecretRefResolution> {
  switch (ref.kind) {
    case 'env': {
      const env = deps.env ?? currentEnv();
      const raw = env[ref.name];
      if (raw === undefined) {
        return fail('not_found', `环境变量「${ref.name}」未设置`);
      }
      if (raw.trim().length === 0) {
        return fail('empty_value', `环境变量「${ref.name}」是空值`);
      }
      // 逐字兼容：env 形状的值**不 trim**（子进程读到的就是这份）。
      return { ok: true, value: raw };
    }

    case 'file': {
      const baseDir = deps.baseDir ?? process.cwd();
      const target = resolveFilePath(ref.path, baseDir);
      const read = deps.readTextFile ?? readSecretTextFile;
      let content: string;
      try {
        content = await read(target);
      } catch (error) {
        if (isNotFound(error)) {
          return fail('not_found', `凭据文件不存在：${target}`);
        }
        return fail('read_failed', `凭据文件读不动：${target}`);
      }
      const value = firstLine(content);
      if (value.length === 0) {
        return fail('empty_value', `凭据文件首行为空：${target}`);
      }
      return { ok: true, value };
    }

    case 'exec': {
      const exec = deps.execCommand ?? createNodeSecretExecRunner();
      const timeoutMs = Math.min(
        Math.max(1, ref.timeoutMs ?? deps.defaultExecTimeoutMs ?? DEFAULT_SECRET_EXEC_TIMEOUT_MS),
        MAX_SECRET_EXEC_TIMEOUT_MS
      );
      const outcome = await exec({
        command: ref.command,
        args: ref.args ?? [],
        timeoutMs,
      });
      if (!outcome.ok) {
        if (outcome.code === 'exec_timeout') {
          return fail('exec_timeout', `凭据命令超时（上限 ${timeoutMs}ms，已终止）`);
        }
        return fail(
          'exec_failed',
          `凭据命令执行失败${outcome.exitCode === null ? '' : `（退出码 ${outcome.exitCode}）`}`
        );
      }
      const value = outcome.stdout.trim();
      if (value.length === 0) {
        return fail('empty_value', '凭据命令没有输出内容');
      }
      return { ok: true, value };
    }

    case 'store': {
      const registry = deps.storeRegistry ?? defaultSecretStoreRegistry;
      const provider = registry.get(ref.provider);
      if (provider === undefined) {
        const which = ref.provider ?? '缺省后端';
        return fail(
          'capability_unavailable',
          `凭据存储后端「${which}」不可用（capability 缺失：本机未注册该后端）`
        );
      }
      return provider.get(ref.key);
    }

    default:
      return fail('invalid_ref', 'SecretRef 的 kind 不认识');
  }
}

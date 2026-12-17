/**
 * 文件职责：**SecretRef 的 node 侧 IO 零件**（@since task_1797532214727_9 · AGENT-COMPAT §8 P1-2）——
 *   读盘、跑命令这两件真 IO。解析逻辑在 resolve.ts（纯逻辑 + 注入口）。
 *
 * ============ 为什么单独成文件（IO 边界）============
 * 与 cli-transport 的既有分法同款（kimi-session-log.ts / dsh-endpoint-patch-node.ts）：
 *   **纯逻辑在模块里，IO 在单独文件里** —— 于是单测能用「临时文件 + 假执行器」驱动，
 *   **不真读用户凭据、不碰系统钥匙串**；真机路径另有生产装配。
 *
 * ============ exec 的三条纪律============
 *   1. **不经 shell**：`execFile` + 逐个参数 ⇒ 命令串里的 `;` `&` `$( )` 只是字面内容。
 *   2. **有上限**：超时由 `execFile` 的 `timeout` 兜住（到点杀子进程），
 *      并且**输出有界**（`maxBuffer`）—— 一条命令吐 1MB 会把内存吃穿。
 *   3. **失败不回显输出**：stdout 就是凭据本身 ⇒ 失败结果里只有退出码 / 超时标记。
 *
 * @since task_1797532214727_9
 */

import { execFile, spawnSync } from 'child_process';
import { promises as fs } from 'fs';

import type { SecretRefExecRequest, SecretRefExecResult } from './types';

/** 取值命令的输出上限（字节）—— 凭据是短文本；超了说明命令不对，不是凭据长。 */
export const MAX_SECRET_OUTPUT_BYTES = 64 * 1024;

/**
 * node 侧的执行器：`execFile`（不经 shell）+ 超时杀进程 + 输出有界。
 *
 * @param request 命令 / 参数 / 超时。
 * @returns 成功 ⇒ stdout；失败 ⇒ 只带**退出码或超时标记**（**不带输出**）。
 */
export function createNodeSecretExecRunner(): (
  request: SecretRefExecRequest
) => Promise<SecretRefExecResult> {
  return (request: SecretRefExecRequest): Promise<SecretRefExecResult> =>
    new Promise<SecretRefExecResult>((resolve) => {
      execFile(
        request.command,
        [...request.args],
        {
          timeout: request.timeoutMs,
          maxBuffer: MAX_SECRET_OUTPUT_BYTES,
          encoding: 'utf8',
          windowsHide: true,
        },
        (error, stdout) => {
          if (error === null) {
            resolve({ ok: true, stdout });
            return;
          }
          // 超时 ⇒ execFile 已把子进程杀掉（error.killed 为真）。
          if ((error as { killed?: boolean }).killed === true) {
            resolve({ ok: false, code: 'exec_timeout', exitCode: null });
            return;
          }
          const raw = (error as NodeJS.ErrnoException).code;
          const exitCode = typeof raw === 'number' ? raw : null;
          resolve({ ok: false, code: 'exec_failed', exitCode });
        }
      );
    });
}

/**
 * node 侧执行器的**同步兄弟**（`spawnSync`；不经 shell + 超时杀进程 + 输出有界）。
 *
 * ============ why 要同步的一份（@since task_1797546394637_3）============
 * 组合根（`service/boot.ts`）是**同步**的 —— 凭据存储后端的可用性必须在 boot **返回之前**有结论：
 *   若注册晚于 boot 返回 ⇒ 服务开跑后的第一个 `store` 引用会落进「后端还没注册」的窗口
 *   ⇒ 随机报 `capability_unavailable`（**假能力缺失** —— 能力其实在，只是还没注册上）。
 *   异步探测会留下这个竞态窗口 ⇒ 探测这一处用同步（只 spawn 一个几毫秒的小二进制，不拖启动）。
 *
 * 纪律与异步那条同款：不经 shell（`spawnSync` 的 `shell:false` 是缺省）、超时杀进程、输出有界；
 *   失败结果**只**带退出码 / 超时标记（**不带输出** —— 输出的内容本身可能就是凭据）。
 *
 * @param request 命令 / 参数 / 超时。
 * @returns 成功 ⇒ stdout；失败 ⇒ 只带**退出码或超时标记**（**不带输出**）。
 */
export function createNodeSecretExecRunnerSync(): (
  request: SecretRefExecRequest
) => SecretRefExecResult {
  return (request: SecretRefExecRequest): SecretRefExecResult => {
    const result = spawnSync(request.command, [...request.args], {
      timeout: request.timeoutMs,
      maxBuffer: MAX_SECRET_OUTPUT_BYTES,
      encoding: 'utf8',
      shell: false,
      windowsHide: true,
    });
    // 超时（被信号杀掉）⇒ 单独标（与异步那条同码）。
    const errorCode = (result.error as NodeJS.ErrnoException | undefined)?.code;
    if (errorCode === 'ETIMEDOUT' || (result.error !== undefined && result.signal !== null)) {
      return { ok: false, code: 'exec_timeout', exitCode: null };
    }
    // 压根没起来（没有这个可执行文件 / 不可执行）⇒ **没有退出码**。
    //   这条是「后端不在」的判据（见 store-registration.ts 的探测口径）。
    if (result.error !== undefined) {
      return { ok: false, code: 'exec_failed', exitCode: null };
    }
    // 跑起来了 ⇒ 退出码就是退出码（**非 0 也算「跑起来了」**：判据是**有没有退出码**）。
    const exitCode = typeof result.status === 'number' ? result.status : null;
    if (exitCode !== 0) {
      return { ok: false, code: 'exec_failed', exitCode };
    }
    const stdout = typeof result.stdout === 'string' ? result.stdout : '';
    return { ok: true, stdout };
  };
}

/** node 侧的读盘口（ENOENT 原样抛 ⇒ 解析服务按「不存在」分流）。 */
export async function readSecretTextFile(filePath: string): Promise<string> {
  return fs.readFile(filePath, 'utf8');
}

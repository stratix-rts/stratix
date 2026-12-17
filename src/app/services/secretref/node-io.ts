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

import { execFile } from 'child_process';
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

/** node 侧的读盘口（ENOENT 原样抛 ⇒ 解析服务按「不存在」分流）。 */
export async function readSecretTextFile(filePath: string): Promise<string> {
  return fs.readFile(filePath, 'utf8');
}

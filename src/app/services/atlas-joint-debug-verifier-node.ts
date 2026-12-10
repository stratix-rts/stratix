/** Atlas 联调项目内验证器的 Node 实现：逐条执行并保留真实退出码与原始输出。 */

import { exec } from 'child_process';

import type {
  AtlasJointDebugVerificationRecord,
  AtlasJointDebugVerifier,
  AtlasJointDebugVerifierInput,
} from './atlas-joint-debug-service';

export interface NodeAtlasJointDebugVerifierOptions {
  readonly timeoutMs?: number;
  readonly maxBuffer?: number;
}

interface ProcessError extends Error {
  readonly code?: number | string | null;
  readonly killed?: boolean;
  readonly signal?: string | null;
}

const DEFAULT_TIMEOUT_MS = 15 * 60_000;
const DEFAULT_MAX_BUFFER = 64 * 1024 * 1024;

export function createNodeAtlasJointDebugVerifier(
  options: NodeAtlasJointDebugVerifierOptions = {},
): AtlasJointDebugVerifier {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxBuffer = options.maxBuffer ?? DEFAULT_MAX_BUFFER;
  return {
    async run(input: AtlasJointDebugVerifierInput): Promise<readonly AtlasJointDebugVerificationRecord[]> {
      const records: AtlasJointDebugVerificationRecord[] = [];
      // 与集成测试同一纪律：任一失败立即停，不能把后续成功掩盖前面的失败。
      for (const command of input.commands) {
        const startedAt = Date.now();
        const record = await new Promise<AtlasJointDebugVerificationRecord>((resolve) => {
          exec(command, {
            cwd: input.cwd,
            timeout: timeoutMs,
            maxBuffer,
            windowsHide: true,
            encoding: 'utf8',
          }, (error: ProcessError | null, stdout, stderr) => {
            const exitCode = error
              ? typeof error.code === 'number' ? error.code : error.killed || error.signal ? -1 : 127
              : 0;
            resolve({
              command,
              status: exitCode === 0 ? 'passed' : 'failed',
              exitCode,
              timedOut: error?.killed === true,
              durationMs: Date.now() - startedAt,
              stdout,
              stderr,
            });
          });
        });
        records.push(record);
        if (record.status === 'failed') break;
      }
      return records;
    },
  };
}

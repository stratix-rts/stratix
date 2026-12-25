export const TASK_EXECUTION_ENV_BLOCKED_KEYS = [
  'STRATIX_DATA_DIR',
  'DATA_DIR',
  'STRATIX_LOG_DIR',
  'PORT',
  'WS_PORT',
  'STRATIX_CLI_ENV',
] as const;

export interface TaskExecutionEnvironment {
  readonly dataDir?: string;
  readonly logDir?: string;
  /**
   * world 仓绝对路径（@since task_1798158934073_6，可选）：prepare 时由 lifecycle 按
   * 门禁同一把尺（`./world-path.ts` 的解析链，判据 = `src/hud`）解析**命中才带**；
   * 键缺席 = 未命中/显式关闭 ⇒ worker 会话 env 与今天逐字一致（零回退）。
   * 盖章不在这里做 —— `resolveTaskExecutionEnv` 同时复用于交付复核/G2 命令 env
   * （task-delivery-node）⇒ 函数体动一个字都会改门禁侧语义；真正的展开点在
   * cli-transport runtime 的 worker 会话 env 组装处。
   */
  readonly worldPath?: string;
}

/**
 * Apply the task process policy after every caller/adapter/CLI-JSON merge.
 * Unrelated host variables, including credentials and proxy settings, remain intact.
 */
export function resolveTaskExecutionEnv(
  hostEnv: Readonly<Record<string, string | undefined>>,
  environment: TaskExecutionEnvironment = {}
): Record<string, string> {
  const blocked = new Set<string>(TASK_EXECUTION_ENV_BLOCKED_KEYS);
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(hostEnv)) {
    if (value !== undefined && !blocked.has(key.toUpperCase())) env[key] = value;
  }
  if (environment.dataDir) {
    env.STRATIX_DATA_DIR = environment.dataDir;
    env.DATA_DIR = environment.dataDir;
  }
  if (environment.logDir) env.STRATIX_LOG_DIR = environment.logDir;
  return env;
}

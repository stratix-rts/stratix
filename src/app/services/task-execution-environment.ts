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

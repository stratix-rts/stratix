import { execFileSync } from 'child_process';

const GIT_COMMIT_PATTERN = /^[0-9a-f]{40}$/i;

export interface RuntimeIdentity {
  readonly commit: string | null;
  readonly startedAt: number;
}

export interface CaptureRuntimeIdentityOptions {
  readonly env?: NodeJS.ProcessEnv;
  readonly cwd?: string;
  readonly startedAt?: number;
  readonly readGitHead?: (cwd: string) => unknown;
}

function normalizeCommit(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const commit = value.trim();
  return GIT_COMMIT_PATTERN.test(commit) ? commit.toLowerCase() : null;
}

export function captureRuntimeIdentity(
  options: CaptureRuntimeIdentityOptions = {}
): RuntimeIdentity {
  const env = options.env ?? process.env;
  let commit: string | null;
  if (env.STRATIX_GIT_COMMIT !== undefined) {
    commit = normalizeCommit(env.STRATIX_GIT_COMMIT);
  } else {
    const cwd = options.cwd ?? process.cwd();
    try {
      const readGitHead = options.readGitHead ?? ((directory: string): string =>
        execFileSync('git', ['rev-parse', 'HEAD'], {
          cwd: directory,
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'ignore'],
        }));
      commit = normalizeCommit(readGitHead(cwd));
    } catch {
      commit = null;
    }
  }
  return { commit, startedAt: options.startedAt ?? Date.now() };
}

export function withRuntimeIdentity<T extends Record<string, unknown>>(
  health: T,
  identity: RuntimeIdentity
): T & RuntimeIdentity {
  return { ...health, commit: identity.commit, startedAt: identity.startedAt };
}

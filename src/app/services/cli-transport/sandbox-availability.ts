import { spawnSync } from 'child_process';

export interface SandboxAvailability {
  readonly platform: NodeJS.Platform;
  readonly available: boolean;
  readonly reason: string | null;
}

export interface SandboxAvailabilityOptions {
  readonly platform?: NodeJS.Platform;
  readonly probeBwrap?: () => boolean;
}

export function probeBwrapAvailability(): boolean {
  try {
    return spawnSync('bwrap', ['--version'], { stdio: 'ignore' }).status === 0;
  } catch {
    return false;
  }
}

export function detectSandboxAvailability(
  options: SandboxAvailabilityOptions = {}
): SandboxAvailability {
  const platform = options.platform ?? process.platform;
  if (platform !== 'linux') {
    return {
      platform,
      available: false,
      reason: `当前平台 ${platform} 不支持 Linux bwrap/PID namespace 沙箱`,
    };
  }
  const available = (options.probeBwrap ?? probeBwrapAvailability)();
  return {
    platform,
    available,
    reason: available ? null : 'Linux 沙箱不可用：bwrap --version 执行失败',
  };
}

export function sandboxDegradationMessage(availability: SandboxAvailability): string {
  return `${availability.reason ?? '沙箱不可用'}；已降级为不包裹直接执行，PID namespace 与只读根未启用`;
}

// 性能基线测量专用 vite 包装配置（只读 node_modules 环境下的最小差异集）：
// 1) cacheDir 指向 /tmp —— 默认 node_modules/.vite 在本 worktree 是指向宿主仓库的只读符号链接；
// 2) server.watch.ignored 追加 reports/、execution/、temp/ —— 测量运行时写入（含 mise
//    trusted-configs 符号链接环）都在这些目录里，chokidar 跟进去会 ELOOP 崩溃
//    （实测：R1 首轮 vite 因 watch reports/ 下的 mise 链接环直接 crash，RSS 1.8G 也是被
//    巨大监视树撑出来的）。仓库既有三条素材排除原样保留；node_modules/.git 由 vite
//    默认排除继续兜底（用户 ignored 与默认是合并关系，LPC 事故注释可证）。
import baseConfig from '../../../vite.config';

export default async () => {
  const resolved = await (baseConfig as unknown as () => Record<string, unknown>)();
  const server = (resolved.server as Record<string, unknown> | undefined) ?? {};
  const watch = (server.watch as Record<string, unknown> | undefined) ?? {};
  const base = Array.isArray(watch.ignored)
    ? [...(watch.ignored as string[])]
    : watch.ignored
      ? [watch.ignored as string]
      : [];
  const ignored = [
    ...base,
    '**/reports/**',
    '**/execution/**',
    '**/temp/**',
  ];
  return {
    ...resolved,
    cacheDir: '/tmp/stratix-perf-m0/vite-cache',
    server: {
      ...server,
      watch: {
        ...watch,
        ignored,
      },
    },
  };
};

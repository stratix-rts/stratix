// 本任务的 vite 包装配置：仅覆盖 cacheDir（deps 预构建缓存写进 /tmp ——
// 任务的 worktree 里 node_modules 是主仓的只读 symlink，.vite/deps 写不进去）。
// 其余全部沿用仓库 vite.config.ts（同一 root / plugins / resolve.alias）。
// 注意两点：
//   ① 仓库配置默认导出的是**异步工厂函数**（defineConfig(async () => ({...}))）——
//      必须先 await 调用再合并，直接展开函数对象得到的是空配置；
//   ② --configLoader runner 不给被装载的模块注入 __dirname，而仓库配置里
//      resolve(__dirname, ...) 到处在用 —— 动态 import 基座前先补上全局值
//      （指 worktree 根，与被打包装载时 __dirname = 配置文件所在目录同口径）。
globalThis.__dirname = new URL('../../../..', import.meta.url).pathname;
const { default: base } = await import('../../../../vite.config.ts');
const resolved = typeof base === 'function' ? await base() : base;
export default {
  ...resolved,
  cacheDir: '/tmp/stratix-vite-cache-task_1797229384787_24',
};

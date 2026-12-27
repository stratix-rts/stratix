/**
 * 「项目抽屉打磨」A/B 取证专用的 vite 配置（task_1797214550031_62）。
 *
 * why 需要它：仓库根 vite.config.ts 的端口写死 7523（本机默认），而 7723/7724/7725/7730
 *   已被别的车道占用（7723 = 另一份检出的前端、7724 = 后端、7725 = ws、7730 = 另一单的取证实例）。
 *   本单要求「本地实例用非默认端口」⇒ 自起一台 7731，root 指本 worktree。
 *
 * 只做三件事：改端口、把 /api 与 /textures 代理到同一台后端 7724、/ws 代理到 7725、
 *   把 @stratix-rts/task-engine 别名到本 worktree 的包源码（node_modules 里那条软链指向另一份检出，
 *   vite 的 fs.allow 会拒掉仓外路径 ⇒ 运行期报「Failed to resolve entry for package」）。
 * 其余全部继承仓库主配置（含 fx 素材清单中间件 —— 少抄它 /fx/fx-bake-manifest.json 会落到 SPA 兜底）。
 *
 * why 是 .mjs 不是 .ts：reports/ 下的 .ts 不在 tsconfig.eslint.json 的 include 里，
 *   仓库 eslint 会报解析错（既有 daynight / a-side-cleanup 目录同样如此）。
 */
import baseConfig from '../../../../vite.config';

export default async (env) => {
  const config = await baseConfig(env);
  const root = new URL('../../../../', import.meta.url).pathname;
  config.root = root;
  const server = { ...(config.server ?? {}) };
  server.port = 7731;
  server.strictPort = true;
  server.proxy = {
    '/api': { target: 'http://127.0.0.1:7724', changeOrigin: true, ws: true },
    '/textures': { target: 'http://127.0.0.1:7724', changeOrigin: true },
    '/ws': { target: 'ws://127.0.0.1:7725', changeOrigin: true, ws: true },
  };
  config.server = server;
  const resolve = { ...(config.resolve ?? {}) };
  resolve.alias = {
    ...(resolve.alias ?? []),
    '@stratix-rts/task-engine': new URL('../../../../packages/task-engine/src/index.ts', import.meta.url).pathname,
  };
  config.resolve = resolve;
  return config;
};

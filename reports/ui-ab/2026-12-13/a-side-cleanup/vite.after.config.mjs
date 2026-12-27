/**
 * 「A 侧渲染清理」取证专用的 vite 配置（task_1797154994290_23 / mission_1797154970606_25 R2 续作）。
 *
 * why 需要它：专用实例 http://127.0.0.1:7723 的 vite **根目录不是本工作区**
 *   （它 serve 的是另一份检出：/src/hud/screens/main-screen-style.ts 里查不到本单的
 *   `hud-badge-overlap` / `hud-bottom-bar-body` 标记），所以修完的代码在 7723 上看不见。
 *   而 7723 是**只读共用实例**，不许我改它的根目录（也不许写主检出）。
 *
 * 做法：照 A/B 取证配方「**前后两轮只换代码版本**」——
 *   本工作区起一台自己的 vite（端口 7730，避开 7723/7724/7725 与 7523-7525），
 *   /api 与 /textures 代理到**同一台后端** 7724、/ws 代理到 7725，
 *   于是「数据 / 视口 / 后端」三者与修前那一轮完全一致，**只有被测代码版本不同**。
 *
 * 本文件只做三件事：改端口、改代理目标、把 @stratix-rts/task-engine 别名到本工作区；
 * 其余全部继承仓库主配置（vite.config.ts）。
 *
 * why 是 .mjs 不是 .ts：reports/ 下的 .ts 不在 tsconfig.eslint.json 的 include 里，
 *   仓库 eslint 会报解析错（既有 daynight 目录同样如此）—— 这里是新增文件，别给 lint 添债。
 */
import baseConfig from '../../../../vite.config';

export default async (env) => {
  const config = await baseConfig(env);
  const server = { ...(config.server ?? {}) };
  server.port = 7730;
  server.strictPort = true;
  server.proxy = {
    '/api': { target: 'http://127.0.0.1:7724', changeOrigin: true, ws: true },
    '/textures': { target: 'http://127.0.0.1:7724', changeOrigin: true },
    '/ws': { target: 'ws://127.0.0.1:7725', changeOrigin: true, ws: true },
  };
  config.server = server;
  // @stratix-rts/task-engine 走**本工作区自己的包源码**：node_modules 里那条链接指向
  // 另一份检出（/home/hotjp/Work/stratix-autopilot/packages/task-engine），它在
  // 本工作区的根之外 ⇒ vite 的 fs.allow 拒绝 ⇒ 运行期报
  // 「Failed to resolve entry for package @stratix-rts/task-engine」。
  // 仓里只 import 裸说明符（无子路径），别名到 src/index.ts 即可（对齐 tsconfig.test.json 的 paths 口径）。
  const resolve = { ...(config.resolve ?? {}) };
  resolve.alias = {
    ...(resolve.alias ?? []),
    '@stratix-rts/task-engine': new URL('../../../../packages/task-engine/src/index.ts', import.meta.url).pathname,
  };
  config.resolve = resolve;
  return config;
};

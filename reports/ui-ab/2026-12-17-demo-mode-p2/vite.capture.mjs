/**
 * 取证用 vite 配置（@since task_1797438685619_1 · 演示面板可读性打磨 P2）。
 *
 * why 不直接用仓库那份 vite.config.ts：它把 /ws 代理到 **7525（StatusSync）**，
 *   而 world-sync 的端点在 7524（见 docs/DESIGN-project-map.md §4.1）——
 *   把 world-sync 打到 7525 ⇒ 永远收不到快照 ⇒ 世界态空 ⇒「项目实例不存在」
 *   （这正是上一轮 R1 的症状，见 reports/ui-ab/2026-12-16-demo-mode-m0/）。
 *   本文件把 /api 与 /ws 都指向**同一台 service**（本机取证实例 7724），根因自解。
 *
 * 为什么是 .mjs 而不是 .ts：reports/ 下的 .ts 不在 tsconfig.eslint.json 的 include 里
 *   ⇒ eslint 报解析错（既有 daynight / swimlane 目录同样如此）。配置本身没有类型负担。
 *
 * 用法（务必带上 world-sync 端点，否则前端退回缺省 7524 → 连不上真机）：
 *   STRATIX_WORLD_SYNC_URL=ws://127.0.0.1:7730/ws/world-sync \
 *   npx vite --config reports/ui-ab/2026-12-17-demo-mode-p2/vite.capture.mjs
 */
import { defineConfig } from 'vite';
import { resolve } from 'path';
import { fileURLToPath } from 'url';

import baseConfig from '../../../vite.config.ts';

const REPO_ROOT = resolve(fileURLToPath(new URL('../../../', import.meta.url)));
/** 取证实例的 service 端口（HTTP + world-sync 同一台）。 */
const SERVICE_ORIGIN = process.env.STRATIX_CAPTURE_SERVICE ?? 'http://127.0.0.1:7724';
/** world-sync 代理目标：与 HTTP 同源（同一台 service 的 WS 口）。 */
const SERVICE_WS = process.env.STRATIX_CAPTURE_WS_TARGET ?? SERVICE_ORIGIN.replace(/^http/, 'ws');

export default defineConfig(async () => {
  const base = typeof baseConfig === 'function'
    ? await baseConfig({ command: 'serve', mode: 'development' })
    : baseConfig;
  return {
    ...base,
    resolve: {
      ...base.resolve,
      alias: {
        ...(base.resolve?.alias ?? {}),
        /**
         * why 指到**仓内源码**而不是 node_modules 里的软链包：
         *   node_modules/@stratix-rts/task-engine 软链到主检出的 packages/task-engine，
         *   它的 dist/esm 是 tsc 产物（内部 import 不带扩展名）⇒ vite 解析包入口失败
         *   （Failed to resolve entry for package "@stratix-rts/task-engine"）⇒ 整页 500。
         */
        '@stratix-rts/task-engine': resolve(REPO_ROOT, 'packages/task-engine/src/index.ts'),
      },
    },
    server: {
      ...base.server,
      host: '127.0.0.1',
      port: Number(process.env.STRATIX_CAPTURE_PORT ?? 7730),
      strictPort: true,
      /**
       * 放行仓外那一份 task-engine 与 LPC 素材（本 worktree 的 assets/spritesheets 是
       *   指到主检出的软链 ⇒ 真实路径在 vite root 之外 ⇒ fs.allow 默认不放行）。
       */
      fs: {
        allow: [
          REPO_ROOT,
          '/home/hotjp/Work/stratix-autopilot',
        ],
      },
      /**
       * 不 watch reports/ —— 取证脚本把 PNG 写进 reports/ui-ab/… ⇒ 写文件触发 dev server
       *   的整页 reload ⇒ 浏览器里的演示面板被重挂载 ⇒ 拍到的是「空态」而不是战报卡
       *   （实测踩过：截图落盘后页面当场重载，状态行回到「空态」）。
       */
      watch: {
        ignored: [
          ...(base.server?.watch?.ignored ?? []),
          '**/reports/**',
        ],
      },
      proxy: {
        '/api': { target: SERVICE_ORIGIN, changeOrigin: true, ws: true },
        '/textures': { target: SERVICE_ORIGIN, changeOrigin: true },
        '/ws': { target: SERVICE_WS, changeOrigin: true, ws: true },
      },
    },
  };
});

/**
 * A/B 取证用的 vite dev server 配置（task_1797684978433_28 · R4）。
 *
 * why 单独一份配置：仓里的 vite.config.ts 面向真机前端（入口 / 素材 / WS 代理），
 *   取证页只需要「把几个 HUD 模块按原样转译出来」这一件事。
 *
 * 三处必须改（否则取证页跑不起来）：
 *   1. `resolve.alias['@stratix-rts/task-engine']` → 本 worktree 的 packages/task-engine/src/index.ts
 *      （node_modules 里那条软链指向**另一份检出**，在仓外 ⇒ vite 的 fs.allow 拒绝 ⇒ 运行期报错）；
 *      `@stratix/contracts` 同理 —— 它在 packages/contracts 的入口指向 `dist/`（未构建时解析不到），
 *      本单的被测组件 import 了 src/core/types（再导出 contracts）⇒ 必须一起别名到 src/index.ts；
 *   2. `server.port` = 自选端口（避开 7523-7525 / 7723-7725 / 7744-7745）；
 *   3. `server.watch.ignored` 忽略 reports 目录 —— 往 reports/ 写 PNG 会触发整页 reload，
 *      把正在拍的页面刷成空态（取证脚本先写 /tmp 再拷回）。
 *
 * 取证页**不连后端**：夹具是假数据，两版同源。
 */
import { defineConfig } from 'vite';
import { resolve } from 'path';

const root = process.cwd();

export default defineConfig({
  root,
  server: {
    host: '127.0.0.1',
    port: 7732,
    strictPort: true,
    fs: { allow: [root] },
    watch: { ignored: ['**/reports/**'] },
  },
  resolve: {
    alias: {
      '@stratix-rts/task-engine': resolve(root, 'packages/task-engine/src/index.ts'),
      '@stratix/contracts': resolve(root, 'packages/contracts/src/index.ts'),
    },
  },
});

/**
 * R4 取证用 vite dev server 配置（task_1798293693153_11 · 看板 M1 R4 收紧）。
 *
 * 机制照抄主仓 ui-ab 先例（reports/ui-ab/2026-12-17-recovery/vite.ab.mjs），适配：
 *   · root = world worktree（真源实现在那边），取证资产在会话工作区 reports/ ⇒ /@fs/ 装载；
 *   · fs.allow 放行 worktree 与会话工作区 reports 目录两边；
 *   · port 7741（避开先例用过的 7733 / 7723-7725 / 7731 / 7732 / 网关 7724）；
 *   · watch.ignored 同时盖住 reports 与 src 全树（写 PNG 触发整页 reload 的坑，先例已踩过）。
 * 取证页不连后端：夹具是假数据。
 */
import { defineConfig } from 'vite';

const root = '/home/hotjp/Work/stratix-world/worktrees/r4-board-m1';

export default defineConfig({
  root,
  server: {
    host: '127.0.0.1',
    port: 7741,
    strictPort: true,
    fs: { allow: [root, '/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1798293693153_11/worktree/reports'] },
    watch: { ignored: ['**/reports/**', '**/src/**', '**/node_modules/**'] },
  },
});

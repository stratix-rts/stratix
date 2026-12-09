# 发版后真实验收：e8e1dbb5

## 结论

**R2 本地验证通过，G2 已通过；端到端发版验收仍为 FAILED，不得记为验收通过。** R2 在独立 worktree 构建后，`verify:task-engine-dist` 实测 `fresh=true`，指定 4 套 Jest 共 39 项测试及 `git diff --check` 均通过。R1 的本地 `verification_failed` 是新 worktree 尚未构建 dist 的环境前置问题，不代表运行中 Gateway 使用旧 dist；R1 health 已实测运行实例 `fresh=true`。

实际执行任务 `task_1796504135338_9` 最终仍为 `failed`，不是 `completed`，失败原因仍为 Token Plan 429。该内层任务没有 G2 与 writeScope 通过证据；R2 的本地 G2 通过不能替代其端到端完成证据，因此不能确认 PR #74 / #75 的端到端发版验收完成。

## R2 收尾实测

- R2 本任务 id：`task_1796504402129_13`。
- 基线：独立 worktree，HEAD 为 R1 WIP `a9b49052453689091037233bc098ea032a2092fa`，初始 `git status --short` 无输出。
- R1 `npm run verify:task-engine-dist` 退出码 **1**，原因是本 worktree 尚未构建 dist；R2 未删除检查、未改写计数，先执行构建再复验。
- `npm run build:task-engine`：退出码 **0**；写入 dist 清单，指纹 `968c7dd2af9676a6e702796d2a6936f3da0a2a22cdd9b5c605cc5ffd8d83ab16`，`files=8`。
- `npm run verify:task-engine-dist`：退出码 **0**；输出 `status=fresh fresh=true`，source/dist 指纹均为 `968c7dd2af9676a6e702796d2a6936f3da0a2a22cdd9b5c605cc5ffd8d83ab16`，覆盖 **8 个源文件**。
- 重跑上方指定 Jest 命令：退出码 **0**；`Test Suites: 4 passed, 4 total`，`Tests: 39 passed, 39 total`，`Snapshots: 0 total`，Jest 报告耗时 `5.15 s`。仍有 jsdom CSS parse 的 `console.error` 输出，但四套均为 `PASS`。
- 测试后 `git diff --check`：退出码 **0**，无输出。
- R2 未修改产品代码，未再派内层任务，也未重复消耗额度；R1 的内层 CC Token Plan 429 失败事实保留不变。

## 服务与 API 实测

- `GET http://127.0.0.1:7724/health` 成功：
  - `commit = e8e1dbb5d4e74091d9eea80924b2b84747d63158`
  - `build.taskEngine.status = fresh`
  - `build.taskEngine.fresh = true`
  - source/dist 指纹均为 `968c7dd2af9676a6e702796d2a6936f3da0a2a22cdd9b5c605cc5ffd8d83ab16`
- `GET http://127.0.0.1:7724/api/agents/manifests` 成功，实取 7 家：`claude-code`、`codex`、`opencode`、`kimi`、`openclaw`、`dsh`、`minimax`。
- `claude-code`：`version.status = verified`，版本 `2.1.337`；`drivability`、`machineEvents`、`finalStructuredOutput`、`session` 均为 `verified`，并带 fixture/probe/test 证据路径。
- vision 未升格：`claude-code`、`codex`、`opencode`、`kimi`、`openclaw`、`dsh` 为 `unknown`，`minimax` 仅为 `documented`；7 家均无 `vision = verified`。

## 指定测试

在当前独立 worktree 执行：

```bash
npm test -- --runInBand --no-cache \
  src/app/services/remote-store/__tests__/remote-store-refresh-recovery.test.ts \
  src/hud/__tests__/main-screen-world-sync-status.test.ts \
  src/hud/__tests__/character-capabilities.test.ts \
  src/app/__tests__/agent-manifest-client.test.ts
```

真实结果：退出码 **0**；`Test Suites: 4 passed, 4 total`；`Tests: 39 passed, 39 total`；`Snapshots: 0 total`；Jest 报告耗时 `5.155 s`。测试期间出现 jsdom CSS parse 的 `console.error` 输出，但四套均为 `PASS`，未将其隐瞒或改记为失败。

## 实际任务与终态

- 本验收会话任务：`task_1796504010368_4`。
- 首次尝试 `task_1796504056563_6` 派给同一 Kimi 角色“衡镜”。等待 60 秒仍为 `queued`；只读 snapshot 证实当前会话 `task_1796504010368_4` 正占用该角色且角色并发为 1。为排除自等待，该排队任务已取消，状态 `cancelled`；它不是完成证据。
- 随后实际执行任务：`task_1796504135338_9`，角色“观澜”，agent=`claude-code`。
  - 派单后真实进入 `running`，不是只读到 queued。
  - worktree `baseCommit` 与 `headCommit` 均为 `e8e1dbb5d4e74091d9eea80924b2b84747d63158`。
  - 连续等待后终态为 **`failed`**，`failureCode = cli_error`，`timed_out = false`。
  - 实际输出：`API Error: Request rejected (429) · 已达到 Token Plan 用量上限`。
  - `g2 = null`，`writeScope = null`，verification 的 `command/exitCode/passed/failed/skipped` 均为 `null`；没有验证通过证据。
  - **是否 completed：否。**

因此，健康检查与测试通过不能替代真实任务完成；本次发版后验收按失败处理。

## UI 边界

本会话未执行 UI=7723 的连续刷新与角色能力 tab 实测，也不代称通过；该项由父会话另行验收。

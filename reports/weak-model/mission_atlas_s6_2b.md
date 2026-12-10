# Mission Atlas S6-2b 真机验收报告

- 角色：验潮（openclaw）；模型：`newapi/glm-5.4`
- 任务：`mission_1796687228840_16` / S6-2b；轮次：首轮，非返修；一次通过率：待父会话复核
- worktree：`/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796689444845_10/worktree`
- 分支：`autopilot/mission-atlas-s6-2b-wiring`；基线 HEAD：`e74b86d3`（`autopilot/mission-atlas-s6-final`）
- 开工时间：`2026-12-08T00:24:14Z`；报告时间：`2026-12-08T00:27:06Z`（均为 `date -u +"%Y-%m-%dT%H:%M:%SZ"`）

## 落盘

`git apply --check` 真实输出：空；退出码 0。`git apply` 退出码 0。只落派单补丁，共六个文件（+248 / −8，其中新测试文件 70 行）：

1. `src/app/main/main-entry.ts`：组合根挂载、焦点归还函数、外部点击豁免、位置量测与观察器、空态自动展开、端口接线、收尾退订与卸载。
2. `src/hud/panels/project-drawer.ts`：函数式焦点归还、豁免选择器、宿主穿透与抽屉可点、位置变量。
3. `src/hud/theme/layer-tokens.ts`：`OVERLAY_REGISTRY` 登记 `project-drawer`。
4. `src/hud/__tests__/project-drawer.test.ts`：新增挂载配套 3 条。
5. `src/app/__tests__/project-drawer-wiring.test.ts`：新增接线测试 7 条。
6. `src/hud/theme/__tests__/layer-tokens.test.ts`：新增登记断言 1 条。

基线核对：`git log --oneline -6` 同时看到 S6-1（`a14a6006`）与 S6-2a（`39aed76e`）；基线等于 HEAD，`origin/master=8368f739`，`autopilot/mission-atlas-s6-final..origin/master` 为空，未发生 master 漂移。`git merge-tree --write-tree --name-only origin/master HEAD` 退出码 0，输出树 `406a1e67716b2e3d281549b2317ad43fce3cecc4`，只读试合并无冲突。未 rebase。

## 运行时

所有 Node/npm/Jest 命令均前置 `env PATH="$(mise where node@23.11.1)/bin:$PATH"`，未使用 `mise exec --`。真实输出：

```text
node=v23.11.1
npm=10.9.2
```

报告前复核：`node -v` = `v23.11.1`；`npm -v` = `10.9.2`。

## 最终验收（三处变异全部还原后，按派单顺序重跑）

1. 定向 Jest（五个路径模式，`--runInBand`）：退出码 0；`Test Suites: 8 passed, 8 total`；`Tests: 149 passed, 149 total`；`Snapshots: 0 total`；`Time: 11.77 s`。开工基线为 7 套 138 条；增量恰为 1 套 11 条，与新增 3 + 7 + 1 条一致。日志：`/tmp/s62b_08.log`。
2. `npm run typecheck && npm run typecheck:app && npm run typecheck:tests`：三项退出码均 0，无 TypeScript 诊断。日志：`/tmp/s62b_09.log`。
3. `npx eslint --max-warnings 0 src/app/main/main-entry.ts src/hud/panels/project-drawer.ts src/hud/theme/layer-tokens.ts`：输出空，退出码 0。日志：`/tmp/s62b_10.log`。
4. `git diff --check`：输出空，退出码 0。日志：`/tmp/s62b_11.log`。

## 变异抽检

三处均先 `cp` 备份、`diff -q` 确认变异生效，再跑第 1 条验收；每处跑完立即还原，`cmp` 退出码均 0。

| 变异 | 预期 | 真实结果 | 结论 |
| --- | --- | --- | --- |
| ① 删除 `main-entry.ts` 的 `projectDrawer: projectDrawerToggle,` | 接线用例红 | `project-drawer-wiring.test.ts` 1 条失败；`1 failed, 148 passed, 149 total`；Jest 退出码 1 | 杀死 |
| ② 改成 `if (projectDrawer.element.open)` | 空态用例红 | `project-drawer-wiring.test.ts`「空态自动展开…」1 条失败；`1 failed, 148 passed, 149 total`；Jest 退出码 1 | 杀死 |
| ③ 删除 `project-drawer.ts` 的宿主 `pointer-events: none;` | 样式事实用例红 | `project-drawer.test.ts`「17 样式事实…」1 条失败；`1 failed, 148 passed, 149 total`；Jest 退出码 1 | 杀死 |

日志依次：`/tmp/s62b_03.log`、`/tmp/s62b_05.log`、`/tmp/s62b_07.log`。3 处全部杀死，0 处存活。

## 偏差与自裁

无。补丁之外未改任何源码、测试、依赖或 lockfile；仅新增本报告。`src/hud/screens/*`、`atlas-screen.ts`、`atlas-catalog.ts` 无 diff，废弃声明原样保留。未 push、未开 PR、未 merge/rebase/amend；未跑全量 Jest（按派单由父会话负责）。

验收通过。

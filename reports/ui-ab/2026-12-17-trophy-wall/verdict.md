# 战果墙（像素勋章墙）取证 verdict — task_1797441293405_14

> 拍摄：2026-12-17 · 取证实例：本 worktree 自起 vite（`7740`），`/api` 与 `/ws` 同指 **真实实例 7724**
> （world-sync 走 7724 而不是仓库默认那份把 `/ws` 指到 7525 的代理）。
> 脚本：`capture-trophy-wall.mjs`（playwright + 系统 chromium）· 配置文件：`vite.capture.mjs`。

## 1. 这不是「代码版本 A/B」，是「打开前 / 打开后 / 空态」三态取证（如实说明）

战果墙是**全新面板**（基线 `origin/master` 里根本没有这个组件，也没有它的入口按钮）
⇒ **不存在可对比的基线代码**，同视口「只换代码版本」的 A/B 在本单不成立。

因此取证采三态：

| 状态 | 文件 | 含义 |
|---|---|---|
| 打开前 | `before-board.png` / `before-page.png` | 任务看板头栏（含新增的『战果』入口），战果墙还不存在 |
| 打开后（**真数据**） | `after-panel.png` / `after-page.png` | 战果墙面板，数字**全部**来自真实实例 7724 的真实任务结果信封 |
| 空态 / 无记录态 | `empty-panel.png` | 同一个组件 + `port = null` ⇒ 走「读口未接线 → 全章未记录」那条**真实代码路径** |

## 2. 真数据读回（脚本 stdout 原样，`wall` 段）

```
summary: 统计窗口 80 条终态任务 · 40 完成 · 40 失败 / 异常
foot:    数据源：任务看板批量视图（done + failed）的结果信封 · 统计口径：批量视图每个视图最近 40 条（有界窗口，不是全量历史）

累计改动行数   577599 行   +576076 / -1523 · 80 项未计行（不计入总数） · 改动文件 658 个
测试通过数     10746 项   失败 0 项 · 43 条无计数
交付数         40 次      PR 链接未记录（结果信封无 PR URL 字段）
连续绿档天数   0 天       截至最近有记录的日期（2026-12-17） · 最近有记录的那天有失败 / 异常任务
完成任务数     40 条      统计窗口内 80 条终态任务
```

数字逐条可核：批量视图 `GET /api/tasks?view=done|failed`（每视图 limit=20，最多 2 页 ⇒ 80 条终态任务）。

**连续绿档天数 = 0 是真相，不是 bug**：最近有记录的一天（2026-12-17）里有失败 / 异常任务
⇒ 按「当天全绿才算绿」的判据，当天不算绿 ⇒ 连续档数归零。面板把这条原因写在脚注里。

## 3. 空态 / 无记录态读回（`emptyWall` 段）

```
summary: 批量视图没有返回终态任务结果 · 战果墙全章「未记录」（不编数）
error:   读取失败：任务结果读口未接线
五枚勋章：changed-lines / tests-passed / deliveries / green-streak / completed-tasks
          全部 recorded=false，值全部「未记录」
```

画面上五枚是**灰章**：虚线框 + 灰色像素 + 值写「未记录」+ 每枚写明缺什么
（「没有已完成任务（改动脉络不存在）」/「没有测试计数记录」/「终态任务没有时间戳记录（不拿当前时钟补）」/…）。

## 4. 自评（父会话复看时按这几条核）

1. **数据是真的**：面板只读任务看板那条批量视图读口（同一台 service 的同一批信封），没有第二份状态源，
   没碰演示回放链（`demo-playback.ts` / `battle-report.ts` 零改动）。
2. **数字都有出处**：改动行数来自 `changes.files[].added/removed`；测试数来自 `verification.passed`；
   交付数来自「headCommit / wipCommit / g2=passed / 报告路径」四类交付证据；绿档来自 `timing.completedAt` 的本地自然日。
3. **不编数**：PR 链接信封里没有 ⇒ 恒写「PR 链接未记录」；没时间戳 ⇒ 「不拿当前时钟补」；
   没逐文件行数 ⇒ 「未记录」而不是 0；没有证据的勋章画成灰章。
4. **窗口有界且写明**：每视图 2 页 × 20 条，面板脚注写「有界窗口，不是全量历史」。
5. **像素是真像素**：图标是 16×16 字符网格 → `shape-rendering="crispEdges"` 的 SVG（不新增位图资产），
   守卫逐行核对网格等长且非空。

## 5. 取证环境的已知妥协（如实写）

- **掐掉 `/spritesheets/**`**：活机 18 个角色触发 UnitLayer 精灵表 LRU 活锁（页面 300s 起不来），
  两侧同样掐 ⇒ 画面差异只来自代码；代价是战场上没有角色立绘（HUD 与面板不受影响）。
- **`pageErrors` 里的 `Failed to load resource: net::ERR_FAILED`** = 被我们主动 abort 的精灵表请求，不是页面报错。
- **空态是独立证据页**（`empty-state.html` + `empty-state.mjs`）：它挂的是**同一个组件**、
  同一套皮肤 token，只是依赖 `port = null` ⇒ 走真实代码路径，不是画一张假的空墙。

## 6. 复现命令

```bash
# 1) 取证 vite（本 worktree 自起，7740 端口；/api 与 /ws 都指 7724）
STRATIX_WORLD_SYNC_URL=ws://127.0.0.1:7740/ws/world-sync \
  npx vite --config reports/ui-ab/2026-12-17-trophy-wall/vite.capture.mjs

# 2) 拍三态
node reports/ui-ab/2026-12-17-trophy-wall/capture-trophy-wall.mjs \
  http://127.0.0.1:7740 reports/ui-ab/2026-12-17-trophy-wall
```

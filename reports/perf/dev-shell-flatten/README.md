# dev 后端启动壳层压平（tsx CLI → node --import tsx）RSS 对照证据

任务：task_1798336221036_12（性能瘦身#2+#5）
日期：2026-12-27　分支：stratix/task_1798336221036_12　node v23.11.1
基点：origin/master HEAD = `916d18bd`（chore(task-engine): files 列表补 LICENSE）

## 口径

- 工具：`scripts/perf/dev-shell-flatten.mjs`（本单新增，本证据目录的采样器）。
- 采样：每链 ≥3 轮，轮内 `/health` 200 后热身 6s，每 2s 采样 6 次，取轮内中位数；对照表取 3 轮中位数的中位数。
- 三层口径（每轮进程树构成见 `raw/*.log` 的 tick-0 全树 dump，逐 pid 可核）：
  - **full-tree**：rootPid 整棵子树；
  - **backend-chain**（主口径）：gateway 向上爬到 npm 壳为止的子树——npm 链 = nodemon→sh→gateway
    （剥离 npm 壳本身），dev.mjs 链 = gateway 单点（改前是 tsx CLI→loader 两点，同理剥 launcher 自身）；
  - **gateway-subtree**：cmdline 命中 `src/stratix-gateway/index.ts` 的真 gateway 树（tsx 壳根优先，
    排除 nodemon/sh -c/loader.mjs 等包装层文本噪声）。
- 隔离：每轮 DATA_DIR/STRATIX_LOG_DIR/XDG_* 全落 os.tmpdir() 暂存目录，跑完即删；端口 17524/17525
  （dev.mjs 链因 `scripts/dev.mjs:255` 硬编码 PORT/WS_PORT=7524/7525，探针按实际端口核对）；
  采样器只读 /proc，不写被测进程的数据目录。轮后 SIGTERM 组收树 + SIGKILL 兜底，全部轮次残留=0。
- vite 排除：dev.mjs 阶段会顺手拉起 vite（编排面），vite 子树单列、不计入 backend-chain/gateway-subtree
  （vite 子树中位 ~359–367 MiB，与 gateway 链无关，核对用）。

## 对照表（MiB，3 轮中位数的中位数）

| 链 | 口径 | 改前 | 改后 | Δ | 出处 summary |
|---|---|---|---|---|---|
| `npm run dev:backend` | backend-chain | 310.9 | 255.8 | **-55.1** | raw/npm-run-dev-backend.before.2026-12-27T02-29-58 / after.2026-12-27T02-39-59 |
| `npm run dev:backend` | gateway-subtree | 237.8 | 180.4 | **-57.4** | 同上 |
| `node scripts/dev.mjs` | backend-chain | 241.1 | 173.8 | **-67.3** | raw/dev-mjs-backend.before.2026-12-27T02-37-01 / after.2026-12-27T02-41-11 |
| `node scripts/dev.mjs` | gateway-subtree | 241.1 | 173.8 | **-67.3** | 同上（改后 gateway 即树根，两层口径重合；改前两层同为 tsx 直跑树） |

补充参考：full-tree 改前/改后（npm 链 379.1→323.9；dev.mjs 链 673.2→605.4，含 vite 子树 ~359–367 单列不减）。

## 数字链（主口径 backend-chain 的构成核对）

- **改前 npm 链**（raw/npm-run-dev-backend.before.2026-12-29-58.log tick-0 dump，round 2）：
  npm 71.5（剥离，不计入 backend-chain）+ **nodemon 95.0 + tsx CLI 73.2 + loader/gateway 188.1 = 356.3**（tick-0 值，
  6 采样中位 = 310.9——热身后回落）。树构成 = nodemon → sh → tsx CLI → loader 子进程，壳层可见。
- **改后 npm 链**：nodemon → sh → **gateway 单点**；gateway-subtree 中位 180.4
  （vs perf-baseline 生产 gateway 134.4：dev 仍带 tsx loader/transform 常驻，属预期残差）。
- **改前 dev.mjs 链**：launcher → tsx CLI → loader = 241.1（中位）；**改后**：launcher → `node --import tsx …` 单点 = 173.8。
- 与 perf-baseline.md §5 建议 2/5 预估（dev 后端 -60~150 MiB）方向一致：dev.mjs 链 -67.3，npm 链 -55.1（backend-chain）/
  -57.4（gateway-subtree）。差异在轮内中位数口径 vs 基线报告的 tick 均值口径，如实记录。

## 真机验证（验收 2）

- `npm run dev:backend`（PORT=17524/WS_PORT=17525，隔离数据面）：/health 200（`{"status":"ok",…}`）、SIGTERM 优雅收树
  （日志尾行 `[Gateway] Shutdown completed successfully`）、残留核查 0。
- `node scripts/dev.mjs`（7524/7525，隔离数据面）：/health 200、优雅收树（`Shutdown completed successfully`）、残留 0。
- 另冒烟单进程直跑 `node --import tsx src/stratix-gateway/index.ts`（17526/17527）：health 200 + 优雅退出。

## raw 文件清单

| 文件 | 内容 |
|---|---|
| `{chain}.{phase}.<stamp>.log` | 逐轮启动日志 + tick-0 全树 dump（逐 pid rss/cmd 可核） |
| `{chain}.{phase}.<stamp>.csv` | 逐 tick 三层口径 RSS 时序（tick,epoch_s,layer,rss_mib,node_count） |
| `{chain}.{phase}.<stamp>.summary.json` | 每轮数值 + median-of-medians 汇总 |
| `superseded/` | 3 份废弃 run（第一版采样器识别口径修正前的数据），保留供审计 |

## 环境形态备注（不影响本单结论，如实记录）

- 本 worktree 的 `src/{electron,hud,world,spike}` 是 `.dev-fallback` 软链形态（worktree 物化形态），守卫
  `check-no-src-artifacts` 扫描跳过软链 → 豁免计数 9→8，其防腐用例的「真仓绿行」断言在本 worktree 红属
  **环境形态冲突**（共享检出同命令 9 处命中、绿）；A/B 回退复测（diff 回退到 HEAD 后复测）失败完全一致，先在性已证。
- 本 worktree 的 git index 对沙箱只读（`index.lock` 只读文件系统），sync 脚本自身有「索引只读 ⇒ 交付面兜底豁免」
  设计内分支；stash 全仓共享（共享主 git-dir），本次取证后的恢复动作是手工回退/恢复两行 + 重跑 sync-dev-fallback。
- shared worktree9 index 只读同样命中 typecheck 前置 build:task-engine（写入失败但命令 exit 0，产物在位，进程内 fresh 读回）。
- `src/hud/**` 的 TS2307/TS7006 ×7 是 world 上游漂移（`@stratix-rts/task-engine` 新包名 vs 主仓旧 lock）× 软链物化形态
  的环境形态冲突，与本单 diff 零交集，A/B 已证先在。

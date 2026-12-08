# 复核报告 · stratix_task_assign 间歇性 unknown_character：根因、现状、回归钉子

- 编组任务：`mission_1796650494948_11`（P1）· 任务：`task_1796759461671_10`
- 角色：砌墨（openclaw 通道）· 模型标识：`newapi/glm-5.4`（取自运行时上下文）
- 任务号来源：派单文本 + worktree 目录名。`world-snapshot.json` 里只核到编组任务号（`grep -c -F` 命中 1 处），任务号本身在真源里 0 命中，**未核到**。
- 一次通过率：待父会话复核。本轮一次交付，无返修。

## 0. 开工现场（实际输出）

```
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796759461671_10/worktree
$ git rev-parse --abbrev-ref HEAD
autopilot/mission-unknown-character-root-cause
$ git log --oneline -3          （开工时，HEAD = origin/master）
093fe39b Merge pull request #173 from stratix-rts/autopilot/reports-20261209-c
5d060fd6 docs(reports): 父会话真机取证原文 · d91a397c（限流熔断持久化）
e2f45566 docs(reports): 发版验收核对报告 · d91a397c 限流熔断跨重启持久化（task_1796758247233_4）
$ node -v / npm -v
v23.11.1 / 10.9.2
```

- 开工机器钟：`2026-12-09 03:51:10 CST`；写本行时机器钟 `04:00:48 CST`。耗时以 Stratix 的派单时间戳（12-09 03:51）与交付 commit 的时间为准，这里不另算起止。
- 基线漂移：派单写的当前 master 是 `d91a397c`，worktree 基线是 `093fe39b`（多出 PR #173：两份纯报告，2 文件 +269 行）。与写范围无交集；`git merge-tree --write-tree origin/master HEAD` 无冲突。
- `git -C <主检出> worktree list | grep <分支名>`：只匹配到本任务的 worktree 一条。

## 1. 结论先行

先把状态画清楚：**MCP 的角色名册就是 `state.characters`，而这份名册会被「进出副本」整份替换。** 替换那一轮没被带过去的角色，对 `stratix_task_assign` 立刻就是 `unknown_character`，直到切回本副本或重启再被带回来。所谓「间歇性」，是「有没有客户端在这段时间进 / 出了副本」。

三条要点：

1. **整份替换点只有两处，事故版本和当前 master 逐字节相同 —— 没有被修。**
   `src/app/services/persistence/instance-loader.ts:242`（`project.enter` 的 load）与 `:253`（`project.exit` 的 unload，直接清空 characters）。
2. **父会话的假设：方向对，关键前提不成立。** 「`project.enter` 整份替换会擦掉角色」成立；但「task_210_06 修的、之后修掉了」不成立 —— task_210_06 的修复提交 `399013ba`（12-05 20:10）**早于**事故版本 `3a8f4bb3`（12-07 20:46），事故是在已含该修复的代码上发生的。它修的是「进默认沙盒时快照角色被库侧读空」；没修的是「进了别的副本 / 退出副本时，本副本角色被换出 store，而守门只认 store」。
3. **`3a8f4bb3` 之后与本题相关的变化只有一类：characters 表有了写入点（角色写穿）。** 它让「开机后新建的角色」在替换之后读得回来，但不改变替换点，也不改变守门口径。

## 2. 根因（`3a8f4bb3`，file:line 均抄自 `grep -n`）

### 2.1 谁在整份替换 `state.characters`

全仓非测试源码里 `replaceEntities(` 的调用点只有两处（`git grep`，两版结果相同）：

| 位置 | 触发 | 做了什么 |
|---|---|---|
| `src/app/services/persistence/instance-loader.ts:242` | `project.enter` → `src/core/runtime.ts:439` `loader.load` | `store.replaceEntities(snapshot)` 整份替换 |
| `src/app/services/persistence/instance-loader.ts:253` | `project.exit` → `src/core/runtime.ts:532` `loader.unload` | `replaceEntities({ …, characters: [], units: [] })` 全清 |

- 替换的实现：`src/core/store.ts:370`，角色在 `:379` 按 `MAX_CHARACTERS`（`src/core/types.ts:706`，64）截断后整份写入。
- 替换进去的角色从哪来：`src/app/services/persistence/instance-loader-node.ts:490` 起拼装 —— `:492` 先取 **store 里属于目标副本的角色**（provider 在 `src/app/services/persistence/instance-loader.ts:102`，过滤条件在 `:106-107`：`instanceId ?? 默认沙盒 === 目标副本`），`:501` 再补 **characters 表里该副本的行**，`:539` 盖上归属返回。
- 所以：进默认沙盒 ⇒ 沙盒角色留着；**进别的副本 ⇒ 别的副本以外的角色全部换出 store；退出副本 ⇒ 全部清空**。换出之后没有任何机制自动换回来（HUD 的自动进入只在启动时判一次：`src/app/services/world-navigation-preferences.ts:54`、`:70-71`）。

### 2.2 为什么表现为 unknown_character

- `stratix_task_assign`：`src/stratix-gateway/mcp/tools/task.ts:457` 取 `host.getWorldState()`，`:501` 交给 `guardCharacter`。
- 守门：`src/stratix-gateway/mcp/tools/common.ts:43`；`:50` 只做 `state.characters.find(...)`，查不到在 `:52` 抛 `unknown_character`「未找到角色「…」的档案」。
- `stratix_registry`（`src/stratix-gateway/mcp/tools/registry.ts:44`、`:49`）、`stratix_world_snapshot`（`src/stratix-gateway/mcp/tools/world.ts:247`、`:249`）与守门读的是同一份状态（`src/stratix-gateway/mcp/context.ts:158` `getWorldState: () => store.getState()`）。
- 旁证 —— 同一个组合根里已经有另一把尺子：派单 cwd 用的 `resolveCharacter`（`src/stratix-gateway/service/boot.ts:323`，`:326` 内存没有就补查库行）承认「store 里可能没有这个角色」；守门没有走这把尺子。

### 2.3 逐项排除（派单点名的四个候选）

| 候选 | 结论 | 依据 |
|---|---|---|
| 开机恢复 | 不是。三步都是**按 id 合并**，不整份替换 | `boot.ts:701` 快照恢复（`service/world-snapshot.ts:331`，`:371` 合并）；`boot.ts:711` 回写库（`service/world-restore.ts:113`）；`boot.ts:754-755` 库恢复（`world-restore.ts:51`，`:77` 合并） |
| `project.enter` 读侧 | **是** | 见 2.1 |
| agent 检测刷新 | 不是。只写 `detectedAgents` | `boot.ts:802` → `service/agent-detection.ts:108` → `store.ts:355` |
| 名册物化 | 不是直接原因。只往库里写行，下一次读侧才读得到 | `instance-loader-node.ts:467`；默认沙盒直接跳过（`roster-materializer.ts:34-40`） |

### 2.4 触发时序（journal 只读取证，`stratix-autopilot.service`）

| 时刻（12-07） | 事实 | 来源 |
|---|---|---|
| 20:46:52 | 专用服务停 / 起（`3a8f4bb3`） | journal `Stopping` / `Started` |
| 21:22:49–21:23:30 | 一个 UI 客户端加载并轮询：`GET /api/drivers`、`/api/atlas/copilot-agent`、`/api/tasks?view=…`、`/api/atlas`、`/api/preferences/onboarding`，随后每约 8 秒拉任务列表 | journal |
| 21:26:39 起 | UI 加载后的第一批 `POST /mcp`（21:26:39 ×3、21:27:18 ×3、21:27:40、21:28:15、21:28:28 ×3、21:30:22 ×2、21:30:34 ×2） | journal |
| 21:38:58–59 | 专用服务再次重启 | journal `Stopping` / `Started` |
| 21:39:15 起 | MCP 调用恢复 | journal |

读法：UI 客户端加载后约 4 分钟，是父会话记录的失败窗口（21:25–21:31）里的第一批 MCP 调用；服务重启（开机大厅态、无客户端进副本）后恢复。这与「进 / 出副本触发整份替换 → 重启恢复」吻合。

**没能证明的一环**：journal 不记录 `project.enter` 的目标副本，21:22:49 那次加载进了哪个副本事后查不到。另外日记写的「21:33 服务重启」与 journal 不符（本单元 21:30–21:36 无启停，实际是 21:38:58）。

## 3. 修复提交 / 缺口

- task_210_06 的修复：`399013ba`（12-05 20:10）`fix(service): keep restored entities across project.enter on restart recovery` —— 读侧带上 store 角色 + 开机把快照角色回写库。**事故版本已含**。
- 之后的提交里没有一条改动 2.1 / 2.2 的替换点与守门（见 4.1）。
- 相关的唯一变化：角色写穿 —— `31800d4d`（12-08 17:31，`task_1796721363610_12` 的 WIP 提交）经 PR #150（`8904e69f`，12-08 17:39）进 master；`601396a5`（12-09 01:34）追加改绑 / 解绑写穿，`635bc279`（12-09 01:18）加 model 列。落点 `src/stratix-gateway/service/stratix-service.ts:340-389`（守门在 `:361`），gateway 经 `src/stratix-gateway/index.ts:291-292` 把 storage 传进 boot。

**还差什么（本单不许改源码，交父会话另派）**：

1. 守门与名册的取数口径：`guardCharacter` / `stratix_registry` / `stratix_world_snapshot` 应按「全量名册」解析角色（当前副本的 store 角色 ∪ 库行），而不是只认被替换过的 `state.characters`。`boot.ts` 的 `resolveCharacter`（master `:332`、`:335`）已是这个口径，可直接复用。
2. 或者从产品层定：切副本只换 HUD 的投影，不换 MCP 的世界态。这是决策，不是实现细节。
3. 给 `project.enter` / `project.exit` 补一行日志（目标副本 + 替换前后角色数）。这次要靠 HTTP 读请求的形状去猜「有人进了副本」，下次不该再猜。

## 4. 现状核对清单（当前 master `093fe39b`）

| # | 核对项 | 结果 | 依据 |
|---|---|---|---|
| 4.1 | 整份替换的调用点 | **仍是且仅是两处，未改** | `git grep replaceEntities(` 两版同为 `instance-loader.ts:242`、`:253` |
| 4.2 | 替换进去的角色怎么拼 | 未改 | `instance-loader-node.ts` 两版 `git diff --quiet` 无差异 |
| 4.3 | `replaceEntities` 实现 | 未改 | `src/core/store.ts` 无差异 |
| 4.4 | 守门只认 `state.characters` | 未改 | `mcp/tools/common.ts`、`task.ts` 无差异 |
| 4.5 | 名册 / 快照工具与守门同一份状态 | 未改 | `registry.ts` 无差异；`context.ts` 有差异但 `getWorldState` 仍是 `() => store.getState()`（行号 `:158` → `:170`） |
| 4.6 | 开机恢复三步 | 未改，合并式 | `service/world-restore.ts` 无差异 |
| 4.7 | agent 检测刷新 | 未改，不碰 characters | `service/agent-detection.ts` 无差异 |
| 4.8 | 名册物化 | 未改 | `roster-materializer.ts` 无差异 |
| 4.9 | characters 表写入点 | **新增**（写穿） | `stratix-service.ts:340-389`；已有 `character-write-through.test.ts` 钉住 |
| 4.10 | HUD 开机自动进上次项目 | 未改（`3a8f4bb3` 即有） | `src/app/main/main-entry.ts:1058`、`:1061-1062` → `src/app/services/world-navigation-preferences.ts:78` |

## 5. 回归用例清单

### 5.1 新增（本单）：`src/stratix-gateway/service/__tests__/character-survives-entity-replace.test.ts`

夹具照 `restart-recovery-enter.test.ts`：真 SQLite + 真 `world-snapshot.json` + 真 `bootStratixService`，经 core 总线发命令，不 mock 库、不 mock store。

| 用例 | 钉的行为 | `3a8f4bb3` | master |
|---|---|---|---|
| ① 开机后新建的角色：切到别副本再切回（两轮整份替换）仍在名册里，角色守门认得 | 整份替换之后读 characters 不丢角色 | **红** | 绿 |
| ② 现状断言（未修的缺口）：停在别的副本期间，本副本角色对角色守门是 unknown_character | 记录事故形状；修掉时这条会红，提醒改断言 | 绿 | 绿 |

守门断言走的是 `stratix_task_assign` 同一个函数 `guardCharacter`；`detectAgents: false` ⇒ 过了角色关的角色停在 `agent_not_installed`，只看它有没有被判不存在。

**「旧代码上会红」的证明**（`git archive 3a8f4bb3 | tar -x -C /tmp/uc-old`，软链 node_modules，把新用例拷过去跑，跑完已删）：

```
OLD_EXIT=1
✕ 开机后新建的角色：切到别副本再切回（两轮整份替换）仍在名册里，角色守门认得
✓ 现状断言（未修的缺口）：停在别的副本期间，本副本角色对角色守门是 unknown_character
Expected: ArrayContaining ["ch-snap", "character_1796759771143_1"]
Received: ["ch-snap"]
Tests:       1 failed, 1 passed, 2 total
```

**变异抽检**（master 导出到 `/tmp/uc-mut`，跑完已删；worktree 全程未被改动）：

| 轮 | 改法（`stratix-service.ts:361`） | 结果 | 判定 |
|---|---|---|---|
| 1 | `if (!storage?.upsertCharacters \|\| true) return;` | `Tests: 0 total`（套件编译失败） | 不算杀死，换改法 |
| 2 | `… || storage.upsertCharacters.length < 0) return;` | 2 passed | 条件恒假 = 没改上，不算存活 |
| 3 | `… || storage.upsertCharacters.length >= 0) return;` | `1 failed, 1 passed`，`Received: ["ch-snap"]` | **杀死** |

结论：用例①咬的正是写穿这一处；关掉写穿，master 与 `3a8f4bb3` 失败形状一致。

### 5.2 既有（逐条点名）

- `restart-recovery-enter.test.ts:177`「重启 → 进默认沙盒：角色 / 单位 / 终态任务与快照同源一致，副本隔离不回归」—— 钉 task_210_06（进沙盒不擦角色）。其中 `:273-280` 明确断言「切到别副本，沙盒实体不串入 store」，`:284` 起断言「回沙盒实体照常可达」—— **它把事故形状钉成了期望行为**。
- `restart-recovery-enter.test.ts:296`「角色归属随档：快照里带 instanceId 的角色重启后进对的副本，不串沙盒」。
- `default-sandbox-boot.test.ts:95`「boot：project.enter(DEFAULT_INSTANCE_ID) 能进 ⇒ 存量数据可达（R1-04）」。
- `character-write-through.test.ts:103`（五条写命令即查库）、`:246`（多副本不串写）、`:287`（改绑 / 解绑写穿）。
- 以上没有一条覆盖「开机后新建的角色经过一轮替换」或「替换期间守门的行为」—— 由 5.1 补上。

## 6. 父会话的 90/90 探活读数（父会话所做，本单只转述）

来源：主会话日记 `memory/2026-12-09.md:67`。父会话在 `d91a397c` 重启后 1.5 分钟内，18 个角色 id × 5 轮共 90 次 `stratix_task_assign`（合法入参、不带 driver）全部停在 `driver_not_active`，零 `unknown_character`，零副作用。

我的读法：它证明**开机路径健康**（重启后名册完整）。它没有触碰触发条件 —— 重启后 1.5 分钟内没有客户端进 / 出副本，替换从未发生 —— 所以不能用来否定运行期替换这个缺口。要补的探针：在 `project.enter(别的副本)` 或 `project.exit` 之后跑同一组 18 个 id；按用例②，预期全部 `unknown_character`。

## 7. 验收（最后一次改动新用例之后按派单顺序跑；`nproc` 20，开跑时 load 0.66 / 0.87 / 1.54）

运行时：每条命令前置 `env PATH="$(mise where node@23.11.1)/bin:$PATH"`；`node -v` = v23.11.1，`npm -v` = 10.9.2。机器钟 03:56:28 → 03:58:19 CST。

| # | 命令 | 退出码 | 关键行 |
|---|---|---|---|
| 1 | `npm run typecheck && npm run typecheck:app && npm run typecheck:tests` | 0 | 三段均无报错 |
| 2 | `npx jest src/stratix-gateway/service/__tests__ --runInBand` | 0 | `Test Suites: 26 passed, 26 total` · `Tests: 211 passed, 211 total` · 10.495 s |
| 3 | `npx jest src/architecture --runInBand` | 0 | `Test Suites: 5 passed, 5 total` · `Tests: 31 passed, 31 total` · 6.24 s |
| 4 | `npx jest --maxWorkers=4` | 0 | `Test Suites: 1 skipped, 533 passed, 533 of 534 total` · `Tests: 19 skipped, 8677 passed, 8696 total` · 60.368 s |
| 5 | `git diff --check`（暂存后再查 `git diff --cached --check`） | 0 / 0 | 无输出 |

基线说明：本单没有单独跑一遍「落盘前」的基线（时间预算给了取证），所以不报增量；新增为 1 套 2 条，全量里的 1 套 skipped / 19 条 skipped 不是本单引入（新文件两条均实跑并通过）。

## 8. 偏差

1. **只能做出一条「旧红新绿」。** 派单要求新用例「在 `3a8f4bb3` 上红、master 上绿」。直接复现「老角色被整份替换换出」的用例做不到这一点 —— 该行为两版相同，这种用例只会两边同红或两边同绿。所以拆成两条：① 写穿带来的真实差异（旧红新绿）；② 缺口现状断言（两边绿，写明不是期望行为）。
2. **用例①钉的不是事故里那两个老角色。** 它钉的是同一机制下「开机后新建的角色」这一类；织云 / 砚青当晚为什么恰好是这两个被换出，见第 9 节。
3. **未改任何源码**，按派单。第 3 节的三条建议未实现。

## 9. 已知限制

- **没开库**（派单禁止）：characters 表当晚的行无从核对，「这两个角色当晚在不在表里、归属是哪个副本」没有直接证据。当前 `world-snapshot.json` 里 18 个角色归属都是 `wsp_sandbox`，但那是今天的状态，不能倒推 12-07。
- **journal 不记 `project.enter` 的目标副本**：21:22:49 那次加载进了哪个副本、是 HUD 自动进入（`world-navigation-preferences.ts:78`）还是探针脚本点的「进入项目」，无法分辨。
- **父会话记录的「同时段名册与快照都列着这两个 id」与机制在同一时刻互斥**：名册与守门读同一份 state（`registry.ts:44` / `task.ts:457`），名册列得出来守门就不会判不存在。要么那两次读数取自替换前或重启后，要么当时进的就是沙盒而这两个角色的归属不在沙盒。查不到当时的原始回执（`sessions_search` 无命中），**这一点未解**。
- 没在真机上重放（不许碰运行中的专用实例）；缺口的行为级复现只在单测里（用例②）。
- `7723` 网页端是否走 `src/app/main/main-entry.ts:1058` 这段自动进入，未核实（那段是 Electron 主入口的接线）。

---

交付物：新增用例一个文件 + 本报告，一条提交；`git status --short` 为空。临时目录 `/tmp/uc-old`、`/tmp/uc-mut` 已删。

先把状态画清楚 —— 名册跟着活跃副本走，守门就该说清楚，而不是让派单的人去猜。敬礼。

# 池归属与容量约束：池维度可见性 + 限流验收守卫

任务：task_1797381363436_13（SPEC：mission_1797380479374_4）　执行：试墨（minimax）　日期：2026-12-16

```text
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797381363436_13/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1797381363436_13
```

## 0. 结论（三句）

1. **A（真缺口）已补**：`stratix_usage_list` 加 `pool` 分组维 —— 键就是账目事件上的池名（**零 join**，复用 core `byPool` 同一把尺）；**显式点名才出组**，缺省 `group_by=instance` 的回执形状与既有四维**逐字不变**；core 聚合语义一字未改。
2. **B（真缺口）已补**：`world_snapshot` 的 `characters` 段带 `pool` —— 从角色继承的 **worker 画像**（能力登记表）标注现读现算，**不新增状态源**；没挂表 / 读不出来 / 没对应画像 / 画像没标池 ⇒ 一律 `null`（如实 null，不反推）；截断与 limit 语义不动。
3. **C：限流不是真缺口，是命名错位** —— 池并发上限**已存在**（`poolCapacityOf` + match.ts 的池容量门），但 SPEC 写的原因码 `pool_throttled` 在代码里是**唤醒节流门**；池容量满的真实码是 **`pool_full`**。本单**不改泵的既有裁决**（铁条），改钉**真实码**并把两扇门的区别钉进守卫测试。

## 1. 现状考据对照表（哪条已存在 / 哪条是本单新增）

| SPEC 说的 | 考据结论 | 出处 |
| --- | --- | --- |
| ① 池并发限流已存在（策略的 concurrency） | **已存在**，未改 | `src/core/dispatch/pump.ts:554-561` `poolCapacityOf(pool, policy, groups)`（策略 `pools.*.concurrency` 优先，否则池内各记录并发位之和）；`src/core/dispatch/match.ts:470-472` 的池容量门 |
| ① `pool_throttled` 原因码 | **名字对不上**：容量满的码是 `pool_full`；`pool_throttled` 是**唤醒节流门**（`match.ts:458-459`，`state.throttledUntil > now`） | `src/core/dispatch/match.ts:38-44`（池门十条次序）、`:458-472` |
| ② 画像 pool 标注已存在 | **已存在**，未改 | `src/stratix-gateway/mcp/tools/capability.ts:104-112`（`poolPredicate`：patch.pool 必须逐字命中策略 `pools` 的键名，否则 `unknown_pool`）、`:189` / `:204`（投影 `pool: record.pool ?? null`）；`src/core/dispatch-policy/types.ts:62-76`（`DispatchPolicyPool` = modelFamilies / concurrency / wakeIntervalMs） |
| ③ core `byPool` 聚合已存在 | **已存在**，未改 | `src/core/usage/usage-extract.ts:183`（`byPool` 选项）、`:187`（`UsageGroupKind` 含 pool）、`:261`（组键 = `event.pool ?? USAGE_UNGROUPED_KEY`）、`:229`（`USAGE_UNGROUPED_KEY = '(unknown)'`）、`:47-48`（事件上的 `pool?` 字段） |
| ④ MCP 用量工具面**没有** pool 维（**真缺口 A**） | **本单新增** | `src/app/services/usage-reading.ts:172`（`UsageDimensionKind` 加 `pool`）、`:211`（组键：零 join，取事件上的池名）；`src/stratix-gateway/mcp/tools/usage.ts:43`（`GROUP_BY_KINDS` 加 `pool`）、`:322-323`（换维轮转加 pool） |
| ⑤ `world_snapshot` characters 带 model 不带 pool（**真缺口 B**） | **本单新增** | `src/stratix-gateway/mcp/tools/world.ts:198`（`poolIndexOf`：画像表 → 池名索引）、`:221`（`poolOfCharacter`：画像键 `<通道>+<模型>`）、`:382`（条目里的 `pool` 字段） |
| C 池容量限流验收守卫 | **本单新增**（两层） | `src/core/dispatch/__tests__/pump.test.ts`（decide 层 3 例）+ `src/app/__tests__/dispatch-pump-service.test.ts`（服务 tick 层 2 例） |

## 2. 实现（A / B / C）

### A. `stratix_usage_list` 加 pool 分组维

- **做法照 project 维 R2 的同款**（`usage-reading.ts` 内 `task_1797270333466_103 R2` 的注释与实现）：纯函数聚合加一维，**不重写聚合**。
- 组键：`event.pool ?? USAGE_UNGROUPED_KEY`（**零 join** —— 池名随事件落账，不回查任务索引 / 登记表），与 core `byPool` 同一个 `USAGE_UNGROUPED_KEY`、同一套键值 ⇒ 两处口径同源。
- **缺省行为逐字不变**：`USAGE_DEFAULT_DIMENSION_KINDS` 仍是 `instance / character / task`；工具层只出被点名的那一维（`kinds: [groupBy]`），既有四维**顺带不出现** pool 组；逐日序列同样只按被点名的那一维拆组。
- 换维轮转扩为 `instance → character → task → project → pool`（`next.hint` 同步）。
- 词表外取值仍 `invalid_arguments`（`pools` / `worker_pool` 这类拼错变体被拒）。

### B. `world_snapshot` characters 补 pool 纯投影

- **池的事实源只有一处**：worker 画像（能力登记表）的 `pool` 标注 —— A2-4 的口径「池归属由画像的 `pool` 标注逐字决定，策略里 `pools` 的键名是池的唯一权威」。
- **角色 → 画像的派生**：`core/capability/types.ts` 的 `CapabilityRecord` 说明写着「角色引用某个模型就继承这份记录」⇒ 画像键 = `<通道>+<模型>` = 角色的 `agentKind` + `model`（画像键本身就是这两段拼的）。
- **不新增状态源**：现读现算 `McpHost.capabilityStore`（可选端口），不落盘、不回写、不缓存；没挂表 / 表读不出来（兜 try-catch）⇒ 池一律 `null`，**不把整份快照拖垮**。
- **如实 null**：角色没绑 CLI / 没绑模型 / 没有对应画像 / 画像没标池 ⇒ `null`；**不按策略、模型族或角色名反推**。
- 截断与 limit 语义**未动**（`pool` 是条目内字段，不影响 `returned` / `total` / `truncated` / `totals`）。

### C. 池容量限流验收守卫（两层）

- **core decide 层**（`src/core/dispatch/__tests__/pump.test.ts`）：
  ① 在办达上限 ⇒ 新任务被 `pool_full` 挡下、`plans` 空、**不抛错**、**不计 unmatched**（池满是瞬态门）、池读数 `capacity/inFlight` 如实；位子空出来下一拍就派 ⇒ **没丢单**。
  ② 两扇门不是同一扇：池满 = `pool_full`；刚叫醒过（唤醒节流）= `pool_throttled`。
  ③ 登记表并发位比策略上限多时，**按策略的 `concurrency` 算**（池容量闸的唯一出处）。
- **服务 tick 层**（`src/app/__tests__/dispatch-pump-service.test.ts`）：
  ① 池满 ⇒ 这一拍**不签票、不叫醒 worker、不抛错**（`problem=null`）、**不报无人可领**；在办那条收工后，**同一条排队任务下一拍就派出去**（真票台 + 真唤醒端口，全链路不丢单）。
  ② 排队任务入队 30 分钟（早过 `unmatchedTimeoutMs`）仍**不误报 unmatched**（不进 needs-you 的「无人可领」清单）。

## 3. 守卫清单（本单新增的钉子）

| 文件 | 用例 | 钉住什么 |
| --- | --- | --- |
| `src/core/dispatch/__tests__/pump.test.ts` | 池容量守卫：同池在办达 concurrency ⇒ 新任务排队不派、不抛错、不丢单（3 例） | `pool_full` 门 / 瞬态门不计 unmatched / 位子空出来就派 / 两扇门之分 / 策略上限优先 |
| `src/app/__tests__/dispatch-pump-service.test.ts` | 调度泵服务：池容量限流（2 例） | 池满那一拍不签票不叫醒不抛错 / 不误报 unmatched / 下一拍派得出去（真票台链路） |
| `src/stratix-gateway/mcp/__tests__/usage.test.ts` | `stratix_usage_list：pool 维`（3 例） | pool 组键与 `(unknown)` / 显式点名才出组（缺省逐字不变）/ 词表外拒收 |
| `src/stratix-gateway/mcp/__tests__/world.test.ts` | characters 段带 pool（2 例）+ 既有形状断言更新（加 `pool: null`） | 池从画像继承 / 没标如实 null / 画像表读不出来不拖垮快照 |

## 4. 现状偏差与范围外发现（如实，未扩面）

1. **SPEC 里的原因码与代码不符（最重要的一条）**：SPEC 写「同池在办达 concurrency ⇒ 新任务排队不派（`pool_throttled`）」。代码里 `pool_throttled` 是**唤醒节流门**（离上次唤醒不够久），**池容量满**的门是 `pool_full`。两条门都在 `match.ts` 的池门十次序里（`pool_throttled` 在前、`pool_full` 在后，见 `docs/SAC-PUMP.md` §4）。按铁条「不改泵既有裁决」，本单**没有把 `pool_full` 改名**，守卫测试按**真实码**断言，并单列一例把两扇门钉开。**建议父会话在 SPEC 侧订正措辞。**
2. **限流机制本身不是真缺口**：`poolCapacityOf` + 池容量门 + 瞬态门清单（`TRANSIENT_MATCH_BLOCKS` 含 `pool_full`）都在，**未打任何补丁**。C 只需补守卫。
3. **用量事件的 pool 字段只在派单式路径上有源**：`src/app/services/wake-adapter.ts:726` 用 `plan.worker.pool` 补给事件；**拉取式路径**（`task-service.ts` 的 `onPullRoundUsage` 端口）不补 pool（其注释：pool / model 无源 ⇒ 如实省略）⇒ 那部分事件在 pool 维里归 `(unknown)`。本单只做读面可见性，**没有改写面**（超范围）。
4. **跨副本的池占用是另一道闸**：`src/app/services/dispatch-instance-stagger.ts` 在**入队**时按跨副本在办数先拒（`task_capacity_exceeded` / `pool_staggered`）；本单守卫测的是**同副本派单时** core pump 的池容量闸。两层不同，未混为一谈。
5. **world 侧池的派生有边界**：角色绑定的「通道+模型」组合若**没登记过画像**，pool 就是 `null`（如实 null，不反推）。这是「角色继承模型画像」这条既有语义的直接后果，不是本单引入的偏差。
6. **LRA 未初始化**：worktree 里 `lra ready` 回 `error: not_initialized` ⇒ 本单没有用 LRA 记任务（进度落在本报告与本会话）。

## 5. 验收

| 命令 | 退出码 | 结果 |
| --- | ---: | --- |
| `npm run typecheck` | 0 | 通过（0 个 TS 错误） |
| `npm run typecheck:tests` | 0 | 通过（测试工程 0 个 TS 错误） |
| `npx eslint --cache --max-warnings 200 <7 个改动文件>` | 0 | 源码 3 件 0 error（测试文件按仓库 eslint 配置被 ignore，属既有约定） |
| `npx jest --runInBand src/core/dispatch src/stratix-gateway/mcp src/architecture src/app/__tests__/dispatch-pump-service.test.ts src/app/__tests__/dispatch-instance-stagger.test.ts src/app/__tests__/dispatch-policy-service.test.ts src/app/__tests__/usage-ledger-node.test.ts src/app/__tests__/usage-reconciliation.test.ts` | 0 | **92 suites / 1463 tests 全过** |
| `npx jest --runInBand src/app/services/__tests__` | 0 | 12 suites / 106 tests 全过（含 `usage-reading-project-series` 的「缺省三维 + project 组不跟着出来」回归） |
| `npx jest --runInBand src/app/__tests__ src/stratix-gateway/service/__tests__` | 0 | **287 suites / 3595 tests 全过** |

改动面（8 个文件，416 增 / 18 删）：`docs/MCP-SPEC.md`、`src/app/services/usage-reading.ts`、`src/stratix-gateway/mcp/tools/usage.ts`、`src/stratix-gateway/mcp/tools/world.ts` + 4 个测试文件。**没有动任何数据文件、策略、画像与 core 聚合语义**（`src/core/**` 零改动）。

## 6. 边界遵守（铁条自检）

- ❌ 未改任何数据文件 / 未写策略：**负暄退出 qwen 池**、**砌墨独占 capacity=1** 属画像与策略的数据操作，本单**一条没动**（等父会话用 `stratix_worker_profile_set` / `stratix_dispatch_policy_set` 做）。
- ❌ 未改 core 聚合语义（`src/core/usage/usage-extract.ts` 零改动）、未改泵的既有裁决（`src/core/dispatch/**` 只加测试）。
- ✅ 池组键名照 project 维先例：`pool`（未发明新拼写）。
- ✅ 既有守卫不删不 skip 不放宽；缺省维度与回执形状逐字不变。
- ✅ **未 push / 未开 PR / 未 merge、未写主检出** —— 改动只落在本 worktree（分支 `stratix/task_1797381363436_13`）。

## 7. 自报：模型与通道

- **模型名**：`MiniMax-M3.1-Flash`（本会话自报）。
- **通道**：MiniMax 官方 CLI（**mcode**）通道 —— 真实运行、非模拟；本单**没有**调用任何外部模型 API 做交叉复核（自报值即会话实际值）。
- **角色**：试墨（minimax 池）。口头禅：mcode 收工。转圈。

## 8. steer 指令声明

**本单全程未收到任何 steer 指令**（开工到写完报告之间没有任何中途改向 / 纠偏 / 追加要求的输入）。若后续有 steer，本报告 §4 的现状偏差表与 §5 的验收结论需要按 steer 口径复核。

mcode 收工。
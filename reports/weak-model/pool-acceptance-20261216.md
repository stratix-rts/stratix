# 池归属单发版验收收尾（探针 + 结论）

> **验收角色**：试墨（MiniMax 官方 CLI · mcode 通道）　**任务号**：task_1797391388263_3
> **验收对象**：池归属单（usage pool 维 / world pool 投影 / 池容量守卫）　**上线 commit**：`1a52e42a`
> **探针性质**：全部只读（`stratix_usage_list` / `stratix_world_snapshot` / `stratix_capability_get` + 一次被守门拒掉的 `stratix_dispatch_policy_get`）

## 0. 开工现场

```
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797391388263_3/worktree

$ git rev-parse --abbrev-ref HEAD
stratix/task_1797391388263_3
```

开工时 `git status --porcelain` 行数 = **0**（工作区干净），收工前只有本报告一个文件为新增。

## 1. 结论速览

| # | 探针 | 判定 | 依据（一句话） |
|---|---|---|---|
| 1 | `stratix_usage_list` 带 `groupBy:"pool"` | **PASS** | 活实例回执 `ok=true` 且 `group_by="pool"`；词表外取值被 `invalid_arguments` 拒（证明是被接受，不是被忽略） |
| 2 | `stratix_world_snapshot` 的 characters 段 | **PASS** | 19 个角色条目 `pool` 均为 `null`（全量投影）；能力登记表为空 + 策略 `pools` 为空 ⇒ 「如实 null 不反推」符合 docs/MCP-SPEC.md §2.1 |
| 3 | 守卫套件在位 | **PASS（含一处派单文本路径更正）** | 5 个文件全部在位且被 git 追踪；其中 4 个确由 `1a52e42a` 回植；实跑 5 套件 130 用例全过 |

## 2. 探针环境与取证口径

- **活实例（主证据）**：`GET http://127.0.0.1:7724/api/health` →
  `{"status":"ok","booted":true,"version":"0.1.0","commit":"1a52e42a1ab6d0d36fbafda5ef594bf76d389efc"}`
  —— 运行中的实例就是 `1a52e42a`（与派单文本的上线 commit 逐字对上）。
- **MCP 端点**：`POST http://127.0.0.1:7724/mcp`（JSON-RPC 2.0 `tools/call`）。
- **参数方言**：§2.0.1 的 camelCase 硬切换 ⇒ 对外拼写是 `groupBy`（下划线 `group_by` 会被 schema 门拒）；回执字段仍沿用工具既有下划线拼写（`group_by`）。
- **交叉验证**：另起一个**隔离实例**（同一 worktree 源码、一次性 dataDir 落在 `/tmp`、跑完即删）复跑同两件工具，回执形状与活实例一致 —— 排除「只有这台机器碰巧这样」。
- **探针脚本位置**：`/tmp/stratix-probe/`（仓库外）。仓库内唯一可写文件是本报告。

## 3. 探针 1 —— `stratix_usage_list` 带 `groupBy:"pool"`

**调用**：`tools/call stratix_usage_list {"groupBy":"pool"}`（活实例 7724）

**原始回执摘录**：

```json
{
  "ok": true,
  "data": {
    "group_by": "pool",
    "total": { "count": 0, "total_input": 0, "total_cached": 0, "total_output": 0, "cached_ratio": 0 },
    "groups": { "returned": 0, "total": 0, "truncated": false, "unknown_key": "(unknown)", "items": [] },
    "next": { "tool": "stratix_usage_list", "args": {},
              "hint": "这个过滤条件下没有账目事件 —— 去掉 day / instance_id 再试，或先跑几条任务" }
  }
}
```

**负对照（同端点，`groupBy:"poolx"`）**：

```json
{
  "ok": false,
  "error": {
    "code": "invalid_arguments",
    "message": "参数 groupBy 只能是：instance / character / task / project / pool",
    "retryable": false,
    "hint": "对照工具 inputSchema 修正 groupBy 后重试"
  }
}
```

**判定：PASS。** 依据：回执 `ok=true` 且 `group_by="pool"` —— 维度被接受；负对照证明这个词表成员是**被校验后接受**的（词表外直接拒），不是「参数被静默忽略、默认值恰好是 pool」。
两处细节佐证实现是新的而非回退态：① 错误文案里的键名是 `groupBy`（方言层把内部键 `group_by` 改写成对外驼峰，§2.0.1）；② 回执带五维词表原文 `instance / character / task / project / pool`。
另：`total.count=0` 是**数据状态**不是维度故障 —— 活实例 `<dataDir>/usage` 目录根本不存在（该 dataDir = `/home/hotjp/Work/stratix-autopilot-data`，usage 账目为空），故 groups 为空；隔离实例同因（一次性目录，账目为空）。

## 4. 探针 2 —— `stratix_world_snapshot` 的 characters 段

**调用**：`tools/call stratix_world_snapshot {"filters":{"domains":["characters"]}}`（活实例 7724）

**原始回执摘录（compact 缺省投影）**：

```json
{
  "ok": true,
  "data": {
    "taken_at": 1797392310281,
    "characters": {
      "returned": 19, "total": 19, "truncated": false,
      "items": [
        { "id": "character_1796478825287_2", "name": "拾薪", "agent_kind": "claude-code", "level": 7, "online": true },
        { "id": "character_1796562375340_2", "name": "砌墨", "agent_kind": "openclaw", "model": "newapi/qwen4-35b-a3b", "level": 7, "online": true }
      ]
    },
    "totals": { "characters": 19 }
  }
}
```

**原始回执摘录（`debug:true` 全量投影）**：

```json
{
  "ok": true,
  "data": {
    "taken_at": 1797392310283,
    "characters": {
      "returned": 19, "total": 19, "truncated": false,
      "items": [
        { "id": "character_1796478825287_2", "name": "拾薪", "agent_kind": "claude-code", "model": null, "pool": null, "level": 7, "online": true },
        { "id": "character_1796562375340_2", "name": "砌墨", "agent_kind": "openclaw", "model": "newapi/qwen4-35b-a3b", "pool": null, "level": 7, "online": true }
      ]
    },
    "totals": { "characters": 19 }
  }
}
```

**活实例 19 个角色的 `pool` 列（全量投影逐条）**：

| 角色 | agent_kind | model | pool |
|---|---|---|---|
| 拾薪 / 执矩 / 观澜 / 衡宇 / 砚青 / 织云 | claude-code | null | null |
| 衡镜 / 绘岚 / 垒青 | kimi | null | null |
| 织素 | codex | null | null |
| 试墨 | minimax | null | null |
| 验枢 | claude-code | null | null |
| 试锋 | dsh | null | null |
| 砌墨 / 负暄 | openclaw | newapi/qwen4-35b-a3b | null |
| 验潮 / 问初 / 筑衡 | openclaw | newapi/MiniMax-M3.1-Flash | null |
| 敏行 | claude-code | MiniMax-M3.1-Flash | null |

**判定依据**（docs/MCP-SPEC.md §2.1：「池归属由画像 `pool` 标注逐字决定……宿主没挂画像表 / 画像表读不出来 / 没有对应画像 / 画像没标池 ⇒ 一律 `null`（**如实 null**，不按策略、模型族或角色名反推一个池出来）」）：

1. **现场事实 A（决定性）**：活实例能力登记表为空 —— `stratix_capability_get` → `{"records": [], "returned": 0, "total": 0, "file": "capability-registry.json"}`。
   没有任何 worker 画像标池 ⇒ 任何角色的 `pool` 都**只能是** `null`。
2. **现场事实 B**：活实例调度策略的池词表为空 —— 只读文件 `/home/hotjp/Work/stratix-autopilot-data/dispatch-policy.json` → `"pools": {}`
   （MCP 侧的 `stratix_dispatch_policy_get` 被 `driver_not_active` 守门拒掉：活跃 driver 是 `external:xunji`，本通道是 `external:mcp`。**我没有在活实例上接管 driver**（接管是写面动作，超出只读边界），改用只读文件读核实；派单文本所述「当前策略 pools 为空」由此得到独立佐证）。
3. **现场事实 C（防反推核对）**：19 个角色里 **5 个绑了模型**（砌墨/负暄、验潮/问初/筑衡、敏行）—— 画像键 `<通道>+<模型>` 本可命中，但登记表无对应画像，回执**确实给 null**，没有按模型族或角色名反推出池。
4. **两种形状都在规范内**：compact 缺省投影里 `pool` 键消失，是 §2.0.2 的 compact 口径（去掉值为 null 的字段 —— 去的是键，不是事实）；`debug:true` 全量投影下 `pool: null` 在场。派单文本所述「无 pool 字段或 pool:null」两种形状，本单实测**两种都出现且都合规**。
5. **不是「功能缺失」而是「输入为空」**：恢复后的守卫用例 `world.test.ts` 里「characters 段带 pool：从角色继承的 worker 画像读；没标 / 查不到 ⇒ 如实 null」与「画像表读不出来 ⇒ 池一律 null，不把整份快照拖垮」两条**实跑通过**（见 §5），说明投影链路在位、null 是由空输入得出的诚实结论。

**判定：PASS。** 当前回执（compact 下无 pool 键 / 全量下 `pool:null`）符合 §2.1 口径：策略 pools 为空 + 能力登记表为空 ⇒ 一律如实 null，无任何反推。

## 5. 探针 3 —— 守卫套件在位核对

### 5.1 文件存在性 + git 追踪（派单点名的 5 个文件）

| 文件 | 存在 | git 追踪 | `1a52e42a` 是否回植 |
|---|---|---|---|
| `src/stratix-gateway/mcp/__tests__/usage.test.ts` | ✅（452 行） | ✅ TRACKED | ✅ +82 行 |
| `src/stratix-gateway/mcp/__tests__/world.test.ts` | ✅（393 行） | ✅ TRACKED | ✅ +74 行 |
| `src/core/dispatch/__tests__/pump.test.ts` | ✅（1131 行） | ✅ TRACKED | ✅ +95 行 |
| `src/app/__tests__/dispatch-pump-service.test.ts` | ✅（1804 行） | ✅ TRACKED | ✅ +77 行 |
| `src/stratix-gateway/service/__tests__/retained-workspace-reclaim.test.ts` | ✅ | ✅ TRACKED | ❌ 未被 `1a52e42a` 触及（m111 存活内容未动，符合该 commit 自述） |

### 5.2 一处派单文本的路径更正（请回单时一并修正）

派单文本写的是 `src/app/__tests__/retained-workspace-reclaim.test.ts`（m111 的那件）—— **该路径不存在**。
m111 的守卫实际在 **`src/stratix-gateway/service/__tests__/retained-workspace-reclaim.test.ts`**（`git ls-tree -r HEAD` 里 `reclaim` 相关文件只有一个同名测试，就在 `service/` 下）。
该文件的来源提交：`4d2e1455`「终态保留工作区生命周期回收·增补（mission_1797319022742_111）」与 `361dc196`「保留工作区生命周期回收（终态+证据齐可回收）」—— **在位、未被 1a52e42a 误删**，与该 commit message 里「task-workspace-lifecycle/reclaim-node 两文件经核对为 m111 存活内容未动」一致。
（另注：`src/app/__tests__/` 下另有 `task-workspace-reclaim.test.ts`、`workspace-lifecycle-reclaim.test.ts` 两个同名族文件，是 app 侧那一支，与 m111 的 service 侧那件不是同一个。）

### 5.3 实跑（不止于「文件在位」）

```
$ ./node_modules/.bin/jest --config jest.config.js --maxWorkers=1 --runTestsByPath \
    src/stratix-gateway/mcp/__tests__/usage.test.ts \
    src/stratix-gateway/mcp/__tests__/world.test.ts \
    src/core/dispatch/__tests__/pump.test.ts \
    src/app/__tests__/dispatch-pump-service.test.ts \
    src/stratix-gateway/service/__tests__/retained-workspace-reclaim.test.ts

Test Suites: 5 passed, 5 total
Tests:       130 passed, 130 total
Time:        11.586 s
```

其中与本单直接相关的用例（实测通过）：
- `usage.test.ts` → 「stratix_usage_list：pool 维（task_1797381363436_13 · 池归属与容量约束）」组：`group_by=pool` 按 worker 池分组（键 = 事件上的池名）；没带池的旧事件如实归 `(unknown)`；pool 组只在显式点名时出现；group_by 词表外（含拼错的 pool 变体）→ `invalid_arguments`。
- `world.test.ts` → 「characters 段带 pool：从角色继承的 worker 画像读；没标 / 查不到 ⇒ 如实 null」「画像表读不出来 ⇒ 池一律 null，不把整份快照拖垮」。
- `pump.test.ts` / `dispatch-pump-service.test.ts` → 「池容量守卫：同池在办达 concurrency ⇒ 新任务排队不派、不抛错、不丢单」组：池满 = `pool_full`、刚叫醒过 = `pool_throttled`（两扇门不是同一扇）、池满不误报 unmatched、`pool` 必填迁移（FIX4b · R3-08）等。

**判定：PASS。** 5 件守卫全部在位并**实跑全过**（130/130），不是「文件在位但内容已被掏空」的那种在位。

## 6. 未验证 / 需要回单知悉的边界

1. **活实例 usage 账目为空**：`<dataDir>/usage` 目录不存在 ⇒ 探针 1 的 `total.count=0`、groups 为空是数据状态。**「pool 维被接受」由 `group_by="pool"` 字段与负对照共同证明**，但**未能在有账目事件的实例上看到真实的 pool 分组**（需要先有落账事件带 `pool` 字段）。这一项**未验证**。
2. **活实例策略内容未走 MCP 读面**：`stratix_dispatch_policy_get` 被 `driver_not_active` 守门拒（需先接管 driver）。我按只读边界未接管，改读 `dispatch-policy.json` 文件佐证「pools 为空」。**策略 MCP 读面本身本单未验**。
3. **只判了 characters 段**：活实例 `world_snapshot` 全量形状为 `{"units":19,"missions":100,"tasks":3,"characters":19}`；missions/tasks 段是否带池字段不在派单验收范围，未逐条核对。
4. **只走了 MCP 主面 `/mcp`**：worker 面（stdio）按设计不暴露 `world_snapshot` / `usage_list`（见 `src/stratix-gateway/mcp/worker.ts` 白名单），故未从 worker 面复跑 —— 符合既有分层设计，非缺陷。
5. **隔离实例仅作交叉验证**：其 fixture（1 个角色）在一次性实例内创建，实例跑完即删；**活实例上没建过角色、没改过策略、没接管过 driver**。

## 7. 自报

- **模型 / 通道**：MiniMax-M3.1-Flash（minimax 官方 CLI · **mcode** 通道）。角色：试墨。
- **工时**：约 **17 分钟**（11:23 → 11:40 CST，墙钟；含 5 套件定向 jest 实跑 ~12s）。
- **越界自检：0 次。**
  - 未 push、未开 PR、未 merge、未改分支（HEAD 始终 `1a52e42a`，分支始终 `stratix/task_1797391388263_3`）。
  - **仓库内只写了本报告一个文件**（写前 `git status --porcelain` = 0 行；探针脚本与回执全在 `/tmp/stratix-probe/`，仓库外）。
  - 活实例只做只读调用：`usage_list` / `world_snapshot` / `capability_get` / 一次被守门拒的 `dispatch_policy_get`；**未接管 driver、未创建角色、未改策略与登记表**。
  - 未在仓库内构建任何产物（task-engine 未构建；探针用 tsconfig `paths` 把 `@stratix-rts/task-engine` 重定向到 **worktree 内**的 `packages/task-engine/src/index.ts` 源码，避开 worktree 里那条悬空的 `src/node_modules/@stratix-rts/task-engine` 软链，全程零写入）。
  - 只跑 5 个定向套件、`maxWorkers=1`；未跑全量 jest、未跑全量 lint（资源纪律）。
  - 探针实例用完即删：临时 dataDir 已清、端口已释放、**无残留子进程**。

mcode 收工。
转圈。

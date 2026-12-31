# P0 大厅态 MCP 按副本读面 R3（task_1798717413810_4）交付报告

```
pwd: /home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1798717413810_4/worktree
git rev-parse --abbrev-ref HEAD: stratix/task_1798717413810_4
基点（开工时的 HEAD）: 4721b84b
```

---

## 1. 真机根因（代码级，不是猜的）

真机事故（2026-12-31，world-sync 验收）：`enter sandbox → enter world → enter sandbox → exit sandbox`
四个 ack 全 true、world-snapshot.json 逐 ID 不变、SQLite 无在途任务，**但 `stratix_mission_ready` 从 7 条 pending 变 0**；
再 `project.enter(wsp_sandbox)` 同一 7 条立即恢复 ⇒ 持久事实没丢，是**读面绕过了按副本镜像**。

代码级根因（两行事实）：

| 读口 | 取数路径 | 大厅态表现 |
|---|---|---|
| `createCoreMcpHost.getWorldState()`（`src/stratix-gateway/mcp/context.ts:808`） | 直接 `store.getState()`（活 store） | 界面一切副本 / 一退大厅 ⇒ 活 store 被整份换空 ⇒ **读空** |
| `createCoreMcpHost.getWorldStateForInstance(id)`（同文件 `:812`） | app 层 `readInstanceWorldState(store, id)`（按副本镜像；活动副本零漂移、别的副本取镜像桶） | 沙盒那份镜像**仍在** ⇒ 读得到 |

而三个**读面**工具此前直读活 store：`stratix_mission_ready`（`governance.ts` missionReadyTool.handler）、
`stratix_mission_status`（`mission.ts` missionStatusTool.handler）、`stratix_copilot_status`（`governance.ts` copilotStatusTool.handler）。
`stratix_registry` / `stratix_world_snapshot` 早已走 `readWorldState(host)`（缺省沙盒）⇒ 不受影响 ——
这就是「同一个界面、两种读数」的由来（7 条 vs 0 条并存）。

## 2. 改法：读面 / 写面**刻意分开**

新增 `src/stratix-gateway/mcp/tools/common.ts` 的 `readScopeInstanceId(args)`：读面的副本解析，
缺省 `wsp_sandbox`（**不**随界面当前所在副本 / 大厅态变），显式 `instance_id` 才读目标副本；
走 `scopeOf` 归一（COALESCE：缺省 / 空串 ⇒ 默认沙盒，与 core/project/entity-scope.ts 同源，不另写一份）。

| 工具 | 读面口径 | 落点文件 |
|---|---|---|
| `stratix_mission_ready` | 缺省沙盒；显式 `instance_id` 读目标副本 | `tools/governance.ts` |
| `stratix_copilot_status` | 缺省沙盒；显式 `instance_id` 读目标副本 | `tools/governance.ts` |
| `stratix_mission_status` | 缺省沙盒；**新增可选入参 `instance_id`**（R3 设计结论 3 明写） | `tools/mission.ts` |
| `stratix_unmerged_deliveries` | 缺省沙盒（同一治理域内的只读工具，一并按最小改动对齐） | `tools/governance.ts` |

### 哪些写面**没有**改（刻意）

- `stratix_delivery_discard`（`governance.ts`）—— 写面仍读**活 store**，副本回落仍是
  `state.activeInstanceId ?? DEFAULT_INSTANCE_ID`（函数改名 `writeInstanceId` 以与读面区分）。
  理由：写落在活 store 当前装的那本副本上，落点回读必须读同一处（写哪本看哪本）；
  把写面也改成缺省沙盒，会造成「界面停在 world、命令落在 sandbox」的混搭失真。
- `stratix_mission_status` 里**会改相位**的三段（血统惰性重评 / 聚合放行 / 豁免并回重评）—— 仍读**活 store**。
  理由：这三件事落到 core 的相位机上，而相位机只认活 store 当前装的那本副本 ⇒ 改读镜像就会出现
  「读的是沙盒、改的是 world」的串副本。
- `stratix_mission_status` 的**审计面**（跨副本父子树 + 聚合门）读**活 store 名册**（`auditRoster`），
  与放行侧（`settleParentsOnAggregation`）同一份 ⇒ 读回与放行同源，聚合门按设计要看跨副本子单。
  名册列表 / 查单本身按本次请求的副本取数。
- `stratix_copilot_status` 的**需求门查表**跨副本（本次请求的那本副本 ⊕ 活 store 名册的并集）：
  门按**门记的副本**过滤，但相位 / 标题要看那条编组任务；只看一本会查不到 ⇒ 门被误判成「任务没了」。
  活 store 在大厅态为空，这时并集里的副本镜像顶上 ⇒ 门不会因为「界面退了大厅」整段消失。
- 界面投影语义未动：`project.enter` / `project.exit` 仍 UI_ONLY；HTTP 读口 `/api/needs-you` 读的仍是
  界面投影（活跃副本回落），与 MCP 驾驶面缺省沙盒**刻意不同**（见 §6 的合同提问）。
- 没有全局改 `getWorldState()`，没有第二份缓存，没有改快照格式，没有清 store 造绿。

## 3. 必做真实回归：旧红 → 新绿（证据）

夹具是真件：真 SQLite（生产同款 `initializeDatabase`）+ 真 `world-snapshot.json`（沙盒 7 pending + 2 done + 3 角色，
world 2 pending + 1 角色）+ 真 `bootStratixService`（真 boot：快照恢复 / 库恢复 / 开机对账 / 落盘件）+ 真 core 总线
（`project.enter` / `project.exit` 与 UI 同一条命令路径）+ 真 `createCoreMcpHost` + 真工具 handler。
不 spawn CLI，不碰生产数据目录，不写生产 7724 / owner dev。

| 用例 | 旧实现（baseline） | 修后 |
|---|---|---|
| 主路径：A→B→A→exit 后 MCP 缺省读面 | ✕ `returned` 期望 7、实收 **0**（= 真机事故） | ✓ 7 条 pending + 2 条 done + 3 角色 |
| 显式 instance / 缺省仍读沙盒 / 重新 enter 幂等 | ✕ 缺省副本实收 `wsp_world`（应 `wsp_sandbox`） | ✓ 显式 world 只读 world、缺省仍沙盒、重进不变 |
| 读面不改持久事实（快照文件 + 库里的任务行） | ✓ | ✓ |
| `mission_status` schema / 错误码回归 | ✕ `schema.properties.instance_id` 为 undefined | ✓ 可选串、不在 required、additionalProperties=false；缺省 ≡ 显式沙盒；跨副本查单仍 `mission_not_found` |

- 旧红原始输出：`reports/weak-model/lobby-scoped-read/red-baseline.txt`（3 failed / 1 passed）
  —— 旧红是把三个源文件 `git checkout --` 回基线后**实跑**出来的，不是手写断言。
- 新绿原始输出：`reports/weak-model/lobby-scoped-read/green-fixed.txt`（4 passed / 4 passed）
- 全量 jest 摘要：`reports/weak-model/lobby-scoped-read/full-jest-summary.txt`

## 4. 验证命令与结果（本单实际跑过）

| 命令 | 结果 |
|---|---|
| `npm run typecheck` | exit 0 |
| `npx jest src/stratix-gateway/mcp/__tests__/lobby-scoped-read.test.ts src/stratix-gateway/mcp/__tests__/instance-scoped-read.test.ts src/stratix-gateway/mcp/__tests__/multi-instance-aggregate.test.ts src/stratix-gateway/mcp/__tests__/governance.test.ts src/stratix-gateway/mcp/__tests__/mission.test.ts --runInBand` | 5 套件全绿 / 136 passed |
| `npx jest src/stratix-gateway/service/__tests__/cross-instance-navigation.test.ts src/stratix-gateway/service/__tests__/restart-recovery-enter.test.ts src/stratix-gateway/service/__tests__/world-persist.test.ts --runInBand` | 3 套件全绿 / 16 passed |
| `npx eslint`（三个改动的源文件） | 14 条（10 error + 4 warning）—— 与基线（HEAD 同文件）**逐条相同**，零新增（import/order + import/no-duplicates 存量） |
| `npx jest src/stratix-gateway/api/routes/__tests__/needs-you.test.ts --runInBand`（合同扩域后补写的那条） | 12 passed |
| 全量 jest（`node scripts/jest-full-logged.mjs`，冷缓存，三轮） | 第三轮：945 套件通过 / 13,320 用例通过；红 2 套件 = 一处环境问题 + 一处全量负载下的计时抖动（详见 §6(2)(4)） |

## 5. 改动文件清单

- `src/stratix-gateway/mcp/tools/common.ts` —— 新增 `readScopeInstanceId`（读面副本解析）+ 注释
- `src/stratix-gateway/mcp/tools/governance.ts` —— mission_ready / copilot_status / unmerged_deliveries 走读面副本口径；
  `readInstanceId` 改名 `writeInstanceId`（写面，行为不变）；需求门查表跨副本；schema 与描述文案同步
- `src/stratix-gateway/mcp/tools/mission.ts` —— mission_status 新增可选 `instance_id`；名册按副本取数、审计面留活 store
- `src/stratix-gateway/mcp/__tests__/lobby-scoped-read.test.ts` —— 新增（真件回归单测）
- `src/stratix-gateway/mcp/__tests__/governance.test.ts` —— 既有用例显式钉副本（夹具数据在 `project-a`）+ 口径补记注释
- `src/stratix-gateway/mcp/__tests__/arg-spelling.test.ts` —— 未并回交付那一条显式钉副本 + 口径补记注释
- `src/stratix-gateway/api/routes/__tests__/needs-you.test.ts` —— 合同扩域后补写：MCP 侧显式钉副本（HTTP / MCP 比同一本）
- `docs/MCP-SPEC.md` —— 合同扩域后补写：§2.6 入参表 + 读面口径说明、§2.55 的 `instanceId` 描述
- `reports/weak-model/lobby-scoped-read/{report.md,red-baseline.txt,green-fixed.txt,full-jest-summary.txt}` —— 证据

## 6. 合同扩域回路（`contract-question` → granted）与一处环境问题

**(1) 写范围缺口：提问 → 父会话 granted → 已补齐（本节为合同扩域后补记）。**
本单第一次交付时发现两处落点不在 allowedPaths 内，**没有硬写**，改为在 `.stratix-scratch/contract-question.json`
提问（`requested_paths` = 两条），等父会话回执（`verdict=granted`，`granted_paths` = 这两条）后按回执补写：

- `src/stratix-gateway/api/routes/__tests__/needs-you.test.ts` —— 该用例断言「HTTP `/api/needs-you` 的 data 与
  `copilot_status` 回执里的 `needs_you` 相等」。本单把 MCP 驾驶面的**缺省副本改成沙盒**（R3 设计结论 1），
  而 HTTP 读口读的是界面投影（活跃副本回落）—— 两处缺省**刻意不同**，该用例比的是两本不同副本的收件箱，必然不等。
  补写只有一处：那条用例的 MCP 调用显式传 `instance_id: 'project-a'`（= 该夹具的活跃副本，也是 HTTP 侧的回落值），
  两边就比同一本副本；该文件其余用例未动。改后该套件 12/12 全绿。
- `docs/MCP-SPEC.md` —— `stratix_mission_status` 新增了可选入参 `instance_id`（R3 设计结论 3 明写的动作），
  而 §2.6 是这份工具面的对外入参表。补写：§2.6 的 inputSchema 加 `instanceId` 一行 + description 里加一句
  「读哪本副本（R3）」的读面口径说明（含写面不在此口径的边界）；§2.55 `stratix_unmerged_deliveries` 的
  `instanceId` 描述同步成「缺省为驾驶面沙盒」。**矩阵块未动**（门禁逐行比对注册表派生结果）。

**(2) 全量 jest 里剩下的一个红套件与本单无关（环境问题，已实跑对照）。**
`src/stratix-gateway/mcp/tools/__tests__/task-baseline-preflight.test.ts` 6 条红，报错原文是
「基线预检临时目录落点 /tmp 的 tmpfs inode 余量不足：可用 18,919（上限 1,048,576）< 阈值 20,000」。
把三个源文件 `git checkout --` 回基线后**同样 6 条红、同一报错**（失败点在 `tools/task.ts` 的基线预检落点探测，
不在本单改动面）⇒ 属环境（/tmp tmpfs inode 余量）问题，非回归。

**(3) 提交形态。** 合同扩域回执是在**首次提交之后**才到的（第一次交付时那两处落点不在 allowedPaths 内 ⇒
按纪律先提问、不硬写）。既然扩域后交付面又变了一次，就把两笔**合成一笔**（`git reset --soft <基点>` 后一笔提交）
⇒ 分支相对基点只有**一个 commit**（交付形态按合同的「单 commit」走；过程中那笔临时提交不留在分支上）。
交付审计读的是「分支 vs 与集成分支的共同祖先」的整份差异，合成前后拿到的交付面一致。

**(4) 第三轮全量 jest 里另一个红套件：全量负载下的计时抖动，与本单无关。**
`src/app/services/cli-transport/__tests__/retry-heartbeat-idle.test.ts` 的 ③「pending api_retry 行不计入输出预算」
红（`expect(fake.kills).toEqual([])` 实收 `["SIGTERM"]` —— 上一条用例 ①b 的 5 秒窗口在满负载下晚到一步，
把 SIGTERM 泄到了下一条用例的断言里）。**单独跑该套件 4/4 全绿**；且前两轮全量（带着**同一份** MCP 改动）
它都是绿的 ⇒ 与本单改动无关（cli-transport 不碰 MCP 读面）。本单如实记这一处，不把它算成自己的绿。

## 7. 一次通过率

本单自身的一次通过率待父会话复核（父会话独立跑 typecheck / 相关测试 / 全量 Jest，并做真机生产 A→B→A→exit 读面验收）。
本单侧的自证：合同三条验证命令全绿、typecheck exit 0、eslint 零新增、旧实现先红后绿（原始输出留证）、
合同扩域的两处缺口已按 granted 回执补齐、全量 jest 只剩 §6(2) 的环境问题与 §6(4) 的负载计时抖动。

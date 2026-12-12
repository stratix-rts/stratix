# 前置拒绝判据 R2：分支已存在一律拒（对齐创建行为）

- 任务：R2 `task_1797100435829_3`（`mission_1797100424446_5`）；R2b 收尾 `task_1797101464474_9`（`mission_1797101452090_12`）
- 角色：R2 验枢（claude-code）；R2b 绘岚（kimi）
- R2b 工作区：`/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797101464474_9/worktree`
- R2b 分支：`stratix/task_1797101464474_9`（基线 `f833c0d1`）
- 捡回来源：WIP `4f8df89b`（原分支 `stratix/task_1797100435829_3`，只读；R2 基线 `4af67a7a`）
- 上游：[`workspace-precheck-20261212.md`](workspace-precheck-20261212.md)（警觉单21：前置拒绝第一版）

## 0. 真机证据（2026-12-13 02:1x，master `4af67a7a`）

对**已存在**分支 `stratix/task_1797099344179_1`（对应工作区 `state=retained`、无 active 占用）assign：

1. 前置校验**放行** ⇒ 受理（任务 `task_1797099434081_7`，running）；
2. 工作区创建 `git worktree add -b` **秒败**（「一个名为 … 的分支已经存在」）；
3. 任务落 `failed`。

即：R1 的前置拒绝在「保留态工作区占着分支」这一档**漏放**，事故照旧复现。

### 根因（R1 判据本身是虚构的）

R1 的放行条件（`task-workspace-lifecycle-node.ts` 的 `reusable`）：

```
reusable = exists && worktreePath !== null && occupiedByTaskId === null
```

两处失真：

- `occupiedByTaskId` 只数 `state === 'active'` ⇒ **retained 不算占用** ⇒ 上面的分支被当成「无主」；
- 更根本的：**创建路径从不复用既有目录/分支** —— `task-service` 永远
  `git worktree add -b <分支> <新路径>` ⇒ 只要 `refs/heads/<分支>` 解析得出来，`worktree add -b` 就**必败**。
  「可复用」这个档位在实现里**不存在对应行为**，是纯虚构判据。

R1 的单测之所以绿，是因为测试替身把「复用」这个不存在的行为**建模出来了**（真机 / 单测两套世界观）。

## 1. 判据取舍（本单怎么改）

**改成与创建行为逐字一致**：

> 分支已存在（`refs/heads/<branch>` 可 verify）⇒ `available=false`，
> **无论**工作区目录是否在盘、登记处是否有占用行、占用行是什么 state。

| 场景 | R1（旧） | R2（现在） |
|------|----------|-----------|
| 分支不存在 | 放行 | 放行 |
| 分支存在，无 worktree，无归属 | 拒 | 拒 |
| 分支存在，活 worktree，**无归属** | **放行**（虚构可复用） | **拒** |
| 分支存在，活 worktree，**retained 占用** | **放行**（retained 不算占用） | **拒**（reason 写明 `state=retained`） |
| 分支存在，active 占用 | 拒 | 拒 |

### 为什么不让创建路径支持复用（留待后续单）

让「分支已存在且工作区无主 ⇒ 回收后重建」成立，需要**工作区目录归属迁移**：
既有目录归谁、回收后新任务接管旧目录里的未提交内容/产物归谁、`registry.json` 的条目怎么改写、
`retained` 工作区里那份现场要不要继承 —— 这是**产品决策**（工作区归属模型），比本单的判据修正大一档，
且会牵动 `task-service`（本单 forbidden）与结算/留痕语义。父会话拍板：**本单只对齐拒绝面**，
复用能力另开一单。本单因此**不碰创建路径**，只把「假装能复用」的放行档删掉。

### 理由细节：occupiedByTaskId 保留但不再影响 available

- 查登记处时**不再只数 active** —— **任何 state**（active / retained / recycled）的条目都算「有归属」；
- 归属者挑选顺序：`active` 优先，其次 `retained`，最后 `recycled`；同级取 `createdAt` 最近的那条；
- 归属者与 state 写进 app 探针的 `occupiedByTaskId` / `occupiedByTaskState` 信息位；gateway 拒收时保留
  `details.occupiedByTaskId`，并由 `reason` 写明 `state=…`。它们都**不再**参与 `available` 判定。

### `reusable` 字段的去向

`reusable` 表达的是「可以复用既有分支/工作区」——R2 之后这个行为**不存在**，留着它就会
在「reusable=true 却照样拒收」时误导排障。故：

- 探针里它降级为**信息位**（该分支上是否挂着**无归属**的活 worktree = 可回收重建的迹象），
  文档里写明**不参与 available 判定**；
- MCP 面形状（`McpBranchAvailability` 与拒收信封 `details`）**逐字不动**（不新增/不删除键，
  错误码仍是 `invalid_arguments`），只改注释语义 —— 避免越界动 MCP 契约形状。

## 2. 落地范围（file:line）

### ① app 层探针（判据单源）

| 位置 | 作用 |
|------|------|
| `src/app/services/task-workspace-lifecycle-node.ts:188-216` | `BranchAvailabilityProbe`：新增 `available`（**放行判据单源**）与 `occupiedByTaskState`；`reusable` 降级为信息位并注明「不再决定放行」 |
| `src/app/services/task-workspace-lifecycle-node.ts:232-305` | `probeBranchAvailability(...)`：分支不存在 ⇒ `available:true`/`reason:null`；分支存在 ⇒ `available:false` + reason（占用时写明「由任务 X 的工作区占用（state=…）」） |
| `src/app/services/task-workspace-lifecycle-node.ts:316-336` | `pickBranchOwner(...)`（新增）：登记处里找分支的**归属者** —— 任何 state 都算「有归属」；active 优先、同级取最近 |

### ② gateway（接线 + hint 文案）

| 位置 | 作用 |
|------|------|
| `src/stratix-gateway/index.ts:609` | 组合根接线：`available: probe.available`（**不再**自己算 `exists ? reusable : true` ⇒ 判据只有一份） |
| `src/stratix-gateway/index.ts:590-595` | 接线注释：写明 R2 判据与真机事故来源 |
| `src/stratix-gateway/mcp/tools/task.ts:673-709` | 拒绝点：判据注释改写；**hint 文案同步**：「换一个分支名（例如缺省的 stratix/<task_id>），或先回收占用该分支的工作区（git branch -D / 回收工作区）再派单」；拒收仍是 `invalid_arguments` + `details{reason:'branch_unavailable', branch, exists, reusable, occupiedByTaskId}`（形状不变） |
| `src/stratix-gateway/mcp/types.ts:405-426` / `:482-503` | `McpBranchAvailability` 与端口契约的注释改写（`available` = 分支不存在才可用；`reusable` 是信息位） |
| `src/stratix-gateway/mcp/context.ts:78-84` | 端口注释同步 |

**零副作用**：拒绝点仍在 `dispatchCommand` **之前** ⇒ 不建单、不派活、不动编组任务相位。
**缺省分支逐字不变**：只查**显式指定**的 `workspace.branch`；缺省 `stratix/<task_id>` ⇒ 本段整段跳过。
**探针失败仍 fail-open**：探不到（不是 git 仓库 / git 不在）⇒ 放行，后果由失败分类码
`workspace_unavailable` 兜住（任务如实 failed、编组任务不连带取消）—— 这一条逐字未动。

### ③ 未动的部分（边界）

- `packages/task-engine`：**零改动** ⇒ 失败分类码表未变（`workspace_unavailable` 等一字未动），
  不需要改引擎用例；引擎既有用例照跑（见 §3）。
- `src/app/services/task-service.ts`（创建路径）、`src/app/services/persistence`、
  `src/app/services/cli-transport`、`src/hud`、`src/world`、`docs/`：**零改动**。
- 主检出与其他任务工作区：**零改动**（全部改动落在本 worktree）。

## 3. 测试清单

### app 层真 git 单测（`src/app/__tests__/task-workspace-branch-probe.test.ts`，重写）

| 用例 | 钉住的判据 |
|------|-----------|
| 分支不存在 ⇒ 放行 | `available=true`、`reason=null` |
| 分支已存在但没有 worktree ⇒ 拒 | `available=false`、reason 含分支名 |
| **R2：分支存在 + 活 worktree + 无归属 ⇒ 仍拒** | 旧口径（放行）不再成立 |
| **R2：分支存在 + 仅 retained 占用 ⇒ 拒** | `occupiedByTaskId=task_retained`、`occupiedByTaskState='retained'`、reason 含 `state=retained` |
| 分支被 active 任务占用 ⇒ 拒 | `occupiedByTaskId=task_r5`、reason 含任务号 |
| 回收态（recycled）登记同样算「有归属」 | 任何 state 都算归属 |
| 探针只读 | 探完 `git worktree list` 与分支列表逐字不变 |

（全部真跑 git：真 `init` / 真 `branch` / 真 `worktree add`，不打桩 git。）

### gateway 前置校验用例（`src/stratix-gateway/mcp/__tests__/workspace-branch-precheck.test.ts`）

- 新增「R2：分支已存在 + 目录在盘 + 仅 retained 占用 ⇒ 拒收（零副作用）」：
  错误码 `invalid_arguments`、`details.occupiedByTaskId=task_retained`、message 含 `state=retained`、
  **一条单都没建**（`store.getState().tasks` 为空）；
- 既有用例保持：分支已存在 ⇒ 拒收；active 占用 ⇒ 拒收且说清占用者；
  分支可用 ⇒ 照旧受理；缺省分支 ⇒ 探针**不被调用**（逐字不变）；没挂探针的宿主 ⇒ 照旧受理；
  探针抛错 ⇒ 放行（不绑架派单）。

### 门禁实跑（R2b，2026-12-13）

| 门禁 | 结果 |
|------|------|
| `npm run typecheck`（`build:task-engine` + `tsc --noEmit`） | **0 错** |
| `npx jest src/app/__tests__/task-workspace-branch-probe.test.ts src/stratix-gateway/mcp/__tests__/workspace-branch-precheck.test.ts --silent --runInBand` | **14 passed / 2 suites** |
| `npx jest packages/task-engine --silent --runInBand` | **121 passed / 9 suites** |
| `npx jest --silent --runInBand`（全量） | **11327 passed / 3 failed / 19 skipped；684 suites passed / 3 failed / 1 skipped** |

全量的 3 项失败均不在本单改动路径；环境复验结果如下：

- `sandbox-ro.test.ts`：进程继承了外层 `STRATIX_SANDBOX_HINT`，污染「未给沙箱策略 ⇒ 无提示」断言；清除该继承变量后通过；
- `sandbox-whitelist.test.ts`：测试要在 `/var/tmp` 建沙箱外目录，但外层沙箱将它挂为只读（`EROFS`）；把可写 `/tmp` 映射到 `/var/tmp` 后通过；
- `delivery-gate-service.test.ts`：嵌套 bwrap 下，被杀孙进程在断言窗口内仍响应 `kill(pid, 0)`；同一文件以 `STRATIX_SANDBOX_RO=0` 隔离复验为 **15/15 passed**，确认与门禁沙箱路径相关。未修改该测试或产品代码来掩盖失败。

因此，本机原始全量命令**不是 0 失败**；上述隔离复验只说明三项的环境相关性，不冒充全量门禁全绿。

## 4. 真机复验（留给父会话）

父会话换版后跑：对**已存在**分支（含 `state=retained`、目录仍在盘的那种）assign
⇒ 期望**受理前**被拒（`invalid_arguments` + `branch_unavailable`），**不建单**、
不出现「工作区创建失败」相位失败、编组任务不被连带 cancel。

（本单只改判据与文案，未做真机换版复验。）

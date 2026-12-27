# 任务条目幽灵化：task_list 可见但 task_status/cancel 报 task_not_found（读口同源修复）

```text
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797120258220_3/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1797120258220_3
```

> 任务：task_1797120258220_3 · mission_1797024263953_1 · 角色：观澜（claude-code）
> 事故日期：2026-12-12 05:12–05:18（自动驾驶实例）· 报告日期：2026-12-13

---

## 0. 结论摘要（一句话）

事故的**原始形状**在 master 上**已不可复现**（被 `c4b9d22e` 的「按需收编」旁路修掉，本报告给出可执行证伪证据）；
但同一「可见但不可管理」幽灵条目仍有**一条残留来路**——**副本口径不一致**（账本读口缺省读全表，
世界态读口只认本端点那本副本）——本单把列表的副本口径**对齐**世界态口径（两条读口同源），
并在**回执里说明口径**（`data.read_scope`，不静默）。

---

## 1. 数据源差异根因（file:line）

两个读口读的是**两份存储、两套过滤**，不是同一份真相的两种投影：

| 读口 | 入口 | 实际读的东西 | 过滤 |
|---|---|---|---|
| `stratix_task_list` | `src/stratix-gateway/mcp/tools/task.ts:1334`（handler `:1351`） | **账本**：`McpHost.taskResults.list` → `src/app/services/task-result-node.ts:430` → `listTaskPage` → `src/app/services/persistence/task-record-dao.ts:914`（直查 `character_tasks` 表） | 副本：**缺省不过滤 = 读全表**（`task-record-dao.ts:919` → `src/app/services/persistence/instance-scope.ts:101`：`instanceId === undefined ⇒ { sql: '', params: [] }`）<br>相位：`active = (queued, running, awaiting_approval)` / `done = (completed)` / `failed = (failed, cancelled)`（`task-record-dao.ts:916-918`） |
| `stratix_task_status` | `src/stratix-gateway/mcp/tools/task.ts:1448`（handler 走 `findTaskForRead` `:1438`） | **世界态**：`host.getWorldState().tasks`（`task.ts:1439`）；找不到时按需**收编**账本残单（`task.ts:1442` → `src/stratix-gateway/service/boot.ts:480-486` → `src/app/services/persistence/task-world-adoption.ts:94`） | 副本：**只认本端点那本副本**（`boot.ts:484` 传 `store.getState().activeInstanceId`；`task-world-adoption.ts:111` `owner !== scopeOf(options.instanceId) ⇒ out_of_scope`）<br>相位：收编只认在办三态（`task-world-adoption.ts:52-56`、`:107` 终态 ⇒ `terminal`） |
| `stratix_task_cancel` | `src/stratix-gateway/mcp/tools/task.ts:1627`（handler 走同一个 `findTaskForRead`） | 同上（世界态 + 收编） | 同上 |
| `stratix_world_snapshot` | `src/stratix-gateway/mcp/tools/world.ts:287-291` | **世界态**投影（`state.tasks`，不过滤副本） | 无 |

⇒ 「列表含、状态查无」由**两条**互不相干的机制产生：

- **① 在办行不在世界态** —— service 开机是**大厅态**（任务不进内存态，进副本才读库）⇒ 重启前的排队行留在账本里、不在世界态里。
  **这条已被 master 修掉**：`c4b9d22e`（task_1797086285215_18）加了「按需收编」——有人问这条任务时把它从账本装进世界态
  （`task.ts:1438-1446` → `boot.ts:480` → `task-world-adoption.ts:94`）。仓内已有钉子
  `src/stratix-gateway/service/__tests__/boot-task-adoption.test.ts`（用的是**同一个真机样本 id** `task_1796958702164_4`）。
- **② 副本口径不一致** —— 列表缺省读全表，世界态只认本端点那本副本 ⇒ **别的副本的在办行占着列表位，
  `status` 报 `task_not_found`、`cancel` 撤不掉**。**这条本单修**（master 上仍然可复现，见 §2）。

**为什么不能只把 status/cancel 放宽**（SPEC 红线）：收编的副本判定是**安全边界**——放宽它等于让本端点
有权撤销**别的副本**的任务，还会让外来任务混进世界态（世界态是任务泵的输入）。所以修法落在**列表侧**：
让列表**只列本端点管得了的那本副本**，两条读口**同源**。

---

## 2. 复现用例（先红）与证伪证据

用例文件：`src/stratix-gateway/mcp/tools/__tests__/task-list-status-same-source.test.ts`（新增）
夹具：**真 SQLite（生产同款适配器）+ 真 `bootStratixService` + 真 storage + 真 MCP host + 真工具 handler**（不 mock 工具层 / 不 mock 库 / 不调真 CLI / 不碰运行实例）。

### 2.1 事故原始形状（①）：master 上**不可复现**（证伪）

在本单改代码之前跑同一条用例（把工具层代码回退到 master，其余不动）：

```text
FAIL src/stratix-gateway/mcp/tools/__tests__/task-list-status-same-source.test.ts
  任务读口同源：list 与 status / cancel 读到同一批在办条目
    ✓ ① 事故形状：列表含 ⇒ status 查得到、cancel 撤得掉、world_snapshot 也看得见（防回归） (26 ms)
    ✕ ② 副本口径一致：别的副本的在办行不再占本端点的列表位（可见即同源） (7 ms)
    ✕ ③ 验收口径：list(active) 给出的每个 id 都能被 status 查、被 cancel 收 (14 ms)
    ✓ ④ 历史口径不变：终态行是历史账本，不进世界态，如实标不可查 (12 ms)
    ✕ ⑤ 口径在回执里说明（不静默）：副本口径 + 本端点能不能查 / 收 (9 ms)
```

读法：

- **① 在 master 上就是绿的** ⇒ 事故的原始形状（`task_1796958702164_4` queued / 拉取式 / `wsp_sandbox`，
  列表含、状态查得到、撤得掉、world_snapshot 也看得见）**在 master 上已不可复现** —— 被 `c4b9d22e`
  的按需收编旁路修掉了。**这条用例的防回归价值**：它把「收编这条旁路不许被回退掉」钉成可执行事实
  （一旦有人把 `findTaskForRead` 的收编分支去掉，① 立刻红）。
- **② / ③ 在 master 上是红的** ⇒ 残留来路（② 副本口径不一致）**真实存在**，不是推演：
  master 的默认列表**确实**返回了别的副本的在办行，而 `status` 对它 `task_not_found`：

  ```text
  ● ② 副本口径一致：别的副本的在办行不再占本端点的列表位（可见即同源）
    expect(received).not.toContain(expected) // indexOf
    Expected value: not "task-other-instance"
    Received array:     ["task_1796958702164_4", "task-other-instance"]
      248 |       expect(listed.ids).not.toContain('task-other-instance');

  ● ③ 验收口径：list(active) 给出的每个 id 都能被 status 查、被 cancel 收
    expect(received).toBe(expected) // Object.is equality
    Expected: true
    Received: false
      272 |         expect(status.ok).toBe(true);
  ```

- **④ 在 master 上也是绿的** ⇒ 本单**没有**动历史口径（终态行不在世界态、`status` 对它仍报 `task_not_found`）。
- **⑤ 在 master 上是红的** ⇒ 回执**此前不声明**口径（静默）—— 这正是 SPEC 要求的「说明字段，不静默」。

### 2.2 独立探针（改代码前跑的原始观测，存档证据）

在动手前用一个临时探针跑真库真工具，得到的三条事实：

```json
{
  "active": ["task_1796958702164_4"],
  "done": ["task-terminal-1"],
  "failed": ["task-other-instance"],
  "statusZombie":   { "ok": true  },
  "statusTerminal": { "ok": false, "code": "task_not_found" },
  "statusOther":    { "ok": false, "code": "task_not_found" },
  "cancelZombie":   { "ok": true  },
  "worldTasks": ["task_1796958702164_4"]
}
```

- `statusZombie.ok = true` ⇒ **事故原始形状在 master 上已修**（证伪）；
- `statusOther.ok = false` ⇒ **别的副本的在办行仍是幽灵**（本单修的那条）。

（探针是临时的：同一路径的文件已被 §2.1 的五条正式用例**整篇重写**取代，仓里不留探针代码。）

---

## 3. 修复 diff 映射

改动只有一处工具层文件（`git diff --stat`：`src/stratix-gateway/mcp/tools/task.ts | 56 +++++--`，1 file changed,
53 insertions(+), 3 deletions(-)）：

| diff 位置 | 改了什么 | 对应根因 |
|---|---|---|
| `src/stratix-gateway/mcp/tools/task.ts:1361` | 新增 `const endpointScope = scopeOf(host.getWorldState().activeInstanceId);` —— 本端点服务的那本副本（大厅态 ⇒ 默认沙盒）。**与收编同一套归一**（`boot.ts:484` 用的是同一个 store 的 `activeInstanceId`） | §1 的副本口径差异 |
| `src/stratix-gateway/mcp/tools/task.ts:1364` | `const effectiveInstance = instanceId ?? endpointScope;` | 同上 |
| `src/stratix-gateway/mcp/tools/task.ts:1368` | 列表查询**总是**带 `instanceId: effectiveInstance`（原来是 `...(instanceId ? { instanceId } : {})` ⇒ 缺省读全表） | **核心修复**：列表与 status/cancel 同一本副本 ⇒ 列表给出的在办 id 都能被查、被收（两条读口同源，不是把 status 放宽） |
| `src/stratix-gateway/mcp/tools/task.ts:1375-1377` | 算 `manageable = view === 'active' && effectiveInstance === endpointScope && host.adoptResidualTask !== undefined` | 口径判定要如实（含「宿主没挂收编口」这种无账本通路的宿主） |
| `src/stratix-gateway/mcp/tools/task.ts:1383-1387` | 回执新增 `data.read_scope = { instance, status_reachable, cancel_reachable }` | **口径不静默**：显式传别的 `instance` 时那本副本的条目如实标 `false`（收尾去那本副本自己的端点）；done/failed 是历史账本也如实标 `false`（完整结果读 `stratix_task_result`） |
| `src/stratix-gateway/mcp/tools/task.ts:1335-1341` | `description` 补副本口径与口径回执的说明（模型读得到） | 口径对消费者可见 |

**没有做的**（都是刻意的，记在这里备查）：

- **没有**放宽收编的副本判定（`task-world-adoption.ts:111` 保持 `out_of_scope`）：放宽等于授权本端点撤销别的副本的任务，
  且会让外来任务混进世界态（世界态是任务泵的输入）—— 安全边界不动。
- **没有**把 `stratix_task_status` 放宽到能查终态历史行：SPEC 红线明确不许用「放宽 status」掩盖列表口径；
  历史口径（终态行不在世界态）逐字不变，由 §2.1 的 ④ 钉住。
- **没有**新增入参：`instance` 已能显式点名别的副本；再加一个「读全表」的开关会既保留幽灵、又需要改
  `src/stratix-gateway/mcp/__tests__/registry.test.ts`（**不在本单 G1 写范围合同内**，禁止改）。
- **没有**新增第二套任务真相源：真相仍是 `character_tasks`（账本）与 `WorldState.tasks`（世界态）这两份既有存储，
  本单只把两个**读口**的口径对齐。

---

## 4. 验证输出（原始输出，全部在本 worktree 内跑）

### 4.1 `npm run typecheck`

```text
> stratix@0.1.0 typecheck
> npm run build:task-engine && tsc --noEmit
> @stratix-rts/task-engine@0.1.0 build
> tsc -p tsconfig.json && tsc -p tsconfig.esm.json && node -e "require('node:fs').writeFileSync('dist/esm/package.json', '{\"type\":\"module\"}\n')" && node scripts/write-dist-manifest.mjs
[task-engine dist] 清单已写入 /home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797120258220_3/worktree/packages/task-engine/dist/build-manifest.json fingerprint=3850c0c0016c21c638f86a95d9764240cfb96a6357ef371b1fcafcf5ad494d5b files=9
TYPECHECK_EXIT=0
```

### 4.2 `npx jest src/stratix-gateway packages/task-engine --silent`

```text
Test Suites: 104 passed, 104 total
Tests:       1475 passed, 1475 total
Snapshots:   0 total
Time:        10.937 s
JEST_EXIT=0
```

### 4.3 `git diff --check`

```text
DIFF_CHECK_EXIT=0
```

### 4.4 本单新增用例（改后全绿）

```text
$ npx jest src/stratix-gateway/mcp/tools/__tests__/task-list-status-same-source.test.ts --maxWorkers=1 --silent
PASS src/stratix-gateway/mcp/tools/__tests__/task-list-status-same-source.test.ts
  任务读口同源：list 与 status / cancel 读到同一批在办条目
    ✓ ① 事故形状：列表含 ⇒ status 查得到、cancel 撤得掉、world_snapshot 也看得见（防回归）
    ✓ ② 副本口径一致：别的副本的在办行不再占本端点的列表位（可见即同源）
    ✓ ③ 验收口径：list(active) 给出的每个 id 都能被 status 查、被 cancel 收
    ✓ ④ 历史口径不变：终态行是历史账本，不进世界态，如实标不可查
    ✓ ⑤ 口径在回执里说明（不静默）：副本口径 + 本端点能不能查 / 收
Tests:       5 passed, 5 total
```

### 4.5 邻接回归（收编 / 孤儿对账两套既有钉子）

```text
$ npx jest src/app/__tests__/persistence/task-world-adoption.test.ts src/app/__tests__/persistence/task-orphan-queued-reconcile.test.ts --silent
Test Suites: 2 passed, 2 total
Tests:       19 passed, 19 total
```

### 4.6 全量回归（自跑，非门禁要求）

```text
$ npx jest --silent
Test Suites: 1 skipped, 703 passed, 703 of 704 total
Tests:       19 skipped, 11567 passed, 11586 total
Snapshots:   1 passed, 1 total
Time:        159.582 s
```

### 4.7 lint（只 lint 改动的源文件；`__tests__/` 在本仓 eslint 的 ignorePatterns 里，不列入）

```text
$ npx eslint --cache --max-warnings 200 src/stratix-gateway/mcp/tools/task.ts
eslint exit=0
```

---

## 5. 写范围自查（G1）

| 项 | 结果 |
|---|---|
| 改动的文件 | `src/stratix-gateway/mcp/tools/task.ts`（**允许**：G1 allowedPaths）<br>`src/stratix-gateway/mcp/tools/__tests__/task-list-status-same-source.test.ts`（**允许**：派生 `__tests__` 白名单）<br>`reports/weak-model/mission-ghost-task-entries-20261213.md`（**允许**：本报告） |
| 禁止路径 | `src/app/**` `src/core/**` `src/hud/**` `src/world/**` `scripts/**` `docs/**` `.long-run-agent/**` —— **一处未碰**（只**读**了 `src/app/**`、`src/core/**` 的既有实现来定位根因） |
| 写范围外动作 | 未 push / 未开 PR / 未 merge；改动已**本地提交**在本任务分支（`chore(stratix): WIP task_1797120258220_3`）以便父会话合分支；未写主检出、未写其它 worktree；未碰运行实例、未调用 MCP（全程本地 jest + 临时 SQLite 在 `/tmp/stratix-task-same-source-*`） |
| stash | 中途用过一次 `git stash push -u`（已 `apply` 回来并按 SHA 找回后 `drop stash@{0}`），`git stash list` 已无本单条目 |
| G1（写范围合同）本身 | 本单不派单、不改派单合同 ⇒ 未触碰 G1 判定逻辑 |

---

## 6. 取舍、已知影响与留给父会话的事

1. **列表缺省口径变了**（缺省 = 本端点那本副本，不再是「读全表」）。这是本单的核心修复，但它撞上
   `docs/MCP-SPEC.md:3773`（§5.1「改变已有参数的缺省行为不允许」）。取舍理由：事故的验收口径就是
   「列表给出的在办 id 必须可查可收」，而读别的副本的**能力没有被删**（`instance` 参数仍在，逐本可读）；
   且不加新参数是因为加参数要改 `src/stratix-gateway/mcp/__tests__/registry.test.ts`（G1 禁改）。
   **需要父会话补一笔**：MCP-SPEC §2.53 的「返回（成功）」示例仍写 `{ tasks, next_cursor }`，
   而实现已带 `read_scope`；`docs/**` 本单禁止修改，故未改。
2. **游标口径随之变化**：`next_cursor` 里编码的副本 id 由 `null` 变成本端点副本 ⇒ 改动前发出的旧游标
   会撞 `invalid_arguments`（既有文案：「cursor 无效或与当前 view/instance/driver 不匹配」——如实报，不是静默重读第一页）。
3. **回执新增字段** `data.read_scope`：三个小字段（`instance` / `status_reachable` / `cancel_reachable`），
   遵循 MCP-SPEC「返回值必须带状态 + 查法」；成本可接受（每页一次，不是每条一次）。
4. **历史口径逐字不变**：终态行仍不进世界态、`stratix_task_status` 对它仍报 `task_not_found`；
   由 §2.1 的 ④ 与 `src/stratix-gateway/service/__tests__/boot-task-adoption.test.ts:278`（既有钉子）双重钉住。
   终态条目的完整结果读 `stratix_task_result`（账本读口，一直可用）。
5. **真机复验未做**（本单不碰运行实例、不调 MCP）：建议父会话在真机上用
   `stratix_task_list`（不传 `instance`）复核 `read_scope.instance` 与活跃副本一致，
   并确认 autopilot 的在办任务都在本端点那本副本下（事故样本 `task_1796958702164_4` 的 `instance_id = 'wsp_sandbox'`，
   与默认沙盒同名 ⇒ 不受影响）。
6. **另有一处同族问题未修**（超出本单边界，登记备查）：拉取式任务的**认领**读的是世界态
   （`stratix_task_claim` → `src/app/services/task-service.ts:3219`），重启后世界态里没有拉取队列 ⇒
   「没人能认领」的那一半幽灵仍可能存在（收编只按需按 id 装世界态，不重建整条队列）。
   本单 G1 不含 `src/app/**` 与 `src/stratix-gateway/mcp/tools/pull.ts`，未动；建议另开一单。

未 push、未开 PR、未 merge。

# m30-R2 纯报告豁免交付的并回重 settle（task_1797884477841_3）交付报告

- 工作区实测：`/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797884477841_3/worktree`
- 分支实测：`stratix/task_1797884477841_3`（`git rev-parse --abbrev-ref HEAD` 输出）
- 交付形态：快照交付（无 commit / 无 push / 无 PR；npm ci/install 未跑；`packages/task-engine/**`、`package.json`、`src/core/**` 零触碰）
- 触碰文件（`git status --porcelain` 实测）：
  - `src/stratix-gateway/mcp/tools/mission-exempt-settle.ts`（新增）
  - `src/stratix-gateway/mcp/__tests__/mission-exempt-settle.test.ts`（新增，13 例）
  - `src/stratix-gateway/mcp/tools/mission.ts`（读路径触发点 + import）
  - `src/stratix-gateway/mcp/tools/orchestration.ts`（merge 回调触发点 ×3 + import）
  - `src/stratix-gateway/mcp/tools/__tests__/mission-pending-question.test.ts`（既有用例补 `await`，见「连带修整」）
  - `docs/MISSION-GOVERNANCE.md`（新小节）
  - `reports/weak-model/m30-r2-exempt-settle-2026-12-23.md`（本报告）

## 一、实现落点（gateway-only，逐条 file:line）

### 1. 通路模块（新增）
`src/stratix-gateway/mcp/tools/mission-exempt-settle.ts`：

- 判据单源：`isReportOnlyDelivery`（core/mission/lineage.ts:135，`src/core/mission/index.ts` re-export，**未改 core**）
  在本文件的包装 `isExemptDelivery`（mission-exempt-settle.ts:74）—— 只吃信封 `changes.files` 的 path，
  **空改动集含内**（isReportOnlyDelivery 的空集口径）；untracked 不进豁免判据（与 core 守门同宽，报告差异见 §四）。
- 「已并回」判定 `isMergedDelivery`（mission-exempt-settle.ts:82）：豁免交付恒 true（:88）；
  代码型问 `host.deliveryLineage` 探针，`true` 才算并回，`false`/`null`（判不了）⇒ 不动。
- 单单评审核心 `resettleOne`（mission-exempt-settle.ts:104），门序：
  ① 相位门（只评 awaiting_review）→ ② 结算门（`findUnsettledMissionTasks`，core/mission/reevaluation.ts:105 判据单源，
  mission-exempt-settle.ts 调用点在结算门注释处）→ ③ 证据门（名下至少一条带交付 commit 的已结算交付，
  全空壳 ⇒ 判不了不凭空关单）→ ④ 血统门（逐条判已并回，一条判不了/未并回 ⇒ 整单不动）。
- 留痕 → 关单 → 回读核对：先 `mission.checkpoint`（前缀「纯报告豁免交付并回重评自动关单（触发时机：…）」，
  **不撞** core/mission/lineage.ts:249 `MISSION_LINEAGE_CHECKPOINT_MARKERS` 四条行首标记，也不撞
  BLOCKING_CHECKPOINT_RULES 行首标记），再 `mission.complete`（与 stratix_mission_complete 同一条命令通路，
  core 相位机 + 需求门 + 血统守门再跑一遍），最后回读 `getWorldState()` 相位真的 done 才算关上（:186-199 段）。
- 读路径触发面 `settleExemptDeliveriesOnStatusRead`（mission-exempt-settle.ts:230）：上限 8（:42，
  「已关单」计数口径）、createdAt 倒序、单条模式只看点名那条、try/catch 跳错（读面不因重评失败而失败）。
- merge 回调触发面 `settleExemptDeliveriesOnMerge`（mission-exempt-settle.ts:208）：按 taskId 从任务镜像
  （`getWorldState().tasks`）反查 missionId（信封不带 missionId —— 任务契约面不扩字段），零放大只评那一单。
- 缺端口（`taskResults` / `deliveryLineage`）⇒ 整路缺席，行为与此前逐字不变（stdio 等宿主不受影响）。

### 2. 触发点① merge 回调（`stratix_delivery_merge`）
`src/stratix-gateway/mcp/tools/orchestration.ts`，三条**成功出口**回执落定后接 `settleExemptDeliveriesOnMerge`：

- rescue 补录出口：账补上（= 并回既成事实）即评 —— :748（回执先落 `rescueReceipt` :736，settle 后 :749 返回）；
- failed 原生并回出口（merge_failed=true）：:795-801 —— `serializedMerge` 失败抛 McpToolError 走不到 settle
  （失败现场不评、不关单）；
- completed 主路出口：:809-810（同上，失败不评）。

### 3. 触发点② 读路径（`stratix_mission_status`）
`src/stratix-gateway/mcp/tools/mission.ts`：

- import：mission.ts:176；
- 触发位置：handler 内、`settleParentsOnAggregation` 之后、读快照之前 —— mission.ts:1867（await）；
- **handler 转 async**（mission.ts:1844）：`ToolHandler` 类型本就允许返回 Promise
  （src/stratix-gateway/mcp/types.ts:245-248）；全部生产调用面（copilot.ts:117 / server.ts:462 / worker.ts:82）
  本就 `await` ⇒ 注册面零改动。回执如实反映关单后的相位（快照读在 settle 之后）。

### 4. 组合根
零改动 —— 只用 host 既有端口（`taskResults` / `deliveryLineage` / `dispatchCommand` / `getWorldState`），
生产 host 组装处（src/stratix-gateway/mcp/context.ts:716 `dispatchCommand`、:725 `taskResults` 条件挂载）原样可用。

## 二、验收链（契约 → 测试 → 门禁）

### 契约测试（新增 13 例全绿）
`src/stratix-gateway/mcp/__tests__/mission-exempt-settle.test.ts`（真 core store + 真 mission manager +
真 MCP 工具面，关单真的过相位机与需求门，不打桩相位）：

- ① 豁免交付（reports/ 下）读面受控关单 + 检查点留痕（含「留痕不撞血统标记」「先 checkpoint 后 complete」断言）；
- ①′ 空改动集同判豁免；
- ② 代码型探针「未并回」/ ②′「判不了」⇒ 维持 awaiting_review、无新增留痕（不误关）；
- ②″ 代码型探针「已并回」⇒ 关单（豁免与探针两路同一落点）；
- ③ 结算门 / ③′ 无信封空壳 / ③″ 缺 taskResults 端口（stdio 形态） / ③‴ 非 awaiting_review 不评；
- ④ merge 回调关单 + 留痕带 `stratix_delivery_merge` 字样；④′ 信封读不到 ⇒ 判了但不动、
  任务镜像查不到归属 ⇒ 静默 null；
- ⑤ 收尾「交付血统未判」检查点形态（豁免 skipped 非空）+ 交付实为纯报告 ⇒ 本支路仍能关单
  （与既有血统重评并存不冲突）；
- ⑤′ 收尾零检查点形态（交付当时已并回）⇒ 同样关单。

命令与结果：
```
env PATH="$(mise where node@23.11.1)/bin:$PATH" npx jest src/stratix-gateway/mcp/__tests__/mission-exempt-settle.test.ts --silent --maxWorkers=2
# Test Suites: 1 passed; Tests: 13 passed, 13 total
```

### 全量 gateway 套件
```
env PATH="$(mise where node@23.11.1)/bin:$PATH" npx jest src/stratix-gateway --silent --maxWorkers=2
# Test Suites: 189 passed, 189 total; Tests: 2478 passed, 2478 total; 0 红
```

### 双 typecheck（串行跑，未并行）
```
env PATH="$(mise where node@23.11.1)/bin:$PATH" npm run typecheck        # exit=0，0 error
env PATH="$(mise where node@23.11.1)/bin:$PATH" npm run typecheck:tests  # exit=0，0 error
```
（两跑各 grep `error TS` 计数 = 0，退出码 0。）

## 三、连带修整（如实记录）

1. **mission-pending-question.test.ts 补 `await`**（6 处）：既有用例对 `missionStatusTool.handler`
   是**同步取返回值**（`asData(missionStatusTool.handler(...))`）。handler 转 async 后返回 Promise ⇒
   原断言读到 undefined（TypeError）。修法只加 `await` + `test(...)` 转 async，**断言一字未改**
   （该文件在写域 `src/stratix-gateway/**` 内）。依据：ToolHandler 契约允许 Promise
   （types.ts:245-248），且生产调用面全部已 await。
2. **ix-02 downlink e2e 套件 TS2307（连 jest 都跑不起来）**：`@/world/bridge/bus-adapter` 模块不存在 ——
   拆仓 commit 2af89f9f（HEAD 祖先）物理出树 `src/{electron,hud,world}` 后，该用例 import 的模块随出树；
   `.gitignore:146-151` 声明这三棵目录是**物化回退副本**的落点，`scripts/sync-dev-fallback.mjs`
   （package.json scripts `sync:dev-fallback`）负责从 stratix-world 仓物化回来。本机工作区此前未物化 ⇒
   全量 gateway 跑出 2 个红套件之一。执行 `node scripts/sync-dev-fallback.mjs` 后该套件 3/3 绿，
   全量 189/189。物化产物是**未跟踪文件 + 清单改写**（worldRoot/worldCommit 物化本机形态）：
   - 清单改写对交付**隐形**是设计行为：清单自带 `ownedTrackedFiles` + `materializationDigest`
     自校验摘要，交付面据此把纯物化改写排除在改动清单外（src/app/services/task-workspace-lifecycle-node.ts:253
     `MATERIALIZATION_DIGEST_KEY`、:333 摘要读取）；skip-worktree 只是本机工具（本工作区 git 元目录只读，
     标不上）。**未改任何跟踪源文件**，不属于写域违规。
   - 本仓 git 元目录只读（/home/hotjp/Work/stratix/.git 只读）⇒ `git stash` / `git checkout --` 都不可用；
     「存量红」的核实改用 commit 考古（2af89f9f 是 HEAD 祖先、`git show HEAD:<该测试>` 的 import 在本次改动前就在）。

## 四、判据口径的如实差异（不扩范围，只记录）

- **untracked 不进豁免判据**：core 守门的证据（MissionDeliveryEvidence.changedFiles，
  core/mission/lineage.ts:35-47）由收尾审计喂入，untracked 是否含内取决于收尾快照口径；本通路的判据
  只吃信封 `changes.files`（与 core 守门对 `isReportOnlyDelivery` 的调用同参形状）。
  一个「改动全在 reports/、untracked 全是代码」的信封会按豁免判 —— 该形态在快照交付纪律下
  理论上不应出现（写域外未跟踪文件单列 `outOfScopeUntracked`），如实记录不做拦截。
- **信封 status 不复判**：merge 回调面的三条出口都发生在 `serializedMerge` / rescue 判定**成功**之后
  （失败抛 McpToolError 走不到 settle），读路径面则由「completed 交付」过滤兜住（resettleOne ③ 证据门
  只认 status=completed 的角色任务的信封——信封读到但对应任务非 completed 的情况被证据门挡住）。
- **冷却**：豁免支路不挂 30s 冷却（既有重评冷却在 `lineageReevaluationCooldownMs`，core/mission/manager.ts
  的 reevaluateDeliveryLineage 内部）。豁免判定是「读信封 + 至多一次探针」，每单在相位变 done 后
  自然不再被评（相位门挡住），无重复关单面；单测 13 例无漂移实证。

## 五、验收项对照（任务原文）

| 验收项 | 结果 |
|---|---|
| ③ 契约测试：豁免交付 settle 先于并回 → 并回后自动关单（未并回不误关） | ✅ 13 例（①/②/④ 系列） |
| ④ 双 typecheck 0 错 + `npx jest src/stratix-gateway --silent --maxWorkers=2` 0 红 | ✅ exit=0 ×2；189/189 套件、2478/2478 用例 |
| ⑤ 报告含 file:line | ✅ 本报告 §一 逐条带 file:line |
| delivery_merge 成功并回（含对账已并回形态的 rescue 补录）⇒ awaiting_review 重 settle | ✅ orchestration.ts 三出口 :748/:800/:810 |
| 纯报告豁免交付按「已并回」判（空改动集含内） | ✅ mission-exempt-settle.ts:74-88（isReportOnlyDelivery 单源） |
| 自动 done 走既有 completeMission 路径、留 checkpoint 留痕、不静默 | ✅ checkpoint→mission.complete→回读核对（§一.1） |
| 有未结清交付 ⇒ 相位不动 | ✅ 结算门（findUnsettledMissionTasks 判据单源） |
| docs 小节 | ✅ docs/MISSION-GOVERNANCE.md:205 起「纯报告豁免交付的并回重 settle（m30-R2）」 |
| 禁 commit/push/PR、禁 npm ci/install、不碰 task-engine/package.json/src/core | ✅ 全程未犯 |

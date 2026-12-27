# 预检拦停 vs 编组连坐：spawn_failed 归基础设施相位的裁决

- 单号：task_1797691693486_44（SPEC mission_1797679426625_21 · 衡宇）
- 分支：`stratix/mission-hold-spawn-failed` · 基点 `5a2a1c25`（`git rev-parse --short origin/master`）
- 一句话结论：**`spawn_failed`（CLI 拉起失败 = 车道起不来）从「连坐中止编组」改判为「留原相位 + 写检查点 + 可对同一编组任务重派」**；判据仍只有一份（`missionDispositionForTaskFailure`），内容类失败码（`timeout` / `rate_limited` / `verification_failed` / `write_scope_violation` / `nonzero_exit` …）的 `abort` 语义逐字不变。

---

## 1. 背景：两单真机实证（车道环境故障 ⇒ 烧掉一条编组任务）

证据取自两单的任务现场（`task-artifacts/<taskId>/session.log`，第一手，不是转述）。

### R1 · task_1797679168747_7（探针落地前：CLI 起来才崩）

```
seq=2 task_started  createdAt=1797679168771   （summary 里的 mission = mission_1797679084990_4）
seq=3 工作区已创建  createdAt=1797679170716   （工作区建出来了）
seq=4 执行开始      createdAt=1797679170739   （agent=minimax）
seq=5 死亡来源链    createdAt=1797679173603   {"exit":4,"cat":"crash_exit","paths":{"driver":"miss",…}}
seq=6 failed        createdAt=1797679173612
        reason = "CLI 异常退出：启动失败留证 ts=2026-12-19T11:19:33.604Z exit=4
                  上游原文：… better_sqlite3.node was compiled against a different Node.js version using
                  NODE_MODULE_VERSION 147. This version of Node.js requires NODE_MODULE_VERSION 137 …"
```

- 失败分类码：`nonzero_exit`（人话前缀「CLI 异常退出：」）⇒ 改动前后都是 `abort` ⇒ 连坐 cancelled。
- **注意**：R1 的形状是「进程起来了才崩」，**不是** `spawn_failed`。它连坐烧掉编组任务
  `mission_1797679084990_4`；探针 R2（`task_1797686723330_32`）落地后，同一形状会在
  **拉起前**被拦下 ⇒ 落成 `spawn_failed` ⇒ 本单的裁决正好接得住它。

### R2 · task_1797679298001_10（探针落地后：拉起前拦下）

```
seq=2 task_started  createdAt=1797679298024   （summary 里的 mission = mission_1797679084990_4）
seq=3 工作区已创建  createdAt=1797679299966
seq=4 执行开始      createdAt=1797679299977   （agent=minimax）
seq=5 死亡来源链    createdAt=1797679300044   {"exit":null,"cat":"spawn_failed","paths":{"driver":"miss",…}}
seq=6 failed        createdAt=1797679300053
        reason = "CLI 拉起失败：worker native 依赖 ABI 失配：better-sqlite3 的原生模块不能被本次运行用的
                  node 加载 ⇒ 已在拉起前拦截（不建工作区、不落产物、不静默重试）。…"
```

- 失败分类码：`spawn_failed`（人话前缀「CLI 拉起失败：」）⇒ **改动前**不在 hold 名单 ⇒ `abort`
  ⇒ 连坐 cancelled（编组任务 `mission_1797679248623_17`）。
- 两单的**共同根因**是同一件事：minimax 车道的 `better-sqlite3` 原生模块 ABI 与运行 node 不匹配。
  车道环境故障，与 worker 干得好不好毫无关系。

### 时序小结（为什么「连坐」代价高）

| 时刻 | R1（2026-12-19） | R2（2026-12-19） |
| --- | --- | --- |
| 派单 | 11:19:30.022Z（registry `createdAt`） | 11:21:39.275Z |
| 失败 | 11:19:33.612Z（session seq=6） | 11:21:40.053Z（session seq=6） |
| 收单 | 11:19:34.189Z（registry `endedAt`，outcome=failed） | 11:21:40.888Z（outcome=failed） |
| 代价 | 车道起不来 ⇒ **编组任务整单 cancelled**（同编组下已完成待复核的兄弟任务被一并打死） | 同左 |

一次试错 = 一条任务 + 一条编组任务的 cancelled 墓碑（看板噪音）+ 一张返修单。

---

## 2. 连坐裁决链路（改动前 / 改动后，带 file:line）

### 2.1 判据链（唯一一份）

| 环节 | 位置 | 改动前 | 改动后 |
| --- | --- | --- | --- |
| 人话前缀 → 分类码 | `packages/task-engine/src/result.ts:222` | `['CLI 拉起失败', 'spawn_failed']`（字面量） | `['CLI 拉起失败', SPAWN_FAILED_FAILURE_CODE]`（**判定结果不变**） |
| 分类码常量 | `packages/task-engine/src/result.ts:176` | 无（散落字面量） | `export const SPAWN_FAILED_FAILURE_CODE = 'spawn_failed'` |
| 编组处置判定 | `packages/task-engine/src/mission-machine.ts:163`（hold 名单）/ `:287`（`missionDispositionForTaskFailure`） | hold 名单 = {`workspace_unavailable`, `zero_change`} | hold 名单 = {`workspace_unavailable`, `zero_change`, **`spawn_failed`**} |
| 崩溃改判禁碰清单 | `packages/task-engine/src/mission-machine.ts:221`（`CLI_CRASH_FAILURE_CODES`） | `spawn_failed` 不在其中 | **逐字不变**（守卫测试钉住） |

判定表达式（`packages/task-engine/src/mission-machine.ts:302`）：

```ts
return HOLD_ON_TASK_FAILURE_CODES.has(failureCode) ? 'hold' : 'abort';
```

—— 改动前 `spawn_failed` 落 `'abort'`（连坐 cancelled）；改动后落 `'hold'`（留原相位）。

### 2.2 消费链（三处，判据共用，分流在调用点）

| 消费面 | 位置 | 改动前 | 改动后 |
| --- | --- | --- | --- |
| ① service 侧 failed 回报 | `src/stratix-gateway/service/mission-report.ts:319`（判据调用）→ `:242`（`holdMissionForInfrastructureFailure`）→ `:261`（留痕文案） | `spawn_failed` ⇒ 不进 hold ⇒ 走 `:442` `cancelMissionWithAudit` ⇒ **cancelled** | `spawn_failed` ⇒ hold ⇒ 写检查点 + Notice，返回 `infrastructure_failure`，编组**留原相位** |
| ② app 侧收尾分流 | `src/app/services/task-service.ts:6329`（判据调用）→ `:6337`（`onMissionInfrastructureFailure` 端口）→ `:6348` / `:6375`（日志 + Notice 文案） | `spawn_failed` ⇒ `onMissionSettled` ⇒ 组合根 `noteTaskFailure` ⇒ 连坐 | `spawn_failed` ⇒ hold ⇒ 走 `onMissionInfrastructureFailure` 端口，**不**走 `onMissionSettled` |
| ③ 组合根（本地渲染侧） | `src/app/main/main-entry.ts:2652`（`onMissionInfrastructureFailure` 接线）→ `:2618` 附近的 `onMissionSettled` 判据调用 | **该端口没接** ⇒ hold 档在本地模式下只发 Notice、编组任务上**无检查点**（存量缺口，本单顺手补齐） | 端口接上 ⇒ hold 档在本地模式也写检查点（文案与①②同源） |

> ②与③的关系（为什么 ② 要分流而不是自己判）：`onMissionSettled` 的语义是「任务终态 ⇒ 编组任务落相位」，
> 而 hold 档**不落任何相位**；所以 hold 档从 `onMissionSettled` 分流出去，走独立的
> `onMissionInfrastructureFailure` 端口（只留痕，不落相位）。判据（哪些码算 hold）始终只有
> `missionDispositionForTaskFailure` 一份 —— 三个消费面都调它，没有第二份判据。

### 2.3 留痕文案（收敛到一份）

改动前：hold 档的文案在三处各写一句，其中 `src/app/services/task-service.ts` 的 Notice **写死了
「工作区创建失败」**，而 `mission-report.ts` 的检查点文案也写死了「工作区未建出来」——
一旦 hold 名单里多一个码（正是本单），这两句就会说错话。

改动后：新增 `missionHoldNote({code, taskId, missionId})`
（`packages/task-engine/src/mission-machine.ts:335`），三处消费面共用：

| 分类码 | 留痕文案（节选） |
| --- | --- |
| `zero_change` | 「零改动交付（zero_change）：… —— 编组任务「…」**不收尾**（留在原相位；报告落在 reports/ 且至少一个非空提交后重派）」 |
| `spawn_failed` | 「基础设施相位失败（spawn_failed）：**车道拉起失败** —— 任务「…」的 CLI 压根没起来（失败发生在干活之前，worker 一步没跑）—— 编组任务「…」**不连带中止**（留在原相位，**可对同一编组任务重派**）」 |
| `workspace_unavailable` | 「基础设施相位失败（workspace_unavailable）：任务「…」的工作区未建出来（失败发生在干活之前）—— 编组任务「…」**不连带中止**（留在原相位，可重派）」 |

**为什么不换词**：`spawn_failed` 的文案仍带「基础设施相位失败」五个字，是为了让 core 的血统重评
守卫（`src/core/mission/lineage.ts:302` 的 `BLOCKING_CHECKPOINT_RULES`）继续认它 ⇒ 仍然挡自动关单。
若换成别的措辞，这条留痕就会绕过那道门禁（比照 `workspace_unavailable` 逐字对齐 ⇒ 两档守门行为一致）。

---

## 3. 改动前后判定对照表

`missionDispositionForTaskFailure(code)`（null = 无前缀可辨；`failureReviewReason` 缺省）：

| 失败分类码 | 改动前 | 改动后 | 判据依据 |
| --- | --- | --- | --- |
| `spawn_failed` | **abort**（⇒ 编组 cancelled 墓碑） | **hold**（⇒ 留原相位 + 检查点 + 可重派） | 本单：`SPAWN_FAILED_FAILURE_CODE` 进 hold 名单 |
| `workspace_unavailable` | hold | hold | 不变 |
| `zero_change` | hold | hold | 不变 |
| `idle_timeout` | reassign | reassign | 不变（通道病自动改道） |
| `nonzero_exit` / `cli_error`（+ 崩溃标注 `cli_crash_but_gates_green`） | awaiting_review | awaiting_review | 不变（崩溃改判双重确认） |
| `verification_failed` / `write_scope_violation` / `delivery_evidence_incomplete` / `node_modules_real_directory` | abort | abort | 不变（门禁语义类，崩溃改判禁碰） |
| `timeout` / `rate_limited` / `output_budget_exceeded` / `aborted` / `restart_interrupted` / `character_unbound` / `rejected` / `task_failed` | abort | abort | 不变 |
| `null` / 未知码（如 `spawn_failed_typo`） | abort | abort | 不变（fail-closed：只有名单里的码才 hold） |

三处消费面在 hold 路径上的行为对照（`spawn_failed` 与 `workspace_unavailable` **逐项一致**）：

| 行为 | `workspace_unavailable` | `spawn_failed`（改动后） | 一致？ |
| --- | --- | --- | --- |
| 编组任务落 cancelled？ | 否 | 否 | ✅ |
| 编组任务相位 | 留原相位（running） | 留原相位（running） | ✅ |
| 写检查点（编组任务履历） | 是 | 是（文案写明「车道拉起失败 / 可对同一编组任务重派」） | ✅ |
| 发 Notice（世界态可见） | 是 | 是 | ✅ |
| 触发血统重评的「未过门」守卫 | 是 | 是（文案保留「基础设施相位失败」字样） | ✅ |
| 返回形状（service 侧） | `infrastructure_failure` | `infrastructure_failure` | ✅ |

---

## 4. 改动清单（9 个文件）

| 文件 | 改动 |
| --- | --- |
| `packages/task-engine/src/result.ts` | 新增 `SPAWN_FAILED_FAILURE_CODE`；前缀表改引常量（判定不变） |
| `packages/task-engine/src/mission-machine.ts` | hold 名单加 `spawn_failed`；新增 `missionHoldNote` 留痕文案源；崩溃改判注释补口径 |
| `packages/task-engine/tests/mission-machine.test.ts` | 钉 `spawn_failed ⇒ hold`；钉不进 `CLI_CRASH_FAILURE_CODES`；钉留痕文案 |
| `packages/task-engine/tests/result.test.ts` | 钉「CLI 拉起失败：」⇒ `spawn_failed`（既有同款则不重复加：仓内只钉过前缀表顺序安全，无映射用例 ⇒ 本单新增） |
| `src/stratix-gateway/service/mission-report.ts` | 留痕文案改用 `missionHoldNote`（去掉写死的「工作区未建出来」分支） |
| `src/stratix-gateway/service/__tests__/mission-report-workspace-failure.test.ts` | 新增 `spawn_failed` 用例：`不调 cancelMission` + 返回 `infrastructure_failure` + 检查点落账 |
| `src/app/services/task-service.ts` | Notice / 日志文案改用 `missionHoldNote`（去掉写死的「（工作区创建失败）」）；`zero_change` 比较改引常量 |
| `src/app/__tests__/task-workspace-failure-hold.test.ts` | 新增 `spawn_failed` hold 用例（夹具支持自定义传输层错误码） |
| `src/app/main/main-entry.ts` | 组合根补接 `onMissionInfrastructureFailure`（本地模式下 hold 档也写检查点） |

**未碰**（红线）：`src/app/services/cli-transport/**`（探针 R2 在途）、`vendor`、根 `package.json` /
`package-lock.json`、`packages/*/package.json`、`docs/rubric/*`。

---

## 5. 验证（本单自跑）

| 项 | 命令 | 结果 |
| --- | --- | --- |
| 类型门禁（源码面） | `env PATH="$(mise where node@23.11.1)/bin:$PATH" npm run -s typecheck` | ✅ 0 错 |
| 类型门禁（测试面） | `env PATH="$(mise where node@23.11.1)/bin:$PATH" npm run -s typecheck:tests` | ✅ 0 错 |
| 引擎包单测 | `npx jest packages/task-engine --silent` | ✅ `Test Suites: 26 passed, 26 total` / `Tests: 447 passed, 447 total` |
| 触碰的 src 测试 | `npx jest src/stratix-gateway/service/__tests__/mission-report-workspace-failure.test.ts src/app/__tests__/task-workspace-failure-hold.test.ts --silent` | ✅ `Test Suites: 2 passed, 2 total` / `Tests: 10 passed, 10 total` |
| 邻接面回归 | `npx jest`（zero-change-close / task-service / mission-report×3 / mission-channel-reassign / mission-lineage-reeval / client-import-graph） | ✅ `Test Suites: 8 passed, 8 total` / `Tests: 300 passed, 300 total` |
| 全量 jest | `node scripts/jest-full-logged.mjs --log-dir /tmp/m44 --log-file /tmp/m44/jest-full.log --json /tmp/m44/jest-full.json`（cpu-lock 串行） | 见 §5.1 |
| 变异抽检 | 把 `spawn_failed` 从 hold 名单拿掉 ⇒ 新用例必须变红；还原后 `cmp` 一致 | ✅ 见 §5.2 |
| eslint（改动源文件） | `npx eslint <5 个改动源文件>` | 与 HEAD 基线**逐项同数**（9 errors / 3 warnings 全是存量 `import/order`，本单只往既有 import 语句的括号里加名字 ⇒ 零新增） |

### 5.1 全量 jest 汇总（原文）

```
<!--FULL_JEST_SUMMARY-->
```

### 5.2 变异抽检（临时把 `spawn_failed` 从 hold 名单拿掉）

```
✕ 车道拉起失败（spawn_failed）⇒ 不 cancelled + 不调 cancelMission + 检查点 + Notice
✕ holds the mission for spawn failures (the lane could not start the CLI)
✕ never treats spawn failures as a CLI crash (the crash-rejudge enum stays untouched)
✕ 车道拉起失败（spawn_failed）⇒ 编组任务留在原相位 + 留痕（task_1797691693486_44）
Test Suites: 3 failed, 3 total
Tests:       4 failed, 42 passed, 46 total
```

还原后：`cp` 回原文件 + `cmp` ⇒ 逐字节一致；复跑三条套件 ⇒ `Test Suites: 3 passed, 3 total` /
`Tests: 46 passed, 46 total`。

---

## 6. 真机验证步骤与预期现象（**由父会话在发版换新实例后执行；本单不在真机上派单**）

前置：发版后换新实例（`origin/master` 含本单），并确认探针 R2（`native-preflight`）在新实例上生效。

### 步骤 A · 车道起不来（spawn_failed ⇒ 留原相位）

1. 造一条带 `mission_id` 的角色任务，车道选一个**起不来**的 CLI（复刻真机形状：让
   `better-sqlite3` 原生模块 ABI 与运行 node 不匹配，或直接让 binary 缺失 / 无权限）。
2. 等任务落 `failed`。

**预期现象**

| 观察点 | 预期 |
| --- | --- |
| 任务相位 | `failed`（相位词表不变） |
| 任务 output 首句前缀 | 「CLI 拉起失败：」 |
| 任务结果信封 `failureCode` | `spawn_failed` |
| 编组任务相位 | **仍是 `running`**（不是 `cancelled`） |
| 编组任务检查点 | 新增一条，正文含「车道拉起失败」与「可对同一编组任务重派」，且含「基础设施相位失败」字样 |
| 世界态 Notice | 一条 warn 级，含「车道拉起失败」 |
| 取消审计链 | **无** `task-failed` 审计检查点（连坐那条路没走） |
| 看板 | 不出现新的 `cancelled` 墓碑；同编组下已完成的兄弟任务不受影响 |

### 步骤 B · 内容类失败码不回归（abort 语义逐字不变）

1. 造一条会**干砸**的任务（让 worker 交出失败交付 / 触发门禁红）。
2. 等任务落 `failed`。

**预期现象**：编组任务落 `cancelled`（墓碑照旧），检查点里出现取消审计链（来源 `task-failed`），
**不**出现「车道拉起失败」字样。

### 步骤 C · 崩溃改判不回归

1. 造一条 CLI 起来后崩溃、但**验尸真门禁绿且交付非空**的任务。
2. 预期：编组落 `awaiting_review`（不是 hold、不是 cancelled），标注 `cli_crash_but_gates_green`。

### 步骤 D · 探针与本单的合流（回归观察）

在探针 R2 生效的实例上复现 R1 的原始形状（ABI 失配）：

- **预期**：失败分类码是 `spawn_failed`（探针在**拉起前**拦下，不再是起来才崩的 `nonzero_exit`），
  且编组任务**留原相位**（本单的裁决接住它）⇒ R1 的连坐烧编组事故不再复现。

---

## 7. 已知边界（如实记录，不粉饰）

1. **R1 的分类码不是 `spawn_failed`**：R1（`task_1797679168747_7`）是「进程起来才崩」⇒
   `nonzero_exit` ⇒ 本单**不**改判它（`nonzero_exit` 属内容类）。R1 的形状靠探针 R2 前移成
   `spawn_failed` 才落进本单的 hold 档；探针 R2 在途（`task_1797686723330_32`），本单不碰它的代码。
2. **组合根本地模式的存量缺口（本单顺手补齐）**：`src/app/main/main-entry.ts` 此前**没有**接
   `onMissionInfrastructureFailure` ⇒ 本地渲染模式下 hold 档只发 Notice、编组任务上无检查点
   （`workspace_unavailable` 与 `zero_change` 同样如此）。本单把端口接上（判据与文案仍同源），
   故本地模式的 hold 档从「只有 Notice」变成「检查点 + Notice」。
3. **`hold` 档在本地模式下由 task-service 侧发 Notice、组合根侧写检查点**：两处留痕分属不同进程
   边界（组合根不 import 网关层，避免把 service 模块拖进渲染 bundle）；文案同源（`missionHoldNote`）。
4. **`missionHoldNote` 是新增对外导出符号**（`@stratix-rts/task-engine`）：包内走 `export *`，
   未改任何既有导出名（只多一个）。若父会话要求导出符号集逐名不变，需先裁决这一条。
5. **本单不在真机上派单**：§6 的步骤与预期现象是写给父会话发版后执行的；本单的真机证据只到
   §1 的两单现场（`task-artifacts/*/session.log`）。
6. **worktree 的 `node_modules` 软链**：本 worktree 的 `node_modules` 原是指向主检出的软链，
   导致 `tsc` 读到**主检出**的陈旧 `@stratix-rts/task-engine` dist（`missionHoldNote` 报「无此导出」、
   `wake-ticket` 一族报「无此导出」）。本单把 worktree 的 `node_modules` 换成「逐项软链回主检出 +
   `@stratix/*` 指向本 worktree 的 `packages/`」的形态（零拷贝、不动主检出），类型门禁随即归零。
   这是**环境布置**，不是源码改动（`node_modules` 不进 git）。
</content>

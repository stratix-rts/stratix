# 编组任务静默 cancel 审计链 —— R3 收编复核（task_1797483782690_8）

> **本报告性质**：收编复核报告（D4）。D1 = 机械落位（cherry-pick + 零差异校验），
> D2 = 单点旧钉子同步，D3 = 验收实跑，D4 = 本文件。
> **不改产品语义**（本轮零产品代码改动）、**不新增功能**、**不伪造成功**（验收原始输出见 §4）。
> 上代 WIP 提交：`b3e8cba0`（分支 `stratix/task_1797483501639_1`，12 文件 +655 −11，
> 直接压在基线 `c9c43967` 上，零冲突可落）。上游自评报告随收编一并落位：
> `reports/weak-model/mission-cancel-audit-gap-20261217.md`。

---

## 0. 开工坐标

```
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797483782690_8/worktree

$ git rev-parse --abbrev-ref HEAD
stratix/task_1797483782690_8
```

开工时基线 HEAD：`c9c43967`（`origin/master` 基线；`.nvmrc`/工具链按仓库固定 Node 23.11.1）。

---

## 1. 结论摘要

| 项 | 结论 |
| --- | --- |
| D1 收编落位 | ✅ cherry-pick `b3e8cba0` **零冲突**一次成功；12 文件 blob SHA 与 `b3e8cba0` **逐一相同**，tree SHA **完全一致** |
| D2 旧钉子同步 | ✅ `src/app/__tests__/task-post-mortem.test.ts:327` 一处断言同步（**只改断言**，零产品代码改动）；邻接「绿验尸但交付为空」用例**仍绿 ⇒ 未动** |
| D3 验收 | ✅ typecheck 0 错 / typecheck:app 0 错 / task-engine 22 套件 362 例全过 / 三层 cancel-audit 守卫 3 套件 17 例全过 / post-mortem 1 套件 18 例全过 |
| D4 报告 | ✅ 本文件 |
| 写域 | ✅ 13 个改动文件 + 本报告，**全部**在写域内；工作区零出域残留 |
| 红线 | ✅ 未切分支 / 未 push / 未开 PR / 未 merge；未新增任务相位取值；运行时不依赖 LRA 进程或 CLI |

**一句话**：上代 WIP **逐字节零差异**落位；R2 唯一红灯是**旧钉子未同步**（不是产品缺陷），
本轮把该断言对齐到「取消审计链」的新语义后，全量验收五项全绿。

---

## 2. D1 · 收编落位（逐字节一致性）

### 2.1 上代 WIP 事实（落位前先通读）

```
$ git show --stat b3e8cba0
commit b3e8cba01f65ec8e6769497f8a005a7bfafa7c47
Author: Stratix <stratix@localhost>
Date:   Thu Dec 17 12:52:57 2026 +0800

    chore(stratix): WIP task_1797480260230_14

    (cherry picked from commit f3782a1b285fc74ad52bbd16ceb4e767d4e0013c)

 docs/MISSION-GOVERNANCE.md                         |  57 ++++++++
 packages/task-engine/src/mission-machine.ts        |  39 ++++++
 .../task-engine/tests/mission-cancel-audit.test.ts |  57 ++++++++
 .../mission-cancel-audit-gap-20261217.md          | 126 +++++++++++++++++++++
 .../mcp/__tests__/mission-cancel-audit.test.ts     | 145 +++++++++++++++++++++
 .../__tests__/mission-release-port-race.test.ts    |  13 +-
 .../mcp/__tests__/mission-release-port.test.ts     |  36 +++-
 .../mcp/__tests__/requirement-gate-tools.test.ts   |   6 +-
 src/stratix-gateway/mcp/tools/mission.ts           |  27 ++++
 .../service/__tests__/mission-cancel-audit.test.ts | 109 ++++++++++++++++
 .../service/__tests__/mission-report.test.ts       |   5 +-
 src/stratix-gateway/service/mission-report.ts     |  46 ++++-
 12 files changed, 655 insertions(+), 11 deletions(-)
```

血统核对（落位前确认基线可比）：

```
$ git rev-parse b3e8cba0^
c9c4396723a6a29bfdd83454d6286b04d8ee908b
$ git rev-parse origin/master
c9c4396723a6a29bfdd83454d6286b04d8ee908b
```

⇒ WIP 的父提交与本任务基线**同一 commit**，cherry-pick 属无冲突直落。

### 2.2 落位

```
$ git cherry-pick b3e8cba0
[stratix/task_1797483782690_8 996ae98b] chore(stratix): WIP task_1797480260230_14
 Author: Stratix <stratix@localhost>
 Date:   Thu Dec 17 12:52:57 2026 +0800
 12 files changed, 655 insertions(+), 11 deletions(-)
 create mode 100644 packages/task-engine/tests/mission-cancel-audit.test.ts
 create mode 100644 reports/weak-model/mission-cancel-audit-gap-20261217.md
 create mode 100644 src/stratix-gateway/mcp/__tests__/mission-cancel-audit.test.ts
 create mode 100644 src/stratix-gateway/service/__tests__/mission-cancel-audit.test.ts
=== EXIT: 0
```

**未切分支 / 未 push / 未开 PR / 未 merge**；提交只落在本任务 worktree 的
`stratix/task_1797483782690_8` 分支上。

### 2.3 零差异校验（SPEC 指定的 `git diff b3e8cba0 --stat` + 追加 blob 级比对）

```
$ git diff b3e8cba0 --stat
=== (empty above = zero diff) ===

$ git rev-parse b3e8cba0^{tree}
18a28f3602f5c76570aed071c26472adb5002223
$ git rev-parse HEAD^{tree}
18a28f3602f5c76570aed071c26472adb5002223
=== per-file blob compare ===
SAME  docs/MISSION-GOVERNANCE.md  865cf4321004283df8ce4fc42b63ea2130e88870
SAME  packages/task-engine/src/mission-machine.ts  f0008f7234b7d208e791f3e488cb92b99542dd16
SAME  packages/task-engine/tests/mission-cancel-audit.test.ts  76fd731b38d5664d9ef0bfa65bc5c7f3e3463cde
SAME  reports/weak-model/mission-cancel-audit-gap-20261217.md  2d0d814b2525a77bb4d88710a084fcf914c19fd1
SAME  src/stratix-gateway/mcp/__tests__/mission-cancel-audit.test.ts  74ee82d16abbe91ec0fa0cbe2b38206d45372e06
SAME  src/stratix-gateway/mcp/__tests__/mission-release-port-race.test.ts  97c732f1cec80a5a7e3712e215b1ec3bc2511e14
SAME  src/stratix-gateway/mcp/__tests__/mission-release-port.test.ts  a8e3efa2860a251536b8f26bc028204d65227e12
SAME  src/stratix-gateway/mcp/__tests__/requirement-gate-tools.test.ts  64ad34d5b0a69f0d3666470d0e75ea5fd4539724
SAME  src/stratix-gateway/mcp/tools/mission.ts  218098bd0fa0930cf992ba8f58c6119e4a6466a8
SAME  src/stratix-gateway/service/__tests__/mission-cancel-audit.test.ts  9998007ae407e1f499087b6c76a0f45743114646
SAME  src/stratix-gateway/service/__tests__/mission-report.test.ts  51aa63e75b915acf6aff879ad5b02cbeb90b456f
SAME  src/stratix-gateway/service/mission-report.ts  2bec556b66f609d9e7f5d82071026f05681c56a8
```

⇒ `--stat` 空输出 **且** tree SHA 完全一致 **且** 12 个文件 blob SHA 逐一相同：
收编是**逐字节**落位，与父验结论一致。

---

## 3. D2 · 旧钉子同步（唯一改动点）

### 3.1 红灯证据（R2 唯一失败项 · 本轮开工时复现）

`src/app/__tests__/task-post-mortem.test.ts:327`（用例「崩溃 + 真门禁红 ⇒ 任务仍 failed，
编组仍 cancelled，不写改判标注」）断言 `missionNotes` 长度为 0，收编后**红**：

```
  ● D1｜task-service 的验尸门禁触发面 › 崩溃 + 真门禁红 ⇒ 任务仍 failed，编组仍 cancelled，不写改判标注

    expect(received).toHaveLength(expected)

    Expected length: 0
    Received length: 1
    Received array:  ["取消（cancelled）：来源=task-failed；原因=挂载任务 task_1 failed 连坐中止（系统自动裁决，默认标注，分类码=nonzero_exit；回报未携带人类可读原因）；任务=task_1；操作者=driver"]

      325 |     // 真门禁红 ⇒ 连坐语义不动：编组仍 cancelled。
      326 |     expect(run.missionPhase).toBe('cancelled');
    > 327 |     expect(run.missionNotes).toHaveLength(0);
          |                              ^

Test Suites: 1 failed, 1 total
Tests:       1 failed, 17 passed, 18 total
```

**性质判定**：这是**旧钉子未同步**，不是产品缺陷 —— 收编后的审计链语义本就要在
task-failed 连坐 cancel 时写默认标注（SPEC §0 第 3 条已预判）。

### 3.2 语义依据（file:line）

- `packages/task-engine/src/mission-machine.ts:321` —— `MissionCancelAuditSource` 三来源词表
  （`task-failed` / `mission-cancel` / `mission-halt`）。
- `packages/task-engine/src/mission-machine.ts:347` —— `missionCancelAuditNote()`：
  正文口径唯一真相源，落成
  `取消（cancelled）：来源=<…>；原因=<…>；任务=<taskId|->；操作者=driver`；
  缺省（或空白）原因 ⇒ 落默认来源标注，**不拒绝**。
- `src/stratix-gateway/service/mission-report.ts:432` —— failed 回报的连坐路径改走
  `cancelMissionWithAudit(deps, missionId, report)`（原为直接 `cancelMission`）。
- `src/stratix-gateway/service/mission-report.ts:471-478` —— `cancelMissionWithAudit`：
  **先记后取消**（`checkpointMission` 落检查点 ⇒ 再 `cancelMission`；次序不可颠倒，
  因为 `appendMissionCheckpoint` 对终态静默拒），来源恒为 `task-failed`，
  原因按「系统自动裁决，默认标注」口径补齐。
- `docs/MISSION-GOVERNANCE.md:378` —— 「取消审计链口径（task_1797480260230_14）」小节：
  介质选检查点、正文单一真相源、缺省原因补默认标注。

⇒ 「崩溃 + 真门禁红」这一条路径在收编后**必然**产生 1 条 `task-failed` 来源的默认标注，
旧断言 `toHaveLength(0)` 与新语义互斥 ⇒ 必须同步。

### 3.3 改动 diff（只改断言，零产品代码改动）

```
diff --git i/src/app/__tests__/task-post-mortem.test.ts w/src/app/__tests__/task-post-mortem.test.ts
index 255f85e3..a6582c40 100644
--- i/src/app/__tests__/task-post-mortem.test.ts
+++ w/src/app/__tests__/task-post-mortem.test.ts
@@ -324,7 +324,15 @@ describe('D1｜task-service 的验尸门禁触发面', () => {
     expect(run.output).not.toContain('cli_crash_but_gates_green');
     // 真门禁红 ⇒ 连坐语义不动：编组仍 cancelled。
     expect(run.missionPhase).toBe('cancelled');
-    expect(run.missionNotes).toHaveLength(0);
+    // 取消审计链（@since task_1797480260230_14）：failed 连坐 ⇒ 落一条 task-failed 来源的
+    // 默认标注（原因缺省按默认口径补、操作者恒为 driver）。
+    // 注意这条**不是**「改判标注」—— 改判标注（cli_crash_but_gates_green）仍为 0 条。
+    expect(run.missionNotes).toHaveLength(1);
+    expect(run.missionNotes[0]).toContain('来源=task-failed');
+    expect(run.missionNotes[0]).toContain('连坐中止');
+    expect(run.missionNotes[0]).toContain('默认标注');
+    expect(run.missionNotes[0]).toContain('操作者=driver');
+    expect(run.missionNotes[0]).not.toContain('cli_crash_but_gates_green');
   });
```

改法说明：

1. `toHaveLength(0)` ⇒ `toHaveLength(1)`（恰含一条；对应「恰含一条 task-failed 来源的默认标注」）。
2. 逐要素钉死正文：**来源**（`来源=task-failed`）、**原因**（`连坐中止` + `默认标注`）、
   **操作者**（`操作者=driver`）。
3. 追加一条 `not.toContain('cli_crash_but_gates_green')` —— 把用例名里
   「不写**改判标注**」这句承诺**显式钉住**：取消审计标注（1 条）与改判标注（0 条）是两件事，
   语义不同，不因新标注的存在而被稀释。

### 3.4 邻接用例核对（不动）

- 「崩溃 + 绿验尸但**交付为空** ⇒ 无标注，编组仍 cancelled」：该用例只断言
  `status` / `output` / `missionPhase`，**不断言 `missionNotes` 长度** ⇒ 收编后仍绿
  （§4 末条实测 ✓），按 SPEC「若仍绿则不动」**未改一字**。
- 「崩溃 + 没有验尸口」「非崩溃类失败（限流）」等邻接用例同样未断言标注条数 ⇒ 仍绿，未动。
- 「崩溃 + 绿验尸 + 非空交付」用例断言 `missionNotes` 长度 1 且含
  `cli_crash_but_gates_green` —— 那是**改判**路径（编组落 `awaiting_review`，不取消）⇒ 不受本次同步影响，仍绿。

### 3.5 本轮改动范围（除 D1 收编外）

```
$ git diff --stat
 src/app/__tests__/task-post-mortem.test.ts | 10 +++++++++-
 1 file changed, 9 insertions(+), 1 deletion(-)
```

⇒ **单文件、单点断言同步**；产品代码、WIP 内容、任务相位取值、运行时依赖全部零改动。

---

## 4. D3 · 验收实跑（原始输出尾部）

五条验收命令**逐条独立跑**，全部在本任务 worktree 内实跑，原始输出尾部如下。

### 4.1 `npm run typecheck` → 0 错

```
> stratix@0.1.0 typecheck
> npm run build:task-engine && tsc --noEmit

> stratix@0.1.0 build:task-engine
> npm --prefix packages/task-engine run build

> @stratix-rts/task-engine@0.1.0 build
> tsc -p tsconfig.json && tsc -p tsconfig.esm.json && node -e "require('node:fs').writeFileSync('dist/esm/package.json', '{\"type\":\"module\"}\n')" && node scripts/write-dist-manifest.mjs

[task-engine dist] 清单已写入 /home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797483782690_8/worktree/packages/task-engine/dist/build-manifest.json fingerprint=aec64f6301626c5c9ee90c3ef1438ad3e96628c56373ff25e1d026dc7173d523 files=21

（退出码 0，tsc 无任何诊断输出）
```

### 4.2 `npm run typecheck:app` → 0 错

```
> stratix@0.1.0 typecheck:app
> npm run build:task-engine && tsc -p tsconfig.app.json --noEmit

> stratix@0.1.0 build:task-engine
> npm --prefix packages/task-engine run build

> @stratix-rts/task-engine@0.1.0 build
> tsc -p tsconfig.json && tsc -p tsconfig.esm.json && node -e "require('node:fs').writeFileSync('dist/esm/package.json', '{\"type\":\"module\"}\n')" && node scripts/write-dist-manifest.mjs

[task-engine dist] 清单已写入 /home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797483782690_8/worktree/packages/task-engine/dist/build-manifest.json fingerprint=aec64f6301626c5c9ee90c3ef1438ad3e96628c56373ff25e1d026dc7173d523 files=21

（退出码 0，tsc 无任何诊断输出）
```

### 4.3 `npx jest packages/task-engine --silent` → 全过

```
PASS packages/task-engine/tests/mission-cancel-audit.test.ts
  missionCancelAuditNote（取消审计链正文 · 口径只有一份）
    ✓ 三个来源各自落对来源标记（task-failed / mission-cancel / mission-halt）
    ✓ 正文四要素齐整：来源 / 原因 / 任务 / 操作者（守卫口径：原因 + 操作者 + 相位外的时间戳）
    ✓ 缺省原因 ⇒ 默认来源标注（不拒绝 —— 入口硬拒会打死 failed 连坐自动链）
    ✓ 空白原因视同缺省（trim 后落默认标注，不留一段空白的「原因」）
    ✓ 带空白的原因被 trim（调用方手滑不进账）
    ✓ 缺省任务 id ⇒ `-`（放弃 / 叫停路径没有触发任务）
    ✓ 时间戳不进正文（检查点本体的 {at, note} 由 core 盖章，正文不重复）

PASS packages/task-engine/tests/persona-plan-first.test.ts
  personaPlanFirst（task_049：两路识别的判定函数）
    ✓ 手写路径：persona 文本含 PERSONA_PLAN_FIRST_MARKER 即判定 plan-first
    ✓ 标记出现在任意分节都认（不限定 RULES 节 —— 判定只看短语本身）
    ✓ 不含标记的 persona（无论结构多像）一律 false
    ✓ 标记词是导出常量（prompt 指令 / 判定 / 展示剥离三方共用同一个词）
    ✓ 边界：纯空白 / 空串 / CRLF 主体不误判（判定不 trim、不做结构猜测）
    ✓ 边界：超长 persona 照常认（32000 上限以内包含扫描是 O(n)，无截断旁路）

Test Suites: 22 passed, 22 total
Tests:       362 passed, 362 total
Snapshots:   0 total
Time:        4.864 s
```

### 4.4 三层 cancel-audit 守卫 → 全过

```
$ npx jest packages/task-engine/tests/mission-cancel-audit.test.ts src/stratix-gateway/mcp/__tests__/mission-cancel-audit.test.ts src/stratix-gateway/service/__tests__/mission-cancel-audit.test.ts --silent

PASS src/stratix-gateway/mcp/__tests__/mission-cancel-audit.test.ts
  取消审计链 · MCP 取消入口先检查点后取消（task_1797480260230_14）
    ✓ stratix_mission_cancel 放弃出口：取消前落审计检查点（带 reason），任务落 cancelled
    ✓ stratix_mission_cancel 缺省 reason ⇒ 默认来源标注（不拒绝 —— 放弃出口不能因为没写原因就堵死）
    ✓ stratix_mission_cancel 撤掉路径（draft → remove）不写取消审计：名册里消失、零检查点
    ✓ stratix_mission_halt 带原因：检查点与回执 audit 同一份文案，任务落 cancelled
    ✓ stratix_mission_halt 缺省原因 ⇒ 默认来源标注落检查点与回执
    ✓ 先记后取消的次序铁律：终态任务上取消被拒时不留孤账（mission_terminal 在派发前挡住）

PASS src/stratix-gateway/service/__tests__/mission-cancel-audit.test.ts
  settleMissionFromTaskReport · failed 连坐的取消审计链（task_1797480260230_14）
    ✓ 连坐取消前先留审计检查点（先记后取消：终态拒追加，次序不可颠倒）
    ✓ 例外档不进连坐也不写取消审计：workspace_unavailable 留原相位、检查点仍是补救文案
    ✓ 通道病改道（idle_timeout）不写取消审计：走改道检查点，编组落 awaiting_review
    ✓ 连坐检查点带时间戳（{at, note} 本体盖章）—— 守卫口径的时间戳落在本体上

PASS packages/task-engine/tests/mission-cancel-audit.test.ts
  missionCancelAuditNote（取消审计链正文 · 口径只有一份）
    ✓ 三个来源各自落对来源标记（task-failed / mission-cancel / mission-halt）
    ✓ 正文四要素齐整：来源 / 原因 / 任务 / 操作者（守卫口径：原因 + 操作者 + 相位外的时间戳）
    ✓ 缺省原因 ⇒ 默认来源标注（不拒绝 —— 入口硬拒会打死 failed 连坐自动链）
    ✓ 空白原因视同缺省（trim 后落默认标注，不留一段空白的「原因」）
    ✓ 带空白的原因被 trim（调用方手滑不进账）
    ✓ 缺省任务 id ⇒ `-`（放弃 / 叫停路径没有触发任务）
    ✓ 时间戳不进正文（检查点本体的 {at, note} 由 core 盖章，正文不重复）

Test Suites: 3 passed, 3 total
Tests:       17 passed, 17 total
Snapshots:   0 total
Time:        4.417 s
```

### 4.5 `npx jest src/app/__tests__/task-post-mortem.test.ts --silent` → 全过（含本轮同步的用例）

```
PASS src/app/__tests__/task-post-mortem.test.ts
  D1｜task-service 的验尸门禁触发面
    ✓ nonzero_exit + 现场保存提交非空 ⇒ 验尸跑一次；任务仍 failed；输出多一行验尸说明
    ✓ 崩溃 + 绿验尸 + 非空交付 ⇒ 任务仍 failed，编组落 awaiting_review 并留改判标注
    ✓ 崩溃 + 真门禁红 ⇒ 任务仍 failed，编组仍 cancelled，不写改判标注
    ✓ 崩溃 + 绿验尸但**交付为空** ⇒ 无标注，编组仍 cancelled
    ✓ 崩溃 + 没有验尸口 ⇒ 无标注，编组仍 cancelled（没证据不改判）
    ✓ 非崩溃类失败（限流）⇒ 压根不跑验尸，编组仍 cancelled
    ✓ 现场保存提交为空（headCommit === baseCommit）⇒ 不跑验尸；输出与「没有验尸口」时逐字相同
    ✓ 失败码 aborted + 现场保存提交非空 ⇒ 不跑验尸（只有 nonzero_exit / cli_error 跑）
    ✓ 失败码 idle_timeout + 现场保存提交非空 ⇒ 不跑验尸（只有 nonzero_exit / cli_error 跑）
    ✓ 失败码 rate_limited + 现场保存提交非空 ⇒ 不跑验尸（只有 nonzero_exit / cli_error 跑）
    ✓ settle 回带 error 的结算 ⇒ 不跑验尸（现场没保存下来，没什么可验）
    ✓ 验尸抛错 ⇒ 任务仍 failed，输出等于不含验尸行的原文（旁路不改写原失败原因）
    ✓ 成功路径（done + G2 通过）⇒ 不跑验尸
  D2｜真实 worktree 生命周期里的验尸门禁
    ✓ 落盘到 task-artifacts/<taskId>/post-mortem.json；headCommit 对齐现场保存提交；memo 幂等；不动登记项
    ✓ 同一条租约上 G2 与验尸调的是**同一个执行器**（只换 auditPath）—— 没有第二份命令执行器
    ✓ 没登记交付合同 ⇒ 验尸返回 null，执行器一次都不被调
  D3｜结果信封里的 postMortem 段
    ✓ postMortem 与审计文件一致；g2 仍是 null（验尸不许冒充 G2）；删掉审计文件后为 null
    ✓ 批量视图也带 postMortem：与单条逐字段一致（除 goalPrompt）；无审计文件的失败任务与已完成任务都是 null

Test Suites: 1 passed, 1 total
Tests:       18 passed, 18 total
Snapshots:   0 total
Time:        5.061 s, estimated 7 s
```

### 4.6 验收汇总

| 验收命令 | 结果 | 关键计数 |
| --- | --- | --- |
| `npm run typecheck` | ✅ 0 错 | 退出码 0，无诊断 |
| `npm run typecheck:app` | ✅ 0 错 | 退出码 0，无诊断 |
| `npx jest packages/task-engine --silent` | ✅ 全过 | 22 套件 / 362 例 |
| 三层 cancel-audit 守卫 | ✅ 全过 | 3 套件 / 17 例 |
| `npx jest src/app/__tests__/task-post-mortem.test.ts --silent` | ✅ 全过 | 1 套件 / 18 例 |

---

## 5. 交付清单与写域核对

改动文件（相对基线 `c9c43967`，共 13 个 + 本报告）：

| # | 文件 | 来源 | 写域 |
| --- | --- | --- | --- |
| 1 | `docs/MISSION-GOVERNANCE.md` | D1 收编 | ✅ |
| 2 | `packages/task-engine/src/mission-machine.ts` | D1 收编 | ✅ |
| 3 | `packages/task-engine/tests/mission-cancel-audit.test.ts` | D1 收编 | ✅ |
| 4 | `reports/weak-model/mission-cancel-audit-gap-20261217.md` | D1 收编 | ✅ |
| 5 | `src/stratix-gateway/mcp/__tests__/mission-cancel-audit.test.ts` | D1 收编 | ✅ |
| 6 | `src/stratix-gateway/mcp/__tests__/mission-release-port-race.test.ts` | D1 收编 | ✅ |
| 7 | `src/stratix-gateway/mcp/__tests__/mission-release-port.test.ts` | D1 收编 | ✅ |
| 8 | `src/stratix-gateway/mcp/__tests__/requirement-gate-tools.test.ts` | D1 收编 | ✅ |
| 9 | `src/stratix-gateway/mcp/tools/mission.ts` | D1 收编 | ✅ |
| 10 | `src/stratix-gateway/service/__tests__/mission-cancel-audit.test.ts` | D1 收编 | ✅ |
| 11 | `src/stratix-gateway/service/__tests__/mission-report.test.ts` | D1 收编 | ✅ |
| 12 | `src/stratix-gateway/service/mission-report.ts` | D1 收编 | ✅ |
| 13 | `src/app/__tests__/task-post-mortem.test.ts` | **D2 钉子同步** | ✅ |
| 14 | `reports/weak-model/task-r3-113-collect.md` | D4 本报告 | ✅ |

写域（`packages/task-engine/**`、`src/stratix-gateway/**`、`src/app/__tests__/`、
`docs/MISSION-GOVERNANCE.md`、`reports/weak-model/`）**全覆盖，零出域残留**：

```
$ git status --short
 M src/app/__tests__/task-post-mortem.test.ts
```

红线核对：

- ✅ 未切分支（全程 `stratix/task_1797483782690_8`）、未 push、未开 PR、未 merge。
- ✅ 未新增任务相位取值（取消审计链只落**检查点**，不动相位机取值域）。
- ✅ 运行时不依赖 LRA 进程 / CLI（本轮零运行时新增依赖）。
- ✅ 除 D1 收编 + D2 单点断言同步外**零新增改动**（改动统计见 §3.5）。

---

## 6. 遗留与父会话交接

1. **遗留**：无。R2 唯一红灯（旧钉子）已消；本轮未发现新的红灯或语义分歧。
2. **口径提醒**：取消审计标注（`来源=task-failed` 之类，1 条）与「改判标注」
   （`cli_crash_but_gates_green`，崩溃改判路径专用）是**两套语义**，回归时不要混谈；
   本轮已把两者在断言里显式分开（§3.3）。
3. **上游遗留缺口（未修，如实转述）**：`reports/weak-model/mission-cancel-audit-gap-20261217.md`
   §2.4 记录了「网关写域外的取消入口」残留缺口 —— 本轮**不修**（SPEC 明确「只改断言」），
   留待父会话裁定是否另开单。

---

*报告人：试墨（mcode 通道 worker）。mcode 收工。*

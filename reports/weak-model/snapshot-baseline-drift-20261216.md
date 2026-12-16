# 快照交付基线漂移：落基线检测 + M0 形态红灯复现守卫

- 任务：task_1797397195529_2（警觉 P0 · mission_1797389994462_1）
- 执行：观澜（受控实验执行员）
- 日期：2026-12-16
- 工作区：`/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797397195529_2/worktree`
- 分支：`stratix/task_1797397195529_2`（基点 `086e59bf`）

## 0. 一句话

G2 交付审计此前只看**基点相对差异**（`git diff --name-only baseCommit --`）；快照交付的工作树内容
一旦停在**过期基线**上，这批「整树回退集成分支增量」的路径在基点两侧都不出现 ⇒ 差异表里空空如也 ⇒
全绿放行，合并后把在途期间落地的同仓增量整段打掉。

本次把写范围审计的判定面从**一份差异**扩到**三份差异的并集**（基点相对 ∪ 工作树相对分支 HEAD ∪
交付树相对与集成分支的共同祖先），合同外落差一律判 `write_scope_violation`（既有失败码，不新增码），
并留 `baselineDrift` 证据键。

## 1. 两次事故时间线（真实提交，2026-12-16 +0800）

| 时刻 | 提交 | 事实 |
|------|------|------|
| 08:34:14 | `67950efa` | 集成分支此刻的头（M0 任务登记的 `baseCommit` = 这棵树） |
| 08:52:19 | `93e9f720` | m4new（task_1797381363436_13）的 **WIP 快照提交**（父 `67950efa`） |
| 09:02:33 | `39e0eb93` | m4new 交付合并进集成分支（父 `00664e84` + `93e9f720`）—— 池容量可见性三件 + 253 行守卫入主干 |
| 09:24:19 | `d9d0a60c` | M0（task_1797381283775_12）的 **WIP 快照提交**，父 = **`39e0eb93`**（集成分支头） |
| 09:24:20 | `5eafd164` | M0 交付合并（父 `39e0eb93` + `d9d0a60c`）⇒ 相对 `39e0eb93` **32 条路径**发生变化 |
| 10:58:10 | `1a52e42a` | master 修复提交（只读参考）：恢复 9 文件 + docs 三方补丁；提交说明记「守卫同被删导致其后全量 jest 四轮全绿（静默回退）」 |

**两次交付的共同形状**：WIP 快照提交的内容 = **过期基线的内容 + 本单自己的产物**，而它的**父提交是集成分支头**。
⇒ 合并时 git 以「集成分支头」为共同祖先 ⇒ 交付侧「相对共同祖先的改动」里含一整批**删除** ⇒ 并回即回退。

### 1.1 数字对照（M0 一例，`d9d0a60c`）

| 观察面 | 命令 | 路径数 | 里面有什么 |
|--------|------|--------|-----------|
| **旧口径**（G2 基点相对差异） | `git diff --name-only 67950efa d9d0a60c` | **17** | 全是 M0 自己的产物（`reports/perf/**` + `reports/weak-model/perf-baseline-m0-20261216.md`）⇒ **全部在合同内 ⇒ 全绿放行** |
| **新口径②**（工作树相对分支 HEAD） | `git diff --name-only 39e0eb93 d9d0a60c` | **32** | 上面 17 条 + **15 条集成分支增量被整树回退** |
| 差集 | 上两行之差 | **15** | 见下 |

被回退的 15 条（旧口径**一条都看不见**）：

```
docs/MCP-SPEC.md
reports/weak-model/pool-capacity-visibility-20261216.md
reports/weak-model/workspace-gc-20261216.md
src/app/services/task-workspace-lifecycle-node.ts
src/app/services/task-workspace-reclaim-node.ts
src/app/services/usage-reading.ts
src/app/__tests__/dispatch-pump-service.test.ts
src/core/dispatch/__tests__/pump.test.ts
src/stratix-gateway/mcp/__tests__/usage.test.ts
src/stratix-gateway/mcp/__tests__/world.test.ts
src/stratix-gateway/mcp/tools/usage.ts
src/stratix-gateway/mcp/tools/world.ts
src/stratix-gateway/service/retained-workspace-reclaim-cli.ts
src/stratix-gateway/service/retained-workspace-reclaim.ts
src/stratix-gateway/service/__tests__/retained-workspace-reclaim.test.ts
```

其中 `src/app/__tests__/dispatch-pump-service.test.ts`、`src/core/dispatch/__tests__/pump.test.ts`、
`src/stratix-gateway/mcp/__tests__/usage.test.ts`、`src/stratix-gateway/mcp/__tests__/world.test.ts`、
`src/stratix-gateway/service/__tests__/retained-workspace-reclaim.test.ts` **就是守卫文件** ——
守卫同被删 ⇒ 其后四轮全量 jest 全绿 ⇒ 静默回退直到真机验收发现新实例拒收 `groupBy=pool`。

## 2. 根因定位（源码行号）

### 2.1 盲区所在：G2 交付审计只吃一份差异

`src/app/services/task-delivery-node.ts`（本次改动前的既有形状，现仍在 `:655`）：

```ts
git(input.cwd, ['diff', '--name-only', '--no-renames', '-z', input.baseCommit, '--'], maxBuffer)
// ⇒ changes（基点相对差异）；写范围审计 auditTaskWriteScope(changes, contract) 只看它
```

`git diff <commit> --` 的语义是「**该提交 ↔ 工作树**」。事故里工作树内容 = 过期基线内容 ⇒
被回退的路径在**基点**与**工作树**两侧都不存在 ⇒ 差异表里没有它们 ⇒ 审计看不见 ⇒ 放行。

### 2.2 同源盲区：G1 交付门禁的改动清单同样只看基点

`src/app/services/delivery-gate-service.ts:473-475`：

```ts
const raw = await runGit(entry.directory, [
  '-c', 'core.quotePath=off', 'diff', '--name-only', `${entry.baseCommit}..HEAD`,
]);
```

⇒ 保护路径命中判定与 `SAC_CHANGED_FILES_FILE` 拿到的都是**基点相对**清单 ⇒ 同一批回退路径既不升风险、
也不进门禁命令的视野。派单合同点名的 `:474` 盲区即此。

### 2.3 落盘侧：整树落盘的入口

`src/app/services/task-workspace-lifecycle-node.ts:1319` 与 `:1394`：

```ts
const allowedPaths = entry.delivery?.allowedPaths ?? input.allowedPaths;   // :1319
...
await runGit(directory, ['add', '-A'], gitOptions);                        // :1394（无写范围合同时的整树入册）
```

交付合同缺位时收尾走 `git add -A`：工作树里有什么就提交什么 ⇒ 过期基线的整棵树原样落盘。

### 2.4 为什么这次不是「合并语义太宽」

`src/stratix-gateway/service/delivery-merge-node.ts:153` 的 `git merge --no-ff --no-edit <branch>` 语义正确：
共同祖先 = `39e0eb93` = 集成分支头 ⇒ 交付侧「相对共同祖先的改动」含整批删除 ⇒ 并回即回退。
**合并语义一字未改**（本单不动该文件），问题在交付侧把「过期基线的内容」当成改动提交了上去。

## 3. 修复前后对照

### 3.1 判定面：从一份差异 → 三份差异的并集

| | 修复前 | 修复后 |
|---|--------|--------|
| 判定依据 | `changes` = 基点相对差异（1 份） | `changes` ∪ **②工作树相对分支 HEAD** ∪ **③交付树相对与集成分支的共同祖先** |
| 越界判定 | `auditTaskWriteScope(changes, contract)` | `auditTaskWriteScope(并集, contract)`（`:709`） |
| 失败码 | `write_scope_violation` | `write_scope_violation`（**不新增失败码**，词汇表不动） |
| 留痕 | 无 | 审计新增 `baselineDrift` 键（仅在确有漂移证据时写，形状不变纪律） |

### 3.2 两只眼睛各自的分工（各自都有守卫用例钉住）

| 口径 | 抓什么形态 | 闸 | 用例 |
|------|-----------|----|------|
| ② 工作树相对**分支 HEAD**（`git diff HEAD --`） | 工作树停在过期基线、分支 HEAD 已被挪到集成分支头（事故原形） | 无 | `snapshot-baseline-drift.test.ts` 用例 1 / 用例 4 |
| ③ 交付树相对**共同祖先**（`git diff <mergeBase> --`） | 过期内容**已被提交**进分支历史（此时工作树 == 分支 HEAD，② 看不见） | 共同祖先必须是登记基点的后代，否则跳过（否则会把集成分支自己的历史增量误当越界） | 同上用例 2 |

② 与 ③ 互为兜底：③ 可用时它覆盖 ②（共同祖先更靠后 ⇒ 差异更大）；③ 被闸跳过时由 ② 接手。

### 3.3 不误伤（绿灯）口径

- 集成分支推进、但交付分支没被挪位（工作树 = 分支 HEAD + 合同内改动）⇒ 共同祖先 = 登记基点 ⇒
  ③ 与基点相对差异同解（不重复判），② 的落差全在合同内 ⇒ **G2 照常放行**，审计里**不出现**
  `baselineDrift` 键（用例 3）。
- 合同外改动（工作树直接改）⇒ 照旧判 `write_scope_violation`，既有判定**一字未放宽**（用例 5）。

### 3.4 落点与边界

- 判定面改在 **G2 交付审计**（`src/app/services/task-delivery-node.ts`），不在 G1 门禁
  （`delivery-gate-service.ts`）、不动交付合并语义（`delivery-merge-node.ts`）、不动
  `packages/task-engine` 的失败码词汇表与写范围纯规则。
- **为什么 G2 是决定性拦截点**：G2 审计（`lease.reviewDelivery()`）在**收尾快照落盘之前**跑
  （`src/app/services/task-service.ts`：`settleCompletedTaskWorkspace` 里先 review 再 settle）⇒
  那一刻工作树与分支 HEAD 的落差**还在**，② 看得见。落到 G1 门禁时 WIP 提交已生成、工作树 == HEAD ⇒
  ② 的落差已经消失（这也是本次不动 `delivery-gate-service.ts:474` 的理由，如实记录如上）。
- `baselineDrift` 留痕字段（`baseCommit` / `headCommit` / `integrationHead` / `mergeBase` /
  `hiddenPaths` / `mergeBasePaths` / `rolledBackPaths`）只作证据，裁决仍走既有
  `write_scope_violation`。

## 4. 守卫（非凑绿取证）

`src/app/__tests__/snapshot-baseline-drift.test.ts` —— 5 例，夹具在 `tmp/` 下建**真仓库**
（源检出 + linked worktree，拓扑同生产：集成分支头 = 源检出 HEAD，交付工作树 = linked worktree）。

| 用例 | 断言 |
|------|------|
| 1 | M0 形态 ⇒ G2 拒收（`write_scope_violation`），违例点名 `src/app/services/pool-guard.ts` 与 `src/app/__tests__/pool-guard.test.ts`；`baselineDrift.mergeBase` = 集成分支增量；**且 `audit.changes` 里确实没有那条路径**（盲区是真实事实，不是断言写歪） |
| 2 | 过期内容**已被提交**进分支历史（工作树 == 分支 HEAD）⇒ 共同祖先口径照样拒收 |
| 3 | 共同祖先口径用不上（源检出 HEAD 停在登记基点）⇒ 工作树口径照样拒收，`mergeBase` 为 null |
| 4 | 集成分支推进但交付分支未挪位 ⇒ 放行，`baselineDrift` 键**不出现** |
| 5 | 合同外改动照旧拒收（既有判定不放宽） |

**非凑绿取证**（逐项实测，不是推断）：

- 退回旧口径（`writeScopePaths = changes`）⇒ 用例 1 **红**（G2 判 `passed`，即事故形态被放行）。
- 关掉口径② ⇒ 用例 1、用例 3 **红**（共同祖先口径在用例 1 仍能拒收，但用例 3 只有②能接 ⇒ ② 不可删）。
- 关掉口径③ ⇒ 用例 1、用例 2 **红**（用例 2 里工作树 == 分支 HEAD，② 看不见 ⇒ ③ 不可删）。

## 5. 自验结果（全部实跑，命令与结论）

| 项 | 命令 | 结果 |
|----|------|------|
| 类型门禁 | `npm run typecheck` | 0 错 |
| 测试类型门禁 | `npm run typecheck:tests` | 0 错 |
| 新增守卫 | `npx jest src/app/__tests__/snapshot-baseline-drift.test.ts` | **5 passed / 0 failed**（1 套件） |
| 既有 G2 纯规则 | `npx jest packages/task-engine/tests/delivery-gates.test.ts` | 34 passed（该文件真实路径在 `packages/task-engine/tests/`，派单合同里写的 `src/app/__tests__/delivery-gates.test.ts` 不存在） |
| G2 体积守卫 | `npx jest src/app/__tests__/task-delivery-size-guard.test.ts` | 4 passed |
| 交付相关定向 | delivery-gate-service / task-delivery-node / task-delivery-scope-failure / task-post-mortem / task-delivery / task-execution-environment + 新增守卫 | 8 套件 80 例全绿 |
| 全量 jest | `npx jest --maxWorkers=4` | **841 套件 passed / 0 挂**（1 套件 skipped，19 例 skipped），13140 例过 |
| lint | `npx eslint src/app/services/task-delivery-node.ts` | 0 problem（只 lint 改动文件；`__tests__/` 在仓内 ignorePatterns 内，列入即判死） |

既有断言**零删除、零弱化**：`packages/task-engine/tests/delivery-gates.test.ts` 与
`src/app/__tests__/task-delivery-size-guard.test.ts` 未改动一字。

## 6. 改动清单（写范围）

| 文件 | 改动 |
|------|------|
| `src/app/services/task-delivery-node.ts` | 落基线检测（②③ 两只眼睛）、写范围审计面扩为三份差异并集、`baselineDrift` 留痕、`NodeTaskDeliveryOptions.logger`（可选旁路口） |
| `src/app/__tests__/snapshot-baseline-drift.test.ts` | 新增守卫（5 例） |
| `reports/weak-model/snapshot-baseline-drift-20261216.md` | 本报告 |

未 push / 未开 PR / 未 merge；未写主检出（`/home/hotjp/Work/stratix`）；交付 = 本任务 worktree 内 commit。

## 7. 遗留与如实披露

1. **G1 门禁的改动清单仍用基点相对口径**（`delivery-gate-service.ts:474`）。由于 G2 在落盘前已拒收，
   漂移交付不会走到门禁，判定链是闭合的；但作为纵深防御，门禁侧未同步加固 —— 本单未改该文件
   （写范围以派单合同为准，未越界）。若后续要补，建议按同一「三份差异并集」口径同步，并同步
   `SAC_BASE_COMMIT` 的语义，避免两处尺子漂移。
2. **③ 口径的闸**：共同祖先比登记基点更旧时（源检出落在陈旧分支上、或分支历史被改写）③ 会跳过，
   此时只靠②。覆盖不到的是「过期内容已被提交**且**共同祖先比基点更旧」这一角落形态。
3. **落盘侧未加固**：收尾快照的整树入册入口（`task-workspace-lifecycle-node.ts:1394` 的 `git add -A`）
   本单未动。它是事故的**落盘入口**（不是判定口），要根治还需在那一层加「工作树 vs 分支 HEAD 落差」
   的闸；本单按写范围只在交付判定层根治。
4. **无契约的交付通道**：交付合同缺位时 G2 审计整体不跑（`reviewDelivery` 直接返回 null），
   该通道的漂移只能靠落盘侧那道闸兜 —— 与第 3 条同源，一并留待后续单。

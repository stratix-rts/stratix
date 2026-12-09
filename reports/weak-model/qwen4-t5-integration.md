# qwen4-t5 · 多段联调集成报告

- 模型标识（Current model identity）：`newapi/qwen4-35b-a3b`
- 分支：`qwen4/t5-integration`（基线 `0325b4d2` = 派单时的 `origin/master`）
- worktree：`/home/hotjp/Work/stratix-qwen4-t5-integration`
- 运行时：`node v23.11.1`（`env PATH="$(mise where node@23.11.1)/bin:$PATH" node -v` 实测输出 `v23.11.1`）
- 报告时间：2026-12-08T13:06:25Z
- `node_modules` 为指向主检出的 symlink，全程未跑 npm install、未改 package.json。

## 0. 开工自检与基线漂移（如实记录）

- 开工自检：`git log --oneline -1` = `0325b4d2 Merge pull request #152 ...`；`git status --short` 为空；当前分支 `qwen4/t5-integration`。
- **基线漂移**：合并期间 `origin/master` 已从 `0325b4d2` 前进到 `47658ab8`（+12 commits，PR #153–#156：会话面板 / 小地图 / 审查治理等）。逐文件核对：`git log --oneline 0325b4d2..origin/master -- src/hud/screens/character-catalog.ts src/core/__tests__/character-delete-guard.test.ts src/hud/components/empty-state/empty-state.ts docs/rubric/agent_task_115_skin_system.md` 输出为空 —— 漂移**没有碰到**四条分支的任何写范围文件。
- 处置：按合同「不许 rebase、不许 merge 进 master」，集成树保持在 `0325b4d2` + 四段增量，**没有**把新 master 合进来；门禁期望值也按该口径对账。漂移事实留给父会话裁决是否需要追平。
- 四条分支头核对（与派单一致）：`10e7b3e5`(t1) / `599ebb89`(t2) / `21763c9c`(t3) / `f51a02ff`(t4)。

## 1. 四条 merge（逐条、非 octopus，全部无冲突）

每条命令的真实输出摘要（完整 stat 见各 merge 回显）：

1. `git merge --no-ff qwen4/t1-bugfix -m "merge qwen4/t1-bugfix into integration"`
   → `Merge made by the 'ort' strategy.` EXIT=0，**无冲突**。4 文件 +290/-3：`src/hud/screens/character-catalog.ts`(11 ±)、新增 `src/hud/__tests__/character-catalog-growth.test.ts`(125)、t1 自带的两份 worker 报告。
2. `git merge --no-ff qwen4/t2-tests -m "merge qwen4/t2-tests into integration"`
   → `Merge made by the 'ort' strategy.` EXIT=0，**无冲突**。2 文件 +408：新增 `src/core/__tests__/character-delete-guard.test.ts`(316)、t2 自带报告。
3. `git merge --no-ff qwen4/t3-ui -m "merge qwen4/t3-ui into integration"`
   → `Merge made by the 'ort' strategy.` EXIT=0，**无冲突**。10 文件 +273：`src/hud/components/empty-state/empty-state.ts`(+6)、新增 `src/hud/__tests__/empty-state-focus.test.ts`(50)、A/B 证据 7 件、t3 自带报告。
4. `git merge --no-ff qwen4/t4-docs -m "merge qwen4/t4-docs into integration"`
   → `Merge made by the 'ort' strategy.` EXIT=0，**无冲突**。2 文件 +113/-2：`docs/rubric/agent_task_115_skin_system.md`(5 ±)、t4 自带报告。

四条分支同基线 `0325b4d2`，如派单预期，**零冲突**。

## 2. 集成树改动面（`git diff 0325b4d2..HEAD --stat` 真实输出）

```
 docs/rubric/agent_task_115_skin_system.md          |   5 +-
 .../A-computed-style.json                          |  12 +
 .../2026-12-08/qwen4-t3-empty-state-focus/A.png    | Bin 0 -> 18256 bytes
 .../B-computed-style.json                          |  12 +
 .../2026-12-08/qwen4-t3-empty-state-focus/B.png    | Bin 0 -> 18897 bytes
 .../qwen4-t3-empty-state-focus/capture.json        |  41 +++
 .../qwen4-t3-empty-state-focus/composed.png        | Bin 0 -> 25491 bytes
 .../qwen4-t3-empty-state-focus/verdict.md          |  42 +++
 reports/weak-model/qwen4-t1-bugfix-r2.md           |  78 +++++
 reports/weak-model/qwen4-t1-bugfix.md              |  79 ++++++
 reports/weak-model/qwen4-t2-tests.md               |  92 ++++++
 reports/weak-model/qwen4-t3-ui.md                  | 110 +++++++
 reports/weak-model/qwen4-t4-docs.md                | 110 +++++++
 src/core/__tests__/character-delete-guard.test.ts  | 316 +++++++++++++++++++++
 src/hud/__tests__/character-catalog-growth.test.ts | 125 ++++++++
 src/hud/__tests__/empty-state-focus.test.ts        |  50 ++++
 src/hud/components/empty-state/empty-state.ts      |   6 +
 src/hud/screens/character-catalog.ts               |  11 +-
 18 files changed, 1084 insertions(+), 5 deletions(-)
```

对账：四段的**源码/测试/文档**改动全部在（t1 的 character-catalog.ts + 新测试、t2 的新测试、t3 的 empty-state.ts + 新测试、t4 的文档修正），且**没有任何派单之外的源码文件**。比派单描述多出的 11 个文件（`reports/weak-model/*` 4 份 + `reports/ui-ab/*` 7 件）**全部是 t1–t4 分支自身提交里携带的 worker 报告与 A/B 证据**，随分支合入，不是本次集成新增、也不在 src/ 或 docs/ 写范围内造成内容改动。

## 3. 集成树上的全量门禁（合并后真实结果）

| 命令 | 结果 |
|---|---|
| `npx tsc --noEmit` | **EXIT=0**，日志 0 字节（/tmp/qwen4_t5int_tc.log） |
| `npx tsc -p tsconfig.app.json --noEmit` | **EXIT=0**，日志 0 字节 |
| `npx tsc -p tsconfig.test.json --noEmit` | **EXIT=0**，日志 0 字节 |
| `npx jest`（第 1 遍） | **EXIT=1**：`Test Suites: 1 failed, 1 skipped, 526 passed, 527 of 528 total` / `Tests: 1 failed, 19 skipped, 8566 passed, 8586 total` |
| `npx jest`（第 2 遍，全量重跑） | **EXIT=0**：`Test Suites: 1 skipped, 527 passed, 527 of 528 total` / `Tests: 19 skipped, 8567 passed, 8586 total` |

### 3.1 第 1 遍的唯一红：定位与归因（如实报告）

- 红在哪：`src/electron/__tests__/chat-run-pid-namespace-e2e.test.ts` ›「沙箱内看到的 PID namespace inode ≠ 宿主的（隔离真的建立了）」。
- 真实报错（jest 日志原文摘录）：

  ```
  expect(received).toMatch(expected)
  Expected pattern: /^pid:\[\d+\]$/
  Received string:  ""
    > 147 |     expect(inside).toMatch(/^pid:\[\d+\]$/);
      at Object.<anonymous> (src/electron/__tests__/chat-run-pid-namespace-e2e.test.ts:147:20)
  ```

- 归因证据：
  1. `git diff 0325b4d2..HEAD --stat -- src/electron/` 输出为空 —— 该文件及整个 electron 目录在基线→集成树之间**零改动**；四段分支也没碰过它。
  2. 该用例是**真机端到端**测试（bwrap 沙箱 + 读 `/proc/self/ns/pid`），依赖宿主机瞬时状态；同套件的「bwrap 缺失 ⇒ fail closed」用例两遍都绿。
  3. 单独重跑该文件：`npx jest src/electron/__tests__/chat-run-pid-namespace-e2e.test.ts` → **EXIT=0，2/2 通过**（/tmp/qwen4_t5int_jest_single.log）。
  4. 全量第 2 遍重跑：EXIT=0，全绿（/tmp/qwen4_t5int_jest2.log，`grep -c FAIL` = 0）。
- 结论：这是宿主环境抖动导致的 flaky 红，**不是四段合并造成的回归**；未改任何用例、未 skip、未加 `--passWithNoTests`。两遍完整输出都如实保留。

### 3.2 与派单期望值的对账

派单期望：Test Suites 526 passed（of 527 total，含 1 skipped）/ Tests 8567 passed（of 8586 total，含 19 skipped），0 失败。

实际（第 2 遍全量，权威结果）：Test Suites **527 passed**（of **528** total，含 1 skipped）/ Tests **8567 passed**（of **8586** total，含 19 skipped），0 失败。

- **Tests 完全吻合**：8567 passed / 8586 total / 19 skipped，与期望逐项一致（8547 基线 + 8 + 28 + 3 + 0 = 8586 ✓）。
- **Suites 差额 +1（实际比派单期望多 1 套）**：派单期望的套数算术本身少算了一套。基线实测 525 total（524 passed + 1 skipped），四段增量 +3 套（t1/t2/t3 各 +1，t4 纯文档 +0）⇒ 应为 528 total / 527 passed + 1 skipped。派单写「526 passed of 527 total」疑似把基线 passed 数（524）与 total 数（525）混算差了 1。集成树实际值与「基线 + 四段增量」自洽，差额原因在派单期望值的算术，不在树上；未改任何数字凑对账。

## 4. 写范围与纪律

- 本次新建文件仅 `reports/weak-model/qwen4-t5-integration.md`（本报告）；未改任何 src/、docs/ 文件；未 push、未 merge 进 master、未 rebase、未 amend、未跑 npm install。
- 门禁红（第 1 遍 jest）的处理：只定位与归因，**没有**为了让它变绿改任何文件；第 2 遍全量重跑自然变绿并如实记录两遍结果。

## 5. 轮数统计（如实）

- 返修轮数：0（合并与门禁一次通过；第 1 遍 jest 的 flaky 红经归因后全量重跑变绿，属验证而非返修）
- 越界次数：0
- 人工介入次数：0
- 一次通过率：待父会话复核
- 施工中红过的验收命令：`npx jest` 第 1 遍（EXIT=1），原因与归因见 §3.1。

## 6. 结论

四条特性分支在 `qwen4/t5-integration` 上零冲突合入；集成树上三条 typecheck 全绿、全量 jest 最终全绿（8567/8586 passed，与基线+增量对账一致），四段改动叠在一起不互相打架、不回归。唯一保留事项：合并期间 `origin/master` 已前进 12 个 commit（未碰四段写范围），是否追平由父会话裁决。

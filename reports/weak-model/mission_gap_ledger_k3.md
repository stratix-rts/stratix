# mission_1796653799589_22 · K3 执行报告（R2 · OpenClaw 通道）

- 角色：验潮（openclaw）｜模型标识：`newapi/glm-5.4`
- 分支 `autopilot/mission-gap-ledger-k3-hud-r2`｜worktree `task-workspaces/task_1796686268071_7/worktree`｜基线 `origin/master` = `15dfe199`
- 基线漂移：无（开工时 HEAD = `15dfe199`，`git log origin/master..HEAD` 与 `HEAD..origin/master` 皆空；`git log --oneline -6` 里看得到 `0a643ad5 … K2 缺口账本接线`）
- 轮数：K3 第 2 轮（R1 `task_1796686069549_3` 因上游额度耗尽零改动）；本轮返修轮数 0；一次通过率：待父会话复核
- 时间（`date -u +"%Y-%m-%dT%H:%M:%SZ"` 实测）：开工 `2026-12-07T23:31:16Z`；最终验收一轮 `23:39:40Z` → `23:40:25Z`；取证结束 `23:41:29Z`；暂存完 `23:42:30Z`；提交时间以 `git log -1 --format=%cI` 为准
- 运行时：`node -v` = `v23.11.1`，`npm -v` = `10.9.2`（每条命令前置 `env PATH="$(mise where node@23.11.1)/bin:$PATH"`，未用 `mise exec --`）
- 未 push / 未开 PR / 未 merge / 未 rebase / 未 amend；未碰主检出与 `.long-run-agent`；依赖与 lockfile 未动；状态机（`src/core/mission/machine.ts`、`src/core/task/machine.ts`、`packages/task-engine`）`git diff --quiet HEAD` = 0

## 偏差（先看这里）

### D1 · `src/app/services/gap-ledger-core-bridge.ts` 比参考文件多一行空行

- 原条款：A 节「新文件（四个，逐字节复制，一个字符都不要改）」。
- 事实：四个新文件逐字节落盘（`cmp` + sha256 与参考一致）后，验收第 3 条 eslint **红**：

  ```
  /…/worktree/src/app/services/gap-ledger-core-bridge.ts
    11:1  error  There should be at least one empty line between import groups  import/order

  ✖ 1 problem (1 error, 0 warnings)
  ```

  派单写「参考代码 eslint 全绿」，与实测不符。其余 3 个新文件与 7 个补丁文件 eslint 没有报错。
- 做法：只在第 11 行（parent 组 import）之后补一个空行。`diff <参考> <落盘>` 的全部输出是 `11a12 > `（一个空行），逻辑零变化。该文件在写范围内。没有用 eslint-disable、没有改 eslint 配置、没有把文件从验收命令里摘掉。
- 两组结果：无空行 → `[3] eslint EXIT=1`；有空行 → 单跑该文件 `EXIT=0`，整套验收 `EXIT=0`（输出 0 行）。补行之后按派单顺序**整套重跑**了四条验收，下文抄的就是这一轮。
- 留给父会话裁决：坚持逐字节就撤掉这一行，但撤掉 eslint 必红；参考文件建议同步补上这一行。

### D2 · 发现一处间歇性红（未修，只报）

- `src/app/__tests__/gap-ledger-core-bridge.test.ts` 第 3 条用例「进真实账本后与 MCP 那一分得开（surface 不同 ⇒ 聚合键不同）」在本回合 7 次执行里红过 1 次：实得 `["mcp|mission.confirm|illegal_transition|", "hud|mission.confirm|dependencies-unmet|mission_id"]`，顺序与期望相反（那次是变异 M8 的运行，而 M8 只改 `driver-rejected` 的映射，不经过这条用例的路径）。随后原树连跑 12 次：12 × `Tests: 3 passed, 3 total`，0 红，没复现。
- 成因推断（**未证实**）：用例的两个输入都没给 `at`，`sanitizeGapRejection` 回落 `Date.now()`（`src/app/services/gap-ledger.ts:211`），聚合结果再经 `entries.sort`（`:320`）排序；若同计数时按时间先后，两次调用跨毫秒就会翻序。
- 最小修法（给父会话）：该用例的输入各带固定 `at`，或断言前对 key 排序。
- 未动的原因：测试文件受「逐字节」条款约束，`gap-ledger.ts` 不在写范围；最终一轮验收是绿的，不构成卡点。

## 落了什么

A 节四个新文件：

- `src/core/command-rejection.ts`（新，与参考逐字节一致）
- `src/app/services/gap-ledger-core-bridge.ts`（新，仅 D1 一行空行例外；参考 sha256 `a5113551…`，落盘 `687e803a…`）
- `src/core/__tests__/command-rejection.test.ts`（新，与参考逐字节一致）
- `src/app/__tests__/gap-ledger-core-bridge.test.ts`（新，与参考逐字节一致）

B 节补丁七文件（`git apply` 原样，未手工改）：`src/core/mission/manager.ts`、`src/core/task/manager.ts`、`src/stratix-gateway/service/stratix-service.ts`、`src/stratix-gateway/service/boot.ts`、`src/stratix-gateway/index.ts`、`docs/GAP-LEDGER.md`、`docs/MCP-SPEC.md`。`git diff --stat`：`7 files changed, 130 insertions(+), 15 deletions(-)`。

读补丁时对过：两个管理器里只有新增的 `this.reportRejection(...)` 行与 `onRejection` 选项，既有 Notice 文案行没有被改动；`docs/MCP-SPEC.md` 的 v1.19 一行加在 v1.18 上面，与文件「新在前」的排序一致。

参考目录里另有一个合同没提的 `apply-k3-edits.py`，没有使用。

## `git apply --check` 真实输出

```
$ git apply --check /home/hotjp/Work/stratix-autopilot-data/dispatch-specs/mission-gap-ledger-k3-src/k3.patch
git apply --check EXIT=0
$ git apply /home/hotjp/Work/stratix-autopilot-data/dispatch-specs/mission-gap-ledger-k3-src/k3.patch
git apply EXIT=0
```

两条命令都没有 stdout / stderr。

## 验收（最终一轮：D1 补行之后，按派单顺序）

动手前先在干净基线上跑过一遍留底：jest `27 passed / 489 tests`，typecheck ×3 = 0，eslint（5 个既有文件）= 0，`git diff --check` = 0。

| # | 命令 | 真实输出摘要 |
|---|---|---|
| 1 | `npx jest src/core/__tests__/command-rejection.test.ts src/app/__tests__/gap-ledger-core-bridge.test.ts src/core/__tests__/mission.test.ts src/core/__tests__/task.test.ts src/stratix-gateway/mcp src/architecture --runInBand` | EXIT=0；`Test Suites: 29 passed, 29 total`；`Tests: 497 passed, 497 total`；`Time: 7.231 s` |
| 2 | `npm run typecheck && npm run typecheck:app && npm run typecheck:tests` | EXIT `0 / 0 / 0`；三份日志 `error TS` 均 0 行 |
| 3 | `npx eslint --max-warnings 0 src/core/command-rejection.ts src/core/mission/manager.ts src/core/task/manager.ts src/app/services/gap-ledger-core-bridge.ts src/stratix-gateway/service/stratix-service.ts src/stratix-gateway/service/boot.ts src/stratix-gateway/index.ts` | EXIT=0；输出 0 行 |
| 4 | `git diff --check` | EXIT=0；无输出 |

施工中红过的只有第 3 条（D1），修法就是 D1 那一行空行。`git diff --check` 不查未跟踪文件，所以把 11 个改动文件暂存后另跑了 `git diff --cached --check`：EXIT=0、无输出。

## 用例抽检（变异）

九处变异，逐条「改坏 → 跑对应用例 → 还原 → `cmp`」，批次前后 sha256 一致。批次跑在 D1 补行之后的源码状态上。

- **杀死 8 处**（对应用例变红）：
  - mission 管理器：`reportRejection` 整体失效（3 failed / 5）、`finish` 丢 `targetId`（2 failed）、checkpoint 空 note 的码改错（1 failed）
  - task 管理器：`reportRejection` 整体失效（2 failed / 5）、`taskTransitionRejectionCode` 两个码对调（1 failed）、`prompt-too-long` 改码（1 failed）
  - bridge：`surface` 改成 `mcp`（2 failed / 3）、`driver-rejected` 映射改错（1 条用例红；见 D2 的那次翻序）
- **存活 1 处**：M9 —— `stratix-service.ts` 里不给 task 管理器注 `onRejection`，派单的 jest 集合 497 条仍全绿。原因：合同的用例集里没有任何一条执行组合根接线。

补证（临时探针，跑完已删、未提交、`git status` 无痕）：经 `createStratixService({ onCommandRejected })` 与 `bootStratixService({ onCommandRejected })` 各触发一次 mission / task 拒绝，两个入口都收到 `[['mission.cancel','not-found','mission_nope'], ['task.assign','not-found','ghost']]`（2 passed）。探针校准：M9 → 2 failed；`boot.ts` 不透传（M10）→ 1 failed / 1 passed。

## 未验证项

- `src/stratix-gateway/index.ts` 那一跳（`gapLedger` 提前到 service 启动前创建 + `gapLedger.record(gapRejectionOfCore(rejection))`）只过了类型检查与 eslint，没有用例真实启动 gateway 跑过。
- service → boot 两跳的接线没有落进提交里的用例，只有上面的临时探针验过一次；门禁要长期咬住这段，需要父会话决定是否把探针固化成用例。
- D2 的间歇性红未修。

## 自裁

- 合同只要求落盘、验收、写报告；按 `stratix-worker-dispatch` 加做了基线留底、变异抽检与临时探针，都是只读取证（探针文件已删）。
- 除 D1 一行空行外，没有改任何参考文件的内容。
- 提交一个 commit，message 含 `mission_1796653799589_22` 与 `K3`。

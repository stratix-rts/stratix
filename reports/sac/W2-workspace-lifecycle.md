# SAC W2 报告：工作区生命周期四态模块化 + workspace gc

- 分支 `sac/w2-workspace-lifecycle`（基线 master 头 `881a3509`，未 push / 未开 PR / 未 merge）
- 合同：`designs-2026-12-09/sac/specs/W2-workspace-lifecycle.md`（来源 PLATFORM-DESIGN §5.3）
- 日期：2026-12-11 ｜ 运行时 Node `v23.11.1`（mise，cpu-lock 串行跑门禁）
- 铁律遵守：不改 `archiveReworkWorkspace` 既有语义（R4-02 合同，行为不变断言逐条钉住）；不碰
  core/goal、core/link、core/usage、core/ledger；测试不删不 skip；只动了本 worktree。

## 0. 结论

工作区的去留收敛到单一模块：`active → archived → restored → destroyed` 四态（`destroyed` 才删盘），
落账 `<dataDir>/workspaces/state.json`（合同点名路径 + 登记处同款原子写风格）；三处接线都是
最小钩子（prepare 一处、archiveReworkWorkspace 内一处盖两个调用点、settle 删盘后一处），
既有行为语义零改动；gc 脚本处理两类孤儿（destroyed 残留 / 无记录且任务终态），带删盘防线与
账本修剪。五条门禁全绿（全量 jest 620 套 10591 条 0 失败）。

## 一、交付了什么

### 交付一：生命周期纯模块 + 落账

| 文件 | 动作 | 内容 |
|------|------|------|
| `src/core/workspace/workspace-lifecycle.ts` | 新建（54 行） | 合同签名逐字：`WorkspaceState`（四态）/ `WorkspaceRecord`（五字段）/ `transitionWorkspace(rec, to) => WorkspaceRecord \| null`；另导出 `WORKSPACE_TRANSITIONS` 迁移表（合法去向的单一事实源，测试与 gc 共用）。合法迁移恰五条：active→archived、archived→restored、restored→archived、archived→destroyed、active→destroyed；其余（含自迁移、destroyed 出口）返回 null。LAW-2 合规：零 import、零 IO |
| `src/app/services/workspace-lifecycle-ledger-node.ts` | 新建（247 行） | 落账适配：`<dataDir>/workspaces/state.json`（`{version:1, records:[...]}`，临时文件 + rename 原子写，登记处同款）。三个 no-throw 钩子（落账失败只记日志，绝不绑架既有路径——ledger-projection-service 同一纪律）：`ledgerWorkspaceClaimed`（认领 ⇒ active / 返修重开 ⇒ restored / stale 强制重开并留痕）、`ledgerWorkspaceArchived`（归档 ⇒ archived；存量无记录工作区补建 archived 初始记录进账）、`ledgerWorkspaceDestroyed`（删盘后 ⇒ destroyed；无记录 / 非法迁移如实拒绝）。每记录带 `history` 轨迹（≤10 条有界）；同进程 read-modify-write 经模块级 promise 链串行 |

### 交付二：三处接线（只挂最小钩子，不改既有行为语义）

| 时点（合同） | 既有代码位置 | 钩子 |
|------|------|------|
| 认领建 worktree ⇒ active | `task-workspace-lifecycle-node.ts` 的 `prepare`（登记条目 `updateEntry` 成功后） | `ledgerWorkspaceClaimed`。**node 内一处盖住全部三条认领路**：pull 认领（task-service `finishPullClaim` :3007）、常规派单（:4615）、evaluation（:5291）——它们都经同一个 prepare。返回 `restored` 的判定：账本里该任务上一条是 `archived` ⇒ 这次 prepare 就是返修重开（门禁/评审改写 workspace 合同后下一次认领走的正是这条） |
| 门禁/评审返修的归档 ⇒ archived | `delivery-gate-service.ts` 的 `archiveReworkWorkspace`（:358，门禁 :606 与评审 `recycleRetainedWorkspace` :539 两个调用点的共用函数） | 钩子挂**共用函数内部**（move + 登记处更新都成功后、return 之前）——一处盖两边。返回值 / 登记处写法 / 分支不动逐字未改（行为不变断言见交付四） |
| 返修重开 ⇒ restored | 同一 prepare（归档后按改写过的 workspace 合同再认领） | 由 `ledgerWorkspaceClaimed` 的 archived 判定覆盖（见上） |
| 删盘 ⇒ destroyed（账实一致） | `settle`（`worktree remove` 成功、登记条目 `recycled` 之后） | `ledgerWorkspaceDestroyed`。这是**既有删盘路径的事后记账**，不是新的删盘决策；retain=true 的保留路径不落 destroyed（保留是显式策略，gc 不碰） |

两处钩子都有双层防绑架：适配层 no-throw 纪律 + 调用点本地 try/catch —— 账本任何异常都不把
已经成功的认领 / 归档 / 回收翻成失败。

### 交付三：workspace gc

| 文件 | 内容 |
|------|------|
| `scripts/sac-workspace-gc.mjs`（407 行） | `gc [--dry-run] [--data-dir <dir>]`。扫描落账 + `<dataDir>/task-workspaces/` 磁盘实况：①账本 destroyed 但目录还在 → 删盘（--dry-run 只列）；②磁盘有工作区目录但无账本记录 且 对应任务已终态（completed/failed/cancelled，sql.js 只读开库，stratix-ledger.mjs 同款）→ 删，逐条确认日志。统计输出：两类各删几个、释放多少磁盘（逐目录 walk 求和的 du 估算，lstat 不穿透软链接）。删盘防线：账本给的路径必须「在扫描根之内 + worktree\* 形状」才允许 rm（账本损坏也删不到根外）；execution/、registry.json、保留中工作区一律不碰；任务目录名不安全整目录跳过；库缺失 / 任务不在库 → ②只列不删（无法确证终态）。附带：真跑时修剪「destroyed 且目录确已不在」的账本记录（账本有界，见偏差 6） |

### 交付四：测试（4 套 25 条 + 既有 48 条回归）

| 文件 | 覆盖 |
|------|------|
| `src/core/workspace/__tests__/workspace-lifecycle.test.ts`（4 条） | 迁移全矩阵：五条合法逐条（新记录不改入参、updatedAt 刷新、身份字段原样）+ 其余 11 种组合全 null + 迁移表与合同逐字一致 + 成环走完整返修链 |
| `src/app/__tests__/workspace-lifecycle-ledger-node.test.ts`（10 条） | 认领建账 / 返修重开 / stale 强制重开留痕 / 归档+销毁合法链 / 存量补账 / 无记录与非法迁移如实拒绝 / 坏账本 no-throw 且不静默覆盖 / 缺席=空账本、形状非法抛错 / 轨迹有界 / 原子写无残留 |
| `src/app/__tests__/workspace-lifecycle-wiring.test.ts`（5 条，真实 git worktree） | ①认领 ⇒ active（字段对准租约，登记处照旧）②归档语义照旧（返回值、登记目录挪 -r1、分支字段不动、仍 retained、归档盘上内容一个字节不动）+ 落账 archived ③返修重开 ⇒ restored（baseCommit = 上一轮收尾 HEAD，接着干）④settle 删盘 ⇒ destroyed（目录确已不在）+ retain=true 保留不落 destroyed ⑤账本缺席不影响既有路径 |
| `tests/sac-workspace-gc.test.ts`（6 条，真实进程 + 真实 sql.js 库夹具） | gc 孤儿两类实测：dry-run 只列不删；实际跑逐条确认日志 + 保留/execution 不动 + 账本修剪 + 幂等；库缺失时 ①照常删 ②只列；删盘防线（根外路径拒绝）；不安全目录名跳过；账本损坏 exit 1 不删任何东西；用法错误 exit 2 |

## 二、与 SPEC 的偏差与取舍（歧义裁决留痕）

1. **「轨迹进任务投影 trail（L1 管线，复用）」按边界做了降级**：core/ledger 是本波明令禁区
   （不碰 goal/link/usage/ledger），且读过现场后确认 L1 的 recent trail 是**从任务行自身派生**
   的（claim / pipeline / 终态 → `ledgerTaskRowFromRecord`，没有追加口；L1 报告偏差 2 明说
   「不读会话事件」）——字面加一行 workspace 迁移必须改 `src/core/ledger/ledger-projection.ts`
   （禁区，且 trail 行数上限 3 的版面会被挤占）。落地为两半：①轨迹进 W2 账本每记录的
   `history`（权威轨迹，`<时间> <from>→<to>（<因>）` 一行一次迁移）；②迁移时点的可见性**复用
   既有 L1 派生行**——返修归档/重开本来就会改任务行的 pipeline.stage（queued / err=失败摘要）、
   claim.epoch（+1），L1 trail 的 stage 行 / claim 行随之反映。字面 workspace trail 行留给有
   core/ledger 写权限的后续单。
2. **`restored` 的判定落在账本侧而不是认领侧**：prepare 不带「这是返修重开」的标记，三处
   认领路共用同一函数——在认领侧传状态就要改三条路的签名。改在落账侧读账本：该任务上一条
   记录是 `archived` ⇒ 这次 prepare 就是返修重开（`archived→restored`，合法迁移，落点换成新
   一轮的路径/分支/基点）。判据与门禁/评审的 workspace 合同改写（新分支 + 上一轮 HEAD）天然对齐。
3. **stale 记录的强制重开**：上轮 `active`（失败后保留的旧记录）或 `destroyed`（销毁后人工
   重排）上再来 prepare，都不是合同矩阵里的合法迁移——落账侧按「全新一轮」强制重开 active，
   history 留一行 `active→active（重新认领，旧记录 state=X 强制重开）`。不伪造合法迁移、也不
   静默丢历史；不这样做的话第二次认领会因账本停在旧态而永远对不上账。
4. **destroyed 是「事后记账」**：既有删盘路径（settle 且 retain=false 的 `worktree remove`）
   的语义不能改（删盘发生在 settle 是现状），钩子在删盘成功后补记 destroyed ——「destroyed
   才删盘」在账面上体现为账实一致，而不是把既有删盘挪进 W2。gc 的①类（destroyed 但目录还在）
   由此有真实材料：remove 后的残留目录、外部重建的目录。
5. **`restored→destroyed` 不在合同合法矩阵里，落账侧如实拒绝**：实测只可能出现在 retain=false
   的返修任务第二轮（但那条路门禁侧 `workspace_missing` 短路，archiveReworkWorkspace 到不了）；
   防御性拒绝 + 日志，记录停在 restored、不伪造 destroyed。目录已删的情况下该记录成为 gc 修剪
   的候选吗——不：修剪只认 destroyed，stale restored 记录留存（无害：目录不在，两类孤儿都不命中）。
6. **账本修剪（合同没点名，性能纪律要求）**：账本每 taskId 一条，随任务数线性增长；gc 真跑时
   顺手移除「destroyed 且目录确已不在」的整条记录（生命周期已走完，留着的唯一作用是让账本
   无限膨胀）。`--dry-run` 只报数不修剪。history 本身另有 ≤10 条的界。两条合起来满足
   PERFORMANCE_GUIDELINES 的「数据不无限增长」硬约束。
7. **gc②类「无记录」的口径**：目录路径不被**任何**账本记录引用（同一任务的归档变体
   `worktree-r<N>` 若不在账本上也算无记录）。「任务已终态」= `character_tasks.status ∈
   {completed, failed, cancelled}`；库不在 / 任务不在库 → 无法确证 → 只列不删（删错返修现场的
   代价远大于多列一行）。未终态不删的正例就是返修中的归档现场（任务 queued，worktree-r1 是
   下一轮的接续落点）。
8. **附带一行修复**：`delivery-gate-service.ts` 顶部预先存在的未使用 `import os`（非本片改动
   引入，git show HEAD 可证；门禁 eslint 抓到后按最小变更删除——本片已在改这个文件，留着过不了门禁）。

## 三、门禁（五条真实跑，cpu-lock 串行，Node 23.11.1）

| 门禁 | 命令 | 结果 |
|------|------|------|
| typecheck ×3 | `npm run typecheck` / `:app` / `:tests` | 全 exit 0 |
| eslint（改动 src 文件） | `eslint --cache -f json -o /tmp/w2-evidence/eslint.json` ×4 个 src 文件 | **totalErrors 0 / totalWarnings 0**（首跑抓 2 处：新接线的 import/order + 预存未使用 os，均修）；scripts/、tests/ 在 ignorePatterns，不列（内存教训） |
| 定向 jest | 新 4 套 + 既有 4 套（delivery-gate / review-service / task-workspace-lifecycle / review-dispatch-e2e）`--runInBand` | 8 suites / **73 passed** / 0 fail |
| 架构 | `npm run test:arch` | 5 suites / 31 passed |
| 全量 jest | `npx jest --maxWorkers=4` | **620 suites passed（1 skipped 存量）/ 10591 passed / 19 skipped（存量）/ 0 fail**，80s |
| 补充 | `git diff --check` | exit 0（无空白错误） |

真实机证据（只读）：对本机 live dataDir（`~/.local/share/stratix`）跑 `gc --dry-run` ——
0 条账本记录、0 个孤儿目录、exit 0（机器上还没有 task-workspaces，两类扫描的空路径分支真实走过）。

## 四、留给评审的疑点

1. **trail 字面行的归属**（偏差 1）：如果评审认为「轨迹进 trail」必须字面落地，需要给
   core/ledger 开写权限或另开单；W2 侧的账本 history 是完整轨迹，随时可以喂给投影层。
2. **账本与登记处的双账**：登记处（task-workspaces/registry.json）仍是工作区运行时唯一真相源
   （prepare/settle/恢复都读它），W2 账本是生命周期的投影账。两者字段重叠（path/branch/baseCommit）
   但职责不同：登记处管「这次执行用什么」，账本管「去留走到哪」。若后续要并账，登记处的
   state 词表（active/retained/recycled）与 W2 四态不是一一映射（retained 在 W2 里仍是 active），
   并账要先裁词表。
3. **gc 对跨任务的同名分支不感知**：②类的判据是路径 + 任务终态，不查分支是否还被别的 worktree
   引用（worktree 目录彼此独立，`git worktree` 元数据在主检出；删目录不删分支，与 settle 的
   recycle 同一口径）。

## 五、提交清单

见 git log（本报告单独提交，源码与测试在前面的语义化提交里）。

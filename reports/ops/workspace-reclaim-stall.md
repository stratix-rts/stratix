# 保留工作区回收全跳过排查：根因 + 修法（dryRun 只读）

- 任务号：task_1797585280931_29（受管家派的排查单 mission_1797584584172_35）
- 执行人：衡宇（Lv.5 · EXP 1040 · claude-code）
- 日期：2026-12-18
- 结论一句话：**回收一条都没跑，不是因为没活可干，而是「显式保留」这条保护被派单边界把「缺省保留」也当成了「人明确说了别删」，整批 465 条工作区在判据第一道就挡住了**；把这条信号复位后，同一把尺下 **424 条 / 91.07 GiB** 立刻可回收。

---

## 0. 开工现场（原样贴出）

```console
$ cd /home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797585280931_29/worktree
$ pwd && git rev-parse --abbrev-ref HEAD && git log --oneline -3
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797585280931_29/worktree
stratix/task_1797585280931_29
ad37e93f Merge branch 'stratix/task_1797584420079_22': 授权与合规清账（选型建议④，纯文档：NOTICES 草案/授权函草稿/许可台账；父验 ply2d MIT+uia Apache-2.0+NOTICE 三段 md5 与上游逐字一致；函件标注不发送待 owner 决策）
a5310a73 Merge branch 'stratix/task_1797583678528_17': 物化收编 weak-model 周报统计脚本（worker R1 idle_timeout 判死但交付完整：scripts/weak-model-weekly.mjs 1217 行+报告；父验 node --check/--help/真跑三节/--explain 抽样 task_279 对照全对）
9fc62dec docs(design): task_1797584420079_22 授权与合规清账（NOTICES 草案 + 授权函草稿 + 许可台账）

$ git rev-parse --short origin/master
ad37e93f

$ git log --oneline ad37e93f..origin/master -- src/stratix-gateway/service/
（空 —— origin/master 与本 worktree 同基线，服务面无上游增量）
```

运行环境：`env PATH="$(mise where node@23.11.1)/bin:$PATH"` 前缀每条 node/npm/npx，首条打印 `node -v` ⇒ `v23.11.1`。

---

## 1. 结论摘要

| 维度 | 结论 |
|---|---|
| 停摆现象 | 真机每 30 分钟一轮：`考察 470/472/473/475 条保留工作区；可回收 0，已回收 0，跳过 N，失败 0`（15:31 / 16:01 / 16:31 / 17:01） |
| 停摆起点 | 2026-12-13 11:15 之后创建的条目**无一被回收**；最后一次成功回收 2026-12-16 19:13（本地时区）= `2026-12-16T11:13:37.768Z` |
| 主因（占 97.3%） | `retain_explicit` —— 465/478 条 |
| 次因 | `workspace_missing` 13 条（目录早已不在盘上，登记态仍挂「保留」⇒ 永远不收敛） |
| 根因位置 | `src/app/services/task-workspace-lifecycle-node.ts:1058` 判「显式保留」的依据，与派单边界 `src/stratix-gateway/mcp/tools/task.ts:431`、`scripts/stratix-dispatch.py:2180/2467` 把**缺省**物化成 `retain:true` 的事实耦合在一起 |
| 量化 | 复位信号后同一把尺下：**可回收 424 条 / 91.07 GiB**（占 `task-workspaces` 总量 94.27 GiB 的 96.6%）；另 50 条只需登记态收敛、4 条仍在静默期内 |
| 本单动作 | 只读排查 + 三处代码加固（原因分布 / 回收前现场落盘 / 登记态收敛）+ 报告；**未对生产数据目录做任何写或删** |

---

## 2. 跳过原因分布表

### 2.1 取证方法（只读）

- 探针：`scripts/workspace-reclaim-probe.ts`（本单新增，落在 SPEC 允许的 `scripts/`）——
  **直接 import 生产判据** `sweepRetainedWorkspaces({ dryRun: true })`，不复算第二把尺；
  任务事实读口用 `node:sqlite` 的 `readOnly: true` 打开 `<dataDir>/stratix.db.sqlite` 的
  `character_tasks`（status / mission_id），编组相位读 `<dataDir>/world-snapshot.json` 的 missions。
- 复现口径：探针跑出来的分布与真机日志**逐条同形**（见 §2.2 与 §7）。

```console
$ npx tsx --tsconfig tsconfig.test.json scripts/workspace-reclaim-probe.ts --out /tmp/probe-final-honor-true.json
[probe] dry-run：考察 478；可回收 0；跳过 478；候选占用 0 GB
[probe]   retain_explicit: 465（样例 task_1797160510730_1, task_1797162483211_3, task_1797162392558_1）
[probe]   workspace_missing: 13（样例 task_1796486227491_7, task_1796488740828_22, task_1796489473246_1）
```

### 2.2 第一层：真机口径（`honorExplicitRetain` 缺省 = true，就是线上跑的那把尺）

考察 **478** 条保留工作区 → 可回收 **0**、跳过 **478**。

| # | 跳过原因 | 条数 | 占比 | 3 条样例 taskId |
|---|---|---|---|---|
| 1 | `retain_explicit` | **465** | 97.3% | `task_1797160510730_1` / `task_1797162483211_3` / `task_1797162392558_1` |
| 2 | `workspace_missing` | **13** | 2.7% | `task_1796486227491_7` / `task_1796488740828_22` / `task_1796489473246_1` |
| | 合计 | **478** | 100% | |

> 13 条 `workspace_missing` 正是 2026-12-13 之前创建、登记处里**没有** `retainExplicit` 字段的老条目
> （创建日 12-05 ×6、12-11 ×7）—— 它们没被「显式保留」挡住，而是目录早已不在盘上。

### 2.3 第二层：把「显式保留」这条保护拿掉后（`honorExplicitRetain=false`，运维口径）

考察 **478** → 可回收 **424**、跳过 **54**。

| # | 判定结果 | 条数 | 3 条样例 taskId | 备注 |
|---|---|---|---|---|
| 1 | `terminal_and_evidence_on_disk`（**可回收**） | **424** | `task_1797160510730_1` / `task_1797162483211_3` / `task_1797162392558_1` | 目录占用合计 **91.07 GiB** |
| 2 | `workspace_missing` | **50** | `task_1796486227491_7` / `task_1796488740828_22` / `task_1796489473246_1` | 目录早已不在 ⇒ 只需登记态收敛（不占盘） |
| 3 | `not_settled_yet` | **4** | `task_1797583664083_15` / `task_1797583678528_17` / `task_1797584420079_22` | 静默期 30 分钟内 ⇒ 下一轮自动纳入 |

**两层合起来的读法**：真机的 478 条里，只有 **13 条**是「真没活可干」（目录不在了），
其余 465 条全部死于同一条判据的**误伤**（把缺省当显式）。

### 2.4 磁盘与现场事实（候选集，424 条，只读 git 查询）

| 事实 | 数值 | 取证方式 |
|---|---|---|
| `task-workspaces` 总量 | **101,204,041,694 B = 94.27 GiB**（≈102 G） | `du -sb`（只读） |
| 424 条候选目录占用 | **91.07 GiB**（占总量 96.6%） | 逐条 `du -sb` 求和 |
| 分支已合并进 base | 62 / 424 | `git rev-list --count <base>..<branchTip>` == 0 |
| 分支**未**合并（成果只在分支上） | 362 / 424 | 同上 |
| 分支已不存在 | 0 / 424 | `git rev-parse --verify refs/heads/<branch>` |
| 工作区里有**未提交**改动 | **21 个工作区 / 90 个已跟踪文件** | `git diff-files --name-only`（不写 index） |
| 未跟踪文件 | 78 个 | `git ls-files --others --exclude-standard` |

> 这一行是「批量回收能不能直接删盘」的判据：21 个工作区里有 90 个已跟踪改动还没提交，
> 直接删盘就再也拿不回来 ⇒ 修法必须带「回收前落盘现场」（见 §4 修法 ③）。

---

## 3. 根因

### 3.1 一句话根因

**「显式保留 ⇒ 永不动」这条保护（既有契约 task_1797157995728_13）的语义被派单边界毁了**：
派单边界总是把「缺省保留」物化成 `retain: true` 传下去，登记处因此把「缺省保留」记成
「人明确说了别删」，回收判据读到 `retainExplicit=true` 就整批跳过。

### 3.2 证据链（file:line）

| 环节 | 位置 | 事实 |
|---|---|---|
| ① 判据（拦路的那一行） | `src/stratix-gateway/service/retained-workspace-reclaim.ts:179` | `if (facts.honorExplicitRetain && facts.retainExplicit) → skip 'retain_explicit'` |
| ② 登记处怎么算「显式」 | `src/app/services/task-workspace-lifecycle-node.ts:1058` | `const retainExplicit = input.workspace.retain === true;`（同文件 :1056 `retainRequested = input.workspace.retain ?? true`） |
| ③ 派单边界（MCP 工具） | `src/stratix-gateway/mcp/tools/task.ts:431` | `const retain = optionalBoolean(value, 'retain', true);` —— **调用方没给，也补成 true** |
| ③' 派单边界（schema） | `src/stratix-gateway/mcp/tools/task.ts:1740-1742` | `retain: { type: 'boolean', default: true }` —— 但运行期**不注入** default（`src/stratix-gateway/mcp/validation.ts:12` 明写「不注入 default，default 只是元数据」）⇒ 真正把缺省变成 true 的是 ③ 那一行 |
| ③'' 派单边界（派单脚本） | `scripts/stratix-dispatch.py:2180` / `:2467` | `--no-retain` 的缺省是 `retain=True`；`workspace = {"base_ref": …, "retain": a.retain}` —— **永远把 retain 发出去** |
| ④ 回收器接线 | `src/stratix-gateway/service/boot.ts:1431-1469` | `honorExplicitRetain` 选项**存在**（:1467） |

### 3.3 数据形态 vs 判据预期的错位（为什么是「整批」而不是零星）

- 判据 ② 的原意：「`retainExplicit` = 人明确说了别删」。
- 实际的取值空间：`workspace.retain` 在两条派单边界上**恒为 true** ⇒ `retainExplicit` 恒为 true。
- 数据佐证（登记册 1123 条实测）：
  - 478 条 retained 里，**465 条 `retainRequested=true` 且 `retainExplicit=true`（两个字段完全同值）**；
  - 另外 13 条 `retainRequested=true` 而 `retainExplicit=undefined` ⇒ **两个字段本来是能分开的**
    （不是数据模型的同义反复），465 条的同值是派单边界物化出来的；
  - 9 条 `recycled`（显式 `retain=false`）里，`retainExplicit` 为 `false` / `undefined` ⇒
    **信号在 false 方向上一直是好的**，坏的只有 true 方向；
  - 623 条 `reclaimed` 里 **`retainExplicit=true` 的有 0 条** ⇒ 这条保护实际上从未在存量上生效过。

### 3.4 时间线（停摆起点与字段引入时刻精确对上）

- `a0d4e14e`（2026-12-13）「任务工作区回收——终态回收策略 + 存量 dry-run 能力（task_1797157995728_13）」
  引入了 `retainExplicit` 字段与这条保护。
- 登记册里 `retainExplicit=true` 的 **465 条创建于 2026-12-13T11:15:11Z 之后**（分布：
  12-13 ×54、12-14 ×95、12-15 ×85、12-16 ×73、12-17 ×117、12-18 ×41；
  探针跑完之后登记册又新增了 1 条同型条目 ⇒ 本报告所有计数都是**探针时刻的快照**）；
  12-13 00:00–01:57 创建的 70 条（`retainExplicit=undefined`）在 12-15/12-16 被正常回收。
- 审计文件 `<dataDir>/workspace-reclaim-audit.jsonl`（432 行）最后一笔是
  `2026-12-16T11:13:37.768Z task_1797122902012_1 reclaim_workspace terminal_and_evidence_on_disk`
  ⇒ **自那以后 2 天零回收**，与真机四轮日志（15:31 / 16:01 / 16:31 / 17:01）完全吻合。

### 3.5 附带发现（同一机制的第二个洞）

`workspace_missing`（13 + 37 = 50 条）**永远不会收敛**：目录早已不在盘上，回收器每 30 分钟
重新考察一遍、每轮都跳过，登记处的「保留」数也永远降不下来（今天 478 条里有 50 条是这种僵尸条目）。
本单已在回收路径里补了「目录早已不在 ⇒ 登记态收敛成 reclaimed」（见 §4 修法 ③(b)）。

---

## 4. 修法

### 修法 ①（根因 · 代码）：派单边界停止把「缺省」物化成「显式保留」

- **改动点**（**不在本单落点内**，本单只给补丁建议与影响面，未改）：
  - `src/stratix-gateway/mcp/tools/task.ts:431`：`optionalBoolean(value, 'retain', true)`
    ⇒ 改成「调用方没给就不带这个键」（schema 的 `default: true` 只是元数据，运行期不注入，
    所以去掉 handler 里的补值即可；schema 那行可保留作文档）。
  - `scripts/stratix-dispatch.py:2467`：`workspace = {"base_ref": …, "retain": a.retain}`
    ⇒ 改成「仅当 `--no-retain` 显式给了才带 `retain`」（`:2180` 的 argparse 缺省改成 `None`）。
- **行为影响**（关键：收尾行为一点不变）：
  - 收尾时保留目录：`retainRequested = workspace.retain ?? true`（`task-workspace-lifecycle-node.ts:1056`）⇒ 仍为 true；
  - 回收信号：`retainExplicit = workspace.retain === true`（`:1058`）⇒ 缺省派单变成 false ⇒ **不再被拦**；
  - 真正显式说「别删」的调用方仍传 `retain:true` ⇒ 仍然永不动。
- **影响面 / 风险**：此后每一单的任务工作区在「终态 + 证据齐 + 静默期过」后会被回收 ——
  这本来就是该机制的既定口径（`:1056` 的缺省保留语义与回收机制是一对），但它改变**每一单未来任务**
  的目录去留 ⇒ 属 owner 级口径决策，需 owner 拍板后另开一单落地。
- **量化预期**：新增条目不再整批卡住。按近 6 天登记节奏（12-13..12-18 共 465 条 ≈ 78 条/天），
  稳态下「保留目录数」从今天的 478 降到与清理能力同量级（单轮上限 200 × 2 轮/小时），
  不再无界增长。

### 修法 ②（存量清扫 · 运维口径开关）：`honorExplicitRetain=false` 跑一轮真执行

- **现状：这个开关在真机上够不着。**
  - `boot.ts:1467` 有 `retainedWorkspaceReclaim.honorExplicitRetain` 选项，但组装 boot 参数的
    `src/stratix-gateway/index.ts` **从不传 `retainedWorkspaceReclaim`** ⇒ 真机恒为缺省 true
    ⇒ 开关是死代码（全仓 grep：只有 `boot.ts` 与它的测试引用）。
  - 既有的 `src/app/services/task-workspace-reclaim-cli.ts` 用的是**另一把尺**
    （`@stratix-rts/task-engine` 的 `decideWorkspaceReclaim`，`packages/task-engine/src/workspace-reclaim.ts:134`
    对 `retainExplicit` 硬拦 ⇒ `retain_requested`）⇒ 它也清不掉这 465 条。
- **量化预期（本次探针实测，dryRun，2026-12-18 17:2x，登记册 1123 条 / retained 478 条）**：

  | 项 | 数值 |
  |---|---|
  | 考察 | 478 条 |
  | **预计可回收** | **424 条 / 91.07 GiB**（占 `task-workspaces` 总量 94.27 GiB 的 96.6%） |
  | 另有「目录早已不在」 | 50 条（不占盘，只需登记态收敛） |
  | 静默期内 | 4 条（下轮自动纳入） |
  | 回收后 `task-workspaces` 预计降到 | **≈ 3.2 GiB**（94.27 − 91.07） |

- **跑之前必须满足的前提**（缺一不可）：
  1. **先发布修法 ③(a)**（回收前落盘现场）—— 21 个工作区里有 90 个已跟踪改动 + 78 个未跟踪文件，
     没有兜底就删 ⇒ 那批活直接消失；
  2. **362 条分支未合并**的条目：成果只存在于分支上（回收路径不删分支，但删掉工作区后
     「未提交的那部分」只剩兜底 diff）⇒ 建议逐条核对分支是否已并入 master；
  3. 需要一个**能带 `honorExplicitRetain=false` 跑真执行**的入口（现无）⇒ 建议在
     `src/stratix-gateway/index.ts` 把 `retainedWorkspaceReclaim` 接线进去
     （或给 app 层 CLI 加同一开关）—— 属跨单。
- **本单没有执行它**：本单是 dryRun 只读排查单，且硬边界禁止对生产数据目录做任何写/删、
  禁止 restart systemd 单元。

### 修法 ③（判据 / 证据兜底 · 代码 · **本单已实现**）

落在 `src/stratix-gateway/service/retained-workspace-reclaim.ts`（SPEC 允许的落点）：

| # | 改动 | 为什么 | 量化 |
|---|---|---|---|
| (a) | **回收前把工作区现场落盘**：复用 app 层既有原语 `captureTaskWorkspaceArtifacts`，删盘前把 `workspace.diff` / `uncommitted.diff` / `untracked.txt` / `status.txt` 写进 `task-artifacts/<taskId>/`（= 判据认的那份证据目录）；**落盘失败就不删**（fail-closed） | 「证据是回收的前提」不该只是「有个非空目录」；实测 21 个工作区 / 90 个已跟踪改动 / 78 个未跟踪文件会随删盘一起消失 | 让修法 ② 的 424 条批量回收**不丢成果** |
| (b) | **目录早已不在 ⇒ 登记态收敛**（`converge_registry` 审计行 + 账本 destroyed + 登记条目迁 `reclaimed`；dry-run 不写） | 50 条僵尸条目每 30 分钟被重复考察、登记册保留数永不降 | 收敛后「考察数」从 478 降到 428（424 可回收 + 4 静默期内），下轮起只考察真在保留的 |
| (c) | **跳过原因分布进报告与日志**（`report.skippedByReason`，日志形如 `跳过 478（retain_explicit 465 / workspace_missing 13）`） | 停摆时日志只有「跳过 N」，看不出是哪条判据拦的 —— 这正是这次要另写探针的原因 | 以后停摆**一行日志自证**，不必再复算 |

> (a) 复用 app 层原语（不另造第二把尺）：`captureTaskWorkspaceArtifacts` 落点是
> `<dataDir>/task-artifacts/<taskId>/`，与判据认的证据目录同一份
> （真机 478 条 retained 的 `artifactDirectory` 与缺省路径**全部一致**，实测 0 条不一致）。

### 修法 ④（一次性人工清扫路径 · 登记处 reconcile）

50 条 `workspace_missing` 的目录早已不在，不需要人工删盘，只需**登记态收敛** ——
修法 ③(b) 已把它做成机制自带的动作（下一轮 execute 模式自动收敛 + 写审计行），
无需额外的一次性脚本。若 owner 要求立刻收敛，也可对登记处做一次性 reconcile：
把这 50 条的 `state` 迁成 `reclaimed` 并补 `reclaimedAt`（记录保留，不删任何目录）。

---

## 5. 本单代码改动清单

| 文件 | 改动 |
|---|---|
| `src/stratix-gateway/service/retained-workspace-reclaim.ts` | ① 报告新增 `skippedByReason` + 日志给出原因分布；② 回收前落盘工作区现场（复用 `captureTaskWorkspaceArtifacts`，失败即不删）；③ 「目录早已不在」⇒ 登记态收敛（`converge_registry` 审计行 + 账本 destroyed），dry-run 不写；④ 模块头文档补三处加固的来由 |
| `src/stratix-gateway/service/__tests__/retained-workspace-reclaim.test.ts` | 新增 4 条用例：跳过原因分布（报告 + 日志）、登记态收敛（execute 收敛 + 审计行 + 二轮不再考察）、dry-run 不收敛不写审计、回收前现场落盘（`uncommitted.diff` / `untracked.txt` / `status.txt` 落盘且内容正确） |
| `scripts/workspace-reclaim-probe.ts` | 只读探针（SPEC 允许的 `scripts/` 落点）：复用真机判据跑 dryRun，出分布表 + 候选目录占用 + 候选现场事实（分支合并状态 / 未提交改动 / 未跟踪文件） |

`boot.ts` **未改**：它已经支持 `honorExplicitRetain` 选项；问题在组装 boot 参数的
`src/stratix-gateway/index.ts` 从不传这个配置块（不在本单落点内，见 §6 遗留）。

---

## 6. 遗留与需要 owner 决策的点

1. **修法 ① 的落地**（派单边界停止物化缺省）—— 影响每一单未来任务的目录去留，
   需 owner 拍板；落点在 `src/stratix-gateway/mcp/tools/task.ts` 与 `scripts/stratix-dispatch.py`
   （后者虽在本单 `scripts/` 落点内，但它改的是全局派单口径，**本单没有擅自改**）。
2. **修法 ② 的执行入口** —— `honorExplicitRetain` 开关在真机上是死代码，需要在
   `src/stratix-gateway/index.ts` 接线（或给 app 层 CLI 加同一开关）。
3. **362 条未合并分支的处置口径** —— 回收路径只删工作区、保留分支；是否顺带核对
   「分支已并入 master 再删」需要 owner 定口径。
4. **线上服务未重启**：本单不改正在运行的服务、不 restart systemd 单元 ⇒ 修法 ③ 的三处加固
   要等下次正常发布才在真机生效；在此之前真机日志仍是老格式。

---

## 7. 验证记录

### 7.1 只读取证

```console
$ npx tsx --tsconfig tsconfig.test.json scripts/workspace-reclaim-probe.ts --out /tmp/probe-final-honor-true.json
[probe] dry-run：考察 478；可回收 0；跳过 478；候选占用 0 GB
[probe]   retain_explicit: 465 …
[probe]   workspace_missing: 13 …

$ npx tsx --tsconfig tsconfig.test.json scripts/workspace-reclaim-probe.ts \
    --honor-explicit-retain false --audit --out /tmp/probe-honor-false-audit.json
[probe] dry-run：考察 478；可回收 424；跳过 54；候选占用 91.07 GB
[probe]   terminal_and_evidence_on_disk: 424 …
[probe]   workspace_missing: 50 …
[probe]   not_settled_yet: 4 …
# 候选现场事实：branchMerged 62 / branchUnmerged 362 / branchMissing 0 / dirtyWorkspaces 21 / dirtyFileTotal 90 / untrackedTotal 78
```

探针与真机日志同形（真机四轮：`考察 470/472/473/475 → 可回收 0，跳过 N`；探针：`考察 478 → 可回收 0，跳过 478`，
差额是探针跑的时刻更晚、登记册又多了几条新任务）。

```console
$ journalctl --user --since "2026-12-18 15:00" --no-pager | grep -i "workspace-reclaim"
15:31:05 [workspace-reclaim] execute：考察 470 条保留工作区；可回收 0，已回收 0，跳过 470，失败 0
16:01:05 [workspace-reclaim] execute：考察 472 条保留工作区；可回收 0，已回收 0，跳过 472，失败 0
16:31:04 [workspace-reclaim] execute：考察 473 条保留工作区；可回收 0，已回收 0，跳过 473，失败 0
17:01:05 [workspace-reclaim] execute：考察 475 条保留工作区；可回收 0，已回收 0，跳过 475，失败 0
```

### 7.2 门禁

```console
$ NODE_OPTIONS='--max-old-space-size=4096' npm run -s typecheck:app
[task-engine dist] 清单已写入 … fingerprint=aec64f6301626c5c9ee90c3ef1438ad3e96628c56373ff25e1d026dc7173d523 files=21
exit=0

$ npx eslint --max-warnings 200 src/stratix-gateway/service/retained-workspace-reclaim.ts
（0 error；测试文件按仓库 ignorePatterns 被忽略 —— 不列入 eslint 验收命令）

$ npx jest --runInBand src/stratix-gateway/service/__tests__/retained-workspace-reclaim.test.ts
Test Suites: 1 passed, 1 total
Tests:       22 passed, 22 total

$ npx jest --runInBand src/stratix-gateway/service/__tests__/boot.test.ts \
    src/app/__tests__/task-workspace-reclaim.test.ts src/app/__tests__/task-workspace-gc.test.ts \
    src/app/__tests__/task-workspace-lifecycle.test.ts \
    src/app/__tests__/workspace-lifecycle-ledger-node.test.ts src/app/__tests__/workspace-lifecycle-reclaim.test.ts
Test Suites: 6 passed, 6 total
Tests:       84 passed, 84 total

$ npx jest --maxWorkers=4        # 全量（只跑自己新加的测试会漏掉别处的陈旧钉子）
Test Suites: 1 skipped, 945 passed, 945 of 946 total
Tests:       19 skipped, 14416 passed, 14435 total
Time:        334.895 s

$ NODE_OPTIONS='--max-old-space-size=4096' npm run -s typecheck:tests
exit=0
```

### 7.3 变异抽检（三处新逻辑逐条钉住）

| 变异 | 期望 | 实测 |
|---|---|---|
| A：摘掉回收前的现场落盘（`captureTaskWorkspaceArtifacts`） | 「证据兜底」用例红 | ✕ 失败：`ENOENT … task-artifacts/task_dirty/uncommitted.diff` |
| B：关掉「目录早已不在 ⇒ 登记态收敛」 | 「登记态收敛」用例红 | ✕ 失败（dry-run 那条仍绿 ⇒ 变异只打中执行路径） |
| C：不统计跳过原因分布 | 「跳过原因分布」用例红 | ✕ 失败 |

三处变异均已还原，还原后 `retained-workspace-reclaim.test.ts` 22/22 全绿。

### 7.4 硬边界遵守

- **生产数据目录零写零删**：登记册 / 审计 / sqlite 全程只读（`node:sqlite` `readOnly: true`；
  `git diff-files` / `ls-files` / `rev-list` 均为不写 index 的只读命令）；探针只跑 `dryRun: true`
  ⇒ 未调用 `removeWorkspace`、未写登记处、未写审计行。
- **未改正在运行的服务**：未 restart 任何 systemd 单元；本单改动只在 worktree 内，需正常发布才生效。
- **未 push / 未开 PR / 未 merge**：单 commit，message 含任务号。
- **落点合规**：改动只在 `src/stratix-gateway/service/retained-workspace-reclaim.ts`、
  其 `__tests__`、`scripts/`（只读探针）、`reports/ops/`。

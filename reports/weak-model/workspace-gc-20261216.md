# 终态保留工作区生命周期回收（P3）· 交付报告

任务：task_1797379937955_10 · mission_1797319022742_111 · 观澜（minimax 池）
日期：2026-12-16

---

## 0. 开工现场

```
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797379937955_10/worktree

$ git rev-parse --abbrev-ref HEAD
stratix/task_1797379937955_10

$ git log --oneline -1
ab9048ff Merge stratix/task_1797379261474_6: 项目类型包 ViewerDef.open 四式路由（mission_1797314711975_25，观澜/minimax）…
```

实际工作目录与分支如上；全程只在此 worktree 内改动，未 push / 未开 PR / 未 merge，未写主检出
（主检出 `/home/hotjp/Work/stratix-autopilot` 只做只读 git 查询）。

---

## 1. 开工前必读的四件事（读到的结论）

1. **`src/stratix-gateway/service/task-execution.ts`**：执行环把 `rescueTaskArtifacts`（现场保存）
   注入 `createTaskService` 与 `createNodeTaskWorkspaceLifecycle`；真正决定「先留证后清理」顺序的
   地方在 `src/app/services/task-workspace-lifecycle-node.ts` 的 `settle()`——
   **先 `rescueTaskArtifacts`（写 task-artifacts/<id>/），后 `git worktree remove`**（第 1424–1433 行），
   两者之间只隔一个 `if (!rescued) throw`（现场没存下来就不许删目录）。
   ⇒ 本单的回收判据把「证据已落盘」当作**候选的前提**（不是回收的产物），铁条方向与既有实现一致。
2. **`src/app/services` 的 workspaceLifecycle**：`createNodeTaskWorkspaceLifecycle`（装配处）+
   `retain:false` 时 settle 里「保存现场后回收」那条路（`git worktree remove --force`，
   分支与登记都不删）。本单**没有改动**这条路径。
3. **`src/app/services/persistence/` 任务 DAO**：`task-record-dao.ts` 的 `loadTaskById` /
   `listTaskPage` 是任务相位的读口（`character_tasks` 表）；工作区登记的读口是
   `task-workspace-lifecycle-node.ts` 的 `readTaskWorkspaceRegistry`（`<dataDir>/task-workspaces/registry.json`）。
   回收候选判定用的正是这两处（任务相位 + 工作区登记）。
4. **既有 workspace / task-execution 测试**：先看后动，没有删、没有 skip、没有放宽
   （唯一一处断言更新见 §3 末「既有断言的改动」，是 SPEC 明确要求的行为变化，不是放宽）。

---

## 2. 形态选择：为什么是「工具」而不是「周期」，以及现状盘点

SPEC 给的是二选一（① 回收工具 / ② 周期清扫）。**本单交付的是「两者都齐」的形态**，
但真正的新增落在**候选判据**上，理由如下（先说盘点，因为它决定了本单该做什么）：

### 2.1 盘点：机制其实已经存在，且已在生产运行

开工时读代码发现，SPEC 描述的「终态后没有任何生命周期回收机制」**与仓库现状不符**：

| 已有件 | 位置 | 状态 |
|---|---|---|
| 生命周期回收（终态转换处即时） | `src/app/services/workspace-lifecycle-reclaim.ts` + `-node.ts` | 已有 |
| 阈值 GC（保留期 / 容量） | `task-workspace-lifecycle-node.ts` 的 `gcTaskWorkspaces` | 已有（无人调用） |
| **保留工作区终态回收（终态 + 证据齐 ⇒ 删目录）** | `src/stratix-gateway/service/retained-workspace-reclaim.ts` | **已有，且已接线**（`boot.ts:1122` 开机一轮 + 缺省 30 分钟一轮的周期清扫） |

真机取证（只读）：

```
$ ls /home/hotjp/Work/stratix-autopilot-data/task-workspaces | wc -l      # 892
$ du -sh /home/hotjp/Work/stratix-autopilot-data/task-workspaces         # 51G
$ wc -l /home/hotjp/Work/stratix-autopilot-data/workspace-reclaim-audit.jsonl   # 431
```

登记处（888 条）按状态：`reclaimed 622 / retained 249 / active 10 / recycled 7`。
审计文件里 431 行 `action=reclaim_workspace` ⇒ **前序单（`361dc196`，task_1797351233862_52）落地的机制
已在真机把 622 个工作区回收掉**（SPEC 背景里 827 个目录 / 107G 的存量已经掉到 892 个 / 51G）。

⇒ 因此本单**不做第二套机制**（那会与既有机制双份判据、必然漂移），而是补上 SPEC 尚未被覆盖的部分。

### 2.2 形态：① 工具（service API + CLI）是主路径，② 周期清扫已存在且继续跑

- **① 工具**：既有 `sweepRetainedWorkspaces()`（service API，`dryRun` 参数就是 SPEC 要求的 dryRun 预览口）。
  本单**补了一个运维可用的入口**：`src/stratix-gateway/service/retained-workspace-reclaim-cli.ts`
  （默认 dry-run；`--execute` 才真删；`--reclaim-explicit-retain` 是运维口径开关）。
  为什么补 CLI：既有 service API 只在进程内可达，而本单边界写明「真实清扫由父会话复核后做」——
  父会话需要一条**可预览、可复核、可执行**的命令，而不是去改 `index.ts` 的装配参数。
- **② 周期清扫**：`boot.ts` 里开机一轮 + 30 分钟一轮**已经在跑**（`createRetainedWorkspaceReclaimer`）。
  它和 ① 差在哪：② 是**定时兜底**（时机由时钟定、判据同一份），① 是**人工受控触发**（可先 dry-run 看清单）。
  两者共享同一个判据函数 `decideRetainedWorkspaceReclaim`（单一事实源），所以不会出现「工具说能删、
  周期说不能删」的漂移。本单把**周期那一路也接上了新判据**（boot 走的就是同一个 sweep 函数）⇒
  两条路同口径。

### 2.3 本单实际交付的增量（SPEC 尚未覆盖的三件）

1. **分支判据**（SPEC ① 候选定义的第四项 + 门禁 ④）：候选必须满足
   「该任务分支**已并进集成分支线** **或** **没有独有提交**」；有未合并的独有提交 ⇒ 跳过（保分支、保工作区）；
   判不出来 ⇒ 保守跳过（不猜）。**这一条在既有实现里完全没有**（既有候选只有「终态 + 证据齐」）。
2. **审计完整性**（SPEC：「逐条留审计（task id / 目录 / 释放字节 / 跳过原因）」）：
   既有审计行有 task id / 目录 / 原因，但**没有释放字节**，也**不记跳过原因**。本单补齐并加了体积轮转。
3. **运维入口**：新增 CLI（默认 dry-run）。

---

## 3. 实现与守卫测试

### 3.1 判据（纯函数，无 IO）

`src/stratix-gateway/service/retained-workspace-reclaim.ts` 的 `decideRetainedWorkspaceReclaim` 新增两个事实：

| 事实 | 含义 | 判不出来时 |
|---|---|---|
| `branchMerged` | 任务分支的最终提交（登记处 `headCommit`）**已并进集成分支线** | `null` ⇒ 保守按未合并 |
| `branchUniqueCommits` | 分支相对**它自己的创建基点**（登记处 `baseCommit`）有没有独有提交 | `null` ⇒ 保守按有独有提交 |

判定：`branchMerged === true || branchUniqueCommits === false` ⇒ 候选；否则 `skip / branch_not_merged`。

口径说明（为什么用两个事实而不是一个）：
- 「已合并」相对**集成分支线**（`origin/HEAD` → `origin/master` → `origin/main` → `master` → `main`，逐个解析，
  第一个能解析成提交的胜出）；「有无独有提交」相对**工作区自己的创建基点**（`baseCommit..head` 的提交数）。
- 若两者都相对同一个 base 量，「已合并」与「有独有提交」会退化成同一个命题，
  「工作区压根没留下提交」这种该回收的情况反而会被误杀 ⇒ 两个 base 必须分开。
- 用登记处的 `headCommit` 而不是分支名：任务分支在合并后**会被删掉**（分支名查不到，`headCommit` 还在登记处里）。

### 3.2 事实与动作（IO 侧）

- 集成分支线的事实在**仓库之间缓存**：每个源检出问一次 `git rev-parse` + 一次 `git rev-list <base>`
  （一次问询服务整批条目，IO 不随条目数线性放大）；
- 只有**过了便宜的否定闸门**（相位 / 显式保留 / 编组相位 / 静默期 / 目录形状 / 证据）的条目才去问 git；
- 独有提交用 `git rev-list --count <baseCommit>..<head>`（问不出来 = 提交不在库里 ⇒ 判不出来 ⇒ 保守跳过）；
- 释放字节复用 app 层既有的 `workspaceDirectorySize`（不跟随软链 —— `node_modules` 是软链，跟随会把主检出算进去）；
- 动作仍然只有 `git worktree remove --force`（+ 兜底 rm + prune）：**不删分支、不删登记记录、不删任务产物**。

### 3.3 审计

`<dataDir>/workspace-reclaim-audit.jsonl`：

- 回收行（`kind=reclaimed`）：task id / 目录 / 分支 / 相位 / 证据目录 / 分支判据事实 / **释放字节** / 登记状态前后；
- 跳过行（`kind=skip`）：**可行动**的原因（证据缺失 / 分支有未合并独有提交 / 在制 / 显式保留 / 编组未收口 /
  目录形状不合规 / 查不到任务）**逐条**写；纯记账类原因（目录已不在 / 单轮上限 / 静默期内）只进**汇总行**
  （`kind=summary`，带每个原因的计数）—— 否则周期清扫每 30 分钟会把同一批条目重复入账，把「回收了什么」淹掉；
- 汇总行另记本轮的扫描 / 候选 / 回收 / 失败 / 跳过数与**本轮释放字节合计**；
- 文件超过 8MB 自动轮转（只留最新两代）⇒ 逐条留审计不会把数据目录吃满；
- **dry-run 不写任何审计**（预览是只读的）。

### 3.4 守卫测试（`src/stratix-gateway/service/__tests__/retained-workspace-reclaim.test.ts`，28 条全绿）

SPEC 门禁四条，逐条对应：

| SPEC 门禁 | 用例 | 断言要点 |
|---|---|---|
| ① 终态 + 证据齐 ⇒ 列为候选并可回收 | 「终态 + 证据齐 ⇒ 回收目录…」「分支已并进集成分支线 ⇒ 回收」「分支没有独有提交 ⇒ 回收」 | 目录没了；**分支还在、登记记录还在（只迁 state）、任务产物还在**；账本记 destroyed；审计有行 |
| ② 证据缺失 ⇒ 跳过并写明原因 | 「证据目录缺失 ⇒ 跳过」「证据目录为空 ⇒ 跳过」 | `reason=evidence_missing`；目录与登记不动 |
| ③ 在制任务 ⇒ 绝不入选 | 「在制 ⇒ 跳过」「非终态 running/queued/awaiting_approval」 | `reason=task_not_terminal`；目录、登记、分支全不动；无回收审计行 |
| ④ 分支有未合并独有提交 ⇒ 跳过（保分支） | 「分支有未合并的独有提交 ⇒ 跳过：目录、分支、登记全不动，审计写明原因」 | `reason=branch_not_merged` + `branchMerged=false` + `branchUniqueCommits=true`；**目录、分支、登记三者都还在**；审计写明原因 |

另加：判据层四条（已合并 / 无独有提交 / 有未合并独有提交 / 判不出来⇒保守跳过）、
审计三条（释放字节、跳过原因、dry-run 不写审计、纯记账类只进汇总行）、
幂等、单轮上限、显式保留、编组未收口、静默期、开机接线（boot 那一轮真的把终态保留工作区收掉）。

**既有断言的改动（唯一一处，如实说明）**：
原用例「在制 ⇒ 跳过：目录、登记、分支全不动，**也没有审计行**」断言的是「跳过不写审计」。
SPEC 明确要求「跳过原因」可查 ⇒ 本单把该断言改成
「**没有回收审计行**（一个字节都没删）+ 有跳过行且写明 `task_not_terminal`」。
这是按 SPEC 改判据口径，不是删断言、不是 skip、不是放宽（原断言的意图「没删东西」由
`reclaimed=[]` + 目录/登记/分支不动三条继续钉住）。

---

## 4. 候选判定的证据链（真机，只读 dry-run）

用本单交付的 CLI 对真机数据目录跑 **dry-run**（不删、不写）：

```
$ npx tsx --tsconfig tsconfig.test.json \
    src/stratix-gateway/service/retained-workspace-reclaim-cli.ts \
    --dry-run --reclaim-explicit-retain --data-dir /home/hotjp/Work/stratix-autopilot-data
```

结果（249 条保留态工作区）：

| 判据环节 | 证据来源 | 结果 |
|---|---|---|
| 登记态 = retained | `task-workspaces/registry.json` | 249 条进入考察 |
| 任务相位 = 终态 | `character_tasks.status`（任务账本；CLI 侧读不到运行期世界态，见 §6 限制） | 249 条相位可读 |
| 证据已落盘 | `task-artifacts/<id>/` 下**有文件**（空目录不算） | 1 条 `evidence_missing` |
| 目录还在盘上 | `fs.lstat` | 22 条 `workspace_missing`（目录已不在，登记还标着 retained） |
| 静默期（收尾 30 分钟内） | 登记处 `endedAt` | 2 条 `not_settled_yet` |
| **分支判据** | 集成分支线 `origin/master` 的可达提交集 + `baseCommit..head` 提交数 | **55 条 `branch_not_merged`**（有未合并的独有提交 ⇒ 保分支保工作区）；168 条已并进集成分支线，1 条无独有提交 |
| **合计候选** | | **169 条 / 34.05 GB**（每个候选的字节数由 `workspaceDirectorySize` 实测） |

同一份清单里，被分支判据挡下的典型条目（只读抽样）：

```
task_1796486227491_7 | autopilot/task-242-null-resolver-r2 | failed | 未并进集成分支线 | 有独有提交 | skip | branch_not_merged
```

**边界遵守**：按本单边界「真实清扫不由 worker 执行（实现 + dryRun 即可，真机清扫由父会话复核后做）」，
我在真机上**只跑了 dry-run**（没有 `--execute`），没有删任何目录、没有写任何审计行、没有改登记处。

父会话复核后要真扫存量，一条命令即可（先把 dry-run 清单看一遍再换 `--execute`）：

```bash
# ① 预览（只列清单，不动手）
npx tsx --tsconfig tsconfig.test.json \
  src/stratix-gateway/service/retained-workspace-reclaim-cli.ts \
  --dry-run --reclaim-explicit-retain --data-dir /home/hotjp/Work/stratix-autopilot-data
# ② 真执行（父会话复核后）
… 同上，把 --dry-run 换成 --execute …
```

---

## 5. 形态选择的最终理由（一句话版）

选 **① 受控回收入口（service API + CLI）为主路径**，**② 周期清扫继续跑**（它已在生产运行）——
两者共用同一份判据函数，差别只在「谁来触发、什么时候触发」；
本单把 SPEC 缺的**分支判据**与**审计完整性**补进这条共用判据，
于是 ① 与 ② 同时具备 SPEC 要求的能力（终态 + 证据 + 非在制 + 分支已合并/无独有提交 ⇒ 只删 worktree 目录、
不删分支与登记记录、逐条审计含释放字节与跳过原因、dryRun 预览）。

---

## 6. 范围外发现（如实记录，未扩面）

1. **「显式保留」这个信号在当前系统里不可用 —— 这是存量卡住的真正原因**（不是判据问题）：
   - `src/stratix-gateway/mcp/tools/task.ts:371`：`optionalBoolean(value, 'retain', true)`
     —— 派单边界把**缺省值物化成了显式 true**，于是登记处 `retainExplicit = (retain === true)`
     （`task-workspace-lifecycle-node.ts:1093`）对**每一单**都成立；
   - `scripts/stratix-dispatch.py:1330`：`workspace = {"baseRef": a.base_ref, "retain": a.retain}`，
     `--no-retain` 缺省即 true ⇒ 派单脚本同样**总是显式传 true**；
   - 时间线证据（登记处按创建时间）：`retainExplicit=true` 的 236 条**全部**创建于 2026-12-13 之后
     （`retainExplicit` 字段正是 12-13 的 `a0d4e14e` 引入的）；12-13 之前的 652 条没有该字段、被正常回收。
   - 结果：真机 dry-run（**尊重显式保留**的缺省口径）下候选数为 **0** —— 249 条里 235 条卡在
     `retain_explicit`；加 `--reclaim-explicit-retain` 才有 169 条候选 / 34 GB。
   - **我没有改这一条**：它会改变「每一单未来任务的目录在终态后是否被删」的策略，
     且要动另一组件（MCP 派单契约 + 派单脚本）与其既有断言 —— 属于另一单的口径决策，不是本单能顺手改的。
     运维口径开关两边都留着（引擎内 `retainedWorkspaceReclaim.honorExplicitRetain`；CLI `--reclaim-explicit-retain`），
     父会话复核后用上面那条命令即可执行存量清扫。
2. **22 条「目录已不在、登记还标着 retained」的僵尸条目**（249 条保留态里占 22）：每轮都被重新考察
   （占扫描量、每轮进汇总计数）。真化办法是把它们迁成 `reclaimed`（目录确实已经不在），
   属于登记处数据订正，未在本单动。
3. **CLI 侧拿不到编组相位**（编组相位只活在运行期世界态里，命令行侧没有落盘来源）：
   CLI 按「查不到编组相位 ⇒ 不拿它当拦路虎」的口径走；**引擎内那一轮更严**（运行期世界态 ∪ 任务账本两侧并集）。
   服务在跑时以引擎内那一轮为准；CLI 是给「服务没跑、要做一次性存量清扫」用的。
4. **真机工作区体积实测 51G / 892 个目录**（SPEC 背景里的 107G / 827 个目录是 12-15 的数）；
   已回收 622 个 ⇒ 机制确实在起作用。

---

## 7. 自报：模型与通道

- **实际使用的模型**：MiniMax-M3.1-Flash（会话 `ANTHROPIC_MODEL` 口径；本次由 Stratix 的 **minimax 池** 派单，
  角色「观澜」）。
- **通道**：Stratix 派单通道（`claude-code` 兼容 Harness / minimax 池），单会话完成，未切换模型、未调用外部服务。

---

## 8. steer 指令

**全程没有收到过 steer 指令**（本会话只有开场的派单正文与随附的环境快照；
没有追加指令、没有 steer 消息、没有中途改口径）。本报告与交付物按原始派单口径完成。

---

## 9. 门禁实测

| 门禁 | 命令 | 结果 |
|---|---|---|
| 类型 | `npm run typecheck` | **0 错** |
| 类型（测试侧） | `npm run typecheck:tests` | **0 错** |
| Lint | `npx eslint --cache --max-warnings 200 src`（改动文件） | **0 问题**（全量 src 有 31 个**既有**报错，全在我未触碰的文件里：`world/*`、`mcp/*`、`main-entry.ts`、`task-service.ts` 等 —— 非本单引入） |
| 单测（全量） | `npx jest --silent --maxWorkers=4 --testPathIgnorePatterns "/node_modules/" "/dist/" "/tests/texture-management/" "mcp/__tests__/character-edit" "sandbox-whitelist"` | **833 套件全过 / 13043 用例过 / 0 挂**（1 套件 + 19 用例按仓内既有配置 skip） |

改动文件（4 个新增/修改 + 1 个新增）：

```
M src/app/services/task-workspace-lifecycle-node.ts        （导出 workspaceDirectorySize：不另造第二把「量体积」的尺）
M src/app/services/task-workspace-reclaim-node.ts           （导出 runGit：git 调用只有一份实现）
M src/stratix-gateway/service/retained-workspace-reclaim.ts （分支判据 + 审计完整性）
M src/stratix-gateway/service/__tests__/retained-workspace-reclaim.test.ts （守卫测试 28 条）
A src/stratix-gateway/service/retained-workspace-reclaim-cli.ts （受控回收入口 + dryRun 预览口）
```

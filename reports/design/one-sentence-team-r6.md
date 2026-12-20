# 一句话建队 R6 返修 —— R5 现场复活（EOF 白空间 + 验收补齐）· 设计说明（task_1797781905615_36 · 2026-12-20）

> 上一轮：R5 片一续作 `task_1797776859958_18` 交付被 G2 判 **verification_failed**，
> **唯一红点**是 `reports/design/one-sentence-team-r5.md:211 "new blank line at EOF"`
> （`git diff --check origin/master..HEAD` exit=2）—— 内容本身有效，属**白空间级死因**。
> 本轮 = **把那颗白空间钉子拔掉 + 把 R5 验收清单逐条核到绿**，不是重做 R5。

---

## 0. 开工时的位置与分支

```
$ pwd && git rev-parse --abbrev-ref HEAD
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797781905615_36/worktree
stratix/task_1797781905615_36
```

基线 = `origin/master` = `a1ec66ef`（拆仓收尾那一笔）。
R5 现场分支 = `stratix/task_1797776859958_18` @ `451f6e55`（**仍在**，工作区亦在）。

---

## 1. 现场核对：R5 到底留下了什么

```
$ git log --oneline -3 stratix/task_1797776859958_18
451f6e55 docs(reports): 一句话建队 R5 片一续作的真机证据与取舍补记（task_1797776859958_18）
a8618b3e fix(mcp): 一句话建队补漂移守卫 + 如实写明幂等台账的进程内边界（task_1797776859958_18）
5d706f3c chore(stratix): WIP task_1797772802273_4
```

R5 的三笔提交**形态完好**：服务端建队命令（`src/stratix-gateway/mcp/tools/team.ts`，1060 行）、
漂移守卫（`src/stratix-gateway/mcp/__tests__/team-build.test.ts`）、真机证据（两个
`reports/live/2026-12-20-team-wizard-r5*` 目录）、设计说明（`reports/design/one-sentence-team-r5.md`）。
**唯一红点是文件尾多了一个空行** —— 交付内容一个字不用重做。

---

## 2. 继承方式：cherry-pick（不重做）

R5 分支与本单分支是**兄弟**（共同祖先 `f269417a`），而 `origin/master` 在此期间推进到了
`a1ec66ef`（拆仓收尾：`src/{electron,hud,world}` 物理出树到 `stratix-world` 仓）。
⇒ **不能直接合分支**（会把 R5 的旧基线拖回来），只能**按序 cherry-pick 三笔**：

```
$ git cherry-pick 5d706f3c a8618b3e 451f6e55     # 无冲突，三笔全过
0d0a305d chore(stratix): WIP task_1797772802273_4
edfa10ee fix(mcp): 一句话建队补漂移守卫 + 如实写明幂等台账的进程内边界
afadc007 docs(reports): 一句话建队 R5 片一续作的真机证据与取舍补记
```

**零冲突**是预期内的：R5 的写面全在 `src/stratix-gateway/**` / `docs/**` / `reports/**`，
与拆仓那笔（只动 `src/{electron,hud,world}` 与 `scripts/repo-split/**`）**没有交集**。

---

## 3. 修了什么

### 3.1 死因一：EOF 多余空行（R5 唯一的红点）

```
$ git diff --check origin/master..HEAD        # 修之前
reports/design/one-sentence-team-r5.md:211: new blank line at EOF.
EXIT=2
```

文件尾部是 `\n\n`（内容行 + 一个空行）。**最小改动**：`perl -0pi -e 's/\n+\z/\n/'`，
正文一字未动，文件从 211 行变 210 行。修完：

```
$ git diff --check origin/master..HEAD
EXIT=0        # 零输出
```

### 3.2 死因二：验收清单第 3 条里的**存量红**（R5 遗留，本轮按根因修）

R6 的验收清单第 3 条是 `npx jest src/stratix-gateway/mcp src/app/services/persistence --silent`，
**要求 0 失败**。接手后第一次跑，101 个 suite 里 **2 个红了**：

```
● 派单前 .gitignore 冲突警告（非阻断） › 没有冲突：回执不带该键（零命中时形状不变）
  expect(received).toBeUndefined()
  Received: {"findings": [{"kind": "entry_ignored", "path": "src/electron/main.ts",
             "rule_pattern": "/src/electron/", "rule_source": ".gitignore:149"}], "status": "warned", ...}
  at src/stratix-gateway/mcp/__tests__/task-precheck-shell-gitignore.test.ts:218:37
```

**先判归属再动手**：这两个用例文件我**一个字没碰**，`.gitignore` 我也**一个字没碰**；
`.gitignore:149 /src/electron/` 是拆仓收尾那笔 `a1ec66ef` 引进的。在**基线检出**上实跑坐实：

```
$ git worktree add --detach /tmp/r6-baseline origin/master
$ cd /tmp/r6-baseline && npx jest src/stratix-gateway/mcp/__tests__/task-deliverable-gitignore-preflight.test.ts \
      src/stratix-gateway/mcp/__tests__/task-precheck-shell-gitignore.test.ts --silent
Test Suites: 2 failed, 2 total        ← 同样的两个用例、同样的行号
Tests:       2 failed, 9 passed, 11 total
```

⇒ **存量红，非本单引入**。但它**卡在本单的验收清单上**，且 R5 已经因为一颗白空间钉子死过一次 ——
本轮不把它带进交付，**按根因修**。

#### 根因（不是测试写错了，是清单写错了）

一条链，三处（逐字行号来自 `grep -n`）：

| # | 位置 | 事实 |
|---|---|---|
| ① | `.gitignore:149` | `/src/electron/` —— 拆仓后 `src/electron/**` 已物理迁到 `stratix-world` 仓，主仓不再跟踪它，且整目录豁免（防 dev 回退物化副本被 WIP 快照收进提交） |
| ② | `packages/task-engine/src/wiring-scope.ts:14`（修前） | 缺省写域清单 `DEFAULT_WIRING_SCOPE_PATHS` **仍点名** `src/electron/main.ts` |
| ③ | `src/stratix-gateway/mcp/tools/task.ts:627` → `:1608` → `:2221` | 派单时把缺省条目并进生效 `allowedPaths`（:627）→ 受理面拿生效清单跑 `findGitignoreConflicts`（:2221，判据是 `git check-ignore -v`，:1608）⇒ 每一次派单都被判成 `entry_ignored` |

⇒ **每一次派单**的回执都恒带一条**与派单方无关**的假冲突警告。那条警告的存在意义是让**真风险**看得见
（事故 `task_1797561107765_5`：交付落点落在整目录忽略内 ⇒ worker 写完无法提交 ⇒ 任务 idle 判死、
连坐编组取消）；**天天误报 ⇒ 警告等于没有**。

#### 修法：单一事实源，不打补丁

- **改** `packages/task-engine/src/wiring-scope.ts`：清单去掉 `src/electron/main.ts`（九条 → 八条）；
  `src/core/dispatch/delivery-contract.ts` 是**原样再导出**，语义不动、**src/core 一个字没改**；
- **不改**预检逻辑（`findGitignoreConflicts` 一字未动）—— 它对**真**风险的判定照旧；
- **不改** `src/hud/**`、`src/electron/**`（合同禁区）、`package.json`、`vendor/**`、`src/core/**`；
- **对端**（`stratix-world` 仓）自己那份 `packages/task-engine/src/wiring-scope.ts` **仍保留这条** ——
  那边它是被跟踪的真文件；两仓各管各的接线面。

#### 防回归守卫（新增）

`src/stratix-gateway/service/__tests__/default-wiring-scope-owned-files.test.ts`（3 例）钉死
「**缺省写域只列本仓 git 跟踪、且不被本仓 .gitignore 忽略的文件**」：

1. 每条都被本仓 `git ls-files --error-unmatch` 认（不在本仓的文件不授权）；
2. 每条都不被 `git check-ignore` 判成忽略（被忽略 ⇒ worker 写完无法入 git）；
3. 拆仓遗留的那条已不在清单里。

**漂移试验**（证明守卫会红，不是空话）：把 `'src/electron/main.ts'` 加回清单 ⇒ **3 例全红**，
改回 ⇒ 全绿。

#### 文档同步（口径不留陈话）

- `docs/MCP-SPEC.md`：§2.2「组合根接线缺省写域」的分组描述去掉「Electron 组合根」；
  §5 版本表加 **v1.88** 一行（行为变更一处：收窄；工具面零变更）。
- `docs/MISSION-GOVERNANCE.md`：「九个」→「八个」，并写明八条的原因。

---

## 4. R5 证据怎么复用（逐条核对，不重跑）

派单要求「R5 已有真机证据核对完整性即可，缺的项补跑补录」。本轮**没有重跑真机**（真机证据的
价值在于它是**原件**；重跑只会得到新的原件，不是核对）。逐条核对结果如下（全部来自
`reports/live/2026-12-20-team-wizard-r5-cont/` 的回执原件）：

| 验收项 | 核对方式 | 结果 |
|---|---|---|
| MCP 注册表露出新工具 | `tools-list-raw.json`：`tools.length = 77`；`stratix_team_create` 在册且唯一 | ✅ 77 件、末位 |
| 同上（排序位口径） | 源码 `team.ts:967` `order: 36`；`buildToolRegistry(...).listTools()` 实跑：位次 77 / `ToolSpec.order = 36` / `domain = team` | ✅ README 的「末位（排序位 36）」**准确**（36 是排序位、不是下标） |
| 生成队出现在注册表 | `registry-after.json`：`totals = {agents:13, characters:7, units:7}`；角色名七条 = 老周 + 两条队各 3 名 | ✅ |
| 生成队出现在**看板数据** | `board-world-snapshot.json`：`totals = {units:7, missions:2, tasks:0, characters:7}`；两条编组任务 `phase=running` | ✅（看板任务接口 `board-tasks.json` 为空是**对的**：看板装的是任务卡，本轮只立了编组任务） |
| 护栏默认值落世界态且**可读回** | `team-guardrails-readback-trio.json`：`wipLimit=2`、验收命令 **5** 条（typecheck / typecheck:app / typecheck:tests / eslint-changed / jest-arch）、`allowedPaths=[]`（**刻意空**）、禁改路径 **5** 条 | ✅ |
| 重启后仍读得到 | `team-guardrails-readback-after-restart.json` 与重启前合同**逐字一致**（实测比对 `true`） | ✅ R5 已把它从「推断」做成「实测」 |
| 三方对账 | `contract-parity.json`：`wip_limit_equal` / `verification_commands_equal` / `allowed_paths_equal` / `forbidden_paths_equal` **全 true** | ✅ 计划面 = 读回 = 重启后读回 |
| 生成角色可接**真实**任务走通全链 | `task-assign.json` / `task-status.json` / `task-result.json`：真 `cat r5-cont.txt` ⇒ `exitCode=0`、`stdout="hi-cont"`、`writeScope.status=passed`、`g2.status=passed` | ✅（真 CLI 跑的真任务，无演示数据） |
| 负路径 | `reject-ambiguous.json`：歧义句 ⇒ `invalid_arguments`（不替用户选建队方式） | ✅ |
| 幂等边界如实写明 | `idempotent-replay.json` + `registry-final.json`：重启后同键**再建一队**（名册 7→10）⇒ 工具描述与入参说明已如实写明「台账在进程内」 | ✅ 取舍与代价见 R5 设计说明 §7.3 |

**核对结论**：R5 的真机证据**完整、无缺口、无伪造痕迹** ⇒ 本轮**不需要补跑补录**。
唯一发现的「不精确」是 README 里「排序位 36」的**语义容易被误读成下标**，但它与源码
（`team.ts:967 order: 36`）**一致**，不是错误 ⇒ 不订正。

---

## 5. 取舍表（本轮舍了什么）

| 取舍 | 选择 | 为什么 |
|---|---|---|
| R5 内容 | **cherry-pick 三笔**，不重做 | R5 的实现与证据有效，重做只会浪费一轮并丢掉真机原件 |
| R5 分支合并 | **不 merge**，按序 cherry-pick | R5 与本单是兄弟分支；merge 会把旧基线 `f269417a` 拖回，撞上拆仓那笔 |
| EOF 空行 | 只删那一个空行，正文一字未动 | 死因是白空间级；改正文会把「有效内容」也拖进争议 |
| 存量红的归属 | **判为存量红**（基线实跑坐实），但**按根因修** | 归属要如实（不是本单引入）；但它卡在本单验收清单上，不能带进交付 |
| 存量红的修法 | 改**缺省写域清单**（单一事实源）+ 加守卫 | 预检逻辑是对的（它对真风险判得准）；错的是清单点名了本仓**不拥有**的文件 |
| 预检逻辑 | **一字未动** | 打补丁（让预检忽略某条路径）会把真风险一起放过 ⇒ 是把警告彻底关掉，不是降噪 |
| 对端仓 | World 仓那份清单**不动** | 那边 `src/electron/main.ts` 是被跟踪的真文件；两仓各管各的接线面 |
| 真机重跑 | **不重跑** | 核对的是「原件是否完整」；重跑产出的是新原件，不是核对 |
| `src/core/**` | **一字未改** | 合同红线；core 侧是原样再导出，不需要动 |

---

## 6. 已知缺口（如实清单）

1. **看板截图仍未重取**：R4 的取证页沿用；本轮补的仍是**看板数据面原件**（数据层可复核），不是截图
   （截图属 UI，R5 已划走片二）。
2. **多副本没覆盖**：真机走查只在默认沙盒 `wsp_sandbox` 一个项目里做过（R5 起的，仍成立）。
3. **跨重启幂等仍未做**：台账是**进程内**的；落点与代价见 R5 设计说明 §7.3（留给后续切片）。
4. **本轮未跑真机**：本轮是返修（白空间 + 验收），不新增功能面 ⇒ 真机证据沿用 R5 原件并逐条核对。

---

## 7. 验证（实测输出见 `reports/weak-model/task_1797781905615_36.md`）

| # | 命令 | 结果 |
|---|---|---|
| 1 | `npm run typecheck` | EXIT=0 |
| 2 | `npm run typecheck:tests` | EXIT=0 |
| 3 | `npx jest src/stratix-gateway/mcp src/app/services/persistence --silent` | **101 suites / 1640 tests / 0 失败**，EXIT=0 |
| 4 | `git diff --check origin/master..HEAD` | **零输出**，EXIT=0（R5 死因转绿） |

> **环境注记（如实）**：拆仓后主仓不再跟踪 `src/{electron,hud,world}`，类型门禁的
> `pretypecheck`（`scripts/sync-dev-fallback.mjs`）需要一份 World 仓副本才能编译 ⇒ 本轮
> 以 `STRATIX_WORLD_PATH=/home/hotjp/Work/stratix-world`（该仓 @ `05f11ded`，与主仓 gitlink 同 commit）
> 显式指路。物化出的 286 份副本是**未跟踪且已被 .gitignore 豁免**的 dev 产物（`.gitignore:149` 一带），
> 不进任何提交。

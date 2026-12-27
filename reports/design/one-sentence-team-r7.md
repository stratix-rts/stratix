# 一句话建队 R7 返修 —— 复活 R5/R6 交付（剔接线域）+ 真机链补全 · 设计说明

> 任务：`task_1797784933863_51`（R7 返修）
> 分支：`stratix/task_1797784933863_51`（起自 `origin/master` = `fa00ec56`）
> 上一轮：R6（`task_1797781905615_36`，分支 @ `86b4cb7f`，基 `a1ec66ef`）—— **复活成功，但因私改接线域判 `write_scope_violation` 死**。
> 本轮 = **把 R6 的成果原样搬过来、把接线域整块剔出去、再把真机链在交付件上补跑一遍**。

---

## 0. 开工时的位置与分支（照任务要求贴原始输出）

```
$ cd /home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797784933863_51/worktree
$ pwd && git rev-parse --abbrev-ref HEAD
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797784933863_51/worktree
stratix/task_1797784933863_51
$ git log --oneline -3
fa00ec56 Merge stratix/task_1797779083254_29: 拒收路径 R2 proxyReject 管道收割
6d8832c7 Merge stratix/task_1797781201079_33: 波1 langchain 退役第一步 R2 收割
1ad1749c chore(stratix): WIP task_1797779083254_29
$ git status --short
（空 · 工作区干净）
```

基线 = `origin/master` = `fa00ec56` = 本机 `master`（两者同一提交）。**未 push、未开 PR、未 merge。**

---

## 1. 继承方式：cherry-pick（R6 分支的**整段**）

### 1.1 为什么不是「只 cherry-pick `86b4cb7f`」

派单写的是 `git cherry-pick 86b4cb7f`。**但 `86b4cb7f` 不是交付件本身 —— 它是 R6 分支的末梢提交**，
它自己的 diff 只有一份报告：

```
$ git show 86b4cb7f --stat
 reports/weak-model/task_1797781905615_36.md | 361 ++++++++++++++++++++++++
 1 file changed, 361 insertions(+)
```

R6 复活的**交付内容**（MCP 建队工具 + 漂移守卫 + 真机证据 + 设计说明 + 报告）在它的**祖先**里：

```
$ git log --oneline a1ec66ef..stratix/task_1797781905615_36 --reverse
0d0a305d chore(stratix): WIP task_1797782802273_4            ← R5 片一主体（建队工具 1060 行 + 11 例守卫 + 证据 + 文档）
edfa10ee fix(mcp): 一句话建队补漂移守卫 + 如实写明幂等台账的进程内边界
afadc007 docs(reports): 一句话建队 R5 片一续作的真机证据与取舍补记
028a7026 fix(reports): 一句话建队 R5 设计说明去掉 EOF 多余空行   ← R5 的死因修复
42a8ccf2 fix(task-engine): 组合根接线缺省写域去掉 src/electron/main.ts  ← 【接线域 · 本单剔掉】
81aa4393 docs(design): 一句话建队 R6 返修的设计说明
86b4cb7f docs(reports): 一句话建队 R6 返修的弱模型交付报告
```

⇒ **只 pick 末梢 = 复活一份报告、丢掉全部代码**，与本单目标（「复活 R5 交付」）直接矛盾。
⇒ 本单 **pick 整段**（`a1ec66ef..86b4cb7f`），**末梢 `86b4cb7f` 本身也在其中** —— 派单要的那一笔没有落空。

### 1.2 实际执行（**零冲突**）

```
$ git cherry-pick 0d0a305d edfa10ee afadc007 028a7026 42a8ccf2 81aa4393 86b4cb7f
（零冲突 · 七笔全过）
```

落到本分支的提交（**rebase 前的**提交号；见 §1.3 的基线归一）：

| R6 原提交 | 本分支（rebase 前） | 内容 |
|---|---|---|
| `0d0a305d` | `2c519419` | 建队工具 `src/stratix-gateway/mcp/tools/team.ts`（1060 行）+ 11 例守卫 + `server.ts` 注册 + SPEC/术语/AGENT-LOOPS + R5 两处真机证据目录 |
| `edfa10ee` | `6da7e785` | 漂移守卫 + 幂等台账「进程内」边界如实写进工具描述与入参说明 |
| `afadc007` | `f9e8e6c6` | R5 片一续作的真机证据与取舍补记 |
| `028a7026` | `2de223ef` | R5 设计说明去掉 EOF 多余空行（**R5 的唯一死因**） |
| `42a8ccf2` | `4f2767e3` | 【接线域】—— **下一节整块剔掉** |
| `81aa4393` | `ac5e2d12` | R6 设计说明 |
| `86b4cb7f` | `a9b954c2` | R6 弱模型报告 |

**零冲突是预期内的**：R5/R6 的写面全在 `src/stratix-gateway/**` / `docs/**` / `reports/**`，
而 `a1ec66ef → fa00ec56` 这段基线漂动只碰
`src/stratix-gateway/mcp/{tools/task.ts, context.ts, types.ts}`、`src/core/task/manager.ts`、
`packages/task-engine/src/{result,task-machine,types,worker-result}.ts` —— 与
`mcp/server.ts` / `mcp/tools/team.ts` **无交集**（与派单的预判一致）。

### 1.3 基线归一：`origin/master` 在本单期间被推进 ⇒ **rebase** 归一（不是 amend）

**开工时** `origin/master` = `fa00ec56`。**本单施工期间**，共享检出被另一编组合并推进到
`f8b8a72a`（`Merge rescue/task_1797781999698_38`）—— 于是：

```
$ git rev-parse --short origin/master
f8b8a72a          # 开工时是 fa00ec56
$ git diff --name-only fa00ec56 origin/master
reports/weak-model/task_1797781999698_38.md
src/app/__tests__/cli-transport-claude-mcp-client.test.ts
src/app/__tests__/dispatch-pump-pool-wake.test.ts
src/app/services/cli-transport/adapters/claude.ts
src/app/services/cli-transport/claude-mcp-client-node.ts
src/app/services/cli-transport/claude-mcp-client.ts
src/app/services/cli-transport/index.ts
src/app/services/dispatch-pump-service.ts
src/stratix-gateway/service/task-execution.ts     ← ★ 关键
```

**危害（若不归一）**：`src/stratix-gateway/service/task-execution.ts` 是**基线新增**的文件，
而本分支没有它 ⇒ `git diff origin/master..HEAD`（**两点**）会把它显示成
「**本单删了 34 行**」—— 而该路径在本单派单的**禁碰清单**里（`src/stratix-gateway/service/**`）
⇒ **两点 diff 会把基线推进误判成本单越界**（这正是 R6 那种「被判死」的形态）。
三点 diff（`origin/master...HEAD`，即 merge-base 起算）核下来才是真相：
**59 个文件、禁碰路径零命中**。

**归一动作**：`git rebase origin/master`（`f8b8a72a`）—— 8 笔**全部重放成功、零冲突**
（新基线的 9 个改动文件与本单 59 个改动文件**零交集**，见上面的文件清单）。
rebase 后两点 = 三点 = **59 个文件**（**cherry-pick 那部分**；再加本单自己的
真机证据 14 + 文档 2 ⇒ 交付面共 **75** 个文件）：

```
$ git diff --name-only origin/master..HEAD | wc -l
59
$ git diff --name-only origin/master...HEAD | wc -l
59
```

rebase **不是 amend**：剔接线域的那笔仍是**独立的一笔**（`revert(wiring): 剔接线域 …`），
`git cherry` 对 R6 分支七笔逐笔核过 ⇒ **patch 内容逐字未变**（只有提交号因 rebase 变写）。


---

## 2. 剔了什么、为什么

### 2.1 剔的四笔（= R6 接线域那笔 `42a8ccf2` 的**全部**内容）

| 落点 | 动作 |
|---|---|
| `packages/task-engine/src/wiring-scope.ts` | `git checkout origin/master --` ⇒ 回退到基线（清单仍是**九条**，`src/electron/main.ts` 仍在 `:14`） |
| `src/stratix-gateway/service/__tests__/default-wiring-scope-owned-files.test.ts` | `git rm -f` ⇒ 删除 |
| `docs/MISSION-GOVERNANCE.md` | 回退到 `origin/master`（「九个」措辞随代码一起回退） |
| `docs/MCP-SPEC.md` | 只回退 **v1.88 那一行** + §2.2 的「渲染组合根」措辞；**保留** R5 自带的一句话说建队文档面（§2.74 / v1.87 / 注册工具矩阵第 77 行） |

**单独成一笔提交（rebase 后 `79dbd534`），全程未 amend**：

```
$ git log --oneline -1
79dbd534 revert(wiring): 剔接线域 —— 组合根缺省写域清单与它的守卫/docs 一并归在治单
```

### 2.2 why 是「归在治单」，不是「分析无效」

- **归属**：`src/electron/**` 已随拆仓物理迁到 `stratix-world` 仓；主仓 `.gitignore:149` 把
  `/src/electron/` 整目录豁免，而缺省写域清单仍点名 `src/electron/main.ts`
  （`packages/task-engine/src/wiring-scope.ts:14`）⇒ 每次派单都被
  `src/stratix-gateway/mcp/tools/task.ts:1610` 的 `findGitignoreConflicts` 判成 `entry_ignored`
  ⇒ 回执恒带一条**与派单方无关**的假冲突警告。
  **R6 的这条分析是对的**，但**根修归另一在治编组**（缺省清单僵尸条目根治，在途）⇒ 本单**禁碰**该域。
- 本单因此**既不重做、也不复述**这条分析：剔干净 ⇒ 该域的完整修复（含它的 docs）由在治单一次性落地，
  落地时也不会撞行。

### 2.3 为什么 **docs 也一起回退**（R6 没做这一步，本单多做）

缺省写域的**条目数**（九 / 八）与**清单内容**是**同一份事实源**。只回退代码、留着 docs，
等于让 `docs/MCP-SPEC.md` 的 v1.88 行与 `docs/MISSION-GOVERNANCE.md` 的「八条」措辞
**断言一个本单并不存在的行为**（文档说八条、代码仍是九条）—— 拿合同文档撒谎给后续单看。
⇒ docs 与代码**一起**回退，二者重新对齐。

回退**没有**伤到 R5 自己的文档面：`docs/MCP-SPEC.md:286` 的
`| 77 | \`stratix_team_create\` | team | create | 36 | 写 |`、`:4399` 的 §2.74 工具契约、
`:5137` 的 v1.87 变更行**逐字仍在**（`registry.test.ts` 的「MCP-TOOL-MATRIX 与 DEFAULT_MCP_TOOLS
逐行一致」守卫照过 —— 见 §4 验收第 3 条）。

---

## 3. R5 证据复用清单

### 3.1 复用的原件（**逐字未改、未伪造**）

| 原件 | 覆盖的验收项 | 复用结论 |
|---|---|---|
| `reports/live/2026-12-20-team-wizard-r5/tools-list.json` | MCP 注册表露出新工具 | ✅ 复用 |
| `reports/live/2026-12-20-team-wizard-r5/{team-build,team-plan,team-guardrails-list,team-guardrails-readback}.json` | 建队落盘 + 护栏回执 | ✅ 复用 |
| `reports/live/2026-12-20-team-wizard-r5/{registry-after,task-assign,task-status,task-result}.json` | 名册 + 真实任务走通全链 | ✅ 复用 |
| `reports/live/2026-12-20-team-wizard-r5-cont/tools-list-raw.json` | tools/list 77 件、`stratix_team_create` 在册且唯一且末位 | ✅ 复用 |
| `reports/live/2026-12-20-team-wizard-r5-cont/{registry-*,board-*}.json` | 名册 0→7 + 看板数据 | ✅ 复用 |
| `reports/live/2026-12-20-team-wizard-r5-cont/team-guardrails-readback-*.json` + `contract-parity.json` | 护栏落 world_state 可读回 + 重启后一致 + 三方对账全 true | ✅ 复用 |
| `reports/live/2026-12-20-team-wizard-r5-cont/task-{assign,status,result}.json` | **生成队成员**接真实测试任务走通全链 | ✅ 复用 |
| `reports/live/2026-12-20-team-wizard-r5-cont/reject-ambiguous.json` | 负路径：歧义句 `invalid_arguments`（不替用户选队形） | ✅ 复用 |
| `reports/live/2026-12-20-team-wizard-r5-cont/{idempotent-replay.json,registry-final.json}` | 幂等边界：同键跨重启**再建一队**（名册 7→10） | ✅ 复用 |

### 3.2 原件的**已知缺口**，与本单的补法

原件取证的构建是 `5d706f3c`（R5 片一那笔），**不是**本单的交付件 ⇒ 「交付件本身被真机覆盖」这一条
原件**没有**覆盖。本单**补跑**，落在自己的工区与挂载上：

> 新证据目录：`reports/live/2026-12-21-team-wizard-r7/`（13 个回执原件 + README）

| 补跑项 | 实测（跑的是 `79dbd534` = 本单交付件 HEAD） |
|---|---|
| MCP 注册表露出新工具 | `tools.length = 77`；`stratix_team_create` 在册且唯一、末位 |
| 生成队入 registry 与看板 | 名册 `characters = 4`、`units = 4`（老王 1 + **生成队 3**）；看板 `units 4 / missions 1 / tasks 1 / characters 4` |
| 护栏落 world_state 可读回 | `GET /api/team-guardrails/mission_1797786761320_1` ⇒ `wipLimit=2`、验收命令 5 条、`allowedPaths=[]`、禁改 5 条 |
| 生成角色接真实任务走通全链 | 派给**生成队成员**「把登录页重做一遍工人」（`character_1797786761314_3`）⇒ 真 CLI 跑完 `completed`；验收 `cat r7-live.txt` exit 0 / stdout `hi-r7\n`；`writeScope=passed`；`g2=passed`（g2 基线 = `79dbd534`） |

### 3.3 交付件 vs 原件构建的**代码差**（逐行核过）

`git diff 5d706f3c HEAD -- src/ packages/` 里，与本单验收相关的差**只有**：

- `src/stratix-gateway/mcp/tools/team.ts`：**13 行**，且**逐行核对**后确认 —— 11 行是注释/JSDoc，
  另 2 行是**工具描述文本**（把「幂等台账在进程内」的边界写进描述）；
  **没有任何可执行逻辑变化**；
- `src/stratix-gateway/mcp/server.ts`：**0 行**。

⇒ 原件的实测行为与本单交付件的行为**逐字一致**；那 2 行描述文字反而把原件观察到的那条边界
（`registry-final.json` 名册 7→10）**写进了工具描述**，与 §3.2 补跑的第 9 步实测一致。

---

## 4. 取舍（逐条写明「选了什么、代价是什么」）

| # | 取舍 | 选了什么 | 代价 / 为什么 |
|---|---|---|---|
| 1 | **继承方式** | cherry-pick R6 分支**整段**（含末梢 `86b4cb7f`），而非只 pick 末梢 | 末梢单 pick = 只复活一份报告、丢掉全部代码 ⇒ 与本单目标矛盾。代价：本分支多出 7 笔提交（历史更厚）—— 但 R5/R6 的内容本就是一次交付，拆开反而更碎 |
| 2 | **接线域的剔法** | 连 **docs** 一起回退（4 个落点），而非只回退派单点名的 2 个 | 只回退代码 ⇒ 文档断言一个不存在的行为（说八条、代码九条）⇒ 后续单被误导。代价：多动两个 docs 文件（都在本单写范围内） |
| 3 | **docs 回退的粒度** | `docs/MCP-SPEC.md` **只**回退 v1.88 行 + §2.2 措辞，**保留** R5 的 §2.74 / v1.87 / 矩阵第 77 行 | 整文件回退到 `origin/master` 会**连 R5 的建队文档面一起抹掉**（注册工具矩阵守卫会红）。故按 hunk 反向应用 |
| 4 | **真机补跑的范围** | 在**本单独占**数据目录 + **避开共享端口**（7634/7635）重跑全链 | 共享开发端口 7523/7524/7525 虽在开工时空闲，但兄弟单可能同时起 ⇒ 撞端口会互相踩。代价：证据里的端口/路径与他人不同（不影响结论） |
| 5 | **幂等的跨重启现场** | **不重复制造**（R5 原件已覆盖：名册 7→10） | 重跑它需要重启网关并清数据目录 ⇒ 反而污染本单数据目录、且结论与原件一致。代价：该边界在**本单**只有「同进程重放」实测（`idempotent_replay=true`），跨重启行为仍以 R5 原件为准 |
| 6 | **陈旧 dist 的解法** | 在本工作区建**本地 `node_modules` 解析视图**（其余条目指回共享检出，只把 `@stratix-rts/task-engine` / `@stratix/contracts` 指向本工作区），**共享检出零写入** | 共享检出停在旧提交 `b4771343`，其 `packages/task-engine` 没有 master 侧的 proxyReject 导出 ⇒ `tsc` 读到陈旧 dist ⇒ 类型门禁假红。派单明令「不得写入共享检出」⇒ 不能在那边重建。代价：worktree 的 `node_modules` 从软链变成本地视图（gitignored，不入交付） |
| 7 | **不重复制造的第二条红** | R6 顺手修的「派单面假冲突警告」**不在本单** | 它属接线域（`wiring-scope.ts` + 它的守卫）⇒ 本单剔掉。**代价**：验收清单第 3 条里那两套件（`task-precheck-shell-gitignore` / `task-deliverable-gitignore-preflight`）在本单**按域边界忽略**（派单明写「忽略是域边界不是放宽」）—— 它们在基线上就红（存量红），与本单无关 |
| 8 | **基线推进的应对** | `git rebase origin/master` 归一到 `f8b8a72a`，让**两点 diff == 三点 diff** | 不归一 ⇒ `src/stratix-gateway/service/task-execution.ts`（基线新增、**禁碰路径**）在两点 diff 里被显示成「本单删了 34 行」⇒ **门禁误判越界**。代价：提交号因 rebase 变写（patch 内容逐字未变，`git cherry` 逐笔核过）；且基线若再推进，同样的假删除会再现 —— 那时同样用 rebase 归一 |

---

## 5. 交付面小结

- **复活**：`stratix_team_create` 服务端 MCP 工具面（`src/stratix-gateway/mcp/tools/team.ts`）、
  注册（`src/stratix-gateway/mcp/server.ts:174`）、11 例守卫
  （`src/stratix-gateway/mcp/__tests__/team-build.test.ts`）、SPEC/术语/AGENT-LOOPS 文档面、
  R5 两处真机证据原件。
- **剔除**：接线域整块（清单 + 守卫 + 它的两份 docs 措辞）⇒ 归在治单。
- **补全**：真机链在**交付件**上重跑一遍，落 `reports/live/2026-12-21-team-wizard-r7/`。
- **工具面零变更**：`tools/list` 仍是 **77 件**；本单**未新增/删除**工具与错误码。

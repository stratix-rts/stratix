# unmerged_deliveries 台账分诊：43 条陈旧未合并交付 · 四类处置表

> 任务：task_1798116454663_51（mission_1798087089746_12）　角色：试墨（mcode 通道）　日期：2026-12-24
> 性质：**只读分诊**。本单只产处置表 —— 合并（merge）与丢弃（discard）动作均由父会话执行；本单未执行任何 merge / discard / push / PR。

---

## 0. 开工凭证与口径

### 0.1 开工现场（派单要求贴出）

~~~text
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1798116454663_51/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1798116454663_51
~~~

### 0.2 台账快照（MCP 实测，全量非抽样）

~~~bash
curl -s -X POST http://127.0.0.1:7724/mcp -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' -d '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"stratix_unmerged_deliveries","arguments":{"instanceId":"wsp_sandbox","limit":200}}}'
~~~

**参数名勘误（事实记录）**：派单文本写「参数 instance = wsp_sandbox」，但 MCP 工具 schema（tools/list 广播）只认 instanceId / limit / cursor / completedAfter / completedBefore / excludedTaskIds / includeSuperseded / includeAdopted / debug；传 instance 被回执以 invalid_arguments 拒（附 hint 列出合法字段）。本单按 instanceId=wsp_sandbox 调用成功。

| 台账口径 | 读数 |
|---|---|
| instance_id | wsp_sandbox |
| **真悬空（verdict=unmerged，本表 43 条全列）** | **43** |
| 收录口径 includeSuperseded=true + includeAdopted=true | 69 条 = unmerged 43 + adopted 25 + superseded 1 |
| 已丢弃（排除） | 14 |
| 已合并（排除） | 0 |
| 血统判不了（unknown） | 4 |
| 扫描条数 / 采纳已核 / 未判 | 400 / 68 / 0 |
| merge_ledger_state / discard_ledger_state / mission_binding_ledger_state | ok / ok / ok |

**基线**：origin/master = bc42d3a9（开工时刻已 git fetch origin master 复核，与本地 master 一致）。43 条分支相对基线的落后量：**behind 6～2634 个提交**，ahead 1～75 个提交。

### 0.3 四类判据（本次实测口径）

| 分类 | 判据 | 动作（父会话执行） |
|---|---|---|
| **绝版** | 同一逻辑任务的后继代已接替本条（R2/R3… 标题里点名的 cherry-pick <sha> / 续作 <sha> / 接续 WIP <sha> 即本条 head），或本条主题已被 master 上的后续提交以另一形态接管；含「时效失效」子类（一次性核验单，核验对象已过期） | stratix_task_discard_delivery 废弃 + 可删分支 |
| **已含** | 本条引入的语义主体已在 master（逐文件同字节，或同语义面已由 master 既有实现承担）；与台账 adoption 判 partially_adopted 一致 | 关单留证，**不 merge、不 discard** |
| **待续跑** | 链末代且语义主体确实未进 master（master 缺文件/缺语义），可续跑或需父会话裁决 | 重开续跑单 或 父会话裁决 |
| **可并** | 与 master 合并零冲突且改动面自洽、可直接 merge | stratix_delivery_merge |

### 0.4 判类方法（同一把尺，逐条 git 实测）

~~~bash
# ① 血统与分叉点
git rev-parse --verify <branch>
git merge-base <branch> origin/master
git rev-list --count origin/master..<branch>   # ahead
git rev-list --count <branch>..origin/master   # behind
# ② 补丁等价（patch-id）
git cherry origin/master <branch>              # '+'=不在 master，'-'=等价已入
# ③ 逐文件三态：同字节 / 已改 / master 缺失
git diff --numstat origin/master...<branch>
git cat-file -e origin/master:<file>
git diff --quiet <branch>:<file> origin/master:<file>
# ④ 引入行覆盖率（本条引入行里有多少行已在 master 同文件内容中）
git diff --unified=0 <merge-base> <branch> -- <file>
# ⑤ 合并冲突探针（只读，不改工作树、不写对象）
git merge-tree $(git merge-base <branch> origin/master) origin/master <branch>
# ⑥ 后继/先例在 master 的落点
git merge-base --is-ancestor <sha> origin/master
git log --oneline origin/master --grep=<主题>
~~~

**覆盖率口径**：分子 = 本条相对 merge-base 的新增非空行中，能在 master 同文件内容里逐行命中的行数；分母 = 本条新增非空行总数。用于区分「内容已进 master（高覆盖）」与「语义主体未落地（低覆盖）」，并与 patch-id、文件三态、master 主题 grep 三路交叉验证。

---

## 1. 处置表（43 行全列，一行一条，不抽样）

列口径：**分类** = 四类之一；**链路** = 本条在 R 链中的位置与后继；**head·mb·a/b** = 分支 head / merge-base / ahead·behind；**证据** = 分支 head vs master 的关键 diff hunk 摘要（带 master 侧 file:line 命中）；**建议复核命令 / 处置** = 该条下一步。

| # | task_id | 分类 | 链路 | head·mb·a/b | 证据（分支 head vs master 关键 diff hunk 摘要） | 建议复核命令 / 处置 |
|---|---|---|---|---|---|---|
| 1 | task_1797729653117_47 | **待续跑** | 派单合同 derived allowed-path 补齐（独立单，无后继） | 5972a3df·abf7c745·1·478 | 引入两个 master 完全缺失的新源文件 src/stratix-gateway/mcp/tools/contract-derived-scope.ts（+341）、src/stratix-gateway/service/repo-path-evidence.ts（+147），加 3 套件（+206/+150/+115）、task.ts（+139/-5）、dispatch.py（+109/-4）、MCP-SPEC v1.79（+8）。引入 1208 行，master 仅含 132 行（覆盖率 10.9%）—— 语义主体全未落地。落后 478 提交，merge-tree 冲突标记 10 处。 | ① ls-tree origin/master 看 contract-derived-scope/repo-path-evidence 是否命中（应零命中）② git diff --stat origin/master...stratix/task_1797729653117_47 ③ 隔离副本内 rebase 演练（禁在本仓 merge）：git checkout -B probe/derived-scope stratix/task_1797729653117_47 && git rebase origin/master（预期冲突集中在 task.ts / dispatch.py） |
| 2 | task_1797731128005_56 | **已含** | 基线预检限时参数化 | 49dd0673·abf7c745·1·478 | 引入 baselineCommandTimeoutMs 限时参数（task.ts +38/-14、基线预检测试 +80/-2、MCP-SPEC v1.82 +5/-3）。master 已完整落地同一参数：src/stratix-gateway/mcp/tools/task.ts:2701（optionalInteger 读 baseline_command_timeout_ms）与 :2933、docs/MCP-SPEC.md:506、src/stratix-gateway/mcp/tools/__tests__/task-baseline-preflight.test.ts:391。引入 177 行 / master 含 68 行（38.4%），差额集中在战报与注释。 | 无需复核；台账收口走「已含」关单（不 merge、不 discard，证据留在 master 侧行号） |
| 3 | task_1797732901932_65 | **绝版** | worktree 依赖缺席告知面 R1 | 0a25fdfa·76f14647·1·460 | 本条 head 0a25fdfa（fix: 告知依赖缺席与实装豁免，引入 166 行）被后继 R2 原样承接 —— R2 标题「cherry-pick 0a25fdfa 合法落地」直接点名本条 head。master 侧 nodeModulesDependencyNotice 已 16 处命中（src/app/__tests__/task-engine-source-resolution.test.ts:507、src/app/__tests__/task-workspace-lifecycle.test.ts:240、docs/TASK-WORKSPACE-LIFECYCLE.md:21）。 | 无需复核；建议 discard（理由见 §3 第 1 条） |
| 4 | task_1797734895806_74 | **已含** | worktree 依赖缺席告知面 R2（链末代） | ddf1b3f0·fa5d7f6b·1·458 | head ddf1b3f0（task-service.ts +22/-20、task-workspace-lifecycle-node.ts +22/-3、生命周期测试 +45/-3）。残余仅 4 行语义（lease?.nodeModulesDependencyNotice 注入 + docs 一行 + 测试两行）。master 已 16 处命中：src/app/__tests__/task-workspace-lifecycle.test.ts:240/245/288/374/378、src/app/__tests__/task-engine-source-resolution.test.ts:507/691/745、docs/TASK-WORKSPACE-LIFECYCLE.md:21-22。 | 无需复核；台账收口走「已含」关单 |
| 5 | task_1797733621652_69 | **绝版** | npm 包体积 R1 | 6c03ac87·76f14647·1·460 | head 6c03ac87（package.json +9/-23、package-lock.json +90/-191）被 R2 承接（R2 标题「cherry-pick 6c03ac87」）；链末代 R3 已由 master 收口 —— e3aa67c1（Merge … npm 包体积收口：mitt/handlebars 实锤 prod、esbuild 转 dev、files 精简）在 master 上。 | 无需复核；建议 discard（理由见 §3 第 2 条） |
| 6 | task_1797736759793_3 | **绝版** | npm 包体积 R2 | 592f026b·fa5d7f6b·1·458 | head 592f026b 被链末代 R3 承接（R3 标题「cherry-pick 592f026b」）；e3aa67c1 已在 master。本条另引入 reports/ops/package-size-20261220.md（master 已有同路径文件，内容已演进 68 行）。 | 无需复核；建议 discard（理由见 §3 第 3 条） |
| 7 | task_1797742465857_3 | **绝版** | 白盒审计 P0 大扫除 R1 | d56a9a30·23619318·1·442 | 只动 CLAUDE.md / package.json / packages/task-engine/package.json / package-lock.json（引入 63 行、-14 行）。白盒链末代 R3 = 453aadfe（Merge … 白盒审计 P0 大扫除 R3 终局：nocodb 三键删除 + CLAUDE.md 四占位符填实 + @types/node 对齐）已在 master。 | 无需复核；建议 discard（理由见 §3 第 4 条） |
| 8 | task_1797742123403_1 | **已含** | worker 通道合同修订回路 | 471dbdcd·23619318·1·442 | 引入 src/app/services/dispatch-contract-question.ts（+293）、dispatch-contract-question-node.ts（+114）、4 套件（+351/+230/+256）、dispatch-pump-service.ts（+289/-1）。master 已全量承接：src/app/services/dispatch-pump-service.ts:90/96/870/889/892/899（读 .stratix-scratch/contract-question.json 的提问面），两个新源文件均在 master。引入 1760 行 / master 含 1754 行（99.7%）。 | 无需复核；台账收口走「已含」关单 |
| 9 | task_1797745699930_12 | **绝版** | 白盒大扫除 R2 修锁 | 9b6f12e7·23619318·1·442 | head 9b6f12e7（package-lock +15/-5、CLAUDE.md +10/-4、task-engine/package.json +1/-1）；其中 CLAUDE.md 与 package-lock.json 2/5 文件在 master 已逐字节相同；链末代 R3 = 453aadfe 已在 master。 | 无需复核；建议 discard（理由见 §3 第 5 条） |
| 10 | task_1797746917771_19 | **绝版** | 观察态+心跳 R1 | c2461548·d040f3e7·1·440 | head c2461548 新增 src/app/services/channel-heartbeat.ts（+306）+ task-service.ts（+211/-60）+ rate-limit-breaker-store.ts（+121/-20）；后继 R2 标题「续作 c2461548」承接本条 head。链末代 R6/R7a（task_1797758829126_13 / task_1797762457594_16）已被台账判 adopted（已在 master）。 | 无需复核；建议 discard（理由见 §3 第 6 条） |
| 11 | task_1797748047524_30 | **绝版** | 观察态+心跳 R2 | 6cf6e1a0·453aadfe·3·438 | head 6cf6e1a0（task-service.ts +804/-232，含 3 提交承接链）；channel-heartbeat.ts / rate-limit-breaker-store.ts / rate-limit-breaker-window.test.ts 3/4 文件在 master 已逐字节相同；后继 R3 标题「续作 a0f4dd71+6cf6e1a0」承接本条 head，链末代 R7a 已 adopted。 | 无需复核；建议 discard（理由见 §3 第 7 条） |
| 12 | task_1797749894989_3 | **绝版** | 性能基线 R2（首代） | 41581895·e00a8e51·1·432 | head 41581895 新增 scripts/perf/perf-r2-compare.mjs（+431）与 perf-baseline.mjs 增量（+100/-5）；后继「性能基线 R2 返修」标题「续作 41581895」直接承接本条 head。 | 无需复核；建议 discard（理由见 §3 第 11 条） |
| 13 | task_1797749682144_1 | **绝版** | 观察态+心跳 R3 | 7b5b0b8c·e00a8e51·1·432 | head 7b5b0b8c（task-service.ts +804/-232、channel-heartbeat.test.ts +368、rate-limit-breaker-store.test.ts +329/-39）；9 个改动文件中 7 个在 master 已逐字节相同；后继 R4 标题「续作 7b5b0b8c」承接本条 head，链末代 R7a 已 adopted。 | 无需复核；建议 discard（理由见 §3 第 8 条） |
| 14 | task_1797753329789_7 | **绝版** | 观察态+心跳 R4 | 1484b62e·e00a8e51·1·432 | head 1484b62e 改动面与 R3 逐字同构（9 文件 / 引入 2245 行，7/9 已在 master 逐字节相同）；链末代 R7a（task_1797762457594_16）已 adopted。 | 无需复核；建议 discard（理由见 §3 第 9 条） |
| 15 | task_1797756967415_10 | **绝版** | 观察态+心跳 R5 | f6afb38f·e00a8e51·1·432 | head f6afb38f（task-service.ts +808/-232 + cli-transport-rate-limit.test.ts +45/-32 收窄），7/9 文件在 master 已逐字节相同；本条是台账里最后一代悬空，但链真实末代是 R6/R7a（已 adopted，即内容已进 master）。 | 无需复核；建议 discard（理由见 §3 第 10 条） |
| 16 | task_1797772814706_6 | **已含** | 派单基线漂移预检 | 7735a726·b4771343·1·424 | 引入派单前漂移 WARN（dispatch.py +109/-4）+ 自测 398 行。master 已有同一职责的成函数与调用点：scripts/stratix-dispatch.py:1052（find_base_ref_drift_warning）、:3188-3199（assign 起手比对 base_ref 并 stderr 打印 WARN）。引入 435 行 / master 含 16 行（3.7%），差额是本条自述与测试写法，语义已由 master 成函数承担。 | 无需复核；台账收口走「已含」关单 |
| 17 | task_1797775363326_13 | **绝版** | 性能基线 R2 返修（链末代） | ce4ec9bf·f269417a·2·423 | head ce4ec9bf（feat(perf) 性能基线 R2 续作）= perf-r2-compare.mjs（+468）+ 35 个 reports/perf/raw 轮次文件 + reports/ops/perf-baseline-2026-12-20.md。但 master 的 perf 线已自行演进并覆盖同口径：scripts/perf/perf-baseline.mjs 492 行（evidence-proclist 模式名 :74 + components 分项汇总 :424-460）、reports/ops/perf-baseline.md、reports/perf/raw/perf-baseline-{dev,dev-watch,prod,prod-cli}-20261219T*/20261221T*/ 四模式两轮实测（均晚于本单 12-20 轮次）。本单独有形态（--run-id / component CSV 列 / ps-proclist 文件名）被 master 形态取代。 | 先留档再 discard：git show ce4ec9bf:scripts/perf/perf-r2-compare.mjs > /tmp/perf-r2-compare.mjs；确认不取则 discard（理由见 §3 第 12 条） |
| 18 | task_1797779070084_27 | **绝版** | 大扫除波1 langchain 退役 R1 | cfa4a910·f269417a·1·423 | head cfa4a910，38 个改动文件里 36 个在 master 已逐字节相同（src/agent-platform/ipc/*.ts、reports/weak-model/task_1797779070084_27.md 等）；仅 docs/deprecations/agent-platform-langchain.md 与 reports/design/langchain-retirement-audit.md 两份文档在 master 已由 R2 改写。链末代 R2 = 6d8832c7（Merge … 波1 langchain 退役第一步 R2 收割）已在 master。 | 无需复核；建议 discard（理由见 §3 第 13 条） |
| 19 | task_1797783090699_42 | **已含** | delivery_merge 正门回落开发检出 | 7d80b8ac·6d8832c7·1·411 | 改 src/stratix-gateway/service/delivery-merge-node.ts（+146/-70）、boot.ts（+27）、index.ts（+3）。master 已落同一形态：src/stratix-gateway/index.ts:142（import createDeliveryMergeNode）与 :1141（装配）、src/stratix-gateway/service/boot.ts:367/1780（deliveryMergeDevCheckout 选项与回落解析）；其中 delivery-merge-node.ts 与 delivery-merge-guards.test.ts 2/5 文件在 master 已逐字节相同。 | 无需复核；台账收口走「已含」关单 |
| 20 | task_1797793520824_14 | **已含** | 外部 worker 死亡受控停法 R2 | 157776f7·081a8298·2·387 | 引入 packages/task-engine/src/orphan-execution.ts（+325）、src/stratix-gateway/mcp/tools/orphan-settle.ts（+215）、orphan-task-reconcile.ts（+186）+ mission_cancel 级联。master 已落：src/stratix-gateway/mcp/tools/mission.ts:194（settleOrphanMountedTasks）、src/stratix-gateway/mcp/tools/task.ts:286（isOrphanSettledTask / settleOrphanTaskIfEligible）、src/stratix-gateway/service/lost-session-residue.ts:86/156（orphanSettleEligible）。引入 1238 行 / master 含 1069 行（86.3%）。 | 无需复核；台账收口走「已含」关单 |
| 21 | task_1797796910300_1 | **已含** | 零挂载 running 占 WIP 放行 | 665c5406·fdda5f91·1·374 | 改 mission-withdraw 零挂载 running 放行（mission-machine.ts +46/-9、core/mission/manager.ts +22/-13、mcp/tools/mission.ts +19/-11）。master 已落同判据，且 src/core/mission/__tests__/mission-withdraw.test.ts 与 src/stratix-gateway/mcp/__tests__/mission-withdraw.test.ts 两文件在 master 已逐字节相同；引入 228 行 / master 含 227 行（99.6%）。 | 无需复核；台账收口走「已含」关单 |
| 22 | task_1797796927240_3 | **已含** | 失败语义细分（墙钟/调用/配额三态） | 56b055a6·80a2a39c·1·372 | 引入三态分类（task-failure-three-state.test.ts +62、task-engine result.ts +23、transport.ts +19、taxonomy 报告 +99）。master 已落：packages/task-engine/src/result.ts:233（WALL_CLOCK_TIMEOUT_FAILURE_CODE = wall_clock_timeout）与 :300；src/app/__tests__/task-failure-three-state.test.ts 等 10/23 文件在 master 已逐字节相同；引入 382 行 / master 含 377 行（98.7%）。 | 无需复核；台账收口走「已含」关单 |
| 23 | task_1797814727157_12 | **已含** | 救援快照 untracked 单列 | a6da435a·05ad9e73·1·337 | 引入写域外未跟踪单列观测（task-delivery-node.ts +47/-3、task-result-node.ts +12/-2、governance.ts +20/-1、6 套件）。master 已落同一职责并用后继键名：src/app/services/task-workspace-lifecycle-node.ts 命中 outOfScopeUntracked 22 处、observedUntracked 4 处（不判死不混入 outOfScopeFiles）。引入 160 行 / master 含 30 行（18.8%），差额是本条 observedUntracked 键名与注释，已被 master 的 outOfScopeUntracked 取代。 | 无需复核；台账收口走「已含」关单 |
| 24 | task_1797822442958_5 | **已含** | 收割两例环境耦合假红 | 3daa6599·0ffc1734·1·329 | 改 task-engine-source-fingerprint-node.ts（+249/-41）、law-scanner.ts（+93/-12）、law-waiver-audit.ts（+104）、arch-scan.ts（+18/-4）；其中 fingerprint-node / law-scanner / law-waiver-audit / architecture-laws.test.ts / arch-scan 5/7 文件在 master 已逐字节相同；引入 666 行 / master 含 663 行（99.5%）。 | 无需复核；台账收口走「已含」关单 |
| 25 | task_1797829722931_18 | **绝版** | 收割收尾路径 R3 | d6b4967f·5c6e2494·1·320 | head d6b4967f（core/mission/manager.ts +221/-1、mission-machine.ts +46/-1、mission-report.ts +44）；后继 R4 标题「接续 R3 WIP d6b4967f」直接承接本条 head；8 文件中 2 个在 master 已逐字节相同（mission-harvest.test.ts、core/mission/machine.ts）。 | 无需复核；建议 discard（理由见 §3 第 14 条） |
| 26 | task_1797833363711_24 | **已含** | 收割收尾路径 R4（链末代） | 71e3dbc6·d3e95477·1·318 | head 71e3dbc6（core/mission/manager.ts +221/-1、mission-report.ts +44、mission-machine.ts +46/-1、mission-harvest.test.ts +308）。master 已落收割直关单：src/stratix-gateway/service/mission-report.ts:203-209 与 :529-538（harvestMission → 编组 pending → done 直接关单）、src/core/mission/manager.ts:399/411/911-991（harvest 判据与挡门）。引入 689 行 / master 含 669 行（97.1%）。 | 无需复核；台账收口走「已含」关单 |
| 27 | task_1797854254594_12 | **已含** | 负载伪红定性协议 | ba3f1fe6·87a2df1d·1·294 | 引入 scripts/isolate-replay-check.mjs（+386）、scripts/lib/isolation-replay-plan.ts（+128）、MISSION-GOVERNANCE 协议段（+72）。master 已落同名文件且只有微差（isolate-replay-check.mjs 差 26/1 行、isolation-replay-plan.ts 差 3/2 行）；引入 1060 行 / master 含 1006 行（94.9%）。 | 无需复核；台账收口走「已含」关单 |
| 28 | task_1797854261305_14 | **已含** | idle 判死对静默挂起覆盖 | e1154153·87a2df1d·1·294 | 新增 src/stratix-gateway/service/task-output-activity.ts（+86）+ index.ts 接线（+16/-2）。master 已有同文件且已演进（master 99 行 vs 本条 86 行，署名改为 @since task_1797857393388_25 · mission_1797857356161_36）；引入 141 行 / master 含 84 行（59.6%）。 | 无需复核；台账收口走「已含」关单 |
| 29 | task_1797861114478_38 | **已含** | 报告步死治理 R3 续跑 | adb4bf71·2d2a3de8·1·292 | 只有 1 个文件 reports/weak-model/task_1797861114478_38.md（+77）—— 代码面在本条基点 WIP 2d2a3de8（已在 master）；治理口径已进 master 文档：docs/MCP-SPEC.md:474（报告落盘纪律·边跑边写 @since task_1797854573942_16）、docs/MISSION-GOVERNANCE.md:1476-1482、docs/UBIQUITOUS-LANGUAGE.md:189。 | 无需复核；台账收口走「已含」关单（如需归档战报：git show adb4bf71:reports/weak-model/task_1797861114478_38.md） |
| 30 | task_1797861191808_40 | **已含** | 合同预检读意图降噪 R2 | e7babbd4·836a7401·1·286 | 只有 1 个文件 reports/weak-model/task_1797859800715_34.md（+27/-1，改一份旧战报）；代码面在本条基点 WIP 836a7401（已在 master）；master 已有合同一致性预检面 src/stratix-gateway/mcp/tools/contract-consistency.ts。 | 无需复核；台账收口走「已含」关单 |
| 31 | task_1797865394374_55 | **已含** | units 钉死约束 | 2fa247be·113ace5e·1·287 | 只有 1 个文件 reports/weak-model/task_task_1797865394374_55.md（+30）；钉死实现已在 master：packages/task-engine/src/pull-claim.ts:94（readonly reason: units_pinned）与 :341（unitsPinnedOut 回执）。 | 无需复核；台账收口走「已含」关单 |
| 32 | task_1797865668123_59 | **待续跑** | 星球子盘校准（设计线延后） | 6e45f090·113ace5e·1·287 | 只有 1 个文件 reports/weak-model/task_1797865668123_59.md（+42）—— 美术资产本体不在分支上，只有校准结论报告；master 无 sprites 资产（git ls-tree -r --name-only origin/master sprites/ 零命中），无后继交付承接。设计/视觉线按弱模型禁触口径须随强模型批次重开。 | ① 取件 git show 6e45f090:reports/weak-model/task_1797865668123_59.md ② 资产面核 git ls-tree -r --name-only origin/master \| grep -i sprites \| head ③ 美术资产须另找强模型交付单核对（父会话裁决，本单不新立单） |
| 33 | task_1797914927142_8 | **待续跑** | COMPETITORS 收录四条目（留档不并） | fb7bad34·c2ae86bd·75·2634 | 本条交付自身 commit fb7bad34 只加 2 个文件：docs/COMPETITORS.md（+41）与本单战报（+32）；master 无 docs/COMPETITORS.md ⇒ 四条竞品条目未进 master。注意：该分支整体 ahead 75 个提交（含 AGENT-COMPAT / OPENAGENTS / AGENT-AUTOLOOP 等无关文档），分支 diff 规模 48 文件 / +7631 行，与本单交付面不等价；与 master 冲突标记 38 处。按 owner 2026-12-19 口径（竞品分析只进内部调研文档、推广口径归推广组），本条不得并入对外可见仓。 | ① 交付面核 git show --stat fb7bad34 ② master 存在性 git ls-tree -r --name-only origin/master \| grep COMPETITORS（应零命中）③ 留档核 git show fb7bad34:docs/COMPETITORS.md \| head -60 ④ 若要保留，先把竞品条目迁到内部调研仓/附件仓再 discard 本条 |
| 34 | task_1797914438765_3 | **已含** | S3 response schema 接生产 | 3e2583ec·470db74f·1·192 | 改 src/app/services/eval-optimize-agent.ts（+136/-10）、adapters/claude.ts（+25/-2）+ 真实夹具 7 件 + P0 套件（+242/-2）；9 个改动文件中 8 个在 master 已逐字节相同；引入 440 行 / master 含 438 行（99.5%）。 | 无需复核；台账收口走「已含」关单 |
| 35 | task_1797953213524_29 | **已含** | ComfyUI 管线诊断 | 8efbe1e4·42060151·2·161 | 共 3 个文件（诊断报告 +131、evidence/qimo_task29_smoke_00001_.png、evidence/qimo_task29_smoke2_00001_.png）；3/3 文件在 master 已逐字节相同，引入 105 行 / master 含 105 行（100%）。 | 无需复核；台账收口走「已含」关单 |
| 36 | task_1797991377519_5 | **已含** | 合同提问通道条款 | 09135591·49578d69·1·122 | 改 docs/MISSION-GOVERNANCE.md（+46）+ 战报（+155）；master 的 MISSION-GOVERNANCE 已含合同提问相关段（grep 命中 11 处）；引入 160 行 / master 含 160 行（100%）。 | 无需复核；台账收口走「已含」关单 |
| 37 | task_1798017258657_4 | **绝版** | 拆仓迁移段二 seg-B R1 | bbbd48fe·78063615·1·101 | 相对 master 是纯删除提交（651 文件全 D、-93191 行），引入新增行 0；后继 R2「拆仓迁移段二（R2 返修）：接续WIP+残项七件+六门禁」承接本条。 | 无需复核；建议 discard（理由见 §3 第 15 条） |
| 38 | task_1798022358007_7 | **待续跑** | 拆仓迁移段二 seg-B R2（链末代） | 175c574c·78063615·1·101 | head 175c574c 是大规模物理删除提交：593 文件 D + 3 文件 M（596 文件、+54/-84362 行），删除对象含 src/app/main/main-entry.ts、assets/fx/default/*.json 与 *.png、assets/fonts/*、tools/texture-generator/*；这些文件在 master 仍在（git cat-file -e origin/master:src/app/main/main-entry.ts 命中）。master 已把拆仓路线改成「委托化零删除」（0196f51a = 拆仓段三a收割：vite 编排面委托化零删除）⇒ 本条物理删除形态与现行路线相悖。 | **禁止直接 merge 到 master**。① 删除面计数 git diff --name-status origin/master...stratix/task_1798022358007_7 \| awk '$1=="D"' \| wc -l（=593）② 抽样 git diff --name-status origin/master...stratix/task_1798022358007_7 \| head -20 ③ master 仍在核 git ls-tree -r --name-only origin/master \| grep -E '^(assets/fx/default\|src/app/main/main-entry.ts)' \| head ④ 路线对照 git log --oneline origin/master --grep=拆仓 \| head -10 |
| 39 | task_1798036582375_11 | **绝版** | 发版验收核验（时效失效） | b04d0452·0196f51a·1·93 | 只有 1 个文件 reports/weak-model/task_1798036582375_11.md（+306）—— 一次性核验报告，核验对象 master 0196f51a（本身已在 master）；master 自该基线已前进 93 个提交，结论（收割态核验 / 关 m11 僵尸单）已失效。 | 若要留档先取件：git show b04d0452:reports/weak-model/task_1798036582375_11.md > /tmp/task_1798036582375_11.md；否则直接 discard（理由见 §3 第 16 条） |
| 40 | task_1798037139833_15 | **已含** | dev-fallback 物化面 gitignore | 738681ad·0196f51a·1·93 | head 738681ad 给 .gitignore 加 19 行（/src/spike/ 与 /.tmp-repro/）+ 328 行战报；master 的 .gitignore 已含两条豁免：origin/master:.gitignore:110（/.tmp-repro/）与 :177（/src/spike/），并保留 :103/:108/:164-168 的口径注释。 | 无需复核；台账收口走「已含」关单 |
| 41 | task_1798039897456_25 | **已含** | 车道预热报败仍带病执行 | 4926b196·9b690dbd·1·84 | 合同外受阻单：根因已 file:line 定位（lane-warmup.ts:447-460 探针收到 error 不把 ok 拉回 false），但修复落点在写范围外 ⇒ 只交定位报告 + 修复设计稿（96 行，代码改动未交付）。master 已落该修复：src/app/services/cli-transport/lane-warmup.ts:455（let ok = false）、:487 与 :494（error 分支把 ok 拉回 false）、:621/:680（disposition 只看 outcome.ok），并有专测 src/app/services/cli-transport/__tests__/lane-warmup-failfast.test.ts:74-112。 | 无需复核；台账收口走「已含」关单（本条是设计稿级交付，代码面已由 master 的 failfast 修复承担） |
| 42 | task_1798051043267_16 | **已含** | dsh 车道零事件死因护栏 R2 | ed39f385·3528743d·3·70 | 引入 src/app/__tests__/zero-event-terminal-cause.test.ts（+285）、transport.ts（+31）、runtime.ts（+44）、task-service.ts（+75）。master 已落且已演进：src/app/services/task-service.ts:920（zeroEventTerminalCauseText）、:5740-5774（zeroEventTerminalEvidence 有界台账 + 淘汰上限）、src/app/services/cli-transport/runtime.ts:2896/:3235（终局证据只挂异常形态）、src/app/__tests__/zero-event-terminal-cause.test.ts（270 行，残差 8 行=注释）。 | 无需复核；台账收口走「已含」关单 |
| 43 | task_1798094472830_10 | **待续跑** | 豆包四视图背面返修 R2（链末代） | b6bbd978·758adf0b·1·6 | head b6bbd978 共 43 个新文件（引入 2513 行，master 含 51 行 / 2.0%）：其中 30 个是 .kling-home/plugins/kling-universal/**（运行时插件目录，master 零命中、入库口径存疑）、12 个是 sprites/doubao/v1/views/*（美术资产，master 零命中）、1 个本单战报。前代 task_1798089679555_6 已被台账判 superseded（adoption=likely_adopted）⇒ 本条是豆包链末代。 | ① 交付面核 git diff --name-status origin/master...stratix/task_1798094472830_10 ② 插件目录入库口径核 git ls-tree -r --name-only origin/master \| grep -c '^.kling-home'（应 0）③ 资产面核 git ls-tree -r --name-only origin/master \| grep -c '^sprites/doubao'（应 0）④ 视觉质量须强模型复核，本单只判账不判图 |

**合计 43 行**（= 台账 unmerged_count 43，逐条全列，未抽样）。

---

## 2. 分类统计

| 分类 | 条数 | task_id |
|---|---|---|
| 绝版 | 16 | task_1797732901932_65 task_1797733621652_69 task_1797736759793_3 task_1797742465857_3 task_1797745699930_12 task_1797746917771_19 task_1797748047524_30 task_1797749682144_1 task_1797753329789_7 task_1797756967415_10 task_1797749894989_3 task_1797775363326_13 task_1797779070084_27 task_1797829722931_18 task_1798017258657_4 task_1798036582375_11 |
| 已含 | 22 | task_1797731128005_56 task_1797734895806_74 task_1797742123403_1 task_1797772814706_6 task_1797783090699_42 task_1797793520824_14 task_1797796910300_1 task_1797796927240_3 task_1797814727157_12 task_1797822442958_5 task_1797833363711_24 task_1797854254594_12 task_1797854261305_14 task_1797861114478_38 task_1797861191808_40 task_1797865394374_55 task_1797914438765_3 task_1797953213524_29 task_1797991377519_5 task_1798037139833_15 task_1798039897456_25 task_1798051043267_16 |
| 待续跑 | 5 | task_1797729653117_47 task_1797865668123_59 task_1797914927142_8 task_1798022358007_7 task_1798094472830_10 |
| 可并 | 0 | — |
| **合计** | **43** | |

**可并 = 0 条 —— 这是实测结论，不是漏判。** 逐条理由（合并可行性口径）：

- 43 条分支相对 master 落后 **6～2634** 个提交；逐条 git merge-tree 探针里，除 5 条冲突标记为 0 外，其余均在 1～41 处冲突标记，且冲突集中在 src/app/services/task-service.ts、src/stratix-gateway/mcp/tools/task.ts、scripts/stratix-dispatch.py、package.json 等已被 master 反复改动的面上。
- 冲突标记为 0 的 5 条：task_1797749894989_3、task_1797775363326_13（性能基线链 —— 已被 master 自有 perf 基线线取代，见 §3）、task_1797861114478_38、task_1797865394374_55（仅战报单 —— 已含）、task_1797865668123_59（仅战报单 —— 设计线延后）。**没有一条是「零冲突 + 语义未落地 + 可直接并」的形态。**
- 剩下两条语义未落地者各被硬约束挡住：task_1798022358007_7（593 文件物理删除 vs master 现行「委托化零删除」路线）、task_1798094472830_10（30 个 .kling-home/plugins/** 运行时插件目录入库口径存疑）。

---

## 3. 绝版（16 条）—— 建议 stratix_task_discard_delivery 清单

| # | task_id | 绝版权由 | 建议 discard 理由（≤500 码点，逐字落审计账本） |
|---|---|---|---|
| 1 | task_1797732901932_65 | worktree 依赖缺席 R1 | 被 R2（task_1797734895806_74，cherry-pick 本条 head 0a25fdfa）承接，语义已进 master（nodeModulesDependencyNotice 16 处命中），本条为绝版前代 |
| 2 | task_1797733621652_69 | npm 包体积 R1 | npm 包体积链 R1，链末代 R3 已并入 master（e3aa67c1），本条被 R2/R3 逐代取代 |
| 3 | task_1797736759793_3 | npm 包体积 R2 | npm 包体积链 R2，链末代 R3 已并入 master（e3aa67c1），本条被 R3 取代 |
| 4 | task_1797742465857_3 | 白盒大扫除 R1 | 白盒大扫除链 R1，链末代 R3 已并入 master（453aadfe），本条被取代 |
| 5 | task_1797745699930_12 | 白盒大扫除 R2 | 白盒大扫除链 R2，链末代 R3 已并入 master（453aadfe），本条被取代 |
| 6 | task_1797746917771_19 | 观察态+心跳 R1 | 观察态+心跳链 R1，被 R2（续作 c2461548）逐代承接至已并入 master 的 R7a，本条为绝版前代 |
| 7 | task_1797748047524_30 | 观察态+心跳 R2 | 观察态+心跳链 R2，被 R3（续作 6cf6e1a0）逐代承接至已并入 master 的 R7a |
| 8 | task_1797749682144_1 | 观察态+心跳 R3 | 观察态+心跳链 R3，被 R4（续作 7b5b0b8c）逐代承接至已并入 master 的 R7a |
| 9 | task_1797753329789_7 | 观察态+心跳 R4 | 观察态+心跳链 R4，被 R5 逐代承接至已并入 master 的 R7a |
| 10 | task_1797756967415_10 | 观察态+心跳 R5 | 观察态+心跳链 R5（台账末代悬空），真实末代 R6/R7a 已并入 master，本条被取代 |
| 11 | task_1797749894989_3 | 性能基线 R2 首代 | 性能基线链首代，被 R2 返修（续作 41581895）承接 |
| 12 | task_1797775363326_13 | 性能基线 R2 返修（末代） | 性能基线链末代，被 master 自有 perf 基线线取代（perf-baseline.mjs 492 行 + 12-19/12-21 四模式两轮实测）；如需留件先取 scripts/perf/perf-r2-compare.mjs |
| 13 | task_1797779070084_27 | langchain 波1 R1 | 大扫除波1 langchain 链 R1，链末代 R2 已并入 master（6d8832c7） |
| 14 | task_1797829722931_18 | 收割收尾 R3 | 收割收尾链 R3，被 R4（接续 WIP d6b4967f）承接 |
| 15 | task_1798017258657_4 | 拆仓 seg-B R1 | 拆仓段二 seg-B R1，被 R2 承接且物理删除面已由 R2 收窄（651 → 593 文件） |
| 16 | task_1798036582375_11 | 发版验收核验（时效失效） | 一次性发版验收核验单，核验对象 master 0196f51a 已过期 93 个提交，结论失效；如需留档先取 reports/weak-model/task_1798036582375_11.md |

**建议 discard 调用形态（父会话执行，worker 不执行）**：

~~~bash
# 逐条调用（reason 逐字落审计账本，driver 缺省用当前 MCP 端点身份）
curl -s -X POST http://127.0.0.1:7724/mcp -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' -d '{"jsonrpc":"2.0","id":9,"method":"tools/call","params":{"name":"stratix_task_discard_delivery","arguments":{"taskId":"task_1797746917771_19","reason":"观察态+心跳链 R1，被 R2（续作 c2461548）逐代承接至已并入 master 的 R7a，本条为绝版前代"}}}'
~~~

> 两条 **先留档再 discard**：task_1797775363326_13（先取 scripts/perf/perf-r2-compare.mjs）、task_1798036582375_11（先取验收报告）。
> 本单 **未调用** discard_delivery，调用动作由父会话执行。

---

## 4. 已含（22 条）—— 台账收口，不 merge 不 discard

| # | task_id | 已含证据锚点（master file:line） | 建议复核命令 |
|---|---|---|---|
| 1 | task_1797731128005_56 | src/stratix-gateway/mcp/tools/task.ts:2701 与 :2933、docs/MCP-SPEC.md:506 | git grep -n baselineCommandTimeoutMs origin/master |
| 2 | task_1797734895806_74 | src/app/__tests__/task-workspace-lifecycle.test.ts:240 等 16 处 | git grep -n nodeModulesDependencyNotice origin/master |
| 3 | task_1797742123403_1 | src/app/services/dispatch-pump-service.ts:90/96/870/899 | git ls-tree -r --name-only origin/master | grep dispatch-contract-question |
| 4 | task_1797772814706_6 | scripts/stratix-dispatch.py:1052 与 :3188-3199 | git grep -n find_base_ref_drift_warning origin/master |
| 5 | task_1797783090699_42 | src/stratix-gateway/index.ts:142/:1141、service/boot.ts:367/:1780 | git grep -n createDeliveryMergeNode origin/master |
| 6 | task_1797793520824_14 | mcp/tools/mission.ts:194、mcp/tools/task.ts:286、service/lost-session-residue.ts:86 | git grep -n settleOrphanMountedTasks origin/master |
| 7 | task_1797796910300_1 | src/core/mission/__tests__/mission-withdraw.test.ts（逐字节相同） | git diff --quiet stratix/task_1797796910300_1:src/core/mission/__tests__/mission-withdraw.test.ts origin/master:src/core/mission/__tests__/mission-withdraw.test.ts |
| 8 | task_1797796927240_3 | packages/task-engine/src/result.ts:233/:300 | git grep -n WALL_CLOCK_TIMEOUT_FAILURE_CODE origin/master |
| 9 | task_1797814727157_12 | src/app/services/task-workspace-lifecycle-node.ts（outOfScopeUntracked 22 处） | git grep -n outOfScopeUntracked origin/master |
| 10 | task_1797822442958_5 | src/app/services/task-engine-source-fingerprint-node.ts 等 5 文件逐字节相同 | git diff --quiet stratix/task_1797822442958_5:src/architecture/law-waiver-audit.ts origin/master:src/architecture/law-waiver-audit.ts |
| 11 | task_1797833363711_24 | src/stratix-gateway/service/mission-report.ts:529-538 | git grep -n harvestMission origin/master -- src/core/mission/manager.ts |
| 12 | task_1797854254594_12 | scripts/isolate-replay-check.mjs（差 26/1 行） | git diff --stat stratix/task_1797854254594_12:scripts/isolate-replay-check.mjs origin/master:scripts/isolate-replay-check.mjs |
| 13 | task_1797854261305_14 | src/stratix-gateway/service/task-output-activity.ts（master 99 行） | git ls-tree -r --name-only origin/master | grep task-output-activity |
| 14 | task_1797861114478_38 | docs/MCP-SPEC.md:474、docs/MISSION-GOVERNANCE.md:1476-1482 | git grep -n 报告落盘纪律 origin/master -- docs |
| 15 | task_1797861191808_40 | src/stratix-gateway/mcp/tools/contract-consistency.ts | git merge-base --is-ancestor 836a7401 origin/master |
| 16 | task_1797865394374_55 | packages/task-engine/src/pull-claim.ts:94/:341 | git grep -n units_pinned origin/master -- packages/task-engine/src/pull-claim.ts |
| 17 | task_1797914438765_3 | src/app/services/eval-optimize-agent.ts 等 8 文件逐字节相同 | git diff --stat stratix/task_1797914438765_3:src/app/services/eval-optimize-agent.ts origin/master:src/app/services/eval-optimize-agent.ts |
| 18 | task_1797953213524_29 | 3/3 文件逐字节相同（含 2 张 smoke png） | git diff --quiet stratix/task_1797953213524_29:reports/weak-model/task_1797953213524_29.md origin/master:reports/weak-model/task_1797953213524_29.md |
| 19 | task_1797991377519_5 | docs/MISSION-GOVERNANCE.md（合同提问相关段 11 处） | git grep -n question origin/master -- docs/MISSION-GOVERNANCE.md |
| 20 | task_1798037139833_15 | origin/master:.gitignore:110 与 :177 | git show origin/master:.gitignore | grep -n -e tmp-repro -e src/spike |
| 21 | task_1798039897456_25 | src/app/services/cli-transport/lane-warmup.ts:455/487/494 | git grep -n lane-warmup-failfast origin/master -- src/app/services/cli-transport/__tests__ |
| 22 | task_1798051043267_16 | src/app/services/task-service.ts:920/:5740-5774 | git grep -n zeroEventTerminalCauseText origin/master |

---

## 5. 待续跑（5 条）—— 复核命令与续跑入口

### 5.1 task_1797729653117_47 —— 派单合同 derived allowed-path 补齐（独立单，无后继）

- **证据**：引入两个 master 完全缺失的新源文件（contract-derived-scope.ts +341、repo-path-evidence.ts +147）+ 3 套件 + task.ts（+139/-5）+ dispatch.py（+109/-4）+ MCP-SPEC v1.79。引入 1208 行 / master 含 132 行（10.9%），语义主体全未落地。落后 478 提交，merge-tree 冲突标记 10 处 ⇒ 不可直接 merge。
- **建议复核命令**：
  1. git ls-tree -r --name-only origin/master | grep -E 'contract-derived-scope|repo-path-evidence'　（应零命中）
  2. git diff --stat origin/master...stratix/task_1797729653117_47
  3. 隔离副本内重放演练（**禁在本仓 merge**）：git checkout -B probe/derived-scope stratix/task_1797729653117_47 && git rebase origin/master　（预期冲突集中在 task.ts / dispatch.py）

### 5.2 task_1797865668123_59 —— 星球子盘校准（设计线延后）

- **证据**：只有 1 个文件 reports/weak-model/task_1797865668123_59.md（+42），美术资产本体不在分支上；master 无 sprites 资产（git ls-tree -r --name-only origin/master sprites/ 零命中），无后继交付承接。设计/视觉线按弱模型禁触口径须随强模型批次重开。
- **建议复核命令**：
  1. git show 6e45f090:reports/weak-model/task_1797865668123_59.md
  2. git ls-tree -r --name-only origin/master | grep -i sprites | head
  3. 美术资产是否另需强模型交付单核对 —— 父会话裁决，本单不新立单（反内卷红线）

### 5.3 task_1797914927142_8 —— COMPETITORS 收录四条目（留档不并）

- **证据**：交付自身 commit fb7bad34 只加 docs/COMPETITORS.md（+41）+ 战报（+32），master 无该文件 ⇒ 四条竞品条目未进 master。该分支整体 ahead 75 个提交、48 文件 / +7631 行（含 AGENT-COMPAT / OPENAGENTS 等无关文档），与本单交付面不等价；冲突标记 38 处。按 owner 2026-12-19 口径（竞品分析只进内部调研文档、推广口径归推广组），**不得并入对外可见仓**。
- **建议复核命令**：
  1. git show --stat fb7bad34　（确认交付面只有 2 文件）
  2. git ls-tree -r --name-only origin/master | grep COMPETITORS　（应零命中）
  3. git show fb7bad34:docs/COMPETITORS.md | head -60
  4. 若要保留：先把竞品条目迁到内部调研仓 / 附件仓，再由父会话 discard 本条

### 5.4 task_1798022358007_7 —— 拆仓迁移段二 seg-B R2（链末代）

- **证据**：head 175c574c 是大规模物理删除提交（593 文件 D + 3 文件 M，596 文件、+54/-84362 行），删除对象含 src/app/main/main-entry.ts、assets/fx/default/*、assets/fonts/*、tools/texture-generator/*；这些文件在 master 仍在。master 已把拆仓路线改成「委托化零删除」（0196f51a = 拆仓段三a收割：vite 编排面委托化零删除）⇒ 本条物理删除形态与现行路线相悖。
- **建议复核命令（禁止直接 merge 到 master）**：
  1. git diff --name-status origin/master...stratix/task_1798022358007_7 | awk '$1=="D"' | wc -l　（= 593）
  2. git diff --name-status origin/master...stratix/task_1798022358007_7 | head -20
  3. git ls-tree -r --name-only origin/master | grep -E '^(assets/fx/default|src/app/main/main-entry.ts)' | head
  4. git log --oneline origin/master --grep=拆仓 | head -10　（现行路线对照）

### 5.5 task_1798094472830_10 —— 豆包四视图背面返修 R2（链末代）

- **证据**：head b6bbd978 共 43 个新文件（引入 2513 行 / master 含 51 行 = 2.0%）：30 个是 .kling-home/plugins/kling-universal/**（运行时插件目录，master 零命中、入库口径存疑）、12 个是 sprites/doubao/v1/views/*（美术资产，master 零命中）、1 个本单战报。前代 task_1798089679555_6 已被台账判 superseded ⇒ 本条是豆包链末代。
- **建议复核命令**：
  1. git diff --name-status origin/master...stratix/task_1798094472830_10
  2. git ls-tree -r --name-only origin/master | grep -c '^.kling-home'　（应 0 ⇒ 确认插件目录不入库）
  3. git ls-tree -r --name-only origin/master | grep -c '^sprites/doubao'　（应 0）
  4. 视觉质量须强模型复核 —— 本单只判账不判图

---

## 6. 附表：26 条非悬空条目（adopted 25 + superseded 1）—— 后继对照，不重复判类

台账默认口径只列真悬空；includeSuperseded=true + includeAdopted=true 可读到 26 条已判条目。这 26 条是本表「绝版 / 已含」两类的**后继证据来源**（例如观察态链末代 R6/R7a、豆包链前代），本单不重复判类，列此备查。

| task_id | verdict | adoption | head | 标题 | 在本表中的用途 |
|---|---|---|---|---|---|
| task_1797734010972_71 | adopted | adopted | 386f2288 | 派单合同与验收一致性预检 | 合同一致性预检链 R1（后继对照） |
| task_1797736881270_8 | adopted | adopted | 2e6b899c | 合同一致性预检收口 R2 | 合同一致性预检链 R2（后继对照） |
| task_1797737759695_15 | adopted | adopted | 2369ab11 | npm 包体积 R3 | **npm 包体积链末代 —— 第 5/6 条绝版的终局依据** |
| task_1797739741390_8 | adopted | adopted | 1bcb78c0 | build-face 剪枝收孤儿 map | 后继对照 |
| task_1797758829126_13 | adopted | adopted | 30c7ab6d | 观察态+心跳 R6 收尾 | **观察态链 R6 —— 第 10/11/13/14/15 条绝版的终局依据之一** |
| task_1797762457594_16 | adopted | adopted | 7e30e54c | 观察态+心跳 R7a | **观察态链真实末代 —— 观察态 5 条绝版的终局依据** |
| task_1797772826468_8 | adopted | adopted | 6b2d294d | 拆仓收尾：electron/hud/world 物理出树 | 拆仓先行例（物理出树面已并） |
| task_1797781905615_36 | adopted | adopted | 86b4cb7f | 一句话建队 R6 返修 | 后继对照 |
| task_1797784949043_53 | adopted | adopted | — | 交付验证门禁 env 自持 | 后继对照（分支不在本地检出） |
| task_1797785343122_56 | adopted | adopted | — | 缺省接线清单僵尸条目根治 R2 | 后继对照（分支不在本地检出） |
| task_1797799314065_22 | adopted | adopted | 580f9a15 | ts-jest 缓存假红修复 | 后继对照 |
| task_1797829760952_20 | adopted | adopted | 5b4f46f2 | R2 修面：写域审计区分 untracked 与已提交越界 | **第 23 条已含判据的后继键名来源（outOfScopeUntracked）** |
| task_1797837093446_27 | adopted | adopted | 0ec3623d | R3 untracked 双路修面 | 收割 untracked 链末代 |
| task_1797841281754_3 | adopted | adopted | 90f5a9b8 | 运行中任务墙钟可续期（steer 延时） | 后继对照 |
| task_1797879679729_1 | adopted | adopted | — | extra_rw_paths 真机探针 | 后继对照（分支不在本地检出） |
| task_1797894311128_5 | adopted | adopted | 49eba9c5 | m5 合并队列门禁设计稿 | 后继对照 |
| task_1797921119772_29 | adopted | adopted | f907c0a7 | 拆仓收口调研段归属对照表 | 拆仓对照 |
| task_1797924944898_9 | adopted | adopted | a63fbcf7 | 拆仓迁移段一 S0-S4 R2 重派 | 拆仓对照 |
| task_1797937065440_7 | adopted | adopted | fa4c6efa | 拆仓迁移段一 S1-S4 R3 | 拆仓对照（段一末代） |
| task_1797949098419_11 | adopted | adopted | 0e227eef | 体素素体·国际系 8 角色 | 后继对照 |
| task_1797948554123_1 | adopted | adopted | 07f219de | 随机种子星球表面批量生成 | 后继对照 |
| task_1797948579334_7 | adopted | adopted | 6f626857 | 体素素体·中国系+编码 7 角色 | 后继对照 |
| task_1797948564340_3 | adopted | adopted | 1cadb3e8 | planet-bundle v2 契约升级 | 后继对照 |
| task_1797950860481_22 | adopted | adopted | 44e8f12c | 发版验收：星系机制架构预研收割 | 后继对照 |
| task_1798012940447_4 | adopted | adopted | a5f610d5 | vite-watch 探针套件全量 jest 共存修复 R2 | 后继对照 |
| task_1798089679555_6 | superseded | likely_adopted | 2f19034c | 豆包四视图定稿（worktree 交付，父会话收割） | **豆包链前代 —— 第 43 条待续跑的前代（台账已判 superseded）** |

---

## 7. 边界声明与未做事项

- 本单是**只读分诊 worker**：未执行任何 git merge、未调用 stratix_delivery_merge、未调用 stratix_task_discard_delivery、未 push、未 PR、未改 package*.json、未跑 npm ci / npm install。
- 写范围严格落在 reports/ops（本表）与 reports/weak-model（本任务战报）；未写 docs/rubric 评价文件。
- 合并与 discard 动作由**父会话**执行（§3 给 discard 清单与调用形态，§5 给续跑 / 复核命令）。
- 判类只依据本开工时刻的 origin/master = bc42d3a9；基线继续前进后「可并」判定可能翻面（冲突标记是相对此刻基线测的），建议父会话动手前复跑一次 §0.4 的 ⑤。
- 血统判不了的条目台账报 unknown_count = 4，它们不在 unmerged 清单里，不属于本单逐条判类范围。
- 本单未改任何产品代码、文档、配置；未触碰 docs/rubric/SOLO_OBE_*.md 与 docs/rubric/eval_*.md。

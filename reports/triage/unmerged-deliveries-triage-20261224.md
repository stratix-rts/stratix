# 42 条陈旧未合并交付处置表 v1（2026-12-24，父会话分诊）

> 数据源：stratix_unmerged_deliveries 全量 42 条 + git cherry patch 等价检测（主仓 origin/master=1489c5ad）+ master 合并主题溯源（git log --grep）。

> 结论分布：绝版 18 / 已含候选 10 / 待续·可并候选 14。执行批次：残差抽查与台账清理建议派 worker（熔断解冻后），本表为判类依据。

## 绝版（返修链后续版本已并/时效已过，建议删分支清台账）

| task_id | adoption | cherry | 标题 | 判据 |
|---|---|---|---|---|
| task_1797734895806_74 | partially_adopted | NOT_IN | worktree 依赖缺席告知面 R2：cherry-pick 0a25fdfa 合 | 同题 R2(cherry-pick 0a25fdfa)，链后以 65 号终态为准 |
| task_1797733621652_69 | partially_adopted | NOT_IN | npm 包体积优化：依赖审计+bundle 评估+files 精简（mission_ | 包体积 R1 → e3aa67c1 收口已并(mitt/handlebars/esbuild/files) |
| task_1797736759793_3 | partially_adopted | NOT_IN | npm 包体积收口 R2：cherry-pick 6c03ac87+tsc+冒烟终证 | 包体积 R2 → e3aa67c1 已并 |
| task_1797742465857_3 | partially_adopted | NOT_IN | 白盒审计 P0 大扫除：nocodb 死脚本+CLAUDE.md 占位符+@type | 白盒 R1 → 453aadfe R3 终局已并 |
| task_1797745699930_12 | partially_adopted | NOT_IN | 白盒大扫除 R2 修锁（electron 嵌套 types 节点+npm ci 闸） | 白盒 R2 → 453aadfe 已并 |
| task_1797746917771_19 | partially_adopted | NOT_IN | 通道管理观察态化重构（心跳受理主闸，去封禁语义） | 观察态+心跳 R1 → 链至 R5，主题 master 4+5 命中 |
| task_1797748047524_30 | partially_adopted | NOT_IN | 观察态+心跳 R2 返修：续作 c2461548 补齐未定义符号（mission_… | 观察态 R2 中间态 |
| task_1797749682144_1 | partially_adopted | NOT_IN | 观察态+心跳 R3 返修：续作 a0f4dd71+6cf6e1a0 补测试与报告（m | 观察态 R3 中间态 |
| task_1797753329789_7 | partially_adopted | NOT_IN | 观察态+心跳 R4 返修：续作 7b5b0b8c 跑验证补报告（mission_…_ | 观察态 R4 中间态 |
| task_1797756967415_10 | partially_adopted | NOT_IN | 观察态+心跳 R5 短单收尾：只跑验证修红写报告（mission_…_37） | 观察态 R5 中间态 |
| task_1797775363326_13 | no_evidence | NOT_IN | 性能基线 R2 返修：续作 41581895 测量脚本 | 性能基线返修时效单，测量面已多次落地 |
| task_1797779070084_27 | partially_adopted | NOT_IN | 大扫除波1 langchain 退役第一步 盘点+废弃声明+下线文档 | langchain 波1 R1(36/38) → 6d8832c7 R2 已并 |
| task_1797829722931_18 | partially_adopted | NOT_IN | （R3 返修）修复：收割并回后的编组任务无 pending→done 收尾路径（继承 | 收割收尾 R3 → mission completed 自动 done 已实证(_7/1489c5ad) |
| task_1797833363711_24 | partially_adopted | NOT_IN | （R4 返修）收割收尾路径：接续 R3 WIP d6b4967f，修两个 impor | 收割收尾 R4 同上 |
| task_1797861114478_38 | no_evidence | NOT_IN | （R3 续跑）报告步死治理：自 WIP 快照 2d2a3de8 续跑全量门禁收尾交付 | 报告步死治理 R3 续跑时效单 |
| task_1797861191808_40 | no_evidence | NOT_IN | （R2 收尾）合同预检读意图降噪：自 WIP 快照 836a7401 续跑门禁收尾 | 合同预检降噪 R2 续跑时效单 |
| task_1798036582375_11 | no_evidence | NOT_IN | 发版验收：master 0196f51a 收割态核验（关 m11 僵尸单） | 发版验收时效单(0196f51a)，master 已前进百余提交 |
| task_1798039897456_25 | no_evidence | NOT_IN | 车道预热 ping 失败后仍带病执行：应熔断改道或快速失败 | 预热失败带病执行——今日 12:40 日志实证已拒派(预热已报败还派=烧超时，放行需 opt-in) |

## 已含候选（残差文件抽查后清）

| task_id | adoption | cherry | 标题 | 判据 |
|---|---|---|---|---|
| task_1797732901932_65 | partially_adopted | NOT_IN | worktree 依赖缺席告知面（mission_1797732676558_54） | 残差 1/7 文件抽查 |
| task_1797742123403_1 | partially_adopted | NOT_IN | worker 通道合同修订回路：task_question 死信收口 | 残差 3/14 文件抽查；合同提问族后续有合并 |
| task_1797783090699_42 | partially_adopted | NOT_IN | 缺口：detached 部署根下 stratix_delivery_merge 正门 | 残差 1/5 抽查；delivery_merge 正门今日在用 |
| task_1797793520824_14 | partially_adopted | MIXED(1已含/1不在) | 外部 worker 死亡受控停法 R2：孤儿对账转 failed + 无现场 can | MIXED:1 提交已含/1 不在；孤儿对账 2 命中 |
| task_1797796927240_3 | partially_adopted | NOT_IN | 失败语义细分：墙钟 wall_clock_timeout / 调用 call_tim | 残差 1/23 抽查；墙钟分类已进 task-engine(aaa92507 族) |
| task_1797822442958_5 | partially_adopted | NOT_IN | 修复：全量收割两例环境耦合假红——dist 指纹并发竞态 + law-waivers | 残差 1/7 抽查 |
| task_1797854254594_12 | partially_adopted | NOT_IN | 负载伪红定性协议固化：隔离复跑判据入文档与两套件夹具加固 | 残差 3/9 抽查；负载伪红 4 命中 |
| task_1797914438765_3 | partially_adopted | NOT_IN | S3 response schema 接生产调用方 + 真实样例入仓 | 残差 1/9 抽查；S3 主题 18 命中 |
| task_1797991377519_5 | partially_adopted | NOT_IN | 合同提问通道条款：AGENT-LOOPS+MISSION-GOVERNANCE | 残差 1/2 抽查(文档条款) |
| task_1798037139833_15 | no_evidence | NOT_IN | dev-fallback 物化面污染 git status：补 gitignore  | gitignore 30 命中，残差抽查 |

## 待续/可并候选（未证落地，逐条定重开或并回）

| task_id | adoption | cherry | 标题 | 判据 |
|---|---|---|---|---|
| task_1797729653117_47 | no_evidence | NOT_IN | 派单合同 derived allowed-path 自动补齐：六起误杀整改（miss | 预检误杀族仅 remove-verb 一案已修(2579f5b9)，六起整改未证已含 |
| task_1797731128005_56 | no_evidence | NOT_IN | 基线预检限时参数化与超时归因修正 | 预检限时/超时归因无落地证据 |
| task_1797749894989_3 | no_evidence | NOT_IN | 性能基线 R2：dev/生产 RSS CPU 分项对照表（mission_…_11） | dev/生产 RSS CPU 对照表形态待核(性能基线主题有落地) |
| task_1797772814706_6 | no_evidence | NOT_IN | 派单基线漂移预检警告：origin/master≠本地头未钉时 WARN | 漂移预检 WARN 待核；后续走的是只读查询面(879bf4a5) |
| task_1797796910300_1 | partially_adopted | NOT_IN | 零挂载 running 占 WIP：withdraw 放行零挂载 running 或 | withdraw 零挂载放行现行为待核 |
| task_1797814727157_12 | no_evidence | NOT_IN | 缺口：救援快照不把写域外 untracked scratch 记成越界（missio | 救援快照零命中，真缺口候选 |
| task_1797854261305_14 | no_evidence | NOT_IN | idle 判死对上游静默挂起的覆盖核查与最小修面 | 与在板 _3 watchdog 豁免单同族，待并入处理 |
| task_1797865394374_55 | no_evidence | NOT_IN | units 钉死约束落进认领资格判定面（kimi 三认领 dsh 钉死任务实证修复） | units 钉死认领资格判定待核(kimi 三认领实证修复) |
| task_1797865668123_59 | no_evidence | NOT_IN | 星球子盘校准：定稿概念图实测色重建子盘+昼昏夜 LUT 微调 | 设计/视觉线弱模型禁触，待强模型重开 |
| task_1797914927142_8 | no_evidence | NOT_IN | COMPETITORS 收录四条目：Mewla、A.ME、Bandy、orca 舆情 | COMPETITORS 内部调研文档，可并候选 |
| task_1797953213524_29 | no_evidence | NOT_IN | ComfyUI 生成管线诊断：H3 与文本编码器维度配对盘点（可修则冒烟 1 张） | ComfyUI 诊断时效单，报告留存价值 |
| task_1798017258657_4 | no_evidence | NOT_IN | 拆仓迁移段二（seg-B）：对照表「迁（待执行）」全行收口+world 仓包边界整改 | 拆仓 seg-B 待续(拆仓收尾单 m48 在板) |
| task_1798022358007_7 | no_evidence | NOT_IN | 拆仓迁移段二（R2 返修）：接续WIP+残项七件+六门禁 | 拆仓 seg-B R2 同上 |
| task_1798051043267_16 | no_evidence | NOT_IN | dsh 车道 run 会话秒死根因+零事件零 diff 死因护栏（R2） | dsh 秒死护栏与在板 dsh 重开单(mission_1798083364501_1)同族待续 |

## 待续 14 条统一判定 v2（2026-12-24 14:35，父会话源码核验）

> 结论：**零新立单**（反内卷红线）。已修 3 / 同族注记 5 / 被取代或待证据 3 / 设计线延后 1 / 留存不并 1 / 时效留存 1。同族注记以 checkpoint 落在各在板单；本表为台账清理批次的执行依据。

| task_id | 判定 | 依据（源码/证据位置） |
|---|---|---|
| task_1797729653117_47 | 同族注记→mission_1798056964308_44 | 预检误杀族并入合同漏列家族修面；remove-verb 一案已修 2579f5b9 |
| task_1797731128005_56 | 待证据搁置 | 基线预检限时/归因无新实证；反内卷红线不预立单 |
| task_1797749894989_3 | 被取代 | 性能归因 M1 已落 reports/perf/attribution-m1-20261216.md（RSS/CPU 分项形态已覆盖） |
| task_1797772814706_6 | 被取代 | 基线漂移改走只读查询面 879bf4a5，不再走派单前 WARN |
| task_1797796910300_1 | **已修** | src/core/mission missionWithdrawDecision 单源；__tests__/mission-withdraw.test.ts 两用例点名本 task（零挂载 running 可撤回+名额真释放） |
| task_1797814727157_12 | **已修** | task-workspace-lifecycle-node.ts settle 双腿分审（快照交付 R2 修面 task_1797829760952_20）：写域外 untracked 单列 outOfScopeUntracked、不判死不混入 outOfScopeFiles |
| task_1797854261305_14 | 同族注记→mission_1798065268677_3 | idle 判死对上游静默挂起并入 watchdog 豁免单修面范围 |
| task_1797865394374_55 | **已修** | packages/task-engine/src/pull-claim.ts units_pinned 认领资格闸（m127，task_1797867063521_64）；task-service.ts:3460/6110、gateway pull.ts details.units_pinned 逐条透传 |
| task_1797865668123_59 | 设计线延后 | 待 mission_1798088658647_15 carve spike 落地后随强模型设计批次重开（弱模型禁触设计线） |
| task_1797914927142_8 | 留存不并 | 主仓 origin=github.com/stratix-rts/stratix，竞品条目不进对外可见仓（owner 2026-12-19 口径：竞品分析只进内部调研文档、推广口径归推广组）；材料留分支不删 |
| task_1797953213524_29 | 时效留存 | ComfyUI 诊断报告留分支 reports/weak-model/，环境已变不重开 |
| task_1798017258657_4 | 同族注记→mission_1797782101424_48 | 拆仓 seg-B 残项并入拆仓收尾单 |
| task_1798022358007_7 | 同族注记→mission_1797782101424_48 | 同上（R2 续作并入） |
| task_1798051043267_16 | 同族注记→mission_1798083364501_1 | 零事件零 diff 死因护栏并入 dsh 车道重开单修面范围 |

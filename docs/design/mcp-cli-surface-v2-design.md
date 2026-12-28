# MCP/CLI 表面 v2 设计：角色视图 + omakase 双通道

> 状态：**设计稿，待 owner 评审**（评审通过后才拆实施任务）。
> 作者：寻迹，2026-12-27。触发：owner「保持所有功能，把 MCP 数量砍一半」→「结合 CLI 想清楚 CLI/MCP 各给谁用」→「人类不用 CLI 也不用 MCP，它们都是给 Agent 的——但 Agent 有很多种：副驾和一堆 Worker」。
> 实测基线：现役 MCP 87 工具（tools/list @7724，2026-12-27）。

## 0. 一句话结论

**MCP 87 → 并集约 20、单角色视图 ≤17；CLI 长出全量命令树作为 Agent 的零配置通道；人类只走看板/飞书（不在本设计范围内）。** 功能零损失：87 个旧工具逐一映射到新面，无删功能只有换形态。

## 1. 消费者分型（谁在用什么）

| Agent 角色 | 实例 | 通道 | 需要什么 | 不需要什么 |
|---|---|---|---|---|
| **编排者（copilot）** | 副驾/自动驾驶父会话 | MCP | mission/task 生命周期、dispatch、driver、delivery 结算、steer、探针——**编排决策面** | 域工具细节（camera 焦点等） |
| **执行 Worker** | 垒青/试墨/执矩/照野/试锋/dsh | MCP | 领单、心跳、进度提问、交卷——**运行时最小面** | 编排面（cancel 别人、merge 交付——**最小权限缺口**，现在能看到） |
| **域 Worker**（美术/世界工种） | 未来 character/world 工种 | MCP | camera/character/world/vision **域面** | 编排面 |
| **纯 Shell Agent** | 任何只有 shell 的 agent | CLI | `stratix <域> <动词>` 全量镜像——**零配置入门面** | — |
| **人类** | owner | 看板 + 飞书 | ——（不在本设计范围） | 不用 CLI 也不用 MCP |

**消费者分析的核心结论**：MCP 的纪律是「少而正交」（模型无渐进学习，全量 schema 常驻上下文，选择靠一次前向推理）；CLI 的纪律是「全而分层」（人/agent 可查 `--help`、可犯错重试，git 160+ 子命令是先例）。**两者不是镜像，是同一能力模型的两条传输通道。**

## 2. 病根诊断

现役 87 工具 = 服务内部模块结构**一比一泄漏**成模型上下文：
- `task_*` 19 个、`mission_*` 13 个：同域动词各起一个工具（内部域 ≠ 模型决策单元）；
- 31 个单件长尾（label/eval/usage/registry…）：低频能力与高频编排同权重摆在模型面前；
- 角色无视图：worker 能看到 delivery_merge/cancel 他人任务（最小权限缺口 + 上下文浪费）。

## 3. 目标面设计

### 3.1 形态规范：域级单工具 + action 枚举

同域动词合并为「单工具 + `action` 枚举 + 按 action 校验的参数」。理由：
- 模型选择精度：19 个相近名（task_cancel/task_fail/task_pull）比 1 个工具 + 清晰枚举更易选混；
- 上下文成本：87 份 schema 常驻每会话 → 合并后大幅下降；
- 先例：OpenClaw 自身 message 工具即 action 枚举形态。

### 3.2 MCP 并集（20 个域工具，各角色取子视图）

#### 编排视图（copilot，17 个）

| # | 新工具 | action 枚举 | 收编旧工具 |
|---|---|---|---|
| 1 | `stratix_mission` | create/confirm/decompose/dualtrack/checkpoint/complete/cancel/halt/reopen/withdraw/update/status/ready | mission_* 13 个 |
| 2 | `stratix_task`（编排面） | enqueue/assign/approve/reject/cancel/steer/discard_delivery/list/status/result/events/wait/attach_link/question | task_* 14 个（编排动词） |
| 3 | `stratix_pipeline` | create/advance/query | pipeline_* 3 |
| 4 | `stratix_program` | create/advance/get | program_* 3 |
| 5 | `stratix_goal` | propose/advance/get | goal_* 3 |
| 6 | `stratix_project` | register/list/update/archive | project_* 4 |
| 7 | `stratix_session` | fork/get/interrupt/list/resume | session_* 5 |
| 8 | `stratix_driver` | claim/status | driver_* 2 |
| 9 | `stratix_dispatch` | policy_get/policy_set | dispatch_* 2 |
| 10 | `stratix_release` | deploy/drift | release_* 2 |
| 11 | `stratix_delivery` | merge/unmerged | delivery_merge + unmerged_deliveries |
| 12 | `stratix_executor` | probe/verify | executor_* 2 |
| 13 | `stratix_team` | bootstrap/create/roster_create/roster_edit/roster_delete | team_* 2 + character_* 3（角色名册=编排者事务）|
| 14 | `stratix_context` | append/compact/get | context_* 3 |
| 15 | `stratix_observe` | registry/capability_get/queue_status/reconcile_report/usage_list/copilot_status/battlefield_snapshot | registry 等 6 + battlefield_snapshot（战场编排态势读数，只读；注意与 stratix-world 仓无关——旧名 world_snapshot 系「战场」隐喻撞名，v2 弃用旧名）|
| 16 | `stratix_admin` | label_define/worker_profile_set/eval_confirm/dualtrack_synthesize/review_submit/escalate_report | label/worker_profile/eval/dualtrack/review/escalate 6 |
| 17 | `stratix_vision` | describe | vision_describe（副驾看图复核也用） |

#### Worker 运行时视图（2 个核心 + 域选配）

| # | 新工具 | action 枚举 | 收编旧工具 |
|---|---|---|---|
| W1 | `stratix_work` | claim/heartbeat/status(self)/complete/fail | task_claim/task_heartbeat/task_status(self)/task_complete/task_fail |
| W2 | `stratix_task_ask_progress` | ——（语义独立：暂停+向 owner 提问，保留独立工具） | task_ask_progress |
| W3 | 域选配（仅截图评审工种发放）：`stratix_camera`（enter_overview/exit_overview/center/focus_unit——战场取景动作） | 各自 action | camera_* 4（唯一真域工具）|
<!-- 2026-12-28 更新：owner 指正，camera 系 world UI 相机控制遗留面，与截图评审无关；最终版已将其移出主仓 MCP 面（87→19），归 world 侧订阅扩展。见 mcp-surface-final-spec.md §5 -->

Worker 视图标准发放 = **2 个**；域工种 +最多 3 个。**worker 不再看到任何编排工具（最小权限修复）。**

#### 汇总

- MCP 工具**并集 = 19**（编排 17 + work 2 + ask 1 + 域 1）；
- copilot 视图 17、worker 标准视图 2、域工种 ≤6；
- 87 → 19 并集（**-78%**），单角色所见 ≤17（**-80%**）——超过「砍一半」目标。

### 3.3 CLI：全量命令树（Agent 零配置通道 + 人类可读）

`stratix <域> <动词> [参数]`，与 MCP **同一动词词表**（单一能力模型，两条传输通道）：

```
stratix mission create|confirm|status|...
stratix task pull          # worker 零配置领单（omakase 入口：装二进制→领单→干活）
stratix task status|output|ask ...
stratix board              # 人类可读的看板摘要（唯一面向「人眼」的命令）
stratix serve              # 起服务
```

- CLI 面可以**全量**（可 `--help`、可试错、按域分层学习——git 先例）；MCP 面保持最小。两者不互为镜像；
- Shell-only agent 的完整工作流：`npm i -g stratix && stratix task pull`——零 MCP 配置。

### 3.4 REST：内部结算面

`delivery_merge` 的重活、审计 ledger、孤儿结算等**只被服务自身/父会话基础设施调用**的部分走 REST 直调，不再以任何 Agent 面出现（MCP/CLI 都不留）。

## 4. 实现机制

1. **角色解析**：服务端已有 bearer-auth + driver 身份基础设施；`tools/list` 按 caller 角色过滤（copilot/worker/域工种三档），未识别 caller = worker 最小视图（安全缺省）；
2. **action 校验**：服务端按 action 分派到既有内部处理函数（87 个旧实现原样保留为内部函数，只是不再一一暴露）；
3. **兼容视图**：迁移期保留 `stratix_legacy_*` 兼容视图（默认关闭，显式开启给未迁移消费者），0.3.0 删除；
4. **门禁重写**：MCP-TOOL-MATRIX、agent-compat-matrix、registry.test 从映射表重新生成（映射表是唯一事实源，测试由它派生）。

## 5. 迁移顺序

| 阶段 | 内容 | 出口条件 |
|---|---|---|
| P1 | 本设计文档 owner 评审通过 | 映射表无异议 |
| P2 | 服务端实现域工具 + 角色过滤 + legacy 兼容视图；全量回归 | 旧消费者在兼容视图上全绿 |
| P3 | 消费者迁移：副驾（本会话）+ 自动驾驶会话切新面；worker 模板改 `stratix_work` | 调用点零 legacy 残留（grep 门禁） |
| P4 | 默认视图切换为角色视图；发布 0.2.0 | 真装 boot + 弱模型选工具实测达标 |
| P5 | 删除 legacy 视图（0.3.0） | 无消费者 |

## 6. 风险与缓解

| 风险 | 缓解 |
|---|---|
| 弱模型（qwen 车道）对 action 枚举选择不准 | 弱模型车道实测选工具准确率；不达标 ⇒ 高频域（task/work）保留细分工具，只合并长尾 |
| 巨 schema 体积 | 平铺公共参数 + action 专属参数进 description；必要时 anyOf 分 action schema |
| 迁移期消费者踩空 | 兼容视图兜底 + 消费者全在自己手里（副驾/自动驾驶协同 flip） |
| 门禁重写工作量（500+ 用例） | 映射表派生生成测试骨架，人工只补语义断言 |

## 7. 验收方法论：盲测出题（owner 2026-12-27 定，替代金丝雀灰度）

> 金丝雀（拿我自己一个月工作量对比）降级为辅助手段；主验收 = 受控盲测实验。

### 7.1 实验设计

- **文档双版**：A 版 = 候选新面（只给接口+参数，极简）；B 版 = 完整设计参考（含设计理由与全量映射）。受测者**只看 A 版盲测**，考后才看 B 版与自己答卷的对照；
- **出题做题**：空会话、无任何 Stratix 上下文污染的受测 agent，假定自己是副驾，按场景题写出操作序列（真实场景采样自副驾操作日志：派单、收割、撤单、steer、ask_progress、装包 boot 排障……不是假想题）；
- **对照评分**：B 版为参考答案，评四维——操作序列正确性 / 参数正确性 / 完成轮次 / 能否自纠错；
- **考后访谈**：每场测试结束问受测 agent「这个接口哪里让你卡住/你会怎么改」——多模型多视角的改进建议汇编；
- **偏好 A/B**：受测者先后体验候选面与现行面，陈述偏好与理由（顺序随机化防顺序偏差）。

### 7.2 测试矩阵（挂不同 Harness 的不同模型）

CC+glm / CC+minimax / qwen 本地 / kimi / dsh——至少 5 组 × 每组 3 题，隔离空会话（沙箱：测试 agent 只见文档与题目，**绝不接触生产服务**——纯纸面做题，可选第二轮沙箱 MCP endpoint 实操）。

### 7.3 放行标准

- 完成率 ≥90%、参数一次正确率 ≥80%（对照参考答案）；
- 考后访谈的 friction 点全部有设计回应（改文档/改面/加描述）；
- 偏好 A/B：候选面不劣于现行面；
- 未达标 ⇒ 回炉 A 版文档（先改文档再改面——文档就是面的第一形态）。

## 8. 功能零损失验收（硬标准）

- 87 个旧工具**逐一**在映射表中标注去向（本文 §3.2 已全覆盖，实施时逐条对账）；
- 每个旧能力在新面可达成同等效果（端到端用例由映射表派生）；
- 角色视图越权测试：worker 视图调用编排 action 必须被拒；
- 干净安装 boot + registry 真装双形态验收（0.1.5 教训入发版纪律）。

## 9. 裁决记录（2026-12-27 定稿）

1. ~~observe/admin 聚合桶~~ → **取消抽屉，按域重切**：field（态势）/ ledger（审计）/ governance（质量治理）三新工具；registry+worker_profile 并入 team；capability 并入 executor；dualtrack 并入 mission；label_define REST 化。编排视图 17 个全部语义单一（owner 拍板「桶分得怪，再想想」后重设计）；
2. worker 视图 2 工具极简形态：**采纳**（stratix_work + task_ask_progress）；
3. 兼容视图：0.2.0 引入、0.3.0 删除：**采纳**；
4. CLI 进 0.2.0：**采纳**（命令树由同一映射表派生）。
5. **agent 友好性修正（owner 两次纠偏）**：放弃纯域纯度分桶——热动词保持独立扁平工具（零拼装摩擦），冷操作才进域桶；每工具 description 逐 action 写全参数文档；验收=盲测出题（§7）+ 副驾本人灰度对照（双保险）。

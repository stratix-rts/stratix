# MISSION-GOVERNANCE —— Stratix 任务治理：规则、约束、监督、激励、门禁

> 目标：吸收 LRA 的治理能力进 Stratix，让**干活 agent 拿到清晰合同**，**副驾拿到清晰进度与可复核证据**。
> 总原则：**规则由机制强制，不靠 agent 自觉**；激励只绑定真实产出（见 UI-LENSES §10、§16）。

---

## 1. 两种视角

### 干活 agent：一张"可执行合同"
派单即合同，必须包含三项，缺一项不许派出：
- **目标**：requirements + acceptance（mission brief 已有）
- **干活位置**：worktree 路径、分支、**允许/禁止写的路径**（结构化，不靠 prompt 里写"别动"）
- **交付条件**：必须 commit、必须真实测试输出、结果信封字段齐全、不得越界

### 副驾：进度 + 可复核证据
- **进度视图**：每个项目的 ready / running / blocked / done、在制数、当前 driver、风险（超时、越界、预算将尽）
- **复核包**：结果信封 + **worktree diff 内容** + 测试原始输出 + 每轮返修差异；副驾据此判断"过不过"，而不是听实现者自述

---

## 2. 规则与约束（机制强制）

| 规则 | 强制方式 | 现状 |
|---|---|---|
| 不许 push / merge | worker 无此能力（工具面不暴露） | 已有 |
| 独立 worktree | worktree 生命周期托管 | 已有 |
| 写范围边界 | **派单声明 allowedPaths/forbiddenPaths，交付时按 diff 校验，越界即失败** | **要补** |
| 预算 / 超时 / idle | 既有超时与预算，跨轮共享 | 已有 |
| 幂等派单 | idempotencyKey 唯一约束 | 已有 |

---

## 3. 门禁（gates）

- **G1 接单门**：目标、位置、交付条件不齐 → 不许派单。
- **G2 交付门**：结果信封完整 + 真实测试通过 + **diff 未越界** → 才允许进入复核。
- **G3 复核门**：独立 reviewer，实现者不得自批（eval-optimize 已有）。
- **G4 合并门**：当前活跃副驾确认（task_187 已有），自循环自身无 merge 能力。
- **G5 界面门**：涉及主屏/看板/演示/Atlas 的改动，必须附 A/B 左右拼图与镜头裁决（UI-AB-REVIEW），**缺图不予合并**。

---

## 4. 监督

- 看板四列 + 轮次/差异/预算（已有）。
- **副驾进度摘要接口**：按项目返回在制、就绪、阻断、最近交付与风险，供副驾和人各读一次（要补）。
- 审计：派单来源、确认者、复核结论、越界记录，全部可追（部分已有，越界记录随 G2 补）。

---

## 5. 激励（真实成就，不刷分）

- 只奖励**可验证事实**：一次通过、零返修、零越界、按期交付 → 角色成长与勋章。
- 负向不扣分，只记录事实（返修次数、越界、超时）。
- **禁止**为积分派无意义任务、禁止与产出脱钩的经验值（反内卷红线）。

---

## 6. 管理机制

- **backlog**：mission 增加 `priority`；**就绪队列** = 未被依赖阻断、未超在制上限、按优先级排序（要补）。
- 在制上限、暂停/恢复、取消、依赖解锁（部分已有）。
- LRA 存量任务一次性导入后，Stratix 项目内 LRA 只读归档；LRA 继续作为独立项目服务其他仓库。

---

## 7. 分期

- **M1（下一单）**：mission `priority` + 就绪队列 + 副驾进度摘要接口。
- **M2**：结构化写范围（allowedPaths/forbiddenPaths）+ G1 接单门 + G2 越界校验。
- **M3**：副驾复核包（diff 内容读口）+ G5 界面门强制。
- **M4**：真实成就与角色成长（激励）。

每期验收以"机制能拦住一个故意违规的 agent"为准，不以文档完成为准。

---

## 8. 任务引擎归属决定（2026-12-04 20:36 owner 拍板）

- **先在 Stratix 内抽纯 TS 包 `@stratix/task-engine`**（状态机/brief/依赖/门禁/就绪队列/结果信封，不依赖 Electron），边界清晰、可独立测试、可被其他 Node 项目复用。
- **Stratix 不混入任何 Go 代码**（owner 2026-12-04 20:37 明确）。Go 任务引擎若未来要做，**只在 LRA 项目里**，与 Stratix 仅通过 MCP/HTTP 交互，先进程外对接，不存在同仓混合。
- 原则：先抽边界，再换语言；最简单方案优先。
- 凡写「复用 LRA」，一律指「读 LRA 源码并移植进 @stratix/task-engine」；Stratix 运行时不调用、不依赖 LRA 进程或 CLI（owner 2026-12-05 12:04 纠正）。

---

## 9. 状态机与管理逻辑向 LRA 学什么（2026-12-04 owner 指定；已读源码）

以下来自 `/home/hotjp/Work/long-run-agent` 的真实实现，抽 `@stratix/task-engine`（task_192）时逐条对照移植，**不要重新发明**：

1. **完成不是单一状态**：`completed` 之外还有 `optimizing`（返修中）与 `truly_completed`（真实完成）。区分"自称完成"与"验证后完成"，并允许 `optimizing → in_progress` 的返修回路（`task_manager.py:590-680`）。→ 对应我们的真实验证门与 eval loop，但**状态语义要显式建模**，别只在服务层隐式表达。
   - **任务侧失败检查点（mission_1796617843257_126，合并 ba87b95c）**：挂 mission_id 的角色任务 failed 时，core/mission 仅在编组任务 running 时追加含任务 id 与失败原因的检查点并保持 running（note ≤300 码点，超长取首行要义，不整段塞 output）；非 running 结构化拒绝，显式撤单仍走 mission.cancel / mission.remove（`src/core/mission/machine.ts` noteMissionTaskFailure、`src/core/mission/manager.ts` noteTaskFailure）。
2. **宪章强制（constitution enforcement）**：置为 completed 前必须过宪章校验，不达标不能完成（`task_manager.py:590`、`_validate_constitution:844`）。→ 这就是 G2 交付门的强制化。
3. **卡死恢复走"唯一受控通道"，而不是放开状态机**：`in_progress → pending` 平时非法，但为"worker 超时被 kill"留一个**受审计的专用入口**（`task_manager.py:784-803` 注释明写这是唯一允许的绕过）。→ 对应孤儿对账/恢复；**不许为了省事放宽整个状态机**。
4. **锁与孤儿锁接管**：锁带 session_id、孤儿检测、父子任务锁继承（`locks_manager.py:41-82`）。→ 多 agent 占用与接管；一律源码级移植进 @stratix/task-engine，不做运行时调用。
5. **质量门不止测试**：文档、复杂度、命名、结构、测试五类检查并落盘报告（`quality_checker.py:166-356`）。→ 交付条件可扩展，不只"jest 绿"。
6. **启动即对账**：`recover_task_list` 扫描需恢复任务并标 `needs_recovery`（`task_manager.py:1312-1529`）。→ 我们已有孤儿对账，应对齐其"需要恢复"的显式状态与呈现。
   - **对账分流（mission_1797149277367_32，合并 45df48a9）**：开机只认 running/queued 两类孤儿——running 行证据齐全（session + 工作区 + restartResume 标记且在 24h 续接窗内）转 queued 交给既有泵续接，任一缺失落 failed，失败分类码 `reconciled_after_restart`（人话前缀「重启对账判死」+对账时刻+逐条死因，`src/app/services/persistence/instance-loader-node.ts` reconcileOrphanedTasks / restartResumeEvidenceGaps）；queued 行按角色没了 / 副本没了 / restartResume 超窗或不一致三分流，后者也归 `reconciled_after_restart` 并写证据缺口 meta。失败分类码表在 `packages/task-engine/src/result.ts` taskFailureCode。
7. **依赖完成态归一**：`completed/success/finalized/done` 统一视为完成（`task_manager.py:928-945`）。→ 跨来源状态映射集中在引擎内，不散落各调用方。
8. **自检体系**：`doctor.py`、`system_check.py`、`regression_test.py`。→ 引擎自带走查与回归入口，便于自动驾驶自检。

### 模板化与引导填写（owner 2026-12-04 20:38 补充，源码 `template_manager.py`）

9. **模板即合同生成器**：内置任务类型模板（通用任务、代码模块、数据管线、文档更新、联调、自循环），Jinja2 或等效渲染，**模板带版本号且可比较升级**（`template_manager.py:149`）。
10. **任务文件自带"位置与交付说明"**：LRA 模板开头直接写"当前位置 / 工作目录 / 产出物"（`template_manager.py:160` 起）。agent 读到的第一份东西就回答"我在哪、交什么"，不靠口头交代。
11. **空缺即引导**：缺字段渲染为"在此填写"占位并进入引导补全流程；与 **G1 接单门联动**——关键字段不齐不许派出。
12. **`required_for_completion`**：模板声明完成所必需的字段（`template_manager.py:251,410`），与宪章/G2 交付门对齐，缺则不许置完成。
13. 模板可自定义、可从既有模板派生（`create_template(from_template=...)`），便于用户沉淀自己团队的打法。

---

## 10. 悬赏认领与自造任务（2026-12-05 12:02 owner 讨论）

### 认领：悬赏制 + 人设倾向，不做硬能力门槛
- 任务板即**悬赏板**：任务带类型标签（开发/测试/创意/设计/音视频/调研），agent 按优先级**自选**认为擅长的活。
- **能力匹配是伪需求**：模型普遍自认全能，硬门槛只会误伤。改为**人设（persona）倾向匹配**：艺术型角色更倾向创意/设计/音视频，工程型更倾向开发与测试。是倾向，不是限制。
- **原子认领防冲突：读 LRA `locks_manager.py` 源码，把锁语义（session_id、孤儿接管、父子锁继承）移植进 @stratix/task-engine**，不重新发明，也不运行时依赖 LRA。
- 认领仍走 G1/G2 与在制上限，空闲才接，认领进审计，副驾可否决收回。

### 自造任务：允许，但必须长在别人的目标上
- **允许**：工作中发现 bug/缺口/该补的测试、把大任务拆小（如 task_193 这类真实发现）。
- **约束**：① 必须带 `parentGoalId` + 理由与证据，**不许凭空开新方向**；② 自造任务默认进**副驾待确认队列**，**创建者不得自审自批**；③ 预算与轮次**与父任务共享**，不是新开水龙头。
- **禁止**：无目标关联的自造、为指标好看造任务、自造自验通过。
- 原则：像好员工"发现问题就提单"，不像刷分机器"制造工作证明自己忙"。

---

## 11. Worker 会话与上下文（2026-12-05 15:59 owner 补充）

- **同任务返修续会话**：让 worker 看到上一轮为何被退回；**跨任务一律新会话**，防止上下文污染。
- **子任务必须看到父任务**：注入父任务目标/合同摘要 + 已完成兄弟任务的交付摘要，避免局部最优、全局跑偏。
- **三层上下文**：人设（我是谁）→ 父任务（大局）→ 本子任务合同（眼下），各有预算上限，超限截断并注明；只给结构化摘要，不注入原始思维链。

### 渐进式披露（owner 2026-12-05 15:59 总结）
**对人渐进披露界面，对 agent 渐进披露需求**——同一条原则，两个读者。
关键前提：**渐进不等于封锁**。默认只给当前步骤必需的摘要，同时必须提供**按需展开的只读查询口**（父任务全文、兄弟 diff、上轮失败日志），由 agent 自己判断何时深入。
task_209 验收据此补一条：**注入摘要与可展开的只读查询口必须同时存在**，只有摘要没有展开入口不算完成。

---

## 12. 设计类任务的模型要求（owner 2026-12-05 17:48）

- **设计/视觉相关工作只用最新、最好、有视觉能力的模型**，且**多家同题竞争对比**（双轨/多轨），副驾按 UI-LENSES 合成并留采纳理由。
- **弱模型只做工程实现验证，不参与设计产出，也不评审设计**。
- 评审视觉产出必须**真的看图**（A/B 拼图），不许只读文字方案下结论。
- 模型清单定期刷新，保持"最新最好"；新模型接入先跑同题对比再扩大使用范围。
- 当前可用：minimax-portal/MiniMax-M4、kimi/k3.1-pro；GPT/Gemini/Claude 官方待 owner 补 Key。

## 13. 工作区生命周期：终态即回收，阈值清扫降为兜底（2026-12-14 task_1797234245337_42 合并 1bb613be）

回收时点由**任务生命周期**驱动，不再等 50G 阈值。四个触发器挂在任务状态机的终态转换处：
① **completed 且编组收口**（复核 / 合并完成）⇒ 立即回收；② **failed** ⇒ **验尸信息入库且 R2 决策落地后**才回收（不在验尸 / R2 窗口内抢删现场）；③ **cancelled** ⇒ 即时回收；④ **miss / 失联**（driver 心跳超时判孤儿）⇒ 进**对账名单**（`<dataDir>/task-workspaces/reconciliation.json`，登记处可见），对账后才回收，不做永久滞留。

口径三条：**快照先于删除**（报告 / diff / 日志 / 结果信封快照进 `task-artifacts/<taskId>/`，删盘后读口照样返回完整信封）；**幂等**（已回收的再次触发直接跳过，不报错）；**在途永不清**（running 有租约 / queued 的工作区一律不动；显式 retain 永不被回收）。

阈值清扫（50G 批量 GC）**降为兜底**：只在生命周期回收**漏网**（终态事件没赶上 / 进程重启）**且容量超阈值**时补刀，且不碰保护窗内（编组未收口 / 验尸未入库 / R2 未落地 / 失联未对账）的现场 —— 保留期清扫已由生命周期回收接管。

判据在 `src/app/services/workspace-lifecycle-reclaim.ts`（`decideWorkspaceLifecycleReclaim`，纯函数无 IO）；事实与执行在 `src/app/services/workspace-lifecycle-reclaim-node.ts`（`createNodeWorkspaceLifecycleReclaim`）；挂接点在 `src/app/services/task-service.ts`（`triggerWorkspaceReclaim` + `TaskServiceDeps.workspaceReclaim`）。工作区台账落账复用 `src/app/services/workspace-lifecycle-ledger-node.ts` 的 `ledgerWorkspaceDestroyed`。

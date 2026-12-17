# INTEGRATION-SWIMLANE —— 联调泳道图：产出→消费→集成的泳道依赖

> **定位**：把 `docs/AGENT-LOOPS.md` §2 ④「过程全部可见：基地施工、看板推进、**泳道依赖**、战报交付」里
> 「泳道依赖」那一句话，落成一份有代码出处的正式文档。零业务代码改动，纯文档单。
> **术语**：按 `docs/UBIQUITOUS-LANGUAGE.md`（编组任务 / 双轨 / 轨道 / 合成记录 / 泳道 / 段 / 阻断 / 返修 / 聚合验收门）。
> **素材**：task_176（跨项目联调三段式编排）、task_181（MCP 派单支持依赖与等待）的验收口径（出处见附录 A）。
> **关联文档**：`SWIMLANE-ORCHESTRATION.md`（视图层投影，三刀已做）、`INTEGRATION-PIPELINE.md`（集成段机制）、
> `MISSION-LIFECYCLE.md`（编组相位机）、`TASK-RESULT-ENVELOPE.md`（结果信封契约）。
> 本文档回答三件事：**段与段靠什么连（§1–§2）、断了会怎样（§3）、看板上还缺什么（§4，只写建议不实现）**。

---

## 0. 一句话模型

一条联调链 = **产出 → 消费 → 集成** 三段串行；段间依赖边的机制表达是
「**前段 completed 才派后段**」（`evaluateAtlasTaskDependency`，
`src/core/project/atlas-task-dependency.ts:23`），前段 failed/cancelled 时后段**阻断且不派单**；
产出段若走双轨形态，则多条轨道并行独立解题、在**合成点**（`stratix_dualtrack_synthesize`）收束成一份被采纳的交付。

三条既有机制各管一段链，本文档不新造第四份状态：

| 机制 | 管什么 | 入口 |
|---|---|---|
| 三段式联调（task_176） | 产出→消费→集成的固定三段，跨项目 | `stratix_atlas_joint_debug_start`（`src/stratix-gateway/mcp/tools/atlas.ts:102`） |
| 有序任务链（task_181） | 任意 N 段「先 A 后 B」+ 结构化产出注入 | `stratix_atlas_dispatch`（`atlas.ts:168`） |
| 编组拆解 / 双轨 | 编组任务内的依赖 DAG / 并行独立解法 + 合成 | `stratix_mission_decompose`（`tools/mission.ts:662`）、`stratix_mission_dualtrack`（`mission.ts:1121`）、`stratix_dualtrack_synthesize`（`mission.ts:1401`） |

---

## 1. 泳道图

泳道 = 行（产出段 / 消费段 / 集成段，对应 task_176 三段），流 = 列（依赖步序）。
实线粗边 = 依赖边（前段 completed 才放行后段）；虚线 = 控制流或失败断链路径。

```mermaid
flowchart TB
    subgraph LANE_P["产出段 produce（三段式第 1 段）"]
        direction LR
        P_DISPATCH["产出任务派单<br/>assignTask + ATLAS_JOINT_PRODUCE 信封"]
        P_SINGLE["单轨形态：一条角色任务直接干<br/>（联调三段式现行代码路径）"]
        P_TRACKS["双轨形态：2–3 条轨道独立解题<br/>铁条：禁止读取另一轨道的分支/工作区/结果"]
        P_SYN["合成点 stratix_dualtrack_synthesize<br/>前提：每条轨道都已进终态"]
        P_VERIFY["项目内真实验证 verifier.run<br/>不过不进下一段"]
        P_CONTRACT["产出只读契约 contractPath<br/>+ 显式变更摘要 changeSummary"]
    end
    subgraph LANE_C["消费段 consume（三段式第 2 段）"]
        direction LR
        C_INJECT["契约注入派单<br/>collaboration.injectContract"]
        C_HANDOFF["结构化交接信封<br/>ATLAS_DEPENDENCY_HANDOFF：仅 bounded 摘要"]
        C_VERIFY["项目内自测 verificationCommands"]
    end
    subgraph LANE_I["集成段 integrate（三段式第 3 段）"]
        direction LR
        I_RUN["独立集成 worktree<br/>stratix_integration_run"]
        I_MERGE["按声明顺序串行 merge<br/>冲突即停：abort 不推进"]
        I_TEST["集成测试<br/>失败定位返修项目 repairInstanceId"]
    end
    BLOCK(["下游段阻断 blocked<br/>不派单、不伪造完成<br/>failTaskStage / blockFollowing"])
    P_DISPATCH --> P_SINGLE
    P_DISPATCH -.->|"双轨派生形态（编组层）"| P_TRACKS
    P_TRACKS --> P_SYN
    P_SINGLE ==> P_VERIFY
    P_SYN ==> P_VERIFY
    P_VERIFY --> P_CONTRACT
    P_CONTRACT ==>|"依赖边：产出段 completed<br/>契约快照是唯一跨项目载荷"| C_INJECT
    C_INJECT --> C_HANDOFF
    C_HANDOFF --> C_VERIFY
    C_VERIFY ==>|"依赖边：消费段 completed<br/>全部分支进集成 worktree"| I_RUN
    I_RUN --> I_MERGE
    I_MERGE --> I_TEST
    P_SINGLE -.->|"failed / cancelled"| BLOCK
    P_SYN -.->|"轨道未全终态：拒绝合成"| BLOCK
    C_VERIFY -.->|"failed / cancelled"| BLOCK
    I_TEST -.->|"失败：现场送返返修项目"| BLOCK
```

**读图注记（诚实边界）**：

1. 联调三段式的现行代码里，**产出段是单条任务**（`advanceProducer`，
   `src/app/services/atlas-joint-debug-service.ts:537`）；双轨是**编组层的另一种编排形态**
   （`stratix_mission_dualtrack`，`src/core/mission/manager.ts:1428`）。
   现行代码**不会**把双轨合成自动串进联调产出段 —— 图中把合成点画在产出泳道内，
   是本文档给出的呈现口径（「产出段的并行解法在合成点收束」），属 §4 建议范畴，不是代码现状。
2. 消费段与集成段在编排落库时就是 `blocked` 出身（`status: index === 0 ? 'queued' : 'blocked'`，
   `atlas-joint-debug-service.ts:732`，summary=「前序阶段未完成，禁止进入」）——
   「灰化」不是失败后才发生的动作，是**出生即阻断、由依赖边解锁**。
3. mermaid 的 subgraph 是泳道的近似表达（行 = 泳道、列 = 步序）；
   活数据上的真泳道视图见 `SWIMLANE-ORCHESTRATION.md`（视图层，读结果信封投影）。

---

## 2. 逐段映射表

| 段 | 谁产出 | 谁消费 | 机制上怎么表达依赖（工具 / 函数 / file:line） |
|---|---|---|---|
| **产出段** | 产出项目的角色任务（`CharacterTask`）；双轨形态下是 2–3 条轨道子任务 | 消费段（经契约）；编组父任务（经聚合验收门） | 派单：`tasks.assignTask` + `[ATLAS_JOINT_PRODUCE]` 信封（`atlas-joint-debug-service.ts:713` `start()`）；真实验证：`verifyCurrentStage`（`:495`）跑 `verifier.run`，任一命令非零退出 ⇒ 段 failed、链停；双轨校验：`validateDualTrackTracks`（`src/core/mission/dualtrack.ts:189`，agentKind 两两互异）；轨道 brief 加标注与铁条：`buildDualTrackBrief`（`dualtrack.ts:313`） |
| **合成点** | 副驾（模型活：对比两份交付、逐议题裁决） | 编组父任务收尾；后续消费方 | 前提判定：`checkDualTrackSynthesisReady`（`dualtrack.ts:378`）——非双轨拒（`not-dualtrack`）、有轨道未终态拒（`tracks-not-terminal`）；落盘留痕：`stratix_dualtrack_synthesize`（`tools/mission.ts:1401`）写 `<dataDir>/dualtrack/<mission_id>/synthesis.json`（version 递增）+ `audit.jsonl`（append-only，每行带该稿 sha256）；**工具不做语义合成**，只校验前提、落盘、留痕 |
| **消费段** | 消费项目的角色任务，由**契约注入**创建（不是裸派单） | 集成段（分支进 worktree）；编组父任务 | 依赖判定：`evaluateAtlasTaskDependency`（`src/core/project/atlas-task-dependency.ts:23`）：completed⇒ready / failed·cancelled⇒blocked / 其余⇒wait；交接载荷：`atlasTaskDependencyHandoff`（`:45`）+ `renderAtlasTaskDependencyPrompt`（`:61`）——只含前段 bounded 摘要（`CharacterTask.output` 已是 core 限长摘要），**不含** prompt / persona / 会话 / 项目全量上下文（task_176 验收「全程无跨项目全量上下文共享」、task_181 验收「拿到摘要但不含对方完整上下文」）；契约注入：`collaboration.injectContract`（`atlas-joint-debug-service.ts:537` `advanceProducer` 内调用） |
| **集成段** | 独立集成 worktree（固定 base、串行 merge、集成测试） | 无下游段；产物是集成报告 + （通过时）可评审的集成分支 | `runIntegration`（`atlas-joint-debug-service.ts:607`）→ `IntegrationPipeline.run`（机制详见 `INTEGRATION-PIPELINE.md`）；MCP 入口 `stratix_integration_run`（`atlas.ts:255`）；失败不推进：冲突 ⇒ `git merge --abort` 复核恢复，后续分支与测试不执行（退出码 3/4） |
| **有序链通式**（task_181，N 段） | 每段一个项目实例（可同项目） | 下一段 | `stratix_atlas_dispatch` 一次提交整条链（`atlas.ts:168`）；推进：`stratix_atlas_dispatch_status`（`atlas.ts:236`）→ `refresh()`（`src/app/services/atlas-copilot-service.ts:362`）每次调用最多沿真实终态向前推进一格；前段 failed/cancelled ⇒ `blockFollowing`（`:251`）把后续全部段标 blocked 并写 `assignment_blocked` 审计事件 |

**任务级相位词表**（段的 status 取值域）：`queued / running / awaiting_approval / completed / failed / cancelled`
（`packages/task-engine/src/types.ts:131`）；编排层另有一个**非 core 相位**的 `blocked`
（依赖阻断，`atlas-joint-debug-service.ts:34`；泳道词表同源注释 `src/hud/panels/swimlane-catalog.ts:35-36` ——
「阻断不是本段自己坏了，是前段坏了导致本段开不了工」，必须与「本段自己 failed」区分）。

**编组层依赖**（拆解 DAG）：`stratix_mission_decompose` 的 `children[i].depends_on_keys`
落库时映射成真实子任务 id 写进 `dependsOn`（`tools/mission.ts:662` 描述段）；
DAG 校验（禁自依赖 / 重复 / 成环）与物化在 `packages/task-engine/src/decomposition.ts`
（`validateMissionDecomposition:138`、`materializeMissionDecomposition:273`、
`evaluateParentMissionCompletion:364`）；core 原子落库入口 `decomposeMission`（`src/core/mission/manager.ts:1272`）。

---

## 3. 断链表现：一段失败 / 回滚时，下游段与编组相位会怎样

### 3.1 三段式联调内（task_176）

| 断在哪 | 编排状态预期表现 | 数据来源（读哪个字段 / 事件） |
|---|---|---|
| 产出段任务 failed / cancelled | 编组 `status='failed'`，`currentStageIndex` 停在该段；消费段、集成段**保持 blocked**（transition detail 逐字：「后续阶段保持 blocked」） | `AtlasJointDebugState.stages[].status` 与 `transitions[]`（stage / from / to / detail）；`failTaskStage`（`atlas-joint-debug-service.ts:479`） |
| 产出段验证不过 | 同上，段 summary 写「验证失败（exit=N）：command」；**任务 completed ≠ 段通过**，验证命令真实跑过才算 | `stages[].verification[]`（`AtlasJointDebugVerificationRecord`，`:37`）；`verifyCurrentStage`（`:495`） |
| 契约注入失败 | 消费段 failed（summary=「契约注入失败：…」），集成段保持 blocked；**消费段任务未创建** | `stages[1].summary`；transition detail「消费段未创建任务，集成段保持 blocked」 |
| 消费段 failed / cancelled | 集成段保持 blocked，编排 status='failed' | 同 `failTaskStage` 路径（`advanceConsumer`，`:683`） |
| 集成段失败（冲突 / 测试挂） | 集成段 failed；**返修单送回责任项目**：`repairInstanceId` 按失败 merge / 失败测试定位到产出或消费项目，`repairEvidence` 把现场（report 路径、冲突文件、stdout/stderr）截断送返，`assignTask` 建返修任务 | `stages[2].integrationReport` 与 `stages[2].repair`；`repairInstanceId`（`:338`）、`repairEvidence`（`:355`）；管线报告 `<dataDir>/integration-reports/<id>/report.json` |

### 3.2 有序链通式内（task_181）

- 前段 failed / cancelled ⇒ `blockFollowing`（`atlas-copilot-service.ts:251`）把**其后所有段**标
  `blocked`（summary=「前序任务 X 失败/已取消，本段未派单」），逐段写 `assignment_blocked` 审计事件
  （`settledAuditWritten` 保证每段只写一次）。
- `stratix_atlas_dispatch_status` 的 `reply` 如实汇总每段状态（「Atlas 全局回复（执行中/已汇总）」+ 逐段
  `- 项目名（状态）：摘要`，`resultFor`，`:234`）——task_181 验收「第一段失败时第二段标 blocked 且全局回复可见」
  的数据来源就是这里。
- 终态词表：任务级 `TERMINAL_STATUSES`（`:46`）与结果级 `RESULT_TERMINAL_STATUSES`（`:47`，多一个 `blocked`
  ——阻断段也是「 settled 不再派单」的段）。

### 3.3 编组相位机侧

- 子任务 failed ⇒ 编组任务**保持 running、可返修重派**（note 逐字：「角色任务 X 失败：…；编组任务保持
  running，可返修重派」，`src/core/mission/machine.ts:29-33`）——任务失败不等于编组终态。
- 子任务「已结算」= 进终态（done / cancelled 都算，cancelled 是合法终态：叫停 ≠ 还在办，
  `machine.ts:44-52`）；判据单源 `isTerminalPhase`（`packages/task-engine/src/mission-machine.ts:82`）。
- 聚合验收门：全部子任务已结算才放行父编组收尾（`evaluateParentMissionCompletion`，
  `decomposition.ts:364`；缺失 child 仍挡门）；收尾后父任务才走 `awaiting_review → done`
  （`docs/MISSION-LIFECYCLE.md` 相位图）。
- 双轨合成前提被挡：`checkDualTrackSynthesisReady` 回 `tracks-not-terminal` 并列出没收尾的轨道
  （label / taskId / phase）——「交付没到手就合成等于凭空裁」（`tools/mission.ts:1401` hint 逐字）。

### 3.4 看板 / 视图侧「失败断红、后段灰化」的数据来源

| 想看什么 | 读哪里 |
|---|---|
| 某段被谁挡住 | `TaskResultEnvelope.blockedBy`（`packages/task-engine/src/result.ts:132`；`TaskBlockedBy` = taskId / status / summary，`:106`） |
| 任务级前置 | `TaskResultEnvelope.dependsOn[]`（`result.ts:131`） |
| 段级依赖与摘要 | `TaskResultEnvelope.segments[]`（`result.ts:133`；`TaskResultSegment` 含 `taskId` / `dependsOnTaskId` / `status` / `summary`，`:94`；`source: 'atlas_dispatch' \| 'joint_debug'`，`:95`） |
| 泳道段的阻断投影 | `swimlane-catalog.ts`：上游 failed/cancelled ⇒ 本段 `state='blocked'` + `blockedReason`（`:126-129`）；阻断优先级高于自身相位（`SWIMLANE-ORCHESTRATION.md` §3.2） |
| 色彩语义（失败断红 / 后段灰化的现状实现） | 图例词表 `SWIMLANE_LEGEND`：失败=红 `--srf-danger`、阻断=黄 `--srf-warn`、待完成=灰（`swimlane-catalog.ts:83-84`）。**注意**：现状「后段」不是灰而是**黄（阻断）**；灰只给「待完成」。要让阻断段视觉更沉，见 §4 建议 3 |
| 待办提示 | 「被依赖挡住：X」进 needs-you 待办（`src/core/needs-you/needs-you-summary.ts:484`） |
| 派单审计流水 | `assignment_started / task_assigned / task_settled / assignment_blocked / assignment_failed` 事件（`atlas-copilot-service.ts` `record()` 各调用点） |
| 联调编排流水 | `AtlasJointDebugState.transitions[]`（每次段相位变化一条，含 detail）+ `AtlasJointDebugStore`（内存或落盘 store，`atlas-joint-debug-service.ts:184`） |

---

## 4. 与现有看板的关系（只写建议，不实现）

### 4.1 现状：泳道依赖可见性缺什么

1. **泳道只读结果信封，联调编排态没有投影进泳道组。** 泳道组 = 信封 `dependsOn[]` / `segments[]`
   依赖边的连通分量（`SWIMLANE-ORCHESTRATION.md` §2）；`AtlasJointDebugState`（三段 + transitions）
   是另一份数据，目前只有 `stratix_atlas_joint_debug_status` 这个只读工具面能看。
   契约上已留了口子：`TaskResultSegment.source` 有 `'joint_debug'` 取值（`result.ts:95`），
   但活实例 202 条信封里 `segments/dependsOn/blockedBy` 全为 0（`SWIMLANE-ORCHESTRATION.md` §5.4）
   ⇒ 泳道在活数据上是诚实的空态。
2. **依赖箭头旁没标等待 / 阻断原因**（泳道二刀留下的债，`SWIMLANE-ORCHESTRATION.md` §0.1 边界 2）：
   原因现在写在下游卡的「依赖阻断：…」行里，箭头中点是空的。
3. **编组拆解 DAG 与泳道组不通**：`depends_on_keys` 的 DAG 落在编组任务的 decomposition 审计记录里，
   泳道组只认信封依赖边 —— 编组层的「先研究、再实现、再验收」不会自动长成泳道组。
4. **合成点无标记**：双轨编组任务合成之后（synthesis.json 已有 version），泳道卡上看不出
   「这条已经合成过、裁的是谁」；返修入口第三刀已做（「去返修」定位），但合成状态没有对应呈现。

### 4.2 建议的呈现口径（提案，待父会话 / owner 裁决）

1. **联调编排也投影成泳道组**：三段各一段卡，卡面状态直接读 `stages[].status`
   （blocked 出身卡写「前序阶段未完成，禁止进入」），transitions 时间线做悬浮层。
   数据源用既有 `AtlasJointDebugStore`，不新增第二份状态（泳道铁律：卡片字段都能从后端已有数据推出）。
2. **箭头中点标原因**：把 `blockedBy.summary` / 段 summary 画到依赖边中点（泳道二刀已列的下一步）。
3. **色彩口径维持三值，不合并**：失败=红、阻断=黄、待完成=灰。
   「后段灰化」的直觉诉求，建议表达为「阻断黄边框 + 卡面文字降饱和」，
   而不是整卡刷灰 —— 阻断段自己没坏（`UBIQUITOUS-LANGUAGE.md` 阻断词条），
   刷成灰会和「待完成」混淆，重蹈「本段自己 failed 与被上游挡住混淆」的覆辙。
4. **双轨卡加合成标记**：读 `<dataDir>/dualtrack/<mission_id>/synthesis.json` 的 version，
   卡面挂「已合成 v<N>」胶囊；点击展开逐议题裁决（sections）与总裁决（decision）。
5. **真时间轴继续挂账**：横轴现在是依赖步序不是墙钟时间；要真甘特须扩 `TaskResultSegment`
   契约（`packages/task-engine`，多单以来的既定禁写范围），不在本文档动。

---

## 附录 A：素材与读码出处清单

**素材（验收口径来源）**：

- `/home/hotjp/Work/stratix/.long-run-agent/tasks/task_176.md` —— 三段式联调；验收：三段按序执行、
  前段未完成不进入后段；集成段失败时现场完整并能定位到返修项目；全程无跨项目全量上下文共享。
- `/home/hotjp/Work/stratix/.long-run-agent/tasks/task_181.md` —— 依赖与等待；验收：第二段不会先于
  第一段完成而派出；第一段失败时第二段标 blocked 且全局回复可见；第二段拿到结构化产出摘要但不含
  对方完整上下文。
- 如实记录：`task_list.json` 里这两条**没有 variables 字段**（只有 description / dependencies 等元数据），
  验收口径以 task 文件为准。

**机制代码（本文档全部 file:line 引用的落点）**：

| 文件 | 关键位置 |
|---|---|
| `src/app/services/atlas-joint-debug-service.ts` | `:33-35` 段类型；`:338` repairInstanceId；`:355` repairEvidence；`:479` failTaskStage；`:495` verifyCurrentStage；`:537` advanceProducer；`:607` runIntegration；`:683` advanceConsumer；`:713` start；`:732` 消费/集成段 blocked 出身 |
| `src/app/services/atlas-copilot-service.ts` | `:46-47` 终态词表；`:234` resultFor；`:251` blockFollowing；`:266` assignSegment；`:362` refresh |
| `src/core/project/atlas-task-dependency.ts` | `:23` evaluateAtlasTaskDependency；`:45` atlasTaskDependencyHandoff；`:61` renderAtlasTaskDependencyPrompt |
| `src/stratix-gateway/mcp/tools/atlas.ts` | `:102` joint_debug_start；`:149` joint_debug_advance；`:168` dispatch；`:236` dispatch_status；`:255` integration_run |
| `src/stratix-gateway/mcp/tools/mission.ts` | `:662` mission_decompose；`:1121` mission_dualtrack；`:1401` dualtrack_synthesize |
| `src/core/mission/manager.ts` | `:446/:1272` decomposeMission；`:463/:1428` dualTrackMission |
| `src/core/mission/dualtrack.ts` | `:189` validateDualTrackTracks；`:313` buildDualTrackBrief；`:335` pairTwinTaskIds；`:352-365` 登记处；`:378` checkDualTrackSynthesisReady |
| `src/core/mission/machine.ts` | `:29-33` 失败保持 running 可返修；`:44-52` 已结算口径 |
| `packages/task-engine/src/decomposition.ts` | `:138` validateMissionDecomposition；`:273` materializeMissionDecomposition；`:364` evaluateParentMissionCompletion |
| `packages/task-engine/src/mission-machine.ts` | `:82` isTerminalPhase |
| `packages/task-engine/src/result.ts` | `:94-104` TaskResultSegment；`:106` TaskBlockedBy；`:131-133` 信封依赖字段 |
| `packages/task-engine/src/types.ts` | `:131` TaskStatus 词表 |
| `src/hud/panels/swimlane-catalog.ts` | `:35-36` blocked 非 core 相位；`:83-84` 图例色；`:126-129` 阻断投影 |
| `src/core/needs-you/needs-you-summary.ts` | `:484` 「被依赖挡住」待办 |

**运行期纪律**：本文档单零业务代码改动；`packages/task-engine/**` 只读未碰。

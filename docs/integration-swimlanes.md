# integration-swimlanes —— 联调泳道图：单任务生命线 + 产出→消费→集成三段

> 定位：产品文档缺两张图——**单任务从派单到发版的责任相位**、**产出→消费→集成三段联调的失败断路**。本文用 mermaid 把它们各画一张，零代码改动。
> 术语：严格按 [`UBIQUITOUS-LANGUAGE.md`](UBIQUITOUS-LANGUAGE.md)（任务合同 / 结果信封 / 门禁 G1–G5 / worktree / driver·副驾）。
> 依据：[`PRODUCT-task-cards.md`](PRODUCT-task-cards.md) §5 泳道卡片语义、[`MISSION-GOVERNANCE.md`](MISSION-GOVERNANCE.md) §1–§3 合同与门禁、[`AGENT-LOOPS.md`](AGENT-LOOPS.md)（dependsOn / blocked）、[`DEMO-MODE.md`](DEMO-MODE.md)（失败断红、后段灰化）。
> 代码对应：主仓 master 2026-12-28 只读核对（`packages/task-engine/src/*`、`src/stratix-gateway/mcp/tools/*`、`src/app/services/atlas-*.ts`）；行号以当日为准，不另开链接。
> 泳道词表：图一的「编排者」泳道 = core 的编排面（派单泵 / 门禁 / 相位机，执行机制的一方）；「副驾」= driver（活跃编排者，做决定的一方）。`UBIQUITOUS-LANGUAGE.md` 定义「driver / 副驾 = 活跃编排者」，本图把口语里的「编排者」拆成这两条泳道：定主意的是副驾，跑机制的是编排者泳道，二者不混用。

---

## 0. 一句话模型

- **单任务**：副驾给出任务合同 → 编排面过 G1 → worker 认领、作业、交付 → 编排面跑 G2 交付门 → reviewer 过 G3 → 副驾确认 G4 合并 → 发版。失败分两档：**hold 档**（编组留原相位，可重派）与 **abort 档**（编组连坐 cancelled，只能新建 R2 编组重派）。
- **三段联调**：产出段 → 消费段 → 集成段串行，段间依赖边的机制表达是「前段 completed 才派后段」；后两段**出生即 blocked**，由依赖边解锁，前段失败就一直是 blocked。

---

## 1. 泳道图一：单任务生命线（泳道 = 编排面 / worker / reviewer / 副驾）

```mermaid
sequenceDiagram
    autonumber
    participant CP as 副驾（driver）
    participant ORCH as 编排者（core 编排面：派单泵 / 门禁 / 相位机）
    participant W as worker
    participant RV as reviewer

    CP->>ORCH: assign：任务合同（目标 + 干活位置 + 交付条件）
    Note over ORCH: G1 接单门：三项缺一不许派
    ORCH->>W: 入 queued（就绪队列 / 待领池）
    W->>ORCH: claim 认领（原子，拿到 SPEC、交付合同、隔离 worktree，任务转 running）

    loop 作业与交付（返修时重走本环）
        W->>W: 作业：stage = implementing，worktree 内干活，stratix_task_heartbeat 续租
        Note over W,ORCH: idle 判活：看门狗三级探活（进程树 / 会话事件流 / CLI 状态，任一级活即活）；失联探测按最后活动时刻判 timeout / stalled / session_vanished
        W-->>ORCH: 合同修订回路：contract-question.json，等回执再动笔
        W->>ORCH: deliver：stratix_task_complete，stage = delivered
        ORCH->>ORCH: G2 交付门：信封完整 / 真实验证 / 写范围审计 / 体积守卫 / 战报门
    end

    alt G2 绿，任务 completed
        ORCH->>RV: 复核包（结果信封 + worktree diff + 测试原始输出）
        RV->>CP: G3 复核结论（独立 reviewer，实现者不得自批）
        opt 复核不过
            CP->>ORCH: stratix_mission_reopen（awaiting_review → running）返修回路
            Note over ORCH,W: 返修单回到「作业与交付」环，同一条编组任务
        end
        CP->>ORCH: G4 合并门：活跃副驾确认，stratix_delivery_merge（git merge --no-ff，先核 G2 证据）
        Note over ORCH: 结局 merged / already_merged / dirty_tree / failed，失败不清洗现场
        CP->>ORCH: stratix_mission_complete（awaiting_review → done）
        CP->>ORCH: release：stratix_release_drift 看漂移，stratix_release_deploy 把实例推成发版
    else G2 红或执行失败，任务 failed
        ORCH->>ORCH: missionDispositionForFailedTask（分类码维 + 交付事实信封维：head ≠ base 即快照已成形）
        alt hold 档：可重派失败
            ORCH-->>CP: 编组留原相位，不连坐 cancelled（zero_change / spawn_failed / workspace_unavailable / execution_body_lost / 验收环境不齐 / 缺战报 / 有 WIP 快照的 idle_timeout）
            CP->>ORCH: 同一编组任务重派，回到 claim
        else abort 档：连坐中止
            ORCH-->>CP: 编组 cancelled，终态不可 reopen（write_scope_violation / verification_failed）
            CP->>ORCH: 新建 R2 编组任务（stratix_mission_create → confirm），回到 claim
        end
    end
```

**读图要点**（15 行）：

1. 相位主链：assign → claim → 作业 → deliver → review → merge → release，责任方依次是副驾 / 编排者 / worker / 编排者 / reviewer / 副驾 / 副驾。
2. assign 两种入口：`stratix_task_assign`（指定角色）或 `stratix_task_enqueue`（只入待领池）；G1 接单门要求合同三项齐全。
3. claim：`stratix_task_claim` 原子认领，一步拿到 SPEC 全文、交付合同与隔离 worktree（拉取式，worker 自己取活）；认领即 running、stage = implementing，租约靠 `stratix_task_heartbeat` 续租。
4. 作业期编组相位 running；idle 判活分两层：看门狗三级探活（`liveness-probe.ts`：进程树 / 会话事件流 / CLI 状态）判活体，失联探测（`probe-dispatch.ts`）按最后活动时刻判 timeout / stalled / session_vanished；`timeout` 处置落 `idle_timeout`（通道病，不是这单做砸了）。
5. deliver：`stratix_task_complete` 只声明「做完了」，过不过由编排者泳道的 G2 决定，不由 worker 自述决定。
6. G2 交付门（`packages/task-engine/src/delivery-gates.ts`）：结果信封完整、验证命令真跑且 exit 0、diff 未越界（`auditTaskWriteScope`）、体积守卫、编组战报门。
7. hold 档判据：`missionDispositionForTaskFailure`（`mission-machine.ts`）的 HOLD 名单（工作区建不出 / 零改动 / CLI 没起来 / 执行体失联 / 验收环境不齐 / 缺战报）+ 交付事实信封维（`src/core/mission/failed-delivery-disposition.ts`：head ≠ base ⇒ 快照已成形；有 WIP 快照的 `idle_timeout` 也归此档）。
8. abort 档：门禁语义类码（写范围越界 / 验证失败）与人工否决一律连坐 cancelled——覆盖它就是绕过门禁。
9. 返修回路两条：同编组 `stratix_mission_reopen`（awaiting_review → running）；编组已 cancelled 则新建 R2 编组任务重派。
10. G3 复核门：独立 reviewer，复核包 = 结果信封 + worktree diff + 测试原始输出。
11. G4 合并门：`stratix_delivery_merge` 先核信封里的 G2 证据再 `git merge --no-ff`；`stratix_mission_complete` 才把编组落 done。
12. release：`stratix_release_drift` 只读看落后合并，`stratix_release_deploy` 执行重启与 health.commit 核对，失败现场保留。
13. 本图是时序泳道（生命线 = 参与者），返修回路用「回到 claim」注记表达，不画回头线。

---

## 2. 泳道图二：三段联调（产出段 → 消费段 → 集成段，含失败断路与依赖传递）

```mermaid
flowchart TB
    subgraph P["产出段 produce（第 1 段）"]
        direction LR
        P0["stratix_atlas_joint_debug_start"] --> P1["产出任务派单：assignTask + ATLAS_JOINT_PRODUCE 信封"]
        P1 --> P2["项目内真实验证 verifier.run（任务 completed 不等于段通过）"]
        P2 --> P3["产出只读契约：contractPath + changeSummary"]
    end
    subgraph C["消费段 consume（第 2 段，出生即 blocked）"]
        direction LR
        C1["契约注入 collaboration.injectContract（不是裸派单）"] --> C2["交接信封 ATLAS_DEPENDENCY_HANDOFF：仅 bounded 摘要"]
        C2 --> C3["项目内自测 verificationCommands"]
    end
    subgraph I["集成段 integrate（第 3 段，出生即 blocked）"]
        direction LR
        I1["独立集成 worktree：stratix_integration_run"] --> I2["按声明顺序串行 merge，冲突即停不推进"]
        I2 --> I3["集成测试，产集成报告"]
    end
    DEP["依赖判定 evaluateAtlasTaskDependency：completed 则 ready，failed / cancelled 则 blocked，其余 wait"]
    BLK["后段阻断 blocked：不派单、不伪造完成。三段式：后段保持 blocked（failTaskStage）；task_181 通式：blockFollowing 把后续全部段标 blocked 并写 assignment_blocked 审计"]
    FIX["返修单送回责任项目：repairInstanceId + repairEvidence"]

    P3 ==>|"依赖边：产出段 completed，契约快照是唯一跨项目载荷"| C1
    C3 ==>|"依赖边：消费段 completed，全部分支进集成 worktree"| I1
    P3 -.-> DEP
    C3 -.-> DEP
    P2 -.->|"产出段 failed / cancelled：failTaskStage，currentStageIndex 停在该段"| BLK
    C3 -.->|"消费段 failed / cancelled"| BLK
    I3 -.->|"集成段失败：冲突或测试挂"| FIX
    FIX -.->|"assignTask 建返修任务"| P1
```

**读图要点**（14 行）：

1. 泳道 = 段（产出 / 消费 / 集成，task_176 三段式），列 = 依赖步序；粗实线是依赖边，虚线是失败断路与返修。
2. 产出段：`stratix_atlas_joint_debug_start` 起链；`verifyCurrentStage` 跑 `verifier.run`，任一命令非零即段 failed——任务 completed 不等于段通过。
3. 依赖判定单源：`evaluateAtlasTaskDependency`（`src/core/project/atlas-task-dependency.ts:23`）completed ⇒ ready / failed·cancelled ⇒ blocked / 其余 ⇒ wait。
4. 消费段由契约注入创建（`collaboration.injectContract`），交接载荷只有前段 bounded 摘要，不含 prompt / persona / 会话 / 项目全量上下文。
5. 集成段：独立 worktree、按声明顺序串行 merge，冲突即 `git merge --abort` 停手，后续分支与测试不执行。
6. **灰化不是失败后才发生**：消费段与集成段落库时就是 `blocked` 出身（summary「前序阶段未完成，禁止进入」），由依赖边解锁。
7. 断路表现：某段 failed ⇒ 联调编排 status=failed（`AtlasJointDebugState`）、`currentStageIndex` 停在该段，后段保持 blocked（transition detail「后续阶段保持 blocked」）。
8. 依赖传递（task_181 通式）：`stratix_atlas_dispatch` 一次提交整条 N 段链，`refresh()` 每次最多沿真实终态推进一格；前段失败 ⇒ `blockFollowing` 把其后**全部**段标 blocked 并写 `assignment_blocked` 审计。
9. 集成段失败：按失败 merge / 失败测试定位责任项目，`repairEvidence` 截断现场送返，返修任务回到对应段。
10. 看板侧：某段被谁挡住读结果信封 `blockedBy` / `dependsOn[]` / `segments[]`；阻断不是本段自己 failed，必须区分。
11. 颜色口径（`src/hud/panels/swimlane-catalog.ts` 图例）：失败 = `--srf-danger`、阻断 = `--srf-warn`、待完成 = `--srf-border-strong`——现状「后段」是阻断黄而非灰；本图不画颜色，仅以虚线与文字表达。

---

## 3. 读图边界（如实标注）

- 本机无 mmdc，两张图**未渲染目验**，只保证纯 mermaid 语法、无 HTML 标签与主题指令；渲染由父会话人工逐行核对。
- 图二用 subgraph 近似泳道（行 = 段、列 = 步序）；跨段连边时 subgraph 内的 `direction` 可能被 mermaid 忽略，不影响语义。
- 图中 file:line 为 2026-12-28 主仓 master 的只读快照，行号会漂移；语义以函数名为准。

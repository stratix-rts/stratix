# Worker 报告 · mission_1797059201042_7 —— 编组任务 quota 类失败语义设计

| 项 | 值 |
|---|---|
| 任务 | task_1797059453133_16（dsh / 试锋） |
| 交付 | docs/design/2026-12-12-quota-mission-semantics.md |
| 性质 | 纯设计单，零代码改动 |
| 开工 pwd | `/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797059453133_16/worktree` |
| 开工分支 | `stratix/task_1797059453133_16`（HEAD a014f387） |
| 自报模型 | glm-5.3-flash（L1 弱模型，经 DSH 通道 new-api 端点） |

## 1. 读过的源码与文档（file:line）

**先决事实：本 worktree 分支上不存在 docs/MISSION-GOVERNANCE.md / docs/UBIQUITOUS-LANGUAGE.md /
docs/WEAK-MODEL-EVAL.md**。三份文件位于 `docs/product-atlas` 分支（commit c7afff87 引入
MISSION-GOVERNANCE.md 与 UBIQUITOUS-LANGUAGE.md，commit 70384c83 引入 WEAK-MODEL-EVAL.md）。
处理方式：`git show docs/product-atlas:docs/<file>.md` 只读导出到 worktree 内临时目录
`.tmp-refs/`（交付前删除，不进提交），行号引用按该分支内容，此处如实记录；
本设计涉及 §9/§10 的更新建议因此按 product-atlas 分支版本的行号给出。

### 治理文档（docs/product-atlas 分支版本）

| 文件 | 读过的关键行 |
|---|---|
| docs/MISSION-GOVERNANCE.md | §9 全文（:88-108，8 条 LRA 移植教训）与 §10 全文（:111-124，悬赏认领/自造任务）；:92 显式建模教训、:94 唯一受控通道、:97 needs_recovery、:117 在制口径、:121 自造任务约束 |
| docs/UBIQUITOUS-LANGUAGE.md | :1-48 全文；:45 规则 1（需求必须用术语表并给代码位置）；:33-38 领域概念（任务合同/结果信封/门禁 G1–G5） |
| docs/WEAK-MODEL-EVAL.md | :1-77 全文；:14-27 指标表、:38 红线（不放宽门禁）、:65-69 工程含义（验证全机器化）、:76 评审输出短小 |
| docs/MISSION-LIFECYCLE.md（本分支在档） | :40-49 相位图、:47-58 迁移表、:62-74 awaiting_review 口径表、:86-88 词表同源原则、:92-93「failed→cancelled 中止语义不碰」先例、:115 任务终态回报落点 |

### packages/task-engine（状态机源码）

| 文件 | 读过的关键行 |
|---|---|
| packages/task-engine/src/types.ts | :29-37 MISSION_PHASES（七相位词表，唯一出处）、:40-79 MissionView、:83-89 TaskStatus 六态、:110-111 startedAt/endedAt、:266-277 TASK_TIMELINE_EVENT_TYPES、:374-382 TaskSpec、:413-430 TaskPipeline |
| packages/task-engine/src/mission-machine.ts | :14-48 动作词表与终态、:43 TERMINAL_PHASES、:50-52 isDependencyStatusSatisfied、:54-56 canRemoveMission、:146-189 applyMissionAction（:171-174 settle、:176-179 reopen、:185-187 cancel）、:191-202 appendMissionCheckpoint、:239-272 resolveMissionDependencies |
| packages/task-engine/src/task-machine.ts | :28-55 TaskAction、:57 TERMINAL_STATUSES、:154-253 applyTaskAction（:171-176 fail 无前置相位、:191-199 cancel 只认 queued、:201-221 claim） |
| packages/task-engine/src/mission-queue.ts | :41-72 buildMissionQueue（:48-53 在制只数 confirmed/running、:57 ready 只收 pending） |
| packages/task-engine/src/result.ts | :78-84 TaskResultEnvelope（:84 failureCode）、:115-141 taskFailureCode 前缀映射 |

### 宿主层（任务 failed → 编组 cancelled 判定链 + gateway）

| 文件 | 读过的关键行 |
|---|---|
| src/app/main/main-entry.ts | :2398-2401 组合根接线（`failed → cancelMission` 的本地真相源） |
| src/app/services/task-service.ts | :129-149 停止/失败语义注记（:134 附近「权威实现只有这一份」）、:778 createRateLimitBreaker、:2690-2705 熔断期拒单（不 spawn，`error{rate_limited, retryAfterMs, rateLimitKind}`）、:2736-2745 限流当场开闸结算、:4269-4273 收尾副作用调 onMissionSettled、:5144-5151 停止失败文本（aborted）、:5163-5178 transportFailureText（限流失败追加「上游原文：」行）、:5186-5201 RateLimitFailureEvidence 结构化留证、:5203-5213 rateLimitFailureOf 装配 |
| src/stratix-gateway/service/stratix-service.ts | :20/:34 复用 task-service 声明、:615-621 远程模式 onMissionSettled 接线、:812 rateLimitSnapshot 读口 |
| src/stratix-gateway/service/mission-report.ts | :190-196 settled 三值裁决（completed→settle、failed→cancel）、:198-205 非法回报留痕 |
| src/core/mission/manager.ts | :239/:717 checkpointMission、:404-409 cancelMission、:531-549 reopenMission（只认 awaiting_review、静默拒绝、checkpoint 记新任务 id） |
| src/app/services/cli-transport/transport.ts | :40-48 RateLimitKind 词表、:52-61 RATE_LIMIT_EVIDENCE_MAX_CHARS |
| src/app/services/cli-transport/rate-limit-breaker.ts | :55 QUOTA_EXHAUSTED_ERROR_CODE=2056、:64-72 QUOTA_EXHAUSTED_TYPE_CODES、:85-103 QUOTA_EXHAUSTED_TEXT_PATTERNS、:147-151 classifyRateLimitKind、:187 5h 缺省窗口、:190 24h 封顶、:196-230 恢复来源词表、:243-270 resolveQuotaRecovery、:293-342 parseRateLimitQuotaGroups（claude-code+minimax 同额度分组） |
| src/app/services/rate-limit-breaker-store.ts | :1-26 文件头注记（:5-7 原话即本单要治的病）、:36-47 快照通道形状、:108-128 parseRateLimitBreakerSnapshot（:13-14 旧版本不猜不迁） |
| src/stratix-gateway/mcp/tools/mission.ts | :175/:1377 stratix_mission_cancel、:798 stratix_mission_status、:42 complete 只认 awaiting_review |

## 2. 设计决策（每条带依据）

1. **新增第八相位 `suspended`，而不是「留在 running + 挂字段」**。理由：① 在制口径只数
   confirmed/running（mission-queue.ts:52-53），配额窗口 5h 起步（rate-limit-breaker.ts:187），
   挂起占 WIP 会饿死就绪队列整个窗口；② MISSION-GOVERNANCE §9.1（:92）明训「状态语义要显式建模，
   别只在服务层隐式表达」；③ 词表同源，呈现面免费透传（MISSION-LIFECYCLE.md:86-88）。
2. **只从 running 入边、只向 running 复活**。draft/pending/confirmed 无任务在跑，awaiting_review
   等复核不等配额；一条入边 = 判定面最小。
3. **resume 硬前置问闸**（迁移前调 `admit()`）：到期时刻是预估，熔断器 admit 才是当前真相
   （rate-limit-breaker-store.ts:10「裁决只在熔断器里」）；否则快照恢复失败 ⇒ 通道全通 ⇒
   resume 立刻再撞 429。
4. **判定器消费既有 `failureCode` 与限流留证，不扩词表**。failureCode 词表（result.ts:118-136）
   不动；transient 判据 = 限流证据（A/B/C 三级），`cli_error` 本身不构成判据（CLI 报错大多是真失败）。
5. **真实失败路径逐字不动**。failed → cancelMission → cancelled + 返修单维持既有语义
   （MISSION-LIFECYCLE.md:92-93 的 mission_1796617843257_126 先例），两条路互斥有测试钉死（T7/T9）。
6. **不复用 reopenMission**：reopen（返修回路）与 resume（基建恢复重派）语义不同源，
   混用会让 checkpoint 说不清自己是谁；resumeMission 是新方法，行为对称但独立。
7. **挂起超时不自动重派**：超 24h 封顶（rate-limit-breaker.ts:190）说明恢复信号失灵，
   转 cancelled 升级给人/副驾，机器不硬闯。
8. **不放宽任何门禁**：只加边（suspend/resume），不改删既有边；G1–G5、任务六态、
   failureCode 词表零变化。suspended 非终态、不可移除、不占 WIP、不进 ready、不满足依赖。

## 3. 交付物

- docs/design/2026-12-12-quota-mission-semantics.md
  （四节：失败分类学 / 状态迁移设计含完整迁移表 / 实现落点含 18 条回归测试清单 /
  兼容性含 MISSION-GOVERNANCE §9/§10 更新建议；另有 §0 现状实证与 §5 开放问题）
- reports/weak-model/mission_1797059201042_7-quota-semantics.md（本文件）

## 4. 自报指标（按 docs/WEAK-MODEL-EVAL.md §2）

| 指标 | 自报值 |
|---|---|
| 一次通过率 | 本单首轮交付，未经评审（回填位：评审结论后记） |
| 平均返修轮数 | 0（尚未返修） |
| 越界次数 | 0（改动仅 docs/ 与 reports/weak-model/，均在 allowed 列表内；`.tmp-refs/` 为工作区临时目录，交付前已删） |
| 真实测试通过 | 验收命令实跑见 §5 |
| 人工介入次数 | 0 |
| 单任务耗时 | 约 40 分钟（派单到交付） |
| 对照基线 | 无同日 kimi/k3.1-pro 同类任务可对照（如实报告：缺基线） |

## 5. 验收命令实跑输出

合同 verificationCommands 只有 `test -f docs/design/2026-12-12-quota-mission-semantics.md` 一条，
实跑 exit 0（文件在）。

## 6. 未验证项与开放问题

- MISSION-GOVERNANCE / UBIQUITOUS-LANGUAGE / WEAK-MODEL-EVAL 行号按 **docs/product-atlas 分支**
  版本给出；若后续单把这三份文档合进主线，行号需按主线版本复核。
  （校订注 2026-12-22：`docs/WEAK-MODEL-EVAL.md` 已并入 master，行号复核结论——§2 指标表 :14-25、
  §4 红线 :38、§5 工程含义 :65-69、§6 评审输出短小 :76、全文 :1-77 **全部不变**，本节引用继续有效。）
- 「配额探针复活」只作为 resume 合法触发源被承认，探针机制本身建议另开一单（设计文档 §5.2）。
- suspended 上限是否独立常量/可配，交 owner 裁决（设计文档 §5.1）。
